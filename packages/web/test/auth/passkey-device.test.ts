// @vitest-environment happy-dom
// docs/passkey-spec.md piece 6, PR 6-2: the window's WebAuthn options and answers (passkey-device.ts), the saved
// passkeys (passkey-store.ts), and the login entry's notice handed to the email step (login-storage.ts `ahead`).
import { p256 } from '@noble/curves/nist';
import { base64UrlEncode, concatBytes, fromHex, relayIdFor } from '@hana-id/core';
import { PASSKEY_ALG_ES256 as ES256, PASSKEY_ALG_RS256 as RS256, type PasskeyAlg, ordinaryChallenge, passkeyAud, passkeyCred, passkeySessionNonce, registeringChallenge } from '@hana-id/core/passkey';
import { beforeEach, describe, expect, it } from 'vitest';
import { LOGIN_ENTRY_PREFIX, storeLoginEntry, takeLogin } from '../../src/auth/login-storage.ts';
import { PROMPT_MARGIN_MS, PROMPT_TIMEOUT_MAX_MS, PROMPT_TIMEOUT_MIN_MS, createOptions, deviceErrorCode, deviceRefusal, getOptions, madePasskey, passkeyName, promptTimeout, registeringChallengeFor, relayAnswer, signInChallenge, webAuthnIn } from '../../src/auth/passkey-device.ts';
import { PASSKEYS_SAVED_KEY, PASSKEYS_SAVED_MAX, readSavedPasskeys, savePasskey, savedPasskey } from '../../src/auth/passkey-store.ts';
import { domError } from './passkey-helpers.ts';

const ES = ES256 as PasskeyAlg;
const RS = RS256 as PasskeyAlg;

const SESSION = {
  signer: 'hana-signer.testnet',
  scopeId: 's1',
  sessionPublicKey: new Uint8Array(32).fill(7),
  expiresAtMs: 1_900_000_000_000,
  keyIndex: 0,
  maxUses: 1,
  salt: new Uint8Array(32).fill(9),
  passkeyExpiresAtMs: 1_800_000_600_000,
};
const CLAIMS = () => ({
  aud: passkeyAud('s1'),
  expiresAtMs: SESSION.passkeyExpiresAtMs,
  nonce: passkeySessionNonce({ signer: SESSION.signer, scopeId: 's1', sessionPublicKey: SESSION.sessionPublicKey, expiresAtMs: SESSION.expiresAtMs, keyIndex: 0, maxUses: 1, salt: SESSION.salt }),
});

describe('WebAuthn in this browser', () => {
  it('needs PublicKeyCredential and both credential calls', () => {
    const credentials = { create: async () => null, get: async () => null };
    expect(webAuthnIn({ PublicKeyCredential: function () {}, navigator: { credentials } })).not.toBeNull();
    expect(webAuthnIn({ navigator: { credentials } })).toBeNull();
    expect(webAuthnIn({ PublicKeyCredential: function () {}, navigator: {} })).toBeNull();
    expect(webAuthnIn({ PublicKeyCredential: function () {}, navigator: { credentials: { get: async () => null } } })).toBeNull();
    expect(webAuthnIn({})).toBeNull();
  });
});

describe('the challenges: built here, from the vault’s checked parameters only', () => {
  it('a sign-in’s is the ordinary challenge of the app’s audience, the end time and the session nonce', () => {
    expect(signInChallenge(SESSION)).toEqual(ordinaryChallenge(CLAIMS()));
  });

  it('a registering one names the passkey’s id and key', () => {
    const made = { id: new Uint8Array(16).fill(3), alg: ES, key: new Uint8Array(33).fill(2) };
    expect(registeringChallengeFor(SESSION, made)).toEqual(registeringChallenge(CLAIMS(), { cred: passkeyCred(made.id), alg: made.alg, key: made.key }));
  });

  it('any change of the session changes the challenge', () => {
    const base = signInChallenge(SESSION);
    for (const over of [{ scopeId: 's2' }, { expiresAtMs: SESSION.expiresAtMs + 1 }, { passkeyExpiresAtMs: SESSION.passkeyExpiresAtMs + 1 }, { maxUses: 2 }, { keyIndex: 1 }]) {
      expect(signInChallenge({ ...SESSION, ...over })).not.toEqual(base);
    }
  });
});

