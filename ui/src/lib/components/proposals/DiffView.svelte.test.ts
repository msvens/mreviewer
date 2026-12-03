import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import DiffView from './DiffView.svelte';

describe('DiffView', () => {
	it('colours added and removed lines and never renders HTML', () => {
		render(DiffView, {
			props: { diff: '--- a\n+++ b\n@@ -1 +1 @@\n-old rule\n+<img src=x onerror=alert(1)>\n' }
		});
		expect(screen.getByText('-old rule').className).toContain('bg-red-50');
		const added = screen.getByText('+<img src=x onerror=alert(1)>');
		expect(added.className).toContain('bg-green-50');
		expect(document.querySelector('img')).toBeNull();
	});
});
