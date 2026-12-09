// A new session's end is kept 60 s from each of the contract's edges, for every sign-in method (the Tech Lead,
// 2026-12-07, D973): at least 60 s from now and at most 24 h less 60 s. The contract judges the same field by the
// block's time, seconds later, and a refusal there is paid for by the relayer. Here: the shape check itself at each
// edge, and Google at both endpoints. Email is in email-login.test.ts, Home in home-login.test.ts, passkeys in
// passkey-login.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toHomeLogin } from '../src/home/login.ts';
import { toLogin } from '../src/login.ts';
import { MAX_SESSION_MS, SESSION_EDGE_MARGIN_MS, SESSION_EXPIRY_ERROR, toCreateSession } from '../src/validate.ts';
import { SHARE_TOMBSTONE_MS } from '../src/vault/cron.ts';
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

  it('a share’s row outlives the longest session: the cron’s tombstone time is never shorter than the session cap', () => {
    // A revoked or expired share's row is kept SHARE_TOMBSTONE_MS (vault/cron.ts) because its on-chain session may
    // still be live, and the identity token's mint refuses a signed-out device only while the row exists. Raising
    // the cap (7-day sessions) without raising this fails here.
    expect(SHARE_TOMBSTONE_MS).toBeGreaterThanOrEqual(MAX_SESSION_MS);
  });

  it('POST /v1/sessions’ check (toCreateSession): refused under 60 s and over 24 h less 60 s, taken at both edges and between', () => {
    for (const at of [now - 1, now, now + 1, now + 1_500, LOW - 1, HIGH + 1, now + MAX_SESSION_MS, now + MAX_SESSION_MS + 1, now + MAX_SESSION_MS + 5 * 60_000]) expect(toCreateSession(shape(at), 's1', now), String(at - now)).toEqual(refused);
    for (const at of [LOW, LOW + 1, now + 15 * 60_000, now + 3_600_000, now + 23 * 3_600_000 + 50 * 60_000, HIGH - 1, HIGH]) expect(toCreateSession(shape(at), 's1', now), String(at - now)).toMatchObject({ method: 'create_session' });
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
