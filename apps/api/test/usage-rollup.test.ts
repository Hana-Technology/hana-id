// The per-app usage roll-up (D1132, phase 1; src/usage/rollup.ts): the hourly copy of the ledger's per-app counts into
// the hot DB's `app_usage_days` (migration 0054). The ledger is faked (test/usage-ledger.ts `ledger.rollupRows`, as
// `usage.platform_report` answers: counts as text, failures as an object; the function itself is tested on PGlite in
// test-usage/platform-report.test.ts). Covers: what is written and for which apps, idempotence, late events inside the
// open days, finality (days from D+3, months from the 4th), the window, failures (logged by code, never thrown, never
// the connection string), the stale notice once per stretch, and the cron (hourly only, inside the hour's Neon window).
import { ROLLUP_APPS_PER_RUN, ROLLUP_STALE_MS, pilotUsageDaysSql, rollupGroups, rollupWindow } from '@hana-id/console-core';
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eventId } from '../src/changes/guard.ts';
import worker from '../src/index.ts';
import { reportTransport } from '../src/usage/reports.ts';
import { ROLLUP_SQL, checkRollupStale, rollupUsage } from '../src/usage/rollup.ts';
import { chain, newKey, startOfMinuteClock, uid } from './helpers.ts';
import { switchOff, switchOn } from './platform-helpers.ts';
import { ledger, realReportRows } from './usage-ledger.ts';

const H = 3_600_000;
const DAY = 24 * H;
const db = () => env.DB;
afterEach(() => vi.restoreAllMocks());
beforeEach(async () => {
  await db().prepare('DELETE FROM usage_rollup_state').run();
  // Each test's own apps only: the earlier tests' orgs switched off (else they'd fill the run's 40-app slice).
  await db().prepare('UPDATE platform_orgs SET enabled = 0, review_json = NULL WHERE enabled = 1').run();
});

interface App {
  id: string;
  org: string;
  scope: string;
}
/** An app in a new test scope of `org` (a new org by default), platform-made and its org's switch on unless told. */
async function app(o: { org?: string; kind?: 'platform' | 'hana'; switchOn?: boolean } = {}): Promise<App> {
  const org = o.org ?? `org_${uid()}`;
  const scope = `s${uid()}`;
  const id = `app_${uid()}`;
  const now = Date.now();
  await db().prepare("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at) VALUES (?1, ?2, 'test', NULL, ?3, ?3)").bind(scope, org, now).run();
  await db()
    .prepare("INSERT INTO apps (id, name, scope_id, org_id, publishable_key, status, plan, created_by_kind) VALUES (?1, ?1, ?2, ?3, ?4, 'active', 'free', ?5)")
    .bind(id, scope, org, newKey('pk_test_'), o.kind ?? 'platform')
    .run();
  if (o.switchOn !== false) await switchOn(org);
  return { id, org, scope };
}

type Source = Record<string, unknown>;
/** A ledger row as `usage.platform_report` answers it through pg (bigint counts as text, jsonb as an object). */
const src = (a: App, period: string, o: Partial<Record<string, unknown>> = {}): Source => ({
  org_id: a.org,
  period,
  app_id: a.id,
  sign_ins: '3',
  wallet_opens: '2',
  unlocks: '1',
  sign_outs: '0',
  new_users: '1',
  active_users: '2',
  identity_tokens: '4',
  rejected: '1',
  errors: '0',
  failures: { rate_limited: 1 },
  ...o,
});
/** The fake ledger answers `rows` as the function would: only each group's org's apps, only inside the window. */
function ledgerHas(rows: Source[]): void {
  ledger.rollupRows = (params) => {
    const groups = JSON.parse(String(params[0])) as { org: string; apps: string[] }[];
    const [dayFrom, monthFrom, to] = params.slice(1) as string[];
    return rows.filter((r) => {
      const p = String(r.period);
      const inWindow = p.length === 10 ? p >= dayFrom! && p <= to! : p >= monthFrom!.slice(0, 7) && p <= to!.slice(0, 7);
      return inWindow && groups.some((g) => g.org === r.org_id && g.apps.includes(String(r.app_id)));
    });
  };
}
const stored = async (a: App) =>
  (await db().prepare('SELECT period, org_id, scope_id, sign_ins, wallet_opens, unlocks, sign_outs, new_users, active_users, identity_tokens, rejected, errors, failures_json, computed_at, final FROM app_usage_days WHERE app_id = ?1 ORDER BY period').bind(a.id).all<Record<string, unknown>>()).results;
const state = () => db().prepare('SELECT ok_at, failing_since, last_code FROM usage_rollup_state WHERE id = 1').first();
const staleEvents = async () => (await db().prepare("SELECT id, detected_at, detail_json FROM security_events WHERE kind = 'usage_rollup_stale' ORDER BY detected_at").all<{ id: string; detected_at: number; detail_json: string }>()).results;

/** Structured log lines (and the raw text) written while `fn` ran. */
async function logged<T>(fn: () => Promise<T>): Promise<{ value: T; lines: Record<string, unknown>[]; raw: string }> {
  const raw: string[] = [];
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void raw.push(a.map(String).join(' ')));
  const value = await fn();
  return { value, lines: raw.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l) as Record<string, unknown>), raw: raw.join('\n') };
}

