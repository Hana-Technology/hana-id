// The admin crons' one budget of outbound calls (D280, D380): every outbound call of a run, in every job, is counted
// (the Hyperdrive connection, every RPC over the API and CONSOLE service bindings, every email, every NEAR read and
// rate fetch), a run never makes more than RUN_BUDGET of them (nor more than RPC_BUDGET service-binding calls), and a
// job out of calls stops cleanly and carries on next run. Worst-case ticks with every job due, counted independently
// of the budget: every fake below records each call it gets, and the network is a stub of the global fetch.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestDb } from '../../api/test-usage/db.ts';
import { STATEMENT_NOTICES_PER_RUN } from '../src/alerts.ts';
import { everyFiveMinutes } from '../src/cron.ts';
import type { Env } from '../src/env.ts';
import { outbound } from '../src/email/sender.ts';
import { FEED_CURSORS, feedChanges } from '../src/feed.ts';
import { type LedgerStore, ledgerSource } from '../src/ledger.ts';
import { LEDGER_LAST_RUN, everyFifteenMinutes } from '../src/ledger-cron.ts';
import { Budget, OutOfBudget, RPC_BUDGET, RUN_BUDGET, forgetAccepted, metered, meteredEnv } from '../src/mail.ts';
import { NOTICE_PAGE, runChangeNotices } from '../src/notices.ts';
import { type OpsStore, opsSource, sqlOps } from '../src/ops.ts';
import { RETENTION_MAX_CALLS } from '../src/retention.ts';
import { WATCH_CURSOR, runWatcher } from '../src/watcher.ts';
import { ALIAS, FakeEmail, PK_A, PK_HOME, POOL_KEYS, RELAYER, SIGNER, insertEvent, ledgerDb } from './fakes.ts';

let db: TestDb;
let store: LedgerStore;
let ops: OpsStore;
/**
 * The database's own clock, pinned. The runs below take their time from the tests (2031), but Postgres's `now()`
 * drives the ledger's own rules: the partitions the migrations make, and retention's 400-day purges of the nonce
 * checks and the rejection alerts (0007 `ops.purge_expired`). On the real clock those purges reach the 2031 fixtures
 * from about March 2032 and two tests here fail. PGlite reads its clock from this process's `Date`, so the file pins
 * `Date` (nothing else) to a day years before the fixtures, as the clock was when they were written. (A real Postgres
 * through USAGE_TEST_DATABASE_URL keeps its server's clock.)
 */
const DB_NOW = Date.UTC(2026, 11, 1);
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: DB_NOW });
  ({ db, store } = await ledgerDb(['2031_02', '2031_03']));
  ops = sqlOps((sql, params) => db.asRole('usage_admin', () => db.query(sql, params)));
});
afterAll(async () => {
  await db.close();
  vi.useRealTimers();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const MIN = 60_000;
const NEAR_RPC = 'https://rpc.budget.test';
/** D872: a free plan, so the runs report their wake-ups (`AdminRpc.neonWake`), each recorded here. */
const PLAN = '{"computeHoursPerMonth":100,"computeUnits":0.25}';
interface Wake {
  actor: unknown;
  startMs: number;
  endMs: number;
  runs?: { key: string; value: string }[];
}
const wakes: Wake[] = [];
/** What the fake API keeps of the 5-minute run's record (AdminRpc.neonAdminRun). */
let lastRecord: { value: string; updatedAt: number } | null = null;
const KEY32 = (b: number) => btoa(String.fromCharCode(...new Uint8Array(32).fill(b)));
const OWNER = { Oidc: { provider: 'google', sub: 'owner-sub-1' } };

/** A fake binding whose every call is recorded (`rpc`) before it runs: the independent count of service-binding calls. */
function recorded<T extends object>(o: T, rpc: string[], prefix: string): T {
  return new Proxy(o, {
    get: (t, p) => {
      const v = (t as Record<string | symbol, unknown>)[p];
      if (typeof p !== 'string' || typeof v !== 'function') return v;
      return (...a: unknown[]) => {
        rpc.push(`${prefix}.${p}`);
        return (v as (...x: unknown[]) => unknown).apply(t, a);
      };
    },
  });
}

/** The network: NEAR's `tx`, `view_access_key` and `get_scope`, and CoinGecko; anything else fails the test. */
interface Net {
  tx: number;
  key: number;
  scope: number;
  rate: number;
  txs: Map<string, { pk: string; nonce: bigint }>;
  scopes: Map<string, unknown>;
  /** An access key's nonce at final, by public key (5 for a key not named here). */
  nonces: Map<string, number>;
  /** The keys whose nonce was read, in order. */
  keysRead: string[];
}
function stubNetwork(): Net {
  const net: Net = { tx: 0, key: 0, scope: 0, rate: 0, txs: new Map(), scopes: new Map(), nonces: new Map(), keysRead: [] };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('https://api.coingecko.com/')) {
      net.rate++;
      return Response.json({ market_data: { current_price: { usd: 2.5 } } });
    }
    if (url !== NEAR_RPC) throw new Error(`Unexpected fetch to ${url}`);
    const body = JSON.parse(String(init?.body)) as { method: string; params: Record<string, string> };
    if (body.method === 'tx') {
      net.tx++;
      const hash = body.params.tx_hash!;
      const t = net.txs.get(hash);
      if (!t) return Response.json({ jsonrpc: '2.0', id: 'admin', error: { name: 'HANDLER_ERROR', cause: { name: 'UNKNOWN_TRANSACTION' } } });
      const outcome = { outcome: { gas_burnt: 3_000_000_000_000, tokens_burnt: '300000000000000000000' } };
      return Response.json({ jsonrpc: '2.0', id: 'admin', result: { final_execution_status: 'FINAL', transaction: { hash, signer_id: RELAYER, public_key: t.pk, nonce: Number(t.nonce), receiver_id: SIGNER }, transaction_outcome: outcome, receipts_outcome: [outcome] } });
    }
    if (body.params.request_type === 'view_access_key') {
      net.key++;
      net.keysRead.push(body.params.public_key!);
      return Response.json({ jsonrpc: '2.0', id: 'admin', result: { nonce: net.nonces.get(body.params.public_key!) ?? 5 } });
    }
    if (body.params.request_type === 'call_function' && body.params.method_name === 'get_scope') {
      net.scope++;
      const { scope_id } = JSON.parse(atob(body.params.args_base64!)) as { scope_id: string };
      const value = net.scopes.get(scope_id) ?? null;
      return Response.json({ jsonrpc: '2.0', id: 'admin', result: { result: [...new TextEncoder().encode(JSON.stringify(value))] } });
    }
    throw new Error(`Unexpected NEAR call ${body.method}`);
  });
  return net;
}

