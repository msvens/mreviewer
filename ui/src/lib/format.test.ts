import { describe, expect, it } from 'vitest';
import { duration, when } from './format';

describe('format', () => {
	it('formats local times and durations', () => {
		expect(when(undefined)).toBe('never');
		expect(when(new Date(2026, 11, 3, 9, 5).toISOString())).toBe('2026-12-03 09:05');
		expect(duration(95_000)).toBe('1m 35s');
		expect(duration(4_000)).toBe('4s');
		expect(duration(undefined)).toBe('');
	});
});
