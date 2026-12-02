// The staff Users screen's BFF routes (D275 as confirmed 2026-11-05, batch C8b; docs/batch-c-spec.md "Users and
// Support ID" → "Users screen"). POST only, so no address, sub or code lands in a URL or a log line.
//
//   POST /api/users/search  the email issuer's directory (`ISSUER` → DirectoryRpc.search): address (a full address
//                           exactly, else a ≥ 3-character substring), provider, app, sub, unverified only; keyset pages.
//                           A support reference (`ticket`) is required when the search names one identity (a sub or a
//                           full address: console-core `searchNamesIdentity`, refused here before any call and again by
//                           the issuer; D410), optional when it browses. Then, once the issuer answered, the page's
//                           Hana Home names (D714) in one AdminRpc.profileNames call (a page holds at most
//                           SEARCH_PAGE_MAX rows here, so one call names them all): two RPCs in all, under D380's
//                           limits without a budget. A failed name read leaves the list up, its rows without `name`
//                           and the answer marked `namesError`.
//   POST /api/users/find    the wallet directory (`API` → AdminRpc.findUsers): a wallet address, User ID (`u1_…`),
//                           internal id (`hu_…`) or Support ID (`HANA-XXXX-XXXX`); identities with their subs, wallets
//                           and ids, no address (the Support ID lookup with activity is C15). Every query names one user,
//                           so the ticket is required and the console's audit row (`users.find`, org-less: the id or
//                           wallet address as its target, the query's kind and the ticket; a sub is refused, so never
//                           one) is written first: no row, no read (D410, as D396).
//   POST /api/users/get     one identity, the ticket required: its directory row and apps (DirectoryRpc.get, audited
//                           by the issuer), the app names (AdminRpc.appNames), the wallet directory's users holding it
//                           (AdminRpc.findUsers by provider and sub: User ID, Support ID, internal id, wallets; D310,
//                           D346), the identity's Hana Home name (AdminRpc.profileNames, D714: whatever the user
//                           shared; `nameError` and no `name` when it couldn't be read), and per scope the on-chain
//                           path read live (`get_identity`, `get_account`, with the block height; a failed read is
//                           "chain unavailable", never a guessed path).
//   GET  /api/me/directory-reads  the signed-in staff member's own read counts (DirectoryRpc.readCount, D951): records
//                           read in the last 5 minutes against the limit, and today's against the daily alert. Counts
//                           only, never anyone else's; not counted, not audited.
//
// The issuer checks the staff member itself from the request's Access JWT (passed as it came; this Worker verified it
// too), writes the audit row, and keeps the per-staff read limit (D951): past 300 records in 5 minutes it answers
// `rate_limited` with `rate`, which this Worker answers 429 with `retryAt` (no email: the limit clears by itself).
// The read that takes the staff member's UTC day past 2 000 records comes back with `dailyAlert`: this Worker emails
// the security alias (`directory_daily`) and, once every message was accepted, tells the issuer (`dailyAlertSent`), so
// it is sent once per staff member and day (a failed send is handed out again by a later read). A detail's outbound
// calls come out of one D380 budget (40 calls, at most 30 RPCs), so the page never passes the plan's subrequest limit:
// what doesn't fit is marked "not read".
import { ACCESS_JWT_HEADER } from '@hana-id/oidc';
import {
  type AppNameView,
  DIRECTORY_PAGE_MAX,
  DIRECTORY_READ_LIMIT,
  DIRECTORY_READ_WINDOW_MS,
  type DirectoryDailyAlert,
  type DirectoryFail,
  type DirectoryUserApp,
  type DirectoryUserRow,
  PROFILE_NAMES_MAX,
  type ProfileNameRow,
  type ProfileNameView,
  SEARCH_TICKET_REQUIRED,
  type StaffUser,
  UNVERIFIED_CLAIM_WARNING,
  formatSupportId,
  parseUserSearch,
  searchNamesIdentity,
} from '@hana-id/console-core';
import { directoryDailyAlert } from './email/ledger-messages.ts';
import { outbound } from './email/sender.ts';
import type { Env } from './env.ts';
import { mailLabel } from './env.ts';
import { type ErrorCode, errorResponse, json } from './http.ts';
import { errorName, log } from './log.ts';
import { Budget, metered, recipients, sendToAll } from './mail.ts';
import { type ChainAccount, type ChainIdentity, getAccount, getIdentity } from './near.ts';
import type { RouteCtx } from './routes.ts';
import { staffCtx } from './rpc.ts';

