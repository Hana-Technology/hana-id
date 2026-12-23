// Which minute of the API's one-minute trigger runs which job, and what each job may cost (D1141, phase 1; D1077 for
// the trigger). Cloudflare's free plan allows an invocation 50 outside subrequests, and sandbox-dev's account has no
// trigger left (5 of 5), so the jobs are spread over the minutes of the one trigger instead: no minute's declared
// worst case passes CRON_CALL_BUDGET, 40 of the 50, the margin the admin crons keep (redirect hops and miscounts fit in
// the other 10). docs/operations.md "The API cron's call budget" has the table; test/cron-budget.test.ts recounts it
// from these constants and measures it, so a call added to any job fails there until both are updated. Since phase 2
// each job's worst case here is also its ceiling inside the run's one shared budget (cron-run.ts, call-limit.ts
// CronBudget), which enforces the 40 whatever these sums say.
//
// | Minute (of each hour)  | Jobs                                                                         |
// | every                  | the sessions floor                                                           |
// | :00 :15 :30 :45        | + the Google JWKS sync with hana-signer (issuer keys; no late outcomes)      |
// | :01 :16 :31 :46        | + the NEAR relay's billing, EVM sponsorship's relay check (no late outcomes) |
// | :01                    | + the usage ledger: partitions, the identity and email copies, the roll-up   |
// | :31                    | + the one-wallet job: the directory's sign-ins to the email issuer             |
// | :05                    | + the owner pool's allowance and the NEAR relay account's funds               |
// | :10                    | + the hourly jobs that read only D1, and the late-outcome prune               |
// | every other minute     | + the passkey relay outcomes nobody heard (late outcomes)                    |
// | the same, but :05      | + the passkey removals that came due (removal cut-off, D1162)                |
//
// Each job's worst case is its cap: an RPC read counts once per configured endpoint (a failover may ask each), a
// ledger statement once (Hyperdrive isn't documented as a subrequest: counted to be safe), D1 queries not at all, and
// Durable Object calls only where the job's own cap counts them (late outcomes). The usage copies follow the
// partitions at :01, a minute after the admin Worker's quarter-hour run opened the ledger, so they share its Neon
// window instead of waking it (D872). Moving a job to another minute needs no deploy step: every env's Worker has the
// one-minute trigger (scripts/gen-wrangler.ts).
import { ROLLUP_APPS_PER_RUN, ROLLUP_GROUPS_PER_STATEMENT } from '@hana-id/console-core';
import { MIRROR_BATCHES } from './evm/sponsor-billing.ts';
import { issuerKeysRunCalls } from './issuer-keys.ts';
import { relayFundsRunCalls } from './near/relay-funds.ts';
import { ownerAllowanceRunCalls } from './owner-pool.ts';
import { nearBillingRunCalls } from './near/relay-billing.ts';
import { ONE_WALLET_IMPORT_CALLS } from './one-wallet-job.ts';
import { lateCallBudget } from './passkey/late.ts';
import { EMAIL_SYNC_MAX_CALLS } from './usage/email-sync.ts';
import { IDENTITY_SYNC_MAX_CALLS } from './usage/identity-sync.ts';
import { removalCutoffRunCalls } from './removal-cutoff.ts';
import { floorRunCalls } from './vault/floor.ts';

/** Outside calls a minute's run may make at most, of the free plan's 50 (D1141: the Tech Lead's 40). */
export const CRON_CALL_BUDGET = 40;

/**
 * The one trigger every job's minute assumes (scripts/gen-wrangler.ts writes it; deploy:env checks wrangler set it).
 * A run fired by any other schedule (one set by hand) is logged `cron_trigger_unexpected`.
 */
export const CRON_TRIGGER = '* * * * *';

/** The run's minute of the hour (UTC), from its scheduled time. */
export const cronMinute = (scheduledTime: number): number => new Date(scheduledTime).getUTCMinutes();

/** The issuer-key sync's minutes: 0, 15, 30, 45 (the governance spec's P = 15 min). */
export const isQuarterHourRun = (scheduledTime: number): boolean => cronMinute(scheduledTime) % 15 === 0;
/** The NEAR relay billing's and EVM relay check's minutes: 1, 16, 31, 46 (a minute after the issuer keys). */
export const isBillingRun = (scheduledTime: number): boolean => cronMinute(scheduledTime) % 15 === 1;
/** The usage ledger's hourly minute: 1. */
export const USAGE_MINUTE = 1;
export const isUsageRun = (scheduledTime: number): boolean => cronMinute(scheduledTime) === USAGE_MINUTE;
/** The owner pool's allowance and the relay account's funds: minute 5, a quiet minute of their own. */
export const SAFETY_MINUTE = 5;
/** The usage roll-up's stale check (D1132; usage/rollup.ts checkRollupStale): one D1 read, no outside call. */
export const ROLLUP_STALE_MINUTE = 15;
export const isRollupStaleRun = (t: number): boolean => cronMinute(t) === ROLLUP_STALE_MINUTE;
export const isSafetyRun = (scheduledTime: number): boolean => cronMinute(scheduledTime) === SAFETY_MINUTE;
/** The hourly jobs that read only D1 (vault, identity, guarded changes, drift, labels, platform keys, instant sign-in): minute 10. */
export const HOURLY_MINUTE = 10;
export const isHourlyRun = (scheduledTime: number): boolean => cronMinute(scheduledTime) === HOURLY_MINUTE;
/**
 * The one-wallet job (one-wallet-job.ts): minute 31. The other minutes have no room for its calls (39 of the 40 at most
 * of them); a billing minute without the usage ledger's hour has.
 */
