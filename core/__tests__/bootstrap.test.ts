import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gatherBootstrap, windowStart } from '../src/bootstrap/gather.ts';
import { fixCommits, fixKind, parseLog, prFromSubject } from '../src/bootstrap/history.ts';
import {
	detectStack,
	findGitRepos,
	inventoryRepo,
	isYourEmail,
	parseGitHubRemote
} from '../src/bootstrap/inventory.ts';
import type { GitHubHistory, ReviewActivity } from '../src/github.ts';
import { instancePaths } from '../src/home.ts';

const baseEnv = {
	...process.env,
	GIT_CONFIG_GLOBAL: '/dev/null',
	GIT_CONFIG_NOSYSTEM: '1',
	GIT_AUTHOR_NAME: 'me',
	GIT_AUTHOR_EMAIL: 'me@example.com',
	GIT_COMMITTER_NAME: 'me',
	GIT_COMMITTER_EMAIL: 'me@example.com'
};
const sh = (cwd: string, args: string[], env: Record<string, string> = {}) =>
	execFileSync('git', args, { cwd, env: { ...baseEnv, ...env }, encoding: 'utf8' }).trim();

/** Commit everything at a fixed date, optionally as someone else. */
const commit = async (
	dir: string,
	file: string,
	message: string,
	date: string,
	email = 'me@example.com'
) => {
	await writeFile(join(dir, file), `${message}\n`);
	sh(dir, ['add', '.']);
	sh(dir, ['commit', '-q', '-m', message], {
		GIT_AUTHOR_DATE: date,
		GIT_COMMITTER_DATE: date,
		GIT_AUTHOR_EMAIL: email
	});
};

// Each test builds real git repos: slow under a full parallel run.
vi.setConfig({ testTimeout: 30_000 });

let root: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'mreviewer-boot-'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** A repo on main with a merged PR (merge commit), a fix after it, and a squash-merged fix. */
async function historyRepo(dir: string) {
	await mkdir(dir, { recursive: true });
	sh(dir, ['init', '-q', '-b', 'main']);
	sh(dir, ['config', 'user.email', 'me@example.com']);
	await commit(dir, 'a.txt', 'init', '2026-01-01T10:00:00Z');
	sh(dir, ['switch', '-q', '-c', 'feature']);
	await commit(dir, 'b.ts', 'add feature', '2026-02-01T10:00:00Z');
	sh(dir, ['switch', '-q', 'main']);
	sh(
		dir,
		[
			'merge',
			'-q',
			'--no-ff',
			'feature',
			'-m',
			'Merge pull request #4 from me/feature\n\nAdd the feature'
		],
		{
			GIT_AUTHOR_DATE: '2026-02-02T10:00:00Z',
			GIT_COMMITTER_DATE: '2026-02-02T10:00:00Z'
		}
	);
	// Direct fix 3 days later: follows PR #4.
	await commit(dir, 'b.ts', 'fix: null check in feature', '2026-02-05T10:00:00Z');
	// A PR merged as a merge commit whose title says fix, 30 days later: outside the window of #4.
	sh(dir, ['switch', '-q', '-c', 'hotfix']);
	await commit(dir, 'c.ts', 'tweak', '2026-03-07T09:00:00Z');
	sh(dir, ['switch', '-q', 'main']);
	sh(
		dir,
		[
			'merge',
			'-q',
			'--no-ff',
			'hotfix',
			'-m',
			'Merge pull request #6 from me/hotfix\n\nFix crash on empty list'
		],
		{
			GIT_AUTHOR_DATE: '2026-03-07T10:00:00Z',
			GIT_COMMITTER_DATE: '2026-03-07T10:00:00Z'
		}
	);
	// Squash merge of a fix PR the next day: follows #6.
	await commit(dir, 'a.txt', 'Fix typo in docs (#7)', '2026-03-08T10:00:00Z');
	// Someone else's commit.
	await commit(dir, 'd.txt', 'chore: bump', '2026-03-09T10:00:00Z', 'bot@example.com');
}

