/**
 * Software by customer: per customer, every installed product x version/PTF level with the LPARs
 * running it. Pure; the query is getSoftwareByCustomer() in #lib/server/reports.ts (shared report
 * scope, as-of via loadInstalls).
 */
import { byText } from './collections.ts';
import { isoDate } from './date-format.ts';
import { compareVersions, comparePtfLevels, sameVersion } from './version-parser.ts';

export interface SbcCustomer {
	id: string;
	code: string;
	name: string;
}

export interface SbcInput {
	lpars: { id: string; code: string; customer: SbcCustomer }[];
	software: {
		id: string;
		name: string;
		vendor: { id: string; code: string; name: string };
		versions: { version: string; ptf_level: string | null; release_date: Date | null }[];
	}[];
	installs: {
		lpar_id: string;
		software_id: string;
		version: string;
		ptf_level: string | null;
		installed_date: Date | null;
		rolled_back: boolean;
	}[];
}

export interface SbcRow {
	software: SbcInput['software'][number];
	version: string;
	ptf: string | null;
	/** Release date of this version/PTF level, when the inventory knows it */
	releaseDate: Date | null;
	/** LPAR codes running it, sorted */
	lpars: string[];
	/** Newest install date among those LPARs */
	latestInstall: Date | null;
	/** LPARs where it is rolled back */
	rolledBack: number;
}

export interface SbcGroup {
	customer: SbcCustomer;
	/** Distinct LPARs and products of the customer in the report */
	lparCount: number;
	productCount: number;
	rows: SbcRow[];
}

export function buildSoftwareByCustomer(input: SbcInput): SbcGroup[] {
	const lparById = new Map(input.lpars.map((l) => [l.id, l]));
	const softwareById = new Map(input.software.map((s) => [s.id, s]));
	const groups = new Map<string, { customer: SbcCustomer; rows: Map<string, SbcRow>; lpars: Set<string> }>();

	for (const i of input.installs) {
		const lpar = lparById.get(i.lpar_id);
		const software = softwareById.get(i.software_id);
		if (!lpar || !software) continue;
		let group = groups.get(lpar.customer.id);
		if (!group) groups.set(lpar.customer.id, (group = { customer: lpar.customer, rows: new Map(), lpars: new Set() }));
		group.lpars.add(lpar.id);
		const key = [software.id, i.version, i.ptf_level ?? ''].join('|');
		let row = group.rows.get(key);
		if (!row) {
			const level = { version: i.version, ptf_level: i.ptf_level };
			row = {
				software,
				version: i.version,
				ptf: i.ptf_level,
				releaseDate: software.versions.find((v) => sameVersion(v, level))?.release_date ?? null,
				lpars: [],
				latestInstall: null,
				rolledBack: 0
			};
			group.rows.set(key, row);
		}
		row.lpars.push(lpar.code);
		if (i.installed_date && (!row.latestInstall || i.installed_date > row.latestInstall)) row.latestInstall = i.installed_date;
		if (i.rolled_back) row.rolledBack++;
	}

	return [...groups.values()]
		.map(({ customer, rows, lpars }) => {
			const list = [...rows.values()];
			for (const r of list) r.lpars.sort(byText);
			list.sort(
				(a, b) =>
					byText(a.software.vendor.name, b.software.vendor.name) ||
					byText(a.software.name, b.software.name) ||
					compareVersions(b.version, a.version) || // newest level first
					comparePtfLevels(b.ptf, a.ptf)
			);
			return { customer, lparCount: lpars.size, productCount: new Set(list.map((r) => r.software.id)).size, rows: list };
		})
		.sort((a, b) => byText(a.customer.name, b.customer.name));
}

export const SBC_CSV_COLUMNS = [
	'customer',
	'customer_code',
	'vendor',
	'product',
	'version',
	'ptf_level',
	'release_date',
	'lpar_count',
	'lpars',
	'latest_install',
	'rolled_back_lpars'
] as const;

/** One CSV row per customer x product x version/PTF level */
export function sbcRecords(groups: SbcGroup[]): Record<(typeof SBC_CSV_COLUMNS)[number], string>[] {
	return groups.flatMap((g) =>
		g.rows.map((r) => ({
			customer: g.customer.name,
			customer_code: g.customer.code,
			vendor: r.software.vendor.name,
			product: r.software.name,
			version: r.version,
			ptf_level: r.ptf ?? '',
			release_date: isoDate(r.releaseDate),
			lpar_count: String(r.lpars.length),
			lpars: r.lpars.join(' '),
			latest_install: isoDate(r.latestInstall),
			rolled_back_lpars: String(r.rolledBack)
		}))
	);
}
