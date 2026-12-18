// The platform usage report's shared rules (src/platform-usage.ts, D1132 phase 2): the query (defaults, the ranges at
// and past their limits, the cursor), the allowlisted row, and the stale rule.
import { describe, expect, it } from 'vitest';
import { PILOT_SIGNATURE_CHAINS, PLATFORM_QUERY_RE, platformUsagePilotRow, platformUsagePilotSignatures, platformUsageRow, PLATFORM_USAGE_LIMITS, ROLLUP_STALE_MS, parsePlatformUsageQuery, platformUsageCursor, platformUsageMonths, platformUsageRowOf, platformUsageStale } from '../src/index.ts';

const NOW = Date.parse('2026-12-17T10:00:00Z');
const parse = (q: string, now = NOW) => parsePlatformUsageQuery(new URLSearchParams(q), now);

describe('parsePlatformUsageQuery', () => {
  it('defaults: by day, the last 30 days to today (UTC); by month, the last 12 months to `to`', () => {
    expect(parse('')).toEqual({ ok: true, query: { from: '2026-11-18', to: '2026-12-17', by: 'day', after: null } });
    expect(parse('by=month')).toEqual({ ok: true, query: { from: '2026-01-01', to: '2026-12-17', by: 'month', after: null } });
    expect(parse('by=month&to=2026-02-10')).toMatchObject({ ok: true, query: { from: '2025-03-01', to: '2026-02-10' } });
    expect(parse('to=2026-03-01')).toMatchObject({ ok: true, query: { from: '2026-01-31' } });
    // Just after midnight UTC: today is the new day.
    expect(parse('', Date.parse('2026-12-18T00:00:01Z'))).toMatchObject({ ok: true, query: { to: '2026-12-18' } });
  });

  it('ranges at their limits pass; one past is refused', () => {
    expect(parse('from=2026-08-01&to=2026-10-31').ok).toBe(true); // 92 days
    expect(parse('from=2026-07-31&to=2026-10-31')).toEqual({ ok: false, error: `by=day reads at most ${PLATFORM_USAGE_LIMITS.maxDays} days` });
    expect(parse('from=2024-11-30&to=2026-11-01&by=month').ok).toBe(true); // 25 months
    expect(parse('from=2024-10-31&to=2026-11-01&by=month').ok).toBe(false);
    expect(parse('from=2026-11-02&to=2026-11-01').ok).toBe(false);
    expect(parse('from=2026-11-01&to=2026-11-01').ok).toBe(true);
  });

  it('refuses anything else: other names, a name twice, not a real day, another by, a cursor of the other kind', () => {
    for (const q of ['scopeId=x', 'from=2026-11-01&from=2026-11-02', 'from=2026-02-29', 'to=2026-13-01', 'from=2026-1-01', 'by=week', 'cursor=app_x', 'cursor=app_abc_2026-11&by=day', 'cursor=app_abc_2026-11-01&by=month', 'cursor=app_a_b_2026-11-01']) {
      expect(parse(q).ok, q).toBe(false);
    }
  });

  it('PR 505’s review: a computed `from` must be a real day too, so the range caps always apply', () => {
    // 29 days or 11 months before year 0's first days is no day of the form: refused, never a range the caps can't measure.
    expect(parse('to=0000-01-05')).toEqual({ ok: false, error: 'from is a UTC day, YYYY-MM-DD' });
    expect(parse('to=0000-01-05&by=month')).toEqual({ ok: false, error: 'from is a UTC day, YYYY-MM-DD' });
    expect(parse('to=0000-11-30&by=month')).toEqual({ ok: false, error: 'from is a UTC day, YYYY-MM-DD' });
    // The first `to` whose computed `from` is real: accepted, within the caps.
    expect(parse('to=0000-01-30')).toEqual({ ok: true, query: { from: '0000-01-01', to: '0000-01-30', by: 'day', after: null } });
    expect(parse('to=0000-12-01&by=month')).toEqual({ ok: true, query: { from: '0000-01-01', to: '0000-12-01', by: 'month', after: null } });
    expect(parse('to=0000-01-05&from=0000-01-01')).toMatchObject({ ok: true });
  });

  it('platformUsageMonths: every month of the range, in order', () => {
    expect(platformUsageMonths('2024-11-30', '2025-02-01')).toEqual(['2024-11', '2024-12', '2025-01', '2025-02']);
    expect(platformUsageMonths('2026-11-01', '2026-11-30')).toEqual(['2026-11']);
    expect(platformUsageMonths('2024-11-01', '2026-11-30')).toHaveLength(PLATFORM_USAGE_LIMITS.maxMonths);
  });

  it('the cursor round-trips, and every query it makes still fits PLATFORM_QUERY_RE', () => {
    const app = `app_${'z'.repeat(64)}`;
    const c = platformUsageCursor(app, '2026-11-01');
    expect(parse(`cursor=${c}`)).toMatchObject({ ok: true, query: { after: { appId: app, period: '2026-11-01' } } });
    expect(parse(`cursor=${platformUsageCursor(app, '2026-11')}&by=month`)).toMatchObject({ ok: true, query: { after: { appId: app, period: '2026-11' } } });
    expect(PLATFORM_QUERY_RE.test(`?from=2026-01-01&to=2026-12-31&by=month&cursor=${platformUsageCursor(app, '2026-11')}`)).toBe(true);
  });
});

