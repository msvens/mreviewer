import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunOutcome } from '../src/agent/launch.ts';
import type { GitHub, GitHubPoll, OpenPr } from '../src/github.ts';
import { instancePaths, type InstancePaths } from '../src/home.ts';
import { acquireRunLock, LockBusyError } from '../src/lock.ts';
import { inQuietHours, pollOnce, usageLimit } from '../src/poll/poll.ts';
import { readPollState, readQueue, readReviewed, recordReviewed } from '../src/poll/state.ts';
import type { ReviewResult } from '../src/review.ts';
import { HeadMovedError } from '../src/worktree.ts';

const T0 = new Date('2026-12-03T12:00:00Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

let root: string;
let paths: InstancePaths;
let clock: Date;
let prs: Record<string, OpenPr[]>;
let expiry: string | undefined;
let notes: string[];
let reviewed: string[];
let reviewMode: (ref: string) => 'ok' | 'fail' | 'limit' | 'moved' | 'busy' | 'posted';

const pr = (number: number, headSha: string, over: Partial<OpenPr> = {}): OpenPr => ({
	number,
	title: `PR ${number}`,
	url: `https://github.com/o/a/pull/${number}`,
	author: 'msvens',
	authorIsBot: false,
	isDraft: false,
	headSha,
	...over
});

const outcome = (over: Partial<RunOutcome> = {}): RunOutcome => ({
	runId: 'r',
	runDir: '/r',
	exitCode: 0,
	timedOut: false,
	aborted: false,
	refusedApiKey: false,
	init: undefined,
	result: { subtype: 'success', isError: false, text: 'ok', permissionDenials: [] },
	stderr: '',
	...over
});

const github = (): GitHub & GitHubPoll =>
	({
		openPrs: async (repo) => {
			const list = prs[`${repo.owner}/${repo.repo}`];
			if (!list) throw new Error('HTTP 502: Bad Gateway\nmore');
			return list;
		},
		tokenExpiry: async () => expiry
	}) as GitHub & GitHubPoll;

/** Stands in for reviewPr: records the call and the reviewed head, like the real one. */
async function fakeReview(ref: string): Promise<ReviewResult> {
	reviewed.push(ref);
	const mode = reviewMode(ref);
	if (mode === 'busy') throw new LockBusyError('/run.lock', 'someone');
	if (mode === 'moved') throw new HeadMovedError(1, 'a'.repeat(40), 'b'.repeat(40));
	const head = prs['o/a']?.find((p) => `o/a#${p.number}` === ref)?.headSha ?? 'x';
	const result = {
		ref,
		headSha: head,
		draftPath: `/d/${ref}.md`,
		draftExists: mode !== 'fail',
		recordPath: '/rec.json',
		worktreePath: '/wt',
		model: 'm',
		checks: {} as ReviewResult['checks'],
		outcome:
			mode === 'limit'
				? outcome({
						exitCode: 1,
						result: {
							subtype: 'error',
							isError: true,
							text: 'Claude AI usage limit reached|1796313600',
							permissionDenials: []
						}
					})
				: outcome(mode === 'fail' ? { exitCode: 1 } : {}),
		post:
			mode === 'posted'
				? { status: 'posted' as const, url: 'https://github.com/o/a/pull/1#r' }
				: { status: 'awaiting-approval' as const, reason: 'auto_post is off' }
	};
	if (result.draftExists && mode !== 'limit')
		await recordReviewed(paths, ref, {
			headSha: head,
			at: clock.toISOString(),
			status: mode === 'posted' ? 'posted' : 'awaiting-approval'
		});
	return result;
}

const poll = (over: object = {}) =>
	pollOnce({
		paths,
		github: github(),
		reviewPr: fakeReview,
		notify: async (title, message) => {
			notes.push(`${title} | ${message.split('\n')[0]}`);
		},
		now: () => clock,
		...over
	});

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'mreviewer-poll-'));
	paths = instancePaths(join(root, 'inst'));
	await mkdir(paths.config.root, { recursive: true });
	await writeFile(
		paths.config.configYaml,
		[
			'projects_root: /p',
			'settle_minutes: 10',
			'max_reviews_per_poll: 2',
			'repos:',
			'  - { name: o/a, path: a, stack: go }',
			'  - { name: o/b, path: b, stack: go, paused: true }',
			''
		].join('\n')
	);
	clock = T0;
	prs = { 'o/a': [], 'o/b': [] };
	expiry = undefined;
	notes = [];
	reviewed = [];
	reviewMode = () => 'ok';
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('pollOnce: queueing', () => {
	it('queues non-draft human PRs and waits for them to settle', async () => {
		prs['o/a'] = [
			pr(1, 'h1'),
			pr(2, 'h2', { isDraft: true }),
			pr(3, 'h3', { author: 'dependabot[bot]', authorIsBot: true })
		];
		const r = await poll();
		expect(r.repos).toEqual([
			{ repo: 'o/a', open: 3, queued: ['o/a#1'] },
			{ repo: 'o/b', open: 0, queued: [], skipped: 'paused' }
		]);
		expect(r.notReviewing).toBe('nothing-ready');
		expect(reviewed).toEqual([]);
		const [item] = await readQueue(paths);
		expect(item).toMatchObject({
			ref: 'o/a#1',
			headSha: 'h1',
			notBefore: minutes(10).toISOString()
		});

		clock = minutes(11);
		const later = await poll();
		expect(reviewed).toEqual(['o/a#1']);
		expect(later.reviews).toEqual([
			{ ref: 'o/a#1', outcome: 'reviewed', status: 'awaiting-approval', draftPath: '/d/o/a#1.md' }
		]);
		expect(later.queueLength).toBe(0);
		expect(notes).toEqual(['mreviewer: review ready o/a#1 | PR 1']);
	});

	it('includes bots when the repo opts in', async () => {
		await writeFile(
			paths.config.configYaml,
			'projects_root: /p\nrepos:\n  - { name: o/a, path: a, stack: go, review_bots: true }\n'
		);
		prs['o/a'] = [pr(3, 'h3', { author: 'renovate[bot]', authorIsBot: true })];
		expect((await poll()).repos[0]?.queued).toEqual(['o/a#3']);
	});

	it('does not re-queue a reviewed head, and re-queues a new head with a fresh settle time', async () => {
		prs['o/a'] = [pr(1, 'h1')];
		await poll();
		clock = minutes(11);
		await poll();
		expect(reviewed).toEqual(['o/a#1']);

		clock = minutes(30);
		expect((await poll()).repos[0]?.queued).toEqual([]);

		prs['o/a'] = [pr(1, 'h2')];
		clock = minutes(40);
		expect((await poll()).repos[0]?.queued).toEqual(['o/a#1']);
		// A push during the settle time restarts it.
		prs['o/a'] = [pr(1, 'h3')];
		clock = minutes(45);
		await poll();
		clock = minutes(52);
		await poll();
		expect(reviewed).toEqual(['o/a#1']);
		clock = minutes(56);
		await poll();
		expect(reviewed).toEqual(['o/a#1', 'o/a#1']);
		expect((await readReviewed(paths))['o/a#1']?.headSha).toBe('h3');
	});

	it('drops PRs that closed or went back to draft, and repos no longer configured', async () => {
		prs['o/a'] = [pr(1, 'h1'), pr(2, 'h2')];
		await poll();
		prs['o/a'] = [pr(2, 'h2', { isDraft: true })];
		const r = await poll();
		expect(r.dropped.sort()).toEqual(['o/a#1', 'o/a#2']);

		prs['o/a'] = [pr(5, 'h5')];
		await poll();
		await writeFile(paths.config.configYaml, 'projects_root: /p\nrepos: []\n');
		expect((await poll()).dropped).toEqual(['o/a#5']);
		expect(await readQueue(paths)).toEqual([]);
	});

	it('keeps a repo queue when GitHub fails to list it', async () => {
		prs['o/a'] = [pr(1, 'h1')];
		await poll({ review: false });
		delete prs['o/a'];
		const r = await poll({ review: false });
		expect(r.repos[0]?.error).toBe('HTTP 502: Bad Gateway');
		expect(r.dropped).toEqual([]);
		expect(await readQueue(paths)).toHaveLength(1);
		expect(r.notReviewing).toBe('disabled');
	});
});

