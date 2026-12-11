// Passport Home's "Ways to sign in" (D874; home-page.ts mounts it on each wallet's page): every sign-in that opens the
// user's wallet in that app (a Google account, an email address), which one they are signed in with now, how each
// was added, a link still waiting to start, and where each can be cancelled or removed.
//
// Three changes are made here, each by Home's own route and a fresh proof, never with an app's key (D902):
//   - a link that is still waiting can be cancelled, by a Google sign-in that already opens a wallet on Journear's
//     shared Google client ("Cancel this link", D902, D898 option B; home-link-cancel.ts: a fresh Google sign-in of the
//     same account over that change's `link_change` nonce, and `POST /v1/home/link/cancel`);
//   - the passkey Home is signed in with keeps itself while its removal waits ("Keep this passkey", piece 6-6;
//     home-passkey-keep.ts, `POST /v1/home/link/retire/cancel`);
//   - a Google sign-in that already opens a wallet made with a passkey, on the shared Google client, asks to remove
//     that passkey ("Remove this passkey", the Tech Lead's decision of 2026-12-11, D1042; home-passkey-remove.ts: the
//     confirmation, a fresh Google sign-in of the same account over the `retire-root` nonce, and
//     `POST /v1/home/link/retire`); an email sign-in that opens such a wallet asks the same way, with a code from the
//     issuer's Home route in place of Google's window (D1046), where the scope lists its own email client.
// Nothing else is changed from here (D874, D619): no removal of an added sign-in, no cancel for an email sign-in, and
// nothing for a wallet on another Google client, since the contract wants a fresh token of the acting sign-in whose
// nonce commits to that one change, the app-gated relays (`/v1/link/cancel`, `/unlink`, `/retire`) need a publishable
// key and a partner origin Home has neither of, and the email issuer's Home route mints a `link_change` code for one
// action only (`retire-root`). So every other line says where the change can be made
// today: the sign-in window's banners (D259: Cancel by any active sign-in; Remove by the wallet's own sign-in, at every
// sign-in for 7 days, then until Done is pressed on it in that browser, D875), the waiting email's own sign-in (D864), and the member's own
// sign-in (D865). A line never points to a change the contract would refuse (`mayCancel`, `mayRemove`: links.rs
// `cancel_link`, `unlink_identity`).
//
// The chain is read only when the user asks ("Show ways to sign in"): `get_identity` and `get_account` of the signed-in
// identity in that app's scope, on each of the env's two NEAR providers alone (`rpc` and `rpcFallback`, D263's
// `independent()`), all four side by side, at most `SIGN_INS_READ_LIMIT_MS` in all. The list is shown only when both
// providers answer and describe the same list; one down, no second provider, or any difference is a failed read, never
// a partial list (D874 as amended: one lying or stale provider could otherwise hide an added sign-in). A confirmed
// answer is kept in memory for this Home sign-in, per app, so going back to an app reads nothing; "Show again" reads
// again; a failed read is never kept. Nothing is written to storage, a URL or a log.
//
// PRIVACY: the chain holds identity keys (hashes) for the sign-ins added to a wallet, and the wallet's own sign-in as
// `(provider, sub)`, whose `sub` is Google's number or the email issuer's pseudonymous `e1.` id: never an address.
// So the only address shown is the one this Home sign-in typed (held in memory, masked once the sign-in ends, D689);
// every other sign-in is named by its kind only ("Another email address", "A Google account") with its dates. Nothing
// here looks an address up.
//
// SECURITY: every text is a text node (dom.ts). The views are checked against each other and against the identity key
// computed here, so an answer about another identity or a half-made account reads as a failed read, never as a list;
// dates past the year 9999 too (a date the page can't write would break it). Both providers must agree on the list.
import { type AccountView, type IdentityView, ViewShapeError, identityKeyHex, isRecentLink, parseAccountView, parseIdentityView } from '@hana-id/core';
import { PASSKEY_PROVIDER } from '@hana-id/core/passkey';
import { removalDateText } from '@hana-id/core/removal-text';
import { type Child, type Dom, addressText, maskedAddress, originText, supportCode } from './dom.ts';
import { plainProblem } from './home-problems.ts';
import type { HomeApp, HomeScope } from './home-api.ts';
import { type HomeLinkCancel, type HomeLinkCancelDeps, cancelOffer, startHomeLinkCancel } from './home-link-cancel.ts';
import { type HomePasskeyKeep, type HomePasskeyKeepDeps, startHomePasskeyKeep } from './home-passkey-keep.ts';
import { type HomePasskeyRemove, type HomePasskeyRemoveDeps, type RemoveRead, startHomePasskeyRemove } from './home-passkey-remove.ts';
import type { NearReader } from './near-rpc.ts';
import type { GestureCheck, PageWindow } from './page-window.ts';
import { BTN, alert, icon } from './ui.ts';

export const HOME_SIGN_INS_TITLE = 'Ways to sign in';
/** The whole read (both views, a fallback included) ends within this, else it reads as failed. */
export const SIGN_INS_READ_LIMIT_MS = 20_000;
/** A failed read's codes, for support: a provider didn't answer in time (or there is no second one); the answers disagree or don't hold together. */
export const SIGN_INS_UNREADABLE = 'sign_ins_unreadable';
export const SIGN_INS_DISPUTED = 'sign_ins_disputed';
/** The last moment a date may name (9999-12-31T23:59:59.999Z): beyond it a view is refused, as the page couldn't write it. */
export const SIGN_IN_MAX_MS = 253_402_300_799_999;

// ---- what the chain says, as rows ----

export type SignInKind = 'google' | 'email' | 'other';
/** `first`: the wallet was made with it (the account's root); `member`: it opens this wallet too; `waiting`: pending. */
export type SignInRole = 'first' | 'member' | 'waiting';

export interface SignInRow {
  /** Identity key (hex): kept in memory to tell rows apart, never shown. */
  readonly key: string;
  readonly kind: SignInKind;
  readonly role: SignInRole;
  /** This Home sign-in. */
  readonly you: boolean;
  /** `member`: since when it opens the wallet; `waiting`: when it starts to; `first`: null (the chain has no date). */
  readonly sinceMs: number | null;
  /** Members and waiting ones: made at a sign-in (`Member.auto`) or by hand (`linkAccount`); `first`: null. */
  readonly auto: boolean | null;
  /**
   * Layout v7 (D1013): the contract refuses to remove it (`A wallet must keep one sign-in`): the only sign-in left
   * that opens a wallet whose passkey was removed.
   */
  readonly keep: boolean;
  /** The sign-in is a passkey (provider `passkey`). Absent otherwise. */
  readonly passkey?: true;
  /**
   * Layout v7 (D1013, D1017): on the passkey a wallet was made with, while its removal waits: when it stops working
   * (`retirement.effective_at_ms`), how long the wait was when it was asked (for the date's form), and when it was
   * asked (`requested_at_ms`: Home's "Keep this passkey" tells this removal from a later one). Absent otherwise.
   */
  readonly stops?: { readonly atMs: number; readonly waitMs: number; readonly requestedAtMs: number };
  /** With `stops`: the sign-in looking is the one that asked for that removal (`retirement.requested_by`). Absent otherwise. */
  readonly askedByYou?: true;
}

/** Who is looking: their key and where they stand in this wallet. */
export interface SignInViewer {
  readonly key: string;
  readonly role: SignInRole;
  readonly kind: SignInKind;
  /**
   * Holds the root's power in `unlink_identity`: the wallet's own sign-in, or, once that (a passkey) was removed, the
   * oldest sign-in added that opens the wallet (retire.rs `acting_root`; layout v7).
   */
  readonly rootPower: boolean;
  /** The kind of the sign-in the wallet was made with (`other`: a passkey). */
  readonly rootKind: SignInKind;
  /** That sign-in's removal is in force (layout v7): it is not in the rows, as it no longer opens the wallet. */
  readonly rootRemoved: boolean;
  /** The wallet was made with a passkey. Absent otherwise. */
  readonly rootPasskey?: true;
  /** An added sign-in already opens the wallet (`cancel_link` lets it cancel a waiting one too). Absent otherwise. */
  readonly memberOpens?: true;
}

