import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findRepo, loadConfig } from './config.ts';
import { type InstancePaths, instancePaths, resolveHome } from './home.ts';
import { LockBusyError, processAlive, runLockHolder } from './lock.ts';
import { formatPrRef, parsePrRef, repoName } from './pr-ref.ts';
import { newRunId } from './run-id.ts';
import { CLI_MAIN } from './scheduler/launchd.ts';

/**
 * Runs as the UI sees them: start a review in the background, follow it live from its
 * stream.jsonl, stop it. Everything goes through files in state/run/<id>/, so the view survives a
 * UI restart and works for runs started by poll or the CLI too.
 */

/** A run id as newRunId makes them; never a path. */
export function isRunId(id: string): boolean {
	return /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{8}$/.test(id);
}

const runDir = (paths: InstancePaths, runId: string) => {
	if (!isRunId(runId)) throw new Error(`Not a run id: ${runId}`);
	return join(paths.state.run, runId);
};

/** Written by startReview: who started the run, so it can be stopped. */
export interface RunLaunch {
	runId: string;
	ref: string;
	pid: number;
	startedAt: string;
}

const LAUNCH_FILE = 'launch.json';
/** The background CLI's own output: errors before the agent starts (PR fetch, worktree, lock). */
const CLI_LOG = 'cli.log';

export type SpawnFn = (
	command: string,
	args: string[],
	options: Parameters<typeof spawn>[2]
) => ChildProcess;

export interface StartReviewOptions {
	paths?: InstancePaths;
	/** Test seams. */
	spawn?: SpawnFn;
	node?: string;
	cli?: string;
	env?: NodeJS.ProcessEnv;
}

/**
 * Start `mreviewer review <ref>` as a detached process with a run id chosen here, and return at
 * once. Detached, so a restart of the UI (launchd, rebuild) does not stop the review.
 */
export async function startReview(
	input: string,
	opts: StartReviewOptions = {}
): Promise<RunLaunch> {
	const paths = opts.paths ?? instancePaths(resolveHome());
	const ref = formatPrRef(parsePrRef(input));
	findRepo(await loadConfig(paths), repoName(parsePrRef(input))); // Fails early with a clear message.
	const holder = await runLockHolder(paths.state.runLock);
	if (holder)
		throw new LockBusyError(
			paths.state.runLock,
			`${holder.pid} ${holder.startedAt} ${holder.label}`
		);

	const runId = newRunId();
	const dir = runDir(paths, runId);
	await mkdir(dir, { recursive: true });
	const log = await open(join(dir, CLI_LOG), 'a');
	const env: NodeJS.ProcessEnv = { ...(opts.env ?? process.env), MREVIEWER_HOME: paths.root };
	delete env.MREVIEWER_UI_TOKEN; // The review has no business with the UI's token.
	let child: ChildProcess;
	try {
		child = (opts.spawn ?? spawn)(
			opts.node ?? process.execPath,
			[opts.cli ?? CLI_MAIN, 'review', ref, '--run-id', runId],
			{ cwd: paths.root, env, detached: true, stdio: ['ignore', log.fd, log.fd] }
		);
	} finally {
		await log.close();
	}
	child.on('error', () => undefined); // Reported through the missing pid below.
	if (!child.pid) throw new Error(`Could not start the review of ${ref}.`);
	child.unref();
	const launch: RunLaunch = { runId, ref, pid: child.pid, startedAt: new Date().toISOString() };
	await writeFile(join(dir, LAUNCH_FILE), `${JSON.stringify(launch, null, '\t')}\n`);
	return launch;
}

/**
 * Stop a run the UI started: SIGTERM, which the CLI turns into an abort (claude stopped, worktree
 * removed). Only while that process holds the run lock, so a reused pid is never signalled.
 */
export async function stopRun(
	runId: string,
	paths = instancePaths(resolveHome())
): Promise<boolean> {
	const launch = await readJson<RunLaunch>(join(runDir(paths, runId), LAUNCH_FILE));
	const holder = await runLockHolder(paths.state.runLock);
	if (!launch || !holder || holder.pid !== launch.pid) return false;
	process.kill(launch.pid, 'SIGTERM');
	return true;
}

/** One line of a run's activity, for people. Text only: it comes from the agent and the PR. */
export type RunEvent =
	| { kind: 'init'; model?: string }
	| { kind: 'text'; text: string; sub: boolean }
	| { kind: 'tool'; id: string; name: string; summary: string; detail?: string; sub: boolean }
	| { kind: 'tool-error'; id: string; text: string; sub: boolean }
	/** The permission layer refused the tool call `id` (by design; see agent/permissions.json). */
	| { kind: 'denied'; id: string; sub: boolean }
	| { kind: 'subagent'; id: string; description: string }
	| {
			kind: 'result';
			ok: boolean;
			subtype: string;
			numTurns?: number;
			durationMs?: number;
			costUsd?: number;
	  };

