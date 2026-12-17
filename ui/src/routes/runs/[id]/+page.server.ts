import { error, fail } from '@sveltejs/kit';
import { isRunId, readRun, stopRun } from '@mreviewer/core';
import { instance } from '$lib/server/instance';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
	if (!isRunId(params.id)) error(404, 'No such run');
	const run = await readRun(params.id, 0, instance());
	if (!run) error(404, 'No such run');
	return { run };
};

export const actions: Actions = {
	stop: async ({ params }) => {
		if (!isRunId(params.id)) error(404, 'No such run');
		if (!(await stopRun(params.id, instance())))
			return fail(409, { stopError: 'This run is not running from the UI, or has already ended.' });
		return { stopping: true };
	}
};
