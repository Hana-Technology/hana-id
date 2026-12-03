// Exact limits, one object per subject: a mailbox (`mbx:` + HMAC under K_rl of the normalized address without its
// `+tag`), an IP subject or aggregate prefix, a recipient domain, an app, the env's global budget, a staff member.
// Keys never hold an address or a raw IP (requesters inside a mailbox object are sha256 prefixes of their IP subject).
//
// Every decision is one call, and every call's checks and writes run synchronously (SQLite-backed KV), before any await,
// so concurrent requests can't all pass a check before any is counted (D198):
// - `hit` / `peek` / `unhit` / `refund`: plain fixed windows;
// - `reserveBudget`: the global daily send budget: an owner pool for ticketed and unlock-grant mail, and a general pool
//   shared out per app (from its plan) with a reserve no single app can drain;
// - `admit`: a new challenge for this mailbox (locks, live challenges, the day's challenge cap, its first code);
// - `reserveSend`: one code mail, per (mailbox, requester), then mailbox-wide, then a small reserve for requesters new
//   to the mailbox that day. These bound mail; they don't keep the owner in: an attacker with many IPs can use them all
//   up. What keeps the owner in: a valid device ticket or unlock grant never waits on an app's, a domain's or the
//   general pool (its own per-address allowance, the owner pool, which fresh tickets fill only to half), and an
//   unlock grant only the mailed token can use, only once its holder pressed the support page's button
//   (`activateGrant`, D866), and only for the exact address it was mailed to;
// - `reserveGuess`: one code check, counted before the code is compared and refunded when it was right; inside a hard
//   ceiling of 25 failed checks per UTC day: a backstop of 18 open to anyone, then an owner slot of 4 (requesters that
//   started before the trip, no failures) and a ticket slot of 3 (challenges a ticket or a grant started); past the
//   ceiling, a grant's own 2 checks (production numbers; dev envs raise them, D340);
//
// The limits that differ between dev and production (`MailboxLimits`) come with every call that uses them (the worker
// picks them from its env name with `limitsFor`; absent, production's). Counters are keyed by window name and start,
// never by max, so a changed set applies at once to the counts already stored.
// - `staffAction` / `unstaffAction`: the per-mailbox cap on staff actions (1 a day, 3 in 30 days per kind; a mail the
//   provider refused gives its place back); `issueGrant`, `activateGrant`, `revokeTickets`;
// - `reserveDomain` / `domainVerified` (a `dom:` object): one code mail to a recipient domain, within its day (which
//   grows with its verified logins) and the requester prefixes' shares of it; a verified challenge's mails come back;
// - `takeDirectoryRows` / `settleDirectoryRows` / `directoryReadCount` (a `staff-dir:` object per staff member, D951):
//   the staff directory's sliding window of records and calls, which refuses, and its UTC day, which only alerts: the
//   object claims the day's alert in its storage when the day passes the number and emails the security alias itself
//   from its alarm (`directoryAlerts`), retried until sent, so the alert depends on no later read and no other Worker.
//   One storage row a granted call (two when rows go back), none for a refused one, and no alarm write a call.
import { DurableObject } from 'cloudflare:workers';
import type { DirectoryReadCount } from '@hana-id/console-core';
import { countDaily, REFUSAL_COUNT_CAP, uncountDaily } from './daily.ts';
import { type DirectoryAlertFacts, directoryAlertBackoffMs, directoryAlertMail, directoryAlertSender } from './directory-alert.ts';
import type { Env } from './env.ts';
import { log } from './log.ts';
import type { EmailSender, SendResult } from './sender.ts';
import {
  BUDGET_LOG_AT,
  BUDGET_OWNER_AGED_FROM,
  BUDGET_OWNER_FRESH_APP_SHARE,
  BUDGET_RESERVE,
  DOMAIN_PREFIX_SHARE,
  DOMAIN_PREFIX_WINDOW,
  DOMAIN_SENDS_BASE,
  DOMAIN_SENDS_MAX,
  DOMAIN_SENDS_PER_VERIFIED,
  DOMAIN_SENDS_WINDOW,
  DOMAIN_VERIFIED_DAYS,
  ADDRESS_OWNER_CHALLENGES,
  MAILBOX_GRANT_SLOT,
  MAILBOX_IP_LOCK_MS,
  MAILBOX_IP_WRONG_DAY,
  MAILBOX_IP_WRONG_LIMIT,
  MAILBOX_OWNER_CHALLENGES,
  MAILBOX_RESERVE_LIMIT,
  MAX_LIVE_TICKETS,
  STAFF_ACTIONS_PER_MAILBOX_30D,
  STAFF_ACTIONS_PER_MAILBOX_DAY,
  THIRTY_DAYS_MS,
  PRODUCTION_LIMITS,
  RETURNING_MAILBOX_MS,
  UNLOCK_GRANT_TTL_MS,
  type MailboxLimits,
  DIRECTORY_ALERT_DELIVERY,
  DIRECTORY_READ_POLICY,
  generalPool,
  ownerPool,
  staffPool,
} from './limits.ts';

export interface Limit {
  /** Window name, unique per subject (e.g. `codes:15m`). */
  name: string;
  windowMs: number;
  max: number;
}

/** The mailbox limits a call uses when none are sent: production's (the strict default). */
const DEFAULT_MAILBOX: MailboxLimits = PRODUCTION_LIMITS.mailbox;

export type HitResult = { ok: true } | { ok: false; limit: string; retryAfterMs: number };

/** The window keys a reservation counted, so exactly those are taken back. */
export type Reservation = { keys: string[] };

/**
 * The owner's proof a start presented: a device ticket the worker checked (its MAC, for this exact address) or the hash
 * of a mailed unlock token. Checked here too: a ticket against the address's revocation, a grant against the stored one.
 */
export type OwnerClaim = { kind: 'ticket'; id: string; addrKey: string; issuedAtMs: number; untagged?: boolean } | { kind: 'grant'; hash: string; addrKey: string };
/** What a challenge keeps of it: the ticket (allowances are per ticket) or the grant it used up. */
/**
 * `untagged`: the ticket's address is the mailbox's own (no `+tag`): the mailbox-wide owner totals count it but never
 * block it (final round; absent means tagged, so both limits apply).
 */
export type OwnerRef = { kind: 'ticket'; id: string; addrKey: string; issuedAtMs: number; untagged?: boolean } | { kind: 'grant'; key: string };

export type Admitted =
  /** `owner`: the valid ticket or the grant this start used (a grant is given back by `unadmit`). */
  | { ok: true; send: Reservation | null; created: Reservation; owner: OwnerRef | null }
  | { ok: false; reason: 'locked' | 'live' | 'codes' | 'challenges'; retryAfterMs: number };
/** `owner`: what the challenge's owner proof counts as now (a ticket revoked since: null), for the domain and budget steps. */
export type Reserved = { ok: true; reservation: Reservation; owner: 'ticket' | 'grant' | null } | { ok: false; reason: 'locked' | 'codes'; retryAfterMs: number };
export type Guess = { ok: true; reservation: Reservation; tripped?: 'backstop' | 'ceiling' } | { ok: false; reason: 'locked'; retryAfterMs: number };
export type DomainReserved = { ok: true; reservation: Reservation; filled: boolean; cap: number } | { ok: false; limit: 'domain' | 'prefix' };
export type Budget = { ok: true; reservation: Reservation; crossed: string[] } | { ok: false; limit: 'global' | 'app' | 'reserve' | 'owner' | 'staff' };
/** The staff directory's read limits and daily alert (limits.ts DIRECTORY_READ_POLICY, D951): records, calls and wide searches per window. */
export interface DirectoryReadPolicy {
  limit: number;
  calls: number;
  /** Wide searches (console-core `isWideDirectorySearch`), each also a call. */
  wide: number;
  windowMs: number;
  alertAfter: number;
}
/** How the daily alert is delivered (limits.ts DIRECTORY_ALERT_DELIVERY). */
export interface DirectoryAlertDelivery {
  firstRetryMs: number;
  maxRetryMs: number;
  attempts: number;
  stuckAfter: number;
  checkAfterMs: number;
  keepMs: number;
}
/**
 * A grant of `takeDirectoryRows`: how many rows the read may return and its instant; or which limit refused, that
 * limit, and when this call fits again (the latest of the full limits'). `wide` only when the record and call limits
 * have room (a narrow call would pass); else `records` or `calls`, whichever frees up later.
 */
