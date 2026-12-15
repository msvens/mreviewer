import { existsSync } from 'node:fs';
import { readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
	type InstancePaths,
	instancePaths,
	loadConfig,
	parseDraft,
	type PostRecord,
	readPollState,
	readQueue,
	readReviewed,
	resolveHome,
	schedulerStatus
} from '@mreviewer/core';

/**
 * Read access to the instance for the UI, all through files in $MREVIEWER_HOME like the CLI.
 * Writes go through core (post, approve) except saving an edited draft.
 */

/** The instance this UI serves. A function so tests can point MREVIEWER_HOME elsewhere. */
export const instance = (): InstancePaths => instancePaths(resolveHome());

export interface DraftSummary {
	/** File name in state/drafts/. */
	name: string;
	ref?: string;
	title?: string;
	headSha?: string;
	findings: number;
	modifiedAt: string;
	posted?: PostRecord;
	/** The draft does not parse as a review (written by an older skill, or cut short). */
	error?: string;
}

/** Draft names are plain file names in state/drafts/: never a path. */
export function isDraftName(name: string): boolean {
	return /^[\w.-]+\.md$/.test(name) && !name.endsWith('.notes.md') && !name.includes('..');
}

const draftPath = (paths: InstancePaths, name: string) => {
	if (!isDraftName(name)) throw new Error(`Not a draft name: ${name}`);
	return join(paths.state.drafts, name);
};

async function postRecord(path: string): Promise<PostRecord | undefined> {
	const record = path.replace(/\.md$/, '.posted.json');
	return existsSync(record)
		? (JSON.parse(await readFile(record, 'utf8')) as PostRecord)
		: undefined;
}

export async function listDrafts(paths = instance()): Promise<DraftSummary[]> {
	if (!existsSync(paths.state.drafts)) return [];
	const out: DraftSummary[] = [];
	for (const name of await readdir(paths.state.drafts)) {
		if (!isDraftName(name)) continue;
		const path = join(paths.state.drafts, name);
		const summary: DraftSummary = {
			name,
			findings: 0,
			modifiedAt: (await stat(path)).mtime.toISOString()
		};
		const posted = await postRecord(path);
		if (posted) summary.posted = posted;
		try {
			const d = parseDraft(await readFile(path, 'utf8'), name);
			summary.ref = `${d.ref.owner}/${d.ref.repo}#${d.ref.number}`;
			summary.title = d.title;
			summary.headSha = d.headSha;
			summary.findings = d.findings.length;
		} catch (err) {
			summary.error = (err as Error).message;
		}
		out.push(summary);
	}
	return out.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

export async function readDraft(name: string, paths = instance()) {
	const path = draftPath(paths, name);
	if (!existsSync(path)) return undefined;
	const text = await readFile(path, 'utf8');
	const notesPath = path.replace(/\.md$/, '.notes.md');
	const notes = existsSync(notesPath) ? await readFile(notesPath, 'utf8') : undefined;
	return { name, path, text, notes, posted: await postRecord(path) };
}

/** Save an edited draft. Refused once it was posted: the record must match what GitHub has. */
export async function saveDraft(name: string, text: string, paths = instance()): Promise<void> {
	const path = draftPath(paths, name);
	if (!existsSync(path)) throw new Error(`No draft ${name}`);
	if (await postRecord(path))
		throw new Error(`${name} was already posted; it can no longer change.`);
	parseDraft(text, name); // Must still parse, or posting would fail later.
	const tmp = `${path}.tmp-${process.pid}`;
	await writeFile(tmp, text.endsWith('\n') ? text : `${text}\n`);
	await rename(tmp, path);
}

export interface ConventionsFile {
	/** Relative to config/, e.g. conventions/go.md or feedback-rules.md. */
	path: string;
	text: string;
}

/** The approved rules reviews get: general and per-stack conventions, then feedback rules. */
export async function listConventions(paths = instance()): Promise<ConventionsFile[]> {
	const out: ConventionsFile[] = [];
	if (existsSync(paths.config.conventions)) {
		const names = (await readdir(paths.config.conventions))
			.filter((n) => n.endsWith('.md') && n.toLowerCase() !== 'readme.md')
			.sort((a, b) => (a === 'general.md' ? -1 : b === 'general.md' ? 1 : a.localeCompare(b)));
		for (const n of names)
			out.push({
				path: `conventions/${n}`,
				text: await readFile(join(paths.config.conventions, n), 'utf8')
			});
	}
	if (existsSync(paths.config.feedbackRules))
		out.push({
			path: 'feedback-rules.md',
			text: await readFile(paths.config.feedbackRules, 'utf8')
		});
	return out;
}

export interface RunRecord {
	runId: string;
	kind: 'review' | 'bootstrap';
	label: string;
	at: string;
	ok: boolean;
	detail: string;
	numTurns?: number;
	durationMs?: number;
}

/** The newest run records in state/logs/runs/ (reviews and bootstrap runs). */
export async function recentRuns(limit = 20, paths = instance()): Promise<RunRecord[]> {
	const dir = join(paths.state.logs, 'runs');
	if (!existsSync(dir)) return [];
	const names = (await readdir(dir))
		.filter((n) => n.endsWith('.json'))
		.sort()
		.reverse();
	const out: RunRecord[] = [];
	for (const name of names.slice(0, limit)) {
		const r = JSON.parse(await readFile(join(dir, name), 'utf8')) as Record<string, unknown>;
		const runId = basename(name, '.json');
		const ok = r.exitCode === 0 && r.isError !== true;
		const bootstrap = r.kind === 'bootstrap';
		const post = r.post as { status?: string } | undefined;
		out.push({
			runId,
			kind: bootstrap ? 'bootstrap' : 'review',
			label: bootstrap ? `bootstrap ${String(r.stack)}` : String(r.ref),
			// Run ids start with the ISO start time, with : and . replaced.
			at: runId
				.slice(0, 24)
				.replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, '$1:$2:$3.$4Z'),
			ok,
			detail: bootstrap
				? r.proposal
					? `proposal ${String(r.proposal)}`
					: 'no proposal'
				: (post?.status ?? (r.draftExists ? 'draft' : 'no draft')),
			...(typeof r.numTurns === 'number' && { numTurns: r.numTurns }),
			...(typeof r.durationMs === 'number' && { durationMs: r.durationMs })
		});
	}
	return out;
}

/** Everything the overview page shows. */
export async function overview(paths = instance()) {
	const config = await loadConfig(paths);
	return {
		repos: config.repos.map((r) => ({
			name: r.name,
			stack: r.stack,
			role: r.role,
			paused: r.paused,
			runChecks: r.run_checks,
			autoPost: r.auto_post ?? config.review.auto_post
		})),
		scheduler: config.scheduler,
		queue: await readQueue(paths),
		poll: await readPollState(paths),
		reviewed: await readReviewed(paths),
		status: await schedulerStatus({ paths }).catch(() => undefined),
		runs: await recentRuns(10, paths)
	};
}
