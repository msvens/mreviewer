<script lang="ts">
	import { enhance } from '$app/forms';
	import Section from '$lib/components/layout/Section.svelte';
	import StatusBadge from '$lib/components/overview/StatusBadge.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Markdown from '$lib/components/ui/Markdown.svelte';

	let { data, form } = $props();

	let editing = $state(false);
	let source = $state(false);
	let posting = $state(false);
	// Drafts contain text from PRs (untrusted): always shown as text, never as HTML.
	const pre = 'overflow-x-auto rounded bg-gray-50 p-4 text-sm whitespace-pre-wrap dark:bg-gray-900';
</script>

<svelte:head><title>{data.draft.name} · mreviewer</title></svelte:head>

<div class="mb-6 flex flex-wrap items-center gap-3">
	<h1 class="text-2xl font-light">{data.draft.name}</h1>
	{#if data.draft.posted}
		<StatusBadge tone="ok" label="posted" />
		<a
			href={data.draft.posted.url}
			class="text-sm text-blue-600 hover:underline dark:text-blue-400"
		>
			view on GitHub
		</a>
	{/if}
	{#if data.ref}
		<form method="POST" action="?/review" use:enhance class="ml-auto">
			<input type="hidden" name="ref" value={data.ref} />
			<Button type="submit" variant="outlined">Review again</Button>
		</form>
	{/if}
</div>

{#if form?.reviewError}
	<p class="mb-4 rounded bg-red-50 p-3 text-sm dark:bg-red-900/30" role="alert">
		{form.reviewError}
	</p>
{/if}

{#if form?.postedUrl}
	<p class="mb-4 rounded bg-green-50 p-3 text-sm dark:bg-green-900/30" role="status">
		Posted: <a href={form.postedUrl} class="underline">{form.postedUrl}</a>
	</p>
{/if}
{#if form?.postError}
	<p class="mb-4 rounded bg-red-50 p-3 text-sm dark:bg-red-900/30" role="alert">{form.postError}</p>
{/if}

<Section title="Draft">
	{#if editing}
		<form
			method="POST"
			action="?/save"
			use:enhance={() =>
				async ({ result, update }) => {
					await update({ reset: false });
					if (result.type === 'success') editing = false;
				}}
		>
			<label for="text" class="sr-only">Draft text</label>
			<textarea
				id="text"
				name="text"
				rows="24"
				class="w-full rounded border border-gray-300 bg-white p-3 font-mono text-sm dark:border-gray-600 dark:bg-gray-900"
				>{form?.text ?? data.draft.text}</textarea
			>
			{#if form?.saveError}
				<p class="mt-2 text-sm text-red-600 dark:text-red-400" role="alert">{form.saveError}</p>
			{/if}
			<div class="mt-2 flex gap-2">
				<Button type="submit" color="primary">Save</Button>
				<Button type="button" variant="text" onclick={() => (editing = false)}>Cancel</Button>
			</div>
		</form>
	{:else}
		{#if source}
			<pre class={pre}>{data.draft.text}</pre>
		{:else}
			<Markdown source={data.draft.text} />
		{/if}
		<div class="mt-2 flex gap-2">
			<Button variant="text" onclick={() => (source = !source)}>
				{source ? 'Rendered' : 'Source'}
			</Button>
			{#if !data.draft.posted}
				<Button variant="outlined" onclick={() => (editing = true)}>Edit</Button>
				<Button variant="outlined" href="?preview=1">Preview on GitHub</Button>
			{/if}
		</div>
	{/if}
</Section>

{#if data.previewError}
	<Section title="Preview">
		<p class="rounded bg-yellow-50 p-3 text-sm dark:bg-yellow-900/30" role="alert">
			{data.previewError}
		</p>
		{#if /new commits/.test(data.previewError)}
			<div class="mt-2">
				<Button variant="outlined" href="?preview=1&stale=1">Preview on the reviewed commit</Button>
			</div>
		{/if}
	</Section>
{:else if data.preview}
	<Section title="Preview: what will be posted">
		{#if data.preview.stale}
			<p class="mb-2 text-sm text-yellow-700 dark:text-yellow-400">
				The PR has new commits; comments go on the reviewed commit.
			</p>
		{/if}
		<div class="rounded border border-gray-200 p-4 dark:border-gray-700">
			<Markdown source={data.preview.body} />
		</div>
		{#each data.preview.comments as c, i (i)}
			<h3 class="mt-4 mb-1 text-sm font-medium">Inline: {c.where}</h3>
			<div class="rounded border border-gray-200 p-4 dark:border-gray-700">
				<Markdown source={c.body} />
			</div>
		{/each}
		{#each data.preview.bodyOnly as b, i (i)}
			<p class="mt-2 text-sm text-gray-500 dark:text-gray-400">Body only: {b}</p>
		{/each}
		<form
			method="POST"
			action="?/post"
			class="mt-4"
			use:enhance={() => {
				posting = true;
				return async ({ update }) => {
					await update();
					posting = false;
				};
			}}
		>
			<input type="hidden" name="allowStale" value={data.preview.allowStale ? '1' : '0'} />
			<Button type="submit" color="primary" disabled={posting}>
				{posting ? 'Posting…' : 'Post as a Comment review'}
			</Button>
		</form>
	</Section>
{/if}

{#if data.draft.notes}
	<Section title="Reviewer's notes">
		<Markdown source={data.draft.notes} />
	</Section>
{/if}
