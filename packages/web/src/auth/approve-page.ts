// `GET {authOrigin}/approve` (docs/batch-b-spec.md "Approval flow" and "Consent"): the approval popup. It talks only to
// the app's vault on vaultOrigin, decodes every request's bytes itself, and answers with a digest computed from
// exactly what it rendered (the approval digest, or the consent digest for the auto-approve consent screen), so the
// vault signs only what the user saw. Approve and Allow are guarded (approve-guard.ts). After an answer it waits up to
// 15 s for a follow-up request, then says bye and closes; meanwhile it says what the answer did, counting down the time
// left, with Close now (D471). D1054: it says "Approved" / "Allowed" only on the vault's word (hana:approve-answered
// `approved`, from a vault that said it gives one, hana:approve-confirms); otherwise (the request ended, the partner
// page or the vault verifiably gone) "Not approved" (NOT_APPROVED_TEXT); D1055: a vault merely silent past
// ANSWER_WAIT_MS gets "Still checking" (STILL_CHECKING_TEXT) and the wait goes on. D1064: the vault gives its word on
// an Allow only once the consent is saved; `not_recorded` (it couldn't be) gets "Not allowed" (NOT_ALLOWED_TEXT,
// the lines a Don't allow shows). An older vault, which
// never says so, gets the answered screen as before. The vault closes the window (hana:approve-close) when a request
// on show reaches its 5 min with nothing after it.
//
// Opener modes (D99):
//   vault    /approve                          opened by the vault's launcher; the vault is window.opener
//   partner  /approve?from=partner&v=<frame>   opened by the SDK on the partner page, in the user's click; the vault
//                                              is window.opener.frames[v], authenticated as the login popup does it:
//                                              event.origin === vaultOrigin, event.source === opener.frames[v], and
//                                              that frame's parent is the opener
// Either way it accepts requests and hana:approve-close only from that authenticated vault, never from the partner
// page that holds this window, and posts only to the vault (targetOrigin vaultOrigin). A partner-opened popup shows
// nothing for LOADING_DELAY_MS (an auto-approved or refused request closes it before that, so it barely flashes), and
// closes itself if no request arrives within ADOPT_TIMEOUT_MS.
//
// One request is on screen at a time. If the vault sends another (a different id) while one is still unanswered, the
// one on screen is rejected first (approve-result approved: false, or consent-result allowed: false, with its own
// digest), so the vault never waits on an id the user can no longer answer; the new one needs its own guarded Approve.
// The same id sent again (the vault re-sending what is on show) is rendered again, which also resets the guard.
//
// D1155: the page going away (`pagehide`, a close or a reload alike) answers nothing. The vault rejects a request whose
// window it sees closed (4001) and sends a reloaded window, on its hello, the request it had on show.
//
// D411, D442: a request with `emailShared` shows "Email shared with {App} · Stop sharing" on the account line (the
// popup's account view, until Hana Home): the click posts `hana:email-revoke`, and the vault's `hana:email-revoked`
// says whether it worked. It changes nothing about the request on screen.
import {
  type ApprovalDigestInput,
  DecodeError,
  type OwnAddresses,
  type WindowMessage,
  approvalDigest,
  bytesEqual,
  consentDigest,
  ownAddressesOf,
  suiWholeCoinOf,
  parseWindowMessage,
  type FrameSite,
  SUI_MAINNET_CHAIN_IDENTIFIER,
  from0xHex,
} from '@hana-id/core';
import { type DecodedApproval, type OwnSpender, decodeApprovalRequest, decodeEarlyMessage, shortId, sodaxReviewedReading } from '@hana-id/core/decode';
import { type AutoApprovePolicyV1, type AutoApproveReason, policyId, validateAutoApprovePolicy } from '@hana-id/core/policy';
import { BRAND } from '@hana-id/brand';
import type { HanaEnv } from '../hana-env.ts';
import { WINDOW_REVIEWED_PROGRAMS, WINDOW_REVIEW_NOTES } from './reviewed-list.ts';
import { ApproveGuard, GUARD_DELAY_MS, type GuardInput, guardInputOf } from './approve-guard.ts';
import { type Dom, appWords, dom, errorView, frameNote, originText, row, rows, spokenText, tileRoom } from './dom.ts';
import { APP_IN_LINE, appAtStart, appInLine, appTitle, shownAppName } from './app-name.ts';
import { GuardHint, coarsePointer, quietly } from './guard-hint.ts';
import { appTile, askerTile } from './logo.ts';
import { NEW_CONTENT_MS, accountBar, approveSpinner, type EarlyLayout, earlyLayout, greyHeader, keepPlace, keptLine } from './early-layout.ts';
import { type GestureCheck, type PageWindow, VAULT_FRAME_NAME, childFrame, fromPartnerVault, isFramed, isUserGesture } from './page-window.ts';
import { DETAILS_LABELS, RED_REASON_ID, fullId, renderApproval, testAppNoteKind, watchOverflowing } from './render-approval.ts';
import { windowLabelDocuments } from './render-labels.ts';
import { lettersOnly } from './render-marks.ts';
import { renderConsent } from './render-consent.ts';
import { sharedWalletLine } from './shared-wallet.ts';
import { BTN, alert, icon, reservedLine } from './ui.ts';
import { type PreviewFetch, type WindowPreview, mainnetDemoPreviewWanted, mainnetPreviewChains, previewChains, windowMainnetPreviewSource, windowPreview, windowPreviewSource } from './preview/window-preview.ts';
import { type SolanaWindowSources, solanaWindowDemoBuild, solanaWindowPreview, solanaWindowSources } from './preview/solana-test-run.ts';
import { type SuiWindowSources, suiWindowPreview, suiWindowSources } from './preview/sui-test-run.ts';
import { solanaTokenCheck } from './preview/solana-token-check.ts';
import { solanaDepositCheck } from './preview/solana-deposit-check.ts';
import { suiTokenCheck } from './preview/sui-token-check.ts';
import type { SolanaTestRunSource } from '@hana-id/core/solana-preview';
import type { SuiTestRunSource } from '@hana-id/core/sui-preview';
import type { PreviewSource } from '@hana-id/core/evm-preview';
import { type DemoAssessment, MAINNET_DEMO, type MainnetDemoConfig, assessMainnetDemo, demoNetworkOf, demoSodaxSpenders, demoSodaxView, fixedMainnetDemoPrices, formatUsd, mainnetDemoConfig, parseMainnetDemoPrices, SODAX_SONIC_OWN_WALLET_NAME, sodaxSonicRouterWallet, sonicOwnRouterWalletSpender, sonicPreviewTarget } from '@hana-id/core/mainnet-demo';
import { MAINNET_DEMO_SONIC_CHAIN_ID } from '@hana-id/core/demo-config';

/** How long the popup waits for a follow-up request after an answer before it closes. */
/** The account line's chain names. */
const ACCOUNT_CHAIN_NAMES = { stellar: 'Stellar', evm: 'Ethereum-style', near: 'NEAR', solana: 'Solana', sui: 'Sui' } as const;

/**
 * The account line (D859): "Your account: 6e5e4e…f350 (NEAR)", the short form only, hidden from screen readers, which
 * read the whole account in the details' first row (where a sighted user finds it too).
 */
export const accountLine = (d: Dom, chain: keyof typeof ACCOUNT_CHAIN_NAMES, address: string): HTMLElement => d.h('p', { class: 'account' }, 'Your account: ', ...accountValue(d, chain, address));

/**
 * The account's value (D974: the window's "Your account" row, among the network and the fee): the short form, hidden
 * from screen readers, which read the whole account; the chain after it. The details' first row has it whole.
 */
export const accountValue = (d: Dom, chain: keyof typeof ACCOUNT_CHAIN_NAMES, address: string): HTMLElement[] => [
  d.h('code', { class: 'mono short-id own-account', attrs: { 'aria-hidden': 'true' } }, shortId(address)),
  d.h('span', { class: 'sr-only' }, ` ${address}`),
  d.h('span', { class: 'account-chain' }, ` (${ACCOUNT_CHAIN_NAMES[chain]})`),
];

/**
 * The details' Copy for the user's own account (D876): the button, its name for screen readers, and what it says after
 * a press. The clipboard gets the account exactly (nothing secret: the account is public).
 */
export const COPY_ACCOUNT_TEXT = Object.freeze({
  button: 'Copy',
  name: 'Copy your account',
  copied: 'Copied',
  failed: 'Couldn’t copy. Select your account above and copy it yourself.',
});
/** How long "Copied" stays beside the button. */
export const COPIED_MS = 3000;

/** The Clipboard API's write, the only part of it this page uses. Never read. */
export interface ApproveClipboard {
  writeText(text: string): Promise<void>;
}

/** `navigator.clipboard` when this browser has the Clipboard API's write here, else null. */
function browserClipboard(): ApproveClipboard | null {
  try {
    const c = (globalThis as { navigator?: { clipboard?: Partial<ApproveClipboard> } }).navigator?.clipboard;
    return c && typeof c.writeText === 'function' ? (c as ApproveClipboard) : null;
  } catch {
    return null;
  }
}

export const KEEP_OPEN_MS = 15_000;
/**
 * D1054, D1055: how long the window shows nothing new while it waits for the vault's word on an Approve or Allow
 * (hana:approve-answered) from a vault that said it gives one (hana:approve-confirms). Past this it says it is still
 * checking (STILL_CHECKING_TEXT) and keeps waiting: silence is never taken as "not approved", since a vault whose
 * tab was suspended can still take the answer and sign when it wakes.
 */
export const ANSWER_WAIT_MS = 3_000;
/**
 * D1055 (the Tech Lead's wording of 2026-12-14): what the window says while a confirming vault has not answered yet,
 * around the app's name ("Still checking. See {App}.").
 */
/**
 * D1055: while it waits for a confirming vault, how often the window checks whether the vault is gone (the opener
 * closed or missing, its vault frame no longer there; a suspended tab is not gone), to say "Not approved" then.
 */
export const VAULT_CHECK_MS = 1_000;
export const STILL_CHECKING_TEXT = Object.freeze({ heading: 'Still checking', line: ['See ', '.'] as const });
/**
 * D1054 (the Tech Lead's wording of 2026-12-14): what the window says when an Approve or Allow was not taken: only on
 * the vault's own `rejected`, or with no vault to take it (the opener closed, its vault frame gone, the post failing;
 * D1055: never for a vault that is merely silent). The same for every request and the consent screen.
 */
export const NOT_APPROVED_TEXT = Object.freeze({ heading: 'Not approved', line: 'This request took too long. Nothing was sent or approved.' });
/**
 * What the consent screen says when automatic approvals were not turned on: after Don't allow, and (D1064) after an
 * Allow the vault could not save (hana:approve-answered `not_recorded`).
 */
export const NOT_ALLOWED_TEXT = Object.freeze({ heading: 'Not allowed', line: 'Automatic approvals weren’t turned on.' });
/** A partner-opened popup that no request reaches within this long says bye and closes (vault approvals.ts LATE_CLOSE_MS). */
export const ADOPT_TIMEOUT_MS = 8_000;
/** A partner-opened popup stays blank this long before it says it is loading, so an instant close barely shows. */
export const LOADING_DELAY_MS = 600;
/**
 * Quiet sign-in (D1009): what a window opened while the wallet loads says until the request can be drawn (approved by
 * the Tech Lead on 2026-12-10). No button, nothing of a request.
 */
export const WAIT_TEXT = Object.freeze({ loading: 'Almost ready…', slow: 'Taking a bit longer…' });
/**
 * The longest a window holds its adopt timeout for a loading sign-in: a little over a sign-in's own limit
 * (LOGIN_PENDING_MS, 5 minutes), so a vault that went away without a word still leaves no window behind.
 */
export const WAIT_HOLD_MS = 330_000;

export type ApproveOpenerMode = { mode: 'vault' } | { mode: 'partner'; vaultFrame: string };

/** The opener mode from the query: none (vault), or exactly `from=partner&v=<vault frame name>`; null otherwise. */
export function approveOpenerMode(search: string): ApproveOpenerMode | null {
  const q = new URLSearchParams(search);
  const keys = [...q.keys()];
  if (keys.length === 0) return { mode: 'vault' };
  if (keys.length !== 2 || q.getAll('from').length !== 1 || q.getAll('v').length !== 1) return null;
  const v = q.get('v') as string;
  return q.get('from') === 'partner' && VAULT_FRAME_NAME.test(v) ? { mode: 'partner', vaultFrame: v } : null;
}

/**
 * Why the vault didn't approve a request automatically (the matcher's reason code, policy/match.ts, unchanged), in plain
 * words (D853): one short reason after "Why: ".
 */
export const AUTO_APPROVE_REASON_TEXT: Readonly<Record<AutoApproveReason, string>> = Object.freeze({
  never_covered: 'this kind of request always needs your approval',
  no_policy_section: 'what you allowed doesn’t cover this network',
  decode_failed: `${BRAND.company} couldn’t fully read it`,
  network_not_listed: 'what you allowed doesn’t cover this network',
  chain_not_listed: 'what you allowed doesn’t cover this network',
  fee_bump: 'it pays the network fee for something else, which always needs your approval',
  unsupported_envelope: `${BRAND.company} can’t check this kind of request automatically`,
  fee_too_high: 'the network fee is higher than you allowed',
  source_not_self: 'it isn’t sent from your account',
  operation_not_allowed: 'it does something you didn’t allow',
  account_control: 'it changes who controls your account, which always needs your approval',
  asset_not_listed: 'it uses money or a token you didn’t allow',
  contract_creation: 'it creates a new program',
  contract_not_listed: 'it uses a program you didn’t allow',
  function_not_listed: 'it asks for an action you didn’t allow',
  selector_not_listed: 'it asks for an action you didn’t allow',
  calldata_mismatch: 'it doesn’t match the action you allowed',
  address_not_allowed: 'it involves an account you didn’t allow',
  opaque_bytes: `it carries information ${BRAND.company} can’t check`,
  unsupported_argument: `it has a detail ${BRAND.company} can’t check`,
  decoder_unavailable: `${BRAND.company} can’t check this app’s requests yet`,
  decoder_refused: `${BRAND.company}’s check refused it`,
  typed_data_not_listed: 'this kind of signature isn’t one you allowed',
  value_too_high: 'the amount is more than you allowed each time',
  value_plus_fee_too_high: 'the amount plus the network fee is more than you allowed each time',
  daily_value_exceeded: 'it would go over today’s amount limit',
  daily_count_reached: 'today’s limit of automatic approvals is reached',
});

