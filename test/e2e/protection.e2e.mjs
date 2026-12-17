// Browser check for key protection: run by hand with `node test/e2e/protection.e2e.mjs`.
// Starts `wrangler dev` on a throwaway local store, seeds one account, signs in with a minted session cookie
// and drives the key manager in Chromium with a virtual passkey authenticator.
// Screenshots go to $E2E_OUT (default: <tmp>/smp-e2e). Exits non-zero on the first failed expectation.

import { spawn, execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = process.env.E2E_OUT || join(tmpdir(), 'smp-e2e');
const STATE = join(OUT, 'state');
const PORT = 8787;
const ORIGIN = `http://localhost:${PORT}`;
const USER = 777;
const COOKIE_SECRET = randomBytes(32).toString('base64url');
const MASTER_KEY = randomBytes(32).toString('base64');
const KEY_VALUE = 'sk-e2e-' + randomBytes(9).toString('hex') + 'WXYZ';
const PASSWORD_1 = 'correct horse battery';
const PASSWORD_2 = 'another long password';

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

let step = 0;
const log = (...a) => console.log(`[e2e]`, ...a);
function check(ok, what) {
	if (!ok) throw new Error(`expectation failed: ${what}`);
	log(`ok - ${what}`);
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');
function sessionCookie() {
	// Same as createSessionCookieValue in src/admin.ts.
	const payload = b64url(JSON.stringify({ id: USER, exp: Math.floor(Date.now() / 1000) + 3600 }));
	const sig = createHmac('sha256', COOKIE_SECRET).update(`session.${payload}`).digest();
	return `${payload}.${b64url(sig)}`;
}

function wrangler(args) {
	return execFileSync('npx', ['wrangler', ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' } });
}

/** Every file under the local store, as one string, to look for values that must never be stored. */
function storeDump() {
	let out = '';
	const walk = (d) => {
		for (const name of readdirSync(d)) {
			const p = join(d, name);
			if (statSync(p).isDirectory()) walk(p);
			else out += readFileSync(p).toString('latin1');
		}
	};
	walk(STATE);
	return out;
}

async function startServer() {
	wrangler(['kv', 'key', 'put', '--local', '--persist-to', STATE, '--binding', 'SECRETS_KV', `user:${USER}`,
		JSON.stringify({ id: USER, login: 'e2e', createdAt: '2020-01-01T00:00:00Z' })]);
	const vars = { COOKIE_SECRET, MASTER_KEY, GITHUB_CLIENT_ID: 'e2e', GITHUB_CLIENT_SECRET: 'e2e' };
	const args = ['wrangler', 'dev', '--port', String(PORT), '--persist-to', STATE];
	for (const [k, v] of Object.entries(vars)) args.push('--var', `${k}:${v}`);
	const proc = spawn('npx', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' }, detached: true });
	let output = '';
	proc.stdout.on('data', (d) => (output += d));
	proc.stderr.on('data', (d) => (output += d));
	for (let i = 0; i < 120; i++) {
		await new Promise((r) => setTimeout(r, 500));
		try {
			const res = await fetch(`${ORIGIN}/`);
			if (res.status < 500) return proc;
		} catch {}
		if (proc.exitCode !== null) break;
	}
	throw new Error(`wrangler dev did not start:\n${output}`);
}

async function main() {
	const server = await startServer();
	const browser = await chromium.launch();
	const failures = [];
	let page;
	try {
		const context = await browser.newContext({ acceptDownloads: true, locale: 'en-US' });
		await context.addCookies([
			// domain + path, not url: Chromium refuses a Secure cookie set for an http:// url.
			{ name: '__Host-admin-session', value: sessionCookie(), domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' },
			{ name: 'lang', value: 'en', domain: 'localhost', path: '/', secure: true, sameSite: 'Lax' },
		]);
		page = await context.newPage();
		page.on('pageerror', (e) => failures.push(`page error: ${e.message}`));
		// Chrome logs every 4xx as a console error; those are checked below as responses instead.
		page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) failures.push(`console error: ${m.text()}`); });
		const refused = [];
		page.on('response', (r) => { if (r.status() >= 400) refused.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
		page.on('dialog', (d) => d.accept());

		const cdp = await context.newCDPSession(page);
		await cdp.send('WebAuthn.enable', { enableUI: false });
		// A virtual authenticator stands for one device (or one passkey manager). Only the one marked present answers.
		// Chrome allows one internal (platform) authenticator, so the second device is a security key.
		const addAuthenticator = async (transport = 'internal') => (await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
			protocol: 'ctap2', ctap2Version: 'ctap2_1', transport, hasResidentKey: true,
			hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true,
		} })).authenticatorId;
		const present = (id, enabled) => cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: id, enabled });
		const credentialsOn = async (id) => (await cdp.send('WebAuthn.getCredentials', { authenticatorId: id })).credentials.length;
		let prf = true;
		let deviceA;
		try {
			deviceA = await addAuthenticator();
		} catch (e) {
			prf = false;
			log(`this Chromium's virtual authenticator has no PRF support (${e.message}); skipping the passkey steps`);
		}

		const body = page.locator('#protection-body');
		const msg = page.locator('#protection-msg');
		const btn = (name) => body.getByRole('button', { name, exact: true });
		const shot = (name) => page.screenshot({ path: join(OUT, `${String(++step).padStart(2, '0')}-${name}.png`), fullPage: true });
		const remembered = () => page.evaluate((id) => localStorage.getItem('smp-key:' + id), USER);
		const methods = () => body.locator('ul > li').allTextContents();
		const clearMsg = () => page.evaluate(() => { document.getElementById('protection-msg').textContent = ''; });
		// The download step has one button: it downloads the file and goes on.
		async function download(as, button) {
			await body.getByText('Not done yet: if you leave now, nothing is saved.').waitFor();
			const [dl] = await Promise.all([page.waitForEvent('download'), btn(button).click()]);
			const path = join(OUT, as);
			await dl.saveAs(path);
			check(dl.suggestedFilename() === 'secret-mcp-proxy-e2e.key', `key file is named secret-mcp-proxy-e2e.key (${as})`);
			return path;
		}
		async function done() {
			await msg.filter({ hasText: 'Done.' }).waitFor();
			await body.getByText('Unlock methods').waitFor();
		}
		async function unlockWithFile(path, rememberIt) {
			if (rememberIt) await body.getByLabel('Remember in this browser').check();
			await body.locator('input[type=file]').setInputFiles(path);
		}
		async function unlockWithPassword(pw) {
			await body.getByLabel('Password', { exact: true }).fill(pw);
			await btn('Unlock with the password').click();
		}

		await page.goto(`${ORIGIN}/admin`);
		await body.getByText('How should your keys be protected?').waitFor();
		await shot('chooser');

		// 1. passkey + password + remember this browser
		const passkeyBox = body.getByLabel('Passkey (recommended)');
		if (prf) check(await passkeyBox.isChecked(), 'passkey is ticked by default');
		else await passkeyBox.setChecked(false).catch(() => {});
		await body.getByLabel('Password', { exact: true }).check();
		await body.getByLabel('Password (12 characters or more)').fill(PASSWORD_1);
		await body.getByLabel('Confirm password').fill(PASSWORD_1);
		await body.getByLabel('Remember this browser').check();
		// The first save fails: the step stays on screen with its button back, to try again.
		let failSave = true;
		await page.route('**/admin/api/protection/enable', (route) => {
			if (!failSave) return route.continue();
			failSave = false;
			return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Saving failed (e2e).' }) });
		});
		await btn('Turn on protection').click();
		await download('key1-unsaved.key', 'Download the key file and turn on protection');
		await msg.filter({ hasText: 'Saving failed (e2e).' }).waitFor();
		check(await btn('Download the key file and turn on protection').isEnabled(), 'after a failed save the button is back');
		const file1 = await download('key1.key', 'Download the key file and turn on protection');
		await msg.filter({ hasText: 'Key protection is on.' }).waitFor();
		let list = await methods();
		check(list.length === (prf ? 3 : 2), `methods listed: ${list.join(' | ')}`);
		check(!!(await remembered()), 'this browser remembers the key file');
		check((await remembered()) === readFileSync(file1, 'utf8').trim(), 'the remembered key is the downloaded file');
		await body.getByText('This browser remembers the key file.').waitFor();
		await shot('enabled');
		await page.reload();
		await body.getByText('Unlock methods').waitFor();
		check((await methods()).length === list.length, 'protection is still on after a reload');

		// 2. save a key and see its last 4 characters
		await page.fill('#tag', 'E2E_KEY');
		await page.fill('#value', KEY_VALUE);
		await page.fill('#domains', 'api.example.com');
		await page.click('#save');
		await page.locator('#rows').getByText('{{E2E_KEY}}').waitFor();
		const row = await page.locator('#rows tr', { hasText: 'E2E_KEY' }).textContent();
		check(row.includes('WXYZ'), 'the saved key shows its last 4 characters');
		check(!row.includes('Saved before protection'), 'a key saved after protection is not marked as saved before it');
		const stored = JSON.parse(wrangler(['kv', 'key', 'get', '--local', '--persist-to', STATE, '--binding', 'SECRETS_KV', `secrets:v2:${USER}`]));
		const entry = stored.E2E_KEY ?? stored.entries?.E2E_KEY ?? Object.values(stored).find((e) => e && e.tag === 'E2E_KEY');
		check(entry && entry.sealed && entry.kp && !entry.ct, 'the stored entry is sealed to the account key pair, with no MASTER_KEY ciphertext');
		await shot('key-saved');

		// 3. add and remove a passkey, unlocking with a passkey
		if (prf) {
			// The same device again: refused, so the passkey already there is not overwritten.
			await btn('Add a passkey').click();
			await btn('Add a passkey').click();
			await body.page().locator('#protection-msg').filter({ hasText: 'already has a passkey' }).waitFor();
			check((await credentialsOn(deviceA)) === 1, 'adding a passkey on the same device keeps the one already there');
			await shot('passkey-same-device');
			await btn('Cancel').click();
			await clearMsg();
			// A second device.
			const deviceB = await addAuthenticator('usb');
			await present(deviceA, false);
			await btn('Add a passkey').click();
			await body.getByLabel('Passkey name (optional)').fill('Second');
			await btn('Add a passkey').click();
			await btn('Unlock with a passkey').waitFor();
			check((await credentialsOn(deviceB)) === 1 && (await credentialsOn(deviceA)) === 1, 'each device holds its own passkey');
			await present(deviceB, false);
			await present(deviceA, true);
			await btn('Unlock with a passkey').click();
			await done();
			list = await methods();
			check(list.some((t) => t.includes('Passkey · Second')), 'the second passkey is listed');
			await shot('passkey-added');
			await clearMsg();
			await body.locator('li', { hasText: 'Passkey · Second' }).getByRole('button', { name: 'Remove' }).click();
			await btn('Unlock with a passkey').click();
			await done();
			list = await methods();
			check(!list.some((t) => t.includes('Second')) && list.length === 3, 'the second passkey is removed');
			await shot('passkey-removed');
		}

		// 4. forget this browser, then unlock with the password, then with the uploaded file
		await btn('Forget this browser').click();
		await body.getByText('This browser remembers the key file.').waitFor({ state: 'detached' });
		await body.getByText('Unlock methods').waitFor();
		check((await remembered()) === null, 'forgetting removes the remembered key');
		await clearMsg();
		await btn('Set or change the password').click();
		await body.getByLabel('Password (12 characters or more)').fill(PASSWORD_2);
		await body.getByLabel('Confirm password').fill(PASSWORD_2);
		await btn('Set or change the password').click();
		await btn('Unlock with the password').waitFor();
		check((await btn('Unlock with the key this browser remembers').count()) === 0, 'a forgotten browser offers no remembered key');
		await body.getByLabel('Password', { exact: true }).fill('wrong password here');
		await btn('Unlock with the password').click();
		await body.locator('.err').filter({ hasText: /./ }).first().waitFor();
		await shot('wrong-password');
		await unlockWithPassword(PASSWORD_1);
		await done();
		await shot('password-changed');
		await clearMsg();
		await btn('Set or change the password').click();
		await body.getByLabel('Password (12 characters or more)').fill(PASSWORD_2);
		await body.getByLabel('Confirm password').fill(PASSWORD_2);
		await btn('Set or change the password').click();
		await unlockWithFile(file1, true);
		await done();
		check((await remembered()) === readFileSync(file1, 'utf8').trim(), 'unlocking with the file and "remember" keeps it in this browser');
		await shot('file-unlock');

		// 5. a new key file while the browser remembers the old one (Review Focus 1)
		await clearMsg();
		await btn('Issue a new key file').click();
		const file2 = await download('key2.key', 'Download the key file and continue');
		await btn('Unlock with the key this browser remembers').click();
		await done();
		check((await remembered()) === readFileSync(file2, 'utf8').trim(), 'issuing a new file here updates the remembered key');
		// Another browser still remembers the old file: same account, old slot.
		await page.evaluate(([id, text]) => localStorage.setItem('smp-key:' + id, text), [USER, readFileSync(file1, 'utf8').trim()]);
		await page.reload();
		await body.getByText('Unlock methods').waitFor();
		check((await body.getByText('This browser remembers the key file.').count()) === 0, 'an old remembered file is not shown as remembered');
		await btn('Set or change the password').click();
		await body.getByLabel('Password (12 characters or more)').fill(PASSWORD_1);
		await body.getByLabel('Confirm password').fill(PASSWORD_1);
		await btn('Set or change the password').click();
		await btn('Unlock with the password').waitFor();
		check((await btn('Unlock with the key this browser remembers').count()) === 0, 'an old remembered file is not offered');
		check((await remembered()) === null, 'an old remembered file is dropped');
		if (prf) check((await btn('Unlock with a passkey').count()) === 1, 'the passkey is offered instead');
		await unlockWithFile(file1, false);
		await body.getByText('That is an old key file.', { exact: false }).waitFor();
		await shot('old-file-refused');
		// Same slot, wrong key (a corrupted or tampered copy): one failed try, then dropped, no loop.
		const slotId = readFileSync(file2, 'utf8').trim().split('.')[2];
		await page.evaluate(([id, text]) => localStorage.setItem('smp-key:' + id, text), [USER, `smp-key-v1.${USER}.${slotId}.${b64url(randomBytes(32))}`]);
		await page.reload();
		await body.getByText('Unlock methods').waitFor();
		await clearMsg();
		await btn('Set or change the password').click();
		await body.getByLabel('Password (12 characters or more)').fill(PASSWORD_1);
		await body.getByLabel('Confirm password').fill(PASSWORD_1);
		await btn('Set or change the password').click();
		let attempts = 0;
		page.on('request', (r) => { if (r.url().endsWith('/admin/api/protection/slots') && r.method() === 'POST') attempts++; });
		await btn('Unlock with the key this browser remembers').click();
		await body.getByText('The key this browser remembered no longer works').waitFor();
		check((await remembered()) === null, 'a remembered key that fails is dropped');
		check((await btn('Unlock with the key this browser remembers').count()) === 0, 'the remembered key is no longer offered');
		await page.waitForTimeout(1000);
		check(attempts === 1, `the remembered key was tried once (${attempts})`);
		await shot('remembered-failed');
		await unlockWithPassword(PASSWORD_2);
		await done();

		// 6. replace the lock, then turn protection off
		await clearMsg();
		await btn('Replace the lock').click();
		const file3 = await download('key3.key', 'Download the key file and continue');
		await unlockWithFile(file2, false);
		await done();
		list = await methods();
		check(list.length === 1 && list[0].startsWith('Key file'), `after replacing the lock only a key file is left: ${list.join(' | ')}`);
		check((await page.locator('#rows tr', { hasText: 'E2E_KEY' }).textContent()).includes('WXYZ'), 'the key is still there after replacing the lock');
		await shot('rotated');
		await clearMsg();
		await btn('Turn off protection').click();
		await unlockWithFile(file3, false);
		await body.getByText('Key protection is off.').waitFor();
		check((await remembered()) === null, 'turning protection off forgets this browser');
		check((await page.locator('#rows tr', { hasText: 'E2E_KEY' }).textContent()).includes('WXYZ'), 'the key is still there after turning protection off');
		await shot('disabled');

		// Nothing that opens the keys was ever stored.
		const dump = storeDump();
		for (const [what, s] of [['the key value', KEY_VALUE], ['password 1', PASSWORD_1], ['password 2', PASSWORD_2]]) check(!dump.includes(s), `${what} is not in the local store`);
		for (const f of [file1, file2, file3]) check(!dump.includes(readFileSync(f, 'utf8').trim().split('.')[3]), `the key in ${f.split('/').pop()} is not in the local store`);

		check(failures.length === 0, `no page errors${failures.length ? ': ' + failures.join('; ') : ''}`);
		// the failed save made above, the wrong password, the wrong remembered key
		const expected = ['503 POST /admin/api/protection/enable', '403 POST /admin/api/protection/slots', '403 POST /admin/api/protection/slots'];
		check(JSON.stringify(refused) === JSON.stringify(expected), `only the expected requests were refused: ${refused.join(', ')}`);
		if (!prf) log('passkey steps skipped: no PRF in this Chromium');
		log(`passed; screenshots in ${OUT}`);
	} catch (e) {
		if (page) await page.screenshot({ path: join(OUT, 'failure.png'), fullPage: true }).catch(() => {});
		if (failures.length) console.error(`[e2e] page errors: ${failures.join('; ')}`);
		throw e;
	} finally {
		await browser.close();
		try { process.kill(-server.pid, 'SIGTERM'); } catch {}
	}
}

main().then(() => process.exit(0), (e) => {
	console.error(`[e2e] FAILED: ${e.stack || e}`);
	writeFileSync(join(OUT, 'failure.txt'), String(e.stack || e));
	process.exit(1);
});