export type DirectoryGrant = { ok: true; granted: number; at: number } | { ok: false; kind: 'records' | 'calls' | 'wide'; limit: number; windowMs: number; retryAfterMs: number };
/** What settling a grant did: whether it claimed the day's alert (the object then sends it from its alarm). */
export interface DirectorySettled {
  claimed: { day: string; count: number } | null;
}
/**
 * A UTC day's alert, from the moment the day passed `alertAfter`: who, the count then, the tries so far and when the
 * next is due (`nextAt`, null once settled); `sentAt` once the provider accepted it, or `failedAt` after the last try.
 */
export interface DirAlertState {
  staff: string;
  count: number;
  alertAfter: number;
  limit: number;
  /** The call limit when it was claimed (absent: the policy's). */
  calls?: number;
  windowMs: number;
  claimedAt: number;
  attempts: number;
  nextAt: number | null;
  sentAt?: number;
  failedAt?: number;
  lastError?: string;
  /** The UTC day (`YYYY-MM-DD`) its "still trying" count was added to the Email issuer page, while it shows. */
  shownDay?: string;
}
/** Where the alert goes and how (the env's sender and security alias); tests replace it on an object. */
export interface DirectoryAlertOutlet {
  sender: EmailSender;
  to: string | undefined;
  envName: string;
}
/**
 * Which pool a mail may draw on: a user's (the general pool); an owner's (the owner pool, a fresh ticket's only below
 * half of it, then the general pool like a user's; `owner_aged`: a ticket ≥ 7 days old or an unlock grant); staff's.
 */
export type BudgetKind = 'user' | 'owner' | 'owner_aged' | 'staff';
/**
 * An unlock grant (`ugrant:<sha256 of the token>@<issued ms>`, D866): `mailed` until the support page's button is
 * pressed, `active` then (a start may use it), `used` by the start that took it (given back as `active` if that start
 * fails); `addrKey` is the exact address (K_sup HMAC) it was mailed to. A grant stored before D866 (a number) is never
 * active.
 */
interface GrantEntry {
  state: 'mailed' | 'active' | 'used';
  addrKey: string;
}
const isGrant = (v: unknown): v is GrantEntry => typeof v === 'object' && v !== null && typeof (v as GrantEntry).addrKey === 'string' && ['mailed', 'active', 'used'].includes((v as GrantEntry).state);
/** What the support page's press found (`activateGrant`). */
export type GrantActivation = 'active' | 'used' | 'expired' | 'unknown';
/** A live ticket of an exact address, as the mailbox object registers it at issue. */
interface TicketEntry {
  id: string;
  issuedAtMs: number;
}

const DAY = 86_400_000;
const LIVE_KEY = 'live';
/** A mailbox's last verified code (ms): Hana Home's reserve takes only a mailbox seen within RETURNING_MAILBOX_MS. */
const SEEN_KEY = 'seen';
/**
 * A requester's wrong-code lock, keyed by the max that set it (production's keeps the plain `lock:<ip>`), so a lock set
 * under another set's lower max doesn't hold under a higher one: a dev env's counts are judged by the dev max at once.
 */
const ipLock = (ip: string, lim: MailboxLimits) => (lim.ipWrong.max === MAILBOX_IP_WRONG_LIMIT.max ? `lock:${ip}` : `lock:${ip}#${lim.ipWrong.max}`);
/** Staff action logs (timestamps of the last 30 days) per kind. */
const staffLog = (kind: string) => `staff-log:${kind}`;
/** The live tickets of an exact address (≤ MAX_LIVE_TICKETS, oldest first); a ticket not listed is revoked. */
const ticketsKey = (addrKey: string) => `tickets:${addrKey}`;
/** A recipient domain's verified logins per UTC day (kept for the trailing window). */
const verifiedKey = (day: number) => `verified@${day}`;
/**
 * The staff directory's state (D951; one key, so a call writes one row, after PR 183's review): `recent`, the sliding
 * window's `[at ms, rows, calls, wide searches]` entries, one per instant, pruned to the window on each take (so at most `calls`
 * entries); `day` (a UTC day's start) and `rows`, that day's identities; `prev`, the day before's, which the alarm may
 * still claim an alert for. No `@`: the alarm keeps it until two days after its `day` starts.
 */
const DIR_STATE_KEY = 'directory:state';
/** One instant's `[at ms, rows, calls, wide searches]` in the window. */
type DirEntry = [number, number, number, number];
interface DirState {
  recent: DirEntry[];
  day: number;
  rows: number;
  prev?: { day: number; rows: number };
}
/** D275's day key (an issuer before D951 wrote it): read when an object first gets its state, so a deploy loses no count. */
const legacyDayKey = (day: number) => `directory:rows:1d@${day}`;
/** D951 (after PR 183's review, as the API's D935): the only env whose tests may run the directory at simulated times. */
const TRUSTED_CLOCK_ENV = 'local-test';
/** The UTC day's alert (DirAlertState); kept DIRECTORY_ALERT_DELIVERY.keepMs after the day starts. */
const DIR_ALERT_PREFIX = 'directory:alert@';
const dirAlertKey = (day: number) => `${DIR_ALERT_PREFIX}${day}`;
/** Who this object counts for and its policy, from the last take: the alarm's check claims an alert with them. */
const DIR_WHO_KEY = 'directory:who';
type DirWho = { staff: string; alertAfter: number; limit: number; calls?: number; windowMs: number };
/** When the alarm must check the day by itself (ms): a take passed `alertAfter` and its settle may never arrive. */
const DIR_CHECK_KEY = 'directory:check';
const isAlertState = (v: unknown): v is DirAlertState => typeof v === 'object' && v !== null && typeof (v as DirAlertState).staff === 'string' && typeof (v as DirAlertState).attempts === 'number';
/** Still to be sent: claimed, neither sent nor given up. */
const alertPending = (s: DirAlertState): boolean => s.sentAt === undefined && s.failedAt === undefined && s.nextAt !== null;
const isoDay = (day: number): string => new Date(day).toISOString().slice(0, 10);

interface Slot {
  l: Limit;
  key: string;
  start: number;
  count: number;
}

export class RateLimiter extends DurableObject<Env> {
  private kv() {
    return this.ctx.storage.kv;
  }

  private slot(l: Limit, now: number, prefix = ''): Slot {
    const start = Math.floor(now / l.windowMs) * l.windowMs;
    const key = `${prefix}${l.name}@${start}`;
    return { l, key, start, count: this.kv().get<number>(key) ?? 0 };
  }

  private firstFull(slots: Slot[], now: number): { limit: string; retryAfterMs: number } | null {
    for (const s of slots) if (s.count >= s.l.max) return { limit: s.l.name, retryAfterMs: s.start + s.l.windowMs - now };
    return null;
  }

  private count(slots: Slot[]): string[] {
    for (const s of slots) this.kv().put(s.key, s.count + 1);
    return slots.map((s) => s.key);
  }

  // ---- plain windows ----

  /** Counts one hit in every window, or none when any is full. */
  async hit(limits: readonly Limit[], now: number = Date.now()): Promise<HitResult> {
    const slots = limits.map((l) => this.slot(l, now));
    const full = this.firstFull(slots, now);
    if (full) return { ok: false, ...full };
    this.count(slots);
    await this.sweepAt(now + DAY);
    return { ok: true };
  }

