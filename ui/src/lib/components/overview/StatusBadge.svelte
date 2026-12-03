<script lang="ts">
	type Tone = 'ok' | 'warn' | 'error' | 'neutral';

	interface StatusBadgeProps {
		tone: Tone;
		label: string;
	}

	let { tone, label }: StatusBadgeProps = $props();

	// Written out so Tailwind's scanner sees every class.
	const tones: Record<Tone, string> = {
		ok: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
		warn: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300',
		error: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
		neutral: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300'
	};
</script>

<span class="inline-block rounded px-2 py-0.5 text-xs font-medium {tones[tone]}">{label}</span>
