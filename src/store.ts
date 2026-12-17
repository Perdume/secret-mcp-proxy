/**
 * Per-user secret storage.
 *
 * KV key `secrets:v2:<githubId>` holds one user's keys. Each value is AES-GCM encrypted with a key derived
 * from MASTER_KEY for that user (HKDF), and the additional data binds the owner, the tag, the allowed
 * domains and the allowed placements. So whoever can write to KV but lacks MASTER_KEY can't move a
 * ciphertext to another user or tag, or point a key at another domain: it no longer decrypts.
 *
 * A key's list may be empty. Hosts its owner approves later (see the usage object) are kept beside it, not
 * here: a key goes to a host its list names or one its owner approved, and nowhere else.
 *
 * Values are write-only: nothing here returns a stored value except loadSecrets(), which the proxy
 * uses at call time. The admin side only ever sees metadata and a 4-character hint, worked out from the
 * decrypted value when listing: KV holds no part of a value in plain text.
 *
 * The same KV value also holds the account's key protection record, under PROTECTION_FIELD (see
 * protection.ts). Keys and record are always read together and written together, in one put: a request that
 * dies writes nothing, and two that race leave one of them whole. Separate values could end with keys sealed
 * to a lock the record no longer has, which nothing can open.
 */

import { getPublicSuffix, parse } from 'tldts';
import { MAX_DOMAINS_PER_KEY } from './config';
import { LocalizedError } from './i18n';
import { LEGACY_PROTECTION_KEY, parseProtection, sealRecord, type ProtectionNone, type ProtectionOn, type ProtectionState, type Unlocked } from './protection';
import { importPrivateKey, mac, macKey, macOk, masterKeyBytes, openWithMaster, openWithPrivateKey, sealToPublicKey, sealWithMaster, type PublicSealed, type Sealed } from './vault';

export type Placement = 'header' | 'url' | 'body';

export interface SecretEntry {
	value: string;
	domains: string[];
	allowIn: Placement[];
}

export type Secrets = Record<string, SecretEntry>;

export interface StoreEnv {
	SECRETS_KV: KVNamespace;
	MASTER_KEY: string;
}

/**
 * One stored key. Either under MASTER_KEY (`iv`, `ct`) or, with key protection on, sealed to the account's
 * public key (`sealed`, `kp`, `hintBox`, `mac`; see vault.ts). `pre` marks a protected key that was saved
 * before protection was turned on: an old copy of the store plus MASTER_KEY still opens it.
 */
export interface StoredEntry {
	iv?: string; // base64
	ct?: string; // base64
	sealed?: PublicSealed;
	/** Key pair ID the value is sealed to. */
	kp?: string;
	/** The 4-character hint under MASTER_KEY. Not called `hint`: writeSnapshot deletes that. */
	hintBox?: Sealed;
	pre?: true;
	mac?: string;
	domains: string[];
	allowIn: Placement[];
	/** Written by older versions: the last 4 characters in plain text. Never read; dropped on the next write. */
	hint?: string;
	updatedAt: string;
}

type StoredMap = Record<string, StoredEntry>;

export interface SecretInfo {
	tag: string;
	domains: string[];
	allowIn: Placement[];
	hint: string;
	updatedAt: string;
	broken?: boolean;
	/** Sealed when key protection was turned on: an old copy of the store can still open it. */
	preProtection?: true;
	/** Still under MASTER_KEY in an account with protection on: the store opens it now. The next write seals it. */
	unprotected?: true;
}

export type SecretRules = Record<string, { domains: string[]; allowIn: Placement[] }>;

export interface SecretInput {
	value: unknown;
	domains: unknown;
	allowIn?: unknown;
}

// URL and body placement are opt-in: an allowed API that stores what it receives (a chat message, an
// issue, a gist) would otherwise let the agent write the key somewhere it can read it back.
export const DEFAULT_ALLOW_IN: Placement[] = ['header'];
export const PLACEMENTS: Placement[] = ['header', 'url', 'body'];
export const TAG_NAME = /^[A-Z0-9_]{1,64}$/;
const DOMAIN_RULE = /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
const MIN_VALUE_LENGTH = 8;
// Every key is matched against each response in about 8 encodings: past a few thousand characters that costs
// more CPU than a Worker request has.
const MAX_VALUE_LENGTH = 4096;
const HINT_MIN_LENGTH = 16;

