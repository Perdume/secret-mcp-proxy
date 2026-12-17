/** Shared test setup: an Env with test secrets, a fake GitHub and upstream API, a cookie jar. */
import { createExecutionContext, env as bindings, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, vi } from 'vitest';
import worker, { type Env } from '../src/index';
import { PROTECTION_FIELD } from '../src/store';

export const ORIGIN = 'https://proxy.test';
export const OPERATOR_ID = 4242;

export function b64(bytes: Uint8Array) {
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}

/** A rate limiter that always lets requests through (the real one is shared across tests). */
export const openLimiter = { limit: async () => ({ success: true }) } as unknown as RateLimit;
export const closedLimiter = { limit: async () => ({ success: false }) } as unknown as RateLimit;

export const env = {
	...(bindings as unknown as Env),
	OPERATOR_GITHUB_IDS: String(OPERATOR_ID),
	GITHUB_CLIENT_ID: 'test-client-id',
	GITHUB_CLIENT_SECRET: 'test-client-secret',
	MASTER_KEY: b64(crypto.getRandomValues(new Uint8Array(32))),
	COOKIE_SECRET: 'c'.repeat(48),
	PUBLIC_LIMITER: openLimiter,
	WRITE_LIMITER: openLimiter,
} as Env;

let nextUser = 1;
/** A fresh user ID per call, so Durable Object and KV state never leaks between tests. */
export function newUser(login = `user${nextUser}`) {
	return { id: 10_000_000 + nextUser++ * 1000 + Math.floor(Math.random() * 1000), login };
}

export async function call(path: string, init: RequestInit = {}, e: Env = env) {
	const ctx = createExecutionContext();
	const res = await worker.fetch(new Request(ORIGIN + path, { redirect: 'manual', ...init }), e, ctx);
	await waitOnExecutionContext(ctx);
	return res;
}

// ---------- fake GitHub + upstream APIs ----------

export interface FakeGithubUser {
	id: number;
	login: string;
	created_at: string;
}

export const fake = {
	githubUser: { id: OPERATOR_ID, login: 'operator', created_at: '2020-01-01T00:00:00Z' } as FakeGithubUser,
	upstream: ((_req: Request) => new Response('no upstream mocked', { status: 599 })) as (req: Request) => Response | Promise<Response>,
};

/** Call from each spec file that signs in or proxies: installs the fetch mock around every test. */
export function useFakeNetwork() {
	beforeEach(() => {
		fake.githubUser = { id: OPERATOR_ID, login: 'operator', created_at: '2020-01-01T00:00:00Z' };
		fake.upstream = () => new Response('no upstream mocked', { status: 599 });
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
			const req = new Request(input, init);
			if (req.url === 'https://github.com/login/oauth/access_token') {
				const form = new URLSearchParams(await req.text());
				if (!form.get('code_verifier')) return Response.json({ error: 'missing verifier' });
				return Response.json({ access_token: 'gho_test' });
			}
			if (req.url === 'https://api.github.com/user') return Response.json(fake.githubUser);
			return fake.upstream(req);
		});
	});
	afterEach(() => vi.restoreAllMocks());
}

// ---------- cookie jar ----------

export class Jar {
	private cookies = new Map<string, string>();
	take(res: Response) {
		for (const c of res.headers.getSetCookie()) {
			const [pair, ...attrs] = c.split(';');
			const i = pair.indexOf('=');
			const name = pair.slice(0, i).trim();
			const value = pair.slice(i + 1);
			if (attrs.some((a) => /max-age=0\b/i.test(a.trim())) || value === '') this.cookies.delete(name);
			else this.cookies.set(name, value);
		}
		return res;
	}
	header() {
		return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
	}
}

/** The protection record as stored: a field of the account's key list, so one write carries both. */
export async function storedProtection(kv: KVNamespace, id: number): Promise<any> {
	return ((await kv.get(`secrets:v2:${id}`, 'json')) as any)?.[PROTECTION_FIELD];
}
export async function setStoredProtection(kv: KVNamespace, id: number, value: unknown): Promise<void> {
	const map = ((await kv.get(`secrets:v2:${id}`, 'json')) as any) ?? {};
	map[PROTECTION_FIELD] = value;
	await kv.put(`secrets:v2:${id}`, JSON.stringify(map));
}
