/** Shared HTML shell for the consent, error, landing and admin pages. */

import type { ConsentDescription } from '@cloudflare/workers-oauth-provider';
import type { Limits } from './config';
import { HTML_LANG, LOCALES, LOCALE_NAMES, markup, t, th, type Locale } from './i18n';

import { escapeHtml } from './escape';

export { escapeHtml };

// Design: the inside of a security envelope. Navy ink on cool paper, the envelope's fine crosshatch tint
// for anything that hides a key, and one key-tag yellow for {{TAG}} wherever it appears. No web fonts
// (the CSP allows none, and a secrets service should not call out to a font host): Myeongjo headings,
// Gothic body, monospace only for code.
const CSS = `
:root{--paper:#EEF1F5;--sheet:#FFFFFF;--ink:#1C2541;--muted:#56607A;--line:#D3D9E3;--tint:#A9B6CF;--code:#E3E8F0;
--keytag:#F5C518;--keytag-ink:#2B2200;--danger:#B8382A;--warn-bg:#FFF6D2;--warn-line:#E5C443;color-scheme:light;
--serif:"Noto Serif KR","Nanum Myeongjo","AppleMyungjo","Batang",serif;
--sans:"Pretendard","Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",system-ui,sans-serif;
--mono:ui-monospace,"SFMono-Regular","Cascadia Mono","D2Coding",Consolas,monospace}
@media (prefers-color-scheme:dark){:root{--paper:#10162A;--sheet:#171E36;--ink:#E4E8F1;--muted:#98A2BC;--line:#2A3352;--tint:#33406A;--code:#222B48;
--danger:#F0705F;--warn-bg:#2C2814;--warn-line:#7A6420;color-scheme:dark}}
*{box-sizing:border-box}
[hidden]{display:none !important}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.7 var(--sans);overflow-wrap:anywhere}
html:lang(ko) body{word-break:keep-all}
html:lang(ja) body{word-break:auto-phrase}
html:lang(ja){--serif:"Hiragino Mincho ProN","Yu Mincho","Noto Serif JP","Noto Serif CJK JP",serif;--sans:"Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic","Meiryo","Noto Sans JP","Noto Sans CJK JP",system-ui,sans-serif}
html:lang(zh){--serif:"Songti SC","Noto Serif SC","Noto Serif CJK SC","SimSun",serif;--sans:"PingFang SC","Microsoft YaHei","Noto Sans SC","Noto Sans CJK SC",system-ui,sans-serif}
body::before{content:"";display:block;height:6px;background:repeating-linear-gradient(135deg,var(--tint) 0 1px,transparent 1px 4px),repeating-linear-gradient(45deg,var(--tint) 0 1px,transparent 1px 4px)}
main{max-width:880px;margin:0 auto;padding:20px 20px 80px}
main.narrow{max-width:560px}
main.text{max-width:720px}
.langs{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:4px 14px;font-size:13px;color:var(--muted);margin:0;padding:0;list-style:none}
.langs li{margin:0}
.langs a{color:var(--muted)}
.langs [aria-current]{color:var(--ink);font-weight:600}
.masthead{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;padding:6px 0 28px}
.mark{font:700 17px/1 var(--serif);color:var(--ink);text-decoration:none;letter-spacing:-.01em}
.mark::before{content:"";display:inline-block;width:.5em;height:.5em;border-radius:50%;border:2px solid var(--ink);margin-right:.45em;vertical-align:.05em}
h1,h2{font-family:var(--serif);font-weight:700;letter-spacing:-.02em;line-height:1.35}
h1{font-size:28px;margin:0 0 6px}
h2{font-size:20px;margin:0 0 10px}
p{margin:8px 0}
a{color:inherit;text-underline-offset:3px}
.muted{color:var(--muted)}
.card{background:var(--sheet);border:1px solid var(--line);border-radius:10px;padding:22px 24px;margin-top:18px}
.warn{background:var(--warn-bg);border:1px solid var(--warn-line);border-left-width:4px;border-radius:6px;padding:12px 14px;margin:14px 0}
code,.mono{font-family:var(--mono);font-size:.86em}
code{background:var(--code);padding:2px 6px;border-radius:5px;word-break:break-all}
.keytag{display:inline-flex;align-items:center;gap:.4em;font:600 .86em/1.5 var(--mono);background:var(--keytag);color:var(--keytag-ink);border-radius:999px 3px 3px 999px;padding:.05em .45em .05em .4em;white-space:nowrap;word-break:normal}
.keytag::before{content:"";flex:none;width:.45em;height:.45em;border-radius:50%;background:var(--sheet);box-shadow:inset 0 0 0 1px rgba(43,34,0,.35)}
button,.btn{appearance:none;border:1px solid var(--line);background:var(--sheet);color:var(--ink);border-radius:8px;padding:8px 15px;font:500 15px/1.4 var(--sans);cursor:pointer;text-decoration:none;display:inline-block}
button:hover,.btn:hover{border-color:var(--muted)}
button.primary,.btn.primary{background:var(--ink);border-color:var(--ink);color:var(--paper);font-weight:600}
button.danger{color:var(--danger)}
button:disabled{opacity:.55;cursor:default}
:focus-visible{outline:3px solid var(--keytag);outline-offset:2px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.spread{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap}
label{display:block;font-weight:600;margin:16px 0 6px}
label.inline{display:inline-flex;gap:6px;align-items:center;font-weight:400;margin:0 16px 0 0}
input[type=text],input[type=password],textarea{width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:8px;background:var(--paper);color:var(--ink);font:inherit}
input[type=text]:focus,input[type=password]:focus,textarea:focus{border-color:var(--ink)}
input[type=checkbox]{accent-color:var(--ink);width:16px;height:16px}
textarea{min-height:64px;resize:vertical}
.hint{font-size:14px;color:var(--muted);margin-top:4px}
.legal{margin-top:52px}
.legal a{margin-right:1.5em}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:11px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:13px;color:var(--muted);font-weight:600}
tbody tr:last-child td{border-bottom:0}
.pill{display:inline-block;font-size:13px;background:var(--code);border-radius:5px;padding:0 7px;margin:0 4px 4px 0}
.pill button{font-size:12px;padding:0 4px;margin-left:4px;border:0;background:none;cursor:pointer}
.host{font-size:17px;font-weight:600;word-break:break-all}
tr.pending td{background:var(--warn-bg)}
.err{color:var(--danger)}
.mt{margin-top:16px}
.table-wrap{overflow-x:auto}
ol,ul{padding-left:22px;margin:8px 0}
li{margin:6px 0}
fieldset.plain{border:0;padding:0;margin:0;min-width:0}
input.short{max-width:260px}

.hero h1{font-size:clamp(30px,6vw,44px);line-height:1.3;margin:8px 0 14px}
.hero .lede{font-size:18px;color:var(--muted);max-width:34em}
.envelope{position:relative;margin:34px 0 10px;background:var(--sheet);border:1px solid var(--line);border-radius:10px;overflow:hidden}
.leg{padding:16px 22px 16px 46px;position:relative}
.leg+.leg{border-top:1px dashed var(--line)}
.leg::before{content:"";position:absolute;left:22px;top:24px;width:9px;height:9px;border-radius:50%;background:var(--ink)}
.leg:not(:last-child)::after{content:"";position:absolute;left:26px;top:36px;bottom:-24px;width:1px;background:var(--ink);opacity:.35}
.leg-label{margin:0;font-size:14px;color:var(--muted)}
.leg .line{margin:4px 0 0;font:15px/1.8 var(--mono);word-break:break-all}
.leg .line .h{color:var(--muted)}
.leg.inside{background-color:var(--paper);background-image:repeating-linear-gradient(135deg,var(--tint) 0 1px,transparent 1px 4px),repeating-linear-gradient(45deg,var(--tint) 0 1px,transparent 1px 4px);background-size:100% 100%}
.leg.inside .leg-label,.leg.inside .line{background:var(--sheet);display:inline-block;padding:0 6px;border-radius:4px}
.leg.inside .leg-label{margin-left:-6px}
.leg.inside .line{margin-left:-6px}
.sealed{display:inline-block;vertical-align:-.2em;width:12em;max-width:55vw;height:1.15em;border-radius:3px;background-color:var(--tint);background-image:repeating-linear-gradient(135deg,var(--ink) 0 1.5px,transparent 1.5px 3.5px),repeating-linear-gradient(45deg,var(--ink) 0 1.5px,transparent 1.5px 3.5px)}
.redacted{background:var(--code);border-radius:4px;padding:1px 6px}
.envelope-note{font-size:14px;color:var(--muted);margin:0 0 8px}
.cta{margin:26px 0 0;display:flex;gap:10px;flex-wrap:wrap;align-items:center}
section.block{margin-top:52px}
section.block>h2{font-size:23px}
.address{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:10px 0}
.address code{font-size:15px;padding:6px 10px;background:var(--sheet);border:1px solid var(--line)}
.notice{border-left:3px solid var(--ink);padding:2px 0 2px 16px;margin:14px 0}
@media (prefers-reduced-motion:no-preference){
.envelope .keytag{animation:tag-in .5s .2s both cubic-bezier(.2,.8,.2,1.2)}
.envelope .sealed{animation:seal .7s .75s both ease-out;transform-origin:left center}
.envelope .redacted{animation:fade .5s 1.45s both}
@keyframes tag-in{from{opacity:0;transform:translateY(-6px) rotate(-6deg)}}
@keyframes seal{from{transform:scaleX(0)}}
@keyframes fade{from{opacity:0}}}
@media (max-width:640px){th.opt,td.opt{display:none}.card{padding:18px}.leg{padding-left:40px;padding-right:16px}.leg::before{left:18px}.leg:not(:last-child)::after{left:22px}}
`;