describe('rollupUsage: what it writes', () => {
  it('copies each platform app’s day and month rows with its org and scope; a second run over the same ledger writes nothing', async () => {
    const a = await app();
    const b = await app({ org: a.org });
    const now = Date.UTC(2031, 4, 20, 10, 0);
    ledgerHas([src(a, '2031-05-19'), src(a, '2031-05-20', { sign_ins: '7', failures: { bad_request: 2, rate_limited: 1 } }), src(a, '2031-05'), src(b, '2031-05-20', { new_users: '0' })]);
    const { value, lines } = await logged(() => rollupUsage(env, now));
    expect(value).toMatchObject({ rows: 4, written: 4 });
    const rows = await stored(a);
    expect(rows.map((r) => [r.period, r.sign_ins, r.failures_json, r.final])).toEqual([
      ['2031-05', 3, '{"rate_limited":1}', 0],
      ['2031-05-19', 3, '{"rate_limited":1}', 0],
      ['2031-05-20', 7, '{"bad_request":2,"rate_limited":1}', 0],
    ]);
    expect(rows[0]).toEqual({ period: '2031-05', org_id: a.org, scope_id: a.scope, sign_ins: 3, wallet_opens: 2, unlocks: 1, sign_outs: 0, new_users: 1, active_users: 2, identity_tokens: 4, rejected: 1, errors: 0, failures_json: '{"rate_limited":1}', computed_at: now, final: 0 });
    expect((await stored(b)).map((r) => [r.period, r.new_users])).toEqual([['2031-05-20', 0]]);
    expect(lines.find((l) => l.event === 'usage_rollup')).toMatchObject({ outcome: 'ok', rollup: { rows: 4, written: 4 } });
    expect(await state()).toEqual({ ok_at: now, failing_since: null, last_code: null });
    // Again: the same figures, nothing written, computed_at kept.
    expect(await rollupUsage(env, now + H)).toMatchObject({ rows: 4, written: 0 });
    expect(await stored(a)).toEqual(rows);
    expect(await state()).toMatchObject({ ok_at: now + H });
  });

  it('a late event inside the open days updates its day and the month; only those rows', async () => {
    const a = await app();
    const now = Date.UTC(2031, 4, 20, 10, 0);
    ledgerHas([src(a, '2031-05-18'), src(a, '2031-05-19'), src(a, '2031-05')]);
    await rollupUsage(env, now);
    ledgerHas([src(a, '2031-05-18', { errors: '1', failures: { rate_limited: 1, internal: 1 } }), src(a, '2031-05-19'), src(a, '2031-05', { errors: '1' })]);
    expect(await rollupUsage(env, now + 2 * H)).toMatchObject({ written: 2 });
    expect((await stored(a)).map((r) => [r.period, r.errors, r.computed_at])).toEqual([
      ['2031-05', 1, now + 2 * H],
      ['2031-05-18', 1, now + 2 * H],
      ['2031-05-19', 0, now],
    ]);
  });

  it('writes nothing for a deleted app, one Hana made, one of an org whose switch is off, or a row naming another org', async () => {
    const live = await app();
    const deleted = await app();
    const hanaMade = await app({ kind: 'hana' });
    const off = await app();
    await switchOff(off.org);
    const now = Date.UTC(2031, 4, 20, 10, 0);
    await db().prepare('UPDATE apps SET deleted_at = ?2 WHERE id = ?1').bind(deleted.id, Date.now()).run();
    ledgerHas([live, deleted, hanaMade, off].map((x) => src(x, '2031-05-20')));
    await rollupUsage(env, now);
    expect(ledger.rollupCalls.flatMap((c) => (JSON.parse(String(c.params[0])) as { apps: string[] }[]).flatMap((g) => g.apps))).not.toEqual(expect.arrayContaining([deleted.id]));
    for (const x of [deleted, hanaMade, off]) expect(await stored(x), x.id).toEqual([]);
    expect(await stored(live)).toHaveLength(1);
    // A ledger answering a row for an app under another org (the function never does): the D1 statement's join
    // refuses it.
    const other = await app();
    ledger.rollupRows = () => [src(live, '2031-05-20', { org_id: other.org, sign_ins: '99' }), src({ ...other, org: live.org }, '2031-05-20')];
    expect(await rollupUsage(env, now + H)).toMatchObject({ written: 0 });
    expect((await stored(live))[0]).toMatchObject({ sign_ins: 3 });
    expect(await stored(other)).toEqual([]);
  });

  it('caps the failures to the 30 largest codes, the rest under `other`', async () => {
    const a = await app();
    const failures = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`code_${String(i).padStart(2, '0')}`, 100 - i]));
    ledgerHas([src(a, '2031-05-20', { failures })]);
    await rollupUsage(env, Date.UTC(2031, 4, 20, 10, 0));
    const kept = JSON.parse(String((await stored(a))[0]!.failures_json)) as Record<string, number>;
    expect(Object.keys(kept)).toHaveLength(31);
    expect(kept.other).toBe(Array.from({ length: 10 }, (_, i) => 100 - 30 - i).reduce((s, n) => s + n, 0));
    expect(kept.code_00).toBe(100);
    expect(kept.code_30).toBeUndefined();
  });
});

