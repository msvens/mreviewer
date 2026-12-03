import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { InstancePaths } from '../home.ts';

/**
 * The poller's state, all files in state/ so the CLI, launchd and the UI see the same thing:
 *
 * - state/queue/<owner>-<repo>-<N>.json: one item per PR waiting for review. A new head replaces
 *   the item (and restarts its settle time);
 * - state/reviewed.json: the last head reviewed per PR, and how it went;
 * - state/poll.json: when poll last ran, whether the queue is paused (usage limit) and when the
 *   token expiry warning last went out.
 */

export interface QueueItem {
	/** owner/repo#N */
	ref: string;
	owner: string;
	repo: string;
	number: number;
	title: string;
	author: string;
	url: string;
	headSha: string;
	/** When poll first saw this head. */
	seenAt: string;
	/** Not reviewed before this: seenAt + settle_minutes, later after a failed attempt. */
	notBefore: string;
	/** Failed attempts so far. */
	attempts: number;
	lastError?: string;
}

export type ReviewedStatus = 'awaiting-approval' | 'posted' | 'not-posted' | 'failed';

/** reviewed.json status from a review's post outcome. A failed auto-post keeps the draft. */
export function reviewedStatus(
	post: 'posted' | 'awaiting-approval' | 'not-posted' | 'failed'
): ReviewedStatus {
	if (post === 'posted') return 'posted';
	return post === 'not-posted' ? 'not-posted' : 'awaiting-approval';
}

export interface ReviewedEntry {
	headSha: string;
	at: string;
	status: ReviewedStatus;
	draftPath?: string;
	recordPath?: string;
	error?: string;
}

/** ref → the last head reviewed (or given up on). */
export type Reviewed = Record<string, ReviewedEntry>;

export interface PollState {
	lastPollAt?: string;
	/** The queue does not start reviews before this (a usage limit was hit). */
	pausedUntil?: string;
	pauseReason?: string;
	tokenWarnedAt?: string;
}

const json = (v: unknown) => `${JSON.stringify(v, null, '\t')}\n`;

/** Write via a temp file and rename, so a concurrent reader never sees half a file. */
export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	const tmp = `${path}.tmp-${process.pid}`;
	await writeFile(tmp, json(value));
	await rename(tmp, path);
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
	try {
		return JSON.parse(await readFile(path, 'utf8')) as T;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
		throw err;
	}
}

export const queueFile = (paths: InstancePaths, owner: string, repo: string, number: number) =>
	join(paths.state.queue, `${owner}-${repo}-${number}.json`);

export async function readQueue(paths: InstancePaths): Promise<QueueItem[]> {
	if (!existsSync(paths.state.queue)) return [];
	const items: QueueItem[] = [];
	for (const f of await readdir(paths.state.queue)) {
		if (!f.endsWith('.json')) continue;
		items.push(await readJson<QueueItem>(join(paths.state.queue, f), {} as QueueItem));
	}
	return items.sort((a, b) => a.notBefore.localeCompare(b.notBefore) || a.ref.localeCompare(b.ref));
}

export const writeQueueItem = (paths: InstancePaths, item: QueueItem) =>
	writeJsonAtomic(queueFile(paths, item.owner, item.repo, item.number), item);

export const removeQueueItem = (paths: InstancePaths, item: QueueItem) =>
	rm(queueFile(paths, item.owner, item.repo, item.number), { force: true });

export const readReviewed = (paths: InstancePaths) => readJson<Reviewed>(paths.state.reviewed, {});

/**
 * Record one PR's reviewed head. Re-reads the file and changes only this entry, so a review run
 * by hand and a poll running at the same time don't overwrite each other's entries.
 */
export async function recordReviewed(
	paths: InstancePaths,
	ref: string,
	entry: ReviewedEntry
): Promise<void> {
	const all = await readReviewed(paths);
	all[ref] = entry;
	await writeJsonAtomic(paths.state.reviewed, all);
}

export const pollStateFile = (paths: InstancePaths) => join(paths.state.root, 'poll.json');
export const readPollState = (paths: InstancePaths) =>
	readJson<PollState>(pollStateFile(paths), {});
export const writePollState = (paths: InstancePaths, s: PollState) =>
	writeJsonAtomic(pollStateFile(paths), s);