export function cspHeader(nonce: string): string {
	return [
		"default-src 'none'",
		`script-src 'nonce-${nonce}'`,
		`style-src 'nonce-${nonce}'`,
		"connect-src 'self'",
		"img-src 'self' data:",
		"base-uri 'none'",
		"frame-ancestors 'none'",
	].join('; ');
}

function switcher(locale: Locale): string {
	const items = LOCALES.map((l) =>
		l === locale
			? `<li><span aria-current="true">${LOCALE_NAMES[l]}</span></li>`
			: `<li><a href="?lang=${l}" lang="${HTML_LANG[l]}" hreflang="${HTML_LANG[l]}">${LOCALE_NAMES[l]}</a></li>`,
	).join('');
	return `<nav aria-label="${escapeHtml(t(locale, 'common.languages'))}"><ul class="langs">${items}</ul></nav>`;
}

/**
 * The page shell. `switcher` adds the language links: only on pages that can simply be reloaded
 * (the landing, sign-in, key manager and operator pages), never on consent or error pages.
 */
export function htmlResponse(opts: {
	locale: Locale;
	switcher?: boolean;
	title: string;
	body: string;
	script?: string;
	status?: number;
	headers?: Headers;
	width?: 'narrow' | 'text';
	nav?: string;
}): Response {
	const nonce = crypto.randomUUID().replace(/-/g, '');
	const headers = opts.headers ?? new Headers();
	headers.set('Content-Type', 'text/html; charset=utf-8');
	headers.set('Content-Security-Policy', cspHeader(nonce));
	headers.set('X-Frame-Options', 'DENY');
	headers.set('Referrer-Policy', 'no-referrer');
	headers.set('Cache-Control', 'no-store');
	headers.set('X-Content-Type-Options', 'nosniff');
	headers.append('Vary', 'Cookie');
	const html = `<!doctype html>
<html lang="${HTML_LANG[opts.locale]}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(opts.title)}</title><link rel="icon" href="/icon.svg" type="image/svg+xml"><link rel="icon" href="/icon.png" type="image/png" sizes="512x512"><style nonce="${nonce}">${CSS}</style></head>
<body><main${opts.width ? ` class="${opts.width}"` : ''}>${opts.switcher ? switcher(opts.locale) : ''}<header class="masthead"><a class="mark" href="/">Secret MCP Proxy</a>${opts.nav ?? ''}</header>${opts.body}</main>${opts.script ? `<script nonce="${nonce}">${opts.script}</script>` : ''}</body></html>`;
	return new Response(html, { status: opts.status ?? 200, headers });
}

