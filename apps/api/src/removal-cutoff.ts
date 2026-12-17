// A passkey removal taking force ends the wallet's vault shares (D1162 part A; migration 0059 `passkey_removals`;
// docs/security.md "A signed-in browser is not signed out when its contract session is cut off").
//
// THE GAP. Once a removal is in force the contract refuses every session of the wallet opened before the moment it
// took force (retire.rs `session_cut_off`), but nothing reaches the API at that moment: the request already ended
// every share (retire.ts), and a device that signed in during the 7-day wait kept its share, and so `K_s`, until the
// share's own end (23 h 50 min, or 7 days on a raised app). The removal is the owner's lever against a lost device.
//
// THE JOB. When the API relays a `retire_root` that succeeded it writes one row (`recordRemovalDue`) with the time the
// contract gave back. The minute's cron (cron-run.ts, a backlog job) takes the rows that have come due, at most
// REMOVALS_PER_RUN a run, oldest check first, and for each makes ONE view read, `get_account` at `final`, through the
// env's endpoints with the run's budget (the late outcomes' rules: a failover may ask each endpoint, each fetch is
// charged before it is sent, a spent budget or the platform's limit is a stop that loses no try). Then, from the
// chain's answer only:
//
// - the removal is in force: the wallet's shares that the contract cuts off at that moment end (links.ts
//   `revokeAccountShares` with `openedBefore` the moment it took force: a session opened before it, or with no open
//   time one made before it plus the longest session), and the row closes `ended`. A share opened after it (a
//   backup's sign-in) is kept. One in force but not yet RECORDED on chain counts as in force, as the contract's own
//   `removal_at` does, so its shares end too; but an unpause that raises the unlock floor can send such a removal
//   back to waiting (retire.rs, governance.rs), and the passkey would sign in again. So that row stays `waiting` and
//   is read again hourly until the chain records it, goes back to waiting (then read at its new time), or 14 days
//   pass (security review of PR 538, M1). A moment past the API's clock + 2 minutes is no answer;
// - it still waits (the chain's clock is behind, or the unlock floor moved it): the row waits for the chain's time,
//   read again a day on at most;
// - there is no removal (cancelled through any route, voided by an unlink, or a read of an account with none): the row
//   closes `cancelled` and nothing ends. A wallet whose removal was cancelled is never signed out here;
// - no answer (a timeout, every endpoint down, a body of the wrong shape): nothing is written but the next check a
//   minute on; the row is read again by a later run. Still unread 14 days past its time, it closes `expired` (every
//   share it could have ended has run out by then) with an error line. A row whose D1 writes throw is moved on the
//   same way, as best it can be, so it can't hold the queue's head.
//
// Running twice ends nothing extra: a closed row is never read again, the revoke takes live shares only and is
// bounded by the moment, and every row write is conditional on `state = 'waiting'` and on the `recorded_at` the run
// read, so a re-request relayed while the run read the chain is never closed or moved by it.
//
// THE CALL BUDGET (D1141). The job's worst case is one view per row on every endpoint: REMOVALS_PER_RUN × endpoints
// (8 with four). It runs on the late outcomes' minutes but the safety minute (:05), where the declared worst case
// stays at 39 of 40 (cron-schedule.ts). D1 queries are not counted.
//
// A lying provider can make this sign one wallet's devices out once (they sign in again), the class D1082 accepted;
// it can also say "no removal" and leave shares to their own end, which is how it was before this job.
//
// Address impact: none. No path, key or derivation is touched.
//
// SECURITY: the row's `sub` is never logged (log.ts drops the field); lines carry counts and the scope only.
import { CallBudget, callStop } from './call-limit.ts';
import type { Env } from './env.ts';
import { parseAccount } from './link-views.ts';
import { revokeAccountShares } from './links.ts';
import { log } from './log.ts';
import { nearRpc, rpcEndpoints } from './near/rpc.ts';

