// Sign-in step 4 (D995; docs/security.md "Sign-in step 4: the email match is not waited for"): the rule that says
// whether a Google sign-in of an app with email login may go ahead without waiting for the email issuer's
// google-match. The match is still made, in the background (login.ts `matchLater`); this file only judges.
//
// What makes a sign-in go ahead, every part required, any failure meaning "wait for the match exactly as before":
//  1. It is a plain Google sign-in: the relayed answer is a Google ID token (compact form, already checked by the
//     vault: signature, audience, nonce), with no `caseB` proof (that sign-in asks to add an email to the wallet and
//     needs the match's link token), no `as` (a link task's or a proof's answer) and not an email token.
//  2. BOTH of the env's NEAR providers, each asked alone, answered `get_identity` for that identity, each answer has
//     the documented shape, each is this identity's (its key recomputed here), and each says `status: "own"` and
//     `opened: true`. The two answers must agree in every field. Never one provider, never the API's database, never
//     the browser's saved copy, never the issuer's word.
//  3. This device's pin (D263) was read and names no other root: no pin, or the identity itself. A pin that can't be
//     read does not qualify (it can't be told whether it names another root).
//
// Why two providers: a wrong "go ahead" would open a new, empty wallet for a Google account that should have been
// joined to its email wallet, and the join would then be impossible for good (D122). One lying or stale provider must
// not be able to cause that. A lie the other way ("not opened") only makes the sign-in wait, as before D995.
//
// A second way to qualify (`judgeMember`, D1043): an active member of another identity's wallet, whose notice does
// not need the match's answer. Its rule is on `judgeMember` below; it only removes the wait, as the first does.
//
// SECURITY: nothing here logs anything, and nothing here is evidence for a path: the sign-in still reads and checks
// its path exactly as before (login.ts `ownPath`, `checkPin`).
import { type AccountView, type IdentityRef, type IdentityView, PATH_PROVIDERS, type RelayTokenPayload, identityKeyHex, isJsonFormToken, parseAccountView, parseIdentityView, sha256, toHex, utf8 } from '@hana-id/core';

/** One provider's answer to `get_identity`, as it came (not yet parsed), or that the read failed. */
export type StandingRead = { ok: true; value: unknown } | { ok: false };

/** Why a sign-in waits for the match (for tests and the timings' mark only: never logged, never sent). */
export type StandingWhy = 'ahead' | 'unread' | 'malformed' | 'other_identity' | 'disagree' | 'not_own' | 'not_opened' | 'pin_unknown' | 'pin_other_root';

export interface StandingInput {
  scopeId: string;
  /** The identity of the locally checked Google token (never the issuer's or the API's word). */
  self: IdentityRef;
  /** `get_identity` of `self` on the env's first provider, read alone. */
  primary: StandingRead;
  /** The same on the env's second provider, read alone. */
  second: StandingRead;
  /** D263's pin for `self`: the root's identity key (hex), null for none, 'unknown' when it can't be read. */
  pin: string | null | 'unknown';
}

/**
 * Rule 1: the relayed answer is a plain Google sign-in's. Anything else (a `caseB` proof, an `as`, an email token)
 * waits for the match as before.
 */
export function isPlainGoogleAnswer(payload: Pick<RelayTokenPayload, 'idToken' | 'caseB' | 'as'>): boolean {
  return payload.caseB === undefined && payload.as === undefined && !isJsonFormToken(payload.idToken);
}

function parsed(read: StandingRead): IdentityView | null {
  if (!read.ok) return null;
  try {
    return parseIdentityView(read.value);
  } catch {
    return null;
  }
}

const sameView = (a: IdentityView, b: IdentityView): boolean =>
  a.key === b.key && a.status === b.status && a.opened === b.opened && a.effectiveAtMs === b.effectiveAtMs && a.accountEpoch === b.accountEpoch && (a.root === null) === (b.root === null) && (a.root === null || b.root === null || (a.root.provider === b.root.provider && a.root.sub === b.root.sub));

