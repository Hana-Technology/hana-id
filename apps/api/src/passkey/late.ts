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
// 1. reads the transaction's outcome FROM THE CHAIN, ONCE a run (the queue stores no refusal text: a contract's text
//    can echo the request). Not known yet: the row waits for the next run. Unknown with the relayer key's nonce past
//    it in two runs: dropped (it never ran), no verdict. Still unknown 24 h after the write: given up;
// 2. judges it exactly as the request would have (passkey/relay.ts `judgePasskeyRelay`: an address refusal is read
//    again on both providers). A second look that could not read the list is no verdict yet: the row waits for the
//    next run (until the give-up), never finalised as uncounted on a read failure;
// 3. takes the row with one conditional UPDATE (`pending` to `recorded` or `no_verdict`): if the request's wait took it
//    meanwhile, nothing more happens here, so a refusal is recorded once;
// 4. on a mismatch keeps the address's slot an hour from now (limits.ts `holdLeaseLate`) and writes the record with
//    `late: true` (`recordPasskeyRefusal`). It never gives a slot back: a lease ends by itself, and a hold the request
//    placed must not be lifted by a later, weaker verdict.
//
// THE CALL BUDGET. The cron is one invocation, which the Workers free plan allows 50 subrequests, shared with the floor
// refresh and the quarter-hourly and hourly jobs. This job takes at most `lateCallBudget(endpoints)` outbound calls a
// run: LATE_CALL_BUDGET, or one row's worst case (`lateRowCalls`) when that is more, so the first row of a run always
// fits whole. An RPC call is admitted at once per configured endpoint (its failover may ask each) and charged per
// fetch sent (near/rpc.ts callOne, D1141), a rate limiter call counted once; D1 queries are not counted. Rows are taken one after another. A row starts only when its reads (the `tx` and the
// dropped check) fit, and is judged only when the judge and the record fit; otherwise it waits for the next run
// (`deferred`). The budget alone never gives a row up: only an outcome still unknown at LATE_GIVE_UP_MS is. The
// platform's own limit (the invocation's subrequests spent, D1141) is the budget running out too: the row it stopped is
// deferred with its attempts and its "dropped" count as they were, and the run's later rows wait for the next run.
// The cron runs this job on every minute but the issuer-key and billing minutes (cron-run.ts, cron-schedule.ts), as
// the first backlog of the run's shared budget (D1141 phase 2): its budget is then its share, given after the safety
// jobs ran, at most lateCallBudget.
//
// THE ORDER. First the rows whose outcome was read but whose judging did not fit (`judge_next`), oldest first: the
// run's first row always fits whole, so the oldest such refusal is judged each run. Then the rows past
// LATE_GIVE_UP_MS (one last read each). Then the rest by fewest reads (`attempts` counts reads only, so a row the
// budget skipped is ahead of those read in that run), oldest first. Only an outcome the node reports
// EXECUTED_OPTIMISTIC or later (what the request's own read waits for) is judged; one earlier waits. Rows are deleted LATE_KEEP_MS after
// they were queued (hourly).
import { CallBudget, callStop } from '../call-limit.ts';
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { type FinalOutcome, isUnknownTx, nearRpc, rpcEndpoints } from '../near/rpc.ts';
import { isSettled, waitForOutcome } from '../near/tx.ts';
import type { RelayResult } from '../relayer-key.ts';
import { holdLeaseLate, isPasskeyStateRefusal } from './limits.ts';
import { judgePasskeyRelay, parseLateTicket, recordPasskeyRefusal, recordsSomething } from './relay.ts';

