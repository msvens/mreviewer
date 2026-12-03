import { listProposals } from '@mreviewer/core';
import { instance } from '$lib/server/instance';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({ proposals: await listProposals(instance()) });