describe('rollupUsage: finality', () => {
  it('a day is final from D+3 and never changes after; a row the run no longer reads is marked final', async () => {
    const a = await app();
    const t = Date.UTC(2031, 4, 20, 0, 0);
    ledgerHas([src(a, '2031-05-16'), src(a, '2031-05-17'), src(a, '2031-05-18'), src(a, '2031-05-19'), src(a, '2031-05-20')]);
    await rollupUsage(env, t);
    // 16th: outside the window (today − 3 is the 17th). 17th: in it and final. The rest open.
    expect((await stored(a)).map((r) => [r.period, r.final])).toEqual([
      ['2031-05-17', 1],
      ['2031-05-18', 0],
      ['2031-05-19', 0],
      ['2031-05-20', 0],
    ]);
    // A day later the ledger has a late event on every day: the 17th stays (final), the 18th is written once more and
    // becomes final in the same statement, the 19th and 20th are updated.
    ledgerHas([src(a, '2031-05-17', { sign_ins: '9' }), src(a, '2031-05-18', { sign_ins: '9' }), src(a, '2031-05-19', { sign_ins: '9' }), src(a, '2031-05-20', { sign_ins: '9' })]);
    expect(await rollupUsage(env, t + DAY)).toMatchObject({ written: 3 });
    expect((await stored(a)).map((r) => [r.period, r.sign_ins, r.final])).toEqual([
      ['2031-05-17', 3, 1],
      ['2031-05-18', 9, 1],
      ['2031-05-19', 9, 0],
      ['2031-05-20', 9, 0],
    ]);
    // The ledger down for four days: the first good run after it reads back from the last good run's window, so the
    // late figures of the 19th and 20th (closed meanwhile) are copied before they are made final.
    ledger.rollupRows = () => {
      throw new Error('Connection terminated unexpectedly');
    };
    for (let h = 1; h < 96; h += 24) await rollupUsage(env, t + DAY + h * H);
    ledgerHas([src(a, '2031-05-19', { sign_ins: '11' }), src(a, '2031-05-20', { sign_ins: '12' }), src(a, '2031-05-24')]);
    ledger.rollupCalls = [];
    expect(await rollupUsage(env, t + 5 * DAY)).toMatchObject({ written: 3 });
    expect(ledger.rollupCalls[0]!.params.slice(1)).toEqual(['2031-05-18', '2031-05-01', '2031-05-25']);
    expect((await stored(a)).map((r) => [r.period, r.sign_ins, r.final])).toEqual([
      ['2031-05-17', 3, 1],
      ['2031-05-18', 9, 1],
      ['2031-05-19', 11, 1],
      ['2031-05-20', 12, 1],
      ['2031-05-24', 3, 0],
    ]);
  });

  it('after an outage of more than 7 days the run reads 7 days back; older open rows stay open for the backfill', async () => {
    const a = await app();
    const t = Date.UTC(2031, 7, 10, 0, 0);
    ledgerHas([src(a, '2031-08-09'), src(a, '2031-08-10')]);
    await rollupUsage(env, t);
    ledgerHas([src(a, '2031-08-10', { sign_ins: '8' })]);
    ledger.rollupCalls = [];
    expect(await rollupUsage(env, t + 40 * DAY)).toMatchObject({ written: 0 });
    expect(ledger.rollupCalls[0]!.params.slice(1)).toEqual(['2031-09-09', '2031-09-01', '2031-09-19']);
    expect((await stored(a)).map((r) => [r.period, r.sign_ins, r.final])).toEqual([
      ['2031-08-09', 3, 0],
      ['2031-08-10', 3, 0],
    ]);
    expect(rollupWindow(t + 40 * DAY, t)).toEqual({ dayFrom: '2031-09-09', monthFrom: '2031-09-01', to: '2031-09-19' });
  });

  it('a month is open through the 3rd of the next, final from the 4th, and not read after it', async () => {
    const a = await app();
    ledgerHas([src(a, '2031-05'), src(a, '2031-06')]);
    await rollupUsage(env, Date.UTC(2031, 5, 3, 23, 0));
    expect((await stored(a)).map((r) => [r.period, r.final])).toEqual([
      ['2031-05', 0],
      ['2031-06', 0],
    ]);
    ledgerHas([src(a, '2031-05', { unlocks: '5' }), src(a, '2031-06', { unlocks: '5' })]);
    await rollupUsage(env, Date.UTC(2031, 5, 4, 0, 0));
    expect((await stored(a)).map((r) => [r.period, r.unlocks, r.final])).toEqual([
      ['2031-05', 5, 1],
      ['2031-06', 5, 0],
    ]);
    ledgerHas([src(a, '2031-05', { unlocks: '6' }), src(a, '2031-06', { unlocks: '6' })]);
    await rollupUsage(env, Date.UTC(2031, 5, 5, 0, 0));
    expect((await stored(a)).map((r) => [r.period, r.unlocks, r.final])).toEqual([
      ['2031-05', 5, 1],
      ['2031-06', 6, 0],
    ]);
  });
});