const HOUR = 3_600_000;
/** A row is read once it is this old: the request's own wait takes the rows it hears within milliseconds of their write. */
export const LATE_MIN_AGE_MS = 60_000;
/** At most this many rows are read from D1 a run (the call budget usually stops sooner). */
export const LATE_BATCH = 10;
/** The most outbound calls this job makes in one cron run, unless one row's worst case is more (see THE CALL BUDGET above). */
export const LATE_CALL_BUDGET = 20;
/** A record's rate limiter calls at most: the app's two counts, the address's count and block, the address's hold. */
export const LATE_RECORD_CALLS = 5;
/** The address second look's calls at most: the refused block's time (each endpoint), then two providers' list and block time, twice. */
export const lateSecondLookCalls = (endpoints: number): number => endpoints + 8;
/** One row's calls at most: the `tx` read, then the second look and the record (the dropped check only when the tx is unknown, so never with them). */
export const lateRowCalls = (endpoints: number): number => endpoints + lateSecondLookCalls(endpoints) + LATE_RECORD_CALLS;
/** A run's call budget for this many RPC endpoints: 20, or one row's worst case (21 with four endpoints). */
export const lateCallBudget = (endpoints: number): number => Math.max(LATE_CALL_BUDGET, lateRowCalls(endpoints));
/** Runs that must find the transaction unknown with the key's nonce past it before it counts as dropped. */
export const LATE_DROPPED_RUNS = 2;
/** A row whose outcome is still unknown (or whose second look still can't read the list) this long after it was queued is given up. */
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
  /** Rows left for the next run because the call budget ran out. */
  deferred: number;
}

interface Row {
  near_tx: string;
  queued_at: number;
  relayer_pk: string | null;
  relayer_nonce: string | null;
  ticket: string | null;
  dropped_seen: number;
}

/** A `tx` answer the request's own read would have waited for (RELAY_WAIT_UNTIL, EXECUTED_OPTIMISTIC) or later. */
const EXECUTED = new Set(['EXECUTED_OPTIMISTIC', 'EXECUTED', 'FINAL']);

type RowOutcome = 'recorded' | 'noVerdict' | 'waiting' | 'gaveUp' | 'unreadable' | 'deferred' | 'taken';

/**
 * The run's outbound calls left: the cron's share of the run (D1141, phase 2: given after the safety jobs ran, at most
 * lateCallBudget), or the job's own cap. The job's own NEAR reads (the `tx` read, the dropped check) are charged per
 * fetch where they are sent (near/rpc.ts callOne, the share passed to its Rpc); the judge's second look and the
 * record's rate limiter calls, made through code of their own, are counted at their worst case before they start. A
 * step starts only when its worst case fits, so the run never passes its share.
 */
class Budget {
  constructor(readonly calls: CallBudget) {}
  fits(n: number): boolean {
    return this.calls.fits(n);
  }
  take(n: number): void {
    this.calls.takeMany(Math.min(n, this.calls.left));
  }
  /** The platform refused a call (D1141): nothing more fits this run, nor in any other job of it. */
  spend(): void {
    this.calls.spendAll();
  }
}

const missingTable = (e: unknown): boolean => e instanceof Error && /no such table/iu.test(e.message);

/** Takes a pending row, moving it to `state`; false when someone else took it first. */
async function take(env: Pick<Env, 'DB'>, nearTx: string, state: string, now: number): Promise<boolean> {
  const r = await env.DB.prepare("UPDATE passkey_late_outcomes SET state = ?2, settled_at = ?3 WHERE near_tx = ?1 AND state = 'pending'").bind(nearTx, state, now).run();
  return (r.meta.changes ?? 0) > 0;
}

/** Leaves a pending row for the next run, one more attempt counted (and one more "dropped" sighting, or the count reset). */
async function wait(env: Pick<Env, 'DB'>, nearTx: string, droppedSeen: number, judgeNext = false): Promise<void> {
  await env.DB.prepare("UPDATE passkey_late_outcomes SET attempts = attempts + 1, dropped_seen = ?2, judge_next = ?3 WHERE near_tx = ?1 AND state = 'pending'")
    .bind(nearTx, droppedSeen, judgeNext ? 1 : 0)
    .run();
}

/**
 * One run of the queue's reader (the API's minute cron). `'missing'` before migration 0051. Throws only when the first
 * read of the table fails for another reason (the cron logs it); a row that fails on its own is left for the next run.
 */