/** Scopes whose on-chain standing one detail reads (two NEAR calls each at most). */
export const DETAIL_CHAIN_SCOPES_MAX = 8;
/** Apps whose name, org and environment one detail looks up (one AdminRpc.appNames call). */
export const DETAIL_APP_NAMES_MAX = 50;

const PROVIDERS = new Set(['email', 'google']);

/** The most rows one directory page has here: one AdminRpc.profileNames call names them all (D714). */
export const SEARCH_PAGE_MAX = Math.min(DIRECTORY_PAGE_MAX, PROFILE_NAMES_MAX);

const identityKey = (provider: string, sub: string): string => `${provider}\u0000${sub}`;
const namePart = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/**
 * AdminRpc.profileNames' answer by identity, each name exactly its two parts (D714); or the code it failed with (the
 * call's own, `upstream_unavailable` for a thrown call, `not_read` when the page's call budget had none left).
 */
async function profileNames(api: Env['API'], ctx: ReturnType<typeof staffCtx>, identities: { provider: string; sub: string }[]): Promise<{ ok: true; names: Map<string, ProfileNameView> } | { ok: false; code: string }> {
  try {
    const r = await api.profileNames({ ...ctx, identities });
    if (!r.ok) return { ok: false, code: r.code };
    const names = new Map<string, ProfileNameView>();
    for (const n of r.names as ProfileNameRow[]) {
      const givenName = namePart(n.givenName);
      const familyName = namePart(n.familyName);
      if (givenName !== null || familyName !== null) names.set(identityKey(n.provider, n.sub), { givenName, familyName });
    }
    return { ok: true, names };
  } catch (err) {
    return { ok: false, code: err instanceof Error && err.name === 'OutOfBudget' ? 'not_read' : 'upstream_unavailable' };
  }
}

/** The ticket rule of the issuer's staff routes (console-core SUPPORT_TICKET_RE): checked again by the issuer. */
const TICKET_RE = /^[A-Za-z0-9._#:-]{1,64}$/u;

/** The staff call's identity for the issuer: the Access JWT exactly as Cloudflare put it on this request. */
export const staffCall = (c: RouteCtx) => ({ requestId: c.staff.requestId, accessJwt: c.request.headers.get(ACCESS_JWT_HEADER) ?? '' });

const pick = (b: Record<string, unknown>, ...keys: string[]): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (b[k] !== undefined && b[k] !== '' && b[k] !== null) out[k] = b[k];
  return out;
};

/** "14:05 UTC": the time a read fits again, as the console shows times (UTC). */
/** HH:MM UTC, rounded up to the minute: never a time at which reads are still paused. */
const utcClock = (ms: number): string => `${new Date(Math.ceil(ms / 60_000) * 60_000).toISOString().slice(11, 16)} UTC`;

/**
 * The read-limit refusal's words (D951): what happened and when to try again, in plain words. The SPA shows the same
 * from `retryAt`.
 */
export function readLimitMessage(r: { limit: number; windowMs: number }, retryAt: number): string {
  return `You’ve read ${r.limit} user records in the last ${Math.round(r.windowMs / 60_000)} minutes, the most allowed. Try again at ${utcClock(retryAt)}.`;
}

/** The issuer's refusal as this BFF's answer. */
async function directoryFailure(c: RouteCtx, route: string, f: DirectoryFail): Promise<Response> {
  log({ event: 'bff', route, requestId: c.staff.requestId, outcome: 'rejected', code: f.code });
  switch (f.code) {
    case 'unauthenticated':
    case 'not_staff':
      log({ event: 'directory_refused', route, requestId: c.staff.requestId, outcome: 'error', code: f.code }, 'error');
      return errorResponse('directory_refused');
    case 'access_unavailable':
      return errorResponse('directory_unavailable', 'The email issuer could not check the staff identity (its admin Access config or the Access certs)');
    case 'rate_limited': {
      // The 5-minute limit (D951): no email, it clears by itself. An issuer from before D951 answers `budget` instead
      // (its caps last up to a day): its own words, Retry-After a minute and no `retryAt`, so the screen names no time.
      const rate = f.rate;
      if (!rate) return errorResponse('rate_limited', f.error, { 'retry-after': '60' });
      const retryMs = Math.max(1000, rate.retryAfterMs);
      const retryAt = Date.now() + retryMs;
      return errorResponse('rate_limited', readLimitMessage(rate, retryAt), { 'retry-after': String(Math.ceil(retryMs / 1000)) }, { retryAt });
    }
    default:
      return errorResponse(f.code as ErrorCode, f.error);
  }
}

