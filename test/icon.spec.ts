import { describe, expect, it } from 'vitest';
import { call } from './helpers';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe('icon', () => {
	it('serves the SVG icon with a CSP that blocks scripts', async () => {
		for (const path of ['/icon.svg', '/favicon.svg']) {
			const res = await call(path);
			expect(res.status, path).toBe(200);
			expect(res.headers.get('Content-Type'), path).toBe('image/svg+xml');
			expect(res.headers.get('Content-Security-Policy'), path).toBe("default-src 'none'");
			const body = await res.text();
			expect(body, path).toMatch(/^<svg /);
			expect(body, path).not.toMatch(/<script|on\w+=/i);
		}
	});

	it('serves the PNG icon, also as the favicon', async () => {
		for (const path of ['/icon.png', '/favicon.ico', '/apple-touch-icon.png']) {
			const res = await call(path);
			expect(res.status, path).toBe(200);
			expect(res.headers.get('Content-Type'), path).toBe('image/png');
			expect(res.headers.get('Cache-Control'), path).toBe('public, max-age=86400');
			expect([...new Uint8Array(await res.arrayBuffer()).slice(0, 8)], path).toEqual(PNG_SIGNATURE);
		}
	});

	it('answers HEAD without a body and refuses other methods', async () => {
		const head = await call('/icon.png', { method: 'HEAD' });
		expect(head.status).toBe(200);
		expect(head.headers.get('Content-Type')).toBe('image/png');
		expect((await call('/icon.png', { method: 'POST' })).status).toBe(404);
	});

	it('is linked from every page', async () => {
		for (const path of ['/', '/security', '/privacy', '/terms']) {
			const html = await (await call(path)).text();
			expect(html, path).toContain('<link rel="icon" href="/icon.svg" type="image/svg+xml">');
		}
	});
});