describe('platformUsageRowOf', () => {
  const sql = {
    app_id: 'app_abc',
    period: '2026-11-01',
    environment: 'test',
    final: 1,
    sign_ins: 1,
    wallet_opens: 2,
    unlocks: 3,
    sign_outs: 4,
    new_users: 5,
    active_users: 6,
    identity_tokens: 7,
    rejected: 8,
    errors: 9,
    failures_json: '{"rate_limited":8,"internal":9}',
    approvals_json: null as string | null,
    pilot_json: null as string | null,
  };
  const NOW = Date.parse('2026-12-17T12:00:00Z');
  it('names every field; anything else the read gives never appears', () => {
    expect(platformUsageRowOf({ ...sql, ...({ org_id: 'org_x', scope_id: 's1', uid: 'u1_x' } as object) }, NOW)).toEqual({
      appId: 'app_abc',
      environment: 'test',
      period: '2026-11-01',
      final: true,
      signIns: 1,
      walletOpens: 2,
      unlocks: 3,
      signOuts: 4,
      newUsers: 5,
      activeUsers: 6,
      identityTokens: 7,
      failed: { rejected: 8, error: 9, byCode: { rate_limited: 8, internal: 9 } },
      approvals: { reportedByBrowser: true, rows: [] },
      pilotSignatures: { reportedByBrowser: true, rows: [] },
    });
  });
  it('throws on a row out of shape (a negative or fractional count, a code that isn’t one, another environment)', () => {
    for (const bad of [{ sign_ins: -1 }, { unlocks: 1.5 }, { failures_json: '{"Bad Code":1}' }, { failures_json: '[]' }, { environment: 'mainnet' }, { app_id: 'org_x' }]) {
      expect(() => platformUsageRowOf({ ...sql, ...bad } as typeof sql, NOW), JSON.stringify(bad)).toThrow();
    }
  });
  it('phase 3: the approvals block from the stored object, always marked reportedByBrowser, by chain then kind whatever the stored order, each row named field by field', () => {
    // Stored out of order; a count past the four is never read.
    const approvals = { 'stellar:stellar_tx': [0, 0, 0, 4], 'evm:evm_tx': [3, 2, 1, 0] };
    const row = platformUsageRowOf({ ...sql, approvals_json: JSON.stringify(approvals) }, NOW);
    expect(row.approvals).toEqual({
      reportedByBrowser: true,
      rows: [
        { chain: 'evm', kind: 'evm_tx', shown: 3, approved: 2, rejected: 1, auto: 0 },
        { chain: 'stellar', kind: 'stellar_tx', shown: 0, approved: 0, rejected: 0, auto: 4 },
      ],
    });
    expect(platformUsageRowOf({ ...sql, approvals_json: '{}' }, NOW).approvals).toEqual({ reportedByBrowser: true, rows: [] });
  });
  it('phase 3: an approvals entry out of shape throws (another chain, a kind not of the form, no colon, a negative or fractional count, a count missing or extra, not an object)', () => {
    const bad: Record<string, unknown>[] = [
      { 'bitcoin:btc_tx': [1, 0, 0, 0] },
      { 'evm:Evm Tx': [1, 0, 0, 0] },
      { 'evm:1x': [1, 0, 0, 0] },
      { [`evm:${'k'.repeat(33)}`]: [1, 0, 0, 0] },
      { evm_tx: [1, 0, 0, 0] },
      { 'evm:evm_tx': [-1, 0, 0, 0] },
      { 'evm:evm_tx': [0.5, 0, 0, 0] },
      { 'evm:evm_tx': [1, 0, 0] },
      { 'evm:evm_tx': [1, 0, 0, 0, 0] },
      { 'evm:evm_tx': ['1', 0, 0, 0] },
      { 'evm:evm_tx': { shown: 1 } },
    ];
    for (const b of bad) expect(() => platformUsageRowOf({ ...sql, approvals_json: JSON.stringify(b) }, NOW), JSON.stringify(b)).toThrow();
    expect(() => platformUsageRowOf({ ...sql, approvals_json: '[{"chain":"evm","kind":"evm_tx","shown":1,"approved":0,"rejected":0,"auto":0}]' }, NOW)).toThrow();
    expect(() => platformUsageRowOf({ ...sql, approvals_json: JSON.stringify(Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`evm:k${i}`, [1, 0, 0, 0]]))) }, NOW)).toThrow();
  });
  it('phase 3: a period with approvals and no ledger row: zeros for the ledger’s counts, final by the roll-up’s 3 open days', () => {
    const none = { ...sql, final: null, sign_ins: null, wallet_opens: null, unlocks: null, sign_outs: null, new_users: null, active_users: null, identity_tokens: null, rejected: null, errors: null, failures_json: null };
    const at = (period: string) => platformUsageRowOf({ ...none, period }, NOW);
    expect(at('2026-12-13')).toMatchObject({ final: true, signIns: 0, walletOpens: 0, unlocks: 0, signOuts: 0, newUsers: 0, activeUsers: 0, identityTokens: 0, failed: { rejected: 0, error: 0, byCode: {} } });
    expect(at('2026-12-14').final).toBe(true);
    expect(at('2026-12-15').final).toBe(false);
    expect(at('2026-11').final).toBe(true);
    expect(at('2026-12').final).toBe(false);
  });
});

