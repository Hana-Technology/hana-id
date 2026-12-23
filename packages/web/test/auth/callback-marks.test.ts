// @vitest-environment happy-dom
// D994, measuring a sign-in from the callback page (auth/callback-page.ts): the User Timing marks each run sets
// (`hana-signin:*`, fixed names and nothing else), and a pk_test_ app's first leg under token_first, whose two durations
// (`firstLoad`, `firstPrep`) ride in the next leg's stored entry and on to the vault beside the callback's own stages,
// inside the relay's limit of eight. A pk_live_ app's sign-in carries none; no mark or timing holds a token, a `sub`, a
// slot or a key.
import { ApiError, type RelayCiphertext, RELAY_TIMINGS_MAX_KEYS, decryptRelayPayload, followSlot, isRelayPayload, relayIdFor, toHex } from '@hana-id/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthApi } from '../../src/auth/api.ts';
import { CALLBACK_MARKS, type CallbackMark, type CallbackPageDeps, firstLegTimings, runCallbackPage } from '../../src/auth/callback-page.ts';
import type { AccessTokenSub } from '../../src/auth/google.ts';
import { LOGIN_ENTRY_PREFIX, fitRelayTimings, storeLoginEntry } from '../../src/auth/login-storage.ts';
import { CLIENT_ID, FakeWindow, resetDom } from './helpers.ts';

const NOW = 1_800_000_000_000;
const AUTH = 'https://auth.hana-auth.test';
const SUBJECT = '110248495921238986420';
const NONCE = 'N'.repeat(43);
const ACCESS = 'ya29.marks-first-leg';
const jwt = (claims: Record<string, unknown>) => [{ alg: 'RS256' }, claims].map((p) => Buffer.from(JSON.stringify(p)).toString('base64url')).concat('c2ln').join('.');
/** A JWT-shaped placeholder (built at runtime: no token-like literal in the source). */
const GTOKEN = jwt({ iss: 'https://accounts.google.com', aud: CLIENT_ID, azp: CLIENT_ID, sub: SUBJECT, nonce: NONCE, iat: 1, exp: 2 });
const MARK_NAMES: readonly string[] = Object.values(CALLBACK_MARKS);

beforeEach(() => resetDom());
afterEach(() => vi.restoreAllMocks());

function api(write?: AuthApi['writeRelay']): AuthApi & { writeRelay: ReturnType<typeof vi.fn> } {
  return { getApp: vi.fn(), writeRelay: vi.fn(write ?? (async () => {})), readRelay: vi.fn(), login: vi.fn() } as never;
}

/** A token_first login /login started (a pk_test_ app's entry carries /login's timings), back from Google's first request. */
function started(timings: Record<string, number> | null, extra: Parameters<typeof storeLoginEntry>[5] = {}, hash: (state: string) => string = (st) => `#access_token=${ACCESS}&state=${st}`) {
  const state = relayIdFor(crypto.getRandomValues(new Uint8Array(32)));
  const relayKey = crypto.getRandomValues(new Uint8Array(32));
  const followKey = crypto.getRandomValues(new Uint8Array(32));
  const win = new FakeWindow('/login/callback', '', hash(state));
  storeLoginEntry(win.sessionStorage, state, Uint8Array.from(relayKey), NOW, timings ?? undefined, { followKey: Uint8Array.from(followKey), clientId: CLIENT_ID, tokenFirst: true, nonce: NONCE, ...extra });
  return { state, relayKey, followKey, win, slot1: followSlot(followKey, 1).id };
}

const tokenInfo = (r: AccessTokenSub = { ok: true, sub: SUBJECT }) => vi.fn(async () => r);
/** One load of the page: its own clock starts again (700, then +5 a reading), its navigation as given. */
function run(win: FakeWindow, a: ReturnType<typeof api>, o: Partial<CallbackPageDeps> = {}) {
  let t = 700;
  return runCallbackPage({ win, api: a, now: () => NOW, authOrigin: AUTH, tokenInfo: tokenInfo(), perfNow: () => (t += 5), navigation: () => ({ fetchStart: 400, responseEnd: 650 }), ...o });
}
const entryOf = (win: FakeWindow, state: string) => JSON.parse(win.sessionStorage.getItem(LOGIN_ENTRY_PREFIX + state)!) as { t?: Record<string, number> };
const relayedTo = async (s: { relayKey: Uint8Array; state: string }, a: ReturnType<typeof api>) => {
  const call = a.writeRelay.mock.calls.find((c) => c[0] === s.state);
  return (await decryptRelayPayload(s.relayKey, s.state, call?.[1] as RelayCiphertext)) as { idToken?: string; error?: string; timings?: Record<string, number> };
};

