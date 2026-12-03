// The staff Users screen's read path into the email issuer's user directory (D269, D275 as confirmed 2026-11-05;
// docs/batch-c-spec.md "Users and Support ID"): `DirectoryRpc`, a WorkerEntrypoint the issuer exports with no route and
// only the admin Worker binds (`ISSUER`). Every call carries the staff request's Cloudflare Access JWT, which the issuer
// verifies itself (the admin application's AUD, the team domain, the staff list) and records as the actor; every read
// writes its `email_admin_audit` row in the same D1 batch; each staff email gets at most DIRECTORY_READ_LIMIT identities
// back and makes at most DIRECTORY_CALL_LIMIT calls, of which at most DIRECTORY_WIDE_SEARCH_LIMIT wide searches (those that
// look through the whole directory), in any DIRECTORY_READ_WINDOW_MS, and past DIRECTORY_DAILY_ALERT_AFTER in a UTC day the security alias is emailed
// once that day while reads go on (D951). A support reference (`ticket`) is required to open one identity (`get`) and
// for a search that names one (a `sub` filter or a full address, D410); a browsing search (a part of an address,
// provider, app, unverified only, or nothing) takes it optionally. A `get` is audited as `user_view` (the Users detail) or `support_lookup` (the Support ID
// lookup's email join, D399).
//
// Partners never reach any of this: no partner Worker binds the issuer, and no ConsoleRpc, `/v1` or SDK field carries a
// directory value (tests in apps/email-issuer/scripts/test/directory-rpc-source.test.ts and apps/admin's config tests).
import { z } from '@hana-id/env/zod';
import { requestId } from './types.ts';
import type { IssuerStats } from './email-views.ts';

export const DIRECTORY_PROVIDERS = ['email', 'google'] as const;
export type DirectoryProvider = (typeof DIRECTORY_PROVIDERS)[number];

/** The actions of `email_admin_audit` (issuer migration 0003's CHECK list; a migration test compares them). */
export const DIRECTORY_AUDIT_ACTIONS = ['client_proof', 'unlock', 'unsuppress', 'revoke_tickets', 'user_search', 'user_view', 'support_lookup'] as const;
export type DirectoryAuditAction = (typeof DIRECTORY_AUDIT_ACTIONS)[number];

/**
 * The staff directory's read limit (D951, the Tech Lead's decision 2026-12-02; replaced D275's 500 an hour and 2 000 a
 * day): each staff email gets at most DIRECTORY_READ_LIMIT identities back (search rows and opened details) in any
 * DIRECTORY_READ_WINDOW_MS, a sliding window counted in the issuer's RateLimiter; past it the call answers
 * `rate_limited` with `rate` (when to try again), and the limit clears by itself as the oldest reads leave the window.
 * Beside it, at most DIRECTORY_CALL_LIMIT calls (searches, opened details, Support ID lookups' reads, the Users screen's
 * own list) in the same window, whatever they return (D951 after PR 183's review, the Tech Lead 2026-12-02: each call
 * writes an audit row and limiter state, so a loop of tiny calls would otherwise use up the account's free daily D1 and
 * Durable Object writes; 30, not the 60 first proposed, because 60 would let one session write about 69 000 D1 rows a
 * day, docs/decisions.md D951). A refused call writes nothing.
 * And of those calls at most DIRECTORY_WIDE_SEARCH_LIMIT **wide searches** (`isWideDirectorySearch`: a part of an
 * address, a sub without its provider, or a provider, app or unverified filter): no index narrows them, so each reads
 * about twice the directory's rows from D1, and the account's free 5 million rows read a day would otherwise be one
 * session's to spend (D951, the Tech Lead 2026-12-03, option a). An exact address, the plain list and its pages, and
 * opening one identity are index-backed and stay under the call limit only.
 * The UTC day's count never refuses: once it passes DIRECTORY_DAILY_ALERT_AFTER, the staff member's own limiter object
 * in the issuer emails the security alias itself, once per staff member and UTC day, from its alarm, retried until sent
 * (apps/email-issuer/src/directory-alert.ts); the read that passes it is never slowed by the email.
 */
export const DIRECTORY_READ_LIMIT = 300;
export const DIRECTORY_CALL_LIMIT = 30;
export const DIRECTORY_WIDE_SEARCH_LIMIT = 5;
export const DIRECTORY_READ_WINDOW_MS = 5 * 60_000;
export const DIRECTORY_DAILY_ALERT_AFTER = 2000;

export const DIRECTORY_PAGE_DEFAULT = 50;
export const DIRECTORY_PAGE_MAX = 100;
/** An address term shorter than this that isn't a full address is refused (a scan per search, D275). */
export const DIRECTORY_SUBSTRING_MIN = 3;
export const DIRECTORY_AUDIT_PAGE_MAX = 200;

/**
 * A support reference: the issuer's staff routes' rule (apps/email-issuer/src/handlers.ts `SUPPORT_TICKET_RE`): 1–64
 * characters of letters, digits and `._#:-`. Never an address (no `@`).
 */
