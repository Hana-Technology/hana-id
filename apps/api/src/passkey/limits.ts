// The brakes on passkey identities that cost nothing to make (docs/passkey-spec.md "Abuse: identities that cost
// nothing"; D972). A passkey needs no device, account or mailbox, so a script can make "users" without limit. No
// wallet is at risk from that; what a script can spend is the relayer's gas, the MPC's work and the contract's
// storage. Three brakes, all here:
//
// 1. FIRST-TIME LIMIT. A proof is "first-time" when it is a registering proof, or comes from a passkey this API has
//    not seen succeed in the app (`passkey_seen`, migration 0039). First-time proofs count per IP address (across
//    apps) and per app, WHEN A RELAY IS ATTEMPTED, not when it succeeds: a proof the API accepts and the contract
//    refuses still uses the limit up. Past PASSKEY_FIRST_TIME.alarmPct of an app's hour, one
//    `passkey_first_time_high` security event per window. Existing users (seen passkeys, ordinary proofs) never count.
// 2. VERIFIER MISMATCH. A proof this API verified and the contract then refused should not exist (the tests run the
//    same inputs through both). Each one is a `passkey_verifier_mismatch` security event, and counts against the
//    caller's IP address and the app.
//    Only a refusal of the contract's own passkey check counts (isPasskeyVerifierMismatch, PASSKEY_VERIFIER_PANICS):
//    the session's times, the registry, a link state, a pause and the like are not verdicts on a proof, and neither
//    is the check's refusal of a proof's time (a slow relay can run past a proof's end) or of its web address or
//    passkey domain (this API's read of the contract's list is cached for a minute; an owner's removal is no attack).
// 3. THE BLOCK AND THE STOP. PASSKEY_MISMATCH.perIpHour from one IP address in a clock hour: that address's passkey
//    relays are refused for an hour. An APP is stopped by a row in `passkey_relay_stops`: one a person wrote (it holds
//    until deleted), or an automatic one, which lifts by itself after an hour: PASSKEY_MISMATCH.perAppHour
//    mismatches for one app in a clock hour write it (the Tech Lead, 2026-12-07, D972; on since the contract's
//    passkey check and its refusal texts exist, D1003; docs/operations.md "Passkey brakes").
// 4. OPEN RELAYS. Every passkey relay, first-time or not, takes a slot per IP address and per app before it is sent
//    (reservePasskeyRelay), so requests sent side by side cannot outrun counts 2 and 3, which are written after the
//    relay. A slot is a lease that ends by itself after PASSKEY_OPEN_LEASE_MS, and is settled on every path
//    (settledPasskeyRelay): a caller who hangs up mid-relay cannot keep slots.
//
// What is stored: `passkey_seen` holds a hash of (app, the key's fingerprint), never the fingerprint, the `sub`, the
// credential id or the key. Events and logs carry the app, the public transaction hash and counts, nothing of a proof.
import { hex, sha256 } from '../bytes.ts';
import { eventId } from '../changes/guard.ts';
import type { Env } from '../env.ts';
import { ipKey, limiter } from '../handlers.ts';
import { log } from '../log.ts';
import type { Limit, RateLimiter } from '../rate-limiter.ts';
import type { RelayResult } from '../relayer-key.ts';
import { signerPanic } from '../panics.ts';
import type { AddressVerdict } from './chain.ts';
import { PASSKEY_REFUSAL_TEXTS } from './verifier-panics.ts';
import { usageDay } from '../apps.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * First-time passkey identities whose relay is attempted (D972). Per IP address 30 an hour (the Tech Lead,
 * 2026-12-07; people behind one office or mobile network share an address). Per app 100 an hour and 500 a day, to be
 * confirmed with each partner at onboarding. The spec moves them to the manifest with piece 7.
 */
export const PASSKEY_FIRST_TIME = { perIpHour: 30, perAppHour: 100, perAppDay: 500, alarmPct: 80 } as const;
/**
 * Proofs the API accepted and the contract refused: the count that blocks an IP address for an hour, and the count
 * at which an app's event says `overThreshold` and the app's passkey sign-ins stop for PASSKEY_AUTO_STOP_MS.
 */
