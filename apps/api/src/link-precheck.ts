// Prechecks of the email-login link calls (docs/email-login-spec.md "API changes", D133): each recomputes, from the
// API's own chain reads, what the contract will check (contracts/hana-signer/src/links.rs), in the contract's order,
// so a malformed, swapped, replayed or stale link is refused before any gas is spent. The contract re-checks all of
// it; a precheck can only refuse, never make a link the contract would refuse succeed.
import { PASSKEY_PROVIDER } from '@hana-id/core/passkey';
import type { AccountView, IdentityView } from './link-views.ts';
import { JOIN_LINK_IDENTITY, JOIN_SESSION_IDENTITY, autoLinkNonce, identityKey, signupBackupNonce } from './session-crypto.ts';
import { fromHex, hex } from './bytes.ts';

/** The contract's `MAX_MEMBERS`: an account is its root and at most 3 members. */
export const MAX_MEMBERS = 3;

export interface Side {
  provider: string;
  sub: string;
  identity: IdentityView;
  /** `get_account` of this identity: the account it is in (as root or member), or null. */
  account: AccountView | null;
}

export type LinkRefusal = { status: number; code: string; reason?: string; error: string };

const refused = (reason: string, error: string): LinkRefusal => ({ status: 422, code: 'link_refused', reason, error });
const pending = (error: string): LinkRefusal => ({ status: 409, code: 'link_pending', error });

/** links.rs `reaches_wallet`: an active member reaches its root's wallet, a pending one none, any other its own. */
const reaches = (i: IdentityView): boolean => i.status === 'member' || (i.status === 'own' && i.opened);
/** links.rs `is_linked`: a member (pending or active), or a root whose account has members. */
const isLinked = (s: Side): boolean => s.identity.status !== 'own' || (s.account !== null && s.account.members.length > 0);

/** The account root's identity key (hex) of `s`: its root's, or its own when it is in no account as a member. */
async function rootIk(scopeId: string, s: Side): Promise<string> {
  if (s.identity.status === 'own') return s.identity.key;
  const r = s.identity.root;
  if (!r) throw new Error('a member without a root');
  return hex(await identityKey(scopeId, r.provider, r.sub));
}

/** The identity key the view reports must be the one the API computes (a wrong view would only make the chain refuse). */
export async function checkKey(scopeId: string, s: Side): Promise<boolean> {
  return hex(await identityKey(scopeId, s.provider, s.sub)) === s.identity.key;
}

export interface AutoLinkCheck {
  signer: string;
  scopeId: string;
  /** sha256 of the login's session nonce preimage. */
  sessionHash: Uint8Array;
  /** The session identity (the login's token: Google, or an email token in an email-to-email case never minted). */
  session: Side;
  /** The link token's identity (the email identity). */
  link: Side;
  linkNonce: string | null;
  immediate: boolean;
}

/**
 * `create_session_and_derive` with `link_jwt` (links.rs `auto_link` after `open_session`'s settle), judged from the
 * chain reads in `c`: null when the contract would make the link the token commits to, else why not.
 */
export async function precheckAutoLink(c: AutoLinkCheck): Promise<LinkRefusal | null> {
  const { session: x, link: e, scopeId } = c;
  // open_session: the session identity may not be a pending member.
  if (x.identity.status === 'pending') return pending('This sign-in method’s link is pending');
  if (e.identity.status === 'pending') return pending('The other sign-in method’s link is pending');
  if (x.identity.key === e.identity.key) return refused('same_identity', 'Identities must differ');
  const [xRoot, eRoot] = await Promise.all([rootIk(scopeId, x), rootIk(scopeId, e)]);
  if (xRoot === eRoot) return refused('already_linked', 'Sign-in method is already linked');
  const xHas = reaches(x.identity);
  const eHas = reaches(e.identity);
  if (xHas && eHas) return refused('both_wallets', 'Both sign-in methods already have a wallet');
  // Case A: the session identity joins the link identity's account; otherwise (B, C) the link identity joins.
  const caseA = eHas;
  const [joiner, joinerSide, target, targetSide] = caseA ? [x.identity.key, x, eRoot, e] : [e.identity.key, e, xRoot, x];
  if (isLinked(joinerSide)) return refused('already_linked', 'Sign-in method is already linked');
  const targetEpoch = targetSide.identity.accountEpoch;
  const expected = await autoLinkNonce({
    signer: c.signer,
    scopeId,
    sessionHash: c.sessionHash,
    sessionIk: fromHex(x.identity.key),
    join: caseA ? JOIN_SESSION_IDENTITY : JOIN_LINK_IDENTITY,
    joinerIk: fromHex(joiner),
    targetRootIk: fromHex(target),
    targetEpoch,
    immediate: c.immediate,
  });
  if (c.linkNonce !== expected) return refused('link_mismatch', 'The link token doesn’t commit to this login, its link or the chain state now');
  if (caseA && !c.immediate) return refused('link_mismatch', 'This link must be immediate');
  // The target side's account record is the one rooted at `target` (get_account answers the account an identity is in).
  const targetAccount = targetSide.account;
  const joinerAccount = joinerSide.account;
  if (targetAccount?.unlinked.includes(joiner) || (joinerAccount && (await accountRootIk(scopeId, joinerAccount)) === joiner && joinerAccount.unlinked.includes(target))) {
    return refused('unlinked', 'This sign-in method was unlinked');
  }
  const rootProvider = targetAccount?.root.provider ?? targetSide.provider;
  const room = roomFor(targetAccount, rootProvider, joinerSide.provider);
  if (room) return room;
  // D1061 (under D1059): a wallet made with a passkey takes no automatic link. The contract would make this one (its
  // `auto_link` doesn't look at the root's kind); the email issuer mints no such token, and this refuses one anyway,
  // before any relay. Last, so every refusal the contract's own rules give is unchanged.
  if (rootProvider === PASSKEY_PROVIDER || (targetSide.identity.status !== 'own' && targetSide.identity.root?.provider === PASSKEY_PROVIDER)) {
    return { status: 409, code: 'link_refused', reason: 'passkey_root', error: 'A wallet made with a passkey takes no automatic link' };
  }
  return null;
}

