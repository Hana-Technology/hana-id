// passkey-spec.md piece 6, PR 6-1: what the vault and the sign-in window say to each other about a passkey. The
// window relays the device's answer (no claims: the vault builds the proof from its own); the vault offers a passkey
// in auth-params with the proof's end time and the follow-up key, and tells the window, before anything is sent, why
// an answer opened nothing yet (`passkey_check`).
import { describe, expect, it } from 'vitest';
import { base64UrlEncode } from '../src/bytes.ts';
import { relayIdFor, sessionNonce } from '../src/layouts.ts';
import { LOGIN_STAGES, PASSKEY_SDK_MIN, parsePortEvent, parseWindowMessage } from '../src/protocol.ts';
import { sdkAtLeast } from '../src/support-id.ts';
import { PASSKEY_ANSWER_LIMITS, isFollowNotice, isRelayPasskey, isRelayPasskeyAnswer, isRelayPayload, isUnansweredNotice } from '../src/relay.ts';

const b64 = (n: number, fill = 1) => base64UrlEncode(new Uint8Array(n).fill(fill));
const ordinary = { form: 'ordinary', id: b64(16), authData: b64(37), clientData: b64(120), sig: b64(70) };
const registering = { ...ordinary, form: 'registering', key: { alg: 1, key: b64(33, 2) } };

describe('a relayed passkey answer', () => {
  it('takes the two forms, each part base64url in its one spelling and within its bounds', () => {
    expect(isRelayPasskeyAnswer(ordinary)).toBe(true);
    expect(isRelayPasskeyAnswer(registering)).toBe(true);
    expect(isRelayPasskeyAnswer({ ...registering, key: { alg: 2, key: b64(267) } })).toBe(true);
    expect(isRelayPasskeyAnswer({ ...ordinary, sig: b64(256) })).toBe(true);
    expect(isRelayPayload({ passkey: ordinary })).toBe(true);
    expect(isRelayPayload({ passkey: ordinary, timings: { authCheck: 1 } })).toBe(true);
    expect(isRelayPasskey({ passkey: ordinary } as never)).toBe(true);
    expect(isRelayPasskey({ idToken: 'x' } as never)).toBe(false);
  });

  it('refuses anything else: claims, a key on an ordinary answer, none on a registering one, sizes, spellings', () => {
    const L = PASSKEY_ANSWER_LIMITS;
    for (const bad of [
      { ...ordinary, key: registering.key },
      { ...registering, key: undefined },
      { ...registering, key: { alg: 1, key: b64(32) } },
      { ...registering, key: { alg: 2, key: b64(33) } },
      { ...registering, key: { alg: 3, key: b64(33) } },
      { ...registering, key: { alg: 1, key: b64(33), extra: 1 } },
      { ...ordinary, form: 'other' },
      { ...ordinary, aud: 'passkey:s1' },
      { ...ordinary, expiresAtMs: 1 },
      { ...ordinary, id: '' },
      { ...ordinary, id: b64(L.id[1] + 1) },
      { ...ordinary, authData: b64(L.authData[0] - 1) },
      { ...ordinary, authData: b64(L.authData[1] + 1) },
      { ...ordinary, clientData: b64(L.clientData[1] + 1) },
      { ...ordinary, sig: b64(L.sig[0] - 1) },
      { ...ordinary, sig: b64(L.sig[1] + 1) },
      { ...ordinary, id: `${b64(16)}=` },
      { ...ordinary, id: 'AQ+/' },
      // A second spelling of the same bytes (non-zero trailing bits).
      { ...ordinary, id: 'AR' },
      { ...ordinary, id: 5 },
      null,
      'passkey',
    ]) {
      expect(isRelayPasskeyAnswer(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(isRelayPayload({ passkey: ordinary, idToken: 'x' })).toBe(false);
    expect(isRelayPayload({ passkey: ordinary, error: 'x' })).toBe(false);
    expect(isRelayPayload({ passkey: { ...ordinary, key: registering.key } })).toBe(false);
  });
});

describe('the passkey_check notice', () => {
  it('a kind; a date with a removal only; a code with `unchecked` only; and it waits for an answer', () => {
    for (const n of [
      { t: 'passkey_check', result: 'not_ready' },
      { t: 'passkey_check', result: 'unchecked' },
      { t: 'passkey_check', result: 'unchecked', code: 'providers_disagree' },
      { t: 'passkey_check', result: 'removed', effectiveAtMs: 5 },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5 },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, waitMs: 600_000 },
      { t: 'passkey_check', result: 'removed', effectiveAtMs: 5, waitMs: 0, recorded: true },
    ]) {
      expect(isFollowNotice(n), JSON.stringify(n)).toBe(true);
      expect(isUnansweredNotice(n as never)).toBe(false);
    }
    for (const n of [
      { t: 'passkey_check' },
      { t: 'passkey_check', result: 'ok' },
      { t: 'passkey_check', result: 'removed' },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: -1 },
      { t: 'passkey_check', result: 'not_ready', effectiveAtMs: 5 },
      { t: 'passkey_check', result: 'not_ready', code: 'x' },
      { t: 'passkey_check', result: 'unchecked', code: 'Has Spaces' },
      { t: 'passkey_check', result: 'unchecked', code: 'x'.repeat(65) },
      { t: 'passkey_check', result: 'unchecked', sub: 'ab' },
      { t: 'passkey_check', result: 'not_ready', waitMs: 5 },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, waitMs: -1 },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, recorded: true },
      { t: 'passkey_check', result: 'removed', effectiveAtMs: 5, recorded: false },
    ]) {
      expect(isFollowNotice(n), JSON.stringify(n)).toBe(false);
    }
  });
});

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
const ok = (over: Record<string, unknown>) => parseWindowMessage(authParams(over), ['hana:auth-params']) !== null;

