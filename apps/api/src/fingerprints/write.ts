// The fingerprint write (D982; docs/instant-signin-spec.md "The write path" step 5, "What authorises a write"):
//
//   POST /v1/wallets/fingerprints  {sessionPublicKey, entries: [{chain, entry}], signature}
//     → 200 {fingerprints: [{chain, state}]}
//
// After a full sign-in, the vault computed an entry for each `pending` row the wallet record answered (its own derived
// address equal to the row's), signed the contract's write payload with the session key and sends it here. The API
// relays `record_wallet_fingerprints` only for entries it has worked out again itself, so the relayer's gas and the
// contract's storage can't be spent on junk through the API (a direct caller of the contract pays its own).
//
// In order:
//   1. the vault gate and the instant sign-in routes' own per-IP limit (not the vault's bucket, not the app's quota); the body (exactly these fields; 1 to 3 entries in the
//      fixed chain order, no chain twice, 32 bytes each, none all zeros: the contract's own refusals, so a write it
//      would refuse is never sent);
//   2. the env's switch on and the contract's views there (v5); otherwise nothing happens (`{fingerprints: []}`), and
//      nothing is read or sent on chain beyond the cached probe. Held reports (D986) don't stop a write: they hold only
//      the reported records, and the env-wide spike rule turns the switch off, which does;
//   3. the session, live on chain in the app's scope, at key index 0, used at least once (re-read fresh before refusing:
//      the contract refuses an unused session, so its write is never sent). One read, no retry loop (`singleRead`: the
//      vault writes after `derive_key`, so the session is long visible; a key that isn't there costs one read, never
//      seven). The session comes before the signature, unlike the other routes, because the signed message names the
//      session's path, which only the chain has;
//   4. the signature, over the contract's exact message for the session's path as the chain stores it (core
//      `verifyWalletFingerprintWrite`; the API supplies the signer, the path and the generation as the contract does);
//   5. its own limit, after the signature: WRITE_PER_KEY requests a day per session key;
//   6. each entry recomputed from its own row (`walletFingerprint`: the row's salt and address, the session's path, the
//      signer, generation 1, derivation version 1): the row must be `pending`, `on_chain` or `confirmed` and the bytes
//      equal, or the whole request is refused (`422 fingerprint_unverified`) and nothing is sent: the signature covers
//      all the entries, so a subset can't be relayed;
//   7. `get_wallet_fingerprints` first, at FINAL finality (chain.ts): a chain already there with the same bytes is
//      `on_chain` with no relay; with other bytes the row is `refused` (a `fingerprint_conflict` alert, once per wallet
//      and chain, at most CONFLICT_ALERTS_PER_SCOPE_HOUR per scope and hour, then one summary);
//   8. only if a chain is still missing: the contract not paused (`chainGate`, cached; paused, nothing is sent and the
//      rows stay `pending`, code `write_paused`, so a pause never spends the session's relays), the access-key
//      pre-flight (pool.ts: every session-pool key can call the method; else nothing is sent and the rows stay
//      `pending`, code `relay_not_ready`), then at most RELAYS_PER_KEY relays per session key (`429
//      relay_budget_exhausted` past it), then one `record_wallet_fingerprints` from the session pool, with gas
//      DEFAULT_GAS_TGAS (30). The relay is answered at optimistic finality, so its answer marks nothing: the rows are
//      marked from the FINAL view read again up to FINAL_READS times FINAL_READ_EVERY_MS apart (same bytes → `on_chain`,
//      other bytes → `refused` with the alert); a chain not final by then stays `pending` and the next request settles
//      it from the view (a block that is reverted never leaves a row `on_chain` with nothing on chain: whole-feature
//      review, item 4). A relay whose outcome is unknown leaves the rows `pending` too (review S5).
//
// A `pending` row moves to `on_chain` with `writer_session_pk` set to this session's key and `on_chain_at` the chain's
// own time of the final block that showed the entry (the confirm's rule 3 compares it with the chain's time of a
// session's opening, so no Worker clock is involved: whole-feature review, item 2), in the same statement, only from
// `pending` and only while its address is the one recomputed: the writer is set once (the migration's trigger forbids
// changing it afterwards). A row whose pending record was withdrawn (`fingerprint_pending_withdrawn`, the same
// address) and whose entry is found on chain without this request's own relay having recorded it, was written by a
// write already in flight when the withdrawal came (or straight to the contract): it goes on to `withdrawn` in the same
// batch, so the withdrawal isn't undone (whole-feature review, L3). Before this API relays a chain it clears that
// chain's remembered withdrawal: a relay sent after the withdrawal is the re-record of a later full sign-in, and its
// entry must never be taken for the old one when it settles only at a later request (PR 258's review, item 1). What
// remains: a write in flight at the withdrawal whose entry is not yet final when the next sign-in's write reads the
// view (a window of a few seconds) is relayed over (`same`) and settles `on_chain`; the next mismatch reports it again. Every request that reached the relay is one usage event (`wallet_fingerprints`,
// the app's org; migrations-usage 0012), so the daily nonce check can explain the session key's nonce.
//
// SECURITY: nothing here logs the body, an entry, a salt, an address, the path or a sub.
import {
  FINGERPRINT_CHAINS,
  FINGERPRINT_ENTRY_BYTES,
  FINGERPRINT_GENERATION,
  type FingerprintChain,
  type WalletFingerprintEntry,
  WALLET_FINGERPRINT_MAX_BODY,
  isFingerprintChain,
  verifyWalletFingerprintWrite,
  walletFingerprint,
} from '@hana-id/core/wallet-fingerprint';
import type { App } from '../apps.ts';
import type { Env } from '../env.ts';
import { type Ctx, chainGate, done, lap, lapRelay, limiter, newCtx, reject, relayFailure } from '../handlers.ts';
import { readJson } from '../http.ts';
import { checkChainSession } from '../identity/token.ts';
import { log } from '../log.ts';
import { relay } from '../relayer-pool.ts';
import { beginUsage, finishUsageOnThrow } from '../usage/event.ts';
import { vaultApp, vaultIpLimit } from '../vault/endpoints.ts';
import { getSession } from '../views.ts';
import { blockTimeOf, fingerprintsSupported, readWalletFingerprints } from './chain.ts';
import { WRITE_METHOD, sessionPoolCanWrite } from './pool.ts';
import { readInstantSignin } from './settings.ts';
import { FINGERPRINT_DERIVATION_VERSION, FINGERPRINT_KEY_INDEX, type FingerprintRow, bytesOf, exactly, hexOf, hourOf, isObj, pathWallet, sameBytes, securityEvent, walletRows } from './store.ts';
import { perKeyLimit } from './withdraw.ts';

