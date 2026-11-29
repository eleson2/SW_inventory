/**
 * Report queries shared by routes (page loads and CSV exports).
 */
import { db } from './db.ts';
import { buildInstalledMatrix, type InstalledMatrix } from '#lib/utils/installed-matrix.ts';
import { buildVendorBase, type VendorBase } from '#lib/utils/vendor-base.ts';
import { buildEosReport, type EosReport } from '#lib/utils/end-of-support.ts';
import { buildMaintenanceLevels, buildUptake, type MaintenanceLevels } from '#lib/utils/maintenance-level.ts';
import {
	buildCurrency,
	buildVersionSprawl,
	buildWhereUsed,
	type CurrencyReport,
	type KnownVersions,
	type SprawlRow,
	type WhereUsed
} from '#lib/utils/inventory-reports.ts';
import {
	auditRollback,
	buildOpenRollbacks,
	buildQuality,
	mergeRollbackEvents,
	type OpenRollback,
	type QualityReport,
	type RollbackEvent
} from '#lib/utils/rollbacks.ts';
import { lparWhere, softwareWhere, type ReportScope } from './report-scope.ts';
import { buildCompliance } from '#lib/utils/package-compliance.ts';
import { buildRolloutReport, type RolloutGroup } from '#lib/utils/rollout.ts';
import { ensureRollouts, packagesAt } from './rollouts.ts';
import { ensureInstallHistory, HISTORY_ROW_SELECT, loadInstalls } from './install-history.ts';
import { buildInstalledBase, monthPoints, type BaseItem, type InstalledBase } from '#lib/utils/installed-base.ts';
import { buildOverlap, type OverlapReport } from '#lib/utils/overlap.ts';
import { buildLowFootprint, type LowFootprint } from '#lib/utils/low-footprint.ts';
import { buildChangeHistory, type ChangeHistory } from '#lib/utils/change-history.ts';
import { buildAuditDefence, type AuditDefence } from '#lib/utils/audit-defence.ts';
import { buildTrends, measurePoint, type Trends } from '#lib/utils/trends.ts';
import { buildSoftwareByCustomer, type SbcGroup } from '#lib/utils/software-by-customer.ts';

/** Software by customer: per customer, installed product x version/PTF level with its LPARs. */
export async function getSoftwareByCustomer(scope: ReportScope): Promise<SbcGroup[]> {
	const [lpars, software] = await Promise.all([
		db.lpars.findMany({
			where: lparWhere(scope),
			select: { id: true, code: true, customers: { select: { id: true, code: true, name: true } } }
		}),
		db.software.findMany({
			where: softwareWhere(scope),
			select: {
				id: true,
				name: true,
				vendors: { select: { id: true, code: true, name: true } },
				versions: { select: { version: true, ptf_level: true, release_date: true } }
			}
		})
	]);
	const installs = await loadInstalls(
		lpars.map((l) => l.id),
		software.map((s) => s.id),
		scope.asOf
	);
	return buildSoftwareByCustomer({
		lpars: lpars.map((l) => ({ id: l.id, code: l.code, customer: l.customers })),
		software: software.map(({ vendors, ...s }) => ({ ...s, vendor: vendors })),
		installs: installs.map((i) => ({
			lpar_id: i.lpar_id,
			software_id: i.software_id,
			version: i.current_version,
			ptf_level: i.current_ptf_level,
			installed_date: i.installed_date,
			rolled_back: i.rolled_back
		}))
	});
}

/**
 * Report R1: installed software matrix for the LPARs and software in scope,
 * each cell compared with the LPAR's assigned package.
 */
