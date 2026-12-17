/**
 * The MCP endpoint (Streamable HTTP, JSON responses) and the secret-injecting proxy behind its one tool.
 * Authentication happens before this: OAuthProvider only lets requests with a valid access token through.
 */

import { limits, type ConfigEnv } from './config';
import { createRedactor, type Redactor } from './redact';
import { readProtection, type Unlocked } from './protection';
import { approvableHost, loadSecretRules, loadSecrets, type Placement, type SecretRules, type Secrets, type StoreEnv } from './store';
import { globalUsage, userUsage, type Usage } from './usage';

export interface McpEnv extends StoreEnv, ConfigEnv {
	USAGE: DurableObjectNamespace<Usage>;
}

export interface McpUser {
	id: number;
	login: string;
	/** With key protection on: the private key from this agent's grant. */
	vault: Unlocked | null;
}

export const LOCKED_MESSAGE =
	'Key protection is on for this account, and this connection was made before it was turned on or before its lock was replaced. Nothing was sent. ' +
	'Connect this agent again (remove and add the connector), then unlock with your key file, passkey, password or remembered browser.';
export const BROKEN_MESSAGE = "This account's key protection data failed its integrity check. Nothing was sent. Ask the service operator.";

interface ProxyPayload {
	url: string;
	method?: string;
	headers?: Record<string, string>;
	body?: string;
}

interface JsonRpcRequest {
	jsonrpc?: string;
	id?: string | number | null;
	method?: string;
	params?: any;
}

const ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'];
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const RETURNED_RESPONSE_HEADERS = ['content-type', 'location', 'retry-after', 'x-ratelimit-remaining', 'x-ratelimit-reset'];
const MAX_RESPONSE_CHARS = 100_000;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_MCP_REQUEST_BYTES = 2 * 1024 * 1024;
// Headers that steer routing, caching or partial reads. Range would let the agent read a stored key back in
// pieces short enough to slip past redaction; Host and the forwarding headers could reroute an allowed URL.
const FORBIDDEN_HEADERS = new Set(['host', 'forwarded', 'x-real-ip', 'x-original-url', 'x-rewrite-url', 'range', 'if-range', 'connection', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length']);
const FORBIDDEN_HEADER_PREFIXES = ['x-forwarded-', 'proxy-', 'cf-'];
const UPSTREAM_TIMEOUT_MS = 30_000;
const TAG_REGEX = /\{\{([A-Z0-9_]+)\}\}/g;
const HAS_TAG = /\{\{[A-Z0-9_]+\}\}/;
const PRINTABLE_ASCII = /^[\t\x20-\x7e]*$/;

export const SERVER_VERSION = '3.1.0';

class ProxyError extends Error {}

// ---------- proxy ----------

// "api.example.com" matches exactly; "*.example.com" matches any subdomain (not example.com itself).
// The list is the key's own rules plus the hosts its owner approved.
export function domainAllowed(hostname: string, domains: string[]): boolean {
	const host = hostname.toLowerCase();
	return domains.some((d) => {
		const rule = d.toLowerCase();
		if (rule.startsWith('*.')) return host.endsWith(rule.slice(1)) && host.length > rule.length - 1;
		return host === rule;
	});
}

function injectSecrets(input: string, hostname: string, placement: Placement, secrets: Secrets, encode?: (v: string) => string): string {
	return input.replace(TAG_REGEX, (_, tag: string) => {
		const entry = secrets[tag];
		if (!entry) throw new ProxyError(`Tag not registered: {{${tag}}}`);
		if (!domainAllowed(hostname, entry.domains)) {
			throw new ProxyError(`Blocked: {{${tag}}} can't be used with '${hostname}' (allowed: ${entry.domains.join(', ')})`);
		}
		const allowIn = entry.allowIn;
		if (!allowIn.includes(placement)) {
			throw new ProxyError(`Blocked: {{${tag}}} can't go in the ${placement} (allowed places: ${allowIn.join(', ')})`);
		}
		return encode ? encode(entry.value) : entry.value;
	});
}

function tagsIn(text: string): string[] {
	return [...text.matchAll(TAG_REGEX)].map((m) => m[1]);
}

function isForbiddenHeader(name: string): boolean {
	const n = name.toLowerCase();
	return FORBIDDEN_HEADERS.has(n) || FORBIDDEN_HEADER_PREFIXES.some((p) => n.startsWith(p));
}

/** The label to decode a response with: a byte order mark wins, then the Content-Type charset, then UTF-8. */
function charsetOf(res: Response, bytes: Uint8Array): string {
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
	return /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(res.headers.get('content-type') ?? '')?.[1] ?? 'utf-8';
}

/** One character per byte, so key bytes show up as the key whatever the response claims to be. */
function latin1(bytes: Uint8Array): string {
	let out = '';
	for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
	return out;
}

/**
 * Read at most maxBytes of the body, then stop the download, and decode it the way the agent would read it.
 * The response chooses that decoding, so it can turn plain key bytes into characters no masked form matches
 * (ASCII bytes labelled UTF-16, an ISO-2022-JP shift). When it is not UTF-8, the body is also returned read
 * as UTF-8 and byte by byte, for the caller to check for keys before trusting the decoded text.
 */
export async function readCapped(res: Response, maxBytes: number): Promise<{ text: string; cut: boolean; rawViews?: [string, string] }> {
	if (!res.body) return { text: '', cut: false };
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	let cut = false;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		const room = maxBytes - bytes;
		if (value.byteLength >= room) {
			chunks.push(value.subarray(0, room));
			bytes += room;
			// A chunk that exactly fills the cap is cut only if anything follows it.
			cut = value.byteLength > room || !(await reader.read()).done;
			await reader.cancel();
			break;
		}
		chunks.push(value);
		bytes += value.byteLength;
	}
	const all = new Uint8Array(bytes);
	let at = 0;
	for (const c of chunks) (all.set(c, at), (at += c.byteLength));

	let decoder: TextDecoder;
	try {
		decoder = new TextDecoder(charsetOf(res, all));
	} catch {
		decoder = new TextDecoder();
	}
	const text = decoder.decode(all);
	if (decoder.encoding === 'utf-8') return { text, cut };
	return { text, cut, rawViews: [new TextDecoder().decode(all), latin1(all)] };
}

/**
 * Mask first, then cut: a key that straddles the cut is masked whole. Only the part that can reach the
 * output is scanned: the limit plus the longest form a key can take, so anything crossing the cut is seen.
 */
function redactAndTruncate(text: string, redact: Redactor, sent: string): { text: string; truncated: boolean } {
	if (text.length <= MAX_RESPONSE_CHARS) return { text: redact(text, sent), truncated: false };
	return { text: redact(text.slice(0, MAX_RESPONSE_CHARS + redact.longest), sent).slice(0, MAX_RESPONSE_CHARS), truncated: true };
}

/**
 * Everything the agent wrote in its tool call, as one text: what redaction leaves alone when it comes back
 * (see createRedactor). Includes the URL as the URL parser normalises it, which is what an API echoes.
 */
function sentByAgent(args: unknown): string {
	const parts: string[] = [];
	const walk = (v: unknown) => {
		if (typeof v === 'string') parts.push(v);
		else if (Array.isArray(v)) v.forEach(walk);
		else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) (parts.push(k), walk(x));
	};
	walk(args);
	try {
		parts.push(new URL((args as ProxyPayload).url).href);
	} catch {}
	return parts.join('\n');
}

/** Throws a ProxyError when the call is over a limit; called right before the upstream request. */
export type Meter = () => Promise<void>;

/** Puts a host on a key's list of hosts waiting for its owner's approval. */
export type Queue = (tag: string, host: string) => Promise<'added' | 'exists' | 'full'>;

