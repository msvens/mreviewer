import { randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * The UI controls a review agent and can post to GitHub, so it accepts only requests that:
 *
 * 1. name a loopback host (127.0.0.1 or localhost) in Host, so a DNS-rebinding page whose name
 *    resolves to 127.0.0.1 is refused;
 * 2. carry the instance's token (state/ui-token): the link `mreviewer ui link` prints has
 *    `?token=…`, which is swapped for a year-long httpOnly, SameSite=Strict cookie, so other
 *    sites' pages cannot send it along;
 * 3. if they change anything (not GET/HEAD), come from this origin (Origin header).
 */

export const TOKEN_COOKIE = 'mreviewer_ui';
/** One year: the token persists across restarts (state/ui-token). */
export const COOKIE_MAX_AGE = 365 * 24 * 60 * 60;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** A fresh launch token: 32 random bytes, URL-safe. */
export const newToken = () => randomBytes(32).toString('base64url');

export function sameToken(a: string | undefined, b: string): boolean {
	if (!a) return false;
	const x = Buffer.from(a);
	const y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
}

/** Whether a Host header names a loopback address (any port). */
export function isLoopbackHost(host: string | null): boolean {
	if (!host) return false;
	const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
	return LOOPBACK.has(name ?? '');
}

export type Verdict =
	| { allow: true }
	| { allow: true; setCookie: string; redirect: string }
	| { allow: false; status: number; message: string };

export interface RequestFacts {
	method: string;
	url: URL;
	host: string | null;
	origin: string | null;
	cookie: string | undefined;
}

/** Decide one request. Pure, so the rules are tested without a server. */
export function checkRequest(req: RequestFacts, token: string): Verdict {
	if (!isLoopbackHost(req.host))
		return { allow: false, status: 403, message: 'mreviewer UI only answers on 127.0.0.1.' };

	const fromUrl = req.url.searchParams.get('token');
	if (fromUrl !== null) {
		if (!sameToken(fromUrl, token)) return denied();
		// Swap the URL token for the cookie and drop it from the address bar and history.
		const clean = new URL(req.url);
		clean.searchParams.delete('token');
		return { allow: true, setCookie: token, redirect: clean.pathname + clean.search };
	}
	if (!sameToken(req.cookie, token)) return denied();

	const changes = req.method !== 'GET' && req.method !== 'HEAD';
	if (changes && req.origin !== req.url.origin)
		return { allow: false, status: 403, message: 'Cross-origin request refused.' };
	return { allow: true };
}

const denied = (): Verdict => ({
	allow: false,
	status: 401,
	message: 'Open the UI with the link `mreviewer ui` printed (it carries the access token).'
});
