// `GET {authOrigin}/login/email` (docs/email-login-spec.md "Vault, popup and SDK changes"; build plan batches 8a and
// 8b): the login popup's email step, and the follow-up mode of a login of an app with email.
//
// The email step. /login navigates here (same window, so the same sessionStorage) after the user picked email; the
// fragment names the login (`#<relayId>`). Steps: the address → `start` (the issuer computes the session's
// purpose-bound nonce from the commitment it is sent, D195) → the 6-digit code → `verify` → the email ID token, which
// this page encrypts under the login's relay key and writes to the relay slot, exactly as /login/callback does with
// Google's answer. From there the vault continues as for Google (it verifies the token against the on-chain email
// keys, resolves the path through `get_identity`, opens the session and derives the key).
//
// - "Resend code" (after the issuer's `resendAfterMs`) and "Use a different email" (a new `start`, same commitment).
// - Every limit is the same generic "try again later" (the issuer's answers are enumeration-safe; so is this page).
//   Errors are told apart as: the service can't be reached (a network error or a 5xx: the notice offers "Try again",
//   which repeats the same request), a limit (429: no retry button, the user waits), a wrong or expired code (their
//   own messages), email unavailable for the app (the step ends), and any other refusal ("Something went wrong", with
//   its code).
// - The device ticket `verify` returns is kept on authOrigin for this address (email-storage.ts) and sent with the
//   next `start`, so its owner's code mail gets past the shared limits (D198). A staff unlock pressed on this browser's
//   `/email/unlock` page (D866) is sent with each `start` while it lasts, and dropped after a sign-in with its address.
// - Case B (`googleWallet`: a Google identity that reported this address has the wallet, the email identity has none):
//   no token. With the issuer's `linkTicket` the page offers "Link and continue" (continue with Google: the login opens
//   the Google wallet, and this email joins it, at once when Google hosts the mailbox, else after 24 h) or "Sign in
//   with Google" (the Google wallet, no link). "Link and continue" stores the ticket and the address's `sub` with the
//   relay key entry, and the callback relays them with Google's token: the vault signs a case-B link only then (D139).
// - A step the user can't finish here (email unavailable for the app, no issuer in this env, case B without Google)
//   tells the vault at once (`email_unavailable`), so the partner's login() ends instead of waiting out its 5 minutes;
//   and the page itself stops at the vault's deadline (EMAIL_STEP_LIMIT_MS from the context's creation).
// - "Cancel" ends the login: the relay gets `{error}` (`email_cancelled`, or `email_code_invalid` /
//   `email_challenge_expired` / `email_rate_limited` when that was the last thing the user saw), which the vault turns
//   into `login_cancelled`, `code_invalid`, `challenge_expired` or `rate_limited` (D245).
// - After `start` answered, it tells the vault (`hana:auth-progress`, `loginProgress: email_code`); before going to
//   Google (case B) it says `google`, and it navigates (or closes itself after `relayed`) once the vault acked, or after
//   SIGNAL_ACK_WAIT_MS (D400, auth/vault-signal.ts).
// - The partner's `emailHint` prefills the field; it is dropped from the stored context on load (kept in memory only).
// - Back after a cancel on Google's screen (D341): when the user cancels token_first's Google step (its first request,
//   or D273's interactive retry), /login/callback relays nothing and parks the login's keys under its slot
//   (`cancelled`); this page takes them on load (in memory only) and shows the screen that Google step came from:
//   Hana's method chooser ("Google sign-in was cancelled.", Continue with Google or with email, as the app offers) or
//   case B's choices. Google again is a fresh attempt under a new OAuth `state` whose entry names the slot (or, after
//   D273's retry, that retry again: slot 1 already holds the account's access token); email is the email step here.
//   Closing the window on that screen (`pagehide`) relays `google_cancelled`, encrypted in advance and sent with
//   `keepalive`, which the vault ends as `login_cancelled`. Case B's attempts under token_first always take a fresh
//   `state` too, so a cancelled attempt's `state` never finds an entry again.
// - `hana.linkAccount({method: 'email'})`: the same step over the vault's `link_new` commitment.
// - The export window's re-authentication (export mode): the same step for the export window's own session; no case B
//   link, no follow-up.
//
// Follow-up mode (batch 8b): in a login whose auth-params carried a `followKey`, after its token is relayed (here, or
// by /login/callback, which then navigates here with the login entry's `next`), the page reads the vault's notices in
// the follow-up slots (core relay.ts `FollowNotice`) and answers them:
// - `link_code` (case A, not Google-hosted): "Link and continue" sends the code google-match prepared (`resend`) to
//   a…@domain, and the code's `auto_link` token goes back to the vault; "Sign in with email" is an email login to the
//   wallet that address opens;
// - `use_email` (case A that can't link): only "Sign in with email";
// - `prove`: a link method's proof (Google: the vault's nonce and account; email: a code over its commitment);
// - `done`: "Signed in", or the link banners first (a pending method with Cancel, one just added); a banner's action
//   is a proof, then the vault's answer; Done answers `{choice: 'keep'}` when an action was offered (the vault stops
//   waiting). D875: for the wallet's own sign-in, an active method past its first 7 days (`RECENT_LINK_MS`, on the
//   API's time from the read) is one plain line with Remove, shown until the user presses Done on it in this browser
//   (`localStorage` on authOrigin, `hana.ol.<sha256 of the line's kind and date>`). When only such dismissed lines are
//   left, the window answers `{choice: 'keep'}` and closes as with no banners. D887: a banner's or a line's Remove or
//   Cancel is a small outlined button on its own line under the sentence, after "Don't recognise it?";
// - `stop`: why the login ended (a pending link: when it activates).
// - `link_waiting` (D864): this email sign-in was refused because the email itself waits to join a wallet (someone
//   linked it to a Google account with one code to this address, or, D1063, added it as a passkey wallet's backup):
//   the screen says so ("a passkey" for the latter, D1059 answer 7), with the date the link starts
//   working, and offers "Cancel this link" (one more code to the same address, over the vault's `link_change`
//   commitment for this email only, answered `as: 'proof'`) or "Keep the link" (closes; nothing changes). Then
//   `link_cancel`: the link was cancelled, was already gone, can't be cancelled any more (the waiting period ended:
//   the notice mail's stronger advice), or wasn't cancelled (what to do next, with the code for support).
// - `member_link` (D865, words D961): before the sign-in goes on, this sign-in is an active member of a wallet another
//   sign-in opens: "That was me" (`{choice: 'keep'}`: the sign-in goes on, and this browser isn't asked again about
//   this link: `localStorage` on authOrigin, `hana.ml.<linkId>`) or "Remove this link" (D1071; a confirmation step that says
//   what removing does and doesn't do: "Yes, remove it" answers `{choice: 'remove'}`: the sign-in stops, and
//   `member_remove` asks for one more code, or Google, over the vault's `link_change` "unlink" commitment; "Sign in
//   to move money out" answers `{choice: 'keep'}` and stores nothing, so it asks again next time). Then `member_removed`:
//   removed, already removed, not removed or not known.
// - `removal_waiting` (passkey piece 6-5b; docs/passkey-spec.md 6.5, F): this Google or email sign-in is a backup of a
//   wallet made with a passkey whose removal waits. Before the wallet opens: "You asked to remove this passkey. It
//   stops working on …" (F, when this sign-in asked) or D1017's line 6, with "Keep this passkey" (only when the vault
//   offers the proof: one more code to this address, or Google with the account named, over the vault's `link_change`
//   "cancel-retire-root" commitment, answered `as: 'proof'`) and "Continue" (`{choice: 'keep'}`: the sign-in goes on,
//   the removal left waiting). Then `passkey_removal`: "Removal stopped" (E) or the removal set's failure lines (G to
//   O; I when the check didn't finish), and Close, which goes on signing in (`{choice: 'keep'}`).
//
// - pk_test_ apps (the login entry carries /login's timings): this step's stages ride in the relay slot with the token
//   (timings.ts `emailLoad` … `emailVerify`), each a sum of durations on this page's clock. Nothing else is measured.
//
// It calls only the issuer and the API's relay (its CSP's connect-src, pages.ts).
//
// SECURITY: the address and the code are sent to the issuer only; this page stores neither (the device ticket's key is
// a hash of the address), logs them or puts them in a message. The issuer keeps the verified address in its user
// directory, for Hana staff only (D269). Tokens are held only until encrypted. The relay key (and the follow-up
// key) are taken (single use) only to relay, held in memory for the follow-up mode, and zeroed at its end.
import {
  ApiError,
  type EarlyChain,
  FOLLOW_SLOTS,
  type EarlyLine,
  type FollowNotice,
  type BackupOffer,
  type BackupProves,
  type FollowProve,
  type LinkBanner,
  type PasskeyChangeProve,
  type PasskeyProve,
  type RelayCiphertext,
  type RelayPayload,
  base64UrlDecode,
  base64UrlEncode,
  decryptRelayValue,
  encryptRelayPayload,
  followSlot,
  isFollowNotice,
  isRecentLink,
  isUnansweredNotice,
  passkeySwitchLeg,
  passkeyRemovalFailure,
  sha256,
  shortAddressEnds,
  toHex,
  utf8,
} from '@hana-id/core';
import { BACKUP_TEXT } from './backup-text.ts';
import { BRAND } from '@hana-id/brand';
import type { HanaEnv } from '../hana-env.ts';
import { askerTile } from './logo.ts';
import type { AuthApi } from './api.ts';
import { type Child, type Dom, SIGN_IN_WINDOW, appWords, askerBox, dom, errorView, supportCode } from './dom.ts';
import { APP_IN_LINE, appTitle, shownAppName } from './app-name.ts';
import { STORAGE_BLOCKED, WALLET_CHECK_FAILED_TEXT } from './errors.ts';
import type { EmailApi, LinkPurpose, SessionCommitment, Verified } from './email-api.ts';
import { issuerDetail } from './email-api.ts';
import { BACKUP_OFFER_KEY, type BackupSeen, backupOfferDue, readBackupSeen } from './backup-offer.ts';
import { type BackupStarted, type BannerAction, type RemovalKeep, EMAIL_STEP_LIMIT_MS, type EmailContext, deviceTicketFor, dropEmailContext, dropUnlockTokenFor, liveUnlockToken, readEmailContext, saveDeviceTicket, storeEmailContext } from './email-storage.ts';
import { GOOGLE_CANCELLED_RELAY_ERROR, GOOGLE_EMAIL_FLOW, type GoogleEmailFlow, googleAccessUrl, googleAuthUrl, googleTokenFirstUrl, loginGoogleRequest } from './google.ts';
import { type TakenLogin, fitRelayTimings, peekLogin, storeLoginEntry, takeLogin, zeroTaken } from './login-storage.ts';
import { type PageWindow, childFrame, isFramed, ownPage } from './page-window.ts';
import { closeOrShare, markEmailShare, takeEmailShare } from './share-handoff.ts';
import { ONE_WALLET_TEXT } from './one-wallet-text.ts';
import { sharedWalletLine } from './shared-wallet.ts';
import { vaultSignals } from './vault-signal.ts';
import { BTN, alert, icon } from './ui.ts';
import { LEAVE_TEXT } from './leave-text.ts';
import { removalDateText } from '@hana-id/core/removal-text';
import { type PasskeyCredentials, deviceRefusal, getOptions, linkAccountChallenge, linkChangeChallenge, promptTimeout, relayAnswer, webAuthnIn } from './passkey-device.ts';
import { type PasskeyStep, startPasskeyStep } from './passkey-page.ts';
import { CHANGE_TEXT, kindName } from './change-text.ts';
import { REMOVAL_TEXT, removalDate } from './removal-words.ts';

export interface EmailPageDeps {
  win: PageWindow;
  env: HanaEnv;
  issuer: EmailApi;
  api: AuthApi;
  /** Where device tickets live (window.localStorage); null when it can't be used. */
  tickets: Storage | null;
  now?: () => number;
  /** Monotonic ms on this page's clock (0 = its navigation start), for a pk_test_ app's timings; default performance.now. */
  perfNow?: () => number;
  /** Timers (tests drive the resend delay). */
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (t: unknown) => void;
  /** How a Google request asks for the email scope (auth/google.ts GOOGLE_EMAIL_FLOW; tests set the other mode). */
  googleEmailFlow?: GoogleEmailFlow;
  /** D994: sets a User Timing mark (default `performance.mark`); only ever given one of EMAIL_PAGE_MARKS. Tests record them. */
  mark?: (name: EmailPageMark) => void;
  /**
   * Piece 6-4: the browser's credential calls for a later backup's passkey prompt (default `navigator.credentials` where
   * the browser has WebAuthn; null where it hasn't). Tests give their own.
   */
  credentials?: PasskeyCredentials | null;
}

/**
 * D994 (2026-12-09): this page's User Timing mark, beside the callback page's and the vault's (`hana-signin:*`,
 * auth/callback-page.ts CALLBACK_MARKS, vault/login.ts SIGNIN_MARKS): `follow`, set once when a load of this page
 * after a Google leg starts its follow-up mode, just before its first read of the vault's notices. Its time on this
 * page's own clock is how long the page took to load and start (the window can't read `leave`, and so can't close,
 * before it). Not set by a load that shows the address screen, nor when an email sign-in goes on to the follow-up mode
 * in the same page (no load). A fixed name only: never a token, a key, a slot's id or an address.
 */
export const EMAIL_PAGE_MARKS = Object.freeze({ follow: 'hana-signin:follow-page' });
export type EmailPageMark = (typeof EMAIL_PAGE_MARKS)[keyof typeof EMAIL_PAGE_MARKS];

/** Sets `name`; a browser without User Timing, or a mark that throws, changes nothing about the sign-in. */
function setMark(deps: Pick<EmailPageDeps, 'mark'>, name: EmailPageMark): void {
  try {
    if (deps.mark) deps.mark(name);
    else globalThis.performance?.mark?.(name);
  } catch {
    // A mark never touches the sign-in.
  }
}

export type EmailStage =
  | 'address'
  | 'sending'
  | 'code'
  | 'verifying'
  | 'google_wallet'
  | 'relaying'
  | 'done'
  | 'error'
  /** D341: the method chooser again, after the user cancelled Google's screen. */
  | 'choosing'
  /** Follow-up mode: waiting for the vault's next notice. */
  | 'following'
  /** Follow-up mode: a screen that waits for the user (google-match's choice, the other sign-in's, banners, a stop). */
  | 'link_choice'
  | 'banners'
  | 'stopped'
  /** D864: this email waits to join a wallet: Cancel this link, or Keep the link. */
  | 'link_waiting'
  /** D864: what became of that cancel. */
  | 'link_cancelled'
  /** D865: an active member's own notice (Remove or Keep it), its confirmation step, and the removal's outcome. */
  | 'member_link'
  | 'member_confirm'
  | 'member_removed'
  /** D881: a banner's Remove asks first; then what became of a Remove or Cancel. */
  | 'banner_confirm'
  /** D1059: the device's sheet is up for a banner's Cancel or Remove the wallet's own passkey proves. */
  | 'banner_passkey'
  | 'link_changed'
  /** Piece 6-4: a passkey wallet's later backup: the offer, the passkey's prompt, and what became of it. */
  | 'backup_offer'
  | 'backup_passkey'
  | 'backup_done'
  /** Piece 6-4 (D1038): the backup chosen at sign-up is done or skipped: the passkey step finishes the sign-up here. */
  | 'signup_passkey'
  /** Passkey piece 6-5b: a backup's notice of its wallet's waiting removal, and what became of "Keep this passkey". */
  | 'removal_waiting'
  | 'removal_unchecked'
  | 'removal_result';

/** What the user saw last that the vault should hear if they cancel now (D245), or why the step can't go on. */
type Reason = 'email_cancelled' | 'email_code_invalid' | 'email_challenge_expired' | 'email_rate_limited' | 'email_unavailable' | 'email_other_wallet';

export interface EmailPage {
  readonly stage: EmailStage;
  /** The protocol-ish code of the last problem shown (tests), or null. */
  readonly notice: string | null;
  /** Resolves each time the page settles on a stage that waits for the user, or ends. */
  settled(): Promise<EmailStage>;
}

/** The longest the resend button waits, whatever the issuer said (its own minimum is 30 s). */
export const RESEND_WAIT_MAX_MS = 60_000;
export const CODE_RE = /^\d{6}$/u;
/** The address check before a code is sent (the issuer makes its own): the field's blur check and the submit's. */
export const validAddress = (address: string): boolean => address.length >= 3 && address.length <= 254 && address.includes('@') && !/\s/u.test(address);
/** The follow-up mode reads the vault's notices for at most this long after the login's context was made. */
export const FOLLOW_LIMIT_MS = 10 * 60_000;
/** The relayId in the fragment. */
const FRAGMENT_RE = /^#([A-Za-z0-9_-]{43})$/u;

/** The issuer's answers that mean "this app can't use email right now": nothing the user can fix here. */
const UNAVAILABLE = new Set(['email_not_enabled', 'no_email_client', 'app_suspended', 'invalid_key', 'scope_mismatch', 'origin_not_allowed', 'bad_request']);

/** This step's pk_test_ stages (timings.ts), in the order the user meets them. */
export const EMAIL_STEP_STAGES = ['emailLoad', 'emailEntry', 'emailStart', 'emailCode', 'emailVerify'] as const;
type EmailStepStage = (typeof EMAIL_STEP_STAGES)[number];

const TEXT = {
  rateLimited: 'Too many attempts. Try again later.',
  unreachable: `${BRAND.company}’s email service can’t be reached right now. Try again in a moment.`,
  /** `start` failed without an answer: it may still have sent a mail. */
  unreachableStart: `${BRAND.company}’s email service can’t be reached right now. A code may already be on its way: if you try again, use the newest code.`,
  failed: (code: string) => `Something went wrong. Try again, or close this window and start again from the app. Error code (for support): ${code}.`,
  invalidEmail: 'Enter a valid email address.',
  invalidCode: 'Enter the 6-digit code from the mail.',
  domain: 'Addresses on this domain can’t be used to sign in.',
  expired: 'This code expired or can’t be used any more. Send a new code.',
  resendLimit: 'No more codes can be sent for this attempt. Use a different email, or try again later.',
  resendWait: 'Wait a few seconds before asking for another code.',
} as const;

const LINK_PENDING_TEXT = 'This sign-in method was added to a wallet recently. It can open the wallet once its waiting period ends.';
const TRY_AGAIN_TEXT = `${BRAND.company} couldn’t finish the sign-in. Close this window and try again from the app.`;
/** What the vault's `stop` codes mean to the user. */
const STOP_TEXT: Record<string, string> = {
  link_pending: LINK_PENDING_TEXT,
  link_refused: 'These sign-in methods can’t be linked. Sign in with the method that opened your wallet.',
  login_cancelled: 'The sign-in was cancelled.',
  login_timeout: 'This sign-in took too long. Start again from the app.',
  api_unavailable: TRY_AGAIN_TEXT,
  token_invalid: 'The sign-in couldn’t be checked. Start again from the app.',
  derive_failed: 'The sign-in couldn’t finish. Start again from the app.',
  wallet_check_failed: WALLET_CHECK_FAILED_TEXT,
  sign_in_not_offered: ONE_WALLET_TEXT.notOffered,
  google_email_unverified: ONE_WALLET_TEXT.unverified,
  // The check before a sign-in is added to a wallet stopped it.
  google_has_wallet: BACKUP_TEXT.taken('google'),
  email_has_wallet: BACKUP_TEXT.taken('email'),
  link_waits: LINK_PENDING_TEXT,
  link_try_later: `${CHANGE_TEXT.busy} Try again later.`,
  link_try_again: TRY_AGAIN_TEXT,
  link_unverified: ONE_WALLET_TEXT.unverified,
};
/** Stops that stay until the person closes the window (the app is answered then): with a button for it. */
const STOP_CLOSE: ReadonlySet<string> = new Set(['google_has_wallet', 'email_has_wallet', 'link_waits', 'link_try_later', 'link_try_again', 'link_unverified']);
/** A stop with a heading of its own. */
const STOP_TITLE: Record<string, string> = { google_email_unverified: ONE_WALLET_TEXT.unverifiedTitle, link_unverified: ONE_WALLET_TEXT.unverifiedTitle };

/**
 * Instant sign-in: the words of the wait while the wallet's key is on its way. The window is only ever sent the
 * shortened addresses (`0x3623…fE72`), and shows them with nothing to copy; a screen reader hears the two ends, never
 * a whole address.
 */
export const EARLY_TEXT = Object.freeze({
  /** A wallet the sign-in recognised (with or without shortened addresses). */
  found: 'Loading your wallet',
  /** A first sign-in. */
  created: 'Creating your wallet',
  /** Under the heading, as the plain wait says it. */
  wait: 'Finishing sign-in…',
  /** Beside a shortened address until the key confirms it. */
  loading: 'Still loading',
  /** The list's name, for screen readers. */
  list: 'Your wallet addresses',
});

/** D990: what the window says as it leaves at the sign-in's `chain` step (leave-text.ts, shared with /login's passkey step). */
export { LEAVE_TEXT } from './leave-text.ts';

/** Instant sign-in: the long-poll of each read in the early wait, in seconds (the plain wait's is 25). */
const EARLY_READ_WAIT_S = 5;
const EARLY_CHAIN_NAMES: Readonly<Record<EarlyChain, string>> = Object.freeze({ stellar: 'Stellar', evm: 'Ethereum-style', near: 'NEAR' });

