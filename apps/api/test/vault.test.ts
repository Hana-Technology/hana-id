import { DEFAULT_IDLE_TTL_MS, DEFAULT_SESSION_TTL_MS } from '@hana-id/console-core';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetCachedApps } from '../src/app-cache.ts';
import { hex } from '../src/bytes.ts';
import { MAX_SESSION_MS, SESSION_TOO_LONG_ERROR } from '../src/validate.ts';
import { SHARE_TOMBSTONE_MS, pruneShares } from '../src/vault/cron.ts';
import { REVOKE_ALL_FRESH_MS, SHARE_PER_MINUTE, VAULT_APP_MINUTE_FACTOR, VAULT_PER_IP_MINUTE } from '../src/vault/endpoints.ts';
import { VAULT_LIMIT_PERIOD_S, vaultIpKey, vaultShareKey } from '../src/vault/limits.ts';
import { clearKekCache } from '../src/vault/kek.ts';
import { IDLE_TTL_MIN_MS, SESSION_TTL_MAX_MS } from '../src/vault/settings.ts';
import { advanceShare } from '../src/vault/shares.ts';
import { NO_SHARE_ID, createSharePayload, vaultMessage } from '../src/vault/message.ts';
import { ORIGIN, appHeaders, call, chain, deriveBody, forgeKeyEnvironment, newKey, seedApp, seedPlan, sessionKeyPair, uid, minuteHeadroom } from './helpers.ts';
import { usageOf } from './usage-ledger.ts';
import {
  HOUR,
  VAULT,
  act,
  actionBody,
  createShare,
  createShareBody,
  newKek,
  pathFor,
  pathHash,
  setSettings,
  setShare,
  signVault,
  spentSession,
  storedShare,
  until,
  vaultHeaders,
  vaultSetup,
  watchedD1,
} from './vault-helpers.ts';

afterEach(() => {
  vi.restoreAllMocks();
  clearKekCache();
});

const MIN = 60_000;
const DEV = { ENV_NAME: 'sandbox-test' };
/** The test bindings are a dev env (vitest.config.ts); the production rules need another name. */
const PROD = { ENV_NAME: 'prod' };

describe('vault message layout', () => {
  it('is prefix ‖ borsh(signer) ‖ borsh(appId) ‖ shareId ‖ u64le(counter) ‖ sha256(payload)', async () => {
    const shareId = Uint8Array.from({ length: 16 }, (_, i) => i);
    const msg = await vaultMessage({ signer: 'ab', appId: 'x', shareId, counter: 258, payload: new TextEncoder().encode('unlock') });
    const sha = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('unlock')));
    expect(hex(msg)).toBe(
      hex(new TextEncoder().encode('hana-id-vault-v1:')) + '02000000' + hex(new TextEncoder().encode('ab')) + '01000000' + '78' + hex(shareId) + '0201000000000000' + hex(sha),
    );
    // create share: utf8("share") ‖ borsh(parentOrigin)
    expect(hex(createSharePayload('o'))).toBe(hex(new TextEncoder().encode('share')) + '01000000' + '6f');
    await expect(vaultMessage({ signer: 'a', appId: 'b', shareId: new Uint8Array(15), counter: 0, payload: new Uint8Array() })).rejects.toThrow('16 bytes');
  });
});

describe('POST /v1/vault/shares', () => {
  it('creates a share for a used-up session: K_s, share id and limits, stored wrapped', async () => {
    const { app, near } = await vaultSetup();
    const before = Date.now();
    const share = await createShare(app, near);
    expect(share.shareId).toHaveLength(16);
    expect(share.ks).toHaveLength(32);
    expect(share.absExpiresAtMs).toBeGreaterThanOrEqual(before + 12 * HOUR - 5000);
    expect(share.absExpiresAtMs).toBeLessThanOrEqual(Date.now() + 12 * HOUR);
    expect(share.idleUntilMs).toBeGreaterThanOrEqual(before + 2 * HOUR);
    expect(share.idleUntilMs).toBeLessThanOrEqual(Date.now() + 2 * HOUR);
    const row = await storedShare(share.shareId);
    expect(row).toMatchObject({ kek_id: 1, counter: 0, partner_origin: ORIGIN, revoked_at: null, idle_until: share.idleUntilMs, abs_expires_at: share.absExpiresAtMs });
    expect(row!.path_hash).toEqual(await pathHash(pathFor(app.scope)));
    // D1 never holds K_s in the clear: the stored value is iv ‖ ciphertext ‖ tag and contains no run of K_s.
    expect(row!.share_enc).toHaveLength(12 + 32 + 16);
    expect(hex(Uint8Array.from(row!.share_enc))).not.toContain(hex(Uint8Array.from(share.ks)).slice(0, 16));
    const all = await env.DB.prepare('SELECT * FROM vault_shares WHERE share_id = ?1').bind(Uint8Array.from(share.shareId)).first();
    expect(JSON.stringify(all)).not.toContain(JSON.stringify(share.ks).slice(1, -1));
  });

  it('caps the absolute expiry at the session’s and the idle limit at the absolute one', async () => {
    const { app, near } = await vaultSetup();
    await setSettings(app.id, { session_ttl_ms: 2 * HOUR, idle_ttl_ms: 30 * MIN });
    const capped = await createShare(app, near, { expiresAtMs: Date.now() + 20 * MIN });
    expect(capped.absExpiresAtMs).toBe((await storedShare(capped.shareId))!.abs_expires_at);
    expect(capped.absExpiresAtMs).toBeLessThanOrEqual(Date.now() + 20 * MIN);
    expect(capped.idleUntilMs).toBe(capped.absExpiresAtMs);
    const ttl = await createShare(app, near);
    expect(ttl.absExpiresAtMs).toBeLessThanOrEqual(Date.now() + 2 * HOUR);
    expect(ttl.idleUntilMs).toBeLessThanOrEqual(Date.now() + 30 * MIN);
  });

  it('409 persistence_off unless the app keeps logins', async () => {
    const { app, near } = await vaultSetup();
    await setSettings(app.id, { persistence: 'none' });
    const spk = spentSession(near, app.scope);
    const res = await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(spk, app.id) });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'persistence_off' });
    expect(near.viewCalls).toHaveLength(0);
  });

  it('401 invalid_signature: wrong key, another app’s id, another parent, or a session-message signature', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    const other = spentSession(near, app.scope);
    const bodies = [
      { sessionPublicKey: spk, signature: (await createShareBody(other, app.id)).signature },
      await createShareBody(spk, `app_${uid()}`),
      await createShareBody(spk, app.id, 'https://elsewhere.example'),
      { sessionPublicKey: spk, signature: [...sessionKeyPair(spk).sign(createSharePayload(ORIGIN)).signature] },
    ];
    for (const body of bodies) {
      const res = await call('/v1/vault/shares', { headers: vaultHeaders(app), body });
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ code: 'invalid_signature' });
    }
    expect(near.viewCalls).toHaveLength(0);
  });

  it('403 scope_mismatch for a session in another scope', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, `s${uid()}`);
    const res = await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(spk, app.id) });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'scope_mismatch' });
  });

  it('404 unknown_session for an expired session, without waiting', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope, { expiresAtMs: Date.now() - 1 });
    const started = Date.now();
    const res = await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(spk, app.id) });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'unknown_session' });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('retries a missing or unspent session for 2 s, uncached, then 404 unknown_session or 409 session_not_spent', async () => {
    const { app, near } = await vaultSetup();
    const missing = (await import('./helpers.ts')).newSessionKey();
    const unspent = spentSession(near, app.scope, { used: 0 });
    const [a, b] = await Promise.all([
      call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(missing, app.id) }),
      call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(unspent, app.id) }),
    ]);
    expect(a.status).toBe(404);
    expect(await a.json()).toMatchObject({ code: 'unknown_session' });
    expect(b.status).toBe(409);
    expect(await b.json()).toMatchObject({ code: 'session_not_spent' });
    // Every attempt read the chain (300 ms apart for up to 2 s).
    const reads = near.viewCalls.filter((v) => v.method === 'get_session' && JSON.stringify(v.args.session_public_key) === JSON.stringify(unspent));
    expect(reads.length).toBeGreaterThanOrEqual(5);
    expect(reads.length).toBeLessThanOrEqual(8);
  });

  it('succeeds once a lagging RPC catches up (null, then used = 0, then spent)', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    const key = JSON.stringify(spk);
    const session = near.sessions.get(key)!;
    near.sessions.delete(key);
    let reads = 0;
    near.onView = (method) => {
      if (method !== 'get_session') return;
      reads++;
      if (reads === 1) near.sessions.set(key, { ...session, used: 0 });
      if (reads === 2) near.sessions.set(key, session);
    };
    const res = await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(spk, app.id) });
    expect(res.status).toBe(201);
    expect(reads).toBe(3);
  });

  it('502 near_unavailable when the session can’t be read', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    near.views.get_session = () => {
      throw new Error('node down');
    };
    const res = await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(spk, app.id) });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: 'near_unavailable' });
  });

  it('409 share_exists: one share per session key', { retry: 0 }, async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    const body = await createShareBody(spk, app.id);
    const results = await Promise.all([0, 1, 2].map(() => call('/v1/vault/shares', { headers: vaultHeaders(app), body })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    const conflict = results.find((r) => r.status === 409)!;
    expect(await conflict.json()).toMatchObject({ code: 'share_exists' });
  });

  it('403 session_too_long: no share for a session that ends further ahead than the API accepts, and a share at the edge', async () => {
    const { app, near } = await vaultSetup();
    // (A minute of slack each side for the test's own running time; validate's sessionTooLong is tried to the
    // millisecond in session-expiry-margins.test.ts.)
    for (const ahead of [MAX_SESSION_MS + MIN, 2 * MAX_SESSION_MS, 7 * MAX_SESSION_MS - MIN, 7 * MAX_SESSION_MS]) {
      const spk = spentSession(near, app.scope, { expiresAtMs: Date.now() + ahead });
      const res = await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(spk, app.id) });
      expect(res.status, String(ahead)).toBe(403);
      expect(await res.json(), String(ahead)).toMatchObject({ code: 'session_too_long', error: SESSION_TOO_LONG_ERROR });
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM vault_shares WHERE session_pk = ?1').bind(new Uint8Array(spk)).first<{ n: number }>())?.n).toBe(0);
    }
    expect((await createShare(app, near, { expiresAtMs: Date.now() + MAX_SESSION_MS - MIN })).ks).toHaveLength(32);
    // Another scope's session is told so, however long it is.
    const other = spentSession(near, 'someotherscope', { expiresAtMs: Date.now() + 7 * MAX_SESSION_MS });
    expect(await (await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(other, app.id) })).json()).toMatchObject({ code: 'scope_mismatch' });
  });

  it('a 7-day session opened by a direct call to the contract can never have a second share: refused until its last 24 hours, and then its row outlives it (D1004)', { retry: 0 }, async () => {
    // The security review of PR 292: under layout v6 a caller of the contract itself can open a 7-day session. If
    // the API made a share for it at once, the share could be revoked (a sign-out), its row pruned 24 hours after
    // its creation, and the same session key could then create a share AGAIN for six more days.
    const { app, near } = await vaultSetup();
    const opened = Date.now();
    const expiresAtMs = opened + 7 * MAX_SESSION_MS;
    const spk = spentSession(near, app.scope, { expiresAtMs });
    const body = await createShareBody(spk, app.id);
    const create = () => call('/v1/vault/shares', { headers: vaultHeaders(app), body });
    const real = Date.now.bind(Date);
    let shift = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + shift);
    for (const day of [0, 1, 3, 5]) {
      shift = day * MAX_SESSION_MS;
      const res = await create();
      expect({ day, status: res.status, code: ((await res.json()) as { code?: string }).code }).toEqual({ day, status: 403, code: 'session_too_long' });
    }
    // Inside its last 24 hours the API takes it, once.
    shift = 6 * MAX_SESSION_MS + MIN;
    const made = await create();
    expect(made.status).toBe(201);
    const { shareId } = (await made.json()) as { shareId: number[] };
    const row = (await storedShare(shareId))!;
    expect(row.created_at + SHARE_TOMBSTONE_MS).toBeGreaterThanOrEqual(expiresAtMs);
    // Signed out; the row stays for as long as the session can be live, and it is what refuses a second share.
    await setShare(shareId, { revoked_at: Date.now() });
    for (const at of [Date.now(), expiresAtMs - 1, expiresAtMs]) {
      await pruneShares(env.DB, at);
      expect(await storedShare(shareId), String(at - opened)).not.toBeNull();
    }
    expect(await (await create()).json()).toMatchObject({ code: 'share_exists' });
    // The row goes only after the session is dead on chain, when nothing can be made for the key any more.
    await pruneShares(env.DB, row.created_at + SHARE_TOMBSTONE_MS + 1);
    expect(await storedShare(shareId)).toBeNull();
    shift = row.created_at + SHARE_TOMBSTONE_MS + 1 - real();
    expect(Date.now()).toBeGreaterThan(expiresAtMs);
    expect(await (await create()).json()).toMatchObject({ code: 'unknown_session' });
  });

  it('the parent origin must be allowed for the app, wildcard localhost included only for pk_test_ in dev envs', async () => {
    const { app, near } = await vaultSetup();
    for (const parent of ['https://elsewhere.example', null]) {
      const spk = spentSession(near, app.scope);
      const res = await call('/v1/vault/shares', { headers: vaultHeaders(app, parent), body: await createShareBody(spk, app.id, parent ?? ORIGIN) });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'origin_not_allowed' });
    }
    const local = await seedApp({ origins: ['http://localhost:*'] });
    const parent = 'http://localhost:5173';
    expect((await createShare(local, near, { parent, env: DEV })).ks).toHaveLength(32);
    // Loopback is refused outside dev envs, even for pk_test_.
    const spk = spentSession(near, local.scope);
    const refused = await call('/v1/vault/shares', { headers: vaultHeaders(local, parent), body: await createShareBody(spk, local.id, parent), env: PROD });
    expect(refused.status).toBe(403);
  });

  it('503 vault_key_unavailable without a usable VAULT_KEK', async () => {
    const { app, near } = await vaultSetup();
    for (const kek of [undefined, 'x', '1:short', `0:${newKek(1).split(':')[1]}`]) {
      const spk = spentSession(near, app.scope);
      const res = await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(spk, app.id), env: { VAULT_KEK: kek } });
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ code: 'vault_key_unavailable' });
    }
    // A previous key with the current key's id is refused too.
    const same = newKek(1);
    const spk = spentSession(near, app.scope);
    const res = await call('/v1/vault/shares', { headers: vaultHeaders(app), body: await createShareBody(spk, app.id), env: { VAULT_KEK: same, VAULT_KEK_PREVIOUS: newKek(1) } });
    expect(res.status).toBe(503);
  });

  it('400 for malformed bodies', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    const good = await createShareBody(spk, app.id);
    for (const body of [{}, { ...good, extra: 1 }, { ...good, sessionPublicKey: spk.slice(1) }, { ...good, signature: 'x' }, [good]]) {
      const res = await call('/v1/vault/shares', { headers: vaultHeaders(app), body });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'bad_request' });
    }
    expect((await call('/v1/vault/shares', { headers: vaultHeaders(app), rawBody: '{' })).status).toBe(400);
    expect((await call('/v1/vault/shares', { headers: vaultHeaders(app), rawBody: 'x'.repeat(5000) })).status).toBe(413);
  });
});

