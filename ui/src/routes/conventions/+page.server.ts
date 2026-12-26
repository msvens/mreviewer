import { fail } from '@sveltejs/kit';
import { ConflictError, type Decision, listConflicts, resolveConflict } from '@mreviewer/core';
import { instance, listConventions } from '$lib/server/instance';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const paths = instance();
	return { files: await listConventions(paths), conflicts: await listConflicts(paths) };
};

export const actions: Actions = {
	/** The user's own decision on an open conflict: becomes a rule under "## Decided". */
	resolve: async ({ request }) => {
		const form = await request.formData();
		const file = String(form.get('file') ?? '');
		const raw = String(form.get('raw') ?? '');
		const rule = String(form.get('rule') ?? '');
		const decision: Decision =
			form.get('kind') === 'either' ? { kind: 'either' } : { kind: 'rule', rule };
		try {
			await resolveConflict(instance(), file, raw, decision);
		} catch (err) {
			if (err instanceof ConflictError) return fail(400, { raw, rule, error: err.message });
			throw err;
		}
		return { resolved: file };
	}
};
