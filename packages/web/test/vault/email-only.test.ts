// An app without Google (its settings list email alone: `google: null` in GET /v1/app), vault side: the window is told
// about email only, nothing goes to Google or asks for Google's keys, a Google token is refused, and an app that lists
// Google but whose answer has no usable client never logs in that way. Ends with the golden check that an app with
// Google is sent exactly what it was before.
import { addressesFromCkdSecret, ckdAppId, decryptCkd, identityKey, newAppKey } from '@hana-id/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Browser, CLIENT_ID, EMAIL_ENV, EMAIL_SUB, ENV, type EmailIssuer, type Google, SCOPE, SUB, type Tab, type TabOptions, apiError, deliverEmailToken, deliverToken, emailIssuer, enableEmail, google, login, mpcAnswer, persisted, popupHello, readyTab } from './harness.ts';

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

async function tab(browser: Browser, o: TabOptions = {}): Promise<Tab> {
  const t = await readyTab(browser, { googleJwk: g.jwk, env: EMAIL_ENV, ...o });
  tabs.push(t);
  return t;
}

function emailOnly(): Browser {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  b.backend.app = { ...b.backend.app, google: null, loginMethods: ['email'] };
  return b;
}

const EMAIL_PATH = `${SCOPE}#email#${EMAIL_SUB}#0`;
const addressesOf = (path: string) => {
  const key = newAppKey();
  return addressesFromCkdSecret(decryptCkd(mpcAnswer(key.publicKey.AppPublicKeyPV.pk1, path), key.a, ckdAppId(ENV.signer, path), ENV.ckdNetworkKey));
};

async function emailLogin(t: Tab, params?: Record<string, unknown>) {
  const pending = t.request('hana_login', params);
  const run = await popupHello(t);
  await deliverEmailToken(t, issuer, run);
  const reply = await pending;
  await persisted(t);
  return { reply, run };
}

const stages = (t: Tab) => t.events.filter((e) => e.event === 'loginProgress').map((e) => (e.data as { stage: string }).stage);

