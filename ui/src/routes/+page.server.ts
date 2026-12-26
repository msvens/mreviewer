import { fail } from '@sveltejs/kit';
import {
	ConfigError,
	currentRun,
	listConflicts,
	listProposals,
	setRepoPaused
} from '@mreviewer/core';
import { instance, listDrafts, overview } from '$lib/server/instance';
import { reviewNow } from '$lib/server/runs';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const paths = instance();
	const drafts = await listDrafts(paths);
	return {
		...(await overview(paths)),
		current: await currentRun(paths),
		draftsToPost: drafts.filter((d) => !d.posted && !d.error).length,
		openConflicts: (await listConflicts(paths)).approved.length,
		pendingProposals: (await listProposals(paths)).filter(
			(p) => p.status === 'pending' || p.status === 'partly-approved'
		).length
	};
};

export const actions: Actions = {
	review: ({ request }) => reviewNow(request),
	pause: async ({ request }) => {
		const form = await request.formData();
		const repo = String(form.get('repo') ?? '');
		try {
			await setRepoPaused(instance(), repo, form.get('paused') === 'true');
		} catch (err) {
			if (err instanceof ConfigError) return fail(400, { error: err.message });
			throw err;
		}
	}
};
