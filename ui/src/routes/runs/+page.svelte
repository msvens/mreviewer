<script lang="ts">
	import Section from '$lib/components/layout/Section.svelte';
	import RunsTable from '$lib/components/runs/RunsTable.svelte';
	import { when } from '$lib/format';

	let { data } = $props();
</script>

<svelte:head><title>Runs · mreviewer</title></svelte:head>

<h1 class="mb-6 text-2xl font-light">Runs</h1>

{#if data.current}
	<Section title="Running now">
		<p class="text-sm">
			{data.current.label} since {when(data.current.startedAt)}
			{#if data.current.runId}
				· <a
					href="/runs/{data.current.runId}"
					class="text-blue-600 hover:underline dark:text-blue-400"
				>
					follow live
				</a>
			{/if}
		</p>
	</Section>
{/if}

<Section title="Finished">
	<RunsTable runs={data.runs} />
</Section>
