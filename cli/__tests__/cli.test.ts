import { describe, expect, it } from 'vitest';
import type { Deps } from '../src/cli.ts';
import type {
	PollResult,
	BootstrapOptions,
	BootstrapResult,
	FileDiff,
	GatherOptions,
	GatherResult,
	PostOutcome,
	PreparedPost,
	Proposal,
	RepoInventory,
	ReviewOptions,
	ReviewResult
} from '@mreviewer/core';
import {
	BootstrapError,
	ConfigError,
	LockBusyError,
	PostError,
	ProposalError
} from '@mreviewer/core';
import { run } from '../src/cli.ts';

const capture = () => {
	const out: string[] = [];
	const err: string[] = [];
	return { io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) }, out, err };
};

const result = (overrides: Partial<ReviewResult> = {}): ReviewResult => ({
	ref: 'a/b#1',
	headSha: 'abc1234'.padEnd(40, '0'),
	draftPath: '/i/state/drafts/b-1-abc1234.md',
	draftExists: true,
	recordPath: '/i/state/logs/runs/r.json',
	worktreePath: '/i/state/worktrees/b-1-abc1234',
	model: 'claude-opus-5-5',
	checks: {
		ran: true,
		toolchain: 'pnpm',
		setup: [{ name: 'install', phase: 'install', command: 'pnpm install', status: 'passed' }],
		checks: [
			{ name: 'typecheck', phase: 'check', command: 'pnpm run typecheck', status: 'passed' },
			{ name: 'test', phase: 'check', command: 'pnpm run test', status: 'failed' }
		],
		dependencyDirs: [],
		restoredFiles: [],
		sandbox: { network: 'none', localhost: false }
	},
	outcome: {
		runId: 'r',
		runDir: '/i/state/run/r',
		exitCode: 0,
		timedOut: false,
		aborted: false,
		refusedApiKey: false,
		init: undefined,
		result: {
			subtype: 'success',
			isError: false,
			text: '',
			permissionDenials: [],
			numTurns: 12,
			durationMs: 95_000
		},
		stderr: ''
	},
	post: { status: 'awaiting-approval', reason: 'auto_post is off for a/b' },
	...overrides
});

const noPost: Deps['postDraft'] = async () => {
	throw new Error('unexpected post');
};
const noReview: Deps['reviewPr'] = async () => {
	throw new Error('unexpected review');
};
const noGather: Deps['gatherBootstrap'] = async () => {
	throw new Error('unexpected bootstrap');
};
const noRun: Deps['runBootstrap'] = async () => {
	throw new Error('unexpected bootstrap run');
};
const unexpected = async (): Promise<never> => {
	throw new Error('unexpected proposals call');
};
const noPoll: Deps['pollOnce'] = async () => {
	throw new Error('unexpected poll');
};
const noQueue: Deps['queue'] = async () => {
	throw new Error('unexpected queue');
};
const noUi: Deps['ui'] = async () => {
	throw new Error('unexpected ui');
};
const noUiService: Deps['uiService'] = {
	install: unexpected,
	uninstall: unexpected,
	status: unexpected,
	link: unexpected,
	rotate: unexpected
};
const noScheduler: Deps['scheduler'] = {
	install: unexpected,
	uninstall: unexpected,
	status: unexpected
};
const noProposals: Deps['proposals'] = {
	list: unexpected,
	show: unexpected,
	approve: unexpected,
	reject: unexpected
};

const HEAD = 'a'.repeat(40);
const prepared = (): PreparedPost => ({
	draftPath: '/i/state/drafts/b-1-aaaaaaa.md',
	recordPath: '/i/state/drafts/b-1-aaaaaaa.posted.json',
	draft: {
		ref: { owner: 'a', repo: 'b', number: 1 },
		title: 'T',
		headSha: HEAD,
		findings: [],
		body: 'Head: …'
	},
	currentHeadSha: HEAD,
	review: {
		payload: {
			commit_id: HEAD,
			event: 'COMMENT',
			body: '[bot]\n\nHead: …\n',
			comments: [
				{
					path: 'src/x.ts',
					line: 9,
					start_line: 7,
					side: 'RIGHT',
					body: '[bot]\n\n**[nit] Tidy**\n\nx'
				}
			]
		},
		bodyOnly: []
	}
});

