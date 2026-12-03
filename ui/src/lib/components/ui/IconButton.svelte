<script lang="ts">
	import { Icon, type IconSource } from 'svelte-hero-icons';

	interface IconButtonProps {
		icon: IconSource;
		onclick?: () => void;
		/** Accessible name and native tooltip. The icon alone would leave the button unnamed. */
		title: string;
		class?: string;
	}

	let { icon, onclick, title, class: cls = '' }: IconButtonProps = $props();
</script>

<button
	type="button"
	{onclick}
	{title}
	aria-label={title}
	class="flex h-10 w-10 items-center justify-center rounded-full transition-all duration-150 hover:bg-gray-100 active:scale-90 dark:hover:bg-gray-800 {cls}"
>
	<Icon src={icon} class="h-6 w-6" />
</button>
