// D1008: the API's followers of the 7-day session (D999, D1004), with the env's switch on (`LONG_SESSIONS = "on"`,
// manifest `longSessions.enabled`) and off. What must hold:
//   - a share's row outlives the longest session the API accepts whichever way the switch stands: a signed-out
//     session stays refused (no second share, no identity token) for its WHOLE life, 7 days included, and also after
//     the switch is turned off again;
//   - an app's session length may be up to 7 days less 10 minutes only with the switch on; a longer stored length is
//     served as 23 h 50 min with it off;
//   - an auto-approve consent ends within its policy's `maxConsentMs` (at most 23 h 50 min) however long the session.
// Each test moves its own clock (a shift over Date.now); none depends on where in a minute, hour or day it runs.
import { consentRegisterPayload } from '@hana-id/core/home';
import { MAX_CONSENT_MS, policyId as computePolicyId } from '@hana-id/core/policy';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fromHex } from '../src/bytes.ts';
import worker from '../src/index.ts';
import { ConsoleRpc } from '../src/rpc/console.ts';
import { AdminRpc } from '../src/rpc/admin.ts';
import { LONG_MAX_SESSION_MS, MAX_SESSION_MS, SESSION_TOO_LONG_ERROR } from '../src/validate.ts';
import { CONSENT_CLOCK_SLACK_MS, CONSENT_TOO_LONG_ERROR } from '../src/vault/consents.ts';
import { SHARE_TOMBSTONE_MS, pruneShares } from '../src/vault/cron.ts';
import { clearKekCache } from '../src/vault/kek.ts';
import { LONG_SESSION_TTL_MAX_MS, SESSION_TTL_MAX_MS, SESSION_TTL_MIN_MS, effectiveSettings, getSettingsRow } from '../src/vault/settings.ts';
import { ORIGIN, type SeededApp, call, chain } from './helpers.ts';
import { mint } from './identity-helpers.ts';
import { hana, member, orgApp } from './rpc-helpers.ts';
import { HOUR, VAULT, act, autoApprovePolicy, createShare, createShareBody, setSettings, signVault, spentSession, storedShare, vaultHeaders, vaultSetup } from './vault-helpers.ts';

afterEach(() => {
  vi.restoreAllMocks();
  clearKekCache();
});

const MIN = 60_000;
const DAY = 24 * HOUR;
const ON = { LONG_SESSIONS: 'on' } as Partial<typeof env>;
const OFF = {} as Partial<typeof env>;

/** The test's own clock: the real one plus a shift the test moves. */
function shiftedClock(): { move: (toMs: number) => void; real: () => number } {
  const real = Date.now.bind(Date);
  let shift = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => real() + shift);
  return { move: (toMs) => (shift = toMs - real()), real };
}

const codeOf = async (res: Response): Promise<{ status: number; code?: string; reason?: string; error?: string }> => {
  const b = (await res.json()) as { code?: string; reason?: string; error?: string };
  return { status: res.status, code: b.code, ...(b.reason === undefined ? {} : { reason: b.reason }) };
};

