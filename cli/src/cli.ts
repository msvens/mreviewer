import { createInterface } from 'node:readline/promises';
import { DEFAULT_UI_PORT, startUi, type UiOptions, uiLink } from './ui.ts';
import { parseArgs } from 'node:util';
import {
	approveProposal,
	BootstrapError,
	type BootstrapOptions,
	type BootstrapResult,
	ConfigError,
	DraftError,
	describeChecks,
	type FileDiff,
	type GatherOptions,
	type GatherResult,
	gatherBootstrap,
	instancePaths,
	isRunId,
	type InstallResult,
	installScheduler,
	installUiService,
	rotateUiToken,
	type UiServiceStatus,
	uiServiceStatus,
	uninstallUiService,
	listProposals,
	SchedulerError,
	type SchedulerStatus,
	schedulerStatus,
	uninstallScheduler,
	type PollOptions,
	type PollResult,
	pollOnce,
	type PollState,
	type Proposal,
	type QueueItem,
	readPollState,
	readQueue,
	readReviewed,
	type Reviewed,
	ProposalError,
	rejectProposal,
	resolveHome,
	runBootstrap,
	showProposal,
	HeadMovedError,
	LockBusyError,
	PostError,
	type PostOptions,
	type PostOutcome,
	type PreparedPost,
	PrRefError,
	postDraft,
	type ReviewOptions,
	type ReviewResult,
	reviewPr
} from '@mreviewer/core';

export const USAGE = `Usage: mreviewer <command> [options]

Commands:
  review <owner/repo#N | PR URL>   Review a PR and write a draft to state/drafts/
      --model <id>                 Override review.model from config.yaml
      --keep-worktree              Leave the PR worktree in place (debugging)
      --run-id <id>                Use this run id (the UI sets it to follow the run live)

  post <draft | owner/repo#N>      Show a draft as a GitHub review, then post it after you confirm
                                   (owner/repo#N: that PR's newest draft)
      --yes                        Post without asking
      --dry-run                    Only show what would be posted
      --force                      Post a draft that was posted before
      --allow-stale                Post although the PR has new commits since the review

  bootstrap                        Gather an inventory of your repos under projects_root and their
                                   history (fix commits, your review comments) into state/run/
      --stack <stack>              Then let the agent draft that stack's conventions as a proposal
      --months <n>                 History window in months (default 12)
      --model <id>                 Override bootstrap.model from config.yaml

  poll                             Queue new and updated PRs of your repos, then review those that
                                   have settled (what the scheduler runs)
      --no-review                  Only update the queue

  queue                            Show the review queue and whether it is paused

  scheduler install                Run poll every poll_interval_minutes and at login (launchd);
                                   run again after upgrading node or changing the interval
  scheduler uninstall              Stop and remove the launchd job
  scheduler status                 Whether the job is loaded, its last exit, the last poll

  ui                               Start the local web UI on 127.0.0.1 and open it
      --port <n>                   Port (default ${DEFAULT_UI_PORT})
      --no-open                    Only print the link
  ui install                       Keep the UI running at http://127.0.0.1:${DEFAULT_UI_PORT}/ (launchd)
  ui uninstall                     Stop and remove the UI service
  ui status                        Whether the UI service is loaded
  ui link                          Print the sign-in link (open it once per browser)
  ui rotate-token                  Replace the access token: every browser signs in again

  proposals                        List proposals in state/proposals/, newest first
  proposals show <id>              Show a proposal's notes and its diff against config/
  proposals approve <id> [file…]   Apply its files to config/ (all, or e.g. conventions/go.md)
  proposals reject <id>            Mark it rejected

  help                             Show this help`;

export interface Io {
	out: (line: string) => void;
	err: (line: string) => void;
	/** Ask a yes/no question; undefined when there is no terminal to ask on. */
	ask?: (question: string) => Promise<boolean>;
}

type PostDeps = PostOptions & { confirm?: (p: PreparedPost) => Promise<boolean> };

