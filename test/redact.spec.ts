import { describe, expect, it } from 'vitest';
import { createRedactor, redactSecrets, secretVariants } from '../src/redact';
import type { Secrets } from '../src/store';

const K = 'sk-live/ABCdef1234567890+xyz';
const secrets: Secrets = { T: { value: K, domains: ['a.test'], allowIn: ['header'] } };

const b64 = (s: string) => {
	let bin = '';
	for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
	return btoa(bin);
};
const hex = (s: string) => [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** True when any 12-character run of the key or of one of its encodings is still in the text. */
function leaks(text: string, value: string): boolean {
	const lower = text.toLowerCase();
	for (const v of [value, ...secretVariants(value)]) {
		const w = Math.min(12, v.length);
		for (let i = 0; i + w <= v.length; i++) if (lower.includes(v.slice(i, i + w).toLowerCase())) return true;
	}
	return false;
}

describe('redactSecrets', () => {
	const forms: Record<string, string> = {
		raw: K,
		uri: encodeURIComponent(K),
		uriLower: encodeURIComponent(K).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()),
		form: new URLSearchParams({ k: K }).toString().slice(2),
		jsonSlash: JSON.stringify(K).slice(1, -1).replace(/\//g, '\\/'),
		base64: b64(K),
		base64Offset1: b64('x' + K),
		base64Offset2: b64('xx' + K),
		hex: hex(K),
		upper: K.toUpperCase(),
	};
	for (const [name, form] of Object.entries(forms)) {
		it(`masks the ${name} form`, () => {
			const out = redactSecrets(`before ${form} after`, secrets);
			expect(out).toContain('[REDACTED:T]');
			expect(leaks(out, K)).toBe(false);
			expect(out.startsWith('before ')).toBe(true);
			expect(out.endsWith(' after')).toBe(true);
		});
	}

	it('masks partial copies of 12+ characters', () => {
		for (const part of [K.slice(0, 14), K.slice(10), K.slice(5, 17)]) {
			const out = redactSecrets(`x ${part} y`, secrets);
			expect(out, part).toBe('x [REDACTED:T] y');
		}
	});

	it('masks short keys only on a full match', () => {
		const short: Secrets = { S: { value: 'abcdefgh', domains: ['a.test'], allowIn: ['header'] } };
		expect(redactSecrets('xxabcdefghxx', short)).toBe('xx[REDACTED:S]xx');
		expect(redactSecrets('the abcdefg alphabet', short)).toBe('the abcdefg alphabet');
	});

	it('does not mask unrelated text with short pieces of a short key', () => {
		const short: Secrets = { S: { value: 'abcd1234', domains: ['a.test'], allowIn: ['header'] } };
		expect(secretVariants('abcd1234').every((v) => v.length >= 8)).toBe(true);
		expect(redactSecrets('Hello YWJj and MTIz world, Y2Qx YmNkMT', short)).toBe('Hello YWJj and MTIz world, Y2Qx YmNkMT');
		expect(redactSecrets('k=abcd1234 b64=YWJjZDEyMzQ', short)).toBe('k=[REDACTED:S] b64=[REDACTED:S]');
	});

	it('leaves unrelated text alone', () => {
		const text = 'sk-live/ and 1234567890 and nothing else, ünïcödé İstanbul';
		expect(redactSecrets(text, secrets)).toBe(text);
	});

	it('keeps positions right around characters whose lowercase is longer', () => {
		expect(redactSecrets(`İİİ${K}İ`, secrets)).toBe('İİİ[REDACTED:T]İ');
	});

	it('masks every tag in one text', () => {
		const two: Secrets = { ...secrets, U: { value: 'another-secret-value-42', domains: ['a.test'], allowIn: ['header'] } };
		expect(redactSecrets(`${K} / another-secret-value-42`, two)).toBe('[REDACTED:T] / [REDACTED:U]');
	});
});

// Masking a guess only when it is right would tell the agent which guess was right: an oracle that
// recovers a key with a public prefix one character at a time. Text the agent sent itself is left alone.
describe('createRedactor with the agent\'s own request', () => {
	const KEY = 'sk-ant-api03-q7Zp2xKw9LmN';
	const own: Secrets = { K: { value: KEY, domains: ['a.test'], allowIn: ['header'] } };
	const redact = createRedactor(own);
	const right = KEY.slice(0, 14);
	const wrong = KEY.slice(0, 13) + '!';

	it('returns an echoed guess unchanged, right or wrong', () => {
		expect(redact(`nope ${right} x`, `nope ${right} x`)).toBe(`nope ${right} x`);
		expect(redact(`nope ${wrong} x`, `nope ${wrong} x`)).toBe(`nope ${wrong} x`);
		expect(redact(`nope ${right.toUpperCase()} x`, `NOPE ${right.toUpperCase()} X`)).toBe(`nope ${right.toUpperCase()} x`);
	});

	it('still masks the whole real key when the agent sent a piece of it', () => {
		expect(redact(`echo ${KEY}`, KEY.slice(0, 12))).toBe('echo [REDACTED:K]');
		expect(redact(`echo ${KEY}`, KEY.slice(0, KEY.length - 1))).toBe('echo [REDACTED:K]');
	});

	it('gives the same answer for a right and a wrong guess placed next to the real key', () => {
		expect(redact(`${right}${KEY}`, `${right}{{K}}`)).toBe(`${right}[REDACTED:K]`);
		expect(redact(`${wrong}${KEY}`, `${wrong}{{K}}`)).toBe(`${wrong}[REDACTED:K]`);
	});

	it('masks the key when the agent sent nothing', () => {
		expect(redact(`a ${KEY} b`)).toBe('a [REDACTED:K] b');
	});
});

describe('keys read as UTF-8 from UTF-16 or UTF-32 bytes', () => {
	const key = 'sk-test-Qm7vX2pL9wR4tY8nB3kD6fH1jZ5cA0eG';
	const r = createRedactor({ K: { value: key, domains: ['a.test'], allowIn: ['header'] } });
	for (const [name, nul] of [['UTF-16', 1], ['UTF-32', 3]] as const) {
		it(`masks the ${name} forms, little- and big-endian`, () => {
			const le = [...key].map((c) => c + '\0'.repeat(nul)).join('');
			const be = [...key].map((c) => '\0'.repeat(nul) + c).join('');
			for (const form of [le, be]) {
				const out = r(`x ${form} y`);
				expect(out.replace(/\0/g, '')).not.toContain(key.slice(0, 12));
				expect(out).toContain('[REDACTED:K]');
			}
		});
	}
});