export async function settleLatePasskeyOutcomes(env: Env, now: number = Date.now(), calls?: CallBudget): Promise<LateRunCounts | 'missing'> {
  let rows: Row[];
  try {
    rows = (
      await env.DB.prepare(
        "SELECT near_tx, queued_at, relayer_pk, relayer_nonce, ticket, dropped_seen FROM passkey_late_outcomes WHERE state = 'pending' AND queued_at <= ?1 ORDER BY judge_next DESC, queued_at <= ?3 DESC, CASE WHEN judge_next = 1 THEN 0 ELSE attempts END, queued_at LIMIT ?2",
      )
        .bind(now - LATE_MIN_AGE_MS, LATE_BATCH, now - LATE_GIVE_UP_MS)
        .all<Row>()
    ).results;
  } catch (e) {
    if (missingTable(e)) return 'missing';
    throw e;
  }
  const counts: LateRunCounts = { read: rows.length, recorded: 0, noVerdict: 0, waiting: 0, gaveUp: 0, unreadable: 0, deferred: 0 };
  const budget = new Budget(calls ?? new CallBudget(lateCallBudget(rpcEndpoints(env).length)));
  // Its reads take from the run's share as they are sent (D1141).
  const rpc = nearRpc(env, { budget: budget.calls });
  for (const row of rows) {
    let outcome: RowOutcome;
    try {
      outcome = await settleRow(env, rpc, budget, row, now);
    } catch {
      // D1 or a limiter failed part way: the row is left as it is (a taken row is never taken again).
      outcome = 'waiting';
      log({ event: 'passkey_late_outcome_failed', nearTx: row.near_tx, code: 'internal' }, 'warn');
    }
    if (outcome !== 'taken') counts[outcome]++;
  }
  return counts;
}