describe('mreviewer CLI', () => {
	it('prints usage for help and fails without a command', async () => {
		const c = capture();
		expect(await run(['help'], c.io)).toBe(0);
		expect(c.out.join('\n')).toContain('review <owner/repo#N');
		expect(await run([], capture().io)).toBe(1);
	});

	it('passes the ref and flags to reviewPr and prints a summary', async () => {
		const c = capture();
		let call: [string, ReviewOptions] | undefined;
		const code = await run(['review', 'a/b#1', '--model', 'm', '--keep-worktree'], c.io, {
			reviewPr: async (ref, opts) => {
				call = [ref, opts];
				return result();
			},
			postDraft: noPost,
			gatherBootstrap: noGather,
			runBootstrap: noRun,
			pollOnce: noPoll,
			queue: noQueue,
			scheduler: noScheduler,
			ui: noUi,
			uiService: noUiService,
			proposals: noProposals
		});
		expect(code).toBe(0);
		expect(call).toEqual(['a/b#1', { model: 'm', keepWorktree: true }]);
		expect(c.out.join('\n')).toContain('draft:   /i/state/drafts/b-1-abc1234.md');
		expect(c.out.join('\n')).toContain('duration: 95s');
		expect(c.out.join('\n')).toContain('checks:  1 passed, 1 failed');
		expect(c.out.join('\n')).toContain(
			'post:    awaiting approval (auto_post is off for a/b): mreviewer post a/b#1'
		);
	});

	it('passes a valid --run-id through and refuses anything else', async () => {
		const deps = {
			postDraft: noPost,
			gatherBootstrap: noGather,
			runBootstrap: noRun,
			pollOnce: noPoll,
			queue: noQueue,
			scheduler: noScheduler,
			ui: noUi,
			uiService: noUiService,
			proposals: noProposals
		};
		let opts: ReviewOptions | undefined;
		const id = '2026-12-15T10-00-00-000Z-0123abcd';
		expect(
			await run(['review', 'a/b#1', '--run-id', id], capture().io, {
				...deps,
				reviewPr: async (_ref, o) => {
					opts = o;
					return result();
				}
			})
		).toBe(0);
		expect(opts).toEqual({ runId: id });
		const c = capture();
		expect(
			await run(['review', 'a/b#1', '--run-id', '../../etc'], c.io, { ...deps, reviewPr: noReview })
		).toBe(1);
		expect(c.err.join('\n')).toContain('Not a run id');
	});

	it('exits non-zero and says why when no draft was written', async () => {
		const c = capture();
		const code = await run(['review', 'a/b#1'], c.io, {
			reviewPr: async () => result({ draftExists: false }),
			postDraft: noPost,
			gatherBootstrap: noGather,
			runBootstrap: noRun,
			pollOnce: noPoll,
			queue: noQueue,
			scheduler: noScheduler,
			ui: noUi,
			uiService: noUiService,
			proposals: noProposals
		});
		expect(code).toBe(2);
		expect(c.err.join('\n')).toContain('No draft was written');
	});

	it('shows known errors without a stack trace', async () => {
		const c = capture();
		const code = await run(['review', 'a/b#1'], c.io, {
			reviewPr: async () => {
				throw new ConfigError('a/b is not in config.yaml repos');
			},
			postDraft: noPost,
			gatherBootstrap: noGather,
			runBootstrap: noRun,
			pollOnce: noPoll,
			queue: noQueue,
			scheduler: noScheduler,
			ui: noUi,
			uiService: noUiService,
			proposals: noProposals
		});
		expect(code).toBe(2);
		expect(c.err).toEqual(['a/b is not in config.yaml repos']);
	});

	it('rejects bad arguments', async () => {
		expect(await run(['review'], capture().io)).toBe(1);
		expect(await run(['review', 'a/b#1', 'extra'], capture().io)).toBe(1);
		expect(await run(['review', 'a/b#1', '--nope'], capture().io)).toBe(1);
		expect(await run(['frobnicate'], capture().io)).toBe(1);
	});
});

