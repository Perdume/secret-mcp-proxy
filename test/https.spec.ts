import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { env } from './helpers';

async function fetchUrl(url: string, init: RequestInit = {}) {
	const ctx = createExecutionContext();
	const res = await worker.fetch(new Request(url, { redirect: 'manual', ...init }), env, ctx);
	await waitOnExecutionContext(ctx);
	return res;
}

// Plain-http requests used to reach the OAuth provider, which refuses an http resource URL and threw (500).
describe('plain http', () => {
	it('redirects page requests to https, keeping the path and query', async () => {
		for (const path of ['/', '/favicon.ico', '/robots.txt', '/admin?lang=ko']) {
			const res = await fetchUrl(`http://proxy.test${path}`);
			expect(res.status, path).toBe(301);
			expect(res.headers.get('Location'), path).toBe(`https://proxy.test${path}`);
		}
	});

	it('redirects other methods with 308 so the method is kept', async () => {
		const res = await fetchUrl('http://proxy.test/mcp', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
		expect(res.status).toBe(308);
		expect(res.headers.get('Location')).toBe('https://proxy.test/mcp');
	});

	it('still serves http on a loopback host for wrangler dev', async () => {
		for (const host of ['localhost:8787', '127.0.0.1:8787']) {
			const res = await fetchUrl(`http://${host}/`);
			expect(res.status, host).toBe(200);
		}
	});
});