async function settleRow(env: Env, rpc: ReturnType<typeof nearRpc>, budget: Budget, row: Row, now: number): Promise<RowOutcome> {
  const ticket = parseLateTicket(row.ticket);
  if (!ticket) {
    if (!(await take(env, row.near_tx, 'unreadable', now))) return 'taken';
    log({ event: 'passkey_late_outcome_unreadable', nearTx: row.near_tx }, 'error');
    return 'unreadable';
  }
  const endpoints = rpcEndpoints(env).length;
  const at = { requestId: ticket.requestId, appId: ticket.app?.id, endpoint: ticket.endpoint, nearTx: row.near_tx };
  const late = now - row.queued_at >= LATE_GIVE_UP_MS;
  const giveUp = async (): Promise<RowOutcome> => {
    if (!(await take(env, row.near_tx, 'gave_up', now))) return 'taken';
    // The slot's leases ended long ago. A refusal, if there was one, stays unrecorded.
    log({ event: 'passkey_late_outcome_unread', ...at }, 'error');
    return 'gaveUp';
  };

  // 1. One read of the transaction, no polling, and no waiting on the node (`NONE`: it answers what it has now).
  if (!budget.fits(2 * endpoints)) return 'deferred';
  let final: FinalOutcome | null = null;
  let unknown = false;
  let known = false;
  try {
    const o = await rpc.txStatus(row.near_tx, env.RELAYER_ACCOUNT, 'NONE');
    known = true;
    // A provider that leaves the status out: the settled check alone, as before.
    if (isSettled(o) && (o.final_execution_status === undefined || EXECUTED.has(o.final_execution_status))) final = o;
  } catch (e) {
    // The platform's limit, or the share spent: never read, so nothing is counted against the row (THE CALL BUDGET
    // above). The platform's limit stops every job of the run.
    const stop = callStop(e);
    if (stop) {
      if (stop === 'subrequest_limit') budget.spend();
      return 'deferred';
    }
    unknown = isUnknownTx(e);
  }
  if (!final) {
    // Known but not settled: not dropped, the count starts again. Unknown to the node: has the key's nonce passed it
    // (it can then never be included)? One read, when it fits.
    let dropped = known ? 0 : row.dropped_seen;
    if (unknown && row.relayer_pk && row.relayer_nonce && budget.fits(endpoints)) {
      try {
        const passed = BigInt((await rpc.viewAccessKey(env.RELAYER_ACCOUNT, row.relayer_pk)).nonce) >= BigInt(row.relayer_nonce);
        dropped = passed ? dropped + 1 : 0;
      } catch (e) {
        // Unread: the count stays as it was (and after the platform's limit, nothing more this run).
        if (callStop(e) === 'subrequest_limit') budget.spend();
      }
    }
    if (dropped >= LATE_DROPPED_RUNS) {
      if (!(await take(env, row.near_tx, 'no_verdict', now))) return 'taken';
      log({ event: 'passkey_late_outcome_dropped', ...at }, 'warn');
      return 'noVerdict';
    }
    if (late) return giveUp();
    await wait(env, row.near_tx, dropped);
    return 'waiting';
  }

  // As the relayer would have answered it (relayer-key.ts sendWithRetry): only `contract_rejected` can be a verdict.
  const outcome = await waitForOutcome(rpc, row.near_tx, env.RELAYER_ACCOUNT, final);
  const res: RelayResult = outcome.ok
    ? { ok: true, result: outcome.value, nearTx: row.near_tx }
    : outcome.kind === 'failure'
      ? { ok: false, status: 422, code: 'contract_rejected', error: outcome.error, nearTx: row.near_tx, executor: outcome.executor, failedBlock: outcome.block }
      : { ok: false, status: 502, code: 'near_error', error: outcome.error, nearTx: row.near_tx };

  // 2. The judge, and the record, only when their worst case fits (the second look: the refused block's time on the
  //    env's endpoints, then each of two providers' list and block time, read twice at most).
  const secondLook = !res.ok && isPasskeyStateRefusal(env, res) ? lateSecondLookCalls(endpoints) : 0;
  if (!budget.fits(secondLook + LATE_RECORD_CALLS)) {
    // Read and settled: never given up for the budget; first in the next run.
    await wait(env, row.near_tx, 0, true);
    return 'deferred';
  }
  budget.take(secondLook);
  const verdict = await judgePasskeyRelay(env, res, { proof: { rpId: ticket.rpId, origin: ticket.origin }, pairWasInForce: ticket.pairWasInForce });
  if (verdict.address === 'address_list_unreadable' && !late) {
    // A read failure is no verdict on the proof: try again next run rather than file it as uncounted.
    await wait(env, row.near_tx, row.dropped_seen);
    return 'waiting';
  }
  const records = recordsSomething(res, verdict);

  // 3. Taken once, 4. recorded.
  if (!(await take(env, row.near_tx, records ? 'recorded' : 'no_verdict', Date.now()))) return 'taken';
  if (!records) return 'noVerdict';
  budget.take(LATE_RECORD_CALLS);
  if (verdict.mismatch) await holdLeaseLate(env, ticket.lease, Date.now(), ticket.requestId, ticket.endpoint);
  await recordPasskeyRefusal(env, { ipLimiter: ticket.lease.ipLimiter }, ticket.app, res, verdict, { requestId: ticket.requestId, endpoint: ticket.endpoint, late: true });
  return 'recorded';
}

/**
 * Deletes rows queued more than LATE_KEEP_MS ago (the hourly cron); returns how many. `'missing'` before migration
 * 0051. A row still `pending` then is a relay outcome never recorded (none should be: the give-up comes at 24 h):
 * their count is logged as `passkey_late_pruned_unrecorded` (error).
 */
export async function pruneLatePasskeyOutcomes(env: Pick<Env, 'DB'>, now: number = Date.now()): Promise<number | 'missing'> {
  try {
    const r = await env.DB.prepare('DELETE FROM passkey_late_outcomes WHERE queued_at < ?1 RETURNING state').bind(now - LATE_KEEP_MS).all<{ state: string }>();
    const pending = r.results.filter((x) => x.state === 'pending').length;
    if (pending > 0) log({ event: 'passkey_late_pruned_unrecorded', pruned: pending }, 'error');
    return r.results.length;
  } catch (e) {
    if (missingTable(e)) return 'missing';
    throw e;
  }
}
