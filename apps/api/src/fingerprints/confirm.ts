// The confirm route (D982, decision 11; docs/instant-signin-spec.md "Only records a key has confirmed"):
//
//   POST /v1/wallets/fingerprints/confirm  {sessionPublicKey, issuedAtMs, addresses: {stellar?, evm?, near?}, signature}
//     → 200 {confirmed: [chains]}
//
// A later, different full sign-in derived the key and found the same addresses as the record: only then may the
// record reach a partner page. Sent by the vault after a full sign-in (never after an unlock), with the addresses it
// derived and the session key's signature over core `walletConfirmMessage` (one chain's signature is never another's).
//
// Checks: the vault gate and the per-IP limit (not the app's quota); the body; `issuedAtMs` within 5 minutes; every
// address in its chain's canonical form; the signature; its own limit after the signature (CONFIRM_PER_KEY a day per
// session key); the env's switch on and the contract's views there (else nothing is confirmed; held reports, D986,
// don't stop confirms: a held report makes only its own record `disputed`, which is never confirmed). Then the six rules,
// all from the chain and the API's own records, each refusing the whole request:
//   1. the session is live, in the app's scope, on a key-index-0 path, and has been used (`used >= 1`: it derived);
//   2. the session key is not the row's `writer_session_pk`;
//   3. the session was opened (the contract's `get_session_opened`) after the row went `on_chain`, plus
//      OPENED_MARGIN_MS; a session with no stored time (opened by v1 code) is refused. Both times are the chain's own:
//      the opening is the block time of `create_session`, and `on_chain_at` the block time of the final block whose
//      view showed the entry (write.ts, whole-feature review item 2), so no Worker clock is compared with the chain's;
//      the margin covers the gap between blocks. (Rows marked before that change carry the Worker's time when it saw
//      the entry: the same instant to within a NEAR block's clock skew, a second or so, well inside the margin.)
//   4. the same session key made a lookup that returned this row (`wallet_lookups`: this wallet and chain) within the
//      last LOOKUP_FRESH_MS;
//   5. each address equals the row's;
//   6. never from an unlock (review of PR 246, item 8): an unlock reuses a session whose lookup, if any, was made at
//      its own full sign-in; past LOOKUP_FRESH_MS after it, rule 4 refuses. An unlock within those minutes holds the
//      key that same full sign-in derived, so it can confirm no more than the sign-in itself could.
// Only `on_chain` rows of the chains named move to `confirmed` (with `confirmed_by_pk`, `confirmed_at`), under the
// session's own path from the chain (a path in the body is not taken). A chain whose row is not `on_chain` (already
// confirmed, withdrawn, disputed, …) is left as it is and not listed.
//
// The answer lists the chains this request confirmed; every refusal after the signature is `{confirmed: []}` (the
// reason goes to the request log only). SECURITY: nothing here logs an address, a path or a sub.
import {
  FINGERPRINT_CHAINS,
  FINGERPRINT_GENERATION,
  type FingerprintChain,
  WALLET_FINGERPRINT_MAX_BODY,
  WALLET_FINGERPRINT_MESSAGE_WINDOW_MS,
  isCanonicalFingerprintAddress,
  verifyWalletConfirm,
} from '@hana-id/core/wallet-fingerprint';
import type { Env } from '../env.ts';
import { type Ctx, done, lap, newCtx, reject } from '../handlers.ts';
import { readJson } from '../http.ts';
import { checkChainSession } from '../identity/token.ts';
import { log } from '../log.ts';
import { vaultApp, vaultIpLimit } from '../vault/endpoints.ts';
import { fingerprintsSupported, readSessionOpened } from './chain.ts';
import { readInstantSignin } from './settings.ts';
import { FINGERPRINT_DERIVATION_VERSION, FINGERPRINT_KEY_INDEX, bytesOf, exactly, isObj, isTime, pathWallet, sameBytes, walletRows } from './store.ts';
import { perKeyLimit } from './withdraw.ts';