export async function getInstalledMatrix(scope: ReportScope): Promise<InstalledMatrix> {
	const [lpars, software] = await Promise.all([
		db.lpars.findMany({
			where: lparWhere(scope),
			select: {
				id: true,
				code: true,
				name: true,
				customers: { select: { id: true, code: true, name: true } },
				packages: { select: { id: true, code: true, name: true, version: true, active: true } }
			}
		}),
		db.software.findMany({
			where: softwareWhere(scope),
			select: {
				id: true,
				name: true,
				product_code: true,
				vendors: { select: { id: true, code: true, name: true } }
			}
		})
	]);
	const lparIds = lpars.map((l) => l.id);
	// As of a date: the package each LPAR had then (from the package lifecycle)
	type Pkg = { id: string; code: string; name: string; version: string; active: boolean };
	let packageOf = new Map<string, Pkg | null>(lpars.map((l) => [l.id, l.packages]));
	if (scope.asOf) {
		const then = await packagesAt(lparIds, scope.asOf);
		const pkgs = await db.packages.findMany({
			where: { id: { in: [...new Set(then.values())] } },
			select: { id: true, code: true, name: true, version: true, active: true }
		});
		const byId = new Map(pkgs.map((p) => [p.id, p]));
		packageOf = new Map(lpars.map((l) => [l.id, byId.get(then.get(l.id) ?? '') ?? null]));
	}
	const packageIds = [...new Set([...packageOf.values()].flatMap((p) => (p?.active ? [p.id] : [])))];
	const [installs, packageItems] = await Promise.all([
		loadInstalls(lparIds, null, scope.asOf),
		db.package_items.findMany({
			where: { package_id: { in: packageIds } },
			select: {
				package_id: true,
				software_id: true,
				software_version: { select: { version: true, vendor_version: true, ptf_level: true } }
			}
		})
	]);

	return buildInstalledMatrix({
		lpars: lpars.map((l) => {
			const p = packageOf.get(l.id);
			return {
				id: l.id,
				code: l.code,
				name: l.name,
				customer: l.customers,
				package: p?.active ? { id: p.id, code: p.code, name: p.name, version: p.version } : null
			};
		}),
		software: software.map(({ vendors, ...s }) => ({ ...s, vendor: vendors })),
		installs: installs.map((i) => ({
			lpar_id: i.lpar_id,
			software_id: i.software_id,
			version: i.current_version,
			ptf_level: i.current_ptf_level,
			installed_date: i.installed_date,
			rolled_back: i.rolled_back,
			rollback_reason: i.rollback_reason
		})),
		packageItems: packageItems.map((p) => ({
			package_id: p.package_id,
			software_id: p.software_id,
			...p.software_version
		}))
	});
}

/** Report R3: installed base per product and release for the LPARs and software in scope. */
export async function getVendorBase(scope: ReportScope): Promise<VendorBase> {
	const [lpars, software] = await Promise.all([
		db.lpars.findMany({
			where: lparWhere(scope),
			select: { id: true, code: true, customers: { select: { id: true, code: true, name: true } } }
		}),
		db.software.findMany({
			where: softwareWhere(scope),
			select: {
				id: true,
				name: true,
				product_code: true,
				vendors: { select: { id: true, code: true, name: true } },
				current_version: { select: { version: true } },
				versions: { select: { version: true, vendor_version: true } }
			}
		})
	]);
	const installs = await loadInstalls(
		lpars.map((l) => l.id),
		software.map((s) => s.id),
		scope.asOf
	);
	return buildVendorBase({
		lpars: lpars.map((l) => ({ id: l.id, code: l.code, customer: l.customers })),
		software: software.map(({ vendors, current_version, ...s }) => ({
			...s,
			vendor: vendors,
			current_version: current_version?.version ?? null
		})),
		installs: installs.map((i) => ({
			lpar_id: i.lpar_id,
			software_id: i.software_id,
			version: i.current_version,
			ptf_level: i.current_ptf_level
		}))
	});
}

export interface StatementChange {
	lpar_id: string;
	software_id: string;
	kind: 'installed' | 'rolled_back';
	date: Date;
	version: string;
	ptf_level: string | null;
	previous_version: string | null;
	previous_ptf_level: string | null;
}

/**
 * Report C1 "Changes since": installs, upgrades, PTF changes and rollbacks on these LPARs from
 * `since` up to `until` (default now), newest first, from the install history. Removals are
 * left out (the statement lists what is installed).
 */
export async function getStatementChanges(
	lparIds: string[],
	softwareIds: string[],
	since: Date,
	until: Date | null = null
): Promise<StatementChange[]> {
	await ensureInstallHistory();
	const events = await db.lpar_software_history.findMany({
		where: {
			lpar_id: { in: lparIds },
			software_id: { in: softwareIds },
			occurred_at: { gte: since, ...(until && { lte: until }) },
			to_version: { not: null }
		},
		orderBy: { occurred_at: 'desc' }
	});
	return events.map((e) => ({
		lpar_id: e.lpar_id,
		software_id: e.software_id,
		kind: e.event === 'rollback' ? 'rolled_back' : 'installed',
		date: e.occurred_at,
		version: e.to_version!,
		ptf_level: e.to_ptf_level,
		previous_version: e.from_version,
		previous_ptf_level: e.from_ptf_level
	}));
}