describe('vault gate', () => {
  it('only the vault origin may call, for an active app, with CORS for the vault', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    const body = await createShareBody(spk, app.id);
    for (const origin of [ORIGIN, 'https://auth.test', null]) {
      const res = await call('/v1/vault/shares', { headers: vaultHeaders(app, ORIGIN, origin), body });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'origin_not_allowed' });
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
    const missing = await call('/v1/vault/shares', { headers: { origin: VAULT, 'x-hana-parent-origin': ORIGIN }, body });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({ code: 'missing_key' });
    expect(missing.headers.get('access-control-allow-origin')).toBe(VAULT);
    const unknown = await call('/v1/vault/shares', { headers: vaultHeaders({ key: newKey() }), body });
    expect(await unknown.json()).toMatchObject({ code: 'unknown_app' });
    const suspended = await seedApp({ status: 'suspended' });
    const res = await call('/v1/vault/shares', { headers: vaultHeaders(suspended), body });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'app_suspended' });
    // Without VAULT_ORIGIN configured no origin is the vault.
    const unset = await call('/v1/vault/shares', { headers: vaultHeaders(app), body, env: { VAULT_ORIGIN: undefined } });
    expect(await unset.json()).toMatchObject({ code: 'origin_not_allowed' });
  });

  it('403 scope_conflict for a key whose prefix names the other environment than its scope', async () => {
    const near = chain();
    const test = await forgeKeyEnvironment(await seedApp());
    const spk = spentSession(near, test.scope);
    const res = await call('/v1/vault/shares', { headers: vaultHeaders(test), body: await createShareBody(spk, test.id) });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'scope_conflict' });
  });

  it('preflight allows the vault origin and x-hana-parent-origin, nobody else', async () => {
    for (const path of ['/v1/vault/shares', '/v1/vault/unlock', '/v1/vault/touch', '/v1/vault/revoke', '/v1/vault/revoke-all']) {
      const ok = await call(path, { method: 'OPTIONS', headers: { origin: VAULT, 'access-control-request-method': 'POST' } });
      expect(ok.status).toBe(204);
      expect(ok.headers.get('access-control-allow-origin')).toBe(VAULT);
      expect(ok.headers.get('access-control-allow-headers')).toBe('content-type, x-hana-key, x-hana-parent-origin');
      for (const origin of [ORIGIN, 'https://auth.test']) {
        const no = await call(path, { method: 'OPTIONS', headers: { origin } });
        expect(no.status).toBe(403);
        expect(no.headers.get('access-control-allow-origin')).toBeNull();
      }
      expect((await call(path)).status).toBe(405);
    }
  });

  it('per-IP and per-app vault windows', async () => {
    // Fixed per-minute windows: the whole run in one minute (helpers.ts minuteHeadroom).
    await minuteHeadroom(15_000);
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const ip = `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
    // Bad bodies pass the gate (and count) without touching the share's own window.
    const statuses: number[] = [];
    for (let i = 0; i < VAULT_PER_IP_MINUTE; i++) {
      statuses.push((await call('/v1/vault/unlock', { headers: { ...vaultHeaders(app), 'cf-connecting-ip': ip }, body: {} })).status);
    }
    expect(new Set(statuses)).toEqual(new Set([400]));
    const limited = await call('/v1/vault/unlock', { headers: { ...vaultHeaders(app), 'cf-connecting-ip': ip }, body: await actionBody(share, app.id, 'unlock', 1) });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe(String(VAULT_LIMIT_PERIOD_S));
    expect((await act(app, share, 'unlock', 1)).status).toBe(200);

    const plan = `p${uid()}`;
    await seedPlan(plan, 1, 1000, 1000);
    const small = await seedApp({ plan });
    for (let i = 0; i < VAULT_APP_MINUTE_FACTOR; i++) expect((await call('/v1/vault/unlock', { headers: vaultHeaders(small), body: {} })).status).toBe(400);
    const res = await call('/v1/vault/unlock', { headers: vaultHeaders(small), body: {} });
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: 'Rate limit exceeded (app per minute)' });
  });

  it('unlocks never use the relay per-IP, per-app minute or day counters', async () => {
    const plan = `p${uid()}`;
    await seedPlan(plan, 1, 1, 1);
    const near = chain();
    const app = await seedApp({ plan });
    const ip = '10.8.1.1';
    const share = await createShare(app, near);
    for (let c = 1; c <= 3; c++) expect((await act(app, share, 'unlock', c, { headers: { 'cf-connecting-ip': ip } })).status).toBe(200);
    // The relay quota (1 per IP, 1 per minute, 1 per day) is untouched: a derive passes the gate.
    const derive = await call('/v1/derive', { headers: { ...appHeaders(app), 'cf-connecting-ip': ip }, body: await deriveBody(share.spk) });
    expect(derive.status).not.toBe(429);
  });

  it('the app window is asked only once the IP window accepted: requests the IP refuses never use the app quota', async () => {
    // Fixed per-minute windows: the whole run in one minute (helpers.ts minuteHeadroom).
    await minuteHeadroom(15_000);
    // per_minute 10 → an app vault window of 100, above the 60 per IP.
    const plan = `p${uid()}`;
    await seedPlan(plan, 10, 1000, 1000);
    const app = await seedApp({ plan });
    const ipA = `10.7.${Math.floor(Math.random() * 250)}.1`;
    const ipB = `10.7.${Math.floor(Math.random() * 250)}.2`;
    const from = (ip: string) => call('/v1/vault/unlock', { headers: { ...vaultHeaders(app), 'cf-connecting-ip': ip }, body: {} });
    for (let i = 0; i < VAULT_PER_IP_MINUTE; i++) expect((await from(ipA)).status).toBe(400);
    for (let i = 0; i < 20; i++) expect((await (await from(ipA)).json()) as object).toMatchObject({ error: 'Rate limit exceeded (per IP per minute)' });
    // 60 of the app's 100 are used, not 80: another client still gets the other 40.
    const left = VAULT_APP_MINUTE_FACTOR * 10 - VAULT_PER_IP_MINUTE;
    for (let i = 0; i < left; i++) expect((await from(ipB)).status).toBe(400);
    expect((await (await from(ipB)).json()) as object).toMatchObject({ error: 'Rate limit exceeded (app per minute)' });
  });

  it('the share limit counts only requests the IP and app limits accepted', async () => {
    // Fixed per-minute windows: the whole run in one minute (helpers.ts minuteHeadroom).
    await minuteHeadroom(15_000);
    const plan = `p${uid()}`;
    await seedPlan(plan, 1, 1000, 1000);
    const near = chain();
    const app = await seedApp({ plan });
    const share = await createShare(app, near);
    // Fill the app's vault window (10 for per_minute 1; share creation used one of them).
    for (let i = 1; i < VAULT_APP_MINUTE_FACTOR; i++) expect((await call('/v1/vault/unlock', { headers: vaultHeaders(app), body: {} })).status).toBe(400);
    // Well-formed share requests the app window refuses: more than the share's own limit.
    for (let i = 0; i <= SHARE_PER_MINUTE; i++) expect((await (await act(app, share, 'touch', 1)).json()) as object).toMatchObject({ error: 'Rate limit exceeded (app per minute)' });
    // Fill an IP's window, then more share requests from it: refused by the IP limit.
    const ip = `10.6.${Math.floor(Math.random() * 250)}.3`;
    const other = await seedApp();
    const otherShare = await createShare(other, near);
    for (let i = 0; i < VAULT_PER_IP_MINUTE; i++) await call('/v1/vault/unlock', { headers: { ...vaultHeaders(other), 'cf-connecting-ip': ip }, body: {} });
    for (let i = 0; i <= SHARE_PER_MINUTE; i++) {
      const res = await act(other, otherShare, 'touch', 1, { headers: { 'cf-connecting-ip': ip } });
      expect((await res.json()) as object).toMatchObject({ error: 'Rate limit exceeded (per IP per minute)' });
    }
    // Neither share's window counted those: each still takes its full SHARE_PER_MINUTE.
    for (let c = 1; c <= SHARE_PER_MINUTE; c++) expect((await act(other, otherShare, 'touch', c)).status).toBe(200);
    expect((await act(other, otherShare, 'touch', SHARE_PER_MINUTE + 1)).status).toBe(429);
    const key = vaultShareKey(env.ENV_NAME, app.id, hex(Uint8Array.from(share.shareId)));
    for (let i = 0; i < SHARE_PER_MINUTE; i++) expect(await env.VAULT_SHARE_LIMIT.limit({ key })).toEqual({ success: true });
    expect(await env.VAULT_SHARE_LIMIT.limit({ key })).toEqual({ success: false });
  });

  it('the per-IP and per-share limits are the Rate Limiting bindings; the RateLimiter object is asked only for the app quota', async () => {
    // Fixed per-minute windows: the whole run in one minute (helpers.ts minuteHeadroom).
    await minuteHeadroom(15_000);
    const { app, near } = await vaultSetup();
    const objects = vi.spyOn(env.RATE_LIMITER, 'idFromName');
    const share = await createShare(app, near);
    for (const action of ['unlock', 'touch', 'revoke'] as const) expect((await act(app, share, action, ['unlock', 'touch', 'revoke'].indexOf(action) + 1)).status).toBe(200);
    // One object call per request (share creation and three share actions), always the app's.
    expect(objects.mock.calls.map(([name]) => name)).toEqual(Array<string>(4).fill(`app:${app.id}`));
  });

  it('keys the bindings by env, app and IP subject (IPv6 by /64), and by env, app and share', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const ipKeys: string[] = [];
    const shareKeys: string[] = [];
    const recording = (keys: string[]): RateLimit => ({ limit: async ({ key }) => (keys.push(key), { success: true }) });
    const bindings = { VAULT_IP_LIMIT: recording(ipKeys), VAULT_SHARE_LIMIT: recording(shareKeys) };
    expect((await act(app, share, 'touch', 1, { env: bindings, headers: { 'cf-connecting-ip': '2001:db8:1:2:aaaa::1' } })).status).toBe(200);
    expect((await act(app, share, 'touch', 2, { env: bindings, headers: { 'cf-connecting-ip': '2001:db8:1:2:bbbb::2' } })).status).toBe(200);
    expect((await act(app, share, 'touch', 3, { env: { ...bindings, ENV_NAME: 'sandbox-other' }, headers: { 'cf-connecting-ip': '192.0.2.7' } })).status).toBe(200);
    const shareHex = hex(Uint8Array.from(share.shareId));
    expect(ipKeys).toEqual([
      `sandbox-test:vault-ip:${app.id}:v6:2001:db8:1:2::/64`,
      `sandbox-test:vault-ip:${app.id}:v6:2001:db8:1:2::/64`,
      `sandbox-other:vault-ip:${app.id}:v4:192.0.2.7`,
    ]);
    expect(shareKeys).toEqual([`sandbox-test:vault-share:${app.id}:${shareHex}`, `sandbox-test:vault-share:${app.id}:${shareHex}`, `sandbox-other:vault-share:${app.id}:${shareHex}`]);
    expect(vaultIpKey('e', 'a', 'v4:1.2.3.4')).toBe('e:vault-ip:a:v4:1.2.3.4');
  });

  it('a binding that refuses answers 429 rate_limited with retry-after; one that fails answers 503; neither lets the request through', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const no: RateLimit = { limit: async () => ({ success: false }) };
    const down: RateLimit = {
      limit: async () => {
        throw new Error('rate limiting unavailable');
      },
    };
    const objects = vi.spyOn(env.RATE_LIMITER, 'idFromName');
    // The IP limit refuses before the app quota is asked: no object call at all.
    for (const path of ['/v1/vault/shares', '/v1/vault/unlock', '/v1/vault/touch', '/v1/vault/revoke', '/v1/vault/revoke-all']) {
      const res = await call(path, { headers: vaultHeaders(app), body: {}, env: { VAULT_IP_LIMIT: no } });
      expect([res.status, res.headers.get('retry-after')], path).toEqual([429, String(VAULT_LIMIT_PERIOD_S)]);
      expect(await res.json()).toMatchObject({ code: 'rate_limited', error: 'Rate limit exceeded (per IP per minute)' });
      const failed = await call(path, { headers: vaultHeaders(app), body: {}, env: { VAULT_IP_LIMIT: down } });
      expect([failed.status, ((await failed.json()) as { code: string }).code], path).toEqual([503, 'rate_limiter_unavailable']);
    }
    expect(objects).not.toHaveBeenCalled();
    // The share limit, asked last.
    for (const action of ['unlock', 'touch', 'revoke', 'revoke-all'] as const) {
      const res = await act(app, share, action, 1, { env: { VAULT_SHARE_LIMIT: no } });
      expect([res.status, res.headers.get('retry-after')], action).toEqual([429, String(VAULT_LIMIT_PERIOD_S)]);
      expect(await res.json()).toMatchObject({ code: 'rate_limited', error: 'Rate limit exceeded (share per minute)' });
      const failed = await act(app, share, action, 1, { env: { VAULT_SHARE_LIMIT: down } });
      expect([failed.status, ((await failed.json()) as { code: string }).code], action).toEqual([503, 'rate_limiter_unavailable']);
    }
    // Nothing moved: the share is still at counter 0 and live.
    expect((await storedShare(share.shareId))!).toMatchObject({ counter: 0, revoked_at: null });
    expect((await act(app, share, 'unlock', 1)).status).toBe(200);
  });

  it('the app quota object failing answers 503 (after the IP limit accepted)', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    vi.spyOn(env.RATE_LIMITER, 'idFromName').mockImplementation(() => {
      throw new Error('DO down');
    });
    const res = await act(app, share, 'unlock', 1);
    expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([503, 'rate_limiter_unavailable']);
    vi.restoreAllMocks();
    expect((await storedShare(share.shareId))!.counter).toBe(0);
  });

  it(`per share: ${SHARE_PER_MINUTE} requests per minute`, async () => {
    // Fixed per-minute windows: the whole run in one minute (helpers.ts minuteHeadroom).
    await minuteHeadroom(15_000);
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    for (let c = 1; c <= SHARE_PER_MINUTE; c++) expect((await act(app, share, 'touch', c)).status).toBe(200);
    const res = await act(app, share, 'touch', SHARE_PER_MINUTE + 1);
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: 'rate_limited', error: 'Rate limit exceeded (share per minute)' });
    expect((await storedShare(share.shareId))!.counter).toBe(SHARE_PER_MINUTE);
  });
});

describe('POST /v1/vault/unlock', () => {
  it('returns K_s, moves the counter, slides idle_until and records an unlock event, with no chain call', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    await setShare(share.shareId, { idle_until: Date.now() + MIN });
    const views = near.viewCalls.length;
    const res = await act(app, share, 'unlock', 1);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ks: share.ks, counter: 1, absExpiresAtMs: share.absExpiresAtMs });
    expect(body.idleUntilMs as number).toBeGreaterThan(Date.now() + 2 * HOUR - 5000);
    expect((await storedShare(share.shareId))!).toMatchObject({ counter: 1, idle_until: body.idleUntilMs });
    expect(near.viewCalls.length).toBe(views);
    expect(near.rpcMethods.filter((m) => m !== 'query')).toEqual([]);
    const unlocks = () => usageOf(app.id).filter((e) => e.endpoint === 'unlock');
    // No uid, no transaction: an unlock is never relayed and never names its user.
    expect(unlocks()).toEqual([expect.objectContaining({ outcome: 'ok', status: 200, relayed: false, request_id: body.requestId })]);
    expect(unlocks()[0]).not.toHaveProperty('uid');
    expect((await act(app, share, 'unlock', 2)).status).toBe(200);
    expect(unlocks().map((e) => e.outcome)).toEqual(['ok', 'ok']);
  });

  it('idle_until never passes the absolute expiry', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const abs = Date.now() + 10 * MIN;
    await setShare(share.shareId, { abs_expires_at: abs });
    const body = (await (await act(app, share, 'unlock', 1)).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ idleUntilMs: abs, absExpiresAtMs: abs });
  });

  it('409 bad_counter with the expected counter for a replay or a skip; nothing moves', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    expect((await act(app, share, 'unlock', 1)).status).toBe(200);
    for (const counter of [1, 3]) {
      const res = await act(app, share, 'unlock', counter);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: 'bad_counter', expected: 2 });
    }
    expect((await storedShare(share.shareId))!.counter).toBe(1);
    expect((await act(app, share, 'unlock', 2)).status).toBe(200);
  });

  it('concurrent unlocks with one counter: exactly one wins', { retry: 0 }, async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const body = await actionBody(share, app.id, 'unlock', 1);
    const results = await Promise.all([0, 1, 2, 3].map(() => call('/v1/vault/unlock', { headers: vaultHeaders(app), body })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
    for (const r of results.filter((x) => x.status === 409)) expect(await r.json()).toMatchObject({ expected: 2 });
    // One event per request: the winner ok, the three losers rejected.
    expect(usageOf(app.id).filter((e) => e.endpoint === 'unlock').map((e) => e.outcome).sort()).toEqual(['ok', 'rejected', 'rejected', 'rejected']);
  });

  it('401 invalid_signature does not consume the counter; another app’s id or another action never verifies', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const wrong = await act(app, share, 'unlock', 1, { signAs: `app_${uid()}` });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toMatchObject({ code: 'invalid_signature' });
    const asTouch = { ...(await actionBody(share, app.id, 'touch', 1)) };
    expect((await call('/v1/vault/unlock', { headers: vaultHeaders(app), body: asTouch })).status).toBe(401);
    expect((await storedShare(share.shareId))!.counter).toBe(0);
    expect((await act(app, share, 'unlock', 1)).status).toBe(200);
  });

  it('another app’s key (same scope) gets 404 unknown_share and moves nothing', async () => {
    const { app, near } = await vaultSetup();
    const other = await seedApp({ scope: app.scope });
    const share = await createShare(app, near);
    const res = await act(other, share, 'unlock', 1);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'unknown_share' });
    // Signed with the other app's id, too.
    expect((await act(other, share, 'unlock', 1, { signAs: other.id })).status).toBe(404);
    expect((await storedShare(share.shareId))!.counter).toBe(0);
    expect((await act(app, share, 'unlock', 1)).status).toBe(200);
    const unknown = await act(app, { spk: share.spk, shareId: Array.from({ length: 16 }, () => 7) }, 'unlock', 1);
    expect(unknown.status).toBe(404);
  });

  it('a share from a wildcard-registered localhost origin still unlocks (dev env)', async () => {
    const near = chain();
    const app = await seedApp({ origins: ['http://localhost:*'] });
    const parent = 'http://localhost:40123';
    const share = await createShare(app, near, { parent, env: DEV });
    expect((await act(app, share, 'unlock', 1, { parent, env: DEV })).status).toBe(200);
    // The same share in a non-dev env: its origin is not allowed there.
    const res = await act(app, share, 'unlock', 2, { parent: ORIGIN });
    expect(res.status).toBe(403);
  });

  // D992 (PR 277's review): the vault's "was this device signed out?" question is a signed revoke with a counter no
  // share can be at (packages/web vault.ts `SIGNED_OUT_ASK_COUNTER`). It relies on exactly these answers, and on the
  // request changing nothing: a revoke time is named before an expiry, and a pruned or unknown share is neither.
  it('a signed revoke with a counter the share can never be at changes nothing and names the share’s state', async () => {
    const ASK = Number.MAX_SAFE_INTEGER;
    const { app, near } = await vaultSetup();
    const answer = async (share: Parameters<typeof act>[1]) => {
      const res = await act(app, share, 'revoke', ASK);
      return [res.status, ((await res.json()) as { code?: string }).code];
    };
    // Live: refused as a wrong counter; not revoked, the counter unmoved.
    const live = await createShare(app, near);
    expect(await answer(live)).toEqual([409, 'bad_counter']);
    expect(await storedShare(live.shareId)).toMatchObject({ counter: 0, revoked_at: null });
    expect((await act(app, live, 'unlock', 1)).status).toBe(200);
    // Ran out (idle or absolute), never revoked.
    const idle = await createShare(app, near);
    await setShare(idle.shareId, { idle_until: Date.now() - 1 });
    const abs = await createShare(app, near);
    await setShare(abs.shareId, { abs_expires_at: Date.now() - 1 });
    for (const share of [idle, abs]) {
      expect(await answer(share)).toEqual([410, 'share_expired']);
      expect(await storedShare(share.shareId)).toMatchObject({ counter: 0, revoked_at: null });
    }
    // Revoked, then ran out: the revoke is what it says; and revoked while still in time.
    const revokedAt = Date.now() - 5 * MIN;
    const both = await createShare(app, near);
    await setShare(both.shareId, { revoked_at: revokedAt, idle_until: Date.now() - 1, abs_expires_at: Date.now() - 1 });
    const revoked = await createShare(app, near);
    await setShare(revoked.shareId, { revoked_at: revokedAt });
    for (const share of [both, revoked]) {
      expect(await answer(share)).toEqual([410, 'share_revoked']);
      expect(await storedShare(share.shareId)).toMatchObject({ counter: 0, revoked_at: revokedAt });
    }
    // Pruned (the row is gone) without ever being revoked, or never there.
    const pruned = await createShare(app, near);
    await env.DB.prepare('DELETE FROM vault_shares WHERE share_id = ?1').bind(Uint8Array.from(pruned.shareId)).run();
    expect(await answer(pruned)).toEqual([404, 'unknown_share']);
    expect(await answer({ spk: pruned.spk, shareId: [...crypto.getRandomValues(new Uint8Array(16))] })).toEqual([404, 'unknown_share']);
    // Signed by the session key: another key's signature is refused before any state is named.
    const other = await createShare(app, near);
    const res = await act(app, { spk: other.spk, shareId: revoked.shareId }, 'revoke', ASK);
    expect(res.status).toBe(401);
    // D996: revoked, then pruned. The record of the revoke outlives the row, so the answer is still exactly
    // `410 share_revoked`, and still only to the share's own key (anyone else is told what an unknown share is told).
    // The vault needs no change for it. test/revoked-shares.test.ts has every path and refusal.
    const records = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM revoked_shares WHERE app_id = ?1').bind(app.id).first<{ n: number }>())!.n;
    const signedOut = await createShare(app, near);
    expect((await act(app, signedOut, 'revoke', 1)).status).toBe(200);
    const kept = await records();
    for (const share of [both, revoked, signedOut]) await env.DB.prepare('DELETE FROM vault_shares WHERE share_id = ?1').bind(Uint8Array.from(share.shareId)).run();
    expect(await answer(signedOut)).toEqual([410, 'share_revoked']);
    expect(await answer(signedOut)).toEqual([410, 'share_revoked']);
    expect(await answer({ spk: other.spk, shareId: signedOut.shareId })).toEqual([404, 'unknown_share']);
    // (`both` and `revoked` were revoked by the test writing the column, as any revoke does: recorded too.)
    for (const share of [both, revoked]) expect(await answer(share)).toEqual([410, 'share_revoked']);
    expect(await records()).toBe(kept);
    expect(await storedShare(signedOut.shareId)).toBeNull();
  });

  it('410 share_expired past the idle or the absolute limit', async () => {
    const { app, near } = await vaultSetup();
    const idle = await createShare(app, near);
    await setShare(idle.shareId, { idle_until: Date.now() - 1 });
    const abs = await createShare(app, near);
    await setShare(abs.shareId, { abs_expires_at: Date.now() - 1 });
    for (const share of [idle, abs]) {
      for (const action of ['unlock', 'touch'] as const) {
        const res = await act(app, share, action, 1);
        expect(res.status).toBe(410);
        expect(await res.json()).toMatchObject({ code: 'share_expired' });
      }
      expect((await storedShare(share.shareId))!.counter).toBe(0);
    }
  });

  it('removing an origin kills its shares for good (410 share_revoked)', async () => {
    const extra = `https://${uid()}.example.com`;
    const { app, near } = await vaultSetup({ origins: [ORIGIN, extra] });
    const share = await createShare(app, near, { parent: extra });
    const kept = await createShare(app, near);
    await env.DB.prepare('DELETE FROM app_origins WHERE app_id = ?1 AND origin = ?2').bind(app.id, extra).run();
    // This isolate read the app for the shares above; the change is seen once that read is past its TTL
    // (test/app-cache.test.ts), here at once.
    forgetCachedApps();
    const res = await act(app, share, 'unlock', 1);
    expect(res.status).toBe(410);
    expect(await res.json()).toMatchObject({ code: 'share_revoked' });
    expect((await storedShare(share.shareId))!.revoked_at).not.toBeNull();
    expect((await act(app, kept, 'unlock', 1)).status).toBe(200);
    await env.DB.prepare('INSERT INTO app_origins (app_id, origin, active_from) VALUES (?1, ?2, 0)').bind(app.id, extra).run();
    forgetCachedApps();
    expect((await act(app, share, 'unlock', 1, { parent: extra })).status).toBe(410);
  });

  it('KEK rotation: a share under the previous KEK unlocks and is re-wrapped under the current one', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const rotated = { VAULT_KEK: newKek(2), VAULT_KEK_PREVIOUS: env.VAULT_KEK };
    const res = await act(app, share, 'unlock', 1, { env: rotated });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ks: share.ks });
    const row = (await storedShare(share.shareId))!;
    expect(row.kek_id).toBe(2);
    // Only the new key reads it now.
    expect((await act(app, share, 'unlock', 2, { env: { VAULT_KEK: rotated.VAULT_KEK } })).status).toBe(200);
    const old = await act(app, share, 'unlock', 3);
    expect(old.status).toBe(503);
    expect(await old.json()).toMatchObject({ code: 'vault_key_unavailable' });
    expect((await storedShare(share.shareId))!.counter).toBe(2);
  });

  it('a tampered or moved share_enc fails closed without moving the counter', async () => {
    const { app, near } = await vaultSetup();
    const a = await createShare(app, near);
    const b = await createShare(app, near);
    const encA = (await storedShare(a.shareId))!.share_enc;
    await env.DB.prepare('UPDATE vault_shares SET share_enc = ?1 WHERE share_id = ?2').bind(Uint8Array.from(encA), Uint8Array.from(b.shareId)).run();
    const res = await act(app, b, 'unlock', 1);
    expect(res.status).toBe(500);
    expect((await storedShare(b.shareId))!.counter).toBe(0);
  });

  it('400 for malformed bodies', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const good = await actionBody(share, app.id, 'unlock', 1);
    for (const body of [{ ...good, counter: 0 }, { ...good, counter: 1.5 }, { ...good, counter: '1' }, { ...good, shareId: share.shareId.slice(1) }, { ...good, x: 1 }, { shareId: share.shareId }]) {
      expect((await call('/v1/vault/unlock', { headers: vaultHeaders(app), body })).status).toBe(400);
    }
  });
});

