// @vitest-environment happy-dom
// Sign-in first, email permission second (D1057, auth/signin-first.ts), popup side: the returning-browser marker
// (strict reading, 30-day life, per Google client, "not before" after a failure, a day's pause after any other
// answer, storage that throws), the switch (on as shipped; off: nothing read or written), /login's choice per sign-in,
// and /login/callback's two legs in the swapped order (the openid ID token relayed with `access: 'follow'`, then the
// silent email request: its token to slot 1, or "not given" with no screen when Google needs the user or refuses), the
// cancel's way back (D341), the claim allow-list (which clears the marker), and token_first's silent success setting
// the marker.
import { type RelayCiphertext, decryptRelayPayload, followSlot, relayIdFor, sessionNonce } from '@hana-id/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthApi } from '../../src/auth/api.ts';
import { runCallbackPage } from '../../src/auth/callback-page.ts';
import { storeEmailContext } from '../../src/auth/email-storage.ts';
import { GOOGLE_AUTH_URL, type GoogleEmailFlow, loginGoogleRequest } from '../../src/auth/google.ts';
import { startLoginPage } from '../../src/auth/login-page.ts';
import { type FollowEntry, LOGIN_ENTRY_PREFIX, storeLoginEntry } from '../../src/auth/login-storage.ts';
import { MARKER_LIFE_MS, MARKER_PREFIX, NOT_BEFORE_MS, PAUSE_MS, SIGNIN_FIRST_FOR_RETURNING, clearReturning, isReturning, markReturning, markerStorage, pauseReturning } from '../../src/auth/signin-first.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { CLIENT_ID, ENV, FakeWindow, PARTNER, PK, asWindow, pageText, remoteWindow, resetDom, vaultAcks } from './helpers.ts';

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60_000;
const AUTH = 'https://auth.hana-auth.test';
const SUBJECT = '110248495921238986420';
const NONCE = 'N'.repeat(43);
const ACCESS = 'ya29.signin-first';
const OTHER_CLIENT = 'other-client.apps.googleusercontent.com';
const jwt = (claims: Record<string, unknown>) => [{ alg: 'RS256' }, claims].map((p) => Buffer.from(JSON.stringify(p)).toString('base64url')).concat('c2ln').join('.');
const GTOKEN = jwt({ iss: 'https://accounts.google.com', aud: CLIENT_ID, azp: CLIENT_ID, sub: SUBJECT, nonce: NONCE, iat: 1, exp: 2 });
const SILENT = ['consent_required', 'interaction_required', 'login_required', 'account_selection_required'];

beforeEach(() => resetDom());

/** A `localStorage` of its own per test, recording every call. */
function memoryStorage(): Storage & { calls: string[] } {
  const m = new Map<string, string>();
  const calls: string[] = [];
  return {
    calls,
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => {
      calls.push(`get ${k}`);
      return m.get(k) ?? null;
    },
    setItem: (k, v) => {
      calls.push(`set ${k}`);
      m.set(k, String(v));
    },
    removeItem: (k) => {
      calls.push(`remove ${k}`);
      m.delete(k);
    },
    clear: () => m.clear(),
  };
}

/** A storage whose every call throws (a browser that refuses site data). */
const throwing = (): Storage =>
  ({
    length: 0,
    key: () => null,
    getItem: () => {
      throw new DOMException('blocked', 'SecurityError');
    },
    setItem: () => {
      throw new DOMException('blocked', 'QuotaExceededError');
    },
    removeItem: () => {
      throw new DOMException('blocked', 'SecurityError');
    },
    clear: () => undefined,
  }) as Storage;

const markerOf = (s: Storage, clientId = CLIENT_ID): unknown => JSON.parse(s.getItem(MARKER_PREFIX + clientId) ?? 'null');

const query = (url: string) => {
  const u = new URL(url);
  expect(`${u.origin}${u.pathname}`).toBe(GOOGLE_AUTH_URL);
  return Object.fromEntries(u.searchParams);
};

describe('the switch', () => {
  it('ships on: the go-live steps are done (D1057 answer 4); a returning browser signs in first', () => {
    expect(SIGNIN_FIRST_FOR_RETURNING).toBe(true);
  });
});

