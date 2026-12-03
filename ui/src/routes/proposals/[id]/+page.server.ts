import { error, fail } from '@sveltejs/kit';
import {
	approveProposal,
	ConfigError,
	ProposalError,
	rejectProposal,
	showProposal
} from '@mreviewer/core';
import { instance } from '$lib/server/instance';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
	try {
		return await showProposal(instance(), params.id);
	} catch (err) {
		if (err instanceof ProposalError) error(404, err.message);
		throw err;
	}
};

const known = (err: unknown) => err instanceof ProposalError || err instanceof ConfigError;

export const actions: Actions = {
	approve: async ({ params, request }) => {
		const files = (await request.formData()).getAll('file').map(String);
		try {
			const { applied } = await approveProposal(instance(), params.id, files);
			return { applied };
		} catch (err) {
			if (known(err)) return fail(400, { error: (err as Error).message });
			throw err;
		}
	},
	reject: async ({ params }) => {
		try {
			await rejectProposal(instance(), params.id);
			return { rejected: true };
		} catch (err) {
			if (known(err)) return fail(400, { error: (err as Error).message });
			throw err;
		}
	}
};
