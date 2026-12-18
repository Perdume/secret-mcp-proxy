/**
 * secret-mcp-proxy
 *
 * A remote MCP server that lets AI agents call external APIs with {{TAG}} placeholders instead of real
 * API keys. Anyone with a GitHub account (older than MIN_GITHUB_ACCOUNT_AGE_DAYS) can sign up; each user
 * has their own keys. The Worker swaps a tag for the real value only when the request goes to a domain
 * (and a placement) allowed for that key, and masks the value in everything it sends back.
 *
 * Access: OAuth 2.1 (@cloudflare/workers-oauth-provider). An MCP client adds <origin>/mcp, the user
 * approves it on the consent page and signs in with GitHub (first sign-in creates the account, accounts.ts).
 * Keys are managed at /admin and stored per user, encrypted, in KV (store.ts). Usage limits and the
 * suspension flag live in the Usage Durable Object (usage.ts). Operators get /admin/operator (operator.ts).
 *
 * Bindings and secrets (wrangler.jsonc / `wrangler secret put`, or .dev.vars locally):
 *   OAUTH_KV, SECRETS_KV                       KV namespaces
 *   USAGE                                      Durable Object namespace (class Usage): limits, daily budgets, flags
 *   PUBLIC_LIMITER, WRITE_LIMITER              rate-limit bindings (pre-sign-in endpoints per IP, admin writes per user)
 *   OPERATOR_GITHUB_IDS                        var: comma-separated GitHub numeric IDs of the operators
 *   limit vars (optional)                      see config.ts
 *   GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET     the GitHub OAuth App (callback URLs: <origin>/callback, <origin>/callback/admin)
 *   MASTER_KEY                                 32 random bytes, base64: per-user encryption keys are derived from it
 *   COOKIE_SECRET                              32+ random characters: signs the admin session
 */

import { AuthorizationError, CimdFetchError, OAuthProvider, authorizationErrorRedirect, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { handleAdmin, handleAdminCallback, type AdminEnv } from './admin';
import { signIn, signupMessage } from './accounts';
import { limits, operatorDetails, securityContact } from './config';
import { legalPage } from './legal';
import { GithubSignInError, githubAuthorizeUrl, githubSignIn, pkcePair } from './github';
import { handleConnectUnlock, startUnlock } from './connect-unlock';
import { handleMcp } from './mcp';
import { readProtection, slotMeta, type Unlocked } from './protection';
import { fromB64u } from './vault';
import { globalUsage, userUsage } from './usage';
import { langSwitch, resolveLocale, t } from './i18n';
import { consentPage, errorPage, landingPage, securityPage } from './pages';
import { iconResponse } from './icon';
export { Usage } from './usage';

export interface Env extends AdminEnv {
	OAUTH_KV: KVNamespace;
	SECRETS_KV: KVNamespace;
	OAUTH_PROVIDER: OAuthHelpers;
	PUBLIC_LIMITER: RateLimit;
}

export interface AuthProps {
	login: string;
	githubId: number;
	/** With key protection on: the account's private key (PKCS8, base64url) and its key pair ID. */
	vault?: { kp: string; pk: string };
}

const SCOPE = 'mcp';
const REFRESH_TOKEN_TTL = 30 * 24 * 60 * 60;

// ---------- /authorize: consent first, then GitHub ----------

function renderAuthError(request: Request, err: unknown): Response {
	const locale = resolveLocale(request);
	if (err instanceof AuthorizationError && err.redirectTo) return Response.redirect(err.redirectTo, 302);
	if (err instanceof AuthorizationError) return errorPage(locale, err.description);
	if (err instanceof CimdFetchError) return errorPage(locale, t(locale, 'err.cimd'));
	throw err;
}

async function authorizeGet(request: Request, env: Env): Promise<Response> {
	try {
		const oauth = env.OAUTH_PROVIDER;
		const authRequest = await oauth.parseAuthRequest(request);
		const details = await oauth.describeConsent(authRequest); // first: a failed lookup leaves nothing in KV
		const consent = await oauth.beginConsent(authRequest);
		return consentPage(resolveLocale(request), details, consent.handle, consent.headers);
	} catch (err) {
		return renderAuthError(request, err);
	}
}

async function authorizePost(request: Request, env: Env): Promise<Response> {
	try {
		const oauth = env.OAUTH_PROVIDER;
		const form = await request.formData();
		const handle = String(form.get('handle') ?? '');
		if (form.get('decision') !== 'approve') {
			const denied = await oauth.denyConsent(request, handle);
			denied.headers.set('Location', denied.redirectTo);
			return new Response(null, { status: 302, headers: denied.headers });
		}
		// Only now, after consent in this browser, does the GitHub redirect start (confused-deputy protection).
		const approved = await oauth.approveConsent(request, handle, { scope: [SCOPE] });
		const { verifier, challenge } = await pkcePair();
		const { state, headers } = await oauth.beginUpstream(approved.request, { data: { verifier }, headers: approved.headers });
		headers.set('Location', githubAuthorizeUrl(env, { redirectUri: `${new URL(request.url).origin}/callback`, state, challenge }));
		return new Response(null, { status: 302, headers });
	} catch (err) {
		return renderAuthError(request, err);
	}
}

async function githubCallback(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	let resumed;
	try {
		resumed = await env.OAUTH_PROVIDER.finishUpstream<{ verifier: string }>(request);
	} catch (err) {
		return renderAuthError(request, err);
	}
	const { request: original, data, headers } = resumed;

	if (url.searchParams.get('error')) {
		headers.set('Location', authorizationErrorRedirect(original, 'access_denied', 'GitHub sign-in was cancelled'));
		return new Response(null, { status: 302, headers });
	}

	let user;
	try {
		user = await githubSignIn(env, { code: url.searchParams.get('code'), redirectUri: `${url.origin}/callback`, verifier: data.verifier });
	} catch (err) {
		if (!(err instanceof GithubSignInError)) throw err;
		headers.set('Location', authorizationErrorRedirect(original, 'access_denied', err.message));
		return new Response(null, { status: 302, headers });
	}

	const locale = resolveLocale(request);
	const signed = await signIn(env, user);
	if (!signed.ok) return errorPage(locale, signupMessage(locale, signed), 403, headers);
	if (signed.account.suspended) return errorPage(locale, t(locale, 'err.accountSuspended'), 403, headers);
	// Each connection writes a grant and tokens to KV, whose free daily write quota the whole service shares.
	if (!(await userUsage(env, user.id).hitDaily('writes', limits(env).dailyWrites)).ok) {
		return errorPage(locale, t(locale, 'err.connectLimit'), 429, headers);
	}
	// With key protection on, the agent gets the private key in its grant, so the user unlocks first.
	const protection = await readProtection(env, user.id);
	if (protection.state === 'broken') return errorPage(locale, t(locale, 'err.protect.broken'), 409, headers);
	if (protection.state === 'on') {
		return startUnlock(env, request, { authRequest: original, user: { id: user.id, login: user.login }, slots: slotMeta(protection.record) }, headers);
	}

	const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
		request: original,
		userId: `github-${user.id}`, // the library forbids ":" in user IDs
		metadata: { login: user.login },
		scope: original.scope,
		props: { login: user.login, githubId: user.id } satisfies AuthProps,
	});
	headers.set('Location', redirectTo);
	return new Response(null, { status: 302, headers });
}