describe('unlock and touch follow the app’s current settings', () => {
  it('persistence switched to none after a share exists: unlock and touch refuse with 410 share_revoked and revoke it', async () => {
    for (const action of ['unlock', 'touch'] as const) {
      const { app, near } = await vaultSetup();
      const share = await createShare(app, near);
      const other = await createShare(app, near);
      await setSettings(app.id, { persistence: 'none' });
      const res = await act(app, share, action, 1);
      expect(res.status).toBe(410);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ code: 'share_revoked' });
      expect(body).not.toHaveProperty('ks');
      expect((await storedShare(share.shareId))!).toMatchObject({ counter: 0, revoked_at: expect.any(Number) });
      // For good: turning persistence back on doesn't bring the share back (the other one was never used, so it is).
      await setSettings(app.id, { persistence: 'session' });
      expect((await act(app, share, 'unlock', 1)).status).toBe(410);
      expect((await act(app, other, 'unlock', 1)).status).toBe(200);
    }
  });

  it('a session TTL lowered after creation caps the share at created_at + the new TTL', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const created = (await storedShare(share.shareId))!.created_at;
    expect(share.absExpiresAtMs).toBeGreaterThan(created + 11 * HOUR);
    await setSettings(app.id, { session_ttl_ms: 2 * HOUR, idle_ttl_ms: 2 * HOUR });
    const res = await act(app, share, 'unlock', 1);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ks: share.ks, counter: 1, absExpiresAtMs: created + 2 * HOUR });
    expect(body.idleUntilMs as number).toBeLessThanOrEqual(created + 2 * HOUR);
    expect((await storedShare(share.shareId))!).toMatchObject({ abs_expires_at: created + 2 * HOUR, idle_until: body.idleUntilMs });
    const touched = (await (await act(app, share, 'touch', 2)).json()) as Record<string, unknown>;
    expect(touched.idleUntilMs as number).toBeLessThanOrEqual(created + 2 * HOUR);
    // Raising the TTL again never lengthens the share.
    await setSettings(app.id, { session_ttl_ms: 20 * HOUR });
    expect((await (await act(app, share, 'unlock', 3)).json()) as Record<string, unknown>).toMatchObject({ absExpiresAtMs: created + 2 * HOUR });
  });

  it('a share already older than the lowered TTL gets 410 share_expired, its counter unused and its stored expiry lowered', async () => {
    for (const action of ['unlock', 'touch'] as const) {
      const { app, near } = await vaultSetup();
      const share = await createShare(app, near);
      const created = Date.now() - 3 * HOUR;
      await setShare(share.shareId, { created_at: created });
      await setSettings(app.id, { session_ttl_ms: 2 * HOUR, idle_ttl_ms: HOUR });
      const res = await act(app, share, action, 1);
      expect(res.status).toBe(410);
      expect(await res.json()).toMatchObject({ code: 'share_expired' });
      expect((await storedShare(share.shareId))!).toMatchObject({ counter: 0, abs_expires_at: created + 2 * HOUR, revoked_at: null });
    }
  });

  it('the counter update itself re-checks the settings (a change after the request’s first read still applies)', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const id = Uint8Array.from(share.shareId);
    await setSettings(app.id, { persistence: 'none' });
    expect(await advanceShare(env.DB, app.id, id, 1, Date.now(), { kind: 'slide', use: 'opened' })).toBeNull();
    await setSettings(app.id, { persistence: 'session' });
    const created = (await storedShare(share.shareId))!.created_at;
    await setSettings(app.id, { session_ttl_ms: HOUR, idle_ttl_ms: HOUR });
    expect(await advanceShare(env.DB, app.id, id, 1, created + HOUR, { kind: 'slide', use: 'opened' })).toBeNull();
    expect(await advanceShare(env.DB, app.id, id, 1, created + HOUR - 1, { kind: 'slide', use: 'opened' })).toMatchObject({ counter: 1, absExpiresAt: created + HOUR, idleUntil: created + HOUR });
    // revoke still works on a share whose app no longer keeps logins.
    await setSettings(app.id, { persistence: 'none' });
    expect(await advanceShare(env.DB, app.id, id, 2, Date.now(), { kind: 'revoke' })).toMatchObject({ counter: 2 });
  });

  it('revoke and revoke-all are not refused by the settings', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const device2 = await createShare(app, near);
    await setSettings(app.id, { persistence: 'none' });
    expect(await (await act(app, share, 'revoke-all', 1)).json()).toMatchObject({ revoked: 1 });
    expect(await (await act(app, share, 'revoke', 2)).json()).toMatchObject({ revoked: true });
    expect((await storedShare(device2.shareId))!.revoked_at).not.toBeNull();
  });
});