describe('repo discovery', () => {
	it('finds checkouts and worktrees, skipping hidden and dependency folders and nested repos', async () => {
		for (const d of ['github.com/me/a', 'github.com/me/a/sub', 'x/node_modules/pkg', '.hidden/r'])
			await mkdir(join(root, d, '.git'), { recursive: true });
		await mkdir(join(root, 'wt'), { recursive: true });
		await writeFile(join(root, 'wt', '.git'), 'gitdir: elsewhere\n');
		await mkdir(join(root, 'a', 'b', 'c', 'd', 'e', '.git'), { recursive: true });
		expect(await findGitRepos(root)).toEqual([join(root, 'github.com/me/a'), join(root, 'wt')]);
	});

	it('parses GitHub remotes in ssh and https form', () => {
		expect(parseGitHubRemote('git@github.com:msvens/chess.git')).toEqual({
			owner: 'msvens',
			repo: 'chess'
		});
		expect(parseGitHubRemote('https://github.com/msvens/schack-se-sdk')).toEqual({
			owner: 'msvens',
			repo: 'schack-se-sdk'
		});
		expect(parseGitHubRemote('https://gitlab.com/a/b.git')).toBeUndefined();
	});

	it('detects stacks and notable versions from root manifests', async () => {
		await writeFile(
			join(root, 'package.json'),
			JSON.stringify({
				dependencies: { '@sveltejs/kit': '^2.5.0' },
				devDependencies: { svelte: '^5.1.0', typescript: '^5.6.0', lodash: '1' }
			})
		);
		await writeFile(join(root, 'go.mod'), 'module x\n\ngo 1.23.4\n');
		await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages: []\n');
		expect(await detectStack(root)).toEqual({
			stacks: ['sveltekit', 'typescript', 'go'],
			versions: {
				svelte: '^5.1.0',
				'@sveltejs/kit': '^2.5.0',
				typescript: '^5.6.0',
				go: '1.23.4'
			},
			workspace: true
		});
		expect(await detectStack(join(root, 'nope'))).toEqual({
			stacks: [],
			versions: {},
			workspace: false
		});
	});

	it('counts your commits by user.email and by GitHub noreply address', () => {
		expect(isYourEmail('Me@Example.com', 'me@example.com', 'msvens')).toBe(true);
		expect(isYourEmail('123+msvens@users.noreply.github.com', undefined, 'msvens')).toBe(true);
		expect(isYourEmail('msvens@users.noreply.github.com', undefined, 'MSvens')).toBe(true);
		expect(isYourEmail('other@example.com', 'me@example.com', 'msvens')).toBe(false);
	});
});