export const SUPPORT_TICKET_RE = /^[A-Za-z0-9._#:-]{1,64}$/u;

/** The CLI's words for a Google account's unverified claim to an address (scripts/lib/admin-users.ts uses this text). */
export const UNVERIFIED_CLAIM_WARNING = 'UNVERIFIED: this Google account claims the address but Google hasn’t verified it; don’t treat it as the owner';

/** The Access JWT as Cloudflare puts it in `Cf-Access-Jwt-Assertion` (about 1 KB; longer is refused unread). */
const accessJwt = z.string().min(16).max(8192);
const ticket = z.string().regex(SUPPORT_TICKET_RE);
const provider = z.enum(DIRECTORY_PROVIDERS);
/** A sub as on chain: e1.… for email, Google's digits; ≤ 255 (the directory's own bound). */
const sub = z.string().min(1).max(255).regex(/^\S+$/u);
const appId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);
/** An address term: a full address (exact) or a part of one (substring, ≥ 3 characters); never logged or audited. */
const addressTerm = z.string().trim().min(1).max(320);

/**
 * The page cursor: `<claim>:<lastSeenMs>:<provider>:<sub>` of the page's last row, in the search's order (verified rows
 * first, then newest first; `claim` is 1 for a Google account's unverified claim). The sub is the row's own, already
 * on chain; the cursor never holds an address.
 */
export const DIRECTORY_CURSOR_RE = /^[01]:\d{1,16}:(email|google):\S{1,255}$/u;

export const staffCall = z.object({ requestId, accessJwt });

/**
 * Whether a search names one identity, and so needs a support reference as `get` does (D410): a `sub` filter (at most
 * one identity per provider: the address of a known sub, `get` without its ticket otherwise) or a full address (an
 * exact match: the subs and history of a known address). A part of an address, a provider, an app or "unverified only"
 * browse and stay ticketless (D392), bounded by the read limit and audited with the term's keyed hash.
 */
export const searchNamesIdentity = (s: { sub?: string | undefined; q?: string | undefined }): boolean => s.sub !== undefined || (s.q !== undefined && isFullAddress(s.q));

/** The refusal's words, the same at the admin BFF and the issuer. */
export const SEARCH_TICKET_REQUIRED = 'A support reference (ticket) is required to search by sub or by a full address';

export const directorySearchInput = staffCall
  .extend({
    ticket: ticket.optional(),
    q: addressTerm.optional(),
    provider: provider.optional(),
    appId: appId.optional(),
    sub: sub.optional(),
    unverifiedOnly: z.boolean().optional(),
    cursor: z.string().regex(DIRECTORY_CURSOR_RE).optional(),
    limit: z.number().int().min(1).max(DIRECTORY_PAGE_MAX).optional(),
  })
  .strict()
  .refine((v) => v.ticket !== undefined || !searchNamesIdentity(v), { message: SEARCH_TICKET_REQUIRED, path: ['ticket'] });

/**
 * Why one identity is opened, which names its audit row: `user_view` (the Users detail, the default) or
 * `support_lookup` (the Support ID lookup's email join, D399: the identity of a match the console's `support.lookup`
 * row recorded under the same request ID and ticket).
 */
export const DIRECTORY_GET_PURPOSES = ['user_view', 'support_lookup'] as const;
export type DirectoryGetPurpose = (typeof DIRECTORY_GET_PURPOSES)[number];

export const directoryGetInput = staffCall.extend({ ticket, provider, sub, purpose: z.enum(DIRECTORY_GET_PURPOSES).optional() }).strict();

/** Rows after `id` oldest first (the feed-like walk), or before `before` newest first (the audit screen): one of the two. */
export const directoryAuditInput = staffCall
  .extend({
    id: z.number().int().min(0).optional(),
    before: z.number().int().min(1).optional(),
    staff: z.string().email().max(254).optional(),
    action: z.enum(DIRECTORY_AUDIT_ACTIONS).optional(),
    limit: z.number().int().min(1).max(DIRECTORY_AUDIT_PAGE_MAX),
  })
  .strict()
  .refine((v) => (v.id === undefined) !== (v.before === undefined), { message: 'Give id or before, exactly one' });

export type DirectorySearchInput = z.infer<typeof directorySearchInput>;
export type DirectoryGetInput = z.infer<typeof directoryGetInput>;
export type DirectoryAuditInput = z.infer<typeof directoryAuditInput>;

/** One identity of the directory (`user_emails`), as staff see it. */
export interface DirectoryUserRow {
  provider: DirectoryProvider;
  /** As on chain. */
  sub: string;
  /** Personal data: staff only, never logged, never in an audit row. */
  email: string;
  emailVerified: boolean;
  /** Google-hosted (D158); null for email. */
  hosted: boolean | null;
  /** A Google account's claim to an address Google hasn't verified (CLI `unverifiedClaim`): never the owner. */
  unverifiedClaim: boolean;
  /** When the issuer saw the identity (writes are best effort, so a lost one leaves a gap). */
  firstSeenMs: number;
  lastSeenMs: number;
  appCount: number;
}

/** One app the identity logged in to (`user_email_apps`). */
export interface DirectoryUserApp {
  appId: string;
  scopeId: string;
  firstSeenMs: number;
  lastSeenMs: number;
}