export const FINGERPRINT_CONFIRM_ENDPOINT = '/v1/wallets/fingerprints/confirm';

/** Confirms a session key may send a day. */
export const CONFIRM_PER_KEY = 3;
/** Rule 3's margin for clocks: the session must be opened this long after the row went on chain. */
export const OPENED_MARGIN_MS = 5_000;
/** Rule 4: the lookup must be this recent (a full sign-in confirms within seconds of its lookup). */
export const LOOKUP_FRESH_MS = 10 * 60_000;

interface ConfirmRequest {
  sessionPk: Uint8Array;
  issuedAtMs: number;
  addresses: { chain: FingerprintChain; address: string }[];
  signature: Uint8Array;
}

/** Exactly the documented body: 1 to 3 chains, each a string (canonical form checked after); null otherwise. */
export function toConfirmRequest(body: unknown): ConfirmRequest | null {
  if (!isObj(body) || !exactly(body, ['sessionPublicKey', 'issuedAtMs', 'addresses', 'signature'])) return null;
  const sessionPk = bytesOf(body.sessionPublicKey, 32);
  const signature = bytesOf(body.signature, 64);
  const { issuedAtMs, addresses } = body;
  if (!sessionPk || !signature || !isTime(issuedAtMs) || !isObj(addresses)) return null;
  const keys = Object.keys(addresses);
  if (keys.length < 1 || keys.length > FINGERPRINT_CHAINS.length || !keys.every((k) => (FINGERPRINT_CHAINS as readonly string[]).includes(k))) return null;
  const list: ConfirmRequest['addresses'] = [];
  for (const chain of FINGERPRINT_CHAINS) {
    if (!Object.hasOwn(addresses, chain)) continue;
    const a = addresses[chain];
    if (typeof a !== 'string' || a.length === 0 || a.length > 64) return null;
    list.push({ chain, address: a });
  }
  return { sessionPk, issuedAtMs, addresses: list, signature };
}

function none(ctx: Ctx, why: string): Response {
  log({ event: 'fingerprint_confirm', requestId: ctx.requestId, endpoint: ctx.endpoint, outcome: 'rejected', code: why });
  return done(ctx, 200, { confirmed: [] });
}

