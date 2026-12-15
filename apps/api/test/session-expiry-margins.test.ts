// A new session's end is kept 60 s from each of the contract's edges, for every sign-in method (the Tech Lead,
// 2026-12-07, D973): at least 60 s from now and at most 24 h less 60 s. The contract judges the same field by the
// block's time, seconds later, and a refusal there is paid for by the relayer. Here: the shape check itself at each
// edge, and Google at both endpoints. Email is in email-login.test.ts, Home in home-login.test.ts, passkeys in
// passkey-login.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toHomeLogin } from '../src/home/login.ts';
import { toLogin } from '../src/login.ts';
import { LONG_MAX_SESSION_MS, LONG_SESSION_EXPIRY_ERROR, type LongSessionsVars, MAX_SESSION_MS, SESSION_EDGE_MARGIN_MS, SESSION_EXPIRY_ERROR, SESSION_TOO_LONG_ERROR, longSessionsOn, maxSessionMs, sessionExpiryError, sessionTooLong, toCreateSession } from '../src/validate.ts';
import { SHARE_TOMBSTONE_MS } from '../src/vault/cron.ts';
import { LONG_SESSION_TTL_MAX_MS, SESSION_TTL_MAX_MS, sessionTtlMaxMs } from '../src/vault/settings.ts';
import { appHeaders, call, chain, seedApp, sessionBody, uid } from './helpers.ts';
import { hanaHeaders, loginBody, withCombinedCall } from './login-helpers.ts';

afterEach(() => vi.restoreAllMocks());

const now = 1_800_000_000_000;
const LOW = now + SESSION_EDGE_MARGIN_MS;
const HIGH = now + MAX_SESSION_MS - SESSION_EDGE_MARGIN_MS;
const refused = { error: SESSION_EXPIRY_ERROR };
const shape = (expiresAtMs: number, more: Record<string, unknown> = {}) => ({ jwt: 'a.b.c', sessionPublicKey: new Array(32).fill(1), expiresAtMs, salt: new Array(16).fill(1), keyIndex: 0, maxUses: 1, ...more });
const login = (expiresAtMs: number) => shape(expiresAtMs, { signature: new Array(64).fill(1), pk1: 'bls12381g1:x', pk2: 'bls12381g2:y' });

