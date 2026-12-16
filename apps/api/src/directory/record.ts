// POST /v1/wallets/record (D310 point 3, D313): after a login the vault reports the wallet's two addresses, each
// signed by its own key over the record statement (core wallet-record.ts). Vault only, as /v1/vault/* and the
// identity token are. Checks, cheapest first, so a forged or replayed request costs no chain read and no write:
//
//   1. the vault gate: key, app active, Origin = VAULT_ORIGIN, parent allowed for the app, no scope_conflict; then the
//      vault's limits (per IP, then the app's vault quota);
//   2. the body: exactly {sessionPublicKey (32 bytes), issuedAtMs, path, wallets: {stellar, evm}, {stellar, evm,
//      near} (D755: a vault serving SDK 0.4.0+ sends NEAR once GET /v1/app lists it in `walletChains`) or {stellar,
//      evm, near, solana} (D1099: with the Solana switch on, an SDK of 0.9.0+, and `solana` in `walletChains`), and
//      the same with `sui` after them (Sui phase 1, its own switch and `sui` in `walletChains`),
//      sessionSignature (64 bytes)}, ≤ 4 KiB;
//   3. issuedAtMs within ±5 min of the API's clock (`stale_record`);
//   4. the path is the app's scope's (`scope#provider#sub#key_index`);
//   5. each record verifies for (env, signer, app, scope, path, chain, address, session key, issuedAtMs) by the
//      address's own key (`bad_wallet_record`);
//   5b. the session signature verifies against `sessionPublicKey` over the whole request (env, signer, app, scope,
//      path, session key, time, both canonical addresses and both chain signatures; core walletRecordSessionMessage)
//      (`invalid_signature`, 401). Without it, anyone could pair a proof by their own Stellar or EVM key with a
//      victim's public session key (readable on chain) and path, and their address would be listed as the victim's
//      wallet: the chain-key proofs show who holds the address's key, only the session key shows it is this session's
//      vault (D311 as amended, a security review finding);
//   6. both directory keys are set: USER_ID_KEY (the internal id) and IDENTITY_SUB_KEY (the User ID and Support ID,
//      D346) (`directory_unavailable`, 503);
//   7. the session on chain is live, in the app's scope (identity/token.ts checkChainSession, re-read fresh before
//      refusing) and its path is exactly the record's (`session_mismatch`): another session's path is refused;
//   8. one D1 batch: the user (the path's account root, D312), both wallets, the root's identity row, and on a scope
//      marked as shared the person's row for this app (`end_user_apps`, migration 0030, D919); then the NEAR
//      wallet, its own statement (D756): before migration 0019 its CHECK refuses 'near', and that must not cost the
//      Stellar and EVM rows. The answer says whether it landed (`near: true | false`, only when the body had one);
//      then the Solana address the same way (D1099: its own statement, before migration 0052 its CHECK refuses
//      'solana'; NEAR's rules, D762, with `solana_address_mismatch` and `solana_address_taken`; `solana: true |
//      false` and `solanaCode`, only when the body had one); then the Sui address the same way (its own statement,
//      before migration 0053 its CHECK refuses 'sui'; `sui_address_mismatch`, `sui_address_taken`; `sui: true |
//      false` and `suiCode`);
//   9. instant sign-in (D982, fingerprints/rows.ts), only with the env's switch on, key index 0, the salt key set and
//      a v5 contract: a `pending` fingerprint row per chain written, and the answer's `fingerprints` (else unchanged).
//
// No single-use marker: a replay of a whole request within the window rewrites the same rows with the same times, so
// it changes nothing, and outside it is `stale_record`. The vault sends it in the background, never awaited by the
// login, once, with a timeout (D317).
//
// SECURITY: nothing here logs the body, an address, the path or a sub; the request log has the app, outcome and code.
import { identityRoot } from '@hana-id/core/identity';
import {
  WALLET_RECORD_MAX_BODY,
  WALLET_RECORD_SIGNATURE_BYTES,
  WALLET_RECORD_WINDOW_MS,
  type WalletRecordChain,
  type WalletRecordContext,
  type WalletRecordProofs,
  verifyWalletRecord,
  verifyWalletRecordSession,
} from '@hana-id/core/wallet-record';
import type { Env } from '../env.ts';
import { type Ctx, done, lap, newCtx, reject } from '../handlers.ts';
import { readJson } from '../http.ts';
import { checkChainSession } from '../identity/token.ts';
import { vaultApp, vaultLimits } from '../vault/endpoints.ts';
import { log } from '../log.ts';
import { fingerprintRowsAfterRecord } from '../fingerprints/rows.ts';
import { directoryUser, identityKeyHex, noteDirectoryUnavailable, upsertIdentity, upsertUser, upsertUserApp, upsertWallet, userAppIds, writeDirectory } from './store.ts';
import { solanaWalletsOn } from '../solana/switch.ts';
import { suiWalletsOn } from '../sui/switch.ts';

