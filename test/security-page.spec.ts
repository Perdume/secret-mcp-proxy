import { describe, expect, it } from 'vitest';
import { call, env } from './helpers';
import { HTML_LANG, LOCALES, LOCALE_NAMES, PLACEHOLDER } from '../src/i18n';

const cookie = (l: string) => ({ headers: { Cookie: `lang=${l}` } });
const page = async (path: string, l: string) => (await call(path, cookie(l))).text();

// The approved wording (docs/superpowers/specs/2026-12-16-key-protection-design.md, "Site wording").
const STATEMENT = {
	ko: '보호를 켠 계정은, 서버가 가진 저장소와 비밀값을 모두 써도 운영자가 키를 열 수 없습니다. 키를 여는 열쇠(키 파일, 비밀번호, 패스키)는 서버 어디에도 저장되지 않습니다.',
	en: "With key protection on, the operator can't open your keys, even using every store and secret the server has. The keys that unlock them (key file, password, passkey) are not stored anywhere on the server.",
};

describe('/security', () => {
	it('renders in every locale with the language links', async () => {
		for (const l of LOCALES) {
			const res = await call('/security', cookie(l));
			expect(res.status, l).toBe(200);
			const html = await res.text();
			expect(html, l).toContain(`<html lang="${HTML_LANG[l]}"`);
			expect(html.match(PLACEHOLDER), l).toBeNull();
			if (l !== 'ko') expect(html.replaceAll(LOCALE_NAMES.ko, ''), l).not.toMatch(/[가-힣]/);
			expect(html, l).toContain(`<span aria-current="true">${LOCALE_NAMES[l]}</span>`);
		}
	});

	it('follows the visitor country like the other pages', async () => {
		expect(await (await call('/security')).text()).toContain('<html lang="en"');
		expect(await (await call('/security', { cf: { country: 'JP' } } as RequestInit)).text()).toContain('<html lang="ja"');
	});

	it('switches language and comes back to itself', async () => {
		const res = await call('/security?lang=zh');
		expect(res.status).toBe(302);
		expect(res.headers.get('Location')).toBe('/security');
		expect(res.headers.get('Set-Cookie')).toMatch(/^lang=zh;/);
	});

	it('is linked from the landing page in every locale', async () => {
		for (const l of LOCALES) expect(await (await call('/', cookie(l))).text(), l).toContain('href="/security"');
	});

	it('the landing page and /security carry the approved statement', async () => {
		for (const path of ['/', '/security']) {
			expect(await page(path, 'ko'), path).toContain(STATEMENT.ko);
			expect(await page(path, 'en'), path).toContain(STATEMENT.en);
		}
	});

	it('the landing page says accounts without protection still trust the operator', async () => {
		expect(await page('/', 'ko')).toContain('보호를 켜지 않은 계정은 지금처럼 운영자를 믿어야 합니다.');
		expect(await page('/', 'en')).toContain('Accounts without key protection still have to trust the operator, as before.');
	});

	it('/security lists the four conditions under what it does not stop', async () => {
		const html = await page('/security', 'en');
		const start = html.indexOf('<h2>What it does not stop</h2>');
		expect(start).toBeGreaterThan(0);
		const limits = html.slice(start, html.indexOf('</section>', start));
		expect(limits).toMatch(/deliberately changes the server's code or stored data/);
		expect(limits).toMatch(/password[^<]*can't be guessed/);
		expect(limits).toMatch(/saved before protection was turned on/);
		expect(limits).toMatch(/Accounts without key protection/);
		expect(limits).not.toContain('See "The honest part first" above.');
	});

	// Review: wording that promised more than the design gives.
	it("/security doesn't say the lock is kept only behind your methods, and says the last 4 characters stay readable", async () => {
		const html = await page('/security', 'en');
		expect(html).not.toContain('is stored only in a form');
		expect(html).toContain("inside each connected agent's connection");
		expect(html).toContain('last 4 characters');
	});

	it("the key manager doesn't say an old key file opens nothing, and says a leak calls for new keys", async () => {
		const { t } = await import('../src/i18n');
		expect(t('en', 'js.protect.newFileHint')).not.toContain('opens anything');
		expect(t('ko', 'js.protect.newFileHint')).not.toContain('열 수 없습니다');
		expect(t('en', 'js.protect.leakHint')).toContain('old copies of the store');
		expect(t('en', 'js.protect.leakHint')).toContain('replace important keys');
	});

	it('has no report section until a contact is configured', async () => {
		expect(await (await call('/security')).text()).not.toContain('id="report"');
		expect(await (await call('/security', {}, { ...env, SECURITY_CONTACT: 'not a contact' })).text()).not.toContain('id="report"');
		expect(await (await call('/security', {}, { ...env, SECURITY_CONTACT: 'javascript:alert(1)' })).text()).not.toContain('id="report"');
	});

	it('links an email or https contact', async () => {
		const mail = await (await call('/security', {}, { ...env, SECURITY_CONTACT: 'security@example.test' })).text();
		expect(mail).toContain('id="report"');
		expect(mail).toContain('href="mailto:security@example.test"');
		const url = await (await call('/security', {}, { ...env, SECURITY_CONTACT: 'https://example.test/report?a=1&b=<2>' })).text();
		expect(url).toContain('href="https://example.test/report?a=1&#38;b=%3C2%3E"');
		expect(url).not.toContain('<2>');
	});
});
