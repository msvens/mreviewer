import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ENGINE_ROOT, findEngineRoot } from '../src/engine.ts';

let root: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'mreviewer-engine-'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('findEngineRoot', () => {
	it('finds the checkout from deep inside a build directory', async () => {
		await mkdir(join(root, 'agent'), { recursive: true });
		await writeFile(join(root, 'pnpm-workspace.yaml'), '');
		await writeFile(join(root, 'agent', 'persona.md'), '');
		const deep = join(root, 'ui', 'build', 'server', 'chunks');
		await mkdir(deep, { recursive: true });
		expect(findEngineRoot(deep)).toBe(root);
	});

	it('fails outside a checkout', () => {
		expect(() => findEngineRoot(root)).toThrow(/No mreviewer engine/);
	});

	it('resolves this checkout', () => {
		expect(ENGINE_ROOT).toBe(join(import.meta.dirname, '..', '..'));
	});
});
