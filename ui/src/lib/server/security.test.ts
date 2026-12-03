import { describe, expect, it } from 'vitest';
import { checkRequest, isLoopbackHost, newToken, type RequestFacts } from './security';

const TOKEN = newToken();
const req = (over: Partial<RequestFacts> = {}): RequestFacts => ({
	method: 'GET',
	url: new URL('http://127.0.0.1:4319/drafts'),
	host: '127.0.0.1:4319',
	origin: null,
	cookie: TOKEN,
	...over
});

describe('checkRequest', () => {
	it('allows a loopback request with the token cookie', () => {
		expect(checkRequest(req(), TOKEN)).toEqual({ allow: true });
	});

	it('refuses any other Host, so DNS rebinding gets nowhere', () => {
		for (const host of ['evil.example:4319', 'mreviewer.local', null])
			expect(checkRequest(req({ host }), TOKEN)).toMatchObject({ allow: false, status: 403 });
		for (const host of ['localhost:4319', '[::1]:4319', '127.0.0.1'])
			expect(isLoopbackHost(host)).toBe(true);
	});

	it('refuses requests without the right token', () => {
		expect(checkRequest(req({ cookie: undefined }), TOKEN)).toMatchObject({ status: 401 });
		expect(checkRequest(req({ cookie: newToken() }), TOKEN)).toMatchObject({ status: 401 });
	});

	it('swaps a URL token for the cookie and strips it from the address', () => {
		const url = new URL(`http://127.0.0.1:4319/proposals?token=${TOKEN}&x=1`);
		expect(checkRequest(req({ url, cookie: undefined }), TOKEN)).toEqual({
			allow: true,
			setCookie: TOKEN,
			redirect: '/proposals?x=1'
		});
		const wrong = new URL('http://127.0.0.1:4319/?token=nope');
		expect(checkRequest(req({ url: wrong, cookie: undefined }), TOKEN)).toMatchObject({
			status: 401
		});
	});

	it('refuses changes from another origin, even with the cookie', () => {
		const post = { method: 'POST', url: new URL('http://127.0.0.1:4319/drafts/x.md?/post') };
		expect(checkRequest(req({ ...post, origin: 'http://127.0.0.1:4319' }), TOKEN)).toEqual({
			allow: true
		});
		for (const origin of ['https://evil.example', null])
			expect(checkRequest(req({ ...post, origin }), TOKEN)).toMatchObject({ status: 403 });
	});
});