/**
 * Shown on every request and consent screen of a pk_test_ app (docs/decisions.md D39): its keys come from the testnet
 * MPC, so the vault refuses mainnet requests from it before they reach this popup.
 */
/** Beside the Support ID on the request screen (batch C15). */
export const SUPPORT_ID_HINT = 'Give this code to the app’s support if they ask; it doesn’t show your account or email.';
/** The account line's email sharing note (D442). */
/** `app` is the shown name (app-name.ts `shownAppName`): "This app" or "this app" when the window doesn't show it (D970). */
export const EMAIL_SHARED_TEXT = {
  line: (app: string) => `Your email is shared with ${appInLine(app)}.`,
  stopped: (app: string) => `Stopped. ${appAtStart(app)} no longer gets your email from ${BRAND.company}; it may keep the address it already received, so ask ${appInLine(app)} to delete it.`,
  failed: `${BRAND.company} couldn’t stop sharing. Try again.`,
};
/** The note about the test keys, under "More details" of a request on a mainnet (the keys come from the testnet MPC). */
// D974's second pass: it was "…with keys from {Journear}'s test system, which can be reset or broken…".
export const MAINNET_DEMO_WHY = `This test app uses real money with ${BRAND.company}’s test keys, which can be reset or broken. Use small amounts only.`;

// It claims no more than holds (review of PR 80): a test app's relayed NEAR approval could still run on the real
// network if the account exists there with the same key (D729's accepted residual), and the advice covers that case.
// D974: it was "This app is a test version, so it works only with test money. Don’t keep real money in this account."
// The test-app badge (2026-12-08): on a request window it is in view, word for word, on a relayed NEAR call
// (where it is that caution, after the security review of PR 232); in the fold ("More details"), word for word, on a
// request limited to test money and on one the window can't read; the consent window keeps it in view, as before.
export const TEST_APP_NOTE = 'Test app: test money only. Don’t keep real money in this account.';
/**
 * The test-app badge (2026-12-08; its word "Sandbox" chosen by the Tech Lead that day: "sandbox/testnet is mainly
 * tested internally and not real users"): a small quiet badge after the app's name in the request window's header, on
 * every request window of a test app, in place of the long test-app notes. It has words (never colour alone); screen
 * readers hear `name` in its place, which starts with the word shown (so speech matches what is seen), names Journear
 * Passport as the one that put it there (after the security review of PR 232: an app's name may not hold "Journear"
 * nor the badge's words, console-core `appNameProblem`, so no name can sound like it), and says only what is true for
 * this request: "test money only" only on a request limited to test money with the real-money demo off. Passport
 * Home's app rows say the same word (home-page.ts `TEST_APP_WORD`).
 */
export const TEST_APP_BADGE = Object.freeze({
  text: 'Sandbox',
  name: Object.freeze({
    testMoney: `Sandbox, marked by ${BRAND.product}: test app, test money only`,
    notOnlyTest: `Sandbox, marked by ${BRAND.product}: test app, don’t keep real money in this account`,
    demo: `Sandbox, marked by ${BRAND.product}: test app with ${BRAND.company}’s real-money demo`,
  }),
});
/**
 * In the fold, for a test app with the real-money demo on (D428), in place of `TEST_APP_DEMO_NOTE` in view: the same
 * facts, shorter (what the demo signs, its limit, that it always asks, other real networks refused, test keys).
 */
export const TEST_APP_DEMO_DETAILS = `Test app with ${BRAND.company}’s real-money demo on: real-money requests on Base, Arbitrum and Stellar, up to ${formatUsd(MAINNET_DEMO.txCapUsdMicros)} each, always ask you first. Other real networks are refused. Its keys are test keys, so keep only small amounts in this account.`;
/**
 * Who may spend an approval to the user's own Sodax wallet on Sonic (the approval before a bridge from Sonic), in the
 * "What changes" card's "Who can spend it" row, under the vault's Sonic switch.
 */
export const OWN_ROUTER_WALLET_NAME = SODAX_SONIC_OWN_WALLET_NAME;
/** TEST_APP_DEMO_DETAILS with Sonic in its list of networks, under the vault's Sonic switch. */
export const TEST_APP_DEMO_DETAILS_WITH_SONIC = `Test app with ${BRAND.company}’s real-money demo on: real-money requests on Base, Arbitrum, Sonic and Stellar, up to ${formatUsd(MAINNET_DEMO.txCapUsdMicros)} each, always ask you first. Other real networks are refused. Its keys are test keys, so keep only small amounts in this account.`;
/**
 * The note for a test app's typed data that names no network (D886): the plain note's "works only with test money"
 * would be untrue next to the amber line saying the signature may work on any network. (A message or raw signing says
 * it in the window's own network note, since D1007 piece 1 in the fold for a message it reads: render-approval.ts
 * `noNetworkFold`.)
 */
// D974's second pass: it began "This app is a test version, but…".
export const TEST_APP_NOT_ONLY_TEST_NOTE = 'Test app, but this signature isn’t limited to test money. Don’t keep real money in this account.';
/**
 * The same note with the real-money demo on (after the security review of PR 232): "Don’t keep real money"
 * would be untrue advice where the demo lets the account hold small real amounts, so it gives the demo's own advice.
 * Before the badge such a window had `TEST_APP_DEMO_NOTE` in view, which said nothing about this signature.
 */
export const TEST_APP_DEMO_NOT_ONLY_TEST_NOTE = 'Test app, but this signature isn’t limited to test money. Keep only small amounts in this account.';
/**
 * The same note for a test app with the mainnet demo on (D428), where the first one would be false: what the demo
 * signs, that it always asks, and that the custody is still test custody. Since the test-app badge (2026-12-08)
 * the consent window shows it, and a request window only for a relayed NEAR call (its caution there, D729);
 * any other request window has the badge and `TEST_APP_DEMO_DETAILS` in its fold.
 */
export const TEST_APP_DEMO_NOTE = `This app is a test version with ${BRAND.company}’s real-money demo on. Besides test money, ${BRAND.product} approves real-money requests on Base, Arbitrum and Stellar here, up to ${formatUsd(MAINNET_DEMO.txCapUsdMicros)} each. Those always ask you first and are never approved automatically. Other real networks are refused. The keys are test keys that can be reset or lost, so keep only small amounts in this account.`;
/** TEST_APP_DEMO_NOTE with Sonic in its list of networks, under the vault's Sonic switch. */
export const TEST_APP_DEMO_NOTE_WITH_SONIC = `This app is a test version with ${BRAND.company}’s real-money demo on. Besides test money, ${BRAND.product} approves real-money requests on Base, Arbitrum, Sonic and Stellar here, up to ${formatUsd(MAINNET_DEMO.txCapUsdMicros)} each. Those always ask you first and are never approved automatically. Other real networks are refused. The keys are test keys that can be reset or lost, so keep only small amounts in this account.`;
/**
 * The out-of-policy note's first sentence, around the app's name (D853): its automatic approvals didn't cover this one,
 * so the user checks it. D974's second pass: it was "{App} usually signs these without asking, but this one is outside
 * what you allowed, so please check it yourself."; "Auto-approve" is the paused line's word for the same thing (D971).
 */
export const OUT_OF_POLICY_TEXT = ['Auto-approve for ', ' didn’t cover this one, so check it yourself.'] as const;
/**
 * The line for a request the user's auto-approve consent covers that is asked only because auto-approve is paused
 * (D971; the Tech Lead's wording of 2026-12-07). Shown only on the vault's word (`autoApprovePaused`).
 */
export const AUTO_APPROVE_PAUSED_TEXT = 'Auto-approve is paused. Approving this turns it back on.';
/**
 * The line after an answer that went ahead, around the app's name (D471; D1007 piece 1 for a request): an approved
 * request sends the person back to the app ("Go back to {App}.", the Tech Lead's wording on PR 300); an allowed consent only says they can go back.
 */
export const ANSWERED_BACK = Object.freeze({ request: ['Go back to ', '.'] as const, consent: ['You can go back to ', '.'] as const });
/** The second line of the screen for a request this window can't read (D853), around the app's name: what to do. */
export const UNREADABLE_NEXT = ['Close this window and try again in ', '.'] as const;

/** The id of the approval window's announcer (`announcer`): a screen-reader-only live region outside `#app`. */
export const ANNOUNCE_ID = 'approve-announce';

/**
 * What the announcer says when a request or consent screen replaces an earlier one in the same window (a queued
 * request after an answer, or one sent in place of another): the screen's own words as a screen reader hears them, no
 * new wording. The title first (a request's headline; else its `h1`, the consent's; else the refusal's line for a
 * request the window can't read), so an app's name can't pass for a boundary by ear; then who is asking ("From
 * {App}") and the queue pill ("Request 2 of 3", when shown); then the risk in view, which the title alone would hide:
 * the lead of the red box and of the amber box (the amber one has no role of its own), and on the automatic-approvals
 * window its red lines, or its refusal ("couldn't check this app's rules"). Nothing folded in the details. Empty when
 * the screen has none of them.
 */
export function announcementOf(screen: Element): string {
  const title = screen.querySelector('.summary-headline') ?? screen.querySelector('h1') ?? screen.querySelector('.request > .danger');
  const inView = (e: Element) => e !== title && e.closest('details') === null;
  const leads = [...screen.querySelectorAll('.risk-box.danger-box .risk-lead'), ...screen.querySelectorAll('.risk-box.warning-box .risk-lead')].filter(inView);
  const consentRed = screen.matches('.consent') ? [...screen.querySelectorAll('.consent .jp-alert-danger')].filter(inView) : [];
  return [title, screen.querySelector('header.app .app-name'), screen.querySelector('header.app .queue-pill'), ...leads, ...consentRed]
    .map(spokenText)
    .filter((t) => t !== '')
    // A full stop between parts, unless a part already ends a sentence ("Allow automatic approvals?").
    .reduce((said, t) => (said === '' ? t : `${said}${/[.?!…]$/u.test(said) ? ' ' : '. '}${t}`), '');
}

/**
 * The decision row's words (D765; D1049 for `approveRed`): on a request window, and on the automatic-approvals window.
 * `approveRed` is the approving button's name on a window with a red box when the build's switch is on
 * (`HanaEnv.rejectMainOnRed`): "Approve anyway" decided in D1007, "Allow anyway" approved by the Tech Lead on
 * 2026-12-14. Each button's name for screen readers is exactly these words.
 */
export const DECIDE_TEXT = Object.freeze({
  request: Object.freeze({ reject: 'Reject', approve: 'Approve', approveRed: 'Approve anyway' }),
  consent: Object.freeze({ reject: 'Don’t allow', approve: 'Allow', approveRed: 'Allow anyway' }),
});

// D1056 (simpler approvals piece 7; the Tech Lead's wording of 2026-12-14).
/**
 * The line for queued requests, the last row
 * of a request window's "who is asking" box, only with the build's switch on (`HanaEnv.queueLine`). `next` starts it on
 * every request after the first in this window (bold); `more(n)` says how many were waiting after this one when the
 * window was drawn (the vault's `queued − position`, fixed: never updated while it is on show). One form for every n.
 * `loading` is the window's existing loading line, reused on the screen between two requests.
 */
export const QUEUE_LINE_TEXT = Object.freeze({
  next: 'New request.',
  more: (n: number): string => `${n} more after this.`,
  loading: 'Loading the request…',
});

/**
 * The queue line's two parts for a request at `position` of `queued` (the vault's numbers, as the pill shows
 * them): "New request." from the second request on, "{n} more after this." while more were waiting. Both null: no line
 * (a lone request, "1 of 1").
 */
export function queueLineParts(position: number, queued: number): { readonly next: string | null; readonly more: string | null } {
  return {
    next: position > 1 ? QUEUE_LINE_TEXT.next : null,
    more: queued > position ? QUEUE_LINE_TEXT.more(queued - position) : null,
  };
}

/**
 * D1049: the decision row's two forms. 'plain': Reject outlined, the approving button filled (as before). 'red' (a
 * window with a red box, the build's switch on): Reject filled, the approving button outlined and named
 * `DECIDE_TEXT.*.approveRed`. The buttons never move between the two: same row, same order, same size.
 */
export type DecideForm = 'plain' | 'red';

/**
 * D1049: whether a drawn view says it has no red box. Only an explicit `data-red="false"` is plain: a view that didn't
 * say (a renderer without the mark), or one whose mark can't be read, is red (fail closed).
 */
export function viewIsPlain(view: Element | null): boolean {
  try {
    return view?.getAttribute('data-red') === 'false';
  } catch {
    return false;
  }
}

/**
 * What the badge's rule tells apart about a request (the test-app badge, 2026-12-08): render-approval.ts
 * `testAppNoteKind` ('here': the window's own network note says it, a message or raw signing; 'not_only_test': typed
 * data naming no network; 'plain'), and two more: 'near_delegate', a relayed NEAR call (D729: it could also run on the
 * real network if the account exists there, and the renderer leaves out a live app's "names no network" line for a
 * test app, so the test-app note is its caution in view); 'unreadable', a request the window can't read.
 */
export type TestAppRequestKind = 'here' | 'not_only_test' | 'plain' | 'near_delegate' | 'unreadable';

/** The kind of a request for the badge's rule (`TestAppRequestKind`); null: the window couldn't read it. */
export function testAppRequestKind(decoded: DecodedApproval | null): TestAppRequestKind {
  if (decoded === null) return 'unreadable';
  if (decoded.kind === 'near_delegate') return 'near_delegate';
  return testAppNoteKind(decoded);
}

/** What a request window says about a test app (the test-app badge, 2026-12-08). */
export interface TestAppMarks {
  /** The badge's name for screen readers; null: no badge (not a test app). */
  readonly badge: string | null;
  /** A test-app note in view: only one about this request (typed data naming no network, a relayed NEAR call). */
  readonly inView: string | null;
  /** The test-app line in the fold ("More details"). */
  readonly inDetails: string | null;
}

