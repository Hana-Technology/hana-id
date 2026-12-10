// D1014: what a share action is told about a revoked share, while its row is kept and after the cron has pruned it,
// now that D996's record of revoked shares (migration 0044) is retired: no code of this build reads or writes it, and
// migration 0047 drops its trigger and empties it.
//
// - While the row is kept (SHARE_TOMBSTONE_MS, 7 days from the share's creation) the row answers, exactly as before:
//   a revoked share is `410 share_revoked` (or, for a row older than the app's session length, the refusal named
//   first, as it always was). The cron keeps a revoked row until it is that old, and prunes it one moment later.
// - Once the row is gone the answer is `404 unknown_share`, for every action, any counter and the share's own key:
//   the same as for an id never issued. Only reads; no statement names the record's table. A row pruned between an
//   action's two reads is 404 too.
// - The trigger is gone and the table is kept empty (for an API from before D1014): no revoke path writes a record. A
//   new share's row leaves `revoked_key` and `revoked_pk` NULL; revoking still counts only the shares it ended; the
//   cron no longer has a part for the record, and says nothing of it.
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetCachedApps } from '../src/app-cache.ts';
import { revokeAccountShares } from '../src/links.ts';
import { SHARE_TOMBSTONE_MS, pruneShares, vaultMaintenance } from '../src/vault/cron.ts';
import { clearKekCache } from '../src/vault/kek.ts';
import { ORIGIN, uid } from './helpers.ts';
import { type Share, act, createShare, setSettings, setShare, storedShare, vaultSetup, watchedD1 } from './vault-helpers.ts';

afterEach(() => {
  vi.restoreAllMocks();
  clearKekCache();
});

const ACTIONS = ['revoke', 'unlock', 'wake', 'touch', 'revoke-all'] as const;
/** A counter no share is ever at (D992's question used it). */
const FAR = Number.MAX_SAFE_INTEGER;
const answer = async (res: Response): Promise<[number, string | undefined]> => [res.status, ((await res.json()) as { code?: string }).code];

/** The row goes as the cron takes it: the share is made just older than SHARE_TOMBSTONE_MS, then the real prune runs. */
async function prune(...shares: Share[]): Promise<void> {
  for (const s of shares) await setShare(s.shareId, { created_at: Date.now() - SHARE_TOMBSTONE_MS - 1000 });
  await pruneShares(env.DB, Date.now());
  for (const s of shares) expect(await storedShare(s.shareId)).toBeNull();
}