async function executeProxy(payload: ProxyPayload, secrets: Secrets, meter: Meter, redact: Redactor, sent: string, queue: Queue, origin: string) {
	if (!payload || typeof payload.url !== 'string') throw new ProxyError('url is required.');

	// Parse once to learn the host. Tags may only appear in the path/query, never in the host.
	let target: URL;
	try {
		target = new URL(payload.url);
	} catch {
		throw new ProxyError('Invalid URL. Pass a full URL starting with http:// or https://.');
	}
	if (target.protocol !== 'https:' && target.protocol !== 'http:') throw new ProxyError('Blocked: only http:// and https:// URLs can be called.');
	if (target.username || target.password) throw new ProxyError("The URL can't contain user info (user:pass@).");
	const hostname = target.hostname;

	const method = (payload.method || 'GET').toUpperCase();
	if (!ALLOWED_METHODS.includes(method)) throw new ProxyError(`Unsupported method (allowed: ${ALLOWED_METHODS.join(', ')})`);

	const rawHeaders = Object.entries(payload.headers || {}).map(([k, v]) => [k, String(v)] as const);
	for (const [k] of rawHeaders) {
		if (HAS_TAG.test(k)) throw new ProxyError("Tags can't be used in header names.");
		if (isForbiddenHeader(k)) throw new ProxyError(`Blocked: the '${k}' header can't be sent.`);
	}
	const rawBody = payload.body != null && method !== 'GET' && method !== 'HEAD' ? String(payload.body) : undefined;
	if (rawBody !== undefined && new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
		throw new ProxyError('The request body can be at most 1MB.');
	}

	// Nothing after # is sent, so a tag there would count as used without any key going out: a way around
	// the rule that calls without a tag only go to hosts the user's keys may go to.
	const hashAt = payload.url.indexOf('#');
	if (hashAt !== -1 && HAS_TAG.test(payload.url.slice(hashAt))) {
		throw new ProxyError("Blocked: tags can't be used in the URL fragment (after #); it is never sent.");
	}

	// Each tag at most once per request: a second copy in a field the API stores (a message text, a query
	// parameter it echoes) is how a key would be written somewhere the agent can read it back.
	const used = [...tagsIn(payload.url), ...rawHeaders.flatMap(([, v]) => tagsIn(v)), ...(rawBody ? tagsIn(rawBody) : [])];
	const twice = used.find((t, i) => used.indexOf(t) !== i);
	if (twice) throw new ProxyError(`Blocked: {{${twice}}} can be used only once per request.`);

	// A key goes only to hosts its rules name or its owner approved. Any other host gets nothing: every such
	// pair is queued for the owner to approve in the key manager, and the whole call is refused.
	const unapproved = [...new Set(used)].filter((tag) => secrets[tag] && !domainAllowed(hostname, secrets[tag].domains));
	if (unapproved.length) {
		const tags = unapproved.map((t) => `{{${t}}}`).join(', ');
		if (!approvableHost(hostname)) {
			throw new ProxyError(`Blocked: ${tags} can't be sent to '${hostname}'; wildcard, public-suffix and IPv6 hosts can't be approved.`);
		}
		const results = [];
		for (const tag of unapproved) results.push(await queue(tag, hostname));
		const manager = `${origin}/admin`;
		if (results.includes('full')) {
			throw new ProxyError(`Blocked: ${tags} isn't approved for '${hostname}', and the list of hosts waiting for approval is full. Nothing was sent. Ask the user to approve or reject hosts in the key manager (${manager}).`);
		}
		throw new ProxyError(`Blocked: ${tags} isn't approved for '${hostname}' yet. Nothing was sent. Ask the user to approve it in the key manager (${manager}), then call again.`);
	}

	// Without a tag, the request still has to go to a host one of the user's keys may go to.
	if (used.length === 0 && !Object.values(secrets).some((s) => domainAllowed(hostname, s.domains))) {
		throw new ProxyError(`Blocked: '${hostname}' is not a host any of your keys may go to. Calls without a tag only go to those hosts.`);
	}

	// Inject into the raw string (the URL parser would have percent-encoded the braces), then make sure the host did not move.
	const resolvedUrl = injectSecrets(payload.url, hostname, 'url', secrets, encodeURIComponent);
	const finalUrl = new URL(resolvedUrl);
	if (finalUrl.hostname !== hostname || finalUrl.protocol !== target.protocol || finalUrl.port !== target.port) {
		throw new ProxyError('Blocked: the host changed after tag substitution.');
	}

	const headers = new Headers();
	for (const [k, v] of rawHeaders) {
		const value = injectSecrets(v, hostname, 'header', secrets);
		// The runtime logs any non-ASCII header value in full, key included, before sending it. Refuse first,
		// and never put the value in the message.
		if (!PRINTABLE_ASCII.test(value)) throw new ProxyError(`Header values must be printable ASCII (the '${k}' header is not).`);
		headers.set(k, value);
	}
	const body = rawBody !== undefined ? injectSecrets(rawBody, hostname, 'body', secrets) : undefined;

	await meter();

	const res = await fetch(finalUrl.toString(), {
		method,
		headers,
		body,
		// Never follow redirects: the next hop could be another domain, and the already-injected
		// headers/body would go with it. The agent gets the Location and can call again (re-checked).
		redirect: 'manual',
		signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
	});

	const responseHeaders: Record<string, string> = {};
	for (const name of RETURNED_RESPONSE_HEADERS) {
		const v = res.headers.get(name);
		if (v !== null) responseHeaders[name] = redact(v, sent);
	}

	const read: Awaited<ReturnType<typeof readCapped>> = method === 'HEAD' ? { text: '', cut: false } : await readCapped(res, MAX_RESPONSE_BYTES);
	// A key in the raw bytes that the chosen decoding hid: fall back to reading the body as UTF-8, where it is masked.
	const text = read.rawViews?.some((v) => redact(v, sent) !== v) ? read.rawViews[0] : read.text;
	const out = redactAndTruncate(text, redact, sent);
	const truncated = out.truncated || read.cut;

	return {
		status: res.status,
		headers: responseHeaders,
		body: out.text,
		...(truncated ? { truncated: true, note: `The response was long; only the first ${MAX_RESPONSE_CHARS} characters are returned.` } : {}),
		...(res.status >= 300 && res.status < 400 ? { note: 'Redirects are not followed. Call the location again if you need it.' } : {}),
	};
}