/** Report L1: installed releases with their end-of-support date. */
export async function getEndOfSupport(scope: ReportScope): Promise<EosReport> {
	const [lpars, software] = await Promise.all([
		db.lpars.findMany({
			where: lparWhere(scope),
			select: { id: true, code: true, customers: { select: { id: true, code: true, name: true } } }
		}),
		db.software.findMany({
			where: softwareWhere(scope),
			select: {
				id: true,
				name: true,
				product_code: true,
				vendors: { select: { id: true, code: true, name: true } },
				current_version: { select: { version: true } },
				versions: { select: { version: true, vendor_version: true, end_of_support: true } }
			}
		})
	]);
	const installs = await loadInstalls(
		lpars.map((l) => l.id),
		software.map((s) => s.id),
		scope.asOf
	);
	return buildEosReport(
		{
			lpars: lpars.map((l) => ({ id: l.id, code: l.code, customer: l.customers })),
			software: software.map(({ vendors, current_version, ...s }) => ({
				...s,
				vendor: vendors,
				current_version: current_version?.version ?? null
			})),
			installs: installs.map((i) => ({
				lpar_id: i.lpar_id,
				software_id: i.software_id,
				version: i.current_version,
				ptf_level: i.current_ptf_level
			}))
		},
		scope.asOf ?? new Date()
	);
}

/** LPARs and software in scope, in the shape the rollback and level reports use. */
async function scopeEntities(scope: ReportScope) {
	const [lpars, software] = await Promise.all([
		db.lpars.findMany({
			where: lparWhere(scope),
			select: { id: true, code: true, name: true, customers: { select: { id: true, code: true, name: true } } }
		}),
		db.software.findMany({
			where: softwareWhere(scope),
			select: { id: true, name: true, vendors: { select: { id: true, code: true, name: true } } }
		})
	]);
	return {
		lpars: lpars.map(({ customers, ...l }) => ({ ...l, customer: customers })),
		software: software.map(({ vendors, ...s }) => ({ ...s, vendor: vendors }))
	};
}

/** Input of L4 and V6: LPARs, software, vendor levels and installs in scope. */
async function loadLevelInput(scope: ReportScope) {
	const { lpars, software } = await scopeEntities(scope);
	const softwareIds = software.map((s) => s.id);
	const vendorIds = [...new Set(software.map((s) => s.vendor.id))];
	const [bundles, installs] = await Promise.all([
		db.vendor_bundles.findMany({
			where: {
				active: true,
				vendor_id: { in: vendorIds },
				// As of a date: only levels released by then
				...(scope.asOf && { release_date: { lte: scope.asOf } })
			},
			select: {
				id: true,
				vendor_id: true,
				code: true,
				release_date: true,
				items: {
					where: { software_id: { in: softwareIds } },
					select: {
						software_id: true,
						software_version: { select: { version: true, vendor_version: true, ptf_level: true } }
					}
				}
			}
		}),
		loadInstalls(
			lpars.map((l) => l.id),
			softwareIds,
			scope.asOf
		)
	]);
	const vendors = new Map(software.map((s) => [s.vendor.id, s.vendor]));
	return {
		vendors: [...vendors.values()],
		lpars,
		software: software.map((s) => ({ id: s.id, name: s.name, vendor_id: s.vendor.id })),
		bundles: bundles.map((b) => ({
			...b,
			items: b.items.map((i) => ({ software_id: i.software_id, ...i.software_version }))
		})),
		installs: installs.map((i) => ({
			lpar_id: i.lpar_id,
			software_id: i.software_id,
			version: i.current_version,
			ptf_level: i.current_ptf_level
		}))
	};
}

/** Report L4: per LPAR and vendor, the newest vendor level every product reaches. */
export async function getMaintenanceLevels(scope: ReportScope): Promise<MaintenanceLevels> {
	return buildMaintenanceLevels(await loadLevelInput(scope), scope.asOf ?? new Date());
}

/** Report V6: per vendor level, how many LPARs reach it. */
export async function getMaintenanceUptake(scope: ReportScope) {
	return buildUptake(await loadLevelInput(scope), scope.asOf ?? new Date());
}

/** Known versions (with end of support) of the given software, by software id. */
async function knownVersions(softwareIds: string[]): Promise<KnownVersions> {
	const rows = await db.software_versions.findMany({
		where: { software_id: { in: softwareIds } },
		select: { software_id: true, version: true, vendor_version: true, end_of_support: true }
	});
	const known: KnownVersions = {};
	for (const { software_id, ...v } of rows) (known[software_id] ??= []).push(v);
	return known;
}
const matrixSoftwareIds = (m: InstalledMatrix) => m.vendors.flatMap((v) => v.rows.map((r) => r.software.id));