describe('auth-params offering a passkey', () => {
  const followKey = new Uint8Array(32).fill(5);
  const passkeyExpiresAtMs = 1_900_000_600_000;

  it('beside Google (and email), with the proof’s end time and the follow-up key', () => {
    expect(ok({ methods: ['google', 'passkey'], passkeyExpiresAtMs, followKey })).toBe(true);
    expect(ok({ methods: ['google', 'email', 'passkey'], passkeyExpiresAtMs, followKey })).toBe(true);
    // token_first's record login keeps its access-token slot beside a passkey.
    expect(ok({ methods: ['google', 'passkey'], passkeyExpiresAtMs, followKey, emailRecord: true })).toBe(true);
  });

  it('asked for by name (piece 6-3): only among the offered methods, with no email hint', () => {
    expect(ok({ methods: ['google', 'passkey'], passkeyExpiresAtMs, followKey, method: 'passkey' })).toBe(true);
    expect(ok({ methods: ['google', 'email', 'passkey'], passkeyExpiresAtMs, followKey, method: 'passkey' })).toBe(true);
    expect(ok({ methods: ['google', 'email'], followKey, method: 'passkey' })).toBe(false);
    expect(ok({ method: 'passkey' })).toBe(false);
    expect(ok({ methods: ['google', 'email', 'passkey'], passkeyExpiresAtMs, followKey, method: 'passkey', emailHint: 'a@b.example' })).toBe(false);
    // The email hint keeps its own rule beside an offered passkey: no method, or email.
    expect(ok({ methods: ['google', 'email', 'passkey'], passkeyExpiresAtMs, followKey, emailHint: 'a@b.example' })).toBe(true);
    expect(ok({ methods: ['google', 'email', 'passkey'], passkeyExpiresAtMs, followKey, method: 'email', emailHint: 'a@b.example' })).toBe(true);
    expect(ok({ methods: ['google', 'email', 'passkey'], passkeyExpiresAtMs, followKey, method: 'google', emailHint: 'a@b.example' })).toBe(false);
  });

  it('never alone, out of order, without its end time or key, or the end time without a passkey', () => {
    expect(ok({ methods: ['passkey'], passkeyExpiresAtMs, followKey })).toBe(false);
    expect(ok({ methods: ['passkey', 'google'], passkeyExpiresAtMs, followKey })).toBe(false);
    expect(ok({ methods: ['google', 'passkey', 'passkey'], passkeyExpiresAtMs, followKey })).toBe(false);
    expect(ok({ methods: ['google', 'passkey'], followKey })).toBe(false);
    expect(ok({ methods: ['google', 'passkey'], passkeyExpiresAtMs })).toBe(false);
    expect(ok({ methods: ['google', 'passkey'], passkeyExpiresAtMs: -1, followKey })).toBe(false);
    expect(ok({ methods: ['google', 'email'], passkeyExpiresAtMs, followKey })).toBe(false);
    expect(ok({ passkeyExpiresAtMs })).toBe(false);
    // Email's own rules hold: no address hint and no email record without email.
    expect(ok({ methods: ['google', 'passkey'], passkeyExpiresAtMs, followKey, emailHint: 'a@b.example' })).toBe(false);
    expect(ok({ methods: ['google', 'email', 'passkey'], passkeyExpiresAtMs, followKey, emailRecord: true })).toBe(false);
    // A Google-only message is the one older windows take, unchanged.
    expect(ok({})).toBe(true);
    expect(ok({ methods: ['google'], followKey })).toBe(false);
  });
});