export const FINGERPRINT_WRITE_ENDPOINT = '/v1/wallets/fingerprints';

/** Requests a session key may send a day (a write, a retry, and a few of the vault's own repeats). */
export const WRITE_PER_KEY = 6;
/** Relays a session key may cause, ever (the spec's three: an unknown outcome can be sent again twice). */
export const RELAYS_PER_KEY = 3;
/** How long the relay count is kept: longer than any session lives (D967's longest stay, 30 days, with room). */
const RELAY_WINDOW_MS = 40 * 24 * 3_600_000;
/** Reads of the final view after a relay (the first at once), FINAL_READ_EVERY_MS apart: NEAR finalises in about 1-2 s. */
export const FINAL_READS = 3;
export const FINAL_READ_EVERY_MS = 1_000;
/** `fingerprint_conflict` alerts per scope and clock hour; past it one summary alert for the scope's hour. */
export const CONFLICT_ALERTS_PER_SCOPE_HOUR = 10;

interface WriteRequest {
  sessionPk: Uint8Array;
  entries: WalletFingerprintEntry[];
  signature: Uint8Array;
}

const FIELDS = ['sessionPublicKey', 'entries', 'signature'] as const;

/** Exactly the documented body, refused as the contract refuses it (count, chains, order, size, all zeros); null otherwise. */
export function toWriteRequest(body: unknown): WriteRequest | null {
  if (!isObj(body) || !exactly(body, FIELDS)) return null;
  const sessionPk = bytesOf(body.sessionPublicKey, 32);
  const signature = bytesOf(body.signature, 64);
  if (!sessionPk || !signature || !Array.isArray(body.entries)) return null;
  const raw = body.entries as unknown[];
  if (raw.length < 1 || raw.length > FINGERPRINT_CHAINS.length) return null;
  const entries: WalletFingerprintEntry[] = [];
  let last = -1;
  for (const e of raw) {
    if (!isObj(e) || !exactly(e, ['chain', 'entry']) || !isFingerprintChain(e.chain)) return null;
    const i = FINGERPRINT_CHAINS.indexOf(e.chain);
    if (i <= last) return null; // out of order, or a chain twice
    const entry = bytesOf(e.entry, FINGERPRINT_ENTRY_BYTES);
    if (!entry || entry.every((b) => b === 0)) return null;
    entries.push({ chain: e.chain, entry });
    last = i;
  }
  return { sessionPk, entries, signature };
}

