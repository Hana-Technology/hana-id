// The request timings a pk_test_ app's responses carry (docs/api.md "Timings"): `/v1/login`, `/v1/vault/shares` and
// `/v1/vault/unlock` answer with `timings: {totalMs, phases}` on success, only for pk_test_ keys, with durations and
// phase names only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearKekCache } from '../src/vault/kek.ts';
import { call, chain, newKey, seedApp, uid } from './helpers.ts';
import { hanaHeaders, loginBody, withCombinedCall } from './login-helpers.ts';
import { act, createShare, vaultSetup } from './vault-helpers.ts';

afterEach(() => {
  vi.restoreAllMocks();
  clearKekCache();
});

const body = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;

/** Every phase a request log can name (handlers.ts `lap`/`lapRelay`, vault/endpoints.ts). */
const LAPS = ['app', 'limits', 'checks', 'relay', 'relayDispatch', 'relayQueue', 'relayChainRead', 'relaySign', 'relayPersist', 'relayOutcome', 'settings', 'session', 'insert', 'share', 'advance', 'tail'];
/** The parts of a lap, each read's own round trip (handlers.ts `timed`; 2026-12-09): not added up with the laps. */
const LOGIN_PARTS = ['tokenCheck', 'standing', 'counter', 'scope', 'sessionKey', 'chainGate', 'quota'];
/** D1040: the views behind `scope` and `chainGate`, each its own wait (`audScope` only when the scope check asks for the scope's view). */
const LOGIN_VIEWS = ['audClient', 'audConfig', 'audIssuer'];
const VAULT_PARTS = ['ipLimit', 'appLimit', 'shareLimit', 'shareRow', 'settingsRow'];
/** D1077: a stale floor row's own chain read (only then; never in the normal case). */
const VAULT_FLOOR_PART = 'floorRead';
/** D1006: /v1/login's two warm-ups, each there only when it ran and settled before the line was written. */
const LOGIN_WARMS = ['keysWarm', 'relayWarm'];
const PHASES = new Set([...LAPS, ...LOGIN_PARTS, ...LOGIN_VIEWS, 'audScope', ...LOGIN_WARMS, 'link', ...VAULT_PARTS, VAULT_FLOOR_PART]);
/** What the vault accepts as a timings record (core timings.ts `isTimings`): more keys, or another kind of name, and it drops them all. */
const TIMINGS_MAX_KEYS = 48;
const TIMINGS_KEY = /^[a-zA-Z]{1,32}$/u;

/** `{totalMs, phases}` with known phase names and finite durations ≥ 0, no more than the total, and nothing else. */
function expectTimings(t: unknown, phases: string[]): void {
  expect(Object.keys(t as object).sort()).toEqual(['phases', 'totalMs']);
  const { totalMs, phases: got } = t as { totalMs: number; phases: Record<string, number> };
  expect(Number.isFinite(totalMs) && totalMs >= 0).toBe(true);
  for (const p of phases) expect(got).toHaveProperty(p);
  expect(Object.keys(got).length).toBeLessThanOrEqual(TIMINGS_MAX_KEYS);
  for (const [name, ms] of Object.entries(got)) {
    expect(name).toMatch(TIMINGS_KEY);
    expect(PHASES.has(name)).toBe(true);
    expect(Number.isFinite(ms) && ms >= 0 && ms <= totalMs).toBe(true);
  }
}

async function loginSetup(key?: string) {
  const app = await seedApp(key ? { key } : {});
  const aud = `${uid()}.apps.googleusercontent.com`;
  withCombinedCall(chain({ [aud]: app.scope }));
  return { app, req: await loginBody(app.scope, aud) };
}

