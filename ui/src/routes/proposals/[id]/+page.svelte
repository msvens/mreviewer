<script lang="ts">
	import { enhance } from '$app/forms';
	import Section from '$lib/components/layout/Section.svelte';
	import StatusBadge from '$lib/components/overview/StatusBadge.svelte';
	import DiffView from '$lib/components/proposals/DiffView.svelte';
	import Button from '$lib/components/ui/Button.svelte';

	let { data, form } = $props();

	let p = $derived(data.proposal);
	let decided = $derived(p.status === 'approved' || p.status === 'rejected');
	let pending = $derived(data.diffs.filter((d) => d.status === 'pending'));
</script>

<svelte:head><title>{p.kind} {p.subject} · mreviewer</title></svelte:head>

<div class="mb-2 flex flex-wrap items-center gap-3">
	<h1 class="text-2xl font-light">{p.kind} {p.subject}</h1>
	<StatusBadge
		tone={p.status === 'approved' ? 'ok' : p.status === 'rejected' ? 'neutral' : 'warn'}
		label={p.status}
	/>
</div>
<p class="mb-6 text-sm text-gray-500 dark:text-gray-400">{p.id}</p>

{#if form?.error}
	<p class="mb-4 rounded bg-red-50 p-3 text-sm dark:bg-red-900/30" role="alert">{form.error}</p>
{/if}
{#if form?.applied}
	<p class="mb-4 rounded bg-green-50 p-3 text-sm dark:bg-green-900/30" role="status">
		Applied: {form.applied.join(', ')}
	</p>
{/if}

{#if !decided && pending.length > 0}
	<div class="mb-8 flex flex-wrap gap-2">
		<form method="POST" action="?/approve" use:enhance>
			<Button type="submit" color="primary">Approve all pending</Button>
		</form>
		<form method="POST" action="?/reject" use:enhance>
			<Button type="submit" color="error" variant="outlined">Reject</Button>
		</form>
	</div>
{/if}

{#each p.ignored as f (f.path)}
	<p class="mb-2 text-sm text-yellow-700 dark:text-yellow-400">Ignored {f.path}: {f.reason}</p>
{/each}

{#each data.diffs as d (d.path)}
	<Section title="{d.path} → {d.target}">
		<div class="mb-2 flex items-center gap-3">
			<StatusBadge tone={d.status === 'approved' ? 'ok' : 'warn'} label={d.status} />
			<span class="text-xs text-gray-500 dark:text-gray-400">
				{d.action === 'merge' ? 'merged into config.yaml' : 'replaces the file'}
			</span>
			{#if d.status === 'pending' && !decided}
				<form method="POST" action="?/approve" use:enhance>
					<input type="hidden" name="file" value={d.path} />
					<Button type="submit" variant="outlined" color="primary">Approve this file</Button>
				</form>
			{/if}
		</div>
		{#if d.diff}
			<DiffView diff={d.diff} />
		{:else}
			<p class="text-sm text-gray-500 dark:text-gray-400">No change.</p>
		{/if}
	</Section>
{/each}

{#if data.notes}
	<Section title="Agent's notes">
		<pre
			class="overflow-x-auto rounded bg-gray-50 p-4 text-sm whitespace-pre-wrap dark:bg-gray-900">{data.notes}</pre>
	</Section>
{/if}