type Outcome = 'on_chain' | 'refused';

/**
 * Marks one row from what the final view holds (only from `pending`; the writer set in the same statement). True when
 * it changed. `on_chain` takes `at`, the chain's time of the block the view was read from. `adopted`: the entry was
 * found on chain without this request's own relay recording it, so a withdrawn pending record of the same address
 * (`fingerprint_pending_withdrawn`) sends the row on to `withdrawn` in the same batch (L3).
 */
async function settleRow(env: Env, userId: string, row: FingerprintRow, to: Outcome, sessionPk: Uint8Array, at: number, adopted = false): Promise<boolean> {
  const where = 'user_id = ?1 AND key_index = ?2 AND generation = ?3 AND derivation_version = ?4 AND chain = ?5 AND state = ?6 AND address = ?7';
  const binds = [userId, FINGERPRINT_KEY_INDEX, FINGERPRINT_GENERATION, FINGERPRINT_DERIVATION_VERSION, row.chain, 'pending', row.address];
  if (to === 'refused') return ((await env.DB.prepare(`UPDATE wallet_fingerprints SET state = 'refused' WHERE ${where}`).bind(...binds).run()).meta.changes ?? 0) === 1;
  const statements = [env.DB.prepare(`UPDATE wallet_fingerprints SET state = 'on_chain', on_chain_at = ?8, writer_session_pk = ?9 WHERE ${where}`).bind(...binds, at, sessionPk)];
  if (adopted) {
    statements.push(
      env.DB.prepare(
        `UPDATE wallet_fingerprints SET state = 'withdrawn', withdrawn_at = ?6 WHERE user_id = ?1 AND key_index = ?2 AND generation = ?3 AND derivation_version = ?4 AND chain = ?5
           AND state = 'on_chain' AND writer_session_pk = ?7 AND address = ?8 AND changes() = 1
           AND EXISTS (SELECT 1 FROM fingerprint_pending_withdrawn t WHERE t.user_id = ?1 AND t.key_index = ?2 AND t.generation = ?3 AND t.derivation_version = ?4 AND t.chain = ?5 AND t.address = ?8)`,
      ).bind(userId, FINGERPRINT_KEY_INDEX, FINGERPRINT_GENERATION, FINGERPRINT_DERIVATION_VERSION, row.chain, Date.now(), sessionPk, row.address),
    );
  }
  const [moved, withdrawn] = await env.DB.batch(statements);
  if ((withdrawn?.meta.changes ?? 0) === 1) log({ event: 'fingerprint_write', code: 'withdrawn_after_pending_withdrawal', what: row.chain }, 'warn');
  return (moved?.meta.changes ?? 0) === 1;
}

/**
 * The `fingerprint_conflict` alert: once per wallet and chain; the app, the scope, the chain, the request id (no entry,
 * no address). At most CONFLICT_ALERTS_PER_SCOPE_HOUR per scope and clock hour, then one summary alert for the hour.
 */
