// migrations-usage 0014 (D1132, phase 1): `usage.platform_report`, the counts the API's hourly roll-up copies into the
// hot DB's `app_usage_days`. On PGlite (D140). Events go in through `usage.record_event` as the writer role writes them
// (so `app_users` is filled as in production); the uids are the API's own (console-core `uidFromPath`) and the per-app
// User IDs core's (`subForApp`), so the "new users by app User ID" claim is checked with the real derivations.
import { b64url, uidFromPath } from '@hana-id/console-core';
import { subForApp } from '@hana-id/core/identity';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { failure, freshDb, type TestDb } from './db.ts';

let db: TestDb;
beforeAll(async () => {
  db = await freshDb();
  for (const [m, from, to] of [
    ['2025_01', '2025-01-01', '2025-02-01'],
    ['2025_02', '2025-02-01', '2025-03-01'],
  ] as const) {
    await db.exec(`CREATE TABLE usage.events_${m} PARTITION OF usage.events FOR VALUES FROM ('${from}T00:00:00Z') TO ('${to}T00:00:00Z')`);
  }
});
afterAll(async () => {
  await db.close();
});

const UID_KEY = new Uint8Array(32).fill(7);
const SUB_KEY = new Uint8Array(32).fill(9);
let seq = 0;

interface Ev {
  at: string;
  org: string;
  app: string;
  scope?: string;
  endpoint?: 'login' | 'session' | 'derive' | 'revoke' | 'unlock' | 'link';
  outcome?: 'ok' | 'rejected' | 'error';
  code?: string;
  /** The derivation path's identity (the account root), for an ok login, session or derive: the uid's input. */
  root?: { provider: string; sub: string };
}

/** One event as the API sends it (record.ts): the uid from the request's derivation path, the root's. */
async function ev(e: Ev): Promise<void> {
  const scope = e.scope ?? 's_shared';
  const endpoint = e.endpoint ?? 'login';
  const outcome = e.outcome ?? 'ok';
  const event: Record<string, unknown> = {
    v: 1,
    request_id: `req-pr-${++seq}-xxxxxxxx`,
    at_ms: Date.parse(e.at),
    org_id: e.org,
    app_id: e.app,
    scope_id: scope,
    endpoint,
    outcome,
    code: outcome === 'ok' ? null : (e.code ?? 'bad_token'),
    status: outcome === 'ok' ? 200 : outcome === 'rejected' ? 400 : 500,
    latency_ms: 120,
    relayed: false,
  };
  if (e.root && outcome === 'ok' && ['login', 'session', 'derive'].includes(endpoint)) {
    const uid = await uidFromPath(UID_KEY, scope, `${scope}#${e.root.provider}#${e.root.sub}#0`);
    event.uid = b64url(uid!);
  }
  await db.asRole('usage_writer', () => db.query('SELECT usage.record_event($1::jsonb)', [JSON.stringify(event)]));
}

async function tokens(org: string, app: string, day: string, n: number, scope = 's_shared'): Promise<void> {
  await db.asRole('usage_writer', () => db.query('SELECT usage.record_identity_tokens($1::jsonb)', [JSON.stringify([{ app_id: app, day, org_id: org, scope_id: scope, tokens: n }])]));
}

interface PlatformRow {
  period: string;
  app_id: string;
  sign_ins: string | number;
  wallet_opens: string | number;
  unlocks: string | number;
  sign_outs: string | number;
  new_users: string | number;
  active_users: string | number;
  identity_tokens: string | number;
  rejected: string | number;
  errors: string | number;
  failures: Record<string, number>;
}

/** A row with its counts as numbers (PGlite answers bigint as a number, pg as a string). */
const counts = (r: PlatformRow): Record<string, unknown> =>
  Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === 'period' || k === 'app_id' || k === 'failures' ? v : Number(v)]));

const platform = (org: string, from: string, to: string, by: 'day' | 'month', apps: string[], role: 'usage_writer' | 'usage_admin' = 'usage_writer') =>
  db.asRole(role, () => db.query<PlatformRow>('SELECT * FROM usage.platform_report($1, $2::date, $3::date, $4, $5::text[])', [org, from, to, by, apps]));
const orgReport = (org: string, from: string, to: string, by: 'day' | 'month', apps: string[]) =>
  db.query<Record<string, unknown>>('SELECT * FROM usage.org_report($1, $2::date, $3::date, $4, $5::text[], NULL)', [org, from, to, by, apps]);

