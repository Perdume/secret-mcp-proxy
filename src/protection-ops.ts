/**
 * Turning key protection on and off, changing its unlock methods, and replacing its lock.
 *
 * Every function that needs the private key takes an `Unlocked` from unlockAccount(), checked against the
 * current record, so an unlock made before the lock was replaced can't change the new one.
 *
 * Each change goes through changeProtection(): the keys and the record are read once and written back in one
 * put, so a request that dies halfway changes nothing, and keys sealed to one lock never sit beside the record
 * of another.
 */

import { LocalizedError } from './i18n';
import { makeSlot, openSlot, readProtection, slotMeta, type NewSlot, type ProtectionOn, type ProtectionState, type SlotMeta, type Unlocked } from './protection';
import { changeProtection, ValidationError, type StoreEnv } from './store';
import { userUsage, type UsageEnv } from './usage';
import { generateKeyPair } from './vault';

export const UNLOCK_ATTEMPTS_PER_DAY = 30;
export const MAX_PASSKEYS = 10;

export type OpsEnv = StoreEnv & UsageEnv;

export type UnlockResult = { ok: true; unlocked: Unlocked } | { ok: false; reason: 'wrong' | 'limited' | 'off' };

/** The account is not in a state where this can be done (already on, not on, lock replaced meanwhile). */
export class ProtectionStateError extends LocalizedError {}

/** Opens one slot. Every attempt counts toward the daily limit, made or not, whatever the method. */
export async function unlockAccount(env: OpsEnv, userId: number, slotId: string, slotKey: Uint8Array): Promise<UnlockResult> {
	const state = await readProtection(env, userId);
	if (state.state !== 'on') return { ok: false, reason: 'off' };
	const hit = await userUsage(env, userId).hitDaily('unlock', UNLOCK_ATTEMPTS_PER_DAY);
	if (!hit.ok) return { ok: false, reason: 'limited' };
	const unlocked = await openSlot(state.record, userId, slotId, slotKey);
	return unlocked ? { ok: true, unlocked } : { ok: false, reason: 'wrong' };
}

/** The first-time choice "no protection". */
export async function chooseNone(env: OpsEnv, userId: number): Promise<void> {
	await changeProtection(env, userId, async ({ state }) => {
		if (state.state !== 'unset') throw new ProtectionStateError('err.protect.state');
		return { record: { v: 1, mode: 'none' }, result: undefined };
	});
}

function checkSlots(slots: NewSlot[]): void {
	const count = (k: NewSlot['kind']) => slots.filter((s) => s.kind === k).length;
	if (count('file') !== 1 || count('password') > 1 || count('passkey') > MAX_PASSKEYS || new Set(slots.map((s) => s.id)).size !== slots.length) {
		throw new ValidationError('err.protect.slots', { max: MAX_PASSKEYS });
	}
}

export async function enableProtection(env: OpsEnv, userId: number, slots: NewSlot[]): Promise<{ keyPairId: string; slots: SlotMeta[] }> {
	checkSlots(slots);
	const pair = await generateKeyPair();
	const made = await Promise.all(slots.map((s) => makeSlot(userId, pair, s)));
	return changeProtection(env, userId, async ({ state, protect }) => {
		if (state.state !== 'unset' && state.state !== 'none') throw new ProtectionStateError('err.protect.state');
		const record: ProtectionOn = { v: 1, mode: 'on', keyPairId: pair.keyPairId, publicKey: pair.publicKey, since: new Date().toISOString(), slots: made };
		await protect(pair);
		return { record, result: { keyPairId: record.keyPairId, slots: slotMeta(record) } };
	});
}

/** The record now, if it is on and, given an unlock, still the lock that unlock opened. */
function current(state: ProtectionState, unlocked?: Unlocked): ProtectionOn {
	if (state.state !== 'on' || (unlocked && unlocked.keyPairId !== state.record.keyPairId)) throw new ProtectionStateError('err.protect.state');
	return state.record;
}

/** Adds a method. A key file or a password replaces the one there is. */
export async function addSlot(env: OpsEnv, userId: number, unlocked: Unlocked, slot: NewSlot): Promise<SlotMeta> {
	const made = await makeSlot(userId, unlocked, slot);
	return changeProtection(env, userId, async ({ state }) => {
		const record = current(state, unlocked);
		if (record.slots.some((s) => s.id === slot.id)) throw new ValidationError('err.protect.slots', { max: MAX_PASSKEYS });
		const kept = record.slots.filter((s) => slot.kind === 'passkey' || s.kind !== slot.kind);
		const slots = [...kept, made];
		if (slots.filter((s) => s.kind === 'passkey').length > MAX_PASSKEYS) throw new ValidationError('err.protect.slots', { max: MAX_PASSKEYS });
		return { record: { ...record, slots }, result: slotMeta({ ...record, slots: [made] })[0] };
	});
}

/** Removes a passkey or the password. The key file stays: issuing a new one replaces it. */
export async function removeSlot(env: OpsEnv, userId: number, slotId: string): Promise<boolean> {
	return changeProtection(env, userId, async ({ state }) => {
		const record = current(state);
		const slot = record.slots.find((s) => s.id === slotId);
		if (!slot) return { result: false };
		if (slot.kind === 'file') throw new ValidationError('err.protect.fileRequired');
		return { record: { ...record, slots: record.slots.filter((s) => s.id !== slotId) }, result: true };
	});
}

/** Replace the lock: a new key pair, every key moved to it, and only the new key file as a method. */
export async function rotateProtection(env: OpsEnv, userId: number, unlocked: Unlocked, file: NewSlot): Promise<{ keyPairId: string; slots: SlotMeta[] }> {
	if (file.kind !== 'file') throw new ValidationError('err.protect.slots', { max: MAX_PASSKEYS });
	const pair = await generateKeyPair();
	const made = await makeSlot(userId, pair, file);
	return changeProtection(env, userId, async ({ state, rekey }) => {
		current(state, unlocked);
		await rekey(unlocked, pair);
		const record: ProtectionOn = { v: 1, mode: 'on', keyPairId: pair.keyPairId, publicKey: pair.publicKey, since: new Date().toISOString(), slots: [made] };
		return { record, result: { keyPairId: record.keyPairId, slots: slotMeta(record) } };
	});
}

/** Turn protection off: every key back under MASTER_KEY and the slots gone, in one write. */
export async function disableProtection(env: OpsEnv, userId: number, unlocked: Unlocked): Promise<void> {
	await changeProtection(env, userId, async ({ state, unprotect }) => {
		current(state, unlocked);
		await unprotect(unlocked);
		return { record: { v: 1, mode: 'none' }, result: undefined };
	});
}