/** The private key a grant carries, or null for a grant made without key protection (or a malformed one). */
function vaultFrom(props: AuthProps): Unlocked | null {
	const v = props.vault;
	if (!v || typeof v.kp !== 'string' || typeof v.pk !== 'string') return null;
	try {
		return { keyPairId: v.kp, privateKey: fromB64u(v.pk) };
	} catch {
		return null;
	}
}

// ---------- everything that is not /mcp or the provider's own endpoints ----------

const defaultHandler = {
	async fetch(request: Request, env: Env): Promise<Response> {
		const switched = langSwitch(request);
		if (switched) return switched;
		const url = new URL(request.url);
		const path = url.pathname;
		const icon = iconResponse(request, path);
		if (icon) return icon;

		if (path === '/authorize') {
			if (request.method === 'GET') return authorizeGet(request, env);
			if (request.method === 'POST') return authorizePost(request, env);
			return new Response('Method Not Allowed', { status: 405 });
		}
		if (path === '/callback' && request.method === 'GET') return githubCallback(request, env);
		if (path === '/callback/unlock' && request.method === 'POST') return handleConnectUnlock(request, env);
		if (path === '/callback/admin' && request.method === 'GET') return handleAdminCallback(request, env);
		if (path === '/admin' || path.startsWith('/admin/')) return handleAdmin(request, env);
		if (path === '/' && request.method === 'GET') return landingPage(resolveLocale(request), url.origin, limits(env));
		if (path === '/security' && request.method === 'GET') return securityPage(resolveLocale(request), securityContact(env));
		if ((path === '/privacy' || path === '/terms') && request.method === 'GET') return legalPage(resolveLocale(request), path === '/privacy' ? 'privacy' : 'terms', operatorDetails(env));
		return new Response('Not Found', { status: 404 });
	},
};