/** Report R2: every LPAR running the given products (optionally only the given releases). */
export async function getWhereUsed(scope: ReportScope, softwareIds: string[], releases: string[] = []): Promise<WhereUsed> {
	const allowed = scope.softwareIds.length ? softwareIds.filter((id) => scope.softwareIds.includes(id)) : softwareIds;
	if (allowed.length === 0) return { rows: [], lparCount: 0, customerCount: 0, releases: [] };
	const matrix = await getInstalledMatrix({ ...scope, softwareIds: allowed });
	return buildWhereUsed(matrix, await knownVersions(matrixSoftwareIds(matrix)), releases);
}

/** Report R4: distinct releases and PTF levels per installed product. */
export async function getVersionSprawl(scope: ReportScope): Promise<SprawlRow[]> {
	const matrix = await getInstalledMatrix(scope);
	return buildVersionSprawl(matrix, await knownVersions(matrixSoftwareIds(matrix)));
}

/** Report C5: share of installed products current with the package, behind, outside it, out of support. */
export async function getCurrency(scope: ReportScope): Promise<CurrencyReport> {
	const matrix = await getInstalledMatrix(scope);
	return buildCurrency(matrix, await knownVersions(matrixSoftwareIds(matrix)), scope.asOf ?? new Date());
}

/** Report V4: rollbacks per product between two dates (audit log, plus install records without one). */
export async function getQuality(scope: ReportScope, from: Date, to: Date): Promise<QualityReport> {
	scope = { ...scope, asOf: null }; // about today or a period, not one past state
	const { lpars, software } = await scopeEntities(scope);
	const lparIds = lpars.map((l) => l.id);
	const softwareIds = software.map((s) => s.id);
	const [audit, installs] = await Promise.all([
		db.audit_log.findMany({
			where: { action: 'rollback', entity_type: 'lpar_software', entity_id: { in: lparIds }, timestamp: { gte: from, lt: to } },
			select: { entity_id: true, timestamp: true, changes: true }
		}),
		db.lpar_software.findMany({
			where: { lpar_id: { in: lparIds }, software_id: { in: softwareIds }, rolled_back_at: { gte: from, lt: to } },
			select: {
				lpar_id: true,
				software_id: true,
				rolled_back_at: true,
				rollback_reason: true,
				current_version: true,
				current_ptf_level: true,
				previous_version: true,
				previous_ptf_level: true
			}
		})
	]);
	const events = mergeRollbackEvents(
		audit.map(auditRollback).filter((e): e is RollbackEvent => e !== null),
		installs.map((i) => ({
			lpar_id: i.lpar_id,
			software_id: i.software_id,
			at: i.rolled_back_at!,
			// After a rollback, previous = the version rolled back from, current = the one restored
			from_version: i.previous_version,
			from_ptf: i.previous_ptf_level,
			to_version: i.current_version,
			to_ptf: i.current_ptf_level,
			reason: i.rollback_reason
		}))
	);
	return buildQuality({ lpars, software, events });
}

/** Report L5: installs still rolled back (not reapplied by a later deploy). */
export async function getOpenRollbacks(scope: ReportScope): Promise<OpenRollback[]> {
	scope = { ...scope, asOf: null }; // about today or a period, not one past state
	const { lpars, software } = await scopeEntities(scope);
	const installs = await db.lpar_software.findMany({
		where: {
			rolled_back: true,
			lpar_id: { in: lpars.map((l) => l.id) },
			software_id: { in: software.map((s) => s.id) }
		},
		select: {
			lpar_id: true,
			software_id: true,
			current_version: true,
			current_ptf_level: true,
			previous_version: true,
			previous_ptf_level: true,
			rolled_back_at: true,
			rollback_reason: true
		}
	});
	return buildOpenRollbacks({ lpars, software, installs });
}

