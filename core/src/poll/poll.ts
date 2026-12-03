import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunOutcome } from '../agent/launch.ts';
import { readToken } from '../agent/token.ts';
import { type Config, loadConfig } from '../config.ts';
import { type GitHub, type GitHubPoll, ghGitHub } from '../github.ts';
import { type InstancePaths, instancePaths, resolveHome } from '../home.ts';
import { acquireRunLock, LockBusyError } from '../lock.ts';
import { type Notifier, notifierFor } from '../notify.ts';
import { type ReviewOptions, type ReviewResult, reviewPr } from '../review.ts';
import { HeadMovedError } from '../worktree.ts';
import {
	type PollState,
	type QueueItem,
	readPollState,
	readQueue,
	readReviewed,
	removeQueueItem,
	type Reviewed,
	type ReviewedEntry,
	recordReviewed,
	reviewedStatus,
	writePollState,
	writeQueueItem
} from './state.ts';

/** Attempts per PR head before it is recorded as failed. */
export const MAX_ATTEMPTS = 3;
/** Backoff after the first failed attempt; doubles each time. */
export const RETRY_BACKOFF_MINUTES = 30;
/** Pause after a usage limit when the message gives no reset time. */
export const USAGE_PAUSE_MINUTES = 60;
/** Warn this many days before the reviewer token expires, at most once a day. */
export const TOKEN_WARN_DAYS = 14;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export interface PollOptions {
	paths?: InstancePaths;
	/** false: only update the queue, start no reviews. */
	review?: boolean;
	/** Test seams. */
	github?: GitHub & GitHubPoll;
	token?: string;
	reviewPr?: (ref: string, opts: ReviewOptions) => Promise<ReviewResult>;
	notify?: Notifier;
	now?: () => Date;
	/** Stops the review in flight (its worktree is cleaned up) and starts no more. */
	signal?: AbortSignal;
}

export interface RepoPoll {
	repo: string;
	open: number;
	/** Refs queued or re-queued with a new head by this poll. */
	queued: string[];
	skipped?: 'paused';
	error?: string;
}

export interface ReviewAttempt {
	ref: string;
	outcome: 'reviewed' | 'retry' | 'failed' | 'head-moved' | 'usage-limit';
	status?: ReviewedEntry['status'];
	draftPath?: string;
	error?: string;
}

export interface PollResult {
	at: string;
	repos: RepoPoll[];
	/** Refs removed from the queue: closed, merged, back to draft, or no longer configured. */
	dropped: string[];
	reviews: ReviewAttempt[];
	/** Why no reviews were started, if none were. */
	notReviewing?: 'disabled' | 'quiet-hours' | 'paused' | 'busy' | 'nothing-ready';
	pausedUntil?: string;
	queueLength: number;
	tokenExpiry?: string;
}

