// `GET {authOrigin}/home`: Passport Home (was Hana Home). One Journear page where a user signs in with Google or an
// email code and sees their wallets in the apps they use with Journear, whether Journear can still open each, its
// addresses and its Support ID. Looking derives no key and sends no chain transaction: the lists come from
// `GET /v1/home/apps`.
//
// Its views (structure A, D888, D893), all at the one address `/home`:
//   - "Your wallets", the front page: the user's wallets as rows (one per listing; a row names the apps that share the
//     wallet), "Your account" (two rows: "Devices and auto-approve" and "Your name", each opening its own view), and
//     "Other apps" last (find an app by name, and the apps where Journear has no wallet on record for the user);
//   - a wallet's page, "Wallet details" ("App details" for an app where the user has no wallet): the apps, whether the
//     wallet needs them, then three tabs (D895): Addresses (its addresses, its Support ID); Security: "Ways to sign in"
//     (home-sign-ins.ts, D874), "Devices and auto-approve" (home-devices.ts) and one card, "What these apps get from
//     you" (D901: the email sharing, from home-devices.ts, and "Your name", home-profile.ts, D714); and Move wallet, a
//     collapsed section that lets the user open the wallet and take its private key to another wallet app
//     (home-export.ts): it does nothing until the user expands it and signs in again, and nothing in the page's address
//     can open or start it;
//   - "Devices and auto-approve" and "Your name" for every wallet.
// Each view's `h1` names it, and so does the window's title ("Your wallets – Passport Home"). The browser's Back and
// Forward move between the front page and a view (D893): opening a view adds a history entry at the same address that
// carries only an opaque marker (`HomeSteps`), so Back returns to "Your wallets" instead of leaving Home and its
// sign-in; Back from the front page leaves Home as before. On a wallet's page only entering "Move wallet" adds an entry
// (D901).
//
// Sign-in, with Google or an email code (`SIGN_IN_METHODS`). Google: a click opens a child `/login?mode=home` (as the
// export window opens its own), which takes `hana:home-params` only from this page, goes to Google with a nonce that
// commits to a key made for this sign-in, and relays Google's answer through the login relay. The shared Google client
// is used while one is in force, else Hana Home's exit client (D490), whose answer comes back through `/home/callback`
// (D491). This page checks the token against Google's keys. Email (D463): the code screens are on this page
// (home-email.ts); the issuer's Home route signs a token whose nonce commits to the key, and the API checks it against
// the chain's email keys. Then every API call is signed with that key (home-api.ts). A new sign-in always makes a new
// key. Two methods are two accounts, even with the same id (D559).
//
// A passkey (piece 6-6, D1028, D1032, D1039, D1083): "Sign in with a passkey" (no create: Home makes no wallet) where
// this build has a passkey domain on the auth origin's own host and the API says Home's passkey exit client is in force
// (`passkeySignIn`). No child window: the page asks the device for an ordinary proof for `hana-home` over the Home
// key's nonce, ending when the Home sign-in ends, and checks it as the contract will (home-passkey.ts) before it signs
// anything with it. The passkey's wallets come from the chain, not the API's list (the directory keeps no passkey row):
// `get_identity` on both NEAR providers for each wallet Home lists. Opening a wallet and its move are one passkey
// prompt each (home-export.ts); a waiting removal has "Keep this passkey" on the passkey's row (home-passkey-keep.ts).
// A passkey has no name on Home (the Tech Lead, 2026-12-11, D1032): the name parts are hidden.
//
// The sign-in lasts 15 minutes. The page tells its end from the identity's own end and from a 401; it warns two
// minutes before; when it ends, everything on screen stays and nothing is fetched until the user signs in again; no
// request is ever sent again by the page itself.
//
// SECURITY:
// - The identity (key, token, `sub`) is in memory only: never in storage, a URL, a message other than the one to the
//   child (which carries the public key and the relay key, no token) or a log. So is an email sign-in's address: it is
//   sent to the issuer only, and kept for the sign-in it was typed for (opening a wallet sends its code there).
// - The page never changes its own address (D555). The history entries it adds (D893) hold one opaque string: a random
//   tag made for the sign-in and the step's number. Which view a step shows, and for whom, is in this page's memory
//   only, so a reload, a sign-out or another account leaves entries that show nothing.
// - App names, origins and logos are partner-supplied. They reach the page only as text nodes, attribute values that
//   aren't URLs, and a logo `<img>` pinned to this build's files origin (logo.ts). Nothing here builds markup from a
//   string, and no partner string becomes a link.
// - The page drops its opener at load, refuses to run framed, takes messages only from its own child window, and acts
//   only on real clicks in its own page.
// - Nothing of a wallet address the page has only from the list (Journear's records, which a compromised API or D1 could
//   change) is in the page (D967): each chain is named "hidden until you open your wallet" until the wallet is opened on
//   this page (home-export.ts: "Show my addresses", or the move) and its own addresses worked out here from its key.
import { ApiError, HOME_EMAIL_AUDIENCE, type IdentityView, type Jwk, RELAY_KEY_BYTES, type RelayReadResponse, type WindowMessage, base64UrlEncode, decryptRelayPayload, isJsonFormToken, isRelayToken, parseWindowMessage, randomBytes, relayIdFor, sessionKeyFailure, verifyGoogleIdToken } from '@hana-id/core';
import { BRAND } from '@hana-id/brand';
import type { HanaEnv } from '../hana-env.ts';
import type { AuthApi } from './api.ts';
import { ServerClock } from './clock.ts';
import { type Child, type Dom, addressText, dom, headingText, maskedAddress, originText, supportCode, supportRequest } from './dom.ts';
import { sessionKeyText } from './errors.ts';
import { googleKeys } from './google-keys.ts';
import { HOME_APP_ID, HOME_MAX_APPS, HOME_MAX_SCOPE_APPS, HOME_SEARCH_MAX, HOME_SEARCH_MIN, type HomeAddress, type HomeApi, type HomeApp, type HomeAppsPage, type HomeAppsQuery, type HomeConfig, type HomeCoverage, type HomeIdentity, type HomeScope, homeChains, newHomeIdentity } from './home-api.ts';
import { HOME_DEVICES_TITLE, type HomeDevices, devicesLinked, startHomeDevices } from './home-devices.ts';
import { HOME_NAME_TITLE, type HomeProfileSection, startHomeProfile } from './home-profile.ts';
import { type HomeSignIns, startHomeSignIns } from './home-sign-ins.ts';
import { EMAIL_SUB_RE, type HomeEmailApi, type HomeEmailStep, emailTokenClaims, homeEmailStep } from './home-email.ts';
import { HOME_SHOW_TEXT, type HomeExport, type HomeExportPurpose, type HomeExportState, homeExportRoute, sameAddress, startHomeExport } from './home-export.ts';
import { HOME_PASSKEY_TEXT, type HomePasskeyOutcome, type KnownPasskey, homeHasWebAuthn, homePasskeyOffered, homePasskeyProof, homeSignInClaims, isPasskeyWallet, passkeyRemovedIn, readPasskeyWallets } from './home-passkey.ts';
import { type HomeProblem, homeProblem } from './home-problems.ts';
import { type ExportClipboard, type ScreenGuard, browserClipboard as exportClipboard, screenGuard } from './key-reveal.ts';
import type { NearReader } from './near-rpc.ts';
import { appLogo } from './logo.ts';
import { type GestureCheck, type PageWindow, isFramed, isUserGesture, randomName } from './page-window.ts';
import { type Toaster, toaster } from './toast.ts';
import { BTN, alert, icon, reservedLine } from './ui.ts';

/** How long before the sign-in's end the page warns. */
export const HOME_EXPIRY_WARN_MS = 2 * 60_000;
/** How long the page waits for Google's answer in the relay. */
export const HOME_LOGIN_LIMIT_MS = 5 * 60_000;
/** The sign-in child's path and query. */
export const HOME_LOGIN_CHILD = '/login?mode=home';
export const HOME_PATH = '/home';
/** The sign-in methods the page offers, each while `GET /v1/home/config` says it is open. */
export const SIGN_IN_METHODS = ['google', 'email'] as const;
const RELAY_WAIT_S = 25;
const CHILD_WATCH_MS = 500;
/** How long "Copied" stays. */
const COPIED_MS = 4000;
/** A copy that didn't work: the browser has no Clipboard API, or refused the write. */
const COPY_FAILED = Object.freeze({
  none: (what: string): string => `This browser can’t copy for you. Select the ${what} and copy it yourself.`,
  refused: (what: string): string => `This browser didn’t allow the copy. Select the ${what} and copy it yourself.`,
});
/** The sign-in's notice: two minutes before its end, and at the end (D553). */
const ENDING_TEXT = (minutes: number): string => `Your sign-in to ${BRAND.home} ends in about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}. Everything on screen stays. To load anything new after that, sign in again.`;
const ENDED_TEXT = `Your sign-in to ${BRAND.home} has ended. Everything on screen stays. To load anything new, sign in again.`;
/** The skip link's words (D888), the first thing Tab reaches on the page. */
export const HOME_SKIP_TEXT = 'Skip to content';

/**
 * Passport Home's own words for its views (D893): "wallet" is the main noun where the user's wallet is meant; "app"
 * stays where the partner's app is meant. In one place for the tests and the plain-words check.
 */
export const HOME_TEXT = Object.freeze({
  signedOutAbout: `See your wallets in the apps you use with ${BRAND.company}, and their addresses, in one place.`,
  walletsTitle: 'Your wallets',
  walletsLede: `Your wallets in the apps you use with ${BRAND.company}. Apps that share a wallet are listed together. Open a wallet to see its addresses.`,
  walletsLoading: 'Loading your wallets…',
  walletsEmptyTitle: 'No wallets yet',
  walletsEmpty: (account: string): string => `You don’t have a wallet with this ${account} yet. A wallet appears here after you sign in to an app with ${BRAND.company}.`,
  /** The signed-out small print (the Tech Lead, 2026-12-11, D1039), whatever ways to sign in Home offers. */
  signedOutHow: 'Sign in the way you do in those apps. You stay signed in for a short time, and not after you close or reload this page.',
  /** The signed-out page's last line, with the build's `logos` on: the notices Stellar's brand policy asks for (its own words) and Circle's suggests. */
  trademarks: 'This is independent software, not affiliated with, sponsored or endorsed by the Stellar Development Foundation. “Stellar” is a trademark of the Stellar Development Foundation. All rights reserved. All trademarks are property of their respective owners.',
  walletsFailedTitle: 'Your wallets didn’t load',
  walletsFailed: `${BRAND.home} couldn’t load your wallets. Try again in a moment.`,
  retry: 'Try again',
  linkedTitle: 'The app from your link',
  accountTitle: 'Your account',
  devicesRow: 'Where you’re signed in to your apps, and what may sign without asking',
  nameRow: 'A name for your apps, if you want one. No app gets it until you share it.',
  othersTitle: 'Other apps',
  othersLede: `Apps that use ${BRAND.company}, where ${BRAND.company} has no wallet on record for you.`,
  othersEmptyTitle: 'No other apps listed',
  othersEmpty: 'Some apps appear only when you search for their whole name.',
  othersFailed: 'The list of other apps didn’t load either. You can still find an app by name.',
  searchLabel: 'Find an app by name',
  searchHint: 'Some apps appear only when you type their whole name.',
  noResultsTitle: 'No app found with that name',
  noResults: 'Check the spelling, or type the app’s whole name.',
  back: 'Your wallets',
  /** After where an app runs, when its apps run on more websites (PR 116's review: "more" alone read as addresses). */
  moreSites: (n: number): string => ` and ${n} more ${n === 1 ? 'website' : 'websites'}`,
  walletTitle: 'Wallet details',
  appTitle: 'App details',
  walletApp: 'App that uses this wallet',
  walletApps: 'Apps that use this wallet',
  /**
   * D922: a listing carries some of its apps (10 in the list, up to 100 on a wallet's page) and says how many more
   * there are, so no app that uses the wallet is ever left out without a word. After the names in a row, and under the
   * apps on the wallet's page, with the button that shows them.
   */
  moreApps: (n: number): string => ` and ${n} more ${n === 1 ? 'app' : 'apps'}`,
  /**
   * `closed`: some of the apps not shown have closed or are paused (D922's review: the approval window counts only the
   * apps that can still ask, so Home says when its number includes others).
   */
  moreAppsLine: (n: number, mine: boolean, closed: boolean): string => {
    const apps = `${n} more ${n === 1 ? 'app' : 'apps'}`;
    const which = closed ? (n === 1 ? ', which has closed' : ', including some that have closed') : '';
    return mine ? `This wallet is also used on ${apps}${which}.` : `${apps[0]!.toUpperCase()}${apps.slice(1)} ${n === 1 ? 'is' : 'are'} listed with this one${which}.`;
  },
  moreAppsButton: 'Show all apps',
  moreAppsCap: (shown: number, left: number): string => `${BRAND.home} can show only ${shown} apps here, so ${left === 1 ? 'that one can’t' : `those ${left} can’t`} be listed.`,
  noAddress: `${BRAND.company} has no address on record for this wallet yet.`,
  /**
   * D967: nothing of an address that comes only from Journear's records (the API's list) is shown: each chain on record
   * is named, with these words, until the wallet is opened on this page (`Show my addresses`) and its own addresses
   * are worked out here. Above them, this line and the button; where the page can't open the wallet, its own line
   * (HOME_SHOW_TEXT.off) and no button.
   */
  addressesHidden: `Your addresses stay hidden until you press “Show my addresses”. You’ll sign in again so ${BRAND.company} can check they’re really yours.`,
  addressHidden: (chain: string): string => `${chain}: hidden`,
  addressesShow: 'Show my addresses',
  /**
   * D967: the opened wallet's addresses differ from Journear's records (the Addresses tab's words): a bold first line,
   * then which networks differ (`networks`: "Stellar", "Stellar and NEAR", …). Who to contact follows the Support ID
   * box (D970, the Tech Lead 2026-12-07): the app's support team, or on a wallet several partners' apps share (D925),
   * Journear support with the Journear Support ID.
   */
  addressesMismatchTitle: 'Check before you send',
  addressesMismatch: (networks: string, shared = false): string =>
    `${BRAND.company}’s records show a different address for this wallet on ${networks}. The addresses below come from your wallet itself: use these. If you’re unsure, ${shared ? `contact ${BRAND.company} support with your ${BRAND.company} Support ID` : 'contact the app’s support team with your Support ID'}.`,
  /**
   * D925 (D913 question 10): on a wallet several partners' apps share (a scope Journear marked), the organisation behind
   * them can see which of them the person uses. Home doesn't hold that organisation's name, so it isn't named (to
   * confirm, the Tech Lead).
   */
  sharedSeen: 'The company behind these apps can see which of them you use with this wallet.',
  /** The Support ID box: the usual line, and on such a wallet, the code labelled as Journear's own (D925, to confirm). */
  supportTitle: 'Support ID',
  supportLine: 'Give this to the app’s support team if you need help. It doesn’t reveal who you are.',
  supportSharedTitle: `${BRAND.company} Support ID`,
  // PR 153's review: true as worded (the company behind these apps can read this code too, an app's support team
  // shouldn't get it), and still plain.
  supportSharedLine: `Give this only to ${BRAND.company} support, not to an app’s support team. If an app’s support team asks for your Support ID, give them the one that app shows you.`,
  /** A wallet's tabs (D895), and what their list is called. */
  tabs: Object.freeze({ addresses: 'Addresses', security: 'Security', move: 'Move wallet' }) as Readonly<Record<'addresses' | 'security' | 'move', string>>,
  tabsWallet: 'This wallet',
  tabsApp: 'This app',
  /**
   * D901: the Security tab's card that holds what the apps get (the email sharing and the name), option A's a3. Plural
   * for a wallet two or more apps use; "this app" for one (the app is named in the page's head).
   */
  getsTitle: (apps: number): string => (apps > 1 ? 'What these apps get from you' : 'What this app gets from you'),
  getsLine: 'Your email and your name, if you chose to share them.',
  /** The phone's "Sign in again" chip (D895), and what it says to a screen reader beside its words. */
  chip: 'Sign in again',
  chipEnding: `Your sign-in to ${BRAND.home} ends soon.`,
  chipEnded: `Your sign-in to ${BRAND.home} has ended.`,
  /** The top bar's Sign out, as a screen reader and a tooltip name it: apart from "Sign out this device". */
  signOutName: `Sign out of ${BRAND.home}`,
});

/** The window's title on a signed-in view (D893): the view's `h1`, then the page's name. */
export const homeViewTitle = (heading: string): string => `${heading} – ${BRAND.home}`;

/** How long the page waits for the popstate of its own `history.go` before it stops waiting (D893). */
export const REWIND_GIVE_UP_MS = 10_000;

/** The marker a history entry of Passport Home holds (D893): `home:`, the sign-in's random tag, `:`, the step. */
const STEP_MARK = /^home:([A-Za-z0-9_-]{16}):([1-9][0-9]{0,2})$/u;

/**
 * The part of `window.history` the page uses for Back inside Home (D893). Every member is optional: without them (an
 * old browser, a test window) Back leaves Home, as it did before.
 */
interface HomeHistory {
  readonly state?: unknown;
  scrollRestoration?: string;
  pushState?(data: unknown, unused: string): void;
  go?(delta: number): void;
}

/** The one Clipboard API call the page makes: it writes an address or a Support ID, it never reads. */
export interface HomeClipboard {
  writeText(text: string): Promise<void>;
}

export interface HomePageDeps {
  win: PageWindow;
  env: HanaEnv;
  api: HomeApi;
  /** The login relay's read (auth/api.ts): Google's answer, written by the callback page. */
  relay: Pick<AuthApi, 'readRelay'>;
  /** Google's signing keys (default: fetched from Google's JWKS). */
  jwks?: (kid: string) => Promise<Jwk | null>;
  deviceNow?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Whether an event is a real user gesture (default: `event.isTrusted`). */
  isGesture?: GestureCheck;
  /** The Clipboard API's write (default: `navigator.clipboard` when the browser has one; null: none). */
  clipboard?: HomeClipboard | null;
  /** The NEAR reads of opening a wallet (home-export.ts): the app's registration, the path, a lost outcome. */
  near: NearReader;
  /** Whether this window has focus (default: `document.hasFocus()`): the guard and the clipboard blank need it. */
  hasFocus?: () => boolean;
  /** The email issuer's Home route (home-email.ts), or null (the default) in an env without an email issuer. */
  email?: HomeEmailApi | null;
  /** The guard's clock (default: Date.now; tests inject one): Continue, Show key and Copy key wait for it. */
  guardNow?: () => number;
}

export type HomeStage =
  /** Reading `GET /v1/home/config`. */
  | 'loading'
  /** The page can't offer a sign-in (the config can't be read, or no sign-in is set up); "Try again" reads it again. */
  | 'unavailable'
  | 'signed_out'
  /** The first sign-in's child window is open. */
  | 'signing_in'
  /** A list has been shown for a sign-in. It stays `signed_in` after that sign-in ends: what is on screen stays. */
  | 'signed_in'
  /** Framed, or another fatal start-up problem: nothing else happens. */
  | 'stopped';

/** The Home sign-in's own life, apart from what is on screen. */
export type HomeSession = 'none' | 'active' | 'ending' | 'ended';