/**
 * The test-app badge's rule (2026-12-08; amended after the security review of PR 232). The badge is on every
 * request window of a test app. The two notes about the app (`TEST_APP_NOTE`, `TEST_APP_DEMO_NOTE`) leave the view
 * only where nothing about this request rests on them: the first goes to the fold word for word, the second as
 * `TEST_APP_DEMO_DETAILS`. Every note about this request stays in view, word for word: typed data naming no network
 * keeps `TEST_APP_NOT_ONLY_TEST_NOTE` (with the demo on, `TEST_APP_DEMO_NOT_ONLY_TEST_NOTE`, where before the badge
 * the demo's paragraph said nothing about the signature); a relayed NEAR call keeps the note it had (D729); a message Journear
 * reads has its own note (render-approval.ts `MESSAGE_AGREE_*`, D1007 piece 1: a test app's carries the caution in
 * view, and the network fact is in the fold, `noNetworkFold`); a message it can't read and raw signing keep their own
 * network notes in view (render-approval.ts, unchanged); a request for a demo mainnet (`demoRequest`)
 * has nothing in view and the note about the test keys in the fold. The badge's name says "test money only" only for a request limited to test money, the demo off.
 */
export function testAppMarks(r: { readonly testApp: boolean; readonly demoOn: boolean; readonly demoRequest: boolean; readonly kind: TestAppRequestKind; readonly demoSonic?: boolean }): TestAppMarks {
  const N = TEST_APP_BADGE.name;
  // Sonic in the lists only under the vault's Sonic switch (demoSonic exactly true).
  const TEST_APP_DEMO_NOTE_HERE = r.demoSonic === true ? TEST_APP_DEMO_NOTE_WITH_SONIC : TEST_APP_DEMO_NOTE;
  const TEST_APP_DEMO_DETAILS_HERE = r.demoSonic === true ? TEST_APP_DEMO_DETAILS_WITH_SONIC : TEST_APP_DEMO_DETAILS;
  if (!r.testApp) return { badge: null, inView: null, inDetails: null };
  // A request on a mainnet: nothing in view, the note about the test keys in the fold. The badge names the demo only
  // when it is on (with it off the vault refuses such a request).
  if (r.demoRequest) return { badge: r.demoOn ? N.demo : N.notOnlyTest, inView: null, inDetails: MAINNET_DEMO_WHY };
  if (r.demoOn) {
    if (r.kind === 'near_delegate') return { badge: N.demo, inView: TEST_APP_DEMO_NOTE_HERE, inDetails: null };
    if (r.kind === 'not_only_test') return { badge: N.demo, inView: TEST_APP_DEMO_NOT_ONLY_TEST_NOTE, inDetails: TEST_APP_DEMO_DETAILS_HERE };
    return { badge: N.demo, inView: null, inDetails: TEST_APP_DEMO_DETAILS_HERE };
  }
  switch (r.kind) {
    case 'here':
      return { badge: N.notOnlyTest, inView: null, inDetails: null };
    case 'not_only_test':
      return { badge: N.notOnlyTest, inView: TEST_APP_NOT_ONLY_TEST_NOTE, inDetails: null };
    case 'near_delegate':
      return { badge: N.notOnlyTest, inView: TEST_APP_NOTE, inDetails: null };
    case 'unreadable':
      return { badge: N.notOnlyTest, inView: null, inDetails: TEST_APP_NOTE };
    case 'plain':
      return { badge: N.testMoney, inView: null, inDetails: TEST_APP_NOTE };
  }
}

/** The text for a reason code (an unknown code, from a newer vault, is shown generically). */
export function autoApproveReasonText(reason: string): string {
  return Object.hasOwn(AUTO_APPROVE_REASON_TEXT, reason) ? AUTO_APPROVE_REASON_TEXT[reason as AutoApproveReason] : 'it doesn’t match what you allowed';
}

export interface ApprovePageDeps {
  win: PageWindow;
  env: HanaEnv;
  now?: () => number;
  /** Whether a click is a real user gesture (event.isTrusted; tests inject one). */
  isGesture?: GestureCheck;
  /**
   * The transaction preview's calls (default: the browser's fetch), only to the build's preview providers
   * (`env.evmPreview`, `env.solanaPreview`, `env.suiPreview`).
   */
  fetch?: PreviewFetch;
  /** The EVM transaction preview's source for a chain (tests inject a scripted one; default: the build's providers). */
  previewSource?: (chainId: number) => PreviewSource | null;
  /**
   * The staff mainnet demo's preview source for a chain (tests inject a scripted one; default: the build's
   * `evmMainnetPreview` providers). Asked only for a request the window's gate accepts (mainnetDemoPreviewWanted).
   */
  mainnetPreviewSource?: (chainId: number) => PreviewSource | null;
  /** The Solana test run's source (tests inject a scripted one; default: the build's `solanaPreview` providers). */
  solanaTestRun?: SolanaTestRunSource | null;
  /** The Sui test run's source (tests inject a scripted one; default: the build's `suiPreview` providers). */
  suiTestRun?: SuiTestRunSource | null;
  /** The Solana mainnet test run's source (M2f; tests inject one; default: the build's `solanaMainnetPreview` providers). */
  solanaMainnetTestRun?: SolanaTestRunSource | null;
  /** The Sui mainnet test run's source (M2f; tests inject one; default: the build's `suiMainnetPreview` providers). */
  suiMainnetTestRun?: SuiTestRunSource | null;
  /** The request's renderer (tests inject one that fails). */
  render?: typeof renderApproval;
  /** The consent's renderer (tests inject one that fails). */
  renderConsentScreen?: typeof renderConsent;
  /** The clipboard the account's Copy writes to (default: `navigator.clipboard` when there is one; null: none). */
  clipboard?: ApproveClipboard | null;
}

type Current =
  | {
      readonly kind: 'request';
      readonly msg: WindowMessage<'hana:approve-request'>;
      readonly input: ApprovalDigestInput;
      readonly decodable: boolean;
      /**
       * Sodax rows piece B: the user's own addresses as the authenticated vault sent them (core ownAddressesOf: the
       * signing chain's equal to `address`), only beside a request the vault read as a Sodax swap or bridge; null
       * otherwise (an older vault sends none). No part of the digest. The reviewed program calls read it, with the build's switch on (piece C, D1078).
       */
      readonly ownAddresses: OwnAddresses | null;
    }
  | { readonly kind: 'consent'; readonly msg: WindowMessage<'hana:consent-request'>; readonly valid: boolean };

export type ApprovePageState = 'connecting' | 'signin-wait' | 'request' | 'consent' | 'answering' | 'waiting' | 'closed' | 'error';

export interface ApprovePage {
  readonly state: ApprovePageState;
  /** The request on screen's `ownAddresses` as the window took them (Current), or null: what the reviewed program calls read (piece C, D1078). */
  readonly ownAddresses: OwnAddresses | null;
  readonly guard: ApproveGuard;
  stop(): void;
}