/** What a screen reader says for one line: "Ethereum-style address starting 0x3623, ending fE72, still loading". */
export function earlyLineSpoken(line: EarlyLine, confirmed: boolean): string {
  const { start, end } = shortAddressEnds(line.short);
  return `${EARLY_CHAIN_NAMES[line.chain]} address starting ${start}, ending ${end}, ${confirmed ? 'confirmed' : 'still loading'}`;
}

/**
 * Case B's "Link and continue" (D853's wording): what the link does, and its waiting period when the mailbox isn't
 * Google's (the contract's `change_delay_ms`: 24 hours on a production network, shorter in a test env, D138).
 */
export const LINK_DELAY_TEXT =
  '“Link and continue” lets this email open the same wallet too. If this isn’t a Gmail or Google Workspace address, the link starts working after a waiting period (24 hours; shorter in a test version), and you can cancel it until then.';

/** Case B's sentence: the address's Google account made the wallet. */
export const GOOGLE_WALLET_TEXT = 'This email belongs to a wallet you created by signing in with Google. Continue with Google to open it.';
/**
 * D1061 (the Tech Lead's line, 2026-12-14): case B where that Google account is a backup of a wallet made with a
 * passkey (the issuer's `root: 'passkey'`), in a build with passkeys. Such a wallet takes no automatic link, so only
 * "Continue with Google" is offered.
 */
export const PASSKEY_GOOGLE_WALLET_TEXT = 'This email’s Google account opens a wallet here. Continue with Google.';

/**
 * D875: the wallet's own sign-in sees its older ways to sign in (past their first 7 days) as plain lines with Remove,
 * until Done is pressed on them in this browser. What a line says (by kind only, as the banners do), and the note
 * under them.
 */
export const olderLinkText = (provider: string, since: string): string => `${provider === 'email' ? 'An email address' : 'A Google account'} also opens this wallet, since ${since}.`;
export const OLDER_LINK_NOTE = `After you press Done, this browser won’t show this again. ${BRAND.home} lists the ways to sign in to your wallet.`;

/**
 * D887 (decided by the Tech Lead 2026-11-23: "a small button, plus 'Didn't add it?' in front of it", then, the same day,
 * 'Change to "Don't recognise it?"'): a banner's or an older line's Remove or Cancel is a small outlined button on its
 * own line under the sentence, after "Don't recognise it?", which is true whoever added the sign-in (the user, a
 * same-address automatic link, or someone else). Not on a way to sign in this sign-in just added: the button stands
 * alone there, and a Remove is the shorter "Remove". Each button's accessible name is its visible words, then
 * (`more`, in a visually hidden span inside the button) what it changes, so a voice user's "Remove it" matches (WCAG
 * 2.5.3) and a screen reader's list of buttons tells two lines apart; the button is described by its sentence
 * (`aria-describedby`).
 */
export const BANNER_ACTION_TEXT = Object.freeze({
  lead: 'Don’t recognise it?',
  remove: 'Remove it',
  removeMore: (kind: string) => ` (the ${kind})`,
  removeFresh: 'Remove',
  removeFreshMore: (kind: string) => ` the ${kind} from this wallet`,
  cancel: 'Cancel this link',
  cancelMore: (kind: string) => ` for the ${kind}`,
});
/** How long a window waits for its `{choice: 'keep'}` write before it closes anyway (D875). */
export const KEEP_WRITE_MS = 1_500;

/** Passport Home's section that lists the ways to sign in (home-sign-ins.ts HOME_SIGN_INS_TITLE; a test keeps them equal). */
export const HOME_SIGN_INS_SECTION = 'Ways to sign in';

/**
 * D881: the screen after a sign-in that just added a way to sign in (a banner with `fresh: true` that is active), by
 * case. The vault's banner names only the kind of sign-in that joined; the rest this window knows itself: a Google
 * sign-in that joined after this window's "Link and continue" code (case A, not Google-hosted) shows the masked address
 * that screen already showed (`n.to`, a…@domain); a Google one without it joined at once (case A, Google-hosted:
 * nothing to decide, D119); an email one joined a Google wallet after the email step's "Link and continue" (case B,
 * Google-hosted). A waiting one (case B not hosted, `linkAccount`) keeps the waiting line.
 */
export const FRESH_TEXT = Object.freeze({
  googleHeading: 'You can now sign in with Google too',
  emailHeading: 'You can now sign in with email too',
  googleHosted:
    'You already have a wallet here, made when you signed in with your email address. Your Google account uses the same address, so signing in with Google now opens that same wallet.',
  googleCodeLead: 'You already have a wallet here, made when you signed in with ',
  googleCodeRest: '. You confirmed that address with a code, so signing in with Google now opens that same wallet.',
  email: 'You already have a wallet here, made when you signed in with Google. You chose to link your email address, so signing in with it now opens the same wallet.',
  same: 'Nothing was moved or lost, and you can sign in either way.',
  home: `You can see every way to sign in to your wallet in ${BRAND.home}, under “${HOME_SIGN_INS_SECTION}”.`,
});

// Piece 6-4's words live in backup-text.ts (the passkey step shows them at sign-up too).
export { BACKUP_TEXT };

export { CHANGE_TEXT, kindName } from './change-text.ts';

/**
 * D881: what a `stop` after a banner's Remove or Cancel means. The vault sends the API's code only (vault/login.ts
 * Afterword; `contract_rejected` becomes `link_refused`):
 * - `token_invalid`: the proof wasn't this sign-in's, or the vault couldn't check it (its own failures say so too).
 * - `link_refused`: the contract's rules (apps/api/src/links.ts `precheckChange`, or the contract's own refusal, which
 *   is reverted): the sign-in already gone, the link already active or cancelled, the sign-ins changed, a nonce
 *   mismatch. Nothing changed.
 * - Refused before anything is relayed (links.ts: `rate_limited` and `rate_limiter_unavailable` at :211-213 and :304,
 *   `bad_request` at :248-250, `token_expired` from `loginTokenRefusal` at :258, `nonce_mismatch` at :259,
 *   `near_unavailable` at :103 and :267), or a relay failure that certainly didn't execute (links.ts NOT_EXECUTED at :65:
 *   `near_unavailable`, `near_rejected`, `relayer_busy`, `relayer_unconfigured`, `method_not_allowed`), or a contract
 *   refusal (panics.ts: `links_unavailable`, `link_pending`, reverted): nothing changed.
 * - Anything else (`api_unavailable` for no answer, `link_in_flight`, `relayer_unavailable`, `timeout`, …) may follow a
 *   send: the outcome is unknown.
 * `not_proved` is the window's own: the check didn't finish, so the vault got no proof and changed nothing.
 * D1059, a passkey's change: `passkey_mismatch` (the vault's: another passkey answered, nothing sent) is `not_you`;
 * `sign_in_removed` (the API's: the passkey's removal took force, refused before any relay) is `busy`; `unchecked`
 * (the vault's: the API said done but the two NEAR providers don't both show it) is `unknown`.
 */
export type ChangeFailure = 'not_you' | 'changed' | 'busy' | 'not_proved' | 'unknown';
const NOTHING_SENT: ReadonlySet<string> = new Set([
  'rate_limited',
  'rate_limiter_unavailable',
  'links_unavailable',
  'link_pending',
  'bad_request',
  'nonce_mismatch',
  'token_expired',
  'near_unavailable',
  // The check before a sign-in is added: nothing was added.
  'wallet_check_unavailable',
  'wallet_not_open',
  'google_address_needed',
  'google_wallet_unknown',
  'link_try_later',
  'near_rejected',
  'relayer_busy',
  'relayer_unconfigured',
  'method_not_allowed',
  'sign_in_removed',
]);
export function changeFailure(code: string): ChangeFailure {
  if (code === 'token_invalid' || code === 'passkey_mismatch') return 'not_you';
  if (code === 'link_refused') return 'changed';
  if (NOTHING_SENT.has(code)) return 'busy';
  return 'unknown';
}

/**
 * The words for a member's own sign-in and the wallet's first one, by kind (D961; piece 6-4, W34): "Google account",
 * "email address" or "passkey" (a passkey is only ever the wallet's first sign-in, never a member), with its article.
 * The notice carries kinds only (no address or account name).
 */
export function memberKindWords(method: string, rootProvider: string): { self: string; other: string; otherA: string } {
  const self = method === 'google' ? 'Google account' : 'email address';
  const other = rootProvider === 'google' ? 'Google account' : rootProvider === 'passkey' ? 'passkey' : 'email address';
  const article = (w: string) => (w === 'email address' ? 'an email address' : w === 'passkey' ? 'a passkey' : 'a Google account');
  return { self, other, otherA: article(other) };
}

/** The waiting email's screen when the wallet was made with a passkey: the Tech Lead's heading (D1059 answer 7). */
export const LINK_WAITING_PASSKEY_TITLE = 'A passkey is being linked to this email';

/** D341: the line the screen after a cancel on Google's sign-in screen shows. */
export const GOOGLE_CANCELLED_TEXT = 'Google sign-in was cancelled.';

/** A sign-in's kind as the window names it; a passkey (piece 6-4, W34) is never called an email address. */
export const providerName = (p: string): string => (p === 'google' ? 'Google' : p === 'passkey' ? 'passkey' : 'email');
const dateText = (ms: number): string => {
  try {
    return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return new Date(ms).toISOString();
  }
};

/** Where a verified code's token goes: the login's first slot, or an answer in the follow-up channel. */
type Sink = { kind: 'first' } | { kind: 'answer'; slot: number; as: 'link' | 'session' | 'proof' };

/** The `start` of the current step: a login's session, or a link purpose over the vault's commitment. */
type StartAs = { kind: 'session' } | { kind: 'link'; purpose: LinkPurpose; commitment: Record<string, unknown> } | { kind: 'prepared'; challengeId: string; to: string };

