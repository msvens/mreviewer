import { describe, expect, it } from 'vitest';
import { isActiveRoute } from './nav';

describe('isActiveRoute', () => {
	it('matches Overview only on /, other items on their subtree', () => {
		expect(isActiveRoute('/', '/')).toBe(true);
		expect(isActiveRoute('/drafts', '/')).toBe(false);
		expect(isActiveRoute('/drafts/x.md', '/drafts')).toBe(true);
		expect(isActiveRoute('/draftsy', '/drafts')).toBe(false);
	});
});