export const PASSKEY_MISMATCH = { perIpHour: 3, perAppHour: 5 } as const;
/** How long an IP address past PASSKEY_MISMATCH.perIpHour is refused. */
export const PASSKEY_IP_BLOCK_MS = HOUR;
/** An automatic stop lifts by itself this long after it was written. A person's stop has no end. */
export const PASSKEY_AUTO_STOP_MS = HOUR;
/**
 * The passkey check's two refusals about a proof's TIME. They are never a mismatch (D1003): this API takes a proof
 * with PASSKEY_RELAY_MARGIN_MS (60 s) left, and a relay may run PASSKEY_RELAY_DEADLINE_MS, a fresh retry included,
 * so a slow relay alone can land a good proof after its end (docs/passkey-spec.md "Before the switch goes on" 2).
 * Counting them would let slowness block an address or stop an app. A test holds both in the generated list.
 */
export const PASSKEY_TIME_REFUSALS: readonly string[] = ['The passkey proof has expired', 'The passkey proof expires too far ahead'];
/**
 * The passkey check's two refusals that depend on the contract's ADDRESS LIST, which this API reads through a cache
 * of up to PASSKEY_CONFIG_TTL_MS (chain.ts): for that long after the owner drops an address, an isolate can accept a
 * proof for it that the contract refuses. So the text alone is no verdict (D1003, after the security review of
 * PR 292): an owner's own removal must not block addresses or stop an app. But a real difference between the two
 * checks of an address would give exactly these texts, so each one is settled on a FRESH read of the list
 * (login.ts, chain.ts `passkeyAddressVerdict`): the proof's pair still in force on both providers, read at or after
 * the refusal's block, is a verifier mismatch, recorded and counted like any other
 * (PASSKEY_VERIFIER_PANICS_WITH_ADDRESS); anything else, every doubt included, is an uncounted record
 * (`recordPasskeyAddressRefusal`). A test holds both in the generated list.
 */
export const PASSKEY_STATE_REFUSALS: readonly string[] = ['The client data names a web address that is not allowed', 'The authenticator data names another passkey domain'];
/** The refusals of the contract's passkey check that are no verdict on a proof: the two about time, the two about the address list. */
export const PASSKEY_UNCOUNTED_REFUSALS: readonly string[] = [...PASSKEY_TIME_REFUSALS, ...PASSKEY_STATE_REFUSALS];
/**
 * THE POSITIVE LIST (the Tech Lead, 2026-12-07, D972; filled by the contract piece, D1003). The refusal texts of the
 * contract's own passkey check (verifier-panics.ts, generated from `Refusal::message` in the contract's source and
 * held current by a test), less the two about time and the two about the address list. The contract refuses a proof with exactly one of them and
 * reuses none of its other texts for it (a test), so these are the only refusals that are a verdict on a proof: the
 * only ones that count as a mismatch, block an address, or stop an app automatically (PASSKEY_MISMATCH.perAppHour for
 * one app in a clock hour write a stop that lifts after PASSKEY_AUTO_STOP_MS).
 */
export const PASSKEY_VERIFIER_PANICS: readonly string[] = PASSKEY_REFUSAL_TEXTS.filter((t) => !PASSKEY_UNCOUNTED_REFUSALS.includes(t));
/** The list a confirmed address refusal is counted with: the positive list and the two address refusals. */
export const PASSKEY_VERIFIER_PANICS_WITH_ADDRESS: readonly string[] = [...PASSKEY_VERIFIER_PANICS, ...PASSKEY_STATE_REFUSALS];
/** Whether a refusal is one of the contract's own passkey refusals. */
export const isListedPasskeyRefusal = (error: string, listed: readonly string[] = PASSKEY_VERIFIER_PANICS): boolean => listed.some((p) => error.includes(p));

