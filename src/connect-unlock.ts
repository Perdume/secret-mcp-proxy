/**
 * Connecting an agent to an account with key protection on.
 *
 * After GitHub sign-in, /callback does not complete the authorization for a protected account. It shows an
 * unlock page instead, carrying the library's validated auth request sealed (AES-GCM under a key derived from
 * COOKIE_SECRET) in a hidden field: an auth request can be larger than a cookie holds. A short-lived cookie
 * holds only a random nonce that the sealed request names, binding it to this browser. Nothing goes to KV.
 *
 * The page's script sends the sealed request with a slot ID and slot key to POST /callback/unlock. The server
 * opens the private key, puts it into the grant's props (which the OAuth library encrypts under the agent's
 * token) and forgets it. The slot key is never stored or logged.
 */

import type { AuthRequest } from '@cloudflare/workers-oauth-provider';
import { getAccount } from './accounts';
import { json, sameOrigin } from './admin';
import { resolveLocale, scriptMessages, t, type Locale } from './i18n';
import { CONNECT_UNLOCK_SCRIPT, VAULT_SCRIPT } from './client-vault';
import type { AuthProps, Env } from './index';
import { escapeHtml, htmlResponse } from './pages';
import type { SlotMeta } from './protection';
import { unlockAccount } from './protection-ops';
import { userUsage } from './usage';
import { b64u, fromB64u } from './vault';

export const PENDING_COOKIE = '__Host-connect-unlock';
export const PENDING_TTL_SEC = 600;
const MAX_BODY_BYTES = 64 * 1024;

export interface Pending {
	request: AuthRequest;
	user: { id: number; login: string };
	nonce: string;
	exp: number;
}

const te = new TextEncoder();

async function pendingKey(env: { COOKIE_SECRET: string }, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
	if (!env.COOKIE_SECRET || env.COOKIE_SECRET.length < 32) throw new Error('COOKIE_SECRET must be at least 32 characters');
	const base = await crypto.subtle.importKey('raw', te.encode(env.COOKIE_SECRET), 'HKDF', false, ['deriveKey']);
	return crypto.subtle.deriveKey(
		{ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: te.encode('secret-mcp-proxy:connect-unlock:v1') },
		base,
		{ name: 'AES-GCM', length: 256 },
		false,
		[usage],
	);
}

export async function sealPending(env: { COOKIE_SECRET: string }, p: Pending): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await pendingKey(env, 'encrypt'), te.encode(JSON.stringify(p))));
	return `${b64u(iv)}.${b64u(ct)}`;
}

/** The pending request, or null if it doesn't open, names another nonce, or has expired. */
export async function openPending(env: { COOKIE_SECRET: string }, sealed: unknown, nonce: string | null, now = Date.now()): Promise<Pending | null> {
	if (typeof sealed !== 'string' || !nonce) return null;
	const [iv, ct, extra] = sealed.split('.');
	if (!iv || !ct || extra !== undefined) return null;
	try {
		const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64u(iv) }, await pendingKey(env, 'decrypt'), fromB64u(ct));
		const p = JSON.parse(new TextDecoder().decode(pt)) as Pending;
		return p.nonce === nonce && typeof p.exp === 'number' && p.exp > now ? p : null;
	} catch {
		return null;
	}
}

function readCookie(request: Request, name: string): string | null {
	for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
		const i = part.indexOf('=');
		if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null;
	}
	return null;
}

const pendingCookie = (value: string, maxAge: number) => `${PENDING_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Strict`;