describe('D967: the default limits, 23 h 50 min after the sign-in at most and as long without use', () => {
  const DAY = DEFAULT_SESSION_TTL_MS;

  it('the defaults are the longest an app may choose (the API’s upper bound, inside migration 0003’s CHECKs), and the idle limit is the session’s', () => {
    expect(DEFAULT_SESSION_TTL_MS).toBe(SESSION_TTL_MAX_MS);
    expect(DEFAULT_IDLE_TTL_MS).toBe(DEFAULT_SESSION_TTL_MS);
    expect(DEFAULT_IDLE_TTL_MS).toBeGreaterThanOrEqual(IDLE_TTL_MIN_MS);
  });
  /** An app on the limits a new app gets (the fixture's insert names neither, so it starts on the columns' 12 h and 2 h). */
  const dayApp = async () => {
    const setup = await vaultSetup();
    await setSettings(setup.app.id, { session_ttl_ms: DEFAULT_SESSION_TTL_MS, idle_ttl_ms: DEFAULT_IDLE_TTL_MS });
    return setup;
  };
  /** The share as it stands `ago` after a sign-in nobody used since: made then, its ends as creation set them. */
  const aged = async (shareId: number[], ago: number, ttl = DAY, idle = DAY) => {
    const created = Date.now() - ago;
    await setShare(shareId, { created_at: created, abs_expires_at: created + ttl, idle_until: Math.min(created + idle, created + ttl) });
    return created;
  };

  it('a new share ends with its session, 23 h 50 min after the sign-in, and its idle limit is that same end', async () => {
    const { app, near } = await dayApp();
    const before = Date.now();
    // The vault asks the chain for a session of the app's length (login.ts), a little before the share is made.
    const share = await createShare(app, near, { expiresAtMs: before + DAY });
    expect(share.absExpiresAtMs).toBe(before + DAY);
    expect(share.idleUntilMs).toBe(share.absExpiresAtMs);
    expect(await storedShare(share.shareId)).toMatchObject({ abs_expires_at: before + DAY, idle_until: before + DAY });
    // Never past the on-chain session, whatever the app's limits: a session with 1 h left gives a share with 1 h left.
    const short = await createShare(app, near, { expiresAtMs: before + HOUR });
    expect([short.absExpiresAtMs, short.idleUntilMs]).toEqual([before + HOUR, before + HOUR]);
    // And never past 23 h 50 min from now, even for a session the chain would let run its full 24 h.
    const long = await createShare(app, near, { expiresAtMs: before + 24 * HOUR });
    expect(long.absExpiresAtMs).toBeLessThanOrEqual(Date.now() + DAY);
    expect(long.absExpiresAtMs).toBeLessThan(before + 24 * HOUR);
    expect(long.idleUntilMs).toBe(long.absExpiresAtMs);
  });

  it('a browser not used for 23 h still unlocks (under the old 2 h idle limit it would not), and the unlock gives it no more than its 23 h 50 min', async () => {
    const { app, near } = await dayApp();
    const share = await createShare(app, near);
    const created = await aged(share.shareId, 23 * HOUR);
    const res = await act(app, share, 'unlock', 1);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ks: share.ks, counter: 1, idleUntilMs: created + DAY, absExpiresAtMs: created + DAY });
    expect((await act(app, share, 'touch', 2)).status).toBe(200);
    expect(await storedShare(share.shareId)).toMatchObject({ counter: 2, idle_until: created + DAY, abs_expires_at: created + DAY });
    // The same 23 h without use on an app that keeps 12 h and 2 h: over, at its idle limit.
    const old = await vaultSetup();
    const stale = await createShare(old.app, old.near);
    await aged(stale.shareId, 3 * HOUR, 12 * HOUR, 2 * HOUR);
    const refused = await act(old.app, stale, 'unlock', 1);
    expect(refused.status).toBe(410);
    expect(await refused.json()).toMatchObject({ code: 'share_expired' });
  });

  it('it is over 23 h 50 min after the sign-in, used or not: 410 share_expired for unlock and touch, the counter unused', async () => {
    const { app, near } = await dayApp();
    const unused = await createShare(app, near);
    await aged(unused.shareId, DAY + 1);
    // Used all along (an idle limit a touch would have kept sliding can only be the end itself).
    const used = await createShare(app, near);
    const created = await aged(used.shareId, DAY + 1);
    await setShare(used.shareId, { counter: 40, idle_until: created + DAY });
    for (const [share, counter] of [[unused, 1], [used, 41]] as const) {
      for (const action of ['unlock', 'touch'] as const) {
        const res = await act(app, share, action, counter);
        expect(res.status).toBe(410);
        expect(await res.json()).toMatchObject({ code: 'share_expired' });
      }
      expect((await storedShare(share.shareId))!.counter).toBe(counter - 1);
    }
  });

  it('the exact ends: live one millisecond before 23 h 50 min, over at it; the idle limit and the absolute end are the same moment', async () => {
    const { app, near } = await dayApp();
    const share = await createShare(app, near);
    const created = Date.now();
    await setShare(share.shareId, { created_at: created, abs_expires_at: created + DAY, idle_until: created + DAY });
    const id = Uint8Array.from(share.shareId);
    // Slides are capped by the end, so a use at any moment leaves idle_until at created + 23 h 50 min.
    expect(await advanceShare(env.DB, app.id, id, 1, created + 12 * HOUR, { kind: 'slide', use: 'opened' })).toEqual({ counter: 1, idleUntil: created + DAY, absExpiresAt: created + DAY });
    expect(await advanceShare(env.DB, app.id, id, 2, created + DAY - 1, { kind: 'slide', use: 'opened' })).toEqual({ counter: 2, idleUntil: created + DAY, absExpiresAt: created + DAY });
    expect(await advanceShare(env.DB, app.id, id, 3, created + DAY, { kind: 'slide', use: 'opened' })).toBeNull();
    expect(await advanceShare(env.DB, app.id, id, 3, created + DAY + 1, { kind: 'slide', use: 'opened' })).toBeNull();
    expect((await storedShare(share.shareId))!.counter).toBe(2);
  });

  it('a sign-out ends it at once, with most of its day left: revoke, then 410 share_revoked for unlock and touch; revoke-all from a new sign-in ends the user’s other browsers too', async () => {
    const { app, near } = await dayApp();
    const share = await createShare(app, near, { expiresAtMs: Date.now() + DAY });
    expect((await act(app, share, 'unlock', 1)).status).toBe(200);
    expect((await storedShare(share.shareId))!.idle_until).toBeGreaterThan(Date.now() + 23 * HOUR);
    expect((await act(app, share, 'revoke', 2)).status).toBe(200);
    for (const action of ['unlock', 'touch'] as const) {
      const again = await act(app, share, action, 3);
      expect(again.status).toBe(410);
      expect(await again.json()).toMatchObject({ code: 'share_revoked' });
    }
    // Another browser of the same user, signed in 20 h ago and idle since, is ended by a new sign-in's revoke-all.
    const other = await createShare(app, near);
    await aged(other.shareId, 20 * HOUR);
    const fresh = await createShare(app, near);
    const all = await act(app, fresh, 'revoke-all', 1);
    expect(all.status).toBe(200);
    expect(await all.json()).toMatchObject({ revoked: 1 });
    const ended = await act(app, other, 'unlock', 1);
    expect(ended.status).toBe(410);
    expect(await ended.json()).toMatchObject({ code: 'share_revoked' });
  });

  it('an app that sets its own limits keeps them: a 30 min idle limit inside the day ends an unused browser after 30 min, and each use slides it by 30 min', async () => {
    const { app, near } = await dayApp();
    await setSettings(app.id, { idle_ttl_ms: 30 * MIN });
    const share = await createShare(app, near, { expiresAtMs: Date.now() + DAY });
    expect(share.absExpiresAtMs).toBeGreaterThan(Date.now() + 23 * HOUR);
    expect(share.idleUntilMs).toBeLessThanOrEqual(Date.now() + 30 * MIN);
    const res = await act(app, share, 'unlock', 1);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { idleUntilMs: number; absExpiresAtMs: number };
    expect(body.idleUntilMs).toBeGreaterThan(Date.now() + 29 * MIN);
    expect(body.idleUntilMs).toBeLessThanOrEqual(Date.now() + 30 * MIN);
    expect(body.absExpiresAtMs).toBe(share.absExpiresAtMs);
    // Not used for 31 minutes: over at its idle limit, with more than 23 h of its day left.
    await setShare(share.shareId, { idle_until: Date.now() - MIN });
    const idle = await act(app, share, 'unlock', 2);
    expect(idle.status).toBe(410);
    expect(await idle.json()).toMatchObject({ code: 'share_expired' });
    // An app that sets a 2 h session keeps that too (no share of it outlives 2 h).
    await setSettings(app.id, { session_ttl_ms: 2 * HOUR });
    const two = await createShare(app, near, { expiresAtMs: Date.now() + 2 * HOUR });
    expect(two.absExpiresAtMs).toBeLessThanOrEqual(Date.now() + 2 * HOUR);
  });
});

