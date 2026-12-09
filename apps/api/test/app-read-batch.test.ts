// `getAppByKey` (src/apps.ts), the read behind every gate, as one round trip to D1 (2026-12-09, D982's dated line):
// its two statements, the app's row and its origins in force, go as one batch. Pinned here:
// - the count: one batch of exactly those two statements, for a known key, an unknown one and every refusal;
// - the answer: what the two statements sent one after the other answer (`appRowByKey`, then `appWithOrigins`), for
//   every kind of key; and for a key without a row the batch's second statement answers no origins at all;
// - the outcomes through the gates: unknown key 401, suspended app 403, a key of the other environment 403;
// - each failure: a batch that fails is never judged, the two statements are sent as before and their own answer or
//   error is the outcome (the first statement's error wins; a key without a row is null without the origins read).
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
    const from = sRow!.sql.slice(sRow!.sql.indexOf('FROM app_keys k'));
    expect(from).toContain('k.key = ?1 AND (k.revoked_at IS NULL OR k.revoked_at > ?2) AND a.deleted_at IS NULL');
    // The same statement but for how the app is named: by the row's id (steps), by the key through `from` (batch).
    expect(sOrigins!.sql).toBe('SELECT origin, frame_only FROM app_origins WHERE app_id = ?1 AND active_from <= ?2');
    expect(bOrigins!.sql).toBe(`SELECT origin, frame_only FROM app_origins WHERE app_id = (SELECT a.id ${from}) AND active_from <= ?2`);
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

  it('two apps’ keys never read each other’s origins', async () => {
    const a = await seedApp({ origins: ['https://only-a.example.com'] });
    const b = await seedApp({ origins: ['https://only-b.example.com'] });
    expect((await getAppByKey(env.DB, a.key))!.origins).toEqual(['https://only-a.example.com']);
    expect((await getAppByKey(env.DB, b.key))!.origins).toEqual(['https://only-b.example.com']);
  });
});

