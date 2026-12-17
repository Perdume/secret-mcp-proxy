/**
 * Operator page and API (OPERATOR_GITHUB_IDS only; admin.ts checks before calling in).
 *
 *   GET  /admin/operator                               page
 *   GET  /admin/api/operator/users?cursor=             one page of users with key counts and usage
 *   POST /admin/api/operator/users/:id/suspension      {suspended: boolean}; also lifts the ban of a deleted account
 *   GET  /admin/api/operator/banned?cursor=            one page of bans, with whether the account still exists
 *
 * Never shows key values or domains: only how many keys a user has.
 */

import { AccountError, getAccount, listAccounts, listBanned, setSuspended } from './accounts';
import type { AdminEnv } from './admin';
import { limits } from './config';
import { markup, resolveLocale, scriptMessages, t, th, type Locale, type MessageKey, type Params } from './i18n';
import { htmlResponse } from './pages';
import { countSecrets } from './store';
import { globalUsage, userUsage } from './usage';

// Each user costs one Durable Object call; the free plan allows 50 subrequests per request.
const PAGE_SIZE = 20;

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export async function handleOperatorApi(request: Request, env: AdminEnv, path: string): Promise<Response> {
	if (path === '/users' && request.method === 'GET') {
		const cursor = new URL(request.url).searchParams.get('cursor') || undefined;
		const page = await listAccounts(env, cursor, PAGE_SIZE);
		const users = await Promise.all(
			page.accounts.map(async (a) => {
				const [keys, stats] = await Promise.all([countSecrets(env, a.id), userUsage(env, a.id).stats()]);
				return {
					id: a.id,
					login: a.login,
					createdAt: a.createdAt,
					suspended: a.suspended === true,
					keys,
					today: stats.today,
					last30Total: stats.last30.reduce((n, d) => n + d.calls, 0),
				};
			}),
		);
		return json({ users, cursor: page.cursor, seats: await globalUsage(env).seatCount(), maxUsers: limits(env).maxUsers });
	}

	if (path === '/banned' && request.method === 'GET') {
		const cursor = new URL(request.url).searchParams.get('cursor') || undefined;
		const page = await listBanned(env, cursor, PAGE_SIZE);
		const banned = await Promise.all(page.banned.map(async (b) => ({ ...b, hasAccount: (await getAccount(env, b.id)) !== null })));
		return json({ banned, cursor: page.cursor });
	}

	const m = path.match(/^\/users\/(\d+)\/suspension$/);
	if (m && request.method === 'POST') {
		let body: any;
		try {
			body = await request.json();
		} catch {
			body = undefined;
		}
		if (typeof body?.suspended !== 'boolean') return json({ error: t(resolveLocale(request), 'err.admin.suspendedFlag') }, 400);
		try {
			await setSuspended(env, Number(m[1]), body.suspended);
		} catch (err) {
			if (err instanceof AccountError) return json({ error: t(resolveLocale(request), err.key, err.params) }, 400);
			throw err;
		}
		return json({ id: Number(m[1]), suspended: body.suspended });
	}

	return json({ error: 'Not found' }, 404);
}

