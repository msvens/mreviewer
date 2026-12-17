import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { instancePaths, type InstancePaths } from '../src/home.ts';
import { acquireRunLock, LockBusyError } from '../src/lock.ts';
import { currentRun, isRunId, readRun, startReview, stopRun, summarizeEvent } from '../src/runs.ts';

let root: string;
let paths: InstancePaths;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'mreviewer-runs-'));
	paths = instancePaths(root);
	await mkdir(paths.config.root, { recursive: true });
	await writeFile(
		paths.config.configYaml,
		`projects_root: ${root}\nrepos:\n  - name: o/r\n    path: r\n    stack: ts\n`
	);
	await mkdir(paths.state.root, { recursive: true });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const ID = '2026-12-15T10-00-00-000Z-0123abcd';
const line = (e: object) => `${JSON.stringify(e)}\n`;

/** A spawn that records its call and pretends to start a process with the given pid. */
function fakeSpawn(pid: number | undefined) {
	const calls: { command: string; args: string[]; options: Record<string, unknown> }[] = [];
	const spawn = ((command: string, args: string[], options: Record<string, unknown>) => {
		calls.push({ command, args, options });
		return Object.assign(new EventEmitter(), {
			pid,
			unref: () => undefined
		}) as unknown as ChildProcess;
	}) as never;
	return { spawn, calls };
}

describe('isRunId', () => {
	it('accepts run ids and nothing path-like', () => {
		expect(isRunId(ID)).toBe(true);
		expect(isRunId('../x')).toBe(false);
		expect(isRunId(`${ID}/..`)).toBe(false);
	});
});

describe('startReview', () => {
	it('starts a detached review with its own run id, without the UI token', async () => {
		const f = fakeSpawn(4242);
		const launch = await startReview('https://github.com/o/r/pull/7', {
			paths,
			spawn: f.spawn,
			node: '/bin/node',
			cli: '/engine/cli/src/main.ts',
			env: { PATH: '/bin', MREVIEWER_UI_TOKEN: 'secret' }
		});
		expect(launch).toMatchObject({ ref: 'o/r#7', pid: 4242 });
		expect(isRunId(launch.runId)).toBe(true);
		const call = f.calls[0]!;
		expect(call.command).toBe('/bin/node');
		expect(call.args).toEqual([
			'/engine/cli/src/main.ts',
			'review',
			'o/r#7',
			'--run-id',
			launch.runId
		]);
		expect(call.options.detached).toBe(true);
		expect(call.options.env).toEqual({ PATH: '/bin', MREVIEWER_HOME: root });
		const saved = JSON.parse(
			await readFile(join(paths.state.run, launch.runId, 'launch.json'), 'utf8')
		);
		expect(saved).toEqual(launch);
	});

	it('refuses an unconfigured repo, a busy lock, and a failed spawn', async () => {
		const f = fakeSpawn(1);
		await expect(startReview('x/y#1', { paths, spawn: f.spawn })).rejects.toThrow(/x\/y/);
		const release = await acquireRunLock(paths.state.runLock, 'o/r#1');
		await expect(startReview('o/r#2', { paths, spawn: f.spawn })).rejects.toBeInstanceOf(
			LockBusyError
		);
		await release();
		expect(f.calls).toHaveLength(0);
		await expect(
			startReview('o/r#2', { paths, spawn: fakeSpawn(undefined).spawn })
		).rejects.toThrow(/Could not start/);
	});
});

describe('stopRun', () => {
	it('signals only a UI-started run whose process holds the lock', async () => {
		const dir = join(paths.state.run, ID);
		await mkdir(dir, { recursive: true });
		// A pid that holds nothing: refused, nothing signalled.
		await writeFile(
			join(dir, 'launch.json'),
			JSON.stringify({ runId: ID, ref: 'o/r#1', pid: 2147483646 })
		);
		const release = await acquireRunLock(paths.state.runLock, 'o/r#1');
		expect(await stopRun(ID, paths)).toBe(false);
		await release();
		expect(await stopRun('2026-12-15T10-00-00-000Z-ffffffff', paths)).toBe(false);
	});
});