/** `epoch`: the account's (0 with no account yet), which a cancel's nonce commits to (D902). */
/** `rootKey`: the account's root (hex), which a cancel's nonce commits to too; it has no row once its removal is in force. */
export type SignInModel =
  | { readonly state: 'no_wallet' }
  /**
   * Piece 6-6: the viewer is the passkey this wallet was made with, and its removal is in force: it no longer opens the
   * wallet and sees none of its sign-ins (the API gives a removed passkey nothing of its former wallet, D1032 point 9).
   * When it took force, and how long it waited from when it was asked (for the date's form).
   */
  | { readonly state: 'removed'; readonly atMs: number; readonly waitMs: number }
  | {
      readonly state: 'list';
      readonly viewer: SignInViewer;
      readonly rows: readonly SignInRow[];
      readonly epoch: number;
      readonly rootKey: string;
      /**
       * Layout v7: the removal of the wallet's passkey is in force (recorded on chain or not: the Tech Lead, 2026-12-11,
       * D1023): when it took force, and how long it waited from when it was asked (for the date's form). Absent otherwise.
       */
      readonly passkeyRemoved?: { readonly atMs: number; readonly waitMs: number };
    };

const kindOf = (provider: string): SignInKind => (provider === 'google' || provider === 'email' ? provider : 'other');

/**
 * The rows for `me` in `scopeId`, from its own `get_identity` and `get_account`. Throws ViewShapeError when the two
 * views don't describe one account with `me` in it (another identity's answer, a half-made account): the page then
 * says the read failed. The signed-in sign-in comes first, then the wallet's own, then the others by date.
 *
 * Layout v7 (D1013): `get_account` may carry `retirement`, the removal of the passkey a wallet was made with. A
 * contract before v7 never sends it, and no wallet there has both a passkey and another sign-in, so nothing here
 * changes before the upgrade. While a removal waits the rules are the old ones. Once it is in force the passkey has no
 * row, the oldest added sign-in that opens the wallet holds the root's power, and the last one can't be removed.
 */
export function signInModel(scopeId: string, me: { provider: string; sub: string }, identity: IdentityView, account: AccountView | null): SignInModel {
  const myKey = identityKeyHex(scopeId, me.provider, me.sub);
  if (identity.key !== myKey) throw new ViewShapeError('get_identity key');
  if (identity.status === 'own') {
    if (account === null) return identity.opened ? { state: 'list', viewer: { key: myKey, role: 'first', kind: kindOf(me.provider), rootPower: true, rootKind: kindOf(me.provider), rootRemoved: false }, rows: [{ key: myKey, kind: kindOf(me.provider), role: 'first', you: true, sinceMs: null, auto: null, keep: false }], epoch: 0, rootKey: myKey } : { state: 'no_wallet' };
    if (account.root.provider !== me.provider || account.root.sub !== me.sub) throw new ViewShapeError('get_account root');
  } else {
    const root = identity.root;
    if (account === null || root === null || account.root.provider !== root.provider || account.root.sub !== root.sub) throw new ViewShapeError('get_account root');
    const mine = account.members.find((m) => m.key === myKey);
    if (!mine || mine.active !== (identity.status === 'member')) throw new ViewShapeError('get_account member');
  }
  if (account.members.some((m) => m.effectiveAtMs > SIGN_IN_MAX_MS)) throw new ViewShapeError('get_account effective_at_ms');
  const rootKey = identityKeyHex(scopeId, account.root.provider, account.root.sub);
  const keys = new Set([rootKey, ...account.members.map((m) => m.key)]);
  if (keys.size !== account.members.length + 1) throw new ViewShapeError('get_account keys');
  const rootKind = kindOf(account.root.provider);
  // Only a passkey is ever removed from its wallet (retire.rs).
  const rootRemoved = account.retirement?.inForce === true;
  if (rootRemoved && account.root.provider !== PASSKEY_PROVIDER) throw new ViewShapeError('get_account retirement');
  // Piece 6-6: Home signed in with that passkey. Its removal is in force: only that is said, with the day it took force.
  if (rootRemoved && rootKey === myKey && account.retirement) {
    const atMs = account.retirement.inForceAtMs ?? account.retirement.effectiveAtMs;
    if (atMs > SIGN_IN_MAX_MS) throw new ViewShapeError('get_account retirement');
    return { state: 'removed', atMs, waitMs: Math.max(0, atMs - account.retirement.requestedAtMs) };
  }
  const active = account.members.filter((m) => m.active);
  // A removal is in force only with a sign-in left that opens the wallet.
  if (rootRemoved && active.length === 0) throw new ViewShapeError('get_account retirement');
  // retire.rs `acting_root`: the lowest `effective_at_ms`, then the lower identity key (hex sorts as the bytes do).
  const holder = rootRemoved ? active.reduce((a, b) => (b.effectiveAtMs < a.effectiveAtMs || (b.effectiveAtMs === a.effectiveAtMs && b.key < a.key) ? b : a)).key : rootKey;
  const rootPasskey = account.root.provider === PASSKEY_PROVIDER;
  const waiting = account.retirement && !account.retirement.inForce ? account.retirement : null;
  // Only a passkey's removal can wait (retire.rs), and its date must be one the page can write.
  if (waiting && (!rootPasskey || waiting.effectiveAtMs > SIGN_IN_MAX_MS)) throw new ViewShapeError('get_account retirement');
  const rootRow: SignInRow = {
    key: rootKey,
    kind: rootKind,
    role: 'first',
    you: rootKey === myKey,
    sinceMs: null,
    auto: null,
    keep: false,
    ...(rootPasskey ? { passkey: true as const } : {}),
    ...(waiting ? { stops: { atMs: waiting.effectiveAtMs, waitMs: Math.max(0, waiting.effectiveAtMs - waiting.requestedAtMs), requestedAtMs: waiting.requestedAtMs } } : {}),
    ...(waiting && waiting.requestedBy === myKey ? { askedByYou: true as const } : {}),
  };
  // Said of a removal in force, recorded or not (the Tech Lead, 2026-12-11, D1023), with the moment it took force: the
  // view gives that moment either way (retire.rs `removal_at`, the same for every reader).
  const removedAt = rootPasskey && account.retirement?.inForce ? account.retirement.inForceAtMs : null;
  if (removedAt !== null && removedAt !== undefined && removedAt > SIGN_IN_MAX_MS) throw new ViewShapeError('get_account retirement');
  const members: SignInRow[] = account.members
    .map((m) => ({ key: m.key, kind: kindOf(m.provider), role: (m.active ? 'member' : 'waiting') as SignInRole, you: m.key === myKey, sinceMs: m.effectiveAtMs, auto: m.auto, keep: rootRemoved && m.active && active.length === 1 }))
    .sort((a, b) => (a.sinceMs ?? 0) - (b.sinceMs ?? 0));
  const all = rootRemoved ? members : [rootRow, ...members];
  const you = all.find((r) => r.you) as SignInRow;
  return {
    state: 'list',
    viewer: {
      key: myKey,
      role: you.role,
      kind: you.kind,
      rootPower: myKey === holder,
      rootKind,
      rootRemoved,
      ...(rootPasskey ? { rootPasskey: true as const } : {}),
      ...(active.length > 0 ? { memberOpens: true as const } : {}),
    },
    rows: [you, ...all.filter((r) => !r.you)],
    epoch: account.epoch,
    rootKey,
    ...(typeof removedAt === 'number' && account.retirement ? { passkeyRemoved: { atMs: removedAt, waitMs: Math.max(0, removedAt - account.retirement.requestedAtMs) } } : {}),
  };
}

