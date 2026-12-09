// @vitest-environment happy-dom
// D994 (cut 10): token_first's first leg asks Google's tokeninfo and writes the access token to follow-up slot 1 side
// by side, waits for both, and only then judges, in the order it always did (tokeninfo's answer first, then the
// write's). The one call the code before didn't make is slot 1's write for an access token tokeninfo then refuses or
// can't check: an encrypted value nothing reads (vault/slot1-never-read.test.ts is the vault's half).
import { ApiError, type RelayCiphertext, decryptRelayPayload, followSlot, relayIdFor } from '@hana-id/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthApi } from '../../src/auth/api.ts';
import { type CallbackPageDeps, runCallbackPage } from '../../src/auth/callback-page.ts';
import { type AccessTokenSub, GOOGLE_AUTH_URL } from '../../src/auth/google.ts';
import { LOGIN_ENTRY_PREFIX, storeLoginEntry } from '../../src/auth/login-storage.ts';
import { CLIENT_ID, FakeWindow, pageText, resetDom } from './helpers.ts';

const NOW = 1_800_000_000_000;
const AUTH = 'https://auth.hana-auth.test';
const SUBJECT = '110248495921238986420';
const NONCE = 'N'.repeat(43);
const ACCESS = 'ya29.side-by-side';
const jwt = (claims: Record<string, unknown>) => [{ alg: 'RS256' }, claims].map((p) => Buffer.from(JSON.stringify(p)).toString('base64url')).concat('c2ln').join('.');
/** A JWT-shaped placeholder (built at runtime: no token-like literal in the source). */
const GTOKEN = jwt({ iss: 'https://accounts.google.com', aud: CLIENT_ID, azp: CLIENT_ID, sub: SUBJECT, nonce: NONCE, iat: 1, exp: 2 });

beforeEach(() => resetDom());

/** A call the test answers when it chooses: `started` says the page made it. */
function held<T>() {
  let release!: (v: T) => void;
  let refuse!: (e: unknown) => void;
  const answer = new Promise<T>((res, rej) => {
    release = res;
    refuse = rej;
  });
  const call = vi.fn(() => answer);
  return { call, release, refuse, started: () => call.mock.calls.length > 0 };
}

type Api = AuthApi & { writeRelay: ReturnType<typeof vi.fn> };
const api = (write: AuthApi['writeRelay'] = async () => {}): Api => ({ getApp: vi.fn(), writeRelay: vi.fn(write), readRelay: vi.fn(), login: vi.fn() }) as never;

/** A token_first login /login started, back from Google's first request with the access token. */
function started(extra: Parameters<typeof storeLoginEntry>[5] = {}) {
  const state = relayIdFor(crypto.getRandomValues(new Uint8Array(32)));
  const relayKey = crypto.getRandomValues(new Uint8Array(32));
  const followKey = crypto.getRandomValues(new Uint8Array(32));
  const win = new FakeWindow('/login/callback', '', `#access_token=${ACCESS}&state=${state}`);
  storeLoginEntry(win.sessionStorage, state, Uint8Array.from(relayKey), NOW, undefined, { followKey: Uint8Array.from(followKey), clientId: CLIENT_ID, tokenFirst: true, nonce: NONCE, ...extra });
  return { state, relayKey, followKey, win, slot1: followSlot(followKey, 1).id };
}

const run = (win: FakeWindow, a: Api, o: Partial<CallbackPageDeps> = {}) => runCallbackPage({ win, api: a, now: () => NOW, authOrigin: AUTH, ...o });
const slots = (a: Api): string[] => a.writeRelay.mock.calls.map((c) => c[0] as string);
const valueAt = (key: Uint8Array, id: string, a: Api) => decryptRelayPayload(key, id, a.writeRelay.mock.calls.find((c) => c[0] === id)?.[1] as RelayCiphertext);
const entry = (win: FakeWindow, state: string) => win.sessionStorage.getItem(LOGIN_ENTRY_PREFIX + state);
/** Lets everything already answered run to its end (encryption is real WebCrypto: more than a microtask). */
const idle = () => new Promise((r) => setTimeout(r, 20));
const OK: AccessTokenSub = { ok: true, sub: SUBJECT };

