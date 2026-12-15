import { readFile, rename, writeFile } from 'node:fs/promises';
import { isMap, isSeq, parseDocument, type YAMLMap } from 'yaml';
import { ConfigError, parseConfig } from './config.ts';
import type { InstancePaths } from './home.ts';

/**
 * Small edits to config.yaml that you make from the UI. Through the yaml Document API, so your
 * comments and every other key stay as they are; the result is validated before it is written,
 * and written atomically.
 */

async function editConfig(
	paths: InstancePaths,
	edit: (doc: ReturnType<typeof parseDocument>) => void
) {
	const file = paths.config.configYaml;
	const doc = parseDocument(await readFile(file, 'utf8'));
	edit(doc);
	const text = doc.toString();
	parseConfig(text, file);
	const tmp = `${file}.tmp-${process.pid}`;
	await writeFile(tmp, text);
	await rename(tmp, file);
}

/** Pause or resume polling a repo (`paused` in its entry). `mreviewer review` still works. */
export async function setRepoPaused(
	paths: InstancePaths,
	name: string,
	paused: boolean
): Promise<void> {
	await editConfig(paths, (doc) => {
		const repos = doc.get('repos');
		const entry = isSeq(repos)
			? repos.items.find(
					(item): item is YAMLMap =>
						isMap(item) && String(item.get('name')).toLowerCase() === name.toLowerCase()
				)
			: undefined;
		if (!entry) throw new ConfigError(`${name} is not in config.yaml repos`);
		// Absent means not paused: drop the key rather than writing `paused: false`.
		if (paused) entry.set('paused', true);
		else entry.delete('paused');
	});
}
