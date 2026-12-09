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
// SECURITY: nothing here logs anything, and nothing here is evidence for a path: the sign-in still reads and checks
// its path exactly as before (login.ts `ownPath`, `checkPin`).
import { type IdentityRef, type IdentityView, type RelayTokenPayload, identityKeyHex, isJsonFormToken, parseIdentityView } from '@hana-id/core';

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
