import { describe, expect, it, vi } from 'vitest';
import { signIn } from '../src/accounts';
import { BROKEN_MESSAGE, LOCKED_MESSAGE } from '../src/mcp';
import type { NewSlot } from '../src/protection';
import { disableProtection, enableProtection, rotateProtection, unlockAccount } from '../src/protection-ops';
import { putSecret } from '../src/store';
import * as vault from '../src/vault';
import { postUnlock, runFlow, tokenFor, unlocked, unlockPageData } from './flow';
import { call, env, fake, newUser, useFakeNetwork, setStoredProtection } from './helpers';

useFakeNetwork();

const VALUE = 'sk-protected-ABCDEFGHIJ-4321';
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const newFile = (): NewSlot => ({ id: vault.b64u(rand(16)), kind: 'file', key: rand(32) });

async function rpc(token: string, method: string, params: unknown = {}) {
	const res = await call('/mcp', {
		method: 'POST',
		headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
	});
	return { status: res.status, body: (await res.json()) as any };
}

const useKey = (token: string) =>
	rpc(token, 'tools/call', { name: 'call_api_read', arguments: { url: 'https://api.upstream.test/v1/echo', headers: { Authorization: 'Bearer {{OPENAI}}' } } });

function captureUpstream() {
	const seen: string[] = [];
	fake.upstream = async (req) => {
		const auth = req.headers.get('Authorization') ?? '';
		seen.push(auth);
		return Response.json({ youSent: auth });
	};
	return seen;
}

async function account() {
	const u = newUser();
	fake.githubUser = { id: u.id, login: u.login, created_at: '2020-01-01T00:00:00Z' };
	await signIn(env, { id: u.id, login: u.login, createdAt: '2020-01-01T00:00:00Z' });
	return u;
}

/** Connects an agent; for a protected account, unlocks with `file`. */
async function connect(file?: NewSlot) {
	const flow = await runFlow();
	if (!file) return tokenFor(flow);
	const { sealed } = await unlockPageData(flow);
	const res = await postUnlock(flow, { sealed, slotId: file.id, key: vault.b64u(file.key) });
	const { redirectTo } = (await res.json()) as { redirectTo: string };
	return tokenFor(unlocked(flow, redirectTo));
}

const saveKey = (id: number) => putSecret(env, id, 'OPENAI', { value: VALUE, domains: ['api.upstream.test'] }, 20);

describe('calls with a protected account', () => {
	it('connected with an unlock, a protected key is injected and masked in the response', async () => {
		const u = await account();
		const file = newFile();
		await enableProtection(env, u.id, [file]);
		await saveKey(u.id);
		const token = await connect(file);
		const seen = captureUpstream();
		const { body } = await useKey(token);
		expect(body.result.isError).toBeUndefined();
		expect(seen).toEqual([`Bearer ${VALUE}`]);
		expect(body.result.content[0].text).not.toContain(VALUE);
		expect(body.result.content[0].text).toContain('[REDACTED:OPENAI]');
	});

	it('connected before protection was turned on, a call returns the reconnect message and sends nothing', async () => {
		const u = await account();
		await saveKey(u.id);
		const token = await connect();
		await enableProtection(env, u.id, [newFile()]);
		const seen = captureUpstream();
		const { status, body } = await useKey(token);
		expect(status).toBe(200);
		expect(body.result.isError).toBe(true);
		expect(body.result.content[0].text).toBe(LOCKED_MESSAGE);
		expect(seen).toEqual([]);
		// Tags stay listable while the values are locked.
		const keys = JSON.stringify((await rpc(token, 'tools/call', { name: 'list_keys', arguments: {} })).body);
		expect(keys).toContain('{{OPENAI}}');
	});

	it('after the lock is replaced, an older connection gets the reconnect message', async () => {
		const u = await account();
		const file = newFile();
		await enableProtection(env, u.id, [file]);
		await saveKey(u.id);
		const token = await connect(file);
		const opened = await unlockAccount(env, u.id, file.id, file.key);
		if (!opened.ok) throw new Error('unlock');
		const next = newFile();
		await rotateProtection(env, u.id, opened.unlocked, next);
		const seen = captureUpstream();
		expect((await useKey(token)).body.result.content[0].text).toBe(LOCKED_MESSAGE);
		expect(seen).toEqual([]);
		const fresh = await connect(next);
		expect((await useKey(fresh)).body.result.isError).toBeUndefined();
		expect(seen).toEqual([`Bearer ${VALUE}`]);
	});

	it('after protection is turned off, an older protected connection works again', async () => {
		const u = await account();
		const file = newFile();
		await enableProtection(env, u.id, [file]);
		await saveKey(u.id);
		const token = await connect(file);
		const opened = await unlockAccount(env, u.id, file.id, file.key);
		if (!opened.ok) throw new Error('unlock');
		await disableProtection(env, u.id, opened.unlocked);
		const seen = captureUpstream();
		expect((await useKey(token)).body.result.isError).toBeUndefined();
		expect(seen).toEqual([`Bearer ${VALUE}`]);
	});

	it('a broken record gives the integrity message', async () => {
		const u = await account();
		await saveKey(u.id);
		const token = await connect();
		await setStoredProtection(env.SECRETS_KV, u.id, { record: { v: 1, mode: 'none' }, mac: 'forged' });
		const seen = captureUpstream();
		const { body } = await useKey(token);
		expect(body.result.isError).toBe(true);
		expect(body.result.content[0].text).toBe(BROKEN_MESSAGE);
		expect(seen).toEqual([]);
	});

	it("tools/list, list_keys, ping and initialize don't decrypt", async () => {
		const u = await account();
		const file = newFile();
		await enableProtection(env, u.id, [file]);
		await saveKey(u.id);
		const token = await connect(file);
		// ECDH is what costs; the OAuth library itself decrypts the grant's props on every request.
		const derive = vi.spyOn(crypto.subtle, 'deriveBits');
		expect((await rpc(token, 'initialize', { protocolVersion: '2025-06-18' })).status).toBe(200);
		expect((await rpc(token, 'ping')).status).toBe(200);
		expect((await rpc(token, 'tools/list')).status).toBe(200);
		const keys = await rpc(token, 'tools/call', { name: 'list_keys', arguments: {} });
		expect(JSON.stringify(keys.body)).toContain('{{OPENAI}}');
		expect(derive).not.toHaveBeenCalled();
	});
});