describe('rollupUsage: the ledger call', () => {
  it('asks once for every org, days today − 3 to today and the current month (with the previous one through the 4th)', async () => {
    const a = await app();
    ledger.rollupCalls = [];
    // Each run as the first (no good run before it: the catch-up is tested above).
    for (const at of [Date.UTC(2031, 0, 2, 10, 0), Date.UTC(2031, 0, 4, 23, 0), Date.UTC(2031, 0, 5, 0, 0)]) {
      await db().prepare('DELETE FROM usage_rollup_state').run();
      await rollupUsage(env, at);
    }
    const firsts = ledger.rollupCalls.filter((c) => (JSON.parse(String(c.params[0])) as { org: string }[]).some((g) => g.org === a.org));
    expect(firsts.map((c) => c.params.slice(1))).toEqual([
      ['2030-12-30', '2030-12-01', '2031-01-02'],
      ['2031-01-01', '2030-12-01', '2031-01-04'],
      ['2031-01-02', '2031-01-01', '2031-01-05'],
    ]);
    expect(firsts.every((c) => c.sql === ROLLUP_SQL)).toBe(true);
    expect(rollupWindow(Date.UTC(2031, 0, 5, 0, 0))).toEqual({ dayFrom: '2031-01-02', monthFrom: '2031-01-01', to: '2031-01-05' });
  });

  it('groups at most 100 apps of one org; reads at most 40 apps a run, in one statement, each slice in its hour', async () => {
    const apps = [...Array.from({ length: 150 }, (_, i) => ({ id: `app_a${i}`, org_id: 'org_a' })), { id: 'app_b', org_id: 'org_b' }];
    expect(rollupGroups(apps).map((g) => [g.org, g.apps.length])).toEqual([
      ['org_a', 100],
      ['org_a', 50],
      ['org_b', 1],
    ]);
    const mine: App[] = [];
    for (let i = 0; i < ROLLUP_APPS_PER_RUN + 5; i++) mine.push(await app());
    ledgerHas(mine.map((x) => src(x, '2031-05-20')));
    const h = Date.UTC(2031, 4, 20, 10, 0);
    const read: string[] = [];
    for (const at of [h, h + H]) {
      ledger.rollupCalls = [];
      expect(await rollupUsage(env, at)).toMatchObject({ slices: 2 });
      expect(ledger.rollupCalls).toHaveLength(1);
      const ids = (JSON.parse(String(ledger.rollupCalls[0]!.params[0])) as { apps: string[] }[]).flatMap((g) => g.apps);
      expect(ids.length).toBeLessThanOrEqual(ROLLUP_APPS_PER_RUN);
      read.push(...ids);
    }
    expect(read.sort()).toEqual(mine.map((x) => x.id).sort());
    for (const x of mine) expect(await stored(x), x.id).toHaveLength(1);
  });

  it('holds nothing about a person: the ledger statement names apps and orgs, and the table has no column for anyone', async () => {
    await app();
    ledger.rollupCalls = [];
    await rollupUsage(env, Date.UTC(2031, 4, 20, 10, 0));
    for (const c of ledger.rollupCalls) expect(JSON.parse(String(c.params[0]))).toEqual(expect.arrayContaining([expect.objectContaining({ org: expect.stringMatching(/^org_/u) })]));
    const cols = (await db().prepare("SELECT name FROM pragma_table_info('app_usage_days')").all<{ name: string }>()).results.map((r) => r.name);
    expect(cols.filter((c) => /uid|user_id|sub|email|token|key|address|ip/u.test(c) && c !== 'identity_tokens')).toEqual([]);
  });
});

