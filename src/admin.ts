/**
 * /admin: each user's own page, signed in with GitHub (first sign-in creates the account).
 *
 *   GET    /admin                      page (login button, or the key manager)
 *   GET    /admin/login                -> GitHub
 *   GET    /callback/admin             <- GitHub, sets the session cookie
 *   POST   /admin/logout
 *   GET    /admin/api/me               account, usage and limits
 *   GET    /admin/api/secrets          metadata only, never values
 *   PUT    /admin/api/secrets/:TAG     {value, domains[], allowIn[]}; the value is always required
 *   DELETE /admin/api/secrets/:TAG     (also allowed while suspended)
 *   GET    /admin/api/grants           connected agents (OAuth grants)
 *   DELETE /admin/api/grants/:id
 *   DELETE /admin/api/account          {confirm: <login>}: keys, grants, account
 *   /admin/operator, /admin/api/operator/*   operators only (operator.ts)
 *
 * Session: a __Host- cookie, HMAC-signed with COOKIE_SECRET, 8 hours. SameSite=Lax, not Strict: the first
 * /admin load comes at the end of GitHub's redirect chain, where a Strict cookie would not be sent.
 * Writes also require a same-origin Origin header and a JSON body, so another site can't drive them.
 */

import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { AccountError, deleteAccount, getAccount, saveSecret, signIn, signupMessage, type Account, type AccountsEnv } from './accounts';
import { managerPage, loginPage } from './admin-page';
import { isOperator, limits, MAX_DOMAINS_PER_KEY, type ConfigEnv } from './config';
import { GithubSignInError, githubAuthorizeUrl, githubSignIn, pkcePair, randomToken, type GithubEnv } from './github';
import { handleOperatorApi, operatorPage } from './operator';
import { resolveLocale, t, type MessageKey, type Params } from './i18n';
import { errorPage } from './pages';
import { approvableHost, deleteSecret, listSecretInfo, storedRules, TAG_NAME, ValidationError, type StoreEnv } from './store';
import { parseNewSlot, readProtection, slotMeta, type Unlocked } from './protection';
import { addSlot, chooseNone, disableProtection, enableProtection, ProtectionStateError, removeSlot, rotateProtection, unlockAccount } from './protection-ops';
import { fromB64u } from './vault';
import { userUsage } from './usage';

export interface AdminEnv extends GithubEnv, StoreEnv, ConfigEnv, AccountsEnv {
	COOKIE_SECRET: string;
	OAUTH_PROVIDER: OAuthHelpers;
	WRITE_LIMITER: RateLimit;
}

const SESSION_COOKIE = '__Host-admin-session';
const LOGIN_COOKIE = '__Host-admin-login';
const SESSION_SECONDS = 8 * 60 * 60;
const LOGIN_SECONDS = 10 * 60;

// ---------- cookies & session ----------

function getCookie(request: Request, name: string): string | null {
	const header = request.headers.get('Cookie') || '';
	for (const part of header.split(/;\s*/)) {
		const i = part.indexOf('=');
		if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
	}
	return null;
}

