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
// What it does: one staff alert (`fingerprint_record_unverified`: the app, the chain, the wallet's Support ID, the
// request id; never an address, a salt, a path or a `sub`) per wallet, chain and served record (the generation and a
// short hash of the row's address, salt and time on chain: a record changed since, or a raised generation, alerts
// again), and nothing else: no row changes state (the report is a vault's unverified claim, and the sign-in itself is
// unaffected: the addresses still come from the key).
//
// Who may report: the vault that made the lookup. Proof: the session key's signature over core
// `walletUnverifiedMessage`, and the API's own record of ONE lookup by this session key for this app in the last
// LOOKUP_FRESH_MS (10 minutes, the confirm route's rule 4) whose answer served every reported chain; that lookup names
// the wallet. Otherwise the report is dropped quietly. A linked member's lookup serves its account root's wallet, so a
// member can raise an alert about the root's record (never change it). Checks, in order: the vault gate and the per-IP
// limit (not the app's quota); the body; `issuedAtMs` within 5 minutes; the signature; the environment's switch (off:
// dropped quietly before any limiter or table, so the route is fully inert); UNVERIFIED_PER_KEY a day per session key.
//
// Rated: only a report with a NEW alert (an event id not yet written) counts, once, toward UNVERIFIED_ALERTS_PER_HOUR
// per app a clock hour (a repeat uses nothing); past it one `burst` alert for that app and hour, and one `fingerprint_unverified_trail` log line per folded chain with
// the Support ID (as the withdrawal trail), so one broken release or a bad restore can't email staff once per user and
// nothing is lost. The answer is `{reported: true}` whether or not an alert was written.
import { FINGERPRINT_CHAINS, FINGERPRINT_GENERATION, type FingerprintChain, WALLET_FINGERPRINT_MAX_BODY, WALLET_FINGERPRINT_MESSAGE_WINDOW_MS, isFingerprintChain, verifyWalletUnverified } from '@hana-id/core/wallet-fingerprint';
import type { Env } from '../env.ts';
import { done, lap, limiter, newCtx, reject } from '../handlers.ts';
import { readJson } from '../http.ts';
import { log } from '../log.ts';
import { vaultApp, vaultIpLimit } from '../vault/endpoints.ts';
import { readInstantSignin } from './settings.ts';
import { eventId } from '../changes/guard.ts';
import { LOOKUP_FRESH_MS } from './confirm.ts';
import { FINGERPRINT_DERIVATION_VERSION, FINGERPRINT_KEY_INDEX, bytesOf, exactly, hexOf, hourOf, isObj, isTime, securityEvent } from './store.ts';
import { perKeyLimit, supportIdOf } from './withdraw.ts';

export const FINGERPRINT_UNVERIFIED_ENDPOINT = '/v1/wallets/fingerprints/unverified';