describe('fix commits', () => {
	it('recognises fix and revert subjects, and PR numbers', () => {
		expect(fixKind('fix: x')).toBe('fix');
		expect(fixKind('fix(ui)!: x')).toBe('fix');
		expect(fixKind('Fixed the thing')).toBe('fix');
		expect(fixKind('Revert "add x"')).toBe('revert');
		expect(fixKind('prefix stuff')).toBeUndefined();
		expect(fixKind('fixture update')).toBeUndefined();
		expect(prFromSubject('Merge pull request #12 from a/b')).toBe(12);
		expect(prFromSubject('Add x (#7)')).toBe(7);
		expect(prFromSubject('Add x #7')).toBeUndefined();
	});

	it('reads PR titles from merge commit bodies', () => {
		const out =
			'\x1eabc\x1f2026-01-01T00:00:00Z\x1fMerge pull request #3 from a/b\x1f\nFix it\n\nmore\n\x1d\n\nsrc/x.ts\n' +
			'\x1edef\x1f2026-01-02T00:00:00Z\x1ffix: y\x1f\x1d\n\na.ts\nb.ts\n';
		expect(parseLog(out)).toEqual([
			{
				sha: 'abc',
				date: '2026-01-01T00:00:00Z',
				subject: 'Merge pull request #3 from a/b',
				title: 'Fix it',
				files: ['src/x.ts']
			},
			{
				sha: 'def',
				date: '2026-01-02T00:00:00Z',
				subject: 'fix: y',
				title: 'fix: y',
				files: ['a.ts', 'b.ts']
			}
		]);
	});

	it('links fixes to the merged PR they followed within the window', async () => {
		const dir = join(root, 'repo');
		await historyRepo(dir);
		const fixes = await fixCommits(dir, 'HEAD', '2026-01-15T00:00:00Z');
		expect(
			fixes.map((f) => [f.subject, f.kind, f.pr, f.after?.pr, f.after?.days, f.files])
		).toEqual([
			['fix: null check in feature', 'fix', undefined, 4, 3, ['b.ts']],
			// 33 days after #4: no `after`. Its files come from the PR's diff.
			['Fix crash on empty list', 'fix', 6, undefined, undefined, ['c.ts']],
			['Fix typo in docs (#7)', 'fix', 7, 6, 1, ['a.txt']]
		]);
		// The fix after #4 touches #4's file; #7 shares no file with #6, so it is probably unrelated.
		expect(fixes.map((f) => f.after?.sharedFiles)).toEqual([['b.ts'], undefined, []]);
	});

	it('honours the start of the history window', async () => {
		const dir = join(root, 'repo');
		await historyRepo(dir);
		const fixes = await fixCommits(dir, 'HEAD', '2026-03-01T00:00:00Z');
		expect(fixes.map((f) => f.subject)).toEqual([
			'Fix crash on empty list',
			'Fix typo in docs (#7)'
		]);
	});
});

describe('inventoryRepo', () => {
	it('records remote, ownership, history and stack', async () => {
		const dir = join(root, 'github.com', 'msvens', 'app');
		await historyRepo(dir);
		await writeFile(join(dir, 'go.mod'), 'module x\n\ngo 1.22\n');
		sh(dir, ['remote', 'add', 'origin', 'git@github.com:msvens/app.git']);
		const inv = await inventoryRepo({
			root,
			dir,
			since: '2026-01-15T00:00:00Z',
			login: 'MSVENS',
			configured: new Set(['msvens/app'])
		});
		expect(inv).toMatchObject({
			path: 'github.com/msvens/app',
			name: 'msvens/app',
			owner: 'msvens',
			owned: true,
			configured: true,
			defaultBranch: 'main',
			lastCommit: '2026-03-09T10:00:00Z',
			stacks: ['go'],
			versions: { go: '1.22' },
			workspace: false
		});
		// Since 2026-01-15, all of HEAD's history: feature, 2 merges, tweak, fix, squash fix, chore.
		expect(inv.commits).toBe(7);
		expect(inv.yourCommits).toBe(6);
		expect(inv.error).toBeUndefined();
	});

	it('marks repos owned by others and repos without a GitHub remote', async () => {
		const dir = join(root, 'other');
		await historyRepo(dir);
		sh(dir, ['remote', 'add', 'origin', 'https://github.com/someone/lib.git']);
		const inv = await inventoryRepo({
			root,
			dir,
			since: '2026-01-15T00:00:00Z',
			login: 'msvens',
			configured: new Set()
		});
		expect(inv).toMatchObject({ name: 'someone/lib', owned: false, configured: false });

		const bare = join(root, 'local-only');
		await historyRepo(bare);
		const local = await inventoryRepo({
			root,
			dir: bare,
			since: '2026-01-15T00:00:00Z',
			login: 'msvens',
			configured: new Set()
		});
		expect(local.name).toBeUndefined();
		expect(local.owned).toBe(false);
		expect(local.defaultBranch).toBe('main');
	});
});