describe('rollupUsage: the real-money pilot’s signatures (D1158, phase 4)', () => {
  const ADDRESS = { evm: `0x${'ab'.repeat(20)}`, stellar: `G${'A'.repeat(55)}` } as const;
  const NETWORK = { evm: '8453', stellar: 'pubnet' } as const;
  /** One `mainnet_signature` row as POST /v1/mainnet-demo/events writes it: a user, an address and a value, each never counted. */
  async function signed(a: App, chainName: 'evm' | 'stellar', at: number, usdMicros = 4_900_000, kind = 'mainnet_signature'): Promise<void> {
    await db()
      .prepare('INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)')
      .bind(kind, a.id, a.scope, `hu_${'u'.repeat(26)}`, chainName, NETWORK[chainName], ADDRESS[chainName], usdMicros, `req_${uid()}`, at)
      .run();
  }
  const pilot = async (a: App) =>
    (await db().prepare('SELECT period, pilot_json, sign_ins, final FROM app_usage_days WHERE app_id = ?1 ORDER BY period').bind(a.id).all<{ period: string; pilot_json: string; sign_ins: number; final: number }>()).results;
  const now = Date.UTC(2031, 4, 20, 10, 0);
  const at = (day: number, hour = 12) => Date.UTC(2031, 4, day, hour, 0);

  it('counts each app’s signatures per day and month by chain (every chain a signature can carry); never the amount; a second run writes nothing', async () => {
    const a = await app();
    ledgerHas([src(a, '2031-05-19'), src(a, '2031-05')]);
    await signed(a, 'evm', at(19), 1);
    await signed(a, 'evm', at(19, 23), 4_999_999);
    await signed(a, 'stellar', at(19, 0));
    await signed(a, 'stellar', at(20, 9));
    const out = await rollupUsage(env, now);
    expect(out).toMatchObject({ rows: 2, pilot: 3 });
    expect(await pilot(a)).toEqual([
      { period: '2031-05', pilot_json: '{"evm":2,"stellar":2}', sign_ins: 3, final: 0 },
      { period: '2031-05-19', pilot_json: '{"evm":2,"stellar":1}', sign_ins: 3, final: 0 },
      // A day with signatures and no ledger row: zeros for the ledger's counts.
      { period: '2031-05-20', pilot_json: '{"stellar":1}', sign_ins: 0, final: 0 },
    ]);
    expect(await rollupUsage(env, now + H)).toMatchObject({ written: 0, pilot: 0 });
    // A late signature updates its day and the month only.
    await signed(a, 'evm', at(20, 9));
    expect(await rollupUsage(env, now + 2 * H)).toMatchObject({ pilot: 2 });
    expect((await pilot(a)).map((r) => [r.period, r.pilot_json])).toEqual([
      ['2031-05', '{"evm":3,"stellar":2}'],
      ['2031-05-19', '{"evm":2,"stellar":1}'],
      ['2031-05-20', '{"evm":1,"stellar":1}'],
    ]);
  });

  it('empty days: a day with no signature has no pilot row (and a ledger row reads {}); a key export, an event outside the window and another app’s never count', async () => {
    const a = await app();
    const b = await app({ org: a.org });
    ledgerHas([src(a, '2031-05-18')]);
    await signed(a, 'evm', at(16));
    await signed(a, 'evm', at(21, 0));
    await db()
      .prepare("INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES ('key_exported', ?1, ?2, ?3, 'evm', NULL, NULL, NULL, 'req_x', ?4)")
      .bind(a.id, a.scope, `hu_${'u'.repeat(26)}`, at(19))
      .run();
    await signed(b, 'stellar', at(19));
    await rollupUsage(env, now);
    // The 16th is outside the days (today − 3 is the 17th) but inside the month; the 21st is after today.
    expect((await pilot(a)).map((r) => [r.period, r.pilot_json])).toEqual([
      ['2031-05', '{"evm":1}'],
      ['2031-05-18', '{}'],
    ]);
    expect((await pilot(b)).map((r) => [r.period, r.pilot_json])).toEqual([
      ['2031-05', '{"stellar":1}'],
      ['2031-05-19', '{"stellar":1}'],
    ]);
  });

  it('other orgs’ apps, a deleted app, a Hana-made app and an org switched off get no pilot row; another org’s app named in the run never adds to this one', async () => {
    const live = await app();
    const deleted = await app();
    const hanaMade = await app({ kind: 'hana' });
    const off = await app();
    await switchOff(off.org);
    ledgerHas([]);
    for (const x of [live, deleted, hanaMade, off]) await signed(x, 'evm', at(20, 1));
    await db().prepare('UPDATE apps SET deleted_at = ?2 WHERE id = ?1').bind(deleted.id, Date.now()).run();
    await rollupUsage(env, now);
    for (const x of [deleted, hanaMade, off]) expect(await pilot(x), x.id).toEqual([]);
    expect((await pilot(live)).map((r) => [r.period, r.pilot_json])).toEqual([
      ['2031-05', '{"evm":1}'],
      ['2031-05-20', '{"evm":1}'],
    ]);
    // Rows keep their own org and scope: a pilot row is the app's, never another org's.
    expect(await db().prepare('SELECT DISTINCT org_id, scope_id FROM app_usage_days WHERE app_id = ?1').bind(live.id).all()).toMatchObject({ results: [{ org_id: live.org, scope_id: live.scope }] });
  });

  it('finality: a final row keeps its count (an erased person’s signatures stay in it); an open row recounted after an erasure drops them', async () => {
    const a = await app();
    ledgerHas([]);
    await signed(a, 'evm', at(17));
    await signed(a, 'evm', at(19));
    await rollupUsage(env, now);
    expect((await pilot(a)).map((r) => [r.period, r.pilot_json, r.final])).toEqual([
      ['2031-05', '{"evm":2}', 0],
      ['2031-05-17', '{"evm":1}', 1],
      ['2031-05-19', '{"evm":1}', 0],
    ]);
    // uid-erase removes the person's user_events rows.
    await db().prepare('DELETE FROM user_events WHERE app_id = ?1').bind(a.id).run();
    expect(await rollupUsage(env, now + H)).toMatchObject({ pilot: 2 });
    expect((await pilot(a)).map((r) => [r.period, r.pilot_json, r.final])).toEqual([
      ['2031-05', '{}', 0],
      ['2031-05-17', '{"evm":1}', 1],
      ['2031-05-19', '{}', 0],
    ]);
  });

  it('the statement reads an event’s app, chain and time only: never its address, user, network, value or request id', () => {
    const sql = pilotUsageDaysSql('?1', '?2', '?3', '?4', '?5', '?6');
    for (const bad of ['address', 'user_id', 'network', 'usd_micros', 'request_id']) expect(sql).not.toContain(bad);
    expect(sql).toContain("e.kind = 'mainnet_signature'");
  });
});