  /** Whether a hit would pass, without counting it. */
  peek(limits: readonly Limit[], now: number = Date.now()): HitResult {
    const full = this.firstFull(
      limits.map((l) => this.slot(l, now)),
      now,
    );
    return full ? { ok: false, ...full } : { ok: true };
  }

  /** Takes back one accepted `hit(limits, now)` (same `now`). */
  unhit(limits: readonly Limit[], now: number): void {
    this.refund({ keys: limits.map((l) => this.slot(l, now).key) });
  }

  /** Takes back exactly the windows a reservation counted (windows that ended since are gone anyway). */
  refund(r: Reservation): void {
    const kv = this.kv();
    for (const key of r.keys) {
      const c = kv.get<number>(key) ?? 0;
      if (c > 1) kv.put(key, c - 1);
      else if (c === 1) kv.delete(key);
    }
  }

  // ---- the staff directory's read limits and daily alert (a `staff-dir:` object per staff member, DirectoryRpc; D951) ----

  /**
   * The directory's time (D951 after PR 183's review, as the API's limiter since D935): the object's own clock, never a
   * time the caller took before its awaits (a stale one would date a read in the past and let it leave the window
   * early). A caller's time is honoured only in the tests' env (`LIMITER_TRUST_CALLER_CLOCK`, never set by `gen`).
   */
  private dirNow(caller?: number): number {
    if (caller !== undefined && Number.isFinite(caller) && this.env.LIMITER_TRUST_CALLER_CLOCK === '1' && this.env.ENV_NAME === TRUSTED_CLOCK_ENV) return caller;
    return Date.now();
  }

  /** The stored state as it is (entries of an earlier, shorter form read with no calls or wide searches), or null. */
  private dirStored(): DirState | null {
    const raw = this.kv().get<DirState>(DIR_STATE_KEY);
    if (!raw || !Array.isArray(raw.recent) || !Number.isFinite(raw.day)) return null;
    return { recent: raw.recent.map(([at, rows, calls, wide]) => [at, rows, calls ?? 0, wide ?? 0]), day: raw.day, rows: raw.rows ?? 0, ...(raw.prev ? { prev: raw.prev } : {}) };
  }

  /** The state at `now`, not stored: on `now`'s UTC day (yesterday's rows kept as `prev`), its window pruned. */
  private dirState(windowMs: number, now: number): DirState {
    const today = this.day(now);
    let st = this.dirStored() ?? { recent: [], day: today, rows: this.kv().get<number>(legacyDayKey(today)) ?? 0 };
    if (st.day < today) {
      const prev = st.day === today - DAY ? { day: st.day, rows: st.rows } : st.prev?.day === today - DAY ? st.prev : undefined;
      st = { recent: st.recent, day: today, rows: 0, ...(prev ? { prev } : {}) };
    }
    st.recent = st.recent.filter(([at, rows, calls]) => (rows > 0 || calls > 0) && now - at < windowMs).sort((x, y) => x[0] - y[0]);
    return st;
  }

  /** The identities read in the UTC day starting `day`, as stored. */
  private dirDayRows(day: number): number {
    const st = this.dirStored();
    if (!st) return this.kv().get<number>(legacyDayKey(day)) ?? 0;
    return st.day === day ? st.rows : st.prev?.day === day ? st.prev.rows : 0;
  }

  /** How long until the window holds fewer than `limit` of column `col` (1 rows, 2 calls, 3 wide searches): when enough oldest entries leave it. */
  private dirRetryAfter(recent: readonly DirEntry[], col: 1 | 2 | 3, limit: number, windowMs: number, now: number): number {
    let left = recent.reduce((t, e) => t + e[col], 0);
    for (const e of recent) {
      left -= e[col];
      if (left < limit) return Math.max(1, e[0] + windowMs - now);
    }
    return 1;
  }

  /**
   * Whether the window refuses a call now (a wide search also by its own limit): when it fits all of them, and which to
   * name: `wide` only while records and calls have room (then a narrow look-up still passes, as its words say), else
   * the one of those two that frees up later.
   */
  private dirRefusal(st: DirState, p: DirectoryReadPolicy, now: number, wide: boolean): Extract<DirectoryGrant, { ok: false }> | null {
    const sum = (col: 1 | 2 | 3) => st.recent.reduce((t, e) => t + e[col], 0);
    const rowsWait = sum(1) >= p.limit ? this.dirRetryAfter(st.recent, 1, p.limit, p.windowMs, now) : 0;
    const callsWait = sum(2) >= p.calls ? this.dirRetryAfter(st.recent, 2, p.calls, p.windowMs, now) : 0;
    const wideWait = wide && sum(3) >= p.wide ? this.dirRetryAfter(st.recent, 3, p.wide, p.windowMs, now) : 0;
    if (rowsWait === 0 && callsWait === 0 && wideWait === 0) return null;
    const kind = rowsWait === 0 && callsWait === 0 ? 'wide' : callsWait > rowsWait ? 'calls' : 'records';
    return { ok: false, kind, limit: kind === 'wide' ? p.wide : kind === 'calls' ? p.calls : p.limit, windowMs: p.windowMs, retryAfterMs: Math.max(rowsWait, callsWait, wideWait) };
  }

  /**
   * Takes one call and up to `want` rows (D951): refused, writing nothing, when the last `windowMs` already holds
   * `calls` calls or `limit` rows, or, for a `wide` search, `p.wide` wide searches, with when it fits again; else granted as many rows as the window has left under
   * `limit` (at least one), the call and the rows counted in the window and the rows in the UTC day in one stored row
   * before anything awaits, so concurrent calls can never pass either limit in any window. The day's count never
   * refuses. The caller reads at most `granted` rows and then settles the grant (`settleDirectoryRows`); the call stays
   * counted whatever the read returns, and so does a wide search. `callerNow` is honoured only in the tests' env
   * (`dirNow`).
   */
  async takeDirectoryRows(p: DirectoryReadPolicy, want: number, callerNow?: number, staff?: string, wide = false): Promise<DirectoryGrant> {
    if (!Number.isSafeInteger(want) || want < 1) throw new RangeError('want must be a positive integer');
    const kv = this.kv();
    const now = this.dirNow(callerNow);
    const st = this.dirState(p.windowMs, now);
    const refused = this.dirRefusal(st, p, now, wide);
    if (refused) return refused;
    if (staff !== undefined) {
      const who: DirWho = { staff, alertAfter: p.alertAfter, limit: p.limit, calls: p.calls, windowMs: p.windowMs };
      const was = kv.get<DirWho>(DIR_WHO_KEY);
      if (!was || was.staff !== who.staff || was.alertAfter !== who.alertAfter || was.limit !== who.limit || was.calls !== who.calls || was.windowMs !== who.windowMs) kv.put(DIR_WHO_KEY, who);
    }
    const granted = Math.min(want, p.limit - st.recent.reduce((t, e) => t + e[1], 0));
    const same = st.recent.find(([at]) => at === now);
    if (same) {
      same[1] += granted;
      same[2] += 1;
      same[3] += wide ? 1 : 0;
    } else st.recent.push([now, granted, 1, wide ? 1 : 0]);
    st.rows += granted;
    kv.put(DIR_STATE_KEY, st);
    // This read may take the day past the alert's number: the settle claims the alert at once; should the settle never
    // arrive (the caller failed), the alarm checks the day by itself shortly after.
    if (staff !== undefined && st.rows > p.alertAfter && kv.get(dirAlertKey(st.day)) === undefined) {
      const check = now + DIRECTORY_ALERT_DELIVERY.checkAfterMs;
      const was = kv.get<number>(DIR_CHECK_KEY);
      if (was === undefined || was > check) kv.put(DIR_CHECK_KEY, check);
    }
    await this.dirAlarm(now);
    return { ok: true, granted, at: now };
  }