// ---------- JSON-RPC ----------

function rpcResult(id: JsonRpcRequest['id'], result: unknown): Response {
	return Response.json({ jsonrpc: '2.0', id, result });
}

function rpcError(id: JsonRpcRequest['id'], code: number, message: string, status = 200): Response {
	return Response.json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, { status });
}

/**
 * One tool per kind of call, so a client can let reads run on their own and ask before changes: Anthropic's
 * connector directory refuses a single tool that takes both safe and unsafe methods. All four share
 * executeProxy; a tool only fixes which methods it sends.
 */
interface ApiTool {
	name: string;
	title: string;
	methods: string[];
	/** Whether the caller picks among `methods` (the first is the default, unless `methodRequired`). */
	pickMethod: boolean;
	methodRequired: boolean;
	withBody: boolean;
	summary: string;
	annotations: { readOnlyHint: boolean; destructiveHint?: boolean; openWorldHint: boolean };
}

export const API_TOOLS: ApiTool[] = [
	{
		name: 'call_api_read',
		title: 'Read from an API (GET, HEAD)',
		methods: ['GET', 'HEAD'],
		pickMethod: true,
		methodRequired: false,
		withBody: false,
		summary: 'Sends a GET (default) or HEAD request to an HTTP(S) API, for reading data. It sends no request body.',
		annotations: { readOnlyHint: true, openWorldHint: true },
	},
	{
		name: 'call_api_create',
		title: 'Send to an API (POST)',
		methods: ['POST'],
		pickMethod: false,
		methodRequired: false,
		withBody: true,
		summary: 'Sends a POST request to an HTTP(S) API, for calls that create something or run an action, such as a chat completion.',
		annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
	},
	{
		name: 'call_api_update',
		title: 'Change data through an API (PUT, PATCH)',
		methods: ['PUT', 'PATCH'],
		pickMethod: true,
		methodRequired: true,
		withBody: true,
		summary: 'Sends a PUT or PATCH request to an HTTP(S) API, for calls that change existing data.',
		annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
	},
	{
		name: 'call_api_delete',
		title: 'Delete data through an API (DELETE)',
		methods: ['DELETE'],
		pickMethod: false,
		methodRequired: false,
		withBody: true,
		summary: 'Sends a DELETE request to an HTTP(S) API, for calls that delete data.',
		annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
	},
];

const toolForMethod = (method: string) => API_TOOLS.find((t) => t.methods.includes(method));

/** What the old single tool's callers get: its name was split by method in 3.0.0. */
const RENAMED_MESSAGE =
	'call_api_with_tag was split by what a call does: call_api_read (GET, HEAD), call_api_create (POST), ' +
	'call_api_update (PUT, PATCH) and call_api_delete (DELETE). Refresh the tool list and use the one for your method.';

/**
 * The same for every user: the connector directory publishes the tool list, and clients keep it from the time
 * they connected. Which keys a user has, and where they may go, comes from list_keys.
 */