describe('platformUsageStale', () => {
  it('6 hours with no good run since the last good one, or since the state row exists when none was', () => {
    expect(platformUsageStale({ ok_at: NOW - ROLLUP_STALE_MS + 1, created_at: 1 }, NOW)).toBe(false);
    expect(platformUsageStale({ ok_at: NOW - ROLLUP_STALE_MS, created_at: 1 }, NOW)).toBe(true);
    expect(platformUsageStale({ ok_at: null, created_at: NOW - ROLLUP_STALE_MS }, NOW)).toBe(true);
    expect(platformUsageStale({ ok_at: null, created_at: NOW - 1 }, NOW)).toBe(false);
    expect(platformUsageStale(null, NOW)).toBe(false);
  });
});

describe('pilotSignatures (D1158, phase 4)', () => {
  const NOW = Date.parse('2026-12-17T12:00:00Z');
  const sql = {
    app_id: 'app_abc', period: '2026-11-01', environment: 'test', final: 1, sign_ins: 0, wallet_opens: 0, unlocks: 0, sign_outs: 0, new_users: 0,
    active_users: 0, identity_tokens: 0, rejected: 0, errors: 0, failures_json: '{}', approvals_json: null, pilot_json: null as string | null,
  };
  const of = (pilot: string | null) => platformUsageRowOf({ ...sql, pilot_json: pilot }, NOW).pilotSignatures;

  it('counts by chain, in the chains’ order whatever the stored order; every chain a signature can carry; none: an empty block', () => {
    expect(PILOT_SIGNATURE_CHAINS).toEqual(['evm', 'stellar']);
    expect(of('{"stellar":2,"evm":7}')).toEqual({ reportedByBrowser: true, rows: [{ chain: 'evm', n: 7 }, { chain: 'stellar', n: 2 }] });
    for (const chain of PILOT_SIGNATURE_CHAINS) expect(of(JSON.stringify({ [chain]: 1 })).rows).toEqual([{ chain, n: 1 }]);
    expect(of('{}')).toEqual({ reportedByBrowser: true, rows: [] });
    expect(of(null)).toEqual({ reportedByBrowser: true, rows: [] });
  });

  it('the schema: a row is a chain and a count, nothing else; an amount, an address, a user, a hash or a network is refused', () => {
    expect(Object.keys(platformUsagePilotRow.shape).sort()).toEqual(['chain', 'n']);
    expect(Object.keys(platformUsagePilotSignatures.shape).sort()).toEqual(['reportedByBrowser', 'rows']);
    expect(Object.keys(platformUsageRow.shape)).toContain('pilotSignatures');
    for (const extra of [{ usdMicros: 1 }, { amount: '1.00' }, { address: '0xab' }, { userId: 'hu_x' }, { txHash: '0x1' }, { network: '8453' }]) {
      expect(platformUsagePilotRow.safeParse({ chain: 'evm', n: 1, ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
    expect(platformUsagePilotSignatures.safeParse({ reportedByBrowser: true, rows: [], usdMicros: 5 }).success).toBe(false);
    expect(platformUsagePilotSignatures.safeParse({ reportedByBrowser: false, rows: [] }).success).toBe(false);
  });

  it('throws on a stored object out of shape: a member not a chain (an amount among them), a count not a positive integer, not an object', () => {
    for (const bad of ['{"usd_micros":4900000}', '{"evm":1,"usd":5}', '{"near":1}', '{"evm":0}', '{"evm":-1}', '{"evm":1.5}', '{"evm":"1"}', '{"evm":{"n":1}}', '[1]', '"evm"', '1']) {
      expect(() => of(bad), bad).toThrow();
    }
  });
});