describe('the record of revoked shares is retired (D1014, migration 0047)', () => {
  it('no trigger writes it; the empty table and its indexes stay for an older API; `vault_shares` keeps its two columns', async () => {
    const names = (await env.DB.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'revoked_shares%' OR name = 'vault_shares_revoked_record' ORDER BY name").all<{ name: string }>()).results.map((r) => r.name);
    expect(names).toEqual(['revoked_shares', 'revoked_shares_app', 'revoked_shares_revoked_at']);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = 'vault_shares' AND sql LIKE '%revoked_shares%'").first<{ n: number }>())!.n).toBe(0);
    const columns = (await env.DB.prepare("SELECT name FROM pragma_table_info('vault_shares')").all<{ name: string }>()).results.map((r) => r.name);
    expect(columns).toEqual(expect.arrayContaining(['revoked_at', 'revoked_key', 'revoked_pk']));
  });

  it('a new share’s row leaves `revoked_key` and `revoked_pk` NULL, and its answer names neither', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const row = await env.DB.prepare('SELECT revoked_key, revoked_pk FROM vault_shares WHERE share_id = ?1').bind(Uint8Array.from(share.shareId)).first();
    expect(row).toEqual({ revoked_key: null, revoked_pk: null });
    expect(Object.keys(share).some((k) => /revoked/iu.test(k))).toBe(false);
  });

  it('every revoke path still ends its shares and counts only those (RETURNING), then the row says `410 share_revoked`', async () => {
    const extra = `https://${uid()}.example.com`;
    const { app, near } = await vaultSetup({ origins: [ORIGIN, extra] });
    // The device's own sign-out.
    const own = await createShare(app, near);
    expect(await (await act(app, own, 'revoke', 1)).json()).toMatchObject({ revoked: true });
    // "Sign out my other devices": exactly the two others.
    const [a, b, asker] = [await createShare(app, near), await createShare(app, near), await createShare(app, near)];
    expect(await (await act(app, asker, 'revoke-all', 1)).json()).toMatchObject({ revoked: 2 });
    // A change of the account's linked sign-in methods.
    const sub = `acct${uid()}`;
    const linked = await createShare(app, near, { sub });
    expect(await revokeAccountShares(env, app.scope, { provider: 'google', sub }, { requestId: 'req_test', endpoint: '/v1/link/unlink' }, Date.now())).toBe(true);
    // The share's site removed from the app.
    const site = await createShare(app, near, { parent: extra });
    await env.DB.prepare('DELETE FROM app_origins WHERE app_id = ?1 AND origin = ?2').bind(app.id, extra).run();
    forgetCachedApps();
    expect(await answer(await act(app, site, 'touch', 1))).toEqual([410, 'share_revoked']);
    for (const s of [own, a, b, linked, site]) expect((await storedShare(s.shareId))!.revoked_at).not.toBeNull();
    expect((await storedShare(asker.shareId))!.revoked_at).toBeNull();
    for (const s of [own, a, b, linked]) expect(await answer(await act(app, s, 'revoke', FAR)), 'revoked').toEqual([410, 'share_revoked']);
    // The app no longer keeping logins: the next unlock revokes the share.
    await setSettings(app.id, { persistence: 'none' });
    expect(await answer(await act(app, asker, 'unlock', 2))).toEqual([410, 'share_revoked']);
    expect((await storedShare(asker.shareId))!.revoked_at).not.toBeNull();
    // None of them left a record.
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM revoked_shares WHERE app_id = ?1').bind(app.id).first<{ n: number }>())!.n).toBe(0);
  });
});

