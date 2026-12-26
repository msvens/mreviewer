/**
 * The two user-owned sections of a conventions file, as text:
 *
 * - "## Conflicts (decide)": where repos disagree; the bootstrap skill lists them, reviews flag
 *   neither side.
 * - "## Decided": the user's resolutions, dated. Reviews apply them; bootstrap keeps them verbatim,
 *   and approving a proposal carries over any it dropped (`carryDecisions`).
 *
 * Pure functions: no I/O, so proposals and conflicts can share them.
 */

export interface Conflict {
	/** Relative to config/, e.g. conventions/sveltekit.md. */
	file: string;
	/** Text before the first colon of the entry, e.g. "Lint and compiler suppressions". */
	topic: string;
	/** The entry as written (all its lines, "- " included): identifies it when resolving. */
	raw: string;
	/** The entry's text without the bullet and indentation. */
	text: string;
}

export type Decision = { kind: 'rule'; rule: string } | { kind: 'either' };

export class ConflictError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ConflictError';
	}
}

const CONFLICTS_HEADING = /^##\s+Conflicts\b/i;
const DECIDED_HEADING = /^##\s+Decided\b/i;
const HEADING = /^#{1,2}\s/;
const WAS_CONFLICT = /\(was a conflict: (.+)\)\s*$/;

interface Section {
	/** Line index of the heading, and of the line after the section's last line. */
	start: number;
	end: number;
}

interface Entry {
	from: number;
	to: number;
}

function findSection(lines: string[], heading: RegExp): Section | undefined {
	const start = lines.findIndex((l) => heading.test(l));
	if (start < 0) return undefined;
	let end = start + 1;
	while (end < lines.length && !HEADING.test(lines[end] ?? '')) end++;
	return { start, end };
}

/** A section's entries: each "- " line at column 0 with the indented lines right after it. */
function entries(lines: string[], s: Section): Entry[] {
	const out: Entry[] = [];
	for (let i = s.start + 1; i < s.end; i++) {
		const line = lines[i] ?? '';
		const last = out.at(-1);
		if (line.startsWith('- ')) out.push({ from: i, to: i + 1 });
		else if (last && last.to === i && /^\s+\S/.test(line)) last.to = i + 1;
	}
	return out;
}

const entryText = (lines: string[], e: Entry) => lines.slice(e.from, e.to).join('\n');
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
const normalize = (topic: string) => oneLine(topic).toLowerCase();

/** The open conflicts in one conventions file's text. */
export function parseConflicts(markdown: string, file: string): Conflict[] {
	const lines = markdown.split('\n');
	const section = findSection(lines, CONFLICTS_HEADING);
	if (!section) return [];
	return entries(lines, section).map((e) => {
		const text = oneLine(lines.slice(e.from, e.to).join(' ').slice(2));
		const colon = text.indexOf(':');
		const topic = colon > 0 && colon <= 120 ? text.slice(0, colon).trim() : text.slice(0, 80);
		return { file, topic, raw: entryText(lines, e), text };
	});
}

/** Drop blank lines that follow another blank line, and trailing ones. */
function tidy(lines: string[]): string {
	const kept = lines.filter((l, i) => l.trim() || (lines[i - 1] ?? '').trim());
	return `${kept.join('\n').trimEnd()}\n`;
}

/** Append entries (each a list of lines) to "## Decided", made before Conflicts or at the end. */
function addDecided(lines: string[], add: string[][]): void {
	if (add.length === 0) return;
	const flat = add.flat();
	const decided = findSection(lines, DECIDED_HEADING);
	if (decided) {
		let end = decided.end;
		while (end > decided.start + 1 && !(lines[end - 1] ?? '').trim()) end--;
		lines.splice(end, 0, ...flat);
		return;
	}
	const block = ['## Decided', '', ...flat, ''];
	const conflictsAt = findSection(lines, CONFLICTS_HEADING)?.start;
	if (conflictsAt !== undefined) {
		lines.splice(conflictsAt, 0, ...block);
		return;
	}
	while (lines.length > 0 && !(lines.at(-1) ?? '').trim()) lines.pop();
	lines.push('', ...block);
}