/** Links to the privacy policy, the terms and the security notes, leaving out the page they are on. */
export function legalLinks(locale: Locale, here?: 'privacy' | 'terms' | 'security'): string {
	const links = [
		['privacy', '/privacy', th(locale, 'legal.privacy')],
		['terms', '/terms', th(locale, 'legal.terms')],
		['security', '/security', th(locale, 'legal.security')],
	].filter(([id]) => id !== here);
	return `<p class="hint legal">${links.map(([, href, text]) => `<a href="${href}">${text}</a>`).join('')}</p>`;
}

/** `message` is already in `locale`. */
export function errorPage(locale: Locale, message: string, status = 400, headers?: Headers): Response {
	return htmlResponse({
		locale,
		title: t(locale, 'common.errorTitle'),
		width: 'narrow',
		status,
		headers,
		body: `<h1>${th(locale, 'common.errorHeading')}</h1><div class="card"><p>${escapeHtml(message)}</p><p class="muted">${th(locale, 'common.errorRetry')}</p></div>`,
	});
}

export function consentPage(locale: Locale, details: ConsentDescription, handle: string, headers: Headers): Response {
	const L = (key: Parameters<typeof th>[1], params?: Parameters<typeof th>[2]) => th(locale, key, params);
	const origin = details.clientDomain ? L('consent.fromDomain', { domain: details.clientDomain }) : L('consent.unverified');
	const loopback = details.redirectIsLoopback ? `<div class="warn">${L('consent.loopback')}</div>` : '';
	return htmlResponse({
		locale,
		title: t(locale, 'consent.title', { name: details.clientName }),
		width: 'narrow',
		headers,
		body: `<h1>${L('consent.heading', { name: details.clientName })}</h1>
<div class="card">
<p>${origin}</p>
<p>${L('consent.what')}</p>
<p>${L('consent.redirect', { host: details.redirectHost })}</p>
${loopback}
<p class="muted">${L('consent.next')}</p>
<form method="post">
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
<div class="row mt"><button class="primary" name="decision" value="approve">${L('consent.approve')}</button><button name="decision" value="deny">${L('consent.deny')}</button></div>
</form></div>`,
	});
}

