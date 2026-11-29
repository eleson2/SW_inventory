import type { RequestHandler } from './$types';
import { getSoftwareByCustomer } from '#lib/server/reports.ts';
import { readScope } from '#lib/server/report-scope.ts';
import { SBC_CSV_COLUMNS, sbcRecords } from '#lib/utils/software-by-customer.ts';
import { csvDownload, toCsv } from '#lib/utils/csv.ts';

/** CSV of software by customer: one row per customer x product x version/PTF level. */
export const GET: RequestHandler = async ({ url }) => {
	const scope = readScope(url);
	return csvDownload('software-by-customer', toCsv(SBC_CSV_COLUMNS, sbcRecords(await getSoftwareByCustomer(scope))), scope.asOf);
};