const MINUTE = 60_000;
const DAY = 86_400_000;
/** Rows a run reads at most (the call budget's unit: one view on every endpoint each). */
export const REMOVALS_PER_RUN = 2;
/** The job's worst case a run: one `get_account` per row, on every endpoint (a failover may ask each). */
export const removalCutoffRunCalls = (endpoints: number): number => REMOVALS_PER_RUN * endpoints;
/** A row the chain could not answer for, or still waiting by the chain's clock, is read again no sooner than this. */
export const REMOVAL_RECHECK_MS = MINUTE;
/**
 * A removal in force that the chain has not recorded yet can go back to waiting (an unpause that raises the unlock
 * floor: retire.rs `removal_at`, governance.rs). Its shares end at once, and the row is read again this often until the
 * chain records it (or the give-up passes), so a removal that goes back and later takes force again still reaches the
 * shares opened in between (security review of PR 538, M1).
 */
export const REMOVAL_UNRECORDED_RECHECK_MS = 60 * MINUTE;
/** The latest a row's next read is put off, whatever the chain's time says (review of PR 538, L3). */
export const REMOVAL_MAX_RECHECK_MS = DAY;
/** A moment of taking force past the API's clock by more than this is no answer (review of PR 538, L3; as vault/floor.ts). */
export const REMOVAL_FUTURE_MARGIN_MS = 2 * MINUTE;
/** A row still unread (or still unrecorded) this long past its time closes: every share it could have ended has run out. */
export const REMOVAL_GIVE_UP_MS = 14 * DAY;
/** Closed rows are deleted this long after they closed (the hourly cron). */
export const REMOVAL_KEEP_MS = 30 * DAY;
/** The `endpoint` the revoke's own `link_shares_revoked` line names. */
export const REMOVAL_CUTOFF_ENDPOINT = 'cron:removal_cutoff';

export interface RemovalCutoffCounts {
  read: number;
  ended: number;
  /** In force but not yet recorded on chain: the shares ended, the row kept and read again hourly. */
  unrecorded: number;
  cancelled: number;
  waiting: number;
  /** No answer this run (read again by a later run). */
  failed: number;
  /** Rows not read for want of budget, plus 1 when more rows are due than a run takes (work left, not how much). */
  deferred: number;
  expired: number;
}

interface Row {
  scope_id: string;
  root_ik: string;
  provider: string;
  sub: string;
  due_at: number;
  next_check_at: number;
  /** When the request was written: a re-request writes a new value, so no write of this run lands on it (review L1). */
  recorded_at: number;
}

const missingTable = (e: unknown): boolean => e instanceof Error && /no such table/iu.test(e.message);
/**
 * What a caught error was, for the log (review of PR 538, N2): its class and the first line of its message, so a
 * missing table tells apart from a D1 outage. D1's and the runtime's messages carry no bound value.
 */