describe('D971: a share’s last use is stored, and a quiet tab’s wake is nobody’s use (migration 0038)', () => {
  const times = async (shareId: number[]) => {
    const row = (await storedShare(shareId))!;
    return { opened: row.last_opened_at, approved: row.last_approved_at, idle: row.idle_until, counter: row.counter };
  };
  /** The share as it stands `ago` after a sign-in nobody used since, on an app with a 12 h session and a 6 h idle limit. */
  const aged = async (ago: number) => {
    const { app, near } = await vaultSetup();
    await setSettings(app.id, { session_ttl_ms: 12 * HOUR, idle_ttl_ms: 6 * HOUR });
    const share = await createShare(app, near);
    const created = Date.now() - ago;
    await setShare(share.shareId, { created_at: created, abs_expires_at: created + 12 * HOUR, idle_until: created + 6 * HOUR, last_opened_at: created, last_approved_at: created });
    return { app, share, created };
  };

  it('a sign-in starts both times at the share’s creation, on the API’s clock', async () => {
    const { app, near } = await vaultSetup();
    const before = Date.now();
    const share = await createShare(app, near);
    const row = (await storedShare(share.shareId))!;
    expect(row.created_at).toBeGreaterThanOrEqual(before);
    expect(row.created_at).toBeLessThanOrEqual(Date.now());
    expect([row.last_opened_at, row.last_approved_at]).toEqual([row.created_at, row.created_at]);
  });

  it('a page load’s unlock is an opening: it writes last_opened_at and slides the idle limit, and leaves last_approved_at alone', async () => {
    const { app, share, created } = await aged(HOUR);
    const before = Date.now();
    expect((await act(app, share, 'unlock', 1)).status).toBe(200);
    const t = await times(share.shareId);
    expect(t.opened!).toBeGreaterThanOrEqual(before);
    expect(t.opened!).toBeLessThanOrEqual(Date.now());
    expect(t.approved).toBe(created);
    expect(t.idle).toBe(t.opened! + 6 * HOUR);
  });

  it('an approval’s touch is a person’s press: it writes last_approved_at and slides the idle limit, and leaves last_opened_at alone', async () => {
    const { app, share, created } = await aged(HOUR);
    const before = Date.now();
    expect((await act(app, share, 'touch', 1)).status).toBe(200);
    const t = await times(share.shareId);
    expect(t.approved!).toBeGreaterThanOrEqual(before);
    expect(t.approved!).toBeLessThanOrEqual(Date.now());
    expect(t.opened).toBe(created);
    expect(t.idle).toBe(t.approved! + 6 * HOUR);
  });

  it('a wake answers as an unlock does (K_s, the counter, the ends) and leaves the idle limit and both times exactly as they were', async () => {
    const { app, share, created } = await aged(3 * HOUR);
    const res = await act(app, share, 'wake', 1);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['absExpiresAtMs', 'counter', 'idleUntilMs', 'ks', 'requestId', 'timings']);
    expect(body).toMatchObject({ ks: share.ks, counter: 1, idleUntilMs: created + 6 * HOUR, absExpiresAtMs: created + 12 * HOUR });
    expect(await times(share.shareId)).toEqual({ opened: created, approved: created, idle: created + 6 * HOUR, counter: 1 });
    // As many wakes as a page likes: nothing moves but the counter.
    expect((await act(app, share, 'wake', 2)).status).toBe(200);
    expect(await times(share.shareId)).toEqual({ opened: created, approved: created, idle: created + 6 * HOUR, counter: 2 });
    // It is one unlock in the app's usage, like a page load's.
    expect(usageOf(app.id).filter((e) => e.endpoint === 'unlock')).toHaveLength(2);
  });

  it('a wake is refused once the idle limit, counted from the last opening or approval, has passed: 410 share_expired, however often the tab was woken before', async () => {
    const { app, share, created } = await aged(6 * HOUR - 60_000);
    expect((await act(app, share, 'wake', 1)).status).toBe(200);
    await setShare(share.shareId, { created_at: created - 2 * 60_000, idle_until: created - 2 * 60_000 + 6 * HOUR, last_opened_at: created - 2 * 60_000, last_approved_at: created - 2 * 60_000 });
    const res = await act(app, share, 'wake', 2);
    expect(res.status).toBe(410);
    expect(((await res.json()) as { code: string }).code).toBe('share_expired');
    expect((await storedShare(share.shareId))!.counter).toBe(1);
  });

  it('a wake follows the app’s settings as an unlock does: the session length caps it, a "none" app revokes it, and it re-wraps under a new KEK', async () => {
    const { app, share, created } = await aged(HOUR);
    await setSettings(app.id, { session_ttl_ms: 2 * HOUR, idle_ttl_ms: 2 * HOUR });
    expect(await (await act(app, share, 'wake', 1)).json()).toMatchObject({ absExpiresAtMs: created + 2 * HOUR, idleUntilMs: created + 6 * HOUR });
    // The stored end is lowered; the idle limit is not slid, so it now ends with the share.
    expect((await storedShare(share.shareId))!.abs_expires_at).toBe(created + 2 * HOUR);
    await setSettings(app.id, { persistence: 'none' });
    const res = await act(app, share, 'wake', 2);
    expect(res.status).toBe(410);
    expect(((await res.json()) as { code: string }).code).toBe('share_revoked');
    expect((await storedShare(share.shareId))!.revoked_at).not.toBeNull();
  });

  it('`wake` is signed: the flag on a request signed as an unlock, or a wake’s signature without the flag, is 401; anything but `true`, or the flag on another action, is 400', async () => {
    const { app, share } = await aged(HOUR);
    const send = (path: string, body: Record<string, unknown>) => call(path, { headers: vaultHeaders(app), body });
    const unlockBody = await actionBody(share, app.id, 'unlock', 1);
    const wakeBody = await actionBody(share, app.id, 'wake', 1);
    expect((await send('/v1/vault/unlock', { ...unlockBody, wake: true })).status).toBe(401);
    const { wake: _wake, ...stripped } = wakeBody;
    expect((await send('/v1/vault/unlock', stripped)).status).toBe(401);
    for (const bad of [false, 1, 'true', null]) expect((await send('/v1/vault/unlock', { ...wakeBody, wake: bad })).status).toBe(400);
    for (const path of ['/v1/vault/touch', '/v1/vault/revoke', '/v1/vault/revoke-all']) expect((await send(path, { ...wakeBody })).status).toBe(400);
    // Nothing above moved the share.
    expect((await storedShare(share.shareId))!.counter).toBe(0);
    expect((await send('/v1/vault/unlock', wakeBody)).status).toBe(200);
  });

  it('advanceShare: a slide names its use and writes that one time; a wake and a revoke write none', async () => {
    const { app, share, created } = await aged(HOUR);
    const id = Uint8Array.from(share.shareId);
    const at = created + HOUR;
    expect(await advanceShare(env.DB, app.id, id, 1, at, { kind: 'wake' })).toEqual({ counter: 1, idleUntil: created + 6 * HOUR, absExpiresAt: created + 12 * HOUR });
    expect(await times(share.shareId)).toMatchObject({ opened: created, approved: created });
    expect(await advanceShare(env.DB, app.id, id, 2, at + 1, { kind: 'slide', use: 'opened' })).toMatchObject({ idleUntil: at + 1 + 6 * HOUR });
    expect(await times(share.shareId)).toMatchObject({ opened: at + 1, approved: created });
    expect(await advanceShare(env.DB, app.id, id, 3, at + 2, { kind: 'slide', use: 'approved' })).toMatchObject({ idleUntil: at + 2 + 6 * HOUR });
    expect(await times(share.shareId)).toMatchObject({ opened: at + 1, approved: at + 2 });
    expect(await advanceShare(env.DB, app.id, id, 4, at + 3, { kind: 'revoke' })).toMatchObject({ counter: 4 });
    expect(await times(share.shareId)).toMatchObject({ opened: at + 1, approved: at + 2 });
  });

  it('a share-status read writes nothing', async () => {
    const { app, share, created } = await aged(HOUR);
    const res = await call('/v1/vault/share-status', { headers: vaultHeaders(app), body: { shareId: share.shareId } });
    expect(await res.json()).toMatchObject({ share: 'live' });
    expect(await times(share.shareId)).toEqual({ opened: created, approved: created, idle: created + 6 * HOUR, counter: 0 });
  });
});

