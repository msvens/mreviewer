import { error, json } from '@sveltejs/kit';
import { isRunId, readRun } from '@mreviewer/core';
import { instance } from '$lib/server/instance';
import type { RequestHandler } from './$types';

/** The live view's poll: state, and the events after byte `from` of the run's stream.jsonl. */
export const GET: RequestHandler = async ({ params, url }) => {
	if (!isRunId(params.id)) error(404, 'No such run');
	const from = Number(url.searchParams.get('from') ?? 0);
	if (!Number.isSafeInteger(from) || from < 0) error(400, 'Bad offset');
	const run = await readRun(params.id, from, instance());
	if (!run) error(404, 'No such run');
	return json(run);
};
