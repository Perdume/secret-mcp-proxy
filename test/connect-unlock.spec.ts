import { describe, expect, it, vi } from 'vitest';
import { setSuspended, signIn } from '../src/accounts';
import { openPending, PENDING_TTL_SEC, sealPending } from '../src/connect-unlock';
import { enableProtection } from '../src/protection-ops';
import type { NewSlot } from '../src/protection';
import { b64u } from '../src/vault';
import { call, env, fake, newUser, useFakeNetwork } from './helpers';
import { postUnlock, runFlow, tokenFor, unlocked, unlockPageData } from './flow';

useFakeNetwork();

const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));

async function protectedUser() {
	const u = newUser();
	fake.githubUser = { id: u.id, login: u.login, created_at: '2020-01-01T00:00:00Z' };
	await signIn(env, { id: u.id, login: u.login, createdAt: '2020-01-01T00:00:00Z' });
	const file: NewSlot = { id: b64u(rand(16)), kind: 'file', key: rand(32) };
	const passkey: NewSlot = { id: b64u(rand(16)), kind: 'passkey', key: rand(32), salt: b64u(rand(16)), credentialId: b64u(rand(32)), label: 'Laptop' };
	await enableProtection(env, u.id, [file, passkey]);
	return { ...u, file, passkey };
}

const listTools = (token: string) =>
	call('/mcp', {
		method: 'POST',
		headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
	});