type Json = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function toolSummary(name: string, input: Json): string {
	const pick = (...keys: string[]) =>
		keys
			.map((k) => str(input[k]))
			.filter(Boolean)
			.join(' · ');
	switch (name) {
		case 'Bash':
			return pick('description') || pick('command');
		case 'Read':
		case 'Write':
		case 'Edit':
			return pick('file_path');
		case 'Grep':
			return pick('pattern', 'path', 'glob');
		case 'Glob':
			return pick('pattern', 'path');
		case 'Skill':
			return pick('skill');
		case 'Agent':
			return pick('description');
		default:
			return JSON.stringify(input);
	}
}

/**
 * The events in one stream-json line worth showing. Thinking, token counts and progress ticks are
 * left out; worktree prefixes are cut from paths so they read as repo paths.
 */
export function summarizeEvent(line: string, worktreesDir?: string): RunEvent[] {
	let e: Json;
	try {
		e = JSON.parse(line) as Json;
	} catch {
		return [];
	}
	const tidy = (s: string) => {
		const cut = worktreesDir
			? s
					// <worktree>/src/a.ts → src/a.ts; the worktree itself (cd <worktree>) → .
					.replace(new RegExp(`${escapeRegExp(worktreesDir)}/[^/\\s'"]+/`, 'g'), '')
					.replace(new RegExp(`${escapeRegExp(worktreesDir)}/[^/\\s'"]+`, 'g'), '.')
			: s;
		return clip(cut, 400);
	};
	const sub = typeof e.parent_tool_use_id === 'string';
	if (e.type === 'system' && e.subtype === 'init') {
		const model = str(e.model);
		return [{ kind: 'init', ...(model && { model }) }];
	}
	if (e.type === 'system' && e.subtype === 'task_started')
		return [
			{
				kind: 'subagent',
				id: str(e.tool_use_id) ?? '',
				description: tidy(str(e.description) ?? '')
			}
		];
	if (e.type === 'result') {
		const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
		const r: RunEvent = {
			kind: 'result',
			ok: e.is_error !== true && e.subtype === 'success',
			subtype: str(e.subtype) ?? 'unknown'
		};
		const numTurns = num(e.num_turns);
		const durationMs = num(e.duration_ms);
		const costUsd = num(e.total_cost_usd);
		return [
			{
				...r,
				...(numTurns !== undefined && { numTurns }),
				...(durationMs !== undefined && { durationMs }),
				...(costUsd !== undefined && { costUsd })
			}
		];
	}
	const message = e.message as Json | undefined;
	if ((e.type !== 'assistant' && e.type !== 'user') || !Array.isArray(message?.content)) return [];
	const out: RunEvent[] = [];
	for (const block of message.content as Json[]) {
		if (e.type === 'assistant' && block.type === 'text' && str(block.text)?.trim())
			out.push({ kind: 'text', text: clip(str(block.text) ?? '', 4000), sub });
		if (e.type === 'assistant' && block.type === 'tool_use') {
			const name = str(block.name) ?? 'tool';
			const input = (block.input as Json) ?? {};
			// Bash summaries are the agent's own description; the command is what actually ran.
			const command = name === 'Bash' && str(input.description) ? str(input.command) : undefined;
			out.push({
				kind: 'tool',
				id: str(block.id) ?? '',
				name,
				summary: tidy(toolSummary(name, input)),
				...(command && { detail: tidy(command) }),
				sub
			});
		}
		if (e.type === 'user' && block.type === 'tool_result' && block.is_error === true) {
			const content = block.content;
			const text = typeof content === 'string' ? content : JSON.stringify(content);
			const id = str(block.tool_use_id) ?? '';
			// Claude Code's refusal boilerplate says nothing the call itself doesn't: mark the call.
			if (DENIED.test(text)) out.push({ kind: 'denied', id, sub });
			else out.push({ kind: 'tool-error', id, text: clip(text, 300), sub });
		}
	}
	return out;
}

/** Claude Code's tool results for calls the permission settings refused. */
const DENIED = /^Permission to use \S+ has been denied|denied by your permission settings/;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function readJson<T>(path: string): Promise<T | undefined> {
	try {
		return JSON.parse(await readFile(path, 'utf8')) as T;
	} catch {
		return undefined;
	}
}

export type RunState = 'running' | 'finished' | 'failed' | 'stopped' | 'ended';