/**
 * The account root whose path the login's session opens once the automatic link `precheckAutoLink` passed is made: in
 * case A (the link identity reaches a wallet) the session identity joins the link identity's account, so its root;
 * in cases B and C the link identity joins the session identity's account, so the session identity's root (itself
 * unless it is a member). Only meaningful after the precheck returned null (no pending side).
 */
export function autoLinkRoot(x: Side, e: Side): { provider: string; sub: string } {
  const side = reaches(e.identity) ? e : x;
  return side.identity.status === 'member' && side.identity.root ? side.identity.root : { provider: side.provider, sub: side.sub };
}

export interface SignupBackupCheck {
  signer: string;
  scopeId: string;
  /** sha256 of the sign-up's session nonce preimage. */
  sessionHash: Uint8Array;
  /** The passkey that signs up (provider `passkey`, its `sub` from the verified proof). */
  passkey: Side;
  /** The backup's token's identity (Google or email). */
  backup: Side;
  linkNonce: string | null;
}

/** The passkey's identity already has a wallet, a link or an account in the scope: only a new wallet takes a backup at once. */
export const SIGNUP_NOT_NEW = 'A sign-up backup needs a new wallet';

/**
 * `create_session_and_derive` with a passkey proof and `link_jwt` (links.rs `signup_link`, D1030), judged from the
 * chain reads in `c`, in the contract's order: null when the contract would make the backup an active member of the
 * passkey's new account, else why not. The token's own checks (genuine, a client of this scope) are the caller's.
 * - the passkey's identity has no wallet mark, is no member (pending or active) and roots no account, even an
 *   emptied one: the wallet is being made by this very call;
 * - the token's nonce is the `signup_backup` nonce of this session and this passkey;
 * - the backup has no wallet of its own, is no member and roots no account;
 * - the account has room (always, for a new account: the passkey is its root, the backup its first member).
 */
export async function precheckSignupBackup(c: SignupBackupCheck): Promise<LinkRefusal | null> {
  const { passkey: x, backup: b } = c;
  if (x.identity.status !== 'own' || x.identity.opened || x.account !== null) return refused('not_new_wallet', SIGNUP_NOT_NEW);
  const expected = await signupBackupNonce(c.signer, c.scopeId, c.sessionHash, fromHex(x.identity.key));
  if (c.linkNonce !== expected) return refused('link_mismatch', 'The backup token doesn’t commit to this sign-up');
  if (b.identity.opened) return refused('has_wallet', 'Sign-in method already has a wallet');
  if (b.identity.status !== 'own' || b.account !== null) return refused('already_linked', 'Sign-in method is already linked');
  return roomFor(null, x.provider, b.provider);
}

/** links.rs `assert_room`: fewer than MAX_MEMBERS members and no sign-in method of `provider` yet (the root's included). */
export function roomFor(account: AccountView | null, rootProvider: string, provider: string): LinkRefusal | null {
  const members = account?.members ?? [];
  if (members.length >= MAX_MEMBERS) return refused('account_full', 'Account is full');
  if (rootProvider === provider || members.some((m) => m.provider === provider)) return refused('provider_taken', 'Account already has a sign-in method of this kind');
  return null;
}

/** The identity key (hex) of an account's root. */
export async function accountRootIk(scopeId: string, a: AccountView): Promise<string> {
  return hex(await identityKey(scopeId, a.root.provider, a.root.sub));
}