const countOf = (calls: string[], ...names: string[]) => calls.filter((c) => names.includes(c)).length;
/** The ledger alerts' subjects (after render's `[Journear Passport <env>] ` prefix). */
const ALERT_SUBJECT = /^\[Journear Passport [^\]]*\] (Relayer nonce|Rejection rate|Settlement refused)/u;

describe('the budget', () => {
  it('a metered binding takes one call of both counts per call, refuses (rejects, never calls) when either is spent, and is never metered twice', async () => {
    const calls: string[] = [];
    const fake = recorded({ ping: async () => ({ ok: true }) }, calls, 'api');
    const b = new Budget(3);
    const m = metered(fake, b);
    expect(metered(m, b)).toBe(m);
    expect(meteredEnv({ API: m, CONSOLE: m }, b).API).toBe(m);
    await m.ping();
    await m.ping();
    expect([b.remaining, b.rpcRemaining, b.spent]).toEqual([1, 1, 2]);
    b.take();
    await expect(m.ping()).rejects.toBeInstanceOf(OutOfBudget);
    expect(calls).toHaveLength(2);
    // RPC_BUDGET: the 32-invocation limit binds before RUN_BUDGET does.
    const big = new Budget();
    const n = metered(fake, big);
    for (let i = 0; i < RPC_BUDGET; i++) await n.ping();
    expect(big.fits(1)).toBe(true);
    expect(big.fits(1, 1)).toBe(false);
    await expect(n.ping()).rejects.toBeInstanceOf(OutOfBudget);
    expect(big.take()).toBe(true);
    expect(big.spent).toBe(RPC_BUDGET + 1);
  });

  it('records each call under the job running it', async () => {
    const b = new Budget();
    await b.as('a', async () => {
      b.take(2);
      await b.as('b', async () => b.take());
      b.take();
    });
    b.take();
    expect(b.used).toEqual({ a: 3, b: 1, run: 1 });
    expect(b.spent).toBe(5);
  });
});