export interface Deps {
	reviewPr: (ref: string, opts: ReviewOptions) => Promise<ReviewResult>;
	postDraft: (input: string, opts: PostDeps) => Promise<PostOutcome>;
	gatherBootstrap: (opts: GatherOptions) => Promise<GatherResult>;
	runBootstrap: (opts: BootstrapOptions) => Promise<BootstrapResult>;
	pollOnce: (opts: PollOptions) => Promise<PollResult>;
	queue: () => Promise<{ items: QueueItem[]; state: PollState; reviewed: Reviewed }>;
	ui: (opts: UiOptions) => Promise<number>;
	uiService: {
		install: () => Promise<{ plistPath: string; logPath: string; url: string; replaced: boolean }>;
		uninstall: () => Promise<{ removed: boolean; plistPath: string }>;
		status: () => Promise<UiServiceStatus>;
		link: () => Promise<string>;
		rotate: () => Promise<void>;
	};
	scheduler: {
		install: () => Promise<InstallResult>;
		uninstall: () => Promise<{ removed: boolean; plistPath: string }>;
		status: () => Promise<SchedulerStatus>;
	};
	proposals: {
		list: () => Promise<Proposal[]>;
		show: (id: string) => Promise<{ proposal: Proposal; notes: string; diffs: FileDiff[] }>;
		approve: (id: string, files: string[]) => Promise<{ proposal: Proposal; applied: string[] }>;
		reject: (id: string) => Promise<Proposal>;
	};
}

/** The queue, poll state and reviewed heads of the instance at $MREVIEWER_HOME. */
async function instanceQueue() {
	const paths = instancePaths(resolveHome());
	return {
		items: await readQueue(paths),
		state: await readPollState(paths),
		reviewed: await readReviewed(paths)
	};
}

/** Proposal commands on the instance at $MREVIEWER_HOME. */
function instanceProposals(): Deps['proposals'] {
	const paths = () => instancePaths(resolveHome());
	return {
		list: () => listProposals(paths()),
		show: (id) => showProposal(paths(), id),
		approve: (id, files) => approveProposal(paths(), id, files),
		reject: (id) => rejectProposal(paths(), id)
	};
}

async function askTerminal(question: string): Promise<boolean> {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try {
		return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
	} finally {
		rl.close();
	}
}

const defaultIo: Io = {
	out: (l) => console.log(l),
	err: (l) => console.error(l),
	...(process.stdin.isTTY && { ask: askTerminal })
};

const postLine = (r: ReviewResult): string => {
	const p = r.post;
	switch (p.status) {
		case 'posted':
			return `  posted:  ${p.url}`;
		case 'awaiting-approval':
			return `  post:    awaiting approval (${p.reason}): mreviewer post ${r.ref}`;
		case 'not-posted':
			return `  post:    not posted (${p.reason})`;
		case 'failed':
			return `  post:    FAILED (${p.error}); the draft is kept: mreviewer post ${r.ref}`;
	}
};

/** What `post` will send, for the person approving it. */
export function preview(p: PreparedPost): string[] {
	const { draft, review } = p;
	const sha7 = draft.headSha.slice(0, 7);
	const lines = [
		`${draft.ref.owner}/${draft.ref.repo}#${draft.ref.number} (reviewed ${sha7}) as a Comment review`,
		...(p.currentHeadSha !== draft.headSha
			? [`  NOTE: the PR head is now ${p.currentHeadSha.slice(0, 7)}; comments go on ${sha7}`]
			: [])
	];
	const label = (f: { severity: string; title: string }) => `[${f.severity}] ${f.title}`;
	for (const c of review.payload.comments) {
		const where =
			'line' in c
				? `${c.path}:${c.start_line ? `${c.start_line}-` : ''}${c.line}`
				: `${c.path} (file)`;
		const title = /\*\*(\[[^\]]+\] .*)\*\*/.exec(c.body)?.[1] ?? '';
		lines.push(`  inline:    ${where}  ${title}`);
	}
	for (const b of review.bodyOnly) lines.push(`  body only: ${label(b.finding)}  (${b.reason})`);
	if (draft.findings.length === 0) lines.push('  no findings: body only');
	lines.push('', '--- review body ---', review.payload.body.trimEnd(), '--- end ---');
	return lines;
}

