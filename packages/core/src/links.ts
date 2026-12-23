// Accounts and links, browser side (docs/email-login-spec.md "Automatic linking", "Link methods", "Byte layouts
// (new)"; docs/contract-interface.md "Accounts and links"): the identity key, the link nonces, the linked CKD payload,
// the `get_identity` / `get_account` views, and the two judgements the vault makes from its own chain reads:
//
// - pathIdentity: the identity whose own path a session of (provider, sub) derives (batch 7): itself when it is
//   "own", its account root when it is an active member (which the caller confirms on a second provider, D263); a
//   pending member derives nothing (`link_pending`).
// - judgeAutoLink: what `create_session_and_derive` with a `link_jwt` will do (contracts/hana-signer/src/links.rs
//   `auto_link`, the same order as apps/api link-precheck.ts), and the `auto_link` nonce the link token must carry
//   for it (D133). The vault signs the linked CKD payload only when the token's nonce is exactly that one.
//
// test/links.test.ts checks every layout against contracts/hana-signer/src/email_fixture.json (written by
// scripts/gen-email-fixtures.mjs, an independent implementation).
import { hmac } from '@noble/hashes/hmac';
import { sha256 as nobleSha256 } from '@noble/hashes/sha2';
import { type Bytes, base64UrlEncode, borshString, concatBytes, fromHex, sha256, toBytes, toHex, u64le, utf8 } from './bytes.ts';
import { type SessionNonceInput, relayIdFor, sessionNoncePreimage } from './layouts.ts';

export const IDENTITY_DOMAIN = 'hana-id/identity/v1';
export const LINK_NEW_DOMAIN = 'hana-id/link-new/v1';
export const LINK_ACCOUNT_DOMAIN = 'hana-id/link-account/v1';
export const LINK_CHANGE_DOMAIN = 'hana-id/link-change/v1';
export const AUTO_LINK_DOMAIN = 'hana-id/auto-link/v1';
export const SIGNUP_BACKUP_DOMAIN = 'hana-id/signup-backup/v1';
export const CKD_LINK_PREFIX = 'hana-id-ckd-link-v1:';
/** `join` 1: the session identity joins the link identity's account (case A). */
export const JOIN_SESSION_IDENTITY = 1;
/** `join` 2: the link identity joins the session identity's account (cases B and C). */
export const JOIN_LINK_IDENTITY = 2;
/** The contract's `MAX_MEMBERS`: an account is its root and at most 3 members. */
export const MAX_MEMBERS = 3;

const ik32 = (ik: Uint8Array): Bytes => {
  if (ik.length !== 32) throw new Error('An identity key is 32 bytes');
  return toBytes(ik);
};
const nonceOf = (preimage: Uint8Array): string => base64UrlEncode(sha256(preimage));

/** `ik = sha256("hana-id/identity/v1" ‖ borsh(scope_id) ‖ borsh(provider) ‖ borsh(sub))`. */
export const identityKey = (scopeId: string, provider: string, sub: string): Bytes => sha256(concatBytes(utf8(IDENTITY_DOMAIN), borshString(scopeId), borshString(provider), borshString(sub)));
/** The identity key in the views' form: 64 lowercase hex characters. */
export const identityKeyHex = (scopeId: string, provider: string, sub: string): string => toHex(identityKey(scopeId, provider, sub));

/** link_new = "hana-id/link-new/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ root_ik ‖ borsh(new provider) ‖ epoch u64 LE ‖ salt */
export const linkNewNonce = (signer: string, scopeId: string, rootIk: Uint8Array, newProvider: string, epoch: number, salt: Uint8Array): string =>
  nonceOf(concatBytes(utf8(LINK_NEW_DOMAIN), borshString(signer), borshString(scopeId), ik32(rootIk), borshString(newProvider), u64le(epoch), salt));

