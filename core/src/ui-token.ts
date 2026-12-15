import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { InstancePaths } from './home.ts';

/**
 * The web UI's access token, kept in state/ui-token (mode 600) so it survives restarts: open the
 * link once per browser and the cookie lasts. `rotateUiToken` replaces it, which signs every
 * browser out.
 */
export const uiTokenFile = (paths: InstancePaths) => join(paths.state.root, 'ui-token');

const newToken = () => randomBytes(32).toString('base64url');

async function writeToken(paths: InstancePaths, token: string): Promise<void> {
	await mkdir(paths.state.root, { recursive: true });
	const file = uiTokenFile(paths);
	const tmp = `${file}.tmp-${process.pid}`;
	await writeFile(tmp, `${token}\n`, { mode: 0o600 });
	await chmod(tmp, 0o600);
	await rename(tmp, file);
}

/** The instance's UI token, created on first use. */
export async function uiToken(paths: InstancePaths): Promise<string> {
	const file = uiTokenFile(paths);
	if (existsSync(file)) {
		const token = (await readFile(file, 'utf8')).trim();
		if (token.length >= 32) return token;
	}
	const token = newToken();
	await writeToken(paths, token);
	return token;
}

/** Replace the token: every browser has to open the new link. */
export async function rotateUiToken(paths: InstancePaths): Promise<string> {
	const token = newToken();
	await writeToken(paths, token);
	return token;
}
