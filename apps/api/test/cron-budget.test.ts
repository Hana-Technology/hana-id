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
import { CallBudget, CallBudgetSpent, SubrequestLimitHit, callStop, isPlatformLimitThrow, isSubrequestLimit } from '../src/call-limit.ts';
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
  isQuarterHourRun,
  isSafetyRun,
  isUsageRun,
} from '../src/cron-schedule.ts';
import worker from '../src/index.ts';
import { GOOGLE_JWKS_URL, ISSUER_TX_FETCHES, ISSUER_VIEWS_PER_RUN, JWKS_FETCHES_PER_RUN } from '../src/issuer-keys.ts';
import { NEAR_BILLING_FETCHES, NEAR_BILLING_LEDGER_CALLS, nearBillingMaintenance } from '../src/near/relay-billing.ts';
import { MAX_RPC_FALLBACKS, Rpc, RpcError, RpcHealth, isTransient, rpcHealth } from '../src/near/rpc.ts';
import { LATE_BATCH, LATE_MIN_AGE_MS, lateCallBudget, settleLatePasskeyOutcomes } from '../src/passkey/late.ts';
import { waitForOutcome } from '../src/near/tx.ts';
import { EMAIL_SYNC_MAX_CALLS, RECORD_EMAIL_SQL, syncEmailUsage } from '../src/usage/email-sync.ts';
import { IDENTITY_SYNC_BATCH, IDENTITY_SYNC_MAX_CALLS, RECORD_IDENTITY_SQL, syncIdentityUsage } from '../src/usage/identity-sync.ts';
import { FLOOR_RUN_RETRIES } from '../src/vault/floor.ts';
import { newKey, seedApp } from './helpers.ts';
import { switchOn } from './platform-helpers.ts';
import { RP_ID, RP_ORIGIN } from './passkey-helpers.ts';
import { RECORD_EVM_SPONSORED_SQL } from '../src/evm/sponsor-billing.ts';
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

beforeEach(async () => {
  rpcHealth.clear();
  await env.DB.batch([env.DB.prepare('DELETE FROM passkey_late_outcomes'), env.DB.prepare('DELETE FROM near_relay_billing')]);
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
    near_billing: 11,
    evm_relay_check: 5,
    usage: 5 + ROLLUP_CALLS,
    owner_allowance: 4,
    relay_funds: 4,
    hourly_d1: 0,
  };
  const PER_MINUTE_4 = { ':00': 33, ':01': 31 + ROLLUP_CALLS, ':16': 26, ':02': 31, ':05': 39, ':10': 31 };

  it('each job’s worst case with four endpoints is the table’s (update docs/operations.md with it)', () => {
    const got = Object.fromEntries(CRON_JOBS.map((j) => [j.job, j.worst(4)]));
    expect(got, 'a job’s cap changed: update PER_JOB_4 here and the table in docs/operations.md "The API cron’s call budget"').toEqual(PER_JOB_4);
  });

  it('the constants behind it', () => {
    expect(MAX_RPC_FALLBACKS).toBe(3);
    expect(FLOOR_RUN_RETRIES).toBe(2);
    expect([JWKS_FETCHES_PER_RUN, ISSUER_VIEWS_PER_RUN, ISSUER_TX_FETCHES]).toEqual([3, 3, 8]);
    expect(lateCallBudget(4)).toBe(21);
    expect([NEAR_BILLING_FETCHES, NEAR_BILLING_LEDGER_CALLS]).toEqual([10, 1]);
    expect([USAGE_PARTITION_CALLS, IDENTITY_SYNC_MAX_CALLS, EMAIL_SYNC_MAX_CALLS]).toEqual([1, 2, 2]);
    expect(EVM_RELAY_CHECK_CALLS_OFF).toBe(5);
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
    // Late outcomes skip the 8 busiest minutes (D1141 answer 3): 52 runs an hour.
    expect(minutes(isLateOutcomesRun)).toEqual(Array.from({ length: 60 }, (_, m) => m).filter((m) => m % 15 > 1));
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
    const jobsOf = (seen: Seen[]): string[] => {
      const jobs = new Set<string>();
      for (const s of seen) {
        if (s.url === GOOGLE_JWKS_URL || s.methodName === 'get_issuer') jobs.add('issuer_keys');
        else if (s.requestType === 'view_access_key_list') jobs.add('owner_allowance');
        else if (s.requestType === 'view_account') jobs.add('relay_funds');
        else if (s.method === 'tx' && s.sender === env.RELAYER_ACCOUNT) jobs.add('late_outcomes');
        else if (s.method === 'tx' || s.requestType === 'view_access_key') jobs.add('near_billing');
        else if (s.methodName === 'get_config') jobs.add('sessions_floor');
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
      ledger.calls = [];
      const seen = countingFetch(noNearAnswer);
      await runAt(m);
      expect(jobsOf(seen), `minute ${m}`).toEqual(expected(m));
      vi.restoreAllMocks();
    }
  });
});