describe('the device’s options (6.3 C, 6.7 item 4)', () => {
  it('create: the exact host, a random handle, W26, ES256 then RS256, discoverable, verified, no attestation, the exclusions', () => {
    const ids = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])];
    const handle = new Uint8Array(32).fill(5);
    const o = createOptions({ rpId: 'auth.example.test', excludeIds: ids, userHandle: handle, challenge: new Uint8Array(32), now: new Date(2026, 11, 11, 14, 5), timeout: 120_000 }).publicKey!;
    expect(o.timeout).toBe(120_000);
    expect(o.rp).toEqual({ id: 'auth.example.test', name: 'Journear Passport' });
    expect(o.user.name).toBe('Journear Passport · 11 Dec 2026, 14:05');
    expect(o.user.displayName).toBe(o.user.name);
    expect(new Uint8Array(o.user.id as ArrayBuffer)).toEqual(handle);
    expect(o.pubKeyCredParams).toEqual([
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -257 },
    ]);
    expect(o.authenticatorSelection).toEqual({ residentKey: 'required', requireResidentKey: true, userVerification: 'required' });
    expect(o.attestation).toBe('none');
    expect(o.excludeCredentials?.map((c) => new Uint8Array(c.id as ArrayBuffer))).toEqual(ids);
    // Copies: zeroing the handle afterwards leaves the options alone, and the other way round.
    handle.fill(0);
    expect(new Uint8Array(o.user.id as ArrayBuffer)[0]).toBe(5);
  });

  it('the name: the device’s own time, two digits for the time, no locale', () => {
    expect(passkeyName(new Date(2027, 0, 2, 3, 4))).toBe('Journear Passport · 2 Jan 2027, 03:04');
  });

  it('get: the host, the challenge, user verification; a registering prompt allows its one passkey', () => {
    const c = new Uint8Array(32).fill(1);
    expect(getOptions({ rpId: 'auth.example.test', challenge: c, timeout: 60_000 }).publicKey).toEqual({ rpId: 'auth.example.test', challenge: c.buffer, timeout: 60_000, userVerification: 'required' });
    const one = getOptions({ rpId: 'auth.example.test', challenge: c, timeout: 60_000, allow: new Uint8Array([9]) }).publicKey!;
    expect(one.allowCredentials?.map((x) => [x.type, Array.from(new Uint8Array(x.id as ArrayBuffer))])).toEqual([['public-key', [9]]]);
  });
});

describe('how long a sheet may wait (WebAuthn `timeout`)', () => {
  const now = 1_800_000_000_000;
  it('the time left before the proof’s end, less the margin, held to 30 s … 300 s', () => {
    expect([PROMPT_TIMEOUT_MIN_MS, PROMPT_TIMEOUT_MAX_MS, PROMPT_MARGIN_MS]).toEqual([30_000, 300_000, 30_000]);
    expect(promptTimeout(now + 600_000, now)).toBe(300_000);
    expect(promptTimeout(now + 200_000, now)).toBe(170_000);
    expect(promptTimeout(now + 40_000, now)).toBe(30_000);
  });

  it('none once the end time, less the margin, has passed: the window stops instead of prompting', () => {
    expect(promptTimeout(now + PROMPT_MARGIN_MS, now)).toBeNull();
    expect(promptTimeout(now - 1, now)).toBeNull();
    expect(promptTimeout(Number.NaN, now)).toBeNull();
  });
});

