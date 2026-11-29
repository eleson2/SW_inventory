<script lang="ts">
	import type { PageData } from './$types';
	import { page } from '$app/state';
	import PageHeader from '#lib/components/common/PageHeader.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import ReportFilters from '#lib/components/reports/ReportFilters.svelte';
	import { isoDate } from '#lib/utils/date-format.ts';

	let { data }: { data: PageData } = $props();

	const groups = $derived(data.groups);
	const exportUrl = $derived(`/reports/software-by-customer/export${page.url.search}`);
	const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
	/** R1 for this customer's LPARs */
	const matrixUrl = (customerId: string) => {
		const params = new URLSearchParams(page.url.search);
		params.delete('customer');
		params.delete('lpar');
		params.set('customer', customerId);
		return `/reports/installed?${params}`;
	};
</script>

<svelte:head>
	<title>Software by customer · Reports</title>
</svelte:head>

<div class="space-y-4">
	<PageHeader title="Software by customer" description="Per customer: every installed product and version/PTF level, with the LPARs running it">
		{#snippet actions()}
			<span class="print:hidden flex gap-2">
				<Button href="/reports" variant="outline">All reports</Button>
				<Button href={exportUrl} variant="outline" disabled={groups.length === 0}>CSV</Button>
				<Button variant="outline" onclick={() => window.print()}>Print</Button>
			</span>
		{/snippet}
	</PageHeader>

	<Card class="p-4 print:border-0 print:p-0 print:shadow-none">
		<ReportFilters asOf options={data.options} scope={data.scope} />
	</Card>

	{#if groups.length === 0}
		<Card class="p-6 text-sm text-muted-foreground">No installed software matches the filters.</Card>
	{:else}
		{#each groups as g (g.customer.id)}
			<section class="space-y-2 break-inside-avoid-page">
				<div class="flex flex-wrap items-baseline gap-x-3">
					<h2 class="text-lg font-semibold">{g.customer.name}</h2>
					<span class="text-sm text-muted-foreground">
						{g.customer.code} · {plural(g.lparCount, 'LPAR')} · {plural(g.productCount, 'product')}
					</span>
					<a href={matrixUrl(g.customer.id)} class="text-sm text-primary hover:underline print:hidden">Compare with packages (R1)</a>
				</div>
				<div class="overflow-auto rounded-md border print:overflow-visible">
					<table class="w-full text-sm">
						<thead class="text-left">
							<tr class="border-b">
								<th class="px-3 py-2">Vendor</th>
								<th class="px-3 py-2">Product</th>
								<th class="px-3 py-2">Version</th>
								<th class="px-3 py-2">PTF level</th>
								<th class="px-3 py-2">Released</th>
								<th class="px-3 py-2 text-right">LPARs</th>
								<th class="px-3 py-2">Running on</th>
								<th class="px-3 py-2">Last installed</th>
							</tr>
						</thead>
						<tbody>
							{#each g.rows as r (`${r.software.id}|${r.version}|${r.ptf ?? ''}`)}
								<tr class="border-b">
									<td class="px-3 py-1.5">{r.software.vendor.name}</td>
									<td class="px-3 py-1.5 font-medium">{r.software.name}</td>
									<td class="px-3 py-1.5 font-mono">{r.version}</td>
									<td class="px-3 py-1.5 font-mono">{r.ptf ?? ''}</td>
									<td class="px-3 py-1.5 whitespace-nowrap">{isoDate(r.releaseDate)}</td>
									<td class="px-3 py-1.5 text-right tabular-nums">{r.lpars.length}</td>
									<td class="px-3 py-1.5">
										{r.lpars.join(', ')}
										{#if r.rolledBack}
											<span class="ml-1 rounded bg-amber-100 px-1.5 text-xs text-amber-900">rolled back on {r.rolledBack}</span>
										{/if}
									</td>
									<td class="px-3 py-1.5 whitespace-nowrap">{isoDate(r.latestInstall)}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</section>
		{/each}
	{/if}
</div>
