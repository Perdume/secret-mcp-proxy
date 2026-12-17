import { describe, expect, it } from 'vitest';
import type { NewSlot } from '../src/protection';
import { readProtection } from '../src/protection';
import {
	addSlot,
	chooseNone,
	disableProtection,
	enableProtection,
	removeSlot,
	rotateProtection,
	unlockAccount,
	UNLOCK_ATTEMPTS_PER_DAY,
	type UnlockResult,
} from '../src/protection-ops';
import { listSecretInfo, loadSecrets, putSecret } from '../src/store';
import { b64u } from '../src/vault';
import { env, newUser } from './helpers';

const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const id16 = () => b64u(rand(16));
const file = (): NewSlot => ({ id: id16(), kind: 'file', key: rand(32) });
const password = (): NewSlot => ({ id: id16(), kind: 'password', key: rand(32), salt: b64u(rand(16)), iterations: 600000 });
const passkey = (): NewSlot => ({ id: id16(), kind: 'passkey', key: rand(32), salt: b64u(rand(16)), credentialId: b64u(rand(32)) });
const VALUE = 'sk-proj-abcdefghijklmnop1234';

function unlocked(r: UnlockResult) {
	if (!r.ok) throw new Error(`unlock failed: ${r.reason}`);
	return r.unlocked;
}

async function errorKey(p: Promise<unknown>): Promise<string> {
	try {
		await p;
	} catch (e) {
		return (e as { key: string }).key;
	}
	throw new Error('resolved');
}

/** This env's KV, with `put` replaced. Everything else goes to the real binding. */
function withPut(put: (real: KVNamespace, args: Parameters<KVNamespace['put']>) => Promise<void>): typeof env {
	const real = env.SECRETS_KV;
	const kv = new Proxy(real, {
		get(target, prop) {
			if (prop === 'put') return (...args: Parameters<KVNamespace['put']>) => put(real, args);
			const v = Reflect.get(target, prop);
			return typeof v === 'function' ? v.bind(target) : v;
		},
	});
	return { ...env, SECRETS_KV: kv };
}

/** A request that dies after its first KV write. */
function diesAfterFirstWrite(): typeof env {
	let puts = 0;
	return withPut(async (real, args) => {
		if (++puts > 1) throw new Error('request died');
		await real.put(...args);
	});
}

/** Whatever state the account ended in, one of `slots` (or none, if protection is off) opens every one of `tags`. */
async function nothingLost(id: number, slots: NewSlot[], tags: string[]) {
	expect((await listSecretInfo(env, id)).filter((s) => s.broken).map((s) => s.tag)).toEqual([]);
	const state = await readProtection(env, id);
	if (state.state === 'none') {
		expect(Object.keys(await loadSecrets(env, id, null)).sort()).toEqual(tags);
		return;
	}
	for (const s of slots) {
		const r = await unlockAccount(env, id, s.id, s.key);
		if (r.ok) {
			expect(Object.keys(await loadSecrets(env, id, r.unlocked)).sort()).toEqual(tags);
			return;
		}
	}
	throw new Error('no method opens the account any more');
}