export const ONE_WALLET_MINUTE = 31;
export const isOneWalletRun = (scheduledTime: number): boolean => cronMinute(scheduledTime) === ONE_WALLET_MINUTE;
/** Late passkey outcomes: every minute but the issuer-key and billing minutes (8 an hour; D1141 answer 3). */
export const isLateOutcomesRun = (scheduledTime: number): boolean => !isQuarterHourRun(scheduledTime) && !isBillingRun(scheduledTime);
/**
 * The passkey removals that came due (D1162 part A, removal-cutoff.ts): the late outcomes' minutes but the safety
 * minute, whose worst case has no room for it (51 an hour; a due removal waits 3 minutes at most for its run).
 */
export const isRemovalCutoffRun = (scheduledTime: number): boolean => isLateOutcomesRun(scheduledTime) && !isSafetyRun(scheduledTime);

/**
 * EVM sponsorship's relay check with sponsorship off (every env today; D848): the billing copy's ledger statements, its
 * one-by-one retries included (D1141 phase 2 caps them). With sponsorship on, EVM_RELAY_CHECK_CHAIN_CALLS more per
 * chain (evm/sponsor.ts evmRelayCheckCalls): its share is the last of the run's (cron-run.ts), so it never passes the
 * budget, and the per-chain cap holds whatever the pool has left.
 */
export const EVM_RELAY_CHECK_CALLS_OFF = MIRROR_BATCHES;

/**
 * The usage partitions' one statement (usage/partitions.ts ensureUsagePartitions), taken from the usage share before it
 * is sent. test/cron-budget.test.ts's measured runs count it by its SQL and check every statement sent was charged.
 */
export const USAGE_PARTITION_CALLS = 1;

/**
 * The per-app usage roll-up's ledger statements a run (D1132, usage/rollup.ts, after the identity copy at :01): one,
 * since a run reads at most 40 apps (ROLLUP_APPS_PER_RUN) and a statement takes 40 groups (ROLLUP_GROUPS_PER_STATEMENT).
 */
export const ROLLUP_CALLS = Math.ceil(ROLLUP_APPS_PER_RUN / ROLLUP_GROUPS_PER_STATEMENT);

/** One job of the cron: when it runs and its worst case with this many RPC endpoints. */
export interface CronJob {
  job: string;
  runs: (scheduledTime: number) => boolean;
  worst: (endpoints: number) => number;
}

export const CRON_JOBS: readonly CronJob[] = [
  { job: 'sessions_floor', runs: () => true, worst: floorRunCalls },
  { job: 'issuer_keys', runs: isQuarterHourRun, worst: issuerKeysRunCalls },
  { job: 'late_outcomes', runs: isLateOutcomesRun, worst: lateCallBudget },
  { job: 'removal_cutoff', runs: isRemovalCutoffRun, worst: removalCutoffRunCalls },
  { job: 'near_billing', runs: isBillingRun, worst: nearBillingRunCalls },
  { job: 'evm_relay_check', runs: isBillingRun, worst: () => EVM_RELAY_CHECK_CALLS_OFF },
  { job: 'usage', runs: isUsageRun, worst: () => USAGE_PARTITION_CALLS + IDENTITY_SYNC_MAX_CALLS + EMAIL_SYNC_MAX_CALLS + ROLLUP_CALLS },
  { job: 'owner_allowance', runs: isSafetyRun, worst: ownerAllowanceRunCalls },
  { job: 'relay_funds', runs: isSafetyRun, worst: relayFundsRunCalls },
  { job: 'one_wallet', runs: isOneWalletRun, worst: () => ONE_WALLET_IMPORT_CALLS },
  // No share at all: test/cron-budget.test.ts's measured runs check that a run sends only what its shares counted, so
  // an outside call added to an hourly D1 job fails there.
  { job: 'hourly_d1', runs: isHourlyRun, worst: () => 0 },
];


/** Each job a run at `scheduledTime` starts, with its worst case. */
export function cronJobsAt(scheduledTime: number, endpoints: number): { job: string; worst: number }[] {
  return CRON_JOBS.filter((j) => j.runs(scheduledTime)).map((j) => ({ job: j.job, worst: j.worst(endpoints) }));
}

/** A run's declared worst case: the sum of its jobs'. */
export const cronWorstCalls = (scheduledTime: number, endpoints: number): number => cronJobsAt(scheduledTime, endpoints).reduce((n, j) => n + j.worst, 0);
