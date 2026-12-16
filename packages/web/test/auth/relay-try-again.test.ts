// @vitest-environment happy-dom
// D1118 Part B: /login/callback's relay write when it gets no HTTP answer. writeRelay sends it once more after 1 s
// (relay-resend.test.ts); when that gets none either, the window shows "Couldn’t load." with "Try again", and the button
// sends the same ciphertext again. The login's keys are zeroed once the write succeeds, or when the window goes away,
// never at the first failure. An HTTP answer keeps the screens it always had (callback-page.test.ts "stays open on").
import { ApiError, type RelayCiphertext, decryptRelayPayload, followSlot, relayIdFor, toHex } from '@hana-id/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AuthApi, authApi } from '../../src/auth/api.ts';
import { runCallbackPage } from '../../src/auth/callback-page.ts';
import { LOAD_FAILED_TEXT } from '../../src/auth/load-watch.ts';
import { ZeroedKeyError, liveFollowSlot, storeLoginEntry, takeLoginEntry } from '../../src/auth/login-storage.ts';
import { CLIENT_ID, FakeWindow, pageText, resetDom } from './helpers.ts';

const NOW = 1_800_000_000_000;
/** A JWT-shaped placeholder (not a real token; built at runtime so no token-like literal sits in the source). */
const TOKEN = [{ alg: 'RS256' }, { sub: '1' }].map((p) => Buffer.from(JSON.stringify(p)).toString('base64url')).concat('c2ln').join('.');
const API = 'https://api.test';

type Write = AuthApi['writeRelay'];
function api(write: Write): AuthApi & { writeRelay: ReturnType<typeof vi.fn> } {
  return {
    getApp: vi.fn(),
    writeRelay: vi.fn((relayId: string, value: RelayCiphertext) => {
      writeBegins();
      return write(relayId, value);
    }),
    readRelay: vi.fn(),
    login: vi.fn(),
  } as never;
}

/** A started login (the entry /login stored) and the callback window Google redirects to; `followKey` for an app with email. */
function started(opts: { follow?: boolean } = {}) {
  const state = relayIdFor(crypto.getRandomValues(new Uint8Array(32)));
  const relayKey = crypto.getRandomValues(new Uint8Array(32));
  const followKey = crypto.getRandomValues(new Uint8Array(32));
  const win = new FakeWindow('/login/callback', '', `#id_token=${TOKEN}&state=${state}`);
  storeLoginEntry(win.sessionStorage, state, relayKey, NOW, undefined, opts.follow ? { followKey, clientId: CLIENT_ID } : {});
  return { state, relayKey: Uint8Array.from(relayKey), followKey: Uint8Array.from(followKey), win };
}

const noAnswer = (): never => {
  throw new TypeError('Failed to fetch');
};
const tryAgain = (): HTMLButtonElement | null => document.getElementById('relay-try-again') as HTMLButtonElement | null;
const showsLine = (): boolean => pageText().includes(LOAD_FAILED_TEXT.line) && tryAgain()?.textContent === LOAD_FAILED_TEXT.button;

/**
 * Every 32-byte buffer zeroed since the first relay write began (by its bytes just before): the login's keys are zeroed
 * by fill(0). Taking the entry from storage zeroes its own copies earlier, so only zeroing after the write counts.
 */
let log: string[];
let since = -1;
const zeroed = { has: (hex: string): boolean => since >= 0 && log.slice(since).includes(hex) };
const writeBegins = (): void => {
  if (since < 0) since = log.length;
};
beforeEach(() => {
  resetDom();
  log = [];
  since = -1;
  const fill = Uint8Array.prototype.fill;
  vi.spyOn(Uint8Array.prototype, 'fill').mockImplementation(function (this: Uint8Array, ...args: unknown[]) {
    if (args[0] === 0 && args.length === 1 && this.length === 32) log.push(toHex(this));
    return (fill as (...a: unknown[]) => Uint8Array).apply(this, args);
  } as never);
});
afterEach(() => vi.restoreAllMocks());

