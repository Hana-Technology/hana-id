// The "unverified record" report (D982, the alerts piece; security.md "Known residual: an entry written with a salt the
// API later doesn't serve", the detection idea of PR 253's review):
//
//   POST /v1/wallets/fingerprints/unverified  {sessionPublicKey, issuedAtMs, chains, signature}  → 200 {reported: true}
//
// In a sign-in's early check the vault recomputes each record the lookup served ({address, salt}) and compares it with
// the entry both NEAR providers return for that slot. When both providers agree on an entry and the served record
// doesn't recompute to it, the record the API holds (its address or its salt) is not the one on chain: a bug, a bad
// restore, or someone writing to the API's database. Until this report that chain just got no early display, silently.
//
// What it does: one staff alert (`fingerprint_record_unverified`: the app, the chain, the request id; never an address,
// a salt, a path or a `sub`) once per wallet and chain, and nothing else: no row changes state (the report is a
// vault's word, and the sign-in itself is unaffected: the addresses still come from the key).
//
// Who may report: the vault that made the lookup. Proof: the session key's signature over core
// `walletUnverifiedMessage`, and the API's own record that this session key made a lookup for this app in the last day
// (`wallet_lookups`, which also names the wallet) whose answer served every reported chain; otherwise the report is
// dropped quietly. Checks: the vault gate and the per-IP limit (not the app's quota); the body; `issuedAtMs` within
// 5 minutes; the signature; UNVERIFIED_PER_KEY a day per session key. Inert while the environment's switch is off
// (nothing is served then, so no vault can have anything to report; a report is dropped quietly).
//
// Rated: at most UNVERIFIED_ALERTS_PER_HOUR individual alerts per app a clock hour, then one `burst` alert for that
// app and hour (counted, not written), so one broken build or a bad restore can't email staff once per user. The answer
// is `{reported: true}` whether or not an alert was written.
import { FINGERPRINT_CHAINS, type FingerprintChain, WALLET_FINGERPRINT_MAX_BODY, WALLET_FINGERPRINT_MESSAGE_WINDOW_MS, isFingerprintChain, verifyWalletUnverified } from '@hana-id/core/wallet-fingerprint';
import type { Env } from '../env.ts';
import { done, lap, limiter, newCtx, reject } from '../handlers.ts';
import { readJson } from '../http.ts';
import { log } from '../log.ts';
import { vaultApp, vaultIpLimit } from '../vault/endpoints.ts';
import { readInstantSignin } from './settings.ts';
import { bytesOf, exactly, hourOf, isObj, isTime, securityEvent } from './store.ts';
import { perKeyLimit } from './withdraw.ts';

export const FINGERPRINT_UNVERIFIED_ENDPOINT = '/v1/wallets/fingerprints/unverified';

/** Reports per session key a day (a sign-in sends at most one). */
export const UNVERIFIED_PER_KEY = 2;
/** Individual alerts an app's reports write a clock hour; past it one `burst` alert for the app and hour. */
export const UNVERIFIED_ALERTS_PER_HOUR = 20;
const DAY = 24 * 3_600_000;
const HOUR = 3_600_000;

interface UnverifiedRequest {
  sessionPk: Uint8Array;
  issuedAtMs: number;
  chains: FingerprintChain[];
  signature: Uint8Array;
}

/** Exactly the documented body: 1 to 3 chains in the fixed order, each once; null otherwise. */
export function toUnverifiedRequest(body: unknown): UnverifiedRequest | null {
  if (!isObj(body) || !exactly(body, ['sessionPublicKey', 'issuedAtMs', 'chains', 'signature'])) return null;
  const sessionPk = bytesOf(body.sessionPublicKey, 32);
  const signature = bytesOf(body.signature, 64);
  const { issuedAtMs, chains } = body;
  if (!sessionPk || !signature || !isTime(issuedAtMs)) return null;
  if (!Array.isArray(chains) || chains.length < 1 || chains.length > FINGERPRINT_CHAINS.length || !chains.every(isFingerprintChain)) return null;
  const ordered = FINGERPRINT_CHAINS.filter((c) => chains.includes(c));
  if (ordered.length !== chains.length || ordered.some((c, i) => c !== chains[i])) return null;
  return { sessionPk, issuedAtMs, chains: ordered, signature };
}