describe('signing in', () => {
  it('the window gets email alone, with no client; the wallet is the email’s own, and a reload opens it', async () => {
    const b = emailOnly();
    const t = await tab(b);
    const { reply, run } = await emailLogin(t);
    expect(run.params).toMatchObject({ clientId: null, mode: null, methods: ['email'] });
    expect(run.params).not.toHaveProperty('emailRecord');
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(EMAIL_PATH));
    // Nothing of Google's: no keys fetched, no match asked for, no Google client looked up on chain.
    expect(b.backend.jwksFetches).toEqual([]);
    expect(b.backend.matchCalls).toEqual([]);
    expect(b.backend.rpcCalls.some((c) => JSON.stringify(c.params).includes(Buffer.from('google').toString('base64')))).toBe(false);
    expect(await (await tab(b)).ready()).toMatchObject({ status: 'logged_in', addresses: addressesOf(EMAIL_PATH) });
  });

  it('a longer list than the app’s is never sent: with the passkey switch on, still email alone', async () => {
    const t = await tab(emailOnly(), { env: { ...EMAIL_ENV, passkey: { rpId: new URL(EMAIL_ENV.authOrigin).hostname } } });
    expect((await emailLogin(t)).run.params.methods).toEqual(['email']);
  });

  it('hana.login({method}): email works, Google is refused before the window is told anything', async () => {
    const t = await tab(emailOnly());
    expect((await t.request('hana_login', { method: 'google' })).error).toMatchObject({ code: 'login_method_unavailable', message: 'Google sign-in is not available for this app' });
    expect(t.browser.backend.count('/v1/login')).toBe(0);
    expect((await emailLogin(t, { method: 'email', emailHint: 'ada@example.com' })).run.params).toMatchObject({ method: 'email', emailHint: 'ada@example.com', methods: ['email'] });
  });

  it('email that this build or answer can’t serve leaves nothing to offer: refused, no message to the window', async () => {
    const t = await tab(emailOnly(), { env: ENV });
    expect((await t.request('hana_login')).error?.code).toBe('login_method_unavailable');
  });

  it('a Google token is refused before Google’s keys are asked for, and never relayed', async () => {
    const b = emailOnly();
    b.backend.googleJwks = [g.jwk];
    const t = await tab(b, { googleJwk: undefined });
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    // Signed by Google's own (test) key, for this very session, by the client an app with Google would use.
    await deliverToken(t, g, run);
    expect((await pending).error?.code).toBe('token_invalid');
    expect(b.backend.jwksFetches).toEqual([]);
    expect(b.backend.count('/v1/login')).toBe(0);
    expect(b.backend.matchCalls).toEqual([]);
  });

  it('a `google` stage from the window is ignored: no event, no fetch of Google’s keys', async () => {
    const b = emailOnly();
    const t = await tab(b, { googleJwk: undefined });
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    for (const stage of ['google', 'email_code']) t.dispatch({ data: { v: 1, t: 'hana:auth-progress', stage }, origin: ENV.authOrigin, source: run.popup });
    await deliverEmailToken(t, issuer, run);
    expect((await pending).error).toBeUndefined();
    expect(stages(t)).toContain('email_code');
    expect(stages(t)).not.toContain('google');
    expect(b.backend.jwksFetches).toEqual([]);
  });

  it('an odd error from the window is never called Google’s; the email step’s own codes are as in any app', async () => {
    for (const [error, code, message] of [
      ['access_denied', 'token_invalid'],
      ['__proto__', 'token_invalid'],
      ['storage_unavailable', 'storage_unavailable'],
      ['email_cancelled', 'login_cancelled'],
      ['email_code_invalid', 'code_invalid'],
      ['email_unavailable', 'login_method_unavailable', 'Email sign-in is not available for this app'],
      ['email_other_wallet', 'login_method_unavailable', 'This email belongs to a wallet this app can’t open'],
    ] as const) {
      const t = await tab(emailOnly());
      const pending = t.request('hana_login');
      const run = await popupHello(t);
      await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { error });
      const reply = await pending;
      expect(reply.error?.code, error).toBe(code);
      if (message) expect(reply.error?.message, error).toBe(message);
      expect(JSON.stringify(reply.error), error).not.toMatch(/google/iu);
    }
  });

  it('the registry still confirms the scope, by its email client: another scope’s is refused', async () => {
    const b = emailOnly();
    b.backend.clientScopes.set(`email|email:${SCOPE}`, 'other');
    const t = await tab(b);
    expect((await emailLogin(t)).reply.error).toMatchObject({ code: 'config_mismatch', data: { reason: 'scope_mismatch' } });
    expect(b.backend.count('/v1/login')).toBe(0);
  });
});

