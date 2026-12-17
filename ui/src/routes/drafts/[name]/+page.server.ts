import { error, fail } from '@sveltejs/kit';
import { DraftError, parseDraft, PostError, postDraft } from '@mreviewer/core';
import { instance, isDraftName, readDraft, saveDraft } from '$lib/server/instance';
import { reviewNow } from '$lib/server/runs';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, url }) => {
	if (!isDraftName(params.name)) error(404, 'No such draft');
	const draft = await readDraft(params.name);
	if (!draft) error(404, 'No such draft');
	const ref = prRef(draft.text, draft.name);
	// Preview only on request: it asks GitHub for the PR's head and diff.
	if (draft.posted || url.searchParams.get('preview') !== '1') return { draft, ref };
	const allowStale = url.searchParams.get('stale') === '1';
	try {
		const out = await postDraft(draft.path, { paths: instance(), allowStale });
		const { review, draft: parsed, currentHeadSha } = out.prepared;
		return {
			draft,
			ref,
			preview: {
				body: review.payload.body,
				comments: review.payload.comments.map((c) => ({
					where:
						'line' in c
							? `${c.path}:${c.start_line ? `${c.start_line}-` : ''}${c.line}`
							: `${c.path} (file)`,
					body: c.body
				})),
				bodyOnly: review.bodyOnly.map(
					(b) => `[${b.finding.severity}] ${b.finding.title} (${b.reason})`
				),
				stale: currentHeadSha !== parsed.headSha,
				allowStale
			}
		};
	} catch (err) {
		if (err instanceof PostError || err instanceof DraftError)
			return { draft, ref, previewError: err.message };
		throw err;
	}
};

/** The PR a draft reviews, for "Review again"; undefined if the draft does not parse. */
function prRef(text: string, name: string): string | undefined {
	try {
		const { ref } = parseDraft(text, name);
		return `${ref.owner}/${ref.repo}#${ref.number}`;
	} catch {
		return undefined;
	}
}

export const actions: Actions = {
	review: ({ request }) => reviewNow(request),
	save: async ({ params, request }) => {
		const text = String((await request.formData()).get('text') ?? '');
		try {
			await saveDraft(params.name, text);
		} catch (err) {
			return fail(400, { saveError: (err as Error).message, text });
		}
		return { saved: true };
	},
	post: async ({ params, request }) => {
		const form = await request.formData();
		const draft = await readDraft(params.name);
		if (!draft) error(404, 'No such draft');
		try {
			const out = await postDraft(draft.path, {
				paths: instance(),
				allowStale: form.get('allowStale') === '1',
				confirm: async () => true
			});
			if (out.status !== 'posted') return fail(400, { postError: 'Not posted.' });
			return { postedUrl: out.record.url };
		} catch (err) {
			if (err instanceof PostError || err instanceof DraftError)
				return fail(400, { postError: err.message });
			throw err;
		}
	}
};
