import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import StatusBadge from './StatusBadge.svelte';

describe('StatusBadge', () => {
	it('shows its label with the tone colour', () => {
		render(StatusBadge, { props: { tone: 'error', label: 'failed' } });
		expect(screen.getByText('failed').className).toContain('bg-red-100');
	});
});