const kvKey = (userId: number) => `secrets:v2:${userId}`;
/** Where the protection record sits in the account's KV value. Not a tag: tags are [A-Z0-9_]. */
export const PROTECTION_FIELD = '#protection';

export class ValidationError extends LocalizedError {}

// ---------- crypto ----------

function b64encode(bytes: Uint8Array): string {
	let bin = '';
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin);
}

function b64decode(s: string): Uint8Array {
	const bin = atob(s);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

async function userKey(env: StoreEnv, userId: number): Promise<CryptoKey> {
	const master = await crypto.subtle.importKey('raw', masterKeyBytes(env.MASTER_KEY), 'HKDF', false, ['deriveKey']);
	return crypto.subtle.deriveKey(
		{ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode(`secret-mcp-proxy:user:${userId}`) },
		master,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt'],
	);
}

function aad(userId: number, tag: string, domains: string[], allowIn: Placement[]): Uint8Array {
	const policy = { v: 2, user: userId, tag, domains: [...domains].sort(), allowIn: [...allowIn].sort() };
	return new TextEncoder().encode(JSON.stringify(policy));
}

async function decryptEntry(key: CryptoKey, userId: number, tag: string, e: StoredEntry): Promise<string> {
	if (e.iv === undefined || e.ct === undefined) throw new Error('not a MASTER_KEY entry');
	const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64decode(e.iv), additionalData: aad(userId, tag, e.domains, e.allowIn) }, key, b64decode(e.ct));
	return new TextDecoder().decode(pt);
}

// ---------- protected entries ----------

const HINT_INFO = 'secret-mcp-proxy:hint:v1';
const isProtected = (e: StoredEntry) => e.sealed !== undefined;

function entryMacValue(userId: number, tag: string, e: StoredEntry) {
	return { userId, tag, sealed: e.sealed, kp: e.kp, domains: e.domains, allowIn: e.allowIn, hintBox: e.hintBox, pre: e.pre, updatedAt: e.updatedAt };
}

async function sealEntry(
	env: StoreEnv,
	userId: number,
	tag: string,
	v: { value: string; domains: string[]; allowIn: Placement[] },
	to: { keyPairId: string; publicKey: string },
	opts: { pre?: boolean; updatedAt?: string; mk?: CryptoKey; hintBox?: Sealed } = {},
): Promise<StoredEntry> {
	const e: StoredEntry = {
		sealed: await sealToPublicKey(to.publicKey, v.value, aad(userId, tag, v.domains, v.allowIn)),
		kp: to.keyPairId,
		hintBox: opts.hintBox ?? (await sealWithMaster(env.MASTER_KEY, makeHint(v.value), HINT_INFO)),
		domains: v.domains,
		allowIn: v.allowIn,
		updatedAt: opts.updatedAt ?? new Date().toISOString(),
	};
	if (opts.pre) e.pre = true;
	e.mac = await mac(opts.mk ?? (await macKey(env.MASTER_KEY)), entryMacValue(userId, tag, e));
	return e;
}

async function openSealed(userId: number, tag: string, e: StoredEntry, priv: CryptoKey): Promise<string> {
	return openWithPrivateKey(priv, e.sealed!, aad(userId, tag, e.domains, e.allowIn));
}

// ---------- KV ----------

/** An account's KV value: its keys and, as stored, its protection record (undefined when it has none). */
interface Snapshot {
	entries: StoredMap;
	protection: unknown;
}

async function readSnapshot(env: StoreEnv, userId: number): Promise<Snapshot> {
	const all = ((await env.SECRETS_KV.get(kvKey(userId), 'json')) as Record<string, unknown> | null) ?? {};
	const { [PROTECTION_FIELD]: field, ...entries } = all;
	let protection = field;
	// 2.6.0 kept the record under its own key. It matters only to an account that has protected keys, and
	// moves into this value with the next write.
	if (protection === undefined && Object.values(entries).some((e) => isProtected(e as StoredEntry))) {
		protection = (await env.SECRETS_KV.get(LEGACY_PROTECTION_KEY(userId), 'json').catch(() => 'unreadable')) ?? undefined;
	}
	return { entries: entries as StoredMap, protection };
}

async function writeSnapshot(env: StoreEnv, userId: number, snap: Snapshot): Promise<void> {
	for (const e of Object.values(snap.entries)) delete e.hint;
	const value: Record<string, unknown> = { ...snap.entries };
	if (snap.protection !== undefined) value[PROTECTION_FIELD] = snap.protection;
	if (Object.keys(value).length === 0) await env.SECRETS_KV.delete(kvKey(userId));
	else await env.SECRETS_KV.put(kvKey(userId), JSON.stringify(value));
}

