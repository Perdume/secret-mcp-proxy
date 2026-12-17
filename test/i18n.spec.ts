import { startUnlock } from '../src/connect-unlock';
import { describe, expect, it } from 'vitest';
import { call, env, fake, Jar, newUser, OPERATOR_ID, ORIGIN, useFakeNetwork } from './helpers';
import { en } from '../src/i18n/en';
import { ja } from '../src/i18n/ja';
import { ko } from '../src/i18n/ko';
import { zh } from '../src/i18n/zh';
import { HTML_LANG, LOCALES, LOCALE_NAMES, markup, PLACEHOLDER, resolveLocale, scriptMessages, t, th, type MessageKey } from '../src/i18n';

useFakeNetwork();

const dicts: Record<string, Record<string, string>> = { ko, en, ja, zh };
const keys = Object.keys(ko) as MessageKey[];
const names = (s: string) => [...s.matchAll(PLACEHOLDER)].map((m) => m[1]).sort();
const tags = (s: string) => [...s.matchAll(/<\/?([a-z]+)/g)].map((m) => m[1]).sort();

describe('dictionaries', () => {
	it('every locale has exactly the Korean keys', () => {
		for (const l of ['en', 'ja', 'zh']) expect(Object.keys(dicts[l]).sort(), l).toEqual([...keys].sort());
	});

	it('placeholders match across locales', () => {
		for (const k of keys) for (const l of ['en', 'ja', 'zh']) expect(names(dicts[l][k]), `${l} ${k}`).toEqual(names(ko[k]));
	});

	it('markup matches across locales', () => {
		for (const k of keys) for (const l of ['en', 'ja', 'zh']) expect(tags(dicts[l][k]), `${l} ${k}`).toEqual(tags(ko[k]));
	});
});

describe('t and th', () => {
	it('fills params and leaves tag examples alone', () => {
		expect(t('en', 'err.signup.tooNew', { days: 3 })).toContain('3 days');
		expect(t('en', 'err.signup.tooNew', { days: 3 })).not.toContain('{days}');
		expect(t('en', 'manager.tagHint', { OPENAI_KEY: 'x' })).toContain('{{OPENAI_KEY}}');
	});

	it('markup inserts our own HTML params as they are', () => {
		expect(markup('en', 'operator.seats', { seats: '<b id="s">-</b>', max: '<i>9</i>' })).toContain('<b id="s">-</b> of <i>9</i>');
	});

	it('th escapes params', () => {
		const out = th('ja', 'consent.heading', { name: '<img src=x>' });
		expect(out).toContain('&#60;img');
		expect(out).not.toContain('<img');
	});
});

describe('resolveLocale', () => {
	const req = (headers: Record<string, string>, country?: string) =>
		new Request('https://proxy.test/', { headers, ...(country ? { cf: { country } } : {}) } as RequestInit);

	it('prefers a valid cookie, then the visitor\'s country, then English', () => {
		expect(resolveLocale(req({ Cookie: 'lang=ja' }, 'KR'))).toBe('ja');
		expect(resolveLocale(req({ Cookie: 'a=b; lang=xx' }, 'JP'))).toBe('ja');
		expect(resolveLocale(req({}, 'KR'))).toBe('ko');
		expect(resolveLocale(req({}, 'JP'))).toBe('ja');
		expect(resolveLocale(req({}, 'CN'))).toBe('zh');
		expect(resolveLocale(req({}, 'SG'))).toBe('zh');
		expect(resolveLocale(req({}, 'US'))).toBe('en');
		expect(resolveLocale(req({}))).toBe('en');
	});

	it('keeps Traditional Chinese regions on English, since only Simplified Chinese exists', () => {
		for (const c of ['TW', 'HK', 'MO']) expect(resolveLocale(req({}, c)), c).toBe('en');
	});

	it('ignores the browser language', () => {
		expect(resolveLocale(req({ 'Accept-Language': 'ko-KR,ko;q=0.9' }))).toBe('en');
		expect(resolveLocale(req({ 'Accept-Language': 'ja' }, 'KR'))).toBe('ko');
	});

	it('survives odd country values', () => {
		for (const c of ['', 'T1', 'XX', 'kr', 'KOR']) expect(LOCALES, c).toContain(resolveLocale(req({}, c)));
	});
});

describe('scriptMessages', () => {
	it('is safe to inline in a script', () => {
		for (const l of LOCALES) {
			const out = scriptMessages(l, 'js.');
			expect(out).not.toContain('<');
			expect(() => JSON.parse(out)).not.toThrow();
		}
	});
});

/** No unfilled {placeholder}, and outside Korean no Hangul except the switcher's own label. */
function expectLocalized(html: string, l: (typeof LOCALES)[number]) {
	expect(html, l).toContain(`<html lang="${HTML_LANG[l]}"`);
	// The inline scripts carry {templates} on purpose: they fill them in themselves.
	expect(html.replace(/<script[^>]*>[\s\S]*?<\/script>/g, '').match(PLACEHOLDER), l).toBeNull();
	if (l !== 'ko') expect(html.replaceAll(LOCALE_NAMES.ko, ''), l).not.toMatch(/[가-힣]/);
}