// ---- the contract's rules (links.rs; contracts/hana-signer/src/tests/email.rs "Cancel and unlink") ----

/**
 * `cancel_link`: a waiting sign-in can be cancelled by itself, or by any sign-in that already opens the wallet (the
 * wallet's own, or one added to it). Never by another waiting one, never once it has started (then it is a removal).
 */
export function mayCancel(viewer: SignInViewer, row: SignInRow): boolean {
  if (row.role !== 'waiting') return false;
  if (row.key === viewer.key) return true;
  return viewer.role === 'first' || viewer.role === 'member';
}

/**
 * `unlink_identity`: a sign-in that opens the wallet can be removed by the wallet's own sign-in, or by itself. Never
 * by another added sign-in, never a waiting one (that is a cancel), and never the wallet's own sign-in (its path is
 * the wallet), so a wallet always keeps at least one way in.
 *
 * Layout v7 (D1013), in a wallet whose passkey was removed: the root's power is the oldest added sign-in's
 * (`rootPower`), and the last sign-in that opens the wallet can't be removed, not even by itself (`keep`).
 */
export function mayRemove(viewer: SignInViewer, row: SignInRow): boolean {
  if (row.role !== 'member' || row.keep) return false;
  return row.key === viewer.key || viewer.rootPower;
}

/** `cancel_link`, for a waiting sign-in of a wallet made with a passkey: besides itself, only that passkey can cancel it. */
const onlyPasskeyCancels = (viewer: SignInViewer): boolean => viewer.rootPasskey === true && !viewer.rootRemoved && viewer.memberOpens !== true;

/** Where a change the contract allows can be made today (none of them in Passport Home), or why there is none. */
export type SignInPointer =
  /** D864: the waiting email's own sign-in offers "Cancel this link". */
  | { readonly kind: 'cancel_own_email' }
  /** The contract allows a waiting Google account to cancel itself, but no window offers it. */
  | { readonly kind: 'cancel_own_none' }
  /**
   * The same in a wallet made with a passkey (layout v7): only the warning not to add money, as no email made the wallet
   * (and, where the passkey isn't the only one that can cancel it, D1017's line would be untrue).
   */
  | { readonly kind: 'cancel_own_warn' }
  /** D259: the sign-in window's banner offers "Cancel this link" to every sign-in that opens the wallet. */
  | { readonly kind: 'cancel_at_sign_in' }
  /** D865: the member's own sign-in asks first ("I didn't do this", then "Yes, remove it", D961). */
  | { readonly kind: 'remove_own' }
  /** D259: the banner offers the wallet's own sign-in "Remove it" (D887) at every sign-in for 7 days after it started. */
  | { readonly kind: 'remove_at_sign_in' }
  /** D875: after those 7 days, a quiet line with "Remove it" (D887), until Done is pressed on it in that browser. */
  | { readonly kind: 'remove_at_sign_in_once' }
  /** The contract refuses this viewer (another added sign-in). */
  | { readonly kind: 'not_yours' }
  /** Layout v7 (D1017): the same in a wallet whose passkey was removed, where the oldest sign-in holds that power. */
  | { readonly kind: 'not_yours_oldest' }
  /** Layout v7 (D1017): the only sign-in left that opens a wallet whose passkey was removed: nobody can remove it. */
  | { readonly kind: 'keep_one' }
  /** Layout v7 (D1017): a waiting Google account's own row in a wallet made with a passkey, where only that passkey can cancel it. */
  | { readonly kind: 'cancel_own_passkey' };

/**
 * The pointer for one row, or null (the wallet's own sign-in, which can't be removed; a viewer still waiting; or,
 * layout v7, a case in a wallet made with a passkey that no sentence here describes truthfully yet).
 */
/** The viewer is the passkey the wallet was made with (Home signed in with it; a passkey is only ever a root). */
const viewerIsPasskey = (viewer: SignInViewer): boolean => viewer.rootPasskey === true && viewer.role === 'first';

export function pointerFor(viewer: SignInViewer, row: SignInRow, nowMs: number): SignInPointer | null {
  if (row.role === 'first') return null;
  if (row.role === 'waiting') {
    if (!mayCancel(viewer, row)) return null;
    // `cancel_own_none` names "the email this wallet was made with": in a wallet made with a passkey, its warning alone,
    // or, where only that passkey can cancel it (`cancel_link`: not once its removal is in force, `assert_not_removed`;
    // not where an added sign-in already opens the wallet, as that one can too), D1017's line before it.
    if (row.key === viewer.key) return { kind: row.kind === 'email' ? 'cancel_own_email' : viewer.rootPasskey ? (onlyPasskeyCancels(viewer) ? 'cancel_own_passkey' : 'cancel_own_warn') : viewer.rootKind === 'other' ? 'cancel_own_warn' : 'cancel_own_none' };
    // The passkey itself (piece 6-6): the sign-in window offers a passkey sign-in no Cancel (vault/login.ts
    // `accountBanners`), so the line that sends it there is untrue; the warning alone, as where no line is true.
    return viewerIsPasskey(viewer) ? { kind: 'cancel_own_warn' } : { kind: 'cancel_at_sign_in' };
  }
  if (viewer.role === 'waiting') return null;
  // The last sign-in that opens a wallet whose passkey was removed (D1017): said to whoever looks, itself included.
  if (row.keep) return viewer.rootPasskey ? { kind: 'keep_one' } : null;
  // `not_yours` names "the sign-in this wallet was made with": once a passkey was removed, the oldest sign-in instead.
  if (!mayRemove(viewer, row)) return !viewer.rootRemoved ? { kind: 'not_yours' } : viewer.rootPasskey ? { kind: 'not_yours_oldest' } : null;
  if (row.key === viewer.key) return { kind: 'remove_own' };
  // The oldest added sign-in of a wallet whose passkey was removed: the contract allows it, no window offers it.
  if (viewer.role !== 'first') return null;
  // The passkey itself (piece 6-6): the window offers a passkey sign-in no "Remove it" either: no line.
  if (viewerIsPasskey(viewer)) return null;
  // The same 7 days, on the same rule, as the sign-in window's (core relay.ts).
  return isRecentLink(row.sinceMs ?? 0, nowMs) ? { kind: 'remove_at_sign_in' } : { kind: 'remove_at_sign_in_once' };
}

// ---- what the page says (D853: plain words) ----

