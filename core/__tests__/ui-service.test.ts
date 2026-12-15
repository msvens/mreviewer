import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { instancePaths, type InstancePaths } from '../src/home.ts';
import type { Exec } from '../src/scheduler/launchd.ts';
import {
	installUiService,
	uiServiceStatus,
	uninstallUiService
} from '../src/scheduler/ui-service.ts';
import { rotateUiToken, uiToken, uiTokenFile } from '../src/ui-token.ts';

let root: string;
let paths: InstancePaths;
let bin: string;
let calls: string[];
let loaded: boolean;
const exec: Exec = async (file, args) => {
	calls.push([file, ...args].join(' '));
	if (args[0] === 'bootstrap') loaded = true;
	if (args[0] === 'bootout') loaded = false;
	if (args[0] === 'print') {
		if (!loaded) throw new Error('not found');
		return { stdout: '\tstate = running\n', stderr: '' };
	}
	return { stdout: '', stderr: '' };
};

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'mreviewer-uisvc-'));
	paths = instancePaths(join(root, 'inst'));
	bin = join(root, 'bin');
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
	launchAgentsDir: join(root, 'LaunchAgents'),
	node: join(bin, 'node'),
	envPath: bin,
	uid: 501
});

describe('UI service', () => {
	it('keeps mreviewer ui running on 4319, and reports it', async () => {
		const r = await installUiService(opts());
		expect(r).toMatchObject({ url: 'http://127.0.0.1:4319/', replaced: false });
		const plist = await readFile(r.plistPath, 'utf8');
		expect(plist).toMatch(
			/<string>ui<\/string>\s*<string>--no-open<\/string>\s*<string>--port<\/string>\s*<string>4319<\/string>/
		);
		expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
		expect(calls.at(-1)).toBe(`launchctl bootstrap gui/501 ${r.plistPath}`);
		expect(await uiServiceStatus(opts())).toMatchObject({
			installed: true,
			loaded: true,
			state: 'running',
			missingPrograms: []
		});
		expect((await uninstallUiService(opts())).removed).toBe(true);
		expect(await uiServiceStatus(opts())).toMatchObject({ installed: false, loaded: false });
	});
});

describe('UI token', () => {
	it('is created once, private to you, and stable until rotated', async () => {
		const first = await uiToken(paths);
		expect(first.length).toBeGreaterThanOrEqual(43);
		expect(await uiToken(paths)).toBe(first);
		expect((await stat(uiTokenFile(paths))).mode & 0o777).toBe(0o600);
		const next = await rotateUiToken(paths);
		expect(next).not.toBe(first);
		expect(await uiToken(paths)).toBe(next);
	});
});
