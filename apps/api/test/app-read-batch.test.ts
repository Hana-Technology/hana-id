// `getAppByKey` (src/apps.ts), the read behind every gate, as one round trip to D1 (2026-12-09, D982's dated line):
// its two statements, the app's row and its origins in force, go as one batch. Pinned here:
// - the count: one batch of exactly those two statements, for a known key, an unknown one and every refusal;
// - the answer: what the two statements sent one after the other answer (`appRowByKey`, then `appWithOrigins`), for
//   every kind of key; for a key without a row the batch's second statement answers no origins in any database the
//   schema allows, and origins it did answer are discarded (the forced case); the rows read, which D1 bills;
// - the outcomes through the gates: unknown key 401, suspended app 403, a key of the other environment 403;
// - each failure: a batch that fails is the read's failure: its own error is thrown, nothing is sent after it, and the
//   gates answer 503 config_unavailable. The one accepted difference from the two statements (D982's dated line): a key
//   without a row while the origins statement cannot run was null (401), and is now that failure (503).
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetCachedApps } from '../src/app-cache.ts';
import { type App, appRowByKey, appWithOrigins, getAppByKey } from '../src/apps.ts';
import { ORIGIN, appHeaders, call, chain, forgeKeyEnvironment, newKey, seedApp, uid } from './helpers.ts';
import { VAULT } from './vault-helpers.ts';

beforeEach(() => forgetCachedApps());
afterEach(() => vi.restoreAllMocks());

/** One request to D1: a batch (its statements' SQL and bound values, in order) or one statement. */
type Trip = { kind: 'batch'; statements: { sql: string; params: unknown[] }[] } | { kind: 'statement'; sql: string; params: unknown[] };

/**
 * env.DB with every round trip noted. `before(trip)` runs before a trip is sent and may throw: the trip then fails as
 * D1 would. `rewrite` may replace a batch's statements (to make the real D1 refuse one of them).
 */
function tripsDb(opts: { before?: (trip: Trip, n: number) => void; rewrite?: (stmts: D1PreparedStatement[]) => D1PreparedStatement[] } = {}): { db: D1Database; trips: Trip[] } {
  const trips: Trip[] = [];
  const info = new WeakMap<object, { real: D1PreparedStatement; sql: string; params: unknown[] }>();
  const wrap = (real: D1PreparedStatement, sql: string, params: unknown[]): D1PreparedStatement => {
    const sent = async <T>(send: () => Promise<T>): Promise<T> => {
      const trip: Trip = { kind: 'statement', sql, params };
      trips.push(trip);
      opts.before?.(trip, trips.length);
      return send();
    };
    const stmt = {
      bind: (...values: unknown[]) => wrap(real.bind(...values), sql, values),
      first: () => sent(() => real.first()),
      all: () => sent(() => real.all()),
      run: () => sent(() => real.run()),
      raw: () => sent(() => real.raw()),
    } as unknown as D1PreparedStatement;
    info.set(stmt, { real, sql, params });
    return stmt;
  };
  const db = {
    prepare: (sql: string) => wrap(env.DB.prepare(sql), sql, []),
    batch: async (stmts: D1PreparedStatement[]) => {
      const known = stmts.map((s) => info.get(s)!);
      const trip: Trip = { kind: 'batch', statements: known.map(({ sql, params }) => ({ sql, params })) };
      trips.push(trip);
      opts.before?.(trip, trips.length);
      const real = known.map((k) => k.real);
      return env.DB.batch(opts.rewrite ? opts.rewrite(real) : real);
    },
  } as unknown as D1Database;
  return { db, trips };
}

/** What the read answered before it was a batch: the two statements, one after the other. */
async function bySteps(key: string, now: number): Promise<App | null> {
  const row = await appRowByKey(env.DB, key, now);
  return row ? appWithOrigins(env.DB, row, now) : null;
}

