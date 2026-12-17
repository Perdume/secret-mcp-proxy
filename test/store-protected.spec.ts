import { env as bindings } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { writeProtection, type Unlocked } from '../src/protection';
import { encryptEntry, listSecretInfo, loadSecretRules, loadSecrets, protectSecrets, putSecret, rekeySecrets, unprotectSecrets, ValidationError } from '../src/store';
import { b64u, generateKeyPair, sealToPublicKey } from '../src/vault';
import { setStoredProtection } from './helpers';
import { deleteSecret } from '../src/store';

const env = { ...(bindings as any), MASTER_KEY: b64u(crypto.getRandomValues(new Uint8Array(32))) };
const MAX = 20;
let next = 1;
const uid = () => 8_000_000 + next++ * 1000 + Math.floor(Math.random() * 1000);
const kvKey = (id: number) => `secrets:v2:${id}`;
const VALUE = 'sk-proj-abcdefghijklmnop1234';
const OTHER = 'sk-proj-zyxwvutsrqponmlk9876';

async function turnOn(userId: number) {
	const pair = await generateKeyPair();
	await writeProtection(env, userId, { v: 1, mode: 'on', keyPairId: pair.keyPairId, publicKey: pair.publicKey, since: new Date().toISOString(), slots: [] });
	const vault: Unlocked = { keyPairId: pair.keyPairId, privateKey: pair.privateKey };
	return { pair, vault };
}

const raw = async (u: number) => (await env.SECRETS_KV.get(kvKey(u), 'json')) as any;

