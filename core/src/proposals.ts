import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { isMap, isSeq, parse, parseDocument, type YAMLMap } from 'yaml';
import { z } from 'zod';
import { parseConfig, type ProposedRepo, proposedRepoSchema } from './config.ts';
import { carryDecisions } from './conventions-md.ts';
import type { InstancePaths } from './home.ts';

const execFileAsync = promisify(execFile);

/**
 * A proposal is a directory in state/proposals/<id>/ that the agent writes and you approve:
 *
 * - `config/…`: files mirroring config/ (conventions/<name>.md, feedback-rules.md, repos.yaml);
 * - `notes.md`: the agent's reasoning (classification, conflicts), never applied;
 * - `proposal.json`: the manifest core writes after the run, with each file's state.
 *
 * Files replace their config/ counterpart whole, except repos.yaml, whose entries are merged into
 * config.yaml's repos (comments and other keys kept). Nothing reaches config/ without approve.
 */

/** config/ paths a proposal may write, relative to config/. */
const ALLOWED = [/^conventions\/[\w.-]+\.md$/, /^feedback-rules\.md$/, /^repos\.yaml$/];
export const REPOS_FILE = 'repos.yaml';

export type FileStatus = 'pending' | 'approved';

export interface ProposalFile {
	/** Relative to config/. */
	path: string;
	action: 'replace' | 'merge';
	status: FileStatus;
}

export interface Proposal {
	id: string;
	kind: string;
	/** e.g. the stack a bootstrap run covered. */
	subject: string;
	createdAt: string;
	runId: string;
	status: 'pending' | 'approved' | 'partly-approved' | 'rejected';
	files: ProposalFile[];
	/** Files the agent wrote that a proposal may not contain, and invalid files, with why. */
	ignored: { path: string; reason: string }[];
	decidedAt?: string;
}

export class ProposalError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ProposalError';
	}
}

const json = (v: unknown) => `${JSON.stringify(v, null, '\t')}\n`;

/** Write via a temp file and rename, so a reader never sees half a file. */
async function writeAtomic(path: string, content: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	const tmp = `${path}.tmp-${process.pid}`;
	await writeFile(tmp, content);
	await rename(tmp, path);
}

async function walk(dir: string): Promise<string[]> {
	if (!existsSync(dir)) return [];
	const out: string[] = [];
	for (const e of await readdir(dir, { withFileTypes: true })) {
		const p = join(dir, e.name);
		if (e.isDirectory()) out.push(...(await walk(p)));
		else out.push(p);
	}
	return out;
}

/** Parse and validate a proposed repos.yaml: a list of entries with only the allowed keys. */
export function parseProposedRepos(text: string): ProposedRepo[] {
	const raw: unknown = parse(text);
	const result = z.array(proposedRepoSchema).safeParse(raw);
	if (!result.success) {
		const issues = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
		throw new ProposalError(`repos.yaml is invalid: ${issues.join('; ')}`);
	}
	return result.data;
}

/**
 * Check what the agent wrote in a proposal directory and write its manifest. Files outside the
 * allowed config/ paths, and an invalid repos.yaml, are listed as ignored and never applied.
 * Returns undefined when the agent proposed nothing.
 */
export async function collectProposal(input: {
	dir: string;
	kind: string;
	subject: string;
	runId: string;
	now?: Date;
}): Promise<Proposal | undefined> {
	const configDir = join(input.dir, 'config');
	const files: ProposalFile[] = [];
	const ignored: Proposal['ignored'] = [];
	for (const abs of (await walk(configDir)).sort()) {
		const path = relative(configDir, abs);
		if (!ALLOWED.some((re) => re.test(path))) {
			ignored.push({ path, reason: 'not a file a proposal may change' });
			continue;
		}
		if (path === REPOS_FILE) {
			try {
				parseProposedRepos(await readFile(abs, 'utf8'));
			} catch (err) {
				ignored.push({ path, reason: (err as Error).message });
				continue;
			}
		}
		files.push({ path, action: path === REPOS_FILE ? 'merge' : 'replace', status: 'pending' });
	}
	if (files.length === 0 && ignored.length === 0) return undefined;
	const proposal: Proposal = {
		id: relative(dirname(input.dir), input.dir),
		kind: input.kind,
		subject: input.subject,
		createdAt: (input.now ?? new Date()).toISOString(),
		runId: input.runId,
		status: files.length > 0 ? 'pending' : 'rejected',
		files,
		ignored
	};
	await writeFile(join(input.dir, 'proposal.json'), json(proposal));
	return proposal;
}

