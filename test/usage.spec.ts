import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { isOperator, limits, utcDay } from '../src/config';

const stub = () => env.USAGE.get(env.USAGE.idFromName(`test:${crypto.randomUUID()}`));
const at = (iso: string) => Date.parse(iso);

describe('limits config', () => {
	it('has defaults, accepts numeric overrides, ignores garbage', () => {
		expect(limits({})).toEqual({ minAccountAgeDays: 30, perMinute: 30, daily: 500, globalDaily: 5000, maxUsers: 200, maxTagsPerUser: 20, dailyRequests: 2000, dailyWrites: 100, dailyRegistrations: 300, dailyConnects: 200 });
		expect(limits({ DAILY_CALL_LIMIT: '7' }).daily).toBe(7);
		expect(limits({ DAILY_CALL_LIMIT: 'lots', PER_MINUTE_LIMIT: '-3' })).toMatchObject({ daily: 500, perMinute: 30 });
		expect(limits({ MIN_GITHUB_ACCOUNT_AGE_DAYS: '0' }).minAccountAgeDays).toBe(0);
	});

	it('recognises operators by numeric ID', () => {
		expect(isOperator({ OPERATOR_GITHUB_IDS: '12345670, 5' }, 5)).toBe(true);
		expect(isOperator({ OPERATOR_GITHUB_IDS: '12345670' }, 1234567)).toBe(false);
		expect(isOperator({}, 1)).toBe(false);
	});

	it('formats UTC days', () => {
		expect(utcDay(at('2026-12-15T23:59:59Z'))).toBe('2026-12-15');
	});
});

describe('Usage durable object', () => {
	it('counts per minute and per day', async () => {
		const u = stub();
		const t = at('2026-12-15T10:00:00Z');
		expect(await u.hit(2, 3, t)).toEqual({ ok: true, today: 1 });
		expect(await u.hit(2, 3, t + 1000)).toEqual({ ok: true, today: 2 });
		expect(await u.hit(2, 3, t + 2000)).toMatchObject({ ok: false, reason: 'minute' });
		expect(await u.hit(2, 3, t + 61_000)).toEqual({ ok: true, today: 3 });
		const day = await u.hit(2, 3, t + 122_000);
		expect(day).toMatchObject({ ok: false, reason: 'day' });
		expect((day as any).retryAfterSec).toBe(14 * 3600 - 122);
	});

	it('resets the daily count on a new UTC day', async () => {
		const u = stub();
		const t = at('2026-12-15T23:59:30Z');
		for (let i = 0; i < 3; i++) expect((await u.hit(10, 3, t + i)).ok).toBe(true);
		expect(await u.hit(10, 3, t + 10)).toMatchObject({ ok: false, reason: 'day' });
		expect(await u.hit(10, 3, at('2026-12-16T00:00:30Z'))).toEqual({ ok: true, today: 1 });
	});

	it('refuses a suspended user and keeps suspension through forgetHistory', async () => {
		const u = stub();
		await u.setSuspended(true);
		expect(await u.hit(10, 10)).toMatchObject({ ok: false, reason: 'suspended' });
		await u.forgetHistory();
		expect((await u.stats()).suspended).toBe(true);
		await u.setSuspended(false);
		expect((await u.hit(10, 10)).ok).toBe(true);
	});

	it('counts named daily budgets separately and resets them at UTC midnight', async () => {
		const u = stub();
		const t = at('2026-12-15T23:00:00Z');
		expect((await u.hitDaily('writes', 2, t)).ok).toBe(true);
		expect((await u.hitDaily('writes', 2, t)).ok).toBe(true);
		expect(await u.hitDaily('writes', 2, t)).toEqual({ ok: false, retryAfterSec: 3600 });
		expect((await u.hitDaily('register', 2, t)).ok).toBe(true);
		expect((await u.hitDaily('writes', 2, at('2026-12-16T00:00:01Z'))).ok).toBe(true);
	});

	it('keeps when an account was closed, until it opens again', async () => {
		const u = stub();
		const t = at('2026-12-15T12:00:00Z');
		expect(await u.closedAt()).toBeNull();
		await u.close(t);
		expect(await u.closedAt()).toBe(t);
		await u.reopen();
		expect(await u.closedAt()).toBeNull();
	});

	it('admits MCP requests up to a daily count, and none for a closed or suspended account', async () => {
		const u = stub();
		const t = at('2026-12-15T12:00:00Z');
		expect(await u.admit(2, t)).toEqual({ ok: true });
		expect(await u.admit(2, t)).toEqual({ ok: true });
		expect(await u.admit(2, t)).toMatchObject({ ok: false, reason: 'day' });
		const v = stub();
		await v.close();
		expect(await v.admit(10)).toMatchObject({ ok: false, reason: 'deleted' });
		await v.reopen();
		expect(await v.admit(10)).toEqual({ ok: true });
		await v.setSuspended(true);
		expect(await v.admit(10)).toMatchObject({ ok: false, reason: 'suspended' });
	});

	it('stats lists the last 30 days and forgetHistory keeps only today', async () => {
		const u = stub();
		await u.hit(10, 10, at('2026-11-01T12:00:00Z')); // older than 30 days on 12-15
		await u.hit(10, 10, at('2026-12-14T12:00:00Z'));
		await u.hit(10, 10, at('2026-12-15T12:00:00Z'));
		await u.hit(10, 10, at('2026-12-15T12:05:00Z'));
		const now = at('2026-12-15T13:00:00Z');
		expect(await u.stats(now)).toEqual({
			today: 2,
			last30: [
				{ day: '2026-12-14', calls: 1 },
				{ day: '2026-12-15', calls: 2 },
			],
			suspended: false,
		});
		await u.forgetHistory(now);
		expect((await u.stats(now)).last30).toEqual([{ day: '2026-12-15', calls: 2 }]);
	});

	it('seats are capped and idempotent', async () => {
		const g = stub();
		expect(await g.claimSeat(1, 2)).toBe(true);
		expect(await g.claimSeat(2, 2)).toBe(true);
		expect(await g.claimSeat(3, 2)).toBe(false);
		expect(await g.claimSeat(1, 2)).toBe(true);
		await g.releaseSeat(2);
		expect(await g.claimSeat(3, 2)).toBe(true);
		expect(await g.seatCount()).toBe(2);
	});

	it('enforces a service-wide daily limit', async () => {
		const g = stub();
		const t = at('2026-12-15T10:00:00Z');
		expect(await g.hitGlobal(2, t)).toEqual({ ok: true });
		expect(await g.hitGlobal(2, t)).toEqual({ ok: true });
		expect(await g.hitGlobal(2, t)).toEqual({ ok: false });
		expect(await g.hitGlobal(2, at('2026-12-16T00:00:01Z'))).toEqual({ ok: true });
	});
});

