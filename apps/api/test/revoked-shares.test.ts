// D996 (migration 0044): the record of explicitly revoked vault shares, and what a share action is told once the
// share's own row has been pruned.
//
// - Every path that gives a share its revoke time leaves exactly one record (the device's own sign-out, "sign out my
//   other devices", a change of the account's linked sign-in methods, the app no longer keeping logins, the share's
//   site removed from the app; Passport Home's "Sign out this device" is in home-devices.test.ts, beside its other
//   tests). A share that only ran out, a counter move and the cron's pruning leave none.
// - After the row is pruned, a share action signed by the share's own session key is answered `410 share_revoked`,
//   whatever the action and its counter; anything else (another key's signature, another app, a share never revoked,
//   an id never issued, an API without the secret) is `404 unknown_share`, as before. A record that can't be read is
//   `503`, never the final-looking 404; and a row pruned between an action's two reads is answered from the record.
//   Nothing is written by asking.
// - The record holds a keyed hash of the share id, the app, the session public key under a mask that needs the share
//   id (never the key in the clear) and the time, and nothing else; the cron deletes it REVOKED_SHARE_KEEP_MS after
//   the revoke.
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetCachedApps } from '../src/app-cache.ts';
import { borshString, concatBytes, hex } from '../src/bytes.ts';
import { FINGERPRINT_SALT_DOMAIN } from '../src/fingerprints/salt.ts';
import { revokeAccountShares } from '../src/links.ts';
import { SHARE_TOMBSTONE_MS, pruneShares, vaultMaintenance } from '../src/vault/cron.ts';
import { clearKekCache } from '../src/vault/kek.ts';
import { unheldKey } from '../src/vault/endpoints.ts';
import { actionPayload, verifyVaultSignature } from '../src/vault/message.ts';
import {
  REVOKED_SHARE_DOMAIN,
  REVOKED_SHARE_KEEP_MS,
  REVOKED_SHARE_MASK_DOMAIN,
  maskSessionPk,
  pruneRevokedShares,
  revokedShareInput,
  revokedShareKey,
  revokedShareMask,
  revokedShareSessionPk,
  revokedShareValues,
} from '../src/vault/revoked-shares.ts';
import { ORIGIN, type SeededApp, call, uid } from './helpers.ts';
import { HOUR, type Share, act, actionBody, createShare, setSettings, setShare, storedShare, vaultHeaders, vaultSetup, watchedD1 } from './vault-helpers.ts';

afterEach(() => {
  vi.restoreAllMocks();
  clearKekCache();
});

const DAY = 24 * HOUR;
/** The vault's "was this device signed out?" counter (packages/web vault.ts `SIGNED_OUT_ASK_COUNTER`). */
const ASK = Number.MAX_SAFE_INTEGER;
const bytes = (v: unknown): number[] => (v instanceof ArrayBuffer ? [...new Uint8Array(v)] : [...(v as number[])]);

interface Rec {
  app_id: string;
  session_pk: number[];
  revoked_at: number;
}
/**
 * The share's record, looked up as the API does (by the keyed hash of its app and id), or null. `session_pk` is the
 * stored value with its mask taken off (the mask needs the share's id); `masked_pk` is what the table holds.
 */
async function recordOf(app: SeededApp, shareId: number[]): Promise<(Rec & { masked_pk: number[] }) | null> {
  const id = Uint8Array.from(shareId);
  const key = await revokedShareKey(env, app.id, id);
  const row = await env.DB.prepare('SELECT * FROM revoked_shares WHERE share_key = ?1').bind(key).first<Record<string, unknown>>();
  if (!row) return null;
  expect(Object.keys(row).sort()).toEqual(['app_id', 'masked_pk', 'revoked_at', 'share_key']);
  const masked = bytes(row.masked_pk);
  const pk = maskSessionPk(Uint8Array.from(masked), (await revokedShareMask(env, app.id, id))!);
  return { app_id: row.app_id as string, session_pk: [...pk], masked_pk: masked, revoked_at: row.revoked_at as number };
}
const recordCount = async (app: SeededApp): Promise<number> => (await env.DB.prepare('SELECT COUNT(*) AS n FROM revoked_shares WHERE app_id = ?1').bind(app.id).first<{ n: number }>())!.n;
const answer = async (res: Response): Promise<[number, string | undefined]> => [res.status, ((await res.json()) as { code?: string }).code];

