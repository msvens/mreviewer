import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ENGINE_ROOT, resolveHome } from '@mreviewer/core';

export const UI_BUILD = join(ENGINE_ROOT, 'ui', 'build', 'index.js');
export const DEFAULT_UI_PORT = 4319;

export interface UiOptions {
	port: number;
	open: boolean;
	out: (line: string) => void;
	signal?: AbortSignal;
}

/**
 * Run the built UI (adapter-node) on 127.0.0.1 with a fresh access token, and open it in the
 * browser. Returns the server's exit code; the signal stops it.
 */
export async function startUi(opts: UiOptions): Promise<number> {
	if (!existsSync(UI_BUILD)) {
		throw new Error(`The UI is not built yet. Run: pnpm ui:build`);
	}
	const token = randomBytes(32).toString('base64url');
	const origin = `http://127.0.0.1:${opts.port}`;
	const child = spawn(process.execPath, [UI_BUILD], {
		stdio: ['ignore', 'inherit', 'inherit'],
		env: {
			...process.env,
			HOST: '127.0.0.1',
			PORT: String(opts.port),
			ORIGIN: origin,
			MREVIEWER_HOME: resolveHome(),
			MREVIEWER_UI_TOKEN: token
		}
	});
	const url = `${origin}/?token=${token}`;
	opts.out(`mreviewer UI: ${url}`);
	opts.out('Stop with Ctrl-C. The link works only while this runs.');
	if (opts.open) spawn('open', [url], { stdio: 'ignore' }).on('error', () => undefined);
	const stop = () => child.kill('SIGTERM');
	opts.signal?.addEventListener('abort', stop, { once: true });
	return new Promise((resolve, reject) => {
		child.on('error', reject);
		child.on('exit', (code) => {
			opts.signal?.removeEventListener('abort', stop);
			resolve(code ?? 0);
		});
	});
}