export const WALLET_RECORD_ENDPOINT = '/v1/wallets/record';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const exactly = (o: Obj, keys: string[]): boolean => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
const bytesOf = (v: unknown, n: number): Uint8Array | null => (Array.isArray(v) && v.length === n && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255) ? Uint8Array.from(v as number[]) : null);

interface RecordRequest {
  sessionPk: Uint8Array;
  issuedAtMs: number;
  path: string;
  wallets: { stellar: RecordProof; evm: RecordProof; near?: RecordProof; solana?: RecordProof; sui?: RecordProof };
  sessionSignature: Uint8Array;
}

interface RecordProof {
  address: string;
  signature: Uint8Array;
}

/** Exactly the documented body, each field well formed; null otherwise. */
export function toRecordRequest(body: unknown): RecordRequest | null {
  if (!isObj(body) || !exactly(body, ['sessionPublicKey', 'issuedAtMs', 'path', 'wallets', 'sessionSignature'])) return null;
  const sessionPk = bytesOf(body.sessionPublicKey, 32);
  const sessionSignature = bytesOf(body.sessionSignature, 64);
  const { issuedAtMs, path, wallets } = body;
  if (!sessionPk || !sessionSignature || !Number.isSafeInteger(issuedAtMs) || (issuedAtMs as number) < 0) return null;
  if (typeof path !== 'string' || path.length === 0 || path.length > 512) return null;
  if (!isObj(wallets)) return null;
  // The shapes a vault sends (core walletRecordProofsHash's v1, v2, v3 and v4): Solana and Sui never without NEAR.
  const chains: readonly WalletRecordChain[] = (
    [
      ['stellar', 'evm'],
      ['stellar', 'evm', 'near'],
      ['stellar', 'evm', 'near', 'solana'],
      ['stellar', 'evm', 'near', 'sui'],
      ['stellar', 'evm', 'near', 'solana', 'sui'],
    ] as const
  ).find((c) => exactly(wallets, [...c])) ?? [];
  if (chains.length === 0) return null;
  const out = {} as RecordRequest['wallets'];
  for (const chain of chains) {
    const w = wallets[chain];
    if (!isObj(w) || !exactly(w, ['address', 'signature']) || typeof w.address !== 'string' || w.address.length === 0 || w.address.length > (chain === 'sui' ? 66 : 64)) return null;
    const signature = bytesOf(w.signature, WALLET_RECORD_SIGNATURE_BYTES[chain]);
    if (!signature) return null;
    out[chain] = { address: w.address, signature };
  }
  return { sessionPk, issuedAtMs: issuedAtMs as number, path, wallets: out, sessionSignature };
}

const bad = (ctx: Ctx): Response =>
  reject(ctx, 400, 'bad_request', 'Body must be {sessionPublicKey: 32 bytes, issuedAtMs, path, wallets: {stellar: {address, signature}, evm: {address, signature}, near?: {address, signature}, solana?: {address, signature} (only with near), sui?: {address, signature} (only with near)}, sessionSignature: 64 bytes}');

