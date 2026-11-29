import { describe, it, expect } from 'vitest';
import { buildSoftwareByCustomer, sbcRecords, type SbcInput } from './software-by-customer.ts';

const acme = { id: 'c1', code: 'ACME', name: 'Acme' };
const globex = { id: 'c2', code: 'GLOBEX', name: 'globex' };
const ibm = { id: 'v1', code: 'IBM', name: 'IBM' };
const d = (s: string) => new Date(`${s}T00:00:00Z`);

const input: SbcInput = {
	lpars: [
		{ id: 'a1', code: 'ACP1', customer: acme },
		{ id: 'a2', code: 'ACD1', customer: acme },
		{ id: 'g1', code: 'GLP1', customer: globex }
	],
	software: [
		{
			id: 's1',
			name: 'CICS',
			vendor: ibm,
			versions: [
				{ version: 'V6R1M0', ptf_level: 'RSU2606', release_date: d('2026-07-07') },
				{ version: 'V6R2M0', ptf_level: 'RSU2609', release_date: d('2026-10-07') }
			]
		},
		{ id: 's2', name: 'Db2', vendor: ibm, versions: [] }
	],
	installs: [
		{ lpar_id: 'a1', software_id: 's1', version: 'V6R1M0', ptf_level: 'RSU2606', installed_date: d('2026-08-01'), rolled_back: false },
		{ lpar_id: 'a2', software_id: 's1', version: 'V6R1M0', ptf_level: 'RSU2606', installed_date: d('2026-08-20'), rolled_back: true },
		{ lpar_id: 'a2', software_id: 's1', version: 'V6R2M0', ptf_level: 'RSU2609', installed_date: d('2026-10-20'), rolled_back: false },
		{ lpar_id: 'g1', software_id: 's2', version: 'V13R1M0', ptf_level: null, installed_date: null, rolled_back: false },
		{ lpar_id: 'x', software_id: 's1', version: 'V6R1M0', ptf_level: null, installed_date: null, rolled_back: false } // LPAR out of scope
	]
};

describe('buildSoftwareByCustomer', () => {
	it('groups per customer and product x level, newest level first, with the LPARs running it', () => {
		const groups = buildSoftwareByCustomer(input);
		expect(groups.map((g) => g.customer.code)).toEqual(['ACME', 'GLOBEX']); // case-insensitive order
		const [a] = groups;
		expect(a.lparCount).toBe(2);
		expect(a.productCount).toBe(1);
		expect(a.rows.map((r) => [r.version, r.lpars, r.rolledBack])).toEqual([
			['V6R2M0', ['ACD1'], 0],
			['V6R1M0', ['ACD1', 'ACP1'], 1]
		]);
		expect(a.rows[1].releaseDate).toEqual(d('2026-07-07'));
		expect(a.rows[1].latestInstall).toEqual(d('2026-08-20'));
		expect(groups[1].rows[0].releaseDate).toBeNull();
	});

	it('writes one CSV record per customer x product x level', () => {
		const records = sbcRecords(buildSoftwareByCustomer(input));
		expect(records).toHaveLength(3);
		expect(records[1]).toMatchObject({ customer_code: 'ACME', version: 'V6R1M0', lpars: 'ACD1 ACP1', lpar_count: '2', rolled_back_lpars: '1', release_date: '2026-07-07' });
	});
});