describe('a refused device call (6.3 F, G)', () => {
  it.each([
    ['NotAllowedError', 'get', 'cancelled'],
    ['AbortError', 'create', 'cancelled'],
    ['SecurityError', 'get', 'security'],
    ['SecurityError', 'create', 'security'],
    ['InvalidStateError', 'create', 'exists'],
    ['NotSupportedError', 'create', 'unsupported'],
    ['ConstraintError', 'create', 'unsupported'],
    ['UnknownError', 'create', 'unsupported'],
    ['UnknownError', 'get', 'failed'],
    ['InvalidStateError', 'get', 'failed'],
  ] as const)('%s from %s: %s', (name, call, want) => {
    expect(deviceRefusal(domError(name), call)).toBe(want);
  });

  it('a code for the report: the error’s name only, never its message', () => {
    expect(deviceErrorCode(domError('NotAllowedError'))).toBe('webauthn_notallowed');
    expect(deviceErrorCode(new TypeError('secret detail'))).toBe('webauthn_type');
    expect(deviceErrorCode({ name: '<script>' })).toBe('webauthn_unknown');
    expect(deviceErrorCode('x')).toBe('webauthn_unknown');
  });
});

describe('what the device gave', () => {
  const priv = p256.utils.randomPrivateKey();
  const spki = concatBytes(fromHex('3059301306072a8648ce3d020106082a8648ce3d030107034200'), p256.getPublicKey(priv, false));
  const made = (over: Record<string, unknown> = {}) =>
    ({ type: 'public-key', rawId: new Uint8Array([1, 2, 3]).buffer, response: { getPublicKey: () => spki.buffer, getPublicKeyAlgorithm: () => -7, ...over } }) as unknown as Credential;

  it('a made passkey: its id and its key in the identity rule’s form', () => {
    expect(madePasskey(made())).toEqual({ id: new Uint8Array([1, 2, 3]), alg: ES, key: p256.getPublicKey(priv, true) });
  });

  it('no key, an unknown or mismatched algorithm, or not a passkey: nothing', () => {
    expect(madePasskey(made({ getPublicKey: () => null }))).toBeNull();
    expect(madePasskey(made({ getPublicKeyAlgorithm: () => -8 }))).toBeNull();
    expect(madePasskey(made({ getPublicKeyAlgorithm: () => -257 }))).toBeNull();
    expect(madePasskey(made({ getPublicKey: () => new Uint8Array(10).buffer }))).toBeNull();
    expect(madePasskey(null)).toBeNull();
    expect(madePasskey({ type: 'password' } as unknown as Credential)).toBeNull();
  });

  it('an answer in the relay’s form; a registering one must be that passkey’s and carries its key', () => {
    const answer = { type: 'public-key', rawId: new Uint8Array([1, 2, 3]).buffer, response: { authenticatorData: new Uint8Array([4]).buffer, clientDataJSON: new Uint8Array([5]).buffer, signature: new Uint8Array([6]).buffer } } as unknown as Credential;
    expect(relayAnswer(answer, null)).toEqual({ form: 'ordinary', id: 'AQID', authData: 'BA', clientData: 'BQ', sig: 'Bg' });
    const mine = { id: new Uint8Array([1, 2, 3]), alg: ES, key: new Uint8Array(33).fill(2) };
    expect(relayAnswer(answer, mine)).toEqual({ form: 'registering', id: 'AQID', authData: 'BA', clientData: 'BQ', sig: 'Bg', key: { alg: ES, key: base64UrlEncode(mine.key) } });
    expect(relayAnswer(answer, { ...mine, id: new Uint8Array([9]) })).toBeNull();
    expect(relayAnswer({ ...answer, response: {} } as unknown as Credential, null)).toBeNull();
  });
});

