// D979: the vault's own work on a fresh Google sign-in, run earlier or side by side without changing any check:
// Google's keys fetched while the user is at Google (the unknown-kid refetch kept; an email sign-in never contacts
// Google), and slot 1's access token read beside the ID token's check, used only after it passed.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { followSlot } from '@hana-id/core';
import type { RelayPayload } from '@hana-id/core';
import {
  ACCESS_TOKEN,
  Browser,
  EMAIL_ENV,
  ENV,
  type EmailIssuer,
  type Google,
  type Tab,
  deliverEmailToken,
  deliverToken,
  emailIssuer,
  enableEmail,
  google,
  popupHello,
  readyTab,
  tokenClaims,
} from './harness.ts';
import { EARLY_JWKS_WAIT_MS } from '../../src/vault/vault.ts';

let g: Google;
let issuer: EmailIssuer;
const tabs: Tab[] = [];
beforeAll(async () => {
  [g, issuer] = await Promise.all([google(), emailIssuer()]);
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

/** A tab whose vault fetches Google's keys itself (no injected `jwks`), from the fake's JWKS. */
async function tab(b: Browser, env = ENV): Promise<Tab> {
  const t = await readyTab(b, { env, options: { jwks: undefined } });
  tabs.push(t);
  return t;
}

const until = async (check: () => boolean, what: string): Promise<void> => {
  const deadline = Date.now() + 4000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe('D979: Google’s keys fetched while the user is at Google', () => {
  it('a Google-only app fetches them once, before the token arrives; the check uses that set', async () => {
    const b = new Browser();
    b.backend.googleJwks = [g.jwk];
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await until(() => b.backend.jwksFetches.length === 1, 'the early JWKS fetch');
    await deliverToken(t, g, run);
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(b.backend.jwksFetches).toHaveLength(1);
  });

  it('a check waits for the early fetch still running rather than fetching again', async () => {
    const b = new Browser();
    b.backend.googleJwks = [g.jwk];
    let release!: () => void;
    b.backend.jwksHold = new Promise<void>((r) => (release = r));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await until(() => b.backend.jwksFetches.length === 1, 'the early JWKS fetch');
    await deliverToken(t, g, run);
    await new Promise((r) => setTimeout(r, 50));
    release();
    expect((await pending).error).toBeUndefined();
    expect(b.backend.jwksFetches).toHaveLength(1);
  });

  it(`an early fetch that hangs is waited for at most EARLY_JWKS_WAIT_MS (${EARLY_JWKS_WAIT_MS} ms), then the check fetches the keys itself`, async () => {
    expect(EARLY_JWKS_WAIT_MS).toBe(2_500);
    const b = new Browser();
    b.backend.googleJwks = [g.jwk];
    // The early fetch never answers; the ones after it do.
    b.backend.jwksHold = new Promise<void>(() => undefined);
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await until(() => b.backend.jwksFetches.length === 1, 'the early JWKS fetch');
    b.backend.jwksHold = null;
    const started = Date.now();
    await deliverToken(t, g, run);
    expect((await pending).error).toBeUndefined();
    expect(b.backend.jwksFetches).toHaveLength(2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(EARLY_JWKS_WAIT_MS - 100);
  }, 10_000);

  it('the unknown-kid refetch is kept: an early set without the token’s key is fetched again, at once', async () => {
    const b = new Browser();
    b.backend.googleJwks = [{ ...g.jwk, kid: 'rotated-out' }];
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await until(() => b.backend.jwksFetches.length === 1, 'the early JWKS fetch');
    b.backend.googleJwks = [g.jwk];
    await deliverToken(t, g, run);
    expect((await pending).error).toBeUndefined();
    expect(b.backend.jwksFetches).toHaveLength(2);
  });

  it('an early fetch that fails changes nothing: the check fetches the keys itself, as before', async () => {
    const b = new Browser();
    b.backend.googleJwks = [g.jwk];
    b.backend.jwksStatus = 503;
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await until(() => b.backend.jwksFetches.length === 1, 'the early JWKS fetch');
    await new Promise((r) => setTimeout(r, 20));
    b.backend.jwksStatus = 200;
    await deliverToken(t, g, run);
    expect((await pending).error).toBeUndefined();
    expect(b.backend.jwksFetches).toHaveLength(2);
  });

  it('with Google unreachable throughout, the answer is the one it was: api_unavailable', async () => {
    const b = new Browser();
    b.backend.jwksStatus = 503;
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await deliverToken(t, g, run);
    expect((await pending).error).toMatchObject({ code: 'api_unavailable' });
  });

  it('with email offered, nothing is fetched from Google until the popup says it is going there; an email sign-in never does', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    b.backend.googleJwks = [g.jwk];
    const t = await tab(b, EMAIL_ENV);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await new Promise((r) => setTimeout(r, 50));
    expect(b.backend.jwksFetches).toHaveLength(0);
    await deliverEmailToken(t, issuer, run);
    expect((await pending).error).toBeUndefined();
    expect(b.backend.jwksFetches).toHaveLength(0);

    // Another login: the popup goes to Google, and the keys are fetched then.
    const next = t.request('hana_login');
    const run2 = await popupHello(t);
    expect(b.backend.jwksFetches).toHaveLength(0);
    t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage: 'google' }, origin: ENV.authOrigin, source: run2.popup });
    await until(() => b.backend.jwksFetches.length === 1, 'the JWKS fetch on the way to Google');
    await deliverEmailToken(t, issuer, run2);
    expect((await next).error).toBeUndefined();
  });
});