export function landingPage(locale: Locale, origin: string, l: Limits): Response {
	const L = (key: Parameters<typeof th>[1], params?: Parameters<typeof th>[2]) => th(locale, key, params);
	const mcp = `${escapeHtml(origin)}/mcp`;
	return htmlResponse({
		locale,
		switcher: true,
		title: t(locale, 'landing.title'),
		width: 'text',
		nav: `<a class="btn" href="/admin">${L('common.manageKeys')}</a>`,
		body: `<section class="hero">
<h1>${L('landing.headline')}</h1>
<p class="lede">${L('landing.lede')}</p>

<div class="envelope" role="img" aria-label="${escapeHtml(t(locale, 'landing.diagramLabel'))}">
<div class="leg"><p class="leg-label">${L('landing.legOut')}</p>
<p class="line"><span class="h">Authorization:</span> Bearer <span class="keytag">{{OPENAI_KEY}}</span></p></div>
<div class="leg inside"><p class="leg-label">${L('landing.legInside')}</p>
<p class="line"><span class="h">Authorization:</span> Bearer sk-proj-<span class="sealed"></span></p></div>
<div class="leg"><p class="leg-label">${L('landing.legBack')}</p>
<p class="line">"key": "<span class="redacted">[REDACTED:OPENAI_KEY]</span>"</p></div>
</div>
<p class="envelope-note">${L('landing.envelopeNote')}</p>

<div class="cta"><a class="btn primary" href="/admin">${L('landing.start')}</a><a class="btn" href="#connect">${L('landing.howTo')}</a></div>
</section>

<section class="block" id="connect"><h2>${L('landing.connectHeading')}</h2>
<p>${L('landing.connectWho', { days: l.minAccountAgeDays })}</p>
<ol><li>${L('landing.step1')}</li>
<li>${L('landing.step2')}
<div class="address"><code>${mcp}</code></div></li>
<li>${L('landing.step3')}</li></ol>
</section>

<section class="block"><h2>${L('landing.trustHeading')}</h2>
<p class="notice">${L('landing.trustNotice')}</p>
<ul><li>${L('landing.trustOff')}</li>
<li>${L('landing.trust1')}</li>
<li>${L('landing.trust2')}</li>
<li>${L('landing.trust3')}</li>
<li>${L('landing.trust4')}</li>
<li>${L('landing.trust5')}</li></ul>
<p><a href="/security">${L('security.link')}</a></p>
</section>

<section class="block"><h2>${L('landing.rulesHeading')}</h2>
<ul><li>${L('landing.rule1', { perMinute: l.perMinute, daily: l.daily })}</li>
<li>${L('landing.rule2', { maxTags: l.maxTagsPerUser })}</li>
<li>${L('landing.rule3')}</li>
<li>${L('landing.rule4')}</li>
<li>${L('landing.rule5')}</li></ul>
</section>
${legalLinks(locale)}`,
	});
}

