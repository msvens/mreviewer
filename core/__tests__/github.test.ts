import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	type GitHub,
	looksAutomated,
	toPrComments,
	toPrDetails,
	toPrFiles,
	toReviewComments,
	toReviews
} from '../src/github.ts';
import { writeGitHubContext } from '../src/prefetch.ts';

/** A trimmed `gh pr view --json …` response. */
const ghJson = {
	number: 33,
	title: 'Return groupsToday',
	url: 'https://github.com/o/r/pull/33',
	state: 'MERGED',
	isDraft: false,
	author: { login: 'msvens' },
	baseRefName: 'main',
	baseRefOid: 'b'.repeat(40),
	headRefName: 'feat',
	headRefOid: 'h'.repeat(40),
	labels: [{ name: 'feature' }],
	files: [{ path: 'src/a.ts', additions: 3, deletions: 1 }],
	commits: [{ oid: 'c'.repeat(40), messageHeadline: 'Return groupsToday', messageBody: 'Details' }],
	closingIssuesReferences: [
		{ number: 12, repository: { name: 'other', owner: { login: 'x' } } },
		{ number: 13 }
	],
	body: 'The description',
	comments: [{ author: { login: 'bot' }, body: 'hi', createdAt: '2026-11-01' }],
	reviews: [{ author: { login: 'r' }, body: 'lgtm', state: 'APPROVED', submittedAt: '2026-11-02' }],
	statusCheckRollup: [
		{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' },
		{ context: 'legacy', state: 'SUCCESS' }
	]
};

describe('toPrDetails', () => {
	it('maps gh JSON, defaulting cross-repo issue refs to the PR repo', () => {
		const pr = toPrDetails(ghJson, { owner: 'o', repo: 'r', number: 33 });
		expect(pr).toMatchObject({
			author: 'msvens',
			baseSha: 'b'.repeat(40),
			headSha: 'h'.repeat(40),
			labels: ['feature']
		});
		expect(pr.commits).toEqual([
			{ oid: 'c'.repeat(40), headline: 'Return groupsToday', body: 'Details' }
		]);
		expect(pr.closingIssues).toEqual([
			{ owner: 'x', repo: 'other', number: 12 },
			{ owner: 'o', repo: 'r', number: 13 }
		]);
		expect(pr.checks).toEqual([
			{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' },
			{ name: 'legacy', status: 'SUCCESS', conclusion: '' }
		]);
	});

	it('tolerates missing fields', () => {
		expect(toPrDetails({}, { owner: 'o', repo: 'r', number: 1 })).toMatchObject({
			title: '',
			files: [],
			closingIssues: []
		});
	});
});

describe('toPrFiles', () => {
	it('keeps the new path and the patch, which binary files lack', () => {
		expect(
			toPrFiles([
				{ filename: 'src/b.ts', status: 'renamed', previous_filename: 'src/a.ts', patch: '@@' },
				{ filename: 'img.png', status: 'added' }
			])
		).toEqual([
			{ path: 'src/b.ts', status: 'renamed', patch: '@@' },
			{ path: 'img.png', status: 'added' }
		]);
	});
});

describe('writeGitHubContext', () => {
	it('writes the PR data without the description, which gets its own file', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'mreviewer-gh-'));
		const pr = toPrDetails(ghJson, { owner: 'o', repo: 'r', number: 33 });
		const github: GitHub = {
			pr: async () => pr,
			issue: async (ref) => {
				if (ref.number === 12) throw new Error('HTTP 404: Not Found\nmore');
				return { ...ref, title: 'T', body: 'B', state: 'OPEN', url: 'u' };
			},
			prFiles: async () => [],
			postReview: async () => ({ id: 1, url: '' })
		};
		const ctx = await writeGitHubContext(join(dir, 'github'), pr, github);

		const meta = JSON.parse(await readFile(ctx.pr, 'utf8'));
		expect(meta.title).toBe('Return groupsToday');
		expect(meta).not.toHaveProperty('body');
		expect(await readFile(ctx.description, 'utf8')).toBe('The description\n');
		expect(JSON.parse(await readFile(ctx.issues, 'utf8'))).toEqual([
			{ owner: 'x', repo: 'other', number: 12, error: 'HTTP 404: Not Found' },
			{ owner: 'o', repo: 'r', number: 13, title: 'T', body: 'B', state: 'OPEN', url: 'u' }
		]);
		expect(JSON.parse(await readFile(ctx.discussion, 'utf8')).reviews[0].state).toBe('APPROVED');
		await rm(dir, { recursive: true, force: true });
	});
});

describe('review activity mappers', () => {
	it('maps inline review comments with their PR, line and the end of the hunk', () => {
		const hunk = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
		const [c] = toReviewComments([
			{
				pull_request_url: 'https://api.github.com/repos/o/r/pulls/42',
				user: { login: 'msvens' },
				body: 'Use the helper',
				created_at: '2026-05-01T10:00:00Z',
				html_url: 'https://github.com/o/r/pull/42#discussion_r1',
				path: 'src/a.ts',
				line: null,
				original_line: 17,
				diff_hunk: hunk
			}
		]);
		expect(c).toMatchObject({
			kind: 'review-comment',
			pr: 42,
			author: 'msvens',
			body: 'Use the helper',
			path: 'src/a.ts',
			line: 17
		});
		expect(c?.diffHunk?.split('\n')).toHaveLength(12);
		expect(c?.diffHunk?.endsWith('line 19')).toBe(true);
	});

	it('keeps only PR conversation comments, not issue comments', () => {
		const items = toPrComments([
			{
				html_url: 'https://github.com/o/r/pull/5#issuecomment-1',
				issue_url: 'https://api.github.com/repos/o/r/issues/5',
				user: { login: 'a' },
				body: 'on a PR',
				created_at: 't'
			},
			{
				html_url: 'https://github.com/o/r/issues/6#issuecomment-2',
				issue_url: 'https://api.github.com/repos/o/r/issues/6',
				user: { login: 'a' },
				body: 'on an issue',
				created_at: 't'
			}
		]);
		expect(items.map((i) => [i.kind, i.pr, i.body])).toEqual([['comment', 5, 'on a PR']]);
	});

	it('keeps reviews that have a body', () => {
		const items = toReviews(9, [
			{ user: { login: 'a' }, body: 'Looks good, one thing', submitted_at: 't', html_url: 'u' },
			{ user: { login: 'a' }, body: '  ', submitted_at: 't', html_url: 'u' }
		]);
		expect(items).toEqual([
			{
				kind: 'review',
				pr: 9,
				author: 'a',
				body: 'Looks good, one thing',
				createdAt: 't',
				url: 'u'
			}
		]);
	});
});

describe('looksAutomated', () => {
	it('flags bot and AI posts, not people mentioning generated code', () => {
		expect(looksAutomated('🤖 **bot**: hi')).toBe(true);
		expect(looksAutomated('## Review by janitor-agent (gemini)\n\nHello')).toBe(true);
		expect(looksAutomated('Summary\n\nGenerated with Claude Code')).toBe(true);
		expect(looksAutomated('Agree with Gemini: the cleanup is good')).toBe(false);
		expect(looksAutomated('This file is generated by protoc, do not edit')).toBe(false);
		expect(looksAutomated('Superseded by #30')).toBe(false);
	});
});