/** The row goes as the cron takes it: the share is made a day old, then the real prune runs. */
async function prune(...shares: Share[]): Promise<void> {
  for (const s of shares) await setShare(s.shareId, { created_at: Date.now() - SHARE_TOMBSTONE_MS - 1000 });
  await pruneShares(env.DB, Date.now());
  for (const s of shares) expect(await storedShare(s.shareId)).toBeNull();
}

describe('the record key (D996)', () => {
  it('HMAC-SHA256 under the API secret of "hana-id/revoked-share/v1" ‖ 0x00 ‖ borsh(appId) ‖ shareId: 32 bytes, the same each time, another for another app or id', async () => {
    const id = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
    expect(REVOKED_SHARE_DOMAIN).toBe('hana-id/revoked-share/v1');
    expect(hex(revokedShareInput('app_x', id))).toBe(hex(concatBytes(new TextEncoder().encode('hana-id/revoked-share/v1'), Uint8Array.of(0), borshString('app_x'), id)));
    expect(() => revokedShareInput('app_x', new Uint8Array(15))).toThrow('16 bytes');
    // Its own label: never an input of the wallet-fingerprint salt, which shares the secret.
    expect(REVOKED_SHARE_DOMAIN).not.toBe(FINGERPRINT_SALT_DOMAIN);
    expect(FINGERPRINT_SALT_DOMAIN.startsWith(REVOKED_SHARE_DOMAIN) || REVOKED_SHARE_DOMAIN.startsWith(FINGERPRINT_SALT_DOMAIN)).toBe(false);
    const a = (await revokedShareKey(env, 'app_x', id))!;
    expect(a).toHaveLength(32);
    expect(hex((await revokedShareKey(env, 'app_x', id))!)).toBe(hex(a));
    expect(hex((await revokedShareKey(env, 'app_y', id))!)).not.toBe(hex(a));
    expect(hex((await revokedShareKey(env, 'app_x', Uint8Array.from(id).fill(9)))!)).not.toBe(hex(a));
    // The plain HMAC of that input under the configured secret (nothing else goes in).
    const secret = Uint8Array.from(atob(env.FINGERPRINT_SALT_KEY!), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    expect(hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, revokedShareInput('app_x', id))))).toBe(hex(a));
    // No secret, or a malformed one: no key (the share then leaves no record).
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await revokedShareKey({ FINGERPRINT_SALT_KEY: undefined }, 'app_x', id)).toBeNull();
    expect(await revokedShareKey({ FINGERPRINT_SALT_KEY: 'not-base64-of-32-bytes' }, 'app_x', id)).toBeNull();
  });

  it('the mask: HMAC-SHA256 under the same secret of "hana-id/revoked-share-mask/v1" ‖ 0x00 ‖ borsh(appId) ‖ shareId; another value than the record key, another per app and id', async () => {
    const id = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
    expect(REVOKED_SHARE_MASK_DOMAIN).toBe('hana-id/revoked-share-mask/v1');
    // Neither label is the start of the other, nor of the fingerprint salt's: three unrelated HMAC inputs.
    const labels = [REVOKED_SHARE_DOMAIN, REVOKED_SHARE_MASK_DOMAIN, FINGERPRINT_SALT_DOMAIN];
    for (const a of labels) for (const b of labels) if (a !== b) expect(`${b}\0`.startsWith(`${a}\0`)).toBe(false);
    expect(hex(revokedShareInput('app_x', id, REVOKED_SHARE_MASK_DOMAIN))).toBe(hex(concatBytes(new TextEncoder().encode('hana-id/revoked-share-mask/v1'), Uint8Array.of(0), borshString('app_x'), id)));
    const mask = (await revokedShareMask(env, 'app_x', id))!;
    expect(mask).toHaveLength(32);
    const secret = Uint8Array.from(atob(env.FINGERPRINT_SALT_KEY!), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    expect(hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, revokedShareInput('app_x', id, REVOKED_SHARE_MASK_DOMAIN))))).toBe(hex(mask));
    expect(hex(mask)).not.toBe(hex((await revokedShareKey(env, 'app_x', id))!));
    expect(hex((await revokedShareMask(env, 'app_y', id))!)).not.toBe(hex(mask));
    expect(hex((await revokedShareMask(env, 'app_x', Uint8Array.from(id).fill(9)))!)).not.toBe(hex(mask));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await revokedShareMask({ FINGERPRINT_SALT_KEY: undefined }, 'app_x', id)).toBeNull();
    // The masking is a plain XOR, its own inverse; both sides are 32 bytes.
    const pk = crypto.getRandomValues(new Uint8Array(32));
    const masked = maskSessionPk(pk, mask);
    expect(hex(masked)).toBe(hex(pk.map((b, i) => b ^ mask[i]!)));
    expect(hex(maskSessionPk(masked, mask))).toBe(hex(pk));
    expect(() => maskSessionPk(new Uint8Array(31), mask)).toThrow('32 bytes');
    expect(() => maskSessionPk(pk, new Uint8Array(33))).toThrow('32 bytes');
    expect(await revokedShareValues(env, 'app_x', id, pk)).toEqual({ key: await revokedShareKey(env, 'app_x', id), maskedPk: masked });
    expect(await revokedShareValues({ FINGERPRINT_SALT_KEY: undefined }, 'app_x', id, pk)).toBeNull();
  });

  it('a new share’s row carries its key and its masked session public key; neither the share id nor either value is in any response', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const id = Uint8Array.from(share.shareId);
    const row = await env.DB.prepare('SELECT revoked_key, revoked_pk FROM vault_shares WHERE share_id = ?1').bind(id).first<{ revoked_key: unknown; revoked_pk: unknown }>();
    const key = (await revokedShareKey(env, app.id, id))!;
    expect(bytes(row!.revoked_key)).toEqual([...key]);
    expect(bytes(row!.revoked_pk)).toEqual([...maskSessionPk(Uint8Array.from(share.spk), (await revokedShareMask(env, app.id, id))!)]);
    expect(bytes(row!.revoked_pk)).not.toEqual(share.spk);
    // Neither value leaves the API.
    expect(JSON.stringify(share)).not.toContain(JSON.stringify(bytes(row!.revoked_pk)).slice(1, -1));
    expect(JSON.stringify(share)).not.toContain(JSON.stringify([...key]).slice(1, -1));
    expect(Object.keys(share).some((k) => /revoked/iu.test(k))).toBe(false);
    expect(await recordOf(app, share.shareId)).toBeNull();
  });
});

