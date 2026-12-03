<script lang="ts">
	import StatusBadge from '$lib/components/overview/StatusBadge.svelte';
	import { when } from '$lib/format';

	let { data } = $props();
</script>

<h1 class="mb-6 text-2xl font-light">Drafts</h1>

{#if data.drafts.length === 0}
	<p class="text-sm text-gray-500 dark:text-gray-400">No drafts yet.</p>
{:else}
	<ul class="divide-y divide-gray-200 text-sm dark:divide-gray-700">
		{#each data.drafts as draft (draft.name)}
			<li class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
				<a href="/drafts/{draft.name}" class="font-medium hover:underline">
					{draft.ref ?? draft.name}
				</a>
				<span>{draft.title ?? ''}</span>
				<span class="text-gray-500 dark:text-gray-400">
					{draft.findings} finding(s) · {when(draft.modifiedAt)}
				</span>
				{#if draft.posted}
					<StatusBadge tone="ok" label="posted" />
				{:else if draft.error}
					<StatusBadge tone="error" label="unreadable" />
				{:else}
					<StatusBadge tone="warn" label="not posted" />
				{/if}
			</li>
		{/each}
	</ul>
{/if}