/** For /callback: seal the request and show the unlock page. */
export async function startUnlock(
	env: Env,
	request: Request,
	data: { authRequest: AuthRequest; user: { id: number; login: string }; slots: SlotMeta[] },
	headers: Headers,
): Promise<Response> {
	const nonce = b64u(crypto.getRandomValues(new Uint8Array(16)));
	const sealed = await sealPending(env, { request: data.authRequest, user: data.user, nonce, exp: Date.now() + PENDING_TTL_SEC * 1000 });
	headers.append('Set-Cookie', pendingCookie(nonce, PENDING_TTL_SEC));
	const locale = resolveLocale(request);
	const script = `const T = ${scriptMessages(locale, 'js.vault.')};\n${VAULT_SCRIPT}\n${CONNECT_UNLOCK_SCRIPT}`;
	return unlockPage(locale, { sealed, userId: data.user.id, login: data.user.login, slots: data.slots }, headers, script);
}

/** Slot metadata for the page's script: IDs, kinds, labels, salts, iterations and credential IDs. Never a wrapped key. */
export function unlockPage(locale: Locale, data: { sealed: string; userId: number; login: string; slots: SlotMeta[] }, headers: Headers, script?: string): Response {
	const slots = data.slots.map(({ id, kind, label, salt, iterations, credentialId }) => ({ id, kind, label, salt, iterations, credentialId }));
	return htmlResponse({
		locale,
		title: t(locale, 'unlock.title'),
		width: 'narrow',
		headers,
		script,
		body: `<h1>${escapeHtml(t(locale, 'unlock.heading', { login: data.login }))}</h1>
<div class="card" id="unlock" data-user="${data.userId}" data-login="${escapeHtml(data.login)}" data-slots="${escapeHtml(JSON.stringify(slots))}">
<p>${escapeHtml(t(locale, 'unlock.intro'))}</p>
<input type="hidden" id="sealed" value="${escapeHtml(data.sealed)}">
<noscript><p class="warn">${escapeHtml(t(locale, 'unlock.noScript'))}</p></noscript>
</div>`,
	});
}

/** POST /callback/unlock: JSON { sealed, slotId, key } → { redirectTo } or { error }. */
export async function handleConnectUnlock(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	const locale = resolveLocale(request);
	const fail = (key: Parameters<typeof t>[1], status: number) => json({ error: t(locale, key), code: key }, status);
	if (!sameOrigin(request, url)) return fail('err.unlock.origin', 403);

	if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BODY_BYTES) return fail('err.unlock.tooLarge', 413);
	const text = await request.text();
	if (text.length > MAX_BODY_BYTES) return fail('err.unlock.tooLarge', 413);
	let body: { sealed?: unknown; slotId?: unknown; key?: unknown };
	try {
		body = JSON.parse(text);
	} catch {
		return fail('err.admin.jsonRequired', 400);
	}
	if (!body || typeof body !== 'object' || typeof body.slotId !== 'string' || typeof body.key !== 'string') return fail('err.admin.jsonRequired', 400);
	let slotKey: Uint8Array;
	try {
		slotKey = fromB64u(body.key);
	} catch {
		return fail('err.admin.jsonRequired', 400);
	}
	if (slotKey.length !== 32) return fail('err.admin.jsonRequired', 400);

	const pending = await openPending(env, body.sealed, readCookie(request, PENDING_COOKIE));
	if (!pending) return fail('err.unlock.expired', 400);

	const { id, login } = pending.user;
	const account = await getAccount(env, id);
	if (!account || (await userUsage(env, id).isClosed())) return fail('err.account.deleted', 403);
	if (account.suspended) return fail('err.accountSuspended', 403);

	const result = await unlockAccount(env, id, body.slotId, slotKey);
	if (!result.ok) {
		if (result.reason === 'limited') return fail('err.protect.tooManyAttempts', 429);
		if (result.reason === 'off') return fail('err.unlock.expired', 409);
		return fail('err.protect.wrongKey', 403);
	}

	const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
		request: pending.request,
		userId: `github-${id}`,
		metadata: { login },
		scope: pending.request.scope,
		props: { login, githubId: id, vault: { kp: result.unlocked.keyPairId, pk: b64u(result.unlocked.privateKey) } } satisfies AuthProps,
	});
	const headers = new Headers();
	headers.append('Set-Cookie', pendingCookie('', 0));
	return json({ redirectTo }, 200, headers);
}
