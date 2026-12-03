<script lang="ts">
	import { onMount } from 'svelte';
	import './layout.css';
	import Navbar from '$lib/components/layout/Navbar.svelte';
	import { initTheme, theme } from '$lib/stores/theme.svelte';

	let { children } = $props();

	onMount(initTheme);

	// Apply the resolved theme to <html> (Tailwind class-based dark mode). Reruns on toggle and
	// on OS changes; the app.html script already set it before first paint.
	$effect(() => {
		document.documentElement.classList.toggle('dark', theme.resolved === 'dark');
	});
</script>

<svelte:head><title>mreviewer</title></svelte:head>

<div class="flex min-h-screen flex-col">
	<Navbar />
	<main class="mx-auto w-full max-w-6xl flex-grow px-4 py-8">
		{@render children()}
	</main>
</div>