/** Passport Home's views while signed in (D893): "Your wallets", a wallet's page, and the two "Your account" views. */
export type HomeViewKind = 'front' | 'wallet' | 'devices' | 'profile';
/** A view as the page remembers it (memory only): a wallet's view keeps the listing it was opened from. */
type HomeView = { readonly kind: 'front' } | { readonly kind: 'wallet'; scope: HomeScope; readonly tab: HomeWalletTab } | { readonly kind: 'devices' } | { readonly kind: 'profile' };
/** A wallet's page's three tabs (D895, structure A's step 3), in their order: Addresses first, open by default. */
export const HOME_WALLET_TABS = ['addresses', 'security', 'move'] as const;
export type HomeWalletTab = (typeof HOME_WALLET_TABS)[number];

export type HomeListState = 'idle' | 'loading' | 'ready' | 'error';

export interface HomePage {
  readonly stage: HomeStage;
  readonly session: HomeSession;
  /** A sign-in child is open while a list is on screen (signing in again). */
  readonly renewing: boolean;
  readonly list: HomeListState;
  /** The listing whose page is open, or null on any other view. */
  readonly openScope: string | null;
  /** The view on screen while signed in (D893): the front page, a wallet's (or an app's) page, or an account view. */
  readonly view: HomeViewKind;
  /** The wallet's page's tab on screen (D895), or null on any other view. */
  readonly tab: HomeWalletTab | null;
  /** The code of the problem on screen, or null. */
  readonly errorCode: string | null;
  /** The sign-in child's window name, once opened. */
  readonly childName: string | null;
  /** The sign-in is prepared and waits for the child's hello. */
  readonly awaitingChild: boolean;
  /** How many Home API requests the page has sent. */
  readonly requests: number;
  /** The "Move this wallet" section of the app page that is open (home-export.ts). */
  readonly moving: { readonly state: HomeExportState; readonly chain: 'stellar' | 'evm' | 'near' | 'solana' | 'sui' | null; readonly errorCode: string | null; readonly childName: string | null; readonly awaitingChild: boolean; readonly holdsSecret: boolean; readonly purpose: HomeExportPurpose };
  /** "Devices and auto-approve" (home-devices.ts), its own view and on each wallet's page. */
  readonly devices: Pick<HomeDevices, 'front' | 'app' | 'confirming' | 'errorCode' | 'requests'>;
  /** "Your name" (home-profile.ts), its own view and on each wallet's page. */
  readonly profile: Pick<HomeProfileSection, 'front' | 'app' | 'confirming' | 'errorCode' | 'requests'>;
  /** "Ways to sign in" (home-sign-ins.ts), on each app's page. */
  readonly signIns: Pick<HomeSignIns, 'state' | 'reads' | 'errorCode'>;
  /** Resolves once nothing the page started is still running (tests). */
  idle(): Promise<void>;
}

// ---- what the page says ----

export type CoverageTone = 'ok' | 'warn' | 'off' | 'muted';

export interface CoverageText {
  badge: string;
  tone: CoverageTone;
  /** The question above the sentence on the app's page. */
  question: string;
  detail: string;
}

type CoverageKind = 'yes' | 'maybe' | 'no' | 'unknown';
const COVERAGE_KIND: Readonly<Record<HomeCoverage, CoverageKind>> = Object.freeze({ shared: 'yes', hana_client: 'yes', exit: 'yes', email: 'yes', partner_client: 'maybe', none: 'no', unknown: 'unknown' });

const MINE_QUESTION = 'Does this wallet need the app?';
const OTHER_QUESTION = 'Would a wallet here need the app?';
/**
 * The words say only what is true today. For the user's own app: whether Hana's sign-in to the wallet depends on the
 * app. For any other app, where Hana knows of no wallet of theirs: the same, as an "if". Nothing here promises an
 * action the page doesn't offer.
 */
const MINE_MANY_QUESTION = 'Does this wallet need these apps?';
const COVERAGE_WORDS: Readonly<Record<'mine' | 'mineMany' | 'other', Readonly<Record<CoverageKind, CoverageText>>>> = Object.freeze({
  // The user's wallet that two or more apps use (PR 122's review): the same answers, about "these apps".
  mineMany: {
    yes: { badge: 'Safe if the apps close', tone: 'ok', question: MINE_MANY_QUESTION, detail: 'No. If these apps shut down, you can still sign in to this wallet through Journear.' },
    maybe: { badge: 'Needs the apps', tone: 'warn', question: MINE_MANY_QUESTION, detail: 'Yes. These apps run their own Google sign-in. If they shut down, you can no longer sign in to this wallet.' },
    no: { badge: 'Can’t be opened here', tone: 'off', question: MINE_MANY_QUESTION, detail: 'Journear can no longer sign you in to this wallet: the sign-in these apps used is gone. If they still run, use them.' },
    unknown: { badge: 'Not checked yet', tone: 'muted', question: MINE_MANY_QUESTION, detail: 'Journear hasn’t checked these apps yet.' },
  },
  mine: {
    yes: { badge: 'Safe if the app closes', tone: 'ok', question: MINE_QUESTION, detail: 'No. If this app shuts down, you can still sign in to this wallet through Journear.' },
    maybe: { badge: 'Needs the app', tone: 'warn', question: MINE_QUESTION, detail: 'Yes. This app runs its own Google sign-in. If this app shuts down, you can no longer sign in to this wallet.' },
    no: { badge: 'Can’t be opened here', tone: 'off', question: MINE_QUESTION, detail: 'Journear can no longer sign you in to this wallet: the sign-in this app used is gone. If the app still runs, use the app itself.' },
    unknown: { badge: 'Not checked yet', tone: 'muted', question: MINE_QUESTION, detail: 'Journear hasn’t checked this app yet.' },
  },
  other: {
    yes: { badge: 'Safe if the app closes', tone: 'ok', question: OTHER_QUESTION, detail: 'No. If you had a wallet in this app and the app shut down, you could still sign in to it through Journear. Journear has no wallet on record for you here.' },
    maybe: { badge: 'Needs the app', tone: 'warn', question: OTHER_QUESTION, detail: 'Yes. This app runs its own Google sign-in. If it shuts down, nobody can sign in to a wallet here any more. Journear has no wallet on record for you here.' },
    no: { badge: 'Can’t be opened here', tone: 'off', question: OTHER_QUESTION, detail: 'Journear can no longer sign anyone in to wallets in this app: the sign-in it used is gone. If the app still runs, use the app itself.' },
    unknown: { badge: 'Not checked yet', tone: 'muted', question: OTHER_QUESTION, detail: 'Journear hasn’t checked this app yet.' },
  },
});

/** What the sentence adds for the user's own wallet when this page can move it out. */
const MOVE_WORDS: Readonly<Partial<Record<CoverageKind, string>>> = Object.freeze({
  yes: ' You can also move it to another wallet app, under “Move wallet”.',
  maybe: ' To avoid that, you can move it to another wallet app, under “Move wallet”.',
});

/**
 * How a coverage reads to a user: the badge, and the question and sentence on the app's page. `canMove`: the page
 * offers "Move this wallet to another wallet app" for this app, so the sentence may say so; it never does otherwise.
 */
export function coverageText(coverage: HomeCoverage, mine: boolean, canMove = false, apps = 1): CoverageText {
  const kind = COVERAGE_KIND[coverage];
  const words = COVERAGE_WORDS[mine ? (apps > 1 ? 'mineMany' : 'mine') : 'other'][kind];
  const more = mine && canMove ? MOVE_WORDS[kind] : undefined;
  return more ? { ...words, detail: `${words.detail}${more}` } : words;
}

/**
 * The coverage line (D897): the question and its "Yes." or "No." for screen readers only, then the badge and the
 * sentence. Shown beside "Safe if the apps close", a bare "No." read as a contradiction; heard first, the question, its
 * answer, the badge and the reason read in order.
 */
function coverageParts(d: Dom, cover: CoverageText, checking: boolean, badgeEl: HTMLElement): Child[] {
  const m = checking ? null : /^(Yes|No)\. /u.exec(cover.detail);
  const detail = checking ? 'Checking…' : m ? cover.detail.slice(m[0].length) : cover.detail;
  return [d.h('span', { class: 'sr-only' }, `${cover.question} ${m ? m[0] : ''}`), badgeEl, d.h('span', { class: 'home-coverage-text' }, detail)];
}

export { type HomeProblem, homeProblem } from './home-problems.ts';

/** Each tone's badge in the design system (the words say it too: never colour alone). */
const BADGE_CLASS: Readonly<Record<CoverageTone | 'plain', string>> = Object.freeze({ ok: 'jp-badge jp-badge-success', warn: 'jp-badge jp-badge-warning', off: 'jp-badge jp-badge-danger', muted: 'jp-badge', plain: 'jp-badge' });

/**
 * A test app's badge on its row (2026-12-08: "Sandbox", the approval window's word since the Tech Lead chose it that day;
 * it was "Test app"), and its words in the row's name for screen readers, starting with the word shown.
 */
export const TEST_APP_WORD = Object.freeze({ badge: 'Sandbox', spoken: 'Sandbox: test app' });

const STATUS_TEXT: Readonly<Record<HomeApp['status'], string | null>> = Object.freeze({ active: null, suspended: 'Paused', deleted: 'Closed' });