/**
 * `directory_daily` to the security alias (D951): the staff member passed the day's alert number. Sent once per staff
 * member and UTC day: the issuer hands the alert to one read, and stops once this Worker confirms every message was
 * accepted (`dailyAlertSent`); a send that failed is handed out again by a later read after 10 minutes. Never fails the
 * read it came with.
 */
export async function dailyAlert(c: RouteCtx, a: DirectoryDailyAlert): Promise<void> {
  const now = Date.now();
  const to = recipients(c.env.SECURITY_ALIAS);
  try {
    const r = await sendToAll(
      outbound.email(c.env),
      new Budget(to.length, 0),
      to,
      directoryDailyAlert(
        { env: c.env.ENV_NAME, consoleOrigin: c.env.CONSOLE_ORIGIN, label: mailLabel(c.env) },
        { staff: c.staff.actor.email, day: a.day, count: a.count, alertAfter: a.alertAfter, limit: DIRECTORY_READ_LIMIT, windowMinutes: Math.round(DIRECTORY_READ_WINDOW_MS / 60_000), at: now },
      ),
      `directory_daily:${c.env.ENV_NAME}:${c.staff.actor.email}:${a.day}`,
    );
    log({ event: 'directory_daily_alert', requestId: c.staff.requestId, outcome: r.allAccepted ? 'ok' : 'error', sent: r.sent, failed: r.failed }, r.allAccepted ? 'warn' : 'error');
    if (!r.allAccepted || !c.env.ISSUER) return;
    const ack = await c.env.ISSUER.dailyAlertSent({ ...staffCall(c), day: a.day });
    if (!ack.ok) log({ event: 'directory_daily_alert', requestId: c.staff.requestId, outcome: 'error', code: ack.code }, 'error');
  } catch (err) {
    log({ event: 'directory_daily_alert', requestId: c.staff.requestId, outcome: 'error', error: errorName(err) }, 'error');
  }
}

/** GET /api/me/directory-reads: the staff member's own read counts (D951), for the Your account page. Counts nothing. */
export async function directoryReadsRoute(c: RouteCtx): Promise<Response> {
  const route = 'GET /api/me/directory-reads';
  if (!c.env.ISSUER) return unavailable(c, route);
  let r;
  try {
    r = await c.env.ISSUER.readCount(staffCall(c));
  } catch (err) {
    return unavailable(c, route, err);
  }
  if (!r.ok) return directoryFailure(c, route, r);
  const now = Date.now();
  return json(200, {
    recent: { count: r.recent.count, limit: r.recent.limit, windowMs: r.recent.windowMs, retryAt: r.recent.retryAfterMs === null ? null : now + r.recent.retryAfterMs },
    today: r.today,
  });
}

const unavailable = (c: RouteCtx, route: string, err?: unknown): Response => {
  log({ event: 'bff', route, requestId: c.staff.requestId, outcome: 'error', code: 'directory_unavailable', ...(err ? { error: errorName(err) } : {}) }, 'error');
  return errorResponse('directory_unavailable');
};