const errorClass = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message.split('\n')[0]!.slice(0, 120)}` : typeof e);

/**
 * After a `retire_root` this API relayed succeeded (retire.ts): the wallet's removal takes force at `dueAt` (the
 * contract's answer). One row per wallet; a new request after a cancel opens it again with its new time. Never throws:
 * a failure is logged (`passkey_removal_record_failed`), and the shares then end at their own limits, as before.
 */
export async function recordRemovalDue(
  env: Pick<Env, 'DB'>,
  r: { scopeId: string; rootIk: string; root: { provider: string; sub: string }; dueAt: number },
  ctx: { requestId: string; endpoint: string; appId?: string },
  now: number = Date.now(),
): Promise<boolean> {
  try {
    await env.DB.prepare(
      `INSERT INTO passkey_removals (scope_id, root_ik, provider, sub, due_at, next_check_at, recorded_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)
       ON CONFLICT (scope_id, root_ik) DO UPDATE SET provider = excluded.provider, sub = excluded.sub, due_at = excluded.due_at, next_check_at = excluded.due_at,
         state = 'waiting', checks = 0, in_force_at = NULL, recorded_at = excluded.recorded_at, closed_at = NULL`,
    )
      .bind(r.scopeId, r.rootIk.toLowerCase(), r.root.provider, r.root.sub, r.dueAt, now)
      .run();
    return true;
  } catch (e) {
    log({ event: 'passkey_removal_record_failed', requestId: ctx.requestId, appId: ctx.appId, endpoint: ctx.endpoint, code: missingTable(e) ? 'missing_table' : 'internal', what: errorClass(e) }, 'error');
    return false;
  }
}

/**
 * Moves a waiting row on (another check at `next`, at most a day on; one more read counted). Only the row this run
 * read: a closed row, or one a re-request wrote meanwhile (a new `recorded_at`), is left as it is.
 */
async function recheck(env: Pick<Env, 'DB'>, row: Row, next: number, dueAt: number, now: number, inForceAt: number | null = null): Promise<void> {
  await env.DB.prepare(
    "UPDATE passkey_removals SET next_check_at = ?3, due_at = ?4, in_force_at = ?5, checks = checks + 1 WHERE scope_id = ?1 AND root_ik = ?2 AND state = 'waiting' AND recorded_at = ?6",
  )
    .bind(row.scope_id, row.root_ik, Math.min(next, now + REMOVAL_MAX_RECHECK_MS), dueAt, inForceAt, row.recorded_at)
    .run();
}

/** Closes the waiting row this run read (`ended`, `cancelled`, `expired`); false when it was closed or written again meanwhile. */
async function close(env: Pick<Env, 'DB'>, row: Row, state: 'ended' | 'cancelled' | 'expired', now: number, inForceAt: number | null = null): Promise<boolean> {
  const r = await env.DB.prepare(
    "UPDATE passkey_removals SET state = ?3, closed_at = ?4, in_force_at = ?5, checks = checks + 1 WHERE scope_id = ?1 AND root_ik = ?2 AND state = 'waiting' AND recorded_at = ?6",
  )
    .bind(row.scope_id, row.root_ik, state, now, inForceAt, row.recorded_at)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

/** No answer for this row: given up 14 days past its time, else read again a minute on. */
async function noAnswer(env: Pick<Env, 'DB'>, row: Row, now: number): Promise<'failed' | 'expired'> {
  if (now >= row.due_at + REMOVAL_GIVE_UP_MS) {
    if (!(await close(env, row, 'expired', now))) return 'failed';
    log({ event: 'passkey_removal_cutoff_expired', scopeId: row.scope_id }, 'error');
    return 'expired';
  }
  await recheck(env, row, now + REMOVAL_RECHECK_MS, row.due_at, now);
  return 'failed';
}

type RowOutcome = 'ended' | 'unrecorded' | 'cancelled' | 'waiting' | 'failed' | 'deferred' | 'expired';

/**
 * One run (the API's minute cron). `'missing'` before migration 0059. Throws only when the first read of the table
 * fails for another reason (the cron logs it); a row that fails on its own is left for a later run.
 */
export async function endDueRemovals(env: Env, now: number = Date.now(), calls?: CallBudget): Promise<RemovalCutoffCounts | 'missing'> {
  let rows: Row[];
  try {
    rows = (
      await env.DB.prepare("SELECT scope_id, root_ik, provider, sub, due_at, next_check_at, recorded_at FROM passkey_removals WHERE state = 'waiting' AND next_check_at <= ?1 ORDER BY next_check_at, scope_id, root_ik LIMIT ?2")
        .bind(now, REMOVALS_PER_RUN + 1)
        .all<Row>()
    ).results;
  } catch (e) {
    if (missingTable(e)) return 'missing';
    throw e;
  }
  const counts: RemovalCutoffCounts = { read: 0, ended: 0, unrecorded: 0, cancelled: 0, waiting: 0, failed: 0, deferred: 0, expired: 0 };
  // One more row than a run takes says whether work is left for the next run.
  if (rows.length > REMOVALS_PER_RUN) {
    counts.deferred += rows.length - REMOVALS_PER_RUN;
    rows = rows.slice(0, REMOVALS_PER_RUN);
  }
  const endpoints = rpcEndpoints(env).length;
  const budget = calls ?? new CallBudget(removalCutoffRunCalls(endpoints));
  // Each fetch takes one of the run's share before it is sent (D1141).
  const rpc = nearRpc(env, { budget });
  for (const row of rows) {
    let outcome: RowOutcome;
    try {
      outcome = await checkRow(env, rpc, budget, endpoints, row, now);
    } catch (e) {
      // D1 failed part way. The row is moved on as best it can be, so a row that keeps failing can't hold the queue's
      // head, and the give-up applies to it too (review of PR 538, L2); a closed row is never closed again.
      log({ event: 'passkey_removal_cutoff_failed', scopeId: row.scope_id, code: missingTable(e) ? 'missing_table' : 'internal', what: errorClass(e) }, 'warn');
      outcome = await noAnswer(env, row, now).catch(() => 'failed' as const);
    }
    if (outcome !== 'deferred') counts.read++;
    counts[outcome]++;
  }
  return counts;
}

async function checkRow(env: Env, rpc: ReturnType<typeof nearRpc>, budget: CallBudget, endpoints: number, row: Row, now: number): Promise<RowOutcome> {
  // The row's one view, whole, or nothing: a later run reads it with no try lost.
  if (!budget.fits(endpoints)) return 'deferred';
  let account: ReturnType<typeof parseAccount>;
  try {
    account = parseAccount(await rpc.view<unknown>(env.SIGNER_ACCOUNT, 'get_account', { scope_id: row.scope_id, provider: row.provider, sub: row.sub }, 'final'));
  } catch (e) {
    const stop = callStop(e);
    if (stop) {
      // The platform's limit stops every job of the run; a spent share stops this one. Nothing was read.
      if (stop === 'subrequest_limit') budget.spendAll();
      return 'deferred';
    }
    // No answer (or the wrong shape): nothing is decided. Read again by a later run, until the give-up.
    return noAnswer(env, row, now);
  }
  // The account must be this root's own: a removal shown for any other root says nothing about this wallet.
  const own = !!account && account.root.provider === row.provider && account.root.sub === row.sub;
  const removal = account && own ? (account.retirement ?? null) : null;
  if (!removal) {
    // Cancelled, voided, or never there: nobody is signed out.
    await close(env, row, 'cancelled', now);
    return 'cancelled';
  }
  if (!removal.inForce) {
    // Still waiting by the chain's clock (or moved later by the unlock floor): read again at the chain's own time.
    // Read again at the chain's time, a day on at most (a provider's far-off time can't park the row).
    await recheck(env, row, Math.max(removal.effectiveAtMs, now + REMOVAL_RECHECK_MS), removal.effectiveAtMs, now);
    return 'waiting';
  }
  // In force: `in_force_at_ms` is the moment, recorded or not (the view gives `effective_at_ms` the same value then).
  const since = removal.inForceAtMs ?? removal.effectiveAtMs;
  // A moment past the API's clock is no answer (as vault/floor.ts): a provider can't put shares made later in its reach.
  if (since > now + REMOVAL_FUTURE_MARGIN_MS) return noAnswer(env, row, now);
  const revoked = await revokeAccountShares(env, row.scope_id, { provider: row.provider, sub: row.sub }, { requestId: `cron_removal_${now}`, endpoint: REMOVAL_CUTOFF_ENDPOINT }, now, since);
  if (!revoked) {
    // The revoke failed (logged as `link_shares_revoke_failed`): the row stays for a later run.
    return noAnswer(env, row, now);
  }
  if (!removal.recorded && now < row.due_at + REMOVAL_GIVE_UP_MS) {
    // In force by the block time only: an unpause can still send it back to waiting, and the passkey would open
    // sessions again. The shares are ended now; the row stays and is read again hourly, so whatever comes next (back
    // to waiting and in force later, or recorded) reaches the shares again. Each such revoke is bounded by its own
    // moment, so a second one ends only what a new session opened before it.
    await recheck(env, row, now + REMOVAL_UNRECORDED_RECHECK_MS, row.due_at, now, since);
    return 'unrecorded';
  }
  if (!removal.recorded) log({ event: 'passkey_removal_cutoff_unrecorded', scopeId: row.scope_id, code: 'gave_up' }, 'warn');
  await close(env, row, 'ended', now, since);
  return 'ended';
}

/** The run's line: none while nothing was due; `warn` when a read failed or a row gave up. */
export function removalCutoffLogLine(r: RemovalCutoffCounts | 'missing'): void {
  if (r === 'missing' || (r.read === 0 && r.deferred === 0)) return;
  log({ event: 'passkey_removal_cutoff', outcome: 'ok', removalCutoff: r }, r.failed || r.expired ? 'warn' : 'info');
}

/** Deletes rows closed more than REMOVAL_KEEP_MS ago (the hourly cron); `'missing'` before migration 0059. */
export async function pruneRemovals(env: Pick<Env, 'DB'>, now: number = Date.now()): Promise<number | 'missing'> {
  try {
    const r = await env.DB.prepare("DELETE FROM passkey_removals WHERE state <> 'waiting' AND closed_at < ?1 RETURNING 1 AS gone").bind(now - REMOVAL_KEEP_MS).all();
    return r.results.length;
  } catch (e) {
    if (missingTable(e)) return 'missing';
    throw e;
  }
}