describe('the saved passkeys (auth origin localStorage, public values only)', () => {
  beforeEach(() => window.localStorage.clear());
  const es = (i: number) => ({ id: new Uint8Array([i, i]), alg: ES, key: new Uint8Array(33).fill(i) });

  it('newest first, one entry per id, at most PASSKEYS_SAVED_MAX', () => {
    for (let i = 1; i <= PASSKEYS_SAVED_MAX + 3; i++) expect(savePasskey(window.localStorage, es(i))).toBe(true);
    savePasskey(window.localStorage, es(10));
    const list = readSavedPasskeys(window.localStorage);
    expect(list).toHaveLength(PASSKEYS_SAVED_MAX);
    expect(list[0]!.id).toBe(base64UrlEncode(es(10).id));
    expect(list.filter((p) => p.id === base64UrlEncode(es(10).id))).toHaveLength(1);
    expect(savedPasskey(window.localStorage, base64UrlEncode(es(23).id))?.key).toBe(base64UrlEncode(es(23).key));
    expect(savedPasskey(window.localStorage, base64UrlEncode(es(1).id))).toBeNull();
  });

  it('refuses a key of the wrong size; an RSA key is 267 bytes', () => {
    expect(savePasskey(window.localStorage, { id: new Uint8Array([1]), alg: ES, key: new Uint8Array(32) })).toBe(false);
    expect(savePasskey(window.localStorage, { id: new Uint8Array([1]), alg: RS, key: new Uint8Array(267) })).toBe(true);
  });

  it('a damaged, foreign or blocked storage reads as none, and saving there fails quietly', () => {
    for (const v of ['not json', '[]', '{"v":2,"list":[]}', JSON.stringify({ v: 1, list: [{ id: 'AQ', alg: 1, key: 'x', extra: 1 }] })]) {
      window.localStorage.setItem(PASSKEYS_SAVED_KEY, v);
      expect(readSavedPasskeys(window.localStorage)).toEqual([]);
    }
    expect(readSavedPasskeys(null)).toEqual([]);
    expect(savePasskey(null, es(1))).toBe(false);
    const full = { getItem: () => null, setItem: () => { throw new Error('quota'); } } as unknown as Storage;
    expect(savePasskey(full, es(1))).toBe(false);
  });
});

describe('the login entry’s handed-over notice (`ahead`)', () => {
  beforeEach(() => window.sessionStorage.clear());
  const rid = relayIdFor(new Uint8Array(32).fill(1));
  const follow = { followKey: new Uint8Array(32).fill(2), home: rid, next: 2 };

  it('kept with `next` and given back once', () => {
    const ahead = { iv: 'A'.repeat(16), ct: 'B'.repeat(40), serverTimeMs: 1_800_000_000_000 };
    storeLoginEntry(window.sessionStorage, rid, new Uint8Array(32).fill(3), 1_800_000_000_000, undefined, { ...follow, ahead });
    expect(takeLogin(window.sessionStorage, rid, 1_800_000_000_000)?.ahead).toEqual(ahead);
    expect(takeLogin(window.sessionStorage, rid, 1_800_000_000_000)).toBeNull();
  });

  it('never without `next`; a malformed one is dropped (as every malformed part of the entry is)', () => {
    const ahead = { iv: 'A'.repeat(16), ct: 'B'.repeat(40), serverTimeMs: 1 };
    expect(() => storeLoginEntry(window.sessionStorage, rid, new Uint8Array(32), 1, undefined, { followKey: follow.followKey, ahead })).toThrow();
    for (const a of [{ iv: 'A'.repeat(15), ct: 'B'.repeat(40), t: 1 }, { iv: 'A'.repeat(16), ct: 'B', t: 1 }, { iv: 'A'.repeat(16), ct: 'B'.repeat(40), t: -1 }, { iv: 'A'.repeat(16), ct: 'B'.repeat(40), t: 1, x: 1 }]) {
      storeLoginEntry(window.sessionStorage, rid, new Uint8Array(32).fill(3), 1, undefined, follow);
      const e = JSON.parse(window.sessionStorage.getItem(LOGIN_ENTRY_PREFIX + rid)!);
      window.sessionStorage.setItem(LOGIN_ENTRY_PREFIX + rid, JSON.stringify({ ...e, a }));
      const taken = takeLogin(window.sessionStorage, rid, 1);
      expect(taken?.next).toBe(2);
      expect(taken?.ahead).toBeUndefined();
    }
  });
});