async function post(args: string[], io: Io, deps: Deps): Promise<number> {
	let parsed;
	try {
		parsed = parseArgs({
			args,
			allowPositionals: true,
			options: {
				yes: { type: 'boolean' },
				'dry-run': { type: 'boolean' },
				force: { type: 'boolean' },
				'allow-stale': { type: 'boolean' }
			}
		});
	} catch (err) {
		io.err(`${(err as Error).message}\n\n${USAGE}`);
		return 1;
	}
	const [input, ...extra] = parsed.positionals;
	if (!input || extra.length > 0) {
		io.err(`post takes exactly one draft path or PR reference\n\n${USAGE}`);
		return 1;
	}
	const v = parsed.values;
	if (!v.yes && !v['dry-run'] && !io.ask) {
		io.err('Not a terminal: pass --yes to post, or --dry-run to preview.');
		return 1;
	}
	const ask = io.ask;
	try {
		const outcome = await deps.postDraft(input, {
			...(v.force && { force: true }),
			...(v['allow-stale'] && { allowStale: true }),
			...(!v['dry-run'] && {
				confirm: async (p: PreparedPost) => {
					for (const l of preview(p)) io.out(l);
					return v.yes ? true : (ask?.('Post this review?') ?? false);
				}
			})
		});
		if (outcome.status === 'previewed') {
			for (const l of preview(outcome.prepared)) io.out(l);
			return 0;
		}
		if (outcome.status === 'declined') {
			io.err('Not posted.');
			return 3;
		}
		io.out(`Posted: ${outcome.record.url}`);
		return 0;
	} catch (err) {
		const known =
			err instanceof ConfigError ||
			err instanceof LockBusyError ||
			err instanceof PrRefError ||
			err instanceof PostError ||
			err instanceof DraftError;
		io.err(known ? (err as Error).message : `Post failed: ${(err as Error).stack ?? err}`);
		return 2;
	}
}

/** What bootstrap gathered: one line per repo you own, then where the files are. */
export function summarizeBootstrap(r: GatherResult): string[] {
	const owned = r.repos.filter((x) => x.owned);
	const lines = [
		`${r.repos.length} git checkouts under ${r.root}; ${owned.length} owned by ${r.login}`,
		`history since ${r.since.slice(0, 10)}`,
		''
	];
	for (const repo of owned) {
		const h = r.history.find((x) => x.name === repo.name);
		const stack = repo.stacks.join('+') || '?';
		const last = repo.lastCommit?.slice(0, 10) ?? '?';
		const fixes = h ? `${h.fixCommits} fixes (${h.fixesAfterPr} after a PR they touch)` : '';
		const feedback = h
			? `${h.yourFeedback} comments by you${h.automated ? ` (${h.automated} look automated)` : ''}`
			: '';
		const flags = [repo.configured && 'configured', repo.error && `ERROR ${repo.error}`]
			.filter(Boolean)
			.join(', ');
		lines.push(
			`  ${repo.name}  ${stack}  last ${last}  ${repo.yourCommits}/${repo.commits} commits yours  ${fixes}  ${feedback}${flags ? `  [${flags}]` : ''}`
		);
		for (const e of h?.errors ?? []) lines.push(`    ! ${e}`);
	}
	const other = r.repos.length - owned.length;
	if (other > 0) lines.push(`  (${other} checkouts not owned by ${r.login}: inventory only)`);
	lines.push('', `  inventory: ${r.inventoryPath}`);
	return lines;
}

/** What a bootstrap run proposed, and how to review it. */
export function summarizeBootstrapRun(r: BootstrapResult): string[] {
	const res = r.outcome.result;
	const lines = [
		`bootstrap ${r.stack} with ${r.model}: ${r.repos.map((x) => x.name).join(', ')}`,
		`  turns:    ${res?.numTurns ?? '?'}   duration: ${res?.durationMs ? `${Math.round(res.durationMs / 1000)}s` : '?'}`
	];
	if (r.proposal) {
		lines.push(`  proposal: ${r.proposal.id}`);
		for (const f of r.proposal.files) lines.push(`    ${f.path}`);
		for (const f of r.proposal.ignored) lines.push(`    ignored ${f.path}: ${f.reason}`);
		lines.push(`  review:   mreviewer proposals show ${r.proposal.id}`);
	}
	const denials = res?.permissionDenials ?? [];
	if (denials.length > 0)
		lines.push(`  denied:   ${denials.length} tool call(s), see state/logs/denied.jsonl`);
	lines.push(`  record:   ${r.recordPath}`);
	return lines;
}