  /**
   * Settles a grant: the rows it didn't return go back to its window entry and its day (a refused or failed read costs
   * no rows); the call is never given back, so a read that finds nothing still counts as a call. Then, when the grant's
   * UTC day has passed `alertAfter` and its alert isn't claimed yet, claims it: stored here with its first try due now;
   * the alarm, set for it, sends it (`directoryAlerts`). Nothing here awaits the email.
   */
  async settleDirectoryRows(p: DirectoryReadPolicy, grant: { at: number; granted: number }, returned: number, callerNow?: number, staff?: string): Promise<DirectorySettled> {
    const kv = this.kv();
    const now = this.dirNow(callerNow);
    const day = this.day(grant.at);
    const unused = Math.min(grant.granted, Math.max(0, grant.granted - (Number.isSafeInteger(returned) ? returned : 0)));
    const st = this.dirStored();
    if (unused > 0 && st) {
      const e = st.recent.find(([at]) => at === grant.at);
      if (e) e[1] = Math.max(0, e[1] - unused);
      if (st.day === day) st.rows = Math.max(0, st.rows - unused);
      else if (st.prev?.day === day) st.prev.rows = Math.max(0, st.prev.rows - unused);
      kv.put(DIR_STATE_KEY, st);
    }
    const who = staff ?? kv.get<DirWho>(DIR_WHO_KEY)?.staff;
    const claimed = who === undefined ? null : this.claimDirectoryAlert(day, { staff: who, alertAfter: p.alertAfter, limit: p.limit, calls: p.calls, windowMs: p.windowMs }, now);
    // The day's alert is claimed (now or before): the check a take asked for has nothing left to do.
    if (kv.get(dirAlertKey(day)) !== undefined && kv.get(DIR_CHECK_KEY) !== undefined) kv.delete(DIR_CHECK_KEY);
    // A claim's first try is due now: `dirAlarm` brings the alarm to it (no separate call, after PR 183's review).
    await this.dirAlarm(now);
    return { claimed };
  }

  /** Claims the alert of the UTC day starting `day` when its count is past `alertAfter` and none is claimed (sync). */
  private claimDirectoryAlert(day: number, who: DirWho, now: number): { day: string; count: number } | null {
    const kv = this.kv();
    const count = this.dirDayRows(day);
    if (count <= who.alertAfter || kv.get(dirAlertKey(day)) !== undefined) return null;
    const st: DirAlertState = { staff: who.staff, count, alertAfter: who.alertAfter, limit: who.limit, ...(who.calls !== undefined ? { calls: who.calls } : {}), windowMs: who.windowMs, claimedAt: now, attempts: 0, nextAt: now };
    kv.put(dirAlertKey(day), st);
    return { day: isoDay(day), count };
  }

  /** The env's sender and security alias; a test replaces this on its object to make sends fail. */
  protected alertOutlet(): DirectoryAlertOutlet {
    return { sender: directoryAlertSender(this.env), to: this.env.SECURITY_ALIAS?.trim() || undefined, envName: this.env.ENV_NAME };
  }

  /**
   * The daily alert's delivery (the alarm runs it; D951 after the security review). First the check a take asked for:
   * a day past `alertAfter` with no alert claims one. Then every claimed alert whose try is due is sent: the try is
   * recorded before the send, the sender is awaited, and then the alert is `sentAt`, or due again after the back-off,
   * or, after the last try, `failedAt` (`directory_alert_not_sent`, and the Email issuer page's
   * `alert:directory_daily:not_sent`). Only one `alarm()` runs at a time; what can overlap is a read arriving while this
   * awaits the provider, which sees the recorded try and doesn't start another. A failing alert shows on the Email
   * issuer page as `alert:directory_daily:retrying` from `stuckAfter` tries, or from the first when the sender is
   * `misconfigured` (no alias, no key, SendGrid 401 or 403), and is taken off once it is sent or given up. Never throws.
   * One send at a time, not exactly once: an object stopped between the provider accepting the email and `sentAt`
   * being stored sends it again on its next try.
   */
  async directoryAlerts(now: number = Date.now()): Promise<void> {
    const kv = this.kv();
    const d = DIRECTORY_ALERT_DELIVERY;
    const who = kv.get<DirWho>(DIR_WHO_KEY);
    if (who) for (const day of [this.day(now) - DAY, this.day(now)]) this.claimDirectoryAlert(day, who, now);
    const check = kv.get<number>(DIR_CHECK_KEY);
    if (check !== undefined && check <= now) kv.delete(DIR_CHECK_KEY);
    const due = [...kv.list<unknown>({ prefix: DIR_ALERT_PREFIX })].filter((e): e is [string, DirAlertState] => isAlertState(e[1]) && alertPending(e[1]) && (e[1].nextAt ?? Infinity) <= now);
    const writes: Promise<unknown>[] = [];
    const count = (metric: string) =>
      countDaily({ env: this.env, now: () => now, waitUntil: (p) => void writes.push(p) }, null, metric, { cap: REFUSAL_COUNT_CAP });
    const uncount = (day: string | undefined) => {
      if (day) writes.push(uncountDaily(this.env.DB, day, 'alert:directory_daily:retrying'));
    };
    for (const [key, s] of due) {
      const day = Number(key.slice(DIR_ALERT_PREFIX.length));
      const attempts = s.attempts + 1;
      kv.put(key, { ...s, attempts, nextAt: now + directoryAlertBackoffMs(attempts, d.firstRetryMs, d.maxRetryMs) });
      if (attempts === 1) count('alert:directory_daily');
      const out = this.alertOutlet();
      const facts: DirectoryAlertFacts = { staff: s.staff, day: isoDay(day), count: Math.max(s.count, this.dirDayRows(day)), alertAfter: s.alertAfter, limit: s.limit, calls: s.calls ?? DIRECTORY_READ_POLICY.calls, windowMinutes: Math.round(s.windowMs / 60_000), at: now };
      let res: SendResult;
      if (!out.to) res = { ok: false, reason: 'misconfigured' };
      else {
        try {
          res = await out.sender.send(directoryAlertMail(facts, out.envName, out.to));
        } catch {
          res = { ok: false, reason: 'unavailable' };
        }
      }
      const cur = kv.get<unknown>(key);
      const { shownDay, ...base }: DirAlertState = isAlertState(cur) ? cur : { ...s, attempts };
      if (res.ok) {
        kv.put(key, { ...base, sentAt: Date.now(), nextAt: null });
        uncount(shownDay);
        log({ event: 'directory_alert_sent', outcome: 'ok', code: 'directory_daily', count: attempts });
      } else if (attempts >= d.attempts) {
        kv.put(key, { ...base, failedAt: Date.now(), nextAt: null, lastError: res.reason });
        uncount(shownDay);
        log({ event: 'directory_alert_not_sent', outcome: 'error', code: res.reason, count: attempts }, 'error');
        count('alert:directory_daily:not_sent');
      } else {
        const misconfigured = res.reason === 'misconfigured';
        const stuck = attempts >= d.stuckAfter || misconfigured;
        const show = stuck && shownDay === undefined;
        kv.put(key, { ...base, lastError: res.reason, ...(shownDay !== undefined ? { shownDay } : show ? { shownDay: isoDay(this.day(now)) } : {}) });
        if (show) count('alert:directory_daily:retrying');
        log({ event: stuck ? 'directory_alert_stuck' : 'directory_alert_retry', outcome: 'error', code: res.reason, count: attempts, ...(res.providerStatus ? { providerStatus: res.providerStatus } : {}) }, stuck ? 'error' : 'warn');
      }
    }
    await Promise.all(writes);
  }

  /** The earliest try due of a claimed alert still to be sent, or the day's check a take asked for, or null. */
  private dirAlertDue(): number | null {
    let due: number | null = this.kv().get<number>(DIR_CHECK_KEY) ?? null;
    for (const [, v] of this.kv().list<unknown>({ prefix: DIR_ALERT_PREFIX })) if (isAlertState(v) && alertPending(v) && v.nextAt !== null) due = due === null ? v.nextAt : Math.min(due, v.nextAt);
    return due;
  }

