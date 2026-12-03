<script lang="ts">
	import { page } from '$app/state';
	import { Icon, Moon, Sun } from 'svelte-hero-icons';
	import { theme } from '$lib/stores/theme.svelte';
	import IconButton from '../ui/IconButton.svelte';
	import { isActiveRoute, navigation } from './nav';
</script>

<nav
	class="sticky top-0 z-50 border-b border-gray-200 bg-white dark:border-gray-700 dark:bg-dark-bg"
>
	<div class="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
		<a
			href="/"
			class="text-base font-light tracking-widest text-gray-900 uppercase dark:text-white"
		>
			mreviewer
		</a>
		<div class="flex items-center gap-1">
			{#each navigation as item (item.name)}
				{@const active = isActiveRoute(page.url.pathname, item.href)}
				<a
					href={item.href}
					aria-current={active ? 'page' : undefined}
					class="flex items-center gap-2 rounded px-3 py-2 text-sm transition-colors {active
						? 'text-gray-900 dark:text-white'
						: 'text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-white'}"
				>
					<Icon src={item.icon} class="h-5 w-5" aria-hidden="true" />
					<span class="hidden sm:inline">{item.name}</span>
				</a>
			{/each}
			<IconButton
				icon={theme.resolved === 'dark' ? Sun : Moon}
				onclick={() => theme.toggle()}
				title={theme.resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
				class="text-gray-500 dark:text-gray-400"
			/>
		</div>
	</div>
</nav>
