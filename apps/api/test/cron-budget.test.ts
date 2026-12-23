// The API cron's call budget (D1141, phase 1; docs/operations.md "The API cron's call budget"). The free plan allows an
// invocation 50 outside subrequests and the API has one trigger, every minute, so the jobs are spread over the hour's
// minutes (cron-schedule.ts) and capped, and no minute's worst case may pass CRON_CALL_BUDGET (40). This file:
//
// 1. recounts every minute's worst case from the code's own constants, against a table kept here: a call added to a
//    job, a cap raised or a job moved fails it until the table here and docs/operations.md agree;
// 2. measures real runs of `scheduled` with every NEAR endpoint giving no answer (the design's worst case) and full
//    backlogs, counting every fetch and ledger statement: each minute stays at or under its declared worst case, and
//    equals the count kept here (a new call on these paths changes it);
// 3. checks each minute gate (which jobs a minute starts) and what a spent budget or the platform's limit does: never
//    a failover, never a provider marked down, never a lost try, never `near_unavailable`, and the daily nonce check
//    never skipped in silence.
import { KeyPair } from '@near-js/crypto';
import { createExecutionContext, createScheduledController, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallBudget, CronBudget, OutOfBudget, SubrequestLimitHit, callStop, charge, isPlatformLimitThrow, isSubrequestLimit } from '../src/call-limit.ts';
import { runScheduled } from '../src/cron-run.ts';
import { usageTransport } from '../src/usage/record.ts';
import { EVM_RELAY_CHECK_CHAIN_CALLS, evmRelayCheckCalls } from '../src/evm/sponsor.ts';
import { MIRROR_BATCH as EVM_MIRROR_BATCH, MIRROR_BATCHES, mirrorEvmBilling } from '../src/evm/sponsor-billing.ts';
import { SponsorChain } from '../src/evm/sponsor-chain.ts';
import { checkOwnerPoolAllowance } from '../src/owner-pool.ts';
import {
  CRON_CALL_BUDGET,
  CRON_JOBS,
  CRON_TRIGGER,
  EVM_RELAY_CHECK_CALLS_OFF,
  ROLLUP_CALLS,
  USAGE_PARTITION_CALLS,
  cronJobsAt,
  cronWorstCalls,
  isBillingRun,
  isHourlyRun,
  isLateOutcomesRun,
  isOneWalletRun,
  isQuarterHourRun,
  isRemovalCutoffRun,
  isSafetyRun,
  isUsageRun,
} from '../src/cron-schedule.ts';
import worker from '../src/index.ts';
import { GOOGLE_JWKS_URL, ISSUER_TX_FETCHES, ISSUER_VIEWS_PER_RUN, JWKS_FETCHES_PER_RUN } from '../src/issuer-keys.ts';
import { NEAR_BILLING_FETCHES, NEAR_BILLING_LEDGER_CALLS, RECORD_NEAR_RELAYED_SQL, nearBillingBacklog, nearBillingMaintenance } from '../src/near/relay-billing.ts';
import { ONE_WALLET_IMPORT_CALLS } from '../src/one-wallet-job.ts';
import { MAX_RPC_FALLBACKS, Rpc, RpcError, RpcHealth, isTransient, nearRpc, rpcHealth } from '../src/near/rpc.ts';
import { LATE_BATCH, LATE_MIN_AGE_MS, lateCallBudget, settleLatePasskeyOutcomes } from '../src/passkey/late.ts';
import { REMOVALS_PER_RUN, removalCutoffRunCalls } from '../src/removal-cutoff.ts';
import { waitForOutcome } from '../src/near/tx.ts';
import { EMAIL_SYNC_MAX_CALLS, RECORD_EMAIL_SQL, syncEmailUsage } from '../src/usage/email-sync.ts';
import { IDENTITY_SYNC_BATCH, IDENTITY_SYNC_MAX_CALLS, RECORD_IDENTITY_SQL, syncIdentityUsage } from '../src/usage/identity-sync.ts';
import { FLOOR_RUN_RETRIES, REQUEST_READ_TIMEOUT_MS, readFloor, readFloorAt, refreshSessionsFloor } from '../src/vault/floor.ts';
import { newKey, seedApp } from './helpers.ts';
import { switchOn } from './platform-helpers.ts';
import { RP_ID, RP_ORIGIN } from './passkey-helpers.ts';
import { RECORD_EVM_SPONSORED_SQL } from '../src/evm/sponsor-billing.ts';
import { ENSURE_PARTITIONS_SQL } from '../src/usage/partitions.ts';
import { NearMock } from './near-mock.ts';
import { ledger } from './usage-ledger.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** A UTC hour; minute m of it is HOUR0 + m * MIN. */
const HOUR0 = Date.UTC(2026, 11, 17, 9, 0);
const at = (minute: number): number => HOUR0 + minute * MIN;
/** sandbox-dev's endpoints: NEAR_RPC and its three apiRpcFallbacks (the most the API takes, MAX_RPC_FALLBACKS + 1). */
const URLS = ['https://rpc.test.invalid', 'https://rpc-2.test.invalid', 'https://rpc-3.test.invalid', 'https://rpc-4.test.invalid'];
const env4 = { ...env, NEAR_RPC: URLS[0]!, NEAR_RPC_FALLBACKS: JSON.stringify(URLS.slice(1)) };

/** What one outside fetch asked: its URL and, for a JSON-RPC call, the method and the parts that tell its job. */
interface Seen {
  url: string;
  method?: string;
  requestType?: string;
  methodName?: string;
  sender?: string;
  account?: string;
}

/** Stubs every outside fetch: each is recorded, then answered by `answer` (or refused like the platform: `'limit'`). */
function countingFetch(answer: (s: Seen) => Response | 'limit'): Seen[] {
  const seen: Seen[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const s: Seen = { url };
    if (typeof init?.body === 'string') {
      const b = JSON.parse(init.body) as { method?: string; params?: Record<string, unknown> };
      Object.assign(s, { method: b.method, requestType: b.params?.request_type, methodName: b.params?.method_name, sender: b.params?.sender_account_id, account: b.params?.account_id });
    }
    seen.push(s);
    const a = answer(s);
    if (a === 'limit') throw new Error('Too many subrequests.');
    return a;
  });
  return seen;
}

/** A JWKS Google could serve (so the issuer-key job goes on to the chain). */
const JWKS = { keys: [{ kid: 'k1', kty: 'RSA', alg: 'RS256', use: 'sig', n: 'A'.repeat(342), e: 'AQAB' }] };
/** Every NEAR endpoint gives no answer (429: the floor retries it too); Google answers. */
const noNearAnswer = (s: Seen): Response => (s.url === GOOGLE_JWKS_URL ? Response.json(JWKS) : new Response('rate limited', { status: 429 }));

/** Captured log lines, parsed. */
function logLines(): Record<string, unknown>[] {
  const lines: Record<string, unknown>[] = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => {
      const t = a.map(String).join(' ');
      if (t.startsWith('{')) lines.push(JSON.parse(t) as Record<string, unknown>);
    });
  }
  return lines;
}

async function runAt(minute: number, e: typeof env = env4): Promise<void> {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController({ cron: '* * * * *', scheduledTime: at(minute) }), e, ctx).catch(() => undefined);
  await waitOnExecutionContext(ctx);
}

const TICKET = JSON.stringify({ v: 1, lease: { id: 'l1', ipLimiter: 'a'.repeat(64), slotLimiter: 'b'.repeat(64) }, app: null, requestId: 'req_budget', endpoint: '/v1/login', rpId: RP_ID, origin: RP_ORIGIN, pairWasInForce: true });

/** LATE_BATCH late rows, a minute old: a full queue. */
async function seedLateRows(): Promise<void> {
  const q = Date.now() - LATE_MIN_AGE_MS - 1_000;
  await env.DB.batch(
    Array.from({ length: LATE_BATCH }, (_, i) =>
      env.DB.prepare("INSERT INTO passkey_late_outcomes (near_tx, queued_at, answered, ticket) VALUES (?1, ?2, 'timeout', ?3)").bind(`tx_budget_${i}`, q - i, TICKET),
    ),
  );
}

/** More passkey removals come due than a run reads (REMOVALS_PER_RUN + 1), each still waiting for its first read. */
async function seedRemovalRows(): Promise<void> {
  const due = Date.now() - 1_000;
  await env.DB.batch(
    Array.from({ length: REMOVALS_PER_RUN + 1 }, (_, i) =>
      env.DB.prepare("INSERT INTO passkey_removals (scope_id, root_ik, provider, sub, due_at, next_check_at, recorded_at) VALUES ('s_budget', ?1, 'passkey', ?2, ?3, ?3, ?3)").bind(String(i).padStart(64, 'a'), `budget_${i}`, due - i),
    ),
  );
}

