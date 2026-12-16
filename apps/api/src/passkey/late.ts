// The API's half of the late-outcome queue (D972 T8, D1097; migration 0051 `passkey_late_outcomes`): the minute's cron
// reads the passkey relay outcomes nobody heard and records them as the request would have (docs/security.md "Slots
// nobody settles").
//
// A row is written by the relayer object (passkey/late-queue.ts) for each passkey relay that ended in a failure naming
// a transaction that may have run, before it answers. When the request's own wait hears a refusal it takes the row
// (passkey/relay.ts `claimOnTime`) and records it itself. What is left `pending` a minute on is one of: a refusal whose
// caller had hung up and whose `waitUntil` allowance ran out; a relay ended by its 150 s deadline after the send (the
// wait said "no verdict", the transaction may land later); an outcome the relayer could not read. For each, this:
//
// 1. reads the transaction's outcome FROM THE CHAIN (the queue stores no refusal text: a contract's text can echo the
//    request), as the relayer reads it (near/tx.ts `waitForOutcome`, with the dropped check on the relayer key's
//    nonce); not known yet: the row waits for the next run, and is given up 24 h after it was queued;
// 2. judges it exactly as the request would have (passkey/relay.ts `judgePasskeyRelay`: an address refusal is read
//    again on both providers);
// 3. takes the row with one conditional UPDATE (`pending` to `recorded` or `no_verdict`): if the request's wait took it
//    meanwhile, nothing more happens here, so a refusal is recorded once;
// 4. settles the slot's leases (the app's given back; the address's given back, or held an hour from now on a
//    mismatch, limits.ts `settleLease`) and writes the record with `late: true` (`recordPasskeyRefusal`).
//
// Bounded: at most LATE_BATCH rows a run, read side by side, fewest attempts first (a row that keeps failing to read
// never holds up a newer one). Rows are deleted LATE_KEEP_MS after they were queued (hourly).
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { nearRpc } from '../near/rpc.ts';
import { waitForOutcome } from '../near/tx.ts';
import type { RelayResult } from '../relayer-key.ts';
import { settleLease } from './limits.ts';
import { judgePasskeyRelay, parseLateTicket, recordPasskeyRefusal, recordsSomething } from './relay.ts';

const HOUR = 3_600_000;
/** A row is read once it is this old: the request's own wait takes the rows it hears within milliseconds of their write. */
export const LATE_MIN_AGE_MS = 60_000;
/** At most this many rows a run. */
export const LATE_BATCH = 10;
/** How long one row's outcome read may take (room for the dropped check's two answers, 2 s apart). */
export const LATE_READ_MS = 5_000;
/** A row whose outcome is still unknown this long after it was queued is given up (logged as an error). */
export const LATE_GIVE_UP_MS = 24 * HOUR;
/** Rows are deleted this long after they were queued, whatever their state. */
export const LATE_KEEP_MS = 7 * 24 * HOUR;

export interface LateRunCounts {
  read: number;
  recorded: number;
  noVerdict: number;
  waiting: number;
  gaveUp: number;
  unreadable: number;
}

interface Row {
  near_tx: string;
  queued_at: number;
  relayer_pk: string | null;
  relayer_nonce: string | null;
  ticket: string | null;
}

type RowOutcome = 'recorded' | 'noVerdict' | 'waiting' | 'gaveUp' | 'unreadable' | 'taken';

const missingTable = (e: unknown): boolean => e instanceof Error && /no such table/iu.test(e.message);

/** Takes a pending row, moving it to `state`; false when someone else took it first. */
async function take(env: Pick<Env, 'DB'>, nearTx: string, state: string, now: number): Promise<boolean> {
  const r = await env.DB.prepare("UPDATE passkey_late_outcomes SET state = ?2, settled_at = ?3 WHERE near_tx = ?1 AND state = 'pending'").bind(nearTx, state, now).run();
  return (r.meta.changes ?? 0) > 0;
}

/**
 * One run of the queue's reader (the API's minute cron). `'missing'` before migration 0051. Throws only when the first
 * read of the table fails for another reason (the cron logs it); a row that fails on its own is left for the next run.
 */
