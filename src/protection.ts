/**
 * An account's key protection record.
 *
 * Stored as `{ record, mac }` in the account's key list (`secrets:v2:<githubId>`, field PROTECTION_FIELD, see
 * store.ts), so keys and record are always written together. The MAC (under a MASTER_KEY-derived key, see
 * vault.ts) binds the record to its account, so whoever can write to KV but lacks MASTER_KEY can't swap the
 * public key or move a record between accounts: it reads as broken.
 *
 * A record that is on holds the account's public key and the private key wrapped once per unlock method
 * (a slot). Slot keys come from the browser and are never stored. Nothing here returns a wrapped key to a
 * caller that serves it: slotMeta() is what goes out.
 */

import { changeProtection, readProtectionState, ValidationError, type StoreEnv } from './store';
import { fromB64u, mac, macKey, macOk, unwrapPrivateKey, wrapPrivateKey, type Sealed } from './vault';

export type SlotKind = 'file' | 'password' | 'passkey';

export interface SlotMeta {
	id: string;
	kind: SlotKind;
	createdAt: string;
	label?: string;
	salt?: string;
	iterations?: number;
	credentialId?: string;
}

export interface Slot extends SlotMeta {
	wrapped: Sealed;
}

export interface ProtectionOn {
	v: 1;
	mode: 'on';
	keyPairId: string;
	publicKey: string;
	since: string;
	slots: Slot[];
}

export interface ProtectionNone {
	v: 1;
	mode: 'none';
}

export type ProtectionState = { state: 'unset' } | { state: 'none' } | { state: 'on'; record: ProtectionOn } | { state: 'broken' };

export interface Unlocked {
	keyPairId: string;
	privateKey: Uint8Array;
}

export interface NewSlot {
	id: string;
	kind: SlotKind;
	key: Uint8Array;
	salt?: string;
	iterations?: number;
	credentialId?: string;
	label?: string;
}

export const PASSWORD_ITERATIONS = 600_000;
export const MAX_LABEL_LENGTH = 64;
const SLOT_ID = /^[A-Za-z0-9_-]{16,32}$/;
const MAX_CREDENTIAL_ID_LENGTH = 1024;

/** Where 2.6.0 kept the record. Read only for an account with protected keys and no record in its key list. */
export const LEGACY_PROTECTION_KEY = (userId: number) => `protection:v1:${userId}`;

/** The state a stored `{ record, mac }` gives: unset when there is none, broken when it fails its MAC. */
export async function parseProtection(env: StoreEnv, userId: number, stored: unknown): Promise<ProtectionState> {
	if (stored === undefined || stored === null) return { state: 'unset' };
	if (typeof stored !== 'object') return { state: 'broken' };
	const parsed = stored as { record?: ProtectionOn | ProtectionNone; mac?: unknown };
	const record = parsed.record;
	if (!record || record.v !== 1 || !(await macOk(await macKey(env.MASTER_KEY), { userId, record }, parsed.mac))) return { state: 'broken' };
	if (record.mode === 'none') return { state: 'none' };
	if (record.mode === 'on' && Array.isArray(record.slots)) return { state: 'on', record };
	return { state: 'broken' };
}

export async function sealRecord(env: StoreEnv, userId: number, record: ProtectionOn | ProtectionNone): Promise<{ record: ProtectionOn | ProtectionNone; mac: string }> {
	return { record, mac: await mac(await macKey(env.MASTER_KEY), { userId, record }) };
}

export function readProtection(env: StoreEnv, userId: number): Promise<ProtectionState> {
	return readProtectionState(env, userId);
}

/** Replaces the record, keys untouched. Protection changes that move keys go through changeProtection(). */
export async function writeProtection(env: StoreEnv, userId: number, record: ProtectionOn | ProtectionNone): Promise<void> {
	await changeProtection(env, userId, async () => ({ record, result: undefined }));
}

/** Removes a record left where 2.6.0 kept it. The record in the key list goes with the keys. */
export async function deleteProtection(env: Pick<StoreEnv, 'SECRETS_KV'>, userId: number): Promise<void> {
	await env.SECRETS_KV.delete(LEGACY_PROTECTION_KEY(userId));
}

export async function openSlot(record: ProtectionOn, userId: number, slotId: string, slotKey: Uint8Array): Promise<Unlocked | null> {
	const slot = record.slots.find((s) => s.id === slotId);
	if (!slot) return null;
	const privateKey = await unwrapPrivateKey(slotKey, slot.wrapped, { userId, keyPairId: record.keyPairId, slotId });
	return privateKey ? { keyPairId: record.keyPairId, privateKey } : null;
}

/** What may be shown or served: everything but the wrapped key. */
export function slotMeta(record: ProtectionOn): SlotMeta[] {
	return record.slots.map(({ wrapped: _, ...meta }) => meta);
}

function bytesOf(v: unknown, length: number): Uint8Array | null {
	if (typeof v !== 'string') return null;
	try {
		const b = fromB64u(v);
		return b.length === length ? b : null;
	} catch {
		return null;
	}
}

/** A slot the browser sent. Throws ValidationError('err.protect.slot' | 'err.protect.label'). */
export function parseNewSlot(input: unknown): NewSlot {
	const bad = () => new ValidationError('err.protect.slot');
	if (!input || typeof input !== 'object') throw bad();
	const o = input as Record<string, unknown>;
	if (typeof o.id !== 'string' || !SLOT_ID.test(o.id)) throw bad();
	const key = bytesOf(o.key, 32);
	if (!key) throw bad();
	const slot: NewSlot = { id: o.id, kind: 'file', key };
	switch (o.kind) {
		case 'file':
			if (o.salt !== undefined || o.iterations !== undefined || o.credentialId !== undefined || o.label !== undefined) throw bad();
			return slot;
		case 'password':
			if (!bytesOf(o.salt, 16) || o.iterations !== PASSWORD_ITERATIONS || o.credentialId !== undefined || o.label !== undefined) throw bad();
			return { ...slot, kind: 'password', salt: o.salt as string, iterations: PASSWORD_ITERATIONS };
		case 'passkey': {
			if (!bytesOf(o.salt, 16) || o.iterations !== undefined) throw bad();
			const cid = o.credentialId;
			if (typeof cid !== 'string' || cid.length === 0 || cid.length > MAX_CREDENTIAL_ID_LENGTH || !/^[A-Za-z0-9_-]+$/.test(cid)) throw bad();
			let label: string | undefined;
			if (o.label !== undefined) {
				if (typeof o.label !== 'string') throw bad();
				label = o.label.trim();
				if (label.length > MAX_LABEL_LENGTH) throw new ValidationError('err.protect.label', { max: MAX_LABEL_LENGTH });
				if (label === '') label = undefined;
			}
			return { ...slot, kind: 'passkey', salt: o.salt as string, credentialId: cid, ...(label ? { label } : {}) };
		}
		default:
			throw bad();
	}
}

export async function makeSlot(userId: number, pair: { keyPairId: string; privateKey: Uint8Array }, s: NewSlot): Promise<Slot> {
	const wrapped = await wrapPrivateKey(s.key, pair.privateKey, { userId, keyPairId: pair.keyPairId, slotId: s.id });
	const slot: Slot = { id: s.id, kind: s.kind, createdAt: new Date().toISOString(), wrapped };
	if (s.label !== undefined) slot.label = s.label;
	if (s.salt !== undefined) slot.salt = s.salt;
	if (s.iterations !== undefined) slot.iterations = s.iterations;
	if (s.credentialId !== undefined) slot.credentialId = s.credentialId;
	return slot;
}