describe('D1008: the tombstone is 7 days in every env, so a signed-out session stays refused for its whole life', () => {
  it('the figures', () => {
    expect([MAX_SESSION_MS, LONG_MAX_SESSION_MS, SHARE_TOMBSTONE_MS]).toEqual([DAY, 7 * DAY, 7 * DAY]);
    expect([SESSION_TTL_MAX_MS, LONG_SESSION_TTL_MAX_MS]).toEqual([DAY - 10 * MIN, 7 * DAY - 10 * MIN]);
    expect(MAX_CONSENT_MS).toBe(DAY - 10 * MIN);
  });

  it('switch on: a 7-day session gets its share at once; signed out, the row refuses a second share and the identity token on every day of the 7, and goes only after the session is dead', { retry: 0 }, async () => {
    const { app, near } = await vaultSetup();
    await setSettings(app.id, { session_ttl_ms: LONG_SESSION_TTL_MAX_MS, idle_ttl_ms: LONG_SESSION_TTL_MAX_MS });
    const clock = shiftedClock();
    const opened = Date.now();
    // The latest end the API itself opens with the switch on: 7 days less its one-minute margin.
    const expiresAtMs = opened + LONG_MAX_SESSION_MS - MIN;
    const spk = spentSession(near, app.scope, { expiresAtMs });
    const body = await createShareBody(spk, app.id);
    const create = (e: Partial<typeof env>) => call('/v1/vault/shares', { headers: vaultHeaders(app), body, env: e });

    // Off, the same session is refused outright (as D1004 built it); nothing is stored.
    expect(await codeOf(await create(OFF))).toEqual({ status: 403, code: 'session_too_long' });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM vault_shares WHERE session_pk = ?1').bind(new Uint8Array(spk)).first<{ n: number }>())?.n).toBe(0);

    const made = await create(ON);
    expect(made.status).toBe(201);
    const share = (await made.json()) as { shareId: number[]; absExpiresAtMs: number; idleUntilMs: number };
    const row = (await storedShare(share.shareId))!;
    // The share ends with the app's session length (7 days less 10 minutes from now), inside the chain session.
    expect(share.absExpiresAtMs).toBe(row.created_at + LONG_SESSION_TTL_MAX_MS);
    expect(share.absExpiresAtMs).toBeLessThanOrEqual(expiresAtMs);
    // The row outlives the session it was made for.
    expect(row.created_at + SHARE_TOMBSTONE_MS).toBeGreaterThanOrEqual(expiresAtMs);

    // The user signs out on day 0.
    expect((await act(app, { spk, shareId: share.shareId }, 'revoke', 1, { env: ON })).status).toBe(200);
    expect((await storedShare(share.shareId))!.revoked_at).not.toBeNull();

    // Every day of the session's life, and its last millisecond: the hourly prune leaves the row, a second share is
    // refused, the share does not unlock, and no identity token is minted for the signed-out key. With the switch on
    // and with it turned off again.
    for (const at of [opened + HOUR, opened + DAY + MIN, opened + 2 * DAY, opened + 4 * DAY, opened + 6 * DAY, expiresAtMs - MIN]) {
      clock.move(at);
      await pruneShares(env.DB, Date.now());
      expect(await storedShare(share.shareId), `day ${(at - opened) / DAY}`).not.toBeNull();
      expect(await codeOf(await create(ON)), `day ${(at - opened) / DAY}`).toEqual({ status: 409, code: 'share_exists' });
      const off = await codeOf(await create(OFF));
      // Off: `session_too_long` while more than 24 hours remain, the row's own refusal after. Never a share.
      expect(off, `day ${(at - opened) / DAY}`).toEqual(expiresAtMs - at > MAX_SESSION_MS ? { status: 403, code: 'session_too_long' } : { status: 409, code: 'share_exists' });
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM vault_shares WHERE session_pk = ?1').bind(new Uint8Array(spk)).first<{ n: number }>())?.n).toBe(1);
    }
    // The identity token and the share itself, on the first and the last day (their own windows are per key and hour).
    for (const at of [opened + 2 * HOUR, expiresAtMs - 2 * MIN]) {
      clock.move(at);
      expect(await codeOf(await mint(app, spk, { env: ON })), String(at - opened)).toEqual({ status: 410, code: 'session_ended', reason: 'share_revoked' });
      expect((await act(app, { spk, shareId: share.shareId }, 'unlock', 2, { env: ON })).status, String(at - opened)).toBe(410);
    }
    // At the session's last millisecond and at its end, the prune still leaves the row (its own `now`, no clock read).
    for (const at of [expiresAtMs - 1, expiresAtMs, row.created_at + SHARE_TOMBSTONE_MS]) {
      await pruneShares(env.DB, at);
      expect(await storedShare(share.shareId), String(at - opened)).not.toBeNull();
    }
    // Once the session is dead on chain the row may go, and nothing can be made for the key any more.
    clock.move(row.created_at + SHARE_TOMBSTONE_MS + 1);
    expect(Date.now()).toBeGreaterThan(expiresAtMs);
    await pruneShares(env.DB, Date.now());
    expect(await storedShare(share.shareId)).toBeNull();
    expect(await codeOf(await create(ON))).toEqual({ status: 404, code: 'unknown_session' });
  });

  it('a share that merely ran out (the app’s length shorter than the session) keeps its row for the session’s whole life too', { retry: 0 }, async () => {
    const { app, near } = await vaultSetup();
    await setSettings(app.id, { session_ttl_ms: SESSION_TTL_MIN_MS, idle_ttl_ms: SESSION_TTL_MIN_MS });
    const clock = shiftedClock();
    const opened = Date.now();
    const expiresAtMs = opened + LONG_MAX_SESSION_MS - MIN;
    const spk = spentSession(near, app.scope, { expiresAtMs });
    const body = await createShareBody(spk, app.id);
    const create = () => call('/v1/vault/shares', { headers: vaultHeaders(app), body, env: ON });
    const made = await create();
    expect(made.status).toBe(201);
    const { shareId, absExpiresAtMs } = (await made.json()) as { shareId: number[]; absExpiresAtMs: number };
    expect(absExpiresAtMs - opened).toBeLessThan(HOUR + MIN);
    // An hour later the share is over; the chain session has almost 7 days left. Under the 24-hour tombstone the row
    // went a day after its creation and the key could make a share again: with 7 days it cannot.
    for (const at of [opened + 2 * HOUR, opened + DAY + HOUR, opened + 3 * DAY, expiresAtMs - MIN]) {
      clock.move(at);
      await pruneShares(env.DB, Date.now());
      expect(await storedShare(shareId), String(at - opened)).not.toBeNull();
      expect(await codeOf(await create()), String(at - opened)).toEqual({ status: 409, code: 'share_exists' });
    }
  });

  it('the identity token: a session with more than 24 hours to run is taken only with the switch on', async () => {
    const { app, near } = await vaultSetup();
    await setSettings(app.id, { persistence: 'none' });
    for (const ahead of [MAX_SESSION_MS + MIN, 3 * DAY, LONG_MAX_SESSION_MS - MIN]) {
      const spk = spentSession(near, app.scope, { expiresAtMs: Date.now() + ahead });
      const off = await mint(app, spk);
      expect({ status: off.status, ...((await off.json()) as { code?: string; error?: string }) }, String(ahead)).toMatchObject({ status: 403, code: 'session_too_long', error: SESSION_TOO_LONG_ERROR });
      expect((await mint(app, spk, { env: ON })).status, String(ahead)).toBe(200);
    }
    // Over the contract's own 7 days (no contract opens one; the API still refuses it), switch on.
    const over = spentSession(near, app.scope, { expiresAtMs: Date.now() + LONG_MAX_SESSION_MS + MIN });
    expect(await codeOf(await mint(app, over, { env: ON }))).toEqual({ status: 403, code: 'session_too_long' });
  });
});