describe('measured: every endpoint gives no answer, every backlog full', () => {
  /** The fetches and ledger statements of one run at `minute`. */
  async function measure(minute: number): Promise<{ fetches: number; ledger: number }> {
    rpcHealth.clear();
    ledger.calls = [];
    const seen = countingFetch(noNearAnswer);
    ledger.rollupCalls = [];
    await runAt(minute);
    vi.restoreAllMocks();
    return { fetches: seen.length, ledger: ledger.calls.length + ledger.rollupCalls.length };
  }

  it('each minute class stays within its declared worst case, and makes exactly the calls counted here', async () => {
    await seedLateRows();
    await seedBillingRows(12, 2);
    await seedUsageRows();
    await seedPlatformApp();
    // floor: four providers' views refused, two of them retried (FLOOR_RUN_RETRIES) = 6. Issuer keys: 3 JWKS fetches and
    // 3 views on 4 endpoints = 15 (no view answered: no transaction). Late outcomes: one `tx` read per row on 4
    // endpoints while two reads fit in 21 = 16. Billing: 2 nonce reads + 8 FINAL reads = 10, and its copy 1. Usage:
    // partitions 1, the identity and email copies 2 each (capped). Allowance and funds: 4 each.
    // The roll-up's statement (ROLLUP_CALLS) after the copies at :01.
    const MEASURED = { 0: { fetches: 21, ledger: 0 }, 1: { fetches: 16, ledger: 1 + 5 + ROLLUP_CALLS }, 2: { fetches: 22, ledger: 0 }, 5: { fetches: 30, ledger: 0 }, 10: { fetches: 22, ledger: 0 }, 16: { fetches: 16, ledger: 1 } };
    const got: Record<number, { fetches: number; ledger: number }> = {};
    for (const m of [0, 1, 2, 5, 10, 16]) {
      // Each run starts from the same backlog.
      await env.DB.exec("UPDATE near_relay_billing SET tries = 0, next_try_at = 0, mirrored_at = NULL WHERE tx_hash LIKE 'P%' OR tx_hash LIKE 'F%'");
      await runInDurableObject(billingStore(), async (_i, state) => state.storage.deleteAll());
      got[m] = await measure(m);
      expect(got[m]!.fetches + got[m]!.ledger, `minute ${m}`).toBeLessThanOrEqual(cronWorstCalls(at(m), 4));
    }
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
  async function measure(minute: number): Promise<{ fetches: number; ledger: number; reads: Reads }> {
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
    return { fetches: seen.length, ledger: ledger.calls.length + ledger.rollupCalls.length, reads };
  }

  it('each minute makes exactly the reads counted here: an extra read in any job fails it', async () => {
    await seedLateRows();
    await seedBillingRows(12, 2);
    await seedUsageRows();
    await seedPlatformApp();
    // Every job reads once and stops: the floor its view and block (2); issuer keys 3 JWKS fetches and 3 views (the
    // chain already has Google's kid: no transaction); late outcomes one `tx` per row (10); billing a nonce per relay
    // key (2) and FINAL reads to its budget (8), and its copy (1); usage: partitions 1, the copies 2 each; allowance
    // and funds one read each. The roll-up's statement (ROLLUP_CALLS) after the copies at :01.
    const floor = { block: 1, 'query:call_function:get_config': 1 };
    const late = { tx: LATE_BATCH };
    const billing = { 'query:view_access_key': 2, tx: NEAR_BILLING_FETCHES - 2 };
    const ANSWERED = {
      0: { fetches: 8, ledger: 0, reads: { jwks: 3, block: 1, 'query:call_function:get_config': 2, 'query:call_function:get_issuer': 1, 'query:call_function:get_key_changes': 1 } },
      1: { fetches: 12, ledger: 1 + 5 + ROLLUP_CALLS, reads: { ...floor, ...billing } },
      2: { fetches: 12, ledger: 0, reads: { ...floor, ...late } },
      5: { fetches: 14, ledger: 0, reads: { ...floor, ...late, 'query:view_access_key_list': 1, 'query:view_account': 1 } },
      10: { fetches: 12, ledger: 0, reads: { ...floor, ...late } },
      16: { fetches: 12, ledger: 1, reads: { ...floor, ...billing } },
    };
    const got: Record<number, { fetches: number; ledger: number; reads: Reads }> = {};
    for (const m of [0, 1, 2, 5, 10, 16]) {
      await env.DB.exec("UPDATE near_relay_billing SET tries = 0, next_try_at = 0, mirrored_at = NULL WHERE tx_hash LIKE 'P%' OR tx_hash LIKE 'F%'");
      await env.DB.exec("UPDATE passkey_late_outcomes SET attempts = 0, dropped_seen = 0");
      await runInDurableObject(billingStore(), async (_i, state) => state.storage.deleteAll());
      got[m] = await measure(m);
      expect(got[m]!.fetches + got[m]!.ledger, `minute ${m}`).toBeLessThanOrEqual(cronWorstCalls(at(m), 1));
    }
    // :05, the safety checks: one view_access_key_list (the owner allowance) and one view_account (the relay's funds),
    // beside the floor's view and block and the late outcomes' reads. A second read after a good answer shows here.
    expect(got[5]!.reads['query:view_access_key_list']).toBe(1);
    expect(got[5]!.reads['query:view_account']).toBe(1);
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
    expect(err).toBeInstanceOf(CallBudgetSpent);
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