async function readStored(env: StoreEnv, userId: number): Promise<StoredMap> {
	return (await readSnapshot(env, userId)).entries;
}

/** The account's protection state, from the same value as its keys. */
export async function readProtectionState(env: StoreEnv, userId: number): Promise<ProtectionState> {
	return parseProtection(env, userId, (await readSnapshot(env, userId)).protection);
}

/**
 * A user's secrets with their real values. Only the proxy path should call this. Protected entries open only
 * with `vault`, the private key from the agent's own grant, and only if they pass their MAC.
 */
export async function loadSecrets(env: StoreEnv, userId: number, vault: Unlocked | null): Promise<Secrets> {
	const stored = await readStored(env, userId);
	const secrets: Secrets = {};
	const tags = Object.keys(stored);
	if (tags.length === 0) return secrets;
	let key: CryptoKey | null = null;
	let mk: CryptoKey | null = null;
	let priv: CryptoKey | null = null;
	for (const tag of tags) {
		const e = stored[tag];
		try {
			let value: string;
			if (isProtected(e)) {
				if (!vault || e.kp !== vault.keyPairId) throw new Error('locked');
				mk ??= await macKey(env.MASTER_KEY);
				if (!(await macOk(mk, entryMacValue(userId, tag, e), e.mac))) throw new Error('mac');
				priv ??= await importPrivateKey(vault.privateKey);
				value = await openSealed(userId, tag, e, priv);
			} else {
				key ??= await userKey(env, userId);
				value = await decryptEntry(key, userId, tag, e);
			}
			secrets[tag] = { value, domains: usableRules(e.domains), allowIn: e.allowIn };
		} catch {
			// Wrong MASTER_KEY or a tampered entry: leave the tag out rather than take the whole proxy down.
			console.warn(JSON.stringify({ secret: tag, user: userId, error: 'could not be decrypted; skipped' }));
		}
	}
	return secrets;
}

/** Tags and their rules, for the tool list. No decryption. */
export async function loadSecretRules(env: StoreEnv, userId: number): Promise<SecretRules> {
	const stored = await readStored(env, userId);
	const out: SecretRules = {};
	for (const [tag, e] of Object.entries(stored)) out[tag] = { domains: usableRules(e.domains), allowIn: e.allowIn };
	return out;
}

/**
 * Metadata only, for the admin page. A protected key's hint comes from its MASTER_KEY hint box; it is broken
 * when it fails its MAC or hint box, or is sealed to a lock other than the account's current one.
 */
export async function listSecretInfo(env: StoreEnv, userId: number): Promise<SecretInfo[]> {
	const snap = await readSnapshot(env, userId);
	const stored = snap.entries;
	const out: SecretInfo[] = [];
	if (Object.keys(stored).length === 0) return out;
	let key: CryptoKey | null = null;
	let mk: CryptoKey | null = null;
	try {
		key = await userKey(env, userId);
		mk = await macKey(env.MASTER_KEY);
	} catch {
		key = mk = null;
	}
	const protection = await parseProtection(env, userId, snap.protection).catch(() => ({ state: 'broken' }) as const);
	const currentKp = protection.state === 'on' ? protection.record.keyPairId : null;
	for (const [tag, e] of Object.entries(stored)) {
		let broken = !key || !mk;
		let hint = '';
		let pre = false;
		let unprotected = false;
		if (key && mk) {
			try {
				if (isProtected(e)) {
					if (!(await macOk(mk, entryMacValue(userId, tag, e), e.mac)) || !e.hintBox) throw new Error('mac');
					const h = await openWithMaster(env.MASTER_KEY, e.hintBox, HINT_INFO);
					if (h === null) throw new Error('hint');
					hint = h;
					if (protection.state !== 'broken' && e.kp !== currentKp) broken = true;
					pre = e.pre === true;
				} else {
					hint = makeHint(await decryptEntry(key, userId, tag, e));
					unprotected = protection.state === 'on';
				}
			} catch {
				broken = true;
			}
		}
		out.push({
			tag,
			domains: usableRules(e.domains),
			allowIn: e.allowIn,
			hint,
			updatedAt: e.updatedAt,
			...(broken ? { broken } : {}),
			...(pre ? { preProtection: true as const } : {}),
			...(unprotected ? { unprotected: true as const } : {}),
		});
	}
	return out.sort((a, b) => a.tag.localeCompare(b.tag));
}