describe('getAppByKey: a batch that fails is answered by the two statements, exactly as before', () => {
  const failBatch = (trip: Trip): void => {
    if (trip.kind === 'batch') throw new Error('batch failed');
  };

  it('the batch alone fails: the row, then the origins, and the app as before (never the batch’s error)', async () => {
    const now = Date.now();
    const app = await appWithEveryOrigin(now + 60_000);
    const { db, trips } = tripsDb({ before: failBatch });
    expect(await getAppByKey(db, app.key, now)).toEqual(await bySteps(app.key, now));
    expect(shape(trips)).toEqual(['batch(2)', 'row', 'origins']);
    // The statements as they were before the batch: the origins by the row's id.
    expect((trips[2] as Extract<Trip, { kind: 'statement' }>).params).toEqual([app.id, now]);
  });

  it('the first statement fails too: its error is the outcome, and the origins are never asked for', async () => {
    const app = await seedApp();
    const { db, trips } = tripsDb({
      before: (trip) => {
        if (trip.kind === 'batch') throw new Error('batch failed');
        if (trip.sql.includes(ROW)) throw new Error('row failed');
        throw new Error('origins failed');
      },
    });
    await expect(getAppByKey(db, app.key)).rejects.toThrow('row failed');
    expect(shape(trips)).toEqual(['batch(2)', 'row']);
  });

  it('the row is read and the origins fail: the origins’ error is the outcome', async () => {
    const app = await seedApp();
    const { db, trips } = tripsDb({
      before: (trip) => {
        if (trip.kind === 'batch') throw new Error('batch failed');
        if (trip.sql.includes(ORIGINS)) throw new Error('origins failed');
      },
    });
    await expect(getAppByKey(db, app.key)).rejects.toThrow('origins failed');
    expect(shape(trips)).toEqual(['batch(2)', 'row', 'origins']);
  });

  it('a key without a row while the origins can’t be read: still null (unknown_app), the origins never asked for outside the batch', async () => {
    const { db, trips } = tripsDb({
      before: (trip) => {
        if (trip.kind === 'batch') throw new Error('batch failed');
        if (trip.sql.includes(ORIGINS)) throw new Error('origins failed');
      },
    });
    expect(await getAppByKey(db, newKey())).toBeNull();
    expect(shape(trips)).toEqual(['batch(2)', 'row']);
  });

  it('the real D1 refusing the batch’s second statement refuses the whole batch, which falls back the same way', async () => {
    const now = Date.now();
    const app = await appWithEveryOrigin(now + 60_000);
    // The second statement replaced by one D1 can't run (no such column): the batch is one transaction, all or none.
    const rewrite = (stmts: D1PreparedStatement[]) => [stmts[0]!, env.DB.prepare('SELECT no_such_column FROM app_origins')];
    await expect(env.DB.batch(rewrite([env.DB.prepare('SELECT 1')]))).rejects.toThrow(/no_such_column|no such column/iu);
    const known = tripsDb({ rewrite });
    expect(await getAppByKey(known.db, app.key, now)).toEqual(await bySteps(app.key, now));
    expect(shape(known.trips)).toEqual(['batch(2)', 'row', 'origins']);
    const unknown = tripsDb({ rewrite });
    expect(await getAppByKey(unknown.db, newKey(), now)).toBeNull();
    expect(shape(unknown.trips)).toEqual(['batch(2)', 'row']);
  });

  it('D1 down for everything: one batch, then the first statement, whose error is thrown', async () => {
    const { db, trips } = tripsDb({
      before: (trip) => {
        throw new Error(trip.kind === 'batch' ? 'D1 down (batch)' : 'D1 down (statement)');
      },
    });
    await expect(getAppByKey(db, newKey())).rejects.toThrow('D1 down (statement)');
    expect(shape(trips)).toEqual(['batch(2)', 'row']);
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

  it('the relay gate’s failures: 503 config_unavailable when the read can’t be made; a failed batch alone changes no answer', async () => {
    const app = await seedApp();
    chain({ [`${uid()}.apps.googleusercontent.com`]: app.scope });
    const down = tripsDb({
      before: () => {
        throw new Error('D1 down');
      },
    });
    for (const headers of [appHeaders(app), { 'x-hana-key': newKey(), origin: ORIGIN }]) expect(await outcome(await call('/v1/app', { headers, env: { DB: down.db } }))).toEqual([503, 'config_unavailable']);
    // The origins unreadable (batch and statement): a known app is 503, an unknown key is still 401, as before.
    const noOrigins = () =>
      tripsDb({
        before: (trip) => {
          if (trip.kind === 'batch' || trip.sql.includes(ORIGINS)) throw new Error('origins unreadable');
        },
      });
    expect(await outcome(await call('/v1/app', { headers: appHeaders(app), env: { DB: noOrigins().db } }))).toEqual([503, 'config_unavailable']);
    expect(await outcome(await call('/v1/app', { headers: { 'x-hana-key': newKey(), origin: ORIGIN }, env: { DB: noOrigins().db } }))).toEqual([401, 'unknown_app']);
    // Only the batch fails: 200, 401 and 403 as without the failure.
    const batchOnly = () =>
      tripsDb({
        before: (trip) => {
          if (trip.kind === 'batch' && trip.statements.some((s) => s.sql.includes(ROW))) throw new Error('batch failed');
        },
      });
    expect((await call('/v1/app', { headers: appHeaders(app), env: { DB: batchOnly().db } })).status).toBe(200);
    expect(await outcome(await call('/v1/app', { headers: { 'x-hana-key': newKey(), origin: ORIGIN }, env: { DB: batchOnly().db } }))).toEqual([401, 'unknown_app']);
    expect(await outcome(await call('/v1/app', { headers: appHeaders(await seedApp({ suspendedBy: 4 })), env: { DB: batchOnly().db } }))).toEqual([403, 'app_suspended']);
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
