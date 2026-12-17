/**
 * Signing in with GitHub (one OAuth App, used for both MCP client authorization and the admin page).
 * The GitHub token is only used to read who signed in, then dropped: nothing is stored.
 */
import { LocalizedError } from './i18n';

export interface GithubEnv {
	GITHUB_CLIENT_ID: string;
	GITHUB_CLIENT_SECRET: string;
}

export interface GithubUser {
	id: number;
	login: string;
	/** When the GitHub account was created (ISO 8601): new accounts can't sign up. */
	createdAt: string;
}

export class GithubSignInError extends LocalizedError {}

function base64url(bytes: Uint8Array): string {
	let bin = '';
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomToken(bytes = 32): string {
	return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
	const verifier = randomToken(32);
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
	return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

export function githubAuthorizeUrl(env: GithubEnv, opts: { redirectUri: string; state: string; challenge: string }): string {
	const u = new URL('https://github.com/login/oauth/authorize');
	u.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
	u.searchParams.set('redirect_uri', opts.redirectUri);
	u.searchParams.set('state', opts.state);
	u.searchParams.set('scope', ''); // public profile only: enough to learn the login
	u.searchParams.set('allow_signup', 'false');
	u.searchParams.set('code_challenge', opts.challenge);
	u.searchParams.set('code_challenge_method', 'S256');
	return u.toString();
}

export async function githubSignIn(env: GithubEnv, opts: { code: string | null; redirectUri: string; verifier: string }): Promise<GithubUser> {
	if (!opts.code) throw new GithubSignInError('err.github.noCode');
	const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
		method: 'POST',
		headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'secret-mcp-proxy' },
		body: new URLSearchParams({
			client_id: env.GITHUB_CLIENT_ID,
			client_secret: env.GITHUB_CLIENT_SECRET,
			code: opts.code,
			redirect_uri: opts.redirectUri,
			code_verifier: opts.verifier,
		}),
	});
	const token = (await tokenRes.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string };
	if (!token.access_token) throw new GithubSignInError('err.github.loginFailed', { detail: String(token.error_description || token.error || tokenRes.status) });

	const userRes = await fetch('https://api.github.com/user', {
		headers: { Authorization: `Bearer ${token.access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'secret-mcp-proxy' },
	});
	if (!userRes.ok) throw new GithubSignInError('err.github.userFailed', { status: userRes.status });
	const user = (await userRes.json()) as { id?: unknown; login?: unknown; created_at?: unknown };
	if (typeof user.id !== 'number' || typeof user.login !== 'string' || typeof user.created_at !== 'string') {
		throw new GithubSignInError('err.github.userInvalid');
	}
	return { id: user.id, login: user.login, createdAt: user.created_at };
}
