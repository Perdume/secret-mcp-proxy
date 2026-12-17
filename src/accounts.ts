/**
 * Accounts: anyone with a GitHub account old enough can sign up. Identity is the GitHub numeric ID,
 * which never changes; the login is kept for display and refreshed on each sign-in.
 *
 * KV (SECRETS_KV):
 *   user:<id>     the account record
 *   banned:<id>   written on suspension, survives account deletion so a suspended user can't sign up again;
 *                 its metadata keeps the login and the time, for the operator's ban list
 * Durable Objects (usage.ts): the suspension flag (checked on every tool call), and the seat list.
 */

import { deleteProtection } from './protection';
import { isOperator, limits, type ConfigEnv } from './config';
import type { GithubUser } from './github';
import { deleteAllSecrets, putSecret, type SecretInfo, type SecretInput, type StoreEnv } from './store';
import { globalUsage, userUsage, type Usage } from './usage';
import { LocalizedError, t, type Locale } from './i18n';

export interface Account {
	id: number;
	login: string;
	createdAt: string;
	suspended?: true;
}

export type SignupResult =
	| { ok: true; account: Account }
	| { ok: false; reason: 'too_new' | 'banned' | 'full'; days?: number }
	| { ok: false; reason: 'settling'; retryAfterSec: number };

/**
 * How long after a deletion the same GitHub account can't sign in. KV serves a deleted value for up to a
 * minute in places that haven't seen the deletion, so an account signed up inside that window would show
 * the deleted keys, grants and protection, and its first write would put the deleted keys back.
 */
export const REJOIN_COOLDOWN_MS = 2 * 60 * 1000;

export interface AccountsEnv extends ConfigEnv {
	SECRETS_KV: KVNamespace;
	USAGE: DurableObjectNamespace<Usage>;
}

export class AccountError extends LocalizedError {}

/** Why a sign-in was refused, in the reader's language. */
export function signupMessage(locale: Locale, result: Extract<SignupResult, { ok: false }>): string {
	if (result.reason === 'settling') return t(locale, 'err.signup.settling', { seconds: result.retryAfterSec });
	if (result.reason === 'too_new') return t(locale, 'err.signup.tooNew', { days: result.days ?? 0 });
	return t(locale, result.reason === 'banned' ? 'err.signup.banned' : 'err.signup.full');
}

const DAY_MS = 24 * 60 * 60 * 1000;
const userKey = (id: number) => `user:${id}`;
const banKey = (id: number) => `banned:${id}`;

export async function getAccount(env: AccountsEnv, id: number): Promise<Account | null> {
	return (await env.SECRETS_KV.get<Account>(userKey(id), 'json')) ?? null;
}

async function putAccount(env: AccountsEnv, account: Account): Promise<void> {
	await env.SECRETS_KV.put(userKey(account.id), JSON.stringify(account));
}

/** Sign in, creating the account on first sign-in. A suspended account is returned as is: callers refuse it. */
export async function signIn(env: AccountsEnv, gh: GithubUser, now = Date.now()): Promise<SignupResult> {
	// Asked of the Durable Object, which is strongly consistent, before anything is read from KV: a KV read
	// here could still return the deleted record.
	const closedAt = await userUsage(env, gh.id).closedAt();
	const wait = closedAt === null ? 0 : closedAt + REJOIN_COOLDOWN_MS - now;
	if (wait > 0) {
		if (await env.SECRETS_KV.get(banKey(gh.id))) return { ok: false, reason: 'banned' };
		return { ok: false, reason: 'settling', retryAfterSec: Math.ceil(wait / 1000) };
	}

	const existing = await getAccount(env, gh.id);
	if (existing) {
		if (existing.login !== gh.login) {
			existing.login = gh.login;
			await putAccount(env, existing);
		}
		// A deletion that stopped part-way closed the account but left its record: signing in opens it again.
		await userUsage(env, gh.id).reopen();
		return { ok: true, account: existing };
	}

	const operator = isOperator(env, gh.id);
	const cfg = limits(env);
	if (await env.SECRETS_KV.get(banKey(gh.id))) {
		return { ok: false, reason: 'banned' };
	}
	const created = Date.parse(gh.createdAt);
	if (!operator && !(now - created >= cfg.minAccountAgeDays * DAY_MS)) {
		return { ok: false, reason: 'too_new', days: cfg.minAccountAgeDays };
	}
	if (!(await globalUsage(env).claimSeat(gh.id, operator ? Number.MAX_SAFE_INTEGER : cfg.maxUsers))) {
		return { ok: false, reason: 'full' };
	}
	const account: Account = { id: gh.id, login: gh.login, createdAt: new Date(now).toISOString() };
	try {
		await putAccount(env, account);
	} catch (err) {
		await globalUsage(env).releaseSeat(gh.id); // don't keep a seat for an account that wasn't created
		throw err;
	}
	await userUsage(env, gh.id).reopen();
	return { ok: true, account };
}