describe('firstLegTimings and fitRelayTimings', () => {
  it('firstLoad is the navigation’s start to the script, firstPrep the script to the stored entry; no navigation timing, no firstLoad', () => {
    expect(firstLegTimings({ fetchStart: 400, responseEnd: 650 }, 705, 1_000)).toEqual({ firstLoad: 705, firstPrep: 295 });
    expect(firstLegTimings(null, 705, 1_000)).toEqual({ firstPrep: 295 });
    // A navigation entry that isn't filled in yet (responseEnd 0), or a clock that ran backwards: never a negative value.
    expect(firstLegTimings({ fetchStart: 400, responseEnd: 0 }, 705, 700)).toEqual({ firstPrep: 0 });
  });

  it('a record within the relay’s limit is left alone; over it the first leg’s two go first, then the last ones', () => {
    const eight = { authCheck: 1, choose: 2, firstLoad: 3, firstPrep: 4, callbackRedirect: 5, callbackFetch: 6, callbackBoot: 7, callbackPrep: 8 };
    expect(Object.keys(eight)).toHaveLength(RELAY_TIMINGS_MAX_KEYS);
    expect(fitRelayTimings(eight)).toBe(eight);
    const nine = { ...eight, emailLoad: 9 };
    expect(fitRelayTimings(nine)).toEqual({ authCheck: 1, choose: 2, callbackRedirect: 5, callbackFetch: 6, callbackBoot: 7, callbackPrep: 8, emailLoad: 9 });
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${'abcdefghijkl'[i]}`, i]));
    const fitted = fitRelayTimings(many);
    expect(Object.keys(fitted)).toEqual(Object.keys(many).slice(0, RELAY_TIMINGS_MAX_KEYS));
    expect(isRelayPayload({ error: 'access_denied', timings: fitted })).toBe(true);
  });
});

describe('a pk_test_ app’s first leg (token_first): its two durations reach the vault with the ID token', () => {
  it('the ID leg’s entry carries /login’s timings with firstLoad and firstPrep; the token’s slot then holds all eight', async () => {
    const s = started({ authCheck: 310, choose: 900 });
    const a = api();
    expect(await run(s.win, a)).toBe('relayed');
    // This load's clock: the script ran at 705 (its navigation started at 0), the entry was stored at 710.
    expect(entryOf(s.win, s.state).t).toEqual({ authCheck: 310, choose: 900, firstLoad: 705, firstPrep: 5 });
    // Google's second answer: a new load, a new clock.
    s.win.location.hash = `#id_token=${GTOKEN}&state=${s.state}`;
    expect(await run(s.win, a)).toBe('relayed');
    const relayed = await relayedTo(s, a);
    expect(relayed).toEqual({
      idToken: GTOKEN,
      access: 'follow',
      timings: { authCheck: 310, choose: 900, firstLoad: 705, firstPrep: 5, callbackRedirect: 400, callbackFetch: 250, callbackBoot: 55, callbackPrep: 5 },
    });
    expect(Object.keys(relayed.timings!)).toHaveLength(RELAY_TIMINGS_MAX_KEYS);
    // Names and numbers only: nothing of either token, the account, the slots or the keys.
    const text = JSON.stringify(relayed.timings) + JSON.stringify(entryOf(s.win, s.state).t ?? {});
    for (const secret of [ACCESS, SUBJECT, s.state, s.slot1, GTOKEN.split('.')[1]!, toHex(s.relayKey), toHex(s.followKey)]) expect(text).not.toContain(secret);
  });

  it('firstPrep covers tokeninfo and the write to slot 1, which run side by side: it is the longer of the two, not their sum', async () => {
    const s = started({ authCheck: 310 });
    let t = 1_000;
    const clock = () => t;
    // Each call ends at its own time on the page's clock, whichever order they answer in.
    const a = api(async () => {
      t = Math.max(t, 1_280);
    });
    const ti = vi.fn(async (): Promise<AccessTokenSub> => {
      t = Math.max(t, 1_170);
      return { ok: true, sub: SUBJECT };
    });
    expect(await run(s.win, a, { perfNow: clock, tokenInfo: ti })).toBe('relayed');
    expect(entryOf(s.win, s.state).t).toEqual({ authCheck: 310, firstLoad: 1_000, firstPrep: 280 });
  });

  it('a browser without navigation timing reports firstPrep alone', async () => {
    const s = started({ authCheck: 310 });
    expect(await run(s.win, api(), { navigation: () => null })).toBe('relayed');
    expect(entryOf(s.win, s.state).t).toEqual({ authCheck: 310, firstPrep: 5 });
  });

  it('a pk_live_ app (no stored timings) carries nothing, on either leg', async () => {
    const s = started(null);
    const a = api();
    expect(await run(s.win, a)).toBe('relayed');
    expect(entryOf(s.win, s.state).t).toBeUndefined();
    s.win.location.hash = `#id_token=${GTOKEN}&state=${s.state}`;
    expect(await run(s.win, a)).toBe('relayed');
    expect(await relayedTo(s, a)).toEqual({ idToken: GTOKEN, access: 'follow' });
  });

  it('D273’s interactive retry keeps the first leg’s values for the answer that is relayed', async () => {
    const s = started({ authCheck: 310 });
    const a = api();
    await run(s.win, a);
    s.win.location.hash = `#error=interaction_required&state=${s.state}`;
    expect(await run(s.win, a)).toBe('relayed');
    expect(entryOf(s.win, s.state).t).toEqual({ authCheck: 310, firstLoad: 705, firstPrep: 5 });
    s.win.location.hash = `#id_token=${GTOKEN}&state=${s.state}`;
    expect(await run(s.win, a)).toBe('relayed');
    expect((await relayedTo(s, a)).timings).toEqual({ authCheck: 310, firstLoad: 705, firstPrep: 5, callbackRedirect: 400, callbackFetch: 250, callbackBoot: 55, callbackPrep: 5 });
  });

  it('a record-only login whose tokeninfo failed carries them to batch B’s request too', async () => {
    const s = started({ authCheck: 310 }, { record: true });
    const a = api();
    expect(await run(s.win, a, { tokenInfo: tokenInfo({ ok: false, reason: 'unavailable' }) })).toBe('relayed');
    expect(entryOf(s.win, s.state).t).toEqual({ authCheck: 310, firstLoad: 705, firstPrep: 5 });
    s.win.location.hash = `#id_token=${GTOKEN}&state=${s.state}`;
    expect(await run(s.win, a)).toBe('relayed');
    expect(await relayedTo(s, a)).toEqual({ idToken: GTOKEN, timings: { authCheck: 310, firstLoad: 705, firstPrep: 5, callbackRedirect: 400, callbackFetch: 250, callbackBoot: 55, callbackPrep: 5 } });
  });

  it('more timings than the relay takes never cost the sign-in: the first leg’s two are dropped and the token is relayed', async () => {
    // An entry that already holds three of /login's and the email step's (as a build ahead of this one might store).
    const s = started({ authCheck: 310, choose: 900, emailLoad: 40 });
    const a = api();
    await run(s.win, a);
    expect(Object.keys(entryOf(s.win, s.state).t!)).toEqual(['authCheck', 'choose', 'emailLoad', 'firstLoad', 'firstPrep']);
    s.win.location.hash = `#id_token=${GTOKEN}&state=${s.state}`;
    expect(await run(s.win, a)).toBe('relayed');
    const relayed = await relayedTo(s, a);
    expect(relayed.idToken).toBe(GTOKEN);
    expect(relayed.timings).toEqual({ authCheck: 310, choose: 900, emailLoad: 40, callbackRedirect: 400, callbackFetch: 250, callbackBoot: 55, callbackPrep: 5 });
  });
});