function toolDefinitions() {
	const shared =
		' API keys are written as {{TAG}} placeholders: the server puts the real value in only on hosts the key lists or the user approved on the key manager page (/admin), ' +
		'and only in the key\'s allowed places (header, url = path/query, body). A call that would send a key to a new host is not sent, and the host waits for the user\'s approval. ' +
		'Each tag can be used once per request, calls without a tag can only go to hosts the user\'s keys may go to, redirects are not followed, ' +
		'any key that appears in a response is masked as [REDACTED:TAG], and calls are limited per minute and per day. ' +
		'Paths, queries and bodies follow the documentation of the API each key is for, for example the OpenAI API (https://platform.openai.com/docs/api-reference) ' +
		'or the GitHub REST API (https://docs.github.com/rest). ' +
		"The user's keys, and the hosts each may go to, are listed by list_keys.";
	return API_TOOLS.map((t) => {
		const properties: Record<string, unknown> = {
			url: { type: 'string', description: 'The full http(s) URL to call. May contain {{TAG}} in the path or query.' },
		};
		if (t.pickMethod) {
			properties.method = { type: 'string', enum: t.methods, description: t.methodRequired ? t.methods.join(' or ') : `${t.methods.join(' or ')} (default ${t.methods[0]})` };
		}
		properties.headers = { type: 'object', additionalProperties: { type: 'string' }, description: 'For example {"Authorization": "Bearer {{OPENAI_KEY}}"}' };
		if (t.withBody) properties.body = { type: 'string', description: 'The request body (a JSON string, for example)' };
		return {
			name: t.name,
			title: t.title,
			description: t.summary + shared,
			inputSchema: { type: 'object', properties, required: t.methodRequired ? ['url', 'method'] : ['url'] },
			// The directory reads the title from the annotations; clients read the top-level one.
			annotations: { title: t.title, ...t.annotations },
		};
	});
}

/** The method a call through `tool` sends, or why it can't be sent through that tool. */
function methodFor(tool: ApiTool, args: Record<string, unknown>): { method: string } | { error: string } {
	const asked = args.method === undefined || args.method === null ? undefined : String(args.method).toUpperCase();
	if (asked !== undefined && !tool.methods.includes(asked)) {
		const other = toolForMethod(asked);
		return {
			error: other
				? `${tool.name} sends ${tool.methods.join(' or ')}. For ${asked}, use ${other.name}.`
				: `Unsupported method ${asked} (allowed: ${API_TOOLS.flatMap((t) => t.methods).join(', ')}).`,
		};
	}
	if (asked === undefined && tool.methodRequired) return { error: `${tool.name} needs a method: ${tool.methods.join(' or ')}.` };
	if (!tool.withBody && args.body !== undefined && args.body !== null) {
		return { error: `${tool.name} sends no body. To send one, use call_api_create (POST), call_api_update (PUT, PATCH) or call_api_delete (DELETE).` };
	}
	return { method: asked ?? tool.methods[0] };
}

const LIST_KEYS_TOOL = {
	name: 'list_keys',
	title: 'List my keys',
	description:
		"Lists the user's keys as {{TAG}} placeholders, with the hosts each key may go to (listed with the key or approved by the user) " +
		'and the places it may be put (header, url, body). Key values are not part of the list.',
	inputSchema: { type: 'object', properties: {} },
	annotations: { title: 'List my keys', readOnlyHint: true, openWorldHint: false },
};

/** Tags, hosts and places only: no value, no hint of one. */
function listKeys(rules: SecretRules, origin: string) {
	const keys = Object.entries(rules)
		.map(([tag, r]) => ({ tag, hosts: r.domains, places: r.allowIn }))
		.sort((a, b) => a.tag.localeCompare(b.tag));
	const text = keys.length
		? keys.map((k) => `{{${k.tag}}} for ${k.hosts.length ? k.hosts.join(', ') : 'no host yet (each new host waits for approval)'} (places: ${k.places.join(', ')})`).join('\n')
		: `No keys yet. Keys are added on the key manager page: ${origin}/admin`;
	return { content: [{ type: 'text', text }], structuredContent: { keys } };
}

// The same link as the /admin prompt, as a tool: clients that don't surface MCP prompts in their UI
// (claude.ai web, as of 2026-12) can still get it by asking in chat.
const ADMIN_TOOL = {
	name: 'open_key_manager',
	title: 'Open key manager',
	description:
		"Returns the link to Secret MCP Proxy's key manager web page, where keys are added, changed or deleted and new hosts are approved. " +
		'Real key values are entered on that page rather than in the chat.',
	inputSchema: { type: 'object', properties: {} },
	annotations: { title: 'Open key manager', readOnlyHint: true, openWorldHint: false },
};