/** What one poll did. */
export function summarizePoll(r: PollResult): string[] {
	const lines: string[] = [];
	for (const repo of r.repos) {
		const what = repo.skipped
			? 'paused'
			: repo.error
				? `ERROR ${repo.error}`
				: `${repo.open} open${repo.queued.length ? `, queued ${repo.queued.join(', ')}` : ''}`;
		lines.push(`  ${repo.repo}: ${what}`);
	}
	for (const d of r.dropped) lines.push(`  dropped ${d} (closed, draft or no longer configured)`);
	for (const a of r.reviews) {
		const detail =
			a.outcome === 'reviewed'
				? `${a.status}${a.draftPath ? `  ${a.draftPath}` : ''}`
				: `${a.outcome}${a.error ? `: ${a.error}` : ''}`;
		lines.push(`  review ${a.ref}: ${detail}`);
	}
	const why: Record<NonNullable<PollResult['notReviewing']>, string> = {
		disabled: 'queue only (--no-review)',
		'quiet-hours': 'quiet hours: reviews wait',
		paused: `paused until ${r.pausedUntil ?? '?'} (usage limit)`,
		busy: 'another run holds the lock: the rest waits for the next poll',
		'nothing-ready': 'nothing ready to review'
	};
	if (r.notReviewing) lines.push(`  ${why[r.notReviewing]}`);
	lines.push(`  queue: ${r.queueLength} waiting`);
	return lines;
}

async function poll(args: string[], io: Io, deps: Deps, signal?: AbortSignal): Promise<number> {
	let parsed;
	try {
		parsed = parseArgs({ args, options: { 'no-review': { type: 'boolean' } } });
	} catch (err) {
		io.err(`${(err as Error).message}\n\n${USAGE}`);
		return 1;
	}
	try {
		const r = await deps.pollOnce({
			...(parsed.values['no-review'] && { review: false }),
			...(signal && { signal })
		});
		io.out(`poll ${r.at}`);
		for (const line of summarizePoll(r)) io.out(line);
		const failed = r.repos.some((x) => x.error) || r.reviews.some((x) => x.outcome === 'failed');
		return failed ? 2 : 0;
	} catch (err) {
		const known = err instanceof ConfigError || err instanceof LockBusyError;
		io.err(known ? (err as Error).message : `Poll failed: ${(err as Error).stack ?? err}`);
		return 2;
	}
}

async function scheduler(args: string[], io: Io, deps: Deps): Promise<number> {
	const [sub, ...extra] = args;
	if (!sub || extra.length > 0 || !['install', 'uninstall', 'status'].includes(sub)) {
		io.err(`scheduler takes install, uninstall or status\n\n${USAGE}`);
		return 1;
	}
	try {
		if (sub === 'install') {
			const r = await deps.scheduler.install();
			io.out(`${r.replaced ? 'Reinstalled' : 'Installed'} ${r.plistPath}`);
			io.out(`  poll runs now and every ${r.intervalMinutes} minutes; log: ${r.logPath}`);
			io.out(`  PATH: ${r.path}`);
			return 0;
		}
		if (sub === 'uninstall') {
			const r = await deps.scheduler.uninstall();
			io.out(r.removed ? `Removed ${r.plistPath}` : 'Not installed.');
			return 0;
		}
		const s = await deps.scheduler.status();
		if (!s.installed) {
			io.out('Not installed: mreviewer scheduler install');
			return s.loaded ? 2 : 0;
		}
		io.out(`installed: ${s.plistPath}`);
		io.out(
			`loaded:    ${s.loaded ? `yes (${s.state ?? '?'}, last exit ${s.lastExitCode ?? '?'})` : 'NO: mreviewer scheduler install'}`
		);
		io.out(
			`last poll: ${s.lastPollAt ?? 'never'}${s.pausedUntil ? `, paused until ${s.pausedUntil}` : ''}`
		);
		io.out(`queue:     ${s.queueLength} waiting`);
		io.out(`log:       ${s.logPath}`);
		for (const p of s.missingPrograms)
			io.err(`missing: ${p} (moved or upgraded?): run mreviewer scheduler install again`);
		return s.loaded && s.missingPrograms.length === 0 ? 0 : 2;
	} catch (err) {
		const known = err instanceof SchedulerError || err instanceof ConfigError;
		io.err(known ? (err as Error).message : `scheduler failed: ${(err as Error).stack ?? err}`);
		return 2;
	}
}

