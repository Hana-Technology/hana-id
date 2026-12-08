// Instant sign-in's chain reads (D982; contract v5, docs/contract-interface.md "Wallet fingerprints"):
// `get_session_opened(session_public_key)`, read at optimistic finality like the vault's other views, and whether the
// env's signer has the fingerprint methods at all.
//
// A contract before v5 has neither: a view answers `MethodNotFound`, and a call to a missing change method still costs
// its gas. So the API asks first (`fingerprintsSupported`, cached) and does nothing on chain for instant sign-in until
// the contract has the views: no fingerprint row, no relay, no confirm (a v4 signer behaves exactly as today).
import type { Env } from '../env.ts';
import { nearRpc } from '../near/rpc.ts';

/** A positive answer is kept this long per isolate (an upgrade only ever adds the views). */
export const SUPPORTED_TTL_MS = 10 * 60_000;
/** A negative answer is kept this long, so the upgrade is seen within a minute. */
export const UNSUPPORTED_TTL_MS = 60_000;

let supported: { value: boolean; until: number; signer: string } | null = null;

/** True for a view error that says the contract has no such method (a v4 signer). */
export const isMethodNotFound = (e: unknown): boolean => e instanceof Error && /MethodNotFound/u.test(e.message);

/**
 * Whether the env's signer has the fingerprint views (a v5 contract). Probed with `get_session_opened` for an all-zero
 * key (null on v5, `MethodNotFound` before it). A failed read answers false without caching: the caller does nothing
 * on chain this time.
 */
export async function fingerprintsSupported(env: Env, now: number = Date.now()): Promise<boolean> {
  if (supported && supported.signer === env.SIGNER_ACCOUNT && now < supported.until) return supported.value;
  try {
    await nearRpc(env).view<unknown>(env.SIGNER_ACCOUNT, 'get_session_opened', { session_public_key: Array.from(new Uint8Array(32)) });
    supported = { value: true, until: now + SUPPORTED_TTL_MS, signer: env.SIGNER_ACCOUNT };
    return true;
  } catch (e) {
    if (isMethodNotFound(e)) {
      supported = { value: false, until: now + UNSUPPORTED_TTL_MS, signer: env.SIGNER_ACCOUNT };
    }
    return false;
  }
}

/** Tests only. */
export function clearFingerprintChainCache(): void {
  supported = null;
}

/** A view answer that doesn't have the documented shape. */
export class FingerprintViewError extends Error {}

/** When the chain says the session was opened (ms), or null (none, revoked, expired, opened by v1 code). Throws on a failed read. */
export async function readSessionOpened(env: Env, sessionPublicKey: Uint8Array): Promise<number | null> {
  const raw = await nearRpc(env).view<unknown>(env.SIGNER_ACCOUNT, 'get_session_opened', { session_public_key: Array.from(sessionPublicKey) });
  if (raw === null) return null;
  if (!Number.isSafeInteger(raw) || (raw as number) < 0) throw new FingerprintViewError('get_session_opened');
  return raw as number;
}