describe('mreviewer post', () => {
	const deps = (outcome: (opts: Parameters<Deps['postDraft']>[1]) => Promise<PostOutcome>) => {
		const calls: [string, Parameters<Deps['postDraft']>[1]][] = [];
		return {
			calls,
			deps: {
				reviewPr: noReview,
				gatherBootstrap: noGather,
				runBootstrap: noRun,
				pollOnce: noPoll,
				queue: noQueue,
				scheduler: noScheduler,
				ui: noUi,
				uiService: noUiService,
				proposals: noProposals,
				postDraft: async (input: string, opts: Parameters<Deps['postDraft']>[1]) => {
					calls.push([input, opts]);
					return outcome(opts);
				}
			} satisfies Deps
		};
	};
	/** Behaves like postDraft: confirm decides, no confirm means preview. */
	const like = async (opts: Parameters<Deps['postDraft']>[1]): Promise<PostOutcome> => {
		const p = prepared();
		if (!opts.confirm) return { status: 'previewed', prepared: p };
		if (!(await opts.confirm(p))) return { status: 'declined', prepared: p };
		return {
			status: 'posted',
			prepared: p,
			record: {
				ref: 'a/b#1',
				reviewId: 1,
				url: 'https://github.com/a/b/pull/1#pullrequestreview-1',
				postedAt: '',
				headSha: HEAD,
				inline: 1,
				fileLevel: 0,
				bodyOnly: 0
			}
		};
	};

	it('previews with --dry-run and posts nothing', async () => {
		const c = capture();
		const d = deps(like);
		expect(await run(['post', 'a/b#1', '--dry-run'], c.io, d.deps)).toBe(0);
		expect(d.calls[0]?.[1].confirm).toBeUndefined();
		const out = c.out.join('\n');
		expect(out).toContain('a/b#1 (reviewed aaaaaaa) as a Comment review');
		expect(out).toContain('inline:    src/x.ts:7-9  [nit] Tidy');
		expect(out).toContain('--- review body ---\n[bot]');
	});

	it('asks before posting and stops on no', async () => {
		const asked: string[] = [];
		const c = capture();
		const io = {
			...c.io,
			ask: async (q: string) => {
				asked.push(q);
				return false;
			}
		};
		expect(await run(['post', 'a/b#1'], io, deps(like).deps)).toBe(3);
		expect(asked).toEqual(['Post this review?']);
		expect(c.err).toEqual(['Not posted.']);
	});

	it('posts on yes, and with --yes without asking', async () => {
		const c = capture();
		expect(await run(['post', 'a/b#1'], { ...c.io, ask: async () => true }, deps(like).deps)).toBe(
			0
		);
		expect(c.out.at(-1)).toBe('Posted: https://github.com/a/b/pull/1#pullrequestreview-1');
		const d = deps(like);
		expect(
			await run(['post', 'x.md', '--yes', '--force', '--allow-stale'], capture().io, d.deps)
		).toBe(0);
		expect(d.calls[0]?.[1]).toMatchObject({ force: true, allowStale: true });
	});

	it('refuses to post without a terminal unless --yes', async () => {
		const c = capture();
		const d = deps(like);
		expect(await run(['post', 'a/b#1'], c.io, d.deps)).toBe(1);
		expect(c.err[0]).toMatch(/pass --yes/);
		expect(d.calls).toEqual([]);
	});

	it('shows refusals without a stack trace', async () => {
		const c = capture();
		const d = deps(async () => {
			throw new PostError('b-1-aaaaaaa.md was already posted (url).');
		});
		expect(await run(['post', 'a/b#1', '--yes'], c.io, d.deps)).toBe(2);
		expect(c.err).toEqual(['b-1-aaaaaaa.md was already posted (url).']);
	});
});