export interface RunView {
	runId: string;
	label?: string;
	kind?: 'review' | 'bootstrap';
	state: RunState;
	/** Started from the UI and still running: can be stopped. */
	stoppable: boolean;
	startedAt?: string;
	events: RunEvent[];
	/** Byte offset in stream.jsonl to ask for next. */
	next: number;
	/** The background CLI's output, last part (UI-started runs). */
	cliLog?: string;
	/** From the run record once finished. */
	draft?: string;
	post?: string;
	detail?: string;
}

/** Up to this much of stream.jsonl per read; the page asks again from `next`. */
const MAX_CHUNK = 512 * 1024;

/**
 * A run's state and its events from byte `from` of stream.jsonl (complete lines only), for the
 * live view to poll.
 */
export async function readRun(
	runId: string,
	from = 0,
	paths = instancePaths(resolveHome())
): Promise<RunView | undefined> {
	const dir = runDir(paths, runId);
	const recordPath = join(paths.state.logs, 'runs', `${runId}.json`);
	if (!existsSync(dir) && !existsSync(recordPath)) return undefined;
	const launch = await readJson<RunLaunch>(join(dir, LAUNCH_FILE));
	const record = await readJson<Json>(recordPath);

	const view: RunView = { runId, state: 'ended', stoppable: false, events: [], next: from };
	if (launch) {
		view.label = launch.ref;
		view.kind = 'review';
		view.startedAt = launch.startedAt;
	}
	if (record) {
		const bootstrap = record.kind === 'bootstrap';
		view.kind = bootstrap ? 'bootstrap' : 'review';
		view.label = bootstrap ? `bootstrap ${String(record.stack)}` : String(record.ref);
		view.state = record.aborted
			? 'stopped'
			: record.exitCode === 0 && record.isError !== true
				? 'finished'
				: 'failed';
		const draftPath = str(record.draftPath);
		if (draftPath && record.draftExists) view.draft = draftPath.split('/').pop() ?? draftPath;
		const post = record.post as Json | undefined;
		if (str(post?.status)) view.post = str(post?.status);
		if (bootstrap)
			view.detail = record.proposal ? `proposal ${String(record.proposal)}` : 'no proposal';
	} else {
		const holder = await runLockHolder(paths.state.runLock);
		if (launch) {
			view.state = processAlive(launch.pid) ? 'running' : 'failed';
			view.stoppable = holder?.pid === launch.pid;
		} else if (holder && (await newestRunId(paths)) === runId) {
			view.state = 'running';
			view.label = holder.label;
		}
	}
	if (!view.startedAt) view.startedAt = runIdTime(runId);

	const stream = join(dir, 'stream.jsonl');
	if (existsSync(stream)) {
		const handle = await open(stream, 'r');
		try {
			const buf = Buffer.alloc(MAX_CHUNK);
			const { bytesRead } = await handle.read(buf, 0, MAX_CHUNK, from);
			const end = buf.subarray(0, bytesRead).lastIndexOf(0x0a) + 1; // Complete lines only.
			for (const line of buf.subarray(0, end).toString('utf8').split('\n'))
				if (line) view.events.push(...summarizeEvent(line, paths.state.worktrees));
			view.next = from + end;
		} finally {
			await handle.close();
		}
	}
	const cliLog = join(dir, CLI_LOG);
	if (existsSync(cliLog)) {
		const text = await readFile(cliLog, 'utf8');
		if (text.trim()) view.cliLog = text.slice(-4000);
	}
	return view;
}

async function newestRunId(paths: InstancePaths): Promise<string | undefined> {
	if (!existsSync(paths.state.run)) return undefined;
	return (await readdir(paths.state.run)).filter(isRunId).sort().pop();
}

/** The start time encoded in a run id. */
export function runIdTime(runId: string): string {
	return runId
		.slice(0, 24)
		.replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, '$1:$2:$3.$4Z');
}

/** The run in progress, if any: who holds the lock, and its run id once its run directory exists. */
export async function currentRun(
	paths = instancePaths(resolveHome())
): Promise<{ label: string; startedAt: string; runId?: string } | undefined> {
	const holder = await runLockHolder(paths.state.runLock);
	if (!holder) return undefined;
	const newest = await newestRunId(paths);
	// The UI makes its run directory before the review takes the lock; others make it after.
	const launched =
		newest && (await readJson<RunLaunch>(join(paths.state.run, newest, LAUNCH_FILE)));
	const current =
		newest &&
		!existsSync(join(paths.state.logs, 'runs', `${newest}.json`)) &&
		(launched ? launched.pid === holder.pid : newest >= holder.startedAt.replace(/[:.]/g, '-'))
			? newest
			: undefined;
	return { label: holder.label, startedAt: holder.startedAt, ...(current && { runId: current }) };
}