describe('every explicit revoke leaves a record, in its own statement (D996)', () => {
  it('the device’s own sign-out (POST /v1/vault/revoke)', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const before = Date.now();
    expect((await act(app, share, 'revoke', 1)).status).toBe(200);
    const rec = (await recordOf(app, share.shareId))!;
    expect(rec).toMatchObject({ app_id: app.id, session_pk: share.spk });
    // The table holds the key only under its mask: the key's bytes are in no column, and the mask needs the share id
    // (the same stored value under another share's id, or another app's, gives another key).
    expect(rec.masked_pk).not.toEqual(share.spk);
    const row = (await env.DB.prepare('SELECT * FROM revoked_shares WHERE app_id = ?1').bind(app.id).first<Record<string, unknown>>())!;
    for (const v of Object.values(row)) if (typeof v !== 'string' && typeof v !== 'number') expect(bytes(v)).not.toEqual(share.spk);
    const otherId = (await revokedShareMask(env, app.id, crypto.getRandomValues(new Uint8Array(16))))!;
    const otherApp = (await revokedShareMask(env, `${app.id}x`, Uint8Array.from(share.shareId)))!;
    for (const mask of [otherId, otherApp]) expect([...maskSessionPk(Uint8Array.from(rec.masked_pk), mask)]).not.toEqual(share.spk);
    expect([...(await revokedShareSessionPk(env, app.id, Uint8Array.from(share.shareId)))!]).toEqual(share.spk);
    expect(rec.revoked_at).toBe((await storedShare(share.shareId))!.revoked_at);
    expect(rec.revoked_at).toBeGreaterThanOrEqual(before);
    expect(await recordCount(app)).toBe(1);
    // The same request again changes nothing (410 share_revoked) and adds no record.
    expect(await answer(await act(app, share, 'revoke', 1))).toEqual([410, 'share_revoked']);
    expect(await recordCount(app)).toBe(1);
    expect((await recordOf(app, share.shareId))!.revoked_at).toBe(rec.revoked_at);
  });

  it('"sign out my other devices" (POST /v1/vault/revoke-all): one record for each other device, none for the one that asked', async () => {
    const { app, near } = await vaultSetup();
    const [a, b, asker] = [await createShare(app, near), await createShare(app, near), await createShare(app, near)];
    const stranger = await createShare(app, near, { sub: `other${uid()}` });
    expect(await (await act(app, asker, 'revoke-all', 1)).json()).toMatchObject({ revoked: 2 });
    for (const s of [a, b]) expect(await recordOf(app, s.shareId)).toMatchObject({ app_id: app.id, session_pk: s.spk });
    expect(await recordOf(app, asker.shareId)).toBeNull();
    expect(await recordOf(app, stranger.shareId)).toBeNull();
    expect(await recordCount(app)).toBe(2);
  });

  it('a change of the account’s linked sign-in methods (`revokeAccountShares`): every share of the account in the scope, in every app of it', async () => {
    const { app, near } = await vaultSetup();
    const sub = `acct${uid()}`;
    const [one, two] = [await createShare(app, near, { sub }), await createShare(app, near, { sub })];
    const stranger = await createShare(app, near, { sub: `other${uid()}` });
    const now = Date.now() + 5;
    expect(await revokeAccountShares(env, app.scope, { provider: 'google', sub }, { requestId: 'req_test', endpoint: '/v1/link/unlink' }, now)).toBe(true);
    for (const s of [one, two]) expect(await recordOf(app, s.shareId)).toMatchObject({ app_id: app.id, session_pk: s.spk, revoked_at: now });
    expect(await recordOf(app, stranger.shareId)).toBeNull();
    expect((await storedShare(stranger.shareId))!.revoked_at).toBeNull();
  });

  it('the app no longer keeps logins: the share’s next use revokes it (`markRevoked`), with its record', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    await setSettings(app.id, { persistence: 'none' });
    expect(await answer(await act(app, share, 'unlock', 1))).toEqual([410, 'share_revoked']);
    expect(await recordOf(app, share.shareId)).toMatchObject({ app_id: app.id, session_pk: share.spk, revoked_at: (await storedShare(share.shareId))!.revoked_at });
  });

  it('the share’s site removed from the app: its next use revokes it (`markRevoked`), with its record', async () => {
    const extra = `https://${uid()}.example.com`;
    const { app, near } = await vaultSetup({ origins: [ORIGIN, extra] });
    const share = await createShare(app, near, { parent: extra });
    await env.DB.prepare('DELETE FROM app_origins WHERE app_id = ?1 AND origin = ?2').bind(app.id, extra).run();
    forgetCachedApps();
    expect(await answer(await act(app, share, 'touch', 1))).toEqual([410, 'share_revoked']);
    expect(await recordOf(app, share.shareId)).toMatchObject({ app_id: app.id, session_pk: share.spk });
  });

  it('no record: a share that only ran out, one that was used, one whose limits were lowered, and none from the cron’s pruning', async () => {
    const { app, near } = await vaultSetup();
    const idle = await createShare(app, near);
    await setShare(idle.shareId, { idle_until: Date.now() - 1 });
    const abs = await createShare(app, near);
    await setShare(abs.shareId, { abs_expires_at: Date.now() - 1 });
    const used = await createShare(app, near);
    expect((await act(app, used, 'unlock', 1)).status).toBe(200);
    expect((await act(app, used, 'touch', 2)).status).toBe(200);
    await setSettings(app.id, { session_ttl_ms: 2 * HOUR, idle_ttl_ms: HOUR });
    expect((await act(app, used, 'unlock', 3)).status).toBe(200);
    for (const s of [idle, abs]) expect(await answer(await act(app, s, 'unlock', 1))).toEqual([410, 'share_expired']);
    expect(await recordCount(app)).toBe(0);
    // (A row is pruned at its absolute end, not its idle one.)
    await setShare(idle.shareId, { abs_expires_at: Date.now() - 1 });
    await prune(idle, abs);
    expect(await recordCount(app)).toBe(0);
    // Asked about after pruning: unknown, as before this change.
    for (const s of [idle, abs]) expect(await answer(await act(app, s, 'revoke', ASK))).toEqual([404, 'unknown_share']);
  });

  it('a share made by an API without the secret has no key and leaves no record: answered only while its row exists', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near, { env: { FINGERPRINT_SALT_KEY: undefined } });
    const row = await env.DB.prepare('SELECT revoked_key, revoked_pk FROM vault_shares WHERE share_id = ?1').bind(Uint8Array.from(share.shareId)).first<{ revoked_key: unknown; revoked_pk: unknown }>();
    expect(row).toEqual({ revoked_key: null, revoked_pk: null });
    expect((await act(app, share, 'revoke', 1)).status).toBe(200);
    expect(await recordCount(app)).toBe(0);
    expect(await answer(await act(app, share, 'revoke', ASK))).toEqual([410, 'share_revoked']);
    await prune(share);
    expect(await answer(await act(app, share, 'revoke', ASK))).toEqual([404, 'unknown_share']);
  });
});