  /**
   * The directory's alarm, without a write on every call (after PR 183's review): brought forward to a due alert or
   * check, else set only when the object has none (a day on); the alarm then sets the next one from what it keeps.
   */
  private async dirAlarm(now: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    const due = this.dirAlertDue();
    if (due !== null) {
      if (current === null || current > due) await this.ctx.storage.setAlarm(due);
    } else if (current === null) await this.ctx.storage.setAlarm(now + DAY + 1);
  }

  /** The staff member's own counts (the admin's Your account page): the window's records, calls and wide searches and the UTC day, read only. */
  directoryReadCount(p: DirectoryReadPolicy, callerNow?: number): DirectoryReadCount {
    const now = this.dirNow(callerNow);
    const st = this.dirState(p.windowMs, now);
    const rows = st.recent.reduce((t, e) => t + e[1], 0);
    const calls = st.recent.reduce((t, e) => t + e[2], 0);
    const wide = st.recent.reduce((t, e) => t + e[3], 0);
    const al = this.kv().get<unknown>(dirAlertKey(st.day));
    return {
      recent: { count: rows, limit: p.limit, windowMs: p.windowMs, retryAfterMs: rows >= p.limit ? this.dirRetryAfter(st.recent, 1, p.limit, p.windowMs, now) : null },
      calls: { count: calls, limit: p.calls, windowMs: p.windowMs, retryAfterMs: calls >= p.calls ? this.dirRetryAfter(st.recent, 2, p.calls, p.windowMs, now) : null },
      wide: { count: wide, limit: p.wide, windowMs: p.windowMs, retryAfterMs: wide >= p.wide ? this.dirRetryAfter(st.recent, 3, p.wide, p.windowMs, now) : null },
      today: { day: isoDay(st.day), count: st.rows, alertAfter: p.alertAfter, alerted: isAlertState(al) && al.sentAt !== undefined },
    };
  }

  // ---- the global send budget (the `global` object) ----

  /**
   * One mail against the day's pools (H1, abuse review H1, final check M1): staff mail from the staff pool; an owner's
   * from the owner pool (beside the budget, no per-app cap), a fresh ticket's only while the pool is below half, after
   * which it is a user's; a user's from the general pool, refused past it, past the app's `share`, and in its last
   * `BUDGET_RESERVE` for an app that has used half its share or more. Returns the thresholds this mail reached
   * (`global_50`, `global_80`, `app_50`, `app_80`, `owner_50`, `owner_80`) for the `email_budget` and
   * `email_owner_pool` logs.
   */
  async reserveBudget(appId: string | null, budget: number, share: number, kind: BudgetKind, now: number = Date.now()): Promise<Budget> {
    if (!(budget > 0)) return { ok: false, limit: 'global' };
    const day = Math.floor(now / DAY) * DAY;
    const crossed: string[] = [];
    const reached = (count: number, of: number, name: string) => {
      for (const f of BUDGET_LOG_AT) if (count === Math.ceil(of * f)) crossed.push(`${name}_${Math.round(f * 100)}`);
    };
    const take = async (keys: string[]): Promise<Budget> => {
      for (const k of keys) this.kv().put(k, (this.kv().get<number>(k) ?? 0) + 1);
      await this.sweepAt(now + DAY);
      return { ok: true, reservation: { keys }, crossed };
    };
    if (kind === 'staff') {
      const sKey = `budget-staff@${day}`;
      const n = this.kv().get<number>(sKey) ?? 0;
      if (n >= staffPool(budget)) return { ok: false, limit: 'staff' };
      return take([sKey]);
    }
    if (kind === 'owner' || kind === 'owner_aged') {
      const pool = ownerPool(budget);
      const oKey = `budget-owner@${day}`;
      const o = this.kv().get<number>(oKey) ?? 0;
      const aged = kind === 'owner_aged';
      // A fresh ticket: only below half the pool, and within 20% of it per app (final round).
      const fKey = `budget-owner-fresh:${appId ?? '-'}@${day}`;
      const f = this.kv().get<number>(fKey) ?? 0;
      const open = o < pool && (aged || (o < Math.floor(pool * BUDGET_OWNER_AGED_FROM) && f < Math.max(1, Math.floor(pool * BUDGET_OWNER_FRESH_APP_SHARE))));
      if (open) {
        reached(o + 1, pool, 'owner');
        return take(aged ? [oKey] : [oKey, fKey]);
      }
      // Refused by the owner pool: the app's general share, if any is left, like a user's mail.
    }
    const general = generalPool(budget);
    const gKey = `budget@${day}`;
    const aKey = `budget:${appId ?? '-'}@${day}`;
    const g = this.kv().get<number>(gKey) ?? 0;
    const a = this.kv().get<number>(aKey) ?? 0;
    const reserveFrom = Math.floor(general * (1 - BUDGET_RESERVE));
    if (g >= general) return { ok: false, limit: 'global' };
    if (a >= share) return { ok: false, limit: 'app' };
    if (g >= reserveFrom && a >= Math.max(1, Math.floor(share / 2))) return { ok: false, limit: 'reserve' };
    reached(g + 1, general, 'global');
    reached(a + 1, share, 'app');
    return take([gKey, aKey]);
  }

  // ---- a mailbox ----

  /** The UTC day's window start. */
  private day(now: number): number {
    return Math.floor(now / DAY) * DAY;
  }

  /** The next number of this object's per-day event sequence: orders starts and the trip whatever the clock says. */
  private nextSeq(now: number): number {
    const k = `seq@${this.day(now)}`;
    const n = (this.kv().get<number>(k) ?? 0) + 1;
    this.kv().put(k, n);
    return n;
  }

  /** Whether this requester may use the owner slot: it started here before the trip and has no failure today. */
  private ownerExempt(ip: string, now: number): boolean {
    const d = this.day(now);
    const trippedAt = this.kv().get<number>(`trip@${d}`);
    const startedAt = this.kv().get<number>(`start:${ip}@${d}`);
    return trippedAt !== undefined && startedAt !== undefined && startedAt < trippedAt && this.slot(MAILBOX_IP_WRONG_DAY, now, `ip:${ip}:`).count === 0;
  }

  /** A ticket is valid while its address's registry lists it (not revoked, not pushed out by newer ones). */
  private ticketLive(addrKey: string, id: string): boolean {
    return (this.kv().get<TicketEntry[]>(ticketsKey(addrKey)) ?? []).some((t) => t.id === id);
  }

  /**
   * Registers a ticket `verify` just issued for this exact address: at most MAX_LIVE_TICKETS stay live, a newer one
   * revoking the oldest (scan of the re-check: re-verifying can't pile up tickets).
   */
  /** A code to this mailbox was verified now (any purpose): it counts as returning for Hana Home's reserve. Holds a time only. */
  async noteVerified(now: number = Date.now()): Promise<void> {
    this.kv().put(SEEN_KEY, now);
    await this.sweepAt(now + RETURNING_MAILBOX_MS);
  }

  /** Whether this mailbox verified a code within RETURNING_MAILBOX_MS. */
  returning(now: number = Date.now()): boolean {
    const seen = this.kv().get<number>(SEEN_KEY);
    return seen !== undefined && seen > now - RETURNING_MAILBOX_MS && seen <= now + DAY;
  }

  async registerTicket(addrKey: string, id: string, issuedAtMs: number, now: number = Date.now()): Promise<void> {
    const live = (this.kv().get<TicketEntry[]>(ticketsKey(addrKey)) ?? []).filter((t) => t.issuedAtMs + THIRTY_DAYS_MS > now);
    live.push({ id, issuedAtMs });
    this.kv().put(ticketsKey(addrKey), live.slice(-MAX_LIVE_TICKETS));
    await this.sweepAt(now + DAY);
  }