/** A key's stored rules (without the legacy "*"), or null when there is no such key. No decryption. */
export async function storedRules(env: StoreEnv, userId: number, tag: string): Promise<string[] | null> {
	const e = (await readStored(env, userId))[tag];
	return e ? usableRules(e.domains) : null;
}

export async function countSecrets(env: StoreEnv, userId: number): Promise<number> {
	return Object.keys(await readStored(env, userId)).length;
}

// Written by version 2.4 for a key usable with any host. Such an entry still decrypts (the list is in its
// additional data as stored), but it now names no host: it goes only where its owner approves.
const LEGACY_ANYWHERE = '*';
const usableRules = (domains: string[]) => domains.filter((d) => d !== LEGACY_ANYWHERE);

/**
 * A host the owner may approve for a key with one click: an exact name or an exact IPv4. Never a wildcard
 * (the URL parser keeps a "*" in a hostname), a public suffix, a name ending in an all-digit label or IPv6.
 */
export function approvableHost(host: string): boolean {
	if (isIPv4(host)) return true;
	if (host.includes('*') || !DOMAIN_RULE.test(host)) return false;
	if (/^\d+$/.test(host.split('.').pop() ?? '')) return false;
	return !isIcannSuffix(host);
}

function isIPv4(s: string): boolean {
	const parts = s.split('.');
	return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

function makeHint(value: string): string {
	return value.length >= HINT_MIN_LENGTH ? `…${value.slice(-4)}` : '';
}

// A wildcard over a public suffix ("*.co.uk", "*.workers.dev") would send the key to sites anyone can register
// or create, so it's refused. The list includes the private section (workers.dev, github.io, httpbin.org, ...),
// where anyone can get a subdomain for free.
function isPublicSuffix(host: string): boolean {
	return getPublicSuffix(host, { allowPrivateDomains: true }) === host;
}

// The exact host of a private suffix (httpbin.org, workers.dev) is its operator's own site: others only get
// names under it, which an exact rule doesn't cover. An ICANN suffix (co.uk) is nobody's site, so it stays out.
function isIcannSuffix(host: string): boolean {
	const p = parse(host, { allowPrivateDomains: true });
	return p.publicSuffix === host && p.isIcann === true;
}

function validate(tag: string, input: SecretInput): { value: string; domains: string[]; allowIn: Placement[] } {
	if (!TAG_NAME.test(tag)) throw new ValidationError('err.store.tagName');
	// The value is always required, also when only the domains change. Otherwise someone who took over the
	// admin session could point an existing key at their own domain and have the proxy send it there.
	if (typeof input.value !== 'string' || input.value.trim() === '') throw new ValidationError('err.store.valueRequired');
	const value = input.value.trim();
	if (value.length < MIN_VALUE_LENGTH) throw new ValidationError('err.store.valueTooShort', { min: MIN_VALUE_LENGTH });
	if (value.length > MAX_VALUE_LENGTH) throw new ValidationError('err.store.valueTooLong', { max: MAX_VALUE_LENGTH });

	const allowIn = input.allowIn === undefined ? DEFAULT_ALLOW_IN : input.allowIn;
	if (!Array.isArray(allowIn) || allowIn.length === 0 || allowIn.some((p) => !PLACEMENTS.includes(p as Placement))) {
		throw new ValidationError('err.store.placements');
	}
	const placements = PLACEMENTS.filter((p) => allowIn.includes(p));

	if (!Array.isArray(input.domains)) throw new ValidationError('err.store.domainsRequired');
	const domains = [...new Set(input.domains.map((d) => String(d).trim().toLowerCase()).filter(Boolean))];
	if (domains.length > MAX_DOMAINS_PER_KEY) throw new ValidationError('err.store.tooManyDomains', { max: MAX_DOMAINS_PER_KEY });
	for (const d of domains) {
		if (isIPv4(d)) continue;
		const base = d.startsWith('*.') ? d.slice(2) : d;
		// No top-level domain is all digits: this is a wildcard over IP addresses or not an address at all.
		if (/^\d+$/.test(base.split('.').pop() ?? '')) {
			throw new ValidationError('err.store.ipAddress', { domain: d });
		}
		const wildcard = d.startsWith('*.');
		if (/^[a-z0-9.-]+$/.test(base) && (wildcard ? isPublicSuffix(base) : isIcannSuffix(base))) {
			throw new ValidationError('err.store.publicSuffix', { domain: d, base });
		}
		if (!DOMAIN_RULE.test(d)) throw new ValidationError('err.store.domainFormat', { domain: d });
	}
	return { value, domains, allowIn: placements };
}

/** Encrypts one key with its list and placements bound in the additional data. */
export async function encryptEntry(env: StoreEnv, userId: number, tag: string, v: { value: string; domains: string[]; allowIn: Placement[] }): Promise<StoredEntry> {
	const key = await userKey(env, userId);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(userId, tag, v.domains, v.allowIn) }, key, new TextEncoder().encode(v.value));
	return { iv: b64encode(iv), ct: b64encode(new Uint8Array(ct)), domains: v.domains, allowIn: v.allowIn, updatedAt: new Date().toISOString() };
}

