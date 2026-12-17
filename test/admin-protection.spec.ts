import { describe, expect, it } from 'vitest';
import { setSuspended } from '../src/accounts';
import { b64u } from '../src/vault';
import { call, env, fake, Jar, newUser, ORIGIN, storedProtection, useFakeNetwork } from './helpers';

useFakeNetwork();

const rand = (n: number) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const VALUE = 'sk-proj-abcdefghijklmnop1234';

async function signedIn() {
	const u = newUser();
	fake.githubUser = { id: u.id, login: u.login, created_at: '2020-01-01T00:00:00Z' };
	const jar = new Jar();
	const login = jar.take(await call('/admin/login'));
	const state = new URL(login.headers.get('Location')!).searchParams.get('state')!;
	jar.take(await call(`/callback/admin?code=abc&state=${state}`, { headers: { Cookie: jar.header() } }));
	return { ...u, jar };
}

const api = (jar: Jar, path: string, init: RequestInit = {}) =>
	call(`/admin/api${path}`, {
		...init,
		headers: { Cookie: jar.header(), Origin: ORIGIN, 'Content-Type': 'application/json', ...(init.headers || {}) },
	});
const post = (jar: Jar, path: string, body: unknown) => api(jar, path, { method: 'POST', body: JSON.stringify(body) });

const fileSlot = () => ({ id: rand(16), kind: 'file', key: rand(32) });
const passkeySlot = (label = 'Laptop') => ({ id: rand(16), kind: 'passkey', key: rand(32), salt: rand(16), credentialId: rand(32), label });
const unlockWith = (s: { id: string; key: string }) => ({ slotId: s.id, key: s.key });

async function enabled() {
	const p = await signedIn();
	const file = fileSlot();
	const res = await post(p.jar, '/protection/enable', { slots: [file] });
	expect(res.status).toBe(200);
	return { ...p, file };
}