async function conflictAlert(env: Env, app: App, userId: string, chain: FingerprintChain, requestId: string, now: number): Promise<void> {
  const hour = hourOf(now);
  let sent = 0;
  try {
    sent = Number((await env.DB.prepare("SELECT COUNT(*) AS n FROM security_events WHERE kind = 'fingerprint_conflict' AND scope_id = ?1 AND detected_at >= ?2").bind(app.scope_id, hour).first<{ n: number }>())?.n ?? 0);
  } catch {
    sent = 0;
  }
  const where = { appId: app.id, orgId: app.org_id, scopeId: app.scope_id };
  const ok =
    sent < CONFLICT_ALERTS_PER_SCOPE_HOUR
      ? await securityEvent(env, { kind: 'fingerprint_conflict', idParts: [userId, chain, String(FINGERPRINT_GENERATION)], now, ...where, detail: { chain, requestId } })
      : await securityEvent(env, { kind: 'fingerprint_conflict', idParts: ['summary', app.scope_id, String(hour)], now, ...where, detail: { level: 'summary', windowStart: hour, cap: CONFLICT_ALERTS_PER_SCOPE_HOUR, requestId } });
  if (!ok) log({ event: 'fingerprint_alert_failed', requestId, code: 'fingerprint_conflict' }, 'error');
}

const answer = (ctx: Ctx, rows: { chain: string; state: string }[], code?: string) => {
  if (code) log({ event: 'fingerprint_write', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'ok', code });
  return done(ctx, 200, { fingerprints: rows });
};

export async function handleFingerprintWrite(request: Request, env: Env, requestId: string, exec?: ExecutionContext): Promise<Response> {
  const ctx = newCtx(env, requestId, FINGERPRINT_WRITE_ENDPOINT, request);
  try {
    return await fingerprintWrite(request, env, ctx, exec);
  } catch (err) {
    // A throw after the relay began still leaves its usage event (the transaction is never left out of the ledger).
    finishUsageOnThrow(ctx);
    throw err;
  }
}

