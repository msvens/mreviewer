import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.ts';
import { instancePaths, type InstancePaths } from '../src/home.ts';
import {
	approveProposal,
	collectProposal,
	listProposals,
	mergeRepos,
	parseProposedRepos,
	ProposalError,
	rejectProposal,
	showProposal
} from '../src/proposals.ts';

const CONFIG = `# my instance
projects_root: ~/projects # where checkouts live

repos:
  # the photo backend
  - name: msvens/mphotos
    path: github.com/msvens/mphotos
    stack: go
    run_checks: true # I decided this
    allow_localhost: true
`;

let root: string;
let paths: InstancePaths;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'mreviewer-prop-'));
	paths = instancePaths(join(root, 'inst'));
	await mkdir(paths.config.conventions, { recursive: true });
	await writeFile(paths.config.configYaml, CONFIG);
	await writeFile(join(paths.config.conventions, 'go.md'), '# Go conventions\n\n- old rule\n');
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** Write a proposal directory as the agent would, then collect it. */
async function propose(id: string, files: Record<string, string>, notes = '# notes\n') {
	const dir = join(paths.state.proposals, id);
	for (const [path, content] of Object.entries(files)) {
		await mkdir(dirname(join(dir, path)), { recursive: true });
		await writeFile(join(dir, path), content);
	}
	await writeFile(join(dir, 'notes.md'), notes);
	return collectProposal({
		dir,
		kind: 'bootstrap',
		subject: 'go',
		runId: 'r1',
		now: new Date(`2026-12-0${id.length % 9}T00:00:00Z`)
	});
}

const REPOS = `- name: msvens/mphotos
  path: github.com/msvens/mphotos
  stack: go
  role: active
  authority: true
- name: msvens/mimage
  path: github.com/msvens/mimage
  stack: go
  role: maintained
  authority: false
`;

describe('collectProposal', () => {
	it('keeps allowed config files and ignores everything else', async () => {
		const p = await propose('p1', {
			'config/conventions/go.md': '# Go\n\n- new rule\n',
			'config/repos.yaml': REPOS,
			'config/config.yaml': 'projects_root: /evil\n',
			'config/tools/x.sh': 'rm -rf /\n',
			'config/../outside.md': 'x'
		});
		expect(p?.files).toEqual([
			{ path: 'conventions/go.md', action: 'replace', status: 'pending' },
			{ path: 'repos.yaml', action: 'merge', status: 'pending' }
		]);
		expect(p?.ignored.map((i) => i.path)).toEqual(['config.yaml', 'tools/x.sh']);
		expect(p?.status).toBe('pending');
		expect(existsSync(join(paths.state.proposals, 'p1', 'proposal.json'))).toBe(true);
	});

	it('refuses repo entries that switch on checks or auto-posting', async () => {
		const p = await propose('p2', {
			'config/repos.yaml': `- name: msvens/mphotos\n  path: x\n  stack: go\n  role: active\n  authority: true\n  run_checks: true\n`
		});
		expect(p?.files).toEqual([]);
		expect(p?.ignored[0]?.reason).toMatch(/repos\.yaml is invalid.*run_checks/);
		expect(p?.status).toBe('rejected');
		expect(() => parseProposedRepos('- name: a/b\n  path: p\n  stack: go\n')).toThrow(/role/);
	});

	it('returns nothing when the agent proposed nothing', async () => {
		await mkdir(join(paths.state.proposals, 'empty'), { recursive: true });
		const p = await collectProposal({
			dir: join(paths.state.proposals, 'empty'),
			kind: 'bootstrap',
			subject: 'go',
			runId: 'r1'
		});
		expect(p).toBeUndefined();
	});
});

describe('mergeRepos', () => {
	it('updates owned keys, keeps your own keys and comments, and appends new repos', () => {
		const merged = mergeRepos(CONFIG, parseProposedRepos(REPOS));
		expect(merged).toContain('# my instance');
		expect(merged).toContain('# the photo backend');
		expect(merged).toContain('run_checks: true # I decided this');
		const config = parseConfig(merged);
		expect(config.repos).toEqual([
			expect.objectContaining({
				name: 'msvens/mphotos',
				role: 'active',
				authority: true,
				run_checks: true,
				allow_localhost: true
			}),
			expect.objectContaining({ name: 'msvens/mimage', role: 'maintained', run_checks: false })
		]);
	});

	it('creates the repos list when config.yaml has none', () => {
		const merged = mergeRepos('projects_root: ~/p\n', parseProposedRepos(REPOS));
		expect(parseConfig(merged).repos.map((r) => r.name)).toEqual([
			'msvens/mphotos',
			'msvens/mimage'
		]);
	});
});

