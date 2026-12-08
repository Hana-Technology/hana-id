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
//      the contract refuses an unused session, so its write is never sent);
//   4. the signature, over the contract's exact message for the session's path as the chain stores it (core
//      `verifyWalletFingerprintWrite`; the API supplies the signer, the path and the generation as the contract does);
//   5. its own limit, after the signature: WRITE_PER_KEY requests a day per session key;
//   6. each entry recomputed from its own row (`walletFingerprint`: the row's salt and address, the session's path, the
//      signer, generation 1, derivation version 1): the row must be `pending`, `on_chain` or `confirmed` and the bytes
//      equal, or the whole request is refused (`422 fingerprint_unverified`) and nothing is sent: the signature covers
//      all the entries, so a subset can't be relayed;
//   7. `get_wallet_fingerprints` first: a chain already on chain with the same bytes is `on_chain` with no relay; with
//      other bytes the row is `refused` (a `fingerprint_conflict` alert, once per wallet and chain);
//   8. only if a chain is still missing: the access-key pre-flight (pool.ts: every session-pool key can call the
//      method; else nothing is sent and the rows stay `pending`, code `relay_not_ready`), then at most RELAYS_PER_KEY
//      relays per session key (`429 relay_budget_exhausted` past it), then one `record_wallet_fingerprints` from the
//      session pool, with gas DEFAULT_GAS_TGAS (30), the rows marked from the call's answer (`recorded` or `same` →
//      `on_chain`, `different` → `refused` with the alert). A relay whose outcome is unknown leaves the rows `pending`:
//      a second request is settled by the view or by a relay left in the budget (review S5).
//
// A `pending` row moves to `on_chain` with `writer_session_pk` set to this session's key, in the same statement, only
// from `pending` and only while its address is the one recomputed: the writer is set once (the migration's trigger
// forbids changing it afterwards). Every request that reached the relay is one usage event (`wallet_fingerprints`,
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
import { type Ctx, done, lap, lapRelay, limiter, newCtx, reject, relayFailure } from '../handlers.ts';
import { readJson } from '../http.ts';
import { checkChainSession } from '../identity/token.ts';
import { log } from '../log.ts';
import { relay } from '../relayer-pool.ts';
import { beginUsage, finishUsageOnThrow } from '../usage/event.ts';
import { vaultApp, vaultIpLimit } from '../vault/endpoints.ts';
import { getSession } from '../views.ts';
import { fingerprintsSupported, readWalletFingerprints } from './chain.ts';
import { WRITE_METHOD, sessionPoolCanWrite } from './pool.ts';
import { readInstantSignin } from './settings.ts';
import { FINGERPRINT_DERIVATION_VERSION, FINGERPRINT_KEY_INDEX, type FingerprintRow, bytesOf, exactly, hexOf, isObj, pathWallet, sameBytes, securityEvent, walletRows } from './store.ts';
import { perKeyLimit } from './withdraw.ts';

export const FINGERPRINT_WRITE_ENDPOINT = '/v1/wallets/fingerprints';

/** Requests a session key may send a day (a write, a retry, and a few of the vault's own repeats). */
export const WRITE_PER_KEY = 6;
/** Relays a session key may cause, ever (the spec's three: an unknown outcome can be sent again twice). */
export const RELAYS_PER_KEY = 3;
/** How long the relay count is kept: longer than any session lives (D967's longest stay, 30 days, with room). */
const RELAY_WINDOW_MS = 40 * 24 * 3_600_000;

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

/** Marks one row from what the chain holds (only from `pending`; the writer set in the same statement). True when it changed. */
async function settleRow(env: Env, userId: string, row: FingerprintRow, to: Outcome, sessionPk: Uint8Array, now: number): Promise<boolean> {
  const where = 'user_id = ?1 AND key_index = ?2 AND generation = ?3 AND derivation_version = ?4 AND chain = ?5 AND state = ?6 AND address = ?7';
  const binds = [userId, FINGERPRINT_KEY_INDEX, FINGERPRINT_GENERATION, FINGERPRINT_DERIVATION_VERSION, row.chain, 'pending', row.address];
  const stmt =
    to === 'on_chain'
      ? env.DB.prepare(`UPDATE wallet_fingerprints SET state = 'on_chain', on_chain_at = ?8, writer_session_pk = ?9 WHERE ${where}`).bind(...binds, now, sessionPk)
      : env.DB.prepare(`UPDATE wallet_fingerprints SET state = 'refused' WHERE ${where}`).bind(...binds);
  return ((await stmt.run()).meta.changes ?? 0) === 1;
}

