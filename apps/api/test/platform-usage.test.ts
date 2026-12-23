// D1132, phase 2 (src/platform/usage.ts): the platform API's usage report through the real request handler, signed with
// a key in force. The reach (another org's apps, staff-made apps, a deleted app, an app on a scope the key doesn't name:
// `not_found` on the one-app route exactly as for an app that doesn't exist, absent from the list); the read's own
// filters (a deleted app and the switch off hold inside the statement too, PR 496's review); two orgs' answers never
// naming each other's apps; nothing personal in an answer; the allowlist (exactly the schema's keys, a column the read
// gains never leaving); open and final rows; `asOf` and the stale notice; no usage ledger in the env; never touching
// the usage ledger (no Neon wake-up); each route within its D1 cost; the report's own windows (10 a minute, 300 a UTC
// day) with app operations still working past them; the refusals; paging; and the call log.
import { PLATFORM_KEY_LIFETIME_MS, PLATFORM_USAGE_LIMITS, ROLLUP_STALE_MS, newId, newPublishableKey, platformUsageAnswer, utcDay } from '@hana-id/console-core';
import { type ActivityEntry, activityMessage } from '@hana-id/core/activity';
import { activityUpsert } from '../src/vault/activity.ts';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HotDb, PLATFORM_DB_LIMITS } from '../src/changes/db.ts';
import { placedStub } from '../src/placement.ts';
import type { AuthRow } from '../src/platform/request.ts';
import { PLATFORM_WINDOWS } from '../src/platform/request.ts';
import { PLATFORM_ROUTES } from '../src/platform/routes.ts';
import { getPlatformAppUsage, listPlatformUsage } from '../src/platform/usage.ts';
import { reportTransport } from '../src/usage/reports.ts';
import usageSource from '../src/platform/usage.ts?raw';
import { type Seeded, type SendOpts, callsOf, freeze, freshNow, importProblems, seedKey, send, switchOff } from './platform-helpers.ts';
import { adminRpc, hana, orgApp } from './rpc-helpers.ts';
import { ORIGIN, call, chain, sessionKeyPair } from './helpers.ts';
import { hanaHeaders } from './login-helpers.ts';
import { spentSession } from './vault-helpers.ts';

const DAY = 86_400_000;
afterEach(() => vi.restoreAllMocks());

interface App {
  id: string;
  org: string;
  scope: string;
}

/** A platform-made app written straight to D1 (as a create leaves it, less its ledger row). */
async function platformApp(org: string, scope: string): Promise<App> {
  const id = newId('app');
  const key = newPublishableKey('test');
  await env.DB.prepare(
    "INSERT INTO apps (id, name, scope_id, org_id, publishable_key, status, plan, created_at, origins_version, user_ids, created_by_kind) VALUES (?1, ?2, ?3, ?4, ?5, 'active', 'free', ?6, 0, 'app', 'platform')",
  )
    .bind(id, `App ${id.slice(4, 10)}`, scope, org, key, Date.now())
    .run();
  return { id, org, scope };
}

/**
 * A network: an org with two marked test scopes (each with a staff-made app, the network's own site), a third scope of
 * the org the key doesn't name, and a platform key in force naming the first two; platform apps `a1`, `a2` on them and
 * `unnamed` on the third.
 */
async function network() {
  const site = await orgApp();
  const other = await orgApp({ org: site.org });
  const third = await orgApp({ org: site.org });
  for (const s of [site.scope, other.scope, third.scope]) await env.DB.prepare('UPDATE scopes SET app_user_ids = 1 WHERE scope_id = ?1').bind(s).run();
  const k = await seedKey({ org: site, scopes: [site.scope, other.scope] });
  const a1 = await platformApp(site.org, site.scope);
  const a2 = await platformApp(site.org, other.scope);
  const unnamed = await platformApp(site.org, third.scope);
  return { k, org: site.org, site: { id: site.id, org: site.org, scope: site.scope }, a1, a2, unnamed };
}

interface Figures {
  sign_ins?: number;
  wallet_opens?: number;
  unlocks?: number;
  sign_outs?: number;
  new_users?: number;
  active_users?: number;
  identity_tokens?: number;
  rejected?: number;
  errors?: number;
  failures?: Record<string, number>;
  final?: 0 | 1;
  /** `pilot_json` (migration 0058, D1158): the stored text, as the roll-up writes it. */
  pilot?: string;
}

