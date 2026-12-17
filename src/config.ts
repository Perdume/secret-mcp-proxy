/** Service limits and operator list, from Worker vars (strings) with defaults. */

export interface ConfigEnv {
	OPERATOR_GITHUB_IDS?: string;
	MIN_GITHUB_ACCOUNT_AGE_DAYS?: string;
	PER_MINUTE_LIMIT?: string;
	DAILY_CALL_LIMIT?: string;
	GLOBAL_DAILY_CALL_LIMIT?: string;
	MAX_USERS?: string;
	MAX_TAGS_PER_USER?: string;
	MCP_DAILY_REQUEST_LIMIT?: string;
	DAILY_WRITE_LIMIT?: string;
	DAILY_REGISTRATION_LIMIT?: string;
	DAILY_CONNECT_LIMIT?: string;
	/** Where to report security problems on /security: an email address or an https:// URL. Falls back to CONTACT; neither hides the section. */
	SECURITY_CONTACT?: string;
	/** Who runs the service, as named on /privacy and /terms (a person's or a business's name). */
	OPERATOR_NAME?: string;
	/** How to reach the operator, on /privacy and /terms: an email address or an https:// URL. */
	CONTACT?: string;
}

export interface Limits {
	minAccountAgeDays: number;
	perMinute: number;
	daily: number;
	globalDaily: number;
	maxUsers: number;
	maxTagsPerUser: number;
	/** MCP requests of any kind (ping, tools/list, calls) per user per UTC day. */
	dailyRequests: number;
	/** Key saves and deletions on /admin plus agent connections (sign-ins), per user per UTC day. */
	dailyWrites: number;
	/** New MCP client registrations, service-wide per UTC day. */
	dailyRegistrations: number;
	/** Consent pages shown to agents starting to connect, service-wide per UTC day (each stores a transaction). */
	dailyConnects: number;
}

export const MAX_DOMAINS_PER_KEY = 10;

function num(raw: string | undefined, fallback: number): number {
	if (raw === undefined || !/^\s*\d+\s*$/.test(raw)) return fallback;
	return Number(raw);
}

export function limits(env: ConfigEnv): Limits {
	return {
		minAccountAgeDays: num(env.MIN_GITHUB_ACCOUNT_AGE_DAYS, 30),
		perMinute: num(env.PER_MINUTE_LIMIT, 30),
		daily: num(env.DAILY_CALL_LIMIT, 500),
		globalDaily: num(env.GLOBAL_DAILY_CALL_LIMIT, 5000),
		maxUsers: num(env.MAX_USERS, 200),
		maxTagsPerUser: num(env.MAX_TAGS_PER_USER, 20),
		dailyRequests: num(env.MCP_DAILY_REQUEST_LIMIT, 2000),
		dailyWrites: num(env.DAILY_WRITE_LIMIT, 100),
		dailyRegistrations: num(env.DAILY_REGISTRATION_LIMIT, 300),
		dailyConnects: num(env.DAILY_CONNECT_LIMIT, 200),
	};
}

export function isOperator(env: ConfigEnv, githubId: number): boolean {
	return (env.OPERATOR_GITHUB_IDS || '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean)
		.includes(String(githubId));
}

/** UTC date, YYYY-MM-DD. */
export function utcDay(now = Date.now()): string {
	return new Date(now).toISOString().slice(0, 10);
}

export type ContactLink = { href: string; text: string };

/** The security contact as a link: SECURITY_CONTACT, else CONTACT, else null. */
export function securityContact(env: ConfigEnv): ContactLink | null {
	return contactLink(env.SECURITY_CONTACT) ?? contactLink(env.CONTACT);
}

/** The operator's name and contact for /privacy and /terms; null where unset or unusable. */
export function operatorDetails(env: ConfigEnv): { name: string | null; contact: ContactLink | null } {
	const name = (env.OPERATOR_NAME || '').trim().slice(0, 100);
	return { name: name || null, contact: contactLink(env.CONTACT) };
}

/** A link for an email address or an https:// URL, or null for anything else. */
function contactLink(value: string | undefined): ContactLink | null {
	const raw = (value || '').trim();
	if (/^[^\s@<>"'()]+@[^\s@<>"'()]+\.[a-z]{2,}$/i.test(raw)) return { href: `mailto:${raw}`, text: raw };
	if (!raw.startsWith('https://')) return null;
	try {
		const url = new URL(raw);
		return { href: url.href, text: url.href };
	} catch {
		return null;
	}
}