describe('pollOnce: reviewing', () => {
	beforeEach(async () => {
		prs['o/a'] = [pr(1, 'h1'), pr(2, 'h2'), pr(3, 'h3')];
		await poll();
		clock = minutes(11);
	});

	it('starts at most max_reviews_per_poll reviews', async () => {
		const r = await poll();
		expect(reviewed).toEqual(['o/a#1', 'o/a#2']);
		expect(r.queueLength).toBe(1);
	});

	it('retries a failed review with backoff, then records it as failed', async () => {
		reviewMode = (ref) => (ref === 'o/a#1' ? 'fail' : 'ok');
		const first = await poll();
		expect(first.reviews[0]).toMatchObject({ ref: 'o/a#1', outcome: 'retry' });
		const item = (await readQueue(paths)).find((i) => i.ref === 'o/a#1');
		expect(item).toMatchObject({ attempts: 1, notBefore: minutes(41).toISOString() });

		clock = minutes(42);
		await poll();
		clock = minutes(42 + 61);
		const last = await poll();
		expect(last.reviews.find((x) => x.ref === 'o/a#1')?.outcome).toBe('failed');
		expect((await readReviewed(paths))['o/a#1']).toMatchObject({ headSha: 'h1', status: 'failed' });
		expect(notes.some((n) => n.startsWith('mreviewer: review failed o/a#1'))).toBe(true);
		// A failed head is not queued again; a new head is.
		clock = minutes(200);
		expect((await poll()).repos[0]?.queued).toEqual([]);
	});

	it('pauses the queue on a usage limit until the reset, without using up attempts', async () => {
		reviewMode = () => 'limit';
		const r = await poll();
		expect(r.reviews).toEqual([{ ref: 'o/a#1', outcome: 'usage-limit' }]);
		const until = new Date(1796313600 * 1000).toISOString();
		expect(r.pausedUntil).toBe(until);
		expect((await readQueue(paths))[0]?.attempts).toBe(0);

		reviewMode = () => 'ok';
		reviewed = [];
		clock = minutes(20);
		expect((await poll()).notReviewing).toBe('paused');
		expect(reviewed).toEqual([]);
		clock = new Date(Date.parse(until) + 60_000);
		await poll();
		expect(reviewed).toEqual(['o/a#1', 'o/a#2']);
		expect((await readPollState(paths)).pausedUntil).toBeUndefined();
	});

	it('stops draining when a review by hand holds the run lock', async () => {
		reviewMode = () => 'busy';
		const r = await poll();
		expect(r.notReviewing).toBe('busy');
		expect(r.queueLength).toBe(3);
	});

	it('drops an item whose head moved; the next poll queues the new head', async () => {
		reviewMode = (ref) => (ref === 'o/a#1' ? 'moved' : 'ok');
		const r = await poll();
		expect(r.reviews[0]).toEqual({ ref: 'o/a#1', outcome: 'head-moved' });
		prs['o/a'] = [pr(1, 'h1b'), pr(2, 'h2'), pr(3, 'h3')];
		expect((await poll({ review: false })).repos[0]?.queued).toEqual(['o/a#1']);
	});

	it('waits during quiet hours but still updates the queue', async () => {
		const local = new Date(clock);
		const hh = String(local.getHours()).padStart(2, '0');
		const next = String((local.getHours() + 1) % 24).padStart(2, '0');
		await writeFile(
			paths.config.configYaml,
			`projects_root: /p\nquiet_hours: '${hh}:00-${next}:00'\nrepos:\n  - { name: o/a, path: a, stack: go }\n`
		);
		prs['o/a'] = [pr(1, 'h1'), pr(4, 'h4')];
		const r = await poll();
		expect(r.notReviewing).toBe('quiet-hours');
		expect(r.repos[0]?.queued).toEqual(['o/a#4']);
		expect(reviewed).toEqual([]);
	});

	it('stops on abort (logout, uninstall): the PR stays queued and no attempt is used', async () => {
		const controller = new AbortController();
		const r = await poll({
			signal: controller.signal,
			reviewPr: async (ref: string) => {
				reviewed.push(ref);
				controller.abort();
				return {
					...(await fakeReview('o/a#none')),
					outcome: outcome({ aborted: true, exitCode: null })
				};
			}
		});
		expect(reviewed[0]).toBe('o/a#1');
		expect(r.reviews).toEqual([]);
		const queue = await readQueue(paths);
		expect(queue).toHaveLength(3);
		expect(queue.every((i) => i.attempts === 0)).toBe(true);
	});

	it('notifies a posted review with its URL', async () => {
		reviewMode = () => 'posted';
		await poll();
		expect(notes[0]).toBe('mreviewer: posted o/a#1 | PR 1');
	});
});