describe('POST /v1/vault/touch', () => {
  it('slides idle_until without returning K_s', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    await setShare(share.shareId, { idle_until: Date.now() + MIN });
    const res = await act(app, share, 'touch', 1);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['counter', 'idleUntilMs', 'requestId']);
    expect(body.counter).toBe(1);
    expect(body.idleUntilMs as number).toBeGreaterThan(Date.now() + 2 * HOUR - 5000);
    // Only unlocks are captured among the share actions.
    expect(usageOf(app.id).filter((e) => e.endpoint === 'unlock')).toEqual([]);
    // Touch works without any KEK (it never reads K_s).
    expect((await act(app, share, 'touch', 2, { env: { VAULT_KEK: undefined } })).status).toBe(200);
  });
});

describe('POST /v1/vault/revoke and /revoke-all', () => {
  it('revoke ends the share: later requests get 410 share_revoked', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const res = await act(app, share, 'revoke', 1);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ revoked: true });
    for (const action of ['unlock', 'touch', 'revoke'] as const) {
      const again = await act(app, share, action, 2);
      expect(again.status).toBe(410);
      expect(await again.json()).toMatchObject({ code: 'share_revoked' });
    }
  });

  it('revoke-all, within 5 min of the share’s creation, revokes the user’s other live shares in this app only', async () => {
    const { app, near } = await vaultSetup();
    const other = await seedApp({ scope: app.scope });
    const mine = await createShare(app, near);
    const device2 = await createShare(app, near);
    const device3 = await createShare(app, near);
    const alreadyRevoked = await createShare(app, near);
    await setShare(alreadyRevoked.shareId, { revoked_at: Date.now() - 1 });
    const someoneElse = await createShare(app, near, { sub: 'another-user' });
    const otherApp = await createShare(other, near);
    const res = await act(app, mine, 'revoke-all', 1);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ revoked: 2 });
    for (const s of [device2, device3]) expect((await act(app, s, 'unlock', 1)).status).toBe(410);
    expect((await act(app, mine, 'unlock', 2)).status).toBe(200);
    expect((await act(app, someoneElse, 'unlock', 1)).status).toBe(200);
    expect((await act(other, otherApp, 'unlock', 1)).status).toBe(200);
  });

  it('revoke-all is one transaction: if the counter move fails, no other share is revoked and the counter stays', async () => {
    const { app, near } = await vaultSetup();
    const mine = await createShare(app, near);
    const device2 = await createShare(app, near);
    // A D1 whose batch fails on its second statement (the counter move), after the revoke in the same batch ran.
    const failing = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === 'prepare') {
          return (query: string) => target.prepare(/^\s*UPDATE vault_shares SET counter = \?3\b/u.test(query) ? query.replace('UPDATE vault_shares', 'UPDATE no_such_table') : query);
        }
        const value = Reflect.get(target, prop, receiver) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const res = await act(app, mine, 'revoke-all', 1, { env: { DB: failing } });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'config_unavailable' });
    expect((await storedShare(mine.shareId))!.counter).toBe(0);
    expect((await storedShare(device2.shareId))!.revoked_at).toBeNull();
    // The retry with the same counter then works.
    expect(await (await act(app, mine, 'revoke-all', 1)).json()).toMatchObject({ revoked: 1 });
  });

  it('a replayed revoke-all revokes nothing (shares made after the first one stay live)', async () => {
    const { app, near } = await vaultSetup();
    const mine = await createShare(app, near);
    await createShare(app, near);
    const body = await actionBody(mine, app.id, 'revoke-all', 1);
    expect(await (await call('/v1/vault/revoke-all', { headers: vaultHeaders(app), body })).json()).toMatchObject({ revoked: 1 });
    const later = await createShare(app, near);
    const replay = await call('/v1/vault/revoke-all', { headers: vaultHeaders(app), body });
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({ code: 'bad_counter', expected: 2 });
    expect((await storedShare(later.shareId))!.revoked_at).toBeNull();
  });

  it('403 share_not_fresh for a share older than 5 min, without consuming the counter', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const device2 = await createShare(app, near);
    await setShare(share.shareId, { created_at: Date.now() - REVOKE_ALL_FRESH_MS });
    const res = await act(app, share, 'revoke-all', 1);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'share_not_fresh' });
    expect((await storedShare(share.shareId))!.counter).toBe(0);
    expect((await act(app, device2, 'unlock', 1)).status).toBe(200);
  });
});

