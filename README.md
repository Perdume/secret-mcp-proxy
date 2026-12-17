# secret-mcp-proxy

English | [한국어](README.ko.md) | [日本語](README.ja.md) | [简体中文](README.zh.md)

A remote MCP server that lets AI agents call external APIs **without ever seeing your API keys** (Cloudflare Workers).
Anyone with a GitHub account can sign up, register their own keys and connect their own agents.

The AI writes a tag such as `{{OPENAI_KEY}}` where the key would go, and the Worker swaps in the real key when it sends the request. If a key comes back in the response, it is replaced with `[REDACTED:TAG]`. Think of it as a `.env` file whose values the AI never sees and never learns.

A key only goes to **domains you listed or addresses you approved**. You can list domains up front or leave the list empty.

- When the AI tries to send a key to an address it hasn't been sent to before, the key is not sent. The address is put under "Waiting for approval" in the key manager, and the AI gets an error asking it to have you approve it.
- An approved address keeps working from then on. Approving is only possible in the key manager, signed in with GitHub, never with the access token the AI holds.
- So even if a prompt injection points the AI at an attacker's server, the key doesn't leave until you approve that address.

Remaining risk: if you approve an address that shows what it receives to others (a request bin, a paste site), your key is exposed there. Only approve the services you actually meant to use.

The web pages (home, security, consent, key manager, operator) come in English, Korean, Japanese and Simplified Chinese. English is the default; visitors from Korea, Japan, China and Singapore get their country's language (by the country Cloudflare reports, not the browser language; Taiwan, Hong Kong and Macau get English, as there is no Traditional Chinese). Choosing a language from the links at the top is remembered in a `lang` cookie and wins over the country. To add a language, add one dictionary file under `src/i18n/`. The MCP tool descriptions and errors the AI reads are in English.

```
MCP client ──(OAuth token: user A)──▶ Worker ──{{TAG}} → A's real key──▶ API that A allowed
           ◀────────── response (keys redacted) ─────┘
```

## Features

- **MCP tools**
  - `call_api_read` (GET, HEAD), `call_api_create` (POST), `call_api_update` (PUT, PATCH), `call_api_delete` (DELETE): call an HTTP(S) API with `{{TAG}}` in a header (default), the URL (path or query) or the body. One tool per kind of call, so a client can let reads run on their own and ask before changes (each carries `readOnlyHint` or `destructiveHint`)
  - `list_keys`: your keys as `{{TAG}}` with the hosts each may go to and its places (never the values). The tool list itself is the same for everyone, so no one's keys show in a client or a directory listing
  - `open_key_manager`: a link to the key manager