export function startEmailPage(deps: EmailPageDeps): EmailPage {
  const { win, env, issuer, api } = deps;
  const now = deps.now ?? (() => Date.now());
  const perfNow = deps.perfNow ?? (() => performance.now());
  const setT = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const clearT = deps.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const d: Dom = dom(win.document, SIGN_IN_WINDOW);
  let stage: EmailStage = 'address';
  let notice: string | null = null;
  let reason: Reason = 'email_cancelled';
  let waiters: ((s: EmailStage) => void)[] = [];
  const settle = (s: EmailStage) => {
    stage = s;
    const w = waiters;
    waiters = [];
    for (const f of w) f(s);
  };
  const page: EmailPage = {
    get stage() {
      return stage;
    },
    get notice() {
      return notice;
    },
    settled: () => new Promise<EmailStage>((resolve) => waiters.push(resolve)),
  };

  const fatal = (title: string, message: string, code: string) => {
    notice = code;
    d.show(errorView(d, title, message, code));
    settle('error');
  };

  if (isFramed(win)) {
    fatal('Sign-in stopped', `The ${BRAND.product} sign-in window can’t run inside another page.`, 'config_mismatch');
    return page;
  }
  const m = FRAGMENT_RE.exec(win.location.hash);
  const relayId = m?.[1] ?? null;
  const read = relayId ? readEmailContext(win.sessionStorage, relayId, now()) : null;
  if (!relayId || !read) {
    fatal('Sign-in stopped', 'This sign-in has expired or was already used. Start again from the app.', 'login_timeout');
    return page;
  }
  // D967 (extended 2026-12-04): the app's own name as every screen here shows it, `''` if it isn't shown (a wallet
  // address's shape): "Unnamed app" in the "Signing in to … at" line, "this app" in a sentence (D970).
  const ctx: EmailContext = { ...read.context, appName: shownAppName(read.context.appName) };
  /** The slot this window's sign-in answers: the login's, or (after a change to the other sign-in) its own leg's. */
  let rid: string = relayId;
  const createdAt = read.createdAt;
  /** The vault ends its pending login 5 min after hana_login; this page stops by then too (EMAIL_STEP_LIMIT_MS). */
  const deadlineAt = createdAt + EMAIL_STEP_LIMIT_MS;
  const commitment: SessionCommitment = {
    scopeId: ctx.scopeId,
    sessionPublicKey: ctx.sessionPublicKey,
    expiresAtMs: ctx.expiresAtMs,
    keyIndex: ctx.keyIndex,
    maxUses: ctx.maxUses,
    salt: ctx.salt,
  };
  let address = ctx.emailHint ?? '';
  let resendTimer: unknown = null;
  let deadlineTimer: unknown = null;
  /** Where the next verified token goes, and which `start` the address screen makes. */
  let sink: Sink = { kind: 'first' };
  let startAs: StartAs = ctx.proof ? { kind: 'link', purpose: ctx.proof.purpose, commitment: ctx.proof.commitment } : { kind: 'session' };
  /**
   * D881: the masked address (a…@domain) of the case-A code this window sent after "Link and continue", as its screen
   * showed it: the fresh banner that follows names the wallet by it. Memory only.
   */
  let codeLinkTo: string | null = null;
  /** Off the case-A code path (an email login instead): the code's address no longer names anything. */
  const leavePrepared = (): void => {
    startAs = { kind: 'session' };
    codeLinkTo = null;
  };
  /** Follow-up mode's keys, in memory only (taken from the login entry). */
  let follow: { relayKey: Uint8Array; followKey: Uint8Array } | null = null;
  /**
   * Instant sign-in: what the vault said of the wallet while its key is on its way (shortened lines only), shown in
   * place of the plain wait; null for the plain wait. `announced`: the polite live region has spoken once.
   */
  let early: { kind: 'found'; lines: EarlyLine[]; confirmed: boolean } | { kind: 'new' } | null = null;
  /** Instant sign-in: a notice read one slot ahead past an empty slot (pastEmptySlot), kept for its turn. */
  const readAhead = new Map<number, NonNullable<Awaited<ReturnType<AuthApi['readRelay']>>>>();
  let earlyAnnounced = false;
  /**
   * Piece 6-4: the method chosen on the offer shown at `leave`, before the vault's `done` brought its proofs (memory
   * only). While it is set, the wait for that word stays on the offer with "Adding your backup…" (D1090).
   */
  let backupChoice: 'google' | 'email' | null = null;
  /**
   * D341: the login's keys after a cancel on Google's screen, taken from the entry the callback parked (in memory
   * only), until the user picks a way on; `closeValue` is `{error: google_cancelled}` for the slot, encrypted in
   * advance so `pagehide` can send it at once; `leaving` once this page navigates on by itself.
   */
  let held: TakenLogin | null = null;
  let closeValue: RelayCiphertext | null = null;
  let leaving = false;
  /** The login's keys for a write or the next entry: the held ones (D341), else the stored entry (single use). */
  const takeKeys = (): TakenLogin | null => {
    const h = held;
    held = null;
    return h ?? takeLogin(win.sessionStorage, rid, now());
  };
  const dropHeld = () => {
    if (held) zeroTaken(held);
    held = null;
  };
  // pk_test_ timings: the stage the page is in since `phaseAt` (it starts loading at this page's time 0).
  const spent: Record<EmailStepStage, number> = { emailLoad: 0, emailEntry: 0, emailStart: 0, emailCode: 0, emailVerify: 0 };
  let phase: EmailStepStage | null = 'emailLoad';
  let phaseAt = 0;
  const enter = (next: EmailStepStage | null) => {
    const t = perfNow();
    if (phase) spent[phase] += Math.max(0, t - phaseAt);
    phase = next;
    phaseAt = t;
  };

  const remember = (patch: Partial<EmailContext>) => {
    Object.assign(ctx, patch);
    try {
      storeEmailContext(win.sessionStorage, rid, ctx, now(), createdAt);
    } catch {
      // The step goes on in memory; only a reload would lose it.
    }
  };
  // The partner's hint stays in memory only from here on (a reload shows an empty field).
  if (ctx.emailHint !== null) remember({ emailHint: null });

  /**
   * Ends the step where the user can't go on: the vault hears `reason` now (if the relay key is still here), the page
   * shows why and stays open. Best effort: a failed write only means the vault times out as before.
   */
  async function abandon(why: Reason | null, title: string, text: string, code: string): Promise<void> {
    clearT(resendTimer);
    clearT(deadlineTimer);
    if (sink.kind === 'answer' && why) {
      fatal(title, text, code);
      await answer(sink.slot, { error: why });
      return;
    }
    if (!why) dropHeld();
    const taken = why ? takeKeys() : null;
    dropEmailContext(win.sessionStorage, rid);
    fatal(title, text, code);
    if (!taken) return;
    try {
      await api.writeRelay(rid, await encryptRelayPayload(taken.relayKey, rid, { error: why as string }));
    } catch {
      // The vault ends at its own deadline.
    } finally {
      zeroTaken(taken);
    }
  }

  const pastDeadline = (): boolean => {
    if (now() < (follow ? createdAt + FOLLOW_LIMIT_MS : deadlineAt)) return false;
    void abandon(null, 'Sign-in stopped', 'This sign-in took too long. Close this window and start again from the app.', 'login_timeout');
    return true;
  };

  /** Who is asking: "Signing in to {App} at {address}"; the backup offer after a passkey sign-in: "Your wallet in" (D1084). */
  const header = (lead: string = 'Signing in to ') => askerBox(d, [lead, d.h('strong', {}, appTitle(ctx.appName))], ctx.parentOrigin, ctx.frame, askerTile(d, env, ctx.logoUrl, ctx.appName));
  /**
   * D912: who is asking, then the shared-wallet line, on the screens that sign in to this app's wallet (the address,
   * the code, the busy screens between them, the chooser again and the way to Google); none when the app is alone, or
   * in export mode. The follow-up screens keep the header alone: they may be about another wallet or a link.
   */
  const signInHeader = (): HTMLElement[] => {
    const shared = ctx.exportMode ? null : sharedWalletLine(d, ctx.otherApps, ctx.otherAppsUnknown);
    return shared ? [header(), shared] : [header()];
  };
  /** A notice; `retry` (a transient failure) adds "Try again", which repeats the request that failed. */
  const message = (text: string | null, id: string, retry?: () => void) => {
    if (!text) return null;
    if (!retry) return alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id } }, text);
    const again = d.h('button', { class: 'link', attrs: { type: 'button', id: 'email-retry' } }, 'Try again');
    again.addEventListener('click', () => {
      again.setAttribute('disabled', '');
      retry();
    });
    return alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id } }, text, ' ', again);
  };
  const cancelButton = () => {
    const b = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'email-cancel' } }, 'Cancel');
    b.addEventListener('click', () => void cancel());
    return b;
  };

  /**
   * Tells the vault where the user is (a progress signal only; the vault checks the sender): the code was sent, the
   * window navigates to Google, or it closes itself after relaying (D347: the vault's close watch tells these from a
   * user's close). The export window's step has no vault to tell.
   */
  const signals = vaultSignals(
    win,
    () => {
      const opener = win.opener;
      if (!opener || ctx.exportMode) return [];
      return [ctx.opener === 'partner' && ctx.vaultFrame ? childFrame(opener, ctx.vaultFrame) : opener];
    },
    env.vaultOrigin,
    { timers: { setTimeout: setT, clearTimeout: clearT } },
  );
  // Piece 6-4: a sign-up's backup is no email sign-in: the vault, told `passkey` already, hears nothing of its code.
  const tellVault = (): void => {
    if (!ctx.signup) signals.post('email_code');
  };
  /**
   * D400: `google` or `relayed`, then the navigation or the close once the vault acked (or after SIGNAL_ACK_WAIT_MS):
   * Chromium drops a signal's source when the page navigates in the same task.
   */
  const tellVaultThen = (progress: 'google' | 'relayed' | 'left', go: () => void): void => void signals.postThenLeave(progress, go);

  // ---- screens ----

  /**
   * A form field on the design system's pattern (D765): the label above (6 px gap), the input, a hint below that an
   * error replaces in place (the same line, so nothing under it moves while a pointer is on its way to a button). The
   * check runs when the field loses focus, never on each keystroke; the submit makes its own check as before.
   */
  function field(id: string, label: string, input: HTMLInputElement, hint: string, check: (value: string) => string | null): HTMLElement {
    const error = d.h('span', { class: 'jp-error', attrs: { id: `${id}-error` } });
    const wrap = d.h('div', { class: 'jp-field' }, d.h('label', { class: 'jp-label', attrs: { for: id } }, label), input, d.h('span', { class: 'jp-hint', attrs: { id: `${id}-hint` } }, hint), error);
    input.classList.add('jp-input');
    input.setAttribute('aria-describedby', `${id}-hint ${id}-error`);
    input.addEventListener('blur', () => {
      const value = input.value.trim();
      const problem = value ? check(value) : null;
      error.textContent = problem ?? '';
      wrap.classList.toggle('is-invalid', problem !== null);
      if (problem) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    });
    return wrap;
  }

  function addressTitle(): string {
    // Piece 6-4: a passkey wallet's backup keeps its heading (W12) through the email step.
    if (startAs.kind === 'link' && startAs.purpose === 'link_new' && ctx.backup?.provider === 'email') return BACKUP_TEXT.heading;
    // Piece 6-4 (D1038): and so does the backup chosen at sign-up.
    if (startAs.kind === 'link' && startAs.purpose === 'signup_backup') return BACKUP_TEXT.heading;
    if (startAs.kind === 'link' && startAs.purpose === 'link_new') return 'Add an email sign-in';
    if (startAs.kind === 'link') return 'Confirm it’s you';
    return 'Sign in with email';
  }

  function showAddress(problem: string | null = null, retry?: () => void): void {
    clearT(resendTimer);
    enter('emailEntry');
    const input = d.h('input', {
      attrs: { type: 'email', id: 'email-address', name: 'email', autocomplete: 'email', inputmode: 'email', autocapitalize: 'none', spellcheck: 'false', required: '', maxlength: '254' },
    });
    input.value = address;
    const send = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'submit', id: 'email-send' } }, 'Send code');
    const form = d.h(
      'form',
      { class: 'email-form', attrs: { novalidate: '' } },
      field('email-address', 'Email address', input, 'We’ll email you a 6-digit code.', (v) => (validAddress(v) ? null : TEXT.invalidEmail)),
      message(problem, 'email-notice', retry),
      d.h('div', { class: 'actions' }, cancelButton(), send),
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      address = input.value.trim();
      void sendCode();
    });
    const explain =
      startAs.kind === 'link' && startAs.purpose === 'link_account'
        ? d.h('p', {}, 'Enter the email that opens this wallet, to allow the new sign-in method.')
        : startAs.kind === 'link' && startAs.purpose === 'link_new'
          ? d.h('p', {}, 'Enter the email you want to add. It can open this wallet after a waiting period.')
          : null;
    d.show(d.h('section', { class: 'panel email-step' }, d.h('h1', {}, addressTitle()), ...signInHeader(), explain, form));
    try {
      input.focus();
    } catch {
      // Not focusable in this document: nothing to do.
    }
    settle('address');
  }

  /**
   * `retry` (a transient failure): "Try again" repeats `verify` with what the code field holds when it is clicked, or
   * the `resend`, enabled only once the resend wait is over (as the Resend button). `code`: the code the user typed,
   * kept in the field after a failure that wasn't about the code.
   */
  function showCode(resendAfterMs: number, problem: string | null = null, retry?: 'verify' | 'resend', code?: string): void {
    enter('emailCode');
    const input = d.h('input', {
      attrs: { type: 'text', id: 'email-code', name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9]{6}', maxlength: '6', required: '' },
    });
    if (code) input.value = code;
    input.classList.add('code-input');
    const go = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'submit', id: 'email-verify' } }, 'Continue');
    const resend = d.h('button', { class: 'link', attrs: { type: 'button', id: 'email-resend', disabled: '' } }, 'Resend code');
    const other = d.h('button', { class: 'link', attrs: { type: 'button', id: 'email-other' } }, 'Use a different email');
    resend.addEventListener('click', () => void resendCode());
    other.addEventListener('click', () => {
      remember({ challengeId: null });
      reason = 'email_cancelled';
      // A prepared case-A code can't go to another address: "a different email" is an email login.
      if (startAs.kind === 'prepared') {
        leavePrepared();
        startAs = { kind: 'session' };
        if (sink.kind === 'answer') sink = { ...sink, as: 'session' };
        address = '';
      }
      showAddress();
    });
    const to = startAs.kind === 'prepared' ? startAs.to : address;
    const submitCode = () => {
      const typed = input.value.replace(/\s+/gu, '');
      if (!CODE_RE.test(typed)) {
        showCode(resendAfterMs, TEXT.invalidCode);
        return;
      }
      void verifyCode(typed, resendAfterMs);
    };
    const form = d.h(
      'form',
      { class: 'email-form', attrs: { novalidate: '' } },
      d.h('p', {}, 'We sent a 6-digit code to ', d.h('strong', {}, to), `. Type it here, in this ${BRAND.product} window only.`),
      field('email-code', 'Code', input, 'Find it in the mail we just sent.', (v) => (CODE_RE.test(v.replace(/\s+/gu, '')) ? null : TEXT.invalidCode)),
      message(problem, 'email-notice', retry === 'verify' ? submitCode : retry === 'resend' ? () => void resendCode() : undefined),
      d.h('div', { class: 'actions' }, cancelButton(), go),
      // Another address is an email sign-in: not where the app has none.
      startAs.kind === 'prepared' && !emailOffered ? d.h('p', { class: 'muted links' }, resend) : d.h('p', { class: 'muted links' }, resend, ' · ', other),
    );
    const retryResend = retry === 'resend' ? form.querySelector('#email-retry') : null;
    retryResend?.setAttribute('disabled', '');
    clearT(resendTimer);
    resendTimer = setT(
      () => {
        resend.removeAttribute('disabled');
        retryResend?.removeAttribute('disabled');
      },
      Math.min(RESEND_WAIT_MAX_MS, Math.max(0, resendAfterMs - now())),
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      submitCode();
    });
    d.show(d.h('section', { class: 'panel email-step' }, d.h('h1', {}, 'Check your email'), ...signInHeader(), form));
    try {
      input.focus();
    } catch {
      // Not focusable in this document: nothing to do.
    }
    settle('code');
  }

  /** `ownWallet`: false for a follow-up's change (a banner's Remove or Cancel), which shows who is asking alone (D912). */
  function busy(title: string, text: string, s: EmailStage, ownWallet = true): void {
    enter(s === 'sending' ? 'emailStart' : s === 'verifying' ? 'emailVerify' : null);
    d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, title), ...(ownWallet ? signInHeader() : [header()]), d.h('p', { class: 'muted' }, text)));
    stage = s;
  }

  // ---- steps ----

  /**
   * An issuer error as what this page shows: a notice for the screen the user is on (`transient`: the service couldn't
   * answer, so the notice offers "Try again"), or a fatal end. A limit is never transient: retrying it can't help.
   */
  function issuerProblem(err: unknown): { notice: string; text: string; transient: boolean } | 'unavailable' {
    if (!(err instanceof ApiError)) return { notice: 'api_unavailable', text: TEXT.unreachable, transient: true };
    if (err.status === 429) {
      const limit = err.code === 'resend_limit';
      return { notice: limit ? 'resend_limit' : 'rate_limited', text: limit ? TEXT.resendLimit : TEXT.rateLimited, transient: false };
    }
    if (UNAVAILABLE.has(err.code)) return 'unavailable';
    if (err.status >= 500) return { notice: 'api_unavailable', text: TEXT.unreachable, transient: true };
    return { notice: err.code, text: TEXT.failed(err.code), transient: false };
  }

  /** The app offers Google beside email. Without it no sentence here may send the person to Google. */
  const googleOffered = ctx.methods.includes('google');
  /** The app offers email sign-in. Without it no screen here may offer it, or go to the address step for it. */
  const emailOffered = ctx.methods.includes('email');

  /** An app without Google, and an address whose wallet Google opened: the app hears that, not "email is off". */
  const otherWallet = () => void abandon('email_other_wallet', 'Sign-in stopped', ONE_WALLET_TEXT.notOffered, 'login_method_unavailable');

  /** A "Link and continue" code that can't be used any more, in an app without email sign-in: nothing else to offer. */
  const codeOver = (): boolean => {
    if (startAs.kind !== 'prepared' || emailOffered) return false;
    void abandon(reason, 'Sign-in stopped', 'This code expired or can’t be used any more. Start again from the app.', 'challenge_expired');
    return true;
  };

  const unavailable = (err: unknown) => {
    // Piece 6-4: on the sign-up backup's step the sign-up goes on: the address screen says why (its code), and its
    // Cancel skips the backup.
    if (ctx.signup && startAs.kind === 'link' && startAs.purpose === 'signup_backup') {
      notice = err instanceof ApiError ? err.code : 'login_method_unavailable';
      return showAddress(TEXT.failed(notice));
    }
    void abandon('email_unavailable', 'Email sign-in unavailable', googleOffered ? 'Email sign-in isn’t available for this app right now. Close this window and try another way to sign in.' : 'Email sign-in isn’t available right now. Close this window and try again later.', 'login_method_unavailable');
  };

  async function sendCode(): Promise<void> {
    if (pastDeadline()) return;
    if (!validAddress(address)) {
      notice = 'invalid_email';
      showAddress(TEXT.invalidEmail);
      return;
    }
    busy(addressTitle(), 'Sending a code…', 'sending');
    try {
      const ticket = deviceTicketFor(deps.tickets, address, now());
      // D866: a staff unlock this browser's support page pressed rides along while it lasts.
      const unlock = liveUnlockToken(deps.tickets, now());
      const extra: [string] | [] = unlock ? [unlock] : [];
      const c = startAs.kind === 'link' ? await issuer.startLink(ctx.pk, address, startAs.purpose, startAs.commitment, ticket, ...extra) : await issuer.start(ctx.pk, address, commitment, ticket, ...extra);
      remember({ challengeId: c.challengeId });
      notice = null;
      reason = 'email_cancelled';
      if (sink.kind === 'first') tellVault();
      showCode(c.resendAfterMs);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_email') {
        notice = 'invalid_email';
        showAddress(TEXT.invalidEmail);
        return;
      }
      if (err instanceof ApiError && err.code === 'email_domain_not_allowed') {
        notice = 'email_domain_not_allowed';
        showAddress(TEXT.domain);
        return;
      }
      const p = issuerProblem(err);
      if (p === 'unavailable') return unavailable(err);
      notice = p.notice;
      if (p.notice === 'rate_limited') reason = 'email_rate_limited';
      showAddress(p.notice === 'api_unavailable' ? TEXT.unreachableStart : p.text, p.transient ? () => void sendCode() : undefined);
    }
  }

  async function resendCode(): Promise<void> {
    const challengeId = ctx.challengeId;
    if (!challengeId) return showAddress();
    if (pastDeadline()) return;
    busy('Check your email', 'Sending a new code…', 'sending');
    try {
      const c = await issuer.resend(challengeId);
      remember({ challengeId: c.challengeId });
      notice = null;
      reason = 'email_cancelled';
      showCode(c.resendAfterMs, 'A new code is on its way. The old one no longer works.');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'challenge_expired') {
        notice = 'challenge_expired';
        reason = 'email_challenge_expired';
        remember({ challengeId: null });
        if (codeOver()) return;
        if (startAs.kind === 'prepared') leavePrepared();
        showAddress(TEXT.expired);
        return;
      }
      const after = err instanceof ApiError && err.status === 429 && err.code === 'rate_limited' ? issuerDetail(err, 'resendAfterMs') : null;
      if (after !== null) {
        notice = 'resend_wait';
        showCode(after, TEXT.resendWait);
        return;
      }
      const p = issuerProblem(err);
      if (p === 'unavailable') return unavailable(err);
      notice = p.notice;
      if (p.notice === 'rate_limited') reason = 'email_rate_limited';
      showCode(now() + RESEND_WAIT_MAX_MS, p.text, p.transient ? 'resend' : undefined);
    }
  }

  async function verifyCode(code: string, resendAfterMs: number): Promise<void> {
    const challengeId = ctx.challengeId;
    if (!challengeId) return showAddress();
    if (pastDeadline()) return;
    busy('Check your email', 'Checking the code…', 'verifying');
    let verified: Verified;
    try {
      verified = await issuer.verify(challengeId, code);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'code_invalid') {
        // The issuer's body is `{error, code, data: {attemptsLeft}}`.
        const left = issuerDetail(err, 'attemptsLeft');
        notice = 'code_invalid';
        reason = 'email_code_invalid';
        if (left === 0) {
          remember({ challengeId: null });
          if (codeOver()) return;
          if (startAs.kind === 'prepared') leavePrepared();
          showAddress('That code is wrong, and this attempt has no tries left. Send a new code.');
          return;
        }
        showCode(resendAfterMs, left === null ? 'That code is wrong. Check the mail and try again.' : `That code is wrong. ${left} ${left === 1 ? 'try' : 'tries'} left.`);
        return;
      }
      if (err instanceof ApiError && err.code === 'challenge_expired') {
        notice = 'challenge_expired';
        reason = 'email_challenge_expired';
        remember({ challengeId: null });
        if (codeOver()) return;
        if (startAs.kind === 'prepared') leavePrepared();
        showAddress(TEXT.expired);
        return;
      }
      if (err instanceof ApiError && (err.code === 'link_refused' || err.code === 'links_unavailable')) {
        // Case A's code was right but the chain moved on (D133): only the email login remains.
        notice = err.code;
        remember({ challengeId: null });
        if (!emailOffered && sink.kind === 'answer') return showHomeOnly(sink.slot);
        startAs = { kind: 'session' };
        if (sink.kind === 'answer') sink = { ...sink, as: 'session' };
        address = '';
        showAddress('These sign-in methods can’t be linked now. Sign in with your email instead.');
        return;
      }
      if (err instanceof ApiError && err.code === 'link_pending') {
        // This address waits to join a wallet: another address, or Cancel (which tells the app no more than a cancel).
        remember({ challengeId: null });
        reason = 'email_cancelled';
        if (codeOver()) return;
        if (startAs.kind === 'prepared') leavePrepared();
        notice = 'link_pending';
        showAddress(LINK_PENDING_TEXT);
        return;
      }
      const p = issuerProblem(err);
      if (p === 'unavailable') return unavailable(err);
      notice = p.notice;
      if (p.notice === 'rate_limited') reason = 'email_rate_limited';
      showCode(resendAfterMs, p.text, p.transient ? 'verify' : undefined, code);
      return;
    }
    // A prepared code's address is Google's (masked here): no device ticket is kept for it.
    if (verified.deviceTicket && startAs.kind !== 'prepared') saveDeviceTicket(deps.tickets, address, verified.deviceTicket, now());
    // A code to this address was right: an unlock kept for it has done its job (D866).
    if (startAs.kind !== 'prepared') dropUnlockTokenFor(deps.tickets, address);
    remember({ challengeId: null });
    notice = null;
    reason = 'email_cancelled';
    if (verified.kind === 'google_wallet') {
      // Piece 6-4: an address that opens a wallet made with Google can't be the sign-up's backup: W19 on the address
      // screen (another address, or Cancel to skip the backup); the sign-up goes on.
      // An address being added to a wallet: the same words, and the same two ways on.
      if (startAs.kind === 'link' && (startAs.purpose === 'link_new' || (ctx.signup && startAs.purpose === 'signup_backup'))) {
        notice = 'has_wallet';
        return showAddress(BACKUP_TEXT.taken('email'));
      }
      if (sink.kind === 'answer' || ctx.exportMode || startAs.kind !== 'session') {
        if (!googleOffered) return otherWallet();
        // Only a login's first step continues to Google; elsewhere this address opens no wallet of its own.
        return void abandon('email_unavailable', 'Sign in with Google', 'This email belongs to a wallet you created with Google. Sign in with Google instead.', 'login_method_unavailable');
      }
      // D1061: the passkey wallet's own sentence only in a build with passkeys (elsewhere no such wallet opens here).
      return showGoogleWallet(verified.link ?? null, false, verified.passkeyRoot === true && !!env.passkey);
    }
    // Piece 6-4 (D1038): the sign-up's backup: the passkey step sends it with the sign-up's registering answer.
    if (startAs.kind === 'link' && startAs.purpose === 'signup_backup') return signupResume(verified.idToken);
    // D438: a session token's sealed address rides beside it to the vault (which can't open it either).
    const sealed = verified.sealedEmail && !ctx.exportMode ? { sealedEmail: verified.sealedEmail } : {};
    if (sink.kind === 'answer') {
      await answer(sink.slot, { idToken: verified.idToken, as: sink.as, ...(sink.as === 'session' ? sealed : {}) });
      return;
    }
    await relay({ idToken: verified.idToken, ...sealed });
  }

  /**
   * Case B: the address belongs to a wallet created with Google here. With the issuer's ticket: "Link and continue"
   * (this email joins that wallet, D139) or "Sign in with Google"; without it: "Continue with Google".
   */
  function showGoogleWallet(link: { linkTicket: string; emailSub: string } | null, cancelled = false, passkeyRoot = false): void {
    enter(null);
    if (!googleOffered) return otherWallet();
    const clientId = ctx.clientId;
    if (!clientId) {
      void abandon('email_unavailable', 'Sign in with Google', 'This email already opens a wallet you created with Google, and this app doesn’t offer Google sign-in here.', 'login_method_unavailable');
      return;
    }
    const toGoogle = (withLink: boolean) => {
      // The login's own Google request, as /login makes it (G-L3: google-match needs the access token in case B, so
      // token_first asks for it first here too).
      const follows = held ? !!held.followKey : peekLogin(win.sessionStorage, rid, now())?.follows === true;
      const google = loginGoogleRequest({
        flow: deps.googleEmailFlow ?? GOOGLE_EMAIL_FLOW,
        clientId,
        authOrigin: env.authOrigin,
        nonce: ctx.nonce,
        state: rid,
        follow: follows && !ctx.exportMode,
        task: !!ctx.proof,
        forceReauth: false,
      });
      // token_first: an attempt under a fresh `state` that answers this login's slot, and whose cancel comes back to
      // these choices (D341); the link, when picked, rides in its entry (D139).
      if (google.tokenFirst) {
        restartGoogle({ back: 'case_b', offer: link, caseB: withLink ? link : null, passkeyRoot });
        return;
      }
      // The relay key entry stays for /login/callback; with the link, the ticket and the `sub` ride in it (D139).
      if (withLink && link) {
        const taken = takeLogin(win.sessionStorage, rid, now());
        if (!taken) {
          fatal('Sign-in stopped', 'This sign-in has expired or was already used. Start again from the app.', 'login_timeout');
          return;
        }
        try {
          storeLoginEntry(win.sessionStorage, rid, taken.relayKey, now(), taken.timings ?? undefined, {
            ...(taken.followKey ? { followKey: taken.followKey } : {}),
            ...(taken.clientId ? { clientId: taken.clientId } : {}),
            caseB: link,
          });
        } catch {
          fatal('Sign-in stopped', STORAGE_BLOCKED, 'storage_unavailable');
          return;
        } finally {
          zeroTaken(taken);
        }
      }
      clearT(deadlineTimer);
      tellVaultThen('google', () => win.location.assign(google.url));
    };
    const buttons: HTMLElement[] = [];
    if (link) {
      const go = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'email-link-google' } }, 'Link and continue');
      const plain = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'email-google' } }, 'Sign in with Google');
      go.addEventListener('click', () => {
        go.setAttribute('disabled', '');
        plain.setAttribute('disabled', '');
        toGoogle(true);
      });
      plain.addEventListener('click', () => {
        go.setAttribute('disabled', '');
        plain.setAttribute('disabled', '');
        toGoogle(false);
      });
      buttons.push(go, plain);
    } else {
      const go = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'email-google' } }, 'Continue with Google');
      go.addEventListener('click', () => {
        go.setAttribute('disabled', '');
        toGoogle(false);
      });
      buttons.push(go);
    }
    d.show(
      d.h(
        'section',
        { class: 'panel' },
        d.h('h1', {}, 'Sign in with Google'),
        header(),
        cancelled ? alert(d, 'info', { class: 'note', attrs: { role: 'status', id: 'google-cancelled' } }, GOOGLE_CANCELLED_TEXT) : null,
        // Never beside "Link and continue": the passkey wallet's line only when no link is offered.
        d.h('p', {}, passkeyRoot && !link ? PASSKEY_GOOGLE_WALLET_TEXT : GOOGLE_WALLET_TEXT),
        link
          ? d.h(
              'p',
              { class: 'muted', attrs: { id: 'email-link-explain' } },
              LINK_DELAY_TEXT,
            )
          : null,
        link ? d.h('div', { class: 'actions stack' }, ...buttons, cancelButton()) : d.h('div', { class: 'actions' }, cancelButton(), ...buttons),
      ),
    );
    notice = cancelled ? 'google_cancelled' : 'google_wallet';
    settle('google_wallet');
  }

  /**
   * D341: Google again after a cancel (or case B's Google step under token_first): a fresh attempt under a new OAuth
   * `state`, its entry naming this login's slot, with the login's nonce; a cancel on Google's screen comes back to
   * `back`. With the held keys' `loginHint` (D273's interactive retry was what got cancelled, so slot 1 already holds
   * that account's access token) it is that retry again: the openid ID token of that account; otherwise token_first's
   * first request, with the account chooser.
   */
  function restartGoogle(o: { back: 'chooser' | 'case_b'; offer?: { linkTicket: string; emailSub: string } | null; caseB?: { linkTicket: string; emailSub: string } | null; passkeyRoot?: boolean }): void {
    // Past the login's limit the vault has stopped waiting: no new attempt (the page says the sign-in took too long).
    if (pastDeadline()) return;
    const clientId = ctx.clientId;
    const taken = takeKeys();
    if (!taken || !clientId) {
      if (taken) zeroTaken(taken);
      fatal('Sign-in stopped', 'This sign-in has expired or was already used. Start again from the app.', 'login_timeout');
      return;
    }
    const state = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
    const hint = taken.loginHint ?? null;
    try {
      storeLoginEntry(win.sessionStorage, state, taken.relayKey, now(), taken.timings ?? undefined, {
        ...(taken.followKey ? { followKey: taken.followKey } : {}),
        clientId,
        tokenFirst: true,
        nonce: ctx.nonce,
        slot: rid,
        back: o.back,
        ...(o.offer ? { offer: o.offer } : {}),
        ...(o.passkeyRoot ? { passkeyRoot: true } : {}),
        ...(o.caseB ? { caseB: o.caseB } : {}),
        ...(taken.record ? { record: true } : {}),
        ...(hint ? { leg: 'id' as const, loginHint: hint, interactive: true } : {}),
      });
    } catch {
      fatal('Sign-in stopped', STORAGE_BLOCKED, 'storage_unavailable');
      // The vault waits on the slot: it hears why (G-L2).
      void encryptRelayPayload(taken.relayKey, rid, { error: 'storage_unavailable' })
        .then((v) => api.writeRelay(rid, v))
        .catch(() => undefined)
        .finally(() => zeroTaken(taken));
      return;
    }
    zeroTaken(taken);
    const url = hint
      ? googleAuthUrl({ clientId, authOrigin: env.authOrigin, nonce: ctx.nonce, state, forceReauth: false, loginHint: hint, silent: false })
      : googleTokenFirstUrl({ clientId, authOrigin: env.authOrigin, state });
    leaving = true;
    clearT(deadlineTimer);
    d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Signing in'), ...signInHeader(), d.h('p', { class: 'muted' }, 'Continuing to Google…')));
    tellVaultThen('google', () => win.location.assign(url));
  }

  /** D341: Hana's method chooser again, after the user cancelled Google's screen (the held keys wait for the choice). */
  function showChooser(cancelled = true): void {
    enter(null);
    const buttons: HTMLElement[] = [];
    const disable = () => {
      for (const b of buttons) b.setAttribute('disabled', '');
    };
    if (ctx.methods.includes('google') && ctx.clientId) {
      const google = d.h('button', { class: 'jp-provider primary', attrs: { type: 'button', id: 'continue-google' } }, icon(d, 'google'), 'Continue with Google', icon(d, 'chev-r', 'chev'));
      google.addEventListener('click', () => {
        disable();
        restartGoogle({ back: 'chooser' });
      });
      buttons.push(google);
    }
    // D348: email only when the partner didn't restrict the login to Google (`hana.login({method: 'google'})`).
    if (ctx.methods.includes('email') && ctx.method !== 'google') {
      const email = d.h('button', { class: 'jp-provider', attrs: { type: 'button', id: 'continue-email' } }, icon(d, 'mail'), 'Continue with email', icon(d, 'chev-r', 'chev'));
      email.addEventListener('click', () => {
        disable();
        chooseEmail();
      });
      buttons.push(email);
    }
    d.show(
      d.h(
        'section',
        { class: 'panel' },
        d.h('h1', {}, 'Sign in'),
        ...signInHeader(),
        cancelled ? alert(d, 'info', { class: 'note', attrs: { role: 'status', id: 'google-cancelled' } }, GOOGLE_CANCELLED_TEXT) : null,
        d.h('div', { class: 'providers' }, ...buttons),
      ),
    );
    notice = cancelled ? 'google_cancelled' : null;
    settle('choosing');
  }

  /** D341: the chooser's email: the login's entry back under its slot (as /login stores it), then the email step here. */
  function chooseEmail(): void {
    if (pastDeadline()) return;
    const taken = takeKeys();
    if (!taken) {
      fatal('Sign-in stopped', 'This sign-in has expired or was already used. Start again from the app.', 'login_timeout');
      return;
    }
    try {
      storeLoginEntry(win.sessionStorage, rid, taken.relayKey, now(), taken.timings ?? undefined, {
        ...(taken.followKey ? { followKey: taken.followKey } : {}),
        ...(taken.clientId ? { clientId: taken.clientId } : {}),
        tokenFirst: true,
        nonce: ctx.nonce,
        ...(taken.record ? { record: true } : {}),
        // Slot 1 already holds this account's access token (D273's retry was cancelled): case B's Google step is that
        // retry again.
        ...(taken.loginHint ? { loginHint: taken.loginHint } : {}),
      });
    } catch {
      fatal('Sign-in stopped', STORAGE_BLOCKED, 'storage_unavailable');
      return;
    } finally {
      zeroTaken(taken);
    }
    showAddress();
  }

  /** The held keys wait for a choice: a closed window tells the vault at once, and the login's own limit still counts. */
  function armHeld(relayKey: Uint8Array): void {
    const slot = rid;
    leaving = false;
    closeValue = null;
    win.addEventListener('pagehide', onPageHide);
    void encryptRelayPayload(relayKey, slot, { error: GOOGLE_CANCELLED_RELAY_ERROR }).then(
      (v) => {
        if (rid === slot) closeValue = v;
      },
      () => undefined,
    );
    clearT(deadlineTimer);
    deadlineTimer = setT(() => {
      if (stage !== 'done' && stage !== 'error' && stage !== 'relaying' && !follow) pastDeadline();
    }, Math.max(0, deadlineAt - now()));
  }

  /** D341: the window closed on the screen after a cancel: the vault hears it at once (`login_cancelled`). */
  function onPageHide(): void {
    win.removeEventListener('pagehide', onPageHide);
    const value = closeValue;
    closeValue = null;
    if (leaving || !held || !value) return;
    dropHeld();
    dropEmailContext(win.sessionStorage, rid);
    // keepalive (api.ts): the write outlives the closing window.
    void api.writeRelay(rid, value).catch(() => undefined);
  }

  /** Encrypts `payload` under the login's relay key (taken now, single use) and writes it to the first slot. */
  async function relay(payload: RelayPayload): Promise<void> {
    clearT(resendTimer);
    clearT(deadlineTimer);
    busy('Signing in', 'Finishing sign-in…', 'relaying');
    const taken = takeKeys();
    if (!taken) {
      dropEmailContext(win.sessionStorage, rid);
      fatal('Sign-in stopped', 'This sign-in has expired or was already used. Start again from the app.', 'login_timeout');
      return;
    }
    const { relayKey } = taken;
    // D994: never more timings than the relay format takes (an entry parked by a callback page of this or an earlier
    // build may hold the first Google leg's two): a measurement is dropped, never the sign-in.
    let body: RelayPayload | null = taken.timings && 'idToken' in payload ? { ...payload, timings: fitRelayTimings({ ...taken.timings, ...spent }) } : payload;
    try {
      const value = await encryptRelayPayload(relayKey, rid, body);
      body = null;
      await api.writeRelay(rid, value);
    } catch (err) {
      const used = err instanceof ApiError && err.code === 'relay_used';
      dropEmailContext(win.sessionStorage, rid);
      zeroTaken(taken);
      fatal(
        'Sign-in couldn’t finish',
        used ? 'This sign-in was already completed. Close this window.' : `${BRAND.company} couldn’t be reached to finish the sign-in. Close this window and try again from the app.`,
        err instanceof ApiError ? err.code : 'api_unavailable',
      );
      return;
    } finally {
      body = null;
    }
    if (taken.followKey && !ctx.exportMode && 'idToken' in payload) {
      // Follow-up mode, in place: the vault's next notice (its last word, or a screen).
      follow = { relayKey, followKey: taken.followKey };
      void readNotice(2);
      return;
    }
    dropEmailContext(win.sessionStorage, rid);
    zeroTaken(taken);
    d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'idToken' in payload ? 'Signed in' : 'Sign-in cancelled'), d.h('p', { class: 'muted' }, 'You can close this window.')));
    settle('done');
    tellVaultThen('relayed', () => win.close());
  }

  /** Cancel: the vault hears why (D245), and the window closes. */
  async function cancel(): Promise<void> {
    // Piece 6-4: Cancel on the sign-up backup's email step skips the backup, not the sign-up.
    if (ctx.signup && startAs.kind === 'link' && startAs.purpose === 'signup_backup') return signupResume(null);
    if (sink.kind === 'answer') {
      await answer(sink.slot, { error: reason });
      return;
    }
    await relay({ error: reason });
  }

  // ---- follow-up mode ----

  /** Writes the popup's answer to the notice in `slot` (into slot + 1), then reads the vault's next notice. */
  async function answer(slot: number, payload: RelayPayload): Promise<void> {
    const f = follow;
    if (!f) return;
    clearT(resendTimer);
    // D881: an answer to a banner's Remove or Cancel. A proof shows the change's own words while the vault works; an
    // error (the code step cancelled or failed) changes nothing, and says so once written.
    const change = actionAt(slot + 2);
    // Passkey piece 6-5b: an answer to a backup's "Keep this passkey". A proof shows the stop's own words while the
    // vault works; an error (the check didn't finish) sends nothing, and the vault's next word says so.
    const keeping = keepAt(slot + 2);
    const failed = 'error' in payload ? String(payload.error) : null;
    if (keeping && failed !== null) busy('Signing in', 'Finishing sign-in…', 'relaying');
    else if (!(change && failed !== null) && !changeBusy(slot + 2, 'relaying')) busy('Signing in', 'Finishing sign-in…', 'relaying');
    const { id } = followSlot(f.followKey, slot + 1);
    try {
      await api.writeRelay(id, await encryptRelayPayload(f.relayKey, id, payload));
    } catch (err) {
      const code = err instanceof ApiError ? err.code : 'api_unavailable';
      // A proof that may have reached the vault: can't tell. An error answer that didn't: nothing changed either way.
      if (change) return showChangeResult(change, failed ?? code, failed === null ? 'unknown' : 'not_proved');
      // The API's code is shown only in the shape every other code line takes.
      if (keeping) return drawRemovalResult(failed === null ? { outcome: 'unknown', code: /^[a-z0-9_]{1,64}$/u.test(code) ? code : 'api_unavailable' } : { outcome: 'refused', code: notProvedCode(keeping, failed) }, keeping, null);
      endFollow();
      fatal('Sign-in couldn’t finish', `${BRAND.company} couldn’t be reached to finish the sign-in. Close this window and try again from the app.`, code);
      return;
    }
    sink = { kind: 'first' };
    if (change && failed !== null) return showChangeResult(change, failed, 'not_proved');
    // The vault answers a check that didn't finish with the stop's outcome (nothing sent), and the sign-in goes on.
    if (keeping && failed !== null) return readNotice(slot + 2);
    // Passkey linking piece 4: the passkey step of `hana.linkAccount()`'s backup stopped here; the vault was told, and
    // the screen says why (as the offer's own step does).
    if (failed !== null && linkTaskBackup() && backupAt(slot, 2)) return showBackupStopped(failed);
    if ('error' in payload) {
      endFollow();
      d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Sign-in cancelled'), d.h('p', { class: 'muted' }, 'You can close this window.')));
      settle('done');
      tellVaultThen('relayed', () => win.close());
      return;
    }
    await readNotice(slot + 2);
  }

  function endFollow(): void {
    if (follow) zeroTaken({ relayKey: follow.relayKey, followKey: follow.followKey });
    follow = null;
    dropEmailContext(win.sessionStorage, rid);
  }

  /** Long-polls the vault's notice in `slot` and shows it. */
  async function readNotice(slot: number): Promise<void> {
    const f = follow;
    if (!f) return;
    // A backup chosen on the offer at `leave`: the offer stays, with its "Adding your backup…" (D1090).
    if (backupChoice === null && !changeBusy(slot, 'following')) {
      if (early) showEarly();
      else busy('Signing in', 'Finishing sign-in…', 'following');
    }
    settle('following');
    const { id, readKey } = followSlot(f.followKey, slot);
    const key = base64UrlEncode(readKey);
    readKey.fill(0);
    let backoff = 500;
    for (;;) {
      if (!follow) return;
      if (now() >= createdAt + FOLLOW_LIMIT_MS) {
        // D881: the vault's word on a change never came (its own wait may have ended first): can't tell.
        const change = actionAt(slot);
        if (change) return showChangeResult(change, 'login_timeout', 'unknown');
        const keeping = keepAt(slot);
        if (keeping) return drawRemovalResult({ outcome: 'unknown', code: 'login_timeout' }, keeping, null);
        // D1090: a backup chosen on the offer at `leave` whose step never came: not added, offered again next time.
        if (backupChoice !== null) return showBackupNotAdded('Signing in');
        endFollow();
        d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Signing in'), d.h('p', { class: 'muted' }, 'You can close this window.')));
        settle('done');
        return;
      }
      let value;
      const ahead = readAhead.get(slot);
      readAhead.delete(slot);
      try {
        // In the early wait the vault's next word is seconds away: shorter reads, so a slot left empty is passed soon.
        value = ahead ?? (await api.readRelay(id, key, early ? EARLY_READ_WAIT_S : 25));
      } catch (err) {
        if (err instanceof ApiError && (err.status === 403 || err.status === 410)) {
          const change = actionAt(slot);
          if (change) return showChangeResult(change, err.code, 'unknown');
          const keeping = keepAt(slot);
          if (keeping) return drawRemovalResult({ outcome: 'unknown', code: /^[a-z0-9_]{1,64}$/u.test(err.code) ? err.code : 'api_unavailable' }, keeping, null);
          endFollow();
          fatal('Sign-in stopped', 'This sign-in can’t be finished any more. Start again from the app.', err.code);
          return;
        }
        await new Promise<void>((resolve) => setT(resolve, backoff));
        backoff = Math.min(backoff * 2, 5_000);
        continue;
      }
      if (!value) {
        // Only in the early wait: outside it (instant sign-in off, or its wait over) the window reads exactly as before.
        if (early !== null && (await pastEmptySlot(slot))) return;
        continue;
      }
      let n: FollowNotice;
      try {
        n = await decryptRelayValue(f.relayKey, id, value, isFollowNotice);
      } catch {
        const change = actionAt(slot);
        if (change) return showChangeResult(change, 'token_invalid', 'unknown');
        const keeping = keepAt(slot);
        if (keeping) return drawRemovalResult({ outcome: 'unknown', code: 'notice_unreadable' }, keeping, null);
        endFollow();
        fatal('Sign-in stopped', 'This sign-in couldn’t be read. Start again from the app.', 'token_invalid');
        return;
      }
      show(n, slot, value.serverTimeMs);
      return;
    }
  }

  /**
   * Instant sign-in: in the early wait only, after an empty read of `slot`, a look at the next notice slot, for the
   * early wait's end the vault couldn't write (its tries all failed). The next notice is shown now, past the empty slot,
   * only when it is the vault's last word (`done`, `stop`: they follow the early wait's end). Anything else read there
   * is kept for its turn, so every other notice keeps its strict order. Outside the early wait nothing is read ahead:
   * with instant sign-in off the window makes exactly the reads it made before it (a lost `early_found` or
   * `early_new` leaves the window waiting to its limit, as any lost notice does).
   */
  async function pastEmptySlot(slot: number): Promise<boolean> {
    const f = follow;
    const next = slot + 2;
    if (!f || next > FOLLOW_SLOTS) return false;
    const { id, readKey } = followSlot(f.followKey, next);
    const key = base64UrlEncode(readKey);
    readKey.fill(0);
    let value = readAhead.get(next) ?? null;
    if (!value) {
      try {
        value = await api.readRelay(id, key, 1);
      } catch {
        return false;
      }
      if (!value) return false;
      readAhead.set(next, value);
    }
    if (follow !== f) return false;
    let n: FollowNotice;
    try {
      n = await decryptRelayValue(f.relayKey, id, value, isFollowNotice);
    } catch {
      return false; // read again at its turn, where it stops the sign-in as any unreadable notice does
    }
    if (early === null || (n.t !== 'done' && n.t !== 'stop')) return false;
    readAhead.delete(next);
    show(n, next, value.serverTimeMs);
    return true;
  }

  /** `serverTimeMs`: the API's time on the read that brought `n` (an older link's line is judged on it, D875). */
  function show(n: FollowNotice, slot: number, serverTimeMs: number): void {
    // Instant sign-in: any other notice ends the early wait (its lines never come back after it).
    if (!isUnansweredNotice(n)) early = null;
    // D1090: a choice on the offer at `leave` waits for a `done` with the offer's proofs; any other word ends that wait
    // (the early wait's notices aside), so the screens after it read on as before.
    const waited = backupChoice;
    if (backupChoice !== null && !n.t.startsWith('early_') && !(n.t === 'done' && n.backup)) backupChoice = null;
    switch (n.t) {
      case 'early_found':
        early = { kind: 'found', lines: n.lines, confirmed: false };
        return void readNotice(slot + 2);
      case 'early_new':
        early = { kind: 'new' };
        return void readNotice(slot + 2);
      case 'early_confirmed':
        // The key's own addresses, still shortened: the "still loading" mark goes.
        early = { kind: 'found', lines: n.lines, confirmed: true };
        return void readNotice(slot + 2);
      case 'early_discard':
        // Back to the plain wait, saying nothing more.
        early = null;
        return void readNotice(slot + 2);
      case 'link_code':
        return showLinkCode(n, slot);
      case 'use_email':
        return showUseEmail(slot);
      case 'email_consent':
        backupQuestion(slot);
        return showEmailConsent(n, slot);
      case 'prove':
        // Piece 6-4: a passkey wallet's later backup, the passkey's own `link_account` proof (W35).
        if (n.prove.method === 'passkey') return showBackupPasskey(n.prove, slot);
        return prove(n.prove, slot, n.why === 'link_account' ? `Sign in with the ${providerName(n.provider)} that opens this wallet` : null);
      case 'leave':
        return showLeave(n.banners, slot, serverTimeMs, n.backup ?? null);
      case 'done':
        if (backupLast(slot) && n.banners.length === 1) return showBackupAdded(n.banners[0] as LinkBanner, serverTimeMs);
        if (n.backup) return showDoneBackup(n.banners, slot, serverTimeMs, n.backup);
        // D1090: the vault's plain word after a choice on the offer, nothing added and the wallet may still have no
        // backup (`noBackup`). Without it (a backup came some other way) the plain finish, the offer counted as shown.
        if (waited !== null && n.noBackup === true && n.banners.length === 0) return showBackupNotAdded('Signed in');
        return showDone(n.banners, slot, serverTimeMs);
      case 'stop':
        if (backupAt(slot, 2) || backupLast(slot)) return showBackupStopped(n.code);
        return showStop(n, slot, serverTimeMs);
      case 'link_waiting':
        return showLinkWaiting(n, slot);
      case 'link_cancel':
        return showLinkCancel(n, slot);
      case 'member_link':
        return showMemberLink(n, slot);
      case 'member_remove':
        return proveMemberRemove(n.prove, slot);
      case 'member_removed':
        return showMemberRemoved(n);
      case 'removal_waiting':
        return showRemovalWaiting(n, slot);
      case 'link_ask':
        return showLinkAsk(n, slot);
      case 'use_other':
        return showUseOther(n, slot);
      case 'google_before':
        backupQuestion(slot);
        return showGoogleBefore(n, slot);
      case 'removal_unchecked':
        return showRemovalUnchecked(slot);
      case 'passkey_removal':
        return showRemovalResult(n, slot);
    }
  }

  /**
   * Instant sign-in: the wait with what the vault said of the wallet. Shortened addresses only (the window is never
   * sent more), marked "Still loading" until the key confirms them; nothing to select, copy, drag or open a menu on;
   * each line's spoken name gives the two ends only. The live region says the heading once per sign-in.
   */
  function showEarly(): void {
    const e = early;
    if (!e) return;
    const title = e.kind === 'new' ? EARLY_TEXT.created : EARLY_TEXT.found;
    const lines = e.kind === 'found' ? e.lines : [];
    const confirmed = e.kind === 'found' && e.confirmed;
    let list: HTMLElement | null = null;
    if (lines.length > 0) {
      list = d.h(
        'ul',
        { class: `early-lines${confirmed ? ' confirmed' : ''}`, attrs: { id: 'early-lines', 'aria-label': EARLY_TEXT.list, 'aria-busy': confirmed ? 'false' : 'true' } },
        ...lines.map((l) =>
          d.h(
            'li',
            { class: 'early-line', attrs: { 'data-chain': l.chain } },
            d.h('span', { class: 'early-chain', attrs: { 'aria-hidden': 'true' } }, EARLY_CHAIN_NAMES[l.chain]),
            d.h('span', { class: 'early-short mono', attrs: { 'aria-hidden': 'true' } }, l.short),
            confirmed ? null : d.h('span', { class: 'early-mark', attrs: { 'aria-hidden': 'true' } }, d.h('span', { class: 'early-dot' }), EARLY_TEXT.loading),
            d.h('span', { class: 'sr-only' }, earlyLineSpoken(l, confirmed)),
          ),
        ),
      );
      for (const type of ['copy', 'cut', 'contextmenu', 'selectstart', 'dragstart']) list.addEventListener(type, (ev) => ev.preventDefault());
    }
    const live = d.h('p', { class: 'sr-only', attrs: { role: 'status', 'aria-live': 'polite', id: 'early-status' } });
    d.show(d.h('section', { class: 'panel early' }, d.h('h1', {}, title), ...signInHeader(), list, d.h('p', { class: 'muted' }, EARLY_TEXT.wait), live));
    stage = 'following';
    if (!earlyAnnounced) {
      earlyAnnounced = true;
      // Filled after it is in the page, so a screen reader hears the change.
      setT(() => {
        live.textContent = title;
      }, 50);
    }
  }

  /** Case A, not Google-hosted: "Link and continue" (google-match's prepared code) or "Sign in with email". */
  function showLinkCode(n: Extract<FollowNotice, { t: 'link_code' }>, slot: number): void {
    const go = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'link-continue' } }, 'Link and continue');
    const other = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'link-use-email' } }, 'Sign in with email');
    go.addEventListener('click', () => {
      go.setAttribute('disabled', '');
      other.setAttribute('disabled', '');
      startAs = { kind: 'prepared', challengeId: n.challengeId, to: n.to };
      sink = { kind: 'answer', slot, as: 'link' };
      codeLinkTo = n.to;
      remember({ challengeId: n.challengeId });
      void resendCode();
    });
    other.addEventListener('click', () => toEmailLogin(slot));
    const cancelB = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'email-cancel' } }, 'Cancel');
    cancelB.addEventListener('click', () => {
      sink = { kind: 'answer', slot, as: 'session' };
      void cancel();
    });
    d.show(
      d.h(
        'section',
        { class: 'panel' },
        d.h('h1', {}, 'This email already has a wallet'),
        header(),
        d.h('p', {}, 'Your Google account’s email, ', d.h('strong', {}, n.to), ', already opens a wallet here. To open it with Google too, confirm with a code sent to that address.'),
        d.h('div', { class: 'actions stack' }, go, other, cancelB),
      ),
    );
    notice = 'link_code';
    settle('link_choice');
  }

  /** Case A that can't link: only "Sign in with email" (never a second wallet, D122). */
  function showUseEmail(slot: number): void {
    const other = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'link-use-email' } }, 'Sign in with email');
    other.addEventListener('click', () => toEmailLogin(slot));
    const cancelB = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'email-cancel' } }, 'Cancel');
    cancelB.addEventListener('click', () => {
      sink = { kind: 'answer', slot, as: 'session' };
      void cancel();
    });
    d.show(
      d.h(
        'section',
        { class: 'panel' },
        d.h('h1', {}, 'Sign in with email'),
        header(),
        d.h('p', {}, 'Your Google account’s email already opens a wallet here, which can’t take a Google sign-in. Sign in with that email to open it.'),
        d.h('div', { class: 'actions' }, cancelB, other),
      ),
    );
    notice = 'use_email';
    settle('link_choice');
  }

  /**
   * D264: a new Google wallet here needs Google's address checked once (case A: an email wallet may already have it),
   * and google-match couldn't read it: the user declined Google's permission, or picked another Google account on
   * Google's screen. "Sign in with email instead" (an email login answered to the vault), "Try Google again" (Google's
   * permission screen for the signed-in account, its answer in the next slot), or Cancel.
   */
  function showEmailConsent(n: Extract<FollowNotice, { t: 'email_consent' }>, slot: number): void {
    const viaEmail = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'consent-email' } }, 'Sign in with email instead');
    const again = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'consent-google' } }, 'Try Google again');
    viaEmail.addEventListener('click', () => toEmailLogin(slot));
    again.addEventListener('click', () => {
      viaEmail.setAttribute('disabled', '');
      again.setAttribute('disabled', '');
      googleAgain(n.loginHint, slot, n.link === true);
    });
    const cancelB = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'email-cancel' } }, 'Cancel');
    cancelB.addEventListener('click', () => {
      sink = { kind: 'answer', slot, as: 'session' };
      reason = 'email_cancelled';
      void cancel();
    });
    const declined = n.reason === 'declined';
    d.show(
      d.h(
        'section',
        { class: 'panel' },
        d.h('h1', {}, declined ? 'Your Google email address is needed' : 'Another Google account was chosen'),
        header(),
        d.h(
          'p',
          { attrs: { id: 'consent-text' } },
          declined
            ? `${BRAND.company} checks whether your Google address already has a wallet. It keeps the address with your account and doesn’t share it with the app you’re signing in to. Without it you can’t ${n.link ? 'add this Google account' : 'open a new wallet with Google here'}.`
            : emailOffered
              ? 'You signed in with one Google account, then picked a different one when Google asked to share your email address. Try Google again and pick the account you signed in with, or sign in with email instead.'
              : ONE_WALLET_TEXT.otherAccount,
        ),
        d.h('div', { class: 'actions stack' }, again, emailOffered && !n.link ? viaEmail : null, cancelB),
      ),
    );
    notice = declined ? 'email_consent_declined' : 'google_account_mismatch';
    settle('link_choice');
  }

  /** "Try Google again": Google's email permission for `loginHint`, interactively; the callback answers slot + 1. */
  function googleAgain(loginHint: string, slot: number, adding: boolean): void {
    const f = follow;
    const clientId = ctx.clientId;
    if (!f || !clientId) {
      void answer(slot, { error: 'email_unavailable' });
      return;
    }
    const state = followSlot(f.followKey, slot + 1).id;
    try {
      storeLoginEntry(win.sessionStorage, state, f.relayKey, now(), undefined, { followKey: f.followKey, home: rid, next: slot + 2, leg: 'access', clientId, loginHint, interactive: true, ...(adding ? { seen: 'again' as const } : {}) });
    } catch {
      void answer(slot, { error: 'storage_unavailable' }).finally(() => {
        endFollow();
        fatal('Sign-in stopped', STORAGE_BLOCKED, 'storage_unavailable');
      });
      return;
    }
    zeroTaken({ relayKey: f.relayKey, followKey: f.followKey });
    follow = null;
    d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Continuing to Google'), header(), d.h('p', { class: 'muted' }, 'Google will ask to share your email address.')));
    settle('done');
    tellVaultThen('google', () => win.location.assign(googleAccessUrl({ clientId, authOrigin: env.authOrigin, state, loginHint, silent: false })));
  }

  // ---- one wallet per person: a first sign-in whose other sign-in has, or may have, the wallet ----

  /** One of these screens: its title, line and buttons, the first focused. */
  function choiceScreen(title: string, line: string | null, buttons: HTMLElement[], code: string): void {
    d.show(d.h('section', { class: 'panel', attrs: { id: 'one-wallet' } }, d.h('h1', {}, title), header(), line ? d.h('p', { attrs: { id: 'one-wallet-text' } }, line) : null, d.h('div', { class: 'actions stack' }, ...buttons)));
    notice = code;
    settle('link_choice');
    try {
      buttons[0]?.focus();
    } catch {
      // Not focusable in this document: nothing to do.
    }
  }
  /** Buttons of one screen: the first press turns them all off. */
  function choiceButtons(...of: { id: string; text: string; press: () => void }[]): HTMLElement[] {
    const all = of.map(({ id, text }, i) => d.h('button', { class: `${i === 0 ? `primary ${BTN.primary}` : BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id } }, text));
    all.forEach((b, i) =>
      b.addEventListener('click', () => {
        if (all.some((x) => x.hasAttribute('disabled'))) return;
        for (const x of all) x.setAttribute('disabled', '');
        of[i]!.press();
      }),
    );
    return all;
  }
  const cancelAt = (slot: number) => ({
    id: 'email-cancel',
    text: 'Cancel',
    press: () => {
      sink = { kind: 'answer', slot, as: 'session' };
      reason = 'email_cancelled';
      void cancel();
    },
  });

  /**
   * An app without email sign-in, and a Google account whose email has a wallet: "Link and continue" (a second notice
   * brings the code, when one is needed) or "No", back to the sign-in choices. Where the two can't be joined: the way to
   * the person's own wallet page.
   */
  function showLinkAsk(n: Extract<FollowNotice, { t: 'link_ask' }>, slot: number): void {
    if (!n.canLink) return showHomeOnly(slot);
    if (n.challenge) {
      // The person already said "Link and continue": the code goes out now.
      startAs = { kind: 'prepared', challengeId: n.challenge.challengeId, to: n.challenge.to };
      sink = { kind: 'answer', slot, as: 'link' };
      codeLinkTo = n.challenge.to;
      remember({ challengeId: n.challenge.challengeId });
      void resendCode();
      return;
    }
    const buttons = choiceButtons(
      { id: 'link-continue', text: ONE_WALLET_TEXT.linkContinue, press: () => void answer(slot, { choice: 'link' }) },
      { id: 'link-no', text: ONE_WALLET_TEXT.no, press: () => void otherLeg(slot, 'no', () => showChooser(false)) },
    );
    choiceScreen(ONE_WALLET_TEXT.hasWalletTitle, ONE_WALLET_TEXT.linkLine, buttons, 'link_ask');
  }

  /** The wallet opens on the person's own wallet page only: the sign-in here ends, and the button goes there. */
  function showHomeOnly(slot: number): void {
    const buttons = choiceButtons({
      id: 'go-home',
      text: BRAND.home,
      press: () => {
        const f = follow;
        follow = null;
        void (async () => {
          if (!f) return;
          const { id } = followSlot(f.followKey, slot + 1);
          await api.writeRelay(id, await encryptRelayPayload(f.relayKey, id, { error: 'email_cancelled' }));
        })()
          .catch(() => undefined)
          .finally(() => {
            if (f) zeroTaken({ relayKey: f.relayKey, followKey: f.followKey });
            endFollow();
            win.location.assign(ownPage(win, '/home'));
          });
      },
    });
    choiceScreen(ONE_WALLET_TEXT.homeTitle, ONE_WALLET_TEXT.homeLine, buttons, 'link_home');
  }

  /** The other sign-in was just used here, or already opens this address's wallet: go on with it, in this window. */
  function showUseOther(n: Extract<FollowNotice, { t: 'use_other' }>, slot: number): void {
    const google = n.method === 'google';
    const go = () => void otherLeg(slot, 'other', () => (google ? restartGoogle({ back: 'chooser' }) : chooseEmail()));
    if (n.why === 'has_wallet') {
      const buttons = choiceButtons({ id: 'other-continue', text: ONE_WALLET_TEXT.withGoogle, press: go }, cancelAt(slot));
      return choiceScreen('Sign in with Google', n.root === 'passkey' && env.passkey ? PASSKEY_GOOGLE_WALLET_TEXT : GOOGLE_WALLET_TEXT, buttons, 'google_wallet');
    }
    const title = google ? ONE_WALLET_TEXT.withGoogle : ONE_WALLET_TEXT.withEmail;
    choiceScreen(title, google ? ONE_WALLET_TEXT.usedGoogle : ONE_WALLET_TEXT.usedEmail, choiceButtons({ id: 'other-continue', text: title, press: go }, cancelAt(slot)), 'use_other');
  }

  /** "Used Google here before?" "Yes" goes on with Google where this sign-in can; else the vault says where to go. */
  function showGoogleBefore(n: Extract<FollowNotice, { t: 'google_before' }>, slot: number): void {
    const buttons = choiceButtons(
      { id: 'google-yes', text: ONE_WALLET_TEXT.yes, press: () => void (googleOffered && !n.backup ? otherLeg(slot, 'yes', () => restartGoogle({ back: 'chooser' })) : answer(slot, { choice: 'yes' })) },
      { id: 'google-no', text: ONE_WALLET_TEXT.no, press: () => void answer(slot, { choice: 'no' }) },
    );
    choiceScreen(n.another ? ONE_WALLET_TEXT.anotherGoogle : n.backup ? ONE_WALLET_TEXT.googleBeforeAdding : ONE_WALLET_TEXT.googleBefore, null, buttons, 'google_before');
  }

  /**
   * Goes on with another sign-in in this window: tells the vault (`choice`, in the slot after its notice), then the
   * leg both sides compute (core `passkeySwitchLeg`: a first slot and a follow-up key of its own), as after a passkey's
   * "Use another way". The attempt's keys, code and answers are dropped; the login's time limit stays as it was.
   */
  async function otherLeg(slot: number, choice: 'other' | 'yes' | 'no', go: () => void): Promise<void> {
    const f = follow;
    if (!f || pastDeadline()) return;
    busy('Signing in', 'One moment…', 'relaying');
    const { id } = followSlot(f.followKey, slot + 1);
    try {
      await api.writeRelay(id, await encryptRelayPayload(f.relayKey, id, { choice }));
    } catch (err) {
      endFollow();
      fatal('Sign-in couldn’t finish', `${BRAND.company} couldn’t be reached to finish the sign-in. Close this window and try again from the app.`, err instanceof ApiError ? err.code : 'api_unavailable');
      return;
    }
    const leg = passkeySwitchLeg(f.followKey, slot);
    leg.readKey.fill(0);
    const relayKey = Uint8Array.from(f.relayKey);
    const share = takeEmailShare(win.sessionStorage, rid, now());
    endFollow();
    rid = leg.id;
    if (share) markEmailShare(win.sessionStorage, rid, now());
    startAs = { kind: 'session' };
    sink = { kind: 'first' };
    codeLinkTo = null;
    early = null;
    backupChoice = null;
    readAhead.clear();
    address = '';
    reason = 'email_cancelled';
    held = { relayKey, followKey: leg.followKey, timings: null, tokenFirst: true, nonce: ctx.nonce, ...(ctx.clientId ? { clientId: ctx.clientId } : {}), ...(emailOffered ? {} : { record: true }) };
    try {
      Object.assign(ctx, { challengeId: null, proof: null, signup: null, backup: null, bannerAction: null, removalKeep: null });
      storeEmailContext(win.sessionStorage, rid, ctx, now(), createdAt);
    } catch {
      // The way back from Google needs it.
      dropHeld();
      fatal('Sign-in stopped', STORAGE_BLOCKED, 'storage_unavailable');
      void encryptRelayPayload(relayKey, rid, { error: 'storage_unavailable' })
        .then((v) => api.writeRelay(rid, v))
        .catch(() => undefined);
      return;
    }
    // A reload of the address step finds this leg, not the login's used one.
    win.history.replaceState(null, '', `${win.location.pathname}#${rid}`);
    armHeld(relayKey);
    go();
  }

  function toEmailLogin(slot: number): void {
    leavePrepared();
    startAs = { kind: 'session' };
    sink = { kind: 'answer', slot, as: 'session' };
    address = '';
    showAddress();
  }

  /** A proof the vault asked for (a link method's or a banner's): Google with its nonce, or an email code. */
  function prove(p: FollowProve, slot: number, title: string | null): void {
    if (!follow) return;
    if (p.method === 'google') {
      if (!ctx.clientId) {
        void answer(slot, { error: 'email_unavailable' });
        return;
      }
      const state = followSlot(follow.followKey, slot + 1).id;
      try {
        storeLoginEntry(win.sessionStorage, state, follow.relayKey, now(), undefined, { followKey: follow.followKey, home: rid, next: slot + 2, leg: 'proof', clientId: ctx.clientId, ...(p.address ? { seen: 'access' as const, nonce: p.nonce } : {}) });
      } catch {
        endFollow();
        fatal('Sign-in stopped', STORAGE_BLOCKED, 'storage_unavailable');
        return;
      }
      const url = p.address
        ? googleTokenFirstUrl({ clientId: ctx.clientId, authOrigin: env.authOrigin, state })
        : googleAuthUrl({ clientId: ctx.clientId, authOrigin: env.authOrigin, nonce: p.nonce, state, forceReauth: false, loginHint: p.loginHint });
      zeroTaken({ relayKey: follow.relayKey, followKey: follow.followKey });
      follow = null;
      d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, title ?? 'Confirm it’s you'), header(), d.h('p', { class: 'muted' }, 'Continuing to Google…')));
      settle('done');
      tellVaultThen('google', () => win.location.assign(url));
      return;
    }
    startAs = p.purpose === 'session' ? { kind: 'session' } : { kind: 'link', purpose: p.purpose, commitment: p.commitment };
    sink = { kind: 'answer', slot, as: 'proof' };
    showAddress(title);
  }

  /**
   * D990: the vault let the window go at the sign-in's `chain` step (the wallet loads in the app, where Journear's card
   * shows it). With a banner worth showing in this browser (the same filter as `done`'s: an older link already
   * dismissed here is not), the window stays and reads on exactly as before: the last word brings the banners and
   * their actions. Otherwise it says it is leaving (`left`: from here on its close is no cancel) and closes itself;
   * a browser that won't let it close leaves these words on screen.
   */
  function showLeave(banners: LinkBanner[], slot: number, serverTimeMs: number, backup: BackupOffer | null): void {
    const worth = banners.filter((b) => !olderLink(b, serverTimeMs) || !olderSeenHere(b));
    if (worth.length > 0) {
      void readNotice(slot + 2);
      return;
    }
    // Piece 6-4: the vault offers a passkey wallet a backup; this browser shows it at most once a week, never after
    // "Don't ask again". A choice reads the vault's last word (`done`, with the offer's proofs) and goes on from there.
    // The choice waits here for that word: the offer stays, its buttons off, with "Adding your backup…" (D1090).
    if (backup && offerDueHere()) {
      showBackupOffer(backup.deviceBound, {
        choose: (method) => {
          backupChoice = method;
          void readNotice(slot + 2);
        },
        decline: () => leaveNow(),
        waits: true,
      });
      return;
    }
    leaveNow();
  }

  /** D990: the window says it is leaving (`left`: from here on its close is no cancel) and closes itself. */
  function leaveNow(): void {
    endFollow();
    d.show(d.h('section', { class: 'panel', attrs: { id: 'signin-left' } }, d.h('h1', {}, LEAVE_TEXT.heading), d.h('p', { class: 'muted' }, LEAVE_TEXT.text)));
    settle('done');
    tellVaultThen('left', () => win.close());
  }

  // ---- piece 6-4: a passkey wallet's backup added later ----

  // backupChoice (the method chosen on the offer at `leave`) is declared with the page's state above: readNotice reads it.
  /** The passkey prompt for the backup was answered here (the window then waits for the vault's last word). */
  const backupAt = (slot: number, after: number): boolean => {
    const b: BackupStarted | null = ctx.backup ?? null;
    return b !== null && slot === b.at + after;
  };
  /** The slot of the vault's last word on a backup: after the passkey's `prove`, and after the one question it may ask. */
  const backupLast = (slot: number): boolean => backupAt(slot, ctx.backup?.asked ? 6 : 4);
  /** The vault asks about the backup being added where its last word would be: that word comes one notice later. */
  const backupQuestion = (slot: number): void => {
    if (ctx.backup && !ctx.backup.asked && backupAt(slot, 4)) remember({ backup: { ...ctx.backup, asked: true } });
  };
  /** Passkey linking piece 4: this window is `hana.linkAccount()`'s for a passkey wallet (its backup started at slot 0). */
  const linkTaskBackup = (): boolean => ctx.backup?.at === 0;
  const offerDueHere = (): boolean => backupOfferDue(readBackupSeen(deps.tickets), now());
  /** What this browser remembered of the offer before this window showed it (`undefined`: not shown here). */
  let seenBefore: BackupSeen | null | undefined;
  /** The record exactly as this window last wrote it (null: nothing written here). */
  let wroteSeen: string | null = null;
  /** Records that the offer was shown now (and "Don't ask again" when chosen). Storage refused: it may be shown again. */
  const noteOffer = (never: boolean): void => {
    try {
      const seen = readBackupSeen(deps.tickets);
      if (seenBefore === undefined) seenBefore = seen;
      const record = JSON.stringify({ at: now(), n: (seen?.n ?? 0) + (never ? 0 : 1), never });
      deps.tickets?.setItem(BACKUP_OFFER_KEY, record);
      wroteSeen = record;
    } catch {
      // The next sign-in in this browser may offer it again.
    }
  };
  /** D1090: the offer is taken back as never shown this time (a backup chosen, nothing added), so it comes back next time. */
  const unnoteOffer = (): void => {
    if (seenBefore === undefined || wroteSeen === null) return;
    try {
      // Only this window's own record is taken back: another window may have written since (its "Don't ask again"
      // above all), and a record that says never is never undone here.
      if (deps.tickets?.getItem(BACKUP_OFFER_KEY) !== wroteSeen || readBackupSeen(deps.tickets)?.never !== false) return;
      if (seenBefore === null) deps.tickets?.removeItem(BACKUP_OFFER_KEY);
      else deps.tickets?.setItem(BACKUP_OFFER_KEY, JSON.stringify(seenBefore));
    } catch {
      // Storage refused: the offer comes back after the week, as before.
    }
  };

  /**
   * D1090 (the Tech Lead, 2026-12-16): a backup was chosen on the offer and the flow ended with nothing added while the
   * wallet may still have none: the finish screen (`title`: as that finish's own) says "Backup not added. Try again next
   * time you sign in." and stays until Close, and the offer is not counted as shown, so it comes back at the next
   * sign-in instead of after 7 days.
   */
  function showBackupNotAdded(title: string): void {
    backupChoice = null;
    unnoteOffer();
    endFollow();
    d.show(
      d.h(
        'section',
        { class: 'panel', attrs: { id: 'backup-not-added' } },
        d.h('h1', {}, title),
        alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id: 'backup-not-added-what' } }, BACKUP_TEXT.notAdded),
        d.h('div', { class: 'actions' }, closeButton('backup-close', 'Close', true)),
      ),
    );
    notice = 'backup_not_added';
    settle('done');
  }

  /**
   * "Add a backup?" (W12 as a question, D1084) under "Your wallet in {App} at {address}" (not "Signed in to": at
   * `leave` the chain step may not have finished), W13 (W14 for a passkey only on
   * this device), Add Google as backup, Add email as backup (when the app has email), Not now (W15) and, from the
   * second time in this browser, Don't ask again (W16). `waits`: a choice waits on this screen for the vault's last word
   * (the offer at `leave`): its polite status line, empty until then, says "Adding your backup…" once Google or email
   * is tapped (D1090); the next screen or the error replaces it. Not now and Don't ask again leave it empty.
   */
  function showBackupOffer(deviceBound: boolean, on: { choose: (method: 'google' | 'email') => void; decline: () => void; waits?: boolean }): void {
    const seen = readBackupSeen(deps.tickets);
    const second = (seen?.n ?? 0) >= 1;
    noteOffer(false);
    const buttons: HTMLButtonElement[] = [];
    const btn = (id: string, label: string, cls: string, f: () => void): HTMLButtonElement => {
      const b = d.h('button', { class: cls, attrs: { type: 'button', id } }, label) as HTMLButtonElement;
      b.addEventListener('click', () => {
        for (const x of buttons) x.setAttribute('disabled', '');
        f();
      });
      buttons.push(b);
      return b;
    };
    // In the page while empty (a live region is heard when it changes, not when it appears); filled after the tap.
    const wait = on.waits ? d.h('p', { class: 'muted backup-wait', attrs: { role: 'status', 'aria-live': 'polite', id: 'backup-wait' } }) : null;
    const choose = (method: 'google' | 'email'): void => {
      if (wait) wait.textContent = BACKUP_TEXT.adding;
      on.choose(method);
    };
    const google = btn('backup-google', BACKUP_TEXT.offerGoogle, 'jp-provider primary', () => choose('google'));
    google.prepend(icon(d, 'google'));
    const email = ctx.methods.includes('email') ? btn('backup-email', BACKUP_TEXT.offerEmail, 'jp-provider', () => choose('email')) : null;
    email?.prepend(icon(d, 'mail'));
    const notNow = btn('backup-not-now', BACKUP_TEXT.notNow, `${BTN.secondary} jp-btn-lg`, () => on.decline());
    const never = second
      ? btn('backup-never', BACKUP_TEXT.never, `${BTN.ghost} jp-btn-lg`, () => {
          noteOffer(true);
          on.decline();
        })
      : null;
    d.show(
      d.h(
        'section',
        { class: 'panel', attrs: { id: 'backup-offer', 'data-device-bound': String(deviceBound) } },
        d.h('h1', {}, BACKUP_TEXT.offerHeading),
        header(BACKUP_TEXT.offerAsker),
        alert(d, 'warning', { class: 'note', attrs: { id: 'backup-why' } }, deviceBound ? BACKUP_TEXT.bodyDeviceBound : BACKUP_TEXT.body),
        d.h('div', { class: 'actions stack' }, google, email, notNow, never),
        wait,
      ),
    );
    notice = 'backup_offer';
    settle('backup_offer');
  }

  /**
   * The vault's last word with the offer's proofs. After a choice at `leave`, its proof at once; in a window that did
   * not leave, the offer here (when it is due in this browser); otherwise as a `done` with nothing to show.
   */
  function showDoneBackup(banners: LinkBanner[], slot: number, serverTimeMs: number, backup: BackupProves): void {
    const go = (method: 'google' | 'email'): void => {
      const p = method === 'google' ? backup.google : backup.email;
      // D1090: the vault offered no proof for the method chosen (the app's methods changed): not added, the vault
      // told not to wait, the offer again next time.
      if (!p) {
        void keepAnswer(slot);
        return showBackupNotAdded('Signed in');
      }
      remember({ backup: { provider: method, at: slot } });
      // Google's step shows W12 while it goes on to Google; the email step has W12 as its heading (addressTitle).
      prove(p, slot, method === 'google' ? BACKUP_TEXT.heading : null);
    };
    // No backup now: the vault is told not to wait for one, and the window finishes as a plain `done`.
    const signedIn = (): void => {
      const told = keepAnswer(slot);
      endFollow();
      d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Signed in'), d.h('p', { class: 'muted' }, 'You can close this window.')));
      settle('done');
      void told.then(() => closeOrShare(win, rid, now()));
    };
    const chosen = backupChoice;
    backupChoice = null;
    if (chosen) return go(chosen);
    // A banner to show (the vault offers none with a backup, but a window never drops one): those first, as before.
    if (banners.length > 0 || !offerDueHere()) return banners.length > 0 ? showDone(banners, slot, serverTimeMs) : signedIn();
    showBackupOffer(backup.deviceBound, { choose: go, decline: signedIn });
  }

  /**
   * W12, W35 and Continue (W11): the wallet's own passkey proves the backup's `link_account`. The challenge is built
   * here from the vault's commitment, this build's signer and the login's scope (linkAccountChallenge); the sheet is
   * started by the click. A closed sheet shows this screen again; nothing is sent until the passkey answers.
   */
  function showBackupPasskey(p: PasskeyProve, slot: number): void {
    const credentials = deps.credentials === undefined ? webAuthnIn(win as unknown as Parameters<typeof webAuthnIn>[0]) : deps.credentials;
    const rpId = env.passkey?.rpId ?? null;
    /**
     * Passkey linking piece 4: in `hana.linkAccount()`'s window the vault waits for this answer, so it is told why
     * the step stopped here (nothing was asked of the device, nothing proved) and its last word is the screen.
     * The offer after a sign-in (6-4) stops here as before.
     */
    const stopped = (code: string): void => {
      if (linkTaskBackup()) void answer(slot, { error: code });
      else showBackupStopped(code);
    };
    const go = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'backup-passkey-continue' } }, BACKUP_TEXT.continue) as HTMLButtonElement;
    go.addEventListener('click', () => {
      go.setAttribute('disabled', '');
      const timeout = promptTimeout(p.expiresAtMs, now());
      if (!credentials || !rpId || timeout === null) return stopped(!credentials || !rpId ? 'passkey_unavailable' : 'passkey_expired');
      let challenge: Uint8Array;
      try {
        challenge = linkAccountChallenge(env.signer, ctx.scopeId, p);
      } catch {
        return stopped('passkey_challenge');
      }
      let call: Promise<Credential | null>;
      try {
        // No credential id (the session was opened another way): the sheet lists this site's passkeys, and the
        // vault's check decides, so only this wallet's passkey proves the backup.
        call = credentials.get(getOptions({ rpId, challenge, timeout, ...(p.credentialId !== undefined ? { allow: base64UrlDecode(p.credentialId) } : {}) }));
      } catch (e) {
        call = Promise.reject(e);
      }
      void call.then(
        (c) => {
          const a = relayAnswer(c, null);
          if (!a) return showBackupPasskey(p, slot);
          void answer(slot, { passkey: a });
        },
        (e: unknown) => {
          // A closed sheet, no passkey here, its time up: the same screen, to try again. A set-up fault stops it.
          if (deviceRefusal(e, 'get') === 'security') return stopped('passkey_unavailable');
          showBackupPasskey(p, slot);
        },
      );
    });
    d.show(d.h('section', { class: 'panel', attrs: { id: 'backup-passkey' } }, d.h('h1', {}, BACKUP_TEXT.heading), header(), d.h('p', { attrs: { id: 'backup-confirm' } }, BACKUP_TEXT.confirm), d.h('div', { class: 'actions' }, go)));
    notice = 'backup_passkey';
    settle('backup_passkey');
  }

  /** W18: the backup is added and works from its date (the contract's wait; the date as every passkey line writes it). */
  function showBackupAdded(b: LinkBanner, serverTimeMs: number): void {
    endFollow();
    let date: string;
    try {
      date = removalDateText(b.effectiveAtMs, Math.max(0, b.effectiveAtMs - serverTimeMs));
    } catch {
      date = dateText(b.effectiveAtMs);
    }
    const close = closeButton('backup-close');
    d.show(
      d.h(
        'section',
        { class: 'panel', attrs: { id: 'backup-added', 'data-provider': b.provider } },
        d.h('h1', {}, BACKUP_TEXT.added),
        header(),
        alert(d, 'success', { class: 'note', attrs: { role: 'status', id: 'backup-works' } }, BACKUP_TEXT.worksFrom(date)),
        d.h('div', { class: 'actions' }, close),
      ),
    );
    notice = 'backup_added';
    settle('backup_done');
  }

  /**
   * The backup wasn't added: W19 when the new sign-in already has a wallet or is in one; otherwise D881's reused lines
   * for a change that didn't happen (nothing sent, or can't tell), under W12, with the code for support.
   */
  function showBackupStopped(code: string): void {
    const provider = ctx.backup?.provider ?? 'google';
    endFollow();
    const say = (text: string) => alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id: 'backup-what' } }, text);
    const app = () => appWords(d, ctx.appName, APP_IN_LINE);
    let body: (HTMLElement | null)[];
    if (code === 'has_wallet' || code === 'already_linked') body = [say(BACKUP_TEXT.taken(provider))];
    else if (code === 'link_waits') body = [say(LINK_PENDING_TEXT)];
    else if (code === 'link_unverified') body = [say(`${ONE_WALLET_TEXT.unverifiedTitle} ${ONE_WALLET_TEXT.unverified}`)];
    else if (code === 'link_unknown') body = [say(BACKUP_TEXT.unknown), d.h('p', { class: 'code' }, supportCode(code))];
    else {
      const failure = changeFailure(code);
      const advice = (end: string) => d.h('p', { attrs: { id: 'backup-advice' } }, 'Close this window, then sign in to ', app(), end);
      // Passkey linking piece 4: another passkey than the wallet's answered: "Wrong passkey." (D1041's line).
      if (failure === 'not_you') body = [say(code === 'passkey_mismatch' ? CHANGE_TEXT.wrongPasskey : CHANGE_TEXT.notYou), advice(' again to try again.')];
      else if (failure === 'changed') body = [say(CHANGE_TEXT.changed), advice(' again to see them as they are now.')];
      else body = [say(CHANGE_TEXT.busy), advice(' again later to try again.')];
      body.push(d.h('p', { class: 'code' }, supportCode(code)));
    }
    d.show(d.h('section', { class: 'panel', attrs: { id: 'backup-stopped', 'data-code': code } }, d.h('h1', {}, BACKUP_TEXT.heading), header(), ...body, d.h('div', { class: 'actions' }, closeButton('backup-close'))));
    notice = code;
    settle('backup_done');
  }

  /** The vault's last word: "Signed in", or the link banners first. */
  function showDone(banners: LinkBanner[], slot: number, serverTimeMs: number): void {
    // D881: the vault's word after a banner's Remove or Cancel this window started: it was done.
    const after = actionAt(slot);
    if (after) return showChangeResult(after, null);
    // D875: an older link this browser has already dismissed (Done) is no reason to keep the window open.
    const worth = banners.filter((b) => !olderLink(b, serverTimeMs) || !olderSeenHere(b));
    if (worth.length === 0) {
      // Something was offered (only an older link's Remove, already shown here): tell the vault not to wait for it.
      const told = banners.some((b) => b.action) ? keepAnswer(slot) : null;
      endFollow();
      d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Signed in'), d.h('p', { class: 'muted' }, 'You can close this window.')));
      settle('done');
      // D411: an `at_login` app's popup goes on to the email sharing sheet instead of closing (share-handoff.ts).
      if (told) void told.then(() => closeOrShare(win, rid, now()));
      else closeOrShare(win, rid, now());
      return;
    }
    // D881: a way to sign in this sign-in just added gets a heading that says so.
    const fresh = banners.find((b) => b.fresh && b.status === 'active' && (b.provider === 'google' || b.provider === 'email'));
    const title = fresh ? (fresh.provider === 'google' ? FRESH_TEXT.googleHeading : FRESH_TEXT.emailHeading) : 'Signed in';
    showBanners(title, banners, slot, null, serverTimeMs, true);
  }

  function showStop(n: Extract<FollowNotice, { t: 'stop' }>, slot: number, serverTimeMs: number): void {
    // D881: the vault's word after a banner's Remove or Cancel this window started: it wasn't done, or may not be.
    const after = actionAt(slot);
    if (after) return showChangeResult(after, n.code);
    // Passkey piece 6-5b: the sign-in ended while the vault held the proof of "Keep this passkey" (its own wait, a
    // cancel): whether the stop was sent can't be told from here, and nothing is claimed.
    const keeping = keepAt(slot);
    if (keeping) return drawRemovalResult({ outcome: 'unknown', code: n.code }, keeping, null);
    const text =
      n.code === 'link_pending' && n.effectiveAtMs !== undefined
        ? `This sign-in method was added to a wallet recently. It can open the wallet from ${dateText(n.effectiveAtMs)}.`
        : (STOP_TEXT[n.code] ?? 'The sign-in couldn’t finish. Close this window and try again from the app.');
    notice = n.code;
    if (n.banners && n.banners.length > 0) {
      showBanners('Sign-in stopped', n.banners, slot, text, serverTimeMs, false);
      return;
    }
    endFollow();
    const view = errorView(d, STOP_TITLE[n.code] ?? 'Sign-in stopped', text, n.code);
    if (STOP_CLOSE.has(n.code)) view.append(d.h('div', { class: 'actions' }, closeButton('stop-close')));
    d.show(view);
    settle('stopped');
  }

  // ---- D875: the older ways to sign in, offered quietly to the wallet's own sign-in ----

  /**
   * The browser remembers the older lines the user pressed Done on: authOrigin's localStorage, keyed by a hash of the
   * line's kind and date (public chain facts: the hash hides them from a casual look, nothing more).
   */
  const OLDER_SEEN_PREFIX = 'hana.ol.';
  const olderId = (b: LinkBanner): string => toHex(sha256(utf8(`hana-id/older-link/v1|${b.provider}|${b.effectiveAtMs}`)));
  /**
   * An active link past its first 7 days that this login didn't make (core relay.ts `RECENT_LINK_MS`), judged on the
   * API's time as the vault judged it. The vault sends one only to the wallet's own sign-in, with Remove.
   */
  const olderLink = (b: LinkBanner, serverTimeMs: number): boolean => b.status === 'active' && !b.fresh && !isRecentLink(b.effectiveAtMs, serverTimeMs);
  const olderSeenHere = (b: LinkBanner): boolean => {
    try {
      const v = deps.tickets?.getItem(OLDER_SEEN_PREFIX + olderId(b));
      return v !== null && v !== undefined;
    } catch {
      // Storage unreadable: show it (the safe side).
      return false;
    }
  };
  const olderShownHere = (b: LinkBanner): void => {
    try {
      deps.tickets?.setItem(OLDER_SEEN_PREFIX + olderId(b), String(now()));
    } catch {
      // Storage refused: the next sign-in on this device shows it again.
    }
  };

  /**
   * Tells the vault there's nothing to wait for: `{choice: 'keep'}` in slot + 1 ends its wait for a banner's answer at
   * once, instead of after AFTERWORD_MS. One request, given at most KEEP_WRITE_MS before the window closes anyway (the
   * app's sign-in finished before it). Never fails.
   */
  function keepAnswer(slot: number, payload: RelayPayload = { choice: 'keep' }): Promise<void> {
    const f = follow;
    if (!f) return Promise.resolve();
    const { id } = followSlot(f.followKey, slot + 1);
    // Encrypted at once (the key is copied before this returns), so endFollow may zero it straight after.
    const write = (async () => api.writeRelay(id, await encryptRelayPayload(f.relayKey, id, payload)))();
    return Promise.race([write, new Promise<void>((r) => setT(r, KEEP_WRITE_MS))]).then(
      () => undefined,
      () => undefined,
    );
  }

  /**
   * D881: what a fresh, active banner says, by case (FRESH_TEXT): the sign-in that joined, the wallet it opens (the
   * one made with the other sign-in), and that nothing was moved. Text nodes; the masked address only as this window's
   * own case-A screen showed it.
   */
  function freshText(b: LinkBanner): Child[] {
    if (b.provider === 'email') return [FRESH_TEXT.email, ' ', FRESH_TEXT.same];
    if (codeLinkTo !== null) return [FRESH_TEXT.googleCodeLead, d.h('strong', {}, codeLinkTo), FRESH_TEXT.googleCodeRest, ' ', FRESH_TEXT.same];
    return [FRESH_TEXT.googleHosted, ' ', FRESH_TEXT.same];
  }

  /**
   * Link banners (spec "Notices"): each method, its state, and its Cancel or Remove when this sign-in may. `signedIn`:
   * the sign-in itself finished (`done`), so Done goes on as a finished sign-in does (D411); a `stop` closes.
   */
  function showBanners(title: string, banners: LinkBanner[], slot: number, text: string | null, serverTimeMs: number, signedIn: boolean): void {
    const again = (): void => showBanners(title, banners, slot, text, serverTimeMs, signedIn);
    /** One press per screen: Done, a Remove or a Cancel (each takes this screen away). */
    let pressed = false;
    const once = (f: () => void) => () => {
      if (pressed) return;
      pressed = true;
      f();
    };
    /**
     * D887: the banner's Remove or Cancel, on its own line under the sentence: "Don't recognise it?" and a small outlined
     * button (a way to sign in this sign-in just added: the button alone). Quiet on purpose: no box, colour or icon of
     * its own; Done stays the one primary button.
     */
    /** The id of banner `i`'s sentence, which describes its button. */
    const sentenceId = (i: number): string => `banner-sentence-${i}`;
    const actionLine = (b: LinkBanner, i: number): HTMLElement | null => {
      const action = b.action;
      if (!action) return null;
      const provider = b.provider === 'google' ? 'google' : 'email';
      const kind = kindName(provider);
      const T = BANNER_ACTION_TEXT;
      const [label, more] = action.kind === 'cancel' ? [T.cancel, T.cancelMore(kind)] : b.fresh ? [T.removeFresh, T.removeFreshMore(kind)] : [T.remove, T.removeMore(kind)];
      const el = d.h(
        'button',
        { class: `${BTN.secondary} jp-btn-sm`, attrs: { type: 'button', id: `banner-${action.kind}-${i}`, 'aria-describedby': sentenceId(i) } },
        label,
        d.h('span', { class: 'sr-only' }, more),
      );
      const change: BannerAction = { kind: action.kind, provider, method: action.prove.method, slot: slot + 2, signedIn };
      // D881: Remove asks first (what it costs); Cancel, the safe side of a link nobody may have meant, doesn't.
      el.addEventListener(
        'click',
        once(() => (action.kind === 'unlink' ? showRemoveConfirm(change, action.prove, slot, again) : startChange(change, action.prove, slot, again))),
      );
      return d.h('p', { class: 'banner-action' }, b.fresh ? null : d.h('span', { class: 'banner-action-lead' }, T.lead), el);
    };
    const items: HTMLElement[] = [];
    const older: HTMLElement[] = [];
    const shownOlder: LinkBanner[] = [];
    let freshShown = false;
    banners.forEach((b, i) => {
      const action = actionLine(b, i);
      if (olderLink(b, serverTimeMs)) {
        // D875: plain lines, no box, no colour: who else opens this wallet; D887: under it, "Don't recognise it?" and Remove.
        older.push(d.h('div', { class: 'older-link', attrs: { 'data-provider': b.provider } }, d.h('p', { class: 'older-link-text', attrs: { id: sentenceId(i) } }, olderLinkText(b.provider, dateText(b.effectiveAtMs))), action));
        shownOlder.push(b);
        return;
      }
      const fresh = b.status === 'active' && b.fresh;
      if (fresh) freshShown = true;
      const what: Child[] =
        b.status === 'pending'
          ? [`${providerName(b.provider) === 'email' ? 'An email' : 'A Google account'} will be able to open this wallet from ${dateText(b.effectiveAtMs)}.`]
          : fresh
            ? freshText(b)
            : [`A sign-in method was added: ${providerName(b.provider)} on ${dateText(b.effectiveAtMs)}.`];
      items.push(
        d.h(
          'li',
          { class: b.status === 'pending' ? 'banner pending' : 'banner', attrs: { 'data-provider': b.provider, 'data-status': b.status, ...(fresh ? { 'data-fresh': 'true' } : {}) } },
          icon(d, b.status === 'pending' ? 'clock' : 'check-c'),
          d.h('div', { class: 'banner-text' }, d.h('p', { class: 'banner-what', attrs: { id: sentenceId(i) } }, ...what), action),
        ),
      );
    });
    const done = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'banner-done' } }, 'Done');
    done.addEventListener(
      'click',
      once(() => {
        // D875: only Done uses up an older line in this browser. Remove (which may still fail or be abandoned, or be
        // gone back from, D881), the window's own close button, or the app closing the window leaves it to be shown at
        // the next sign-in.
        for (const b of shownOlder) olderShownHere(b);
        // Done means no Remove or Cancel from this screen: tell the vault so it stops waiting. Safe: a Remove or Cancel
        // takes this window away to its confirmation or proof, and only the proof writes this slot's answer; "Go back"
        // writes nothing, so a Done here is the slot's one write (and the relay takes one write per slot anyway).
        const told = banners.some((b) => b.action) ? keepAnswer(slot) : null;
        endFollow();
        settle('done');
        const leave = (): void => (signedIn ? closeOrShare(win, rid, now()) : win.close());
        if (told) {
          done.setAttribute('disabled', '');
          void told.then(leave);
        } else leave();
      }),
    );
    d.show(
      d.h(
        'section',
        { class: 'panel' },
        d.h('h1', {}, title),
        header(),
        text ? alert(d, 'danger', { attrs: { role: 'alert' } }, text) : null,
        items.length > 0 ? d.h('ul', { class: 'banners', attrs: { id: 'link-banners' } }, ...items) : null,
        // D881: where every way to sign in is listed (D874); the older lines' own note says it when they are shown.
        freshShown && older.length === 0 ? d.h('p', { class: 'muted', attrs: { id: 'link-fresh-home' } }, FRESH_TEXT.home) : null,
        older.length > 0 ? d.h('div', { class: 'older-links', attrs: { id: 'link-older' } }, ...older, d.h('p', { class: 'muted' }, OLDER_LINK_NOTE)) : null,
        d.h('div', { class: 'actions' }, done),
      ),
    );
    settle('banners');
  }

  // ---- D881: a banner's Remove (asked first) and Cancel, and what became of them ----

  /** The Remove or Cancel this window started whose outcome is the vault's word in `slot`, if any. */
  function actionAt(slot: number): BannerAction | null {
    const a = ctx.bannerAction ?? null;
    return a && a.slot === slot ? a : null;
  }

  /**
   * Before a Remove: what it costs, in D865's shape and tone ("Remove it" / "Go back"). Go back shows the banners again
   * with nothing written or marked seen (D875: only Done does that).
   */
  function showRemoveConfirm(change: BannerAction, p: FollowProve | PasskeyChangeProve, slot: number, onBack: () => void): void {
    const kind = kindName(change.provider);
    const go = d.h('button', { class: `${BTN.danger} jp-btn-lg`, attrs: { type: 'button', id: 'banner-remove-confirm' } }, CHANGE_TEXT.removeButton);
    const back = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'banner-remove-back' } }, CHANGE_TEXT.backButton);
    let chosen = false;
    go.addEventListener('click', () => {
      if (chosen) return;
      chosen = true;
      go.setAttribute('disabled', '');
      back.setAttribute('disabled', '');
      startChange(change, p, slot, onBack);
    });
    back.addEventListener('click', () => {
      if (chosen) return;
      chosen = true;
      onBack();
    });
    d.show(
      d.h(
        'section',
        { class: 'panel', attrs: { id: 'banner-remove', 'data-provider': change.provider } },
        d.h('h1', {}, CHANGE_TEXT.confirmTitle(kind)),
        header(),
        alert(d, 'danger', { class: 'note', attrs: { role: 'alert', id: 'banner-remove-what' } }, CHANGE_TEXT.confirmWhat(kind)),
        d.h('p', { attrs: { id: 'banner-remove-next' } }, CHANGE_TEXT.later(kind)),
        d.h('p', { class: 'muted', attrs: { id: 'banner-remove-check' } }, change.method === 'google' ? CHANGE_TEXT.checkGoogle : change.method === 'passkey' ? CHANGE_TEXT.checkPasskey : CHANGE_TEXT.checkEmail),
        d.h('div', { class: 'actions stack' }, go, back),
      ),
    );
    notice = 'banner_remove';
    settle('banner_confirm');
  }

  /**
   * The change's proof. The window remembers what it started (the email context, so a Google proof's round trip
   * through /login/callback keeps it), so the vault's next word shows as its outcome. An email proof goes to the
   * address this window just proved, as D864's and D865's do (no retyping); the address screen only when it isn't here.
   */
  function startChange(change: BannerAction, p: FollowProve | PasskeyChangeProve, slot: number, onBack: () => void): void {
    // D1059: the wallet's own passkey proves it, in this click.
    if (p.method === 'passkey') return promptPasskeyChange(change, p, slot, onBack);
    remember({ bannerAction: change });
    if (p.method === 'email' && p.purpose === 'link_change' && validAddress(address)) {
      startAs = { kind: 'link', purpose: 'link_change', commitment: p.commitment };
      sink = { kind: 'answer', slot, as: 'proof' };
      void sendCode();
      return;
    }
    prove(p, slot, 'Confirm it’s you');
  }

  /**
   * D1059 (D1037's pattern): a banner's Cancel or Remove when the wallet's own passkey signed in. In the click (the
   * banner's Cancel, or the confirm screen's "Remove it"), one more prompt for that passkey only, over the challenge
   * this window builds for the action the button names (`linkChangeChallenge`). While the sheet is up: the change's
   * own heading and "Use your passkey." (W2). A closed sheet shows the banners again (or the confirm screen's way
   * back) with nothing sent. The answer goes to the vault as `{passkey}`; its next word is the change's outcome.
   * A passkey that can't be asked here stops it with nothing sent, and the vault is told not to wait.
   */
  function promptPasskeyChange(change: BannerAction, p: PasskeyChangeProve, slot: number, onBack: () => void): void {
    const credentials = deps.credentials === undefined ? webAuthnIn(win as unknown as Parameters<typeof webAuthnIn>[0]) : deps.credentials;
    const rpId = env.passkey?.rpId ?? null;
    const timeout = promptTimeout(p.expiresAtMs, now());
    if (!credentials || !rpId || timeout === null) return passkeyChangeStopped(change, slot, !credentials || !rpId ? 'passkey_unavailable' : 'passkey_expired');
    let challenge: Uint8Array;
    try {
      challenge = linkChangeChallenge(env.signer, ctx.scopeId, p, change.kind);
    } catch {
      return passkeyChangeStopped(change, slot, 'passkey_challenge');
    }
    let call: Promise<Credential | null>;
    try {
      call = credentials.get(getOptions({ rpId, challenge, timeout, allow: base64UrlDecode(p.credentialId) }));
    } catch (e) {
      call = Promise.reject(e);
    }
    busy(change.kind === 'unlink' ? CHANGE_TEXT.removingTitle(kindName(change.provider)) : CHANGE_TEXT.cancellingTitle, CHANGE_TEXT.usePasskey, 'banner_passkey', false);
    notice = 'banner_passkey';
    settle('banner_passkey');
    void call.then(
      (c) => {
        const a = relayAnswer(c, null);
        if (!a) return onBack();
        remember({ bannerAction: change });
        void answer(slot, { passkey: a });
      },
      (e: unknown) => {
        // A closed sheet, no passkey here, its time up: back, to try again or press Done. A set-up fault stops it.
        if (deviceRefusal(e, 'get') === 'security') return passkeyChangeStopped(change, slot, 'passkey_unavailable');
        onBack();
      },
    );
  }

  /** D1059: the passkey couldn't be asked here: nothing was sent; the vault is told not to wait (its `keep`). */
  function passkeyChangeStopped(change: BannerAction, slot: number, code: string): void {
    void keepAnswer(slot);
    showChangeResult(change, code, 'busy');
  }

  /** While the vault makes the change: its own words, not "Signing in". */
  function changeBusy(slot: number, s: EmailStage): boolean {
    // Passkey piece 6-5b: a backup's "Keep this passkey" (C, with D881's "This takes a few seconds…").
    if (keepAt(slot)) {
      busy(REMOVAL_TEXT.stopping, CHANGE_TEXT.working, s, false);
      return true;
    }
    const a = actionAt(slot);
    if (!a) return false;
    busy(a.kind === 'unlink' ? CHANGE_TEXT.removingTitle(kindName(a.provider)) : CHANGE_TEXT.cancellingTitle, CHANGE_TEXT.working, s, false);
    return true;
  }

  /**
   * What became of the change: `code` null when the vault said it was done, else its `stop` code (changeFailure). A
   * failure leaves the banner or line to be shown again at the next sign-in (nothing is marked seen, D875).
   */
  function showChangeResult(change: BannerAction, code: string | null, as?: ChangeFailure): void {
    endFollow();
    const kind = kindName(change.provider);
    const removing = change.kind === 'unlink';
    const app = () => appWords(d, ctx.appName, APP_IN_LINE);
    const say = (tone: 'success' | 'warning', ...text: Child[]) => alert(d, tone, { class: 'note', attrs: { role: tone === 'success' ? 'status' : 'alert', id: 'link-change-what' } }, ...text);
    const advice = (...text: Child[]) => d.h('p', { attrs: { id: 'link-change-advice' } }, ...text);
    const failure = code === null ? null : (as ?? changeFailure(code));
    let title: string;
    let body: (HTMLElement | null)[];
    if (failure === null) {
      title = removing ? CHANGE_TEXT.removedTitle(kind) : CHANGE_TEXT.cancelledTitle;
      body = removing
        ? [
            say('success', CHANGE_TEXT.removedWhat(kind)),
            d.h('p', { attrs: { id: 'link-change-signin' } }, CHANGE_TEXT.signInAgain),
            d.h('p', { attrs: { id: 'link-change-next' } }, CHANGE_TEXT.later(kind)),
            d.h('p', { attrs: { id: 'link-change-advice' } }, CHANGE_TEXT.notYours),
          ]
        : [say('success', CHANGE_TEXT.cancelledWhat(kind)), d.h('p', { attrs: { id: 'link-change-signin' } }, CHANGE_TEXT.signInAgain)];
    } else {
      // Can't tell: the heading says so too (D865's and D864's own headings for the same case).
      title = failure === 'unknown' ? (removing ? CHANGE_TEXT.unknownRemovedTitle : CHANGE_TEXT.unknownCancelledTitle) : removing ? CHANGE_TEXT.notRemovedTitle(kind) : CHANGE_TEXT.notCancelledTitle;
      const nothing = removing ? CHANGE_TEXT.stillOpens(kind) : CHANGE_TEXT.stillWaiting;
      const tryAgain = advice('Close this window, then sign in to ', app(), ' again to try again.');
      switch (failure) {
        case 'not_you':
          // D1059: another passkey than the one that signed in: D1041's line.
          body = [say('warning', nothing, ' ', code === 'passkey_mismatch' ? CHANGE_TEXT.wrongPasskey : CHANGE_TEXT.notYou), change.method === 'google' ? d.h('p', { attrs: { id: 'link-change-why' } }, CHANGE_TEXT.otherGoogle) : null, tryAgain];
          break;
        case 'not_proved':
          body = [say('warning', nothing, ' ', CHANGE_TEXT.notProved[code as string] ?? CHANGE_TEXT.notProved.google!), tryAgain];
          break;
        case 'changed':
          body = [say('warning', CHANGE_TEXT.changed), advice('Close this window, then sign in to ', app(), ' again to see them as they are now.')];
          break;
        case 'busy':
          // A day's limit can be what refused it (links.ts: 100 changes a day per wallet): "later", not "in a few minutes".
          body = [say('warning', nothing, ' ', CHANGE_TEXT.busy), advice('Close this window, then sign in to ', app(), ' again later to try again.')];
          break;
        case 'unknown':
          body = [
            say('warning', removing ? CHANGE_TEXT.unknownRemoved(kind) : CHANGE_TEXT.unknownCancelled),
            removing
              ? advice('Sign in to ', app(), ` again. If the ${kind} still opens this wallet, you’ll see it there with a button to remove it.`)
              : advice('Sign in to ', app(), ' again. If the link is still waiting, you’ll see Cancel this link again.'),
          ];
          break;
      }
      body.push(d.h('p', { class: 'code' }, supportCode(code as string)));
    }
    const close = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'link-change-close' } }, 'Close');
    close.addEventListener('click', () => {
      settle('done');
      // A finished sign-in goes on as it does after Done (D411); a stopped one just closes.
      if (change.signedIn) closeOrShare(win, rid, now());
      else win.close();
    });
    d.show(
      d.h(
        'section',
        { class: 'panel', attrs: { id: 'link-change-result', 'data-kind': change.kind, 'data-outcome': failure ?? 'done' } },
        d.h('h1', {}, title),
        header(),
        ...body,
        d.h('div', { class: 'actions' }, close),
      ),
    );
    notice = code ?? (removing ? 'link_removed' : 'link_cancelled');
    settle('link_changed');
  }

  // ---- D864: the email that waits to join a wallet ----

  /** The other sign-in the waiting screen named ("that Google account"), for the outcome's words. */
  let waitingOther = 'that account';

  /** The panel's close button: ends the follow-up mode and closes the window. */
  /** `share`: the sign-in's own finish, so D411's `at_login` email sheet still comes after it (closeOrShare). */
  function closeButton(id: string, label = 'Close', share = false): HTMLElement {
    const b = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id } }, label);
    b.addEventListener('click', () => {
      endFollow();
      settle('done');
      if (share) closeOrShare(win, rid, now());
      else win.close();
    });
    return b;
  }

  /**
   * The person who just proved this mailbox learns that it is being linked with another sign-in (`n.provider`, the
   * wallet's own: named only by its kind, as the banners do), and since when it will work; Cancel proves the mailbox
   * once more over the vault's `link_change` commitment. The safe default is to cancel: the one who made the link can
   * make it again, while a link nobody here made would let this email open someone else's wallet. A wallet made with
   * a passkey (passkey linking piece 2, D1059 answer 7, D1063) is named "a passkey" ("that passkey" in the results).
   */
  function showLinkWaiting(n: Extract<FollowNotice, { t: 'link_waiting' }>, slot: number): void {
    const google = n.provider === 'google';
    const passkey = n.provider === 'passkey';
    const other = google ? 'a Google account' : passkey ? 'a passkey' : 'another sign-in';
    waitingOther = google ? 'that Google account' : passkey ? 'that passkey' : 'that sign-in';
    const when = dateText(n.effectiveAtMs);
    const cancelB = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'link-cancel' } }, 'Cancel this link');
    const keepB = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'link-keep' } }, 'Keep the link');
    // One choice per screen, however fast the taps (the buttons are disabled too).
    let chosen = false;
    cancelB.addEventListener('click', () => {
      if (chosen) return;
      chosen = true;
      cancelB.setAttribute('disabled', '');
      keepB.setAttribute('disabled', '');
      if (!follow || n.prove.method !== 'email' || n.prove.purpose !== 'link_change') {
        endFollow();
        fatal('Link not cancelled', 'This sign-in can’t cancel the link. Close this window and sign in with this email again.', 'token_invalid');
        return;
      }
      startAs = { kind: 'link', purpose: 'link_change', commitment: n.prove.commitment };
      sink = { kind: 'answer', slot, as: 'proof' };
      // The address this window just proved: the code goes to it again, no retyping.
      if (validAddress(address)) void sendCode();
      else showAddress();
    });
    keepB.addEventListener('click', () => {
      if (chosen) return;
      chosen = true;
      cancelB.setAttribute('disabled', '');
      keepB.setAttribute('disabled', '');
      endFollow();
      d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'The link stays'), header(), d.h('p', {}, `Nothing changed. This email can sign in here from ${when}.`), d.h('p', { class: 'muted' }, 'You can close this window.')));
      settle('done');
      win.close();
    });
    d.show(
      d.h(
        'section',
        { class: 'panel', attrs: { id: 'link-waiting' } },
        d.h('h1', {}, google ? 'A Google account is being linked to this email' : passkey ? LINK_WAITING_PASSKEY_TITLE : 'Another sign-in is being linked to this email'),
        header(),
        alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id: 'link-waiting-what' } }, `This email is being linked with ${other}, so both will open the same ${BRAND.company} wallet. The link starts working on ${when}. Until then, you can’t sign in here with this email.`),
        d.h('p', { attrs: { id: 'link-waiting-advice' } }, 'Didn’t do this? Cancel the link. We’ll send one more code to this email to check it’s you. If you’re not sure, cancel it.'),
        d.h('p', { class: 'muted', attrs: { id: 'link-waiting-keep' } }, `If you linked this email yourself, keep the link. This email opens that wallet from ${when}.`),
        d.h('div', { class: 'actions stack' }, cancelB, keepB),
      ),
    );
    notice = 'link_pending';
    settle('link_waiting');
  }

  /** What became of the cancel (the vault re-read the chain before it said so). */
  function showLinkCancel(n: Extract<FollowNotice, { t: 'link_cancel' }>, slot: number): void {
    // Too late to cancel: the member's own removal is offered here (D865), so the channel stays open for it.
    if (n.outcome !== 'now_active') endFollow();
    const app = () => appWords(d, ctx.appName, APP_IN_LINE);
    const codeLine = n.code ? d.h('p', { class: 'code' }, supportCode(n.code)) : null;
    const passwordAdvice = d.h('p', { attrs: { id: 'link-cancel-advice' } }, 'If you didn’t start this link, change your email password. Someone may have used a code from your mailbox.');
    let body: (HTMLElement | null)[];
    let title: string;
    switch (n.outcome) {
      case 'cancelled':
        title = 'Link cancelled';
        body = [alert(d, 'success', { class: 'note', attrs: { role: 'status', id: 'link-cancel-what' } }, `This email is no longer being linked with ${waitingOther}. Anyone signed in to that wallet will be asked to sign in again.`), passwordAdvice];
        break;
      case 'already_cancelled':
        title = 'This link was already cancelled';
        body = [alert(d, 'success', { class: 'note', attrs: { role: 'status', id: 'link-cancel-what' } }, `This email is no longer being linked with ${waitingOther}. There’s nothing more to do.`), passwordAdvice];
        break;
      case 'now_active':
        title = 'This link can’t be cancelled any more';
        body = [
          alert(d, 'danger', { class: 'note', attrs: { role: 'alert', id: 'link-cancel-what' } }, `The waiting period has ended: this email address and ${waitingOther} now open the same wallet.`),
          d.h('p', { attrs: { id: 'link-cancel-advice' } }, 'If you didn’t set this up, don’t add money to it. Choose Remove this email address below, and change your email password.'),
        ];
        break;
      case 'not_cancelled':
        title = 'The link wasn’t cancelled';
        body = [
          alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id: 'link-cancel-what' } }, 'Nothing changed: the link is still waiting.'),
          d.h('p', { attrs: { id: 'link-cancel-advice' } }, 'Close this window, then sign in to ', app(), ' with this email again to try again.'),
          codeLine,
        ];
        break;
      case 'unknown':
        title = 'We couldn’t check the link';
        body = [
          alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id: 'link-cancel-what' } }, `${BRAND.company} couldn’t be reached, so we can’t tell whether the link was cancelled.`),
          d.h('p', { attrs: { id: 'link-cancel-advice' } }, 'Sign in to ', app(), ' with this email again. If the link is still waiting, you’ll see the button to cancel it again.'),
          codeLine,
        ];
        break;
    }
    let actions: HTMLElement[] = [closeButton('link-cancel-close')];
    if (n.outcome === 'now_active') {
      const removeB = d.h('button', { class: `${BTN.danger} jp-btn-lg`, attrs: { type: 'button', id: 'link-active-remove' } }, 'Remove this email address');
      const closeB = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'link-cancel-close' } }, 'Close');
      closeB.addEventListener('click', () => {
        endFollow();
        settle('done');
        win.close();
      });
      memberMethod = 'email';
      memberOther = waitingOther.replace(/^that /u, '');
      removeB.addEventListener('click', () => showMemberConfirm({ method: 'email', otherAccount: memberOther, canSignIn: false }, slot, () => showLinkCancel(n, slot)));
      actions = [removeB, closeB];
    }
    d.show(
      d.h(
        'section',
        { class: 'panel', attrs: { id: 'link-cancel-result', 'data-outcome': n.outcome } },
        d.h('h1', {}, title),
        header(),
        ...body,
        d.h('div', { class: n.outcome === 'now_active' ? 'actions stack' : 'actions' }, ...actions),
      ),
    );
    notice = n.code ?? n.outcome;
    settle('link_cancelled');
  }

  // ---- D865: an active member's own notice ----

  /**
   * The browser remembers "That was me" for this one link (D865, D961): authOrigin's localStorage, the link's opaque id
   * only. The id is the vault's hash of the wallet's first sign-in, this sign-in and the time the link started working
   * on chain, so another link (a new one of the same pair, or into another wallet) has another id and asks again.
   */
  const KEPT_PREFIX = 'hana.ml.';
  const keptHere = (linkId: string): boolean => {
    try {
      const v = deps.tickets?.getItem(KEPT_PREFIX + linkId);
      return v !== null && v !== undefined;
    } catch {
      return false;
    }
  };
  const keepHere = (linkId: string): void => {
    try {
      deps.tickets?.setItem(KEPT_PREFIX + linkId, String(now()));
    } catch {
      // Storage refused: the next sign-in on this device asks again.
    }
  };

  /**
   * The words for this sign-in and the other one, by method (D961). The page knows the other sign-in by its kind only
   * (the notice carries no address or account name), so it is "an email address" or "a Google account".
   */
  const memberWords = (method: string, rootProvider: string) => memberKindWords(method, rootProvider);

  /**
   * D961 (proposed, awaiting the Tech Lead's ok; replaces D865's words): since the date the link started working,
   * another sign-in (the wallet's first) opens the same wallet as this one; it may not be the user's (the page can't
   * show which one), and anyone who can sign in with it can use the money. Two answers of equal weight: "That was me"
   * goes on with the sign-in and remembers it for this link in this browser (`hana.ml.<linkId>`, as D865's "Don't ask
   * again on this device" did); "Remove this link" (D1071: also for anyone unsure, and for whoever made the link and now
   * wants it gone) goes to the removal's confirmation, which
   * removes nothing until confirmed. A link that may have been made automatically (`how: 'automatic'`) gets a blue box,
   * the likely reason, and "Only I read that email" / "I don't recognise it". No time limit: the notice shows until
   * "That was me" in this browser, however old the link (a hard end would let whoever made the link wait it out).
   */
  function showMemberLink(n: Extract<FollowNotice, { t: 'member_link' }>, slot: number): void {
    if (keptHere(n.linkId)) {
      void answer(slot, { choice: 'keep' });
      return;
    }
    const w = memberWords(n.method, n.rootProvider);
    memberMethod = n.method;
    memberOther = w.other;
    const since = dateText(n.sinceMs);
    const automatic = n.how === 'automatic';
    // D1048: the wallet's passkey was removed (its removal is in force): said so, with its date (the Tech Lead's words).
    const removed = n.rootProvider === 'passkey' ? (n.rootRemoved ?? null) : null;
    const keepLabel = automatic ? 'Only I read that email' : 'That was me';
    const leaveLabel = automatic ? 'I don’t recognise it' : 'Remove this link';
    const wasMeB = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'member-was-me' } }, keepLabel);
    const notMeB = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'member-not-me' } }, leaveLabel);
    const all = [wasMeB, notMeB];
    let chosen = false;
    const go = (f: () => void) => () => {
      if (chosen) return;
      chosen = true;
      for (const b of all) b.setAttribute('disabled', '');
      f();
    };
    notMeB.addEventListener('click', go(() => showMemberConfirm({ method: n.method, otherAccount: w.other, canSignIn: true }, slot, () => showMemberLink(n, slot))));
    wasMeB.addEventListener(
      'click',
      go(() => {
        keepHere(n.linkId);
        void answer(slot, { choice: 'keep' });
      }),
    );
    d.show(
      d.h(
        'section',
        { class: 'panel', attrs: { id: 'member-link', 'data-how': n.how, ...(removed ? { 'data-root': 'removed' } : {}) } },
        d.h('h1', {}, removed ? 'A passkey was removed' : `This ${w.self} and ${w.otherA} open the same wallet`),
        header(),
        alert(
          d,
          automatic ? 'info' : 'warning',
          { class: 'note', attrs: { role: automatic ? 'status' : 'alert', id: 'member-link-what' } },
          removed ? `On ${removalDate(removed.atMs, removed.waitMs)}. Whoever had it may still be able to use this wallet’s money.` : `Since ${since}, ${w.otherA} opens the same wallet as this ${w.self}. It may not be yours: we can’t show which one. Anyone who can sign in with it can use the money in this wallet.`,
        ),
        d.h(
          'p',
          { attrs: { id: 'member-link-advice' } },
          automatic
            ? `This usually happens when that ${w.other} is your own Gmail or Google Workspace address, and only you can read its mail. If so, there’s nothing to do. If not, or you’re not sure, choose ${leaveLabel}. Nothing is removed until you confirm.`
            : `If you linked this ${w.self} to ${w.otherA} yourself and want to keep the link, choose That was me. If not, or you’re not sure, choose ${leaveLabel}. Nothing is removed until you confirm.`,
        ),
        d.h('div', { class: 'actions stack' }, wasMeB, notMeB),
        d.h('p', { class: 'muted', attrs: { id: 'member-link-keep' } }, `If you choose ${keepLabel}, this browser won’t ask about this link again.`),
      ),
    );
    notice = 'member_link';
    settle('member_link');
  }

  /**
   * Before removing (D961's words): what removing does (this sign-in stops opening this wallet; the next sign-in gets a
   * new, empty one) and doesn't do (the wallet and its money stay with the other sign-in; this sign-in's own account
   * isn't affected); then "Yes, remove it", a smaller "Go back", and under them the check that follows. `canSignIn` (the
   * member's own notice, whose sign-in is still waiting): first the risk to money already in the wallet, and "Sign in
   * to move money out", which goes on with the sign-in and stores nothing, so the user is asked again next time (D865's
   * "Not now", moved here). From D864's "can't be cancelled any more" screen the sign-in has already ended, so there is
   * no such button or line. Laid out so every button shows without scrolling in the 480 × 640 sign-in window.
   */
  function showMemberConfirm(c: { method: string; otherAccount: string; canSignIn: boolean }, slot: number, onBack: () => void): void {
    const w = { self: c.method === 'google' ? 'Google account' : 'email address', other: c.otherAccount };
    const go = d.h('button', { class: `${BTN.danger} jp-btn-lg`, attrs: { type: 'button', id: 'member-remove-confirm' } }, 'Yes, remove it');
    const later = c.canSignIn ? d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'member-remove-later' } }, 'Sign in to move money out') : null;
    // A text button under the main ones, so every choice shows without scrolling in the sign-in window.
    const back = d.h('button', { class: 'link', attrs: { type: 'button', id: 'member-remove-back' } }, 'Go back');
    const main: HTMLButtonElement[] = later ? [go, later] : [go];
    const all = [...main, back];
    let chosen = false;
    const once = (f: () => void) => () => {
      if (chosen) return;
      chosen = true;
      for (const b of all) b.setAttribute('disabled', '');
      f();
    };
    go.addEventListener('click', once(() => void answer(slot, { choice: 'remove' })));
    later?.addEventListener('click', once(() => void answer(slot, { choice: 'keep' })));
    back.addEventListener(
      'click',
      once(() => onBack()),
    );
    d.show(
      d.h(
        'section',
        { class: 'panel', attrs: { id: 'member-confirm' } },
        d.h('h1', {}, `Remove this ${w.self} from this wallet?`),
        header(),
        alert(
          d,
          'danger',
          { class: 'note', attrs: { role: 'alert', id: 'member-confirm-what' } },
          `This ${w.self} will stop opening this wallet. Next time you sign in with it, you’ll get a new, empty wallet. This wallet and its money stay with whoever can sign in with that ${w.other}. Your ${c.method === 'google' ? 'Google' : 'email'} account itself is not affected.`,
        ),
        c.canSignIn
          ? d.h('p', { attrs: { id: 'member-confirm-money' } }, `Added money to this wallet? Whoever can sign in with that ${w.other} can take it. Choose Sign in to move money out, send it somewhere only you control, then sign in again to remove it. Don’t add more.`)
          : null,
        d.h('div', { class: 'actions stack' }, ...main),
        d.h('p', { class: 'muted links' }, back),
        d.h('p', { class: 'muted', attrs: { id: 'member-confirm-check' } }, c.method === 'google' ? 'Google will ask you to sign in again to check it’s you.' : 'We’ll send one more code to this email address to check it’s you.'),
      ),
    );
    notice = 'member_confirm';
    settle('member_confirm');
  }

  /** The removal's proof: one more code to the address this window just proved, or Google with the account named. */
  function proveMemberRemove(p: FollowProve, slot: number): void {
    if (p.method === 'email' && p.purpose === 'link_change' && validAddress(address)) {
      startAs = { kind: 'link', purpose: 'link_change', commitment: p.commitment };
      sink = { kind: 'answer', slot, as: 'proof' };
      void sendCode();
      return;
    }
    prove(p, slot, 'Confirm it’s you');
  }

  let memberMethod = 'email';
  let memberOther = 'Google account';

  /** What became of the removal (the vault re-read the chain before it said so). */
  function showMemberRemoved(n: Extract<FollowNotice, { t: 'member_removed' }>): void {
    endFollow();
    const app = () => appWords(d, ctx.appName, APP_IN_LINE);
    const self = memberMethod === 'google' ? 'Google account' : 'email address';
    const codeLine = n.code ? d.h('p', { class: 'code' }, supportCode(n.code)) : null;
    const fresh = d.h('p', { attrs: { id: 'member-removed-next' } }, `If you sign in with this ${self} again, it opens a new, empty wallet of its own.`);
    let title: string;
    let body: (HTMLElement | null)[];
    switch (n.outcome) {
      case 'removed':
        title = `This ${self} was removed`;
        body = [
          alert(d, 'success', { class: 'note', attrs: { role: 'status', id: 'member-removed-what' } }, `This ${self} no longer opens that wallet. Anything in it stays there, with whoever can sign in with that ${memberOther}. Anyone signed in to that wallet will be asked to sign in again.`),
          fresh,
          d.h('p', { attrs: { id: 'member-removed-advice' } }, `If you didn’t set up the link, change your ${self === 'email address' ? 'email' : 'Google'} password.`),
        ];
        break;
      case 'already_removed':
        title = `This ${self} was already removed`;
        body = [alert(d, 'success', { class: 'note', attrs: { role: 'status', id: 'member-removed-what' } }, `This ${self} no longer opens that wallet. There’s nothing more to do.`), fresh];
        break;
      case 'not_removed':
        title = `This ${self} wasn’t removed`;
        body = [
          alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id: 'member-removed-what' } }, `Nothing changed: this ${self} still opens that wallet.`),
          d.h('p', { attrs: { id: 'member-removed-advice' } }, 'Close this window, then sign in to ', app(), ` with this ${self} again to try again.`),
          codeLine,
        ];
        break;
      case 'unknown':
        title = 'We couldn’t check the removal';
        body = [
          alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id: 'member-removed-what' } }, `${BRAND.company} couldn’t be reached, so we can’t tell whether this ${self} was removed.`),
          d.h('p', { attrs: { id: 'member-removed-advice' } }, 'Sign in to ', app(), ` with this ${self} again. If it still opens that wallet, you’ll be asked again.`),
          codeLine,
        ];
        break;
    }
    d.show(d.h('section', { class: 'panel', attrs: { id: 'member-removed', 'data-outcome': n.outcome } }, d.h('h1', {}, title), header(), ...body, d.h('div', { class: 'actions' }, closeButton('member-removed-close'))));
    notice = n.code ?? n.outcome;
    settle('member_removed');
  }

  // ---- piece 6-4: the backup chosen at sign-up (D1038) ----

  /** The passkey step, resumed here once the sign-up's backup is done or skipped; kept (a refusal comes back to it). */
  let signupStep: PasskeyStep | null = null;

  /**
   * Back to the sign-up with the backup's token (null: skipped). The first time the passkey step starts here, from
   * "Backup added." (W17) or "Passkey created" (W9); after the vault refused a backup, the same step goes on. Its
   * "Add email as backup" brings the address screen back here, for another address.
   */
  function signupResume(token: string | null): void {
    clearT(resendTimer);
    clearT(deadlineTimer);
    enter(null);
    remember({ challengeId: null });
    if (signupStep) {
      signupStep.backupDone(token);
      settle('signup_passkey');
      return;
    }
    const s = ctx.signup;
    const credentials = deps.credentials === undefined ? webAuthnIn(win as unknown as Parameters<typeof webAuthnIn>[0]) : deps.credentials;
    const rpId = env.passkey?.rpId ?? null;
    const entry = peekLogin(win.sessionStorage, rid, now());
    if (!s || !credentials || !rpId || !entry) {
      fatal('Sign-in stopped', 'This sign-in has expired or was already used. Start again from the app.', !credentials || !rpId ? 'passkey_unavailable' : 'login_timeout');
      return;
    }
    signupStep = startPasskeyStep({
      d,
      win,
      api,
      credentials,
      saved: deps.tickets,
      rpId,
      session: { signer: env.signer, scopeId: ctx.scopeId, sessionPublicKey: ctx.sessionPublicKey, expiresAtMs: ctx.expiresAtMs, keyIndex: ctx.keyIndex, maxUses: ctx.maxUses, salt: ctx.salt, passkeyExpiresAtMs: s.passkeyExpiresAtMs },
      relayId: rid,
      followKey: null,
      takeEntry: () => takeKeys(),
      header: () => signInHeader(),
      appName: ctx.appName,
      signals,
      // A refused backup’s "Add email as backup": this page’s address screen again (the same purpose and commitment).
      signupBackup: true,
      toBackup: () => {
        showAddress();
        return true;
      },
      // Any other notice: this page's follow-up mode, in place, from that slot (copies: the step zeroes its own).
      handOff: ({ relayKey, followKey, next, ahead }) => {
        follow = { relayKey: Uint8Array.from(relayKey), followKey: Uint8Array.from(followKey) };
        readAhead.set(next, ahead);
        void readNotice(next);
        return true;
      },
      resume: { made: { id: base64UrlDecode(s.id), alg: s.alg, key: base64UrlDecode(s.key) }, deviceBound: s.deviceBound, backup: token },
      now,
      perfNow,
      setTimeout: setT,
      startedAt: entry.createdAt,
    });
    settle('signup_passkey');
  }

  // ---- passkey piece 6-5b: a backup meets its wallet's waiting removal (docs/passkey-spec.md 6.5, F) ----

  /** The "Keep this passkey" this window started whose outcome is the vault's word in `slot`, if any. */
  function keepAt(slot: number): RemovalKeep | null {
    const k = ctx.removalKeep ?? null;
    return k && k.slot === slot ? k : null;
  }

  /** I's code for a check that didn't finish, as the vault would name it (Google's own codes are never shown). */
  const notProvedCode = (k: RemovalKeep, error: string): string => (k.method === 'email' && Object.hasOwn(CHANGE_TEXT.notProved, error) && error !== 'google' ? error : k.method === 'google' ? 'google_not_proved' : 'email_cancelled');

  /**
   * Before the wallet opens: the removal's date and who asked (F when this sign-in did, else D1017's line 6), "Keep
   * this passkey" when the vault offers its proof, and Continue (W11: sign in, the removal left waiting). Keep's check
   * is said under the buttons in D881's words; nothing is sent until the fresh sign-in is done.
   */
  function showRemovalWaiting(n: Extract<FollowNotice, { t: 'removal_waiting' }>, slot: number): void {
    const date = removalDate(n.effectiveAtMs, n.waitMs);
    const line = n.self ? `${REMOVAL_TEXT.askedSelfStart}${date}.` : `${REMOVAL_TEXT.waitingStart}${date}${REMOVAL_TEXT.waitingEnd}`;
    const p = n.prove ?? null;
    const keepB = p ? d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'removal-keep' } }, REMOVAL_TEXT.keep) : null;
    const goB = d.h('button', { class: `${p ? BTN.secondary : `primary ${BTN.primary}`} jp-btn-lg`, attrs: { type: 'button', id: 'removal-continue' } }, REMOVAL_TEXT.continue);
    const all = keepB ? [keepB, goB] : [goB];
    let chosen = false;
    const once = (f: () => void) => () => {
      if (chosen) return;
      chosen = true;
      for (const b of all) b.setAttribute('disabled', '');
      f();
    };
    goB.addEventListener('click', once(() => void answer(slot, { choice: 'keep' })));
    if (keepB && p) {
      keepB.addEventListener(
        'click',
        once(() => {
          // The stop's outcome is the vault's next word, also after the proof's Google round trip.
          remember({ removalKeep: { slot: slot + 2, method: p.method, effectiveAtMs: n.effectiveAtMs, waitMs: n.waitMs } });
          if (p.method === 'email' && p.purpose === 'link_change' && validAddress(address)) {
            startAs = { kind: 'link', purpose: 'link_change', commitment: p.commitment };
            sink = { kind: 'answer', slot, as: 'proof' };
            void sendCode();
            return;
          }
          prove(p, slot, 'Confirm it’s you');
        }),
      );
    }
    d.show(
      d.h(
        'section',
        { class: 'panel', attrs: { id: 'removal-waiting', 'data-asked': n.self ? 'self' : 'other' } },
        d.h('h1', {}, 'Signing in'),
        header(),
        alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id: 'removal-waiting-what' } }, line),
        d.h('div', { class: 'actions stack' }, ...all),
        p ? d.h('p', { class: 'muted', attrs: { id: 'removal-waiting-check' } }, p.method === 'google' ? CHANGE_TEXT.checkGoogle : CHANGE_TEXT.checkEmail) : null,
      ),
    );
    notice = 'removal_waiting';
    settle('removal_waiting');
  }

  /**
   * The vault couldn't tell whether the passkey's removal waits (its NEAR providers differ, or one didn't answer):
   * said in the removal set's own title (O), with Continue (the sign-in goes on; nothing can be stopped from here).
   */
  function showRemovalUnchecked(slot: number): void {
    const goB = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'removal-continue' } }, REMOVAL_TEXT.continue);
    let chosen = false;
    goB.addEventListener('click', () => {
      if (chosen) return;
      chosen = true;
      goB.setAttribute('disabled', '');
      void answer(slot, { choice: 'keep' });
    });
    d.show(d.h('section', { class: 'panel', attrs: { id: 'removal-unchecked' } }, d.h('h1', {}, REMOVAL_TEXT.unknownTitle), header(), d.h('div', { class: 'actions stack' }, goB)));
    notice = 'removal_unchecked';
    settle('removal_unchecked');
  }

  /**
   * The vault's word on "Keep this passkey". Only the outcome of the stop this window started is shown: any other
   * `passkey_removal` (another action, or none started here) ends the sign-in.
   */
  function showRemovalResult(n: Extract<FollowNotice, { t: 'passkey_removal' }>, slot: number): void {
    const k = keepAt(slot);
    if (!k || n.action !== 'keep') {
      const told = keepAnswer(slot, { error: 'passkey_unavailable' });
      endFollow();
      fatal('Sign-in stopped', 'This sign-in couldn’t be read. Start again from the app.', 'passkey_removal_mismatch');
      void told;
      return;
    }
    drawRemovalResult(n, k, slot);
  }

  /**
   * What became of the stop, in the removal flow's words (D1027: E, G to O; D881's for H, M, N and the advice). `slot`:
   * the vault's notice, which Close answers `{choice: 'keep'}` (the sign-in goes on); null when the vault's word never
   * came (this window can't go on: Close closes it).
   */
  function drawRemovalResult(r: { outcome: 'done' | 'none' | 'refused' | 'late' | 'unknown'; code?: string; effectiveAtMs?: number; waitMs?: number }, k: RemovalKeep, slot: number | null): void {
    // Shown once: the vault's later words are the sign-in's own.
    if (slot !== null) remember({ removalKeep: null });
    else endFollow();
    const app = () => appWords(d, ctx.appName, APP_IN_LINE);
    const say = (tone: 'success' | 'warning', ...text: Child[]) => alert(d, tone, { class: 'note', attrs: { role: tone === 'success' ? 'status' : 'alert', id: 'removal-result-what' } }, ...text);
    const advice = (...text: Child[]) => d.h('p', { attrs: { id: 'removal-result-advice' } }, ...text);
    // The removal's date as the vault read it after the stop, or as the notice that offered it said.
    const at = r.effectiveAtMs ?? k.effectiveAtMs;
    const wait = r.waitMs ?? k.waitMs;
    let title: string;
    let body: (HTMLElement | null)[];
    switch (r.outcome) {
      case 'done':
        title = REMOVAL_TEXT.stoppedTitle;
        body = [say('success', REMOVAL_TEXT.stillWorks), d.h('p', { attrs: { id: 'removal-result-devices' } }, CHANGE_TEXT.signInAgain)];
        break;
      case 'none':
        title = REMOVAL_TEXT.notStoppedTitle;
        body = [say('success', REMOVAL_TEXT.nothingToStop)];
        break;
      case 'late':
        title = REMOVAL_TEXT.notStoppedTitle;
        body = [say('warning', `${REMOVAL_TEXT.tooLateStart}${removalDate(at, wait)}`)];
        break;
      case 'unknown':
        title = REMOVAL_TEXT.unknownTitle;
        body = [say('warning', REMOVAL_TEXT.unknownStopped)];
        break;
      default: {
        // G, with the date line a failed stop always adds, then H, I, M or N and D881's advice.
        title = REMOVAL_TEXT.notStoppedTitle;
        const failure = passkeyRemovalFailure(r.code ?? '');
        const still = d.h('p', { attrs: { id: 'removal-result-date' } }, `${REMOVAL_TEXT.stillStopsStart}${removalDate(at, wait)}.`);
        const again = advice('Close this window, then sign in to ', app(), ' again to try again.');
        switch (failure) {
          case 'not_you':
            body = [still, say('warning', REMOVAL_TEXT.notYou), k.method === 'google' ? d.h('p', { attrs: { id: 'removal-result-why' } }, CHANGE_TEXT.otherGoogle) : null, again];
            break;
          case 'not_proved':
            body = [still, say('warning', CHANGE_TEXT.notProved[r.code as string] ?? (CHANGE_TEXT.notProved.google as string)), again];
            break;
          case 'changed':
            body = [still, say('warning', CHANGE_TEXT.changed), advice('Close this window, then sign in to ', app(), ' again to see them as they are now.')];
            break;
          default:
            body = [still, say('warning', REMOVAL_TEXT.busy), advice('Close this window, then sign in to ', app(), ' again later to try again.')];
        }
      }
    }
    if (r.code) body.push(d.h('p', { class: 'code' }, supportCode(r.code)));
    const close = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'removal-result-close' } }, REMOVAL_TEXT.close);
    let pressed = false;
    close.addEventListener('click', () => {
      if (pressed) return;
      pressed = true;
      close.setAttribute('disabled', '');
      // Go on signing in: the window closes itself when the vault lets it go. Without the vault's word: just close.
      if (slot !== null) return void answer(slot, { choice: 'keep' });
      settle('done');
      win.close();
    });
    d.show(d.h('section', { class: 'panel', attrs: { id: 'removal-result', 'data-outcome': r.outcome } }, d.h('h1', {}, title), header(), ...body, d.h('div', { class: 'actions' }, close)));
    notice = r.code ?? `removal_${r.outcome}`;
    settle('removal_result');
  }

  // ---- start ----

  // Follow-up mode after a Google leg (/login/callback stored the vault's next notice slot), or after a passkey's answer
  // (piece 6-2: /login read that notice already and hands it over, `ahead`). It needs no email issuer: a passkey
  // sign-in reaches it in an env without one too.
  const entry = peekLogin(win.sessionStorage, rid, now());
  if (entry?.next !== undefined) {
    const taken = takeLogin(win.sessionStorage, rid, now());
    if (!taken?.followKey) {
      if (taken) zeroTaken(taken);
      fatal('Sign-in stopped', 'This sign-in has expired or was already used. Start again from the app.', 'login_timeout');
      return page;
    }
    follow = { relayKey: taken.relayKey, followKey: taken.followKey };
    const next = taken.next ?? 2;
    if (taken.ahead) readAhead.set(next, taken.ahead);
    setMark(deps, EMAIL_PAGE_MARKS.follow);
    void readNotice(next);
    return page;
  }
  if (!env.emailIssuerUrl) {
    void abandon('email_unavailable', 'Sign-in stopped', 'Email sign-in isn’t set up here.', 'config_mismatch');
    return page;
  }
  // D341: back after a cancel on Google's screen (/login/callback parked the login's keys for this screen).
  if (entry?.cancelled) {
    const taken = takeLogin(win.sessionStorage, rid, now());
    if (!taken?.followKey) {
      if (taken) zeroTaken(taken);
      fatal('Sign-in stopped', 'This sign-in has expired or was already used. Start again from the app.', 'login_timeout');
      return page;
    }
    held = taken;
    if (pastDeadline()) return page;
    armHeld(taken.relayKey);
    if (taken.back === 'case_b') showGoogleWallet(taken.offer ?? null, true, taken.passkeyRoot === true && !!env.passkey);
    else showChooser();
    return page;
  }
  if (pastDeadline()) return page;
  // Back from Google's screen (the browser's own Back), in an app without email sign-in: no address step to show.
  if (!emailOffered) {
    fatal('Sign-in stopped', 'This sign-in has expired or was already used. Start again from the app.', 'login_timeout');
    return page;
  }
  deadlineTimer = setT(() => {
    if (stage !== 'done' && stage !== 'error' && stage !== 'relaying' && !follow) pastDeadline();
  }, Math.max(0, deadlineAt - now()));
  showAddress();
  return page;
}