/** Whether `now` (local time) falls inside quiet hours like "22:00-08:00" (may wrap midnight). */
export function inQuietHours(spec: string | undefined, now: Date): boolean {
	if (!spec) return false;
	const [start = 0, end = 0] = spec.split('-').map((t) => {
		const [h = 0, m = 0] = t.split(':').map(Number);
		return h * 60 + m;
	});
	const minute = now.getHours() * 60 + now.getMinutes();
	if (start === end) return false;
	return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/**
 * Whether a run stopped on the subscription's usage limit, and until when if the message says.
 * Claude Code reports it as an API error (429) or as text like "usage limit reached|<epoch>".
 */
export function usageLimit(outcome: RunOutcome): { until?: string } | undefined {
	const text = `${outcome.result?.text ?? ''}\n${outcome.stderr}`;
	const hit =
		outcome.result?.apiErrorStatus === 429 || /usage limit|rate limit|limit reached/i.test(text);
	if (!hit) return undefined;
	const epoch = /\|(\d{10})\b/.exec(text)?.[1];
	return epoch ? { until: new Date(Number(epoch) * 1000).toISOString() } : {};
}

const isBusy = (err: unknown) => err instanceof LockBusyError;
const firstLine = (err: unknown) => (err as Error).message.split('\n')[0] ?? 'failed';

/**
 * One poll: list the open PRs of every configured repo, queue new and updated heads (non-draft,
 * no bots unless the repo opts in), drop PRs that closed, then start up to max_reviews_per_poll
 * reviews that have settled, outside quiet hours and unless a usage limit paused the queue.
 *
 * Polls never overlap (state/poll.lock); each review takes the run lock as usual, so a review
 * started by hand makes poll stop draining instead of waiting.
 */
export async function pollOnce(opts: PollOptions = {}): Promise<PollResult> {
	const paths = opts.paths ?? instancePaths(resolveHome());
	const now = opts.now ?? (() => new Date());
	const config = await loadConfig(paths);
	await mkdir(paths.state.root, { recursive: true });
	const release = await acquireRunLock(join(paths.state.root, 'poll.lock'), 'poll');
	try {
		const github = opts.github ?? ghGitHub(opts.token ?? (await readToken()));
		const notify = opts.notify ?? notifierFor(config.notify);
		const review = opts.reviewPr ?? reviewPr;
		const state = await readPollState(paths);
		const reviewed = await readReviewed(paths);
		const started = now();
		const result: PollResult = {
			at: started.toISOString(),
			repos: [],
			dropped: [],
			reviews: [],
			queueLength: 0
		};

		await checkToken(github, state, notify, started, result);
		await updateQueue(paths, config, github, reviewed, started, result);
		state.lastPollAt = started.toISOString();

		if (opts.review === false) result.notReviewing = 'disabled';
		else if (inQuietHours(config.quiet_hours, started)) result.notReviewing = 'quiet-hours';
		else if (state.pausedUntil && state.pausedUntil > started.toISOString()) {
			result.notReviewing = 'paused';
		} else {
			delete state.pausedUntil;
			delete state.pauseReason;
			await drain({
				paths,
				config,
				github,
				reviewed,
				state,
				notify,
				review,
				now,
				result,
				...(opts.signal && { signal: opts.signal })
			});
		}

		await writePollState(paths, state);
		result.queueLength = (await readQueue(paths)).length;
		if (state.pausedUntil) result.pausedUntil = state.pausedUntil;
		return result;
	} finally {
		await release();
	}
}

async function checkToken(
	github: GitHubPoll,
	state: PollState,
	notify: Notifier,
	now: Date,
	result: PollResult
): Promise<void> {
	let expiry: string | undefined;
	try {
		expiry = await github.tokenExpiry();
	} catch {
		return; // The repo listing below reports GitHub problems.
	}
	if (!expiry) return;
	result.tokenExpiry = expiry;
	const left = Date.parse(expiry) - now.getTime();
	const warnedRecently =
		state.tokenWarnedAt && now.getTime() - Date.parse(state.tokenWarnedAt) < DAY;
	if (left < TOKEN_WARN_DAYS * DAY && !warnedRecently) {
		const days = Math.max(0, Math.floor(left / DAY));
		await notify(
			'mreviewer: GitHub token expires soon',
			`The reviewer token expires in ${days} day(s) (${expiry.slice(0, 10)}). Regenerate it and update the Keychain.`
		);
		state.tokenWarnedAt = now.toISOString();
	}
}

async function updateQueue(
	paths: InstancePaths,
	config: Config,
	github: GitHubPoll,
	reviewed: Reviewed,
	now: Date,
	result: PollResult
): Promise<void> {
	const queue = new Map((await readQueue(paths)).map((i) => [i.ref, i]));
	const configured = new Set(config.repos.map((r) => r.name.toLowerCase()));
	const settleMs = config.settle_minutes * MINUTE;

	for (const repo of config.repos) {
		const [owner = '', name = ''] = repo.name.split('/');
		const entry: RepoPoll = { repo: repo.name, open: 0, queued: [] };
		result.repos.push(entry);
		if (repo.paused) {
			entry.skipped = 'paused';
			continue;
		}
		let prs;
		try {
			prs = await github.openPrs({ owner, repo: name });
		} catch (err) {
			// Keep this repo's queue as it is: a GitHub hiccup is not a closed PR.
			entry.error = firstLine(err);
			continue;
		}
		entry.open = prs.length;
		const eligible = new Set<string>();
		for (const pr of prs) {
			if (pr.isDraft || (pr.authorIsBot && !repo.review_bots)) continue;
			const ref = `${repo.name}#${pr.number}`;
			eligible.add(ref);
			const queued = queue.get(ref);
			if (reviewed[ref]?.headSha === pr.headSha) {
				if (queued) {
					await removeQueueItem(paths, queued);
					queue.delete(ref);
				}
				continue;
			}
			if (queued?.headSha === pr.headSha) continue;
			const item: QueueItem = {
				ref,
				owner,
				repo: name,
				number: pr.number,
				title: pr.title,
				author: pr.author,
				url: pr.url,
				headSha: pr.headSha,
				seenAt: now.toISOString(),
				notBefore: new Date(now.getTime() + settleMs).toISOString(),
				attempts: 0
			};
			await writeQueueItem(paths, item);
			queue.set(ref, item);
			entry.queued.push(ref);
		}
		for (const item of queue.values()) {
			const sameRepo = `${item.owner}/${item.repo}`.toLowerCase() === repo.name.toLowerCase();
			if (sameRepo && !eligible.has(item.ref)) {
				await removeQueueItem(paths, item);
				queue.delete(item.ref);
				result.dropped.push(item.ref);
			}
		}
	}
	// Repos removed from config.yaml: their PRs are no longer watched.
	for (const item of queue.values()) {
		if (!configured.has(`${item.owner}/${item.repo}`.toLowerCase())) {
			await removeQueueItem(paths, item);
			result.dropped.push(item.ref);
		}
	}
}

interface DrainInput {
	paths: InstancePaths;
	config: Config;
	github: GitHub & GitHubPoll;
	reviewed: Reviewed;
	state: PollState;
	notify: Notifier;
	review: (ref: string, opts: ReviewOptions) => Promise<ReviewResult>;
	now: () => Date;
	result: PollResult;
	signal?: AbortSignal;
}

async function drain(d: DrainInput): Promise<void> {
	const paused = new Set(d.config.repos.filter((r) => r.paused).map((r) => r.name.toLowerCase()));
	const at = d.now().toISOString();
	const ready = (await readQueue(d.paths))
		.filter((i) => i.notBefore <= at && !paused.has(`${i.owner}/${i.repo}`.toLowerCase()))
		.slice(0, d.config.max_reviews_per_poll);
	if (ready.length === 0) {
		d.result.notReviewing = 'nothing-ready';
		return;
	}

	for (const item of ready) {
		if (d.signal?.aborted) return;
		let r: ReviewResult;
		try {
			r = await d.review(item.ref, {
				github: d.github,
				...(d.signal && { signal: d.signal })
			});
		} catch (err) {
			if (isBusy(err)) {
				// A review started by hand holds the run lock: try again next poll.
				d.result.notReviewing = 'busy';
				return;
			}
			if (err instanceof HeadMovedError) {
				// The next poll queues the new head.
				await removeQueueItem(d.paths, item);
				d.result.reviews.push({ ref: item.ref, outcome: 'head-moved' });
				continue;
			}
			await failed(d, item, firstLine(err));
			continue;
		}

		// Stopped from outside (logout, uninstall): not the PR's fault, it stays queued as it was.
		if (r.outcome.aborted || d.signal?.aborted) return;

		const limit = usageLimit(r.outcome);
		if (limit) {
			// Not the PR's fault: keep it queued without counting an attempt, and pause the queue.
			const until =
				limit.until ?? new Date(d.now().getTime() + USAGE_PAUSE_MINUTES * MINUTE).toISOString();
			d.state.pausedUntil = until;
			d.state.pauseReason = 'usage limit';
			d.result.reviews.push({ ref: item.ref, outcome: 'usage-limit' });
			await d.notify(
				'mreviewer: usage limit',
				`Reviews are paused until ${new Date(until).toLocaleTimeString()}.`
			);
			return;
		}

		const clean = r.draftExists && r.outcome.exitCode === 0 && !r.outcome.result?.isError;
		if (!clean) {
			await failed(
				d,
				item,
				`the run did not finish cleanly (${r.outcome.result?.subtype ?? `exit ${r.outcome.exitCode}`})`
			);
			continue;
		}
		// reviewPr recorded the head in reviewed.json itself.
		const status = reviewedStatus(r.post.status);
		await removeQueueItem(d.paths, item);
		d.result.reviews.push({ ref: item.ref, outcome: 'reviewed', status, draftPath: r.draftPath });
		if (status === 'posted' && r.post.status === 'posted') {
			await d.notify(`mreviewer: posted ${item.ref}`, `${item.title}\n${r.post.url}`);
		} else if (status === 'awaiting-approval') {
			await d.notify(
				`mreviewer: review ready ${item.ref}`,
				`${item.title}\nmreviewer post ${item.ref}`
			);
		}
	}
}

async function failed(d: DrainInput, item: QueueItem, error: string): Promise<void> {
	const attempts = item.attempts + 1;
	if (attempts >= MAX_ATTEMPTS) {
		const entry: ReviewedEntry = {
			headSha: item.headSha,
			at: d.now().toISOString(),
			status: 'failed',
			error
		};
		d.reviewed[item.ref] = entry;
		await recordReviewed(d.paths, item.ref, entry);
		await removeQueueItem(d.paths, item);
		d.result.reviews.push({ ref: item.ref, outcome: 'failed', error });
		await d.notify(
			`mreviewer: review failed ${item.ref}`,
			`${error}\nRetry: mreviewer review ${item.ref}`
		);
		return;
	}
	const backoff = RETRY_BACKOFF_MINUTES * 2 ** (attempts - 1) * MINUTE;
	await writeQueueItem(d.paths, {
		...item,
		attempts,
		lastError: error,
		notBefore: new Date(d.now().getTime() + backoff).toISOString()
	});
	d.result.reviews.push({ ref: item.ref, outcome: 'retry', error });
}
