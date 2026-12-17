/**
 * /privacy and /terms. The documents are in legal-privacy.ts and legal-terms.ts, one per language with the same
 * sections; the Korean version applies where they differ. Their text is our own markup. {operator} and {contact}
 * come from the OPERATOR_NAME and CONTACT settings (escaped), {effective} is LEGAL_EFFECTIVE.
 *
 * What the privacy policy says about data, cookies and retention follows the code (accounts.ts, store.ts,
 * usage.ts, admin.ts, connect-unlock.ts, mcp.ts) and Cloudflare's Workers Logs: change it with them.
 */

import type { ContactLink } from './config';
import { th, type Locale } from './i18n';
import { escapeHtml } from './escape';
import { htmlResponse, legalLinks } from './pages';
import { PRIVACY } from './legal-privacy';
import { TERMS } from './legal-terms';

export { PRIVACY, TERMS };

/** The date both documents take effect, YYYY-MM-DD. Change it with any change to their text. */
export const LEGAL_EFFECTIVE = '2026-12-16';

export type Block = string | { list: string[] };

export interface LegalDoc {
	title: string;
	heading: string;
	lede: string;
	sections: { id: string; heading: string; body: Block[] }[];
}

const NOT_SET: Record<Locale, string> = { ko: '(아직 설정되지 않음)', en: '(not set yet)', ja: '（未設定）', zh: '（尚未设置）' };

export function legalPage(locale: Locale, kind: 'privacy' | 'terms', who: { name: string | null; contact: ContactLink | null }): Response {
	const doc = (kind === 'privacy' ? PRIVACY : TERMS)[locale];
	const values: Record<string, string> = {
		operator: who.name ? escapeHtml(who.name) : NOT_SET[locale],
		contact: who.contact ? `<a href="${escapeHtml(who.contact.href)}">${escapeHtml(who.contact.text)}</a>` : NOT_SET[locale],
		effective: LEGAL_EFFECTIVE,
	};
	const fill = (text: string) => text.replace(/\{(operator|contact|effective)\}/g, (_, name: string) => values[name]);
	const block = (b: Block) => (typeof b === 'string' ? `<p>${fill(b)}</p>` : `<ul>${b.list.map((item) => `<li>${fill(item)}</li>`).join('')}</ul>`);
	return htmlResponse({
		locale,
		switcher: true,
		title: doc.title,
		width: 'text',
		nav: `<a class="btn" href="/admin">${th(locale, 'common.manageKeys')}</a>`,
		body: `<h1>${doc.heading}</h1>
<p class="lede muted">${fill(doc.lede)}</p>
${doc.sections.map((s) => `<section class="block" id="${s.id}"><h2>${s.heading}</h2>\n${s.body.map(block).join('\n')}</section>`).join('\n')}
${legalLinks(locale, kind)}`,
	});
}