describe('pollOnce: housekeeping', () => {
	it('warns about the token at most once a day in the last 14 days', async () => {
		expiry = minutes(10 * 24 * 60).toISOString();
		await poll();
		await poll();
		expect(notes.filter((n) => n.includes('token expires'))).toHaveLength(1);
		expect(notes[0]).toContain('expires in 10 day(s)');
		clock = minutes(25 * 60);
		await poll();
		expect(notes.filter((n) => n.includes('token expires'))).toHaveLength(2);

		notes = [];
		expiry = minutes(60 * 24 * 60).toISOString();
		clock = minutes(60 * 60);
		await poll();
		expect(notes).toEqual([]);
	});

	it('never overlaps another poll', async () => {
		await mkdir(paths.state.root, { recursive: true });
		const release = await acquireRunLock(join(paths.state.root, 'poll.lock'), 'poll');
		await expect(poll()).rejects.toThrow(LockBusyError);
		await release();
	});
});

describe('helpers', () => {
	it('knows quiet hours, wrapping midnight', () => {
		const at = (h: number, m = 0) => new Date(2026, 0, 1, h, m);
		expect(inQuietHours('22:00-08:00', at(23))).toBe(true);
		expect(inQuietHours('22:00-08:00', at(7, 59))).toBe(true);
		expect(inQuietHours('22:00-08:00', at(8))).toBe(false);
		expect(inQuietHours('12:00-13:30', at(13, 15))).toBe(true);
		expect(inQuietHours('12:00-13:30', at(14))).toBe(false);
		expect(inQuietHours(undefined, at(23))).toBe(false);
	});

	it('recognises a usage limit by status or message', () => {
		expect(usageLimit(outcome())).toBeUndefined();
		const r = { subtype: 'error', isError: true, text: '', permissionDenials: [] };
		expect(usageLimit(outcome({ result: { ...r, apiErrorStatus: 429 } }))).toEqual({});
		expect(
			usageLimit(outcome({ result: { ...r, text: 'Claude AI usage limit reached|1796313600' } }))
		).toEqual({ until: new Date(1796313600 * 1000).toISOString() });
	});
});
