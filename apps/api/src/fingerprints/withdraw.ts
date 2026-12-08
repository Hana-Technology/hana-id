// The withdrawal (D982; docs/instant-signin-spec.md "The withdrawal" and "Withdrawals held when too many arrive"):
//
//   POST /v1/wallets/fingerprints/withdraw  {sessionPublicKey, issuedAtMs, chain, address, sentToPage, shownInWindow,
//                                            signature}                                         → 200 {reported: true}
//
// Sent by a vault whose own derived address for a chain disagrees with the record (or with what the early check showed).
// Passport Home reports through its own route (home/fingerprint-withdraw.ts), with the same effect (`applyWithdrawal`).
//
// Checks, cheapest first: the vault gate and the per-IP limit, NOT the app's vault quota (counted before a caller proves
// anything, so anyone could use it up and stop reports arriving: review M5); the body; `issuedAtMs` within 5 minutes;
// the address in its chain's canonical form; the session key's signature over its own text (core
// `walletWithdrawMessage`); then its own limit, counted after the signature (WITHDRAW_PER_KEY a day per session key);
// then the session, live on chain in the app's scope. The row changed is that chain's only, under the session's own
// path as the chain stores it (never a path or user named in the body), key index 0, the current generation and
// derivation version 1, and only if the reported address differs from the row's (a report naming the row's own address
// changes nothing: a vault or Home reporting by mistake).
//
// What it changes (the spec's "Record states"): `pending`, `on_chain` or `confirmed` → `withdrawn`, or → `disputed`
// (keeping the state it had in `prior_state`) while the env's withdrawals are over their threshold; a report on a
// `disputed` row is counted and changes nothing; `refused` and `withdrawn` rows and missing rows change nothing.
// Withdrawals are taken whether or not the env's switch is on: they only take records out of service.
//
// The threshold (decision 19): more than max(WITHDRAW_THRESHOLD_MIN, 1% of the hour's lookups) withdrawals in a sliding
// hour. A withdrawal past it is held as `disputed`, the API sets the env's switch off (fingerprints/settings.ts) and
// raises `fingerprint_withdrawals_held` (critical, once per clock hour). Only staff resolve `disputed` rows (the
// playbook) and set the switch on again.
//
// Alerts: `fingerprint_mismatch` once per wallet and chain, when its row becomes `withdrawn` (the wallet's Support ID,
// the app, the chain, `sentToPage`, `shownInWindow`, the request id: never an address or a `sub`); held rows are
// covered by the held alert.
// There is no way back for a withdrawn row but a raised generation (decision 3: no staff restore).
//
// The answer is the same `{reported: true}` whatever happened to the row, so a report can't be used to probe a record.
// SECURITY: nothing here logs the body, an address, the path or a sub.
import {
  FINGERPRINT_GENERATION,
  type FingerprintChain,
  WALLET_FINGERPRINT_MAX_BODY,
  WALLET_FINGERPRINT_MESSAGE_WINDOW_MS,
  isCanonicalFingerprintAddress,
  isFingerprintChain,
  verifyWalletWithdraw,
} from '@hana-id/core/wallet-fingerprint';
import { formatSupportId } from '@hana-id/console-core';
import type { App } from '../apps.ts';
import type { Env } from '../env.ts';
import { type Ctx, done, lap, limiter, newCtx, reject } from '../handlers.ts';
import { readJson } from '../http.ts';
import { checkChainSession } from '../identity/token.ts';
import { log } from '../log.ts';
import { vaultApp, vaultIpLimit } from '../vault/endpoints.ts';
import { holdInstantSignin } from './settings.ts';
import { FINGERPRINT_DERIVATION_VERSION, FINGERPRINT_KEY_INDEX, bytesOf, exactly, hexOf, hourOf, isObj, isTime, pathWallet, securityEvent, walletRow } from './store.ts';

export const FINGERPRINT_WITHDRAW_ENDPOINT = '/v1/wallets/fingerprints/withdraw';

/** Withdrawals a session key may send a day (one per chain, with room for a retry). */
export const WITHDRAW_PER_KEY = 5;
/** The threshold's floor, and its share of the hour's lookups (decision 19's starting point). */
export const WITHDRAW_THRESHOLD_MIN = 10;
export const WITHDRAW_THRESHOLD_SHARE = 0.01;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type WithdrawOutcome = 'none' | 'same' | 'withdrawn' | 'disputed' | 'counted';

export interface Withdrawal {
  userId: string;
  scopeId: string;
  chain: FingerprintChain;
  /** The address the reporter derived for the chain (canonical). */
  address: string;
  source: 'vault' | 'home';
  /** The vault's app; null for Passport Home. */
  app: Pick<App, 'id' | 'org_id'> | null;
  sentToPage: boolean;
  shownInWindow: boolean;
  requestId: string;
  now: number;
}