/** link_account = "hana-id/link-account/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ root_ik ‖ new_ik ‖ epoch u64 LE ‖ salt */
export const linkAccountNonce = (signer: string, scopeId: string, rootIk: Uint8Array, newIk: Uint8Array, epoch: number, salt: Uint8Array): string =>
  nonceOf(concatBytes(utf8(LINK_ACCOUNT_DOMAIN), borshString(signer), borshString(scopeId), ik32(rootIk), ik32(newIk), u64le(epoch), salt));

/** Asks for the removal of the passkey that is a wallet's root (`retire_root`). */
export const RETIRE_ROOT_ACTION = 'retire-root';
/** Cancels a removal that is still waiting (`cancel_retire_root`). */
export const CANCEL_RETIRE_ROOT_ACTION = 'cancel-retire-root';
/** The actions of a `link_change` nonce. For `cancel` and `unlink` the member field names the member acted on; for
 * the two removal actions it names THE ACTOR (the root itself, or the backup that asks). */
export type LinkChangeAction = 'cancel' | 'unlink' | typeof RETIRE_ROOT_ACTION | typeof CANCEL_RETIRE_ROOT_ACTION;

/** link_change = "hana-id/link-change/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ borsh(action) ‖ root_ik ‖ member_ik ‖ epoch u64 LE ‖ salt.
 * A token carries the result as its nonce claim; an ordinary passkey proof carries the same 32 bytes (the base64url
 * decoded) as its nonce field (test/vectors/passkey-removal-v1.json). */
export const linkChangeNonce = (signer: string, scopeId: string, action: LinkChangeAction, rootIk: Uint8Array, memberIk: Uint8Array, epoch: number, salt: Uint8Array): string =>
  nonceOf(concatBytes(utf8(LINK_CHANGE_DOMAIN), borshString(signer), borshString(scopeId), borshString(action), ik32(rootIk), ik32(memberIk), u64le(epoch), salt));

export interface AutoLinkInput {
  signer: string;
  scopeId: string;
  /** sha256 of the login's session nonce preimage. */
  sessionHash: Uint8Array;
  sessionIk: Uint8Array;
  join: typeof JOIN_SESSION_IDENTITY | typeof JOIN_LINK_IDENTITY;
  joinerIk: Uint8Array;
  targetRootIk: Uint8Array;
  /** The target account's epoch (0 for none yet). */
  targetEpoch: number;
  /** `link_immediate` (mode 1), else after `change_delay_ms` (mode 0). */
  immediate: boolean;
}

/**
 * auto_link = "hana-id/auto-link/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ sha256(session nonce preimage) ‖ session_ik
 * ‖ join u8 ‖ joiner_ik ‖ target_root_ik ‖ target epoch u64 LE ‖ mode u8
 */
export function autoLinkNonce(i: AutoLinkInput): string {
  if (i.sessionHash.length !== 32) throw new Error('The session hash is 32 bytes');
  return nonceOf(
    concatBytes(
      utf8(AUTO_LINK_DOMAIN),
      borshString(i.signer),
      borshString(i.scopeId),
      toBytes(i.sessionHash),
      ik32(i.sessionIk),
      Uint8Array.of(i.join),
      ik32(i.joinerIk),
      ik32(i.targetRootIk),
      u64le(i.targetEpoch),
      Uint8Array.of(i.immediate ? 1 : 0),
    ),
  );
}

/**
 * The nonce of the backup chosen at sign-up (contract `signup_link`; shared vectors `passkey-signup-backup-v1.json`):
 * signup_backup = "hana-id/signup-backup/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ sha256(session nonce preimage) ‖ passkey_ik,
 * where passkey_ik is the identity key of the passkey that signs up, `identityKey(scopeId, 'passkey', sub)`. The backup's
 * token (Google or email) carries it as its `nonce` claim and travels as the passkey login's `link_jwt`; the session key
 * signs the token's hash (`passkeyCkdPayload` with `linkJwt`). It names no backup: the token's issuer names that.
 */
