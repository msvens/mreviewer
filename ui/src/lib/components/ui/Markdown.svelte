<script lang="ts">
	import { renderMarkdown } from '$lib/markdown';

	interface MarkdownProps {
		/** Untrusted markdown (drafts, notes, conventions): renderMarkdown makes it safe. */
		source: string;
	}

	let { source }: MarkdownProps = $props();
	let html = $derived(renderMarkdown(source));
</script>

<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown escapes raw HTML and unsafe links -->
<div class="markdown">{@html html}</div>
