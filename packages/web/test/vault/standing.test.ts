// D995 (sign-in step 4): the rule that lets a Google sign-in go ahead without waiting for google-match
// (src/vault/standing.ts). Every part of the rule is required: each test below changes exactly one input from a
// qualifying sign-in and expects "wait". The sign-in's own use of the rule is in match-not-awaited.test.ts.
// D1043: the second rule, for an active member (`judgeMember`), the same way; its use is in member-ahead.test.ts.
import { identityKeyHex } from '@hana-id/core';
import { describe, expect, it } from 'vitest';
import { type MemberInput, type MemberWord, type StandingInput, type StandingRead, isPlainGoogleAnswer, judgeMember, judgeMemberIdentity, judgeStanding, memberLinkId, parseMemberWord } from '../../src/vault/standing.ts';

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

// ---- D1043: an active member ----

const ROOT = OTHER;
const SINCE = 1_700_000_000_000;
const NOW = SINCE + 60_000;
const LINK = memberLinkId(ROOT, KEY, SINCE);
/** `get_identity` for G as an active member of E's wallet. */
const member = (over: Record<string, unknown> = {}): StandingRead => ({ ok: true, value: { key: KEY, status: 'member', opened: false, root: E, effective_at_ms: SINCE, account_epoch: 3, ...over } });
const me = (over: Record<string, unknown> = {}) => ({ key: KEY, provider: 'google', effective_at_ms: SINCE, active: true, auto: false, ...over });
/** `get_account` of G: E's account with G in it. */
const account = (over: Record<string, unknown> = {}, mine: Record<string, unknown> = {}): StandingRead => ({ ok: true, value: { root: E, members: [me(mine)], epoch: 3, unlinked: [], ...over } });
const word = (how: MemberWord['how'] = 'chosen', over: Partial<MemberWord> = {}): MemberWord => ({ root: ROOT, linkId: LINK, how, ...over });
const minput = (over: Partial<MemberInput> = {}): MemberInput => ({ scopeId: SCOPE, self: G, primary: member(), second: member(), pin: ROOT, nowMs: NOW, primaryAccount: account(), secondAccount: account(), word: word(), ...over });
const both = (a: StandingRead): Partial<MemberInput> => ({ primaryAccount: a, secondAccount: a });
const RETIRING = { requested_by: OTHER, requested_at_ms: SINCE, effective_at_ms: NOW + 1, in_force: false, in_force_at_ms: null, recorded: false };