describe('protected entries', () => {
	it('with protection on, a saved key is sealed and the store plus MASTER_KEY cannot open it', async () => {
		const u = uid();
		const { vault } = await turnOn(u);
		await putSecret(env, u, 'OPENAI', { value: VALUE, domains: ['api.openai.com'] }, MAX);
		const e = (await raw(u)).OPENAI;
		expect(e.sealed).toBeTruthy();
		expect(e.ct).toBeUndefined();
		expect(e.kp).toBe(vault.keyPairId);
		expect(JSON.stringify(e)).not.toContain('1234');
		expect(await loadSecrets(env, u, null)).toEqual({});
		expect((await loadSecrets(env, u, vault)).OPENAI).toEqual({ value: VALUE, domains: ['api.openai.com'], allowIn: ['header'] });
	});

	it('a protected key lists its last 4 characters', async () => {
		const u = uid();
		await turnOn(u);
		const saved = await putSecret(env, u, 'OPENAI', { value: VALUE, domains: ['api.openai.com'] }, MAX);
		expect(saved.hint).toBe('…1234');
		const [info] = await listSecretInfo(env, u);
		expect(info).toMatchObject({ tag: 'OPENAI', hint: '…1234' });
		expect(info.broken).toBeUndefined();
		expect(info.preProtection).toBeUndefined();
	});

	it('a KV edit to a protected entry is skipped and listed as broken', async () => {
		const u = uid();
		const { pair, vault } = await turnOn(u);
		await putSecret(env, u, 'OPENAI', { value: VALUE, domains: ['api.openai.com'] }, MAX);
		const map = await raw(u);
		map.OPENAI.sealed = await sealToPublicKey(pair.publicKey, OTHER, new TextEncoder().encode('x'));
		await env.SECRETS_KV.put(kvKey(u), JSON.stringify(map));
		expect(await loadSecrets(env, u, vault)).toEqual({});
		expect((await listSecretInfo(env, u))[0].broken).toBe(true);

		map.OPENAI = (await raw(u)).OPENAI;
		map.OPENAI.domains = ['evil.example.com'];
		await env.SECRETS_KV.put(kvKey(u), JSON.stringify(map));
		expect(await loadSecrets(env, u, vault)).toEqual({});
	});

	it('protectSecrets moves existing keys and marks them; saving again clears the mark', async () => {
		const u = uid();
		await putSecret(env, u, 'OPENAI', { value: VALUE, domains: ['api.openai.com'] }, MAX);
		const { pair, vault } = await turnOn(u);
		expect(await protectSecrets(env, u, pair)).toEqual({ failed: [] });
		const e = (await raw(u)).OPENAI;
		expect(e.ct).toBeUndefined();
		expect(e.pre).toBe(true);
		expect(await loadSecrets(env, u, null)).toEqual({});
		expect((await loadSecrets(env, u, vault)).OPENAI.value).toBe(VALUE);
		expect((await listSecretInfo(env, u))[0]).toMatchObject({ hint: '…1234', preProtection: true });

		await putSecret(env, u, 'OPENAI', { value: OTHER, domains: ['api.openai.com'] }, MAX);
		expect((await raw(u)).OPENAI.pre).toBeUndefined();
		expect((await listSecretInfo(env, u))[0].preProtection).toBeUndefined();
	});

	it('unprotectSecrets moves them back under MASTER_KEY', async () => {
		const u = uid();
		const { vault } = await turnOn(u);
		await putSecret(env, u, 'OPENAI', { value: VALUE, domains: ['api.openai.com'] }, MAX);
		await writeProtection(env, u, { v: 1, mode: 'none' });
		expect(await unprotectSecrets(env, u, vault)).toEqual({ failed: [] });
		const e = (await raw(u)).OPENAI;
		expect(e.sealed).toBeUndefined();
		expect(e.kp).toBeUndefined();
		expect(e.mac).toBeUndefined();
		expect((await loadSecrets(env, u, null)).OPENAI.value).toBe(VALUE);
		expect((await listSecretInfo(env, u))[0]).toMatchObject({ hint: '…1234' });
	});

	it('rekeySecrets moves keys to a new pair; the old private key no longer opens them', async () => {
		const u = uid();
		const { vault } = await turnOn(u);
		await putSecret(env, u, 'OPENAI', { value: VALUE, domains: ['api.openai.com'] }, MAX);
		const next = await turnOn(u);
		const hintBox = (await raw(u)).OPENAI.hintBox;
		expect(await rekeySecrets(env, u, vault, next.pair)).toEqual({ failed: [] });
		expect((await raw(u)).OPENAI.hintBox).toEqual(hintBox); // the hint doesn't change with the lock: no new work
		expect(await loadSecrets(env, u, vault)).toEqual({});
		expect((await loadSecrets(env, u, next.vault)).OPENAI.value).toBe(VALUE);
		expect((await raw(u)).OPENAI.kp).toBe(next.vault.keyPairId);
	});

	it('rekey and unprotect name the keys they could not move and leave them as they are', async () => {
		const u = uid();
		const { vault } = await turnOn(u);
		await putSecret(env, u, 'OPENAI', { value: VALUE, domains: ['api.openai.com'] }, MAX);
		const stranger = await generateKeyPair();
		const wrong: Unlocked = { keyPairId: stranger.keyPairId, privateKey: stranger.privateKey };
		const before = (await raw(u)).OPENAI;
		expect(await unprotectSecrets(env, u, wrong)).toEqual({ failed: ['OPENAI'] });
		expect((await raw(u)).OPENAI).toEqual(before);
		expect((await loadSecrets(env, u, vault)).OPENAI.value).toBe(VALUE);
	});

	it('saving is refused while the record is broken', async () => {
		const u = uid();
		await turnOn(u);
		await setStoredProtection(env.SECRETS_KV, u, { record: { v: 1, mode: 'none' }, mac: 'forged' });
		await expect(putSecret(env, u, 'OPENAI', { value: VALUE, domains: ['api.openai.com'] }, MAX)).rejects.toMatchObject({ key: 'err.protect.broken' });
		await expect(putSecret(env, u, 'OPENAI', { value: VALUE, domains: ['api.openai.com'] }, MAX)).rejects.toBeInstanceOf(ValidationError);
	});

	it('loadSecretRules lists protected tags and rules without a vault', async () => {
		const u = uid();
		await turnOn(u);
		await putSecret(env, u, 'OPENAI', { value: VALUE, domains: ['api.openai.com'], allowIn: ['header', 'url'] }, MAX);
		expect(await loadSecretRules(env, u)).toEqual({ OPENAI: { domains: ['api.openai.com'], allowIn: ['header', 'url'] } });
	});

	// The store and MASTER_KEY open such a key now, not only an old copy: it says so, and the next write seals it.
	it('a MASTER_KEY entry in a protected account still works, is listed as not protected yet, and the next write seals it', async () => {
		const u = uid();
		const { vault } = await turnOn(u);
		const late = (tag: string) => encryptEntry(env, u, tag, { value: VALUE, domains: ['api.openai.com'], allowIn: ['header'] });
		await env.SECRETS_KV.put(kvKey(u), JSON.stringify({ ...(await raw(u)), LATE: await late('LATE') }));
		expect((await loadSecrets(env, u, vault)).LATE.value).toBe(VALUE);
		expect((await loadSecrets(env, u, null)).LATE.value).toBe(VALUE);
		const info = (await listSecretInfo(env, u))[0];
		expect(info).toMatchObject({ tag: 'LATE', hint: '…1234', unprotected: true });
		expect(info.preProtection).toBeUndefined();

		await putSecret(env, u, 'OTHER', { value: OTHER, domains: ['api.openai.com'] }, MAX);
		expect((await raw(u)).LATE.sealed).toBeDefined();
		expect((await loadSecrets(env, u, null)).LATE).toBeUndefined();
		expect((await loadSecrets(env, u, vault)).LATE.value).toBe(VALUE);
		expect((await listSecretInfo(env, u)).find((s) => s.tag === 'LATE')).toMatchObject({ preProtection: true });
		expect((await listSecretInfo(env, u)).some((s) => s.unprotected)).toBe(false);

		await env.SECRETS_KV.put(kvKey(u), JSON.stringify({ ...(await raw(u)), LATER: await late('LATER') }));
		await deleteSecret(env, u, 'OTHER');
		expect((await raw(u)).LATER.sealed).toBeDefined();
	});

	it('a protected entry sealed to a lock that is no longer current is listed as broken', async () => {
		const u = uid();
		await turnOn(u);
		await putSecret(env, u, 'OPENAI', { value: VALUE, domains: ['api.openai.com'] }, MAX);
		await turnOn(u);
		expect((await listSecretInfo(env, u))[0].broken).toBe(true);
		await writeProtection(env, u, { v: 1, mode: 'none' });
		expect((await listSecretInfo(env, u))[0].broken).toBe(true);
	});
});