describe('/login/callback: a relay write with no HTTP answer (D1118 Part B)', () => {
  it('two sends with no answer: the line and the button; the press sends the same ciphertext and the page goes on', async () => {
    const { state, relayKey, win } = started();
    const bodies: string[] = [];
    let answer: () => Response = noAnswer;
    const fetchFn = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return answer();
    }) as unknown as typeof fetch;
    const outcome = runCallbackPage({ win, api: authApi(API, fetchFn, async () => {}), now: () => NOW });
    await vi.waitFor(() => expect(showsLine()).toBe(true));
    // writeRelay's own resend happened; nothing more until the press.
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    expect(win.closed).toBe(false);
    expect(document.getElementById('relay-failed')?.getAttribute('role')).toBe('alert');
    expect(pageText()).not.toContain('couldn’t be reached');

    answer = () => new Response(null, { status: 204 });
    tryAgain()?.click();
    expect(await outcome).toBe('relayed');
    expect(win.closed).toBe(true);
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).toBe(bodies[0]);
    expect(await decryptRelayPayload(relayKey, state, JSON.parse(bodies[2] as string) as RelayCiphertext)).toEqual({ idToken: TOKEN });
    expect(pageText()).not.toContain(TOKEN);
  });

  it('the keys are zeroed after the write succeeds, not at the failure', async () => {
    const { relayKey, win } = started();
    let fail = true;
    const a = api(async () => {
      if (fail) noAnswer();
    });
    const outcome = runCallbackPage({ win, api: a, now: () => NOW });
    await vi.waitFor(() => expect(showsLine()).toBe(true));
    expect(zeroed.has(toHex(relayKey))).toBe(false);
    fail = false;
    tryAgain()?.click();
    expect(tryAgain()?.hasAttribute('disabled')).toBe(true);
    expect(await outcome).toBe('relayed');
    expect(zeroed.has(toHex(relayKey))).toBe(true);
    // The same ciphertext object each time: never encrypted again.
    expect(a.writeRelay).toHaveBeenCalledTimes(2);
    expect(a.writeRelay.mock.calls[1]?.[0]).toBe(a.writeRelay.mock.calls[0]?.[0]);
    expect(a.writeRelay.mock.calls[1]?.[1]).toBe(a.writeRelay.mock.calls[0]?.[1]);
    expect(win.listenerCount('pagehide')).toBe(0);
  });

  it('the window going away while it waits zeroes the keys', async () => {
    const { relayKey, followKey, win } = started({ follow: true });
    const a = api(async () => noAnswer());
    void runCallbackPage({ win, api: a, now: () => NOW });
    await vi.waitFor(() => expect(showsLine()).toBe(true));
    expect(zeroed.has(toHex(relayKey))).toBe(false);
    expect(zeroed.has(toHex(followKey))).toBe(false);
    win.dispatch('pagehide');
    expect(zeroed.has(toHex(relayKey))).toBe(true);
    expect(zeroed.has(toHex(followKey))).toBe(true);
    expect(a.writeRelay).toHaveBeenCalledTimes(1);
  });

  it('leaving ends the leg: pagehide, then a back/forward cache restore shows the dead end, no button, no resend', async () => {
    const { relayKey, followKey, state, win } = started({ follow: true });
    const a = api(async () => noAnswer());
    const outcome = runCallbackPage({ win, api: a, now: () => NOW });
    await vi.waitFor(() => expect(showsLine()).toBe(true));
    const stale = tryAgain();
    win.dispatch('pagehide', { persisted: true });
    // At once, before the page is frozen: the keys zeroed and the button gone.
    expect(zeroed.has(toHex(relayKey))).toBe(true);
    expect(zeroed.has(toHex(followKey))).toBe(true);
    expect(tryAgain()).toBeNull();
    expect(pageText()).toContain('couldn’t be reached');
    expect(await outcome).toBe('relay_failed');
    // Brought back from the cache: the dead end again, never the leg.
    win.dispatch('pageshow', { persisted: true });
    expect(tryAgain()).toBeNull();
    expect(showsLine()).toBe(false);
    expect(pageText()).toContain('couldn’t be reached');
    // A press on the old button (a handle kept from before) sends nothing.
    stale?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(a.writeRelay).toHaveBeenCalledTimes(1);
    // Nothing was stored for the next step, and the window went nowhere.
    expect(takeLoginEntry(win.sessionStorage, liveFollowSlot(followKey, 1).id, NOW)).toBeNull();
    expect(takeLoginEntry(win.sessionStorage, state, NOW)).toBeNull();
    expect(win.location.assigned).toEqual([]);
    expect(win.closed).toBe(false);
  });

  it('leaving while a press’s write is on its way: even if that write succeeds, the leg ends (no step on zeroed keys)', async () => {
    const { followKey, win } = started({ follow: true });
    let n = 0;
    let release: () => void = () => {};
    const a = api(() => {
      if (n++ === 0) noAnswer();
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    const outcome = runCallbackPage({ win, api: a, now: () => NOW });
    await vi.waitFor(() => expect(showsLine()).toBe(true));
    tryAgain()?.click();
    await vi.waitFor(() => expect(a.writeRelay).toHaveBeenCalledTimes(2));
    win.dispatch('pagehide', { persisted: true });
    release();
    expect(await outcome).toBe('relay_failed');
    expect(pageText()).toContain('couldn’t be reached');
    expect(takeLoginEntry(win.sessionStorage, liveFollowSlot(followKey, 1).id, NOW)).toBeNull();
    expect(win.location.assigned).toEqual([]);
    win.dispatch('pageshow', { persisted: true });
    expect(tryAgain()).toBeNull();
  });

  it('a pageshow that is not a restore, or one before any leave, changes nothing', async () => {
    const { win } = started();
    let fail = true;
    const a = api(async () => {
      if (fail) noAnswer();
    });
    const outcome = runCallbackPage({ win, api: a, now: () => NOW });
    await vi.waitFor(() => expect(showsLine()).toBe(true));
    win.dispatch('pageshow', { persisted: true });
    win.dispatch('pageshow', { persisted: false });
    expect(showsLine()).toBe(true);
    fail = false;
    tryAgain()?.click();
    expect(await outcome).toBe('relayed');
    expect(win.listenerCount('pagehide')).toBe(0);
    expect(win.listenerCount('pageshow')).toBe(0);
  });

  it('a press that gets no answer either: the line again, and the next press can still finish', async () => {
    const { win } = started();
    let fails = 2;
    const a = api(async () => {
      if (fails-- > 0) noAnswer();
    });
    const outcome = runCallbackPage({ win, api: a, now: () => NOW });
    await vi.waitFor(() => expect(showsLine()).toBe(true));
    tryAgain()?.click();
    await vi.waitFor(() => expect(a.writeRelay).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(tryAgain()?.hasAttribute('disabled')).toBe(false));
    expect(showsLine()).toBe(true);
    tryAgain()?.click();
    expect(await outcome).toBe('relayed');
    expect(a.writeRelay).toHaveBeenCalledTimes(3);
  });

  it('a press answered with an HTTP error: that error’s screen as before, and the keys are zeroed', async () => {
    const { relayKey, win } = started();
    let n = 0;
    const a = api(async () => {
      if (n++ === 0) noAnswer();
      throw new ApiError(409, 'relay_used', 'used', null, null);
    });
    const outcome = runCallbackPage({ win, api: a, now: () => NOW });
    await vi.waitFor(() => expect(showsLine()).toBe(true));
    tryAgain()?.click();
    expect(await outcome).toBe('relay_failed');
    expect(pageText()).toContain('already completed');
    expect(showsLine()).toBe(false);
    expect(zeroed.has(toHex(relayKey))).toBe(true);
    expect(win.closed).toBe(false);
  });

  it('an app with email: after the press, the next leg is stored under the login’s real keys (not zeroed ones)', async () => {
    const { relayKey, followKey, win } = started({ follow: true });
    let fail = true;
    const a = api(async () => {
      if (fail) noAnswer();
    });
    const outcome = runCallbackPage({ win, api: a, now: () => NOW });
    await vi.waitFor(() => expect(showsLine()).toBe(true));
    fail = false;
    tryAgain()?.click();
    expect(await outcome).toBe('relayed');
    // second_request: the silent email request's answer comes back to follow-up slot 1, its entry holding the relay key.
    expect(takeLoginEntry(win.sessionStorage, followSlot(followKey, 1).id, NOW)).toEqual(relayKey);
    expect(win.location.assigned).toHaveLength(1);
  });
});

