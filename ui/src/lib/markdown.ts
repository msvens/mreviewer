import { Marked, type Tokens } from 'marked';

/**
 * Markdown for text that comes from PRs and from the agent (drafts, notes, conventions), which
 * is untrusted. GitHub-flavoured, with three rules on top of marked's own escaping:
 *
 * - raw HTML in the source is shown as text, never as markup;
 * - links keep only http(s) and #anchor targets (no javascript:, data:, file:);
 * - images are not loaded, only named, so a draft cannot make the browser fetch a URL.
 */

const escape = (s: string) =>
	s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');

const safeHref = (href: string) => /^https?:\/\//i.test(href) || href.startsWith('#');

const md = new Marked({
	gfm: true,
	renderer: {
		html({ text }: Tokens.HTML | Tokens.Tag) {
			return escape(text);
		},
		link({ href, title, tokens }: Tokens.Link) {
			const text = this.parser.parseInline(tokens);
			if (!safeHref(href)) return text;
			const t = title ? ` title="${escape(title)}"` : '';
			return `<a href="${escape(href)}"${t} rel="noopener noreferrer">${text}</a>`;
		},
		image({ text }: Tokens.Image) {
			return `[image: ${escape(text)}]`;
		}
	}
});

export function renderMarkdown(source: string): string {
	return md.parse(source, { async: false });
}
