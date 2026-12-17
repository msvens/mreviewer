<script lang="ts">
	import type { RunEvent } from '@mreviewer/core';
	import Markdown from '$lib/components/ui/Markdown.svelte';
	import { duration } from '$lib/format';

	/** A run's activity. Everything here comes from the agent or the PR: text only, or Markdown. */
	let { events }: { events: RunEvent[] } = $props();
	/** Tool calls the permission settings refused: marked on the call instead of a separate line. */
	let denied = $derived(new Set(events.flatMap((e) => (e.kind === 'denied' ? [e.id] : []))));
	let shown = $derived(events.filter((e) => e.kind !== 'denied'));
</script>

<ol class="space-y-1.5 text-sm">
	{#each shown as event, i (i)}
		<li
			class={'sub' in event && event.sub
				? 'ml-6 border-l border-gray-200 pl-3 dark:border-gray-700'
				: ''}
		>
			{#if event.kind === 'init'}
				<span class="text-gray-500 dark:text-gray-400">
					Agent started{event.model ? ` (${event.model})` : ''}
				</span>
			{:else if event.kind === 'text'}
				<div class="rounded bg-gray-50 px-3 py-2 dark:bg-gray-800/60">
					<Markdown source={event.text} />
				</div>
			{:else if event.kind === 'tool'}
				<div class="flex min-w-0 gap-2">
					<span class="shrink-0 font-mono text-xs leading-5 text-blue-700 dark:text-blue-300">
						{event.name}
					</span>
					<span class="min-w-0 break-words text-gray-700 dark:text-gray-300">{event.summary}</span>
					{#if denied.has(event.id)}
						<span
							class="shrink-0 self-start rounded bg-red-100 px-1.5 text-xs font-medium text-red-800 dark:bg-red-900/40 dark:text-red-300"
							title="Refused by the agent's permission settings (agent/permissions.json)"
						>
							denied
						</span>
					{/if}
				</div>
				{#if event.detail}
					<pre
						class="mt-0.5 ml-12 overflow-x-auto text-xs whitespace-pre-wrap text-gray-500 dark:text-gray-400">{event.detail}</pre>
				{/if}
			{:else if event.kind === 'tool-error'}
				<div class="text-xs text-red-700 dark:text-red-300">✗ {event.text}</div>
			{:else if event.kind === 'subagent'}
				<div class="font-medium text-gray-600 dark:text-gray-300">
					Subagent: {event.description}
				</div>
			{:else if event.kind === 'result'}
				<div
					class={event.ok ? 'text-green-700 dark:text-green-300' : 'text-red-700 dark:text-red-300'}
				>
					Agent {event.ok ? 'finished' : `ended: ${event.subtype}`} · {event.numTurns ?? '?'} turns ·
					{duration(event.durationMs)}
				</div>
			{/if}
		</li>
	{/each}
</ol>