describe('zeroed keys are refused (D1118 Part B review: the belt)', () => {
  const slot = 'q'.repeat(43);
  it('storeLoginEntry refuses an all-zero relayKey or followKey, and stores nothing', () => {
    const live = crypto.getRandomValues(new Uint8Array(32));
    expect(() => storeLoginEntry(window.sessionStorage, slot, new Uint8Array(32), NOW)).toThrow(ZeroedKeyError);
    expect(() => storeLoginEntry(window.sessionStorage, slot, live, NOW, undefined, { followKey: new Uint8Array(32) })).toThrow(ZeroedKeyError);
    expect(takeLoginEntry(window.sessionStorage, slot, NOW)).toBeNull();
    storeLoginEntry(window.sessionStorage, slot, live, NOW);
    expect(takeLoginEntry(window.sessionStorage, slot, NOW)).toEqual(live);
  });

  it('liveFollowSlot refuses an all-zero follow-up key; a live one gives core’s slot', () => {
    expect(() => liveFollowSlot(new Uint8Array(32), 1)).toThrow(ZeroedKeyError);
    const live = crypto.getRandomValues(new Uint8Array(32));
    expect(liveFollowSlot(live, 1)).toEqual(followSlot(live, 1));
  });

  it('the callback uses only the refusing forms (no bare followSlot)', async () => {
    const { readFileSync } = await import('node:fs');
    // The package's own directory (vitest runs there; happy-dom's import.meta.url is not a file URL).
    const src = readFileSync(`${process.cwd()}/src/auth/callback-page.ts`, 'utf8');
    expect(src).not.toMatch(/(?<![A-Za-z])followSlot\(/u);
    expect(src).toContain('liveFollowSlot(');
  });
});