const IP_FIRST: Limit[] = [{ name: 'passkey-first:hour', windowMs: HOUR, max: PASSKEY_FIRST_TIME.perIpHour }];
const APP_FIRST_ALARM = 'hour:alarm';
const APP_FIRST: Limit[] = [
  { name: 'hour', windowMs: HOUR, max: PASSKEY_FIRST_TIME.perAppHour },
  { name: 'day', windowMs: DAY, max: PASSKEY_FIRST_TIME.perAppDay },
  { name: APP_FIRST_ALARM, windowMs: HOUR, max: Math.floor((PASSKEY_FIRST_TIME.perAppHour * PASSKEY_FIRST_TIME.alarmPct) / 100), soft: true },
];
// A window's max is one below the count that trips it: the hit that is refused is the one that trips.
const IP_MISMATCH: Limit[] = [{ name: 'passkey-mismatch:hour', windowMs: HOUR, max: PASSKEY_MISMATCH.perIpHour - 1 }];
const APP_MISMATCH: Limit[] = [{ name: 'hour', windowMs: HOUR, max: PASSKEY_MISMATCH.perAppHour - 1 }];
// The listed refusals alone (the ones that may stop an app), counted apart from the hour's every mismatch.
const APP_LISTED: Limit[] = [{ name: 'listed:hour', windowMs: HOUR, max: PASSKEY_MISMATCH.perAppHour - 1 }];
// Uncounted address refusals whose event is left for the admin feed to email: one per app, per reason, per clock
// hour. Per reason, so that a harmless first row (`address_not_in_force` after an owner removal) does not silence a
// more telling one (`address_list_disagrees`, `address_read_before_refusal`) for the rest of the hour.
const uncountedAlertLimit = (reason: AddressRefusalReason): Limit[] => [{ name: `uncounted-alert:${reason}:hour`, windowMs: HOUR, max: 1 }];
/** The IP address's block after a verifier mismatch (a limiter mark): /v1/login and the lookup read it (D1088). */
export const IP_BLOCK_MARK = 'passkey-mismatch-block';
/**
 * Passkey relays that are open (sent, not yet answered), per IP address and per app; an address's slot is also kept
 * for an hour by a verifier mismatch. A slot is taken BEFORE every passkey relay, first-time or
 * not. So requests sent side by side cannot all pass a count that is only written afterwards: one address gets at
 * most `perIp` mismatches an hour however it times them, and an app has at most `perApp` open at once (which bounds
 * how far past PASSKEY_MISMATCH.perAppHour a burst from many addresses can run before an automatic stop).
 */
export const PASSKEY_OPEN = { perIp: PASSKEY_MISMATCH.perIpHour, perApp: 20 } as const;
/**
 * A passkey login's relay must be over this long after its slot was taken: the relayer starts nothing after it (no
 * first send, no retry, no failover to another key) and cuts every wait to fit (relayer-pool.ts `notAfterMs`). 150 s:
 * one whole attempt at its slowest ordinary pace (the broadcast's answer, up to 20 s on one endpoint, then the 60 s
 * outcome wait) leaves room for the one retry of a dropped or stale-nonce transaction; relays answer in a few seconds
 * otherwise. Without it one relay could run for minutes (three endpoints at 20 s each for the broadcast and for every
 * poll, a second attempt, a second key).
 */
export const PASSKEY_RELAY_DEADLINE_MS = 150_000;
/**
 * How long an open-relay slot lasts when nobody gives it back (the request was cancelled, the Worker was evicted),
 * counted from the moment the slot is taken: the relay's deadline, the 5 s its caller waits beyond it
 * (RELAY_DEADLINE_GRACE_MS), and 25 s for the settle itself. So a slot never ends while its own relay is still being
 * waited for; after it the slot frees itself.
 */
export const PASSKEY_OPEN_LEASE_MS = PASSKEY_RELAY_DEADLINE_MS + 30_000;
/** The lease names: on the address's limiter object (`ip:<ipSubject>`) and on the app's (passkeyOpenLimiterKey). */
export const PASSKEY_OPEN_IP_LEASE = 'passkey-open';
export const PASSKEY_OPEN_APP_LEASE = 'open';
export const passkeyOpenLimiterKey = (appId: string): string => `passkey-open:${appId}`;

export const passkeyFirstLimiterKey = (appId: string): string => `passkey-first:${appId}`;
export const passkeyMismatchLimiterKey = (appId: string): string => `passkey-mismatch:${appId}`;

const SEEN_DOMAIN = 'hana-id/api/passkey-seen/v1';

/** The `passkey_seen` key of a passkey in an app: a hash, so the table holds no fingerprint or `sub`. */
export async function passkeySeenKey(appId: string, keyId: Uint8Array): Promise<string> {
  return hex(await sha256(new TextEncoder().encode(`${SEEN_DOMAIN}\u0000${appId}\u0000${hex(keyId)}`)));
}

/**
 * Whether the app's passkey relays are stopped. Read BEFORE the proof is verified, so a stopped app costs no read of
 * the chain. Throws when D1 can't answer (the caller refuses).
 */