describe('mreviewer bootstrap', () => {
	const repo = (o: Partial<RepoInventory>): RepoInventory => ({
		path: 'p',
		commits: 10,
		yourCommits: 9,
		stacks: ['sveltekit', 'typescript'],
		versions: {},
		workspace: false,
		owned: true,
		configured: false,
		lastCommit: '2026-11-30T10:00:00Z',
		...o
	});
	const gathered: GatherResult = {
		runId: 'r1',
		dir: '/i/state/run/r1/bootstrap',
		inventoryPath: '/i/state/run/r1/bootstrap/inventory.json',
		login: 'msvens',
		since: '2025-12-03T08:00:00Z',
		root: '/Users/u/projects',
		repos: [
			repo({ name: 'msvens/chess', configured: true }),
			repo({ name: 'msvens/go-svc', stacks: ['go'] }),
			repo({ name: 'someone/lib', owned: false })
		],
		history: [
			{
				name: 'msvens/chess',
				fixCommits: 5,
				fixesAfterPr: 2,
				yourFeedback: 0,
				automated: 0,
				files: {},
				errors: []
			},
			{
				name: 'msvens/go-svc',
				fixCommits: 1,
				fixesAfterPr: 0,
				yourFeedback: 3,
				automated: 1,
				files: {},
				errors: ['review feedback: HTTP 403']
			}
		]
	};
	const deps = (gather: Deps['gatherBootstrap']): Deps => ({
		reviewPr: noReview,
		postDraft: noPost,
		gatherBootstrap: gather,
		runBootstrap: noRun,
		pollOnce: noPoll,
		queue: noQueue,
		scheduler: noScheduler,
		ui: noUi,
		uiService: noUiService,
		proposals: noProposals
	});

	it('passes --months and prints one line per owned repo', async () => {
		const c = capture();
		let opts: GatherOptions | undefined;
		const code = await run(
			['bootstrap', '--months', '6'],
			c.io,
			deps(async (o) => {
				opts = o;
				return gathered;
			})
		);
		expect(code).toBe(0);
		expect(opts).toEqual({ months: 6 });
		const out = c.out.join('\n');
		expect(out).toContain('3 git checkouts under /Users/u/projects; 2 owned by msvens');
		expect(out).toContain(
			'msvens/chess  sveltekit+typescript  last 2026-11-30  9/10 commits yours  5 fixes (2 after a PR they touch)  0 comments by you  [configured]'
		);
		expect(out).toContain('3 comments by you (1 look automated)');
		expect(out).toContain('! review feedback: HTTP 403');
		expect(out).toContain('(1 checkouts not owned by msvens: inventory only)');
		expect(out).toContain('inventory: /i/state/run/r1/bootstrap/inventory.json');
	});

	it('rejects a bad --months and shows known errors without a stack trace', async () => {
		expect(await run(['bootstrap', '--months', '0'], capture().io, deps(noGather))).toBe(1);
		expect(await run(['bootstrap', '--months', 'x'], capture().io, deps(noGather))).toBe(1);
		const c = capture();
		const code = await run(
			['bootstrap'],
			c.io,
			deps(async () => {
				throw new LockBusyError('/i/state/run.lock', '123 a/b#1');
			})
		);
		expect(code).toBe(2);
		expect(c.err[0]).toMatch(/^Another run holds/);
	});
});