describe('a revoked share while its row is kept, and once the cron has pruned it (D1014)', () => {
  it('a fresh revoked row answers `410 share_revoked` to every action', async () => {
    const { app, near } = await vaultSetup();
    for (const action of ACTIONS) {
      const share = await createShare(app, near);
      expect((await act(app, share, 'revoke', 1)).status).toBe(200);
      expect(await answer(await act(app, share, action, 2)), action).toEqual([410, 'share_revoked']);
    }
  });

  it('the 7-day rows: a revoked row 1 hour short of SHARE_TOMBSTONE_MS is kept and answers by its own state, as before; past it the cron prunes it and every action is `404 unknown_share`', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    expect((await act(app, share, 'revoke', 1)).status).toBe(200);
    await setShare(share.shareId, { created_at: Date.now() - SHARE_TOMBSTONE_MS + 60 * 60 * 1000 });
    await pruneShares(env.DB, Date.now());
    expect(await storedShare(share.shareId)).not.toBeNull();
    // Unchanged by D1014 (the row exists): the revoke is named; unlock, wake and touch are refused first for the app's
    // session length, long past; "sign out my other devices" first for a sign-in older than 5 minutes.
    expect(await answer(await act(app, share, 'revoke', FAR))).toEqual([410, 'share_revoked']);
    for (const action of ['unlock', 'wake', 'touch'] as const) expect(await answer(await act(app, share, action, 2)), action).toEqual([410, 'share_expired']);
    expect(await answer(await act(app, share, 'revoke-all', 2))).toEqual([403, 'share_not_fresh']);
    expect((await storedShare(share.shareId))!.counter).toBe(1);
    // One moment past SHARE_TOMBSTONE_MS the cron prunes it (another share of the same kind: a share id takes 10
    // actions a minute).
    const later = await createShare(app, near);
    expect((await act(app, later, 'revoke', 1)).status).toBe(200);
    await setShare(later.shareId, { created_at: Date.now() - SHARE_TOMBSTONE_MS - 1 });
    expect(await pruneShares(env.DB, Date.now())).toBeGreaterThanOrEqual(1);
    expect(await storedShare(later.shareId)).toBeNull();
    for (const action of ACTIONS) expect(await answer(await act(app, later, action, 2)), action).toEqual([404, 'unknown_share']);
  });

  it('pruned: `404 unknown_share` to the share’s own key for every action and any counter, as for an id never issued; reads only, none of the dropped table', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    expect((await act(app, share, 'revoke', 1)).status).toBe(200);
    await prune(share);
    const watched = watchedD1();
    // Every action at the next counter, and one at a counter no share is at (a share id takes 10 actions a minute).
    for (const action of ACTIONS) expect(await answer(await act(app, share, action, 2, { env: { DB: watched.db } })), action).toEqual([404, 'unknown_share']);
    expect(await answer(await act(app, share, 'revoke', FAR, { env: { DB: watched.db } }))).toEqual([404, 'unknown_share']);
    const never = { spk: share.spk, shareId: [...crypto.getRandomValues(new Uint8Array(16))] };
    expect(await answer(await act(app, never, 'revoke', FAR, { env: { DB: watched.db } }))).toEqual([404, 'unknown_share']);
    expect(watched.sql.filter((q) => !/^\s*SELECT/iu.test(q))).toEqual([]);
    expect(watched.sql.some((q) => /revoked_shares/u.test(q))).toBe(false);
    expect(await storedShare(share.shareId)).toBeNull();
  });

  it('the row pruned between an action’s two reads (the cron ran in between): `404 unknown_share`, revoked first or not', async () => {
    for (const revokedFirst of [true, false]) {
      for (const action of ACTIONS) {
        const { app, near } = await vaultSetup();
        const share = await createShare(app, near);
        const id = Uint8Array.from(share.shareId);
        // The action's first read finds the live row; before its re-read (after an advance that changed nothing: the
        // counter is not the next one) the share is signed out elsewhere, or only ran out, and its row is pruned.
        let reads = 0;
        const racing = watchedD1(async (q) => {
          if (!/FROM vault_shares WHERE share_id = \?1 AND app_id = \?2/u.test(q) || ++reads !== 2) return;
          if (revokedFirst) await env.DB.prepare('UPDATE vault_shares SET revoked_at = ?2 WHERE share_id = ?1').bind(id, Date.now()).run();
          await env.DB.prepare('DELETE FROM vault_shares WHERE share_id = ?1').bind(id).run();
        });
        expect(await answer(await act(app, share, action, 7, { env: { DB: racing.db } })), `${action} ${revokedFirst}`).toEqual([404, 'unknown_share']);
        expect(reads, action).toBe(2);
      }
    }
  });
});

describe('the cron (D1014)', () => {
  it('has no part for the record: its result and its log line name it nowhere, and no statement touches the dropped table', async () => {
    const watched = watchedD1();
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.push(l));
    vi.spyOn(console, 'warn').mockImplementation((l: string) => void lines.push(l));
    vi.spyOn(console, 'error').mockImplementation((l: string) => void lines.push(l));
    const result = await vaultMaintenance({ ...env, DB: watched.db });
    expect(Object.keys(result).sort()).toEqual(['blanked', 'pruned', 'prunedConsents', 'rewrapped', 'unknownKek']);
    expect(watched.sql.some((q) => /revoked_shares/u.test(q))).toBe(false);
    const maintenance = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.event === 'vault_maintenance');
    expect(maintenance).toBeDefined();
    expect(Object.keys(maintenance!).some((k) => /revoked/iu.test(k))).toBe(false);
    expect(lines.some((l) => l.includes('revoked_shares_prune_failed'))).toBe(false);
  });
});