async function fingerprintWrite(request: Request, env: Env, ctx: Ctx, exec: ExecutionContext | undefined): Promise<Response> {
  const { requestId } = ctx;
  const gate = await vaultApp(request, env, ctx);
  if (!gate.ok) return gate.response;
  const { app } = gate;
  const ipLimited = await vaultIpLimit(request, env, ctx, app, 'fingerprints');
  if (ipLimited) return ipLimited;

  // 1. The body.
  const parsed = await readJson(request, WALLET_FINGERPRINT_MAX_BODY);
  if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
  const req = toWriteRequest(parsed.body);
  if (!req) return reject(ctx, 400, 'bad_request', 'Body must be {sessionPublicKey: 32 bytes, entries: 1 to 3 of {chain, entry: 32 bytes, not all zeros} in the order stellar, evm, near, signature: 64 bytes}');
  const now = Date.now();

  // 2. The switches and the contract: off, nothing happens.
  if (!(await readInstantSignin(env)).on) return answer(ctx, [], 'write_off');
  if (!(await fingerprintsSupported(env, now))) return answer(ctx, [], 'write_unsupported');

  // 3. The session, from the chain: live, this scope, key index 0, used (re-read fresh before refusing an unused one).
  const chain = await checkChainSession(env, ctx, app, req.sessionPk, now, { singleRead: true });
  if (!chain.ok) return chain.response;
  let session = chain.session;
  if (session.used < 1) {
    try {
      session = (await getSession(env, [...req.sessionPk], { fresh: true })).session ?? session;
    } catch {
      return reject(ctx, 502, 'near_unavailable', 'Could not read the session');
    }
    if (session.used < 1) return answer(ctx, [], 'write_unused_session');
  }
  const path = session.path;
  lap(ctx, 'session');

  // 4. The signature over the contract's message, for this session's path.
  const write = { signer: env.SIGNER_ACCOUNT, path, generation: FINGERPRINT_GENERATION, derivationVersion: FINGERPRINT_DERIVATION_VERSION, entries: req.entries };
  if (!verifyWalletFingerprintWrite(req.sessionPk, write, req.signature)) return reject(ctx, 401, 'invalid_signature', 'Invalid session signature');
  // 5. Its own limit, now.
  const keyLimited = await perKeyLimit(env, ctx, req.sessionPk, 'write', WRITE_PER_KEY);
  if (keyLimited) return keyLimited;
  lap(ctx, 'checks');

  // 6. Each entry recomputed from its own row.
  const wallet = await pathWallet(env, app.scope_id, path);
  if (!wallet) return answer(ctx, [], 'write_path');
  let rows: FingerprintRow[];
  try {
    rows = await walletRows(env.DB, wallet.userId);
  } catch {
    return reject(ctx, 503, 'fingerprints_unavailable', 'Try again');
  }
  const byChain = new Map(rows.map((r) => [r.chain, r]));
  for (const e of req.entries) {
    const row = byChain.get(e.chain);
    const usable = row && (row.state === 'pending' || row.state === 'on_chain' || row.state === 'confirmed');
    let expected: Uint8Array | null = null;
    if (usable) {
      try {
        expected = walletFingerprint({ signer: env.SIGNER_ACCOUNT, path, generation: FINGERPRINT_GENERATION, derivationVersion: FINGERPRINT_DERIVATION_VERSION, chain: e.chain, address: row.address, salt: row.salt });
      } catch {
        expected = null;
      }
    }
    if (!expected || !sameBytes(expected, e.entry)) {
      log({ event: 'fingerprint_write', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'rejected', code: 'fingerprint_unverified', what: e.chain }, 'warn');
      return done(ctx, 422, { error: 'An entry is not the one Journear works out for this wallet', code: 'fingerprint_unverified' });
    }
  }
  lap(ctx, 'recompute');

  // 7. The final view first.
  let view: Awaited<ReturnType<typeof readWalletFingerprints>>;
  try {
    view = await readWalletFingerprints(env, path, FINGERPRINT_DERIVATION_VERSION);
    if (view.generation !== FINGERPRINT_GENERATION) return answer(ctx, [], 'write_generation');
  } catch {
    return reject(ctx, 502, 'near_unavailable', 'Could not read the wallet’s entries');
  }
  lap(ctx, 'view');

  /**
   * Marks the `pending` rows of `chains` from a final view; answers the chains it shows nothing for. A chain the view
   * shows with this request's entry is `on_chain` at the chain's time of the view's block; with other bytes `refused`.
   * `recorded`: the chains this request's own relay recorded (anything else found there was written by someone else).
   */
  const settleFrom = async (v: typeof view, chains: FingerprintChain[], recorded: ReadonlySet<FingerprintChain>): Promise<FingerprintChain[]> => {
    const notThere: FingerprintChain[] = [];
    let at: number | null | undefined;
    for (const c of chains) {
      const e = req.entries.find((x) => x.chain === c)!;
      const row = byChain.get(c)!;
      const there = v.entries.get(c);
      if (!there) {
        notThere.push(c);
        continue;
      }
      if (sameBytes(there, e.entry)) {
        at ??= await blockTimeOf(env, v.blockHash);
        if (at === null) {
          // No time for the block: the row stays `pending` (the next request settles it).
          log({ event: 'fingerprint_write', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'error', code: 'block_time_unreadable', what: c }, 'warn');
          continue;
        }
        await settleRow(env, wallet.userId, row, 'on_chain', req.sessionPk, at, !recorded.has(c));
      } else if (await settleRow(env, wallet.userId, row, 'refused', req.sessionPk, Date.now())) await conflictAlert(env, app, wallet.userId, c, requestId, Date.now());
    }
    return notThere;
  };
  const pendingChains = req.entries.filter((e) => byChain.get(e.chain)!.state === 'pending').map((e) => e.chain);
  let missing: FingerprintChain[];
  try {
    missing = await settleFrom(view, pendingChains, new Set());
  } catch {
    return reject(ctx, 503, 'fingerprints_unavailable', 'Try again');
  }
  const states = async () => {
    const now2 = await walletRows(env.DB, wallet.userId);
    return req.entries.map((e) => ({ chain: e.chain, state: now2.find((r) => r.chain === e.chain)?.state ?? 'none' }));
  };
  if (missing.length === 0) return answer(ctx, await states(), 'write_settled_by_view');

  // 8. The relay: the pause, the pre-flight, the budget, then one call.
  if (await chainGate(env, null, requestId)) return answer(ctx, await states(), 'write_paused');
  if (!(await sessionPoolCanWrite(env, now))) return answer(ctx, await states(), 'relay_not_ready');
  try {
    const hit = await limiter(env, `fingerprint-relay:${hexOf(req.sessionPk)}`).hit([{ name: 'relay', windowMs: RELAY_WINDOW_MS, max: RELAYS_PER_KEY }]);
    if (!hit.ok) return reject(ctx, 429, 'relay_budget_exhausted', 'This session has used its writes');
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  // A relay sent after a pending record's withdrawal is the legitimate re-record (a later full sign-in proved the
  // address): the withdrawal's remembered address is cleared for these chains first, so this relay's entry is never
  // taken for the write that was in flight at the withdrawal (that one relayed before the row was remembered, and is
  // still caught when a later request finds its entry on chain without relaying). Review of PR 258, item 1.
  try {
    await env.DB.prepare(
      `DELETE FROM fingerprint_pending_withdrawn WHERE user_id = ?1 AND key_index = ?2 AND generation = ?3 AND derivation_version = ?4 AND chain IN (${missing.map((_, i) => `?${i + 5}`).join(', ')})`,
    )
      .bind(wallet.userId, FINGERPRINT_KEY_INDEX, FINGERPRINT_GENERATION, FINGERPRINT_DERIVATION_VERSION, ...missing)
      .run();
  } catch {
    return reject(ctx, 503, 'fingerprints_unavailable', 'Try again');
  }
  // From here every outcome is one usage event (`lapRelay` notes the transaction, `done` closes it).
  beginUsage(ctx, { orgId: app.org_id, appId: app.id, scopeId: app.scope_id, exec });
  const call = {
    method: WRITE_METHOD,
    args: {
      session_public_key: [...req.sessionPk],
      signature: [...req.signature],
      derivation_version: FINGERPRINT_DERIVATION_VERSION,
      entries: req.entries.map((e) => ({ chain: e.chain, entry: [...e.entry] })),
    },
  };
  const result = await relay(env, 'session', call, requestId);
  lapRelay(ctx, result);
  if (!result.ok) return relayFailure(ctx, env, result);
  const outcomes = result.result;
  if (!Array.isArray(outcomes) || outcomes.length !== req.entries.length || !outcomes.every((o) => o === 'recorded' || o === 'same' || o === 'different')) {
    log({ event: 'fingerprint_write', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'error', code: 'bad_contract_result' }, 'error');
    return done(ctx, 502, { error: 'The contract returned an unexpected answer', code: 'bad_contract_result', nearTx: result.nearTx });
  }
  const recorded = new Set(req.entries.filter((_, i) => outcomes[i] === 'recorded').map((e) => e.chain));
  // The rows from the final view only (item 4): the relay's answer is optimistic.
  try {
    let left = missing;
    for (let i = 0; i < FINAL_READS && left.length > 0; i++) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, FINAL_READ_EVERY_MS));
      left = await settleFrom(await readWalletFingerprints(env, path, FINGERPRINT_DERIVATION_VERSION), left, recorded);
    }
    if (left.length > 0) log({ event: 'fingerprint_write', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'ok', code: 'relayed_not_final_yet' });
    return done(ctx, 200, { fingerprints: await states(), nearTx: result.nearTx });
  } catch {
    // The entries are on chain; the rows catch up at the next request (settled by the view).
    return reject(ctx, 503, 'fingerprints_unavailable', 'Try again');
  }
}