export async function handleFingerprintConfirm(request: Request, env: Env, requestId: string): Promise<Response> {
  const ctx = newCtx(env, requestId, FINGERPRINT_CONFIRM_ENDPOINT, request);
  const gate = await vaultApp(request, env, ctx);
  if (!gate.ok) return gate.response;
  const { app } = gate;
  const ipLimited = await vaultIpLimit(request, env, ctx, app, 'fingerprints');
  if (ipLimited) return ipLimited;

  const parsed = await readJson(request, WALLET_FINGERPRINT_MAX_BODY);
  if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
  const req = toConfirmRequest(parsed.body);
  if (!req) return reject(ctx, 400, 'bad_request', 'Body must be {sessionPublicKey: 32 bytes, issuedAtMs, addresses: {stellar?, evm?, near?} (1 to 3), signature: 64 bytes}');
  const now = Date.now();
  if (Math.abs(now - req.issuedAtMs) > WALLET_FINGERPRINT_MESSAGE_WINDOW_MS) return done(ctx, 400, { error: 'The confirm is too old or too new', code: 'stale_confirm', serverTimeMs: now });
  if (!req.addresses.every((a) => isCanonicalFingerprintAddress(a.chain, a.address))) return reject(ctx, 400, 'bad_request', "Each address must be in its chain's canonical form");
  const message = { env: env.ENV_NAME, signer: env.SIGNER_ACCOUNT, appId: app.id, scopeId: app.scope_id, sessionPublicKey: req.sessionPk, issuedAtMs: req.issuedAtMs };
  if (!verifyWalletConfirm(message, req.addresses, req.signature)) return reject(ctx, 401, 'invalid_signature', 'Invalid session signature');
  const keyLimited = await perKeyLimit(env, ctx, req.sessionPk, 'confirm', CONFIRM_PER_KEY);
  if (keyLimited) return keyLimited;
  lap(ctx, 'checks');

  if (!(await readInstantSignin(env)).on) return none(ctx, 'confirm_off');
  if (!(await fingerprintsSupported(env, now))) return none(ctx, 'confirm_unsupported');

  // Rule 1: live, this scope, key index 0, used. One read (M4): a confirm comes after a full sign-in, so its session
  // is long visible on chain.
  const chain = await checkChainSession(env, ctx, app, req.sessionPk, now, { singleRead: true });
  if (!chain.ok) return chain.response;
  if (chain.session.used < 1) return none(ctx, 'confirm_unused_session');
  const wallet = await pathWallet(env, app.scope_id, chain.session.path);
  if (!wallet) return none(ctx, 'confirm_path');
  lap(ctx, 'session');

  // Rule 3's read: when the session was opened, from the chain.
  let opened: number | null;
  try {
    opened = await readSessionOpened(env, req.sessionPk);
  } catch {
    return reject(ctx, 502, 'near_unavailable', 'Could not read the session');
  }
  if (opened === null) return none(ctx, 'confirm_no_opened_time');

  let confirmed: FingerprintChain[];
  try {
    const rows = await walletRows(env.DB, wallet.userId);
    // Rule 4: this session key's lookups that returned this wallet, and their chains.
    const lookups = (
      await env.DB.prepare('SELECT chains FROM wallet_lookups WHERE session_pk = ?1 AND user_id = ?2 AND at > ?3').bind(req.sessionPk, wallet.userId, now - LOOKUP_FRESH_MS).all<{ chains: string }>()
    ).results;
    const looked = new Set(lookups.flatMap((l) => (l.chains === '' ? [] : l.chains.split(','))));
    const targets: { chain: FingerprintChain; address: string }[] = [];
    for (const a of req.addresses) {
      const row = rows.find((r) => r.chain === a.chain);
      if (!row || row.state !== 'on_chain') continue;
      if (row.address !== a.address) return none(ctx, 'confirm_address_differs'); // rule 5
      if (sameBytes(row.writer_session_pk, req.sessionPk)) return none(ctx, 'confirm_writer_session'); // rule 2
      if (row.on_chain_at === null || opened <= row.on_chain_at + OPENED_MARGIN_MS) return none(ctx, 'confirm_opened_before'); // rule 3
      if (!looked.has(a.chain)) return none(ctx, 'confirm_no_lookup'); // rule 4 (and 6)
      targets.push(a);
    }
    if (targets.length === 0) return none(ctx, 'confirm_nothing_on_chain');
    const writes = targets.map((t) =>
      env.DB.prepare(
        "UPDATE wallet_fingerprints SET state = 'confirmed', confirmed_by_pk = ?7, confirmed_at = ?8 WHERE user_id = ?1 AND key_index = ?2 AND generation = ?3 AND derivation_version = ?4 AND chain = ?5 AND address = ?6 AND state = 'on_chain'",
      ).bind(wallet.userId, FINGERPRINT_KEY_INDEX, FINGERPRINT_GENERATION, FINGERPRINT_DERIVATION_VERSION, t.chain, t.address, req.sessionPk, now),
    );
    const results = await env.DB.batch(writes);
    confirmed = targets.filter((_, i) => (results[i]?.meta.changes ?? 0) === 1).map((t) => t.chain);
  } catch {
    return reject(ctx, 503, 'fingerprints_unavailable', 'Could not record the confirm, try again');
  }
  lap(ctx, 'd1');
  log({ event: 'fingerprint_confirm', requestId, endpoint: ctx.endpoint, appId: app.id, outcome: 'ok', code: confirmed.length ? 'confirmed' : 'confirm_nothing_changed' });
  return done(ctx, 200, { confirmed });
}