/** One `app_usage_days` row as the roll-up writes it. */
async function usage(a: App, period: string, f: Figures = {}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO app_usage_days (app_id, period, org_id, scope_id, sign_ins, wallet_opens, unlocks, sign_outs, new_users, active_users, identity_tokens, rejected, errors, failures_json, computed_at, final, pilot_json)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)`,
  )
    .bind(a.id, period, a.org, a.scope, f.sign_ins ?? 4, f.wallet_opens ?? 3, f.unlocks ?? 2, f.sign_outs ?? 1, f.new_users ?? 1, f.active_users ?? 2, f.identity_tokens ?? 5, f.rejected ?? 1, f.errors ?? 0, JSON.stringify(f.failures ?? { rate_limited: 1 }), Date.now(), f.final ?? 0, f.pilot ?? '{}')
    .run();
}

/** The roll-up's state row as a run leaves it. */
const rollupState = (okAt: number | null, createdAt: number) =>
  env.DB.prepare('INSERT OR REPLACE INTO usage_rollup_state (id, ok_at, failing_since, last_code, created_at, updated_at) VALUES (1, ?1, NULL, NULL, ?2, ?2)').bind(okAt, createdAt).run();

const get = (k: Pick<Seeded, 'id' | 'privateKey'>, path: string, o: SendOpts = {}) => send(k, { path, now: freshNow(), ...o });
const RANGE = '?from=2026-11-01&to=2026-11-30';
const MONTHS = '?from=2026-10-01&to=2026-11-30&by=month';
/** The body without its request id (the one field two answers to different requests never share). */
const sansId = (b: Record<string, unknown>) => {
  const { requestId: _r, ...rest } = b;
  return rest;
};
/**
 * An answer as text to search for a short word, with the three generated values left out: the request id (8 random
 * base36 characters here), each row's app id (base58) and `asOf` (a time in ms). Random letters and digits spell a
 * short pattern by chance: "0x" and a hex digit about once in 500 answers in a base36 request id, "usd" about once in
 * 1,700 in a base58 app id. What they hold is checked by the tests of the answer's shape.
 */
const fixedText = (b: Record<string, unknown>) => JSON.stringify(b, (k, v: unknown) => (k === 'requestId' || k === 'appId' || k === 'asOf' ? undefined : v));
const appIds = (b: Record<string, unknown>) => (b.rows as { appId: string }[]).map((r) => r.appId);
/** A row's approvals block when the vault frame reported none for its period. */
const NO_APPROVALS = { reportedByBrowser: true, rows: [] };
/** A row's pilot signatures block when there were none in its period (D1158). */
const NO_PILOT = { reportedByBrowser: true, rows: [] };

describe('GET /v1/platform/usage and /v1/platform/apps/:appId/usage', () => {
  it('per app and day: every figure, exact (small numbers included), test or live, open or final; failures by code', async () => {
    const net = await network();
    const now = freshNow();
    await rollupState(now - 30 * 60_000, now - 10 * DAY);
    await usage(net.a1, '2026-11-02', { sign_ins: 1, wallet_opens: 1, unlocks: 0, sign_outs: 0, new_users: 1, active_users: 1, identity_tokens: 1, rejected: 2, errors: 1, failures: { bad_request: 2, internal: 1 }, final: 1 });
    await usage(net.a1, '2026-11-03');
    await usage(net.a2, '2026-11-02', { final: 1 });
    const r = await get(net.k, `/v1/platform/usage${RANGE}`, { now });
    expect(r.status, r.text).toBe(200);
    expect(sansId(r.body)).toEqual({
      available: true,
      from: '2026-11-01',
      to: '2026-11-30',
      by: 'day',
      asOf: now - 30 * 60_000,
      stale: false,
      nextCursor: null,
      rows: [net.a1, net.a1, net.a2]
        .map((a, i) => ({ a, period: i === 1 ? '2026-11-03' : '2026-11-02' }))
        .sort((x, y) => (x.a.id < y.a.id ? -1 : x.a.id > y.a.id ? 1 : x.period < y.period ? -1 : 1))
        .map(({ a, period }) =>
          a === net.a1 && period === '2026-11-02'
            ? { appId: a.id, environment: 'test', period, final: true, signIns: 1, walletOpens: 1, unlocks: 0, signOuts: 0, newUsers: 1, activeUsers: 1, identityTokens: 1, failed: { rejected: 2, error: 1, byCode: { bad_request: 2, internal: 1 } }, approvals: NO_APPROVALS, pilotSignatures: NO_PILOT }
            : { appId: a.id, environment: 'test', period, final: a === net.a2, signIns: 4, walletOpens: 3, unlocks: 2, signOuts: 1, newUsers: 1, activeUsers: 2, identityTokens: 5, failed: { rejected: 1, error: 0, byCode: { rate_limited: 1 } }, approvals: NO_APPROVALS, pilotSignatures: NO_PILOT },
        ),
    });
    // One app: only its rows, and its id recorded with the call.
    const one = await get(net.k, `/v1/platform/apps/${net.a2.id}/usage${RANGE}`, { now: now + 1000 });
    expect(one.status, one.text).toBe(200);
    expect(appIds(one.body)).toEqual([net.a2.id]);
    expect((await callsOf(net.k.id)).map((c) => [c.route, c.status, c.app_id])).toEqual([
      ['/v1/platform/usage', 200, null],
      ['/v1/platform/apps/:appId/usage', 200, net.a2.id],
    ]);
  });

  it('by month: only month rows (a month’s active users are its own count, not the sum of its days); by day: only day rows; the range by period', async () => {
    const net = await network();
    await rollupState(Date.now(), Date.now());
    await usage(net.a1, '2026-09', { active_users: 9 });
    await usage(net.a1, '2026-10', { active_users: 3 });
    await usage(net.a1, '2026-11', { active_users: 4 });
    await usage(net.a1, '2026-11-05', { active_users: 2 });
    await usage(net.a1, '2026-11-06', { active_users: 2 });
    await usage(net.a1, '2026-12-01');
    const m = await get(net.k, `/v1/platform/usage${MONTHS}`);
    expect((m.body.rows as { period: string; activeUsers: number }[]).map((r) => [r.period, r.activeUsers])).toEqual([
      ['2026-10', 3],
      ['2026-11', 4],
    ]);
    const d = await get(net.k, `/v1/platform/usage${RANGE}`);
    expect((d.body.rows as { period: string }[]).map((r) => r.period)).toEqual(['2026-11-05', '2026-11-06']);
  });

  it('the defaults: by day, the last 30 days to today (UTC); by month, the last 12 months', async () => {
    const net = await network();
    const now = Date.parse('2026-12-17T10:00:00Z') + 0;
    const at = Math.max(now, freshNow());
    const today = new Date(at).toISOString().slice(0, 10);
    const r = await get(net.k, '/v1/platform/usage', { now: at });
    expect(r.status, r.text).toBe(200);
    expect(r.body.to).toBe(today);
    expect(r.body.by).toBe('day');
    expect((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${String(r.body.from)}T00:00:00Z`)) / DAY).toBe(PLATFORM_USAGE_LIMITS.defaultDays - 1);
    const m = await get(net.k, '/v1/platform/usage?by=month&to=2026-12-17', { now: at + 1000 });
    expect([m.body.from, m.body.to]).toEqual(['2026-01-01', '2026-12-17']);
  });
});

