/**
 * The key protection card of the key manager: the first-time chooser, the "off" line and the settings.
 * Its script runs after the manager's own (it uses $, api, fmt and load from there) and after VAULT_SCRIPT.
 */

import type { Account } from './accounts';
import { escapeHtml } from './escape';
import { th, type Locale } from './i18n';

export function protectionCard(locale: Locale, account: Account): string {
	return `<div class="card" id="protection" data-user="${account.id}" data-login="${escapeHtml(account.login)}"><h2>${th(locale, 'protect.heading')}</h2>
<p class="hint">${th(locale, 'protect.intro')}</p>
<div id="protection-body"><p class="muted">${th(locale, 'common.loading')}</p></div>
<p id="protection-msg" class="hint" role="status"></p></div>`;
}

/** Expects TP (js.protect.*) and TV (js.vault.*) message objects. Written without backticks or `${`. */
export const PROTECTION_SCRIPT = String.raw`
(() => {
  const card = $('protection');
  const userId = Number(card.dataset.user);
  const login = card.dataset.login;
  const body = $('protection-body');
  const msg = $('protection-msg');
  const { el, button } = Vault;
  const say = (text, cls) => { msg.className = cls || 'hint'; msg.textContent = text || ''; };
  const errText = (e) => {
    const code = e && e.message;
    if (code && TP[code]) return TP[code];
    if (code && TV[code]) return TV[code];
    if (e && e.name === 'NotAllowedError') return TV.cancelled;
    return TV.failed;
  };
  const call = async (path, method, payload) => {
    const res = await api('/protection' + path, { method, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data, error: data.error };
  };
  const fileName = () => 'secret-mcp-proxy-' + login + '.key';
  const salt16 = () => Vault.b64u(crypto.getRandomValues(new Uint8Array(16)));
  const newFileSlot = () => ({ id: Vault.newSlotId(), key: Vault.randomKey() });
  const fileBody = (f) => ({ id: f.id, kind: 'file', key: Vault.b64u(f.key) });

  function checkbox(text, hint, checked) {
    const wrap = el('div', 'mt');
    const label = el('label', 'inline');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = !!checked;
    label.append(box, document.createTextNode(text));
    wrap.append(label);
    if (hint) wrap.append(el('p', 'hint', hint));
    return { wrap, box };
  }
  function passwordFields() {
    const wrap = el('div', 'mt');
    const id = 'pp-' + Math.random().toString(36).slice(2);
    const a = el('input'); a.type = 'password'; a.autocomplete = 'new-password'; a.id = id;
    const b = el('input'); b.type = 'password'; b.autocomplete = 'new-password'; b.id = id + 'c';
    const la = el('label', '', TP.passwordLabel); la.htmlFor = a.id;
    const lb = el('label', '', TP.passwordConfirm); lb.htmlFor = b.id;
    wrap.append(la, a, lb, b);
    return { wrap, value() {
      if (a.value.length < Vault.MIN_PASSWORD) throw new Error('passwordShort');
      if (a.value !== b.value) throw new Error('passwordMismatch');
      return a.value;
    } };
  }
  async function passwordSlot(password) {
    const salt = salt16();
    const key = await Vault.passwordKey(password, salt, Vault.PASSWORD_ITERATIONS);
    return { id: Vault.newSlotId(), kind: 'password', key: Vault.b64u(key), salt, iterations: Vault.PASSWORD_ITERATIONS };
  }
  async function passkeySlot(label, existing) {
    const salt = salt16();
    const made = await Vault.passkeyCreate(login, userId, salt, (existing || []).filter((x) => x.kind === 'passkey').map((x) => x.credentialId));
    return { id: Vault.newSlotId(), kind: 'passkey', key: Vault.b64u(made.key), salt, credentialId: made.credentialId, ...(label ? { label } : {}) };
  }
  function cancelRow() {
    const row = el('div', 'row mt');
    row.append(button(TP.cancel, '', () => { say(''); render(); }));
    return row;
  }

  async function render() {
    const r = await call('', 'GET');
    if (!r.ok) { say(r.error || TV.failed, 'err'); return; }
    body.textContent = '';
    const s = r.data;
    if (s.state === 'unset') return chooser(true);
    if (s.state === 'none') return offLine();
    if (s.state === 'broken') { body.append(el('p', 'warn', TP.brokenState)); return; }
    return settings(s);
  }

  async function afterChange(doneText, withPreNotice) {
    let pre = false;
    if (withPreNotice) {
      const keys = await api('/secrets').then((r) => r.json()).catch(() => ({ secrets: [] }));
      pre = (keys.secrets || []).some((k) => k.preProtection);
    }
    await render();
    say(doneText + (pre ? ' ' + TP.preNotice : ''));
    load();
  }

  function offLine() {
    body.append(el('p', '', TP.noneState));
    const row = el('div', 'row');
    row.append(button(TP.turnOn, 'primary', () => { body.textContent = ''; say(''); chooser(false); }));
    body.append(row);
  }

  // Nothing is saved before the key file is downloaded, so one button downloads it and goes on.
  // It comes back only if the step fails and stays on screen, to try again.
  function downloadStep(file, label, onContinue) {
    body.textContent = '';
    body.append(el('p', 'warn', TP.notSaved), el('p', '', TP.downloadText));
    const row = el('div', 'row mt');
    const go = button(label, 'primary', async () => {
      go.disabled = true;
      Vault.download(fileName(), Vault.keyFileText(userId, file.id, file.key));
      try { await onContinue(); } finally { if (go.isConnected) go.disabled = false; }
    });
    row.append(go);
    body.append(row, cancelRow());
  }

  function chooser(withNone) {
    body.append(el('h3', '', TP.chooseTitle), el('p', 'hint', TP.chooseIntro));
    const pk = checkbox(TP.optPasskey, TP.optPasskeyHint, Vault.canPasskey());
    if (!Vault.canPasskey()) { pk.box.disabled = true; pk.wrap.append(el('p', 'hint', TV.noPasskey)); }
    const pw = checkbox(TP.optPassword, TP.optPasswordHint, false);
    const fields = passwordFields();
    fields.wrap.hidden = true;
    pw.box.onchange = () => { fields.wrap.hidden = !pw.box.checked; };
    pw.wrap.append(fields.wrap);
    const rem = checkbox(TP.optRemember, TP.optRememberHint, false);
    body.append(pk.wrap, pw.wrap, rem.wrap, el('p', 'hint', TP.fileAlways));
    const row = el('div', 'row mt');
    const on = button(TP.turnOn, 'primary', async () => {
      say('');
      let password = null;
      try { if (pw.box.checked) password = fields.value(); } catch (e) { say(errText(e), 'err'); return; }
      on.disabled = true;
      try {
        const file = newFileSlot();
        const slots = [fileBody(file)];
        // The passkey first: creating one needs the click that started this.
        if (pk.box.checked) slots.push(await passkeySlot(''));
        if (password !== null) { say(TP.working); slots.push(await passwordSlot(password)); }
        say('');
        downloadStep(file, TP.downloadAndEnable, async () => {
          say(TP.working);
          const r = await call('/enable', 'POST', { slots });
          if (!r.ok) { say(r.error || TV.failed, 'err'); return; }
          if (rem.box.checked) Vault.remember(userId, file.id, file.key);
          await afterChange(TP.enabled, true);
        });
      } catch (e) {
        say(errText(e), 'err');
        on.disabled = false;
      }
    });
    row.append(on);
    body.append(row);
    if (withNone) {
      const none = el('div', 'mt');
      none.append(el('p', 'hint', TP.noneHint), button(TP.noneButton, '', async () => {
        const r = await call('/none', 'POST', {});
        if (!r.ok) { say(r.error || TV.failed, 'err'); return; }
        say('');
        render();
      }));
      body.append(none);
    }
  }

  // Asks for an unlock, then runs action({ slotId, key }) with it.
  function withUnlock(s, action, after) {
    body.textContent = '';
    body.append(el('p', '', TP.unlockFirst));
    const area = el('div');
    body.append(area, cancelRow());
    Vault.unlockWidget(area, { userId, slots: s.slots, T: TV, auto: false, tryKey: async (k) => {
      const r = await action({ slotId: k.slotId, key: Vault.b64u(k.key) });
      if (!r.ok) return { ok: false, error: r.error, wrong: r.status === 403 };
      if (after) after(r);
      await afterChange(TP.done, false);
      return { ok: true };
    } });
  }

  function settings(s) {
    body.append(el('p', '', fmt(TP.onState, { since: new Date(s.since).toLocaleDateString() })));
    body.append(el('h3', '', TP.methods));
    const list = el('ul');
    for (const slot of s.slots) {
      const li = el('li');
      const name = slot.kind === 'file' ? TP.kindFile : slot.kind === 'password' ? TP.kindPassword : TP.kindPasskey + (slot.label ? ' · ' + slot.label : '');
      li.append(document.createTextNode(name + ' (' + new Date(slot.createdAt).toLocaleDateString() + ') '));
      if (slot.kind !== 'file') {
        li.append(button(TP.remove, 'danger', () => {
          if (confirm(TP.confirmRemove)) withUnlock(s, (unlock) => call('/slots/' + encodeURIComponent(slot.id), 'DELETE', { unlock }));
        }));
      }
      list.append(li);
    }
    body.append(list);

    const fileSlot = s.slots.find((x) => x.kind === 'file');
    const rem = Vault.remembered(userId);
    if (rem && fileSlot && rem.slotId === fileSlot.id) {
      const p = el('p', 'hint', TP.rememberedHere + ' ');
      p.append(button(TP.forget, '', () => { Vault.forget(userId); render(); }));
      body.append(p);
    }
    const keepRemembered = (file) => { if (Vault.remembered(userId)) Vault.remember(userId, file.id, file.key); };

    const row = el('div', 'row mt');
    if (Vault.canPasskey()) row.append(button(TP.addPasskey, '', () => addPasskey(s)));
    row.append(button(TP.setPassword, '', () => setPassword(s)), button(TP.newFile, '', () => {
      const file = newFileSlot();
      downloadStep(file, TP.downloadAndContinue, () => withUnlock(s, (unlock) => call('/slots', 'POST', { unlock, slot: fileBody(file) }), () => keepRemembered(file)));
      body.insertBefore(el('p', 'hint', TP.newFileHint), body.firstChild);
    }));
    body.append(row, el('p', 'hint', TP.leakHint));
    const row2 = el('div', 'row mt');
    row2.append(
      button(TP.rotate, '', () => {
        if (!confirm(TP.confirmRotate)) return;
        const file = newFileSlot();
        downloadStep(file, TP.downloadAndContinue, () => withUnlock(s, (unlock) => call('/rotate', 'POST', { unlock, file: fileBody(file) }), () => keepRemembered(file)));
      }),
      button(TP.disable, 'danger', () => {
        if (confirm(TP.confirmDisable)) withUnlock(s, (unlock) => call('/disable', 'POST', { unlock }), () => Vault.forget(userId));
      }),
    );
    body.append(row2, el('p', 'hint', TP.rotateHint));
  }

  function addPasskey(s) {
    body.textContent = '';
    const id = 'pkn-' + Math.random().toString(36).slice(2);
    const label = el('label', '', TP.passkeyName);
    label.htmlFor = id;
    const name = el('input');
    name.type = 'text';
    name.id = id;
    name.maxLength = 64;
    const row = el('div', 'row mt');
    const go = button(TP.addPasskey, 'primary', async () => {
      go.disabled = true;
      try {
        const slot = await passkeySlot(name.value.trim(), s.slots);
        withUnlock(s, (unlock) => call('/slots', 'POST', { unlock, slot }));
      } catch (e) {
        say(errText(e), 'err');
        go.disabled = false;
      }
    });
    row.append(go);
    body.append(label, name, row, cancelRow());
  }

  function setPassword(s) {
    body.textContent = '';
    const fields = passwordFields();
    const row = el('div', 'row mt');
    const go = button(TP.setPassword, 'primary', async () => {
      let password;
      try { password = fields.value(); } catch (e) { say(errText(e), 'err'); return; }
      go.disabled = true;
      say(TP.working);
      const slot = await passwordSlot(password);
      say('');
      withUnlock(s, (unlock) => call('/slots', 'POST', { unlock, slot }));
    });
    row.append(go);
    body.append(el('p', 'hint', TP.optPasswordHint), fields.wrap, row, cancelRow());
  }

  render().catch(() => say(TV.failed, 'err'));
})();
`;