/** Saves a key: sealed to the account's public key while protection is on, else under MASTER_KEY. */
export async function putSecret(env: StoreEnv, userId: number, tag: string, input: SecretInput, maxTags: number): Promise<SecretInfo> {
	const v = validate(tag, input);
	const snap = await readSnapshot(env, userId);
	if (!(tag in snap.entries) && Object.keys(snap.entries).length >= maxTags) {
		throw new ValidationError('err.store.tooManyKeys', { max: maxTags });
	}
	const protection = await parseProtection(env, userId, snap.protection);
	if (protection.state === 'broken') throw new ValidationError('err.protect.broken');
	const entry = protection.state === 'on' ? await sealEntry(env, userId, tag, v, protection.record) : await encryptEntry(env, userId, tag, v);
	snap.entries[tag] = entry;
	if (protection.state === 'on') await sealLeftovers(env, userId, snap.entries, protection.record);
	await writeSnapshot(env, userId, snap);
	return { tag, domains: entry.domains, allowIn: entry.allowIn, hint: makeHint(v.value), updatedAt: entry.updatedAt };
}

/** Seals what is still under MASTER_KEY in a protected account: only the public key is needed. */
async function sealLeftovers(env: StoreEnv, userId: number, entries: StoredMap, to: Lock): Promise<void> {
	if (Object.values(entries).some((e) => !isProtected(e))) await moveIn(env, userId, entries, protectChange(env, userId, to));
}

// ---------- moving keys between locks ----------

type Lock = { keyPairId: string; publicKey: string };

type Change = (tag: string, e: StoredEntry, ctx: MoveContext) => Promise<StoredEntry | null>;

/** Every MASTER_KEY entry sealed to `to` and marked as saved before protection. */
function protectChange(env: StoreEnv, userId: number, to: Lock): Change {
	return async (tag, e, ctx) => {
		if (isProtected(e)) return null;
		const value = await decryptEntry(await ctx.key(), userId, tag, e);
		return sealEntry(env, userId, tag, { value, domains: e.domains, allowIn: e.allowIn }, to, { pre: true, updatedAt: e.updatedAt, mk: await ctx.mk() });
	};
}

/** Every key sealed to `to`: protected ones reopened with `from` (keeping their mark and hint), MASTER_KEY ones marked. */
function rekeyChange(env: StoreEnv, userId: number, from: Unlocked, to: Lock): Change {
	return async (tag, e, ctx) => {
		const value = isProtected(e) ? await ctx.open(tag, e, from) : await decryptEntry(await ctx.key(), userId, tag, e);
		const pre = isProtected(e) ? e.pre === true : true;
		const hintBox = isProtected(e) ? e.hintBox : undefined;
		return sealEntry(env, userId, tag, { value, domains: e.domains, allowIn: e.allowIn }, to, { pre, updatedAt: e.updatedAt, mk: await ctx.mk(), hintBox });
	};
}

/** Every protected key opened with `from` and put back under MASTER_KEY. */
function unprotectChange(env: StoreEnv, userId: number, from: Unlocked): Change {
	return async (tag, e, ctx) => {
		if (!isProtected(e)) return null;
		const value = await ctx.open(tag, e, from);
		return { ...(await encryptEntry(env, userId, tag, { value, domains: e.domains, allowIn: e.allowIn })), updatedAt: e.updatedAt };
	};
}

