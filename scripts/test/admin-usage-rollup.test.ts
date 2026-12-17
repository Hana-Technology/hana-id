// admin.ts usage:rollup (lib/admin-usage-rollup.ts, D1132): the per-app usage roll-up's backfill, on the real ledger
// migrations (PGlite, read as usage_admin) and the real hot-DB migrations (node:sqlite). Covers the windows (a month at
// a time, the whole month for its row), the dry run, what --yes writes (by the hourly job's rules: platform-made live
// apps of orgs switched on, final from D+3 and the 4th), that a rerun writes nothing and never changes a final row,
// and the refusals.
import { DatabaseSync } from 'node:sqlite';
import type { PGlite, PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SupportLedgerConn } from '../lib/admin-support.ts';
import { type UsageRollupDeps, BACKFILL_ROWS_PER_STATEMENT, backfillWindows, usageRollup } from '../lib/admin-usage-rollup.ts';
import { parseCli } from '../lib/cli.ts';
import { newHotDb } from './hot-db.ts';
import { PGLITE, PGLITE_HOOK_MS, migratedLedger } from './pglite.ts';

const NOW = Date.UTC(2027, 1, 10, 12, 0);
const DAY = 86_400_000;

async function ledgerDb(): Promise<PGlite> {
  const db = await migratedLedger();
  for (const [y, m] of [
    [2026, 10],
    [2026, 11],
    [2026, 12],
    [2027, 1],
    [2027, 2],
  ] as const) {
    const from = new Date(Date.UTC(y, m - 1, 1)).toISOString();
    const to = new Date(Date.UTC(y, m, 1)).toISOString();
    await db.exec(`CREATE TABLE IF NOT EXISTS usage.events_${y}_${String(m).padStart(2, '0')} PARTITION OF usage.events FOR VALUES FROM ('${from}') TO ('${to}')`);
  }
  return db;
}
const asAdmin = (db: PGliteInterface, calls: string[] = []): SupportLedgerConn => ({
  async query(sql, params) {
    calls.push(JSON.stringify(params));
    await db.exec('SET ROLE usage_admin');
    try {
      return (await db.query<Record<string, unknown>>(sql, params)).rows;
    } finally {
      await db.exec('RESET ROLE');
    }
  },
  close: async () => undefined,
});

let template: PGlite;
let ledger: PGliteInterface;
let api: DatabaseSync;
let out: string[];
let statements: string[];
let seq = 0;

function deps(over: Partial<UsageRollupDeps> = {}): UsageRollupDeps {
  return {
    apiD1: async (s) => (statements.push(s), api.prepare(s).all() as Record<string, unknown>[]),
    ledger: async () => asAdmin(ledger),
    ledgerFile: '.secrets/sandbox-dev/neon-usage-admin.url',
    now: () => NOW,
    log: (l) => void out.push(l),
    ...over,
  };
}
const run = (argv: string[], over: Partial<UsageRollupDeps> = {}) => usageRollup(parseCli(argv, { strings: ['from', 'to'], booleans: ['yes'] }), 'local D1 api', deps(over));

function platformApp(id: string, org: string, o: { kind?: 'platform' | 'hana'; deleted?: number } = {}): void {
  const scope = `s_${id}`;
  api.prepare("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at) VALUES (?, ?, 'test', 1, 0, 0)").run(scope, org);
  api.prepare('INSERT INTO apps (id, name, scope_id, org_id, publishable_key, created_at, created_by_kind, deleted_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)').run(id, id, scope, org, `pk_test_${id.padEnd(24, 'X')}`, o.kind ?? 'platform', o.deleted ?? null);
}
function switchOn(org: string): void {
  api.prepare("INSERT INTO platform_orgs (org_id, enabled, frozen, set_by, set_at) VALUES (?, 0, 0, 'test', 1)").run(org);
  api.prepare("UPDATE platform_orgs SET enabled = 1, review_json = '[]' WHERE org_id = ?").run(org);
}
async function event(app: string, org: string, at: string, endpoint = 'login', outcome = 'ok', code: string | null = null): Promise<void> {
  await ledger.query(
    "INSERT INTO usage.events (request_id, at, org_id, app_id, scope_id, endpoint, outcome, code, status, latency_ms, relayed, uid) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 200, 50, false, NULL)",
    [`req_backfill_${String(++seq).padStart(6, '0')}`, at, org, app, `s_${app}`, endpoint, outcome, code],
  );
}
const stored = (app: string) => api.prepare('SELECT period, sign_ins, wallet_opens, rejected, failures_json, computed_at, final FROM app_usage_days WHERE app_id = ? ORDER BY period').all(app);