describe('mreviewer bootstrap --stack', () => {
	const proposal: Proposal = {
		id: 'bootstrap-go-r1',
		kind: 'bootstrap',
		subject: 'go',
		createdAt: '2026-12-03T10:00:00Z',
		runId: 'r1',
		status: 'pending',
		files: [
			{ path: 'conventions/go.md', action: 'replace', status: 'pending' },
			{ path: 'repos.yaml', action: 'merge', status: 'pending' }
		],
		ignored: [{ path: 'tools/x.sh', reason: 'not a file a proposal may change' }]
	};
	const ran = (o: Partial<BootstrapResult> = {}): BootstrapResult =>
		({
			stack: 'go',
			model: 'm',
			gathered: {} as GatherResult,
			repos: [{ name: 'msvens/svc' }, { name: 'msvens/img' }] as RepoInventory[],
			proposalDir: '/i/state/proposals/bootstrap-go-r1',
			proposal,
			outcome: {
				runId: 'r1',
				runDir: '/i/state/run/r1',
				exitCode: 0,
				timedOut: false,
				aborted: false,
				refusedApiKey: false,
				init: undefined,
				result: {
					subtype: 'success',
					isError: false,
					numTurns: 40,
					durationMs: 300_000,
					costUsd: 0,
					text: '',
					permissionDenials: []
				},
				stderr: ''
			},
			recordPath: '/i/state/logs/runs/r1.json',
			...o
		}) as BootstrapResult;
	const deps = (runBootstrap: Deps['runBootstrap']): Deps => ({
		reviewPr: noReview,
		postDraft: noPost,
		gatherBootstrap: noGather,
		runBootstrap,
		pollOnce: noPoll,
		queue: noQueue,
		scheduler: noScheduler,
		ui: noUi,
		uiService: noUiService,
		proposals: noProposals
	});

	it('runs the stack and says how to review the proposal', async () => {
		const c = capture();
		let opts: BootstrapOptions | undefined;
		const code = await run(
			['bootstrap', '--stack', 'go', '--model', 'x', '--months', '6'],
			c.io,
			deps(async (o) => {
				opts = o;
				return ran();
			})
		);
		expect(code).toBe(0);
		expect(opts).toEqual({ stack: 'go', months: 6, model: 'x' });
		const out = c.out.join('\n');
		expect(out).toContain('bootstrap go with m: msvens/svc, msvens/img');
		expect(out).toContain('turns:    40   duration: 300s');
		expect(out).toContain('    conventions/go.md');
		expect(out).toContain('    ignored tools/x.sh: not a file a proposal may change');
		expect(out).toContain('review:   mreviewer proposals show bootstrap-go-r1');
	});

	it('fails when the agent proposed nothing or the run failed', async () => {
		const c = capture();
		expect(
			await run(
				['bootstrap', '--stack', 'go'],
				c.io,
				deps(async () => ran({ proposal: undefined }))
			)
		).toBe(2);
		expect(c.err).toContain('The agent proposed nothing.');
		const failed = ran();
		failed.outcome.exitCode = 1;
		expect(
			await run(
				['bootstrap', '--stack', 'go'],
				capture().io,
				deps(async () => failed)
			)
		).toBe(2);
	});

	it('rejects --model without --stack and shows bootstrap errors plainly', async () => {
		expect(await run(['bootstrap', '--model', 'x'], capture().io, deps(noRun))).toBe(1);
		const c = capture();
		const code = await run(
			['bootstrap', '--stack', 'rust'],
			c.io,
			deps(async () => {
				throw new BootstrapError('No repos of stack "rust" that you own (stacks: go)');
			})
		);
		expect(code).toBe(2);
		expect(c.err).toEqual(['No repos of stack "rust" that you own (stacks: go)']);
	});
});

