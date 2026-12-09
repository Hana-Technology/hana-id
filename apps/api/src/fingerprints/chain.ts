// Instant sign-in's chain reads (D982; contract v5, docs/contract-interface.md "Wallet fingerprints"):
// `get_session_opened(session_public_key)`, read at optimistic finality like the vault's other views;
// `get_wallet_fingerprints`, read at FINAL finality (a row is marked on chain only from a block that can't be reverted:
// whole-feature review, item 4), with the time of the block it was read from; and whether the env's signer has the
// fingerprint methods at all.
//
// A contract before v5 has neither: a view answers `MethodNotFound`, and a call to a missing change method still costs
// its gas. So the API asks first (`fingerprintsSupported`, cached) and does nothing on chain for instant sign-in until
// the contract has the views: no fingerprint row, no relay, no confirm (a v4 signer behaves exactly as today).
import { FINGERPRINT_CHAINS, FINGERPRINT_ENTRY_BYTES, type FingerprintChain, isFingerprintChain } from '@hana-id/core/wallet-fingerprint';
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

/**
 * The entries in the latest FINAL block for `path` at `derivationVersion` (the contract's current generation): chain →
 * 32 bytes, and that block's hash (null when the answer had none). Throws on a failed read or a malformed answer (the
 * caller then relays nothing for this request).
 */
export async function readWalletFingerprints(env: Env, path: string, derivationVersion: number): Promise<{ generation: number; entries: Map<FingerprintChain, Uint8Array>; blockHash: string | null }> {
  const { value: raw, blockHash } = await nearRpc(env).viewInBlock<unknown>(env.SIGNER_ACCOUNT, 'get_wallet_fingerprints', { path, derivation_version: derivationVersion }, 'final');
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new FingerprintViewError('get_wallet_fingerprints');
  const o = raw as { generation?: unknown; entries?: unknown };
  if (!Number.isSafeInteger(o.generation) || (o.generation as number) < 1 || !Array.isArray(o.entries) || o.entries.length > FINGERPRINT_CHAINS.length) throw new FingerprintViewError('get_wallet_fingerprints');
  const entries = new Map<FingerprintChain, Uint8Array>();
  for (const e of o.entries as unknown[]) {
    const x = e as { chain?: unknown; entry?: unknown };
    if (typeof e !== 'object' || e === null || !isFingerprintChain(x.chain) || entries.has(x.chain)) throw new FingerprintViewError('get_wallet_fingerprints entry');
    if (!Array.isArray(x.entry) || x.entry.length !== FINGERPRINT_ENTRY_BYTES || !x.entry.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) throw new FingerprintViewError('get_wallet_fingerprints entry');
    entries.set(x.chain, Uint8Array.from(x.entry as number[]));
  }
  return { generation: o.generation as number, entries, blockHash };
}

/**
 * The chain's own time (ms) of the block a view was read from: rule 3 of the confirm compares it with the chain's time
 * of a session's opening (`get_session_opened`), so both sides are the chain's clock (whole-feature review, item 2).
 * Null when the view had no block hash or the block has no readable time. Throws on a failed read.
 */
export async function blockTimeOf(env: Env, blockHash: string | null): Promise<number | null> {
  return blockHash === null ? null : await nearRpc(env).blockTime(blockHash);
}