// Each test answers the two calls in a chosen order: a pass on a second try would hide an ordering bug (D985).
describe('tokeninfo and slot 1’s write side by side', { retry: 0 }, () => {
  it('both leave before either is answered: the write doesn’t wait for tokeninfo, tokeninfo doesn’t wait for the write', async () => {
    const s = started();
    const info = held<AccessTokenSub>();
    const write = held<void>();
    const a = api(write.call);
    const done = run(s.win, a, { tokenInfo: info.call });
    await vi.waitFor(() => expect(info.started() && write.started()).toBe(true));
    expect(info.call).toHaveBeenCalledWith(ACCESS, CLIENT_ID);
    expect(slots(a)).toEqual([s.slot1]);
    // Neither answered: nothing judged, nothing stored for a next leg, no request to Google.
    await idle();
    expect(s.win.location.assigned).toEqual([]);
    expect(entry(s.win, s.state)).toBeNull();
    info.release(OK);
    write.release();
    expect(await done).toBe('relayed');
  });

  it.each([
    ['tokeninfo answers first', 'info'],
    ['the write is taken first', 'write'],
  ] as const)('%s: the page still waits for the other before it stores the next leg or leaves for Google', async (_, first) => {
    const s = started();
    const info = held<AccessTokenSub>();
    const write = held<void>();
    const a = api(write.call);
    const done = run(s.win, a, { tokenInfo: info.call });
    await vi.waitFor(() => expect(info.started() && write.started()).toBe(true));
    if (first === 'info') info.release(OK);
    else write.release();
    await idle();
    // The access token is never kept across Google's next page: no navigation until slot 1 has it and tokeninfo named the account.
    expect(s.win.location.assigned).toEqual([]);
    expect(entry(s.win, s.state)).toBeNull();
    if (first === 'info') write.release();
    else info.release(OK);
    expect(await done).toBe('relayed');
    expect(slots(a)).toEqual([s.slot1]);
    expect(await valueAt(s.relayKey, s.slot1, a)).toEqual({ accessToken: ACCESS });
    const q = new URL(s.win.location.assigned[0]!);
    expect(`${q.origin}${q.pathname}`).toBe(GOOGLE_AUTH_URL);
    expect(Object.fromEntries(q.searchParams)).toMatchObject({ response_type: 'id_token', scope: 'openid', nonce: NONCE, login_hint: SUBJECT, prompt: 'none', state: s.state });
    // The ID leg's entry; the access token is in no storage.
    expect(JSON.parse(entry(s.win, s.state)!)).toMatchObject({ leg: 'id', h: SUBJECT, tf: 1 });
    expect(entry(s.win, s.state)).not.toContain(ACCESS);
  });

  it.each<[string, AccessTokenSub, string]>([
    ['can’t be reached', { ok: false, reason: 'unavailable' }, 'tokeninfo_unavailable'],
    ['names another client', { ok: false, reason: 'wrong_client' }, 'tokeninfo_client_mismatch'],
    ['refuses the token', { ok: false, reason: 'invalid' }, 'tokeninfo_invalid'],
  ])('an app with email login, tokeninfo %s while the write is still on its way: the stop waits for the write, then ends the login as before', async (_, answer, code) => {
    const s = started();
    const write = held<void>();
    const a = api((id, value) => (id === s.slot1 ? write.call() : Promise.resolve(void value)));
    const done = run(s.win, a, { tokenInfo: vi.fn(async () => answer) });
    await vi.waitFor(() => expect(write.started()).toBe(true));
    await idle();
    // tokeninfo has answered; the write hasn't: the login's keys are still whole, nothing is said yet.
    expect(slots(a)).toEqual([s.slot1]);
    expect(pageText()).not.toContain('Error code');
    write.release();
    expect(await done).toBe('stopped');
    // The stop is encrypted under the login's key after the write ended (a key zeroed under it would not decrypt).
    expect(slots(a)).toEqual([s.slot1, s.state]);
    expect(await valueAt(s.relayKey, s.state, a)).toEqual({ error: code });
    expect(pageText()).toContain(`Error code (for support): ${code}`);
    expect(s.win.location.assigned).toEqual([]);
  });

  it('the write nothing reads: one encrypted value under the login’s own key, written once; the login can never relay an ID token after it', async () => {
    const s = started();
    const a = api();
    expect(await run(s.win, a, { tokenInfo: vi.fn(async (): Promise<AccessTokenSub> => ({ ok: false, reason: 'wrong_client' })) })).toBe('stopped');
    expect(slots(a).filter((id) => id === s.slot1)).toHaveLength(1);
    // What left the page for slot 1 is ciphertext: `{iv, ct}`, nothing of the token readable in it.
    const sent = a.writeRelay.mock.calls.find((c) => c[0] === s.slot1)?.[1] as RelayCiphertext;
    expect(Object.keys(sent).sort()).toEqual(['ct', 'iv']);
    expect(JSON.stringify(a.writeRelay.mock.calls)).not.toContain(ACCESS);
    expect(await valueAt(s.relayKey, s.slot1, a)).toEqual({ accessToken: ACCESS });
    // The login is over in this window: its entry (the only copy of its keys) is gone, so nothing can put an ID token
    // in the login's slot, with or without `access: 'follow'`: the one thing that would make the vault read slot 1.
    expect(entry(s.win, s.state)).toBeNull();
    s.win.location.hash = `#id_token=${GTOKEN}&state=${s.state}`;
    expect(await run(s.win, a)).toBe('refused');
    expect(slots(a)).toEqual([s.slot1, s.state]);
    expect(await valueAt(s.relayKey, s.state, a)).toEqual({ error: 'tokeninfo_client_mismatch' });
  });

  it('tokeninfo refuses and the write fails too: tokeninfo’s answer is judged first, as when the write was never made', async () => {
    const s = started();
    const a = api(async (id) => {
      if (id === s.slot1) throw new ApiError(409, 'relay_used', 'used', null, null);
    });
    expect(await run(s.win, a, { tokenInfo: vi.fn(async (): Promise<AccessTokenSub> => ({ ok: false, reason: 'invalid' })) })).toBe('stopped');
    expect(await valueAt(s.relayKey, s.state, a)).toEqual({ error: 'tokeninfo_invalid' });
    expect(pageText()).toContain('Error code (for support): tokeninfo_invalid');
    expect(pageText()).not.toContain('relay_used');
  });

  it('a record-only login whose tokeninfo can’t answer goes on to batch B’s request whatever became of the write, and relays without `access: follow`', async () => {
    for (const writeFails of [false, true]) {
      resetDom();
      const s = started({ record: true });
      const a = api(async (id) => {
        if (writeFails && id === s.slot1) throw new TypeError('Failed to fetch');
      });
      expect(await run(s.win, a, { tokenInfo: vi.fn(async (): Promise<AccessTokenSub> => ({ ok: false, reason: 'unavailable' })) }), String(writeFails)).toBe('relayed');
      expect(slots(a)).toEqual([s.slot1]);
      expect(Object.fromEntries(new URL(s.win.location.assigned[0]!).searchParams)).toMatchObject({ response_type: 'id_token', scope: 'openid', nonce: NONCE, prompt: 'select_account' });
      // A plain login's entry: no follow-up key, so this window can't write slot 1 again or say an access token follows.
      expect(Object.keys(JSON.parse(entry(s.win, s.state)!)).sort()).toEqual(['createdAt', 'relayKey', 'v']);
      s.win.location.hash = `#id_token=${GTOKEN}&state=${s.state}`;
      expect(await run(s.win, a)).toBe('relayed');
      expect(await valueAt(s.relayKey, s.state, a)).toEqual({ idToken: GTOKEN });
    }
  });

  it('a record-only fallback waits for the write too before it leaves for Google', async () => {
    const s = started({ record: true });
    const write = held<void>();
    const a = api(write.call);
    const done = run(s.win, a, { tokenInfo: vi.fn(async (): Promise<AccessTokenSub> => ({ ok: false, reason: 'invalid' })) });
    await vi.waitFor(() => expect(write.started()).toBe(true));
    await idle();
    expect(s.win.location.assigned).toEqual([]);
    write.release();
    expect(await done).toBe('relayed');
    expect(s.win.location.assigned).toHaveLength(1);
  });

  it('tokeninfo names the account but the write fails: the login’s slot hears relay_failed and nothing is asked of Google, as before', async () => {
    const s = started();
    const info = held<AccessTokenSub>();
    const a = api(async (id) => {
      if (id === s.slot1) throw new TypeError('Failed to fetch');
    });
    const done = run(s.win, a, { tokenInfo: info.call });
    await vi.waitFor(() => expect(slots(a)).toEqual([s.slot1]));
    await idle();
    // The write has failed already; nothing is said until tokeninfo answers (it is judged first).
    expect(slots(a)).toEqual([s.slot1]);
    info.release(OK);
    expect(await done).toBe('relay_failed');
    expect(slots(a)).toEqual([s.slot1, s.state]);
    expect(await valueAt(s.relayKey, s.state, a)).toEqual({ error: 'relay_failed' });
    expect(s.win.location.assigned).toEqual([]);
    expect(entry(s.win, s.state)).toBeNull();
  });

  it('nothing is written when there is no access token to write: Google’s error, or an ID token where none was asked for', async () => {
    for (const hash of [(st: string) => `#error=server_error&state=${st}`, (st: string) => `#id_token=${GTOKEN}&access_token=${ACCESS}&state=${st}`]) {
      resetDom();
      const s = started();
      s.win.location.hash = hash(s.state);
      const a = api();
      const info = vi.fn(async () => OK);
      await run(s.win, a, { tokenInfo: info });
      expect(info).not.toHaveBeenCalled();
      expect(slots(a)).toEqual([s.state]);
    }
  });
});