describe('POST /v1/login timings', () => {
  it('a pk_test_ app gets the request total and its gate, checks and relay phases; nothing sensitive', async () => {
    const { app, req } = await loginSetup();
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: req });
    expect(res.status).toBe(200);
    const json = await body(res);
    expectTimings(json.timings, ['app', 'limits', 'checks', 'relay', 'relayDispatch', 'relayOutcome']);
    // 2026-12-09: the parts of `checks` and `relay` (each read's own round trip) and the `tail` after the relay.
    expectTimings(json.timings, [...LOGIN_PARTS, ...LOGIN_VIEWS, 'tail']);
    // No link token: no `link` phase.
    expect((json.timings as { phases: object }).phases).not.toHaveProperty('link');
    // Durations under names only: the token, the session key, the transaction and the request id stay out of it.
    const text = JSON.stringify(json.timings);
    for (const secret of [req.jwt as string, JSON.stringify(req.sessionPublicKey).slice(1, -1), json.nearTx as string, json.requestId as string]) expect(text).not.toContain(secret);
    expect(text).toMatch(/^[{}":,a-zA-Z0-9.]+$/u);
  });

  it('the request log carries the same phases for every app (a pk_live_ one too): durations under names, no token, key or transaction', async () => {
    const { app, req } = await loginSetup(newKey('pk_live_'));
    const out = vi.spyOn(console, 'log');
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: req });
    expect(res.status).toBe(200);
    const json = await body(res);
    const lines = out.mock.calls.map((c) => String(c[0]));
    const line = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.event === 'request' && l.endpoint === '/v1/login');
    const phases = line?.phases as Record<string, number>;
    for (const p of ['app', 'limits', 'checks', 'relay', ...LOGIN_PARTS, 'tail']) expect(phases).toHaveProperty(p);
    for (const [name, ms] of Object.entries(phases)) expect(PHASES.has(name) && Number.isInteger(ms) && ms >= 0).toBe(true);
    // `tail` is the time after the relay's answer: with an execution context nothing there waits. No bound on its
    // value here (this runtime's clock is real, so a bound would be a wall-clock one); test/login.test.ts "nothing
    // after the relay's answer waits on a write" proves it by holding every write.
    const text = lines.join('\n');
    for (const secret of [req.jwt as string, JSON.stringify(req.sessionPublicKey).slice(1, -1), JSON.stringify(req.signature).slice(1, -1), req.pk1 as string]) expect(text).not.toContain(secret);
  });

  it('a pk_live_ app never gets timings', async () => {
    const { app, req } = await loginSetup(newKey('pk_live_'));
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: req });
    expect(res.status).toBe(200);
    expect(await body(res)).not.toHaveProperty('timings');
  });

  it('an error answer carries no timings', async () => {
    const { app } = await loginSetup();
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: { jwt: 'x' } });
    expect(res.status).toBe(400);
    expect(await body(res)).not.toHaveProperty('timings');
  });
});

describe('vault endpoint timings', () => {
  it('share creation and unlock answer a pk_test_ app with their phases; touch never does', async () => {
    const { app, near } = await vaultSetup();
    const share = await createShare(app, near);
    expectTimings((share as unknown as { timings: unknown }).timings, ['app', 'limits', 'settings', 'session', 'insert']);
    const unlocked = await body(await act(app, share, 'unlock', 1));
    // The laps are as before (the share's own limit, a local binding, is inside `limits`, D95), so the vault's
    // `unlockServer*` groups add up as before; since 2026-12-09 each limit and each row also has its own time.
    expectTimings(unlocked.timings, ['app', 'limits', 'share', 'advance']);
    expectTimings(unlocked.timings, VAULT_PARTS);
    // K_s and the share id are in the body, never in its timings.
    expect(JSON.stringify(unlocked.timings)).not.toContain(JSON.stringify(unlocked.ks).slice(1, -1));
    expect(await body(await act(app, share, 'touch', 2))).not.toHaveProperty('timings');
  });

  it('a pk_live_ app never gets timings from share creation or unlock', async () => {
    const { app, near } = await vaultSetup({ key: newKey('pk_live_') });
    const share = await createShare(app, near);
    expect(share).not.toHaveProperty('timings');
    const res = await act(app, share, 'unlock', 1);
    expect(res.status).toBe(200);
    expect(await body(res)).not.toHaveProperty('timings');
  });
});
