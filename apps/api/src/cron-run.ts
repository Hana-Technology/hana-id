// One run of the API's cron (index.ts `scheduled`), with its call budget (D1141, phase 2; docs/operations.md "The API
// cron's call budget"). Every outside call of a run comes out of one CronBudget (call-limit.ts), CRON_CALL_BUDGET of
// the free plan's 50, in two phases:
//
// 1. The safety jobs, each on its whole reserved share, side by side: the sessions floor (every run), the owner pool's
//    allowance and the NEAR relay account's funds (:05), the billing nonce check (:01, :16, :31, :46: one read per
//    relay key), then the issuer keys (:00, :15, :30, :45). The D1-only jobs start with them (no outside call).
// 2. When every safety job is done, what they did not use goes back to the pool, and the backlog jobs get theirs in
//    order, each its ceiling or what is left: the passkey removals that came due (D1162), late outcomes, the billing
//    reads and copy, usage (partitions, then the copies), the roll-up, the one-wallet job, the EVM relay check.
//
// A job past its share is refused before the call is sent (OutOfBudget: never a failover, never a provider marked down,
// never a lost try; its work waits for its next run). Each job's ceiling is its declared worst case (cron-schedule.ts),
// and the minutes it runs on keep every minute's sum under the budget (phase 1), so in a normal run every share is the
// whole ceiling; the shares are what holds when that sum is wrong. One `api_cron_budget` line per run says each job's
// share and use, and which jobs left work.
//
// Not exported from the entry (index.ts): workerd takes every named export of a Worker's entry for an entrypoint.
import { CronBudget, type CallBudget } from './call-limit.ts';
import { detectDrift } from './changes/drift.ts';
import { CRON_CALL_BUDGET, CRON_TRIGGER, ROLLUP_CALLS, USAGE_PARTITION_CALLS, isBillingRun, isHourlyRun, isLateOutcomesRun, isOneWalletRun, isQuarterHourRun, isRemovalCutoffRun, isRollupStaleRun, isSafetyRun, isUsageRun } from './cron-schedule.ts';
import type { Env } from './env.ts';
import { checkEvmSponsorRelay, evmRelayCheckCalls } from './evm/sponsor.ts';
import { pruneFingerprintLogs, pruneLogLine } from './fingerprints/store.ts';
import { checkRecordVolume } from './fingerprints/volume.ts';
import { guardedChangesMaintenance } from './guarded/cron.ts';
import { identityMaintenance } from './identity/maintenance.ts';
import { issuerKeysRunCalls, syncIssuerKeys } from './issuer-keys.ts';
import { labelsMaintenance } from './labels/cron.ts';
import { detectLabelDrift } from './labels/drift.ts';
import { log } from './log.ts';
import { nearBillingBacklog, nearBillingBacklogCalls, nearBillingNonceCalls, nearBillingNonceCheck } from './near/relay-billing.ts';
import { checkNearRelayFunds, relayFundsRunCalls } from './near/relay-funds.ts';
import { rpcEndpoints } from './near/rpc.ts';
import { ONE_WALLET_IMPORT_CALLS, oneWalletJob } from './one-wallet-job.ts';
import { checkOwnerPoolAllowance, ownerAllowanceRunCalls } from './owner-pool.ts';
import { lateCallBudget, pruneLatePasskeyOutcomes, settleLatePasskeyOutcomes } from './passkey/late.ts';
import { platformKeysMaintenance } from './platform/cron.ts';
import { endDueRemovals, pruneRemovals, removalCutoffLogLine, removalCutoffRunCalls } from './removal-cutoff.ts';
import { EMAIL_SYNC_MAX_CALLS, syncEmailUsage } from './usage/email-sync.ts';
import { IDENTITY_SYNC_MAX_CALLS, syncIdentityUsage } from './usage/identity-sync.ts';
import { ensureUsagePartitions } from './usage/partitions.ts';
import { checkRollupStale, rollupUsage } from './usage/rollup.ts';
import { vaultMaintenance } from './vault/cron.ts';
import { floorRunCalls, refreshSessionsFloor } from './vault/floor.ts';

/** The jobs whose shares are reserved before any backlog's, in the order they are given (phase 1). */
export const SAFETY_JOBS = ['sessions_floor', 'owner_allowance', 'relay_funds', 'near_billing_nonces', 'issuer_keys'] as const;
/** The backlog jobs, given what is left after phase 1, in this order (phase 2). */
export const BACKLOG_JOBS = ['removal_cutoff', 'late_outcomes', 'near_billing', 'usage', 'usage_rollup', 'one_wallet', 'evm_relay_check'] as const;

