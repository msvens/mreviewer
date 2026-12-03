import { git } from '../git.ts';

/** A merged PR on the default branch, recognised from its commit subject. */
export interface MergedPr {
	pr: number;
	sha: string;
	date: string;
}

/** The PR a fix followed. Shared files make it likely the fix repairs that PR. */
export interface FollowedPr extends MergedPr {
	days: number;
	/** Files both the PR and the fix changed. Empty: probably unrelated. */
	sharedFiles: string[];
}

/**
 * A fix or revert on the default branch. When it lands within the window after a merged PR, that
 * PR is `after`: the bug likely shipped with it, which makes the pair an eval case candidate.
 */
export interface FixCommit {
	sha: string;
	date: string;
	subject: string;
	kind: 'fix' | 'revert';
	files: string[];
	/** The PR this fix was itself merged as, if any. */
	pr?: number;
	/** The most recent other merged PR before this fix, within the window. */
	after?: FollowedPr;
}

/** Days after a merge in which a fix counts as following it. */
export const FIX_WINDOW_DAYS = 14;

const FIX = /^(fix|fixes|fixed|fixup|hotfix|bugfix)(\(.+?\))?!?(:|\b)/i;
const REVERT = /^revert\b/i;

/** PR number from a merge or squash-merge subject: "Merge pull request #12 …" or "… (#12)". */
export function prFromSubject(subject: string): number | undefined {
	const m = /^Merge pull request #(\d+)\b/.exec(subject) ?? /\(#(\d+)\)\s*$/.exec(subject);
	return m?.[1] ? Number(m[1]) : undefined;
}

export function fixKind(subject: string): FixCommit['kind'] | undefined {
	if (REVERT.test(subject)) return 'revert';
	return FIX.test(subject) ? 'fix' : undefined;
}

interface LogEntry {
	sha: string;
	date: string;
	subject: string;
	/** For "Merge pull request" commits: the PR title (the body's first line); else the subject. */
	title: string;
	files: string[];
}

/** git log format parsed by parseLog: record, field and end-of-body separators. */
export const LOG_FORMAT = '%x1e%H%x1f%cI%x1f%s%x1f%b%x1d';

/** Parse `git log --format=LOG_FORMAT --name-only` output. Exported for tests. */
export function parseLog(out: string): LogEntry[] {
	return out
		.split('\x1e')
		.filter((chunk) => chunk.trim())
		.map((chunk) => {
			const [header = '', files = ''] = chunk.split('\x1d');
			const [sha = '', date = '', subject = '', body = ''] = header.split('\x1f');
			const bodyTitle = body
				.split('\n')
				.find((l) => l.trim())
				?.trim();
			const title = /^Merge pull request #\d+/.test(subject) && bodyTitle ? bodyTitle : subject;
			return {
				sha,
				date,
				subject,
				title,
				files: files
					.split('\n')
					.map((l) => l.trim())
					.filter(Boolean)
			};
		});
}

/** Fix and revert commits on `ref` since `since`, each linked to the merged PR it followed. */
export async function fixCommits(
	dir: string,
	ref: string,
	since: string,
	windowDays = FIX_WINDOW_DAYS
): Promise<FixCommit[]> {
	// First parent: the default branch's own line, so PR branch commits don't count twice.
	const out = await git(dir, [
		'log',
		ref,
		'--first-parent',
		// A merge commit lists what its PR changed (its diff against the first parent).
		'--diff-merges=first-parent',
		'--reverse',
		`--since=${since}`,
		`--format=${LOG_FORMAT}`,
		'--name-only'
	]);
	const windowMs = windowDays * 86_400_000;
	const fixes: FixCommit[] = [];
	let lastMerge: (MergedPr & { files: string[] }) | undefined;
	for (const c of parseLog(out)) {
		const pr = prFromSubject(c.subject);
		const kind = fixKind(c.title);
		if (kind) {
			const fix: FixCommit = { sha: c.sha, date: c.date, subject: c.title, kind, files: c.files };
			if (pr) fix.pr = pr;
			if (lastMerge) {
				const ms = Date.parse(c.date) - Date.parse(lastMerge.date);
				if (ms >= 0 && ms <= windowMs) {
					const { files, ...merged } = lastMerge;
					fix.after = {
						...merged,
						days: Math.round(ms / 864e5),
						sharedFiles: c.files.filter((f) => files.includes(f))
					};
				}
			}
			fixes.push(fix);
		}
		if (pr) lastMerge = { pr, sha: c.sha, date: c.date, files: c.files };
	}
	return fixes;
}
