<script lang="ts">
	import { enhance } from '$app/forms';
	import Section from '$lib/components/layout/Section.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Markdown from '$lib/components/ui/Markdown.svelte';

	let { data, form } = $props();

	/** A rule's shape for this conflict's topic: what to flag, where, how strongly, exceptions. */
	const example = (topic: string) =>
		`e.g. ${topic}: flag <what> in code the PR adds or changes, one finding each (or: as a nit). ` +
		`Fine when <exception>.`;
</script>

<h1 class="mb-2 text-2xl font-light">Conventions</h1>
<p class="mb-6 text-sm text-gray-500 dark:text-gray-400">
	Approved rules in <code>config/</code>. A review gets <code>general.md</code> and the file for its repo's
	stack. New versions arrive as proposals.
</p>

{#if data.conflicts.approved.length > 0 || data.conflicts.pending.length > 0}
	<Section title="Conflicts to decide">
		<p class="mb-4 text-sm text-gray-500 dark:text-gray-400">
			Your repos disagree here. Until you decide, reviews flag neither side. A decision becomes a
			rule under <em>Decided</em> in that file, and later bootstrap runs keep it.
		</p>
		<ul class="space-y-6">
			{#each data.conflicts.approved as c (c.file + c.raw)}
				<li class="rounded border border-yellow-300 p-4 dark:border-yellow-700">
					<div class="mb-2 text-xs text-gray-500 dark:text-gray-400">{c.file}</div>
					<Markdown source={c.text} />
					<form method="POST" action="?/resolve" use:enhance class="mt-3 space-y-2">
						<input type="hidden" name="file" value={c.file} />
						<input type="hidden" name="raw" value={c.raw} />
						<label class="block text-sm">
							<span class="text-gray-600 dark:text-gray-300">
								Your rule. Be specific: what to flag (which forms), only what the PR adds or also
								existing code, and how strongly (a finding, or a nit that may be cut).
							</span>
							<textarea
								name="rule"
								rows="5"
								class="mt-1 w-full rounded border border-gray-300 bg-white p-2 text-sm dark:border-gray-600 dark:bg-gray-900"
								placeholder={example(c.topic)}
								>{form?.raw === c.raw ? (form.rule ?? '') : ''}</textarea
							>
						</label>
						{#if form?.raw === c.raw && form.error}
							<p class="text-sm text-red-600 dark:text-red-400" role="alert">{form.error}</p>
						{/if}
						<div class="flex flex-wrap gap-2">
							<Button type="submit" name="kind" value="rule" color="primary">Make it a rule</Button>
							<Button type="submit" name="kind" value="either" variant="outlined">
								Either is fine
							</Button>
						</div>
					</form>
				</li>
			{/each}
			{#each data.conflicts.pending as c (c.proposal + c.file + c.raw)}
				<li class="rounded border border-gray-200 p-4 dark:border-gray-700">
					<div class="mb-2 text-xs text-gray-500 dark:text-gray-400">
						{c.file} in proposal
						<a
							href="/proposals/{c.proposal}"
							class="text-blue-600 hover:underline dark:text-blue-400"
						>
							{c.proposal}
						</a>: approve the file to decide it here
					</div>
					<Markdown source={c.text} />
				</li>
			{/each}
		</ul>
	</Section>
{/if}

{#if data.files.length === 0}
	<p class="text-sm text-gray-500 dark:text-gray-400">
		None yet: <code>mreviewer bootstrap --stack &lt;stack&gt;</code>, then approve the proposal.
	</p>
{:else}
	<nav class="mb-6 flex flex-wrap gap-3 text-sm" aria-label="Files">
		{#each data.files as f (f.path)}
			<a href="#{f.path}" class="text-blue-600 hover:underline dark:text-blue-400">{f.path}</a>
		{/each}
	</nav>
	{#each data.files as f (f.path)}
		<div id={f.path} class="scroll-mt-20">
			<Section title={f.path}>
				<Markdown source={f.text} />
			</Section>
		</div>
	{/each}
{/if}
