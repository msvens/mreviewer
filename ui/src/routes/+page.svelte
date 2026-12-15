<script lang="ts">
	import { enhance } from '$app/forms';
	import Section from '$lib/components/layout/Section.svelte';
	import StatusBadge from '$lib/components/overview/StatusBadge.svelte';
	import { duration, when } from '$lib/format';

	let { data, form } = $props();

	let scheduler = $derived.by(() => {
		const s = data.status;
		if (data.scheduler === 'ui')
			return { tone: 'neutral' as const, label: 'scheduler: ui (not yet)' };
		if (!s?.installed) return { tone: 'warn' as const, label: 'launchd job not installed' };
		if (!s.loaded || s.missingPrograms.length > 0)
			return { tone: 'error' as const, label: 'launchd job broken: reinstall' };
		return { tone: 'ok' as const, label: 'launchd job running' };
	});
	let failed = $derived(Object.entries(data.reviewed).filter(([, e]) => e.status === 'failed'));
</script>

<h1 class="mb-6 text-2xl font-light">Overview</h1>

<Section title="Status">
	<div class="flex flex-wrap items-center gap-3 text-sm">
		<StatusBadge tone={scheduler.tone} label={scheduler.label} />
		<span>Last poll: {when(data.poll.lastPollAt)}</span>
		{#if data.poll.pausedUntil}
			<StatusBadge tone="warn" label="paused until {when(data.poll.pausedUntil)}" />
		{/if}
		<a href="/drafts" class="text-blue-600 hover:underline dark:text-blue-400">
			{data.draftsToPost} draft(s) to post
		</a>
		<a href="/proposals" class="text-blue-600 hover:underline dark:text-blue-400">
			{data.pendingProposals} proposal(s) to decide
		</a>
	</div>
	{#if scheduler.tone !== 'ok' && data.scheduler === 'launchd'}
		<p class="mt-2 text-sm text-gray-500 dark:text-gray-400">
			Run <code>mreviewer scheduler install</code> to poll automatically.
		</p>
	{/if}
</Section>

<Section title="Queue">
	{#if data.queue.length === 0}
		<p class="text-sm text-gray-500 dark:text-gray-400">Nothing waiting.</p>
	{:else}
		<ul class="divide-y divide-gray-200 text-sm dark:divide-gray-700">
			{#each data.queue as item (item.ref)}
				<li class="flex flex-wrap items-baseline gap-x-3 py-2">
					<a href={item.url} class="font-medium hover:underline">{item.ref}</a>
					<span>{item.title}</span>
					<span class="text-gray-500 dark:text-gray-400">
						{item.headSha.slice(0, 7)} · not before {when(item.notBefore)}
					</span>
					{#if item.attempts > 0}
						<StatusBadge tone="warn" label="retry {item.attempts + 1}: {item.lastError}" />
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
	{#each failed as [ref, entry] (ref)}
		<p class="mt-2 text-sm">
			<StatusBadge tone="error" label="failed" />
			{ref}
			{entry.headSha.slice(0, 7)}: {entry.error} (retry with <code>mreviewer review {ref}</code>)
		</p>
	{/each}
</Section>

<Section title="Recent runs">
	{#if data.runs.length === 0}
		<p class="text-sm text-gray-500 dark:text-gray-400">No runs yet.</p>
	{:else}
		<table class="w-full text-left text-sm">
			<thead class="text-gray-500 dark:text-gray-400">
				<tr>
					<th class="py-1 font-normal">Started</th><th class="font-normal">Run</th><th
						class="font-normal"
					>
						Result
					</th><th class="font-normal">Turns</th><th class="font-normal">Time</th>
				</tr>
			</thead>
			<tbody class="divide-y divide-gray-200 dark:divide-gray-700">
				{#each data.runs as run (run.runId)}
					<tr>
						<td class="py-1.5 whitespace-nowrap">{when(run.at)}</td>
						<td>{run.label}</td>
						<td><StatusBadge tone={run.ok ? 'ok' : 'error'} label={run.detail} /></td>
						<td>{run.numTurns ?? ''}</td>
						<td>{duration(run.durationMs)}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
</Section>

<Section title="Repos">
	{#if form?.error}
		<p class="mb-2 rounded bg-red-50 p-3 text-sm dark:bg-red-900/30" role="alert">{form.error}</p>
	{/if}
	<ul class="divide-y divide-gray-200 text-sm dark:divide-gray-700">
		{#each data.repos as repo (repo.name)}
			<li class="flex flex-wrap items-center gap-2 py-2">
				<span class="font-medium">{repo.name}</span>
				<span class="text-gray-500 dark:text-gray-400">{repo.stack} · {repo.role}</span>
				{#if repo.paused}<StatusBadge tone="warn" label="paused" />{/if}
				{#if repo.runChecks}<StatusBadge tone="neutral" label="checks" />{/if}
				{#if repo.autoPost}<StatusBadge tone="neutral" label="auto-post" />{/if}
				<form method="POST" action="?/pause" use:enhance class="ml-auto">
					<input type="hidden" name="repo" value={repo.name} />
					<input type="hidden" name="paused" value={repo.paused ? 'false' : 'true'} />
					<button
						type="submit"
						class="rounded px-2 py-1 text-xs text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-white"
					>
						{repo.paused ? 'Resume polling' : 'Pause polling'}
					</button>
				</form>
			</li>
		{/each}
	</ul>
</Section>
