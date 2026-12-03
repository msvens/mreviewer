<script lang="ts">
	import type { Snippet } from 'svelte';

	interface SectionProps {
		title?: string;
		children: Snippet;
		class?: string;
	}

	let { title, children, class: cls = '' }: SectionProps = $props();
</script>

<section class="mb-8 w-full {cls}">
	{#if title}
		<h2 class="mb-3 text-sm font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
			{title}
		</h2>
	{/if}
	{@render children()}
</section>