export async function handleWalletRecord(request: Request, env: Env, requestId: string): Promise<Response> {
  const ctx = newCtx(env, requestId, WALLET_RECORD_ENDPOINT, request);
  const gate = await vaultApp(request, env, ctx);
  if (!gate.ok) return gate.response;
  const { app } = gate;
  const limited = await vaultLimits(request, env, ctx, app);
  if (limited) return limited;

  const parsed = await readJson(request, WALLET_RECORD_MAX_BODY);
  if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
  const req = toRecordRequest(parsed.body);
  if (!req) return bad(ctx);
  // D1099: no Solana record where the env's Solana switch is off (its vault derives none; GET /v1/app doesn't list it).
  if (req.wallets.solana && !solanaWalletsOn(env)) return reject(ctx, 400, 'bad_request', 'Solana records are off in this environment');
  // Sui likewise: no Sui record where the env's Sui switch is off.
  if (req.wallets.sui && !suiWalletsOn(env)) return reject(ctx, 400, 'bad_request', 'Sui records are off in this environment');

  const now = Date.now();
  if (Math.abs(now - req.issuedAtMs) > WALLET_RECORD_WINDOW_MS) return done(ctx, 400, { error: 'The record is too old or too new', code: 'stale_record', serverTimeMs: now });
  const root = identityRoot(req.path, app.scope_id);
  if (!root) return reject(ctx, 400, 'bad_request', 'path must be a path of the app’s scope');
  const keyIndex = Number(req.path.slice(req.path.lastIndexOf('#') + 1));

  // Each address proven by its own key for exactly this env, signer, app, path and session.
  const base: WalletRecordContext = { env: env.ENV_NAME, signer: env.SIGNER_ACCOUNT, appId: app.id, scopeId: app.scope_id, path: req.path, sessionPublicKey: req.sessionPk, issuedAtMs: req.issuedAtMs };
  const addresses = {} as Record<WalletRecordChain, string>;
  for (const chain of ['stellar', 'evm', 'near', 'solana', 'sui'] as const) {
    const w = req.wallets[chain];
    if (!w) continue;
    const address = verifyWalletRecord(base, chain, w);
    if (address === null) return done(ctx, 400, { error: 'A wallet record does not verify', code: 'bad_wallet_record', chain });
    addresses[chain] = address;
  }
  // The whole request by the session key: only the vault that opened this session holds it. With a NEAR record the
  // proofs hash is v2's, with a Solana one v3's (core walletRecordProofsHash), so a signature over one set of chains
  // never covers a body with another.
  const proofs: WalletRecordProofs = {
    stellar: { address: addresses.stellar, signature: req.wallets.stellar.signature },
    evm: { address: addresses.evm, signature: req.wallets.evm.signature },
    ...(req.wallets.near ? { near: { address: addresses.near, signature: req.wallets.near.signature } } : {}),
    ...(req.wallets.solana ? { solana: { address: addresses.solana, signature: req.wallets.solana.signature } } : {}),
    ...(req.wallets.sui ? { sui: { address: addresses.sui, signature: req.wallets.sui.signature } } : {}),
  };
  if (!verifyWalletRecordSession(base, proofs, req.sessionSignature)) return reject(ctx, 401, 'invalid_signature', 'Invalid session signature');
  lap(ctx, 'records');

  const user = await directoryUser(env, app.scope_id, root);
  const appIds = userAppIds(env, app, root);
  if (typeof user === 'string' || !appIds) {
    noteDirectoryUnavailable({ requestId, endpoint: ctx.endpoint, appId: app.id }, typeof user === 'string' ? user : 'bad_sub_key');
    return reject(ctx, 503, 'directory_unavailable', 'The wallet directory is unavailable in this environment');
  }

  // The session: live, the app's scope, and on exactly this path (a session of another path is refused).
  const chain = await checkChainSession(env, ctx, app, req.sessionPk, now);
  if (!chain.ok) return chain.response;
  if (chain.session.path !== req.path) return reject(ctx, 403, 'session_mismatch', 'The session is for another path');
  lap(ctx, 'session');

  // NEAR's rules (D762): one NEAR account per user and key index, and one user per NEAR account in a scope. A row only
  // proves that the session's holder also holds that key, not that Hana derived it, so an honest vault (which always
  // derives the same account for a path) never breaks either; a client that does is refused or not listed.
  let nearCode: NearRefusal | null = null;
  if (req.wallets.near) {
    const conflict = await nearConflict(env.DB, { scopeId: app.scope_id, internalId: user.internalId, keyIndex, address: addresses.near });
    if (conflict === 'near_account_mismatch') {
      log({ event: 'directory_near_conflict', requestId, endpoint: ctx.endpoint, appId: app.id, code: conflict }, 'error');
      return reject(ctx, 409, 'near_account_mismatch', 'This user already has another NEAR account recorded for this path');
    }
    if (conflict === 'near_account_taken') log({ event: 'directory_near_conflict', requestId, endpoint: ctx.endpoint, appId: app.id, code: conflict }, 'error');
    if (conflict === 'unreadable') log({ event: 'directory_near_unrecorded', requestId, endpoint: ctx.endpoint, appId: app.id, code: 'internal' }, 'warn');
    nearCode = conflict === 'near_account_taken' ? 'near_account_taken' : conflict === 'unreadable' ? 'internal' : null;
  }
  // Solana's rules are NEAR's (D762, D1099), for the same reason: an honest vault derives one Solana address per path,
  // and a row only proves that the session's holder also holds that key.
  let solanaCode: SolanaRefusal | null = null;
  if (req.wallets.solana) {
    const conflict = await walletConflict(env.DB, 'solana', { scopeId: app.scope_id, internalId: user.internalId, keyIndex, address: addresses.solana });
    if (conflict === 'mismatch') {
      log({ event: 'directory_solana_conflict', requestId, endpoint: ctx.endpoint, appId: app.id, code: 'solana_address_mismatch' }, 'error');
      return reject(ctx, 409, 'solana_address_mismatch', 'This user already has another Solana address recorded for this path');
    }
    if (conflict === 'taken') log({ event: 'directory_solana_conflict', requestId, endpoint: ctx.endpoint, appId: app.id, code: 'solana_address_taken' }, 'error');
    if (conflict === 'unreadable') log({ event: 'directory_solana_unrecorded', requestId, endpoint: ctx.endpoint, appId: app.id, code: 'internal' }, 'warn');
    solanaCode = conflict === 'taken' ? 'solana_address_taken' : conflict === 'unreadable' ? 'internal' : null;
  }
  // Sui's rules are NEAR's too: one Sui address per path, and a row only proves the session's holder holds that key.
  let suiCode: SuiRefusal | null = null;
  if (req.wallets.sui) {
    const conflict = await walletConflict(env.DB, 'sui', { scopeId: app.scope_id, internalId: user.internalId, keyIndex, address: addresses.sui });
    if (conflict === 'mismatch') {
      log({ event: 'directory_sui_conflict', requestId, endpoint: ctx.endpoint, appId: app.id, code: 'sui_address_mismatch' }, 'error');
      return reject(ctx, 409, 'sui_address_mismatch', 'This user already has another Sui address recorded for this path');
    }
    if (conflict === 'taken') log({ event: 'directory_sui_conflict', requestId, endpoint: ctx.endpoint, appId: app.id, code: 'sui_address_taken' }, 'error');
    if (conflict === 'unreadable') log({ event: 'directory_sui_unrecorded', requestId, endpoint: ctx.endpoint, appId: app.id, code: 'internal' }, 'warn');
    suiCode = conflict === 'taken' ? 'sui_address_taken' : conflict === 'unreadable' ? 'internal' : null;
  }

  const written = await writeDirectory(
    env,
    [
      upsertUser(env.DB, user, app.scope_id, req.issuedAtMs),
      upsertWallet(env.DB, user.internalId, { chain: 'stellar', address: addresses.stellar, keyIndex }, req.issuedAtMs),
      upsertWallet(env.DB, user.internalId, { chain: 'evm', address: addresses.evm, keyIndex }, req.issuedAtMs),
      // The path's owner is the account root, as the chain's session says. For a wallet made with a passkey that is the
      // passkey, its `sub` (the hash of its public key, the text the path carries on chain) in clear: kept on purpose
      // (D1047), so support finds the wallet by address and Home finds its backup.
      upsertIdentity(env.DB, { scopeId: app.scope_id, identityKey: await identityKeyHex(app.scope_id, root), internalId: user.internalId, provider: root.provider, sub: root.sub, role: 'root', status: 'active', effectiveAt: null }, now),
      // D919: this app's row for the person, only on a scope marked as shared (the statement checks it).
      upsertUserApp(env.DB, user.internalId, app, appIds, req.issuedAtMs),
    ],
    { requestId, endpoint: ctx.endpoint, appId: app.id },
  );
  if (!written) return reject(ctx, 503, 'directory_write_failed', 'Could not record the wallets, try again later');
  lap(ctx, 'insert');
  // Instant sign-in's step 2 (D982, fingerprints/rows.ts): the `pending` fingerprint rows of the chains this record
  // proved and wrote, and the wallet's rows in the answer. Off (the env's switch, key index, salt key or a v4 contract)
  // it adds nothing and the answer is exactly as before.
  const answer = async (body: Record<string, unknown>, nearLanded: boolean): Promise<Response> => {
    const fingerprints = await fingerprintRowsAfterRecord(
      env,
      { userId: user.internalId, path: req.path, keyIndex, addresses: { stellar: addresses.stellar, evm: addresses.evm, ...(nearLanded ? { near: addresses.near } : {}) }, now },
      { requestId, endpoint: ctx.endpoint, appId: app.id },
    );
    if (fingerprints) lap(ctx, 'fingerprints');
    return done(ctx, 200, fingerprints ? { ...body, fingerprints } : body);
  };
  const internalId = user.internalId;
  const r = req;
  // NEAR on its own (D756): refused by the CHECK until migration 0019 is applied, without undoing the rows above; a
  // concurrent second account for this user and key index meets 0019's unique index (D762).
  async function writeNear(this: void): Promise<{ near: boolean; nearCode?: NearRefusal }> {
    try {
      await upsertWallet(env.DB, internalId, { chain: 'near', address: addresses.near, keyIndex }, r.issuedAtMs).run();
    } catch (e) {
      const text = String(e);
      const code: NearRefusal = /CHECK constraint/u.test(text) ? 'no_migration_0019' : /UNIQUE constraint/u.test(text) ? 'near_account_mismatch' : 'internal';
      log({ event: code === 'near_account_mismatch' ? 'directory_near_conflict' : 'directory_near_unrecorded', requestId, endpoint: ctx.endpoint, appId: app.id, code }, code === 'near_account_mismatch' ? 'error' : 'warn');
      lap(ctx, 'near');
      return { near: false, nearCode: code };
    }
    lap(ctx, 'near');
    return { near: true };
  }

  async function writeSolana(): Promise<{ solana: boolean; solanaCode?: SolanaRefusal }> {
    try {
      await upsertWallet(env.DB, internalId, { chain: 'solana', address: addresses.solana, keyIndex }, r.issuedAtMs).run();
    } catch (e) {
      const text = String(e);
      const code: SolanaRefusal = /CHECK constraint/u.test(text) ? 'no_migration_0052' : /UNIQUE constraint/u.test(text) ? 'solana_address_mismatch' : 'internal';
      log({ event: code === 'solana_address_mismatch' ? 'directory_solana_conflict' : 'directory_solana_unrecorded', requestId, endpoint: ctx.endpoint, appId: app.id, code }, code === 'solana_address_mismatch' ? 'error' : 'warn');
      lap(ctx, 'solana');
      return { solana: false, solanaCode: code };
    }
    lap(ctx, 'solana');
    return { solana: true };
  }

  async function writeSui(): Promise<{ sui: boolean; suiCode?: SuiRefusal }> {
    try {
      await upsertWallet(env.DB, internalId, { chain: 'sui', address: addresses.sui, keyIndex }, r.issuedAtMs).run();
    } catch (e) {
      const text = String(e);
      const code: SuiRefusal = /CHECK constraint/u.test(text) ? 'no_migration_0053' : /UNIQUE constraint/u.test(text) ? 'sui_address_mismatch' : 'internal';
      log({ event: code === 'sui_address_mismatch' ? 'directory_sui_conflict' : 'directory_sui_unrecorded', requestId, endpoint: ctx.endpoint, appId: app.id, code }, code === 'sui_address_mismatch' ? 'error' : 'warn');
      lap(ctx, 'sui');
      return { sui: false, suiCode: code };
    }
    lap(ctx, 'sui');
    return { sui: true };
  }
  if (!req.wallets.near) return answer({ recorded: true }, false);
  const nearOutcome = nearCode ? { near: false, nearCode } : await writeNear();
  // Solana on its own after NEAR (D1099), whatever NEAR's outcome: refused by the CHECK until migration 0052 is applied,
  // without undoing the rows above; a concurrent second address for this user and key index meets 0052's unique index.
  const solanaOutcome = !req.wallets.solana ? {} : solanaCode ? { solana: false, solanaCode } : await writeSolana();
  // Sui on its own after Solana, whatever their outcomes: refused by the CHECK until migration 0053 is applied.
  const suiOutcome = !req.wallets.sui ? {} : suiCode ? { sui: false, suiCode } : await writeSui();
  return answer({ recorded: true, ...nearOutcome, ...solanaOutcome, ...suiOutcome }, nearOutcome.near);

}