describe('vault logging', () => {
  it('never logs K_s, signatures, share ciphertexts or session keys', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')));
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const unlockBody = await actionBody(share, app.id, 'unlock', 1);
    await call('/v1/vault/unlock', { headers: vaultHeaders(app), body: unlockBody });
    await act(app, share, 'unlock', 1);
    // Read before the revoke: a revoked share's row holds no wrapped key any more (D1008).
    const enc = (await storedShare(share.shareId))!.share_enc;
    expect(enc.length).toBeGreaterThan(0);
    await act(app, share, 'revoke', 2);
    expect((await storedShare(share.shareId))!.share_enc).toEqual([]);
    const text = lines.join('\n');
    expect(lines.length).toBeGreaterThan(0);
    const forms = (b: number[]) => [JSON.stringify(b).slice(1, -1), hex(Uint8Array.from(b)), btoa(String.fromCharCode(...b))];
    for (const secret of [share.ks, unlockBody.signature as number[], enc, share.spk, share.shareId]) for (const form of forms(secret)) expect(text).not.toContain(form);
  });
});

describe('vault message signatures', () => {
  it('a signature over the create-share message never verifies as an unlock', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const createSig = await signVault(share.spk, app.id, NO_SHARE_ID, 0, createSharePayload(ORIGIN));
    const res = await call('/v1/vault/unlock', { headers: vaultHeaders(app), body: { shareId: share.shareId, counter: 1, signature: createSig } });
    expect(res.status).toBe(401);
  });
});