describe('the returning-browser marker', () => {
  it('set by a silent success, read back for that client only, for 30 days', () => {
    const s = memoryStorage();
    expect(isReturning(s, CLIENT_ID, NOW)).toBe(false);
    markReturning(s, CLIENT_ID, NOW);
    expect(markerOf(s)).toEqual({ v: 1, at: NOW });
    expect(isReturning(s, CLIENT_ID, NOW)).toBe(true);
    expect(isReturning(s, CLIENT_ID, NOW + MARKER_LIFE_MS)).toBe(true);
    expect(isReturning(s, CLIENT_ID, NOW + MARKER_LIFE_MS + 1)).toBe(false);
    // Another Google client (a partner's own, D42) earns its own.
    expect(isReturning(s, OTHER_CLIENT, NOW)).toBe(false);
    // Refreshed by each success.
    markReturning(s, CLIENT_ID, NOW + 10 * DAY);
    expect(isReturning(s, CLIENT_ID, NOW + MARKER_LIFE_MS + 5 * DAY)).toBe(true);
  });

  it('holds a version and a time only: never a sub, an address or a token', () => {
    const s = memoryStorage();
    markReturning(s, CLIENT_ID, NOW);
    clearReturning(s, OTHER_CLIENT, NOW);
    const all = [...Array(s.length).keys()].map((i) => `${s.key(i)}=${s.getItem(s.key(i) as string)}`).join('\n');
    expect(all).toBe(`${MARKER_PREFIX}${CLIENT_ID}={"v":1,"at":${NOW}}\n${MARKER_PREFIX}${OTHER_CLIENT}={"v":1,"nb":${NOW + NOT_BEFORE_MS}}`);
    expect(all).not.toContain(SUBJECT);
  });

  it('cleared with a “not before”: no marker, and a silent success can’t set it again until then', () => {
    const s = memoryStorage();
    markReturning(s, CLIENT_ID, NOW);
    clearReturning(s, CLIENT_ID, NOW);
    expect(isReturning(s, CLIENT_ID, NOW)).toBe(false);
    // token_first's silent ID request answers on the next sign-in: still today's order.
    markReturning(s, CLIENT_ID, NOW + DAY);
    expect(markerOf(s)).toEqual({ v: 1, nb: NOW + NOT_BEFORE_MS });
    expect(isReturning(s, CLIENT_ID, NOW + DAY)).toBe(false);
    // After it, the next success sets it.
    markReturning(s, CLIENT_ID, NOW + NOT_BEFORE_MS);
    expect(isReturning(s, CLIENT_ID, NOW + NOT_BEFORE_MS)).toBe(true);
    // A "not before" further ahead than a clear can write is malformed: a success replaces it.
    s.setItem(MARKER_PREFIX + CLIENT_ID, JSON.stringify({ v: 1, nb: NOW + 365 * DAY }));
    markReturning(s, CLIENT_ID, NOW);
    expect(isReturning(s, CLIENT_ID, NOW)).toBe(true);
  });

  it('paused for a day after any other failed answer: today’s order until then, then a success sets it again', () => {
    expect(PAUSE_MS).toBe(DAY);
    const s = memoryStorage();
    markReturning(s, CLIENT_ID, NOW);
    pauseReturning(s, CLIENT_ID, NOW);
    expect(markerOf(s)).toEqual({ v: 1, nb: NOW + DAY });
    expect(isReturning(s, CLIENT_ID, NOW)).toBe(false);
    // token_first's silent ID request answers within the day: still today's order.
    markReturning(s, CLIENT_ID, NOW + DAY - 1);
    expect(markerOf(s)).toEqual({ v: 1, nb: NOW + DAY });
    expect(isReturning(s, CLIENT_ID, NOW + DAY - 1)).toBe(false);
    // From the day's end, the next success sets it.
    markReturning(s, CLIENT_ID, NOW + DAY);
    expect(isReturning(s, CLIENT_ID, NOW + DAY)).toBe(true);
    // A 30-day "not before" in force (another tab's) is kept, not shortened.
    clearReturning(s, CLIENT_ID, NOW);
    pauseReturning(s, CLIENT_ID, NOW + DAY);
    expect(markerOf(s)).toEqual({ v: 1, nb: NOW + NOT_BEFORE_MS });
    // One that ends sooner, or a malformed one too far ahead, is replaced by the day's.
    pauseReturning(s, CLIENT_ID, NOW + NOT_BEFORE_MS - 1);
    expect(markerOf(s)).toEqual({ v: 1, nb: NOW + NOT_BEFORE_MS - 1 + DAY });
    s.setItem(MARKER_PREFIX + CLIENT_ID, JSON.stringify({ v: 1, nb: NOW + 365 * DAY }));
    pauseReturning(s, CLIENT_ID, NOW);
    expect(markerOf(s)).toEqual({ v: 1, nb: NOW + DAY });
    // Holds a version and a time only, and never throws.
    expect(() => pauseReturning(throwing(), CLIENT_ID, NOW)).not.toThrow();
    expect(() => pauseReturning(null, CLIENT_ID, NOW)).not.toThrow();
  });

  it.each<[string, unknown]>([
    ['another version', { v: 2, at: NOW }],
    ['no version', { at: NOW }],
    ['a string time', { v: 1, at: String(NOW) }],
    ['a fractional time', { v: 1, at: NOW + 0.5 }],
    ['a negative time', { v: 1, at: -1 }],
    ['an extra key', { v: 1, at: NOW, sub: SUBJECT }],
    ['both times', { v: 1, at: NOW, nb: NOW }],
    ['a “not before” alone', { v: 1, nb: NOW - 1 }],
    ['an array', [1, NOW]],
    ['null', null],
    ['a number', NOW],
    ['a time more than a day ahead of the clock', { v: 1, at: NOW + 2 * DAY }],
  ])('%s is no marker', (_, value) => {
    const s = memoryStorage();
    s.setItem(MARKER_PREFIX + CLIENT_ID, JSON.stringify(value));
    expect(isReturning(s, CLIENT_ID, NOW)).toBe(false);
  });

  it('not JSON, no storage, storage that throws, a malformed client id: no marker, and nothing throws', () => {
    const s = memoryStorage();
    s.setItem(MARKER_PREFIX + CLIENT_ID, '{not json');
    expect(isReturning(s, CLIENT_ID, NOW)).toBe(false);
    expect(isReturning(null, CLIENT_ID, NOW)).toBe(false);
    const t = throwing();
    expect(isReturning(t, CLIENT_ID, NOW)).toBe(false);
    expect(() => markReturning(t, CLIENT_ID, NOW)).not.toThrow();
    expect(() => clearReturning(t, CLIENT_ID, NOW)).not.toThrow();
    expect(() => markReturning(null, CLIENT_ID, NOW)).not.toThrow();
    const u = memoryStorage();
    for (const bad of ['', 'a b', 'x'.repeat(257), 'a/b', 'é']) {
      markReturning(u, bad, NOW);
      expect(isReturning(u, bad, NOW), bad).toBe(false);
    }
    expect(u.length).toBe(0);
  });

  it('markerStorage: a window’s localStorage, or null when reading it throws', () => {
    const s = memoryStorage();
    expect(markerStorage({ localStorage: s })).toBe(s);
    expect(markerStorage({})).toBeNull();
    expect(
      markerStorage(
        Object.defineProperty({}, 'localStorage', {
          get() {
            throw new DOMException('blocked', 'SecurityError');
          },
        }),
      ),
    ).toBeNull();
  });
});