describe('protection operations', () => {
	it('enable needs exactly one key file slot', async () => {
		const { id } = newUser();
		expect(await errorKey(enableProtection(env, id, [passkey()]))).toBe('err.protect.slots');
		expect(await errorKey(enableProtection(env, id, [file(), file()]))).toBe('err.protect.slots');
		expect(await errorKey(enableProtection(env, id, [file(), password(), password()]))).toBe('err.protect.slots');
		const f = file();
		expect(await errorKey(enableProtection(env, id, [f, { ...passkey(), id: f.id }]))).toBe('err.protect.slots');
		expect((await readProtection(env, id)).state).toBe('unset');
	});

	it('enable works from unset and none, not twice', async () => {
		const a = newUser().id;
		const on = await enableProtection(env, a, [file(), password(), passkey()]);
		expect(on.slots.map((s) => s.kind).sort()).toEqual(['file', 'passkey', 'password']);
		expect(JSON.stringify(on)).not.toContain('wrapped');
		expect(await errorKey(enableProtection(env, a, [file()]))).toBe('err.protect.state');

		const b = newUser().id;
		await chooseNone(env, b);
		expect((await enableProtection(env, b, [file()])).keyPairId).toBeTruthy();
	});

	it('unlock opens with the right key, not a wrong one, and stops after 30 attempts a day', async () => {
		const { id } = newUser();
		const f = file();
		await enableProtection(env, id, [f]);
		for (let i = 0; i < UNLOCK_ATTEMPTS_PER_DAY - 1; i++) {
			expect(await unlockAccount(env, id, f.id, rand(32))).toEqual({ ok: false, reason: 'wrong' });
		}
		expect((await unlockAccount(env, id, f.id, f.key)).ok).toBe(true);
		expect(await unlockAccount(env, id, f.id, f.key)).toEqual({ ok: false, reason: 'limited' });
	});

	it('unlock reports off for an account without protection', async () => {
		const { id } = newUser();
		expect(await unlockAccount(env, id, id16(), rand(32))).toEqual({ ok: false, reason: 'off' });
	});

	it('each method unlocks; a new key file replaces the old one', async () => {
		const { id } = newUser();
		const f = file();
		const pw = password();
		const pk = passkey();
		await enableProtection(env, id, [f, pw, pk]);
		const u = unlocked(await unlockAccount(env, id, pw.id, pw.key));
		expect(unlocked(await unlockAccount(env, id, pk.id, pk.key)).keyPairId).toBe(u.keyPairId);
		const f2 = file();
		await addSlot(env, id, u, f2);
		expect(await unlockAccount(env, id, f.id, f.key)).toEqual({ ok: false, reason: 'wrong' });
		expect((await unlockAccount(env, id, f2.id, f2.key)).ok).toBe(true);
		const pw2 = password();
		await addSlot(env, id, u, pw2);
		expect(await unlockAccount(env, id, pw.id, pw.key)).toEqual({ ok: false, reason: 'wrong' });
		const state = await readProtection(env, id);
		expect(state.state === 'on' && state.record.slots.map((s) => s.kind).sort()).toEqual(['file', 'passkey', 'password']);
	});

	it("the key file slot can't be removed; others can", async () => {
		const { id } = newUser();
		const f = file();
		const pk = passkey();
		await enableProtection(env, id, [f, pk]);
		expect(await errorKey(removeSlot(env, id, f.id))).toBe('err.protect.fileRequired');
		expect(await removeSlot(env, id, pk.id)).toBe(true);
		expect(await removeSlot(env, id, pk.id)).toBe(false);
		expect(await unlockAccount(env, id, pk.id, pk.key)).toEqual({ ok: false, reason: 'wrong' });
	});

	it('an 11th passkey is refused', async () => {
		const { id } = newUser();
		const f = file();
		await enableProtection(env, id, [f, ...Array.from({ length: 10 }, passkey)]);
		const u = unlocked(await unlockAccount(env, id, f.id, f.key));
		expect(await errorKey(addSlot(env, id, u, passkey()))).toBe('err.protect.slots');
	});

	it("rotate: the new file unlocks, the old one doesn't, and keys load with the new private key", async () => {
		const { id } = newUser();
		const f = file();
		const pk = passkey();
		await enableProtection(env, id, [f, pk]);
		await putSecret(env, id, 'OPENAI', { value: VALUE, domains: ['api.openai.com'] }, 20);
		const old = unlocked(await unlockAccount(env, id, f.id, f.key));
		const f2 = file();
		const rotated = await rotateProtection(env, id, old, f2);
		expect(rotated.keyPairId).not.toBe(old.keyPairId);
		expect(rotated.slots).toHaveLength(1);
		expect(await unlockAccount(env, id, f.id, f.key)).toEqual({ ok: false, reason: 'wrong' });
		expect(await unlockAccount(env, id, pk.id, pk.key)).toEqual({ ok: false, reason: 'wrong' });
		const fresh = unlocked(await unlockAccount(env, id, f2.id, f2.key));
		expect((await loadSecrets(env, id, fresh)).OPENAI.value).toBe(VALUE);
		expect(await loadSecrets(env, id, old)).toEqual({});
		expect(await errorKey(rotateProtection(env, id, old, file()))).toBe('err.protect.state');
	});

	it('disable: keys load without a vault and the account reads as none', async () => {
		const { id } = newUser();
		const f = file();
		await enableProtection(env, id, [f]);
		await putSecret(env, id, 'OPENAI', { value: VALUE, domains: ['api.openai.com'] }, 20);
		await disableProtection(env, id, unlocked(await unlockAccount(env, id, f.id, f.key)));
		expect((await readProtection(env, id)).state).toBe('none');
		expect((await loadSecrets(env, id, null)).OPENAI.value).toBe(VALUE);
		expect((await listSecretInfo(env, id))[0].broken).toBeUndefined();
	});

	it('on, off, on gives a new key pair id', async () => {
		const { id } = newUser();
		const f = file();
		const first = await enableProtection(env, id, [f]);
		await disableProtection(env, id, unlocked(await unlockAccount(env, id, f.id, f.key)));
		const second = await enableProtection(env, id, [file()]);
		expect(second.keyPairId).not.toBe(first.keyPairId);
	});

	it('enable moves keys saved before, and marks them', async () => {
		const { id } = newUser();
		await putSecret(env, id, 'OPENAI', { value: VALUE, domains: ['api.openai.com'] }, 20);
		const f = file();
		await enableProtection(env, id, [f]);
		expect(await loadSecrets(env, id, null)).toEqual({});
		const u = unlocked(await unlockAccount(env, id, f.id, f.key));
		expect((await loadSecrets(env, id, u)).OPENAI.value).toBe(VALUE);
		expect((await listSecretInfo(env, id))[0].preProtection).toBe(true);
	});

	it('a rotation or a disable that dies after its first write loses no key', async () => {
		for (const op of ['rotate', 'disable'] as const) {
			const { id } = newUser();
			const f = file();
			await enableProtection(env, id, [f]);
			await putSecret(env, id, 'A', { value: VALUE, domains: ['api.openai.com'] }, 20);
			await putSecret(env, id, 'B', { value: VALUE, domains: ['api.openai.com'] }, 20);
			const u = unlocked(await unlockAccount(env, id, f.id, f.key));
			const f2 = file();
			await (op === 'rotate' ? rotateProtection(diesAfterFirstWrite(), id, u, f2) : disableProtection(diesAfterFirstWrite(), id, u)).catch(() => {});
			await nothingLost(id, [f, f2], ['A', 'B']);
		}
	});

	it('a save that lands after a rotation or a disable it raced loses no key', async () => {
		for (const op of ['rotate', 'disable'] as const) {
			const { id } = newUser();
			const f = file();
			await enableProtection(env, id, [f]);
			await putSecret(env, id, 'A', { value: VALUE, domains: ['api.openai.com'] }, 20);
			const u = unlocked(await unlockAccount(env, id, f.id, f.key));
			// The save has read the account and is about to write when the other tab's change goes through.
			let reached!: () => void;
			let release!: () => void;
			const atWrite = new Promise<void>((r) => (reached = r));
			const gate = new Promise<void>((r) => (release = r));
			const saving = putSecret(withPut(async (real, args) => { reached(); await gate; await real.put(...args); }), id, 'D', { value: VALUE, domains: ['api.openai.com'] }, 20);
			await atWrite;
			const f2 = file();
			await (op === 'rotate' ? rotateProtection(env, id, u, f2) : disableProtection(env, id, u));
			release();
			await saving;
			await nothingLost(id, [f, f2], ['A', 'D']);
		}
	});

	it('chooseNone only from unset', async () => {
		const { id } = newUser();
		await chooseNone(env, id);
		expect((await readProtection(env, id)).state).toBe('none');
		expect(await errorKey(chooseNone(env, id))).toBe('err.protect.state');
	});
});