/** Report L3: rollout progress per package for the LPARs in scope (optionally some packages). */
export async function getRolloutProgress(scope: ReportScope, packageIds: string[] = []): Promise<RolloutGroup[]> {
	scope = { ...scope, asOf: null }; // about today or a period, not one past state
	await ensureRollouts();
	const lpars = await db.lpars.findMany({
		where: lparWhere(scope),
		select: { id: true, code: true, name: true, customers: { select: { id: true, code: true, name: true } } }
	});
	const lparIds = lpars.map((l) => l.id);
	const [rollouts, matrix] = await Promise.all([
		db.lpar_package_rollouts.findMany({
			where: { lpar_id: { in: lparIds }, ...(packageIds.length && { package_id: { in: packageIds } }) },
			include: { package: { select: { id: true, code: true, name: true, version: true, release_date: true } } }
		}),
		// Compliance is about every product, whatever the vendor/product filter says
		getInstalledMatrix({ ...scope, vendorIds: [], softwareIds: [], categoryIds: [] })
	]);
	const compliance = new Map(
		buildCompliance(matrix).rows.map((r) => [r.lpar.id, { packageId: r.lpar.package?.id ?? null, value: r.compliance }])
	);
	const packages = new Map(rollouts.map((r) => [r.package.id, r.package]));
	return buildRolloutReport({
		packages: [...packages.values()],
		lpars: lpars.map(({ customers, ...l }) => ({ ...l, customer: customers })),
		rollouts: rollouts.map(({ package: _p, ...r }) => r),
		compliance
	});
}

/** Report V1: footprint per vendor at the end of each of the last `months` months, from installed packages. */
export async function getInstalledBase(scope: ReportScope, months: number, today = new Date()): Promise<InstalledBase> {
	scope = { ...scope, asOf: null }; // about today or a period, not one past state
	await ensureRollouts();
	// Deleted LPARs count until they were deleted
	const { active: _active, ...where } = lparWhere(scope) as ReturnType<typeof lparWhere> & { active?: boolean };
	const lpars = await db.lpars.findMany({
		where,
		select: { id: true, customer_id: true, active: true, deleted_at: true, updated_at: true }
	});
	const rollouts = await db.lpar_package_rollouts.findMany({
		where: { lpar_id: { in: lpars.map((l) => l.id) }, stage: { in: ['installed', 'superseded'] } },
		select: { lpar_id: true, package_id: true, installed_at: true, superseded_at: true }
	});
	const packageItems = await db.package_items.findMany({
		where: { package_id: { in: [...new Set(rollouts.map((r) => r.package_id))] }, software: softwareWhere(scope) },
		select: {
			package_id: true,
			software_id: true,
			software_version: { select: { version: true } },
			software: { select: { vendors: { select: { id: true, code: true, name: true } } } }
		}
	});
	const items = new Map<string, BaseItem[]>();
	for (const i of packageItems) {
		const list = items.get(i.package_id) ?? [];
		list.push({ softwareId: i.software_id, version: i.software_version.version, vendor: i.software.vendors });
		items.set(i.package_id, list);
	}
	return buildInstalledBase(
		{
			lpars: lpars.map((l) => ({
				id: l.id,
				customerId: l.customer_id,
				deletedAt: l.active ? null : (l.deleted_at ?? l.updated_at)
			})),
			rollouts,
			items
		},
		monthPoints(months, today)
	);
}

/** Report V3: installed products of the same category from different vendors (or also the same vendor). */
export async function getOverlap(scope: ReportScope, sameVendor = false): Promise<OverlapReport> {
	const { lpars, software, installs } = await loadInstalledProducts(scope);
	return buildOverlap({ lpars, software, installs }, sameVendor);
}

/** LPARs, software (with vendor and category) and installs in scope, for V2 and V3 */
async function loadInstalledProducts(scope: ReportScope) {
	const [lpars, software] = await Promise.all([
		db.lpars.findMany({
			where: lparWhere(scope),
			select: {
				id: true,
				code: true,
				name: true,
				customer_id: true,
				environment: true,
				customers: { select: { id: true, code: true, name: true } }
			}
		}),
		db.software.findMany({
			where: softwareWhere(scope),
			select: {
				id: true,
				name: true,
				vendors: { select: { id: true, code: true, name: true } },
				category: { select: { id: true, name: true } }
			}
		})
	]);
	const installs = await loadInstalls(
		lpars.map((l) => l.id),
		software.map((s) => s.id),
		scope.asOf
	);
	return {
		lpars: lpars.map(({ customers, ...l }) => ({ ...l, customer: customers })),
		software: software.map(({ vendors, ...s }) => ({ ...s, vendor: vendors })),
		installs
	};
}

