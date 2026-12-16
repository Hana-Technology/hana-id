// D1077: the unlock checks the owner's "end every session" time (`sessions_valid_from_ms`; vault/floor.ts). Each test
// is one named behaviour of the design (_design/unlock-sessions-valid-from, section 5): unlock, wake and touch refuse a
// share opened before the floor and blank it; equality is live; a raise between the first read and the counter move
// still refuses; the safe rule for a share with no open time; share-status before the sweep; sign-outs never wait for
// the floor; share creation's open time; the refresher (highest good read wins, an old block is no good read, never
// lowered, one provider down is still a read); the sweep (exact, paged, resumable, `swept_ms` last, one event); the
// staleness tiers (fresh: no chain call; 3 to 15 min: one read, let through when it fails; past 15 min: 503 and
// nothing touched; no row: read); the cron's gates on a 1-minute schedule; every slide or wake carries the condition;
// and the unlock's D1 statements and phases unchanged in the normal case.
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { isHourlyRun, isQuarterHourRun } from '../src/index.ts';
import { consentStatus } from '../src/vault/consent-store.ts';
import {
  FLOOR_BLOCK_MAX_AGE_MS,
  FLOOR_FRESH_MS,
  FLOOR_FUTURE_MARGIN_MS,
  FLOOR_429_JITTER_MS,
  FLOOR_429_RETRIES,
  FLOOR_429_WAIT_MS,
  FLOOR_GRACE_MS,
  FLOOR_RETRY_MIN_LEFT_MS,
  FLOOR_RUN_RETRIES,
  NULL_OPENED_MARGIN_MS,
  ONE_READ_FRESH_MS,
  REQUEST_GOOD_QUORUM,
  REQUEST_SHARE_MS,
  type FloorReads,
  floorFresh,
  judgeFloor,
  requestCheckedAt,
  REQUEST_READ_TIMEOUT_MS,
  type FloorRead,
  backgroundRefreshRunning,
  clearRequestReads,
  getFloorRow,
  readFloor,
  readFloorAt,
  refreshSessionsFloor,
  requestRead,
  rpcHost,
  sweepFloor,
} from '../src/vault/floor.ts';
import { rpcHealth } from '../src/near/rpc.ts';
import { clearKekCache } from '../src/vault/kek.ts';
import { OPENED_FUTURE_MARGIN_MS, trustedOpenedAt } from '../src/vault/floor-sql.ts';
import { AdminRpc } from '../src/rpc/admin.ts';
import { hana, system } from './rpc-helpers.ts';
import { type Chain, ORIGIN, type SeededApp, call, chain, seedApp } from './helpers.ts';
import { HOUR, VAULT, act, autoApprovePolicy, createShareBody, setSettings, signVault, spentSession, storedShare, vaultHeaders, watchedD1 } from './vault-helpers.ts';
import { consentRegisterPayload } from '@hana-id/core/home';
import { policyId as computePolicyId } from '@hana-id/core/policy';
import { base64UrlEncode, fromHex } from '../src/bytes.ts';

const SIGNER = env.SIGNER_ACCOUNT;
const MIN = 60_000;
const DAY = 24 * HOUR;

// Each test starts with no floor row and no shares (the file's tests share one database; the sweep reads every row).
beforeEach(async () => {
  clearRequestReads();
  await env.DB.batch([env.DB.prepare('DELETE FROM sessions_floor'), env.DB.prepare('DELETE FROM vault_consents'), env.DB.prepare('DELETE FROM vault_shares'), env.DB.prepare("DELETE FROM security_events WHERE kind = 'sessions_floor_raised'")]);
});
afterEach(() => {
  vi.restoreAllMocks();
  clearKekCache();
});

/** The stored floor row as the refresher would leave it. */
async function setFloor(floorMs: number, checkedAt: number = Date.now(), sweptMs = 0): Promise<void> {
  await env.DB.prepare('INSERT OR REPLACE INTO sessions_floor (signer, floor_ms, checked_at, swept_ms) VALUES (?1, ?2, ?3, ?4)').bind(SIGNER, floorMs, checkedAt, sweptMs).run();
}

interface Made {
  spk: number[];
  shareId: number[];
  ks: number[];
}

