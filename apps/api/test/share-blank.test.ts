// D1008 hardening: a share that has ended for good keeps its row for 7 days (the tombstone, cron.ts
// `SHARE_TOMBSTONE_MS`) and not its wrapped key: `share_enc` is blanked by the statement that revokes it, and by the
// hourly cron for one that ran out. What must hold:
//   - every way a share is revoked leaves an empty `share_enc` on a row that is still there;
//   - a blank, dead row answers every share action as it did with its key (410 share_revoked / share_expired), still
//     refuses a second share for the session key and the identity token's mint, and never reads as "unreadable";
//   - a live share is never blanked, and the KEK re-wrap and its "unknown key" count pass blank rows by.
// Times are the row's own columns set by the test against one reading of the clock; nothing depends on where in a
// minute, hour or day it runs.
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { revokeAccountShares } from '../src/links.ts';
import { BLANK_ENDED_AFTER_MS, blankEndedShares, rewrapShares, vaultMaintenance } from '../src/vault/cron.ts';
import { clearKekCache, loadKeks } from '../src/vault/kek.ts';
import { BLANK_SHARE, advanceShare, blob, getShare, markRevoked, shareBlank } from '../src/vault/shares.ts';
import { call, uid } from './helpers.ts';
import { mint } from './identity-helpers.ts';
import { HOUR, type Share, act, createShare, createShareBody, newKek, setSettings, setShare, storedShare, vaultHeaders, vaultSetup } from './vault-helpers.ts';

afterEach(() => {
  vi.restoreAllMocks();
  clearKekCache();
});

const codeOf = async (res: Response): Promise<{ status: number; code?: string; reason?: string }> => {
  const b = (await res.json()) as { code?: string; reason?: string };
  return { status: res.status, code: b.code, ...(b.reason === undefined ? {} : { reason: b.reason }) };
};
/** The error log's lines while it is watched; `done` ends the watch (and only it: the chain's mock stays). */
const errorLines = (): { lines: string[]; done: () => void } => {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => void lines.push(line));
  return { lines, done: () => spy.mockRestore() };
};

/** The row is there, revoked, and holds no wrapped key. */
async function expectBlankRevoked(share: Pick<Share, 'shareId'>): Promise<void> {
  const row = await storedShare(share.shareId);
  expect(row).not.toBeNull();
  expect(row!.revoked_at).not.toBeNull();
  expect(row!.share_enc).toEqual([]);
}

/** A blank, revoked row refuses everything it refused with its key, and nothing calls it unreadable. */
async function expectStillRefused(app: Parameters<typeof act>[0], share: Share, counter: number): Promise<void> {
  const { lines, done } = errorLines();
  for (const action of ['unlock', 'wake', 'touch', 'revoke'] as const) expect(await codeOf(await act(app, share, action, counter)), action).toEqual({ status: 410, code: 'share_revoked' });
  expect(await codeOf(await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(share.spk, app.id) }))).toEqual({ status: 409, code: 'share_exists' });
  expect(await codeOf(await mint(app, share.spk))).toEqual({ status: 410, code: 'session_ended', reason: 'share_revoked' });
  expect(lines.filter((l) => l.includes('vault_share_unreadable'))).toEqual([]);
  done();
}

describe('D1008: a revoked share’s wrapped key is blanked by the revoking statement; the row stays as the tombstone', () => {
  it('the blank is an empty blob, set in SQL', () => {
    expect(BLANK_SHARE).toBe("share_enc = x''");
  });

  it('the device’s own sign-out (`advanceShare` revoke)', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    expect((await storedShare(share.shareId))!.share_enc.length).toBeGreaterThan(0);
    expect((await act(app, share, 'revoke', 1)).status).toBe(200);
    await expectBlankRevoked(share);
    await expectStillRefused(app, share, 2);
  });

  it('"sign out my other devices" (`revokeAllFrom`): the others are blanked, the one that asked keeps its key and still unlocks', async () => {
    const { app, near } = await vaultSetup();
    const sub = `u${uid()}`;
    const [a, b] = [await createShare(app, near, { sub }), await createShare(app, near, { sub })];
    const keeper = await createShare(app, near, { sub });
    const res = await act(app, keeper, 'revoke-all', 1);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ revoked: 2 });
    for (const s of [a, b]) {
      await expectBlankRevoked(s);
      await expectStillRefused(app, s, 1);
    }
    const kept = await storedShare(keeper.shareId);
    expect(kept!.revoked_at).toBeNull();
    expect(kept!.share_enc.length).toBeGreaterThan(0);
    const unlocked = await act(app, keeper, 'unlock', 2);
    expect(unlocked.status).toBe(200);
    expect(await unlocked.json()).toMatchObject({ ks: keeper.ks });
  });

  it('`markRevoked` (the app stopped keeping logins, its site removed): blanked at the unlock that finds it', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const other = await createShare(app, near);
    await setSettings(app.id, { persistence: 'none' });
    expect(await codeOf(await act(app, share, 'unlock', 1))).toEqual({ status: 410, code: 'share_revoked' });
    await expectBlankRevoked(share);
    // Directly, and a second call changes nothing more.
    const now = Date.now();
    await markRevoked(env.DB, app.id, Uint8Array.from(other.shareId), now);
    await markRevoked(env.DB, app.id, Uint8Array.from(other.shareId), now + 5);
    await expectBlankRevoked(other);
    expect((await storedShare(other.shareId))!.revoked_at).toBe(now);
  });

  it('a change of the account’s sign-in methods (`revokeAccountShares`): every share of the account, and no one else’s', async () => {
    const { app, near } = await vaultSetup();
    const sub = `acct${uid()}`;
    const [one, two] = [await createShare(app, near, { sub }), await createShare(app, near, { sub })];
    const stranger = await createShare(app, near, { sub: `other${uid()}` });
    expect(await revokeAccountShares(env, app.scope, { provider: 'google', sub }, { requestId: 'req_test', endpoint: '/v1/link/unlink' }, Date.now() + 5)).toBe(true);
    for (const s of [one, two]) {
      await expectBlankRevoked(s);
      await expectStillRefused(app, s, 1);
    }
    expect((await storedShare(stranger.shareId))!.share_enc.length).toBeGreaterThan(0);
    expect((await act(app, stranger, 'unlock', 1)).status).toBe(200);
  });
});