  /**
   * The key of this mailbox's active (pressed, unused) unlock grant whose token hashes to `hash`, for the exact address
   * `addrKey`, issued within the last 24 h, or null.
   */
  private unusedGrant(hash: string, addrKey: string, now: number): string | null {
    for (const [key, v] of this.kv().list<unknown>({ prefix: `ugrant:${hash}@` })) {
      const issued = Number(key.slice(key.lastIndexOf('@') + 1));
      if (isGrant(v) && v.state === 'active' && v.addrKey === addrKey && issued + UNLOCK_GRANT_TTL_MS > now) return key;
    }
    return null;
  }

  /** Sets the grant at `key` (a stored GrantEntry) to `state`. */
  private setGrant(key: string, state: GrantEntry['state']): void {
    const v = this.kv().get<unknown>(key);
    if (isGrant(v)) this.kv().put(key, { ...v, state } satisfies GrantEntry);
  }

  /** The claim, checked: the ticket (not revoked) or the unused grant; null when it doesn't hold. */
  private ownerOf(claim: OwnerClaim | null, now: number): OwnerRef | null {
    if (!claim) return null;
    if (claim.kind === 'ticket') return this.ticketLive(claim.addrKey, claim.id) ? claim : null;
    const key = this.unusedGrant(claim.hash, claim.addrKey, now);
    return key ? { kind: 'grant', key } : null;
  }

  /** What a live challenge's owner proof still counts as: a ticket revoked since counts as nothing. */
  private ownerKind(ref: OwnerRef | null): 'ticket' | 'grant' | null {
    if (!ref) return null;
    if (ref.kind === 'ticket') return this.ticketLive(ref.addrKey, ref.id) ? 'ticket' : null;
    return 'grant';
  }

  /** Whether a start's claim holds (abuse review M2: a valid one skips the aggregate prefix limits). Counts nothing. */
  checkOwner(claim: OwnerClaim, now: number = Date.now()): boolean {
    return this.ownerOf(claim, now) !== null;
  }

  /**
   * The slot a check by this requester would take now (null: none, it is refused): the backstop while it lasts; then
   * the ticket slot for a ticket's or a grant's challenge, or the owner slot for an owner-slot requester; never past
   * the ceiling, except a grant's own 2 checks. Never during the requester's own lock.
   */
  private guessSlot(ip: string, kind: 'ticket' | 'grant' | null, now: number, lim: MailboxLimits): Slot | null {
    if ((this.kv().get<number>(ipLock(ip, lim)) ?? 0) > now) return null;
    const grantSlot = () => {
      if (kind !== 'grant') return null;
      const g = this.slot(MAILBOX_GRANT_SLOT, now);
      return g.count < g.l.max ? g : null;
    };
    const ceiling = this.slot(lim.wrongCeiling, now);
    if (ceiling.count >= ceiling.l.max) return grantSlot();
    const backstop = this.slot(lim.wrongBackstop, now);
    if (backstop.count < backstop.l.max) return backstop;
    if (kind) {
      const t = this.slot(lim.ticketSlot, now);
      if (t.count < t.l.max) return t;
    }
    const g = grantSlot();
    if (g) return g;
    if (this.ownerExempt(ip, now)) {
      const o = this.slot(lim.ownerSlot, now);
      if (o.count < o.l.max) return o;
    }
    return null;
  }

  /** ms until this requester may act on this mailbox again (0: now): its own lock, or the end of the UTC day. */
  private lockedFor(ip: string, kind: 'ticket' | 'grant' | null, now: number, lim: MailboxLimits): number {
    if (this.guessSlot(ip, kind, now, lim)) return 0;
    const until = this.kv().get<number>(ipLock(ip, lim)) ?? 0;
    return until > now ? until - now : this.day(now) + DAY - now;
  }

  /**
   * One code mail: a ticket's challenge from that ticket's own allowance, and once that is used up within the code
   * limits like any other (D345); a grant's challenge free (its challenge is one, with at most 2 resends); any other
   * within the code limits, then the reserve for requesters new today.
   */
  /** A ticket's own code allowance: per exact address (all its tickets) and per mailbox (all its `+tag`s). */
  private ticketSendSlots(ref: Extract<OwnerRef, { kind: 'ticket' }>, now: number, lim: MailboxLimits): [Slot, Slot, { limit: string; retryAfterMs: number } | null] {
    const t = this.slot(lim.ticketSends, now, `a:${ref.addrKey}:`);
    const box = this.slot(lim.ticketSendsTotal, now);
    // The untagged address is counted in the mailbox total but never blocked by it (other people's `+tag`s on a
    // domain without sub-addressing could fill it).
    return [t, box, this.firstFull(ref.untagged ? [t] : [t, box], now)];
  }

  private ticketSendsFull(ref: Extract<OwnerRef, { kind: 'ticket' }>, now: number, lim: MailboxLimits): boolean {
    return this.ticketSendSlots(ref, now, lim)[2] !== null;
  }

  private trySend(ip: string, ref: OwnerRef | null, now: number, lim: MailboxLimits): Reserved {
    const kind = this.ownerKind(ref);
    if (kind === 'grant') return { ok: true, reservation: { keys: [] }, owner: 'grant' };
    if (kind === 'ticket' && ref?.kind === 'ticket') {
      // Per exact address (all its tickets together) and per mailbox (all its `+tag`s together).
      const [t, box, full] = this.ticketSendSlots(ref, now, lim);
      if (!full) return { ok: true, reservation: { keys: this.count([t, box]) }, owner: 'ticket' };
      // D345: the ticket's own allowance is used up (a resend; a start drops the proof in `admit`): the code limits
      // below, as for any requester without a ticket.
    }
    const own = lim.ipCodes.map((l) => this.slot(l, now, `ip:${ip}:`));
    const shared = lim.codes.map((l) => this.slot(l, now));
    const ownFull = this.firstFull(own, now);
    const sharedFull = this.firstFull(shared, now);
    if (!ownFull && !sharedFull) return { ok: true, reservation: { keys: [...this.count(own), ...this.count(shared)] }, owner: null };
    if (!ownFull) {
      // A requester new to this mailbox today may still get a code from a small reserve.
      const isNew = own.find((s) => s.l.windowMs === DAY)!.count === 0;
      const reserve = this.slot(MAILBOX_RESERVE_LIMIT, now);
      if (isNew && reserve.count < reserve.l.max) return { ok: true, reservation: { keys: [...this.count(own), ...this.count([reserve])] }, owner: null };
    }
    return { ok: false, reason: 'codes', retryAfterMs: (ownFull ?? sharedFull)!.retryAfterMs };
  }

