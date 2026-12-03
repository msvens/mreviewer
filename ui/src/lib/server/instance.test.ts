import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instancePaths, type InstancePaths } from '@mreviewer/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isDraftName, listDrafts, readDraft, recentRuns, saveDraft } from './instance';

const HEAD = 'a'.repeat(40);
const DRAFT = `# Review: o/app#3 — Add x\n\nHead: ${HEAD} · Base: main\n\nNo blocking issues found.\n\n## Findings\n\nNo findings\n`;

let root: string;
let paths: InstancePaths;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'mreviewer-ui-'));
	paths = instancePaths(join(root, 'inst'));
	await mkdir(paths.state.drafts, { recursive: true });
	await writeFile(join(paths.state.drafts, 'app-3-aaaaaaa.md'), DRAFT);
	await writeFile(join(paths.state.drafts, 'app-3-aaaaaaa.notes.md'), 'notes');
	await writeFile(join(paths.state.drafts, 'broken-1-bbbbbbb.md'), 'not a review');
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('drafts', () => {
	it('accepts plain draft file names only', () => {
		expect(isDraftName('app-3-aaaaaaa.md')).toBe(true);
		for (const bad of ['../config/x.md', 'a/b.md', 'x.notes.md', 'x.txt'])
			expect(isDraftName(bad)).toBe(false);
	});

	it('lists drafts with their ref, findings and posted state; notes are not drafts', async () => {
		await writeFile(
			join(paths.state.drafts, 'app-3-aaaaaaa.posted.json'),
			JSON.stringify({ url: 'https://github.com/o/app/pull/3#r1' })
		);
		const drafts = await listDrafts(paths);
		expect(drafts.map((d) => d.name).sort()).toEqual(['app-3-aaaaaaa.md', 'broken-1-bbbbbbb.md']);
		const app = drafts.find((d) => d.name === 'app-3-aaaaaaa.md');
		expect(app).toMatchObject({ ref: 'o/app#3', title: 'Add x', findings: 0 });
		expect(app?.posted?.url).toContain('#r1');
		expect(drafts.find((d) => d.name.startsWith('broken'))?.error).toBeTruthy();
	});

	it('reads a draft with its notes, and refuses names that escape state/drafts', async () => {
		expect((await readDraft('app-3-aaaaaaa.md', paths))?.notes).toBe('notes');
		expect(await readDraft('nope-1-ccccccc.md', paths)).toBeUndefined();
		await expect(readDraft('../../config/config.yaml', paths)).rejects.toThrow(/Not a draft name/);
	});

	it('saves an edit that still parses, and refuses posted drafts and broken edits', async () => {
		const edited = DRAFT.replace('No findings', '### [nit] Name\nWhere: a.ts:1\nProblem: p');
		await saveDraft('app-3-aaaaaaa.md', edited, paths);
		expect(await readFile(join(paths.state.drafts, 'app-3-aaaaaaa.md'), 'utf8')).toContain(
			'[nit] Name'
		);
		await expect(saveDraft('app-3-aaaaaaa.md', 'garbage', paths)).rejects.toThrow();
		await writeFile(join(paths.state.drafts, 'app-3-aaaaaaa.posted.json'), '{}');
		await expect(saveDraft('app-3-aaaaaaa.md', edited, paths)).rejects.toThrow(/already posted/);
	});
});

describe('recentRuns', () => {
	it('lists review and bootstrap runs, newest first', async () => {
		const runs = join(paths.state.logs, 'runs');
		await mkdir(runs, { recursive: true });
		await writeFile(
			join(runs, '2026-12-03T10-00-00-000Z-aaaa.json'),
			JSON.stringify({
				ref: 'o/app#3',
				exitCode: 0,
				draftExists: true,
				post: { status: 'awaiting-approval' },
				numTurns: 30
			})
		);
		await writeFile(
			join(runs, '2026-12-03T11-00-00-000Z-bbbb.json'),
			JSON.stringify({ kind: 'bootstrap', stack: 'go', exitCode: 1, isError: true })
		);
		expect(await recentRuns(10, paths)).toEqual([
			{
				runId: '2026-12-03T11-00-00-000Z-bbbb',
				kind: 'bootstrap',
				label: 'bootstrap go',
				at: '2026-12-03T11:00:00.000Z',
				ok: false,
				detail: 'no proposal'
			},
			{
				runId: '2026-12-03T10-00-00-000Z-aaaa',
				kind: 'review',
				label: 'o/app#3',
				at: '2026-12-03T10:00:00.000Z',
				ok: true,
				detail: 'awaiting-approval',
				numTurns: 30
			}
		]);
	});
});
