import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { InstancePaths } from '../home.ts';

export interface PersonaPart {
	title: string;
	source: string;
	body: string;
}

/** Join persona parts into one system-prompt file, each part labelled with its source. */
export function assemblePersona(parts: PersonaPart[]): string {
	return parts
		.filter((p) => p.body.trim().length > 0)
		.map((p) => `<!-- source: ${p.source} -->\n## ${p.title}\n\n${p.body.trim()}\n`)
		.join('\n');
}

async function readIfExists(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, 'utf8');
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
		throw err;
	}
}

/** File name of a stack's conventions: conventions/<stack>.md, lower case. */
export const conventionsFile = (stack: string) => `${stack.toLowerCase()}.md`;

/**
 * The engine's base persona, then the instance's approved knowledge: persona overrides, the
 * conventions that apply to this run (general.md, then the stack's own file), feedback rules.
 * Other stacks' conventions are left out: a Go review gets no Svelte rules. Missing instance
 * files are skipped.
 */
export async function loadPersonaParts(
	agentDir: string,
	paths: InstancePaths,
	/** The stack of the repo under review (config.yaml `stack`), or the stack being bootstrapped. */
	stack?: string
): Promise<PersonaPart[]> {
	const base = await readFile(join(agentDir, 'persona.md'), 'utf8');
	const parts: PersonaPart[] = [{ title: 'Base persona', source: 'agent/persona.md', body: base }];

	const persona = await readIfExists(paths.config.persona);
	if (persona)
		parts.push({ title: 'Persona overrides', source: 'config/persona.md', body: persona });

	const conventionFiles = ['general.md', ...(stack ? [conventionsFile(stack)] : [])];
	for (const file of new Set(conventionFiles)) {
		const body = await readIfExists(join(paths.config.conventions, file));
		if (body === undefined) continue;
		parts.push({
			title: `Conventions: ${file.replace(/\.md$/, '')}`,
			source: `config/conventions/${file}`,
			body
		});
	}

	const rules = await readIfExists(paths.config.feedbackRules);
	if (rules)
		parts.push({ title: 'Feedback rules', source: 'config/feedback-rules.md', body: rules });

	return parts;
}