describe('D1008: an app’s session length, up to 7 days less 10 minutes only where the env’s switch is on', () => {
  const console_ = (e: Partial<typeof env>) => new ConsoleRpc(createExecutionContext(), { ...env, ...e });
  const admin = (e: Partial<typeof env>) => new AdminRpc(createExecutionContext(), { ...env, ...e });
  const lengths = async (id: string) => env.DB.prepare('SELECT session_ttl_ms, idle_ttl_ms FROM apps WHERE id = ?1').bind(id).first<{ session_ttl_ms: number; idle_ttl_ms: number }>();

  it('the settings write: refused over 23 h 50 min with the switch off, taken up to the longer limit with it on, never over it', async () => {
    const app = await orgApp();
    const before = await lengths(app.id);
    // Staff's entrypoint for the many refusals (the console's has a per-member write budget); the same write behind both.
    const set = (e: Partial<typeof env>, v: number, x: Record<string, unknown>) => admin(e).updateSettings({ ...hana(), orgId: app.org, appId: app.id, expectedVersion: v, ...x });
    const ownerSet = (e: Partial<typeof env>, v: number, x: Record<string, unknown>) => console_(e).updateSettings({ ...member(), orgId: app.org, appId: app.id, expectedVersion: v, ...x });
    expect(await ownerSet(OFF, 0, { sessionTtlMs: LONG_SESSION_TTL_MAX_MS }), 'an owner, off').toMatchObject({ ok: false, code: 'bad_request', error: `sessionTtlMs must be between ${SESSION_TTL_MIN_MS} and ${SESSION_TTL_MAX_MS}` });
    for (const sessionTtlMs of [SESSION_TTL_MAX_MS + 1, DAY, LONG_SESSION_TTL_MAX_MS]) {
      expect(await set(OFF, 0, { sessionTtlMs }), String(sessionTtlMs)).toMatchObject({ ok: false, code: 'bad_request', error: `sessionTtlMs must be between ${SESSION_TTL_MIN_MS} and ${SESSION_TTL_MAX_MS}` });
    }
    for (const sessionTtlMs of [LONG_SESSION_TTL_MAX_MS + 1, 7 * DAY, 30 * DAY]) {
      expect(await set(ON, 0, { sessionTtlMs }), String(sessionTtlMs)).toMatchObject({ ok: false, code: 'bad_request', error: `sessionTtlMs must be between ${SESSION_TTL_MIN_MS} and ${LONG_SESSION_TTL_MAX_MS}` });
    }
    // Nothing was written by any refusal.
    expect(await lengths(app.id)).toEqual(before);
    expect(await ownerSet(ON, 0, { sessionTtlMs: LONG_SESSION_TTL_MAX_MS, idleTtlMs: LONG_SESSION_TTL_MAX_MS })).toEqual({ ok: true, version: 1 });
    expect(await lengths(app.id)).toEqual({ session_ttl_ms: LONG_SESSION_TTL_MAX_MS, idle_ttl_ms: LONG_SESSION_TTL_MAX_MS });
    // The app's view names the env's limit beside the stored value, for the console's form and staff's.
    const view = async (rpc: { getApp: (c: unknown) => Promise<unknown> }, who: Record<string, unknown>) => ((await rpc.getApp({ ...who, orgId: app.org, appId: app.id })) as { ok: true; app: { settings: { sessionTtlMs: number; sessionTtlMaxMs?: number } } }).app.settings;
    expect(await view(console_(ON), member())).toMatchObject({ sessionTtlMs: LONG_SESSION_TTL_MAX_MS, sessionTtlMaxMs: LONG_SESSION_TTL_MAX_MS });
    expect(await view(console_(OFF), member())).toMatchObject({ sessionTtlMs: LONG_SESSION_TTL_MAX_MS, sessionTtlMaxMs: SESSION_TTL_MAX_MS });
    expect(await view(admin(ON), hana())).toMatchObject({ sessionTtlMaxMs: LONG_SESSION_TTL_MAX_MS });
    expect(await view(admin(OFF), hana())).toMatchObject({ sessionTtlMaxMs: SESSION_TTL_MAX_MS });
    // The switch turned off again: the stored length stays, the app's other settings still save, and a new length must be in range.
    expect(await set(OFF, 1, { persistence: 'none' })).toEqual({ ok: true, version: 2 });
    expect(await set(OFF, 2, { sessionTtlMs: LONG_SESSION_TTL_MAX_MS - HOUR })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await set(OFF, 2, { sessionTtlMs: 2 * HOUR, idleTtlMs: HOUR })).toEqual({ ok: true, version: 3 });
    expect(await lengths(app.id)).toEqual({ session_ttl_ms: 2 * HOUR, idle_ttl_ms: HOUR });
  });

  it('what is served: a stored length over the env’s limit is served as the limit, the idle limit with it; with the switch on, as stored', async () => {
    const { app } = await vaultSetup();
    await setSettings(app.id, { session_ttl_ms: LONG_SESSION_TTL_MAX_MS, idle_ttl_ms: 2 * DAY, auto_approve_policy: JSON.stringify(autoApprovePolicy('Swaps on Base')) });
    const row = (await getSettingsRow(env.DB, app.id))!;
    const at = 1_800_000_000_000;
    expect(await effectiveSettings(row, app.id, at, LONG_SESSION_TTL_MAX_MS)).toMatchObject({ sessionTtlMs: LONG_SESSION_TTL_MAX_MS, idleTtlMs: 2 * DAY });
    for (const served of [await effectiveSettings(row, app.id, at, SESSION_TTL_MAX_MS), await effectiveSettings(row, app.id, at)]) {
      expect(served).toMatchObject({ sessionTtlMs: SESSION_TTL_MAX_MS, idleTtlMs: SESSION_TTL_MAX_MS });
      // The policy (12 hours) is still served: its cap never depended on the longer length.
      expect(served.autoApprovePolicy).toMatchObject({ maxConsentMs: 12 * HOUR });
    }
    // The vault page, where the vault reads its session length from, carries the same.
    const read = async (e: Partial<typeof env>) => {
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request(`${VAULT}/vault?pk=${encodeURIComponent(app.key)}`) as Request<unknown, IncomingRequestCfProperties>, { ...env, ...e }, ctx);
      await waitOnExecutionContext(ctx);
      const m = /<script type="application\/json" id="hana-config">([^<]*)<\/script>/u.exec(await res.text());
      return (JSON.parse(m![1]!) as { settings: { sessionTtlMs: number; idleTtlMs: number } }).settings;
    };
    expect(await read(OFF)).toMatchObject({ sessionTtlMs: SESSION_TTL_MAX_MS, idleTtlMs: SESSION_TTL_MAX_MS });
    expect(await read(ON)).toMatchObject({ sessionTtlMs: LONG_SESSION_TTL_MAX_MS, idleTtlMs: 2 * DAY });
    // And a share made with the switch off never runs past 23 h 50 min, whatever the app holds.
    const near = chain();
    const share = await createShare(app, near, { expiresAtMs: Date.now() + MAX_SESSION_MS - MIN });
    const stored = (await storedShare(share.shareId))!;
    expect(share.absExpiresAtMs).toBe(stored.created_at + SESSION_TTL_MAX_MS);
    expect(share.idleUntilMs).toBe(stored.created_at + SESSION_TTL_MAX_MS);
  });
});

