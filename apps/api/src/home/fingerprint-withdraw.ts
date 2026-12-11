// Passport Home's withdrawal of a wallet fingerprint (D982; docs/instant-signin-spec.md "Passport Home" item 3):
//
//   POST /v1/home/fingerprint-withdraw  {scopeId, chain, address}  → 200 {reported: true}
//
// Home opened a wallet, derived its addresses, and one differs from Journear's record for it. Besides its existing
// mismatch report (home/mismatch.ts, which never carries an address), the page sends this one, naming the chain and the
// address it derived, so the fingerprint row of that chain is withdrawn with the same effect as the vault's withdrawal
// (fingerprints/withdraw.ts `applyWithdrawal`: that chain only, only when the derived address differs from the
// fingerprint row's own, held as `disputed` while its scope or the env is held, one alert). Home compares with the fingerprint row,
// never with a directory row (a user may have several directory rows for one chain, D179's residual).
//
// Who may report: a Home identity (`homeGate`: the auth origin, a fresh Google or email token, the Home key's
// signature, single use). The wallet is the identity's path in that scope as the chain stores it (its own, or its
// account root's for an active member; nothing for a pending member or an unread view; session-standing.ts), never a
// path or user named in the body. A passkey whose removal is in force in that scope reports nothing (root.ts
// `assertSignInKept`, P5-c review). Limits: `homeGate`'s per IP and per Home key. Taken whether or not the env's switch
// is on. The answer is the same `{reported: true}` whatever happened (a scope or a record can't be probed).
//
// SECURITY: nothing here logs the body, an address, a path or a sub.
import { type FingerprintChain, isCanonicalFingerprintAddress, isFingerprintChain } from '@hana-id/core/wallet-fingerprint';
import type { Env } from '../env.ts';
import { applyWithdrawal } from '../fingerprints/withdraw.ts';
import { pathWallet } from '../fingerprints/store.ts';
import { done, lap, newCtx, reject } from '../handlers.ts';
import { sessionStanding } from '../session-standing.ts';
import { homeGate } from './identity.ts';
import { assertSignInKept } from './root.ts';

export const HOME_FINGERPRINT_WITHDRAW_ENDPOINT = '/v1/home/fingerprint-withdraw';

export const HOME_FP_WITHDRAW_PER_IP_MINUTE = 10;
export const HOME_FP_WITHDRAW_PER_KEY_MINUTE = 5;
const MAX_BODY_BYTES = 512;

export interface HomeWithdrawReport {
  scopeId: string;
  chain: FingerprintChain;
  address: string;
}

/** Exactly the three fields, the address in its chain's canonical form; null otherwise. */
export function parseHomeWithdraw(bytes: Uint8Array): HomeWithdrawReport | null {
  if (bytes.length === 0 || bytes.length > MAX_BODY_BYTES) return null;
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 3 || !['scopeId', 'chain', 'address'].every((k) => Object.hasOwn(o, k))) return null;
  if (typeof o.scopeId !== 'string' || !/^[a-z0-9]{1,64}$/u.test(o.scopeId)) return null;
  if (!isFingerprintChain(o.chain) || !isCanonicalFingerprintAddress(o.chain, o.address)) return null;
  return { scopeId: o.scopeId, chain: o.chain, address: o.address as string };
}

export async function handleHomeFingerprintWithdraw(request: Request, env: Env, requestId: string, now: number = Date.now()): Promise<Response> {
  const ctx = newCtx(env, requestId, HOME_FINGERPRINT_WITHDRAW_ENDPOINT, request);
  const gate = await homeGate(request, env, ctx, { ipPerMinute: HOME_FP_WITHDRAW_PER_IP_MINUTE, keyPerMinute: HOME_FP_WITHDRAW_PER_KEY_MINUTE, window: 'fp-withdraw' }, now);
  if (!gate.ok) return gate.response;
  lap(ctx, 'identity');
  const report = parseHomeWithdraw(gate.body);
  if (!report) return reject(ctx, 400, 'bad_request', "Body must be {scopeId, chain: stellar|evm|near, address: the chain's canonical form}");
  // A passkey whose removal is in force (or that the chain can't clear) withdraws nothing of its former wallet (root.ts).
  try {
    await assertSignInKept(env, report.scopeId, gate.identity, now);
  } catch {
    return done(ctx, 200, { reported: true });
  }
  const standing = await sessionStanding(env, report.scopeId, gate.identity.provider, gate.identity.sub, 0);
  if (!standing.confirmed || standing.pending) return done(ctx, 200, { reported: true });
  const wallet = await pathWallet(env, report.scopeId, standing.path);
  if (!wallet) return done(ctx, 200, { reported: true });
  lap(ctx, 'path');
  try {
    await applyWithdrawal(env, { userId: wallet.userId, scopeId: report.scopeId, chain: report.chain, address: report.address, source: 'home', app: null, sentToPage: false, shownInWindow: false, requestId, now });
  } catch {
    return reject(ctx, 503, 'home_directory_unavailable', 'Could not reach the records, try again');
  }
  lap(ctx, 'd1');
  return done(ctx, 200, { reported: true });
}
