import { env as bindings } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { approvableHost, countSecrets, deleteAllSecrets, deleteSecret, encryptEntry, listSecretInfo, loadSecrets, putSecret } from '../src/store';

function b64(bytes: Uint8Array) {
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}

const env = { ...(bindings as any), MASTER_KEY: b64(crypto.getRandomValues(new Uint8Array(32))) };
const MAX = 20;
let next = 1;
const uid = () => 5_000_000 + next++ * 1000 + Math.floor(Math.random() * 1000);
const kvKey = (id: number) => `secrets:v2:${id}`;

describe('per-user secret store', () => {
	it('a legacy anywhere entry loads as an empty list and can be re-saved', async () => {
		const u = uid();
		const entry = await encryptEntry(env, u, 'OLD', { value: 'legacy-value-123', domains: ['*'], allowIn: ['header'] });
		await env.SECRETS_KV.put(kvKey(u), JSON.stringify({ OLD: entry }));
		const loaded = await loadSecrets(env, u, null);
		expect(loaded.OLD).toEqual({ value: 'legacy-value-123', domains: [], allowIn: ['header'] });
		const [info] = await listSecretInfo(env, u);
		expect(info.domains).toEqual([]);
		expect(info.broken).toBeUndefined();
		await putSecret(env, u, 'OLD', { value: 'legacy-value-123', domains: [] }, MAX);
		expect((await loadSecrets(env, u, null)).OLD.value).toBe('legacy-value-123');
	});

	it('tells which hosts can be approved', () => {
		// A private public suffix (httpbin.org, workers.dev) is its operator's own host: others only get names under it.
		for (const h of ['api.example.com', '203.0.113.5', 'httpbin.org', 'workers.dev']) expect(approvableHost(h), h).toBe(true);
		for (const h of ['*.example.com', 'co.uk', '1.2.3', '[::1]', '::1', 'foo..bar', '', 'Api.Example.com']) expect(approvableHost(h), h).toBe(false);
	});

	it('keeps values encrypted and returns only metadata to the admin side', async () => {
		const u = uid();
		await putSecret(env, u, 'GH_TOKEN', { value: 'ghp_abcdefghijklmnop1234', domains: ['API.GitHub.com'], allowIn: ['header'] }, MAX);
		expect(await env.SECRETS_KV.get(kvKey(u))).not.toContain('ghp_abcdefghijklmnop1234');
		const [info] = await listSecretInfo(env, u);
		expect(info).toMatchObject({ tag: 'GH_TOKEN', domains: ['api.github.com'], allowIn: ['header'], hint: '…1234' });
		expect(JSON.stringify(info)).not.toContain('ghp_abcdefghijklmnop1234');
		expect((await loadSecrets(env, u, null)).GH_TOKEN.value).toBe('ghp_abcdefghijklmnop1234');
	});

	it("keeps each user's keys separate", async () => {
		const [a, b] = [uid(), uid()];
		await putSecret(env, a, 'A', { value: 'value-of-a-123456', domains: ['a.test'] }, MAX);
		expect(await listSecretInfo(env, b)).toEqual([]);
		expect((await loadSecrets(env, b, null)).A).toBeUndefined();
		expect(await deleteSecret(env, b, 'A')).toBe(false);
		expect((await loadSecrets(env, a, null)).A.value).toBe('value-of-a-123456');
	});

	it('refuses a ciphertext moved to another user, tag, or policy', async () => {
		const [a, b] = [uid(), uid()];
		await putSecret(env, a, 'ONE', { value: 'value-of-one-123456', domains: ['one.test'], allowIn: ['header'] }, MAX);
		const original = JSON.parse((await env.SECRETS_KV.get(kvKey(a)))!);

		await env.SECRETS_KV.put(kvKey(b), JSON.stringify(original)); // another user
		expect((await loadSecrets(env, b, null)).ONE).toBeUndefined();
		expect((await listSecretInfo(env, b))[0].broken).toBe(true);

		await env.SECRETS_KV.put(kvKey(a), JSON.stringify({ TWO: original.ONE })); // another tag
		expect((await loadSecrets(env, a, null)).TWO).toBeUndefined();

		await env.SECRETS_KV.put(kvKey(a), JSON.stringify({ ONE: { ...original.ONE, domains: ['evil.test'] } })); // other domains
		expect((await loadSecrets(env, a, null)).ONE).toBeUndefined();
		expect((await listSecretInfo(env, a))[0].broken).toBe(true);

		await env.SECRETS_KV.put(kvKey(a), JSON.stringify({ ONE: { ...original.ONE, allowIn: ['header', 'body'] } })); // other placement
		expect((await loadSecrets(env, a, null)).ONE).toBeUndefined();

		await env.SECRETS_KV.put(kvKey(a), JSON.stringify(original));
		expect((await loadSecrets(env, a, null)).ONE.value).toBe('value-of-one-123456');
	});

	it('validates values and domains', async () => {
		const u = uid();
		const put = (value: string, domains: string[], allowIn?: string[]) => putSecret(env, u, 'X', { value, domains, allowIn }, MAX);
		await expect(put('', ['a.test'])).rejects.toMatchObject({ key: 'err.store.valueRequired' });
		await expect(put('1234567', ['a.test'])).rejects.toMatchObject({ key: 'err.store.valueTooShort', params: { min: 8 } });
		await expect(put('x'.repeat(4097), ['a.test'])).rejects.toMatchObject({ key: 'err.store.valueTooLong', params: { max: 4096 } });
		await expect(put('x'.repeat(4096), ['a.test'])).resolves.toBeTruthy();
		await expect(put('12345678', [])).resolves.toMatchObject({ domains: [] });
		await expect(put('12345678', ['*'])).rejects.toMatchObject({ key: 'err.store.domainFormat' });
		for (const d of ['*.com', '*.co.uk', '*.workers.dev', '*.github.io', '*.httpbin.org', 'co.uk']) {
			await expect(put('12345678', [d]), d).rejects.toMatchObject({ key: 'err.store.publicSuffix', params: { domain: d } });
		}
		// The exact host of a private suffix is one operator's site, so it can be listed; a wildcard over it can't.
		for (const d of ['httpbin.org', 'github.io', 'workers.dev']) await expect(put('12345678', [d]), d).resolves.toMatchObject({ domains: [d] });
		for (const d of ['1.2.3.4', '10.0.0.1']) await expect(put('12345678', [d]), d).resolves.toMatchObject({ domains: [d] });
		for (const d of ['*.3.4', '*.168.1.1', '1.2.3.999', '1.2.3']) await expect(put('12345678', [d]), d).rejects.toMatchObject({ key: 'err.store.ipAddress', params: { domain: d } });
		await expect(put('12345678', ['https://api.a.test/v1'])).rejects.toMatchObject({ key: 'err.store.domainFormat' });
		await expect(put('12345678', Array.from({ length: 11 }, (_, i) => `d${i}.test`))).rejects.toMatchObject({ key: 'err.store.tooManyDomains', params: { max: 10 } });
		await expect(put('12345678', ['*.openai.com', 'api.openai.com'])).resolves.toMatchObject({ allowIn: ['header'] });
		await expect(put('12345678', ['a.test'], ['url', 'nope'])).rejects.toMatchObject({ key: 'err.store.placements' });
		await expect(putSecret(env, u, 'lower', { value: '12345678', domains: ['a.test'] }, MAX)).rejects.toMatchObject({ key: 'err.store.tagName' });
	});

	it('caps the number of tags per user', async () => {
		const u = uid();
		await putSecret(env, u, 'A', { value: '12345678', domains: ['a.test'] }, 2);
		await putSecret(env, u, 'B', { value: '12345678', domains: ['a.test'] }, 2);
		await expect(putSecret(env, u, 'C', { value: '12345678', domains: ['a.test'] }, 2)).rejects.toMatchObject({ key: 'err.store.tooManyKeys', params: { max: 2 } });
		await expect(putSecret(env, u, 'B', { value: '87654321', domains: ['b.test'] }, 2)).resolves.toBeTruthy();
		expect(await countSecrets(env, u)).toBe(2);
	});

	it('shows a hint only for keys of 16+ characters', async () => {
		const u = uid();
		await putSecret(env, u, 'SHORT', { value: '123456789012345', domains: ['a.test'] }, MAX);
		await putSecret(env, u, 'LONG', { value: '1234567890123456', domains: ['a.test'] }, MAX);
		const info = Object.fromEntries((await listSecretInfo(env, u)).map((s) => [s.tag, s.hint]));
		expect(info).toEqual({ LONG: '…3456', SHORT: '' });
	});

	it('keeps no part of the value in plain text in KV, but still shows the hint', async () => {
		const u = uid();
		await putSecret(env, u, 'LONG', { value: 'abcdefghijklWXYZ', domains: ['a.test'] }, MAX);
		expect(await env.SECRETS_KV.get(kvKey(u))).not.toContain('WXYZ');
		expect((await listSecretInfo(env, u))[0].hint).toBe('…WXYZ');
	});

	it('ignores a hint stored by older versions', async () => {
		const u = uid();
		await putSecret(env, u, 'OLD', { value: 'abcdefghijklWXYZ', domains: ['a.test'] }, MAX);
		const raw = JSON.parse((await env.SECRETS_KV.get(kvKey(u)))!);
		raw.OLD.hint = '…FAKE';
		await env.SECRETS_KV.put(kvKey(u), JSON.stringify(raw));
		expect((await listSecretInfo(env, u))[0].hint).toBe('…WXYZ');
		expect((await loadSecrets(env, u, null)).OLD.value).toBe('abcdefghijklWXYZ');
	});

	it('deletes one key or all keys of a user', async () => {
		const u = uid();
		await putSecret(env, u, 'A', { value: '12345678', domains: ['a.test'] }, MAX);
		await putSecret(env, u, 'B', { value: '12345678', domains: ['a.test'] }, MAX);
		expect(await deleteSecret(env, u, 'A')).toBe(true);
		expect(await countSecrets(env, u)).toBe(1);
		await deleteAllSecrets(env, u);
		expect(await env.SECRETS_KV.get(kvKey(u))).toBeNull();
	});
});
