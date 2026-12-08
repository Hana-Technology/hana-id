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
// What it changes (the spec's "Record states"): a `pending` row → `withdrawn`, quietly (below); an established record
// (`on_chain` or `confirmed`) → `withdrawn`, or → `disputed` (keeping the state it had in `prior_state`) while its
// scope or the env is held; a report on a `disputed` row is logged and changes nothing; `refused` and `withdrawn` rows
// and missing rows change nothing. Withdrawals are taken whether or not the env's switch is on: they only take records
// out of service.
//
// The hold rules (decision 19, refined after a review found the first form could be tripped cheaply: anyone with a few
// sessions, even on their own `pending` rows, could switch the feature off for everyone). Over a sliding hour:
//   - Only established records count: a `pending` row was never on chain and never shown, so its withdrawal counts
//     for nothing and raises no alert. To count, a wallet must have had its entry written on chain.
//   - The unit is a wallet, not a request: each wallet counts once however many chains or reports (so an identity, a
//     Home identity or a session counts at most once per scope; a person counts at most once per scope they have a
//     wallet in).
//   - First the scope (its apps share its wallets, so this is also every app's cap): more than
//     max(HOLD_SCOPE_MIN, 1% of the scope's lookups in the hour) wallets → the scope is held: its lookups answer no,
//     its confirms confirm nothing, its withdrawals become `disputed`, one `fingerprint_withdrawals_held` alert (level
//     `scope`). Other scopes are untouched.
//   - Then the env: more than max(HOLD_ENV_MIN, 1% of the env's lookups in the hour) wallets, each scope counting at
//     most its own threshold and half the env's (so no one or two scopes can reach it), or HOLD_ENV_SCOPES scopes held
//     in the hour → the env is held (`*`), the API sets the env's switch off (an audit line, actor `api`), one alert
//     (level `environment`). A faulty vault or Home release shows up across scopes and trips this.
//   Holds stay until staff release them (`instant-signin:release <scope>`, `instant-signin:on` for the env) after
//   resolving the `disputed` rows (the playbook).
//
// Alerts: `fingerprint_mismatch` once per wallet and chain, when an established row becomes `withdrawn` (the wallet's
// Support ID, the app, the chain, `sentToPage`, `shownInWindow`, the request id: never an address or a `sub`); held
// rows are covered by the held alert.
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
import { ENV_HOLD, holdInstantSignin, holdsFor, setHold } from './settings.ts';
import { FINGERPRINT_DERIVATION_VERSION, FINGERPRINT_KEY_INDEX, bytesOf, exactly, hexOf, hourOf, isObj, isTime, pathWallet, securityEvent, walletRow } from './store.ts';

export const FINGERPRINT_WITHDRAW_ENDPOINT = '/v1/wallets/fingerprints/withdraw';

/** Withdrawals a session key may send a day (one per chain, with room for a retry). */
export const WITHDRAW_PER_KEY = 5;
/**
 * The hold rules' numbers (decision 19 as refined; see the top of this file). A scope is held past
 * max(HOLD_SCOPE_MIN, 1% of its hour's lookups) wallets; the env past max(HOLD_ENV_MIN, 1% of the env's hour's
 * lookups) wallets with each scope counting at most its own threshold and half the env's, or once HOLD_ENV_SCOPES
 * scopes were held in the hour.
 */
export const HOLD_SCOPE_MIN = 5;
export const HOLD_ENV_MIN = 10;
export const HOLD_SHARE = 0.01;
export const HOLD_ENV_SCOPES = 3;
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

/** A scope's (or, with `min` HOLD_ENV_MIN, the env's) threshold for an hour with `lookups` lookups. */
export const holdThreshold = (lookups: number, min = HOLD_SCOPE_MIN): number => Math.max(min, Math.floor(lookups * HOLD_SHARE));

