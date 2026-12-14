// passkey-spec.md piece 6, PR 6-1: what the vault and the sign-in window say to each other about a passkey. The
// window relays the device's answer (no claims: the vault builds the proof from its own); the vault offers a passkey
// in auth-params with the proof's end time and the follow-up key, and tells the window, before anything is sent, why
// an answer opened nothing yet (`passkey_check`).
import { describe, expect, it } from 'vitest';
import { base64UrlEncode } from '../src/bytes.ts';
import { relayIdFor, sessionNonce } from '../src/layouts.ts';
import { LOGIN_STAGES, PASSKEY_SDK_MIN, parsePortEvent, parseWindowMessage } from '../src/protocol.ts';
import { sdkAtLeast } from '../src/support-id.ts';
import { PASSKEY_ANSWER_LIMITS, isFollowNotice, isRelayPasskey, isRelayPasskeyAnswer, isRelayPayload, isRelayRemoval, isUnansweredNotice, passkeyRemovalFailure, EMAIL_NOT_PROVED, GOOGLE_NOT_PROVED } from '../src/relay.ts';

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

describe('piece 6-5: a change to a waiting removal', () => {
  const ik = (c: string) => c.repeat(64);
  const change = { rootIk: ik('a'), epoch: 3, salt: b64(32, 7) };

  it('`removal_waiting` may say the passkey asked itself, and carry a change: identity keys, the epoch, a 32-byte salt', () => {
    for (const n of [
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, self: true },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, waitMs: 9, change },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, self: true, change },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, change: { ...change, by: { ik: ik('b'), provider: 'google' } } },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, change: { ...change, by: { ik: ik('b'), provider: 'email' } } },
    ]) {
      expect(isFollowNotice(n), JSON.stringify(n)).toBe(true);
    }
    for (const n of [
      // Only beside a waiting removal.
      { t: 'passkey_check', result: 'removed', effectiveAtMs: 5, self: true },
      { t: 'passkey_check', result: 'removed', effectiveAtMs: 5, change },
      { t: 'passkey_check', result: 'not_ready', change },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, self: false },
      // A change's parts in their one form: hex keys, a u64 epoch, 32 bytes of salt, nothing else (never a sub).
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, change: { ...change, rootIk: 'A'.repeat(64) } },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, change: { ...change, epoch: -1 } },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, change: { ...change, salt: b64(16) } },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, change: { ...change, sub: 'ab' } },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, change: { ...change, by: { ik: ik('a'), provider: 'google' } } },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, change: { ...change, by: { ik: ik('b'), provider: 'passkey' } } },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, change: { ...change, by: { ik: ik('b') } } },
      { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: 5, change: { rootIk: ik('a'), epoch: 3 } },
    ]) {
      expect(isFollowNotice(n), JSON.stringify(n)).toBe(false);
    }
  });

  it('the window’s answer: an action and an ordinary answer, nothing else', () => {
    expect(isRelayPayload({ removal: { action: 'keep', passkey: ordinary } })).toBe(true);
    expect(isRelayPayload({ removal: { action: 'unlink', passkey: ordinary } })).toBe(true);
    expect(isRelayRemoval({ removal: { action: 'keep', passkey: ordinary } } as never)).toBe(true);
    expect(isRelayRemoval({ passkey: ordinary } as never)).toBe(false);
    for (const bad of [
      { removal: { action: 'keep', passkey: registering } },
      { removal: { action: 'retire', passkey: ordinary } },
      { removal: { action: 'keep' } },
      { removal: { action: 'keep', passkey: ordinary, nonce: 'x' } },
      { removal: { action: 'keep', passkey: ordinary }, timings: { a: 1 } },
      { removal: { action: 'keep', passkey: ordinary }, passkey: ordinary },
      { removal: null },
    ]) {
      expect(isRelayPayload(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('`passkey_removal`: what became of it, with a code when not done and a date for a removal that took force', () => {
    for (const n of [
      { t: 'passkey_removal', action: 'keep', outcome: 'done' },
      { t: 'passkey_removal', action: 'unlink', outcome: 'done' },
      { t: 'passkey_removal', action: 'keep', outcome: 'none', code: 'no_removal' },
      { t: 'passkey_removal', action: 'keep', outcome: 'refused', code: 'stale_epoch', effectiveAtMs: 5, waitMs: 9 },
      { t: 'passkey_removal', action: 'keep', outcome: 'unknown', code: 'link_in_flight' },
      { t: 'passkey_removal', action: 'keep', outcome: 'late', code: 'sign_in_removed', effectiveAtMs: 5 },
    ]) {
      expect(isFollowNotice(n), JSON.stringify(n)).toBe(true);
      expect(isUnansweredNotice(n as never)).toBe(false);
    }
    for (const n of [
      { t: 'passkey_removal', action: 'retire', outcome: 'done' },
      { t: 'passkey_removal', action: 'keep', outcome: 'maybe' },
      { t: 'passkey_removal', action: 'keep', outcome: 'done', code: 'x' },
      { t: 'passkey_removal', action: 'keep', outcome: 'late' },
      { t: 'passkey_removal', action: 'keep', outcome: 'refused', waitMs: 9 },
      { t: 'passkey_removal', action: 'keep', outcome: 'refused', code: 'Bad Code' },
      { t: 'passkey_removal', action: 'keep', outcome: 'done', sub: 'ab' },
    ]) {
      expect(isFollowNotice(n), JSON.stringify(n)).toBe(false);
    }
  });

  it('a refusal’s code picks the removal flow’s line (D1027 H, J, L, M, N, O); anything unknown can’t be told apart from a send', () => {
    const expected: Record<string, string> = {
      token_invalid: 'not_you',
      scope_mismatch: 'not_you',
      unregistered_client: 'not_you',
      no_removal: 'none',
      sign_in_removed: 'late',
      link_mismatch: 'changed',
      stale_epoch: 'changed',
      not_in_account: 'changed',
      not_a_passkey: 'changed',
      last_sign_in: 'changed',
      rate_limited: 'busy',
      contract_paused: 'busy',
      near_unavailable: 'busy',
      relayer_busy: 'busy',
      token_expired: 'busy',
      nonce_mismatch: 'busy',
      bad_request: 'busy',
      link_pending: 'busy',
      link_in_flight: 'unknown',
      relayer_unavailable: 'unknown',
      timeout: 'unknown',
      api_unavailable: 'unknown',
      toString: 'unknown',
    };
    for (const [code, kind] of Object.entries(expected)) expect(passkeyRemovalFailure(code), code).toBe(kind);
    expect(passkeyRemovalFailure('constructor')).toBe('unknown');
    expect(passkeyRemovalFailure('__proto__')).toBe('unknown');
  });

  it('a backup’s check that didn’t finish is its own line (I): the code step’s reasons and Google’s, nothing else', () => {
    for (const code of [...EMAIL_NOT_PROVED, GOOGLE_NOT_PROVED]) expect(passkeyRemovalFailure(code), code).toBe('not_proved');
    expect([...EMAIL_NOT_PROVED]).toEqual(['email_cancelled', 'email_code_invalid', 'email_challenge_expired', 'email_rate_limited', 'email_unavailable']);
    expect(GOOGLE_NOT_PROVED).toBe('google_not_proved');
    // Google's own error codes are never taken as given: the vault names them all `google_not_proved`.
    expect(passkeyRemovalFailure('access_denied')).toBe('unknown');
    // Each fits the notice's code.
    for (const code of [...EMAIL_NOT_PROVED, GOOGLE_NOT_PROVED]) expect(isFollowNotice({ t: 'passkey_removal', action: 'keep', outcome: 'refused', code, effectiveAtMs: 5, waitMs: 9 })).toBe(true);
  });
});

describe('a backup’s notice of a waiting removal (`removal_waiting`, piece 6-5b)', () => {
  const ik = (c: string) => c.repeat(64);
  const google = { method: 'google', nonce: 'A'.repeat(43), loginHint: 'g-1' };
  const email = { method: 'email', purpose: 'link_change', commitment: { scopeId: 's1', action: 'cancel-retire-root', rootIk: ik('a'), memberIk: ik('b'), epoch: 3, salt: [1, 2] } };

  it('is dated, with its wait; may say this sign-in asked; may carry the proof Keep needs (Google’s nonce, or a link_change code)', () => {
    for (const n of [
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 9 },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 0, self: true },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 9, prove: google },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 9, self: true, prove: email },
    ]) {
      expect(isFollowNotice(n), JSON.stringify(n)).toBe(true);
      // It waits for the window's answer.
      expect(isUnansweredNotice(n as never)).toBe(false);
    }
  });

  it('refuses anything else: no date or wait, `self: false`, a proof for another purpose, a sub, a key, a change', () => {
    for (const n of [
      { t: 'removal_waiting' },
      { t: 'removal_waiting', effectiveAtMs: 5 },
      { t: 'removal_waiting', waitMs: 9 },
      { t: 'removal_waiting', effectiveAtMs: -1, waitMs: 9 },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 1.5 },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 9, self: false },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 9, prove: { ...email, purpose: 'session' } },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 9, prove: { ...email, purpose: 'link_new' } },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 9, prove: { method: 'google', nonce: 'short', loginHint: null } },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 9, prove: { method: 'passkey' } },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 9, prove: null },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 9, sub: 'ab' },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 9, rootIk: ik('a') },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 9, change: { rootIk: ik('a'), epoch: 3, salt: b64(32) } },
      { t: 'removal_waiting', effectiveAtMs: 5, waitMs: 9, recorded: true },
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

describe('`removal_unchecked` (D1048): the vault couldn’t tell whether a removal waits', () => {
  it('carries nothing but its name', () => {
    expect(isFollowNotice({ t: 'removal_unchecked' })).toBe(true);
    for (const extra of [{ effectiveAtMs: 5 }, { code: 'x' }, { prove: { method: 'google', nonce: 'n', loginHint: null } }, { self: true }]) expect(isFollowNotice({ t: 'removal_unchecked', ...extra })).toBe(false);
  });
});
});