/** Every fixed sentence of the section, in one place (the plain-words check reads this file). */
export const SIGN_IN_TEXT = Object.freeze({
  intro: 'The sign-ins that open this wallet.',
  /** On an app where Journear has no wallet of the user's on record (D893: no wallet is called theirs there). */
  introApp: 'The sign-ins that open a wallet in this app, if you have one.',
  show: 'Show ways to sign in',
  loading: 'Checking the ways to sign in…',
  again: 'Show again',
  retry: 'Try again',
  failed: 'Passport Home couldn’t confirm the ways to sign in, so it shows none. Nothing was changed. Try again in a moment.',
  noWallet: 'You don’t have a wallet in this app yet.',
  youBadge: 'You’re signed in with this now',
  waitingBadge: 'Waiting',
  yourGoogle: 'Your Google account',
  otherEmail: 'Another email address',
  otherGoogle: 'A Google account',
  otherKind: 'Another way to sign in',
  first: 'The wallet was made with this sign-in, so it can’t be removed.',
  autoGoogle: 'Added automatically at a sign-in, because this Google account uses the same email address as this wallet.',
  autoEmail: 'Added at a sign-in, after a code was sent to this email address.',
  byHand: 'Added by hand in the app, after both sign-ins were checked.',
  shared: 'Each of these opens the same wallet, or will once it stops waiting. Anyone who can sign in with one of them can use the money in it.',
  readOnly: 'Passport Home can show these, but can’t cancel or remove them yet.',
  /** D902: where a row offers "Cancel this link" here. */
  readOnlyCancel: 'Passport Home can cancel a link that is still waiting, but can’t remove a sign-in yet.',
  privacy: 'Journear doesn’t show the addresses of your other sign-ins, only what kind they are.',
  cancelOwnEmail: 'Didn’t set this up? Sign in to this app with this email and choose “Cancel this link”. If you’re not sure, cancel it.',
  cancelOwnNone: 'Only the email this wallet was made with can cancel this. If you didn’t set this up, don’t add money to that wallet.',
  /** `cancelOwnNone`'s warning alone, for a wallet made with a passkey (its first sentence is untrue there). */
  cancelOwnNoneMoney: 'If you didn’t set this up, don’t add money to that wallet.',
  cancelAtSignIn: 'Don’t recognise it? Sign in to this app the way you signed in here, and choose “Cancel this link”. If you’re not sure, cancel it.',
  /** D898 option A: the same advice where Home can open the app for the person. */
  cancelOpenLead: 'Don’t recognise it? If you’re not sure, cancel it.',
  cancelOpenButtonStart: 'Open ',
  cancelOpenButtonEnd: ' to cancel it',
  cancelOpenNewTab: ' (opens in a new tab)',
  cancelOpenWhere: 'Opens ',
  cancelOpenWhereEnd: ' in a new tab.',
  cancelOpenSteps: 'There, sign in the way you signed in here, and choose “Cancel this link”.',
  cancelOpenShared: 'Cancelling it there stops it for every app that uses this wallet.',
  removeAtSignIn: 'Don’t recognise it? Sign in to this app the way you signed in here, and choose “Remove it”. If you’re not sure, remove it.',
  /** An automatic same-address Google link (D865's softer words: nothing pushes its removal). */
  removeAtSignInAuto: 'Don’t recognise this Google account? Sign in to this app the way you signed in here, and choose “Remove it”.',
  removeAtSignInOnceNotOffered: 'Once you press “Done” in the sign-in window, that browser stops offering to remove it. Not offered? Try signing in in a private window.',
  notYours: 'Only the sign-in this wallet was made with, or this sign-in itself, can remove it.',
  // Layout v7, the Tech Lead's chosen lines (D1017, part 2). The dates are written by `removalDate`.
  passkeyFirst: 'This wallet was made with this passkey.',
  passkeyStopsStart: 'This passkey stops working on ',
  passkeyStopsEnd: '.',
  passkeyRemovedStart: 'Passkey removed on ',
  /** The decided "move your money" line (D1005, the Tech Lead's S2 of 2026-12-10), under "Passkey removed" (2026-12-11, D1023). */
  passkeyRemovedMoney: 'Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.',
  /** The passkey's row (the Tech Lead, 2026-12-11, D1023), in place of `otherKind`. */
  passkeyName: 'A passkey',
  keepOne: 'A wallet must keep one sign-in.',
  notYoursOldest: 'Only your oldest sign-in, or this sign-in itself, can remove it.',
  cancelOwnPasskey: 'Only the passkey this wallet was made with can cancel this.',
  removeOwnNotAsked: 'Not asked? You may have answered “That was me” in that browser before. Try signing in in a private window. If this was added automatically because both use the same address, you won’t be asked.',
  signOutFirst: 'If you’re already signed in to this app, sign out of it first.',
  removeOwnMoney: 'If you added money to this wallet, move it out first. It stays in this wallet.',
});

/**
 * The Security tab's line for the ways to sign in, once read (D897): how many open the wallet, then, as a warning like
 * the waiting card's own, how many will start to.
 */
export function signInSummary(open: number, waiting: number): { line: string; waiting: string | null } {
  return {
    line: `${open} ${open === 1 ? 'sign-in opens' : 'sign-ins open'} this wallet.`,
    waiting: waiting === 0 ? null : `${waiting} more ${waiting === 1 ? 'starts' : 'start'} opening it soon. Check ${waiting === 1 ? 'it' : 'them'} below.`,
  };
}

/** Dates as the device's locale writes them, with the time (a link waits 24 hours). */
export function signInDate(ms: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(ms);
  } catch {
    try {
      return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
    } catch {
      return 'a date Passport Home can’t show';
    }
  }
}

/**
 * A removal's date as the chosen lines write it ("17 December"); where the wait was under a day, with the time
 * ("17 December, 14:05 UTC"), as D1017 and D1021 (point 12) decided. In UTC, by the notice mail's own rule
 * (`@hana-id/core/removal-text`), so Home and the mail say the same date on every device (the Tech Lead, 2026-12-11,
 * D1023). `waitMs`: how long the removal waited.
 */
export function removalDate(ms: number, waitMs: number): string {
  try {
    return removalDateText(ms, waitMs);
  } catch {
    return 'a date Passport Home can’t show';
  }
}

/** How a row is named: the signed-in one in full (Google: "Your Google account"), every other by its kind only. */
export function rowName(row: SignInRow, address: string | null): string {
  if (row.passkey) return SIGN_IN_TEXT.passkeyName;
  if (row.you) return row.kind === 'email' && address ? address : row.kind === 'google' ? SIGN_IN_TEXT.yourGoogle : row.kind === 'email' ? 'Your email address' : SIGN_IN_TEXT.otherKind;
  return row.kind === 'email' ? SIGN_IN_TEXT.otherEmail : row.kind === 'google' ? SIGN_IN_TEXT.otherGoogle : SIGN_IN_TEXT.otherKind;
}

/** The facts of a row: since when, or from when; how it was added. */
export function rowFacts(row: SignInRow): string[] {
  // A passkey (`other`) can be removed from its wallet since layout v7, so the sentence isn't said of it.
  if (row.role === 'first') {
    if (row.kind !== 'other') return [SIGN_IN_TEXT.first];
    // A passkey (D1017): what it is to the wallet, and, while its removal waits, when it stops.
    if (!row.passkey) return [];
    return row.stops ? [SIGN_IN_TEXT.passkeyFirst, `${SIGN_IN_TEXT.passkeyStopsStart}${removalDate(row.stops.atMs, row.stops.waitMs)}${SIGN_IN_TEXT.passkeyStopsEnd}`] : [SIGN_IN_TEXT.passkeyFirst];
  }
  const when = row.sinceMs === null ? null : signInDate(row.sinceMs);
  const out = [row.role === 'member' ? `Opens this wallet since ${when}.` : `Starts opening this wallet on ${when}. Until then, it can’t be used to sign in to this app.`];
  out.push(row.auto === false ? SIGN_IN_TEXT.byHand : row.kind === 'google' ? SIGN_IN_TEXT.autoGoogle : row.kind === 'email' ? SIGN_IN_TEXT.autoEmail : SIGN_IN_TEXT.byHand);
  return out;
}

/** What a pointer says, in order: `lines` (the main sentence first). `risk`: shown in the amber box. */
export function pointerText(p: SignInPointer, row: SignInRow): { lines: string[]; risk: boolean } {
  // D961: the member's own notice answers "I didn't do this" (an automatic Google link may read "I don't recognise it"),
  // then "Yes, remove it". Said to someone who didn't link it: nobody who did is told to say they didn't.
  const removeLabel = row.kind === 'google' && row.auto === true ? '“I didn’t do this” or “I don’t recognise it”' : '“I didn’t do this”';
  switch (p.kind) {
    case 'cancel_own_email':
      return { lines: [SIGN_IN_TEXT.cancelOwnEmail], risk: true };
    case 'cancel_own_none':
      return { lines: [SIGN_IN_TEXT.cancelOwnNone], risk: true };
    case 'cancel_own_warn':
      return { lines: [SIGN_IN_TEXT.cancelOwnNoneMoney], risk: true };
    case 'cancel_at_sign_in':
      return { lines: [SIGN_IN_TEXT.cancelAtSignIn], risk: true };
    case 'remove_own':
      return {
        lines: [
          `Didn’t link it yourself? Sign in to this app with it, choose ${removeLabel}, then “Yes, remove it”. After that, it no longer opens this wallet, and signing in with it opens a new, empty wallet.`,
          SIGN_IN_TEXT.removeOwnMoney,
          SIGN_IN_TEXT.removeOwnNotAsked,
        ],
        risk: false,
      };
    case 'remove_at_sign_in':
      return { lines: [SIGN_IN_TEXT.removeAtSignIn], risk: false };
    case 'remove_at_sign_in_once':
      return { lines: [row.kind === 'google' && row.auto === true ? SIGN_IN_TEXT.removeAtSignInAuto : SIGN_IN_TEXT.removeAtSignIn, SIGN_IN_TEXT.removeAtSignInOnceNotOffered], risk: false };
    case 'not_yours':
      return { lines: [SIGN_IN_TEXT.notYours], risk: false };
    case 'not_yours_oldest':
      return { lines: [SIGN_IN_TEXT.notYoursOldest], risk: false };
    case 'keep_one':
      return { lines: [SIGN_IN_TEXT.keepOne], risk: false };
    case 'cancel_own_passkey':
      return { lines: [SIGN_IN_TEXT.cancelOwnPasskey, SIGN_IN_TEXT.cancelOwnNoneMoney], risk: true };
  }
}