/** Why a NEAR record wasn't written (the answer's `nearCode`, D756, D762). */
export type NearRefusal = 'no_migration_0019' | 'near_account_taken' | 'near_account_mismatch' | 'internal';
/** Why a Solana record wasn't written (the answer's `solanaCode`, D1099: NEAR's rules). */
export type SolanaRefusal = 'no_migration_0052' | 'solana_address_taken' | 'solana_address_mismatch' | 'internal';
/** Why a Sui record wasn't written (the answer's `suiCode`: NEAR's rules). */
export type SuiRefusal = 'no_migration_0053' | 'sui_address_taken' | 'sui_address_mismatch' | 'internal';

/**
 * The NEAR rules' check before any write (D762): `near_account_mismatch` when this user already lists another NEAR
 * account at this key index (refused whole: an honest vault never does it); `near_account_taken` when another user of
 * this scope lists this account (only the NEAR row is skipped: with an exported key a stranger could have recorded it
 * first, and the user's other rows must not depend on that); `unreadable` when the read failed; null otherwise.
 */
export async function nearConflict(db: D1Database, w: { scopeId: string; internalId: string; keyIndex: number; address: string }): Promise<'near_account_mismatch' | 'near_account_taken' | 'unreadable' | null> {
  const c = await walletConflict(db, 'near', w);
  return c === 'mismatch' ? 'near_account_mismatch' : c === 'taken' ? 'near_account_taken' : c;
}