export interface HoldCounts {
  /** This scope's distinct wallets with an established record withdrawn or held in the hour, this one included. */
  scopeWallets: number;
  scopeLookups: number;
  scopeThreshold: number;
  /** The env's count: each scope's distinct wallets, each scope counting at most its own threshold and half the env's. */
  envWallets: number;
  envLookups: number;
  envThreshold: number;
  /** Scopes held in the hour (this one included when this withdrawal holds it). */
  heldScopes: number;
}

/**
 * The hold rules' counts for the hour ending at `now`, as if this wallet's withdrawal were counted. One statement per
 * table, each over the `(scope_id, at)` / `at` indexes and two days of rows at most.
 */
export async function holdCounts(env: Pick<Env, 'DB'>, w: Pick<Withdrawal, 'userId' | 'scopeId' | 'now'>): Promise<HoldCounts> {
  const since = w.now - HOUR;
  const [perScope, lookups, alreadyCounted, holds] = await env.DB.batch([
    env.DB.prepare('SELECT scope_id, COUNT(DISTINCT user_id) AS n FROM fingerprint_withdrawals WHERE at > ?1 AND counted = 1 GROUP BY scope_id').bind(since),
    env.DB.prepare('SELECT scope_id, COUNT(*) AS n FROM wallet_lookups WHERE at > ?1 GROUP BY scope_id').bind(since),
    env.DB.prepare('SELECT 1 AS n FROM fingerprint_withdrawals WHERE at > ?1 AND counted = 1 AND scope_id = ?2 AND user_id = ?3 LIMIT 1').bind(since, w.scopeId, w.userId),
    env.DB.prepare('SELECT scope_id FROM fingerprint_holds WHERE held_at > ?1 AND scope_id <> ?2').bind(since, ENV_HOLD),
  ]);
  const wallets = new Map(((perScope?.results ?? []) as { scope_id: string; n: number }[]).map((r) => [r.scope_id, Number(r.n)]));
  if (!(alreadyCounted?.results ?? []).length) wallets.set(w.scopeId, (wallets.get(w.scopeId) ?? 0) + 1);
  const looked = new Map(((lookups?.results ?? []) as { scope_id: string; n: number }[]).map((r) => [r.scope_id, Number(r.n)]));
  const envLookups = [...looked.values()].reduce((a, b) => a + b, 0);
  const envThreshold = holdThreshold(envLookups, HOLD_ENV_MIN);
  // Each scope counts at most its own threshold and at most half the env's: no one or two scopes can trip the env.
  const share = Math.floor(envThreshold / 2);
  let envWallets = 0;
  for (const [scope, n] of wallets) envWallets += Math.min(n, holdThreshold(looked.get(scope) ?? 0), share);
  const scopeLookups = looked.get(w.scopeId) ?? 0;
  const heldNow = new Set(((holds?.results ?? []) as { scope_id: string }[]).map((r) => r.scope_id));
  const scopeWallets = wallets.get(w.scopeId) ?? 0;
  const scopeThreshold = holdThreshold(scopeLookups);
  if (scopeWallets > scopeThreshold) heldNow.add(w.scopeId);
  return { scopeWallets, scopeLookups, scopeThreshold, envWallets, envLookups, envThreshold, heldScopes: heldNow.size };
}