describe('loginGoogleRequest on a returning browser', () => {
  const FLOWS: readonly GoogleEmailFlow[] = ['second_request', 'token_first'];

  it('only a login that would start with token_first’s access token starts with the openid ID token instead; the on-chain request is openid only in every combination; nothing asks include_granted_scopes', () => {
    for (const flow of FLOWS)
      for (const follow of [false, true])
        for (const task of [false, true])
          for (const forceReauth of [false, true])
            for (const returning of [false, true]) {
              const r = loginGoogleRequest({ flow, clientId: CLIENT_ID, authOrigin: AUTH, nonce: NONCE, state: 's'.repeat(43), follow, task, forceReauth, returning });
              const label = JSON.stringify({ flow, follow, task, forceReauth, returning });
              const swapped = flow === 'token_first' && follow && !task && !forceReauth && returning;
              expect(r.signinFirst, label).toBe(swapped);
              expect(r.tokenFirst, label).toBe(flow === 'token_first' && follow && !task && !forceReauth && !returning);
              const q = query(r.url);
              expect(q.include_granted_scopes, label).toBeUndefined();
              if (q.response_type === 'id_token') {
                expect([q.scope, q.nonce], label).toEqual(['openid', NONCE]);
                expect(q.prompt, label).toBe('select_account');
              } else expect([q.response_type, q.scope], label).toEqual(['token', 'openid email']);
            }
  });
});

// ---- /login ----

const ISSUER = 'https://issuer.hana-email.test';
const EMAIL_ENV: HanaEnv = Object.freeze({ ...ENV, emailIssuerUrl: ISSUER, emailIss: `${ISSUER}/v1/email` });
const VAULT_FRAME = `hana-vault-${'cd'.repeat(16)}`;

