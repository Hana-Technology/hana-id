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
// 3. THE STOP. PASSKEY_MISMATCH.perIpHour from one IP address in a clock hour: that address's passkey relays are
//    refused for an hour. PASSKEY_MISMATCH.perAppHour in an app in a clock hour: passkey relays for that app stop
//    (`passkey_relay_stops`) until staff clear the row (docs/operations.md "Passkey relays stopped for an app").
//
// What is stored: `passkey_seen` holds a hash of (app, the key's fingerprint), never the fingerprint, the `sub`, the
// credential id or the key. Events and logs carry the app, the public transaction hash and counts, nothing of a proof.
import { hex, sha256 } from '../bytes.ts';
import { eventId } from '../changes/guard.ts';
import type { Env } from '../env.ts';
import { ipKey, limiter } from '../handlers.ts';
import { log } from '../log.ts';
import type { Limit } from '../rate-limiter.ts';
import type { RelayResult } from '../relayer-key.ts';
import { signerPanic } from '../panics.ts';
import { usageDay } from '../apps.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * First-time passkey identities whose relay is attempted (D972: this build's figures, for the Tech Lead to confirm;
 * the spec moves them to the manifest with piece 7).
 */
export const PASSKEY_FIRST_TIME = { perIpHour: 10, perAppHour: 100, perAppDay: 500, alarmPct: 80 } as const;
/** Proofs the API accepted and the contract refused: the count that blocks an IP address for an hour, and the count that stops an app. */
export const PASSKEY_MISMATCH = { perIpHour: 3, perAppHour: 5 } as const;
/** How long an IP address past PASSKEY_MISMATCH.perIpHour is refused. */
export const PASSKEY_IP_BLOCK_MS = HOUR;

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
const IP_BLOCK_MARK = 'passkey-mismatch-block';

export const passkeyFirstLimiterKey = (appId: string): string => `passkey-first:${appId}`;
export const passkeyMismatchLimiterKey = (appId: string): string => `passkey-mismatch:${appId}`;

const SEEN_DOMAIN = 'hana-id/api/passkey-seen/v1';

/** The `passkey_seen` key of a passkey in an app: a hash, so the table holds no fingerprint or `sub`. */
export async function passkeySeenKey(appId: string, keyId: Uint8Array): Promise<string> {
  return hex(await sha256(new TextEncoder().encode(`${SEEN_DOMAIN}\u0000${appId}\u0000${hex(keyId)}`)));
}

export interface PasskeyStanding {
  /** Passkey relays are stopped for the app (`passkey_relay_stops`). */
  stopped: boolean;
  /** This passkey has signed in to the app before (`passkey_seen`). */
  seen: boolean;
}

/** One D1 round trip: the app's stop and the passkey's row. Throws when D1 can't answer (the caller refuses). */
export async function passkeyStanding(db: D1Database, appId: string, seenKey: string): Promise<PasskeyStanding> {
  const [stop, seen] = await db.batch<{ ok: number }>([
    db.prepare('SELECT 1 AS ok FROM passkey_relay_stops WHERE app_id = ?1').bind(appId),
    db.prepare('SELECT 1 AS ok FROM passkey_seen WHERE app_id = ?1 AND key_hash = ?2').bind(appId, seenKey),
  ]);
  return { stopped: (stop?.results.length ?? 0) > 0, seen: (seen?.results.length ?? 0) > 0 };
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

/** hana-signer panics that are a state of the chain, not a verdict on the proof: never a verifier mismatch. */
const STATE_PANICS: readonly string[] = ['Session key already in use', 'Paused'];

/**
 * Whether a failed passkey relay is a proof this API accepted and the contract refused. PROVISIONAL (D972): the
 * contract's passkey panics are not written yet, so this is "every refusal in the signer's own receipt except the
 * known states" (a link state, a session key in use, a pause). When the contract piece fixes its panic texts this
 * becomes the list of the proof checks' panics. Erring this way can stop an app's passkey relays on a refusal that was
 * not the verifier's (the registry changing under a cached read, say); it never lets the relayer keep paying.
 */
export function isPasskeyVerifierMismatch(env: Pick<Env, 'SIGNER_ACCOUNT'>, result: Failure): boolean {
  if (result.code !== 'contract_rejected' || result.executor !== env.SIGNER_ACCOUNT) return false;
  if (signerPanic(env, result)) return false;
  return !STATE_PANICS.some((p) => result.error.includes(p));
}

/**
 * Records one verifier mismatch: a `passkey_verifier_mismatch` security event (one per transaction), the IP address's
 * count (its PASSKEY_MISMATCH.perIpHour-th in a clock hour blocks the address for PASSKEY_IP_BLOCK_MS) and the app's
 * (its PASSKEY_MISMATCH.perAppHour-th stops the app's passkey relays until staff clear the row). Never throws: the
 * request's own answer is already decided.
 */
export async function recordPasskeyMismatch(env: Env, request: Request, app: { id: string; org_id: string | null; scope_id: string }, nearTx: string | undefined, now: number, requestId?: string): Promise<void> {
  log({ event: 'passkey_verifier_mismatch', requestId, appId: app.id, endpoint: '/v1/login', nearTx }, 'error');
  let stopped = false;
  try {
    const hit = await limiter(env, passkeyMismatchLimiterKey(app.id)).hit(APP_MISMATCH, now);
    if (!hit.ok) {
      await env.DB.prepare('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches) VALUES (?1, ?2, ?3) ON CONFLICT (app_id) DO NOTHING').bind(app.id, now, PASSKEY_MISMATCH.perAppHour).run();
      stopped = true;
      log({ event: 'passkey_relays_stopped', requestId, appId: app.id, endpoint: '/v1/login' }, 'error');
    }
  } catch {
    log({ event: 'passkey_alarm_failed', requestId, appId: app.id, endpoint: '/v1/login', what: 'app_mismatch_count' }, 'error');
  }
  try {
    const ip = limiter(env, ipKey(request));
    const hit = await ip.hit(IP_MISMATCH, now);
    if (!hit.ok) await ip.reserve(IP_BLOCK_MARK, now + PASSKEY_IP_BLOCK_MS, now);
  } catch {
    log({ event: 'passkey_alarm_failed', requestId, appId: app.id, endpoint: '/v1/login', what: 'ip_mismatch_count' }, 'error');
  }
  try {
    await env.DB.prepare("INSERT INTO security_events (id, detected_at, kind, org_id, app_id, scope_id, detail_json) VALUES (?1, ?2, 'passkey_verifier_mismatch', ?3, ?4, ?5, ?6) ON CONFLICT (id) DO NOTHING")
      .bind(await eventId('passkey_verifier_mismatch', app.id, nearTx ?? `${requestId ?? ''}:${now}`), now, app.org_id, app.id, app.scope_id, JSON.stringify({ nearTx: nearTx ?? null, stopped, stopAfter: PASSKEY_MISMATCH.perAppHour }))
      .run();
  } catch {
    log({ event: 'passkey_alarm_failed', requestId, appId: app.id, endpoint: '/v1/login', what: 'verifier_mismatch' }, 'error');
  }
}