const ROW = 'FROM app_keys k JOIN apps a';
const ORIGINS = 'FROM app_origins WHERE app_id';
const shape = (trips: Trip[]): string[] => trips.map((t) => (t.kind === 'batch' ? `batch(${t.statements.length})` : t.sql.includes(ORIGINS) ? 'origins' : t.sql.includes(ROW) ? 'row' : 'other'));

/** An app with origins of every kind: in force, frame-only, in force only from `later`, and never announced. */
async function appWithEveryOrigin(later: number, key?: string): Promise<{ id: string; key: string }> {
  const app = await seedApp({ origins: [ORIGIN, 'https://b.example.com'], ...(key ? { key } : {}) });
  await env.DB.prepare('INSERT INTO app_origins (app_id, origin, active_from, frame_only) VALUES (?1, ?2, 0, 1)').bind(app.id, 'https://widget.example.com').run();
  await env.DB.prepare('INSERT INTO app_origins (app_id, origin, active_from) VALUES (?1, ?2, ?3)').bind(app.id, 'https://later.example.com', later).run();
  await env.DB.prepare('INSERT INTO app_origins (app_id, origin, active_from) VALUES (?1, ?2, NULL)').bind(app.id, 'https://waiting.example.com').run();
  return app;
}

describe('getAppByKey: one round trip, the same two reads', () => {
  it('a known key: one batch of the two statements, the row’s first, both bound to the key and the one `now`', async () => {
    const now = Date.now();
    const app = await appWithEveryOrigin(now + 60_000);
    const { db, trips } = tripsDb();
    const got = await getAppByKey(db, app.key, now);
    expect(shape(trips)).toEqual(['batch(2)']);
    const [row, origins] = (trips[0] as Extract<Trip, { kind: 'batch' }>).statements;
    expect(row!.sql).toContain(ROW);
    expect(row!.sql).not.toContain('app_origins');
    expect(origins!.sql).toContain(ORIGINS);
    expect(row!.params).toEqual([app.key, now]);
    expect(origins!.params).toEqual([app.key, now]);
    // Read-only, both.
    for (const s of [row!, origins!]) expect(s.sql.trimStart().startsWith('SELECT')).toBe(true);
    expect(got).toEqual(await bySteps(app.key, now));
    expect(got).toMatchObject({ id: app.id, publishable_key: app.key, origins: expect.arrayContaining([ORIGIN, 'https://b.example.com', 'https://widget.example.com']), frameOnlyOrigins: ['https://widget.example.com'], scope_conflict: false });
    expect(got!.origins).toHaveLength(3);
  });

  it('the row statement is `appRowByKey`’s own text, and the batch’s origins statement finds the app through that statement’s tables and conditions', async () => {
    const app = await seedApp();
    const batch = tripsDb();
    await getAppByKey(batch.db, app.key, 5);
    const steps = tripsDb();
    const row = await appRowByKey(steps.db, app.key, 5);
    await appWithOrigins(steps.db, row!, 5);
    const [bRow, bOrigins] = (batch.trips[0] as Extract<Trip, { kind: 'batch' }>).statements;
    const [sRow, sOrigins] = steps.trips as Extract<Trip, { kind: 'statement' }>[];
    expect(bRow!.sql).toBe(sRow!.sql);
    // The row statement: the key and its app, then the app's scope and plan rows with no condition of their own, then
    // every condition, all on the key and the app.
    const keyAndApp = 'FROM app_keys k JOIN apps a ON a.id = k.app_id';
    const inForce = 'k.key = ?1 AND (k.revoked_at IS NULL OR k.revoked_at > ?2) AND a.deleted_at IS NULL';
    expect(sRow!.sql.slice(sRow!.sql.indexOf('FROM app_keys k')).replace(/\s+/gu, ' ')).toBe(`${keyAndApp} JOIN scopes s ON s.scope_id = a.scope_id JOIN plans p ON p.id = a.plan WHERE ${inForce}`);
    // The same statement but for how the app is named: by the row's id (steps), by the key through the row
    // statement's key and app tables and all of its conditions (batch), without the scope and plan rows.
    expect(sOrigins!.sql).toBe('SELECT origin, frame_only FROM app_origins WHERE app_id = ?1 AND active_from <= ?2');
    expect(bOrigins!.sql).toBe(`SELECT origin, frame_only FROM app_origins WHERE app_id = (SELECT a.id ${keyAndApp} WHERE ${inForce}) AND active_from <= ?2`);
  });

  it('the answer is the two statements’ answer at every `now`: before an origin is in force, at that moment, after it', async () => {
    const later = Date.now() + 60_000;
    const app = await appWithEveryOrigin(later);
    for (const now of [0, later - 1, later, later + 1, Number.MAX_SAFE_INTEGER]) {
      const { db, trips } = tripsDb();
      const got = await getAppByKey(db, app.key, now);
      expect(got, String(now)).toEqual(await bySteps(app.key, now));
      expect(got!.origins.includes('https://later.example.com'), String(now)).toBe(now >= later);
      expect(got!.origins).not.toContain('https://waiting.example.com');
      expect(shape(trips)).toEqual(['batch(2)']);
    }
  });

  it('a live key, a suspended app (each bit and the legacy column), an app with no origins: the same fields as before, in one batch', async () => {
    const live = await seedApp({ key: newKey('pk_live_') });
    // One after another: nothing here is sent at once.
    const suspended = [await seedApp({ suspendedBy: 1 }), await seedApp({ suspendedBy: 2 }), await seedApp({ suspendedBy: 4 }), await seedApp({ suspendedBy: 7 })];
    const legacy = await seedApp({ status: 'suspended' });
    const bare = await seedApp({ origins: [] });
    const conflict = await forgeKeyEnvironment(await seedApp());
    for (const app of [live, ...suspended, legacy, bare, conflict]) {
      const now = Date.now();
      const { db, trips } = tripsDb();
      const got = await getAppByKey(db, app.key, now);
      expect(got).not.toBeNull();
      expect(got).toEqual(await bySteps(app.key, now));
      expect(shape(trips)).toEqual(['batch(2)']);
    }
    expect((await getAppByKey(env.DB, live.key))!.environment).toBe('live');
    expect((await getAppByKey(env.DB, suspended[3]!.key))!.suspended_by).toBe(7);
    expect((await getAppByKey(env.DB, bare.key))!.origins).toEqual([]);
    expect((await getAppByKey(env.DB, conflict.key))!.scope_conflict).toBe(true);
  });

  it('a key without a row (unknown, revoked, a deleted app’s): null in one batch, and the origins statement answers nothing', async () => {
    const now = Date.now();
    const revoked = await appWithEveryOrigin(now + 60_000);
    await env.DB.prepare('UPDATE app_keys SET revoked_at = ?2 WHERE key = ?1').bind(revoked.key, now).run();
    const deleted = await appWithEveryOrigin(now + 60_000);
    await env.DB.prepare('UPDATE apps SET deleted_at = ?2 WHERE id = ?1').bind(deleted.id, now).run();
    for (const [what, key] of [['unknown', newKey()], ['revoked', revoked.key], ['deleted', deleted.key]] as const) {
      const { db, trips } = tripsDb();
      expect(await getAppByKey(db, key, now), what).toBeNull();
      expect(await bySteps(key, now), what).toBeNull();
      expect(shape(trips), what).toEqual(['batch(2)']);
      // The second statement, sent on its own with the batch's values: no origin leaves D1 for a key without a row,
      // though the revoked key's and the deleted app's origins are still in the table.
      const origins = (trips[0] as Extract<Trip, { kind: 'batch' }>).statements[1]!;
      expect((await env.DB.prepare(origins.sql).bind(...origins.params).all()).results, what).toEqual([]);
    }
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM app_origins WHERE app_id IN (?1, ?2)').bind(revoked.id, deleted.id).first<{ n: number }>())!.n).toBe(10);
  });

  it('a key in its rotation grace (revoked from a later moment) is still the app, until that moment', async () => {
    const now = Date.now();
    const app = await seedApp();
    await env.DB.prepare('UPDATE app_keys SET revoked_at = ?2 WHERE key = ?1').bind(app.key, now + 1_000).run();
    for (const t of [now, now + 999, now + 1_000, now + 1_001]) {
      const { db, trips } = tripsDb();
      const got = await getAppByKey(db, app.key, t);
      expect(got, String(t)).toEqual(await bySteps(app.key, t));
      expect(got !== null, String(t)).toBe(t < now + 1_000);
      expect(shape(trips)).toEqual(['batch(2)']);
    }
  });

  it('rows read (what D1 bills): the row statement 4, the origins statement 2 more than `appWithOrigins`’s own; nothing for an unknown key', async () => {
    const now = Date.now();
    const plain = await seedApp();
    const more = await appWithEveryOrigin(now + 60_000);
    const revoked = await seedApp();
    await env.DB.prepare('UPDATE app_keys SET revoked_at = ?2 WHERE key = ?1').bind(revoked.key, now).run();
    /** The batch `getAppByKey` sends, sent again to the real D1 for each statement's `rows_read`. */
    const read = async (key: string): Promise<number[]> => {
      const sent: D1PreparedStatement[] = [];
      const spy = { prepare: (sql: string) => env.DB.prepare(sql), batch: async (stmts: D1PreparedStatement[]) => (sent.push(...stmts), env.DB.batch(stmts)) } as unknown as D1Database;
      await getAppByKey(spy, key, now);
      expect(sent).toHaveLength(2);
      return (await env.DB.batch(sent)).map((r) => r.meta.rows_read);
    };
    const originRows = async (id: string) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM app_origins WHERE app_id = ?1').bind(id).first<{ n: number }>())!.n;
    // The key's row and the app's (2), then what `appWithOrigins`'s statement reads for that app: every origin row
    // of the app (in force or not: the index is by app), and sometimes the next index row, where the scan stops.
    const byId = async (id: string) => (await env.DB.prepare('SELECT origin, frame_only FROM app_origins WHERE app_id = ?1 AND active_from <= ?2').bind(id, now).all()).meta.rows_read;
    const check = async (app: { id: string; key: string }) => {
      const [row, origins] = await read(app.key);
      expect(row).toBe(4);
      expect(origins).toBe(2 + (await byId(app.id)));
      expect(await byId(app.id)).toBeGreaterThanOrEqual(await originRows(app.id));
      expect(await byId(app.id)).toBeLessThanOrEqual((await originRows(app.id)) + 1);
    };
    await check(plain);
    expect(await originRows(more.id)).toBe(5);
    await check(more);
    expect(await read(newKey())).toEqual([0, 0]);
    // A revoked key: at most its own `app_keys` row in each statement; no app, scope, plan or origin row.
    for (const n of await read(revoked.key)) expect(n).toBeLessThanOrEqual(1);
    // The same count however many apps there are: both statements go by the key's and the app's unique indexes.
    for (let i = 0; i < 12; i++) await seedApp();
    await check(more);
  });

  it('the scope and plan rows the origins statement leaves out are always there: the schema refuses every way to lose one', async () => {
    const app = await seedApp();
    const row = (await appRowByKey(env.DB, app.key, Date.now()))!;
    const refused = async (sql: string, ...values: unknown[]) => expect(env.DB.prepare(sql).bind(...values).run(), sql).rejects.toThrow();
    // The plan: a foreign key, both ends.
    await refused('UPDATE apps SET plan = ?2 WHERE id = ?1', app.id, 'no_such_plan');
    await refused('DELETE FROM plans WHERE id = ?1', row.plan);
    await refused('UPDATE plans SET id = ?2 WHERE id = ?1', row.plan, 'renamed_plan');
    // The scope: triggers (an app's scope has a row; a scope's id is fixed; a scope with apps is never deleted).
    await refused('UPDATE apps SET scope_id = ?2 WHERE id = ?1', app.id, 'no_such_scope');
    await refused('DELETE FROM scopes WHERE scope_id = ?1', row.scope_id);
    await refused('UPDATE scopes SET scope_id = ?2 WHERE scope_id = ?1', row.scope_id, 'renamed_scope');
    // The key's app: a key is never moved to an app that is not there... and the app still reads whole.
    expect(await getAppByKey(env.DB, app.key)).toEqual(await bySteps(app.key, Date.now()));
  });

  it('origins answered for a key without a row are discarded: null, never an app (a state the schema refuses, forced here)', async () => {
    const now = Date.now();
    const app = await appWithEveryOrigin(now + 60_000);
    // The row statement answering nothing while the origins statement answers the app's origins: what a database
    // with the app's scope or plan row missing would do.
    const { db, trips } = tripsDb({ rewrite: (stmts) => [env.DB.prepare('SELECT 1 AS id WHERE 0'), stmts[1]!] });
    const origins = (await env.DB.batch([env.DB.prepare('SELECT 1 AS id WHERE 0'), env.DB.prepare('SELECT origin, frame_only FROM app_origins WHERE app_id = ?1 AND active_from <= ?2').bind(app.id, now)]))[1]!.results;
    expect(origins).toHaveLength(3);
    expect(await getAppByKey(db, app.key, now)).toBeNull();
    expect(shape(trips)).toEqual(['batch(2)']);
    // Through the gate: unknown_app, as a key without a row always was.
    const gate = tripsDb({ rewrite: (stmts) => [env.DB.prepare('SELECT 1 AS id WHERE 0'), stmts[1]!] });
    const res = await call('/v1/app', { headers: appHeaders(app), env: { DB: gate.db } });
    expect([res.status, ((await res.json()) as { code?: string }).code]).toEqual([401, 'unknown_app']);
  });

  it('two apps’ keys never read each other’s origins', async () => {
    const a = await seedApp({ origins: ['https://only-a.example.com'] });
    const b = await seedApp({ origins: ['https://only-b.example.com'] });
    expect((await getAppByKey(env.DB, a.key))!.origins).toEqual(['https://only-a.example.com']);
    expect((await getAppByKey(env.DB, b.key))!.origins).toEqual(['https://only-b.example.com']);
  });
});