describe('rollupUsage: failures', () => {
  it('without USAGE_DB it does nothing', async () => {
    await app();
    ledger.rollupCalls = [];
    expect(await rollupUsage({ ...env, USAGE_DB: undefined }, Date.UTC(2031, 4, 20, 10, 0))).toBe('off');
    expect(ledger.rollupCalls).toEqual([]);
    expect(await state()).toBeNull();
  });

  it('a refusing server: logged as `connection`, never the connection string or its password; nothing written; never thrown', async () => {
    const a = await app();
    reportTransport.rows = realReportRows;
    const refusing = { ...env, USAGE_DB: { connectionString: 'postgresql://usage_writer:fake-pw-refused@127.0.0.1:9/usage' } as unknown as Hyperdrive };
    const now = Date.UTC(2031, 4, 20, 10, 0);
    const { value, lines, raw } = await logged(() => rollupUsage(refusing, now));
    expect(value).toBeNull();
    expect(lines.map((l) => [l.event, l.code])).toEqual([['usage_rollup_failed', 'connection']]);
    expect(raw).not.toMatch(/fake-pw-refused|127\.0\.0\.1|usage_writer|postgresql:/u);
    expect(await stored(a)).toEqual([]);
    expect(await state()).toEqual({ ok_at: null, failing_since: now, last_code: 'connection' });
  });

  it('a ledger error by its SQLSTATE; a row out of shape as `bad_row`, writing none of the run’s rows', async () => {
    const a = await app();
    const { DatabaseError } = (await import('pg')).default;
    ledger.rollupRows = () => {
      throw Object.assign(new DatabaseError('function usage.platform_report does not exist', 0, 'error'), { code: '42883' });
    };
    expect((await logged(() => rollupUsage(env, Date.UTC(2031, 4, 20, 10, 0)))).lines.map((l) => l.code)).toEqual(['pg_42883']);
    ledgerHas([src(a, '2031-05-20'), src(a, '2031-05-19', { sign_ins: '-1' })]);
    expect((await logged(() => rollupUsage(env, Date.UTC(2031, 4, 20, 11, 0)))).lines.map((l) => l.code)).toEqual(['bad_row']);
    expect(await stored(a)).toEqual([]);
    expect(await state()).toMatchObject({ last_code: 'bad_row', failing_since: Date.UTC(2031, 4, 20, 10, 0) });
  });

  it('raises one `usage_rollup_stale` event once no run has been good for 6 hours; a good run ends the stretch; the next stretch raises its own', async () => {
    await app();
    await db().prepare("DELETE FROM security_events WHERE kind = 'usage_rollup_stale'").run();
    const t = Date.UTC(2031, 4, 20, 0, 0);
    ledgerHas([]);
    await rollupUsage(env, t);
    const fail = () => {
      ledger.rollupRows = () => {
        throw new Error('Connection terminated unexpectedly');
      };
    };
    fail();
    for (const h of [1, 2, 5]) await rollupUsage(env, t + h * H);
    expect(await staleEvents()).toEqual([]);
    const { lines } = await logged(() => rollupUsage(env, t + ROLLUP_STALE_MS));
    expect(lines.map((l) => [l.event, l.code])).toEqual([
      ['usage_rollup_failed', 'connection'],
      ['usage_rollup_stale', 'connection'],
    ]);
    await rollupUsage(env, t + 7 * H);
    const first = await staleEvents();
    expect(first).toHaveLength(1);
    expect(first[0]!.id).toBe(await eventId('usage_rollup_stale', String(t)));
    expect(JSON.parse(first[0]!.detail_json)).toEqual({ lastOkAt: t, failingSince: t + H, hours: 6, code: 'connection' });
    // A good run ends it.
    ledgerHas([]);
    await rollupUsage(env, t + 8 * H);
    expect(await state()).toEqual({ ok_at: t + 8 * H, failing_since: null, last_code: null });
    fail();
    await rollupUsage(env, t + 9 * H);
    await rollupUsage(env, t + 13 * H);
    expect(await staleEvents()).toHaveLength(1);
    await rollupUsage(env, t + 14 * H);
    expect(await staleEvents()).toHaveLength(2);
  });

  it('an env that never had a good run counts from its first failure', async () => {
    await app();
    await db().prepare("DELETE FROM security_events WHERE kind = 'usage_rollup_stale'").run();
    ledger.rollupRows = () => {
      throw new Error('Connection terminated unexpectedly');
    };
    const t = Date.UTC(2031, 6, 1, 0, 0);
    await rollupUsage(env, t);
    await rollupUsage(env, t + 5 * H);
    expect(await staleEvents()).toEqual([]);
    await rollupUsage(env, t + 6 * H);
    expect((await staleEvents()).map((e) => JSON.parse(e.detail_json) as unknown)).toEqual([{ lastOkAt: null, failingSince: t, hours: 6, code: 'connection' }]);
  });
});

describe('rollupUsage: SQLSTATEs with capitals, and a state write that fails', () => {
  const pgError = async (code: string) => {
    const { DatabaseError } = (await import('pg')).default;
    return Object.assign(new DatabaseError('server said no', 0, 'error'), { code });
  };

  for (const sqlstate of ['57P01', 'XX000']) {
    it(`pg_${sqlstate}: logged as sent, stored lower case, and the stale notice still comes after 6 hours`, async () => {
      await app();
      await db().prepare("DELETE FROM security_events WHERE kind = 'usage_rollup_stale'").run();
      const t = Date.UTC(2031, 9, 1, 0, 0);
      ledgerHas([]);
      await rollupUsage(env, t);
      const err = await pgError(sqlstate);
      ledger.rollupRows = () => {
        throw err;
      };
      const first = await logged(() => rollupUsage(env, t + H));
      expect(first.lines.map((l) => [l.event, l.code])).toEqual([['usage_rollup_failed', `pg_${sqlstate}`]]);
      expect(await state()).toEqual({ ok_at: t, failing_since: t + H, last_code: `pg_${sqlstate.toLowerCase()}` });
      const late = await logged(() => rollupUsage(env, t + 6 * H));
      expect(late.lines.map((l) => [l.event, l.code])).toEqual([
        ['usage_rollup_failed', `pg_${sqlstate}`],
        ['usage_rollup_stale', `pg_${sqlstate}`],
      ]);
      expect((await staleEvents()).map((e) => JSON.parse(e.detail_json) as unknown)).toEqual([{ lastOkAt: t, failingSince: t + H, hours: 6, code: `pg_${sqlstate}` }]);
    });
  }

  it('a state write the database refuses still raises the notice, from the state as it stands', async () => {
    await app();
    await db().prepare("DELETE FROM security_events WHERE kind = 'usage_rollup_stale'").run();
    const t = Date.UTC(2031, 9, 2, 0, 0);
    ledgerHas([]);
    await rollupUsage(env, t);
    await db().prepare("CREATE TRIGGER usage_rollup_state_test_refuse BEFORE UPDATE ON usage_rollup_state BEGIN SELECT RAISE(ABORT, 'refused for the test'); END").run();
    try {
      ledger.rollupRows = () => {
        throw new Error('Connection terminated unexpectedly');
      };
      const { lines } = await logged(() => rollupUsage(env, t + 7 * H));
      expect(lines.map((l) => [l.event, l.code])).toEqual([
        ['usage_rollup_failed', 'connection'],
        ['usage_rollup_failed', 'state_unwritten'],
        ['usage_rollup_stale', 'connection'],
      ]);
      expect(await staleEvents()).toHaveLength(1);
    } finally {
      await db().prepare('DROP TRIGGER usage_rollup_state_test_refuse').run();
    }
  });
});