/** Rules 2 and 3 (see the top of this file). `ahead` is true only when every one holds. Never throws. */
export function judgeStanding(i: StandingInput): { ahead: boolean; why: StandingWhy } {
  const wait = (why: StandingWhy) => ({ ahead: false, why });
  if (!i.primary.ok || !i.second.ok) return wait('unread');
  const p = parsed(i.primary);
  const s = parsed(i.second);
  if (!p || !s) return wait('malformed');
  const selfKey = identityKeyHex(i.scopeId, i.self.provider, i.self.sub);
  if (p.key !== selfKey || s.key !== selfKey) return wait('other_identity');
  if (!sameView(p, s)) return wait('disagree');
  if (p.status !== 'own' || s.status !== 'own' || p.root !== null || s.root !== null) return wait('not_own');
  if (p.opened !== true || s.opened !== true) return wait('not_opened');
  if (i.pin === 'unknown') return wait('pin_unknown');
  if (i.pin !== null && i.pin !== selfKey) return wait('pin_other_root');
  return { ahead: true, why: 'ahead' };
}

// ---- an active member (D1043; docs/linked-match-skip-spec.md sections 3 and 4) ----

/** One provider's answer to `get_account`, as it came (not yet parsed), or that the read failed. */
export type AccountRead = StandingRead;

/**
 * What this browser remembers, beside the pin, about the member link the identity last signed in through: how its
 * notice was worded by a sign-in that did not go ahead. `chosen`: the notice was "linked by choice" whatever the email
 * issuer says (the chain's own word). `silent`: the link was made automatically and the awaited google-match judged it
 * the same person's own Google-hosted address, so no notice was shown. Names a link (a hash of public chain values),
 * never a person: no address, no `sub`, no token.
 */
export interface MemberWord {
  /** The root's identity key, 64 hex. */
  root: string;
  /** `memberLinkId` of the link it was judged for. */
  linkId: string;
  how: 'chosen' | 'silent';
}

/** The id of one member link (the one the member's notice carries, D865): another `effective_at_ms`, another link. */
export const memberLinkId = (rootKey: string, memberKey: string, effectiveAtMs: number): string => toHex(sha256(utf8(`hana-id/member-link/v1|${rootKey}|${memberKey}|${effectiveAtMs}`)));

/** The stored word, or null (none, or a value of another shape: ignored, then overwritten). */
export function parseMemberWord(v: unknown): MemberWord | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const hex = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{64}$/u.test(x);
  return r.v === 1 && r.t === 'member-link' && hex(r.root) && hex(r.linkId) && (r.how === 'chosen' || r.how === 'silent') ? { root: r.root, linkId: r.linkId, how: r.how } : null;
}

export type MemberWhy =
  | 'ahead'
  | 'unread'
  | 'malformed'
  | 'other_identity'
  | 'disagree'
  /** Both providers say the identity is not an active member (on its own, or a link still waiting). */
  | 'not_member'
  /** The root is of a provider with no path here, or the link's time is unknown or in the future. */
  | 'member_root'
  /** Either provider shows a removal of the account's root, waiting or in force. */
  | 'member_retiring'
  | 'pin_unknown'
  | 'pin_other_root'
  | 'account_unread'
  | 'account_malformed'
  /** An account answer does not say what the identity answers say (root, this member once, active, time, epoch, not unlinked). */
  | 'account_mismatch'
  | 'account_disagree'
  /** Nothing usable is remembered for this very link. */
  | 'no_word'
  /** The remembered word is not the one this link's notice needs (an automatic link needs `silent`; any other, `chosen`). */
  | 'notice_unknown';

export interface MemberIdentityInput extends StandingInput {
  /** Now, on the vault's clock (ms). */
  nowMs: number;
}

export interface MemberInput extends MemberIdentityInput {
  /** `get_account` of `self` on the env's first provider, read alone. */
  primaryAccount: AccountRead;
  /** The same on the env's second provider, read alone. */
  secondAccount: AccountRead;
  /** This browser's remembered word for `self`, or null (none, unreadable, malformed). */
  word: MemberWord | null;
}

/**
 * The identity half of the member rule: both providers answered `get_identity` for this identity with the same
 * answer, `status: "member"`, a root of a provider that has a path here, a known `effective_at_ms` not in the future,
 * no removal of the root shown by either, and the device's pin names exactly that root. Never throws.
 */