function params(over: Record<string, unknown> = {}) {
  const sessionPublicKey = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const base = { signer: ENV.signer, scopeId: 's1', sessionPublicKey, expiresAtMs: 1_900_000_000_000, keyIndex: 0, maxUses: 1, salt };
  return {
    v: 1,
    t: 'hana:auth-params',
    pk: PK,
    appName: 'Partner App',
    parentOrigin: PARTNER,
    scopeId: 's1',
    signer: ENV.signer,
    clientId: CLIENT_ID,
    mode: 'shared',
    sessionPublicKey,
    expiresAtMs: base.expiresAtMs,
    salt,
    keyIndex: 0,
    maxUses: 1,
    nonce: sessionNonce(base),
    relayId: relayIdFor(crypto.getRandomValues(new Uint8Array(32))),
    relayKey: crypto.getRandomValues(new Uint8Array(32)),
    ...over,
  };
}

function loginPage(o: { signinFirst: boolean; markers: Storage | null; search?: string }) {
  const win = new FakeWindow('/login', o.search ?? `?v=${VAULT_FRAME}`);
  const opener = remoteWindow();
  const vault = remoteWindow({ parent: opener });
  opener.frames[VAULT_FRAME] = vault;
  win.opener = asWindow(opener);
  vaultAcks(vault, win);
  const page = startLoginPage({ win, env: EMAIL_ENV, now: () => NOW, googleEmailFlow: 'token_first', signinFirst: o.signinFirst, markers: o.markers });
  return { win, vault, page };
}

const entryOf = (win: FakeWindow, state: string) => JSON.parse(win.sessionStorage.getItem(LOGIN_ENTRY_PREFIX + state) ?? 'null');
const marked = (): Storage & { calls: string[] } => {
  const s = memoryStorage();
  markReturning(s, CLIENT_ID, NOW - DAY);
  s.calls.length = 0;
  return s;
};

describe('/login: the order chosen per sign-in', () => {
  it('a returning browser, an app with email login: the openid ID token with the chooser first; the entry says `sf` and keeps the nonce', async () => {
    const s = loginPage({ signinFirst: true, markers: marked() });
    const p = params({ methods: ['google', 'email'], method: 'google', followKey: crypto.getRandomValues(new Uint8Array(32)) });
    s.win.message(p, ENV.vaultOrigin, s.vault);
    expect((await s.page.done).stage).toBe('redirecting');
    expect(query(s.win.location.assigned[0]!)).toEqual({
      client_id: CLIENT_ID,
      redirect_uri: `${AUTH}/login/callback`,
      response_type: 'id_token',
      response_mode: 'fragment',
      scope: 'openid',
      nonce: p.nonce,
      state: p.relayId,
      prompt: 'select_account',
    });
    const entry = entryOf(s.win, p.relayId);
    expect(entry).toMatchObject({ sf: 1, n: p.nonce, c: CLIENT_ID });
    expect(entry.tf).toBeUndefined();
  });

  it('a returning browser, a record-only login (an app without email login): the same, marked `r` too', async () => {
    const s = loginPage({ signinFirst: true, markers: marked() });
    const p = params({ emailRecord: true, followKey: crypto.getRandomValues(new Uint8Array(32)) });
    s.win.message(p, ENV.vaultOrigin, s.vault);
    await s.page.done;
    expect(query(s.win.location.assigned[0]!)).toMatchObject({ response_type: 'id_token', scope: 'openid', prompt: 'select_account' });
    expect(entryOf(s.win, p.relayId)).toMatchObject({ sf: 1, r: 1, n: p.nonce });
  });

  it('a new browser (no marker, another client’s, a cleared one, storage that throws): today’s token_first', async () => {
    const other = memoryStorage();
    markReturning(other, OTHER_CLIENT, NOW);
    const cleared = memoryStorage();
    clearReturning(cleared, CLIENT_ID, NOW - DAY);
    for (const [label, markers] of [
      ['none', memoryStorage()],
      ['another client', other],
      ['cleared', cleared],
      ['throws', throwing()],
      ['no storage', null],
    ] as const) {
      resetDom();
      const s = loginPage({ signinFirst: true, markers });
      const p = params({ methods: ['google', 'email'], method: 'google', followKey: crypto.getRandomValues(new Uint8Array(32)) });
      s.win.message(p, ENV.vaultOrigin, s.vault);
      await s.page.done;
      expect(query(s.win.location.assigned[0]!), label).toMatchObject({ response_type: 'token', scope: 'openid email', prompt: 'select_account' });
      expect(entryOf(s.win, p.relayId).sf, label).toBeUndefined();
      expect(entryOf(s.win, p.relayId).tf, label).toBe(1);
    }
  });

  it('the switch off (as shipped): a marked browser is token_first, and the marker is never read', async () => {
    const markers = marked();
    const s = loginPage({ signinFirst: false, markers });
    const p = params({ methods: ['google', 'email'], method: 'google', followKey: crypto.getRandomValues(new Uint8Array(32)) });
    s.win.message(p, ENV.vaultOrigin, s.vault);
    await s.page.done;
    expect(query(s.win.location.assigned[0]!)).toMatchObject({ response_type: 'token', scope: 'openid email' });
    expect(markers.calls).toEqual([]);
  });

  it('a Google-only login (no follow-up key), a link task and the export window keep their requests on a marked browser', async () => {
    const plain = loginPage({ signinFirst: true, markers: marked() });
    const p = params();
    plain.win.message(p, ENV.vaultOrigin, plain.vault);
    await plain.page.done;
    expect(query(plain.win.location.assigned[0]!)).toMatchObject({ response_type: 'id_token', scope: 'openid', nonce: p.nonce });
    expect(entryOf(plain.win, p.relayId).sf).toBeUndefined();
    resetDom();
    const markers = marked();
    const task = loginPage({ signinFirst: true, markers });
    const nonce = 'L'.repeat(43);
    const t = params({ methods: ['google', 'email'], followKey: crypto.getRandomValues(new Uint8Array(32)), task: { kind: 'link', provider: 'google', prove: { method: 'google', nonce, loginHint: null } } });
    task.win.message(t, ENV.vaultOrigin, task.vault);
    await task.page.done;
    expect(query(task.win.location.assigned[0]!)).toMatchObject({ response_type: 'id_token', scope: 'openid', nonce });
    expect(entryOf(task.win, t.relayId).sf).toBeUndefined();
    expect(markers.calls).toEqual([]);
  });
});

