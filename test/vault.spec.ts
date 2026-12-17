import { describe, expect, it } from 'vitest';
import {
	b64u,
	canonicalJson,
	fromB64u,
	generateKeyPair,
	mac,
	macKey,
	macOk,
	masterKeyBytes,
	openWithMaster,
	openWithPrivateKey,
	sealToPublicKey,
	sealWithMaster,
	unwrapPrivateKey,
	wrapPrivateKey,
} from '../src/vault';

const master = () => b64u(crypto.getRandomValues(new Uint8Array(32)));
const enc = (s: string) => new TextEncoder().encode(s);

describe('vault primitives', () => {
	it('base64url round-trips and rejects bad input', () => {
		const bytes = crypto.getRandomValues(new Uint8Array(33));
		expect(fromB64u(b64u(bytes))).toEqual(bytes);
		expect(b64u(bytes)).not.toMatch(/[+/=]/);
		expect(() => fromB64u('not base64!')).toThrow();
	});

	it('reads MASTER_KEY as standard base64 or base64url, and refuses anything but 32 bytes', () => {
		const raw = crypto.getRandomValues(new Uint8Array(32));
		let std = '';
		for (const b of raw) std += String.fromCharCode(b);
		expect(masterKeyBytes(btoa(std))).toEqual(raw);
		expect(masterKeyBytes(b64u(raw))).toEqual(raw);
		expect(() => masterKeyBytes('')).toThrow();
		expect(() => masterKeyBytes(b64u(new Uint8Array(16)))).toThrow();
	});

	it('a wrapped private key opens only with its slot key, account, key pair and slot', async () => {
		const pair = await generateKeyPair();
		const k = crypto.getRandomValues(new Uint8Array(32));
		const aad = { userId: 1, keyPairId: 'kp', slotId: 's' };
		const sealed = await wrapPrivateKey(k, pair.privateKey, aad);
		expect(await unwrapPrivateKey(k, sealed, aad)).toEqual(pair.privateKey);
		expect(await unwrapPrivateKey(crypto.getRandomValues(new Uint8Array(32)), sealed, aad)).toBeNull();
		expect(await unwrapPrivateKey(k, sealed, { ...aad, userId: 2 })).toBeNull();
		expect(await unwrapPrivateKey(k, sealed, { ...aad, keyPairId: 'kp2' })).toBeNull();
		expect(await unwrapPrivateKey(k, sealed, { ...aad, slotId: 't' })).toBeNull();
	});

	it('refuses slot keys that are not 32 bytes', async () => {
		const pair = await generateKeyPair();
		const aad = { userId: 1, keyPairId: 'kp', slotId: 's' };
		await expect(wrapPrivateKey(new Uint8Array(31), pair.privateKey, aad)).rejects.toThrow();
		const sealed = await wrapPrivateKey(new Uint8Array(32), pair.privateKey, aad);
		expect(await unwrapPrivateKey(new Uint8Array(33), sealed, aad)).toBeNull();
	});

	it('a sealed value opens only with the matching private key and additional data', async () => {
		const pair = await generateKeyPair();
		const other = await generateKeyPair();
		expect(pair.keyPairId).not.toBe(other.keyPairId);
		const sealed = await sealToPublicKey(pair.publicKey, 'sk-test-1234567890abcd', enc('aad'));
		expect(await openWithPrivateKey(pair.privateKey, sealed, enc('aad'))).toBe('sk-test-1234567890abcd');
		await expect(openWithPrivateKey(other.privateKey, sealed, enc('aad'))).rejects.toThrow();
		await expect(openWithPrivateKey(pair.privateKey, sealed, enc('other'))).rejects.toThrow();
	});

	it('the hint box opens only with the same MASTER_KEY and info', async () => {
		const m = master();
		const box = await sealWithMaster(m, '…1234', 'info-a');
		expect(await openWithMaster(m, box, 'info-a')).toBe('…1234');
		expect(await openWithMaster(master(), box, 'info-a')).toBeNull();
		expect(await openWithMaster(m, box, 'info-b')).toBeNull();
	});

	it('derives each MASTER_KEY key once, and a different MASTER_KEY gets its own', async () => {
		const m = master();
		const k = await macKey(m);
		expect(await macKey(m)).toBe(k);
		expect(await macKey(master())).not.toBe(k);
	});

	it('mac ignores key order and changes with any field', async () => {
		const m = master();
		const k = await macKey(m);
		const tag = await mac(k, { a: 1, b: 2, c: { y: [1, 2], x: 'z' } });
		expect(await mac(k, { c: { x: 'z', y: [1, 2] }, b: 2, a: 1 })).toBe(tag);
		expect(canonicalJson({ b: 1, a: { d: 1, c: 2 } })).toBe('{"a":{"c":2,"d":1},"b":1}');
		expect(await macOk(k, { a: 1, b: 2, c: { y: [1, 2], x: 'z' } }, tag)).toBe(true);
		expect(await macOk(k, { a: 1, b: 3, c: { y: [1, 2], x: 'z' } }, tag)).toBe(false);
		expect(await macOk(await macKey(master()), { a: 1, b: 2, c: { y: [1, 2], x: 'z' } }, tag)).toBe(false);
		expect(await macOk(k, { a: 1, b: 2, c: { y: [1, 2], x: 'z' } }, 'garbage!')).toBe(false);
	});

	it('opening 20 sealed values stays well inside a request budget', async () => {
		const pair = await generateKeyPair();
		const sealed = [];
		for (let i = 0; i < 20; i++) sealed.push(await sealToPublicKey(pair.publicKey, 'v'.repeat(60) + String(i).padStart(4, '0'), enc(`a${i}`)));
		const t0 = performance.now();
		for (let i = 0; i < 20; i++) await openWithPrivateKey(pair.privateKey, sealed[i], enc(`a${i}`));
		const ms = performance.now() - t0;
		expect(ms).toBeLessThan(100);
	});
});