/** The `fingerprint_conflict` alert: once per wallet and chain; the app, the scope, the chain, the request id (no entry, no address). */
async function conflictAlert(env: Env, app: App, userId: string, chain: FingerprintChain, requestId: string, now: number): Promise<void> {
  const ok = await securityEvent(env, {
    kind: 'fingerprint_conflict',
    idParts: [userId, chain, String(FINGERPRINT_GENERATION)],
    now,
    appId: app.id,
    orgId: app.org_id,
    scopeId: app.scope_id,
    detail: { chain, requestId },
  });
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
  const chain = await checkChainSession(env, ctx, app, req.sessionPk, now);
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

  // 7. The view first.
  let onChain: Map<FingerprintChain, Uint8Array>;
  try {
    const read = await readWalletFingerprints(env, path, FINGERPRINT_DERIVATION_VERSION);
    if (read.generation !== FINGERPRINT_GENERATION) return answer(ctx, [], 'write_generation');
    onChain = read.entries;
  } catch {
    return reject(ctx, 502, 'near_unavailable', 'Could not read the wallet’s entries');
  }
  lap(ctx, 'view');
  // `on_chain_at` is when the chain was seen to hold the entry (after the view answered), not the request's start:
  // confirm's rule 3 measures its margin from it (re-review B4).
  const viewedAt = Date.now();
  const missing: FingerprintChain[] = [];
  try {
    for (const e of req.entries) {
      const row = byChain.get(e.chain)!;
      const there = onChain.get(e.chain);
      if (!there) {
        if (row.state === 'pending') missing.push(e.chain);
        continue;
      }
      if (row.state !== 'pending') continue;
      if (sameBytes(there, e.entry)) await settleRow(env, wallet.userId, row, 'on_chain', req.sessionPk, viewedAt);
      else if (await settleRow(env, wallet.userId, row, 'refused', req.sessionPk, viewedAt)) await conflictAlert(env, app, wallet.userId, e.chain, requestId, viewedAt);
    }
  } catch {
    return reject(ctx, 503, 'fingerprints_unavailable', 'Try again');
  }
  const states = async () => {
    const now2 = await walletRows(env.DB, wallet.userId);
    return req.entries.map((e) => ({ chain: e.chain, state: now2.find((r) => r.chain === e.chain)?.state ?? 'none' }));
  };
  if (missing.length === 0) return answer(ctx, await states(), 'write_settled_by_view');

  // 8. The relay: the pre-flight, the budget, then one call.
  if (!(await sessionPoolCanWrite(env, now))) return answer(ctx, await states(), 'relay_not_ready');
  try {
    const hit = await limiter(env, `fingerprint-relay:${hexOf(req.sessionPk)}`).hit([{ name: 'relay', windowMs: RELAY_WINDOW_MS, max: RELAYS_PER_KEY }]);
    if (!hit.ok) return reject(ctx, 429, 'relay_budget_exhausted', 'This session has used its writes');
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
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
  const relayedAt = Date.now(); // after the transaction's outcome (B4)
  if (!result.ok) return relayFailure(ctx, env, result);
  const outcomes = result.result;
  if (!Array.isArray(outcomes) || outcomes.length !== req.entries.length || !outcomes.every((o) => o === 'recorded' || o === 'same' || o === 'different')) {
    log({ event: 'fingerprint_write', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'error', code: 'bad_contract_result' }, 'error');
    return done(ctx, 502, { error: 'The contract returned an unexpected answer', code: 'bad_contract_result', nearTx: result.nearTx });
  }
  try {
    for (const [i, e] of req.entries.entries()) {
      const row = byChain.get(e.chain)!;
      if (row.state !== 'pending' || !missing.includes(e.chain)) continue;
      if (outcomes[i] === 'different') {
        if (await settleRow(env, wallet.userId, row, 'refused', req.sessionPk, relayedAt)) await conflictAlert(env, app, wallet.userId, e.chain, requestId, relayedAt);
      } else await settleRow(env, wallet.userId, row, 'on_chain', req.sessionPk, relayedAt);
    }
    return done(ctx, 200, { fingerprints: await states(), nearTx: result.nearTx });
  } catch {
    // The entries are on chain; the rows catch up at the next request (settled by the view).
    return reject(ctx, 503, 'fingerprints_unavailable', 'Try again');
  }
}
