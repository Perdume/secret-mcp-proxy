import { env as bindings } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { AccountError, deleteAccount, getAccount, listAccounts, listBanned, REJOIN_COOLDOWN_MS, saveSecret, setSuspended, signIn, signupMessage } from '../src/accounts';
import { listSecretInfo } from '../src/store';
import { readProtection, writeProtection } from '../src/protection';
import { env as testEnv } from './helpers';
import { globalUsage, userUsage } from '../src/usage';

const env = { ...(bindings as any), OPERATOR_GITHUB_IDS: '12345670' };
const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-12-15T12:00:00Z');
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
let nextId = 1_000_000;
const newId = () => nextId++ + Math.floor(Math.random() * 1000) * 1000;

describe('accounts', () => {
	it('creates an account on first sign-in and refreshes the login later', async () => {
		const id = newId();
		const first = await signIn(env, { id, login: 'alice', createdAt: ago(400) }, NOW);
		expect(first).toMatchObject({ ok: true, account: { id, login: 'alice' } });
		expect(await getAccount(env, id)).toMatchObject({ id, login: 'alice' });
		const again = await signIn(env, { id, login: 'alice-renamed', createdAt: ago(400) }, NOW);
		expect(again).toMatchObject({ ok: true, account: { id, login: 'alice-renamed' } });
		expect((await getAccount(env, id))!.login).toBe('alice-renamed');
	});

	it('refuses GitHub accounts younger than 30 days', async () => {
		const young = await signIn(env, { id: newId(), login: 'young', createdAt: ago(29) }, NOW);
		expect(young).toEqual({ ok: false, reason: 'too_new', days: 30 });
		expect((await signIn(env, { id: newId(), login: 'old', createdAt: ago(31) }, NOW)).ok).toBe(true);
		expect((await signIn(env, { id: 12345670, login: 'operator', createdAt: ago(1) }, NOW)).ok).toBe(true);
	});

	it('refuses sign-up when MAX_USERS is reached', async () => {
		// The shared "global" seat list already holds users from other tests; cap at its current size.
		const probe = newId();
		await signIn(env, { id: probe, login: 'probe', createdAt: ago(400) }, NOW);
		const seats = await env.USAGE.get(env.USAGE.idFromName('global')).seatCount();
		const full = await signIn({ ...env, MAX_USERS: String(seats) }, { id: newId(), login: 'late', createdAt: ago(400) }, NOW);
		expect(full).toMatchObject({ ok: false, reason: 'full' });
		// Existing users still get in.
		expect((await signIn({ ...env, MAX_USERS: String(seats) }, { id: probe, login: 'probe', createdAt: ago(400) }, NOW)).ok).toBe(true);
	});

	it('suspension leaves a ban that survives deletion', async () => {
		const id = newId();
		await signIn(env, { id, login: 'mallory', createdAt: ago(400) }, NOW);
		await setSuspended(env, id, true);
		expect((await getAccount(env, id))!.suspended).toBe(true);
		expect((await userUsage(env, id).stats()).suspended).toBe(true);
		await deleteAccount(env, id, async () => {});
		expect(await signIn(env, { id, login: 'mallory', createdAt: ago(400) }, NOW)).toMatchObject({ ok: false, reason: 'banned' });
	});

	it('keeps a banned user who deleted their account in the ban list, with login, until lifted', async () => {
		const id = newId();
		await signIn(env, { id, login: 'eve', createdAt: ago(400) }, NOW);
		await setSuspended(env, id, true);
		await deleteAccount(env, id, async () => {}, NOW);
		const all = async () => {
			const out: any[] = [];
			let cursor: string | undefined;
			do {
				const page = await listBanned(env, cursor);
				out.push(...page.banned);
				cursor = page.cursor;
			} while (cursor);
			return out;
		};
		expect((await all()).find((b) => b.id === id)).toMatchObject({ id, login: 'eve' });
		await setSuspended(env, id, false);
		expect((await all()).some((b) => b.id === id)).toBe(false);
		expect((await signIn(env, { id, login: 'eve', createdAt: ago(400) }, NOW + REJOIN_COOLDOWN_MS)).ok).toBe(true);
	});

	it('gives the seat back when the account cannot be written', async () => {
		const id = newId();
		const failing = { ...env, SECRETS_KV: { get: (...a: any[]) => env.SECRETS_KV.get(...a), put: async () => { throw new Error('KV down'); } } };
		await expect(signIn(failing, { id, login: 'unlucky', createdAt: ago(400) }, NOW)).rejects.toThrow('KV down');
		expect(await globalUsage(env).claimSeat(id, 0)).toBe(false); // false: no seat held for this ID
	});

	it('unsuspending lifts the ban', async () => {
		const id = newId();
		await signIn(env, { id, login: 'bob', createdAt: ago(400) }, NOW);
		await setSuspended(env, id, true);
		await setSuspended(env, id, false);
		expect((await getAccount(env, id))!.suspended).toBeUndefined();
		expect((await userUsage(env, id).stats()).suspended).toBe(false);
	});

	it('deleting an account removes its record, keys and grants', async () => {
		const id = newId();
		await signIn(env, { id, login: 'carol', createdAt: ago(400) }, NOW);
		await env.SECRETS_KV.put(`secrets:v2:${id}`, '{}');
		const revoke = vi.fn(async () => {});
		await deleteAccount(env, id, revoke, NOW);
		expect(revoke).toHaveBeenCalledWith(`github-${id}`);
		expect(await getAccount(env, id)).toBeNull();
		expect(await env.SECRETS_KV.get(`secrets:v2:${id}`)).toBeNull();
		// Not banned: they can sign up again once the deletion has settled.
		expect((await signIn(env, { id, login: 'carol', createdAt: ago(400) }, NOW + REJOIN_COOLDOWN_MS)).ok).toBe(true);
	});

	it('cannot suspend an operator', async () => {
		await expect(setSuspended(env, 12345670, true)).rejects.toThrow(AccountError);
	});

	it('lists accounts in pages', async () => {
		const id = newId();
		await signIn(env, { id, login: 'dave', createdAt: ago(400) }, NOW);
		const seen: number[] = [];
		let cursor: string | undefined;
		do {
			const page = await listAccounts(env, cursor);
			expect(page.accounts.length).toBeLessThanOrEqual(50);
			seen.push(...page.accounts.map((a) => a.id));
			cursor = page.cursor;
		} while (cursor);
		expect(seen).toContain(id);
	});

	describe('a key saved while the account is being deleted', () => {
		const env = { ...testEnv, OPERATOR_GITHUB_IDS: '12345670' } as any;
		const input = { value: 'sk-test-latelatelatelate', domains: ['api.example.com'] };
		it("doesn't outlive the account when its write lands after the deletion", async () => {
			const id = newId();
			await signIn(env, { id, login: 'late', createdAt: ago(400) }, NOW);
			// The save has read the account's keys; its write is held until the deletion has finished.
			let release!: () => void;
			const gate = new Promise<void>((r) => (release = r));
			const kv = env.SECRETS_KV as KVNamespace;
			const held = { ...env, SECRETS_KV: new Proxy(kv, {
				get: (t, p) => (p === 'put' ? async (...a: any[]) => { await gate; return (t.put as any)(...a); } : (t as any)[p].bind?.(t) ?? (t as any)[p]),
			}) };
			const saving = saveSecret(held, id, 'LATE', input, 20).then(() => 'saved', (e) => e);
			await deleteAccount(env, id, async () => {});
			release();
			const outcome = await saving;
			if (outcome !== 'saved') expect(outcome).toBeInstanceOf(AccountError);
			expect(await env.SECRETS_KV.get(`secrets:v2:${id}`)).toBeNull();
		});

		it('is refused once the account is deleted, and nothing is kept', async () => {
			const id = newId();
			await signIn(env, { id, login: 'late', createdAt: ago(400) }, NOW);
			await deleteAccount(env, id, async () => {});
			await expect(saveSecret(env, id, 'LATE', input, 20)).rejects.toMatchObject({ key: 'err.account.deleted' });
			expect(await env.SECRETS_KV.get(`secrets:v2:${id}`)).toBeNull();
		});

		it('is saved as usual for an open account', async () => {
			const id = newId();
			await signIn(env, { id, login: 'open', createdAt: ago(400) }, NOW);
			await saveSecret(env, id, 'KEPT', input, 20);
			expect((await listSecretInfo(env, id)).map((s) => s.tag)).toEqual(['KEPT']);
		});
	});

	it('an account whose deletion stopped part-way is open again when it signs in', async () => {
		const id = newId();
		await signIn(env, { id, login: 'dave', createdAt: ago(400) }, NOW);
		await expect(deleteAccount(env, id, async () => { throw new Error('grants unavailable'); }, NOW)).rejects.toThrow('grants unavailable');
		expect(await getAccount(env, id)).not.toBeNull();
		// Its keys were already erased, so it waits out the cooldown like a finished deletion.
		expect((await signIn(env, { id, login: 'dave', createdAt: ago(400) }, NOW + REJOIN_COOLDOWN_MS)).ok).toBe(true);
		expect((await userUsage(env, id).admit(2000)).ok).toBe(true);
	});
	describe('signing in again right after deleting', () => {
		// KV can serve a deleted value for up to a minute. Signing up again inside that window showed the
		// deleted keys, grants and protection, and the first write (e.g. choosing "no protection") put the
		// deleted keys back.
		it('is refused until the deletion has settled, then starts a fresh account', async () => {
			const id = newId();
			await signIn(env, { id, login: 'quick', createdAt: ago(400) }, NOW);
			await deleteAccount(env, id, async () => {}, NOW);
			const early = await signIn(env, { id, login: 'quick', createdAt: ago(400) }, NOW + 5_000);
			expect(early).toEqual({ ok: false, reason: 'settling', retryAfterSec: REJOIN_COOLDOWN_MS / 1000 - 5 });
			expect(await getAccount(env, id)).toBeNull();
			expect(await userUsage(env, id).isClosed()).toBe(true);
			const later = await signIn(env, { id, login: 'quick', createdAt: ago(400) }, NOW + REJOIN_COOLDOWN_MS);
			expect(later.ok).toBe(true);
			expect(await userUsage(env, id).isClosed()).toBe(false);
		});

		it('is refused even where KV still returns the deleted account record', async () => {
			const id = newId();
			await signIn(env, { id, login: 'stale', createdAt: ago(400) }, NOW);
			const record = await getAccount(env, id);
			await deleteAccount(env, id, async () => {}, NOW);
			const kv = env.SECRETS_KV as KVNamespace;
			// A location that hasn't seen the deletion yet.
			const stale = {
				...env,
				SECRETS_KV: new Proxy(kv, {
					get: (t, p) =>
						p === 'get'
							? async (k: string, ...rest: any[]) => (k === `user:${id}` ? record : (t.get as any)(k, ...rest))
							: ((t as any)[p].bind?.(t) ?? (t as any)[p]),
				}),
			};
			expect(await signIn(stale, { id, login: 'stale', createdAt: ago(400) }, NOW + 1_000)).toMatchObject({ ok: false, reason: 'settling' });
			expect(await userUsage(env, id).isClosed()).toBe(true);
		});

		it('still tells a suspended user that they are suspended', async () => {
			const id = newId();
			await signIn(env, { id, login: 'banned-quick', createdAt: ago(400) }, NOW);
			await setSuspended(env, id, true);
			await deleteAccount(env, id, async () => {}, NOW);
			expect(await signIn(env, { id, login: 'banned-quick', createdAt: ago(400) }, NOW + 1_000)).toMatchObject({ ok: false, reason: 'banned' });
		});

		it('explains the wait in the reader’s language', () => {
			expect(signupMessage('ko', { ok: false, reason: 'settling', retryAfterSec: 90 })).toContain('90');
			expect(signupMessage('en', { ok: false, reason: 'settling', retryAfterSec: 90 })).toContain('90');
		});
	});

	it('deleting an account deletes its protection record, and signing up again starts unset', async () => {
		const id = newId();
		await signIn(env, { id, login: 'guarded', createdAt: ago(400) }, NOW);
		const e = { ...env, MASTER_KEY: testEnv.MASTER_KEY };
		await writeProtection(e, id, { v: 1, mode: 'none' });
		expect((await readProtection(e, id)).state).toBe('none');
		await deleteAccount(e, id, async () => {}, NOW);
		expect(await env.SECRETS_KV.get(`protection:v1:${id}`)).toBeNull();
		expect((await signIn(e, { id, login: 'guarded', createdAt: ago(400) }, NOW + REJOIN_COOLDOWN_MS)).ok).toBe(true);
		expect((await readProtection(e, id)).state).toBe('unset');
	});
});
