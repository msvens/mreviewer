import { fail, redirect } from '@sveltejs/kit';
import { ConfigError, LockBusyError, PrRefError, startReview } from '@mreviewer/core';
import { instance } from './instance';

/**
 * Form action body for "Review now": start `mreviewer review` in the background and go to its
 * live view. Known refusals (busy, unknown repo, bad ref) come back to the form.
 */
export async function reviewNow(request: Request) {
	const ref = String((await request.formData()).get('ref') ?? '').trim();
	let runId: string;
	try {
		runId = (await startReview(ref, { paths: instance() })).runId;
	} catch (err) {
		if (err instanceof LockBusyError)
			return fail(409, { reviewError: `Another run is in progress (${err.holder}).`, ref });
		if (err instanceof ConfigError || err instanceof PrRefError)
			return fail(400, { reviewError: err.message, ref });
		throw err;
	}
	redirect(303, `/runs/${runId}`);
}