/** The threshold for the hour ending at `now`: max(WITHDRAW_THRESHOLD_MIN, 1% of its lookups). */
export const withdrawThreshold = (lookups: number): number => Math.max(WITHDRAW_THRESHOLD_MIN, Math.floor(lookups * WITHDRAW_THRESHOLD_SHARE));

/** The effect of one withdrawal report (see the top of this file). Throws on a failed D1 read or write. */
export async function applyWithdrawal(env: Env, w: Withdrawal): Promise<WithdrawOutcome> {
  const row = await walletRow(env.DB, w.userId, w.chain);
  if (!row || row.state === 'refused' || row.state === 'withdrawn') return 'none';
  if (row.address === w.address) return 'same';
  if (row.state === 'disputed') {
    await env.DB.prepare('INSERT INTO fingerprint_withdrawals (at, held, source) VALUES (?1, 1, ?2)').bind(w.now, w.source).run();
    return 'counted';
  }
  const since = w.now - HOUR;
  const counts = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM fingerprint_withdrawals WHERE at > ?1) AS withdrawals, (SELECT COUNT(*) FROM wallet_lookups WHERE at > ?1) AS lookups')
    .bind(since)
    .first<{ withdrawals: number; lookups: number }>();
  const withdrawals = counts?.withdrawals ?? 0;
  const lookups = counts?.lookups ?? 0;
  const threshold = withdrawThreshold(lookups);
  const held = withdrawals + 1 > threshold;
  // A compare-and-swap on the state and address as read: a concurrent change wins, and this report then changes nothing.
  const where = 'user_id = ?1 AND key_index = ?2 AND generation = ?3 AND derivation_version = ?4 AND chain = ?5 AND state = ?6 AND address = ?7';
  const binds = [w.userId, FINGERPRINT_KEY_INDEX, FINGERPRINT_GENERATION, FINGERPRINT_DERIVATION_VERSION, w.chain, row.state, row.address];
  const update = held
    ? env.DB.prepare(`UPDATE wallet_fingerprints SET state = 'disputed', prior_state = ?6, disputed_at = ?8 WHERE ${where}`).bind(...binds, w.now)
    : env.DB.prepare(`UPDATE wallet_fingerprints SET state = 'withdrawn', withdrawn_at = ?8 WHERE ${where}`).bind(...binds, w.now);
  const changed = ((await update.run()).meta.changes ?? 0) === 1;
  if (!changed) return 'none';
  await env.DB.prepare('INSERT INTO fingerprint_withdrawals (at, held, source) VALUES (?1, ?2, ?3)').bind(w.now, held ? 1 : 0, w.source).run();
  const where_ = { appId: w.app?.id ?? null, orgId: w.app?.org_id ?? null, scopeId: w.scopeId };
  if (held) {
    let switchedOff = false;
    try {
      switchedOff = await holdInstantSignin(env, w.now, w.requestId);
    } catch {
      log({ event: 'instant_signin_hold_failed', requestId: w.requestId, code: 'internal' }, 'error');
    }
    const hour = hourOf(w.now);
    const ok = await securityEvent(env, {
      kind: 'fingerprint_withdrawals_held',
      idParts: [String(hour)],
      now: w.now,
      ...where_,
      detail: { windowStart: hour, withdrawalsInHour: withdrawals + 1, lookupsInHour: lookups, threshold, switchedOff, chain: w.chain, source: w.source, requestId: w.requestId },
    });
    log({ event: 'fingerprint_withdrawal', requestId: w.requestId, appId: w.app?.id, outcome: 'ok', code: 'held', what: w.chain }, 'error');
    if (!ok) log({ event: 'fingerprint_alert_failed', requestId: w.requestId, code: 'fingerprint_withdrawals_held' }, 'error');
    return 'disputed';
  }
  // The wallet's Support ID (as Home's mismatch alert has it, D967): what staff look the person up by, and what a
  // database restore's replay finds the wallet with (the playbook `instant-signin-after-restore`). Null if unreadable.
  let supportId: string | null = null;
  try {
    const u = await env.DB.prepare('SELECT support_code FROM end_users WHERE user_id = ?1').bind(w.userId).first<{ support_code: string }>();
    supportId = u ? formatSupportId(u.support_code) : null;
  } catch {
    supportId = null;
  }
  const ok = await securityEvent(env, {
    kind: 'fingerprint_mismatch',
    idParts: [w.userId, w.chain, String(FINGERPRINT_GENERATION)],
    now: w.now,
    ...where_,
    detail: { supportId, chain: w.chain, source: w.source, sentToPage: w.sentToPage, shownInWindow: w.shownInWindow, priorState: row.state, requestId: w.requestId },
  });
  log({ event: 'fingerprint_withdrawal', requestId: w.requestId, appId: w.app?.id, outcome: 'ok', code: 'withdrawn', what: w.chain }, 'warn');
  if (!ok) log({ event: 'fingerprint_alert_failed', requestId: w.requestId, code: 'fingerprint_mismatch' }, 'error');
  return 'withdrawn';
}

