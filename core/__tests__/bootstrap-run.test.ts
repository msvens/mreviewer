import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BootstrapError, ownedStacks, runBootstrap } from '../src/bootstrap/run.ts';
import type { GitHubHistory } from '../src/github.ts';
import { instancePaths, type InstancePaths } from '../src/home.ts';
import { acquireRunLock } from '../src/lock.ts';

/** Fake `claude`: records the prompt and writes a proposal as the bootstrap skill would. */
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const out = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
const prompt = process.argv[process.argv.indexOf('-p') + 1];
const field = (name) => (prompt.match(new RegExp('^' + name + ': (.*)$', 'm')) || [])[1];
const dir = field('Proposal directory');
const mode = process.env.FAKE_MODE;
out({ type: 'system', subtype: 'init', apiKeySource: 'none', tools: [], skills: [], plugins: [] });
fs.writeFileSync(path.join(dir, 'prompt.txt'), prompt);
if (mode !== 'nothing') {
  fs.mkdirSync(path.join(dir, 'config', 'conventions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'conventions', 'go.md'), '# Go conventions\\n\\n- Wrap errors with %w.\\n');
  fs.writeFileSync(path.join(dir, 'config', 'repos.yaml'), '- name: msvens/svc\\n  path: svc\\n  stack: go\\n  role: active\\n  authority: true\\n');
  fs.writeFileSync(path.join(dir, 'notes.md'), '# Bootstrap go\\n');
}
out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 12, total_cost_usd: 0,
  permission_denials: mode === 'denial' ? [{ tool_name: 'Bash', tool_use_id: 't', tool_input: { command: 'find .' } }] : [] });
`;

const git = (cwd: string, args: string[]) =>
	execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		env: {
			...process.env,
			GIT_CONFIG_GLOBAL: '/dev/null',
			GIT_AUTHOR_NAME: 'me',
			GIT_AUTHOR_EMAIL: 'me@x',
			GIT_COMMITTER_NAME: 'me',
			GIT_COMMITTER_EMAIL: 'me@x'
		}
	});

// Each test builds real git repos: slow under a full parallel run.
vi.setConfig({ testTimeout: 30_000 });

let root: string;
let paths: InstancePaths;
let claudeBin: string;
const github: GitHubHistory = { viewer: async () => 'msvens', reviewActivity: async () => [] };

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'mreviewer-bootrun-'));
	const projects = join(root, 'projects');
	for (const [name, file, content] of [
		['svc', 'go.mod', 'module svc\n\ngo 1.23\n'],
		['web', 'package.json', '{"devDependencies":{"svelte":"^5.0.0"}}']
	] as const) {
		const dir = join(projects, name);
		await mkdir(dir, { recursive: true });
		git(dir, ['init', '-q', '-b', 'main']);
		await writeFile(join(dir, file), content);
		git(dir, ['add', '.']);
		git(dir, ['commit', '-q', '-m', 'init']);
		git(dir, ['remote', 'add', 'origin', `git@github.com:msvens/${name}.git`]);
	}
	paths = instancePaths(join(root, 'inst'));
	await mkdir(paths.config.root, { recursive: true });
	await writeFile(
		paths.config.configYaml,
		`projects_root: ${projects}\nreview:\n  model: review-model\n`
	);
	claudeBin = join(root, 'fake-claude.cjs');
	await writeFile(claudeBin, FAKE_CLAUDE);
	await chmod(claudeBin, 0o755);
});
afterEach(() => rm(root, { recursive: true, force: true }));

const run = (mode: string, extra: object = {}) =>
	runBootstrap({
		stack: 'go',
		paths,
		github,
		claudeBin,
		env: { ...process.env, FAKE_MODE: mode },
		now: new Date('2026-12-03T10:00:00Z'),
		...extra
	});

describe('runBootstrap', () => {
	it('runs the skill on the stack, with your checkouts read-only, and collects the proposal', async () => {
		const r = await run('ok');
		expect(r.model).toBe('review-model');
		expect(r.repos.map((x) => x.name)).toEqual(['msvens/svc']);
		expect(r.proposal?.id).toBe(`bootstrap-go-${r.gathered.runId}`);
		expect(r.proposal?.files.map((f) => f.path)).toEqual(['conventions/go.md', 'repos.yaml']);

		const prompt = await readFile(join(r.proposalDir, 'prompt.txt'), 'utf8');
		expect(prompt).toMatch(/^\/mreviewer:bootstrap go$/m);
		expect(prompt).toContain('Repos of this stack: msvens/svc (svc)');
		expect(prompt).toContain(`Current config (read-only): ${paths.config.root}`);
		expect(prompt).toContain('Today: 2026-12-03');

		// The agent's settings: projects_root readable, not writable, secrets hidden.
		const settings = JSON.parse(
			await readFile(join(paths.state.run, r.gathered.runId, 'settings.json'), 'utf8')
		);
		const projects = join(root, 'projects');
		expect(settings.permissions.additionalDirectories).toContain(projects);
		expect(settings.sandbox.filesystem.denyWrite).toContain(projects);
		expect(settings.sandbox.filesystem.denyRead).toContain(`${projects}/**/.env`);

		// History was gathered for this stack's repos only.
		expect(r.gathered.history.map((h) => h.name)).toEqual(['msvens/svc']);

		const record = JSON.parse(await readFile(r.recordPath, 'utf8'));
		expect(record).toMatchObject({
			kind: 'bootstrap',
			stack: 'go',
			numTurns: 12,
			proposalFiles: ['conventions/go.md', 'repos.yaml']
		});
		// config/ is untouched until you approve.
		expect(await readFile(paths.config.configYaml, 'utf8')).not.toContain('msvens/svc');
	});

	it('uses --model over bootstrap.model and logs refused tool calls', async () => {
		const r = await run('denial', { model: 'other-model' });
		expect(r.model).toBe('other-model');
		const denied = await readFile(join(paths.state.logs, 'denied.jsonl'), 'utf8');
		expect(JSON.parse(denied.trim())).toMatchObject({ ref: 'bootstrap go', tool: 'Bash' });
	});

	it('reports a run that proposed nothing', async () => {
		const r = await run('nothing');
		expect(r.proposal).toBeUndefined();
	});

	it('refuses a stack you have no repos of, naming the stacks you have', async () => {
		await expect(run('ok', { stack: 'rust' })).rejects.toThrow(
			/No repos of stack "rust" that you own \(stacks: go, svelte\)/
		);
		await expect(run('ok', { stack: '../x' })).rejects.toThrow(BootstrapError);
	});

	it('refuses to start while another run holds the lock', async () => {
		await mkdir(paths.state.root, { recursive: true });
		const release = await acquireRunLock(paths.state.runLock, 'o/r#1');
		await expect(run('ok')).rejects.toThrow(/Another run holds/);
		await release();
	});

	it('lists owned stacks by frequency', () => {
		expect(
			ownedStacks([
				{ owned: true, stacks: ['go'] },
				{ owned: true, stacks: ['sveltekit', 'typescript'] },
				{ owned: true, stacks: ['go'] },
				{ owned: false, stacks: ['rust'] }
			] as never)
		).toEqual(['go', 'sveltekit', 'typescript']);
	});
});
