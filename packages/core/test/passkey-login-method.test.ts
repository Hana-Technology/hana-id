// passkey-spec.md piece 6, P5-a: `passkey` as a sign-in method in the protocol. What takes it: the app's methods as
// `GET /v1/app` answers them (beside Google, last), and a wallet's sign-ins as `hana.account()` and `linkChanged`
// report them (an SDK built from this code takes them; older ones refuse them, so a vault sends them only to an SDK that
// takes them, piece 6's gate). Piece 6-3: `hana_login` may ask for a passkey by name, and `hana.account()` carries the
// passkey's removal. What still refuses it: a link (`hana_linkAccount`, the sign-in window's link task), since a
// passkey can never be linked as a new side; and the window's offered methods without what a passkey needs beside it
// (piece 6-1: passkey-relay.test.ts has the offer itself).
import { describe, expect, it } from 'vitest';
import { isAppConfig } from '../src/api-types.ts';
import { LOGIN_METHODS, TOKEN_LOGIN_METHODS, isLoginMethod, isTokenLoginMethod, parsePortEvent, parsePortReply, parsePortRequest, parseWindowMessage } from '../src/protocol.ts';
import { relayIdFor, sessionNonce } from '../src/layouts.ts';

const g = { scopeId: 's1', signer: 'x', google: { clientId: 'c', mode: 'shared' }, requestId: 'r' };

const authParams = (over: Record<string, unknown> = {}) => {
  const sessionPublicKey = new Uint8Array(32).fill(1);
  const salt = new Uint8Array(32).fill(2);
  const n = { signer: 'hana-signer.testnet', scopeId: 's1', sessionPublicKey, expiresAtMs: 1_900_000_000_000, keyIndex: 0, maxUses: 1, salt };
  return {
    v: 1,
    t: 'hana:auth-params',
    pk: 'pk_test_1111111111111111',
    appName: 'App',
    parentOrigin: 'https://partner.example',
    scopeId: 's1',
    signer: n.signer,
    clientId: 'c.apps.googleusercontent.com',
    mode: 'shared',
    sessionPublicKey,
    expiresAtMs: n.expiresAtMs,
    salt,
    keyIndex: 0,
    maxUses: 1,
    nonce: sessionNonce(n),
    relayId: relayIdFor(new Uint8Array(32).fill(3)),
    relayKey: new Uint8Array(32).fill(4),
    ...over,
  };
};

describe('the two lists', () => {
  it('a sign-in method is google, email or passkey; a token method google or email; nothing else is either', () => {
    expect(LOGIN_METHODS).toEqual(['google', 'email', 'passkey']);
    expect(TOKEN_LOGIN_METHODS).toEqual(['google', 'email']);
    for (const m of LOGIN_METHODS) expect(isLoginMethod(m), m).toBe(true);
    for (const m of TOKEN_LOGIN_METHODS) expect(isTokenLoginMethod(m), m).toBe(true);
    expect(isTokenLoginMethod('passkey')).toBe(false);
    for (const v of ['apple', 'Passkey', 'PASSKEY', ' passkey', 'webauthn', '', null, undefined, 1, ['passkey'], { passkey: true }]) {
      expect(isLoginMethod(v), String(v)).toBe(false);
      expect(isTokenLoginMethod(v), String(v)).toBe(false);
    }
  });
});