/** A share through POST /v1/vault/shares on a v5 chain, its session opened at `openedAt` (chain clock); undefined: a session opened by v1 code (no open time). */
async function made(app: SeededApp, near: Chain, openedAt: number | undefined): Promise<Made> {
  const spk = spentSession(near, app.scope);
  if (openedAt === undefined) near.opened.delete(JSON.stringify(spk));
  else near.opened.set(JSON.stringify(spk), openedAt);
  const res = await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(spk, app.id) });
  if (res.status !== 201) throw new Error(`share: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { shareId: number[]; ks: number[] };
  return { spk, shareId: body.shareId, ks: body.ks };
}

async function rawShare(shareId: number[]): Promise<{ revoked_at: number | null; share_enc_len: number; counter: number; session_opened_at: number | null; created_at: number }> {
  return (await env.DB.prepare('SELECT revoked_at, length(share_enc) AS share_enc_len, counter, session_opened_at, created_at FROM vault_shares WHERE share_id = ?1').bind(Uint8Array.from(shareId)).first())!;
}

const setup = async (): Promise<{ app: SeededApp; near: Chain }> => {
  const near = chain({}, { fingerprints: true });
  return { app: await seedApp(), near };
};

async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const getConfigReads = (near: Chain): number => near.viewCalls.filter((v) => v.method === 'get_config').length;

/** Console lines as parsed JSON, while `fn` runs. */
async function linesOf(fn: () => Promise<unknown>): Promise<Record<string, unknown>[]> {
  const lines: string[] = [];
  const spies = (['log', 'warn', 'error'] as const).map((level) => vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' '))));
  try {
    await fn();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l) as Record<string, unknown>);
}

describe('unlock, wake and touch judge the share by the stored floor', () => {
  it('a share whose session was opened before the floor: 410 share_revoked, the row revoked with its key blanked, the counter not moved, no K_s', async () => {
    const { app, near } = await setup();
    const opened = Date.now() - HOUR;
    const shares = { unlock: await made(app, near, opened), wake: await made(app, near, opened), touch: await made(app, near, opened) };
    await setFloor(opened + 1);
    for (const [action, s] of Object.entries(shares) as ['unlock' | 'wake' | 'touch', Made][]) {
      const res = await act(app, s, action, 1);
      const body = (await res.json()) as Record<string, unknown>;
      expect([res.status, body.code], action).toEqual([410, 'share_revoked']);
      expect(body).not.toHaveProperty('ks');
      const row = await rawShare(s.shareId);
      expect(row.revoked_at, action).not.toBeNull();
      expect(row.share_enc_len, action).toBe(0);
      expect(row.counter, action).toBe(0);
      // And for good: the next try says the same.
      expect((await act(app, s, action, 1)).status).toBe(410);
    }
  });

  it('a share whose session was opened at or after the floor answers as before (equality is live, as in the contract)', async () => {
    const { app, near } = await setup();
    const opened = Date.now() - HOUR;
    const at = await made(app, near, opened);
    const after = await made(app, near, opened + 1);
    await setFloor(opened);
    const res = await act(app, at, 'unlock', 1);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ks: number[] }).ks).toEqual(at.ks);
    expect((await act(app, at, 'wake', 2)).status).toBe(200);
    expect((await act(app, at, 'touch', 3)).status).toBe(200);
    expect((await act(app, after, 'unlock', 1)).status).toBe(200);
    expect((await rawShare(at.shareId)).revoked_at).toBeNull();
  });

  it('a floor raised between the first read and the counter move still refuses, and the refusal says share_revoked', async () => {
    const { app, near } = await setup();
    const opened = Date.now() - HOUR;
    for (const action of ['unlock', 'wake', 'touch'] as const) {
      await setFloor(0);
      const s = await made(app, near, opened);
      await setFloor(opened);
      // The raise lands as the counter-moving statement is sent (after the share was read and judged live).
      const { db } = watchedD1(async (sql) => {
        if (sql.startsWith('UPDATE vault_shares SET counter')) await setFloor(opened + 1);
      });
      const res = await act(app, s, action, 1, { env: { DB: db } });
      expect([res.status, ((await res.json()) as { code: string }).code], action).toEqual([410, 'share_revoked']);
      const row = await rawShare(s.shareId);
      expect(row.counter, action).toBe(0);
      expect(row.revoked_at, action).not.toBeNull();
      expect(row.share_enc_len, action).toBe(0);
    }
  });

  it('a share with no open time (made before migration 0050, or the read failed) is cut off while created_at < floor + 7 days + 2 minutes, live from there', async () => {
    const { app, near } = await setup();
    const cut = await made(app, near, undefined);
    const live = await made(app, near, undefined);
    expect((await rawShare(cut.shareId)).session_opened_at).toBeNull();
    const created = (await rawShare(live.shareId)).created_at;
    expect(NULL_OPENED_MARGIN_MS).toBe(7 * DAY + 2 * MIN);
    // created_at = floor + margin: live; one ms more of floor: cut off.
    await setFloor(created - NULL_OPENED_MARGIN_MS);
    expect((await act(app, live, 'unlock', 1)).status).toBe(200);
    const cutCreated = (await rawShare(cut.shareId)).created_at;
    await setFloor(Math.max(created, cutCreated) - NULL_OPENED_MARGIN_MS + 1);
    const res = await act(app, cut, 'unlock', 1);
    expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([410, 'share_revoked']);
  });

  it('share-status answers revoked for a cut-off share before the sweep has run, and moves nothing', async () => {
    const { app, near } = await setup();
    const opened = Date.now() - HOUR;
    const s = await made(app, near, opened);
    const status = async () => ((await (await call('/v1/vault/share-status', { headers: vaultHeaders(app), body: { shareId: s.shareId } })).json()) as { share: string }).share;
    expect(await status()).toBe('live');
    // A stale row: share-status never reads the chain or refuses; it says what the stored floor says.
    await setFloor(opened + 1, Date.now() - DAY);
    const before = await storedShare(s.shareId);
    const reads = getConfigReads(near);
    expect(await status()).toBe('revoked');
    expect(getConfigReads(near)).toBe(reads);
    expect(await storedShare(s.shareId)).toEqual(before);
    expect(before!.revoked_at).toBeNull();
  });

  it('revoke and revoke-all go through for a live share whatever the floor row says, with no chain read', async () => {
    const { app, near } = await setup();
    near.views.get_config = () => {
      throw new Error('rpc down');
    };
    const one = await made(app, near, Date.now());
    const two = await made(app, near, Date.now());
    const other = await made(app, near, Date.now());
    for (const row of [null, Date.now() - DAY]) {
      if (row !== null) await setFloor(0, row);
      const reads = getConfigReads(near);
      const s = row === null ? one : two;
      const action = row === null ? 'revoke' : 'revoke-all';
      const res = await act(app, s, action, 1);
      expect(res.status, action).toBe(200);
      expect(getConfigReads(near), action).toBe(reads);
    }
    expect((await rawShare(one.shareId)).revoked_at).not.toBeNull();
    expect((await rawShare(other.shareId)).revoked_at).not.toBeNull();
  });
});

describe('share creation records the session’s open time', () => {
  it('an open time from the future is never taken as it is (PR 422 review): past now + 2 min stores NULL (the safe rule), within the skew it is held to the API’s now', async () => {
    const { app, near } = await setup();
    const far = await made(app, near, Date.now() + OPENED_FUTURE_MARGIN_MS + MIN);
    expect((await rawShare(far.shareId)).session_opened_at).toBeNull();
    const before = Date.now();
    const near30 = await made(app, near, before + 30_000);
    const stored = (await rawShare(near30.shareId)).session_opened_at!;
    expect(stored).toBeGreaterThanOrEqual(before);
    expect(stored).toBeLessThanOrEqual(Date.now());
    // So a floor at any time the owner can set (never past the block time) still cuts it off.
    await setFloor(Date.now() + 1);
    expect((await act(app, near30, 'unlock', 1)).status).toBe(410);
    expect(trustedOpenedAt(null, 5)).toBeNull();
    expect(trustedOpenedAt(5 + OPENED_FUTURE_MARGIN_MS + 1, 5)).toBeNull();
    expect(trustedOpenedAt(5 + OPENED_FUTURE_MARGIN_MS, 5)).toBe(5);
    expect(trustedOpenedAt(3, 5)).toBe(3);
  });

  it('stores the chain’s open time; NULL when the view fails or isn’t there; never fails the share for it', async () => {
    const { app, near } = await setup();
    const opened = Date.now() - 5 * MIN;
    const s = await made(app, near, opened);
    expect((await rawShare(s.shareId)).session_opened_at).toBe(opened);
    near.views.get_session_opened = () => {
      throw new Error('view failed');
    };
    const failed = await made(app, near, opened);
    expect((await rawShare(failed.shareId)).session_opened_at).toBeNull();
    // A v4 contract has no such view (MethodNotFound).
    const v4 = chain();
    const v4App = await seedApp();
    const old = await made(v4App, v4, undefined);
    expect((await rawShare(old.shareId)).session_opened_at).toBeNull();
  });

  it('refuses a share the stored floor already cuts off (a raise recorded after the session was read): 404 unknown_session, no row', async () => {
    const { app, near } = await setup();
    const opened = Date.now() - HOUR;
    await setFloor(opened + 1);
    const spk = spentSession(near, app.scope);
    near.opened.set(JSON.stringify(spk), opened);
    const res = await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(spk, app.id) });
    expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([404, 'unknown_session']);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM vault_shares WHERE session_pk = ?1').bind(Uint8Array.from(spk)).first()).toEqual({ n: 0 });
    // One opened at the floor is made.
    expect((await made(app, near, opened + 1)).shareId).toHaveLength(16);
  });
});

/**
 * Providers by URL, each answering get_config with `floor` from a block `blockAgeMs` old (or down, or a shape of its
 * own). `at`: the clock the block's age is counted from; a test that judges at a fixed `now` passes it, so the age the
 * refresher sees is exactly `blockAgeMs` (with the real clock it shrinks by whatever time passes before the fetch).
 */
type Provider = {
  floor?: number;
  blockAgeMs?: number;
  down?: boolean;
  shape?: unknown;
  /** Answer HTTP 429 to this many calls (`method`: only to that method's), then answer as usual. */
  limited?: number;
  limitedMethod?: 'query' | 'block';
  /** Answer this status with this body to every call. */
  answer?: { status: number; body: string };
  /** The fetch fails (a network error), or never answers (until its signal aborts). */
  unreachable?: boolean;
  hang?: boolean;
  /** The block read answers no time. */
  noTime?: boolean;
};
function providers(map: Record<string, Provider>, at?: number): { calls: string[] } {
  const calls: string[] = [];
  const limitedLeft = new Map(Object.entries(map).map(([u, p]) => [u, p.limited ?? 0]));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const p = map[url];
    if (!p) throw new Error(`Unexpected fetch to ${url}`);
    const body = JSON.parse(String(init?.body)) as { id: string; method: string };
    calls.push(`${url} ${body.method}`);
    if (p.unreachable) throw new TypeError('fetch failed');
    if (p.hang) {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
      });
    }
    if ((limitedLeft.get(url) ?? 0) > 0 && (!p.limitedMethod || p.limitedMethod === body.method)) {
      limitedLeft.set(url, limitedLeft.get(url)! - 1);
      return new Response('Rate limits exceeded', { status: 429 });
    }
    if (p.answer) return new Response(p.answer.body, { status: p.answer.status });
    if (p.down) return new Response('<html>502</html>', { status: 502 });
    if (body.method === 'block' && p.noTime) return Response.json({ jsonrpc: '2.0', id: body.id, result: { header: { hash: 'B' } } });
    if (body.method === 'query') {
      const value = p.shape ?? { paused: false, sessions_valid_from_ms: p.floor };
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { result: [...new TextEncoder().encode(JSON.stringify(value))], block_hash: 'B', block_height: 1 } });
    }
    return Response.json({ jsonrpc: '2.0', id: body.id, result: { header: { hash: 'B', timestamp_nanosec: String(BigInt((at ?? Date.now()) - (p.blockAgeMs ?? 0)) * 1_000_000n) } } });
  });
  return { calls };
}
const A = 'https://a.rpc.test';
const B = 'https://b.rpc.test';
const C = 'https://c.rpc.test';
const threeProviders = { ...env, NEAR_RPC: A, NEAR_RPC_FALLBACKS: JSON.stringify([B, C]) } as typeof env;

describe('the refresher', () => {
  it('asks every provider on its own and keeps the highest good read: one lagging provider can’t hide a raise', async () => {
    const { calls } = providers({ [A]: { floor: 100 }, [B]: { floor: 300 }, [C]: { floor: 200 } });
    const now = Date.now();
    const r = await refreshSessionsFloor(threeProviders, now);
    expect(r).toMatchObject({ floorMs: 300, checkedAt: now, good: 3, failed: 0 });
    expect(calls.filter((c) => c.endsWith('query')).sort()).toEqual([`${A} query`, `${B} query`, `${C} query`]);
    expect(await getFloorRow(env.DB, SIGNER)).toMatchObject({ floorMs: 300, checkedAt: now });
  });

  it('a provider answering from a block a minute old or more is no good read; nor is a wrong shape or a value past now + 2 min', async () => {
    // One frozen clock for the judge and the blocks (the refresher takes `now`), so no edge depends on elapsed time.
    const now = Date.UTC(2026, 11, 15, 10, 0);
    // Well clear of the edges: 90 s old, 10 s old, a wrong shape.
    providers({ [A]: { floor: 900, blockAgeMs: FLOOR_BLOCK_MAX_AGE_MS + 30_000 }, [B]: { floor: 50, blockAgeMs: 10_000 }, [C]: { shape: { sessions_valid_from_ms: '7' } } }, now);
    expect(await refreshSessionsFloor(threeProviders, now)).toMatchObject({ floorMs: 50, good: 1, failed: 2 });
    providers({ [A]: { floor: now + FLOOR_FUTURE_MARGIN_MS + 30_000 } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000)).toEqual({ ok: false, reason: 'future_value' });
    providers({ [A]: { floor: now + FLOOR_FUTURE_MARGIN_MS - 30_000 } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000)).toEqual({ ok: true, floorMs: now + FLOOR_FUTURE_MARGIN_MS - 30_000 });
    providers({ [A]: { shape: [1] } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000)).toEqual({ ok: false, reason: 'shape', step: 'view' });
    // The exact edges: a block a minute old is old, one a millisecond younger is good; a value at now + 2 min is good,
    // one a millisecond past it is not.
    providers({ [A]: { floor: 1, blockAgeMs: FLOOR_BLOCK_MAX_AGE_MS } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000)).toEqual({ ok: false, reason: 'old_block', blockAgeMs: FLOOR_BLOCK_MAX_AGE_MS });
    providers({ [A]: { floor: 1, blockAgeMs: FLOOR_BLOCK_MAX_AGE_MS - 1 } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000)).toEqual({ ok: true, floorMs: 1 });
    providers({ [A]: { floor: now + FLOOR_FUTURE_MARGIN_MS } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000)).toEqual({ ok: true, floorMs: now + FLOOR_FUTURE_MARGIN_MS });
    providers({ [A]: { floor: now + FLOOR_FUTURE_MARGIN_MS + 1 } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000)).toEqual({ ok: false, reason: 'future_value' });
  });

  it('never lowers the stored floor; one provider down is still a good read', async () => {
    await setFloor(500, Date.now() - HOUR);
    providers({ [A]: { down: true }, [B]: { floor: 400 }, [C]: { down: true } });
    const now = Date.now();
    expect(await refreshSessionsFloor(threeProviders, now)).toMatchObject({ floorMs: 500, checkedAt: now, good: 1, failed: 2 });
    expect(await getFloorRow(env.DB, SIGNER)).toMatchObject({ floorMs: 500, checkedAt: now });
  });

  it('no good read writes nothing and logs sessions_floor_read_failed (error), and sessions_floor_stale as the last read turns 3 and 15 minutes old', async () => {
    const t0 = Date.now();
    // Swept already: these runs have no sweep to do.
    await setFloor(7, t0, 7);
    const down = async (r: (url: string) => Promise<FloorRead>, at: number) => linesOf(() => refreshSessionsFloor(env, at, r));
    const fail = async (): Promise<FloorRead> => ({ ok: false, reason: 'timeout' });
    const at = (ms: number) => down(fail, t0 + ms);
    const one = await at(MIN);
    expect(one.map((l) => l.event)).toEqual(['sessions_floor_provider_failed', 'sessions_floor_read_failed']);
    expect(one[0]).toMatchObject({ level: 'warn', event: 'sessions_floor_provider_failed', code: 'timeout', rpcEndpoint: 0, rpcHost: new URL(env.NEAR_RPC).host });
    expect(one[1]).toMatchObject({ level: 'error', code: 'near_unavailable', failedReads: 1, floorAgeMs: MIN });
    expect((await at(FLOOR_FRESH_MS)).filter((l) => l.event === 'sessions_floor_stale')).toEqual([expect.objectContaining({ level: 'error', code: 'stale' })]);
    expect((await at(FLOOR_FRESH_MS + MIN)).filter((l) => l.event === 'sessions_floor_stale')).toEqual([]);
    expect((await at(FLOOR_GRACE_MS)).filter((l) => l.event === 'sessions_floor_stale')).toEqual([expect.objectContaining({ code: 'unavailable' })]);
    expect(await getFloorRow(env.DB, SIGNER)).toEqual({ floorMs: 7, checkedAt: t0, sweptMs: 7 });
    // No line names a URL (they can carry an API key): the host alone (D1082).
    const later = JSON.stringify(await at(2 * MIN));
    expect(later).toContain(`"rpcHost":"${new URL(env.NEAR_RPC).host}"`);
    expect(later).not.toContain(env.NEAR_RPC.includes('://') ? '://' : env.NEAR_RPC);
  });
});

describe('each provider\'s failure, logged and returned (D1082)', () => {
  const now = Date.UTC(2026, 11, 15, 10, 0);
  const noWait = { sleep: async () => undefined, random: () => 0 };

  it('names why a read failed: timeout, network, HTTP status, no JSON-RPC answer, a node\'s JSON-RPC error, no block time, and the call it stopped at', async () => {
    providers({ [A]: { hang: true } }, now);
    expect(await readFloorAt(A, SIGNER, now, 50)).toEqual({ ok: false, reason: 'timeout', step: 'view' });
    providers({ [A]: { unreachable: true } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000)).toEqual({ ok: false, reason: 'network', step: 'view' });
    providers({ [A]: { down: true } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000)).toEqual({ ok: false, reason: 'http_5xx', status: 502, step: 'view' });
    providers({ [A]: { answer: { status: 200, body: '<html>hello</html>' } } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000)).toEqual({ ok: false, reason: 'not_jsonrpc', status: 200, step: 'view' });
    // rpc.testnet.near.org's and rpc.testnet.pagoda.co's answer once deprecated: a JSON-RPC error on a 403.
    providers({ [A]: { answer: { status: 403, body: JSON.stringify({ jsonrpc: '2.0', id: 'x', error: { code: -429, message: 'THIS ENDPOINT IS DEPRECATED!' } }) } } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000)).toEqual({ ok: false, reason: 'rpc_error', status: 403, step: 'view' });
    providers({ [A]: { floor: 1, noTime: true } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000)).toEqual({ ok: false, reason: 'no_block_time', step: 'block' });
    providers({ [A]: { floor: 1, limited: 9, limitedMethod: 'block' } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000, noWait)).toEqual({ ok: false, reason: 'http_429', status: 429, step: 'block', retries: 2 });
  });

  it('a 429 is retried after a jittered wait, at most twice, only while the bound leaves room', async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    const { calls } = providers({ [A]: { floor: 9, limited: 1 } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000, { sleep, random: () => 0.5 })).toEqual({ ok: true, floorMs: 9, retries: 1 });
    expect(waits).toEqual([FLOOR_429_WAIT_MS + FLOOR_429_JITTER_MS / 2]);
    expect(calls).toEqual([`${A} query`, `${A} query`, `${A} block`]);
    // A 429 on the block read is retried on its own (the view is not asked again); the retries are counted across both.
    const both = providers({ [A]: { floor: 9, limited: 1, limitedMethod: 'block' } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000, noWait)).toEqual({ ok: true, floorMs: 9, retries: 1 });
    expect(both.calls).toEqual([`${A} query`, `${A} block`, `${A} block`]);
    // Always limited: two retries, then the 429 is the answer.
    const always = providers({ [A]: { floor: 9, limited: 99 } }, now);
    expect(await readFloorAt(A, SIGNER, now, 1000, noWait)).toEqual({ ok: false, reason: 'http_429', status: 429, step: 'view', retries: FLOOR_429_RETRIES });
    expect(always.calls).toHaveLength(1 + FLOOR_429_RETRIES);
    // No room left in the bound after the wait: no retry (a bound of 400 ms minus a 150 ms wait leaves under 300 ms).
    const tight = providers({ [A]: { floor: 9, limited: 1 } }, now);
    expect(await readFloorAt(A, SIGNER, now, FLOOR_429_WAIT_MS + FLOOR_RETRY_MIN_LEFT_MS - 1, noWait)).toEqual({ ok: false, reason: 'http_429', status: 429, step: 'view' });
    expect(tight.calls).toHaveLength(1);
    // Other failures are never retried.
    const down = providers({ [A]: { down: true } }, now);
    await readFloorAt(A, SIGNER, now, 1000, noWait);
    expect(down.calls).toHaveLength(1);
  });

  it('one provider\'s 429 never counts against another: each read has its own health record, and the isolate\'s is untouched', async () => {
    rpcHealth.clear();
    providers({ [A]: { limited: 99, floor: 5 }, [B]: { floor: 7 }, [C]: { floor: 6 } }, now);
    const r = await readFloor(threeProviders, now, 1000, (url, signer, at, t) => readFloorAt(url, signer, at, t, noWait));
    expect(r).toMatchObject({ best: 7, good: 2, failed: 1 });
    expect(r.providers).toEqual([
      { host: 'a.rpc.test', ok: false, reason: 'http_429', status: 429, step: 'view', retries: 2 },
      { host: 'b.rpc.test', ok: true },
      { host: 'c.rpc.test', ok: true },
    ]);
    expect(rpcHealth.order([A, B, C])).toEqual([0, 1, 2]);
  });

  it('logs every failed provider (warn) with its index, host and reason, also when another read was good; never the path or query (they can carry a key)', async () => {
    const KEYED = 'https://d.rpc.test/v1/secret-path?apikey=key-7f3a9c';
    const withKey = { ...env, NEAR_RPC: A, NEAR_RPC_FALLBACKS: JSON.stringify([B, C, KEYED]) } as typeof env;
    providers({ [A]: { floor: 50 }, [B]: { floor: 1, blockAgeMs: 90_000 }, [C]: { answer: { status: 429, body: 'Rate limits exceeded' } }, [KEYED]: { down: true } }, now);
    let r: Awaited<ReturnType<typeof refreshSessionsFloor>> | undefined;
    const lines = await linesOf(async () => {
      r = await refreshSessionsFloor(withKey, now, (url, signer, at, t) => readFloorAt(url, signer, at, t, noWait));
    });
    expect(r).toMatchObject({ floorMs: 50, good: 1, failed: 3 });
    expect(r!.providers.map((p) => [p.host, p.ok, p.reason])).toEqual([
      ['a.rpc.test', true, undefined],
      ['b.rpc.test', false, 'old_block'],
      ['c.rpc.test', false, 'http_429'],
      ['d.rpc.test', false, 'http_5xx'],
    ]);
    const failed = lines.filter((l) => l.event === 'sessions_floor_provider_failed');
    expect(failed).toEqual([
      expect.objectContaining({ level: 'warn', outcome: 'error', code: 'old_block', rpcEndpoint: 1, rpcHost: 'b.rpc.test', blockAgeMs: 90_000 }),
      expect.objectContaining({ level: 'warn', code: 'http_429', rpcEndpoint: 2, rpcHost: 'c.rpc.test', status: 429, floorStep: 'view', retries: 2 }),
      expect.objectContaining({ level: 'warn', code: 'http_5xx', rpcEndpoint: 3, rpcHost: 'd.rpc.test', status: 502, floorStep: 'view' }),
    ]);
    // A good read with failures beside it is no read failure.
    expect(lines.filter((l) => l.event === 'sessions_floor_read_failed')).toEqual([]);
    const text = JSON.stringify(lines) + JSON.stringify(r);
    for (const secret of ['secret-path', 'apikey', 'key-7f3a9c', 'https://']) expect(text).not.toContain(secret);
  });

  it('a request\'s own read: a provider slower than the bound never holds it up once a read is good, and is not logged as failed (PR 429\'s review)', async () => {
    const { calls } = providers({ [A]: { floor: 40 }, [B]: { hang: true }, [C]: { floor: 30 } }, now);
    const t0 = Date.now();
    let r: Awaited<ReturnType<typeof readFloor>> | undefined;
    const lines = await linesOf(async () => {
      r = await readFloor(threeProviders, now, REQUEST_READ_TIMEOUT_MS, readFloorAt, 'request');
    });
    expect(Date.now() - t0).toBeLessThan(REQUEST_READ_TIMEOUT_MS - 500);
    expect(r).toEqual({
      best: 40,
      good: 2,
      failed: 0,
      providers: [
        { host: 'a.rpc.test', ok: true },
        { host: 'b.rpc.test', ok: false, reason: 'not_waited' },
        { host: 'c.rpc.test', ok: true },
      ],
    });
    expect(lines.filter((l) => l.event === 'sessions_floor_provider_failed')).toEqual([]);
    expect(calls.filter((c) => c.startsWith(B))).toEqual([`${B} query`]);
  });

  it('a request\'s own read retries no 429, and its log names the request\'s bound; the cron\'s names its own', async () => {
    const { calls } = providers({ [A]: { floor: 1, limited: 99 } }, now);
    const one = { ...env, NEAR_RPC: A, NEAR_RPC_FALLBACKS: undefined } as typeof env;
    const req = await linesOf(() => readFloor(one, now, REQUEST_READ_TIMEOUT_MS, (u, sg, at, t, o) => readFloorAt(u, sg, at, t, { ...o, ...noWait }), 'request'));
    expect(calls).toEqual([`${A} query`]);
    expect(req).toEqual([expect.objectContaining({ event: 'sessions_floor_provider_failed', code: 'http_429', floorRun: 'request', boundMs: REQUEST_READ_TIMEOUT_MS })]);
    providers({ [A]: { hang: true } }, now);
    const cron = await linesOf(() => readFloor(one, now, 60));
    expect(cron).toEqual([expect.objectContaining({ code: 'timeout', floorRun: 'cron', boundMs: 60 })]);
  });

  it('the cron\'s run retries at most FLOOR_RUN_RETRIES 429s over every provider together (the free plan\'s 50 fetches a run)', async () => {
    expect(FLOOR_RUN_RETRIES).toBe(2);
    const D = 'https://d.rpc.test';
    const four = { ...env, NEAR_RPC: A, NEAR_RPC_FALLBACKS: JSON.stringify([B, C, D]) } as typeof env;
    const { calls } = providers({ [A]: { limited: 99 }, [B]: { limited: 99 }, [C]: { limited: 99 }, [D]: { limited: 99 } }, now);
    const r = await readFloor(four, now, 1000, (u, sg, at, t, o) => readFloorAt(u, sg, at, t, { ...o, ...noWait }));
    expect(r.good).toBe(0);
    expect(calls).toHaveLength(4 + FLOOR_RUN_RETRIES);
    expect(r.providers.reduce((n, p) => n + (p.retries ?? 0), 0)).toBe(FLOOR_RUN_RETRIES);
  });

  it('a 429\'s Retry-After is honoured when the bound holds it, and means no retry when it doesn\'t', async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    let n = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { id: string; method: string };
      if (n++ === 0) return new Response('slow down', { status: 429, headers: { 'retry-after': '1' } });
      if (body.method === 'query') return Response.json({ jsonrpc: '2.0', id: body.id, result: { result: [...new TextEncoder().encode(JSON.stringify({ sessions_valid_from_ms: 3 }))], block_hash: 'B' } });
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { header: { hash: 'B', timestamp_nanosec: String(BigInt(now) * 1_000_000n) } } });
    });
    expect(await readFloorAt(A, SIGNER, now, 8_000, { sleep, random: () => 0 })).toEqual({ ok: true, floorMs: 3, retries: 1 });
    expect(waits).toEqual([1000]);
    n = 0;
    expect(await readFloorAt(A, SIGNER, now, 1_200, { sleep, random: () => 0 })).toEqual({ ok: false, reason: 'http_429', status: 429, step: 'view' });
    expect(waits).toEqual([1000]);
  });

  it('a request\'s read result (a value with its time, never a promise) is reused by the isolate\'s requests for REQUEST_SHARE_MS; none: a read of its own', async () => {
    let reads = 0;
    const counted = async (): Promise<FloorRead> => (reads++, { ok: true, floorMs: 11 });
    const first = await requestRead(threeProviders, now, counted);
    expect(first).toEqual({ at: now, reads: expect.objectContaining({ best: 11, good: 3 }) });
    expect(reads).toBe(3);
    // Within REQUEST_SHARE_MS: the same result, no read.
    expect(await requestRead(threeProviders, now + REQUEST_SHARE_MS - 1, counted)).toBe(first);
    expect(reads).toBe(3);
    // Past it, or another endpoint list: a read of its own.
    expect((await requestRead(threeProviders, now + REQUEST_SHARE_MS, counted)).at).toBe(now + REQUEST_SHARE_MS);
    expect(reads).toBe(6);
    await requestRead({ ...threeProviders, NEAR_RPC_FALLBACKS: JSON.stringify([B]) } as typeof env, now + REQUEST_SHARE_MS, counted);
    expect(reads).toBe(8);
    // Two requests at once each read (neither awaits the other's promise).
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const gated = async (): Promise<FloorRead> => (reads++, await gate, { ok: true, floorMs: 12 });
    const later = now + 10 * REQUEST_SHARE_MS;
    const a = requestRead(threeProviders, later, gated);
    const b = requestRead(threeProviders, later, gated);
    release();
    expect((await a).reads.best).toBe(12);
    expect((await b).reads.best).toBe(12);
    expect(reads).toBe(14);
  });

  it('a request\'s read waits for all providers but one: a fast provider with the old floor never hides a slower one\'s raise', async () => {
    const D = 'https://d.rpc.test';
    const four = { ...env, NEAR_RPC: A, NEAR_RPC_FALLBACKS: JSON.stringify([B, C, D]) } as typeof env;
    // A answers at once with the old floor; B (raised) and C (old) 300 ms later; D never.
    const at = (ms: number, floor: number): typeof readFloorAt => async () => (await new Promise((r) => setTimeout(r, ms)), { ok: true, floorMs: floor });
    const byUrl: Record<string, typeof readFloorAt> = { [A]: at(0, 100), [B]: at(300, 200), [C]: at(300, 100), [D]: () => new Promise(() => undefined) };
    const t0 = Date.now();
    const r = await readFloor(four, now, REQUEST_READ_TIMEOUT_MS, (u, ...rest) => byUrl[u]!(u, ...rest), 'request');
    expect(r.best).toBe(200);
    expect(r.providers.map((p) => p.reason ?? 'good')).toEqual(['good', 'good', 'good', 'not_waited']);
    expect(Date.now() - t0).toBeLessThan(REQUEST_READ_TIMEOUT_MS - 400);
    // Two providers: both are waited for.
    const two = { ...env, NEAR_RPC: A, NEAR_RPC_FALLBACKS: JSON.stringify([B]) } as typeof env;
    expect((await readFloor(two, now, REQUEST_READ_TIMEOUT_MS, (u, ...rest) => byUrl[u]!(u, ...rest), 'request')).best).toBe(200);
  });

  it('a request\'s read made good by one provider alone keeps the row fresh ONE_READ_FRESH_MS, not FLOOR_FRESH_MS; two or more: FLOOR_FRESH_MS', async () => {
    const one = (r: Partial<FloorReads>): FloorReads => ({ best: 5, good: 1, failed: 2, providers: [{ host: 'a', ok: true }, { host: 'b', ok: false }, { host: 'c', ok: false }], ...r });
    expect(requestCheckedAt(one({}), now)).toBe(now - FLOOR_FRESH_MS + ONE_READ_FRESH_MS);
    expect(requestCheckedAt(one({ good: 2 }), now)).toBe(now);
    expect(requestCheckedAt(one({ providers: [{ host: 'a', ok: true }] }), now)).toBe(now);
    // Through the judge: past the grace, only A answers; the row it writes is fresh for ONE_READ_FRESH_MS.
    providers({ [A]: { floor: 9 }, [B]: { down: true }, [C]: { down: true } });
    const t = Date.now();
    const judged = await judgeFloor(threeProviders, { floorMs: null, checkedAt: null }, t);
    expect(judged).toEqual({ ok: true, floorMs: 9, readChain: true });
    const row = (await getFloorRow(env.DB, SIGNER))!;
    expect(row.checkedAt).toBe(t - FLOOR_FRESH_MS + ONE_READ_FRESH_MS);
    expect(floorFresh(row, t + ONE_READ_FRESH_MS - 1)).toBe(true);
    expect(floorFresh(row, t + ONE_READ_FRESH_MS)).toBe(false);
  });

  it('a failed read never counts toward a request\'s settle: two fast failures and one good old floor wait for a slower provider\'s raise (review after PR 429)', async () => {
    expect(REQUEST_GOOD_QUORUM).toBe(2);
    const D = 'https://d.rpc.test';
    const four = { ...env, NEAR_RPC: A, NEAR_RPC_FALLBACKS: JSON.stringify([B, C, D]) } as typeof env;
    const after = (ms: number, r: FloorRead): typeof readFloorAt => async () => (await new Promise((res) => setTimeout(res, ms)), r);
    // FastNear's and ZAN's 429s at once, an old floor at once, the raise 600 ms later (past the 250 ms settle).
    const byUrl: Record<string, typeof readFloorAt> = {
      [A]: after(0, { ok: false, reason: 'http_429', status: 429 }),
      [B]: after(0, { ok: false, reason: 'http_429', status: 429 }),
      [C]: after(0, { ok: true, floorMs: 100 }),
      [D]: after(600, { ok: true, floorMs: 200 }),
    };
    const r = await readFloor(four, now, REQUEST_READ_TIMEOUT_MS, (u, ...rest) => byUrl[u]!(u, ...rest), 'request');
    expect(r).toMatchObject({ best: 200, good: 2, failed: 2 });
    expect(r.providers.some((p) => p.reason === 'not_waited')).toBe(false);
    expect(requestCheckedAt(r, now)).toBe(now);
    // One good read and nothing else in time: the full bound is waited, never 250 ms.
    const slow: Record<string, typeof readFloorAt> = { ...byUrl, [D]: () => new Promise<FloorRead>(() => undefined) };
    const t0 = Date.now();
    const lone = await readFloor(four, now, 400, (u, ...rest) => slow[u]!(u, ...rest), 'request');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(390);
    expect(lone).toMatchObject({ best: 100, good: 1, failed: 3 });
  });

  it('a request\'s read that stopped waiting for a provider keeps the row fresh ONE_READ_FRESH_MS only, even with two good reads', async () => {
    const twoAndCut: FloorReads = {
      best: 5,
      good: 2,
      failed: 1,
      providers: [{ host: 'a', ok: true }, { host: 'b', ok: false, reason: 'http_429' }, { host: 'c', ok: true }, { host: 'd', ok: false, reason: 'not_waited' }],
    };
    expect(requestCheckedAt(twoAndCut, now)).toBe(now - FLOOR_FRESH_MS + ONE_READ_FRESH_MS);
    // Through the judge: A and C good, B hangs (not waited for): the row is fresh 30 s, not 3 minutes.
    providers({ [A]: { floor: 9 }, [B]: { hang: true }, [C]: { floor: 8 } });
    const t = Date.now();
    expect(await judgeFloor(threeProviders, { floorMs: null, checkedAt: null }, t)).toEqual({ ok: true, floorMs: 9, readChain: true });
    const row = (await getFloorRow(env.DB, SIGNER))!;
    expect(row.checkedAt).toBe(t - FLOOR_FRESH_MS + ONE_READ_FRESH_MS);
    expect(floorFresh(row, t + ONE_READ_FRESH_MS)).toBe(false);
  });

  it('rpcHost: the host alone, port kept, credentials and path dropped', () => {
    expect(rpcHost('https://user:pass@rpc.example:8443/v1/key-1?x=y')).toBe('rpc.example:8443');
    expect(rpcHost('not a url')).toBe('invalid');
  });
});

describe('the sweep', () => {
  it('ends exactly the live shares the floor cuts off, then writes swept_ms, one event and one line with the count; their consents read revoked', async () => {
    const { app, near } = await setup();
    const opened = Date.now() - HOUR;
    const cut = [await made(app, near, opened), await made(app, near, opened - MIN)];
    const kept = await made(app, near, opened + 1);
    const already = await made(app, near, opened);
    const revokedAt = Date.now() - 1000;
    await env.DB.prepare('UPDATE vault_shares SET revoked_at = ?2 WHERE share_id = ?1').bind(Uint8Array.from(already.shareId), revokedAt).run();
    const consentId = new Uint8Array(16).fill(41);
    const share = Uint8Array.from(cut[0]!.shareId);
    const row = await env.DB.prepare('SELECT session_pk, path_hash FROM vault_shares WHERE share_id = ?1').bind(share).first<{ session_pk: ArrayBuffer; path_hash: ArrayBuffer }>();
    await env.DB.prepare("INSERT INTO vault_consents (consent_id, app_id, share_id, session_pk, path_hash, partner_origin, policy_id, label, granted_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'p', 'Policy', ?7, ?8)")
      .bind(consentId, app.id, share, row!.session_pk, row!.path_hash, ORIGIN, Date.now(), Date.now() + HOUR)
      .run();
    expect(await consentStatus(env.DB, app.id, consentId, Date.now(), () => true, SIGNER)).not.toBe('revoked');
    await setFloor(opened + 1);
    const now = Date.now();
    const lines = await linesOf(() => sweepFloor(env.DB, SIGNER, now).then((r) => expect(r).toEqual({ ended: 2, done: true })));
    for (const s of cut) expect(await rawShare(s.shareId)).toMatchObject({ revoked_at: now, share_enc_len: 0 });
    expect(await rawShare(kept.shareId)).toMatchObject({ revoked_at: null });
    expect((await rawShare(already.shareId)).revoked_at).toBe(revokedAt);
    expect(await getFloorRow(env.DB, SIGNER)).toMatchObject({ floorMs: opened + 1, sweptMs: opened + 1 });
    const events = (await env.DB.prepare("SELECT detail_json FROM security_events WHERE kind = 'sessions_floor_raised'").all<{ detail_json: string }>()).results;
    expect(events.map((e) => JSON.parse(e.detail_json))).toEqual([{ signer: SIGNER, fromMs: 0, toMs: opened + 1, sharesEndedThisRun: 2 }]);
    expect(lines.filter((l) => l.event === 'sessions_floor_raised')).toEqual([expect.objectContaining({ floorMs: opened + 1, previousFloorMs: 0, ended: 2 })]);
    expect(await consentStatus(env.DB, app.id, consentId, Date.now(), () => true, SIGNER)).toBe('revoked');
    // Done: a second run does nothing, and writes no second event.
    expect(await sweepFloor(env.DB, SIGNER, Date.now())).toBeNull();
  });

  it('goes in pages, and a run a failure stops half way is continued by the next; swept_ms only moves once it is done', async () => {
    const { app, near } = await setup();
    const opened = Date.now() - HOUR;
    for (let i = 0; i < 5; i++) await made(app, near, opened);
    await setFloor(opened + 1);
    // Pages of 2 (a test-sized page): the second page's statement fails.
    let pages = 0;
    const { db } = watchedD1((sql) => {
      if (sql.includes('UPDATE vault_shares SET revoked_at') && ++pages === 2) throw new Error('D1 down');
    });
    const sweptPages = { SWEEP_PAGE: 2 };
    await expect(sweepFloor(db, SIGNER, Date.now(), 10, sweptPages.SWEEP_PAGE)).rejects.toThrow('D1 down');
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM vault_shares WHERE revoked_at IS NOT NULL').first())).toEqual({ n: 2 });
    expect((await getFloorRow(env.DB, SIGNER))!.sweptMs).toBe(0);
    // A run with too few pages leaves the rest for the next run, swept_ms unmoved.
    expect(await sweepFloor(env.DB, SIGNER, Date.now(), 1, 2)).toEqual({ ended: 2, done: false });
    expect((await getFloorRow(env.DB, SIGNER))!.sweptMs).toBe(0);
    expect(await sweepFloor(env.DB, SIGNER, Date.now(), 10, 2)).toEqual({ ended: 1, done: true });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM vault_shares WHERE revoked_at IS NULL').first())).toEqual({ n: 0 });
    expect((await getFloorRow(env.DB, SIGNER))!.sweptMs).toBe(opened + 1);
  });

  it('the refresher sweeps after a raise it reads (the cron and "refresh now" run it)', async () => {
    const { app, near } = await setup();
    const opened = Date.now() - HOUR;
    const s = await made(app, near, opened);
    near.sessionsValidFromMs = opened + 1;
    const r = await refreshSessionsFloor(env);
    expect(r).toMatchObject({ floorMs: opened + 1, good: 1, sweep: { ended: 1, done: true } });
    expect(await rawShare(s.shareId)).toMatchObject({ share_enc_len: 0 });
  });
});

describe('when the chain can’t be read (D1077 answer 1a)', () => {
  it('under 3 minutes old: no chain call on unlock, wake or touch', async () => {
    const { app, near } = await setup();
    const s = await made(app, near, Date.now());
    await setFloor(0, Date.now() - FLOOR_FRESH_MS + 20_000);
    const rpcBefore = near.rpcMethods.length;
    for (const [action, n] of [['unlock', 1], ['wake', 2], ['touch', 3]] as const) expect((await act(app, s, action, n)).status).toBe(200);
    expect(near.rpcMethods.length).toBe(rpcBefore);
  });

  it('3 to 15 minutes old: judged by the stored row at once (no chain call waited for, no floorRead phase), and a refresh runs behind the answer and records a good read; a failed refresh changes nothing and lets the next through', async () => {
    const { app, near } = await setup();
    const s = await made(app, near, Date.now());
    const stale = Date.now() - FLOOR_FRESH_MS - 1000;
    await setFloor(0, stale);
    let reads = getConfigReads(near);
    const res = await act(app, s, 'unlock', 1);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { timings: { phases: Record<string, number> } }).timings.phases).not.toHaveProperty('floorRead');
    await until(async () => (await getFloorRow(env.DB, SIGNER))!.checkedAt > stale, 'the background refresh recorded');
    expect(getConfigReads(near)).toBe(reads + 1);
    // The refresh fails: let through (nothing revoked), the row as it was.
    const older = Date.now() - FLOOR_GRACE_MS + 30_000;
    await setFloor(0, older);
    near.views.get_config = () => {
      throw new Error('rpc down');
    };
    reads = getConfigReads(near);
    for (const [action, n] of [['wake', 2], ['touch', 3]] as const) {
      // Each its own read: the last result is reused only for REQUEST_SHARE_MS (as if that long had passed).
      clearRequestReads();
      expect((await act(app, s, action, n)).status, action).toBe(200);
      await until(() => backgroundRefreshRunning() === null && getConfigReads(near) > reads, 'the refresh tried');
    }
    expect((await getFloorRow(env.DB, SIGNER))!.checkedAt).toBe(older);
    expect((await rawShare(s.shareId)).revoked_at).toBeNull();
  });

  it('3 to 15 minutes old, and the background read finds a raise: that unlock goes through on the row, the next is refused', async () => {
    const { app, near } = await setup();
    const opened = Date.now() - HOUR;
    const s = await made(app, near, opened);
    await setFloor(0, Date.now() - 5 * MIN);
    near.sessionsValidFromMs = opened + 1;
    expect((await act(app, s, 'unlock', 1)).status).toBe(200);
    await until(async () => (await getFloorRow(env.DB, SIGNER))!.floorMs === opened + 1, 'the raise recorded');
    const res = await act(app, s, 'unlock', 2);
    expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([410, 'share_revoked']);
  });

  it('a request that must read the chain itself waits at most REQUEST_READ_TIMEOUT_MS in all, every provider side by side', async () => {
    expect(REQUEST_READ_TIMEOUT_MS).toBe(1500);
    const hung = (): Promise<FloorRead> => new Promise(() => undefined);
    const t0 = Date.now();
    expect(await readFloor(threeProviders, t0, 60, hung)).toEqual({
      best: null,
      good: 0,
      failed: 3,
      providers: [A, B, C].map((u) => ({ host: new URL(u).host, ok: false, reason: 'timeout' })),
    });
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('over 15 minutes old and the read fails: 503 sessions_floor_unavailable on unlock, wake and touch, the share untouched (nobody signed out)', async () => {
    const { app, near } = await setup();
    const s = await made(app, near, Date.now());
    await setFloor(0, Date.now() - FLOOR_GRACE_MS - 1000);
    near.views.get_config = () => {
      throw new Error('rpc down');
    };
    const before = await storedShare(s.shareId);
    for (const [action, n] of [['unlock', 1], ['wake', 1], ['touch', 1]] as const) {
      const lines = await linesOf(async () => {
        const res = await act(app, s, action, n);
        expect([res.status, ((await res.json()) as { code: string }).code], action).toEqual([503, 'sessions_floor_unavailable']);
      });
      expect(lines.filter((l) => l.event === 'sessions_floor_unavailable')).toEqual([expect.objectContaining({ level: 'error' })]);
    }
    expect(await storedShare(s.shareId)).toEqual(before);
    // The chain is back: the next try past REQUEST_SHARE_MS works (the failed result is no longer reused).
    near.views.get_config = () => ({ sessions_valid_from_ms: 0 });
    clearRequestReads();
    expect((await act(app, s, 'unlock', 1)).status).toBe(200);
  });

  it('no row yet (a fresh env before its first cron run): the first unlock reads the chain and writes the row; refused while no read works', async () => {
    const { app, near } = await setup();
    const s = await made(app, near, Date.now());
    near.views.get_config = () => {
      throw new Error('rpc down');
    };
    expect((await act(app, s, 'unlock', 1)).status).toBe(503);
    expect(await getFloorRow(env.DB, SIGNER)).toBeNull();
    near.views.get_config = () => ({ sessions_valid_from_ms: 0 });
    // Within REQUEST_SHARE_MS the failed result is reused (no read): still 503; past it, a read of its own.
    expect((await act(app, s, 'unlock', 1)).status).toBe(503);
    clearRequestReads();
    expect((await act(app, s, 'unlock', 1)).status).toBe(200);
    expect(await getFloorRow(env.DB, SIGNER)).toMatchObject({ floorMs: 0 });
  });
});

describe('the cron on a 1-minute schedule', () => {
  it('over minutes 0 to 59, the quarter-hour jobs run 4 times and the hourly ones once (at :10, D1141)', () => {
    const hour = Date.UTC(2026, 11, 15, 10, 0);
    const minutes = Array.from({ length: 60 }, (_, m) => hour + m * MIN);
    expect(minutes.filter(isQuarterHourRun).map((t) => new Date(t).getUTCMinutes())).toEqual([0, 15, 30, 45]);
    expect(minutes.filter(isHourlyRun).map((t) => new Date(t).getUTCMinutes())).toEqual([10]);
  });

  it('every run refreshes the floor; a run off the quarter hour syncs no JWKS', async () => {
    const near = chain({}, { fingerprints: true });
    near.views.get_key_changes = () => [];
    near.sessionsValidFromMs = 1234;
    const run = async (minute: number) => {
      const ctx = createExecutionContext();
      await worker.scheduled(createScheduledController({ cron: '* * * * *', scheduledTime: Date.UTC(2026, 11, 15, 10, minute) }), env, ctx).catch(() => undefined);
      await waitOnExecutionContext(ctx);
    };
    await run(7);
    expect(near.jwksFetches).toBe(0);
    expect(await getFloorRow(env.DB, SIGNER)).toMatchObject({ floorMs: 1234 });
    near.sessionsValidFromMs = 2345;
    await run(15);
    expect(near.jwksFetches).toBeGreaterThan(0);
    expect(await getFloorRow(env.DB, SIGNER)).toMatchObject({ floorMs: 2345 });
  });
});

describe('the condition is on every statement that keeps a share alive', () => {
  it('the statements unlock, wake and touch send to move a share each read the stored floor', async () => {
    const { app, near } = await setup();
    const s = await made(app, near, Date.now());
    await setFloor(0);
    const { db, sql } = watchedD1();
    for (const [action, n] of [['unlock', 1], ['wake', 2], ['touch', 3]] as const) expect((await act(app, s, action, n, { env: { DB: db } })).status).toBe(200);
    const moves = sql.filter((q) => q.startsWith('UPDATE vault_shares SET counter'));
    expect(moves).toHaveLength(3);
    for (const q of moves) expect(q).toContain('FROM sessions_floor WHERE signer = ?7');
  });
  // The source side (no other statement slides a share) is scripts/test/floor-sources.test.ts (it reads the files).
});

describe('unlock latency stays on the existing statement', () => {
  it('a fresh floor row: the unlock’s D1 statements and phases are as before (share row, settings row, advance) and no chain call', async () => {
    const { app, near } = await setup();
    const s = await made(app, near, Date.now());
    await setFloor(0);
    const { db, sql } = watchedD1();
    const rpcBefore = near.rpcMethods.length;
    const res = await act(app, s, 'unlock', 1, { env: { DB: db } });
    const body = (await res.json()) as { timings: { phases: Record<string, number> } };
    expect(res.status).toBe(200);
    // The share row (with the floor in the same statement) and the counter move; the settings row beside them; no
    // statement of its own for the floor.
    expect(sql.filter((q) => q.includes('vault_shares'))).toHaveLength(2);
    expect(sql.filter((q) => q.includes('FROM apps a LEFT JOIN scopes'))).toHaveLength(1);
    expect(sql.filter((q) => q.includes('sessions_floor') && !q.includes('vault_shares'))).toEqual([]);
    expect(Object.keys(body.timings.phases)).toEqual(expect.arrayContaining(['shareRow', 'settingsRow', 'advance']));
    expect(body.timings.phases).not.toHaveProperty('floorRead');
    expect(near.rpcMethods.length).toBe(rpcBefore);
  });

  it('only a read the request waits for (a row past the grace, or none) is its own phase (floorRead)', async () => {
    const { app, near } = await setup();
    const s = await made(app, near, Date.now());
    await setFloor(0, Date.now() - FLOOR_GRACE_MS - MIN);
    const body = (await (await act(app, s, 'unlock', 1)).json()) as { timings: { phases: Record<string, number> } };
    expect(body.timings.phases).toHaveProperty('floorRead');
  });
});

describe('AdminRpc.refreshSessionsFloor ("refresh now")', () => {
  it('staff only; reads the chain at once and sweeps after a raise; takes no value', async () => {
    const { app, near } = await setup();
    const opened = Date.now() - HOUR;
    const s = await made(app, near, opened);
    near.sessionsValidFromMs = opened + 1;
    const rpc = new AdminRpc(createExecutionContext(), env);
    expect(await rpc.refreshSessionsFloor(system())).toMatchObject({ ok: false });
    // A value in the call is refused by the strict input, never used.
    expect(await rpc.refreshSessionsFloor({ ...hana(), floorMs: 1 })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await getFloorRow(env.DB, SIGNER)).toBeNull();
    const r = await rpc.refreshSessionsFloor(hana());
    expect(r).toEqual({ ok: true, floor: { floorMs: opened + 1, checkedAt: expect.any(Number), goodReads: 1, failedReads: 0, providers: [{ host: new URL(env.NEAR_RPC).host, ok: true }], sharesEnded: 1, sweepDone: true } });
    expect(await rawShare(s.shareId)).toMatchObject({ share_enc_len: 0 });
    // Again: nothing more to sweep.
    expect(await rpc.refreshSessionsFloor(hana())).toMatchObject({ ok: true, floor: { sharesEnded: 0, sweepDone: null } });
  });
});

describe('consents follow the stored floor at once (security review of PR 422)', () => {
  const POLICY = autoApprovePolicy('Swaps on Base');
  const policyApp = async (): Promise<SeededApp> => {
    const app = await seedApp();
    await setSettings(app.id, { auto_approve_policy: JSON.stringify(POLICY) });
    return app;
  };
  async function register(app: SeededApp, s: Made, counter: number): Promise<{ res: Response; consentId: number[] }> {
    const { sessionTtlMs } = (await env.DB.prepare('SELECT session_ttl_ms AS sessionTtlMs FROM apps WHERE id = ?1').bind(app.id).first<{ sessionTtlMs: number }>())!;
    const policyId = [...fromHex(computePolicyId(POLICY, { sessionTtlMs }))];
    const consentId = [...crypto.getRandomValues(new Uint8Array(16))];
    const expiresAtMs = Date.now() + HOUR;
    const payload = consentRegisterPayload({ consentId: Uint8Array.from(consentId), policyId: Uint8Array.from(policyId), expiresAtMs, parentOrigin: ORIGIN });
    const signature = await signVault(s.spk, app.id, Uint8Array.from(s.shareId), counter, payload);
    const res = await call('/v1/vault/consents', { headers: vaultHeaders(app), body: { shareId: s.shareId, sessionPublicKey: s.spk, counter, signature, consentId, policyId, expiresAtMs } });
    return { res, consentId };
  }

  it('an Allow under a share the stored floor cuts off registers nothing and moves nothing: 410 share_revoked, the share revoked and blanked', async () => {
    const app = await policyApp();
    const near = chain({}, { fingerprints: true });
    const opened = Date.now() - HOUR;
    const s = await made(app, near, opened);
    await setFloor(opened + 1);
    const { res, consentId } = await register(app, s, 1);
    expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([410, 'share_revoked']);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM vault_consents WHERE consent_id = ?1').bind(Uint8Array.from(consentId)).first()).toEqual({ n: 0 });
    expect(await rawShare(s.shareId)).toMatchObject({ counter: 0, share_enc_len: 0 });
    expect((await rawShare(s.shareId)).revoked_at).not.toBeNull();
    // At the floor: registered as before.
    const live = await made(app, near, opened + 1);
    expect((await register(app, live, 1)).res.status).toBe(201);
  });

  it('a consent registered before the raise reads revoked from the raise on, before the sweep, through GET /v1/app', async () => {
    const app = await policyApp();
    const near = chain({}, { fingerprints: true });
    const opened = Date.now() - HOUR;
    const s = await made(app, near, opened);
    const { res, consentId } = await register(app, s, 1);
    expect(res.status).toBe(201);
    near.clients[`client-${app.scope}`] = app.scope;
    const sees = async () => {
      const r = await call('/v1/app', { method: 'GET', headers: { 'x-hana-key': app.key, origin: VAULT, 'x-hana-parent-origin': ORIGIN, 'x-hana-consent': base64UrlEncode(Uint8Array.from(consentId)) } });
      return ((await r.json()) as { consent?: unknown }).consent;
    };
    expect(await sees()).toBe('active');
    await setFloor(opened + 1);
    expect(await sees()).toBe('revoked');
    expect((await rawShare(s.shareId)).revoked_at).toBeNull();
  });
});