describe('D1008: an auto-approve consent ends within its policy’s maxConsentMs (23 h 50 min at most), however long the session', () => {
  const POLICY = autoApprovePolicy('Swaps on Base');
  const idOf = (p: unknown): number[] => [...fromHex(computePolicyId(p))];

  async function registerAt(app: SeededApp, device: { spk: number[]; shareId: number[] }, policy: unknown, expiresAtMs: number, counter: number): Promise<Response> {
    const consentId = [...crypto.getRandomValues(new Uint8Array(16))];
    const policyId = idOf(policy);
    const payload = consentRegisterPayload({ consentId: Uint8Array.from(consentId), policyId: Uint8Array.from(policyId), expiresAtMs, parentOrigin: ORIGIN });
    const signature = await signVault(device.spk, app.id, Uint8Array.from(device.shareId), counter, payload);
    return call('/v1/vault/consents', { headers: vaultHeaders(app), body: { shareId: device.shareId, sessionPublicKey: device.spk, counter, signature, consentId, policyId, expiresAtMs }, env: ON });
  }

  it('a 7-day session with a 12-hour policy: a consent to 12 hours is recorded, one past it is refused without touching the share; the share’s own end is not what is reported', async () => {
    const { app, near } = await vaultSetup();
    await setSettings(app.id, { session_ttl_ms: LONG_SESSION_TTL_MAX_MS, idle_ttl_ms: LONG_SESSION_TTL_MAX_MS, auto_approve_policy: JSON.stringify(POLICY) });
    const share = await createShare(app, near, { expiresAtMs: Date.now() + LONG_MAX_SESSION_MS - MIN, env: ON });
    expect(share.absExpiresAtMs - Date.now()).toBeGreaterThan(6 * DAY);
    const device = { spk: share.spk, shareId: share.shareId };
    // Past the policy's 12 hours (and the slack for the vault's clock), up to the session's own end: refused.
    for (const ahead of [12 * HOUR + CONSENT_CLOCK_SLACK_MS + MIN, DAY, 3 * DAY, share.absExpiresAtMs - Date.now() - MIN]) {
      const res = await registerAt(app, device, POLICY, Date.now() + ahead, 1);
      const b = (await res.json()) as Record<string, unknown>;
      expect({ status: res.status, code: b.code, error: b.error }, String(ahead)).toEqual({ status: 400, code: 'bad_expiry', error: CONSENT_TOO_LONG_ERROR });
      // Not the share's end: the vault would take `maxExpiresAtMs` for it.
      expect('maxExpiresAtMs' in b, String(ahead)).toBe(false);
    }
    // Nothing was recorded and the share's counter did not move.
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM vault_consents WHERE app_id = ?1').bind(app.id).first<{ n: number }>())?.n).toBe(0);
    expect((await storedShare(share.shareId))!.counter).toBe(0);
    // Exactly what the vault asks for (its clock + maxConsentMs; here a minute early for the test's own running time).
    const res = await registerAt(app, device, POLICY, Date.now() + 12 * HOUR - MIN, 1);
    expect(res.status).toBe(201);
    const row = await env.DB.prepare('SELECT granted_at, expires_at FROM vault_consents WHERE app_id = ?1').bind(app.id).first<{ granted_at: number; expires_at: number }>();
    expect(row!.expires_at - row!.granted_at).toBeLessThanOrEqual(12 * HOUR);
    // Past the session's end is still the older refusal, with the share's end.
    const late = await registerAt(app, device, POLICY, share.absExpiresAtMs + MIN, 2);
    expect((await late.json()) as Record<string, unknown>).toMatchObject({ code: 'bad_expiry', maxExpiresAtMs: share.absExpiresAtMs });
  });

  it('the longest policy is 23 h 50 min on an app with a 7-day length: a consent stays inside 24 hours, and a longer policy is never in force', async () => {
    const { app, near } = await vaultSetup();
    const longest = { ...POLICY, maxConsentMs: MAX_CONSENT_MS };
    await setSettings(app.id, { session_ttl_ms: LONG_SESSION_TTL_MAX_MS, idle_ttl_ms: LONG_SESSION_TTL_MAX_MS, auto_approve_policy: JSON.stringify(longest) });
    const share = await createShare(app, near, { expiresAtMs: Date.now() + LONG_MAX_SESSION_MS - MIN, env: ON });
    const device = { spk: share.spk, shareId: share.shareId };
    expect(MAX_CONSENT_MS + CONSENT_CLOCK_SLACK_MS).toBeLessThan(DAY);
    expect((await registerAt(app, device, longest, Date.now() + DAY, 1)).status).toBe(400);
    expect((await registerAt(app, device, longest, Date.now() + MAX_CONSENT_MS - MIN, 1)).status).toBe(201);
    // A policy asking for 24 hours, or for the session's 7 days, is not valid on any app: it is not served, so no
    // consent can name it.
    for (const maxConsentMs of [MAX_CONSENT_MS + 1, DAY, LONG_SESSION_TTL_MAX_MS]) {
      const tooLong = { ...POLICY, maxConsentMs };
      await setSettings(app.id, { auto_approve_policy: JSON.stringify(tooLong) });
      const row = (await getSettingsRow(env.DB, app.id))!;
      expect((await effectiveSettings(row, app.id, Date.now(), LONG_SESSION_TTL_MAX_MS)).autoApprovePolicy, String(maxConsentMs)).toBeNull();
      expect(() => computePolicyId(tooLong, { sessionTtlMs: LONG_SESSION_TTL_MAX_MS }), String(maxConsentMs)).toThrow(/maxConsentMs/u);
    }
  });
});