describe('the passkey stage', () => {
  it('is a sign-in stage and a window signal, for an SDK of PASSKEY_SDK_MIN or later', () => {
    expect(PASSKEY_SDK_MIN).toBe('0.8.0');
    for (const sdk of ['0.0.0', '0.5.2', '0.7.0', '0.7.99']) expect(sdkAtLeast(sdk, PASSKEY_SDK_MIN), sdk).toBe(false);
    for (const sdk of ['0.8.0', '0.8.1', '1.0.0']) expect(sdkAtLeast(sdk, PASSKEY_SDK_MIN), sdk).toBe(true);
    expect(LOGIN_STAGES).toContain('passkey');
    expect(parsePortEvent({ v: 1, event: 'loginProgress', data: { stage: 'passkey' } })).not.toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress', stage: 'passkey' }, ['hana:auth-progress'])).not.toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress-ack', stage: 'passkey' }, ['hana:auth-progress-ack'])).not.toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress', stage: 'webauthn' }, ['hana:auth-progress'])).toBeNull();
  });
});

// Piece 6-4 (D1038): the backup chosen at sign-up, email only, gated by the vault on the contract's mark.
describe('the backup at sign-up', () => {
  const followKey = new Uint8Array(32).fill(5);
  const passkeyExpiresAtMs = 1_900_000_600_000;
  const token = `{"payload":"${'a'.repeat(40)}","signatures":[]}`;

  it('auth-params offers it only beside a passkey and email, and only as `true`', () => {
    expect(ok({ methods: ['google', 'email', 'passkey'], passkeyExpiresAtMs, followKey, signupBackup: true })).toBe(true);
    expect(ok({ methods: ['google', 'passkey'], passkeyExpiresAtMs, followKey, signupBackup: true })).toBe(false);
    expect(ok({ methods: ['google', 'email'], followKey, signupBackup: true })).toBe(false);
    expect(ok({ signupBackup: true })).toBe(false);
    for (const signupBackup of [false, 'true', 1, null]) expect(ok({ methods: ['google', 'email', 'passkey'], passkeyExpiresAtMs, followKey, signupBackup })).toBe(false);
  });

  it('the first answer carries it only beside a registering answer, as an email token of bounded size', () => {
    expect(isRelayPayload({ passkey: registering, backup: token })).toBe(true);
    expect(isRelayPasskey({ passkey: registering, backup: token } as unknown as Parameters<typeof isRelayPasskey>[0])).toBe(true);
    expect(isRelayPayload({ passkey: ordinary, backup: token })).toBe(false);
    for (const backup of ['', 'a.b.c', `{${'x'.repeat(4096)}`, 7, null]) expect(isRelayPayload({ passkey: registering, backup })).toBe(false);
    expect(isRelayPayload({ passkey: registering, backup: token, extra: 1 })).toBe(false);
    expect(isRelayPayload({ backup: token })).toBe(false);
  });

  it('a refusal is a `passkey_check` with its code, never without one', () => {
    expect(isFollowNotice({ t: 'passkey_check', result: 'backup_refused', code: 'has_wallet' })).toBe(true);
    expect(isFollowNotice({ t: 'passkey_check', result: 'backup_refused' })).toBe(false);
    expect(isFollowNotice({ t: 'passkey_check', result: 'backup_refused', code: 'Has-Wallet' })).toBe(false);
    expect(isFollowNotice({ t: 'passkey_check', result: 'backup_refused', code: 'has_wallet', effectiveAtMs: 1 })).toBe(false);
    expect(isFollowNotice({ t: 'passkey_check', result: 'not_ready', code: 'has_wallet' })).toBe(false);
  });
});
