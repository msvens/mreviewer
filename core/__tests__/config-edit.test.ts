import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setRepoPaused } from '../src/config-edit.ts';
import { instancePaths, type InstancePaths } from '../src/home.ts';

const CONFIG = `# mine
projects_root: ~/p

repos:
  - name: o/a # the app
    path: a
    stack: go
    run_checks: true
  - name: o/b
    path: b
    stack: go
`;

let root: string;
let paths: InstancePaths;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'mreviewer-cfg-'));
	paths = instancePaths(root);
	await mkdir(paths.config.root, { recursive: true });
	await writeFile(paths.config.configYaml, CONFIG);
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('setRepoPaused', () => {
	it('pauses and resumes one repo, keeping comments and other keys', async () => {
		await setRepoPaused(paths, 'O/A', true);
		const paused = await readFile(paths.config.configYaml, 'utf8');
		expect(paused).toContain('# mine');
		expect(paused).toContain('name: o/a # the app');
		expect(paused).toMatch(/run_checks: true\n\s+paused: true/);
		await setRepoPaused(paths, 'o/a', false);
		expect(await readFile(paths.config.configYaml, 'utf8')).toBe(CONFIG);
	});

	it('refuses an unknown repo and leaves the file alone', async () => {
		await expect(setRepoPaused(paths, 'o/zzz', true)).rejects.toThrow(/not in config.yaml/);
		expect(await readFile(paths.config.configYaml, 'utf8')).toBe(CONFIG);
	});
});
