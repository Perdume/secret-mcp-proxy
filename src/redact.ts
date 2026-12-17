/**
 * Masking keys in everything the proxy sends back to the agent (response body and headers, error messages).
 *
 * A key can come back whole, encoded (URL, form, JSON, base64 at any byte offset, hex, UTF-16/32 bytes read as
 * UTF-8), in another case,
 * or in pieces (a Range request, a truncated echo). So for every key and each of its encodings, any run of
 * WINDOW or more consecutive characters is masked, case-insensitively. Shorter keys need a full match.
 *
 * One pass per window length over the text, with all keys' windows in one map built once per request, keeps this cheap enough
 * for the Workers CPU budget.
 */

import type { Secrets } from './store';

const WINDOW = 12;
// Encoded pieces shorter than this match ordinary text by chance ("Y2Qx"), so they are not used.
const MIN_FORM_LENGTH = 8;
const BASE = 257;

/** Polynomial hash of s[from, from+len), 32-bit, so a window can be rolled one character at a time. */
function hashOf(s: string, from: number, len: number): number {
	let h = 0;
	for (let i = from; i < from + len; i++) h = (Math.imul(h, BASE) + s.charCodeAt(i)) | 0;
	return h;
}

function power(n: number): number {
	let p = 1;
	for (let i = 0; i < n; i++) p = Math.imul(p, BASE);
	return p;
}

function bytesOf(s: string): Uint8Array {
	return new TextEncoder().encode(s);
}

function toBase64(bytes: Uint8Array): string {
	let bin = '';
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin);
}