/** Remove conflict entries matching `drop`, and the Conflicts section once it has none left. */
function removeConflicts(lines: string[], drop: (raw: string, topic: string) => boolean): void {
	const section = findSection(lines, CONFLICTS_HEADING);
	if (!section) return;
	const byRaw = new Map(parseConflicts(lines.join('\n'), '').map((c) => [c.raw, c.topic]));
	for (const e of entries(lines, section).reverse()) {
		const raw = entryText(lines, e);
		if (drop(raw, byRaw.get(raw) ?? '')) lines.splice(e.from, e.to - e.from);
	}
	const after = findSection(lines, CONFLICTS_HEADING)!;
	if (entries(lines, after).length === 0) lines.splice(after.start, after.end - after.start);
}

/**
 * Resolve the conflict whose entry is `raw`: remove it and add the decision under "## Decided",
 * dated. Throws if `raw` is no longer in the text (a decision made on a stale page).
 */
export function applyDecision(
	markdown: string,
	file: string,
	raw: string,
	decision: Decision,
	now: Date = new Date()
): string {
	const conflict = parseConflicts(markdown, file).find((c) => c.raw === raw);
	if (!conflict)
		throw new ConflictError(`${file} changed since this page loaded; reload and try again.`);
	// One line: a decision must not be able to add headings or entries of its own.
	const rule = (
		decision.kind === 'rule'
			? oneLine(decision.rule)
			: `${oneLine(conflict.topic)}: either way is fine; do not flag it.`
	).replace(/^[-#*\s]+/, '');
	if (!rule) throw new ConflictError('Write the rule first.');
	if (rule.length > 1000) throw new ConflictError('Keep the rule to one or two sentences.');

	const lines = markdown.split('\n');
	removeConflicts(lines, (r) => r === raw);
	addDecided(lines, [
		[
			...wrapEntry(rule),
			`  Decided: ${now.toISOString().slice(0, 10)} (was a conflict: ${oneLine(conflict.topic)})`
		]
	]);
	return tidy(lines);
}

/** "- <rule>" wrapped at 100 columns like the rest of the file, continuation lines indented. */
function wrapEntry(rule: string, width = 100): string[] {
	const out: string[] = [];
	let line = '-';
	for (const word of rule.split(' ')) {
		if (line.length + 1 + word.length > width && line.trim() !== '-') {
			out.push(line);
			line = ' ';
		}
		line += ` ${word}`;
	}
	out.push(line);
	return out;
}

/** The "## Decided" entries of a text, each with the topic it resolved (if recorded). */
function decisions(markdown: string): { raw: string; topic?: string }[] {
	const lines = markdown.split('\n');
	const section = findSection(lines, DECIDED_HEADING);
	if (!section) return [];
	return entries(lines, section).map((e) => {
		const raw = entryText(lines, e);
		const topic = WAS_CONFLICT.exec(lines[e.to - 1] ?? '')?.[1];
		return { raw, ...(topic && { topic }) };
	});
}

/**
 * What approving a proposed conventions file should write: the proposal, plus every decision in
 * the current file that it lost, and without open conflicts the user already decided. A proposal
 * made before a decision can never undo it.
 */
export function carryDecisions(current: string | undefined, proposed: string): string {
	if (!current) return proposed;
	const mine = decisions(current);
	if (mine.length === 0) return proposed;
	const kept = new Set(decisions(proposed).map((d) => oneLine(d.raw)));
	const missing = mine.filter((d) => !kept.has(oneLine(d.raw)));
	const decidedTopics = new Set(mine.flatMap((d) => (d.topic ? [normalize(d.topic)] : [])));
	const lines = proposed.split('\n');
	removeConflicts(lines, (_raw, topic) => decidedTopics.has(normalize(topic)));
	addDecided(
		lines,
		missing.map((d) => d.raw.split('\n'))
	);
	const out = tidy(lines);
	return out === tidy(proposed.split('\n')) ? proposed : out;
}