export async function handleFingerprintUnverified(request: Request, env: Env, requestId: string): Promise<Response> {
  const ctx = newCtx(env, requestId, FINGERPRINT_UNVERIFIED_ENDPOINT, request);
  const gate = await vaultApp(request, env, ctx);
  if (!gate.ok) return gate.response;
  const { app } = gate;
  const ipLimited = await vaultIpLimit(request, env, ctx, app, 'fingerprints');
  if (ipLimited) return ipLimited;

  const parsed = await readJson(request, WALLET_FINGERPRINT_MAX_BODY);
  if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
  const req = toUnverifiedRequest(parsed.body);
  if (!req) return reject(ctx, 400, 'bad_request', 'Body must be {sessionPublicKey: 32 bytes, issuedAtMs, chains: 1 to 3 of stellar, evm, near in that order, signature: 64 bytes}');
  const now = Date.now();
  if (Math.abs(now - req.issuedAtMs) > WALLET_FINGERPRINT_MESSAGE_WINDOW_MS) return done(ctx, 400, { error: 'The report is too old or too new', code: 'stale_report', serverTimeMs: now });
  const message = { env: env.ENV_NAME, signer: env.SIGNER_ACCOUNT, appId: app.id, scopeId: app.scope_id, sessionPublicKey: req.sessionPk, issuedAtMs: req.issuedAtMs };
  if (!verifyWalletUnverified(message, req.chains, req.signature)) return reject(ctx, 401, 'invalid_signature', 'Invalid session signature');
  const keyLimited = await perKeyLimit(env, ctx, req.sessionPk, 'unverified', UNVERIFIED_PER_KEY);
  if (keyLimited) return keyLimited;
  lap(ctx, 'checks');

  // Inert while the environment's switch is off: nothing is served then, so there is nothing a vault could report.
  // (An unreadable switch reads as off.)
  if (!(await readInstantSignin(env)).on) {
    log({ event: 'fingerprint_unverified', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'rejected', code: 'instant_signin_off' });
    return done(ctx, 200, { reported: true });
  }
  // This session key's lookups for this app in the last day: every reported chain must have been served by one of them.
  let userId: string | null = null;
  try {
    const rows = (
      await env.DB.prepare('SELECT user_id, chains FROM wallet_lookups WHERE session_pk = ?1 AND app_id = ?2 AND user_id IS NOT NULL AND at > ?3 ORDER BY at DESC')
        .bind(req.sessionPk, app.id, now - DAY)
        .all<{ user_id: string; chains: string }>()
    ).results;
    const served = new Set(rows.flatMap((r) => (r.chains === '' ? [] : r.chains.split(','))));
    if (rows.length && req.chains.every((c) => served.has(c))) userId = rows[0]!.user_id;
  } catch {
    return reject(ctx, 503, 'fingerprints_unavailable', 'Could not record the report, try again');
  }
  if (userId === null) {
    log({ event: 'fingerprint_unverified', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'rejected', code: 'unverified_not_served' });
    return done(ctx, 200, { reported: true });
  }

  const hour = hourOf(now);
  let individual = true;
  try {
    const hit = await limiter(env, `instant-signin:alerts:${app.id}`).hit([{ name: 'unverified:hour', windowMs: HOUR, max: UNVERIFIED_ALERTS_PER_HOUR }]);
    individual = hit.ok;
  } catch {
    individual = true;
  }
  const where = { appId: app.id, orgId: app.org_id, scopeId: app.scope_id };
  let ok = true;
  if (individual) {
    // Once per wallet and chain: the same wallet reported again (another sign-in) writes nothing new.
    for (const chain of req.chains) ok = (await securityEvent(env, { kind: 'fingerprint_record_unverified', idParts: [userId, chain], now, ...where, detail: { chain, requestId } })) && ok;
  } else {
    ok = await securityEvent(env, { kind: 'fingerprint_record_unverified', idParts: ['burst', app.id, String(hour)], now, ...where, detail: { burst: true, windowStart: hour, max: UNVERIFIED_ALERTS_PER_HOUR, requestId } });
  }
  if (!ok) log({ event: 'fingerprint_alert_failed', requestId, appId: app.id, code: 'fingerprint_record_unverified' }, 'error');
  log({ event: 'fingerprint_unverified', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'ok', code: individual ? 'reported' : 'burst' }, 'warn');
  return done(ctx, 200, { reported: true });
}