/** One `email_admin_audit` row: the staff email, the ticket and `detail`, never an end user's address. */
export interface DirectoryAuditRow {
  id: number;
  atMs: number;
  staff: string;
  action: string;
  ticket: string | null;
  scopeId: string | null;
  actionNonce: number | null;
  jti: string | null;
  subject: string | null;
  detail: unknown;
}

export const DIRECTORY_CODES = ['bad_request', 'not_found', 'rate_limited', 'internal', 'unauthenticated', 'not_staff', 'access_unavailable'] as const;
export type DirectoryCode = (typeof DIRECTORY_CODES)[number];

/**
 * A read-limit refusal (D951): which limit (`records`, the identities read, or `calls`, the look-ups made; absent from
 * an issuer before the call limit: `records`), that limit, its window, and when a call fits again (when both are full,
 * the later of the two).
 */
export interface DirectoryRateRefusal {
  limit: number;
  windowMs: number;
  retryAfterMs: number;
  /**
   * Which limit refused (absent from an issuer before the call limit): `wide` only when the record and call limits
   * still have room, so a narrow look-up (a full address, opening a user) would pass; `retryAfterMs` is when this call
   * fits all of them.
   */
  kind?: 'records' | 'calls' | 'wide';
}

/** The staff member's own reads (the admin console's Your account page, D951): counts only, no user data. */
export interface DirectoryReadCount {
  recent: { count: number; limit: number; windowMs: number; retryAfterMs: number | null };
  /** The look-ups in the same window (D951's call limit); absent from an issuer before it. */
  calls?: { count: number; limit: number; windowMs: number; retryAfterMs: number | null };
  /** The wide searches in the same window (D951's wide-search limit); absent from an issuer before it. */
  wide?: { count: number; limit: number; windowMs: number; retryAfterMs: number | null };
  today: { day: string; count: number; alertAfter: number; alerted: boolean };
}

export type DirectoryFail = { ok: false; code: DirectoryCode; error?: string; rate?: DirectoryRateRefusal };
export type DirectoryAnswer<T extends object> = Promise<({ ok: true } & T) | DirectoryFail>;

export const directoryReadCountInput = staffCall.strict();

/** The issuer's entrypoint as the admin Worker calls it over `ISSUER` (apps/email-issuer/src/directory-rpc.ts). */
export interface DirectoryRpcClient {
  search(c: unknown): DirectoryAnswer<{ users: DirectoryUserRow[]; next?: string }>;
  get(c: unknown): DirectoryAnswer<{ user: DirectoryUserRow; apps: DirectoryUserApp[] }>;
  /** The staff member's own read counts (D951): no user data, no audit row, nothing counted. */
  readCount(c: unknown): DirectoryAnswer<DirectoryReadCount>;
  auditSince(c: unknown): DirectoryAnswer<{ rows: DirectoryAuditRow[] }>;
  /** The System status page's probe (D425): the issuer's build and its D1, no user data, no audit row. */
  health(c: unknown): DirectoryAnswer<{ build: string | null; db: { ok: boolean; latencyMs: number } }>;
  /** The admin's Email issuer page (batch 9, D446): counts only (no personal data, no audit row, not counted). */
  issuerStats(c: unknown): DirectoryAnswer<IssuerStats>;
}

/** A full address (an exact, indexed match) as opposed to a part of one (a substring scan). */
export const isFullAddress = (term: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(term.trim());

/**
 * Which index of `user_emails` a directory search reads through (D951, option a), or `null` when none narrows it:
 * - `address`: a full address, with any filters (the `email` index; at most a few rows per address);
 * - `identity`: a sub with its provider (the primary key);
 * - `list`: no address, sub or filter, every page (the `last_seen_ms` index, read in order and stopped at the page).
 * The issuer pins the index in the SQL for each (`INDEXED BY`), so the planner can't fall back to a scan and a missing
 * index fails the read rather than scanning. Everything else (a part of an address, a sub alone, a provider, app or
 * unverified filter without a full address) has no index: a **wide** (broad) search.
 */
export type DirectorySearchShape = 'address' | 'identity' | 'list';
export const directorySearchShape = (s: { q?: string | undefined; sub?: string | undefined; provider?: string | undefined; appId?: string | undefined; unverifiedOnly?: boolean | undefined }): DirectorySearchShape | null => {
  if (s.q !== undefined) return isFullAddress(s.q) ? 'address' : null;
  if (s.sub !== undefined) return s.provider !== undefined ? 'identity' : null;
  return s.provider === undefined && s.appId === undefined && s.unverifiedOnly !== true ? 'list' : null;
};

/**
 * Whether a directory search is **wide** (D951, option a): no index narrows it (`directorySearchShape` is null), so D1
 * reads about the whole table for the page and again for the audit row's count (measured:
 * apps/email-issuer/test/directory-rpc.test.ts, "what each kind of search reads"). Every page of one counts.
 */
export const isWideDirectorySearch = (s: Parameters<typeof directorySearchShape>[0]): boolean => directorySearchShape(s) === null;
