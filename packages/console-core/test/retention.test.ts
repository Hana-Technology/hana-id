// Retention's shared pieces (src/retention.ts; batch C13, D360–D369): the D90 cutoffs as the SQL triggers compute them
// (SQLite's `'-N months'`: an overflowing day rolls forward) and the retention RPCs' inputs.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  AUDIT_KEEP_MONTHS,
  DELETED_APP_GRACE_MS,
  USAGE_DAYS_KEEP_MONTHS,
  USER_EVENTS_KEEP_MONTHS,
  auditCutoff,
  deletedAppCutoff,
  deletedAppsInput,
  monthsBefore,
  purgeAuditInput,
  purgeDirectoryInput,
  purgeUsageDaysInput,
  purgeUserEventsInput,
  usageDaysCutoff,
  userEventsCutoff,
} from '../src/index.ts';

const ctx = { actor: { kind: 'system' as const, id: 'admin-cron' }, requestId: 'cron_12345678', clientIp: '0.0.0.0' };

describe('the cutoffs', () => {
  it('monthsBefore matches SQLite’s date arithmetic, end-of-month overflow included', () => {
    const db = new DatabaseSync(':memory:');
    const sqlite = (iso: string, k: number) => Date.parse(`${(db.prepare(`SELECT datetime(?, ?) AS d`).get(iso, `-${k} months`) as { d: string }).d.replace(' ', 'T')}Z`);
    for (const iso of ['2031-03-31T12:34:56Z', '2031-01-15T00:00:00Z', '2032-02-29T23:59:59Z', '2031-12-31T01:00:00Z', '2031-05-31T00:00:00Z']) {
      for (const k of [1, 12, 24, 60]) expect(monthsBefore(Date.parse(iso), k), `${iso} -${k}`).toBe(sqlite(iso.replace('Z', ''), k));
    }
    expect(new Date(monthsBefore(Date.parse('2031-03-31T00:00:00Z'), 1)).toISOString()).toBe('2031-03-03T00:00:00.000Z');
  });

  it('the audit cutoff is 60 months back; deleted apps wait 30 days', () => {
    const now = Date.parse('2031-07-15T01:00:00Z');
    expect(AUDIT_KEEP_MONTHS).toBe(60);
    expect(new Date(auditCutoff(now)).toISOString()).toBe('2026-07-15T01:00:00.000Z');
    expect(deletedAppCutoff(now)).toBe(now - 30 * 86_400_000);
    expect(DELETED_APP_GRACE_MS).toBe(30 * 86_400_000);
  });

  it('user events (key exports, mainnet demo signatures) are kept 24 months, as the ledger keeps a uid on raw usage', () => {
    const now = Date.parse('2031-07-15T01:00:00Z');
    expect(USER_EVENTS_KEEP_MONTHS).toBe(24);
    expect(new Date(userEventsCutoff(now)).toISOString()).toBe('2029-07-15T01:00:00.000Z');
    // SQLite's arithmetic, as the API's clamp computes it: an overflowing day rolls forward.
    expect(new Date(userEventsCutoff(Date.parse('2032-02-29T00:00:00Z'))).toISOString()).toBe('2030-03-01T00:00:00.000Z');
  });

  it('the per-app usage roll-up is kept 25 months (D1132): two whole years back and the month before them', () => {
    const now = Date.parse('2031-07-15T01:00:00Z');
    expect(USAGE_DAYS_KEEP_MONTHS).toBe(25);
    expect(new Date(usageDaysCutoff(now)).toISOString()).toBe('2029-06-15T01:00:00.000Z');
    expect(usageDaysCutoff(now)).toBe(monthsBefore(now, 25));
  });
});

describe('the retention RPC inputs', () => {
  it('take a time and a batch of 1–1000; deletedApps a cursor of a deletion time and an app id; nothing else', () => {
    expect(purgeAuditInput.safeParse({ ...ctx, before: 1, limit: 500 }).success).toBe(true);
    for (const limit of [0, 1001, 1.5]) expect(purgeAuditInput.safeParse({ ...ctx, before: 1, limit }).success, String(limit)).toBe(false);
    expect(purgeAuditInput.safeParse({ ...ctx, before: -1, limit: 1 }).success).toBe(false);
    expect(purgeAuditInput.safeParse({ ...ctx, before: 1, limit: 1, extra: true }).success).toBe(false);
    expect(purgeDirectoryInput.safeParse({ ...ctx, before: 1, limit: 1000 }).success).toBe(true);
    expect(purgeUserEventsInput.safeParse({ ...ctx, before: 1, deletedBefore: 2, limit: 500 }).success).toBe(true);
    expect(purgeUserEventsInput.safeParse({ ...ctx, before: 1, limit: 500 }).success).toBe(false);
    expect(purgeUserEventsInput.safeParse({ ...ctx, before: 1, deletedBefore: -1, limit: 500 }).success).toBe(false);
    expect(purgeUserEventsInput.safeParse({ ...ctx, before: 1, deletedBefore: 2, limit: 1001 }).success).toBe(false);
    expect(purgeUserEventsInput.safeParse({ ...ctx, before: 1, deletedBefore: 2, limit: 1, userId: 'hu_x' }).success).toBe(false);
    expect(purgeUsageDaysInput.safeParse({ ...ctx, before: 1, deletedBefore: 2, limit: 500 }).success).toBe(true);
    expect(purgeUsageDaysInput.safeParse({ ...ctx, before: 1, limit: 500 }).success).toBe(false);
    expect(purgeUsageDaysInput.safeParse({ ...ctx, before: 1, deletedBefore: 2, limit: 1001 }).success).toBe(false);
    expect(purgeUsageDaysInput.safeParse({ ...ctx, before: 1, deletedBefore: 2, limit: 1, appId: 'app_x' }).success).toBe(false);
    expect(deletedAppsInput.safeParse({ ...ctx, before: 1 }).success).toBe(true);
    expect(deletedAppsInput.safeParse({ ...ctx, before: 1, after: '1730000000000:app_abc', limit: 10 }).success).toBe(true);
    for (const after of ['', 'x:app_a', '1:usr_a', '01:app_a', '1:app_a;DROP']) expect(deletedAppsInput.safeParse({ ...ctx, before: 1, after }).success, after).toBe(false);
  });
});
