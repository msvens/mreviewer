<script lang="ts">
	import StatusBadge from '$lib/components/overview/StatusBadge.svelte';
	import { duration, when } from '$lib/format';
	import type { RunRecord } from '$lib/server/instance';

	let { runs }: { runs: RunRecord[] } = $props();
</script>

{#if runs.length === 0}
	<p class="text-sm text-gray-500 dark:text-gray-400">No runs yet.</p>
{:else}
	<table class="w-full text-left text-sm">
		<thead class="text-gray-500 dark:text-gray-400">
			<tr>
				<th class="py-1 font-normal">Started</th>
				<th class="font-normal">Run</th>
				<th class="font-normal">Result</th>
				<th class="font-normal">Turns</th>
				<th class="font-normal">Time</th>
			</tr>
		</thead>
		<tbody class="divide-y divide-gray-200 dark:divide-gray-700">
			{#each runs as run (run.runId)}
				<tr>
					<td class="py-1.5 whitespace-nowrap">{when(run.at)}</td>
					<td><a href="/runs/{run.runId}" class="hover:underline">{run.label}</a></td>
					<td><StatusBadge tone={run.ok ? 'ok' : 'error'} label={run.detail} /></td>
					<td>{run.numTurns ?? ''}</td>
					<td>{duration(run.durationMs)}</td>
				</tr>
			{/each}
		</tbody>
	</table>
{/if}