describe('approval pairs', () => {
	const pairs = async (s: ReturnType<typeof stub>) => {
		const p = await s.hostPairs();
		return { pending: p.pending.map((r) => `${r.tag}@${r.host}`), approved: p.approved.map((r) => `${r.tag}@${r.host}`) };
	};

	it('queues a pair once', async () => {
		const s = stub();
		expect(await s.addPending('K', 'a.test')).toBe('added');
		expect(await s.addPending('K', 'a.test')).toBe('exists');
		expect(await pairs(s)).toEqual({ pending: ['K@a.test'], approved: [] });
	});

	it('caps pending per tag and per user', async () => {
		const s = stub();
		for (let i = 0; i < 10; i++) expect(await s.addPending('K', `h${i}.test`)).toBe('added');
		expect(await s.addPending('K', 'h10.test')).toBe('full');
		for (const t of ['A', 'B', 'C', 'D']) for (let i = 0; i < 10; i++) expect(await s.addPending(t, `h${i}.test`)).toBe('added');
		expect(await s.addPending('E', 'h0.test')).toBe('full');
		expect((await pairs(s)).pending).toHaveLength(50);
	});

	it('approves only pending pairs', async () => {
		const s = stub();
		expect(await s.approve('K', 'b.test', 0)).toBe('not-pending');
		await s.addPending('K', 'b.test');
		expect(await s.approve('K', 'b.test', 0)).toBe('approved');
		expect(await pairs(s)).toEqual({ pending: [], approved: ['K@b.test'] });
		expect(await s.addPending('K', 'b.test')).toBe('exists');
		expect((await pairs(s)).pending).toEqual([]);
	});

	it('caps rules plus approvals per key', async () => {
		const s = stub();
		await s.addPending('K', 'a.test');
		await s.addPending('K', 'b.test');
		expect(await s.approve('K', 'a.test', 9)).toBe('approved');
		expect(await s.approve('K', 'b.test', 9)).toBe('full');
		expect(await pairs(s)).toEqual({ pending: ['K@b.test'], approved: ['K@a.test'] });
	});

	it('rejects and removes', async () => {
		const s = stub();
		await s.addPending('K', 'a.test');
		await s.addPending('K', 'b.test');
		await s.approve('K', 'b.test', 0);
		expect(await s.rejectPending('K', 'a.test')).toBe(true);
		expect(await s.removeApproved('K', 'b.test')).toBe(true);
		expect(await pairs(s)).toEqual({ pending: [], approved: [] });
		expect(await s.rejectPending('K', 'a.test')).toBe(false);
		expect(await s.removeApproved('K', 'b.test')).toBe(false);
	});

	it('forgetTag clears one tag; close clears all', async () => {
		const s = stub();
		for (const t of ['K', 'L']) {
			await s.addPending(t, 'p.test');
			await s.addPending(t, 'a.test');
			await s.approve(t, 'a.test', 0);
		}
		await s.forgetTag('K');
		expect(await pairs(s)).toEqual({ pending: ['L@p.test'], approved: ['L@a.test'] });
		await s.close();
		expect(await pairs(s)).toEqual({ pending: [], approved: [] });
	});
});