describe('the callback page’s marks (hana-signin:*)', () => {
  const recorded = () => {
    const marks: CallbackMark[] = [];
    return { marks, mark: (name: CallbackMark) => void marks.push(name) };
  };

  it('are fixed names in the style of hana-early:*, each one once', () => {
    expect(new Set(MARK_NAMES).size).toBe(MARK_NAMES.length);
    for (const name of MARK_NAMES) expect(name).toMatch(/^hana-signin:[a-z0-9]+(-[a-z0-9]+)*$/u);
    expect(Object.isFrozen(CALLBACK_MARKS)).toBe(true);
  });

  it('the first leg: the page, tokeninfo asked and slot 1 sent side by side, each answered, then leaving for Google', async () => {
    const s = started(null);
    const r = recorded();
    expect(await run(s.win, api(), { mark: r.mark })).toBe('relayed');
    expect(r.marks.slice(0, 3)).toEqual(['hana-signin:callback', 'hana-signin:tokeninfo', 'hana-signin:slot1']);
    // The two answers in whichever order they came; nothing after them but leaving.
    expect([...r.marks.slice(3, 5)].sort()).toEqual(['hana-signin:slot1-done', 'hana-signin:tokeninfo-done']);
    expect(r.marks.slice(5)).toEqual(['hana-signin:to-google']);
  });

  it('the head start, where there is an email issuer: marked as it is sent, before tokeninfo; the ID token’s leg has none', async () => {
    const s = started(null);
    const r = recorded();
    const googleSeen = vi.fn();
    expect(await run(s.win, api(), { mark: r.mark, googleSeen })).toBe('relayed');
    expect(r.marks.slice(0, 4)).toEqual(['hana-signin:callback', 'hana-signin:google-seen', 'hana-signin:tokeninfo', 'hana-signin:slot1']);
    expect(googleSeen).toHaveBeenCalledTimes(1);
    s.win.location.hash = `#id_token=${GTOKEN}&state=${s.state}`;
    const id = recorded();
    expect(await run(s.win, api(), { mark: id.mark, googleSeen })).toBe('relayed');
    expect(id.marks).toEqual(['hana-signin:callback', 'hana-signin:relay', 'hana-signin:relayed']);
  });

  it('the leg that relays: the page, the relay write sent and taken; a refused write has no `relayed`', async () => {
    const s = started(null, { leg: 'id', loginHint: SUBJECT }, (st) => `#id_token=${GTOKEN}&state=${st}`);
    const r = recorded();
    expect(await run(s.win, api(), { mark: r.mark })).toBe('relayed');
    expect(r.marks).toEqual(['hana-signin:callback', 'hana-signin:relay', 'hana-signin:relayed']);
    resetDom();
    const f = started(null, { leg: 'id', loginHint: SUBJECT }, (st) => `#id_token=${GTOKEN}&state=${st}`);
    const failed = recorded();
    expect(
      await run(
        f.win,
        api(async () => {
          // A refusal (an HTTP answer): a write with no answer waits on "Try again" instead (D1118, relay-try-again.test.ts).
          throw new ApiError(429, 'rate_limited', 'slow down', null, null);
        }),
        { mark: failed.mark },
      ),
    ).toBe('relay_failed');
    expect(failed.marks).toEqual(['hana-signin:callback', 'hana-signin:relay']);
  });

  it('a mark is only ever given one fixed name: never the token, the account, a slot or a key', async () => {
    const s = started({ authCheck: 310 });
    const mark = vi.fn();
    const a = api();
    await run(s.win, a, { mark });
    s.win.location.hash = `#id_token=${GTOKEN}&state=${s.state}`;
    await run(s.win, a, { mark });
    expect(mark.mock.calls.length).toBeGreaterThan(6);
    for (const args of mark.mock.calls) {
      expect(args).toHaveLength(1);
      expect(MARK_NAMES).toContain(args[0]);
    }
  });

  it('by default they go to the page’s own User Timing, with nothing but the name', async () => {
    const spy = vi.spyOn(globalThis.performance, 'mark');
    const s = started(null);
    expect(await run(s.win, api())).toBe('relayed');
    expect(spy.mock.calls.map((c) => c.length)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(spy.mock.calls.map((c) => c[0]).sort()).toEqual(['hana-signin:callback', 'hana-signin:slot1', 'hana-signin:slot1-done', 'hana-signin:to-google', 'hana-signin:tokeninfo', 'hana-signin:tokeninfo-done']);
  });

  it('a mark that throws changes nothing: the same writes, the same entry, the same request to Google', async () => {
    const quiet = started({ authCheck: 310 });
    const a = api();
    expect(await run(quiet.win, a, { mark: () => undefined })).toBe('relayed');
    const quietEntry = entryOf(quiet.win, quiet.state).t;
    resetDom();
    const loud = started({ authCheck: 310 });
    const b = api();
    expect(
      await run(loud.win, b, {
        mark: () => {
          throw new Error('no User Timing here');
        },
      }),
    ).toBe('relayed');
    expect(b.writeRelay.mock.calls.map((c) => c[0])).toEqual([loud.slot1]);
    expect(a.writeRelay.mock.calls.map((c) => c[0])).toEqual([quiet.slot1]);
    expect(entryOf(loud.win, loud.state).t).toEqual(quietEntry);
    expect(quietEntry).toEqual({ authCheck: 310, firstLoad: 705, firstPrep: 5 });
    expect(new URL(loud.win.location.assigned[0]!).searchParams.get('login_hint')).toBe(SUBJECT);
    expect(loud.win.location.assigned).toHaveLength(1);
  });
});
