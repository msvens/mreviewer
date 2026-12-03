<script lang="ts">
	interface DiffViewProps {
		/** A unified diff (diff -u output). */
		diff: string;
	}

	let { diff }: DiffViewProps = $props();

	type Kind = 'add' | 'del' | 'hunk' | 'meta' | 'same';
	const kindOf = (line: string): Kind =>
		line.startsWith('+++') || line.startsWith('---')
			? 'meta'
			: line.startsWith('@@')
				? 'hunk'
				: line.startsWith('+')
					? 'add'
					: line.startsWith('-')
						? 'del'
						: 'same';

	// Written out so Tailwind's scanner sees every class.
	const styles: Record<Kind, string> = {
		add: 'bg-green-50 text-green-900 dark:bg-green-900/30 dark:text-green-200',
		del: 'bg-red-50 text-red-900 dark:bg-red-900/30 dark:text-red-200',
		hunk: 'text-blue-700 dark:text-blue-300',
		meta: 'text-gray-500 dark:text-gray-400',
		same: ''
	};

	let lines = $derived(diff.trimEnd().split('\n'));
</script>

<!-- Text from the agent and from repos: rendered as text, never as HTML. -->
<pre class="overflow-x-auto rounded bg-gray-50 py-2 text-xs dark:bg-gray-900"><code
		>{#each lines as line, i (i)}<span class="block px-3 whitespace-pre-wrap {styles[kindOf(line)]}"
				>{line || ' '}</span
			>{/each}</code
	></pre>