export async function passkeyStopped(db: D1Database, appId: string, now: number): Promise<boolean> {
  return (await db.prepare('SELECT 1 AS ok FROM passkey_relay_stops WHERE app_id = ?1 AND (expires_at IS NULL OR expires_at > ?2)').bind(appId, now).first()) !== null;
}

/** Whether this passkey has signed in to the app before. Throws when D1 can't answer (the caller refuses). */
export async function passkeySeen(db: D1Database, appId: string, seenKey: string): Promise<boolean> {
  return (await db.prepare('SELECT 1 AS ok FROM passkey_seen WHERE app_id = ?1 AND key_hash = ?2').bind(appId, seenKey).first()) !== null;
}

/**
 * Where a slot's two leases are, for a settle that comes later than the request (passkey/late.ts, D1097): the lease's
 * own random id and the two limiter objects' Durable Object ids (`DurableObjectId.toString()`), never their names (the
 * address's limiter is named by the IP address).
 */
export interface SlotLease {
  id: string;
  ipLimiter: string;
  slotLimiter: string;
}

export type RelaySlot =
  | { ok: true; /** The relay's deadline: PASSKEY_RELAY_DEADLINE_MS after the slot was taken. */ notAfterMs: number; settle: (mismatch: boolean) => Promise<void>; lease: SlotLease }
  | { ok: false; limit: 'ip' | 'app' };

/**
 * Takes one open-relay slot for this address and this app (PASSKEY_OPEN), atomically in each limiter object, before a
 * passkey relay. A slot is a LEASE: it ends by itself PASSKEY_OPEN_LEASE_MS after it was taken (this function's own
 * clock, not the request's start), longer than the relay can be waited for (`notAfterMs`), so a request that never
 * settles (cancelled by its caller, its Worker evicted, anything thrown on the way) holds its slots for that long and
 * no longer. `settle(false)` gives both back at once (the relay succeeded, was not sent, or failed for a reason that
 * is no verdict on the proof); `settle(true)` (a verifier mismatch) gives the app's back and keeps the address's for
 * PASSKEY_IP_BLOCK_MS. `settle` is safe to call twice (the first call counts). Refused by either, nothing is left
 * taken. Throws when a limiter can't be reached (the caller refuses: fail closed). A slot that can't be given back
 * ends with its lease.
 */
export async function reservePasskeyRelay(env: Env, request: Request, app: { id: string }, requestId?: string): Promise<RelaySlot> {
  const ip = limiter(env, ipKey(request));
  const appLimiter = limiter(env, passkeyOpenLimiterKey(app.id));
  const id = crypto.randomUUID();
  // The lease runs from now, the moment the slot is taken, not from the request's start (its checks came first).
  const now = Date.now();
  const until = now + PASSKEY_OPEN_LEASE_MS;
  const quietly = async (run: () => Promise<unknown>): Promise<void> => {
    try {
      await run();
    } catch {
      log({ event: 'rate_limit_unhit_failed', requestId, endpoint: '/v1/login' }, 'warn');
    }
  };
  if (!(await ip.lease(PASSKEY_OPEN_IP_LEASE, PASSKEY_OPEN.perIp, id, until, now))) return { ok: false, limit: 'ip' };
  let appTaken;
  try {
    appTaken = await appLimiter.lease(PASSKEY_OPEN_APP_LEASE, PASSKEY_OPEN.perApp, id, until, now);
  } catch (err) {
    await quietly(() => ip.unlease(PASSKEY_OPEN_IP_LEASE, id));
    throw err;
  }
  if (!appTaken) {
    await quietly(() => ip.unlease(PASSKEY_OPEN_IP_LEASE, id));
    return { ok: false, limit: 'app' };
  }
  let settled = false;
  return {
    ok: true,
    notAfterMs: now + PASSKEY_RELAY_DEADLINE_MS,
    lease: { id, ipLimiter: ip.id.toString(), slotLimiter: appLimiter.id.toString() },
    settle: async (mismatch) => {
      if (settled) return;
      settled = true;
      // The app's slot is only ever "in flight": a mismatch must not use an app's allowance up (that would be a stop
      // by another name). The address's is kept by a mismatch.
      await quietly(() => appLimiter.unlease(PASSKEY_OPEN_APP_LEASE, id));
      await quietly(() => (mismatch ? ip.holdLease(PASSKEY_OPEN_IP_LEASE, id, Date.now() + PASSKEY_IP_BLOCK_MS) : ip.unlease(PASSKEY_OPEN_IP_LEASE, id)));
    },
  };
}

