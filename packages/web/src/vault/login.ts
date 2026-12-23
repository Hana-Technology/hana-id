// A pending login, vault side (docs/batch-b-spec.md "Login" steps 2 and 7–10, "Failure handling"; email login and
// linking: docs/email-login-spec.md "The four cases", build plan batches 7, 8a and 8b).
//
//  2. The vault makes a non-extractable Ed25519 session key, salt, expiresAtMs (server-corrected clock), keyIndex 0,
//     maxUses (1 for 'session', 2 for 'none'), the A.2 nonce over the pinned SIGNER and the inlined scopeId, relayKey,
//     relayReadKey and relayId = b64url(sha256(relayReadKey)). In a login that offers email it adds `followKey`, the
//     follow-up channel's key (core links.ts `followSlot`): after the token, the vault and the popup talk through
//     write-once relay slots, end-to-end encrypted under relayKey (google-match's screens, link banners).
//  3. It answers one hana:auth-hello from authOrigin whose source is the right window for the opener mode (partner:
//     `source.opener === window.parent`; vault: the window its launcher opened) with hana:auth-params.
//  7. It long-polls the relay with the read key, decrypts the slot with relayKey, and checks the token: Google's (RS256
//     against Google's JWKS, iss, aud, nonce, exp/iat on the corrected clock, the claim allow-list, sub) or the email
//     issuer's (JWS JSON against the on-chain email keys and signer policy, the pinned `iss`, `email:<scopeId>`, the
//     nonce; and `scope_for_client("email", aud)` is the scope).
//     With email on (batch 8b), a Google token goes to the issuer's google-match first, before any chain call, with
//     Google's access token (the popup's second, silent `email` request, or one request: auth/google.ts), never the
//     address: the issuer reads it from Google, answers the case, and mints an `auto_link` token when the case allows
//     it. The four cases (spec "The four cases"; D119, D122):
//       - A, Google-hosted: the token comes at once; the login links silently (no screen; a banner after);
//       - A, not hosted: the popup shows "Link and continue" (a code to a…@domain, then the `auto_link` token) or
//         "Sign in with email" (an email login to that wallet); A that can't link: "Sign in with email" only;
//       - B: only after this popup's own email step (D139): the popup relays `caseB {linkTicket, emailSub}` with Google's
//         token, google-match mints the token, and the vault requires its `sub` to be that `emailSub`;
//       - C and every other answer: a plain Google login. No Google wallet is ever opened on a match (no case D).
//     google-match unreachable, or no access token: a Google identity that has no wallet and no account is refused
//     (`api_unavailable`, `email_match_unavailable`): it might be case A, and a plain login would open a second wallet
//     (D122, D255); one that has a wallet or an account logs in as usual.
//     Under token_first (auth/google.ts GOOGLE_EMAIL_FLOW, D270) an app without email login, in an env with an email
//     issuer, gets the follow-up key too (`emailRecord`): the popup's one Google screen asks for the email, and the
//     vault sends the access token to the issuer's google-record (D269: the user directory only, no match) once the
//     login has succeeded (step 10), in the background and best effort: its failure or slowness never touches the
//     login, and a refused or cancelled login is never recorded. If the popup couldn't check the access token with
//     tokeninfo, it relays a plain openid login (no `access: 'follow'`) and nothing is recorded.
//  8. The path (batch 7): `{scope}#{provider}#{sub}#{keyIndex}` of the identity `get_identity` on the vault's own RPC
//     names: the identity itself when it is "own", its account root when it is an active member; a pending member is
//     refused (`link_pending`, with when it activates). With a link token (D133) the vault reads both identities and
//     their accounts, judges what the contract will do (core links.ts `judgeAutoLink`), verifies the link token's
//     signatures on chain with exactly the `auto_link` nonce that judgement gives (join, joiner, target root, epoch,
//     the issuer's mode), refuses on any mismatch, and fixes the account root's path. An unlinked Google identity's
//     path is batch B's byte for byte (golden tests). Before the chain step it has also checked the inlined scopeId
//     against the on-chain registry (Q7).
//  9. It runs POST /v1/login and, on failure, recovers exactly as the "Failure handling" table says, re-syncing from
//     NEAR directly (never from the API). With a link the session key signs the linked CKD payload, and the recovery
//     is D137's: a session meant to carry a link is never derived on with the plain payload; on `Session key already
//     in use` or any failure after publishing, the vault revokes that session and the user signs in again (D257).
//     A `503 issuer_key_pending` is retried once after the API's `retryAfterS`, with `loginProgress: key_pending`.
// 10. It decrypts the CKD with the pairing check against the pinned key for ckdAppId(SIGNER, path), extracts PRK
//     (zeroing S) and derives the addresses. A pairing failure re-reads the session and the identity once: a link that
//     activated between the vault's read and the transaction moves the path to the root's (spec "Sessions").
//  D347. From the hello on, the vault watches the popup's window (`closed`, every 250 ms). A close while the login
//     waits on the popup (its first slot, a screen's answer) ends it with `login_cancelled` (`data.reason:
//     'popup_closed'`) after a 1 s grace (an answer written just before the window closed itself still wins); a close
//     while the vault works alone (google-match, the chain) lets the login finish, and any later wait on the popup ends
//     at once. The popup announces each navigation to Google (`hana:auth-progress` `google`), its return to the
//     callback with its opener (`back`) and closing itself after a relay (`relayed`); the vault acks each signal it
//     takes (`hana:auth-progress-ack`, D400), and the popup navigates or closes only after the ack (or a 150 ms wait),
//     since Chromium nulls the source of a message posted in the navigation's own task. An IdP that enforces COOP would switch the popup's browsing context group, which the handle
//     can't tell from a close: a `closed` within 8 s of a `google` announcement may be that switch, so the watch stops
//     and gives the popup 90 s to answer (D398). An answer in time shows the window was open: the login goes on, with
//     no watch for the rest of it (the 5-minute limit, and the post-cancel screen's own close report, D341, remain).
//     No answer in time is taken as the close it most likely was: `login_cancelled` (`popup_closed`) as above.
// 11. With the follow-up channel, the vault's last word to the popup: `done` (close, or link banners first: a pending
//     method with Cancel, a method this login added, recent ones, and for the root older ones too, D875, from
//     `get_account`), or `stop` with the error.
//     A banner's Cancel or Remove is a fresh sign-in of this login's method over a `link_change` nonce, relayed as
//     `cancel_link` / `unlink_identity` (POST /v1/link/cancel, /unlink).
//
// SECURITY: the session key never leaves the vault (non-extractable); relayKey and followKey go only to the
// authenticated login popup on authOrigin; relayReadKey never leaves the vault; tokens, Google's access token, S and
// the BLS scalar `a` live only in this module's scope. Nothing is logged.
import {
  ApiError,
  parseAccountView,
  apiRequestIdOf,
  type AppConfig,
  type Bytes,
  logoUrlOn,
  type OtherApps,
  type CkdCheckAhead,
  type CkdResult,
  type EmailChainKey,
  type EmailSignerPolicy,
  type FollowNotice,
  type FollowProve,
  type PasskeyChangeProve,
  type AccountView,
  type IdentityRef,
  type IdentityView,
  type Jwk,
  type LinkBanner,
  type LinkSide,
  type LoginBody,
  type LoginMethod,
  type TokenLoginMethod,
  type RelayPayload,
  type RelayPasskeyAnswer,
  type BackupOffer,
  type BackupProves,
  base64UrlDecode,
  type RelayPasskeyPayload,
  type RelayTokenPayload,
  isRelayPasskey,
  isRelayRemoval,
  isRelayToken,
  type PasskeyRemovalAction,
  type PasskeyRemovalOutcome,
  type RetirementView,
  EMAIL_NOT_PROVED,
  GOOGLE_NOT_PROVED,
  passkeyRemovalFailure,
  type SessionKey,
  type SessionView,
  EMAIL_PROVIDER,
  JOIN_SESSION_IDENTITY,
  PATH_PROVIDERS,
  ViewShapeError,
  ckdAppId,
  ckdCheckAhead,
  decryptCkd,
  decryptRelayPayload,
  encryptRelayValue,
  followSlot,
  passkeySwitchLeg,
  FOLLOW_SLOTS,
  PLAIN_FOLLOW_SLOTS,
  fromHex,
  identityKey,
  identityKeyHex,
  isJsonFormToken,
  isRecentLink,
  isServerTimings,
  judgeAutoLink,
  linkAccountNonce,
  linkChangeNonce,
  linkNewNonce,
  signupBackupNonceFor,
  newAppKey,
  newSessionKey,
  pathIdentity,
  peekEmailTokenSub,
  randomBytes,
  relayIdFor,
  sessionHashOf,
  sessionNonce,
  sha256,
  signCreate,
  signDerive,
  signDeriveLinked,
  signRevoke,
  signSessionMessage,
  supportIdFrom,
  toHex,
  utf8,
  verifyEmailIdToken,
  verifyGoogleIdToken,
  zero,
  type FrameSite,
} from '@hana-id/core';
import { type WalletAddresses, deriveWalletAddresses, extractPrk } from '@hana-id/core/derivation';
import { PASSKEY_PROOF_TTL_MS, passkeyCkdPayload, passkeySessionNonce } from '@hana-id/core/passkey';
import type { HanaEnv } from '../hana-env.ts';
import type { VaultApi } from './api.ts';
import { EarlyDisplay, type EarlyPagePort, type EarlyWrite, fillWriteHoles } from './early-addresses.ts';
import { type Persistence, SESSION_TTL_CAP_MS, type VaultConfig } from './config.ts';
import { API_FAILED_MESSAGE, VaultError, apiErrorToVault, sessionKeyError } from './errors.ts';
import { type GoogleMatch, type IssuerApi, MatchBusy, type MatchRequest } from './issuer.ts';
import { GOOGLE_CANCELLED_RELAY_ERROR, GOOGLE_EMAIL_FLOW, type GoogleEmailFlow } from '../auth/google.ts';
import { type NearView, ckdResultOf } from './near.ts';
import { readServedOtherApps, windowOtherApps } from './other-apps.ts';
import { type IndependentViews, PathCheckError, type ViewRead, confirmPath, retryAfterPause } from '../path-check.ts';
import { sharedViews } from './early-check.ts';
import { type EarlyObserver, type EarlyOutcome, type EarlyWritePlan, type EarlyPage, type EarlySignin, type HeldAnswer, earlyStop, signedLookup, startEarlySignin } from './early-signin.ts';
import { HELD_CANDIDATES_MAX, HeldLookup } from './early-held.ts';
import { type EarlyLookupTiming, earlyCloseOn, earlySwitches, lateMatchOn, oneWalletOn } from './early-wire.ts';
import { type LinkSend, type LinkStop, NEW_WALLET_MARKS, NewWalletRefused, OTHER_LEGS_MAX, OtherSignIn, REFUSED_ROUNDS_MAX, type Refusal, WALLET_CHECK_WAIT_MS, refusalOf, sendLink, walletCheckUnavailable } from './one-wallet.ts';
import { type AccountRead, type MemberWhy, type MemberWord, type StandingRead, type StandingWhy, isPlainGoogleAnswer, judgeMember, judgeMemberIdentity, judgeStanding, memberLinkId } from './standing.ts';
import { CARD_TEXT, SESSION_CUT_OFF_REASON } from './signin-card.ts';
import {
  PASSKEY_NOTICES_MAX,
  PASSKEY_PROVIDER,
  PASSKEY_REMOVAL_MARGIN_MS,
  type PasskeyCheckInput,
  type PasskeyOutcome,
  type PasskeyRefused,
  type PasskeySignIn,
  type BackupRemovalOffer,
  type RemovalOffer,
  type SettingsRead,
  backupRemovalOffer,
  checkPasskeyAnswer,
  passkeyCandidateProofs,
  checkRemovalAnswer,
  passkeyOffered,
  passkeyWalletsOpen,
  readBackupAccount,
  readPasskeyAccount,
  readPasskeyIdentity,
  removalNonce,
  removalOffer,
  startSettingsRead,
} from './passkey.ts';
import { type Clock, type Timers, type WindowMessageEvent, type WindowRef, realTimers, sleep } from './runtime.ts';

/** The pending login ends after this long without finishing (`login_timeout`, stage 'pending'). */
export const LOGIN_PENDING_MS = 5 * 60_000;

/** D982 piece 4a: after a refused sign-in's revocation failed, it is tried once more this much later. */
export const EARLY_REVOKE_RETRY_MS = 2_000;

/**
 * D982 piece 8: how long a refused sign-in waits for its revocation (each try) before it gives the try up (its request
 * aborted) and answers `wallet_check_failed`. Bounded because `get_session` alone can take NEAR's timeout per endpoint.
 */
export const EARLY_REVOKE_WAIT_MS = 6_000;

/** The login popup's D347 signals (`hana:auth-progress`), and D990's `left`. */
export type PopupSignal = 'google' | 'email_code' | 'passkey' | 'relayed' | 'back' | 'left';

/**
 * D990: the notice slots the `leave` notice keeps free, itself included: the vault's last word and the one notice a
 * banner's action may still need (the afterword) always fit after it.
 */
export const LEAVE_RESERVE = 3;

/**
 * D990: how long the `leave` notice waits for the wallet's banners read beside the sign-in. Past it (or on a failed
 * read) the slot is filled with `early_discard` and the window stays, as before D990: a slow read never holds the
 * window's later notices, and a link banner (a security notice) is never dropped for want of an answer.
 */
export const LEAVE_BANNERS_WAIT_MS = 1_500;
/**
 * D990 (2026-12-09, PR 277's review): a timer of that wait that fires this much late ran on a busy page, where the
 * banners' answer may be waiting in the same queue: one more task is yielded before the slot is settled, so an answer
 * already there wins. The window still never leaves without the banners' answer.
 */
export const LEAVE_TIMER_LATE_MS = 100;
/** D990: the mark set when the `leave` slot was settled without the banners' answer (how often is measured with it). */
export const LEAVE_TIMED_OUT_MARK = 'hana-early:leave-timed-out';

/**
 * Runs `fn` in one more task, without a timer: a page in the background clamps even a 0 ms timer to a second or more,
 * a message on a MessageChannel is not clamped. Where there is no MessageChannel, a 0 ms timer.
 */
export function yieldTask(fn: () => void, timers: Pick<Timers, 'setTimeout'>): void {
  if (typeof MessageChannel !== 'function') {
    timers.setTimeout(fn, 0);
    return;
  }
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    fn();
  };
  channel.port2.postMessage(null);
}

/**
 * D994 cut B: how long after the chain step's requests began the vault computes the left-hand side of the key's
 * pairing check (`PendingLogin.checkAhead`). Not at once: the computation blocks this frame's thread (about 10 ms on a
 * laptop, several times that on a slow phone), and the start of the NEAR wait is when the `leave` notice and the card's
 * early lines are written: 2 s is past the longest wait for the banners (LEAVE_BANNERS_WAIT_MS, 1.5 s), so the block
 * can't land inside it. NEAR and the MPC take seconds more; a key that arrives sooner finds nothing made ahead and
 * decryptCkd computes it, as before.
 */
export const CHECK_AHEAD_AFTER_MS = 2_000;

/**
 * D995 (sign-in step 4): how long past the read of slot 1 (the access token) a Google sign-in of an app with email
 * login still waits for both NEAR providers' answer about the identity (`standing.ts`). Past it, google-match is
 * awaited exactly as before D995, so a slow provider costs a first-time user at most this, once. Never extended.
 */
export const STANDING_GRACE_MS = 300;

/**
 * D995 (the bounded hold, built after PR 279's re-check): how long a sign-in that went ahead of its email match holds
 * its finished result for a match that has still not answered when the wallet is ready, in an app that asks for the
 * address on request (`identityEmail: 'on_request'`). Normally the match answered seconds before the key and nothing
 * is held. A match still running then has outlasted the whole chain step (a 429 or 503 being retried, a slow answer
 * from Google, slot 1 late in the fallback flow), and without the hold a page that reloads or leaves the moment
 * `login()` resolves would end it: the session would have no sealed address until the next sign-in. 2.5 s is one more
 * match round trip (2.4 s median on sandbox-dev, 2026-12-08): enough for the first retry after a busy answer
 * (`MATCH_RETRY_FIRST_MS` plus a fast answer) or a match that started late to finish, and still less than the wait
 * before D995, which was the whole match before the chain step began. Past it the sign-in resolves and the address is
 * attached if it comes (`lateMatch`). Never extended; ends at once with the sign-in (a cancel, a sign-out, a newer
 * sign-in, the sign-in's own deadline).
 */
export const ADDRESS_HOLD_MS = 2_500;

/**
 * D995: the vault frame's performance marks for sign-in step 4 (names only, never an identity or an address):
 * `asked` when the two providers are asked, `ahead` when the sign-in goes on without waiting for the match, `waited`
 * when it waits as before, `late` when the background match answered, `disagreed` when that answer said to join an
 * email wallet (the issuer logs `late_match_disagrees` then), `held` when a finished sign-in begins to hold its result
 * for a match still unanswered (ADDRESS_HOLD_MS) and `released` when that hold ends: the time between the two is how
 * long it held. (No timing detail for it: the port's timings record has no room for another name, TIMINGS_MAX_KEYS,
 * which released SDKs enforce.)
 */
export const LATE_MATCH_MARKS = Object.freeze({
  asked: 'hana-match:asked',
  ahead: 'hana-match:ahead',
  /** D1043: beside `ahead`, when the sign-in that went ahead is an active member's (standing.ts `judgeMember`). */
  aheadMember: 'hana-match:ahead-member',
  waited: 'hana-match:waited',
  late: 'hana-match:late',
  disagreed: 'hana-match:disagreed',
  held: 'hana-match:held',
  released: 'hana-match:released',
});

/**
 * D1010: why a Google sign-in of an app with email login waited for google-match instead of going ahead (D995), as
 * one more performance mark in the vault frame, set beside `hana-match:waited` (and alone when nothing was asked at
 * all). Fixed names only: no identity, key, address or provider address is in any of them; nothing is logged or
 * sent, and no decision reads them. It is a diagnostic: a sign-in that waits when it was expected to go ahead says
 * which rule stopped it. (A mark, not a timing: the port's timings record has no room for another name.)
 *
 *  - `notPlain`: the relayed answer is not a plain Google sign-in's (a `caseB` proof, an `as`); `oneProvider`: the
 *    env has no second NEAR provider. Nothing was asked. (With staff's switch off there is no mark at all: off is
 *    exactly as before D995.)
 *  - `unreadPrimary` / `unreadSecond`: that provider's `get_identity` failed (unreachable, refused by the browser,
 *    an error answer). `malformed`, `otherIdentity`, `disagree`, `notOwn`, `notOpened`: standing.ts's rules, in its
 *    order. `pinUnknown`: the device's pin could not be read (or not within PIN_READ_TIMEOUT_MS); `pinOtherRoot`: it
 *    names another root (the identity signed in here as a member of another wallet).
 *  - `slow`: no answer by slot 1's read plus STANDING_GRACE_MS; `aborted`: the sign-in ended meanwhile;
 *    `switchedOff`: the rule said go ahead, and staff's switch went off while the providers answered.
 *  - D1043, only for a sign-in whose pin names another root and whose browser remembers a word for it (without one
 *    the mark is `pinOtherRoot`, at once, as before; so it is when both providers say the identity is no active
 *    member): `memberRoot` (a root with no path here, or the link's time unknown or in the future), `memberRetiring` (a
 *    removal of the root, waiting or in force), `accountUnread`, `accountMalformed`, `accountMismatch`,
 *    `accountDisagree` (the two `get_account` answers), `memberWord` (what is remembered is for another link),
 *    `memberNotice` (the remembered word is not the one this link's notice needs), `wordUnwritten` (the rule said go
 *    ahead on a remembered `silent`, and the browser's store could not record that the word was used).
 */
export const LATE_MATCH_WHY_MARKS = Object.freeze({
  notPlain: 'hana-match:why-not-plain',
  oneProvider: 'hana-match:why-one-provider',
  unreadPrimary: 'hana-match:why-unread-primary',
  unreadSecond: 'hana-match:why-unread-second',
  malformed: 'hana-match:why-malformed',
  otherIdentity: 'hana-match:why-other-identity',
  disagree: 'hana-match:why-disagree',
  notOwn: 'hana-match:why-not-own',
  notOpened: 'hana-match:why-not-opened',
  pinUnknown: 'hana-match:why-pin-unknown',
  pinOtherRoot: 'hana-match:why-pin-other-root',
  slow: 'hana-match:why-slow',
  aborted: 'hana-match:why-aborted',
  switchedOff: 'hana-match:why-switched-off',
  memberRoot: 'hana-match:why-member-root',
  memberRetiring: 'hana-match:why-member-retiring',
  accountUnread: 'hana-match:why-account-unread',
  accountMalformed: 'hana-match:why-account-malformed',
  accountMismatch: 'hana-match:why-account-mismatch',
  accountDisagree: 'hana-match:why-account-disagree',
  memberWord: 'hana-match:why-member-word',
  memberNotice: 'hana-match:why-member-notice',
  wordUnwritten: 'hana-match:why-word-unwritten',
});
/** A reason a sign-in waits for the match (a key of LATE_MATCH_WHY_MARKS), or that it may go ahead. */
export type WaitWhy = keyof typeof LATE_MATCH_WHY_MARKS;
type Standing = 'ahead' | WaitWhy;

/** standing.ts's reasons as LATE_MATCH_WHY_MARKS names them (`unread` is split by provider where it is known). */
const WHY_OF: Readonly<Record<Exclude<StandingWhy, 'ahead'>, WaitWhy>> = Object.freeze({
  unread: 'unreadPrimary',
  malformed: 'malformed',
  other_identity: 'otherIdentity',
  disagree: 'disagree',
  not_own: 'notOwn',
  not_opened: 'notOpened',
  pin_unknown: 'pinUnknown',
  pin_other_root: 'pinOtherRoot',
});
/** D1043: `judgeMember`'s reasons as marks. Not an active member with a pin for another root is `pinOtherRoot`, as before. */
const MEMBER_WHY_OF: Readonly<Record<Exclude<MemberWhy, 'ahead'>, WaitWhy>> = Object.freeze({
  unread: 'unreadPrimary',
  malformed: 'malformed',
  other_identity: 'otherIdentity',
  disagree: 'disagree',
  not_member: 'pinOtherRoot',
  member_root: 'memberRoot',
  member_retiring: 'memberRetiring',
  pin_unknown: 'pinUnknown',
  pin_other_root: 'pinOtherRoot',
  account_unread: 'accountUnread',
  account_malformed: 'accountMalformed',
  account_mismatch: 'accountMismatch',
  account_disagree: 'accountDisagree',
  no_word: 'memberWord',
  notice_unknown: 'memberNotice',
});

/** D347: how the vault watches the login popup's window for a close. */
export interface PopupWatch {
  /** How often `closed` is read. */
  pollMs: number;
  /**
   * A `closed` this soon after the popup announced a navigation to Google (and before it said it was back) may be an
   * IdP's COOP switching the popup's browsing context group (the opener's handle then reads closed while the window is
   * open): the watch stops, and the popup has `earlyCloseDeadlineMs` to answer.
   */
  severWindowMs: number;
  /**
   * D398: after such a `closed`, how long the login waits for the popup's answer (a window that was open behind the
   * switch) before taking it for the close it most likely was (`login_cancelled`, `popup_closed`, after `graceMs`).
   */
  earlyCloseDeadlineMs: number;
  /** After a close, how long a wait on the popup may still get the answer the popup wrote just before it closed. */
  graceMs: number;
  /** D990: how long the `leave` notice waits for the wallet's banners (LEAVE_BANNERS_WAIT_MS). */
  leaveBannersWaitMs: number;
  /** D995: how long past slot 1's read a sign-in waits for the two providers' standing answer (STANDING_GRACE_MS). */
  standingGraceMs: number;
  /** D995: how long a finished sign-in holds its result for a background match still unanswered (ADDRESS_HOLD_MS). */
  addressHoldMs: number;
  /** D994 cut B: how long into the chain step the pairing check's left-hand side is computed (CHECK_AHEAD_AFTER_MS). */
  checkAheadAfterMs: number;
}
export const POPUP_WATCH: Readonly<PopupWatch> = Object.freeze({ pollMs: 250, severWindowMs: 8_000, earlyCloseDeadlineMs: 90_000, graceMs: 1_000, leaveBannersWaitMs: LEAVE_BANNERS_WAIT_MS, standingGraceMs: STANDING_GRACE_MS, addressHoldMs: ADDRESS_HOLD_MS, checkAheadAfterMs: CHECK_AHEAD_AFTER_MS });
export const KEY_INDEX = 0;
/** The relay long-poll's wait, in seconds (the API's maximum). */
export const RELAY_WAIT_S = 25;
/** How long an unknown-outcome transaction is polled before the vault re-syncs. */
export const TX_POLL_FOR_MS = 120_000;
export const TX_POLL_EVERY_MS = 2_000;
/** 503 relayer_unavailable without a transaction: wait this long, then re-sync. */
export const RELAYER_UNAVAILABLE_WAIT_MS = 3_000;
/** The API's relay codes for "not executed" (apps/api/src/handlers.ts NOT_EXECUTED): safe to resend once. */
export const NOT_EXECUTED: ReadonlySet<string> = new Set(['method_not_allowed', 'relayer_unconfigured', 'near_unavailable', 'near_rejected', 'relayer_busy']);
/** A resend needs the token and the session expiry to stay valid for at least this long. */
const RESEND_MARGIN_MS = 30_000;
/** The longest wait before the one retry of an `issuer_key_pending` login, whatever `retryAfterS` the API sends. */
export const KEY_PENDING_MAX_WAIT_S = 30;
/** The wait when the API's answer carries no usable `retryAfterS` (the API sends 30). */
export const KEY_PENDING_DEFAULT_WAIT_S = 30;
/** After a login, how long the vault waits for a banner's Cancel or Remove in the popup. */
export const AFTERWORD_MS = 5 * 60_000;
/** An active sign-in method added this recently still gets a full banner at login (spec "Notices"; core relay.ts). */
export { RECENT_LINK_MS } from '@hana-id/core';
/** google-match answered 429 or 503: the longest one wait (its `retry-after`, else a backoff), and all waits together. */
export const MATCH_RETRY_MAX_WAIT_MS = 20_000;
export const MATCH_RETRY_BUDGET_MS = 45_000;
/** The first wait after a 429 or 503 without `retry-after`, doubled each time up to MATCH_RETRY_MAX_WAIT_MS. */
export const MATCH_RETRY_FIRST_MS = 1_000;
/** A login stops retrying google-match this long before its own deadline (LOGIN_PENDING_MS), to finish the chain step. */
const MATCH_DEADLINE_MARGIN_MS = 90_000;
/**
 * How long a login waits for its root pin (IndexedDB). Then, as on a read error, a path that isn't the identity's own
 * is confirmed on both providers (D263: fail closed).
 */
export const PIN_READ_TIMEOUT_MS = 1_000;
/**
 * D980: how long the path reads started beside google-match stay usable once it answered. google-match takes about
 * 1 to 2 s; a slower one (retries, a slow issuer) gets the reads made again after it, as before D980, so an early read
 * never precedes its use by more than this (today's reads also precede the transaction by seconds).
 */
export const EARLY_PATH_MAX_AGE_MS = 5_000;

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
const settledOf = <T>(p: Promise<T>): Promise<Settled<T>> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

/**
 * D980: the path reads a Google sign-in of an app with email login starts beside google-match, after the ID token's
 * local check, from that token's identity (`self`) and the device's D263 pin only. Every promise is settled (never an
 * unhandled rejection). Used only through ownPath, confirmed and memberLinkHow, with every check as before.
 */
interface EarlyPath {
  self: IdentityRef;
  /** perfNow when the reads started. */
  at: number;
  /** `get_identity` of `self` on the vault's RPC (identityOf's read). */
  identity: Promise<Settled<IdentityView>>;
  /**
   * Only when the pin names a root other than `self` and that view names the same root (its key the pin's): confirmPath's
   * four reads (`self` and the root on each provider alone), all answered, for that very view; else null.
   */
  confirm: Promise<{ view: IdentityView; root: IdentityRef; raw: Map<string, unknown> } | null>;
  /** Only when the pin names a root other than `self`: `get_account` of `self` (memberLinkHow's read); else null. */
  account: Promise<Settled<AccountView | null> | null>;
}
/**
 * D995 (sign-in step 4): what a Google sign-in of an app with email login begins when its token arrives
 * (`startAhead`): the two providers' standing answer, and the banners read for the `leave` notice on the identity's
 * own path. Every promise is settled (never an unhandled rejection).
 */
interface Ahead {
  who: Who;
  /** perfNow when it began. */
  at: number;
  /**
   * `'ahead'` only when the sign-in may go ahead without waiting for google-match (standing.ts `judgeStanding`);
   * anything else is why it must wait (D1010: for the diagnostic mark only; every reason means the same wait).
   */
  standing: Promise<Standing>;
  /** The identity's own path, which `banners` was read for. */
  path: string;
  /** The wallet's banners on `path`; null inside when the pin named another root (no read made), `'failed'` when the read failed; null when not begun. */
  banners: Promise<LinkBanner[] | null | 'failed'> | null;
  /**
   * D1043: set, before `standing` answers `'ahead'`, only when it does so by the member rule (standing.ts
   * `judgeMember`): the link and the word its notice has. Null for D995's own rule and for every wait.
   */
  member: { root: string; linkId: string; how: MemberWord['how'] } | null;
  /**
   * D1043: the first provider's `get_account` of the identity, parsed, when the member rule asked for it (the pin
   * names another root and a word is remembered for it); null inside when it did not. `startEarlyPath` uses it in
   * place of its own read (one request, not two).
   */
  account: Promise<Settled<AccountView | null> | null>;
}

/** D995: the background google-match of a sign-in that went ahead (`matchLater`). */
interface LateMatch {
  /** The sealed address when the match answers, null on any failure or stop. Never rejects. */
  later: Promise<string | null>;
  /** The match's answer once it has one (its sealed address, or null for none); null before that or when it failed. */
  answer: { sealedEmail: string | null } | null;
}

/** What became of a sign-in's first google-match (`askMatch`). */
interface MatchAnswer {
  got: GoogleMatch | 'account_mismatch' | null;
  /** Google's access token, kept only where "Link and continue" needs it once more (an app without email login). */
  accessToken: string | null;
  /** Google's error in place of an access token. */
  accessError: string | null;
  /** An app the issuer answers no match for (`email_not_enabled`): the address went to google-record instead. */
  recorded: { sealedEmail: string | null } | null;
}

/** The sealed address an answer came with, or null. */
const sealedOf = (a: MatchAnswer): string | null => (a.recorded ? a.recorded.sealedEmail : a.got && a.got !== 'account_mismatch' ? a.got.sealedEmail : null);

/** A sign-in's first google-match, sent as soon as Google's access token is here, whoever waits for it. */
interface MatchAsk {
  /** Slot 1's read is over (its value, or its error, is in `answer`). */
  read: Promise<void>;
  /** Rejects only as the read of slot 1 did, or with the sign-in's own end. */
  answer: Promise<MatchAnswer>;
  settled: MatchAnswer | null;
  /** The sealed address, null on any failure. Never rejects. */
  sealed: Promise<string | null>;
  stop(): void;
}

/** One sign-in by Google or email as it stands: what the next POST /v1/login says, and what was asked for it so far. */
interface TokenRound {
  who: Who;
  link: LinkPlan | null;
  sealedEmail: string | null;
  /** google-match beside the sign-in, while its answer has decided nothing. */
  ask: MatchAsk | null;
  /** google-match's answer was acted on (`matchGoogle`). */
  asked: boolean;
  /** Sent before google-match answered. */
  ahead: boolean;
  /** The person said "No" to "Used Google here before?". */
  noGoogleHere: boolean;
  /** `google_address_needed` was already answered once. */
  addressAgain: boolean;
  refusals: number;
}

/** What `tokenLogin` takes over from `runLogin`: the login's own session, reads and clock. */
interface TokenRun {
  app: AppConfig;
  recordOn: boolean;
  emailChain: Promise<EmailChain | 'unchecked'> | null;
  scopeCheck: Promise<{ problem: 'mismatch' | 'unchecked' | null; ms: number }>;
  sessionKey: SessionKey;
  session: { signer: string; scopeId: string; sessionPublicKey: Uint8Array; expiresAtMs: number; keyIndex: number; maxUses: number; salt: Uint8Array };
  nonce: string;
  relayKey: Uint8Array;
  timings: Record<string, number>;
  mark(name: string): void;
  /** Adds the time since the last mark to `name`. */
  add(name: string): void;
  lap(): number;
  /** The sign-in's first token: instant sign-in belongs to it alone. */
  firstLeg: boolean;
}

/**
 * The most email-consent screens (declined, another account) one login shows (D264: at most 3); a refusal after the
 * last one ends the login with `login_cancelled`.
 */
export const EMAIL_CONSENT_ROUNDS = 3;
/**
 * token_first's google-record (D269, D270): the longest the vault's background record waits, for the access token's
 * slot and the issuer's answer together. It runs beside the login and never delays it.
 */
export const RECORD_TIMEOUT_MS = 30_000;

/**
 * What the login vault remembers per signed-in identity (D263): the identity whose path it last derived, the account
 * root. Absent: never seen (or the app keeps nothing on this device). Both methods may throw (storage); the login then
 * goes on without the pin.
 */
export interface RootPins {
  /** The root's identity key (hex) last derived for this identity, or null. */
  get(identityKeyHex: string): Promise<string | null>;
  set(identityKeyHex: string, rootKeyHex: string): Promise<void>;
  /** Forgets the identity's pin (D982, instant sign-in's "Clearing a pin"), and its remembered word; best effort. */
  delete(identityKeyHex: string): Promise<void>;
  /**
   * D1043: the word remembered beside the identity's pin (standing.ts `MemberWord`), or null. Absent: nothing is ever
   * remembered (no member goes ahead). `set` with another root than the word's forgets the word.
   */
  word?(identityKeyHex: string): Promise<MemberWord | null>;
  /** D1043: remembers the word, or forgets it (null). */
  setWord?(identityKeyHex: string, word: MemberWord | null): Promise<void>;
  /**
   * D1043 (confirm or forget): replaces the word by the marker of one sign-in (`nonce`), in the page and in the store,
   * only if what is stored is still `word` (the one the sign-in was judged on), compared and written in one step.
   * False when it is not (something newer landed since); rejects when the store refuses. Either way the sign-in then
   * does not go ahead.
   */
  useWord?(identityKeyHex: string, nonce: string, word: MemberWord): Promise<boolean>;
  /** D1043: writes the word back only if that very marker is still there (nothing newer since). True when written. */
  confirmWord?(identityKeyHex: string, nonce: string, word: MemberWord): Promise<boolean>;
}

export type LoginMode = 'partner' | 'vault';
export type LoginStage = 'popup_connected' | 'google' | 'email_code' | 'passkey' | 'token' | 'linking' | 'chain' | 'wallet_found' | 'wallet_new' | 'key_pending' | 'done';
/** Instant sign-in's two stages (D982): sent only to an SDK of 0.6.0 or later (vault.ts gates them). */
export const EARLY_LOGIN_STAGES: readonly LoginStage[] = Object.freeze(['wallet_found', 'wallet_new']);

/** What `hana_login` asked for: a method to open directly, an address to prefill. */
export interface LoginRequest {
  /** `passkey` only from an SDK of PASSKEY_SDK_MIN or later (refused here unless a passkey is offered, passkey.ts). */
  method?: LoginMethod;
  emailHint?: string;
}

/**
 * A derivation path: `{scope}#{provider}#{sub}#{key_index}`, unchanged since batch B (`google` byte for byte). A
 * passkey's (docs/passkey-spec.md piece 6) has the same form, its `sub` the identity rule's 64 hex characters, as the
 * contract writes it (`open_session`): no existing path changes.
 */
export const loginPath = (scopeId: string, provider: 'google' | 'email' | 'passkey', sub: string, keyIndex: number): string => `${scopeId}#${provider}#${sub}#${keyIndex}`;

/** The identity whose own path `path` is (`{scope}#{provider}#{sub}#{key_index}`), or null for another form. */
export function pathOwner(path: string): IdentityRef | null {
  const m = /^[a-z0-9]{1,64}#(google|email)#([^#]{1,255})#(\d{1,10})$/u.exec(path) ?? /^[a-z0-9]{1,64}#(passkey)#([0-9a-f]{64})#(\d{1,10})$/u.exec(path);
  return m ? { provider: m[1] as string, sub: m[2] as string } : null;
}

/**
 * Whether a stored record's path is one this vault opens in `scopeId`: a Google or email identity's own path, which
 * is also the path of every member of an account that identity roots (the record check, docs/batch-b-spec.md
 * "Record"). Google paths are checked exactly as before.
 */
export const isOwnLoginPath = (path: string, scopeId: string): boolean => path.startsWith(`${scopeId}#google#`) || path.startsWith(`${scopeId}#email#`);

/**
 * What /login/email relays as `{error}` when the user cancels the email step (D245), and the code the login ends with.
 * Google's own error codes (OAuth's) never start with `email_`.
 */
export const EMAIL_RELAY_ERRORS: Readonly<Record<string, 'login_cancelled' | 'code_invalid' | 'challenge_expired' | 'rate_limited' | 'login_method_unavailable'>> = Object.freeze({
  email_cancelled: 'login_cancelled',
  email_code_invalid: 'code_invalid',
  email_challenge_expired: 'challenge_expired',
  email_rate_limited: 'rate_limited',
  /** The step can't go on here (email unavailable for the app or this env, case B without Google). */
  email_unavailable: 'login_method_unavailable',
  /** An app without Google, and an email whose wallet was made with Google. */
  email_other_wallet: 'login_method_unavailable',
});

export interface LoginContext {
  env: HanaEnv;
  config: VaultConfig;
  parentOrigin: string;
  /** The vault's effective persistence ('none' when storage is unavailable). */
  persistence: Persistence;
  api: VaultApi;
  near: NearView;
  /** The email issuer's google-match (null in an env without an email issuer). */
  issuer: IssuerApi | null;
  clock: Clock;
  timers: Timers;
  /** Google's key for a kid (may refetch on an unknown kid); throws when Google can't be reached. */
  jwks(kid: string): Promise<Jwk | null>;
  /** D979: start fetching Google's keys now (the user is heading to Google); never throws, never awaited. */
  prefetchJwks?(): void;
  /** GET /v1/app, cached (a failed request is dropped, so the next call asks again); throws its ApiError. */
  appConfig(): Promise<AppConfig>;
  /** pk_test_ timings: the round trip of the GET /v1/app request that answered `app`, on the vault's clock. */
  appRtt?(app: AppConfig): number | undefined;
  /**
   * D990: the early close as the vault's newest GET /v1/app answer says it (a re-read at the sign-in's start may be
   * newer than the answer the sign-in runs on); null or absent: that answer decides.
   */
  earlyCloseNow?(): boolean | null;
  /**
   * D995: sign-in step 4's switch as the vault's newest GET /v1/app answer says it (as `earlyCloseNow`); null or
   * absent: the sign-in's own answer decides.
   */
  lateMatchNow?(): boolean | null;
  /**
   * The check before a new wallet ("one wallet per person") as the vault's newest GET /v1/app answer says it (as
   * `earlyCloseNow`); null or absent: the sign-in's own answer decides.
   */
  oneWalletNow?(): boolean | null;
  /** D912: what the vault knows of the other apps that use the wallet (its latest read, or its kept answer), or 'unknown'. */
  otherApps?(): OtherApps | 'unknown';
  /** P11 (D934): where the page asking sits, as the vault checked it at the hello (frame.ts); absent: top-level. */
  frame?: FrameSite;
  /** window.parent (partner mode authenticates the popup by its opener). */
  parentWindow: unknown;
  progress(stage: LoginStage): void;
  /** A banner's Cancel or Remove went through after the login (the vault tells the partner, `linkChanged`). */
  linkRemoved?(provider: string): void;
  /**
   * D990: the sign-in window has left after the vault's `leave` notice (it closed itself, or was closed), while the
   * wallet still loads: the vault shows its card in the partner's page. Called at most once per sign-in; never throws.
   */
  windowLeft?(): void;
  /**
   * D990: the vault has written the `leave` notice (the window may now close itself at any moment): a failure from here
   * on is shown in the card even before the window says it left. Called at most once per sign-in; never throws.
   */
  windowReleased?(): void;
  /**
   * A link change (a cancel or a removal) was relayed, whatever its answer: the vault drops its cached list of the
   * wallet's sign-in methods and tells the app's other tabs to drop theirs (`links`).
   */
  linksChanged?(): void;
  /** Piece 6-4: a passkey wallet's later backup was added (pending until `effectiveAtMs`): the vault tells the partner. */
  linkAdded?(provider: string, effectiveAtMs: number): void;
  /** Piece 6-4 (passkey-spec.md 6.3 E): a signing call of the page waits for this sign-in's wallet; no backup is offered then. */
  signingWaits?(): boolean;
  /**
   * Piece 6-4 (D1038): whether the contract takes the backup chosen at sign-up, read on both providers (the v7 mark);
   * false on any doubt. Absent: never offered.
   */
  signupLinkOn?(): Promise<boolean>;
  /** The split fallback (/v1/sessions then /v1/derive counter 1) until the ship gate decides. A passkey sign-in never uses it. */
  flow: 'combined' | 'split';
  /**
   * The SDK version the page's hello named (piece 6, D1028): a passkey is offered only to PASSKEY_SDK_MIN or later
   * (passkey.ts `passkeyOffered`). Absent: never offered.
   */
  sdk?: string;
  /** Monotonic ms (performance.now) for per-stage timings (pk_test_ apps only). */
  perfNow(): number;
  /** The account root each identity last opened (D263); none: no pin is kept or checked. */
  pins?: RootPins;
  /** How the popup asks Google for the email scope (auth/google.ts GOOGLE_EMAIL_FLOW; tests run every flow). */
  googleEmailFlow?: GoogleEmailFlow;
  /** D347's popup watch (POPUP_WATCH by default; tests shorten it). */
  popupWatch?: Partial<PopupWatch>;
  /**
   * Instant sign-in's early part (D982 piece 4a, early-signin.ts): this page's state and piece 4b's hooks. Used only by a
   * full sign-in, and only when this sign-in's GET /v1/app answer says `earlyAddresses: true`; otherwise nothing of it
   * runs and no request is made.
   */
  early?: { page: EarlyPage; observer?: EarlyObserver; mark?: (name: string) => void; track?: (work: Promise<unknown>) => void };
  /**
   * A performance mark of the sign-in itself, in the vault frame (D990's `hana-early:leave-timed-out`; D995's
   * LATE_MATCH_MARKS; names only). None: no mark. Never throws into the sign-in.
   */
  mark?(name: string): void;
  /**
   * Instant sign-in, the partner page's side of the display (early-addresses.ts `EarlyPagePort`): every page layer is
   * checked there at the moment of sending. None: nothing is ever sent to the page.
   */
  earlyPort?: EarlyPagePort;
}

/** A link this login made: the method that joined, and when it opens the wallet (now, or after the delay). */
export interface MadeLink {
  provider: LoginMethod;
  status: 'active' | 'pending';
  effectiveAtMs: number;
}

export interface LoginSuccess {
  /** The caller owns it and must zero it. */
  prk: Bytes;
  /** Stellar, EVM and NEAR (D720). */
  addresses: WalletAddresses;
  path: string;
  expiresAtMs: number;
  maxUses: number;
  sessionKey: SessionKey;
  /** Stage and detail ms (timings.ts LOGIN_TIMING_*), up to `decrypt`; the vault adds `finish` and `vault`. */
  timings: Record<string, number>;
  /** perfNow at the end of `decrypt`, where `finish` starts. */
  markedAt: number;
  /** The identity that signed in (its token opened the session; the path may be its account root's). */
  identity: IdentityRef;
  /**
   * Passkey linking piece 4: the passkey that opened its own wallet (an ordinary answer's credential id, base64url),
   * for the device's sheet when `hana.linkAccount()` asks it to confirm a backup. Absent for every other sign-in.
   */
  passkeyCredentialId?: string;
  /** The automatic link this login made, if any. */
  linked: MadeLink | null;
  /**
   * The user's Support ID as the API answered it with the session (batch C15, `HANA-XXXX-XXXX`), or null: an API that
   * sent none (no key in its env), a session recovered without the API's answer (an existing session, a polled
   * transaction), or a path that moved after the API's read (its code would be another account's).
   */
  supportId: string | null;
  /**
   * D438: the address of the identity that signed in, sealed by the email issuer for the API and this session (from
   * google-match, or the popup's email step), or null; `sealedEmailLater` when it comes from token_first's background
   * google-record instead (resolves null on any failure).
   */
  sealedEmail: string | null;
  sealedEmailLater: Promise<string | null> | null;
  /**
   * D995: `sealedEmailLater` is the background google-match of a sign-in that went ahead without waiting for it
   * (`matchLater`), still unanswered when the key arrived. The vault's readers of the session's address wait for it
   * (an awaited match would have brought the address before the session existed); false for google-record's.
   */
  lateMatch: boolean;
  /**
   * D411: the app's `identity_email` is `at_login` and the popup was told to end on `/share-email` (`emailShare` in
   * auth-params): the vault may show the sheet there before it answers the login. `popup` is the login popup's window
   * (the hello's source; the same window after its navigations), or null.
   */
  emailShare: boolean;
  popup: WindowRef | null;
  /**
   * D982 piece 4c: the record write this sign-in may make (early-signin.ts `writePlan`), or null: instant sign-in off,
   * no second provider, a link attached or another identity at `chain`, a moved path, a mismatch.
   */
  earlyWrite: EarlyWritePlan | null;
  /**
   * D1088: the `early` timing (core timings.ts, pk_test_ apps only): ms from the sign-in's answer reaching the vault to
   * the early part letting a returning wallet's result through; absent when nothing was let through before the key.
   */
  earlyMs?: number;
  /**
   * D1152: the `earlyLead` timing (core timings.ts, pk_test_ apps only), a passkey sign-in's only: how long before the
   * end of the vault's own passkey check (`verify`) its early lookup was sent; absent unless the early part took that
   * held lookup (instant sign-in off, a retried answer, an RS256 passkey, a removal waiting: none).
   */
  earlyLeadMs?: number;
  /**
   * Core timings.ts LOGIN_TIMING_LOOKUP (pk_test_ apps only): the early check's lookup, its round trip and the API's
   * own total and phases (`lookupTimings`); absent when the sign-in used no lookup, it never answered or it answered
   * `{known: false}` (a "no" is never timed).
   */
  lookupTimings?: Record<string, number>;
}

/**
 * The login popup's stages that ride in the relay slot (pk_test_ apps), each a part of the vault's hello → token:
 * /login's, then the callback's (Google) or the email step's (email-page.ts EMAIL_STEP_STAGES).
 */
export const POPUP_STAGES = [
  'authCheck',
  'choose',
  // Piece 6-2: the device's passkey sheets (only beside a passkey's answer).
  'passkeyPrompt',
  // D994: token_first's first callback load (the access token's), carried in the sign-in's stored entry.
  'firstLoad',
  'firstPrep',
  'callbackRedirect',
  'callbackFetch',
  'callbackBoot',
  'callbackPrep',
  'emailLoad',
  'emailEntry',
  'emailStart',
  'emailCode',
  'emailVerify',
] as const;

/**
 * D994: the vault's own User Timing marks of a sign-in, beside `hana-early:*` (early-signin.ts EARLY_MARKS), for
 * measuring with the browser's tools in any app: `token` (the relay's read returned the sign-in window's answer),
 * `accessRead` (follow-up slot 1's read, the access token, answered), `match` (a google-match request left for the
 * email issuer) and `matched` (it answered, or failed). Fixed names only: never a token, a key, a `sub` or an address.
 */
export const SIGNIN_MARKS = Object.freeze({
  token: 'hana-signin:token',
  accessRead: 'hana-signin:access-read',
  match: 'hana-signin:match',
  matched: 'hana-signin:matched',
  /** D1006: an app without email login: the google-record request left for the email issuer, and it answered (or failed). */
  record: 'hana-signin:record',
  recorded: 'hana-signin:recorded',
});

/** Sets one of SIGNIN_MARKS on this frame's User Timing; a browser without it, or a mark that throws, changes nothing. */
function signinMark(name: (typeof SIGNIN_MARKS)[keyof typeof SIGNIN_MARKS]): void {
  try {
    globalThis.performance?.mark?.(name);
  } catch {
    // No User Timing API: no mark.
  }
}

/**
 * The API's own timings from a pk_test_ response, as detail entries `<prefix>Server` (its total) and
 * `<prefix>Server<Name>` for each `name: [phases…]` (summed). Nothing when the response has none or a malformed one.
 */
export function serverDetail(prefix: string, raw: unknown, groups: Record<string, readonly string[]>): Record<string, number> {
  if (!isServerTimings(raw)) return {};
  const out: Record<string, number> = { [`${prefix}Server`]: raw.totalMs };
  for (const [name, phases] of Object.entries(groups)) {
    const present = phases.filter((p) => typeof raw.phases[p] === 'number');
    if (present.length > 0) out[`${prefix}Server${name}`] = present.reduce((sum, p) => sum + (raw.phases[p] as number), 0);
  }
  return out;
}

/**
 * auth-params' `logoUrl` (batch C11): the app's logo from GET /v1/app when it is this app's on the build's files origin
 * (core logoUrlOn), else nothing, so an app without a logo sends exactly the message older pages take.
 */
export function logoOf(env: Pick<HanaEnv, 'filesOrigin'>, appId: string, app: Pick<AppConfig, 'logoUrl'>): { logoUrl?: string } {
  const logoUrl = logoUrlOn(env.filesOrigin, app.logoUrl, appId);
  return logoUrl ? { logoUrl } : {};
}

/** The GET /v1/app phases (apps/api handlers.ts handleAppConfig) behind each appServer* detail. */
export const APP_SERVER_GROUPS = { Gate: ['app', 'limits'], Settings: ['settings'], Chain: ['chain'] } as const;

/**
 * The POST /v1/wallets/lookup phases (apps/api fingerprints/lookup.ts) behind each lookupServer* detail: the vault gate's
 * lap, the per-IP limit, the token's (or passkey proof's) check, the budgets' lap (5b's chain reads and the budgets),
 * NEAR `get_identity` (`standing`), D1's wallet rows (both reads, when there are two) and the `wallet_lookups` insert.
 */
export const LOOKUP_SERVER_GROUPS = { Gate: ['app'], Limits: ['ipLimit'], Token: ['tokenCheck'], Budgets: ['budgets'], Chain: ['standing'], Reads: ['rowsRead'], Insert: ['record'] } as const;

/** The lookup's timing details (core LOGIN_TIMING_LOOKUP) from its measure, or none. */
export function lookupDetail(t: EarlyLookupTiming | null | undefined): Record<string, number> {
  if (!t || !Number.isFinite(t.rttMs) || t.rttMs < 0) return {};
  return { lookupRtt: t.rttMs, ...serverDetail('lookup', t.server, LOOKUP_SERVER_GROUPS) };
}

/** The /v1/login phases (apps/api handlers.ts `lap`, `lapRelay`) behind each loginServer* detail. */
export const LOGIN_SERVER_GROUPS = { Gate: ['app', 'limits'], Checks: ['checks'], Relay: ['relay'], Broadcast: ['relayDispatch'], Wait: ['relayOutcome'] } as const;

/** The relay read's answer: the payload, the popup's timings and how long the slot held it. */
interface Relayed {
  payload: RelayTokenPayload | RelayPasskeyPayload;
  popupTimings: Record<string, number> | null;
  heldMs: number | null;
}

type AuthParams = {
  v: 1;
  methods?: LoginMethod[];
  /** Piece 6: the passkey proof's end time, only with `passkey` among `methods`. */
  passkeyExpiresAtMs?: number;
  /** Piece 6-4: the backup at sign-up may be offered (email only). */
  signupBackup?: true;
  /** `passkey` only with `passkey` among `methods` (piece 6-3). */
  method?: LoginMethod;
  emailHint?: string;
  followKey?: Uint8Array;
  emailRecord?: true;
  task?: { kind: 'link'; provider: TokenLoginMethod; prove: FollowProve };
  t: 'hana:auth-params';
  pk: string;
  appName: string;
  parentOrigin: string;
  scopeId: string;
  signer: string;
  /** The app's Google client; both null for an app without Google (core `hana:auth-params`). */
  clientId: string | null;
  mode: 'own' | 'shared' | null;
  sessionPublicKey: Uint8Array;
  expiresAtMs: number;
  salt: Uint8Array;
  keyIndex: number;
  maxUses: number;
  nonce: string;
  relayId: string;
  relayKey: Uint8Array;
  /** Batch C11: the app's logo, from this login's GET /v1/app, on the build's files origin (core logoUrlOn). */
  logoUrl?: string;
  /** D912: the other apps that use this wallet, from this login's GET /v1/app (other-apps.ts); only when there is one. */
  otherApps?: OtherApps;
  /** D912: no answer at all about the other apps (other-apps.ts `windowOtherApps`). */
  otherAppsUnknown?: true;
  /** P11 (D934): where the page asking sits (frame.ts `frameSiteOf`), only when it is framed. */
  frame?: FrameSite;
};

const fail = (code: ConstructorParameters<typeof VaultError>[0], message: string, data?: Record<string, unknown>) => new VaultError(code, message, data);
/** The plain `derive_failed`. */
const DERIVE_FAILED_MESSAGE = 'The key derivation did not complete';
/** The plain cancel, as a person's own "Cancel" gives it. */
const cancelled = () => fail('login_cancelled', 'The sign-in was cancelled');
/** `forPage`: errors that say something about a person's other sign-in, and those only an email step can give. */
const TELLS_OF_LINKS: ReadonlySet<unknown> = new Set(['link_refused', 'link_pending', 'login_method_unavailable']);
const TELLS_OF_EMAIL: ReadonlySet<unknown> = new Set(['login_cancelled', 'code_invalid', 'challenge_expired']);
/** The email step gives these too, but with the API's request ID they are the API's own answer, about nothing of the kind. */
const TELLS_OF_EMAIL_UNLESS_API: ReadonlySet<unknown> = new Set(['token_invalid', 'rate_limited']);

/** The app offers no Google (core `isAppConfig`: `google` is null only then), so nothing may go to Google for it. */
const noGoogle = (): VaultError => fail('login_method_unavailable', 'Google sign-in is not available for this app');
/** A window's `{error}` in such an app that isn't one of the email step's: never Google's answer, nothing asked Google. */
const noGoogleAnswer = (error: string): VaultError =>
  error === 'storage_unavailable' ? fail('storage_unavailable', 'This browser blocked the storage the sign-in needs') : fail('token_invalid', 'The sign-in answer was refused');

/**
 * D1043: the word remembered beside the pin, or null: none, a store without one, a read that fails or doesn't answer
 * within PIN_READ_TIMEOUT_MS (nothing remembered: the sign-in waits as before). Never rejects.
 */
function readWord(pins: RootPins, selfKey: string): Promise<MemberWord | null> {
  return new Promise<MemberWord | null>((resolve) => {
    if (!pins.word) return resolve(null);
    // Real time, as `readPin`.
    const timer = realTimers.setTimeout(() => resolve(null), PIN_READ_TIMEOUT_MS);
    const done = (v: MemberWord | null) => {
      realTimers.clearTimeout(timer);
      resolve(v);
    };
    try {
      pins.word(selfKey).then(done, () => done(null));
    } catch {
      done(null);
    }
  });
}
const sameRef = (a: IdentityRef, b: IdentityRef): boolean => a.provider === b.provider && a.sub === b.sub;

/**
 * D263: the root key the device last opened for an identity key, or null; 'unknown' when the read fails or doesn't
 * answer within PIN_READ_TIMEOUT_MS (a stuck IndexedDB). Never rejects.
 */
function readPin(pins: RootPins, selfKey: string): Promise<string | null | 'unknown'> {
  return new Promise<string | null | 'unknown'>((resolve) => {
    // Real time, not the injected clock: what it races is real I/O (a test clock that skips ahead would let it win
    // against a read that is merely slow).
    const timer = realTimers.setTimeout(() => resolve('unknown'), PIN_READ_TIMEOUT_MS);
    pins.get(selfKey).then(
      (v) => {
        realTimers.clearTimeout(timer);
        resolve(v);
      },
      () => {
        realTimers.clearTimeout(timer);
        resolve('unknown');
      },
    );
  });
}

const earlyKey = (which: 'primary' | 'second', who: IdentityRef): string => `${which}|${who.provider}|${who.sub}`;

/**
 * D980: the two providers' answers the early round read, as confirmPath's views: each answers only the `get_identity`
 * it holds (read from that provider alone); any other read is refused, which confirmPath takes as unreachable.
 */
function earlyViews(scopeId: string, raw: Map<string, unknown>): IndependentViews {
  const at =
    (which: 'primary' | 'second'): ViewRead =>
    async (method, args) => {
      const a = args as { scope_id?: unknown; provider?: unknown; sub?: unknown };
      const key = method === 'get_identity' && a.scope_id === scopeId && typeof a.provider === 'string' && typeof a.sub === 'string' ? earlyKey(which, { provider: a.provider, sub: a.sub }) : null;
      if (key === null || !raw.has(key)) throw new Error('not read early');
      return raw.get(key);
    };
  return { primary: at('primary'), second: at('second') };
}

/** A verified sign-in: who, its token, and when the token expires. */
interface Who {
  ref: IdentityRef & { provider: 'google' | 'email' | 'passkey' };
  token: string;
  expMs: number;
}

/** A link token the vault will carry (verified later, against its own judgement). */
interface LinkPlan {
  token: string;
  immediate: boolean;
  /** The join the case implies (1: case A, 2: case B); the judgement must give exactly this one. */
  join: 1 | 2;
}

/** What the vault reads from the chain for email tokens. */
interface EmailChain {
  /** `scope_for_client("email", "email:<scopeId>")`. */
  scope: string | null;
  keys: EmailChainKey[];
  policy: EmailSignerPolicy | null;
}

/** Instant sign-in: how many times an early notice's write is tried, and how far apart (FollowChannel.noticeIfRoom). */
export const EARLY_NOTICE_TRIES = 3;
export const EARLY_NOTICE_RETRY_MS = 700;

/**
 * The follow-up channel of one login (core links.ts `followSlot`): the vault writes its notices in slots 2, 4, 6, …
 * and reads the popup's answer to a notice in the next slot; slot 1 carries Google's access token (the popup's second
 * request). Keys are copies the channel owns and zeroes in `close()`.
 */
export class FollowChannel {
  private next = 2;
  private closed = false;

  /** How many notices this channel has written (D980: a screen shown since a given moment). */
  get noticesSent(): number {
    return (this.next - 2) / 2;
  }

  constructor(
    private readonly api: VaultApi,
    private readonly timers: Timers,
    private readonly relayKey: Uint8Array,
    private readonly followKey: Uint8Array,
  ) {}

  /** Whether `reserve` notice slots are still free (a screen whose outcome and the notices after it must all fit). */
  hasRoom(reserve: number): boolean {
    return !this.closed && this.next + 2 * (Math.max(1, reserve) - 1) <= PLAIN_FOLLOW_SLOTS;
  }

  /** Whether the question adding a sign-in may still ask fits, with the vault's last word after it (the kept slots). */
  hasQuestionRoom(): boolean {
    return !this.closed && this.next + 2 <= FOLLOW_SLOTS;
  }

  /**
   * Instant sign-in: writes `n` (a notice that needs no answer) at the next notice slot only when `reserve` notice slots, this one
   * included, are still free, so the notices that must follow (the vault's last word, a banner's action) always fit.
   * Best effort, in the background; true when a slot was taken.
   */
  noticeIfRoom(n: FollowNotice, reserve: number): EarlyWrite | null {
    if (this.closed || this.next + 2 * (Math.max(1, reserve) - 1) > PLAIN_FOLLOW_SLOTS) return null;
    const slot = this.next;
    this.next += 2;
    // Once a rewrite begins, the first write is superseded: it stops trying, and a 409 it gets from then on (most
    // likely the rewrite's own value) never counts as its notice having landed.
    const first = { superseded: false };
    return {
      landed: this.writeRetried(slot, n, first),
      refill: (m) => {
        first.superseded = true;
        return this.writeRetried(slot, m);
      },
    };
  }

  /**
   * D990: takes the next notice slot now (in order) for a notice written later with `send` (once; tried as
   * `noticeIfRoom`'s), only when `reserve` notice slots, this one included, are still free; else null. `write.landed`
   * settles once `send`'s write did (it stays pending until `send`: a hole the channel's close fills with `refill`).
   */
  reserveIfRoom(reserve: number): { write: EarlyWrite; send(n: FollowNotice): void } | null {
    if (this.closed || this.next + 2 * (Math.max(1, reserve) - 1) > PLAIN_FOLLOW_SLOTS) return null;
    const slot = this.next;
    this.next += 2;
    const first = { superseded: false };
    let sent = false;
    let land!: (p: Promise<boolean>) => void;
    const landed = new Promise<boolean>((resolve) => {
      land = (p) => void p.then(resolve, () => resolve(false));
    });
    return {
      write: {
        landed,
        refill: (m) => {
          first.superseded = true;
          return this.writeRetried(slot, m);
        },
      },
      send: (n) => {
        if (sent) return;
        sent = true;
        land(this.writeRetried(slot, n, first));
      },
    };
  }

  /**
   * Writes `n` at notice slot `slot`, tried up to EARLY_NOTICE_TRIES times (EARLY_NOTICE_RETRY_MS apart) while the
   * write fails on the network, a rate limit or a 5xx: a slot left empty would hold the window's wait. True once the
   * slot holds a value: this write, or one before it (409: an earlier try, or the first write when this is a refill).
   * False on any other refusal, after the last try, or once the channel closes. A first write `superseded` by a rewrite
   * stops before its next try and is false, unless its own write had already been taken (204). Never rejects.
   */
  private async writeRetried(slot: number, n: FollowNotice, first: { superseded: boolean } | null = null): Promise<boolean> {
    if (this.closed) return false;
    let id: string;
    let value;
    try {
      id = followSlot(this.followKey, slot).id;
      value = await encryptRelayValue(this.relayKey, id, n);
    } catch {
      return false;
    }
    for (let tried = 1; ; tried++) {
      if (this.closed || first?.superseded) return false;
      try {
        await this.api.relayWrite(id, value);
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) return !first?.superseded;
        const again = !(e instanceof ApiError) || e.status === 0 || e.status === 429 || e.status >= 500;
        if (!again || tried >= EARLY_NOTICE_TRIES || this.closed) return false;
      }
      await sleep(this.timers, EARLY_NOTICE_RETRY_MS);
    }
  }

  /** Writes `n` at the next notice slot; returns that slot number. Best effort unless `strict`. */
  async notice(n: FollowNotice, strict = false): Promise<number> {
    const slot = this.next;
    this.next += 2;
    if (this.closed) return slot;
    const { id } = followSlot(this.followKey, slot);
    try {
      await this.api.relayWrite(id, await encryptRelayValue(this.relayKey, id, n));
    } catch (e) {
      if (strict) throw e;
    }
    return slot;
  }

  /**
   * The popup's answer to the notice in `slot` (read from slot + 1), or slot 1's access token for `slot` 0. It ends
   * when `signal` aborts (the login's deadline, a cancel, a newer login, the banners' limit) with `stopped()`'s error,
   * the task's own (`login_timeout`, `login_cancelled`), when it has one.
   */
  async answer(slot: number, signal: AbortSignal, stopped: () => VaultError | null = () => null): Promise<RelayPayload> {
    const { id, readKey } = followSlot(this.followKey, slot + 1);
    return readSlot(this.api, this.timers, this.relayKey, id, readKey, signal, () => stopped() ?? (this.closed ? fail('login_cancelled', 'The sign-in ended') : null));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    zero(this.relayKey, this.followKey);
  }
}

/**
 * Long-polls one relay slot until it holds a value; returns the decrypted payload. Stops with `check()`'s error, and
 * whenever `signal` has aborted (then with `check()`'s error if it has one, else `login_cancelled`): an aborted fetch
 * rejects at once and `sleep` resolves at once, so a loop that went on after the abort would spin on microtasks and
 * freeze the vault frame, and every same-site page in its renderer process with it.
 */
async function readSlot(
  api: VaultApi,
  timers: Timers,
  relayKey: Uint8Array,
  relayId: string,
  readKey: Uint8Array,
  signal: AbortSignal,
  check: () => VaultError | null,
): Promise<RelayPayload & { _heldMs?: number }> {
  const stopped = (): VaultError | null => check() ?? (signal.aborted ? fail('login_cancelled', 'The sign-in ended') : null);
  let backoff = 500;
  for (;;) {
    const stop = stopped();
    if (stop) throw stop;
    let read;
    try {
      read = await api.relayRead(relayId, readKey, RELAY_WAIT_S, signal);
    } catch (e) {
      const again = stopped();
      if (again) throw again;
      if (e instanceof ApiError && (e.status === 403 || e.status === 410)) throw fail('token_invalid', 'The sign-in answer is gone').fromRequest(e);
      // Rate limit, network or 5xx: try again until the pending limit.
      await sleep(timers, backoff, signal);
      backoff = Math.min(backoff * 2, 5_000);
      continue;
    }
    const after = stopped();
    if (after) throw after;
    if (read.kind === 'empty') {
      backoff = 500;
      continue;
    }
    let payload: RelayPayload;
    try {
      payload = await decryptRelayPayload(relayKey, relayId, read.value);
    } catch {
      throw fail('token_invalid', 'The sign-in answer does not decrypt');
    }
    const held = read.value.heldMs;
    return typeof held === 'number' && Number.isFinite(held) && held >= 0 ? { ...payload, _heldMs: held } : payload;
  }
}

/**
 * What a login and a link task share: the login popup's handshake (auth-params to one authenticated window), the
 * 5-minute limit, abort, and the follow-up channel.
 */
abstract class PopupTask<T> {
  done!: Promise<T>;
  /** Vault mode: the window the vault's launcher opened (set by the click). */
  popup: WindowRef | null = null;
  protected readonly abortCtl = new AbortController();
  protected abortError: VaultError | null = null;
  /**
   * D1026: rejects with the abort's error the moment the task is aborted (never resolves), unless `answersAbortAtOnce()`
   * says no. `done` can be much later: a request that doesn't take the abort (POST /v1/login) runs to its answer first.
   * The vault answers the page's sign-in by whichever comes first.
   */
  readonly whenAborted: Promise<never>;
  private rejectAborted!: (e: VaultError) => void;
  protected params: AuthParams | null = null;
  protected helloAccepted = false;
  protected resolveHello: (() => void) | null = null;
  protected readonly helloSeen: Promise<void>;
  private pendingTimer: unknown = null;
  /** The popup whose hello was answered: the only window whose `hana:auth-progress` counts. */
  protected helloSource: unknown = null;
  /** Email is offered in this login (set once the app config is read). */
  protected emailOffered = false;
  /** Google is offered in this login or link: false only for an app without Google (set once the app config is read). */
  protected googleOffered = true;
  /** token_first's record-only login (an app without email login, D270): the token may say `access: 'follow'`. */
  protected recordOffered = false;
  /**
   * Piece 6 (D1028): a passkey is offered in this login (passkey.ts `passkeyOffered`: the env's switch, the app's
   * methods, an SDK of PASSKEY_SDK_MIN or later). Only then is a passkey's answer or the `passkey` stage taken.
   */
  protected passkeyOffered = false;
  /** Piece 6-4: the contract takes a sign-up's backup (read before the window's hello); then auth-params offers it. */
  protected signupGateOpen = false;
  /** Piece 6-4: auth-params offered the backup at sign-up (`signupBackup`): only then is one taken. */
  protected signupBackupOffered = false;
  /**
   * D1035: the window answered a `passkey_check` with `{choice: 'other'}` and the sign-in goes on, by Google or email,
   * on its own leg (core `passkeySwitchLeg`). From then on a passkey's answer is refused as in a login without one.
   */
  protected passkeySwitched = false;
  /** D411: the app asks for email sharing at login: the popup was told to end on `/share-email`. */
  protected emailShareOffered = false;
  /** token_first's background google-record, once started (tests wait for it); it never rejects. */
  recorded: Promise<void> | null = null;
  /** D995: the background google-match of a sign-in that went ahead without it, once started (tests wait for it); it never rejects. */
  lateMatched: Promise<void> | null = null;
  /** The popup's progress stages already reported (each once). */
  protected readonly progressed = new Set<string>();
  /** The follow-up channel (a login that offers email). Survives the login for its banners (`afterword`). */
  protected follow: FollowChannel | null = null;
  /** D865: google-match's answer for this login (its decision and whether Google hosts the address), if it gave one. */
  protected matched: { decision: string; googleHosted: boolean; check?: string | null; address?: string | null } | null = null;
  /** D1043: this sign-in went ahead as an active member: the link, and the word its notice has (`Ahead.member`). */
  protected aheadMember: { root: string; linkId: string; how: MemberWord['how'] } | null = null;
  /** D1043: the background match of a sign-in that went ahead on a remembered `silent` answered something else. */
  protected lateNotSilent = false;
  /** D1043: this sign-in's background match made it forget the word: its own end never writes one again (`writeWord`). */
  protected wordForgotten = false;
  /** D1043: this sign-in's marker in the store, in place of the `silent` word it went ahead on (`useWord`). */
  protected wordNonce: string | null = null;
  /**
   * D1043: the member's notice this sign-in worded (`memberNotice`), and what worded it: the chain alone (`chain`),
   * the awaited google-match (`match`), the remembered word (`remembered`), or nothing sure (`unknown`). Read only
   * after the pairing check passed, to remember or forget the word (`writeWord`).
   */
  protected noticed: { rootKey: string; linkId: string; how: 'chosen' | 'automatic' | 'silent'; by: 'chain' | 'match' | 'remembered' | 'unknown' } | null = null;
  /** When the vault took the request (perfNow), for the `vault` total. */
  readonly startedAt: number;
  // D347's watch on the popup's window.
  protected readonly watch: PopupWatch;
  private watchTimer: unknown = null;
  private closeTimer: unknown = null;
  /** D398: armed by a `closed` inside the COOP window; an answer from the popup clears it, its end is a close. */
  private earlyCloseTimer: unknown = null;
  /** The popup's window closed (a user's close, not a navigation or the popup closing itself after a relay). */
  private popupGone = false;
  /** Waits on the popup in progress (its first slot, a screen's answer). */
  private popupWaits = 0;
  /** When the popup last announced a navigation to Google (perfNow), or never. */
  private leftForGoogleAt = Number.NEGATIVE_INFINITY;
  /** The popup said it relayed its answer and closes itself: its `closed` is no cancel. */
  private selfClosing = false;
  /**
   * D990: the vault told the window it may leave (its `leave` notice was written, `releasePopup`). From then on a closed
   * window is "left", never a cancel: no wait on the window is armed by a close, and the watch reports the close as the
   * window having gone (`windowGone`).
   */
  protected released = false;
  /** D990: the window has gone after `released` (its `left` signal, or the watch read it closed). Set once. */
  private gone = false;

  constructor(
    protected readonly ctx: LoginContext,
    readonly mode: LoginMode,
    /** The SDK sent `{popupBlocked: true}` (the launcher fallback): hana_cancelLogin then ends it with popup_blocked. */
    readonly popupBlocked: boolean,
  ) {
    this.startedAt = ctx.perfNow();
    this.watch = { ...POPUP_WATCH, ...ctx.popupWatch };
    this.helloSeen = new Promise<void>((resolve) => {
      this.resolveHello = resolve;
    });
    this.whenAborted = new Promise<never>((_, reject) => {
      this.rejectAborted = reject;
    });
    this.whenAborted.catch(() => undefined);
  }

  /** Called by the subclass constructor, once its own fields are set. */
  protected start(): void {
    this.pendingTimer = this.ctx.timers.setTimeout(() => this.abort(fail('login_timeout', 'The sign-in took too long', { stage: 'pending' })), LOGIN_PENDING_MS);
    this.done = this.run().finally(() => {
      this.ctx.timers.clearTimeout(this.pendingTimer);
      this.stopWatch();
      this.dropSecrets();
    });
    // The caller may attach its handler later; never an unhandled rejection.
    this.done.catch(() => undefined);
  }

  protected abstract run(): Promise<T>;

  /** D1026: whether an abort now rejects `whenAborted` (else `done` alone says how the task ended). */
  protected answersAbortAtOnce(): boolean {
    return true;
  }

  get aborted(): boolean {
    return this.abortError !== null;
  }

  /** The error the task was aborted with, or null. */
  get abortedWith(): VaultError | null {
    return this.abortError;
  }

  /** Ends the login (supersession, cancel, timeout): every await after this throws `err`, and the relay poll stops. */
  abort(err: VaultError): void {
    if (this.abortError) return;
    this.abortError = err;
    this.abortCtl.abort();
    // The time limit has nothing left to end (D1026: the page may be answered before `done` settles and clears it).
    this.ctx.timers.clearTimeout(this.pendingTimer);
    if (this.answersAbortAtOnce()) this.rejectAborted(err);
    this.stopWatch();
    this.resolveHello?.();
  }

  // ---- D347: the popup's window ----

  /** Reads the popup's `closed` every `pollMs` from the hello on, until the login ends or the watch stops. */
  private watchPopup(): void {
    const tick = () => {
      this.watchTimer = null;
      if (this.abortError || this.popupGone) return;
      let closed = false;
      try {
        closed = (this.helloSource as WindowRef | null)?.closed === true;
      } catch {
        // An unreadable handle says nothing: keep watching.
      }
      if (!closed) {
        this.watchTimer = this.ctx.timers.setTimeout(tick, this.watch.pollMs);
        return;
      }
      // D990: told it may leave: a closed window has left (by itself, or the user closed it), never a cancel.
      if (this.released) {
        this.popupGone = true;
        this.markGone();
        return;
      }
      // The popup closed itself after relaying (the callback, the email step): nothing to cancel.
      if (this.selfClosing) return;
      // An IdP's COOP may have moved the popup to another browsing context group as it reached Google: the handle
      // reads closed while the window is open, and stays so. Stop watching; the popup's answer within the deadline
      // shows the window was open (D398).
      if (this.ctx.perfNow() - this.leftForGoogleAt < this.watch.severWindowMs) {
        this.earlyCloseTimer = this.ctx.timers.setTimeout(() => {
          this.earlyCloseTimer = null;
          this.popupGone = true;
          if (this.released) this.markGone();
          else this.armClose();
        }, this.watch.earlyCloseDeadlineMs);
        return;
      }
      this.popupGone = true;
      this.armClose();
    };
    this.watchTimer = this.ctx.timers.setTimeout(tick, this.watch.pollMs);
  }

  private stopWatch(): void {
    if (this.watchTimer !== null) this.ctx.timers.clearTimeout(this.watchTimer);
    if (this.closeTimer !== null) this.ctx.timers.clearTimeout(this.closeTimer);
    if (this.earlyCloseTimer !== null) this.ctx.timers.clearTimeout(this.earlyCloseTimer);
    this.watchTimer = null;
    this.closeTimer = null;
    this.earlyCloseTimer = null;
  }

  /** The popup is gone and the login waits on it: after the grace, the login ends (`login_cancelled`). */
  private armClose(): void {
    // D990: after the `leave` notice a closed window is never a cancel.
    if (this.released || !this.popupGone || this.popupWaits === 0 || this.closeTimer !== null || this.abortError) return;
    this.closeTimer = this.ctx.timers.setTimeout(() => {
      this.closeTimer = null;
      if (this.popupWaits > 0 && !this.released) this.abort(fail('login_cancelled', 'The sign-in window was closed', { reason: 'popup_closed' }));
    }, this.watch.graceMs);
  }

  /** A wait only the popup can end (its first slot, a screen's answer): a closed popup ends it (D347). */
  protected async popupWait<R>(wait: () => Promise<R>): Promise<R> {
    this.popupWaits += 1;
    this.armClose();
    try {
      const answer = await wait();
      // D398: only an open window writes an answer, so the `closed` inside the COOP window was the switch. The handle
      // can't be read again: the rest of the login has its own limit only.
      if (this.earlyCloseTimer !== null) {
        this.ctx.timers.clearTimeout(this.earlyCloseTimer);
        this.earlyCloseTimer = null;
      }
      return answer;
    } finally {
      this.popupWaits -= 1;
    }
  }

  /**
   * A pause before a request is sent again, with the window still open: a person who closes it meanwhile leaves, as at any
   * of its screens (`popup_closed`), and nothing more is sent. The task is aborted then; the caller checks.
   */
  protected async pauseWithWindow(ms: number): Promise<void> {
    this.popupWaits += 1;
    this.armClose();
    try {
      await sleep(this.ctx.timers, ms, this.abortCtl.signal);
    } finally {
      this.popupWaits -= 1;
    }
    // Closed in the pause's last moments, before the grace was over.
    if (this.closeTimer !== null && this.popupGone) this.abort(fail('login_cancelled', 'The sign-in window was closed', { reason: 'popup_closed' }));
  }

  /** `hana:auth-progress` `google` or `relayed` from the popup (the sender checked): what the watch needs to know. */
  protected notePopup(stage: PopupSignal): void {
    if (stage === 'google') this.leftForGoogleAt = this.ctx.perfNow();
    // D979: the popup is on its way to Google: fetch Google's keys while the user is there.
    if (stage === 'google') this.ctx.prefetchJwks?.();
    // D994 (cut 9): and open the connections the sign-in needs when the token arrives.
    if (stage === 'google') this.warmForToken();
    // Back on Hana's callback with its opener: no browsing context switch happened on this trip to Google.
    if (stage === 'back') this.leftForGoogleAt = Number.NEGATIVE_INFINITY;
    // D990: the window read the `leave` notice and is closing itself. Taken only once the vault let it go: a `left`
    // before that is ignored (the window sends it only after the notice).
    if (stage === 'left') {
      if (!this.released) return;
      this.selfClosing = true;
      this.popupGone = false;
      if (this.closeTimer !== null) this.ctx.timers.clearTimeout(this.closeTimer);
      this.closeTimer = null;
      this.markGone();
      return;
    }
    if (stage === 'relayed') {
      this.selfClosing = true;
      // D495: a busy vault can read `closed` before it gets this message, posted before the window closed. The window
      // said it relayed its answer: the close wasn't the user's, so the grace already running must not end the login.
      this.popupGone = false;
      if (this.closeTimer !== null) this.ctx.timers.clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
  }

  /**
   * D990: the vault has written the `leave` notice: from now on a closed window is "left", never a cancel. A window
   * already seen closed (the user closed it after the token, or a COOP-severed handle read closed) has left now.
   */
  protected releasePopup(): void {
    if (this.released) return;
    this.released = true;
    if (this.popupGone) this.markGone();
  }

  /** Whether the vault let the window go (`leave`): no screen can be shown in it any more. */
  protected get windowReleased(): boolean {
    return this.released;
  }

  /** Whether the window said it relayed its answer and closes itself (`relayed`, or `left` after the release). */
  protected get windowClosesItself(): boolean {
    return this.selfClosing;
  }

  /** D990: whether the watch has taken the window as closed (a close it saw, or a COOP deadline that passed). */
  protected get windowSeenClosed(): boolean {
    return this.popupGone;
  }

  /** D990: the window has left (after `released`): once. */
  private markGone(): void {
    if (this.gone || !this.released) return;
    this.gone = true;
    this.windowGone();
  }

  /** D990: whether the window has left after the vault let it go. */
  get windowHasLeft(): boolean {
    return this.gone;
  }

  /** D990: the window has left after the `leave` notice (PendingLogin tells the vault). Never throws. */
  protected windowGone(): void {
    // A link task never lets its window go.
  }

  /** D994 (cut 9): the user is on the way to Google (PendingLogin opens its connections early). Never throws. */
  protected warmForToken(): void {
    // A link task opens nothing early.
  }

  /** Piece 6: the device's passkey sheet is up (PendingLogin starts its settings read). Never throws. */
  protected passkeyPrompted(): void {
    // A link task offers no passkey.
  }

  /** Whether `e` comes from the popup this task answered, on authOrigin. */
  protected fromPopup(e: WindowMessageEvent): boolean {
    return this.helloAccepted && e.origin === this.ctx.env.authOrigin && !!e.source && e.source === this.helloSource;
  }

  /** A link task's popup signal (`google`, `relayed`): the watch only, no progress event. */
  acceptPopupSignal(e: WindowMessageEvent, stage: PopupSignal): boolean {
    if (this.abortError || !this.fromPopup(e)) return false;
    this.notePopup(stage);
    this.ackPopup(stage);
    return true;
  }

  /**
   * D400: tells the popup its signal was taken, so a page that signalled and then leaves (navigates to Google, closes
   * itself) does so only once the vault has it. Only to the popup this task answered, on authOrigin; best effort.
   */
  private ackPopup(stage: PopupSignal): void {
    try {
      (this.helloSource as WindowRef).postMessage({ v: 1, t: 'hana:auth-progress-ack', stage }, this.ctx.env.authOrigin);
    } catch {
      // The popup is gone or navigated cross-origin: it leaves after its own short wait.
    }
  }

  protected check(): void {
    if (this.abortError) throw this.abortError;
  }

  /**
   * A hana:auth-hello (already parsed). Answers with auth-params only once, only while ready, only from authOrigin and
   * only from the right window for the opener mode. Returns true if it answered.
   */
  acceptHello(e: WindowMessageEvent): boolean {
    if (this.abortError || this.helloAccepted || !this.params) return false;
    if (e.origin !== this.ctx.env.authOrigin || !e.source) return false;
    if (this.mode === 'partner') {
      let opener: unknown;
      try {
        opener = (e.source as { opener?: unknown }).opener;
      } catch {
        return false;
      }
      if (opener === null || opener === undefined || opener !== this.ctx.parentWindow) return false;
    } else if (!this.popup || e.source !== this.popup) {
      return false;
    }
    this.helloAccepted = true;
    this.helloSource = e.source;
    const params = this.params;
    // The copies posted are the only ones besides the vault's; structured clone copies them again, so zero after.
    // Piece 6-4: the backup at sign-up, only if the contract's mark was read by now (else never in this sign-in).
    const signup = this.signupGateOpen && this.passkeyOffered && this.emailOffered && !params.task;
    this.signupBackupOffered = signup;
    const message: AuthParams = {
      ...params,
      ...(signup ? { signupBackup: true as const } : {}),
      sessionPublicKey: Uint8Array.from(params.sessionPublicKey),
      salt: Uint8Array.from(params.salt),
      relayKey: Uint8Array.from(params.relayKey),
      ...(params.followKey ? { followKey: Uint8Array.from(params.followKey) } : {}),
    };
    try {
      (e.source as WindowRef).postMessage(message, this.ctx.env.authOrigin);
    } finally {
      zero(message.relayKey, message.salt, message.followKey);
    }
    this.resolveHello?.();
    this.watchPopup();
    return true;
  }

  /**
   * A hana:auth-progress (already parsed) from /login/email: the code was sent. Taken only in a login that offered email,
   * after its hello was answered, from authOrigin and from that same window (a navigation keeps the window). Only a
   * progress event follows; nothing else depends on it.
   */
  acceptProgress(e: WindowMessageEvent, stage: PopupSignal): boolean {
    if (this.abortError || !this.fromPopup(e)) return false;
    // No window of an app without Google goes there: a `google` stage must not start the fetch of Google's keys.
    if (stage === 'google' && !this.googleOffered) return false;
    // D347: every navigation to Google and a self-close, whatever the app offers.
    this.notePopup(stage);
    this.ackPopup(stage);
    // Piece 6: the device's passkey sheet is up: only in a login that offered a passkey (an older page never sends it).
    if (stage === 'passkey') {
      if (!this.passkeyOffered || this.progressed.has(stage)) return false;
      this.progressed.add(stage);
      this.passkeyPrompted();
      this.ctx.progress(stage);
      return true;
    }
    // A chooser (email or a passkey offered): the user may go to Google or to the email step, and the popup says so.
    if (!(this.emailOffered || this.passkeyOffered) || stage === 'relayed' || stage === 'back' || stage === 'left') return false;
    if (stage === 'email_code' && !this.emailOffered) return false;
    if (this.progressed.has(stage)) return false;
    this.progressed.add(stage);
    this.ctx.progress(stage);
    return true;
  }

  protected dropSecrets(): void {
    if (this.params) zero(this.params.relayKey, this.params.salt, this.params.followKey);
    this.params = null;
  }

  /**
   * Instant sign-in (D982 piece 8): settles once no early notice's slot is left empty before the last word
   * (`EarlyDisplay.fillHoles`, bounded); at once without instant sign-in. Never rejects.
   */
  protected windowSlotsFilled(): Promise<void> {
    return Promise.resolve();
  }

  /** The window's `stop` notice for a flow that ends with `err` (a task may word it for the screens it drew). */
  protected stopFor(err: VaultError | null): FollowNotice {
    return err && this.windowStop?.err === err ? this.windowStop.notice : stopNotice(err);
  }

  // ---- one wallet per person: what the partner's page hears of the check ----

  /** Ends the sign-in with a line only the window shows (`forPage` says what the partner's page gets). */
  protected stopWith(windowCode: string, err: VaultError): VaultError {
    this.windowStop = { notice: { t: 'stop', code: windowCode }, err };
    return err;
  }
  protected windowStop: { notice: FollowNotice; err: VaultError } | null = null;

  /** The check before a new wallet stopped this sign-in, or this added sign-in, at least once. */
  protected checked = false;
  /** It has said something about this person's other sign-in. */
  protected told = false;

  /** `forPage`: whether `e` would tell the page how else this person signs in. */
  protected tells(e: VaultError): boolean {
    if (!this.told) return false;
    // The app's own setting, not the person's: its sign-in method was turned off meanwhile.
    if (e.data?.api === '403 login_method_disabled') return false;
    if (TELLS_OF_LINKS.has(e.code)) return true;
    return !this.emailOffered && (TELLS_OF_EMAIL.has(e.code) || (TELLS_OF_EMAIL_UNLESS_API.has(e.code) && e.requestId === null));
  }

  /**
   * What the partner's page gets for a sign-in that failed. Once the check has said something about the person's other
   * sign-in, an error about links or methods would tell the page how else that person signs in (in an app without email
   * login, any error of the email step would). The page then gets the plain cancel, and the window keeps the reason. A
   * window already let go shows nothing, so the page (and the card in it) gets a failure it can show instead. Before the
   * check stopped the sign-in, and so always while it is off, every error is as it was.
   */
  protected forPage(e: unknown): unknown {
    if (!this.checked || !(e instanceof VaultError) || e === this.abortError) return e;
    // The answer to an add was lost: the page has to read the wallet's sign-in methods, and learns nothing of another one.
    if (e.data?.reason === 'link_unknown') return e;
    const tells = this.tells(e);
    let plain: VaultError | null = null;
    if (tells && !this.windowReleased) plain = cancelled();
    else if (tells || e.code === 'api_unavailable') plain = fail('api_unavailable', API_FAILED_MESSAGE).fromRequest(e.requestId);
    else if (this.told && e.data?.reason === 'link_restart') plain = fail('derive_failed', DERIVE_FAILED_MESSAGE).fromRequest(e.requestId);
    if (!plain) return e;
    this.windowStop = { notice: this.stopFor(e), err: plain };
    return plain;
  }

  /** The check before a new wallet now, as the vault's newest GET /v1/app answer says it, else this task's own. */
  protected oneWalletAt(app: AppConfig): boolean {
    return this.ctx.oneWalletNow?.() ?? oneWalletOn(app);
  }

  /** D990: the flow failed; called before its stop is written. Never throws. */
  protected beforeStop(): void {
    // Only a login lets its window go.
  }

  /** Runs `body`; on failure the popup, which waits for the vault's last word, hears why (best effort). */
  protected async withStop<R>(body: () => Promise<R>): Promise<R> {
    try {
      return await body();
    } catch (e) {
      // D990: a `leave` notice still waiting for its banners never goes out after a failure: its slot gets
      // `early_discard` now, so the window reads on to the stop below (no 6 s hole wait).
      this.beforeStop();
      const follow = this.follow;
      if (follow) {
        const err = e instanceof VaultError ? e : null;
        // The stop goes in its slot at once; the channel closes once the window's early slots have no hole before it.
        void Promise.allSettled([follow.notice(this.stopFor(err)), this.windowSlotsFilled()]).finally(() => follow.close());
        this.follow = null;
      }
      throw e;
    }
  }
}

/**
 * Passkey linking piece 4: the `stop` code a passkey wallet's backup window reads (the 6-4 screens): a new sign-in
 * that has a wallet or is in one is its own code (W19), anything else the error's code (D881's lines say what it is).
 */
function backupStopCode(err: VaultError | null): string {
  const reason = err?.code === 'link_refused' ? err.data?.reason : undefined;
  if (reason === 'has_wallet' || reason === 'already_linked') return reason;
  return (stopNotice(err) as { code: string }).code;
}

/** The window's codes for an added sign-in whose address has a wallet here (by the sign-in), and for "again later". */
const takenStop = (added: TokenLoginMethod): string => (added === 'google' ? 'google_has_wallet' : 'email_has_wallet');
const LINK_LATER = 'link_try_later';
/** The window's code where the check stopped an added sign-in; `backup`: on the backup's own screen. */
function linkStopCode(stop: LinkStop, from: ApiError, added: TokenLoginMethod, backup: boolean): string {
  switch (stop) {
    case 'has_wallet':
      return backup ? 'has_wallet' : takenStop(added);
    case 'link_pending':
      return 'link_waits';
    case 'try_later':
      return LINK_LATER;
    case 'unverified':
      return 'link_unverified';
    case 'try_again':
      return backup ? from.code : 'link_try_again';
  }
}
/** A sign-in that can't be added because it has a wallet, or is in one. */
const isTaken = (e: VaultError): boolean => e.code === 'link_refused' && (e.data?.reason === 'has_wallet' || e.data?.reason === 'already_linked');

/** The popup's `stop` notice for a flow that ends with `err`. */
function stopNotice(err: VaultError | null): FollowNotice {
  const code = err && /^[a-z_]{1,64}$/u.test(String(err.code)) ? String(err.code) : 'api_unavailable';
  const at = err?.data?.effectiveAtMs;
  return { t: 'stop', code, ...(typeof at === 'number' && Number.isSafeInteger(at) && at >= 0 ? { effectiveAtMs: at } : {}) };
}

export class PendingLogin extends PopupTask<LoginSuccess> {
  /**
   * Instant sign-in (D982 piece 4b): what this sign-in shows of the wallet before its key arrives (the window's
   * shortened lines, an opted-in page's unconfirmed addresses), driven by the early part's observer; null without an
   * `early` host. Inert unless the early part releases a result. The vault closes it when the sign-in ends.
   */
  readonly display: EarlyDisplay | null;

  constructor(
    ctx: LoginContext,
    mode: LoginMode,
    popupBlocked = false,
    /** `hana.login({method, emailHint})`. */
    private readonly request: LoginRequest = {},
  ) {
    super(ctx, mode, popupBlocked);
    this.display = ctx.early ? new EarlyDisplay(ctx.earlyPort ?? null, ctx.timers, (stage) => ctx.progress(stage)) : null;
    this.start();
  }

  /** D990: the `leave` notice's write, when one was made (its slot is filled before the channel closes). */
  private readonly leaveWrites: EarlyWrite[] = [];
  /** D990: the reserved `leave` slot until it is settled (the notice, or `early_discard`), then null. */
  private leaveSlot: { send(n: FollowNotice): void } | null = null;
  /** Piece 6-4: the later backup this passkey sign-in may offer (its answer read beside the sign-in), and the passkey's id. */
  private backup: { offer: Promise<BackupOffer | null>; credentialId: string; oneWallet: boolean } | null = null;
  /** Piece 6-4: the offer as read when `leave` was written (it rides in `leave`, so the window stays to show it). */
  private leaveBackup: BackupOffer | null = null;
  private leaveTimer: unknown = null;
  /** D1009: the token was read from the relay (the sign-in's step 7 is behind it). */
  private tokenRead = false;

  /**
   * D1009 (quiet sign-in piece 1): a sign-in with no follow-up channel (an env without an email issuer) never writes
   * `leave`: its window closes itself right after it relayed the token. Whether that has happened and the sign-in
   * goes on: the window is no longer in use, so a repeat click on Sign in must join this sign-in, not replace it.
   */
  get windowClosedItselfAfterToken(): boolean {
    return !this.aborted && this.tokenRead && this.follow === null && this.windowClosesItself;
  }

  protected override beforeStop(): void {
    this.settleLeave(null);
  }

  protected override windowSlotsFilled(): Promise<void> {
    return Promise.all([this.display?.fillHoles().catch(() => undefined), fillWriteHoles(this.leaveWrites, this.ctx.timers)]).then(() => undefined);
  }

  protected override windowGone(): void {
    try {
      this.display?.windowGone();
    } catch {
      // Never touches the sign-in.
    }
    try {
      this.ctx.windowLeft?.();
    } catch {
      // Never touches the sign-in.
    }
  }

  /**
   * D990: at the `chain` step, the window may leave when nothing after it can need the window: no link attached (its
   * banner, "Google added to your wallet", is the window's to show), no `at_login` email sheet (shown in the window
   * after the key), and the follow-up channel open (a sign-in without it already closes after the token). The
   * notice's slot is taken now, in order, before any early notice; it is written once the banners read beside the
   * sign-in answered (`settleLeave`). Never throws.
   */
  /**
   * D990: whether the early close is on now: the vault's newest GET /v1/app answer (staff's switch reaches a page
   * already open through the re-read at the sign-in's start), else this sign-in's own answer. Only an exact `false` is
   * off (`earlyCloseOn`).
   */
  private earlyCloseAt(app: AppConfig): boolean {
    return this.ctx.earlyCloseNow?.() ?? earlyCloseOn(app);
  }

  private markLeaveTimedOut(): void {
    try {
      this.ctx.mark?.(LEAVE_TIMED_OUT_MARK);
    } catch {
      // A page without the User Timing API: no mark.
    }
  }

  private leaveAtChain(linked: boolean, banners: Promise<LinkBanner[] | null> | null, app: AppConfig): void {
    try {
      const follow = this.follow;
      // The env's switch (`earlyClose: false` from staff's `early-close:off`): off, the window stays as before D990.
      if (linked || !follow || !banners || this.emailShareOffered || this.aborted || !this.earlyCloseAt(app)) return;
      const slot = follow.reserveIfRoom(LEAVE_RESERVE);
      if (!slot) return;
      this.leaveSlot = slot;
      this.leaveWrites.push(slot.write);
      const armedAt = this.ctx.perfNow();
      const timedOut = (): void => {
        this.leaveTimer = null;
        if (this.leaveSlot === slot) this.markLeaveTimedOut();
        this.settleLeave(null);
      };
      this.leaveTimer = this.ctx.timers.setTimeout(() => {
        this.leaveTimer = null;
        // Fired late (a busy or background page): the banners' answer may already be queued behind this timer. One
        // more task, then settle; an answer that ran meanwhile has settled the slot, and `timedOut` then does nothing.
        // The task is a message, not a timer: a background page would hold a 0 ms timer for a second or more.
        if (this.ctx.perfNow() - armedAt - this.watch.leaveBannersWaitMs >= LEAVE_TIMER_LATE_MS) yieldTask(timedOut, this.ctx.timers);
        else timedOut();
      }, this.watch.leaveBannersWaitMs);
      void banners.then(
        (b) => this.settleLeave(b),
        () => this.settleLeave(null),
      );
    } catch {
      // The window stays, as before D990.
    }
  }

  /**
   * D990: settles the reserved `leave` slot once. With the banners read (an answer, possibly none) while the sign-in
   * is still going, it writes `leave` and lets the window go (`releasePopup`, `windowReleased`). Otherwise (the read
   * failed or took longer than LEAVE_BANNERS_WAIT_MS, the sign-in failed, was cancelled or has already succeeded) the
   * slot gets `early_discard` and the window stays, reading on to the vault's next notice as before D990. Never throws.
   */
  private settleLeave(banners: LinkBanner[] | null): void {
    const slot = this.leaveSlot;
    if (!slot) return;
    this.leaveSlot = null;
    this.leaveSettled = true;
    if (this.leaveTimer !== null) this.ctx.timers.clearTimeout(this.leaveTimer);
    this.leaveTimer = null;
    try {
      if (banners === null || this.aborted || this.leaveClosed) {
        slot.send({ t: 'early_discard' });
        // A window already seen closed shows no banners anyway: while the sign-in goes on it has left, and the card
        // carries the sign-in (no `leave` is written: the read failed or was too slow).
        if (banners === null && !this.aborted && !this.leaveClosed && this.windowSeenClosed) this.letWindowGo();
        return;
      }
      slot.send({ t: 'leave', banners, ...(this.leaveBackup ? { backup: this.leaveBackup } : {}) });
      this.letWindowGo();
    } catch {
      // The slot is refilled with `early_discard` when the channel closes (fillWriteHoles).
    }
  }

  /** D990: from now on a closed window has left (the card shows it); the vault tells the card. Never throws. */
  private letWindowGo(): void {
    this.releasePopup();
    try {
      this.ctx.windowReleased?.();
    } catch {
      // Never touches the sign-in.
    }
  }

  /** D990: the sign-in has its key (or ended): a `leave` not yet written never will be. */
  private leaveClosed = false;
  /** The reserved `leave` slot was settled (`settleLeave`): a banners read can change nothing for it any more. */
  private leaveSettled = false;

  protected run(): Promise<LoginSuccess> {
    const body = () =>
      this.runLogin().catch((e: unknown) => {
        throw this.forPage(e);
      });
    return this.withStop(body).catch((e: unknown) => {
      // D982 piece 4a: every failed exit ends the early part (once).
      this.earlyFailed(e);
      // D995: a failed sign-in's background match ends with it (its answer, if it comes, is dropped), and so does a
      // read of slot 1 nothing waits for any more.
      this.lateStop?.();
      this.matchStop?.();
      this.slot1Stop?.();
      throw e;
    });
  }

  /**
   * D1026: the page's sign-in is answered at the abort, before and after the key alike (what follows the key, a link's
   * read, the window's last word, the address hold, may still wait), except during a safety stop: its
   * `wallet_check_failed` stands and must not be turned into a cancel.
   */
  protected override answersAbortAtOnce(): boolean {
    return !this.stopping;
  }

  /**
   * D982 piece 4a: a cancel, a newer sign-in, a logout or the time limit ends the early part at once, even while the
   * sign-in itself still awaits a request that ignores the abort (its own catch would then come late, or never).
   */
  override abort(err: VaultError): void {
    super.abort(err);
    this.earlyFailed(err);
  }

  /** D982 piece 4a: the vault's page is really going away (`pagehide`, not persisted): the early part reports at once. */
  pageHidden(): void {
    try {
      this.instant?.unload();
    } catch {
      // Never touches the sign-in.
    }
  }

  /**
   * D982 piece 4a: the sign-in is really done (vault.ts, just before `loginProgress: done`): the early part's held
   * outcome (`confirmed`) is told now, never before, since the vault's last steps can still fail.
   */
  earlyDone(): void {
    try {
      this.instant?.done();
    } catch {
      // Never touches the sign-in.
    }
  }

  /** Step 0 (D982): the record write is about to write these chains: this sign-in's early part never confirms them. */
  earlyWriting(chains: Parameters<EarlySignin['writingChains']>[0]): void {
    try {
      this.instant?.writingChains(chains);
    } catch {
      // Never touches the sign-in.
    }
  }

  /** D982 piece 4a: the vault's last steps failed after the key arrived: the early part ends as a failure. */
  earlyFailed(e: unknown): void {
    try {
      this.instant?.fail(e);
    } catch {
      // Never touches the sign-in.
    }
  }

  /** D994 (cut 9): warmForToken ran (once a sign-in). */
  private warmed = false;

  /**
   * Piece 6: this sign-in's passkey settings read (passkey.ts `startSettingsRead`, both providers), started when the
   * window says its device sheet is up, or when the answer arrives; read once more by the check if it failed.
   */
  private passkeySettings: SettingsRead | null = null;

  private passkeySettingsRead(fresh = false): SettingsRead {
    if (!this.passkeySettings || fresh) this.passkeySettings = startSettingsRead(retriedViews(this.ctx, this.abortCtl.signal), this.ctx.config.scopeId, () => this.ctx.clock.now());
    return this.passkeySettings;
  }

  /**
   * Piece 6-4 (D1038, D1034): the backup chosen at sign-up, judged before anything is sent. Only where auth-params
   * offered it, only beside a registering proof (the sign-up), only an email token (email only, the Tech Lead,
   * 2026-12-11) for this session's and this passkey's `signup_backup` nonce, of an address with no wallet that is in no
   * account (`signup_link`'s own refusals, judged first). Null: taken; else the refusal's code for the window.
   */
  private async judgeSignupBackup(token: string, signIn: PasskeySignIn, x: PasskeyRun): Promise<string | null> {
    const { ctx } = this;
    if (!this.signupBackupOffered || signIn.form !== 'registering' || !isJsonFormToken(token)) return 'token_invalid';
    let app: AppConfig;
    try {
      app = await ctx.appConfig();
    } catch {
      return 'api_unavailable';
    }
    const nonce = signupBackupNonceFor(x.session, signIn.sub);
    const who = await new TokenCheck(ctx, app, emailChainOf(ctx), () => undefined).email(token, nonce).catch(() => null);
    if (!who || who.ref.provider !== EMAIL_PROVIDER) return 'token_invalid';
    const scopeId = ctx.config.scopeId;
    try {
      const [view, account] = await Promise.all([ctx.near.identity(scopeId, who.ref.provider, who.ref.sub), ctx.near.account(scopeId, who.ref.provider, who.ref.sub)]);
      if (view.key !== identityKeyHex(scopeId, who.ref.provider, who.ref.sub)) return 'api_unavailable';
      if (view.opened) return 'has_wallet';
      if (view.status !== 'own' || account !== null) return 'already_linked';
    } catch {
      return 'api_unavailable';
    }
    return null;
  }

  protected override passkeyPrompted(): void {
    try {
      if (!this.aborted) void this.passkeySettingsRead();
    } catch {
      // An early read never touches the sign-in: the check reads them itself.
    }
  }

  /**
   * D994 (cut 9): while the user is at Google, open the two connections a Google sign-in first uses when the token
   * arrives, so their DNS, TLS and preflight are not paid on the path to the wallet: the env's second NEAR provider
   * (the first is warm from the scope check), with one request shaped as a `get_config` view (near.ts `warmSecond`),
   * and, in an app with email login, the email issuer, with an `OPTIONS` to google-match's address (issuer.ts `warm`).
   * Both from this frame (a browser keeps a frame's connections apart from the page's) and inside its connect-src as
   * written. Without input: no token, no identity, no app key, no session. Neither answer's body is read, parsed,
   * kept or judged by the vault, and a failure changes nothing; what the browser itself keeps from them is the open
   * connection and its own preflight answers, which is the point. They end with the sign-in (its signal). Once a
   * sign-in.
   */
  protected override warmForToken(): void {
    if (this.warmed) return;
    this.warmed = true;
    try {
      void this.ctx.near.warmSecond(this.abortCtl.signal).catch(() => undefined);
      if (this.emailOffered) void this.ctx.issuer?.warm?.(this.abortCtl.signal).catch(() => undefined);
      // D1006: an app without email login sends the issuer its record once the sign-in has succeeded (D269): the
      // connection and the preflight answer for that address are made ready now, with the same empty request.
      else if (this.recordOffered) void this.ctx.issuer?.warm?.(this.abortCtl.signal, 'google-record').catch(() => undefined);
    } catch {
      // A warm-up never touches the sign-in.
    }
  }

  /**
   * D982 piece 4a: the two providers' reads, shared by the early check, D980's early path and D995's standing read
   * (one request per provider and question, whoever asks; each asker judges by its own rules); null when neither the
   * early check nor the standing read runs.
   */
  private sharedViews: IndependentViews | null = null;
  /** D995: ends this sign-in's background match (`matchLater`), if one runs. */
  private lateStop: (() => void) | null = null;
  /** Ends the newest google-match that runs beside the sign-in (`askMatch`), and the google-record that may follow it. */
  private matchStop: (() => void) | null = null;
  /** D995: the key has arrived and passed its check: the background match can no longer end the sign-in. */
  private keyIn = false;
  /** D1026: the early check stopped the sign-in (decision 15): it ends `wallet_check_failed`, whatever aborts it. */
  private stopping = false;
  /** D979, D995: ends slot 1's read (`earlyAccessRead`) while it runs. */
  private slot1Stop: (() => void) | null = null;
  /** D982 piece 4a: instant sign-in's early check and what follows it, or null (off, or this page stopped). */
  private instant: EarlySignin | null = null;
  /**
   * D994 cut B: the left-hand side of the key's pairing check (core `ckdCheckAhead`: the path's app id and the pinned
   * network key only, nothing secret), computed while NEAR works. `start` is called as the chain step's requests
   * begin and arms one timer (`checkAheadAfterMs`); `stop` (the chain step ended, either way) ends it;
   * `take` gives what there is. Not there in time, or failed: null, and decryptCkd computes it as before. decryptCkd
   * uses it only for exactly this app id and key: a path that moved gets its own, computed then.
   */
  private checkAhead(path: string): { start(): void; stop(): void; take(): CkdCheckAhead | null } {
    const { env, timers } = this.ctx;
    let made: CkdCheckAhead | null = null;
    let timer: unknown = null;
    return {
      start: () => {
        timer = timers.setTimeout(() => {
          timer = null;
          if (this.aborted) return;
          try {
            made = ckdCheckAhead(ckdAppId(env.signer, path), env.ckdNetworkKey);
          } catch {
            made = null;
          }
        }, this.watch.checkAheadAfterMs);
      },
      stop: () => {
        if (timer !== null) timers.clearTimeout(timer);
        timer = null;
      },
      take: () => made,
    };
  }

  private async runLogin(): Promise<LoginSuccess> {
    const { ctx } = this;
    const { env, config } = ctx;
    const timings: Record<string, number> = {};
    let lap = this.startedAt;
    const mark = (name: string) => {
      const t = ctx.perfNow();
      timings[name] = Math.max(0, t - lap);
      lap = t;
    };

    // Step 2: the Google client, checked against the pinned SIGNER and the inlined scope.
    let app: AppConfig;
    try {
      app = await this.appConfigWithRetry();
    } catch (e) {
      this.check();
      throw e instanceof ApiError ? apiErrorToVault(e) : fail('api_unavailable', 'Could not read the app configuration');
    }
    this.check();
    if (app.signer !== env.signer || app.scopeId !== config.scopeId) throw fail('config_mismatch', 'The app configuration does not match this vault');
    // Email is offered only when the app enables it, its scope serves it (the API's `email.aud`, this scope's client)
    // and this env's bundle pins an email issuer. Otherwise the login is batch B's Google login, message for message.
    const emailAud = `email:${config.scopeId}`;
    const emailOn = !!(env.emailIssuerUrl && env.emailIss && ctx.issuer && app.loginMethods?.includes('email') && app.email?.aud === emailAud);
    // The app's settings decide whether Google is offered; an app that has it but lost its client never gets here (the
    // API refuses it). Asked for by name where there is none: refused now, before the window goes anywhere.
    const googleOn = app.google !== null;
    if (this.request.method === 'google' && !googleOn) throw noGoogle();
    // Without Google, email is the only sign-in left: refused too where this env or scope can't serve it.
    if ((this.request.method === 'email' || !googleOn) && !emailOn) throw fail('login_method_unavailable', 'Email sign-in is not available for this app');
    this.emailOffered = emailOn;
    this.googleOffered = googleOn;
    // D269, D270: under token_first every Google login of an env with an email issuer asks for the email; an app
    // without email login sends it to the issuer's directory only (google-record), never to google-match.
    const recordOn = !emailOn && (ctx.googleEmailFlow ?? GOOGLE_EMAIL_FLOW) === 'token_first' && !!(env.emailIssuerUrl && ctx.issuer);
    this.recordOffered = recordOn;
    this.emailShareOffered = app.identityEmail === 'at_login' && !!(env.emailIssuerUrl && ctx.issuer);
    // Piece 6 (D1028): a passkey, only behind every lock (the env's build, the app, the page's SDK; no token method
    // asked for). Asked for by name (piece 6-3) where none is offered: refused as an email request is.
    const passkeyOn = passkeyOffered(env, app, ctx.sdk, this.request.method);
    if (this.request.method === 'passkey' && !passkeyOn) throw fail('login_method_unavailable', 'Passkey sign-in is not available for this app');
    this.passkeyOffered = passkeyOn;
    // Piece 6-4 (D1038): the backup at sign-up (email only) needs both, and the contract's `signup_link`: read now, on
    // both providers, beside the session key and the window's opening; offered only if it said yes by the hello.
    if (passkeyOn && emailOn && ctx.signupLinkOn) {
      void ctx.signupLinkOn().then(
        (on) => {
          this.signupGateOpen = on;
        },
        () => undefined,
      );
    }
    // With a chooser (email or a passkey offered) the user may not go to Google at all.
    const chooser = emailOn || passkeyOn;
    // D979: a login that can only go to Google fetches Google's keys now, while the popup opens and the user is at
    // Google; with a chooser, only once the popup says it is going to Google (notePopup), so an email or a passkey
    // sign-in never contacts Google.
    if (!chooser || this.request.method === 'google') ctx.prefetchJwks?.();
    if (!chooser || this.request.method === 'google') this.warmForToken();
    mark('app');
    const appRtt = ctx.appRtt?.(app);
    if (appRtt !== undefined) timings.appRtt = Math.max(0, appRtt);
    Object.assign(timings, serverDetail('app', app.timings, APP_SERVER_GROUPS));
    // Q7, in the background: settled before the chain step, never an unhandled rejection.
    const scopeStarted = ctx.perfNow();
    const googleScope = app.google ? this.checkGoogleScope(app.google) : null;
    // Email: the scope's email client and the on-chain email keys and policy (email tokens and link tokens), read
    // while the user is at Google or types the code.
    const emailChain: Promise<EmailChain | 'unchecked'> | null = emailOn ? this.readEmailChain(emailAud).catch(() => 'unchecked' as const) : null;
    // Without Google, the registry confirms the scope by its email client, from the read above.
    const scopeCheck = (googleScope ?? this.checkEmailScope(emailChain)).then(
      (problem) => ({ problem, ms: ctx.perfNow() - scopeStarted }),
      () => ({ problem: 'unchecked' as const, ms: ctx.perfNow() - scopeStarted }),
    );

    // D385: a browser that can't make the key gets derive_failed with the reason, not api_unavailable.
    const sessionKey = await newSessionKey().catch((e: unknown) => {
      this.check();
      throw sessionKeyError(e);
    });
    this.check();
    const salt = randomBytes(32);
    const relayKey = randomBytes(32);
    const relayReadKey = randomBytes(32);
    // A passkey sign-in has the channel too: its `passkey_check` answers and `leave` go through it (piece 6).
    const followKey = emailOn || recordOn || passkeyOn ? randomBytes(32) : null;
    try {
      const relayId = relayIdFor(relayReadKey);
      const expiresAtMs = Math.floor(ctx.clock.now()) + Math.min(config.settings.sessionTtlMs, SESSION_TTL_CAP_MS);
      const maxUses = ctx.persistence === 'session' ? 1 : 2;
      const session = { signer: env.signer, scopeId: config.scopeId, sessionPublicKey: sessionKey.publicKey, expiresAtMs, keyIndex: KEY_INDEX, maxUses, salt };
      const nonce = sessionNonce(session);
      // Piece 6: the passkey proof's end time, on the server-corrected clock (PASSKEY_PROOF_TTL_MS, longer than the
      // whole sign-in may last, LOGIN_PENDING_MS): the window's challenge and the vault's proof use this one value.
      const passkeyExpiresAtMs = passkeyOn ? Math.floor(ctx.clock.now()) + PASSKEY_PROOF_TTL_MS : null;
      this.params = {
        v: 1,
        t: 'hana:auth-params',
        pk: config.publishableKey,
        appName: config.appName,
        ...logoOf(env, config.appId, app),
        ...windowOtherApps(readServedOtherApps(app.otherApps) ?? ctx.otherApps?.() ?? null),
        parentOrigin: ctx.parentOrigin,
        ...(ctx.frame ? { frame: ctx.frame } : {}),
        scopeId: config.scopeId,
        signer: env.signer,
        clientId: app.google?.clientId ?? null,
        mode: app.google?.mode ?? null,
        sessionPublicKey: sessionKey.publicKey,
        expiresAtMs,
        salt: Uint8Array.from(salt),
        keyIndex: KEY_INDEX,
        maxUses,
        nonce,
        relayId,
        relayKey: Uint8Array.from(relayKey),
        ...(emailOn
          ? {
              methods: [...(googleOn ? (['google'] as const) : []), 'email', ...(passkeyOn ? (['passkey'] as const) : [])] as LoginMethod[],
              ...(this.request.method ? { method: this.request.method } : {}),
              ...(this.request.emailHint && (this.request.method === undefined || this.request.method === 'email') ? { emailHint: this.request.emailHint } : {}),
              followKey: Uint8Array.from(followKey as Uint8Array),
            }
          : passkeyOn
            ? {
                methods: ['google', 'passkey'] as LoginMethod[],
                // Piece 6-3: the page asked for a passkey by name: the window opens on its passkey step.
                ...(this.request.method === 'passkey' ? { method: 'passkey' as const } : {}),
                followKey: Uint8Array.from(followKey as Uint8Array),
              }
            : {}),
        ...(passkeyExpiresAtMs !== null ? { passkeyExpiresAtMs } : {}),
        ...(recordOn ? { followKey: Uint8Array.from(followKey as Uint8Array), emailRecord: true as const } : {}),
        // D411: an `at_login` app's popup ends on the email sharing sheet instead of closing (only where Hana can read
        // the address: an env with an email issuer).
        ...(this.emailShareOffered ? { emailShare: true as const } : {}),
      };
      // Every login with the follow-up key has the channel (D865): an app without email login (record) too, since a
      // member of an account another app of the scope linked must be asked before its wallet opens.
      if (followKey) this.follow = new FollowChannel(ctx.api, ctx.timers, Uint8Array.from(relayKey), Uint8Array.from(followKey));
      mark('keygen');

      // Step 3: wait for the popup.
      await this.helloSeen;
      this.check();
      this.dropSecrets();
      ctx.progress('popup_connected');
      // With a chooser the user may not go to Google: the popup says so itself (hana:auth-progress), except for
      // `method: 'google'`, which goes straight there.
      if (!chooser || this.request.method === 'google') {
        ctx.progress('google');
        this.progressed.add('google');
      }
      mark('popup');

      // Step 7: the token, through the relay.
      let relayed = await this.popupWait(() => this.readRelay(relayId, relayReadKey, relayKey));
      this.tokenRead = true;
      ctx.progress('token');
      /** The follow-up key of the leg the token came on: the login's, or (D1035) a passkey's other-method leg's. */
      let legFollowKey = followKey;
      /** D1035: the passkey attempt's times, once the sign-in switched to another method. */
      let switched: { attempt: number; choose: number } | null = null;
      // Piece 6: a passkey's answer (readRelay took it only in a login that offered one): its own steps 7 to 10.
      if (isRelayPasskey(relayed.payload)) {
        // Its own residual (piece 6-2), in place of a Google sign-in's `google`: the person at the chooser and on the
        // window's passkey screens, and the relay's legs, once the window's own parts (`passkeyPrompt`: the device's
        // sheets) are out. A passkey record never has Google's or the email step's names, so it fits the port record
        // (core timings.ts LOGIN_TIMING_PASSKEY_ONLY). The vault's own check of the answer falls in `verify`.
        mark('passkey');
        signinMark(SIGNIN_MARKS.token);
        this.answerReached(app);
        this.popupStages(relayed, timings, 'passkey');
        const shareOffered = this.emailShareOffered;
        let other: PasskeyOther;
        try {
          return await this.passkeyLogin(relayed.payload.passkey, { app, scopeCheck, sessionKey, session, passkeyExpiresAtMs: passkeyExpiresAtMs as number, timings, mark, lap: () => lap, firstBackup: relayed.payload.backup ?? null });
        } catch (e) {
          if (!(e instanceof PasskeyOther)) throw e;
          other = e;
        }
        // D1035 (the Tech Lead, 2026-12-11): "Use another way" after a `passkey_check`. The sign-in goes on as a fresh
        // one by Google or email, on a leg of its own (core `passkeySwitchLeg`: a first slot and a follow-up channel no
        // slot of the passkey's attempt used). Nothing of the attempt is carried over: its answers, proof, identity,
        // removal read and notices were judged inside `passkeyLogin` and are dropped with it; the token is checked from
        // scratch below against the login's own session nonce, exactly as a first answer would be. A passkey answer on
        // the leg is refused (`passkeySwitched`), and a second switch can't happen (the leg has no passkey step).
        const leg = passkeySwitchLeg(followKey as Uint8Array, other.atSlot);
        this.passkeySwitched = true;
        this.emailShareOffered = shareOffered;
        this.follow?.close();
        // The leg's channel only where a Google or email sign-in of this app has one (email, or a record); else, as for a
        // first Google answer in such an app, none (below).
        this.follow = emailOn || recordOn ? new FollowChannel(ctx.api, ctx.timers, Uint8Array.from(relayKey), Uint8Array.from(leg.followKey)) : null;
        legFollowKey = emailOn || recordOn ? leg.followKey : null;
        if (!legFollowKey) leg.followKey.fill(0);
        // The record holds the passkey's stages or Google's and email's, never both (core timings.ts): the attempt's
        // time (its sheets and its residual) is added to the chosen method's residual below, its `choose` to the leg's.
        switched = { attempt: (timings.passkeyPrompt ?? 0) + (timings.passkey ?? 0), choose: timings.choose ?? 0 };
        delete timings.passkeyPrompt;
        delete timings.passkey;
        delete timings.choose;
        try {
          relayed = await this.popupWait(() => this.readRelay(leg.id, leg.readKey, relayKey));
        } finally {
          leg.readKey.fill(0);
        }
        this.check();
        // The page heard `token` for the passkey's answer, then (maybe) `google` or `email_code`: the leg's token is
        // told too, so the last stage before `chain` is `token` again.
        ctx.progress('token');
        // readRelay already refuses it once switched (`passkeySwitched`); kept for the type.
        if (isRelayPasskey(relayed.payload)) throw fail('token_invalid', 'The sign-in answer was refused');
      }
      // A token in a login whose channel only the passkey needed (no email, no record): the window keeps no follow-up
      // mode for it (auth/login-page.ts), so the vault writes nothing to it either, exactly as before piece 6.
      if (passkeyOn && !emailOn && !recordOn && this.follow) {
        this.follow.close();
        this.follow = null;
      }
      // The record holds the times of the token the wallet opens with: a leg starts again from here, with the time of the
      // one before it in its first stage.
      const before = { lap, timings: { ...timings } };
      const run: Omit<TokenRun, 'firstLeg'> = {
        app,
        recordOn,
        emailChain,
        scopeCheck,
        sessionKey,
        session,
        nonce,
        relayKey,
        timings,
        mark,
        add: (name) => {
          const t = ctx.perfNow();
          timings[name] = (timings[name] ?? 0) + Math.max(0, t - lap);
          lap = t;
        },
        lap: () => lap,
      };
      for (let legs = 0; ; legs++) {
        mark('google');
        /** D1088: the answer reached the vault (the start of `verify`): the `early` timing counts from here. */
        const answerAt = lap;
        signinMark(SIGNIN_MARKS.token);
        if (legs === 0) this.answerReached(app);
        this.popupStages(relayed, timings, 'google');
        if (switched) {
          timings.google = (timings.google ?? 0) + switched.attempt;
          if (switched.choose > 0) timings.choose = (timings.choose ?? 0) + switched.choose;
        }
        // An email login never went to Google: the same residual is the relay's network legs (timings.ts `emailRelay`).
        const token = relayed.payload as RelayTokenPayload;
        if (isJsonFormToken(token.idToken) && timings.google !== undefined) {
          timings.emailRelay = timings.google;
          delete timings.google;
        }
        let other: OtherSignIn;
        try {
          return await this.tokenLogin(token, legFollowKey, answerAt, { ...run, firstLeg: legs === 0 });
        } catch (e) {
          if (!(e instanceof OtherSignIn)) throw e;
          other = e;
        }
        // The person goes on with the other sign-in, in the same window: a fresh sign-in on a leg of its own, as after a
        // passkey (D1035 above): nothing of the attempt is carried over, and its token is checked from scratch against
        // the login's own session nonce. Nothing was sent to NEAR for the attempt, so the session is still unused.
        if (!legFollowKey) throw cancelled();
        const leg = passkeySwitchLeg(legFollowKey, other.atSlot);
        this.legEnded();
        this.passkeySwitched = true;
        this.follow?.close();
        this.follow = new FollowChannel(ctx.api, ctx.timers, Uint8Array.from(relayKey), Uint8Array.from(leg.followKey));
        if (legFollowKey !== followKey) legFollowKey.fill(0);
        legFollowKey = leg.followKey;
        for (const k of Object.keys(timings)) delete timings[k];
        Object.assign(timings, before.timings);
        lap = before.lap;
        try {
          relayed = await this.popupWait(() => this.readRelay(leg.id, leg.readKey, relayKey));
        } finally {
          leg.readKey.fill(0);
        }
        this.check();
        // One change too many. The window is on this leg by now and reads nothing else, and what is written there lasts
        // two minutes: so it is told here, right after its answer, never on the leg before or while its person is away.
        if (legs >= OTHER_LEGS_MAX) throw this.stopWith('api_unavailable', cancelled());
        ctx.progress('token');
        if (isRelayPasskey(relayed.payload)) throw fail('token_invalid', 'The sign-in answer was refused');
      }
    } finally {
      zero(salt, relayKey, relayReadKey, followKey);
    }
  }

  /** One sign-in's attempt is over and the person goes on with the other sign-in: nothing of it reaches the next. */
  private legEnded(): void {
    this.lateStop?.();
    // Its google-match too: a sign-in the person left is never recorded as one to this app afterwards.
    this.matchStop?.();
    this.slot1Stop?.();
    this.settleLeave(null);
    this.earlyFailed(new VaultError('login_cancelled', 'The sign-in goes on with another method'));
    this.instant = null;
    this.matched = null;
    this.aheadMember = null;
    this.lateNotSilent = false;
    this.wordForgotten = false;
    this.wordNonce = null;
    this.noticed = null;
    this.leaveSettled = false;
    for (const k of Object.keys(this.matchDetail)) delete this.matchDetail[k];
  }

  /**
   * Steps 7 to 11 of a sign-in by Google or email, from its token (checked here first): google-match, the path, the
   * chain, the key and the window's last word. Throws OtherSignIn when the person goes on with the other sign-in.
   *
   * The check before a new wallet ("one wallet per person", `oneWallet: true` in GET /v1/app): a Google sign-in with no
   * wallet yet is sent at once, `ahead` of google-match, which runs beside it. The window leaves early only once the
   * match said `clear`; else it stays until the login succeeded. A refusal of the login (`NewWalletRefused`) is acted on
   * (`refused`) and the same login sent again, with the same session and tokens. A person whose wallet is already open
   * waits for nothing more than without the check, and without the check everything is as it was before it.
   */
  private async tokenLogin(relayedToken: RelayTokenPayload, legFollowKey: Uint8Array | null, answerAt: number, x: TokenRun): Promise<LoginSuccess> {
    const { ctx } = this;
    const { env, config } = ctx;
    const { app, recordOn, emailChain, scopeCheck, sessionKey, session, nonce, relayKey, timings, mark } = x;
    const { expiresAtMs, maxUses, salt } = session;
    const emailOn = this.emailOffered;
    const commitment = { scopeId: config.scopeId, sessionPublicKey: Array.from(sessionKey.publicKey), expiresAtMs, keyIndex: KEY_INDEX, maxUses, salt: Array.from(salt) };
    const verify = new TokenCheck(ctx, app, emailChain, () => this.check());
    // D979: slot 1's access token (google-match's input, when the popup sent it there) is read beside the ID token's
    // check, only where matchGoogle would read it; its value is used there, after the check passed. A failed check
    // stops the read (its own controller) and drops whatever it read.
    const accessRead = this.earlyAccessRead(emailOn, relayedToken, relayKey, legFollowKey);
    // Step 7: who signed in (never the API's word), then (email on, a Google token) google-match and its case.
    let who: Who;
    try {
      who = await verify.first(relayedToken, nonce);
    } catch (e) {
      accessRead?.stop();
      throw e;
    }
    // D982 piece 4a: the early check starts now, beside the rest of the sign-in, from the checked token's identity;
    // nothing below waits for it. Off unless this sign-in's GET /v1/app said `earlyAddresses: true`.
    const signedIn = who;
    // Not on a leg after a change to the other sign-in: the page was told of the first one's end.
    this.instant = x.firstLeg ? this.startEarly(app, who, sessionKey, { expiresAtMs, maxUses, salt }) : null;
    const instant = this.instant;
    let link: LinkPlan | null = null;
    // D438: an email login's own sealed address rides beside its token; a Google one comes from google-match below,
    // or from token_first's google-record after the login.
    let sealedEmail: string | null = who.ref.provider === EMAIL_PROVIDER ? (relayedToken.sealedEmail ?? null) : null;
    /** D980: the path reads started beside google-match, kept only if its answer leaves them valid (below). */
    let early: EarlyPath | null = null;
    /** D995: this sign-in went ahead without waiting for google-match: its background match, and the banners read begun with it. */
    let late: LateMatch | null = null;
    let ahead: Ahead | null = null;
    /** The check before a new wallet, for this whole sign-in (staff's switch, or a login that was refused by it). */
    const oneWallet = this.oneWalletAt(app);
    /** google-match beside this sign-in, and whether its answer was acted on. */
    let ask: MatchAsk | null = null;
    let asked = false;
    if (who.ref.provider === 'google' && emailOn && this.follow) {
      const google = who;
      // D995 (sign-in step 4): both providers are asked about this identity now (the early check's own two reads
      // when it runs: no request more); null when this sign-in can't go ahead whatever they say (the staff switch
      // off, a `caseB` proof, an env with one provider): then nothing is asked and everything is as before D995.
      ahead = this.startAhead(app, google, relayedToken);
      const started = this.startEarlyPath(google.ref, ahead?.account ?? null);
      const noticesBefore = this.follow.noticesSent;
      const stood: Standing | null = ahead !== null ? await this.standingInTime(ahead.standing, accessRead?.read ?? null) : null;
      if (ahead) timings.standing = Math.max(0, ctx.perfNow() - ahead.at);
      // The switch once more, at the decision: staff's off that landed while the providers answered counts.
      const allowed = ahead !== null && stood === 'ahead' && !this.aborted && this.lateMatchAt(app);
      // D1043, confirm or forget: a remembered `silent` is used for this one sign-in. Before going ahead on it the
      // word is replaced, in this page and in the store, by this sign-in's own marker, and that write is waited for
      // (bounded): if the store can't record it, the sign-in waits for the match instead. Only this sign-in's own
      // background match, answering `linked` and Google-hosted, writes the word back, over that very marker
      // (`matchLater`). A match that never answers (the issuer down or slow, another account's access token, no
      // access token, a cancel, a newer sign-in, the page closed) leaves it forgotten: the next sign-in waits.
      const used = allowed && ahead?.member?.how === 'silent' ? await this.useWord(google.ref, { root: ahead.member.root, linkId: ahead.member.linkId, how: 'silent' }) : true;
      const goAhead = allowed && used && !this.aborted;
      // D1010: why this sign-in waits, as a mark (names only; decides nothing: `goAhead` above is the decision).
      const why: WaitWhy | null = goAhead ? null : stood === null ? this.notAskedWhy(app, relayedToken) : stood !== 'ahead' ? stood : this.aborted ? 'aborted' : !used ? 'wordUnwritten' : 'switchedOff';
      if (why) this.markLate(LATE_MATCH_WHY_MARKS[why]);
      // D1010: a sign-in cancelled during the wait ends here, with the cancel's own error. Before, the code went
      // on to google-match with an aborted signal and relied on `fetch` refusing to send it.
      this.check();
      if (ahead && goAhead) {
        // Both providers say this Google identity has its own opened wallet and the device's pin names no other
        // root: google-match can change nothing for it (it attaches a link only for an identity without a wallet),
        // so the sign-in goes on now and the match runs beside it, with `link: false` (no link token, no mail, no
        // screen). The same identity, no link, no notice: the early path reads stay valid by construction.
        // D1043: or both providers say it is an active member of the root this device's pin names, and this
        // browser remembers the word this very link's notice has (standing.ts `judgeMember`): the match can attach
        // no link for a member either, and its only other use, the notice's wording, is known. Everything after
        // this point is as for a member that waited: the path confirmed on both providers, the pin, the notice.
        this.markLate(LATE_MATCH_MARKS.ahead);
        this.aheadMember = ahead.member;
        if (ahead.member) this.markLate(LATE_MATCH_MARKS.aheadMember);
        late = this.matchLater(google, relayedToken, commitment, accessRead, timings);
        early = started;
      } else {
        // Not qualified, or no answer in time: google-match is waited for, exactly as before D995. Never switched
        // later (a provider's answer after this point changes nothing for this sign-in). `ahead` stays only for the
        // banners read it began (cut A, below); nothing else of it is read again.
        if (ahead) this.markLate(LATE_MATCH_MARKS.waited);
        const first = this.askMatch(google, relayedToken, commitment, accessRead);
        if (oneWallet && isPlainGoogleAnswer(relayedToken) && (await this.newBefore(started, first))) {
          // No wallet yet: the sign-in goes on beside the match, and its own answer says whether one may open.
          ask = first;
          early = started;
        } else {
          const decided = await this.matchGoogle(who, relayedToken, commitment, verify, nonce, first);
          asked = true;
          who = decided.who;
          link = decided.link;
          sealedEmail = decided.sealedEmail;
          // Kept only when google-match answered (`matched`), the identity is the same, no link is attached and no
          // screen was shown: anything else (a switch to email, a link, a failure, the user's answer) reads again after.
          if (this.matched !== null && decided.who === google && decided.link === null && this.follow?.noticesSent === noticesBefore) early = started;
        }
      }
    }
    mark('verify');
    // D994: google-match as the browser saw it (details inside `verify`; none when it didn't run).
    Object.assign(timings, this.matchDetail);

    // Step 8: the only path this session ever uses, in a scope the registry confirmed.
    const scope = await scopeCheck;
    this.check();
    timings.scopeCheck = Math.max(0, scope.ms);
    mark('scopeWait');
    if (scope.problem === 'unchecked') throw fail('api_unavailable', 'Could not check the app’s scope on NEAR', { reason: 'scope_unchecked' });
    if (scope.problem === 'mismatch') throw fail('config_mismatch', 'The app’s scope does not match the on-chain registry', { reason: 'scope_mismatch' });
    const sessionHash = sessionHashOf(session);
    const st: TokenRound = { who, link, sealedEmail, ask, asked, ahead: false, noGoogleHere: false, addressAgain: false, refusals: 0 };
    const once = { walletCheck: false };
    let path = '';
    let linkedRef: IdentityRef | null = null;
    let chain!: LoginChain;
    let appKey!: ReturnType<typeof newAppKey>;
    let pairing!: ReturnType<PendingLogin['checkAhead']>;
    let result!: CkdResult;
    /** What the path below was computed for: a login sent again for the same identity and link keeps it. */
    let pathFor: { who: Who; link: LinkPlan | null } | null = null;
    /** D990: the banners the `leave` notice carries (no link only). */
    let leaveBanners: Promise<LinkBanner[] | null> | null = null;
    /** No wallet yet (nor a link to one): its login may be refused, so the window stays for what comes then. */
    let fresh = false;
    /** The window and the early results were let go (once a sign-in, or never: then at its success). */
    let letGo = false;
    for (let round = 1; ; round++) {
      if (!pathFor || pathFor.who !== st.who || pathFor.link !== st.link) {
        who = st.who;
        link = st.link;
        linkedRef = null;
        leaveBanners = null;
        fresh = false;
        if (link) {
          // An app without email login never hears that there is an email sign-in to link.
          if (this.emailOffered) ctx.progress('linking');
          // An app without email login reads the email keys only here, for a link its person just chose.
          const judged = await this.judgeLink(who, link, sessionHash, emailChain ? verify : new TokenCheck(ctx, app, emailChainOf(ctx), () => this.check()));
          path = loginPath(config.scopeId, judged.pathIdentity.provider as 'google' | 'email', judged.pathIdentity.sub, KEY_INDEX);
          linkedRef = judged.joiner;
        } else {
          // D980: the early reads only while fresh enough (EARLY_PATH_MAX_AGE_MS from their start).
          const reads = early && ctx.perfNow() - early.at <= EARLY_PATH_MAX_AGE_MS ? early : null;
          // Cut A (D995, 2026-12-09): the banners read for `leave` is begun before the path read answers, for every
          // sign-in: the one the token's arrival began (`startAhead`; kept after an awaited match too) while it is this
          // identity's and fresh, else one begun now, beside the path read, under the same conditions (`bannersBeside`).
          const beside = ahead && ahead.banners && sameRef(ahead.who.ref, who.ref) && ctx.perfNow() - ahead.at <= EARLY_PATH_MAX_AGE_MS ? ahead : this.bannersBeside(app, who);
          const self = who;
          const own = await this.ownPath(who.ref, reads).catch((e: unknown) => {
            throw this.linkWaiting(e, self);
          });
          path = own.path;
          fresh = own.view.status === 'own' && !own.view.opened;
          // D990: the wallet's banners for the `leave` notice, read beside the rest (settled: never an unhandled rejection).
          // A failed read is null: the window then stays (its link banners, a security notice, come with the last word).
          // D995: a read begun earlier is used only when it was made (the pin named no other root), is for this very path
          // and identity, and is fresh (EARLY_PATH_MAX_AGE_MS from its start); else it is read now, as before.
          const begun = beside && beside.banners && beside.path === path && sameRef(beside.who.ref, who.ref) && ctx.perfNow() - beside.at <= EARLY_PATH_MAX_AGE_MS ? beside.banners : null;
          // A failed read is made once more, for every sign-in (D995 item 17, 2026-12-09; before, only for one that went
          // ahead): one view call more, under the same conditions, inside `leaveAtChain`'s wait (leaveBannersWaitMs).
          // Two failures keep the window, as one did. A read not made (the pin named another root) is made now.
          // No second read once its answer could not be used: the sign-in ended (a cancel, a failure), the key arrived,
          // or the `leave` slot is settled (the wait ran out).
          const readOnce = (): Promise<LinkBanner[] | null> => (this.aborted || this.leaveClosed || this.leaveSettled ? Promise.resolve(null) : accountBanners(ctx, self, own.path, null, null).catch(() => null));
          const readNow = (): Promise<LinkBanner[] | null> => accountBanners(ctx, self, own.path, null, null).catch(readOnce);
          leaveBanners = this.follow && !this.emailShareOffered && this.earlyCloseAt(app) ? (begun ? begun.then((b) => (b === 'failed' ? readOnce() : (b ?? readNow()))) : readNow()) : null;
          // D865: an active member's own notice, before anything opens the shared wallet, from the view that path came
          // from (D962: no second read that could fail and skip it).
          await this.memberNotice(who, path, own.view, reads);
          // Piece 6-5b: a backup of a wallet made with a passkey is told of the passkey's waiting removal, and may stop it.
          await this.backupRemoval(who, path, own.view, app);
        }
        // D263: a silent change of the root this device last opened for this identity, other than a link activating
        // (own → member, confirmed on both providers above), is confirmed on both providers again.
        await this.checkPin(who.ref, pathOwner(path) as IdentityRef);
        pathFor = { who: st.who, link: st.link };
      }
      // An app without email login, a new wallet: the match runs beside the sign-in, not a record after it.
      if (oneWallet && fresh && recordOn && !st.ask && !st.asked && who.ref.provider === 'google' && relayedToken.access === 'follow') {
        st.ask = this.askMatch(who, relayedToken, commitment, this.earlyAccessRead(true, relayedToken, relayKey, legFollowKey));
      }
      st.ahead = oneWallet && fresh && who.ref.provider === 'google' && st.ask !== null && !st.asked && st.ask.settled === null;

      // Step 9: the chain.
      // Again only after `linking`, which an app without email login never hears.
      if (round === 1 || (link && this.emailOffered)) ctx.progress('chain');
      const linked = link !== null;
      const goOn = (inFlight: boolean): void => {
        if (letGo) return;
        letGo = true;
        if (inFlight) {
          // D990: the window may leave.
          this.leaveAtChain(linked, leaveBanners, app);
          // Instant sign-in: the window this sign-in may show early lines in (the display; a link closes it).
          this.display?.atChain(this.follow, { linked });
        }
        // D982's one rule: the early result is let through only for this path, with no link and the token's own identity.
        // A throwing early part never fails the sign-in.
        try {
          instant?.atChain({ path, linked, sameIdentity: sameRef(st.who.ref, signedIn.ref) });
        } catch {
          // Nothing is let through.
        }
      };
      /** This round's login has not answered yet. */
      let inFlight = true;
      const newWallet = oneWallet && fresh;
      if (newWallet && !letGo && st.asked && this.matched?.check === 'clear') this.markLate(NEW_WALLET_MARKS.clear);
      if (!newWallet || (st.asked && this.matched?.check === 'clear')) goOn(true);
      else if (st.ask && !st.asked) {
        void st.ask.sealed.then(() => {
          const got = st.ask?.settled?.got;
          if (inFlight && !this.aborted && got && got !== 'account_mismatch' && got.check === 'clear') {
            this.markLate(NEW_WALLET_MARKS.clear);
            goOn(true);
          }
        });
      }
      const prepStarted = ctx.perfNow();
      appKey = newAppKey();
      const { pk1, pk2 } = appKey.publicKey.AppPublicKeyPV;
      timings.chainPrep = ctx.perfNow() - prepStarted;
      pairing = this.checkAhead(path);
      chain = new LoginChain(ctx, () => this.check(), this.abortCtl.signal, timings, {
        sessionKey,
        path,
        maxUses,
        expiresAtMs,
        tokenExpMs: who.expMs,
        pk1,
        pk2,
        link: link ? { jwt: link.token, immediate: link.immediate } : null,
        once,
        body: {
          jwt: who.token,
          sessionPublicKey: Array.from(sessionKey.publicKey),
          expiresAtMs,
          salt: Array.from(salt),
          keyIndex: KEY_INDEX,
          maxUses,
          signature: [],
          pk1,
          pk2,
          ...(link ? { linkJwt: link.token, linkImmediate: link.immediate } : {}),
          ...(st.ahead ? { ahead: true as const } : {}),
          ...(st.noGoogleHere && (link !== null || isJsonFormToken(who.token)) ? { noGoogleHere: true as const } : {}),
        },
      });
      // D994 cut B: the pairing check's left-hand side is computed during this wait (`pairing.stop`: a chain step that
      // ended computes nothing afterwards).
      pairing.start();
      if (newWallet) this.markLate(NEW_WALLET_MARKS.sent);
      try {
        // The split flow opens no new wallet (the API refuses one there): only POST /v1/login does.
        result = await (ctx.flow === 'split' && !link && !fresh ? chain.split() : chain.combined()).finally(pairing.stop);
        this.check();
        inFlight = false;
        goOn(false);
        break;
      } catch (e) {
        inFlight = false;
        if (oneWallet) this.pendingTells(e);
        if (!(e instanceof NewWalletRefused)) throw e;
        this.markLate(NEW_WALLET_MARKS.refused);
        const google = st.who;
        await this.refused(
          e.refusal,
          st,
          () => (this.follow && ctx.issuer && legFollowKey && google.ref.provider === 'google' && (relayedToken.accessToken || relayedToken.access === 'follow') ? this.askMatch(google, relayedToken, commitment, this.earlyAccessRead(true, relayedToken, relayKey, legFollowKey)) : null),
          (first) => this.matchGoogle(google, relayedToken, commitment, verify, nonce, first),
          (token) => verify.email(token, nonce),
        );
        x.add('verify');
      }
    }
    mark('chain');
    // A match that ran beside the login: its round trip as the browser saw it, if it has answered by now.
    if (st.ask) Object.assign(timings, this.matchDetail);
    who = st.who;
    link = st.link;
    sealedEmail = st.sealedEmail;
    // A match still beside the sign-in brings only the sealed address from here on, within the record's own bound.
    const beside = st.ask && !st.asked ? this.askBeside(st.ask) : null;
    if (beside && emailOn) late = beside;

    // Step 10: decrypt with the pairing check against the pinned key, for the path the vault computed (a link that
    // changed meanwhile moved the session's path: re-read once, D-spec "Sessions"; only a move back to the identity's
    // own path is taken, D962).
    let s: Bytes;
    let pathMoved = false;
    // D994 cut B: the check's left-hand side for `path`, if it was ready; for a moved path decryptCkd ignores it.
    const side = pairing.take();
    try {
      s = decryptCkd(result, appKey.a, ckdAppId(env.signer, path), env.ckdNetworkKey, side);
    } catch {
      const moved = link ? null : await this.movedPath(sessionKey, who.ref, path);
      this.check();
      if (!moved) throw fail('pairing_failed', 'The key failed its check against the pinned network key');
      // D962: a path that moved to another identity's wallet (a link that took effect meanwhile, or a primary RPC
      // that said "own" at first) would open that shared wallet without the member's notice. Refuse instead, before
      // the key is read: the next sign-in reads the member view and asks.
      if (!sameRef(pathOwner(moved) as IdentityRef, who.ref)) {
        throw fail('api_unavailable', 'The wallet this sign-in opens changed during the sign-in; try again', { reason: 'identity_unchecked' });
      }
      try {
        s = decryptCkd(result, appKey.a, ckdAppId(env.signer, moved), env.ckdNetworkKey, side);
        path = moved;
        pathMoved = true;
      } catch {
        throw fail('pairing_failed', 'The key failed its check against the pinned network key');
      }
    }
    const prk = extractPrk(s);
    try {
      const addresses = deriveWalletAddresses(prk);
      mark('decrypt');
      // D995: from here the background match can no longer end this sign-in (`matchLater`, a storage failure in slot 1).
      this.keyIn = true;
      // D982 piece 4a: the key's addresses against the early check's, on the same path only; its requests run in the
      // background. Only a mismatch on a chain the partner's page was sent stops the sign-in (decision 15): the
      // reports first (bounded), then the session revoked, then `wallet_check_failed`.
      // The display first holds the key's own addresses (it compares them itself and sends nothing new from here on),
      // then the early part decides; a held outcome's window state follows at once.
      this.display?.keyArrived({ stellar: addresses.stellar, evm: addresses.evm, near: addresses.near });
      let earlyEnd: EarlyOutcome | null = null;
      try {
        earlyEnd = instant?.settle({ path, pathMoved, addresses }) ?? null;
      } catch {
        earlyEnd = null;
      }
      this.display?.settled(earlyEnd);
      const stop = earlyStop(earlyEnd);
      if (stop) await this.earlyStopped(stop, chain, prk);
      const linked = linkedRef ? await this.madeLink(linkedRef, link as LinkPlan) : null;
      // D1026: a sign-in ended meanwhile (a sign-out) pins nothing and records no sign-in with the issuer.
      this.check();
      // In the background (memory at once, storage after): the login never waits on IndexedDB for it.
      // D1043: then the word beside it, remembered or forgotten by how this sign-in's member notice was worded.
      void this.writePin(who.ref, pathOwner(path) as IdentityRef).then(() => this.writeWord(who.ref));
      // token_first in an app without email login: the access token is in slot 1, for the directory only (D269).
      // Only once /v1/login has opened the session and the key passed its check, so a refused, failed or cancelled
      // login is never recorded as a login to this app; in the background, never awaited by the login.
      const sealedEmailLater = beside && !emailOn ? beside.later : recordOn && !st.ask && legFollowKey && who.ref.provider === 'google' && relayedToken.access === 'follow' ? this.recordGoogle(who, commitment, relayKey, legFollowKey) : null;
      // D990: the wallet is ready: a `leave` still waiting for its banners is not sent now (the window stays for the
      // last word, as before D990).
      this.leaveClosed = true;
      this.settleLeave(null);
      // Instant sign-in: the window's early lines end (confirmed, or back to the plain wait) before the last word. D990:
      // a window that has left waits for nothing.
      if (!this.windowHasLeft) await this.display?.beforeLastWord();
      this.check();
      this.afterword(who, path, linked);
      const supportId = pathMoved ? null : chain.supportId;
      // D982 piece 4c: the record write this sign-in may make once it is done (early-write.ts), or null.
      let earlyWrite: EarlyWritePlan | null = null;
      try {
        earlyWrite = instant?.writePlan() ?? null;
      } catch {
        earlyWrite = null;
      }
      // D995, the bounded hold: the wallet is ready and the window has had its last word, but this sign-in's
      // background match has not answered, in an app that asks for the address on request: the result is held for
      // it, ADDRESS_HOLD_MS at most, so that a page that reloads or leaves the moment `login()` resolves does not
      // leave the session without its sealed address. Nothing is held in the usual sign-in (the match answered long
      // before the key), in an app whose setting is off, or in an `at_login` app (the vault waits for the address
      // itself before its sheet, `loginEmailShare`). An abort ends the hold at once and the sign-in as any abort
      // after the key does.
      if (late && !late.answer && app.identityEmail === 'on_request') {
        await this.holdForAddress(late);
        this.check();
      }
      const earlyMs = this.earlyMs(instant, answerAt);
      const lookupTimings = lookupDetail(instant?.lookupTiming);
      return {
        earlyWrite,
        ...(earlyMs !== null ? { earlyMs } : {}),
        ...(Object.keys(lookupTimings).length > 0 ? { lookupTimings } : {}),
        prk,
        addresses,
        path,
        expiresAtMs,
        maxUses,
        sessionKey,
        timings,
        markedAt: x.lap(),
        identity: { provider: who.ref.provider, sub: who.ref.sub },
        linked,
        supportId,
        // D995: the background match's sealed address, when it has answered by now (it nearly always has: the
        // match takes about 2 s, the key about 7; else the hold above waited for it); else the vault attaches it
        // when it comes (`lateMatch`).
        sealedEmail: sealedEmail ?? late?.answer?.sealedEmail ?? null,
        sealedEmailLater: sealedEmailLater ?? (late && !late.answer ? late.later : null),
        lateMatch: sealedEmailLater === null && late !== null && !late.answer,
        emailShare: this.emailShareOffered,
        popup: (this.helloSource as WindowRef | null) ?? null,
      };
    } catch (e) {
      prk.fill(0);
      throw e;
    }
  }

  /**
   * Piece 6 (docs/passkey-spec.md 6.4 "The vault"): steps 7 to 10 of a passkey sign-in, from the passkey's first answer.
   *
   * 7. The answer checked (passkey.ts `checkPasskeyAnswer`: the settings, the record and the identity on both
   *    providers, the proof built from the vault's own claims and verified, the identity's removal read). Anything
   *    short of `ok` is told to the window (`passkey_check`) before anything is sent; the window answers with another
   *    passkey answer (try again, or a registering Continue), with `keep` after a waiting removal (go on), with
   *    `other` after "not ready" ("Use another way", D1035: PasskeyOther, the caller goes on by Google or email), or with `{error}` (the
   *    sign-in ends). At most PASSKEY_NOTICES_MAX notices.
   * 8. The path: the passkey identity's own (`{scope}#passkey#{sub}#0`; a passkey is only ever a root), the device's
   *    pin checked, the banners read for `leave`.
   * 9. The chain: always POST /v1/login (never the split flow, whatever `loginFlow` says), the session key's counter-1
   *    signature over the passkey CKD payload (it covers the proof's exact text); recovery as for a token.
   * 10. The key: decrypted under the pairing check for that path; no moved path is taken (a passkey has no link to move it).
   *
   * Instant sign-in (D1088, option A of the passkey study): the same early part as a token's (early-signin.ts), started
   * once the answer passed step 7 and every notice it led to was answered (decision 4: nothing early while a removal
   * of the passkey waits, even after "keep", and then no record write; a removed passkey never gets this far), from the passkey's own
   * identity and the exact proof text /v1/login gets; since D1152 its lookup alone leaves with the answer, beside the
   * check, held until the check passes for that exact proof (early-held.ts; dropped unseen otherwise). The one rule at `chain` as for a token: the passkey's own path, no
   * link (a sign-up carrying its backup counts as a link: nothing early, no record write); the key compared and, on a
   * mismatch the page was sent, the sign-in stopped (decision 15); the record written after the key (early-write.ts).
   * No email: a passkey sign-in has none.
   */
  private async passkeyLogin(first: RelayPasskeyAnswer, x: PasskeyRun): Promise<LoginSuccess> {
    const { ctx } = this;
    const { env, config } = ctx;
    const { timings, sessionKey } = x;
    /** D1088: the answer reached the vault (the start of `verify`): the `early` timing counts from here. */
    const answerAt = x.lap();
    // Nothing of the email sharing sheet: a passkey sign-in has no address to share, so the window may leave at the chain.
    this.emailShareOffered = false;
    const nonce = passkeySessionNonce(x.session);
    // D1152 (amends D1088): the early lookup leaves now, beside the vault's own check of this answer, and is held: its
    // answer goes to the early part only once that check passed for the very proof it carries; otherwise it is dropped
    // unseen. Only the lookup moves (its server-side budgets and `wallet_lookups` row with it, D1152 point 5): the early
    // check, the release, the confirm and every write wait as before. Started inside the `try` that zeroes the nonce.
    let heldLookup: HeldLookup | null = null;
    let signIn: PasskeySignIn;
    /** The answer that signed in (piece 6-4 reads its flags and id for the later backup). */
    let used: RelayPasskeyAnswer = first;
    /** The sign-in went on past a waiting removal of this passkey (`keep`): no backup is offered (6-4). */
    let removalWaits = false;
    /** Piece 6-4: the backup chosen at sign-up that rides with the answer now judged, and the one taken (judged). */
    let backup: string | null = x.firstBackup ?? null;
    let signupBackup: string | null = null;
    try {
      heldLookup = this.holdEarlyLookup(x.app, first, nonce, x);
      const input = {
        env,
        scopeId: config.scopeId,
        nonce,
        expiresAtMs: x.passkeyExpiresAtMs,
        nowMs: () => ctx.clock.now(),
        views: retriedViews(ctx, this.abortCtl.signal),
        settings: (fresh: boolean) => this.passkeySettingsRead(fresh),
      };
      let answer = first;
      // A refusal the vault reached without a new answer (a waiting removal that took force while its notice was read).
      let held: PasskeyOutcome | null = null;
      // Piece 6-5: the change to a waiting removal offered with the last notice (its salt zeroed once it is over).
      let offer: RemovalOffer | null = null;
      const dropOffer = (): void => {
        offer?.salt.fill(0);
        offer = null;
      };
      try {
        for (;;) {
          const outcome: PasskeyOutcome = held ?? (await checkPasskeyAnswer(answer, input));
          held = null;
          this.check();
          /** Piece 6-4: why the sign-up's backup is refused (the sign-up itself passed), told to the window. */
          let backupRefused: string | null = null;
          if (outcome.kind === 'ok') {
            backupRefused = backup === null ? null : await this.judgeSignupBackup(backup, outcome.signIn, x);
            this.check();
            if (backupRefused === null) {
              signIn = outcome.signIn;
              used = answer;
              signupBackup = backup;
              break;
            }
          }
          // D1152: the first answer did not pass as it is: its held lookup can never be used (a retried answer carries
          // another proof; a waiting removal gets nothing early, D1088 decision 4), so it is dropped unseen now.
          heldLookup?.drop();
          const follow = this.follow;
          if (!follow || follow.noticesSent >= PASSKEY_NOTICES_MAX) throw backupRefused !== null ? fail('login_cancelled', 'The backup chosen at sign-up was refused') : passkeyStop(outcome as PasskeyRefused);
          dropOffer();
          // A change ("Keep this passkey", "Remove that sign-in") is offered only while its outcome still fits in the
          // channel: one notice more than the checks (PASSKEY_NOTICES_MAX), so `leave` and the last word keep their room.
          if (outcome.kind === 'removal_waiting' && follow.noticesSent + 2 <= PASSKEY_NOTICES_MAX + 1) {
            offer = await removalOffer(input.views, config.scopeId, outcome.signIn);
            this.check();
          }
          const notice: FollowNotice = backupRefused !== null ? { t: 'passkey_check', result: 'backup_refused', code: backupRefused } : passkeyCheckNotice(outcome as PasskeyRefused, offer);
          const slot = await follow.notice(notice, true);
          const reply = await this.popupWait(() => follow.answer(slot, this.abortCtl.signal, () => this.abortError));
          this.check();
          if (outcome.kind === 'removal_waiting' && offer && isRelayRemoval(reply)) {
            const next = await this.passkeyRemoval(reply.removal.action, reply.removal.passkey, outcome, offer, input, follow);
            dropOffer();
            if (next.kind === 'ok') {
              signIn = next.signIn;
              used = answer;
              // Piece 6-4: the account's removal just changed in this sign-in: no backup is offered after it.
              removalWaits = true;
              break;
            }
            held = next;
            continue;
          }
          if (outcome.kind === 'removal_waiting' && 'choice' in reply && reply.choice === 'keep') {
            // The person may have read the notice for a while: if the removal took force meanwhile (or is about to),
            // nothing is sent; the window is told as for a removal in force (or, with no notice left, the sign-in ends so).
            if (outcome.effectiveAtMs <= ctx.clock.now() + PASSKEY_REMOVAL_MARGIN_MS) {
              held = { kind: 'removed', effectiveAtMs: outcome.effectiveAtMs, waitMs: outcome.waitMs, recorded: false, sub: outcome.signIn.sub };
              continue;
            }
            signIn = outcome.signIn;
            used = answer;
            removalWaits = true;
            break;
          }
          if (isRelayPasskey(reply)) {
            answer = reply.passkey;
            backup = reply.backup ?? null;
            continue;
          }
          // D1035: "Use another way", only where the window offers it: after "not ready" (W21's screen). Nothing of this
          // attempt goes further than this loop (the refusal, the answers, the nonce zeroed below); the caller runs a
          // fresh Google or email sign-in on the switch leg. After any other check it is refused below.
          if (outcome.kind === 'not_ready' && 'choice' in reply && reply.choice === 'other') throw new PasskeyOther(slot);
          if ('error' in reply) throw reply.error === 'storage_unavailable' ? fail('storage_unavailable', 'This browser blocked the storage the sign-in needs') : fail('login_cancelled', 'The sign-in was cancelled');
          throw fail('token_invalid', 'The sign-in answer was refused');
        }
      } finally {
        dropOffer();
      }
    } catch (e) {
      // A refused, removed or switched sign-in, an abort: the held lookup is dropped unseen.
      heldLookup?.drop();
      throw e;
    } finally {
      nonce.fill(0);
    }
    const who: Who = { ref: { provider: PASSKEY_PROVIDER, sub: signIn.sub }, token: signIn.proof, expMs: signIn.expiresAtMs };
    // D1152: the check passed. The held answer is taken only for the exact proof that passed (a retried answer, a sign-up
    // and anything else: dropped), and never while a removal of this passkey waits (D1088 decision 4).
    const kept: HeldAnswer | null = heldLookup === null ? null : removalWaits ? (heldLookup.drop(), null) : heldLookup.take(signIn.proof);
    // D1088: the early part starts now, beside the rest of the sign-in: the check passed and no notice waits for an
    // answer (every one was answered in the loop above). Off unless this sign-in's GET /v1/app said `instantSignin`.
    // Never while a removal of this passkey waits, even after "keep" (the Tech Lead, 2026-12-16): nothing early and,
    // with no early part, no record write either; the full addresses come with the key as today.
    this.instant = removalWaits ? null : this.startEarly(x.app, who, sessionKey, x.session, kept);
    const instant = this.instant;
    if (instant === null) kept?.abort();
    /** D1152: how long before the check's end the held lookup left (`earlyLead`), when the early part took it. */
    const earlyLeadMs = instant !== null && kept !== null && heldLookup !== null ? Math.max(0, ctx.perfNow() - heldLookup.startedAt) : null;
    x.mark('verify');

    // Step 8: the app's scope as the registry has it, then the passkey identity's own path.
    const scope = await x.scopeCheck;
    this.check();
    timings.scopeCheck = Math.max(0, scope.ms);
    x.mark('scopeWait');
    if (scope.problem === 'unchecked') throw fail('api_unavailable', 'Could not check the app’s scope on NEAR', { reason: 'scope_unchecked' });
    if (scope.problem === 'mismatch') throw fail('config_mismatch', 'The app’s scope does not match the on-chain registry', { reason: 'scope_mismatch' });
    const path = loginPath(config.scopeId, PASSKEY_PROVIDER, signIn.sub, KEY_INDEX);
    // D263: the root this device last opened for this passkey (only ever itself).
    await this.checkPin(who.ref, who.ref);
    // Piece 6-4 (6.3 E, D1028 question 6): the later backup, offered only to a wallet that existed before this run (never
    // on the sign-up's own run, nor a passkey's first wallet in this scope), with no backup active or waiting, never to a
    // passkey whose removal waits, while no signing call of the page waits for the wallet, and only while the channel
    // has room for the offer's notices.
    const follow = this.follow;
    this.backup =
      follow && signIn.form === 'ordinary' && signIn.view.opened && !removalWaits && follow.noticesSent <= PLAIN_FOLLOW_SLOTS / 2 - BACKUP_NOTICES && !ctx.signingWaits?.()
        ? { offer: readBackupOffer(ctx, signIn.sub, used), credentialId: used.id, oneWallet: this.oneWalletAt(x.app) }
        : null;
    // D990: the banners for `leave` (a failed read is made once more; two failures keep the window).
    const readOnce = (): Promise<LinkBanner[] | null> => (this.aborted || this.leaveClosed || this.leaveSettled ? Promise.resolve(null) : accountBanners(ctx, who, path, null, null).catch(() => null));
    const bannersRead = this.follow && this.earlyCloseAt(x.app) ? accountBanners(ctx, who, path, null, null).catch(readOnce) : null;
    // The offer rides in `leave` (the window stays for it): both reads answer before `leave` is written.
    const offerRead = this.backup?.offer ?? null;
    const leaveBanners =
      bannersRead && offerRead
        ? Promise.all([bannersRead, offerRead]).then(([b, o]) => {
            this.leaveBackup = o;
            return b;
          })
        : bannersRead;

    // Step 9: the chain, combined only.
    ctx.progress('chain');
    // A sign-up with a backup address: while the check before a new wallet is on, its login may ask about Google once,
    // so the window stays until the login succeeded.
    const mayAsk = signupBackup !== null && this.oneWalletAt(x.app);
    if (!mayAsk) this.leaveAtChain(false, leaveBanners, x.app);
    // D1088, the one rule: let through only for the passkey's own path with no link. A sign-up carrying the backup
    // chosen at sign-up (D1030) is a link: nothing early, and no record write (the next sign-in makes it). A throwing
    // early part never fails the sign-in.
    const linked = signupBackup !== null;
    this.display?.atChain(this.follow, { linked });
    try {
      instant?.atChain({ path, linked, sameIdentity: true });
    } catch {
      // Nothing is let through.
    }
    const { expiresAtMs, maxUses, salt } = x.session;
    const once = { walletCheck: false };
    const sendLogin = async (noGoogleHere: boolean) => {
      const prepStarted = ctx.perfNow();
      const appKey = newAppKey();
      const { pk1, pk2 } = appKey.publicKey.AppPublicKeyPV;
      timings.chainPrep = ctx.perfNow() - prepStarted;
      const pairing = this.checkAhead(path);
      const chain = new LoginChain(ctx, () => this.check(), this.abortCtl.signal, timings, {
        sessionKey,
        path,
        maxUses,
        expiresAtMs,
        tokenExpMs: who.expMs,
        pk1,
        pk2,
        link: null,
        once,
        passkeyProof: signIn.proof,
        ...(signupBackup !== null ? { passkeyLink: signupBackup } : {}),
        body: {
          jwt: signIn.proof,
          sessionPublicKey: Array.from(sessionKey.publicKey),
          expiresAtMs,
          salt: Array.from(salt),
          keyIndex: KEY_INDEX,
          maxUses,
          signature: [],
          pk1,
          pk2,
          ...(signupBackup !== null ? { linkJwt: signupBackup } : {}),
          ...(noGoogleHere ? { noGoogleHere: true as const } : {}),
        },
      });
      pairing.start();
      return { result: await chain.combined().finally(pairing.stop), appKey, chain, pairing };
    };
    const { result, appKey, chain, pairing } = await sendLogin(false).catch(async (e: unknown) => {
      if (mayAsk) this.pendingTells(e);
      if (!(e instanceof NewWalletRefused)) throw mayAsk && e instanceof VaultError && isTaken(e) ? this.stopWith(takenStop(EMAIL_PROVIDER), e) : e;
      this.checked = true;
      this.told = true;
      const refused = (r: Refusal = e.refusal): VaultError =>
        // Asked about Google and answered, a question asked again is no answer about a wallet.
        this.stopWith(r.code === 'other_sign_in_in_use' ? LINK_LATER : r !== e.refusal && r.code !== 'other_sign_in_has_wallet' ? 'link_try_again' : takenStop(EMAIL_PROVIDER), fail('link_refused', 'The backup chosen at sign-up has a wallet of its own', { reason: 'has_wallet' }).fromRequest(r.from));
      // Only the backup's address can be refused here (nothing was sent to NEAR): never signed up without it.
      if (e.refusal.code !== 'google_wallet_unknown' || signupBackup === null) throw signupBackup === null ? apiErrorToVault(e.refusal.from) : refused();
      const { reply } = await this.askWindow({ t: 'google_before', backup: true });
      if ('choice' in reply && reply.choice === 'no') {
        return sendLogin(true).catch((again: unknown) => {
          if (again instanceof NewWalletRefused) throw refused(again.refusal);
          throw again instanceof VaultError && isTaken(again) ? this.stopWith(takenStop(EMAIL_PROVIDER), again) : again;
        });
      }
      if ('choice' in reply && reply.choice === 'yes') throw refused();
      if ('error' in reply) throw this.emailAnswerError(reply.error);
      throw fail('token_invalid', 'The sign-in answer was refused');
    });
    this.check();
    x.mark('chain');

    // Step 10: the key, for this path only.
    let s: Bytes;
    try {
      s = decryptCkd(result, appKey.a, ckdAppId(env.signer, path), env.ckdNetworkKey, pairing.take());
    } catch {
      throw fail('pairing_failed', 'The key failed its check against the pinned network key');
    }
    const prk = extractPrk(s);
    try {
      const addresses = deriveWalletAddresses(prk);
      x.mark('decrypt');
      this.keyIn = true;
      this.display?.keyArrived({ stellar: addresses.stellar, evm: addresses.evm, near: addresses.near });
      // D1088: the key's addresses against the early check's, as for a token (a passkey's path never moves).
      let earlyEnd: EarlyOutcome | null = null;
      try {
        earlyEnd = instant?.settle({ path, pathMoved: false, addresses }) ?? null;
      } catch {
        earlyEnd = null;
      }
      this.display?.settled(earlyEnd);
      const stop = earlyStop(earlyEnd);
      if (stop) await this.earlyStopped(stop, chain, prk);
      this.check();
      void this.writePin(who.ref, who.ref);
      this.leaveClosed = true;
      this.settleLeave(null);
      if (!this.windowHasLeft) await this.display?.beforeLastWord();
      this.check();
      // D1059: the banners' Cancel and Remove are proved by this passkey, checked under the record it signed in with.
      this.afterword(who, path, null, { signIn, credentialId: used.id });
      // D1088: the record write this sign-in may make once it is done (early-write.ts), or null.
      let earlyWrite: EarlyWritePlan | null = null;
      try {
        earlyWrite = instant?.writePlan() ?? null;
      } catch {
        earlyWrite = null;
      }
      const earlyMs = this.earlyMs(instant, answerAt);
      const lookupTimings = lookupDetail(instant?.lookupTiming);
      return {
        earlyWrite,
        ...(earlyMs !== null ? { earlyMs } : {}),
        ...(earlyLeadMs !== null ? { earlyLeadMs } : {}),
        ...(Object.keys(lookupTimings).length > 0 ? { lookupTimings } : {}),
        prk,
        addresses,
        path,
        expiresAtMs,
        maxUses,
        sessionKey,
        timings,
        markedAt: x.lap(),
        identity: { provider: PASSKEY_PROVIDER, sub: signIn.sub },
        ...(signIn.form === 'ordinary' ? { passkeyCredentialId: used.id } : {}),
        linked: null,
        supportId: chain.supportId,
        sealedEmail: null,
        sealedEmailLater: null,
        lateMatch: false,
        emailShare: false,
        popup: (this.helloSource as WindowRef | null) ?? null,
      };
    } catch (e) {
      prk.fill(0);
      throw e;
    }
  }

  /**
   * Piece 6-5 (docs/passkey-spec.md 6.5): the passkey holder changes the waiting removal of `waiting`: `keep` stops it
   * (POST /v1/link/retire/cancel), `unlink` removes the sign-in that asked (POST /v1/link/unlink), each with the
   * passkey's ordinary proof over that action's `link_change` nonce, checked here under this sign-in's record before
   * anything is sent (passkey.ts `checkRemovalAnswer`). The window is told what became of it (`passkey_removal`) and
   * answers `{choice: 'keep'}` (go on) or `{error}`. Returns what the sign-in goes on with: `ok` (sign in), the removal
   * in force (the window has been told; `{error}` ends it), or, after an unlink, a removal that still waits (shown
   * again while the channel has room, else signed in as after Continue).
   */
  private async passkeyRemoval(action: PasskeyRemovalAction, answer: RelayPasskeyAnswer, waiting: Extract<PasskeyOutcome, { kind: 'removal_waiting' }>, offer: RemovalOffer, input: PasskeyCheckInput, follow: FollowChannel): Promise<PasskeyOutcome> {
    const { ctx } = this;
    const scopeId = ctx.config.scopeId;
    let result: RemovalResult;
    const nonce = removalNonce(ctx.env.signer, scopeId, action, offer);
    if (!nonce) {
      result = { outcome: 'refused', code: 'not_in_account' };
    } else {
      const checked = await checkRemovalAnswer(answer, waiting.signIn, nonce, input).finally(() => nonce.fill(0));
      this.check();
      // The vault's own check refused the answer: nothing was sent (H, "We couldn't check it was you.").
      result = checked.ok ? await this.relayRemoval(action, checked.proof, offer, waiting.signIn, input) : { outcome: 'refused', code: 'token_invalid' };
      this.check();
    }
    const slot = await follow.notice({ t: 'passkey_removal', action, ...result }, true);
    const reply = await this.popupWait(() => follow.answer(slot, this.abortCtl.signal, () => this.abortError));
    this.check();
    if ('error' in reply) throw reply.error === 'storage_unavailable' ? fail('storage_unavailable', 'This browser blocked the storage the sign-in needs') : fail('login_cancelled', 'The sign-in was cancelled');
    if (!('choice' in reply) || reply.choice !== 'keep' || result.outcome === 'late') throw fail('token_invalid', 'The sign-in answer was refused');
    const signIn = waiting.signIn;
    if (action === 'keep' && (result.outcome === 'done' || result.outcome === 'none')) return { kind: 'ok', signIn };
    if (action === 'unlink' && result.outcome === 'done' && input.views) {
      // The sign-in that asked is gone; the removal is void only when no other backup is left. Read it again.
      try {
        const view = await readPasskeyIdentity(input.views, scopeId, signIn.sub);
        this.check();
        const r = view.retirement;
        if (view.key === signIn.view.key && view.status === 'own') {
          if (!r) return { kind: 'ok', signIn: { ...signIn, view } };
          const waitMs = Math.max(0, r.effectiveAtMs - r.requestedAtMs);
          if (r.inForce) return { kind: 'removed', effectiveAtMs: r.inForceAtMs ?? r.effectiveAtMs, waitMs, recorded: r.recorded, sub: signIn.sub };
          // Still waiting (another backup is left): shown again while the channel has room; with no notice left,
          // signed in as after Continue (unless the removal is due within the margin).
          if (follow.noticesSent >= PASSKEY_NOTICES_MAX) {
            if (r.effectiveAtMs <= ctx.clock.now() + PASSKEY_REMOVAL_MARGIN_MS) return { kind: 'removed', effectiveAtMs: r.effectiveAtMs, waitMs, recorded: false, sub: signIn.sub };
            return { kind: 'ok', signIn: { ...signIn, view } };
          }
          return { kind: 'removal_waiting', effectiveAtMs: r.effectiveAtMs, waitMs, signIn: { ...signIn, view } };
        }
      } catch (e) {
        if (e instanceof VaultError) throw e;
        // Unreadable: as a removal still waiting (below).
      }
    }
    // Nothing changed (or it can't be told): the removal still waits, and Close goes on as Continue does.
    if (waiting.effectiveAtMs <= ctx.clock.now() + PASSKEY_REMOVAL_MARGIN_MS) return { kind: 'removed', effectiveAtMs: waiting.effectiveAtMs, waitMs: waiting.waitMs, recorded: false, sub: waiting.signIn.sub };
    return { kind: 'ok', signIn };
  }

  /**
   * Sends the change and says what became of it, from the chain read again on both providers after every answer: a
   * success counts only once the chain shows it (else O); after a failure, a lost answer may still have landed, and
   * someone else may have changed the removal meanwhile (another removal than the offered one: can't tell).
   */
  private async relayRemoval(action: PasskeyRemovalAction, proof: string, offer: RemovalOffer, signIn: PasskeySignIn, input: PasskeyCheckInput): Promise<RemovalResult> {
    const { ctx } = this;
    const scopeId = ctx.config.scopeId;
    const body = { jwt: proof, epoch: offer.epoch, salt: Array.from(offer.salt) };
    let code: string | null = null;
    try {
      if (action === 'keep') await ctx.api.retireCancel(body);
      else await ctx.api.linkChange('unlink', { ...body, memberKey: (offer.by as { ik: string }).ik });
    } catch (e) {
      code = removalErrorCode(e);
    } finally {
      ctx.linksChanged?.();
    }
    const views = input.views;
    if (!views) return { outcome: 'unknown', code: code ?? 'unchecked' };
    if (action === 'keep') return stopOutcome(code, offer.requestedAtMs, async () => (await readPasskeyIdentity(views, scopeId, signIn.sub)).retirement ?? null);
    if (code === null) {
      // The API said it worked: "Sign-in removed." only once both providers agree it did (the member gone). Anything
      // else, a disagreement or a read that fails included: can't tell (O).
      try {
        const account = await readPasskeyAccount(views, scopeId, signIn.sub);
        if (account && !account.members.some((m) => m.key === offer.by?.ik)) return { outcome: 'done' };
      } catch {
        // Unchecked (the providers disagree or don't answer).
      }
      return { outcome: 'unknown', code: 'unchecked' };
    }
    // Only a code that can't be told apart from a send may have changed anything.
    const failure = passkeyRemovalFailure(code);
    const maybeSent = failure === 'unknown';
    try {
      const account = await readPasskeyAccount(views, scopeId, signIn.sub);
      if (!account) return { outcome: 'unknown', code };
      if (!account.members.some((m) => m.key === offer.by?.ik)) return { outcome: 'done' };
      const r = account.retirement;
      if (r?.inForce && failure === 'late') return { outcome: 'late', code, effectiveAtMs: r.inForceAtMs ?? r.effectiveAtMs, waitMs: Math.max(0, r.effectiveAtMs - r.requestedAtMs) };
      if (maybeSent || failure === 'none' || failure === 'late') return { outcome: 'unknown', code };
      return { outcome: 'refused', code };
    } catch {
      return { outcome: 'unknown', code };
    }
  }

  /** The popup's and the relay's own parts of hello → answer, each measured on one clock and passed as a duration, out of `residual`. */
  private popupStages(relayed: Relayed, timings: Record<string, number>, residual: 'google' | 'passkey'): void {
    for (const stage of POPUP_STAGES) {
      const ms = relayed.popupTimings?.[stage];
      if (ms === undefined) continue;
      timings[stage] = ms;
      timings[residual] = Math.max(0, (timings[residual] ?? 0) - ms);
    }
    if (relayed.heldMs !== null) {
      timings.relayHeld = relayed.heldMs;
      timings[residual] = Math.max(0, (timings[residual] ?? 0) - relayed.heldMs);
    }
  }

  /**
   * D982: the early part's hooks: this sign-in's display first (piece 4b), then the host's own (tests). Each call is
   * isolated: one that throws never stops the other, nor the early part.
   */
  private earlyObserver(extra: EarlyObserver | undefined): EarlyObserver {
    const display = this.display?.observer();
    const each = (fn: () => void) => {
      try {
        fn();
      } catch {
        // A display failure never touches the sign-in.
      }
    };
    return {
      onResult: (r, c) => {
        each(() => display?.onResult?.(r, c));
        each(() => extra?.onResult?.(r, c));
      },
      onOutcome: (o) => {
        each(() => display?.onOutcome?.(o));
        each(() => extra?.onOutcome?.(o));
      },
    };
  }

  /**
   * D982 piece 4a (decision 15): a key that contradicts an address the partner's page was sent stops the sign-in. The
   * reports first (bounded), then the session revoked, then `wallet_check_failed`. Shared by the token and the passkey
   * sign-in (D1088). Never returns.
   */
  private async earlyStopped(stop: { readonly reported: Promise<void> }, chain: LoginChain, prk: Bytes): Promise<never> {
    this.stopping = true;
    // The key is never used again: zeroed before the waits, not kept for them. The outcome holds no key material.
    prk.fill(0);
    await stop.reported;
    // Revoked: one try awaited for at most EARLY_REVOKE_WAIT_MS (then its request is aborted); a try that failed or
    // ran out of time is made once more in the background, EARLY_REVOKE_RETRY_MS later, with the same bound. If
    // that fails too, the session is left to expire (never derived on again: the key is gone). The background try
    // holds only the revoker's own (`LoginChain.revoker`). A cancel meanwhile changes nothing: none of these waits
    // takes the abort.
    const revoke = chain.revoker(this.ctx.timers);
    if (!(await revoke(EARLY_REVOKE_WAIT_MS))) this.ctx.timers.setTimeout(() => void revoke(EARLY_REVOKE_WAIT_MS), EARLY_REVOKE_RETRY_MS);
    // D990: the card in the page can show only its heading and button with a released SDK: the full words are here.
    throw fail('wallet_check_failed', `${CARD_TEXT.stopped} ${CARD_TEXT.stoppedLine}`);
  }

  /**
   * Instant sign-in: the sign-in's answer (a token, or a passkey's answer) reached the vault. When this sign-in's own
   * GET /v1/app lets the page have early addresses, the page's side starts the read its release checks (the display's
   * `answerReached`), so that read runs beside the token check and the lookup rather than after them. Never throws.
   */
  private answerReached(app: AppConfig): void {
    try {
      if (earlySwitches(app).page) this.display?.answerReached();
    } catch {
      // Nothing of the sign-in depends on it.
    }
  }

  /** D1088: the `early` timing, from `answerAt` (the answer reaching the vault) to the release, or null when none. */
  private earlyMs(instant: EarlySignin | null, answerAt: number): number | null {
    const at = instant?.releasedAt ?? null;
    return at === null ? null : Math.max(0, at - answerAt);
  }

  /**
   * D1152: a passkey sign-in's early lookup, sent now, beside the vault's own check of `answer` (early-held.ts), or
   * null: where `startEarly` would start nothing (no `early` host, instant sign-in off for the app, this page stopped
   * after a mismatch, no second provider, an aborted sign-in), and for an answer with no candidate proof (a sign-up, an
   * RS256 passkey, more than HELD_CANDIDATES_MAX keys). Signed by this sign-in's session key with the same messages as
   * the early part's own lookup. Never throws.
   */
  private holdEarlyLookup(app: AppConfig, answer: RelayPasskeyAnswer, nonce: Uint8Array, x: PasskeyRun): HeldLookup | null {
    const { ctx } = this;
    try {
      const host = ctx.early;
      if (!host || !earlySwitches(app).check || this.aborted || host.page.stopped) return null;
      if (ctx.near.independent(this.abortCtl.signal) === null) return null;
      const proofs = passkeyCandidateProofs(answer, { scopeId: ctx.config.scopeId, expiresAtMs: x.passkeyExpiresAtMs, nonce }, HELD_CANDIDATES_MAX);
      if (proofs.length === 0) return null;
      const { sessionKey } = x;
      const session = { publicKey: Array.from(sessionKey.publicKey), expiresAtMs: x.session.expiresAtMs, salt: Array.from(x.session.salt), maxUses: x.session.maxUses };
      const msg = { env: ctx.env.name, signer: ctx.env.signer, appId: ctx.config.appId, scopeId: ctx.config.scopeId, sessionPublicKey: Uint8Array.from(sessionKey.publicKey) };
      const sign = async (message: Bytes) => new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, sessionKey.keyPair.privateKey, message));
      return new HeldLookup(proofs, {
        send: (token, signal) => signedLookup({ ctx: msg, token, session, sign, now: () => ctx.clock.now(), api: ctx.api, perfNow: () => ctx.perfNow() }, signal),
        signal: this.abortCtl.signal,
        perfNow: () => ctx.perfNow(),
        ...(host.track ? { track: host.track } : {}),
      });
    } catch {
      return null;
    }
  }

  /**
   * D982 piece 4a: starts instant sign-in's early check for this sign-in, or null: no `early` host, the app's GET
   * /v1/app answer without `earlyAddresses: true`, this page stopped after a mismatch, or any failure here (swallowed:
   * the sign-in never depends on it). Its two-provider reads are shared with D980's early path reads (startEarlyPath).
   */
  private startEarly(app: AppConfig, who: Who, sessionKey: SessionKey, session: { expiresAtMs: number; maxUses: number; salt: Uint8Array }, held: HeldAnswer | null = null): EarlySignin | null {
    const { ctx } = this;
    const host = ctx.early;
    const switches = earlySwitches(app);
    if (!host || !switches.check || this.aborted) return null;
    try {
      const base = ctx.near.independent(this.abortCtl.signal);
      const views = base ? sharedViews(base) : null;
      this.sharedViews = views;
      const pins = ctx.pins;
      const selfKey = identityKeyHex(ctx.config.scopeId, who.ref.provider, who.ref.sub);
      return startEarlySignin(
        {
          envName: ctx.env.name,
          signer: ctx.env.signer,
          appId: ctx.config.appId,
          scopeId: ctx.config.scopeId,
          self: { provider: who.ref.provider, sub: who.ref.sub },
          token: who.token,
          session: { publicKey: sessionKey.publicKey, expiresAtMs: session.expiresAtMs, salt: session.salt, maxUses: session.maxUses },
          sign: async (message) => new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, sessionKey.keyPair.privateKey, message)),
          now: () => ctx.clock.now(),
          views,
          pinnedRoot: () => (pins ? readPin(pins, selfKey) : Promise.resolve(null)),
          signal: this.abortCtl.signal,
          page: switches.page,
          ...(held ? { held } : {}),
        },
        { api: ctx.api, page: host.page, observer: this.earlyObserver(host.observer), ...(host.mark ? { mark: host.mark } : {}), ...(host.track ? { track: host.track } : {}), defer: (fn) => void ctx.timers.setTimeout(fn, 0), perfNow: () => ctx.perfNow() },
      );
    } catch {
      return null;
    }
  }

  /**
   * D980: the path reads of `self` (the ID token's identity, its signature already checked here) started beside
   * google-match. Always `get_identity` on the vault's RPC. When the device's pin names a root other than `self` (a
   * member last time): confirmPath's reads of `self` on each provider alone, at once, and of the root once the view
   * names it, only if its key is the pin's; and `get_account` of `self` for the member-link reading. Inputs: `self` and
   * the pin only (the root's ref comes from the view and must hash to the pin's key). Nothing here judges anything.
   */
  private startEarlyPath(self: IdentityRef, sharedAccount: Promise<Settled<AccountView | null> | null> | null = null): EarlyPath {
    const { near, config, pins } = this.ctx;
    const scopeId = config.scopeId;
    const at = this.ctx.perfNow();
    const identity = settledOf(near.identity(scopeId, self.provider, self.sub));
    const selfKey = identityKeyHex(scopeId, self.provider, self.sub);
    const pinnedRoot: Promise<string | null> = pins ? readPin(pins, selfKey).then((p) => (typeof p === 'string' && p !== 'unknown' && p !== selfKey ? p : null)) : Promise.resolve(null);
    // D1043: the member rule's own `get_account` on the first provider when it made one and it answered (`Ahead.account`:
    // one request for both); else this read, as before.
    const account = pinnedRoot.then(async (root) => {
      if (!root) return null;
      const shared = sharedAccount ? await sharedAccount.catch(() => null) : null;
      return shared?.ok ? shared : settledOf(near.account(scopeId, self.provider, self.sub));
    });
    const confirm = pinnedRoot
      .then(async (rootKey) => {
        // D982 piece 4a: the same requests as the early check's when it runs (shared, never judged together).
        const views = rootKey ? (this.sharedViews ?? near.independent(this.abortCtl.signal)) : null;
        if (!rootKey || !views) return null;
        const read = (r: ViewRead, who: IdentityRef) => settledOf(r('get_identity', { scope_id: scopeId, provider: who.provider, sub: who.sub }));
        const viaP = read(views.primary, self);
        const viaS = read(views.second, self);
        const id = await identity;
        const root = id.ok && id.value.status === 'member' ? id.value.root : null;
        if (!id.ok || !root || identityKeyHex(scopeId, root.provider, root.sub) !== rootKey) return null;
        const [p, s2, rp, rs] = await Promise.all([viaP, viaS, read(views.primary, root), read(views.second, root)]);
        if (!p.ok || !s2.ok || !rp.ok || !rs.ok) return null;
        const raw = new Map<string, unknown>([
          [earlyKey('primary', self), p.value],
          [earlyKey('second', self), s2.value],
          [earlyKey('primary', root), rp.value],
          [earlyKey('second', root), rs.value],
        ]);
        return { view: id.value, root, raw };
      })
      .catch(() => null);
    return { self, at, identity, confirm, account };
  }

  /**
   * D979: slot 1's read (matchGoogle's first read), started when the relayed answer arrives so it runs beside the ID
   * token's check. Only when matchGoogle would make it: email offered, the follow-up channel open, a Google token (not
   * an email token, no `as`) without an access token beside it and with `access: 'follow'`. The read never rejects (an
   * error is returned, and thrown where matchGoogle would have met it); its own controller ends it when the login ends
   * or the check fails (`stop`). Nothing reads its value before the check passed. D995: it reads with its own copies of
   * the relay keys (zeroed when it settles), as google-record's read does, so a sign-in that went ahead can leave it
   * to its background match (`matchLater`) while the follow-up channel closes; one reader only (a slot is read once).
   */
  private earlyAccessRead(
    emailOn: boolean,
    payload: RelayTokenPayload,
    relayKey: Uint8Array,
    followKey: Uint8Array | null,
  ): { read: Promise<{ ok: true; value: RelayPayload } | { ok: false; error: unknown }>; stop: () => void } | null {
    if (!emailOn || !this.follow || !followKey || payload.as !== undefined || isJsonFormToken(payload.idToken) || payload.accessToken || payload.access !== 'follow') return null;
    const { ctx } = this;
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    this.abortCtl.signal.addEventListener('abort', stop, { once: true });
    const keys = { relayKey: Uint8Array.from(relayKey), followKey: Uint8Array.from(followKey) };
    const { id, readKey } = followSlot(keys.followKey, 1);
    const read = readSlot(ctx.api, ctx.timers, keys.relayKey, id, readKey, ctl.signal, () => this.abortError).then(
      (value) => ({ ok: true as const, value: value as RelayPayload }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    this.slot1Stop = stop;
    void read.finally(() => {
      this.abortCtl.signal.removeEventListener('abort', stop);
      zero(keys.relayKey, keys.followKey);
      if (this.slot1Stop === stop) this.slot1Stop = null;
    });
    return { read, stop };
  }

  /** D994: `accessRead` and `matchRtt` (timings.ts LOGIN_TIMING_DETAILS), filled by matchGoogle and googleMatch. */
  private readonly matchDetail: Record<string, number> = {};

  /**
   * D995: sign-in step 4's switch now: the vault's newest GET /v1/app answer (staff's `late-match:off` reaches a page
   * already open through the re-read at the sign-in's start), else this sign-in's own answer. Only an exact `false` is
   * off (`lateMatchOn`).
   */
  private lateMatchAt(app: AppConfig): boolean {
    return this.ctx.lateMatchNow?.() ?? lateMatchOn(app);
  }

  /** D995: a performance mark (names only); a mark that throws is ignored. */
  private markLate(name: string): void {
    try {
      this.ctx.mark?.(name);
    } catch {
      // Never touches the sign-in.
    }
  }

  /**
   * D995 (sign-in step 4): asks both of the env's NEAR providers, each alone, where `google` (the checked ID token's
   * identity) stands, and reads the device's pin; `standing` resolves true only when `judgeStanding` says the sign-in
   * may go ahead without waiting for google-match (standing.ts has the rule), false on anything else, as soon as one
   * answer rules it out. Never rejects. Null, with nothing asked, when the sign-in can't go ahead whatever they say:
   * the staff switch is off, the relayed answer isn't a plain Google sign-in's (a `caseB` proof, an `as`), or the env
   * has no second provider. The two reads are the early check's own when instant sign-in is on (`sharedViews`: one
   * request per provider), and D980's early path reads share them; with instant sign-in off they are two view calls
   * more. `banners`: the wallet's banners for the `leave` notice, begun now on the identity's own path, only when the
   * pin names no other root, the window may leave at all and the early close is on (D990's own read, only earlier;
   * used only on that very path and identity and under EARLY_PATH_MAX_AGE_MS old, by a sign-in that went ahead or,
   * since cut A, one that waited for the match, `runLogin`); null when not begun.
   */
  /**
   * D1010: why `startAhead` asked nothing (its own conditions, in its order), for the diagnostic mark only; null with
   * staff's switch off (no mark then: off is exactly as before D995).
   */
  private notAskedWhy(app: AppConfig, payload: RelayTokenPayload): WaitWhy | null {
    if (!this.lateMatchAt(app)) return null;
    if (!isPlainGoogleAnswer(payload)) return 'notPlain';
    return 'oneProvider';
  }

  private startAhead(app: AppConfig, google: Who, payload: RelayTokenPayload): Ahead | null {
    const { ctx } = this;
    if (!this.lateMatchAt(app) || !isPlainGoogleAnswer(payload) || google.ref.provider !== 'google') return null;
    let views: IndependentViews | null;
    try {
      const base = this.sharedViews ? null : ctx.near.independent(this.abortCtl.signal);
      views = this.sharedViews ?? (base ? sharedViews(base) : null);
    } catch {
      views = null;
    }
    if (!views) return null;
    this.sharedViews = views;
    const scopeId = ctx.config.scopeId;
    const self = google.ref;
    const selfKey = identityKeyHex(scopeId, self.provider, self.sub);
    const at = ctx.perfNow();
    this.markLate(LATE_MATCH_MARKS.asked);
    const read = (r: ViewRead): Promise<StandingRead> =>
      Promise.resolve()
        .then(() => r('get_identity', { scope_id: scopeId, provider: self.provider, sub: self.sub }))
        .then(
          (value) => ({ ok: true as const, value }),
          () => ({ ok: false as const }),
        );
    const pin: Promise<string | null | 'unknown'> = ctx.pins ? readPin(ctx.pins, selfKey) : Promise.resolve(null);
    // Each answer alone must already allow it (judged as if the other agreed), so the first answer that rules it out
    // ends the wait at once; then all of them together, by the one rule.
    // The first one to rule it out also says why (D1010's mark; the reason changes nothing: every one is a wait).
    class No extends Error {
      constructor(readonly why: WaitWhy) {
        super('wait');
      }
    }
    const named = (why: StandingWhy): Standing => (why === 'ahead' ? 'ahead' : WHY_OF[why]);
    const primaryId = read(views.primary);
    const secondId = read(views.second);
    /**
     * Which rule judges this sign-in, from the pin alone. `own` (D995): no pin, or the identity itself. `member`
     * (D1043): the pin names another root AND this browser remembers a word for that root; only then are the two
     * `get_account` reads made. A pin for another root with nothing remembered waits at once, as before D1043.
     */
    type Mode = { kind: 'own'; pin: string | null } | { kind: 'member'; pin: string; word: MemberWord; primaryAccount: Promise<AccountRead>; secondAccount: Promise<AccountRead> };
    const readAccount = (r: ViewRead): Promise<AccountRead> =>
      Promise.resolve()
        .then(() => r('get_account', { scope_id: scopeId, provider: self.provider, sub: self.sub }))
        .then(
          (value) => ({ ok: true as const, value }),
          () => ({ ok: false as const }),
        );
    const mode: Promise<Mode> = pin.then(async (p): Promise<Mode> => {
      if (p === 'unknown') throw new No('pinUnknown');
      if (p === null || p === selfKey) return { kind: 'own', pin: p };
      const word = ctx.pins ? await readWord(ctx.pins, selfKey) : null;
      if (!word || word.root !== p) throw new No('pinOtherRoot');
      return { kind: 'member', pin: p, word, primaryAccount: readAccount(views.primary), secondAccount: readAccount(views.second) };
    });
    const nowMs = Math.floor(ctx.clock.now());
    const alone =
      (unread: WaitWhy) =>
      async (x: StandingRead): Promise<StandingRead> => {
        const m = await mode;
        if (m.kind === 'own') {
          const judged = judgeStanding({ scopeId, self, primary: x, second: x, pin: null });
          if (!judged.ahead) throw new No(judged.why === 'unread' ? unread : (named(judged.why) as WaitWhy));
        } else {
          const judged = judgeMemberIdentity({ scopeId, self, primary: x, second: x, pin: m.pin, nowMs });
          if (!judged.ok) throw new No(judged.why === 'unread' ? unread : MEMBER_WHY_OF[judged.why as Exclude<MemberWhy, 'ahead'>]);
        }
        return x;
      };
    const out: Ahead = { who: google, at, standing: Promise.resolve<Standing>('malformed'), path: loginPath(scopeId, 'google', self.sub, KEY_INDEX), banners: null, member: null, account: Promise.resolve(null) };
    out.standing = Promise.all([primaryId.then(alone('unreadPrimary')), secondId.then(alone('unreadSecond')), mode])
      .then(async ([primary, second, m]): Promise<Standing> => {
        if (m.kind === 'own') return named(judgeStanding({ scopeId, self, primary, second, pin: m.pin }).why);
        const [primaryAccount, secondAccount] = await Promise.all([m.primaryAccount, m.secondAccount]);
        const judged = judgeMember({ scopeId, self, primary, second, pin: m.pin, nowMs, primaryAccount, secondAccount, word: m.word });
        if (!judged.ahead) return MEMBER_WHY_OF[judged.why as Exclude<MemberWhy, 'ahead'>];
        out.member = { root: judged.root, linkId: judged.linkId, how: judged.how };
        return 'ahead';
      })
      .catch((e: unknown): Standing => (e instanceof No ? e.why : 'malformed'));
    out.account = mode
      .then(async (m): Promise<Settled<AccountView | null> | null> => {
        if (m.kind !== 'member') return null;
        const got = await m.primaryAccount;
        if (!got.ok) return { ok: false, error: new Error('get_account unread') };
        return { ok: true, value: parseAccountView(got.value) };
      })
      .catch((error: unknown) => (error instanceof No ? null : { ok: false as const, error }));
    const path = out.path;
    out.banners =
      this.follow && !this.emailShareOffered && this.earlyCloseAt(app)
        ? pin.then((p) => (p === null || p === selfKey ? accountBanners(ctx, google, path, null, null) : null)).catch(() => 'failed' as const)
        : null;
    return out;
  }

  /**
   * Cut A (D995, 2026-12-09): the wallet's banners for the `leave` notice, begun beside the sign-in's path read on
   * `who`'s own path, for a sign-in that has no such read from the token's arrival (an app without email login, an
   * email sign-in, a sign-in `startAhead` asked nothing for, or one whose earlier read is another identity's or too
   * old). The same conditions as `startAhead`'s read, exactly: the window may leave at all, the early close is on, and
   * the device's pin, read here, names no other root (none, or the identity itself; unreadable is not "none"). Null
   * when not begun; inside `banners`, null when the pin named another root and `'failed'` when the read failed. Used by `runLogin`
   * only for that very path and identity and only under EARLY_PATH_MAX_AGE_MS old. Decides nothing.
   */
  private bannersBeside(app: AppConfig, who: Who): Pick<Ahead, 'who' | 'at' | 'path' | 'banners'> | null {
    const { ctx } = this;
    const self = who.ref;
    if (!this.follow || this.emailShareOffered || !this.earlyCloseAt(app)) return null;
    const scopeId = ctx.config.scopeId;
    const selfKey = identityKeyHex(scopeId, self.provider, self.sub);
    const at = ctx.perfNow();
    const pin: Promise<string | null | 'unknown'> = ctx.pins ? readPin(ctx.pins, selfKey) : Promise.resolve(null);
    const path = loginPath(scopeId, self.provider, self.sub, KEY_INDEX);
    const banners = pin.then((p) => (p === null || p === selfKey ? accountBanners(ctx, who, path, null, null) : null)).catch(() => 'failed' as const);
    return { who, at, path, banners };
  }

  /**
   * D995: `standing`'s answer if it comes in time, else a wait (`slow`): in time is before slot 1 (the access token)
   * was read plus `standingGraceMs` (at once plus the grace when the token came beside the ID token), so a slow
   * provider costs a sign-in that must wait for google-match at most the grace. A wait (`aborted`) at once when the
   * sign-in is aborted. Never rejects. Only `'ahead'` lets a sign-in go ahead; the other values name the wait (D1010).
   */
  private standingInTime(standing: Promise<Standing>, slot1: Promise<unknown> | null): Promise<Standing> {
    const { timers } = this.ctx;
    const signal = this.abortCtl.signal;
    return new Promise<Standing>((resolve) => {
      let done = false;
      let timer: unknown = null;
      const onAbort = () => finish('aborted');
      const finish = (v: Standing) => {
        if (done) return;
        done = true;
        if (timer !== null) timers.clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      };
      if (signal.aborted) return finish('aborted');
      signal.addEventListener('abort', onAbort, { once: true });
      standing.then(finish, () => finish('malformed'));
      const arm = () => {
        if (!done) timer = timers.setTimeout(() => finish('slow'), this.watch.standingGraceMs);
      };
      if (slot1) slot1.then(arm, arm);
      else arm();
    });
  }

  /**
   * D995, the bounded hold: waits for the background match (`late.later`, which never rejects), `addressHoldMs` at
   * most, and ends at once when the sign-in is aborted (the caller's `check()` then throws, as after any wait). It
   * stops nothing itself: a match still running at the bound goes on in the background as before. The marks
   * `hana-match:held` and `hana-match:released` say when it began and ended. Never rejects. (An abort also stops the
   * match, whose end would end the hold a moment later; the hold's own listener is the direct path.)
   */
  private holdForAddress(late: LateMatch): Promise<void> {
    const { ctx } = this;
    const signal = this.abortCtl.signal;
    this.markLate(LATE_MATCH_MARKS.held);
    return new Promise<void>((resolve) => {
      let done = false;
      let timer: unknown = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer !== null) ctx.timers.clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        this.markLate(LATE_MATCH_MARKS.released);
        resolve();
      };
      if (signal.aborted) return finish();
      signal.addEventListener('abort', finish, { once: true });
      timer = ctx.timers.setTimeout(finish, this.watch.addressHoldMs);
      void late.later.then(finish, finish);
    });
  }

  /**
   * D995: the google-match of a sign-in that went ahead without waiting for it, in the background (modelled on
   * `recordGoogle`). The same request as the awaited one but with `link: false`: the issuer still writes the user
   * directory row and the `email_hints` row and still seals the address, and can mint no link token, send no mail and
   * prepare no code challenge for it. What it holds is its own: its abort controller, the access token (the relayed
   * one, or slot 1's from `earlyAccessRead`, whose read has its own key copies), never the follow-up channel: it can
   * write no notice, wait on no window and show no screen. It ends when the sign-in fails, is cancelled or is replaced
   * (its answer is then dropped), and RECORD_TIMEOUT_MS after it began; a 429 or 503 is retried inside that bound, by
   * google-match's own rule. After a successful sign-in it runs on to that bound.
   *
   * What its answer can do: bring the sealed address (`answer`, or `later` for the vault's late attach), and nothing
   * else. An answer that says "join this account to an email wallet" (`case_a`), or carries a token or a challenge,
   * contradicts what both providers just said: it is dropped unused, nothing is shown, the sign-in carries on to the
   * identity's own wallet (the issuer logs `late_match_disagrees` for staff). `account_mismatch`, a busy or unreachable
   * issuer, a missing or unreadable slot 1: nothing (the directory row and the hint are written at the next sign-in).
   * One thing can still end the sign-in, as it did when the match was awaited: slot 1 saying the window couldn't keep
   * the sign-in's keys (`storage_unavailable`; only the fallback flow can relay the ID token first), and only until the
   * key has arrived. Never rejects.
   */
  private matchLater(
    google: Who,
    first: RelayTokenPayload,
    commitment: MatchRequest['commitment'],
    accessRead: { read: Promise<{ ok: true; value: RelayPayload } | { ok: false; error: unknown }>; stop: () => void } | null,
    timings: Record<string, number>,
  ): LateMatch {
    const { ctx } = this;
    const issuer = ctx.issuer as IssuerApi;
    const ctl = new AbortController();
    const began = ctx.perfNow();
    const stop = () => {
      ctl.abort();
      accessRead?.stop();
    };
    this.abortCtl.signal.addEventListener('abort', stop, { once: true });
    const timer = ctx.timers.setTimeout(stop, RECORD_TIMEOUT_MS);
    this.lateStop = stop;
    const late: LateMatch = { later: Promise.resolve(null), answer: null };
    let accessToken: string | null = first.accessToken ?? null;
    const run = async (): Promise<string | null> => {
      if (!accessToken && accessRead) {
        const a = await accessRead.read;
        if (ctl.signal.aborted || !a.ok) return null;
        if ('accessToken' in a.value && !('idToken' in a.value)) accessToken = a.value.accessToken;
        else if ('error' in a.value && a.value.error === 'storage_unavailable') {
          // The window couldn't keep the sign-in's keys for its next page (G-L2) and shows that error: the sign-in
          // ends as it did when the match was awaited, unless its key has already arrived.
          if (!this.keyIn && !this.aborted) this.abort(fail('storage_unavailable', 'This browser blocked the storage the sign-in needs'));
          return null;
        }
      }
      if (!accessToken) return null;
      let backoff = MATCH_RETRY_FIRST_MS;
      for (;;) {
        if (ctl.signal.aborted) return null;
        try {
          const m = await issuer.googleMatch({ pk: ctx.config.publishableKey, accessToken, googleIdToken: google.token, commitment, link: false }, ctl.signal);
          // Stopped meanwhile (a failure, a cancel, a newer sign-in): the answer is dropped.
          if (ctl.signal.aborted) return null;
          timings.matchLate = Math.max(0, ctx.perfNow() - began);
          this.markLate(LATE_MATCH_MARKS.late);
          // A link token or a code challenge is never used here (and `link: false` asks for none): only the sealed
          // address is read. `case_a` contradicts both providers: nothing changes for the sign-in.
          const contradicts = m.decision === 'case_a' || m.emailToken !== null || m.challenge !== null;
          if (contradicts) this.markLate(LATE_MATCH_MARKS.disagreed);
          // D1043, judged apart from the line above (never skipped by it), for a sign-in that went ahead as a member:
          //  - on a remembered `silent` (no notice shown; the word was forgotten at the go-ahead): only an answer that
          //    is `linked`, Google-hosted and contradicts nothing remembers it again, for the same link; any other
          //    answer leaves it forgotten and sets `disagreed`;
          //  - on a remembered `chosen`: an answer that contradicts both providers forgets it.
          // Either way the next sign-in then waits for the match.
          const member = this.aheadMember;
          if (member?.how === 'silent') {
            if (!contradicts && m.decision === 'linked' && m.googleHosted === true) {
              void this.confirmWord(google.ref, { root: member.root, linkId: member.linkId, how: 'silent' });
            } else {
              this.lateNotSilent = true;
              this.wordForgotten = true;
              if (!contradicts) this.markLate(LATE_MATCH_MARKS.disagreed);
            }
          } else if (member && contradicts) {
            // Set before the store is touched: this sign-in's own end, if still to come, remembers nothing.
            this.wordForgotten = true;
            void this.forgetWord(google.ref);
          }
          late.answer = { sealedEmail: m.sealedEmail };
          return m.sealedEmail;
        } catch (e) {
          if (ctl.signal.aborted || !(e instanceof MatchBusy)) return null;
          if (e.retryAfterMs !== null && e.retryAfterMs > MATCH_RETRY_MAX_WAIT_MS) return null;
          const wait = Math.min(e.retryAfterMs ?? backoff, MATCH_RETRY_MAX_WAIT_MS);
          backoff = Math.min(backoff * 2, MATCH_RETRY_MAX_WAIT_MS);
          if (ctx.perfNow() + wait > began + RECORD_TIMEOUT_MS) return null;
          await sleep(ctx.timers, wait, ctl.signal);
        }
      }
    };
    // Settled the moment it is stopped, whatever its request does with the abort (a reader of the session's address
    // never waits past the bound on a request that ignores its signal).
    const stopped = new Promise<null>((resolve) => ctl.signal.addEventListener('abort', () => resolve(null), { once: true }));
    late.later = Promise.race([run().catch(() => null), stopped]).finally(() => {
      accessToken = null;
      ctx.timers.clearTimeout(timer);
      this.abortCtl.signal.removeEventListener('abort', stop);
      // Ends slot 1's read if it still runs (never written, or the match was stopped first).
      stop();
      if (this.lateStop === stop) this.lateStop = null;
      // D1043: every end but a confirming answer leaves a `silent` this sign-in went ahead on forgotten: its marker
      // stays where the word was (nothing is deleted here: a newer sign-in may have remembered a word since).
    });
    this.lateMatched = late.later.then(() => undefined);
    return late;
  }

  /**
   * A Google login of an app with email (step 7, batch 8b): google-match before any chain call, then the case's
   * screen through the follow-up channel. Returns who opens the session (Google, or the email identity when the user
   * chose "Sign in with email") and the link token to carry, if any.
   */
  private async matchGoogle(
    google: Who,
    first: RelayTokenPayload,
    commitment: { scopeId: string; sessionPublicKey: number[]; expiresAtMs: number; keyIndex: number; maxUses: number; salt: number[] },
    verify: TokenCheck,
    sessionNonceValue: string,
    /** The first google-match, already sent (`askMatch`). */
    ask: MatchAsk,
  ): Promise<{ who: Who; link: LinkPlan | null; sealedEmail: string | null }> {
    let accessToken: string | null = null;
    // Slot 1 is the window's to write (its silent email request, under second_request and D1057's sign-in-first
    // order, comes after the token): a wait only the window can end, so a closed window ends it (D347) instead of
    // holding the sign-in until LOGIN_PENDING_MS.
    await this.popupWait(() => ask.read);
    const asked = await ask.answer;
    this.check();
    // No match for this app, but the address is with the issuer: the sign-in's own answer is all there is.
    if (asked.recorded) return { who: google, link: null, sealedEmail: asked.recorded.sealedEmail };
    /** Slot 1's (or a consent answer's) Google error instead of an access token. */
    let accessError = asked.accessError;
    /** The access token the answer came for, where "Link and continue" sends it once more. */
    let kept = asked.accessToken;
    let match: GoogleMatch | null = null;
    for (let round = 1; ; round++) {
      // The popup couldn't keep the login's keys for its next page (G-L2): it shows the error; the login ends.
      if (accessError === 'storage_unavailable') throw fail('storage_unavailable', 'This browser blocked the storage the sign-in needs');
      let problem: 'declined' | 'account_mismatch' | 'unavailable' = accessError === 'access_denied' ? 'declined' : 'unavailable';
      let got = round === 1 ? asked.got : null;
      if (accessToken) {
        got = await this.googleMatch(google, accessToken, commitment, first.caseB?.linkTicket);
        kept = this.emailOffered ? null : accessToken;
        accessToken = null;
      }
      if (got === 'account_mismatch') problem = 'account_mismatch';
      // The address wasn't shared after all (the box was unticked): the same screen as a "no" to Google's question.
      else if (got?.address === 'not_shared') problem = 'declined';
      else match = got;
      if (match) break;
      // No answer: only an identity that can't be case A logs in (it has a wallet, or is in an account), D255.
      const g = await this.identityOf(google.ref);
      const known = g.status !== 'own' || g.opened || (await this.accountHasMembers(google.ref));
      if (known) return { who: google, link: null, sealedEmail: null };
      if (problem === 'unavailable') throw fail('api_unavailable', 'Journear could not check this Google account against email sign-ins; try again', { reason: 'email_match_unavailable' });
      const reason = problem === 'declined' ? 'email_consent_declined' : 'google_account_mismatch';
      // `round` screens shown so far: `round - 1`; this would be screen `round`.
      if (round > EMAIL_CONSENT_ROUNDS) throw fail('login_cancelled', 'Google’s email address is needed to open a new wallet with Google here', { reason });
      // D264: the popup explains why the address is needed and offers email instead, or Google's screen again.
      const { reply: a } = await this.askWindow({ t: 'email_consent', reason: problem, loginHint: google.ref.sub });
      if ('accessToken' in a && !('idToken' in a)) {
        accessToken = a.accessToken;
        accessError = null;
        continue;
      }
      if ('error' in a) {
        if (a.error === 'access_denied' || a.error === 'storage_unavailable') {
          accessError = a.error;
          continue;
        }
        const err = this.emailAnswerError(a.error);
        throw err.code === 'login_cancelled' ? fail('login_cancelled', 'The sign-in was cancelled', { reason }) : err;
      }
      if (!this.emailOffered || !isRelayToken(a) || a.as !== 'session' || !isJsonFormToken(a.idToken)) throw fail('token_invalid', 'The sign-in answer was refused');
      // "Sign in with email instead": an email login (Google's token is dropped unused), with its own sealed address.
      return { who: await verify.email(a.idToken, sessionNonceValue), link: null, sealedEmail: a.sealedEmail ?? null };
    }
    if (!match) throw fail('api_unavailable', 'Journear could not check this Google account against email sign-ins; try again', { reason: 'email_match_unavailable' });
    // D438: google-match's sealed address is the Google identity's: it goes with a session that identity opens.
    const sealed = match.sealedEmail;
    this.matched = { decision: match.decision, googleHosted: match.googleHosted, check: match.check, address: match.address };

    // An app without email login can't sign in with the email: it asks before anything is linked, and never offers it.
    if (match.decision === 'case_a' && !this.emailOffered) return { who: google, link: await this.linkAsk(google, match, kept, commitment), sealedEmail: sealed };
    if (match.decision === 'case_a') {
      if (match.emailToken) {
        // Only the Google-hosted silent rule mints at google-match (D119, D139); anything else is the issuer's error.
        if (!match.googleHosted || match.linkImmediate !== true) throw fail('token_invalid', 'The email issuer’s link token was refused', { reason: 'link_mismatch' });
        return { who: google, link: { token: match.emailToken, immediate: true, join: 1 }, sealedEmail: sealed };
      }
      // Not hosted (a code first), or a case A that can't link: the popup's screen, then its answer.
      const notice: FollowNotice = match.challenge && match.linkable ? { t: 'link_code', ...match.challenge } : { t: 'use_email', reason: match.linkable ? 'unavailable' : 'provider_taken' };
      const { reply: answer } = await this.askWindow(notice);
      if ('error' in answer) throw this.emailAnswerError(answer.error);
      if (!isRelayToken(answer) || !isJsonFormToken(answer.idToken)) throw fail('token_invalid', 'The sign-in answer was refused');
      if (answer.as === 'link' && notice.t === 'link_code') {
        // The code step's own `auto_link` token (case A after this popup's code, D139): judged and verified below.
        return { who: google, link: { token: answer.idToken, immediate: true, join: 1 }, sealedEmail: sealed };
      }
      if (answer.as !== 'session') throw fail('token_invalid', 'The sign-in answer was refused');
      // "Sign in with email": an email login to the wallet that address opens; Google's token is dropped unused.
      return { who: await verify.email(answer.idToken, sessionNonceValue), link: null, sealedEmail: answer.sealedEmail ?? null };
    }

    if (match.decision === 'case_b' && match.emailToken) {
      // D139: a case-B join only after this popup's own email step, for the address verified there.
      const proof = first.caseB;
      if (!proof || match.linkImmediate === null || peekEmailTokenSub(match.emailToken) !== proof.emailSub) {
        throw fail('token_invalid', 'The email issuer’s link token was refused', { reason: 'link_mismatch' });
      }
      return { who: google, link: { token: match.emailToken, immediate: match.linkImmediate, join: 2 }, sealedEmail: sealed };
    }
    // C, linked, pending, unlinked, both wallets, a plain Google login in case B: no link, the login's own path.
    return { who: google, link: null, sealedEmail: sealed };
  }

  /**
   * One google-match (the access token is never revoked, D265, so it can be sent again), retried after a 429 or 503
   * while the login has time (G-M3): the issuer's `retry-after` when it gives one (no retry when that is longer than
   * MATCH_RETRY_MAX_WAIT_MS), else a doubling backoff, at most MATCH_RETRY_BUDGET_MS of waits in all, and never past
   * MATCH_DEADLINE_MARGIN_MS before the login's own deadline. Null when the issuer can't answer; `account_mismatch`
   * when the access token is another Google account's (the user picked another one on Google's screen).
   */
  private async googleMatch(
    google: Who,
    accessToken: string,
    commitment: { scopeId: string; sessionPublicKey: number[]; expiresAtMs: number; keyIndex: number; maxUses: number; salt: number[] },
    linkTicket: string | undefined,
    /** `signal`: its own end besides the sign-in's. `confirmed`: after "Link and continue" (an app without email). */
    o: { signal?: AbortSignal; confirmed?: true; onNotEnabled?: () => void } = {},
  ): Promise<GoogleMatch | 'account_mismatch' | null> {
    const { ctx } = this;
    const issuer = ctx.issuer as IssuerApi;
    const signal = o.signal ?? this.abortCtl.signal;
    let waited = 0;
    let backoff = MATCH_RETRY_FIRST_MS;
    for (;;) {
      // D994: this attempt's round trip on the vault's clock, answered or failed (the waits between attempts aren't in it).
      const sent = ctx.perfNow();
      const answered = (): void => {
        this.matchDetail.matchRtt = (this.matchDetail.matchRtt ?? 0) + Math.max(0, ctx.perfNow() - sent);
        signinMark(SIGNIN_MARKS.matched);
      };
      signinMark(SIGNIN_MARKS.match);
      try {
        let m: GoogleMatch;
        try {
          m = await issuer.googleMatch({ pk: ctx.config.publishableKey, accessToken, googleIdToken: google.token, commitment, link: true, ...(linkTicket ? { linkTicket } : {}), ...(o.confirmed ? { confirmed: true as const } : {}) }, signal);
        } finally {
          answered();
        }
        this.check();
        return m;
      } catch (e) {
        this.check();
        if (e instanceof ApiError && e.code === 'google_account_mismatch') return 'account_mismatch';
        if (e instanceof ApiError && e.code === 'email_not_enabled') o.onNotEnabled?.();
        if (!(e instanceof MatchBusy)) return null;
        if (e.retryAfterMs !== null && e.retryAfterMs > MATCH_RETRY_MAX_WAIT_MS) return null;
        const wait = Math.min(e.retryAfterMs ?? backoff, MATCH_RETRY_MAX_WAIT_MS);
        backoff = Math.min(backoff * 2, MATCH_RETRY_MAX_WAIT_MS);
        if (waited + wait > MATCH_RETRY_BUDGET_MS || ctx.perfNow() + wait > this.startedAt + LOGIN_PENDING_MS - MATCH_DEADLINE_MARGIN_MS) return null;
        waited += wait;
        await sleep(ctx.timers, wait, signal);
        this.check();
        if (signal.aborted) return null;
      }
    }
  }

  /**
   * The first google-match of a sign-in, sent as soon as slot 1's access token is here; `matchGoogle` waits for it, or
   * the sign-in goes on beside it (a new wallet, while the check before one is on). Its answer decides nothing by
   * itself. An app the issuer has no match for (`email_not_enabled`) sends the address to google-record instead, with
   * the same token, so a new wallet's check can still find it.
   */
  private askMatch(
    google: Who,
    first: RelayTokenPayload,
    commitment: MatchRequest['commitment'],
    /** D979: slot 1's read, started beside the ID token's check (earlyAccessRead), or null. */
    accessRead: { read: Promise<{ ok: true; value: RelayPayload } | { ok: false; error: unknown }>; stop: () => void } | null,
  ): MatchAsk {
    const { ctx } = this;
    const follow = this.follow as FollowChannel;
    const issuer = ctx.issuer as IssuerApi;
    const ctl = new AbortController();
    const stop = () => {
      ctl.abort();
      accessRead?.stop();
    };
    this.abortCtl.signal.addEventListener('abort', stop, { once: true });
    this.matchStop = stop;
    const access = (async (): Promise<{ token: string | null; error: string | null }> => {
      if (first.accessToken) return { token: first.accessToken, error: null };
      if (first.access !== 'follow') return { token: null, error: null };
      const readAt = ctx.perfNow();
      const early = accessRead ? await accessRead.read : null;
      if (early && !early.ok) throw early.error;
      const a = early ? early.value : await follow.answer(0, this.abortCtl.signal, () => this.abortError);
      this.check();
      this.matchDetail.accessRead = Math.max(0, ctx.perfNow() - readAt);
      signinMark(SIGNIN_MARKS.accessRead);
      if ('accessToken' in a && !('idToken' in a)) return { token: a.accessToken, error: null };
      return { token: null, error: 'error' in a ? a.error : null };
    })();
    const answer = access.then(async ({ token, error }): Promise<MatchAnswer> => {
      const none: MatchAnswer = { got: null, accessToken: null, accessError: error, recorded: null };
      if (!token) return none;
      let refused = false;
      const got = await this.googleMatch(google, token, commitment, first.caseB?.linkTicket, { signal: ctl.signal, onNotEnabled: () => (refused = true) });
      // Stopped meanwhile (the sign-in failed, or goes on with another method): nothing more is sent for it.
      if (refused && !this.emailOffered && !ctl.signal.aborted) {
        const r = await issuer.googleRecord({ pk: ctx.config.publishableKey, accessToken: token, googleIdToken: google.token, commitment }, ctl.signal).catch(() => null);
        this.check();
        return { ...none, recorded: { sealedEmail: r?.sealedEmail ?? null } };
      }
      return { ...none, got, accessToken: this.emailOffered ? null : token };
    });
    const ask: MatchAsk = {
      read: access.then(
        () => undefined,
        () => undefined,
      ),
      answer,
      settled: null,
      // Settled the moment it is stopped, whatever its request does with the abort.
      sealed: Promise.race([
        answer.then(
          (a) => {
            ask.settled = a;
            return sealedOf(a);
          },
          () => null,
        ),
        new Promise<null>((resolve) => ctl.signal.addEventListener('abort', () => resolve(null), { once: true })),
      ]),
      stop,
    };
    void ask.sealed.then(() => this.abortCtl.signal.removeEventListener('abort', stop));
    return ask;
  }

  /**
   * The wallet is open and its match still runs beside it: from here it brings only the sealed address, as a background
   * match does (`matchLater`), and ends RECORD_TIMEOUT_MS from now.
   */
  private askBeside(ask: MatchAsk): LateMatch {
    const { ctx } = this;
    const late: LateMatch = { later: Promise.resolve(null), answer: null };
    if (ask.settled) {
      late.answer = { sealedEmail: sealedOf(ask.settled) };
      late.later = Promise.resolve(late.answer.sealedEmail);
      return late;
    }
    this.lateStop = ask.stop;
    const timer = ctx.timers.setTimeout(ask.stop, RECORD_TIMEOUT_MS);
    late.later = ask.sealed.then((sealed) => {
      ctx.timers.clearTimeout(timer);
      if (this.lateStop === ask.stop) this.lateStop = null;
      if (ask.settled) late.answer = { sealedEmail: sealed };
      return sealed;
    });
    this.lateMatched = late.later.then(() => undefined);
    return late;
  }

  /**
   * One screen in the window and its answer, for a sign-in that can't go on without the person. A window that was let
   * go (or a sign-in with no channel) shows nothing any more: the sign-in ends as "try again", never without the screen.
   */
  private async askWindow(n: FollowNotice): Promise<{ slot: number; reply: RelayPayload }> {
    // The `leave` slot still waiting for its banners is given up: the window stays for this screen.
    this.settleLeave(null);
    const follow = this.follow;
    if (!follow || this.windowReleased || !follow.hasRoom(2)) throw fail('api_unavailable', 'The sign-in could not finish; try again');
    const slot = await follow.notice(n, true);
    const reply = await this.popupWait(() => follow.answer(slot, this.abortCtl.signal, () => this.abortError));
    this.check();
    return { slot, reply };
  }

  /**
   * "This email already has a wallet", in an app without email login: "Link and continue" asks google-match again with
   * the person's yes, which gives the link (a Google-hosted address) or a code to type in the window. "No" goes back to
   * the sign-in choices, with nothing linked. Null: the match has nothing to link any more (the sign-in's own answer
   * decides). Where linking can't be done the window points to the person's own wallet page, and the sign-in ends there.
   */
  private async linkAsk(google: Who, match: GoogleMatch, accessToken: string | null, commitment: MatchRequest['commitment']): Promise<LinkPlan | null> {
    this.checked = true;
    this.told = true;
    if (!match.linkable || !accessToken) return this.cantLink();
    const asked = await this.askWindow({ t: 'link_ask', canLink: true });
    this.linkAnswer(asked);
    const got = await this.googleMatch(google, accessToken, commitment, undefined, { confirmed: true });
    if (!got || got === 'account_mismatch') throw fail('api_unavailable', 'Journear could not check this Google account against email sign-ins; try again', { reason: 'email_match_unavailable' });
    if (got.decision !== 'case_a') return null;
    if (got.emailToken) {
      if (!got.googleHosted || got.linkImmediate !== true) throw fail('token_invalid', 'The email issuer’s link token was refused', { reason: 'link_mismatch' });
      return { token: got.emailToken, immediate: true, join: 1 };
    }
    if (!got.linkable || !got.challenge) return this.cantLink();
    const { reply, slot } = await this.askWindow({ t: 'link_ask', canLink: true, challenge: got.challenge });
    if ('choice' in reply && reply.choice === 'no') throw new OtherSignIn(slot);
    if ('error' in reply) throw this.emailAnswerError(reply.error);
    if (!isRelayToken(reply) || reply.as !== 'link' || !isJsonFormToken(reply.idToken)) throw fail('token_invalid', 'The sign-in answer was refused');
    return { token: reply.idToken, immediate: true, join: 1 };
  }

  private linkAnswer({ slot, reply }: { slot: number; reply: RelayPayload }): void {
    if ('choice' in reply && reply.choice === 'link') return;
    if ('choice' in reply && reply.choice === 'no') throw new OtherSignIn(slot);
    if ('error' in reply) throw this.emailAnswerError(reply.error);
    throw fail('token_invalid', 'The sign-in answer was refused');
  }

  /** The wallet opens in the person's own wallet page only: the window says so, and the sign-in ends when it closes. */
  private async cantLink(): Promise<never> {
    const { reply } = await this.askWindow({ t: 'link_ask', canLink: false });
    if ('error' in reply) throw this.emailAnswerError(reply.error);
    throw fail('login_cancelled', 'The sign-in was cancelled');
  }

  /** `link_pending` from POST /v1/login while the check is on: it may be the other sign-in with this address that waits. */
  private pendingTells(e: unknown): void {
    if (!(e instanceof VaultError) || e.code !== 'link_pending') return;
    this.checked = true;
    this.told = true;
  }

  /** The other sign-in opens this person's wallet, but the app doesn't offer it. */
  private notOfferedHere(r: Refusal): VaultError {
    return this.stopWith('sign_in_not_offered', fail('login_method_unavailable', 'This app can’t open this wallet').fromRequest(r.from));
  }

  /**
   * POST /v1/login refused a new wallet (nothing was sent to NEAR): what the sign-in does next, changed in `st` for the
   * same login sent again, or an error that ends it (OtherSignIn: the person goes on with the other sign-in). Only an
   * answer of the login itself ever lets a new wallet open; google-match's answer brings a link or a screen, no more.
   */
  private async refused(r: Refusal, st: TokenRound, askNow: () => MatchAsk | null, match: (ask: MatchAsk) => Promise<{ who: Who; link: LinkPlan | null; sealedEmail: string | null }>, emailAgain: (token: string) => Promise<Who>): Promise<void> {
    const tryAgain = () => fail('api_unavailable', 'The sign-in could not finish; try again').fromRequest(r.from);
    this.checked = true;
    // Those two say nothing about another sign-in: only that Google's address, or google-match, was still missing.
    if (r.code !== 'google_address_needed' && r.code !== 'match_first') this.told = true;
    const wasAhead = st.ahead;
    st.ahead = false;
    st.refusals += 1;
    if (st.refusals > REFUSED_ROUNDS_MAX) throw tryAgain();
    const google = st.who.ref.provider === 'google';
    // What google-match says is needed now: a link to carry, a screen, or the address stored by the time it answered.
    if (google && !st.link && !st.asked && r.code !== 'other_sign_in_in_use') {
      const ask = st.ask ?? askNow();
      if (!ask) throw tryAgain();
      st.ask = ask;
      st.asked = true;
      const decided = await match(ask);
      const changed = decided.who !== st.who || decided.link !== null;
      st.who = decided.who;
      st.link = decided.link;
      st.sealedEmail = decided.sealedEmail;
      if (changed) return;
    }
    switch (r.code) {
      case 'google_address_needed':
        if (this.matched?.address === 'not_verified') throw this.stopWith('google_email_unverified', fail('api_unavailable', API_FAILED_MESSAGE).fromRequest(r.from));
        if (!google || st.addressAgain) throw tryAgain();
        st.addressAgain = true;
        return;
      case 'match_first':
        // Its only meaning is "you were ahead": a login that wasn't has nothing more to wait for.
        if (!wasAhead) throw tryAgain();
        return;
      case 'google_wallet_unknown': {
        const hasEmail = isJsonFormToken(st.who.token) || st.link !== null;
        if (!hasEmail || st.noGoogleHere) throw tryAgain();
        await this.googleBefore();
        st.noGoogleHere = true;
        return;
      }
      case 'other_sign_in_in_use':
      case 'other_sign_in_has_wallet': {
        const has = r.code === 'other_sign_in_has_wallet';
        if (has && st.link) throw fail('link_refused', 'The sign-in methods can’t be linked', { reason: 'has_wallet' }).fromRequest(r.from);
        // The other sign-in is never this one: an answer that says so has nothing to show.
        if (r.method === null || (r.method === 'google') === google) throw tryAgain();
        if (r.method === 'email' && has) {
          if (!this.emailOffered) await this.cantLink();
          const { reply } = await this.askWindow({ t: 'use_email', reason: 'unavailable' });
          if ('error' in reply) throw this.emailAnswerError(reply.error);
          if (!isRelayToken(reply) || reply.as !== 'session' || !isJsonFormToken(reply.idToken)) throw fail('token_invalid', 'The sign-in answer was refused');
          st.who = await emailAgain(reply.idToken);
          st.sealedEmail = reply.sealedEmail ?? null;
          return;
        }
        if (r.method === 'google' ? !this.googleOffered : !this.emailOffered) throw this.notOfferedHere(r);
        const { slot, reply } = await this.askWindow(
          has ? { t: 'use_other', method: 'google', why: 'has_wallet', ...(r.root ? { root: r.root } : {}) } : { t: 'use_other', method: r.method, why: 'in_use' },
        );
        if ('choice' in reply && reply.choice === 'other') throw new OtherSignIn(slot);
        if ('error' in reply) throw this.emailAnswerError(reply.error);
        throw fail('token_invalid', 'The sign-in answer was refused');
      }
    }
  }

  /**
   * "Used Google here before?" Returns after a "No" (the sign-in goes on, saying so). A "Yes" goes on with Google where
   * the app has it, else the window points to the person's own wallet page.
   */
  private async googleBefore(): Promise<void> {
    const { slot, reply } = await this.askWindow({ t: 'google_before' });
    if ('choice' in reply && reply.choice === 'no') return;
    if ('choice' in reply && reply.choice === 'yes') {
      if (this.googleOffered) throw new OtherSignIn(slot);
      return this.cantLink();
    }
    if ('error' in reply) throw this.emailAnswerError(reply.error);
    throw fail('token_invalid', 'The sign-in answer was refused');
  }

  /** Whether `identity` answers, before google-match does, that this Google account has no wallet and is in none. */
  private async newBefore(early: EarlyPath, ask: MatchAsk): Promise<boolean> {
    const got = await Promise.race([early.identity, ask.sealed.then(() => null)]);
    this.check();
    if (!got?.ok) return false;
    const v = got.value;
    return v.status === 'own' && !v.opened && v.key === identityKeyHex(this.ctx.config.scopeId, early.self.provider, early.self.sub);
  }

  /**
   * token_first's record (D269, D270), in the background: slot 1's access token, then the issuer's google-record with
   * the login's verified Google token and session commitment. Best effort: nothing it does (a missing slot, the
   * issuer down or slow, a refusal) reaches the login, and it gives up after RECORD_TIMEOUT_MS. A missed record is
   * written at the user's next login (the directory's rows are upserts). No retry: it would only hold the access
   * token longer for a row the next login writes anyway.
   */
  private recordGoogle(google: Who, commitment: MatchRequest['commitment'], relayKey: Uint8Array, followKey: Uint8Array): Promise<string | null> {
    const { ctx } = this;
    const issuer = ctx.issuer as IssuerApi;
    const keys = { relayKey: Uint8Array.from(relayKey), followKey: Uint8Array.from(followKey) };
    const ctl = new AbortController();
    const timer = ctx.timers.setTimeout(() => ctl.abort(), RECORD_TIMEOUT_MS);
    const run = async (): Promise<string | null> => {
      const { id, readKey } = followSlot(keys.followKey, 1);
      const a = await readSlot(ctx.api, ctx.timers, keys.relayKey, id, readKey, ctl.signal, () => (ctl.signal.aborted ? fail('login_timeout', 'The record took too long') : null));
      if (!('accessToken' in a) || 'idToken' in a) return null;
      signinMark(SIGNIN_MARKS.record);
      const r = await issuer.googleRecord({ pk: ctx.config.publishableKey, accessToken: a.accessToken, googleIdToken: google.token, commitment }, ctl.signal).finally(() => signinMark(SIGNIN_MARKS.recorded));
      // D438: its sealed address goes with the session (the vault attaches it when it arrives).
      return r.sealedEmail;
    };
    const sealed = run()
      .catch(() => null)
      .finally(() => {
        ctx.timers.clearTimeout(timer);
        zero(keys.relayKey, keys.followKey);
      });
    this.recorded = sealed.then(() => undefined);
    return sealed;
  }

  /**
   * D133: judge the link from fresh reads of both identities and their accounts, verify the link token against the
   * chain's email keys with exactly the nonce that judgement gives, and refuse on any mismatch. Returns the path's
   * identity (the account root) and the joining identity.
   */
  private async judgeLink(who: Who, link: LinkPlan, sessionHash: Uint8Array, verify: TokenCheck): Promise<{ pathIdentity: IdentityRef; joiner: IdentityRef }> {
    const { ctx } = this;
    const scopeId = ctx.config.scopeId;
    const eSub = peekEmailTokenSub(link.token);
    if (!eSub) throw fail('token_invalid', 'The link token was refused', { reason: 'link_mismatch' });
    const eRef: IdentityRef = { provider: EMAIL_PROVIDER, sub: eSub };
    let open: boolean;
    let x: LinkSide;
    let e: LinkSide;
    try {
      const [o, xi, xa, ei, ea] = await Promise.all([
        ctx.near.linksOpen(),
        ctx.near.identity(scopeId, who.ref.provider, who.ref.sub),
        ctx.near.account(scopeId, who.ref.provider, who.ref.sub),
        ctx.near.identity(scopeId, eRef.provider, eRef.sub),
        ctx.near.account(scopeId, eRef.provider, eRef.sub),
      ]);
      open = o;
      x = { ref: who.ref, identity: xi, account: xa };
      e = { ref: eRef, identity: ei, account: ea };
    } catch {
      this.check();
      throw fail('api_unavailable', 'Could not read the sign-in methods on NEAR', { reason: 'identity_unchecked' });
    }
    this.check();
    if (!open) throw fail('link_refused', 'Linking is not open on this network yet', { reason: 'links_unavailable' });
    let judged;
    try {
      judged = judgeAutoLink({ signer: ctx.env.signer, scopeId, sessionHash, session: x, link: e, immediate: link.immediate });
    } catch (err) {
      if (err instanceof ViewShapeError) throw fail('api_unavailable', 'The NEAR RPC answered another identity', { reason: 'identity_unchecked' });
      throw err;
    }
    if (!judged.ok) {
      if (judged.reason === 'pending') throw fail('link_pending', 'This sign-in method’s link to an account is pending');
      throw fail('link_refused', 'The sign-in methods can’t be linked', { reason: judged.reason === 'not_immediate' ? 'link_mismatch' : judged.reason });
    }
    if (judged.join !== link.join) throw fail('link_refused', 'The link no longer matches the chain', { reason: 'link_mismatch' });
    const target = judged.pathIdentity;
    // An automatic link into a wallet made with a passkey stays refused (D1045): a backup that is already in that
    // wallet opens it (`ownPath`), but no sign-in joins one automatically here (the spec leaves that undecided).
    if (!PATH_PROVIDERS.includes(target.provider)) throw fail('login_method_unavailable', 'This wallet’s sign-in method isn’t supported here', { reason: 'root_unsupported' });
    // D263: the account root's path, unless it is the session identity's own, on both providers (the target side's
    // view named it: the email identity's in case A, the session identity's in case B).
    if (!sameRef(target, who.ref)) {
      const via = link.join === JOIN_SESSION_IDENTITY ? e : x;
      await this.confirmed(via.ref, via.identity, target);
    }
    const checked = await verify.emailWithNonce(link.token, judged.nonce);
    if (checked.sub !== eSub) throw fail('token_invalid', 'The link token was refused', { reason: 'link_mismatch' });
    return { pathIdentity: judged.pathIdentity, joiner: link.join === 1 ? who.ref : eRef };
  }

  /**
   * GET /v1/app for this login, asked once more after a network error or a 5xx (the failed request was dropped from
   * the cache, so the second call is a fresh request): a cold or briefly failing API shouldn't end the sign-in. A
   * refusal (4xx) is final.
   */
  private async appConfigWithRetry(): Promise<AppConfig> {
    try {
      return await this.ctx.appConfig();
    } catch (e) {
      this.check();
      if (e instanceof ApiError && e.status > 0 && e.status < 500) throw e;
      return this.ctx.appConfig();
    }
  }

  /**
   * D1045: a Google or email sign-in that is an active member (a backup) of a wallet made with a passkey opens that
   * wallet's path, the passkey's own, only where this vault holds such a wallet's session at all (passkey.ts
   * `passkeyWalletsOpen`: the build's switch and the page's SDK). Elsewhere the member is refused as before
   * (`root_unsupported`). The path is the root's as the chain names it; every rule of a member's sign-in applies
   * unchanged (both providers, the member's notice, the pin).
   */
  private pathOptions(): { passkeyRoot: boolean } {
    return { passkeyRoot: passkeyWalletsOpen(this.ctx.env, this.ctx.sdk) };
  }

  /**
   * The path a session of `self` derives (batch 7): its own, or its account root's, which must then be confirmed on
   * both providers (D263); a pending member is refused. With the view it came from (D962: the member's notice reads
   * that one, not a second read). The root may be a passkey (D1045, `pathOptions`): the path is then that passkey's
   * own, `{scope}#passkey#{sub}#{key_index}`, the one its own sign-in derives.
   */
  private async ownPath(self: IdentityRef, early: EarlyPath | null = null): Promise<{ path: string; view: IdentityView }> {
    const view = await this.identityOf(self, early);
    let p;
    try {
      p = pathIdentity(this.ctx.config.scopeId, self, view, this.pathOptions());
    } catch {
      throw fail('api_unavailable', 'The NEAR RPC answered another identity', { reason: 'identity_unchecked' });
    }
    if (p.kind === 'pending') {
      throw fail('link_pending', 'This sign-in method’s link to an account is pending', p.effectiveAtMs === null ? undefined : { effectiveAtMs: p.effectiveAtMs });
    }
    if (p.kind === 'unsupported') throw fail('login_method_unavailable', 'This wallet’s sign-in method isn’t supported here', { reason: 'root_unsupported' });
    if (p.linked) await this.confirmed(self, view, p.identity, early);
    return { path: loginPath(this.ctx.config.scopeId, p.identity.provider, p.identity.sub, KEY_INDEX), view };
  }

  /**
   * `get_identity` of `self` on the vault's RPC, its key checked against the one computed here (W-L2). D980: the early
   * read's answer when it has one (a failed early read is dropped and the view read now, as before).
   */
  private async identityOf(self: IdentityRef, early: EarlyPath | null = null): Promise<IdentityView> {
    let v: IdentityView;
    const got = early && sameRef(early.self, self) ? await early.identity : null;
    if (got?.ok) v = got.value;
    else {
      try {
        v = await this.ctx.near.identity(this.ctx.config.scopeId, self.provider, self.sub);
      } catch (e) {
        this.check();
        if (e instanceof VaultError) throw e;
        throw fail('api_unavailable', 'Could not read the sign-in method on NEAR', { reason: 'identity_unchecked' });
      }
    }
    this.check();
    if (v.key !== identityKeyHex(this.ctx.config.scopeId, self.provider, self.sub)) throw fail('api_unavailable', 'The NEAR RPC answered another identity', { reason: 'identity_unchecked' });
    return v;
  }

  /**
   * D263: `path`, named by `via`'s view, confirmed on both providers; refused (`api_unavailable`) otherwise. D980: when
   * the early round read these four views for this very view (the same object, the same root), confirmPath judges those
   * answers, with the same rule (both providers, every answer in, all agreeing); else it reads them now.
   */
  private async confirmed(via: IdentityRef, viaView: IdentityView, path: IdentityRef, early: EarlyPath | null = null): Promise<void> {
    const snap = early && sameRef(early.self, via) ? await early.confirm : null;
    const views = snap && snap.view === viaView && sameRef(snap.root, path) ? earlyViews(this.ctx.config.scopeId, snap.raw) : retriedViews(this.ctx, this.abortCtl.signal);
    try {
      await confirmPath({ scopeId: this.ctx.config.scopeId, via, viaView, path, views });
    } catch (e) {
      this.check();
      if (e instanceof PathCheckError) {
        throw fail('api_unavailable', e.reason === 'path_disputed' ? 'NEAR providers disagree about the wallet this sign-in opens; try again later' : 'The wallet this sign-in opens could not be confirmed on NEAR; try again', {
          reason: e.reason,
        });
      }
      throw e;
    }
    this.check();
  }

  /**
   * D263: the root this device last opened for `self`. The same, none yet, or `self` (own → member: a link activated,
   * already confirmed on both providers): nothing more. Any other change (unlinked: member → own; another account)
   * is confirmed on both providers now, or refused. A read that fails or doesn't answer within PIN_READ_TIMEOUT_MS (a
   * stuck IndexedDB) fails closed: the path is confirmed on both providers unless it is `self`'s own (which only the
   * MPC can answer for: the pairing check covers it).
   */
  private async checkPin(self: IdentityRef, now: IdentityRef): Promise<void> {
    const pins = this.ctx.pins;
    if (!pins) return;
    const scopeId = this.ctx.config.scopeId;
    const selfKey = identityKeyHex(scopeId, self.provider, self.sub);
    const nowKey = identityKeyHex(scopeId, now.provider, now.sub);
    const pinned = await readPin(pins, selfKey);
    this.check();
    if (pinned === 'unknown') {
      if (nowKey !== selfKey) await this.confirmed(self, await this.identityOf(self), now);
      return;
    }
    if (!pinned || pinned === nowKey || pinned === selfKey) return;
    await this.confirmed(self, await this.identityOf(self), now);
  }

  /** After a derivation that passed its pairing check: the root `self` opened, for the next login's checkPin. */
  private async writePin(self: IdentityRef, root: IdentityRef): Promise<void> {
    try {
      const scopeId = this.ctx.config.scopeId;
      await this.ctx.pins?.set(identityKeyHex(scopeId, self.provider, self.sub), identityKeyHex(scopeId, root.provider, root.sub));
    } catch {
      // Storage: the next login has no pin to compare, as on a new device.
    }
  }

  /**
   * D1043: after a sign-in whose key passed the pairing check, beside its pin: the word for the member link it signed
   * in through. Remembered: `chosen` when the chain alone worded the notice so (a link made by choice), `silent` when
   * the awaited google-match judged an automatic link the same person's own address. Forgotten: any other wording
   * (the next sign-in waits for the match). Left as it is: a sign-in that went ahead on the remembered `silent` (its
   * marker replaced the word at the go-ahead and only its background match writes the word back, `matchLater`), and a
   * sign-in that worded no member notice (its own wallet: the pin's own write forgets a word for another root).
   * Never throws.
   */
  private async writeWord(self: IdentityRef): Promise<void> {
    const n = this.noticed;
    const pins = this.ctx.pins;
    if (!n || !pins?.setWord || n.by === 'remembered') return;
    // Not after this sign-in's own background match forgot it (whichever of the two comes first, the word ends forgotten).
    const how: MemberWord['how'] | null = this.wordForgotten ? null : n.by === 'chain' && n.how === 'chosen' ? 'chosen' : n.by === 'match' && n.how === 'silent' ? 'silent' : null;
    try {
      await pins.setWord(identityKeyHex(this.ctx.config.scopeId, self.provider, self.sub), how ? { root: n.rootKey, linkId: n.linkId, how } : null);
    } catch {
      // Storage: nothing is remembered; the next sign-in waits, as on a new device.
    }
  }

  /**
   * D1043 (confirm or forget): replaces the remembered `silent` by this sign-in's marker, in the page and the store,
   * and says whether that was recorded, within PIN_READ_TIMEOUT_MS. False (the stored word is no longer the one this
   * sign-in was judged on, or a store that refuses, hangs, or has no such method): the caller waits for the match.
   * Never rejects.
   */
  private useWord(self: IdentityRef, word: MemberWord): Promise<boolean> {
    const pins = this.ctx.pins;
    const use = pins?.useWord;
    if (!pins || !use) return Promise.resolve(false);
    const nonce = toHex(randomBytes(16));
    const selfKey = identityKeyHex(this.ctx.config.scopeId, self.provider, self.sub);
    return new Promise<boolean>((resolve) => {
      // Settled once: an answer that comes after the bound changes nothing (this sign-in already waits for the match,
      // and holds no marker to confirm over).
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        realTimers.clearTimeout(timer);
        if (ok) this.wordNonce = nonce;
        resolve(ok);
      };
      // Real time, as `readPin`.
      const timer = realTimers.setTimeout(() => done(false), PIN_READ_TIMEOUT_MS);
      try {
        use.call(pins, selfKey, nonce, word).then(
          (ok) => done(ok === true),
          () => done(false),
        );
      } catch {
        done(false);
      }
    });
  }

  /** D1043: writes a confirmed `silent` back over this sign-in's own marker, if it is still there; best effort. */
  private async confirmWord(self: IdentityRef, word: MemberWord): Promise<void> {
    const nonce = this.wordNonce;
    if (!nonce) return;
    try {
      await this.ctx.pins?.confirmWord?.(identityKeyHex(this.ctx.config.scopeId, self.provider, self.sub), nonce, word);
    } catch {
      // Storage: nothing is remembered; the next sign-in waits.
    }
  }

  /** D1043: forgets the identity's remembered word; best effort. */
  private async forgetWord(self: IdentityRef): Promise<void> {
    try {
      await this.ctx.pins?.setWord?.(identityKeyHex(this.ctx.config.scopeId, self.provider, self.sub), null);
    } catch {
      // Storage: the word may stay (this page's own copy is forgotten whatever the store does).
    }
  }

  private async accountHasMembers(self: IdentityRef): Promise<boolean> {
    try {
      const a = await this.ctx.near.account(this.ctx.config.scopeId, self.provider, self.sub);
      return a !== null && a.members.length > 0;
    } catch {
      this.check();
      throw fail('api_unavailable', 'Could not read the sign-in method on NEAR', { reason: 'identity_unchecked' });
    }
  }

  /**
   * After a pairing failure: the path the contract gave the session, if `get_identity` now names it for this
   * identity (a link changed between the read and the transaction); else null. The caller takes it only when it is
   * the identity's own (D962: a root's path would open the shared wallet without the member's notice).
   */
  private async movedPath(sessionKey: SessionKey, self: IdentityRef, used: string): Promise<string | null> {
    let s: SessionView | null;
    let view: IdentityView;
    let p;
    try {
      [s, view] = await Promise.all([this.ctx.near.getSession(sessionKey.publicKey), this.ctx.near.identity(this.ctx.config.scopeId, self.provider, self.sub)]);
      p = pathIdentity(this.ctx.config.scopeId, self, view, this.pathOptions());
    } catch {
      return null;
    }
    this.check();
    if (!s || p.kind !== 'path' || s.scope_id !== this.ctx.config.scopeId) return null;
    const now = loginPath(this.ctx.config.scopeId, p.identity.provider, p.identity.sub, KEY_INDEX);
    if (now === used || s.path !== now) return null;
    // The session and the view come from one provider: a root's path is taken only once both providers confirm it.
    if (p.linked) await this.confirmed(self, view, p.identity);
    return now;
  }

  /** The link this login made, from the joiner's view (pending: when it activates). */
  private async madeLink(joiner: IdentityRef, link: LinkPlan): Promise<MadeLink> {
    const now = Math.floor(this.ctx.clock.now());
    if (link.immediate) return { provider: joiner.provider as LoginMethod, status: 'active', effectiveAtMs: now };
    try {
      const v = await this.ctx.near.identity(this.ctx.config.scopeId, joiner.provider, joiner.sub);
      return { provider: joiner.provider as LoginMethod, status: v.status === 'member' ? 'active' : 'pending', effectiveAtMs: v.effectiveAtMs ?? now };
    } catch {
      return { provider: joiner.provider as LoginMethod, status: 'pending', effectiveAtMs: now };
    }
  }

  /** An email step's `{error}` answer as the login's error (D245). */
  private emailAnswerError(error: string): VaultError {
    // The popup couldn't store its next page's keys (G-L2): it says so itself.
    if (error === 'storage_unavailable') return fail('storage_unavailable', 'This browser blocked the storage the sign-in needs');
    if (error === 'email_other_wallet') return fail('login_method_unavailable', 'This email belongs to a wallet this app can’t open');
    const email = Object.hasOwn(EMAIL_RELAY_ERRORS, error) ? EMAIL_RELAY_ERRORS[error] : undefined;
    if (email === 'rate_limited') return fail('rate_limited', 'Too many attempts, try again later');
    if (email === 'login_method_unavailable') return fail('login_method_unavailable', 'Email sign-in is not available for this app');
    if (email === 'code_invalid') return fail('code_invalid', 'The sign-in code was wrong');
    if (email === 'challenge_expired') return fail('challenge_expired', 'The sign-in code expired');
    return fail('login_cancelled', 'The sign-in was cancelled');
  }

  /**
   * Step 11 (background): the vault's last word to the popup, `done` with the account's link banners, and a banner's
   * Cancel or Remove when the user picks one. Never fails the login (it already succeeded).
   */
  private afterword(who: Who, path: string, linked: MadeLink | null, passkey: PasskeyBannerSignIn | null = null): void {
    const follow = this.follow;
    this.follow = null;
    if (!follow) return;
    // D990: the window has left: nobody reads a last word or answers a banner.
    if (this.windowHasLeft) {
      follow.close();
      return;
    }
    // Piece 6-4: a passkey wallet offered its later backup: the last word carries the offer (or, when the wallet got a
    // backup meanwhile, the usual banners).
    const backup = this.backup;
    const ctx = this.ctx;
    const emailOn = this.emailOffered;
    const last = backup
      ? backup.offer.then((o) => (o ? new BackupAfterword(ctx, follow, who, o, backup.credentialId, emailOn, backup.oneWallet).run() : new Afterword(ctx, follow, who, path, linked, passkey).run()))
      : new Afterword(ctx, follow, who, path, linked, passkey).run();
    void Promise.allSettled([last, this.windowSlotsFilled()]).finally(() => follow.close());
  }

  /**
   * D865: a sign-in of an active member (it opens another identity's wallet, the account root's) asks the user first,
   * through the follow-up channel: `member_link` names the root's method and since when; the popup answers `keep` (the
   * login goes on; a device that kept this link answers at once) or `remove`: the login ends (`login_cancelled`,
   * `data.reason: 'link_remove'`) and `MemberRemove` takes the channel for the removal's own proof, with its own wait.
   * Nothing is asked of an identity on its own path, a login that just made its link (its banner says so), or a login
   * without the channel (but a backup of a passkey's wallet is refused without one, D1045). D962: `view` is the one `ownPath` resolved the path from and confirmed on both providers (no
   * second read, so no failed read can skip the notice); a view that doesn't say this identity is an active member of
   * the path's owner, since a known time, refuses the sign-in (`api_unavailable`) rather than skip the notice.
   */
  private async memberNotice(who: Who, path: string, view: IdentityView, early: EarlyPath | null = null): Promise<void> {
    const follow = this.follow;
    const root = pathOwner(path);
    if (!root) throw fail('api_unavailable', 'The sign-in’s path names no identity', { reason: 'identity_unchecked' });
    if (sameRef(root, who.ref)) return;
    // D1045: a backup of a wallet made with a passkey is never let in without the notice. A sign-in with no channel to
    // show it on (an app without email in an env without the email issuer's record step) is refused as it was before
    // such wallets opened here: the notice is what tells this sign-in's holder that a passkey they may not hold opens
    // the same wallet. Every other member's sign-in without the channel goes on, as before.
    if (!follow && root.provider === PASSKEY_PROVIDER) throw fail('login_method_unavailable', 'This wallet’s sign-in method isn’t supported here', { reason: 'root_unsupported' });
    if (!follow) return;
    const scopeId = this.ctx.config.scopeId;
    if (view.status !== 'member' || !view.root || !sameRef(view.root, root) || view.effectiveAtMs === null) {
      throw fail('api_unavailable', 'The NEAR view of this sign-in method doesn’t match the wallet it opens', { reason: 'identity_unchecked' });
    }
    const rootKey = identityKeyHex(scopeId, root.provider, root.sub);
    const linkId = memberLinkId(rootKey, view.key, view.effectiveAtMs);
    const worded = await this.memberLinkHow(who, root, view.key, linkId, early);
    const how = worded.how;
    this.noticed = { rootKey, linkId, how, by: worded.by };
    if (how === 'silent') return;
    // D1048: a passkey whose removal is in force opens nothing any more; the notice says it was removed, and when.
    // Only when both providers' account shows the same removal in force: one view's word alone keeps the older line.
    let gone: RetirementView | null = null;
    if (root.provider === PASSKEY_PROVIDER && view.retirement?.inForce) {
      const views = this.ctx.near.independent(this.abortCtl.signal);
      try {
        const r = views ? ((await readBackupAccount(views, scopeId, who.ref, root))?.retirement ?? null) : null;
        if (r?.inForce && sameRemoval(view.retirement, r)) gone = view.retirement;
      } catch {
        gone = null;
      }
      this.check();
    }
    const rootRemoved = gone ? { rootRemoved: { atMs: gone.inForceAtMs ?? gone.effectiveAtMs, waitMs: Math.max(0, gone.effectiveAtMs - gone.requestedAtMs) } } : {};
    const slot = await follow.notice({ t: 'member_link', method: who.ref.provider, rootProvider: root.provider, sinceMs: view.effectiveAtMs, linkId, how, ...rootRemoved }, true);
    const answer = await this.popupWait(() => follow.answer(slot, this.abortCtl.signal, () => this.abortError));
    this.check();
    if ('choice' in answer && answer.choice === 'keep') return;
    if ('choice' in answer && answer.choice === 'remove') {
      this.follow = null;
      void Promise.allSettled([new MemberRemove(this.ctx, follow, who).run(), this.windowSlotsFilled()]).finally(() => follow.close());
      throw fail('login_cancelled', 'The sign-in was stopped to remove this sign-in method from the wallet', { reason: 'link_remove' });
    }
    if ('error' in answer) throw this.emailAnswerError(answer.error);
    throw fail('token_invalid', 'The sign-in answer was refused');
  }

  /**
   * D865 (decided by the user): how the link was made, from what the chain and the issuer record, never from the
   * partner. An email member joined by a choice in a sign-in window (case B's "Link and continue", or an app's
   * add-a-sign-in): `chosen`. A Google member of an email account: `auto` (the contract's `Member.auto`, made by
   * automatic linking, read with `get_account` on the vault's RPC) and google-match's answer for this very login (the
   * issuer, from Google's own userinfo with this login's access token): `linked` (this Google account's verified address
   * is in this account) and Google-hosted means the same person's Gmail or Workspace address joined silently (case A,
   * D119): `silent`, no notice. `linked` and not hosted: case A after "Link and continue": `chosen`. `auto` false (an
   * explicit link): `chosen`. Anything that can't be told (no google-match in this app, the issuer down, another
   * answer, the account unreadable): `automatic`, shown with words that don't push removal.
   * With what worded it (`by`): the chain alone, the awaited match, or (D1043) the word this browser remembers for this
   * very link, for a sign-in that went ahead on it.
   */
  private async memberLinkHow(
    who: Who,
    root: IdentityRef,
    memberKey: string,
    linkId: string,
    early: EarlyPath | null = null,
  ): Promise<{ how: 'chosen' | 'automatic' | 'silent'; by: 'chain' | 'match' | 'remembered' | 'unknown' }> {
    if (who.ref.provider !== 'google' || root.provider !== EMAIL_PROVIDER) return { how: 'chosen', by: 'chain' };
    let auto: boolean | null = null;
    // D980: the early round's `get_account` when it has one (a failed early read is dropped and read now, as before).
    const got = early && sameRef(early.self, who.ref) ? await early.account : null;
    try {
      const account = got?.ok ? got.value : await this.ctx.near.account(this.ctx.config.scopeId, who.ref.provider, who.ref.sub);
      const m = account?.members.find((x) => x.key === memberKey);
      auto = m ? m.auto : null;
    } catch {
      this.check();
    }
    if (auto === false) return { how: 'chosen', by: 'chain' };
    const match = this.matched;
    if (auto === true && match?.decision === 'linked') return { how: match.googleHosted ? 'silent' : 'chosen', by: 'match' };
    // D1043: this sign-in went ahead (no awaited match) because this browser remembers that the last awaited match
    // judged this very link `silent`: no notice, as that sign-in had none. Not once its own background match has
    // already answered something else.
    const ahead = this.aheadMember;
    if (auto === true && match === null && ahead?.how === 'silent' && ahead.linkId === linkId && !this.lateNotSilent) return { how: 'silent', by: 'remembered' };
    return { how: 'automatic', by: 'unknown' };
  }

  /**
   * Piece 6-5b (docs/passkey-spec.md 6.5, F): a Google or email sign-in that is an active backup of a wallet made
   * with a passkey, while that passkey's removal waits. Before the wallet opens, the window is told (`removal_waiting`:
   * the date, whether this very sign-in asked) and answers Continue (`{choice: 'keep'}`: the sign-in goes on, the
   * removal left waiting) or, when a stop could be offered, the proof of "Keep this passkey": a fresh sign-in of this
   * method over the `link_change` nonce of `cancel-retire-root` for this root, this member, the account's epoch and a
   * fresh salt (passkey.ts `backupRemovalOffer`, from the account read on both providers). The vault checks the proof
   * (the same identity, exactly that nonce), relays POST /v1/link/retire/cancel once, reads the chain on both providers
   * and says what became of it (`passkey_removal`); the window's Close (`{choice: 'keep'}`) goes on signing in. A check
   * that didn't finish (`{error}`: a cancelled code step, Google's cancel) sends nothing and is said the same way.
   *
   * Only in an env whose build has passkeys, for a path whose root is a passkey, with the follow-up channel and room
   * in it for every notice that must follow (the result, `leave`, the last word): otherwise the notice has no Keep
   * (Continue only), or, with no room for it at all, is not sent.
   *
   * Whether a removal waits is never one provider's word (D1048): `view` (the one the path came from, D962, whose
   * `retirement` the path's confirmation doesn't compare) is set against the member's account read now on both
   * providers. Both saying the same decides: no removal, no notice; a waiting one, the notice with Keep. When they
   * differ, or the account can't be read on both, a waiting removal either of them shows is still said (the earlier
   * date, Continue only); when none shows one, the window is told the removal couldn't be checked
   * (`removal_unchecked`, Continue only). A lying or lagging provider can so take Keep away, never the notice.
   * The device's clock decides nothing but Keep: a removal the chain shows waiting is said even when the clock is
   * past its date.
   */
  private async backupRemoval(who: Who, path: string, view: IdentityView, app: AppConfig): Promise<void> {
    const { ctx } = this;
    const follow = this.follow;
    const root = pathOwner(path);
    if (!follow || !passkeyWalletsOpen(ctx.env, ctx.sdk) || !root || root.provider !== PASSKEY_PROVIDER || sameRef(root, who.ref)) return;
    if (who.ref.provider !== 'google' && who.ref.provider !== EMAIL_PROVIDER) return;
    if (view.status !== 'member' || !view.root || !sameRef(view.root, root)) return;
    // The notice, then `leave` and the last word.
    if (!follow.hasRoom(3)) return;
    const scopeId = ctx.config.scopeId;
    const views = ctx.near.independent(this.abortCtl.signal);
    // The member's account on both providers; `undefined` when they differ, one didn't answer, or it is another account.
    let account: AccountView | null | undefined;
    try {
      account = views ? await readBackupAccount(views, scopeId, who.ref, root) : undefined;
    } catch {
      account = undefined;
    }
    this.check();
    const seen = view.retirement ?? null;
    const confirmed = account === undefined ? undefined : (account?.retirement ?? null);
    const agreed = confirmed !== undefined && (seen === null ? confirmed === null : confirmed !== null && sameRemoval(seen, confirmed));
    let waiting: RetirementView;
    if (agreed) {
      // A removal in force is the passkey's own refusal (its screen says so); this sign-in opens the wallet as before.
      if (!seen || seen.inForce) return;
      waiting = seen;
    } else {
      const shown = [seen, confirmed ?? null].filter((r): r is RetirementView => !!r && !r.inForce).sort((x, y) => x.effectiveAtMs - y.effectiveAtMs)[0];
      if (!shown) {
        // In force on both providers' account: the passkey's own affair, as above. In force by one view's word alone
        // (the account differing or unread) is not taken: with nothing to date, say it couldn't be checked.
        if (confirmed?.inForce) return;
        const slot = await follow.notice({ t: 'removal_unchecked' }, true);
        const reply = await this.popupWait(() => follow.answer(slot, this.abortCtl.signal, () => this.abortError));
        this.check();
        if ('choice' in reply && reply.choice === 'keep') return;
        if ('error' in reply) throw this.emailAnswerError(reply.error);
        throw fail('token_invalid', 'The sign-in answer was refused');
      }
      waiting = shown;
    }
    const waitMs = Math.max(0, waiting.effectiveAtMs - waiting.requestedAtMs);
    const dated = { effectiveAtMs: waiting.effectiveAtMs, waitMs };
    // A stop is offered only when both providers agreed, while its outcome fits too (one notice more), and not when
    // the removal is about to take force or, on this device's clock, already has (the passkey's own margin).
    const inTime = waiting.effectiveAtMs > ctx.clock.now() + PASSKEY_REMOVAL_MARGIN_MS;
    let offer: BackupRemovalOffer | null = agreed && inTime && follow.hasRoom(4) ? backupRemovalOffer(account ?? null, ctx.env.signer, scopeId, who.ref, view) : null;
    this.check();
    try {
      const prove: FollowProve | null = !offer
        ? null
        : who.ref.provider === 'google'
          ? { method: 'google', nonce: offer.nonce, loginHint: who.ref.sub }
          : { method: 'email', purpose: 'link_change', commitment: { scopeId, action: 'cancel-retire-root', rootIk: offer.rootIk, memberIk: offer.memberIk, epoch: offer.epoch, salt: Array.from(offer.salt) } };
      const self = waiting.requestedBy === view.key;
      const slot = await follow.notice({ t: 'removal_waiting', ...dated, ...(self ? { self: true as const } : {}), ...(prove ? { prove } : {}) }, true);
      const reply = await this.popupWait(() => follow.answer(slot, this.abortCtl.signal, () => this.abortError));
      this.check();
      if ('choice' in reply && reply.choice === 'keep') return;
      let result: RemovalResult;
      if (offer && views && isRelayToken(reply) && reply.as === 'proof') {
        result = await this.backupKeep(reply.idToken, offer, who, root, views, app, dated);
        this.check();
      } else if ('error' in reply) {
        if (reply.error === 'storage_unavailable' || !offer) throw this.emailAnswerError(reply.error);
        // The check didn't finish: no proof came, nothing is sent (I). Google's own codes are never passed on.
        const code = who.ref.provider === EMAIL_PROVIDER && EMAIL_NOT_PROVED.includes(reply.error) ? reply.error : who.ref.provider === 'google' ? GOOGLE_NOT_PROVED : 'email_cancelled';
        result = { outcome: 'refused', code, ...dated };
      } else {
        throw fail('token_invalid', 'The sign-in answer was refused');
      }
      const told = await follow.notice({ t: 'passkey_removal', action: 'keep', ...result }, true);
      const last = await this.popupWait(() => follow.answer(told, this.abortCtl.signal, () => this.abortError));
      this.check();
      // Close goes on signing in, after "Too late" too: this sign-in is not the one removed.
      if ('choice' in last && last.choice === 'keep') return;
      if ('error' in last) throw this.emailAnswerError(last.error);
      throw fail('token_invalid', 'The sign-in answer was refused');
    } finally {
      offer?.salt.fill(0);
      offer = null;
    }
  }

  /**
   * A backup's "Keep this passkey", from its proof: the token is this sign-in's own (the same provider and `sub`) over
   * exactly the offered nonce, checked here before anything is sent; then POST /v1/link/retire/cancel, once; then the
   * chain on both providers says what became of it (`stopOutcome`). The token is used for nothing else and kept
   * nowhere.
   */
  private async backupKeep(token: string, offer: BackupRemovalOffer, who: Who, root: IdentityRef, views: IndependentViews, app: AppConfig, dated: { effectiveAtMs: number; waitMs: number }): Promise<RemovalResult> {
    const { ctx } = this;
    const scopeId = ctx.config.scopeId;
    let proved = false;
    try {
      const check = new TokenCheck(ctx, app, who.ref.provider === EMAIL_PROVIDER ? emailChainOf(ctx) : null, () => this.check());
      const got = who.ref.provider === 'google' ? await check.google(token, offer.nonce) : await check.email(token, offer.nonce);
      proved = sameRef(got.ref, who.ref);
    } catch {
      this.check();
    }
    // The vault's own check refused the proof: nothing was sent (H, "We couldn't check it was you.").
    if (!proved) return { outcome: 'refused', code: 'token_invalid', ...dated };
    let code: string | null = null;
    try {
      await ctx.api.retireCancel({ jwt: token, epoch: offer.epoch, salt: Array.from(offer.salt) });
    } catch (e) {
      code = removalErrorCode(e);
    } finally {
      ctx.linksChanged?.();
    }
    this.check();
    return stopOutcome(code, offer.requestedAtMs, async () => {
      const account = await readBackupAccount(views, scopeId, who.ref, root);
      // No account any more (this sign-in was removed meanwhile): what became of the stop can't be told from here.
      if (!account) throw new Error('account_gone');
      return account.retirement ?? null;
    });
  }

  /**
   * D864: an email sign-in refused because this email is itself a pending member (`link_pending`): the login still ends
   * with that error, and the follow-up channel goes to `LinkWaiting` instead of carrying the plain `stop`, so the popup
   * can offer to cancel the link. Any other error (or a Google sign-in) passes through unchanged. Returns `e`.
   */
  private linkWaiting(e: unknown, who: Who): unknown {
    const follow = this.follow;
    if (!follow || !(e instanceof VaultError) || e.code !== 'link_pending' || who.ref.provider !== EMAIL_PROVIDER || this.aborted) return e;
    this.follow = null;
    void Promise.allSettled([new LinkWaiting(this.ctx, follow, who, stopNotice(e)).run(), this.windowSlotsFilled()]).finally(() => follow.close());
    return e;
  }

  /** `checkGoogleScope` for an app without Google: 'mismatch' when the scope's email client is another scope's. */
  private async checkEmailScope(emailChain: Promise<EmailChain | 'unchecked'> | null): Promise<'mismatch' | null> {
    const chain = await emailChain;
    if (!chain || chain === 'unchecked') throw new Error('email_unchecked');
    return chain.scope === this.ctx.config.scopeId ? null : 'mismatch';
  }

  /**
   * The registry's view of the app's scope (Q7): 'mismatch' when the Google client the API named belongs to another
   * scope (own client), or, in shared mode, the scope can't take shared logins or the client isn't one of the
   * contract's shared clients in force (sweep VAUL-4), else null. Throws when the RPC can't answer.
   */
  private async checkGoogleScope(google: NonNullable<AppConfig['google']>): Promise<'mismatch' | null> {
    const { near, config } = this.ctx;
    if (google.mode === 'own') return (await near.scopeForClient('google', google.clientId)) === config.scopeId ? null : 'mismatch';
    const [scope, shared] = await Promise.all([near.getScope(config.scopeId), near.sharedClients()]);
    const isShared = shared.some(([provider, aud]) => provider === 'google' && aud === google.clientId);
    return scope && scope.id === config.scopeId && scope.allow_shared && isShared ? null : 'mismatch';
  }

  /** The email side of the registry check and the token check's keys, from the vault's own RPC. */
  private async readEmailChain(aud: string): Promise<EmailChain> {
    const { near } = this.ctx;
    const [scope, keys, policy] = await Promise.all([near.scopeForClient(EMAIL_PROVIDER, aud), near.issuerKeys(EMAIL_PROVIDER), near.selfIssued(EMAIL_PROVIDER)]);
    return { scope, keys: keys ?? [], policy };
  }

  /** Long-polls the relay until it holds the popup's answer; returns it (and, pk_test_ apps, the popup's timings). */
  private async readRelay(relayId: string, relayReadKey: Uint8Array, relayKey: Uint8Array): Promise<Relayed> {
    const { api, timers } = this.ctx;
    const payload = await readSlot(api, timers, relayKey, relayId, relayReadKey, this.abortCtl.signal, () => this.abortError);
    if ('error' in payload) {
      // The email step's cancel (D245), only in a login that offered email; anything else is Google's answer.
      if (this.emailOffered && Object.hasOwn(EMAIL_RELAY_ERRORS, payload.error)) throw this.emailAnswerError(payload.error);
      // D341: the user cancelled Google's screen, then closed the window on the screen it went back to (token_first's
      // logins only: they carry the follow-up key). A cancel alone relays nothing: this wait goes on, under the
      // login's own limit.
      if ((this.emailOffered || this.recordOffered) && payload.error === GOOGLE_CANCELLED_RELAY_ERROR) throw fail('login_cancelled', 'The sign-in was cancelled');
      // The popup refused an ID token with a claim outside the allow-list before relaying it (D270).
      if (payload.error === 'token_has_pii') {
        const claim = 'claim' in payload && typeof payload.claim === 'string' ? { claim: payload.claim.slice(0, 64) } : undefined;
        throw fail('token_has_pii', 'The Google token carries a claim outside the allow-list', claim);
      }
      if (!this.googleOffered) throw noGoogleAnswer(payload.error);
      throw fail('google_error', 'Google returned an error', { error: payload.error });
    }
    // Piece 6: a passkey's answer only in a login that offered a passkey (passkey.ts `passkeyOffered`): anywhere else
    // it is refused as any malformed answer is, so a page on an older SDK, or an env with the switch off, never takes one.
    if (isRelayPasskey(payload)) {
      if (!this.passkeyOffered || this.passkeySwitched) throw fail('token_invalid', 'The sign-in answer was refused');
      const held = payload._heldMs;
      return { payload: { passkey: payload.passkey, ...(payload.backup !== undefined ? { backup: payload.backup } : {}) }, popupTimings: payload.timings ?? null, heldMs: held ?? null };
    }
    if (!isRelayToken(payload)) throw fail('token_invalid', 'The sign-in answer was refused');
    // The follow-up fields count only in a login that offered them (a Google-only popup never sends them); a
    // record-only login's token may only say its access token follows.
    const extras = payload.accessToken !== undefined || payload.caseB !== undefined || payload.as !== undefined;
    if (!this.emailOffered && (extras || (payload.access !== undefined && !this.recordOffered))) {
      throw fail('token_invalid', 'The sign-in answer was refused');
    }
    const held = payload._heldMs;
    const { _heldMs, ...clean } = payload;
    void _heldMs;
    return { payload: clean as RelayTokenPayload, popupTimings: payload.timings ?? null, heldMs: held ?? null };
  }
}

/**
 * D1035: thrown out of `passkeyLogin` when the window answered the `passkey_check` in follow-up slot `atSlot` with
 * `{choice: 'other'}`; `runLogin` catches it (and only it) to read the switch leg's token. Never leaves the vault.
 */
class PasskeyOther extends Error {
  constructor(readonly atSlot: number) {
    super('passkey_other');
  }
}

/** What a passkey sign-in takes over from `runLogin` (its steps 1 to 6). */
interface PasskeyRun {
  app: AppConfig;
  scopeCheck: Promise<{ problem: 'mismatch' | 'unchecked' | null; ms: number }>;
  sessionKey: SessionKey;
  /** The session's commitment (the nonce's preimage): the passkey challenge's nonce is its hash. */
  session: { signer: string; scopeId: string; sessionPublicKey: Uint8Array; expiresAtMs: number; keyIndex: number; maxUses: number; salt: Uint8Array };
  passkeyExpiresAtMs: number;
  timings: Record<string, number>;
  mark: (name: string) => void;
  lap: () => number;
  /** Piece 6-4: the backup chosen at sign-up that rode with the first answer (an email token), if any. */
  firstBackup?: string | null;
}

/**
 * The window's `passkey_check` notice for a refusal (names a kind, a time, a code: never a key, an id or a `sub`). A
 * waiting removal says whether the passkey itself asked (`self`) and, with `offer`, the parts of a change the window's
 * challenge commits to (identity keys, the epoch, the salt: piece 6-5).
 */
function passkeyCheckNotice(o: PasskeyRefused, offer: RemovalOffer | null = null): FollowNotice {
  if (o.kind === 'unchecked') return { t: 'passkey_check', result: 'unchecked', code: o.code };
  if (o.kind === 'removed') return { t: 'passkey_check', result: 'removed', effectiveAtMs: o.effectiveAtMs, waitMs: o.waitMs, ...(o.recorded ? { recorded: true as const } : {}) };
  if (o.kind === 'removal_waiting') {
    const self = o.signIn.view.retirement?.requestedBy === o.signIn.view.key;
    return { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: o.effectiveAtMs, waitMs: o.waitMs, ...(self ? { self: true as const } : {}), ...(offer ? { change: offer.change } : {}) };
  }
  return { t: 'passkey_check', result: 'not_ready' };
}

/** What became of a change to a removal, as the `passkey_removal` notice says it. */
type RemovalResult = { outcome: PasskeyRemovalOutcome; code?: string; effectiveAtMs?: number; waitMs?: number };

/** Whether two reads show one and the same removal, in the same state. */
const sameRemoval = (a: RetirementView, b: RetirementView): boolean =>
  a.requestedBy === b.requestedBy && a.requestedAtMs === b.requestedAtMs && a.effectiveAtMs === b.effectiveAtMs && a.inForce === b.inForce;

/**
 * What became of a stop ("Keep this passkey": the passkey's own, or a backup's), from the removal as both providers
 * show it now (`read`: null when none waits; it throws when the chain can't be read, the providers differ or the
 * account is no longer the one the stop was offered for). `code`: null when the API said the stop worked, else why not.
 *
 * A success counts only once the chain shows the removal gone (else O, `unchecked`). After a failure a lost answer may
 * still have landed (done), someone else may have stopped it (none), it may have taken force (late), another removal
 * than the offered one may wait (`requestedAtMs` differs: can't tell), or nothing changed (refused, with its date).
 */
async function stopOutcome(code: string | null, requestedAtMs: number, read: () => Promise<RetirementView | null>): Promise<RemovalResult> {
  if (code === null) {
    try {
      if (!(await read())) return { outcome: 'done' };
    } catch {
      // Unchecked (the providers disagree or don't answer).
    }
    return { outcome: 'unknown', code: 'unchecked' };
  }
  // Only a code that can't be told apart from a send may have changed anything.
  const failure = passkeyRemovalFailure(code);
  const maybeSent = failure === 'unknown';
  try {
    const r = await read();
    if (!r) return maybeSent ? { outcome: 'done' } : { outcome: 'none', code };
    const waitMs = Math.max(0, r.effectiveAtMs - r.requestedAtMs);
    if (r.inForce) return { outcome: 'late', code, effectiveAtMs: r.inForceAtMs ?? r.effectiveAtMs, waitMs };
    // Another removal than the one offered (ours ended, a new one began): what happened to ours can't be told.
    if (r.requestedAtMs !== requestedAtMs) return { outcome: 'unknown', code, effectiveAtMs: r.effectiveAtMs, waitMs };
    // Still waiting: a refusal that names no removal, or one in force, contradicts the chain: it can't be told.
    if (maybeSent || failure === 'none' || failure === 'late') return { outcome: 'unknown', code, effectiveAtMs: r.effectiveAtMs, waitMs };
    return { outcome: 'refused', code, effectiveAtMs: r.effectiveAtMs, waitMs };
  } catch {
    return { outcome: 'unknown', code };
  }
}

/** A failed removal change's code for the window: a `link_refused` or contract refusal's reason, else the API's code. */
function removalErrorCode(e: unknown): string {
  if (!(e instanceof ApiError)) return 'api_unavailable';
  const reason = e.details.reason;
  if ((e.code === 'link_refused' || e.code === 'contract_rejected') && typeof reason === 'string' && /^[a-z0-9_]{1,64}$/u.test(reason)) return reason;
  return /^[a-z0-9_]{1,64}$/u.test(e.code) ? e.code : 'api_unavailable';
}

/** A passkey sign-in that can't tell the window (no notice left): it ends with an existing code (no new one, D1028). */
function passkeyStop(o: PasskeyRefused): VaultError {
  if (o.kind === 'unchecked') return fail('api_unavailable', 'Journear Passport couldn’t check this passkey; try again', { reason: 'passkey_unchecked' });
  if (o.kind === 'removed') return fail('login_method_unavailable', 'This passkey no longer opens this wallet', { reason: 'passkey_removed' });
  return fail('login_cancelled', 'The sign-in was cancelled');
}

/** `hana.linkAccount({method})`'s input: the logged-in wallet (its path names the account root). */
export interface LinkTaskInput {
  method: TokenLoginMethod;
  path: string;
  /**
   * Passkey linking piece 4: a passkey wallet's session opened by that passkey: its credential id (base64url), for
   * the device's sheet only. Null or absent when another sign-in opened it (a backup): the window then asks without a
   * list, and the vault's check of the answer decides (only this wallet's passkey proves the link).
   */
  credentialId?: string | null;
}

/**
 * `hana.linkAccount({method})` (spec "Explicit linking"; build plan batch 8b): in the login popup, a fresh sign-in of
 * the new method N over the `link_new` nonce, then (follow-up `prove`) a fresh sign-in of the account's root over
 * `link_account`, then `POST /v1/link` (`link_identity`, pending for `change_delay_ms`). Every precondition the
 * contract checks is judged first from the vault's own reads (room, N without a wallet or an account), so a refused link
 * costs no gas. The popup's last word is the pending banner.
 */
export class PendingLink extends PopupTask<MadeLink> {
  /**
   * Passkey linking piece 4: a passkey wallet's backup (`task.backup` in auth-params): the window draws the 6-4
   * backup screens, so its `stop` says the 6-4 codes (`backupStopCode`). Set once the root is known.
   */
  private backupWindow = false;
  /** The window's code for the stop that follows the error about to be thrown, when it differs from the error's. */
  private windowCode: string | null = null;
  /** The window was given its last word (a `stop` it shows until the person closes it). */
  private windowShows = false;
  /** Ends `windowLeft`'s wait early (an abort after the failure: a sign-out, a replacing sign-in). */
  private wakeWait: (() => void) | null = null;
  /**
   * Called once the call has failed and waits only for the window to go: the vault stops counting it as running
   * (another `linkAccount()` or the email sheet may start), while a sign-out still ends the wait.
   */
  onWindowShows: (() => void) | null = null;

  constructor(
    ctx: LoginContext,
    mode: LoginMode,
    popupBlocked: boolean,
    private readonly task: LinkTaskInput,
  ) {
    super(ctx, mode, popupBlocked);
    this.start();
  }

  protected run(): Promise<MadeLink> {
    return this.withStop(() =>
      this.runLink().catch((e: unknown) => {
        // What the check said about the person's other sign-in is the window's to tell, never the partner's page's.
        throw this.forPage(e);
      }),
    ).catch(async (e: unknown) => {
      // The page closes the window when the call rejects (the SDK's rule for every refusal): a window showing why it
      // stopped (a passkey wallet's backup, or any window the check before an added sign-in stopped) is answered once it
      // has gone, so the person reads it first. Not after an abort (a sign-out, a replacing sign-in, the time limit):
      // the page is answered at once.
      if (this.windowShows && !this.aborted) {
        this.onWindowShows?.();
        await this.windowLeft();
      }
      throw e;
    });
  }

  /** As every task's, and a failed call waiting for its window ends that wait. */
  override abort(err: VaultError): void {
    const wake = this.wakeWait;
    this.wakeWait = null;
    super.abort(err);
    wake?.();
  }

  protected override stopFor(err: VaultError | null): FollowNotice {
    const given = err && this.windowStop?.err === err ? this.windowStop.notice : null;
    if (!this.backupWindow && !given) return stopNotice(err);
    this.windowShows = true;
    if (given) return given;
    const code = this.windowCode ?? backupStopCode(err);
    return { t: 'stop', code };
  }

  /**
   * Until the window has gone (its handle reads closed: the person closed it, or a handle cut off by Google's page
   * can't be closed from the page either), at most AFTERWORD_MS. An unreadable handle counts as gone.
   */
  private windowLeft(): Promise<void> {
    const until = this.ctx.perfNow() + AFTERWORD_MS;
    return new Promise((done) => {
      let ended = false;
      const resolve = (): void => {
        ended = true;
        this.wakeWait = null;
        done();
      };
      this.wakeWait = resolve;
      const tick = (): void => {
        if (ended) return;
        let gone = true;
        try {
          gone = (this.helloSource as WindowRef | null)?.closed !== false;
        } catch {
          // Unreadable: gone.
        }
        if (gone || this.ctx.perfNow() >= until) return resolve();
        this.ctx.timers.setTimeout(tick, this.watch.pollMs);
      };
      tick();
    });
  }

  /** `err`, the window to be told `code` (one of the 6-4 backup screens' codes) when it is thrown. */
  private saying(code: string, err: VaultError): VaultError {
    this.windowCode = code;
    return err;
  }

  /** The partner's rejection for a passkey step that added nothing (every code an existing one), the window's code with it. */
  private refusal(end: Exclude<PasskeyLinkEnd, { kind: 'added' }>): VaultError {
    if (end.kind === 'stopped') return this.checkStop(end.stop, end.from);
    if (end.kind === 'declined') return cancelled();
    const unsupported = () => fail('link_refused', 'This wallet can’t take another sign-in method now', { reason: 'unsupported' });
    if (end.kind === 'no_answer' || end.kind === 'aborted') return fail('login_cancelled', 'The sign-in was cancelled');
    if (end.kind === 'not_passkey') {
      const r = end.reply;
      // The window's browser can't make a passkey's proof (no WebAuthn, a set-up fault): it says so.
      if ('error' in r && r.error === 'passkey_unavailable') return this.saying('passkey_unavailable', unsupported());
      if ('error' in r) return fail('login_cancelled', 'The sign-in was cancelled');
      return this.saying('token_invalid', fail('token_invalid', 'The sign-in answer was refused'));
    }
    if (end.kind === 'refused') {
      if (end.why === 'unchecked') return this.saying(end.code, fail('api_unavailable', 'Journear Passport couldn’t check this passkey; try again', { reason: 'passkey_unchecked' }));
      if (end.why === 'removed' || end.why === 'removal_waiting') return this.saying(end.code, unsupported());
      // Another passkey than this wallet's: "Wrong passkey." (D1041's line).
      if (end.why === 'wrong_passkey') return this.saying('passkey_mismatch', fail('link_refused', 'Confirm with this wallet’s own passkey', { reason: 'wrong_account' }));
      if (end.why === 'signing') return this.saying(end.code, fail('busy', 'A signing request is waiting; try again after it'));
      return this.saying(end.code, fail('token_invalid', 'The sign-in answer was refused'));
    }
    if (end.kind === 'api_refused') {
      const e = end.error;
      if (e.code === 'removal_waiting' || e.code === 'sign_in_removed') return this.saying(end.code, unsupported().fromRequest(e));
      return this.saying(end.code, linkedApiError(e));
    }
    return this.saying(end.code, fail('api_unavailable', 'Journear Passport couldn’t tell whether the backup was added; read the wallet’s sign-in methods', { reason: 'link_unknown' }));
  }

  /**
   * The check stopped this added sign-in: the window says why. The partner's page hears of the added sign-in's own
   * refusal as before (`link_refused`), of an uncertain answer and of an address Google hasn't confirmed as "try again"; what the check said about the person's
   * other sign-in it hears as a plain cancel.
   */
  private checkStop(stop: LinkStop, from: ApiError): VaultError {
    const code = linkStopCode(stop, from, this.task.method, this.backupWindow);
    if (stop === 'try_again' || stop === 'unverified') return this.stopWith(code, fail('api_unavailable', API_FAILED_MESSAGE).fromRequest(from));
    return this.stopWith(code, !this.told && from.code === 'link_refused' ? linkedApiError(from) : cancelled());
  }

  /** What every POST /v1/link of this task asks the window (`sendLink`). */
  private linkAsks(app: AppConfig, follow: FollowChannel): Pick<LinkSend, 'on' | 'wait' | 'ask' | 'heard'> {
    return {
      on: () => this.oneWalletAt(app),
      wait: (ms) => this.pauseWithWindow(ms),
      ask: async (n) => {
        if (!follow.hasQuestionRoom()) return null;
        const slot = await follow.notice(n, true).catch(() => null);
        this.check();
        if (slot === null) return null;
        const reply = await this.popupWait(() => follow.answer(slot, this.abortCtl.signal, () => this.abortError));
        this.check();
        return reply;
      },
      heard: (tells) => {
        this.checked = true;
        this.told ||= tells;
      },
    };
  }

  private async runLink(): Promise<MadeLink> {
    const { ctx, task } = this;
    const { env, config } = ctx;
    const scopeId = config.scopeId;
    const root = pathOwner(task.path);
    if (!root) throw fail('link_refused', 'This wallet can’t take another sign-in method', { reason: 'unsupported' });
    // Passkey linking piece 4 (D1065): a passkey wallet takes a backup proved by that passkey, only in a build with the
    // switch and for a page whose SDK holds such a session at all (passkeyWalletsOpen); else refused as before.
    const passkeyRoot = root.provider === PASSKEY_PROVIDER;
    if (passkeyRoot && !passkeyWalletsOpen(env, ctx.sdk)) throw fail('link_refused', 'This wallet can’t take another sign-in method', { reason: 'unsupported' });
    let app: AppConfig;
    try {
      app = await ctx.appConfig();
    } catch (e) {
      this.check();
      throw e instanceof ApiError ? apiErrorToVault(e) : fail('api_unavailable', 'Could not read the app configuration');
    }
    this.check();
    if (app.signer !== env.signer || app.scopeId !== scopeId) throw fail('config_mismatch', 'The app configuration does not match this vault');
    // D1031: an add by a passkey needs `passkey` in the app's methods (the API refuses it too: `login_method_disabled`).
    if (passkeyRoot && !app.loginMethods?.includes(PASSKEY_PROVIDER)) throw fail('link_refused', 'This wallet can’t take another sign-in method here', { reason: 'unsupported' });
    // 6.3 E: never while a signing call of the page waits for the wallet (nothing is asked, nothing sent).
    if (passkeyRoot && ctx.signingWaits?.()) throw fail('busy', 'A signing request is waiting; try again after it');
    const emailAud = `email:${scopeId}`;
    const emailOn = !!(env.emailIssuerUrl && env.emailIss && app.loginMethods?.includes('email') && app.email?.aud === emailAud);
    // Google by name, or needed to prove a wallet Google opened: refused before the window goes anywhere.
    if ((task.method === 'google' || root.provider === 'google') && app.google === null) throw noGoogle();
    if (task.method === 'email' && !emailOn) throw fail('login_method_unavailable', 'Email sign-in is not available for this app');
    if (root.provider === 'email' && !emailOn) throw fail('login_method_unavailable', 'Email sign-in is not available for this app');
    this.emailOffered = emailOn;
    this.googleOffered = app.google !== null;
    const emailChain = emailOn ? this.readEmailChain(emailAud) : null;

    // The account as it is now: room for a member of this provider, links open. A passkey wallet's account is read on
    // both NEAR providers, which must agree (one alone, a failed read or a disagreement decides nothing).
    let open: boolean;
    let account: AccountView | null;
    try {
      [open, account] = await Promise.all([
        ctx.near.linksOpen(),
        passkeyRoot ? readPasskeyAccount(retriedViews(ctx, this.abortCtl.signal), scopeId, root.sub) : ctx.near.account(scopeId, root.provider, root.sub),
      ]);
    } catch {
      this.check();
      throw fail('api_unavailable', 'Could not read the wallet’s sign-in methods on NEAR', { reason: 'identity_unchecked' });
    }
    this.check();
    if (!open) throw fail('link_refused', 'Linking is not open on this network yet', { reason: 'links_unavailable' });
    if (account && (account.root.provider !== root.provider || account.root.sub !== root.sub)) throw fail('link_refused', 'This wallet’s sign-in methods changed; sign in again', { reason: 'link_mismatch' });
    // D1065 (decision 5): never while this passkey's removal waits or is in force: a copied passkey whose removal the
    // owner asked for must not plant a backup that outlasts it. The API refuses it too (`409 removal_waiting`).
    if (passkeyRoot && account?.retirement !== undefined) throw fail('link_refused', 'This wallet can’t take another sign-in method now', { reason: 'unsupported' });
    const members = account?.members ?? [];
    if (members.length >= MAX_ACCOUNT_MEMBERS) throw fail('link_refused', 'This wallet already has the most sign-in methods it can', { reason: 'account_full' });
    if (root.provider === task.method || members.some((m) => m.provider === task.method)) throw fail('link_refused', 'This wallet already has a sign-in method of this kind', { reason: 'provider_taken' });
    const epoch = account?.epoch ?? 0;
    const rootIk = identityKey(scopeId, root.provider, root.sub);

    // D385: a browser that can't make the key gets derive_failed with the reason, not api_unavailable.
    const sessionKey = await newSessionKey().catch((e: unknown) => {
      this.check();
      throw sessionKeyError(e);
    });
    this.check();
    const salt = randomBytes(32);
    const relayKey = randomBytes(32);
    const relayReadKey = randomBytes(32);
    const followKey = randomBytes(32);
    const sessionSalt = randomBytes(32);
    try {
      const relayId = relayIdFor(relayReadKey);
      const newNonce = linkNewNonce(env.signer, scopeId, rootIk, task.method, epoch, salt);
      const prove: FollowProve =
        task.method === 'google'
          ? { method: 'google', nonce: newNonce, loginHint: null, ...(this.oneWalletAt(app) ? { address: true as const } : {}) }
          : { method: 'email', purpose: 'link_new', commitment: { scopeId, rootIk: identityKeyHex(scopeId, root.provider, root.sub), epoch, salt: Array.from(salt) } };
      // The session fields are unused by a link task, but well formed (the popup checks the nonce over them).
      const expiresAtMs = Math.floor(ctx.clock.now()) + LOGIN_PENDING_MS;
      const nonce = sessionNonce({ signer: env.signer, scopeId, sessionPublicKey: sessionKey.publicKey, expiresAtMs, keyIndex: KEY_INDEX, maxUses: 1, salt: sessionSalt });
      this.params = {
        v: 1,
        t: 'hana:auth-params',
        pk: config.publishableKey,
        appName: config.appName,
        ...logoOf(env, config.appId, app),
        ...windowOtherApps(readServedOtherApps(app.otherApps) ?? ctx.otherApps?.() ?? null),
        parentOrigin: ctx.parentOrigin,
        ...(ctx.frame ? { frame: ctx.frame } : {}),
        scopeId,
        signer: env.signer,
        clientId: app.google?.clientId ?? null,
        mode: app.google?.mode ?? null,
        sessionPublicKey: sessionKey.publicKey,
        expiresAtMs,
        salt: Uint8Array.from(sessionSalt),
        keyIndex: KEY_INDEX,
        maxUses: 1,
        nonce,
        relayId,
        relayKey: Uint8Array.from(relayKey),
        ...(emailOn ? { methods: [...(app.google ? (['google'] as const) : []), 'email'] as TokenLoginMethod[] } : {}),
        followKey: Uint8Array.from(followKey),
        task: { kind: 'link', provider: task.method, prove, ...(passkeyRoot ? { backup: true as const } : {}) },
      };
      this.backupWindow = passkeyRoot;
      this.follow = new FollowChannel(ctx.api, ctx.timers, Uint8Array.from(relayKey), Uint8Array.from(followKey));

      await this.helloSeen;
      this.check();
      this.dropSecrets();

      // N's proof, in the login's first slot.
      const first = await this.popupWait(() => readSlot(ctx.api, ctx.timers, relayKey, relayId, relayReadKey, this.abortCtl.signal, () => this.abortError));
      if ('error' in first) {
        if (Object.hasOwn(EMAIL_RELAY_ERRORS, first.error)) throw fail('login_cancelled', 'The sign-in was cancelled');
        if (!this.googleOffered) throw noGoogleAnswer(first.error);
        throw fail('google_error', 'Google returned an error', { error: first.error });
      }
      if (!isRelayToken(first) || first.as !== undefined || first.accessToken !== undefined || first.access !== undefined || first.caseB !== undefined) throw fail('token_invalid', 'The sign-in answer was refused');
      const verify = new TokenCheck(ctx, app, emailChain, () => this.check());
      const fresh = task.method === 'google' ? await verify.google(first.idToken, newNonce) : await verify.email(first.idToken, newNonce);
      const newRef = fresh.ref;
      // N may not have a wallet, nor be in an account (the contract's `Sign-in method already has a wallet`, `… is
      // already linked`).
      let nView: IdentityView;
      let nAccount;
      try {
        [nView, nAccount] = await Promise.all([ctx.near.identity(scopeId, newRef.provider, newRef.sub), ctx.near.account(scopeId, newRef.provider, newRef.sub)]);
      } catch {
        this.check();
        throw fail('api_unavailable', 'Could not read the sign-in method on NEAR', { reason: 'identity_unchecked' });
      }
      this.check();
      const newIkHex = identityKeyHex(scopeId, newRef.provider, newRef.sub);
      if (nView.key !== newIkHex) throw fail('api_unavailable', 'The NEAR RPC answered another identity', { reason: 'identity_unchecked' });
      // While each address may have one wallet only, a window that isn't a passkey wallet's backup says so too.
      const taken = (err: VaultError): VaultError => (!passkeyRoot && this.oneWalletAt(app) ? this.stopWith(takenStop(task.method), err) : err);
      if (nView.status !== 'own' || (nAccount !== null && nAccount.members.length > 0)) throw taken(fail('link_refused', 'This sign-in method is already linked to a wallet', { reason: 'already_linked' }));
      if (nView.opened) throw taken(fail('link_refused', 'This sign-in method already has a wallet of its own', { reason: 'has_wallet' }));

      const follow = this.follow as FollowChannel;
      const hasGoogle = root.provider === 'google' || members.some((m) => m.provider === 'google');
      if (passkeyRoot) return await this.passkeyProves(app, follow, hasGoogle, root.sub, newRef.sub, newIkHex, first.idToken, epoch, salt);

      // The account's proof: a fresh sign-in of the root over `link_account`.
      const accountNonce = linkAccountNonce(env.signer, scopeId, rootIk, fromHex(newIkHex), epoch, salt);
      const rootProve: FollowProve =
        root.provider === 'google'
          ? { method: 'google', nonce: accountNonce, loginHint: root.sub }
          : {
              method: 'email',
              purpose: 'link_account',
              commitment: { scopeId, rootIk: identityKeyHex(scopeId, root.provider, root.sub), newIk: newIkHex, epoch, salt: Array.from(salt) },
            };
      const slot = await follow.notice({ t: 'prove', why: 'link_account', prove: rootProve, provider: root.provider }, true);
      const answer = await this.popupWait(() => follow.answer(slot, this.abortCtl.signal, () => this.abortError));
      this.check();
      if ('error' in answer) throw fail('login_cancelled', 'The sign-in was cancelled');
      if (!isRelayToken(answer) || answer.as !== 'proof') throw fail('token_invalid', 'The sign-in answer was refused');
      const acct = root.provider === 'google' ? await verify.google(answer.idToken, accountNonce) : await verify.email(answer.idToken, accountNonce);
      if (acct.ref.provider !== root.provider || acct.ref.sub !== root.sub) throw fail('link_refused', 'Sign in with the method that opened this wallet', { reason: 'wrong_account' });

      const sent = await sendLink({
        body: { accountJwt: answer.idToken, newJwt: first.idToken, epoch, salt: Array.from(salt) },
        added: task.method,
        sub: newRef.sub,
        hasGoogle,
        send: async (body) => (await ctx.api.link(body)).result,
        mayGoOn: () => !this.aborted,
        ...this.linkAsks(app, follow),
      });
      if (sent.kind !== 'added') {
        this.check();
        if (sent.kind === 'stopped') throw this.checkStop(sent.stop, sent.from);
        if (sent.kind !== 'failed') throw cancelled();
        if (sent.error instanceof ApiError) throw linkedApiError(sent.error);
        throw fail('api_unavailable', 'The link could not be sent');
      }
      const { effectiveAtMs } = sent;
      const made: MadeLink = { provider: task.method, status: 'pending', effectiveAtMs };
      this.follow = null;
      void follow.notice({ t: 'done', banners: [{ provider: task.method, status: 'pending', effectiveAtMs, fresh: true }] }).finally(() => follow.close());
      return made;
    } finally {
      zero(salt, relayKey, relayReadKey, followKey, sessionSalt);
    }
  }

  /**
   * Passkey linking piece 4 (D1065, the design's gap 1): the account's side of a passkey wallet's backup, 6-4's
   * passkey step (`passkeyLinkStep`): this wallet's own passkey, ordinary form, over exactly the `link_account` nonce
   * for this new identity, checked on both NEAR providers; refused while its removal waits; nothing sent while a
   * signing call waits; a lost answer judged from the chain both ways. Every refusal is the partner's rejection with an
   * existing code, and the window's `stop` with the 6-4 screens' code.
   */
  private async passkeyProves(app: AppConfig, follow: FollowChannel, hasGoogle: boolean, rootSub: string, newSub: string, newIkHex: string, newJwt: string, epoch: number, salt: Uint8Array): Promise<MadeLink> {
    const { ctx, task } = this;
    const end = await passkeyLinkStep(ctx, follow, {
      rootSub,
      added: task.method,
      newSub,
      hasGoogle,
      newIkHex,
      newJwt,
      ...this.linkAsks(app, follow),
      epoch,
      salt,
      credentialId: task.credentialId ?? null,
      signal: this.abortCtl.signal,
      answer: async (slot) => {
        const a = await this.popupWait(() => follow.answer(slot, this.abortCtl.signal, () => this.abortError));
        this.check();
        return a;
      },
      removalWaiting: 'refuse',
    });
    // Added is added: an abort that came while `/v1/link` ran (a sign-out, the time limit) doesn't hide a link the
    // API or both providers show (as the Google and email path answers it).
    if (end.kind !== 'added') {
      this.check();
      throw this.refusal(end);
    }
    const made: MadeLink = { provider: task.method, status: 'pending', effectiveAtMs: end.effectiveAtMs };
    this.follow = null;
    void follow.notice({ t: 'done', banners: [{ provider: task.method, status: 'pending', effectiveAtMs: end.effectiveAtMs, fresh: true }] }).finally(() => follow.close());
    return made;
  }

  private async readEmailChain(aud: string): Promise<EmailChain | 'unchecked'> {
    const { near } = this.ctx;
    try {
      const [scope, keys, policy] = await Promise.all([near.scopeForClient(EMAIL_PROVIDER, aud), near.issuerKeys(EMAIL_PROVIDER), near.selfIssued(EMAIL_PROVIDER)]);
      return { scope, keys: keys ?? [], policy };
    } catch {
      return 'unchecked';
    }
  }
}

/** The contract's `MAX_MEMBERS`. */
const MAX_ACCOUNT_MEMBERS = 3;

/** The token checks of one login: Google's against its JWKS, email tokens against the chain's keys and policy. */
class TokenCheck {
  constructor(
    private readonly ctx: LoginContext,
    private readonly app: AppConfig,
    private readonly emailChain: Promise<EmailChain | 'unchecked'> | null,
    private readonly check: () => void,
  ) {}

  /** The login's first token: Google's (`as` absent) or an email token from /login/email. */
  async first(payload: RelayTokenPayload, nonce: string): Promise<Who> {
    if (payload.as !== undefined) throw fail('token_invalid', 'The sign-in answer was refused');
    if (isJsonFormToken(payload.idToken)) {
      if (payload.accessToken !== undefined || payload.access !== undefined || payload.caseB !== undefined) throw fail('token_invalid', 'The sign-in token was refused');
      return this.email(payload.idToken, nonce);
    }
    return this.google(payload.idToken, nonce);
  }

  async google(idToken: string, nonce: string): Promise<Who> {
    // An app without Google takes no Google token at all: refused before Google's keys are even asked for.
    const google = this.app.google;
    if (google === null) throw fail('token_invalid', 'The sign-in token was refused');
    let jwksUnavailable = false;
    const verified = await verifyGoogleIdToken(idToken, {
      clientId: google.clientId,
      nonce,
      nowMs: this.ctx.clock.now(),
      jwks: async (kid) => {
        try {
          return await this.ctx.jwks(kid);
        } catch {
          jwksUnavailable = true;
          return null;
        }
      },
    });
    this.check();
    if (!verified.ok) {
      if (jwksUnavailable) throw fail('api_unavailable', "Could not read Google's signing keys");
      if (verified.code === 'token_has_pii') throw fail('token_has_pii', 'The Google token carries a claim outside the allow-list', { claim: verified.claim.slice(0, 64) });
      throw fail('token_invalid', 'The Google token was refused');
    }
    return { ref: { provider: 'google', sub: verified.token.sub }, token: idToken, expMs: verified.token.exp * 1000 };
  }

  /** An email token for this scope with `nonce` (a session's), against the chain's keys and the scope's client. */
  async email(token: string, nonce: string): Promise<Who> {
    const checked = await this.emailWithNonce(token, nonce);
    return { ref: { provider: EMAIL_PROVIDER, sub: checked.sub }, token, expMs: checked.exp * 1000 };
  }

  async emailWithNonce(token: string, nonce: string): Promise<{ sub: string; exp: number }> {
    if (!this.emailChain) throw fail('token_invalid', 'The sign-in token was refused');
    const chain = await this.emailChain;
    this.check();
    const { config, env } = this.ctx;
    if (chain === 'unchecked') throw fail('api_unavailable', 'Could not read the email sign-in keys on NEAR', { reason: 'email_unchecked' });
    if (chain.scope !== config.scopeId) throw fail('config_mismatch', 'The app’s email client does not match the on-chain registry', { reason: 'scope_mismatch' });
    const checked = await verifyEmailIdToken(token, { iss: env.emailIss as string, aud: `email:${config.scopeId}`, nonce, nowMs: this.ctx.clock.now(), keys: chain.keys, policy: chain.policy });
    this.check();
    if (!checked.ok) {
      if (checked.code === 'key_pending') throw fail('api_unavailable', 'The email sign-in key is not active yet; try signing in again in a few minutes');
      throw fail('token_invalid', 'The email token was refused');
    }
    return { sub: checked.token.sub, exp: checked.token.exp };
  }
}

/** One banner action the vault offered: what it changes, and the nonce its proof must carry. */
interface OfferedAction {
  kind: 'cancel' | 'unlink';
  provider: string;
  memberKey: string;
  epoch: number;
  salt: Uint8Array;
  nonce: string;
  /** D1059: a passkey's proof only, the end time the vault offered (the proof is built from it). */
  expiresAtMs?: number;
}

/**
 * Passkey linking piece 1 (D1059): the passkey sign-in a banner's Cancel or Remove is proved by: the sign-in checked
 * under its record (`checkRemovalAnswer` checks the change's answer under that record only), and the credential that
 * answered (for the device's sheet).
 */
interface PasskeyBannerSignIn {
  signIn: PasskeySignIn;
  credentialId: string;
}

/** D1059: the notices a passkey's banner change needs: the last word with the offer, and what became of the change. */
export const PASSKEY_BANNER_NOTICES = 2;

/**
 * Step 11: the link banners of the logged-in wallet (spec "Notices"), from `get_account` on the vault's own RPC: a
 * pending method (Cancel, by any active identity), the method this login added, methods added in the last 7 days
 * (`RECENT_LINK_MS`; Remove, by the root), and for the root its older methods too (Remove, D875: the popup shows them
 * quietly, until Done is pressed on them in that browser). A Cancel or Remove is proved by a fresh sign-in of this
 * login's method over the `link_change` nonce, then relayed. The login has already returned: this runs beside it and
 * never delays it. With an action offered it waits for the popup's answer at most AFTERWORD_MS; any answer that isn't
 * a proof ends the wait at once (the popup's `{choice: 'keep'}` on Done, or when it closes showing nothing, D875).
 */
class Afterword {
  private readonly signal = new AbortController();

  constructor(
    private readonly ctx: LoginContext,
    private readonly follow: FollowChannel,
    private readonly who: Who,
    private readonly path: string,
    private readonly linked: MadeLink | null,
    /** D1059: the wallet's own passkey signed in (a passkey sign-in's banners are proved by that passkey), else null. */
    private readonly passkey: PasskeyBannerSignIn | null = null,
  ) {}

  async run(): Promise<void> {
    const timer = this.ctx.timers.setTimeout(() => this.signal.abort(), AFTERWORD_MS);
    const offered: OfferedAction[] = [];
    try {
      const banners = await this.banners(offered).catch(() => [] as LinkBanner[]);
      const slot = await this.follow.notice({ t: 'done', banners });
      if (offered.length === 0) return;
      const answer = await this.follow.answer(slot, this.signal.signal).catch(() => null);
      if (!answer) return;
      // D1059: a passkey sign-in's Cancel or Remove is answered with that passkey's ordinary answer, nothing else.
      if (this.passkey) {
        if (isRelayPasskey(answer) && answer.backup === undefined && answer.passkey.form === 'ordinary') await this.passkeyChange(answer.passkey, offered);
        return;
      }
      if (!isRelayToken(answer) || answer.as !== 'proof') return;
      const action = await this.match(answer.idToken, offered);
      if (!action) {
        await this.follow.notice({ t: 'stop', code: 'token_invalid' });
        return;
      }
      try {
        await relayLinkChange(this.ctx, action.kind, { jwt: answer.idToken, memberKey: action.memberKey, epoch: action.epoch, salt: Array.from(action.salt) });
      } catch (e) {
        const code = e instanceof ApiError && /^[a-z_]{1,64}$/u.test(e.code) ? (e.code === 'contract_rejected' ? 'link_refused' : e.code) : 'api_unavailable';
        await this.follow.notice({ t: 'stop', code });
        return;
      }
      this.ctx.linkRemoved?.(action.provider);
      await this.follow.notice({ t: 'done', banners: [] });
    } finally {
      this.ctx.timers.clearTimeout(timer);
      for (const a of offered) zero(a.salt);
    }
  }

  private banners(offered: OfferedAction[]): Promise<LinkBanner[]> {
    const pk = this.passkey;
    // D1059: offered only to a passkey that signed in with an ordinary proof (its record known), whose removal is not
    // in force, while the channel has room for the change's outcome.
    const passkeyOffer =
      pk && pk.signIn.form === 'ordinary' && pk.signIn.record && pk.signIn.view.retirement?.inForce !== true && this.follow.hasRoom(PASSKEY_BANNER_NOTICES)
        ? { credentialId: pk.credentialId, expiresAtMs: Math.floor(this.ctx.clock.now()) + PASSKEY_PROOF_TTL_MS, signal: this.signal.signal }
        : null;
    return accountBanners(this.ctx, this.who, this.path, this.linked, offered, passkeyOffer);
  }

  /**
   * D1059 (the design's gap 3a, D1037's pattern): the passkey's answer for a banner's Cancel or Remove. The nonce is
   * recomputed from each offered action (the vault's own offer: the action, the member, the epoch, the salt, the end
   * time) and the answer checked under the record this sign-in was checked under (`checkRemovalAnswer`: the same
   * credential, the same `sub`, this env's passkey domain and auth origin); only an action whose nonce it carries is
   * relayed. Then the account is read again on both NEAR providers: "done" only when both show the member gone (a
   * lost answer that landed included); anything else is the API's refusal, or `unchecked`. Never on the API's word
   * alone. An unlink ends every session of the wallet's path, this one too (the contract's rule, D1044's card).
   */
  private async passkeyChange(answer: RelayPasskeyAnswer, offered: OfferedAction[]): Promise<void> {
    const { ctx, follow } = this;
    const pk = this.passkey as PasskeyBannerSignIn;
    const scopeId = ctx.config.scopeId;
    const views = retriedViews(ctx, this.signal.signal);
    // One settings read for every action tried (a failed one is read once more, as a sign-in's).
    let read: SettingsRead | null = null;
    const settings = (fresh: boolean): SettingsRead => {
      if (fresh || !read) read = startSettingsRead(views, scopeId, () => ctx.clock.now());
      return read;
    };
    let action: OfferedAction | null = null;
    let proof: string | null = null;
    let refusal = 'token_invalid';
    for (const a of offered) {
      if (a.expiresAtMs === undefined) continue;
      const nonce = base64UrlDecode(a.nonce);
      const checked = await checkRemovalAnswer(answer, pk.signIn, nonce, { env: ctx.env, scopeId, expiresAtMs: a.expiresAtMs, nowMs: () => ctx.clock.now(), settings }).finally(() => nonce.fill(0));
      if (checked.ok) {
        action = a;
        proof = checked.proof;
        break;
      }
      // Another passkey's answer (the window asks for this one only): "Wrong passkey." (D1041's line).
      if (checked.code === 'passkey_mismatch') refusal = 'passkey_mismatch';
    }
    if (!action || proof === null) {
      await follow.notice({ t: 'stop', code: refusal });
      return;
    }
    let code: string | null = null;
    // Whether the change may have landed though the API gave no refusal: done, a lost answer (no answer, a 5xx).
    let mayHaveLanded = true;
    try {
      await relayLinkChange(ctx, action.kind, { jwt: proof, memberKey: action.memberKey, epoch: action.epoch, salt: Array.from(action.salt) });
    } catch (e) {
      code = e instanceof ApiError && /^[a-z_]{1,64}$/u.test(e.code) ? (e.code === 'contract_rejected' ? 'link_refused' : e.code) : 'api_unavailable';
      mayHaveLanded = !(e instanceof ApiError) || e.status >= 500;
    }
    // Read as `linkLanded` does (security review of PR 389): a provider a block behind must not turn a success into
    // "We couldn't check": up to LINK_LANDED_READS reads, LINK_LANDED_GAP_MS apart, while it may have landed.
    const gone = await memberGone(ctx, views, scopeId, pk.signIn.sub, action.memberKey, mayHaveLanded ? LINK_LANDED_READS : 1, this.signal.signal);
    if (gone) {
      ctx.linkRemoved?.(action.provider);
      await follow.notice({ t: 'done', banners: [] });
      return;
    }
    // Not shown gone on both providers: the API's refusal as it was, or (it said done, or nothing could be read) can't tell.
    await follow.notice({ t: 'stop', code: code ?? 'unchecked' });
  }

  /** The offered action whose `link_change` nonce the proof carries, signed in as this login's identity. */
  private async match(token: string, offered: OfferedAction[]): Promise<OfferedAction | null> {
    const { ctx, who } = this;
    let app: AppConfig;
    try {
      app = await ctx.appConfig();
    } catch {
      return null;
    }
    const check = new TokenCheck(ctx, app, who.ref.provider === 'email' ? emailChainOf(ctx) : null, () => undefined);
    for (const a of offered) {
      try {
        const got = who.ref.provider === 'google' ? await check.google(token, a.nonce) : await check.email(token, a.nonce);
        if (got.ref.sub === who.ref.sub) return a;
      } catch {
        // Not this action's nonce: try the next.
      }
    }
    return null;
  }
}

/** Piece 6-4: the later backup's notices: `leave` (reserved with it), `done` with the offer, the passkey's `prove`, the last word. */
export const BACKUP_NOTICES = 4;

/**
 * Piece 6-4: whether this passkey wallet may be offered a backup now (no member, active or waiting, on the vault's own
 * RPC), and whether the passkey stays on its device (the authenticator data's backup-eligible flag, bit 3, is 0: W14
 * instead of W13). Null on any doubt: no offer. Never rejects.
 */
async function readBackupOffer(ctx: LoginContext, sub: string, answer: RelayPasskeyAnswer): Promise<BackupOffer | null> {
  try {
    const account = await ctx.near.account(ctx.config.scopeId, PASSKEY_PROVIDER, sub);
    // A member (active or waiting), or a removal of this passkey asked for (waiting or in force): no offer.
    if (account && (account.members.length > 0 || account.retirement !== undefined)) return null;
    return { deviceBound: !backupEligible(answer) };
  } catch {
    return null;
  }
}

/** The authenticator data's BE flag (WebAuthn: flags byte 32, bit 3). A part that doesn't decode is taken as device-bound. */
export function backupEligible(answer: RelayPasskeyAnswer): boolean {
  try {
    const ad = base64UrlDecode(answer.authData);
    const be = ad.length > 32 && ((ad[32] as number) & 0x08) !== 0;
    ad.fill(0);
    return be;
  } catch {
    return false;
  }
}

/**
 * Piece 6-4 (docs/passkey-spec.md 6.3 E, D1028 question 6): a passkey wallet's backup added later, after the sign-in it
 * rides on (the wallet already loads: these screens hold only the window). The last word, `done`, offers Google (and
 * email, where the app has it) with a `link_new` proof each; the window's answer is that method's token (`as:
 * 'proof'`), or anything else (Not now, Don't ask again, a closed window, the wait over), which ends it with nothing
 * sent. The new method is judged first from the vault's own reads (no wallet, in no account), then the passkey proves
 * `link_account` (`prove`, provider `passkey`: the window builds the challenge from the commitment), checked with the
 * vault's own passkey check under that nonce and required to be this wallet's passkey, then `POST /v1/link` (the
 * contract's 24-hour wait). The last word is the pending banner, or `stop` with the API's code. Never fails the sign-in.
 */
class BackupAfterword {
  private readonly signal = new AbortController();

  constructor(
    private readonly ctx: LoginContext,
    private readonly follow: FollowChannel,
    private readonly who: Who,
    private readonly offer: BackupOffer,
    private readonly credentialId: string,
    private readonly emailOn: boolean,
    private readonly oneWallet: boolean,
  ) {}

  async run(): Promise<void> {
    const { ctx, follow, who } = this;
    const scopeId = ctx.config.scopeId;
    const signer = ctx.env.signer;
    const timer = ctx.timers.setTimeout(() => this.signal.abort(), AFTERWORD_MS * 2);
    /** The wait is over with the window still reading: it is told, so it doesn't wait for a word that won't come. */
    const timedOut = async (): Promise<void> => {
      if (this.signal.signal.aborted) await follow.notice({ t: 'stop', code: 'login_timeout' }).catch(() => undefined);
    };
    const salt = randomBytes(32);
    try {
      // Never while a signing call of the page waits (or waited) for this sign-in's wallet (6.3 E): a plain last word,
      // marked `noBackup` (D1090: the window that chose one says "Backup not added." and offers it next time).
      if (ctx.signingWaits?.()) {
        await follow.notice({ t: 'done', banners: [], noBackup: true });
        return;
      }
      // The account as it is now: still no backup (the offer was read before the chain step).
      let epoch: number;
      try {
        const account = await ctx.near.account(scopeId, PASSKEY_PROVIDER, who.ref.sub);
        // A backup came some other way meanwhile: a plain last word (the window says nothing more, D1090).
        if (account && (account.members.length > 0 || account.retirement !== undefined)) {
          await follow.notice({ t: 'done', banners: [] });
          return;
        }
        epoch = account?.epoch ?? 0;
      } catch {
        // The account couldn't be read: it may still have no backup (D1090: "Backup not added.", offered next time).
        await follow.notice({ t: 'done', banners: [], noBackup: true });
        return;
      }
      const rootIk = identityKey(scopeId, PASSKEY_PROVIDER, who.ref.sub);
      const rootIkHex = toHex(rootIk);
      /** Whether each address may have one wallet only, as the vault's newest GET /v1/app answer says it. */
      const on = (): boolean => ctx.oneWalletNow?.() ?? this.oneWallet;
      const googleNonce = linkNewNonce(signer, scopeId, rootIk, 'google', epoch, salt);
      const emailNonce = this.emailOn ? linkNewNonce(signer, scopeId, rootIk, EMAIL_PROVIDER, epoch, salt) : null;
      const backup: BackupProves = {
        deviceBound: this.offer.deviceBound,
        google: { method: 'google', nonce: googleNonce, loginHint: null, ...(on() ? { address: true as const } : {}) },
        ...(emailNonce ? { email: { method: 'email' as const, purpose: 'link_new' as const, commitment: { scopeId, rootIk: rootIkHex, epoch, salt: Array.from(salt) } } } : {}),
      };
      const slot = await follow.notice({ t: 'done', banners: [], backup });
      const answer = await follow.answer(slot, this.signal.signal).catch(() => null);
      if (!answer) return timedOut();
      if (!isRelayToken(answer) || answer.as !== 'proof') return;

      // The new method's token: Google's for its nonce, else email's for its own.
      let app: AppConfig;
      try {
        app = await ctx.appConfig();
      } catch {
        await follow.notice({ t: 'stop', code: 'api_unavailable' });
        return;
      }
      const check = new TokenCheck(ctx, app, emailNonce ? emailChainOf(ctx) : null, () => undefined);
      let fresh: Who | null = null;
      if (!isJsonFormToken(answer.idToken)) fresh = await check.google(answer.idToken, googleNonce).catch(() => null);
      else if (emailNonce) fresh = await check.email(answer.idToken, emailNonce).catch(() => null);
      if (!fresh || (fresh.ref.provider !== 'google' && fresh.ref.provider !== EMAIL_PROVIDER)) {
        await follow.notice({ t: 'stop', code: 'token_invalid' });
        return;
      }
      const newRef = fresh.ref;
      // The new method may not have a wallet, nor be in an account (the contract's own refusals, judged first).
      let nView: IdentityView;
      let nAccount;
      try {
        [nView, nAccount] = await Promise.all([ctx.near.identity(scopeId, newRef.provider, newRef.sub), ctx.near.account(scopeId, newRef.provider, newRef.sub)]);
      } catch {
        await follow.notice({ t: 'stop', code: 'api_unavailable' });
        return;
      }
      const newIkHex = identityKeyHex(scopeId, newRef.provider, newRef.sub);
      if (nView.key !== newIkHex) {
        await follow.notice({ t: 'stop', code: 'api_unavailable' });
        return;
      }
      if (nView.opened) {
        await follow.notice({ t: 'stop', code: 'has_wallet' });
        return;
      }
      if (nView.status !== 'own' || (nAccount !== null && nAccount.members.length > 0)) {
        await follow.notice({ t: 'stop', code: 'already_linked' });
        return;
      }

      // The account's side: this wallet's passkey over `link_account` (the step `hana.linkAccount()` shares).
      const end = await passkeyLinkStep(ctx, follow, {
        rootSub: who.ref.sub,
        added: newRef.provider === 'google' ? 'google' : 'email',
        newSub: newRef.sub,
        // Offered only to a wallet without another sign-in.
        hasGoogle: false,
        newIkHex,
        newJwt: answer.idToken,
        on,
        wait: (ms) => sleep(ctx.timers, ms, this.signal.signal),
        ask: async (n) => {
          if (!follow.hasQuestionRoom()) return null;
          const at = await follow.notice(n, true).catch(() => null);
          if (at === null) return null;
          return follow.answer(at, this.signal.signal).catch(() => ({ error: 'login_cancelled' }));
        },
        epoch,
        salt,
        credentialId: this.credentialId,
        signal: this.signal.signal,
        answer: (slot) => follow.answer(slot, this.signal.signal).catch(() => null),
        removalWaiting: 'allow',
      });
      if (end.kind === 'no_answer' || end.kind === 'aborted' || (end.kind === 'declined' && this.signal.signal.aborted)) return timedOut();
      if (end.kind === 'declined') {
        // A window that closed on the question reads no more; one back from Google does.
        await follow.notice({ t: 'stop', code: 'login_cancelled' });
        return;
      }
      if (end.kind === 'not_passkey') return;
      if (end.kind === 'stopped') {
        await follow.notice({ t: 'stop', code: linkStopCode(end.stop, end.from, newRef.provider === 'google' ? 'google' : 'email', true) });
        return;
      }
      if (end.kind !== 'added') {
        await follow.notice({ t: 'stop', code: end.code });
        return;
      }
      const effectiveAtMs = end.effectiveAtMs;
      ctx.linksChanged?.();
      ctx.linkAdded?.(newRef.provider, effectiveAtMs);
      await follow.notice({ t: 'done', banners: [{ provider: newRef.provider, status: 'pending', effectiveAtMs, fresh: true }] });
    } finally {
      ctx.timers.clearTimeout(timer);
      zero(salt);
    }
  }
}

/** What the passkey's step of a passkey wallet's backup is given (`passkeyLinkStep`). */
interface PasskeyLinkInput {
  /** The wallet's own passkey identity (the account's root). */
  rootSub: string;
  /** The new sign-in, already checked: its kind, `sub` and identity key, and its token over `link_new`. */
  added: TokenLoginMethod;
  newSub: string;
  hasGoogle: LinkSend['hasGoogle'];
  newIkHex: string;
  newJwt: string;
  /** The account's epoch and the link's salt, as the new sign-in's nonce committed to them. */
  epoch: number;
  salt: Uint8Array;
  /** The passkey for the device's sheet, or null: the window then asks without a list and the `sub` check decides. */
  credentialId: string | null;
  signal: AbortSignal;
  /** The window's answer to the `prove` notice in `slot`, or null when none came in time. */
  answer: (slot: number) => Promise<RelayPayload | null>;
  /**
   * A removal of this passkey that waits: `allow` (the window's offer after a sign-in, as 6-4 built it; it offers
   * nothing then, so only a removal asked meanwhile meets this) or `refuse` (`hana.linkAccount()`: nothing is sent).
   */
  removalWaiting: 'allow' | 'refuse';
  /** `sendLink`'s: whether the check of the added address is on, its questions, and its answers as they come. */
  on: LinkSend['on'];
  wait: LinkSend['wait'];
  ask: LinkSend['ask'];
  heard?: LinkSend['heard'];
}

/**
 * The env's two providers, each read alone, a read that failed made once more on the same provider after a short
 * pause (`retryAfterPause`, within the NearView's own per-request limit; never for an answer, whatever it says): for
 * the reads that stop a sign-in when they fail (a passkey's check, D263's confirmation of a member's path, a passkey
 * wallet's account at the link gate). Under any `sharedViews`, never over it. Null without a second provider.
 */
export function retriedViews(ctx: Pick<LoginContext, 'near' | 'timers' | 'perfNow'>, signal: AbortSignal): IndependentViews | null {
  return retryAfterPause(ctx.near.independent(signal), { timers: ctx.timers, now: () => ctx.perfNow(), boundMs: ctx.near.viewTimeoutMs, signal });
}

/**
 * What the passkey's step came to. `refused` and `api_refused` carry the window's `stop` code (the 6-4 offer's, as
 * before); `why` says which check refused, for `hana.linkAccount()`'s own rejection. `unknown`: `/v1/link` gave no
 * refusal and the chain doesn't show the link on both providers (it may still land: never "it failed").
 */
type PasskeyLinkEnd =
  | { kind: 'added'; effectiveAtMs: number }
  | { kind: 'no_answer' }
  | { kind: 'aborted' }
  | { kind: 'not_passkey'; reply: RelayPayload }
  | { kind: 'refused'; why: 'unchecked' | 'removed' | 'removal_waiting' | 'not_ordinary' | 'wrong_passkey' | 'signing'; code: string }
  | { kind: 'api_refused'; error: ApiError; code: string }
  /** The check of the added address stopped it, or the person did at one of its questions: nothing was added. */
  | { kind: 'stopped'; stop: LinkStop; from: ApiError }
  | { kind: 'declined' }
  | { kind: 'unknown'; code: 'link_unknown' };

/**
 * The account's side of a passkey wallet's backup, shared by the sign-in window's offer (BackupAfterword, piece 6-4)
 * and `hana.linkAccount()` (PendingLink, passkey linking piece 4): one more prompt of the wallet's own passkey over
 * `link_account` for exactly this new identity (`prove`, provider `passkey`: the window builds the challenge from the
 * commitment), checked with the vault's own passkey check on both NEAR providers under that nonce, an ordinary proof
 * of this wallet's passkey only (its `sub`); then, while no signing call of the page waits, `POST /v1/link` (the
 * contract's wait). A lost answer (no refusal) is judged from the chain (`linkLanded`, both providers). Never throws
 * for the window's or the API's answers; the caller says the outcome.
 */
async function passkeyLinkStep(ctx: LoginContext, follow: FollowChannel, i: PasskeyLinkInput): Promise<PasskeyLinkEnd> {
  const scopeId = ctx.config.scopeId;
  const signer = ctx.env.signer;
  const rootIk = identityKey(scopeId, PASSKEY_PROVIDER, i.rootSub);
  const rootIkHex = toHex(rootIk);
  const accountNonce = linkAccountNonce(signer, scopeId, rootIk, fromHex(i.newIkHex), i.epoch, i.salt);
  const expiresAtMs = Math.floor(ctx.clock.now()) + PASSKEY_PROOF_TTL_MS;
  const pslot = await follow.notice({
    t: 'prove',
    why: 'link_account',
    provider: PASSKEY_PROVIDER,
    prove: { method: 'passkey', purpose: 'link_account', commitment: { rootIk: rootIkHex, newIk: i.newIkHex, epoch: i.epoch, salt: Array.from(i.salt) }, expiresAtMs, ...(i.credentialId !== null ? { credentialId: i.credentialId } : {}) },
  });
  const reply = await i.answer(pslot);
  if (!reply) return { kind: 'no_answer' };
  if (!isRelayPasskey(reply)) return { kind: 'not_passkey', reply };
  const nonce = base64UrlDecode(accountNonce);
  let outcome: PasskeyOutcome;
  try {
    const views = retriedViews(ctx, i.signal);
    outcome = await checkPasskeyAnswer(reply.passkey, {
      env: ctx.env,
      scopeId,
      nonce,
      expiresAtMs,
      nowMs: () => ctx.clock.now(),
      views,
      settings: () => startSettingsRead(views, scopeId, () => ctx.clock.now()),
    });
  } finally {
    nonce.fill(0);
  }
  // A waiting removal still lets the passkey act (the API refuses one in force: `sign_in_removed`), unless the
  // caller refuses it (`hana.linkAccount()`: a thief whose removal the owner asked for must not plant a backup).
  const signIn = outcome.kind === 'ok' || outcome.kind === 'removal_waiting' ? outcome.signIn : null;
  if (!signIn) return { kind: 'refused', why: outcome.kind === 'removed' ? 'removed' : 'unchecked', code: outcome.kind === 'removed' ? 'sign_in_removed' : 'token_invalid' };
  if (signIn.form !== 'ordinary') return { kind: 'refused', why: 'not_ordinary', code: 'token_invalid' };
  if (signIn.sub !== i.rootSub) return { kind: 'refused', why: 'wrong_passkey', code: 'token_invalid' };
  if (outcome.kind === 'removal_waiting' && i.removalWaiting === 'refuse') return { kind: 'refused', why: 'removal_waiting', code: 'removal_waiting' };
  // A signing call of the page that began to wait meanwhile: nothing is sent (6.3 E).
  if (ctx.signingWaits?.()) return { kind: 'refused', why: 'signing', code: 'rate_limited' };
  if (i.signal.aborted) return { kind: 'aborted' };
  const sent = await sendLink({
    body: { accountJwt: signIn.proof, newJwt: i.newJwt, epoch: i.epoch, salt: Array.from(i.salt) },
    added: i.added,
    sub: i.newSub,
    hasGoogle: i.hasGoogle,
    on: i.on,
    send: async (body) => (await ctx.api.link(body)).result,
    ask: i.ask,
    wait: i.wait,
    // A signing call that began to wait meanwhile, or the task's end: nothing more is sent.
    mayGoOn: () => !i.signal.aborted && !ctx.signingWaits?.(),
    ...(i.heard ? { heard: i.heard } : {}),
  });
  if (sent.kind === 'held') return i.signal.aborted ? { kind: 'aborted' } : { kind: 'refused', why: 'signing', code: 'rate_limited' };
  if (sent.kind !== 'failed') return sent;
  {
    const e = sent.error;
    ctx.linksChanged?.();
    // The API's refusal (a 4xx with its code): nothing was added. Not `link_in_flight`: another link of this
    // account is under way (perhaps this one), so the chain says.
    if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.code !== 'link_in_flight' && /^[a-z_]{1,64}$/u.test(e.code)) {
      return { kind: 'api_refused', error: e, code: e.code === 'contract_rejected' ? 'link_refused' : e.code };
    }
    // No refusal (the network, a 5xx, an answer out of shape, `link_in_flight`): the link may have landed, or may
    // still land (a call that timed out here can reach the chain later). Only the chain showing it is success;
    // anything else, absent included, is `link_unknown`: never "it failed" without the API's refusal.
    const landed = await linkLanded(ctx, scopeId, i.rootSub, i.newIkHex);
    return landed.kind === 'added' ? { kind: 'added', effectiveAtMs: landed.effectiveAtMs } : { kind: 'unknown', code: 'link_unknown' };
  }
}

/** How many times, and how far apart, the vault reads whether a backup whose `/v1/link` had no answer landed. */
export const LINK_LANDED_READS = 3;
export const LINK_LANDED_GAP_MS = 2_000;

/**
 * Piece 6-4: whether a backup's link landed after `/v1/link` gave no refusal (a network failure, a 5xx): the root's
 * account on each of the env's two providers (none without a second: `unknown`), read up to LINK_LANDED_READS times.
 * `added`: every provider shows the new identity as this account's waiting member; `absent`: every provider shows
 * it nowhere in the account; anything else (a provider that doesn't answer, that disagrees) is `unknown`.
 */
export async function linkLanded(ctx: Pick<LoginContext, 'near' | 'timers'>, scopeId: string, rootSub: string, newIkHex: string): Promise<{ kind: 'added'; effectiveAtMs: number } | { kind: 'absent' | 'unknown' }> {
  // Both providers, as the gate reads: with no second provider, one read decides nothing.
  const views = ctx.near.independent();
  if (!views) return { kind: 'unknown' };
  const reads: ViewRead[] = [views.primary, views.second];
  const args = { scope_id: scopeId, provider: PASSKEY_PROVIDER, sub: rootSub };
  let last: { kind: 'added'; effectiveAtMs: number } | { kind: 'absent' | 'unknown' } = { kind: 'unknown' };
  for (let i = 0; i < LINK_LANDED_READS; i++) {
    if (i > 0) await sleep(ctx.timers, LINK_LANDED_GAP_MS);
    try {
      const seen = (await Promise.all(reads.map((r) => r('get_account', args)))).map((raw) => {
        const account = parseAccountView(raw);
        const m = account?.members.find((x) => x.key === newIkHex);
        return m && !m.active ? m.effectiveAtMs : m ? 'other' : 'none';
      });
      if (seen.every((v) => typeof v === 'number') && seen.every((v) => v === seen[0])) return { kind: 'added', effectiveAtMs: seen[0] as number };
      last = seen.every((v) => v === 'none') ? { kind: 'absent' } : { kind: 'unknown' };
      if (last.kind === 'absent' && i === LINK_LANDED_READS - 1) return last;
    } catch {
      last = { kind: 'unknown' };
    }
  }
  return last;
}

/**
 * D1059: whether both providers show `memberKey` gone from the passkey root's account (or no account), read up to
 * `reads` times LINK_LANDED_GAP_MS apart. False when never shown gone on both (still there, one provider, a failed
 * read, a disagreement): the caller says it can't tell, never "done".
 */
async function memberGone(ctx: Pick<LoginContext, 'timers'>, views: IndependentViews | null, scopeId: string, rootSub: string, memberKey: string, reads: number, signal: AbortSignal): Promise<boolean> {
  for (let i = 0; i < reads && !signal.aborted; i++) {
    if (i > 0) await sleep(ctx.timers, LINK_LANDED_GAP_MS);
    if (signal.aborted) break;
    try {
      const account = await readPasskeyAccount(views, scopeId, rootSub);
      if (!account || !account.members.some((m) => m.key === memberKey)) return true;
    } catch {
      // Unchecked this time: one provider, a failed read, or the two disagreeing.
    }
  }
  return false;
}

/**
 * Step 11's link banners of the wallet at `path` (Afterword), from `get_account` on the vault's own RPC. With `offered`
 * each banner the user may act on gets its action (a fresh `link_change` nonce, its salt kept in `offered`); with null
 * (D990's `leave` notice) no banner carries an action and nothing is kept. Throws when the account can't be read.
 */
async function accountBanners(ctx: LoginContext, who: Who, path: string, linked: MadeLink | null, offered: OfferedAction[] | null, passkeyOffer: { credentialId: string; expiresAtMs: number; signal: AbortSignal } | null = null): Promise<LinkBanner[]> {
  const scopeId = ctx.config.scopeId;
  const [, provider, sub] = path.split('#') as [string, string, string];
  // D1059 (security review of PR 389): a passkey's Cancel or Remove is offered only from the account both NEAR
  // providers agree on, so one lying provider can neither hide a member nor relabel or redate one the owner then
  // removes. One provider, a failed read or a disagreement: the banners from the vault's own RPC, with no action.
  let passkey: { credentialId: string; expiresAtMs: number } | null = null;
  let account: AccountView | null | undefined;
  if (passkeyOffer && offered && who.ref.provider === PASSKEY_PROVIDER && provider === PASSKEY_PROVIDER && sub === who.ref.sub) {
    try {
      account = await readPasskeyAccount(ctx.near.independent(passkeyOffer.signal), scopeId, sub);
      passkey = { credentialId: passkeyOffer.credentialId, expiresAtMs: passkeyOffer.expiresAtMs };
    } catch {
      account = undefined;
    }
  }
  if (account === undefined) account = await ctx.near.account(scopeId, provider, sub);
  if (!account) return [];
  const now = ctx.clock.now();
  const rootIk = identityKey(scopeId, account.root.provider, account.root.sub);
  const whoKey = identityKeyHex(scopeId, who.ref.provider, who.ref.sub);
  const whoIsRoot = account.root.provider === who.ref.provider && account.root.sub === who.ref.sub;
  const out: LinkBanner[] = [];
  // D875: an active member older than RECENT_LINK_MS is sent to the root only (its Remove, which the contract allows
  // at any age), after every other banner, so the cap of 4 drops one of them first. The popup shows it as one quiet
  // line, until Done is pressed on it in that browser (auth/email-page.ts). Nobody else is sent one: the contract
  // would refuse their Remove.
  const isFresh = (m: { provider: string }): boolean => linked?.provider === m.provider;
  const older = (m: { active: boolean; provider: string; effectiveAtMs: number }): boolean => m.active && !isFresh(m) && !isRecentLink(m.effectiveAtMs, now);
  const members = [...account.members.filter((m) => !older(m)), ...(whoIsRoot ? account.members.filter(older) : [])];
  for (const m of members) {
    if (m.provider !== 'google' && m.provider !== 'email') continue;
    const fresh = isFresh(m);
    // The method this login used is named only when this login added it ("your Google sign-in now opens this wallet").
    const self = m.key === whoKey;
    if (self && !fresh) continue;
    const banner: LinkBanner = { provider: m.provider, status: m.active ? 'active' : 'pending', effectiveAtMs: m.effectiveAtMs, fresh };
    // Cancel: any active identity of the account; Remove: the root (the member itself would be signing in with it).
    // A passkey sign-in (D1059): only the wallet's own passkey, with the caller's offer (an ordinary proof, its removal
    // not in force, room in the channel), and never on an account whose root's removal is in force.
    const passkeyActs = who.ref.provider === PASSKEY_PROVIDER;
    const mayAct = !passkeyActs || (passkey !== null && whoIsRoot && account.retirement?.inForce !== true);
    const kind = self || !mayAct ? null : m.active ? (whoIsRoot ? 'unlink' : null) : 'cancel';
    if (kind && offered && out.length < 4) {
      const salt = randomBytes(32);
      const nonce = linkChangeNonce(ctx.env.signer, scopeId, kind, rootIk, fromHex(m.key), account.epoch, salt);
      const rootIkHex = identityKeyHex(scopeId, account.root.provider, account.root.sub);
      const prove: FollowProve | PasskeyChangeProve =
        passkeyActs && passkey
          ? { method: 'passkey', purpose: 'link_change', commitment: { rootIk: rootIkHex, memberIk: m.key, epoch: account.epoch, salt: Array.from(salt) }, expiresAtMs: passkey.expiresAtMs, credentialId: passkey.credentialId }
          : who.ref.provider === 'google'
            ? { method: 'google', nonce, loginHint: who.ref.sub }
            : { method: 'email', purpose: 'link_change', commitment: { scopeId, action: kind, rootIk: rootIkHex, memberIk: m.key, epoch: account.epoch, salt: Array.from(salt) } };
      banner.action = { kind, prove };
      offered.push({ kind, provider: m.provider, memberKey: m.key, epoch: account.epoch, salt, nonce, ...(passkeyActs && passkey ? { expiresAtMs: passkey.expiresAtMs } : {}) });
    }
    if (out.length < 4) out.push(banner);
  }
  return out;
}

/**
 * Relays a link change (a banner's Cancel or Remove, D864's cancel, D865's removal). Whatever the answer, the vault and
 * the app's other tabs then drop their cached sign-in methods: a failed relay may still have landed (a lost answer).
 */
function relayLinkChange(ctx: LoginContext, kind: 'cancel' | 'unlink', body: Parameters<LoginContext['api']['linkChange']>[1]): Promise<void> {
  return ctx.api.linkChange(kind, body).finally(() => ctx.linksChanged?.());
}

/** The scope's email client, the on-chain email keys and the signer policy, read now (an email proof's check). */
function emailChainOf(ctx: LoginContext): Promise<EmailChain | 'unchecked'> {
  const { near, config } = ctx;
  return Promise.all([near.scopeForClient(EMAIL_PROVIDER, `email:${config.scopeId}`), near.issuerKeys(EMAIL_PROVIDER), near.selfIssued(EMAIL_PROVIDER)]).then(
    ([scope, keys, policy]) => ({ scope, keys: keys ?? [], policy }),
    () => 'unchecked' as const,
  );
}

/** The cancel `LinkWaiting` offered: the nonce its proof must carry, and what it commits to. */
interface WaitingOffer {
  rootProvider: string;
  rootSub: string;
  effectiveAtMs: number;
  memberKey: string;
  rootKey: string;
  epoch: number;
  salt: Uint8Array;
  nonce: string;
}

/** Where this email stands now: as offered (still pending, same root and epoch), or why the offer no longer holds. */
type WaitingStanding = 'pending' | 'own' | 'member' | 'changed' | 'unknown';

/**
 * D864 (the email-side cancel D259 left for later): an email sign-in refused `link_pending` because this very email is
 * a pending member of an account (case B when Google doesn't host the mailbox: someone signed in with a Google account
 * and proved this address with one code). The person at the keyboard has just proved the mailbox with a fresh code, so
 * the popup may show the link and offer to cancel it, as cancel_link already allows the pending identity itself to do
 * (links.rs). The login's own token can't be that proof: its nonce commits to the login's session, and cancel_link
 * needs a `link_change` nonce. So Cancel asks for one more code to the same address over the `link_change` nonce the
 * vault computes here for this member only (fresh salt, the account's epoch from a fresh `get_identity`); the vault
 * checks the proof against the chain's email keys and that its `sub` is this login's, re-reads the identity, and only
 * then relays POST /v1/link/cancel (whose precheck and the contract check it all again). The popup then hears the
 * outcome (`link_cancel`). Nothing is offered for any other identity; the login has already ended `link_pending`, so
 * the partner sees exactly what it saw before. Waits for the popup at most AFTERWORD_MS. The account's root may be a
 * Google or email identity, or (passkey linking piece 2, D1063) a passkey, where `passkeyWalletsOpen` holds: the popup
 * then names "a passkey" (`provider: 'passkey'`).
 */
class LinkWaiting {
  private readonly signal = new AbortController();

  constructor(
    private readonly ctx: LoginContext,
    private readonly follow: FollowChannel,
    private readonly who: Who,
    /** The `stop` the popup gets when no cancel can be offered (the identity can't be read, or isn't pending). */
    private readonly fallback: FollowNotice,
  ) {}

  async run(): Promise<void> {
    const timer = this.ctx.timers.setTimeout(() => this.signal.abort(), AFTERWORD_MS);
    let offer: WaitingOffer | null = null;
    try {
      offer = await this.offer().catch(() => null);
      if (!offer) {
        await this.follow.notice(this.fallback);
        return;
      }
      const { ctx } = this;
      const scopeId = ctx.config.scopeId;
      const prove: FollowProve = {
        method: 'email',
        purpose: 'link_change',
        commitment: { scopeId, action: 'cancel', rootIk: offer.rootKey, memberIk: offer.memberKey, epoch: offer.epoch, salt: Array.from(offer.salt) },
      };
      const slot = await this.follow.notice({ t: 'link_waiting', provider: offer.rootProvider, effectiveAtMs: offer.effectiveAtMs, prove });
      // "Keep the link" (or a closed window) writes nothing: the wait ends at its limit.
      const answer = await this.follow.answer(slot, this.signal.signal).catch(() => null);
      if (!answer || !isRelayToken(answer) || answer.as !== 'proof') return;
      if (!(await this.proves(answer.idToken, offer.nonce))) {
        await this.follow.notice({ t: 'stop', code: 'token_invalid' });
        return;
      }
      // The link may have moved on while the user typed the code: tell them, and relay nothing bound to fail.
      const before = await this.standing(offer);
      // D1063 (security review of PR 394): for a passkey wallet, "already cancelled" only once both providers show it.
      if (before === 'own' && !(await this.goneOnBoth(offer, LINK_LANDED_READS))) {
        await this.follow.notice({ t: 'link_cancel', outcome: 'unknown', code: 'unchecked' });
        return;
      }
      if (before !== 'pending') {
        const moved: Record<Exclude<WaitingStanding, 'pending'>, FollowNotice> = {
          own: { t: 'link_cancel', outcome: 'already_cancelled' },
          member: { t: 'link_cancel', outcome: 'now_active' },
          changed: { t: 'link_cancel', outcome: 'not_cancelled', code: 'stale_epoch' },
          unknown: { t: 'link_cancel', outcome: 'unknown', code: 'near_unavailable' },
        };
        const slot = await this.follow.notice(moved[before]);
        if (before === 'member') await this.removeInstead(slot);
        return;
      }
      try {
        await relayLinkChange(ctx, 'cancel', { jwt: answer.idToken, memberKey: offer.memberKey, epoch: offer.epoch, salt: Array.from(offer.salt) });
      } catch (e) {
        const code = e instanceof ApiError && /^[a-z_]{1,64}$/u.test(e.code) ? (e.code === 'contract_rejected' ? 'link_refused' : e.code) : 'api_unavailable';
        // A failure may still have landed (a lost answer), or the link activated meanwhile: the chain says which.
        let after = await this.standing(offer);
        // D1063: for a passkey wallet, "cancelled" only once both providers show it (read again while it may have landed).
        if (after === 'own' && !(await this.goneOnBoth(offer, !(e instanceof ApiError) || e.status >= 500 ? LINK_LANDED_READS : 1))) after = 'unknown';
        const outcome = after === 'own' ? 'cancelled' : after === 'member' ? 'now_active' : after === 'unknown' ? 'unknown' : 'not_cancelled';
        const slot = await this.follow.notice(outcome === 'cancelled' || outcome === 'now_active' ? { t: 'link_cancel', outcome } : { t: 'link_cancel', outcome, code });
        if (outcome === 'now_active') await this.removeInstead(slot);
        return;
      }
      // D1063: for a passkey wallet, never the API's word alone: "cancelled" once both providers show it, else unknown.
      await this.follow.notice((await this.goneOnBoth(offer, LINK_LANDED_READS)) ? { t: 'link_cancel', outcome: 'cancelled' } : { t: 'link_cancel', outcome: 'unknown', code: 'unchecked' });
    } finally {
      this.ctx.timers.clearTimeout(timer);
      if (offer) zero(offer.salt);
    }
  }

  /**
   * D865 (decided by the user): the waiting period ended while the user was cancelling, so this email is now an active
   * member: the popup's "Remove this email" (after its confirmation) answers `{choice: 'remove'}`, and the member's own
   * removal runs from here, with its own proof and checks (`MemberRemove`). Anything else ends the wait.
   */
  private async removeInstead(slot: number): Promise<void> {
    const answer = await this.follow.answer(slot, this.signal.signal).catch(() => null);
    if (!answer || !('choice' in answer) || answer.choice !== 'remove') return;
    await new MemberRemove(this.ctx, this.follow, this.who).run();
  }

  /**
   * D1063 (security review of PR 394; as piece 1's `memberGone`): for a wallet made with a passkey, whether both NEAR
   * providers show this email gone from the passkey's account, read up to `reads` times. One provider, a failed read
   * or a disagreement is false: the popup is told it can't be checked, never "cancelled". A Google or email root is
   * judged from the vault's own read, as D864 always was (true here).
   */
  private goneOnBoth(offer: WaitingOffer, reads: number): Promise<boolean> {
    if (offer.rootProvider !== PASSKEY_PROVIDER) return Promise.resolve(true);
    return memberGone(this.ctx, this.ctx.near.independent(), this.ctx.config.scopeId, offer.rootSub, offer.memberKey, reads, this.signal.signal);
  }

  /** The cancel for this email, from a fresh `get_identity` (its key checked against the one computed here). */
  private async offer(): Promise<WaitingOffer | null> {
    const { ctx, who } = this;
    const scopeId = ctx.config.scopeId;
    const view = await ctx.near.identity(scopeId, who.ref.provider, who.ref.sub);
    const memberKey = identityKeyHex(scopeId, who.ref.provider, who.ref.sub);
    if (view.key !== memberKey || view.status !== 'pending' || !view.root || view.effectiveAtMs === null) return null;
    // Passkey linking piece 2 (D1059 answer 7, D1063): a wallet made with a passkey too, only where this vault holds
    // such a wallet's session at all (`passkeyWalletsOpen`: the build's switch and the page's SDK); elsewhere the plain
    // `link_pending` stop, as before. Nothing else differs: the proof is this email's, over the same `link_change`
    // cancel nonce, here with the passkey's identity key as the root (the contract lets the waiting identity cancel
    // itself, whatever the root's kind).
    const passkeyRoot = view.root.provider === PASSKEY_PROVIDER && passkeyWalletsOpen(ctx.env, ctx.sdk);
    if (!(PATH_PROVIDERS.includes(view.root.provider) || passkeyRoot) || view.root.provider === who.ref.provider) return null;
    const rootIk = identityKey(scopeId, view.root.provider, view.root.sub);
    const salt = randomBytes(32);
    const nonce = linkChangeNonce(ctx.env.signer, scopeId, 'cancel', rootIk, fromHex(memberKey), view.accountEpoch, salt);
    return { rootProvider: view.root.provider, rootSub: view.root.sub, effectiveAtMs: view.effectiveAtMs, memberKey, rootKey: identityKeyHex(scopeId, view.root.provider, view.root.sub), epoch: view.accountEpoch, salt, nonce };
  }

  /** The proof is this email's, over exactly the offered nonce, signed by the chain's email keys. */
  private async proves(token: string, nonce: string): Promise<boolean> {
    let app: AppConfig;
    try {
      app = await this.ctx.appConfig();
    } catch {
      return false;
    }
    try {
      const got = await new TokenCheck(this.ctx, app, emailChainOf(this.ctx), () => undefined).email(token, nonce);
      return got.ref.sub === this.who.ref.sub;
    } catch {
      return false;
    }
  }

  private async standing(offer: WaitingOffer): Promise<WaitingStanding> {
    const { ctx, who } = this;
    const scopeId = ctx.config.scopeId;
    let view: IdentityView;
    try {
      view = await ctx.near.identity(scopeId, who.ref.provider, who.ref.sub);
    } catch {
      return 'unknown';
    }
    if (view.key !== offer.memberKey) return 'unknown';
    if (view.status === 'own') return 'own';
    const sameRoot = !!view.root && identityKeyHex(scopeId, view.root.provider, view.root.sub) === offer.rootKey;
    if (view.status === 'member') return sameRoot ? 'member' : 'changed';
    return sameRoot && view.accountEpoch === offer.epoch ? 'pending' : 'changed';
  }
}

/** Where a removing member stands now: as offered (an active member of the same root at the same epoch), or not. */
type MemberStanding = 'member' | 'own' | 'changed' | 'unknown';

/**
 * D865: an active member removes itself from the account (`unlink_identity` by the member itself, links.rs: no time
 * limit, the pair remembered so automatic linking never re-adds it). The vault computes the `link_change` "unlink"
 * nonce for this member only from a fresh `get_identity` (fresh salt, the account's epoch), asks the popup for a fresh
 * sign-in of this method over it (`member_remove`: an email code, or Google with `login_hint`), checks the proof (the
 * chain's keys, exactly that nonce, this login's `sub`), re-reads, relays POST /v1/link/unlink only while it is still
 * that member at that epoch, and tells the popup the outcome (`member_removed`), from a read after the attempt. The
 * login has already ended; this waits for the popup at most AFTERWORD_MS.
 */
class MemberRemove {
  private readonly signal = new AbortController();

  constructor(
    private readonly ctx: LoginContext,
    private readonly follow: FollowChannel,
    private readonly who: Who,
  ) {}

  async run(): Promise<void> {
    const timer = this.ctx.timers.setTimeout(() => this.signal.abort(), AFTERWORD_MS);
    let salt: Uint8Array | null = null;
    try {
      const { ctx, who } = this;
      const scopeId = ctx.config.scopeId;
      const memberKey = identityKeyHex(scopeId, who.ref.provider, who.ref.sub);
      // D982 ("Clearing a pin"): the user chose "Remove this link" (or chose the removal from the vault's own notice), so
      // this identity's pinned root goes now, before anything else and whatever comes of the removal, and whatever
      // decision 16's switch says. The memory copy goes synchronously inside `delete`; the store's delete is not waited
      // for (a stuck IndexedDB must never hold up the removal). Best effort: storage that fails leaves the pin for the
      // next sign-in to rewrite.
      try {
        void ctx.pins?.delete(memberKey).catch(() => {});
      } catch {
        // as above
      }
      let view: IdentityView;
      try {
        view = await ctx.near.identity(scopeId, who.ref.provider, who.ref.sub);
      } catch {
        await this.follow.notice({ t: 'member_removed', outcome: 'unknown', code: 'near_unavailable' });
        return;
      }
      if (view.key !== memberKey || !view.root) {
        await this.follow.notice(view.key === memberKey && view.status === 'own' ? { t: 'member_removed', outcome: 'already_removed' } : { t: 'member_removed', outcome: 'unknown', code: 'near_unavailable' });
        return;
      }
      if (view.status !== 'member') {
        await this.follow.notice({ t: 'member_removed', outcome: 'not_removed', code: 'link_pending' });
        return;
      }
      const root = view.root;
      const rootKey = identityKeyHex(scopeId, root.provider, root.sub);
      const epoch = view.accountEpoch;
      salt = randomBytes(32);
      const nonce = linkChangeNonce(ctx.env.signer, scopeId, 'unlink', fromHex(rootKey), fromHex(memberKey), epoch, salt);
      const prove: FollowProve =
        who.ref.provider === 'google'
          ? { method: 'google', nonce, loginHint: who.ref.sub }
          : { method: 'email', purpose: 'link_change', commitment: { scopeId, action: 'unlink', rootIk: rootKey, memberIk: memberKey, epoch, salt: Array.from(salt) } };
      const slot = await this.follow.notice({ t: 'member_remove', prove });
      const answer = await this.follow.answer(slot, this.signal.signal).catch(() => null);
      if (!answer || !isRelayToken(answer) || answer.as !== 'proof') return;
      if (!(await this.proves(answer.idToken, nonce))) {
        await this.follow.notice({ t: 'stop', code: 'token_invalid' });
        return;
      }
      const before = await this.standing(rootKey, epoch);
      if (before !== 'member') {
        const moved: Record<Exclude<MemberStanding, 'member'>, FollowNotice> = {
          own: { t: 'member_removed', outcome: 'already_removed' },
          changed: { t: 'member_removed', outcome: 'not_removed', code: 'stale_epoch' },
          unknown: { t: 'member_removed', outcome: 'unknown', code: 'near_unavailable' },
        };
        await this.follow.notice(moved[before]);
        return;
      }
      try {
        await relayLinkChange(ctx, 'unlink', { jwt: answer.idToken, memberKey, epoch, salt: Array.from(salt) });
      } catch (e) {
        const code = e instanceof ApiError && /^[a-z_]{1,64}$/u.test(e.code) ? (e.code === 'contract_rejected' ? 'link_refused' : e.code) : 'api_unavailable';
        // A failure may still have landed (a lost answer): the chain says which.
        const after = await this.standing(rootKey, epoch);
        await this.follow.notice(after === 'own' ? { t: 'member_removed', outcome: 'removed' } : { t: 'member_removed', outcome: after === 'unknown' ? 'unknown' : 'not_removed', code });
        return;
      }
      await this.follow.notice({ t: 'member_removed', outcome: 'removed' });
    } finally {
      this.ctx.timers.clearTimeout(timer);
      if (salt) zero(salt);
    }
  }

  /** The proof is this sign-in's (Google or email), over exactly the offered nonce. */
  private async proves(token: string, nonce: string): Promise<boolean> {
    const { ctx, who } = this;
    let app: AppConfig;
    try {
      app = await ctx.appConfig();
    } catch {
      return false;
    }
    try {
      const check = new TokenCheck(ctx, app, who.ref.provider === 'email' ? emailChainOf(ctx) : null, () => undefined);
      const got = who.ref.provider === 'google' ? await check.google(token, nonce) : await check.email(token, nonce);
      return got.ref.provider === who.ref.provider && got.ref.sub === who.ref.sub;
    } catch {
      return false;
    }
  }

  private async standing(rootKey: string, epoch: number): Promise<MemberStanding> {
    const { ctx, who } = this;
    const scopeId = ctx.config.scopeId;
    let view: IdentityView;
    try {
      view = await ctx.near.identity(scopeId, who.ref.provider, who.ref.sub);
    } catch {
      return 'unknown';
    }
    if (view.key !== identityKeyHex(scopeId, who.ref.provider, who.ref.sub)) return 'unknown';
    if (view.status === 'own') return 'own';
    const sameRoot = !!view.root && identityKeyHex(scopeId, view.root.provider, view.root.sub) === rootKey;
    return view.status === 'member' && sameRoot && view.accountEpoch === epoch ? 'member' : 'changed';
  }
}

/**
 * revoke_session at the next counter: true when it was taken, or there was no live session to revoke; false when it
 * failed, or `signal` aborted. Never throws.
 */
async function revokeSessionKey(near: NearView, api: VaultApi, publicKey: Uint8Array, privateKey: CryptoKey, signal?: AbortSignal): Promise<boolean> {
  try {
    const session = await near.getSession(publicKey);
    if (signal?.aborted) return false;
    if (!session) return true;
    const counter = session.used + 1;
    const signature = await signRevoke(privateKey, counter);
    if (signal?.aborted) return false;
    await api.revokeSession({ sessionPublicKey: Array.from(publicKey), counter, signature: Array.from(signature) }, signal);
    return true;
  } catch {
    return false;
  }
}

interface ChainInput {
  sessionKey: SessionKey;
  path: string;
  maxUses: number;
  expiresAtMs: number;
  tokenExpMs: number;
  pk1: string;
  pk2: string;
  /** An automatic link (D133): the counter-1 signature is over the linked CKD payload, and the recovery is D137's. */
  link: { jwt: string; immediate: boolean } | null;
  /**
   * Piece 6: a passkey sign-in's proof text (the body's `jwt`): the counter-1 signature is over the passkey CKD payload
   * (it covers the proof's exact text, as the contract checks), and only `combined()` may run (never the split flow).
   */
  passkeyProof?: string;
  /** Piece 6-4: the backup chosen at sign-up (an email token), sent as `linkJwt` and covered by the session key's signature. */
  passkeyLink?: string;
  body: LoginBody;
  /** `wallet_check_unavailable` is asked again once a sign-in, however many times it sends its login. */
  once?: { walletCheck: boolean };
}

/**
 * The chain step and its recovery (docs/batch-b-spec.md "Failure handling"). The vault re-syncs from NEAR
 * (`get_session`, optimistic) and accepts a re-synced session only with its own scope and path; it polls a known
 * transaction with sender RELAYER. It never takes a path, session or counter from the API.
 */
export class LoginChain {
  private readonly nearTxs: string[] = [];
  /** The Support ID of the API's successful session answer (/v1/login, or /v1/sessions in the split flow), if any. */
  supportId: string | null = null;
  private resent = false;
  private readonly once = { walletCheck: false };
  /** The one retry of an `issuer_key_pending` answer is spent (separate from the not-executed resend). */
  private keyPendingRetried = false;
  /**
   * D405: the request ID of the chain's latest API call when it failed with an API answer, else null (it succeeded,
   * or failed without one: a network error). The chain's own failures carry it (`traced`), as `data.requestId`.
   */
  private apiRequestId: string | null = null;

  constructor(
    private readonly ctx: LoginContext,
    private readonly check: () => void,
    private readonly signal: AbortSignal,
    /** The login's timings: the chain adds its details (`chainPrep`, `loginRtt`, `loginServer*`). */
    private readonly timings: Record<string, number>,
    private readonly i: ChainInput,
  ) {}

  private noteTx(tx: string | null | undefined): void {
    if (tx && !this.nearTxs.includes(tx)) this.nearTxs.push(tx);
  }

  /** D405: an API call's outcome; `e` is what it threw, or null when it succeeded. */
  private noteAnswer(e: unknown): void {
    this.apiRequestId = e instanceof ApiError ? apiRequestIdOf(e.requestId) : null;
  }

  /**
   * Runs the chain step; an error it ends with is marked with the latest failed API answer's request ID (D405), so a
   * partner has one to escalate with: a refusal, a recovery that gave up after one (a timeout's poll, a re-sync), a
   * resend that was refused again. Not the login's own end (a cancel, a newer login, its deadline: the signal aborted),
   * and nothing after a network error, which never got an answer.
   */
  private async traced<R>(run: () => Promise<R>): Promise<R> {
    try {
      return await run();
    } catch (e) {
      if (e instanceof VaultError && !this.signal.aborted) e.fromRequest(this.apiRequestId);
      throw e;
    }
  }

  /** True while the token and the session expiry stay valid long enough for a resend (after waiting `afterMs`). */
  private resendable(afterMs = 0): boolean {
    const now = this.ctx.clock.now() + afterMs;
    return this.i.tokenExpMs > now + RESEND_MARGIN_MS && this.i.expiresAtMs > now + RESEND_MARGIN_MS;
  }

  /**
   * 503 issuer_key_pending: nothing was relayed (the API refused before the relayer). Google rotated and its new key
   * is still in the contract's issuer-key delay, normally confirmed by the watchdog within minutes. Waits the API's
   * `retryAfterS` (1 to KEY_PENDING_MAX_WAIT_S s) while telling the page (`key_pending`), then resends the same body
   * once. A second refusal, or a token that wouldn't outlive the wait, ends the login with a "try again" error.
   */
  private async keyPending(e: ApiError): Promise<'resend'> {
    const raw = e.details.retryAfterS;
    const waitS = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.min(Math.ceil(raw), KEY_PENDING_MAX_WAIT_S) : KEY_PENDING_DEFAULT_WAIT_S;
    if (this.keyPendingRetried || !this.resendable(waitS * 1000)) {
      throw fail('api_unavailable', 'Google just changed its signing key and Journear Passport has not activated it yet; try signing in again in a few minutes', { api: `${e.status} ${e.code}` });
    }
    this.keyPendingRetried = true;
    this.ctx.progress('key_pending');
    await sleep(this.ctx.timers, waitS * 1000, this.signal);
    this.check();
    this.ctx.progress('chain');
    return 'resend';
  }

  private async body(): Promise<LoginBody> {
    const started = this.ctx.perfNow();
    const key = this.i.sessionKey.keyPair.privateKey;
    const signature =
      this.i.passkeyProof !== undefined
        ? await signSessionMessage(key, 1, passkeyCkdPayload(this.i.passkeyProof, this.i.pk1, this.i.pk2, this.i.passkeyLink))
        : this.i.link
          ? await signDeriveLinked(key, this.i.pk1, this.i.pk2, this.i.link.jwt, this.i.link.immediate)
          : await signDerive(key, 1, this.i.pk1, this.i.pk2);
    this.timings.chainPrep = (this.timings.chainPrep ?? 0) + (this.ctx.perfNow() - started);
    return { ...this.i.body, signature: Array.from(signature) };
  }

  /** POST /v1/login with recovery. */
  combined(): Promise<CkdResult> {
    return this.traced(() => this.runCombined());
  }

  private async runCombined(): Promise<CkdResult> {
    const body = await this.body();
    for (;;) {
      this.check();
      try {
        const sent = this.ctx.perfNow();
        const r = await this.ctx.api.login(body);
        // The successful attempt's round trip next to the API's own time for it (pk_test_ responses carry it).
        this.timings.loginRtt = this.ctx.perfNow() - sent;
        Object.assign(this.timings, serverDetail('login', r.timings, LOGIN_SERVER_GROUPS));
        this.noteTx(r.nearTx);
        this.supportId = supportIdFrom(r);
        return r.result;
      } catch (e) {
        this.check();
        this.noteAnswer(e);
        // The check before a new wallet: nothing was relayed, so nothing below (a recovery, a revocation) is needed.
        const refusal = refusalOf(e);
        if (refusal) throw new NewWalletRefused(refusal);
        if (walletCheckUnavailable(e)) {
          const once = this.i.once ?? this.once;
          if (once.walletCheck) throw apiErrorToVault(e as ApiError);
          once.walletCheck = true;
          await sleep(this.ctx.timers, WALLET_CHECK_WAIT_MS, this.signal);
          continue;
        }
        const outcome = this.i.link ? await this.onLinkedError(e) : await this.onRelayError(e, 'login');
        if (outcome === 'resend') continue;
        return outcome;
      }
    }
  }

  /**
   * A linked login's failure (D137): only "not executed" answers are resent, and a known transaction that already
   * returned the key is used. Anything else that may have published (the session key in use, a timeout, an MPC
   * failure, an unknown outcome) revokes the session, which is never derived on with the plain payload, and the user
   * signs in again with a fresh session, Google token and link token (D257).
   */
  private async onLinkedError(e: unknown): Promise<CkdResult | 'resend'> {
    if (e instanceof ApiError) {
      this.noteTx(e.nearTx);
      if (e.code === 'issuer_key_pending') return this.keyPending(e);
      if (NOT_EXECUTED.has(e.code)) {
        if (!this.resent && this.resendable()) {
          this.resent = true;
          return 'resend';
        }
        throw fail('api_unavailable', 'The Journear relayer is unavailable');
      }
      // Refused before relaying (the API's precheck): nothing published.
      if (e.status === 409 || e.status === 422 || e.status === 400 || e.status === 401 || e.status === 403) {
        if (!(e.code === 'session_exists' || (e.code === 'contract_rejected' && e.details.reason === 'session_key_in_use') || e.code === 'ckd_failed')) {
          throw linkedApiError(e);
        }
      }
      if (e.nearTx && (e.code === 'timeout' || e.code === 'near_error' || e.code === 'bad_contract_result' || e.code === 'relayer_unavailable')) {
        const result = ckdResultOf((await this.poll(e.nearTx, TX_POLL_FOR_MS)) ?? { kind: 'pending' });
        if (result) return result;
      }
    }
    await this.revoke();
    throw fail('derive_failed', 'The linked sign-in could not finish; sign in again', { reason: 'link_restart' });
  }

  /**
   * revoke_session at the next counter (D982 decision 15's refusal): true when it was taken, or there was no live
   * session to revoke; false when it failed (the caller may try once more). Never throws.
   */
  async revokeSession(): Promise<boolean> {
    return revokeSessionKey(this.ctx.near, this.ctx.api, this.i.sessionKey.publicKey, this.i.sessionKey.keyPair.privateKey);
  }

  /**
   * D982 piece 8, the refusal's revoker: `revoke(ms)` is one `revokeSession`, given up after `ms` (its API request
   * aborted; a `get_session` still running ends on NEAR's own timeout, its answer unused): true when it was taken,
   * false when it failed or ran out of time. Never throws. It holds only what a revocation needs: the session's public
   * key (a copy) and its signing key (a CryptoKey that can't be exported), the NEAR view and the API client; never the
   * wallet key, the Google token, the salt or the login's body.
   */
  revoker(timers: Timers): (ms: number) => Promise<boolean> {
    const { near, api } = this.ctx;
    const publicKey = Uint8Array.from(this.i.sessionKey.publicKey);
    const privateKey = this.i.sessionKey.keyPair.privateKey;
    return (ms) =>
      new Promise<boolean>((resolve) => {
        const stop = new AbortController();
        const timer = timers.setTimeout(() => {
          stop.abort();
          resolve(false);
        }, ms);
        void revokeSessionKey(near, api, publicKey, privateKey, stop.signal).then((ok) => {
          timers.clearTimeout(timer);
          resolve(ok);
        });
      });
  }

  private async revoke(): Promise<void> {
    // A failure: unreachable now; the session expires on its own, and it is never derived on.
    await this.revokeSession();
  }

  /**
   * The split fallback: POST /v1/sessions, then /v1/derive with counter 1, with the same path rule and re-sync. The
   * create_session carries the session key's proof of possession (D137: required by contract v3, ignored by v2).
   */
  split(): Promise<CkdResult> {
    return this.traced(() => this.runSplit());
  }

  private async runSplit(): Promise<CkdResult> {
    // A passkey session is opened only by POST /v1/login (its proof is in the derivation's payload): never split.
    if (this.i.passkeyProof !== undefined) throw fail('derive_failed', 'A passkey sign-in has no split flow');
    const { jwt, sessionPublicKey, expiresAtMs, salt, keyIndex, maxUses } = this.i.body;
    const proof = await signCreate(this.i.sessionKey.keyPair.privateKey, {
      signer: this.ctx.env.signer,
      scopeId: this.ctx.config.scopeId,
      sessionPublicKey: Uint8Array.from(sessionPublicKey),
      expiresAtMs,
      keyIndex,
      maxUses,
      salt: Uint8Array.from(salt),
    });
    const signature = Array.from(proof);
    for (;;) {
      this.check();
      try {
        const r = await this.ctx.api.createSession({ jwt, sessionPublicKey, expiresAtMs, salt, keyIndex, maxUses, signature });
        this.noteAnswer(null);
        this.noteTx(r.nearTx);
        this.supportId = r.supportId;
        break;
      } catch (e) {
        this.check();
        this.noteAnswer(e);
        const outcome = await this.onRelayError(e, 'session');
        if (outcome === 'resend') continue;
        return outcome;
      }
    }
    return this.derive(1);
  }

  /**
   * One row of the failure table: a CKD result, 'resend' (the same body once more), or a thrown VaultError.
   * `step` is 'login' (the combined call, which returns the CKD) or 'session' (split create_session, which doesn't).
   */
  private async onRelayError(e: unknown, step: 'login' | 'session'): Promise<CkdResult | 'resend'> {
    if (!(e instanceof ApiError)) {
      // The request may or may not have reached the relayer: as 503 relayer_unavailable without a transaction.
      await sleep(this.ctx.timers, RELAYER_UNAVAILABLE_WAIT_MS, this.signal);
      return this.unknownOutcome(null, step);
    }
    this.noteTx(e.nearTx);
    const reason = e.details.reason;
    if (e.code === 'issuer_key_pending') return this.keyPending(e);
    if (e.code === 'session_exists' || (e.code === 'contract_rejected' && reason === 'session_key_in_use')) return this.recoverExisting();
    if (e.code === 'contract_rejected') throw fail('derive_failed', 'The contract refused the sign-in');
    // Piece 6-5b: the contract cut this session off (a sign-in of the wallet was removed): the card says so.
    const cut = cutOffError(e, apiErrorToVault(e).code);
    if (cut) throw cut;
    if (e.code === 'ckd_failed') {
      // The session was committed with used = 1 and the MPC side failed. Only 'none' mode has a spare use.
      if (this.ctx.persistence !== 'none') throw fail('ckd_failed', 'The key derivation failed; sign in again');
      const session = await this.resync();
      if (session && session.used < session.max_uses) return this.derive(session.used + 1);
      throw fail('ckd_failed', 'The key derivation failed; sign in again');
    }
    if ((e.code === 'timeout' || e.code === 'near_error' || e.code === 'bad_contract_result') && e.nearTx) return this.unknownOutcome(e.nearTx, step);
    if (NOT_EXECUTED.has(e.code)) {
      if (!this.resent && this.resendable()) {
        this.resent = true;
        return 'resend';
      }
      throw fail('api_unavailable', 'The Journear relayer is unavailable');
    }
    if (e.code === 'relayer_unavailable') {
      if (e.nearTx) return this.unknownOutcome(e.nearTx, step);
      await sleep(this.ctx.timers, RELAYER_UNAVAILABLE_WAIT_MS, this.signal);
      return this.unknownOutcome(null, step);
    }
    throw apiErrorToVault(e);
  }

  /** Outcome unknown: poll the transaction for up to 120 s, then re-sync and act on what the chain shows. */
  private async unknownOutcome(nearTx: string | null, step: 'login' | 'session'): Promise<CkdResult | 'resend'> {
    if (nearTx) {
      const settled = await this.poll(nearTx, TX_POLL_FOR_MS);
      if (settled && step === 'login') {
        const result = ckdResultOf(settled);
        if (result) return result;
      }
    }
    const session = await this.resync();
    if (!session) {
      if (!this.resent && this.resendable()) {
        this.resent = true;
        return 'resend';
      }
      throw fail('api_unavailable', 'The sign-in transaction did not land');
    }
    if (session.used < session.max_uses) return this.derive(session.used + 1);
    // Every use is spent: only a known transaction of ours can still hold the result.
    for (const tx of this.nearTxs) {
      const result = ckdResultOf((await this.poll(tx, 0)) ?? { kind: 'pending' });
      if (result) return result;
    }
    throw fail('derive_failed', 'The session was used up without a key');
  }

  /** 409 session_exists or session_key_in_use: someone (or an earlier attempt of ours) created this session first. */
  private async recoverExisting(): Promise<CkdResult> {
    let session = await this.resync();
    // A load-balanced RPC may answer from a node a block behind the API's: give it a few seconds.
    for (let i = 0; !session && i < 3; i++) {
      await sleep(this.ctx.timers, 1_000, this.signal);
      this.check();
      session = await this.resync();
    }
    if (!session) throw fail('derive_failed', 'The session could not be read back');
    if (session.used < session.max_uses) return this.derive(session.used + 1);
    for (const tx of this.nearTxs) {
      const result = ckdResultOf((await this.poll(tx, TX_POLL_FOR_MS)) ?? { kind: 'pending' });
      if (result) return result;
    }
    throw fail('session_consumed', "This sign-in's only use was taken by someone else; continue signing in");
  }

  /** The session from NEAR, which must be this vault's scope and path (else derive_failed). */
  private async resync(): Promise<SessionView | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      this.check();
      try {
        const session = await this.ctx.near.getSession(this.i.sessionKey.publicKey);
        this.check();
        if (session && (session.scope_id !== this.ctx.config.scopeId || session.path !== this.i.path)) throw fail('derive_failed', 'The session on chain is not this sign-in');
        return session;
      } catch (e) {
        if (e instanceof VaultError) throw e;
        // An RPC error: try again shortly.
        await sleep(this.ctx.timers, 1_000, this.signal);
      }
    }
    throw fail('api_unavailable', 'Could not read the session from NEAR');
  }

  /** Polls a transaction until it settles or `forMs` passes (0: one query). Null when it never settled. */
  private async poll(nearTx: string, forMs: number) {
    const deadline = this.ctx.clock.now() + forMs;
    for (;;) {
      this.check();
      try {
        const outcome = await this.ctx.near.txOutcome(nearTx);
        this.check();
        if (outcome.kind !== 'pending') return outcome;
      } catch (e) {
        if (e instanceof VaultError) throw e;
        // An RPC error says nothing about the transaction: keep polling.
      }
      if (this.ctx.clock.now() + TX_POLL_EVERY_MS > deadline) return null;
      await sleep(this.ctx.timers, TX_POLL_EVERY_MS, this.signal);
    }
  }

  /** POST /v1/derive with `counter`, resending once if not executed; an unknown outcome is polled. */
  private async derive(counter: number): Promise<CkdResult> {
    const signature = await signDerive(this.i.sessionKey.keyPair.privateKey, counter, this.i.pk1, this.i.pk2);
    const body = { sessionPublicKey: Array.from(this.i.sessionKey.publicKey), counter, signature: Array.from(signature), pk1: this.i.pk1, pk2: this.i.pk2 };
    let resent = false;
    for (;;) {
      this.check();
      try {
        const r = await this.ctx.api.derive(body);
        this.noteAnswer(null);
        this.noteTx(r.nearTx);
        return r.result;
      } catch (e) {
        this.check();
        this.noteAnswer(e);
        if (!(e instanceof ApiError)) throw fail('api_unavailable', 'The key derivation could not be sent');
        this.noteTx(e.nearTx);
        if (NOT_EXECUTED.has(e.code) && !resent && this.resendable()) {
          resent = true;
          continue;
        }
        if ((e.code === 'timeout' || e.code === 'near_error' || e.code === 'relayer_unavailable') && e.nearTx) {
          const result = ckdResultOf((await this.poll(e.nearTx, TX_POLL_FOR_MS)) ?? { kind: 'pending' });
          if (result) return result;
          throw fail('derive_failed', DERIVE_FAILED_MESSAGE);
        }
        if (e.code === 'ckd_failed') throw fail('ckd_failed', 'The key derivation failed; sign in again');
        if (NOT_EXECUTED.has(e.code)) throw fail('api_unavailable', 'The Journear relayer is unavailable');
        // Piece 6-5b: the contract cut this session off (a sign-in of the wallet was removed): the card says so.
        const cut = cutOffError(e, 'derive_failed');
        if (cut) throw cut;
        // D136: a session opened on this identity's own path before it joined an account never derives; a new sign-in
        // opens a session on the account's path.
        if (e.code === 'identity_linked') throw fail('session_consumed', 'This sign-in method now opens its account’s wallet; continue signing in', { reason: 'identity_linked' });
        if (e.status === 400 || e.status === 409 || e.status === 422) throw fail('derive_failed', 'The key derivation was refused', { api: `${e.status} ${e.code}` });
        throw apiErrorToVault(e);
      }
    }
  }
}

/**
 * Piece 6-5b (docs/passkey-spec.md "A removed passkey's open sessions"): the API's `409 session_cut_off`, the
 * contract's own refusal of a session opened before a sign-in of its wallet was removed ("This session was opened
 * before a sign-in was removed, sign in again"). As the sign-in's error it keeps the code that answer had before
 * (`code`: no new error code, so nothing changes for a page that reads the code), with `data.reason:
 * 'session_cut_off'`, which the card reads ("A sign-in was removed." with "Sign in again"), and those words as its
 * message. The session key is never tried again: the error ends this sign-in, and "Sign in again" starts a new one
 * with a new key. Null for any other answer: `404 unknown_session` with `sessionKeyInUse` is NOT read as this, since
 * a revoked session, or one from before `sessions_valid_from_ms`, answers the same.
 */
export function cutOffError(e: ApiError, code: ConstructorParameters<typeof VaultError>[0]): VaultError | null {
  if (e.status !== 409 || e.code !== 'session_cut_off') return null;
  // The card reads the reason only under these two codes (signin-card.ts): any other keeps its own words.
  if (code !== 'api_unavailable' && code !== 'derive_failed') return null;
  return fail(code, CARD_TEXT.removed, { api: `${e.status} ${e.code}`, reason: SESSION_CUT_OFF_REASON }).fromRequest(e);
}

/** A linked login's refusal before relaying, as the login's error (the precheck's codes, D232). */
function linkedApiError(e: ApiError): VaultError {
  if (e.code === 'link_refused') {
    const reason = typeof e.details.reason === 'string' && /^[a-z_]{1,32}$/u.test(e.details.reason) ? e.details.reason : 'link_mismatch';
    return fail('link_refused', 'The sign-in methods can’t be linked', { reason }).fromRequest(e);
  }
  if (e.code === 'links_unavailable') return fail('link_refused', 'Linking is not open on this network yet', { reason: 'links_unavailable' }).fromRequest(e);
  return apiErrorToVault(e);
}