/** Whether a pointer tells the user to sign in to the app (then the section says once to sign out of it first). */
export const pointerSignsIn = (p: SignInPointer | null): boolean => p !== null && ['cancel_own_email', 'cancel_at_sign_in', 'remove_own', 'remove_at_sign_in', 'remove_at_sign_in_once'].includes(p.kind);

/**
 * D898 option A: where Home can send the person to cancel a waiting sign-in: the first app of the wallet (in the
 * listing's order) that is active and has a web address on record, and that address. Only Journear's own record of the
 * app is used, never anything of the waiting sign-in. Only a plain `https://host[:port]` is accepted (no user name or
 * password, no path, query or fragment, exactly as the browser writes an origin); anything else gives no button.
 */
export function cancelTarget(scope: HomeScope | null): { app: HomeApp; origin: string } | null {
  for (const app of scope?.apps ?? []) {
    if (app.status !== 'active') continue;
    for (const origin of app.origins) if (isPlainHttpsOrigin(origin)) return { app, origin };
  }
  return null;
}

export function isPlainHttpsOrigin(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 512) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.username === '' && u.password === '' && u.pathname === '/' && u.search === '' && u.hash === '' && u.origin === v;
  } catch {
    return false;
  }
}

// ---- the section ----

export interface HomeSignInsWho {
  /** `passkey`: Home signed in with a passkey (piece 6-6); `sub` is its fingerprint. */
  provider: 'google' | 'email' | 'passkey';
  sub: string;
  /** An email sign-in's address (memory only), else null. */
  address: string | null;
}

export interface HomeSignInsDeps {
  win: PageWindow;
  d: Dom;
  near: NearReader;
  /** The pinned signer. */
  signer: string;
  isGesture: GestureCheck;
  /** Passport Home's usable sign-in, or null when there is none (then nothing is read). */
  session: () => HomeSignInsWho | null;
  /** Whether the sign-in has ended (an address on screen is then masked, D689). */
  ended: () => boolean;
  track: (p: Promise<unknown>) => void;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * What "Cancel this link" needs (D902): the page's origin, the Home API, the login relay, Google's keys, the server
   * clock, Home's settings and its live Google sign-in. Absent: no row offers it (each keeps option A or its sentence).
   */
  cancel?: HomeSignInsCancelDeps;
  /**
   * What "Keep this passkey" needs (piece 6-6): the Home API, the server clock, the prompt's own needs and Home's live
   * passkey sign-in. Absent: no row offers it.
   */
  keep?: HomeSignInsKeepDeps;
  /**
   * What "Remove this passkey" needs (D1042): the same as "Cancel this link" (the page's origin, the Home API, the
   * login relay, Google's keys, the server clock, Home's settings and its live Google sign-in), and for an email
   * sign-in (D1046) the issuer's Home route and the env's issuer. Absent: no row offers it.
   */
  remove?: HomeSignInsRemoveDeps;
}

export type HomeSignInsKeepDeps = Pick<HomePasskeyKeepDeps, 'api' | 'clock' | 'passkey' | 'session' | 'onSignedOut'>;

export type HomeSignInsRemoveDeps = Pick<HomePasskeyRemoveDeps, 'authOrigin' | 'api' | 'relay' | 'jwks' | 'clock' | 'config' | 'signingIn' | 'onSignedOut' | 'session' | 'sleep' | 'email' | 'emailIss'>;

export type HomeSignInsCancelDeps = Pick<HomeLinkCancelDeps, 'authOrigin' | 'api' | 'relay' | 'jwks' | 'clock' | 'config' | 'signingIn' | 'onSignedOut' | 'session' | 'sleep'>;

export type HomeSignInsState = 'closed' | 'loading' | 'ready' | 'failed';

export interface HomeSignIns {
  readonly state: HomeSignInsState;
  /** How many reads (pairs of views) this section has made. */
  readonly reads: number;
  readonly errorCode: string | null;
  /** The section of `scope`'s page. An answer read earlier in this sign-in is shown again without a read. */
  appView(scope: HomeScope): HTMLElement;
  /** The user left an app's page. What was read stays for this sign-in. */
  leaveApp(): void;
  /** The sign-in ended: the address on screen is masked; nothing is read until the next sign-in. */
  sessionEnded(): void;
  /** Another account, or signed out: everything read is dropped. */
  reset(): void;
  /** A message to the page: true when it was the cancel's sign-in child's hello (D902). */
  onMessage(e: MessageEvent): boolean;
  /** The cancel's step on screen (D902), or null. */
  readonly cancelStage: HomeLinkCancel['stage'];
  /** "Keep this passkey"'s step on screen (piece 6-6), or null. */
  readonly keepStage: HomePasskeyKeep['stage'];
  /** "Remove this passkey"'s step on screen (D1042), or null. */
  readonly removeStage: HomePasskeyRemove['stage'];
  /** The kind of "Remove this passkey"'s result on screen, or null. */
  readonly removeOutcome: NonNullable<HomePasskeyRemove['outcome']>['kind'] | null;
}

