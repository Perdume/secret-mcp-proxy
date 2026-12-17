import { describe, expect, it } from 'vitest';
import { getAccount, setSuspended } from '../src/accounts';
import { createSessionCookieValue } from '../src/admin';
import { th } from '../src/i18n';
import { loadSecrets } from '../src/store';
import { runFlow, tokenFor } from './flow';
import { userUsage } from '../src/usage';
import { call, closedLimiter, env, fake, Jar, newUser, OPERATOR_ID, ORIGIN, useFakeNetwork } from './helpers';

useFakeNetwork();

function asGithubUser(created_at = '2020-01-01T00:00:00Z') {
	const u = newUser();
	fake.githubUser = { id: u.id, login: u.login, created_at };
	return u;
}

async function signIn() {
	const jar = new Jar();
	const login = jar.take(await call('/admin/login'));
	const state = new URL(login.headers.get('Location')!).searchParams.get('state')!;
	const cb = jar.take(await call(`/callback/admin?code=abc&state=${state}`, { headers: { Cookie: jar.header() } }));
	return { jar, cb };
}

const api = (jar: Jar, path: string, init: RequestInit = {}, e = env) =>
	call(`/admin/api${path}`, { ...init, headers: { Cookie: jar.header(), Origin: ORIGIN, 'Content-Type': 'application/json', ...(init.headers || {}) } }, e);
const putKey = (jar: Jar, tag: string, value: string, domains = ['api.new.test'], e = env) =>
	api(jar, `/secrets/${tag}`, { method: 'PUT', body: JSON.stringify({ value, domains, allowIn: ['header'] }) }, e);