/** Reports per session key a day (a sign-in sends at most one). */
export const UNVERIFIED_PER_KEY = 2;
/** Reports with a new alert an app may make a clock hour; past it one `burst` alert for the app and hour. */
export const UNVERIFIED_ALERTS_PER_HOUR = 20;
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
  // Inert while the environment's switch is off (nothing is served then, so there is nothing a vault could report):
  // before any limiter or table. An unreadable switch reads as off.
  if (!(await readInstantSignin(env)).on) {
    log({ event: 'fingerprint_unverified', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'rejected', code: 'instant_signin_off' });
    return done(ctx, 200, { reported: true });
  }
  const keyLimited = await perKeyLimit(env, ctx, req.sessionPk, 'unverified', UNVERIFIED_PER_KEY);
  if (keyLimited) return keyLimited;
  lap(ctx, 'checks');

  // One lookup by this session key, for this app, in the last LOOKUP_FRESH_MS, that served every reported chain.
  let userId: string | null = null;
  let ids: { chain: FingerprintChain; id: string; idParts: string[] }[];
  let fresh: typeof ids;
  try {
    const rows = (
      await env.DB.prepare('SELECT user_id, chains FROM wallet_lookups WHERE session_pk = ?1 AND app_id = ?2 AND user_id IS NOT NULL AND at > ?3 ORDER BY at DESC')
        .bind(req.sessionPk, app.id, now - LOOKUP_FRESH_MS)
        .all<{ user_id: string; chains: string }>()
    ).results;
    const covering = rows.find((r) => {
      const served = r.chains === '' ? [] : r.chains.split(',');
      return req.chains.every((c) => served.includes(c));
    });
    if (covering) userId = covering.user_id;
    if (userId === null) {
      log({ event: 'fingerprint_unverified', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'rejected', code: 'unverified_not_served' });
      return done(ctx, 200, { reported: true });
    }
    ids = [];
    for (const chain of req.chains) {
      const idParts = [userId, String(FINGERPRINT_GENERATION), chain, await servedRowHash(env, userId, chain)];
      ids.push({ chain, idParts, id: await eventId('fingerprint_record_unverified', ...idParts) });
    }
    const known = new Set(
      (await env.DB.prepare(`SELECT id FROM security_events WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(', ')})`).bind(...ids.map((x) => x.id)).all<{ id: string }>()).results.map((r) => r.id),
    );
    fresh = ids.filter((x) => !known.has(x.id));
  } catch {
    return reject(ctx, 503, 'fingerprints_unavailable', 'Could not record the report, try again');
  }
  // Already alerted for each of these records: nothing new, no hourly budget used.
  if (fresh.length === 0) {
    log({ event: 'fingerprint_unverified', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'ok', code: 'repeat' });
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
  const supportId = await supportIdOf(env, userId);
  const where = { appId: app.id, orgId: app.org_id, scopeId: app.scope_id };
  let ok = true;
  if (individual) {
    for (const x of fresh) ok = (await securityEvent(env, { kind: 'fingerprint_record_unverified', idParts: x.idParts, now, ...where, detail: { chain: x.chain, supportId, requestId } })) && ok;
  } else {
    ok = await securityEvent(env, { kind: 'fingerprint_record_unverified', idParts: ['burst', app.id, String(hour)], now, ...where, detail: { burst: true, windowStart: hour, max: UNVERIFIED_ALERTS_PER_HOUR, requestId } });
    // Folded into the burst: each chain still leaves a line staff can follow (no address, no sub).
    for (const x of fresh) log({ event: 'fingerprint_unverified_trail', requestId, appId: app.id, scopeId: app.scope_id, supportId, chain: x.chain, at: now }, 'warn');
  }
  if (!ok) log({ event: 'fingerprint_alert_failed', requestId, appId: app.id, code: 'fingerprint_record_unverified' }, 'error');
  log({ event: 'fingerprint_unverified', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'ok', code: individual ? 'reported' : 'burst' }, 'warn');
  return done(ctx, 200, { reported: true });
}

/**
 * A short hash of the wallet's row for `chain` as it stands (address, salt, time on chain), so a record changed since
 * the last alert alerts again; `none` when there is no row. Never logged; only part of an event id's input.
 */
async function servedRowHash(env: Env, userId: string, chain: FingerprintChain): Promise<string> {
  const row = await env.DB.prepare('SELECT address, salt, on_chain_at FROM wallet_fingerprints WHERE user_id = ?1 AND key_index = ?2 AND generation = ?3 AND derivation_version = ?4 AND chain = ?5')
    .bind(userId, FINGERPRINT_KEY_INDEX, FINGERPRINT_GENERATION, FINGERPRINT_DERIVATION_VERSION, chain)
    .first<{ address: string; salt: ArrayBuffer; on_chain_at: number | null }>();
  if (!row) return 'none';
  const bytes = new TextEncoder().encode(`${row.address}|${hexOf(new Uint8Array(row.salt))}|${row.on_chain_at ?? ''}`);
  return hexOf(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).slice(0, 16);
}
