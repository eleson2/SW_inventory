import type { PageServerLoad } from './$types';
import { getSoftwareByCustomer } from '#lib/server/reports.ts';
import { loadFilterOptions, readScope } from '#lib/server/report-scope.ts';

export const load: PageServerLoad = async ({ url }) => {
	const scope = readScope(url);
	const [options, groups] = await Promise.all([loadFilterOptions(), getSoftwareByCustomer(scope)]);
	return { scope, options, groups };
};