describe('judgeMember (D1043)', () => {
  it('goes ahead for a link made by choice that this browser remembers as `chosen`: both providers agree on the identity and the account, and the pin names that root', () => {
    expect(judgeMember(minput())).toEqual({ ahead: true, why: 'ahead', root: ROOT, linkId: LINK, how: 'chosen' });
    // Other members of the account change nothing.
    const other = { key: 'ab'.repeat(32), provider: 'google', effective_at_ms: 5, active: false, auto: true };
    expect(judgeMember(minput(both(account({ members: [other, me()] })))).ahead).toBe(true);
    // The link's time may be this very millisecond.
    expect(judgeMember(minput({ nowMs: SINCE })).ahead).toBe(true);
    // `retirement: null` is the contract's own "none".
    expect(judgeMember(minput({ primary: member({ retirement: null }), primaryAccount: account({ retirement: null }) })).ahead).toBe(true);
  });

  it('goes ahead for an automatic link only on a remembered `silent`, and says so (no notice is shown)', () => {
    const auto = both(account({}, { auto: true }));
    expect(judgeMember(minput({ ...auto, word: word('silent') }))).toEqual({ ahead: true, why: 'ahead', root: ROOT, linkId: LINK, how: 'silent' });
    expect(judgeMember(minput({ ...auto, word: word('chosen') }))).toEqual({ ahead: false, why: 'notice_unknown' });
    // And a link made by choice never on `silent` (its notice is always shown).
    expect(judgeMember(minput({ word: word('silent') }))).toEqual({ ahead: false, why: 'notice_unknown' });
  });

  const waits: [string, Partial<MemberInput>, string][] = [
    ['the first provider did not answer `get_identity`', { primary: { ok: false } }, 'unread'],
    ['the second provider did not answer `get_identity`', { second: { ok: false } }, 'unread'],
    ['an identity answer is malformed', { second: member({ opened: 1 }) }, 'malformed'],
    ['an identity answer is another identity’s', { primary: member({ key: OTHER }) }, 'other_identity'],
    ['one provider says own (unlinked on one, still a member on the other)', { second: own() }, 'disagree'],
    ['the providers name different roots', { second: member({ root: { provider: 'email', sub: `e1.${'Z'.repeat(43)}` } }) }, 'disagree'],
    ['the providers give different link times', { second: member({ effective_at_ms: SINCE + 1 }) }, 'disagree'],
    ['the account epochs differ', { second: member({ account_epoch: 4 }) }, 'disagree'],
    ['both say own (unlinked since the pin was written)', { primary: own(), second: own() }, 'not_member'],
    ['both say pending (a link still waiting)', { primary: member({ status: 'pending' }), second: member({ status: 'pending' }) }, 'not_member'],
    ['the first provider shows a removal of the root', { primary: member({ retirement: RETIRING }) }, 'member_retiring'],
    ['both show a removal of the root in force', { primary: member({ retirement: { ...RETIRING, in_force: true, in_force_at_ms: NOW } }), second: member({ retirement: { ...RETIRING, in_force: true, in_force_at_ms: NOW } }) }, 'member_retiring'],
    ['a removal has a shape the vault does not know', { second: member({ retirement: { soon: true } }) }, 'malformed'],
    ['the root is of a provider with no path here', { primary: member({ root: { provider: 'passkey', sub: 'x' } }), second: member({ root: { provider: 'passkey', sub: 'x' } }), pin: identityKeyHex(SCOPE, 'passkey', 'x') }, 'member_root'],
    ['the link’s time is unknown', { primary: member({ effective_at_ms: null }), second: member({ effective_at_ms: null }) }, 'member_root'],
    ['the link’s time is in the future', { nowMs: SINCE - 1 }, 'member_root'],
    ['the clock is unreadable', { nowMs: Number.NaN }, 'member_root'],
    ['the pin can’t be read', { pin: 'unknown' }, 'pin_unknown'],
    ['there is no pin (a new browser)', { pin: null }, 'pin_other_root'],
    ['the pin names the identity itself', { pin: KEY }, 'pin_other_root'],
    ['the pin names another root', { pin: 'cd'.repeat(32) }, 'pin_other_root'],
    ['the first provider did not answer `get_account`', { primaryAccount: { ok: false } }, 'account_unread'],
    ['the second provider did not answer `get_account`', { secondAccount: { ok: false } }, 'account_unread'],
    ['an account answer is malformed', { secondAccount: { ok: true, value: { root: E } } }, 'account_malformed'],
    ['an account answer says "no account"', { primaryAccount: { ok: true, value: null } }, 'account_mismatch'],
    ['an account answer names another root', { secondAccount: account({ root: { provider: 'email', sub: `e1.${'Z'.repeat(43)}` } }) }, 'account_mismatch'],
    ['an account answer does not list the identity', { primaryAccount: account({ members: [] }) }, 'account_mismatch'],
    ['an account answer lists the identity twice', { secondAccount: account({ members: [me(), me()] }) }, 'account_mismatch'],
    ['an account answer says the member is not active', { primaryAccount: account({}, { active: false }) }, 'account_mismatch'],
    ['an account answer gives another link time', { secondAccount: account({}, { effective_at_ms: SINCE + 1 }) }, 'account_mismatch'],
    ['an account answer lists the member under another provider', { secondAccount: account({}, { provider: 'email' }) }, 'account_mismatch'],
    ['an account answer has another epoch', { primaryAccount: account({ epoch: 4 }) }, 'account_mismatch'],
    ['an account answer lists the identity as unlinked', { secondAccount: account({ unlinked: [KEY] }) }, 'account_mismatch'],
    ['an account answer shows a removal', { secondAccount: account({ retirement: RETIRING }) }, 'member_retiring'],
    ['the providers disagree on `auto`', { secondAccount: account({}, { auto: true }) }, 'account_disagree'],
    ['nothing is remembered', { word: null }, 'no_word'],
    ['what is remembered is for another link (made again: another time)', { word: word('chosen', { linkId: memberLinkId(ROOT, KEY, SINCE - 1) }) }, 'no_word'],
    ['what is remembered is for another root', { word: word('chosen', { root: 'cd'.repeat(32) }) }, 'no_word'],
  ];
  for (const [name, over, why] of waits) {
    it(`waits when ${name}`, () => {
      expect(judgeMember(minput(over))).toEqual({ ahead: false, why });
    });
  }

  it('never throws, whatever the providers answer', () => {
    for (const value of [undefined, null, 0, '', [], { root: E }, { root: E, members: 'x', epoch: 3, unlinked: [] }, { root: E, members: [null], epoch: 3, unlinked: [] }, Symbol('x')]) {
      expect(judgeMember(minput(both({ ok: true, value }))).ahead).toBe(false);
      expect(judgeMember(minput({ primary: { ok: true, value }, second: { ok: true, value } })).ahead).toBe(false);
    }
  });

  it('one provider’s word is never enough, for the identity or for the account', () => {
    for (const other of [{ ok: false } as StandingRead, own(), member({ status: 'pending' }), { ok: true, value: {} } as StandingRead]) {
      expect(judgeMember(minput({ second: other })).ahead).toBe(false);
      expect(judgeMember(minput({ primary: other })).ahead).toBe(false);
    }
    for (const other of [{ ok: false } as StandingRead, { ok: true, value: null } as StandingRead, account({}, { auto: true }), account({}, { active: false })]) {
      expect(judgeMember(minput({ secondAccount: other })).ahead).toBe(false);
      expect(judgeMember(minput({ primaryAccount: other })).ahead).toBe(false);
    }
  });

  it('`judgeMemberIdentity` is the identity half alone (the same answers, the same reasons)', () => {
    expect(judgeMemberIdentity(minput())).toMatchObject({ ok: true, root: E, rootKey: ROOT });
    expect(judgeMemberIdentity(minput({ primary: own(), second: own() }))).toEqual({ ok: false, why: 'not_member' });
    expect(judgeMemberIdentity(minput({ pin: null }))).toEqual({ ok: false, why: 'pin_other_root' });
  });

  it('D995’s own rule is unchanged by it: a member still never qualifies there', () => {
    expect(judgeStanding(input({ primary: member(), second: member(), pin: ROOT }))).toEqual({ ahead: false, why: 'not_own' });
  });
});

describe('the remembered word (D1043)', () => {
  it('names a link by a hash of public chain values: another root, member or time is another link', () => {
    expect(LINK).toMatch(/^[0-9a-f]{64}$/u);
    expect(memberLinkId(ROOT, KEY, SINCE + 1)).not.toBe(LINK);
    expect(memberLinkId(KEY, ROOT, SINCE)).not.toBe(LINK);
  });
  it('is read only in its exact shape; anything else is "nothing remembered"', () => {
    const stored = { v: 1, t: 'member-link', root: ROOT, linkId: LINK, how: 'silent' };
    expect(parseMemberWord(stored)).toEqual({ root: ROOT, linkId: LINK, how: 'silent' });
    expect(parseMemberWord({ ...stored, how: 'chosen' })).toEqual({ root: ROOT, linkId: LINK, how: 'chosen' });
    for (const bad of [null, undefined, 'silent', [], [stored], { ...stored, v: 2 }, { ...stored, t: 'root-pin' }, { ...stored, how: 'automatic' }, { ...stored, how: true }, { ...stored, root: 'x' }, { ...stored, linkId: LINK.toUpperCase() }, { ...stored, linkId: undefined }]) {
      expect(parseMemberWord(bad)).toBeNull();
    }
  });
});