describe('getAppByKey: a batch that fails is the read’s failure, with no second try', () => {
  it('the batch fails: its own error is thrown, for a known key and an unknown one, and nothing is sent after it', async () => {
    const app = await seedApp();
    for (const key of [app.key, newKey()]) {
      const { db, trips } = tripsDb({
        before: (trip) => {
          throw new Error(trip.kind === 'batch' ? 'batch failed' : 'statement sent');
        },
      });
      await expect(getAppByKey(db, key)).rejects.toThrow('batch failed');
      expect(shape(trips)).toEqual(['batch(2)']);
    }
  });

  it('the real D1 refusing the first statement refuses the whole batch: D1’s error, one trip', async () => {
    const app = await seedApp();
    const rewrite = (stmts: D1PreparedStatement[]) => [env.DB.prepare('SELECT no_such_column FROM app_keys'), stmts[1]!];
    for (const key of [app.key, newKey()]) {
      const { db, trips } = tripsDb({ rewrite });
      await expect(getAppByKey(db, key)).rejects.toThrow(/no_such_column|no such column/iu);
      expect(shape(trips)).toEqual(['batch(2)']);
    }
  });

  it('the real D1 refusing the origins statement refuses the whole batch: a known key throws as before; a key without a row throws too (the accepted difference: it was null)', async () => {
    const now = Date.now();
    const app = await appWithEveryOrigin(now + 60_000);
    // The second statement replaced by one D1 can't run (no such column): the batch is one transaction, all or none.
    const rewrite = (stmts: D1PreparedStatement[]) => [stmts[0]!, env.DB.prepare('SELECT no_such_column FROM app_origins')];
    const known = tripsDb({ rewrite });
    await expect(getAppByKey(known.db, app.key, now)).rejects.toThrow(/no_such_column|no such column/iu);
    expect(shape(known.trips)).toEqual(['batch(2)']);
    const unknown = tripsDb({ rewrite });
    await expect(getAppByKey(unknown.db, newKey(), now)).rejects.toThrow(/no_such_column|no such column/iu);
    expect(shape(unknown.trips)).toEqual(['batch(2)']);
    // What the two statements answered for that key in that state: null, the origins statement never sent.
    expect(await bySteps(newKey(), now)).toBeNull();
  });

  it('a database object without `batch` is an error, never a quiet two statements', async () => {
    const app = await seedApp();
    const { db, trips } = tripsDb();
    const noBatch = { prepare: db.prepare } as unknown as D1Database;
    await expect(getAppByKey(noBatch, app.key)).rejects.toThrow(TypeError);
    expect(trips).toEqual([]);
  });
});

