// The per-app usage roll-up's shared rules (src/usage-rollup.ts, D1132): the window an hourly run reads, when a day or
// a month is final, the failures cap, the row check, and the D1 statements (run here on SQLite against a minimal
// `apps` and the real `app_usage_days` of API migration 0054).
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  ROLLUP_APPS_PER_RUN,
  ROLLUP_CATCH_UP_DAYS,
  ROLLUP_FAILURES_MAX_CHARS,
  ROLLUP_OPEN_DAYS,
  capFailures,
  finalThrough,
  finalizeUsageDaysSql,
  isFinalPeriod,
  isUtcDay,
  rollupSlice,
  rollupStateCode,
  rollupWindow,
  sqlText,
  upsertUsageDaysSql,
  usageDayRowOf,
} from '../src/index.ts';

const at = (iso: string) => Date.parse(iso);
const DAY = 86_400_000;

describe('rollupWindow and finalThrough', () => {
  it('reads today − 3 to today and the current month, the previous one too through the 4th', () => {
    expect(ROLLUP_OPEN_DAYS).toBe(3);
    expect(rollupWindow(at('2031-03-02T10:00:00Z'))).toEqual({ dayFrom: '2031-02-27', monthFrom: '2031-02-01', to: '2031-03-02' });
    expect(rollupWindow(at('2031-03-04T23:59:59Z'))).toEqual({ dayFrom: '2031-03-01', monthFrom: '2031-02-01', to: '2031-03-04' });
    expect(rollupWindow(at('2031-03-05T00:00:00Z'))).toEqual({ dayFrom: '2031-03-02', monthFrom: '2031-03-01', to: '2031-03-05' });
    expect(rollupWindow(at('2031-01-01T00:00:00Z'))).toEqual({ dayFrom: '2030-12-29', monthFrom: '2030-12-01', to: '2031-01-01' });
    expect(rollupWindow(at('2032-03-01T00:00:00Z'))).toEqual({ dayFrom: '2032-02-27', monthFrom: '2032-02-01', to: '2032-03-01' });
  });

  it('after an outage, reads from the last good run’s window, at most 7 days back; a last run in the future is ignored', () => {
    const now = at('2031-03-10T10:00:00Z');
    expect(rollupWindow(now, now - 5 * DAY)).toEqual({ dayFrom: '2031-03-02', monthFrom: '2031-03-01', to: '2031-03-10' });
    expect(rollupWindow(now, at('2031-03-03T00:00:00Z'))).toEqual({ dayFrom: '2031-02-28', monthFrom: '2031-02-01', to: '2031-03-10' });
    expect(ROLLUP_CATCH_UP_DAYS).toBe(7);
    expect(rollupWindow(now, now - 400 * DAY)).toEqual(rollupWindow(now, now - 7 * DAY));
    expect(rollupWindow(now, now - 400 * DAY).dayFrom).toBe('2031-02-28');
    expect(rollupWindow(now, now + DAY)).toEqual(rollupWindow(now));
    expect(rollupWindow(now, now - 60_000)).toEqual(rollupWindow(now));
    // With the apps in slices, from the slice's previous turn: `slices` − 1 hours before the last good run.
    expect(rollupWindow(at('2031-03-10T00:30:00Z'), at('2031-03-09T23:30:00Z'), 3).dayFrom).toBe('2031-03-06');
  });

  it('a run reads at most 40 apps: the slice of its hour, each slice in turn', () => {
    expect(ROLLUP_APPS_PER_RUN).toBe(40);
    const apps = Array.from({ length: 95 }, (_, i) => i);
    const h = at('2031-03-10T00:00:00Z');
    const seen = [0, 1, 2].map((k) => rollupSlice(apps, h + k * 3_600_000));
    expect(seen.map((x) => x.slices)).toEqual([3, 3, 3]);
    expect(seen.flatMap((x) => x.apps).sort((a, b) => a - b)).toEqual(apps);
    expect(Math.max(...seen.map((x) => x.apps.length))).toBe(40);
    expect(rollupSlice(apps.slice(0, 40), h)).toEqual({ apps: apps.slice(0, 40), slices: 1 });
    expect(rollupSlice([], h)).toEqual({ apps: [], slices: 1 });
  });

  it('a failure code is stored lower case within the state CHECK (a SQLSTATE may hold capitals)', () => {
    expect(rollupStateCode('pg_57P01')).toBe('pg_57p01');
    expect(rollupStateCode('pg_XX000')).toBe('pg_xx000');
    expect(rollupStateCode('connection')).toBe('connection');
    expect(rollupStateCode('a-b c')).toBe('a_b_c');
    expect(rollupStateCode('x'.repeat(80))).toHaveLength(64);
    expect(rollupStateCode('')).toBe('unknown');
  });

  it('a day is final from D+3, a month from the 4th of the next; the window’s first day and the final day are the same', () => {
    expect(finalThrough(at('2031-03-10T00:00:00Z'))).toEqual({ day: '2031-03-07', month: '2031-02' });
    expect(finalThrough(at('2031-03-03T23:59:59Z'))).toEqual({ day: '2031-02-28', month: '2031-01' });
    expect(finalThrough(at('2031-03-04T00:00:00Z'))).toEqual({ day: '2031-03-01', month: '2031-02' });
    expect(finalThrough(at('2031-01-02T00:00:00Z'))).toEqual({ day: '2030-12-30', month: '2030-11' });
    for (const iso of ['2031-03-01T00:00:00Z', '2031-03-04T12:00:00Z', '2031-07-31T23:00:00Z']) expect(rollupWindow(at(iso)).dayFrom).toBe(finalThrough(at(iso)).day);
    expect(isFinalPeriod('2031-03-07', at('2031-03-10T00:00:00Z'))).toBe(true);
    expect(isFinalPeriod('2031-03-08', at('2031-03-10T23:59:59Z'))).toBe(false);
    expect(isFinalPeriod('2031-02', at('2031-03-04T00:00:00Z'))).toBe(true);
    expect(isFinalPeriod('2031-02', at('2031-03-03T23:59:59Z'))).toBe(false);
    expect(() => isFinalPeriod('2031', 0)).toThrow(TypeError);
    expect(isUtcDay('2031-02-29')).toBe(false);
    expect(isUtcDay('2032-02-29')).toBe(true);
  });
});