describe('the session-end rule, at each edge to the millisecond', () => {
  it('the figures: 60 s from each edge of the contract’s 24 hours', () => {
    expect(SESSION_EDGE_MARGIN_MS).toBe(60_000);
    expect(MAX_SESSION_MS).toBe(24 * 3_600_000);
    expect(SESSION_EXPIRY_ERROR).toBe('expiresAtMs must be at least 1 minute and at most 23 hours 59 minutes from now');
  });

  it('D1008, the env’s switch: 24 hours unless LONG_SESSIONS is exactly "on", then 7 days; an app’s length 10 minutes under each', () => {
    expect(LONG_MAX_SESSION_MS).toBe(7 * 24 * 3_600_000);
    expect(LONG_SESSION_EXPIRY_ERROR).toBe('expiresAtMs must be at least 1 minute and at most 6 days 23 hours 59 minutes from now');
    expect([sessionExpiryError(MAX_SESSION_MS), sessionExpiryError(LONG_MAX_SESSION_MS)]).toEqual([SESSION_EXPIRY_ERROR, LONG_SESSION_EXPIRY_ERROR]);
    // Off by default, and for every value that is not the generated one.
    const dev = { ENV_NAME: 'sandbox-dev', NETWORK: 'testnet' };
    for (const v of [{}, { LONG_SESSIONS: undefined }, { LONG_SESSIONS: '' }, { LONG_SESSIONS: 'off' }, { LONG_SESSIONS: 'ON' }, { LONG_SESSIONS: 'true' }, { LONG_SESSIONS: '1' }, { LONG_SESSIONS: ' on' }]) {
      const off = { ...dev, ...v } as LongSessionsVars;
      expect(longSessionsOn(off), JSON.stringify(off)).toBe(false);
      expect(maxSessionMs(off), JSON.stringify(off)).toBe(MAX_SESSION_MS);
      expect(sessionTtlMaxMs(off), JSON.stringify(off)).toBe(SESSION_TTL_MAX_MS);
    }
    for (const ENV_NAME of ['sandbox-dev', 'sandbox-test', 'local', 'local-e2e']) {
      const on = { LONG_SESSIONS: 'on', ENV_NAME, NETWORK: 'testnet' };
      expect(longSessionsOn(on), ENV_NAME).toBe(true);
      expect(maxSessionMs(on), ENV_NAME).toBe(LONG_MAX_SESSION_MS);
      expect(sessionTtlMaxMs(on), ENV_NAME).toBe(LONG_SESSION_TTL_MAX_MS);
    }
    // D1074: the var alone is not enough: only in a local*/sandbox* env on testnet. A var set by hand elsewhere is off.
    for (const other of [{}, { ENV_NAME: 'staging', NETWORK: 'testnet' }, { ENV_NAME: 'prod', NETWORK: 'testnet' }, { ENV_NAME: 'testnet-sandbox', NETWORK: 'testnet' }, { ENV_NAME: 'sandbox-dev', NETWORK: 'mainnet' }, { ENV_NAME: 'sandbox-dev' }, { NETWORK: 'testnet' }]) {
      const on = { ...other, LONG_SESSIONS: 'on' };
      expect(longSessionsOn(on), JSON.stringify(on)).toBe(false);
      expect(maxSessionMs(on), JSON.stringify(on)).toBe(MAX_SESSION_MS);
      expect(sessionTtlMaxMs(on), JSON.stringify(on)).toBe(SESSION_TTL_MAX_MS);
    }
    // The vault asks for the app's length from the API's clock: 10 minutes inside the API's own bound, 9 inside its margin.
    expect(SESSION_TTL_MAX_MS).toBe(MAX_SESSION_MS - 10 * 60_000);
    expect(LONG_SESSION_TTL_MAX_MS).toBe(LONG_MAX_SESSION_MS - 10 * 60_000);
  });

  it('the rule: a share’s tombstone is never shorter than the longest session the API ACCEPTS, and the API accepts none longer, whatever the contract allows', () => {
    // A revoked or expired share's row is kept SHARE_TOMBSTONE_MS from the share's creation (vault/cron.ts): while
    // it exists the session key can't create a share again, and the identity token's mint refuses a signed-out
    // device. So the row must outlive the session it was made for. The contract's own cap is 7 days from layout v6
    // (D999); what makes 24 hours enough is that every route that takes an on-chain session refuses one with more
    // than MAX_SESSION_MS to run (sessionTooLong; vault.test.ts and identity.test.ts try the routes). Raising
    // MAX_SESSION_MS without the tombstone fails here (D1004: the two go together).
    // D1008: the tombstone is 7 days in EVERY env, the switch on or off, so it is never shorter than either figure
    // the API can accept, before the switch is turned on and after it is turned off again.
    expect(SHARE_TOMBSTONE_MS).toBe(7 * 24 * 3_600_000);
    expect(SHARE_TOMBSTONE_MS).toBeGreaterThanOrEqual(MAX_SESSION_MS);
    expect(SHARE_TOMBSTONE_MS).toBeGreaterThanOrEqual(LONG_MAX_SESSION_MS);
    for (const e of [{}, { LONG_SESSIONS: 'on', ENV_NAME: 'sandbox-dev', NETWORK: 'testnet' }, { LONG_SESSIONS: 'off' }]) expect(SHARE_TOMBSTONE_MS).toBeGreaterThanOrEqual(maxSessionMs(e));
    // The guard under the longer figure, to the millisecond, and the default when no figure is given is the shorter.
    for (const ahead of [-1, 0, MAX_SESSION_MS + 1, LONG_MAX_SESSION_MS - 1, LONG_MAX_SESSION_MS]) expect(sessionTooLong(now + ahead, now, LONG_MAX_SESSION_MS), String(ahead)).toBe(false);
    for (const ahead of [LONG_MAX_SESSION_MS + 1, LONG_MAX_SESSION_MS + 60_000, 2 * LONG_MAX_SESSION_MS]) expect(sessionTooLong(now + ahead, now, LONG_MAX_SESSION_MS), String(ahead)).toBe(true);
    expect(sessionTooLong(now + MAX_SESSION_MS + 1, now)).toBe(sessionTooLong(now + MAX_SESSION_MS + 1, now, MAX_SESSION_MS));
    // A share made at the last moment the longer guard allows still outlives its session.
    expect(now + SHARE_TOMBSTONE_MS).toBeGreaterThanOrEqual(now + LONG_MAX_SESSION_MS);
    // The guard, to the millisecond: exactly MAX_SESSION_MS ahead is accepted, one more is not.
    for (const ahead of [-1, 0, 1, HIGH - now, MAX_SESSION_MS - 1, MAX_SESSION_MS]) expect(sessionTooLong(now + ahead, now), String(ahead)).toBe(false);
    for (const ahead of [MAX_SESSION_MS + 1, MAX_SESSION_MS + 60_000, 7 * MAX_SESSION_MS, Number.MAX_SAFE_INTEGER - now]) expect(sessionTooLong(now + ahead, now), String(ahead)).toBe(true);
    // No session this API opens can meet it, at the moment it is opened or later: the latest end it relays is
    // MAX_SESSION_MS less the margin after its own clock.
    expect(sessionTooLong(HIGH, now)).toBe(false);
    expect(sessionTooLong(HIGH, now - SESSION_EDGE_MARGIN_MS)).toBe(false);
    expect(SESSION_TOO_LONG_ERROR).toBe('This session lasts longer than Journear accepts');
    // And a share made at the last moment the guard allows outlives its session: created at t for a session ending
    // at most t + MAX_SESSION_MS, pruned no earlier than t + SHARE_TOMBSTONE_MS.
    expect(now + SHARE_TOMBSTONE_MS).toBeGreaterThanOrEqual(now + MAX_SESSION_MS);
  });

  it('POST /v1/sessions’ check (toCreateSession): refused under 60 s and over 24 h less 60 s, taken at both edges and between', () => {
    for (const at of [now - 1, now, now + 1, now + 1_500, LOW - 1, HIGH + 1, now + MAX_SESSION_MS, now + MAX_SESSION_MS + 1, now + MAX_SESSION_MS + 5 * 60_000]) expect(toCreateSession(shape(at), 's1', now), String(at - now)).toEqual(refused);
    for (const at of [LOW, LOW + 1, now + 15 * 60_000, now + 3_600_000, now + 23 * 3_600_000 + 50 * 60_000, HIGH - 1, HIGH]) expect(toCreateSession(shape(at), 's1', now), String(at - now)).toMatchObject({ method: 'create_session' });
  });

  it('D1008, with the env’s longer figure: refused under 60 s and over 7 days less 60 s, taken at both edges and between; without it, 24 hours as before', () => {
    const LONG_HIGH = now + LONG_MAX_SESSION_MS - SESSION_EDGE_MARGIN_MS;
    const long = { maxSessionMs: LONG_MAX_SESSION_MS };
    const longRefused = { error: LONG_SESSION_EXPIRY_ERROR };
    for (const at of [now - 1, now, now + 1_500, LOW - 1, LONG_HIGH + 1, now + LONG_MAX_SESSION_MS, now + LONG_MAX_SESSION_MS + 1, now + 8 * 24 * 3_600_000]) expect(toCreateSession(shape(at), 's1', now, long), String(at - now)).toEqual(longRefused);
    for (const at of [LOW, now + 3_600_000, HIGH, HIGH + 1, now + MAX_SESSION_MS, now + 3 * 24 * 3_600_000, now + LONG_SESSION_TTL_MAX_MS, LONG_HIGH - 1, LONG_HIGH]) expect(toCreateSession(shape(at), 's1', now, long), String(at - now)).toMatchObject({ method: 'create_session' });
    // The same bodies without the figure, and with the default one: 24 hours.
    for (const opts of [{}, { maxSessionMs: MAX_SESSION_MS }]) {
      for (const at of [HIGH + 1, now + MAX_SESSION_MS, now + LONG_SESSION_TTL_MAX_MS, LONG_HIGH]) expect(toCreateSession(shape(at), 's1', now, opts), String(at - now)).toEqual(refused);
      expect(toCreateSession(shape(HIGH), 's1', now, opts)).toMatchObject({ method: 'create_session' });
    }
    // POST /v1/login's check and a passkey proof's take the same figure.
    for (const jwt of ['a.b.c', `passkey:${'A'.repeat(200)}`]) {
      expect(toLogin({ ...login(LONG_HIGH), jwt }, 's1', now, LONG_MAX_SESSION_MS)).toMatchObject({ method: 'create_session_and_derive' });
      expect(toLogin({ ...login(LONG_HIGH + 1), jwt }, 's1', now, LONG_MAX_SESSION_MS)).toEqual(longRefused);
      expect(toLogin({ ...login(HIGH + 1), jwt }, 's1', now)).toEqual(refused);
    }
    // Home's own 20 minutes do not move: it never takes the env's figure.
    expect(toHomeLogin({ scopeId: 's1', ...login(now + 20 * 60_000 + 1) }, now)).toEqual({ error: 'A Home session ends within 20 minutes' });
  });

  it('POST /v1/login’s check (toLogin), for a token and for a passkey proof alike', () => {
    for (const at of [now + 1_500, LOW - 1, HIGH + 1, now + MAX_SESSION_MS + 60_000]) {
      expect(toLogin(login(at), 's1', now), String(at - now)).toEqual(refused);
      expect(toLogin({ ...login(at), jwt: `passkey:${'A'.repeat(200)}` }, 's1', now), String(at - now)).toEqual(refused);
    }
    for (const at of [LOW, HIGH]) {
      expect(toLogin(login(at), 's1', now), String(at - now)).toMatchObject({ method: 'create_session_and_derive' });
      expect(toLogin({ ...login(at), jwt: `passkey:${'A'.repeat(200)}` }, 's1', now), String(at - now)).toMatchObject({ method: 'create_session_and_derive' });
    }
  });

  it('POST /v1/home/login’s check (toHomeLogin): the same lower edge; its own 20 minutes is the upper one', () => {
    const home = (at: number) => ({ scopeId: 's1', ...login(at) });
    for (const at of [now + 1_500, LOW - 1]) expect(toHomeLogin(home(at), now), String(at - now)).toEqual(refused);
    for (const at of [LOW, now + 15 * 60_000, now + 20 * 60_000]) expect(toHomeLogin(home(at), now), String(at - now)).toMatchObject({ method: 'create_session_and_derive' });
    expect(toHomeLogin(home(now + 20 * 60_000 + 1), now)).toEqual({ error: 'A Home session ends within 20 minutes' });
  });
});