describe('mreviewer proposals', () => {
	const p = (o: Partial<Proposal> = {}): Proposal => ({
		id: 'bootstrap-go-r1',
		kind: 'bootstrap',
		subject: 'go',
		createdAt: 't',
		runId: 'r1',
		status: 'pending',
		files: [
			{ path: 'conventions/go.md', action: 'replace', status: 'approved' },
			{ path: 'repos.yaml', action: 'merge', status: 'pending' }
		],
		ignored: [],
		...o
	});
	const calls: string[] = [];
	const deps = (overrides: Partial<Deps['proposals']> = {}): Deps => ({
		reviewPr: noReview,
		postDraft: noPost,
		gatherBootstrap: noGather,
		runBootstrap: noRun,
		pollOnce: noPoll,
		queue: noQueue,
		scheduler: noScheduler,
		ui: noUi,
		uiService: noUiService,
		proposals: { ...noProposals, ...overrides }
	});

	it('lists proposals with approved files ticked', async () => {
		const c = capture();
		expect(await run(['proposals'], c.io, deps({ list: async () => [p()] }))).toBe(0);
		expect(c.out).toEqual([
			'bootstrap-go-r1  pending  bootstrap go  conventions/go.md ✓, repos.yaml'
		]);
		const empty = capture();
		await run(['proposals', 'list'], empty.io, deps({ list: async () => [] }));
		expect(empty.out).toEqual(['No proposals.']);
	});

	it('shows notes and diffs, then how to approve', async () => {
		const c = capture();
		const diffs: FileDiff[] = [
			{
				path: 'conventions/go.md',
				action: 'replace',
				status: 'pending',
				target: '/i/config/conventions/go.md',
				diff: '+- rule\n'
			},
			{
				path: 'repos.yaml',
				action: 'merge',
				status: 'pending',
				target: '/i/config/config.yaml',
				diff: ''
			}
		];
		const code = await run(
			['proposals', 'show', 'bootstrap-go'],
			c.io,
			deps({
				show: async (id) => (calls.push(`show ${id}`), { proposal: p(), notes: '# Notes\n', diffs })
			})
		);
		expect(code).toBe(0);
		const out = c.out.join('\n');
		expect(calls).toContain('show bootstrap-go');
		expect(out).toContain('# Notes');
		expect(out).toContain(
			'=== conventions/go.md (replace, pending) → /i/config/conventions/go.md\n+- rule'
		);
		expect(out).toContain('=== repos.yaml (merge, pending) → /i/config/config.yaml\n(no change)');
		expect(out).toContain('Approve: mreviewer proposals approve bootstrap-go-r1 [file…]');
	});

	it('approves the named files and rejects', async () => {
		const c = capture();
		let got: [string, string[]] | undefined;
		await run(
			['proposals', 'approve', 'bootstrap-go-r1', 'repos.yaml'],
			c.io,
			deps({
				approve: async (id, files) => {
					got = [id, files];
					return { proposal: p({ status: 'approved' }), applied: ['/i/config/config.yaml'] };
				}
			})
		);
		expect(got).toEqual(['bootstrap-go-r1', ['repos.yaml']]);
		expect(c.out).toEqual(['applied: /i/config/config.yaml', 'bootstrap-go-r1: approved']);
		const r = capture();
		await run(
			['proposals', 'reject', 'x'],
			r.io,
			deps({ reject: async () => p({ status: 'rejected' }) })
		);
		expect(r.out).toEqual(['bootstrap-go-r1: rejected']);
	});

	it('shows proposal errors plainly and rejects bad usage', async () => {
		const c = capture();
		const code = await run(
			['proposals', 'approve', 'x'],
			c.io,
			deps({
				approve: async () => {
					throw new ProposalError('Nothing pending to approve in x');
				}
			})
		);
		expect(code).toBe(2);
		expect(c.err).toEqual(['Nothing pending to approve in x']);
		expect(await run(['proposals', 'show'], capture().io, deps())).toBe(1);
		expect(await run(['proposals', 'frob', 'x'], capture().io, deps())).toBe(1);
		expect(await run(['proposals', 'reject', 'x', 'extra'], capture().io, deps())).toBe(1);
	});
});

