import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { loadConfig } from '../config.ts';
import { ENGINE_ROOT } from '../engine.ts';
import { type InstancePaths, instancePaths, resolveHome } from '../home.ts';
import { readPollState, readQueue } from '../poll/state.ts';

const execFileAsync = promisify(execFile);

/** launchd job label; also the plist's file name. */
export const LAUNCHD_LABEL = 'mreviewer.poll';
/** The CLI entry point launchd runs (node strips the TypeScript types itself). */
export const CLI_MAIN = join(ENGINE_ROOT, 'cli', 'src', 'main.ts');
/** Programs a poll needs; their directories go on the job's PATH. */
export const REQUIRED_PROGRAMS = ['claude', 'gh', 'git'] as const;
/** launchd's own PATH, always kept. */
const SYSTEM_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];

export class SchedulerError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'SchedulerError';
	}
}

export type Exec = (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
const defaultExec: Exec = (file, args) => execFileAsync(file, args);

export interface LaunchAgentSpec {
	label: string;
	/** Absolute path of node, and of the CLI entry point. */
	node: string;
	cli: string;
	/** CLI arguments, e.g. ['poll']. */
	args: string[];
	/** $MREVIEWER_HOME for the job. */
	instanceRoot: string;
	path: string;
	/** Run every N seconds (and at login), or keep running and restart when it exits. */
	schedule: { intervalSeconds: number } | { keepAlive: true };
	logPath: string;
}

const escapeXml = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A LaunchAgent plist that runs `mreviewer <args>` at login, then on its schedule, logging to a file. */
export function buildLaunchAgent(spec: LaunchAgentSpec): string {
	const str = (s: string) => `<string>${escapeXml(s)}</string>`;
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	${str(spec.label)}
	<key>ProgramArguments</key>
	<array>
		${str(spec.node)}
		${str(spec.cli)}
		${spec.args.map(str).join('\n\t\t')}
	</array>
	<key>EnvironmentVariables</key>
	<dict>
		<key>MREVIEWER_HOME</key>
		${str(spec.instanceRoot)}
		<key>PATH</key>
		${str(spec.path)}
	</dict>
	${
		'keepAlive' in spec.schedule
			? '<key>KeepAlive</key>\n\t<true/>'
			: `<key>StartInterval</key>\n\t<integer>${spec.schedule.intervalSeconds}</integer>`
	}
	<key>RunAtLoad</key>
	<true/>
	<key>ProcessType</key>
	${str('Background')}
	<key>StandardOutPath</key>
	${str(spec.logPath)}
	<key>StandardErrorPath</key>
	${str(spec.logPath)}
</dict>
</plist>
`;
}

/** Find a program on a PATH string, like `which`. */
export function findOnPath(program: string, path: string | undefined): string | undefined {
	for (const dir of (path ?? '').split(delimiter)) {
		if (dir && existsSync(join(dir, program))) return join(dir, program);
	}
	return undefined;
}

/**
 * The job's PATH: node's directory and the directories of claude, gh and git as found now, then
 * launchd's system default. Throws if a required program is missing.
 */
export function jobPath(node: string, envPath: string | undefined): string {
	const dirs = [dirname(node)];
	const missing: string[] = [];
	for (const program of REQUIRED_PROGRAMS) {
		const found = findOnPath(program, envPath);
		if (found) dirs.push(dirname(found));
		else missing.push(program);
	}
	if (missing.length > 0)
		throw new SchedulerError(`Not found on PATH: ${missing.join(', ')}. Install them first.`);
	return [...new Set([...dirs, ...SYSTEM_PATH])].join(delimiter);
}

export interface SchedulerOptions {
	paths?: InstancePaths;
	/** Test seams. */
	exec?: Exec;
	launchAgentsDir?: string;
	node?: string;
	envPath?: string;
	uid?: number;
}

function resolve(opts: SchedulerOptions) {
	const paths = opts.paths ?? instancePaths(resolveHome());
	const dir = opts.launchAgentsDir ?? join(homedir(), 'Library', 'LaunchAgents');
	const uid = opts.uid ?? userInfo().uid;
	return {
		paths,
		exec: opts.exec ?? defaultExec,
		plistPath: join(dir, `${LAUNCHD_LABEL}.plist`),
		domain: `gui/${uid}`,
		service: `gui/${uid}/${LAUNCHD_LABEL}`,
		logPath: join(paths.state.logs, 'poll.log')
	};
}

export interface InstallResult {
	plistPath: string;
	logPath: string;
	intervalMinutes: number;
	path: string;
	/** Replaced an existing job. */
	replaced: boolean;
}

/**
 * Write the LaunchAgent and load it: `mreviewer poll` runs now and every poll_interval_minutes.
 * Reinstalling replaces the job (after a node upgrade, or a new interval).
 */
export async function installScheduler(opts: SchedulerOptions = {}): Promise<InstallResult> {
	if (process.platform !== 'darwin' && !opts.exec)
		throw new SchedulerError('The launchd scheduler needs macOS.');
	const r = resolve(opts);
	const config = await loadConfig(r.paths);
	if (config.scheduler !== 'launchd')
		throw new SchedulerError(
			`config.yaml has scheduler: ${config.scheduler}; set scheduler: launchd to use launchd.`
		);
	const node = opts.node ?? process.execPath;
	const path = jobPath(node, opts.envPath ?? process.env.PATH);
	const plist = buildLaunchAgent({
		label: LAUNCHD_LABEL,
		node,
		cli: CLI_MAIN,
		args: ['poll'],
		instanceRoot: r.paths.root,
		path,
		schedule: { intervalSeconds: Math.round(config.poll_interval_minutes * 60) },
		logPath: r.logPath
	});

	await mkdir(dirname(r.plistPath), { recursive: true });
	await mkdir(dirname(r.logPath), { recursive: true });
	const replaced = existsSync(r.plistPath);
	// Unload a previous job first; bootstrap refuses a loaded label.
	await r.exec('launchctl', ['bootout', r.service]).catch(() => undefined);
	await writeFile(r.plistPath, plist);
	try {
		await r.exec('launchctl', ['bootstrap', r.domain, r.plistPath]);
	} catch (err) {
		throw new SchedulerError(
			`launchctl bootstrap failed: ${(err as { stderr?: string }).stderr?.trim() || (err as Error).message}`
		);
	}
	return {
		plistPath: r.plistPath,
		logPath: r.logPath,
		intervalMinutes: config.poll_interval_minutes,
		path,
		replaced
	};
}

/** Unload the job and remove its plist. Reviews in flight finish; nothing else is touched. */
export async function uninstallScheduler(
	opts: SchedulerOptions = {}
): Promise<{ removed: boolean; plistPath: string }> {
	const r = resolve(opts);
	const removed = existsSync(r.plistPath);
	await r.exec('launchctl', ['bootout', r.service]).catch(() => undefined);
	await rm(r.plistPath, { force: true });
	return { removed, plistPath: r.plistPath };
}

export interface SchedulerStatus {
	installed: boolean;
	loaded: boolean;
	plistPath: string;
	logPath: string;
	/** From launchctl print: running, not running, … */
	state?: string;
	lastExitCode?: string;
	/** Programs in the installed plist that no longer exist (e.g. node after an nvm upgrade). */
	missingPrograms: string[];
	lastPollAt?: string;
	pausedUntil?: string;
	queueLength: number;
}

/** Programs the installed plist points at. Exported for tests. */
export function plistPrograms(plist: string): string[] {
	const args = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist)?.[1] ?? '';
	return [...args.matchAll(/<string>([^<]*)<\/string>/g)]
		.map((m) => m[1] ?? '')
		.filter((a) => a.startsWith('/'));
}

/** Whether the job is installed and loaded, how it last exited, and the queue's state. */
export async function schedulerStatus(opts: SchedulerOptions = {}): Promise<SchedulerStatus> {
	const r = resolve(opts);
	const installed = existsSync(r.plistPath);
	const status: SchedulerStatus = {
		installed,
		loaded: false,
		plistPath: r.plistPath,
		logPath: r.logPath,
		missingPrograms: [],
		queueLength: (await readQueue(r.paths)).length
	};
	if (installed) {
		const plist = await readFile(r.plistPath, 'utf8');
		status.missingPrograms = plistPrograms(plist).filter((p) => !existsSync(p));
	}
	try {
		const { stdout } = await r.exec('launchctl', ['print', r.service]);
		status.loaded = true;
		const state = /^\s*state = (.+)$/m.exec(stdout)?.[1];
		const exit = /^\s*last exit code = (.+)$/m.exec(stdout)?.[1];
		if (state) status.state = state.trim();
		if (exit) status.lastExitCode = exit.trim();
	} catch {
		// Not loaded.
	}
	const poll = await readPollState(r.paths);
	if (poll.lastPollAt) status.lastPollAt = poll.lastPollAt;
	if (poll.pausedUntil) status.pausedUntil = poll.pausedUntil;
	return status;
}