// ---------- prompts (slash commands in MCP clients) ----------

// Claude Code lists these as /mcp__secret-proxy__admin; claude.ai and Claude Desktop under the "+" menu.
const ADMIN_PROMPT = {
	name: 'admin',
	title: 'Open the key manager',
	description: "Shows the link to Secret MCP Proxy's key manager (/admin), where keys are added, changed and deleted.",
	arguments: [],
};

function adminPromptMessages(origin: string) {
	const url = `${origin}/admin`;
	return [
		{
			role: 'user',
			content: {
				type: 'text',
				text:
					`Secret MCP Proxy key manager: ${url}\n\n` +
					'Show this link so it can be clicked, with a line or two at most: the user signs in with GitHub there to add, change or delete keys, ' +
					"and should enter real key values only on that page, never in this chat. Reply in the user's language. Do nothing else.",
			},
		},
	];
}

async function handleRpc(rpc: JsonRpcRequest, keys: { rules: SecretRules; secrets: Secrets }, origin: string, meter: Meter, queue: Queue): Promise<Response> {
	const { rules, secrets } = keys;
	if (!rpc || typeof rpc !== 'object' || Array.isArray(rpc) || typeof rpc.method !== 'string') {
		return rpcError(null, -32600, 'Invalid Request');
	}

	// Notifications (no id) get no JSON-RPC response; Streamable HTTP answers them with 202.
	if (rpc.id === undefined) return new Response(null, { status: 202 });

	switch (rpc.method) {
		case 'initialize': {
			const requested = rpc.params?.protocolVersion;
			return rpcResult(rpc.id, {
				protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0],
				capabilities: { tools: {}, prompts: {} },
				serverInfo: { name: 'secret-mcp-proxy', version: SERVER_VERSION },
			});
		}
		case 'ping':
			return rpcResult(rpc.id, {});
		case 'tools/list':
			return rpcResult(rpc.id, { tools: [...toolDefinitions(), LIST_KEYS_TOOL, ADMIN_TOOL] });
		case 'prompts/list':
			return rpcResult(rpc.id, { prompts: [ADMIN_PROMPT] });
		case 'prompts/get':
			if (rpc.params?.name !== ADMIN_PROMPT.name) return rpcError(rpc.id, -32602, `Unknown prompt: ${rpc.params?.name}`);
			return rpcResult(rpc.id, { description: ADMIN_PROMPT.description, messages: adminPromptMessages(origin) });
		case 'tools/call': {
			if (rpc.params?.name === LIST_KEYS_TOOL.name) return rpcResult(rpc.id, listKeys(rules, origin));
			if (rpc.params?.name === ADMIN_TOOL.name) {
				const url = `${origin}/admin`;
				return rpcResult(rpc.id, {
					content: [{ type: 'text', text: `Key manager: ${url}\nSign in with GitHub to add, change or delete keys. Enter real key values only on this page, never in the chat.` }],
					structuredContent: { url },
				});
			}
			const tool = API_TOOLS.find((t) => t.name === rpc.params?.name);
			if (!tool) {
				if (rpc.params?.name === 'call_api_with_tag') return rpcError(rpc.id, -32602, RENAMED_MESSAGE);
				return rpcError(rpc.id, -32602, `Unknown tool: ${rpc.params?.name}`);
			}
			const args = rpc.params.arguments && typeof rpc.params.arguments === 'object' ? rpc.params.arguments : {};
			const picked = methodFor(tool, args);
			if ('error' in picked) return rpcResult(rpc.id, { isError: true, content: [{ type: 'text', text: picked.error }] });
			const redact = createRedactor(secrets);
			const sent = sentByAgent(args);
			try {
				const result = await executeProxy({ ...args, method: picked.method }, secrets, meter, redact, sent, queue, origin);
				return rpcResult(rpc.id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
			} catch (err: any) {
				// Network errors can quote the final URL, which may already contain a secret.
				const message = err instanceof ProxyError ? err.message : `Request failed: ${err?.name === 'TimeoutError' ? 'timed out' : err?.message ?? String(err)}`;
				return rpcResult(rpc.id, { isError: true, content: [{ type: 'text', text: redact(message, sent) }] });
			}
		}
		default:
			return rpcError(rpc.id, -32601, `Method not found: ${rpc.method}`);
	}
}

