/**
 * Browser code shared by the key manager and the connect unlock page, as a script string.
 *
 * The browser only ever makes slot keys: 32 random bytes (key file), PBKDF2 output (password) or a passkey's
 * PRF output. It sends a slot key with its slot ID and the server does the rest; no wrapped key is served.
 *
 * Key file: one line `smp-key-v1.<accountId>.<slotId>.<key, base64url>`. "Remember this browser" keeps that
 * line in localStorage under `smp-key:<accountId>`.
 *
 * Written without backticks or `${` so it can sit in this template string.
 */
export const VAULT_SCRIPT = String.raw`
const Vault = (() => {
  const te = new TextEncoder();
  const b64u = (bytes) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const fromB64u = (s) => {
    if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('b64');
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
  const random = (n) => crypto.getRandomValues(new Uint8Array(n));
  const randomKey = () => random(32);
  const newSlotId = () => b64u(random(16));
  const PASSWORD_ITERATIONS = 600000;
  const MIN_PASSWORD = 12;

  const keyFileText = (userId, slotId, key) => 'smp-key-v1.' + userId + '.' + slotId + '.' + b64u(key);
  function parseKeyFile(text) {
    const m = /^smp-key-v1\.(\d+)\.([A-Za-z0-9_-]{16,32})\.([A-Za-z0-9_-]{43})$/.exec(String(text || '').trim());
    if (!m) return null;
    let key;
    try { key = fromB64u(m[3]); } catch { return null; }
    return key.length === 32 ? { userId: Number(m[1]), slotId: m[2], key } : null;
  }
  function download(name, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text + '\n'], { type: 'application/octet-stream' }));
    a.download = name;
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }

  async function passwordKey(password, salt, iterations) {
    if (String(password).length < MIN_PASSWORD) throw new Error('passwordShort');
    const base = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromB64u(salt), iterations }, base, 256));
  }

  const canPasskey = () => !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);
  function prfOut(cred) {
    const r = cred.getClientExtensionResults().prf;
    return r && r.results && r.results.first ? new Uint8Array(r.results.first) : null;
  }
  /** passkeys: [{ credentialId, salt }]. One prompt for all of them; returns which one answered. */
  async function passkeyKey(passkeys) {
    const evalByCredential = {};
    for (const p of passkeys) evalByCredential[p.credentialId] = { first: fromB64u(p.salt) };
    const cred = await navigator.credentials.get({ publicKey: {
      challenge: random(32),
      rpId: location.hostname,
      userVerification: 'required',
      allowCredentials: passkeys.map((p) => ({ type: 'public-key', id: fromB64u(p.credentialId) })),
      extensions: { prf: { evalByCredential } },
    } });
    if (!cred) throw new Error('cancelled');
    const key = prfOut(cred);
    if (!key || key.length !== 32) throw new Error('noPrf');
    return { credentialId: b64u(new Uint8Array(cred.rawId)), key };
  }
  /**
   * exclude: the credential IDs of the account's passkeys. A device that already holds one refuses, rather than
   * replacing it (same account handle) and leaving a slot that nothing opens.
   */
  async function passkeyCreate(login, userId, salt, exclude) {
    let cred;
    try {
      cred = await navigator.credentials.create({ publicKey: {
        rp: { name: 'Secret MCP Proxy', id: location.hostname },
        user: { id: te.encode('smp:' + userId), name: login, displayName: login },
        challenge: random(32),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        excludeCredentials: (exclude || []).map((id) => ({ type: 'public-key', id: fromB64u(id) })),
        extensions: { prf: { eval: { first: fromB64u(salt) } } },
      } });
    } catch (e) {
      if (e && e.name === 'InvalidStateError') throw new Error('passkeyExists');
      throw e;
    }
    if (!cred) throw new Error('cancelled');
    const ext = cred.getClientExtensionResults().prf;
    if (!ext || ext.enabled === false) throw new Error('noPrf');
    const credentialId = b64u(new Uint8Array(cred.rawId));
    // Some authenticators only evaluate PRF on an assertion, not at creation.
    const key = prfOut(cred) || (await passkeyKey([{ credentialId, salt }])).key;
    return { credentialId, key };
  }

  const storeKey = (userId) => 'smp-key:' + userId;
  function remember(userId, slotId, key) { try { localStorage.setItem(storeKey(userId), keyFileText(userId, slotId, key)); } catch {} }
  function remembered(userId) {
    try { const f = parseKeyFile(localStorage.getItem(storeKey(userId))); return f && f.userId === userId ? f : null; } catch { return null; }
  }
  function forget(userId) { try { localStorage.removeItem(storeKey(userId)); } catch {} }

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function button(text, cls, onclick) { const b = el('button', cls, text); b.type = 'button'; b.onclick = onclick; return b; }

  /**
   * The unlock methods an account has, as controls. tryKey({ slotId, key }) answers { ok, error?, wrong?, message? }.
   * auto: try the remembered key once by itself (connect page). A remembered key that no longer opens is dropped.
   */
  function unlockWidget(root, opts) {
    const T = opts.T;
    root.textContent = '';
    const msg = el('p', 'hint');
    msg.setAttribute('role', 'status');
    const say = (text, cls) => { msg.className = cls || 'hint'; msg.textContent = text || ''; };
    const errorText = (e) => {
      const code = e && e.message;
      if (code && T[code]) return T[code];
      if (e && e.name === 'NotAllowedError') return T.cancelled;
      return T.failed;
    };
    let busy = false;
    async function attempt(get, after) {
      if (busy) return null;
      busy = true;
      say(T.unlocking);
      try {
        const k = await get();
        if (!k) { say(''); return null; }
        const r = await opts.tryKey(k);
        if (r.ok) { if (after) after(k); say(r.message || ''); }
        else say(r.error || T.failed, 'err');
        return r;
      } catch (e) {
        say(errorText(e), 'err');
        return null;
      } finally {
        busy = false;
      }
    }
    const slots = opts.slots || [];
    const fileSlot = slots.find((s) => s.kind === 'file');
    const passkeys = slots.filter((s) => s.kind === 'passkey');
    const password = slots.find((s) => s.kind === 'password');
    const box = el('div');

    const rem = remembered(opts.userId);
    if (rem && (!fileSlot || rem.slotId !== fileSlot.id)) forget(opts.userId);
    const usable = rem && fileSlot && rem.slotId === fileSlot.id ? rem : null;
    const dropIfWrong = (r) => { if (r && !r.ok && r.wrong) { forget(opts.userId); say(T.rememberedFailed, 'err'); remBtn.remove(); } };
    const remBtn = button(T.useRemembered, 'primary', async () => dropIfWrong(await attempt(async () => usable)));
    if (usable) { const row = el('div', 'row mt'); row.append(remBtn); box.append(row); }

    if (passkeys.length && canPasskey()) {
      const row = el('div', 'row mt');
      row.append(button(T.usePasskey, usable ? '' : 'primary', () => attempt(async () => {
        const r = await passkeyKey(passkeys);
        const s = passkeys.find((p) => p.credentialId === r.credentialId);
        return s ? { slotId: s.id, key: r.key } : null;
      })));
      box.append(row);
    }
    if (password) {
      const id = 'vault-pw-' + Math.random().toString(36).slice(2);
      const label = el('label', '', T.passwordField);
      label.htmlFor = id;
      const input = el('input');
      input.type = 'password';
      input.id = id;
      input.autocomplete = 'current-password';
      const go = () => attempt(async () => ({ slotId: password.id, key: await passwordKey(input.value, password.salt, password.iterations) }));
      input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
      const row = el('div', 'row');
      row.append(input, button(T.usePassword, '', go));
      box.append(el('div', 'mt'));
      box.lastChild.append(label, row);
    }
    {
      const id = 'vault-file-' + Math.random().toString(36).slice(2);
      const label = el('label', '', T.fileField);
      label.htmlFor = id;
      const input = el('input');
      input.type = 'file';
      input.id = id;
      input.accept = '.key,text/plain';
      const keep = el('input');
      keep.type = 'checkbox';
      const keepLabel = el('label', 'inline');
      keepLabel.append(keep, document.createTextNode(T.rememberHere));
      input.onchange = () => {
        const f = input.files && input.files[0];
        if (!f) return;
        attempt(async () => {
          const parsed = parseKeyFile(await f.text());
          if (!parsed) throw new Error('badFile');
          if (parsed.userId !== opts.userId) throw new Error('otherAccount');
          if (!fileSlot || parsed.slotId !== fileSlot.id) throw new Error('oldFile');
          return { slotId: parsed.slotId, key: parsed.key };
        }, (k) => { if (keep.checked) remember(opts.userId, k.slotId, k.key); });
        input.value = '';
      };
      box.append(el('div', 'mt'));
      box.lastChild.append(label, input, keepLabel);
    }
    root.append(box, msg);
    if (opts.auto && usable) remBtn.onclick();
  }

  return { b64u, fromB64u, randomKey, newSlotId, keyFileText, parseKeyFile, download, passwordKey, PASSWORD_ITERATIONS, MIN_PASSWORD,
    canPasskey, passkeyCreate, passkeyKey, remember, remembered, forget, unlockWidget, el, button };
})();
`;

/** The connect unlock page's script: the widget, posting to /callback/unlock. */
export const CONNECT_UNLOCK_SCRIPT = String.raw`
(() => {
  const root = document.getElementById('unlock');
  const userId = Number(root.dataset.user);
  const slots = JSON.parse(root.dataset.slots);
  const sealed = document.getElementById('sealed').value;
  const area = document.createElement('div');
  root.append(area);
  Vault.unlockWidget(area, { userId, slots, T, auto: true, tryKey: async (k) => {
    const res = await fetch('/callback/unlock', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sealed, slotId: k.slotId, key: Vault.b64u(k.key) }),
    });
    const d = await res.json().catch(() => ({}));
    if (res.ok && d.redirectTo) { location.href = d.redirectTo; return { ok: true, message: T.connected }; }
    return { ok: false, error: d.error, wrong: d.code === 'err.protect.wrongKey' };
  } });
})();
`;