const apiHandler = {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const props = (ctx as ExecutionContext & { props: AuthProps }).props;
		// A token outlives a suspension or an account deletion, so the account is checked on every request,
		// in the Durable Object (strongly consistent), which also counts the request against a daily budget.
		const admitted = await userUsage(env, props.githubId).admit(limits(env).dailyRequests);
		if (!admitted.ok) {
			if (admitted.reason === 'day') {
				const message = `Over today's limit of ${limits(env).dailyRequests} MCP requests. Try again after midnight UTC.`;
				return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32002, message } }, { status: 429, headers: { 'Retry-After': String(admitted.retryAfterSec) } });
			}
			const message = admitted.reason === 'suspended' ? 'This account has been suspended.' : 'This account was deleted. Connect again.';
			return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32001, message } }, { status: 403 });
		}
		return handleMcp(request, env, { id: props.githubId, login: props.login, vault: vaultFrom(props) });
	},
};

// The resource URL (token audience) has to be absolute, so build one provider per origin:
// the workers.dev URL in production, http://localhost:8787 under `wrangler dev`.
const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
	let provider = providers.get(origin);
	if (!provider) {
		provider = new OAuthProvider<Env>({
			apiRoute: '/mcp',
			apiHandler,
			defaultHandler,
			authorizeEndpoint: '/authorize',
			tokenEndpoint: '/oauth/token',
			clientRegistrationEndpoint: '/oauth/register',
			scopesSupported: [SCOPE],
			requiredScopes: [SCOPE],
			resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
			clientIdMetadataDocumentEnabled: true,
			// No last-good copy of each client ID document in KV: anyone can name any URL, and each copy is a write.
			clientIdMetadataDocumentFallback: false,
			refreshTokenTTL: REFRESH_TOKEN_TTL,
		});
		providers.set(origin, provider);
	}
	return provider;
}

/**
 * OAUTH_KV for the OAuth library, minus its deletes of client ID document copies. No copies are kept
 * (clientIdMetadataDocumentFallback: false), yet it still deletes one whenever a document URL redirects or
 * answers 410: a delete that anyone can cause by naming such a URL, out of the daily KV quota.
 */
function withoutCimdDeletes(kv: KVNamespace): KVNamespace {
	return new Proxy(kv, {
		get(target, prop) {
			if (prop === 'delete') return async (key: string) => (key.startsWith('cimd:') ? undefined : target.delete(key));
			const value = (target as any)[prop];
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
}

// Endpoints anyone can hit before signing in, each of which writes to KV or calls GitHub: per-IP limit.
const PUBLIC_PATHS = new Set(['/oauth/register', '/oauth/token', '/authorize', '/callback', '/callback/admin', '/callback/unlock', '/admin/login']);

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Plain http goes to https. The OAuth provider refuses an http resource URL anywhere but a loopback host,
 * and threw on every plain-http request (500s from crawlers and probes). 308 keeps the method for API calls.
 */
function toHttps(url: URL, method: string): Response | null {
	if (url.protocol !== 'http:' || LOOPBACK_HOSTS.has(url.hostname)) return null;
	const location = `https://${url.host}${url.pathname}${url.search}`;
	return new Response(null, { status: method === 'GET' || method === 'HEAD' ? 301 : 308, headers: { Location: location } });
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const insecure = toHttps(url, request.method);
		if (insecure) return insecure;
		if (PUBLIC_PATHS.has(url.pathname)) {
			const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
			const { success } = await env.PUBLIC_LIMITER.limit({ key: `ip:${ip}` });
			if (!success) return new Response(t(resolveLocale(request), 'err.tooManyRequests'), { status: 429, headers: { 'Retry-After': '60' } });
		}
		// Each registration writes a client record to KV, and each consent page a transaction: daily budgets
		// keep pages anyone can open from eating the service's KV write quota.
		if (url.pathname === '/oauth/register' && request.method === 'POST') {
			const hit = await globalUsage(env).hitDaily('register', limits(env).dailyRegistrations);
			if (!hit.ok) return new Response(t(resolveLocale(request), 'err.registerLimit'), { status: 429, headers: { 'Retry-After': String(hit.retryAfterSec) } });
		}
		if (url.pathname === '/authorize' && request.method === 'GET') {
			const hit = await globalUsage(env).hitDaily('connect', limits(env).dailyConnects);
			if (!hit.ok) return new Response(t(resolveLocale(request), 'err.connectStartLimit'), { status: 429, headers: { 'Retry-After': String(hit.retryAfterSec) } });
		}
		return providerFor(url.origin).fetch(request, { ...env, OAUTH_KV: withoutCimdDeletes(env.OAUTH_KV) }, ctx);
	},
} satisfies ExportedHandler<Env>;
