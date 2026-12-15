import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ENGINE_ROOT, instancePaths, resolveHome, UI_PORT, uiToken } from '@mreviewer/core';

export const UI_BUILD = join(ENGINE_ROOT, 'ui', 'build', 'index.js');
export const DEFAULT_UI_PORT = UI_PORT;

/** The link that signs a browser in: open it once per browser. */
export async function uiLink(port = DEFAULT_UI_PORT): Promise<string> {
	return `http://127.0.0.1:${port}/?token=${await uiToken(instancePaths(resolveHome()))}`;
}

export interface UiOptions {
	port: number;
	open: boolean;
	out: (line: string) => void;
	signal?: AbortSignal;
}

/**
 * Run the built UI (adapter-node) on 127.0.0.1 with the instance's access token, and open it in
 * the browser. Returns the server's exit code; the signal stops it.
 */
export async function startUi(opts: UiOptions): Promise<number> {
	if (!existsSync(UI_BUILD)) {
		throw new Error(`The UI is not built yet. Run: pnpm ui:build`);
	}
	const token = await uiToken(instancePaths(resolveHome()));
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
	opts.out('Open the link once per browser; afterwards the plain address works. Stop with Ctrl-C.');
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