/**
 * A passkey relay's answer with its slot settled on EVERY path, whoever is still listening. The chain "relay, then
 * settle (and `after`, the mismatch's record)" is handed to `exec.waitUntil` before it is awaited, so a caller who
 * hangs up mid-relay does not stop it: the slot is settled when the relay answers. A relay that throws settles the
 * slot as "no verdict" and throws on. What neither reaches (the Worker gone before the relay answered, or longer
 * after the hang-up than waitUntil allows) ends with the slot's lease.
 */
export function settledPasskeyRelay<T>(slot: Extract<RelaySlot, { ok: true }>, exec: Pick<ExecutionContext, 'waitUntil'> | undefined, relayed: Promise<T>, isMismatch: (result: T) => boolean | Promise<boolean>, after?: (result: T, mismatch: boolean) => Promise<void>): Promise<{ result: T; mismatch: boolean }> {
  const chain = relayed.then(
    async (result) => {
      let mismatch = false;
      try {
        // Awaited BEFORE the slot is settled: a verdict that needs a read (an address refusal, login.ts) holds the
        // address's slot exactly as any other mismatch does, so side-by-side requests can't outrun the count.
        mismatch = await isMismatch(result);
      } finally {
        await slot.settle(mismatch);
      }
      if (after) await after(result, mismatch).catch(() => undefined);
      return { result, mismatch };
    },
    async (err: unknown) => {
      await slot.settle(false);
      throw err;
    },
  );
  exec?.waitUntil(chain.catch(() => undefined));
  return chain;
}

/**
 * Whose address a record counts against: the request itself, or (a record made later than the request, passkey/late.ts)
 * the Durable Object id of the address's limiter, which the late-outcome queue holds instead of the address.
 */
export type PasskeyCaller = Request | { ipLimiter: string };

/** The rate limiter object of the caller's IP address. */
export function callerLimiter(env: Env, from: PasskeyCaller): DurableObjectStub<RateLimiter> {
  return from instanceof Request ? limiter(env, ipKey(from)) : env.RATE_LIMITER.get(env.RATE_LIMITER.idFromString(from.ipLimiter));
}

/**
 * Settles a slot from its lease alone, after its request is gone (passkey/late.ts, a late outcome): as `settle` does,
 * the app's slot given back, the address's given back or, on a mismatch, kept for PASSKEY_IP_BLOCK_MS from `now`. A
 * lease that has already ended is not given back twice; a mismatch keeps the address's slot either way. Never throws.
 */
export async function settleLease(env: Env, lease: SlotLease, mismatch: boolean, now: number, requestId?: string): Promise<void> {
  const quietly = async (run: () => Promise<unknown>): Promise<void> => {
    try {
      await run();
    } catch {
      log({ event: 'rate_limit_unhit_failed', requestId, endpoint: '/v1/login' }, 'warn');
    }
  };
  const ip = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromString(lease.ipLimiter));
  const slot = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromString(lease.slotLimiter));
  await quietly(() => slot.unlease(PASSKEY_OPEN_APP_LEASE, lease.id));
  await quietly(() => (mismatch ? ip.holdLease(PASSKEY_OPEN_IP_LEASE, lease.id, now + PASSKEY_IP_BLOCK_MS) : ip.unlease(PASSKEY_OPEN_IP_LEASE, lease.id)));
}

/** Whether this IP address is past its mismatch count (the block's marker, written by `recordPasskeyMismatch`). Throws when the limiter can't be reached. */
export async function passkeyIpBlocked(env: Env, request: Request, now: number): Promise<boolean> {
  return limiter(env, ipKey(request)).marked(IP_BLOCK_MARK, now);
}

export type FirstTimeHit = { ok: true; undo: () => Promise<void> } | { ok: false; limit: 'ip' | 'app'; retryAfterS: number };

/**
 * Counts one first-time proof whose relay is about to be attempted: the IP address's hour, then the app's hour and
 * day. Refused by either, nothing is left counted. `undo` takes the count back, for a request that is then not relayed
 * after all (the app's own quota refused it). Throws when a limiter can't be reached (the caller refuses: fail closed).
 */
