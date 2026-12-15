<script lang="ts">
	import Section from '$lib/components/layout/Section.svelte';
	import Markdown from '$lib/components/ui/Markdown.svelte';

	let { data } = $props();
</script>

<h1 class="mb-2 text-2xl font-light">Conventions</h1>
<p class="mb-6 text-sm text-gray-500 dark:text-gray-400">
	Approved rules in <code>config/</code>. A review gets <code>general.md</code> and the file for its repo's
	stack. New versions arrive as proposals.
</p>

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
