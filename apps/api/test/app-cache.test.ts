// The vault endpoints' in-isolate app cache (src/app-cache.ts, docs/decisions.md D78): one D1 read serves the
// vault gate for APP_CACHE_TTL_MS, so a suspension, a removed origin or a removed key reaches those endpoints within
// that bound; unknown keys and failed reads are never cached; the relay endpoints still read D1 every time.
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_CACHE_MAX, APP_CACHE_TTL_MS, cachedAppCount, forgetCachedApps, getAppForPage, RECHECK_MAX, RECHECK_WINDOW_MS } from '../src/app-cache.ts';
import { ORIGIN, appHeaders, call, newKey, seedApp } from './helpers.ts';
import { act, createShare, vaultHeaders, vaultSetup } from './vault-helpers.ts';

beforeEach(() => forgetCachedApps());
afterEach(() => {
  vi.restoreAllMocks();
  forgetCachedApps();
});

/**
 * env.DB, counting the statements prepared on it (`reads`) and the batches sent (`trips`): since 2026-12-09 the app's
 * read is its two statements in one batch (src/apps.ts `getAppByKey`; test/app-read-batch.test.ts pins it).
 */
function countingDb(): { db: D1Database; reads: () => number; trips: () => number } {
  let n = 0;
  let b = 0;
  const db = { prepare: (sql: string) => (n++, env.DB.prepare(sql)), batch: (stmts: D1PreparedStatement[]) => (b++, env.DB.batch(stmts)) } as unknown as D1Database;
  return { db, reads: () => n, trips: () => b };
}

const setStatus = (appId: string, status: string) => env.DB.prepare('UPDATE apps SET status = ?2 WHERE id = ?1').bind(appId, status).run();

describe('the cached app', () => {
  it('serves one D1 read for APP_CACHE_TTL_MS, then reads again', async () => {
    const app = await seedApp();
    const { db, reads, trips } = countingDb();
    let t = 1_000_000;
    const now = () => t;
    expect((await getAppForPage(db, app.key, null, now))?.id).toBe(app.id);
    const first = reads();
    expect(first).toBe(2);
    expect(trips()).toBe(1);
    t += APP_CACHE_TTL_MS - 1;
    expect((await getAppForPage(db, app.key, null, now))?.id).toBe(app.id);
    expect(reads()).toBe(first);
    t += 1;
    await getAppForPage(db, app.key, null, now);
    expect(reads()).toBe(2 * first);
    expect(trips()).toBe(2);
  });

  it('a clock that went back reads again (an entry is never trusted from the future)', async () => {
    const app = await seedApp();
    const { db, reads } = countingDb();
    await getAppForPage(db, app.key, null, () => 2_000_000);
    await getAppForPage(db, app.key, null, () => 1_999_999);
    expect(reads()).toBe(4);
  });

  it('never caches an unknown key or a failed read', async () => {
    const key = newKey();
    const { db, reads, trips } = countingDb();
    expect(await getAppForPage(db, key, null)).toBeNull();
    expect(await getAppForPage(db, key, null)).toBeNull();
    // Each read is one batch of the two statements, never kept.
    expect(reads()).toBe(4);
    expect(trips()).toBe(2);
    expect(cachedAppCount()).toBe(0);
    // A D1 whose batch fails: the batch's error is thrown (a statement sent after it would answer otherwise).
    const broken = { prepare: () => ({ bind: () => ({ first: async () => null }) }), batch: async () => Promise.reject(new Error('D1 down')) } as unknown as D1Database;
    await expect(getAppForPage(broken, key, null)).rejects.toThrow('D1 down');
    expect(cachedAppCount()).toBe(0);
  });

  it(`holds at most ${APP_CACHE_MAX} apps, dropping the oldest`, async () => {
    const apps = await Promise.all(Array.from({ length: APP_CACHE_MAX + 1 }, () => seedApp()));
    for (const a of apps) await getAppForPage(env.DB, a.key, null);
    expect(cachedAppCount()).toBe(APP_CACHE_MAX);
    const { db, reads } = countingDb();
    await getAppForPage(db, apps.at(-1)!.key, null);
    expect(reads()).toBe(0);
    await getAppForPage(db, apps[0]!.key, null);
    expect(reads()).toBe(2);
  });

  it('hands out a frozen copy (no caller can change what the next request sees)', async () => {
    const app = await seedApp();
    const cached = (await getAppForPage(env.DB, app.key, null))!;
    expect(Object.isFrozen(cached)).toBe(true);
    expect(Object.isFrozen(cached.origins)).toBe(true);
  });
});

