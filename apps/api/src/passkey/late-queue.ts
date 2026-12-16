// The relayer's half of the late-outcome queue (D972 T8, D1097; migration 0051 `passkey_late_outcomes`). A passkey
// relay's caller may never hear its answer: it hung up and `waitUntil`'s allowance ran out, or the relay's 150 s
// deadline ended the wait after the transaction was sent. So the relayer object writes a row for every passkey relay
// that ended in a failure naming a transaction that may have run, BEFORE it answers; the API takes the row when it
// hears the answer in time (passkey/relay.ts `claimOnTime`), and the minute's cron reads what is left
// (passkey/late.ts `settleLatePasskeyOutcomes`). The relayer judges nothing: it does not know the app, the address or what a
// mismatch is. It stores the public transaction hash, its key's public key and nonce, its own answer's code, and the
// API's ticket exactly as given (passkey/relay.ts `lateTicket`: no proof, token, key, `sub` or IP address).
//
// Only a passkey relay carries a ticket: every other caller's relay is as before (no write, no wait).
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { before } from '../near/tx.ts';
import type { RelayResult } from '../relayer-key.ts';

/** The longest a ticket may be (the column's CHECK): a ticket over it is not written, and a log line says so. */
export const LATE_TICKET_MAX = 2048;
/** How long the relayer waits for its row's write before it answers anyway (logged: that relay's outcome is not queued). */
export const LATE_QUEUE_WRITE_MS = 3_000;
/**
 * Failures with a transaction that certainly never ran: the node refused it (`near_rejected`), or it was dropped or
 * never got a valid nonce (`relayer_busy`). Nothing can land later, so nothing is queued.
 */
const NEVER_RAN: ReadonlySet<string> = new Set(['near_rejected', 'relayer_busy']);

/** Whether a relay's answer is queued: a failure naming a transaction that may have run (a refusal, a timeout, an unread outcome). */
export function queuesLate(result: RelayResult): result is Extract<RelayResult, { ok: false }> & { nearTx: string } {
  return !result.ok && typeof result.nearTx === 'string' && result.nearTx.length > 0 && !NEVER_RAN.has(result.code);
}

/**
 * Writes the row for one passkey relay's answer (when `queuesLate`), bounded by LATE_QUEUE_WRITE_MS. Never throws:
 * a write that fails or is slow is logged (`passkey_late_unqueued`), and that relay's outcome is recorded only if the
 * API hears it in time, as before. A row already there (the API took it first) is left as it is.
 */
export async function queueLateOutcome(env: Pick<Env, 'DB'>, ticket: string, result: RelayResult, at: { requestId?: string; pool: string; keyIndex: number }): Promise<void> {
  if (!queuesLate(result)) return;
  if (ticket.length > LATE_TICKET_MAX) {
    log({ event: 'passkey_late_unqueued', requestId: at.requestId, pool: at.pool, keyIndex: at.keyIndex, nearTx: result.nearTx, code: 'ticket_too_long' }, 'error');
    return;
  }
  try {
    const write = env.DB.prepare(
      `INSERT INTO passkey_late_outcomes (near_tx, queued_at, relayer_pk, relayer_nonce, answered, ticket, state) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending')
       ON CONFLICT (near_tx) DO NOTHING`,
    )
      .bind(result.nearTx, Date.now(), result.relayerPk ?? null, result.relayerNonce ?? null, result.code, ticket)
      .run();
    await before(write, Date.now() + LATE_QUEUE_WRITE_MS);
  } catch {
    log({ event: 'passkey_late_unqueued', requestId: at.requestId, pool: at.pool, keyIndex: at.keyIndex, nearTx: result.nearTx, code: 'write_failed' }, 'error');
  }
}