describe('backfillWindows', () => {
  it('one window per calendar month: its days inside the range, and whether the range covers the month whole', () => {
    expect(backfillWindows('2026-12-20', '2027-02-10', '2027-02-10')).toEqual([
      { dayFrom: '2026-12-20', monthFrom: '2026-12-01', to: '2026-12-31', wholeMonth: false },
      { dayFrom: '2027-01-01', monthFrom: '2027-01-01', to: '2027-01-31', wholeMonth: true },
      { dayFrom: '2027-02-01', monthFrom: '2027-02-01', to: '2027-02-10', wholeMonth: true },
    ]);
    // A range ending mid-month, not today: that month is partial.
    expect(backfillWindows('2026-10-01', '2026-10-15', '2026-12-10')).toEqual([{ dayFrom: '2026-10-01', monthFrom: '2026-10-01', to: '2026-10-15', wholeMonth: false }]);
    expect(backfillWindows('2028-02-01', '2028-02-29', '2028-03-05')).toEqual([{ dayFrom: '2028-02-01', monthFrom: '2028-02-01', to: '2028-02-29', wholeMonth: true }]);
    expect(backfillWindows('2027-02-03', '2027-03-01', '2027-03-01').map((w) => [w.to, w.wholeMonth])).toEqual([
      ['2027-02-28', false],
      ['2027-03-01', true],
    ]);
    expect(BACKFILL_ROWS_PER_STATEMENT).toBe(150);
  });
});