  /**
   * A new challenge for this mailbox, live until `expiresAtMs`: refused while the requester can't check (its lock, the
   * ceiling, or the tripped backstop without a slot of its own), at MAX_LIVE live challenges or at the day's challenge
   * cap (a valid ticket or grant passes those two); with `send`, its first code is reserved in the same step. `claim`:
   * a ticket (checked against revocation) or a grant (used up here; `unadmit` gives it back). A refused admit stores
   * nothing. An admitted one records when this requester first started here today.
   */
  async admit(ip: string, expiresAtMs: number, send: boolean, now: number = Date.now(), claim: OwnerClaim | null = null, lim: MailboxLimits = DEFAULT_MAILBOX): Promise<Admitted> {
    let owner = this.ownerOf(claim, now);
    // At most ADDRESS_OWNER_CHALLENGES ticket starts per exact address and MAILBOX_OWNER_CHALLENGES owner starts
    // (tickets and grants) per mailbox a day; past either, the proof counts as nothing.
    const addrDay = owner?.kind === 'ticket' ? this.slot(ADDRESS_OWNER_CHALLENGES, now, `a:${owner.addrKey}:`) : null;
    const boxDay = owner ? this.slot(MAILBOX_OWNER_CHALLENGES, now) : null;
    // The untagged address and unlock grants count toward the mailbox total but are never blocked by it.
    const boxBlocks = owner?.kind === 'ticket' && !owner.untagged;
    if ((addrDay && addrDay.count >= addrDay.l.max) || (boxBlocks && boxDay && boxDay.count >= boxDay.l.max)) owner = null;
    // D345: a ticket whose own code allowance is used up counts as nothing for a start that sends a code, so the start
    // meets the code limits like any requester without a ticket (and no owner exemption from the lock, live, daily or
    // domain caps): a returning device never gets less than a new one, and never more than its allowance as an owner.
    if (send && owner?.kind === 'ticket' && this.ticketSendsFull(owner, now, lim)) owner = null;
    const ownerDay = owner ? [addrDay, boxDay].filter((x): x is Slot => x !== null) : [];
    const locked = this.lockedFor(ip, owner?.kind ?? null, now, lim);
    if (locked > 0) return { ok: false, reason: 'locked', retryAfterMs: locked };
    const live = (this.kv().get<number[]>(LIVE_KEY) ?? []).filter((t) => t > now);
    const created = this.slot(lim.challengesPerDay, now);
    const capped = live.length >= lim.maxLive ? 'live' : created.count >= created.l.max ? 'challenges' : null;
    if (capped && !owner) return { ok: false, reason: capped, retryAfterMs: capped === 'live' ? Math.min(...live) - now : created.start + DAY - now };
    let reservation: Reservation | null = null;
    if (send) {
      const r = this.trySend(ip, owner, now, lim);
      if (!r.ok) return r;
      reservation = r.reservation;
    }
    if (owner?.kind === 'grant') this.setGrant(owner.key, 'used');
    const createdKeys = this.count([created, ...ownerDay]);
    this.kv().put(LIVE_KEY, [...live, expiresAtMs]);
    const startKey = `start:${ip}@${this.day(now)}`;
    if (this.kv().get(startKey) === undefined) this.kv().put(startKey, this.nextSeq(now));
    await this.sweepAt(now + DAY);
    return { ok: true, send: reservation, created: { keys: createdKeys }, owner };
  }

  /** A challenge ended early (its code was used, or its attempts ran out): its live slot is free again. */
  releaseLive(expiresAtMs: number, now: number = Date.now()): void {
    const live = (this.kv().get<number[]>(LIVE_KEY) ?? []).filter((t) => t > now);
    const i = live.indexOf(expiresAtMs);
    if (i >= 0) live.splice(i, 1);
    if (live.length) this.kv().put(LIVE_KEY, live);
    else this.kv().delete(LIVE_KEY);
  }

  /** One more code mail for a live challenge (resend; a prepared case-A challenge's first code). */
  async reserveSend(ip: string, now: number = Date.now(), owner: OwnerRef | null = null, lim: MailboxLimits = DEFAULT_MAILBOX): Promise<Reserved> {
    const locked = this.lockedFor(ip, this.ownerKind(owner), now, lim);
    if (locked > 0) return { ok: false, reason: 'locked', retryAfterMs: locked };
    const r = this.trySend(ip, owner, now, lim);
    if (r.ok) await this.sweepAt(now + DAY);
    return r;
  }

  /**
   * One code check, counted as failed before the code is compared (and refunded when it was right), in the slot
   * `guessSlot` picks, and against the ceiling (a grant's own slot lies outside it). The requester's 10th failure in
   * an hour locks it out of this mailbox for an hour. Says when this check tripped the backstop or reached the ceiling,
   * so the worker can log the mailbox.
   */
  async reserveGuess(ip: string, now: number = Date.now(), owner: OwnerRef | null = null, lim: MailboxLimits = DEFAULT_MAILBOX): Promise<Guess> {
    const kind = this.ownerKind(owner);
    const place = this.guessSlot(ip, kind, now, lim);
    if (!place) return { ok: false, reason: 'locked', retryAfterMs: this.lockedFor(ip, kind, now, lim) };
    const own = this.slot(lim.ipWrong, now, `ip:${ip}:`);
    const ownDay = this.slot(MAILBOX_IP_WRONG_DAY, now, `ip:${ip}:`);
    const ceiling = this.slot(lim.wrongCeiling, now);
    const inCeiling = place.l.name !== MAILBOX_GRANT_SLOT.name;
    const keys = this.count(inCeiling ? [own, ownDay, ceiling, place] : [own, ownDay, place]);
    if (own.count + 1 >= own.l.max) this.kv().put(ipLock(ip, lim), now + MAILBOX_IP_LOCK_MS);
    let tripped: 'backstop' | 'ceiling' | undefined;
    if (place.l.name === lim.wrongBackstop.name && place.count + 1 >= place.l.max) {
      const k = `trip@${this.day(now)}`;
      if (this.kv().get(k) === undefined) this.kv().put(k, this.nextSeq(now));
      tripped = 'backstop';
    }
    if (inCeiling && ceiling.count + 1 >= ceiling.l.max) tripped = 'ceiling';
    await this.sweepAt(now + DAY);
    return { ok: true, reservation: { keys }, ...(tripped ? { tripped } : {}) };
  }

  /**
   * A right code (or no check made): its reservation is taken back, with the lock it may have set and, when the
   * backstop is below its max again, the trip marker (a check that turned out right never trips the backstop).
   */
  refundGuess(ip: string, r: Reservation, now: number = Date.now(), lim: MailboxLimits = DEFAULT_MAILBOX): void {
    this.refund(r);
    const own = this.slot(lim.ipWrong, now, `ip:${ip}:`);
    if (own.count < own.l.max) this.kv().delete(ipLock(ip, lim));
    const backstop = this.slot(lim.wrongBackstop, now);
    if (backstop.count < backstop.l.max) this.kv().delete(`trip@${this.day(now)}`);
  }

  /**
   * A challenge that admit counted but that was never created, or whose first code was never delivered: its place in
   * the day's challenge cap (and, when it doesn't exist, its live slot) is taken back, and the grant it used is the
   * owner's again (while the grant itself lasts: the alarm drops it after 24 h).
   */
  unadmit(created: Reservation, expiresAtMs: number | null, now: number = Date.now(), owner: OwnerRef | null = null): void {
    this.refund(created);
    if (expiresAtMs !== null) this.releaseLive(expiresAtMs, now);
    if (owner?.kind === 'grant' && (this.kv().get<GrantEntry>(owner.key) as GrantEntry | undefined)?.state === 'used') this.setGrant(owner.key, 'active');
  }

  // ---- staff ----

  /** The per-mailbox staff cap (M2): at most 1 action of `kind` per UTC day and 3 in any 30 days; counted when allowed. */
  async staffAction(kind: 'unlock' | 'unsuppress' | 'revoke', now: number = Date.now()): Promise<boolean> {
    const log = (this.kv().get<number[]>(staffLog(kind)) ?? []).filter((t) => t > now - THIRTY_DAYS_MS);
    const today = log.filter((t) => t >= this.day(now)).length;
    if (today >= STAFF_ACTIONS_PER_MAILBOX_DAY || log.length >= STAFF_ACTIONS_PER_MAILBOX_30D) return false;
    this.kv().put(staffLog(kind), [...log, now]);
    await this.sweepAt(now + DAY);
    return true;
  }

  /** Gives back the staff action counted at `at` (its mail never left: the provider refused it), D866. */
  unstaffAction(kind: 'unlock' | 'unsuppress' | 'revoke', at: number): void {
    const log = this.kv().get<number[]>(staffLog(kind)) ?? [];
    const i = log.lastIndexOf(at);
    if (i < 0) return;
    const rest = [...log.slice(0, i), ...log.slice(i + 1)];
    if (rest.length) this.kv().put(staffLog(kind), rest);
    else this.kv().delete(staffLog(kind));
  }

  /**
   * Staff unlock (`admin/unlock`, D198, abuse review M3): stores a one-time grant under `grantHash` (sha256 of the token
   * the worker mails to the address) for the exact address `addrKey`, `mailed`: it does nothing until the address's
   * holder presses the support page's button (`activateGrant`, D866). Then one start presenting the token for that
   * address, within 24 h of the mail, counts as an owner's: past the live and challenge caps, its mail free and in the
   * owner pool, its checks in the ticket slot and then the grant's own 2. Clears nothing: the shared guess counters stay,
   * so an unlock gives an attacker nothing.
   */
  async issueGrant(grantHash: string, addrKey: string, now: number = Date.now()): Promise<void> {
    this.kv().put(`ugrant:${grantHash}@${now}`, { state: 'mailed', addrKey } satisfies GrantEntry);
    await this.sweepAt(now + UNLOCK_GRANT_TTL_MS);
  }

