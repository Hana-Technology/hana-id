// D994, measuring a sign-in from the vault (vault/login.ts): the first Google leg's two durations the sign-in window
// carried (`firstLoad`, `firstPrep`) are stages taken out of `google`; a Google sign-in in an app with email login
// reports the issuer as the browser saw it (`accessRead`, `matchRtt`, details inside `verify`); and the vault frame's
// User Timing marks (`hana-signin:*`) are fixed names and nothing else. pk_live_ apps get the marks, never the timings.
import { LOGIN_TIMING_DETAILS, LOGIN_TIMING_STAGES, type RelayPayload, followSlot, isTimings, stageSum, toHex } from '@hana-id/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POPUP_STAGES, SIGNIN_MARKS } from '../../src/vault/login.ts';
import {
  ACCESS_TOKEN,
  Browser,
  apiError,
  EMAIL_ENV,
  type EmailIssuer,
  type Google,
  SUB,
  type Tab,
  deliverEmailToken,
  emailIssuer,
  enableEmail,
  google,
  login,
  makeConfig,
  popupHello,
  readyTab,
  tokenClaims,
} from './harness.ts';

let g: Google;
let issuer: EmailIssuer;
const tabs: Tab[] = [];
beforeAll(async () => {
  [g, issuer] = await Promise.all([google(), emailIssuer()]);
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

async function tab(browser = new Browser(), o: Parameters<typeof readyTab>[1] = {}): Promise<Tab> {
  const t = await readyTab(browser, { googleJwk: g.jwk, ...o });
  tabs.push(t);
  return t;
}

const CLIENT_STAGES = new Set(['open', 'wait', 'port']);
const VAULT_STAGES = LOGIN_TIMING_STAGES.filter((s) => !CLIENT_STAGES.has(s));
const MARK_NAMES: readonly string[] = Object.values(SIGNIN_MARKS);
const near = (got: number, want: number): void => expect(Math.abs(got - want)).toBeLessThan(1e-6);
/** The vault's sign-in marks among everything `performance.mark` was called with (the early part sets its own). */
const signinMarks = (spy: { mock: { calls: unknown[][] } }): string[] => spy.mock.calls.map((c) => c[0] as string).filter((n) => n.startsWith('hana-signin:'));

/** A Google sign-in as the sign-in window relays it under token_first: the ID token, then the access token in slot 1. */
async function googleWithSlot1(t: Tab, o: { matchDelayMs?: number } = {}) {
  if (o.matchDelayMs !== undefined) {
    const ms = o.matchDelayMs;
    t.browser.backend.googleMatch = async () => {
      await new Promise((r) => setTimeout(r, ms));
      return { decision: 'none', googleHosted: true, linkable: true };
    };
  }
  const pending = t.request('hana_login', { method: 'google' });
  const run = await popupHello(t);
  const relayKey = run.params.relayKey as Uint8Array;
  const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
  const { id } = followSlot(run.params.followKey as Uint8Array, 1);
  await t.browser.backend.writeRelay(id, relayKey, { accessToken: ACCESS_TOKEN } as RelayPayload);
  await t.browser.backend.writeRelay(run.params.relayId as string, relayKey, { idToken: token, access: 'follow' } as RelayPayload);
  return { reply: await pending, run, token };
}

describe('the first Google leg’s durations (firstLoad, firstPrep)', () => {
  it('are popup stages: taken out of `google`, and the stages still add up to the vault’s total', async () => {
    expect(POPUP_STAGES).toContain('firstLoad');
    expect(POPUP_STAGES).toContain('firstPrep');
    const popup = { authCheck: 0.03, firstLoad: 0.02, firstPrep: 0.015, callbackRedirect: 0.01, callbackFetch: 0.02, callbackBoot: 0.01, callbackPrep: 0.005 };
    const browser = new Browser();
    browser.backend.popupTimings = popup;
    const t = await tab(browser);
    const timings = ((await login(t, g)).reply.result as { timings: Record<string, number> }).timings;
    expect(timings).toMatchObject(popup);
    near(stageSum(timings, VAULT_STAGES), timings.vault!);
    // In the order a person reads them: the first leg before the callback's own.
    expect(LOGIN_TIMING_STAGES.indexOf('firstPrep')).toBeLessThan(LOGIN_TIMING_STAGES.indexOf('callbackRedirect'));
    expect(LOGIN_TIMING_STAGES.indexOf('google')).toBeLessThan(LOGIN_TIMING_STAGES.indexOf('firstLoad'));
  });

  it('a sign-in window that sends neither (one Google answer, or a build before this one) changes nothing', async () => {
    const browser = new Browser();
    browser.backend.popupTimings = { authCheck: 0.03, callbackPrep: 0.005 };
    const t = await tab(browser);
    const timings = ((await login(t, g)).reply.result as { timings: Record<string, number> }).timings;
    expect(timings).not.toHaveProperty('firstLoad');
    expect(timings).not.toHaveProperty('firstPrep');
    near(stageSum(timings, VAULT_STAGES), timings.vault!);
  });
});

describe('the issuer as the browser sees it (accessRead, matchRtt)', () => {
  it('a Google sign-in in an app with email login reports both, as details inside `verify`, never added to the total', async () => {
    const browser = new Browser();
    enableEmail(browser.backend, issuer);
    const t = await tab(browser, { env: EMAIL_ENV });
    const { reply, run, token } = await googleWithSlot1(t, { matchDelayMs: 40 });
    expect(reply.error).toBeUndefined();
    const timings = (reply.result as { timings: Record<string, number> }).timings;
    expect(browser.backend.matchCalls).toHaveLength(1);
    expect(LOGIN_TIMING_DETAILS).toContain('accessRead');
    expect(LOGIN_TIMING_DETAILS).toContain('matchRtt');
    expect(LOGIN_TIMING_STAGES).not.toContain('accessRead');
    expect(LOGIN_TIMING_STAGES).not.toContain('matchRtt');
    // The issuer took at least its 40 ms, all of it inside `verify`.
    expect(timings.matchRtt!).toBeGreaterThanOrEqual(35);
    expect(timings.matchRtt!).toBeLessThanOrEqual(timings.verify!);
    expect(timings.accessRead!).toBeGreaterThanOrEqual(0);
    expect(timings.accessRead! + timings.matchRtt!).toBeLessThanOrEqual(timings.verify! + 1e-6);
    near(stageSum(timings, VAULT_STAGES), timings.vault!);
    // Names and numbers only.
    expect(isTimings(timings)).toBe(true);
    for (const k of Object.keys(timings)) expect([...LOGIN_TIMING_STAGES, ...LOGIN_TIMING_DETAILS]).toContain(k);
    const text = JSON.stringify(timings);
    for (const secret of [token, SUB, ACCESS_TOKEN, run.params.relayId as string, run.params.nonce as string, toHex(run.params.relayKey as Uint8Array), toHex(run.params.followKey as Uint8Array)]) expect(text).not.toContain(secret);
  });

  it('an issuer that can’t answer still reports the time it took (the sign-in goes on for a wallet that exists, D255)', async () => {
    const browser = new Browser();
    enableEmail(browser.backend, issuer);
    const t = await tab(browser, { env: EMAIL_ENV });
    // A first sign-in opens the wallet, so the next one may go on without the issuer.
    expect((await googleWithSlot1(t)).reply.error).toBeUndefined();
    browser.backend.googleMatch = async () => {
      await new Promise((r) => setTimeout(r, 30));
      return new Response(JSON.stringify({ error: 'x', code: 'bad_request', requestId: 'r' }), { status: 400, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } });
    };
    const again = await googleWithSlot1(t);
    expect(again.reply.error).toBeUndefined();
    const timings = (again.reply.result as { timings: Record<string, number> }).timings;
    expect(timings.matchRtt!).toBeGreaterThanOrEqual(25);
    expect(timings).toHaveProperty('accessRead');
  });

  it('a Google-only app and an email sign-in have neither', async () => {
    const plain = await tab();
    const a = ((await login(plain, g)).reply.result as { timings: Record<string, number> }).timings;
    expect(a).not.toHaveProperty('matchRtt');
    expect(a).not.toHaveProperty('accessRead');

    const browser = new Browser();
    enableEmail(browser.backend, issuer);
    const t = await tab(browser, { env: EMAIL_ENV });
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await deliverEmailToken(t, issuer, run);
    const b = ((await pending).result as { timings: Record<string, number> }).timings;
    expect(b).not.toHaveProperty('matchRtt');
    expect(b).not.toHaveProperty('accessRead');
    expect(browser.backend.matchCalls).toHaveLength(0);
  });
});

describe('the vault’s marks (hana-signin:*)', () => {
  it('are fixed names in the style of hana-early:*, each one once', () => {
    expect(Object.isFrozen(SIGNIN_MARKS)).toBe(true);
    expect(new Set(MARK_NAMES).size).toBe(MARK_NAMES.length);
    for (const name of MARK_NAMES) expect(name).toMatch(/^hana-signin:[a-z0-9]+(-[a-z0-9]+)*$/u);
  });

  it('a Google sign-in in an app with email login: the token, slot 1’s answer, google-match sent and answered, in that order', async () => {
    const spy = vi.spyOn(globalThis.performance, 'mark');
    const browser = new Browser();
    enableEmail(browser.backend, issuer);
    const t = await tab(browser, { env: EMAIL_ENV });
    expect((await googleWithSlot1(t)).reply.error).toBeUndefined();
    expect(signinMarks(spy)).toEqual(['hana-signin:token', 'hana-signin:access-read', 'hana-signin:match', 'hana-signin:matched']);
    // Only ever a name: no second argument (no detail object), nothing that isn't one of the fixed names.
    for (const call of spy.mock.calls.filter((c) => String(c[0]).startsWith('hana-signin:'))) {
      expect(call).toHaveLength(1);
      expect(MARK_NAMES).toContain(call[0]);
    }
  });

  it('a Google-only app, pk_live_ too: the token’s mark alone, and no timings for the live app', async () => {
    const spy = vi.spyOn(globalThis.performance, 'mark');
    const t = await tab(new Browser(), { config: makeConfig({ publishableKey: 'pk_live_1111111111111111111111' }) });
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    expect(reply.result).not.toHaveProperty('timings');
    expect(signinMarks(spy)).toEqual(['hana-signin:token']);
  });

  it('D1006: an app without email login whose sign-in is recorded: the token, then google-record sent and answered (or failed)', async () => {
    for (const answer of [undefined, () => apiError(500, 'internal')]) {
      const spy = vi.spyOn(globalThis.performance, 'mark');
      const browser = new Browser();
      if (answer) browser.backend.googleRecord = answer;
      const t = await tab(browser, { env: EMAIL_ENV });
      expect((await googleWithSlot1(t)).reply.error).toBeUndefined();
      await t.waitUntil(() => signinMarks(spy).includes('hana-signin:recorded'), 'the record’s answer');
      expect(signinMarks(spy)).toEqual(['hana-signin:token', 'hana-signin:record', 'hana-signin:recorded']);
      for (const call of spy.mock.calls.filter((c) => String(c[0]).startsWith('hana-signin:'))) expect(call).toHaveLength(1);
      spy.mockRestore();
    }
  });

  it('a browser whose User Timing throws signs in the same', async () => {
    vi.spyOn(globalThis.performance, 'mark').mockImplementation(() => {
      throw new Error('no User Timing here');
    });
    const browser = new Browser();
    enableEmail(browser.backend, issuer);
    const t = await tab(browser, { env: EMAIL_ENV });
    const { reply } = await googleWithSlot1(t);
    expect(reply.error).toBeUndefined();
    expect(browser.backend.matchCalls.map((m) => m.accessToken)).toEqual([ACCESS_TOKEN]);
  });
});
