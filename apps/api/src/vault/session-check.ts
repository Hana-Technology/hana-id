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
// `null` can sign one user out (they sign in again); one that lies "live" keeps the share as it was before this check
// existed. Same class as D1082's accepted floor risk, where any listed provider can sign everyone out. A lagging
// provider can't end a new share: the first read is SESSION_CHECK_EVERY_MS after the share was made.
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { nearRpc } from '../near/rpc.ts';
import { isSessionView } from '../views.ts';
import { markRevoked } from './shares.ts';

/** Each provider's bound for the background read (it runs behind the answer; waitUntil allows 30 s in all). */
export const SESSION_CHECK_TIMEOUT_MS = 3_000;

/** What the read found: the session in force, gone (the share was ended), or no usable answer (nothing changed). */
export type SessionCheck = 'live' | 'ended' | 'failed' | 'malformed';

export interface SessionCheckShare {
  appId: string;
  shareId: Uint8Array;
  sessionPk: Uint8Array;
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
  let view: unknown;
  try {
    view = await nearRpc(env, { viewTimeoutMs: SESSION_CHECK_TIMEOUT_MS }).view<unknown>(env.SIGNER_ACCOUNT, 'get_session', { session_public_key: [...share.sessionPk] }, 'final');
  } catch {
    log({ event: 'share_session_check_failed', ...base, code: 'near_unavailable' }, 'warn');
    return 'failed';
  }
  if (isSessionView(view)) return 'live';
  if (view !== null) {
    log({ event: 'share_session_check_failed', ...base, code: 'malformed' }, 'warn');
    return 'malformed';
  }
  try {
    // The existing revoke (its wrapped key blanked, D1008): the next unlock, touch, share-status and consent read it.
    await markRevoked(env.DB, share.appId, share.shareId, Date.now());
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