describe('unlock when connecting an agent', () => {
	it('an unprotected account still completes straight away', async () => {
		const u = newUser();
		fake.githubUser = { id: u.id, login: u.login, created_at: '2020-01-01T00:00:00Z' };
		const flow = await runFlow();
		expect(flow.back.status).toBe(302);
		expect(flow.back.headers.get('Location')).toMatch(/^https:\/\/client\.test\/callback\?code=/);
	});

	it('a protected account gets the unlock page, with slot metadata and no wrapped keys', async () => {
		const u = await protectedUser();
		const flow = await runFlow();
		expect(flow.back.status).toBe(200);
		expect(flow.back.headers.getSetCookie().join('\n')).toMatch(/__Host-connect-unlock=[^;]+;.*HttpOnly/i);
		const { html } = await unlockPageData(flow);
		expect(html).toContain(u.file.id);
		expect(html).toContain(u.passkey.id);
		expect(html).toContain('Laptop');
		expect(html).not.toContain('wrapped');
		expect(html).not.toContain(b64u(u.file.key));
	});

	it('the right key file completes the connection and the token works', async () => {
		const u = await protectedUser();
		const flow = await runFlow();
		const { sealed } = await unlockPageData(flow);
		const res = await postUnlock(flow, { sealed, slotId: u.file.id, key: b64u(u.file.key) });
		expect(res.status).toBe(200);
		expect(res.headers.getSetCookie().join('\n')).toMatch(/__Host-connect-unlock=;/);
		const { redirectTo } = (await res.json()) as { redirectTo: string };
		expect(redirectTo).toMatch(/^https:\/\/client\.test\/callback\?code=.*state=client-state/);
		const token = await tokenFor(unlocked(flow, redirectTo));
		expect((await listTools(token)).status).toBe(200);
	});

	it('a passkey unlock completes too', async () => {
		const u = await protectedUser();
		const flow = await runFlow();
		const { sealed } = await unlockPageData(flow);
		expect((await postUnlock(flow, { sealed, slotId: u.passkey.id, key: b64u(u.passkey.key) })).status).toBe(200);
	});

	it('a wrong key is refused and nothing completes', async () => {
		const u = await protectedUser();
		const flow = await runFlow();
		const { sealed } = await unlockPageData(flow);
		const res = await postUnlock(flow, { sealed, slotId: u.file.id, key: b64u(rand(32)) });
		expect(res.status).toBe(403);
		const body = (await res.json()) as any;
		expect(body.redirectTo).toBeUndefined();
		expect(body.error).toBeTruthy();
	});

	it('malformed bodies are a 400', async () => {
		const u = await protectedUser();
		const flow = await runFlow();
		const { sealed } = await unlockPageData(flow);
		expect((await postUnlock(flow, { sealed, slotId: u.file.id, key: 'nope' })).status).toBe(400);
		expect((await postUnlock(flow, { sealed, slotId: 7, key: b64u(rand(32)) })).status).toBe(400);
		expect((await postUnlock(flow, 'just a string')).status).toBe(400);
	});

	it('a body over 64 KB is refused as too large', async () => {
		await protectedUser();
		const flow = await runFlow();
		const { sealed } = await unlockPageData(flow);
		const res = await postUnlock(flow, { sealed, slotId: 'x'.repeat(16), key: 'k'.repeat(70 * 1024) });
		expect(res.status).toBe(413);
		expect(((await res.json()) as any).code).toBe('err.unlock.tooLarge');
	});

	it('is refused from another origin', async () => {
		const u = await protectedUser();
		const flow = await runFlow();
		const { sealed } = await unlockPageData(flow);
		const res = await call('/callback/unlock', {
			method: 'POST',
			headers: { Cookie: flow.jar.header(), Origin: 'https://evil.test', 'Content-Type': 'application/json' },
			body: JSON.stringify({ sealed, slotId: u.file.id, key: b64u(u.file.key) }),
		});
		expect(res.status).toBe(403);
	});

	it('the sealed request is refused without its cookie or with another nonce', async () => {
		const u = await protectedUser();
		const flow = await runFlow();
		const { sealed } = await unlockPageData(flow);
		const body = { sealed, slotId: u.file.id, key: b64u(u.file.key) };
		expect((await postUnlock(flow, body, env, '')).status).toBe(400);
		expect((await postUnlock(flow, body, env, '__Host-connect-unlock=someothernonce')).status).toBe(400);
		expect((await postUnlock(flow, { ...body, sealed: sealed.slice(0, -4) + 'AAAA' })).status).toBe(400);
	});

	it('a pending request expires after 10 minutes', async () => {
		const pending = { request: { clientId: 'c' } as any, user: { id: 1, login: 'a' }, nonce: 'n'.repeat(22), exp: Date.now() + PENDING_TTL_SEC * 1000 };
		const sealed = await sealPending(env, pending);
		expect(await openPending(env, sealed, pending.nonce)).toEqual(pending);
		expect(await openPending(env, sealed, pending.nonce, pending.exp + 1)).toBeNull();
		expect(await openPending(env, sealed, 'm'.repeat(22))).toBeNull();
		expect(await openPending({ ...env, COOKIE_SECRET: 'd'.repeat(48) }, sealed, pending.nonce)).toBeNull();
	});

	it('a request with a 6 KB state still completes', async () => {
		const u = await protectedUser();
		const state = 's'.repeat(6000);
		const flow = await runFlow(env, { state });
		const cookie = flow.back.headers.getSetCookie().find((c) => c.startsWith('__Host-connect-unlock='))!;
		expect(cookie.length).toBeLessThan(200);
		const { sealed } = await unlockPageData(flow);
		const res = await postUnlock(flow, { sealed, slotId: u.file.id, key: b64u(u.file.key) });
		expect(res.status).toBe(200);
		const { redirectTo } = (await res.json()) as { redirectTo: string };
		expect(new URL(redirectTo).searchParams.get('state')).toBe(state);
	});

	it('a key file for another account is refused', async () => {
		const other = await protectedUser();
		const u = await protectedUser();
		const flow = await runFlow();
		const { sealed } = await unlockPageData(flow);
		expect((await postUnlock(flow, { sealed, slotId: other.file.id, key: b64u(other.file.key) })).status).toBe(403);
		expect((await postUnlock(flow, { sealed, slotId: u.file.id, key: b64u(other.file.key) })).status).toBe(403);
	});

	it("a suspended account can't finish unlocking", async () => {
		const u = await protectedUser();
		const flow = await runFlow();
		const { sealed } = await unlockPageData(flow);
		await setSuspended(env, u.id, true);
		expect((await postUnlock(flow, { sealed, slotId: u.file.id, key: b64u(u.file.key) })).status).toBe(403);
	});

	it('the slot key never appears in a log line', async () => {
		const logged: string[] = [];
		for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
			vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
				logged.push(args.map(String).join(' '));
			});
		}
		const u = await protectedUser();
		const flow = await runFlow();
		const { sealed } = await unlockPageData(flow);
		await postUnlock(flow, { sealed, slotId: u.file.id, key: b64u(rand(32)) });
		const res = await postUnlock(flow, { sealed, slotId: u.file.id, key: b64u(u.file.key) });
		expect(res.status).toBe(200);
		const all = logged.join('\n');
		expect(all).not.toContain(b64u(u.file.key));
	});
	it('the unlock page includes the widget script', async () => {
		await protectedUser();
		const flow = await runFlow();
		const { html } = await unlockPageData(flow);
		expect(html).toMatch(/<script nonce="[^"]+">/);
		expect(html).toContain('Vault.unlockWidget');
		expect(html).toContain("fetch('/callback/unlock'");
	});
});