describe('capFailures', () => {
  it('keeps the 30 largest codes (ties by code), the rest and any non-code key under `other`, keys sorted', () => {
    const many = Object.fromEntries(Array.from({ length: 35 }, (_, i) => [`code_${String(i).padStart(2, '0')}`, i < 5 ? 7 : 100 - i]));
    const out = capFailures({ ...many, other: 2, 'Not A Code': 1, zero: 0 });
    expect(Object.keys(out)).toHaveLength(31);
    expect(Object.keys(out)).toEqual([...Object.keys(out)].sort());
    expect(out.other).toBe(2 + 1 + 7 * 5);
    expect(out.zero).toBeUndefined();
    expect(capFailures({ b: 1, a: 1 })).toEqual({ a: 1, b: 1 });
    expect(JSON.stringify(capFailures({ b: 1, a: 1 }))).toBe('{"a":1,"b":1}');
    expect(capFailures(null)).toEqual({});
    expect(capFailures({ a: '5' })).toEqual({ a: 5 });
  });

  it('stays within 2048 characters with long codes; refuses a count that isn’t one, or an array', () => {
    const long = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`c${String(i).padStart(2, '0')}_${'x'.repeat(60)}`, 1_000_000_000 + i]));
    const out = capFailures(long);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(ROLLUP_FAILURES_MAX_CHARS);
    expect(Object.values(out).reduce((s, n) => s + n, 0)).toBe(Object.values(long).reduce((s, n) => s + n, 0));
    for (const bad of [{ a: -1 }, { a: 1.5 }, { a: 'x' }, { a: 1e13 }, [1], 'x']) expect(() => capFailures(bad), JSON.stringify(bad)).toThrow(TypeError);
  });
});

describe('usageDayRowOf', () => {
  const r = { org_id: 'org_a', period: '2031-03-08', app_id: 'app_a', sign_ins: '3', wallet_opens: 2, unlocks: '1', sign_outs: '0', new_users: '1', active_users: '2', identity_tokens: '4', rejected: '1', errors: '0', failures: { rate_limited: 1 } };
  it('turns the ledger’s text counts into numbers and marks it final by the run’s clock', () => {
    expect(usageDayRowOf(r, at('2031-03-10T00:00:00Z'))).toEqual({ ...r, wallet_opens: 2, sign_ins: 3, unlocks: 1, sign_outs: 0, new_users: 1, active_users: 2, identity_tokens: 4, rejected: 1, errors: 0, final: 0 });
    expect(usageDayRowOf(r, at('2031-03-11T00:00:00Z')).final).toBe(1);
    expect(usageDayRowOf({ ...r, period: '2031-02', failures: '{"x":1}' }, at('2031-03-04T00:00:00Z'))).toMatchObject({ failures: { x: 1 }, final: 1 });
  });

  it('refuses anything out of shape', () => {
    const now = at('2031-03-10T00:00:00Z');
    for (const bad of [{ app_id: 'u1' }, { app_id: `app_${'a'.repeat(77)}` }, { org_id: 'legacy' }, { period: '2031-02-30' }, { period: '2031-13' }, { period: '2031' }, { sign_ins: '-1' }, { errors: '01' }, { new_users: null }, { failures: [1] }]) {
      expect(() => usageDayRowOf({ ...r, ...bad } as never, now), JSON.stringify(bad)).toThrow();
    }
  });
});