// ---- /login/callback ----

function api(write?: AuthApi['writeRelay']): AuthApi & { writeRelay: ReturnType<typeof vi.fn> } {
  return { getApp: vi.fn(), writeRelay: vi.fn(write ?? (async () => {})), readRelay: vi.fn(), login: vi.fn() } as never;
}
const decrypt = (key: Uint8Array, id: string, a: ReturnType<typeof api>, n = a.writeRelay.mock.calls.findIndex((c) => c[0] === id)) =>
  decryptRelayPayload(key, id, a.writeRelay.mock.calls[n]?.[1] as RelayCiphertext);

/** The email context /login stores before Google (the follow-up mode's, and D341's way back). */
function context(relayId: string): void {
  const sessionPublicKey = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(32));
  storeEmailContext(
    window.sessionStorage,
    relayId,
    {
      pk: PK,
      appName: 'Partner App',
      parentOrigin: PARTNER,
      scopeId: 's1',
      sessionPublicKey,
      expiresAtMs: 1_900_000_000_000,
      salt,
      keyIndex: 0,
      maxUses: 1,
      nonce: NONCE,
      clientId: CLIENT_ID,
      methods: ['google', 'email'],
      emailHint: null,
      opener: 'partner',
      vaultFrame: null,
      challengeId: null,
      proof: null,
      exportMode: false,
    },
    NOW,
  );
}

/** A returning browser's login as /login started it (its entry), and the callback window Google redirected to. */
function swapped(hash: (state: string) => string, extra: FollowEntry = {}, o: { context?: boolean } = {}) {
  const state = relayIdFor(crypto.getRandomValues(new Uint8Array(32)));
  const relayKey = crypto.getRandomValues(new Uint8Array(32));
  const followKey = crypto.getRandomValues(new Uint8Array(32));
  const win = new FakeWindow('/login/callback', '', hash(state));
  if (o.context) context(state);
  storeLoginEntry(win.sessionStorage, state, Uint8Array.from(relayKey), NOW, undefined, { followKey: Uint8Array.from(followKey), clientId: CLIENT_ID, signinFirst: true, nonce: NONCE, ...extra });
  return { state, relayKey, followKey, win, slot1: followSlot(followKey, 1).id };
}

const run = (win: FakeWindow, a: ReturnType<typeof api>, markers: Storage | null, signinFirst = true) => {
  const tokenInfo = vi.fn(async () => {
    throw new Error('tokeninfo is never asked in the swapped order');
  });
  return runCallbackPage({ win, api: a, now: () => NOW, authOrigin: AUTH, tokenInfo, signinFirst, markers });
};

/** The swapped order's first leg run, then Google's answer to its silent email request, in the same window. */
async function toAccessLeg(answer: (slot1: string) => string, extra: FollowEntry = {}) {
  const s = swapped((st) => `#id_token=${GTOKEN}&state=${st}`, extra);
  const a = api();
  const markers = marked();
  expect(await run(s.win, a, markers)).toBe('relayed');
  s.win.location.hash = answer(s.slot1);
  return { ...s, a, markers };
}