  /**
   * The support page's press (`POST /v1/email/unlock`, D866): the grant of `grantHash` for `addrKey` becomes `active`
   * (again: pressing twice changes nothing). `used` once a start took it, `expired` past its 24 h, `unknown` when there
   * is none for this address (never issued, or swept).
   */
  activateGrant(grantHash: string, addrKey: string, now: number = Date.now()): GrantActivation {
    for (const [key, v] of this.kv().list<unknown>({ prefix: `ugrant:${grantHash}@` })) {
      if (!isGrant(v) || v.addrKey !== addrKey) continue;
      if (Number(key.slice(key.lastIndexOf('@') + 1)) + UNLOCK_GRANT_TTL_MS <= now) return 'expired';
      if (v.state === 'used') return 'used';
      if (v.state === 'mailed') this.setGrant(key, 'active');
      return 'active';
    }
    return 'unknown';
  }

  /** Staff revocation (`admin/revoke-tickets`): every live device ticket of this exact address. */
  async revokeTickets(addrKey: string, now: number = Date.now()): Promise<void> {
    this.kv().delete(ticketsKey(addrKey));
    await this.sweepAt(now + DAY);
  }

  // ---- a recipient domain (the `dom:` object) ----

  /** The domain's cap today: the base plus 2 per verified login over the trailing 7 UTC days (today included). */
  private domainCap(now: number): number {
    const d = this.day(now);
    let verified = 0;
    for (let i = 0; i < DOMAIN_VERIFIED_DAYS; i++) verified += this.kv().get<number>(verifiedKey(d - i * DAY)) ?? 0;
    return Math.min(DOMAIN_SENDS_MAX, DOMAIN_SENDS_BASE + DOMAIN_SENDS_PER_VERIFIED * verified);
  }

  /**
   * One code mail to this domain: refused at the domain's cap for today (`domain`) or when one of the requester's
   * prefixes has used its 20% share of it (`prefix`). `prefixes` are hashes, never raw addresses. `filled`: this mail
   * reached the cap (the worker logs `email_domain_cap`).
   */
  async reserveDomain(prefixes: string[], now: number = Date.now()): Promise<DomainReserved> {
    const cap = this.domainCap(now);
    const total = this.slot({ ...DOMAIN_SENDS_WINDOW, max: cap }, now);
    if (total.count >= total.l.max) return { ok: false, limit: 'domain' };
    const share = { ...DOMAIN_PREFIX_WINDOW, max: Math.max(1, Math.floor(cap * DOMAIN_PREFIX_SHARE)) };
    const own = prefixes.map((p) => this.slot(share, now, `p:${p}:`));
    if (this.firstFull(own, now)) return { ok: false, limit: 'prefix' };
    const keys = this.count([total, ...own]);
    await this.sweepAt(now + DAY);
    return { ok: true, reservation: { keys }, filled: total.count + 1 >= total.l.max, cap };
  }

  /**
   * A challenge to this domain verified: its mails' places come back and, when it reserved one (an owner's challenge
   * never does) and its mailbox hasn't verified here today, the login raises the cap for 7 days: distinct mailboxes a
   * day, never past DOMAIN_SENDS_MAX (scan of the re-check).
   */
  async domainVerified(reservations: Reservation[], mailboxKey: string, now: number = Date.now()): Promise<void> {
    if (reservations.length === 0) return;
    for (const r of reservations) this.refund(r);
    const d = this.day(now);
    const seen = `vm:${mailboxKey}@${d}`;
    if (this.kv().get(seen) === undefined) {
      this.kv().put(seen, 1);
      const k = verifiedKey(d);
      this.kv().put(k, (this.kv().get<number>(k) ?? 0) + 1);
    }
    await this.sweepAt(now + DAY);
  }

  // ---- cleanup ----

  private async sweepAt(untilMs: number): Promise<void> {
    // The staff directory's methods use `dirAlarm` instead (never past a due alert, no write a call).
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current < untilMs) await this.ctx.storage.setAlarm(untilMs + 1);
  }

  /** Deletes ended windows, locks, challenges, staff logs, revocations and old verified counts; an empty object holds nothing. */
  override async alarm(): Promise<void> {
    const kv = this.kv();
    // The staff directory's daily alert first (a `staff-dir:` object only has these keys): it never throws.
    if (kv.get(DIR_WHO_KEY) !== undefined || this.dirAlertDue() !== null) await this.directoryAlerts(Date.now());
    const now = Date.now();
    let next = 0;
    const keepUntil = (key: string, until: number) => {
      if (until <= now) kv.delete(key);
      else next = Math.max(next, until);
    };
    for (const [key, value] of kv.list<unknown>()) {
      if (key === LIVE_KEY) {
        const live = (value as number[]).filter((t) => t > now);
        if (live.length) {
          kv.put(key, live);
          next = Math.max(next, ...live);
        } else kv.delete(key);
      } else if (key.startsWith('staff-log:')) {
        const log = (value as number[]).filter((t) => t > now - THIRTY_DAYS_MS);
        if (log.length) {
          kv.put(key, log);
          next = Math.max(next, Math.min(...log) + THIRTY_DAYS_MS);
        } else kv.delete(key);
      } else if (key.startsWith('lock:')) keepUntil(key, value as number);
      else if (key === SEEN_KEY) keepUntil(key, (value as number) + RETURNING_MAILBOX_MS);
      else if (key.startsWith('tickets:')) {
        const live = (value as TicketEntry[]).filter((t) => t.issuedAtMs + THIRTY_DAYS_MS > now);
        if (live.length) {
          kv.put(key, live);
          next = Math.max(next, Math.min(...live.map((t) => t.issuedAtMs)) + THIRTY_DAYS_MS);
        } else kv.delete(key);
      }
      else if (key.startsWith('verified@')) keepUntil(key, Number(key.slice(9)) + (DOMAIN_VERIFIED_DAYS + 1) * DAY);
      else if (key === DIR_CHECK_KEY) next = Math.max(next, value as number);
      else if (key === DIR_WHO_KEY) {
        // The staff address: kept only as long as the object's other directory state (at most three days after its
        // last day with a read: an alert's state; else two), and deleted with the object when nothing else is left.
      }
      else if (key === DIR_STATE_KEY) {
        // The day's rows and yesterday's (the alarm may still claim yesterday's alert): until two days after its day.
        const day = (value as Partial<DirState> | null)?.day;
        if (typeof day === 'number' && Number.isFinite(day)) keepUntil(key, day + 2 * DAY);
        else kv.delete(key);
      }
      else if (key.startsWith(DIR_ALERT_PREFIX)) {
        // Kept while it is still to be sent, and DIRECTORY_ALERT_DELIVERY.keepMs after its day starts.
        const until = Number(key.slice(DIR_ALERT_PREFIX.length)) + DIRECTORY_ALERT_DELIVERY.keepMs;
        if (isAlertState(value) && alertPending(value)) next = Math.max(next, until);
        else keepUntil(key, until);
      }
      else {
        // Every other entry is keyed `…@<window start>` with a window of at most a day.
        const start = Number(key.slice(key.lastIndexOf('@') + 1));
        if (!Number.isFinite(start)) kv.delete(key);
        else keepUntil(key, start + DAY);
      }
    }
    const due = this.dirAlertDue();
    if (due !== null) await this.ctx.storage.setAlarm(Math.max(now, Math.min(due, next > 0 ? next + 1 : due)));
    else if (next > 0) await this.ctx.storage.setAlarm(next + 1);
    else await this.ctx.storage.deleteAll();
  }
}