describe('the D1 statements, on SQLite with migration 0054', () => {
  function db(): DatabaseSync {
    const d = new DatabaseSync(':memory:');
    d.exec("CREATE TABLE apps (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, scope_id TEXT NOT NULL, created_by_kind TEXT NOT NULL, deleted_at INTEGER); CREATE TABLE security_events (id TEXT PRIMARY KEY, detected_at INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('x')), org_id TEXT, app_id TEXT, scope_id TEXT, detail_json TEXT NOT NULL, notified_at INTEGER);");
    d.exec("CREATE INDEX security_events_unnotified ON security_events (notified_at); CREATE INDEX security_events_kind_scope ON security_events (kind, scope_id, detected_at);");
    const sql = readFileSync(new URL('../../../apps/api/migrations/0054_app_usage_days.sql', import.meta.url), 'utf8');
    d.exec(sql);
    d.exec("INSERT INTO apps VALUES ('app_a', 'org_a', 's_a', 'platform', NULL), ('app_h', 'org_a', 's_a', 'hana', NULL), ('app_d', 'org_a', 's_a', 'platform', 1)");
    return d;
  }
  const row = (o: Record<string, unknown> = {}) => usageDayRowOf({ org_id: 'org_a', period: '2031-03-08', app_id: 'app_a', sign_ins: 3, wallet_opens: 2, unlocks: 1, sign_outs: 0, new_users: 1, active_users: 2, identity_tokens: 4, rejected: 1, errors: 0, failures: { b: 1, a: 2 }, ...o }, at('2031-03-09T00:00:00Z'));
  const upsert = (d: DatabaseSync, rows: unknown[], t: number) => d.prepare(upsertUsageDaysSql('?1', '?2')).run(JSON.stringify(rows), t).changes;

  it('writes live platform apps’ rows, nothing unchanged, and never a final row; the literal form for wrangler is the same', () => {
    const d = db();
    expect(upsert(d, [row(), row({ app_id: 'app_h' }), row({ app_id: 'app_d' }), row({ org_id: 'org_b' })], 5)).toBe(1);
    expect(d.prepare('SELECT app_id, scope_id, failures_json, computed_at, final FROM app_usage_days').all()).toEqual([{ app_id: 'app_a', scope_id: 's_a', failures_json: '{"a":2,"b":1}', computed_at: 5, final: 0 }]);
    expect(upsert(d, [row()], 6)).toBe(0);
    expect(upsert(d, [row({ sign_ins: 4 })], 7)).toBe(1);
    const fin = d.prepare(finalizeUsageDaysSql('?1', '?2', '?3', '?4', '?5'));
    expect(fin.run('2031-03-09', '2031-03-09', '2031-02', '2031-02', '["app_a"]').changes).toBe(0);
    // An app the run didn't read keeps its open row.
    expect(fin.run('2031-03-01', '2031-03-08', '2031-02', '2031-02', '["app_h","app_x"]').changes).toBe(0);
    expect(fin.run('2031-03-01', '2031-03-08', '2031-02', '2031-02', '["app_a"]').changes).toBe(1);
    expect(upsert(d, [row({ sign_ins: 5 })], 8)).toBe(0);
    expect(d.prepare('SELECT sign_ins, computed_at, final FROM app_usage_days').get()).toEqual({ sign_ins: 4, computed_at: 7, final: 1 });
    const lit = d.prepare(upsertUsageDaysSql(sqlText(JSON.stringify([row({ period: '2031-03-09', failures: { "it's": 1 } })])), '9'));
    expect(lit.run().changes).toBe(1);
    expect(sqlText("a'b")).toBe("'a''b'");
  });
});
