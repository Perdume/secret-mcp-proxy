/** HTML for /admin: the sign-in page and each user's key manager. */

import type { Account } from './accounts';
import { escapeHtml } from './escape';
import { markup, scriptMessages, t, th, type Locale, type MessageKey, type Params } from './i18n';
import { VAULT_SCRIPT } from './client-vault';
import { htmlResponse } from './pages';
import { PROTECTION_SCRIPT, protectionCard } from './protection-page';

export function loginPage(locale: Locale, minAccountAgeDays: number): Response {
	const L = (key: MessageKey, params?: Params) => th(locale, key, params);
	return htmlResponse({
		locale,
		switcher: true,
		title: t(locale, 'manager.title'),
		width: 'narrow',
		body: `<h1>${L('common.manageKeys')}</h1>
<div class="card"><p>${L('login.intro')}</p>
<p class="hint">${L('login.ageNote', { days: minAccountAgeDays })}</p>
<p><a class="btn primary" href="/admin/login">${L('login.button')}</a></p>
<p class="hint">${L('login.legal')}</p></div>
<p class="hint"><a href="/">${L('login.about')}</a></p>`,
	});
}

export function managerPage(locale: Locale, origin: string, account: Account, operator: boolean): Response {
	const L = (key: MessageKey, params?: Params) => th(locale, key, params);
	const suspended = account.suspended === true;
	// These two carry elements the script fills in; the login is escaped before it goes in.
	const signedInAs = markup(locale, 'manager.signedInAs', { login: `<span id="me-login" class="mono">${escapeHtml(account.login)}</span>` });
	const usage = markup(locale, 'manager.usageLine', {
		today: '<strong id="usage-today">-</strong>',
		daily: '<span id="usage-daily">-</span>',
		perMinute: '<span id="usage-minute">-</span>',
	});
	const body = `
<h1>${L('common.manageKeys')}</h1><p class="muted">${signedInAs}</p>

${suspended ? `<div class="warn">${L('manager.suspended')}</div>` : ''}

<div class="card"><h2>${L('manager.mcpHeading')}</h2>
<div class="row"><code id="mcp-url">${escapeHtml(origin)}/mcp</code><button id="copy" type="button">${L('js.manager.copy')}</button></div>
<p class="hint">${L('manager.mcpHint')}</p></div>

<div class="card"><h2>${L('manager.usageHeading')}</h2>
<p>${usage}</p></div>

${protectionCard(locale, account)}

<div class="card"><h2>${L('manager.keysHeading')}</h2>
<p class="hint">${L('manager.keysHint')}</p>
<p id="pending-notice" class="warn" role="status" hidden></p>
<div class="table-wrap"><table><thead><tr><th>${L('manager.colTag')}</th><th>${L('manager.colDomains')}</th><th class="opt">${L('manager.colPlaces')}</th><th class="opt">${L('manager.colUpdated')}</th><th></th></tr></thead>
<tbody id="rows"><tr><td colspan="5" class="muted">${L('common.loading')}</td></tr></tbody></table></div>
<p id="list-error" class="err" hidden></p></div>

<div class="card"><h2 id="form-title">${L('js.manager.addTitle')}</h2>
<form id="form" autocomplete="off">
<fieldset id="form-fields" class="plain" ${suspended ? 'disabled' : ''}>
<label for="tag">${L('manager.tagLabel')}</label><input id="tag" type="text" placeholder="OPENAI_KEY" required pattern="[A-Z0-9_]{1,64}">
<p class="hint">${L('manager.tagHint')}</p>
<label for="value">${L('manager.valueLabel')}</label><input id="value" type="password" required minlength="8">
<p class="hint">${L('manager.valueHint')}</p>
<label for="domains">${L('manager.domainsLabel')}</label><textarea id="domains" placeholder="api.openai.com"></textarea>
<p class="hint">${L('manager.domainsHint')}</p>
<label>${L('manager.placesLabel')}</label>
<div class="row"><label class="inline"><input type="checkbox" name="allowIn" value="header" checked>${L('manager.placeHeader')}</label>
<label class="inline"><input type="checkbox" name="allowIn" value="url">${L('manager.placeUrl')}</label>
<label class="inline"><input type="checkbox" name="allowIn" value="body">${L('manager.placeBody')}</label></div>
<p class="hint">${L('manager.placesHint')}</p>
<div class="row mt"><button class="primary" id="save" type="submit">${L('manager.save')}</button><button id="cancel" type="button" hidden>${L('manager.cancel')}</button></div>
</fieldset>
<p id="form-msg" class="hint" role="status"></p>
</form></div>

<div class="card"><h2>${L('manager.grantsHeading')}</h2>
<p class="hint">${L('manager.grantsHint')}</p>
<div class="table-wrap"><table><thead><tr><th>${L('manager.colApp')}</th><th class="opt">${L('manager.colConnected')}</th><th></th></tr></thead>
<tbody id="grants"><tr><td colspan="3" class="muted">${L('common.loading')}</td></tr></tbody></table></div></div>

<div class="card"><h2>${L('manager.deleteHeading')}</h2>
<p>${L('manager.deleteText')}</p>
<p class="hint">${L('manager.deleteHint')}</p>
<label for="confirm">${L('manager.confirmLabel', { login: account.login })}</label>
<div class="row"><input id="confirm" class="short" type="text" autocomplete="off"><button id="delete-account" class="danger" type="button">${L('manager.deleteButton')}</button></div>
<p id="delete-msg" class="err" role="status"></p></div>`;

	const script = `
const T = ${scriptMessages(locale, 'js.manager.')};
const TP = ${scriptMessages(locale, 'js.protect.')};
const TV = ${scriptMessages(locale, 'js.vault.')};
${VAULT_SCRIPT}
const fmt = (s, p) => s.replace(/\\{([a-z][a-zA-Z0-9]*)\\}/g, (m, k) => (k in p ? String(p[k]) : m));
const $ = (id) => document.getElementById(id);
const api = (path, opts = {}) => fetch('/admin/api' + path, { credentials: 'same-origin', ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
let editing = null;

$('copy').onclick = async () => { try { await navigator.clipboard.writeText($('mcp-url').textContent); $('copy').textContent = T.copied; setTimeout(() => $('copy').textContent = T.copy, 1500); } catch {} };

function cell(text, cls) { const td = document.createElement('td'); if (cls) td.className = cls; td.textContent = text; return td; }
function button(text, cls, onclick) { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; if (cls) b.className = cls; b.onclick = onclick; return b; }
function emptyRow(tbody, text, cols) { const tr = document.createElement('tr'); const td = cell(text, 'muted'); td.colSpan = cols; tr.append(td); tbody.append(tr); }

async function loadMe() {
  const res = await api('/me');
  if (res.status === 401) { location.reload(); return; }
  const me = await res.json();
  $('usage-today').textContent = me.usage.today; $('usage-daily').textContent = me.usage.daily; $('usage-minute').textContent = me.usage.perMinute;
}

async function load() {
  const res = await api('/secrets');
  if (res.status === 401) { location.reload(); return; }
  const data = await res.json();
  const rows = $('rows'); rows.textContent = '';
  const waiting = data.secrets.reduce((n, s) => n + s.pending.length, 0);
  $('pending-notice').hidden = waiting === 0; $('pending-notice').textContent = fmt(T.pendingNotice, { n: waiting });
  if (!data.secrets.length) { emptyRow(rows, T.noKeys, 5); return; }
  for (const s of data.secrets) {
    const tr = document.createElement('tr');
    const tagTd = document.createElement('td'); tagTd.className = 'tag';
    const pill = document.createElement('span'); pill.className = 'keytag'; pill.textContent = '{{' + s.tag + '}}'; tagTd.append(pill);
    if (s.hint) { const h = document.createElement('div'); h.className = 'hint'; h.textContent = s.hint; tagTd.append(h); }
    if (s.broken) { const b = document.createElement('div'); b.className = 'err'; b.textContent = T.broken; tagTd.append(b); }
    if (s.preProtection) { const b = document.createElement('div'); b.className = 'hint'; b.textContent = T.preProtection; tagTd.append(b); }
    if (s.unprotected) { const b = document.createElement('div'); b.className = 'err'; b.textContent = T.unprotected; tagTd.append(b); }
    const domTd = document.createElement('td');
    for (const d of s.domains) { const p = document.createElement('span'); p.className = 'pill mono'; p.textContent = d; domTd.append(p); }
    for (const h of s.approved) {
      const p = document.createElement('span'); p.className = 'pill mono'; p.title = T.approvedLabel; p.textContent = h;
      p.append(button('×', '', () => hostAction(s.tag, 'approved', h, 'DELETE')));
      p.lastChild.title = T.removeApproved; p.lastChild.setAttribute('aria-label', T.removeApproved + ' ' + h);
      domTd.append(p);
    }
    if (!s.domains.length && !s.approved.length) { const n = document.createElement('span'); n.className = 'muted'; n.textContent = T.noHostsYet; domTd.append(n); }
    const actions = document.createElement('td');
    const wrap = document.createElement('div'); wrap.className = 'row';
    wrap.append(button(T.edit, '', () => startEdit(s)), button(T.delete, 'danger', () => remove(s.tag)));
    actions.append(wrap);
    tr.append(tagTd, domTd, cell(s.allowIn.join(', '), 'opt'), cell(new Date(s.updatedAt).toLocaleString(), 'opt'), actions);
    rows.append(tr);
    // A host the AI tried: shown as text only (it comes from the agent), large, with the choice next to it.
    for (const h of s.pending) {
      const pr = document.createElement('tr'); pr.className = 'pending';
      const td = document.createElement('td'); td.colSpan = 5;
      const label = document.createElement('div'); label.className = 'hint'; label.textContent = T.pendingLabel + ' · {{' + s.tag + '}}';
      const host = document.createElement('div'); host.className = 'host mono'; host.textContent = h;
      const choice = document.createElement('div'); choice.className = 'row';
      choice.append(
        button(T.approve, 'primary', () => { if (confirm(fmt(T.confirmApprove, { tag: '{{' + s.tag + '}}', host: h }))) hostAction(s.tag, 'approve', h, 'POST'); }),
        button(T.reject, '', () => hostAction(s.tag, 'pending', h, 'DELETE')),
      );
      td.append(label, host, choice); pr.append(td); rows.append(pr);
    }
  }
}

async function hostAction(tag, kind, host, method) {
  const path = '/secrets/' + encodeURIComponent(tag) + '/' + kind + (kind === 'approve' ? '' : '/' + encodeURIComponent(host));
  const res = await api(path, { method, ...(kind === 'approve' ? { body: JSON.stringify({ host }) } : {}) });
  if (!res.ok) { alert((await res.json()).error || T.failed); return; }
  load();
}

async function loadGrants() {
  const res = await api('/grants');
  if (!res.ok) return;
  const data = await res.json();
  const rows = $('grants'); rows.textContent = '';
  if (!data.grants.length) { emptyRow(rows, T.noGrants, 3); return; }
  for (const g of data.grants) {
    const tr = document.createElement('tr');
    const actions = document.createElement('td');
    actions.append(button(T.disconnect, 'danger', async () => {
      if (!confirm(fmt(T.confirmDisconnect, { name: g.clientName }))) return;
      const r = await api('/grants/' + encodeURIComponent(g.id), { method: 'DELETE' });
      if (!r.ok) { alert((await r.json()).error || T.failed); return; }
      loadGrants();
    }));
    tr.append(cell(g.clientName), cell(new Date(g.createdAt).toLocaleString(), 'opt'), actions);
    rows.append(tr);
  }
}

function startEdit(s) {
  editing = s.tag;
  $('form-title').textContent = fmt(T.editTitle, { tag: s.tag });
  $('tag').value = s.tag; $('tag').readOnly = true;
  $('value').value = ''; $('value').placeholder = T.reenterValue;
  $('domains').value = s.domains.join('\\n');
  for (const cb of document.querySelectorAll('input[name=allowIn]')) cb.checked = s.allowIn.includes(cb.value);
  $('cancel').hidden = false; $('form-msg').textContent = '';
  $('value').focus();
}

function resetForm() {
  editing = null; $('form').reset(); $('tag').readOnly = false; $('value').placeholder = '';
  $('form-title').textContent = T.addTitle; $('cancel').hidden = true;
}
$('cancel').onclick = () => { resetForm(); $('form-msg').textContent = ''; };

async function remove(tag) {
  if (!confirm(fmt(T.confirmDelete, { tag: '{{' + tag + '}}' }))) return;
  const res = await api('/secrets/' + encodeURIComponent(tag), { method: 'DELETE' });
  if (!res.ok) { alert((await res.json()).error || T.deleteFailed); return; }
  if (editing === tag) resetForm();
  load();
}

$('form').onsubmit = async (e) => {
  e.preventDefault();
  const tag = $('tag').value.trim().toUpperCase();
  const body = {
    value: $('value').value,
    domains: $('domains').value.split(/[\\s,]+/).filter(Boolean),
    allowIn: [...document.querySelectorAll('input[name=allowIn]:checked')].map((cb) => cb.value),
  };
  if (!editing) {
    const existing = [...document.querySelectorAll('#rows .tag')].some((el) => el.firstChild && el.firstChild.textContent === '{{' + tag + '}}');
    if (existing && !confirm(fmt(T.confirmOverwrite, { tag: '{{' + tag + '}}' }))) return;
  }
  $('save').disabled = true; $('form-msg').className = 'hint'; $('form-msg').textContent = T.saving;
  try {
    const res = await api('/secrets/' + encodeURIComponent(tag), { method: 'PUT', body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) { $('form-msg').className = 'err'; $('form-msg').textContent = data.error || T.saveFailed; return; }
    resetForm(); $('form-msg').textContent = fmt(T.saved, { tag: '{{' + tag + '}}' });
    load();
  } finally { $('save').disabled = false; }
};

$('delete-account').onclick = async () => {
  const typed = $('confirm').value.trim();
  if (typed !== $('me-login').textContent) { $('delete-msg').textContent = T.typeLogin; return; }
  if (!confirm(T.confirmAccountDelete)) return;
  const res = await api('/account', { method: 'DELETE', body: JSON.stringify({ confirm: typed }) });
  if (!res.ok) { $('delete-msg').textContent = (await res.json()).error || T.deleteFailed; return; }
  location.href = '/';
};

load().catch(() => { $('list-error').hidden = false; $('list-error').textContent = T.loadFailed; });
loadMe().catch(() => {});
loadGrants().catch(() => {});
${PROTECTION_SCRIPT}
`;
	const nav = `<div class="row">${operator ? `<a class="btn" href="/admin/operator">${L('manager.operator')}</a>` : ''}<form method="post" action="/admin/logout"><button>${L('manager.logout')}</button></form></div>`;
	return htmlResponse({ locale, switcher: true, title: t(locale, 'manager.title'), body, script, nav });
}