describe('language switch', () => {
	it('?lang=ja on / redirects home and remembers ja', async () => {
		const res = await call('/?lang=ja');
		expect(res.status).toBe(302);
		expect(res.headers.get('Location')).toBe('/');
		expect(res.headers.get('Set-Cookie')).toMatch(/^lang=ja;/);
		const admin = await call('/admin?lang=zh');
		expect(admin.headers.get('Location')).toBe('/admin');
		expect(admin.headers.get('Set-Cookie')).toMatch(/^lang=zh;/);
		const slash = await call('/admin/?lang=ja');
		expect(slash.status).toBe(302);
		expect(slash.headers.get('Location')).toBe('/admin/');
	});

	it('ignores an unsupported ?lang and never redirects anywhere but the bare path', async () => {
		const bad = await call('/?lang=xx');
		expect(bad.status).toBe(200);
		expect(bad.headers.get('Set-Cookie')).toBeNull();
		expect((await call('/?lang=ja&next=//evil.test')).headers.get('Location')).toBe('/');
	});
});

describe('landing page languages', () => {
	it('renders in every locale with the switcher', async () => {
		for (const l of LOCALES) {
			const html = await (await call('/', { headers: { Cookie: `lang=${l}` } })).text();
			expectLocalized(html, l);
			for (const other of LOCALES) if (other !== l) expect(html, l).toContain(`href="?lang=${other}"`);
			expect(html, l).toContain(`<span aria-current="true">${LOCALE_NAMES[l]}</span>`);
		}
	});

	it('uses English when the country is unknown, and the country\'s language otherwise', async () => {
		expect(await (await call('/')).text()).toContain('<html lang="en"');
		expect(await (await call('/', { cf: { country: 'KR' } } as RequestInit)).text()).toContain('<html lang="ko"');
	});
});

/** A signed-in browser's cookie jar, as a new user or as the operator. */
async function signedIn(asOperator = false) {
	const u = asOperator ? { id: OPERATOR_ID, login: 'operator' } : newUser();
	fake.githubUser = { id: u.id, login: u.login, created_at: '2020-01-01T00:00:00Z' };
	const jar = new Jar();
	const login = jar.take(await call('/admin/login'));
	const state = new URL(login.headers.get('Location')!).searchParams.get('state')!;
	jar.take(await call(`/callback/admin?code=abc&state=${state}`, { headers: { Cookie: jar.header() } }));
	return jar;
}

describe('connect unlock page languages', () => {
	it('renders in every locale', async () => {
		for (const l of LOCALES) {
			const req = new Request('https://proxy.test/callback', { headers: { Cookie: `lang=${l}` } });
			const res = await startUnlock(env, req, { authRequest: { clientId: 'c' } as any, user: { id: 1, login: 'bob' }, slots: [] }, new Headers());
			const html = await res.text();
			expectLocalized(html, l);
			expect(html, l).toContain('Vault.unlockWidget');
		}
	});
});

describe('admin pages languages', () => {
	it('render in every locale with the switcher', async () => {
		const user = await signedIn();
		const op = await signedIn(true);
		for (const l of LOCALES) {
			const pages = [
				await call('/admin', { headers: { Cookie: `lang=${l}` } }),
				await call('/admin', { headers: { Cookie: `${user.header()}; lang=${l}` } }),
				await call('/admin/operator', { headers: { Cookie: `${op.header()}; lang=${l}` } }),
			];
			for (const res of pages) {
				expect(res.status, l).toBe(200);
				const html = await res.text();
				expectLocalized(html, l);
				expect(html, l).toContain(`<span aria-current="true">${LOCALE_NAMES[l]}</span>`);
			}
		}
	});

	it('the login page states the configured account age', async () => {
		const html = await (await call('/admin', {}, { ...env, MIN_GITHUB_ACCOUNT_AGE_DAYS: '45' })).text();
		expect(html).toContain(th('en', 'login.ageNote', { days: 45 }));
	});

	it('the key manager script carries the translated strings', async () => {
		const jar = await signedIn();
		const html = await (await call('/admin', { headers: { Cookie: `${jar.header()}; lang=ja` } })).text();
		expect(html).toContain(JSON.stringify(ja['js.manager.saved']).slice(1, -1));
	});
});

describe('admin API errors', () => {
	it("speak the visitor's language", async () => {
		const jar = await signedIn();
		const res = await call('/admin/api/secrets/T', {
			method: 'PUT',
			headers: { Cookie: jar.header(), Origin: ORIGIN, 'Content-Type': 'application/json' },
			body: JSON.stringify({ value: '1234567', domains: ['a.test'] }),
			cf: { country: 'JP' },
		} as RequestInit);
		expect(res.status).toBe(400);
		expect(((await res.json()) as any).error).toBe(t('ja', 'err.store.valueTooShort', { min: 8 }));
	});
});