describe('rollupUsage: an org switched off, then on again', () => {
  it('off on the 10th at 12:00, on the 13th at 01:00: its open rows wait (never frozen partial), and are recomputed on its return', async () => {
    const a = await app();
    const b = await app();
    ledgerHas([src(a, '2031-12-10', { sign_ins: '1' }), src(b, '2031-12-10')]);
    await rollupUsage(env, Date.UTC(2031, 11, 10, 11, 0));
    await switchOff(a.org);
    // The ledger keeps counting a's sign-ins (the switch is the platform API's, not the app's).
    ledgerHas([src(a, '2031-12-10', { sign_ins: '5' }), src(a, '2031-12-11', { sign_ins: '2' }), src(a, '2031-12-12', { sign_ins: '3' }), src(b, '2031-12-10'), src(b, '2031-12-11'), src(b, '2031-12-12'), src(b, '2031-12-13')]);
    for (const at of [Date.UTC(2031, 11, 11, 0, 0), Date.UTC(2031, 11, 12, 0, 0), Date.UTC(2031, 11, 13, 0, 0)]) await rollupUsage(env, at);
    // At 00:00 on the 13th the 10th is due: b's is final, a's (not read) stays open with its partial figure.
    expect((await stored(b)).find((r) => r.period === '2031-12-10')).toMatchObject({ final: 1 });
    expect((await stored(a)).map((r) => [r.period, r.sign_ins, r.final])).toEqual([['2031-12-10', 1, 0]]);
    await switchOn(a.org);
    await rollupUsage(env, Date.UTC(2031, 11, 13, 1, 0));
    // Back on: the 10th is in the window (today − 3), recomputed and final in the same write; the 11th and 12th, which
    // the run never read while off, are filled now.
    expect((await stored(a)).map((r) => [r.period, r.sign_ins, r.final])).toEqual([
      ['2031-12-10', 5, 1],
      ['2031-12-11', 2, 0],
      ['2031-12-12', 3, 0],
    ]);
  });

  it('off across the 4th: the previous month’s row stays open (not frozen partial) and is left for the backfill', async () => {
    const a = await app();
    const b = await app();
    ledgerHas([src(a, '2031-11', { sign_ins: '1' }), src(a, '2031-12'), src(b, '2031-11'), src(b, '2031-12')]);
    await rollupUsage(env, Date.UTC(2031, 11, 3, 11, 0));
    await switchOff(a.org);
    ledgerHas([src(a, '2031-11', { sign_ins: '4' }), src(a, '2031-12', { sign_ins: '6' }), src(b, '2031-11'), src(b, '2031-12')]);
    for (const at of [Date.UTC(2031, 11, 4, 0, 0), Date.UTC(2031, 11, 5, 0, 0)]) await rollupUsage(env, at);
    expect((await stored(b)).find((r) => r.period === '2031-11')).toMatchObject({ final: 1 });
    await switchOn(a.org);
    await rollupUsage(env, Date.UTC(2031, 11, 6, 1, 0));
    // November is no longer in the window (after the 4th): a's row stays open with its partial figure, never final.
    expect((await stored(a)).map((r) => [r.period, r.sign_ins, r.final])).toEqual([
      ['2031-11', 1, 0],
      ['2031-12', 6, 0],
    ]);
  });
});

describe('checkRollupStale (the :15 check)', () => {
  const put = (o: { ok_at: number | null; created_at: number; failing_since?: number | null; last_code?: string | null }) =>
    db()
      .prepare('INSERT INTO usage_rollup_state (id, ok_at, failing_since, last_code, created_at, updated_at) VALUES (1, ?1, ?2, ?3, ?4, ?4)')
      .bind(o.ok_at, o.failing_since ?? null, o.last_code ?? null, o.created_at)
      .run();
  beforeEach(async () => {
    await db().prepare("DELETE FROM security_events WHERE kind = 'usage_rollup_stale'").run();
  });

  it('raises the notice when the last good run is 6 hours old though no run failed (the job not running), once a stretch', async () => {
    const t = Date.UTC(2031, 10, 1, 0, 0);
    await put({ ok_at: t, created_at: 1 });
    expect(await checkRollupStale(env, t + 5 * H)).toBe(false);
    const { value, lines } = await logged(() => checkRollupStale(env, t + 6 * H));
    expect(value).toBe(true);
    expect(lines.map((l) => [l.event, l.code])).toEqual([['usage_rollup_stale', 'not_run']]);
    expect(await checkRollupStale(env, t + 7 * H)).toBe(false);
    const ev = await staleEvents();
    expect(ev.map((e) => e.id)).toEqual([await eventId('usage_rollup_stale', String(t))]);
    expect(JSON.parse(ev[0]!.detail_json)).toEqual({ lastOkAt: t, failingSince: null, hours: 6, code: 'not_run' });
    // A failing run in the same stretch adds no second event.
    ledger.rollupRows = () => {
      throw new Error('Connection terminated unexpectedly');
    };
    await app();
    await rollupUsage(env, t + 8 * H);
    expect(await staleEvents()).toHaveLength(1);
  });

  it('a job that never had a good run counts from the migration’s row; nothing without USAGE_DB or a state row', async () => {
    const t = Date.UTC(2031, 10, 2, 0, 0);
    expect(await checkRollupStale(env, t)).toBe(false);
    await put({ ok_at: null, created_at: t - 6 * H, failing_since: t - H, last_code: 'pg_42883' });
    expect(await checkRollupStale({ ...env, USAGE_DB: undefined }, t)).toBe(false);
    expect(await checkRollupStale(env, t)).toBe(true);
    expect(JSON.parse((await staleEvents())[0]!.detail_json)).toEqual({ lastOkAt: null, failingSince: t - H, hours: 6, code: 'pg_42883' });
  });

  it('runs in the cron at :15 only, an invocation apart from the roll-up', async () => {
    const t = Date.UTC(2031, 10, 3, 10, 0);
    await put({ ok_at: t - 7 * H, created_at: 1 });
    const run = async (scheduledTime: number) => {
      const near = chain();
      near.views.get_key_changes = () => [];
      const ctx = createExecutionContext();
      await logged(() => worker.scheduled(createScheduledController({ cron: '* * * * *', scheduledTime }), env, ctx).catch(() => undefined));
      await waitOnExecutionContext(ctx);
    };
    await run(t + 30 * 60_000);
    expect(await staleEvents()).toEqual([]);
    await run(t + 15 * 60_000);
    expect(await staleEvents()).toHaveLength(1);
  });
});

