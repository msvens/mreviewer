<script lang="ts">
	import { enhance } from '$app/forms';
	import type { RunView } from '@mreviewer/core';
	import { tick } from 'svelte';
	import Section from '$lib/components/layout/Section.svelte';
	import StatusBadge from '$lib/components/overview/StatusBadge.svelte';
	import RunEvents from '$lib/components/runs/RunEvents.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import { duration, when } from '$lib/format';
	import { runTone } from '$lib/runs';

	let { data, form } = $props();

	/** The run as last polled; events accumulate separately as the stream grows. */
	let run = $state<Omit<RunView, 'events'>>(initial().run);
	let events = $state(initial().events);
	let stopping = $state(false);

	function initial() {
		const { events, ...rest } = data.run;
		return { run: rest, events };
	}

	const POLL_MS = 1500;

	$effect(() => {
		if (run.state !== 'running') return;
		let busy = false;
		const timer = setInterval(async () => {
			if (busy) return;
			busy = true;
			try {
				const res = await fetch(`/runs/${run.runId}/events?from=${run.next}`);
				if (!res.ok) return;
				const { events: more, ...rest } = (await res.json()) as RunView;
				const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 80;
				events.push(...more);
				run = rest;
				if (atBottom && more.length > 0) {
					await tick();
					window.scrollTo({ top: document.body.scrollHeight });
				}
			} finally {
				busy = false;
			}
		}, POLL_MS);
		return () => clearInterval(timer);
	});

	let result = $derived(events.findLast((e) => e.kind === 'result'));
	let toolCalls = $derived(events.filter((e) => e.kind === 'tool').length);
	let deniedCalls = $derived(events.filter((e) => e.kind === 'denied').length);
</script>

<div class="mb-6 flex flex-wrap items-center gap-3">
	<h1 class="text-2xl font-light">{run.label ?? 'Run'}</h1>
	<StatusBadge
		tone={runTone(run.state)}
		label={stopping && run.state === 'running' ? 'stopping…' : run.state}
	/>
	{#if run.stoppable && !stopping}
		<form
			method="POST"
			action="?/stop"
			class="ml-auto"
			use:enhance={() => {
				stopping = true;
				return ({ update }) => update({ reset: false, invalidateAll: false });
			}}
		>
			<Button type="submit" variant="outlined" color="error">Stop</Button>
		</form>
	{/if}
</div>

<Section title="Run">
	<dl class="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
		<dt class="text-gray-500 dark:text-gray-400">Started</dt>
		<dd>{when(run.startedAt)}</dd>
		<dt class="text-gray-500 dark:text-gray-400">Activity</dt>
		<dd>
			{toolCalls} tool call(s){#if deniedCalls}
				· <span class="text-red-700 dark:text-red-300">{deniedCalls} denied</span>{/if}{#if result}
				· {result.numTurns ?? '?'} turns · {duration(result.durationMs)}{/if}
		</dd>
		{#if run.draft}
			<dt class="text-gray-500 dark:text-gray-400">Draft</dt>
			<dd>
				<a href="/drafts/{run.draft}" class="text-blue-600 hover:underline dark:text-blue-400">
					{run.draft}
				</a>
				{#if run.post}<span class="text-gray-500 dark:text-gray-400"> · {run.post}</span>{/if}
			</dd>
		{/if}
		{#if run.detail}
			<dt class="text-gray-500 dark:text-gray-400">Result</dt>
			<dd>{run.detail}</dd>
		{/if}
		<dt class="text-gray-500 dark:text-gray-400">Run id</dt>
		<dd class="font-mono text-xs">{run.runId}</dd>
	</dl>
	{#if form?.stopError}
		<p class="mt-2 rounded bg-red-50 p-3 text-sm dark:bg-red-900/30" role="alert">
			{form.stopError}
		</p>
	{/if}
</Section>

{#if run.cliLog && (run.state === 'failed' || events.length === 0)}
	<Section title="Output">
		<pre
			class="overflow-x-auto rounded bg-gray-50 p-3 text-xs whitespace-pre-wrap dark:bg-gray-800">{run.cliLog}</pre>
	</Section>
{/if}

<Section title="Activity">
	{#if events.length === 0}
		<p class="text-sm text-gray-500 dark:text-gray-400">
			{run.state === 'running'
				? 'Preparing: fetching the PR, making the worktree, running checks…'
				: 'No agent activity recorded.'}
		</p>
	{:else}
		<RunEvents {events} />
	{/if}
</Section>