describe('a share action after the row is pruned (D996)', () => {
  it('revoked, then pruned: 410 share_revoked to the share’s own key, for every action and any counter; nothing is written', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    expect((await act(app, share, 'revoke', 1)).status).toBe(200);
    const rec = await recordOf(app, share.shareId);
    // While the row exists the row answers (as it always did).
    expect(await answer(await act(app, share, 'revoke', ASK))).toEqual([410, 'share_revoked']);
    await prune(share);
    const records = async () => (await env.DB.prepare('SELECT * FROM revoked_shares WHERE app_id = ?1').bind(app.id).all()).results;
    const before = await records();
    const watched = watchedD1();
    for (const [action, counter] of [
      ['revoke', ASK],
      ['revoke', 2],
      ['unlock', 2],
      ['wake', 2],
      ['touch', 2],
      ['revoke-all', 2],
    ] as const) {
      const res = await act(app, share, action, counter, { env: { DB: watched.db } });
      expect(await answer(res), action).toEqual([410, 'share_revoked']);
    }
    // Only reads: the share's row (gone), then the record.
    expect(watched.sql.filter((q) => !/^\s*SELECT/iu.test(q))).toEqual([]);
    expect(watched.sql.some((q) => q.includes('FROM revoked_shares'))).toBe(true);
    expect(await records()).toEqual(before);
    expect(await storedShare(share.shareId)).toBeNull();
    expect(await recordOf(app, share.shareId)).toEqual(rec);
  });

  it('404 unknown_share without the share’s own key: another key’s signature, a signature for another action, counter or app, the same id under another app', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const other = await createShare(app, near);
    expect((await act(app, share, 'revoke', 1)).status).toBe(200);
    await prune(share);
    expect(await answer(await act(app, share, 'revoke', ASK))).toEqual([410, 'share_revoked']);
    // Another session key (a live share's of the same app and person).
    expect(await answer(await act(app, { spk: other.spk, shareId: share.shareId }, 'revoke', ASK))).toEqual([404, 'unknown_share']);
    // The right key over another message: another app's id, another action's name, another counter.
    expect(await answer(await act(app, share, 'revoke', ASK, { signAs: `app_${uid()}` }))).toEqual([404, 'unknown_share']);
    const signedTouch = (await actionBody(share, app.id, 'touch', ASK)) as { signature: number[] };
    const signedOne = (await actionBody(share, app.id, 'revoke', 1)) as { signature: number[] };
    for (const signature of [signedTouch.signature, signedOne.signature, new Array<number>(64).fill(0)]) {
      const res = await call('/v1/vault/revoke', { headers: vaultHeaders(app), body: { shareId: share.shareId, counter: ASK, signature } });
      expect(await answer(res)).toEqual([404, 'unknown_share']);
    }
    // Another app, with the share's own key and a signature made for that app: the record is this app's only.
    const { app: elsewhere } = await vaultSetup();
    expect(await answer(await act(elsewhere, share, 'revoke', ASK))).toEqual([404, 'unknown_share']);
    // An id never issued.
    expect(await answer(await act(app, { spk: share.spk, shareId: [...crypto.getRandomValues(new Uint8Array(16))] }, 'revoke', ASK))).toEqual([404, 'unknown_share']);
    // And the true holder is still answered.
    expect(await answer(await act(app, share, 'revoke', ASK))).toEqual([410, 'share_revoked']);
  });

  it('an API without the secret: 404 unknown_share. A record that can’t be read: 503 (the vault asks again), never the final 404 and never "revoked" unproven', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    expect((await act(app, share, 'revoke', 1)).status).toBe(200);
    await prune(share);
    expect(await answer(await act(app, share, 'revoke', ASK, { env: { FINGERPRINT_SALT_KEY: undefined } }))).toEqual([404, 'unknown_share']);
    const failing = watchedD1((q) => {
      if (q.includes('FROM revoked_shares')) throw new Error('D1 is down');
    });
    const lines: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((l: string) => void lines.push(l));
    for (const action of ['revoke', 'unlock', 'wake', 'touch', 'revoke-all'] as const) {
      expect(await answer(await act(app, share, action, ASK, { env: { DB: failing.db } })), action).toEqual([503, 'config_unavailable']);
    }
    // The same for a share that was never revoked, and for another key's signature: the failure says nothing of the record.
    const never = { spk: share.spk, shareId: [...crypto.getRandomValues(new Uint8Array(16))] };
    expect(await answer(await act(app, never, 'revoke', ASK, { env: { DB: failing.db } }))).toEqual([503, 'config_unavailable']);
    const logged = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === 'revoked_record_unavailable');
    expect(logged).toHaveLength(6);
    expect(logged[0]).toMatchObject({ appId: app.id, endpoint: '/v1/vault/revoke' });
    // Nothing of the share in the line.
    expect(JSON.stringify(logged[0])).not.toContain(hex(Uint8Array.from(share.shareId)));
    // An HMAC that fails (not a missing secret) is the same 503.
    const body = await actionBody(share, app.id, 'revoke', ASK);
    const sign = vi.spyOn(crypto.subtle, 'sign').mockRejectedValue(new Error('no HMAC today'));
    expect(await answer(await call('/v1/vault/revoke', { headers: vaultHeaders(app, ORIGIN), body }))).toEqual([503, 'config_unavailable']);
    expect(sign).toHaveBeenCalled();
    sign.mockRestore();
    expect(await answer(await act(app, share, 'revoke', ASK))).toEqual([410, 'share_revoked']);
  });

  it('the row pruned between an action’s two reads (the cron ran in between): a revoked, recorded share is still 410 share_revoked, never a bare 404', async () => {
    for (const action of ['revoke', 'unlock', 'wake', 'touch', 'revoke-all'] as const) {
      const { app, near } = await vaultSetup();
      const share = await createShare(app, near);
      const id = Uint8Array.from(share.shareId);
      // The action's first read finds the live row; before its re-read (after an advance that changed nothing: the
      // counter is not the next one) the share is signed out elsewhere and its row pruned.
      let reads = 0;
      const racing = watchedD1(async (q) => {
        if (!/FROM vault_shares WHERE share_id = \?1 AND app_id = \?2/u.test(q)) return;
        reads += 1;
        if (reads !== 2) return;
        await env.DB.prepare('UPDATE vault_shares SET revoked_at = ?2 WHERE share_id = ?1').bind(id, Date.now()).run();
        await env.DB.prepare('DELETE FROM vault_shares WHERE share_id = ?1').bind(id).run();
      });
      expect(await answer(await act(app, share, action, 7, { env: { DB: racing.db } })), action).toEqual([410, 'share_revoked']);
      expect(reads, action).toBe(2);
      expect(await storedShare(share.shareId)).toBeNull();
    }
    // Pruned without ever being revoked (it only ran out): unknown, as before.
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    let reads = 0;
    const racing = watchedD1(async (q) => {
      if (/FROM vault_shares WHERE share_id = \?1 AND app_id = \?2/u.test(q) && ++reads === 2) await env.DB.prepare('DELETE FROM vault_shares WHERE share_id = ?1').bind(Uint8Array.from(share.shareId)).run();
    });
    expect(await answer(await act(app, share, 'touch', 7, { env: { DB: racing.db } }))).toEqual([404, 'unknown_share']);
    expect(reads).toBe(2);
  });

  it('the key spent on the check when there is no record: a real Ed25519 public key, one per isolate, that verifies nothing', async () => {
    const pk = await unheldKey();
    expect(pk).toHaveLength(32);
    expect(hex(await unheldKey())).toBe(hex(pk));
    // A key workerd accepts as Ed25519 (generated, not random bytes hoped to be a point).
    await crypto.subtle.importKey('raw', pk, { name: 'Ed25519' }, false, ['verify']);
    // Never the curve's base point (a fixed key anyone could aim at), and no signature made elsewhere verifies under it.
    expect(hex(pk)).not.toBe(hex(Uint8Array.from([0x58, ...new Array<number>(31).fill(0x66)])));
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const body = (await actionBody(share, app.id, 'revoke', ASK)) as { signature: number[] };
    const message = { signer: env.SIGNER_ACCOUNT, appId: app.id, shareId: Uint8Array.from(share.shareId), counter: ASK, payload: actionPayload('revoke') };
    expect(await verifyVaultSignature(Uint8Array.from(share.spk), Uint8Array.from(body.signature), message)).toBe(true);
    expect(await verifyVaultSignature(pk, Uint8Array.from(body.signature), message)).toBe(false);
  });

  it('the record goes with the app, and with the cron once it is past REVOKED_SHARE_KEEP_MS; then the answer is 404 unknown_share', async () => {
    expect(REVOKED_SHARE_KEEP_MS).toBe(91 * DAY);
    const { app, near } = await vaultSetup();
    const [old, young] = [await createShare(app, near), await createShare(app, near)];
    for (const s of [old, young]) expect((await act(app, s, 'revoke', 1)).status).toBe(200);
    await prune(old, young);
    const now = Date.now();
    const setRevokedAt = async (s: Share, at: number) =>
      env.DB.prepare('UPDATE revoked_shares SET revoked_at = ?2 WHERE share_key = ?1')
        .bind(await revokedShareKey(env, app.id, Uint8Array.from(s.shareId)), at)
        .run();
    await setRevokedAt(old, now - REVOKED_SHARE_KEEP_MS - 1);
    await setRevokedAt(young, now - REVOKED_SHARE_KEEP_MS);
    // Exactly at the limit it stays; past it, it goes.
    expect(await pruneRevokedShares(env.DB, now)).toBe(1);
    expect(await recordOf(app, old.shareId)).toBeNull();
    expect(await recordOf(app, young.shareId)).not.toBeNull();
    expect(await answer(await act(app, old, 'revoke', ASK))).toEqual([404, 'unknown_share']);
    expect(await answer(await act(app, young, 'revoke', ASK))).toEqual([410, 'share_revoked']);
    // The cron run reports the count.
    await setRevokedAt(young, now - REVOKED_SHARE_KEEP_MS - 1);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect((await vaultMaintenance(env, now)).prunedRevoked).toBe(1);
    expect(await recordCount(app)).toBe(0);
    // An app's records go with it.
    const { app: gone, near: chain2 } = await vaultSetup();
    const share = await createShare(gone, chain2);
    expect((await act(gone, share, 'revoke', 1)).status).toBe(200);
    expect(await recordCount(gone)).toBe(1);
    await env.DB.prepare('DELETE FROM vault_shares WHERE app_id = ?1').bind(gone.id).run();
    await env.DB.prepare('DELETE FROM app_keys WHERE app_id = ?1').bind(gone.id).run();
    await env.DB.prepare('DELETE FROM app_origins WHERE app_id = ?1').bind(gone.id).run();
    const deleted = await env.DB.prepare('DELETE FROM apps WHERE id = ?1')
      .bind(gone.id)
      .run()
      .then(
        () => true,
        () => false,
      );
    // Where the test database lets the app's row go (nothing else points at it), its records went with it.
    if (deleted) expect(await recordCount(gone)).toBe(0);
  });

  it('a prune that fails is logged and never stops the rest of the cron run', async () => {
    const failing = watchedD1((q) => {
      if (q.includes('DELETE FROM revoked_shares')) throw new Error('D1 is down');
    });
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((l: string) => void errors.push(l));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = await vaultMaintenance({ ...env, DB: failing.db });
    expect(result.prunedRevoked).toBe(0);
    expect(errors.map((l) => JSON.parse(l) as { event: string }).some((l) => l.event === 'revoked_shares_prune_failed')).toBe(true);
  });
});
