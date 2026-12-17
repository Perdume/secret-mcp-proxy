import { env as bindings } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { makeSlot, openSlot, parseNewSlot, readProtection, slotMeta, writeProtection, type ProtectionOn } from '../src/protection';
import { encryptEntry, protectSecrets, putSecret, ValidationError } from '../src/store';
import { mac, macKey } from '../src/vault';
import { setStoredProtection, storedProtection } from './helpers';
import { b64u, generateKeyPair } from '../src/vault';

const env = { ...(bindings as any), MASTER_KEY: b64u(crypto.getRandomValues(new Uint8Array(32))) };
let next = 1;
const uid = () => 7_000_000 + next++ * 1000 + Math.floor(Math.random() * 1000);
const rand = (n: number) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const legacyKey = (id: number) => `protection:v1:${id}`;

async function recordWithFile(userId: number) {
	const pair = await generateKeyPair();
	const key = crypto.getRandomValues(new Uint8Array(32));
	const slot = await makeSlot(userId, pair, { id: rand(16), kind: 'file', key });
	const record: ProtectionOn = { v: 1, mode: 'on', keyPairId: pair.keyPairId, publicKey: pair.publicKey, since: new Date().toISOString(), slots: [slot] };
	return { pair, key, slot, record };
}

function slotError(input: unknown): string {
	try {
		parseNewSlot(input);
	} catch (e) {
		expect(e).toBeInstanceOf(ValidationError);
		return (e as ValidationError).key;
	}
	throw new Error('accepted');
}

describe('protection record', () => {
	it('an account that never chose reads as unset', async () => {
		expect(await readProtection(env, uid())).toEqual({ state: 'unset' });
	});

	it('a record round-trips', async () => {
		const u = uid();
		const { record, slot } = await recordWithFile(u);
		await writeProtection(env, u, record);
		const read = await readProtection(env, u);
		expect(read.state).toBe('on');
		if (read.state !== 'on') return;
		expect(read.record.slots[0].wrapped).toEqual(slot.wrapped);
		await writeProtection(env, u, { v: 1, mode: 'none' });
		expect(await readProtection(env, u)).toEqual({ state: 'none' });
	});

	it('a KV edit to the record reads as broken', async () => {
		const u = uid();
		const { record } = await recordWithFile(u);
		await writeProtection(env, u, record);
		const raw = await storedProtection(env.SECRETS_KV, u);
		const other = await generateKeyPair();
		await setStoredProtection(env.SECRETS_KV, u, { ...raw, record: { ...raw.record, publicKey: other.publicKey } });
		expect(await readProtection(env, u)).toEqual({ state: 'broken' });

		const v = uid();
		await setStoredProtection(env.SECRETS_KV, v, raw);
		expect(await readProtection(env, v)).toEqual({ state: 'broken' });

		await setStoredProtection(env.SECRETS_KV, v, 'not a record');
		expect(await readProtection(env, v)).toEqual({ state: 'broken' });
	});

	// 2.6.0 kept the record under its own key. An account that turned protection on then still has it there.
	it('a record kept in its own key still counts while the account has protected keys, and moves in at the next save', async () => {
		const u = uid();
		const { record, pair } = await recordWithFile(u);
		await env.SECRETS_KV.put(legacyKey(u), JSON.stringify({ record, mac: await mac(await macKey(env.MASTER_KEY), { userId: u, record }) }));
		const entry = await encryptEntry(env, u, 'OLD', { value: 'sk-proj-abcdefghijklmnop1234', domains: ['api.openai.com'], allowIn: ['header'] });
		await env.SECRETS_KV.put(`secrets:v2:${u}`, JSON.stringify({ OLD: entry }));
		await protectSecrets(env, u, pair);
		expect((await readProtection(env, u)).state).toBe('on');
		await putSecret(env, u, 'NEW', { value: 'sk-proj-zyxwvutsrqponmlk9876', domains: ['api.openai.com'] }, 20);
		expect((await storedProtection(env.SECRETS_KV, u)).record.keyPairId).toBe(record.keyPairId);
		await env.SECRETS_KV.delete(legacyKey(u));
		expect((await readProtection(env, u)).state).toBe('on');
	});

	it('an account with no protected key ignores a stray record in the old place', async () => {
		const u = uid();
		await env.SECRETS_KV.put(legacyKey(u), '{"record":{"v":1,"mode":"none"},"mac":"forged"}');
		expect(await readProtection(env, u)).toEqual({ state: 'unset' });
	});

	it('openSlot opens with the right key and returns null for a wrong key or unknown slot', async () => {
		const u = uid();
		const { record, key, slot, pair } = await recordWithFile(u);
		expect(await openSlot(record, u, slot.id, key)).toEqual({ keyPairId: pair.keyPairId, privateKey: pair.privateKey });
		expect(await openSlot(record, u, slot.id, crypto.getRandomValues(new Uint8Array(32)))).toBeNull();
		expect(await openSlot(record, u, rand(16), key)).toBeNull();
		expect(await openSlot(record, u + 1, slot.id, key)).toBeNull();
	});

	it('slotMeta never carries wrapped keys', async () => {
		const u = uid();
		const { record, slot } = await recordWithFile(u);
		const meta = slotMeta(record);
		expect(meta).toEqual([{ id: slot.id, kind: 'file', createdAt: slot.createdAt }]);
		expect(JSON.stringify(meta)).not.toContain(slot.wrapped.ct);
	});

	it('parseNewSlot accepts each kind', () => {
		const key = rand(32);
		expect(parseNewSlot({ id: rand(16), kind: 'file', key }).key).toHaveLength(32);
		const pw = parseNewSlot({ id: rand(16), kind: 'password', key, salt: rand(16), iterations: 600000 });
		expect(pw).toMatchObject({ kind: 'password', iterations: 600000 });
		const pk = parseNewSlot({ id: rand(16), kind: 'passkey', key, salt: rand(16), credentialId: rand(64), label: 'Laptop' });
		expect(pk).toMatchObject({ kind: 'passkey', label: 'Laptop' });
	});

	it('parseNewSlot rejects malformed slots', () => {
		const key = rand(32);
		expect(slotError(null)).toBe('err.protect.slot');
		expect(slotError({ id: rand(16), kind: 'file', key: rand(31) })).toBe('err.protect.slot');
		expect(slotError({ id: rand(16), kind: 'file', key: 'not base64!' })).toBe('err.protect.slot');
		expect(slotError({ id: rand(16), kind: 'file', key, salt: rand(16) })).toBe('err.protect.slot');
		expect(slotError({ id: rand(16), kind: 'password', key, salt: rand(16), iterations: 1000 })).toBe('err.protect.slot');
		expect(slotError({ id: rand(16), kind: 'password', key, salt: rand(8), iterations: 600000 })).toBe('err.protect.slot');
		expect(slotError({ id: rand(16), kind: 'passkey', key, salt: rand(16) })).toBe('err.protect.slot');
		expect(slotError({ id: rand(16), kind: 'passkey', key, salt: rand(16), credentialId: 'x'.repeat(1025) })).toBe('err.protect.slot');
		expect(slotError({ id: 'short', kind: 'file', key })).toBe('err.protect.slot');
		expect(slotError({ id: rand(16), kind: 'magic', key })).toBe('err.protect.slot');
		expect(slotError({ id: rand(16), kind: 'passkey', key, salt: rand(16), credentialId: rand(64), label: 'x'.repeat(65) })).toBe('err.protect.label');
	});
});