describe('a worst-case 15-minute tick (D380): the 00:30 daily work, a due retention run, the alerts, a backlog of statement notices and of settlement', () => {
  // The 2nd of the month, 00:30 UTC: the daily tick, and the month's retention job is due (it has not run yet).
  const T0 = Date.UTC(2031, 2, 2, 0, 30);
  // Two runs of settlement: the 2nd tick's share after retention finishes, then the 3rd tick drains the rest (37 at most).
  const SETTLE = 56;
  const STATEMENTS = STATEMENT_NOTICES_PER_RUN + 1;
  let net: Net;
  let rpc: string[];
  let email: FakeEmail;
  let opens: number;
  let deletedPages: number;
  beforeEach(() => {
    net = stubNetwork();
    rpc = [];
    email = new FakeEmail();
    opens = 0;
    vi.spyOn(outbound, 'email').mockReturnValue(email);
    vi.spyOn(ledgerSource, 'open').mockImplementation(async () => {
      opens++;
      return { ...store, close: async () => {} };
    });
  });

  const api = () =>
    recorded(
      {
        relayerKeys: async () => ({ ok: true as const, keys: POOL_KEYS, capture: true, unreadablePools: [] }),
        // The link-rate alert's one read (D448): no jump here, so no email.
        linkStats: async () => ({ ok: true as const, rows: [] }),
        getSecurityContacts: async () => ({ ok: true as const, emails: ['sec@partner.example'] }),
        // 14 pages of deleted apps before the job's other RPCs: more than one run's RETENTION_MAX_CALLS.
        deletedApps: async () => ({ ok: true as const, appIds: [], next: `1:app_${++deletedPages}`, more: deletedPages < 14 }),
        purgeDirectory: async () => ({ ok: true as const, scopes: 0, users: 0, wallets: 0, identities: 0 }),
        purgeUserEvents: async () => ({ ok: true as const, expired: 0, deadScopes: 0 }),
        purgePlatformCalls: async () => ({ ok: true as const, platformCalls: 0, platformRequests: 0 }),
        purgeUsageDays: async () => ({ ok: true as const, expired: 0, deletedApps: 0 }),
        purgeAudit: async () => ({ ok: true as const, appChanges: 0, guardedChanges: 0 }),
        // D872: the run's wake-up report (only with NEON_PLAN).
        neonWake: async (c: unknown) => {
          wakes.push(c as Wake);
          return { ok: true as const, noted: true };
        },
      },
      rpc,
      'api',
    );
  const consoleRpc = () =>
    recorded(
      {
        getOrg: async (c: { orgId: string }) => ({ ok: true as const, org: { id: c.orgId, name: `Org ${c.orgId}`, kind: 'partner' as const, status: 'active' as const, createdAt: 1, billingEmail: 'billing@partner.example' }, members: [], invites: [] }),
        purgeAudit: async () => ({ ok: true as const, auditLog: 0, ownerGrants: 0 }),
      },
      rpc,
      'console',
    );
  let apiFake: ReturnType<typeof api>;
  let consoleFake: ReturnType<typeof consoleRpc>;
  const env = (over: Partial<Env> = {}) =>
    ({
      ...over,
      ENV_NAME: 'sandbox-test',
      CONSOLE_ORIGIN: 'https://console.test',
      SECURITY_ALIAS: ALIAS,
      EMAIL_FROM: 'Hana <no-reply@hana.example>',
      NEAR_RPC,
      RELAYER_ACCOUNT: RELAYER,
      SIGNER_ACCOUNT: SIGNER,
      // Bound, so the run's connection is charged (the store itself is the PGlite one above).
      USAGE_DB: { connectionString: 'postgres://unused' },
      API: apiFake,
      CONSOLE: consoleFake,
    }) as unknown as Env;

  /** One tick, every outbound call counted twice: by the budget (the summary) and by the fakes (independently). */
  async function tick(t: number, over: Partial<Env> = {}) {
    const before = { rpc: rpc.length, sent: email.sent.length, tx: net.tx, key: net.key, rate: net.rate, opens };
    const sum = (await everyFifteenMinutes(env(over), t))!;
    const mine = rpc.slice(before.rpc);
    const sent = email.sent.slice(before.sent);
    const counted = {
      ledger: opens - before.opens,
      relayer_keys: countOf(mine, 'api.relayerKeys'),
      nonce_check: net.key - before.key,
      retention: countOf(mine, 'api.deletedApps', 'api.purgeDirectory', 'api.purgeUserEvents', 'api.purgePlatformCalls', 'api.purgeUsageDays', 'api.purgeAudit', 'console.purgeAudit'),
      link_jump: countOf(mine, 'api.linkStats'),
      alerts: sent.filter((m) => ALERT_SUBJECT.test(m.subject)).length,
      statement_notices: countOf(mine, 'api.getSecurityContacts', 'console.getOrg') + sent.filter((m) => !ALERT_SUBJECT.test(m.subject) && !/\] Retention/u.test(m.subject)).length,
      rates: net.rate - before.rate,
      settlement: net.tx - before.tx,
    };
    const total = mine.length + sent.length + (net.tx - before.tx) + (net.key - before.key) + (net.rate - before.rate) + (opens - before.opens);
    // The two counts agree: nothing went out uncounted, and nothing was counted that didn't go out.
    expect(total).toBe(RUN_BUDGET - sum.budgetLeft);
    expect(Object.values(sum.calls).reduce((a, b) => a + b, 0)).toBe(total);
    expect(total).toBeLessThanOrEqual(RUN_BUDGET);
    expect(mine.length).toBeLessThanOrEqual(RPC_BUDGET);
    for (const [job, n] of Object.entries(counted)) expect(sum.calls[job] ?? 0, job).toBe(n);
    return { sum, total, counted };
  }

  it('stays within its 40 calls with each job’s share as documented, and every job carries on in the next runs', async () => {
    apiFake = api();
    consoleFake = consoleRpc();
    deletedPages = 0;
    // Settlement: a backlog larger than a run, each a real transaction of the relayer at FINAL.
    for (let i = 0; i < SETTLE; i++) {
      const e = await insertEvent(db, { at: T0 - 2 * 60 * MIN, relayed: true, pk: PK_A, nonce: BigInt(900_000 + i) });
      net.txs.set(e.tx!, { pk: PK_A, nonce: e.nonce! });
    }
    // An alert waiting (the nonce check adds the other: PK_A's nonce 5 has no ledger row).
    expect(await store.addRejectionAlert({ orgId: 'org_r', day: '2031-03-01', relayed: 200, rejected: 50 })).toBe(true);
    // More statements issued than one run's notices.
    for (let i = 0; i < STATEMENTS; i++) {
      expect(await store.insertStatement({ orgId: `org_s${i}`, month: '2031-01', asOf: Date.UTC(2031, 1, 3), csvKey: `statements/org_s${i}/2031-01.csv`, csvSha256: 'ab'.repeat(32), pdfKey: `statements/org_s${i}/2031-01.pdf`, pdfSha256: 'cd'.repeat(32), totals: {}, issuedBy: 'staff@hana.example' })).toBe('ok');
    }

    // The worst case: every job due at once.
    const first = await tick(T0);
    // The order is the priority: the connection, the pool keys, the daily nonce check (one read per pool key: session,
    // owner and Home, readiness 7.4a), the retention job (at most 12), the alerts, then the statement notices (2 RPCs
    // and 3 emails each: the contacts, the billing email, the alias) as far as they fit. One call is left: the link-rate
    // check needs two (its read and its email) and stops cleanly until the next run, 15 minutes later (the Home key's
    // read took the call it had before that key joined the check, D591); the rates take the one left and settlement
    // nothing this run.
    expect(first.sum.calls).toEqual({ ledger: 1, relayer_keys: 1, nonce_check: 3, retention: RETENTION_MAX_CALLS, alerts: 2, statement_notices: 4 * 5, rates: 1 });
    expect(net.keysRead).toEqual([PK_A, POOL_KEYS[1]!.publicKey, PK_HOME]);
    expect(first.total).toBe(RUN_BUDGET);
    // D425: the run's record in ops.state, written on the run's own connection: a query, not a call (the counts above
    // are unchanged), read by the System status page.
    const rec = (await store.state.getState([LEDGER_LAST_RUN])).get(LEDGER_LAST_RUN);
    expect(JSON.parse(rec!.value)).toEqual({ at: T0, budgetLeft: 0, calls: first.sum.calls, failed: [] });
    expect(first.sum.retention).toMatchObject({ ran: true, status: 'partial', calls: RETENTION_MAX_CALLS });
    expect(first.sum.notices).toEqual({ sent: 4, failed: 0 });
    expect(first.sum.daily!.rates).toMatchObject({ missing: 10, fetched: 1 });
    expect(first.sum.settlement).toMatchObject({ read: 0 });

    // 15 minutes later: retention finishes, the last statement notices go out, settlement takes the rest.
    const second = await tick(T0 + 15 * MIN);
    // (Retention's seventh call is the platform call log's purge, D927; its eighth the usage roll-up's, D1132.)
    expect(second.sum.calls).toEqual({ ledger: 1, relayer_keys: 1, retention: 8, statement_notices: 2 * 5, link_jump: 1, settlement: RUN_BUDGET - 21 });
    expect(second.sum.retention).toMatchObject({ ran: true, status: 'ok' });
    expect(await store.unnoticedStatements(100)).toEqual([]);
    expect(second.sum.settlement).toMatchObject({ read: RUN_BUDGET - 21, final: RUN_BUDGET - 21 });

    // Then settlement drains the backlog; the month's retention is done and takes nothing.
    const third = await tick(T0 + 30 * MIN);
    expect(third.sum.calls).toEqual({ ledger: 1, relayer_keys: 1, link_jump: 1, settlement: SETTLE - (RUN_BUDGET - 21) });
    expect(third.sum.retention).toMatchObject({ ran: false, why: 'done' });
    expect(await store.settlementBacklog()).toMatchObject({ pending: 0 });

    // The next day's 00:30 tick fills the rates the first one had no calls for.
    const daily = await tick(T0 + 24 * 60 * MIN);
    expect(daily.sum.calls).toEqual({ ledger: 1, relayer_keys: 1, nonce_check: 3, link_jump: 1, rates: 10 });
    expect((await store.ratesBetween('2031-02-22', '2031-03-03')).length).toBe(10);
    expect(email.sent.filter((m) => ALERT_SUBJECT.test(m.subject))).toHaveLength(2);
  });

  it('with NEON_PLAN (D872): one call set aside with the connection’s, one report at the end with the run’s record and the ledger’s health, inside the 40', async () => {
    apiFake = api();
    consoleFake = consoleRpc();
    deletedPages = 100;
    wakes.length = 0;
    const t = Date.UTC(2031, 2, 2, 5, 15);
    const run = await tick(t, { NEON_PLAN: PLAN } as Partial<Env>);
    expect(run.sum.calls.ledger).toBe(1);
    expect(run.sum.calls.neon_mark).toBe(1);
    expect(run.total).toBeLessThanOrEqual(RUN_BUDGET);
    // Sent once, last, unmetered (its call was taken when the run started), as the system actor.
    expect(wakes).toHaveLength(1);
    expect(rpc[rpc.length - 1]).toBe('api.neonWake');
    const w = wakes[0]!;
    expect(w.actor).toEqual({ kind: 'system', id: 'admin-cron' });
    expect(w.endMs).toBeGreaterThanOrEqual(w.startMs);
    const runs = Object.fromEntries(w.runs!.map((r) => [r.key, JSON.parse(r.value) as Record<string, unknown>]));
    expect(Object.keys(runs).sort()).toEqual(['ledger.health', 'ledger_cron.last_run']);
    expect(runs['ledger.health']).toEqual({ at: t, ok: true, partitionsAhead: await store.partitionsAhead(), settlement: JSON.parse(JSON.stringify(await store.settlementBacklog())) as unknown });
    expect(runs['ledger_cron.last_run']).toMatchObject({ at: t, calls: run.sum.calls });
    // Without NEON_PLAN (every test above): no call set aside, no report.
    wakes.length = 0;
    const plain = await tick(t + 15 * MIN);
    expect(plain.sum.calls.neon_mark).toBeUndefined();
    expect(wakes).toEqual([]);
    // A ledger that refuses the connection: still reported (the estimate errs high), its health not ok.
    vi.spyOn(ledgerSource, 'open').mockRejectedValue(new Error('connect ECONNREFUSED'));
    const down = await everyFifteenMinutes(env({ NEON_PLAN: PLAN } as Partial<Env>), t + 30 * MIN);
    expect(down).toBeNull();
    expect(wakes).toHaveLength(1);
    expect(wakes[0]!.runs).toEqual([{ key: 'ledger.health', value: JSON.stringify({ at: t + 30 * MIN, ok: false }) }]);
  });
});

