import { randomUUID } from 'node:crypto';

/** Id of a run directory under state/run/: sortable by start time, unique. */
export function newRunId(now: Date = new Date()): string {
	return `${now.toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
}
