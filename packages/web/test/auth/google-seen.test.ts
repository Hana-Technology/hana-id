// @vitest-environment happy-dom
// The head start of a first Google sign-in (auth/google-seen.ts, auth/callback-page.ts): Google's access token goes to the
// email issuer before the callback asks anything else, in both orders, and never holds, changes or fails the sign-in.
import { followSlot, relayIdFor } from '@hana-id/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthApi } from '../../src/auth/api.ts';
import { type CallbackPageDeps, runCallbackPage } from '../../src/auth/callback-page.ts';
import { sendGoogleSeen } from '../../src/auth/google-seen.ts';
import { type FollowEntry, storeLoginEntry } from '../../src/auth/login-storage.ts';
import { CLIENT_ID, FakeWindow, resetDom } from './helpers.ts';

const ISSUER = 'https://issuer.hana-auth.test';
const ACCESS = 'ya29.head-start';
const SUBJECT = '110248495921238986420';
const bytes = (n: number) => new Uint8Array(32).fill(n);
const state = relayIdFor(bytes(1));
const slot1 = followSlot(bytes(3), 1).id;

beforeEach(() => resetDom());

/** One callback load with `entry` stored for its state; `calls` is what left the window, in order. */
async function load(entry: FollowEntry, hash: string, googleSeen?: CallbackPageDeps['googleSeen'], at = state) {
  const calls: string[] = [];
  const win = new FakeWindow('/login/callback', '', hash);
  storeLoginEntry(win.sessionStorage, at, bytes(2), 1_800_000_000_000, undefined, entry);
  const api = {
    writeRelay: vi.fn(async (id: string) => {
      calls.push(id === slot1 ? 'slot1' : id === state ? 'login' : 'other');
    }),
  } as unknown as AuthApi;
  const outcome = await runCallbackPage({
    win,
    api,
    authOrigin: 'https://auth.hana-auth.test',
    now: () => 1_800_000_000_000,
    markers: null,
    tokenInfo: async () => {
      calls.push('tokeninfo');
      return { ok: true, sub: SUBJECT };
    },
    ...(googleSeen
      ? {
          googleSeen: (t: string) => {
            calls.push(`seen ${t}`);
            googleSeen(t);
          },
        }
      : {}),
  });
  return { calls, outcome, assigned: win.location.assigned };
}
const first: FollowEntry = { followKey: bytes(3), clientId: CLIENT_ID, tokenFirst: true, nonce: 'N'.repeat(43) };

describe('when it is sent', () => {
  it('access token first: before tokeninfo and slot 1, with and without email login', async () => {
    for (const entry of [first, { ...first, record: true }]) {
      resetDom();
      const r = await load(entry, `#access_token=${ACCESS}&state=${state}`, () => undefined);
      expect(r.calls).toEqual([`seen ${ACCESS}`, 'tokeninfo', 'slot1']);
      expect(r.outcome).toBe('relayed');
    }
  });

  it('sign-in first: with the second answer, before slot 1', async () => {
    const r = await load({ followKey: bytes(3), clientId: CLIENT_ID, signinFirst: true, leg: 'access', home: state, next: 2, loginHint: SUBJECT }, `#access_token=${ACCESS}&state=${slot1}`, () => undefined, slot1);
    expect(r.calls).toEqual([`seen ${ACCESS}`, 'slot1']);
  });

  it('never for an ID token, an error, or an answer to a sign-in this window doesn’t hold', async () => {
    const seen = vi.fn();
    await load({ ...first, leg: 'id', loginHint: SUBJECT }, `#error=access_denied&state=${state}`, seen);
    resetDom();
    await load({ ...first, leg: 'id', loginHint: SUBJECT, interactive: true }, `#id_token=a.b.c&state=${state}`, seen);
    resetDom();
    await load(first, `#access_token=${ACCESS}&state=${'x'.repeat(43)}`, seen);
    expect(seen).not.toHaveBeenCalled();
  });

  it('changes nothing else: the same requests and the same next page as without it', async () => {
    const without = await load(first, `#access_token=${ACCESS}&state=${state}`);
    resetDom();
    const lost = await load(first, `#access_token=${ACCESS}&state=${state}`, (t) => sendGoogleSeen(ISSUER, t, (() => new Promise(() => undefined)) as never));
    expect(lost.calls.slice(1)).toEqual(without.calls);
    expect(lost.assigned).toEqual(without.assigned);
    expect(lost.outcome).toBe(without.outcome);
  });
});

describe('sendGoogleSeen', () => {
  it('posts the access token and nothing else, kept alive past the page, with no cookies or referrer', () => {
    const f = vi.fn(async () => new Response('{"accepted":true}', { status: 202 }));
    sendGoogleSeen(`${ISSUER}/v1/email`, ACCESS, f as never);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${ISSUER}/v1/email/google-seen`);
    expect(init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', headers: { 'content-type': 'application/json' } });
    expect(JSON.parse(init.body as string)).toEqual({ accessToken: ACCESS });
  });

  it('says nothing about a refusal, a lost request or a fetch that throws', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    sendGoogleSeen(ISSUER, ACCESS, (async () => new Response('', { status: 429 })) as never);
    sendGoogleSeen(ISSUER, ACCESS, (async () => Promise.reject(new TypeError('Failed to fetch'))) as never);
    sendGoogleSeen(ISSUER, ACCESS, (() => {
      throw new TypeError('keepalive');
    }) as never);
    sendGoogleSeen('not a url', ACCESS);
    await new Promise((r) => setTimeout(r, 10));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});