/** POST /api/users/search */
export async function usersSearchRoute(c: RouteCtx): Promise<Response> {
  const route = 'POST /api/users/search';
  // At most SEARCH_PAGE_MAX rows (the issuer's default page when none is asked), so one names call covers the page.
  const limit = typeof c.body.limit === 'number' ? Math.min(c.body.limit, SEARCH_PAGE_MAX) : c.body.limit === undefined ? SEARCH_PAGE_MAX : c.body.limit;
  const filters = pick(c.body, 'ticket', 'q', 'provider', 'appId', 'sub', 'cursor');
  const input = { ...staffCall(c), ...filters, ...(c.body.unverifiedOnly === true ? { unverifiedOnly: true } : {}), ...(limit !== undefined ? { limit } : {}) };
  // A search that names one identity is a targeted read, ticketed as `get` (D410): refused before any call. (A sub or
  // term of the wrong type is named here too; the issuer refuses its form.)
  const named = searchNamesIdentity({ sub: filters.sub === undefined ? undefined : String(filters.sub), q: typeof filters.q === 'string' ? filters.q : undefined });
  if (named && (typeof filters.ticket !== 'string' || !TICKET_RE.test(filters.ticket))) return errorResponse('bad_request', SEARCH_TICKET_REQUIRED);
  if (!c.env.ISSUER) return unavailable(c, route);
  let r;
  try {
    r = await c.env.ISSUER.search(input);
  } catch (err) {
    return unavailable(c, route, err);
  }
  if (!r.ok) return directoryFailure(c, route, r);
  if (r.dailyAlert) await dailyAlert(c, r.dailyAlert);
  // The page's Hana Home names (D714), one call for every row (the identities are the issuer's own rows: no new read
  // of the directory, so nothing more counts against the staff member's read limit).
  const identities = [...new Map(r.users.map((u) => [identityKey(u.provider, u.sub), { provider: u.provider, sub: u.sub }])).values()];
  const names = identities.length === 0 ? null : identities.length > PROFILE_NAMES_MAX ? ({ ok: false, code: 'not_read' } as const) : await profileNames(c.env.API, staffCtx(c.staff), identities);
  if (names && !names.ok) log({ event: 'profile_names', route, requestId: c.staff.requestId, outcome: 'error', code: names.code }, 'warn');
  const users = r.users.map((u) => (names && !names.ok ? u : { ...u, name: names?.names.get(identityKey(u.provider, u.sub)) ?? null }));
  log({ event: 'bff', route, requestId: c.staff.requestId, outcome: 'ok', count: r.users.length });
  return json(200, { users, ...(r.next ? { next: r.next } : {}), unverifiedWarning: UNVERIFIED_CLAIM_WARNING, ...(names && !names.ok ? { namesError: names.code } : {}) });
}

/** POST /api/users/find: the wallet directory by wallet address, User ID, internal id or Support ID; ticketed, audited first. */
export async function usersFindRoute(c: RouteCtx): Promise<Response> {
  const route = 'POST /api/users/find';
  const { query, ticket } = c.body;
  // A sub is the directory search's (`sub` filter, ticketed there); here only the forms that name one wallet-directory user.
  const s = typeof query === 'string' ? parseUserSearch(query, { staff: true }) : null;
  // `email` is a partner's search only (D411); parseUserSearch never gives it to staff.
  if (!s || s.kind === 'sub' || s.kind === 'email') return errorResponse('bad_request', 'query: a wallet address (G…, 0x… or a 64-hex NEAR account), User ID (u1_…), internal id (hu_…) or Support ID (HANA-XXXX-XXXX); search a sub in the directory');
  if (typeof ticket !== 'string' || !TICKET_RE.test(ticket)) return errorResponse('bad_request', 'A support reference (ticket: 1–64 letters, digits or ._#:-) is required to find a user');
  const target = s.kind === 'address' ? s.address : s.kind === 'userId' ? s.userId : s.kind === 'internalId' ? s.internalId : formatSupportId(s.code);
  const ctx = staffCtx(c.staff);
  // The audit row first, as the Support ID lookup's (D396): no row, no read (D410).
  try {
    const a = await c.env.CONSOLE.recordStaffAction({ ...ctx, action: 'users.find', target, details: { by: s.kind === 'address' ? s.chain : s.kind, ticket } });
    if (!a.ok) {
      log({ event: 'audit_failed', route, requestId: c.staff.requestId, code: a.code }, 'error');
      return errorResponse(a.code === 'bad_request' ? 'bad_request' : 'internal', a.code === 'bad_request' ? a.error : 'The find could not be recorded, so nothing was read');
    }
  } catch (err) {
    log({ event: 'audit_failed', route, requestId: c.staff.requestId, code: 'upstream_unavailable', error: errorName(err) }, 'error');
    return errorResponse('upstream_unavailable', 'The find could not be recorded, so nothing was read');
  }
  let r;
  try {
    r = await c.env.API.findUsers({ ...ctx, query: target });
  } catch (err) {
    log({ event: 'bff', route, requestId: c.staff.requestId, outcome: 'error', code: 'upstream_unavailable', error: errorName(err) }, 'error');
    return errorResponse('upstream_unavailable');
  }
  if (!r.ok) return errorResponse(r.code, r.error);
  log({ event: 'bff', route, requestId: c.staff.requestId, outcome: 'ok', count: r.users.length });
  return json(200, { users: r.users });
}