describe('admin page', () => {
	it('lets any old-enough GitHub account sign in and manage only its own keys', async () => {
		const alice = asGithubUser();
		const a = await signIn();
		expect(a.cb.status).toBe(302);
		expect(a.cb.headers.get('Location')).toBe('/admin');
		const page = await (await call('/admin', { headers: { Cookie: a.jar.header() } })).text();
		expect(page).toContain('Add a key');
		expect(page).toContain(alice.login);
		expect(page).not.toContain('Allowing every domain');

		expect((await putKey(a.jar, 'NEW_KEY', 'new-secret-value-9876')).status).toBe(200);
		const list = await (await api(a.jar, '/secrets')).text();
		expect(list).toContain('NEW_KEY');
		expect(list).toContain('…9876');
		expect(list).not.toContain('new-secret-value-9876');

		asGithubUser();
		const b = await signIn();
		expect(await (await api(b.jar, '/secrets')).json()).toEqual({ secrets: [] });
		expect((await api(b.jar, '/secrets/NEW_KEY', { method: 'DELETE' })).status).toBe(404);
		expect((await api(a.jar, '/secrets/NEW_KEY', { method: 'DELETE' })).status).toBe(200);
	});

	it('has no scope choice and an optional domains field', async () => {
		asGithubUser();
		const a = await signIn();
		const page = await (await call('/admin', { headers: { Cookie: a.jar.header() } })).text();
		expect(page).not.toContain('name="scope"');
		expect(page).toContain(th('en', 'manager.domainsHint'));
		expect(page).toContain('id="pending-notice"');
		expect(page).toMatch(/<textarea id="domains"[^>]*>/);
		expect(page).not.toMatch(/<div id="domains-box" hidden>/);
	});

	it('saves a key with no domains', async () => {
		asGithubUser();
		const a = await signIn();
		expect((await putKey(a.jar, 'EMPTY', 'empty-secret-value-123', [])).status).toBe(200);
		const list: any = await (await api(a.jar, '/secrets')).json();
		expect(list.secrets.find((s: any) => s.tag === 'EMPTY')).toMatchObject({ domains: [], pending: [], approved: [] });
	});

	it('refuses new and banned accounts at sign-in', async () => {
		asGithubUser(new Date(Date.now() - 3 * 24 * 3600_000).toISOString());
		const young = await signIn();
		expect(young.cb.status).toBe(403);
		expect(await young.cb.text()).toContain('30 days old');

		const banned = asGithubUser();
		await signIn();
		await setSuspended(env, banned.id, true);
		const { deleteAccount } = await import('../src/accounts');
		await deleteAccount(env, banned.id, async () => {});
		expect((await signIn()).cb.status).toBe(403);
	});

	it('shows usage, and lists and revokes connected agents', async () => {
		asGithubUser();
		const token = await tokenFor(await runFlow());
		const { jar } = await signIn();
		const me: any = await (await api(jar, '/me')).json();
		expect(me).toMatchObject({ suspended: false, operator: false, usage: { today: 0, daily: 500, perMinute: 30 } });

		const grants: any = await (await api(jar, '/grants')).json();
		expect(grants.grants).toHaveLength(1);
		expect(grants.grants[0].clientName).toBe('Test Client');
		expect((await api(jar, `/grants/${grants.grants[0].id}`, { method: 'DELETE' })).status).toBe(200);
		expect(((await (await api(jar, '/grants')).json()) as any).grants).toHaveLength(0);

		const mcp = await call('/mcp', {
			method: 'POST',
			headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
		});
		expect(mcp.status).toBe(401);
	});

	it('deletes the account after typing the login', async () => {
		const u = asGithubUser();
		const { jar } = await signIn();
		await putKey(jar, 'GONE', 'gone-secret-value-1234');
		expect((await api(jar, '/account', { method: 'DELETE', body: JSON.stringify({ confirm: 'wrong' }) })).status).toBe(400);
		const res = await api(jar, '/account', { method: 'DELETE', body: JSON.stringify({ confirm: u.login }) });
		expect(res.status).toBe(200);
		jar.take(res);
		expect(await getAccount(env, u.id)).toBeNull();
		expect(await loadSecrets(env, u.id, null)).toEqual({});
		expect((await api(jar, '/me')).status).toBe(401);
	});

	it('lets a suspended user delete keys but not add them', async () => {
		const u = asGithubUser();
		const { jar } = await signIn();
		await putKey(jar, 'KEEP', 'keep-secret-value-1234');
		await setSuspended(env, u.id, true);
		expect(((await (await api(jar, '/me')).json()) as any).suspended).toBe(true);
		const put = await putKey(jar, 'MORE', 'more-secret-value-1234');
		expect(put.status).toBe(403);
		expect(((await put.json()) as any).error).toContain('suspended');
		const inKorean = await api(jar, '/secrets/MORE', { method: 'PUT', headers: { Cookie: `${jar.header()}; lang=ko` }, body: JSON.stringify({ value: 'more-secret-value-1234', domains: ['a.test'] }) });
		expect(((await inKorean.json()) as any).error).toContain('정지');
		expect((await api(jar, '/secrets/KEEP', { method: 'DELETE' })).status).toBe(200);
		expect(await (await call('/admin', { headers: { Cookie: jar.header() } })).text()).toContain('This account has been suspended');
	});

	it('lists, approves and rejects pending hosts', async () => {
		const u = asGithubUser();
		const { jar } = await signIn();
		expect((await putKey(jar, 'NEW', 'new-secret-value-1234', [])).status).toBe(200);
		await userUsage(env, u.id).addPending('NEW', 'b.test');
		await userUsage(env, u.id).addPending('NEW', 'a.test');
		const row = async () => ((await (await api(jar, '/secrets')).json()) as any).secrets.find((s: any) => s.tag === 'NEW');
		expect(await row()).toMatchObject({ domains: [], pending: ['a.test', 'b.test'], approved: [] });
		const ok = await api(jar, '/secrets/NEW/approve', { method: 'POST', body: JSON.stringify({ host: 'a.test' }) });
		expect(ok.status).toBe(200);
		expect(await ok.json()).toEqual({ approved: { tag: 'NEW', host: 'a.test' } });
		expect(await row()).toMatchObject({ pending: ['b.test'], approved: ['a.test'] });
		expect((await api(jar, '/secrets/NEW/pending/b.test', { method: 'DELETE' })).status).toBe(200);
		expect((await api(jar, '/secrets/NEW/pending/b.test', { method: 'DELETE' })).status).toBe(404);
		expect((await api(jar, '/secrets/NEW/approved/a.test', { method: 'DELETE' })).status).toBe(200);
		expect((await api(jar, '/secrets/NEW/approved/a.test', { method: 'DELETE' })).status).toBe(404);
		expect(await row()).toMatchObject({ pending: [], approved: [] });
	});

	it('approves only pending, approvable hosts within the cap', async () => {
		const u = asGithubUser();
		const { jar } = await signIn();
		await putKey(jar, 'NEW', 'new-secret-value-1234', []);
		const approve = (tag: string, host: unknown) => api(jar, `/secrets/${tag}/approve`, { method: 'POST', body: JSON.stringify({ host }) });
		expect((await approve('NEW', 'x.test')).status).toBe(404);
		expect((await approve('NOPE', 'x.test')).status).toBe(404);
		await userUsage(env, u.id).addPending('NEW', '*.x.test');
		const wild = await approve('NEW', '*.x.test');
		expect(wild.status).toBe(400);
		expect(((await wild.json()) as any).error).toBe(th('en', 'err.admin.notApprovable'));
		expect((await approve('NEW', 42)).status).toBe(400);
		await putKey(jar, 'FULL', 'full-secret-value-1234', Array.from({ length: 10 }, (_, i) => `d${i}.test`));
		await userUsage(env, u.id).addPending('FULL', 'more.test');
		const full = await approve('FULL', 'more.test');
		expect(full.status).toBe(400);
		expect(((await full.json()) as any).error).toBe(th('en', 'err.store.tooManyDomains', { max: 10 }));
	});

	it('refuses cross-site approval and suspended accounts', async () => {
		const u = asGithubUser();
		const { jar } = await signIn();
		await putKey(jar, 'NEW', 'new-secret-value-1234', []);
		await userUsage(env, u.id).addPending('NEW', 'a.test');
		const crossSite = await call('/admin/api/secrets/NEW/approve', { method: 'POST', headers: { Cookie: jar.header(), 'Content-Type': 'application/json' }, body: JSON.stringify({ host: 'a.test' }) });
		expect(crossSite.status).toBe(403);
		await setSuspended(env, u.id, true);
		expect((await api(jar, '/secrets/NEW/approve', { method: 'POST', body: JSON.stringify({ host: 'a.test' }) })).status).toBe(403);
		expect((await userUsage(env, u.id).hostPairs()).approved).toEqual([]);
	});

	it('deleting a key forgets its approvals', async () => {
		const u = asGithubUser();
		const { jar } = await signIn();
		await putKey(jar, 'NEW', 'new-secret-value-1234', []);
		await userUsage(env, u.id).addPending('NEW', 'a.test');
		await userUsage(env, u.id).addPending('NEW', 'p.test');
		await api(jar, '/secrets/NEW/approve', { method: 'POST', body: JSON.stringify({ host: 'a.test' }) });
		expect((await api(jar, '/secrets/NEW', { method: 'DELETE' })).status).toBe(200);
		await putKey(jar, 'NEW', 'new-secret-value-1234', []);
		const list = ((await (await api(jar, '/secrets')).json()) as any).secrets;
		expect(list.find((s: any) => s.tag === 'NEW')).toMatchObject({ pending: [], approved: [] });
	});

	// A usage object whose host-forgetting fails: deleting must then keep the key (or the account's keys),
	// never leave approvals behind for a key that is gone.
	const failingHostCleanup = () => ({
		...env,
		USAGE: {
			idFromName: (n: string) => env.USAGE.idFromName(n),
			get: (id: DurableObjectId) => {
				const real = env.USAGE.get(id) as any;
				return new Proxy(real, {
					get: (t, p) => (p === 'forgetTag' || p === 'forgetAllHosts' ? async () => { throw new Error('usage object unavailable'); } : t[p]),
				});
			},
		},
	});

	it('keeps the key when its approvals could not be forgotten', async () => {
		const u = asGithubUser();
		const { jar } = await signIn();
		await putKey(jar, 'NEW', 'new-secret-value-1234', []);
		await userUsage(env, u.id).addPending('NEW', 'a.test');
		await api(jar, '/secrets/NEW/approve', { method: 'POST', body: JSON.stringify({ host: 'a.test' }) });
		const res = await api(jar, '/secrets/NEW', { method: 'DELETE' }, failingHostCleanup() as any).catch(() => null);
		expect(res?.status ?? 500).toBe(500);
		expect(Object.keys(await loadSecrets(env, u.id, null))).toEqual(['NEW']);
	});

	it('keeps the keys when an account\'s approvals could not be forgotten', async () => {
		const u = asGithubUser();
		const { jar } = await signIn();
		await putKey(jar, 'NEW', 'new-secret-value-1234', []);
		const res = await api(jar, '/account', { method: 'DELETE', body: JSON.stringify({ confirm: u.login }) }, failingHostCleanup() as any).catch(() => null);
		expect(res?.status ?? 500).toBe(500);
		expect(Object.keys(await loadSecrets(env, u.id, null))).toEqual(['NEW']);
	});

	it('rate-limits writes', async () => {
		asGithubUser();
		const { jar } = await signIn();
		const res = await putKey(jar, 'SLOW', 'slow-secret-value-1234', ['api.new.test'], { ...env, WRITE_LIMITER: closedLimiter });
		expect(res.status).toBe(429);
	});

	it('caps key writes per user per day', async () => {
		asGithubUser();
		const { jar } = await signIn();
		const capped = { ...env, DAILY_WRITE_LIMIT: '1' };
		expect((await putKey(jar, 'ONE', 'one-secret-value-1234', ['api.new.test'], capped)).status).toBe(200);
		expect((await putKey(jar, 'TWO', 'two-secret-value-1234', ['api.new.test'], capped)).status).toBe(429);
	});

	it('refuses missing sessions, forged state, cross-site writes and expired sessions', async () => {
		expect((await call('/admin/api/secrets')).status).toBe(401);
		expect(await (await call('/admin')).text()).toContain('Sign in with GitHub');

		const jar = new Jar();
		jar.take(await call('/admin/login'));
		expect((await call('/callback/admin?code=abc&state=forged', { headers: { Cookie: jar.header() } })).status).toBe(400);

		const u = asGithubUser();
		await signIn();
		const session = `__Host-admin-session=${await createSessionCookieValue(env, u.id)}`;
		const crossSite = await call('/admin/api/secrets/NEW_KEY', {
			method: 'PUT',
			headers: { Cookie: session, Origin: 'https://evil.test', 'Content-Type': 'application/json' },
			body: JSON.stringify({ value: 'evil-value-123', domains: ['evil.test'] }),
		});
		expect(crossSite.status).toBe(403);

		const expired = `__Host-admin-session=${await createSessionCookieValue(env, u.id, Date.now() - 9 * 3600_000)}`;
		expect((await call('/admin/api/secrets', { headers: { Cookie: expired } })).status).toBe(401);
	});
});

