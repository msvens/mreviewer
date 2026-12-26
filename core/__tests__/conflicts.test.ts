import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listConflicts, resolveConflict } from '../src/conflicts.ts';
import {
	applyDecision,
	carryDecisions,
	ConflictError,
	parseConflicts
} from '../src/conventions-md.ts';
import { instancePaths, type InstancePaths } from '../src/home.ts';

const FILE = `# SvelteKit conventions

## Data loading

- Load data in +page.server.ts.
  Evidence: o/a:src/routes/+page.server.ts (2026-10-01)
  Agree: 2/2 repos · Confidence: high

## Conflicts (decide)

- Lint suppressions: o/a bans them (CLAUDE.md); o/b has three,
  each scoped (src/x.svelte:86).
- Stores: o/a uses runes only; o/b still has writable stores.
`;
const NOW = new Date('2026-12-17T12:00:00Z');

describe('parseConflicts', () => {
	it('reads multi-line entries with their topic', () => {
		const c = parseConflicts(FILE, 'conventions/sveltekit.md');
		expect(c.map((x) => x.topic)).toEqual(['Lint suppressions', 'Stores']);
		expect(c[0]?.raw).toBe(
			'- Lint suppressions: o/a bans them (CLAUDE.md); o/b has three,\n  each scoped (src/x.svelte:86).'
		);
		expect(c[0]?.text).toBe(
			'Lint suppressions: o/a bans them (CLAUDE.md); o/b has three, each scoped (src/x.svelte:86).'
		);
		expect(parseConflicts('# x\n\n- not a conflict\n', 'f')).toEqual([]);
	});
});

describe('applyDecision', () => {
	it('moves a conflict into a dated Decided entry before the remaining conflicts', () => {
		const [first] = parseConflicts(FILE, 'f');
		const out = applyDecision(
			FILE,
			'f',
			first!.raw,
			{ kind: 'rule', rule: 'Allow a scoped\nsuppression with a reason.' },
			NOW
		);
		expect(out).toContain(
			'## Decided\n\n- Allow a scoped suppression with a reason.\n  Decided: 2026-12-17 (was a conflict: Lint suppressions)\n\n## Conflicts (decide)\n\n- Stores:'
		);
		expect(out).not.toContain('Lint suppressions: o/a');
		expect(out).toContain('## Data loading');
	});

	it('drops the Conflicts heading with its last entry, and appends to an existing Decided', () => {
		let text = FILE;
		for (const c of parseConflicts(FILE, 'f'))
			text = applyDecision(text, 'f', c.raw, { kind: 'either' }, NOW);
		expect(text).not.toContain('## Conflicts');
		expect(text.slice(text.indexOf('## Decided'))).toBe(
			[
				'## Decided',
				'',
				'- Lint suppressions: either way is fine; do not flag it.',
				'  Decided: 2026-12-17 (was a conflict: Lint suppressions)',
				'- Stores: either way is fine; do not flag it.',
				'  Decided: 2026-12-17 (was a conflict: Stores)',
				''
			].join('\n')
		);
		expect(text.endsWith('\n')).toBe(true);
		expect(text).not.toMatch(/\n\n\n/);
	});

	it('wraps a long rule at 100 columns', () => {
		const [first] = parseConflicts(FILE, 'f');
		const rule = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ');
		const out = applyDecision(FILE, 'f', first!.raw, { kind: 'rule', rule }, NOW);
		const entry = out.slice(out.indexOf('- word0')).split('\n## ')[0]!.trimEnd().split('\n');
		expect(entry.every((l) => l.length <= 100)).toBe(true);
		expect(entry.slice(1).every((l) => l.startsWith('  '))).toBe(true);
		expect(parseConflicts(out, 'f').map((c) => c.topic)).toEqual(['Stores']);
		// Still one entry, and still carried over by its exact text.
		expect(carryDecisions(out, FILE)).toContain(entry.join('\n'));
	});

	it('refuses a stale entry, an empty rule, and a rule that tries to add a heading', () => {
		const [first] = parseConflicts(FILE, 'f');
		expect(() => applyDecision(FILE, 'f', '- gone', { kind: 'either' })).toThrow(ConflictError);
		expect(() => applyDecision(FILE, 'f', first!.raw, { kind: 'rule', rule: '  ' })).toThrow(
			/Write the rule/
		);
		const out = applyDecision(
			FILE,
			'f',
			first!.raw,
			{ kind: 'rule', rule: 'ok\n## Evil\n- x' },
			NOW
		);
		expect(out).toContain('- ok ## Evil - x\n');
		expect(out.match(/^## /gm)).toHaveLength(3);
	});
});

describe('carryDecisions', () => {
	const decided = applyDecision(
		FILE,
		'f',
		parseConflicts(FILE, 'f')[0]!.raw,
		{ kind: 'rule', rule: 'Allow scoped suppressions.' },
		NOW
	);

	it('keeps decisions a proposal dropped and removes the conflicts they settled', () => {
		// A proposal written before the decision: old conflicts, no Decided section.
		const out = carryDecisions(decided, FILE);
		expect(out).toContain('- Allow scoped suppressions.\n  Decided: 2026-12-17');
		expect(out).not.toContain('Lint suppressions: o/a');
		expect(out).toContain('- Stores:');
	});

	it('leaves a proposal alone when it kept them, or when there is nothing to carry', () => {
		expect(carryDecisions(decided, decided)).toBe(decided);
		expect(carryDecisions(FILE, 'new\n')).toBe('new\n');
		expect(carryDecisions(undefined, 'new\n')).toBe('new\n');
	});
});

describe('listConflicts and resolveConflict', () => {
	let root: string;
	let paths: InstancePaths;
	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), 'mreviewer-conflicts-'));
		paths = instancePaths(root);
		await mkdir(paths.config.conventions, { recursive: true });
		await writeFile(join(paths.config.conventions, 'sveltekit.md'), FILE);
		await writeFile(join(paths.config.conventions, 'README.md'), '## Conflicts\n\n- ignored: x\n');
	});
	afterEach(() => rm(root, { recursive: true, force: true }));

	it('lists approved conflicts and resolves one in place', async () => {
		const { approved, pending } = await listConflicts(paths);
		expect(approved.map((c) => `${c.file} ${c.topic}`)).toEqual([
			'conventions/sveltekit.md Lint suppressions',
			'conventions/sveltekit.md Stores'
		]);
		expect(pending).toEqual([]);
		await resolveConflict(
			paths,
			'conventions/sveltekit.md',
			approved[1]!.raw,
			{ kind: 'either' },
			NOW
		);
		const text = await readFile(join(paths.config.conventions, 'sveltekit.md'), 'utf8');
		expect(text).toContain('- Stores: either way is fine; do not flag it.');
		expect((await listConflicts(paths)).approved).toHaveLength(1);
	});

	it('refuses files outside conventions/', async () => {
		for (const file of ['feedback-rules.md', 'conventions/../config.yaml', 'conventions/nope.md'])
			await expect(resolveConflict(paths, file, '- x', { kind: 'either' })).rejects.toThrow(
				ConflictError
			);
	});
});