export async function protectSecrets(env: StoreEnv, userId: number, to: Lock): Promise<{ failed: string[] }> {
	return moveAndWrite(env, userId, protectChange(env, userId, to));
}
export async function rekeySecrets(env: StoreEnv, userId: number, from: Unlocked, to: Lock): Promise<{ failed: string[] }> {
	return moveAndWrite(env, userId, rekeyChange(env, userId, from, to));
}
export async function unprotectSecrets(env: StoreEnv, userId: number, from: Unlocked): Promise<{ failed: string[] }> {
	return moveAndWrite(env, userId, unprotectChange(env, userId, from));
}

async function moveAndWrite(env: StoreEnv, userId: number, change: Change): Promise<{ failed: string[] }> {
	const snap = await readSnapshot(env, userId);
	const { failed, changed } = await moveIn(env, userId, snap.entries, change);
	if (changed) await writeSnapshot(env, userId, snap);
	return { failed };
}

/** What a protection change can do to the account's keys, in memory, before the one write. */
export interface KeyMoves {
	state: ProtectionState;
	protect(to: Lock): Promise<{ failed: string[] }>;
	rekey(from: Unlocked, to: Lock): Promise<{ failed: string[] }>;
	unprotect(from: Unlocked): Promise<{ failed: string[] }>;
}

/**
 * A change to key protection: one read of the account, `change` decides and moves keys in memory, and the keys
 * and the new record go back in one write. A throw writes nothing; `record: undefined` writes nothing either.
 */
export async function changeProtection<T>(
	env: StoreEnv,
	userId: number,
	change: (m: KeyMoves) => Promise<{ record?: ProtectionOn | ProtectionNone; result: T }>,
): Promise<T> {
	const snap = await readSnapshot(env, userId);
	const state = await parseProtection(env, userId, snap.protection);
	const run = async (c: Change) => ({ failed: (await moveIn(env, userId, snap.entries, c)).failed });
	const { record, result } = await change({
		state,
		protect: (to) => run(protectChange(env, userId, to)),
		rekey: (from, to) => run(rekeyChange(env, userId, from, to)),
		unprotect: (from) => run(unprotectChange(env, userId, from)),
	});
	if (record === undefined) return result;
	snap.protection = await sealRecord(env, userId, record);
	await writeSnapshot(env, userId, snap);
	return result;
}

interface MoveContext {
	key(): Promise<CryptoKey>;
	mk(): Promise<CryptoKey>;
	open(tag: string, e: StoredEntry, from: Unlocked): Promise<string>;
}

/** Rewrites entries in place. `change` returns the new entry, or null to leave it; a throw leaves it and names it. */
async function moveIn(env: StoreEnv, userId: number, stored: StoredMap, change: Change): Promise<{ failed: string[]; changed: boolean }> {
	let key: CryptoKey | undefined;
	let mk: CryptoKey | undefined;
	const privs = new Map<string, CryptoKey>();
	const ctx: MoveContext = {
		key: async () => (key ??= await userKey(env, userId)),
		mk: async () => (mk ??= await macKey(env.MASTER_KEY)),
		open: async (tag, e, from) => {
			if (e.kp !== from.keyPairId || !(await macOk(await ctx.mk(), entryMacValue(userId, tag, e), e.mac))) throw new Error('locked');
			let priv = privs.get(from.keyPairId);
			if (!priv) privs.set(from.keyPairId, (priv = await importPrivateKey(from.privateKey)));
			return openSealed(userId, tag, e, priv);
		},
	};
	const failed: string[] = [];
	let changed = false;
	for (const [tag, e] of Object.entries(stored)) {
		try {
			const next = await change(tag, e, ctx);
			if (next) {
				stored[tag] = next;
				changed = true;
			}
		} catch {
			failed.push(tag);
		}
	}
	return { failed: failed.sort(), changed };
}

export async function deleteSecret(env: StoreEnv, userId: number, tag: string): Promise<boolean> {
	const snap = await readSnapshot(env, userId);
	if (!(tag in snap.entries)) return false;
	delete snap.entries[tag];
	if (snap.protection !== undefined && Object.values(snap.entries).some((e) => !isProtected(e))) {
		const protection = await parseProtection(env, userId, snap.protection);
		if (protection.state === 'on') await sealLeftovers(env, userId, snap.entries, protection.record);
	}
	await writeSnapshot(env, userId, snap);
	return true;
}

export async function deleteAllSecrets(env: Pick<StoreEnv, 'SECRETS_KV'>, userId: number): Promise<void> {
	await env.SECRETS_KV.delete(kvKey(userId));
}