describe('gatherBootstrap', () => {
	const activity = (author: string, body: string): ReviewActivity => ({
		kind: 'review-comment',
		pr: 4,
		author,
		body,
		createdAt: '2026-02-01T00:00:00Z',
		url: 'https://github.com/msvens/app/pull/4#c1',
		path: 'b.ts',
		line: 1
	});

	it('writes the inventory and the history of owned repos to a run directory', async () => {
		const projects = join(root, 'projects');
		const mine = join(projects, 'github.com', 'msvens', 'app');
		const theirs = join(projects, 'github.com', 'someone', 'lib');
		await historyRepo(mine);
		sh(mine, ['remote', 'add', 'origin', 'git@github.com:msvens/app.git']);
		await historyRepo(theirs);
		sh(theirs, ['remote', 'add', 'origin', 'git@github.com:someone/lib.git']);

		const paths = instancePaths(join(root, 'inst'));
		await mkdir(paths.config.root, { recursive: true });
		await writeFile(paths.config.configYaml, `projects_root: ${projects}\n`);

		const asked: string[] = [];
		const github: GitHubHistory = {
			viewer: async () => 'msvens',
			reviewActivity: async (repo, since) => {
				asked.push(`${repo.owner}/${repo.repo} ${since}`);
				return [
					activity('msvens', 'Use the helper here'),
					activity('copilot', 'nit'),
					// mreviewer's own post (default post_prefix): never learned from.
					activity('msvens', '🤖 **mreviewer**: automated review, generated with Claude.\n\nx'),
					// Another bot posting as you: kept, flagged.
					activity('msvens', '## Review by some-agent\n\nLooks fine')
				];
			}
		};
		const r = await gatherBootstrap({
			paths,
			github,
			now: new Date('2026-04-01T12:00:00.123Z'),
			months: 3
		});

		expect(r.since).toBe('2026-01-01T12:00:00Z');
		expect(asked).toEqual(['msvens/app 2026-01-01T12:00:00Z']);
		expect(r.dir).toBe(join(paths.state.run, r.runId, 'bootstrap'));
		expect(r.repos.map((x) => [x.name, x.owned])).toEqual([
			['msvens/app', true],
			['someone/lib', false]
		]);
		expect(r.history).toEqual([
			{
				name: 'msvens/app',
				fixCommits: 3,
				fixesAfterPr: 1,
				yourFeedback: 2,
				automated: 1,
				files: {
					fixCommits: join('history', 'msvens-app', 'fix-commits.json'),
					reviewFeedback: join('history', 'msvens-app', 'review-feedback.json')
				},
				errors: []
			}
		]);

		const inventory = JSON.parse(await readFile(r.inventoryPath, 'utf8'));
		expect(inventory.login).toBe('msvens');
		expect(inventory.repos).toHaveLength(2);
		const feedback = JSON.parse(
			await readFile(join(r.dir, 'history', 'msvens-app', 'review-feedback.json'), 'utf8')
		);
		expect(feedback.map((f: ReviewActivity) => [f.body.split('\n')[0], f.automated])).toEqual([
			['Use the helper here', undefined],
			['## Review by some-agent', true]
		]);
		// The run lock is released.
		expect(await readFile(paths.state.runLock, 'utf8').catch(() => 'gone')).toBe('gone');
	});

	it('records a failing GitHub call per repo and carries on', async () => {
		const projects = join(root, 'projects');
		const mine = join(projects, 'app');
		await historyRepo(mine);
		sh(mine, ['remote', 'add', 'origin', 'git@github.com:msvens/app.git']);
		const paths = instancePaths(join(root, 'inst'));
		await mkdir(paths.config.root, { recursive: true });
		await writeFile(paths.config.configYaml, `projects_root: ${projects}\n`);

		const r = await gatherBootstrap({
			paths,
			now: new Date('2026-04-01T00:00:00Z'),
			github: {
				viewer: async () => 'msvens',
				reviewActivity: async () => {
					throw new Error('HTTP 403: Resource not accessible\nmore');
				}
			}
		});
		expect(r.history[0]?.errors).toEqual(['review feedback: HTTP 403: Resource not accessible']);
		expect(r.history[0]?.fixCommits).toBe(3);
	});

	it('computes the window start in UTC without milliseconds', () => {
		expect(windowStart(new Date('2026-12-03T08:30:00.500Z'), 12)).toBe('2025-12-03T08:30:00Z');
	});
});