async function uiService(sub: string, io: Io, deps: Deps): Promise<number> {
	try {
		if (sub === 'install') {
			const r = await deps.uiService.install();
			io.out(`${r.replaced ? 'Reinstalled' : 'Installed'} ${r.plistPath} (log: ${r.logPath})`);
			io.out(`Sign in once per browser: ${await deps.uiService.link()}`);
			io.out(`Afterwards: ${r.url}`);
			return 0;
		}
		if (sub === 'uninstall') {
			const r = await deps.uiService.uninstall();
			io.out(r.removed ? `Removed ${r.plistPath}` : 'Not installed.');
			return 0;
		}
		if (sub === 'status') {
			const s = await deps.uiService.status();
			if (!s.installed) {
				io.out('Not installed: mreviewer ui install');
				return 0;
			}
			io.out(`installed: ${s.plistPath}`);
			io.out(
				`loaded:    ${s.loaded ? `yes (${s.state ?? '?'}) at ${s.url}` : 'NO: mreviewer ui install'}`
			);
			io.out(`log:       ${s.logPath}`);
			for (const p of s.missingPrograms)
				io.err(`missing: ${p} (moved or upgraded?): run mreviewer ui install again`);
			return s.loaded && s.missingPrograms.length === 0 ? 0 : 2;
		}
		if (sub === 'link') {
			io.out(await deps.uiService.link());
			return 0;
		}
		await deps.uiService.rotate();
		io.out(`New token. Sign in again: ${await deps.uiService.link()}`);
		return 0;
	} catch (err) {
		const known = err instanceof SchedulerError;
		io.err(known ? (err as Error).message : `ui ${sub} failed: ${(err as Error).stack ?? err}`);
		return 2;
	}
}

const UI_SUBCOMMANDS = ['install', 'uninstall', 'status', 'link', 'rotate-token'];

async function ui(args: string[], io: Io, deps: Deps, signal?: AbortSignal): Promise<number> {
	const [first, ...rest] = args;
	if (first && !first.startsWith('-')) {
		if (!UI_SUBCOMMANDS.includes(first) || rest.length > 0) {
			io.err(`ui takes ${UI_SUBCOMMANDS.join(', ')} or no subcommand\n\n${USAGE}`);
			return 1;
		}
		return uiService(first, io, deps);
	}
	let parsed;
	try {
		parsed = parseArgs({
			args,
			options: { port: { type: 'string' }, 'no-open': { type: 'boolean' } }
		});
	} catch (err) {
		io.err(`${(err as Error).message}\n\n${USAGE}`);
		return 1;
	}
	const port = parsed.values.port === undefined ? DEFAULT_UI_PORT : Number(parsed.values.port);
	if (!Number.isInteger(port) || port < 1024 || port > 65535) {
		io.err('--port must be a number from 1024 to 65535');
		return 1;
	}
	try {
		return await deps.ui({
			port,
			open: !parsed.values['no-open'],
			out: io.out,
			...(signal && { signal })
		});
	} catch (err) {
		io.err((err as Error).message);
		return 2;
	}
}

async function queue(args: string[], io: Io, deps: Deps): Promise<number> {
	if (args.length > 0) {
		io.err(`queue takes no arguments\n\n${USAGE}`);
		return 1;
	}
	const { items, state, reviewed } = await deps.queue();
	if (state.pausedUntil) io.out(`paused until ${state.pausedUntil} (${state.pauseReason ?? '?'})`);
	io.out(`last poll: ${state.lastPollAt ?? 'never'}`);
	if (items.length === 0) io.out('queue: empty');
	for (const i of items) {
		const retry = i.attempts ? `  attempt ${i.attempts + 1}, last error: ${i.lastError}` : '';
		io.out(`  ${i.ref}  ${i.headSha.slice(0, 7)}  not before ${i.notBefore}  ${i.title}${retry}`);
	}
	const failed = Object.entries(reviewed).filter(([, e]) => e.status === 'failed');
	for (const [ref, e] of failed)
		io.out(`  failed ${ref} ${e.headSha.slice(0, 7)}: ${e.error ?? '?'}`);
	return 0;
}