/** Report V2: products on at most `maxLpars` LPARs or only on test/dev, and products installed nowhere. */
export async function getLowFootprint(scope: ReportScope, maxLpars: number): Promise<LowFootprint> {
	const { lpars, software, installs } = await loadInstalledProducts(scope);
	const items = await db.package_items.findMany({
		where: { software_id: { in: software.map((s) => s.id) }, packages: { active: true } },
		select: { software_id: true, package_id: true }
	});
	const packages = new Map<string, Set<string>>();
	for (const i of items) packages.set(i.software_id, (packages.get(i.software_id) ?? new Set()).add(i.package_id));
	const overlap = buildOverlap({ lpars, software, installs });
	return buildLowFootprint({
		lpars,
		software,
		installs,
		packages: new Map([...packages].map(([id, set]) => [id, set.size])),
		overlapping: new Set(overlap.categories.flatMap((c) => c.products.map((p) => p.software.id))),
		maxLpars
	});
}

/** Report C2: changes on the LPARs in scope from `start` (inclusive) to `end` (exclusive). */
export async function getChangeHistory(scope: ReportScope, start: Date, end: Date, hidePtf = false): Promise<ChangeHistory> {
	await ensureInstallHistory();
	// LPARs that existed at some point in the period (deleted ones count until deleted)
	const { active: _active, ...where } = lparWhere({ ...scope, asOf: null }) as ReturnType<typeof lparWhere> & { active?: boolean };
	const [lpars, software] = await Promise.all([
		db.lpars.findMany({
			where: { ...where, created_at: { lt: end }, OR: [{ active: true }, { deleted_at: { gte: start } }] },
			select: { id: true }
		}),
		db.software.findMany({ where: softwareWhere(scope), select: { id: true } })
	]);
	const events = await db.lpar_software_history.findMany({
		where: {
			lpar_id: { in: lpars.map((l) => l.id) },
			software_id: { in: software.map((s) => s.id) },
			occurred_at: { gte: start, lt: end }
		},
		select: {
			id: true,
			occurred_at: true,
			event: true,
			from_version: true,
			from_ptf_level: true,
			to_version: true,
			to_ptf_level: true,
			source: true,
			reason: true,
			reconstructed: true,
			lpar: { select: { id: true, code: true, name: true, customers: { select: { id: true, code: true, name: true } } } },
			software: { select: { id: true, name: true, vendors: { select: { id: true, code: true, name: true } } } },
			package: { select: { id: true, code: true, version: true } }
		}
	});
	return buildChangeHistory(
		events.map(({ lpar: { customers, ...lpar }, software: { vendors, ...sw }, ...e }) => ({
			...e,
			lpar: { ...lpar, customer: customers },
			software: { ...sw, vendor: vendors }
		})),
		{ hidePtf }
	);
}

/** Report X2: where each product is installed and since when (as of the scope's date), and removed installs. */
export async function getAuditDefence(scope: ReportScope): Promise<AuditDefence> {
	await ensureInstallHistory();
	const [lpars, software] = await Promise.all([
		db.lpars.findMany({
			where: lparWhere(scope),
			select: { id: true, code: true, name: true, environment: true, customers: { select: { id: true, code: true, name: true } } }
		}),
		db.software.findMany({
			where: softwareWhere(scope),
			select: { id: true, name: true, product_code: true, vendors: { select: { id: true, code: true, name: true } } }
		})
	]);
	const events = await db.lpar_software_history.findMany({
		where: {
			lpar_id: { in: lpars.map((l) => l.id) },
			software_id: { in: software.map((s) => s.id) },
			occurred_at: { lte: scope.asOf ?? new Date() }
		},
		select: HISTORY_ROW_SELECT
	});
	return buildAuditDefence({
		lpars: lpars.map(({ customers, ...l }) => ({ ...l, customer: customers })),
		software: software.map(({ vendors, ...s }) => ({ ...s, vendor: vendors })),
		events
	});
}

/**
 * Report X4: installed base, currency and version sprawl at the end of each of the last `months`
 * months, each from the installed matrix as of that date (install history replay).
 */
export async function getTrends(scope: ReportScope, months: number, today = new Date()): Promise<Trends> {
	await ensureInstallHistory();
	const [software, history] = await Promise.all([
		db.software.findMany({ where: softwareWhere(scope), select: { id: true } }),
		db.lpar_software_history.aggregate({ _min: { created_at: true } })
	]);
	const known = await knownVersions(software.map((s) => s.id));
	const points = monthPoints(months, today);
	const measured: { at: Date; point: ReturnType<typeof measurePoint> }[] = [];
	for (const [i, at] of points.entries()) {
		const isNow = i === points.length - 1;
		const matrix = await getInstalledMatrix({ ...scope, asOf: isNow ? null : at });
		measured.push({ at, point: measurePoint(matrix, known, at) });
	}
	return buildTrends(measured, history._min.created_at);
}
