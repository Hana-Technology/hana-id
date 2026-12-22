// The test inbox at AgentMail, read with one call only: `GET /v0/inboxes/{inbox}/messages`. The key is read-only and
// limited to that inbox; it also reads the inbox's info and an inbox list holding that one inbox (both 200), which
// nothing here needs or calls. A key AgentMail doesn't know answers 403 with only "Forbidden". The list's items carry
// no body, only `preview` (the start of the text part), which holds the code: the issuer's text part is one short
// sentence, a blank line, then the 6 digits alone on a line (apps/email-issuer/src/mail.ts
// `codeMail`). Nothing is sent but the key and the query: no user, project or run detail.

export const AGENTMAIL_API = 'https://api.agentmail.to/v0';
export const AGENTMAIL_HOST = new URL(AGENTMAIL_API).host;

/** One list item, as the provider documents it (only the fields read here). */
export interface InboxMessage {
  message_id: string;
  timestamp: string;
  from: string;
  to: string[];
  subject?: string;
  preview?: string;
  labels?: string[];
}

export type InboxRead =
  | { ok: true; messages: InboxMessage[] }
  | { ok: false; kind: 'key'; status: number }
  | { ok: false; kind: 'quota'; status: number }
  | { ok: false; kind: 'down'; status: number | null };

const READ_TIMEOUT_MS = 10_000;

/**
 * One read of the inbox's newest messages, optionally only those after `after` (the provider's own filter; the
 * caller checks the time again). A 401 or 403 is the key; a 429 a quota; anything else not 200 the service.
 */
export async function readInbox(f: typeof fetch, inbox: string, apiKey: string, opts: { after?: Date; limit: number }): Promise<InboxRead> {
  const q = new URLSearchParams({ limit: String(opts.limit) });
  if (opts.after) q.set('after', opts.after.toISOString());
  let res: Response;
  try {
    res = await f(`${AGENTMAIL_API}/inboxes/${encodeURIComponent(inbox)}/messages?${q.toString()}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, kind: 'down', status: null };
  }
  if (res.status === 401 || res.status === 403) return { ok: false, kind: 'key', status: res.status };
  if (res.status === 429) return { ok: false, kind: 'quota', status: res.status };
  if (res.status !== 200) return { ok: false, kind: 'down', status: res.status };
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, kind: 'down', status: res.status };
  }
  const list = (body as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(list)) return { ok: false, kind: 'down', status: res.status };
  return { ok: true, messages: list.filter(isMessage) };
}

const isMessage = (m: unknown): m is InboxMessage => {
  if (typeof m !== 'object' || m === null) return false;
  const o = m as Record<string, unknown>;
  return typeof o.message_id === 'string' && typeof o.timestamp === 'string' && typeof o.from === 'string' && Array.isArray(o.to);
};

/** The bare address of a `Name <address>` or `address` value, lower case; null when it has none. */
export function addressOf(from: string): string | null {
  const m = /<([^<>\s]+@[^<>\s]+)>\s*$/u.exec(from) ?? /^\s*([^<>\s]+@[^<>\s]+)\s*$/u.exec(from);
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * The issuer's subject for a sign-in code (`purposeText('session')` in apps/email-issuer/src/mail.ts): "Your sign-in
 * code for <app>", or "Your sign-in code" when the app's name can't be shown. Every other purpose (adding an email,
 * linking, removing) has its own subject and is never taken.
 */
export const isSignInSubject = (subject: string | undefined): boolean => subject === 'Your sign-in code' || (subject?.startsWith('Your sign-in code for ') ?? false);

/** The one 6-digit code in a preview, or null when there is none or more than one. */
export function codeIn(preview: string | undefined): string | null {
  if (!preview) return null;
  const all = preview.match(/(?<!\d)\d{6}(?!\d)/gu);
  return all && all.length === 1 ? all[0]! : null;
}

export interface MailCriteria {
  /** The bare sender address (the manifest's `emailIssuer.from`). */
  from: string;
  /** The inbox address: the mail must be addressed to it. */
  inbox: string;
  /** Epoch ms: only mail stamped after this (less the clock allowance) is taken. */
  after: number;
  /** Message ids already in the inbox when the attempt began: never taken. */
  seen: ReadonlySet<string>;
}

/** Clock difference allowed between this machine and the provider's timestamps. */
export const CLOCK_ALLOWANCE_MS = 5_000;

/** The newest message that is a sign-in code mail for this attempt, or null. */
export function pickMail(messages: readonly InboxMessage[], c: MailCriteria): InboxMessage | null {
  const inbox = c.inbox.toLowerCase();
  const from = c.from.toLowerCase();
  let best: { m: InboxMessage; at: number } | null = null;
  for (const m of messages) {
    if (c.seen.has(m.message_id)) continue;
    const at = Date.parse(m.timestamp);
    if (!Number.isFinite(at) || at < c.after - CLOCK_ALLOWANCE_MS) continue;
    if (addressOf(m.from) !== from) continue;
    if (!m.to.some((t) => addressOf(t) === inbox)) continue;
    if (!isSignInSubject(m.subject)) continue;
    if (m.labels?.some((l) => l === 'spam' || l === 'blocked' || l === 'sent')) continue;
    if (!best || at > best.at) best = { m, at };
  }
  return best?.m ?? null;
}