describe('usage:rollup', PGLITE, () => {
  beforeAll(async () => {
    template = await ledgerDb();
  }, PGLITE_HOOK_MS);
  afterAll(async () => {
    await template.close();
  }, PGLITE_HOOK_MS);
  beforeEach(async () => {
    ledger = await template.clone();
    api = newHotDb();
    out = [];
    statements = [];
    platformApp('app_p1', 'org_a');
    platformApp('app_p2', 'org_a');
    platformApp('app_hana', 'org_a', { kind: 'hana' });
    platformApp('app_gone', 'org_a', { deleted: NOW - DAY });
    platformApp('app_off', 'org_b');
    switchOn('org_a');
    await event('app_p1', 'org_a', '2026-12-25T10:00:00Z');
    await event('app_p1', 'org_a', '2026-12-25T11:00:00Z', 'derive');
    await event('app_p1', 'org_a', '2027-01-15T10:00:00Z', 'login', 'rejected', 'nonce_mismatch');
    await event('app_p1', 'org_a', '2027-02-09T10:00:00Z');
    await event('app_p2', 'org_a', '2027-02-08T10:00:00Z');
    await event('app_hana', 'org_a', '2027-02-08T10:00:00Z');
    await event('app_gone', 'org_a', '2027-02-08T10:00:00Z');
    await event('app_off', 'org_b', '2027-02-08T10:00:00Z');
    // Before --from: not copied.
    await event('app_p1', 'org_a', '2026-12-10T10:00:00Z');
  }, PGLITE_HOOK_MS);

  it('without --yes reads and counts, and writes nothing', async () => {
    const r = await run(['--from', '2026-12-20']);
    expect(r).toEqual({ apps: 2, months: 3, rows: 7, written: 0, finalized: 0, pilot: 0 });
    expect(api.prepare('SELECT COUNT(*) AS n FROM app_usage_days').get()).toEqual({ n: 0 });
    // Reads only (the pilot count, D1158, is a WITH ... SELECT).
    expect(statements.every((s) => /^(SELECT|WITH)\b/u.test(s) && !/\b(INSERT|UPDATE|DELETE|REPLACE)\b/u.test(s))).toBe(true);
    expect(out.join('\n')).toMatch(/Dry run: --yes writes them/u);
  });

  it('--yes writes each live platform app’s days and months, final by the job’s rules; a rerun writes nothing', async () => {
    const r = await run(['--from', '2026-12-20', '--yes']);
    expect(r).toEqual({ apps: 2, months: 3, rows: 7, written: 7, finalized: 0, pilot: 0 });
    // Days 2026-12-25, 2027-01-15 final; 2027-02-09 open (final through Feb 7). Months: December is not covered whole
    // (from the 20th), so no row; January's whole and final (the 10th of February is past the 4th); February's to
    // today, open.
    expect(stored('app_p1')).toEqual([
      { period: '2026-12-25', sign_ins: 1, wallet_opens: 1, rejected: 0, failures_json: '{}', computed_at: NOW, final: 1 },
      { period: '2027-01', sign_ins: 0, wallet_opens: 0, rejected: 1, failures_json: '{"nonce_mismatch":1}', computed_at: NOW, final: 1 },
      { period: '2027-01-15', sign_ins: 0, wallet_opens: 0, rejected: 1, failures_json: '{"nonce_mismatch":1}', computed_at: NOW, final: 1 },
      { period: '2027-02', sign_ins: 1, wallet_opens: 0, rejected: 0, failures_json: '{}', computed_at: NOW, final: 0 },
      { period: '2027-02-09', sign_ins: 1, wallet_opens: 0, rejected: 0, failures_json: '{}', computed_at: NOW, final: 0 },
    ]);
    expect(stored('app_p2').map((x) => (x as { period: string }).period)).toEqual(['2027-02', '2027-02-08']);
    for (const a of ['app_hana', 'app_gone', 'app_off']) expect(stored(a), a).toEqual([]);
    expect(await run(['--from', '2026-12-20', '--yes'])).toMatchObject({ rows: 7, written: 0, finalized: 0 });
    expect(out.at(-1)).toMatch(/7 row\(s\) read, 0 written, 0 marked final/u);
  });

  it('D1158: --yes copies the range’s pilot signatures by chain from user_events first (so past days are final with them), for live platform apps only; never an amount', async () => {
    const signed = (app: string, chain: 'evm' | 'stellar', at: string, usd = 4_900_000) =>
      api
        .prepare("INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES ('mainnet_signature', ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(app, `s_${app}`, `hu_${'u'.repeat(26)}`, chain, chain === 'evm' ? '8453' : 'pubnet', chain === 'evm' ? `0x${'ab'.repeat(20)}` : `G${'A'.repeat(55)}`, usd, `req_${String(++seq)}`, Date.parse(at));
    signed('app_p1', 'evm', '2026-12-25T11:00:00Z');
    signed('app_p1', 'evm', '2027-01-15T11:00:00Z', 1);
    signed('app_p1', 'evm', '2027-01-15T12:00:00Z');
    signed('app_p1', 'stellar', '2027-01-20T12:00:00Z');
    signed('app_p1', 'stellar', '2026-12-10T12:00:00Z'); // before --from
    for (const a of ['app_hana', 'app_gone', 'app_off']) signed(a, 'evm', '2027-01-15T11:00:00Z');
    // A dry run counts the periods with signatures (2026-12-25, 2027-01, 2027-01-15, 2027-01-20) and writes nothing.
    expect(await run(['--from', '2026-12-20'])).toMatchObject({ written: 0, pilot: 4 });
    expect(out.at(-1)).toMatch(/4 period\(s\) with pilot signatures\. Dry run/u);
    expect(api.prepare("SELECT COUNT(*) AS n FROM app_usage_days WHERE pilot_json <> '{}'").get()).toEqual({ n: 0 });
    expect(await run(['--from', '2026-12-20', '--yes'])).toMatchObject({ pilot: 4 });
    const pilot = (app: string) => api.prepare("SELECT period, pilot_json, sign_ins, final FROM app_usage_days WHERE app_id = ? AND pilot_json <> '{}' ORDER BY period").all(app);
    expect(pilot('app_p1')).toEqual([
      { period: '2026-12-25', pilot_json: '{"evm":1}', sign_ins: 1, final: 1 },
      { period: '2027-01', pilot_json: '{"evm":2,"stellar":1}', sign_ins: 0, final: 1 },
      { period: '2027-01-15', pilot_json: '{"evm":2}', sign_ins: 0, final: 1 },
      // No ledger row that day: zeros for the ledger's counts, made final with the rest.
      { period: '2027-01-20', pilot_json: '{"stellar":1}', sign_ins: 0, final: 1 },
    ]);
    for (const a of ['app_hana', 'app_gone', 'app_off']) expect(pilot(a), a).toEqual([]);
    expect(out.at(-1)).toMatch(/, 4 with pilot signatures written\./u);
    // Again: nothing written.
    expect(await run(['--from', '2026-12-20', '--yes'])).toMatchObject({ written: 0, pilot: 0 });
    expect(out.at(-1)).toMatch(/0 written, 0 marked final, 0 with pilot signatures written\./u);
  });

  it('never changes a final row; an open one takes the ledger’s new figures', async () => {
    await run(['--from', '2026-12-20', '--yes']);
    await event('app_p1', 'org_a', '2026-12-25T12:00:00Z');
    await event('app_p1', 'org_a', '2027-02-09T12:00:00Z');
    expect(await run(['--from', '2026-12-20', '--yes'], { now: () => NOW + 60_000 })).toMatchObject({ written: 2 });
    const rows = stored('app_p1') as { period: string; sign_ins: number; computed_at: number }[];
    expect(rows.map((x) => [x.period, x.sign_ins, x.computed_at])).toEqual([
      ['2026-12-25', 1, NOW],
      ['2027-01', 0, NOW],
      ['2027-01-15', 0, NOW],
      ['2027-02', 2, NOW + 60_000],
      ['2027-02-09', 2, NOW + 60_000],
    ]);
  });

  it('marks final the open rows of its range the job left behind; an open row before --from stays open', async () => {
    const ins = api.prepare(
      "INSERT INTO app_usage_days (app_id, period, org_id, scope_id, sign_ins, wallet_opens, unlocks, sign_outs, new_users, active_users, identity_tokens, rejected, errors, failures_json, computed_at, final) VALUES ('app_p2', ?, 'org_a', 's_app_p2', 1, 0, 0, 0, 0, 0, 0, 0, 0, '{}', 1, 0)",
    );
    ins.run('2027-02-03');
    ins.run('2027-01-20');
    const r = await run(['--from', '2027-02-01', '--yes']);
    expect(r.finalized).toBe(1);
    expect((stored('app_p2') as { period: string; final: number }[]).map((x) => [x.period, x.final])).toEqual([
      ['2027-01-20', 0],
      ['2027-02', 0],
      ['2027-02-03', 1],
      ['2027-02-08', 0],
    ]);
  });

  it('refuses a missing or malformed range, one in the future or older than 24 months less a day, and a missing ledger file', async () => {
    for (const argv of [[], ['--from', '2027-2-01'], ['--from', '2027-02-30'], ['--from', '2027-02-05', '--to', '2027-02-01'], ['--from', '2027-02-01', '--to', '2027-02-11'], ['--from', '2025-02-10']]) {
      await expect(run(argv), JSON.stringify(argv)).rejects.toThrow(/--from|--to/u);
    }
    await expect(run(['--from', '2025-02-10'])).rejects.toThrow(/lost their uids/u);
    await expect(run(['--from', '2025-02-11'])).resolves.toMatchObject({ months: 25 });
    await expect(run(['--from', '2027-02-01'], { ledger: async () => null })).rejects.toThrow(/No \.secrets\/sandbox-dev\/neon-usage-admin\.url/u);
    expect(api.prepare('SELECT COUNT(*) AS n FROM app_usage_days').get()).toEqual({ n: 0 });
  });

  it('a range ending mid-month (--from 2026-10-01 --to 2026-10-15, run in December): its days final, no month row, nothing outside it made final', async () => {
    const dec = Date.UTC(2026, 11, 10, 12, 0);
    await event('app_p1', 'org_a', '2026-10-05T10:00:00Z');
    await event('app_p1', 'org_a', '2026-10-20T10:00:00Z');
    const ins = api.prepare(
      "INSERT INTO app_usage_days (app_id, period, org_id, scope_id, sign_ins, wallet_opens, unlocks, sign_outs, new_users, active_users, identity_tokens, rejected, errors, failures_json, computed_at, final) VALUES ('app_p1', ?, 'org_a', 's_app_p1', 1, 0, 0, 0, 0, 0, 0, 0, 0, '{}', 1, 0)",
    );
    for (const p of ['2026-10-20', '2026-10', '2026-11-03']) ins.run(p);
    const r = await run(['--from', '2026-10-01', '--to', '2026-10-15', '--yes'], { now: () => dec });
    expect(r).toMatchObject({ months: 1, rows: 1, written: 1, finalized: 0 });
    expect((stored('app_p1') as { period: string; sign_ins: number; final: number }[]).map((x) => [x.period, x.sign_ins, x.final])).toEqual([
      ['2026-10', 1, 0],
      ['2026-10-05', 1, 1],
      ['2026-10-20', 1, 0],
      ['2026-11-03', 1, 0],
    ]);
    expect(out.join('\n')).toMatch(/no month row: not covered whole/u);
  });

  it('with no app to copy, says so and never opens the ledger', async () => {
    api.prepare('UPDATE platform_orgs SET enabled = 0').run();
    let opened = false;
    const r = await run(['--from', '2027-02-01', '--yes'], {
      ledger: async () => {
        opened = true;
        return asAdmin(ledger);
      },
    });
    expect(r).toMatchObject({ apps: 0, rows: 0, written: 0 });
    expect(opened).toBe(false);
    expect(out.join('\n')).toMatch(/nothing to copy/u);
  });

  it('asks the ledger once per month and 20 groups, with org-scoped groups of app ids only', async () => {
    const calls: string[] = [];
    await run(['--from', '2026-12-20'], { ledger: async () => asAdmin(ledger, calls) });
    expect(calls.map((c) => JSON.parse(c) as unknown[])).toEqual([
      [JSON.stringify([{ org: 'org_a', apps: ['app_p1', 'app_p2'] }]), '2026-12-20', '2026-12-01', '2026-12-31'],
      [JSON.stringify([{ org: 'org_a', apps: ['app_p1', 'app_p2'] }]), '2027-01-01', '2027-01-01', '2027-01-31'],
      [JSON.stringify([{ org: 'org_a', apps: ['app_p1', 'app_p2'] }]), '2027-02-01', '2027-02-01', '2027-02-10'],
    ]);
  });
});