export function signupBackupNonce(signer: string, scopeId: string, sessionHash: Uint8Array, passkeyIk: Uint8Array): string {
  if (sessionHash.length !== 32) throw new Error('The session hash is 32 bytes');
  return nonceOf(concatBytes(utf8(SIGNUP_BACKUP_DOMAIN), borshString(signer), borshString(scopeId), toBytes(sessionHash), ik32(passkeyIk)));
}

/** `signupBackupNonce` for the sign-up whose session is `i`, by the passkey whose `sub` is `passkeySub`. */
export const signupBackupNonceFor = (i: SessionNonceInput, passkeySub: string): string =>
  signupBackupNonce(i.signer, i.scopeId, sessionHashOf(i), identityKey(i.scopeId, 'passkey', passkeySub));

/** sha256 of a session's nonce preimage (what the `auto_link` nonce commits to). The preimage is zeroed. */
export function sessionHashOf(i: SessionNonceInput): Bytes {
  const preimage = sessionNoncePreimage(i);
  try {
    return sha256(preimage);
  } finally {
    preimage.fill(0);
  }
}

/** The linked CKD payload the session key signs (counter 1) in a login that carries `link_jwt`. */
export const linkedCkdPayload = (pk1: string, pk2: string, linkJwt: string, immediate: boolean): Bytes =>
  concatBytes(utf8(CKD_LINK_PREFIX), sha256(utf8(linkJwt)), Uint8Array.of(immediate ? 1 : 0), utf8(`${pk1}:${pk2}`));

// ---- views ----

export interface IdentityRef {
  provider: string;
  sub: string;
}

/** `get_identity(scope_id, provider, sub)`. */
export interface IdentityView {
  /** Its identity key, hex. */
  key: string;
  status: 'own' | 'member' | 'pending';
  /** Its own path was derived once: it "has a wallet". */
  opened: boolean;
  /** The account root, for `member` and `pending`. */
  root: IdentityRef | null;
  effectiveAtMs: number | null;
  /** The epoch of its account (its root's), 0 without one. */
  accountEpoch: number;
  /**
   * The removal of its account's root (itself, for a root), waiting or in force. Absent: none,
   * or a contract without passkey removals.
   */
  retirement?: RetirementView;
}

export interface AccountMember {
  key: string;
  provider: string;
  effectiveAtMs: number;
  active: boolean;
  auto: boolean;
}

/** `get_account(scope_id, provider, sub)`: the account an identity is in (as root or member), or null. */
export interface AccountView {
  root: IdentityRef;
  members: AccountMember[];
  epoch: number;
  /** Identity keys (hex) unlinked from it: automatic linking never re-adds them. */
  unlinked: string[];
  /** The removal of the passkey this account was made with, when one waits or is in force. Absent: none, or a contract without passkey removals. */
  retirement?: RetirementView;
}