describe('operator page', () => {
	async function operator() {
		fake.githubUser = { id: OPERATOR_ID, login: 'operator', created_at: '2020-01-01T00:00:00Z' };
		return (await signIn()).jar;
	}
	async function allUsers(jar: Jar) {
		const users: any[] = [];
		let cursor: string | undefined;
		let last: any;
		do {
			last = await (await api(jar, `/operator/users${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`)).json();
			users.push(...last.users);
			cursor = last.cursor;
		} while (cursor);
		return { users, seats: last.seats, maxUsers: last.maxUsers };
	}

	it('only operators can open the operator page and API', async () => {
		asGithubUser();
		const { jar } = await signIn();
		expect((await call('/admin/operator', { headers: { Cookie: jar.header() } })).status).toBe(403);
		expect((await api(jar, '/operator/users')).status).toBe(403);
		const op = await operator();
		const page = await call('/admin/operator', { headers: { Cookie: op.header() } });
		expect(page.status).toBe(200);
		expect(await page.text()).toContain('Users');
		expect(await (await call('/admin', { headers: { Cookie: op.header() } })).text()).toContain('/admin/operator');
	});

	it('lists users with key counts and usage but no key values or domains', async () => {
		const u = asGithubUser();
		const { jar } = await signIn();
		await putKey(jar, 'LISTED', 'listed-secret-value-1234', ['secret-domain.test']);
		const op = await operator();
		const res = await allUsers(op);
		const row = res.users.find((x) => x.id === u.id);
		expect(row).toMatchObject({ login: u.login, keys: 1, today: 0, last30Total: 0, suspended: false });
		expect(res.maxUsers).toBe(200);
		expect(res.seats).toBeGreaterThan(0);
		const raw = JSON.stringify(res);
		expect(raw).not.toContain('listed-secret-value-1234');
		expect(raw).not.toContain('secret-domain.test');
	});

	it('suspends and unsuspends a user', async () => {
		const u = asGithubUser();
		const { jar } = await signIn();
		const op = await operator();
		const suspend = (v: boolean) => api(op, `/operator/users/${u.id}/suspension`, { method: 'POST', body: JSON.stringify({ suspended: v }) });
		expect((await suspend(true)).status).toBe(200);
		expect(((await (await api(jar, '/me')).json()) as any).suspended).toBe(true);
		expect((await suspend(false)).status).toBe(200);
		expect(((await (await api(jar, '/me')).json()) as any).suspended).toBe(false);
		expect((await api(op, `/operator/users/${u.id}/suspension`, { method: 'POST', body: JSON.stringify({ suspended: 'yes' }) })).status).toBe(400);
	});

	it('lists bans of deleted accounts and lifts them', async () => {
		const u = asGithubUser();
		const { jar } = await signIn();
		const op = await operator();
		await api(op, `/operator/users/${u.id}/suspension`, { method: 'POST', body: JSON.stringify({ suspended: true }) });
		await api(jar, '/account', { method: 'DELETE', body: JSON.stringify({ confirm: u.login }) });
		const banned = async () => {
			const out: any[] = [];
			let cursor: string | undefined;
			do {
				const page: any = await (await api(op, `/operator/banned${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`)).json();
				out.push(...page.banned);
				cursor = page.cursor;
			} while (cursor);
			return out;
		};
		expect((await banned()).find((b) => b.id === u.id)).toMatchObject({ login: u.login, hasAccount: false });
		expect((await api(op, `/operator/users/${u.id}/suspension`, { method: 'POST', body: JSON.stringify({ suspended: false }) })).status).toBe(200);
		expect((await banned()).some((b) => b.id === u.id)).toBe(false);
		expect(await (await call('/admin/operator', { headers: { Cookie: op.header() } })).text()).toContain('Suspension records');
	});

	it('cannot suspend an operator', async () => {
		const op = await operator();
		const res = await api(op, `/operator/users/${OPERATOR_ID}/suspension`, { method: 'POST', body: JSON.stringify({ suspended: true }) });
		expect(res.status).toBe(400);
		expect(((await res.json()) as any).error).toContain('Operator accounts');
	});
});