describe('key manager API for key protection', () => {
	it('a new account reads as unset; no response ever carries a wrapped key', async () => {
		const p = await signedIn();
		expect(await (await api(p.jar, '/protection')).json()).toEqual({ state: 'unset', slots: [] });
		const file = fileSlot();
		const pk = passkeySlot();
		const on: any = await (await post(p.jar, '/protection/enable', { slots: [file, pk] })).json();
		expect(on.state).toBe('on');
		expect(on.slots.map((s: any) => s.kind).sort()).toEqual(['file', 'passkey']);
		const raw = await storedProtection(env.SECRETS_KV, p.id);
		const cts = raw.record.slots.map((s: any) => s.wrapped.ct);
		const got = await (await api(p.jar, '/protection')).text();
		for (const ct of cts) {
			expect(got).not.toContain(ct);
			expect(JSON.stringify(on)).not.toContain(ct);
		}
		expect(got).not.toContain('wrapped');
		expect(JSON.parse(got)).toMatchObject({ state: 'on', keyPairId: raw.record.keyPairId });
	});

	it('enable, then a saved key is stored protected', async () => {
		const p = await enabled();
		expect((await api(p.jar, '/secrets/OPENAI', { method: 'PUT', body: JSON.stringify({ value: VALUE, domains: ['api.openai.com'] }) })).status).toBe(200);
		const stored = (await env.SECRETS_KV.get(`secrets:v2:${p.id}`, 'json')) as any;
		expect(stored.OPENAI.sealed).toBeTruthy();
		expect(stored.OPENAI.ct).toBeUndefined();
	});

	it('"none" is a choice, made once', async () => {
		const p = await signedIn();
		expect(await (await post(p.jar, '/protection/none', {})).json()).toEqual({ state: 'none' });
		expect((await post(p.jar, '/protection/none', {})).status).toBe(409);
		expect((await post(p.jar, '/protection/enable', { slots: [fileSlot()] })).status).toBe(200);
	});

	it('changing settings needs a working unlock', async () => {
		const p = await enabled();
		const wrong = await post(p.jar, '/protection/slots', { unlock: { slotId: p.file.id, key: rand(32) }, slot: passkeySlot() });
		expect(wrong.status).toBe(403);
		expect(((await wrong.json()) as any).error).toBeTruthy();
		const pk = passkeySlot('Phone');
		const added: any = await (await post(p.jar, '/protection/slots', { unlock: unlockWith(p.file), slot: pk })).json();
		expect(added.slot).toMatchObject({ id: pk.id, kind: 'passkey', label: 'Phone' });

		const del = (unlock: unknown) => api(p.jar, `/protection/slots/${pk.id}`, { method: 'DELETE', body: JSON.stringify({ unlock }) });
		expect((await del({ slotId: p.file.id, key: rand(32) })).status).toBe(403);
		expect(await (await del(unlockWith(p.file))).json()).toEqual({ removed: pk.id });
		expect((await del(unlockWith(p.file))).status).toBe(404);
		expect((await api(p.jar, `/protection/slots/${p.file.id}`, { method: 'DELETE', body: JSON.stringify({ unlock: unlockWith(p.file) }) })).status).toBe(400);
	});

	it('rotate and disable', async () => {
		const p = await enabled();
		await api(p.jar, '/secrets/OPENAI', { method: 'PUT', body: JSON.stringify({ value: VALUE, domains: ['api.openai.com'] }) });
		const before: any = await (await api(p.jar, '/protection')).json();
		const next = fileSlot();
		const rotated: any = await (await post(p.jar, '/protection/rotate', { unlock: unlockWith(p.file), file: next })).json();
		expect(rotated.keyPairId).not.toBe(before.keyPairId);
		expect(rotated.slots).toEqual([expect.objectContaining({ id: next.id, kind: 'file' })]);
		expect((await post(p.jar, '/protection/disable', { unlock: unlockWith(p.file) })).status).toBe(403);
		expect(await (await post(p.jar, '/protection/disable', { unlock: unlockWith(next) })).json()).toEqual({ state: 'none' });
		const list: any = await (await api(p.jar, '/secrets')).json();
		expect(list.secrets[0]).toMatchObject({ tag: 'OPENAI', hint: '…1234' });
		expect(list.secrets[0].broken).toBeUndefined();
	});

	it('a malformed key or slot is a 400, not a 500', async () => {
		const p = await signedIn();
		expect((await post(p.jar, '/protection/enable', { slots: 'nope' })).status).toBe(400);
		expect((await post(p.jar, '/protection/enable', { slots: [{ ...fileSlot(), key: 'garbage!' }] })).status).toBe(400);
		expect((await post(p.jar, '/protection/enable', { slots: [fileSlot(), passkeySlot('x'.repeat(65))] })).status).toBe(400);
		const e = await enabled();
		expect((await post(e.jar, '/protection/slots', { unlock: { slotId: e.file.id, key: 'short' }, slot: passkeySlot() })).status).toBe(400);
		expect((await post(e.jar, '/protection/slots', { unlock: 'x', slot: passkeySlot() })).status).toBe(400);
		expect((await post(e.jar, '/protection/slots', { unlock: unlockWith(e.file), slot: { kind: 'passkey' } })).status).toBe(400);
		expect((await post(e.jar, '/protection/rotate', { unlock: unlockWith(e.file), file: passkeySlot() })).status).toBe(400);
	});

	it('cross-origin protection writes are refused', async () => {
		const p = await signedIn();
		const res = await call('/admin/api/protection/enable', {
			method: 'POST',
			headers: { Cookie: p.jar.header(), Origin: 'https://evil.test', 'Content-Type': 'application/json' },
			body: JSON.stringify({ slots: [fileSlot()] }),
		});
		expect(res.status).toBe(403);
	});

	it("a suspended account can't enable", async () => {
		const p = await signedIn();
		await setSuspended(env, p.id, true);
		expect((await post(p.jar, '/protection/enable', { slots: [fileSlot()] })).status).toBe(403);
	});

	it('the secrets list marks keys saved before protection', async () => {
		const p = await signedIn();
		await api(p.jar, '/secrets/OPENAI', { method: 'PUT', body: JSON.stringify({ value: VALUE, domains: ['api.openai.com'] }) });
		await post(p.jar, '/protection/enable', { slots: [fileSlot()] });
		const list: any = await (await api(p.jar, '/secrets')).json();
		expect(list.secrets[0]).toMatchObject({ tag: 'OPENAI', preProtection: true, hint: '…1234' });
	});
	it('the key manager carries the protection card and its script, and never a wrapped key', async () => {
		const p = await enabled();
		const html = await (await call('/admin', { headers: { Cookie: p.jar.header() } })).text();
		expect(html).toContain('id="protection"');
		expect(html).toContain(`data-user="${p.id}"`);
		expect(html).toContain('Vault.unlockWidget');
		expect(html).toContain("api('/protection' + path");
		expect(html).toContain('if (s.unprotected)');
		const raw = await storedProtection(env.SECRETS_KV, p.id);
		expect(html).not.toContain(raw.record.slots[0].wrapped.ct);
		expect(html).not.toContain(p.file.key);
	});

	// Same device, same user handle: an authenticator replaces its passkey, leaving a slot nothing can open.
	// The browser check (test/e2e) drives this with real virtual authenticators.
	it("a new passkey excludes the account's passkeys, and says when the device already has one", async () => {
		const p = await enabled();
		const html = await (await call('/admin', { headers: { Cookie: p.jar.header(), 'Accept-Language': 'en' } })).text();
		expect(html).toContain('excludeCredentials');
		expect(html).toContain("InvalidStateError') throw new Error('passkeyExists')");
		expect(html).toContain('already has a passkey for this account');
	});
});