// ---- the unlock's reads (2026-12-09, D78's dated line: cut 12 of the sign-in speed work) ----

// Never retried: each test is a rule about what a refused request may reach, or an order of judgement.
describe('share actions: the share row and the settings row are read side by side, after every limit, and judged in the old order', { retry: 0 }, () => {
  const SHARE = 'FROM vault_shares WHERE share_id';
  const SETTINGS = 'SELECT a.persistence';
  const count = (sql: readonly string[], part: string) => sql.filter((q) => q.includes(part)).length;
  const d1Down = () => {
    throw new Error('D1_ERROR: Network connection lost.');
  };
  const code = async (res: Response) => [res.status, ((await res.json()) as { code?: string }).code];

  it('unlock, a wake and touch ask for the settings row while the share row is still out; the answers are as before', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    let counter = 0;
    for (const action of ['unlock', 'wake', 'touch'] as const) {
      let settingsFirst = false;
      // The share statement is held until the settings statement has been sent (or 3 s): one after the other, it never would be.
      const { db, sql } = watchedD1(async (q, sent) => {
        if (q.includes(SHARE)) settingsFirst = await until(() => count(sent, SETTINGS) > 0);
      });
      const res = await act(app, share, action, ++counter, { env: { DB: db } });
      expect([action, res.status, settingsFirst]).toEqual([action, 200, true]);
      expect([count(sql, SHARE), count(sql, SETTINGS)]).toEqual([1, 1]);
      const json = (await res.json()) as Record<string, unknown>;
      if (action === 'touch') expect(json).toMatchObject({ counter, idleUntilMs: expect.any(Number) });
      else expect(json).toMatchObject({ ks: share.ks, counter });
    }
    expect((await storedShare(share.shareId))!.counter).toBe(3);
  });

  it('revoke and revoke-all read no settings row, as before', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const all = watchedD1();
    expect((await act(app, share, 'revoke-all', 1, { env: { DB: all.db } })).status).toBe(200);
    const one = watchedD1();
    expect((await act(app, share, 'revoke', 2, { env: { DB: one.db } })).status).toBe(200);
    expect([count(all.sql, SETTINGS), count(one.sql, SETTINGS)]).toEqual([0, 0]);
  });

  it('a request a limit refuses reads neither row: the IP limit, the app’s quota, the share’s limit, each 429 as before', async () => {
    await minuteHeadroom();
    const plan = `p${uid()}`;
    await seedPlan(plan, 1, 1000, 1000);
    const { app, near } = await vaultSetup({ plan });
    const share = await createShare(app, near);
    const no: RateLimit = { limit: async () => ({ success: false }) };
    const refused = async (bindings: Partial<typeof env>, error: string) => {
      const { db, sql } = watchedD1();
      const res = await act(app, share, 'unlock', 1, { env: { ...bindings, DB: db } });
      expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([429, error]);
      expect([count(sql, SHARE), count(sql, SETTINGS)]).toEqual([0, 0]);
    };
    await refused({ VAULT_IP_LIMIT: no }, 'Rate limit exceeded (per IP per minute)');
    await refused({ VAULT_SHARE_LIMIT: no }, 'Rate limit exceeded (share per minute)');
    // The app's vault quota (10 × the plan's 1 a minute): the share's creation used one and the request the share's
    // limit refused another (that limit is asked after the app's), so 8 are left.
    for (let i = 0; i < VAULT_APP_MINUTE_FACTOR - 2; i++) expect((await call('/v1/vault/touch', { headers: vaultHeaders(app), body: {} })).status).toBe(400);
    await refused({}, 'Rate limit exceeded (app per minute)');
    expect((await storedShare(share.shareId))!).toMatchObject({ counter: 0, revoked_at: null });
  });

  it('an unknown share is 404 unknown_share whatever the settings read does (it was never read for one before); another app’s share the same', async () => {
    const { app, near } = await vaultSetup();
    const other = await seedApp({ scope: app.scope });
    const share = await createShare(other, near);
    // The settings statement fails: the share's "no" still comes first, and nothing is left unhandled.
    const { db, sql } = watchedD1((q) => {
      if (q.includes(SETTINGS)) d1Down();
    });
    expect(await code(await act(app, share, 'unlock', 1, { env: { DB: db } }))).toEqual([404, 'unknown_share']);
    expect(count(sql, SHARE)).toBe(1);
    // The settings statement slow: the 404 doesn't wait for it.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const slow = watchedD1(async (q) => {
      if (q.includes(SETTINGS)) await gate;
    });
    const exec = createExecutionContext();
    const res = await Promise.race([
      call('/v1/vault/unlock', { headers: vaultHeaders(app), body: await actionBody(share, app.id, 'unlock', 1), env: { DB: slow.db }, exec }),
      new Promise<null>((r) => setTimeout(() => r(null), 3000)),
    ]);
    expect(res && (await code(res))).toEqual([404, 'unknown_share']);
    release();
    await waitOnExecutionContext(exec);
    expect((await storedShare(share.shareId))!).toMatchObject({ counter: 0, revoked_at: null });
  });

  it('a share made for an origin since removed is revoked and answered 410 before the settings count, even when their read fails', async () => {
    const extra = `https://${uid()}.example.com`;
    const { app, near } = await vaultSetup({ origins: [ORIGIN, extra] });
    const share = await createShare(app, near, { parent: extra });
    await env.DB.prepare('DELETE FROM app_origins WHERE app_id = ?1 AND origin = ?2').bind(app.id, extra).run();
    forgetCachedApps();
    const { db } = watchedD1((q) => {
      if (q.includes(SETTINGS)) d1Down();
    });
    expect(await code(await act(app, share, 'unlock', 1, { env: { DB: db } }))).toEqual([410, 'share_revoked']);
    expect((await storedShare(share.shareId))!.revoked_at).not.toBeNull();
  });

  it('a share that exists: a settings read that fails is 503 config_unavailable and moves nothing; so is a share read that fails; persistence "none" still revokes', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    for (const part of [SETTINGS, SHARE]) {
      const { db } = watchedD1((q) => {
        if (q.includes(part)) d1Down();
      });
      expect(await code(await act(app, share, 'unlock', 1, { env: { DB: db } }))).toEqual([503, 'config_unavailable']);
    }
    expect((await storedShare(share.shareId))!).toMatchObject({ counter: 0, revoked_at: null });
    await setSettings(app.id, { persistence: 'none' });
    expect(await code(await act(app, share, 'unlock', 1))).toEqual([410, 'share_revoked']);
    expect((await storedShare(share.shareId))!.revoked_at).not.toBeNull();
  });

  it('a settings statement that throws as it is made (not as a rejection) is a failed read like any other: 404 for an unknown share, 503 for one that exists, never a 500', async () => {
    const { app, near } = await vaultSetup();
    const other = await seedApp({ scope: app.scope });
    const theirs = await createShare(other, near);
    const share = await createShare(app, near);
    let thrown = 0;
    const db = new Proxy(env.DB, {
      get(t, k) {
        if (k === 'prepare')
          return (q: string) => {
            if (q.includes(SETTINGS)) {
              thrown += 1;
              throw new TypeError('prepare failed');
            }
            return t.prepare(q);
          };
        const v = Reflect.get(t, k) as unknown;
        return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v;
      },
    }) as D1Database;
    expect(await code(await act(app, theirs, 'unlock', 1, { env: { DB: db } }))).toEqual([404, 'unknown_share']);
    expect(await code(await act(app, share, 'unlock', 1, { env: { DB: db } }))).toEqual([503, 'config_unavailable']);
    expect(await code(await act(app, share, 'touch', 1, { env: { DB: db } }))).toEqual([503, 'config_unavailable']);
    expect(thrown).toBe(3);
    expect((await storedShare(share.shareId))!).toMatchObject({ counter: 0, revoked_at: null });
    expect((await act(app, share, 'unlock', 1)).status).toBe(200);
  });

  it('the request log times each limit and each row; the laps `app`, `limits`, `share`, `advance` are still there', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    const out = vi.spyOn(console, 'log');
    expect((await act(app, share, 'unlock', 1)).status).toBe(200);
    const line = out.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>).find((l) => l.event === 'request' && l.endpoint === '/v1/vault/unlock');
    expect(Object.keys(line!.phases as object)).toEqual(expect.arrayContaining(['app', 'limits', 'ipLimit', 'appLimit', 'shareLimit', 'share', 'shareRow', 'settingsRow', 'advance']));
  });
});
