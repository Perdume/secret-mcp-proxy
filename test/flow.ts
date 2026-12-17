/** The MCP client's OAuth flow against the Worker, for tests. */

import type { Env } from '../src/index';
import { b64, call, env, Jar, ORIGIN } from './helpers';

/** register → authorize (consent) → GitHub → callback, as the user in fake.githubUser. */
export async function runFlow(e: Env = env, opts: { clientName?: string; country?: string; state?: string } = {}) {
	/** Where Cloudflare places the browser, which picks the page language. */
	const cf = (opts.country ? { cf: { country: opts.country } } : {}) as RequestInit;
	const redirectUri = 'https://client.test/callback';
	const reg: any = await (
		await call('/oauth/register', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ client_name: opts.clientName ?? 'Test Client', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' }),
		}, e)
	).json();

	const verifier = 'v'.repeat(64);
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
	const challenge = b64(digest).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
	const authorize = new URL(`${ORIGIN}/authorize`);
	authorize.search = new URLSearchParams({
		response_type: 'code',
		client_id: reg.client_id,
		redirect_uri: redirectUri,
		scope: 'mcp',
		state: opts.state ?? 'client-state',
		code_challenge: challenge,
		code_challenge_method: 'S256',
		resource: `${ORIGIN}/mcp`,
	}).toString();

	const jar = new Jar();
	const consent = jar.take(await call(authorize.pathname + authorize.search, { ...cf }, e));
	const html = await consent.text();
	const handle = html.match(/name="handle" value="([^"]+)"/)![1];

	const approve = jar.take(
		await call('/authorize', {
			method: 'POST',
			...cf,
			headers: { Cookie: jar.header(), Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ handle, decision: 'approve' }).toString(),
		}, e),
	);
	const toGithub = new URL(approve.headers.get('Location')!);
	const back = jar.take(await call(`/callback?code=gh-code&state=${toGithub.searchParams.get('state')}`, { ...cf, headers: { Cookie: jar.header() } }, e));
	return { consentHtml: html, approve, toGithub, back, reg, redirectUri, verifier, jar, cf };
}

export async function tokenFor(flow: Awaited<ReturnType<typeof runFlow>>): Promise<string> {
	const code = new URL(flow.back.headers.get('Location')!).searchParams.get('code')!;
	const token: any = await (
		await call('/oauth/token', {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				grant_type: 'authorization_code',
				code,
				redirect_uri: flow.redirectUri,
				client_id: flow.reg.client_id,
				code_verifier: flow.verifier,
				resource: `${ORIGIN}/mcp`,
			}).toString(),
		})
	).json();
	return token.access_token;
}


/** For a protected account: the sealed request from the unlock page that `runFlow` stopped at. */
export async function unlockPageData(flow: Awaited<ReturnType<typeof runFlow>>): Promise<{ sealed: string; html: string }> {
	const html = await flow.back.text();
	const sealed = html.match(/id="sealed" value="([^"]+)"/)?.[1];
	if (!sealed) throw new Error(`no unlock page: ${flow.back.status} ${html.slice(0, 200)}`);
	return { sealed, html };
}

/** POST /callback/unlock as the page's script does, with this flow's cookies. */
export function postUnlock(flow: Awaited<ReturnType<typeof runFlow>>, body: unknown, e: Env = env, cookie = flow.jar.header()) {
	return call('/callback/unlock', {
		method: 'POST',
		headers: { Cookie: cookie, Origin: ORIGIN, 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	}, e);
}

/** The flow as if the browser followed the unlock's redirect, so tokenFor() can finish it. */
export function unlocked(flow: Awaited<ReturnType<typeof runFlow>>, redirectTo: string) {
	return { ...flow, back: new Response(null, { status: 302, headers: { Location: redirectTo } }) };
}