interface WithdrawRequest {
  sessionPk: Uint8Array;
  issuedAtMs: number;
  chain: FingerprintChain;
  address: string;
  sentToPage: boolean;
  shownInWindow: boolean;
  signature: Uint8Array;
}

const FIELDS = ['sessionPublicKey', 'issuedAtMs', 'chain', 'address', 'sentToPage', 'shownInWindow', 'signature'] as const;

/** Exactly the documented body, each field well formed (the address checked for its chain later); null otherwise. */
export function toWithdrawRequest(body: unknown): WithdrawRequest | null {
  if (!isObj(body) || !exactly(body, FIELDS)) return null;
  const sessionPk = bytesOf(body.sessionPublicKey, 32);
  const signature = bytesOf(body.signature, 64);
  const { issuedAtMs, chain, address, sentToPage, shownInWindow } = body;
  if (!sessionPk || !signature || !isTime(issuedAtMs) || !isFingerprintChain(chain)) return null;
  if (typeof address !== 'string' || address.length === 0 || address.length > 64) return null;
  if (typeof sentToPage !== 'boolean' || typeof shownInWindow !== 'boolean') return null;
  return { sessionPk, issuedAtMs, chain, address, sentToPage, shownInWindow, signature };
}

/** A per-session-key count, after the signature: one RateLimiter object per key (`fingerprint-key:<hex>`). */
export async function perKeyLimit(env: Env, ctx: Ctx, sessionPk: Uint8Array, name: 'withdraw' | 'confirm' | 'discard', max: number): Promise<Response | null> {
  try {
    const hit = await limiter(env, `fingerprint-key:${hexOf(sessionPk)}`).hit([{ name, windowMs: DAY, max }]);
    if (!hit.ok) return reject(ctx, 429, 'rate_limited', `Rate limit exceeded (${name} per session key)`, { 'retry-after': String(hit.retryAfterS) });
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  return null;
}

export async function handleFingerprintWithdraw(request: Request, env: Env, requestId: string): Promise<Response> {
  const ctx = newCtx(env, requestId, FINGERPRINT_WITHDRAW_ENDPOINT, request);
  const gate = await vaultApp(request, env, ctx);
  if (!gate.ok) return gate.response;
  const { app } = gate;
  const ipLimited = await vaultIpLimit(request, env, ctx, app);
  if (ipLimited) return ipLimited;

  const parsed = await readJson(request, WALLET_FINGERPRINT_MAX_BODY);
  if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
  const req = toWithdrawRequest(parsed.body);
  if (!req) return reject(ctx, 400, 'bad_request', 'Body must be {sessionPublicKey: 32 bytes, issuedAtMs, chain: stellar|evm|near, address, sentToPage, shownInWindow, signature: 64 bytes}');
  const now = Date.now();
  if (Math.abs(now - req.issuedAtMs) > WALLET_FINGERPRINT_MESSAGE_WINDOW_MS) return done(ctx, 400, { error: 'The report is too old or too new', code: 'stale_report', serverTimeMs: now });
  if (!isCanonicalFingerprintAddress(req.chain, req.address)) return reject(ctx, 400, 'bad_request', "address must be in its chain's canonical form");
  const message = { env: env.ENV_NAME, signer: env.SIGNER_ACCOUNT, appId: app.id, scopeId: app.scope_id, sessionPublicKey: req.sessionPk, issuedAtMs: req.issuedAtMs };
  if (!verifyWalletWithdraw(message, { chain: req.chain, address: req.address, sentToPage: req.sentToPage, shownInWindow: req.shownInWindow }, req.signature)) {
    return reject(ctx, 401, 'invalid_signature', 'Invalid session signature');
  }
  const keyLimited = await perKeyLimit(env, ctx, req.sessionPk, 'withdraw', WITHDRAW_PER_KEY);
  if (keyLimited) return keyLimited;
  lap(ctx, 'checks');

  const chain = await checkChainSession(env, ctx, app, req.sessionPk, now);
  if (!chain.ok) return chain.response;
  lap(ctx, 'session');
  const wallet = await pathWallet(env, app.scope_id, chain.session.path);
  if (!wallet) return done(ctx, 200, { reported: true });
  try {
    await applyWithdrawal(env, { userId: wallet.userId, scopeId: app.scope_id, chain: req.chain, address: req.address, source: 'vault', app, sentToPage: req.sentToPage, shownInWindow: req.shownInWindow, requestId, now });
  } catch {
    return reject(ctx, 503, 'fingerprints_unavailable', 'Could not record the report, try again');
  }
  lap(ctx, 'd1');
  return done(ctx, 200, { reported: true });
}
