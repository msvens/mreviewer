import type { Handle } from '@sveltejs/kit';
import { checkRequest, COOKIE_MAX_AGE, newToken, TOKEN_COOKIE } from '$lib/server/security';

// `mreviewer ui` and the dev-token plugin in vite.config.ts pass the instance's persistent token
// (state/ui-token). Without one (vite preview), make one and print it, so the server is never
// open without a token.
const token = process.env.MREVIEWER_UI_TOKEN || newToken();
if (!process.env.MREVIEWER_UI_TOKEN) {
	console.log(`mreviewer UI token for this dev server: open /?token=${token}`);
}

export const handle: Handle = async ({ event, resolve }) => {
	const verdict = checkRequest(
		{
			method: event.request.method,
			url: event.url,
			host: event.request.headers.get('host'),
			origin: event.request.headers.get('origin'),
			cookie: event.cookies.get(TOKEN_COOKIE)
		},
		token
	);
	if (!verdict.allow) return new Response(verdict.message, { status: verdict.status });
	if ('setCookie' in verdict) {
		// Set on this Response directly (event.cookies only reaches responses from resolve()).
		// Not Secure: plain http on loopback, where the browser would drop a Secure cookie.
		// A year: the token persists in state/ui-token, so one sign-in per browser is enough.
		return new Response(null, {
			status: 303,
			headers: {
				location: verdict.redirect,
				'set-cookie': `${TOKEN_COOKIE}=${verdict.setCookie}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${COOKIE_MAX_AGE}`
			}
		});
	}
	const response = await resolve(event);
	// Nothing here belongs in a shared cache, and no other site may frame it.
	response.headers.set('cache-control', 'no-store');
	response.headers.set('x-frame-options', 'DENY');
	return response;
};
