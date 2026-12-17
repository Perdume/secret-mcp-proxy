/**
 * Page languages. A request's locale: a valid `lang` cookie (the visitor's own choice), else the language of the
 * country Cloudflare places the visitor in, else English. The browser's Accept-Language is not used.
 * The switcher links (`?lang=xx`) set the cookie and redirect back to the bare path.
 * MCP-facing text is English and lives in mcp.ts, not here.
 */

import { escapeHtml } from '../escape';
import { en } from './en';
import { ja } from './ja';
import { ko } from './ko';
import { zh } from './zh';

export const LOCALES = ['ko', 'en', 'ja', 'zh'] as const;
export type Locale = (typeof LOCALES)[number];
export type MessageKey = keyof typeof ko;
export type Params = Record<string, string | number>;

/** Each language named in itself, for the switcher. */
export const LOCALE_NAMES: Record<Locale, string> = { ko: '한국어', en: 'English', ja: '日本語', zh: '简体中文' };
export const HTML_LANG: Record<Locale, string> = { ko: 'ko', en: 'en', ja: 'ja', zh: 'zh-Hans' };

const DICTS: Record<Locale, Record<MessageKey, string>> = { ko, en, ja, zh };

/** {camelCase} only, so {{OPENAI_KEY}} in copy is never taken for a placeholder. */
export const PLACEHOLDER = /\{([a-z][a-zA-Z0-9]*)\}/g;

function fill(message: string, params: Params | undefined, encode: (v: string) => string): string {
	if (!params) return message;
	return message.replace(PLACEHOLDER, (whole, name: string) => (name in params ? encode(String(params[name])) : whole));
}

/** Plain text: params go in as they are. Never put the result into HTML unescaped: use th() or markup(). */
export function t(locale: Locale, key: MessageKey, params?: Params): string {
	return fill(DICTS[locale][key], params, (v) => v);
}

/**
 * HTML whose params are our own markup (an element the page script fills in), inserted as they are.
 * Never pass user-controlled text here: escape it first, or use th().
 */
export function markup(locale: Locale, key: MessageKey, trustedHtml: Record<string, string>): string {
	return fill(DICTS[locale][key], trustedHtml, (v) => v);
}

/** HTML: the message is our own markup, params are escaped. */
export function th(locale: Locale, key: MessageKey, params?: Params): string {
	return fill(DICTS[locale][key], params, escapeHtml);
}

export function parseLocale(value: string | null | undefined): Locale | null {
	return value && (LOCALES as readonly string[]).includes(value) ? (value as Locale) : null;
}

function cookieValue(request: Request, name: string): string | null {
	for (const part of (request.headers.get('Cookie') || '').split(/;\s*/)) {
		const i = part.indexOf('=');
		if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
	}
	return null;
}

/**
 * Countries whose main language we have. Taiwan, Hong Kong and Macau read Traditional Chinese, which we
 * don't have, so they stay on English like everywhere else.
 */
const COUNTRY_LOCALES: Record<string, Locale> = { KR: 'ko', JP: 'ja', CN: 'zh', SG: 'zh' };

function fromCountry(request: Request): Locale | null {
	const country = (request as { cf?: { country?: unknown } }).cf?.country;
	return typeof country === 'string' && Object.hasOwn(COUNTRY_LOCALES, country) ? COUNTRY_LOCALES[country] : null;
}

export function resolveLocale(request: Request): Locale {
	return parseLocale(cookieValue(request, 'lang')) ?? fromCountry(request) ?? 'en';
}

export function langCookie(locale: Locale): string {
	return `lang=${locale}; Path=/; Secure; SameSite=Lax; Max-Age=31536000`;
}

/** Every message whose key starts with `prefix`, prefix stripped, as a JS object literal safe inside <script>. */
export function scriptMessages(locale: Locale, prefix: string): string {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(DICTS[locale])) if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
	return JSON.stringify(out).replace(/</g, '\\u003c');
}

/** An error that says what went wrong as a message key; whoever answers the request translates it. */
export class LocalizedError extends Error {
	constructor(
		readonly key: MessageKey,
		readonly params: Params = {},
	) {
		super(t('en', key, params));
	}
}

/** Pages that can simply be reloaded, and so carry the language links. */
const SWITCHABLE = new Set(['/', '/security', '/privacy', '/terms', '/admin', '/admin/', '/admin/operator']);

/** `GET <page>?lang=xx`: remember the language and go back to the bare page. Anything else: null. */
export function langSwitch(request: Request): Response | null {
	if (request.method !== 'GET') return null;
	const url = new URL(request.url);
	if (!SWITCHABLE.has(url.pathname)) return null;
	const locale = parseLocale(url.searchParams.get('lang'));
	if (!locale) return null;
	return new Response(null, { status: 302, headers: { Location: url.pathname, 'Set-Cookie': langCookie(locale), 'Cache-Control': 'no-store' } });
}
