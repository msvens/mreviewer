import type { RunState } from '@mreviewer/core';

export type Tone = 'ok' | 'warn' | 'error' | 'neutral';

export function runTone(state: RunState): Tone {
	switch (state) {
		case 'finished':
			return 'ok';
		case 'failed':
			return 'error';
		case 'running':
		case 'stopped':
			return 'warn';
		default:
			return 'neutral';
	}
}