- **MCP prompt** `admin`: `/mcp__secret-proxy__admin` in Claude Code
- **Sign-up and connecting:** OAuth 2.1 ([`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider)). Consent screen, then GitHub sign-in. The first sign-in creates the account (GitHub accounts at least 30 days old only)
- **`/admin`** (users): add, change and delete your keys; key protection (chosen on first visit: a key file always, plus optional passkey, password and "remember this browser"); today's usage; see and disconnect connected agents; delete your account
- **`/admin/operator`** (operators): user list, key counts, usage, suspend and lift. Key values and domains are never shown
- **`/`**: what the service is, how far to trust it (with protection on, even the operator can't open your keys; without it, you have to trust the operator), usage rules
- **`/security`**: security notes for users (what is prevented and what isn't, security test results). Set `SECURITY_CONTACT` (an email address or `https://` URL) to show a place to report security issues; `CONTACT` is used when it is unset
- **`/privacy`, `/terms`**: privacy policy and terms of service (4 languages, the Korean text prevails), written for the Korean Personal Information Protection Act and the GDPR. The operator's name and contact come from `OPERATOR_NAME` and `CONTACT`, and read "not set yet" when empty. If you change what the code collects or keeps, update `src/legal-privacy.ts` too and bump `LEGAL_EFFECTIVE`

## Security design

| Risk | Defense |
|---|---|
| Using another user's key | Keys live in one KV entry per user (`secrets:v2:<GitHub numeric ID>`); a call only ever uses the token owner's keys |
| Sending a key to another domain | A key only goes to listed domains or approved addresses (10 per key in total). An unknown address is blocked and put up for approval (10 per key, 50 per account, kept in a Durable Object so it costs no KV writes). Approval is one exact address at a time, only in the signed-in key manager. Wildcards, top-level suffixes such as `co.uk` and IPv6 addresses are never put up for approval. When listing domains yourself, wildcards over public suffixes anyone can register under (Public Suffix List: `*.com`, `*.co.uk`, `*.workers.dev`, `*.github.io`, …), top-level suffixes such as `co.uk` and IP wildcards are refused. The exact host of a company-run suffix (`httpbin.org`, `github.io`) is allowed, as that host is the company's own site; IPv4 only as exact addresses |
| Abuse as an open proxy | Calls without a tag also only go where that user's keys may go (listed domains and approved addresses); addresses waiting for approval don't count. Beyond that: per-account and service-wide call limits, and operator suspension. Tags in a URL fragment (after `#`) are never sent, so they are refused. For private addresses, see SSRF below |
| Escaping through redirects | `redirect: "manual"`; redirects are not followed |
| Plaintext transport | `http:` is allowed (for internal and development APIs). The key crosses the network in plaintext, so use `https:` whenever you can |
| Writing the key into an API that stores it, then reading it back | Placement defaults to the header only; url and body must be chosen explicitly. Each tag at most once per request |
| Escaping through headers (`Host`, `X-Forwarded-*`, `Range`, …) | Routing and partial-read headers are refused. Header values must be ASCII (the runtime logs non-ASCII header values, key included) |
| A key in the response | The response is decoded by the `Content-Type` charset (or BOM). Redacted: the raw key, URL/form/JSON encodings, base64 (at any offset), hex, UTF-16/32 bytes, case changes and **any part of 12 characters or more**. Redaction happens before truncation (body, response headers, error messages) |
| Guessing a key one character at a time by watching what gets redacted | Characters the AI wrote into the request itself are returned as they are (a right guess and a wrong guess look the same). Any stretch containing the real key is redacted whole. Remaining risk: an API that returns what it received **in a different form** (base64, …) can't be caught. Such calls count toward the limits, and a key restricted to its listed domains can only go to those domains |
| Leak or tampering of the store (KV) | AES-GCM with a per-user key derived from `MASTER_KEY` (HKDF). The AAD binds user, tag, domains and placement, so changing a key's allowed domains in KV, or moving it to another user's entry, makes decryption fail |
| The operator opening keys with the store and secrets (accounts with key protection) | An ECDH P-256 key pair per account. The private key is stored only wrapped under 32-byte keys: a key file (random), a password (PBKDF2-SHA-256, 600,000 iterations, computed in the browser), a passkey (WebAuthn PRF). Those are never stored on the server. Keys are sealed to the public key (ephemeral ECDH → HKDF → AES-GCM, same AAD as above). Only the last 4 characters are encrypted separately under `MASTER_KEY` |
| Agents using a protected account's keys | You unlock once in the browser when connecting; the private key goes into the OAuth grant's props (encrypted by the library with a key from the agent's token; only the token's hash is stored). Agents connected before protection was turned on can't use the keys and are told to connect again |
| Swapping the protection record or protected entries | The protection record and every protected entry carry an HMAC under a key derived from `MASTER_KEY`. A mismatch is never used and is flagged in the key manager |
| Guessing the unlock | 30 attempts per account per day, whatever the method, counted before trying |
| Stealing keys through a hijacked key manager | Key values are never shown again (only the last 4 characters, for keys of 16 characters or more, computed by decrypting when the list is built and never stored in plaintext in KV). Changing a key's domains requires entering the key again |
| Account takeover, re-registered usernames | Accounts are identified by the GitHub numeric ID (the login is for display only) |
| Abuse (call floods, mass sign-ups) | Per account: 30 API calls a minute and 500 a day, 2,000 MCP requests a day (pings included), 100 saves and connections a day. Service-wide: 5,000 API calls a day, 300 new client registrations a day, 200 users, 20 keys per user (4,096 characters each). Endpoints reachable before sign-in: 20 a minute per IP. GitHub accounts younger than 30 days can't sign up |
| Tokens used after suspension or deletion | The account is checked on every MCP request. Suspension is recorded in a Durable Object and applies from the very next call. A suspension record survives account deletion and can be lifted from "Suspension records" on the operator page |
| Signing up again right after deleting | KV can serve a deleted value for up to a minute, so the same GitHub account can't sign in for 2 minutes after deleting its account (checked in the Durable Object before anything is read from KV) |
| Confused deputy (OAuth) | A per-client consent screen before going to GitHub, browser-bound state, GitHub PKCE |
| SSRF | The `global_fetch_strictly_public` compatibility flag keeps requests off private and internal addresses (so keys can't be used with APIs on an internal network; give them a public address, for example with Cloudflare Tunnel) |

**Trusting the operator:** for accounts with protection on, the operator can't open your keys even with everything the server stores and every secret it holds. The keys that unlock them (key file, password, passkey) are stored nowhere on the server. What this can't prevent: an operator who deliberately changes the server code or stored data (keys used or saved after that change), a guessable password, keys saved before protection was turned on (they open from an older copy of the store, and the key manager marks them), and accounts without protection (the Worker must use the real key at call time, so the operator can technically reach it). The home page and `/security` say the same.

## Setup

### 1. GitHub OAuth App

GitHub → Settings → Developer settings → OAuth Apps → New OAuth App

- Homepage URL: `https://<your worker address>`
- Authorization callback URL: `https://<your worker address>/callback` (`/callback/admin` sits under it, so it needs no separate entry)

### 2. Cloudflare

Runs on the free plan (Durable Objects with the SQLite backend).

```sh
npm install
npx wrangler login
npx wrangler kv namespace create secret-mcp-proxy-OAUTH_KV     # put the id in wrangler.jsonc
npx wrangler kv namespace create secret-mcp-proxy-SECRETS_KV   # put the id in wrangler.jsonc
# set vars.OPERATOR_GITHUB_IDS in wrangler.jsonc to your GitHub numeric ID (the id at https://api.github.com/users/<login>)

npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put MASTER_KEY      # node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
npx wrangler secret put COOKIE_SECRET   # node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
npx wrangler deploy                     # the first deploy also applies the Durable Object migration (v1)
```

`MASTER_KEY` can't be read back from Cloudflare. Back it up somewhere else: if it is lost, every user has to enter their keys again.

Limits can be changed as strings under `vars` in `wrangler.jsonc`:
`MIN_GITHUB_ACCOUNT_AGE_DAYS` (30), `PER_MINUTE_LIMIT` (30), `DAILY_CALL_LIMIT` (500), `GLOBAL_DAILY_CALL_LIMIT` (5000), `MAX_USERS` (200), `MAX_TAGS_PER_USER` (20),
`MCP_DAILY_REQUEST_LIMIT` (2000), `DAILY_WRITE_LIMIT` (100), `DAILY_REGISTRATION_LIMIT` (300), `DAILY_CONNECT_LIMIT` (200).
Add `SECURITY_CONTACT` there to show a place to report security issues on `/security`.
Before opening the service to others, set `OPERATOR_NAME` (the operator's name) and `CONTACT` (an email address or `https://` URL): the privacy policy names them as the person responsible and the contact.

On the free plan, KV allows 100,000 reads and 1,000 writes a day, shared by the whole service. A per-minute limit alone would let one account use up a whole day, so there are daily limits too. One MCP request costs 1–2 KV reads (the token, plus the key list for a tool call) and 1–3 Durable Object calls.

What this can't prevent: anyone, signed in or not, hitting `/mcp` with any token costs one KV read to check the token. That is a platform-level matter like the Worker request limit (100,000 a day); if you need to, block it with a WAF rate limiting rule in the Cloudflare dashboard. The KV writes of token refreshes (`/oauth/token`) are only bound by the per-IP per-minute limit.

### Upgrading from the single-user version

The old key store (`secrets:v1`) and `SECRETS_MAP` are no longer read. Register your keys again on `/admin`.
The `ALLOWED_GITHUB_LOGIN` variable has become `OPERATOR_GITHUB_IDS`.

### 3. Connecting

Add `https://<your worker address>/mcp` to your MCP client. The first connection goes through the consent screen and GitHub sign-in.

```sh
claude mcp add --transport http secret-proxy https://<your worker address>/mcp
```

Add keys at `https://<your worker address>/admin`. **Never paste a real key into a conversation with an AI.**

## Development

```sh
npx vitest run        # tests: usage counters, accounts, store, redaction, MCP call rules, key manager and operator pages, the full OAuth flow (GitHub faked)
npx tsc --noEmit
node test/e2e/protection.e2e.mjs   # key protection in a real browser: wrangler dev + Chromium (virtual passkey), run by hand
npm run dev           # needs .dev.vars (see .dev.vars.example; use a separate GitHub OAuth App for localhost)
```

| File | Role |
|---|---|
| `src/index.ts` | Routing, the OAuth flow, rate limits on endpoints reachable before sign-in |
| `src/accounts.ts` | Accounts (sign-up rules, suspension, deletion, listing) |
| `src/store.ts` | Per-user encrypted key store, domain checks |
| `src/vault.ts`, `src/protection.ts`, `src/protection-ops.ts` | Key protection: crypto primitives, the protection record, turning on, changing and turning off |
| `src/connect-unlock.ts` | Unlocking when an agent connects |
| `src/legal.ts`, `src/legal-privacy.ts`, `src/legal-terms.ts` | Privacy policy and terms of service |
| `src/client-vault.ts`, `src/protection-page.ts` | Browser side of key protection and unlocking |
| `src/mcp.ts` | The MCP endpoint and proxy rules |
| `src/redact.ts` | Redacting keys from responses |
| `src/usage.ts` | Durable Object for usage, suspension and the seat count |
| `src/admin.ts`, `src/admin-page.ts` | `/admin` API and page |
| `src/operator.ts` | `/admin/operator` |
| `src/config.ts` | Limits and operator settings |

## License

[Functional Source License 1.1 (FSL-1.1-ALv2)](LICENSE.md). You may read, change and run the code for your own use, but not to offer a commercial service that competes with this one. Each version becomes Apache 2.0 two years after it is published.
