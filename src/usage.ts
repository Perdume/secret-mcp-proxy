/**
 * Usage counters as a SQLite-backed Durable Object.
 *
 *   user:<githubId>  per-user call counts (per minute, per UTC day, 30 days kept), the suspension and
 *                    closed-account flags, daily budgets for MCP requests and writes, and the hosts each
 *                    key is approved for or waiting on
 *   global           service-wide daily call count, the client-registration budget and the list of
 *                    signed-up users (seats)
 *
 * The daily budgets exist because the free plan's KV quotas are per day (100k reads, 1k writes): a
 * per-minute limit alone lets one account use them up for everyone.
 *
 * A Durable Object is strongly consistent, so a suspension or a limit applies to the very next call,
 * unlike KV, which can lag by up to a minute between locations.
 */

import { DurableObject } from 'cloudflare:workers';
import { MAX_DOMAINS_PER_KEY, utcDay } from './config';

export type AdmitResult = { ok: true } | { ok: false; reason: 'deleted' | 'suspended' | 'day'; retryAfterSec: number };

export type HitResult = { ok: true; today: number } | { ok: false; reason: 'minute' | 'day' | 'suspended'; retryAfterSec: number };

export interface UsageStats {
	today: number;
	last30: { day: string; calls: number }[];
	suspended: boolean;
}

export type HostPair = { tag: string; host: string; at: number };

export const MAX_PENDING_PER_TAG = 10;
export const MAX_PENDING_PER_USER = 50;
export const MAX_APPROVED_PER_USER = 100;

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 30;

const secondsToNextUtcDay = (now: number) => Math.ceil((DAY_MS - (now % DAY_MS)) / 1000);
const oldestKeptDay = (now: number) => utcDay(now - (KEEP_DAYS - 1) * DAY_MS);

export class Usage extends DurableObject<Cloudflare.Env> {
	private sql: SqlStorage;

	constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, calls INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS minute (ts INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS seats (user INTEGER PRIMARY KEY);
			CREATE TABLE IF NOT EXISTS budgets (bucket TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (bucket, day));
			CREATE TABLE IF NOT EXISTS pending (tag TEXT NOT NULL, host TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (tag, host));
			CREATE TABLE IF NOT EXISTS approved (tag TEXT NOT NULL, host TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (tag, host));
		`);
	}

	private callsOn(day: string): number {
		const row = this.sql.exec<{ calls: number }>('SELECT calls FROM days WHERE day = ?', day).toArray()[0];
		return row?.calls ?? 0;
	}

	private addCall(day: string): number {
		this.sql.exec('INSERT INTO days (day, calls) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET calls = calls + 1', day);
		this.sql.exec('DELETE FROM days WHERE day < ?', oldestKeptDay(Date.parse(day)));
		return this.callsOn(day);
	}

	private isSuspended(): boolean {
		return this.sql.exec('SELECT 1 FROM meta WHERE k = ? AND v = ?', 'suspended', '1').toArray().length > 0;
	}

	/** Count one call for this user, or say why not. Refused calls are not counted. */
	async hit(perMinute: number, daily: number, now = Date.now()): Promise<HitResult> {
		if (this.isSuspended()) return { ok: false, reason: 'suspended', retryAfterSec: 0 };
		const day = utcDay(now);
		if (this.callsOn(day) >= daily) return { ok: false, reason: 'day', retryAfterSec: secondsToNextUtcDay(now) };
		this.sql.exec('DELETE FROM minute WHERE ts <= ?', now - 60_000);
		const recent = this.sql.exec<{ ts: number }>('SELECT ts FROM minute ORDER BY ts').toArray();
		if (recent.length >= perMinute) {
			return { ok: false, reason: 'minute', retryAfterSec: Math.max(1, Math.ceil((recent[0].ts + 60_000 - now) / 1000)) };
		}
		this.sql.exec('INSERT INTO minute (ts) VALUES (?)', now);
		return { ok: true, today: this.addCall(day) };
	}

	/** Count one use of a named daily budget, or refuse when it is spent. Refused uses are not counted. */
	async hitDaily(bucket: string, limit: number, now = Date.now()): Promise<{ ok: true } | { ok: false; retryAfterSec: number }> {
		const day = utcDay(now);
		this.sql.exec('DELETE FROM budgets WHERE bucket = ? AND day <> ?', bucket, day);
		const used = this.sql.exec<{ n: number }>('SELECT n FROM budgets WHERE bucket = ? AND day = ?', bucket, day).toArray()[0]?.n ?? 0;
		if (used >= limit) return { ok: false, retryAfterSec: secondsToNextUtcDay(now) };
		this.sql.exec('INSERT INTO budgets (bucket, day, n) VALUES (?, ?, 1) ON CONFLICT(bucket, day) DO UPDATE SET n = n + 1', bucket, day);
		return { ok: true };
	}

	/** Every MCP request: refused for a closed or suspended account, and past the daily request budget. */
	async admit(dailyRequests: number, now = Date.now()): Promise<AdmitResult> {
		if (this.flag('closed')) return { ok: false, reason: 'deleted', retryAfterSec: 0 };
		if (this.isSuspended()) return { ok: false, reason: 'suspended', retryAfterSec: 0 };
		const hit = await this.hitDaily('requests', dailyRequests, now);
		return hit.ok ? hit : { ok: false, reason: 'day', retryAfterSec: hit.retryAfterSec };
	}

	/** On account deletion: forget the history and refuse the account's leftover tokens. Keeps when, for signIn. */
	async close(now = Date.now()): Promise<void> {
		await this.forgetHistory(now);
		this.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('closed', ?)", String(now));
	}

	/** When the account was deleted (ms), or null if it is open. Accounts closed before this was kept read as 1. */
	async closedAt(): Promise<number | null> {
		const row = this.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'closed'").toArray()[0];
		if (!row) return null;
		const at = Number(row.v);
		return Number.isFinite(at) ? at : 1;
	}

	/** On sign-up: a deleted account that signs up again is open again. */
	async reopen(): Promise<void> {
		this.sql.exec("DELETE FROM meta WHERE k = 'closed'");
	}

	/** Whether the account was deleted (and hasn't signed up again). */
	async isClosed(): Promise<boolean> {
		return this.flag('closed');
	}

	private flag(k: string): boolean {
		return this.sql.exec('SELECT 1 FROM meta WHERE k = ?', k).toArray().length > 0;
	}

	/** Take back the last counted call, when a later check (the service-wide cap) refused it. */
	async refund(now = Date.now()): Promise<void> {
		this.sql.exec('DELETE FROM minute WHERE rowid = (SELECT MAX(rowid) FROM minute)');
		this.sql.exec('UPDATE days SET calls = calls - 1 WHERE day = ? AND calls > 0', utcDay(now));
	}

	/** Service-wide daily cap (instance "global"). */
	async hitGlobal(limit: number, now = Date.now()): Promise<{ ok: boolean }> {
		const day = utcDay(now);
		if (this.callsOn(day) >= limit) return { ok: false };
		this.addCall(day);
		return { ok: true };
	}

	async setSuspended(suspended: boolean): Promise<void> {
		if (suspended) this.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('suspended', '1')");
		else this.sql.exec("DELETE FROM meta WHERE k = 'suspended'");
	}

	async stats(now = Date.now()): Promise<UsageStats> {
		const last30 = this.sql
			.exec<{ day: string; calls: number }>('SELECT day, calls FROM days WHERE day >= ? AND day <= ? ORDER BY day', oldestKeptDay(now), utcDay(now))
			.toArray()
			.map((r) => ({ day: r.day, calls: r.calls }));
		return { today: this.callsOn(utcDay(now)), last30, suspended: this.isSuspended() };
	}

	/** On account deletion: drop the history but keep today's count and the suspension flag. */
	async forgetHistory(now = Date.now()): Promise<void> {
		this.sql.exec('DELETE FROM days WHERE day <> ?', utcDay(now));
		this.sql.exec('DELETE FROM pending');
		this.sql.exec('DELETE FROM approved');
	}

	// ---------- hosts a key may go to (user instances) ----------
	// A key goes only to hosts its own rules name or its owner approved here. A call to any other host sends
	// nothing and queues the host as pending. These live here, not in KV: a blocked call then costs no KV write,
	// and an approval is seen by the very next call (KV can lag for up to a minute).

	private count(sql: string, ...args: string[]): number {
		return this.sql.exec<{ n: number }>(sql, ...args).toArray()[0].n;
	}

	private has(table: 'pending' | 'approved', tag: string, host: string): boolean {
		return this.sql.exec(`SELECT 1 FROM ${table} WHERE tag = ? AND host = ?`, tag, host).toArray().length > 0;
	}

	/** Queue a host for a key. Repeats write nothing; past the caps nothing is stored. */
	async addPending(tag: string, host: string, now = Date.now()): Promise<'added' | 'exists' | 'full'> {
		if (this.has('pending', tag, host) || this.has('approved', tag, host)) return 'exists';
		if (this.count('SELECT COUNT(*) AS n FROM pending WHERE tag = ?', tag) >= MAX_PENDING_PER_TAG) return 'full';
		if (this.count('SELECT COUNT(*) AS n FROM pending') >= MAX_PENDING_PER_USER) return 'full';
		this.sql.exec('INSERT OR IGNORE INTO pending (tag, host, at) VALUES (?, ?, ?)', tag, host, now);
		return 'added';
	}

	async hostPairs(): Promise<{ pending: HostPair[]; approved: HostPair[] }> {
		const read = (table: string) => this.sql.exec<HostPair>(`SELECT tag, host, at FROM ${table} ORDER BY tag, host`).toArray().map((r) => ({ tag: r.tag, host: r.host, at: r.at }));
		return { pending: read('pending'), approved: read('approved') };
	}

	/** Move a pending host to approved. `rulesForTag` is the number of rules the key itself stores. */
	async approve(tag: string, host: string, rulesForTag: number, now = Date.now()): Promise<'approved' | 'not-pending' | 'full'> {
		if (!this.has('pending', tag, host)) return 'not-pending';
		if (rulesForTag + this.count('SELECT COUNT(*) AS n FROM approved WHERE tag = ?', tag) >= MAX_DOMAINS_PER_KEY) return 'full';
		if (this.count('SELECT COUNT(*) AS n FROM approved') >= MAX_APPROVED_PER_USER) return 'full';
		this.sql.exec('DELETE FROM pending WHERE tag = ? AND host = ?', tag, host);
		this.sql.exec('INSERT OR IGNORE INTO approved (tag, host, at) VALUES (?, ?, ?)', tag, host, now);
		return 'approved';
	}

	async rejectPending(tag: string, host: string): Promise<boolean> {
		return this.sql.exec('DELETE FROM pending WHERE tag = ? AND host = ?', tag, host).rowsWritten > 0;
	}

	async removeApproved(tag: string, host: string): Promise<boolean> {
		return this.sql.exec('DELETE FROM approved WHERE tag = ? AND host = ?', tag, host).rowsWritten > 0;
	}

	/** When an account is deleted, before its keys go: no approval may outlive the key it was for. */
	async forgetAllHosts(): Promise<void> {
		this.sql.exec('DELETE FROM pending');
		this.sql.exec('DELETE FROM approved');
	}

	/** When a key is deleted, before it goes: its approvals must not carry over to a new key with the same tag. */
	async forgetTag(tag: string): Promise<void> {
		this.sql.exec('DELETE FROM pending WHERE tag = ?', tag);
		this.sql.exec('DELETE FROM approved WHERE tag = ?', tag);
	}

	/** Take a seat for a user (instance "global"). Idempotent; false when the service is full. */
	async claimSeat(userId: number, max: number): Promise<boolean> {
		if (this.sql.exec('SELECT 1 FROM seats WHERE user = ?', userId).toArray().length) return true;
		if (await this.seatCount() >= max) return false;
		this.sql.exec('INSERT INTO seats (user) VALUES (?)', userId);
		return true;
	}

	async releaseSeat(userId: number): Promise<void> {
		this.sql.exec('DELETE FROM seats WHERE user = ?', userId);
	}

	async seatCount(): Promise<number> {
		return this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM seats').one().n;
	}
}

export interface UsageEnv {
	USAGE: DurableObjectNamespace<Usage>;
}

export const userUsage = (env: UsageEnv, githubId: number) => env.USAGE.get(env.USAGE.idFromName(`user:${githubId}`));
export const globalUsage = (env: UsageEnv) => env.USAGE.get(env.USAGE.idFromName('global'));
