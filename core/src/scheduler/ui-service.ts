import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { type InstancePaths, instancePaths, resolveHome } from '../home.ts';
import {
	buildLaunchAgent,
	CLI_MAIN,
	type Exec,
	jobPath,
	plistPrograms,
	SchedulerError
} from './launchd.ts';

const execFileAsync = promisify(execFile);
const defaultExec: Exec = (file, args) => execFileAsync(file, args);

/** launchd label of the always-on UI. */
export const UI_LABEL = 'mreviewer.ui';
/** The service's port; `pnpm dev` uses UI_PORT + 1 so both can run. */
export const UI_PORT = 4319;

export interface UiServiceOptions {
	paths?: InstancePaths;
	/** Test seams. */
	exec?: Exec;
	launchAgentsDir?: string;
	node?: string;
	envPath?: string;
	uid?: number;
}

function resolve(opts: UiServiceOptions) {
	const paths = opts.paths ?? instancePaths(resolveHome());
	const dir = opts.launchAgentsDir ?? join(homedir(), 'Library', 'LaunchAgents');
	const uid = opts.uid ?? userInfo().uid;
	return {
		paths,
		exec: opts.exec ?? defaultExec,
		plistPath: join(dir, `${UI_LABEL}.plist`),
		domain: `gui/${uid}`,
		service: `gui/${uid}/${UI_LABEL}`,
		logPath: join(paths.state.logs, 'ui.log')
	};
}

/**
 * Keep the UI running at http://127.0.0.1:UI_PORT: a LaunchAgent that starts `mreviewer ui` at
 * login and restarts it if it exits. Reinstall after a node upgrade.
 */
export async function installUiService(
	opts: UiServiceOptions = {}
): Promise<{ plistPath: string; logPath: string; url: string; replaced: boolean }> {
	if (process.platform !== 'darwin' && !opts.exec)
		throw new SchedulerError('The UI service needs macOS (launchd).');
	const r = resolve(opts);
	const node = opts.node ?? process.execPath;
	const plist = buildLaunchAgent({
		label: UI_LABEL,
		node,
		cli: CLI_MAIN,
		args: ['ui', '--no-open', '--port', String(UI_PORT)],
		instanceRoot: r.paths.root,
		// Posting from the UI needs gh; reviews it starts need claude and git.
		path: jobPath(node, opts.envPath ?? process.env.PATH),
		schedule: { keepAlive: true },
		logPath: r.logPath
	});
	await mkdir(dirname(r.plistPath), { recursive: true });
	await mkdir(dirname(r.logPath), { recursive: true });
	const replaced = existsSync(r.plistPath);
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
		url: `http://127.0.0.1:${UI_PORT}/`,
		replaced
	};
}

export async function uninstallUiService(
	opts: UiServiceOptions = {}
): Promise<{ removed: boolean; plistPath: string }> {
	const r = resolve(opts);
	const removed = existsSync(r.plistPath);
	await r.exec('launchctl', ['bootout', r.service]).catch(() => undefined);
	await rm(r.plistPath, { force: true });
	return { removed, plistPath: r.plistPath };
}

export interface UiServiceStatus {
	installed: boolean;
	loaded: boolean;
	state?: string;
	plistPath: string;
	logPath: string;
	url: string;
	missingPrograms: string[];
}

export async function uiServiceStatus(opts: UiServiceOptions = {}): Promise<UiServiceStatus> {
	const r = resolve(opts);
	const installed = existsSync(r.plistPath);
	const status: UiServiceStatus = {
		installed,
		loaded: false,
		plistPath: r.plistPath,
		logPath: r.logPath,
		url: `http://127.0.0.1:${UI_PORT}/`,
		missingPrograms: []
	};
	if (installed) {
		const plist = await readFile(r.plistPath, 'utf8');
		status.missingPrograms = plistPrograms(plist).filter((p) => !existsSync(p));
	}
	try {
		const { stdout } = await r.exec('launchctl', ['print', r.service]);
		status.loaded = true;
		const state = /^\s*state = (.+)$/m.exec(stdout)?.[1];
		if (state) status.state = state.trim();
	} catch {
		// Not loaded.
	}
	return status;
}