describe('GET /v1/app as the vault checks it (isAppConfig)', () => {
  it('takes a passkey beside Google, last, with or without email', () => {
    expect(isAppConfig({ ...g, loginMethods: ['google', 'passkey'] })).toBe(true);
    expect(isAppConfig({ ...g, loginMethods: ['google', 'email', 'passkey'], email: { aud: 'email:s1' } })).toBe(true);
  });

  it('refuses a passkey without Google, out of order, twice, or with email but no email client', () => {
    for (const loginMethods of [['passkey'], ['passkey', 'google'], ['google', 'passkey', 'email'], ['email', 'passkey'], ['google', 'passkey', 'passkey']]) {
      expect(isAppConfig({ ...g, loginMethods, email: { aud: 'email:s1' } }), JSON.stringify(loginMethods)).toBe(false);
      expect(isAppConfig({ ...g, loginMethods }), JSON.stringify(loginMethods)).toBe(false);
    }
    // Not without Google either: the passkey screens count on Google beside them, and the API answers none without it.
    expect(isAppConfig({ ...g, google: null, loginMethods: ['email', 'passkey'], email: { aud: 'email:s1' } })).toBe(false);
    expect(isAppConfig({ ...g, google: null, loginMethods: ['passkey'] })).toBe(false);
    expect(isAppConfig({ ...g, loginMethods: ['google', 'email', 'passkey'] })).toBe(false);
    expect(isAppConfig({ ...g, loginMethods: ['google', 'passkey'], email: { aud: 'email:s1' } })).toBe(false);
  });

  it('every answer an API without passkeys gives is taken exactly as before', () => {
    expect(isAppConfig({ ...g })).toBe(true);
    expect(isAppConfig({ ...g, loginMethods: ['google'] })).toBe(true);
    expect(isAppConfig({ ...g, loginMethods: ['google', 'email'], email: { aud: 'email:s1' } })).toBe(true);
    expect(isAppConfig({ ...g, loginMethods: ['google', 'email'] })).toBe(false);
  });
});

describe('hana.account()’s passkeyRemoval (piece 6-3)', () => {
  const methods = [
    { provider: 'passkey', status: 'active', effectiveAtMs: null, root: true },
    { provider: 'email', status: 'active', effectiveAtMs: 4, root: false },
  ];
  const removal = { effectiveAtMs: 1_900_000_000_000, requestedByKind: 'email', inForce: false, final: false };
  const reply = (result: unknown) => parsePortReply({ v: 1, id: '1', result }, 'hana_account');

  it('absent (an older vault, or an answer to an older SDK), null, or a removal waiting, in force, or recorded', () => {
    expect(reply({ methods })).not.toBeNull();
    expect(reply({ methods, passkeyRemoval: null })).not.toBeNull();
    expect(reply({ methods, passkeyRemoval: removal })).not.toBeNull();
    expect(reply({ methods, passkeyRemoval: { ...removal, inForce: true } })).not.toBeNull();
    expect(reply({ methods, passkeyRemoval: { ...removal, inForce: true, final: true } })).not.toBeNull();
    for (const requestedByKind of ['google', 'passkey', null]) expect(reply({ methods, passkeyRemoval: { ...removal, requestedByKind } }), String(requestedByKind)).not.toBeNull();
  });

  it('refuses any other shape: a recorded removal not in force, an unknown kind, a bad time, an extra or missing key', () => {
    expect(reply({ methods, passkeyRemoval: { ...removal, final: true } })).toBeNull();
    expect(reply({ methods, passkeyRemoval: { ...removal, requestedByKind: 'apple' } })).toBeNull();
    expect(reply({ methods, passkeyRemoval: { ...removal, effectiveAtMs: -1 } })).toBeNull();
    expect(reply({ methods, passkeyRemoval: { ...removal, effectiveAtMs: 1.5 } })).toBeNull();
    expect(reply({ methods, passkeyRemoval: { ...removal, inForce: 'yes' } })).toBeNull();
    expect(reply({ methods, passkeyRemoval: { ...removal, sub: 'ab'.repeat(32) } })).toBeNull();
    const { final: _final, ...missing } = removal;
    expect(reply({ methods, passkeyRemoval: missing })).toBeNull();
    expect(reply({ methods, passkeyRemoval: true })).toBeNull();
    expect(reply({ methods, passkeyRemoval: null, extra: 1 })).toBeNull();
  });
});