function cookie(name: string, value: string, maxAge: number, sameSite: 'Strict' | 'Lax'): string {
	return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}`;
}

const b64url = (bytes: Uint8Array) => {
	let bin = '';
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function hmacKey(env: AdminEnv): Promise<CryptoKey> {
	if (!env.COOKIE_SECRET || env.COOKIE_SECRET.length < 32) throw new Error('COOKIE_SECRET must be at least 32 characters');
	return crypto.subtle.importKey('raw', new TextEncoder().encode(env.COOKIE_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function createSessionCookieValue(env: AdminEnv, id: number, now = Date.now()): Promise<string> {
	const payload = b64url(new TextEncoder().encode(JSON.stringify({ id, exp: Math.floor(now / 1000) + SESSION_SECONDS })));
	const sig = await crypto.subtle.sign('HMAC', await hmacKey(env), new TextEncoder().encode(`session.${payload}`));
	return `${payload}.${b64url(new Uint8Array(sig))}`;
}

async function readSession(env: AdminEnv, request: Request): Promise<number | null> {
	const raw = getCookie(request, SESSION_COOKIE);
	if (!raw) return null;
	const [payload, sig] = raw.split('.');
	if (!payload || !sig) return null;
	try {
		const ok = await crypto.subtle.verify('HMAC', await hmacKey(env), fromB64url(sig), new TextEncoder().encode(`session.${payload}`));
		if (!ok) return null;
		const data = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as { id?: number; exp?: number };
		if (typeof data.id !== 'number' || typeof data.exp !== 'number' || data.exp * 1000 < Date.now()) return null;
		return data.id;
	} catch {
		return null;
	}
}

// ---------- sign-in ----------

async function startLogin(env: AdminEnv, url: URL): Promise<Response> {
	const state = randomToken(24);
	const { verifier, challenge } = await pkcePair();
	const headers = new Headers({ Location: githubAuthorizeUrl(env, { redirectUri: `${url.origin}/callback/admin`, state, challenge }) });
	// Lax so it comes back on GitHub's top-level redirect; bound to this browser, single use.
	headers.append('Set-Cookie', cookie(LOGIN_COOKIE, `${state}.${verifier}`, LOGIN_SECONDS, 'Lax'));
	return new Response(null, { status: 302, headers });
}

export async function handleAdminCallback(request: Request, env: AdminEnv): Promise<Response> {
	const url = new URL(request.url);
	const locale = resolveLocale(request);
	const clear = new Headers();
	clear.append('Set-Cookie', cookie(LOGIN_COOKIE, '', 0, 'Lax'));

	const [expectedState, verifier] = (getCookie(request, LOGIN_COOKIE) || '').split('.');
	const state = url.searchParams.get('state');
	if (!expectedState || !verifier || !state || state !== expectedState) {
		return errorPage(locale, t(locale, 'err.admin.loginExpired'), 400, clear);
	}
	if (url.searchParams.get('error')) return errorPage(locale, t(locale, 'err.admin.githubCancelled'), 400, clear);

	try {
		const user = await githubSignIn(env, { code: url.searchParams.get('code'), redirectUri: `${url.origin}/callback/admin`, verifier });
		const signed = await signIn(env, user);
		if (!signed.ok) return errorPage(locale, signupMessage(locale, signed), 403, clear);
		// Suspended users still get in: they may delete their keys and their account.
		clear.append('Set-Cookie', cookie(SESSION_COOKIE, await createSessionCookieValue(env, user.id), SESSION_SECONDS, 'Lax'));
		clear.set('Location', '/admin');
		return new Response(null, { status: 302, headers: clear });
	} catch (err) {
		if (err instanceof GithubSignInError) return errorPage(locale, t(locale, err.key, err.params), 502, clear);
		throw err;
	}
}

// ---------- API ----------

export function json(data: unknown, status = 200, headers?: Headers): Response {
	const h = headers ?? new Headers();
	h.set('Cache-Control', 'no-store');
	return Response.json(data, { status, headers: h });
}

export function sameOrigin(request: Request, url: URL): boolean {
	return request.headers.get('Origin') === url.origin;
}

async function readJson(request: Request): Promise<any> {
	if (!(request.headers.get('Content-Type') || '').startsWith('application/json')) return undefined;
	try {
		return await request.json();
	} catch {
		return undefined;
	}
}


async function revokeAllGrants(env: AdminEnv, userId: string): Promise<void> {
	let cursor: string | undefined;
	do {
		const page = await env.OAUTH_PROVIDER.listUserGrants(userId, { cursor });
		for (const g of page.items) await env.OAUTH_PROVIDER.revokeGrant(g.id, userId);
		cursor = page.cursor;
	} while (cursor);
}

async function handleApi(request: Request, env: AdminEnv, url: URL, account: Account): Promise<Response> {
	const path = url.pathname.slice('/admin/api'.length);
	const grantUser = `github-${account.id}`;
	const write = request.method !== 'GET';
	const locale = resolveLocale(request);
	const fail = (key: MessageKey, status: number, params?: Params) => json({ error: t(locale, key, params) }, status);

	if (write) {
		if (!sameOrigin(request, url)) return json({ error: 'Cross-origin request refused' }, 403);
		const { success } = await env.WRITE_LIMITER.limit({ key: `user:${account.id}` });
		if (!success) return fail('err.tooManyRequests', 429);
		// KV's free write quota is per day and shared by everyone: a per-user daily budget, operators exempt.
		if (!isOperator(env, account.id) && !(await userUsage(env, account.id).hitDaily('writes', limits(env).dailyWrites)).ok) {
			return fail('err.admin.dailyWrites', 429, { max: limits(env).dailyWrites });
		}
	}

	if (path === '/me' && request.method === 'GET') {
		const cfg = limits(env);
		const stats = await userUsage(env, account.id).stats();
		return json({
			id: account.id,
			login: account.login,
			suspended: account.suspended === true,
			operator: isOperator(env, account.id),
			usage: { today: stats.today, daily: cfg.daily, perMinute: cfg.perMinute, last30: stats.last30 },
			maxTags: cfg.maxTagsPerUser,
		});
	}

	if (path === '/secrets' && request.method === 'GET') {
		const [secrets, pairs] = await Promise.all([listSecretInfo(env, account.id), userUsage(env, account.id).hostPairs()]);
		const hostsOf = (list: { tag: string; host: string }[], tag: string) => list.filter((p) => p.tag === tag).map((p) => p.host).sort();
		return json({ secrets: secrets.map((s) => ({ ...s, pending: hostsOf(pairs.pending, s.tag), approved: hostsOf(pairs.approved, s.tag) })) });
	}

	// Hosts a key may go to beyond its own rules. Approving takes only a host the owner's own agent already
	// tried (it is pending) and no value: the rule that a save must carry the value guards against pointing a
	// key at a host of the attacker's choosing, and here the host was not chosen in this request. Wildcards
	// and public suffixes are never approved: those come only from the edit form, with the value.
	const hostRoute = path.match(/^\/secrets\/([^/]+)\/(approve|pending|approved)(?:\/([^/]+))?$/);
	if (hostRoute) {
		let tag: string;
		let host: string | undefined;
		try {
			tag = decodeURIComponent(hostRoute[1]);
			host = hostRoute[3] === undefined ? undefined : decodeURIComponent(hostRoute[3]);
		} catch {
			return fail('err.admin.badTag', 400);
		}
		const usage = userUsage(env, account.id);
		if (hostRoute[2] === 'approve' && host === undefined && request.method === 'POST') {
			if (account.suspended) return fail('err.admin.suspended', 403);
			const body = await readJson(request);
			if (body === undefined) return fail('err.admin.jsonRequired', 415);
			const rules = TAG_NAME.test(tag) ? await storedRules(env, account.id, tag) : null;
			if (!rules) return fail('err.admin.noSuchTag', 404);
			const asked = body?.host;
			if (typeof asked !== 'string' || !approvableHost(asked)) return fail('err.admin.notApprovable', 400);
			const result = await usage.approve(tag, asked, rules.length);
			if (result === 'not-pending') return fail('err.admin.notPending', 404);
			if (result === 'full') return fail('err.store.tooManyDomains', 400, { max: MAX_DOMAINS_PER_KEY });
			return json({ approved: { tag, host: asked } });
		}
		if (hostRoute[2] === 'pending' && host !== undefined && request.method === 'DELETE') {
			return (await usage.rejectPending(tag, host)) ? json({ rejected: { tag, host } }) : fail('err.admin.notPending', 404);
		}
		if (hostRoute[2] === 'approved' && host !== undefined && request.method === 'DELETE') {
			return (await usage.removeApproved(tag, host)) ? json({ removed: { tag, host } }) : fail('err.admin.notApproved', 404);
		}
		return json({ error: 'Method not allowed' }, 405);
	}

	const secret = path.match(/^\/secrets\/([^/]+)$/);
	if (secret) {
		let tag: string;
		try {
			tag = decodeURIComponent(secret[1]);
		} catch {
			return fail('err.admin.badTag', 400);
		}
		if (!TAG_NAME.test(tag)) return fail('err.store.tagName', 400);
		if (request.method === 'PUT') {
			if (account.suspended) return fail('err.admin.suspended', 403);
			const body = await readJson(request);
			if (body === undefined) return fail('err.admin.jsonRequired', 415);
			try {
				return json({ secret: await saveSecret(env, account.id, tag, { value: body?.value, domains: body?.domains, allowIn: body?.allowIn }, limits(env).maxTagsPerUser) });
			} catch (err) {
				if (err instanceof ValidationError) return fail(err.key, 400, err.params);
				if (err instanceof AccountError) return fail(err.key, 410, err.params);
				throw err;
			}
		}
		if (request.method === 'DELETE') {
			// Approvals first: if that fails the key stays, rather than a later key with this tag inheriting them.
			await userUsage(env, account.id).forgetTag(tag);
			if (!(await deleteSecret(env, account.id, tag))) return fail('err.admin.noSuchTag', 404);
			return json({ deleted: tag });
		}
		return json({ error: 'Method not allowed' }, 405);
	}

	if (path === '/protection' || path.startsWith('/protection/')) {
		return handleProtectionApi(request, env, path.slice('/protection'.length), account, fail);
	}

	if (path === '/grants' && request.method === 'GET') {
		const grants = [];
		let cursor: string | undefined;
		do {
			const page = await env.OAUTH_PROVIDER.listUserGrants(grantUser, { cursor });
			for (const g of page.items) {
				const client = await env.OAUTH_PROVIDER.lookupClient(g.clientId).catch(() => null);
				grants.push({ id: g.id, clientName: client?.clientName || g.clientId, createdAt: new Date(g.createdAt * 1000).toISOString() });
			}
			cursor = page.cursor;
		} while (cursor);
		return json({ grants });
	}

	const grant = path.match(/^\/grants\/([A-Za-z0-9_-]+)$/);
	if (grant && request.method === 'DELETE') {
		await env.OAUTH_PROVIDER.revokeGrant(grant[1], grantUser);
		return json({ revoked: grant[1] });
	}

	if (path === '/account' && request.method === 'DELETE') {
		const body = await readJson(request);
		if (body?.confirm !== account.login) return fail('err.admin.confirmLogin', 400, { login: account.login });
		await deleteAccount(env, account.id, (userId) => revokeAllGrants(env, userId));
		const headers = new Headers();
		headers.append('Set-Cookie', cookie(SESSION_COOKIE, '', 0, 'Lax'));
		return json({ deleted: true }, 200, headers);
	}

	if (path.startsWith('/operator/')) {
		if (!isOperator(env, account.id)) return fail('err.admin.operatorOnly', 403);
		return handleOperatorApi(request, env, path.slice('/operator'.length));
	}

	return json({ error: 'Not found' }, 404);
}

// ---------- key protection ----------

type Fail = (key: MessageKey, status: number, params?: Params) => Response;

/** `{ slotId, key }` from a request body, or null when malformed. */
function parseUnlock(v: unknown): { slotId: string; key: Uint8Array } | null {
	if (!v || typeof v !== 'object') return null;
	const { slotId, key } = v as Record<string, unknown>;
	if (typeof slotId !== 'string' || slotId.length > 64 || typeof key !== 'string') return null;
	try {
		const bytes = fromB64u(key);
		return bytes.length === 32 ? { slotId, key: bytes } : null;
	} catch {
		return null;
	}
}

/**
 * /admin/api/protection. Reading needs nothing more than the session; every change but the first choice
 * needs an unlock in the same request (`unlock: { slotId, key }`), counted against the daily unlock limit.
 * No response carries a wrapped key: slots go out as metadata only.
 */
async function handleProtectionApi(request: Request, env: AdminEnv, sub: string, account: Account, fail: Fail): Promise<Response> {
	if (sub === '' && request.method === 'GET') {
		const state = await readProtection(env, account.id);
		if (state.state !== 'on') return json({ state: state.state, slots: [] });
		return json({ state: 'on', keyPairId: state.record.keyPairId, since: state.record.since, slots: slotMeta(state.record) });
	}
	if (request.method !== 'POST' && request.method !== 'DELETE') return json({ error: 'Method not allowed' }, 405);
	if (account.suspended) return fail('err.admin.suspended', 403);
	const body = await readJson(request);
	if (body === undefined && sub !== '/none') return fail('err.admin.jsonRequired', 415);

	const unlocked = async (): Promise<Unlocked | Response> => {
		const u = parseUnlock(body?.unlock);
		if (!u) return fail('err.protect.slot', 400);
		const r = await unlockAccount(env, account.id, u.slotId, u.key);
		if (r.ok) return r.unlocked;
		if (r.reason === 'limited') return fail('err.protect.tooManyAttempts', 429);
		if (r.reason === 'off') return fail('err.protect.state', 409);
		return fail('err.protect.wrongKey', 403);
	};

	try {
		if (sub === '/none' && request.method === 'POST') {
			await chooseNone(env, account.id);
			return json({ state: 'none' });
		}
		if (sub === '/enable' && request.method === 'POST') {
			if (!Array.isArray(body?.slots) || body.slots.length > 16) return fail('err.protect.slot', 400);
			const done = await enableProtection(env, account.id, body.slots.map(parseNewSlot));
			return json({ state: 'on', ...done });
		}
		if (sub === '/slots' && request.method === 'POST') {
			const slot = parseNewSlot(body?.slot);
			const u = await unlocked();
			if (u instanceof Response) return u;
			return json({ slot: await addSlot(env, account.id, u, slot) });
		}
		const one = sub.match(/^\/slots\/([A-Za-z0-9_-]{1,64})$/);
		if (one && request.method === 'DELETE') {
			const u = await unlocked();
			if (u instanceof Response) return u;
			return (await removeSlot(env, account.id, one[1])) ? json({ removed: one[1] }) : fail('err.protect.noSuchSlot', 404);
		}
		if (sub === '/rotate' && request.method === 'POST') {
			const file = parseNewSlot(body?.file);
			if (file.kind !== 'file') return fail('err.protect.slot', 400);
			const u = await unlocked();
			if (u instanceof Response) return u;
			return json({ state: 'on', ...(await rotateProtection(env, account.id, u, file)) });
		}
		if (sub === '/disable' && request.method === 'POST') {
			const u = await unlocked();
			if (u instanceof Response) return u;
			await disableProtection(env, account.id, u);
			return json({ state: 'none' });
		}
	} catch (err) {
		if (err instanceof ValidationError) return fail(err.key, 400, err.params);
		if (err instanceof ProtectionStateError) return fail(err.key, 409, err.params);
		throw err;
	}
	return json({ error: 'Not found' }, 404);
}

// ---------- routing ----------

export async function handleAdmin(request: Request, env: AdminEnv): Promise<Response> {
	const url = new URL(request.url);
	const locale = resolveLocale(request);

	if (url.pathname === '/admin/login' && request.method === 'GET') return startLogin(env, url);

	if (url.pathname === '/admin/logout' && request.method === 'POST') {
		if (!sameOrigin(request, url)) return new Response('Forbidden', { status: 403 });
		const headers = new Headers({ Location: '/admin' });
		headers.append('Set-Cookie', cookie(SESSION_COOKIE, '', 0, 'Lax'));
		return new Response(null, { status: 303, headers });
	}

	const userId = await readSession(env, request);
	// A deleted account's session cookie may still be around: it no longer signs anyone in.
	const account = userId === null ? null : await getAccount(env, userId);

	if (url.pathname.startsWith('/admin/api/')) {
		if (!account) return json({ error: t(locale, 'err.admin.loginRequired') }, 401);
		return handleApi(request, env, url, account);
	}

	if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });
	if (url.pathname === '/admin' || url.pathname === '/admin/') {
		return account ? managerPage(locale, url.origin, account, isOperator(env, account.id)) : loginPage(locale, limits(env).minAccountAgeDays);
	}
	if (url.pathname === '/admin/operator') {
		if (!account) return loginPage(locale, limits(env).minAccountAgeDays);
		if (!isOperator(env, account.id)) return errorPage(locale, t(locale, 'err.admin.operatorPage'), 403);
		return operatorPage(locale);
	}
	return new Response('Not Found', { status: 404 });
}