describe('D1008: the hourly cron blanks shares that ran out, and only those', () => {
  it('past its end or its idle limit by more than the margin: blanked, answered 410 share_expired as before; live, just ended, and only over a lowered session length: kept', { retry: 0 }, async () => {
    const { app, near } = await vaultSetup();
    const [ended, idle, justEnded, live, capped, revokedOld] = await Promise.all(Array.from({ length: 6 }, () => createShare(app, near)));
    const now = Date.now();
    await setShare(ended!.shareId, { abs_expires_at: now - BLANK_ENDED_AFTER_MS - 1 });
    await setShare(idle!.shareId, { idle_until: now - BLANK_ENDED_AFTER_MS - 1 });
    await setShare(justEnded!.shareId, { abs_expires_at: now - BLANK_ENDED_AFTER_MS + 1 });
    // Over the app's session length only if the length were lowered: its own two times are still ahead.
    await setShare(capped!.shareId, { created_at: now - 13 * HOUR, abs_expires_at: now + HOUR, idle_until: now + HOUR });
    // A row revoked by an API from before this build: revoked, key still there.
    await env.DB.prepare('UPDATE vault_shares SET revoked_at = ?2 WHERE share_id = ?1').bind(Uint8Array.from(revokedOld!.shareId), now - 5).run();
    expect((await storedShare(revokedOld!.shareId))!.share_enc.length).toBeGreaterThan(0);

    expect(await blankEndedShares(env.DB, now)).toBeGreaterThanOrEqual(3);
    for (const s of [ended!, idle!, revokedOld!]) expect((await storedShare(s.shareId))!.share_enc).toEqual([]);
    for (const s of [justEnded!, live!, capped!]) expect((await storedShare(s.shareId))!.share_enc.length).toBeGreaterThan(0);
    // A second run finds nothing of this test's to do.
    await blankEndedShares(env.DB, now);
    for (const s of [justEnded!, live!, capped!]) expect((await storedShare(s.shareId))!.share_enc.length).toBeGreaterThan(0);

    const { lines, done } = errorLines();
    for (const s of [ended!, idle!]) {
      for (const action of ['unlock', 'wake', 'touch'] as const) expect(await codeOf(await act(app, s, action, 1)), action).toEqual({ status: 410, code: 'share_expired' });
      expect(await codeOf(await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(s.spk, app.id) }))).toEqual({ status: 409, code: 'share_exists' });
    }
    expect(lines.filter((l) => l.includes('vault_share_unreadable'))).toEqual([]);
    done();
    // The live one is untouched: it unlocks with its key.
    const unlocked = await act(app, live!, 'unlock', 1);
    expect(unlocked.status).toBe(200);
    expect(await unlocked.json()).toMatchObject({ ks: live!.ks });
  });

  it('a blanked row is never slid or woken back to life, even by a caller whose clock reading is from before the share’s end', async () => {
    const { app, near } = await vaultSetup();
    const [control, blanked] = [await createShare(app, near), await createShare(app, near)];
    const now = Date.now();
    // Both ran out two minutes ago; a request read its clock three minutes ago, while they were live.
    for (const s of [control, blanked]) await setShare(s.shareId, { abs_expires_at: now - 2 * 60_000, idle_until: now - 2 * 60_000 });
    const stale = now - 3 * 60_000;
    await env.DB.prepare(`UPDATE vault_shares SET ${BLANK_SHARE} WHERE share_id = ?1`).bind(Uint8Array.from(blanked.shareId)).run();
    for (const update of [{ kind: 'slide', use: 'opened' }, { kind: 'slide', use: 'approved' }, { kind: 'wake' }] as const) {
      expect(await advanceShare(env.DB, app.id, Uint8Array.from(blanked.shareId), 1, stale, update, env.SIGNER_ACCOUNT), JSON.stringify(update)).toBeNull();
    }
    expect(await storedShare(blanked.shareId)).toMatchObject({ counter: 0, share_enc: [], idle_until: now - 2 * 60_000 });
    // The control shows the stale reading would otherwise have moved the row: only the blank stops it.
    expect(await advanceShare(env.DB, app.id, Uint8Array.from(control.shareId), 1, stale, { kind: 'slide', use: 'approved' }, env.SIGNER_ACCOUNT)).not.toBeNull();
    // A blank row can still be given its revoke time (nothing to keep alive there).
    expect(await advanceShare(env.DB, app.id, Uint8Array.from(blanked.shareId), 1, stale, { kind: 'revoke' }, env.SIGNER_ACCOUNT)).not.toBeNull();
  });

  it('the column: `share_enc` is NOT NULL, and the blank is a zero-length blob, which D1 returns as an empty array of bytes', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const id = Uint8Array.from(share.shareId);
    await expect(env.DB.prepare('UPDATE vault_shares SET share_enc = NULL WHERE share_id = ?1').bind(id).run()).rejects.toThrow(/NOT NULL/u);
    expect((await env.DB.prepare("SELECT \"notnull\" AS n FROM pragma_table_info('vault_shares') WHERE name = 'share_enc'").first<{ n: number }>())!.n).toBe(1);
    await env.DB.prepare(`UPDATE vault_shares SET ${BLANK_SHARE} WHERE share_id = ?1`).bind(id).run();
    const row = (await env.DB.prepare('SELECT share_enc, typeof(share_enc) AS t, length(share_enc) AS n, share_enc IS NULL AS is_null FROM vault_shares WHERE share_id = ?1').bind(id).first<Record<string, unknown>>())!;
    expect({ t: row.t, n: row.n, is_null: row.is_null }).toEqual({ t: 'blob', n: 0, is_null: 0 });
    // What the driver hands back for it: a byte sequence of length 0, never null (`blob()` reads it as an empty Uint8Array).
    expect(row.share_enc).not.toBeNull();
    expect(Array.isArray(row.share_enc) || row.share_enc instanceof ArrayBuffer).toBe(true);
    expect(blob(row.share_enc)).toEqual(new Uint8Array(0));
    expect(shareBlank({ share_enc: blob(row.share_enc) })).toBe(true);
    expect(shareBlank((await getShare(env.DB, app.id, id, env.SIGNER_ACCOUNT))!)).toBe(true);
  });

  it('`vaultMaintenance` runs it and reports the count', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const now = Date.now();
    await setShare(share.shareId, { idle_until: now - BLANK_ENDED_AFTER_MS - 1 });
    const result = await vaultMaintenance(env, now);
    expect(result.blanked).toBeGreaterThanOrEqual(1);
    expect((await storedShare(share.shareId))!.share_enc).toEqual([]);
  });

  it('the KEK re-wrap passes blank rows by: none is "unreadable", none counts as under an unknown key, and they keep their old key id', async () => {
    const { app, near } = await vaultSetup();
    const live = await createShare(app, near);
    const dead = await createShare(app, near);
    expect((await act(app, dead, 'revoke', 1)).status).toBe(200);
    await expectBlankRevoked(dead);
    const current = newKek(8);
    const keks = (await loadKeks({ VAULT_KEK: current, VAULT_KEK_PREVIOUS: env.VAULT_KEK }))!;
    const { lines, done } = errorLines();
    await rewrapShares(env.DB, keks);
    expect(lines.filter((l) => l.includes('vault_rewrap_unreadable'))).toEqual([]);
    expect((await storedShare(live.shareId))!.kek_id).toBe(8);
    expect(await storedShare(dead.shareId)).toMatchObject({ kek_id: 1, share_enc: [] });
    // With the old key gone from the env, the dead row under its id is not "a share nobody can unlock".
    await env.DB.prepare("UPDATE vault_shares SET kek_id = 77 WHERE length(share_enc) = 0").run();
    const result = await vaultMaintenance({ ...env, VAULT_KEK: current, VAULT_KEK_PREVIOUS: env.VAULT_KEK });
    expect(result.unknownKek).toBe(0);
    expect(lines.filter((l) => l.includes('vault_rewrap_unreadable'))).toEqual([]);
    done();
    // Back to the original key for the other tests.
    await vaultMaintenance({ ...env, VAULT_KEK: env.VAULT_KEK, VAULT_KEK_PREVIOUS: current });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM vault_shares WHERE kek_id = 8 AND length(share_enc) > 0').first<{ n: number }>())!.n).toBe(0);
  });
});