// ---- the detail ----

export const ownPath = (scopeId: string, provider: string, sub: string): string => `${scopeId}#${provider}#${sub}#0`;

/** An account as the page shows it: members by key, with the sub where the wallet directory knows it. */
export type StandingAccount = ChainAccount & { members: (ChainAccount['members'][number] & { sub: string | null })[] };

export type ChainStanding =
  | {
      scopeId: string;
      ok: true;
      blockHeight: number | null;
      status: ChainIdentity['status'];
      opened: boolean;
      identityKey: string;
      /** The path this identity's logins open: its own for `own`, the root's for `member` (and `pending`, from `effectiveAtMs`). */
      path: string;
      root: { provider: string; sub: string } | null;
      effectiveAtMs: number | null;
      /** The account (root and members), or null when in none. */
      account: StandingAccount | null;
      /** In an account, but its members weren't read (the page's call budget ran out, or the read failed). */
      accountUnread?: 'not_read' | 'chain_unavailable';
    }
  | { scopeId: string; ok: false; reason: 'chain_unavailable' | 'not_read' };

/** One scope's standing, read live; never a guessed path. `subOf` names a member's sub where the wallet directory has it. */
async function standing(env: Env, budget: Budget, scopeId: string, provider: string, sub: string, subOf: (key: string) => string | null): Promise<ChainStanding> {
  if (!budget.fits(1)) return { scopeId, ok: false, reason: 'not_read' };
  budget.take();
  let id: Awaited<ReturnType<typeof getIdentity>>;
  try {
    id = await getIdentity(env.NEAR_RPC, env.SIGNER_ACCOUNT, scopeId, provider, sub);
  } catch {
    return { scopeId, ok: false, reason: 'chain_unavailable' };
  }
  const i = id.identity;
  const path = i.status === 'own' || !i.root ? ownPath(scopeId, provider, sub) : ownPath(scopeId, i.root.provider, i.root.sub);
  let account: StandingAccount | null = null;
  let accountUnread: 'not_read' | 'chain_unavailable' | undefined;
  if (i.accountEpoch > 0) {
    // In an account: its members, read live too (without them the page shows the path, marked).
    if (!budget.fits(1)) accountUnread = 'not_read';
    else {
      budget.take();
      try {
        const a = await getAccount(env.NEAR_RPC, env.SIGNER_ACCOUNT, scopeId, provider, sub);
        account = a.account ? { ...a.account, members: a.account.members.map((m) => ({ ...m, sub: subOf(m.key) })) } : null;
      } catch {
        accountUnread = 'chain_unavailable';
      }
    }
  }
  return { scopeId, ok: true, blockHeight: id.blockHeight, status: i.status, opened: i.opened, identityKey: i.key, path, root: i.root, effectiveAtMs: i.effectiveAtMs, account, ...(accountUnread ? { accountUnread } : {}) };
}