/** /security: what the service defends against and what it does not. `contact` adds the report section. */
export function securityPage(locale: Locale, contact: { href: string; text: string } | null): Response {
	const L = (key: Parameters<typeof th>[1]) => th(locale, key);
	const list = (keys: Parameters<typeof th>[1][]) => `<ul>${keys.map((k) => `<li>${L(k)}</li>`).join('')}</ul>`;
	const report = contact
		? `<section class="block" id="report"><h2>${L('security.reportHeading')}</h2>
<p>${markup(locale, 'security.reportBody', { contact: `<a href="${escapeHtml(contact.href)}">${escapeHtml(contact.text)}</a>` })}</p></section>`
		: '';
	return htmlResponse({
		locale,
		switcher: true,
		title: t(locale, 'security.title'),
		width: 'text',
		nav: `<a class="btn" href="/admin">${L('common.manageKeys')}</a>`,
		body: `<h1>${L('security.heading')}</h1>
<p class="lede muted">${L('security.lede')}</p>
<p class="notice">${L('security.summary')}</p>

<section class="block"><h2>${L('security.operatorHeading')}</h2>
<p class="notice">${L('security.operatorNotice')}</p>
<div class="warn">${L('security.operatorOff')}</div>
<p>${L('security.operatorIntro')}</p>
${list(['security.operator1', 'security.operator2'])}</section>

<section class="block"><h2>${L('security.protectHeading')}</h2>
${list(['security.protect1', 'security.protect2', 'security.protect3', 'security.protect4', 'security.protect5'])}</section>

<section class="block"><h2>${L('security.storageHeading')}</h2>
${list(['security.storage1', 'security.storage2', 'security.storage3'])}</section>

<section class="block"><h2>${L('security.routingHeading')}</h2>
${list(['security.routing1', 'security.routing2', 'security.routing3', 'security.routing4', 'security.routing5', 'security.routing6'])}</section>

<section class="block"><h2>${L('security.redactHeading')}</h2>
<p>${L('security.redactLede')}</p>
${list(['security.redact1', 'security.redact2'])}</section>

<section class="block"><h2>${L('security.tagsHeading')}</h2>
<p>${L('security.tagsLede')}</p>
${list(['security.tags1', 'security.tags2'])}</section>

<section class="block"><h2>${L('security.limitsHeading')}</h2>
${list(['security.limit1', 'security.limit2', 'security.limit3', 'security.limit4', 'security.limit5', 'security.limit6', 'security.limit7'])}</section>

<section class="block"><h2>${L('security.adviceHeading')}</h2>
${list(['security.advice1', 'security.advice2', 'security.advice3', 'security.advice4'])}</section>

<section class="block"><h2>${L('security.testsHeading')}</h2>
<p>${L('security.testsLede')}</p>
${list(['security.tests1', 'security.tests2', 'security.tests3'])}
<p>${L('security.fixedLede')}</p>
${list(['security.fixed1', 'security.fixed2'])}</section>
${report}
${legalLinks(locale, 'security')}`,
	});
}
