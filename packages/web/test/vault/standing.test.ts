// D995 (sign-in step 4): the rule that lets a Google sign-in go ahead without waiting for google-match
// (src/vault/standing.ts). Every part of the rule is required: each test below changes exactly one input from a
// qualifying sign-in and expects "wait". The sign-in's own use of the rule is in match-not-awaited.test.ts.
import { identityKeyHex } from '@hana-id/core';
import { describe, expect, it } from 'vitest';
import { type StandingInput, type StandingRead, isPlainGoogleAnswer, judgeStanding } from '../../src/vault/standing.ts';

const SCOPE = 's1';
const G = { provider: 'google', sub: '110248495921238986420' };
const E = { provider: 'email', sub: `e1.${'Q'.repeat(43)}` };
const KEY = identityKeyHex(SCOPE, G.provider, G.sub);
const OTHER = identityKeyHex(SCOPE, E.provider, E.sub);

/** `get_identity` as the contract answers it for an identity with its own opened wallet. */
const own = (over: Record<string, unknown> = {}): StandingRead => ({ ok: true, value: { key: KEY, status: 'own', opened: true, account_epoch: 0, ...over } });
const input = (over: Partial<StandingInput> = {}): StandingInput => ({ scopeId: SCOPE, self: G, primary: own(), second: own(), pin: null, ...over });

describe('judgeStanding', () => {
  it('goes ahead when both providers say own and opened for this identity and the pin names no other root', () => {
    expect(judgeStanding(input())).toEqual({ ahead: true, why: 'ahead' });
    // The pin naming the identity itself (it opened its own wallet here before) is no other root.
    expect(judgeStanding(input({ pin: KEY }))).toEqual({ ahead: true, why: 'ahead' });
    // The account's epoch may be anything, as long as both agree (an account that had a member once).
    expect(judgeStanding(input({ primary: own({ account_epoch: 4 }), second: own({ account_epoch: 4 }) }))).toEqual({ ahead: true, why: 'ahead' });
    // `root: null` and `effective_at_ms: null` are the contract's own way to say "none".
    expect(judgeStanding(input({ primary: own({ root: null, effective_at_ms: null }), second: own() }))).toEqual({ ahead: true, why: 'ahead' });
  });

  const waits: [string, Partial<StandingInput>, string][] = [
    ['the first provider did not answer', { primary: { ok: false } }, 'unread'],
    ['the second provider did not answer', { second: { ok: false } }, 'unread'],
    ['neither answered', { primary: { ok: false }, second: { ok: false } }, 'unread'],
    ['the first provider says not opened (a first-ever user, or a pre-v3 wallet not yet accepted)', { primary: own({ opened: false }) }, 'disagree'],
    ['the second provider says not opened', { second: own({ opened: false }) }, 'disagree'],
    ['both say not opened', { primary: own({ opened: false }), second: own({ opened: false }) }, 'not_opened'],
    ['both say member', { primary: own({ status: 'member', root: E, effective_at_ms: 1 }), second: own({ status: 'member', root: E, effective_at_ms: 1 }) }, 'not_own'],
    ['both say pending', { primary: own({ status: 'pending', root: E, effective_at_ms: 1 }), second: own({ status: 'pending', root: E, effective_at_ms: 1 }) }, 'not_own'],
    ['one says member, the other own', { second: own({ status: 'member', root: E, effective_at_ms: 1 }) }, 'disagree'],
    ['one says pending, the other own', { primary: own({ status: 'pending', root: E, effective_at_ms: 1 }) }, 'disagree'],
    ['the account epochs differ', { second: own({ account_epoch: 1 }) }, 'disagree'],
    ['the first answer is another identity’s', { primary: own({ key: OTHER }) }, 'other_identity'],
    ['the second answer is another identity’s', { second: own({ key: OTHER }) }, 'other_identity'],
    ['both answers are another identity’s', { primary: own({ key: OTHER }), second: own({ key: OTHER }) }, 'other_identity'],
    ['the first answer is malformed (`opened` not a boolean)', { primary: own({ opened: 'true' }) }, 'malformed'],
    ['the second answer is malformed (`opened` missing)', { second: { ok: true, value: { key: KEY, status: 'own', account_epoch: 0 } } }, 'malformed'],
    ['an answer is null', { primary: { ok: true, value: null } }, 'malformed'],
    ['an answer has an unknown status', { second: own({ status: 'opened' }) }, 'malformed'],
    ['an answer says own but names a root', { primary: own({ root: E }) }, 'malformed'],
    ['an answer is truthy but not an object', { second: { ok: true, value: true } }, 'malformed'],
    ['the pin can’t be read', { pin: 'unknown' }, 'pin_unknown'],
    ['the pin names another root', { pin: OTHER }, 'pin_other_root'],
    ['the identity asked about is another one (the answers are not its own)', { self: { provider: 'google', sub: '999' } }, 'other_identity'],
    ['the scope is another one', { scopeId: 's2' }, 'other_identity'],
  ];
  for (const [name, over, why] of waits) {
    it(`waits when ${name}`, () => {
      expect(judgeStanding(input(over))).toEqual({ ahead: false, why });
    });
  }

  it('never throws, whatever the providers answer', () => {
    for (const value of [undefined, null, 0, '', 'own', [], [own()], { key: KEY }, { status: 'own', opened: true }, Symbol('x'), () => true, { key: KEY, status: 'own', opened: true, account_epoch: -1 }, { key: KEY, status: 'own', opened: true, account_epoch: 1.5 }]) {
      expect(judgeStanding(input({ primary: { ok: true, value }, second: { ok: true, value } })).ahead).toBe(false);
    }
  });

  it('one provider’s word is never enough: with the other unread, lying or absent, it waits', () => {
    for (const other of [{ ok: false } as StandingRead, own({ opened: false }), own({ status: 'member', root: E, effective_at_ms: 1 }), { ok: true, value: {} } as StandingRead]) {
      expect(judgeStanding(input({ second: other })).ahead).toBe(false);
      expect(judgeStanding(input({ primary: other })).ahead).toBe(false);
    }
  });
});

describe('isPlainGoogleAnswer', () => {
  const token = 'aaa.bbb.ccc';
  it('a Google ID token alone (an access token beside it or in slot 1 changes nothing)', () => {
    expect(isPlainGoogleAnswer({ idToken: token })).toBe(true);
  });
  it('not with a `caseB` proof (the sign-in asks to add an email to the wallet: it needs the match’s link token)', () => {
    expect(isPlainGoogleAnswer({ idToken: token, caseB: { linkTicket: 'T'.repeat(43), emailSub: E.sub } })).toBe(false);
  });
  it('not with an `as` (a link task’s or a proof’s answer)', () => {
    for (const as of ['link', 'session', 'proof'] as const) expect(isPlainGoogleAnswer({ idToken: token, as })).toBe(false);
  });
  it('not an email token (JWS JSON form)', () => {
    expect(isPlainGoogleAnswer({ idToken: '{"payload":"x","signatures":[]}' })).toBe(false);
  });
});