/** POST /api/users/get */
export async function usersGetRoute(c: RouteCtx): Promise<Response> {
  const route = 'POST /api/users/get';
  const { provider, sub, ticket } = c.body;
  if (typeof provider !== 'string' || !PROVIDERS.has(provider) || typeof sub !== 'string' || sub.length === 0 || sub.length > 255) return errorResponse('bad_request', 'Give provider (email or google) and sub');
  if (typeof ticket !== 'string' || !TICKET_RE.test(ticket)) return errorResponse('bad_request', 'A support reference (ticket: 1–64 letters, digits or ._#:-) is required to open a user');
  if (!c.env.ISSUER) return unavailable(c, route);

  // One budget for the page's outbound calls (D380's rules for a request): the issuer, the API and NEAR.
  const budget = new Budget();
  const issuer = metered(c.env.ISSUER, budget);
  const api = metered(c.env.API, budget);
  const ctx = staffCtx(c.staff);

  let dir: Awaited<ReturnType<NonNullable<Env['ISSUER']>['get']>>;
  let wallets: { ok: true; users: StaffUser[] } | { ok: false; code: string };
  let name: Awaited<ReturnType<typeof profileNames>>;
  try {
    const [d, w, n] = await Promise.all([
      issuer.get({ ...staffCall(c), ticket, provider, sub }),
      api.findUsers({ ...ctx, query: sub, provider }).then(
        (r) => (r.ok ? { ok: true as const, users: r.users } : { ok: false as const, code: r.code }),
        () => ({ ok: false as const, code: 'upstream_unavailable' }),
      ),
      // The identity's own Hana Home name (D714), read whether or not the wallet directory holds the identity.
      profileNames(api, ctx, [{ provider, sub }]),
    ]);
    dir = d;
    wallets = w;
    name = n;
  } catch (err) {
    return unavailable(c, route, err);
  }
  let user: DirectoryUserRow | null = null;
  let apps: DirectoryUserApp[] = [];
  let appsTruncated = false;
  if (dir.ok) {
    if (dir.dailyAlert) await dailyAlert(c, dir.dailyAlert);
    user = dir.user;
    apps = dir.apps;
    appsTruncated = (dir as { appsTruncated?: boolean }).appsTruncated === true;
  } else if (dir.code !== 'not_found') return directoryFailure(c, route, dir);
  // A directory miss is still a page: the wallet directory and the chain may know the identity (a login before the
  // directory, D269, or an app on no issuer env); the issuer audited the lookup either way.
  const walletUsers = wallets.ok ? wallets.users : null;

  // The identity's members by key, as the wallet directory saw them (subs of members it knows).
  const subByKey = new Map<string, string>();
  for (const u of walletUsers ?? []) for (const i of u.identities) if (i.sub !== null) subByKey.set(i.identityKey, i.sub);

  // The apps' names, orgs and environments in one AdminRpc.appNames call (the directory names apps by id only).
  const ids = apps.slice(0, DETAIL_APP_NAMES_MAX).map((a) => a.appId);
  let names: Map<string, AppNameView> | null = null;
  let namesError: string | undefined;
  if (ids.length > 0) {
    try {
      const r = await api.appNames({ ...ctx, appIds: ids });
      if (r.ok) names = new Map(r.apps.map((a) => [a.id, a]));
      else namesError = r.code;
    } catch (err) {
      namesError = err instanceof Error && err.name === 'OutOfBudget' ? 'not_read' : 'upstream_unavailable';
    }
  }
  const named = apps.map((a) => {
    const n = names?.get(a.appId);
    return { ...a, name: n?.name ?? null, orgId: n?.orgId ?? null, environment: n?.environment ?? null, deletedAt: n?.deletedAt ?? null };
  });

  // The scopes to read: the directory's apps' and the wallet directory's users', in order, at most DETAIL_CHAIN_SCOPES_MAX.
  const scopes = [...new Set([...apps.map((a) => a.scopeId), ...(walletUsers ?? []).map((u) => u.scopeId)])].sort();
  // In parallel (each read's call is taken from the budget before it starts), so a slow RPC costs one timeout, not eight.
  const chain: ChainStanding[] = await Promise.all(
    scopes.map((scopeId, k) => (k < DETAIL_CHAIN_SCOPES_MAX ? standing(c.env, budget, scopeId, provider, sub, (key) => subByKey.get(key) ?? null) : Promise.resolve({ scopeId, ok: false as const, reason: 'not_read' as const }))),
  );

  if (!name.ok) log({ event: 'profile_names', route, requestId: c.staff.requestId, outcome: 'error', code: name.code }, 'warn');
  log({ event: 'bff', route, requestId: c.staff.requestId, outcome: 'ok', count: chain.length, calls: { ...budget.used } });
  return json(200, {
    provider,
    sub,
    user,
    ...(name.ok ? { name: name.names.get(identityKey(provider, sub)) ?? null } : { nameError: name.code }),
    ...(user?.unverifiedClaim ? { warning: UNVERIFIED_CLAIM_WARNING } : {}),
    apps: named,
    ...(appsTruncated ? { appsTruncated: true } : {}),
    ...(namesError ? { appNamesError: namesError } : {}),
    walletUsers,
    ...(wallets.ok ? {} : { walletError: wallets.code }),
    chain,
  });
}