export async function settleLatePasskeyOutcomes(env: Env, now: number = Date.now()): Promise<LateRunCounts | 'missing'> {
  let rows: Row[];
  try {
    rows = (
      await env.DB.prepare("SELECT near_tx, queued_at, relayer_pk, relayer_nonce, ticket FROM passkey_late_outcomes WHERE state = 'pending' AND queued_at <= ?1 ORDER BY attempts, queued_at LIMIT ?2")
        .bind(now - LATE_MIN_AGE_MS, LATE_BATCH)
        .all<Row>()
    ).results;
  } catch (e) {
    if (missingTable(e)) return 'missing';
    throw e;
  }
  const counts: LateRunCounts = { read: rows.length, recorded: 0, noVerdict: 0, waiting: 0, gaveUp: 0, unreadable: 0 };
  const rpc = nearRpc(env);
  await Promise.all(
    rows.map(async (row) => {
      try {
        const outcome = await settleRow(env, rpc, row, now);
        if (outcome !== 'taken') counts[outcome]++;
      } catch {
        // D1 or a read failed part way: the row is left as it is (a taken row is never taken again).
        counts.waiting++;
        log({ event: 'passkey_late_outcome_failed', nearTx: row.near_tx, code: 'internal' }, 'warn');
      }
    }),
  );
  return counts;
}

async function settleRow(env: Env, rpc: ReturnType<typeof nearRpc>, row: Row, now: number): Promise<RowOutcome> {
  const ticket = parseLateTicket(row.ticket);
  if (!ticket) {
    if (!(await take(env, row.near_tx, 'unreadable', now))) return 'taken';
    log({ event: 'passkey_late_outcome_unreadable', nearTx: row.near_tx }, 'error');
    return 'unreadable';
  }
  const { relayer_pk: pk, relayer_nonce: nonce } = row;
  const superseded = pk && nonce ? async (): Promise<boolean> => BigInt((await rpc.viewAccessKey(env.RELAYER_ACCOUNT, pk)).nonce) >= BigInt(nonce) : undefined;
  const outcome = await waitForOutcome(rpc, row.near_tx, env.RELAYER_ACCOUNT, null, { timeoutMs: LATE_READ_MS, ...(superseded ? { superseded } : {}) });
  if (!outcome.ok && (outcome.kind === 'timeout' || outcome.kind === 'rpc')) {
    if (now - row.queued_at >= LATE_GIVE_UP_MS) {
      if (!(await take(env, row.near_tx, 'gave_up', now))) return 'taken';
      // The slot's leases ended long ago; nothing to settle. A refusal, if there was one, stays unrecorded.
      log({ event: 'passkey_late_outcome_unread', requestId: ticket.requestId, appId: ticket.app?.id, endpoint: ticket.endpoint, nearTx: row.near_tx }, 'error');
      return 'gaveUp';
    }
    await env.DB.prepare("UPDATE passkey_late_outcomes SET attempts = attempts + 1 WHERE near_tx = ?1 AND state = 'pending'").bind(row.near_tx).run();
    return 'waiting';
  }
  // As the relayer would have answered it (relayer-key.ts sendWithRetry): only `contract_rejected` can be a verdict.
  const res: RelayResult = outcome.ok
    ? { ok: true, result: outcome.value, nearTx: row.near_tx }
    : outcome.kind === 'failure'
      ? { ok: false, status: 422, code: 'contract_rejected', error: outcome.error, nearTx: row.near_tx, executor: outcome.executor, failedBlock: outcome.block }
      : { ok: false, status: 503, code: 'relayer_busy', error: 'The transaction was dropped', nearTx: row.near_tx };
  const verdict = await judgePasskeyRelay(env, res, { proof: { rpId: ticket.rpId, origin: ticket.origin }, pairWasInForce: ticket.pairWasInForce });
  const records = recordsSomething(res, verdict);
  if (!(await take(env, row.near_tx, records ? 'recorded' : 'no_verdict', Date.now()))) return 'taken';
  await settleLease(env, ticket.lease, verdict.mismatch, Date.now(), ticket.requestId);
  if (records) await recordPasskeyRefusal(env, { ipLimiter: ticket.lease.ipLimiter }, ticket.app, res, verdict, { requestId: ticket.requestId, endpoint: ticket.endpoint, late: true });
  return records ? 'recorded' : 'noVerdict';
}

/** Deletes rows queued more than LATE_KEEP_MS ago (the hourly cron). `'missing'` before migration 0051. */
export async function pruneLatePasskeyOutcomes(env: Pick<Env, 'DB'>, now: number = Date.now()): Promise<number | 'missing'> {
  try {
    const r = await env.DB.prepare('DELETE FROM passkey_late_outcomes WHERE queued_at < ?1').bind(now - LATE_KEEP_MS).run();
    return r.meta.changes ?? 0;
  } catch (e) {
    if (missingTable(e)) return 'missing';
    throw e;
  }
}
