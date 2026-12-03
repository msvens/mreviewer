import { listProposals } from '@mreviewer/core';
import { instance, listDrafts, overview } from '$lib/server/instance';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const paths = instance();
	const drafts = await listDrafts(paths);
	return {
		...(await overview(paths)),
		draftsToPost: drafts.filter((d) => !d.posted && !d.error).length,
		pendingProposals: (await listProposals(paths)).filter(
			(p) => p.status === 'pending' || p.status === 'partly-approved'
		).length
	};
};