describe('show, approve and reject', () => {
	it('shows notes and diffs against config/ without changing anything', async () => {
		await propose('p3', {
			'config/conventions/go.md': '# Go conventions\n\n- new rule\n',
			'config/conventions/general.md': '# General\n\n- small PRs\n',
			'config/repos.yaml': REPOS
		});
		const before = await readFile(paths.config.configYaml, 'utf8');
		const { notes, diffs } = await showProposal(paths, 'p3');
		expect(notes).toBe('# notes\n');
		const byPath = Object.fromEntries(diffs.map((d) => [d.path, d.diff]));
		expect(byPath['conventions/go.md']).toContain('-- old rule');
		expect(byPath['conventions/go.md']).toContain('+- new rule');
		expect(byPath['conventions/general.md']).toContain('--- /dev/null');
		expect(byPath['repos.yaml']).toContain('+  - name: msvens/mimage');
		expect(await readFile(paths.config.configYaml, 'utf8')).toBe(before);
	});

	it('approves chosen files only, then the rest', async () => {
		await propose('p4', {
			'config/conventions/go.md': '# Go conventions\n\n- new rule\n',
			'config/repos.yaml': REPOS
		});
		const first = await approveProposal(paths, 'p4', ['conventions/go.md']);
		expect(first.applied).toEqual([join(paths.config.conventions, 'go.md')]);
		expect(first.proposal.status).toBe('partly-approved');
		expect(await readFile(join(paths.config.conventions, 'go.md'), 'utf8')).toContain('new rule');
		expect(await readFile(paths.config.configYaml, 'utf8')).toBe(CONFIG);

		const second = await approveProposal(paths, 'p4');
		expect(second.applied).toEqual([paths.config.configYaml]);
		expect(second.proposal.status).toBe('approved');
		expect(parseConfig(await readFile(paths.config.configYaml, 'utf8')).repos).toHaveLength(2);
		await expect(approveProposal(paths, 'p4')).rejects.toThrow(/Nothing pending/);
		await expect(rejectProposal(paths, 'p4')).rejects.toThrow(/already approved/);
	});

	it('keeps decided conflicts when a proposal made before the decision is approved', async () => {
		const decided =
			'# Go conventions\n\n- old rule\n\n## Decided\n\n- Wrap errors with %w.\n  Decided: 2026-12-17 (was a conflict: Errors)\n';
		await writeFile(join(paths.config.conventions, 'go.md'), decided);
		await propose('p7', {
			'config/conventions/go.md':
				'# Go conventions\n\n- new rule\n\n## Conflicts (decide)\n\n- Errors: a wraps, b does not.\n'
		});
		await approveProposal(paths, 'p7');
		const text = await readFile(join(paths.config.conventions, 'go.md'), 'utf8');
		expect(text).toContain('- new rule');
		expect(text).toContain('- Wrap errors with %w.\n  Decided: 2026-12-17');
		expect(text).not.toContain('## Conflicts');
	});

	it('applies nothing when config.yaml cannot take the merge', async () => {
		await propose('p5', {
			'config/conventions/go.md': '# Go\n\n- new rule\n',
			'config/repos.yaml': REPOS
		});
		// repos is not a list: never overwritten.
		await writeFile(paths.config.configYaml, 'projects_root: ~/p\nrepos: {}\n');
		await expect(approveProposal(paths, 'p5')).rejects.toThrow(/repos is not a list/);
		// The merge works but the result is invalid (an unknown top-level key you wrote).
		await writeFile(paths.config.configYaml, 'projects_root: ~/p\ntypo_key: 1\n');
		await expect(approveProposal(paths, 'p5')).rejects.toThrow(ProposalError);
		// Neither attempt applied the conventions file either.
		expect(await readFile(join(paths.config.conventions, 'go.md'), 'utf8')).toContain('old rule');
	});

	it('rejects, refuses unknown files, and finds proposals by unique prefix', async () => {
		await propose('bootstrap-go-a', { 'config/conventions/go.md': 'x\n' });
		await propose('bootstrap-go-bb', { 'config/conventions/go.md': 'y\n' });
		await expect(approveProposal(paths, 'bootstrap-go')).rejects.toThrow(/matches 2 proposals/);
		await expect(approveProposal(paths, 'bootstrap-go-a', ['nope.md'])).rejects.toThrow(
			/Not in bootstrap-go-a: nope\.md/
		);
		expect((await rejectProposal(paths, 'bootstrap-go-a')).status).toBe('rejected');
		await expect(approveProposal(paths, 'bootstrap-go-a')).rejects.toThrow(/was rejected/);
		expect((await listProposals(paths)).map((p) => [p.id, p.status])).toEqual([
			['bootstrap-go-bb', 'pending'],
			['bootstrap-go-a', 'rejected']
		]);
		await expect(showProposal(paths, 'zzz')).rejects.toThrow(/No proposal "zzz"/);
	});
});