describe('the daily nonce check covers the Home pool’s keys (readiness 7.4a, D591)', () => {
  const T0 = Date.UTC(2031, 1, 10, 0, 30);
  const DAY = 24 * 60 * MIN;
  let net: Net;
  let email: FakeEmail;
  beforeEach(() => {
    net = stubNetwork();
    email = new FakeEmail();
    vi.spyOn(outbound, 'email').mockReturnValue(email);
    vi.spyOn(ledgerSource, 'open').mockImplementation(async () => ({ ...store, close: async () => {} }));
  });
  const env = (keys: readonly { pool: 'session' | 'owner' | 'home'; publicKey: string }[], capture: boolean | undefined = true) =>
    ({
      ENV_NAME: 'sandbox-test',
      CONSOLE_ORIGIN: 'https://console.test',
      SECURITY_ALIAS: ALIAS,
      EMAIL_FROM: 'Hana <no-reply@hana.example>',
      NEAR_RPC,
      RELAYER_ACCOUNT: RELAYER,
      SIGNER_ACCOUNT: SIGNER,
      USAGE_DB: { connectionString: 'postgres://unused' },
      API: { relayerKeys: async () => ({ ok: true as const, keys, ...(capture === undefined ? {} : { capture }) }), linkStats: async () => ({ ok: true as const, rows: [] }), deletedApps: async () => ({ ok: true as const, appIds: [], more: false }) },
      CONSOLE: {},
    }) as unknown as Env;
  // A Home key of its own, so the other describes' rows and checks don't touch it.
  const HOME = 'ed25519:7XkTqBqqDX2pD2oDFcHoMBoUnDwDaMrFbTfyobKmsS9a';
  const keys = [POOL_KEYS[0]!, POOL_KEYS[1]!, { pool: 'home' as const, publicKey: HOME }];
  const homeCheck = async () => {
    const [r] = await db.query<{ chain_nonce: string; explained: boolean }>('SELECT chain_nonce::text, explained FROM ops.nonce_checks WHERE relayer_pk = $1 ORDER BY checked_at DESC LIMIT 1', [HOME]);
    return r;
  };

  it('a Home relay the ledger holds explains the key’s nonce; a Home key spending outside the API is nonce_unexplained and emailed', async () => {
    // Day 1: the API relayed a Home derive at nonce 41 and wrote its row (capture on).
    await insertEvent(db, { endpoint: 'home_login', org: 'org_h', at: T0 - 60 * MIN, relayed: true, pk: HOME, nonce: 41n });
    net.nonces.set(HOME, 41);
    const one = (await everyFifteenMinutes(env(keys), T0))!;
    expect(net.keysRead).toContain(HOME);
    expect(one.daily!.nonce).toMatchObject({ checked: 3 });
    expect(await homeCheck()).toEqual({ chain_nonce: '41', explained: true });

    // Day 2: idle, explained.
    await everyFifteenMinutes(env(keys), T0 + DAY);
    expect(await homeCheck()).toEqual({ chain_nonce: '41', explained: true });

    // Day 3: the key's nonce moved and the ledger has no row for it: something other than the API signed with it.
    net.nonces.set(HOME, 42);
    const before = email.sent.length;
    await everyFifteenMinutes(env(keys), T0 + 2 * DAY);
    expect(await homeCheck()).toEqual({ chain_nonce: '42', explained: false });
    const alert = email.sent.slice(before).find((m) => /Relayer nonce unexplained/u.test(m.subject));
    expect(alert).toMatchObject({ to: ALIAS });
    expect(alert!.text).toContain(HOME);
  });

  it('with usage capture off the Home key’s nonce is a baseline every day and nothing is emailed; capture on starts from a fresh baseline, then a spend alerts', async () => {
    const quiet = 'ed25519:8hSHprDq2StXwMtNd43wDTXQYsjXcD4MJTXQYsjXcc87';
    const k = [{ pool: 'home' as const, publicKey: quiet }];
    const last = async () => (await db.query<{ chain_nonce: string; explained: boolean; reason: string | null }>('SELECT chain_nonce::text, explained, reason FROM ops.nonce_checks WHERE relayer_pk = $1 ORDER BY checked_at DESC LIMIT 1', [quiet]))[0];
    const nonceMail = () => email.sent.filter((m) => /Relayer nonce unexplained/u.test(m.subject) && m.text.includes(quiet));
    // Capture off (sandbox-dev): Home derives move the nonce and no row is ever written.
    net.nonces.set(quiet, 1_234_567);
    expect((await everyFifteenMinutes(env(k, false), T0 + 5 * DAY))!.nonce).toMatchObject({ checked: 1, baselined: 1, unexplained: 0 });
    expect(await last()).toEqual({ chain_nonce: '1234567', explained: true, reason: 'capture_off' });
    net.nonces.set(quiet, 1_234_568);
    await everyFifteenMinutes(env(k, false), T0 + 6 * DAY);
    expect(await last()).toEqual({ chain_nonce: '1234568', explained: true, reason: 'capture_off' });
    expect(nonceMail()).toEqual([]);
    // Capture turned on: a fresh baseline, whatever moved meanwhile.
    net.nonces.set(quiet, 1_234_570);
    await everyFifteenMinutes(env(k, true), T0 + 7 * DAY);
    expect(await last()).toEqual({ chain_nonce: '1234570', explained: true, reason: 'capture_on' });
    // From then on a nonce with no ledger row is a spend outside the API.
    net.nonces.set(quiet, 1_234_571);
    await everyFifteenMinutes(env(k, true), T0 + 8 * DAY);
    expect(await last()).toEqual({ chain_nonce: '1234571', explained: false, reason: null });
    expect(nonceMail()).toHaveLength(1);
  });

  it('several Home keys don’t take the run: three keys a run, the rest 15 minutes later, the other jobs’ calls untouched (D598)', async () => {
    const many = [POOL_KEYS[0]!, POOL_KEYS[1]!, ...['a', 'b', 'c'].map((x) => ({ pool: 'home' as const, publicKey: `ed25519:manyHome${x}` }))];
    const t = T0 + 20 * DAY;
    const first = (await everyFifteenMinutes(env(many, false), t))!;
    expect(first.calls.nonce_check).toBe(3);
    expect(first.nonce).toMatchObject({ checked: 3, pending: 2 });
    const second = (await everyFifteenMinutes(env(many, false), t + 15 * MIN))!;
    expect(second.calls.nonce_check).toBe(2);
    expect(second.nonce).toMatchObject({ checked: 2, pending: 0 });
    const third = (await everyFifteenMinutes(env(many, false), t + 30 * MIN))!;
    expect(third.calls.nonce_check).toBeUndefined();
    expect(net.keysRead.slice(-5)).toEqual(many.map((k) => k.publicKey));
    // With 2 Home keys: 3, then 1.
    const two = many.slice(0, 4);
    const a = (await everyFifteenMinutes(env(two, false), t + DAY))!;
    const b = (await everyFifteenMinutes(env(two, false), t + DAY + 15 * MIN))!;
    expect([a.calls.nonce_check, b.calls.nonce_check]).toEqual([3, 1]);
  });

  it('an API from before the Home keys were listed: the key isn’t read (nothing fails), which is why 7.4a needed the list', async () => {
    await everyFifteenMinutes(env([POOL_KEYS[0]!, POOL_KEYS[1]!], undefined), T0 + 9 * DAY);
    expect(net.keysRead).toEqual([PK_A, POOL_KEYS[1]!.publicKey]);
  });
});