/** The forms a key commonly takes in responses, besides the raw value. */
export function secretVariants(value: string): string[] {
	const out = new Set<string>();
	const bytes = bytesOf(value);
	out.add(encodeURIComponent(value));
	out.add(new URLSearchParams({ k: value }).toString().slice(2)); // form encoding: space as +
	const json = JSON.stringify(value).slice(1, -1);
	out.add(json);
	out.add(json.replace(/\//g, '\\/'));
	out.add([...bytes].map((b) => b.toString(16).padStart(2, '0')).join(''));
	for (let pad = 0; pad < 3; pad++) {
		const padded = new Uint8Array(pad + bytes.length);
		padded.fill(0x78, 0, pad);
		padded.set(bytes, pad);
		let b64 = toBase64(padded).replace(/=+$/, '');
		// The first group mixes in the padding bytes, the last one whatever follows the key: keep the middle.
		if (pad > 0) b64 = b64.slice(4, -4);
		else b64 = b64.length > 4 ? b64 : '';
		if (b64.length === 0) continue;
		out.add(b64);
		out.add(b64.replace(/\+/g, '-').replace(/\//g, '_')); // base64url
	}
	// UTF-16 or UTF-32 bytes read as UTF-8 (a wrong or missing charset): a NUL before or after each character.
	for (const nul of ['\0', '\0\0\0']) {
		out.add([...value].map((c) => c + nul).join(''));
		out.add([...value].map((c) => nul + c).join(''));
	}
	out.delete(value);
	return [...out].filter((v) => v.length >= MIN_FORM_LENGTH);
}

/** Lowercase without changing the length, so indexes still line up with the original text. */
function lowerSameLength(s: string): string {
	const lower = s.toLowerCase();
	if (lower.length === s.length) return lower;
	let out = '';
	for (const ch of s) {
		const l = ch.toLowerCase();
		out += l.length === ch.length ? l : ch;
	}
	return out;
}

export type Redactor = ((text: string, sent?: string) => string) & {
	/** Length of the longest form any key takes: how far a key can reach past a cut. */
	longest: number;
};

/**
 * Every window of one length, in an open-addressing hash table over typed arrays: no allocation per
 * window, so building it for 20 long keys stays in the low milliseconds.
 */
class WindowTable {
	readonly mask: number;
	readonly hash: Int32Array;
	readonly form: Int32Array; // form index + 1; 0 = empty slot
	readonly offset: Int32Array;
	constructor(count: number) {
		let size = 16;
		while (size < count * 2) size *= 2;
		this.mask = size - 1;
		this.hash = new Int32Array(size);
		this.form = new Int32Array(size);
		this.offset = new Int32Array(size);
	}
	add(h: number, form: number, offset: number) {
		let i = h & this.mask;
		while (this.form[i] !== 0) i = (i + 1) & this.mask;
		this.hash[i] = h;
		this.form[i] = form + 1;
		this.offset[i] = offset;
	}
}

interface Index {
	forms: string[]; // lowercased key forms
	formTag: number[]; // form -> tag index
	byLength: Map<number, WindowTable>;
}

function buildIndex(tags: string[], secrets: Secrets): Index {
	const forms: string[] = [];
	const formTag: number[] = [];
	tags.forEach((tag, t) => {
		const value = secrets[tag].value;
		for (const v of [value, ...secretVariants(value)]) {
			if (v.length === 0) continue;
			forms.push(lowerSameLength(v));
			formTag.push(t);
		}
	});
	const counts = new Map<number, number>();
	for (const f of forms) {
		const w = Math.min(WINDOW, f.length);
		counts.set(w, (counts.get(w) ?? 0) + f.length - w + 1);
	}
	const byLength = new Map<number, WindowTable>();
	for (const [w, n] of counts) byLength.set(w, new WindowTable(n));
	forms.forEach((lower, f) => {
		const w = Math.min(WINDOW, lower.length);
		const table = byLength.get(w)!;
		const top = power(w - 1);
		let h = hashOf(lower, 0, w);
		for (let i = 0; ; i++) {
			table.add(h, f, i);
			if (i + w >= lower.length) break;
			h = (Math.imul(h - Math.imul(lower.charCodeAt(i), top), BASE) + lower.charCodeAt(i + w)) | 0;
		}
	});
	return { forms, formTag, byLength };
}

function sameAt(text: string, at: number, form: string, from: number, len: number): boolean {
	for (let k = 0; k < len; k++) if (text.charCodeAt(at + k) !== form.charCodeAt(from + k)) return false;
	return true;
}

/** Hashes of every window of the given lengths in `text`, for checking what the agent sent. */
function windowsOf(text: string, lengths: Set<number>): Map<number, Set<number>> {
	const out = new Map<number, Set<number>>();
	for (const w of lengths) {
		const seen = new Set<number>();
		out.set(w, seen);
		if (text.length < w) continue;
		const top = power(w - 1);
		let h = hashOf(text, 0, w);
		for (let i = 0; ; i++) {
			seen.add(h);
			if (i + w >= text.length) break;
			h = (Math.imul(h - Math.imul(text.charCodeAt(i), top), BASE) + text.charCodeAt(i + w)) | 0;
		}
	}
	return out;
}

/**
 * A masker for one request. The window index is built once, here, and reused for every header, the body
 * and any error message.
 *
 * `sent` is what the agent itself put in the request (URL, headers, body, before the tags were replaced).
 * Matches are grouped into runs of overlapping windows; a run whose every window also appears in `sent` is
 * left alone. Otherwise an echoed guess would come back masked only when it is right, and the agent could
 * recover a key with a public prefix one character at a time. A run that holds anything the agent did not
 * send (the real key, echoed by the API) is masked whole, so a right guess next to it changes nothing.
 */
export function createRedactor(secrets: Secrets): Redactor {
	// Longest keys first, so a key that contains another is reported as itself.
	const tags = Object.keys(secrets).sort((a, b) => secrets[b].value.length - secrets[a].value.length);
	let index: Index | undefined;
	const redact = ((text: string, sent = ''): string => {
		if (tags.length === 0 || text.length === 0) return text;
		index ??= buildIndex(tags, secrets);
		const { forms, formTag, byLength } = index;

		const lower = lowerSameLength(text);
		const starts: number[] = [];
		const ends: number[] = [];
		const owners: number[] = [];
		const hashes: number[] = [];
		for (const [w, table] of byLength) {
			if (lower.length < w) continue;
			const top = power(w - 1);
			let h = hashOf(lower, 0, w);
			for (let i = 0; ; i++) {
				for (let slot = h & table.mask; table.form[slot] !== 0; slot = (slot + 1) & table.mask) {
					if (table.hash[slot] !== h) continue;
					const f = table.form[slot] - 1;
					if (sameAt(lower, i, forms[f], table.offset[slot], w)) {
						starts.push(i);
						ends.push(i + w);
						owners.push(formTag[f]);
						hashes.push(h);
						break;
					}
				}
				if (i + w >= lower.length) break;
				h = (Math.imul(h - Math.imul(lower.charCodeAt(i), top), BASE) + lower.charCodeAt(i + w)) | 0;
			}
		}
		if (starts.length === 0) return text;

		// What the agent sent, as window hashes (verified by string below).
		const sentLower = sent ? lowerSameLength(sent) : '';
		const sentWindows = sentLower ? windowsOf(sentLower, new Set(ends.map((e, k) => e - starts[k]))) : undefined;
		const checked = new Map<string, boolean>();
		const wasSent = (k: number) => {
			if (!sentWindows?.get(ends[k] - starts[k])?.has(hashes[k])) return false;
			const piece = lower.slice(starts[k], ends[k]);
			let yes = checked.get(piece);
			if (yes === undefined) checked.set(piece, (yes = sentLower.includes(piece)));
			return yes;
		};

		const order = starts.map((_, k) => k).sort((a, b) => starts[a] - starts[b] || ends[b] - ends[a]);
		let out = '';
		let at = 0;
		for (let r = 0; r < order.length; ) {
			const first = order[r];
			const runStart = starts[first];
			let runEnd = ends[first];
			let owner = owners[first];
			let allSent = wasSent(first);
			for (r++; r < order.length && starts[order[r]] < runEnd; r++) {
				const k = order[r];
				runEnd = Math.max(runEnd, ends[k]);
				owner = Math.min(owner, owners[k]);
				if (allSent && !wasSent(k)) allSent = false;
			}
			if (allSent) continue;
			out += text.slice(at, runStart) + `[REDACTED:${tags[owner]}]`;
			at = runEnd;
		}
		return out + text.slice(at);
	}) as Redactor;
	redact.longest = Math.max(0, ...tags.flatMap((t) => [secrets[t].value, ...secretVariants(secrets[t].value)].map((v) => v.length)));
	return redact;
}

/** One-off masking, for callers with a single text. */
export function redactSecrets(text: string, secrets: Secrets, sent = ''): string {
	return createRedactor(secrets)(text, sent);
}
