import { existsSync } from 'node:fs';
import { readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
	applyDecision,
	type Conflict,
	ConflictError,
	type Decision,
	parseConflicts
} from './conventions-md.ts';
import type { InstancePaths } from './home.ts';
import { listProposals } from './proposals.ts';

/**
 * Open conflicts across the instance, and resolving one in config/conventions/. Resolving is the
 * user's own edit (from the UI), like pausing a repo: never something the agent does.
 */

const isConventionsName = (name: string) =>
	/^[\w.-]+\.md$/.test(name) && !name.includes('..') && name.toLowerCase() !== 'readme.md';

/** Open conflicts in the approved conventions, and in pending proposals (decide after approving). */
export async function listConflicts(paths: InstancePaths): Promise<{
	approved: Conflict[];
	pending: (Conflict & { proposal: string })[];
}> {
	const approved: Conflict[] = [];
	if (existsSync(paths.config.conventions))
		for (const name of (await readdir(paths.config.conventions)).sort())
			if (isConventionsName(name))
				approved.push(
					...parseConflicts(
						await readFile(join(paths.config.conventions, name), 'utf8'),
						`conventions/${name}`
					)
				);
	const pending: (Conflict & { proposal: string })[] = [];
	for (const p of await listProposals(paths)) {
		if (p.status !== 'pending' && p.status !== 'partly-approved') continue;
		for (const f of p.files) {
			if (!f.path.startsWith('conventions/') || f.status === 'approved') continue;
			const source = join(paths.state.proposals, p.id, 'config', f.path);
			const text = await readFile(source, 'utf8').catch(() => '');
			pending.push(...parseConflicts(text, f.path).map((c) => ({ ...c, proposal: p.id })));
		}
	}
	return { approved, pending };
}

/** Resolve an open conflict in an approved conventions file (see applyDecision). Atomic. */
export async function resolveConflict(
	paths: InstancePaths,
	file: string,
	raw: string,
	decision: Decision,
	now: Date = new Date()
): Promise<void> {
	const name = file.startsWith('conventions/') ? file.slice('conventions/'.length) : '';
	if (!isConventionsName(name)) throw new ConflictError(`Not a conventions file: ${file}`);
	const path = join(paths.config.conventions, name);
	if (!existsSync(path)) throw new ConflictError(`No ${file}`);
	const next = applyDecision(await readFile(path, 'utf8'), file, raw, decision, now);
	const tmp = `${path}.tmp-${process.pid}`;
	await writeFile(tmp, next);
	await rename(tmp, path);
}