/** Billing records: `due` waiting for their FINAL read and `final` not copied yet. */
async function seedBillingRows(due: number, final: number): Promise<void> {
  const now = Date.now();
  const row = (i: number, isFinal: boolean) =>
    env.DB.prepare(
      `INSERT INTO near_relay_billing (network, tx_hash, org_id, app_id, environment, kind, relay_code, outcome, figures_from, gas_burnt, tokens_burnt, attached_yocto, receiver, methods_json, created_at, final_at, next_try_at)
       VALUES ('testnet', ?1, 'org_b', 'app_b', 'test', 'delegate', ?2, ?3, ?4, ?5, ?5, '0', 'guestbook.test.near', '[]', ?6, ?7, ?8)`,
    ).bind(`${isFinal ? 'F' : 'P'}${String(i).padStart(43, 'x')}`, isFinal ? 'ok' : 'near_error', isFinal ? 'executed' : 'pending', isFinal ? 'relay' : null, isFinal ? '1' : null, now - HOUR, isFinal ? now - HOUR : null, now - 1_000);
  await env.DB.batch([...Array.from({ length: due }, (_, i) => row(i, false)), ...Array.from({ length: final }, (_, i) => row(i, true))]);
}

/** A platform-made app of an org whose platform switch is on: the usage roll-up has a slice to read (D1132). */
async function seedPlatformApp(): Promise<void> {
  const org = `org_budget_${crypto.randomUUID().slice(0, 8)}`;
  const scope = `s${crypto.randomUUID().slice(0, 8)}`;
  const id = `app_budget_${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();
  await env.DB.prepare("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at) VALUES (?1, ?2, 'test', NULL, ?3, ?3)").bind(scope, org, now).run();
  await env.DB.prepare("INSERT INTO apps (id, name, scope_id, org_id, publishable_key, status, plan, created_by_kind) VALUES (?1, ?1, ?2, ?3, ?4, 'active', 'free', 'platform')")
    .bind(id, scope, org, newKey('pk_test_'))
    .run();
  await switchOn(org);
}

/** More identity and email count rows than the copies take in one run (7 days × apps > IDENTITY_SYNC_BATCH × 2). */
async function seedUsageRows(): Promise<void> {
  const apps = Math.ceil((IDENTITY_SYNC_BATCH * IDENTITY_SYNC_MAX_CALLS) / 7) + 3;
  const stmts: D1PreparedStatement[] = [];
  for (let a = 0; a < apps; a++) {
    const app = await seedApp();
    for (let d = 0; d < 7; d++) {
      const day = new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
      stmts.push(env.DB.prepare('INSERT INTO identity_usage (app_id, day, tokens) VALUES (?1, ?2, 1)').bind(app.id, day));
      stmts.push(env.DB.prepare('INSERT INTO email_usage (app_id, day, email_sessions, links) VALUES (?1, ?2, 1, 0)').bind(app.id, day));
    }
  }
  for (let i = 0; i < stmts.length; i += 200) await env.DB.batch(stmts.slice(i, i + 200));
}

const billingStore = () => env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName('near-relay:billing'));

/** EVM billing records not yet copied to the ledger (sponsorship off still copies them): `n` of them. */
async function seedEvmBilling(n: number): Promise<void> {
  const t = Date.now() - HOUR;
  await env.DB.prepare('DELETE FROM evm_sponsor_billing').run();
  await env.DB.prepare(
    `WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ?1)
     INSERT INTO evm_sponsor_billing (chain_id, record_key, send_id, org_id, app_id, environment, tx_hash, outcome, settled_wei, call_count, targets_json, with_setup, created_at, settled_at)
     SELECT 31337, printf('0x%064x', i), 'es_budget_' || i, 'org_b', 'app_b', 'test', printf('0x%064x', i), 'executed', '1', 1, '[]', 0, ?2, ?2 + i FROM k`,
  )
    .bind(n, t)
    .run();
}

/** The ledger refusing the EVM copy's input (SQLSTATE 22023): its batch, then its rows one by one, all refused. */
async function refuseEvmCopy(): Promise<void> {
  const pg = (await import('pg')).default;
  ledger.fail = (sql) => (sql === RECORD_EVM_SPONSORED_SQL ? Object.assign(new pg.DatabaseError('evm row: an amount', 0, 'error'), { code: '22023' }) : undefined);
}

/** The run's ledger statements by what they are (the roll-up's from its own transport). */
function statementsOf(): Record<string, number> {
  const name: Record<string, string> = { [ENSURE_PARTITIONS_SQL]: 'partitions', [RECORD_IDENTITY_SQL]: 'identity', [RECORD_EMAIL_SQL]: 'email', [RECORD_NEAR_RELAYED_SQL]: 'near_billing', [RECORD_EVM_SPONSORED_SQL]: 'evm_copy' };
  const out: Record<string, number> = {};
  for (const c of ledger.calls) out[name[c.sql] ?? c.sql] = (out[name[c.sql] ?? c.sql] ?? 0) + 1;
  if (ledger.rollupCalls.length) out.rollup = ledger.rollupCalls.length;
  return out;
}

/** The run's `api_cron_budget` line: what its budget counted, in all and per job. */
function charged(lines: Record<string, unknown>[]): { used: number; jobs: Record<string, number> } {
  const b = lines.filter((l) => l.event === 'api_cron_budget');
  expect(b).toHaveLength(1);
  const cb = b[0]!.cronBudget as { used: number; jobs: Record<string, { used: number }> };
  return { used: cb.used, jobs: Object.fromEntries(Object.entries(cb.jobs).map(([j, s]) => [j, s.used])) };
}

beforeEach(async () => {
  rpcHealth.clear();
  await env.DB.batch([env.DB.prepare('DELETE FROM passkey_late_outcomes'), env.DB.prepare('DELETE FROM near_relay_billing'), env.DB.prepare('DELETE FROM evm_sponsor_billing'), env.DB.prepare('DELETE FROM passkey_removals')]);
  await runInDurableObject(billingStore(), async (_i, state) => state.storage.deleteAll());
});
afterEach(() => {
  vi.restoreAllMocks();
  rpcHealth.clear();
});

describe('the declared worst case per minute (from the code’s constants)', () => {
  /**
   * The table docs/operations.md "The API cron's call budget" shows, for four endpoints. A change here is a change to
   * the budget: update that table in the same branch.
   */
  const PER_JOB_4 = {
    sessions_floor: 10,
    issuer_keys: 23,
    late_outcomes: 21,
    removal_cutoff: 8,
    near_billing: 11,
    evm_relay_check: 5,
    usage: 5 + ROLLUP_CALLS,
    owner_allowance: 4,
    relay_funds: 4,
    one_wallet: 5,
    hourly_d1: 0,
  };
  // D1162: the removal cut-off's 8 at :02 and :10 (every late-outcome minute but :05).
  const PER_MINUTE_4 = { ':00': 33, ':01': 31 + ROLLUP_CALLS, ':16': 26, ':31': 31, ':02': 39, ':05': 39, ':10': 39 };

  it('each job’s worst case with four endpoints is the table’s (update docs/operations.md with it)', () => {
    const got = Object.fromEntries(CRON_JOBS.map((j) => [j.job, j.worst(4)]));
    expect(got, 'a job’s cap changed: update PER_JOB_4 here and the table in docs/operations.md "The API cron’s call budget"').toEqual(PER_JOB_4);
  });

  it('the constants behind it', () => {
    expect(MAX_RPC_FALLBACKS).toBe(3);
    expect(FLOOR_RUN_RETRIES).toBe(2);
    expect([JWKS_FETCHES_PER_RUN, ISSUER_VIEWS_PER_RUN, ISSUER_TX_FETCHES]).toEqual([3, 3, 8]);
    expect(lateCallBudget(4)).toBe(21);
    expect([REMOVALS_PER_RUN, removalCutoffRunCalls(4)]).toEqual([2, 8]);
    expect([NEAR_BILLING_FETCHES, NEAR_BILLING_LEDGER_CALLS]).toEqual([10, 1]);
    expect([USAGE_PARTITION_CALLS, IDENTITY_SYNC_MAX_CALLS, EMAIL_SYNC_MAX_CALLS]).toEqual([1, 2, 2]);
    expect(EVM_RELAY_CHECK_CALLS_OFF).toBe(5);
    expect(ONE_WALLET_IMPORT_CALLS).toBe(5);
    expect(CRON_CALL_BUDGET).toBe(40);
  });

  it('each minute class’s worst case with four endpoints is the table’s', () => {
    const got = Object.fromEntries(Object.keys(PER_MINUTE_4).map((k) => [k, cronWorstCalls(at(Number(k.slice(1))), 4)]));
    expect(got, 'a minute’s worst case changed: update PER_MINUTE_4 here and docs/operations.md').toEqual(PER_MINUTE_4);
  });

  it('no minute of the hour passes the budget of 40, with one to four endpoints', () => {
    for (let endpoints = 1; endpoints <= MAX_RPC_FALLBACKS + 1; endpoints++) {
      for (let m = 0; m < 60; m++) {
        const worst = cronWorstCalls(at(m), endpoints);
        expect(worst, `minute ${m} with ${endpoints} endpoints: ${JSON.stringify(cronJobsAt(at(m), endpoints))}`).toBeLessThanOrEqual(CRON_CALL_BUDGET);
      }
    }
    // The busiest minute is the safety checks' own, with room left.
    expect(Math.max(...Array.from({ length: 60 }, (_, m) => cronWorstCalls(at(m), 4)))).toBe(39);
  });
});

describe('the minute gates', () => {
  const minutes = (gate: (t: number) => boolean): number[] => Array.from({ length: 60 }, (_, m) => m).filter((m) => gate(at(m)));

  it('each job has its minutes, and only those', () => {
    expect(minutes(isQuarterHourRun)).toEqual([0, 15, 30, 45]);
    expect(minutes(isBillingRun)).toEqual([1, 16, 31, 46]);
    expect(minutes(isUsageRun)).toEqual([1]);
    expect(minutes(isSafetyRun)).toEqual([5]);
    expect(minutes(isHourlyRun)).toEqual([10]);
    expect(minutes(isOneWalletRun)).toEqual([31]);
    // Late outcomes skip the 8 busiest minutes (D1141 answer 3): 52 runs an hour.
    expect(minutes(isLateOutcomesRun)).toEqual(Array.from({ length: 60 }, (_, m) => m).filter((m) => m % 15 > 1));
    // D1162: the removal cut-off on the same minutes but the safety minute (51 runs an hour).
    expect(minutes(isRemovalCutoffRun)).toEqual(Array.from({ length: 60 }, (_, m) => m).filter((m) => m % 15 > 1 && m !== 5));
    // The gate reads the run's scheduled minute, whatever the hour or the seconds.
    expect(isSafetyRun(Date.UTC(2027, 0, 1, 23, 5, 59, 999))).toBe(true);
    expect(isSafetyRun(Date.UTC(2027, 0, 1, 23, 6))).toBe(false);
  });

  it('the safety checks run once an hour and the nonce check’s job four times (once a day it reads the nonces)', () => {
    expect(minutes(isSafetyRun)).toHaveLength(1);
    expect(minutes(isBillingRun)).toHaveLength(4);
  });

  it('`scheduled` starts on each minute exactly the jobs the gates name (seen from their calls)', async () => {
    await seedLateRows();
    await seedBillingRows(2, 0);
    await seedRemovalRows();
    const jobsOf = (seen: Seen[]): string[] => {
      const jobs = new Set<string>();
      for (const s of seen) {
        if (s.url === GOOGLE_JWKS_URL || s.methodName === 'get_issuer') jobs.add('issuer_keys');
        else if (s.requestType === 'view_access_key_list') jobs.add('owner_allowance');
        else if (s.requestType === 'view_account') jobs.add('relay_funds');
        else if (s.method === 'tx' && s.sender === env.RELAYER_ACCOUNT) jobs.add('late_outcomes');
        else if (s.method === 'tx' || s.requestType === 'view_access_key') jobs.add('near_billing');
        else if (s.methodName === 'get_config') jobs.add('sessions_floor');
        else if (s.methodName === 'get_account') jobs.add('removal_cutoff');
      }
      if (ledger.calls.some((c) => /ensure_partitions/u.test(c.sql))) jobs.add('usage');
      return [...jobs].sort();
    };
    const expected = (m: number): string[] =>
      cronJobsAt(at(m), 4)
        .map((j) => j.job)
        .filter((j) => !['hourly_d1', 'evm_relay_check'].includes(j))
        .sort();
    for (const m of [0, 1, 2, 5, 10, 15, 16, 46, 59]) {
      rpcHealth.clear();
      await env.DB.exec('UPDATE passkey_removals SET next_check_at = 0');
      ledger.calls = [];
      const seen = countingFetch(noNearAnswer);
      await runAt(m);
      expect(jobsOf(seen), `minute ${m}`).toEqual(expected(m));
      vi.restoreAllMocks();
    }
  });
});

/**
 * What one measured run sent and what its budget counted. `statements`: its ledger statements by kind; `jobs`: each
 * job's `used` from the run's `api_cron_budget` line. Each run must have charged exactly what it sent (checked in
 * `sentAndCharged`), so a call no share counts (an hourly D1 job's: they have none; a statement sent without its take)
 * fails even where the totals would still add up.
 */
interface Measured {
  fetches: number;
  ledger: number;
  statements: Record<string, number>;
  jobs: Record<string, number>;
}

function sentAndCharged(minute: number, fetches: number, lines: Record<string, unknown>[]): Measured {
  const sent = { fetches, ledger: ledger.calls.length + ledger.rollupCalls.length };
  const c = charged(lines);
  expect(c.used, `minute ${minute}: the run sent calls its budget did not count (a call outside every share)`).toBe(sent.fetches + sent.ledger);
  return { ...sent, statements: statementsOf(), jobs: c.jobs };
}

/** The backlogs as each run of a measured test starts: the billing records, late rows, EVM copies and removal rows unread again. */
async function resetBacklogs(): Promise<void> {
  await env.DB.exec("UPDATE near_relay_billing SET tries = 0, next_try_at = 0, mirrored_at = NULL WHERE tx_hash LIKE 'P%' OR tx_hash LIKE 'F%'");
  await env.DB.exec('UPDATE passkey_late_outcomes SET attempts = 0, dropped_seen = 0');
  await env.DB.exec('UPDATE evm_sponsor_billing SET mirrored_at = NULL, quarantined_at = NULL');
  await env.DB.exec("UPDATE passkey_removals SET state = 'waiting', closed_at = NULL, next_check_at = 0");
  await runInDurableObject(billingStore(), async (_i, state) => state.storage.deleteAll());
}

/** The usage hour's statements at :01, and the EVM copy's with a full backlog (sponsorship off: copies only). */
const USAGE_STATEMENTS = { partitions: USAGE_PARTITION_CALLS, identity: IDENTITY_SYNC_MAX_CALLS, email: EMAIL_SYNC_MAX_CALLS, rollup: ROLLUP_CALLS };
const EVM_STATEMENTS = { evm_copy: EVM_RELAY_CHECK_CALLS_OFF };
/** More EVM billing records than the copy takes in a run (MIRROR_BATCHES full batches), so it always has more to send. */
const EVM_BACKLOG = EVM_MIRROR_BATCH * MIRROR_BATCHES + 5;

describe('measured: every endpoint gives no answer, every backlog full', () => {
  async function measure(minute: number): Promise<Measured> {
    rpcHealth.clear();
    ledger.calls = [];
    ledger.rollupCalls = [];
    const lines = logLines();
    const seen = countingFetch(noNearAnswer);
    await runAt(minute);
    vi.restoreAllMocks();
    return sentAndCharged(minute, seen.length, lines);
  }

  it('each minute class stays within its declared worst case, and makes exactly the calls counted here', async () => {
    await seedLateRows();
    await seedBillingRows(12, 2);
    await seedUsageRows();
    await seedPlatformApp();
    await seedEvmBilling(EVM_BACKLOG);
    await seedRemovalRows();
    // The ledger refuses the EVM copy's input: its batch, then rows one by one, up to its cap.
    await refuseEvmCopy();
    // floor: four providers' views refused, two of them retried (FLOOR_RUN_RETRIES) = 6. Issuer keys: 3 JWKS fetches and
    // 3 views on 4 endpoints = 15 (no view answered: no transaction). Late outcomes: one `tx` read per row on 4
    // endpoints while two reads fit in 21 = 16. Billing: 2 nonce reads + 8 FINAL reads = 10, and its copy 1. Usage:
    // partitions 1, the identity and email copies 2 each (capped). Allowance and funds: 4 each. The roll-up's statement
    // (ROLLUP_CALLS) after the copies at :01. The EVM relay check with sponsorship off: its refused batch and four rows
    // one by one = its declared 5. The removal cut-off (D1162) at :02 and :10: one get_account on 4 endpoints for each of
    // the 2 rows it takes (REMOVALS_PER_RUN) = 8. The hourly D1 jobs at :10: nothing (no share, and nothing sent uncharged).
    const near = { sessions_floor: 6, near_billing_nonces: 2, near_billing: 9 };
    const MEASURED: Record<number, Measured> = {
      0: { fetches: 21, ledger: 0, statements: {}, jobs: { sessions_floor: 6, issuer_keys: 15 } },
      1: { fetches: 16, ledger: 1 + 5 + ROLLUP_CALLS + 5, statements: { near_billing: 1, ...USAGE_STATEMENTS, ...EVM_STATEMENTS }, jobs: { ...near, usage: 5, usage_rollup: ROLLUP_CALLS, evm_relay_check: 5 } },
      2: { fetches: 30, ledger: 0, statements: {}, jobs: { sessions_floor: 6, late_outcomes: 16, removal_cutoff: 8 } },
      5: { fetches: 30, ledger: 0, statements: {}, jobs: { sessions_floor: 6, owner_allowance: 4, relay_funds: 4, late_outcomes: 16 } },
      10: { fetches: 30, ledger: 0, statements: {}, jobs: { sessions_floor: 6, late_outcomes: 16, removal_cutoff: 8 } },
      16: { fetches: 16, ledger: 1 + 5, statements: { near_billing: 1, ...EVM_STATEMENTS }, jobs: { ...near, evm_relay_check: 5 } },
    };
    const got: Record<number, Measured> = {};
    for (const m of [0, 1, 2, 5, 10, 16]) {
      // Each run starts from the same backlog.
      await resetBacklogs();
      got[m] = await measure(m);
      expect(got[m]!.fetches + got[m]!.ledger, `minute ${m}`).toBeLessThanOrEqual(cronWorstCalls(at(m), 4));
    }
    // The declared worst cases that were only a convention are now measured: the EVM check's 5 with sponsorship off,
    // the partitions' one statement, and the hourly D1 jobs' 0 (the :10 run sends only the floor's, late outcomes' and removal cut-off's).
    for (const m of [1, 16]) expect(got[m]!.statements.evm_copy, `minute ${m}`).toBe(EVM_RELAY_CHECK_CALLS_OFF);
    expect(got[1]!.statements.partitions).toBe(USAGE_PARTITION_CALLS);
    expect(Object.keys(got[10]!.jobs).sort()).toEqual(['late_outcomes', 'removal_cutoff', 'sessions_floor']);
    expect(got, 'a run made a call this test did not count: update MEASURED here, the declared table above and docs/operations.md').toEqual(MEASURED);
  });
});

describe('measured: every endpoint answers, every backlog full', () => {
  /** Every NEAR read answered as a node would (views, keys, the account, blocks); unknown transactions; Google's JWKS. */
  function answeringChain(): { near: NearMock; seen: Seen[] } {
    const near = new NearMock();
    near.jwks = JWKS;
    near.views.get_issuer = () => ({ provider: 'google', iss_values: ['https://accounts.google.com'], kids: ['k1'] });
    near.views.get_key_changes = () => [];
    // The removal cut-off's rows: no removal on chain (each row reads once and closes).
    near.views.get_account = () => null;
    // One get_config serves the issuer job (paused) and the sessions floor (sessions_valid_from_ms).
    near.views.get_config = () => ({ paused: false, issuer_key_delay_ms: 86_400_000, sessions_valid_from_ms: 0 });
    near.install();
    const inner = vi.mocked(globalThis.fetch).getMockImplementation()!;
    const seen: Seen[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const s: Seen = { url };
      if (typeof init?.body === 'string') {
        const b = JSON.parse(init.body) as { method?: string; params?: Record<string, unknown> };
        Object.assign(s, { method: b.method, requestType: b.params?.request_type, methodName: b.params?.method_name });
      }
      seen.push(s);
      return inner(input, init);
    });
    return { near, seen };
  }

  type Reads = Record<string, number>;
  async function measure(minute: number): Promise<Measured & { reads: Reads }> {
    rpcHealth.clear();
    ledger.calls = [];
    ledger.rollupCalls = [];
    const lines = logLines();
    const { seen } = answeringChain();
    await runAt(minute, env);
    vi.restoreAllMocks();
    // A read past a job's own cap is refused before it is sent (CallBudget): it shows as a stop, never as a fetch.
    expect(lines.filter((l) => l.code === 'out_of_budget' || l.code === 'subrequest_limit'), `minute ${minute}`).toEqual([]);
    const reads: Reads = {};
    for (const x of seen) {
      const k = x.url === GOOGLE_JWKS_URL ? 'jwks' : [x.method, x.requestType, x.methodName].filter(Boolean).join(':');
      reads[k] = (reads[k] ?? 0) + 1;
    }
    return { ...sentAndCharged(minute, seen.length, lines), reads };
  }

  it('each minute makes exactly the reads counted here: an extra read in any job fails it', async () => {
    await seedLateRows();
    await seedBillingRows(12, 2);
    await seedUsageRows();
    await seedPlatformApp();
    await seedEvmBilling(EVM_BACKLOG);
    await seedRemovalRows();
    // Every job reads once and stops: the floor its view and block (2); issuer keys 3 JWKS fetches and 3 views (the
    // chain already has Google's kid: no transaction); late outcomes one `tx` per row (10); billing a nonce per relay
    // key (2) and FINAL reads to its budget (8), and its copy (1); usage: partitions 1, the copies 2 each; allowance
    // and funds one read each. The roll-up's statement (ROLLUP_CALLS) after the copies at :01. The EVM relay check
    // with sponsorship off: MIRROR_BATCHES full batches of its copy (5).
    const floor = { block: 1, 'query:call_function:get_config': 1 };
    const late = { tx: LATE_BATCH };
    // D1162: the removal cut-off's one get_account per row it takes (REMOVALS_PER_RUN), at :02 and :10.
    const removals = { 'query:call_function:get_account': REMOVALS_PER_RUN };
    const billing = { 'query:view_access_key': 2, tx: NEAR_BILLING_FETCHES - 2 };
    const near = { sessions_floor: 2, near_billing_nonces: 2, near_billing: 9 };
    const ANSWERED: Record<number, Measured & { reads: Reads }> = {
      0: { fetches: 8, ledger: 0, statements: {}, jobs: { sessions_floor: 2, issuer_keys: 6 }, reads: { jwks: 3, block: 1, 'query:call_function:get_config': 2, 'query:call_function:get_issuer': 1, 'query:call_function:get_key_changes': 1 } },
      1: { fetches: 12, ledger: 1 + 5 + ROLLUP_CALLS + 5, statements: { near_billing: 1, ...USAGE_STATEMENTS, ...EVM_STATEMENTS }, jobs: { ...near, usage: 5, usage_rollup: ROLLUP_CALLS, evm_relay_check: 5 }, reads: { ...floor, ...billing } },
      2: { fetches: 14, ledger: 0, statements: {}, jobs: { sessions_floor: 2, late_outcomes: 10, removal_cutoff: REMOVALS_PER_RUN }, reads: { ...floor, ...late, ...removals } },
      5: { fetches: 14, ledger: 0, statements: {}, jobs: { sessions_floor: 2, owner_allowance: 1, relay_funds: 1, late_outcomes: 10 }, reads: { ...floor, ...late, 'query:view_access_key_list': 1, 'query:view_account': 1 } },
      10: { fetches: 14, ledger: 0, statements: {}, jobs: { sessions_floor: 2, late_outcomes: 10, removal_cutoff: REMOVALS_PER_RUN }, reads: { ...floor, ...late, ...removals } },
      16: { fetches: 12, ledger: 1 + 5, statements: { near_billing: 1, ...EVM_STATEMENTS }, jobs: { ...near, evm_relay_check: 5 }, reads: { ...floor, ...billing } },
    };
    const got: Record<number, Measured & { reads: Reads }> = {};
    for (const m of [0, 1, 2, 5, 10, 16]) {
      await resetBacklogs();
      got[m] = await measure(m);
      expect(got[m]!.fetches + got[m]!.ledger, `minute ${m}`).toBeLessThanOrEqual(cronWorstCalls(at(m), 1));
    }
    // :05, the safety checks: one view_access_key_list (the owner allowance) and one view_account (the relay's funds),
    // beside the floor's view and block and the late outcomes' reads. A second read after a good answer shows here.
    expect(got[5]!.reads['query:view_access_key_list']).toBe(1);
    expect(got[5]!.reads['query:view_account']).toBe(1);
    // The EVM copy sent MIRROR_BATCHES full batches a run, and the rest waits (EVM_BACKLOG has 5 more).
    expect(ledger.evmCopies.slice(-MIRROR_BATCHES).map((b) => b.length)).toEqual(Array<number>(MIRROR_BATCHES).fill(EVM_MIRROR_BATCH));
    expect(got, 'a run made a call this test did not count: update ANSWERED here, the declared table and docs/operations.md').toEqual(ANSWERED);
  });
});

describe('a spent budget and the platform’s limit', () => {
  it('the platform’s refusal is a stop, never a failover, and marks no endpoint down', async () => {
    const health = new RpcHealth();
    const lines = logLines();
    const seen = countingFetch(() => 'limit');
    const rpc = new Rpc(URLS, { health });
    await expect(rpc.view('signer.test.near', 'get_config', {})).rejects.toBeInstanceOf(SubrequestLimitHit);
    expect(seen.map((s) => s.url)).toEqual([URLS[0]]);
    expect(health.order(URLS)).toEqual([0, 1, 2, 3]);
    expect(lines.filter((l) => l.event === 'near_rpc_failover')).toEqual([]);
    expect(lines).toContainEqual(expect.objectContaining({ level: 'error', event: 'subrequest_limit', code: 'subrequest_limit', method: 'query' }));
    // A dead endpoint, by contrast, is passed over and asked last.
    vi.restoreAllMocks();
    countingFetch((s) => (s.url === URLS[0] ? new Response('down', { status: 503 }) : Response.json({ jsonrpc: '2.0', id: 'x', result: { result: [...new TextEncoder().encode('{}')] } })));
    await new Rpc(URLS, { health }).view('signer.test.near', 'get_config', {});
    expect(health.order(URLS)).toEqual([1, 2, 3, 0]);
  });

  it('a job’s budget stops the call before it is sent: no failover announced, nothing marked down, not transient', async () => {
    const health = new RpcHealth();
    const lines = logLines();
    const seen = countingFetch(() => new Response('down', { status: 503 }));
    const budget = new CallBudget(2);
    const rpc = new Rpc(URLS, { health, budget });
    const err = await rpc.view('signer.test.near', 'get_config', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OutOfBudget);
    expect(seen).toHaveLength(2);
    expect(budget.left).toBe(0);
    // Two endpoints asked, one failover announced (to the second), none to a third that was never asked.
    expect(lines.filter((l) => l.event === 'near_rpc_failover').map((l) => l.nextRpcEndpoint)).toEqual([1]);
    expect(isTransient(err)).toBe(false);
    expect(isTransient(new SubrequestLimitHit())).toBe(false);
    // Only our own wrapper is the platform's limit: never an Error's text (a provider's message could say anything).
    expect([callStop(err), callStop(new SubrequestLimitHit()), callStop(new Error('Too many subrequests.')), callStop(new Error('x'))]).toEqual(['out_of_budget', 'subrequest_limit', null, null]);
    expect(isSubrequestLimit(new SubrequestLimitHit())).toBe(true);
    expect(isSubrequestLimit(new Error('Too many subrequests.'))).toBe(false);
    // The raw throw from fetch() is recognised; the same words in a provider's JSON-RPC error never are.
    expect(isPlatformLimitThrow(new Error('Too many subrequests.'))).toBe(true);
    expect(isPlatformLimitThrow(new RpcError('Too many subrequests.', { name: 'HANDLER_ERROR' }))).toBe(false);
  });

  it('a provider whose JSON-RPC error says "Too many subrequests" is an ordinary failure: failover, near_unavailable, tries counted', async () => {
    const health = new RpcHealth();
    const lines = logLines();
    const providerSays = (s: Seen): Response =>
      s.url === GOOGLE_JWKS_URL
        ? Response.json(JWKS)
        : Response.json({ jsonrpc: '2.0', id: 'x', error: { name: 'HANDLER_ERROR', cause: { name: 'INTERNAL_ERROR', info: {} }, code: -32000, message: 'Too many subrequests.', data: 'Too many subrequests.' } });
    countingFetch(providerSays);
    const err = await new Rpc(URLS, { health }).view('signer.test.near', 'get_config', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect(callStop(err)).toBeNull();
    expect(lines.filter((l) => l.event === 'subrequest_limit')).toEqual([]);
    // The safety checks at :05 call it `near_unavailable`, never the platform's limit.
    vi.restoreAllMocks();
    const lines2 = logLines();
    countingFetch(providerSays);
    await runAt(5);
    expect(lines2.filter((l) => l.event === 'subrequest_limit')).toEqual([]);
    expect(lines2.filter((l) => l.event === 'owner_allowance_check').map((l) => l.code)).toEqual(['near_unavailable']);
    expect(lines2.filter((l) => l.event === 'near_relay_funds_check').map((l) => l.code)).toEqual(['near_unavailable']);
  });

  it('the safety checks and the floor say `subrequest_limit`, never `near_unavailable`, and each asks one endpoint', async () => {
    const lines = logLines();
    const seen = countingFetch(() => 'limit');
    await runAt(5);
    const codes = (event: string) => lines.filter((l) => l.event === event).map((l) => l.code);
    expect(codes('owner_allowance_check')).toEqual(['subrequest_limit']);
    expect(codes('near_relay_funds_check')).toEqual(['subrequest_limit']);
    expect(codes('sessions_floor_read_failed')).toEqual(['subrequest_limit']);
    expect(lines.filter((l) => l.code === 'near_unavailable')).toEqual([]);
    expect(lines.filter((l) => l.event === 'near_rpc_failover')).toEqual([]);
    // No failover: the allowance and funds reads each asked NEAR_RPC alone (the floor reads each provider on its own).
    expect(seen.filter((s) => s.requestType === 'view_access_key_list' || s.requestType === 'view_account').map((s) => s.url)).toEqual([URLS[0], URLS[0]]);
  });

  it('billing: a record the platform refused keeps its tries and its time; the nonce check is not done for the day and says so', async () => {
    await seedBillingRows(3, 0);
    const before = (await env.DB.prepare("SELECT tx_hash, tries, next_try_at FROM near_relay_billing ORDER BY tx_hash").all()).results;
    let lines = logLines();
    countingFetch(() => 'limit');
    await nearBillingMaintenance(env);
    expect((await env.DB.prepare("SELECT tx_hash, tries, next_try_at FROM near_relay_billing ORDER BY tx_hash").all()).results).toEqual(before);
    expect(lines).toContainEqual(expect.objectContaining({ event: 'near_billing_nonce_unread', code: 'subrequest_limit', deferred: 2 }));
    expect(lines).toContainEqual(expect.objectContaining({ level: 'error', event: 'near_billing_maintenance', code: 'subrequest_limit' }));
    // The next run reads both keys' nonces (the day was not taken), and the one after reads none (done for the day).
    vi.restoreAllMocks();
    lines = logLines();
    let seen = countingFetch((s) => (s.requestType === 'view_access_key' ? Response.json({ jsonrpc: '2.0', id: 'x', result: { nonce: 7, block_hash: 'h' } }) : new Response('down', { status: 503 })));
    await nearBillingMaintenance(env);
    expect(seen.filter((s) => s.requestType === 'view_access_key')).toHaveLength(2);
    expect(lines.filter((l) => l.event === 'near_billing_nonce_unread')).toEqual([]);
    vi.restoreAllMocks();
    seen = countingFetch(() => new Response('down', { status: 503 }));
    await nearBillingMaintenance(env);
    expect(seen.filter((s) => s.requestType === 'view_access_key')).toHaveLength(0);
  });

  it('billing: with more relay keys than the budget, the keys it had no room for are logged and read by the next run', async () => {
    await seedBillingRows(0, 1);
    const keys = Array.from({ length: NEAR_BILLING_FETCHES + 1 }, () => KeyPair.fromRandom('ed25519').toString());
    const many = { ...env, NEAR_RELAY_KEYS: JSON.stringify(keys) };
    const nonce = (s: Seen): Response => (s.requestType === 'view_access_key' ? Response.json({ jsonrpc: '2.0', id: 'x', result: { nonce: 7, block_hash: 'h' } }) : new Response('down', { status: 503 }));
    const lines = logLines();
    let seen = countingFetch(nonce);
    await nearBillingMaintenance(many);
    expect(seen.filter((s) => s.requestType === 'view_access_key')).toHaveLength(NEAR_BILLING_FETCHES);
    expect(lines).toContainEqual(expect.objectContaining({ level: 'warn', event: 'near_billing_nonce_unread', code: 'out_of_budget', deferred: 1 }));
    vi.restoreAllMocks();
    seen = countingFetch(nonce);
    await nearBillingMaintenance(many);
    expect(seen.filter((s) => s.requestType === 'view_access_key')).toHaveLength(1);
  });

  it('late outcomes: rows the platform refused keep their attempts and wait for the next run', async () => {
    await seedLateRows();
    const before = (await env.DB.prepare('SELECT near_tx, attempts, dropped_seen, state FROM passkey_late_outcomes ORDER BY near_tx').all()).results;
    const seen = countingFetch(() => 'limit');
    const r = await settleLatePasskeyOutcomes(env4);
    expect(r).toMatchObject({ read: LATE_BATCH, deferred: LATE_BATCH, waiting: 0, gaveUp: 0 });
    // One refused call, then nothing more this run.
    expect(seen).toHaveLength(1);
    expect((await env.DB.prepare('SELECT near_tx, attempts, dropped_seen, state FROM passkey_late_outcomes ORDER BY near_tx').all()).results).toEqual(before);
  });
});

describe('the billing nonce check never skips a key in silence (PR 503 review)', () => {
  const DAY = 86_400_000;
  const okNonce = (s: Seen): Response => (s.requestType === 'view_access_key' ? Response.json({ jsonrpc: '2.0', id: 'x', result: { nonce: 7, block_hash: 'h' } }) : new Response('down', { status: 503 }));
  const down = (): Response => new Response('down', { status: 503 });
  /** The env with the rate-limiter store refusing `method` (the billing marker, floor or reservation). */
  const storeFailing = (method: string): typeof env => {
    const ns = env.RATE_LIMITER;
    const wrapped = {
      idFromName: (n: string) => ns.idFromName(n),
      get: (id: DurableObjectId, o?: DurableObjectNamespaceGetDurableObjectOptions) => {
        const stub = ns.get(id, o);
        return new Proxy(stub, {
          get: (t, p) => {
            if (p === method) return () => Promise.reject(new Error('store down'));
            if (typeof p !== 'string' || p === 'then') return undefined;
            // A stub's methods are RPC proxies: call them on the stub itself.
            return (...a: unknown[]) => (t as unknown as Record<string, (...b: unknown[]) => unknown>)[p]!(...a);
          },
        });
      },
    };
    return { ...env, RATE_LIMITER: wrapped as unknown as typeof env.RATE_LIMITER };
  };
  const lateEvents = async (): Promise<Record<string, unknown>[]> =>
    (await env.DB.prepare("SELECT detail_json FROM security_events WHERE kind = 'near_billing_late' ORDER BY detected_at").all<{ detail_json: string }>()).results.map((r) => JSON.parse(r.detail_json) as Record<string, unknown>);
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM security_events WHERE kind = 'near_billing_late'").run();
    await seedBillingRows(0, 1);
  });

  it('the store unreadable before the reads: every key logged `store_unavailable`, none read', async () => {
    const lines = logLines();
    const seen = countingFetch(okNonce);
    await nearBillingMaintenance(storeFailing('marked'));
    expect(seen.filter((s) => s.requestType === 'view_access_key')).toHaveLength(0);
    expect(lines).toContainEqual(expect.objectContaining({ level: 'warn', event: 'near_billing_nonce_unread', code: 'store_unavailable', deferred: 2 }));
  });

  it('a good read the store could not compare or mark is logged per key and read again by the next run', async () => {
    let lines = logLines();
    let seen = countingFetch(okNonce);
    await nearBillingMaintenance(storeFailing('raiseFloor'));
    expect(seen.filter((s) => s.requestType === 'view_access_key')).toHaveLength(2);
    expect(lines.filter((l) => l.event === 'near_billing_nonce_unread')).toEqual([
      expect.objectContaining({ level: 'warn', code: 'store_unavailable', deferred: 1 }),
      expect.objectContaining({ level: 'warn', code: 'store_unavailable', deferred: 1 }),
    ]);
    vi.restoreAllMocks();
    lines = logLines();
    seen = countingFetch(okNonce);
    await nearBillingMaintenance(env);
    expect(seen.filter((s) => s.requestType === 'view_access_key')).toHaveLength(2);
    expect(lines.filter((l) => l.event === 'near_billing_nonce_unread')).toEqual([]);
  });

  it('a key the relay account no longer holds has its own code (both answer forms), never `near_unavailable`', async () => {
    for (const answer of [
      () => Response.json({ jsonrpc: '2.0', id: 'x', error: { name: 'HANDLER_ERROR', cause: { name: 'UNKNOWN_ACCESS_KEY', info: {} }, code: -32000, message: 'Server error', data: 'access key ed25519:x does not exist while viewing' } }),
      () => Response.json({ jsonrpc: '2.0', id: 'x', result: { error: 'access key ed25519:x does not exist while viewing', logs: [], block_height: 1, block_hash: 'h' } }),
    ]) {
      await runInDurableObject(billingStore(), async (_i, state) => state.storage.deleteAll());
      const lines = logLines();
      countingFetch((s) => (s.requestType === 'view_access_key' ? answer() : down()));
      await nearBillingMaintenance(env);
      expect(lines).toContainEqual(expect.objectContaining({ level: 'error', event: 'near_billing_key_missing', code: 'relay_key_missing', deferred: 2 }));
      expect(lines.filter((l) => l.event === 'near_billing_nonce_unread')).toEqual([]);
      vi.restoreAllMocks();
    }
  });

  it('a key unread today and yesterday reaches `near_billing_late` (uncheckedKeys); one read yesterday does not yet', async () => {
    const today = Date.now();
    // Yesterday both keys were read; today every read fails: not late yet.
    countingFetch(okNonce);
    await nearBillingMaintenance(env, today - DAY);
    vi.restoreAllMocks();
    await env.DB.prepare("DELETE FROM security_events WHERE kind = 'near_billing_late'").run();
    countingFetch(down);
    await nearBillingMaintenance(env, today);
    expect((await lateEvents()).map((e) => e.uncheckedKeys)).not.toContain(2);
    vi.restoreAllMocks();
    // Tomorrow fails as well: both keys went a whole day unread.
    countingFetch(down);
    await nearBillingMaintenance(env, today + DAY);
    expect(await lateEvents()).toContainEqual(expect.objectContaining({ uncheckedKeys: 2 }));
  });

  it('the one marker for all keys before D1141 counts for yesterday: the deploy day raises nothing', async () => {
    const day = Math.floor(Date.now() / DAY);
    await billingStore().reserve(`near-billing-nonces:${day - 1}`, (day + 1) * DAY, Date.now());
    countingFetch(down);
    await nearBillingMaintenance(env);
    expect((await lateEvents()).filter((e) => (e.uncheckedKeys as number) > 0)).toEqual([]);
  });
});

describe('the trigger', () => {
  it('a run fired by any schedule but the one-minute trigger is said (`cron_trigger_unexpected`); the trigger itself is not', async () => {
    for (const [cron, said] of [
      [CRON_TRIGGER, 0],
      ['*/15 * * * *', 1],
    ] as const) {
      const lines = logLines();
      countingFetch(noNearAnswer);
      const ctx = createExecutionContext();
      await worker.scheduled(createScheduledController({ cron, scheduledTime: at(3) }), env4, ctx).catch(() => undefined);
      await waitOnExecutionContext(ctx);
      vi.restoreAllMocks();
      expect(lines.filter((l) => l.event === 'cron_trigger_unexpected' && l.level === 'error'), cron).toHaveLength(said);
    }
  });
});

describe('the EVM relay check’s minutes', () => {
  it('runs at the billing minutes only (:01, :16, :31, :46): its ledger copy is sent then and never at :00, :02, :05 or :10', async () => {
    await env.DB.prepare('DELETE FROM evm_sponsor_billing').run();
    const t = Date.now();
    await env.DB.prepare(
      `INSERT INTO evm_sponsor_billing (chain_id, record_key, send_id, org_id, app_id, environment, tx_hash, outcome, settled_wei, call_count, targets_json, with_setup, created_at, settled_at)
       VALUES (31337, ?1, 'es_budget', 'org_b', 'app_b', 'test', ?1, 'executed', '1', 1, '[]', 0, ?2, ?2)`,
    )
      .bind(`0x${'ab'.repeat(32)}`, t)
      .run();
    const copies: Record<number, number> = {};
    for (const m of [0, 2, 5, 10, 1]) {
      ledger.calls = [];
      countingFetch(noNearAnswer);
      await runAt(m);
      vi.restoreAllMocks();
      copies[m] = ledger.calls.filter((c) => c.sql === RECORD_EVM_SPONSORED_SQL).length;
    }
    expect(copies).toEqual({ 0: 0, 2: 0, 5: 0, 10: 0, 1: 1 });
    await env.DB.prepare('DELETE FROM evm_sponsor_billing').run();
  });
});

describe('the usage copies’ cap', () => {
  it('each copy makes at most its statements a run, newest days first, and says what waited', async () => {
    await seedUsageRows();
    const lines = logLines();
    ledger.calls = [];
    ledger.identity = [];
    ledger.email = [];
    const sent = await syncIdentityUsage(env);
    await syncEmailUsage(env);
    expect(ledger.calls.map((c) => c.sql)).toEqual([...Array<string>(IDENTITY_SYNC_MAX_CALLS).fill(RECORD_IDENTITY_SQL), ...Array<string>(EMAIL_SYNC_MAX_CALLS).fill(RECORD_EMAIL_SQL)]);
    expect(sent).toBe(IDENTITY_SYNC_BATCH * IDENTITY_SYNC_MAX_CALLS);
    // Today's and yesterday's counts all went; only the oldest of the window waited.
    const today = new Date().toISOString().slice(0, 10);
    const days = [...new Set(ledger.identity.map((r) => r.day))].sort();
    expect(days.at(-1)).toBe(today);
    const total = Number((await env.DB.prepare('SELECT COUNT(*) AS n FROM identity_usage').first<{ n: number }>())!.n);
    const todays = Number((await env.DB.prepare('SELECT COUNT(*) AS n FROM identity_usage WHERE day = ?1').bind(today).first<{ n: number }>())!.n);
    expect(ledger.identity.filter((r) => r.day === today)).toHaveLength(todays);
    expect(lines).toContainEqual(expect.objectContaining({ level: 'warn', event: 'identity_usage_sync', code: 'capped', deferred: total - sent }));
    expect(lines).toContainEqual(expect.objectContaining({ level: 'warn', event: 'email_usage_sync', code: 'capped' }));
  });
});

describe('waiting for an outcome', () => {
  it('ends at once, outcome unknown, when the budget or the platform stops the polls', async () => {
    for (const [answer, stopped] of [
      ['limit', 'subrequest_limit'],
      ['budget', 'out_of_budget'],
    ] as const) {
      vi.restoreAllMocks();
      countingFetch(() => (answer === 'limit' ? 'limit' : Response.json({ jsonrpc: '2.0', id: 'x', error: { name: 'HANDLER_ERROR', cause: { name: 'UNKNOWN_TRANSACTION' } } })));
      const rpc = new Rpc(URLS, { health: new RpcHealth(), budget: new CallBudget(answer === 'limit' ? 5 : 2) });
      const started = Date.now();
      const o = await waitForOutcome(rpc, 'hash', 'sender.test.near', null, 60_000);
      expect(o).toMatchObject({ ok: false, kind: 'timeout', stopped });
      expect(Date.now() - started).toBeLessThan(2_000);
    }
  });
});

// ---- Phase 2 (D1141): one shared budget per run, the safety jobs' shares reserved first ----

describe('the run’s shared budget (CronBudget)', () => {
  it('gives each share its ceiling or what is left, in order; settling gives back what a phase did not use', () => {
    const run = new CronBudget(CRON_CALL_BUDGET);
    const floor = run.share('sessions_floor', 10);
    const allowance = run.share('owner_allowance', 4);
    expect([floor.max, allowance.max, run.unreserved]).toEqual([10, 4, 26]);
    for (let i = 0; i < 3; i++) floor.take();
    allowance.take();
    run.settle();
    // 10 − 3 and 4 − 1 came back.
    expect(run.unreserved).toBe(36);
    // A settled share takes nothing more; a straggler's call refused after its phase (a floor read past its 8 s bound
    // retrying a 429) is no work left for the next run, so it is not counted (PR 507's review: no false warning).
    expect(floor.take()).toBe(false);
    expect(floor.fits(1)).toBe(false);
    expect(floor.refused).toBe(0);
    const late = run.share('late_outcomes', 21);
    const usage = run.share('usage', 20);
    const evm = run.share('evm_relay_check', 5);
    expect([late.max, usage.max, evm.max, run.unreserved]).toEqual([21, 15, 0, 0]);
    // A share past its ceiling is refused, counted, and nothing is taken.
    expect(evm.take()).toBe(false);
    expect(run.summary().evm_relay_check).toEqual({ ceiling: 5, share: 0, used: 0, refused: 1 });
    expect(run.deferred()).toEqual(['evm_relay_check']);
    expect(run.used).toBe(4);
  });

  it('a part of a share takes from both, and its refusals show on the share; the platform’s limit spends every share', () => {
    const run = new CronBudget(10);
    const issuer = run.share('issuer_keys', 6);
    const views = new CallBudget(4, issuer);
    const tx = new CallBudget(4, issuer);
    for (let i = 0; i < 4; i++) expect(views.take()).toBe(true);
    expect(views.take()).toBe(false);
    expect([tx.left, issuer.left, issuer.refused]).toEqual([2, 2, 1]);
    const other = run.share('late_outcomes', 4);
    expect(other.left).toBe(4);
    tx.spendAll();
    expect([tx.left, issuer.left, other.left, run.limitHit]).toEqual([0, 0, 0, true]);
    expect(new CronBudget(10).limitHit).toBe(false);
  });

  it('charge() throws OutOfBudget before the call, and is a no-op without a budget (every request)', () => {
    const b = new CallBudget(1);
    charge(b);
    expect(() => charge(b)).toThrow(OutOfBudget);
    expect(() => charge(undefined)).not.toThrow();
    expect(callStop(new OutOfBudget())).toBe('out_of_budget');
  });
});

describe('request paths (no budget) behave exactly as before', () => {
  it('an Rpc without a budget fails over through every endpoint, call after call, with no cap and the same failover lines', async () => {
    const lines = logLines();
    const health = new RpcHealth();
    const seen = countingFetch(() => new Response('down', { status: 503 }));
    for (let i = 0; i < 15; i++) await expect(new Rpc(URLS, { health }).view('signer.test.near', 'get_config', {})).rejects.toBeInstanceOf(RpcError);
    // 15 calls × 4 endpoints: 60 fetches, more than any run's budget: a request is never counted.
    expect(seen).toHaveLength(60);
    expect(lines.filter((l) => l.event === 'near_rpc_failover')).toHaveLength(45);
    expect(lines.filter((l) => l.code === 'out_of_budget')).toEqual([]);
  });

  it('a request after a run that spent its whole budget is not limited by it', async () => {
    await seedLateRows();
    countingFetch(noNearAnswer);
    await runScheduled(env4, at(2), CRON_TRIGGER, new CronBudget(1));
    vi.restoreAllMocks();
    rpcHealth.clear();
    const seen = countingFetch(() => new Response('down', { status: 503 }));
    await expect(nearRpc(env4).view('signer.test.near', 'get_config', {})).rejects.toBeInstanceOf(RpcError);
    expect(seen).toHaveLength(URLS.length);
  });

  it('the floor’s request read takes no budget (all four providers asked, retries per its own rule)', async () => {
    const seen = countingFetch(() => new Response('down', { status: 503 }));
    await readFloor(env4, Date.now(), REQUEST_READ_TIMEOUT_MS, readFloorAt, 'request');
    expect(new Set(seen.map((s) => s.url))).toEqual(new Set(URLS));
  });
});

describe('each reservation is enforced', () => {
  /** The run's `api_cron_budget` line. */
  const budgetLine = (lines: Record<string, unknown>[]) => {
    const l = lines.filter((x) => x.event === 'api_cron_budget');
    expect(l, 'one api_cron_budget line per run').toHaveLength(1);
    return l[0]!.cronBudget as { total: number; used: number; jobs: Record<string, { ceiling: number; share: number; used: number; refused: number }>; deferred: string[] };
  };

  it(':05 with every endpoint silent: floor 10, allowance 4, funds 4 reserved in full; late outcomes get what is left, after', async () => {
    await seedLateRows();
    const lines = logLines();
    const seen = countingFetch(noNearAnswer);
    await runAt(5);
    const b = budgetLine(lines);
    expect(Object.keys(b.jobs)).toEqual(['sessions_floor', 'owner_allowance', 'relay_funds', 'late_outcomes']);
    expect(b.jobs.sessions_floor).toMatchObject({ ceiling: 10, share: 10 });
    expect(b.jobs.owner_allowance).toMatchObject({ ceiling: 4, share: 4, used: 4 });
    expect(b.jobs.relay_funds).toMatchObject({ ceiling: 4, share: 4, used: 4 });
    // Late outcomes come after the safety jobs gave back what they did not use: the whole of its ceiling here.
    expect(b.jobs.late_outcomes).toMatchObject({ ceiling: 21, share: 21 });
    expect(b.used).toBe(seen.length + b.jobs.late_outcomes!.used - seen.filter((s) => s.method === 'tx').length);
    // Every safety fetch was sent before the first late-outcome read.
    const firstLate = seen.findIndex((s) => s.method === 'tx');
    const lastSafety = Math.max(...seen.map((s, i) => (s.requestType === 'view_access_key_list' || s.requestType === 'view_account' || s.methodName === 'get_config' || s.method === 'block' ? i : -1)));
    expect(firstLate).toBeGreaterThan(lastSafety);
  });

  it('a job can never pass its share: the allowance check given 2 of 4 endpoints asks two and stops, out_of_budget, nothing marked down', async () => {
    const lines = logLines();
    const seen = countingFetch(() => new Response('down', { status: 503 }));
    const share = new CronBudget(2).share('owner_allowance', 4);
    await checkOwnerPoolAllowance(env4, Date.now(), share);
    expect(seen.filter((s) => s.requestType === 'view_access_key_list')).toHaveLength(2);
    expect(lines.filter((l) => l.event === 'owner_allowance_check').map((l) => l.code)).toEqual(['out_of_budget']);
    expect(lines.filter((l) => l.event === 'near_rpc_failover')).toHaveLength(1);
  });

  it('the floor’s share caps its read over every provider and every retry', async () => {
    const seen = countingFetch(() => new Response('rate limited', { status: 429 }));
    const share = new CronBudget(40).share('sessions_floor', 3);
    await refreshSessionsFloor(env4, Date.now(), undefined, undefined, share);
    expect(seen).toHaveLength(3);
    expect(share.used).toBe(3);
  });

  it('the nonce check reserves one read per relay key (and no more), at the billing minutes only', async () => {
    await seedBillingRows(0, 1);
    const lines = logLines();
    const seen = countingFetch((s) => (s.requestType === 'view_access_key' ? Response.json({ jsonrpc: '2.0', id: 'x', result: { nonce: 7, block_hash: 'h' } }) : new Response('down', { status: 503 })));
    await runAt(16);
    const b = budgetLine(lines);
    expect(b.jobs.near_billing_nonces).toMatchObject({ ceiling: 2, share: 2, used: 2 });
    expect(seen.filter((s) => s.requestType === 'view_access_key')).toHaveLength(2);
    // The backlog part's ceiling is what the job had left: NEAR_BILLING_FETCHES less the nonce reads, and its copy.
    expect(b.jobs.near_billing).toMatchObject({ ceiling: NEAR_BILLING_FETCHES - 2 + NEAR_BILLING_LEDGER_CALLS });
    vi.restoreAllMocks();
    const lines2 = logLines();
    countingFetch(noNearAnswer);
    await runAt(17);
    expect(Object.keys(budgetLine(lines2).jobs)).toEqual(['sessions_floor', 'removal_cutoff', 'late_outcomes']);
  });

  it('the issuer keys are reserved after the safety jobs, in full on their minutes', async () => {
    const lines = logLines();
    countingFetch(noNearAnswer);
    await runAt(0);
    const b = budgetLine(lines);
    expect(Object.keys(b.jobs)).toEqual(['sessions_floor', 'issuer_keys']);
    expect(b.jobs.issuer_keys).toMatchObject({ ceiling: 23, share: 23 });
  });
});

describe('a backlog can never starve a safety job', () => {
  it('with only the safety jobs’ calls in the pool, they all run in full and every backlog waits (deferred, nothing lost)', async () => {
    await seedLateRows();
    const before = (await env.DB.prepare('SELECT near_tx, attempts, dropped_seen, state FROM passkey_late_outcomes ORDER BY near_tx').all()).results;
    const lines = logLines();
    const seen = countingFetch(noNearAnswer);
    await runScheduled(env4, at(5), CRON_TRIGGER, new CronBudget(18));
    expect(seen.filter((s) => s.requestType === 'view_access_key_list')).toHaveLength(4);
    expect(seen.filter((s) => s.requestType === 'view_account')).toHaveLength(4);
    expect(seen.filter((s) => s.method === 'tx')).toHaveLength(0);
    expect(seen.length).toBeLessThanOrEqual(18);
    expect((await env.DB.prepare('SELECT near_tx, attempts, dropped_seen, state FROM passkey_late_outcomes ORDER BY near_tx').all()).results).toEqual(before);
    const b = lines.find((l) => l.event === 'api_cron_budget')!;
    expect(b).toMatchObject({ level: 'warn', code: 'deferred' });
    expect((b.cronBudget as { deferred: string[] }).deferred).toContain('late_outcomes');
    // Both checks wrote their line with `near_unavailable` (the endpoints are silent), never `out_of_budget`.
    expect(lines.filter((l) => l.event === 'owner_allowance_check' || l.event === 'near_relay_funds_check').map((l) => l.code)).toEqual(['near_unavailable', 'near_unavailable']);
  });

  it('at :01 every backlog asks for everything: the nonce reads still happen first and in full; the run stays within 40', async () => {
    await seedBillingRows(12, 2);
    await seedUsageRows();
    await seedPlatformApp();
    ledger.calls = [];
    ledger.rollupCalls = [];
    const lines = logLines();
    const seen = countingFetch(noNearAnswer);
    await runScheduled(env4, at(1), CRON_TRIGGER, new CronBudget(12));
    const nonceReads = seen.map((s, i) => (s.requestType === 'view_access_key' ? i : -1)).filter((i) => i >= 0);
    const firstTx = seen.findIndex((s) => s.method === 'tx');
    expect(nonceReads).toHaveLength(2);
    expect(firstTx === -1 || firstTx > Math.max(...nonceReads)).toBe(true);
    expect(seen.length + ledger.calls.length + ledger.rollupCalls.length).toBeLessThanOrEqual(12);
    const b = lines.find((l) => l.event === 'api_cron_budget')!.cronBudget as { used: number; deferred: string[] };
    expect(b.used).toBe(seen.length + ledger.calls.length + ledger.rollupCalls.length);
    expect(b.deferred.length).toBeGreaterThan(0);
  });

  it('a block the backlog has no read left for is counted as left for the next run (fillBlocks, PR 507’s review)', async () => {
    await seedBillingRows(0, 1);
    await env.DB.prepare("UPDATE near_relay_billing SET block_hash = '11111111111111111111111111111111', block_height = NULL WHERE outcome = 'executed'").run();
    countingFetch(() => new Response('down', { status: 503 }));
    const nonces = { unchecked: 0, fetches: NEAR_BILLING_FETCHES, stopped: null };
    // The share holds the copy's call only: no read for the block.
    const share = new CronBudget(NEAR_BILLING_LEDGER_CALLS).share('near_billing', NEAR_BILLING_LEDGER_CALLS);
    await nearBillingBacklog(env4, Date.now(), nonces, share);
    expect(share.refused).toBeGreaterThan(0);
    expect((await env.DB.prepare("SELECT block_height FROM near_relay_billing WHERE outcome = 'executed'").first<{ block_height: number | null }>())!.block_height).toBeNull();
  });

  it('out of budget is never a failure: billing tries and times unchanged, no failover, no endpoint marked down', async () => {
    await seedBillingRows(3, 0);
    const before = (await env.DB.prepare('SELECT tx_hash, tries, next_try_at FROM near_relay_billing ORDER BY tx_hash').all()).results;
    const lines = logLines();
    countingFetch(() => new Response('down', { status: 503 }));
    const nonces = { unchecked: 0, fetches: NEAR_BILLING_FETCHES, stopped: null };
    await nearBillingBacklog(env4, Date.now(), nonces, new CronBudget(0).share('near_billing', 1));
    expect((await env.DB.prepare('SELECT tx_hash, tries, next_try_at FROM near_relay_billing ORDER BY tx_hash').all()).results).toEqual(before);
    expect(lines.filter((l) => l.event === 'near_rpc_failover')).toEqual([]);
    expect(rpcHealth.order(URLS)).toEqual([0, 1, 2, 3]);
  });
});

describe('the nonce check’s first day (PR 503’s re-check: no alarm on one failed read)', () => {
  const DAY = 86_400_000;
  const down = (): Response => new Response('down', { status: 503 });
  const late = async () => (await env.DB.prepare("SELECT detail_json FROM security_events WHERE kind = 'near_billing_late'").all<{ detail_json: string }>()).results.map((r) => JSON.parse(r.detail_json) as { uncheckedKeys: number });
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM security_events WHERE kind = 'near_billing_late'").run();
    await seedBillingRows(0, 1);
  });

  it('a key with no marker for yesterday (new key, first record, a cron gap) is first seen today: nothing raised; still unread tomorrow, raised', async () => {
    const today = Date.now();
    countingFetch(down);
    await nearBillingMaintenance(env, today);
    await nearBillingMaintenance(env, today + 15 * 60_000);
    expect((await late()).filter((e) => e.uncheckedKeys > 0)).toEqual([]);
    vi.restoreAllMocks();
    countingFetch(down);
    await nearBillingMaintenance(env, today + DAY);
    expect(await late()).toContainEqual(expect.objectContaining({ uncheckedKeys: 2 }));
  });

  it('a key unread on its first day but read the next raises nothing', async () => {
    const today = Date.now();
    countingFetch(down);
    await nearBillingMaintenance(env, today);
    vi.restoreAllMocks();
    countingFetch((s) => (s.requestType === 'view_access_key' ? Response.json({ jsonrpc: '2.0', id: 'x', result: { nonce: 7, block_hash: 'h' } }) : down()));
    await nearBillingMaintenance(env, today + DAY);
    expect((await late()).filter((e) => e.uncheckedKeys > 0)).toEqual([]);
  });
});

describe('the EVM relay check’s share', () => {
  it('its ceiling is the copy’s MIRROR_BATCHES with sponsorship off, plus EVM_RELAY_CHECK_CHAIN_CALLS per chain when on', () => {
    expect(evmRelayCheckCalls(env)).toBe(MIRROR_BATCHES);
    expect(EVM_RELAY_CHECK_CHAIN_CALLS).toBe(8);
  });

  it('the ledger copy stops at its share, the one-by-one retries included', async () => {
    await env.DB.prepare('DELETE FROM evm_sponsor_billing').run();
    const t = Date.now();
    const stmts = Array.from({ length: 3 * EVM_MIRROR_BATCH }, (_, i) =>
      env.DB.prepare(
        `INSERT INTO evm_sponsor_billing (chain_id, record_key, send_id, org_id, app_id, environment, tx_hash, outcome, settled_wei, call_count, targets_json, with_setup, created_at, settled_at)
         VALUES (31337, ?1, ?3, 'org_b', 'app_b', 'test', ?1, 'executed', '1', 1, '[]', 0, ?2, ?2)`,
      ).bind(`0x${i.toString(16).padStart(64, '0')}`, t + i, `es_budget_${i}`),
    );
    for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
    ledger.calls = [];
    // The shared fake answers the API's own statements only: the EVM copy is taken here.
    const inner = usageTransport.query;
    usageTransport.query = async (binding, sql, params) => {
      if (sql !== RECORD_EVM_SPONSORED_SQL) return inner(binding, sql, params);
      ledger.calls.push({ sql, at: Date.now() });
      return undefined as never;
    };
    const lines = logLines();
    const sent = await mirrorEvmBilling(env, t, new CallBudget(2)).finally(() => {
      usageTransport.query = inner;
    });
    expect(ledger.calls.filter((c) => c.sql === RECORD_EVM_SPONSORED_SQL)).toHaveLength(2);
    expect(sent).toBe(2 * EVM_MIRROR_BATCH);
    expect(lines).toContainEqual(expect.objectContaining({ event: 'evm_billing_mirror', code: 'out_of_budget', deferred: EVM_MIRROR_BATCH }));
    await env.DB.prepare('DELETE FROM evm_sponsor_billing').run();
  });

  it('a chain client past its share throws OutOfBudget before the fetch and leaves its chain check unmarked', async () => {
    const answer = (s: Seen): Response => {
      const id = s.method === 'eth_chainId' ? 1 : 2;
      return Response.json({ jsonrpc: '2.0', id, result: s.method === 'eth_chainId' ? '0x7a69' : '0x1' });
    };
    const url = 'https://evm-budget.test.invalid';
    const address = `0x${'11'.repeat(20)}` as const;
    let seen = countingFetch(answer);
    // No call left: refused before the chain check's own fetch.
    await expect(new SponsorChain(31337, { read: url, broadcast: [] }, { budget: new CallBudget(0) }).balance(address)).rejects.toBeInstanceOf(OutOfBudget);
    expect(seen).toHaveLength(0);
    // One left: the chain check is sent, the balance read is refused.
    await expect(new SponsorChain(31337, { read: `${url}/one`, broadcast: [] }, { budget: new CallBudget(1) }).balance(address)).rejects.toBeInstanceOf(OutOfBudget);
    expect(seen.map((s) => s.method)).toEqual(['eth_chainId']);
    vi.restoreAllMocks();
    // Without a budget (a request) the first endpoint is checked and read at once: no failed check was remembered.
    seen = countingFetch(answer);
    expect(await new SponsorChain(31337, { read: url, broadcast: [] }).balance(address)).toBe(1n);
    expect(seen.map((s) => s.method)).toEqual(['eth_chainId', 'eth_getBalance']);
  });
});