/** The effect of one withdrawal report (see the top of this file). Throws on a failed D1 read or write. */
export async function applyWithdrawal(env: Env, w: Withdrawal): Promise<WithdrawOutcome> {
  const row = await walletRow(env.DB, w.userId, w.chain);
  if (!row || row.state === 'refused' || row.state === 'withdrawn') return 'none';
  if (row.address === w.address) return 'same';
  const logRow = (held: boolean, counted: boolean) =>
    env.DB.prepare('INSERT INTO fingerprint_withdrawals (at, held, source, scope_id, user_id, counted) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(w.now, held ? 1 : 0, w.source, w.scopeId, w.userId, counted ? 1 : 0);
  if (row.state === 'disputed') {
    await logRow(true, false).run();
    return 'counted';
  }
  // A compare-and-swap on the state and address as read: a concurrent change wins, and this report then changes nothing.
  const where = 'user_id = ?1 AND key_index = ?2 AND generation = ?3 AND derivation_version = ?4 AND chain = ?5 AND state = ?6 AND address = ?7';
  const binds = [w.userId, FINGERPRINT_KEY_INDEX, FINGERPRINT_GENERATION, FINGERPRINT_DERIVATION_VERSION, w.chain, row.state, row.address];
  const withdraw = env.DB.prepare(`UPDATE wallet_fingerprints SET state = 'withdrawn', withdrawn_at = ?8 WHERE ${where}`).bind(...binds, w.now);

  // A `pending` row: nothing wrote it on chain and nothing ever showed it (a lookup answers only `on_chain` and
  // `confirmed`), so it is withdrawn quietly: not counted towards any hold, no alert (anyone can make and report their
  // own pending rows; they must not be able to trip a hold or email staff with them).
  if (row.state === 'pending') {
    const [changed] = await env.DB.batch([withdraw, logRow(false, false)]);
    if ((changed?.meta.changes ?? 0) !== 1) return 'none';
    log({ event: 'fingerprint_withdrawal', requestId: w.requestId, appId: w.app?.id, outcome: 'ok', code: 'withdrawn_pending', what: w.chain });
    return 'withdrawn';
  }

  // An established record (`on_chain` or `confirmed`): counted, and held while its scope or the env is held, or when
  // this withdrawal trips a hold.
  const holds = await holdsFor(env, w.scopeId);
  const counts = await holdCounts(env, w);
  const tripScope = !holds.scope && !holds.env && counts.scopeWallets > counts.scopeThreshold;
  const tripEnv = !holds.env && (counts.envWallets > counts.envThreshold || counts.heldScopes >= HOLD_ENV_SCOPES);
  const held = holds.scope || holds.env || tripScope || tripEnv;
  const update = held ? env.DB.prepare(`UPDATE wallet_fingerprints SET state = 'disputed', prior_state = ?6, disputed_at = ?8 WHERE ${where}`).bind(...binds, w.now) : withdraw;
  const changed = ((await update.run()).meta.changes ?? 0) === 1;
  if (!changed) return 'none';
  await logRow(held, true).run();
  const where_ = { appId: w.app?.id ?? null, orgId: w.app?.org_id ?? null, scopeId: w.scopeId };
  if (held) {
    const hour = hourOf(w.now);
    const raise = async (level: 'scope' | 'environment', switchedOff: boolean) => {
      const ok = await securityEvent(env, {
        kind: 'fingerprint_withdrawals_held',
        idParts: level === 'scope' ? ['scope', w.scopeId, String(hour)] : ['environment', String(hour)],
        now: w.now,
        ...where_,
        detail: { level, windowStart: hour, ...counts, switchedOff, chain: w.chain, source: w.source, requestId: w.requestId },
      });
      if (!ok) log({ event: 'fingerprint_alert_failed', requestId: w.requestId, code: 'fingerprint_withdrawals_held' }, 'error');
    };
    try {
      if (tripScope && (await setHold(env, w.scopeId, w.now, w.requestId, 'withdrawals crossed the scope rule (decision 19)'))) await raise('scope', false);
      if (tripEnv) {
        await setHold(env, ENV_HOLD, w.now, w.requestId, 'withdrawals crossed the environment-wide rule (decision 19)');
        const switchedOff = await holdInstantSignin(env, w.now, w.requestId);
        await raise('environment', switchedOff);
      }
    } catch {
      log({ event: 'instant_signin_hold_failed', requestId: w.requestId, code: 'internal' }, 'error');
    }
    log({ event: 'fingerprint_withdrawal', requestId: w.requestId, appId: w.app?.id, outcome: 'ok', code: 'held', what: w.chain }, 'error');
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
export async function perKeyLimit(env: Env, ctx: Ctx, sessionPk: Uint8Array, name: 'withdraw' | 'confirm' | 'discard' | 'write', max: number): Promise<Response | null> {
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
