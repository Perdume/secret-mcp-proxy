import { describe, expect, it } from 'vitest';
import { deleteAccount, getAccount, setSuspended } from '../src/accounts';
import type { Env } from '../src/index';
import { call, closedLimiter, env, fake, newUser, ORIGIN, useFakeNetwork } from './helpers';
import { runFlow, tokenFor } from './flow';
import { t } from '../src/i18n';
import { escapeHtml } from '../src/escape';

useFakeNetwork();

const listTools = (token: string) =>
	call('/mcp', {
		method: 'POST',
		headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
	});

function asGithubUser(created_at = '2020-01-01T00:00:00Z') {
	const u = newUser();
	fake.githubUser = { id: u.id, login: u.login, created_at };
	return u;
}

describe('OAuth', () => {
	it('challenges unauthenticated MCP requests and publishes discovery metadata', async () => {
		const res = await call('/mcp', { method: 'POST', body: '{}' });
		expect(res.status).toBe(401);
		expect(res.headers.get('WWW-Authenticate')).toContain('resource_metadata');
		const meta: any = await (await call('/.well-known/oauth-authorization-server')).json();
		expect(meta.authorization_endpoint).toBe(`${ORIGIN}/authorize`);
		expect(meta.registration_endpoint).toBe(`${ORIGIN}/oauth/register`);
	});

	it('runs register → consent → GitHub → token → MCP call for any old-enough GitHub account', async () => {
		const u = asGithubUser();
		const flow = await runFlow();
		expect(flow.consentHtml).toContain('Test Client');
		expect(flow.consentHtml).toContain('your keys');
		expect(flow.toGithub.host).toBe('github.com');
		expect(flow.toGithub.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/callback`);
		expect(flow.back.status).toBe(302);
		const toClient = new URL(flow.back.headers.get('Location')!);
		expect(toClient.origin + toClient.pathname).toBe(flow.redirectUri);
		expect(toClient.searchParams.get('state')).toBe('client-state');
		expect(await getAccount(env, u.id)).toMatchObject({ id: u.id, login: u.login });

		const res = await listTools(await tokenFor(flow));
		expect(res.status).toBe(200);
		expect(await res.text()).toContain('call_api_with_tag');
	});

	it('refuses new GitHub accounts at the callback', async () => {
		asGithubUser(new Date(Date.now() - 5 * 24 * 3600_000).toISOString());
		const { back } = await runFlow();
		expect(back.status).toBe(403);
		expect(back.headers.get('Location')).toBeNull();
		expect(await back.text()).toContain('30 days old');
	});

	it('refuses tokens of suspended or deleted accounts', async () => {
		const a = asGithubUser();
		const tokenA = await tokenFor(await runFlow());
		await setSuspended(env, a.id, true);
		const suspended = await listTools(tokenA);
		expect(suspended.status).toBe(403);
		expect(((await suspended.json()) as any).error.code).toBe(-32001);

		const b = asGithubUser();
		const tokenB = await tokenFor(await runFlow());
		await deleteAccount(env, b.id, async () => {}); // grants left in place on purpose
		const deleted = await listTools(tokenB);
		expect(deleted.status).toBe(403);
		const deletedBody: any = await deleted.json();
		expect(deletedBody.error.code).toBe(-32001);
		expect(deletedBody.error.message).toContain('deleted');
	});

	it('refuses a suspended account at the callback', async () => {
		const u = asGithubUser();
		await runFlow();
		await setSuspended(env, u.id, true);
		expect((await runFlow()).back.status).toBe(403);
	});

	it('caps MCP requests per user per day', async () => {
		asGithubUser();
		const token = await tokenFor(await runFlow());
		const capped = { ...env, MCP_DAILY_REQUEST_LIMIT: '2' };
		const send = () => call('/mcp', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) }, capped);
		expect((await send()).status).toBe(200);
		expect((await send()).status).toBe(200);
		const over = await send();
		expect(over.status).toBe(429);
		const overBody: any = await over.json();
		expect(overBody.error.code).toBe(-32002);
		expect(overBody.error.message).toContain('2 MCP requests');
	});

	it('caps sign-ins per user per day and client registrations per day', async () => {
		asGithubUser();
		const capped = { ...env, DAILY_WRITE_LIMIT: '1' };
		expect((await runFlow(capped)).back.status).toBe(302);
		expect((await runFlow(capped)).back.status).toBe(429);
		const noRegistrations = { ...env, DAILY_REGISTRATION_LIMIT: '0' };
		const reg = await call('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://c.test/cb'] }) }, noRegistrations);
		expect(reg.status).toBe(429);
	});

	it('rate-limits endpoints reachable before sign-in', async () => {
		const limited = { ...env, PUBLIC_LIMITER: closedLimiter };
		expect((await call('/oauth/register', { method: 'POST', body: '{}' }, limited)).status).toBe(429);
		expect((await call('/authorize?client_id=x', {}, limited)).status).toBe(429);
		expect((await call('/admin/login', {}, limited)).status).toBe(429);
		expect((await call('/callback?state=x', {}, limited)).status).toBe(429);
		expect((await call('/callback/unlock', { method: 'POST', body: '{}' }, limited)).status).toBe(429);
		expect((await call('/', {}, limited)).status).toBe(200);
		expect((await call('/mcp', { method: 'POST', body: '{}' }, limited)).status).toBe(401);
	});
});

describe('sign-in refusals', () => {
	it("explain a too-new account in the visitor's language", async () => {
		asGithubUser(new Date(Date.now() - 5 * 24 * 3600_000).toISOString());
		const { back } = await runFlow(env, { country: 'CN' });
		expect(await back.text()).toContain(escapeHtml(t('zh', 'err.signup.tooNew', { days: 30 })));
	});
});

describe('consent page', () => {
	it('escapes the client name in Japanese and offers no language switch', async () => {
		asGithubUser();
		const { consentHtml } = await runFlow(env, { clientName: '<b>x</b>', country: 'JP' });
		expect(consentHtml).toContain('&#60;b&#62;x');
		expect(consentHtml).not.toContain('<b>x');
		expect(consentHtml).toContain('lang="ja"');
		expect(consentHtml).not.toContain('?lang=');
	});
});

describe('landing page', () => {
	it('explains how to connect, the trust model and the limits', async () => {
		const html = await (await call('/')).text();
		expect(html).toContain(`${ORIGIN}/mcp`);
		expect(html).toContain('operator');
		expect(html).toContain('500 calls a day');
		expect(html).toContain('delete your account');
		expect(html).toContain('30 days old');
	});
});

// KV's free plan allows 1,000 writes a day for the whole service, and these pages are open to anyone.
describe('KV writes anyone can cause before signing in', () => {
	/** OAUTH_KV with every put and delete recorded. */
	function countingOauthKv(e: Env = env) {
		const ops: string[] = [];
		const kv = e.OAUTH_KV;
		const wrapped = new Proxy(kv, {
			get(target, prop) {
				if (prop === 'put' || prop === 'delete') {
					return async (key: string, ...rest: unknown[]) => {
						ops.push(`${String(prop)} ${key}`);
						return (target as any)[prop](key, ...rest);
					};
				}
				const v = (target as any)[prop];
				return typeof v === 'function' ? v.bind(target) : v;
			},
		});
		return { env: { ...e, OAUTH_KV: wrapped } as Env, ops };
	}

	const authorizeUrl = (clientId: string, redirectUri = 'https://client.test/callback') =>
		'/authorize?' +
		new URLSearchParams({
			response_type: 'code',
			client_id: clientId,
			redirect_uri: redirectUri,
			scope: 'mcp',
			state: 's',
			code_challenge: 'x'.repeat(43),
			code_challenge_method: 'S256',
			resource: `${ORIGIN}/mcp`,
		}).toString();

	it('caps consent pages per day, since each one stores a transaction', async () => {
		const reg: any = await (
			await call('/oauth/register', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ redirect_uris: ['https://client.test/callback'], token_endpoint_auth_method: 'none' }),
			})
		).json();
		const { env: noConnects, ops } = countingOauthKv({ ...env, DAILY_CONNECT_LIMIT: '0' } as Env);
		const res = await call(authorizeUrl(reg.client_id), {}, noConnects);
		expect(res.status).toBe(429);
		expect(ops).toEqual([]);
	});

	it('keeps no copy of client ID metadata documents in KV, and deletes none', async () => {
		const docId = 'https://client.test/oauth/meta.json';
		const movedId = 'https://client.test/oauth/moved.json';
		fake.upstream = (req) => {
			if (req.url === docId) {
				return Response.json(
					{ client_id: docId, client_name: 'Doc Client', redirect_uris: ['https://client.test/callback'], token_endpoint_auth_method: 'none' },
					{ headers: { 'Cache-Control': 'max-age=60' } },
				);
			}
			if (req.url === movedId) return new Response(null, { status: 302, headers: { Location: 'https://elsewhere.test/' } });
			return new Response('no', { status: 404 });
		};
		const { env: e, ops } = countingOauthKv();
		expect((await call(authorizeUrl(docId), {}, e)).status).toBe(200);
		await call(authorizeUrl(movedId), {}, e);
		expect(ops.filter((op) => !op.startsWith('put transaction:'))).toEqual([]);
	});
});