export async function setSuspended(env: AccountsEnv, id: number, suspended: boolean): Promise<void> {
	if (isOperator(env, id)) throw new AccountError('err.account.operatorSuspend');
	const account = await getAccount(env, id);
	if (account) {
		if (suspended) account.suspended = true;
		else delete account.suspended;
		await putAccount(env, account);
	}
	if (suspended) {
		const since = new Date().toISOString();
		await env.SECRETS_KV.put(banKey(id), since, { metadata: { since, login: account?.login } satisfies BanMetadata });
	}
	else await env.SECRETS_KV.delete(banKey(id));
	await userUsage(env, id).setSuspended(suspended);
}

/**
 * Delete everything of an account: keys, OAuth grants, the record, usage history and the seat. It is
 * closed before its keys are erased, so a token that outlived the grant deletion is refused and a key
 * save racing the deletion erases what it wrote (see saveSecret). The ban marker and today's counts stay, so deleting can't be used to dodge a suspension or a limit.
 * The time of closing also holds off signing in again until KV has caught up (REJOIN_COOLDOWN_MS).
 */
export async function deleteAccount(env: AccountsEnv, id: number, revokeGrants: (userId: string) => Promise<void>, now = Date.now()): Promise<void> {
	// Approved hosts first: if that fails the keys stay, rather than keys added after a re-signup inheriting them.
	await userUsage(env, id).forgetAllHosts();
	await userUsage(env, id).close(now);
	await deleteAllSecrets(env, id);
	await deleteProtection(env, id);
	await revokeGrants(`github-${id}`);
	await env.SECRETS_KV.delete(userKey(id));
	await globalUsage(env).releaseSeat(id);
}

/**
 * Save a key for an account. A save that raced an account deletion could write the keys back after the
 * deletion erased them, so it looks again once written: deletion closes the account before erasing keys,
 * so either the deletion's erase comes after this write, or this check sees the account closed.
 */
export async function saveSecret(env: AccountsEnv & StoreEnv, id: number, tag: string, input: SecretInput, maxTags: number): Promise<SecretInfo> {
	const info = await putSecret(env, id, tag, input, maxTags);
	if (await userUsage(env, id).isClosed()) {
		await deleteAllSecrets(env, id);
		throw new AccountError('err.account.deleted');
	}
	return info;
}

interface BanMetadata {
	since: string;
	login?: string;
}

export interface Ban {
	id: number;
	login?: string;
	since?: string;
}

/** Every ban, including those of deleted accounts (which the user list no longer shows). */
export async function listBanned(env: AccountsEnv, cursor?: string, limit = 50): Promise<{ banned: Ban[]; cursor?: string }> {
	const page = await env.SECRETS_KV.list<BanMetadata>({ prefix: 'banned:', limit, cursor });
	const banned = page.keys.map((k) => ({ id: Number(k.name.slice('banned:'.length)), login: k.metadata?.login, since: k.metadata?.since }));
	return { banned, cursor: page.list_complete ? undefined : page.cursor };
}

export async function listAccounts(env: AccountsEnv, cursor?: string, limit = 50): Promise<{ accounts: Account[]; cursor?: string }> {
	const page = await env.SECRETS_KV.list({ prefix: 'user:', limit, cursor });
	const accounts = (await Promise.all(page.keys.map((k) => env.SECRETS_KV.get<Account>(k.name, 'json')))).filter((a): a is Account => a !== null);
	return { accounts, cursor: page.list_complete ? undefined : page.cursor };
}