describe('a page the cached app does not list (just added)', () => {
  const add = (appId: string, origin: string) => env.DB.prepare('INSERT INTO app_origins (app_id, origin, active_from, change_id) VALUES (?1, ?2, 1, NULL)').bind(appId, origin).run();
  const lists = (origin: string) => (a: { origins: readonly string[] }) => a.origins.includes(origin);

  it('is read from D1 once more before the refusal, and the new read serves the next requests', async () => {
    const app = await seedApp();
    const extra = `https://${crypto.randomUUID()}.example.com`;
    const { db, trips } = countingDb();
    const now = () => 1_000_000;
    await getAppForPage(db, app.key, lists(ORIGIN), now);
    await add(app.id, extra);
    expect((await getAppForPage(db, app.key, lists(extra), now))!.origins).toContain(extra);
    expect(trips()).toBe(2);
    await getAppForPage(db, app.key, lists(extra), now);
    expect(trips()).toBe(2);
  });

  it('a request that just read D1 itself does not read it twice', async () => {
    const app = await seedApp();
    const { db, trips } = countingDb();
    await getAppForPage(db, app.key, () => false, () => 1_000_000);
    expect(trips()).toBe(1);
  });

  it(`a bad site costs at most ${RECHECK_MAX} reads in ${RECHECK_WINDOW_MS} ms, at once or one after another`, async () => {
    const app = await seedApp();
    const { db, trips } = countingDb();
    let t = 1_000_000;
    const now = () => t;
    await getAppForPage(db, app.key, null, now);
    await Promise.all(Array.from({ length: 20 }, () => getAppForPage(db, app.key, () => false, now)));
    for (let k = 0; k < 20; k++) await getAppForPage(db, app.key, () => false, now);
    expect(trips()).toBe(1 + RECHECK_MAX);
    t += RECHECK_WINDOW_MS;
    for (let k = 0; k < 20; k++) await getAppForPage(db, app.key, () => false, now);
    expect(trips()).toBe(1 + 2 * RECHECK_MAX);
  });

  it('a read that fails leaves the refusal, not an error', async () => {
    const app = await seedApp();
    const now = () => 1_000_000;
    await getAppForPage(env.DB, app.key, null, now);
    const broken = { prepare: (sql: string) => env.DB.prepare(sql), batch: async () => Promise.reject(new Error('D1 down')) } as unknown as D1Database;
    expect((await getAppForPage(broken, app.key, () => false, now))!.id).toBe(app.id);
  });

  it('never makes a removal slower: the new read also drops what was removed, and a slow old read never replaces a newer one', async () => {
    const gone = `https://${crypto.randomUUID()}.example.com`;
    const app = await seedApp({ origins: [ORIGIN, gone] });
    let t = 1_000_000;
    const now = () => t;
    await getAppForPage(env.DB, app.key, null, now);
    // A read that D1 answered before the removal, and that reaches the isolate after a newer one.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let answered!: () => void;
    const read = new Promise<void>((r) => (answered = r));
    const slow = { prepare: (sql: string) => env.DB.prepare(sql), batch: async (s: D1PreparedStatement[]) => { const r = await env.DB.batch(s); answered(); await held; return r; } } as unknown as D1Database;
    const old = getAppForPage(slow, app.key, () => false, now);
    await read;
    await env.DB.prepare('DELETE FROM app_origins WHERE app_id = ?1 AND origin = ?2').bind(app.id, gone).run();
    t += 10;
    expect((await getAppForPage(env.DB, app.key, () => false, now))!.origins).not.toContain(gone);
    release();
    expect((await old)!.origins).toContain(gone);
    expect((await getAppForPage(env.DB, app.key, null, now))!.origins).not.toContain(gone);
  });

  it('a key revoked meanwhile answers as unknown', async () => {
    const app = await seedApp();
    const now = () => 1_000_000;
    await getAppForPage(env.DB, app.key, null, now);
    await env.DB.prepare('DELETE FROM app_keys WHERE app_id = ?1').bind(app.id).run();
    await env.DB.prepare('UPDATE apps SET publishable_key = ?2 WHERE id = ?1').bind(app.id, newKey()).run();
    expect(await getAppForPage(env.DB, app.key, () => false, now)).toBeNull();
    expect(cachedAppCount()).toBe(0);
  });
});