export async function hitPasskeyFirstTime(env: Env, request: Request, app: { id: string; org_id: string | null; scope_id: string }, now: number, requestId?: string): Promise<FirstTimeHit> {
  const ip = limiter(env, ipKey(request));
  const appLimiter = limiter(env, passkeyFirstLimiterKey(app.id));
  const ipHit = await ip.hit(IP_FIRST, now);
  if (!ipHit.ok) return { ok: false, limit: 'ip', retryAfterS: ipHit.retryAfterS };
  const takeBackIp = async (): Promise<void> => {
    try {
      await ip.unhit(IP_FIRST, now);
    } catch {
      log({ event: 'rate_limit_unhit_failed', requestId, endpoint: '/v1/login' }, 'warn');
    }
  };
  let appHit;
  try {
    appHit = await appLimiter.hit(APP_FIRST, now);
  } catch (err) {
    await takeBackIp();
    throw err;
  }
  if (!appHit.ok) {
    await takeBackIp();
    return { ok: false, limit: 'app', retryAfterS: appHit.retryAfterS };
  }
  if (appHit.soft?.includes(APP_FIRST_ALARM)) await firstTimeAlarm(env, app, now, requestId);
  return {
    ok: true,
    undo: async () => {
      await takeBackIp();
      try {
        await appLimiter.unhit(APP_FIRST, now);
      } catch {
        log({ event: 'rate_limit_unhit_failed', requestId, endpoint: '/v1/login' }, 'warn');
      }
    },
  };
}

/** One `passkey_first_time_high` event per app and clock hour; the limiter stops naming the window once it is written. */
async function firstTimeAlarm(env: Env, app: { id: string; org_id: string | null; scope_id: string }, now: number, requestId?: string): Promise<void> {
  const windowStart = Math.floor(now / HOUR) * HOUR;
  try {
    await env.DB.prepare("INSERT INTO security_events (id, detected_at, kind, org_id, app_id, scope_id, detail_json) VALUES (?1, ?2, 'passkey_first_time_high', ?3, ?4, ?5, ?6) ON CONFLICT (id) DO NOTHING")
      .bind(await eventId('passkey_first_time_high', app.id, String(windowStart)), now, app.org_id, app.id, app.scope_id, JSON.stringify({ window: 'hour', windowStart, max: PASSKEY_FIRST_TIME.perAppHour, thresholdPct: PASSKEY_FIRST_TIME.alarmPct }))
      .run();
    await limiter(env, passkeyFirstLimiterKey(app.id)).markAlerted(APP_FIRST, [APP_FIRST_ALARM], now);
  } catch {
    // Not written: the next first-time hit past the threshold names the window again and tries again.
    log({ event: 'passkey_alarm_failed', requestId, appId: app.id, endpoint: '/v1/login', what: 'first_time_high' }, 'error');
  }
}

/**
 * After a passkey sign-in succeeded: the passkey is known in the app from now on (its later proofs are not
 * first-time), and `returned_at` is set by the first success on a later UTC day than the first (what the usage
 * ledger's `first_time` mark will read; the mark itself is a later part). Never throws.
 */
