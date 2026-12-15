import { listConventions } from '$lib/server/instance';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({ files: await listConventions() });