describe('a Google sign-in at both endpoints: outside either edge it is refused 400 with nothing relayed; just inside it is relayed', () => {
  const HOUR_24 = 24 * 3_600_000;
  const outside = [1_500, 30_000, 55_000, HOUR_24 - 55_000, HOUR_24 - 1_000, HOUR_24 + 60_000, HOUR_24 + 4 * 60_000];
  const inside = [75_000, 15 * 60_000, 23 * 3_600_000 + 50 * 60_000, HOUR_24 - 75_000];

  it('POST /v1/sessions', async () => {
    const app = await seedApp();
    const aud = `${uid()}.apps.googleusercontent.com`;
    const near = chain({ [aud]: app.scope });
    for (const ahead of outside) {
      const res = await call('/v1/sessions', { headers: appHeaders(app), body: await sessionBody(app.scope, aud, { expiresAtMs: Date.now() + ahead }) });
      expect(res.status, String(ahead)).toBe(400);
      expect(await res.json(), String(ahead)).toMatchObject({ code: 'bad_request', error: SESSION_EXPIRY_ERROR });
    }
    expect(near.sent).toEqual([]);
    for (const ahead of inside) expect((await call('/v1/sessions', { headers: appHeaders(app), body: await sessionBody(app.scope, aud, { expiresAtMs: Date.now() + ahead }) })).status, String(ahead)).toBe(200);
    expect(near.sent).toHaveLength(inside.length);
  });

  it('POST /v1/login', async () => {
    const app = await seedApp();
    const aud = `${uid()}.apps.googleusercontent.com`;
    const near = withCombinedCall(chain({ [aud]: app.scope }));
    for (const ahead of outside) {
      const res = await call('/v1/login', { headers: hanaHeaders(app), body: await loginBody(app.scope, aud, { expiresAtMs: Date.now() + ahead }) });
      expect(res.status, String(ahead)).toBe(400);
      expect(await res.json(), String(ahead)).toMatchObject({ code: 'bad_request', error: SESSION_EXPIRY_ERROR });
    }
    expect(near.sent).toEqual([]);
    for (const ahead of inside) expect((await call('/v1/login', { headers: hanaHeaders(app), body: await loginBody(app.scope, aud, { expiresAtMs: Date.now() + ahead }) })).status, String(ahead)).toBe(200);
    expect(near.sent).toHaveLength(inside.length);
  });
});