export function operatorPage(locale: Locale): Response {
	const L = (key: MessageKey, params?: Params) => th(locale, key, params);
	// The script fills these elements in.
	const seats = markup(locale, 'operator.seats', { seats: '<strong id="seats">-</strong>', max: '<span id="max">-</span>' });
	const body = `
<h1>${L('operator.heading')}</h1><p class="muted">${L('operator.sub')}</p>
<div class="card"><h2>${L('operator.usersHeading')}</h2>
<p class="hint">${seats}</p>
<div class="table-wrap"><table><thead><tr><th>GitHub</th><th class="opt">ID</th><th class="opt">${L('operator.colJoined')}</th><th>${L('operator.colKeys')}</th><th>${L('operator.colToday')}</th><th class="opt">${L('operator.col30')}</th><th>${L('operator.colState')}</th><th></th></tr></thead>
<tbody id="rows"><tr><td colspan="8" class="muted">${L('common.loading')}</td></tr></tbody></table></div>
<div class="row mt"><button id="more" type="button" hidden>${L('operator.more')}</button></div>
<p id="msg" class="err" role="status"></p></div>
<div class="card"><h2>${L('operator.bansHeading')}</h2>
<p class="hint">${L('operator.bansHint')}</p>
<div class="table-wrap"><table><thead><tr><th>GitHub</th><th class="opt">ID</th><th class="opt">${L('operator.colSince')}</th><th>${L('operator.colAccount')}</th><th></th></tr></thead>
<tbody id="bans"><tr><td colspan="5" class="muted">${L('common.loading')}</td></tr></tbody></table></div>
<div class="row mt"><button id="more-bans" type="button" hidden>${L('operator.more')}</button></div></div>`;

	const script = `
const T = ${scriptMessages(locale, 'js.operator.')};
const fmt = (s, p) => s.replace(/\\{([a-z][a-zA-Z0-9]*)\\}/g, (m, k) => (k in p ? String(p[k]) : m));
const $ = (id) => document.getElementById(id);
const api = (path, opts = {}) => fetch('/admin/api/operator' + path, { credentials: 'same-origin', ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
let cursor = null;
let first = true;

function cell(text, cls) { const td = document.createElement('td'); if (cls) td.className = cls; td.textContent = text; return td; }

function row(u) {
  const tr = document.createElement('tr');
  const state = cell(u.suspended ? T.suspendedState : T.active, u.suspended ? 'err' : '');
  const action = document.createElement('td');
  const b = document.createElement('button'); b.type = 'button';
  b.textContent = u.suspended ? T.unsuspend : T.suspend; if (!u.suspended) b.className = 'danger';
  b.onclick = async () => {
    if (!u.suspended && !confirm(fmt(T.confirmSuspend, { login: u.login }))) return;
    const res = await api('/users/' + u.id + '/suspension', { method: 'POST', body: JSON.stringify({ suspended: !u.suspended }) });
    const data = await res.json();
    if (!res.ok) { $('msg').textContent = data.error || T.failed; return; }
    u.suspended = data.suspended; tr.replaceWith(row(u));
  };
  action.append(b);
  tr.append(cell(u.login, 'mono'), cell(String(u.id), 'opt mono'), cell(new Date(u.createdAt).toLocaleDateString(), 'opt'),
    cell(String(u.keys)), cell(String(u.today)), cell(String(u.last30Total), 'opt'), state, action);
  return tr;
}

async function load() {
  const res = await api('/users' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''));
  if (res.status === 401) { location.reload(); return; }
  const data = await res.json();
  if (!res.ok) { $('msg').textContent = data.error || T.loadFailed; return; }
  if (first) { $('rows').textContent = ''; first = false; }
  $('seats').textContent = data.seats; $('max').textContent = data.maxUsers;
  for (const u of data.users) $('rows').append(row(u));
  if (!$('rows').children.length) { const tr = document.createElement('tr'); const td = cell(T.noUsers, 'muted'); td.colSpan = 8; tr.append(td); $('rows').append(tr); }
  cursor = data.cursor || null;
  $('more').hidden = !cursor;
}
$('more').onclick = () => load();

let banCursor = null;
let firstBans = true;
function banRow(b) {
  const tr = document.createElement('tr');
  const action = document.createElement('td');
  const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = T.unsuspend;
  btn.onclick = async () => {
    if (!confirm(fmt(T.confirmUnban, { login: b.login || b.id }))) return;
    const res = await api('/users/' + b.id + '/suspension', { method: 'POST', body: JSON.stringify({ suspended: false }) });
    const data = await res.json();
    if (!res.ok) { $('msg').textContent = data.error || T.failed; return; }
    tr.remove();
  };
  action.append(btn);
  tr.append(cell(b.login || T.unknown, 'mono'), cell(String(b.id), 'opt mono'), cell(b.since ? new Date(b.since).toLocaleDateString() : '-', 'opt'),
    cell(b.hasAccount ? T.hasAccount : T.deleted, b.hasAccount ? '' : 'muted'), action);
  return tr;
}
async function loadBans() {
  const res = await api('/banned' + (banCursor ? '?cursor=' + encodeURIComponent(banCursor) : ''));
  if (!res.ok) return;
  const data = await res.json();
  if (firstBans) { $('bans').textContent = ''; firstBans = false; }
  for (const b of data.banned) $('bans').append(banRow(b));
  if (!$('bans').children.length) { const tr = document.createElement('tr'); const td = cell(T.noBans, 'muted'); td.colSpan = 5; tr.append(td); $('bans').append(tr); }
  banCursor = data.cursor || null;
  $('more-bans').hidden = !banCursor;
}
$('more-bans').onclick = () => loadBans();
loadBans().catch(() => {});
load().catch(() => { $('msg').textContent = T.loadFailed; });
`;
	return htmlResponse({ locale, switcher: true, title: t(locale, 'operator.title'), body, script, nav: `<a class="btn" href="/admin">${L('operator.back')}</a>` });
}