async function proposals(args: string[], io: Io, deps: Deps): Promise<number> {
	const [sub = 'list', id, ...files] = args;
	const usage = () => {
		io.err(`Unknown or incomplete proposals command\n\n${USAGE}`);
		return 1;
	};
	try {
		if (sub === 'list') {
			if (id) return usage();
			const all = await deps.proposals.list();
			if (all.length === 0) io.out('No proposals.');
			for (const p of all)
				io.out(
					`${p.id}  ${p.status}  ${p.kind} ${p.subject}  ${p.files.map((f) => `${f.path}${f.status === 'approved' ? ' ✓' : ''}`).join(', ')}`
				);
			return 0;
		}
		if (!id) return usage();
		if (sub === 'show') {
			if (files.length > 0) return usage();
			const { proposal, notes, diffs } = await deps.proposals.show(id);
			io.out(`${proposal.id}  ${proposal.status}  (${proposal.kind} ${proposal.subject})`);
			for (const f of proposal.ignored) io.out(`ignored ${f.path}: ${f.reason}`);
			if (notes.trim()) io.out(`\n${notes.trimEnd()}`);
			for (const d of diffs) {
				io.out(`\n=== ${d.path} (${d.action}, ${d.status}) → ${d.target}`);
				io.out(d.diff ? d.diff.trimEnd() : '(no change)');
			}
			io.out(`\nApprove: mreviewer proposals approve ${proposal.id} [file…]`);
			return 0;
		}
		if (sub === 'approve') {
			const { proposal, applied } = await deps.proposals.approve(id, files);
			for (const a of applied) io.out(`applied: ${a}`);
			io.out(`${proposal.id}: ${proposal.status}`);
			return 0;
		}
		if (sub === 'reject') {
			if (files.length > 0) return usage();
			const p = await deps.proposals.reject(id);
			io.out(`${p.id}: ${p.status}`);
			return 0;
		}
		return usage();
	} catch (err) {
		const known = err instanceof ProposalError || err instanceof ConfigError;
		io.err(known ? (err as Error).message : `proposals failed: ${(err as Error).stack ?? err}`);
		return 2;
	}
}

async function bootstrap(
	args: string[],
	io: Io,
	deps: Deps,
	signal?: AbortSignal
): Promise<number> {
	let parsed;
	try {
		parsed = parseArgs({
			args,
			options: { months: { type: 'string' }, stack: { type: 'string' }, model: { type: 'string' } }
		});
	} catch (err) {
		io.err(`${(err as Error).message}\n\n${USAGE}`);
		return 1;
	}
	const months = parsed.values.months === undefined ? undefined : Number(parsed.values.months);
	if (months !== undefined && !(Number.isInteger(months) && months > 0)) {
		io.err('--months must be a positive whole number');
		return 1;
	}
	const { stack, model } = parsed.values;
	if (model && !stack) {
		io.err('--model only applies with --stack');
		return 1;
	}
	try {
		if (!stack) {
			const result = await deps.gatherBootstrap(months ? { months } : {});
			for (const line of summarizeBootstrap(result)) io.out(line);
			return 0;
		}
		const r = await deps.runBootstrap({
			stack,
			...(signal && { signal }),
			...(months && { months }),
			...(model && { model })
		});
		for (const line of summarizeBootstrapRun(r)) io.out(line);
		const o = r.outcome;
		if (o.refusedApiKey)
			io.err('Stopped: the run started on an API key instead of your subscription.');
		if (o.timedOut) io.err('Stopped: the run hit its timeout (bootstrap.timeout_minutes).');
		const failed = o.exitCode !== 0 || o.result?.isError === true;
		if (failed) io.err(`The agent run failed: ${o.result?.subtype ?? `exit ${o.exitCode}`}`);
		if (!r.proposal) io.err('The agent proposed nothing.');
		return failed || !r.proposal ? 2 : 0;
	} catch (err) {
		const known =
			err instanceof ConfigError || err instanceof LockBusyError || err instanceof BootstrapError;
		io.err(known ? (err as Error).message : `Bootstrap failed: ${(err as Error).stack ?? err}`);
		return 2;
	}
}