export async function recordPasskeySuccess(env: Env, appId: string, seenKey: string, now: number, requestId?: string): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO passkey_seen (app_id, key_hash, first_ok_at, first_ok_day) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (app_id, key_hash) DO UPDATE SET returned_at = ?3 WHERE passkey_seen.returned_at IS NULL AND passkey_seen.first_ok_day < ?4`,
    )
      .bind(appId, seenKey, now, usageDay(now))
      .run();
  } catch {
    // The passkey stays "first-time" for the limit until a later success is written: stricter, never laxer.
    log({ event: 'passkey_seen_write_failed', requestId, appId, endpoint: '/v1/login' }, 'error');
  }
}

type Failure = Extract<RelayResult, { ok: false }>;

/**
 * Whether a failed passkey relay is a proof this API accepted and the contract's PASSKEY CHECK refused: a refusal in
 * the signer's own receipt whose text is one of PASSKEY_VERIFIER_PANICS.
 *
 * Every other refusal the contract can give is no verdict on a proof: the session's times ("Session expiry must be
 * within 7 days"), a session key in use, the registry and the login-method refusals (a partner switching passkeys off
 * inside this API's cached registry read included), every link state, a pause, the proof's own time
 * (PASSKEY_TIME_REFUSALS), an address the owner has just dropped from the contract's list (PASSKEY_STATE_REFUSALS). A request anyone can build to make the contract refuse for a reason of its own therefore
 * never counts toward an address's block or an app's stop (it still costs the relayer a failed transaction; the
 * open-relay slots and the API's own checks of the same fields are what limit that). A text this API does not know
 * (the contract changed and the lists were not regenerated: the tests fail first) does not count either.
 */
/**
 * Whether a failed passkey relay was refused by the contract's passkey check for the proof's web address or passkey
 * domain (PASSKEY_STATE_REFUSALS): not a mismatch, and the sign that this isolate's cached read of the contract's
 * list is out of date.
 */
export function isPasskeyStateRefusal(env: Pick<Env, 'SIGNER_ACCOUNT'>, result: Failure): boolean {
  if (result.code !== 'contract_rejected' || result.executor !== env.SIGNER_ACCOUNT) return false;
  return isListedPasskeyRefusal(result.error, PASSKEY_STATE_REFUSALS);
}

export function isPasskeyVerifierMismatch(env: Pick<Env, 'SIGNER_ACCOUNT'>, result: Failure): boolean {
  if (result.code !== 'contract_rejected' || result.executor !== env.SIGNER_ACCOUNT) return false;
  if (signerPanic(env, result)) return false;
  return isListedPasskeyRefusal(result.error);
}

/**
 * Records one verifier mismatch: a `passkey_verifier_mismatch` security event (one per transaction) and the IP
 * address's count (its PASSKEY_MISMATCH.perIpHour-th in a clock hour blocks the address for PASSKEY_IP_BLOCK_MS).
 * The app's count marks the event (`overThreshold` from the PASSKEY_MISMATCH.perAppHour-th in a clock hour). An app
 * is stopped only by `refusal`s the contract's own passkey check gives (PASSKEY_VERIFIER_PANICS; every mismatch the
 * login handler records is one): the PASSKEY_MISMATCH.perAppHour-th of those in a clock hour writes a stop that
 * lifts by itself after PASSKEY_AUTO_STOP_MS, and never replaces a stop a person wrote.
 * `refusal` (the contract's text) is only compared, never stored or logged; `listed` is for tests of the stop. Never throws: the request's own answer is
 * already decided. `opts.late` (D1097): recorded by the late-outcome queue's cron, after the request was gone; the
 * event's detail and the log line say `late: true`, and everything else is the same.
 */
export async function recordPasskeyMismatch(env: Env, from: PasskeyCaller, app: { id: string; org_id: string | null; scope_id: string }, nearTx: string | undefined, refusal: string, now: number, requestId?: string, listed: readonly string[] = PASSKEY_VERIFIER_PANICS, opts: { late?: boolean } = {}): Promise<void> {
  const late = opts.late === true ? { late: true as const } : {};
  log({ event: 'passkey_verifier_mismatch', requestId, appId: app.id, endpoint: '/v1/login', nearTx, ...late }, 'error');
  let overThreshold = false;
  let stopped = false;
  try {
    const counts = limiter(env, passkeyMismatchLimiterKey(app.id));
    overThreshold = !(await counts.hit(APP_MISMATCH, now)).ok;
    if (isListedPasskeyRefusal(refusal, listed) && !(await counts.hit(APP_LISTED, now)).ok) {
      // A new stop, or one in place of an automatic stop that has ended; a stop in force (a person's, or a live
      // automatic one) is left as it is.
      const written = await env.DB.prepare(
        `INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches, expires_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (app_id) DO UPDATE SET stopped_at = excluded.stopped_at, mismatches = excluded.mismatches, expires_at = excluded.expires_at
         WHERE passkey_relay_stops.expires_at IS NOT NULL AND passkey_relay_stops.expires_at <= excluded.stopped_at`,
      )
        .bind(app.id, now, PASSKEY_MISMATCH.perAppHour, now + PASSKEY_AUTO_STOP_MS)
        .run();
      // True only when this call wrote the stop: with a stop already in force (a person's, or a live automatic one)
      // no row is written and the event says so.
      stopped = (written.meta.changes ?? 0) > 0;
      if (stopped) log({ event: 'passkey_relays_stopped', requestId, appId: app.id, endpoint: '/v1/login' }, 'error');
    }
  } catch {
    log({ event: 'passkey_alarm_failed', requestId, appId: app.id, endpoint: '/v1/login', what: 'app_mismatch_count' }, 'error');
  }
  try {
    const ip = callerLimiter(env, from);
    const hit = await ip.hit(IP_MISMATCH, now);
    if (!hit.ok) await ip.reserve(IP_BLOCK_MARK, now + PASSKEY_IP_BLOCK_MS, now);
  } catch {
    log({ event: 'passkey_alarm_failed', requestId, appId: app.id, endpoint: '/v1/login', what: 'ip_mismatch_count' }, 'error');
  }
  try {
    await env.DB.prepare("INSERT INTO security_events (id, detected_at, kind, org_id, app_id, scope_id, detail_json) VALUES (?1, ?2, 'passkey_verifier_mismatch', ?3, ?4, ?5, ?6) ON CONFLICT (id) DO NOTHING")
      .bind(await eventId('passkey_verifier_mismatch', app.id, nearTx ?? `${requestId ?? ''}:${now}`), now, app.org_id, app.id, app.scope_id, JSON.stringify({ nearTx: nearTx ?? null, overThreshold, threshold: PASSKEY_MISMATCH.perAppHour, stopped, ...late }))
      .run();
  } catch {
    log({ event: 'passkey_alarm_failed', requestId, appId: app.id, endpoint: '/v1/login', what: 'verifier_mismatch' }, 'error');
  }
}

/** Why an address refusal was not counted: every answer of chain.ts `passkeyAddressVerdict` but `in_force`. */
export type AddressRefusalReason = Exclude<AddressVerdict, 'in_force'>;

/**
 * The record of a relay the contract refused for the proof's web address or passkey domain (PASSKEY_STATE_REFUSALS)
 * that a fresh read of the contract's list did NOT confirm as a difference between the two checks. Nothing is
 * counted: no address is blocked and no app is stopped by it. It is written so that it is seen: a
 * `passkey_verifier_mismatch` security event whose detail says `counted: false` and why (no new event kind: the
 * table's kinds are fixed by a migration, and this is the same alarm's uncounted form), and an error log line
 * `passkey_address_refusal`. A burst of them with no owner change behind it is worth a person's look
 * (docs/playbooks.md `passkey-verifier-mismatch`).
 *
 * WHO IS TOLD. Every row is in the list of security events. The admin feed emails rows whose `notified_at` is
 * empty, and for a minute after the owner removes an address every sign-in from it makes one of these, so: the
 * FIRST uncounted row of an app WITH A GIVEN REASON in a clock hour is left for the feed (one alert per app per
 * reason per hour, so one reason never hides another), and the rest of that hour with that reason are written
 * already marked notified (listed, never emailed). The feed sends an uncounted row to the
 * security alias only, not to the partner's contacts (apps/admin/src/feed.ts): it is about the contract owner's
 * list, not the partner's app. If the hour's count can't be read the row is left for the feed (seen, not silenced).
 */
export async function recordPasskeyAddressRefusal(env: Env, app: { id: string; org_id: string | null; scope_id: string }, nearTx: string | undefined, reason: AddressRefusalReason, now: number, requestId?: string, opts: { late?: boolean } = {}): Promise<void> {
  const late = opts.late === true ? { late: true as const } : {};
  log({ event: 'passkey_address_refusal', requestId, appId: app.id, endpoint: '/v1/login', nearTx, code: reason, ...late }, 'error');
  let alert = true;
  try {
    alert = (await limiter(env, passkeyMismatchLimiterKey(app.id)).hit(uncountedAlertLimit(reason), now)).ok;
  } catch {
    log({ event: 'passkey_alarm_failed', requestId, appId: app.id, endpoint: '/v1/login', what: 'address_refusal_alert_count' }, 'error');
  }
  try {
    await env.DB.prepare("INSERT INTO security_events (id, detected_at, kind, org_id, app_id, scope_id, detail_json, notified_at) VALUES (?1, ?2, 'passkey_verifier_mismatch', ?3, ?4, ?5, ?6, ?7) ON CONFLICT (id) DO NOTHING")
      .bind(await eventId('passkey_verifier_mismatch', app.id, nearTx ?? `${requestId ?? ''}:${now}`), now, app.org_id, app.id, app.scope_id, JSON.stringify({ nearTx: nearTx ?? null, counted: false, reason, overThreshold: false, threshold: PASSKEY_MISMATCH.perAppHour, stopped: false, ...late }), alert ? null : now)
      .run();
  } catch {
    log({ event: 'passkey_alarm_failed', requestId, appId: app.id, endpoint: '/v1/login', what: 'address_refusal' }, 'error');
  }
}