describe('a worst-case 5-minute tick (D380): pages of blocking notices, a security feed backlog and scopes with pending changes', () => {
  const NOTICES = NOTICE_PAGE + 10;
  const INVITES = 25;
  const EVENTS = 60;
  const ROWS = 120;
  const SCOPES = 40;
  let net: Net;
  let rpc: string[];
  let email: FakeEmail;
  let opens: number;
  const acked = new Set<string>();
  const invitesAcked = new Set<string>();
  const notified = new Set<string>();
  beforeEach(() => {
    net = stubNetwork();
    rpc = [];
    email = new FakeEmail();
    opens = 0;
    vi.spyOn(outbound, 'email').mockReturnValue(email);
    vi.spyOn(opsSource, 'open').mockImplementation(async () => {
      opens++;
      return ops;
    });
  });

  const org = (i: number) => `org_f${i % 20}`;
  const changes = Array.from({ length: NOTICES }, (_, i) => ({
    change: { id: `gc_n${i}`, appId: `app_n${i}`, kind: 'origin_add' as const, origin: `https://n${i}.partner.example`, status: 'pending' as const, proposedByKind: 'hana' as const, proposedBy: 'staff@hana.example', proposedAt: 1 },
    contacts: [`a${i}@partner.example`, `b${i}@partner.example`],
    app: { id: `app_n${i}`, name: `gc_n${i}`, orgId: org(i), scopeId: 's_n', environment: 'live' as const },
  }));
  const invites = Array.from({ length: INVITES }, (_, i) => ({
    kind: 'invite' as const,
    invite: { id: `inv_${i}`, email: `new${i}@partner.example`, orgId: `org_i${i}`, role: 'viewer' as const, createdByKind: 'hana' as const, createdBy: 'staff@hana.example', createdAt: 1, expiresAt: Date.UTC(2040, 0, 1) },
    owners: [{ email: `owner${i}@partner.example` }],
  }));
  const events = Array.from({ length: EVENTS }, (_, i) => ({ id: `se_${i}`, detectedAt: 1, kind: 'drift' as const, orgId: org(i), detail: {} }));
  const appChanges = Array.from({ length: ROWS }, (_, i) => ({ seq: i + 1, at: 1, orgId: org(i), appId: `app_${i}`, kind: 'suspension.set', detail: {}, actorKind: 'hana' as const, actorId: 'staff', requestId: `req_${i}` }));
  const audit = Array.from({ length: ROWS }, (_, i) => ({ seq: i + 1, at: 1, actorKind: 'hana' as const, actorId: 'staff', orgId: org(i), action: 'org.renamed', details: {}, requestId: `req_${i}`, outcome: 'ok' as const }));
  const scopes = Array.from({ length: SCOPES }, (_, i) => ({ scopeId: `s_w${String(i).padStart(2, '0')}`, orgId: `org_w${i}`, environment: 'live' as const, assignedAt: 1 }));
  // Every fifth scope's pending change turns on shared login, so its notice reads the scope's apps (listApps, getApp).
  const sharedOn = (i: number) => i % 5 === 0;

  const env = (over: Partial<Env> = {}) =>
    ({
      ...over,
      ENV_NAME: 'sandbox-test',
      CONSOLE_ORIGIN: 'https://console.test',
      SECURITY_ALIAS: ALIAS,
      EMAIL_FROM: 'Hana <no-reply@hana.example>',
      EMAIL_API_KEY: 're_test_suite_only',
      CANCEL_LINK_KEY: KEY32(1),
      INVITE_LINK_KEY: KEY32(2),
      NEAR_RPC,
      SIGNER_ACCOUNT: SIGNER,
      USAGE_DB: { connectionString: 'postgres://unused' },
      API: recorded(
        {
          pendingNotices: async (c: { limit: number }) => ({ ok: true as const, notices: changes.filter((n) => !acked.has(n.change.id)).slice(0, c.limit) }),
          ackNotice: async (c: { changeId: string }) => {
            acked.add(c.changeId);
            return { ok: true as const, change: changes.find((n) => n.change.id === c.changeId)!.change };
          },
          // D894: the request labels' notice step reads its page every run (none waiting here).
          labelNotices: async () => ({ ok: true as const, notices: [] }),
          // D918: the platform keys' notice step reads its page every run, and the hourly freeze check its mirror list.
          platformKeyNotices: async () => ({ ok: true as const, notices: [] }),
          // D931: the confirmations' notice step reads its page every run there is room for it (none waiting here).
          confirmationNotices: async () => ({ ok: true as const, notices: [] }),
          platformOrgs: async () => ({ ok: true as const, orgs: [] }),
          getSecurityContacts: async (c: { orgId: string }) => ({ ok: true as const, emails: [`sec-${c.orgId}@partner.example`] }),
          securityEvents: async (c: { limit: number }) => ({ ok: true as const, events: events.filter((e) => !notified.has(e.id)).slice(0, c.limit) }),
          markSecurityEventNotified: async (c: { ids: string[] }) => {
            for (const id of c.ids) notified.add(id);
            return { ok: true as const };
          },
          changesSince: async (c: { seq: number; limit: number }) => ({ ok: true as const, changes: appChanges.filter((r) => r.seq > c.seq).slice(0, c.limit) }),
          listScopes: async (c: { cursor?: string; limit: number }) => {
            const after = scopes.filter((s) => !c.cursor || s.scopeId > c.cursor);
            const page = after.slice(0, c.limit);
            return { ok: true as const, scopes: page, ...(after.length > c.limit ? { next: page[page.length - 1]!.scopeId } : {}) };
          },
          listApps: async (c: { orgId: string }) => ({ ok: true as const, apps: scopes.filter((s) => s.orgId === c.orgId).flatMap((s) => [1, 2].map((k) => ({ id: `app_${s.scopeId}_${k}`, name: `App ${k}`, scopeId: s.scopeId }))) }),
          getApp: async (c: { appId: string }) => ({ ok: true as const, app: { id: c.appId, name: c.appId, scopeId: 's', origins: [{ origin: `https://${c.appId}.example`, display: '', idn: false, activeFrom: 1 }] } }),
          neonWake: async (c: unknown) => {
            wakes.push(c as Wake);
            // As the API: the run's record kept for the next run's catch-up decision.
            const rec = (c as Wake).runs?.find((r) => r.key === 'cron.last_run');
            if (rec) lastRecord = { value: rec.value, updatedAt: Date.now() };
            return { ok: true as const, noted: true };
          },
          neonAdminRun: async () => ({ ok: true as const, run: lastRecord }),
        },
        rpc,
        'api',
      ),
      CONSOLE: recorded(
        {
          pendingMemberNotices: async (c: { limit: number }) => ({ ok: true as const, notices: invites.filter((n) => !invitesAcked.has(n.invite.id)).slice(0, c.limit) }),
          listOrgs: async () => ({ ok: true as const, orgs: [] }),
          getOrg: async (c: { orgId: string }) => ({ ok: true as const, org: { id: c.orgId, name: `Org ${c.orgId}`, kind: 'partner' as const, status: 'active' as const, createdAt: 1 }, members: [], invites: [] }),
          ackMemberNotice: async (c: { inviteId: string }) => {
            invitesAcked.add(c.inviteId);
            return { ok: true as const };
          },
          auditSince: async (c: { seq: number; limit: number }) => ({ ok: true as const, rows: audit.filter((r) => r.seq > c.seq).slice(0, c.limit) }),
        },
        rpc,
        'console',
      ),
    }) as unknown as Env;

  async function tick() {
    // Each run in a fresh isolate (the worst case for repeats): nothing remembered from the last one (D401).
    forgetAccepted();
    const before = { rpc: rpc.length, attempts: email.sent.length, scope: net.scope, opens, acked: new Set(acked) };
    const sum = await everyFiveMinutes(env(), Date.UTC(2031, 2, 2, 12, 0));
    const mine = rpc.slice(before.rpc);
    const sent = email.sent.slice(before.attempts);
    const total = mine.length + sent.length + (net.scope - before.scope) + (opens - before.opens);
    expect(total).toBe(RUN_BUDGET - sum.budgetLeft);
    expect(Object.values(sum.calls).reduce((a, b) => a + b, 0)).toBe(total);
    expect(total).toBeLessThanOrEqual(RUN_BUDGET);
    expect(mine.length).toBeLessThanOrEqual(RPC_BUDGET);
    // A blocking notice is never half-sent: each one emailed in this run was acked in this run.
    const emailedNotices = new Set(sent.flatMap((m) => /^\[Journear Passport [^\]]*\] New allowed origin proposed for (gc_n\d+)/u.exec(m.subject)?.[1] ?? []));
    if (sent.length) expect(sent.some((m) => m.subject.startsWith('[Journear Passport '))).toBe(true);
    for (const id of emailedNotices) expect(acked.has(id) && !before.acked.has(id), id).toBe(true);
    return { sum, total, mine, sent };
  }

  it('stays within its 40 calls, blocking notices first and whole; every job drains its backlog over the next runs', async () => {
    for (let i = 0; i < SCOPES; i++) {
      const change = sharedOn(i) ? { SetAllowShared: { allow: true } } : { SetOwners: { owners: [OWNER, { Oidc: { provider: 'google', sub: `new-${i}` } }] } };
      net.scopes.set(scopes[i]!.scopeId, { owners: [OWNER], clients: [], allow_shared: false, pending: [{ id: 1, change, unlock_at_ms: Date.UTC(2031, 2, 3) }], action_nonce: 1, created_at_ms: 1 });
    }
    // The feed's cursors exist (past D344's silent first walk), so every row is emailed.
    await ops.setState(FEED_CURSORS.changes, '0');
    await ops.setState(FEED_CURSORS.audit, '0');

    // The worst case: a full page of change notices (alias and two contacts each: 3 emails and the ack) takes the run;
    // each notice is sent only with room for all its emails and its ack, so the 10th waits whole, and the steps after
    // it find too little for a page and its first unit (they read nothing rather than a page they can't act on).
    const first = await tick();
    expect(first.sum.calls).toEqual({ ops: 1, notices: 1 + 9 * 4 });
    expect(acked.size).toBe(9);
    expect(first.sum.budgetLeft).toBe(2);

    // The next runs carry on from where each job stopped, until every backlog is drained.
    let runs = 1;
    const watched = async () => Number((await db.query<{ n: string }>('SELECT COUNT(*)::text AS n FROM ops.scope_watch WHERE notified_at IS NOT NULL'))[0]!.n);
    const cursor = async (k: string) => Number((await ops.getState([k])).get(k)?.value ?? 0);
    const shares: Record<string, number>[] = [first.sum.calls];
    while (runs < 60) {
      const done = acked.size === NOTICES && invitesAcked.size === INVITES && notified.size === EVENTS && (await cursor(FEED_CURSORS.changes)) === ROWS && (await cursor(FEED_CURSORS.audit)) === ROWS && (await watched()) === SCOPES;
      if (done) break;
      shares.push((await tick()).sum.calls);
      runs++;
    }
    expect(acked.size).toBe(NOTICES);
    expect(invitesAcked.size).toBe(INVITES);
    expect(notified.size).toBe(EVENTS);
    expect(await cursor(FEED_CURSORS.changes)).toBe(ROWS);
    expect(await cursor(FEED_CURSORS.audit)).toBe(ROWS);
    expect(await watched()).toBe(SCOPES);
    expect(runs).toBeLessThan(60);
    // Every job had its share in some run: the feed and the watcher once the notices left room.
    for (const job of ['ops', 'notices', 'feed', 'watcher']) expect(shares.some((s) => (s[job] ?? 0) > 0), job).toBe(true);
    // Each invite's notice and link went out once, each pending scope change once: no message (purpose and recipient)
    // was sent twice, though every run started with an empty memo (as a fresh isolate does; D401).
    for (const n of invites) expect(email.sent.filter((m) => m.to === n.invite.email), n.invite.id).toHaveLength(1);
    expect(new Set(email.sent.map((m) => m.messageKey)).size).toBe(email.sent.length);
  });

  it('OPS_EVERY_MINUTES 15 (D872): the :05 and :10 runs send the notices and never open the ledger; the :15 run opens it once for the feed and the watcher', async () => {
    const at = (m: number) => Date.UTC(2031, 2, 2, 12, m);
    const run = async (m: number, over: Partial<Env>) => {
      forgetAccepted();
      const before = { rpc: rpc.length, sent: email.sent.length, scope: net.scope, opens, wakes: wakes.length };
      const sum = await everyFiveMinutes(env(over), at(m) + 4_000, at(m));
      const total = rpc.length - before.rpc + (email.sent.length - before.sent) + (net.scope - before.scope) + (opens - before.opens);
      expect(total).toBe(RUN_BUDGET - sum.budgetLeft);
      expect(Object.values(sum.calls).reduce((a, b) => a + b, 0)).toBe(total);
      return { sum, opens: opens - before.opens, wakes: wakes.slice(before.wakes), rpcs: rpc.slice(before.rpc) };
    };
    const fifteen = { OPS_EVERY_MINUTES: '15', NEON_PLAN: PLAN } as Partial<Env>;
    // A healthy :00 run first (its record is what the off-quarter runs read).
    expect((await run(0, fifteen)).opens).toBe(0 + 1);
    for (const m of [5, 10]) {
      const r = await run(m, fifteen);
      expect(r.opens, `:${m}`).toBe(0);
      expect(r.wakes, `:${m}`).toEqual([]);
      expect(r.sum.calls.ops, `:${m}`).toBeUndefined();
      expect(r.sum.calls.neon_mark, `:${m}`).toBeUndefined();
      // One call to read the record (D872 after review): no Neon.
      expect(r.sum.calls.ops_check, `:${m}`).toBe(1);
      expect(r.rpcs).toContain('api.neonAdminRun');
      expect(r.sum).toMatchObject({ feed: false, watcher: false });
      // The notices still ran (their page reads).
      expect(r.rpcs).toEqual(expect.arrayContaining(['api.pendingNotices', 'console.pendingMemberNotices']));
    }
    for (const m of [15, 30, 45]) {
      const r = await run(m, fifteen);
      expect(r.sum.calls.ops_check).toBeUndefined();
      expect(r.opens, `:${m}`).toBe(1);
      expect(r.sum).toMatchObject({ feed: true, watcher: true });
      expect(r.sum.calls.ops).toBe(1);
      expect(r.sum.calls.neon_mark).toBe(1);
      expect(r.wakes).toHaveLength(1);
      expect(r.wakes[0]!.runs!.map((x) => x.key)).toEqual(['cron.last_run']);
      expect(JSON.parse(r.wakes[0]!.runs![0]!.value)).toMatchObject({ feed: true, watcher: true, calls: r.sum.calls });
      expect(r.rpcs[r.rpcs.length - 1]).toBe('api.neonWake');
    }
    // After each healthy quarter hour the next runs read the record and don't repeat it.
    for (const m of [50, 55]) expect((await run(m, fifteen)).opens, `:${m}`).toBe(0);
    // The default (no var, or anything but 15): every run opens the ledger, as before; without NEON_PLAN no report.
    for (const over of [{}, { OPS_EVERY_MINUTES: '5' }, { OPS_EVERY_MINUTES: '30' }] as Partial<Env>[]) {
      for (const m of [5, 10]) {
        const r = await run(m, over);
        expect(r.opens, JSON.stringify(over)).toBe(1);
        expect(r.sum).toMatchObject({ feed: true, watcher: true });
        expect(r.wakes).toEqual([]);
        expect(r.sum.calls.neon_mark).toBeUndefined();
      }
    }
    // NEON_PLAN at the default 5: every run reports.
    expect((await run(5, { NEON_PLAN: PLAN } as Partial<Env>)).wakes).toHaveLength(1);
  });

  it('OPS_EVERY_MINUTES 15 (D872 after review): a failed or missing quarter-hour run is caught up once by the next 5-minute run; a healthy one is never repeated', async () => {
    const at = (h: number, m: number) => Date.UTC(2031, 2, 3, h, m);
    const run = async (h: number, m: number) => {
      forgetAccepted();
      const before = { opens, wakes: wakes.length };
      const sum = await everyFiveMinutes(env({ OPS_EVERY_MINUTES: '15', NEON_PLAN: PLAN } as Partial<Env>), at(h, m) + 2_000, at(h, m));
      return { sum, opens: opens - before.opens };
    };
    lastRecord = null;
    // No record at all (the first run after the deploy): the :05 run catches up, then :10 doesn't.
    expect((await run(9, 5)).sum).toMatchObject({ catchUp: true, feed: true, watcher: true });
    expect((await run(9, 10)).opens).toBe(0);
    // The :15 run fails to reach the ledger: it reports feed and watcher false; :20 catches up, once; :25 doesn't.
    const failing = vi.spyOn(opsSource, 'open').mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    expect((await run(9, 15)).sum).toMatchObject({ feed: false, watcher: false });
    failing.mockRestore();
    vi.spyOn(opsSource, 'open').mockImplementation(async () => {
      opens++;
      return ops;
    });
    const caught = await run(9, 20);
    expect(caught.opens).toBe(1);
    expect(caught.sum).toMatchObject({ catchUp: true, feed: true, watcher: true });
    expect((await run(9, 25)).opens).toBe(0);
    // The :30 run never ran (its invocation missed): the stored record is from :20, before the quarter: :35 catches up.
    expect((await run(9, 35)).sum).toMatchObject({ catchUp: true });
    expect((await run(9, 40)).opens).toBe(0);
    // A healthy :45: :50 and :55 read it and do nothing.
    expect((await run(9, 45)).opens).toBe(1);
    for (const m of [50, 55]) expect((await run(9, m)).opens).toBe(0);
    // The API unreadable: no catch-up (the next quarter hour runs as usual).
    lastRecord = null;
    const base = env({ OPS_EVERY_MINUTES: '15', NEON_PLAN: PLAN } as Partial<Env>);
    const broken = { ...base, API: new Proxy(base.API, { get: (t, p) => (p === 'neonAdminRun' ? async () => Promise.reject(new Error('down')) : (t as unknown as Record<string | symbol, unknown>)[p]) }) } as Env;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const before = opens;
    await everyFiveMinutes(broken, at(10, 5), at(10, 5));
    expect(opens).toBe(before);
  });

  it('a job given too little for a page reads nothing and moves no cursor', async () => {
    const b = new Budget(2);
    const e = env();
    const watchBefore = (await ops.getState([WATCH_CURSOR])).get(WATCH_CURSOR)?.value;
    const feedBefore = await ops.getState([FEED_CURSORS.changes]);
    expect(await runWatcher(e, ops, email, b)).toEqual({ scopes: 0, pendingNotified: 0, diffsNotified: 0, failed: 0 });
    expect(await feedChanges(e, ops, email, b)).toMatchObject({ read: 0, emailedGroups: 0 });
    expect(await runChangeNotices(e, email, b)).toEqual({ acked: 0, failed: 0, skipped: 0 });
    expect(rpc).toEqual([]);
    expect(email.sent).toEqual([]);
    expect(b.spent).toBe(0);
    expect((await ops.getState([WATCH_CURSOR])).get(WATCH_CURSOR)?.value).toBe(watchBefore);
    expect((await ops.getState([FEED_CURSORS.changes])).get(FEED_CURSORS.changes)?.value).toBe(feedBefore.get(FEED_CURSORS.changes)?.value);
  });
});
