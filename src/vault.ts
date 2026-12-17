/**
 * Crypto for key protection.
 *
 * - An account's key pair is ECDH P-256. Its private key (PKCS8) is kept only wrapped with AES-GCM under
 *   32-byte slot keys (key file, password, passkey), and copied into an agent's grant when it connects.
 * - A protected value is sealed to the public key: ephemeral ECDH → HKDF-SHA-256 → AES-256-GCM.
 * - The 4-character hint of a protected value is sealed under a MASTER_KEY-derived key, and the protection
 *   record and protected entries carry an HMAC under another one, so a KV-only writer changes nothing.
 *
 * Nothing here logs. Callers must not log what goes in or comes out either.
 */

const te = new TextEncoder();
const td = new TextDecoder();

export function b64u(bytes: Uint8Array): string {
	let bin = '';
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64u(s: string): Uint8Array {
	if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new Error('bad base64url');
	const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

/** MASTER_KEY's 32 bytes. It may be written as standard base64 or base64url, with or without padding. */
export function masterKeyBytes(masterKey: string): Uint8Array {
	if (!masterKey) throw new Error('MASTER_KEY is not set');
	const bin = atob(masterKey.replace(/-/g, '+').replace(/_/g, '/'));
	if (bin.length !== 32) throw new Error('MASTER_KEY must be 32 random bytes, base64');
	const out = new Uint8Array(32);
	for (let i = 0; i < 32; i++) out[i] = bin.charCodeAt(i);
	return out;
}

/** Keys derived from MASTER_KEY, kept for the isolate's life: deriving them again on every entry costs CPU time. */
const derived = new Map<string, Promise<CryptoKey>>();
const MAX_DERIVED = 32;

function fromMaster(masterKey: string, info: string, algorithm: SubtleCryptoImportKeyAlgorithm, usages: string[]): Promise<CryptoKey> {
	const id = JSON.stringify([masterKey, info, algorithm, usages]);
	let key = derived.get(id);
	if (!key) {
		if (derived.size >= MAX_DERIVED) derived.clear();
		key = (async () => {
			const base = await crypto.subtle.importKey('raw', masterKeyBytes(masterKey), 'HKDF', false, ['deriveKey']);
			return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: te.encode(info) }, base, algorithm, false, usages);
		})();
		derived.set(id, key);
		key.catch(() => derived.delete(id));
	}
	return key;
}

// ---------- key pairs and slots ----------

export interface KeyPair {
	keyPairId: string;
	/** Raw P-256 point, base64url. */
	publicKey: string;
	/** PKCS8. */
	privateKey: Uint8Array;
}

export interface Sealed {
	iv: string;
	ct: string;
}

export interface SlotAad {
	userId: number;
	keyPairId: string;
	slotId: string;
}

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;

export async function generateKeyPair(): Promise<KeyPair> {
	const pair = (await crypto.subtle.generateKey(ECDH, true, ['deriveBits'])) as CryptoKeyPair;
	const publicKey = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
	const privateKey = new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
	return { keyPairId: b64u(crypto.getRandomValues(new Uint8Array(16))), publicKey: b64u(publicKey), privateKey };
}

const slotAad = (a: SlotAad) => te.encode(JSON.stringify({ v: 1, user: a.userId, kp: a.keyPairId, slot: a.slotId }));

export async function wrapPrivateKey(slotKey: Uint8Array, privateKey: Uint8Array, aad: SlotAad): Promise<Sealed> {
	if (slotKey.length !== 32) throw new Error('slot key must be 32 bytes');
	const key = await crypto.subtle.importKey('raw', slotKey, 'AES-GCM', false, ['encrypt']);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: slotAad(aad) }, key, privateKey));
	return { iv: b64u(iv), ct: b64u(ct) };
}

/** The private key, or null for a wrong key, account, key pair or slot, or a damaged slot. */
export async function unwrapPrivateKey(slotKey: Uint8Array, sealed: Sealed, aad: SlotAad): Promise<Uint8Array | null> {
	if (slotKey.length !== 32) return null;
	try {
		const key = await crypto.subtle.importKey('raw', slotKey, 'AES-GCM', false, ['decrypt']);
		const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64u(sealed.iv), additionalData: slotAad(aad) }, key, fromB64u(sealed.ct));
		return new Uint8Array(pt);
	} catch {
		return null;
	}
}