/** A removal as `get_account` shows it (`RetirementView`). */
export interface RetirementView {
  /** Identity key (hex) of who asked. */
  requestedBy: string;
  requestedAtMs: number;
  /** When it takes force (while it waits); when it took force (once in force). */
  effectiveAtMs: number;
  /** In force at the view's block time: the passkey no longer opens the wallet. */
  inForce: boolean;
  inForceAtMs: number | null;
  /** Whether a call has stored that moment (only then is it final). */
  recorded: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isHex32 = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/u.test(v);
const isSubLike = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 255 && !v.includes('#');
const isRef = (v: unknown): v is IdentityRef => isObj(v) && typeof v.provider === 'string' && /^[a-z]{1,16}$/u.test(v.provider) && isSubLike(v.sub);
const isU64 = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** A view answer without the documented shape (a contract older than v3, or a broken RPC). */
export class ViewShapeError extends Error {}

export function parseIdentityView(raw: unknown): IdentityView {
  if (!isObj(raw) || !isHex32(raw.key) || !['own', 'member', 'pending'].includes(raw.status as string) || typeof raw.opened !== 'boolean' || !isU64(raw.account_epoch)) {
    throw new ViewShapeError('get_identity');
  }
  const root = raw.root === null || raw.root === undefined ? null : isRef(raw.root) ? { provider: raw.root.provider, sub: raw.root.sub } : undefined;
  if (root === undefined) throw new ViewShapeError('get_identity root');
  const status = raw.status as IdentityView['status'];
  if ((status === 'own') !== (root === null)) throw new ViewShapeError('get_identity root');
  const eff = raw.effective_at_ms;
  if (eff !== undefined && eff !== null && !isU64(eff)) throw new ViewShapeError('get_identity effective_at_ms');
  const retirement = parseRetirement(raw.retirement, 'get_identity retirement');
  return { key: raw.key, status, opened: raw.opened, root, effectiveAtMs: isU64(eff) ? eff : null, accountEpoch: raw.account_epoch, ...(retirement ? { retirement } : {}) };
}

export function parseAccountView(raw: unknown): AccountView | null {
  if (raw === null) return null;
  if (!isObj(raw) || !isRef(raw.root) || !Array.isArray(raw.members) || raw.members.length > MAX_MEMBERS || !isU64(raw.epoch) || !Array.isArray(raw.unlinked)) {
    throw new ViewShapeError('get_account');
  }
  const members = raw.members.map((m) => {
    if (!isObj(m) || !isHex32(m.key) || typeof m.provider !== 'string' || !isU64(m.effective_at_ms) || typeof m.active !== 'boolean' || typeof m.auto !== 'boolean') {
      throw new ViewShapeError('get_account member');
    }
    return { key: m.key, provider: m.provider, effectiveAtMs: m.effective_at_ms, active: m.active, auto: m.auto };
  });
  if (raw.unlinked.length > 8 || !raw.unlinked.every(isHex32)) throw new ViewShapeError('get_account unlinked');
  const retirement = parseRetirement(raw.retirement);
  return { root: { provider: raw.root.provider, sub: raw.root.sub }, members, epoch: raw.epoch, unlinked: raw.unlinked as string[], ...(retirement ? { retirement } : {}) };
}

/**
 * `retirement` of `get_account` and `get_identity`: absent or null (none, or a contract before v7) reads as none;
 * anything else must have the v7 shape.
 */
function parseRetirement(raw: unknown, what = 'get_account retirement'): RetirementView | null {
  if (raw === undefined || raw === null) return null;
  const at = isObj(raw) ? raw.in_force_at_ms : undefined;
  if (!isObj(raw) || !isHex32(raw.requested_by) || !isU64(raw.requested_at_ms) || !isU64(raw.effective_at_ms) || typeof raw.in_force !== 'boolean' || typeof raw.recorded !== 'boolean' || (at !== null && !isU64(at))) {
    throw new ViewShapeError(what);
  }
  // In force and its moment go together; only one in force can be recorded.
  if (raw.in_force !== (at !== null) || (raw.recorded && !raw.in_force)) throw new ViewShapeError(what);
  return { requestedBy: raw.requested_by, requestedAtMs: raw.requested_at_ms, effectiveAtMs: raw.effective_at_ms, inForce: raw.in_force, inForceAtMs: at, recorded: raw.recorded };
}

// ---- judgements ----

/** The providers whose identities have a derivation path here (`{scope}#{provider}#{sub}#{key_index}`). */
export const PATH_PROVIDERS: readonly string[] = Object.freeze(['google', 'email']);

/** The provider name of a passkey identity: the first sign-in of a wallet made with a passkey, never a member. */
const PASSKEY_ROOT_PROVIDER = 'passkey';
/** A passkey identity's `sub`: 64 lowercase hex characters (a hash of its public key), the only form the contract writes. */
const PASSKEY_ROOT_SUB = /^[0-9a-f]{64}$/u;

/**
 * The path identity of a session of `self` (the contract's `open_session`), `pending` (no session opens), or
 * `unsupported`: an active member whose account root is of a provider this code has no path for (refused, never
 * guessed). A root of provider `passkey` is a path only for a caller that opens passkey wallets
 * (`PathIdentityOptions.passkeyRoot`), and then always `linked` (a passkey is a wallet's first sign-in, never a
 * member): the path is that passkey's own, the one its own sign-in derives.
 */
export type PathIdentity =
  | { kind: 'path'; identity: IdentityRef & { provider: 'google' | 'email' | 'passkey' }; linked: boolean }
  | { kind: 'pending'; effectiveAtMs: number | null }
  | { kind: 'unsupported'; provider: string };

export interface PathIdentityOptions {
  /**
   * The caller opens wallets made with a passkey: an active Google or email member of such a wallet (its backup)
   * gets the passkey's own path, `{scope}#passkey#{root sub}#{key_index}`, exactly as the contract gives the
   * session. Absent or false: such a member is `unsupported`, as it always was.
   */
  passkeyRoot?: boolean;
}

/**
 * Which identity's own path a session of `self` derives, from one `get_identity` view. The view's key must be the one
 * computed here (else ViewShapeError). This is one provider's word: a `linked` answer names another identity's path,
 * and a lying RPC that knows that path's secret can forge a CKD answer for it that passes the pairing check (the check
 * proves the key is the MPC's for the path asked about, not that the path is right). The caller must confirm a
 * `linked` path on two independent providers before deriving it; only the own
 * path (`linked: false`) is safe on one provider's word, because only the MPC can answer for it.
 *
 * `self` is always a Google or email identity here (a passkey's own sign-in never comes through this function), and
 * nothing here builds or changes a path: the answer names an identity, and the path is that identity's own.
 */
export function pathIdentity(scopeId: string, self: IdentityRef, view: IdentityView, options: PathIdentityOptions = {}): PathIdentity {
  if (view.key !== identityKeyHex(scopeId, self.provider, self.sub)) throw new ViewShapeError('get_identity key');
  if (view.status === 'pending') return { kind: 'pending', effectiveAtMs: view.effectiveAtMs };
  if (!PATH_PROVIDERS.includes(self.provider)) return { kind: 'unsupported', provider: self.provider };
  if (view.status === 'member') {
    const root = view.root as IdentityRef;
    if (PATH_PROVIDERS.includes(root.provider)) return { kind: 'path', identity: { provider: root.provider as 'google' | 'email', sub: root.sub }, linked: true };
    // A wallet made with a passkey: only for a caller that opens such wallets, and only a `sub` of the one form a
    // passkey identity has, so the path named is one the passkey's own sign-in derives. Anything else is refused.
    if (options.passkeyRoot === true && root.provider === PASSKEY_ROOT_PROVIDER && PASSKEY_ROOT_SUB.test(root.sub)) {
      return { kind: 'path', identity: { provider: PASSKEY_ROOT_PROVIDER, sub: root.sub }, linked: true };
    }
    return { kind: 'unsupported', provider: root.provider };
  }
  return { kind: 'path', identity: { provider: self.provider as 'google' | 'email', sub: self.sub }, linked: false };
}

/** One side of a link judgement: an identity, its `get_identity` and its `get_account`. */
export interface LinkSide {
  ref: IdentityRef;
  identity: IdentityView;
  account: AccountView | null;
}

export type LinkRefusalReason = 'pending' | 'same_identity' | 'already_linked' | 'both_wallets' | 'unlinked' | 'account_full' | 'provider_taken' | 'not_immediate';

export type AutoLinkJudgement =
  | {
      ok: true;
      /** 1: the session identity joins the link identity's account (case A); 2: the link identity joins (B, C). */
      join: typeof JOIN_SESSION_IDENTITY | typeof JOIN_LINK_IDENTITY;
      /** The `auto_link` nonce the link token must carry for this join, this session and `immediate`. */
      nonce: string;
      /** The identity whose own path the login derives once the link is made (the account's root). */
      pathIdentity: IdentityRef;
    }
  | { ok: false; reason: LinkRefusalReason };

/** links.rs `reaches_wallet`: an active member reaches its root's wallet, a pending one none, any other its own. */
const reaches = (i: IdentityView): boolean => i.status === 'member' || (i.status === 'own' && i.opened);
/** links.rs `is_linked`: a member (pending or active), or a root whose account has members. */
const isLinked = (s: LinkSide): boolean => s.identity.status !== 'own' || (s.account !== null && s.account.members.length > 0);
const rootRef = (s: LinkSide): IdentityRef => (s.identity.status === 'own' ? s.ref : (s.identity.root as IdentityRef));

export interface AutoLinkCheck {
  signer: string;
  scopeId: string;
  sessionHash: Uint8Array;
  /** The login's own identity (its token signs the session). */
  session: LinkSide;
  /** The link token's identity (an email identity). */
  link: LinkSide;
  immediate: boolean;
}

/**
 * What the contract will do with this login's link, judged from the vault's own reads (links.rs `auto_link` after
 * `open_session`, in its order), and the nonce the link token must carry for it. Every key the views report is checked
 * against the one computed here. A judgement can only refuse: the contract re-checks all of it.
 */
export function judgeAutoLink(c: AutoLinkCheck): AutoLinkJudgement {
  const { session: x, link: e, scopeId } = c;
  for (const s of [x, e]) if (s.identity.key !== identityKeyHex(scopeId, s.ref.provider, s.ref.sub)) throw new ViewShapeError('get_identity key');
  if (x.identity.status === 'pending' || e.identity.status === 'pending') return { ok: false, reason: 'pending' };
  if (x.identity.key === e.identity.key) return { ok: false, reason: 'same_identity' };
  const xRoot = rootRef(x);
  const eRoot = rootRef(e);
  const xRootIk = identityKeyHex(scopeId, xRoot.provider, xRoot.sub);
  const eRootIk = identityKeyHex(scopeId, eRoot.provider, eRoot.sub);
  if (xRootIk === eRootIk) return { ok: false, reason: 'already_linked' };
  const xHas = reaches(x.identity);
  const eHas = reaches(e.identity);
  if (xHas && eHas) return { ok: false, reason: 'both_wallets' };
  const caseA = eHas;
  const joinerSide = caseA ? x : e;
  const targetSide = caseA ? e : x;
  const target = caseA ? eRoot : xRoot;
  const targetIk = caseA ? eRootIk : xRootIk;
  if (isLinked(joinerSide)) return { ok: false, reason: 'already_linked' };
  if (caseA && !c.immediate) return { ok: false, reason: 'not_immediate' };
  const joiner = joinerSide.identity.key;
  const targetAccount = targetSide.account;
  const joinerAccount = joinerSide.account;
  const joinerRootsOwn = joinerAccount !== null && identityKeyHex(scopeId, joinerAccount.root.provider, joinerAccount.root.sub) === joiner;
  if (targetAccount?.unlinked.includes(joiner) || (joinerRootsOwn && joinerAccount?.unlinked.includes(targetIk))) return { ok: false, reason: 'unlinked' };
  const members = targetAccount?.members ?? [];
  if (members.length >= MAX_MEMBERS) return { ok: false, reason: 'account_full' };
  const rootProvider = targetAccount?.root.provider ?? target.provider;
  if (rootProvider === joinerSide.ref.provider || members.some((m) => m.provider === joinerSide.ref.provider)) return { ok: false, reason: 'provider_taken' };
  const nonce = autoLinkNonce({
    signer: c.signer,
    scopeId,
    sessionHash: c.sessionHash,
    sessionIk: fromHex(x.identity.key),
    join: caseA ? JOIN_SESSION_IDENTITY : JOIN_LINK_IDENTITY,
    joinerIk: fromHex(joiner),
    targetRootIk: fromHex(targetIk),
    targetEpoch: targetSide.identity.accountEpoch,
    immediate: c.immediate,
  });
  return { ok: true, join: caseA ? JOIN_SESSION_IDENTITY : JOIN_LINK_IDENTITY, nonce, pathIdentity: target };
}

// ---- the login popup's follow-up slots (vault ↔ popup after Google's answer) ----

export const RELAY_FOLLOW_DOMAIN = 'hana-id/relay-follow/v1';
export const FOLLOW_KEY_BYTES = 32;
/** Follow-up slots per login. */
export const FOLLOW_SLOTS = 14;
/**
 * The slots every notice may use. The two after them are kept for the one question adding a sign-in may still ask
 * (`google_before`, or `email_consent` with `link`): a passkey's later backup can have used all the others by then.
 */
export const PLAIN_FOLLOW_SLOTS = 12;

/**
 * Slot `n` (1..FOLLOW_SLOTS) of a login's follow-up channel: its read key `HMAC-SHA256(followKey, "hana-id/relay-
 * follow/v1" ‖ u8 n)` and its relay id `b64url(sha256(read key))`. The vault and the popup both hold `followKey`;
 * each slot is a write-once, read-once relay slot like the login's first one, its value encrypted under the login's
 * relayKey with the slot's own AAD (so a value can't be moved to another slot).
 */
export function followSlot(followKey: Uint8Array, n: number): { readKey: Bytes; id: string } {
  if (followKey.length !== FOLLOW_KEY_BYTES) throw new Error(`followKey must be ${FOLLOW_KEY_BYTES} bytes`);
  if (!Number.isInteger(n) || n < 1 || n > FOLLOW_SLOTS) throw new RangeError(`A follow-up slot is 1..${FOLLOW_SLOTS}`);
  const readKey = toBytes(hmac(nobleSha256, followKey, concatBytes(utf8(RELAY_FOLLOW_DOMAIN), Uint8Array.of(n))));
  return { readKey, id: relayIdFor(readKey) };
}

export const RELAY_SWITCH_DOMAIN = 'hana-id/relay-switch/v1';

/**
 * The other-method leg of a sign-in: a passkey's ("Use another way" after a check), after the window answered the vault's
 * `passkey_check` in follow-up slot `atSlot` with `{choice: 'other'}`; or a first Google or email sign-in's that goes on
 * with another method (`use_other`, `google_before`, `link_ask`). The leg is run as a fresh
 * sign-in by Google or email: a first slot of its own (`readKey`, its relay `id`) for the token, and a follow-up key of
 * its own (`followKey`: token_first's slot 1, notices from 2, every slot unused), under the login's relay key. Both are
 * `HMAC-SHA256` of a base `HMAC-SHA256(login followKey, "hana-id/relay-switch/v1" ‖ u8 atSlot)`, with `"slot"` and
 * `"follow"`: only the vault and the window hold the login's follow-up key, so only they can name the leg's slots, and
 * the leg of one notice is never another's. Not a key or path of any wallet.
 */
export function passkeySwitchLeg(followKey: Uint8Array, atSlot: number): { readKey: Bytes; id: string; followKey: Bytes } {
  if (followKey.length !== FOLLOW_KEY_BYTES) throw new Error(`followKey must be ${FOLLOW_KEY_BYTES} bytes`);
  if (!Number.isInteger(atSlot) || atSlot < 2 || atSlot > PLAIN_FOLLOW_SLOTS || atSlot % 2 !== 0) throw new RangeError(`A notice slot is an even number 2..${PLAIN_FOLLOW_SLOTS}`);
  const base = toBytes(hmac(nobleSha256, followKey, concatBytes(utf8(RELAY_SWITCH_DOMAIN), Uint8Array.of(atSlot))));
  try {
    const readKey = toBytes(hmac(nobleSha256, base, utf8('slot')));
    return { readKey, id: relayIdFor(readKey), followKey: toBytes(hmac(nobleSha256, base, utf8('follow'))) };
  } finally {
    base.fill(0);
  }
}