describe('summarizeEvent', () => {
	it('keeps text, tool calls, failed tool results, subagents and the result', () => {
		const wt = '/i/state/worktrees';
		expect(summarizeEvent(line({ type: 'system', subtype: 'init', model: 'm' }))).toEqual([
			{ kind: 'init', model: 'm' }
		]);
		expect(
			summarizeEvent(
				line({
					type: 'assistant',
					parent_tool_use_id: null,
					message: {
						content: [
							{ type: 'thinking', thinking: 'hm' },
							{ type: 'text', text: 'Looking at the diff.' },
							{
								type: 'tool_use',
								id: 't1',
								name: 'Read',
								input: { file_path: `${wt}/r-7-abc/src/a.ts` }
							},
							{
								type: 'tool_use',
								id: 't2',
								name: 'Bash',
								input: { command: `cd ${wt}/r-7-abc && git log`, description: 'Show log' }
							}
						]
					}
				}),
				wt
			)
		).toEqual([
			{ kind: 'text', text: 'Looking at the diff.', sub: false },
			{ kind: 'tool', id: 't1', name: 'Read', summary: 'src/a.ts', sub: false },
			{
				kind: 'tool',
				id: 't2',
				name: 'Bash',
				summary: 'Show log',
				detail: 'cd . && git log',
				sub: false
			}
		]);
		expect(
			summarizeEvent(
				line({
					type: 'user',
					parent_tool_use_id: 'a1',
					message: {
						content: [
							{ type: 'tool_result', tool_use_id: 't3', content: 'fine' },
							{ type: 'tool_result', tool_use_id: 't4', content: 'Exit code 1', is_error: true },
							{
								type: 'tool_result',
								tool_use_id: 't5',
								content:
									'Permission to use Bash has been denied because Claude Code is running in …',
								is_error: true
							},
							{
								type: 'tool_result',
								tool_use_id: 't6',
								content:
									'<tool_use_error>File is in a directory that is denied by your permission settings.',
								is_error: true
							}
						]
					}
				})
			)
		).toEqual([
			{ kind: 'tool-error', id: 't4', text: 'Exit code 1', sub: true },
			{ kind: 'denied', id: 't5', sub: true },
			{ kind: 'denied', id: 't6', sub: true }
		]);
		expect(
			summarizeEvent(
				line({ type: 'system', subtype: 'task_started', tool_use_id: 'a1', description: 'Refute' })
			)
		).toEqual([{ kind: 'subagent', id: 'a1', description: 'Refute' }]);
		expect(
			summarizeEvent(
				line({
					type: 'result',
					subtype: 'success',
					is_error: false,
					num_turns: 9,
					duration_ms: 1000
				})
			)
		).toEqual([{ kind: 'result', ok: true, subtype: 'success', numTurns: 9, durationMs: 1000 }]);
		expect(summarizeEvent(line({ type: 'system', subtype: 'thinking_tokens' }))).toEqual([]);
		expect(summarizeEvent('not json')).toEqual([]);
	});
});

describe('readRun', () => {
	it('returns undefined for an unknown run', async () => {
		expect(await readRun(ID, 0, paths)).toBeUndefined();
	});

	it('reads complete lines from an offset and follows the run to its record', async () => {
		const dir = join(paths.state.run, ID);
		await mkdir(dir, { recursive: true });
		await writeFile(
			join(dir, 'launch.json'),
			JSON.stringify({
				runId: ID,
				ref: 'o/r#7',
				pid: process.pid,
				startedAt: '2026-12-15T10:00:00.000Z'
			})
		);
		const stream = join(dir, 'stream.jsonl');
		await writeFile(
			stream,
			`${line({ type: 'system', subtype: 'init', model: 'm' })}{"type":"assi`
		);

		const first = await readRun(ID, 0, paths);
		expect(first).toMatchObject({ label: 'o/r#7', state: 'running', events: [{ kind: 'init' }] });
		// This process is alive but holds no lock, so the run cannot be stopped from here.
		expect(first?.stoppable).toBe(false);

		await appendFile(stream, `stant","message":{"content":[{"type":"text","text":"hi"}]}}\n`);
		const second = await readRun(ID, first!.next, paths);
		expect(second?.events).toEqual([{ kind: 'text', text: 'hi', sub: false }]);

		await mkdir(join(paths.state.logs, 'runs'), { recursive: true });
		await writeFile(
			join(paths.state.logs, 'runs', `${ID}.json`),
			JSON.stringify({
				ref: 'o/r#7',
				exitCode: 0,
				isError: false,
				draftPath: '/i/state/drafts/r-7-abc.md',
				draftExists: true,
				post: { status: 'awaiting-approval' }
			})
		);
		const done = await readRun(ID, second!.next, paths);
		expect(done).toMatchObject({
			state: 'finished',
			draft: 'r-7-abc.md',
			post: 'awaiting-approval',
			events: []
		});
	});

	it('shows the CLI output of a UI-started run that died before the agent', async () => {
		const dir = join(paths.state.run, ID);
		await mkdir(dir, { recursive: true });
		await writeFile(
			join(dir, 'launch.json'),
			JSON.stringify({ runId: ID, ref: 'o/r#7', pid: 2147483646 })
		);
		await writeFile(join(dir, 'cli.log'), 'Error: PR o/r#7 not found\n');
		expect(await readRun(ID, 0, paths)).toMatchObject({
			state: 'failed',
			cliLog: 'Error: PR o/r#7 not found\n'
		});
	});
});

describe('currentRun', () => {
	it('names the lock holder and its run once the run directory exists', async () => {
		expect(await currentRun(paths)).toBeUndefined();
		const release = await acquireRunLock(paths.state.runLock, 'o/r#7');
		expect(await currentRun(paths)).toMatchObject({ label: 'o/r#7' });
		expect((await currentRun(paths))?.runId).toBeUndefined();
		const later = new Date(Date.now() + 1000).toISOString().replace(/[:.]/g, '-');
		await mkdir(join(paths.state.run, `${later}-0123abcd`), { recursive: true });
		expect((await currentRun(paths))?.runId).toBe(`${later}-0123abcd`);
		await release();
		expect(existsSync(paths.state.runLock)).toBe(false);
	});
});
