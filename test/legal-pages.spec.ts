import { describe, expect, it } from 'vitest';
import { call, env } from './helpers';
import { HTML_LANG, LOCALES, LOCALE_NAMES, PLACEHOLDER } from '../src/i18n';
import { PRIVACY, TERMS } from '../src/legal';

const cookie = (l: string) => ({ headers: { Cookie: `lang=${l}` } });
const withEnv = (vars: Record<string, string>) => ({ ...env, ...vars }) as typeof env;
const page = async (path: string, l: string, e: typeof env = env) => (await call(path, cookie(l), e)).text();

describe('/privacy and /terms', () => {
	it('render in every locale with the language links and no leftover placeholders', async () => {
		for (const path of ['/privacy', '/terms']) {
			for (const l of LOCALES) {
				const res = await call(path, cookie(l));
				expect(res.status, `${path} ${l}`).toBe(200);
				const html = await res.text();
				expect(html, l).toContain(`<html lang="${HTML_LANG[l]}"`);
				expect(html.match(PLACEHOLDER), `${path} ${l}`).toBeNull();
				if (l !== 'ko') expect(html.replaceAll(LOCALE_NAMES.ko, ''), `${path} ${l}`).not.toMatch(/[가-힣]/);
				expect(html, l).toContain(`<span aria-current="true">${LOCALE_NAMES[l]}</span>`);
			}
		}
	});

	it('have the same sections in every language', () => {
		for (const doc of [PRIVACY, TERMS]) {
			const ids = doc.ko.sections.map((s) => s.id);
			for (const l of LOCALES) expect(doc[l].sections.map((s) => s.id), l).toEqual(ids);
		}
	});

	it('name the operator and the contact from the settings, escaped', async () => {
		const e = withEnv({ OPERATOR_NAME: 'Kim <b>Op</b>', CONTACT: 'privacy@example.com' });
		for (const path of ['/privacy', '/terms']) {
			const html = await page(path, 'en', e);
			expect(html).toContain('Kim &#60;b&#62;Op&#60;/b&#62;');
			expect(html).not.toContain('<b>Op');
			expect(html).toContain('<a href="mailto:privacy@example.com">privacy@example.com</a>');
		}
	});

	it('say plainly when the operator or the contact is not set', async () => {
		const html = await page('/privacy', 'en', withEnv({ OPERATOR_NAME: '', CONTACT: 'javascript:alert(1)' }));
		expect(html).toContain('not set yet');
		expect(html).not.toContain('javascript:');
		expect(await page('/privacy', 'ko', withEnv({ OPERATOR_NAME: '', CONTACT: '' }))).toContain('아직 설정되지 않음');
	});

	it('send security reports to the general contact when no security contact is set', async () => {
		const html = await page('/security', 'en', withEnv({ CONTACT: 'https://example.com/contact' }));
		expect(html).toContain('id="report"');
		expect(html).toContain('href="https://example.com/contact"');
		const own = await page('/security', 'en', withEnv({ CONTACT: 'https://example.com/contact', SECURITY_CONTACT: 'sec@example.com' }));
		expect(own).toContain('href="mailto:sec@example.com"');
	});

	it('are linked from the home page, the security page, the sign-in page and each other, in every locale', async () => {
		for (const l of LOCALES) {
			for (const path of ['/', '/security', '/admin', '/privacy', '/terms']) {
				const html = await page(path, l);
				for (const href of ['/privacy', '/terms']) if (path !== href) expect(html, `${path} ${l}`).toContain(`href="${href}"`);
			}
		}
	});

	it('state what the code does: cookies, lifetimes, retention, age, and which version applies', async () => {
		const privacy = await page('/privacy', 'en');
		for (const fact of ['lang', '__Host-admin-session', '__Host-admin-login', '__Host-connect-unlock', '8 hours', '10 minutes', '1 year', '30 days', '7 days', 'Cloudflare', 'under 14', 'IP address', 'last 4 characters', 'Korean version applies']) {
			expect(privacy, fact).toContain(fact);
		}
		expect(privacy).toContain('never receive your email address');
		const terms = await page('/terms', 'en');
		for (const fact of ['14', 'Republic of Korea', 'Korean version applies', 'no one, including the operator, can open your keys']) expect(terms, fact).toContain(fact);
	});

	it('switch language and come back to themselves', async () => {
		const res = await call('/terms?lang=ja');
		expect(res.status).toBe(302);
		expect(res.headers.get('Location')).toBe('/terms');
	});
});