const ALICE = { provider: 'google', sub: '1001' };
const BOB = { provider: 'google', sub: '1002' };
const CARA = { provider: 'email', sub: 'e1.cara' };

describe('usage.platform_report', () => {
  beforeAll(async () => {
    const org = 'org_sodax';
    // app_x: two days in January, one in February; every endpoint, refusals and errors, identity tokens.
    await ev({ org, app: 'app_x', at: '2025-01-10T08:00:00Z', root: ALICE });
    await ev({ org, app: 'app_x', at: '2025-01-10T08:00:01Z', endpoint: 'derive', root: ALICE });
    await ev({ org, app: 'app_x', at: '2025-01-10T09:00:00Z', endpoint: 'session', root: BOB });
    await ev({ org, app: 'app_x', at: '2025-01-10T09:30:00Z', endpoint: 'unlock' });
    await ev({ org, app: 'app_x', at: '2025-01-10T09:31:00Z', endpoint: 'unlock' });
    await ev({ org, app: 'app_x', at: '2025-01-10T10:00:00Z', endpoint: 'revoke' });
    await ev({ org, app: 'app_x', at: '2025-01-10T10:00:00Z', endpoint: 'link' });
    await ev({ org, app: 'app_x', at: '2025-01-10T11:00:00Z', outcome: 'rejected', code: 'rate_limited' });
    await ev({ org, app: 'app_x', at: '2025-01-10T11:00:01Z', outcome: 'rejected', code: 'rate_limited' });
    await ev({ org, app: 'app_x', at: '2025-01-10T11:00:02Z', outcome: 'rejected', code: 'bad_token' });
    await ev({ org, app: 'app_x', at: '2025-01-10T11:00:03Z', endpoint: 'derive', outcome: 'error', code: 'mpc_timeout' });
    await ev({ org, app: 'app_x', at: '2025-01-11T08:00:00Z', root: ALICE });
    await ev({ org, app: 'app_x', at: '2025-01-11T23:59:59.999Z', root: CARA });
    await ev({ org, app: 'app_x', at: '2025-02-01T00:00:00Z', root: BOB });
    await tokens(org, 'app_x', '2025-01-10', 4);
    await tokens(org, 'app_x', '2025-01-12', 2);
    // app_y: same org, one day.
    await ev({ org, app: 'app_y', at: '2025-01-10T12:00:00Z', root: ALICE });
    await ev({ org, app: 'app_y', at: '2025-01-10T12:00:00Z', endpoint: 'derive', root: ALICE });
    // Another org's app on the same days.
    await ev({ org: 'org_other', app: 'app_z', at: '2025-01-10T12:00:00Z', root: BOB, scope: 's_other' });
    await ev({ org: 'org_other', app: 'app_z', at: '2025-01-10T13:00:00Z', outcome: 'rejected', code: 'origin_not_allowed', scope: 's_other' });
    await tokens('org_other', 'app_z', '2025-01-10', 9, 's_other');
  });

  it('equals usage.org_report on every column they share, by day and by month', async () => {
    for (const by of ['day', 'month'] as const) {
      const mine = await platform('org_sodax', '2025-01-01', '2025-02-28', by, ['app_x', 'app_y']);
      const theirs = (await orgReport('org_sodax', '2025-01-01', '2025-02-28', by, ['app_x', 'app_y'])).filter((r) => r.kind === 'app');
      const key = (r: { period?: unknown; app_id?: unknown }) => `${String(r.app_id)} ${String(r.period)}`;
      expect(mine.map(key).sort(), by).toEqual(theirs.map(key).sort());
      expect(mine.length, by).toBeGreaterThan(1);
      for (const t of theirs) {
        const m = mine.find((r) => key(r) === key(t))!;
        const failures = t.failures as Record<string, number>;
        expect(
          {
            sign_ins: Number(m.sign_ins),
            wallet_opens: Number(m.wallet_opens),
            unlocks: Number(m.unlocks),
            sign_outs: Number(m.sign_outs),
            new_users: Number(m.new_users),
            active_users: Number(m.active_users),
            identity_tokens: Number(m.identity_tokens),
            failures: m.failures,
            failed: Number(m.rejected) + Number(m.errors),
          },
          key(t),
        ).toEqual({
          sign_ins: Number(t.logins),
          wallet_opens: Number(t.derives),
          unlocks: Number(t.unlocks),
          sign_outs: Number(t.revokes),
          new_users: Number(t.new_users),
          active_users: Number(t.active_users),
          identity_tokens: Number(t.identity_tokens),
          failures,
          failed: Object.values(failures).reduce((a, b) => a + Number(b), 0),
        });
      }
    }
    // The figures themselves, for one day: the ledger as seeded above.
    const [day] = (await platform('org_sodax', '2025-01-10', '2025-01-10', 'day', ['app_x'])) as [PlatformRow];
    expect(counts(day)).toEqual({
      period: '2025-01-10',
      app_id: 'app_x',
      sign_ins: 2,
      wallet_opens: 1,
      unlocks: 2,
      sign_outs: 1,
      new_users: 2,
      active_users: 2,
      identity_tokens: 4,
      rejected: 3,
      errors: 1,
      failures: { bad_token: 1, mpc_timeout: 1, rate_limited: 2 },
    });
    // A day with identity tokens and no event has a row of its own; a period with nothing has none.
    expect((await platform('org_sodax', '2025-01-12', '2025-01-13', 'day', ['app_x'])).map((r) => [r.period, Number(r.identity_tokens), Number(r.sign_ins)])).toEqual([['2025-01-12', 2, 0]]);
    expect(await platform('org_sodax', '2025-01-20', '2025-01-25', 'day', ['app_x', 'app_y'])).toEqual([]);
  });

  it('returns exactly its count columns: no uid, gas, NEAR, USD, rate, latency, transaction or request id', async () => {
    const cols = await db.query<{ name: string }>(
      `SELECT unnest(proargnames[pronargs + 1:]) AS name FROM pg_proc WHERE proname = 'platform_report' AND pronamespace = 'usage'::regnamespace`,
    );
    const names = cols.map((c) => c.name);
    expect(names).toEqual(['period', 'app_id', 'sign_ins', 'wallet_opens', 'unlocks', 'sign_outs', 'new_users', 'active_users', 'identity_tokens', 'rejected', 'errors', 'failures']);
    for (const n of names) expect(n).not.toMatch(/uid|gas|yocto|usd|rate|tx|request|latency|p50|p95|org|scope|user_id|sub/u);
    // What a row holds, as returned (the same list, nothing else).
    const [row] = await platform('org_sodax', '2025-01-10', '2025-01-10', 'day', ['app_x']);
    expect(Object.keys(row!)).toEqual(names);
  });

  it("another org's apps in the list give no row; the org's own still come back", async () => {
    expect(await platform('org_sodax', '2025-01-01', '2025-01-31', 'day', ['app_z'])).toEqual([]);
    expect(await platform('org_sodax', '2025-01-01', '2025-01-31', 'month', ['app_z'])).toEqual([]);
    const mixed = await platform('org_sodax', '2025-01-01', '2025-01-31', 'month', ['app_z', 'app_y']);
    expect(mixed.map((r) => r.app_id)).toEqual(['app_y']);
    // And the other way round: org_other sees only app_z, with its own figures.
    const other = await platform('org_other', '2025-01-01', '2025-01-31', 'month', ['app_x', 'app_y', 'app_z']);
    expect(other.map((r) => [r.app_id, Number(r.sign_ins), Number(r.rejected), Number(r.identity_tokens)])).toEqual([['app_z', 1, 1, 9]]);
  });

  it('counts new users as the distinct per-app User IDs of the people seen, one person with two linked sign-ins once', async () => {
    const org = 'org_ids';
    const scope = 's_ids';
    const app = { scopeId: scope, appId: 'app_ids', userIds: 'app' };
    // Dan signs in with Google, then with his email, which is linked to his Google account: the contract derives the
    // email sign-in on the account root (Google), so both requests carry the root's path.
    const DAN = { provider: 'google', sub: '2001' };
    const EVE = { provider: 'google', sub: '2002' };
    const FAY = { provider: 'email', sub: 'e1.fay' };
    const signIns: { at: string; root: { provider: string; sub: string } }[] = [
      { at: '2025-02-03T08:00:00Z', root: DAN },
      { at: '2025-02-03T09:00:00Z', root: DAN }, // the linked email sign-in, on the root
      { at: '2025-02-03T10:00:00Z', root: EVE },
      { at: '2025-02-04T08:00:00Z', root: FAY },
      { at: '2025-02-04T09:00:00Z', root: EVE },
    ];
    for (const s of signIns) await ev({ org, app: 'app_ids', scope, at: s.at, root: s.root });
    const userIds = new Set(signIns.map((s) => subForApp(SUB_KEY, app, s.root)));
    expect(userIds.size).toBe(3);
    const [month] = await platform(org, '2025-02-01', '2025-02-28', 'month', ['app_ids']);
    expect(Number(month!.new_users)).toBe(userIds.size);
    expect(Number(month!.active_users)).toBe(userIds.size);
    const days = await platform(org, '2025-02-01', '2025-02-28', 'day', ['app_ids']);
    expect(days.map((d) => [d.period, Number(d.new_users)])).toEqual([
      ['2025-02-03', 2],
      ['2025-02-04', 1],
    ]);
    // The days' new users add up to the month's (each person is new once); the days' active users don't.
    expect(days.reduce((a, d) => a + Number(d.new_users), 0)).toBe(userIds.size);
  });

  it("a month's active users are the distinct count, not the sum of its days", async () => {
    const days = await platform('org_sodax', '2025-01-01', '2025-01-31', 'day', ['app_x']);
    const [month] = await platform('org_sodax', '2025-01-01', '2025-01-31', 'month', ['app_x']);
    const sum = days.reduce((a, d) => a + Number(d.active_users), 0);
    // Alice on the 10th and the 11th, Bob on the 10th, Cara on the 11th: 4 by day, 3 people.
    expect(sum).toBe(4);
    expect(Number(month!.active_users)).toBe(3);
  });

  it('usage_writer and usage_admin may call it; PUBLIC may not', async () => {
    expect((await platform('org_sodax', '2025-01-10', '2025-01-10', 'day', ['app_x'], 'usage_admin')).length).toBe(1);
    const grants = await db.query<{ role: string; ok: boolean }>(
      `SELECT r AS role, has_function_privilege(r, 'usage.platform_report(text, date, date, text, text[])', 'EXECUTE') AS ok
         FROM unnest(ARRAY['usage_writer', 'usage_admin']) AS r`,
    );
    expect(grants).toEqual([
      { role: 'usage_writer', ok: true },
      { role: 'usage_admin', ok: true },
    ]);
    await db.exec('CREATE ROLE pr_nobody');
    await db.exec('GRANT USAGE ON SCHEMA usage TO pr_nobody');
    await db.exec('SET ROLE pr_nobody');
    try {
      expect((await failure(db.query("SELECT * FROM usage.platform_report('org_sodax', '2025-01-10', '2025-01-10', 'day', ARRAY['app_x'])")))?.code).toBe('42501');
    } finally {
      await db.exec('RESET ROLE');
    }
  });

  const bad: [string, unknown[]][] = [
    ['no org', [null, '2025-01-01', '2025-01-02', 'day', ['app_x']]],
    ['a long org', ['o'.repeat(65), '2025-01-01', '2025-01-02', 'day', ['app_x']]],
    ['a reversed range', ['org_sodax', '2025-01-02', '2025-01-01', 'day', ['app_x']]],
    ['a range of 401 days', ['org_sodax', '2025-01-01', '2026-02-05', 'day', ['app_x']]],
    ['by week', ['org_sodax', '2025-01-01', '2025-01-02', 'week', ['app_x']]],
    ['no app list', ['org_sodax', '2025-01-01', '2025-01-02', 'day', null]],
    ['an empty app list', ['org_sodax', '2025-01-01', '2025-01-02', 'day', []]],
    ['101 apps', ['org_sodax', '2025-01-01', '2025-01-02', 'day', Array.from({ length: 101 }, (_, i) => `app_${i}`)]],
    ['a null app', ['org_sodax', '2025-01-01', '2025-01-02', 'day', ['app_x', null]]],
  ];
  for (const [why, args] of bad) {
    it(`refuses ${why} (22023)`, async () => {
      const f = await failure(db.asRole('usage_writer', () => db.query('SELECT * FROM usage.platform_report($1, $2::date, $3::date, $4, $5::text[])', args)));
      expect(f?.code, why).toBe('22023');
    });
  }
});