describe('a wallet’s sign-ins (hana.account(), linkChanged, hana_linkAccount’s answer)', () => {
  it('an SDK built from this code takes a passkey as the root or a member', () => {
    const account = {
      methods: [
        { provider: 'passkey', status: 'active', effectiveAtMs: null, root: true },
        { provider: 'google', status: 'pending', effectiveAtMs: 5, root: false },
        { provider: 'email', status: 'active', effectiveAtMs: 4, root: false },
      ],
    };
    expect(parsePortReply({ v: 1, id: '1', result: account }, 'hana_account')).not.toBeNull();
    expect(parsePortEvent({ v: 1, event: 'linkChanged', data: { provider: 'passkey', status: 'removed', effectiveAtMs: null } })).not.toBeNull();
    expect(parsePortEvent({ v: 1, event: 'linkChanged', data: { provider: 'passkey', status: 'pending', effectiveAtMs: 9 } })).not.toBeNull();
    expect(parsePortReply({ v: 1, id: '1', result: { provider: 'passkey', status: 'pending', effectiveAtMs: 5 } }, 'hana_linkAccount')).not.toBeNull();
    // Anything else is refused as before.
    expect(parsePortEvent({ v: 1, event: 'linkChanged', data: { provider: 'Passkey', status: 'removed', effectiveAtMs: null } })).toBeNull();
    expect(parsePortReply({ v: 1, id: '1', result: { methods: [{ provider: 'webauthn', status: 'active', effectiveAtMs: null, root: true }] } }, 'hana_account')).toBeNull();
  });
});

describe('asking for a passkey by name (piece 6-3), never linking one', () => {
  it('hana_login takes a passkey by name, without an email hint; hana_linkAccount refuses one', () => {
    expect(parsePortRequest({ v: 1, id: '1', method: 'hana_login', params: { method: 'email' } })).not.toBeNull();
    expect(parsePortRequest({ v: 1, id: '1', method: 'hana_login', params: { method: 'passkey' } })).not.toBeNull();
    expect(parsePortRequest({ v: 1, id: '1', method: 'hana_login', params: { method: 'passkey', popupBlocked: true } })).not.toBeNull();
    expect(parsePortRequest({ v: 1, id: '1', method: 'hana_login', params: { method: 'passkey', emailHint: 'a@b.example' } })).toBeNull();
    expect(parsePortRequest({ v: 1, id: '1', method: 'hana_login', params: { method: 'google', emailHint: 'a@b.example' } })).toBeNull();
    expect(parsePortRequest({ v: 1, id: '1', method: 'hana_login', params: { emailHint: 'a@b.example' } })).not.toBeNull();
    for (const method of ['Passkey', 'webauthn', '', null, 1]) expect(parsePortRequest({ v: 1, id: '1', method: 'hana_login', params: { method } }), String(method)).toBeNull();
    expect(parsePortRequest({ v: 1, id: '1', method: 'hana_linkAccount', params: { method: 'google' } })).not.toBeNull();
    expect(parsePortRequest({ v: 1, id: '1', method: 'hana_linkAccount', params: { method: 'passkey' } })).toBeNull();
  });

  it('the sign-in window’s offered methods (without the proof’s end time), its method and its link task', () => {
    const followKey = new Uint8Array(32).fill(5);
    expect(parseWindowMessage(authParams({ methods: ['google', 'email'], followKey }), ['hana:auth-params'])).not.toBeNull();
    for (const methods of [['google', 'email', 'passkey'], ['google', 'passkey'], ['passkey']]) {
      expect(parseWindowMessage(authParams({ methods, followKey }), ['hana:auth-params']), JSON.stringify(methods)).toBeNull();
    }
    // A passkey asked for by name only where one is offered (passkey-relay.test.ts has the offered form).
    expect(parseWindowMessage(authParams({ methods: ['google', 'email'], method: 'passkey', followKey }), ['hana:auth-params'])).toBeNull();
    const task = { kind: 'link', provider: 'google', prove: { method: 'google', nonce: 'N'.repeat(43), loginHint: null } };
    expect(parseWindowMessage(authParams({ followKey, task }), ['hana:auth-params'])).not.toBeNull();
    expect(parseWindowMessage(authParams({ followKey, task: { ...task, provider: 'passkey' } }), ['hana:auth-params'])).toBeNull();
  });
});
