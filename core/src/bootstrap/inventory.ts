import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { git } from '../git.ts';

/** Facts about one local checkout. Gathered by core; the agent classifies and distills from it. */
export interface RepoInventory {
	/** Path relative to projects_root. */
	path: string;
	/** GitHub owner/repo of origin; absent when origin is not on GitHub. */
	name?: string;
	owner?: string;
	remote?: string;
	defaultBranch?: string;
	/** Committer date of the default branch's last commit (ISO). */
	lastCommit?: string;
	/** Commits on the default branch in the history window. */
	commits: number;
	/** Of those, yours: by the repo's user.email or your GitHub noreply address. */
	yourCommits: number;
	/** e.g. ['sveltekit', 'typescript'], ['go']. Empty when nothing is recognised. */
	stacks: string[];
	/** Declared versions of notable dependencies, from the root manifest. */
	versions: Record<string, string>;
	/** A pnpm/npm workspace: stacks and versions only cover the root manifest. */
	workspace: boolean;
	/** Owned by you on GitHub (owner matches the token's login). */
	owned: boolean;
	/** Already listed in config.yaml repos. */
	configured: boolean;
	/** Set when a fact could not be read; the other fields are best effort. */
	error?: string;
}

/** Directories never searched for repos. */
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'target']);
/** Deep enough for projects_root/github.com/owner/repo. */
export const MAX_SCAN_DEPTH = 4;

/**
 * Find git checkouts under root: directories with a .git entry (a worktree's .git is a file).
 * Does not descend into a repo, hidden directories or dependency folders.
 */
export async function findGitRepos(root: string, maxDepth = MAX_SCAN_DEPTH): Promise<string[]> {
	const found: string[] = [];
	const walk = async (dir: string, depth: number) => {
		if (existsSync(join(dir, '.git'))) {
			found.push(dir);
			return;
		}
		if (depth >= maxDepth) return;
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return; // unreadable: skip
		}
		for (const e of entries) {
			if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
			await walk(join(dir, e.name), depth + 1);
		}
	};
	await walk(root, 0);
	return found.sort();
}

/** owner/repo from a GitHub remote URL (https or ssh). */
export function parseGitHubRemote(url: string): { owner: string; repo: string } | undefined {
	const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
	return m?.[1] && m[2] ? { owner: m[1], repo: m[2] } : undefined;
}

/** Dependencies whose versions say which conventions apply (e.g. Svelte 4 stores vs 5 runes). */
const NOTABLE_DEPS = [
	'svelte',
	'@sveltejs/kit',
	'react',
	'next',
	'vue',
	'typescript',
	'vite',
	'vitest',
	'jest',
	'eslint',
	'prettier',
	'tailwindcss'
];

export interface StackInfo {
	stacks: string[];
	versions: Record<string, string>;
	workspace: boolean;
}

/** Recognise the stack from the root manifests. */
export async function detectStack(dir: string): Promise<StackInfo> {
	const stacks: string[] = [];
	const versions: Record<string, string> = {};
	const read = (f: string) => readFile(join(dir, f), 'utf8').catch(() => undefined);

	const pkgText = await read('package.json');
	if (pkgText) {
		let pkg: Record<string, Record<string, string> | undefined> = {};
		try {
			pkg = JSON.parse(pkgText) as typeof pkg;
		} catch {
			// unparsable package.json: still a node project
		}
		const deps = { ...pkg.dependencies, ...pkg.devDependencies };
		for (const d of NOTABLE_DEPS) if (deps[d]) versions[d] = deps[d];
		if (deps['@sveltejs/kit']) stacks.push('sveltekit');
		else if (deps.svelte) stacks.push('svelte');
		else if (deps.next) stacks.push('next');
		else if (deps.react) stacks.push('react');
		else if (deps.vue) stacks.push('vue');
		else stacks.push('node');
		if (deps.typescript) stacks.push('typescript');
	}

	const goMod = await read('go.mod');
	if (goMod) {
		stacks.push('go');
		const go = /^go\s+(\S+)/m.exec(goMod)?.[1];
		if (go) versions.go = go;
	}
	if ((await read('pyproject.toml')) || (await read('requirements.txt'))) stacks.push('python');
	if (await read('Cargo.toml')) stacks.push('rust');

	const workspace =
		existsSync(join(dir, 'pnpm-workspace.yaml')) || /"workspaces"\s*:/.test(pkgText ?? '');
	return { stacks, versions, workspace };
}

/** Whether a commit author email is yours. */
export function isYourEmail(email: string, yourEmail: string | undefined, login: string): boolean {
	const e = email.toLowerCase();
	if (yourEmail && e === yourEmail.toLowerCase()) return true;
	// GitHub noreply: login@users.noreply.github.com or id+login@users.noreply.github.com.
	const l = login.toLowerCase();
	return e === `${l}@users.noreply.github.com` || e.endsWith(`+${l}@users.noreply.github.com`);
}

/** The ref to read history from: origin's default branch if known, else HEAD. */
export async function historyRef(dir: string): Promise<{ ref: string; branch?: string }> {
	try {
		const ref = await git(dir, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
		return { ref, branch: ref.replace(/^origin\//, '') };
	} catch {
		const branch = await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => undefined);
		return { ref: 'HEAD', ...(branch && branch !== 'HEAD' && { branch }) };
	}
}

export interface InventoryInput {
	root: string;
	dir: string;
	/** Start of the history window (ISO). */
	since: string;
	/** Your GitHub login. */
	login: string;
	/** owner/repo names in config.yaml, lower case. */
	configured: Set<string>;
}

/** Facts about one checkout. Never throws: what can't be read is recorded in `error`. */
export async function inventoryRepo(input: InventoryInput): Promise<RepoInventory> {
	const { dir, since, login } = input;
	const inv: RepoInventory = {
		path: relative(input.root, dir) || '.',
		commits: 0,
		yourCommits: 0,
		stacks: [],
		versions: {},
		workspace: false,
		owned: false,
		configured: false
	};
	try {
		Object.assign(inv, await detectStack(dir));
		const remote = await git(dir, ['remote', 'get-url', 'origin']).catch(() => undefined);
		const gh = remote ? parseGitHubRemote(remote) : undefined;
		if (remote) inv.remote = remote;
		if (gh) {
			inv.name = `${gh.owner}/${gh.repo}`;
			inv.owner = gh.owner;
			inv.owned = gh.owner.toLowerCase() === login.toLowerCase();
			inv.configured = input.configured.has(inv.name.toLowerCase());
		}

		const { ref, branch } = await historyRef(dir);
		if (branch) inv.defaultBranch = branch;
		const last = await git(dir, ['log', '-1', '--format=%cI', ref]).catch(() => '');
		if (last) inv.lastCommit = last;
		const yourEmail = await git(dir, ['config', 'user.email']).catch(() => undefined);
		const emails = (
			await git(dir, ['log', ref, `--since=${since}`, '--format=%ae']).catch(() => '')
		)
			.split('\n')
			.filter(Boolean);
		inv.commits = emails.length;
		inv.yourCommits = emails.filter((e) => isYourEmail(e, yourEmail, login)).length;
	} catch (err) {
		inv.error = (err as Error).message.split('\n')[0] ?? 'failed';
	}
	return inv;
}