const noExplainer = (label = '') => {
  expect(document.getElementById('email-prompt-continue'), label).toBeNull();
  expect(pageText(), label).not.toContain('One more step with Google');
};

describe('/login/callback, the swapped order’s first leg', () => {
  it.each([[false], [true]])('record-only %s: relays the openid token with `access: follow` at once, then asks Google silently for the email permission of that sub (no tokeninfo)', async (record) => {
    const s = swapped((st) => `#id_token=${GTOKEN}&state=${st}`, record ? { record: true } : {});
    const a = api();
    const markers = marked();
    expect(await run(s.win, a, markers)).toBe('relayed');
    expect(a.writeRelay.mock.calls.map((c) => c[0])).toEqual([s.state]);
    expect(await decrypt(s.relayKey, s.state, a)).toEqual({ idToken: GTOKEN, access: 'follow' });
    expect(query(s.win.location.assigned[0]!)).toEqual({
      client_id: CLIENT_ID,
      redirect_uri: `${AUTH}/login/callback`,
      response_type: 'token',
      response_mode: 'fragment',
      scope: 'email',
      login_hint: SUBJECT,
      state: s.slot1,
      prompt: 'none',
    });
    expect(entryOf(s.win, s.slot1)).toMatchObject({ leg: 'access', h: SUBJECT, sf: 1, next: 2 });
    // The first leg doesn't touch the marker: only the silent request's answer does.
    expect(markers.calls).toEqual([]);
    noExplainer();
  });

  it('a token with a claim outside the allow-list is never relayed, Google is asked nothing more, and the marker is cleared (the next sign-ins are today’s order)', async () => {
    for (const claim of [{ email: 'someone@gmail.com' }, { email_verified: true }, { hd: 'corp.example' }]) {
      resetDom();
      const token = jwt({ iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: SUBJECT, nonce: NONCE, ...claim });
      const s = swapped((st) => `#id_token=${token}&state=${st}`);
      const a = api();
      const markers = marked();
      expect(await run(s.win, a, markers)).toBe('stopped');
      expect(a.writeRelay).toHaveBeenCalledTimes(1);
      expect(await decrypt(s.relayKey, s.state, a)).toEqual({ error: 'token_has_pii', claim: Object.keys(claim)[0] });
      expect(JSON.stringify(a.writeRelay.mock.calls)).not.toContain(token);
      expect(s.win.location.assigned).toEqual([]);
      expect(markerOf(markers)).toEqual({ v: 1, nb: NOW + NOT_BEFORE_MS });
      expect(isReturning(markers, CLIENT_ID, NOW + DAY)).toBe(false);
    }
    // With the switch off, an entry from a build with it on stops the same way and the marker is never touched.
    resetDom();
    const token = jwt({ iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: SUBJECT, nonce: NONCE, email: 'someone@gmail.com' });
    const s = swapped((st) => `#id_token=${token}&state=${st}`);
    const markers = marked();
    expect(await run(s.win, api(), markers, false)).toBe('stopped');
    expect(markers.calls).toEqual([]);
  });

  it('a cancel on Google’s chooser goes back to the login’s choices (D341): nothing relayed, the keys parked for the email page', async () => {
    const s = swapped((st) => `#error=access_denied&state=${st}`, {}, { context: true });
    const a = api();
    expect(await run(s.win, a, marked())).toBe('cancelled');
    expect(a.writeRelay).not.toHaveBeenCalled();
    expect(s.win.location.assigned).toEqual([`${ENV.authOrigin}/login/email#${s.state}`]);
    // Parked as token_first's cancel is: Google again from there is today's order (a fresh attempt, D341).
    expect(entryOf(s.win, s.state)).toMatchObject({ x: 1, tf: 1, bk: 'c', n: NONCE });
  });

  it('a cancel with no email context to go back to, and any other Google error, are relayed', async () => {
    const s = swapped((st) => `#error=access_denied&state=${st}`);
    const a = api();
    expect(await run(s.win, a, marked())).toBe('relayed');
    expect(await decrypt(s.relayKey, s.state, a)).toEqual({ error: 'access_denied' });
    resetDom();
    const t = swapped((st) => `#error=server_error&state=${st}`, {}, { context: true });
    const b = api();
    expect(await run(t.win, b, marked())).toBe('relayed');
    expect(await decrypt(t.relayKey, t.state, b)).toEqual({ error: 'server_error' });
  });
});

