/**
 * An attacker with an account of their own who knows a victim's tag name, but not the victim's account,
 * tries to use the victim's key. Every route goes through the real Worker: OAuth tokens for /mcp, signed
 * session cookies for /admin/api.
 */
import { runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { REJOIN_COOLDOWN_MS } from '../src/accounts';
import { userUsage } from '../src/usage';
import { runFlow, tokenFor } from './flow';
import { call, env, fake, Jar, newUser, ORIGIN, useFakeNetwork } from './helpers';

useFakeNetwork();

const VICTIM_VALUE = 'sk-victim-CANDYCANDY-1234';
const ATTACKER_VALUE = 'sk-attacker-OWNOWNOWN-5678';

interface Person {
	id: number;
	login: string;
	jar: Jar;
	token: string;
}

/** A GitHub user signed in to the key manager and connected as an MCP client. */
async function person(u: { id: number; login: string } = newUser()): Promise<Person> {
	fake.githubUser = { id: u.id, login: u.login, created_at: '2020-01-01T00:00:00Z' };
	const jar = new Jar();
	const login = jar.take(await call('/admin/login'));
	const state = new URL(login.headers.get('Location')!).searchParams.get('state')!;
	jar.take(await call(`/callback/admin?code=abc&state=${state}`, { headers: { Cookie: jar.header() } }));
	const token = await tokenFor(await runFlow());
	return { ...u, jar, token };
}

const api = (p: Person | Jar, path: string, init: RequestInit = {}) =>
	call(`/admin/api${path}`, {
		...init,
		headers: { Cookie: (p instanceof Jar ? p : p.jar).header(), Origin: ORIGIN, 'Content-Type': 'application/json', ...(init.headers || {}) },
	});

const saveKey = (p: Person, tag: string, value: string, domains: string[]) =>
	api(p, `/secrets/${tag}`, { method: 'PUT', body: JSON.stringify({ value, domains, allowIn: ['header'] }) });

async function rpc(token: string, method: string, params: unknown = {}) {
	const res = await call('/mcp', {
		method: 'POST',
		headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
	});
	return { status: res.status, body: res.status === 200 ? ((await res.json()) as any) : await res.text() };
}

async function useTag(token: string, url: string, tag = 'CANDY_KEY') {
	const { body } = await rpc(token, 'tools/call', { name: 'call_api_with_tag', arguments: { url, headers: { Authorization: `Bearer {{${tag}}}` } } });
	return { isError: body.result.isError === true, text: body.result.content[0].text as string };
}

/** Every request the Worker sends out, flattened to text, so a key anywhere in it is found. */
function captureUpstream() {
	const seen: string[] = [];
	fake.upstream = async (req) => {
		seen.push(`${req.method} ${req.url}\n${[...req.headers].map(([k, v]) => `${k}: ${v}`).join('\n')}\n${await req.text()}`);
		return new Response('ok');
	};
	return { seen, leaked: () => seen.some((s) => s.includes(VICTIM_VALUE)) };
}

async function pendingOf(p: Person, tag = 'CANDY_KEY') {
	const list: any = await (await api(p, '/secrets')).json();
	return list.secrets.find((s: any) => s.tag === tag);
}

/** The victim holds CANDY_KEY for api.github.com, in headers only. */
async function victimAndAttacker() {
	const victim = await person();
	expect((await saveKey(victim, 'CANDY_KEY', VICTIM_VALUE, ['api.github.com'])).status).toBe(200);
	const attacker = await person();
	return { victim, attacker };
}

describe("an attacker who knows the victim's tag but not the victim's account", () => {
	it("can't use the tag: it isn't one of the attacker's keys, and nothing is sent", async () => {
		const { attacker } = await victimAndAttacker();
		const up = captureUpstream();
		const res = await useTag(attacker.token, 'https://api.github.com/repos/o/r');
		expect(res).toMatchObject({ isError: true });
		expect(res.text).toContain('not registered');
		expect(up.seen).toHaveLength(0);
	});

	it("doesn't see the victim's tags in the tool list", async () => {
		const { attacker } = await victimAndAttacker();
		const tools = JSON.stringify((await rpc(attacker.token, 'tools/list')).body);
		expect(tools).not.toContain('CANDY_KEY');
		expect(tools).not.toContain('1234');
	});

	it("can't send tagless calls to the victim's hosts", async () => {
		const { attacker } = await victimAndAttacker();
		const up = captureUpstream();
		const { body } = await rpc(attacker.token, 'tools/call', { name: 'call_api_with_tag', arguments: { url: 'https://api.github.com/repos/o/r' } });
		expect(body.result.isError).toBe(true);
		expect(up.seen).toHaveLength(0);
	});

	it('registering the same tag gets the attacker their own key, never the victim\'s', async () => {
		const { victim, attacker } = await victimAndAttacker();
		expect((await saveKey(attacker, 'CANDY_KEY', ATTACKER_VALUE, ['api.github.com'])).status).toBe(200);
		const up = captureUpstream();
		expect((await useTag(attacker.token, 'https://api.github.com/repos/o/r')).isError).toBe(false);
		expect(up.seen.join('\n')).toContain(ATTACKER_VALUE);
		expect(up.leaked()).toBe(false);
		// The victim's key is untouched.
		expect((await pendingOf(victim)).hint).toBe('…1234');
	});

	it("can't put a host in the victim's approval list for the victim to approve by mistake", async () => {
		const { victim, attacker } = await victimAndAttacker();
		await saveKey(attacker, 'CANDY_KEY', ATTACKER_VALUE, ['api.github.com']);
		const up = captureUpstream();
		expect((await useTag(attacker.token, 'https://evil.example.com/')).text).toContain("isn't approved");
		expect((await pendingOf(attacker)).pending).toEqual(['evil.example.com']);
		expect((await pendingOf(victim)).pending).toEqual([]);
		expect(up.seen).toHaveLength(0);
	});

	it("can't see, overwrite, delete, approve or reject the victim's key and hosts", async () => {
		const { victim, attacker } = await victimAndAttacker();
		// The victim's own agent asked for a new host: it waits for the victim's approval.
		expect((await useTag(victim.token, 'https://evil.example.com/')).text).toContain("isn't approved");
		expect((await pendingOf(victim)).pending).toEqual(['evil.example.com']);

		expect(await (await api(attacker, '/secrets')).json()).toEqual({ secrets: [] });
		const approve = await api(attacker, '/secrets/CANDY_KEY/approve', { method: 'POST', body: JSON.stringify({ host: 'evil.example.com' }) });
		expect(approve.status).toBe(404);
		expect((await api(attacker, '/secrets/CANDY_KEY/pending/evil.example.com', { method: 'DELETE' })).status).toBe(404);
		expect((await api(attacker, '/secrets/CANDY_KEY', { method: 'DELETE' })).status).toBe(404);

		const after = await pendingOf(victim);
		expect(after).toMatchObject({ hint: '…1234', domains: ['api.github.com'] });
		expect(after.pending).toEqual(['evil.example.com']);
		expect(after.approved).toEqual([]);

		const up = captureUpstream();
		expect((await useTag(victim.token, 'https://evil.example.com/')).isError).toBe(true);
		expect(up.leaked()).toBe(false);
	});

	it("approving a host for the attacker's own same-named key doesn't open it for the victim's", async () => {
		const { victim, attacker } = await victimAndAttacker();
		await saveKey(attacker, 'CANDY_KEY', ATTACKER_VALUE, ['api.github.com']);
		await useTag(attacker.token, 'https://evil.example.com/');
		const approve = await api(attacker, '/secrets/CANDY_KEY/approve', { method: 'POST', body: JSON.stringify({ host: 'evil.example.com' }) });
		expect(approve.status).toBe(200);

		const up = captureUpstream();
		expect((await useTag(attacker.token, 'https://evil.example.com/')).isError).toBe(false);
		expect((await useTag(victim.token, 'https://evil.example.com/')).isError).toBe(true);
		expect(up.seen.join('\n')).toContain(ATTACKER_VALUE);
		expect(up.leaked()).toBe(false);
	});

	it("can't disconnect the victim's agents", async () => {
		const { victim, attacker } = await victimAndAttacker();
		const grants: any = await (await api(victim, '/grants')).json();
		expect(grants.grants.length).toBeGreaterThan(0);
		for (const g of grants.grants) await api(attacker, `/grants/${g.id}`, { method: 'DELETE' });
		expect((await rpc(victim.token, 'tools/list')).status).toBe(200);
		expect(((await (await api(victim, '/grants')).json()) as any).grants).toHaveLength(grants.grants.length);
	});

	it("can't turn their own session cookie into the victim's", async () => {
		const { victim, attacker } = await victimAndAttacker();
		const raw = attacker.jar.header().match(/__Host-admin-session=([^;]+)/)![1];
		const [payload, sig] = raw.split('.');
		const data = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
		const forged = btoa(JSON.stringify({ ...data, id: victim.id })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
		const jar = new Jar();
		jar.take(new Response(null, { headers: { 'Set-Cookie': `__Host-admin-session=${forged}.${sig}; Path=/` } }));
		expect((await api(jar, '/secrets')).status).toBe(401);
	});

	it("can't turn their own MCP token into the victim's", async () => {
		const { victim, attacker } = await victimAndAttacker();
		const parts = attacker.token.split(':');
		expect(parts).toHaveLength(3);
		const victimPrefix = victim.token.split(':')[0];
		for (const forged of [
			[victimPrefix, parts[1], parts[2]].join(':'),
			[parts[0], victim.token.split(':')[1], parts[2]].join(':'),
		]) {
			expect((await rpc(forged, 'tools/list')).status).toBe(401);
		}
	});

	it("can't reach the operator's routes", async () => {
		const { attacker } = await victimAndAttacker();
		expect((await api(attacker, '/operator/users')).status).toBe(403);
	});
});

describe('an account deleted and signed up again with the same GitHub ID', () => {
	it('starts empty: no keys, no hosts, and the old token and session stay dead', async () => {
		const before = await person();
		expect((await saveKey(before, 'CANDY_KEY', VICTIM_VALUE, ['api.github.com'])).status).toBe(200);
		await useTag(before.token, 'https://approved.example.com/');
		await useTag(before.token, 'https://waiting.example.com/');
		const approve = await api(before, '/secrets/CANDY_KEY/approve', { method: 'POST', body: JSON.stringify({ host: 'approved.example.com' }) });
		expect(approve.status).toBe(200);
		expect(await pendingOf(before)).toMatchObject({ pending: ['waiting.example.com'], approved: ['approved.example.com'] });

		const oldSession = before.jar.header();
		const deleted = await api(before, '/account', { method: 'DELETE', body: JSON.stringify({ confirm: before.login }) });
		expect(deleted.status).toBe(200);
		const staleJar = new Jar();
		staleJar.take(new Response(null, { headers: { 'Set-Cookie': `${oldSession}; Path=/` } }));
		expect((await api(staleJar, '/secrets')).status).toBe(401);
		expect((await rpc(before.token, 'tools/list')).status).not.toBe(200);

		// Signing in again at once is held off while KV catches up with the deletion.
		fake.githubUser = { id: before.id, login: before.login, created_at: '2020-01-01T00:00:00Z' };
		const early = new Jar();
		const login = early.take(await call('/admin/login'));
		const state = new URL(login.headers.get('Location')!).searchParams.get('state')!;
		const refused = await call(`/callback/admin?code=abc&state=${state}`, { headers: { Cookie: early.header() } });
		expect(refused.status).toBe(403);
		expect(await refused.text()).toContain('just deleted');
		// The cooldown passes.
		await runInDurableObject(userUsage(env, before.id), async (_, state) => {
			state.storage.sql.exec("UPDATE meta SET v = ? WHERE k = 'closed'", String(Date.now() - REJOIN_COOLDOWN_MS));
		});

		const after = await person({ id: before.id, login: before.login });
		expect(await (await api(after, '/secrets')).json()).toEqual({ secrets: [] });
		expect((await rpc(before.token, 'tools/list')).status).not.toBe(200);

		// The same tag again: none of the old key's approvals or waiting hosts carry over.
		expect((await saveKey(after, 'CANDY_KEY', ATTACKER_VALUE, ['api.github.com'])).status).toBe(200);
		expect(await pendingOf(after)).toMatchObject({ hint: '…5678', pending: [], approved: [] });
		const up = captureUpstream();
		expect((await useTag(after.token, 'https://approved.example.com/')).text).toContain("isn't approved");
		expect(up.seen).toHaveLength(0);
	});
});