export function startApprovePage(deps: ApprovePageDeps): ApprovePage {
  const { win, env } = deps;
  const now = deps.now ?? (() => Date.now());
  const isGesture = deps.isGesture ?? isUserGesture;
  const pageFetch: PreviewFetch = deps.fetch ?? ((url, init) => fetch(url, init));
  const renderRequest = deps.render ?? renderApproval;
  const renderPolicy = deps.renderConsentScreen ?? renderConsent;
  const clipboard = (): ApproveClipboard | null => (deps.clipboard === undefined ? browserClipboard() : deps.clipboard);
  const d: Dom = dom(win.document);
  const opener = win.opener;
  const opened = approveOpenerMode(win.location.search);
  let state: ApprovePageState = 'connecting';
  let current: Current | null = null;
  /** Stops watching the shown request's boxes for overflow (render-approval.ts watchOverflowing). */
  let stopWatching: (() => void) | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let countdownTimer: ReturnType<typeof setTimeout> | undefined;
  let loadingTimer: ReturnType<typeof setTimeout> | undefined;
  /** D1054: the vault said it answers every result (hana:approve-confirms). */
  let vaultConfirms = false;
  /** D1054: the Approve or Allow waiting for the vault's word, and the wait's timer. */
  let awaiting: { readonly c: Current; timer: ReturnType<typeof setTimeout>; check: ReturnType<typeof setTimeout> } | null = null;
  /** D1055: the answer "Not approved" was drawn for with no vault at the press; a late `approved` for it still redraws. */
  let notApprovedFor: Current | null = null;
  let primary: HTMLButtonElement | null = null;
  /**
   * D1049: the build's switch (`HanaEnv.rejectMainOnRed`, a constant of this build: nothing the vault, a partner or a
   * page sends can change it). Off: the decision row is exactly as before.
   */
  const rejectFirst = env.rejectMainOnRed === true;
  /**
   * D1058: the build's switch for the shorter automatic-approvals window (`HanaEnv.simplerConsent`, a constant of this
   * build). Off: the window is exactly as before.
   */
  const simplerConsent = env.simplerConsent === true;
  /**
   * D1049: turns the decision row on show to its red form, for good (a request whose test run brings a red line);
   * null when the switch is off or nothing is on show.
   */
  let raiseToRed: (() => void) | null = null;
  /**
   * The build's switch for the line for queued requests (`HanaEnv.queueLine`, a constant of this build). Off:
   * the header and the answered screens are exactly as before.
   */
  const queueLine = env.queueLine === true;
  /**
   * D1078 (simpler approvals piece 6, piece C): the build's switch for Journear's reviewed program calls
   * (`HanaEnv.reviewedPrograms`, a constant of this build). On: a request is read against core's reviewed list with the
   * vault's `ownAddresses` (a card for a Sodax swap or bridge read completely, a red line of its own for one whose money
   * goes to someone else; only entries the Tech Lead has signed count). Off: the window exactly as before.
   */
  const reviewedOn = env.reviewedPrograms === true;
  /**
   * The build's switch for the layout while the wallet loads (`HanaEnv.earlyLayout`, a constant of this build;
   * early-layout.ts). Off: the wait says its words alone, and everything after it is exactly as before.
   */
  const earlyOn = env.earlyLayout === true;
  /** The build's switch for the logos of listed coins and networks (`HanaEnv.logos`). Off: the windows as before them. */
  const logosOn = env.logos === true;
  /** Who is asking, as the vault said it before the wait (hana:approve-app); null: an older vault didn't. */
  let waitApp: WindowMessage<'hana:approve-app'> | null = null;
  /** The layout on show while this window waits for its request. */
  let early: EarlyLayout | null = null;
  /** The message that layout shows (hana:approve-early), until the request for it arrives. */
  let earlyMessage: WindowMessage<'hana:approve-early'> | null = null;
  /** This window waited in that layout: its buttons stay at the bottom of the window, on every screen it shows. */
  let waited = false;
  /** The line under that layout's buttons. */
  let waitText = '';
  /** When the request (or its message) filled that layout in, and when the last press began (NEW_CONTENT_MS). */
  let filledAt: number | null = null;
  let pressAt: number | null = null;
  /** The account that filled in a message on show, while it is still being brought into view (showAccount). */
  let unseen: Element | null = null;
  let spinTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  /** A request or consent screen was drawn in this window: from then on hana:approve-wait is ignored. */
  let shownAny = false;
  /**
   * The announcer: one polite live region (`role="status"`), screen readers only (`.sr-only`: out of the layout, so no
   * button moves), made once, empty, before any screen, and kept outside `#app` so `d.show` never replaces it (a live
   * region added together with its words is often not read). Never focusable and never focused: nothing here moves
   * focus, so it can't land on Approve or Allow. Null when the page has no `#app` (nothing is announced then).
   */
  const announcer: HTMLElement | null = (() => {
    const doc = win.document;
    const existing = doc.getElementById(ANNOUNCE_ID);
    if (existing) {
      existing.textContent = '';
      return existing;
    }
    const app = doc.getElementById('app');
    if (!app) return null;
    const el = d.h('div', { class: 'sr-only', attrs: { id: ANNOUNCE_ID, role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } });
    app.after(el);
    return el;
  })();
  /** A request or consent screen is or was on show in this window: the next one to replace it is announced. */
  let drawnBefore = false;
  /** Says `screen` (just shown) once it replaced an earlier request or consent screen; the first one isn't announced. */
  const announce = (screen: Element): void => {
    if (announcer && drawnBefore) announcer.textContent = announcementOf(screen);
    drawnBefore = true;
  };
  /** Empties the announcer (an answer, so the next screen is heard even with the same words). */
  const unannounce = (): void => {
    if (announcer) announcer.textContent = '';
  };
  /**
   * The EVM transaction preview of the request on show (D976 phase 2): only with the build's switch on
   * (`env.evmPreview`); otherwise always null and nothing of it runs.
   */
  let preview: WindowPreview | null = null;
  const previewOn = env.evmPreview !== undefined && Object.keys(env.evmPreview).length > 0;
  const sourceFor = deps.previewSource ?? ((chainId: number) => windowPreviewSource(env, chainId, pageFetch));
  /** The staff mainnet demo's preview source (`env.evmMainnetPreview`), asked only for a request the gate accepts. */
  const mainnetSourceFor = deps.mainnetPreviewSource ?? ((chainId: number) => windowMainnetPreviewSource(env, chainId, pageFetch));
  /**
   * The Solana test run's sources (Solana phase 2; by network since M2f): one per window and network, so each
   * provider's calls stay spaced across the requests it shows; only with the Solana switch (without which no Solana
   * request is read at all). Devnet's from the build's `env.solanaPreview`, built at once as before; mainnet's from
   * `env.solanaMainnetPreview`, built only when a mainnet request first asks. A network without its providers, or any
   * other name, has none: nothing of the test run runs, and a token send's check holds Approve ("couldn't check").
   * Since M3d a mainnet request can reach a window (core approval.ts isSolanaNetwork), only from the staff mainnet demo.
   */
  const solanaSources: SolanaWindowSources | null = env.solana ? solanaWindowSources(env, pageFetch, { devnet: deps.solanaTestRun, mainnet: deps.solanaMainnetTestRun }) : null;
  /** The Sui test run's sources (Sui phase 2, D1112; by network since M2f), as Solana's: testnet's at once, mainnet's when first asked. */
  const suiSources: SuiWindowSources | null = env.sui ? suiWindowSources(env, pageFetch, { testnet: deps.suiTestRun, mainnet: deps.suiMainnetTestRun }) : null;
  const visible = () => win.document.visibilityState !== 'hidden';
  const hasFocus = () => (typeof win.document.hasFocus === 'function' ? win.document.hasFocus() : true);
  const focusedAtStart = visible() && hasFocus() ? now() : null;
  // D878: the line under Approve (or Allow) while the guard holds it. Display only: told what the guard is told.
  const hint = new GuardHint({ d, now, focusedAtStart, coarse: coarsePointer(win as unknown as Parameters<typeof coarsePointer>[0]), id: 'guard-hint' });
  /**
   * Solana phase 3b (D1113) and Sui phase 3b: whether the request's preview holds Approve (a token send's check). A
   * preview that can't say holds it.
   */
  const held = (): boolean => {
    try {
      return preview?.holds?.() ?? false;
    } catch {
      return true;
    }
  };
  let inFront = focusedAtStart !== null;
  const guard = new ApproveGuard(now, focusedAtStart, (armed) => {
    if (primary) primary.disabled = !armed || held();
    quietly(() => hint.armed(armed && !held()));
  });

  /** The vault window: the opener, or the partner page's vault frame (looked up each time, as the login popup does). */
  const vaultWindow = (): Window | null => {
    if (!opener || !opened) return null;
    return opened.mode === 'vault' ? opener : (childFrame(opener, opened.vaultFrame) as Window | null);
  };
  /** Only the authenticated vault: right origin and window for the opener mode. */
  const fromVault = (e: MessageEvent): boolean => {
    if (!opener || !opened) return false;
    if (opened.mode === 'vault') return e.origin === env.vaultOrigin && e.source === opener;
    return fromPartnerVault(e, opener, opened.vaultFrame, env.vaultOrigin);
  };

  /** Posts to the vault; false when there is no vault to post to (partner page closed or navigated). */
  const post = (m: Record<string, unknown>): boolean => {
    try {
      const vault = vaultWindow();
      if (!vault) return false;
      vault.postMessage({ v: 1, ...m }, env.vaultOrigin);
      return true;
    } catch {
      // The vault is gone (partner page closed or navigated); nothing to answer.
      return false;
    }
  };
  /**
   * The hello, right after hana:approve-takes (one window's messages arrive in order): this window takes the wide
   * `ownAddresses` (the user's Sui and Solana addresses, M5f), then also a Solana Sodax deposit's details (`own: 3`,
   * M6h). Both, in that order: the vault keeps the last one it accepts, so a vault cached from before `own: 3` (which
   * refuses that message) still keeps `own: 2` and goes on showing Sui deposits; an even older one ignores both.
   */
  const sayHello = (): void => {
    post({ t: 'hana:approve-takes', own: 2 });
    post({ t: 'hana:approve-takes', own: 3 });
    post({ t: 'hana:approve-hello' });
  };
  /** Whether the vault window is gone: the opener closed, or (partner mode) its vault frame no longer there. */
  const vaultGone = (): boolean => {
    try {
      if (!opener || opener.closed) return true;
    } catch {
      return true;
    }
    return vaultWindow() === null;
  };

  const onGesture = (type: GuardInput['type']) => (e: Event) => {
    if (type === 'pointerdown' || (type === 'keydown' && (e as KeyboardEvent).repeat !== true)) pressAt = now();
    if (!isGesture(e)) return;
    // Something else is still pressed, or the account isn't in view yet: nothing counts towards Approve, and a press
    // starts the second again.
    if (earlyOn && (pressedBeside(type, e) || unseen) && waited && !guard.armed()) {
      if (type !== 'pointermove') holdOff();
      return;
    }
    const input = guardInputOf(type, e);
    guard.gesture(input);
    quietly(() => hint.input(input, e));
    if (type !== 'pointermove') holdOff();
  };
  /**
   * A window that waited (early-layout.ts) showed a picture of Approve in the place of the real one, so people may still
   * be pressing it when their request arrives. There a press that finds the guard not armed (any pointer or key, held
   * keys too, anywhere in the window) starts its second again, and so does letting go of it, as the window gaining focus
   * does; while something is held, nothing arms it. So Approve turns on only after a full second with nothing pressed.
   * The input that ends that pause may arm it, as ever. Only while the window has focus: without it the guard is off, and
   * its return starts the second anyway.
   */
  function holdOff(): void {
    if (!waited || !inFront || guard.armed()) return;
    guard.focused();
    quietly(() => hint.focused());
  }
  /**
   * What is pressed now: pointers by id (with their type), and Enter and Space, the keys that press a button. A release
   * that never comes must not keep Approve off for good, so each is also let go when its pointer is cancelled or moves
   * with no button down, when the window loses focus, when a new touch (or pen or mouse press) is the only one of its
   * kind, and, for keys, with a Meta key (macOS reports no release of a key held with it).
   */
  const pressed = new Map<string, string>();
  const pointerKey = (e: Event): string => `pointer ${(e as PointerEvent).pointerId}`;
  const letGo = (...keys: string[]): void => {
    if (keys.filter((k) => pressed.delete(k)).length > 0) holdOff();
  };
  const onRelease = (e: Event): void => letGo(pointerKey(e));
  const onKeyUp = (e: Event): void => {
    const { key } = e as KeyboardEvent;
    letGo(...(key === 'Meta' ? ['key Enter', 'key  '] : [`key ${key}`]));
  };
  /** Notes what `e` says is pressed. Whether anything is held: for a press, besides itself. */
  function pressedBeside(type: GuardInput['type'], e: Event): boolean {
    if (type === 'keydown') {
      const { key } = e as KeyboardEvent;
      const own = `key ${key}`;
      const others = [...pressed.keys()].some((k) => k !== own);
      if (key === 'Enter' || key === ' ') pressed.set(own, 'key');
      return others;
    }
    const { pointerType = '', isPrimary, buttons } = e as PointerEvent;
    const own = pointerKey(e);
    if (type === 'pointermove') {
      if (buttons === 0) letGo(own);
      else if (buttons > 0) pressed.set(own, pointerType);
      return pressed.size > 0;
    }
    if (isPrimary) letGo(...[...pressed].filter(([, kind]) => kind === pointerType).map(([k]) => k));
    const others = [...pressed.keys()].some((k) => k !== own);
    pressed.set(own, pointerType);
    // The request replaces what was pressed while waiting: its release may then reach only that element, not the window.
    for (const t of ['pointerup', 'pointercancel']) e.target?.addEventListener(t, onRelease, { once: true });
    return others;
  }
  // The guard first, always; then the hint, which can't throw past `quietly`.
  const onFocus = () => {
    inFront = true;
    guard.focused();
    quietly(() => hint.focused());
  };
  const onBlur = () => {
    inFront = false;
    pressed.clear();
    guard.blurred();
    quietly(() => hint.blurred());
  };
  const listeners: [string, (e: Event) => void][] = [
    ['message', onMessage],
    ['focus', onFocus],
    ['blur', onBlur],
    ['pointermove', onGesture('pointermove')],
    ['pointerdown', onGesture('pointerdown')],
    ['keydown', onGesture('keydown')],
    ...(earlyOn ? ([['pointerup', onRelease], ['pointercancel', onRelease], ['keyup', onKeyUp]] as [string, (e: Event) => void][]) : []),
    ['pagehide', onPageHide],
  ];
  const onVisibility = () => (visible() ? onFocus() : onBlur());
  /**
   * A window that waited (early-layout.ts): a press that began before its request arrived, or in the half second after,
   * does nothing on what is new there. Reject is where Cancel was and does the same thing, so it always counts. A click
   * with no press of its own (assistive technology) counts too; Approve keeps its own guard either way.
   */
  const onClickCapture = (e: Event): void => {
    const began = pressAt;
    pressAt = null;
    if (filledAt === null || began === null || began >= filledAt + NEW_CONTENT_MS) return;
    const target = e.target as Element | null;
    if (target?.closest?.('.actions.decide button.secondary')) return;
    e.preventDefault();
    e.stopPropagation();
  };

  function clearIdle(): void {
    clearTimeout(idleTimer);
    clearTimeout(countdownTimer);
  }

  function stop(): void {
    stopped = true;
    preview?.stop();
    endAwaiting();
    clearIdle();
    clearTimeout(loadingTimer);
    clearTimeout(spinTimer);
    for (const [t, l] of listeners) win.removeEventListener(t, l);
    win.document.removeEventListener('visibilitychange', onVisibility);
    win.document.removeEventListener('click', onClickCapture, true);
  }

  function close(): void {
    if (state === 'closed') return;
    stop();
    state = 'closed';
    win.close();
  }

  function onMessage(event: Event): void {
    const e = event as MessageEvent;
    if (stopped || !fromVault(e)) return;
    const msg = parseWindowMessage(e.data, ['hana:approve-request', 'hana:consent-request', 'hana:approve-close', 'hana:approve-wait', 'hana:email-revoked', 'hana:approve-confirms', 'hana:approve-answered', ...(earlyOn ? (['hana:approve-app', 'hana:approve-early'] as const) : [])]);
    if (!msg) return;
    if (msg.t === 'hana:approve-app') {
      waitApp = msg;
      return;
    }
    if (msg.t === 'hana:approve-early') {
      showEarlyMessage(msg);
      return;
    }
    if (msg.t === 'hana:approve-confirms') {
      vaultConfirms = true;
      return;
    }
    if (msg.t === 'hana:approve-answered') {
      onAnswered(msg.id, msg.outcome);
      return;
    }
    if (msg.t === 'hana:approve-wait') {
      onWait(msg.state);
      return;
    }
    if (msg.t === 'hana:email-revoked') {
      onEmailRevoked(msg.ok);
      return;
    }
    if (msg.t === 'hana:approve-close') {
      // The vault ended what this window was for (auto-approved, refused, another window in use, logout). It already
      // settled anything on screen, so nothing is answered.
      close();
      return;
    }
    clearIdle();
    clearTimeout(loadingTimer);
    endAwaiting();
    shownAny = true;
    // D967 (extended 2026-12-04): the app's own name as the window shows it everywhere, `''` if it isn't shown (a wallet
    // address's shape): "Unnamed app" in the header and the headline, "this app" in a sentence (D970). Only what is
    // shown changes, the request and its answer don't.
    if (msg.t === 'hana:approve-request') showRequest({ ...msg, appName: shownAppName(msg.appName) });
    else showConsent({ ...msg, appName: shownAppName(msg.appName) });
  }

  /**
   * Quiet sign-in (D1009): the vault (and only it: onMessage checked) says the sign-in this window was opened under is
   * still loading the wallet. Taken only by a window the partner page opened, and only before it has drawn any request:
   * never over a request, never after one. `loading` and `slow` hold the adopt timeout (for WAIT_HOLD_MS at most), say
   * so, and tell the vault the wait is on show; `done` starts the adopt timeout again, so a request that never comes
   * still closes the window. The wait has no button and nothing of a request, and it never touches the guard: Approve's
   * delay counts from the request being drawn (showRequest → guard.rendered()).
   */
  function onWait(to: 'loading' | 'slow' | 'done'): void {
    if (opened?.mode !== 'partner' || shownAny || (state !== 'connecting' && state !== 'signin-wait')) return;
    if (to === 'done') {
      if (state === 'signin-wait') idleClose(ADOPT_TIMEOUT_MS);
      return;
    }
    clearIdle();
    clearTimeout(loadingTimer);
    state = 'signin-wait';
    if (earlyOn) showEarly(WAIT_TEXT[to]);
    else d.show(d.h('section', { class: 'panel', attrs: { 'aria-busy': 'true', role: 'status' } }, d.h('h1', {}, WAIT_TEXT[to])));
    idleTimer = setTimeout(byeAndClose, WAIT_HOLD_MS);
    post({ t: 'hana:approve-waiting' });
  }

  /** The wait in the window's normal layout (early-layout.ts): drawn once, then only its line changes. */
  function showEarly(text: string): void {
    waitText = text;
    if (early) early.say(text);
    else {
      const app = waitApp;
      drawEarly(app ? requestHeader({ ...app, appName: shownAppName(app.appName), position: 1, queued: 1 }, marksFor(app, null, false).badge) : greyHeader(d));
    }
    // Heard once, from the announcer; the request that fills this in is announced after it.
    if (announcer && announcer.textContent !== text) announcer.textContent = text;
    drawnBefore = true;
  }

  /** Draws the waiting layout: the bars, or `message` in their place. A focus on its button stays on its button. */
  function drawEarly(header: HTMLElement, message?: HTMLElement): void {
    const focused = early !== null && win.document.activeElement === early.cancel;
    early = earlyLayout(d, header, waitText, message);
    early.cancel.addEventListener('click', (e) => {
      if (!isGesture(e) || state !== 'signin-wait') return;
      post({ t: 'hana:approve-cancel' });
      byeAndClose();
    });
    waited = true;
    d.show(early.el);
    if (focused) early.cancel.focus({ preventScroll: true });
  }

  /**
   * The message this window will be asked to approve, from the vault's one copy, while the wallet loads: read here from
   * its bytes (decodeEarlyMessage, this window's own check of what may be shown before there is an account) and drawn as
   * its request will be, with a bar for the account. Only in a window waiting in the layout, told who is asking, once.
   * It enables nothing: Approve stays a picture until the request with the same id and bytes arrives.
   */
  function showEarlyMessage(msg: WindowMessage<'hana:approve-early'>): void {
    const app = waitApp;
    if (state !== 'signin-wait' || !early || !app || earlyMessage) return;
    const decoded = decodeEarlyMessage(msg.kind, msg.bytes);
    if (!decoded) return;
    const appName = shownAppName(app.appName);
    try {
      const marks = marksFor(app, decoded, false);
      const view = renderRequest(d, decoded, appName, {
        ...(logosOn ? { logos: true as const } : {}),
        envNetwork: env.network,
        testApp: app.testApp === true,
        testAppNoteHere: app.testApp === true && !demoOn(app),
        parentOrigin: app.parentOrigin,
        accountFact: [accountBar(d)],
        notes: [marks.inView === null ? null : alert(d, 'info', { class: 'note test-app' }, marks.inView)],
        detailsExtra: [rows(d, [row(d, 'Your account', accountBar(d))], 'jp-kv facts your-account'), testAppDetails(marks.inDetails)],
        nowMs: now(),
        ...(rejectFirst ? { markRed: true as const } : {}),
      });
      drawEarly(requestHeader({ ...app, appName, position: 1, queued: 1 }, marks.badge), view);
    } catch {
      return; // The bars stay; its request is drawn, or refused, as any other.
    }
    earlyMessage = { ...msg, bytes: Uint8Array.from(msg.bytes) };
    filledAt = now();
    if (announcer && early) announcer.textContent = announcementOf(early.el);
    stopWatching?.();
    stopWatching = watchOverflowing(win.document, win as unknown as Parameters<typeof watchOverflowing>[1]);
  }

  /** Whether `msg` asks for exactly the message on show: its id, kind and bytes, from the same app. */
  const isMessageShown = (shown: WindowMessage<'hana:approve-early'>, msg: WindowMessage<'hana:approve-request'>): boolean =>
    msg.id === shown.id && msg.kind === shown.kind && msg.parentOrigin === waitApp?.parentOrigin && bytesEqual(msg.bytes, shown.bytes);

  /**
   * Shows a request's or consent's screen. In a window that waited, its buttons stay at the bottom; on the one that
   * fills the waiting layout in, a focus on Cancel moves to the button in its place, and Approve keeps its spinner for
   * the guard's first second (the guard starts now, and again at each press before it arms: `holdOff`).
   */
  function showScreen(screen: HTMLElement): void {
    unseen = null;
    if (!waited) {
      d.show(screen);
      return;
    }
    const filled = early;
    const focused = filled !== null && win.document.activeElement === filled.cancel;
    const back = filled && earlyMessage ? keepPlace(filled.el, screen) : null;
    const bar = back && filled ? filled.el.querySelector('.account-facts .early-bar') : null;
    const wasInView = bar !== null && inView(bar);
    early = null;
    earlyMessage = null;
    screen.classList.add('waited');
    if (filled && primary) {
      const spinner = approveSpinner(d);
      primary.prepend(spinner);
      spinTimer = setTimeout(() => spinner.remove(), GUARD_DELAY_MS);
    }
    d.show(screen);
    if (filled) filledAt = now();
    back?.();
    if (focused) screen.querySelector<HTMLElement>('.actions.decide button.secondary')?.focus({ preventScroll: true });
    const account = back && screen.querySelector('.own-account');
    if (account && !(wasInView && inView(account))) showAccount(account);
  }

  /**
   * Whether `el` can be seen: all of it inside the part of the page on screen (when pinch-zoomed, a part of the window).
   * One too tall or too wide to fit counts once its start is there. Within a pixel: a scroll stops between two.
   */
  function inView(el: Element): boolean {
    const view = win.document.defaultView;
    if (!view) return false;
    const part = view.visualViewport;
    const box = el.getBoundingClientRect();
    const within = (start: number, end: number, from: number, size: number): boolean => start >= from - 1 && (end <= from + size + 1 || (end - start > size && start < from + size));
    return within(box.top, box.bottom, part?.offsetTop ?? 0, part?.height ?? view.innerHeight) && within(box.left, box.right, part?.offsetLeft ?? 0, part?.width ?? view.innerWidth);
  }

  /**
   * Someone who scrolled down a long message while the wallet loaded would not see its account fill in above. The window
   * then goes back to it, at once and once only: scrolling stays the person's. Approve can't turn on (`onGesture`) until
   * the account has been in view for two frames in a row, so it was on screen; its second starts then.
   */
  function showAccount(account: Element): void {
    const view = win.document.defaultView;
    if (!view) return;
    unseen = account;
    view.scrollTo({ top: 0, behavior: 'instant' });
    // A window too short, or zoomed too far in, for the top of the page and the account together.
    if (!inView(account)) account.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    let frames = 0;
    const look = (): void => {
      if (stopped || unseen !== account) return;
      frames = inView(account) ? frames + 1 : 0;
      if (frames < 2) {
        view.requestAnimationFrame(look);
        return;
      }
      unseen = null;
      holdOff();
    };
    view.requestAnimationFrame(look);
  }

  /**
   * The page going away only stops it: it answers nothing (D1155). `pagehide` fires for a reload as for a close, and
   * the page can't tell them apart, so a Reject here would end a request the person only reloaded (WebKit delivers a
   * message posted now; Chromium and Firefox drop it). A closed window still rejects what it shows: the vault sees its
   * handle closed (a 0.5 s poll) and settles it 4001. A reloaded window says hello and is sent the request again.
   * What is on screen can't be approved any more (the guard cleared, its line's timer with it): a page that no longer
   * listens never arms Approve. A page the browser kept in its back/forward cache and shows again (`pageshow` with
   * `persisted`) reloads, so it says hello again and the vault sends the request to a fresh page and a fresh guard.
   */
  function onPageHide(): void {
    stop();
    guard.cleared();
    quietly(() => hint.cleared());
    win.addEventListener('pageshow', onPageShow);
  }

  function onPageShow(event: Event): void {
    if ((event as PageTransitionEvent).persisted !== true) return;
    win.removeEventListener('pageshow', onPageShow);
    win.location.reload();
  }

  /**
   * Whether the mainnet demo is on for this test app (D428), when the vault says it is on (a dev testnet build only):
   * the badge's demo name and fold line then, and the consent window's demo note.
   */
  const demoOn = (msg: { mainnetDemo?: true }): boolean => msg.mainnetDemo === true && env.devEnv && env.network === 'testnet';
  /**
   * The vault's one Sonic switch, as this window takes it: the demo on, the vault saying its switch is on
   * (`mainnetDemoSonic`), and this build's own `evmMainnetPreview` naming Sonic (146). Then a request is read with the
   * Sonic config, and the lists of networks name Sonic.
   */
  const demoSonicOn = (msg: { mainnetDemo?: true; mainnetDemoSonic?: true }): boolean =>
    demoOn(msg) && msg.mainnetDemoSonic === true && env.evmMainnetPreview !== undefined && Object.hasOwn(env.evmMainnetPreview, String(MAINNET_DEMO_SONIC_CHAIN_ID));
  const demoConfigOf = (msg: { mainnetDemo?: true; mainnetDemoSonic?: true }): MainnetDemoConfig => mainnetDemoConfig(demoSonicOn(msg));
  /**
   * Under the Sonic switch, a request on Sonic names the user's own Sodax wallet there (derived here from the vault's
   * address for the request, the user's own, the one the approval binds; never from the request's own fields) as "your
   * Sodax wallet on Sonic" wherever it is the spender. An approval to it of a token the demo allows reads it as a
   * checked spender too (`ownSpender`), only while the code every router wallet runs is pinned in the upgrade watch's
   * record (sonicOwnRouterWalletSpender) and only when the window's own assessment accepts the request (`assessedOk`):
   * an approval the demo refuses (unlimited, an `increaseAllowance`, S sent beside it) never gets the name.
   */
  const routerWalletOf = (msg: { mainnetDemo?: true; mainnetDemoSonic?: true; address: string }, decoded: DecodedApproval, assessedOk: () => boolean): { namedSpender: { id: string; name: string }; ownSpender?: OwnSpender } | null => {
    if (!demoSonicOn(msg) || decoded.kind !== 'evm_tx' || decoded.chainId !== MAINNET_DEMO_SONIC_CHAIN_ID) return null;
    try {
      const own = sonicOwnRouterWalletSpender(msg.address, demoConfigOf(msg));
      if (own !== null && !assessedOk()) return { namedSpender: { id: sodaxSonicRouterWallet(msg.address), name: OWN_ROUTER_WALLET_NAME } };
      return { namedSpender: { id: sodaxSonicRouterWallet(msg.address), name: OWN_ROUTER_WALLET_NAME }, ...(own ? { ownSpender: own } : {}) };
    } catch {
      return null;
    }
  };
  /** A Solana Sodax deposit's details as the vault sent them (only beside the wide ownAddresses), as bytes. */
  const sodaxDataOf = (msg: WindowMessage<'hana:approve-request'>): Uint8Array | undefined => (msg.chain === 'solana' && msg.sodaxData !== undefined ? from0xHex(msg.sodaxData) : undefined);
  /**
   * M6h: a Sodax deposit from Solana is read only for a demo request in a build with Solana, its mainnet view, the
   * demo's Solana sends and the window's mainnet check (the vault signs one only there), with the recipient shown, not
   * bound (as a Sui deposit, M5f), and with the details the request carries: without them it is unread ("This is missing
   * its details."), with no Approve. The details count only when they hash to what the signed bytes hold.
   */
  const sodaxSolanaOf = (msg: WindowMessage<'hana:approve-request'>): { sodaxSolana?: { listing: typeof MAINNET_DEMO; receivers: 'shown'; nowMs: number; data?: Uint8Array } } => {
    if (msg.chain !== 'solana' || msg.testApp !== true || !demoOn(msg) || !env.solana || !env.solanaMainnet || !env.solanaMainnetPreview || env.solanaMainnetSends !== true) return {};
    const data = sodaxDataOf(msg);
    return { sodaxSolana: { listing: MAINNET_DEMO, receivers: 'shown', nowMs: now(), ...(data !== undefined ? { data } : {}) } };
  };

  /**
   * The consent window's test-app note, as before (D39, D573): the test-app badge (2026-12-08) changes the
   * request windows only; the consent window waits for its own redesign.
   */
  function consentTestAppNote(msg: { testApp?: true; mainnetDemo?: true; mainnetDemoSonic?: true }): HTMLElement | null {
    if (!msg.testApp) return null;
    return alert(d, 'info', { class: 'note test-app' }, demoOn(msg) ? (demoSonicOn(msg) ? TEST_APP_DEMO_NOTE_WITH_SONIC : TEST_APP_DEMO_NOTE) : TEST_APP_NOTE);
  }

  /** A request's test-app marks (`testAppMarks`): `decoded` null for one the window can't read. */
  function marksFor(msg: { testApp?: true; mainnetDemo?: true; mainnetDemoSonic?: true }, decoded: DecodedApproval | null, demoRequest: boolean): TestAppMarks {
    return testAppMarks({ testApp: msg.testApp === true, demoOn: demoOn(msg), demoRequest, kind: testAppRequestKind(decoded), demoSonic: demoSonicOn(msg) });
  }

  /**
   * The test-app badge (2026-12-08): words, never colour alone; screen readers hear `name` in its place. Its
   * size is fixed and it is part of the header from the first frame, so it never moves Reject or Approve.
   */
  const testAppBadge = (name: string): HTMLElement =>
    d.h('span', { class: 'jp-badge test-app-badge' }, d.h('span', { attrs: { 'aria-hidden': 'true' } }, TEST_APP_BADGE.text), d.h('span', { class: 'sr-only' }, name));

  /** The test-app line in the fold, after the user's account (its advice is about that account). */
  const testAppDetails = (text: string | null): HTMLElement | null => (text === null ? null : d.h('p', { class: 'test-app-details' }, text));

  /** The consent window's header, as before (D974's second pass changes the request window's only). */
  function header(msg: { appName: string; parentOrigin: string; logoUrl?: string; frame?: FrameSite }): HTMLElement {
    // The app's tile: its logo (batch C11), when the vault sent one on this build's files origin, else its letter.
    const tile = askerTile(d, env, msg.logoUrl, msg.appName);
    return d.h(
      'header',
      { class: 'app', ...tileRoom(tile) },
      d.h('p', {}, tile, 'From ', d.h('strong', {}, appTitle(msg.appName))),
      originText(d, msg.parentOrigin, 'p'),
      // P11 (D934): a framed page asking: a neutral line under its address, never in its place.
      msg.frame ? frameNote(d, msg.frame) : null,
    );
  }

  /**
   * D974's second pass: who is asking, on every request window (read, out of policy, paused, unreadable, queued). In
   * the partner's neutral box, never the brand's colours: the app's tile (its logo, else its name's first letter, else
   * a plain app mark: approval.css fixes its size, shape and place), its name (`appTitle`: "Unnamed app" for a name the
   * window doesn't show, D970) and its website under it, and "2 of 3" when more are waiting (D853). Screen readers hear
   * "From {App}" and "Request 2 of 3". A test app's name is followed by the test-app badge (`badge`: its name for
   * screen readers, `testAppMarks`; null: none).
   */
  /** "From {App}" (the "From" for screen readers only): the request window's name line. */
  const appNameLine = (appName: string): HTMLElement => d.h('p', { class: 'app-name' }, d.h('span', { class: 'sr-only' }, 'From '), d.h('strong', {}, appTitle(appName)));

  function requestHeader(msg: { appName: string; parentOrigin: string; logoUrl?: string; frame?: FrameSite; position: number; queued: number }, badge: string | null): HTMLElement {
    const queued = msg.queued > 1 || msg.position > 1;
    return d.h(
      'header',
      // Its classes place the right-hand column's marks (approval.css): the badge, and "2 of 3" under it or alone.
      { class: ['app app-head', badge === null ? '' : 'with-badge', queued ? 'queued' : ''].filter(Boolean).join(' ') },
      appTile(d, env, msg.logoUrl, msg.appName),
      d.h(
        'div',
        { class: 'who' },
        // A test app: the badge right after the name in the page's order, its own element outside the name's
        // paragraph, so screen readers hear the name, then the badge (after the security review of PR 232); shown at
        // the header's right edge, in Journear's column with "2 of 3" under it (the Tech Lead, 2026-12-08:
        // approval.css). A live app's header is as before.
        badge === null ? appNameLine(msg.appName) : d.h('div', { class: 'app-line' }, appNameLine(msg.appName), ' ', testAppBadge(badge)),
        originText(d, msg.parentOrigin, 'p'),
        msg.frame ? frameNote(d, msg.frame) : null,
      ),
      queued ? d.h('p', { class: 'queue-pill' }, d.h('span', { class: 'sr-only' }, 'Request '), `${msg.position} of ${msg.queued}`) : null,
      queueLine && queued ? queueLineRow(msg.position, msg.queued) : null,
    );
  }

  /**
   * The line for queued requests, the header's last row (approval.css: full width under a hairline, the page's
   * text colour, nothing of its own). Built with the rest of the window, from the two numbers the request came with,
   * and never written to afterwards: it can't move anything once the window is on show. A plain paragraph: no button,
   * link, focus, role or live region. Null when it would say nothing.
   */
  function queueLineRow(position: number, queued: number): HTMLElement | null {
    const parts = queueLineParts(position, queued);
    if (parts.next === null && parts.more === null) return null;
    return d.h('p', { class: 'queue-line' }, parts.next === null ? null : d.h('strong', {}, parts.next), parts.next !== null && parts.more !== null ? ' ' : null, parts.more);
  }

  /**
   * Reject and Approve (or Don't allow and Allow) for the request or consent `forId`. They answer only while that one
   * is on show: a button left on screen from an earlier request can never answer a newer one.
   *
   * D1049 (only with the build's switch on): `red(scope)` turns the row to its red form, once and for good: Reject gets
   * the main look, the approving button the outlined look and the name "Approve anyway" ("Allow anyway"), described by
   * the red box's reason in `scope` and then the guard's line. Nothing moves: the same elements, in the same places,
   * and the guard is the same. The classes `secondary` and `primary` stay on the same buttons in both forms: they name
   * the role (Reject; the guarded approving button, also the page's variable `primary`), never the look.
   */
  function buttons(kind: keyof typeof DECIDE_TEXT, enabled: boolean, forId: string): { readonly el: HTMLElement; red(scope: ParentNode): void } {
    const words = DECIDE_TEXT[kind];
    const onShow = () => current?.msg.id === forId;
    const marks = (action: 'reject' | 'approve'): Record<string, string> => (rejectFirst ? { 'data-action': action } : {});
    // The confirm pattern's decision row (D765): the one primary, the other secondary, side by side at 48 px.
    const reject = d.h('button', { class: 'secondary jp-btn jp-btn-secondary jp-btn-lg', attrs: { type: 'button', ...marks('reject') } }, words.reject);
    reject.addEventListener('click', (e) => {
      if (isGesture(e) && onShow()) answer(false);
    });
    const ok = d.h('button', { class: 'primary jp-btn jp-btn-primary jp-btn-lg', attrs: { type: 'button', ...marks('approve') } }, words.approve);
    ok.disabled = true;
    // A keyboard click acts only once Approve has held focus for a moment (D113).
    ok.addEventListener('focus', () => guard.primaryFocused());
    ok.addEventListener('blur', () => guard.primaryBlurred());
    ok.addEventListener('click', (e) => {
      // The guard is checked here too, not only through `disabled`, and the click must have started (pointerdown, or
      // keydown for a keyboard click, whose detail is 0) after the gesture that armed it.
      if (isGesture(e) && enabled && onShow() && guard.mayActivate((e as MouseEvent).detail === 0)) approvePressed(forId);
    });
    primary = enabled ? ok : null;
    if (enabled) quietly(() => hint.describe(ok));
    const row = d.h('div', { class: 'actions decide', ...(rejectFirst ? { attrs: { 'data-form': 'plain' satisfies DecideForm } } : {}) }, reject, enabled ? ok : null);
    let isRed = false;
    const red = (scope: ParentNode): void => {
      if (!rejectFirst || isRed) return;
      isRed = true;
      row.setAttribute('data-form', 'red' satisfies DecideForm);
      reject.classList.replace('jp-btn-secondary', 'jp-btn-primary');
      if (!enabled) return;
      ok.classList.replace('jp-btn-primary', 'jp-btn-secondary');
      ok.textContent = words.approveRed;
      // Why it says "anyway": the red box's reason (its bold first sentence), then the guard's line as before. A test
      // run's red line has a bold lead of its own; it gets the id when it is what turned the row.
      quietly(() => {
        let reason = scope.querySelector(`#${RED_REASON_ID}`);
        if (!reason) {
          reason = scope.querySelector('.preview-line[role="alert"] .risk-title');
          reason?.setAttribute('id', RED_REASON_ID);
        }
        ok.setAttribute('aria-describedby', [reason ? RED_REASON_ID : null, hint.line.id].filter(Boolean).join(' '));
      });
    };
    // D878: right under the decision row, its space kept, so neither button moves when it appears or goes.
    // A window that waited keeps that space without an Approve too: Reject stays where Cancel was.
    return { el: enabled ? d.h('div', { class: 'decide-group' }, row, hint.el) : waited ? d.h('div', { class: 'decide-group' }, row, keptLine(d)) : row, red };
  }

  /**
   * D1049: shows `screen` with its decision row in the form its view calls for: red when the view isn't one that
   * says it has no red box (`viewIsPlain`; a request the window can't read or show, a refused policy, are red), and a
   * way to raise it to red later (the test run). Off: as before, and nothing to raise.
   */
  function decideForm(row: { red(scope: ParentNode): void }, screen: HTMLElement, plain: boolean): void {
    if (!rejectFirst) {
      raiseToRed = null;
      return;
    }
    if (!plain) row.red(screen);
    raiseToRed = () => row.red(screen);
  }

  /**
   * D1049: a refusal's row (its one button, Reject or Don't allow) in the red form. A fault here leaves the row as
   * built, still answering, and never stops the screen being shown: nothing to raise later either way.
   */
  function refusalForm(row: { red(scope: ParentNode): void }, screen: HTMLElement): void {
    raiseToRed = null;
    quietly(() => decideForm(row, screen, false));
  }

  /**
   * The details' "Your account" row (D876): the whole account in one piece, then Copy. Copy only writes the account to
   * the clipboard and says so beside it; it is ordinary content for the Approve guard (a press of it is a gesture like
   * any other in the window, and it never answers anything). It sits in the folded details, at the start of the line,
   * away from the decision row, small and with its own words, so it can't be taken for Reject or Approve. What it did
   * is said under it, in a line that always keeps the space of its longest sentence (the refusal), so a press never
   * moves anything below it, Reject and Approve included.
   */
  function accountRow(address: string): HTMLElement {
    const status = d.h('p', { class: 'account-copy-status', attrs: { role: 'status' } });
    const btn = d.h('button', { class: `${BTN.secondary} jp-btn-sm copy-account`, attrs: { type: 'button', 'aria-label': COPY_ACCOUNT_TEXT.name } }, icon(d, 'copy'), COPY_ACCOUNT_TEXT.button);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const say = (text: string, fade: boolean) => {
      clearTimeout(timer);
      status.textContent = text;
      if (fade)
        timer = setTimeout(() => {
          if (status.textContent === text) status.textContent = '';
        }, COPIED_MS);
    };
    btn.addEventListener('click', (e) => {
      if (!isGesture(e)) return;
      const c = clipboard();
      if (!c) return say(COPY_ACCOUNT_TEXT.failed, false);
      let write: Promise<void>;
      try {
        write = c.writeText(address);
      } catch {
        return say(COPY_ACCOUNT_TEXT.failed, false);
      }
      write.then(
        () => say(COPY_ACCOUNT_TEXT.copied, true),
        () => say(COPY_ACCOUNT_TEXT.failed, false),
      );
    });
    const said = reservedLine(d, status, 'copy-said', [COPY_ACCOUNT_TEXT.copied, COPY_ACCOUNT_TEXT.failed]);
    return rows(d, [row(d, 'Your account', fullId(d, address), d.h('div', { class: 'copy-line' }, btn, said.box))], 'jp-kv facts your-account');
  }

  /** The user's Support ID (batch C15), as the vault sent it: the code an app's support may ask for. Text only. */
  function supportIdLine(supportId: string): HTMLElement {
    return d.h('p', { class: 'support-id muted' }, 'Support ID ', d.h('code', { class: 'mono' }, supportId), ` ${SUPPORT_ID_HINT}`);
  }

  /** The account line's "Stop sharing" (D411, D442): one revoke at a time; the vault's answer updates the line. */
  let emailBox: HTMLElement | null = null;
  function emailSharedLine(app: string): HTMLElement {
    const box = d.h('p', { class: 'email-shared muted', attrs: { id: 'email-shared' } }, EMAIL_SHARED_TEXT.line(app), ' ');
    const btn = d.h('button', { class: 'link', attrs: { type: 'button', id: 'email-stop' } }, 'Stop sharing');
    btn.addEventListener('click', (e) => {
      if (!isGesture(e) || btn.disabled) return;
      btn.disabled = true;
      post({ t: 'hana:email-revoke' });
    });
    box.append(btn);
    box.dataset.app = app;
    emailBox = box;
    return box;
  }

  function onEmailRevoked(ok: boolean): void {
    const box = emailBox;
    if (!box) return;
    const app = box.dataset.app ?? '';
    if (ok) {
      box.replaceChildren(EMAIL_SHARED_TEXT.stopped(app));
      emailBox = null;
      return;
    }
    const btn = box.querySelector('button');
    if (btn) btn.disabled = false;
    box.setAttribute('data-failed', '1');
    box.firstChild?.replaceWith(`${EMAIL_SHARED_TEXT.failed} `);
  }

  function stopAutoApproveButton(label: string): HTMLElement {
    // "Stop auto-approving" is Passport Home's word for the same stop (home-devices.ts): one word on both.
    const box = d.h('div', { class: 'auto-approve' }, d.h('p', {}, 'Auto-approving under ', d.h('strong', {}, label), ' is on.'));
    const btn = d.h('button', { class: 'link', attrs: { type: 'button' } }, 'Stop auto-approving');
    btn.addEventListener('click', (e) => {
      if (!isGesture(e)) return;
      post({ t: 'hana:auto-approve-stop' });
      box.replaceChildren(d.h('p', {}, 'Auto-approving stopped. Every request will ask you again.'));
    });
    box.append(btn);
    return box;
  }

  /** A new request replaces the one on screen: the unanswered one is rejected first. */
  function replaceCurrent(id: string): void {
    if (current && current.msg.id !== id) post(result(current, false));
    // The announcer starts empty for each new screen, so one with the same words as the last is said again.
    quietly(() => unannounce());
    current = null;
    primary = null;
    raiseToRed = null;
    preview?.stop();
    preview = null;
  }

  /**
   * A guarded press of Approve on request `forId`. With the EVM transaction preview on show and its result older than
   * 10 s, it is tried out once more first (decision 5 of D976, at most 3 s): if that is worse (more or new leaving, less
   * or nothing of what was arriving, a new warning, a failure, too many tokens, the providers disagreeing:
   * `recheckVerdict`), the window doesn't answer: the new result is on show with its amber line, and the guard
   * restarts, so the user looks and presses again. Otherwise (not worse, with the fresh result on show; or the re-check
   * couldn't run) the press goes through. A press while the re-check runs does nothing more.
   */
  function approvePressed(forId: string): void {
    const p = preview;
    // Solana and Sui phase 3b: a token send's check holds Approve (checked here too, not only through `disabled`).
    if (p?.busy || held()) return;
    const recheck = p?.beforeApprove() ?? null;
    if (!recheck) {
      answer(true);
      return;
    }
    guard.rendered();
    quietly(() => hint.rendered(primary !== null));
    void recheck.then((verdict) => {
      if (stopped || current?.msg.id !== forId || preview !== p) return;
      if (verdict === 'go') answer(true);
      else {
        guard.rendered();
        quietly(() => hint.rendered(primary !== null));
      }
    });
  }

  /**
   * The refusal for a request this window can't read or show: no Approve. The plain line, what to do, and the reason
   * (a developer's words) folded, for support (D853).
   */
  const unreadable = (problem: string, app: string, address?: string, testAppLine: HTMLElement | null = null): HTMLElement[] => [
    alert(d, 'danger', { class: 'danger' }, `${BRAND.company} can’t read this request, so it can’t be approved.`),
    d.h('p', { class: 'unreadable-next' }, UNREADABLE_NEXT[0], appWords(d, app, APP_IN_LINE), UNREADABLE_NEXT[1]),
    d.h('details', { class: 'request-details unreadable-reason' }, d.h('summary', { class: 'details-toggle' }, DETAILS_LABELS.show), address ? accountRow(address) : null, testAppLine, d.h('p', { class: 'muted' }, 'Error (for support): ', d.h('code', { class: 'mono' }, problem))),
  ];

  function showRequest(msg: WindowMessage<'hana:approve-request'>): void {
    replaceCurrent(msg.id);
    // A window showing a message takes only the request for it; the vault never sends it another first.
    const shownFirst = earlyMessage;
    const input: ApprovalDigestInput = {
      id: msg.id,
      kind: msg.kind,
      chain: msg.chain,
      address: msg.address,
      parentOrigin: msg.parentOrigin,
      context: msg.context,
      bytes: msg.bytes,
    };
    let decoded: DecodedApproval | null = null;
    let problem = '';
    try {
      if (shownFirst && !isMessageShown(shownFirst, msg)) throw new DecodeError('unsupported', 'This isn’t the message shown before');
      // A Solana request only in a build with the Solana switch on (the vault has no Solana address otherwise): this
      // window's own check, not the vault's word. Shown as unreadable, with no Approve.
      if (msg.chain === 'solana' && !env.solana) throw new DecodeError('unsupported', 'Solana is off in this Journear Passport build');
      // A Sui request likewise only in a build with the Sui switch on.
      if (msg.chain === 'sui' && !env.sui) throw new DecodeError('unsupported', 'Sui is off in this Journear Passport build');
      // A sponsored action is checked against this build's own sponsor chains (its delegate and relayer) and the page's
      // clock (its deadline), never the vault's word.
      // M5f: a Sodax deposit from Sui is read only for a demo request in a build with Sui and Sui mainnet's view (the
      // vault signs one only there), with the recipient shown, not bound: this page has no binding of its own (the vault
      // bound it to the user's wallets before this window got it; the reviewed card binds it again to `ownAddresses`).
      // M5g: a deposit of whole coins with the amount the vault read for them (suiWholeCoinOf), which the reader uses only
      // for exactly the deposit's coins; without it, it is unread, with no Approve.
      const wholeCoin = suiWholeCoinOf(msg);
      const sodaxSui = msg.chain === 'sui' && msg.testApp === true && demoOn(msg) && env.sui && env.suiMainnet ? { sodaxSui: { chainIdentifier: SUI_MAINNET_CHAIN_IDENTIFIER, listing: MAINNET_DEMO, receivers: 'shown' as const, nowMs: now(), ...(wholeCoin ? { wholeCoin } : {}) } } : {};
      decoded = decodeApprovalRequest(input, { ...(env.evmSponsor ? { sponsorChains: env.evmSponsor } : {}), nowMs: now(), ...sodaxSui, ...sodaxSolanaOf(msg) });
    } catch (err) {
      problem = err instanceof DecodeError ? err.message : 'The request could not be read.';
    }
    const auto = msg.autoApprove;
    const supportId = msg.supportId ? supportIdLine(msg.supportId) : null;
    // D976 phase 2: the EVM transaction preview, only with the build's switch on and only for an EVM transaction (the
    // renderer then asks it for a slot, which it gives only where the preview applies). Solana and Sui phase 2: a
    // plain SOL or SUI send's test run, only with its switch on; silent unless something is wrong.
    const onAddedFor = (self: () => WindowPreview | null) => () => {
      // The slot gained something to read, or its "See all" moved the page: a click carried across the change never
      // approves.
      if (stopped || current?.msg.id !== msg.id || preview !== self()) return;
      // D1049: a red line from the test run turns the buttons to the red form, in place and for good (never back,
      // whatever a later re-check shows), before the guard restarts. A preview that can't say is taken as red.
      if (raiseToRed || logosOn) {
        let red = true;
        try {
          red = self()?.danger() ?? true;
        } catch {
          red = true;
        }
        if (red) quietly(() => raiseToRed?.());
        // No coin logos beside a red line, from here on.
        if (red && logosOn) {
          quietly(() => {
            for (const el of d.doc.querySelectorAll('.request')) lettersOnly(el);
          });
        }
      }
      guard.rendered();
      quietly(() => hint.rendered(primary !== null));
    };
    // M2f: the request's own network picks the source (the decoded context: what the digest binds).
    const solanaSource: SolanaTestRunSource | null = decoded?.kind === 'solana_tx' ? (solanaSources?.forNetwork(decoded.network, { testApp: msg.testApp === true }) ?? null) : null;
    const suiSource: SuiTestRunSource | null = decoded?.kind === 'sui_tx' ? (suiSources?.forNetwork(decoded.network) ?? null) : null;
    // The staff mainnet demo's EVM preview: only in a build with `evmMainnetPreview`, for a request on one of its
    // chains that the vault opened under the demo and that the window's own assessment of the bytes accepts (the
    // three-part gate, mainnetDemoPreviewWanted). Otherwise nothing of it runs and nothing is fetched for it.
    // The window's own assessment of the bytes under the demo (what the vault will hold them to): the preview's gate,
    // and the router wallet's checked name (only for a request the demo accepts).
    let assessed: DemoAssessment | null = null;
    const demoAssessed = (): DemoAssessment => (assessed ??= assessMainnetDemo(input, now(), parseMainnetDemoPrices(msg.demoPrices, null) ?? fixedMainnetDemoPrices(), 'shown', undefined, undefined, demoConfigOf(msg)));
    const demoAssessedOk = (): boolean => demoAssessed().ok;
    const mainnetPreview =
      decoded?.kind === 'evm_tx' &&
      mainnetDemoPreviewWanted(env, {
        chainId: decoded.chainId,
        testApp: msg.testApp === true,
        mainnetDemo: demoOn(msg),
        demoNetwork: demoNetworkOf(decoded, demoConfigOf(msg)) !== null,
        assessedOk: demoAssessedOk,
        pinnedTarget: () => sonicPreviewTarget(decoded.tx, demoConfigOf(msg)),
      });
    const forThis: WindowPreview | null =
      // Solana phase 3b (D1113): a token send's check, on every window that shows one, the build's switch on or not
      // (without providers it holds Approve with "couldn't check": the vault refuses those first).
      env.solana && decoded?.kind === 'solana_tx' && decoded.send === 'token'
        ? solanaTokenCheck({ d, decoded, messageBytes: msg.bytes, appName: msg.appName, source: solanaSource, now, onAdded: onAddedFor(() => forThis) })
        : // M6h: a Sodax deposit's check (gate 2), on every window that shows one: Approve stays off until the run is
        // exactly the deposit (without providers it holds Approve with "couldn't check": the vault refuses those first).
        env.solana && decoded?.kind === 'solana_tx' && decoded.send === 'sodax'
        ? solanaDepositCheck({ d, decoded, messageBytes: msg.bytes, appName: msg.appName, source: solanaSource, now, onAdded: onAddedFor(() => forThis) })
        : solanaSource && decoded?.kind === 'solana_tx' && decoded.send === 'sol'
        ? solanaWindowPreview({ d, decoded, messageBytes: msg.bytes, appName: msg.appName, source: solanaSource, now, onAdded: onAddedFor(() => forThis) })
        : // Sui phase 3b, as Solana's: a Sui token send's check, on every window that shows one (without providers it
        // holds Approve with "couldn't check": the vault refuses those first, sui_token_check_off).
        env.sui && decoded?.kind === 'sui_tx' && decoded.send === 'token'
        ? suiTokenCheck({ d, decoded, txBytes: msg.bytes, appName: msg.appName, source: suiSource, now, onAdded: onAddedFor(() => forThis) })
        : suiSource && decoded?.kind === 'sui_tx' && decoded.send === 'sui'
        ? suiWindowPreview({ d, decoded, txBytes: msg.bytes, appName: msg.appName, source: suiSource, now, onAdded: onAddedFor(() => forThis) })
        : mainnetPreview && decoded?.kind === 'evm_tx'
        ? windowPreview({
            d,
            decoded,
            from: msg.address,
            appName: msg.appName,
            ...(logosOn ? { logos: true as const } : {}),
            chains: mainnetPreviewChains(env),
            source: mainnetSourceFor,
            mainnetDemo: true,
            now,
            onAdded: onAddedFor(() => forThis),
          })
        : previewOn && decoded?.kind === 'evm_tx'
        ? windowPreview({
            d,
            decoded,
            from: msg.address,
            appName: msg.appName,
            ...(logosOn ? { logos: true as const } : {}),
            chains: previewChains(env),
            source: sourceFor,
            now,
            onAdded: onAddedFor(() => forThis),
          })
        : null;
    // The new screen is built off the page first. If anything in it fails, the window shows that this request can't be
    // approved, with no Approve button, rather than leaving the previous screen up (review N1). Only once a screen is
    // ready does `current` become the new request; until then nothing on screen answers anything (replaceCurrent).
    let screen: HTMLElement;
    let approvable = decoded !== null;
    let row: ReturnType<typeof buttons>;
    let plain = false;
    try {
      // A test app's request the popup itself reads as for a demo mainnet (the vault signs those only under the demo).
      const demo = msg.testApp && decoded ? demoNetworkOf(decoded, demoConfigOf(msg)) : null;
      // The test-app badge (2026-12-08): the badge in the header, a note in view only about this request's
      // signature, and the note about the app in the fold.
      const marks = marksFor(msg, decoded, demo !== null);
      // D896: the app's partner labels the vault sent (its own fresh read, checked there), parsed again here.
      const labels = windowLabelDocuments(msg.partnerLabels, env.network);
      // D1078: with the switch on, the vault's ownAddresses (piece B, as the validator took them) for the reviewed
      // reading, and whether it gives this request its card (the same pure reading the summary makes).
      // `now()` is the device's clock. The deadline check that counts is the vault's on its server-corrected clock: it
      // sends ownAddresses only for a swap whose deadline is after now and at most an hour away, and without them there
      // is no card.
      // One reading of the clock for this render: the card check and the request's view (its summary, which reads the
      // card again) get the same time, so they can't disagree about a deadline that comes between two reads.
      const renderNowMs = now();
      const own = ownAddressesOf(msg);
      // A Sodax swap or bridge under the demo (Base, Arbitrum, Sonic, Stellar), and a permission before one, show the
      // demo's own short reading; nothing about the limit or the demo is in view.
      const demoCtx = demo !== null && demoOn(msg) && (msg.chain === 'evm' || msg.chain === 'stellar') && demoAssessedOk() ? { demoSodax: demoSodaxView(demoAssessed(), msg.address, own), demoSodaxSpenders: demoSodaxSpenders(demoAssessed(), msg.address, demoConfigOf(msg)) } : null;
      const notes = [
        marks.inView === null ? null : alert(d, 'info', { class: 'note test-app' }, marks.inView),
        // The out-of-policy case (the confirm pattern's warning alert): why the app's rules didn't sign this one.
        auto?.reason ? alert(d, 'warning', { class: 'note out-of-policy' }, d.h('span', {}, OUT_OF_POLICY_TEXT[0], appWords(d, msg.appName, APP_IN_LINE), OUT_OF_POLICY_TEXT[1]), ' ', d.h('span', {}, `Why: ${autoApproveReasonText(auto.reason)}.`)) : null,
        // The paused case, in the out-of-policy line's place (the two never come together): an information line among
        // the page's notes, so below every warning. Only on the vault's flag, and only where there is an Approve.
        msg.autoApprovePaused === true && decoded ? alert(d, 'info', { class: 'note auto-approve-paused' }, AUTO_APPROVE_PAUSED_TEXT) : null,
      ];
      const view = decoded
        ? renderRequest(d, decoded, msg.appName, { ...(logosOn ? { logos: true as const } : {}), envNetwork: env.network, testApp: msg.testApp === true, testAppNoteHere: msg.testApp === true && !demo && !demoOn(msg), parentOrigin: msg.parentOrigin, address: msg.address, accountFact: accountValue(d, msg.chain, msg.address), notes, detailsExtra: [accountRow(msg.address), testAppDetails(marks.inDetails), supportId], nowMs: renderNowMs, ...(env.nearReviewed ? { reviewedNear: env.nearReviewed } : {}), ...(labels.length > 0 ? { partnerLabels: labels, ...(msg.partnerLabelFacts ? { labelFacts: msg.partnerLabelFacts } : {}) } : {}), ...(forThis ? { preview: (summary: Parameters<WindowPreview['place']>[0]) => forThis.place(summary) } : {}), ...(rejectFirst ? { markRed: true as const } : {}), ...(reviewedOn && !demoCtx?.demoSodax ? { reviewedPrograms: { own, list: WINDOW_REVIEWED_PROGRAMS, notes: WINDOW_REVIEW_NOTES } } : {}), ...(demoCtx?.demoSodax ? { demoSodax: demoCtx.demoSodax } : {}), ...(demoCtx ? { demoSodaxSpenders: demoCtx.demoSodaxSpenders } : {}), ...(routerWalletOf(msg, decoded, demoAssessedOk) ?? {}) })
        : d.h('div', { class: 'request' }, supportId, ...notes, ...unreadable(problem, msg.appName, msg.address, testAppDetails(marks.inDetails)));
      // D1049: plain only when the window read the request and its view says it has no red box.
      plain = decoded !== null && viewIsPlain(view);
      row = buttons('request', decoded !== null, msg.id);
      screen = d.h(
        'section',
        { class: 'panel approve' },
        requestHeader(msg, marks.badge),
        // D912: right under who is asking, before anything else: the other apps that use this wallet (none: nothing).
        shownFirst ? null : sharedWalletLine(d, msg.otherApps, msg.otherAppsUnknown),
        // D974: a request the window reads has the account as a row among its facts; one it can't keeps the line.
        decoded ? null : accountLine(d, msg.chain, msg.address),
        msg.emailShared && !shownFirst ? emailSharedLine(msg.appName) : null,
        // D808: the plain summary first, then the warnings and these notes (never folded), then the details, where the
        // Support ID goes. An unreadable request keeps the Support ID and the notes in view.
        view,
        // The two lines above, known only now, when the message was already on show: under it, right above the buttons,
        // so nothing being read moves.
        shownFirst ? sharedWalletLine(d, msg.otherApps, msg.otherAppsUnknown) : null,
        shownFirst && msg.emailShared ? emailSharedLine(msg.appName) : null,
        // In a window that waited nothing sits under the buttons, so they stay where they were.
        waited && auto?.active ? stopAutoApproveButton(auto.label) : null,
        row.el,
        !waited && auto?.active ? stopAutoApproveButton(auto.label) : null,
      );
      // D1049: inside the try, so a fault here shows the refusal below, never a blank window.
      decideForm(row, screen, plain);
    } catch {
      approvable = false;
      plain = false;
      forThis?.stop();
      // Who is asking stays named here too, unless building it is what failed.
      let head: HTMLElement | null = null;
      try {
        // The badge's name here claims nothing about the request (it couldn't be shown): as for one the window can't
        // read, the demo's name with the demo on, otherwise the advice, true for any request.
        head = requestHeader(msg, marksFor(msg, null, false).badge);
      } catch {
        head = null;
      }
      row = buttons('request', false, msg.id);
      screen = d.h('section', { class: 'panel approve' }, head, d.h('div', { class: 'request' }, ...unreadable('The request could not be shown.', msg.appName)), row.el);
      refusalForm(row, screen);
    }
    current = { kind: 'request', msg, input, decodable: approvable, ownAddresses: ownAddressesOf(msg) };
    state = 'request';
    showScreen(screen);
    guard.rendered();
    quietly(() => hint.rendered(primary !== null));
    // Screen readers hear the new request when it replaced another (display only: after the guard, never past `quietly`).
    quietly(() => announce(screen));
    // The test run starts once the window is on screen (nothing when it gave no slot).
    preview = approvable ? forThis : null;
    if (!approvable) forThis?.stop();
    preview?.start();
    // Boxes that hold more than they show say so, now that they are laid out, and again whenever their size changes.
    stopWatching?.();
    stopWatching = watchOverflowing(win.document, win as unknown as Parameters<typeof watchOverflowing>[1]);
  }

  const consentRefusal = (): HTMLElement => d.h('div', { class: 'consent' }, d.h('h1', {}, 'Automatic approvals'), alert(d, 'danger', { class: 'danger' }, `${BRAND.company} couldn’t check this app’s rules for automatic approvals, so they can’t be allowed.`));

  function showConsent(msg: WindowMessage<'hana:consent-request'>): void {
    replaceCurrent(msg.id);
    // The popup validates the policy itself and recomputes its id: it shows and binds only a policy whose id is the
    // one the vault will store the consent under.
    let policy: AutoApprovePolicyV1 | null = null;
    const validated = validateAutoApprovePolicy(msg.policy);
    // A window showing a message takes only the request for it (showRequest).
    if (validated.ok && !earlyMessage) {
      try {
        policy = policyId(validated.policy) === msg.policyId ? validated.policy : null;
      } catch {
        policy = null;
      }
    }
    // Built off the page first, as a request is: a failure shows the refusal, never the previous screen (review N1).
    let screen: HTMLElement;
    let valid = policy !== null;
    let row: ReturnType<typeof buttons>;
    let plain = false;
    try {
      const view = policy ? renderPolicy(d, { policy, appName: msg.appName, parentOrigin: msg.parentOrigin, expiresAtMs: msg.expiresAtMs, nowMs: now(), ...(rejectFirst ? { markRed: true as const } : {}), ...(simplerConsent ? { simple: true as const } : {}) }) : consentRefusal();
      // D1049: plain only for a policy the window checked whose view says it has no red line.
      plain = policy !== null && viewIsPlain(view);
      row = buttons('consent', policy !== null, msg.id);
      screen = d.h('section', { class: 'panel consent' }, header(msg), sharedWalletLine(d, msg.otherApps, msg.otherAppsUnknown), consentTestAppNote(msg), view, row.el);
      // D1049: inside the try, so a fault here shows the refusal below, never a blank window.
      decideForm(row, screen, plain);
    } catch {
      valid = false;
      plain = false;
      row = buttons('consent', false, msg.id);
      screen = d.h('section', { class: 'panel consent' }, consentRefusal(), row.el);
      refusalForm(row, screen);
    }
    current = { kind: 'consent', msg, valid };
    state = 'consent';
    showScreen(screen);
    guard.rendered();
    quietly(() => hint.rendered(primary !== null));
    quietly(() => announce(screen));
  }

  /** Says bye, so the vault stops reusing this window, and closes it. */
  function byeAndClose(): void {
    if (state === 'closed') return;
    post({ t: 'hana:approve-bye' });
    close();
  }

  /**
   * Closes after `ms` (KEEP_OPEN_MS) without a request. `onSecond`, only where the screen shows a countdown, gets the
   * whole seconds left now and at each whole second after, all read from this one deadline, so a throttled background
   * timer can't make the number wrong. A new request or a close clears both timers (clearIdle).
   */
  function idleClose(ms = KEEP_OPEN_MS, onSecond?: (secondsLeft: number) => void): void {
    clearIdle();
    const deadline = now() + ms;
    idleTimer = setTimeout(byeAndClose, ms);
    if (!onSecond) return;
    const tick = () => {
      const left = deadline - now();
      if (left <= 0) return;
      onSecond(Math.ceil(left / 1000));
      countdownTimer = setTimeout(tick, left % 1000 || 1000);
    };
    tick();
  }

  const loadingView = () => d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Review request'), d.h('p', { class: 'muted' }, 'Loading the request…')));

  /** Whether `c` can be approved at all: a request the popup decoded, a policy it validated. */
  const answerable = (c: Current): boolean => (c.kind === 'request' ? c.decodable : c.valid);

  /** The answer to `c`, with the digest of exactly what was rendered for it. */
  function result(c: Current, approved: boolean): Record<string, unknown> {
    if (c.kind === 'request') return { t: 'hana:approve-result', id: c.msg.id, approved: approved && answerable(c), digest: approvalDigest(c.input) };
    const { id, policyId: pid, parentOrigin, expiresAtMs } = c.msg;
    return { t: 'hana:consent-result', id, allowed: approved && answerable(c), digest: consentDigest({ id, policyId: pid, parentOrigin, expiresAtMs }) };
  }

  /** A check mark in the system's success colours (css/approval.css), for an answer that went ahead. Decorative: the heading says it. */
  function checkMark(): SVGSVGElement {
    const SVG = 'http://www.w3.org/2000/svg';
    const el = (tag: string, attrs: Record<string, string>) => {
      const node = d.doc.createElementNS(SVG, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      return node;
    };
    const svg = el('svg', { class: 'outcome-mark', viewBox: '0 0 24 24', width: '26', height: '26', 'aria-hidden': 'true', focusable: 'false' }) as SVGSVGElement;
    svg.append(el('circle', { class: 'bg', cx: '12', cy: '12', r: '12' }), el('path', { class: 'tick', d: 'M7 12.5l3.4 3.4L17 9' }));
    return svg;
  }

  /**
   * The screen after an answer (D471): what it did, in words true for each kind (an approved request is not yet a sent
   * transaction; a consent signs nothing), the time left, Close now. `accepted` is the value the vault was sent. The
   * app's name goes in as a node, as everywhere on this page: text only, and bidi-isolated (`strong`).
   */
  /** The answered screens' Close now. */
  function closeNowButton(): HTMLButtonElement {
    const closeNow = d.h('button', { class: 'secondary jp-btn jp-btn-secondary', attrs: { type: 'button', id: 'approve-close' } }, 'Close now') as HTMLButtonElement;
    const shownAt = now();
    closeNow.addEventListener('click', (e) => {
      // The rest of a double-click on Approve or Reject, or taps carried over from that screen, must not close the
      // window and cost the follow-up: in a short or scrolled window this can sit where those buttons were. So the
      // same 1 s as D36, which is enough here (a press of Close now can't sign anything, so one tap does it), and the
      // page never focuses it, so a held Enter can't reach it.
      if (isGesture(e) && now() - shownAt >= GUARD_DELAY_MS) byeAndClose();
    });
    return closeNow;
  }

  function answeredView(c: Current, accepted: boolean, countdown: HTMLElement): HTMLElement {
    const consent = c.kind === 'consent';
    const heading = accepted ? (consent ? 'Allowed' : 'Approved') : consent ? NOT_ALLOWED_TEXT.heading : 'Rejected';
    // D1007 piece 1: an approved request tells the person to go back (it was "You can go back to {App}.", which left
    // some people waiting in this window); a consent keeps its line.
    const back = consent ? ANSWERED_BACK.consent : ANSWERED_BACK.request;
    // D1056 (switch on): a request answered while more were waiting when it was drawn: the next one is about to appear
    // here, so "Go back to {App}." would be untrue; the window's loading line takes its place (after Reject, under
    // "Nothing was sent or approved."). The countdown and Close now stay, so the window still closes if none comes.
    const moreWaiting = queueLine && c.kind === 'request' && c.msg.queued > c.msg.position;
    const loading = (): HTMLElement => d.h('p', { class: 'muted' }, QUEUE_LINE_TEXT.loading);
    const lines = accepted
      ? moreWaiting
        ? [loading()]
        : [d.h('p', {}, back[0], appWords(d, c.msg.appName, APP_IN_LINE), back[1]), d.h('p', { class: 'muted' }, 'If it needs another approval, it’ll appear here.')]
      : [d.h('p', {}, consent ? NOT_ALLOWED_TEXT.line : 'Nothing was sent or approved.'), moreWaiting ? loading() : null];
    const closeNow = closeNowButton();
    // The result is the live region; the countdown stays outside it, so it isn't announced every second.
    return d.h(
      'section',
      { class: 'panel answered' },
      d.h('div', { attrs: { role: 'status' } }, d.h('h1', { class: 'outcome' }, accepted ? checkMark() : null, heading), ...lines),
      d.h('div', { class: 'answered-foot' }, countdown, closeNow),
    );
  }

  function answer(approved: boolean): void {
    const c = current;
    if (!c) return;
    current = null;
    primary = null;
    raiseToRed = null;
    preview?.stop();
    preview = null;
    const delivered = post(result(c, approved));
    guard.cleared();
    quietly(() => hint.cleared());
    quietly(() => unannounce());
    if (stopped) return;
    const accepted = approved && answerable(c);
    if (!accepted) {
      // Reject, Don't allow: true whatever the vault does with it (nothing is signed or allowed).
      showAnswered(c, false);
      return;
    }
    // D1054: "Approved" / "Allowed" only on the vault's word. No vault took it (the partner page closed or navigated
    // away): not approved. A vault that answers every result: wait for its word. An older vault, which never
    // answers: as before.
    if (!delivered || vaultGone()) {
      // Nothing reached a vault at the press: it can't have been signed. A word for it (it can't come from a vault
      // that is gone; kept only so a mistaken "gone" can't hide an approval) still counts.
      showNotApproved();
      notApprovedFor = c;
      return;
    }
    if (!vaultConfirms) {
      showAnswered(c, true);
      return;
    }
    state = 'answering';
    // The screen stays as it is, its buttons off, for the instant the vault's word takes.
    for (const b of d.doc.querySelectorAll<HTMLButtonElement>('.actions.decide button')) b.disabled = true;
    // D1055: past ANSWER_WAIT_MS it says it is still checking and goes on waiting; nothing is decided here.
    awaiting = { c, timer: setTimeout(() => showStillChecking(c), ANSWER_WAIT_MS), check: setTimeout(checkVaultGone, VAULT_CHECK_MS) };
  }

  /**
   * D1055: while waiting, the vault verifiably gone (same strict rule as at the press). The answer was delivered at the
   * press, so the vault may have taken it and signed before it went: never "Nothing was sent" here. The window says it
   * is still checking at once (with Close now) and keeps the id, so a late word for it still counts.
   */
  function checkVaultGone(): void {
    const a = awaiting;
    if (!a || stopped) return;
    if (vaultGone()) {
      clearTimeout(a.timer);
      showStillChecking(a.c);
      return;
    }
    a.check = setTimeout(checkVaultGone, VAULT_CHECK_MS);
  }

  /** D1055: a confirming vault has not answered yet; the wait goes on (only the vault's word or the vault going ends it). */
  function showStillChecking(c: Current): void {
    if (awaiting?.c !== c || stopped) return;
    d.show(
      d.h(
        'section',
        { class: 'panel answered', attrs: { 'aria-busy': 'true' } },
        d.h('div', { attrs: { role: 'status' } }, d.h('h1', { class: 'outcome' }, STILL_CHECKING_TEXT.heading), d.h('p', {}, STILL_CHECKING_TEXT.line[0], appWords(d, c.msg.appName, APP_IN_LINE), STILL_CHECKING_TEXT.line[1])),
        // A way out if the app's tab never comes back: Close now, as on the other end screens (no countdown here).
        d.h('div', { class: 'answered-foot' }, closeNowButton()),
      ),
    );
  }

  /** D1054: the vault's word on the answer awaited; other ids are not this window's. */
  function onAnswered(id: string, outcome: 'approved' | 'rejected' | 'not_recorded'): void {
    const late = notApprovedFor;
    if (late && late.msg.id === id && outcome === 'approved') {
      notApprovedFor = null;
      showAnswered(late, true);
      return;
    }
    const a = awaiting;
    if (!a || a.c.msg.id !== id) return;
    endAwaiting();
    if (outcome === 'approved') showAnswered(a.c, true);
    // D1064: an Allow the vault couldn't save: nothing was turned on, said as a Don't allow says it.
    else if (outcome === 'not_recorded' && a.c.kind === 'consent') showAnswered(a.c, false);
    else showNotApproved();
  }

  function endAwaiting(): void {
    notApprovedFor = null;
    if (awaiting) {
      clearTimeout(awaiting.timer);
      clearTimeout(awaiting.check);
    }
    awaiting = null;
  }

  /** The answered screen (D471), with its countdown. */
  function showAnswered(c: Current, accepted: boolean): void {
    state = 'waiting';
    const countdown = d.h('p', { class: 'countdown muted' });
    d.show(answeredView(c, accepted, countdown));
    countdownClose(countdown);
  }

  /** D1054: an Approve or Allow that was not taken, with the same countdown and Close now. */
  function showNotApproved(): void {
    state = 'waiting';
    const countdown = d.h('p', { class: 'countdown muted' });
    d.show(
      d.h(
        'section',
        { class: 'panel answered' },
        d.h('div', { attrs: { role: 'status' } }, d.h('h1', { class: 'outcome' }, NOT_APPROVED_TEXT.heading), d.h('p', {}, NOT_APPROVED_TEXT.line)),
        d.h('div', { class: 'answered-foot' }, countdown, closeNowButton()),
      ),
    );
    countdownClose(countdown);
  }

  function countdownClose(countdown: HTMLElement): void {
    idleClose(KEEP_OPEN_MS, (seconds) => {
      countdown.textContent = `Closing in ${seconds} s`;
    });
  }

  if (isFramed(win)) {
    state = 'error';
    d.show(errorView(d, 'Approval stopped', `The ${BRAND.product} approval window can’t run inside another page.`));
  } else if (!opened) {
    state = 'error';
    d.show(errorView(d, 'Nothing to review', 'This approval link is not valid. Start again from the app.'));
  } else if (!opener) {
    state = 'error';
    d.show(errorView(d, 'Nothing to review', `Open this window from the ${BRAND.product} button in the app.`));
  } else {
    for (const [t, l] of listeners) win.addEventListener(t, l);
    win.document.addEventListener('visibilitychange', onVisibility);
    if (earlyOn) win.document.addEventListener('click', onClickCapture, true);
    if (opened.mode === 'vault') {
      loadingView();
      sayHello();
      idleClose();
    } else {
      // Blank at first: a request covered by the app's accepted policy (or refused) closes this window before it says
      // anything. Nothing on it can be approved until the vault sends a request.
      d.show(d.h('section', { class: 'panel', attrs: { 'aria-busy': 'true' } }));
      loadingTimer = setTimeout(loadingView, LOADING_DELAY_MS);
      sayHello();
      idleClose(ADOPT_TIMEOUT_MS);
    }
  }

  return {
    get state() {
      return state;
    },
    get ownAddresses() {
      return current?.kind === 'request' ? current.ownAddresses : null;
    },
    guard,
    stop,
  };
}
