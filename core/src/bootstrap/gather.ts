import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readToken } from '../agent/token.ts';
import { type Config, loadConfig, projectsRoot } from '../config.ts';
import { ghGitHub, type GitHubHistory, looksAutomated, type ReviewActivity } from '../github.ts';
import { type InstancePaths, instancePaths, resolveHome } from '../home.ts';
import { acquireRunLock } from '../lock.ts';
import { newRunId } from '../run-id.ts';
import { type FixCommit, fixCommits } from './history.ts';
import { findGitRepos, historyRef, inventoryRepo, type RepoInventory } from './inventory.ts';

export interface GatherOptions {
	paths?: InstancePaths;
	/** History window in months (default 12). */
	months?: number;
	/** Gather history only for owned repos of this stack (the inventory always covers all). */
	stack?: string;
	/** Test seams. */
	github?: GitHubHistory;
	token?: string;
	home?: string;
	now?: Date;
}

/** Per owned repo: what history was gathered, or why it failed. */
export interface RepoHistorySummary {
	name: string;
	fixCommits: number;
	/** Fixes that followed a merged PR within the window and touch its files: eval candidates. */
	fixesAfterPr: number;
	/** Your review comments, review bodies and PR comments, mreviewer's own posts excluded. */
	yourFeedback: number;
	/** Of those, flagged as probably written by a bot posting as you. */
	automated: number;
	/** Files, relative to the bootstrap directory. */
	files: { fixCommits?: string; reviewFeedback?: string };
	errors: string[];
}

export interface GatherResult {
	runId: string;
	/** state/run/<id>/bootstrap/: everything the bootstrap agent will read. */
	dir: string;
	inventoryPath: string;
	login: string;
	since: string;
	root: string;
	repos: RepoInventory[];
	history: RepoHistorySummary[];
}

const json = (v: unknown) => `${JSON.stringify(v, null, '\t')}\n`;

/** ISO date `months` before `now`, without milliseconds (GitHub's date format). */
export function windowStart(now: Date, months: number): string {
	const d = new Date(now);
	d.setUTCMonth(d.getUTCMonth() - months);
	return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Gather what bootstrap needs, all in core: an inventory of the git checkouts under projects_root,
 * and for each repo you own on GitHub, its fix commits (local git) and your review feedback on its
 * PRs (GitHub, with the reviewer token). Writes state/run/<id>/bootstrap/; changes nothing else.
 *
 * Holds the run lock, so it never overlaps a review. Per-repo failures are recorded and skipped.
 */
export async function gatherBootstrap(opts: GatherOptions = {}): Promise<GatherResult> {
	const paths = opts.paths ?? instancePaths(resolveHome());
	const config = await loadConfig(paths);
	await mkdir(paths.state.root, { recursive: true });
	const release = await acquireRunLock(paths.state.runLock, 'bootstrap');
	try {
		const github = opts.github ?? ghGitHub(opts.token ?? (await readToken()));
		return await gather({ ...opts, paths, config, github });
	} finally {
		await release();
	}
}

/** gatherBootstrap's work, without the lock: the caller holds it. */
export async function gather(
	opts: GatherOptions & { paths: InstancePaths; config: Config; github: GitHubHistory }
): Promise<GatherResult> {
	const { paths, config, github } = opts;
	const root = projectsRoot(config, opts.home ?? homedir());
	const since = windowStart(opts.now ?? new Date(), opts.months ?? 12);
	const login = await github.viewer();
	const configured = new Set(config.repos.map((r) => r.name.toLowerCase()));
	const prefix = config.review.post_prefix.trim();

	const runId = newRunId(opts.now);
	const dir = join(paths.state.run, runId, 'bootstrap');
	await mkdir(dir, { recursive: true });

	const repos: RepoInventory[] = [];
	for (const repoDir of await findGitRepos(root)) {
		repos.push(await inventoryRepo({ root, dir: repoDir, since, login, configured }));
	}
	const inventoryPath = join(dir, 'inventory.json');
	await writeFile(inventoryPath, json({ root, login, since, repos }));

	const history: RepoHistorySummary[] = [];
	for (const repo of repos) {
		if (!repo.owned || !repo.name || !repo.owner) continue;
		if (opts.stack && !repo.stacks.includes(opts.stack)) continue;
		const name = repo.name;
		const slug = name.replace('/', '-');
		const summary: RepoHistorySummary = {
			name,
			fixCommits: 0,
			fixesAfterPr: 0,
			yourFeedback: 0,
			automated: 0,
			files: {},
			errors: []
		};
		await mkdir(join(dir, 'history', slug), { recursive: true });

		try {
			const { ref } = await historyRef(join(root, repo.path));
			const fixes: FixCommit[] = await fixCommits(join(root, repo.path), ref, since);
			summary.fixCommits = fixes.length;
			summary.fixesAfterPr = fixes.filter((f) => f.after?.sharedFiles.length).length;
			summary.files.fixCommits = join('history', slug, 'fix-commits.json');
			await writeFile(join(dir, summary.files.fixCommits), json(fixes));
		} catch (err) {
			summary.errors.push(`fix commits: ${(err as Error).message.split('\n')[0]}`);
		}

		try {
			const all = await github.reviewActivity(
				{ owner: repo.owner, repo: name.split('/')[1] ?? '' },
				since
			);
			// mreviewer posts as you: drop its own reviews (certain, by prefix) so it never learns
			// from itself; flag other likely bot posts for the agent to weigh.
			const yours: ReviewActivity[] = all
				.filter((a) => a.author.toLowerCase() === login.toLowerCase())
				.filter((a) => !a.body.trimStart().startsWith(prefix))
				.map((a) => (looksAutomated(a.body) ? { ...a, automated: true } : a));
			summary.yourFeedback = yours.length;
			summary.automated = yours.filter((a) => a.automated).length;
			summary.files.reviewFeedback = join('history', slug, 'review-feedback.json');
			await writeFile(join(dir, summary.files.reviewFeedback), json(yours));
		} catch (err) {
			summary.errors.push(`review feedback: ${(err as Error).message.split('\n')[0]}`);
		}
		history.push(summary);
	}
	await writeFile(join(dir, 'history.json'), json(history));

	return { runId, dir, inventoryPath, login, since, root, repos, history };
}