/** The usage copies' share: the partitions' statement, then the identity and email copies' (D1141). */
export const USAGE_CALLS = USAGE_PARTITION_CALLS + IDENTITY_SYNC_MAX_CALLS + EMAIL_SYNC_MAX_CALLS;

/**
 * One run at `at` (the minute's scheduled time; `cron`, the schedule that fired it). Tests pass a smaller `budget` to
 * see that a backlog never takes a safety job's calls. Throws what the issuer-key sync or an hourly D1 job threw, after
 * every other job finished.
 */
export async function runScheduled(env: Env, at: number, cron: string, budget: CronBudget = new CronBudget(CRON_CALL_BUDGET)): Promise<void> {
  const endpoints = rpcEndpoints(env).length;
  // D1141: each job on its own minutes (cron-schedule.ts). Those minutes need the one-minute trigger: another schedule
  // would skip most jobs without a word, so it is said here.
  if (cron !== CRON_TRIGGER) log({ event: 'cron_trigger_unexpected', outcome: 'error', code: 'unexpected_trigger' }, 'error');
  const hourly = isHourlyRun(at);
  const billingMinute = isBillingRun(at);

  // ---- Phase 1: the safety jobs' shares, reserved first (SAFETY_JOBS' order), then the jobs themselves. ----
  const floorShare = budget.share('sessions_floor', floorRunCalls(endpoints));
  const allowanceShare = isSafetyRun(at) ? budget.share('owner_allowance', ownerAllowanceRunCalls(endpoints)) : undefined;
  const fundsShare = isSafetyRun(at) ? budget.share('relay_funds', relayFundsRunCalls(endpoints)) : undefined;
  const nonceShare = billingMinute ? budget.share('near_billing_nonces', nearBillingNonceCalls(env)) : undefined;
  const issuerShare = isQuarterHourRun(at) ? budget.share('issuer_keys', issuerKeysRunCalls(endpoints)) : undefined;

  // D1077, every run: the owner's floor from the chain, and the sweep after a raise. It logs its own failures and never
  // fails the run.
  const floor = refreshSessionsFloor(env, undefined, undefined, undefined, floorShare).catch(() => log({ event: 'sessions_floor_refresh', outcome: 'error', code: 'internal' }, 'error'));
  // The owner pool's allowance and the relay account's funds, on a quiet minute of their own: both log their own
  // failures and never throw.
  const safety = allowanceShare && fundsShare ? Promise.all([checkOwnerPoolAllowance(env, undefined, allowanceShare), checkNearRelayFunds(env, undefined, fundsShare)]).catch(() => undefined) : undefined;
  // D863: the NEAR relay billing's parked records and the day's nonce check (its backlog part runs in phase 2). Never
  // fails the run (nothing to do before migration 0023).
  const nonces = nonceShare ? nearBillingNonceCheck(env, Date.now(), nonceShare).catch(() => null) : undefined;
  // The JWKS sync with hana-signer (proposals and matured executions; the governance spec's P = 15 min). It records the
  // JWKS observation from its fetch; a throw fails the run, after every other job.
  const issuerKeys = issuerShare ? syncIssuerKeys(env, undefined, undefined, undefined, issuerShare) : undefined;

  // The hourly jobs that read only D1 (no outside call, no share), independent: one failing must not skip another.
  // Settled at once, so a failure while phase 2 runs is held for the end of the run (never an unhandled rejection).
  const hourlyJobs = Promise.allSettled(hourly ? [vaultMaintenance(env), identityMaintenance(env), guardedChangesMaintenance(env), detectDrift(env), labelsMaintenance(env), detectLabelDrift(env)] : []);
  // D1132: the usage roll-up's stale check at :15 (ROLLUP_STALE_MINUTE), an invocation of its own, so a roll-up that
  // never runs (or hangs in the :01 run) is noticed too. One D1 read; never fails the run.
  const rollupStale = isRollupStaleRun(at) ? checkRollupStale(env, at) : undefined;
  // D918: platform keys' activation, expiry and lapse (hourly). Logs its own failures; nothing before migration 0028.
  const platformKeys = hourly ? platformKeysMaintenance(env).catch(() => log({ event: 'platform_keys_cron', outcome: 'error', code: 'internal' }, 'error')) : undefined;
  // D982: instant sign-in's lookups and withdrawals past their retention (hourly); never fails the run, nothing before
  // migration 0040.
  const fingerprintLogs = hourly
    ? pruneFingerprintLogs(env).then((r) => {
        // Before migration 0040 there is nothing to prune: no line at all (review of PR 246, item 10).
        if (r === 'missing') return;
        const [line, level] = pruneLogLine(r);
        log(line, level);
      })
    : undefined;
  // D982, the alerts piece: the hourly count of records written, a spike alerted once per hour; nothing while the env's
  // switch is off. Never fails the run.
  const recordVolume = hourly
    ? checkRecordVolume(env, at)
        .then((r) => {
          if (r === 'off') return;
          log({ event: 'fingerprint_record_volume', outcome: r ? 'ok' : 'error', code: r ? (r.alerted ? 'spike' : undefined) : 'internal', records: r ? r.records : 0 }, r?.alerted ? 'warn' : r ? 'info' : 'warn');
        })
        .catch(() => log({ event: 'fingerprint_record_volume', outcome: 'error', code: 'internal' }, 'warn'))
    : undefined;

  const [issuerResult] = await Promise.allSettled([issuerKeys, floor, safety]);
  const nonceCheck = await nonces;
  // What the safety jobs did not use goes back to the pool.
  budget.settle();

  // ---- Phase 2: the backlogs, each its ceiling or what is left, in BACKLOG_JOBS' order. ----
  const removalShare = isRemovalCutoffRun(at) ? budget.share('removal_cutoff', removalCutoffRunCalls(endpoints)) : undefined;
  const lateShare = isLateOutcomesRun(at) ? budget.share('late_outcomes', lateCallBudget(endpoints)) : undefined;
  const billingShare = nonceCheck ? budget.share('near_billing', nearBillingBacklogCalls(nonceCheck)) : undefined;
  const usageShare = isUsageRun(at) ? budget.share('usage', USAGE_CALLS) : undefined;
  const rollupShare = isUsageRun(at) ? budget.share('usage_rollup', ROLLUP_CALLS) : undefined;
  const oneWalletShare = isOneWalletRun(at) ? budget.share('one_wallet', ONE_WALLET_IMPORT_CALLS) : undefined;
  const evmShare = billingMinute ? budget.share('evm_relay_check', evmRelayCheckCalls(env)) : undefined;

  // D1097 (D972 T8): passkey relay outcomes nobody heard, read from the chain and recorded (passkey/late.ts), on every
  // minute but the issuer-key and billing ones; hourly, rows past their 7 days deleted. Logs its own failures and never
  // fails the run. Nothing before migration 0051, and no line while the queue is empty.
  const lateOutcomes = (
    lateShare
      ? settleLatePasskeyOutcomes(env, undefined, lateShare)
          .then((r) => {
            if (r === 'missing' || r.read === 0) return;
            log({ event: 'passkey_late_outcomes', outcome: 'ok', lateOutcomes: r }, r.gaveUp || r.unreadable ? 'warn' : 'info');
          })
          .catch(() => log({ event: 'passkey_late_outcomes', outcome: 'error', code: 'internal' }, 'error'))
      : Promise.resolve()
  )
    .then(() => (hourly ? pruneLatePasskeyOutcomes(env) : undefined))
    .catch(() => log({ event: 'passkey_late_outcomes_prune', outcome: 'error', code: 'internal' }, 'warn'));
  // D1162 part A: passkey removals that came due, read from the chain; in force, the wallet's cut-off shares end
  // (removal-cutoff.ts). Logs its own line, never fails the run; nothing before migration 0059, no line while none is
  // due. Hourly, rows closed 30 days ago are deleted.
  const removals = (
    removalShare
      ? endDueRemovals(env, Date.now(), removalShare)
          .then(removalCutoffLogLine)
          .catch((e: unknown) => log({ event: 'passkey_removal_cutoff', outcome: 'error', code: 'internal', what: e instanceof Error ? e.name : typeof e }, 'error'))
      : Promise.resolve()
  )
    .then(() => (hourly ? pruneRemovals(env) : undefined))
    .catch(() => log({ event: 'passkey_removal_cutoff_prune', outcome: 'error', code: 'internal' }, 'warn'));
  // D863: the billing records read at FINAL, copied to the usage ledger, lateness checked. Never fails the run.
  const nearBilling = nonceCheck && billingShare ? nearBillingBacklog(env, Date.now(), nonceCheck, billingShare).catch(() => undefined) : undefined;
  // Usage fails open: these log their own failures and never fail the run (the next hour tries again). Partitions
  // first, so the copy and the hour's events have their months. Then (D1132) the per-app usage roll-up, after the
  // identity copy (it reads the tokens just copied), in the same Neon window: no wake-up of its own. None of them throws
  // by design; one that does anyway is logged by the step it came from.
  const usage = usageShare ? runUsage(env, at, usageShare, rollupShare) : undefined;
  // EVM sponsorship (D848): the relayer's balance and stuck transactions, and the billing copy; nothing without its
  // config. Its clock is the run's scheduled time, as every other job's minute. Never fails the run.
  const evmRelayCheck = evmShare ? checkEvmSponsorRelay(env, at, evmShare).catch(() => undefined) : undefined;

  // One wallet per person: the wallet directory's sign-ins to the email issuer, the hour's alerts and the pruning. Logs
  // its own failures and never fails the run.
  const oneWallet = oneWalletShare ? oneWalletJob(env, at, oneWalletShare) : undefined;

  const [vault, identity, guarded, drift, labels, labelDrift] = await hourlyJobs;
  await Promise.all([removals, lateOutcomes, usage, fingerprintLogs, recordVolume, evmRelayCheck, nearBilling, platformKeys, rollupStale, oneWallet]);
  logCronBudget(budget);
  if (vault?.status === 'rejected') log({ event: 'vault_maintenance', outcome: 'error', code: 'internal' }, 'error');
  if (identity?.status === 'rejected') log({ event: 'identity_maintenance', outcome: 'error', code: 'internal' }, 'error');
  if (guarded?.status === 'rejected') log({ event: 'guarded_change_cron', outcome: 'error', code: 'internal' }, 'error');
  if (drift?.status === 'rejected') log({ event: 'drift_detection', outcome: 'error', code: 'internal' }, 'error');
  // D894: partner labels' hourly job and drift check, logged and thrown as the guarded changes' are.
  if (labels?.status === 'rejected') log({ event: 'labels_cron', outcome: 'error', code: 'internal' }, 'error');
  if (labelDrift?.status === 'rejected') log({ event: 'label_drift_detection', outcome: 'error', code: 'internal' }, 'error');
  if (issuerResult?.status === 'rejected') throw issuerResult.reason;
  if (vault?.status === 'rejected') throw vault.reason;
  if (identity?.status === 'rejected') throw identity.reason;
  if (guarded?.status === 'rejected') throw guarded.reason;
  if (drift?.status === 'rejected') throw drift.reason;
  if (labels?.status === 'rejected') throw labels.reason;
  if (labelDrift?.status === 'rejected') throw labelDrift.reason;
}