/**
 * NEAR's rules' check (D762) for a chain that has them (NEAR, Solana since D1099, and Sui): `mismatch` when this user
 * already lists another address of the chain at this key index, `taken` when another user of this scope lists this
 * one, `unreadable` when the read failed; null otherwise.
 */
export async function walletConflict(db: D1Database, chain: 'near' | 'solana' | 'sui', w: { scopeId: string; internalId: string; keyIndex: number; address: string }): Promise<'mismatch' | 'taken' | 'unreadable' | null> {
  let rows: { user_id: string; address: string; key_index: number }[];
  try {
    rows = (
      await db
        .prepare(
          `SELECT w.user_id, w.address, w.key_index FROM end_user_wallets w
            WHERE w.chain = ?5 AND w.user_id = ?1 AND w.key_index = ?2
           UNION ALL
           SELECT w.user_id, w.address, w.key_index FROM end_user_wallets w JOIN end_users u ON u.user_id = w.user_id
            WHERE w.chain = ?5 AND w.address = ?3 AND u.scope_id = ?4 AND w.user_id <> ?1
           LIMIT 4`,
        )
        .bind(w.internalId, w.keyIndex, w.address, w.scopeId, chain)
        .all<{ user_id: string; address: string; key_index: number }>()
    ).results;
  } catch {
    return 'unreadable';
  }
  if (rows.some((r) => r.user_id === w.internalId && r.address !== w.address)) return 'mismatch';
  if (rows.some((r) => r.user_id !== w.internalId)) return 'taken';
  return null;
}