describe('the gates over the batched read: every answer as it was', () => {
  const vaultHeadersOf = (key: string) => ({ 'x-hana-key': key, origin: VAULT, 'x-hana-parent-origin': ORIGIN });
  const outcome = async (res: Response): Promise<[number, string | undefined]> => [res.status, ((await res.json()) as { code?: string }).code];

  it('the relay gate (GET /v1/app): one batch for the app read; unknown key 401, suspended 403, the other environment’s key 403, a known app 200', async () => {
    const app = await seedApp();
    // The chain's config, which a known app's GET /v1/app reads after the gate.
    chain({ [`${uid()}.apps.googleusercontent.com`]: app.scope });
    const ok = tripsDb();
    expect((await call('/v1/app', { headers: appHeaders(app), env: { DB: ok.db } })).status).toBe(200);
    expect(shape(ok.trips).filter((s) => s !== 'other')).toEqual(['batch(2)']);
    expect(shape(ok.trips)[0]).toBe('batch(2)');

    const unknown = tripsDb();
    expect(await outcome(await call('/v1/app', { headers: { 'x-hana-key': newKey(), origin: ORIGIN }, env: { DB: unknown.db } }))).toEqual([401, 'unknown_app']);
    // The whole request: that one batch, nothing else read.
    expect(shape(unknown.trips)).toEqual(['batch(2)']);

    for (const suspended of [await seedApp({ suspendedBy: 1 }), await seedApp({ status: 'suspended' })]) {
      const db = tripsDb();
      expect(await outcome(await call('/v1/app', { headers: appHeaders(suspended), env: { DB: db.db } }))).toEqual([403, 'app_suspended']);
      expect(shape(db.trips)).toEqual(['batch(2)']);
    }
    const conflict = await forgeKeyEnvironment(await seedApp());
    expect(await outcome(await call('/v1/app', { headers: appHeaders(conflict) }))).toEqual([403, 'scope_conflict']);
    // An origin the app does not list is refused after the same read.
    expect(await outcome(await call('/v1/app', { headers: { 'x-hana-key': app.key, origin: 'https://not-listed.example.com' } }))).toEqual([403, 'origin_not_allowed']);
    // A malformed key never reaches D1.
    const none = tripsDb();
    expect(await outcome(await call('/v1/app', { headers: { 'x-hana-key': 'pk_test_x', origin: ORIGIN }, env: { DB: none.db } }))).toEqual([401, 'unknown_app']);
    expect(none.trips).toEqual([]);
  });

  it('the relay gate’s failures: 503 config_unavailable for every failed read, in one trip, whatever the key', async () => {
    const app = await seedApp();
    const suspended = await seedApp({ suspendedBy: 4 });
    chain({ [`${uid()}.apps.googleusercontent.com`]: app.scope });
    const keys = [appHeaders(app), appHeaders(suspended), { 'x-hana-key': newKey(), origin: ORIGIN }];
    // D1 down: the batch throws.
    for (const headers of keys) {
      const down = tripsDb({
        before: () => {
          throw new Error('D1 down');
        },
      });
      expect(await outcome(await call('/v1/app', { headers, env: { DB: down.db } }))).toEqual([503, 'config_unavailable']);
      expect(shape(down.trips)).toEqual(['batch(2)']);
    }
    // The row statement refused by the real D1.
    for (const headers of keys) {
      const noRow = tripsDb({ rewrite: (stmts) => [env.DB.prepare('SELECT no_such_column FROM app_keys'), stmts[1]!] });
      expect(await outcome(await call('/v1/app', { headers, env: { DB: noRow.db } }))).toEqual([503, 'config_unavailable']);
      expect(shape(noRow.trips)).toEqual(['batch(2)']);
    }
    // The origins statement refused by the real D1 (a database behind the code's schema): 503 for a known app, as
    // before, and 503 for an unknown key too, which was 401 before the batch (the accepted difference).
    for (const headers of keys) {
      const noOrigins = tripsDb({ rewrite: (stmts) => [stmts[0]!, env.DB.prepare('SELECT no_such_column FROM app_origins')] });
      expect(await outcome(await call('/v1/app', { headers, env: { DB: noOrigins.db } }))).toEqual([503, 'config_unavailable']);
      expect(shape(noOrigins.trips)).toEqual(['batch(2)']);
    }
    // And with the read back, the answers are the read's again: nothing of a failure was kept.
    expect((await call('/v1/app', { headers: appHeaders(app) })).status).toBe(200);
    expect(await outcome(await call('/v1/app', { headers: appHeaders(suspended) }))).toEqual([403, 'app_suspended']);
    expect(await outcome(await call('/v1/app', { headers: keys[2]! }))).toEqual([401, 'unknown_app']);
  });

  it('the vault gate (the cached read): one batch on a miss, none on a hit; unknown key 401, suspended 403, D1 down 503, nothing of a failure kept', async () => {
    const app = await seedApp();
    const path = '/v1/vault/share-status';
    const post = (key: string, db: D1Database) => call(path, { method: 'POST', headers: vaultHeadersOf(key), body: {}, env: { DB: db } });
    const first = tripsDb();
    const before = await post(app.key, first.db);
    expect(shape(first.trips)[0]).toBe('batch(2)');
    expect(shape(first.trips).filter((s) => s === 'batch(2)' || s === 'row' || s === 'origins')).toEqual(['batch(2)']);
    const second = tripsDb();
    const again = await post(app.key, second.db);
    expect(again.status).toBe(before.status);
    expect(shape(second.trips).filter((s) => s === 'batch(2)' || s === 'row' || s === 'origins')).toEqual([]);

    const unknown = tripsDb();
    expect(await outcome(await post(newKey(), unknown.db))).toEqual([401, 'unknown_app']);
    expect(shape(unknown.trips)).toEqual(['batch(2)']);
    expect(await outcome(await post((await seedApp({ suspendedBy: 2 })).key, env.DB))).toEqual([403, 'app_suspended']);

    const other = await seedApp();
    const down = tripsDb({
      before: () => {
        throw new Error('D1 down');
      },
    });
    expect(await outcome(await post(other.key, down.db))).toEqual([503, 'config_unavailable']);
    // The failure was not kept: the next request reads D1 again, in one batch.
    const after = tripsDb();
    await post(other.key, after.db);
    expect(shape(after.trips)[0]).toBe('batch(2)');
  });
});