/** The usage ledger's hour at :01: partitions, then the identity and email copies, then the roll-up. Never throws. */
async function runUsage(env: Env, at: number, usage: CallBudget, rollup: CallBudget | undefined): Promise<void> {
  let step: 'copies' | 'rollup' = 'copies';
  try {
    await ensureUsagePartitions(env, usage);
    await Promise.all([syncIdentityUsage(env, undefined, usage), syncEmailUsage(env, undefined, usage)]);
    step = 'rollup';
    await rollupUsage(env, at, rollup);
  } catch {
    log(step === 'rollup' ? { event: 'usage_rollup_failed', code: 'internal' } : { event: 'usage_sync_failed', code: 'internal' }, 'error');
  }
}

/**
 * The run's one `api_cron_budget` line (D1141): the budget, the calls made, each job's ceiling, share, use and
 * refusals, and the jobs that left work for their next run. `info`; `warn` when a job left work; `error` after the
 * platform's own limit (the invocation's subrequests spent: a call the budget did not count, docs/operations.md).
 */
export function logCronBudget(budget: CronBudget): void {
  const deferred = budget.deferred();
  const limit = budget.limitHit;
  const code = limit ? { code: 'subrequest_limit' } : deferred.length ? { code: 'deferred' } : {};
  log({ event: 'api_cron_budget', outcome: limit ? 'error' : 'ok', ...code, cronBudget: { total: budget.total, used: budget.used, jobs: budget.summary(), deferred } }, limit ? 'error' : deferred.length ? 'warn' : 'info');
}