export function summarize(r: ReviewResult): string[] {
	const res = r.outcome.result;
	const lines = [
		`${r.ref} reviewed with ${r.model}`,
		`  draft:   ${r.draftExists ? r.draftPath : '(none written)'}`,
		`  checks:  ${describeChecks(r.checks)}`,
		`  turns:   ${res?.numTurns ?? '?'}   duration: ${res?.durationMs ? `${Math.round(res.durationMs / 1000)}s` : '?'}`,
		postLine(r),
		`  record:  ${r.recordPath}`
	];
	const denials = res?.permissionDenials ?? [];
	if (denials.length > 0)
		lines.push(`  denied:  ${denials.length} tool call(s), see state/logs/denied.jsonl`);
	return lines;
}

/** Returns the process exit code. */
export async function run(
	argv: string[],
	io: Io = defaultIo,
	deps: Deps = {
		reviewPr,
		postDraft,
		gatherBootstrap,
		runBootstrap,
		pollOnce,
		queue: instanceQueue,
		ui: startUi,
		uiService: {
			install: () => installUiService(),
			uninstall: () => uninstallUiService(),
			status: () => uiServiceStatus(),
			link: () => uiLink(),
			rotate: async () => {
				await rotateUiToken(instancePaths(resolveHome()));
			}
		},
		scheduler: {
			install: () => installScheduler(),
			uninstall: () => uninstallScheduler(),
			status: () => schedulerStatus()
		},
		proposals: instanceProposals()
	},
	/** Aborted on SIGTERM/SIGINT: a review in flight stops and cleans up its worktree. */
	signal?: AbortSignal
): Promise<number> {
	const [command, ...rest] = argv;
	if (!command || command === 'help' || command === '--help' || command === '-h') {
		io.out(USAGE);
		return command ? 0 : 1;
	}
	if (command === 'post') return post(rest, io, deps);
	if (command === 'bootstrap') return bootstrap(rest, io, deps, signal);
	if (command === 'proposals') return proposals(rest, io, deps);
	if (command === 'poll') return poll(rest, io, deps, signal);
	if (command === 'queue') return queue(rest, io, deps);
	if (command === 'scheduler') return scheduler(rest, io, deps);
	if (command === 'ui') return ui(rest, io, deps, signal);
	if (command !== 'review') {
		io.err(`Unknown command: ${command}\n\n${USAGE}`);
		return 1;
	}

	let parsed;
	try {
		parsed = parseArgs({
			args: rest,
			allowPositionals: true,
			options: {
				model: { type: 'string' },
				'keep-worktree': { type: 'boolean' },
				'run-id': { type: 'string' }
			}
		});
	} catch (err) {
		io.err(`${(err as Error).message}\n\n${USAGE}`);
		return 1;
	}
	const [ref, ...extra] = parsed.positionals;
	if (!ref || extra.length > 0) {
		io.err(`review takes exactly one PR reference\n\n${USAGE}`);
		return 1;
	}
	const runId = parsed.values['run-id'];
	if (runId !== undefined && !isRunId(runId)) {
		io.err(`Not a run id: ${runId}`);
		return 1;
	}

	try {
		const result = await deps.reviewPr(ref, {
			...(signal && { signal }),
			...(parsed.values.model && { model: parsed.values.model }),
			...(parsed.values['keep-worktree'] && { keepWorktree: true }),
			...(runId && { runId })
		});
		for (const line of summarize(result)) io.out(line);
		const o = result.outcome;
		if (o.refusedApiKey)
			io.err('Stopped: the run started on an API key instead of your subscription.');
		if (o.timedOut) io.err('Stopped: the run hit its timeout (review.timeout_minutes).');
		if (o.result?.isError || o.exitCode !== 0)
			io.err(`The agent run failed: ${o.result?.subtype ?? `exit ${o.exitCode}`}`);
		if (!result.draftExists) io.err('No draft was written.');
		return result.draftExists && o.exitCode === 0 && !o.result?.isError ? 0 : 2;
	} catch (err) {
		const known =
			err instanceof ConfigError ||
			err instanceof LockBusyError ||
			err instanceof PrRefError ||
			err instanceof HeadMovedError;
		io.err(known ? (err as Error).message : `Review failed: ${(err as Error).stack ?? err}`);
		return 2;
	}
}