function usageMeter(env: McpEnv, user: McpUser): Meter {
	return async () => {
		const cfg = limits(env);
		const hit = await userUsage(env, user.id).hit(cfg.perMinute, cfg.daily);
		if (!hit.ok) {
			if (hit.reason === 'suspended') throw new ProxyError('This account has been suspended.');
			if (hit.reason === 'minute') throw new ProxyError(`Over the limit of ${cfg.perMinute} calls per minute. Try again in ${hit.retryAfterSec} s.`);
			throw new ProxyError(`Over the limit of ${cfg.daily} calls per day. It resets at midnight UTC (in about ${Math.ceil(hit.retryAfterSec / 3600)} h).`);
		}
		if (!(await globalUsage(env).hitGlobal(cfg.globalDaily)).ok) {
			await userUsage(env, user.id).refund(); // refused calls are not counted
			throw new ProxyError("The service-wide daily call limit has been reached. Try again after midnight UTC.");
		}
	};
}

function targetHost(rpc: JsonRpcRequest): string | undefined {
	try {
		return new URL(rpc?.params?.arguments?.url).hostname;
	} catch {
		return undefined;
	}
}

/** POST /mcp, after OAuthProvider has verified the access token and the account has been checked. */
export async function handleMcp(request: Request, env: McpEnv, user: McpUser): Promise<Response> {
	// No server-initiated SSE stream: GET/DELETE are not offered.
	if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST' } });

	const declared = Number(request.headers.get('Content-Length') ?? 0);
	const raw = declared > MAX_MCP_REQUEST_BYTES ? null : await request.text();
	if (raw === null || raw.length > MAX_MCP_REQUEST_BYTES) return rpcError(null, -32600, 'Request too large (2MB at most).', 413);

	let rpc: JsonRpcRequest;
	try {
		rpc = JSON.parse(raw);
	} catch {
		return rpcError(null, -32700, 'Parse error');
	}
	if (Array.isArray(rpc)) return rpcError(null, -32600, 'Batch requests are not supported');

	// Method, tool/prompt name, user and target host only: never the full URL, headers or body.
	const host = rpc?.method === 'tools/call' ? targetHost(rpc) : undefined;
	console.log(JSON.stringify({ mcp: rpc?.method, name: rpc?.params?.name, user: user.id, ...(host ? { host } : {}), client: request.headers.get('User-Agent')?.slice(0, 80) }));

	// Key values only for the one call that sends them: protected values cost an ECDH each, so nothing else
	// (initialize, ping, the tool list) opens them. list_keys needs tags and rules only.
	const usage = userUsage(env, user.id);
	const callsApi = rpc?.method === 'tools/call' && API_TOOLS.some((t) => t.name === rpc?.params?.name) && rpc.id !== undefined;
	const listsKeys = rpc?.method === 'tools/call' && rpc?.params?.name === LIST_KEYS_TOOL.name && rpc.id !== undefined;
	let rules: SecretRules = {};
	let secrets: Secrets = {};
	try {
		if (callsApi) {
			const protection = await readProtection(env, user.id);
			if (protection.state === 'broken') return rpcResult(rpc.id, { isError: true, content: [{ type: 'text', text: BROKEN_MESSAGE }] });
			if (protection.state === 'on' && user.vault?.keyPairId !== protection.record.keyPairId) {
				return rpcResult(rpc.id, { isError: true, content: [{ type: 'text', text: LOCKED_MESSAGE }] });
			}
			secrets = await loadSecrets(env, user.id, user.vault);
		} else if (listsKeys) {
			rules = await loadSecretRules(env, user.id);
		}
	} catch (err: any) {
		return rpcError(null, -32603, `Server misconfigured: ${err.message}`, 500);
	}

	// The hosts each key's owner approved, beside its stored rules. Read only where they matter.
	if (listsKeys || callsApi) {
		for (const { tag, host } of (await usage.hostPairs()).approved) {
			if (secrets[tag]) secrets[tag] = { ...secrets[tag], domains: [...secrets[tag].domains, host] };
			if (rules[tag]) rules[tag] = { ...rules[tag], domains: [...rules[tag].domains, host] };
		}
	}
	const queue: Queue = (tag, host) => usage.addPending(tag, host);
	return handleRpc(rpc, { rules, secrets }, new URL(request.url).origin, usageMeter(env, user), queue);
}