describe('/login/callback, the swapped order’s silent email request', () => {
  it('Google answers: the access token to slot 1, the marker refreshed, then the follow-up mode', async () => {
    const s = await toAccessLeg((slot1) => `#access_token=${ACCESS}&token_type=Bearer&scope=email&state=${slot1}`);
    expect(await run(s.win, s.a, s.markers)).toBe('relayed');
    expect(await decrypt(s.relayKey, s.slot1, s.a)).toEqual({ accessToken: ACCESS });
    expect(s.win.location.assigned[1]).toBe(`${ENV.authOrigin}/login/email#${s.state}`);
    expect(markerOf(s.markers)).toEqual({ v: 1, at: NOW });
    expect(JSON.stringify(markerOf(s.markers))).not.toContain(ACCESS);
    noExplainer();
  });

  it.each([...SILENT, 'access_denied'])('Google needs the user or refuses (%s): no screen; slot 1 says “not given”, the marker is cleared, the window goes on to the follow-up mode', async (error) => {
    for (const record of [false, true]) {
      resetDom();
      const s = await toAccessLeg((slot1) => `#error=${error}&state=${slot1}`, record ? { record: true } : {});
      expect(await run(s.win, s.a, s.markers)).toBe('relayed');
      noExplainer(`${error} record=${record}`);
      expect(await decrypt(s.relayKey, s.slot1, s.a)).toEqual({ error: 'access_denied' });
      // No interactive request: the window never goes back to Google, and waits for no click.
      expect(s.win.location.assigned).toHaveLength(2);
      expect(s.win.location.assigned[1]).toBe(`${ENV.authOrigin}/login/email#${s.state}`);
      expect(entryOf(s.win, s.state)).toMatchObject({ next: 2 });
      expect(markerOf(s.markers)).toEqual({ v: 1, nb: NOW + NOT_BEFORE_MS });
      expect(isReturning(s.markers, CLIENT_ID, NOW + DAY)).toBe(false);
    }
  });

  it('any other answer (server_error, temporarily_unavailable, invalid_request, a malformed one) is relayed as it is and pauses the marker for a day: not 30 days for one bad answer, not on every sign-in for a lasting one', async () => {
    for (const error of ['server_error', 'temporarily_unavailable', 'invalid_request', 'unknown_error']) {
      resetDom();
      const s = await toAccessLeg((slot1) => `#error=${error}&state=${slot1}`);
      expect(await run(s.win, s.a, s.markers), error).toBe('relayed');
      expect(await decrypt(s.relayKey, s.slot1, s.a)).toEqual({ error });
      expect(markerOf(s.markers), error).toEqual({ v: 1, nb: NOW + PAUSE_MS });
      // The next sign-in within the day is today's order; the one after it signs in first again once a silent
      // request has answered.
      expect(isReturning(s.markers, CLIENT_ID, NOW + 1), error).toBe(false);
      markReturning(s.markers, CLIENT_ID, NOW + PAUSE_MS);
      expect(isReturning(s.markers, CLIENT_ID, NOW + PAUSE_MS), error).toBe(true);
      noExplainer(error);
    }
    resetDom();
    const t = await toAccessLeg((slot1) => `#id_token=${GTOKEN}&state=${slot1}`);
    expect(await run(t.win, t.a, t.markers)).toBe('relayed');
    expect(await decrypt(t.relayKey, t.slot1, t.a)).toEqual({ error: 'invalid_response' });
    expect(markerOf(t.markers)).toEqual({ v: 1, nb: NOW + PAUSE_MS });
    // With the switch off, an entry from a build with it on never touches the marker.
    resetDom();
    const s = swapped((st) => `#id_token=${GTOKEN}&state=${st}`);
    const a = api();
    const markers = marked();
    expect(await run(s.win, a, markers, false)).toBe('relayed');
    s.win.location.hash = `#error=server_error&state=${s.slot1}`;
    expect(await run(s.win, a, markers, false)).toBe('relayed');
    expect(await decrypt(s.relayKey, s.slot1, a)).toEqual({ error: 'server_error' });
    expect(markers.calls).toEqual([]);
  });

  it('storage that throws: the sign-in goes on as if the marker were gone', async () => {
    const s = swapped((st) => `#id_token=${GTOKEN}&state=${st}`);
    const a = api();
    expect(await run(s.win, a, throwing())).toBe('relayed');
    s.win.location.hash = `#error=consent_required&state=${s.slot1}`;
    expect(await run(s.win, a, throwing())).toBe('relayed');
    expect(await decrypt(s.relayKey, s.slot1, a)).toEqual({ error: 'access_denied' });
    expect(s.win.location.assigned[1]).toBe(`${ENV.authOrigin}/login/email#${s.state}`);
  });

  it('the follow-up mode’s entry can’t be stored after slot 1: the vault hears storage_unavailable', async () => {
    const s = await toAccessLeg((slot1) => `#access_token=${ACCESS}&state=${slot1}`);
    const real = s.win.sessionStorage;
    const blocked: Storage = {
      get length() {
        return real.length;
      },
      key: (i) => real.key(i),
      getItem: (k) => real.getItem(k),
      removeItem: (k) => real.removeItem(k),
      clear: () => real.clear(),
      setItem: () => {
        throw new DOMException('blocked', 'QuotaExceededError');
      },
    };
    Object.defineProperty(s.win, 'sessionStorage', { value: blocked });
    expect(await run(s.win, s.a, s.markers)).toBe('relay_failed');
    expect(await decrypt(s.relayKey, s.slot1, s.a)).toEqual({ accessToken: ACCESS });
    expect(await decrypt(s.relayKey, followSlot(s.followKey, 3).id, s.a)).toEqual({ error: 'storage_unavailable' });
  });

  it('the switch off: an entry from a build with it on still shows no screen, and the marker is never touched', async () => {
    const s = swapped((st) => `#id_token=${GTOKEN}&state=${st}`);
    const a = api();
    const markers = marked();
    expect(await run(s.win, a, markers, false)).toBe('relayed');
    s.win.location.hash = `#error=consent_required&state=${s.slot1}`;
    expect(await run(s.win, a, markers, false)).toBe('relayed');
    noExplainer();
    expect(await decrypt(s.relayKey, s.slot1, a)).toEqual({ error: 'access_denied' });
    expect(markers.calls).toEqual([]);
  });

  it('second_request chosen by the constant (no `sf`) keeps Hana’s explainer (D264)', async () => {
    const s = swapped((st) => `#id_token=${GTOKEN}&state=${st}`, { signinFirst: false, nonce: undefined });
    const a = api();
    const markers = marked();
    expect(await run(s.win, a, markers)).toBe('relayed');
    expect(entryOf(s.win, s.slot1).sf).toBeUndefined();
    s.win.location.hash = `#error=consent_required&state=${s.slot1}`;
    expect(await run(s.win, a, markers)).toBe('confirm');
    expect(pageText()).toContain('One more step with Google');
    expect(markers.calls).toEqual([]);
  });
});

