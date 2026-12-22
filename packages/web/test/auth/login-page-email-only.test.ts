// @vitest-environment happy-dom
// /login for an app without Google (`clientId` null, `methods` email alone): straight to the email step, no Google
// address made, no Google button and nothing about Google stored. A message that mixes the two is not taken at all.
import { relayIdFor, sessionNonce } from '@hana-id/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readEmailContext } from '../../src/auth/email-storage.ts';
import { EMAIL_PATH, startLoginPage } from '../../src/auth/login-page.ts';
import { LOGIN_ENTRY_PREFIX } from '../../src/auth/login-storage.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { CLIENT_ID, ENV, FakeWindow, PARTNER, PK, asWindow, flush, pageText, remoteWindow, resetDom, vaultAcks } from './helpers.ts';

const ISSUER = 'https://issuer.hana-email.test';
const EMAIL_ENV: HanaEnv = Object.freeze({ ...ENV, emailIssuerUrl: ISSUER, emailIss: `${ISSUER}/v1/email` });
const VAULT_FRAME = `hana-vault-${'cd'.repeat(16)}`;
const NOW = 1_800_000_000_000;

function authParams(over: Record<string, unknown> = {}) {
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
    clientId: null,
    mode: null,
    methods: ['email'],
    followKey: crypto.getRandomValues(new Uint8Array(32)),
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

function setup(o: { env?: HanaEnv; markers?: Storage; mode?: 'partner' | 'export' } = {}) {
  const exporting = o.mode === 'export';
  const win = new FakeWindow('/login', exporting ? '?mode=export' : `?v=${VAULT_FRAME}`);
  const opener = remoteWindow({ location: { pathname: exporting ? '/export' : '/' } });
  const vault = remoteWindow({ parent: opener });
  opener.frames[VAULT_FRAME] = vault;
  win.opener = asWindow(opener);
  const from = exporting ? opener : vault;
  vaultAcks(from, win);
  const page = startLoginPage({ win, env: o.env ?? EMAIL_ENV, now: () => NOW, ...(o.markers ? { markers: o.markers } : {}) });
  return { win, page, send: (m: unknown) => win.message(m, exporting ? ENV.authOrigin : ENV.vaultOrigin, from) };
}

const all = (win: FakeWindow) => Object.keys(win.sessionStorage).map((k) => `${k}=${win.sessionStorage.getItem(k)}`).join('\n');

beforeEach(() => {
  resetDom();
  window.localStorage.clear();
  vi.stubGlobal('fetch', async () => {
    throw new Error('no fetch expected');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('/login for an app without Google', () => {
  it.each([
    ['a plain login', {}],
    ['login({method: email})', { method: 'email' }],
  ])('%s goes straight to the email step: no choice to make, nothing about Google', async (_, over) => {
    const s = setup();
    const params = authParams(over);
    s.send(params);
    expect((await s.page.done).stage).not.toBe('choosing');
    await flush();
    expect(s.win.location.assigned).toEqual([`${ENV.authOrigin}${EMAIL_PATH}#${params.relayId}`]);
    expect(pageText()).not.toMatch(/google/iu);
    expect(document.getElementById('continue-google')).toBeNull();
    const context = readEmailContext(s.win.sessionStorage, params.relayId, NOW)!.context;
    expect(context.clientId ?? null).toBeNull();
    expect(s.win.sessionStorage.getItem(LOGIN_ENTRY_PREFIX + params.relayId)).not.toBeNull();
    expect(all(s.win)).not.toMatch(/googleusercontent|accounts\.google/u);
  });

  it('the export window’s child does the same', async () => {
    const s = setup({ mode: 'export' });
    const { followKey: _followKey, ...params } = authParams();
    s.send(params);
    await s.page.done;
    await flush();
    expect(s.win.location.assigned).toEqual([`${ENV.authOrigin}${EMAIL_PATH}#${params.relayId}`]);
    expect(pageText()).not.toMatch(/google/iu);
  });

  it('a build without email login stops: it never falls back to Google', async () => {
    const s = setup({ env: ENV });
    s.send(authParams());
    const state = await s.page.done;
    expect(state).toMatchObject({ stage: 'error', code: 'config_mismatch' });
    expect(s.win.location.assigned).toEqual([]);
  });

  it('a message that mixes the two is not taken: the window goes on waiting, and takes the right one', async () => {
    const s = setup();
    for (const over of [{ clientId: CLIENT_ID }, { mode: 'shared' }, { methods: ['google', 'email'] }, { methods: undefined }, { method: 'google' }, { clientId: CLIENT_ID, mode: 'shared' }]) {
      const bad = { ...authParams(), ...over } as Record<string, unknown>;
      if (bad.methods === undefined) delete bad.methods;
      s.send(bad);
      await flush();
      expect(s.win.location.assigned, JSON.stringify(over)).toEqual([]);
    }
    const params = authParams();
    s.send(params);
    await s.page.done;
    await flush();
    expect(s.win.location.assigned).toEqual([`${ENV.authOrigin}${EMAIL_PATH}#${params.relayId}`]);
  });
});