/** All proposals with a manifest, newest first. */
export async function listProposals(paths: InstancePaths): Promise<Proposal[]> {
	if (!existsSync(paths.state.proposals)) return [];
	const out: Proposal[] = [];
	for (const id of await readdir(paths.state.proposals)) {
		const manifest = join(paths.state.proposals, id, 'proposal.json');
		if (existsSync(manifest)) out.push(JSON.parse(await readFile(manifest, 'utf8')) as Proposal);
	}
	return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** A proposal by id or unique id prefix. */
export async function loadProposal(paths: InstancePaths, idOrPrefix: string): Promise<Proposal> {
	const all = await listProposals(paths);
	const exact = all.find((p) => p.id === idOrPrefix);
	if (exact) return exact;
	const matches = all.filter((p) => p.id.startsWith(idOrPrefix));
	if (matches.length === 1 && matches[0]) return matches[0];
	if (matches.length > 1)
		throw new ProposalError(
			`"${idOrPrefix}" matches ${matches.length} proposals: ${matches.map((p) => p.id).join(', ')}`
		);
	throw new ProposalError(`No proposal "${idOrPrefix}" in ${paths.state.proposals}`);
}

export const proposalDir = (paths: InstancePaths, id: string) => join(paths.state.proposals, id);

/** Merge proposed repo entries into config.yaml text, keeping comments and unrelated keys. */
export function mergeRepos(configText: string, proposed: ProposedRepo[]): string {
	const doc = parseDocument(configText);
	let repos = doc.get('repos');
	// Create the list only when the key is missing; never overwrite something else you wrote.
	if (repos === undefined || repos === null) {
		doc.set('repos', doc.createNode([]));
		repos = doc.get('repos');
	}
	if (!isSeq(repos)) throw new ProposalError('config.yaml: repos is not a list; fix it first');
	for (const entry of proposed) {
		const existing = repos.items.find(
			(item): item is YAMLMap =>
				isMap(item) && String(item.get('name')).toLowerCase() === entry.name.toLowerCase()
		);
		if (existing) {
			// Only the keys a proposal owns; run_checks, auto_post and the rest stay as you set them.
			for (const key of ['path', 'stack', 'role', 'authority'] as const)
				existing.set(key, entry[key]);
		} else {
			repos.add(doc.createNode(entry));
		}
	}
	return doc.toString();
}

/** What approving a file would do: the target in config/, and the new content. */
async function plannedContent(
	paths: InstancePaths,
	p: Proposal,
	file: ProposalFile
): Promise<{ target: string; current: string | undefined; next: string }> {
	const source = join(proposalDir(paths, p.id), 'config', file.path);
	const proposed = await readFile(source, 'utf8');
	if (file.action === 'merge') {
		const target = paths.config.configYaml;
		const current = await readFile(target, 'utf8');
		return { target, current, next: mergeRepos(current, parseProposedRepos(proposed)) };
	}
	const target = join(paths.config.root, file.path);
	const current = existsSync(target) ? await readFile(target, 'utf8') : undefined;
	// The user's decided conflicts survive any proposal, also one made before they decided.
	const next = file.path.startsWith('conventions/') ? carryDecisions(current, proposed) : proposed;
	return { target, current, next };
}

/** Unified diff of two texts (via diff -u), labelled with config/-relative names. */
async function unifiedDiff(label: string, current: string | undefined, next: string) {
	const tmpDir = await mkdtemp(join(tmpdir(), 'mreviewer-diff-'));
	const a = join(tmpDir, 'current');
	const b = join(tmpDir, 'proposed');
	await writeFile(a, current ?? '');
	await writeFile(b, next);
	const args = ['-u', '--label', current === undefined ? '/dev/null' : `config/${label}`];
	args.push('--label', `config/${label}`, a, b);
	try {
		await execFileAsync('diff', args);
		return '';
	} catch (err) {
		// diff exits 1 when the files differ.
		const e = err as { code?: number; stdout?: string };
		if (e.code === 1 && e.stdout !== undefined) return e.stdout;
		throw err;
	} finally {
		await rm(tmpDir, { recursive: true, force: true });
	}
}

export interface FileDiff extends ProposalFile {
	target: string;
	/** Empty when approving would change nothing. */
	diff: string;
}

/** Notes and per-file diffs against config/, for review before approving. */
export async function showProposal(
	paths: InstancePaths,
	idOrPrefix: string
): Promise<{ proposal: Proposal; notes: string; diffs: FileDiff[] }> {
	const proposal = await loadProposal(paths, idOrPrefix);
	const dir = proposalDir(paths, proposal.id);
	const notes = await readFile(join(dir, 'notes.md'), 'utf8').catch(() => '');
	const diffs: FileDiff[] = [];
	for (const file of proposal.files) {
		const { target, current, next } = await plannedContent(paths, proposal, file);
		const label = file.action === 'merge' ? 'config.yaml' : file.path;
		const diff = await unifiedDiff(label, current, next);
		diffs.push({ ...file, target, diff });
	}
	return { proposal, notes, diffs };
}

function overallStatus(files: ProposalFile[]): Proposal['status'] {
	const approved = files.filter((f) => f.status === 'approved').length;
	if (approved === 0) return 'pending';
	return approved === files.length ? 'approved' : 'partly-approved';
}

/**
 * Apply a proposal's files to config/: all pending files, or only those named (config/-relative,
 * e.g. conventions/go.md). config.yaml is validated after a merge and never written invalid.
 */
export async function approveProposal(
	paths: InstancePaths,
	idOrPrefix: string,
	only: string[] = [],
	now: Date = new Date()
): Promise<{ proposal: Proposal; applied: string[] }> {
	const proposal = await loadProposal(paths, idOrPrefix);
	if (proposal.status === 'rejected') throw new ProposalError(`${proposal.id} was rejected`);
	const unknown = only.filter((f) => !proposal.files.some((pf) => pf.path === f));
	if (unknown.length > 0)
		throw new ProposalError(
			`Not in ${proposal.id}: ${unknown.join(', ')} (files: ${proposal.files.map((f) => f.path).join(', ')})`
		);
	const chosen = proposal.files.filter(
		(f) => f.status === 'pending' && (only.length === 0 || only.includes(f.path))
	);
	if (chosen.length === 0) throw new ProposalError(`Nothing pending to approve in ${proposal.id}`);

	// Plan everything first, so an invalid merge applies nothing at all.
	const plans = [];
	for (const file of chosen) {
		const plan = await plannedContent(paths, proposal, file);
		if (file.action === 'merge') {
			try {
				parseConfig(plan.next, 'config.yaml after merging repos.yaml');
			} catch (err) {
				throw new ProposalError((err as Error).message);
			}
		}
		plans.push({ file, ...plan });
	}
	for (const plan of plans) {
		await writeAtomic(plan.target, plan.next);
		plan.file.status = 'approved';
	}
	proposal.status = overallStatus(proposal.files);
	proposal.decidedAt = now.toISOString();
	await writeFile(join(proposalDir(paths, proposal.id), 'proposal.json'), json(proposal));
	return { proposal, applied: plans.map((p) => p.target) };
}

/** Mark a proposal rejected. Files already approved stay in config/. */
export async function rejectProposal(
	paths: InstancePaths,
	idOrPrefix: string,
	now: Date = new Date()
): Promise<Proposal> {
	const proposal = await loadProposal(paths, idOrPrefix);
	if (proposal.status === 'approved') throw new ProposalError(`${proposal.id} is already approved`);
	proposal.status = 'rejected';
	proposal.decidedAt = now.toISOString();
	await writeFile(join(proposalDir(paths, proposal.id), 'proposal.json'), json(proposal));
	return proposal;
}