/** Where a Stellar account can be looked up, by the env's network. An EVM address is the same on every EVM chain, so it gets no single link. */
const STELLAR_ACCOUNT_URL: Readonly<Record<HanaEnv['network'], { name: string; url: string }>> = Object.freeze({
  testnet: { name: 'StellarExpert (test network)', url: 'https://stellar.expert/explorer/testnet/account/' },
});
/** Where a NEAR account can be looked up, by the env's network (D755). */
const NEAR_ACCOUNT_URL: Readonly<Record<HanaEnv['network'], { name: string; url: string }>> = Object.freeze({
  testnet: { name: 'NearBlocks (test network)', url: 'https://testnet.nearblocks.io/address/' },
});
/** Where a Solana address can be looked up (D1099): devnet, the only Solana network a build may name. */
const SOLANA_ACCOUNT_URL = Object.freeze({ name: 'Solscan (test network)', url: 'https://solscan.io/account/', query: '?cluster=devnet' });
/** Where a Sui address can be looked up: testnet, the only Sui network a build may name. */
const SUI_ACCOUNT_URL = Object.freeze({ name: 'Suiscan (test network)', url: 'https://suiscan.xyz/testnet/account/' });
/** Each chain's label on an app's page, and its copy button's name. */
const ADDRESS_LABEL = Object.freeze({ stellar: 'Stellar', evm: 'Ethereum-style (Ethereum and similar networks)', near: 'NEAR', solana: 'Solana', sui: 'Sui' });
const ADDRESS_NAME = Object.freeze({ stellar: 'Stellar address', evm: 'Ethereum-style address', near: 'NEAR account', solana: 'Solana address', sui: 'Sui address' });
/** D967: a network's plain name in the mismatch warning ("… for this wallet on Stellar and NEAR."). */
const NETWORK_NAME = Object.freeze({ stellar: 'Stellar', evm: 'Ethereum-style networks', near: 'NEAR', solana: 'Solana', sui: 'Sui' });
/** "Stellar", "Stellar and NEAR", "Stellar, Ethereum-style networks and NEAR". */
export function networkList(chains: readonly (keyof typeof NETWORK_NAME)[]): string {
  const names = chains.map((c) => NETWORK_NAME[c]);
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

function browserClipboard(): HomeClipboard | null {
  try {
    const c = (globalThis as { navigator?: { clipboard?: Partial<HomeClipboard> } }).navigator?.clipboard;
    return c && typeof c.writeText === 'function' ? (c as HomeClipboard) : null;
  } catch {
    return null;
  }
}

/** The app a partner's link names (`/home?appId=app_…`), or null: exactly that one parameter, of the app id's form. */
export function linkedAppId(search: string): string | null {
  const q = new URLSearchParams(search);
  const keys = [...q.keys()];
  if (keys.length !== 1 || keys[0] !== 'appId') return null;
  const values = q.getAll('appId');
  return values.length === 1 && HOME_APP_ID.test(values[0] as string) ? (values[0] as string) : null;
}

/** The most lines the who line keeps when its words get shorter (home.css `.home-who-lines-N`). */
const WHO_LINES_KEPT = 4;

/** The top bar's parts the page fills: who is signed in and Sign out, and the sign-in's notice. */
interface TopBar {
  readonly header: HTMLElement;
  readonly account: HTMLElement;
  readonly notice: HTMLElement;
}

/**
 * Passport Home's shell (D888). The top bar is the build's static `header.home-top` (the lockup; pageHtml), made here if
 * the document has none. The page adds its two parts to it, outside `#app`: who is signed in with Sign out (filled while
 * signed in), and the sign-in's notice (`#home-banner`, a live region kept for the page's life), a row of the bar
 * itself, so the bar grows when it shows and covers nothing. Before the bar, a skip link that moves focus into `#app`
 * without changing the page's address (D555).
 */
function topBar(d: Dom): TopBar {
  const doc = d.doc;
  const main = doc.getElementById('app');
  let header = doc.querySelector<HTMLElement>('header.home-top');
  if (!header) {
    header = d.h('header', { class: 'home-top' });
    if (main) main.before(header);
    else doc.body.prepend(header);
  }
  const account = d.h('div', { class: 'home-top-account', attrs: { id: 'home-account' } });
  // `home`: what the notice shows (the email code screens too) is styled as it is in the page.
  const notice = d.h('div', { class: 'home-top-notice home' }, d.h('div', { attrs: { id: 'home-banner', 'aria-live': 'polite' } }));
  header.append(account, notice);
  if (main) {
    main.setAttribute('tabindex', '-1');
    const skip = d.h('a', { class: 'home-skip', attrs: { href: '#app' } }, HOME_SKIP_TEXT);
    skip.addEventListener('click', (e) => {
      // Focus only: the page never changes its own address (D555), so the link's `#app` is never followed.
      e.preventDefault();
      try {
        main.focus();
      } catch {
        // Focus is a convenience.
      }
    });
    header.before(skip);
  }
  return { header, account, notice };
}

type SizeWatch = { observe(el: Element): void; disconnect(): void };

/**
 * D888: watches elements' heights and calls `changed(el, height)` when one changes after it was first seen. Null in a
 * browser without ResizeObserver: the page still works, and the guard still starts over on what the page itself
 * changes (the notice, a refusal).
 */
function sizeWatch(changed: (el: Element, height: number, was: number | undefined, widthChanged: boolean) => void): SizeWatch | null {
  const RO = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
  if (typeof RO !== 'function') return null;
  const seen = new WeakMap<Element, { h: number; w: number }>();
  const ro = new RO((entries) => {
    for (const entry of entries) {
      const el = entry.target;
      const r = el.getBoundingClientRect();
      const h = Math.round(r.height);
      const w = Math.round(r.width);
      const was = seen.get(el);
      seen.set(el, { h, w });
      if (was?.h === h) continue;
      changed(el, h, was?.h, was !== undefined && was.w !== w);
    }
  });
  return { observe: (el) => ro.observe(el), disconnect: () => ro.disconnect() };
}

/** Who a sign-in is for: the method and that method's id for the person. Memory only. */
interface HomeAccount {
  /** `passkey` (piece 6-6): `sub` is the passkey's fingerprint (64 hex), from its checked proof. */
  provider: 'google' | 'email' | 'passkey';
  sub: string;
}

interface PendingSignIn {
  identity: HomeIdentity;
  /** The Google client this sign-in uses: the shared client, or the exit client (answered at `/home/callback`). */
  clientId: string;
  relayId: string;
  relayKey: Uint8Array;
  relayReadKey: Uint8Array;
  params: WindowMessage<'hana:home-params'>;
  helloAccepted: boolean;
}

/** Which Google client Hana Home's own sign-in uses: the shared client while one is in force, else the exit client (D490). */
export function homeGoogleRoute(config: HomeConfig | null): { clientId: string; exit: boolean } | null {
  if (config?.sharedGoogleClientId) return { clientId: config.sharedGoogleClientId, exit: false };
  if (config?.exitGoogleClientId) return { clientId: config.exitGoogleClientId, exit: true };
  return null;
}

/** A passkey's wallets not read from the chain (piece 6-6): the problem's code, and its "Try again". */
const PASSKEY_UNREAD = 'passkey_wallets_unread';

export function startHomePage(deps: HomePageDeps): HomePage {
  const { win, env, api } = deps;
  const d: Dom = dom(win.document);
  const clock = new ServerClock(deps.deviceNow);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const isGesture = deps.isGesture ?? isUserGesture;
  const jwks = deps.jwks ?? googleKeys();
  const clipboard = (): HomeClipboard | null => (deps.clipboard === undefined ? browserClipboard() : deps.clipboard);
  const linkApp = linkedAppId(win.location.search);

  let stage: HomeStage = 'loading';
  let session: HomeSession = 'none';
  let config: HomeConfig | null = null;
  /** The signed-in identity, and the Google account it is for (memory only). */
  let identity: HomeIdentity | null = null;
  let account: HomeAccount | null = null;
  /** Raised on a sign-out or an account change: an answer that started before it is dropped. */
  let epoch = 0;
  let requests = 0;

  // What is on screen.
  let mine: HomeScope[] = [];
  let listed: HomeScope[] = [];
  let nextCursor: string | null = null;
  let search: { term: string; results: HomeScope[] } | null = null;
  let searchDraft = '';
  /** A listing reached only by the partner's link. */
  let linked: HomeScope | null = null;
  /** The listing the page's link named, the user's own or not: its wallet is never moved out in this page load. */
  let linkScope: string | null = null;
  let list: HomeListState = 'idle';
  /** The view on screen (D893). A wallet's view keeps the listing it opened, so Back and Forward can show it again. */
  let viewing: HomeView = { kind: 'front' };
  let problem: HomeProblem | null = null;
  /**
   * Where a refusal of the page's own actions shows (D893): `top`, under the view's heading (the first list, a link, a
   * wallet's "Check now"); `others`, under the search (a search, "Show more"), where the user acted.
   */
  let problemAt: 'top' | 'others' = 'top';
  /** Which action is loading, so only its button says so. */
  let busy: 'more' | 'search' | 'check' | 'apps' | null = null;
  /** `/home?view=devices` (D613): the devices view opens once after each new account's sign-in. */
  const devicesLink = devicesLinked(win.location.search);

  // The sign-in in progress.
  let pending: PendingSignIn | null = null;
  let signingIn = false;
  let child: Window | null = null;
  let childName: string | null = null;
  let signInError: HomeProblem | null = null;
  /** A sign-in again that didn't finish: said in the bar's notice, where it was started, not at the page's top. */
  let renewProblem: HomeProblem | null = null;
  /** An email sign-in in progress: its code screens, where they draw, and the identity its code is for. */
  let emailStep: HomeEmailStep | null = null;
  let emailBox: HTMLElement | null = null;
  let emailIdentity: HomeIdentity | null = null;
  /** The signed-in email account's address, for its later codes (memory only). */
  let emailAddress: string | null = null;
  const emailApi: HomeEmailApi | null = deps.email ?? null;
  const emailOpen = (): boolean => emailApi !== null && config?.emailSignIn === true;
  // ---- a passkey (piece 6-6) ----
  /** This build and the API offer Home's passkey sign-in (the button, or W23 where the browser has no WebAuthn). */
  const passkeyOpen = (): boolean => homePasskeyOffered(env, config?.passkeySignIn === true);
  /** The passkey Home is signed in with (public values: its id, key and fingerprint), for its later prompts. */
  let homePasskey: KnownPasskey | null = null;
  /** Raised when a passkey sign-in is dropped (a cancel, a sign-out, another sign-in): its answer is then thrown away. */
  let passkeyRun = 0;
  /** A passkey sign-in's device sheet is up (or its proof is being checked). */
  let passkeySigning = false;
  /** The passkey's identity in each scope read in this sign-in (both providers agreed). Memory only. */
  const passkeyViews = new Map<string, IdentityView>();

  /**
   * Addresses of wallets opened in this page, by listing (worked out here from the wallet's own key, home-export.ts):
   * the only addresses shown in full, with Copy and an explorer link (D967). Kept for the sign-in (a public value, not
   * a secret); cleared with the screen. Memory only.
   */
  const opened = new Map<string, HomeAddress[]>();

  let warnTimer: ReturnType<typeof setTimeout> | undefined;
  let endTimer: ReturnType<typeof setTimeout> | undefined;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  /** Short outcomes (a copy that worked): the stack lives outside `#app`, which is redrawn. */
  const toasts: Toaster = toaster(d);
  /** The top bar's own parts (D888): who is signed in with Sign out, and the sign-in's notice; outside `#app`. */
  const bar = topBar(d);

  // ---- idle tracking (tests) ----
  let running = 0;
  let idleWaiters: (() => void)[] = [];
  const track = (p: Promise<unknown>): void => {
    running += 1;
    void p
      .catch(() => {})
      .finally(() => {
        running -= 1;
        if (running === 0) {
          const waiters = idleWaiters;
          idleWaiters = [];
          for (const w of waiters) w();
        }
      });
  };
  const idle = (): Promise<void> => (running === 0 ? Promise.resolve() : new Promise<void>((resolve) => idleWaiters.push(resolve)));

  // ---- moving a wallet out (home-export.ts) ----
  const hasFocus = deps.hasFocus ?? (() => win.document.hasFocus());
  const view = (): (Window & typeof globalThis) | null => win.document.defaultView;
  /**
   * The move flow's guarded buttons and where each was in the page (not the window: scrolling doesn't change it) when
   * the guard last started over or saw an arming gesture. D888's catch-all: whatever moved one (an observed tool, an
   * unobserved element, a scrollbar, WebKit's page move, the key's box growing), the next pointer move, press or key
   * notices before the guard does and starts the guard over, so the press can't act on a button that moved under it.
   */
  const guardedButtons = new Set<HTMLButtonElement>();
  const placed = new Map<HTMLButtonElement, string>();
  const placeOf = (el: HTMLButtonElement): string | null => {
    if (!el.isConnected) return null;
    const r = el.getBoundingClientRect();
    const v = view();
    return `${Math.round(r.top + (v?.scrollY ?? 0))},${Math.round(r.left + (v?.scrollX ?? 0))}`;
  };
  const notePlaces = (): void => {
    placed.clear();
    for (const el of guardedButtons) {
      const at = placeOf(el);
      if (at !== null) placed.set(el, at);
    }
  };
  /** Whether a guarded button is somewhere else in the page than when its place was last noted. */
  const guardedMoved = (): boolean => {
    for (const el of guardedButtons) {
      const at = placeOf(el);
      if (at === null) continue;
      const was = placed.get(el);
      if (was !== undefined && was !== at) return true;
    }
    return false;
  };
  // Registered before the guard's own listeners, and in the capture phase: the check runs first on every input.
  const onInput = (): void => {
    if (guardedButtons.size === 0) return;
    if (guardedMoved()) rawGuard.rendered();
    notePlaces();
  };
  for (const type of ['pointermove', 'pointerdown', 'keydown']) (win as unknown as { addEventListener(t: string, l: () => void, capture: boolean): void }).addEventListener(type, onInput, true);
  const rawGuard = screenGuard({ win, isGesture, hasFocus, ...(deps.guardNow ? { now: deps.guardNow } : {}) });
  /** The move flow's guard (Continue, Show key, Copy key): held here too, so a change of layout can start it over. */
  const guard: ScreenGuard = {
    button(el, ready) {
      guardedButtons.add(el);
      rawGuard.button(el, ready);
    },
    newScreen() {
      guardedButtons.clear();
      placed.clear();
      rawGuard.newScreen();
    },
    rendered() {
      rawGuard.rendered();
      notePlaces();
    },
    sync: () => rawGuard.sync(),
    click: (e) => rawGuard.click(e),
    hint: () => rawGuard.hint(),
  };
  /**
   * D888: anything that changes the layout around the page's content (the bar's height, its notice, the refusal at the
   * top of the page) starts the guard over: a fresh wait and a new arming gesture before Continue, Show key or Copy key
   * act, so a press aimed at what was under the pointer before the change can't turn into one of them. It acts only on
   * the guarded buttons on screen; with none, it changes nothing.
   */
  const layoutChanged = (): void => guard.rendered();
  const rootStyle = (name: string, value: string): void => {
    try {
      win.document.documentElement.style.setProperty(name, value);
    } catch {
      // The offsets are a convenience.
    }
  };
  /** Where the bar's bottom is in the window now (0 once a bar that scrolls with the page is gone): a phone's toasts start below it. */
  const noteBarBottom = (): void => rootStyle('--home-bar-bottom', `${Math.max(0, Math.round(bar.header.getBoundingClientRect().bottom))}px`);
  const sticky = (): boolean => view()?.getComputedStyle(bar.header).position === 'sticky';
  /** The page's scroll position as last seen, before any change of layout this frame. */
  let lastScrollY = view()?.scrollY ?? 0;
  /**
   * D893 (a fix to D888's step 1, revised after PR 116's review): a change the page itself makes to the bar (its notice,
   * who is signed in) is noted with the scroll position just before it and the bar's height just after. The browser's
   * own scroll anchoring moves the page in the same frame and fires a scroll event BEFORE the resize observation; step 1
   * read that event's position as the base, so it scrolled by the bar's change a second time wherever there was room
   * below. Now, when the resize for that very change comes (the same height), the page scrolls by the bar's change only
   * if the page hasn't moved at all since the change (WebKit, which doesn't anchor here); if it moved, by the browser's
   * anchoring or by the person (a resize that comes late, under load), the page leaves the scroll as it is: it never
   * undoes a scroll. A note the resize doesn't match (another height, or no resize at all) is never used.
   */
  let barChange: { y: number; height: number | null } | null = null;
  /** The bar's height as the resize observer last reported it (null before its first report, or without one). */
  let barSeen: number | null = null;
  const noteBarChange = (): void => {
    barChange = { y: view()?.scrollY ?? lastScrollY, height: null };
  };
  const barChanged = (): void => {
    if (barChange === null) return;
    let now: number | null = null;
    try {
      now = Math.round(bar.header.getBoundingClientRect().height);
    } catch {
      now = null;
    }
    // No resize will come for a change that left the height as last reported: nothing to note.
    if (barSeen === null || now === null || now === barSeen) barChange = null;
    else barChange.height = now;
  };
  const onScroll = (): void => {
    lastScrollY = view()?.scrollY ?? 0;
    noteBarBottom();
    chipSoon();
  };
  // The bar's height: written to the root's --home-bar-h (through the CSSOM, which the CSP allows; no style attribute),
  // which focus scrolling keeps clear of; a change starts the guard over.
  sizeWatch((_, height, was, widthChanged) => {
    barSeen = height;
    const change = barChange;
    barChange = null;
    rootStyle('--home-bar-h', `${height}px`);
    noteBarBottom();
    if (was === undefined) return;
    // A bar that scrolls with the page (a phone) grew or shrank above what the user is looking at: scroll by what the
    // browser's own scroll anchoring didn't (all of it in WebKit, every iPhone, which reports the property but doesn't
    // anchor here; nothing in Chromium and Firefox), before the next paint, so what is in view stays put. Never on a
    // desktop: there the bar is stuck over the page, and content must move out from under it.
    const v = view();
    // The bar's width changed too: the window was resized and everything reflowed; not the bar changing above what is
    // in view.
    if (v && !widthChanged && !sticky()) {
      if (change !== null && change.height === height) {
        // The page's own change: only where nothing has moved the page since (see above).
        if (change.y >= was && Math.abs(v.scrollY - change.y) < 1) v.scrollBy(0, height - was);
      } else if (lastScrollY >= was) {
        // A change the page didn't make (the email code screens in the bar): step 1's rule.
        const missing = height - was - (v.scrollY - lastScrollY);
        if (Math.abs(missing) >= 1) v.scrollBy(0, missing);
      }
    }
    if (v) lastScrollY = v.scrollY;
    layoutChanged();
    updateChip();
  })?.observe(bar.header);
  view()?.addEventListener('scroll', onScroll, { passive: true });
  view()?.addEventListener('resize', () => chipSoon(), { passive: true });

  // ---- the phone's "Sign in again" chip (D895; decided by the Tech Lead 2026-11-23, D888's open list) ----
  // On a phone or a tablet the bar scrolls away with the page, so someone scrolled down sees no sign that the sign-in
  // is ending or has ended. The chip shows whenever: signed in, the bar's notice offers "Sign in again", the bar isn't
  // stuck (a phone or a tablet), the notice is scrolled out of view, and the open view isn't a wallet's "Move wallet"
  // tab. It then STAYS (no hiding over controls, no flicker); while it shows, the page gets room at its foot (the chip's
  // height and 16 px) so the last control can always scroll clear of it. It never shows on "Move wallet", in any screen
  // of the move flow, so it can never be near Continue, Show key or Copy key, by construction (the notice in the bar
  // stays the way to sign in again there). It is a fixed button outside the page's content: hidden, it takes no click
  // and no focus. Pressed, it takes the person up to the notice, with focus on its "Sign in again", and leaves nothing
  // (an opened wallet stays). It is checked on every redraw of the page and the notice, every view or tab change, the
  // bar's resize, and (once a frame) scroll and resize; when it shows or goes the move flow's guard starts over.
  const chipWhy = d.h('span', { class: 'sr-only', attrs: { id: 'home-again-chip-why' } });
  const chip = d.h('button', { class: `${BTN.primary} jp-btn-sm home-again-chip`, attrs: { type: 'button', id: 'home-again-chip', 'aria-describedby': 'home-again-chip-why' } }, icon(d, 'clock'), HOME_TEXT.chip, chipWhy);
  chip.addEventListener('click', (e) => {
    if (!isGesture(e)) return;
    try {
      view()?.scrollTo(0, 0);
    } catch {
      // Scrolling is a convenience.
    }
    try {
      byId('home-sign-in-again')?.focus({ preventScroll: true });
    } catch {
      // Focus is a convenience.
    }
  });
  let chipShown = false;
  function updateChip(): void {
    let show = false;
    try {
      const again = byId('home-sign-in-again');
      const banner = byId('home-banner');
      const onMove = viewing.kind === 'wallet' && viewing.tab === 'move';
      show = stage === 'signed_in' && again !== null && banner !== null && chip.isConnected && !onMove && !sticky() && banner.getBoundingClientRect().bottom <= 0;
    } catch {
      show = false;
    }
    chipWhy.textContent = ` ${session === 'ended' ? HOME_TEXT.chipEnded : HOME_TEXT.chipEnding}`;
    if (show === chipShown) return;
    chipShown = show;
    if (show) {
      // The room at the page's foot: from the chip's top to the window's bottom, and 16 px more.
      try {
        const top = chip.getBoundingClientRect().top;
        const h = view()?.innerHeight ?? 0;
        if (h > 0 && top > 0 && top < h) rootStyle('--home-chip-space', `${Math.ceil(h - top) + 16}px`);
      } catch {
        // The CSS default holds.
      }
      chip.setAttribute('data-shown', '');
      win.document.body?.classList.add('home-chip-on');
    } else {
      chip.removeAttribute('data-shown');
      win.document.body?.classList.remove('home-chip-on');
    }
    layoutChanged();
  }
  let chipQueued = false;
  /** On scroll and resize: once per frame. */
  function chipSoon(): void {
    const v = view();
    if (chipQueued) return;
    if (typeof v?.requestAnimationFrame !== 'function') return updateChip();
    chipQueued = true;
    v.requestAnimationFrame(() => {
      chipQueued = false;
      updateChip();
    });
  }
  // On a wallet's page, everything above the move flow in the page (the way back, the details with a refusal under their
  // heading, the other tools): a change in its height moves the guarded buttons, so it starts the guard over too. D893:
  // not a list of selectors any more but every element before the move flow's section, at each level up to `main`, so
  // a part added above it later (step 3's tabs) is watched too. The move flow's own section isn't watched: its screens
  // start the guard themselves. The catch-all (`onInput`) still covers whatever this misses.
  const above = sizeWatch((_, __, was) => {
    if (was !== undefined) layoutChanged();
  });
  const watchAbove = (): void => {
    if (!above) return;
    above.disconnect();
    const doc = win.document;
    const main = doc.getElementById('app');
    for (let el: Element | null = doc.getElementById('home-export'); el && el !== main && el !== doc.body; el = el.parentElement) {
      for (let s = el.previousElementSibling; s; s = s.previousElementSibling) above.observe(s);
    }
  };
  const moving: HomeExport = startHomeExport({
    win,
    env,
    d,
    api,
    relay: deps.relay,
    near: deps.near,
    jwks,
    clock,
    sleep,
    isGesture,
    guard,
    clipboard: (): ExportClipboard | null => (deps.clipboard === undefined ? exportClipboard() : deps.clipboard),
    hasFocus,
    session: () => {
      checkSession();
      if (!identity || !identity.usable || !account) return null;
      if (account.provider === 'passkey') return homePasskey ? { identity, account: { ...account, passkey: homePasskey } } : null;
      return { identity, account: account.provider === 'email' && emailAddress ? { ...account, address: emailAddress } : account };
    },
    email: emailApi,
    config: () => config,
    signingIn: () => signingIn,
    onSignedOut: () => endSession(),
    onAddresses: (scopeId, addresses, from) => {
      opened.set(scopeId, addresses);
      renderContent();
      // D967: opened from the Addresses tab: focus goes to its heading, above the addresses now shown.
      if (from === 'addresses') focusQuiet(byId('home-addresses-title'));
    },
    onAddressesClosed: () => {
      renderContent();
      focusQuiet(byId('home-show-addresses'));
    },
    track,
  });

  // ---- devices and auto-approve (home-devices.ts) ----
  const devices: HomeDevices = startHomeDevices({
    win,
    d,
    api,
    isGesture,
    session: () => {
      checkSession();
      return identity && identity.usable ? identity : null;
    },
    onSignedOut: () => endSession(),
    track,
    appName: (appId) => allScopes().flatMap((s) => s.apps).find((a) => a.appId === appId)?.name ?? null,
    now: () => clock.now(),
  });

  // ---- the user's name (home-profile.ts) ----
  const profile: HomeProfileSection = startHomeProfile({
    win,
    d,
    api,
    isGesture,
    session: () => {
      checkSession();
      return identity && identity.usable ? identity : null;
    },
    onSignedOut: () => endSession(),
    track,
    now: () => clock.now(),
  });

  // ---- the ways to sign in to each app's wallet (home-sign-ins.ts) ----
  const signIns: HomeSignIns = startHomeSignIns({
    win,
    d,
    near: deps.near,
    signer: env.signer,
    isGesture,
    session: () => {
      checkSession();
      return identity && identity.usable && account ? { provider: account.provider, sub: account.sub, address: account.provider === 'email' ? emailAddress : null } : null;
    },
    ended: () => session === 'ended',
    track,
    now: () => clock.now(),
    // Piece 6-6: "Keep this passkey" on the passkey's own row while its removal waits, signed in with that passkey.
    keep: {
      api,
      clock,
      passkey: { env, near: deps.near },
      onSignedOut: () => endSession(),
      session: () => {
        checkSession();
        return identity && identity.usable && account?.provider === 'passkey' && homePasskey ? { identity, passkey: homePasskey } : null;
      },
    },
    // D1042: "Remove this passkey" on the passkey's row of a wallet made with one, on the shared Google client, by a
    // Google sign-in that opens it (the same needs as "Cancel this link"); D1046: by an email sign-in that opens it,
    // with a code from the issuer's Home route to the address Home is signed in as (kept in memory only).
    remove: {
      authOrigin: env.authOrigin,
      sleep,
      api,
      relay: deps.relay,
      jwks,
      clock,
      config: () => config,
      signingIn: () => signingIn,
      onSignedOut: () => endSession(),
      email: emailApi,
      emailIss: env.emailIss,
      session: () => {
        checkSession();
        if (!identity || !identity.usable || !account) return null;
        if (account.provider === 'google') return { identity, sub: account.sub };
        return account.provider === 'email' && emailAddress ? { identity, sub: account.sub, email: emailAddress } : null;
      },
    },
    // D902: "Cancel this link" for a waiting sign-in of a wallet on the shared Google client, by a Google sign-in.
    cancel: {
      authOrigin: env.authOrigin,
      sleep,
      api,
      relay: deps.relay,
      jwks,
      clock,
      config: () => config,
      signingIn: () => signingIn,
      onSignedOut: () => endSession(),
      session: () => {
        checkSession();
        return identity && identity.usable && account?.provider === 'google' ? { identity, sub: account.sub } : null;
      },
    },
  });

  // ---- small view parts ----
  const byId = (id: string): HTMLElement | null => win.document.getElementById(id);
  const fill = (id: string, ...children: Child[]): void => {
    const el = byId(id);
    if (!el) return;
    el.replaceChildren();
    for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(typeof c === 'string' ? win.document.createTextNode(c) : c);
  };
  /** A screen without a sign-in (signed out, loading, signing in, a refusal): the window's title is the page's name. */
  const showGate = (...children: Child[]): void => {
    d.show(...children);
    setTitle(BRAND.home);
  };
  const setTitle = (title: string): void => {
    try {
      win.document.title = title;
    } catch {
      // The title is a convenience.
    }
  };
  /**
   * A button that acts only on a real click. The design system's kinds: `primary` (one per view), else secondary;
   * `ghost` for an inline action; `sm` for a row's own control.
   */
  const button = (label: string, onClick: (e: Event) => void, props: { class?: string; id?: string; ariaLabel?: string; disabled?: boolean; kind?: 'primary' | 'secondary' | 'ghost'; sm?: boolean; icon?: Parameters<typeof icon>[1] } = {}): HTMLButtonElement => {
    const kind = props.kind ?? (props.class?.split(' ').includes('primary') ? 'primary' : 'secondary');
    // `link`: a text button inside a sentence or an alert (auth.css `button.link`), not a box.
    const link = props.class?.split(' ').includes('link') === true;
    const cls = [props.class, link ? null : BTN[kind], !link && props.sm ? 'jp-btn-sm' : null].filter(Boolean).join(' ');
    const b = d.h('button', { class: cls, attrs: { type: 'button', ...(props.id ? { id: props.id } : {}), ...(props.ariaLabel ? { 'aria-label': props.ariaLabel } : {}) } }, props.icon ? icon(d, props.icon) : null, label);
    if (props.disabled) b.setAttribute('disabled', '');
    b.addEventListener('click', (e) => {
      if (isGesture(e)) onClick(e);
    });
    return b;
  };
  const focusHeading = (id: string): void => {
    try {
      byId(id)?.focus();
    } catch {
      // Focus is a convenience.
    }
  };
  const badge = (text: string, tone: CoverageTone | 'plain'): HTMLElement => d.h('span', { class: `badge badge-${tone} ${BADGE_CLASS[tone]}` }, text);

  /** A refusal, inline (the system's danger alert): the sentence, then the code and request for support. */
  const problemView = (p: HomeProblem, id: string, onDismiss?: () => void, onRetry?: () => void): HTMLElement =>
    alert(
      d,
      'danger',
      { tag: 'div', class: 'home-problem', attrs: { role: 'alert', id } },
      d.h('p', {}, p.text),
      d.h('p', { class: 'code muted' }, supportCode(p.code)),
      p.requestId ? d.h('p', { class: 'code muted' }, supportRequest(p.requestId)) : null,
      onRetry ? button(HOME_TEXT.retry, onRetry, { id: 'home-passkey-reread', sm: true }) : null,
      onDismiss ? button('Dismiss', onDismiss, { class: 'link' }) : null,
    );

  /** The system's empty state: an icon, what is missing, and what makes something appear. */
  const empty = (id: string, title: string, text: string): HTMLElement =>
    d.h('div', { class: 'jp-empty home-empty', attrs: { id } }, icon(d, 'wallet'), d.h('b', {}, title), d.h('span', {}, text));

  // ---- the sign-in's life ----
  const clearSessionTimers = (): void => {
    clearTimeout(warnTimer);
    clearTimeout(endTimer);
    warnTimer = undefined;
    endTimer = undefined;
  };

  /** The sign-in has ended (its 15 minutes, or a 401): the key and token are dropped; the screen stays as it is. */
  function endSession(): void {
    clearSessionTimers();
    identity?.end();
    identity = null;
    if (session === 'none') return;
    session = 'ended';
    replaceWho();
    signIns.sessionEnded();
    renderBanner();
  }

  /** Brings `session` up to date with the clock. Timers can fire late (a sleeping laptop), so every request checks too. */
  function checkSession(): void {
    if (!identity || session === 'none' || session === 'ended') return;
    const left = identity.endsAtMs - clock.now();
    if (left <= 0) endSession();
    else if (left <= HOME_EXPIRY_WARN_MS && session !== 'ending') {
      session = 'ending';
      renderBanner();
    }
  }

  function scheduleSession(id: HomeIdentity): void {
    clearSessionTimers();
    const left = id.endsAtMs - clock.now();
    warnTimer = setTimeout(checkSession, Math.max(0, left - HOME_EXPIRY_WARN_MS));
    endTimer = setTimeout(checkSession, Math.max(0, left));
  }

  // ---- requests: one at a time per action, never repeated by the page ----
  /**
   * Runs one Home API call with the current identity. Null when it wasn't sent (no usable sign-in) or failed: the
   * problem is then on screen, and the page sends nothing more until the user acts.
   */
  async function request(query: HomeAppsQuery): Promise<HomeAppsPage | null> {
    checkSession();
    const id = identity;
    if (!id || !id.usable) {
      if (session !== 'ended') endSession();
      return null;
    }
    const at = epoch;
    requests += 1;
    try {
      const page = await api.apps(id, query);
      return at === epoch ? page : null;
    } catch (err) {
      if (at !== epoch) return null;
      // The sign-in this request belonged to is gone (it ended, or a new one replaced it while the request was on its
      // way): whatever it answered says nothing about Hana Home now, so nothing is shown and nothing is sent again.
      if (identity !== id) return null;
      const p = homeProblem(err);
      // A 401 ends this sign-in.
      if (p.signInAgain) {
        endSession();
        return null;
      }
      problem = p;
      return null;
    }
  }

  const allScopes = (): HomeScope[] => [...mine, ...(linked ? [linked] : []), ...(search?.results ?? []), ...listed];
  const findScope = (scopeId: string): HomeScope | null => allScopes().find((s) => s.scopeId === scopeId) ?? null;
  /** Puts a fresher copy of a listing wherever it is shown. */
  function replaceScope(read: HomeScope): void {
    const fresh = passkeyMark(read);
    const swap = (rows: HomeScope[]): HomeScope[] => rows.map((s) => (s.scopeId === fresh.scopeId ? fresh : s));
    mine = swap(mine);
    listed = swap(listed);
    if (search) search = { term: search.term, results: swap(search.results) };
    if (linked?.scopeId === fresh.scopeId) linked = fresh;
  }

  /**
   * Piece 6-6: a listing as the passkey has it. The API marks nothing a passkey's (it has no directory row); the chain
   * does: its own identity whose path was derived is its wallet (`mine`), and where its removal is in force Home can't
   * open that wallet for it (`none`). Any other account's listing is as the API sent it.
   */
  function passkeyMark(s: HomeScope): HomeScope {
    if (account?.provider !== 'passkey') return s;
    const view = passkeyViews.get(s.scopeId);
    if (!view || !isPasskeyWallet(view)) return s.mine ? { ...s, mine: false } : s;
    return { ...s, mine: true, ...(passkeyRemovedIn(view) ? { coverage: 'none' as const } : {}) };
  }

  /**
   * Piece 6-6 (D1028 question 5 (a)): reads which of `scopes`, and of every listing on the page not read yet (one an
   * earlier read failed for), hold the passkey's wallet, on both NEAR providers, each scope once a sign-in. False when
   * a read failed (the caller says the wallets didn't load) or the sign-in changed.
   */
  async function readPasskeyScopes(scopes: readonly HomeScope[]): Promise<boolean> {
    if (account?.provider !== 'passkey') return true;
    const at = epoch;
    const unread = [...new Set([...scopes, ...allScopes()].map((s) => s.scopeId))].filter((id) => !passkeyViews.has(id));
    if (unread.length === 0) return true;
    let ok = true;
    try {
      const read = await readPasskeyWallets(deps.near, env.signer, account.sub, unread);
      if (at !== epoch) return false;
      for (const r of read) {
        if ('view' in r) passkeyViews.set(r.scopeId, r.view);
        else ok = false;
      }
    } catch {
      ok = false;
    }
    return at === epoch && ok;
  }

  /** Piece 6-6: the passkey's wallets read so far go to "Your wallets", out of "Other apps". */
  function placePasskeyWallets(): void {
    if (account?.provider !== 'passkey') return;
    const seen = new Set<string>();
    // A wallet placed by an earlier read of this sign-in and not read again yet (a failed re-read) stays where it is.
    const read = (s: HomeScope): HomeScope | null => (passkeyViews.has(s.scopeId) ? passkeyMark(s) : s.mine ? s : null);
    mine = [...mine, ...listed, ...(search?.results ?? []), ...(linked ? [linked] : [])]
      .map(read)
      .filter((s): s is HomeScope => s !== null && s.mine && !seen.has(s.scopeId) && seen.add(s.scopeId) !== null);
    listed = listed.map(passkeyMark).filter((s) => !s.mine);
    if (search) search = { term: search.term, results: search.results.map(passkeyMark) };
    if (linked) linked = passkeyMark(linked);
  }

  /** The problem a failed passkey wallet read shows (the wallets' own failed words). */
  const passkeyUnread = (): HomeProblem => ({ code: PASSKEY_UNREAD, text: HOME_TEXT.walletsFailed, requestId: null, signInAgain: false });

  /** Piece 6-6: reads every listing not read yet (after a failed read, or a new sign-in of the same passkey) and places them. */
  async function rereadPasskeyScopes(): Promise<void> {
    if (account?.provider !== 'passkey' || busy) return;
    const at = epoch;
    problem = null;
    busy = 'check';
    renderContent();
    const ok = await readPasskeyScopes([]);
    if (at !== epoch) return;
    busy = null;
    if (!ok) problem = passkeyUnread();
    placePasskeyWallets();
    renderContent();
  }

  async function loadFirst(): Promise<void> {
    list = 'loading';
    problem = null;
    problemAt = 'top';
    renderContent();
    const at = epoch;
    const page = await request({ kind: 'first' });
    if (at !== epoch) return;
    if (!page) {
      list = mine.length + listed.length > 0 ? 'ready' : 'error';
      renderContent();
      return;
    }
    if (!(await readPasskeyScopes(page.scopes))) {
      if (at !== epoch) return;
      // A passkey's wallets come from the chain: a failed read is a failed list, never "no wallets" (fail closed).
      problem = passkeyUnread();
      list = 'error';
      renderContent();
      return;
    }
    mine = page.scopes.filter((s) => s.mine);
    listed = page.scopes.filter((s) => !s.mine);
    nextCursor = page.nextCursor;
    placePasskeyWallets();
    list = 'ready';
    renderContent();
    // The partner's link names one app: read it once. Only an app that is the user's own opens straight away. Any
    // other is the partner's words about an app Hana knows no wallet of theirs in, so the user's own list comes first
    // and the linked app sits below it under Hana's own notice.
    if (linkApp && !linked) {
      const hasLinked = (s: HomeScope): boolean => s.apps.some((a) => a.appId === linkApp);
      const own = mine.find(hasLinked);
      if (own) {
        linkScope = own.scopeId;
        openLinkedWallet(own.scopeId);
        return;
      }
      const known = listed.find(hasLinked);
      if (known) {
        linked = known;
        listed = listed.filter((s) => s.scopeId !== known.scopeId);
        renderContent();
        return;
      }
      const one = await request({ kind: 'app', appId: linkApp });
      if (at !== epoch) return;
      if (one && !(await readPasskeyScopes(one.scopes))) {
        if (at !== epoch) return;
        problem = passkeyUnread();
        renderContent();
        return;
      }
      const found = one?.scopes[0] ? passkeyMark(one.scopes[0]) : undefined;
      if (found?.mine) {
        mine = [found, ...mine.filter((s) => s.scopeId !== found.scopeId)];
        linkScope = found.scopeId;
        openLinkedWallet(found.scopeId);
      } else if (found) {
        linked = found;
        renderContent();
      } else {
        if (one) problem = { code: 'app_not_found', text: 'Passport Home couldn’t find the app this link is for.', requestId: null, signInAgain: false };
        renderContent();
      }
    }
  }

  async function loadMore(): Promise<void> {
    if (!nextCursor || busy) return;
    busy = 'more';
    problem = null;
    problemAt = 'others';
    renderContent();
    const at = epoch;
    const page = await request({ kind: 'cursor', cursor: nextCursor });
    if (at !== epoch) return;
    busy = null;
    if (page) {
      const have = new Set(allScopes().map((s) => s.scopeId));
      listed = [...listed, ...page.scopes.filter((s) => !have.has(s.scopeId))];
      nextCursor = page.nextCursor;
      if (!(await readPasskeyScopes(page.scopes))) {
        if (at !== epoch) return;
        problem = passkeyUnread();
      }
      placePasskeyWallets();
    }
    renderContent();
  }

  async function runSearch(): Promise<void> {
    if (busy) return;
    const term = searchDraft.trim();
    const length = [...term].length;
    if (length < HOME_SEARCH_MIN || length > HOME_SEARCH_MAX) {
      problemAt = 'others';
      problem = { code: 'search_term', text: `Type ${HOME_SEARCH_MIN} to ${HOME_SEARCH_MAX} characters of the app’s name.`, requestId: null, signInAgain: false };
      renderContent();
      return;
    }
    busy = 'search';
    problem = null;
    problemAt = 'others';
    renderContent();
    const at = epoch;
    const page = await request({ kind: 'search', term });
    if (at !== epoch) return;
    if (page) {
      search = { term, results: page.scopes };
      if (!(await readPasskeyScopes(page.scopes))) {
        if (at !== epoch) return;
        problem = passkeyUnread();
      }
      placePasskeyWallets();
    }
    busy = null;
    renderContent();
    if (page) focusHeading('home-results-title');
  }

  /** Reads one listing again: its coverage when the list couldn't say. A user's own listing by its id, another by its app. */
  async function checkScope(scope: HomeScope): Promise<void> {
    if (busy) return;
    const first = scope.apps[0];
    const query: HomeAppsQuery | null = scope.mine || !first ? { kind: 'scope', scopeId: scope.scopeId } : { kind: 'app', appId: first.appId };
    busy = 'check';
    problem = null;
    problemAt = 'top';
    renderContent();
    const at = epoch;
    const page = await request(query);
    if (at !== epoch) return;
    busy = null;
    const fresh = page?.scopes.find((s) => s.scopeId === scope.scopeId);
    if (fresh) replaceScope(fresh);
    renderContent();
  }

  /**
   * "Show all apps" (D922): reads the listing alone, which carries up to 100 of its apps instead of the list's 10. A
   * user's own listing by its id, another by its app, as `checkScope`. Focus goes to the first app it added.
   */
  async function loadAllApps(scope: HomeScope): Promise<void> {
    if (busy) return;
    const first = scope.apps[0];
    // `all`: the one read that carries every app (up to 100), with its own tighter limit at the API (D922's review).
    const query: HomeAppsQuery = scope.mine || !first ? { kind: 'scope', scopeId: scope.scopeId, all: true } : { kind: 'app', appId: first.appId, all: true };
    const before = scope.apps.length;
    busy = 'apps';
    problem = null;
    problemAt = 'top';
    renderContent();
    const at = epoch;
    const page = await request(query);
    if (at !== epoch) return;
    busy = null;
    const fresh = page?.scopes.find((s) => s.scopeId === scope.scopeId);
    if (fresh) replaceScope(fresh);
    renderContent();
    try {
      if (fresh && fresh.apps.length > before) {
        // The first app it added.
        const added = win.document.querySelectorAll<HTMLElement>('.home-app-all .home-app')[before];
        added?.setAttribute('tabindex', '-1');
        added?.focus();
      } else {
        // A read that failed (its notice is at the top) or added nothing: back on the button, or the line if it's gone.
        (byId('home-more-apps-button') ?? byId('home-more-apps'))?.focus();
      }
    } catch {
      // Focus is a convenience.
    }
  }

  // ---- the views, and Back and Forward inside Home (D893) ----
  //
  // The front page ("Your wallets") is the history entry the page was on when the user signed in; it is never added.
  // Opening a view from it (a wallet, an app, "Devices and auto-approve", "Your name") adds one entry at the same
  // address (`history.pushState` with no URL: D555's address never changes) holding only `home:{tag}:{step}`, where
  // `tag` is 16 random characters made for this sign-in and `step` its number. Which view a step is lives here, in
  // memory (`steps`), never in the entry. So:
  //   - Back from a view returns to the front page; Forward shows the view again from memory (nothing is read: Back and
  //     Forward never send a request); Back from the front page leaves Home, as before;
  //   - "Your wallets" (the way back on a view) goes back to the front page's own entry (`history.go`), so the front
  //     page stays the first entry and Back from it still leaves Home; Forward still reaches the view;
  //   - a reload signs out (D553) and keeps no tag: the entries it leaves show the signed-out page; a sign-out or
  //     another account gets a new tag (and the page goes back to its first entry), so an earlier account's entries
  //     show nothing of it: an entry whose tag isn't this sign-in's is the front page; signed out, the page ignores them;
  //   - on a wallet's page (D901), only entering "Move wallet" adds an entry; Addresses ↔ Security changes what the
  //     current entry shows, and leaving "Move wallet" by another tab goes back to the entry it was entered from.
  // Leaving a wallet's view, or its "Move wallet" tab, by any way (the way back, Back, another tab, Forward elsewhere)
  // locks and erases a wallet opened in it (home-export.ts `leave`, D553, D895); Forward shows the move flow closed
  // again, never a key.
  const hist = (): HomeHistory | null => {
    try {
      return (win as { history?: HomeHistory }).history ?? null;
    } catch {
      return null;
    }
  };
  /** This sign-in's random tag, the views by step (0 is the front page) and the step on screen. Memory only. */
  let stepTag = '';
  let steps: HomeView[] = [{ kind: 'front' }];
  let step = 0;
  /**
   * The page asked the browser to go back (`history.go`): its popstate is the page's own, and a view opened meanwhile
   * adds its entry only once that traversal is done (never during it, however long it takes under load: PR 116's
   * review). A second way back asked for meanwhile (a tab off "Move wallet", then "Your wallets") waits for the first to
   * land and then goes on from where the browser really is (PR 130's review: `history.state` changes only when a
   * traversal lands, and two `go`s in flight are counted differently by different browsers). If no popstate has come
   * after `REWIND_GIVE_UP_MS`, the page stops waiting: that view gets no entry (Back then leaves its page from it, as
   * with a browser that refuses one), and a popstate that still comes for the page's own traversal, landing on the entry
   * it was going to (`lateTarget`: the front page's, or since D901 the tab "Move wallet" was entered from), changes
   * nothing on screen.
   */
  let rewinding = false;
  let lateRewind = false;
  /** The step the traversal the page stopped waiting for lands on (0: the front page's entry, which has no marker). */
  let lateTarget = 0;
  let rewindTimer: ReturnType<typeof setTimeout> | undefined;
  let afterRewind: (() => void) | null = null;
  /** A way back asked for while another was on its way: where to, and the sign-in's tag it was asked under. */
  let chained: { to: number; tag: string } | null = null;
  /** Where the front page was scrolled when a view opened over it, and the row that opened it: both come back with it. */
  let frontScroll = 0;
  let frontReturn: string | null = null;

  const stepMark = (n: number): string => `home:${stepTag}:${n}`;
  /** The step an entry's marker names, for this sign-in only (or `tag`'s); null for anything else (another sign-in's, none). */
  const stepOf = (state: unknown, tag = stepTag): number | null => {
    if (typeof state !== 'string') return null;
    const m = STEP_MARK.exec(state);
    return m && m[1] === tag ? Number(m[2]) : null;
  };
  /** The step of the entry the browser is on now, by its marker (null: not one of this sign-in's). */
  const browserStep = (tag = stepTag): number | null => {
    try {
      return stepOf(hist()?.state ?? null, tag);
    } catch {
      return null;
    }
  };
  /**
   * Goes back to step `to`'s entry (the front page's by default), when the browser is on one of the page's own entries
   * past it; true when it asked (or will ask, once a traversal on its way has landed). D901: leaving "Move wallet" by
   * another tab goes back one step, to the tab it was entered from.
   */
  function rewind(to = 0, tag = stepTag): boolean {
    const h = hist();
    if (typeof h?.go !== 'function' || to < 0) return false;
    if (rewinding) {
      chained = { to, tag };
      return true;
    }
    const at = browserStep(tag);
    if (at === null || at <= to) return false;
    rewinding = true;
    lateRewind = false;
    lateTarget = to;
    clearTimeout(rewindTimer);
    rewindTimer = setTimeout(() => {
      rewinding = false;
      afterRewind = null;
      chained = null;
      lateRewind = true;
    }, REWIND_GIVE_UP_MS);
    try {
      h.go(to - at);
      return true;
    } catch {
      endRewind();
      return false;
    }
  }
  function endRewind(): void {
    rewinding = false;
    clearTimeout(rewindTimer);
    // A way back asked for while this one was on its way: on from where the browser landed (it waits again).
    const then = chained;
    chained = null;
    if (then && rewind(then.to, then.tag)) return;
    const next = afterRewind;
    afterRewind = null;
    next?.();
  }
  /** A new account's views (a sign-in, a sign-out): a new tag, and the browser back on the page's first entry. */
  function newSteps(): void {
    rewind();
    stepTag = base64UrlEncode(randomBytes(12));
    steps = [{ kind: 'front' }];
    step = 0;
    frontScroll = 0;
    frontReturn = null;
  }
  /** Adds the history entry for a view just opened (after the page's own Back, if one is on its way). */
  function addStep(v: HomeView): void {
    const add = (): void => {
      if (viewing !== v) return;
      const h = hist();
      if (typeof h?.pushState !== 'function') return;
      try {
        h.pushState(stepMark(step + 1), '');
      } catch {
        // A browser that refuses (too many entries at once): no entry, so Back leaves Home from here, as before.
        return;
      }
      step += 1;
      steps = [...steps.slice(0, step), v];
    };
    if (rewinding) afterRewind = add;
    else add();
  }

  function onPopState(event: Event): void {
    if (rewinding) return endRewind();
    if (lateRewind) {
      lateRewind = false;
      // The page's own traversal, finished after the page stopped waiting: it lands on the entry it was going to (the
      // front page's has no marker). What is on screen stays (PR 130's review: a late landing on the tab "Move wallet"
      // was entered from flipped "Move wallet", opened again meanwhile, back to that tab).
      const n = stepOf((event as { state?: unknown }).state ?? null);
      if (n === (lateTarget === 0 ? null : lateTarget)) return;
    }
    // Signed out (or signing in): nothing of an account is shown, whatever the entry.
    if (stage !== 'signed_in') return;
    const n = stepOf((event as { state?: unknown }).state ?? null);
    const target = n !== null && n < steps.length ? n : 0;
    const next = steps[target] as HomeView;
    step = target;
    if (next === viewing || (next.kind === 'front' && viewing.kind === 'front')) return;
    showView(next, 'history');
  }

  /** What leaving a view drops: a wallet's page locks its wallet and closes its tools; an account view closes a confirmation. */
  function leaveView(v: HomeView): void {
    if (v.kind === 'wallet') {
      // Leaving a wallet's page locks its wallet: nothing of it stays in the page. Its devices are read again next time.
      moving.leave();
      devices.leaveApp();
      signIns.leaveApp();
      profile.leaveApp();
    } else if (v.kind === 'devices') devices.leaveFront();
    else if (v.kind === 'profile') profile.leaveFront();
  }

  const scrollTo = (y: number): void => {
    try {
      view()?.scrollTo(0, y);
    } catch {
      // Scrolling is a convenience.
    }
  };
  const focusQuiet = (el: HTMLElement | null): boolean => {
    if (!el) return false;
    try {
      el.focus({ preventScroll: true });
      return true;
    } catch {
      return false;
    }
  };
  /** The row the user opened a view with, on the front page now (a wallet's by its listing, an account row by its id). */
  const returnRow = (): HTMLElement | null => {
    const ret = frontReturn;
    if (!ret) return null;
    if (ret.startsWith('#')) return byId(ret.slice(1));
    return Array.from(win.document.querySelectorAll<HTMLElement>('#home-content .home-row[data-scope]')).find((el) => el.getAttribute('data-scope') === ret) ?? null;
  };

  /**
   * Shows a view. `open`: the user opened it (one read where the view needs it); `back`: the way back to the front page;
   * `history`: Back or Forward (never a read). A view starts at its top with focus on its heading; the front page comes
   * back where it was scrolled, with focus on the row the user opened (its heading when that row is gone).
   */
  /** The tab whose panel the move flow's section is drawn in now, from the page itself; null when it isn't drawn. */
  function flowTab(): HomeWalletTab | null {
    const panel = byId('home-export')?.closest('[role="tabpanel"]');
    const id = panel?.id ?? '';
    return id.startsWith('home-panel-') ? (id.slice('home-panel-'.length) as HomeWalletTab) : null;
  }

  function showView(next: HomeView, how: 'open' | 'back' | 'history' | 'tab'): void {
    const was = viewing;
    // Another tab of the same wallet's page (D895): the page stays, only the panel changes. Leaving "Move wallet" locks
    // and erases a wallet opened there, exactly as leaving the page does; the other tabs keep what they show.
    if (was.kind === 'wallet' && next.kind === 'wallet' && was.scope.scopeId === next.scope.scopeId) {
      // D967 (PR 201's second review): whichever tab the flow is drawn in ("Move wallet", or "Addresses" while the wallet
      // is opened for its addresses there), leaving that tab stops it, in any state, so nothing of it is held off screen.
      const drawnIn = moving.state === 'closed' ? null : flowTab();
      if ((was.tab === 'move' && next.tab !== 'move') || (drawnIn !== null && was.tab === drawnIn && next.tab !== drawnIn)) moving.leave();
      viewing = next;
      problem = null;
      renderContent();
      // Back or Forward from further down the page (PR 122's review): the tab list comes back into view, just below the
      // bar where the bar is stuck, so the focus that lands on the tab is where the person can see it. Smooth only
      // without reduced motion. A scroll isn't a change of the bar: the bar's scroll compensation isn't involved.
      if (how === 'history') revealTabs();
      focusQuiet(byId(`home-tab-${next.tab}`));
      return;
    }
    if (was.kind === 'front') frontScroll = view()?.scrollY ?? 0;
    if (was !== next) leaveView(was);
    viewing = next;
    problem = null;
    renderContent();
    if (next.kind === 'front') {
      if (!focusQuiet(returnRow())) focusQuiet(byId('home-title'));
      scrollTo(frontScroll);
    } else {
      scrollTo(0);
      focusHeading(next.kind === 'wallet' ? 'home-app-title' : next.kind === 'devices' ? 'home-devices-title' : 'home-profile-title');
    }
    if (how !== 'open') return;
    // Opening a wallet's page is the user asking about it: one read, when the list couldn't say.
    if (next.kind === 'wallet' && next.scope.coverage === 'unknown' && session !== 'ended') track(checkScope(next.scope));
    // Opening an account view is the user asking to see it: one read, if it hasn't been read in this sign-in.
    if (next.kind === 'devices') devices.openFront();
    if (next.kind === 'profile') profile.openFront();
  }

  /** Opens a wallet's page (an app's, where the user has none) from the front page or the partner's link. */
  function openWallet(scopeId: string): void {
    const scope = findScope(scopeId);
    if (!scope) return;
    if (viewing.kind === 'front') frontReturn = scopeId;
    const v: HomeView = { kind: 'wallet', scope, tab: 'addresses' };
    showView(v, 'open');
    addStep(v);
  }

  /** Scrolls the wallet's tab list into view below the bar, when it is above the window's top (or under a stuck bar). */
  function revealTabs(): void {
    const v = view();
    const list = win.document.querySelector<HTMLElement>('#home-content .home-tabs');
    if (!v || !list) return;
    try {
      const barBottom = sticky() ? bar.header.getBoundingClientRect().bottom : 0;
      const top = list.getBoundingClientRect().top;
      if (top >= barBottom) return;
      const reduce = v.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
      v.scrollTo({ top: Math.max(0, v.scrollY + top - barBottom - 8), behavior: reduce ? 'auto' : 'smooth' });
    } catch {
      // Scrolling is a convenience.
    }
  }

  /**
   * A tab of the wallet's page on screen chosen (a click, or Enter or Space on it). D901 (the Tech Lead, 2026-11-24, in
   * place of D895's entry per tab): only entering "Move wallet" adds a history entry, so Back from it returns to the tab
   * the person came from. Addresses ↔ Security replaces what the current entry shows (its marker stays: nothing is
   * written to the browser). Leaving "Move wallet" by another tab goes back to the entry it was entered from, which then
   * shows the tab chosen, so toggling never piles up entries. Every way out of "Move wallet" locks an opened wallet
   * (`showView`'s tab branch, `moving.leave()`), whatever happens to the entries.
   */
  function selectTab(tab: HomeWalletTab): void {
    if (viewing.kind !== 'wallet' || viewing.tab === tab) return;
    const was = viewing;
    const v: HomeView & { kind: 'wallet' } = { kind: 'wallet', scope: viewing.scope, tab };
    if (tab === 'move') {
      // The entry above the wallet's own is "Move wallet"'s, still there because the browser couldn't go back from it
      // (`leaveMoveStep`'s fallback, PR 130's review): "Move wallet" takes it again instead of adding one more.
      const below = step >= 2 ? steps[step - 1] : undefined;
      const cur = steps[step];
      const slot = !rewinding && below?.kind === 'wallet' && below.scope.scopeId === v.scope.scopeId && cur?.kind === 'wallet' && cur.scope.scopeId === v.scope.scopeId;
      showView(v, 'tab');
      if (slot) {
        const next = steps.slice();
        next[step] = v;
        steps = next;
      } else addStep(v);
    } else {
      if (was.tab === 'move') leaveMoveStep(was, v);
      else replaceStep(v);
      showView(v, 'tab');
    }
    // D897: opening Security is the person asking about it: one read of this wallet's devices (never on Back or Forward,
    // never a second time while the wallet's page is open), so its line can say where the wallet is signed in.
    if (tab === 'security') devices.openApp();
  }

  /**
   * D967: the Addresses tab's "Show my addresses" (a real click): the wallet's opening for its addresses alone, on this
   * tab. Nothing more starts: the person still presses "Sign in again".
   */
  function showAddresses(): void {
    if (viewing.kind !== 'wallet' || viewing.tab !== 'addresses') return;
    moving.showAddresses();
    renderContent();
    focusQuiet(byId('home-export-title'));
  }

  /**
   * D901: the wallet's entry on screen now shows `v` (memory only: the entry keeps its marker, nothing is written to the
   * browser). The front page's step is never replaced: with no entry for this wallet (a browser that refused one),
   * nothing changes; when the wallet's entry is still waiting for the page's own Back to finish, the entry it gets is
   * `v`'s.
   */
  function replaceStep(v: HomeView & { kind: 'wallet' }): void {
    const cur = step > 0 ? steps[step] : undefined;
    if (cur?.kind === 'wallet' && cur.scope.scopeId === v.scope.scopeId) {
      const next = steps.slice();
      next[step] = v;
      steps = next;
    } else if (rewinding && afterRewind) addStep(v);
  }

  /**
   * D901: leaving "Move wallet" for another tab. When "Move wallet" has its own entry over one of the same wallet's tabs,
   * the browser goes back to that entry (`history.go(-1)`), which now shows `v`; Forward then reaches "Move wallet" again,
   * collapsed, as after Back. Otherwise (no entry of its own, or the browser can't go back) "Move wallet"'s entry, if it
   * has one, shows `v` instead, and stays "Move wallet"'s slot: entering "Move wallet" again takes it back rather than
   * adding another (`selectTab`), so even then there is never more than one entry over the wallet's.
   */
  function leaveMoveStep(was: HomeView & { kind: 'wallet' }, v: HomeView & { kind: 'wallet' }): void {
    const before = step >= 2 ? steps[step - 1] : undefined;
    const sameWallet = before?.kind === 'wallet' && before.scope.scopeId === was.scope.scopeId;
    if (steps[step] === was && sameWallet && rewind(step - 1)) {
      step -= 1;
      const next = steps.slice();
      next[step] = v;
      steps = next;
      return;
    }
    replaceStep(v);
  }

  /**
   * The partner's link named the user's own wallet: its page opens, but only while the front page is on screen (its
   * view, at its own entry). "Your account" is usable before the list arrives, so the person may already have opened a
   * view: the link never pulls them out of it, and the wallet stays a row of the list (D893, PR 116's review).
   */
  function openLinkedWallet(scopeId: string): void {
    if (viewing.kind === 'front' && step === 0) openWallet(scopeId);
    else renderContent();
  }

  /** Opens "Devices and auto-approve" or "Your name" from "Your account" (or `?view=devices`). */
  function openAccount(kind: 'devices' | 'profile'): void {
    if (viewing.kind === kind) return;
    if (viewing.kind === 'front') frontReturn = kind === 'devices' ? '#home-open-devices' : '#home-open-profile';
    const v: HomeView = { kind };
    showView(v, 'open');
    addStep(v);
  }

  /** "Your wallets", the way back on a view: the front page, and the browser back on its entry. */
  function goFront(): void {
    if (viewing.kind === 'front') return;
    rewind();
    step = 0;
    showView(steps[0] as HomeView, 'back');
  }

  // ---- sign-in ----
  function wipePending(): void {
    if (!pending) return;
    pending.relayKey.fill(0);
    pending.relayReadKey.fill(0);
    pending.params.relayKey.fill(0);
    pending = null;
  }

  function closeChild(): void {
    try {
      child?.close();
    } catch {
      // Already closed.
    }
    child = null;
  }

  /** The sign-in attempt is over without a new identity: back to where the page was. */
  function endEmailStep(): void {
    emailStep?.end();
    emailStep = null;
    emailBox = null;
    emailIdentity?.end();
    emailIdentity = null;
  }

  function signInFailed(p: HomeProblem | null): void {
    if (pending) pending.identity.end();
    wipePending();
    closeChild();
    endEmailStep();
    passkeyRun += 1;
    passkeySigning = false;
    signingIn = false;
    if (stage === 'signing_in') {
      stage = 'signed_out';
      signInError = p;
      renderSignedOut();
    } else {
      if (p) renewProblem = p;
      renderBanner();
    }
  }

  const plain = (code: string, text: string): HomeProblem => ({ code, text, requestId: null, signInAgain: false });

  /**
   * The click: opens the child sign-in window synchronously, before any await (a window opened after one loses the
   * user's activation in some browsers), then makes this sign-in's key while the child loads. The child repeats its
   * hello every 100 ms, so one that arrives early is answered by a later one.
   */
  function beginSignIn(): void {
    if (signingIn || !homeGoogleRoute(config) || stage === 'loading' || stage === 'stopped' || stage === 'unavailable') return;
    // One sign-in child at a time: a per-app sign-in that hasn't finished gives way to this one.
    moving.yieldChild();
    signingIn = true;
    signInError = null;
    renewProblem = null;
    childName = randomName('hana-home-login-');
    child = win.open(`${env.authOrigin}${HOME_LOGIN_CHILD}`, childName, 'popup,width=480,height=640');
    if (!child) {
      signingIn = false;
      const blocked = plain('popup_blocked', 'Your browser blocked the sign-in window. Allow pop-ups for this page and try again.');
      if (stage === 'signed_out') {
        signInError = blocked;
        renderSignedOut();
      } else {
        renewProblem = blocked;
        renderBanner();
      }
      return;
    }
    if (stage === 'signed_out') {
      stage = 'signing_in';
      showGate(
        d.h(
          'section',
          { class: 'panel home home-gate' },
          d.h('h1', { attrs: { id: 'home-title', tabindex: '-1' } }, `Signing in to ${BRAND.home}`),
          d.h('p', { class: 'muted', attrs: { role: 'status' } }, 'Finish signing in with Google in the other window.'),
          d.h('div', { class: 'actions' }, button('Cancel', () => signInFailed(null), { id: 'home-cancel' })),
        ),
      );
    } else {
      renderBanner();
    }
    const opened = child;
    // A child closed before it connected: offer a new attempt. After the hello the handle isn't watched, because
    // Google's pages may make it report `closed`; Cancel and the time limit cover that.
    const watch = setInterval(() => {
      if (child !== opened || !signingIn || pending?.helloAccepted) {
        clearInterval(watch);
        return;
      }
      let closed = false;
      try {
        closed = opened.closed === true;
      } catch {
        closed = false;
      }
      if (closed) {
        clearInterval(watch);
        signInFailed(plain('login_cancelled', 'The sign-in window closed before it finished. Try again.'));
      }
    }, CHILD_WATCH_MS);
    track(prepare(opened, config as HomeConfig));
  }

  async function prepare(opened: Window, cfg: HomeConfig): Promise<void> {
    const route = homeGoogleRoute(cfg);
    if (!route) return signInFailed(plain('no_google_client', 'Passport Home can’t sign you in with Google right now.'));
    const clientId = route.clientId;
    let made: HomeIdentity;
    try {
      made = await newHomeIdentity(env.signer, clock.now());
    } catch (e) {
      if (child === opened && signingIn) signInFailed(plain('derive_failed', sessionKeyText(sessionKeyFailure(e))));
      return;
    }
    if (child !== opened || !signingIn) {
      made.end();
      return;
    }
    const relayKey = randomBytes(RELAY_KEY_BYTES);
    const relayReadKey = randomBytes(32);
    const relayId = relayIdFor(relayReadKey);
    const params: WindowMessage<'hana:home-params'> = {
      v: 1,
      t: 'hana:home-params',
      signer: env.signer,
      clientId,
      homePublicKey: Uint8Array.from(made.publicKey),
      expiresAtMs: made.expiresAtMs,
      salt: Uint8Array.from(made.salt),
      nonce: made.nonce,
      relayId,
      relayKey: Uint8Array.from(relayKey),
      // The exit client answers at /home/callback only (D491).
      ...(route.exit ? { exit: true as const } : {}),
    };
    pending = { identity: made, clientId, relayId, relayKey, relayReadKey, params, helloAccepted: false };
  }

  /**
   * "Continue with email": the code screens, on this page (no child window). Each "Send code" makes this sign-in's key
   * (so its 15 minutes start then), and the code it mails is for that key alone. Signing in again for an email account
   * sends the code to the same address.
   */
  function beginEmailSignIn(): void {
    const api = emailApi;
    if (signingIn || !api || !emailOpen() || stage === 'loading' || stage === 'stopped' || stage === 'unavailable') return;
    moving.yieldChild();
    signingIn = true;
    signInError = null;
    renewProblem = null;
    const renew = stage === 'signed_in';
    const fixed = renew && account?.provider === 'email' ? emailAddress : null;
    const box = d.h('div', { class: 'home-email-step', attrs: { id: 'home-email' } });
    emailBox = box;
    emailStep = homeEmailStep({
      d,
      root: box,
      isGesture,
      now: () => clock.now(),
      title: renew ? 'Sign in again' : 'Sign in with email',
      // In the top bar, before the page's `h1`: the titles are no headings there (D888).
      ...(renew ? { titleTag: 'p' as const } : {}),
      intro: renew ? 'Passport Home sends a new code to the email you signed in with.' : 'Use the email you sign in to your apps with. Journear sends a 6-digit code to it.',
      address: fixed,
      start: async (address) => {
        emailIdentity?.end();
        emailIdentity = null;
        const made = await newHomeIdentity(env.signer, clock.now());
        if (emailBox !== box) {
          made.end();
          throw new ApiError(499, 'login_cancelled', 'cancelled', null, null);
        }
        emailIdentity = made;
        return api.start(address, 'identity', { homePublicKey: made.publicKey, expiresAtMs: made.expiresAtMs, salt: made.salt });
      },
      api,
      ids: 'home-email',
      onToken: (token, address) => emailSignedIn(token, address),
      onStop: ({ code }) => signInFailed(plain(code === 'home_email_unavailable' ? code : 'email_token_invalid', code === 'home_email_unavailable' ? 'Email sign-in to Passport Home isn’t available right now. Try again later.' : 'The email sign-in could not be finished. Try again.')),
      onCancel: () => signInFailed(null),
    });
    if (renew) {
      renderBanner();
      return;
    }
    stage = 'signing_in';
    showGate(d.h('section', { class: 'panel home home-gate' }, d.h('h1', { attrs: { id: 'home-title', tabindex: '-1' } }, BRAND.home), box));
  }

  /**
   * "Sign in with a passkey" (piece 6-6, D1083): no child window and no code. This sign-in's key is made, then at once
   * (inside the click's activation) the device is asked for an ordinary proof for `hana-home` over that key's nonce,
   * ending when the sign-in ends (D1032); the proof is checked as the contract will (home-passkey.ts) before it is
   * attached. Signing in again with a passkey offers any passkey: another one is another account (D559).
   */
  function beginPasskeySignIn(): void {
    if (signingIn || !passkeyOpen() || stage === 'loading' || stage === 'stopped' || stage === 'unavailable') return;
    moving.yieldChild();
    signingIn = true;
    passkeySigning = true;
    signInError = null;
    renewProblem = null;
    passkeyRun += 1;
    const run = passkeyRun;
    if (stage === 'signed_out') {
      stage = 'signing_in';
      // "Signing in" and W2 while the device's sheet is up; the sheet has its own cancel.
      showGate(
        d.h(
          'section',
          { class: 'panel home home-gate' },
          d.h('h1', { attrs: { id: 'home-title', tabindex: '-1' } }, HOME_PASSKEY_TEXT.signingIn),
          d.h('p', { class: 'muted', attrs: { role: 'status', id: 'home-passkey-prompt' } }, HOME_PASSKEY_TEXT.useYours),
        ),
      );
    } else {
      renderBanner();
    }
    track(passkeySignIn(run));
  }

  async function passkeySignIn(run: number): Promise<void> {
    let made: HomeIdentity;
    try {
      made = await newHomeIdentity(env.signer, clock.now());
    } catch (e) {
      if (run === passkeyRun) signInFailed(plain('derive_failed', sessionKeyText(sessionKeyFailure(e))));
      return;
    }
    if (run !== passkeyRun) {
      made.end();
      return;
    }
    const out = await homePasskeyProof({ win, env, near: deps.near, now: () => clock.now() }, homeSignInClaims(made));
    if (run !== passkeyRun) {
      made.end();
      return;
    }
    if (out.kind !== 'ok') {
      made.end();
      return signInFailed(passkeyProblem(out));
    }
    if (clock.now() >= made.expiresAtMs) {
      made.end();
      return signInFailed(plain('login_timeout', 'The sign-in took too long. Try again.'));
    }
    made.attach(out.proof);
    passkeySigning = false;
    signingIn = false;
    signedIn(made, { provider: 'passkey', sub: out.sub }, null, out.passkey);
  }

  /** What a passkey prompt that gave no proof says (D1027's chosen lines; nothing was sent). */
  function passkeyProblem(o: Exclude<HomePasskeyOutcome, { kind: 'ok' }>): HomeProblem {
    switch (o.kind) {
      case 'cancelled':
        return plain(o.code, HOME_PASSKEY_TEXT.noneHeading);
      case 'security':
        return plain(o.code, HOME_PASSKEY_TEXT.stopped);
      case 'not_ready':
        return plain('passkey_not_ready', `${HOME_PASSKEY_TEXT.notReady} ${HOME_PASSKEY_TEXT.notReadyElsewhere}`);
      case 'no_webauthn':
        return plain('passkey_unavailable', HOME_PASSKEY_TEXT.noWebAuthn);
      case 'mismatch':
        return plain('passkey_mismatch', HOME_PASSKEY_TEXT.unchecked);
      case 'unchecked':
        return plain(o.code, HOME_PASSKEY_TEXT.unchecked);
    }
  }

  /** The code was right: the token must be the issuer's Home identity for this sign-in's key. */
  function emailSignedIn(token: string, address: string): void {
    const made = emailIdentity;
    emailIdentity = null;
    emailStep = null;
    emailBox = null;
    const c = emailTokenClaims(token);
    // Read without its signature (the API checks that against the chain's keys): the Home audience, this key's nonce,
    // the env's issuer, an email `sub`, not expired.
    if (!made || !c || c.aud !== HOME_EMAIL_AUDIENCE || c.nonce !== made.nonce || (env.emailIss !== undefined && c.iss !== env.emailIss) || !EMAIL_SUB_RE.test(c.sub) || c.exp * 1000 <= clock.now()) {
      made?.end();
      return signInFailed(plain('email_token_invalid', 'Journear couldn’t check your email sign-in. Try again.'));
    }
    if (clock.now() >= made.expiresAtMs) {
      made.end();
      return signInFailed(plain('login_timeout', 'The sign-in took too long. Try again.'));
    }
    made.attach(token);
    signingIn = false;
    signedIn(made, { provider: 'email', sub: c.sub }, address);
  }

  /** Whether `w` is on this origin at `/login?mode=home`. A window whose address can't be read (another origin) isn't. */
  function childAtLogin(w: Window): boolean {
    try {
      return `${w.location.pathname}${w.location.search}` === HOME_LOGIN_CHILD;
    } catch {
      return false;
    }
  }

  /** The only messages the page takes: its own child's hello, answered once with this sign-in's parameters. */
  function onMessage(event: Event): void {
    const e = event as MessageEvent;
    if (moving.onMessage(e)) return;
    if (signIns.onMessage(e)) return;
    const p = pending;
    if (!p || p.helloAccepted || child === null || e.source !== child || e.origin !== env.authOrigin) return;
    if (!parseWindowMessage(e.data, ['hana:auth-hello'])) return;
    // The mirror of the child's own check: the window that gets the relay key is at the sign-in child's address.
    if (!childAtLogin(child)) return;
    p.helloAccepted = true;
    try {
      child.postMessage(p.params, env.authOrigin);
    } catch {
      signInFailed(plain('login_cancelled', 'The sign-in window closed. Try again.'));
      return;
    } finally {
      // postMessage cloned it; the page keeps only its own copy of the relay key, for the decrypt.
      p.params.relayKey.fill(0);
    }
    track(awaitToken(p));
  }

  /** Long-polls the relay for Google's answer, checks the token, and signs in. */
  async function awaitToken(p: PendingSignIn): Promise<void> {
    const deadline = clock.now() + HOME_LOGIN_LIMIT_MS;
    const readKey = base64UrlEncode(p.relayReadKey);
    let value: RelayReadResponse | null = null;
    while (value === null) {
      if (pending !== p) return;
      if (clock.now() > deadline) return signInFailed(plain('login_timeout', 'The sign-in took too long. Try again.'));
      try {
        value = await deps.relay.readRelay(p.relayId, readKey, RELAY_WAIT_S);
      } catch (err) {
        if (pending !== p) return;
        // A slot that is gone or forbidden never recovers; anything else is the wait itself failing, so it goes on.
        if (err instanceof ApiError && (err.status === 410 || err.status === 403)) return signInFailed(plain('token_invalid', 'Journear couldn’t check your Google sign-in. Try again.'));
        await sleep(1000);
      }
    }
    if (pending !== p) return;
    clock.sync(value.serverTimeMs);
    closeChild();

    let failure: HomeProblem | null = null;
    let token: string | null = null;
    let who: string | null = null;
    try {
      const payload = await decryptRelayPayload(p.relayKey, p.relayId, value);
      if ('error' in payload) {
        failure = payload.error === 'access_denied' ? plain('login_cancelled', 'The sign-in was cancelled.') : plain('google_error', 'Google didn’t finish the sign-in. Try again.');
      } else if (!isRelayToken(payload) || payload.accessToken !== undefined || payload.access !== undefined || payload.caseB !== undefined || payload.as !== undefined || isJsonFormToken(payload.idToken)) {
        failure = plain('token_invalid', 'Journear couldn’t check your Google sign-in. Try again.');
      } else {
        const checked = await verifyGoogleIdToken(payload.idToken, { clientId: p.clientId, nonce: p.identity.nonce, nowMs: clock.now(), jwks }).catch(() => null);
        if (checked === null) failure = plain('api_unavailable', 'Journear couldn’t check your Google sign-in right now. Try again.');
        else if (!checked.ok) failure = checked.code === 'token_has_pii' ? plain('token_has_pii', 'Google returned more account details than Journear accepts, so the sign-in was stopped.') : plain('token_invalid', 'Journear couldn’t check your Google sign-in. Try again.');
        else {
          token = payload.idToken;
          who = checked.token.sub;
        }
      }
    } catch {
      failure = plain('token_invalid', 'Journear couldn’t check your Google sign-in. Try again.');
    }
    if (pending !== p) return;
    if (failure || token === null || who === null) return signInFailed(failure ?? plain('token_invalid', 'Journear couldn’t check your Google sign-in. Try again.'));
    if (clock.now() >= p.identity.expiresAtMs) return signInFailed(plain('login_timeout', 'The sign-in took too long. Try again.'));

    p.identity.attach(token);
    token = null;
    const next = p.identity;
    pending = null;
    p.relayKey.fill(0);
    p.relayReadKey.fill(0);
    signingIn = false;
    signedIn(next, { provider: 'google', sub: who });
  }

  /** A sign-in finished. The same account keeps the screen as it is and fetches nothing; another account starts over. */
  function signedIn(next: HomeIdentity, who: HomeAccount, address: string | null = null, passkey: KnownPasskey | null = null): void {
    // The same person is the same sign-in method and the same id from it: two methods can use the same id for two people.
    const same = stage === 'signed_in' && account !== null && account.provider === who.provider && account.sub === who.sub;
    identity?.end();
    identity = next;
    account = who;
    emailAddress = who.provider === 'email' ? address : null;
    homePasskey = who.provider === 'passkey' ? passkey : null;
    session = 'active';
    signInError = null;
    renewProblem = null;
    scheduleSession(next);
    // A passkey's wallets are read again for every sign-in, the same passkey's included (the chain may have changed).
    passkeyViews.clear();
    if (same) {
      problem = null;
      if (who.provider === 'passkey' && list === 'ready') track(rereadPasskeyScopes());
      // The same account: only the header's address can differ (the same mailbox, typed in another case).
      replaceWho();
      renderBanner();
      renderNotice();
      checkSession();
      return;
    }
    epoch += 1;
    clearScreen();
    stage = 'signed_in';
    renderShell();
    checkSession();
    track(loadFirst());
    // `/home?view=devices` (D613): the user came to see their devices, so their view opens (one read) for each account.
    if (devicesLink) openAccount('devices');
  }

  function clearScreen(): void {
    moving.leave();
    devices.reset();
    signIns.reset();
    // The name and anything typed for it go with the account.
    profile.reset();
    opened.clear();
    passkeyViews.clear();
    mine = [];
    listed = [];
    nextCursor = null;
    search = null;
    searchDraft = '';
    linked = null;
    list = 'idle';
    // The views and their history entries go with the account (D893): the browser goes back to the page's first entry,
    // and entries left from this account show nothing of it.
    newSteps();
    viewing = steps[0] as HomeView;
    problem = null;
    problemAt = 'top';
    busy = null;
  }

  function signOut(): void {
    epoch += 1;
    clearSessionTimers();
    if (pending) pending.identity.end();
    wipePending();
    closeChild();
    endEmailStep();
    passkeyRun += 1;
    passkeySigning = false;
    signingIn = false;
    identity?.end();
    identity = null;
    account = null;
    emailAddress = null;
    homePasskey = null;
    session = 'none';
    renewProblem = null;
    clearScreen();
    toasts.clear();
    // The top bar's account and notice go with the sign-in.
    bar.account.replaceChildren();
    bar.account.className = 'home-top-account';
    fill('home-banner');
    stage = 'signed_out';
    signInError = null;
    renderSignedOut();
    updateChip();
  }

  // ---- screens ----
  function renderSignedOut(): void {
    const google = homeGoogleRoute(config) !== null;
    const email = emailOpen();
    // Google, then email, as equals: the page serves apps with either, so neither is the main one while both are here.
    // One of them alone is the main button. A passkey comes last (6-6).
    const provider = (label: string, run: () => void, id: string, primary: boolean, ic: 'google' | 'mail' | 'key'): HTMLButtonElement => {
      const b = d.h('button', { class: primary ? 'jp-provider primary' : 'jp-provider', attrs: { type: 'button', id } }, icon(d, ic), label, icon(d, 'chev-r', 'chev'));
      b.addEventListener('click', (e) => {
        if (isGesture(e)) run();
      });
      return b;
    };
    // Piece 6-6: "Sign in with a passkey" (W1, D1083; no create) last, with W33 under it; W23 instead where the browser
    // has no WebAuthn.
    const passkey = passkeyOpen();
    const webAuthn = passkey && homeHasWebAuthn(win);
    const buttons = [
      google ? provider('Continue with Google', beginSignIn, 'home-sign-in', !email, 'google') : null,
      email ? provider('Continue with email', beginEmailSignIn, 'home-sign-in-email', !google, 'mail') : null,
      webAuthn ? provider(HOME_PASSKEY_TEXT.button, beginPasskeySignIn, 'home-sign-in-passkey', !google && !email, 'key') : null,
    ].filter((b): b is HTMLButtonElement => b !== null);
    const passkeyLine = passkey ? d.h('p', { class: 'muted', attrs: { id: webAuthn ? 'home-passkey-lost' : 'home-no-passkeys' } }, webAuthn ? HOME_PASSKEY_TEXT.lost : HOME_PASSKEY_TEXT.noWebAuthn) : null;
    showGate(
      d.h(
        'section',
        { class: 'panel home home-gate' },
        d.h('h1', { attrs: { id: 'home-title', tabindex: '-1' } }, BRAND.home),
        d.h('p', {}, HOME_TEXT.signedOutAbout),
        // The Tech Lead's words, 2026-12-11 (D1039): one line for every way Home offers.
        d.h('p', { class: 'muted', attrs: { id: 'home-signed-out-how' } }, HOME_TEXT.signedOutHow),
        signInError ? problemView(signInError, 'home-sign-in-problem') : null,
        d.h('div', { class: 'providers' }, ...buttons),
        passkeyLine,
        env.logos === true ? d.h('p', { class: 'muted home-trademarks', attrs: { id: 'home-trademarks' } }, HOME_TEXT.trademarks) : null,
      ),
    );
  }

  /** How the page names the signed-in account in its sentences. */
  const accountName = (): string => (account?.provider === 'email' ? 'email address' : account?.provider === 'passkey' ? 'passkey' : 'Google account');

  function renderUnavailable(p: HomeProblem): void {
    stage = 'unavailable';
    signInError = p;
    showGate(
      d.h(
        'section',
        { class: 'panel home home-gate' },
        d.h('h1', { attrs: { id: 'home-title', tabindex: '-1' } }, BRAND.home),
        problemView(p, 'home-sign-in-problem'),
        d.h('div', { class: 'actions' }, button('Try again', () => track(loadConfig()), { class: 'primary', id: 'home-retry' })),
      ),
    );
  }

  /**
   * Who is signed in, in the top bar: an email account by the address it signed in with (the page's own memory of it,
   * `emailAddress`), a Google account by its method only (Home's Google sign-in asks for `openid` alone: the page never
   * learns the address).
   */
  function whoText(): HTMLElement {
    const el = d.h('span', { class: 'muted', attrs: { id: 'home-who' } });
    // Once the sign-in has ended the address is masked on screen; the page still holds it for "Sign in again".
    if (account?.provider === 'email' && emailAddress) el.append('Signed in as ', addressText(d, session === 'ended' ? maskedAddress(emailAddress) : emailAddress, 'strong', 'home-who-address'));
    // A passkey (piece 6-6): the Tech Lead's line, 2026-12-11 (D1039).
    else el.append(account?.provider === 'passkey' ? HOME_PASSKEY_TEXT.signedIn : account?.provider === 'email' ? 'Signed in with email' : 'Signed in with Google');
    return el;
  }

  /** The most lines the who line has taken in this sign-in's bar: it keeps at least that many. */
  let keptLines = 0;
  /**
   * Puts the who line in again (the sign-in ended, or the same account signed in again). Its line keeps at least the
   * lines it took (D888): a masked address is shorter, and the top bar's height must not change under the page.
   */
  function replaceWho(): void {
    const old = byId('home-who');
    if (!old) return;
    noteBarChange();
    // The line's box (a flex item, so one box however many lines it wraps to) over its line height.
    let lines = 0;
    try {
      const lineHeight = Number.parseFloat(win.document.defaultView?.getComputedStyle(old).lineHeight ?? '');
      if (lineHeight > 0) lines = Math.round(old.getBoundingClientRect().height / lineHeight);
    } catch {
      lines = 0;
    }
    if (lines > 1) {
      keptLines = Math.max(lines, keptLines);
      for (let n = 2; n <= WHO_LINES_KEPT; n += 1) bar.account.classList.remove(`home-who-lines-${n}`);
      bar.account.classList.add(`home-who-lines-${Math.min(keptLines, WHO_LINES_KEPT)}`);
    }
    old.replaceWith(whoText());
    barChanged();
  }

  /**
   * The top bar's account part: who is signed in and Sign out (D888). A plain part of the header: it holds a status line
   * and a button, no navigation, so it is no `nav`. Sign out reads "Sign out" and is named "Sign out of Passport Home"
   * (its accessible name and its tooltip, D893), apart from "Sign out this device" under "Devices and auto-approve".
   */
  function renderAccount(): void {
    keptLines = 0;
    bar.account.className = 'home-top-account';
    const out = button('Sign out', signOut, { id: 'home-sign-out', sm: true, ariaLabel: HOME_TEXT.signOutName });
    out.setAttribute('title', HOME_TEXT.signOutName);
    bar.account.replaceChildren(d.h('div', { class: 'home-account' }, d.h('p', { class: account?.provider === 'email' && emailAddress ? 'home-who home-who-email' : 'home-who' }, whoText(), out)));
  }

  /**
   * The signed-in page's frame: built once per sign-in, so a banner or a notice never rebuilds what the user is reading.
   * Who is signed in, Sign out and the sign-in's notice are in the top bar, outside it (D888). Each view brings its own
   * `h1` (D893): the product's name is in the bar's lockup, not a heading on every view.
   */
  function renderShell(): void {
    d.show(d.h('section', { class: 'panel home' }, d.h('div', { attrs: { id: 'home-content' } })));
    renderAccount();
    renderBanner();
    renderContent();
  }

  function renderBanner(): void {
    if (stage !== 'signed_in') return;
    // Where the page was scrolled before the bar changes (a scroll event may not have come yet).
    noteBarChange();
    fill('home-banner', ...bannerParts());
    barChanged();
    layoutChanged();
    updateChip();
  }

  /** What the bar's notice shows: a sign-in again that didn't finish, then the sign-in's own state. */
  function bannerParts(): Child[] {
    const failed = renewProblem
      ? problemView(renewProblem, 'home-renew-problem', () => {
          renewProblem = null;
          renderBanner();
        })
      : null;
    if (signingIn && emailBox) {
      // Signing in again with email: the code screens, kept as they are while the banner is drawn again.
      return [d.h('div', { class: 'home-banner home-banner-email jp-card' }, emailBox)];
    }
    if (signingIn && passkeySigning) {
      // Signing in again with a passkey: W2 while the device's sheet is up (it has its own cancel).
      return [alert(d, 'info', { tag: 'div', class: 'home-banner note' }, d.h('p', { attrs: { id: 'home-passkey-prompt' } }, HOME_PASSKEY_TEXT.useYours))];
    }
    if (signingIn) {
      return [alert(d, 'info', { tag: 'div', class: 'home-banner note' }, d.h('p', {}, 'Finish signing in with Google in the other window.'), button('Cancel', () => signInFailed(null), { id: 'home-cancel', sm: true }))];
    }
    // Sign in again with the method this account uses.
    const again = () => button('Sign in again', account?.provider === 'email' ? beginEmailSignIn : account?.provider === 'passkey' ? beginPasskeySignIn : beginSignIn, { class: 'primary', id: 'home-sign-in-again', sm: true });
    // The warning and the end keep the space of the longest of their sentences (ui.ts reservedLine), so the bar's
    // height doesn't change when one becomes the other (D888).
    const sessionLine = (text: string): HTMLElement => reservedLine(d, d.h('p', {}, text), 'home-banner-text', [ENDING_TEXT(2), ENDING_TEXT(1), ENDED_TEXT]).box;
    if (session === 'ending' && identity) {
      const minutes = Math.max(1, Math.ceil((identity.endsAtMs - clock.now()) / 60_000));
      return [failed, alert(d, 'warning', { tag: 'div', class: 'home-banner note', attrs: { id: 'home-ending' } }, sessionLine(ENDING_TEXT(minutes)), again())];
    }
    if (session === 'ended') {
      return [failed, alert(d, 'warning', { tag: 'div', class: 'home-banner note', attrs: { id: 'home-ended' } }, sessionLine(ENDED_TEXT), again())];
    }
    return [failed];
  }

  /** The refusal the top of the page shows now: a change of it moves the page, so it starts the guard over (D888). */
  let noticeShown: HomeProblem | null = null;
  function renderNotice(): void {
    if (stage !== 'signed_in') return;
    if (noticeShown !== problem) {
      noticeShown = problem;
      layoutChanged();
    }
    fill(
      'home-notice',
      problem
        ? problemView(
            problem,
            'home-problem',
            () => {
              problem = null;
              renderNotice();
            },
            // A passkey's wallets not read (piece 6-6): "Try again" reads every listed scope still unread.
            problem.code === PASSKEY_UNREAD && list === 'ready' && !busy ? () => track(rereadPasskeyScopes()) : undefined,
          )
        : null,
    );
  }

  /** An app's state badges ("Paused", "Closed", "Sandbox"), if any. */
  const appBadges = (app: HomeApp): Child[] => {
    const status = STATUS_TEXT[app.status];
    return [status ? badge(status, 'plain') : null, app.environment === 'test' ? badge(TEST_APP_WORD.badge, 'plain') : null];
  };

  /** Where an app runs: its origins, as text (never links), or null when it has none. */
  function appOrigins(app: HomeApp, limit: number): HTMLElement | null {
    const shown = app.origins.slice(0, limit);
    const more = app.origins.length - shown.length;
    if (shown.length === 0) return null;
    return d.h('p', { class: 'home-app-origins' }, ...shown.flatMap((o, i) => [i > 0 ? ' ' : null, d.h('span', { class: 'origin' }, o)]), more > 0 ? d.h('span', { class: 'muted' }, ` and ${more} more`) : null);
  }

  /** One app of a listing: its logo, name and state, and where it runs. All of it partner-supplied, all of it text. */
  function appLine(app: HomeApp, originLimit: number): HTMLElement {
    return d.h(
      'div',
      { class: 'home-app' },
      appLogo(d, env, app.logoUrl),
      d.h('div', { class: 'home-app-text' }, d.h('p', { class: 'home-app-name' }, d.h('strong', {}, app.name), ...appBadges(app)), appOrigins(app, originLimit)),
    );
  }

  /** Numbers the rows' descriptions so every id on the page is its own. */
  let rowSeq = 0;
  const scopeTitle = (scope: HomeScope): string => scope.apps[0]?.name ?? 'An app that is no longer listed';

  /**
   * One wallet (or an app where the user has none) as one row (D893): ONE button, so a click, a tap, Enter and Space all
   * open it. Its tile is the first app's logo over a neutral placeholder (a logo that is missing or fails to load leaves
   * the placeholder); its title names every app that shares the wallet, with their state badges; under it, quieter, where
   * the first app runs and how many more addresses there are; then the coverage badge, exactly as the cards had it. All
   * of it partner-supplied text, except the badges.
   */
  function scopeRow(scope: HomeScope): HTMLElement {
    // D897: a wallet two or more apps share reads "the apps" in its badge too.
    const cover = coverageText(scope.coverage, scope.mine, false, scope.apps.length);
    const origins = scope.apps.flatMap((a) => a.origins);
    const first = origins[0];
    // What a screen reader names the row (PR 116's review): the apps, each with its state, then the badge, in words with
    // pauses ("Sodax, Sodax Earn (Paused), Safe if the app closes"); where the first app runs is the row's description,
    // not its name. Journear's own words around the partner's names, set as an attribute value, never markup.
    const stateWords = (a: HomeApp): string[] => [STATUS_TEXT[a.status], a.environment === 'test' ? TEST_APP_WORD.spoken : null].filter((w): w is string => w !== null);
    // D922: a row names at most HOME_MAX_APPS apps (after "Show all apps" too), then counts the rest, never dropping one
    // without a word.
    const rowApps = scope.apps.slice(0, HOME_MAX_APPS);
    const more = Math.max(scope.appsTotal, scope.apps.length) - rowApps.length;
    const named = (rowApps.length > 0 ? rowApps.map((a) => (stateWords(a).length > 0 ? `${a.name} (${stateWords(a).join(', ')})` : a.name)).join(', ') : scopeTitle(scope)) + (more > 0 ? `,${HOME_TEXT.moreApps(more)}` : '');
    const whereId = `home-row-where-${(rowSeq += 1)}`;
    const title =
      scope.apps.length > 0
        ? [
            ...rowApps.flatMap((a, i) => [i > 0 ? d.h('span', { class: 'home-row-sep', attrs: { 'aria-hidden': 'true' } }, ' · ') : null, d.h('span', { class: 'home-row-app' }, d.h('span', { class: 'home-row-name' }, a.name), ...appBadges(a))]),
            more > 0 ? d.h('span', { class: 'home-row-more' }, HOME_TEXT.moreApps(more)) : null,
          ]
        : [scopeTitle(scope)];
    const row = d.h(
      'button',
      { class: 'home-row', attrs: { type: 'button', 'data-scope': scope.scopeId, 'aria-label': `${named}, ${cover.badge}`, ...(first !== undefined ? { 'aria-describedby': whereId } : {}) } },
      d.h('span', { class: 'home-tile', attrs: { 'aria-hidden': 'true' } }, icon(d, 'wallet'), scope.apps.map((a) => appLogo(d, env, a.logoUrl)).find((img) => img !== null) ?? null),
      d.h(
        'span',
        { class: 'home-row-text' },
        d.h('span', { class: 'home-row-title' }, ...title),
        first !== undefined ? d.h('span', { class: 'home-row-sub', attrs: { id: whereId } }, originText(d, first), origins.length > 1 ? HOME_TEXT.moreSites(origins.length - 1) : null) : null,
      ),
      badge(cover.badge, cover.tone),
      icon(d, 'chev-r', 'chev'),
    );
    row.addEventListener('click', (e) => {
      if (isGesture(e)) openWallet(scope.scopeId);
    });
    return d.h('li', {}, row);
  }

  const rows = (scopes: HomeScope[], id?: string): HTMLElement => d.h('ul', { class: 'home-rows', ...(id ? { attrs: { id } } : {}) }, ...scopes.map(scopeRow));

  /** A "Your account" row: one button that opens its view. */
  function accountRow(id: string, ic: 'device' | 'person', title: string, sub: string, open: () => void): HTMLElement {
    const row = d.h(
      'button',
      { class: 'home-row', attrs: { type: 'button', id, 'aria-describedby': `${id}-about` } },
      d.h('span', { class: 'home-tile home-tile-own', attrs: { 'aria-hidden': 'true' } }, icon(d, ic)),
      // Named by its title; its line is the description.
      d.h('span', { class: 'home-row-text' }, d.h('span', { class: 'home-row-title' }, title), d.h('span', { class: 'home-row-sub', attrs: { id: `${id}-about`, 'aria-hidden': 'true' } }, sub)),
      icon(d, 'chev-r', 'chev'),
    );
    row.addEventListener('click', (e) => {
      if (isGesture(e)) open();
    });
    return d.h('li', {}, row);
  }

  /** A group's empty or failed state (the system's empty state): an icon, what is missing, why, and what to do. */
  const stateBox = (id: string, ic: 'wallet' | 'search' | 'warn' | 'info', title: string, text: string, ...more: Child[]): HTMLElement =>
    d.h('div', { class: 'jp-empty home-empty', attrs: { id } }, icon(d, ic), d.h('strong', {}, title), d.h('span', {}, text), ...more);

  /** A list on its way: two placeholder rows (hidden from screen readers), and the words for them when there are some. */
  const loadingRows = (id: string, words: string | null): HTMLElement =>
    d.h(
      'div',
      { class: 'home-loading', attrs: { id } },
      words ? d.h('p', { class: 'muted', attrs: { role: 'status' } }, words) : null,
      d.h('ul', { class: 'home-rows home-rows-loading', attrs: { 'aria-hidden': 'true' } }, ...[0, 1].map(() => d.h('li', {}, d.h('span', { class: 'home-row home-row-skeleton' }, d.h('span', { class: 'home-tile' }), d.h('span', { class: 'home-row-text' }, d.h('span', { class: 'jp-skel home-skeleton-line' }), d.h('span', { class: 'jp-skel home-skeleton-line short' })))))),
    );

  /** The refusal's slot (`#home-notice`) where it belongs on this view; none where the refusal shows elsewhere. */
  const noticeSlot = (at: 'top' | 'others'): HTMLElement | null => (problemAt === at ? d.h('div', { class: 'home-notice', attrs: { id: 'home-notice' } }) : null);

  /** A view's way back to the front page (D893): "Your wallets", a quiet link-like button. */
  const backLink = (): HTMLElement => button(HOME_TEXT.back, goFront, { class: 'home-back', id: 'home-back', kind: 'ghost', sm: true, icon: 'chev-l' });

  function renderContent(): void {
    if (stage !== 'signed_in') return;
    // What has focus in the page, so a redraw doesn't take it away (D893: the search can be typed in while the list
    // loads, and the list's arrival redraws the page; a Copy pressed again after a check, …).
    const doc = win.document;
    const active = doc.activeElement as HTMLElement | null;
    const keep = active && active.id && byId('home-content')?.contains(active) ? active.id : null;
    const caret = active instanceof (doc.defaultView?.HTMLInputElement ?? HTMLInputElement) ? ([active.selectionStart, active.selectionEnd] as const) : null;
    const v = viewing;
    if (v.kind === 'wallet') {
      // A fresher copy of the listing when the page has one (a "Check now"); else the one it was opened with.
      v.scope = findScope(v.scope.scopeId) ?? v.scope;
      fill('home-content', ...appPage(v.scope));
    } else if (v.kind === 'devices') fill('home-content', backLink(), devices.frontView());
    else if (v.kind === 'profile') fill('home-content', backLink(), profile.frontView());
    else fill('home-content', ...frontPage());
    if (keep) {
      const again = byId(keep);
      if (again && doc.activeElement !== again && !again.hasAttribute('disabled') && focusQuiet(again) && caret && again instanceof (doc.defaultView?.HTMLInputElement ?? HTMLInputElement)) {
        try {
          again.setSelectionRange(caret[0], caret[1]);
        } catch {
          // Not every input has a caret.
        }
      }
    }
    renderNotice();
    // The window's title follows the view's heading (D893): "Wallet details – Passport Home".
    const h1 = byId('home-content')?.querySelector('h1') ?? null;
    setTitle(h1 ? homeViewTitle(headingText(h1)) : BRAND.home);
    watchAbove();
    updateChip();
  }

  function frontPage(): Child[] {
    const loading = list === 'loading' || list === 'idle';
    const input = d.h('input', { class: 'jp-input', attrs: { id: 'home-search', type: 'search', maxlength: String(HOME_SEARCH_MAX), autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'home-search-help' } });
    input.value = searchDraft;
    input.addEventListener('input', () => {
      searchDraft = input.value;
    });
    input.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter' && isGesture(e)) track(runSearch());
    });
    const others = listed.filter((s) => s.scopeId !== linked?.scopeId);
    // The first list failed: the group says so, with the refusal and "Try again" together (never a lone button).
    const failed = (): HTMLElement => {
      const box = stateBox(
        'home-list-failed',
        'warn',
        HOME_TEXT.walletsFailedTitle,
        problem?.text ?? HOME_TEXT.walletsFailed,
        problem ? d.h('span', { class: 'code muted' }, supportCode(problem.code)) : null,
        problem?.requestId ? d.h('span', { class: 'code muted' }, supportRequest(problem.requestId)) : null,
        d.h('span', { class: 'actions' }, button(HOME_TEXT.retry, () => track(loadFirst()), { class: 'primary', id: 'home-reload' })),
      );
      box.setAttribute('role', 'alert');
      return box;
    };
    const othersList = (): Child[] => {
      if (loading) return [loadingRows('home-others-loading', null)];
      if (list === 'error') return [d.h('p', { class: 'muted', attrs: { id: 'home-others-failed' } }, HOME_TEXT.othersFailed)];
      if (others.length === 0 && !nextCursor) return [stateBox('home-others-empty', 'info', HOME_TEXT.othersEmptyTitle, HOME_TEXT.othersEmpty)];
      return [
        others.length > 0 ? rows(others, 'home-others-list') : null,
        nextCursor ? d.h('div', { class: 'actions start' }, button(busy === 'more' ? 'Loading…' : 'Show more', () => track(loadMore()), { id: 'home-more', disabled: busy !== null })) : null,
      ];
    };
    return [
      d.h(
        'section',
        { class: 'home-group', attrs: { id: 'home-mine', 'aria-labelledby': 'home-title' } },
        d.h('div', { class: 'home-view-head' }, d.h('h1', { attrs: { id: 'home-title', tabindex: '-1' } }, HOME_TEXT.walletsTitle), d.h('p', { class: 'home-lede' }, HOME_TEXT.walletsLede)),
        list === 'error' ? null : noticeSlot('top'),
        loading
          ? loadingRows('home-loading', HOME_TEXT.walletsLoading)
          : list === 'error'
            ? failed()
            : mine.length > 0
              ? rows(mine, 'home-mine-list')
              : stateBox('home-empty', 'wallet', HOME_TEXT.walletsEmptyTitle, account?.provider === 'passkey' ? HOME_PASSKEY_TEXT.noWallets : HOME_TEXT.walletsEmpty(accountName())),
      ),
      list === 'ready' && linked && !mine.some((s) => s.scopeId === linked?.scopeId)
        ? d.h(
            'section',
            { class: 'home-group', attrs: { id: 'home-linked', 'aria-labelledby': 'home-linked-title' } },
            d.h('h2', { attrs: { id: 'home-linked-title' } }, HOME_TEXT.linkedTitle),
            alert(d, 'info', { class: 'note' }, `The link you opened is for the app below. ${BRAND.company} has no wallet on record for this ${accountName()} in it. Its name and address are the app’s own, not ${BRAND.company}’s.`),
            rows([linked]),
          )
        : null,
      d.h(
        'section',
        { class: 'home-group', attrs: { id: 'home-your-account', 'aria-labelledby': 'home-account-title' } },
        d.h('h2', { attrs: { id: 'home-account-title' } }, HOME_TEXT.accountTitle),
        d.h(
          'ul',
          { class: 'home-rows' },
          accountRow('home-open-devices', 'device', HOME_DEVICES_TITLE, HOME_TEXT.devicesRow, () => openAccount('devices')),
          // A passkey has no name on Home for now (the Tech Lead, 2026-12-11, D1032): no "Your name".
          account?.provider === 'passkey' ? null : accountRow('home-open-profile', 'person', HOME_NAME_TITLE, HOME_TEXT.nameRow, () => openAccount('profile')),
        ),
      ),
      d.h(
        'section',
        { class: 'home-group home-find', attrs: { id: 'home-others', 'aria-labelledby': 'home-others-title' } },
        d.h('div', { class: 'home-view-head' }, d.h('h2', { attrs: { id: 'home-others-title' } }, HOME_TEXT.othersTitle), d.h('p', { class: 'home-lede' }, HOME_TEXT.othersLede)),
        d.h(
          'div',
          { class: 'jp-field home-search-field', attrs: { role: 'search' } },
          d.h('label', { class: 'jp-label', attrs: { for: 'home-search' } }, HOME_TEXT.searchLabel),
          d.h(
            'div',
            { class: 'home-search-row' },
            input,
            button(busy === 'search' ? 'Searching…' : 'Search', () => track(runSearch()), { id: 'home-search-go', disabled: busy !== null, icon: 'search' }),
            search
              ? button(
                  'Clear',
                  () => {
                    search = null;
                    searchDraft = '';
                    problem = null;
                    renderContent();
                  },
                  { id: 'home-search-clear' },
                )
              : null,
          ),
          d.h('p', { class: 'jp-hint', attrs: { id: 'home-search-help' } }, HOME_TEXT.searchHint),
        ),
        noticeSlot('others'),
        ...(search
          ? [
              d.h(
                'div',
                { attrs: { id: 'home-results' } },
                d.h('h3', { attrs: { id: 'home-results-title', tabindex: '-1' } }, 'Results for ', d.h('strong', {}, search.term)),
                search.results.length > 0 ? rows(search.results, 'home-results-list') : stateBox('home-no-results', 'search', HOME_TEXT.noResultsTitle, HOME_TEXT.noResults),
              ),
            ]
          : othersList()),
      ),
    ];
  }

  let copied: string | null = null;
  function copyButton(what: string, value: string, id: string): HTMLButtonElement {
    return button(
      'Copy',
      () => {
        const c = clipboard();
        // A copy that worked is a toast (nothing to do about it); one that didn't stays on the page, under the
        // addresses, because the user has to copy by hand. Its line keeps its space (D888): nothing below it moves.
        const failed = (text: string) => {
          copied = text;
          fill('home-copied', text);
          clearTimeout(copiedTimer);
          copiedTimer = setTimeout(() => {
            copied = null;
            fill('home-copied');
          }, COPIED_MS);
        };
        if (!c) return failed(COPY_FAILED.none(what));
        track(
          c.writeText(value).then(
            () => {
              clearTimeout(copiedTimer);
              copied = null;
              fill('home-copied');
              toasts.show({ tone: 'success', title: `Copied the ${what}.` });
            },
            () => failed(COPY_FAILED.refused(what)),
          ),
        );
      },
      { class: 'home-copy', id, ariaLabel: `Copy the ${what}`, sm: true, icon: 'copy' },
    );
  }

  /**
   * D922: under a listing's apps, how many more use it and the button that shows them (one read of the listing alone);
   * once that read carried as many as one answer can, what the user can do instead. Nothing when every app is shown.
   */
  function moreApps(scope: HomeScope): Child[] {
    const more = scope.appsTotal - scope.apps.length;
    if (more <= 0) return [];
    const capped = scope.apps.length >= HOME_MAX_SCOPE_APPS;
    // Some of the apps not shown are closed or paused: what isn't open, less what is shown that isn't.
    const closedLeft = scope.appsTotal - scope.appsOpen - scope.apps.filter((a) => a.status !== 'active').length;
    return [
      d.h('p', { class: 'home-more-apps', attrs: { id: 'home-more-apps', tabindex: '-1' } }, HOME_TEXT.moreAppsLine(more, scope.mine, closedLeft > 0), capped ? ` ${HOME_TEXT.moreAppsCap(scope.apps.length, more)}` : null),
      capped ? null : d.h('div', { class: 'actions start' }, button(busy === 'apps' ? 'Loading…' : HOME_TEXT.moreAppsButton, () => track(loadAllApps(scope)), { id: 'home-more-apps-button', disabled: busy !== null })),
    ];
  }

  /** One listing's page: its apps, whether Hana can open the wallet, the addresses on record and the Support ID. */
  function appPage(scope: HomeScope): Child[] {
    // The app the page's link named, the user's own included: a link can come from anyone ("open this, press Move this
    // wallet, paste the key here"), so the page never offers to open that wallet in this page load.
    const fromLink = linked?.scopeId === scope.scopeId || linkScope === scope.scopeId;
    // PR 122's review: no "move it … under “Move wallet”" in the line (the tab is right there); plural for a shared wallet.
    const cover = coverageText(scope.coverage, scope.mine, false, scope.apps.length);
    const stellar = STELLAR_ACCOUNT_URL[env.network];
    const nearExplorer = NEAR_ACCOUNT_URL[env.network];
    // D967: an address is shown, in full with Copy and an explorer link, only once the wallet was opened on this page
    // and the address worked out here from its own key. Until then nothing of an address from the list (Journear's
    // records, which a compromised API or D1 could change) is in the page: each chain on record is named, "hidden until
    // you open your wallet", and no text, attribute, label or title carries any of it. Once open, the wallet's own three
    // addresses are shown, whatever the record holds; where the record differs, the page says so and staff were told
    // (home-export.ts).
    const own = opened.get(scope.scopeId) ?? null;
    // The chains this build shows (Solana and Sui only with their switches on, D1099); a record's other chains are left out.
    const addressChains = homeChains(env);
    const onRecord = scope.addresses.filter((a) => addressChains.includes(a.chain));
    // The chains whose address on record differs from the wallet's own, in the fixed order (the warning names them).
    const differing = own === null ? [] : addressChains.filter((c) => onRecord.some((a) => a.chain === c && own.some((o) => o.chain === c && !sameAddress(c, a.address, o.address))));
    const differs = differing.length > 0;
    // A passkey's wallet has no address on record (no directory row): its three chains are hidden until it is opened
    // here, like any wallet's on record (piece 6-6).
    const hiddenChains = own !== null ? [] : account?.provider === 'passkey' && scope.mine && onRecord.length === 0 ? [...addressChains] : [...new Set(onRecord.map((a) => a.chain))];
    const addressRows: HTMLElement[] = (own ?? []).map((a) => {
      const name = ADDRESS_NAME[a.chain];
      return d.h(
        'div',
        { class: 'home-address' },
        d.h('p', { class: 'home-address-label' }, ADDRESS_LABEL[a.chain]),
        d.h('p', { class: 'mono home-address-value', attrs: { id: `home-address-${a.chain}` } }, a.address),
        // Copy at the right of the address (option A's a2); the explorer link on its own line under them.
        d.h('p', { class: 'home-address-actions' }, copyButton(name, a.address, `home-copy-${a.chain}`)),
        // The link is built from a fixed address of Hana's choosing and an address of the chain's own form.
        a.chain === 'stellar' && stellar ? d.h('p', { class: 'home-address-more' }, d.h('a', { class: 'explorer', attrs: { href: `${stellar.url}${encodeURIComponent(a.address)}`, target: '_blank', rel: 'noopener noreferrer' } }, `View on ${stellar.name}`, icon(d, 'ext'))) : null,
        a.chain === 'near' && nearExplorer ? d.h('p', { class: 'home-address-more' }, d.h('a', { class: 'explorer', attrs: { href: `${nearExplorer.url}${encodeURIComponent(a.address)}`, target: '_blank', rel: 'noopener noreferrer' } }, `View on ${nearExplorer.name}`, icon(d, 'ext'))) : null,
        a.chain === 'solana' ? d.h('p', { class: 'home-address-more' }, d.h('a', { class: 'explorer', attrs: { href: `${SOLANA_ACCOUNT_URL.url}${encodeURIComponent(a.address)}${SOLANA_ACCOUNT_URL.query}`, target: '_blank', rel: 'noopener noreferrer' } }, `View on ${SOLANA_ACCOUNT_URL.name}`, icon(d, 'ext'))) : null,
        a.chain === 'sui' ? d.h('p', { class: 'home-address-more' }, d.h('a', { class: 'explorer', attrs: { href: `${SUI_ACCOUNT_URL.url}${encodeURIComponent(a.address)}`, target: '_blank', rel: 'noopener noreferrer' } }, `View on ${SUI_ACCOUNT_URL.name}`, icon(d, 'ext'))) : null,
      );
    });
    for (const chain of hiddenChains) {
      addressRows.push(d.h('div', { class: 'home-address' }, d.h('p', { class: 'home-address-hidden', attrs: { id: `home-address-hidden-${chain}` } }, HOME_TEXT.addressHidden(ADDRESS_LABEL[chain]))));
    }
    // D967: above the hidden chains, why they are hidden and the button that opens the wallet for them; or, where this
    // page can't open it (a link, no way in, or coverage not checked yet), its own line and no button. While the
    // wallet is being opened for its addresses, the opening's screens stand in this place (home-export.ts).
    const off = hiddenChains.length > 0 ? moving.offFor(scope, fromLink) : null;
    const flow = moving.view(scope, fromLink);
    const showing = hiddenChains.length > 0 && moving.purpose === 'addresses';
    const hiddenNote =
      hiddenChains.length === 0
        ? null
        : showing
          ? d.h('div', { class: 'home-addresses-closed', attrs: { id: 'home-addresses-closed' } }, flow)
          : d.h(
              'div',
              { class: 'home-addresses-closed', attrs: { id: 'home-addresses-closed' } },
              // Coverage not read yet: the line points at "Check now", except while the page is reading it (no button then).
              d.h('p', { class: 'muted', attrs: { id: 'home-addresses-closed-line' } }, off === null ? HOME_TEXT.addressesHidden : off === 'unknown' && busy === 'check' ? HOME_SHOW_TEXT.checking : HOME_SHOW_TEXT.off[off]),
              off === null ? d.h('div', { class: 'actions start' }, button(HOME_TEXT.addressesShow, () => showAddresses(), { id: 'home-show-addresses', sm: true, icon: 'wallet' })) : null,
            );
    // D755: NEAR is on record only once the user signed in to this app through an SDK of 0.4.0 or later; say so plainly
    // (until the wallet is opened here: its own NEAR account is shown then).
    if (own === null && hiddenChains.length > 0 && !hiddenChains.includes('near')) {
      addressRows.push(
        d.h(
          'div',
          { class: 'home-address' },
          d.h('p', { class: 'home-address-label' }, ADDRESS_LABEL.near),
          d.h('p', { class: 'muted', attrs: { id: 'home-no-near' } }, 'No NEAR account on record here yet. It appears after you next sign in to this app, if the app uses NEAR.'),
        ),
      );
    }
    // The line a failed copy leaves (D895, PR 122's review: no reserved space any more). D888 kept its space so nothing
    // moved under the move flow's guarded buttons; Copy and those buttons are on different tabs now, and the line sits
    // at the foot of the addresses, where it moves nothing above it.
    const copyLine = { box: d.h('div', { class: 'home-copied-box' }, d.h('p', { class: 'copy-status', attrs: { id: 'home-copied', role: 'status' } }, copied)) };
    // The apps' label: for the user's wallet, the apps that use it (D893); for an app where Journear has no wallet of
    // theirs, as before.
    const appsLabel = scope.mine ? (scope.apps.length > 1 ? HOME_TEXT.walletApps : HOME_TEXT.walletApp) : scope.apps.length > 1 ? 'Apps that share one wallet' : 'App';
    const tab = viewing.kind === 'wallet' ? viewing.tab : 'addresses';
    const panel = (which: HomeWalletTab, ...children: Child[]): HTMLElement => {
      const el = d.h('div', { class: 'home-tabpanel', attrs: { id: `home-panel-${which}`, role: 'tabpanel', 'aria-labelledby': `home-tab-${which}`, tabindex: '0' } }, ...children);
      if (which !== tab) el.setAttribute('hidden', '');
      return el;
    };
    return [
      backLink(),
      d.h(
        'section',
        { class: 'home-app-details', attrs: { 'aria-labelledby': 'home-app-title' } },
        // The heading is Journear's own words, always, and names the view (D893): "Wallet details" for the user's wallet,
        // "App details" for an app where they have none. An app's name is the partner's: it is a labelled value in the
        // box below, never the heading of a page on Journear's origin.
        d.h('h1', { attrs: { id: 'home-app-title', tabindex: '-1' } }, scope.mine ? HOME_TEXT.walletTitle : HOME_TEXT.appTitle),
        noticeSlot('top'),
        // D895: the wallet's head, above its tabs (option A's a2): which apps use it, and whether it needs them. Labels,
        // not headings: the tabs' panels hold the page's sections.
        // The apps in their box, its label inside it (option A's a2).
        d.h(
          'div',
          { class: 'home-card-apps home-app-all', attrs: { 'aria-labelledby': 'home-app-label', role: 'group' } },
          d.h('p', { class: 'home-app-label', attrs: { id: 'home-app-label' } }, appsLabel),
          // Each app with where it runs first ("and N more"), side by side where they fit (PR 122's review: a shorter head).
          ...(scope.apps.length > 0 ? scope.apps.map((a) => appLine(a, 1)) : [d.h('p', { class: 'muted' }, scopeTitle(scope))]),
        ),
        // D922: Journear's words about the apps left out, under the partner's box, never inside it.
        ...moreApps(scope),
        // D925 (D913 question 10): on the person's wallet of a scope several partners' apps share.
        // PR 153's review: only once two or more apps use the wallet ("which of them" means nothing with one).
        scope.mine && scope.sharedScope && scope.appsTotal >= 2 ? d.h('p', { class: 'home-shared-seen', attrs: { id: 'home-shared-seen' } }, HOME_TEXT.sharedSeen) : null,
        // Whether it needs them: the badge on its own line, then the answer; the question is read to a screen reader
        // only (the answer starts "No." or "Yes.").
        d.h('p', { attrs: { id: 'home-coverage' } }, ...coverageParts(d, cover, busy === 'check', badge(cover.badge, cover.tone))),
        scope.coverage === 'unknown' && busy !== 'check' ? d.h('div', { class: 'actions start' }, button('Check now', () => track(checkScope(scope)), { id: 'home-check' })) : null,
      ),
      walletTabs(scope, tab),
      panel(
        'addresses',
        // The addresses and the Support ID: side by side where there is room, one above the other on a phone.
        d.h(
          'div',
          { class: 'home-app-split' },
          d.h(
            'div',
            { class: 'home-app-addresses' },
            d.h('h2', { attrs: { id: 'home-addresses-title', tabindex: '-1' } }, 'Your addresses'),
            addressRows.length > 0
              ? d.h(
                  'div',
                  { class: 'home-addresses' },
                  own !== null && onRecord.length === 0 ? d.h('p', { class: 'muted', attrs: { id: 'home-opened-note' } }, 'From the wallet you opened on this page. Journear had no address on record for you here.') : null,
                  hiddenNote,
                  differs ? alert(d, 'warning', { tag: 'div', class: 'warn home-address-mismatch', attrs: { id: 'home-address-mismatch', role: 'alert' } }, d.h('b', { attrs: { id: 'home-address-mismatch-title' } }, HOME_TEXT.addressesMismatchTitle), d.h('p', { attrs: { id: 'home-address-mismatch-text' } }, HOME_TEXT.addressesMismatch(networkList(differing), scope.sharedScope))) : null,
                  ...addressRows,
                  // The copy line, at the card's foot (its space kept, so nothing anywhere moves when it speaks).
                  copyLine.box,
                )
              : d.h('p', { class: 'muted', attrs: { id: 'home-no-address' } }, scope.mine ? HOME_TEXT.noAddress : `${BRAND.company} has no wallet on record for this ${accountName()} in this app.`),
          ),
          scope.supportId
            ? d.h(
                'div',
                { class: 'home-support' },
                // D925: on a wallet several partners' apps share, this is the person's code for the whole scope, which
                // every app made before the mark and the scope's owner hold; read out to another app's support it would
                // match them, so it is labelled as Journear's own.
                d.h('h2', {}, scope.sharedScope ? HOME_TEXT.supportSharedTitle : HOME_TEXT.supportTitle),
                d.h('p', {}, d.h('span', { class: 'mono', attrs: { id: 'home-support-id' } }, scope.supportId), ' ', copyButton('Support ID', scope.supportId, 'home-copy-support')),
                d.h('p', { class: 'muted', attrs: { id: 'home-support-line' } }, scope.sharedScope ? HOME_TEXT.supportSharedLine : HOME_TEXT.supportLine),
                // With no addresses, the copy line is the Support ID's.
                addressRows.length === 0 ? copyLine.box : null,
              )
            : null,
        ),
      ),
      // Security (D895, D897): who can open this wallet, where it is signed in, then (D901) one card for what its apps
      // get from the person: the email sharing (read with the devices) and the name, each part with its own button.
      panel(
        'security',
        d.h(
          'div',
          { class: 'home-tools', attrs: { id: 'home-app-extras' } },
          signIns.appView(scope),
          devices.appView(scope),
          // A passkey has neither an email nor a name to give an app (D1032): no "What this app gets from you".
          account?.provider === 'passkey'
            ? null
            : d.h(
                'section',
                { class: 'home-gets', attrs: { id: 'home-app-gets', 'aria-labelledby': 'home-app-gets-title' } },
                d.h('h2', { attrs: { id: 'home-app-gets-title' } }, HOME_TEXT.getsTitle(scope.apps.length)),
                d.h('p', { class: 'home-set-summary', attrs: { id: 'home-app-gets-summary' } }, HOME_TEXT.getsLine),
                devices.emailView(scope),
                profile.appView(scope),
              ),
        ),
      ),
      // Moving the wallet out, on a tab of its own (never featured: the last tab). Leaving the tab locks it.
      // D967: the move flow's one section is on "Addresses" while it opens the wallet there for its addresses alone.
      panel('move', d.h('div', { class: 'home-tools' }, showing ? null : flow)),
    ];
  }

  /**
   * The wallet's tabs (D895; WAI-ARIA tabs with manual activation): one tab stop, the arrow keys, Home and End move
   * between the tabs, Enter or Space (a button's click) opens one. Opening is never automatic on an arrow key: opening
   * "Move wallet" is a history entry (D901), and leaving it locks an opened wallet.
   */
  function walletTabs(scope: HomeScope, tab: HomeWalletTab): HTMLElement {
    const icons: Readonly<Record<HomeWalletTab, Parameters<typeof icon>[1]>> = { addresses: 'wallet', security: 'shield', move: 'arrow' };
    const tabs = HOME_WALLET_TABS.map((which) => {
      const el = d.h(
        'button',
        { class: which === 'move' ? 'jp-tab home-tab home-tab-move' : 'jp-tab home-tab', attrs: { type: 'button', role: 'tab', id: `home-tab-${which}`, 'aria-selected': String(which === tab), 'aria-controls': `home-panel-${which}`, tabindex: which === tab ? '0' : '-1' } },
        icon(d, icons[which]),
        HOME_TEXT.tabs[which],
      );
      el.addEventListener('click', (e) => {
        if (isGesture(e)) selectTab(which);
      });
      return el;
    });
    const list = d.h('div', { class: 'jp-tabs home-tabs', attrs: { role: 'tablist', 'aria-label': scope.mine ? HOME_TEXT.tabsWallet : HOME_TEXT.tabsApp } }, ...tabs);
    list.addEventListener('keydown', (e) => {
      const key = (e as KeyboardEvent).key;
      const at = tabs.findIndex((t) => t === win.document.activeElement);
      if (at < 0) return;
      const to = key === 'ArrowRight' ? (at + 1) % tabs.length : key === 'ArrowLeft' ? (at + tabs.length - 1) % tabs.length : key === 'Home' ? 0 : key === 'End' ? tabs.length - 1 : -1;
      if (to < 0) return;
      e.preventDefault();
      tabs.forEach((t, i) => t.setAttribute('tabindex', i === to ? '0' : '-1'));
      focusQuiet(tabs[to] ?? null);
    });
    // Focus leaving the list (PR 122's review): the tab stop goes back to the open tab, so Shift+Tab (or Tab) back into
    // the list lands on it, not on a tab the arrows only passed over.
    list.addEventListener('focusout', (e) => {
      const to = (e as FocusEvent).relatedTarget as Node | null;
      if (to && list.contains(to)) return;
      tabs.forEach((t) => t.setAttribute('tabindex', t.getAttribute('aria-selected') === 'true' ? '0' : '-1'));
    });
    return list;
  }

  // ---- start ----
  async function loadConfig(): Promise<void> {
    stage = 'loading';
    showGate(d.h('section', { class: 'panel home home-gate' }, d.h('h1', { attrs: { id: 'home-title', tabindex: '-1' } }, BRAND.home), d.h('p', { class: 'muted', attrs: { role: 'status' } }, 'Loading…')));
    try {
      config = await api.config();
    } catch (err) {
      renderUnavailable(homeProblem(err));
      return;
    }
    clock.sync(config.serverTimeMs);
    if (config.signer !== env.signer) return renderUnavailable(plain('config_mismatch', 'Passport Home’s settings don’t match this page, so sign-in is off. Try again later.'));
    // D550's open point, settled: with no shared Google client in force, Google sign-in uses the exit client; only with
    // neither, and no email sign-in, is there nothing to offer.
    if (!homeGoogleRoute(config) && !emailOpen() && !passkeyOpen()) return renderUnavailable(plain('no_google_client', 'Passport Home can’t sign you in right now. Try again later.'));
    stage = 'signed_out';
    signInError = null;
    renderSignedOut();
  }

  if (isFramed(win)) {
    stage = 'stopped';
    signInError = plain('config_mismatch', `${BRAND.home} can’t run inside another page.`);
    showGate(d.h('section', { class: 'panel error', attrs: { role: 'alert' } }, d.h('h1', {}, `${BRAND.home} stopped`), d.h('p', {}, signInError.text)));
  } else {
    // Whoever opened this window gets no handle on it from here on.
    try {
      (win as { opener: unknown }).opener = null;
    } catch {
      // A browser that refuses the write still gives the opener nothing: the page takes no message from it.
    }
    win.addEventListener('message', onMessage);
    // D893: Back and Forward between Home's views; the page restores scroll and focus itself.
    win.addEventListener('popstate', onPopState);
    try {
      const h = hist();
      if (h && 'scrollRestoration' in h) h.scrollRestoration = 'manual';
    } catch {
      // Scroll restoration is a convenience.
    }
    win.document.body?.append(toasts.root, chip);
    // A timer can fire late after the device slept: look again whenever the page is shown or focused.
    for (const type of ['focus', 'pageshow', 'visibilitychange']) win.addEventListener(type, () => checkSession());
    track(loadConfig());
  }

  return {
    get stage() {
      return stage;
    },
    get session() {
      return session;
    },
    get renewing() {
      return signingIn && stage === 'signed_in';
    },
    get list() {
      return list;
    },
    get openScope() {
      return viewing.kind === 'wallet' ? viewing.scope.scopeId : null;
    },
    get view() {
      return viewing.kind;
    },
    get tab() {
      return viewing.kind === 'wallet' ? viewing.tab : null;
    },
    get errorCode() {
      return (stage === 'signed_in' ? (problem ?? renewProblem) : signInError)?.code ?? null;
    },
    get childName() {
      return childName;
    },
    get awaitingChild() {
      return pending !== null && !pending.helloAccepted;
    },
    get requests() {
      return requests;
    },
    moving,
    devices,
    profile,
    signIns,
    idle,
  };
}
