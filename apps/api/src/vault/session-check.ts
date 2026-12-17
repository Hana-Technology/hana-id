// D1162 part B: a share follows its session on the chain. The contract answers `get_session` with `null` for a session
// that can no longer derive: revoked, opened before the owner's floor (D1077), or cut off per wallet (contract layout v7:
// opened before a passkey's removal took force, or at or before an unlink on that wallet). The API ends a wallet's shares
// itself only when it relays such a change, and that write is best effort; an unlink or removal sent straight to the
// contract, or a revoke that failed, left the share able to hand back `K_s` until its own end.
//
// So after an unlock or wake has answered, the API reads the share's session behind the answer (`waitUntil`; nothing is
// added to the answer's path) and ends the share when the answer is a well-formed `null`. The next unlock is then the
// existing `410 share_revoked` (the first one after the cut-off still succeeded: one unlock late, the Tech Lead's choice,
// 2026-12-17). A failed or malformed read does nothing. The claim (at most once per share per SESSION_CHECK_EVERY_MS) is
// made by the unlock's own counter move (shares.ts `advanceShare`), so this costs one RPC view per share per 15 minutes
// and no D1 write of its own unless it ends the share.
//
// SECURITY: one provider's answer decides (the env's failover client, D435), read at `final`. A provider that lies
// `null` signs out every user whose check lands on it while it lies (each signs in again; nothing is exposed); one that
// lies "live" keeps the share as it was before this check existed. Same class as D1082's accepted floor risk, where any
// listed provider can sign everyone out. A `null` ends a share only when the block it was read in is under
// SESSION_CHECK_BLOCK_MAX_AGE_MS old and newer than the share's creation, so a provider stuck behind (which answers
// `null` for every session opened after its last block) ends nothing. The first read being SESSION_CHECK_EVERY_MS after
// the share was made guards only against short lag; the block check guards against a stuck provider.
//
// `null` also means a session the contract has pruned after its expiry (`get_session` hides an expired session once it
// is gone): such a share is at or past its own end, so the only effect is `share_revoked` instead of `share_expired`
// in the last seconds of a share.
//
// The read's 3 s bound is a provider's failure like any other: one that times out is asked after the others for
// RPC_DOWN_MS (30 s) by every request of that isolate (`rpcHealth`), as for any API view.
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { RpcError, nearRpc } from '../near/rpc.ts';
import { isSessionView } from '../views.ts';
import { markRevoked } from './shares.ts';

/** Each provider's bound for the background read (it runs behind the answer; waitUntil allows 30 s in all). */
export const SESSION_CHECK_TIMEOUT_MS = 3_000;

/**
 * How recent the block a `null` was read in must be for the share to end (the floor's own bound, vault/floor.ts
 * FLOOR_BLOCK_MAX_AGE_MS): an older block is a provider behind the chain, whose `null` may only mean "not seen yet".
 */
export const SESSION_CHECK_BLOCK_MAX_AGE_MS = 60_000;

/**
 * What the read found: the session in force, gone (the share was ended), no usable answer (nothing changed), or a
 * `null` from a block too old to trust (nothing changed).
 */
export type SessionCheck = 'live' | 'ended' | 'failed' | 'malformed' | 'stale';

/** Why a read gave no answer, for the log: the transport's reason, the node's own JSON-RPC error, or anything else. Never a URL or a value. */
function failureCode(err: unknown): string {
  if (!(err instanceof RpcError)) return 'internal';
  if (err.failover !== undefined) return err.failover;
  return err.rpc ? 'rpc_error' : 'internal';
}

export interface SessionCheckShare {
  appId: string;
  shareId: Uint8Array;
  sessionPk: Uint8Array;
  /** The share's `created_at` (the API's clock): a `null` from a block before it can't speak for this share's session. */
  createdAt: number;
}

/** The request the answer belonged to, for the log line (never a key, a share id or a session key). */
export interface SessionCheckCtx {
  requestId: string;
  endpoint: string;
}

/**
 * Reads `get_session` for the share's session key and ends the share when the chain answers `null`. Never throws: it
 * runs in `waitUntil`, behind an answer already given.
 */
export async function checkShareSession(env: Env, share: SessionCheckShare, ctx: SessionCheckCtx): Promise<SessionCheck> {
  const base = { requestId: ctx.requestId, appId: share.appId, endpoint: ctx.endpoint };
  // One Rpc for both calls: it stays on the endpoint that answered the view, so the block is that provider's.
  const rpc = nearRpc(env, { viewTimeoutMs: SESSION_CHECK_TIMEOUT_MS });
  let view: unknown;
  let blockHash: string | null;
  try {
    ({ value: view, blockHash } = await rpc.viewInBlock<unknown>(env.SIGNER_ACCOUNT, 'get_session', { session_public_key: [...share.sessionPk] }, 'final'));
  } catch (err) {
    log({ event: 'share_session_check_failed', ...base, code: failureCode(err) }, 'warn');
    return 'failed';
  }
  if (isSessionView(view)) return 'live';
  if (view !== null) {
    log({ event: 'share_session_check_failed', ...base, code: 'malformed' }, 'warn');
    return 'malformed';
  }
  // Only on the way to ending a share: the block's own time (one more call), as the floor judges its reads.
  let blockTime: number | null = null;
  if (blockHash !== null) {
    try {
      blockTime = await rpc.blockTime(blockHash);
    } catch (err) {
      log({ event: 'share_session_check_failed', ...base, code: `block_${failureCode(err)}` }, 'warn');
      return 'failed';
    }
  }
  const now = Date.now();
  if (blockTime === null || now - blockTime >= SESSION_CHECK_BLOCK_MAX_AGE_MS || blockTime <= share.createdAt) {
    const code = blockTime === null ? 'no_block_time' : now - blockTime >= SESSION_CHECK_BLOCK_MAX_AGE_MS ? 'old_block' : 'block_before_share';
    log({ event: 'share_session_check_failed', ...base, code, ...(blockTime === null ? {} : { blockAgeMs: now - blockTime }) }, 'warn');
    return 'stale';
  }
  try {
    // The existing revoke (its wrapped key blanked, D1008): the next unlock, touch, share-status and consent read it.
    await markRevoked(env.DB, share.appId, share.shareId, now);
  } catch {
    log({ event: 'share_session_check_failed', ...base, code: 'storage_unavailable' }, 'error');
    return 'failed';
  }
  log({ event: 'share_session_ended', ...base, code: 'session_gone' }, 'warn');
  return 'ended';
}

/**
 * Hands the check to `waitUntil`, started a macrotask after the answer is returned, so not even its first step runs
 * on the answer's path. Without an execution context (a caller that has none) there is no check.
 */
export function checkShareSessionLater(env: Env, exec: Pick<ExecutionContext, 'waitUntil'> | undefined, share: SessionCheckShare, ctx: SessionCheckCtx): void {
  if (!exec) return;
  exec.waitUntil(new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => checkShareSession(env, share, ctx)).then(() => undefined, () => undefined));
}
