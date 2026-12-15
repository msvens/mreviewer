import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown';

describe('renderMarkdown', () => {
	it('renders GitHub-flavoured markdown', () => {
		const html = renderMarkdown(
			'## Findings\n\n- **[nit]** `a.ts:1`\n\n| a | b |\n| - | - |\n| 1 | 2 |'
		);
		expect(html).toContain('<h2>Findings</h2>');
		expect(html).toContain('<strong>[nit]</strong>');
		expect(html).toContain('<code>a.ts:1</code>');
		expect(html).toContain('<table>');
	});

	it('shows raw HTML as text', () => {
		const html = renderMarkdown(
			'<script>alert(1)</script>\n\nok <img src=x onerror=alert(1)> done'
		);
		expect(html).not.toMatch(/<script|<img/i);
		expect(html).toContain('&lt;script&gt;');
		expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
	});

	it('keeps only http(s) and anchor links, and never loads images', () => {
		const html = renderMarkdown(
			'[gh](https://github.com/o/r/pull/1) [x](javascript:alert(1)) [y](data:text/html,hi) [z](#f) ![pixel](https://evil.example/t.png)'
		);
		expect(html).toContain(
			'<a href="https://github.com/o/r/pull/1" rel="noopener noreferrer">gh</a>'
		);
		expect(html).toContain('<a href="#f" rel="noopener noreferrer">z</a>');
		expect(html).not.toMatch(/javascript:|data:text|<img/);
		expect(html).toContain('[image: pixel]');
	});
});
