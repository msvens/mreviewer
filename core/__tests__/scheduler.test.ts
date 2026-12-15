import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { instancePaths, type InstancePaths } from '../src/home.ts';
import { writePollState } from '../src/poll/state.ts';
import {
	buildLaunchAgent,
	CLI_MAIN,
	type Exec,
	installScheduler,
	jobPath,
	plistPrograms,
	SchedulerError,
	schedulerStatus,
	uninstallScheduler
} from '../src/scheduler/launchd.ts';

let root: string;
let paths: InstancePaths;
let agents: string;
let bin: string;
let calls: string[];
let loaded: boolean;

/** Fake launchctl: records calls and tracks whether the job is loaded. */
const exec: Exec = async (file, args) => {
	calls.push([file, ...args].join(' '));
	if (args[0] === 'bootstrap') loaded = true;
	if (args[0] === 'bootout') {
		if (!loaded) throw Object.assign(new Error('no such service'), { stderr: 'No such process' });
		loaded = false;
	}
	if (args[0] === 'print') {
		if (!loaded) throw new Error('not found');
		return { stdout: '\tstate = not running\n\tlast exit code = 0\n', stderr: '' };
	}
	return { stdout: '', stderr: '' };
};

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'mreviewer-sched-'));
	paths = instancePaths(join(root, 'inst'));
	agents = join(root, 'LaunchAgents');
	bin = join(root, 'bin');
	await mkdir(paths.config.root, { recursive: true });
	await writeFile(paths.config.configYaml, 'projects_root: /p\npoll_interval_minutes: 20\n');
	await mkdir(bin, { recursive: true });
	for (const p of ['node', 'claude', 'gh', 'git']) {
		await writeFile(join(bin, p), '#!/bin/sh\n');
		await chmod(join(bin, p), 0o755);
	}
	calls = [];
	loaded = false;
});
afterEach(() => rm(root, { recursive: true, force: true }));

const opts = () => ({
	paths,
	exec,
	launchAgentsDir: agents,
	node: join(bin, 'node'),
	envPath: `/nowhere:${bin}`,
	uid: 501
});

describe('buildLaunchAgent', () => {
	const plist = buildLaunchAgent({
		label: 'mreviewer.poll',
		node: '/n/node',
		cli: '/e/cli/src/main.ts',
		args: ['poll'],
		instanceRoot: '/Users/u/.mreviewer',
		path: '/n:/usr/bin',
		schedule: { intervalSeconds: 900 },
		logPath: '/Users/u/.mreviewer/state/logs/poll.log'
	});

	it('runs mreviewer poll with the instance, a PATH and the interval', () => {
		expect(plist).toContain('<string>/n/node</string>');
		expect(plist).toContain('<string>/e/cli/src/main.ts</string>');
		expect(plist).toContain('<string>poll</string>');
		expect(plist).toContain('<key>MREVIEWER_HOME</key>\n\t\t<string>/Users/u/.mreviewer</string>');
		expect(plist).toContain('<integer>900</integer>');
		expect(plistPrograms(plist)).toEqual(['/n/node', '/e/cli/src/main.ts']);
	});

	it('escapes XML in paths', () => {
		expect(
			buildLaunchAgent({
				label: 'l',
				node: '/a&b/<n>',
				cli: '/c',
				args: ['poll'],
				instanceRoot: '/i',
				path: '/p',
				schedule: { keepAlive: true },
				logPath: '/l'
			})
		).toContain('<string>/a&amp;b/&lt;n&gt;</string>');
		expect(
			buildLaunchAgent({
				label: 'l',
				node: '/n',
				cli: '/c',
				args: ['ui', '--no-open'],
				instanceRoot: '/i',
				path: '/p',
				schedule: { keepAlive: true },
				logPath: '/l'
			})
		).toMatch(
			/<string>ui<\/string>\s*<string>--no-open<\/string>[\s\S]*<key>KeepAlive<\/key>\s*<true\/>/
		);
	});

	it.skipIf(process.platform !== 'darwin')('is a valid plist (plutil)', async () => {
		const file = join(root, 'x.plist');
		await writeFile(file, plist);
		expect(execFileSync('plutil', ['-lint', file], { encoding: 'utf8' })).toContain('OK');
	});
});

describe('jobPath', () => {
	it('puts node, claude, gh and git first, then the system PATH, without duplicates', () => {
		expect(jobPath(join(bin, 'node'), `/nowhere:${bin}`)).toBe(
			[bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':')
		);
	});

	it('refuses when a required program is missing', async () => {
		await rm(join(bin, 'claude'));
		expect(() => jobPath(join(bin, 'node'), bin)).toThrow(/Not found on PATH: claude/);
	});
});

describe('install, status, uninstall', () => {
	it('writes and loads the job, and reinstalls by unloading first', async () => {
		const r = await installScheduler(opts());
		expect(r).toMatchObject({
			plistPath: join(agents, 'mreviewer.poll.plist'),
			intervalMinutes: 20,
			replaced: false
		});
		const plist = await readFile(r.plistPath, 'utf8');
		expect(plist).toContain('<integer>1200</integer>');
		expect(plist).toContain(`<string>${CLI_MAIN}</string>`);
		expect(plist).toContain(`<string>${paths.root}</string>`);
		expect(calls).toEqual([
			'launchctl bootout gui/501/mreviewer.poll',
			`launchctl bootstrap gui/501 ${r.plistPath}`
		]);
		expect(existsSync(paths.state.logs)).toBe(true);

		calls = [];
		expect((await installScheduler(opts())).replaced).toBe(true);
		expect(calls[0]).toBe('launchctl bootout gui/501/mreviewer.poll');
		expect(loaded).toBe(true);
	});

	it('refuses when config.yaml chose the UI scheduler', async () => {
		await writeFile(paths.config.configYaml, 'projects_root: /p\nscheduler: ui\n');
		await expect(installScheduler(opts())).rejects.toThrow(/scheduler: ui/);
		expect(calls).toEqual([]);
	});

	it('reports a failed bootstrap', async () => {
		const failing: Exec = async (file, args) => {
			if (args[0] === 'bootstrap')
				throw Object.assign(new Error('x'), { stderr: 'Bootstrap failed: 5: Input/output error' });
			return exec(file, args);
		};
		await expect(installScheduler({ ...opts(), exec: failing })).rejects.toThrow(
			new SchedulerError('launchctl bootstrap failed: Bootstrap failed: 5: Input/output error')
		);
	});

	it('reports status: loaded, last exit, last poll, and programs that went missing', async () => {
		expect(await schedulerStatus(opts())).toMatchObject({ installed: false, loaded: false });
		await installScheduler(opts());
		await writePollState(paths, { lastPollAt: '2026-12-03T12:00:00.000Z' });
		expect(await schedulerStatus(opts())).toMatchObject({
			installed: true,
			loaded: true,
			state: 'not running',
			lastExitCode: '0',
			lastPollAt: '2026-12-03T12:00:00.000Z',
			missingPrograms: [],
			queueLength: 0
		});
		// node upgraded through nvm: the old path is gone.
		await rm(join(bin, 'node'));
		expect((await schedulerStatus(opts())).missingPrograms).toEqual([join(bin, 'node')]);
	});

	it('uninstalls: unloads and removes the plist; twice is fine', async () => {
		await installScheduler(opts());
		const r = await uninstallScheduler(opts());
		expect(r.removed).toBe(true);
		expect(existsSync(r.plistPath)).toBe(false);
		expect(loaded).toBe(false);
		expect((await uninstallScheduler(opts())).removed).toBe(false);
	});
});