describe('the vault gate', () => {
  it('a web address just added works in an isolate that cached the app before it', async () => {
    const extra = `https://${crypto.randomUUID()}.example.com`;
    const { app, near } = await vaultSetup({ origins: [ORIGIN] });
    const share = await createShare(app, near);
    const ask = (counter: number) => act(app, share, 'unlock', counter, { parent: extra });
    expect(await (await ask(1)).json()).toMatchObject({ code: 'origin_not_allowed' });
    await env.DB.prepare('INSERT INTO app_origins (app_id, origin, active_from, change_id) VALUES (?1, ?2, 1, NULL)').bind(app.id, extra).run();
    // Past the gate now: the refusal is the share's own (it belongs to the other web address), if any.
    const after = (await (await ask(2)).json()) as { code?: string };
    expect(after.code).not.toBe('origin_not_allowed');
  });

  it('a suspension reaches unlock within APP_CACHE_TTL_MS', async () => {
    const { app, near } = await vaultSetup();
    const realNow = Date.now.bind(Date);
    // Before the first request through the vault gate, createShare's: its read fills this app's entry, stamped then, so
    // every time below counts from no later than the stamp. Taken after it, a createShare that spent over a second
    // past its gate (pnpm verify's load) left the entry older than "within the bound" assumed, and the gate rightly
    // read D1 again: 403 (D944).
    const start = realNow();
    const share = await createShare(app, near);
    expect((await act(app, share, 'unlock', 1)).status).toBe(200);
    await setStatus(app.id, 'suspended');
    // Within the bound this isolate may still answer from the read before the suspension.
    vi.spyOn(Date, 'now').mockImplementation(() => start + APP_CACHE_TTL_MS - 1_000 + (realNow() - start) / 1000);
    expect((await act(app, share, 'unlock', 2)).status).toBe(200);
    // Past it, never.
    vi.spyOn(Date, 'now').mockImplementation(() => start + APP_CACHE_TTL_MS + 1 + (realNow() - start));
    const res = await act(app, share, 'unlock', 3);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'app_suspended' });
  });

  it('a removed origin and a removed key reach the vault endpoints within APP_CACHE_TTL_MS', async () => {
    const extra = `https://${crypto.randomUUID()}.example.com`;
    const { app, near } = await vaultSetup({ origins: [ORIGIN, extra] });
    const share = await createShare(app, near, { parent: extra });
    await env.DB.prepare('DELETE FROM app_origins WHERE app_id = ?1 AND origin = ?2').bind(app.id, extra).run();
    const start = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => start + APP_CACHE_TTL_MS + 1);
    expect(await (await act(app, share, 'unlock', 1)).json()).toMatchObject({ code: 'share_revoked' });

    const other = await vaultSetup();
    const kept = await createShare(other.app, other.near);
    await env.DB.prepare('UPDATE app_keys SET revoked_at = ?2 WHERE app_id = ?1').bind(other.app.id, start).run();
    vi.spyOn(Date, 'now').mockImplementation(() => start + 2 * APP_CACHE_TTL_MS + 2);
    expect(await (await act(other.app, kept, 'unlock', 1)).json()).toMatchObject({ code: 'unknown_app' });
  });

  it('a new app works at once (unknown keys are not cached)', async () => {
    const key = newKey();
    expect(await (await call('/v1/vault/unlock', { headers: vaultHeaders({ key }), body: {} })).json()).toMatchObject({ code: 'unknown_app' });
    await seedApp({ key });
    expect((await call('/v1/vault/unlock', { headers: vaultHeaders({ key }), body: {} })).status).toBe(400);
  });

  it('the relay endpoints and GET /v1/app read D1 every time: a suspension stops them at once', async () => {
    const app = await seedApp();
    expect((await call('/v1/vault/unlock', { headers: vaultHeaders(app), body: {} })).status).toBe(400);
    expect(cachedAppCount()).toBe(1);
    await setStatus(app.id, 'suspended');
    for (const path of ['/v1/app', '/v1/derive']) {
      const res = await call(path, { headers: appHeaders(app), ...(path === '/v1/derive' ? { body: {} } : {}) });
      expect(res.status, path).toBe(403);
      expect(await res.json(), path).toMatchObject({ code: 'app_suspended' });
    }
  });
});