describe('mreviewer poll and queue', () => {
	const deps = (over: Partial<Deps>): Deps => ({
		reviewPr: noReview,
		postDraft: noPost,
		gatherBootstrap: noGather,
		runBootstrap: noRun,
		pollOnce: noPoll,
		queue: noQueue,
		scheduler: noScheduler,
		ui: noUi,
		uiService: noUiService,
		proposals: noProposals,
		...over
	});
	const polled: PollResult = {
		at: '2026-12-03T12:00:00.000Z',
		repos: [
			{ repo: 'o/a', open: 2, queued: ['o/a#4'] },
			{ repo: 'o/b', open: 0, queued: [], skipped: 'paused' },
			{ repo: 'o/c', open: 0, queued: [], error: 'HTTP 502' }
		],
		dropped: ['o/a#1'],
		reviews: [
			{ ref: 'o/a#2', outcome: 'reviewed', status: 'awaiting-approval', draftPath: '/d/a-2.md' },
			{ ref: 'o/a#3', outcome: 'retry', error: 'exit 1' }
		],
		queueLength: 2
	};

	it('prints what a poll did and fails on GitHub errors', async () => {
		const c = capture();
		let opts: unknown;
		const code = await run(
			['poll', '--no-review'],
			c.io,
			deps({
				pollOnce: async (o) => {
					opts = o;
					return polled;
				}
			})
		);
		expect(opts).toEqual({ review: false });
		expect(code).toBe(2);
		expect(c.out).toEqual([
			'poll 2026-12-03T12:00:00.000Z',
			'  o/a: 2 open, queued o/a#4',
			'  o/b: paused',
			'  o/c: ERROR HTTP 502',
			'  dropped o/a#1 (closed, draft or no longer configured)',
			'  review o/a#2: awaiting-approval  /d/a-2.md',
			'  review o/a#3: retry: exit 1',
			'  queue: 2 waiting'
		]);
	});

	it('shows the queue, the pause and failed heads', async () => {
		const c = capture();
		await run(
			['queue'],
			c.io,
			deps({
				queue: async () => ({
					items: [
						{
							ref: 'o/a#4',
							owner: 'o',
							repo: 'a',
							number: 4,
							title: 'Add x',
							author: 'me',
							url: '',
							headSha: 'abcdef1234',
							seenAt: 't',
							notBefore: '2026-12-03T12:10:00.000Z',
							attempts: 1,
							lastError: 'exit 1'
						}
					],
					state: { lastPollAt: 'T', pausedUntil: 'U', pauseReason: 'usage limit' },
					reviewed: { 'o/a#9': { headSha: '9999999aaa', at: 't', status: 'failed', error: 'boom' } }
				})
			})
		);
		expect(c.out).toEqual([
			'paused until U (usage limit)',
			'last poll: T',
			'  o/a#4  abcdef1  not before 2026-12-03T12:10:00.000Z  Add x  attempt 2, last error: exit 1',
			'  failed o/a#9 9999999: boom'
		]);
	});
});

describe('mreviewer scheduler', () => {
	const deps = (scheduler: Partial<Deps['scheduler']>): Deps => ({
		reviewPr: noReview,
		postDraft: noPost,
		gatherBootstrap: noGather,
		runBootstrap: noRun,
		pollOnce: noPoll,
		queue: noQueue,
		scheduler: { ...noScheduler, ...scheduler },
		ui: noUi,
		uiService: noUiService,
		proposals: noProposals
	});

	it('installs and says when poll runs', async () => {
		const c = capture();
		const code = await run(
			['scheduler', 'install'],
			c.io,
			deps({
				install: async () => ({
					plistPath: '/L/mreviewer.poll.plist',
					logPath: '/i/state/logs/poll.log',
					intervalMinutes: 15,
					path: '/n:/usr/bin',
					replaced: false
				})
			})
		);
		expect(code).toBe(0);
		expect(c.out).toEqual([
			'Installed /L/mreviewer.poll.plist',
			'  poll runs now and every 15 minutes; log: /i/state/logs/poll.log',
			'  PATH: /n:/usr/bin'
		]);
	});

	it('shows status, and fails when a program in the job went missing', async () => {
		const c = capture();
		const code = await run(
			['scheduler', 'status'],
			c.io,
			deps({
				status: async () => ({
					installed: true,
					loaded: true,
					plistPath: '/L/p.plist',
					logPath: '/log',
					state: 'not running',
					lastExitCode: '0',
					missingPrograms: ['/old/node'],
					lastPollAt: 'T',
					queueLength: 1
				})
			})
		);
		expect(code).toBe(2);
		expect(c.out).toContain('loaded:    yes (not running, last exit 0)');
		expect(c.err).toEqual([
			'missing: /old/node (moved or upgraded?): run mreviewer scheduler install again'
		]);
	});

	it('uninstalls, and rejects unknown subcommands', async () => {
		const c = capture();
		await run(
			['scheduler', 'uninstall'],
			c.io,
			deps({ uninstall: async () => ({ removed: false, plistPath: '/p' }) })
		);
		expect(c.out).toEqual(['Not installed.']);
		expect(await run(['scheduler'], capture().io, deps({}))).toBe(1);
		expect(await run(['scheduler', 'start'], capture().io, deps({}))).toBe(1);
	});
});