describe('D979: slot 1’s access token read beside the ID token’s check', () => {
  const slotPath = (run: { params: Record<string, unknown> }, n: number) => `/v1/login-relay/${followSlot(run.params.followKey as Uint8Array, n).id}`;

  it('the read starts while the check waits for Google’s keys; google-match gets the token only after the check', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    b.backend.googleJwks = [g.jwk];
    let release!: () => void;
    b.backend.jwksHold = new Promise<void>((r) => (release = r));
    const t = await tab(b, EMAIL_ENV);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    const relayKey = run.params.relayKey as Uint8Array;
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, relayKey, { idToken: token, access: 'follow' } as RelayPayload);
    // Held at Google's keys: slot 1 is already being read, and nothing has gone to google-match.
    await until(() => b.backend.calls.some((c) => c.path === slotPath(run, 1)), 'the slot 1 read');
    expect(b.backend.matchCalls).toHaveLength(0);
    const { id } = followSlot(run.params.followKey as Uint8Array, 1);
    await b.backend.writeRelay(id, relayKey, { accessToken: ACCESS_TOKEN } as RelayPayload);
    await new Promise((r) => setTimeout(r, 30));
    expect(b.backend.matchCalls).toHaveLength(0);
    release();
    expect((await pending).error).toBeUndefined();
    expect(b.backend.matchCalls.map((m) => m.accessToken)).toEqual([ACCESS_TOKEN]);
  });

  it('a refused ID token ends the read: the same error as before, nothing sent to google-match, no stray rejection', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    b.backend.googleJwks = [g.jwk];
    const t = await tab(b, EMAIL_ENV);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    const relayKey = run.params.relayKey as Uint8Array;
    const token = await g.token(tokenClaims(run.params, { nonce: 'A'.repeat(43) }, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, relayKey, { idToken: token, access: 'follow' } as RelayPayload);
    expect((await pending).error).toMatchObject({ code: 'token_invalid' });
    expect(b.backend.matchCalls).toHaveLength(0);
    // The read ended with the check: no slot 1 read keeps going after it.
    await new Promise((r) => setTimeout(r, 50));
    const reads = b.backend.calls.filter((c) => c.path === slotPath(run, 1)).length;
    await new Promise((r) => setTimeout(r, 100));
    expect(b.backend.calls.filter((c) => c.path === slotPath(run, 1)).length).toBe(reads);
    expect(b.backend.abortedRelayReads).toBe(0);
  });
});
