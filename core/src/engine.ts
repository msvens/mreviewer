import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * The engine checkout containing `start`: the nearest directory up with both the workspace file
 * and the agent. Walking up, not a fixed depth, because the UI build bundles core into
 * ui/build/server/…, where "two levels up" is somewhere in the build.
 */
export function findEngineRoot(start: string): string {
	for (let dir = resolve(start); ; dir = dirname(dir)) {
		if (
			existsSync(join(dir, 'pnpm-workspace.yaml')) &&
			existsSync(join(dir, 'agent', 'persona.md'))
		)
			return dir;
		if (dirname(dir) === dir) throw new Error(`No mreviewer engine checkout above ${start}`);
	}
}

/** Root of the engine repo (this checkout). */
export const ENGINE_ROOT = findEngineRoot(import.meta.dirname);

/** The runtime agent: a Claude Code plugin (skills) plus persona.md and permissions.json. */
export const AGENT_DIR = join(ENGINE_ROOT, 'agent');
