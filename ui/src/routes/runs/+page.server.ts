import { currentRun } from '@mreviewer/core';
import { instance, recentRuns } from '$lib/server/instance';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const paths = instance();
	return { current: await currentRun(paths), runs: await recentRuns(100, paths) };
};