interface Entry {
  who: HomeSignInsWho;
  model: SignInModel;
  /** Rows cancelled here since this was read (D902): no longer shown or counted, but for the result on screen. */
  gone: Set<string>;
  /**
   * The contract's wait before a passkey's removal takes force (`get_config.retire_delay_ms`), as both providers gave
   * it, read only for a list that could offer "Remove this passkey" (D1042). Null: not read, a contract before layout
   * v7, or the providers disagree; then the button isn't offered.
   */
  retireDelayMs: number | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function startHomeSignIns(deps: HomeSignInsDeps): HomeSignIns {
  const { d, isGesture } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let epoch = 0;
  let reads = 0;
  let scope: HomeScope | null = null;
  let state: HomeSignInsState = 'closed';
  let errorCode: string | null = null;
  let problemText: string | null = null;
  /** What was read, per app, for this Home sign-in. Memory only. */
  const cache = new Map<string, Entry>();

  const root = d.h('section', { class: 'home-devices home-sign-ins', attrs: { id: 'home-sign-ins', 'aria-labelledby': 'home-sign-ins-title' } });

  /** One sign-in child at a time: each of the two flows that open one treats the other's as a sign-in under way. */
  const busyStage = (s: string | null | undefined): boolean => s === 'signing_in' || s === 'checking' || s === 'code' || s === 'working';
  /** D902: Home's own "Cancel this link", for the rows it may offer it on (`cancelHere`). */
  const flow: HomeLinkCancel | null = deps.cancel
    ? startHomeLinkCancel({
        ...deps.cancel,
        signingIn: () => deps.cancel?.signingIn() === true || busyStage(removeFlow?.stage),
        win: deps.win,
        d,
        signer: deps.signer,
        near: deps.near,
        isGesture,
        track: deps.track,
        read: async (scopeId) => {
          const who = deps.session();
          if (!who) return { ok: false, code: 'home_signed_out' };
          const answer = await readViews(scopeId, who).catch(() => SIGN_INS_UNREADABLE);
          if (typeof answer === 'string') return { ok: false, code: answer };
          if (answer.state !== 'list') return { ok: false, code: 'sign_ins_changed' };
          return { ok: true, rootKey: answer.rootKey, epoch: answer.epoch, viewerKey: answer.viewer.key, viewerActive: answer.viewer.role !== 'waiting', waiting: answer.rows.filter((r) => r.role === 'waiting').map((r) => r.key) };
        },
        cancelled: (scopeId, key) => {
          cache.get(scopeId)?.gone.add(key);
        },
        showAgain: () => deps.track(load()),
        changed: () => render(),
      })
    : null;

  /** Piece 6-6: "Keep this passkey", on the passkey's own row while its removal waits, signed in with that passkey. */
  const keepFlow: HomePasskeyKeep | null = deps.keep
    ? startHomePasskeyKeep({
        ...deps.keep,
        win: deps.win,
        d,
        signer: deps.signer,
        isGesture,
        track: deps.track,
        date: removalDate,
        showAgain: () => deps.track(load()),
        changed: () => render(),
      })
    : null;

  /**
   * D1042: "Remove this passkey", on the passkey's row of a wallet made with one, for a Google sign-in that already
   * opens it, and (D1046) for an email sign-in that does. The fresh read the flow asks for is the section's own (both
   * providers must agree).
   */
  const removeFlow: HomePasskeyRemove | null = deps.remove
    ? startHomePasskeyRemove({
        ...deps.remove,
        signingIn: () => deps.remove?.signingIn() === true || busyStage(flow?.stage),
        win: deps.win,
        d,
        signer: deps.signer,
        near: deps.near,
        isGesture,
        track: deps.track,
        date: removalDate,
        read: async (scopeId): Promise<RemoveRead> => {
          const who = deps.session();
          if (!who) return { ok: false, code: 'home_signed_out' };
          const answer = await readViews(scopeId, who).catch(() => SIGN_INS_UNREADABLE);
          if (typeof answer === 'string') return { ok: false, code: answer };
          if (answer.state !== 'list') return { ok: false, code: 'sign_ins_changed' };
          const first = answer.rows.find((r) => r.role === 'first');
          const gone = answer.passkeyRemoved;
          return {
            ok: true,
            rootKey: answer.rootKey,
            epoch: answer.epoch,
            viewerKey: answer.viewer.key,
            viewerActive: answer.viewer.role === 'member',
            rootPasskey: answer.viewer.rootPasskey === true,
            removal: gone ? { inForce: true, atMs: gone.atMs, waitMs: gone.waitMs } : first?.stops ? { inForce: false, atMs: first.stops.atMs, waitMs: first.stops.waitMs, requestedAtMs: first.stops.requestedAtMs, byViewer: first.askedByYou === true } : null,
          };
        },
        showAgain: () => deps.track(load()),
        changed: () => render(),
      })
    : null;

  /**
   * Whether Home offers "Remove this passkey" on `row` (D1042): the passkey a wallet was made with, no removal waiting,
   * viewed by a Google sign-in that already opens the wallet (an added sign-in that is active), in a wallet on the
   * shared Google client, or (D1046) by an email sign-in that does, in a wallet whose scope lists an email client and
   * an env with the issuer's Home route, against a contract that has removals (`retireDelayMs` read on both providers). While the
   * flow is on this wallet its step or result stays on the row, whatever was read since.
   */
  const removeHere = (entry: Entry, viewer: SignInViewer, row: SignInRow): boolean =>
    removeFlow !== null &&
    scope !== null &&
    row.passkey === true &&
    row.role === 'first' &&
    !row.you &&
    ((removeFlow.stage !== null && removeFlow.scopeId === scope.scopeId) ||
      (row.stops === undefined &&
        viewer.role === 'member' &&
        entry.retireDelayMs !== null &&
        ((entry.who.provider === 'google' && viewer.kind === 'google' && removeFlow.clientFor(scope) !== null) ||
          // D1046: an email sign-in that opens the wallet, where the scope lists its own email client.
          (entry.who.provider === 'email' && viewer.kind === 'email' && removeFlow.emailFor(scope)))));

  /**
   * Whether Home offers its own "Cancel this link" on `row` (D902): a waiting email or Google account the viewer may
   * cancel (`cancel_at_sign_in`: an active sign-in of the wallet, not the waiting one), viewed by a Google sign-in, in a
   * wallet on the shared Google client.
   */
  const cancelHere = (entry: Entry, viewer: SignInViewer, row: SignInRow, pointer: SignInPointer | null): boolean =>
    flow !== null &&
    scope !== null &&
    pointer?.kind === 'cancel_at_sign_in' &&
    entry.who.provider === 'google' &&
    viewer.kind === 'google' &&
    (row.kind === 'email' || row.kind === 'google') &&
    flow.clientFor(scope) !== null;
  /** The rows on screen: those not cancelled here, and the one whose result is still shown. */
  const shownRows = (entry: Entry, rows: readonly SignInRow[]): SignInRow[] =>
    rows.filter((r) => !entry.gone.has(r.key) || (flow?.stage !== null && flow?.scopeId === scope?.scopeId && flow?.rowKey === r.key));

  const button = (label: string, id: string, onClick: () => void, o: { disabled?: boolean } = {}): HTMLButtonElement => {
    const b = d.h('button', { class: `${BTN.secondary}`, attrs: { type: 'button', id } }, label);
    if (o.disabled) b.setAttribute('disabled', '');
    b.addEventListener('click', (e) => {
      if (isGesture(e)) onClick();
    });
    return b;
  };
  const focus = (id: string): void => {
    try {
      deps.win.document.getElementById(id)?.focus();
    } catch {
      // Focus is a convenience.
    }
  };

  /** One provider's list, or why there is none. */
  async function readOne(read: (method: string, args: unknown) => Promise<unknown>, scopeId: string, who: HomeSignInsWho): Promise<SignInModel | 'unreachable' | 'disputed'> {
    const args = { scope_id: scopeId, provider: who.provider, sub: who.sub };
    let raw: [unknown, unknown];
    try {
      raw = await Promise.all([read('get_identity', args), read('get_account', args)]);
    } catch {
      return 'unreachable';
    }
    try {
      return signInModel(scopeId, who, parseIdentityView(raw[0]), parseAccountView(raw[1]));
    } catch {
      return 'disputed';
    }
  }

  /** The list both providers agree on, or the failed read's code. Every answer is in before the verdict. */
  async function readViews(scopeId: string, who: HomeSignInsWho): Promise<SignInModel | typeof SIGN_INS_UNREADABLE | typeof SIGN_INS_DISPUTED> {
    const views = deps.near.independent(deps.signer);
    if (!views) return SIGN_INS_UNREADABLE;
    const both = Promise.all([readOne(views.primary, scopeId, who), readOne(views.second, scopeId, who)]);
    const got = await Promise.race([both, sleep(SIGN_INS_READ_LIMIT_MS).then(() => null)]);
    if (got === null) return SIGN_INS_UNREADABLE;
    const [a, b] = got;
    if (a === 'disputed' || b === 'disputed') return SIGN_INS_DISPUTED;
    if (a === 'unreachable' || b === 'unreachable') return SIGN_INS_UNREADABLE;
    return JSON.stringify(a) === JSON.stringify(b) ? a : SIGN_INS_DISPUTED;
  }

  /** `get_config.retire_delay_ms` as both providers give it (the same whole, positive number), else null. */
  async function readRetireDelay(): Promise<number | null> {
    const views = deps.near.independent(deps.signer);
    if (!views) return null;
    const one = async (read: (method: string, args: unknown) => Promise<unknown>): Promise<number | null> => {
      try {
        const config = await read('get_config', {});
        const v = isObj(config) ? config.retire_delay_ms : undefined;
        return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null;
      } catch {
        return null;
      }
    };
    const got = await Promise.race([Promise.all([one(views.primary), one(views.second)]), sleep(SIGN_INS_READ_LIMIT_MS).then(() => null)]);
    return got !== null && got[0] !== null && got[0] === got[1] ? got[0] : null;
  }

  async function load(): Promise<void> {
    if (state === 'loading' || !scope) return;
    const at = epoch;
    const scopeId = scope.scopeId;
    const who = deps.session();
    errorCode = null;
    problemText = null;
    if (!who) {
      const p = plainProblem('home_signed_out');
      errorCode = p.code;
      problemText = p.text;
      state = cache.has(scopeId) ? 'ready' : 'failed';
      render();
      return;
    }
    state = 'loading';
    render();
    reads += 1;
    let answer: SignInModel | string;
    try {
      answer = await readViews(scopeId, who);
    } catch {
      answer = SIGN_INS_UNREADABLE;
    }
    if (at !== epoch || scope?.scopeId !== scopeId) return;
    const model = typeof answer === 'string' ? null : answer;
    // D1042: the contract's wait, only for a list that could offer "Remove this passkey" (a Google sign-in that opens
    // a wallet made with a passkey, none waiting). A read that fails only leaves the button out.
    let retireDelayMs: number | null = null;
    if (model?.state === 'list' && removeFlow && (who.provider === 'google' || (who.provider === 'email' && removeFlow.emailFor(scope))) && model.viewer.rootPasskey && !model.viewer.rootRemoved && model.viewer.role === 'member' && !model.rows.some((r) => r.stops)) {
      retireDelayMs = await readRetireDelay().catch(() => null);
      if (at !== epoch || scope?.scopeId !== scopeId) return;
    }
    if (model) {
      cache.set(scopeId, { who, model, gone: new Set(), retireDelayMs });
      state = 'ready';
    } else {
      // A failed read is never kept: the next press reads again.
      cache.delete(scopeId);
      state = 'failed';
      errorCode = answer as string;
      problemText = SIGN_IN_TEXT.failed;
    }
    render();
    focus(model ? 'home-sign-ins-title' : 'home-sign-ins-problem');
  }

  function rowView(entry: Entry, row: SignInRow, viewer: SignInViewer, i: number): HTMLElement {
    const address = row.you && row.kind === 'email' && entry.who.address ? (deps.ended() ? maskedAddress(entry.who.address) : entry.who.address) : null;
    const nameId = `home-sign-in-name-${i}`;
    const pointer = pointerFor(viewer, row, deps.now());
    const how = pointer ? pointerText(pointer, row) : null;
    const target = cancelTarget(scope);
    // D902: Home's own cancel. While its flow is on this row, the row's box is the flow's step; a row cancelled here
    // shows only its name and the result until Close.
    const here = cancelHere(entry, viewer, row, pointer);
    const step = here && scope ? (flow?.panel(scope.scopeId, row.key, i) ?? null) : null;
    if (entry.gone.has(row.key)) {
      return d.h(
        'li',
        { class: 'home-device home-sign-in jp-card', attrs: { 'data-kind': row.kind, 'data-role': 'cancelled', 'data-you': 'false' } },
        d.h('div', { class: 'jp-setting home-setting' }, d.h('span', { class: 'home-setting-text' }, d.h('p', { class: 'home-device-name' }, icon(d, row.kind === 'email' ? 'mail' : 'google', 'home-sign-in-ic'), d.h('strong', { attrs: { id: nameId } }, rowName(row, null))))),
        step,
      );
    }
    const busy = busyStage(flow?.stage) || busyStage(removeFlow?.stage);
    const offer =
      here && !step && scope
        ? alert(
            d,
            'warning',
            { tag: 'div', class: 'home-sign-in-how home-sign-in-risk' },
            ...cancelOffer(
              d,
              row.kind as 'email' | 'google',
              i,
              (e) => {
                if (isGesture(e) && scope) flow?.ask(scope, { key: row.key, kind: row.kind as 'email' | 'google' });
              },
              busy,
            ),
          )
        : null;
    const name = address ? addressText(d, address, 'strong', nameId) : d.h('strong', { attrs: { id: nameId } }, rowName(row, null));
    // Piece 6-6: the passkey's own row while its removal waits, Home signed in with it: "Keep this passkey".
    const keep =
      keepFlow && scope && entry.who.provider === 'passkey' && entry.model.state === 'list' && row.you && row.passkey && row.stops
        ? keepFlow.panel({ scopeId: scope.scopeId, key: row.key, epoch: entry.model.epoch, stops: row.stops }, i, deps.ended() || flow?.stage === 'signing_in' || flow?.stage === 'working')
        : null;
    // D1042: the passkey's row of a wallet made with one, viewed by a Google sign-in that opens it: "Remove this passkey".
    const remove = removeFlow && scope && removeHere(entry, viewer, row) ? removeFlow.panel(scope, entry.retireDelayMs ?? 0, i, deps.ended() || busyStage(flow?.stage)) : null;
    const badges: Child[] = [
      row.you ? d.h('span', { class: 'jp-badge jp-badge-success home-sign-in-you' }, SIGN_IN_TEXT.youBadge) : null,
      row.role === 'waiting' ? d.h('span', { class: 'jp-badge jp-badge-warning home-sign-in-waiting' }, SIGN_IN_TEXT.waitingBadge) : null,
    ];
    return d.h(
      'li',
      { class: 'home-device home-sign-in jp-card', attrs: { 'data-kind': row.kind, 'data-role': row.role, 'data-you': row.you ? 'true' : 'false' } },
      d.h(
        'div',
        { class: 'jp-setting home-setting' },
        d.h(
          'span',
          { class: 'home-setting-text' },
          d.h('p', { class: 'home-device-name' }, icon(d, row.kind === 'email' ? 'mail' : row.kind === 'google' ? 'google' : 'key', 'home-sign-in-ic'), name),
          badges.some(Boolean) ? d.h('p', { class: 'home-sign-in-badges' }, ...badges) : null,
          ...rowFacts(row).map((t) => d.h('p', { class: 'home-sign-in-fact' }, t)),
          how && !how.risk ? d.h('div', { class: 'home-sign-in-how' }, ...how.lines.map((t, j) => d.h('p', { class: j === 0 ? '' : 'muted' }, t))) : null,
        ),
      ),
      step ?? offer ?? (how && how.risk ? alert(d, 'warning', { tag: 'div', class: 'home-sign-in-how home-sign-in-risk' }, ...(pointer?.kind === 'cancel_at_sign_in' && target ? openToCancel(target, i) : how.lines.map((t) => d.h('p', {}, t)))) : null),
      keep,
      remove,
    );
  }

  /**
   * D898 option A: "Don’t recognise it?", a small outlined link that opens the app's web address in a new tab (no
   * opener, no referrer, nothing added to the address), where it goes as text, and what to do there.
   */
  function openToCancel(target: { app: HomeApp; origin: string }, i: number): Child[] {
    const whereId = `home-sign-in-open-where-${i}`;
    const link = d.h(
      'a',
      {
        class: `${BTN.secondary} jp-btn-sm home-sign-in-open`,
        attrs: { id: `home-sign-in-open-${i}`, href: target.origin, target: '_blank', rel: 'noopener noreferrer', 'aria-describedby': whereId },
      },
      `${SIGN_IN_TEXT.cancelOpenButtonStart}${target.app.name}${SIGN_IN_TEXT.cancelOpenButtonEnd}`,
      d.h('span', { class: 'sr-only' }, SIGN_IN_TEXT.cancelOpenNewTab),
      icon(d, 'ext'),
    );
    return [
      d.h('p', {}, SIGN_IN_TEXT.cancelOpenLead),
      d.h('p', { class: 'home-sign-in-open-row' }, link),
      d.h('p', { class: 'home-sign-in-open-where', attrs: { id: whereId } }, SIGN_IN_TEXT.cancelOpenWhere, originText(d, target.origin), SIGN_IN_TEXT.cancelOpenWhereEnd),
      d.h('p', {}, SIGN_IN_TEXT.cancelOpenSteps),
      (scope?.apps.length ?? 0) > 1 ? d.h('p', {}, SIGN_IN_TEXT.cancelOpenShared) : null,
    ];
  }

  function body(): Child[] {
    const entry = scope ? cache.get(scope.scopeId) : undefined;
    const problem = problemText
      ? alert(d, 'warning', { tag: 'div', class: 'home-problem', attrs: { role: 'alert', id: 'home-sign-ins-problem', tabindex: '-1' } }, d.h('p', {}, problemText), errorCode ? d.h('p', { class: 'code muted' }, supportCode(errorCode)) : null)
      : null;
    if (state === 'closed') return [d.h('div', { class: 'actions start' }, button(SIGN_IN_TEXT.show, 'home-sign-ins-show', () => deps.track(load())))];
    if (state === 'loading') return [d.h('p', { class: 'muted', attrs: { role: 'status' } }, SIGN_IN_TEXT.loading)];
    if (state === 'failed' || !entry) return [problem, d.h('div', { class: 'actions start' }, button(SIGN_IN_TEXT.retry, 'home-sign-ins-retry', () => deps.track(load())))];
    const out: Child[] = [problem];
    if (entry.model.state === 'no_wallet') out.push(d.h('p', { class: 'muted', attrs: { id: 'home-sign-ins-none' } }, SIGN_IN_TEXT.noWallet));
    else if (entry.model.state === 'removed') {
      // Piece 6-6: the passkey Home is signed in with was removed from this wallet: the day (D1017, D1023), and the
      // decided "move your money" line under it. None of the wallet's sign-ins is shown to it.
      out.push(d.h('p', { class: 'home-sign-in-fact', attrs: { id: 'home-sign-ins-passkey-removed' } }, icon(d, 'key', 'home-sign-in-ic'), `${SIGN_IN_TEXT.passkeyRemovedStart}${removalDate(entry.model.atMs, entry.model.waitMs)}`));
      out.push(alert(d, 'warning', { tag: 'p', class: 'home-sign-in-risk', attrs: { id: 'home-sign-ins-passkey-removed-money' } }, SIGN_IN_TEXT.passkeyRemovedMoney));
    } else {
      const { viewer } = entry.model;
      const rows = shownRows(entry, entry.model.rows);
      const live = rows.filter((r) => !entry.gone.has(r.key));
      if (live.length > 1) out.push(d.h('p', { attrs: { id: 'home-sign-ins-shared' } }, SIGN_IN_TEXT.shared));
      out.push(d.h('ul', { class: 'home-device-list home-sign-in-list', attrs: { id: 'home-sign-ins-list' } }, ...rows.map((r, i) => rowView(entry, r, viewer, i))));
      // Layout v7 (D1017): the passkey this wallet was made with has no row once removed; one line says so, with the day,
      // and under it the decided "move your money" line as a warning (D1023).
      const removed = entry.model.passkeyRemoved;
      if (removed !== undefined) {
        out.push(d.h('p', { class: 'home-sign-in-fact', attrs: { id: 'home-sign-ins-passkey-removed' } }, icon(d, 'key', 'home-sign-in-ic'), `${SIGN_IN_TEXT.passkeyRemovedStart}${removalDate(removed.atMs, removed.waitMs)}`));
        out.push(alert(d, 'warning', { tag: 'p', class: 'home-sign-in-risk', attrs: { id: 'home-sign-ins-passkey-removed-money' } }, SIGN_IN_TEXT.passkeyRemovedMoney));
      }
      // Said once, where any line sends the user to the app's sign-in: the app shows it only to someone signed out. A row
      // Home cancels itself (D902) sends nobody there.
      const here = (r: SignInRow): boolean => cancelHere(entry, viewer, r, pointerFor(viewer, r, deps.now()));
      if (live.some((r) => !here(r) && pointerSignsIn(pointerFor(viewer, r, deps.now())))) out.push(d.h('p', { attrs: { id: 'home-sign-ins-sign-out-first' } }, SIGN_IN_TEXT.signOutFirst));
      // Where "Remove this passkey" is offered (D1042) neither read-only sentence is true ("can't cancel or remove", "can't
      // remove a sign-in yet") and no other was chosen: the sentence is left out, the privacy line kept.
      const removes = live.some((r) => removeHere(entry, viewer, r));
      out.push(d.h('p', { class: 'muted', attrs: { id: 'home-sign-ins-read-only' } }, removes ? null : live.some(here) ? SIGN_IN_TEXT.readOnlyCancel : SIGN_IN_TEXT.readOnly, removes ? null : ' ', rows.length > 1 ? SIGN_IN_TEXT.privacy : null));
    }
    out.push(d.h('div', { class: 'actions start' }, button(SIGN_IN_TEXT.again, 'home-sign-ins-again', () => deps.track(load()))));
    return out;
  }

  /**
   * The section's one line (D897): once the ways to sign in are read (in this sign-in), how many open the wallet and how
   * many wait; before that, what the section is about.
   */
  function summary(): Child[] {
    const entry = scope && state === 'ready' ? cache.get(scope.scopeId) : undefined;
    if (!entry || entry.model.state !== 'list') return [scope?.mine === false ? SIGN_IN_TEXT.introApp : SIGN_IN_TEXT.intro];
    const rows = entry.model.rows.filter((r) => !entry.gone.has(r.key));
    const out = signInSummary(rows.filter((r) => r.role !== 'waiting').length, rows.filter((r) => r.role === 'waiting').length);
    return out.waiting ? [out.line, ' ', d.h('span', { class: 'home-set-attn', attrs: { id: 'home-sign-ins-waiting-line' } }, icon(d, 'warn'), out.waiting)] : [out.line];
  }

  function render(): void {
    root.replaceChildren();
    for (const c of [d.h('h2', { attrs: { id: 'home-sign-ins-title', tabindex: '-1' } }, HOME_SIGN_INS_TITLE), d.h('p', { class: 'home-set-summary', attrs: { id: 'home-sign-ins-summary', ...(state === 'ready' && scope && cache.get(scope.scopeId)?.model.state === 'list' ? { 'data-read': '' } : {}) } }, ...summary()), ...body()]) {
      if (c !== null && c !== undefined && c !== false) root.append(typeof c === 'string' ? deps.win.document.createTextNode(c) : c);
    }
  }

  render();

  return {
    get state() {
      return state;
    },
    get reads() {
      return reads;
    },
    get errorCode() {
      return errorCode;
    },
    appView(next) {
      if (scope?.scopeId !== next.scopeId) {
        // Another app: shown from memory when read earlier in this sign-in, else closed until asked.
        state = cache.has(next.scopeId) ? 'ready' : 'closed';
        errorCode = null;
        problemText = null;
      }
      scope = next;
      render();
      return root;
    },
    leaveApp() {
      flow?.leave();
      keepFlow?.leave();
      removeFlow?.leave();
      scope = null;
      if (state === 'loading') state = 'closed';
      epoch += 1;
    },
    sessionEnded() {
      render();
    },
    onMessage(e) {
      return (flow?.onMessage(e) ?? false) || (removeFlow?.onMessage(e) ?? false);
    },
    get cancelStage() {
      return flow?.stage ?? null;
    },
    get keepStage() {
      return keepFlow?.stage ?? null;
    },
    get removeStage() {
      return removeFlow?.stage ?? null;
    },
    get removeOutcome() {
      return removeFlow?.outcome?.kind ?? null;
    },
    reset() {
      flow?.drop();
      keepFlow?.drop();
      removeFlow?.drop();
      epoch += 1;
      cache.clear();
      scope = null;
      state = 'closed';
      errorCode = null;
      problemText = null;
      render();
    },
  };
}