describe('the hourly cron', () => {
  const FREE = '{"computeHoursPerMonth":100,"computeUnits":0.25}';
  beforeEach(() => startOfMinuteClock());
  const run = async (scheduledTime: number, bindings: Partial<typeof env> = {}) => {
    const near = chain();
    near.views.get_key_changes = () => [];
    const ctx = createExecutionContext();
    const out = await logged(() => worker.scheduled(createScheduledController({ cron: '*/15 * * * *', scheduledTime }), { ...env, ...bindings }, ctx).catch(() => undefined));
    await waitOnExecutionContext(ctx);
    return out;
  };

  it('runs the roll-up at :01 only (the usage minute, D1141), after the partitions call, with the run’s scheduled time, in the hour’s Neon window', async () => {
    const a = await app();
    const hour = Date.UTC(2031, 4, 20, 10, 0);
    const usageMinute = hour + 60_000;
    ledgerHas([src(a, '2031-05-20')]);
    const month = new Date(Date.now()).toISOString().slice(0, 7);
    await db().prepare('DELETE FROM neon_compute WHERE month = ?1').bind(month).run();
    ledger.rollupCalls = [];
    ledger.partitionCalls = [];
    // Not at :00 (the old hourly run), :10 (the hourly D1 jobs) or :15.
    for (const m of [0, 10, 15]) await run(hour + m * 60_000, { NEON_PLAN: FREE });
    expect(ledger.rollupCalls).toEqual([]);
    expect(await stored(a)).toEqual([]);
    const { lines } = await run(usageMinute, { NEON_PLAN: FREE });
    expect(ledger.partitionCalls).toHaveLength(1);
    expect(ledger.rollupCalls.length).toBeGreaterThanOrEqual(1);
    expect(ledger.rollupCalls[0]!.params.slice(1)).toEqual(['2031-05-17', '2031-05-01', '2031-05-20']);
    expect(await stored(a)).toMatchObject([{ period: '2031-05-20', computed_at: usageMinute }]);
    expect(lines.some((l) => l.event === 'usage_rollup' && l.outcome === 'ok')).toBe(true);
    // The partitions call opened the hour's window; the roll-up's statements fall inside it.
    expect(await db().prepare('SELECT windows FROM neon_compute WHERE month = ?1').bind(month).first()).toEqual({ windows: 1 });
  });

  it('a roll-up that throws anyway (it never should) is logged by the cron, never swallowed', async () => {
    const a = await app();
    ledgerHas([src(a, '2031-05-20')]);
    const lines: Record<string, unknown>[] = [];
    // The roll-up's own last line throws (a stand-in for any bug past its catches); the cron's catch must say so.
    vi.spyOn(console, 'log').mockImplementation((...x: unknown[]) => {
      const t = x.map(String).join(' ');
      if (t.includes('"event":"usage_rollup"')) throw new Error('boom');
      if (t.startsWith('{')) lines.push(JSON.parse(t) as Record<string, unknown>);
    });
    for (const level of ['warn', 'error'] as const)
      vi.spyOn(console, level).mockImplementation((...x: unknown[]) => {
        const t = x.map(String).join(' ');
        if (t.startsWith('{')) lines.push(JSON.parse(t) as Record<string, unknown>);
      });
    const near = chain();
    near.views.get_key_changes = () => [];
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: '* * * * *', scheduledTime: Date.UTC(2031, 4, 20, 10, 1) }), env, ctx).catch(() => undefined);
    await waitOnExecutionContext(ctx);
    expect(lines).toContainEqual(expect.objectContaining({ level: 'error', event: 'usage_rollup_failed', code: 'internal' }));
    expect(lines.filter((l) => l.event === 'usage_sync_failed')).toEqual([]);
  });

  it('a failing roll-up is logged and the run’s other jobs still run', async () => {
    const a = await app();
    await db().prepare('INSERT INTO identity_usage (app_id, day, tokens) VALUES (?1, ?2, 2)').bind(a.id, new Date(Date.now()).toISOString().slice(0, 10)).run();
    ledger.rollupRows = () => {
      throw new Error('Connection terminated unexpectedly');
    };
    const { lines } = await run(Date.UTC(2031, 4, 20, 11, 1));
    expect(lines.filter((l) => l.event === 'usage_rollup_failed').map((l) => l.code)).toEqual(['connection']);
    expect(ledger.identity.filter((r) => r.app_id === a.id).map((r) => r.tokens)).toEqual([2]);
    expect(ledger.partitionCalls.length).toBeGreaterThanOrEqual(1);
  });
});
