<script lang="ts">
	import StatusBadge from '$lib/components/overview/StatusBadge.svelte';
	import { when } from '$lib/format';

	let { data } = $props();

	const tone = (status: string) =>
		status === 'approved' ? 'ok' : status === 'rejected' ? 'neutral' : 'warn';
</script>

<h1 class="mb-6 text-2xl font-light">Proposals</h1>

{#if data.proposals.length === 0}
	<p class="text-sm text-gray-500 dark:text-gray-400">
		No proposals. <code>mreviewer bootstrap --stack &lt;stack&gt;</code> drafts conventions.
	</p>
{:else}
	<ul class="divide-y divide-gray-200 text-sm dark:divide-gray-700">
		{#each data.proposals as p (p.id)}
			<li class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
				<a href="/proposals/{p.id}" class="font-medium hover:underline">{p.kind} {p.subject}</a>
				<StatusBadge tone={tone(p.status)} label={p.status} />
				<span class="text-gray-500 dark:text-gray-400">
					{when(p.createdAt)} · {p.files.map((f) => f.path).join(', ')}
				</span>
			</li>
		{/each}
	</ul>
{/if}