// ---------- values sealed to a public key ----------

export interface PublicSealed {
	epk: string;
	iv: string;
	ct: string;
}

const ENTRY_INFO = te.encode('secret-mcp-proxy:entry:v1');

async function entryKey(priv: CryptoKey, pub: CryptoKey, epk: Uint8Array, usage: string): Promise<CryptoKey> {
	const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub } as unknown as SubtleCryptoDeriveKeyAlgorithm, priv, 256);
	const base = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
	return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: epk, info: ENTRY_INFO }, base, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

export async function sealToPublicKey(publicKey: string, plaintext: string, aad: Uint8Array): Promise<PublicSealed> {
	const pub = await crypto.subtle.importKey('raw', fromB64u(publicKey), ECDH, false, []);
	const eph = (await crypto.subtle.generateKey(ECDH, true, ['deriveBits'])) as CryptoKeyPair;
	const epk = new Uint8Array((await crypto.subtle.exportKey('raw', eph.publicKey)) as ArrayBuffer);
	const key = await entryKey(eph.privateKey, pub, epk, 'encrypt');
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, te.encode(plaintext)));
	return { epk: b64u(epk), iv: b64u(iv), ct: b64u(ct) };
}

/** Import once when opening several values. */
export function importPrivateKey(privateKey: Uint8Array): Promise<CryptoKey> {
	return crypto.subtle.importKey('pkcs8', privateKey, ECDH, false, ['deriveBits']);
}

/** Throws when the key or additional data is wrong, or the value was changed. */
export async function openWithPrivateKey(privateKey: Uint8Array | CryptoKey, sealed: PublicSealed, aad: Uint8Array): Promise<string> {
	const priv = privateKey instanceof Uint8Array ? await importPrivateKey(privateKey) : privateKey;
	const epk = fromB64u(sealed.epk);
	const pub = await crypto.subtle.importKey('raw', epk, ECDH, false, []);
	const key = await entryKey(priv, pub, epk, 'decrypt');
	const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64u(sealed.iv), additionalData: aad }, key, fromB64u(sealed.ct));
	return td.decode(pt);
}

// ---------- under MASTER_KEY ----------

export async function sealWithMaster(masterKey: string, plaintext: string, info: string): Promise<Sealed> {
	const key = await fromMaster(masterKey, info, { name: 'AES-GCM', length: 256 }, ['encrypt']);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(plaintext)));
	return { iv: b64u(iv), ct: b64u(ct) };
}

export async function openWithMaster(masterKey: string, sealed: Sealed, info: string): Promise<string | null> {
	try {
		const key = await fromMaster(masterKey, info, { name: 'AES-GCM', length: 256 }, ['decrypt']);
		return td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64u(sealed.iv) }, key, fromB64u(sealed.ct)));
	} catch {
		return null;
	}
}

// ---------- MAC ----------

export function macKey(masterKey: string): Promise<CryptoKey> {
	return fromMaster(masterKey, 'secret-mcp-proxy:protection-mac:v1', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign', 'verify']);
}

/** JSON with object keys sorted at every depth, so equal values always give equal bytes. */
export function canonicalJson(value: unknown): string {
	return JSON.stringify(sortKeys(value));
}

function sortKeys(v: unknown): unknown {
	if (Array.isArray(v)) return v.map(sortKeys);
	if (v && typeof v === 'object') {
		const out: Record<string, unknown> = {};
		for (const k of Object.keys(v).sort()) out[k] = sortKeys((v as Record<string, unknown>)[k]);
		return out;
	}
	return v;
}

export async function mac(key: CryptoKey, value: unknown): Promise<string> {
	return b64u(new Uint8Array(await crypto.subtle.sign('HMAC', key, te.encode(canonicalJson(value)))));
}

export async function macOk(key: CryptoKey, value: unknown, tag: unknown): Promise<boolean> {
	if (typeof tag !== 'string') return false;
	try {
		return await crypto.subtle.verify('HMAC', key, fromB64u(tag), te.encode(canonicalJson(value)));
	} catch {
		return false;
	}
}