describe('an app that lists Google but has no usable client never becomes “email only”', () => {
  it('the API’s refusal ends the login with no_google_client; the window is told nothing', async () => {
    const b = emailOnly();
    b.backend.overrides.set('/v1/app', () => apiError(409, 'no_google_client'));
    const t = await tab(b);
    expect((await t.request('hana_login')).error?.code).toBe('no_google_client');
    expect((await t.request('hana_login', { method: 'email' })).error?.code).toBe('no_google_client');
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('an answer that names Google without a client, or a client without Google, is refused whole', async () => {
    for (const over of [
      { google: null, loginMethods: ['google', 'email'] },
      { google: null, loginMethods: ['google'] },
      { google: null, loginMethods: undefined },
      { google: { clientId: '', mode: 'shared' }, loginMethods: ['google', 'email'] },
      { google: { clientId: CLIENT_ID, mode: 'shared' }, loginMethods: ['email'] },
      { google: null, loginMethods: ['email', 'passkey'] },
      { google: null, loginMethods: ['passkey'] },
    ]) {
      const b = emailOnly();
      b.backend.app = { ...b.backend.app, ...over };
      const t = await tab(b);
      expect((await t.request('hana_login')).error?.code, JSON.stringify(over)).toBe('api_unavailable');
      expect(b.backend.count('/v1/login')).toBe(0);
    }
    // The same answer unchanged is taken, so it is the mix that is refused above.
    expect((await emailLogin(await tab(emailOnly()))).reply.error).toBeUndefined();
  });

  it('no sign-in method at all (no_login_method) is final, not “try again”', async () => {
    const b = emailOnly();
    b.backend.overrides.set('/v1/app', () => apiError(409, 'no_login_method'));
    const t = await tab(b);
    expect((await t.request('hana_login')).error?.code).toBe('login_method_unavailable');
  });
});

describe('adding a sign-in', () => {
  it('Google is refused before the window is told anything, and the wallet stays signed in', async () => {
    const t = await tab(emailOnly());
    await emailLogin(t);
    expect((await t.request('hana_linkAccount', { method: 'google' })).error).toMatchObject({ code: 'login_method_unavailable', message: 'Google sign-in is not available for this app' });
    expect(t.browser.backend.count('/v1/link')).toBe(0);
    expect((await t.request('hana_account')).result).toMatchObject({ methods: [{ provider: 'email' }] });
  });

  it('once the app turns Google on, the same email opens the same wallet, and Google can be added', async () => {
    const b = emailOnly();
    const t = await tab(b);
    const before = (await emailLogin(t)).reply.result as { addresses: unknown };
    await t.request('hana_logout');
    enableEmail(b.backend, issuer);
    b.backend.app = { ...b.backend.app, google: { clientId: CLIENT_ID, mode: 'shared' } };
    b.backend.opened.add(Buffer.from(identityKey(SCOPE, 'email', EMAIL_SUB)).toString('hex'));
    const u = await tab(b);
    const after = await emailLogin(u);
    expect(after.run.params).toMatchObject({ clientId: CLIENT_ID, mode: 'shared', methods: ['google', 'email'] });
    expect((after.reply.result as { addresses: unknown }).addresses).toEqual(before.addresses);
    const pending = u.request('hana_linkAccount', { method: 'google' });
    const run = await popupHello(u);
    const task = run.params.task as { provider: string; prove: { method: string } };
    expect(run.params).toMatchObject({ clientId: CLIENT_ID, methods: ['google', 'email'] });
    expect(task).toMatchObject({ provider: 'google', prove: { method: 'google' } });
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { error: 'access_denied' });
    expect((await pending).error?.code).toBe('google_error');
  });
});

describe('an app with Google is sent what it always was (golden)', () => {
  it('its client, its mode and its methods, key for key', async () => {
    const KEYS = ['appName', 'clientId', 'emailRecord', 'expiresAtMs', 'followKey', 'keyIndex', 'maxUses', 'mode', 'nonce', 'parentOrigin', 'pk', 'relayId', 'relayKey', 'salt', 'scopeId', 'sessionPublicKey', 'signer', 't', 'v'];
    const plain = await tab(new Browser());
    const only = await login(plain, g);
    expect(only.reply.error).toBeUndefined();
    expect(only.run.params).toMatchObject({ clientId: CLIENT_ID, mode: 'shared' });
    expect(Object.keys(only.run.params).sort()).toEqual(KEYS);
    const b = new Browser();
    enableEmail(b.backend, issuer);
    const both = await login(await tab(b), g);
    expect((both.reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(`${SCOPE}#google#${SUB}#0`));
    expect(both.run.params).toMatchObject({ clientId: CLIENT_ID, mode: 'shared', methods: ['google', 'email'] });
    expect(Object.keys(both.run.params).sort()).toEqual([...KEYS.filter((k) => k !== 'emailRecord'), 'methods'].sort());
  });
});