export function judgeMemberIdentity(i: MemberIdentityInput): { ok: true; view: IdentityView; root: IdentityRef; rootKey: string } | { ok: false; why: MemberWhy } {
  const no = (why: MemberWhy) => ({ ok: false as const, why });
  if (!i.primary.ok || !i.second.ok) return no('unread');
  const p = parsed(i.primary);
  const s = parsed(i.second);
  if (!p || !s) return no('malformed');
  const selfKey = identityKeyHex(i.scopeId, i.self.provider, i.self.sub);
  if (p.key !== selfKey || s.key !== selfKey) return no('other_identity');
  if (!sameView(p, s)) return no('disagree');
  if (p.status !== 'member' || s.status !== 'member' || p.root === null || s.root === null) return no('not_member');
  // Any removal of the root, waiting or in force, on either provider (contract layout v7; none before it).
  if (p.retirement !== undefined || s.retirement !== undefined) return no('member_retiring');
  const root = p.root;
  if (!PATH_PROVIDERS.includes(i.self.provider) || !PATH_PROVIDERS.includes(root.provider)) return no('member_root');
  if (p.effectiveAtMs === null || !Number.isSafeInteger(i.nowMs) || p.effectiveAtMs > i.nowMs) return no('member_root');
  const rootKey = identityKeyHex(i.scopeId, root.provider, root.sub);
  // A member is never its own root; a view that says so is no member's.
  if (rootKey === selfKey) return no('malformed');
  if (i.pin === 'unknown') return no('pin_unknown');
  // Not "no pin" (a new browser waits and shows the notice), not another root.
  if (i.pin !== rootKey) return no('pin_other_root');
  return { ok: true, view: p, root, rootKey };
}

function parsedAccount(read: AccountRead): AccountView | null | 'malformed' {
  if (!read.ok) return 'malformed';
  try {
    return parseAccountView(read.value);
  } catch {
    return 'malformed';
  }
}

/**
 * D1043: whether a Google sign-in of an active member may go ahead without waiting for google-match. Every part is
 * required; any failure means "wait for the match exactly as before":
 *  1. `judgeMemberIdentity` (both providers, the same member answer, no removal, the pin names that root);
 *  2. both providers answered `get_account` for the identity, and each says: the same root, this identity listed
 *     exactly once as a member, `active: true`, the same `effective_at_ms` and epoch as its `get_identity`, its key not
 *     in `unlinked`, no removal; and the two agree on `auto`;
 *  3. this browser remembers a word for this very link (`memberLinkId` recomputed from these answers, and the same
 *     root), and it is the word the notice needs: `silent` for a Google member of an email wallet whose link is
 *     automatic (`auto` true: only the email issuer can word that notice, and it last said "no notice"); `chosen` for
 *     every other link (the notice says "by choice" whatever the issuer answers).
 * `how` is that word: the notice this sign-in shows (`chosen`) or does not show (`silent`); `root` is the root's
 * identity key. Never throws.
 */
export function judgeMember(i: MemberInput): { ahead: false; why: MemberWhy } | { ahead: true; why: 'ahead'; root: string; linkId: string; how: MemberWord['how'] } {
  const wait = (why: MemberWhy) => ({ ahead: false as const, why });
  const id = judgeMemberIdentity(i);
  if (!id.ok) return wait(id.why);
  if (!i.primaryAccount.ok || !i.secondAccount.ok) return wait('account_unread');
  const accounts = [parsedAccount(i.primaryAccount), parsedAccount(i.secondAccount)];
  const selfKey = id.view.key;
  const autos: boolean[] = [];
  for (const a of accounts) {
    if (a === 'malformed') return wait('account_malformed');
    if (a === null || a.root.provider !== id.root.provider || a.root.sub !== id.root.sub) return wait('account_mismatch');
    if (a.retirement !== undefined) return wait('member_retiring');
    const mine = a.members.filter((m) => m.key === selfKey);
    const m = mine[0];
    if (mine.length !== 1 || !m || m.active !== true || m.provider !== i.self.provider || m.effectiveAtMs !== id.view.effectiveAtMs) return wait('account_mismatch');
    if (a.epoch !== id.view.accountEpoch || a.unlinked.includes(selfKey)) return wait('account_mismatch');
    autos.push(m.auto);
  }
  if (autos[0] !== autos[1]) return wait('account_disagree');
  const linkId = memberLinkId(id.rootKey, selfKey, id.view.effectiveAtMs as number);
  const word = i.word;
  if (!word || word.root !== id.rootKey || word.linkId !== linkId) return wait('no_word');
  // Only this pair's notice is worded by the email issuer, and only for an automatic link (login.ts `memberLinkHow`).
  const needs: MemberWord['how'] = i.self.provider === 'google' && id.root.provider === 'email' && autos[0] === true ? 'silent' : 'chosen';
  if (word.how !== needs) return wait('notice_unknown');
  return { ahead: true, why: 'ahead', root: id.rootKey, linkId, how: needs };
}