describe('mreviewer ui', () => {
	const deps = (ui: Deps['ui']): Deps => ({
		reviewPr: noReview,
		postDraft: noPost,
		gatherBootstrap: noGather,
		runBootstrap: noRun,
		pollOnce: noPoll,
		queue: noQueue,
		scheduler: noScheduler,
		ui,
		uiService: noUiService,
		proposals: noProposals
	});

	it('starts the UI on the chosen port, and validates it', async () => {
		let got: { port: number; open: boolean } | undefined;
		const code = await run(
			['ui', '--port', '5000', '--no-open'],
			capture().io,
			deps(async (o) => {
				got = { port: o.port, open: o.open };
				return 0;
			})
		);
		expect(code).toBe(0);
		expect(got).toEqual({ port: 5000, open: false });
		expect(await run(['ui', '--port', '80'], capture().io, deps(noUi))).toBe(1);
	});

	it('says how to build the UI when it is missing', async () => {
		const c = capture();
		const code = await run(
			['ui'],
			c.io,
			deps(async () => {
				throw new Error('The UI is not built yet. Run: pnpm ui:build');
			})
		);
		expect(code).toBe(2);
		expect(c.err).toEqual(['The UI is not built yet. Run: pnpm ui:build']);
	});
});

describe('mreviewer ui service', () => {
	const deps = (uiService: Partial<Deps['uiService']>): Deps => ({
		reviewPr: noReview,
		postDraft: noPost,
		gatherBootstrap: noGather,
		runBootstrap: noRun,
		pollOnce: noPoll,
		queue: noQueue,
		scheduler: noScheduler,
		ui: noUi,
		uiService: { ...noUiService, ...uiService },
		proposals: noProposals
	});

	it('installs the service and prints the one-time sign-in link', async () => {
		const c = capture();
		const code = await run(
			['ui', 'install'],
			c.io,
			deps({
				install: async () => ({
					plistPath: '/L/mreviewer.ui.plist',
					logPath: '/log',
					url: 'http://127.0.0.1:4319/',
					replaced: false
				}),
				link: async () => 'http://127.0.0.1:4319/?token=T'
			})
		);
		expect(code).toBe(0);
		expect(c.out).toEqual([
			'Installed /L/mreviewer.ui.plist (log: /log)',
			'Sign in once per browser: http://127.0.0.1:4319/?token=T',
			'Afterwards: http://127.0.0.1:4319/'
		]);
	});

	it('prints the link, rotates the token, and rejects unknown subcommands', async () => {
		const c = capture();
		let rotated = false;
		const d = deps({
			link: async () => 'L',
			rotate: async () => {
				rotated = true;
			}
		});
		await run(['ui', 'link'], c.io, d);
		await run(['ui', 'rotate-token'], c.io, d);
		expect(rotated).toBe(true);
		expect(c.out).toEqual(['L', 'New token. Sign in again: L']);
		expect(await run(['ui', 'restart'], capture().io, d)).toBe(1);
		expect(await run(['ui', 'link', 'x'], capture().io, d)).toBe(1);
	});
});