describe('/login/callback, token_first’s silent ID request sets the marker', () => {
  /** token_first's ID leg entry (what its first leg stores), under the login's own slot. */
  function idLeg(hash: (state: string) => string, extra: FollowEntry = {}) {
    const state = relayIdFor(crypto.getRandomValues(new Uint8Array(32)));
    const relayKey = crypto.getRandomValues(new Uint8Array(32));
    const win = new FakeWindow('/login/callback', '', hash(state));
    storeLoginEntry(win.sessionStorage, state, Uint8Array.from(relayKey), NOW, undefined, {
      followKey: crypto.getRandomValues(new Uint8Array(32)),
      clientId: CLIENT_ID,
      tokenFirst: true,
      nonce: NONCE,
      leg: 'id',
      loginHint: SUBJECT,
      ...extra,
    });
    return { state, relayKey, win };
  }

  it('a silent answer the allow-list takes: set (record-only too)', async () => {
    for (const record of [false, true]) {
      resetDom();
      const s = idLeg((st) => `#id_token=${GTOKEN}&state=${st}`, record ? { record: true } : {});
      const markers = memoryStorage();
      expect(await run(s.win, api(), markers)).toBe('relayed');
      expect(markerOf(markers)).toEqual({ v: 1, at: NOW });
    }
  });

  it('not by D273’s interactive retry, a token of another account, a token with a claim outside the allow-list, an error, or with the switch off', async () => {
    const cases: [string, ReturnType<typeof idLeg>, boolean][] = [];
    cases.push(['retry', idLeg((st) => `#id_token=${GTOKEN}&state=${st}`, { interactive: true }), true]);
    cases.push(['other account', idLeg((st) => `#id_token=${jwt({ sub: '1999', nonce: NONCE })}&state=${st}`), true]);
    cases.push(['pii', idLeg((st) => `#id_token=${jwt({ sub: SUBJECT, nonce: NONCE, email: 'a@gmail.com' })}&state=${st}`), true]);
    cases.push(['silent error', idLeg((st) => `#error=login_required&state=${st}`), true]);
    cases.push(['switch off', idLeg((st) => `#id_token=${GTOKEN}&state=${st}`), false]);
    for (const [label, s, on] of cases) {
      const markers = memoryStorage();
      await run(s.win, api(), markers, on);
      expect(markers.length, label).toBe(0);
    }
  });
});