describe('the reach (H1), held in the read itself', () => {
  it('another org’s platform app, a staff-made app (the network’s own site), an app on a scope the key doesn’t name, a deleted app: `not_found` exactly as an app that doesn’t exist, and absent from the list', async () => {
    const net = await network();
    const elsewhere = await network();
    const deleted = await platformApp(net.org, net.a1.scope);
    for (const a of [net.a1, net.site, net.unnamed, deleted, elsewhere.a1]) await usage(a, '2026-11-10');
    await env.DB.prepare('UPDATE apps SET deleted_at = ?2 WHERE id = ?1').bind(deleted.id, Date.now()).run();
    const ghost = newId('app');
    const now = freshNow();
    const missing = await get(net.k, `/v1/platform/apps/${ghost}/usage${RANGE}`, { now, ray: 'same-ray' });
    expect([missing.status, missing.body.code]).toEqual([404, 'not_found']);
    for (const [i, a] of [net.site, net.unnamed, deleted, elsewhere.a1].entries()) {
      const r = await get(net.k, `/v1/platform/apps/${a.id}/usage${RANGE}`, { now: now + (i + 1) * 1000, ray: 'same-ray' });
      expect(r.status, a.id).toBe(404);
      expect(r.text, a.id).toBe(missing.text);
      expect(r.headers.filter(([h]) => h !== 'date'), a.id).toEqual(missing.headers.filter(([h]) => h !== 'date'));
    }
    const list = await get(net.k, `/v1/platform/usage${RANGE}`, { now: now + 10_000 });
    expect(appIds(list.body)).toEqual([net.a1.id]);
  });

  it('PR 496’s review: a deleted app leaves the report at once, and the read itself filters it and the org’s switch (whatever the checks before it said)', async () => {
    const net = await network();
    await usage(net.a1, '2026-11-10');
    await usage(net.a2, '2026-11-10');
    expect(appIds((await get(net.k, `/v1/platform/usage${RANGE}`)).body).sort()).toEqual([net.a1.id, net.a2.id].sort());
    await env.DB.prepare('UPDATE apps SET deleted_at = ?2 WHERE id = ?1').bind(net.a2.id, Date.now()).run();
    expect(appIds((await get(net.k, `/v1/platform/usage${RANGE}`)).body)).toEqual([net.a1.id]);
    expect((await get(net.k, `/v1/platform/apps/${net.a2.id}/usage${RANGE}`)).status).toBe(404);
    // The route's statement alone, with the switch off after the key's check (check 6 would refuse first): no row, and
    // the one-app route `not_found`.
    const key = (await env.DB.prepare('SELECT * FROM platform_keys WHERE id = ?1').bind(net.k.id).first<AuthRow>())!;
    const ctx = (now: number) => ({ env, db: new HotDb(env.DB, PLATFORM_DB_LIMITS), key, now, idempotencyKey: null, path: '', bodySha256Hex: '', waitUntil: () => undefined });
    const q = new URLSearchParams({ from: '2026-11-01', to: '2026-11-30' });
    expect(((await listPlatformUsage(ctx(Date.now()), q)).body.rows as unknown[]).length).toBe(1);
    await switchOff(net.org);
    expect((await listPlatformUsage(ctx(Date.now()), q)).body.rows).toEqual([]);
    await expect(getPlatformAppUsage(ctx(Date.now()), net.a1.id, q)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('PR 505’s review: the read called directly with the org frozen, or with the key revoked after its check: no row, the one-app route `not_found`', async () => {
    for (const stop of ['frozen', 'revoked'] as const) {
      const net = await network();
      await usage(net.a1, '2026-11-10');
      const key = (await env.DB.prepare('SELECT * FROM platform_keys WHERE id = ?1').bind(net.k.id).first<AuthRow>())!;
      const ctx = () => ({ env, db: new HotDb(env.DB, PLATFORM_DB_LIMITS), key, now: Date.now(), idempotencyKey: null, path: '', bodySha256Hex: '', waitUntil: () => undefined });
      const q = new URLSearchParams({ from: '2026-11-01', to: '2026-11-30' });
      expect(((await listPlatformUsage(ctx(), q)).body.rows as unknown[]).length, stop).toBe(1);
      if (stop === 'frozen') await freeze(net.org);
      else expect((await send(net.k, { method: 'POST', path: '/v1/platform/credential/revoke', now: freshNow() })).status).toBe(200);
      // `key` is the row as read before: the statement holds the key and the org itself.
      expect((await listPlatformUsage(ctx(), q)).body.rows, stop).toEqual([]);
      await expect(getPlatformAppUsage(ctx(), net.a1.id, q), stop).rejects.toMatchObject({ code: 'not_found' });
    }
  });

  it('PR 505’s review: a forged cursor naming another org’s app (or a period before every row) reads only the key’s own org', async () => {
    const x = await network();
    const y = await network();
    for (const a of [x.a1, x.a2, y.a1, y.a2]) for (const d of ['2026-11-10', '2026-11-11']) await usage(a, d);
    const mine = [y.a1.id, y.a2.id];
    for (const cursor of [`${x.a1.id}_2026-11-10`, `${x.a2.id}_0000-01-01`, `${[x.a1.id, x.a2.id, y.a1.id, y.a2.id].sort()[0]}_0000-01-01`, 'app_0_0000-01-01']) {
      const r = await get(y.k, `/v1/platform/usage${RANGE}&cursor=${cursor}`);
      expect(r.status, cursor).toBe(200);
      for (const id of appIds(r.body)) expect(mine, cursor).toContain(id);
      expect(r.text, cursor).not.toContain(x.a1.id);
      expect(r.text, cursor).not.toContain(x.a2.id);
    }
    // From the start, the whole of y's own report: the cursor only narrows.
    expect(appIds((await get(y.k, `/v1/platform/usage${RANGE}&cursor=app_0_0000-01-01`)).body).sort()).toEqual([...mine, ...mine].sort());
  });

  it('two orgs: neither answer names the other’s apps or figures', async () => {
    const x = await network();
    const y = await network();
    await usage(x.a1, '2026-11-10', { sign_ins: 777_001 });
    await usage(y.a1, '2026-11-10', { sign_ins: 888_002 });
    const ax = await get(x.k, `/v1/platform/usage${RANGE}`);
    const ay = await get(y.k, `/v1/platform/usage${RANGE}`);
    for (const id of [y.a1.id, y.a2.id, y.org, y.site.id, '888002']) expect(ax.text).not.toContain(id);
    for (const id of [x.a1.id, x.a2.id, x.org, x.site.id, '777001']) expect(ay.text).not.toContain(id);
    expect(ax.text).toContain('777001');
    expect((await get(x.k, `/v1/platform/apps/${y.a1.id}/usage${RANGE}`)).status).toBe(404);
  });

  it('nothing about a person: no uid, User ID, Support ID, address, email or scope in an answer', async () => {
    const net = await network();
    await usage(net.a1, '2026-11-10', { failures: { rate_limited: 2, other: 1 } });
    const r = await get(net.k, `/v1/platform/usage${RANGE}`);
    expect(r.status).toBe(200);
    for (const bad of [/\bG[A-Z2-7]{55}\b/u, /0x[0-9a-fA-F]{40}/u, /@/u, /"uid"/u, net.a1.scope, net.org]) expect(r.text).not.toMatch(bad);
    for (const bad of [/u1_/u, /hu_/u, /0x[0-9a-f]/iu, /scope/iu]) expect(fixedText(r.body)).not.toMatch(bad);
  });
});

describe('the allowlist', () => {
  it('exactly the schema’s keys; a column the read gains never leaves; a row out of shape is never sent', async () => {
    const net = await network();
    await usage(net.a1, '2026-11-10');
    // The read's rows gaining a column (as a later migration might add one): the answer is the same.
    const plain = await get(net.k, `/v1/platform/usage${RANGE}`);
    let widened = 0;
    const wider = new Proxy(env.DB, {
      get(t, p) {
        if (p === 'prepare')
          return (sql: string) => {
            if (!sql.includes('SELECT k.*,')) return t.prepare(sql);
            widened += 1;
            return t.prepare(sql.replace('SELECT k.*,', "SELECT 'u1_secret' AS secret_note, k.app_id AS app_id_copy, k.*,"));
          };
        const v: unknown = Reflect.get(t, p);
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
    const r = await get(net.k, `/v1/platform/usage${RANGE}`, { bindings: { DB: wider } });
    expect(r.status, r.text).toBe(200);
    expect(widened).toBe(1);
    expect(sansId(r.body)).toEqual(sansId(plain.body));
    expect(r.text).not.toContain('u1_secret');
    expect(Object.keys(sansId(r.body)).sort()).toEqual(Object.keys(platformUsageAnswer.shape).sort());
    expect(platformUsageAnswer.safeParse(sansId(r.body)).success).toBe(true);
    // A failure code the API never writes (a bare D1 write): the answer is refused, never sent with it.
    await usage(net.a2, '2026-11-11', { failures: { 'Not A Code!': 1 } });
    const bad = await get(net.k, `/v1/platform/usage${RANGE}`);
    expect([bad.status, bad.body.code]).toEqual([500, 'internal']);
    expect(bad.text).not.toContain('Not A Code');
    expect(bad.text).not.toContain(net.a1.id);
  });

  it('no figure across apps (D1132 item 4): nothing but per-app rows', async () => {
    const net = await network();
    await usage(net.a1, '2026-11-10');
    await usage(net.a2, '2026-11-10');
    const r = await get(net.k, `/v1/platform/usage${RANGE}`);
    expect(Object.keys(sansId(r.body)).sort()).toEqual(['asOf', 'available', 'by', 'from', 'nextCursor', 'rows', 'stale', 'to']);
    expect(r.text).not.toMatch(/total|distinct|overlap|share/iu);
  });
});

/** One `app_activity_days` row as POST /v1/vault/activity leaves it (`org` defaults to the app's). */
async function activity(a: App, day: string, rows: [string, string, string, number][], org = a.org): Promise<void> {
  const entries = rows.map(([chainName, kind, outcome, n]) => ({ chain: chainName, kind, outcome, n }) as ActivityEntry);
  await env.DB.batch(activityUpsert(env, { id: a.id, org_id: org }, day, entries));
}
/** Twelve (chain, kind) elements with every count set: a period's approvals as a busy app's might be. */
const TWELVE = JSON.stringify(
  Object.fromEntries([
    ['evm', 'eip712'], ['evm', 'evm_sponsored'], ['evm', 'evm_tx'], ['evm', 'personal_sign'], ['evm', 'raw'], ['near', 'near_delegate'],
    ['near', 'near_message'], ['near', 'near_tx'], ['solana', 'solana_message'], ['solana', 'solana_tx'], ['stellar', 'stellar_tx'], ['sui', 'sui_tx'],
  ].map(([c, k]) => [`${c}:${k}`, [3, 2, 1, 0]])),
);

describe('phase 3 (D1144): the browser-counted approvals', () => {
  it('a day row carries its approvals by chain and kind, marked reportedByBrowser; signatures are approved + auto; a month row sums its days', async () => {
    const net = await network();
    await usage(net.a1, '2026-11-02');
    await usage(net.a1, '2026-11-03');
    await usage(net.a1, '2026-11', { active_users: 3 });
    await activity(net.a1, '2026-11-02', [
      ['evm', 'evm_tx', 'shown', 12],
      ['evm', 'evm_tx', 'approved', 10],
      ['evm', 'evm_tx', 'rejected', 2],
      ['stellar', 'stellar_tx', 'auto', 4],
    ]);
    await activity(net.a1, '2026-11-03', [['evm', 'evm_tx', 'shown', 1]]);
    const r = await get(net.k, `/v1/platform/apps/${net.a1.id}/usage${RANGE}`);
    expect(r.status, r.text).toBe(200);
    const rows = r.body.rows as { period: string; approvals: unknown }[];
    expect(rows.map((x) => [x.period, x.approvals])).toEqual([
      [
        '2026-11-02',
        {
          reportedByBrowser: true,
          rows: [
            { chain: 'evm', kind: 'evm_tx', shown: 12, approved: 10, rejected: 2, auto: 0 },
            { chain: 'stellar', kind: 'stellar_tx', shown: 0, approved: 0, rejected: 0, auto: 4 },
          ],
        },
      ],
      ['2026-11-03', { reportedByBrowser: true, rows: [{ chain: 'evm', kind: 'evm_tx', shown: 1, approved: 0, rejected: 0, auto: 0 }] }],
    ]);
    const m = await get(net.k, `/v1/platform/apps/${net.a1.id}/usage?from=2026-11-01&to=2026-11-30&by=month`);
    expect((m.body.rows as { period: string; activeUsers: number; approvals: unknown }[]).map((x) => [x.period, x.activeUsers, x.approvals])).toEqual([
      [
        '2026-11',
        3,
        {
          reportedByBrowser: true,
          rows: [
            { chain: 'evm', kind: 'evm_tx', shown: 13, approved: 10, rejected: 2, auto: 0 },
            { chain: 'stellar', kind: 'stellar_tx', shown: 0, approved: 0, rejected: 0, auto: 4 },
          ],
        },
      ],
    ]);
  });

  it('a period with approvals and no ledger row has a row too: zeros for the ledger’s counts, final by the roll-up’s own rule', async () => {
    const net = await network();
    await usage(net.a1, '2026-11-05');
    await activity(net.a1, '2026-11-04', [['near', 'near_tx', 'approved', 2]]);
    await activity(net.a2, '2026-11-06', [['sui', 'sui_message', 'rejected', 1]]);
    const r = await get(net.k, `/v1/platform/usage${RANGE}`);
    const rows = r.body.rows as { appId: string; period: string; final: boolean; approvals: { rows: unknown[] } }[];
    const byKey = new Map(rows.map((x) => [`${x.appId} ${x.period}`, x]));
    expect([...byKey.keys()].sort()).toEqual([`${net.a1.id} 2026-11-04`, `${net.a1.id} 2026-11-05`, `${net.a2.id} 2026-11-06`].sort());
    expect(byKey.get(`${net.a1.id} 2026-11-04`)).toEqual({
      appId: net.a1.id,
      environment: 'test',
      period: '2026-11-04',
      final: true,
      signIns: 0,
      walletOpens: 0,
      unlocks: 0,
      signOuts: 0,
      newUsers: 0,
      activeUsers: 0,
      identityTokens: 0,
      failed: { rejected: 0, error: 0, byCode: {} },
      approvals: { reportedByBrowser: true, rows: [{ chain: 'near', kind: 'near_tx', shown: 0, approved: 2, rejected: 0, auto: 0 }] },
      pilotSignatures: NO_PILOT,
    });
    // The ledger's row of its own day carries none.
    expect(byKey.get(`${net.a1.id} 2026-11-05`)!.approvals).toEqual(NO_APPROVALS);
    // Today and its month are open (the roll-up's 3 days); a month long past is final.
    const now = freshNow();
    const today = utcDay(now);
    await activity(net.a1, today, [['evm', 'evm_tx', 'shown', 1]]);
    await activity(net.a1, '2025-01-15', [['evm', 'evm_tx', 'shown', 1]]);
    const d = await get(net.k, `/v1/platform/apps/${net.a1.id}/usage?from=${today}&to=${today}`, { now });
    expect((d.body.rows as { period: string; final: boolean }[]).map((x) => [x.period, x.final])).toEqual([[today, false]]);
    const m = await get(net.k, `/v1/platform/apps/${net.a1.id}/usage?from=2025-01-01&to=${today.slice(0, 7)}-01&by=month`, { now: now + 1000 });
    expect(m.status, m.text).toBe(200);
    const months = (m.body.rows as { period: string; final: boolean }[]).map((x) => [x.period, x.final]);
    expect(months[0]).toEqual(['2025-01', true]);
    expect(months.at(-1)).toEqual([today.slice(0, 7), false]);
  });

  it('the reach holds on the approvals too: another org’s, a deleted app’s, an unnamed scope’s, a staff-made app’s and a row naming another org are never read', async () => {
    const net = await network();
    const elsewhere = await network();
    const deleted = await platformApp(net.org, net.a1.scope);
    for (const a of [net.a1, net.site, net.unnamed, deleted, elsewhere.a1]) await activity(a, '2026-11-10', [['evm', 'eip712', 'shown', 31_337]]);
    await env.DB.prepare('UPDATE apps SET deleted_at = ?2 WHERE id = ?1').bind(deleted.id, Date.now()).run();
    // A row of the key's own app filed under another org (no writer does this: the second filter holds anyway).
    await activity(net.a2, '2026-11-11', [['evm', 'eip712', 'shown', 424_242]], elsewhere.org);
    const r = await get(net.k, `/v1/platform/usage${RANGE}`);
    expect(appIds(r.body)).toEqual([net.a1.id]);
    expect(r.text).not.toContain('424242');
    for (const a of [net.site, net.unnamed, deleted, elsewhere.a1]) expect((await get(net.k, `/v1/platform/apps/${a.id}/usage${RANGE}`)).status, a.id).toBe(404);
    const theirs = await get(elsewhere.k, `/v1/platform/usage${RANGE}`);
    expect(appIds(theirs.body)).toEqual([elsewhere.a1.id]);
    expect(theirs.text).not.toContain(net.a1.id);
    expect(theirs.text).not.toContain('424242');
  });

  it('paging walks the ledger’s rows and the browser-only periods together: none twice, none missed, in order', async () => {
    const net = await network();
    const apps = [net.a1, net.a2];
    for (let i = 0; i < 6; i++) apps.push(await platformApp(net.org, i % 2 ? net.a1.scope : net.a2.scope));
    // Per app: 80 ledger days, then 12 days with approvals only, and approvals on 10 of the ledger's days. 640 ledger
    // rows: the ledger's first page is full, so the approvals walk stops at its last key.
    for (const a of apps) {
      await env.DB.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 79)
         INSERT INTO app_usage_days (app_id, period, org_id, scope_id, sign_ins, wallet_opens, unlocks, sign_outs, new_users, active_users, identity_tokens, rejected, errors, failures_json, computed_at, final)
         SELECT ?1, date('2026-08-01', '+' || i || ' days'), ?2, ?3, i, 0, 0, 0, 0, 0, 0, 0, 0, '{}', 1, 0 FROM n`,
      )
        .bind(a.id, a.org, a.scope)
        .run();
      await env.DB.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 70 UNION ALL SELECT i + 1 FROM n WHERE i < 91)
         INSERT INTO app_activity_days (app_id, org_id, period, approvals_json) SELECT ?1, ?2, date('2026-08-01', '+' || i || ' days'), ?3 FROM n`,
      )
        .bind(a.id, a.org, JSON.stringify({ 'evm:evm_tx': [1, 0, 0, 0] }))
        .run();
    }
    const seen: string[] = [];
    const sizes: number[] = [];
    let withApprovals = 0;
    let cursor: string | null = null;
    const base = freshNow();
    for (let page = 0; page < 5; page++) {
      const r = await get(net.k, `/v1/platform/usage?from=2026-08-01&to=2026-10-31${cursor ? `&cursor=${cursor}` : ''}`, { now: base + page * 1000 });
      expect(r.status, r.text).toBe(200);
      const got = r.body.rows as { appId: string; period: string; approvals: { rows: unknown[] } }[];
      sizes.push(got.length);
      seen.push(...got.map((x) => `${x.appId} ${x.period}`));
      withApprovals += got.filter((x) => x.approvals.rows.length > 0).length;
      cursor = r.body.nextCursor as string | null;
      if (!cursor) break;
    }
    // 8 apps × (80 ledger days + 12 approvals-only days) = 736 rows in two pages, 8 × 22 of them with approvals.
    expect(sizes).toEqual([500, 236]);
    expect(seen).toHaveLength(736);
    expect(new Set(seen).size).toBe(736);
    expect(seen).toEqual([...seen].sort());
    expect(withApprovals).toBe(176);
  });

  it('nothing about a person and nothing across apps in the block: counts by chain and kind only', async () => {
    const net = await network();
    await usage(net.a1, '2026-11-10');
    await activity(net.a1, '2026-11-10', [['evm', 'personal_sign', 'approved', 1]]);
    const r = await get(net.k, `/v1/platform/usage${RANGE}`);
    for (const bad of [/0x[0-9a-fA-F]{40}/u, /@/u, net.org]) expect(r.text).not.toMatch(bad);
    for (const bad of [/u1_/u, /hu_/u, /0x[0-9a-f]/iu, /session/iu, /share/iu, /scope/iu]) expect(fixedText(r.body)).not.toMatch(bad);
    const block = (r.body.rows as { approvals: { rows: Record<string, unknown>[] } }[])[0]!.approvals;
    expect(Object.keys(block).sort()).toEqual(['reportedByBrowser', 'rows']);
    expect(Object.keys(block.rows[0]!).sort()).toEqual(['approved', 'auto', 'chain', 'kind', 'rejected', 'shown']);
  });

  it('end to end: a session’s reports through POST /v1/vault/activity show up in that app’s report and in no other’s (a shared scope)', async () => {
    const net = await network();
    const near = chain();
    // net.a1 and a sibling app on the same marked (shared) scope.
    const sibling = await platformApp(net.org, net.a1.scope);
    // The app's key and origin in force, as a create and an origin change leave them.
    const key = newPublishableKey('test');
    await env.DB.prepare("INSERT INTO app_keys (id, app_id, key, created_by, created_at) VALUES (?1, ?2, ?3, 'test', ?4)").bind(newId('key'), net.a1.id, key, Date.now()).run();
    await env.DB.prepare('INSERT INTO app_origins (app_id, origin, active_from) VALUES (?1, ?2, 0)').bind(net.a1.id, ORIGIN).run();
    const spk = spentSession(near, net.a1.scope);
    const entries: ActivityEntry[] = [
      { chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 2 },
      { chain: 'evm', kind: 'evm_tx', outcome: 'approved', n: 2 },
    ];
    const nonce = crypto.getRandomValues(new Uint8Array(16));
    const issuedAtMs = Date.now();
    const message = activityMessage({ signer: env.SIGNER_ACCOUNT, appId: net.a1.id, sessionPublicKey: Uint8Array.from(spk), issuedAtMs, nonce, entries });
    const body = { sessionPublicKey: spk, issuedAtMs, nonce: [...nonce], entries, signature: [...sessionKeyPair(spk).sign(message).signature] };
    const sent = await call('/v1/vault/activity', { headers: hanaHeaders({ key }), body });
    expect(sent.status, await sent.clone().text()).toBe(200);
    const today = utcDay(Date.now());
    const range = `?from=${utcDay(Date.now() - 86_400_000)}&to=${utcDay(Date.now() + 86_400_000)}`;
    const mine = await get(net.k, `/v1/platform/apps/${net.a1.id}/usage${range}`);
    expect(mine.status, mine.text).toBe(200);
    expect((mine.body.rows as { period: string; approvals: unknown }[]).map((x) => [x.period, x.approvals])).toEqual([
      [today, { reportedByBrowser: true, rows: [{ chain: 'evm', kind: 'evm_tx', shown: 2, approved: 2, rejected: 0, auto: 0 }] }],
    ]);
    const all = await get(net.k, `/v1/platform/usage${range}`);
    expect(appIds(all.body)).toEqual([net.a1.id]);
    expect((await get(net.k, `/v1/platform/apps/${sibling.id}/usage${range}`)).body.rows).toEqual([]);
  });
});

describe('phase 4 (D1158): the real-money pilot’s signatures, by chain, no amounts', () => {
  type PilotRow = { appId: string; period: string; pilotSignatures: { reportedByBrowser: boolean; rows: Record<string, unknown>[] }; signIns: number };
  const rowsOf = (b: Record<string, unknown>) => b.rows as PilotRow[];

  it('each row carries its period’s counts by chain (every chain a signature can carry), marked reportedByBrowser; a month row its own count; none: an empty block', async () => {
    const net = await network();
    await usage(net.a1, '2026-11-02', { pilot: '{"evm":3}' });
    await usage(net.a1, '2026-11-03', { pilot: '{"stellar":1}' });
    await usage(net.a1, '2026-11-04', { pilot: '{"evm":2,"stellar":5}' });
    await usage(net.a1, '2026-11-05');
    await usage(net.a1, '2026-11', { pilot: '{"evm":5,"stellar":6}' });
    const r = await get(net.k, `/v1/platform/apps/${net.a1.id}/usage${RANGE}`);
    expect(r.status, r.text).toBe(200);
    expect(rowsOf(r.body).map((x) => [x.period, x.pilotSignatures])).toEqual([
      ['2026-11-02', { reportedByBrowser: true, rows: [{ chain: 'evm', n: 3 }] }],
      ['2026-11-03', { reportedByBrowser: true, rows: [{ chain: 'stellar', n: 1 }] }],
      ['2026-11-04', { reportedByBrowser: true, rows: [{ chain: 'evm', n: 2 }, { chain: 'stellar', n: 5 }] }],
      ['2026-11-05', NO_PILOT],
    ]);
    const m = await get(net.k, `/v1/platform/apps/${net.a1.id}/usage${MONTHS}`);
    expect(rowsOf(m.body).map((x) => [x.period, x.pilotSignatures.rows])).toEqual([['2026-11', [{ chain: 'evm', n: 5 }, { chain: 'stellar', n: 6 }]]]);
    // A browser-only period (approvals, no ledger row) has no pilot signatures.
    await activity(net.a2, '2026-11-06', [['evm', 'evm_tx', 'approved', 1]]);
    const b = await get(net.k, `/v1/platform/apps/${net.a2.id}/usage${RANGE}`);
    expect(rowsOf(b.body).map((x) => x.pilotSignatures)).toEqual([NO_PILOT]);
  });

  it('the reach holds: another org’s, a deleted app’s (at once), an unnamed scope’s and a staff-made app’s counts never appear; nor a row naming another org', async () => {
    const net = await network();
    const elsewhere = await network();
    const deleted = await platformApp(net.org, net.a1.scope);
    for (const a of [net.a1, net.site, net.unnamed, deleted, elsewhere.a1]) await usage(a, '2026-11-10', { pilot: a === net.a1 ? '{"evm":1}' : '{"evm":31337}' });
    // The key's own app's row filed under another org (no writer does this: the read's second filter holds anyway).
    await env.DB.prepare(
      "INSERT INTO app_usage_days (app_id, period, org_id, scope_id, sign_ins, wallet_opens, unlocks, sign_outs, new_users, active_users, identity_tokens, rejected, errors, failures_json, computed_at, final, pilot_json) VALUES (?1, '2026-11-11', ?2, ?3, 0, 0, 0, 0, 0, 0, 0, 0, 0, '{}', 1, 0, '{\"stellar\":424242}')",
    )
      .bind(net.a2.id, elsewhere.org, net.a2.scope)
      .run();
    const before = await get(net.k, `/v1/platform/usage${RANGE}`);
    expect(appIds(before.body).sort()).toEqual([net.a1.id, deleted.id].sort());
    await env.DB.prepare('UPDATE apps SET deleted_at = ?2 WHERE id = ?1').bind(deleted.id, Date.now()).run();
    const r = await get(net.k, `/v1/platform/usage${RANGE}`);
    expect(appIds(r.body)).toEqual([net.a1.id]);
    expect(r.text).not.toContain('31337');
    expect(r.text).not.toContain('424242');
    for (const a of [net.site, net.unnamed, deleted, elsewhere.a1]) expect((await get(net.k, `/v1/platform/apps/${a.id}/usage${RANGE}`)).status, a.id).toBe(404);
    const theirs = await get(elsewhere.k, `/v1/platform/usage${RANGE}`);
    expect(appIds(theirs.body)).toEqual([elsewhere.a1.id]);
    expect(rowsOf(theirs.body)[0]!.pilotSignatures.rows).toEqual([{ chain: 'evm', n: 31337 }]);
    expect(theirs.text).not.toContain(net.a1.id);
    expect(theirs.text).not.toContain('424242');
  });

  it('the schema: a chain and a count, nothing else (no amount, address, user, network or hash); a stored member it doesn’t name is never sent', async () => {
    const net = await network();
    await usage(net.a1, '2026-11-10', { pilot: '{"evm":2,"stellar":1}' });
    const r = await get(net.k, `/v1/platform/usage${RANGE}`);
    const block = rowsOf(r.body)[0]!.pilotSignatures;
    expect(Object.keys(block).sort()).toEqual(['reportedByBrowser', 'rows']);
    for (const row of block.rows) expect(Object.keys(row).sort()).toEqual(['chain', 'n']);
    for (const bad of [/usd/iu, /amount/iu, /micros/iu, /address/iu, /network/iu, /hu_/u, /0x[0-9a-f]/iu, /pubnet|8453|42161/u, /request/iu]) expect(fixedText(r.body)).not.toMatch(bad);
    // A member the reader doesn't name (written past the migration's CHECK, as a later column might carry one): the
    // answer is refused, never sent with it.
    await env.DB.prepare("UPDATE app_usage_days SET pilot_json = '{}' WHERE app_id = ?1").bind(net.a1.id).run();
    const wider = new Proxy(env.DB, {
      get(t, p) {
        if (p === 'prepare') return (sql: string) => t.prepare(sql.includes('d.pilot_json') ? sql.replace('d.pilot_json', `'{"evm":2,"usd_micros":4900000}' AS pilot_json`) : sql);
        const v: unknown = Reflect.get(t, p);
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
    const leak = await get(net.k, `/v1/platform/usage${RANGE}`, { bindings: { DB: wider } });
    expect([leak.status, leak.body.code]).toEqual([500, 'internal']);
    expect(leak.text).not.toContain('4900000');
  });
});

describe('asOf and the stale notice', () => {
  it('the last good run as `asOf`; no good run for 6 hours: `stale`; none yet: `asOf` null, stale once the state row is 6 hours old', async () => {
    const net = await network();
    await usage(net.a1, '2026-11-10');
    const at = (now: number) => get(net.k, `/v1/platform/usage${RANGE}`, { now });
    let now = freshNow();
    await rollupState(now - ROLLUP_STALE_MS + 60_000, now - 30 * DAY);
    expect((await at(now)).body).toMatchObject({ asOf: now - ROLLUP_STALE_MS + 60_000, stale: false });
    now = freshNow();
    await rollupState(now - ROLLUP_STALE_MS, now - 30 * DAY);
    expect((await at(now)).body).toMatchObject({ asOf: now - ROLLUP_STALE_MS, stale: true, rows: [expect.objectContaining({ appId: net.a1.id })] });
    now = freshNow();
    await rollupState(null, now - 60_000);
    expect((await at(now)).body).toMatchObject({ asOf: null, stale: false });
    now = freshNow();
    await rollupState(null, now - ROLLUP_STALE_MS - 1);
    expect((await at(now)).body).toMatchObject({ asOf: null, stale: true });
  });

  it('no usage ledger in the env: `available: false`, no rows, the reach still held', async () => {
    const net = await network();
    await usage(net.a1, '2026-11-10');
    const off = { bindings: { USAGE_DB: undefined } };
    const r = await get(net.k, `/v1/platform/usage${RANGE}`, off);
    expect(r.status).toBe(200);
    expect(sansId(r.body)).toEqual({ available: false, from: '2026-11-01', to: '2026-11-30', by: 'day', asOf: null, stale: false, rows: [], nextCursor: null });
    expect((await get(net.k, `/v1/platform/apps/${net.unnamed.id}/usage${RANGE}`, off)).status).toBe(404);
    expect((await get(net.k, `/v1/platform/apps/${net.a1.id}/usage${RANGE}`, off)).status).toBe(200);
  });

  it('never the usage ledger: no ledger call, the binding never even read (so no Neon wake-up)', async () => {
    const net = await network();
    await usage(net.a1, '2026-11-10');
    const ledger = vi.spyOn(reportTransport, 'rows');
    const touched: PropertyKey[] = [];
    const binding = new Proxy(env.USAGE_DB!, {
      get(t, p) {
        touched.push(p);
        return Reflect.get(t, p);
      },
    });
    for (const path of [`/v1/platform/usage${RANGE}`, `/v1/platform/apps/${net.a1.id}/usage${RANGE}`]) expect((await get(net.k, path, { bindings: { USAGE_DB: binding } })).status).toBe(200);
    expect(ledger).not.toHaveBeenCalled();
    expect(touched).toEqual([]);
    // And the module reaches nothing of the ledger, Neon, the console or staff (the routes' own allowlist holds too).
    expect(importProblems(usageSource, USAGE_IMPORTS)).toEqual([]);
  });
});

/** What src/platform/usage.ts may import: the report's rules, the refusal, the SQL builder, the reach. */
const USAGE_IMPORTS: Record<string, string[]> = {
  '@hana-id/console-core': [
    'PLATFORM_USAGE_LIMITS',
    'PlatformUsageAnswer',
    'PlatformUsageQuery',
    'PlatformUsageSqlRow',
    'parsePlatformUsageQuery',
    'platformUsageAnswer',
    'platformUsageCursor',
    'platformUsageMonths',
    'platformUsageRowOf',
    'platformUsageStale',
  ],
  '../changes/cas.ts': ['refuse'],
  '../changes/sql.ts': ['Q', 'join', 'q', 'raw'],
  './ops.ts': ['OpAnswer', 'OpContext', 'platformReach'],
};

describe('the admin portal’s row (AdminRpc.systemStatus)', () => {
  it('carries the roll-up’s state: times and a code only', async () => {
    await env.DB.prepare('INSERT OR REPLACE INTO usage_rollup_state (id, ok_at, failing_since, last_code, created_at, updated_at) VALUES (1, 5000, 6000, ?1, 1000, 6000)').bind('pg_57p01').run();
    // Nothing else on the page reaches the network here (NEAR and the rest answer 503).
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('unavailable', { status: 503 }));
    const r = (await adminRpc().systemStatus(hana())) as { ok: boolean; usageRollup?: unknown };
    expect(r.ok).toBe(true);
    expect(r.usageRollup).toEqual({ okAt: 5000, failingSince: 6000, lastCode: 'pg_57p01', createdAt: 1000 });
  });
});

describe('the refusals', () => {
  it('the switch off, the org frozen, the key expired or revoked: refused like every platform read', async () => {
    const net = await network();
    await switchOff(net.org);
    expect((await get(net.k, `/v1/platform/usage${RANGE}`)).body.code).toBe('platform_off');
    const f = await network();
    await freeze(f.org);
    expect((await get(f.k, `/v1/platform/usage${RANGE}`)).body.code).toBe('forbidden');
    const site = await orgApp();
    const old = await seedKey({ org: site, activeFrom: Date.now() - PLATFORM_KEY_LIFETIME_MS - DAY });
    expect((await get(old, `/v1/platform/usage${RANGE}`)).status).toBe(401);
    const r = await network();
    expect((await send(r.k, { method: 'POST', path: '/v1/platform/credential/revoke', now: freshNow() })).status).toBe(200);
    expect((await get(r.k, `/v1/platform/usage${RANGE}`)).status).toBe(401);
  });

  it('a bad query: `400 bad_request`, nothing read', async () => {
    const net = await network();
    for (const query of [
      '?from=2026-11-31&to=2026-12-01', // not a date
      '?from=20261101', // not the form
      '?to=2026-13-01', // no such month
      '?to=0000-01-05', // PR 505's review: the computed from (29 days back) is no real day
      '?to=0000-01-05&by=month', // nor 11 months back
      '?from=2026-12-01&to=2026-11-01', // from after to
      '?by=week',
      '?from=2026-08-01&to=2026-10-31', // 92 days is the most: this is 92 … plus one below
      '?from=2024-10-01&to=2026-11-30&by=month', // 26 months
      '?cursor=nope',
      `?cursor=${net.a1.id}_2026-11&by=day`, // a month cursor on a day query
      `?cursor=${net.a1.id}_2026-11-01&by=month`,
      '?scopeId=x',
      '?by=day&by=month',
    ]) {
      const r = await get(net.k, `/v1/platform/usage${query}`);
      if (query === '?from=2026-08-01&to=2026-10-31') {
        expect(r.status, query).toBe(200);
        expect((await get(net.k, '/v1/platform/usage?from=2026-07-31&to=2026-10-31')).body.code, '93 days').toBe('bad_request');
        continue;
      }
      expect([r.status, r.body.code], query).toEqual([400, 'bad_request']);
    }
    expect((await get(net.k, '/v1/platform/usage?from=2024-11-01&to=2026-11-30&by=month')).status, '25 months').toBe(200);
  });
});

describe('paging', () => {
  it('1 200 rows in three pages of 500, 500 and 200 by app then period: none twice, none missed', async () => {
    const net = await network();
    const apps = [net.a1, net.a2];
    for (let i = 0; i < 13; i++) apps.push(await platformApp(net.org, i % 2 ? net.a1.scope : net.a2.scope));
    // 15 apps × 80 days, written in one statement each.
    for (const a of apps) {
      await env.DB.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 79)
         INSERT INTO app_usage_days (app_id, period, org_id, scope_id, sign_ins, wallet_opens, unlocks, sign_outs, new_users, active_users, identity_tokens, rejected, errors, failures_json, computed_at, final)
         SELECT ?1, date('2026-08-01', '+' || i || ' days'), ?2, ?3, i, 0, 0, 0, 0, 0, 0, 0, 0, '{}', 1, 0 FROM n`,
      )
        .bind(a.id, a.org, a.scope)
        .run();
    }
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    const base = freshNow();
    for (let page = 0; page < 5; page++) {
      const r = await get(net.k, `/v1/platform/usage?from=2026-08-01&to=2026-10-19${cursor ? `&cursor=${cursor}` : ''}`, { now: base + page * 1000 });
      expect(r.status, r.text).toBe(200);
      const got = r.body.rows as { appId: string; period: string }[];
      sizes.push(got.length);
      seen.push(...got.map((x) => `${x.appId} ${x.period}`));
      cursor = r.body.nextCursor as string | null;
      if (!cursor) break;
    }
    expect(sizes).toEqual([500, 500, 200]);
    expect(new Set(seen).size).toBe(1200);
    expect(seen).toEqual([...seen].sort());
  });
});

describe('cost and limits', () => {
  it('PR 505’s review: each route within its 5 statements; at 40 apps over the full range, a page reads about its own rows (the cursor narrows the read), never every row of the range', { timeout: 60_000 }, async () => {
    const net = await network();
    const apps = [net.a1, net.a2];
    for (let i = 0; i < 38; i++) apps.push(await platformApp(net.org, i % 2 ? net.a1.scope : net.a2.scope));
    // 40 apps × (the 92 days of the widest day range + 2 days either side, and 25 months): 4 760 rows, 3 680 in range.
    for (const a of apps) {
      await env.DB.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 95)
         INSERT INTO app_usage_days (app_id, period, org_id, scope_id, sign_ins, wallet_opens, unlocks, sign_outs, new_users, active_users, identity_tokens, rejected, errors, failures_json, computed_at, final)
         SELECT ?1, date('2026-07-30', '+' || i || ' days'), ?2, ?3, 1, 0, 0, 0, 0, 0, 0, 0, 0, '{}', 1, 0 FROM n`,
      )
        .bind(a.id, a.org, a.scope)
        .run();
      await env.DB.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 24)
         INSERT INTO app_usage_days (app_id, period, org_id, scope_id, sign_ins, wallet_opens, unlocks, sign_outs, new_users, active_users, identity_tokens, rejected, errors, failures_json, computed_at, final)
         SELECT ?1, strftime('%Y-%m', date('2024-11-01', '+' || i || ' months')), ?2, ?3, 1, 0, 0, 0, 0, 0, 0, 0, 0, '{}', 1, 0 FROM n`,
      )
        .bind(a.id, a.org, a.scope)
        .run();
      // Phase 3 (D1144): twelve (chain, kind) approvals on every one of those days and months (one row a period), and
      // 20 approvals-only days after the range, which the day pages must never walk.
      await env.DB.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 115)
         INSERT INTO app_activity_days (app_id, org_id, period, approvals_json) SELECT ?1, ?2, date('2026-07-30', '+' || i || ' days'), ?3 FROM n`,
      )
        .bind(a.id, a.org, TWELVE)
        .run();
      await env.DB.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 24)
         INSERT INTO app_activity_days (app_id, org_id, period, approvals_json) SELECT ?1, ?2, strftime('%Y-%m', date('2024-11-01', '+' || i || ' months')), ?3 FROM n`,
      )
        .bind(a.id, a.org, TWELVE)
        .run();
    }
    const counted = (acc: { statements: number; rowsRead: number }): D1Database => {
      const wrap = (st: D1PreparedStatement): D1PreparedStatement =>
        new Proxy(st, {
          get(t, p) {
            if (p === 'bind') return (...args: unknown[]) => wrap(t.bind(...args));
            if (p === 'first' || p === 'all' || p === 'run')
              return async () => {
                const r = await t.all();
                acc.statements++;
                acc.rowsRead += r.meta.rows_read ?? 0;
                return p === 'first' ? (r.results[0] ?? null) : r;
              };
            const v: unknown = Reflect.get(t, p);
            return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
          },
        });
      return new Proxy(env.DB, {
        get(t, p) {
          if (p === 'prepare') return (sql: string) => wrap(t.prepare(sql));
          if (p === 'batch')
            return async (stmts: D1PreparedStatement[]) => {
              acc.statements += stmts.length;
              return t.batch(stmts);
            };
          const v: unknown = Reflect.get(t, p);
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
    };
    const DAYS = '?from=2026-08-01&to=2026-10-31';
    const sorted = apps.map((a) => a.id).sort();
    const base = freshNow();
    const cases: [string, string, number][] = [
      ['the first page by day', `/v1/platform/usage${DAYS}`, 500],
      ['a page from a cursor mid-way (app 21 of 40)', `/v1/platform/usage${DAYS}&cursor=${sorted[20]}_2026-09-15`, 500],
      ['the last page', `/v1/platform/usage${DAYS}&cursor=${sorted[38]}_2026-10-31`, 92],
      ['by month, 25 months', '/v1/platform/usage?from=2024-11-01&to=2026-11-30&by=month', 500],
      ['by month from a cursor', `/v1/platform/usage?from=2024-11-01&to=2026-11-30&by=month&cursor=${sorted[30]}_2025-06`, 9 * 25 + 17],
      ['one app, the full range', `/v1/platform/apps/${sorted[25]}/usage${DAYS}`, 92],
    ];
    for (const [i, [what, path, rows]] of cases.entries()) {
      const route = PLATFORM_ROUTES.find((r) => r.path === path.split('?')[0]!.replace(/app_[A-Za-z0-9]+/u, ':appId'))!;
      expect(route.cost).toBe(5);
      const now = base + 10_000 * i;
      await get(net.k, '/v1/platform/credential', { now });
      const acc = { statements: 0, rowsRead: 0 };
      const r = await get(net.k, path, { now: now + 1, bindings: { DB: counted(acc) } });
      expect(r.status, r.text).toBe(200);
      expect((r.body.rows as unknown[]).length, what).toBe(rows);
      expect(acc.statements, what).toBeLessThanOrEqual(route.cost);
      // A few reads a row it sends (the key's entry, the row, the page's sort and copy) and the apps it walks: measured
      // 291–2 707 here, where the read that filtered every app's range before its LIMIT took 4 170–5 888 on every page
      // (4 306 for the last page's 92 rows).
      // Phase 3 (D1144), with twelve (chain, kind) approvals on every period (5 640 rows of them): the approvals walk
      // stops at the ledger page's last key, so it passes at most the ledger's page (each skipped after one look-up)
      // and the apps it walks; each row's approvals are one row. Measured 945–6 866 (before phase 3: 293–2 700); a full page’s answer 0.63 MB.
      expect(acc.rowsRead, what).toBeLessThan(14 * rows + 400);
    }
  });

  it('PR 505’s review: a report call past its window gives the IP’s slot back: 40 refused reports from one address leave its app operations and kill switches working', async () => {
    const net = await network();
    const ip = '198.51.100.23';
    const now = freshNow();
    // The 10 admitted spaced out (the org's budget per second), then 40 refused in quick order, all in one minute.
    const at = (i: number) => now + (i < 10 ? i * 1000 : 10_000 + i * 100);
    for (let i = 0; i < 50; i++) {
      const r = await get(net.k, `/v1/platform/usage${RANGE}`, { now: at(i), ip });
      expect(r.status, `call ${i + 1}`).toBe(i < PLATFORM_USAGE_LIMITS.perKeyPerMinute ? 200 : 429);
      if (r.status === 429) expect(r.body.limit).toBe('platform:key:report:minute');
    }
    // The address's "not admitted" window is still empty: all 30 of its slots are free.
    expect(await placedStub(env, env.RATE_LIMITER, `platform:ip:v4:${ip}`).hit([...PLATFORM_WINDOWS.ip], now + 16_000, PLATFORM_WINDOWS.ip[0]!.max)).toEqual({ ok: true });
    await placedStub(env, env.RATE_LIMITER, `platform:ip:v4:${ip}`).unhit([...PLATFORM_WINDOWS.ip], now + 16_000, PLATFORM_WINDOWS.ip[0]!.max);
    expect((await get(net.k, '/v1/platform/apps', { now: now + 16_100, ip })).status).toBe(200);
    // A kill switch (a change's cancel; no such change here) reaches its route, not `429 platform:ip`.
    const kill = await send(net.k, { method: 'POST', path: `/v1/platform/changes/gc_${'Z'.repeat(20)}/cancel`, body: '{}', idempotencyKey: `idem-usage-${now.toString(36)}`, now: now + 17_200, ip });
    expect([kill.status, kill.body.code]).toEqual([404, 'not_found']);
  });

  it('the key’s limiter down on a report call: `503 rate_limiter_unavailable`, nothing read or recorded', async () => {
    const net = await network();
    await usage(net.a1, '2026-11-10');
    const ns = env.RATE_LIMITER;
    const names = new Map<string, string>();
    const failing = {
      idFromName: (n: string) => {
        const id = ns.idFromName(n);
        names.set(id.toString(), n);
        return id;
      },
      get: (id: DurableObjectId, o?: DurableObjectNamespaceGetDurableObjectOptions) => {
        const stub = ns.get(id, o);
        if (!(names.get(id.toString()) ?? '').startsWith('platform:key:')) return stub;
        return new Proxy(stub, { get: () => () => Promise.reject(new Error('limiter down')) });
      },
    } as unknown as typeof env.RATE_LIMITER;
    for (const path of [`/v1/platform/usage${RANGE}`, `/v1/platform/apps/${net.a1.id}/usage${RANGE}`]) {
      const r = await get(net.k, path, { bindings: { RATE_LIMITER: failing } });
      expect([r.status, r.body.code], path).toEqual([503, 'rate_limiter_unavailable']);
      expect(r.text).not.toContain(net.a1.id);
    }
    expect(await callsOf(net.k.id)).toEqual([]);
  });

  it('10 a minute per key, then `429 platform:key:report:minute` with retry-after; app operations still work', async () => {
    const net = await network();
    const now = freshNow();
    for (let i = 0; i < PLATFORM_USAGE_LIMITS.perKeyPerMinute; i++) expect((await get(net.k, `/v1/platform/usage${RANGE}`, { now: now + i * 200 })).status, `call ${i + 1}`).toBe(200);
    const over = await get(net.k, `/v1/platform/usage${RANGE}`, { now: now + 2500 });
    expect([over.status, over.body.code, over.body.limit]).toEqual([429, 'rate_limited', 'platform:key:report:minute']);
    expect(Number(over.res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await get(net.k, `/v1/platform/apps/${net.a1.id}/usage${RANGE}`, { now: now + 2600 })).status).toBe(429);
    expect((await get(net.k, '/v1/platform/apps', { now: now + 2700 })).status).toBe(200);
    expect((await get(net.k, '/v1/platform/credential', { now: now + 2800 })).status).toBe(200);
    // The refused calls didn't spend the key's ordinary minute: 10 reports, 2 others counted.
    const left = await placedStub(env, env.RATE_LIMITER, `platform:key:${net.k.id}`).hit([...PLATFORM_WINDOWS.key], now + 2900, 60 - 12);
    expect(left.ok).toBe(true);
  });

  it('100 a UTC day per key, then `429 platform:key:report:day`; app operations still work', async () => {
    const net = await network();
    const now = freshNow();
    expect(await placedStub(env, env.RATE_LIMITER, `platform:key:${net.k.id}`).hit([PLATFORM_WINDOWS.report[1]], now, PLATFORM_USAGE_LIMITS.perKeyPerDay - 1)).toEqual({ ok: true });
    expect((await get(net.k, `/v1/platform/usage${RANGE}`, { now })).status).toBe(200);
    const over = await get(net.k, `/v1/platform/usage${RANGE}`, { now: now + 500 });
    expect([over.status, over.body.limit]).toEqual([429, 'platform:key:report:day']);
    // Until the UTC day ends, however little of it is left when the test runs.
    expect(Number(over.res.headers.get('retry-after'))).toBe(Math.ceil((DAY - ((now + 500) % DAY)) / 1000));
    expect((await get(net.k, '/v1/platform/apps', { now: now + 1000 })).status).toBe(200);
    // Only the admitted calls are in the log: the refused one isn't recorded.
    expect((await callsOf(net.k.id)).map((c) => [c.route, c.status])).toEqual([
      ['/v1/platform/usage', 200],
      ['/v1/platform/apps', 200],
    ]);
  });

  it('the routes are the report’s two, GET only, not kill switches, never allowed while off or frozen', () => {
    const report = PLATFORM_ROUTES.filter((r) => r.report === true);
    expect(report.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /v1/platform/usage', 'GET /v1/platform/apps/:appId/usage']);
    for (const r of report) expect([r.idempotency, r.killSwitch, r.allowOff, r.allowFrozen, r.breaker, r.selfRevoke]).toEqual(['none', undefined, undefined, undefined, undefined, undefined]);
  });
});
