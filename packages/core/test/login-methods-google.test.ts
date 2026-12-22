// An app without Google (its settings list email alone): what the vault and our pages take. `google` in `GET /v1/app` and
// `clientId`/`mode` in `hana:auth-params` are null exactly when the methods beside them have no Google. Every other mix
// is refused, above all a missing client in an app that does list Google: that must never read as "email only".
import { describe, expect, it } from 'vitest';
import { isAppConfig } from '../src/api-types.ts';
import { linkNewNonce } from '../src/links.ts';
import { relayIdFor, sessionNonce } from '../src/layouts.ts';
import { parseWindowMessage } from '../src/protocol.ts';

const client = { clientId: 'c.apps.googleusercontent.com', mode: 'shared' };
const base = { scopeId: 's1', signer: 'x', requestId: 'r' };
const email = { aud: 'email:s1' };

/** Every ordered subset of the three methods, `undefined` (an older API) and the empty list. */
const LISTS: (string[] | undefined)[] = [undefined, [], ['google'], ['email'], ['passkey'], ['google', 'email'], ['google', 'passkey'], ['email', 'passkey'], ['google', 'email', 'passkey']];

describe('GET /v1/app (isAppConfig)', () => {
  const answer = (google: unknown, loginMethods: string[] | undefined) => ({
    ...base,
    google,
    ...(loginMethods ? { loginMethods } : {}),
    ...(loginMethods?.includes('email') ? { email } : {}),
  });

  it('google null: only with ["email"]', () => {
    for (const l of LISTS) expect(isAppConfig(answer(null, l)), JSON.stringify(l)).toBe(JSON.stringify(l) === '["email"]');
  });

  it('a client: exactly with the lists that have Google, and with no list (an older API), as before', () => {
    for (const l of LISTS) expect(isAppConfig(answer(client, l)), JSON.stringify(l)).toBe(l === undefined || l.includes('google'));
    expect(isAppConfig(answer({ ...client, mode: 'own' }, ['google', 'email']))).toBe(true);
  });

  it('a missing or half-written client never passes, with any list: an app that has Google can’t turn into email only', () => {
    const { clientId, mode } = client;
    for (const google of [undefined, {}, { clientId }, { mode }, { clientId: null, mode: null }, { clientId: '', mode }, { clientId: null, mode }, { clientId, mode: null }, { clientId, mode: 'none' }, [], false, '', 0]) {
      for (const l of LISTS) expect(isAppConfig(answer(google, l)), `${JSON.stringify(google)} ${JSON.stringify(l)}`).toBe(false);
    }
    const { google: _google, ...without } = answer(null, ['email']);
    expect(isAppConfig(without)).toBe(false);
  });

  it('email alone still needs this scope’s email client', () => {
    expect(isAppConfig({ ...base, google: null, loginMethods: ['email'] })).toBe(false);
    expect(isAppConfig({ ...base, google: null, loginMethods: ['email'], email: { aud: 'email:s2' } })).toBe(false);
  });
});

describe('hana:auth-params', () => {
  const sessionPublicKey = new Uint8Array(32).fill(1);
  const salt = new Uint8Array(32).fill(2);
  const n = { signer: 'hana-signer.testnet', scopeId: 's1', sessionPublicKey, expiresAtMs: 1_900_000_000_000, keyIndex: 0, maxUses: 1, salt };
  const followKey = new Uint8Array(32).fill(5);
  const params = (over: Record<string, unknown> = {}) => ({
    v: 1,
    t: 'hana:auth-params',
    pk: 'pk_test_1111111111111111',
    appName: 'App',
    parentOrigin: 'https://partner.example',
    scopeId: 's1',
    signer: n.signer,
    ...client,
    sessionPublicKey,
    expiresAtMs: n.expiresAtMs,
    salt,
    keyIndex: 0,
    maxUses: 1,
    nonce: sessionNonce(n),
    relayId: relayIdFor(new Uint8Array(32).fill(3)),
    relayKey: new Uint8Array(32).fill(4),
    ...over,
  });
  const taken = (over: Record<string, unknown>) => parseWindowMessage(params(over), ['hana:auth-params']) !== null;
  const none = { clientId: null, mode: null };

  it('no client: only with methods that are email alone', () => {
    expect(taken({ ...none, methods: ['email'], followKey })).toBe(true);
    expect(taken({ ...none, methods: ['email'], method: 'email', emailHint: 'a@example.com', followKey })).toBe(true);
    expect(taken({ ...none, methods: ['email'] })).toBe(true); // the export window's child
    expect(taken(none)).toBe(false);
    for (const methods of [[], ['google'], ['google', 'email'], ['email', 'google']]) expect(taken({ ...none, methods, followKey }), JSON.stringify(methods)).toBe(false);
    for (const methods of [['passkey'], ['email', 'passkey'], ['google', 'passkey'], ['google', 'email', 'passkey']]) {
      expect(taken({ ...none, methods, followKey, passkeyExpiresAtMs: 1_900_000_000_000 }), JSON.stringify(methods)).toBe(false);
    }
  });

  it('the client and its mode are null together or not at all; a client beside email alone is refused too', () => {
    const over = { methods: ['email'], followKey };
    expect(taken({ ...over, clientId: null })).toBe(false);
    expect(taken({ ...over, mode: null })).toBe(false);
    expect(taken(over)).toBe(false);
    for (const methods of [undefined, ['google', 'email']]) {
      const m = methods ? { methods, followKey } : {};
      expect(taken(m)).toBe(true);
      expect(taken({ ...m, clientId: null })).toBe(false);
      expect(taken({ ...m, mode: null })).toBe(false);
      expect(taken({ ...m, clientId: '' })).toBe(false);
    }
  });

  it('nothing only Google uses goes with no client: the method, a Google link task, the email record', () => {
    const over = { ...none, methods: ['email'], followKey };
    const nonce = linkNewNonce(n.signer, 's1', new Uint8Array(32).fill(6), 'google', 0, salt);
    const google = { kind: 'link', provider: 'google', prove: { method: 'google', nonce, loginHint: null } };
    const mail = { kind: 'link', provider: 'email', prove: { method: 'email', purpose: 'link_new', commitment: { scopeId: 's1', rootIk: 'ab'.repeat(32), epoch: 0, salt: Array.from(salt) } } };
    expect(taken({ ...over, method: 'google' })).toBe(false);
    expect(taken({ ...over, task: google })).toBe(false);
    expect(taken({ ...over, task: mail })).toBe(true);
    expect(taken({ ...none, followKey, emailRecord: true })).toBe(false);
    // With the client, both tasks are as before.
    expect(taken({ methods: ['google', 'email'], followKey, task: google })).toBe(true);
    expect(taken({ methods: ['google', 'email'], followKey, task: mail })).toBe(true);
    expect(taken({ followKey, emailRecord: true })).toBe(true);
  });
});