describe('D1008: an env with longer sessions on (LONG_SESSIONS = "on") opens sessions of up to 7 days less a minute; every other env refuses them as before', () => {
  const DAY = 24 * 3_600_000;
  const WEEK = 7 * DAY;
  const on = { LONG_SESSIONS: 'on' };
  // A minute and a quarter inside each edge, and well outside (the test's own running time is seconds).
  const longOnly = [DAY - 55_000, DAY + 60_000, 3 * DAY, WEEK - 10 * 60_000, WEEK - 75_000];
  const outsideLong = [1_500, 55_000, WEEK - 55_000, WEEK + 60_000, 8 * DAY];

  it('POST /v1/sessions', async () => {
    const app = await seedApp();
    const aud = `${uid()}.apps.googleusercontent.com`;
    const near = chain({ [aud]: app.scope });
    const post = async (ahead: number, env?: Record<string, string>) => call('/v1/sessions', { headers: appHeaders(app), body: await sessionBody(app.scope, aud, { expiresAtMs: Date.now() + ahead }), ...(env ? { env } : {}) });
    // Off (the default, and a value that is not "on"): every length over 24 hours less a minute is refused, nothing relayed.
    for (const ahead of longOnly) {
      for (const env of [undefined, { LONG_SESSIONS: 'off' }]) {
        const res = await post(ahead, env);
        expect(res.status, String(ahead)).toBe(400);
        expect(await res.json(), String(ahead)).toMatchObject({ code: 'bad_request', error: SESSION_EXPIRY_ERROR });
      }
    }
    // On: outside either edge refused with the longer sentence, nothing relayed.
    for (const ahead of outsideLong) {
      const res = await post(ahead, on);
      expect(res.status, String(ahead)).toBe(400);
      expect(await res.json(), String(ahead)).toMatchObject({ code: 'bad_request', error: LONG_SESSION_EXPIRY_ERROR });
    }
    expect(near.sent).toEqual([]);
    // On: inside, relayed with the end the caller asked for.
    for (const ahead of [75_000, ...longOnly]) expect((await post(ahead, on)).status, String(ahead)).toBe(200);
    expect(near.sent).toHaveLength(longOnly.length + 1);
  });

  it('POST /v1/login', async () => {
    const app = await seedApp();
    const aud = `${uid()}.apps.googleusercontent.com`;
    const near = withCombinedCall(chain({ [aud]: app.scope }));
    const post = async (ahead: number, env?: Record<string, string>) => call('/v1/login', { headers: hanaHeaders(app), body: await loginBody(app.scope, aud, { expiresAtMs: Date.now() + ahead }), ...(env ? { env } : {}) });
    for (const ahead of longOnly) {
      const res = await post(ahead);
      expect(res.status, String(ahead)).toBe(400);
      expect(await res.json(), String(ahead)).toMatchObject({ code: 'bad_request', error: SESSION_EXPIRY_ERROR });
    }
    for (const ahead of outsideLong) {
      const res = await post(ahead, on);
      expect(res.status, String(ahead)).toBe(400);
      expect(await res.json(), String(ahead)).toMatchObject({ code: 'bad_request', error: LONG_SESSION_EXPIRY_ERROR });
    }
    expect(near.sent).toEqual([]);
    for (const ahead of [75_000, ...longOnly]) expect((await post(ahead, on)).status, String(ahead)).toBe(200);
    expect(near.sent).toHaveLength(longOnly.length + 1);
  });
});
