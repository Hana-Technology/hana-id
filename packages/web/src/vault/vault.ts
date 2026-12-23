// The vault (docs/batch-b-spec.md "Partner ↔ vault handshake", "Port methods", "Login", "Key persistence",
// "Signing and approval", "Auto-approve policies", "Key export"): a hidden iframe on vaultOrigin that holds the keys.
//
// - It runs only inside a frame and only with the inlined config (boot.ts checks both before constructing it).
// - It accepts exactly one hana:hello: from window.parent, from an origin the app allows (and equal to
//   location.ancestorOrigins[0] where the browser has it), with one MessagePort. It pins that origin and port and drops
//   every later hello and every other window message from the parent.
// - It says `connected` on the port as soon as it takes the hello, before anything that waits on storage or the
//   network, so the SDK can tell a vault that never answered from one that is slow to unlock.
// - After the handshake it unlocks a persisted record (one API call, no chain call), replies `ready`, then fetches
//   GET /v1/app in the background (never on the unlock path).
// - Requests arrive on the port only. Signatures need a guarded Approve in a Hana popup, or a match against an
//   auto-approve policy the user accepted. Key material never crosses postMessage or the BroadcastChannel.
// - The inlined policy is re-checked against GET /v1/app while the vault stays open (every POLICY_REFRESH_MS, and
//   before an auto-sign when the last check is older than POLICY_FRESH_MS): a policy removed or changed since the page
//   loaded no longer auto-signs anything, and the request goes to the approval popup. Raw signing is re-checked the
//   same way before every raw request: once GET /v1/app says 'off', raw requests are refused until a reload.
// - An auto-approve consent exists on the API too (Hana Home): the vault records it before storing it, and auto-signs
//   only with an `'active'` answer for that consent from GET /v1/app younger than POLICY_FRESH_MS (the same read). A
//   consent's id never leaves the vault except to the API.
// - Auto-approve needs a person now and then (D971): the API answers `'idle'`, not `'active'`, once nobody has pressed
//   anything in a Hana window for this sign-in within min(the app's idle limit, AUTO_APPROVE_PERSON_MS); a session
//   with no server share ('none' mode) applies the same limit to this tab's own memory of the last press. Nothing is
//   auto-signed then and nothing ends: the request goes to the approval popup, and an Approve there (a press) brings
//   auto-approve back under the same consent. No request, read or timer counts as a press.
// - The session's share is checked too (Hana Home's "Sign out this device", D680): about once a minute (STATUS_READ_MS)
//   while a session with a share is live in this tab and the tab is shown, every STATUS_IDLE_READ_MS once the tab has
//   seen no activity for STATUS_IDLE_AFTER_MS, at once when a hidden tab is shown again, and at most every
//   STATUS_READ_BACKOFF_MAX_MS after checks that fail. With a policy it is the policy's own GET /v1/app, never a second
//   request; otherwise the light POST /v1/vault/share-status (D690), each the other's fallback. `'revoked'` ends the
//   session; a check never extends one (no touch, no idle-limit activity). An approval-popup signature and a cached
//   identity token need a `'live'` answer younger than SHARE_FRESH_MS (checked first), or, when the API can't answer,
//   one younger than SHARE_GRACE_MS.
// - A pk_test_ app never signs for a mainnet (docs/decisions.md D39): the request is refused before any popup or
//   policy.
// - PRK is zeroed after the in-memory idle limit without a request that uses the key (a signature, an export,
//   revoke-other-devices, an auto-approve consent request), not only at the session's end. That limit is the app's idle
//   limit (`idleTtlMs`) and never more than MEMORY_IDLE_MAX_MS (2 h, D967): the app's own limit may be as long as the
//   session (the default), and the key still leaves an unused tab's memory after 2 hours. Status, address and
//   auto-approve-status reads don't count, so polling them can't keep the key in memory. In 'session' mode the session
//   stays dormant (addresses known, no key; those reads keep answering) and the next request that uses the key unlocks
//   the record again (one signed API call, no sign-in), which works while the server share is alive (its own idle limit
//   is the app's `idleTtlMs`); in 'none' mode it ends. A wake the API didn't answer (no response within
//   UNLOCK_TIMEOUT_MS, a network failure, a 429, a 5xx, or a response that isn't the API's JSON) leaves the session
//   dormant and refuses that request (`api_unavailable`, `share_unconfirmed`). A dormant session ends (`sessionExpired`)
//   when its wake finds the record gone, unreadable, expired or another session's; when the API answers the unlock with
//   anything else than a success (410 expired or revoked, 404, 401, a counter it refuses twice, any other 4xx); when
//   the record can't be opened with the key it sent or the counter can't be written (storage); and at `expiresAtMs`,
//   on a logout and on a `revoked` broadcast for its share.
// - One session per app per device: a login replaces the record and revokes the shares it replaces, a logout ends
//   every tab's session, and a `revoked` broadcast ends only the tabs holding that share.
// - A session ended because the API said its share was revoked (a status read's `'revoked'`, a `410 share_revoked`, a
//   newer login on this device, another tab's `signedOut` broadcast) says so (D695): `disconnectReason {signed_out}`
//   just before its `disconnect`, and the requests it refuses carry `data.reason: 'signed_out'` (code still 4900). A
//   session that ended any other way (logout, expiry, a share expired or unknown, a lost record) says nothing more.
import {
  type AccountMethod,
  type AccountResult,
  type AppConfig,
  type ShareActionBody,
  type ApprovalSubject,
  type OtherApps,
  type WalletChain,
  logoUrlOn,
  type LoginMethod,
  type TokenLoginMethod,
  ErrorCode,
  type Jwk,
  isTestPublishableKey,
  mainnetOfRequest,
  type LoginResult,
  NEVER_AUTO_APPROVED_KINDS,
  isBlindHashRequest,
  type DisconnectReason,
  type PortEventMap,
  type PortEventName,
  type PortRequest,
  type PortResultMap,
  type StatusResult,
  type VaultBroadcast,
  type WalletProofs,
  ApiError,
  sha256,
  walletProofMessage,
  type Bytes,
  badCounterExpected,
  bytesEqual,
  ckdKeyHash,
  createShareId,
  fetchGoogleJwks,
  isSignMethod,
  parsePortRequest,
  parseVaultBroadcast,
  parseWindowMessage,
  signVaultMessage,
  type EarlySignResult,
  unsupportedMethodId,
  SUPPORT_ID_SDK_MIN,
  API_REQUEST_ID_SDK_MIN,
  REJECT_REASON_SDK_MIN,
  EMAIL_SHARING_SDK_MIN,
  NEAR_SDK_MIN,
  SOLANA_SDK_MIN,
  SUI_SDK_MIN,
  APPROVAL_WAIT_SDK_MIN,
  EVM_SPONSOR_SDK_MIN,
  UNCONFIRMED_SDK_MIN,
  QUIET_SIGNIN_SDK_MIN,
  type PortAddresses,
  TEST_APP_NETWORK_RULE,
  mainnetNotAllowedLine,
  decodeNearDelegateAction,
  decodeNearTransaction,
  nearHashString,
  nearKeyString,
  NEAR_DELEGATE_MAX_BLOCKS,
  NEAR_NONCE_PER_BLOCK,
  nearDelegateNonceFloor,
  base64Encode,
  base64UrlEncode,
  apiTakesNear,
  apiTakesSolana,
  apiTakesSui,
  fromHex,
  sdkAtLeast,
  timingGroupIfRoom,
  timingIfRoom,
  toHex,
  vaultPayload,
  walletRecordEvmDigest,
  type FrameSite,
  type ActivityOutcome,
  SUI_TRANSACTION_REFUSALS,
  type SuiSodaxOptions,
  type SodaxSuiWholeCoinAmount,
  approvalContent,
  isWideOwnAddresses,
} from '@hana-id/core';
import { chainAddress, deriveAddresses, suiPublicKey } from '@hana-id/core/derivation';
import { AUTO_APPROVE_PERSON_MS, consentRegisterPayload, consentRevokePayload } from '@hana-id/core/home';
import { type AutoApproveResult, matchAutoApprovePolicy, recordAutoApproveUse } from '@hana-id/core/policy';
import type { HanaEnv } from '../hana-env.ts';
import { frameRuleAllows, frameSiteOf } from './frame.ts';
import { type ConsentProof, VaultApi } from './api.ts';
import { SHARE_LAUNCHER_HELLO_MS, type ConsentSigner, type SheetOutcome, ShareSheet, consentProof } from './email-share.ts';
import { type CachedIdentity, cacheUsable, copyProofs, demoEventBody, makeWalletProofs, mintBody, tokenIatMs } from './identity.ts';
import { nearRecordedIn, nearRefusedIn, reportWallets, signWalletRecords } from './wallet-record.ts';
import { type ActivitySession, ActivityReporter } from './activity.ts';
import { type Arrival, type HeldMessage, Approvals, type ConsentOutcome, type NotApproved, type WindowLabelSet, type WindowOwnAddresses, demoOwnAddresses } from './approvals.ts';
import { earlyMessage } from './early-message.ts';
import { NEAR_CODE_FRESH_MS, PARTNER_LABELS_FRESH_MS, PARTNER_LABELS_WAIT_MS, type VerifiedLabel, agreedCodeHash, nearLabelAccounts, verifyDeliveredLabels, windowLabelTexts } from './partner-labels.ts';
import { autoApproveStatus, consentActive, consentEnd, newConsent, withUsage } from './auto-approve.ts';
import { type Persistence, type PolicyInForce, type RawSign, type VaultConfig, parentAllowed, policyInForce } from './config.ts';
import { REQUEST_NOT_SIGNED, VaultError, apiErrorToVault, consentNotRecorded, disconnected, isConsentNotRecorded, notLoggedIn, toProtocolError, userRejected } from './errors.ts';
import { Launcher, type LauncherHandle, type LauncherView } from './launcher.ts';
import { SigninCard } from './signin-card.ts';
import { COPY_WARNING_NOTICE, CopyWarnings } from './copy-warning.ts';
import { EarlyPage, type EarlyObserver } from './early-signin.ts';
import { type EarlyWriteDeps, EarlyWriter } from './early-write.ts';
import type { EarlyPagePort } from './early-addresses.ts';
import { earlyCloseOn, earlySwitches, lateMatchOn, oneWalletOn } from './early-wire.ts';
import { EARLY_LOGIN_STAGES, type LoginContext, type LoginMode, type LoginRequest, type LoginStage, type LoginSuccess, PendingLink, PendingLogin, type PopupWatch, type RootPins, isOwnLoginPath, pathOwner, serverDetail } from './login.ts';
import { isPasskeyLoginPath, passkeyRemovalOf, passkeyWalletsOpen, readPasskeyAccount, sdkTakesPasskey } from './passkey.ts';
import { type IssuerApi, issuerApi } from './issuer.ts';
import type { GoogleEmailFlow } from '../auth/google.ts';
import { NearView } from './near.ts';
import type { WalletProof } from '@hana-id/core/identity';
import { type SuiViews, checkSodaxSolanaUpgrade, checkSolanaNetwork, checkSuiNetwork, readSuiWholeCoin, recheckSolanaMainnet, solanaTestSendWired, suiTestSendWired } from './chain-network.ts';
import { SolanaView } from './solana.ts';
import { SuiView } from './sui.ts';
import { SuiGrpcView } from './sui-grpc.ts';
import { type KeptStore, OTHER_APPS_WAIT_MS, keepOtherApps, readKeptOtherApps, readServedOtherApps } from './other-apps.ts';
import { isLoopbackHost } from '../client/urls.ts';
import {
  type ConsentV1,
  DERIVATION_VERSION,
  RECORD_VERSION,
  type RecordStore,
  earlyMismatchKey,
  isEarlyMismatchMark,
  REMOVED_KEY_PREFIXES,
  type RecordV1,
  openConsent,
  NEAR_RECORD_CONFLICT_DEFER_MS,
  NEAR_RECORD_DEFER_MS,
  nearRecordedKey,
  openPrk,
  parseNearRecorded,
  parseRecord,
  parseRootPin,
  recordKey,
  isMemberLinkUsed,
  memberLinkKey,
  rootPinKey,
  sameSession,
  sameStoredSession,
  sealConsent,
  sealPrk,
} from './record.ts';
import { type MemberWord, parseMemberWord } from './standing.ts';
import { type Channel, Clock, type Locks, type Timers, type WindowMessageEvent, type WindowRef, randomHex128, realTimers, sleep } from './runtime.ts';
import {
  MAINNET_DEMO_REFUSALS,
  type SignRequest,
  type SigningAddresses,
  type SolanaSodaxSigning,
  type SubjectRules,
  approvalSubject,
  demoRefusal,
  demoRefusalFlash,
  requestSodaxData,
  signRequest,
  solanaSodaxDeposit,
  solanaSodaxRules,
  suiSodaxOptions,
  suiSodaxRules,
} from './signing.ts';
import {
  SPONSOR_PREPARE_TIMEOUT_MS,
  SPONSOR_SEND_TIMEOUT_MS,
  SPONSOR_TEXT,
  type SponsorChain,
  SponsorFlights,
  type SponsoredRequest,
  approvedSubject,
  parsePrepareAnswer,
  parseSendAnswer,
  precheckAnswer,
  readAccount,
  sendBody,
  signSponsored,
  sponsorApiError,
  sponsorChains,
  sponsorPreflight,
  sponsorSubject,
  sponsoredApproval,
  wireCalls,
  withSessionProof,
} from './evm-sponsor.ts';
import { type MainnetDemoPriceBook, REVIEWED_SODAX_LISTING, assessMainnetDemo, fixedMainnetDemoPrices, keepLiveMainnetDemoPrices, mainnetDemoConfig, mainnetDemoPricesForSdk, mainnetDemoSonicOn, mainnetDemoState, parseMainnetDemoPrices, sodaxOwnAddresses } from '@hana-id/core/mainnet-demo';

/** performance.now where there is one (browsers, workers), else Date.now. */
/** The card's marks (signin-card.ts CARD_MARKS) and the sign-in's, on the frame's own User Timing, as the early part's marks. */
const defaultEarlyMark = (name: string): void => {
  try {
    globalThis.performance?.mark?.(name);
  } catch {
    // No User Timing API: no mark.
  }
};
const defaultPerfNow = (): number => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

/**
 * The /v1/vault/unlock phases (apps/api vault/endpoints.ts `lap`) behind each unlockServer* detail. The share's own
 * rate limit is asked alongside the gate's, inside `limits` (D78).
 */
const UNLOCK_SERVER_GROUPS = { Gate: ['app', 'limits'], Share: ['share'], Advance: ['advance'] } as const;

/** Consecutive stages from `start` (pk_test_ timings): `mark(name)` adds the time since the previous mark to `name`. */
class Laps {
  readonly timings: Record<string, number> = {};
  /** Breakdowns of a stage (not added to the total). */
  readonly detail: Record<string, number> = {};
  private last: number;

  constructor(
    private readonly now: () => number,
    start: number,
  ) {
    this.last = start;
  }

  mark(name: string): void {
    const t = this.now();
    this.timings[name] = (this.timings[name] ?? 0) + Math.max(0, t - this.last);
    this.last = t;
  }

  has(name: string): boolean {
    return name in this.timings;
  }

  /** The time of the last mark. */
  get at(): number {
    return this.last;
  }
}

/** The vault's surroundings (boot.ts wires the browser's). */
export interface VaultHost {
  /** window.parent. */
  readonly parent: unknown;
  /** location.ancestorOrigins[0] where the browser provides it (Chromium, WebKit), else undefined. */
  ancestorOrigin(): string | undefined;
  /**
   * Every entry of location.ancestorOrigins (parent first) where the browser provides it, else undefined (Firefox:
   * nested framing is then refused by the CSP `frame-ancestors` alone).
   */
  ancestorOrigins?(): readonly string[] | undefined;
  /**
   * D934: whether the parent is the top-level page (`window.parent === window.top`, readable across origins in every
   * browser; true when it can't be read). Absent: true (a host that can't tell is treated as top-level).
   */
  parentIsTop?(): boolean;
  /** Subscribes to the vault window's `message` events. */
  onMessage(listener: (e: WindowMessageEvent) => void): void;
  /** window.open from the vault's browsing context (inside a launcher click). */
  open(url: string, name: string, features: string): WindowRef | null;
  /** This document's navigation timing (ms since its navigation start), when the browser has it. */
  navigationTiming?(): NavigationMarks | null;
  /**
   * document.visibilityState (an iframe's follows its tab: 'hidden' while the tab is in the background or minimised).
   * Without it the vault counts itself as shown.
   */
  visibility?(): 'visible' | 'hidden';
  /** Subscribes to the vault document's `visibilitychange` events. */
  onVisibilityChange?(listener: () => void): void;
  /** Subscribes to the vault window's `pageshow` events of a page restored from the back/forward cache (`persisted`). */
  onPageRestore?(listener: () => void): void;
  /**
   * Subscribes to the vault window's `pagehide` events, with `persisted` (into the back/forward cache, so it may come
   * back) (D982 piece 4a: a sign-in's early part reports before the page really goes away).
   */
  onPageHide?(listener: (e: { persisted: boolean }) => void): void;
}

/** What the vault reads from its own PerformanceNavigationTiming: all on the vault document's clock. */
export interface NavigationMarks {
  responseEnd: number;
  /** 0 until the load event has run. */
  loadEventEnd: number;
}

/** entry.ts's mark on the vault document's clock (performance.now): when the bundle started running. */
export interface BootMarks {
  scriptStart: number;
}

export interface VaultOptions {
  env: HanaEnv;
  config: VaultConfig;
  host: VaultHost;
  /** Opens the record store; throwing means storage is unavailable ('none' and `storage_unavailable`). */
  openStore(): Promise<RecordStore>;
  locks: Locks;
  channel(name: string): Channel | null;
  launcherView: LauncherView;
  fetch?: typeof fetch;
  timers?: Timers;
  deviceNow?: () => number;
  /** Monotonic ms for pk_test_ timings; defaults to performance.now. */
  perfNow?: () => number;
  /** boot.ts's marks, for the unlock timings' `vault*` stages (pk_test_ apps). */
  boot?: BootMarks;
  /** Google's key for a kid; defaults to fetching and caching Google's JWKS. */
  jwks?: (kid: string) => Promise<Jwk | null>;
  /** The split login fallback (until the ship gate decides). Default 'combined'. */
  loginFlow?: 'combined' | 'split';
  /** How the popup asks Google for the email scope; default auth/google.ts GOOGLE_EMAIL_FLOW (tests run every flow). */
  googleEmailFlow?: GoogleEmailFlow;
  /** D347: the watch on the login popup's window (vault/login.ts POPUP_WATCH by default; tests shorten it). */
  popupWatch?: Partial<PopupWatch>;
  /** The coarse label a new share names this device by in Hana Home (device-label.ts; boot.ts reads the User-Agent), or none. */
  deviceLabel?: string | null;
  /** D912: the vault origin's localStorage, where the last answer about the other apps is kept (other-apps.ts); none: not kept. */
  keptStore?: KeptStore | null;
  /** D982 piece 4a: instant sign-in's display hooks (piece 4b), for a sign-in whose GET /v1/app says `earlyAddresses: true`. */
  earlyObserver?: EarlyObserver;
  /** D982 piece 4a: the early check's performance marks (default `performance.mark`; tests record them). */
  earlyMark?: (name: string) => void;
  /** D982 piece 4a: handed each piece of the early part's background work as it starts (tests: an idle barrier). */
  earlyTrack?: (work: Promise<unknown>) => void;
}

interface Share {
  shareId: Uint8Array;
  /** The last counter this tab knows (the record's is authoritative while it is this session's). */
  counter: number;
  /** Server-corrected time the share was made by a fresh login in this tab, or null (unlocked from a record). */
  createdAt: number | null;
  /** The share's absolute end as the API last said it (create or unlock), when known: bounds a consent's end. */
  absExpiresAtMs?: number | null;
  /**
   * When the API last said this share is live (its create, an unlock, a touch, or GET /v1/app's `share: 'live'`; the
   * read's send time), server-corrected and on perfNow; unset when it never did. The pre-signature check ages it.
   */
  liveAt?: number;
  livePerf?: number;
}

/** A session key and its share, as a consent call signs for them (a null share is 'none' mode). */
interface ConsentHolder {
  keyPair: CryptoKeyPair;
  sessionPk: Uint8Array;
  share: Share | null;
}

/**
 * A session's addresses: Stellar and EVM (the record's, the wallet proofs' and the wallet record's), and NEAR's
 * implicit account id (D720), derived from PRK at login and unlock, never stored (D725): the record keeps exactly the
 * two addresses older vault bundles read.
 */
interface SessionAddresses {
  stellar: string;
  evm: string;
  near: string;
  /**
   * The Solana address (Solana phase 1): derived from PRK at login and unlock, never stored, and only in a build with
   * the manifest's `solana` switch on (absent otherwise).
   */
  solana?: string;
  /**
   * The Sui address (Sui phase 1): derived from PRK at login and unlock, never stored, and only in a build with the
   * manifest's `sui` switch on (absent otherwise).
   */
  sui?: string;
  /**
   * The Sui account's public key (base64), with `sui` and never without it: derived from PRK beside the address,
   * never stored. Not an address: never a signing address (signingAddresses leaves it out).
   */
  suiPublicKey?: string;
}

interface Session {
  prk: Bytes;
  addresses: SessionAddresses;
  expiresAtMs: number;
  path: string;
  sessionPk: Uint8Array;
  keyPair: CryptoKeyPair;
  /** 'session' while the share and record are (being) made; 'none' in 'none' mode, or once making them failed. */
  persistence: Persistence;
  share: Share | null;
  /**
   * 'session' mode: the share and record being made in the background after the login was reported (D79), until they
   * are written or the attempt gave up; null otherwise. Share- and record-bound steps wait for it (`persisted`).
   */
  persist: PersistJob | null;
  /**
   * 'none' mode: the consent lives here. 'session' mode: the record holds it (sealed under PRK); this is the last one
   * this tab read or wrote, kept so hana_autoApproveStatus can answer while the session is dormant.
   */
  consent: ConsentV1 | null;
  /** The tail of this session's consent work when it has no record or lock to serialise it (`withConsent`). */
  consentQueue?: Promise<unknown>;
  /**
   * The identity token's proofs of `addresses` for this session key and app (vault/identity.ts), made at login or at
   * the unlock of a format-1 record; null only if making them failed (the session then gets no identity token).
   */
  walletProofs: WalletProofs | null;
  /** The digest of this session's EVM wallet record (D317), once made: never signed as a raw EVM request. */
  recordDigest?: Uint8Array;
  /**
   * The user's Support ID as the API sent it with this session (batch C15, `HANA-XXXX-XXXX`), kept in the record so a
   * reload still has it; null when the API sent none or the record predates it. Never derived here (D346).
   */
  supportId: string | null;
  /**
   * D1045: the sign-in that opened this session is not the path's own identity but an active member of its account
   * (a backup: a Google or email sign-in of a wallet made with a passkey, or a linked sign-in of any wallet). Kept in
   * the record (`viaMember`). Read only by `startExport`, for a passkey's wallet.
   */
  viaMember: boolean;
  /**
   * Passkey linking piece 4: the passkey that opened this session (its credential id, base64url), in memory only, for
   * the device's sheet when `hana.linkAccount()` asks that passkey to confirm a backup. Absent after a reload or
   * when another sign-in opened the session: the window then asks without a list, and the vault's check decides.
   */
  passkeyCredentialId?: string;
  /**
   * D438: the issuer's sealed address of the identity that signed in, for this session (the vault can't open it; the
   * API puts it in identity tokens once the user shared it, D411), or null.
   */
  sealedEmail: string | null;
  /** D411: the session's consent state as the API last said it (a mint's emailStatus, a state read, a decision), or null. */
  emailState: 'granted' | 'declined' | 'not_asked' | null;
  /**
   * When this tab last sent a touch (TOUCH_EVERY_MS). After an unlock it is "never": an unlock is not a person's
   * press (D971), so the first approval after one is told to the API.
   */
  lastTouchAt: number;
  /** A touch on its way: the API learns of a person's press only when it lands (D971, `confirmConsent`). */
  touching?: Promise<void> | null;
  /**
   * When the API last answered a touch of this session (perfNow). Display only: read by `pausedLine`, so a request
   * still waiting in the queue after an Approve was reported doesn't say auto-approve is paused. Nothing signs by it.
   */
  touchLandedPerf?: number;
  /**
   * D971: a person's press in this tab that the API has not been told of yet (its touch is held back by
   * TOUCH_EVERY_MS, or failed), or null. Set only by a press (`maybeTouch`); `retried`: its one retry is used.
   */
  unreported?: { at: number; perf: number; retried: boolean } | null;
  /** The timer of the delayed touch that reports `unreported`. Armed only for a press: nothing re-arms it by itself. */
  touchTimer?: unknown;
  /**
   * D1064: consents whose register timed out and which no revoke has stopped yet, with the timer of the next try (null
   * while one is out). At the session's end the timers are cleared and each gets one last revoke.
   */
  consentRevokes?: Map<string, { who: ConsentHolder; timer: unknown }>;
  /**
   * D971: when a person last pressed something in Journear's own window in this tab for this session (the sign-in, an
   * approval, an Allow), on both clocks; null after an unlock, which proves nobody. Written only at those three
   * presses: no request from the page, no read, no timer and no auto-signature moves it. Read only by `personHere`,
   * for a session with no server share (`'none'` mode, where the API stores no time to ask): auto-approve's person
   * check is then this tab's own memory. A session with a share never reads it: there the API's answer decides.
   */
  personSeen: { at: number; perf: number } | null;
  /** Server-corrected time of the partner page's last request for this session (the in-memory idle limit). */
  lastActivityAt: number;
  expiryTimer: unknown;
  idleTimer: unknown;
  /** Set when the session ended because its share was revoked (D695): its refused requests say `signed_out`. */
  signedOut?: true;
  /** D982 piece 4c: the full sign-in's record write (early-write.ts); never on a session an unlock opened. */
  earlyWriter?: EarlyWriter | null;
  /**
   * D995 (sign-in step 4): this session's sign-in went ahead without waiting for google-match and the match hadn't
   * answered when the key arrived: settles (never rejects) once its sealed address is attached or it gave up (within
   * login.ts RECORD_TIMEOUT_MS of the sign-in), then null. The readers of the session's address wait for it (the
   * identity token mint, the email-sharing sheet), as they would have had it at once after an awaited match.
   */
  emailArriving?: Promise<void> | null;
}

/** The background persist of one login (D79). */
interface PersistJob {
  /**
   * Set when the session ends (logout, a newer login, expiry, idle, a revocation) before the job settled: it writes no
   * record, takes back one it wrote, and revokes a share it made.
   */
  cancelled: boolean;
  /** Settles (never rejects) once the share and record are written, or the job gave up or was cancelled. */
  done: Promise<void>;
}

/** Why a background persist gave up (logged as a code only). */
class PersistFailure extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/**
 * A local env for the NEAR provider rule: a `local*` name AND a loopback vault origin. A name alone could be given to a
 * deployed env; a loopback vault origin can't serve anyone else's users.
 */
export const nearLocalEnv = (env: Pick<HanaEnv, 'name' | 'vaultOrigin'>): boolean => {
  if (!env.name.startsWith('local')) return false;
  try {
    return isLoopbackHost(new URL(env.vaultOrigin).hostname);
  } catch {
    return false;
  }
};

/** A test app's NEAR delegate action must expire within this many blocks of testnet's height (D726; core's rule). */
export { NEAR_DELEGATE_MAX_BLOCKS } from '@hana-id/core';

/**
 * D941: the pauses between the final reads of a test app's delegate key while a new key settles (it shows at
 * optimistic finality, or on one provider, but not yet at final on every provider: an account created a moment ago),
 * at most 8 re-reads. Short at first: the usual gap is a second or two, and the approval window opened in the click
 * closes itself if no request reaches it within 8 s (auth/approve-page.ts ADOPT_TIMEOUT_MS). Only reads are repeated:
 * nothing has been signed or sent yet.
 */
export const NEAR_KEY_SETTLE_PAUSES_MS: readonly number[] = [300, 500, 700, 1_000, 1_500, 2_000, 2_000, 2_000];
/** D941: the wait ends this long after it starts (the vault's monotonic clock), pauses and reads together. */
export const NEAR_KEY_SETTLE_MS = 10_000;
/** D941: each read during the wait gets at most this long (and never past the wait's end). */
export const NEAR_KEY_SETTLE_READ_MS = 3_000;
/** D941: a pause that would run into the deadline is shortened to leave this long for its read (else none is made). */
export const NEAR_KEY_SETTLE_LAST_READ_MS = 500;
/** D941: a read with less time than this left is not made (the wait ends). */
export const NEAR_KEY_SETTLE_MIN_READ_MS = 100;

/** A failed POST /v1/vault/shares is tried once more after this long (D79). */
export const PERSIST_RETRY_MS = 1_000;
/**
 * How long one `POST /v1/vault/shares` may take before the vault gives that try up (D79). A try that stalls counts as
 * a failed one: one more try, then the persist gives up, so everything that waits for the share (`persisted`: a
 * sponsored action, the identity token, email sharing, a consent, a revoke) always gets an end.
 */
export const PERSIST_SHARE_TIMEOUT_MS = 10_000;
/** A partner's `hana_account` calls within this long of a read share it (W-L4). */
export const ACCOUNT_CACHE_MS = 5_000;

/** A 'session'-mode session whose PRK was zeroed for idleness: the record can unlock it again (same share only). */
interface Dormant {
  addresses: SessionAddresses;
  expiresAtMs: number;
  sessionPk: Uint8Array;
  shareId: Uint8Array;
  /** The derivation path (`hana.account()` reads its account while dormant). */
  path: string;
  /** The consent this tab last read or wrote (not secret: policy id, end time, counters), for hana_autoApproveStatus. */
  consent: ConsentV1 | null;
  /**
   * The session key (non-extractable, as in the record) and the wallet proofs: an identity token needs the session key
   * but no PRK, so it can be refreshed while the session is dormant.
   */
  keyPair: CryptoKeyPair;
  walletProofs: WalletProofs | null;
  /** The session's Support ID (Session.supportId), so hana_status keeps it while dormant. */
  supportId: string | null;
  /** Session.sealedEmail and Session.emailState (D411): identity tokens and the sheet need no PRK. */
  sealedEmail: string | null;
  emailState: 'granted' | 'declined' | 'not_asked' | null;
  /** Ends it at expiresAtMs, as a live session's expiry timer would. */
  expiryTimer: unknown;
  /** When the API last said its share is live (Share.liveAt, carried over), for a cached identity token's check (D692). */
  liveAt?: number;
  livePerf?: number;
}

/** A session whose share the API is asked about (D680, D692): the live one with its share, or the dormant one. */
type ShareHolder = { kind: 'live'; s: Session; share: Share } | { kind: 'dormant'; d: Dormant };

/**
 * Whether an API refusal says the share was revoked (D695): `410 share_revoked`, or `410 session_ended` with reason
 * `share_revoked`. A share that expired, or one the API doesn't know, is not: those say nothing about a sign-out.
 */
function shareRevokedRefusal(e: unknown): boolean {
  return e instanceof ApiError && e.status === 410 && (e.code === 'share_revoked' || (e.code === 'session_ended' && e.details.reason === 'share_revoked'));
}

/** What an unlock for a wake reports back: whether the API gave no answer (so the dormant session must stay). */
interface UnlockAttempt {
  unanswered: boolean;
}

/**
 * An unlock call the API didn't answer: the network failed or the call timed out (UNLOCK_TIMEOUT_MS), the API is down
 * (5xx), it rate-limited the call (429), or what came back isn't the API's JSON (`non_json_response`: a captive
 * portal's, a proxy's or a challenge page's HTML, whatever its status). Anything else it said (the share expired,
 * revoked or unknown, a bad signature or counter) is an answer. Only for an error thrown by the call itself.
 */
function unlockUnanswered(e: unknown): boolean {
  return !(e instanceof ApiError) || e.status === 429 || e.status >= 500 || e.code === 'non_json_response';
}

/** The refusal of a request whose dormant session couldn't be unlocked for want of an answer (D967). */
function wakeUnanswered(): VaultError {
  return new VaultError('api_unavailable', 'Could not confirm with Journear that this device is still signed in', { reason: 'share_unconfirmed' });
}

/**
 * The 4900 a request of session `s` gets once `s` has ended: with `data.reason: 'signed_out'` when it ended because its
 * share was revoked (D695), so the page can tell a sign-out from a lost vault. wagmi, viem and ethers see the same 4900.
 */
/** D1064: a consent register given up after CONSENT_REGISTER_TIMEOUT_MS; `late` is true if the call succeeded after all. */
class ConsentRegisterTimeout extends Error {
  constructor(readonly late: Promise<boolean>) {
    super('timeout');
  }
}

/** M6g: a Solana deposit that can't be shown in this window (no wide form or details): the words already used for Sui's. */
const solanaReload = (): VaultError => new VaultError(ErrorCode.unauthorized, SUI_TRANSACTION_REFUSALS.sui_reload, { reason: 'solana_reload', chain: 'solana' });

/**
 * D1156: an approval that ended without an Approve, as the partner's 4001: `data.reason` says why (core
 * USER_REJECTED_REASONS); an Approve whose digest didn't match (`unmatched`) fits none of them and goes without one.
 */
function notApproved(outcome: NotApproved | 'reload', chain?: string): VaultError {
  // M5f: never shown (an older window, without the wide form a Sui deposit needs): a refusal, not the user's 4001.
  // M6g: a Solana deposit the same way (a window that didn't say it takes its details), in the same words.
  if (outcome === 'reload') return chain === 'solana' ? solanaReload() : new VaultError(ErrorCode.unauthorized, SUI_TRANSACTION_REFUSALS.sui_reload, { reason: 'sui_reload', chain: 'sui' });
  return outcome === 'unmatched' ? userRejected() : userRejected(undefined, outcome);
}

function sessionEnded(s: Session | null | undefined, message?: string): VaultError {
  if (s?.signedOut) return new VaultError(ErrorCode.disconnected, message ?? 'This session was signed out', { reason: 'signed_out' satisfies DisconnectReason });
  return disconnected(message);
}

/** The session an identity token is minted for (vault.identityTarget). */
interface IdentityTarget {
  sessionPk: Uint8Array;
  keyPair: CryptoKeyPair;
  proofs: WalletProofs | null;
  live: Session | null;
  dormant: Dormant | null;
  hasShare: boolean;
}

/**
 * D1045: whether `identity`, whose sign-in opened a session on `path`, is a member of that wallet's account rather
 * than the path's own identity (the path is `{scope}#{provider}#{sub}#{key_index}` of the account's root). A path of
 * another form names no identity: false.
 */
function openedByMember(path: string, identity: { provider: string; sub: string }): boolean {
  const owner = pathOwner(path);
  return owner !== null && (owner.provider !== identity.provider || owner.sub !== identity.sub);
}

interface ExportJob {
  chain: 'stellar' | 'evm' | 'near' | 'solana' | 'sui';
  address: string;
  /** A wallet a passkey opened (D1041): the passkey identity's `sub`, which the export window's proof must be of. */
  passkeySub: string | null;
  window: WindowRef | null;
  contextSent: boolean;
  intent: LauncherHandle | null;
  timer: unknown;
  poll: unknown;
  resolve(): void;
  reject(e: VaultError): void;
}

/** A consent's `503 session_not_visible` is tried this many more times, waiting its `Retry-After`. */
export const CONSENT_NOT_VISIBLE_RETRIES = 3;
/** The bounds of that wait, whatever `Retry-After` says. */
export const CONSENT_RETRY_MIN_MS = 1_000;
export const CONSENT_RETRY_MAX_MS = 5_000;
/**
 * D1064: the vault stops waiting for one consent register call after this long, so an API that never answers can't
 * hold the consent screen's Allow, or the per-app lock, for ever. Its outcome is then unknown: the consent is revoked,
 * never stored, and the window says "Not allowed". The call itself is left to finish (not aborted), so a success that
 * comes after all is seen, and revoked again.
 */
export const CONSENT_REGISTER_TIMEOUT_MS = 15_000;
/**
 * D1064: each revoke sent for such a consent is given up after this long. It holds the per-app lock while it is out,
 * so it is short: signing in every tab waits for that lock.
 */
export const CONSENT_REVOKE_TIMEOUT_MS = 6_000;
/**
 * D1064: a revoke for such a consent that failed, or found nothing to stop (a register the API is still finishing), is
 * sent again after each of these waits in turn, until one stops it; the lock is not held while it waits.
 */
export const CONSENT_REVOKE_RETRY_MS: readonly number[] = Object.freeze([30_000, 60_000, 120_000]);
/** After a register fails, a covered request doesn't offer the consent screen again for this long. */
export const CONSENT_ASK_AGAIN_MS = 60_000;
/** A touch slides the server idle limit at most this often, and only after an approved signature. */
export const TOUCH_EVERY_MS = 10 * 60_000;
/** D971: a touch the API didn't answer is sent once more, this long after (and the next press sends one at once). */
export const TOUCH_RETRY_MS = 30_000;
/**
 * D971: a touch is given up after this long (as an unlock is, UNLOCK_TIMEOUT_MS), so one the API never answers can't
 * hold the per-app lock, or a covered request waiting to hear of the press (`confirmConsent`), for ever. It then
 * counts as not answered: retried once.
 */
export const TOUCH_TIMEOUT_MS = 15_000;
/**
 * The longest PRK stays in a tab's memory without a request that uses the key, whatever the app's idle limit (D967):
 * the in-memory idle limit is min(the app's `idleTtlMs`, this). An app's idle limit may be as long as its session (the
 * default since D967: 23 h 50 min); the server share then lives that long unused, and a tab left open drops the key
 * after 2 hours all the same and goes dormant ('session' mode: the next request that uses the key unlocks it again
 * with one API call) or ends ('none' mode, or no share yet). An app with a shorter idle limit keeps its own.
 */
export const MEMORY_IDLE_MAX_MS = 2 * 60 * 60_000;
/** revoke-all needs a share made by a fresh login this recently (R12). */
export const FRESH_LOGIN_MS = 5 * 60_000;
/** An export must start (launcher click) within this long; the export window counts as running up to EXPORT_MAX_MS. */
export const EXPORT_START_MS = 5 * 60_000;
export const EXPORT_MAX_MS = 15 * 60_000;
/** "Signed by Journear Passport under {label}" shows this long. */
export const AUTO_APPROVED_FLASH_MS = 3_000;
/** How long the launcher says why the mainnet demo refused a request (D428). */
export const DEMO_REFUSAL_FLASH_MS = 6_000;
/**
 * The background GET /v1/app: this often while logged in with a policy in force (keeps hana_autoApproveStatus current,
 * hidden or shown), and while a session with a share is live in a shown tab (its share's status: a sign-out from Hana
 * Home ends the tab within about a minute). One timer and one read for both; a read made meanwhile for anything else
 * counts, so the timer then waits out the rest of the interval instead of reading again.
 */
export const STATUS_READ_MS = 60_000;
/** The policy's background read (the same timer). */
export const POLICY_REFRESH_MS = STATUS_READ_MS;
/** After background reads that fail, the interval doubles up to this (60 s, 2, 4, 8 min); an answer resets it. */
export const STATUS_READ_BACKOFF_MAX_MS = 8 * 60_000;
/** The background timer never waits less than this when it re-arms without a read (another read did its job). */
export const STATUS_READ_MIN_MS = 10_000;
/** An approval-popup signature needs a `'live'` answer for the session's share this recent, else it re-reads first. */
export const SHARE_FRESH_MS = 60_000;
/**
 * When that re-read can't get an answer (the API or its D1 down, the device offline), the signature still completes
 * if the share was last said to be live this recently, and is refused (`api_unavailable`, `share_unconfirmed`) after.
 */
export const SHARE_GRACE_MS = 3 * 60_000;
/** A check that got no answer is reused this long: sign requests in a row during an outage make one read, not one each. */
export const SHARE_NO_ANSWER_REUSE_MS = 5_000;
/** A tab with no activity (`noteStatusActivity`) for this long is idle: its background read slows to STATUS_IDLE_READ_MS. */
export const STATUS_IDLE_AFTER_MS = 5 * 60_000;
export const STATUS_IDLE_READ_MS = 5 * 60_000;
/**
 * GET /v1/app and POST /v1/vault/share-status are given up (aborted) after this long, so a fetch that never settles
 * can't hold the one check in flight, and with it every later check and the background timer, for good.
 */
export const STATUS_READ_TIMEOUT_MS = 15_000;
/**
 * POST /v1/vault/unlock is given up (aborted) after this long, on a page load and on a wake alike (D967): it runs under
 * the per-app lock, so a connection that stalls must not hold that lock, and a wake with it, for good. A call given
 * up counts as no answer: a wake keeps its dormant session, a page load starts logged out with its record kept. If the
 * API did take the call, the next unlock's counter is one behind and its one retry with the API's `expected` fixes it.
 */
export const UNLOCK_TIMEOUT_MS = 15_000;
/**
 * D1019: the key (then the record's key) of the sign-out mark in the vault origin's localStorage. Set, in the same task
 * the logout arrives in, before the stored session's delete is even asked for: a page that goes away while that delete
 * waits on the browser's storage leaves the mark, and the next vault that starts finishes the sign-out before it
 * unlocks anything. The value says nothing ("1").
 */
export const SIGNED_OUT_KEY_PREFIX = 'hana.signed-out.';
/** D949: how long a logout's detached server revoke may take (both attempts) before it is given up. */
export const LOGOUT_REVOKE_TIMEOUT_MS = 15_000;
/** After the API showed it lacks POST /v1/vault/share-status, the light read is tried again this much later. */
export const SHARE_STATUS_REPROBE_MS = 30 * 60_000;
/** The pre-signature re-read is waited for this long at most; a slower one counts as no answer (the grace applies). */
export const SHARE_WAIT_MS = 8_000;
/**
 * An auto-sign needs the policy confirmed by GET /v1/app this recently, else it re-reads it first (or, if that fails,
 * asks). This bounds how long a removed policy can still auto-sign in an open tab; a burst of requests within it shares
 * one read, so GET /v1/app stays far below its per-IP limit.
 */
export const POLICY_FRESH_MS = 10_000;
/** Instant sign-in: the least time between two re-reads of the app's `earlyAddresses` (a failed read is off until then). */
export const EARLY_REREAD_MS = 2_000;
/**
 * Instant sign-in: when a sign-in's answer (a Google token or a passkey's answer) reaches the vault, the app's
 * `earlyAddresses` is read again at once unless the answer in hand stays fresh (POLICY_FRESH_MS) for at least this
 * long more: the early addresses are released about 2 s after the answer, so the read is done, and still fresh, by then.
 */
export const EARLY_PRIME_LEFT_MS = 5_000;
/** While the mainnet demo is on: how often GET /v1/app is re-read so the page sees live prices as they change. */
export const DEMO_PRICE_REFRESH_MS = 5 * 60_000;
/** The same while only the fixed table could be had: a live price may be available shortly. */
export const DEMO_PRICE_RETRY_MS = 60_000;
const SEEN_IDS_MAX = 4096;
const JWKS_REFETCH_MS = 60_000;
/** D979: how long a token check waits for the JWKS fetch begun while the user was at Google before fetching itself. */
export const EARLY_JWKS_WAIT_MS = 2_500;
export const LOGIN_FEATURES = 'popup,width=480,height=640';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class Vault {
  private readonly env: HanaEnv;
  private readonly config: VaultConfig;
  private readonly host: VaultHost;
  private readonly timers: Timers;
  private readonly deviceNow: () => number;
  private readonly perfNow: () => number;
  /** When the constructor finished (perfNow): the end of the `vaultConfig` stage. */
  private readonly constructedAt: number;
  /** When the hello was taken (perfNow): the start of the unlock stages after the handshake. */
  private helloAt = 0;
  private readonly clock: Clock;
  /** The inlined policy while GET /v1/app still serves it; null once removed or changed (until a reload). */
  private policy: PolicyInForce | null;
  /** Server-corrected time of the last GET /v1/app (or page render) that confirmed `policy`. */
  private policyCheckedAt: number;
  /** The same moment on perfNow: `policyFresh` ages the check on both. */
  private policyCheckedPerf: number;
  private policyCheck: Promise<void> | null = null;
  /** The background read's timer (`armStatusRead`), or null. */
  private statusTimer: unknown = null;
  /**
   * The background read's reference point: the send time of the latest GET /v1/app that answered (any caller's), or
   * of the timer's latest read that failed, whichever is later; the page render counts as the first answer.
   */
  private statusMark: { at: number; perf: number };
  /** The timer's reads that failed in a row (the backoff); an answer to any read resets it. */
  private statusFailures = 0;
  /** Whether the armed timer was armed at the idle interval (activity then re-arms it at the minute). */
  private statusTimerIdle = false;
  /** The page's or the user's last activity this vault saw (`noteStatusActivity`), server-corrected and on perfNow. */
  private statusActive: { at: number; perf: number };
  /**
   * The share check in flight (one at a time per share: `key` is the live session's Share or the Dormant), and when the
   * last one got no answer (SHARE_NO_ANSWER_REUSE_MS).
   */
  private shareCheck: { key: object; p: Promise<boolean> } | null = null;
  private shareNoAnswer: { at: number; perf: number } | null = null;
  /** When the API last showed it has no POST /v1/vault/share-status (an API older than it, D693): GET /v1/app only. */
  private shareStatusSkipped: { at: number; perf: number } | null = null;
  /** The raw-signing setting in force: the inlined one until GET /v1/app says 'off' (then 'off' until a reload). */
  private rawSign: RawSign;
  /** Server-corrected time of the last GET /v1/app (or page render) that confirmed `rawSign`. */
  private rawSignCheckedAt: number;
  /**
   * The mainnet demo (D428): whether the last GET /v1/app said `mainnetDemo: true`, and when (server-corrected). Read
   * only for a mainnet request of a test app in a dev testnet build; unknown until then.
   */
  private mainnetDemo = false;
  private mainnetDemoCheckedAt = Number.NEGATIVE_INFINITY;
  /** The send order (appReadSeq) of the GET /v1/app read whose staff switch `mainnetDemo` holds; -Infinity before any. */
  private mainnetDemoSent = Number.NEGATIVE_INFINITY;
  /** GET /v1/app reads, numbered as sent: strictly increasing, so two reads in one millisecond still have an order. */
  private appReadSeq = 0;
  /** The prices a demo request is valued with (D436): the latest API answer the vault accepted, else the fixed table. */
  private mainnetDemoPrices: MainnetDemoPriceBook = fixedMainnetDemoPrices();
  /** The prices the SDK was last told about (JSON), so an unchanged book isn't re-sent. */
  private announcedDemoPrices: string | null = null;
  /** While the demo is on: re-reads GET /v1/app so the page sees prices as they change. */
  private demoPriceTimer: unknown = null;
  private readonly testApp: boolean;
  private readonly launcher: Launcher;
  private readonly lockName: string;
  private readonly recordId: string;
  private readonly bundleCkdKeyHash: Uint8Array;

  private parentOrigin: string | null = null;
  /** D934 (P11): where the parent sits, as checked at the hello (frame.ts); undefined while top-level or before it. */
  private frame: FrameSite | undefined;
  /**
   * Whether the SDK on the port takes `supportId` in hana_status, hana_login and `ready` (its hello's `sdk` is
   * SUPPORT_ID_SDK_MIN or later): an older SDK's validators refuse a key they don't know, so it gets the old shapes.
   */
  private sdkTakesSupportId = false;
  /**
   * Whether the SDK on the port takes `data.requestId` in a port error (D405; its hello's `sdk` is
   * API_REQUEST_ID_SDK_MIN or later): an older SDK gets exactly the error shapes it was built against.
   */
  private sdkTakesRequestId = false;
  /** D1156: whether the SDK on the port takes a 4001's `data.reason` (REJECT_REASON_SDK_MIN or later). */
  private sdkTakesRejectReason = false;
  /** D411: whether the SDK on the port knows `emailSharingChanged` (EMAIL_SHARING_SDK_MIN or later). */
  private sdkTakesEmailSharing = false;
  /**
   * D725: whether the SDK on the port takes `near` in its addresses (NEAR_SDK_MIN or later). SDKs 0.3.x check the
   * address object's exact keys and would drop a hana_status, hana_login, `ready` or `accountsChanged` that had it.
   */
  private sdkTakesNear = false;
  /** Solana phase 1: whether the SDK on the port takes `solana` in its addresses (SOLANA_SDK_MIN or later). */
  private sdkTakesSolana = false;
  /** Sui phase 1: whether the SDK on the port takes `sui` in its addresses (SUI_SDK_MIN or later). */
  private sdkTakesSui = false;
  /** D855: whether the SDK on the port takes `sponsoredChains` in a status (EVM_SPONSOR_SDK_MIN or later). */
  private sdkTakesSponsor = false;
  /**
   * Quiet sign-in (D1009): whether the SDK on the port joins a repeat sign-in call and makes a signing call wait
   * (QUIET_SIGNIN_SDK_MIN or later): its card shows nothing while the wallet loads. Only the card reads it.
   */
  private sdkQuietSignin = false;
  /** Instant sign-in: whether the SDK on the port knows the unconfirmed-address events (UNCONFIRMED_SDK_MIN or later). */
  private sdkTakesUnconfirmed = false;
  /** Quiet sign-in (D1009): whether the SDK on the port knows `approvalWaiting` (APPROVAL_WAIT_SDK_MIN or later). */
  private sdkTakesWait = false;
  /**
   * Piece 6 (D1028): the SDK version the page's hello named. A passkey is offered (login.ts, passkey.ts
   * `passkeyOffered`), its progress stage sent and a passkey wallet's saved session reopened only for PASSKEY_SDK_MIN or
   * later; null before a hello.
   */
  private sdkVersion: string | null = null;
  /** Quiet sign-in (D1009): the sign-ins whose `chain` step began (the SDK counts them as loading from that event). */
  private readonly loadingLogins = new WeakSet<PendingLogin>();
  /** Quiet sign-in (D1009): the sign-in an approval window is waiting for (approvals.ts `waiting`), else null. */
  private windowWaitsFor: PendingLogin | null = null;
  /** Piece 6-4: a signing call of the page waited for the current sign-in's wallet (reset when a sign-in starts). */
  private signingWaitedOnSignin = false;
  /** Piece 6-4 (D1038): the contract takes a sign-up's backup, as read on both providers; kept once true. */
  private signupLinkRead: Promise<boolean> | null = null;

  /**
   * Piece 6-4 (D1038): whether the contract takes the backup chosen at sign-up (`signup_link`). There is no mark of its
   * own: the v7 mark is read (`get_config` lists a positive `retire_delay_ms`), on each of the env's two providers,
   * both required; `signup_link` ships in every build with that mark (pinned by the contract's test
   * `the_v7_mark_the_window_gates_on_comes_with_signup_link`). One provider, a failure or a disagreement: false (no
   * offer). A true answer is kept for the vault's life (a contract is never downgraded); a false one is read again.
   */
  private signupLinkOn(): Promise<boolean> {
    if (this.signupLinkRead) return this.signupLinkRead;
    const views = this.near?.independent() ?? null;
    if (!views) return Promise.resolve(false);
    const marked = (raw: unknown): boolean => {
      const ms = typeof raw === 'object' && raw !== null ? (raw as { retire_delay_ms?: unknown }).retire_delay_ms : undefined;
      return typeof ms === 'number' && Number.isSafeInteger(ms) && ms > 0;
    };
    const read = Promise.all([views.primary('get_config', {}), views.second('get_config', {})]).then(
      ([a, b]) => marked(a) && marked(b),
      () => false,
    );
    this.signupLinkRead = read;
    void read.then((on) => {
      if (!on && this.signupLinkRead === read) this.signupLinkRead = null;
    });
    return read;
  }
  /** Instant sign-in: the page asked for unconfirmed addresses on this port (`hana_unconfirmedAddresses`, read-only). */
  private unconfirmedAsked = false;
  /**
   * Instant sign-in: the app's `earlyAddresses` as the newest-sent GET /v1/app said it (`on`: only `true` counts), with
   * when that read was sent on both clocks (`at` server-corrected, `sent` perfNow) and its send order (`seq`). Answers
   * apply in the order their reads were sent (by `seq`, never by clock), so an older `true` never overwrites a newer
   * `false`. Off until a read says otherwise; the page render doesn't count.
   */
  private earlyRead: { on: boolean; at: number; sent: number; seq: number } | null = null;
  /** When the last re-read for it was started (perfNow): a page that keeps asking can't make reads back to back. */
  private earlyReadTried = Number.NEGATIVE_INFINITY;
  /**
   * Instant sign-in: the read `primeEarlyAddresses` started when a sign-in's answer reached the vault, while it runs.
   * Like the sign-in's own re-read (`reReadForSignin`) it is a read of its own: while it runs it is never the saved
   * answer (`appConfig()` doesn't wait on it); its answer updates the vault's state as every read does.
   */
  private earlyPrimeRead: Promise<AppConfig> | null = null;
  /** The EVM chains this build sponsors (HanaEnv.evmSponsor, checked: evm-sponsor.ts sponsorChains). */
  private readonly sponsorChains: readonly SponsorChain[];
  /** One sponsored action in flight per account (D855). */
  private readonly sponsorFlights: SponsorFlights;
  /** D411: the email sharing sheet in progress (one at a time: an `at_login` sign-in's, or requestEmailSharing's). */
  private shareSheet: ShareSheet | null = null;
  private port: MessagePort | null = null;
  private api: VaultApi | null = null;
  private near: NearView | null = null;
  /** Solana phase 1: the devnet providers' reader, only in a build with the `solana` switch on (else null). */
  private solana: SolanaView | null = null;
  /**
   * M2d (D1166): Solana mainnet's two providers' reader (one in the staff demo, D1173), only in a demo build (a test
   * app in a dev testnet env) whose env has `solanaMainnet` (no manifest has it); else null, and nothing is ever
   * fetched from a mainnet provider. No request reaches it in M2: the port takes only devnet.
   */
  private solanaMainnet: SolanaView | null = null;
  /** The manifest's `solanaMainnet` was refused by the view at start-up (a demo build): fail closed, chain-network.ts. */
  private solanaMainnetRefused = false;
  /** Sui phase 1: the testnet providers' reader, only in a build with the `sui` switch on (else null). */
  private sui: SuiView | null = null;
  /**
   * M2e (D1166): Sui mainnet's two gRPC-web providers' reader, only in a demo build (a test app in a dev testnet env)
   * whose env has `sui` and `suiMainnet` (no manifest has it); else null, and nothing is ever fetched from a mainnet
   * provider. Since M3e a Sui mainnet request reaches it only under the staff mainnet demo's rule (suiMainnetRules).
   */
  private suiMainnet: SuiGrpcView | null = null;
  /** As solanaMainnetRefused, for `suiMainnet`. */
  private suiMainnetRefused = false;
  private approvals: Approvals | null = null;
  /** D1144: the approval counter (activity.ts), made with the API at the handshake. */
  private activity: ActivityReporter | null = null;
  private channel: Channel | null = null;
  private store: RecordStore | null = null;
  private storageBroken = false;
  private started: Promise<void> | null = null;
  private session: Session | null = null;
  private dormant: Dormant | null = null;
  private waking: Promise<void> | null = null;
  /** When a wake last got no answer from the API (monotonic), or null: the next attempt waits SHARE_NO_ANSWER_REUSE_MS. */
  private wakeUnansweredPerf: number | null = null;
  /**
   * D949: moves on at every logout on this device (this tab's `logout()`, another tab's `logout` broadcast). An unlock
   * (reload or dormant wake) that began before one never becomes the session: its key material is zeroed instead.
   */
  private logoutEpoch = 0;
  private pending: PendingLogin | null = null;
  /** `hana.linkAccount` in its popup (build plan batch 8b); one at a time, never beside a login. */
  private pendingLink: PendingLink | null = null;
  /** Failed links whose window still shows why (no longer running; a sign-out or a new sign-in still ends their wait). */
  private readonly leavingLinks = new Set<PendingLink>();
  /** The email issuer's google-match (an env with an email issuer). */
  private issuer: IssuerApi | null = null;
  /** The sign-in methods last reported for the session's wallet (`linkChanged` reports the differences). */
  private methodsSeen: { path: string; methods: AccountMethod[] } | null = null;
  /** The provider the last login linked (already reported), skipped by the first snapshot. */
  private freshLink: LoginMethod | null = null;
  /** `hana_account`'s last answer for a path, reused for ACCOUNT_CACHE_MS (W-L4), and the read in flight. */
  private accountCache: { path: string; atMs: number; result: AccountResult } | null = null;
  /** The newest `get_account` read; `keep: false` once a `links` change came while it ran (not joined, not cached). */
  private accountRead: { path: string; read: Promise<AccountResult>; keep: boolean } | null = null;
  /** Root pins (D263) of this frame's logins, in front of the stored ones (the only ones when nothing is stored). */
  private readonly memoryPins = new Map<string, string>();
  /** D1043: the words remembered beside those pins (null: forgotten in this frame, whatever the store says; a word here is used only when there is no store). */
  private readonly memoryWords = new Map<string, MemberWord | null | { used: string }>();
  /**
   * D982 piece 4a: this page's instant sign-in state (no early check again after a mismatch, until a reload) and this
   * browser's mismatch marks, in this app's record store (none: this page's memory only).
   */
  private readonly earlyPage: EarlyPage;
  /** D997's copy warnings a vault from before quiet sign-in piece 3 left owed, read for one release (copy-warning.ts). */
  private readonly copyWarnings: CopyWarnings;
  private continueIntent: LauncherHandle | null = null;
  /** D990, D1009: each sign-in's card in the partner's page (it may show once its window has left); the newest sign-in's only. */
  private readonly signinCards = new WeakMap<PendingLogin, SigninCard>();
  private signinCard: SigninCard | null = null;
  /** D1009 decision 6: when each sign-in's window left, on perfNow (pk_test_ timings: `loading`). */
  private readonly windowLeftAt = new WeakMap<PendingLogin, number>();
  private exportJob: ExportJob | null = null;
  private appConfigPromise: Promise<AppConfig> | null = null;
  /** The newest-sent GET /v1/app answer that settled: its promise, and when it was sent (D990's re-read, `newPending`). */
  private appSettled: { p: Promise<AppConfig>; at: number; sent: number; seq: number } | null = null;
  /** D990: the early close as the newest-sent GET /v1/app answer says it (`earlyCloseOn`); null before any answer. */
  private earlyCloseRead: { on: boolean; seq: number } | null = null;
  /** D995: sign-in step 4's switch as the newest-sent GET /v1/app answer says it (`lateMatchOn`); null before any answer. */
  private lateMatchRead: { on: boolean; seq: number } | null = null;
  /** The check before a new wallet as the newest-sent GET /v1/app answer says it (`oneWalletOn`); null before any answer. */
  private oneWalletRead: { on: boolean; seq: number } | null = null;
  /** D990: the one re-read a sign-in's start may run (`reReadForSignin`), while it runs; never the saved answer. */
  private signinReRead: Promise<AppConfig> | null = null;
  /**
   * Batch C11: the app's logo from the latest GET /v1/app, when it is this app's on the build's files origin (core
   * logoUrlOn), for the approval and export windows; null until an answer, or without a logo.
   */
  private logoUrl: string | null = null;
  /**
   * D896: the partner labels of the latest GET /v1/app answer, as the vault checked them (verifyDeliveredLabels), with
   * when that read was sent (server-corrected `at`, and `sent` on perfNow) and its send order (`seq`); null until an
   * answer. Used only while that read is younger than PARTNER_LABELS_FRESH_MS on both clocks (`labelsForWindow`).
   */
  private labels: { docs: VerifiedLabel[]; at: number; sent: number; seq: number } | null = null;
  /**
   * D912: the other apps that use this wallet, from the latest GET /v1/app answer that had them (other-apps.ts), with
   * that read's send order (`seq`); null until one did. An answer without them (a failed read) keeps what is known.
   */
  private otherApps: { apps: OtherApps; seq: number } | null = null;
  /**
   * D900: what the vault last read of a labelled NEAR contract's code, by account: the hash both providers agreed on, or
   * null (couldn't check), with when that read was sent (as `labels`). Used only while younger than NEAR_CODE_FRESH_MS.
   */
  private readonly nearCode = new Map<string, { codeHash: string | null; at: number; sent: number }>();
  /** D900: the code reads in flight, by account (one at a time per account). */
  private readonly nearCodeReads = new Map<string, Promise<void>>();
  /** Each GET /v1/app answer's round trip on this clock (pk_test_ login timings: `appRtt`). */
  private readonly appRtts = new WeakMap<AppConfig, number>();
  private declinedPolicyId: string | null = null;
  /**
   * The latest answer about a consent (GET /v1/app, or the register that recorded it), asked at server-corrected `at`
   * and at `sent` on perfNow; `seq`, a GET /v1/app read's send order (none for a register), settles two reads sent in
   * the same tick.
   */
  private consentRead: { id: string; status: 'active' | 'idle' | 'revoked' | 'unknown'; at: number; sent: number; seq?: number } | null = null;
  /** The consent id the GET /v1/app last sent asked about, or null. */
  private consentAsked: string | null = null;
  /** When a register last failed (server-corrected), so a covered request doesn't re-offer the consent screen at once. */
  private consentRegisterFailedAt = Number.NEGATIVE_INFINITY;
  private readonly seenIds = new Set<string>();
  /** The early layout: each request in progress as the approvals know it (approvals.ts arrive). */
  private readonly arrivals = new WeakMap<PortRequest, Arrival>();
  /** The message handed over under each sign-in (hana_signEarly): one at most, taken once. */
  private readonly earlyMessages = new WeakMap<PendingLogin, HeldMessage>();
  /** Google's keys as last fetched; `early` when the fetch was started before a token needed it (D979). */
  private jwksCache: { keys: Jwk[]; at: number; early: boolean } | null = null;
  /** D979: the fetch a login started as it headed to Google, while it runs (never rejects). */
  private jwksEarly: Promise<void> | null = null;
  /** The session's current identity token (this tab's mint or another tab's, over the channel), or null. */
  private identity: CachedIdentity | null = null;
  private readonly identityLockName: string;

  constructor(private readonly o: VaultOptions) {
    this.env = o.env;
    this.config = o.config;
    this.host = o.host;
    this.timers = o.timers ?? realTimers;
    this.earlyPage = new EarlyPage(
      {
        has: async (k) => {
          const store = this.store;
          return store ? isEarlyMismatchMark(await store.get(earlyMismatchKey(this.env.signer, this.config.appId, k))) : false;
        },
        add: async (k) => {
          await this.store?.put(earlyMismatchKey(this.env.signer, this.config.appId, k), { v: 1, t: 'early-mismatch' });
        },
      },
      // Real time, as readPin: what it races is real I/O.
      realTimers,
    );
    this.deviceNow = o.deviceNow ?? (() => Date.now());
    this.perfNow = o.perfNow ?? defaultPerfNow;
    this.clock = new Clock(o.config.serverTimeMs, this.deviceNow);
    this.policy = policyInForce(o.config.settings);
    this.policyCheckedAt = o.config.serverTimeMs;
    this.policyCheckedPerf = this.perfNow();
    this.statusMark = { at: o.config.serverTimeMs, perf: this.policyCheckedPerf };
    this.statusActive = { ...this.statusMark };
    this.rawSign = o.config.settings.rawSign;
    this.rawSignCheckedAt = o.config.serverTimeMs;
    // The page's own render counts as a reading (as for rawSign); GET /v1/app re-confirms it before any mainnet request.
    this.mainnetDemo = o.config.settings.mainnetDemo === true;
    this.mainnetDemoCheckedAt = o.config.serverTimeMs;
    this.testApp = isTestPublishableKey(o.config.publishableKey);
    this.sponsorChains = sponsorChains(o.env);
    this.sponsorFlights = new SponsorFlights(o.locks);
    this.launcher = new Launcher(
      o.launcherView,
      (ui) => {
        // Whether it can be clicked goes first, in its own event: `ui` keeps exactly the fields every SDK reads.
        if (ui.launcher === 'show') this.emit('launcherKind', { clickable: ui.clickable });
        this.emit('ui', { launcher: ui.launcher, label: ui.label });
      },
      this.timers,
    );
    this.lockName = `hana-vault-unlock:${o.config.appId}`;
    // Tabs of the app mint one at a time: the second finds the first's token (shared over the channel).
    this.identityLockName = `hana-identity:${o.config.appId}`;
    this.recordId = recordKey(o.env.signer, o.config.appId, o.config.scopeId, 0);
    this.bundleCkdKeyHash = ckdKeyHash(o.env.ckdNetworkKey);
    this.copyWarnings = new CopyWarnings({
      store: () => this.store,
      locks: o.locks,
      signer: o.env.signer,
      appId: o.config.appId,
      scopeId: o.config.scopeId,
      now: () => this.clock.now(),
      ...(o.earlyTrack ? { track: o.earlyTrack } : {}),
    });
    o.host.onMessage((e) => this.onWindowMessage(e));
    o.host.onVisibilityChange?.(() => this.onVisibilityChange());
    // A back/forward-cache restore: its timers were frozen, so it is checked as a tab shown again (D681).
    o.host.onPageRestore?.(() => this.onVisibilityChange());
    // D982 piece 4a: the page really going away (not into the back/forward cache, from which it may come back) ends a
    // sign-in's early part (its discard report, keepalive), never the sign-in.
    o.host.onPageHide?.((e) => {
      if (!e.persisted) this.pending?.pageHidden();
      // D1144: the approval counts waiting go now (keepalive), whether or not the page comes back.
      this.activityHidden();
    });
    // D912: the last answer naming other apps this vault origin kept (never a count of 0; any read replaces it: `seq` -∞).
    const kept = readKeptOtherApps(o.keptStore, o.config.appId, this.clock.now());
    if (kept) this.otherApps = { apps: kept.apps, seq: Number.NEGATIVE_INFINITY };
    this.constructedAt = this.perfNow();
  }

  /** The server-corrected time (tests). */
  now(): number {
    return this.clock.now();
  }

  // ---- handshake ----

  private onWindowMessage(e: WindowMessageEvent): void {
    if (this.parentOrigin === null) {
      this.tryHello(e);
      return;
    }
    // After the handshake the parent talks only on its port.
    if (e.source === this.host.parent) return;
    const t = isObj(e.data) ? e.data.t : undefined;
    // A Hana window's message (a popup someone is using) is activity for the background read's pace (D694), from the
    // auth origin only; it is checked again, and may well be dropped, by the handler below.
    if (e.origin === this.env.authOrigin && typeof t === 'string' && t.startsWith('hana:')) this.noteStatusActivity();
    if (t === 'hana:auth-hello') {
      const task = this.pending ?? this.pendingLink;
      if (task && parseWindowMessage(e.data, ['hana:auth-hello'])) task.acceptHello(e);
      return;
    }
    if (t === 'hana:auth-progress') {
      const m = this.pending || this.pendingLink ? parseWindowMessage(e.data, ['hana:auth-progress']) : null;
      if (m && this.pending) this.pending.acceptProgress(e, m.stage);
      // A link task's popup: the close watch's signals only (D347).
      else if (m && this.pendingLink) this.pendingLink.acceptPopupSignal(e, m.stage);
      return;
    }
    if (t === 'hana:export-hello') {
      if (parseWindowMessage(e.data, ['hana:export-hello'])) this.onExportHello(e);
      return;
    }
    if (t === 'hana:email-share-hello' || t === 'hana:email-share-answer') {
      this.shareSheet?.handleMessage(e);
      return;
    }
    this.approvals?.handleMessage(e);
  }

  /** D934: the host's answer, top-level when it has none or it throws (the stricter reading for a frame-only parent). */
  private parentIsTop(): boolean {
    try {
      return this.host.parentIsTop?.() ?? true;
    } catch {
      return true;
    }
  }

  private tryHello(e: WindowMessageEvent): void {
    const hello = parseWindowMessage(e.data, ['hana:hello']);
    if (!hello) return;
    if (e.source !== this.host.parent || e.ports.length !== 1) return;
    if (!parentAllowed(this.config, e.origin, this.env.devEnv)) return;
    const ancestor = this.host.ancestorOrigin();
    if (ancestor !== undefined && ancestor !== e.origin) return;
    // Every ancestor, not only the parent, must be an origin the app allows (sweep VAUL-6): an allowed page framed by
    // another site is refused here too, on top of the CSP's frame-ancestors (which checks every ancestor as well).
    const ancestors = this.host.ancestorOrigins?.();
    if (ancestors !== undefined && !ancestors.every((o) => parentAllowed(this.config, o, this.env.devEnv))) return;
    // D934 (P12): a web address the app may use only inside a frame is never the top-level page; the same silence
    // as every other refusal here (nothing tells the page which rule refused it, or which addresses the app has).
    const facts = { parentOrigin: e.origin, parentIsTop: this.parentIsTop(), ancestors };
    if (!frameRuleAllows(this.config, facts)) return;
    // D934 (P11): where the page sits, for the windows.
    this.frame = frameSiteOf(facts);
    const port = e.ports[0]!;
    this.helloAt = this.perfNow();
    this.parentOrigin = e.origin;
    this.sdkTakesSupportId = sdkAtLeast(hello.sdk, SUPPORT_ID_SDK_MIN);
    this.sdkTakesRequestId = sdkAtLeast(hello.sdk, API_REQUEST_ID_SDK_MIN);
    this.sdkTakesRejectReason = sdkAtLeast(hello.sdk, REJECT_REASON_SDK_MIN);
    this.sdkTakesEmailSharing = sdkAtLeast(hello.sdk, EMAIL_SHARING_SDK_MIN);
    this.sdkTakesNear = sdkAtLeast(hello.sdk, NEAR_SDK_MIN);
    this.sdkTakesSolana = sdkAtLeast(hello.sdk, SOLANA_SDK_MIN);
    this.sdkTakesSui = sdkAtLeast(hello.sdk, SUI_SDK_MIN);
    this.sdkTakesSponsor = sdkAtLeast(hello.sdk, EVM_SPONSOR_SDK_MIN);
    this.sdkTakesUnconfirmed = sdkAtLeast(hello.sdk, UNCONFIRMED_SDK_MIN);
    this.sdkQuietSignin = sdkAtLeast(hello.sdk, QUIET_SIGNIN_SDK_MIN);
    this.sdkTakesWait = sdkAtLeast(hello.sdk, APPROVAL_WAIT_SDK_MIN);
    this.sdkVersion = typeof hello.sdk === 'string' ? hello.sdk : null;
    this.port = port;
    const fetchFn = this.o.fetch;
    this.api = new VaultApi({
      apiUrl: this.env.apiUrl,
      publishableKey: this.config.publishableKey,
      parentOrigin: e.origin,
      ...(fetchFn ? { fetch: fetchFn } : {}),
      onServerTime: (t) => this.clock.refresh(t),
    });
    this.near = new NearView({ rpc: this.env.rpc, rpcFallback: this.env.rpcFallback, rpcFallbackSpares: this.env.rpcFallbackSpares }, this.env.signer, this.env.relayer, fetchFn);
    const sol = this.env.solana;
    this.solana = sol ? new SolanaView([sol.rpc, ...(sol.rpcFallback !== undefined ? [sol.rpcFallback] : [])], fetchFn) : null;
    const solMainnet = this.env.solanaMainnet;
    this.solanaMainnet = null;
    if (sol && solMainnet && this.demoBuild) {
      // A pair the view refuses (D1166: two https hosts) leaves mainnet off, not the vault: a mainnet request then gets
      // 4200, still fail closed. D1173: the staff demo may name one provider (PublicNode); the view takes one only when
      // told this is a demo build, the gate this branch already stands behind. Its freshness proof (M2g) reads the
      // vault's server-corrected clock, so a device clock set wrong doesn't make every "no" stale.
      try {
        this.solanaMainnet = new SolanaView([solMainnet.rpc, ...(solMainnet.rpcFallback !== undefined ? [solMainnet.rpcFallback] : [])], fetchFn, undefined, { network: 'mainnet', demoBuild: this.demoBuild, now: () => this.clock.now() });
      } catch (e) {
        // Fail closed (PR 558 review): the manifest asked for the test-send check, so devnet requests are refused
        // (`solana_mainnet_check_unavailable`) rather than let through unchecked.
        this.solanaMainnetRefused = true;
        console.warn(`[Journear Passport vault] Solana mainnet is off: its providers were refused (${e instanceof Error ? e.message : 'unknown'}). Solana devnet requests are refused until they are fixed.`);
      }
    }
    const sui = this.env.sui;
    this.sui = sui ? new SuiView([sui.graphql, ...(sui.graphqlFallback !== undefined ? [sui.graphqlFallback] : [])], fetchFn) : null;
    const suiMainnet = this.env.suiMainnet;
    this.suiMainnet = null;
    if (sui && suiMainnet && this.demoBuild) {
      // A pair the view refuses (D1166: two https origins on two hosts) leaves mainnet off, not the vault: the Sui
      // mainnet rule is never set then, so a mainnet request is refused (M3e), still fail closed.
      try {
        this.suiMainnet = new SuiGrpcView([suiMainnet.grpc, suiMainnet.grpcFallback], fetchFn, undefined, { network: 'mainnet' });
      } catch (e) {
        // Fail closed, as Solana's: testnet requests with a coin are refused (`sui_mainnet_check_unavailable`).
        this.suiMainnetRefused = true;
        console.warn(`[Journear Passport vault] Sui mainnet is off: its providers were refused (${e instanceof Error ? e.message : 'unknown'}). Sui testnet and mainnet requests are refused until they are fixed.`);
      }
    }
    this.issuer = this.env.emailIssuerUrl ? issuerApi(this.env.emailIssuerUrl, fetchFn) : null;
    const api = this.api;
    this.activity = new ActivityReporter({
      signer: this.env.signer,
      appId: this.config.appId,
      timers: this.timers,
      now: () => this.clock.now(),
      session: () => this.activitySession(),
      send: (body, o) => api.activity(body, o),
    });
    this.approvals = new Approvals({
      authOrigin: this.env.authOrigin,
      parentWindow: this.host.parent,
      appName: this.config.appName,
      logoUrl: () => this.logoUrl,
      supportId: () => this.supportId(),
      emailShared: () => (this.live()?.emailState ?? this.liveDormant()?.emailState) === 'granted',
      onEmailRevoke: () => this.revokeEmailSharing(),
      parentOrigin: e.origin,
      ...(this.frame ? { frame: this.frame } : {}),
      open: (url, name, features) => this.host.open(url, name, features),
      launcher: this.launcher,
      timers: this.timers,
      now: this.deviceNow,
      testApp: this.testApp,
      mainnetDemo: () => this.demoBuild && this.mainnetDemo,
      mainnetDemoSonic: () => this.demoBuild && this.mainnetDemo && this.demoSonic,
      onStop: () => void this.revokeAutoApprove(),
      onWindow: (open) => this.emit('approvalWindow', { open }),
      partnerLabels: {
        forRequest: (subject) => this.labelsForWindow(subject),
        refresh: (subject) => this.refreshLabels(subject),
      },
      otherApps: {
        current: () => this.otherAppsForWindow(),
        refresh: () => this.refreshOtherApps(),
      },
      signinWait: () => this.signinWaitFor(),
      earlyLayout: this.env.earlyLayout === true,
      onWaiting: () => {
        if (this.sdkTakesWait) this.emit('approvalWaiting', null);
      },
      onShown: (subject) => this.countActivity(subject, 'shown'),
    });
    port.onmessage = (m) => void this.onPortMessage(m.data);
    // Before storage and the unlock: the SDK's answer deadline only covers the frame's load and this hello.
    this.emit('connected', null);
    // The mainnet demo's state (D428), before `ready`, so the SDK's provider knows it before a page switches chains.
    this.announceMainnetDemo();
    this.started = this.start();
  }

  private async start(): Promise<void> {
    const t = new Laps(this.perfNow, this.helloAt);
    // The per-app channel first: an unlock broadcasts its counter (or a revocation) on it.
    this.channel = this.o.channel(`hana-vault:${this.config.appId}`);
    this.channel?.onMessage((d) => this.onBroadcast(d));
    let warning: 'storage_unavailable' | undefined;
    if (this.config.settings.persistence === 'session') {
      try {
        this.store = await this.o.openStore();
      } catch {
        this.storageBroken = true;
        warning = 'storage_unavailable';
      }
    }
    // D1009 decision 3: the entries no vault reads any more (D992's saved copies, D996's "ask again" entries) are
    // deleted now, in the background (never awaited), whichever app wrote them.
    if (this.store) this.trackEarly(this.dropRemovedEntries(this.store));
    t.mark('store');
    // D1019: a sign-out this device was asked for but could not finish (the page went away while the stored session's
    // delete waited on the browser's storage) is finished now, as a logout: the record deleted, its share revoked, the
    // app's other tabs told. Nothing is unlocked while the mark stands.
    if (this.store && this.signedOutMarked()) await this.logout().catch(() => undefined);
    try {
      if (!this.signedOutMarked()) await this.unlock(undefined, t);
    } catch {
      // An unlock that fails for any unexpected reason leaves the vault logged out.
    }
    if (this.storageBroken) warning = 'storage_unavailable';
    const status = this.statusResult();
    // An unlock that got as far as PRK ends with the addresses; any other path ends where the record was read.
    t.mark(t.has('unwrap') ? 'addresses' : 'record');
    const timings = this.testApp ? { ...this.bootTimings(), ...t.timings, ...t.detail, vault: t.at - this.helloAt } : null;
    this.emit('ready', { ...status, ...(warning ? { warning } : {}), ...(timings ? { timings } : {}) });
    // D997, for one release (D1009 decision 4): a copy warning a vault from before quiet sign-in piece 3 still owes,
    // in the background and after `ready`, so every SDK hears the launcher as it always has.
    this.showOwedCopyWarnings();
    // The Google client (read from chain by the API) and the policy in force, in the background: never on the unlock
    // path.
    void this.appConfig()
      .catch(() => undefined)
      .then(() => this.scheduleDemoPriceRefresh());
    this.armStatusRead();
  }

  /**
   * The vault document's own load, as unlock stages (pk_test_ apps): `vaultFetch` (navigation start → the vault page's
   * last byte), `vaultScript` (→ vault.js running), `vaultConfig` (→ config read and the vault constructed),
   * `vaultLoad` (→ the load event done, which is when the partner sends its hello). All on this document's clock.
   */
  private bootTimings(): Record<string, number> {
    const nav = this.o.host.navigationTiming?.() ?? null;
    const boot = this.o.boot;
    if (!nav || !boot) return {};
    const loadEnd = nav.loadEventEnd > 0 ? nav.loadEventEnd : this.helloAt;
    return {
      vaultFetch: Math.max(0, nav.responseEnd),
      vaultScript: Math.max(0, boot.scriptStart - nav.responseEnd),
      vaultConfig: Math.max(0, this.constructedAt - boot.scriptStart),
      vaultLoad: Math.max(0, loadEnd - this.constructedAt),
    };
  }

  /**
   * D1009 decision 3: deletes every stored entry of the kinds quiet sign-in piece 3 removed (record.ts
   * REMOVED_KEY_PREFIXES: the saved copies, the "ask again" entries). One more try on a failure, then left for the
   * next start. Never rejects.
   */
  private async dropRemovedEntries(store: RecordStore): Promise<void> {
    for (const prefix of REMOVED_KEY_PREFIXES) await store.deleteAll(prefix).catch(() => store.deleteAll(prefix).catch(() => undefined));
  }

  /**
   * D997, kept for one release (D1009 decision 4): the notice "If you copied an address just now, don’t use it." for
   * each copy warning this browser still owes for this app (copy-warning.ts; nothing writes one any more): one notice
   * whatever their number, until the user taps it; the tap deletes them. Signed in or not: the warning is about the
   * clipboard. The release after removes this reader and deletes any entry left.
   */
  private showOwedCopyWarnings(): void {
    const owed = new Set<string>();
    let notice: LauncherHandle | null = null;
    const tap = () => {
      notice?.remove();
      notice = null;
      const keys = [...owed];
      owed.clear();
      void this.copyWarnings.forget(keys);
    };
    const work = this.copyWarnings
      .atStart((key) => {
        owed.add(key);
        notice ??= this.launcher.push(COPY_WARNING_NOTICE, tap, { state: 'copy-warning', heading: COPY_WARNING_NOTICE });
      })
      .catch(() => undefined);
    this.trackEarly(work);
  }

  /** The persistence in force: the app's, unless storage is unavailable. */
  private get persistence(): Persistence {
    return this.config.settings.persistence === 'session' && !this.storageBroken ? 'session' : 'none';
  }

  private statusResult(): StatusResult {
    const sponsored = this.sponsoredField();
    const s = this.live();
    if (s) return { status: 'logged_in', addresses: this.portAddresses(s.addresses), expiresAtMs: s.expiresAtMs, persistence: s.persistence, ...this.supportIdField(s.supportId), ...sponsored };
    const d = this.liveDormant();
    if (d) return { status: 'logged_in', addresses: this.portAddresses(d.addresses), expiresAtMs: d.expiresAtMs, persistence: 'session', ...this.supportIdField(d.supportId), ...sponsored };
    return { status: 'logged_out', persistence: this.persistence, ...sponsored };
  }

  /**
   * `{sponsoredChains}` (D855): the chains this build pays network fees on, only for an SDK of EVM_SPONSOR_SDK_MIN or
   * later (an older SDK's validators refuse the key) and only when there is one. A build property, logged in or out.
   */
  private sponsoredField(): { sponsoredChains?: number[] } {
    return this.sdkTakesSponsor && this.sponsorChains.length > 0 ? { sponsoredChains: this.sponsorChains.map((c) => c.chainId) } : {};
  }

  /** The Support ID of the session, live or dormant, or null (the approval popup's account line). */
  private supportId(): string | null {
    return this.live()?.supportId ?? this.liveDormant()?.supportId ?? null;
  }

  /** `{supportId}` for a port answer or event, when there is one and the SDK takes the field; else nothing. */
  private supportIdField(supportId: string | null): { supportId?: string } {
    return supportId && this.sdkTakesSupportId ? { supportId } : {};
  }

  /**
   * The addresses the SDK on the port gets: with `near` only for NEAR_SDK_MIN or later (D725), and `solana` (`sui`)
   * only when the session has one (the build's switch) and the SDK is SOLANA_SDK_MIN (SUI_SDK_MIN) or later.
   */
  private portAddresses(a: SessionAddresses): PortAddresses {
    const base: PortAddresses = this.sdkTakesNear ? { stellar: a.stellar, evm: a.evm, near: a.near } : { stellar: a.stellar, evm: a.evm };
    return {
      ...base,
      ...(this.sdkTakesSolana && this.sdkTakesNear && a.solana !== undefined ? { solana: a.solana } : {}),
      ...(this.sdkTakesSui && this.sdkTakesNear && a.sui !== undefined ? { sui: a.sui, ...(a.suiPublicKey !== undefined ? { suiPublicKey: a.suiPublicKey } : {}) } : {}),
    };
  }

  /**
   * The addresses a sign request may name: the session's, with `solana` (`sui`) only for an SDK that takes it
   * (SOLANA_SDK_MIN, SUI_SDK_MIN or later), as the addresses it is told and the export (an older SDK's page never saw
   * the address).
   */
  private signingAddresses(a: SessionAddresses): SessionAddresses {
    const { solana, sui, suiPublicKey: _key, ...rest } = a;
    return { ...rest, ...(solana !== undefined && this.sdkTakesSolana ? { solana } : {}), ...(sui !== undefined && this.sdkTakesSui ? { sui } : {}) };
  }

  /**
   * `{solana, sui, suiPublicKey}` for a session's addresses: each derived from PRK only in a build with that chain's
   * switch on; else nothing. The Sui address comes from the derivation's own path (chainAddress), the key beside it.
   */
  private solanaOf(prk: Uint8Array): { solana?: string; sui?: string; suiPublicKey?: string } {
    return {
      ...(this.env.solana ? { solana: chainAddress(prk, 'solana') } : {}),
      ...(this.env.sui ? { sui: chainAddress(prk, 'sui'), suiPublicKey: base64Encode(suiPublicKey(prk)) } : {}),
    };
  }

  /** The addresses of the session, live or dormant, or null. */
  private addresses(): SessionAddresses | null {
    return this.live()?.addresses ?? this.liveDormant()?.addresses ?? null;
  }

  /**
   * `run` with a signal aborted after `ms` on this vault's timers; it rejects at that deadline (a network-style failure,
   * not an ApiError) even if the fetch ignores the signal.
   */
  private withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const ctl = new AbortController();
    let timer: unknown = null;
    const deadline = new Promise<never>((_, reject) => {
      timer = this.timers.setTimeout(() => {
        ctl.abort();
        reject(new Error('timeout'));
      }, ms);
    });
    return Promise.race([run(ctl.signal), deadline]).finally(() => this.timers.clearTimeout(timer));
  }

  /** GET /v1/app, cached on success. Every fresh answer also re-checks the policy and raw signing in force. */
  private appConfig(): Promise<AppConfig> {
    if (!this.appConfigPromise) {
      const p = this.readApp();
      this.appConfigPromise = p;
      p.catch(() => {
        if (this.appConfigPromise === p) this.appConfigPromise = null;
      });
    }
    return this.appConfigPromise;
  }

  /**
   * One GET /v1/app, its answer applied to the vault's state (policy, labels, consent, share, the instant sign-in and
   * early-close reads, `appSettled`) as it lands. Not cached here: `appConfig` saves it; D990's re-read for a sign-in
   * saves it only once it succeeds (`reReadForSignin`).
   */
  private readApp(): Promise<AppConfig> {
    const at = this.clock.now();
    const sent = this.perfNow();
    const seq = ++this.appReadSeq;
    // The consent this read reports on: the session's, as last read. The answer applies to that consent alone.
    const consentId = this.session?.consent?.consentId ?? null;
    this.consentAsked = consentId;
    // The session's share, likewise: a 'revoked' answer ends that session alone (Hana Home's "Sign out this device").
    const asked = this.session;
    const shareId = asked?.share?.shareId ?? null;
    const p = this.withTimeout(STATUS_READ_TIMEOUT_MS, (signal) => this.api!.app(consentId ? base64UrlEncode(fromHex(consentId)) : undefined, shareId ? base64UrlEncode(shareId) : undefined, signal)).then((app) => {
      this.appRtts.set(app, this.perfNow() - sent);
      // Any answer does the background read's job (and ends its backoff).
      this.noteStatusMark(at, sent);
      this.statusFailures = 0;
      this.logoUrl = logoUrlOn(this.env.filesOrigin, app.logoUrl, this.config.appId);
      this.applyServedLabels(app, at, sent, seq);
      this.applyServedOtherApps(app, at, seq);
      this.applyServedPolicy(app, at, sent);
      this.applyServedRawSign(app, at);
      this.applyServedConsent(app, consentId, at, sent, seq);
      if (asked && shareId) this.applyServedShare(app, asked, shareId, at, sent);
      // The staff switch from the newest-sent read only (by send order, never by clock: two reads can share a
      // millisecond): a slower, older reply never undoes a newer one. On a tie, "off" wins over "on". Freshness is the
      // newest read time seen.
      const demoOn = app.mainnetDemo === true;
      if (seq > this.mainnetDemoSent || (seq === this.mainnetDemoSent && !demoOn)) {
        this.mainnetDemo = demoOn;
        this.mainnetDemoSent = seq;
      }
      this.mainnetDemoCheckedAt = Math.max(this.mainnetDemoCheckedAt, at);
      // The switches below, and the saved answer, from the newest-sent read: by send order (`seq`), never by clock. Two
      // reads sent in the same tick must not both count as the newest, or an older answer landing later would win.
      // Instant sign-in: only `true` counts; a newer answer that says anything else switches it off at once.
      // The page's switch is the env's and the app's together (earlySwitches: `instantSignin: true` and `earlyAddresses: true`).
      if (this.earlyRead === null || seq > this.earlyRead.seq) this.earlyRead = { on: earlySwitches(app).page, at, sent, seq };
      // D990: the early close, from the newest answer (a sign-in reads it at its chain step, `earlyCloseNow`).
      if (this.earlyCloseRead === null || seq > this.earlyCloseRead.seq) this.earlyCloseRead = { on: earlyCloseOn(app), seq };
      // D995: sign-in step 4's switch, likewise (a sign-in reads it when Google's token arrives, `lateMatchNow`).
      if (this.lateMatchRead === null || seq > this.lateMatchRead.seq) this.lateMatchRead = { on: lateMatchOn(app), seq };
      if (this.oneWalletRead === null || seq > this.oneWalletRead.seq) this.oneWalletRead = { on: oneWalletOn(app), seq };
      // The saved answer, likewise: otherwise it and the newest settled one could part for good (the sign-in's re-read
      // would then stop).
      if (this.appSettled === null || seq > this.appSettled.seq) this.appSettled = { p, at, sent, seq };
      // The vault's own check, whatever the API sent: anything it refuses (or a missing value) means the fixed table.
      // An answer without a live price doesn't replace one still in date.
      const nowMs = this.clock.now();
      this.mainnetDemoPrices = keepLiveMainnetDemoPrices(parseMainnetDemoPrices(app.mainnetDemoPrices, nowMs) ?? fixedMainnetDemoPrices(), this.mainnetDemoPrices, nowMs);
      this.announceMainnetDemo();
      this.scheduleDemoPriceRefresh();
      return app;
    });
    return p;
  }

  // ---- the other apps that use this wallet (D912) ----

  /**
   * Keeps the other apps GET /v1/app (send order `seq`) served; no answer, or a read sent before the one kept (by send
   * order, never by clock), changes nothing.
   */
  private applyServedOtherApps(app: AppConfig, at: number, seq: number): void {
    const apps = readServedOtherApps(app.otherApps);
    if (!apps || (this.otherApps && this.otherApps.seq > seq)) return;
    this.otherApps = { apps, seq };
    keepOtherApps(this.o.keptStore, this.config.appId, apps, at);
  }

  /**
   * What the approval window gets: the apps last served, or 'unknown' before any answer had them (the queue then waits
   * once for a read, at most OTHER_APPS_WAIT_MS: `refreshOtherApps`).
   */
  private otherAppsForWindow(): OtherApps | 'unknown' {
    return this.otherApps?.apps ?? 'unknown';
  }

  /** A fresh GET /v1/app for the other apps, waited for at most OTHER_APPS_WAIT_MS; never rejects. */
  private refreshOtherApps(): Promise<void> {
    let timer: unknown = null;
    const late = new Promise<void>((resolve) => {
      timer = this.timers.setTimeout(resolve, OTHER_APPS_WAIT_MS);
    });
    return Promise.race([this.refreshPolicy().catch(() => undefined), late]).finally(() => this.timers.clearTimeout(timer));
  }

  // ---- partner labels (D896) ----

  /**
   * Keeps the partner labels GET /v1/app (sent at `at`) served, as the vault's own check passes them (a missing field,
   * a switch off or a refused document is none). A read sent before the one already kept (by send order `seq`, never
   * by clock) changes nothing.
   */
  private applyServedLabels(app: AppConfig, at: number, sent: number, seq: number): void {
    if (this.labels && this.labels.seq > seq) return;
    let docs: VerifiedLabel[];
    try {
      docs = verifyDeliveredLabels(app.partnerLabels, { network: this.env.network });
    } catch {
      docs = [];
    }
    this.labels = { docs, at, sent, seq };
  }

  /**
   * What a request's window gets (D896, D900): the checked documents' texts for its chain while their read is younger
   * than PARTNER_LABELS_FRESH_MS (on the larger of two clocks, as `policyFresh`), and for a NEAR request to an account a
   * document describes, that account's code hash while the vault's read of it is younger than NEAR_CODE_FRESH_MS (none
   * when the providers didn't agree). `'stale'` when there are documents but either read is older (the queue reads
   * again, once); none when the last answer had none.
   */
  private labelsForWindow(subject: ApprovalSubject): WindowLabelSet | 'stale' {
    const l = this.labels;
    if (!l) return { texts: [] };
    const texts = windowLabelTexts(l.docs, subject.chain);
    if (texts.length === 0) return { texts: [] };
    if (!this.fresh(l)) return 'stale';
    const account = this.labelledNearReceiver(subject, l.docs);
    if (account === null) return { texts };
    const code = this.nearCode.get(account);
    if (!code || !this.fresh(code, NEAR_CODE_FRESH_MS)) return 'stale';
    return code.codeHash === null ? { texts } : { texts, nearCode: { account, codeHash: code.codeHash } };
  }

  /** A read (sent at server-corrected `at`, perfNow `sent`) is younger than `ms` on both clocks. */
  private fresh(r: { at: number; sent: number }, ms = PARTNER_LABELS_FRESH_MS): boolean {
    return Math.max(this.clock.now() - r.at, this.perfNow() - r.sent) < ms;
  }

  /**
   * The receiver of a NEAR request when a checked document describes that account, else null (no code read needed). Also
   * null when the vault doesn't check the request's network itself (a live app's delegate action, a network other than
   * the env's: the window's `nearNetworkChecked`), since no label can match then (D900, after PR 128's review).
   */
  private labelledNearReceiver(subject: ApprovalSubject, docs: readonly VerifiedLabel[]): string | null {
    if (subject.chain !== 'near' || (subject.kind !== 'near_tx' && subject.kind !== 'near_delegate')) return null;
    const network = 'nearNetwork' in subject.context ? subject.context.nearNetwork : null;
    if (network !== this.env.network || (subject.kind === 'near_delegate' && !this.testApp)) return null;
    let receiver: string;
    try {
      receiver = subject.kind === 'near_tx' ? decodeNearTransaction(subject.bytes).receiverId : decodeNearDelegateAction(subject.bytes).receiverId;
    } catch {
      return null;
    }
    return nearLabelAccounts(docs).has(receiver) ? receiver : null;
  }

  /**
   * A fresh GET /v1/app for a window's labels when theirs is due, and the code read of a labelled NEAR receiver when
   * that is due (D900), side by side, waited for at most PARTNER_LABELS_WAIT_MS together; never rejects.
   */
  private refreshLabels(subject?: ApprovalSubject): Promise<void> {
    let timer: unknown = null;
    const late = new Promise<void>((resolve) => {
      timer = this.timers.setTimeout(resolve, PARTNER_LABELS_WAIT_MS);
    });
    const l = this.labels;
    const reads: Promise<unknown>[] = [];
    if (!l || !this.fresh(l)) reads.push(this.refreshPolicy().catch(() => undefined));
    // The documents the vault holds now say which account needs its code read; a newer answer that changes them is
    // read again by the next request.
    const account = l && subject ? this.labelledNearReceiver(subject, l.docs) : null;
    if (account !== null) {
      const code = this.nearCode.get(account);
      if (!code || !this.fresh(code, NEAR_CODE_FRESH_MS)) reads.push(this.readNearCode(account));
    }
    return Promise.race([Promise.all(reads).then(() => undefined), late]).finally(() => this.timers.clearTimeout(timer));
  }

  /**
   * D900: reads `account`'s code from both of the env's NEAR providers at final finality (one in a local* env with
   * one) and keeps what they agree on, or null: a provider down, late (PARTNER_LABELS_WAIT_MS each), in disagreement, a
   * global contract, a malformed answer, or an env with one provider outside local* envs. Never rejects; one read per
   * account at a time.
   */
  private readNearCode(account: string): Promise<void> {
    const running = this.nearCodeReads.get(account);
    if (running) return running;
    const at = this.clock.now();
    const sent = this.perfNow();
    const near = this.near;
    const p = (async () => {
      let codeHash: string | null = null;
      if (near && (nearLocalEnv(this.env) || near.independentProviders())) {
        try {
          codeHash = agreedCodeHash(await near.contractCode(account, PARTNER_LABELS_WAIT_MS));
        } catch {
          codeHash = null;
        }
      }
      const kept = this.nearCode.get(account);
      if (!kept || kept.sent <= sent) this.nearCode.set(account, { codeHash, at, sent });
    })().finally(() => this.nearCodeReads.delete(account));
    this.nearCodeReads.set(account, p);
    return p;
  }

  // ---- the policy in force ----

  /**
   * Keeps the inlined policy only while GET /v1/app (asked at `at`) serves the same policyId. A removal or a change
   * drops it until a reload: the new policy, if any, then needs its own consent.
   */
  private applyServedPolicy(app: AppConfig, at: number, sent: number): void {
    const current = this.policy;
    if (!current) return;
    const served = app.autoApprovePolicy ? policyInForce({ ...this.config.settings, autoApprovePolicy: app.autoApprovePolicy }) : null;
    if (served?.policyId === current.policyId) {
      this.policyCheckedAt = Math.max(this.policyCheckedAt, at);
      this.policyCheckedPerf = Math.max(this.policyCheckedPerf, sent);
      return;
    }
    // The background timer stops by itself when nothing else needs it (`statusReadWanted`).
    this.policy = null;
  }

  /**
   * The status GET /v1/app (asked at `at`) gave for consent `id`, the one it named. Only that consent is touched, so a
   * read sent before a newer consent was granted can't clear it. A missing `consent` (a D1 failure) or a value of another
   * shape is no answer: no auto-sign, and the local consent stays. `'revoked'` and `'unknown'` are recorded here and the
   * consent cleared by `confirmConsent` (a request) or the 60 s read's `dropEndedConsent`, so a request in progress can
   * see the answer and send itself to the popup. `'idle'` (D971: nobody has pressed anything for this sign-in within
   * the person check's limit) is recorded too and clears nothing and ends nothing: the consent stands, nothing is
   * auto-signed under it while the answer is `'idle'`, and each request is asked in the approval popup (`sign`).
   */
  private applyServedConsent(app: AppConfig, id: string | null, at: number, sent: number, seq: number): void {
    if (id === null) return;
    const status = app.consent;
    if (status !== 'active' && status !== 'idle' && status !== 'revoked' && status !== 'unknown') return;
    const kept = this.consentRead;
    // By clock, since a register's answer is ordered against these too; two reads sent in the same tick by send order.
    if (kept?.id === id && (kept.sent > sent || (kept.sent === sent && kept.seq !== undefined && kept.seq > seq))) return;
    this.consentRead = { id, status, at, sent, seq };
  }

  /**
   * The share GET /v1/app (sent at `at`) reported on (the session's when the read was sent). `'revoked'` ends that
   * session as a touch's 410 does (`endHolder`). `'live'` is noted for the pre-signature check (`confirmHolder`). Only
   * ever an end: the read slides nothing (D55, D539) and counts as no activity, and anything else, a missing field
   * included, changes nothing.
   */
  private applyServedShare(app: AppConfig, s: Session, shareId: Uint8Array, at: number, sent: number): void {
    if (this.session !== s || !s.share || !bytesEqual(s.share.shareId, shareId)) return;
    if (app.share === 'live') {
      this.noteShareLive(s.share, at, sent);
      return;
    }
    if (app.share === 'revoked') this.endHolder({ kind: 'live', s, share: s.share });
  }

  /** The API said a share is live at `at` (server-corrected) / `sent` (perfNow); an older answer never moves it back. */
  private noteShareLive(share: { liveAt?: number; livePerf?: number }, at: number, sent: number): void {
    share.liveAt = Math.max(share.liveAt ?? Number.NEGATIVE_INFINITY, at);
    share.livePerf = Math.max(share.livePerf ?? Number.NEGATIVE_INFINITY, sent);
  }

  /** The share was said to be live within `ms`, on the larger of two clocks (as `consentConfirmed`). */
  private shareLiveWithin(share: { liveAt?: number; livePerf?: number }, ms: number): boolean {
    if (share.liveAt === undefined || share.livePerf === undefined) return false;
    return Math.max(this.clock.now() - share.liveAt, this.perfNow() - share.livePerf) < ms;
  }

  /** Whether `h` is still this tab's session with that share (an answer for any other applies to nothing). */
  private holderCurrent(h: ShareHolder): boolean {
    return h.kind === 'live' ? this.session === h.s && h.s.share === h.share : this.dormant === h.d;
  }

  private holderLive(h: ShareHolder): { liveAt?: number; livePerf?: number } {
    return h.kind === 'live' ? h.share : h.d;
  }

  private holderShareId(h: ShareHolder): Uint8Array {
    return h.kind === 'live' ? h.share.shareId : h.d.shareId;
  }

  /**
   * The API said the share is revoked: as a touch's 410, the record deleted, other tabs told, the session ended, signed
   * out (D695).
   */
  private endHolder(h: ShareHolder): void {
    if (!this.holderCurrent(h)) return;
    const shareId = Uint8Array.from(this.holderShareId(h));
    if (h.kind === 'live') {
      void this.deleteRecordIf(h.s).catch(() => undefined);
      this.broadcastRevoked(shareId, true);
      this.endSession(true, { reason: 'signed_out' });
      return;
    }
    void this.deleteRecordIf({ sessionPk: h.d.sessionPk, share: { shareId, counter: 0, createdAt: null } }).catch(() => undefined);
    this.broadcastRevoked(shareId, true);
    this.dropDormant(true, 'signed_out');
  }

  /** D695: whether an API refusal says the share was revoked (`shareRevokedRefusal`): this device was signed out. */
  private shareRevoked(e: unknown): boolean {
    return shareRevokedRefusal(e);
  }

  /** Background work of instant sign-in's that tests wait for (`earlyTrack`); nothing in the vault awaits it. */
  private trackEarly(work: Promise<unknown>): void {
    try {
      this.o.earlyTrack?.(work);
    } catch {
      // Tests only.
    }
  }

  /**
   * Asks the API about `h`'s share (D690): POST /v1/vault/share-status, the light read, unless GET /v1/app is wanted
   * first (`appFirst`: an app with a policy, whose minute read carries the share anyway). Whichever was not tried is the
   * fallback when the first gives no answer (an API older than the light read; a NEAR or settings failure behind GET
   * /v1/app). GET /v1/app names only a live session's share, so a dormant one has the light read alone. One check at a
   * time. True when the share got an answer (`'live'` noted, or `'revoked'` and the session ended); a refusal, a 429, a
   * 5xx or a network error is no answer, never `'revoked'`.
   */
  private checkShare(h: ShareHolder, appFirst = false): Promise<boolean> {
    // One check at a time per share: a check for another session's share (a new login meanwhile) never joins it.
    const key = h.kind === 'live' ? h.share : h.d;
    const running = this.shareCheck;
    if (running && running.key === key) return running.p;
    // Assigned below and read in its own `finally` (clears only this check).
    let p!: Promise<boolean>;
    p = (async () => {
      const at = this.clock.now();
      const perf = this.perfNow();
      const answered = (): boolean => !this.holderCurrent(h) || (this.holderLive(h).liveAt ?? Number.NEGATIVE_INFINITY) >= at;
      let lightUnreachable = false;
      const viaApp = async (): Promise<boolean> => {
        if (h.kind !== 'live') return false;
        await this.refreshPolicy().catch(() => undefined);
        return answered();
      };
      const viaLight = async (): Promise<boolean> => {
        if (this.lightSkipped()) return false;
        let status: 'live' | 'revoked';
        try {
          status = await this.withTimeout(STATUS_READ_TIMEOUT_MS, (signal) => this.api!.shareStatus(this.holderShareId(h), signal));
        } catch (e) {
          // An API older than the endpoint answers a readable 404 (same origin, tests) or, in a browser, fails the
          // preflight (no CORS headers on an unknown route). Either way: no answer, never `revoked`.
          if (e instanceof ApiError && e.status === 404 && e.code === 'not_found') this.skipLight(at, perf);
          else if (!(e instanceof ApiError)) lightUnreachable = true;
          return false;
        }
        this.noteStatusMark(at, perf);
        this.statusFailures = 0;
        if (!this.holderCurrent(h)) return true;
        if (status === 'live') this.noteShareLive(this.holderLive(h), at, perf);
        else this.endHolder(h);
        return true;
      };
      try {
        let ok: boolean;
        if (appFirst) ok = (await viaApp()) || (await viaLight());
        else {
          ok = await viaLight();
          if (!ok) {
            ok = await viaApp();
            // The light read failed as a network error while GET /v1/app answered: an API without the endpoint, seen
            // through a failed preflight. GET /v1/app alone for a while, then the light read is tried again (D693).
            if (ok && lightUnreachable) this.skipLight(at, perf);
          }
        }
        this.shareNoAnswer = ok ? null : { at, perf };
        return ok;
      } finally {
        if (this.shareCheck?.p === p) this.shareCheck = null;
      }
    })();
    this.shareCheck = { key, p };
    return p;
  }

  /** The light read is skipped for SHARE_STATUS_REPROBE_MS after the API showed it doesn't have it (D693). */
  private lightSkipped(): boolean {
    const s = this.shareStatusSkipped;
    return s !== null && Math.max(this.clock.now() - s.at, this.perfNow() - s.perf) < SHARE_STATUS_REPROBE_MS;
  }

  private skipLight(at: number, perf: number): void {
    this.shareStatusSkipped = { at, perf };
  }

  /**
   * Before a signature from the approval popup (D682), and before a cached identity token is handed out (D692): the
   * share must have a `'live'` answer younger than SHARE_FRESH_MS, so a device signed out from Hana Home can't complete
   * one. An older one is checked first (`checkShare`, waited for SHARE_WAIT_MS at most; a check that got no answer in the
   * last SHARE_NO_ANSWER_REUSE_MS is reused, not repeated, D691). `'revoked'` ends the session: false (the caller
   * answers as for a session that ended). If no answer can be had, an answer younger than SHARE_GRACE_MS (3 minutes)
   * still lets it through, so a short API outage blocks nothing; past that it is refused (`api_unavailable`, reason
   * `share_unconfirmed`), the session stays, and the next answer lets it through again. A session with no share
   * (`'none'` mode, or a share not made yet) has nothing Hana Home could sign out: nothing to check.
   */
  private async confirmHolder(h: ShareHolder | null): Promise<boolean> {
    if (!h || this.shareLiveWithin(this.holderLive(h), SHARE_FRESH_MS)) return true;
    const last = this.shareNoAnswer;
    const reused = last !== null && Math.max(this.clock.now() - last.at, this.perfNow() - last.perf) < SHARE_NO_ANSWER_REUSE_MS;
    if (!reused) {
      let waited: unknown = null;
      await Promise.race([this.checkShare(h), new Promise<void>((resolve) => (waited = this.timers.setTimeout(resolve, SHARE_WAIT_MS)))]);
      this.timers.clearTimeout(waited);
    }
    if (!this.holderCurrent(h)) return false;
    // Fresh now, or (no answer) still within the grace.
    if (this.shareLiveWithin(this.holderLive(h), SHARE_GRACE_MS)) return true;
    throw new VaultError('api_unavailable', 'Could not confirm with Journear that this device is still signed in', { reason: 'share_unconfirmed' });
  }

  /**
   * confirmHolder for a signature in `s`: a session that ended meanwhile is `disconnected`, with `signed_out` when the
   * check (or anything else) found its share revoked (D695).
   */
  private async shareConfirmed(s: Session): Promise<void> {
    const ok = await this.confirmHolder(s.share ? { kind: 'live', s, share: s.share } : null);
    if (!ok || this.live() !== s) throw sessionEnded(s, 'This session was revoked');
  }

  /** After the 60 s read: a consent found revoked is cleared here, so a tab's status reflects it without any request. */
  private async dropEndedConsent(): Promise<void> {
    const r = this.consentRead;
    const s = this.session;
    if (s && r && (r.status === 'revoked' || r.status === 'unknown')) await this.clearConsentId(s, r.id).catch(() => undefined);
  }

  /** Raw signing stays on only while GET /v1/app (asked at `at`) serves 'approval'; a missing value counts as 'off'. */
  private applyServedRawSign(app: AppConfig, at: number): void {
    if (this.rawSign !== 'approval') return;
    if (app.rawSign === 'approval') this.rawSignCheckedAt = Math.max(this.rawSignCheckedAt, at);
    else this.rawSign = 'off';
  }

  /** A raw request, or a message that is a blind hash (which follows raw signing's rule): it needs raw signing on. */
  private static needsRawSign(request: SignRequest): boolean {
    return request.method === 'hana_signRaw' || isBlindHashRequest(request);
  }

  /**
   * The raw-signing setting a raw request, or a blind hash message, may use: 'approval' only when GET /v1/app
   * confirmed it within POLICY_FRESH_MS (re-read first when older). A re-read that fails refuses the request (raw
   * signing fails closed).
   */
  private async freshRawSign(): Promise<RawSign> {
    if (this.rawSign !== 'approval') return 'off';
    if (this.clock.now() - this.rawSignCheckedAt >= POLICY_FRESH_MS) await this.refreshPolicy().catch(() => undefined);
    if (this.rawSign !== 'approval') return 'off';
    if (this.clock.now() - this.rawSignCheckedAt >= POLICY_FRESH_MS) {
      throw new VaultError('api_unavailable', 'Could not confirm that raw signing is on for this app', { reason: 'raw_sign_unconfirmed' });
    }
    return 'approval';
  }

  /**
   * Whether this build may sign under the mainnet demo at all (D428): a dev env on testnet, from the build's own
   * constants. A production build never reads the app's setting.
   */
  private get demoBuild(): boolean {
    return this.testApp && this.env.devEnv && this.env.network === 'testnet';
  }

  /**
   * The one Sonic switch (core mainnetDemoSonicOn), in a demo build only: the build's `evmMainnetPreview` names Sonic
   * (146), and this page's SDK said MAINNET_DEMO_SONIC_SDK_MIN or later in its hello. Off: 146 is any other mainnet, and
   * no reader is given the listing's Sonic member.
   */
  private get demoSonic(): boolean {
    return this.demoBuild && mainnetDemoSonicOn(this.env.evmMainnetPreview, this.sdkVersion);
  }

  /**
   * The mainnet demo rule for a request the D39 check would refuse: on only when GET /v1/app confirmed it within
   * POLICY_FRESH_MS (re-read first when older). A re-read that fails refuses the request (fail closed), as raw signing.
   */
  private async freshMainnetDemo(): Promise<{ nowMs: number; prices: MainnetDemoPriceBook; sonic: boolean } | null> {
    if (!this.demoBuild) return null;
    if (this.clock.now() - this.mainnetDemoCheckedAt >= POLICY_FRESH_MS) await this.refreshPolicy().catch(() => undefined);
    if (this.clock.now() - this.mainnetDemoCheckedAt >= POLICY_FRESH_MS) {
      throw new VaultError('api_unavailable', 'Could not confirm that the mainnet demo is on for this app', { reason: 'mainnet_demo_unconfirmed' });
    }
    return this.mainnetDemo ? { nowMs: this.clock.now(), prices: this.mainnetDemoPrices, sonic: this.demoSonic } : null;
  }

  /**
   * Instant sign-in: whether this app's pages may receive unconfirmed addresses now: the newest-sent GET /v1/app said
   * `earlyAddresses: true` within POLICY_FRESH_MS, on the larger of two clocks (as `consentConfirmed`). An answer older
   * than that is read again first, at most once per EARLY_REREAD_MS; a fresh `false` is kept (no read) for its 10 s.
   * Fails closed: a failed or late read is off. Never rejects.
   */
  private async freshEarlyAddresses(): Promise<boolean> {
    // A read already on its way (started when the sign-in's answer arrived, or at the sign-in's start) is waited for
    // rather than sent again. Its answer is judged below like any other: fresh at this moment, or read again.
    const pending = this.earlyAnswerFresh() ? null : (this.earlyPrimeRead ?? this.signinReRead);
    if (pending) await pending.catch(() => undefined);
    if (!this.earlyAnswerFresh() && this.perfNow() - this.earlyReadTried >= EARLY_REREAD_MS) {
      this.earlyReadTried = this.perfNow();
      await this.refreshPolicy().catch(() => undefined);
    }
    return this.earlyAnswerFresh() && this.earlyRead?.on === true;
  }

  /** The `earlyAddresses` answer was read within POLICY_FRESH_MS (less `leftMs`), on the larger of two clocks. */
  private earlyAnswerFresh(leftMs = 0): boolean {
    const r = this.earlyRead;
    return r !== null && Math.max(this.clock.now() - r.at, this.perfNow() - r.sent) < POLICY_FRESH_MS - leftMs;
  }

  /**
   * Instant sign-in: a sign-in's answer reached the vault (a Google token or a passkey's answer; the sign-in's own
   * GET /v1/app said the page may get early addresses). The release, about 2 s later, needs an `earlyAddresses` answer
   * younger than POLICY_FRESH_MS at the moment of sending (`freshEarlyAddresses`, unchanged); one read now, in the
   * background, runs beside the token check and the lookup instead of after them. Nothing is read for a page that
   * never asked (or whose SDK can't take them), while a read is already on its way, or while the answer in hand stays
   * fresh for EARLY_PRIME_LEFT_MS more. A read of its own, as `reReadForSignin`'s: the saved answer stays what `appConfig()`
   * gives while it runs (a sign-in started meanwhile never waits on it, nor starts a re-read of its own beside it), and
   * it is saved only as that read's is. It counts as a re-read for EARLY_REREAD_MS, so a failure leaves the release
   * with no fresh answer (nothing sent) unless that time has passed. Never throws, never awaited.
   */
  private primeEarlyAddresses(): void {
    try {
      if (!this.unconfirmedAsked || !this.sdkTakesUnconfirmed) return;
      if (this.earlyPrimeRead || this.signinReRead || this.policyCheck) return;
      if (this.earlyAnswerFresh(EARLY_PRIME_LEFT_MS)) return;
      // As `reReadForSignin`: the answer becomes the saved one only if it succeeded, the saved answer is still the one
      // it started from and no newer answer settled (so the next sign-in's start still sees a settled, saved answer).
      const before = this.appConfigPromise;
      // It counts as the release's re-read (EARLY_REREAD_MS): a failed early read is not followed at once by another.
      this.earlyReadTried = this.perfNow();
      const p = this.readApp();
      this.earlyPrimeRead = p;
      void p
        .then(
          () => {
            if (this.appConfigPromise === before && this.appSettled?.p === p) this.appConfigPromise = p;
          },
          () => undefined,
        )
        .finally(() => {
          if (this.earlyPrimeRead === p) this.earlyPrimeRead = null;
        });
    } catch {
      // Never the sign-in's problem: the release reads as before.
    }
  }

  /**
   * Instant sign-in: the page's side of a sign-in's early result. Every page layer is checked at the moment of sending:
   * the port asked, its SDK is new enough, and the app's setting is fresh and on (the environment's switch is behind it:
   * the API serves the setting true only while that is on, and the early check itself finds nothing while it is off).
   */
  private earlyPort(): EarlyPagePort {
    return {
      allowed: async () => this.unconfirmedAsked && this.sdkTakesUnconfirmed && (await this.freshEarlyAddresses()),
      prime: () => this.primeEarlyAddresses(),
      send: (attempt, addresses) => this.emit('unconfirmedAddresses', { attempt, addresses }),
      end: (attempt, outcome) => this.emit('unconfirmedAddressesEnd', { attempt, outcome }),
    };
  }

  /** What the SDK was last told about the mainnet demo: it assumes off until told, so "off" is sent only after "on". */
  private announcedDemo = false;

  /**
   * Tells the SDK whether this app has the mainnet demo on, with its rules (the `mainnetDemo` port event, D428), when
   * it changes: once after the hello, then whenever GET /v1/app changes it. A dev testnet build only: a production
   * build never sends it. The SDK's EVM provider opens its early check for exactly these chains; this vault still
   * decides every request.
   */
  private announceMainnetDemo(): void {
    if (!this.demoBuild || !this.port) return;
    const on = this.mainnetDemo;
    // The prices first, so an SDK that reads them has them when it learns the demo is on. An SDK from 0.10.0 gets the
    // whole book; an older one the book's four-asset view (a 0.9.0 SDK drops any other book), so for it
    // a change to SOL or SUI alone sends nothing unless it moves the book's time (the oldest live price's, which the
    // view carries when one of the four is live).
    if (on) {
      const view = mainnetDemoPricesForSdk(this.mainnetDemoPrices, this.sdkVersion);
      const book = JSON.stringify(view);
      if (book !== this.announcedDemoPrices) {
        this.announcedDemoPrices = book;
        this.emit('mainnetDemoPrices', view);
      }
    } else this.announcedDemoPrices = null;
    if (this.announcedDemo !== on) {
      this.announcedDemo = on;
      this.emit('mainnetDemo', on ? mainnetDemoState(this.sdkVersion, this.demoSonic) : null);
    }
  }

  /**
   * While the demo is on (a dev testnet build only), re-reads GET /v1/app so `hana.mainnetDemo.prices` follows the
   * market: every price refresh on the API, or every minute while only the fixed table could be had.
   */
  private scheduleDemoPriceRefresh(): void {
    if (!this.demoBuild || !this.mainnetDemo || this.demoPriceTimer !== null) return;
    const ms = this.mainnetDemoPrices.atMs === null ? DEMO_PRICE_RETRY_MS : DEMO_PRICE_REFRESH_MS;
    this.demoPriceTimer = this.timers.setTimeout(() => {
      this.demoPriceTimer = null;
      void this.refreshPolicy()
        .catch(() => undefined)
        .then(() => this.scheduleDemoPriceRefresh());
    }, ms);
  }

  /** Whether `request` names a mainnet (D39); false for a request that doesn't parse (approvalSubject refuses it). */
  private static namesMainnet(request: SignRequest): boolean {
    try {
      // NEAR mainnet is never under the demo (D726): refused at once, like any test app mainnet without it.
      const mainnet = mainnetOfRequest(request);
      return mainnet !== null && mainnet.chain !== 'near';
    } catch {
      return false;
    }
  }

  /** A fresh GET /v1/app (one at a time). */
  private refreshPolicy(): Promise<void> {
    this.policyCheck ??= (async () => {
      try {
        this.appConfigPromise = null;
        await this.appConfig();
      } finally {
        this.policyCheck = null;
      }
    })();
    return this.policyCheck;
  }

  // ---- the background read (D62's policy re-check, D680's share check) ----

  /** document.visibilityState, as the host gives it; a host without it counts as shown. */
  private visible(): boolean {
    return this.host.visibility?.() !== 'hidden';
  }

  /**
   * Whether the background timer has work: a policy in force (its re-read runs hidden or shown, as before D680; it only
   * fetches while logged in), or a session with a share in a shown tab. A dormant session has neither (D112: a status
   * read never wakes it), and `'none'` mode has no share.
   */
  private statusReadWanted(): boolean {
    return this.policy !== null || (this.session?.share != null && this.visible());
  }

  /** No activity (`noteStatusActivity`) for STATUS_IDLE_AFTER_MS, on the larger of two clocks (D684, D694). */
  private statusIdle(): boolean {
    return Math.max(this.clock.now() - this.statusActive.at, this.perfNow() - this.statusActive.perf) >= STATUS_IDLE_AFTER_MS;
  }

  /**
   * The background interval now: STATUS_READ_MS, or STATUS_IDLE_READ_MS in an idle tab (D684); after failed reads it
   * doubles from the minute up to STATUS_READ_BACKOFF_MAX_MS (D683), and is never shorter than the idle interval then.
   */
  private statusInterval(): number {
    const base = this.statusIdle() ? STATUS_IDLE_READ_MS : STATUS_READ_MS;
    return Math.max(base, Math.min(STATUS_READ_MS * 2 ** Math.min(this.statusFailures, 8), STATUS_READ_BACKOFF_MAX_MS));
  }

  /** Time since `statusMark`, on the larger of two clocks. */
  private sinceStatusMark(): number {
    return Math.max(this.clock.now() - this.statusMark.at, this.perfNow() - this.statusMark.perf);
  }

  private noteStatusMark(at: number, perf: number): void {
    if (at >= this.statusMark.at) this.statusMark = { at, perf: Math.max(perf, this.statusMark.perf) };
  }

  /**
   * Activity in this tab (D694): any request from the partner page on the port (reads included), and any message from a
   * Hana window this vault opened or answers (the approval, consent, login, export and sharing popups: a person at
   * work). It only sets how often the background read runs: an idle tab reads every STATUS_IDLE_READ_MS, an active one
   * every minute. It never extends a session (the idle limit counts only key requests, D55) and never stands in for
   * the check before a signature or a cached identity token (D682, D692), so a page that sends nothing to slow the reads
   * gains nothing: it can't get a signature without a fresh answer. Leaving the idle state re-arms the timer at once.
   */
  private noteStatusActivity(): void {
    const wasIdle = this.statusIdle();
    this.statusActive = { at: this.clock.now(), perf: this.perfNow() };
    if ((wasIdle || this.statusTimerIdle) && this.statusTimer !== null) {
      this.timers.clearTimeout(this.statusTimer);
      this.statusTimer = null;
      this.armStatusRead();
    }
  }

  /**
   * Arms the background timer for what is left of the interval since the last read (at least STATUS_READ_MIN_MS), if
   * there is work and it isn't armed. Called at start, when a session or its share arrives, after each run, when the
   * tab is shown again, and when an idle tab becomes active.
   */
  private armStatusRead(): void {
    if (this.statusTimer !== null || !this.statusReadWanted()) return;
    this.statusTimerIdle = this.statusIdle();
    const delay = Math.max(STATUS_READ_MIN_MS, this.statusInterval() - this.sinceStatusMark());
    this.statusTimer = this.timers.setTimeout(() => {
      this.statusTimer = null;
      void this.statusRead().then(() => this.armStatusRead());
    }, delay);
  }

  /**
   * One background read, when due: nothing while logged out, dormant or past the session's limits, or when another read
   * answered within the interval. With a policy in force it is the policy's GET /v1/app, which carries the share (one
   * request); without one, the light share read (D690). It changes no activity time and slides nothing (D55, D539): a
   * `'revoked'` share ends the session, anything else leaves it as it was. A failure only backs the timer off.
   */
  private async statusRead(): Promise<void> {
    if (!this.statusReadWanted()) return;
    const s = this.live();
    if (!s) return;
    if (this.sinceStatusMark() < this.statusInterval()) return;
    const at = this.clock.now();
    const perf = this.perfNow();
    let ok: boolean;
    if (s.share && this.visible()) {
      ok = await this.checkShare({ kind: 'live', s, share: s.share }, this.policy !== null);
    } else {
      // A policy's own re-read (a hidden tab, or a session with no share).
      ok = await this.refreshPolicy().then(
        () => true,
        () => false,
      );
    }
    if (!ok) {
      this.statusFailures += 1;
      this.noteStatusMark(at, perf);
    }
    await this.dropEndedConsent();
  }

  /**
   * The tab was hidden or shown (D681). Hidden: the share check pauses (the timer stops unless a policy's re-read needs
   * it). Shown: a check that is due runs at once, else the timer is re-armed for what is left. A page restored from the
   * back/forward cache is shown the same way.
   */
  private onVisibilityChange(): void {
    if (this.visible()) void this.checkRecordKept().catch(() => undefined);
    if (!this.visible()) {
      // D1144: a hidden tab may never be shown again: the approval counts waiting go now.
      this.activityHidden();
      if (!this.statusReadWanted()) {
        this.timers.clearTimeout(this.statusTimer);
        this.statusTimer = null;
      }
      return;
    }
    if (!this.statusReadWanted()) return;
    this.timers.clearTimeout(this.statusTimer);
    this.statusTimer = null;
    // Being shown again is a person at the tab.
    this.statusActive = { at: this.clock.now(), perf: this.perfNow() };
    if (this.sinceStatusMark() >= this.statusInterval()) void this.statusRead().then(() => this.armStatusRead());
    else this.armStatusRead();
  }

  /**
   * The policy an auto-sign may use: one GET /v1/app confirmed within POLICY_FRESH_MS (re-read first when older), or
   * null, and the request then goes to the approval popup. A failed re-read also gives null for this request.
   */
  private async freshPolicy(): Promise<PolicyInForce | null> {
    if (this.policy && !this.policyFresh()) await this.refreshPolicy().catch(() => undefined);
    const policy = this.policy;
    return policy && this.policyFresh() ? policy : null;
  }

  /** The policy was confirmed within POLICY_FRESH_MS, on the larger of two clocks (as `consentConfirmed`). */
  private policyFresh(): boolean {
    return Math.max(this.clock.now() - this.policyCheckedAt, this.perfNow() - this.policyCheckedPerf) < POLICY_FRESH_MS;
  }

  private async jwks(kid: string): Promise<Jwk | null> {
    if (this.o.jwks) return this.o.jwks(kid);
    // D979: a fetch the login started on its way to Google is waited for, not repeated, for at most EARLY_JWKS_WAIT_MS;
    // past that it is dropped and the keys are fetched below, as before (a late answer never replaces that set).
    const early = this.jwksEarly;
    if (early) {
      let timer: unknown;
      const late = await Promise.race([
        early.then(() => false),
        new Promise<boolean>((resolve) => {
          // Real time, not the injected clock: what it races is real I/O (as the pin read's timeout).
          timer = realTimers.setTimeout(() => resolve(true), EARLY_JWKS_WAIT_MS);
        }),
      ]);
      realTimers.clearTimeout(timer);
      if (late && this.jwksEarly === early) this.jwksEarly = null;
    }
    // A set fetched early never stops the unknown-kid refetch: only a set fetched for a token counts as fresh.
    const fresh = this.jwksCache && !this.jwksCache.early && this.deviceNow() - this.jwksCache.at < JWKS_REFETCH_MS;
    const cached = this.jwksCache?.keys.find((k) => k.kid === kid);
    if (cached) return cached;
    if (fresh) return null;
    const fetchFn = this.o.fetch;
    const keys = await fetchGoogleJwks(fetchFn ? (...a) => fetchFn(...a) : undefined);
    this.jwksCache = { keys, at: this.deviceNow(), early: false };
    return keys.find((k) => k.kid === kid) ?? null;
  }

  /**
   * D979: Google's keys fetched while the user is on Google's screen, so the token check that follows has them. Only
   * when the vault holds none and no fetch runs; a failure is dropped (the check fetches as before). The set is the
   * same public JWKS the check fetches; it is used only by `jwks` above, which still refetches for an unknown kid.
   */
  private prefetchJwks(): void {
    if (this.o.jwks || this.jwksCache || this.jwksEarly) return;
    const fetchFn = this.o.fetch;
    const early: Promise<void> = fetchGoogleJwks(fetchFn ? (...a) => fetchFn(...a) : undefined)
      .then(
        (keys) => {
          if (!this.jwksCache) this.jwksCache = { keys, at: this.deviceNow(), early: true };
        },
        () => undefined,
      )
      .finally(() => {
        if (this.jwksEarly === early) this.jwksEarly = null;
      });
    this.jwksEarly = early;
  }

  // ---- port ----

  private emit<E extends PortEventName>(event: E, data: PortEventMap[E]): void {
    this.port?.postMessage({ v: 1, event, data });
  }

  private reply(id: string, result: unknown): void {
    this.port?.postMessage({ v: 1, id, result });
  }

  private replyError(id: string, e: unknown): void {
    this.port?.postMessage({ v: 1, id, error: toProtocolError(e, 'api_unavailable', this.sdkTakesRequestId, this.sdkTakesRejectReason) });
  }

  private async onPortMessage(data: unknown): Promise<void> {
    const request = parsePortRequest(data);
    if (!request) {
      const id = unsupportedMethodId(data);
      if (id !== null && this.claimId(id)) this.replyError(id, new VaultError(ErrorCode.unsupportedMethod, 'Unsupported method'));
      return;
    }
    if (!this.claimId(request.id)) return;
    // Any request from the page is activity for the background read's pace (D694); it extends nothing.
    this.noteStatusActivity();
    // The early layout: from here on a Cancel in the waiting window refuses this request too, if it comes to be asked.
    const arrival = this.approvals?.arrive() ?? null;
    if (arrival) this.arrivals.set(request, arrival);
    // The SDK opened an approval popup for this request in the user's click (D99): hold the launcher for its hello, and
    // close it if the request ends without an approval screen (auto-approved under the policy, or refused).
    const claim = request.popupOpened === true ? (this.approvals?.claim() ?? null) : null;
    // D1019: a sign-out asked for while the vault is still starting (its start-up unlock can wait on the API for
    // seconds) is marked now, in this task: if the page goes away before the start is over, the next load finishes it.
    // If it stays, the logout below runs after the start and ends whatever the unlock brought back.
    if (request.method === 'hana_logout' && this.config.settings.persistence === 'session') this.markSignedOut();
    try {
      await this.started;
      this.reply(request.id, await this.dispatch(request));
    } catch (e) {
      this.replyError(request.id, e);
    } finally {
      claim?.release();
      arrival?.release();
    }
  }

  /** Ids are unique per port: a repeated id is dropped. */
  private claimId(id: string): boolean {
    if (this.seenIds.has(id)) return false;
    if (this.seenIds.size >= SEEN_IDS_MAX) this.seenIds.delete(this.seenIds.values().next().value as string);
    this.seenIds.add(id);
    return true;
  }

  /**
   * Requests that use the key, besides the sign methods: only these count as activity for the in-memory idle limit, and
   * a dormant session is unlocked before them. Reads (hana_status, eth_accounts, stellar_getAddress,
   * hana_autoApproveStatus) neither keep PRK in memory nor wake a dormant session: polling them can't hold the key.
   * A key request refused by a check that needs no key (refuseEarly) doesn't count either, and neither does an auto-
   * approve consent request answered from a consent already in force (sweep VAUL-1, D112).
   */
  private static readonly KEY_METHODS: ReadonlySet<string> = new Set(['hana_export', 'hana_revokeOtherDevices', 'hana_requestAutoApprove']);

  private async dispatch(r: PortRequest): Promise<unknown> {
    const usesKey = isSignMethod(r.method) || Vault.KEY_METHODS.has(r.method);
    if (usesKey) {
      await this.refuseEarly(r);
      if (r.method === 'hana_requestAutoApprove') {
        // Counts as activity only when it shows the consent screen (requestAutoApprove); one already in force that a
        // dormant session knows of is answered without waking it.
        const known = this.dormantConsentInForce();
        if (known) return known;
      } else {
        this.noteActivity();
      }
      // A tab that missed a logout's broadcast (frozen, in the back/forward cache) must not sign on, nor wake a dormant
      // session whose record is gone or another session's (D949).
      await this.checkRecordKept();
      await this.wake();
      await this.checkRecordKept();
    } else if (r.method === 'hana_identityToken') {
      // Nor mint identity tokens on it: it answers as logged out instead.
      await this.checkRecordKept().catch(() => undefined);
    }
    // A sponsored action has its own flow (D855): its subject comes from the API's prepare answer and the build.
    if (r.method === 'evm_sendSponsored') return this.sendSponsored(r);
    const sign = isSignMethod(r.method);
    if (sign) return this.sign(r as SignRequest);
    switch (r.method) {
      case 'hana_status':
        return this.statusResult();
      case 'hana_login':
        return this.login(r.params?.popupBlocked === true, {
          ...(r.params?.method ? { method: r.params.method } : {}),
          ...(r.params?.emailHint ? { emailHint: r.params.emailHint } : {}),
        });
      case 'hana_cancelLogin':
        if (this.pending) this.abortPending(this.pending.popupBlocked ? new VaultError('popup_blocked', 'The sign-in window was blocked') : new VaultError('login_cancelled', 'The sign-in was cancelled'));
        return null;
      case 'hana_signinNudge':
        return this.signinNudge();
      case 'hana_signEarly':
        return this.signEarly(r);
      case 'hana_logout':
        await this.logout();
        return null;
      case 'hana_export':
        return this.startExport(r.params.chain);
      case 'hana_revokeOtherDevices':
        return this.revokeOtherDevices();
      case 'stellar_getAddress': {
        const a = this.addresses();
        if (!a) throw notLoggedIn();
        return { address: a.stellar } satisfies PortResultMap['stellar_getAddress'];
      }
      case 'eth_accounts': {
        const a = this.addresses();
        return a ? [a.evm] : [];
      }
      case 'hana_requestAutoApprove':
        return this.requestAutoApprove(r);
      case 'hana_autoApproveStatus':
        return this.autoApproveStatusResult();
      case 'hana_revokeAutoApprove':
        await this.revokeAutoApprove();
        return null;
      case 'hana_identityToken':
        // Silent tier, as hana_status: the session key but never PRK, no approval, and not activity (no wake, no idle
        // restart), so a background tab refreshing its token can't keep the session or the key alive (D55, D112).
        return this.identityToken(r.params?.maxAgeMs);
      case 'hana_account':
        // Silent tier too: one chain view, no key.
        return this.account();
      case 'hana_linkAccount':
        return this.linkAccount(r.params.method, r.params.popupBlocked === true);
      case 'hana_requestEmailSharing':
        return this.requestEmailSharing(r.params?.popupBlocked === true);
      case 'hana_unconfirmedAddresses': {
        // Instant sign-in: the page's own layer. Kept for the port's life; whether anything is ever sent is decided at
        // each sign-in (earlyPort). An SDK too old to read the events says no at once and is never recorded as asking;
        // the answer is the env's and the app's switches together (earlySwitches' `page`), fresh.
        if (!this.sdkTakesUnconfirmed) return { enabled: false } satisfies PortResultMap['hana_unconfirmedAddresses'];
        this.unconfirmedAsked = true;
        return { enabled: await this.freshEarlyAddresses() } satisfies PortResultMap['hana_unconfirmedAddresses'];
      }
      default:
        throw new VaultError(ErrorCode.unsupportedMethod, 'Unsupported method');
    }
  }

  // ---- login ----

  private newPending(mode: LoginMode, popupBlocked: boolean, request: LoginRequest = {}): PendingLogin {
    // Instant sign-in: the replaced sign-in's unconfirmed addresses are void before anything of the new one is said.
    this.pending?.display?.close('failure');
    this.abortPending(new VaultError('login_cancelled', 'A newer sign-in replaced this one'));
    this.shareSheet?.cancel();
    this.continueIntent?.remove();
    this.continueIntent = null;
    this.pendingLink?.abort(new VaultError('login_cancelled', 'A sign-in replaced this one'));
    for (const l of this.leavingLinks) l.abort(new VaultError('login_cancelled', 'A sign-in replaced this one'));
    // D990: the replaced sign-in's card (its loading words, or a failure's "Try again") goes.
    this.signinCard?.dispose();
    const card = new SigninCard(this.launcher, this.timers, {
      retry: () => this.retrySignIn(),
      // D1009: nothing while the wallet loads for a page whose SDK joins and waits; the one line for any other.
      quiet: this.sdkQuietSignin,
      // Piece 2: an approval window waiting for this sign-in is told when the slow threshold passes.
      slowed: () => this.signinEnded(pending, 'slow'),
      mark: this.o.earlyMark ?? defaultEarlyMark,
      // A failure card's time counts only while the tab is on show.
      visible: () => this.visible(),
    });
    this.signinCard = card;
    this.signingWaitedOnSignin = false;
    const pending = new PendingLogin(
      this.loginContext(
        (stage: LoginStage) => {
          if (stage === 'chain') this.loadingLogins.add(pending);
          // D982: instant sign-in's two stages only to an SDK that knows them (an older one would drop the message).
          // Piece 6: `passkey` only to an SDK that takes passkeys (the only one ever offered one).
          if (stage === 'passkey' && !sdkTakesPasskey(this.sdkVersion)) return;
          if (this.pending === pending && (!EARLY_LOGIN_STAGES.includes(stage) || this.sdkTakesUnconfirmed)) this.emit('loginProgress', { stage });
        },
        {
          // D990: the window left after the `leave` notice: the wallet is loading (D1009: an old SDK's page gets the
          // one-line card, a new one nothing). The card itself knows whether the sign-in is still going (an ended or
          // replaced sign-in's card ignores it).
          windowLeft: () => {
            if (card.loading) return;
            card.left();
            if (card.loading) this.windowLeftAt.set(pending, this.perfNow());
          },
          // D990: the vault wrote `leave`: a failure from now on shows in the card, even before the window says it left.
          windowReleased: () => card.released(),
        },
      ),
      mode,
      popupBlocked,
      request,
    );
    this.signinCards.set(pending, card);
    this.pending = pending;
    // After the PendingLogin: it has already taken the answer it runs on (its step 2 reads `appConfig()` before its
    // first await), so the re-read below is never what it waits for.
    this.reReadForSignin();
    return pending;
  }

  /**
   * D990: staff's early-close switch reaches a page already open. A sign-in that starts from a settled GET /v1/app
   * answer POLICY_FRESH_MS old or more (on the larger of two clocks) re-reads it now, in the background: one request,
   * never awaited, a failure ignored (the saved answer stays, and is what any sign-in meanwhile runs on). The sign-in keeps its step-2 answer for everything; only `leaveAtChain` (and its
   * banners read) takes the newest answer at the chain step (`earlyCloseNow`), the earlier one if this read failed or
   * hasn't answered; and D995's sign-in step 4 takes it the same way when Google's token arrives and again when it
   * decides (`lateMatchNow`), so staff's `late-match:off` reaches an open page too. The answer updates the vault's own state as the background read does. No re-read while a read is
   * in flight (the instant sign-in's early read included), or when none settled (the sign-in's own read is then the
   * fresh one).
   */
  private reReadForSignin(): void {
    const s = this.appSettled;
    // Not beside the instant sign-in's early read either (`primeEarlyAddresses`): that read is this sign-in's fresh
    // one, and two reads of their own at once could leave the newest answer unsaved, which would stop every later
    // sign-in's re-read at the guard above.
    if (!s || this.appConfigPromise !== s.p || this.policyCheck || this.signinReRead || this.earlyPrimeRead) return;
    if (Math.max(this.clock.now() - s.at, this.perfNow() - s.sent) < POLICY_FRESH_MS) return;
    // A read of its own, not `refreshPolicy()`: the saved answer stays what `appConfig()` gives while it runs, so a
    // sign-in started meanwhile (a cancel and a click again, "Try signing in again") runs at once on the saved answer,
    // never on this read (which could hang for STATUS_READ_TIMEOUT_MS or end in a 429, final at a sign-in's step 2).
    // Its answer is applied as it lands (the newest early close for `earlyCloseAt`); it becomes the saved answer only
    // if it succeeded, the saved answer is still the one it started from (no other read began) and no newer answer
    // settled. A failure changes nothing.
    const p = this.readApp();
    this.signinReRead = p;
    void p
      .then(
        () => {
          if (this.appConfigPromise === s.p && this.appSettled?.p === p) this.appConfigPromise = p;
        },
        () => undefined,
      )
      .finally(() => {
        if (this.signinReRead === p) this.signinReRead = null;
      });
  }

  private loginContext(progress: (stage: LoginStage) => void, card: Pick<LoginContext, 'windowLeft' | 'windowReleased'> = {}): LoginContext {
    return {
      ...card,
      env: this.env,
      config: this.config,
      parentOrigin: this.parentOrigin!,
      ...(this.frame ? { frame: this.frame } : {}),
      persistence: this.persistence,
      api: this.api!,
      near: this.near!,
      issuer: this.issuer,
      clock: this.clock,
      timers: this.timers,
      jwks: (kid) => this.jwks(kid),
      prefetchJwks: () => this.prefetchJwks(),
      appConfig: () => this.appConfig(),
      appRtt: (app) => this.appRtts.get(app),
      earlyCloseNow: () => this.earlyCloseRead?.on ?? null,
      lateMatchNow: () => this.lateMatchRead?.on ?? null,
      oneWalletNow: () => this.oneWalletRead?.on ?? null,
      otherApps: () => this.otherAppsForWindow(),
      parentWindow: this.host.parent,
      progress,
      // A cancel or removal was relayed: this tab's list and the app's other tabs' lists are read afresh.
      linksChanged: () => {
        this.dropAccountCache();
        this.channel?.postMessage({ v: 1, t: 'links' });
      },
      // A banner's Cancel or Remove in the login popup (spec "Notices"): the partner hears it, and the snapshot follows.
      linkRemoved: (provider) => {
        if (provider !== 'google' && provider !== 'email') return;
        this.reportLinkChange(provider, 'removed', null);
        void this.account(true).catch(() => undefined);
      },
      // Piece 6-4: a passkey wallet's later backup was added after the sign-in (pending): the partner hears it.
      linkAdded: (provider, effectiveAtMs) => {
        if (provider !== 'google' && provider !== 'email') return;
        this.reportLinkChange(provider, 'pending', effectiveAtMs);
        void this.account(true).catch(() => undefined);
      },
      // Piece 6-4 (passkey-spec.md 6.3 E): the later backup is never offered while a signing call waits for the wallet.
      signingWaits: () => this.windowWaitsFor !== null || this.signingWaitedOnSignin,
      signupLinkOn: () => this.signupLinkOn(),
      flow: this.o.loginFlow ?? 'combined',
      ...(this.sdkVersion !== null ? { sdk: this.sdkVersion } : {}),
      perfNow: this.perfNow,
      // D990: the sign-in's own marks (`hana-early:leave-timed-out`).
      mark: this.o.earlyMark ?? defaultEarlyMark,
      pins: this.rootPins(),
      ...(this.o.googleEmailFlow ? { googleEmailFlow: this.o.googleEmailFlow } : {}),
      ...(this.o.popupWatch ? { popupWatch: this.o.popupWatch } : {}),
      early: { page: this.earlyPage, ...(this.o.earlyObserver ? { observer: this.o.earlyObserver } : {}), ...(this.o.earlyMark ? { mark: this.o.earlyMark } : {}), ...(this.o.earlyTrack ? { track: this.o.earlyTrack } : {}) },
      earlyPort: this.earlyPort(),
    };
  }

  /**
   * D263: the account root each identity last opened on this device, in this app's record store (an app that keeps the
   * wallet across reloads) and this frame's memory (every app). Pins outlive logouts: they exist to notice a root that
   * changes between sessions.
   */
  private rootPins(): RootPins {
    const key = (ik: string) => rootPinKey(this.env.signer, this.config.appId, this.config.scopeId, ik);
    const wordKey = (ik: string) => memberLinkKey(this.env.signer, this.config.appId, this.config.scopeId, ik);
    const word = async (ik: string): Promise<MemberWord | null> => {
      // This page's own copy is trusted only when it says "forgotten" (stricter: the sign-in waits). A word is read
      // from the store, so another tab's forgetting counts here too; the copy is the word only without a store.
      const mem = this.memoryWords.get(ik);
      if (mem === null || (mem !== undefined && 'used' in mem)) return null;
      const store = this.store;
      return store ? parseMemberWord(await store.get(wordKey(ik))) : (mem ?? null);
    };
    const setWord = async (ik: string, w: MemberWord | null): Promise<void> => {
      this.memoryWords.set(ik, w);
      if (w) await this.store?.put(wordKey(ik), { v: 1, t: 'member-link', root: w.root, linkId: w.linkId, how: w.how });
      else await this.store?.delete(wordKey(ik));
    };
    // Confirm or forget: the word is replaced by one sign-in's marker, and only if it is still the very word that
    // sign-in was judged on (the same root, link and `silent`), read and written in one transaction: another tab's
    // forgetting, or its newer word, that landed since this sign-in read the word makes it false (and so does a
    // store that refuses, by rejecting): the caller then does not go ahead. The word is written back only over that
    // very marker, the same way, so a confirmation that comes late never undoes anything newer.
    const sameWord = (a: MemberWord | null, b: MemberWord): boolean => a !== null && a.root === b.root && a.linkId === b.linkId && a.how === b.how;
    const isUsed = (m: MemberWord | null | { used: string } | undefined, nonce: string): boolean => m !== undefined && m !== null && 'used' in m && m.used === nonce;
    const useWord = async (ik: string, nonce: string, w: MemberWord): Promise<boolean> => {
      const store = this.store;
      const mem = this.memoryWords.get(ik);
      // This page already forgot it, or another sign-in of this page holds a marker.
      if (mem === null || (mem !== undefined && 'used' in mem)) return false;
      if (!store) {
        if (mem === undefined || !sameWord(mem, w)) return false;
        this.memoryWords.set(ik, { used: nonce });
        return true;
      }
      const written = await store.putIf(wordKey(ik), (v) => sameWord(parseMemberWord(v), w), { v: 1, t: 'member-link-used', nonce });
      // Whatever happened in this page meanwhile, it now holds no word: the marker, or "forgotten".
      this.memoryWords.set(ik, written ? { used: nonce } : null);
      return written;
    };
    const confirmWord = async (ik: string, nonce: string, w: MemberWord): Promise<boolean> => {
      const store = this.store;
      if (!store) {
        const mine = isUsed(this.memoryWords.get(ik), nonce);
        if (mine) this.memoryWords.set(ik, w);
        return mine;
      }
      const written = await store.putIf(wordKey(ik), (v) => isMemberLinkUsed(v, nonce), { v: 1, t: 'member-link', root: w.root, linkId: w.linkId, how: w.how });
      // This page's copy follows only its own marker, as it is now (read after the wait): a newer state set here
      // meanwhile stays.
      if (written && isUsed(this.memoryWords.get(ik), nonce)) this.memoryWords.set(ik, w);
      return written;
    };
    return {
      get: async (ik) => {
        const mem = this.memoryPins.get(ik);
        if (mem) return mem;
        const store = this.store;
        return store ? parseRootPin(await store.get(key(ik))) : null;
      },
      set: async (ik, root) => {
        this.memoryPins.set(ik, root);
        await this.store?.put(key(ik), { v: 1, t: 'root-pin', root });
        // D1043: a word remembered for another root goes with the pin that named it.
        const w = await word(ik);
        if (w && w.root !== root) await setWord(ik, null);
      },
      // D982: memory first, synchronously before any await (MemberRemove doesn't wait for the store), then this app's
      // record store; another app's pin has another key and stays. D1043: the remembered word goes with it.
      delete: async (ik) => {
        this.memoryPins.delete(ik);
        this.memoryWords.set(ik, null);
        await Promise.all([this.store?.delete(key(ik)), this.store?.delete(wordKey(ik))]);
      },
      word,
      setWord,
      useWord,
      confirmWord,
    };
  }

  // ---- the wallet's sign-in methods (build plan batches 7 and 8b) ----

  /** The path of the session, live or dormant, or null. */
  private sessionPath(): string | null {
    return this.live()?.path ?? this.liveDormant()?.path ?? null;
  }

  /**
   * hana_account: the wallet's sign-in methods from `get_account` on the vault's own RPC (its root, from the session's
   * path, and its members; no sub, no address). Reports what changed since the last read as `linkChanged`. A partner's
   * calls share one read for ACCOUNT_CACHE_MS (W-L4: a page that polls it can't turn each poll into an RPC call);
   * the vault's own reads after a login, a link or a banner's action are `fresh`. A fresh read drops the cached answer
   * as it starts: the change it follows has happened, so a partner call meanwhile waits for this read (and gets its
   * error if it fails) rather than the list from before. Only the newest read fills the cache, and only its result
   * is compared with the last one for `linkChanged` (an older read that ends later would report a change backwards).
   * A link change relayed in this tab or another of the app (`links`) drops the cache and the read in flight.
   */
  private async account(fresh = false): Promise<AccountResult> {
    const path = this.sessionPath();
    if (!path) throw notLoggedIn();
    const copy = (r: AccountResult): AccountResult => ({
      methods: r.methods.map((m) => ({ ...m })),
      ...(r.passkeyRemoval !== undefined ? { passkeyRemoval: r.passkeyRemoval === null ? null : { ...r.passkeyRemoval } } : {}),
    });
    const cached = this.accountCache;
    const now = this.deviceNow();
    if (!fresh && cached && cached.path === path && now - cached.atMs >= 0 && now - cached.atMs < ACCOUNT_CACHE_MS) return copy(cached.result);
    const inFlight = this.accountRead;
    if (!fresh && inFlight && inFlight.path === path && inFlight.keep) return copy(await inFlight.read);
    if (fresh) this.accountCache = null;
    const read = this.readAccount(path);
    this.accountRead = { path, read, keep: true };
    try {
      const result = await read;
      // A read that a newer one replaced (it started before a change) answers its own callers but isn't kept, and
      // says nothing to the partner: the newest read's result alone is compared with the last.
      const newest = this.accountRead?.read === read ? this.accountRead : null;
      if (newest) {
        this.noteMethods(path, result.methods);
        if (newest.keep) this.accountCache = { path, atMs: this.deviceNow(), result: copy(result) };
      }
      return copy(result);
    } finally {
      if (this.accountRead?.read === read) this.accountRead = null;
    }
  }

  private async readAccount(path: string): Promise<AccountResult> {
    const root = pathOwner(path);
    const takesPasskey = sdkTakesPasskey(this.sdkVersion);
    const passkeyRoot = root?.provider === 'passkey';
    // Piece 6: a passkey wallet's methods only to an SDK that takes passkeys (no other ever holds such a session).
    if (!root || !this.near || (passkeyRoot && !takesPasskey)) throw new VaultError('api_unavailable', 'This wallet’s sign-in methods can’t be read');
    let view;
    try {
      // Piece 6-3: a passkey wallet's account (its methods and its removal) on both providers, refused when they
      // differ, as the vault reads everything about a passkey; any other wallet's as before.
      view = passkeyRoot ? await readPasskeyAccount(this.near.independent(), this.config.scopeId, root.sub) : await this.near.account(this.config.scopeId, root.provider, root.sub);
    } catch {
      throw new VaultError('api_unavailable', 'Could not read the wallet’s sign-in methods on NEAR', { reason: 'identity_unchecked' });
    }
    // The session may have ended meanwhile.
    if (this.sessionPath() !== path) throw notLoggedIn();
    const methods: AccountMethod[] = [{ provider: root.provider as LoginMethod, status: 'active', effectiveAtMs: null, root: true }];
    const now = this.clock.now();
    if (view && view.root.provider === root.provider && view.root.sub === root.sub) {
      for (const m of view.members) {
        if (m.provider !== 'google' && m.provider !== 'email') continue;
        // A pending member past its time is active on its next login (lazy activation): report it as active.
        const active = m.active || m.effectiveAtMs <= now;
        methods.push({ provider: m.provider, status: active ? 'active' : 'pending', effectiveAtMs: m.effectiveAtMs, root: false });
      }
    }
    // Piece 6-3: `passkeyRemoval` only to an SDK that takes passkeys (an older one refuses an answer with the key):
    // null for every wallet not made with a passkey.
    if (!takesPasskey) return { methods };
    const own = view !== null && passkeyRoot && view.root.provider === root.provider && view.root.sub === root.sub;
    return { methods, passkeyRemoval: own ? passkeyRemovalOf(view as NonNullable<typeof view>, this.config.scopeId) : null };
  }

  /**
   * The wallet's sign-in methods changed (a link change this tab relayed, or another tab's `links`): the cached list is
   * dropped and the read in flight, which may have started before the change, is neither joined nor cached. Nothing is
   * read here: the next hana.account() reads the chain. `links` carries no data, so another tab can only clear this.
   */
  private dropAccountCache(): void {
    this.accountCache = null;
    if (this.accountRead) this.accountRead = { ...this.accountRead, keep: false };
  }

  /**
   * A change the vault made itself (a link, a banner's Cancel or Remove): reported now, and written into the snapshot
   * of the session's wallet, so the fresh read that follows doesn't report it a second time. A snapshot of another
   * wallet, or none yet, is left alone (the next read compares from scratch).
   */
  private reportLinkChange(provider: LoginMethod, status: 'active' | 'pending' | 'removed', effectiveAtMs: number | null): void {
    this.emit('linkChanged', { provider, status, effectiveAtMs });
    const seen = this.methodsSeen;
    if (!seen || seen.path !== this.sessionPath()) return;
    const others = seen.methods.filter((m) => m.root || m.provider !== provider);
    this.methodsSeen = { path: seen.path, methods: status === 'removed' ? others : [...others, { provider, status, effectiveAtMs, root: false }] };
  }

  /** Emits `linkChanged` for every method added, activated or removed since the last snapshot of this wallet. */
  private noteMethods(path: string, methods: AccountMethod[]): void {
    const before = this.methodsSeen?.path === path ? this.methodsSeen.methods : null;
    this.methodsSeen = { path, methods };
    const members = methods.filter((m) => !m.root);
    if (!before) {
      // First read in this session: partners must show pending methods (spec "Notices"); the login's own new link was
      // reported with its result.
      const fresh = this.freshLink;
      this.freshLink = null;
      for (const m of members) if (m.status === 'pending' && m.provider !== fresh) this.emit('linkChanged', { provider: m.provider, status: 'pending', effectiveAtMs: m.effectiveAtMs });
      return;
    }
    const old = before.filter((m) => !m.root);
    for (const m of members) {
      const was = old.find((o) => o.provider === m.provider);
      if (!was || was.status !== m.status) this.emit('linkChanged', { provider: m.provider, status: m.status, effectiveAtMs: m.effectiveAtMs });
    }
    for (const o of old) if (!members.some((m) => m.provider === o.provider)) this.emit('linkChanged', { provider: o.provider, status: 'removed', effectiveAtMs: null });
  }

  /**
   * hana_linkAccount (spec "Explicit linking"): the login popup, opened by the SDK in the click (or by the vault's
   * launcher), signs in the new method and then the wallet's own; the vault relays `link_identity`. The link is pending
   * for `change_delay_ms`.
   */
  private async linkAccount(method: TokenLoginMethod, popupBlocked: boolean): Promise<PortResultMap['hana_linkAccount']> {
    const s = this.live() ?? null;
    const path = s?.path ?? this.liveDormant()?.path ?? null;
    if (!path) throw notLoggedIn();
    if (this.pending || this.pendingLink) throw new VaultError('busy', 'A sign-in is already running');
    const ctx = this.loginContext(() => undefined);
    // Passkey linking piece 4 (6.3 E): a passkey wallet's backup is never added while a signing call of the page waits
    // for the wallet: a sign-in it waits for, or an approval request waiting or on show. (A sign-in's own flag, which
    // stays set for that session, is not this.)
    ctx.signingWaits = () => this.windowWaitsFor !== null || (this.approvals?.pending ?? 0) > 0;
    const credentialId = s && s.path === path ? (s.passkeyCredentialId ?? null) : null;
    const task = new PendingLink(ctx, popupBlocked ? 'vault' : 'partner', popupBlocked, { method, path, credentialId });
    this.pendingLink = task;
    let intent: LauncherHandle | null = null;
    // Failed, its window showing why: not running any more (another call may start), still ended by a sign-out.
    task.onWindowShows = () => {
      if (this.pendingLink === task) this.pendingLink = null;
      this.leavingLinks.add(task);
      intent?.remove();
      intent = null;
    };
    if (popupBlocked) {
      intent = this.launcher.push('Add a sign-in method in Journear Passport', () => {
        if (task.aborted) return;
        const popup = this.host.open(`${this.env.authOrigin}/login?from=vault`, `hana-login-${randomHex128()}`, LOGIN_FEATURES);
        if (!popup) return;
        task.popup = popup;
        intent?.remove();
        intent = null;
      });
    }
    try {
      const made = await task.done;
      this.reportLinkChange(made.provider, made.status, made.effectiveAtMs);
      void this.account(true).catch(() => undefined);
      return { provider: made.provider, status: made.status, effectiveAtMs: made.effectiveAtMs };
    } finally {
      intent?.remove();
      if (this.pendingLink === task) this.pendingLink = null;
      this.leavingLinks.delete(task);
    }
  }

  /**
   * Quiet sign-in piece 2 (D1009): what a partner-opened approval window with nothing to show is told at its hello.
   * While the pending sign-in is loading the wallet (its `chain` step began, which is what the SDK counts) the window
   * waits for that sign-in and no other: `signinEnded` moves it on only for the same one.
   */
  private signinWaitFor(): 'loading' | 'slow' | null {
    const pending = this.pending;
    if (!pending || pending.aborted || !this.loadingLogins.has(pending)) return null;
    // Only where there is no wallet yet. A sign-in started over a live session (a page speaking the port itself can
    // do that; the SDK's login() resolves at once when signed in) changes nothing for approval windows: that session
    // still signs, its requests are drawn with its own account as before, and no window waits for the newer sign-in.
    if (this.live()) return null;
    this.cardWindowGone(pending);
    this.windowWaitsFor = pending;
    this.signingWaitedOnSignin = true;
    return this.signinCards.get(pending)?.isSlow ? 'slow' : 'loading';
  }

  /**
   * Aborts the pending sign-in (a cancel, a newer sign-in, a sign-out). Quiet sign-in (D1009): an approval window that
   * waited for it closes now, not when the aborted sign-in's last request comes back.
   */
  private abortPending(err: VaultError): void {
    const pending = this.pending;
    if (!pending) return;
    pending.abort(err);
    this.signinEnded(pending, 'failed');
  }

  /** The sign-in `pending` got slow, finished or failed: the approval window waiting for it (if any) hears it. */
  private signinEnded(pending: PendingLogin, to: 'slow' | 'done' | 'failed'): void {
    if (this.windowWaitsFor === pending) {
      if (to !== 'slow') this.windowWaitsFor = null;
      this.approvals?.signinChanged(to);
    }
    if (to !== 'slow') this.earlyMessages.get(pending)?.signin(to === 'done' ? 'ready' : 'ended');
  }

  /**
   * hana_signEarly: a message handed over while this vault's sign-in loads the wallet (only with the build's early
   * layout on). Taken once per sign-in, and only when it can be shown before there is an account (vault/early-message.ts);
   * anything else is answered `wait`, and the page asks as usual later. Taken, the approvals show this vault's own copy to
   * the window waiting for that sign-in; nothing is asked or signed. When that sign-in finishes, the copy goes through
   * `dispatch` as the page's own request would have: every check, the approval, the signature. It ends with the sign-in.
   */
  private async signEarly(r: Extract<PortRequest, { method: 'hana_signEarly' }>): Promise<EarlySignResult> {
    const pending = this.pending;
    const arrival = this.arrivals.get(r);
    if (!arrival || !pending || pending.aborted || !this.loadingLogins.has(pending) || this.live() || this.earlyMessages.has(pending)) return { wait: true };
    const message = earlyMessage(r.params);
    const held = message && this.approvals?.holdMessage(message.kind, message.bytes, arrival);
    if (!message || !held) return { wait: true };
    this.earlyMessages.set(pending, held);
    try {
      const outcome = await held.outcome;
      if (outcome === 'ended') throw new VaultError(ErrorCode.unauthorized, 'The sign-in ended before the wallet was ready', { reason: 'signin_ended' });
      if (outcome !== 'ready') throw notApproved(outcome);
      const s = this.live();
      if (!s) throw sessionEnded(null);
      const request = message.request(r.id, s.addresses);
      this.arrivals.set(request, arrival);
      return { method: request.method, result: await this.dispatch(request) } as EarlySignResult;
    } finally {
      held.release();
    }
  }

  /**
   * Quiet sign-in piece 1 (D1009): the page asked to sign in again while a sign-in may be running (the SDK joins it
   * instead of replacing it), or (piece 2) a signing call waits with no window. Answers whether this vault's sign-in
   * is past its window; while the wallet loads the card says "Almost ready…" from now (piece 3: for a new SDK's page
   * this is the first thing it shows). Never starts, ends or changes a sign-in, and says nothing the page isn't told already (the
   * card's label is fixed words).
   */
  private signinNudge(): PortResultMap['hana_signinNudge'] {
    const pending = this.pending;
    const card = pending ? this.signinCards.get(pending) : undefined;
    if (!pending || !card || pending.aborted) return { loading: false };
    // Past the window: the vault let it go (`leave`) or it has left; or, where there is no follow-up channel and so
    // never a `leave`, the window closed itself after it relayed the token (the card draws nothing for that one).
    if (!card.pastWindow && !pending.windowClosedItselfAfterToken) return { loading: false };
    this.cardWindowGone(pending, true);
    card.nudge();
    return { loading: true };
  }

  /**
   * Where there is no follow-up channel the vault never writes `leave` and the window never says it left: it closes
   * itself after it relayed the token, and the card would stay waiting for a window that is gone (a nudge would draw
   * nothing, the slow threshold would never start, a failure would draw no card). Once something waits on this
   * sign-in (a nudge, an approval window) the card is told the window left, as `left` tells it elsewhere.
   */
  private cardWindowGone(pending: PendingLogin, nudged = false): void {
    const card = this.signinCards.get(pending);
    if (card && !card.pastWindow && pending.windowClosedItselfAfterToken) card.left(nudged);
  }

  /** Opens `/login?from=vault` inside a launcher click and hands the window to the pending login. */
  private openLoginPopup(pending: PendingLogin): boolean {
    if (pending.aborted) return true;
    const popup = this.host.open(`${this.env.authOrigin}/login?from=vault`, `hana-login-${randomHex128()}`, LOGIN_FEATURES);
    if (!popup) return false;
    pending.popup = popup;
    return true;
  }

  private async login(popupBlocked: boolean, request: LoginRequest = {}): Promise<LoginResult> {
    const pending = this.newPending(popupBlocked ? 'vault' : 'partner', popupBlocked, request);
    let intent: LauncherHandle | null = null;
    if (popupBlocked) {
      intent = this.launcher.push('Sign in with Journear Passport', () => {
        if (this.openLoginPopup(pending)) {
          intent?.remove();
          intent = null;
        }
      });
    }
    try {
      return await this.finishLogin(pending);
    } catch (e) {
      if (e instanceof VaultError && e.code === 'session_consumed') this.offerContinue();
      throw e;
    } finally {
      intent?.remove();
      if (this.pending === pending) this.pending = null;
    }
  }

  /**
   * D990: the card's "Try again" or "Sign in again", in the frame's trusted click: a fresh sign-in in vault mode,
   * its window opened in that click (as "Continue signing in"). A blocked window offers "Continue signing in".
   */
  private retrySignIn(): void {
    const pending = this.newPending('vault', false);
    if (!this.openLoginPopup(pending)) {
      pending.abort(new VaultError('login_cancelled', 'The sign-in window was blocked'));
      if (this.pending === pending) this.pending = null;
      this.offerContinue();
      return;
    }
    void this.finishLogin(pending)
      .catch((e: unknown) => {
        if (e instanceof VaultError && e.code === 'session_consumed') this.offerContinue();
      })
      .finally(() => {
        if (this.pending === pending) this.pending = null;
      });
  }

  /** session_consumed: a "Continue signing in" launcher, whose click starts a fresh login in vault mode. */
  private offerContinue(): void {
    this.continueIntent?.remove();
    const intent = this.launcher.push('Continue signing in', () => {
      const pending = this.newPending('vault', false);
      if (!this.openLoginPopup(pending)) {
        pending.abort(new VaultError('login_cancelled', 'The sign-in window was blocked'));
        if (this.pending === pending) this.pending = null;
        this.offerContinue();
        return;
      }
      void this.finishLogin(pending)
        .catch((e: unknown) => {
          if (e instanceof VaultError && e.code === 'session_consumed') this.offerContinue();
        })
        .finally(() => {
          if (this.pending === pending) this.pending = null;
        });
    });
    this.continueIntent = intent;
  }

  /**
   * Waits for the pending login, switches the vault to the new session and reports it. In 'session' mode the share and
   * record are made afterwards, in the background (D79): the partner gets its addresses one `POST /v1/vault/shares`
   * sooner, and a failure there only means the next reload needs a full login.
   */
  private async finishLogin(pending: PendingLogin): Promise<LoginResult> {
    try {
      return await this.finishLoginInner(pending);
    } catch (e) {
      // D982 piece 4a: a sign-in that fails after the key arrived ends its early part as a failure (the page discards).
      pending.earlyFailed(e);
      // Instant sign-in: a page that had unconfirmed addresses hears `discard` before the sign-in's error.
      pending.display?.close('failure');
      // D990: a window that has left can't say it: the card does ("Sign-in didn't finish", "Sign-in stopped").
      // Passkey piece 6-5b: a session the contract cut off (a sign-in of the wallet was removed) has its own card.
      this.signinCards.get(pending)?.failed(e instanceof VaultError ? String(e.code) : 'api_unavailable', e instanceof VaultError ? e.data?.reason : undefined);
      // Quiet sign-in (D1009): an approval window that waited for this sign-in closes; the card above says why.
      this.signinEnded(pending, 'failed');
      throw e;
    }
  }

  private async finishLoginInner(pending: PendingLogin): Promise<LoginResult> {
    // D1026: an abort (a sign-out, the page's cancel, a newer sign-in, the time limit) ends the sign-in for the page at
    // once, not when its last request comes back: POST /v1/login doesn't take the abort, and a page that signed out
    // meanwhile would go on looking signed in ("Almost ready…") until it answers. Nothing of it is kept either way.
    let success: LoginSuccess;
    try {
      success = await Promise.race([pending.done, pending.whenAborted]);
    } catch (e) {
      // A key that still comes (the abort fell after the sign-in's last check) is zeroed, never used.
      if (pending.aborted) void pending.done.then((late) => late.prk.fill(0), () => undefined);
      throw e;
    }
    if (pending.aborted) {
      success.prk.fill(0);
      throw pending.abortedWith ?? new VaultError('login_cancelled', 'A newer sign-in replaced this one');
    }
    const persistence = this.persistence;
    // The app keeps the wallet across reloads but this browser's storage can't: say so with the result too.
    const warning: 'storage_unavailable' | undefined = this.storageBroken ? 'storage_unavailable' : undefined;
    const timings = success.timings;
    const previous = this.session;
    // A new login replaces the app's session on this device: this tab's previous share is revoked now, and the share
    // of the record the new one overwrites (another tab's login) once it is overwritten (persistLogin). The tabs still
    // holding them are told to drop them.
    if (previous) this.endSession(false);
    const revoked: Uint8Array[] = [];
    if (previous?.share) {
      // Its consent ends with the share: the API's status read sees that from the share row.
      revoked.push(Uint8Array.from(previous.share.shareId));
      // The other tabs on it were signed out by this sign-in (D695).
      this.broadcastRevoked(previous.share.shareId, true);
      void this.revokeDetached({ keyPair: previous.keyPair, share: { ...previous.share } }).catch(() => undefined);
    } else if (previous?.consent?.consentId) {
      // 'none' mode has no share to end its consent with.
      this.sendConsentRevoke({ keyPair: previous.keyPair, sessionPk: previous.sessionPk, share: null }, previous.consent.consentId);
    }
    const s: Session = {
      prk: success.prk,
      addresses: { stellar: success.addresses.stellar, evm: success.addresses.evm, near: success.addresses.near, ...this.solanaOf(success.prk) },
      expiresAtMs: success.expiresAtMs,
      path: success.path,
      sessionPk: success.sessionKey.publicKey,
      keyPair: success.sessionKey.keyPair,
      persistence,
      share: null,
      persist: null,
      consent: null,
      walletProofs: this.walletProofsFor(success.prk, success.sessionKey.publicKey, { stellar: success.addresses.stellar, evm: success.addresses.evm }),
      supportId: success.supportId,
      viaMember: openedByMember(success.path, success.identity),
      ...(success.passkeyCredentialId !== undefined && !openedByMember(success.path, success.identity) ? { passkeyCredentialId: success.passkeyCredentialId } : {}),
      sealedEmail: success.sealedEmail,
      emailState: null,
      lastTouchAt: this.clock.now(),
      // A sign-in is a person's own action (the API starts the share's `last_approved_at` at it too).
      personSeen: { at: this.clock.now(), perf: this.perfNow() },
      lastActivityAt: this.clock.now(),
      expiryTimer: null,
      idleTimer: null,
    };
    s.earlyWriter = this.earlyWriterFor(s, success, (chains) => pending.earlyWriting(chains));
    this.adopt(s);
    if (persistence === 'session') s.persist = this.startPersist(s, success, revoked);
    // The wallet directory (D310, D317): the active path's addresses, in the background, never awaited.
    this.recordWallets(s);
    // D438: token_first's google-record answers the sealed address after the login: the session (and its record) get
    // it when it comes. An `at_login` app waits for it below, before the sheet.
    // D995: likewise the background google-match of a sign-in that went ahead without waiting for it (`lateMatch`);
    // the readers of the session's address wait for that one (`emailArriving`).
    if (!s.sealedEmail && success.sealedEmailLater) {
      const arriving = success.sealedEmailLater.then(
        (blob) => this.attachSealedEmail(s, blob),
        () => undefined,
      );
      if (success.lateMatch) {
        s.emailArriving = arriving;
        void arriving.then(() => {
          if (s.emailArriving === arriving) s.emailArriving = null;
        });
      }
    }
    // D411: an `at_login` app asks once per user and app, before the wallet opens. Never fails the login.
    if (success.emailShare) await this.loginEmailShare(s, success);
    // D1026: ended meanwhile (a sign-out during the email sheet): with the abort's own reason (`logout`).
    if (this.session !== s) throw pending.abortedWith ?? new VaultError('login_cancelled', 'The sign-in ended');
    // D982 piece 4a: the early part's `confirmed` end only now, when nothing can fail the sign-in any more.
    pending.earlyDone();
    // D982 piece 4c: the record write may start now (once the record's answer is in too), in the background.
    s.earlyWriter?.signedIn();
    // Instant sign-in: `confirmed` (or `discard`) for a page that had unconfirmed addresses, just before `done`, after
    // the display's own check of what it sent against the session's addresses.
    pending.display?.close('success', s.addresses);
    if (this.pending === pending) this.emit('loginProgress', { stage: 'done' });
    this.emit('accountsChanged', { addresses: this.portAddresses(s.addresses) });
    // D1009: the card, if it shows anything, hides (no "ready" words).
    this.signinCards.get(pending)?.succeeded();
    // Quiet sign-in (D1009): an approval window that waited for this sign-in is told the wallet is ready.
    this.signinEnded(pending, 'done');
    // The link this login made (spec "Notices"); the first read of the wallet's methods then reports pending ones.
    if (success.linked) this.emit('linkChanged', { provider: success.linked.provider, status: success.linked.status, effectiveAtMs: success.linked.effectiveAtMs });
    this.methodsSeen = null;
    this.freshLink = success.linked?.provider ?? null;
    this.accountCache = null;
    void this.account(true).catch(() => undefined);
    const result: LoginResult = { addresses: this.portAddresses(s.addresses), expiresAtMs: s.expiresAtMs, persistence, ...this.supportIdField(s.supportId) };
    if (warning) result.warning = warning;
    if (this.testApp) {
      const end = this.perfNow();
      // From the end of `decrypt`, so the vault's stages add up to its `vault` total.
      // D1009 decision 6: `loading`, how long the person waited with no window (what the slow notice is set from).
      const leftAt = this.windowLeftAt.get(pending);
      const measured = { ...timings, finish: end - success.markedAt, vault: end - pending.startedAt };
      // D1009: `loading` only while the record has room (the port's limit; a released SDK refuses a longer one).
      const withLoading = leftAt === undefined ? measured : timingIfRoom(measured, 'loading', Math.max(0, end - leftAt));
      // D1088: `early`, when the early part let a returning wallet's result through before the key; likewise only with room.
      const withEarly = success.earlyMs === undefined ? withLoading : timingIfRoom(withLoading, 'early', success.earlyMs);
      // D1152: `earlyLead`, a passkey sign-in's held lookup sent this long before its check ended; likewise only with room.
      const withLead = success.earlyLeadMs === undefined ? withEarly : timingIfRoom(withEarly, 'earlyLead', success.earlyLeadMs);
      // The early check's lookup (round trip and the API's phases): one group, all or none, only while it all fits.
      result.timings = success.lookupTimings === undefined ? withLead : timingGroupIfRoom(withLead, success.lookupTimings);
    }
    return result;
  }

  /** Waits until `s`'s background persist, if any, has settled (written, given up or cancelled). */
  private async persisted(s: Session): Promise<void> {
    const job = s.persist;
    if (job) await job.done;
  }

  private startPersist(s: Session, success: LoginSuccess, revoked: readonly Uint8Array[]): PersistJob {
    const job: PersistJob = { cancelled: false, done: Promise.resolve() };
    job.done = this.persistLogin(s, success, job, revoked)
      .catch(() => undefined)
      .finally(() => {
        if (s.persist === job) s.persist = null;
      });
    return job;
  }

  /**
   * Share creation and the record (docs/batch-b-spec.md "Share creation"), in the background after the login was
   * reported (D79). `POST /v1/vault/shares` is tried once more after PERSIST_RETRY_MS if it fails or takes longer than
   * PERSIST_SHARE_TIMEOUT_MS. On success the
   * session gets its share, and the record it overwrote (if another session's, not already revoked) has its share
   * revoked. If the session ended meanwhile (`job.cancelled`), no record is left for it and a share made for it is
   * revoked. If it gives up, the session keeps working in memory with persistence 'none' (`persistenceChanged`, hana_status), the
   * share (if made) is revoked, and the record of an older session is cleared too: the next reload is a full login.
   * Logs a reason code only.
   */
  private async persistLogin(s: Session, success: LoginSuccess, job: PersistJob, revoked: readonly Uint8Array[]): Promise<void> {
    const keyPair = success.sessionKey.keyPair;
    const parentOrigin = this.parentOrigin!;
    let share: Share | null = null;
    /** The share of the record stored when this login was reported: the session it replaces on this device. */
    let older: Uint8Array | null = null;
    try {
      const store = this.store;
      if (!store) throw new PersistFailure('storage');
      const before = await this.readRecord().catch(() => null);
      older = before && before !== 'invalid' ? before.shareId : null;
      const signature = await signVaultMessage(keyPair.privateKey, {
        signer: this.env.signer,
        appId: this.config.appId,
        shareId: createShareId(),
        counter: 0,
        payload: vaultPayload.createShare(parentOrigin),
      });
      let created: Awaited<ReturnType<VaultApi['createShare']>> | null = null;
      // The send time of the create that answered: the API's first word that the share is live.
      let sentAt = this.clock.now();
      let sentPerf = this.perfNow();
      for (let attempt = 0; created === null; attempt++) {
        if (job.cancelled) return;
        try {
          sentAt = this.clock.now();
          sentPerf = this.perfNow();
          created = await this.withTimeout(PERSIST_SHARE_TIMEOUT_MS, (signal) => this.api!.createShare(success.sessionKey.publicKey, signature, this.o.deviceLabel ?? null, signal));
        } catch (e) {
          if (attempt >= 1 || job.cancelled) throw new PersistFailure(`share:${e instanceof ApiError ? e.code.slice(0, 64) : 'network'}`);
          await sleep(this.timers, PERSIST_RETRY_MS);
        }
      }
      const ks = Uint8Array.from(created.ks);
      created.ks.fill(0);
      share = { shareId: Uint8Array.from(created.shareId), counter: 0, createdAt: this.clock.now(), absExpiresAtMs: created.absExpiresAtMs, liveAt: sentAt, livePerf: sentPerf };
      const made = share;
      const binding = {
        signer: this.env.signer,
        appId: this.config.appId,
        path: success.path,
        sessionPk: success.sessionKey.publicKey,
        derivationVersion: DERIVATION_VERSION,
        ckdKeyHash: this.bundleCkdKeyHash,
        parentOrigin,
        expiresAtMs: success.expiresAtMs,
      };
      let sealed: { iv: Uint8Array; ct: Uint8Array };
      try {
        // Checked right before sealing: endSession zeroes PRK and sets `cancelled` in the same turn, and sealPrk copies
        // PRK before its first await, so a zeroed PRK is never sealed.
        if (job.cancelled) throw new PersistFailure('cancelled');
        sealed = await sealPrk(ks, s.prk, binding);
      } finally {
        ks.fill(0);
      }
      const record: RecordV1 = {
        v: s.walletProofs ? RECORD_VERSION : 1,
        ...(s.walletProofs ? { walletProofs: copyProofs(s.walletProofs) } : {}),
        ...(s.supportId ? { supportId: s.supportId } : {}),
        ...(s.sealedEmail ? { sealedEmail: s.sealedEmail } : {}),
        ...(s.viaMember ? { viaMember: true as const } : {}),
        ...binding,
        scopeId: this.config.scopeId,
        keyIndex: 0,
        sessionKeyPair: keyPair,
        shareId: made.shareId,
        counter: 0,
        iv: sealed.iv,
        ct: sealed.ct,
        addresses: { stellar: success.addresses.stellar, evm: success.addresses.evm },
      };
      let replaced: RecordV1 | null = null;
      let outcome: 'written' | 'cancelled';
      try {
        outcome = await this.o.locks.request(this.lockName, async () => {
          if (job.cancelled) return 'cancelled';
          const read = await this.readRecord().catch(() => null);
          replaced = read && read !== 'invalid' && !sameSession(read, { sessionPk: success.sessionKey.publicKey, shareId: made.shareId }) ? read : null;
          await store.put(this.recordId, record);
          if (job.cancelled) {
            // The session ended while the record was written: take it back (still under the lock, so it is ours).
            await this.dropRecordAt(store).catch(() => undefined);
            return 'cancelled';
          }
          s.share = made;
          // D1019: this sign-in is newer than any sign-out still marked; its record is not that sign-out's to delete.
          this.clearSignedOutMark();
          return 'written';
        });
      } catch {
        throw new PersistFailure('storage');
      }
      // A share to check now (D680): the background read starts if it wasn't running for a policy.
      if (outcome === 'written') this.armStatusRead();
      // The record it overwrote is this device's older session (another tab's login): one session per app per device.
      const old = replaced as RecordV1 | null;
      if (old && !revoked.some((id) => bytesEqual(id, old.shareId))) {
        this.broadcastRevoked(old.shareId, true);
        void this.revokeDetached({ keyPair: old.sessionKeyPair, share: { shareId: old.shareId, counter: old.counter, createdAt: null } }).catch(() => undefined);
      }
      if (outcome === 'cancelled') await this.revokeDetached({ keyPair, share: made }).catch(() => undefined);
    } catch (e) {
      // A share this login can't keep is useless without its record: revoke it (best effort).
      if (share) await this.revokeDetached({ keyPair, share }).catch(() => undefined);
      if (job.cancelled) return;
      const reason = e instanceof PersistFailure ? e.reason : 'internal';
      // A reason code only: never a key, a share id, a body or a token.
      console.warn(`[Journear Passport vault] This sign-in will not survive a reload (${reason}); the next page load needs a full sign-in.`);
      if (this.session === s) {
        s.persistence = 'none';
        this.emit('persistenceChanged', { persistence: 'none' });
      }
      if (older) await this.clearOlderRecord(older, revoked);
    }
  }

  /**
   * A background persist gave up: if the record stored is still the one this login replaced (share `older`, not a
   * newer login's from another tab), it is deleted and its share revoked, so the next reload is a full login rather
   * than an unlock of that older session. Best effort.
   */
  private async clearOlderRecord(older: Uint8Array, revoked: readonly Uint8Array[]): Promise<void> {
    const store = this.store;
    if (!store) return;
    await this.o.locks
      .request(this.lockName, async () => {
        const r = await this.readRecord();
        if (r === null || r === 'invalid' || !bytesEqual(r.shareId, older)) return;
        if (!revoked.some((id) => bytesEqual(id, r.shareId))) {
          this.broadcastRevoked(r.shareId, true);
          void this.revokeDetached({ keyPair: r.sessionKeyPair, share: { shareId: r.shareId, counter: r.counter, createdAt: null } }).catch(() => undefined);
        }
        await this.dropRecordAt(store);
      })
      .catch(() => undefined);
  }

  /** Revokes a share this tab no longer uses (best effort; one retry on 409 bad_counter). No record change. */
  private async revokeDetached(s: { keyPair: CryptoKeyPair; share: Share | null }): Promise<void> {
    const share = s.share;
    if (!share) return;
    try {
      await this.callShare(s.keyPair, share.shareId, share.counter + 1, 'revoke');
    } catch (e) {
      const expected = e instanceof ApiError ? badCounterExpected(e) : null;
      if (expected === null) throw e;
      await this.callShare(s.keyPair, share.shareId, expected, 'revoke');
    }
  }

  /**
   * A logout's server revoke (D949), best effort. It resolves once the request is signed and sent (`fetch` called with
   * `keepalive`, so it can finish after this frame is gone), never later; `done` then says whether the share ended:
   * revoked now, or already (404, 410). Both attempts (one retry on 409 bad_counter) end at LOGOUT_REVOKE_TIMEOUT_MS.
   * The session key is held by this call only, never stored, and dropped when it settles. Nothing is logged: a share
   * whose revoke fails dies at its idle limit and, with the record deleted, opens nothing.
   */
  private async startLogoutRevoke(t: { keyPair: CryptoKeyPair; share: { shareId: Uint8Array; counter: number } }): Promise<{ done: Promise<boolean> }> {
    const api = this.api;
    if (!api) return { done: Promise.resolve(false) };
    const ctl = new AbortController();
    let timer: unknown = null;
    const deadline = new Promise<boolean>((resolve) => {
      timer = this.timers.setTimeout(() => {
        ctl.abort();
        resolve(false);
      }, LOGOUT_REVOKE_TIMEOUT_MS);
    });
    const ended = (e: unknown): boolean => e instanceof ApiError && (e.status === 404 || e.status === 410);
    // Wrapped, so awaiting `send` waits for the signature only, never for the answer.
    const send = async (counter: number): Promise<{ sent: Promise<void> }> => {
      const body = await this.shareBody(t.keyPair, t.share.shareId, counter, 'revoke');
      return { sent: api.revoke(body, { signal: ctl.signal, keepalive: true }) };
    };
    let first: Promise<void>;
    try {
      first = (await send(t.share.counter + 1)).sent;
    } catch {
      this.timers.clearTimeout(timer);
      return { done: Promise.resolve(false) };
    }
    const run = first.then(
      () => true,
      async (e: unknown) => {
        if (ended(e)) return true;
        const expected = e instanceof ApiError ? badCounterExpected(e) : null;
        if (expected === null || ctl.signal.aborted) return false;
        return (await send(expected)).sent.then(
          () => true,
          (e2: unknown) => ended(e2),
        );
      },
    );
    const done = Promise.race([run.catch(() => false), deadline]).finally(() => this.timers.clearTimeout(timer));
    return { done };
  }

  /**
   * An unlock a logout overtook (D949): its key material is already zeroed and it never becomes the session; the share
   * it just unlocked is revoked, as the logout's own revoke does (whichever lands first, the other finds it ended).
   */
  private discardUnlock(r: RecordV1): void {
    void this.startLogoutRevoke({ keyPair: r.sessionKeyPair, share: { shareId: r.shareId, counter: r.counter } }).catch(() => undefined);
  }

  /**
   * The session, or null once it has passed expiresAtMs: it is then ended here, so a timer delayed by background-tab
   * throttling or device sleep never keeps PRK alive (or signing) after the session's end.
   */
  private live(): Session | null {
    const s = this.session;
    if (s && this.clock.now() >= s.expiresAtMs) {
      void this.expire(s);
      return null;
    }
    // The idle limit, for the same reason: a delayed idle timer never keeps PRK in memory past it.
    if (s && this.clock.now() - s.lastActivityAt >= this.memoryIdleMs()) {
      this.goIdle(s);
      return null;
    }
    return s;
  }

  /** D1144: the page is hidden or going away: the approval counts waiting are reported. Never throws. */
  private activityHidden(): void {
    try {
      this.activity?.pageHidden();
    } catch {
      // Never.
    }
  }

  /** D1144: one outcome for the approval counter. Never throws: counting never costs a request or a signature. */
  private countActivity(subject: { chain: unknown; kind: unknown }, outcome: ActivityOutcome): void {
    try {
      this.activity?.count(subject, outcome);
    } catch {
      // Never.
    }
  }

  /**
   * D1144: what the approval counter signs its report with: the session in memory while within its end and its idle
   * limit, read without ending anything (a report never ends a session; `live()` does that for the requests).
   */
  private activitySession(): ActivitySession | null {
    const s = this.session;
    const now = this.clock.now();
    if (!s || now >= s.expiresAtMs || now - s.lastActivityAt >= this.memoryIdleMs()) return null;
    return { privateKey: s.keyPair.privateKey, sessionPublicKey: s.sessionPk };
  }

  /** The dormant session, or null (ended here once past its absolute end). */
  private liveDormant(): Dormant | null {
    const d = this.dormant;
    if (d && this.clock.now() >= d.expiresAtMs) {
      this.expireDormant(d);
      return null;
    }
    return d;
  }

  /** A dormant session reached its absolute end: as expire() (record deleted if still its own, sessionExpired). */
  private expireDormant(d: Dormant): void {
    if (this.dormant !== d) return;
    this.clearDormant();
    this.dropIdentity();
    void this.deleteRecordIf({ sessionPk: d.sessionPk, share: { shareId: d.shareId, counter: 0, createdAt: null } }).catch(() => undefined);
    this.emit('sessionExpired', null);
    this.emit('accountsChanged', { addresses: null });
  }

  private clearDormant(): void {
    if (this.dormant) this.timers.clearTimeout(this.dormant.expiryTimer);
    this.dormant = null;
    this.wakeUnansweredPerf = null;
  }

  /**
   * The refusals a key request gets before it may unlock a dormant session or count as activity (sweep VAUL-1, D112):
   * checks that need no key. A sign request is checked as approvalSubject would (another address, a malformed request,
   * a mainnet for a test app, a raw request or a blind hash message from a test app), raw signing's setting included:
   * a raw request or a blind hash message from a live app whose raw signing is off is refused here, the setting
   * re-read first when the last confirmation is older than POLICY_FRESH_MS (GET /v1/app needs no key), so nothing
   * wakes, no key is read and no window opens for it; a second export is busy;
   * revoke-other-devices on a share that isn't fresh (an unlocked share never is) is share_not_fresh. Logged out, it
   * does nothing: the handler answers.
   */
  private async refuseEarly(r: PortRequest): Promise<void> {
    const addresses = this.addresses();
    if (!addresses) return;
    if (r.method === 'evm_sendSponsored') {
      this.sponsorEarly(r, addresses.evm);
      return;
    }
    if (isSignMethod(r.method)) {
      const request = r as SignRequest;
      // In a build that may sign under the mainnet demo (D428), a mainnet request's network check waits for sign(),
      // which reads whether the app has the demo on (fresh) before deciding; every other check runs here.
      const deferMainnet = this.demoBuild && Vault.namesMainnet(request);
      const rules = (rawSign: RawSign) => ({
        rawSign,
        testApp: this.testApp && !deferMainnet,
        reservedEvmDigests: this.reservedEvmDigests(addresses.evm),
        ...this.solanaTokenRules(request),
        ...this.suiTokenRules(request),
        ...this.solanaMainnetRules(),
        ...this.suiMainnetRules(),
        ...(deferMainnet ? { mainnetDeferred: true as const } : {}),
        ...this.suiSodaxRules(request, deferMainnet ? this.clock.now() : null),
        ...this.solanaSodaxRules(request, deferMainnet ? this.clock.now() : null),
      });
      approvalSubject(request, this.signingAddresses(addresses), rules(this.rawSign));
      // On as this tab last knew it: confirmed (fresh) before anything wakes, as sign() would after (it reuses this read).
      if (this.rawSign === 'approval' && Vault.needsRawSign(request) && !this.testApp && (await this.freshRawSign()) !== 'approval') {
        approvalSubject(request, this.signingAddresses(addresses), rules('off'));
      }
      return;
    }
    if (r.method === 'hana_export' && this.exportJob) throw new VaultError('busy', 'An export is already running');
    if (r.method === 'hana_revokeOtherDevices') {
      const s = this.session;
      const share = s ? s.share : null;
      const stale = s === null || (share !== null && !s.persist && (share.createdAt === null || this.clock.now() - share.createdAt >= FRESH_LOGIN_MS));
      if (stale) throw new VaultError(ErrorCode.unauthorized, 'Only within 5 minutes of a fresh sign-in', { reason: 'share_not_fresh' });
    }
  }

  /**
   * Solana phase 3b (D1113 points 5 and 7): token sends only in a build whose approval window runs the token-send check
   * that holds Approve: the `solana` switch with its `solana.preview` providers (the window's, never fetched here).
   * Without them every token send is refused before any popup (`solana_token_check_off`).
   */
  private solanaTokenRules(request: SignRequest): { solanaTokenSends?: true } {
    // M3d: a mainnet request's token send needs the window's mainnet check (`solanaMainnetPreview`), never devnet's.
    const mainnet = request.method === 'solana_signTransaction' && request.params.network === 'mainnet';
    return this.env.solana && (mainnet ? this.env.solanaMainnetPreview : this.env.solanaPreview) ? { solanaTokenSends: true } : {};
  }

  /**
   * M3d: the staff mainnet demo may sign Solana mainnet sends only in a demo build (a test app in a dev testnet env)
   * whose env has the `solana.mainnet.demoSends` flag, whose mainnet view was built (not refused at start-up), and whose
   * test-send check (D1165) is wired for Solana, so a devnet send can't pass for a mainnet one unchecked. Otherwise
   * nothing, and every Solana mainnet request is refused before any popup (signing.ts solanaMainnetAllowed). Each app
   * still needs the staff switch, confirmed fresh (freshMainnetDemo), before the request is valued.
   */
  private solanaMainnetRules(): { solanaMainnet?: true } {
    if (!this.demoBuild || this.env.solanaMainnetSends !== true) return {};
    return solanaTestSendWired(this.solanaViews()) ? { solanaMainnet: true } : {};
  }

  /** The Solana views the network checks read (chain-network.ts). */
  private solanaViews(): { devnet: SolanaView | null; mainnet: SolanaView | null; mainnetRefused: boolean } {
    return { devnet: this.solana, mainnet: this.solanaMainnet, mainnetRefused: this.solanaMainnetRefused };
  }

  /**
   * Sui phase 3b (as Solana's, above): token sends only in a build whose approval window runs the token-send check that
   * holds Approve: the `sui` switch with its `sui.preview` providers (the window's, never fetched here). Without them
   * every Sui token send is refused before any popup (`sui_token_check_off`). Set in the same change as the window's
   * hold (approve-page.ts, preview/sui-token-check.ts): never one without the other.
   */
  private suiTokenRules(request: SignRequest): { suiTokenSends?: true } {
    // M3e: a mainnet request's token send needs the window's mainnet check (`suiMainnetPreview`), never testnet's.
    const mainnet = request.method === 'sui_signTransaction' && request.params.network === 'mainnet';
    return this.env.sui && (mainnet ? this.env.suiMainnetPreview : this.env.suiPreview) ? { suiTokenSends: true } : {};
  }

  /**
   * M3e, Sui's twin of solanaMainnetRules: the staff mainnet demo may sign Sui mainnet sends only in a demo build (a
   * test app in a dev testnet env) whose env has the `sui.mainnet.demoSends` flag, whose mainnet view was built (not
   * refused at start-up), and whose test-send check is wired for Sui, so a testnet send can't pass for a mainnet one
   * unchecked. Otherwise nothing, and every Sui mainnet request is refused before any popup (signing.ts
   * suiMainnetAllowed). Each app still needs the staff switch, confirmed fresh (freshMainnetDemo), before the request
   * is valued.
   */
  private suiMainnetRules(): { suiMainnet?: true } {
    if (!this.demoBuild || this.env.suiMainnetSends !== true) return {};
    return suiTestSendWired(this.suiViews()) ? { suiMainnet: true } : {};
  }

  /**
   * M5f: the staff demo's Sodax deposits from Sui (signing.ts SubjectRules.sodaxSui) for a Sui mainnet request: only in
   * a demo build whose env has `sui` and whose Sui mainnet view was built, with the build's Sui mainnet rule
   * (suiMainnetRules), and only when `nowMs` is given: sign() gives it when the app's staff switch was confirmed on
   * (freshMainnetDemo), the early check when it defers that decision to sign(). Otherwise nothing, and a Sodax deposit
   * on Sui is refused as before (`sui_move_call`). Whether it is then signed is the demo's: a live, signed entry and the cap.
   */
  private suiSodaxRules(request: SignRequest, nowMs: number | null): { sodaxSui?: { nowMs: number } } {
    return suiSodaxRules({ demoBuild: this.demoBuild, sui: this.env.sui !== undefined, suiMainnetView: this.suiMainnet !== null, suiMainnetRule: this.suiMainnetRules().suiMainnet === true }, request, nowMs);
  }

  /**
   * M6g: the staff demo's Sodax deposits from Solana (signing.ts SubjectRules.sodaxSolana) for a Solana mainnet request:
   * only in a demo build whose env has `solana`, Solana mainnet's view (built, not refused), the build's Solana mainnet
   * rule (solanaMainnetRules) and the window's mainnet check (`solanaMainnetPreview`), and only when `nowMs` is given
   * (as suiSodaxRules). Otherwise nothing, and a Sodax deposit on Solana is refused as before.
   */
  private solanaSodaxRules(request: SignRequest, nowMs: number | null): { sodaxSolana?: { nowMs: number } } {
    return solanaSodaxRules(
      {
        demoBuild: this.demoBuild,
        solana: this.env.solana !== undefined,
        solanaMainnetView: this.solanaMainnet !== null,
        solanaMainnetRule: this.solanaMainnetRules().solanaMainnet === true,
        solanaMainnetPreview: this.env.solanaMainnetPreview !== undefined,
      },
      request,
      nowMs,
    );
  }

  /**
   * M5f: what the approval window is told of the session's own addresses beside `subject` (approvals.ts
   * WindowOwnAddresses): today's `{evm, stellar}` reading for every window; the wide form only when the request needs
   * it (core sodaxOwnAddresses gives the Sui or Solana key only then); and, for a Sodax deposit from Sui (`suiDeposit`:
   * the vault's own network check read it as one), that it can't be shown without it. Never throws.
   */
  private windowOwnAddresses(subject: ApprovalSubject, signing: SigningAddresses, suiDeposit: boolean, suiWholeCoin?: SodaxSuiWholeCoinAmount, solanaDeposit: SignRequest | null = null): WindowOwnAddresses {
    // M5g: a deposit of whole coins is read with the amount both providers gave for exactly its coins.
    // M6g: a Solana deposit with the request's details (the same bytes the rule read); its details go to the window
    // only beside the wide form, and only to a window that said it takes them (approvals.ts).
    const solanaData = solanaDeposit ? requestSodaxData(solanaDeposit) : undefined;
    const options = { listing: REVIEWED_SODAX_LISTING, nowMs: this.clock.now(), ...(suiWholeCoin ? { suiWholeCoin } : {}), ...(solanaData !== undefined ? { solanaSodaxData: solanaData } : {}) };
    const narrow = sodaxOwnAddresses(subject, { evm: signing.evm, stellar: signing.stellar }, options);
    const wideWallets = { evm: signing.evm, stellar: signing.stellar, ...(signing.sui !== undefined ? { sui: signing.sui } : {}), ...(signing.solana !== undefined ? { solana: signing.solana } : {}) };
    const read = signing.sui !== undefined || signing.solana !== undefined ? sodaxOwnAddresses(subject, wideWallets, options) : null;
    const wide = read && isWideOwnAddresses(read) ? read : null;
    const sodaxData = solanaDeposit && solanaDeposit.method === 'solana_signTransaction' && wide !== null ? solanaDeposit.params.sodaxData : undefined;
    return { narrow, wide, needsTakes: suiDeposit, ...(suiWholeCoin ? { suiWholeCoin } : {}), ...(sodaxData !== undefined ? { sodaxData } : {}) };
  }

  /** The Sui views the network check reads (chain-network.ts). */
  private suiViews(): SuiViews {
    return { testnet: this.sui, mainnet: this.suiMainnet, mainnetRefused: this.suiMainnetRefused };
  }

  /** approvalSubject, with a mainnet demo refusal also said in Hana's own UI (the launcher), not only to the page. */
  private subjectOf(request: SignRequest, addresses: Parameters<typeof approvalSubject>[1], rules: Parameters<typeof approvalSubject>[2]): ReturnType<typeof approvalSubject> {
    try {
      return approvalSubject(request, addresses, rules);
    } catch (e) {
      const reason = e instanceof VaultError ? e.data?.reason : undefined;
      if (typeof reason === 'string' && MAINNET_DEMO_REFUSALS.has(reason)) this.launcher.flash(demoRefusalFlash(reason), DEMO_REFUSAL_FLASH_MS);
      throw e;
    }
  }

  /** A dormant session's consent still in force under the policy, as hana_requestAutoApprove answers it. */
  private dormantConsentInForce(): PortResultMap['hana_requestAutoApprove'] | null {
    const d = this.session ? null : this.liveDormant();
    const policy = this.policy;
    if (!d || !policy || !consentActive(d.consent, policy, this.clock.now(), d.expiresAtMs)) return null;
    return { granted: true, policyId: policy.policyId, expiresAtMs: d.consent.expiresAtMs };
  }

  /** A request that uses the key: restarts the in-memory idle limit. */
  private noteActivity(): void {
    const s = this.session;
    if (s && this.live() === s) s.lastActivityAt = this.clock.now();
  }

  /**
   * The in-memory idle limit: the app's idle limit, and never more than MEMORY_IDLE_MAX_MS (D967). Only this file's
   * idle check, its timer and nothing else read it: the server share's idle limit stays the app's own `idleTtlMs`.
   */
  private memoryIdleMs(): number {
    return Math.min(this.config.settings.idleTtlMs, MEMORY_IDLE_MAX_MS);
  }

  /** Arms the idle check for `s` at its current deadline (re-armed on firing while there was activity since). */
  private scheduleIdle(s: Session): void {
    this.timers.clearTimeout(s.idleTimer);
    const delay = Math.max(0, s.lastActivityAt + this.memoryIdleMs() - this.clock.now());
    s.idleTimer = this.timers.setTimeout(() => {
      s.idleTimer = null;
      if (this.session !== s) return;
      if (this.clock.now() - s.lastActivityAt >= this.memoryIdleMs()) this.goIdle(s);
      else this.scheduleIdle(s);
    }, Math.min(delay, 0x7fffffff));
  }

  /**
   * The in-memory idle limit passed (docs/batch-b-spec.md Q28): PRK is zeroed. A 'session'-mode session with its record
   * goes dormant and the next request that needs the key unlocks it again; otherwise it ends as at expiry.
   */
  private goIdle(s: Session): void {
    if (this.session !== s) return;
    if (s.persistence !== 'session' || !s.share || !this.store) {
      void this.expire(s);
      return;
    }
    const dormant: Dormant = {
      addresses: { ...s.addresses },
      expiresAtMs: s.expiresAtMs,
      sessionPk: s.sessionPk,
      shareId: Uint8Array.from(s.share.shareId),
      path: s.path,
      consent: s.consent ? { ...s.consent, valueWeiByChain: { ...s.consent.valueWeiByChain } } : null,
      keyPair: s.keyPair,
      walletProofs: s.walletProofs,
      supportId: s.supportId,
      sealedEmail: s.sealedEmail,
      emailState: s.emailState,
      expiryTimer: null,
      ...(s.share.liveAt !== undefined && s.share.livePerf !== undefined ? { liveAt: s.share.liveAt, livePerf: s.share.livePerf } : {}),
    };
    // The same session goes on, dormant: its identity token stays valid.
    this.endSession(false, { keepIdentity: true });
    this.dormant = dormant;
    const delay = Math.max(0, s.expiresAtMs - this.clock.now());
    dormant.expiryTimer = this.timers.setTimeout(() => this.expireDormant(dormant), Math.min(delay, 0x7fffffff));
  }

  /**
   * Unlocks a dormant session (one signed API call, as on reload) before a request that needs the key. Only the same
   * share is unlocked: if the record is gone, belongs to another session or the API refuses (the server share passed
   * its idle or absolute limit, or was revoked), the session ends.
   *
   * D967: since the in-memory limit (MEMORY_IDLE_MAX_MS) is shorter than the default server idle limit, this is how
   * every tab left alone for 2 hours comes back, so an unlock the API didn't answer must not sign the user out: the
   * session stays dormant (status and addresses as before, no event), the request is refused as a share check without
   * an answer is (`api_unavailable`, `share_unconfirmed`), and the next request tries again, at most one attempt per
   * SHARE_NO_ANSWER_REUSE_MS so requests in a row during an outage make one call.
   */
  private async wake(): Promise<void> {
    if (this.session || !this.liveDormant()) return;
    const epoch = this.logoutEpoch;
    if (this.wakeUnansweredPerf !== null && this.perfNow() - this.wakeUnansweredPerf < SHARE_NO_ANSWER_REUSE_MS) throw wakeUnanswered();
    this.waking ??= (async () => {
      const d = this.dormant!;
      const tried: UnlockAttempt = { unanswered: false };
      try {
        await this.unlock(d.shareId, undefined, tried);
      } catch {
        // As a failed unlock: the session ends below.
      }
      if (this.dormant !== d) return;
      if (tried.unanswered) {
        this.wakeUnansweredPerf = this.perfNow();
        return;
      }
      this.clearDormant();
      this.dropIdentity();
      this.emit('sessionExpired', null);
      this.emit('accountsChanged', { addresses: null });
    })().finally(() => {
      this.waking = null;
    });
    await this.waking;
    // A logout while it woke: the unlock was discarded (D949), and the request that waited ends as on a logout.
    if (this.logoutEpoch !== epoch) throw disconnected('Logged out');
    // Still dormant: the API gave no answer. The request is refused; the session and its record stay.
    if (!this.session && this.dormant) throw wakeUnanswered();
  }

  /**
   * Drops a dormant session for good (logout, revocation); `announce` tells the partner page, with `reason` when the
   * vault knows why (D695).
   */
  private dropDormant(announce: boolean, reason?: DisconnectReason): void {
    if (!this.dormant) return;
    this.clearDormant();
    this.dropIdentity();
    if (announce) this.announceEnd(reason);
  }

  /** `disconnect` (with `disconnectReason` just before it when the reason is known, D695), then no accounts. */
  private announceEnd(reason: DisconnectReason | undefined): void {
    if (reason) this.emit('disconnectReason', { reason });
    this.emit('disconnect', { code: ErrorCode.disconnected });
    this.emit('accountsChanged', { addresses: null });
  }

  /**
   * Tells this app's other tabs that `shareId` is dead: the ones holding it end their session. `signedOut`: the share
   * was revoked (not expired or unknown), and a `signedOut` message goes first, so a tab of this build ends with
   * `signed_out` (D695); a tab of an older build drops it and ends on `revoked`.
   */
  private broadcastRevoked(shareId: Uint8Array, signedOut = false): void {
    if (signedOut) this.channel?.postMessage({ v: 1, t: 'signedOut', shareId: Uint8Array.from(shareId) });
    this.channel?.postMessage({ v: 1, t: 'revoked', shareId: Uint8Array.from(shareId) });
  }

  private adopt(s: Session): void {
    this.session = s;
    // D990: a session started: an earlier sign-in's "Sign-in didn't finish" card has nothing left to say.
    this.signinCard?.clearFailure();
    this.clearDormant();
    const delay = Math.max(0, s.expiresAtMs - this.clock.now());
    s.expiryTimer = this.timers.setTimeout(() => void this.expire(s), Math.min(delay, 0x7fffffff));
    this.scheduleIdle(s);
    this.armStatusRead();
  }

  /**
   * Zeroes PRK and drops the session; pending approvals and an export end, and so does its identity token unless the
   * session only goes dormant (`keepIdentity`). `reason` `signed_out`: its share was revoked (D695); the session is
   * marked so its refused requests say so, and `announce` sends `disconnectReason` first.
   */
  private endSession(announce: boolean, o: { keepIdentity?: boolean; reason?: DisconnectReason } = {}): void {
    const s = this.session;
    if (!s) return;
    this.session = null;
    if (o.reason === 'signed_out') s.signedOut = true;
    if (!o.keepIdentity) this.dropIdentity();
    // A share or record still being made for this session must not outlive it (persistLogin checks this).
    if (s.persist) s.persist.cancelled = true;
    this.timers.clearTimeout(s.expiryTimer);
    this.timers.clearTimeout(s.idleTimer);
    this.timers.clearTimeout(s.touchTimer);
    s.touchTimer = null;
    for (const [id, p] of s.consentRevokes ?? []) {
      this.timers.clearTimeout(p.timer);
      this.lastConsentRevoke(p.who, id);
    }
    s.consentRevokes?.clear();
    s.unreported = null;
    s.prk.fill(0);
    this.approvals?.cancelAll('cancelled');
    this.cancelExport(sessionEnded(s));
    if (announce) this.announceEnd(o.reason);
  }

  private async expire(s: Session): Promise<void> {
    if (this.session !== s) return;
    this.endSession(false);
    await this.deleteRecordIf(s).catch(() => undefined);
    this.emit('sessionExpired', null);
    this.emit('accountsChanged', { addresses: null });
  }

  // ---- record ----

  private async readRecord(): Promise<RecordV1 | null | 'invalid'> {
    const raw = await this.store!.get(this.recordId);
    if (raw === undefined || raw === null) return null;
    return parseRecord(raw) ?? 'invalid';
  }

  /** Deletes the record and, with it, its NEAR record mark (D756): what a logout or a dead record leaves is only the root pins. */
  private async dropRecordAt(store: RecordStore): Promise<void> {
    await store.delete(this.recordId);
    await store.delete(nearRecordedKey(this.recordId)).catch(() => undefined);
  }

  /**
   * Deletes the record only if it is still the one `match` accepts, checked in the delete's own transaction (D949): an
   * unlock deletes without the lock after it, and a sign-in in another tab may have written a newer record meanwhile.
   * Its NEAR record mark goes with it.
   */
  private async deleteRecordWhile(match: (stored: unknown) => boolean): Promise<void> {
    const store = this.store;
    if (!store) return;
    if (await store.deleteIf(this.recordId, match)) await store.delete(nearRecordedKey(this.recordId)).catch(() => undefined);
  }

  /** Deletes the record if it is still `s`'s (not a newer login's from another tab). */
  private async deleteRecordIf(s: Pick<Session, 'sessionPk' | 'share'>): Promise<void> {
    const store = this.store;
    const share = s.share;
    if (!store || !share) return;
    await this.o.locks.request(this.lockName, async () => {
      const r = await this.readRecord();
      if (r === 'invalid' || (r && sameSession(r, { sessionPk: s.sessionPk, shareId: share.shareId }))) await this.dropRecordAt(store);
    });
  }

  /** Checks that don't need the API (docs/batch-b-spec.md "Record", "Unlock" step 1). False means delete it. */
  private recordUsable(r: RecordV1): boolean {
    return this.recordOurs(r) && this.clock.now() < r.expiresAtMs;
  }

  /** Everything `recordUsable` asks but the time: a record of this app, scope, signer and derivation. */
  private recordOurs(r: RecordV1): boolean {
    return (
      r.signer === this.env.signer &&
      r.appId === this.config.appId &&
      r.scopeId === this.config.scopeId &&
      r.keyIndex === 0 &&
      r.derivationVersion === DERIVATION_VERSION &&
      bytesEqual(r.ckdKeyHash, this.bundleCkdKeyHash) &&
      (isOwnLoginPath(r.path, this.config.scopeId) || isPasskeyLoginPath(r.path, this.config.scopeId))
    );
  }

  /**
   * Piece 6 (D1028): a passkey wallet's saved session opens only in a build with passkeys on and for an SDK that takes
   * them; elsewhere (an older page of the same app) it is left alone, not deleted, so the newer page keeps it.
   */
  private recordHeldBack(r: RecordV1): boolean {
    return isPasskeyLoginPath(r.path, this.config.scopeId) && !(this.env.passkey && sdkTakesPasskey(this.sdkVersion));
  }

  /**
   * Unlock (docs/batch-b-spec.md "Unlock"): one signed API call returns K_s; no chain call. `onlyShare` (waking a
   * dormant session) unlocks the record only if it still holds that share, and `wake` learns whether the API gave no
   * answer to the call (D967: the dormant session then stays; a reload's unlock passes none and is logged out as
   * before). Only the call's own failure counts as no answer: once the API answered, a counter that can't be written
   * is a storage failure (`storageBroken`, nothing adopted, the session ends), never a reason to call again. A
   * response that isn't the API's JSON deletes no record, on a wake or a page load. K_s is zeroed on every path, as
   * soon as the record is opened or given up.
   */
  private async unlock(onlyShare?: Uint8Array, t?: Laps, wake?: UnlockAttempt): Promise<void> {
    const store = this.store;
    if (!store) return;
    const epoch = this.logoutEpoch;
    let read: RecordV1 | null | 'invalid';
    try {
      read = await this.readRecord();
    } catch {
      this.storageBroken = true;
      return;
    }
    if (read === null) return;
    if (read === 'invalid' || !this.recordUsable(read)) {
      // Still this record (a new sign-in's is left): an unreadable one while it stays unreadable, else the same session.
      const bad = read;
      await this.deleteRecordWhile((v) => (bad === 'invalid' ? parseRecord(v) === null : sameStoredSession(v, bad))).catch(() => undefined);
      return;
    }
    const first: RecordV1 = read;
    if (this.recordHeldBack(first)) return;
    if (onlyShare && !bytesEqual(first.shareId, onlyShare)) return;
    // Another parent origin on this top-level site: not this parent's record (left alone).
    if (first.parentOrigin !== this.parentOrigin || !parentAllowed(this.config, first.parentOrigin, this.env.devEnv)) return;

    // An unlock whose record a logout took meanwhile (D949): its share, just unlocked, is revoked as the logout's is.
    const discarded: { record: RecordV1 | null } = { record: null };
    const unlocked = await this.o.locks.request(this.lockName, async () => {
      if (this.logoutEpoch !== epoch) return null;
      const r = await this.readRecord();
      if (r === null || r === 'invalid' || !sameSession(r, first) || !this.recordUsable(r) || this.recordHeldBack(r)) return null;
      t?.mark('record');
      let counter = r.counter + 1;
      for (let attempt = 0; ; attempt++) {
        const sent = this.perfNow();
        const sentAt = this.clock.now();
        let res: Awaited<ReturnType<Vault['unlockCall']>>;
        try {
          res = await this.unlockCall(r, counter, wake !== undefined);
        } catch (e) {
          // No answer to the call (D967): a wake keeps its dormant session; the record is left, as it always was here.
          if (wake && unlockUnanswered(e)) {
            wake.unanswered = true;
            return null;
          }
          // A response that isn't the API's JSON (a captive portal's or a proxy's page) says nothing about the share,
          // whatever its status: on a page load too, the record is left for the next load.
          if (!(e instanceof ApiError) || e.code === 'non_json_response') return null;
          const expected = badCounterExpected(e);
          if (expected !== null && attempt === 0) {
            counter = expected;
            continue;
          }
          if (e.status === 404 || e.status === 410 || e.status === 401 || e.code === 'bad_counter') {
            // The record and its key go.
            await this.dropRecordAt(store);
            if (e.status === 410) this.broadcastRevoked(r.shareId, this.shareRevoked(e));
          }
          return null;
        }
        // The API answered: K_s is here. It leaves this block in the result, or zeroed.
        const ks = Uint8Array.from(res.ks);
        res.ks.fill(0);
        let kept = false;
        try {
          if (t) {
            // Signing (~0.1 ms) and the round trip of the attempt that answered, next to the API's own time for it.
            t.detail.unlockRtt = this.perfNow() - sent;
            Object.assign(t.detail, serverDetail('unlock', res.timings, UNLOCK_SERVER_GROUPS));
            t.mark('unlock');
          }
          r.counter = res.counter;
          // The counter is written before the lock is released, and only over this session's record: a logout deletes
          // it without the lock (D949), and an unlock must never bring it back.
          let written: boolean;
          try {
            written = this.logoutEpoch === epoch && (await store.update(this.recordId, r));
          } catch {
            // Storage failed after the API answered: not "no answer". Nothing is adopted and nothing is called again.
            this.storageBroken = true;
            return null;
          }
          if (!written) {
            discarded.record = r;
            return null;
          }
          t?.mark('counter');
          kept = true;
          return { record: r, ks, absExpiresAtMs: res.absExpiresAtMs, liveAt: sentAt, livePerf: sent };
        } finally {
          if (!kept) ks.fill(0);
        }
      }
    });
    if (!unlocked) {
      if (discarded.record) this.discardUnlock(discarded.record);
      return;
    }
    const { record, ks, absExpiresAtMs, liveAt, livePerf } = unlocked;
    if (this.logoutEpoch !== epoch) {
      ks.fill(0);
      this.discardUnlock(record);
      return;
    }
    let prk: Bytes;
    try {
      prk = await openPrk(ks, record);
    } catch {
      await this.deleteRecordWhile((v) => sameStoredSession(v, record)).catch(() => undefined);
      return;
    } finally {
      ks.fill(0);
    }
    t?.mark('unwrap');
    let consentOk = true;
    // NEAR's account is derived here, never read from the record (D725): a record from before NEAR has the same PRK.
    let near = '';
    let solana: { solana?: string; sui?: string; suiPublicKey?: string } = {};
    try {
      const addresses = deriveAddresses(prk);
      if (addresses.stellar !== record.addresses.stellar || addresses.evm !== record.addresses.evm) consentOk = false;
      else {
        near = chainAddress(prk, 'near');
        solana = this.solanaOf(prk);
        await openConsent(prk, record);
      }
    } catch {
      consentOk = false;
    }
    if (!consentOk) {
      prk.fill(0);
      await this.deleteRecordWhile((v) => sameStoredSession(v, record)).catch(() => undefined);
      return;
    }
    // A logout while the record or consent was opened: never adopted (D949).
    if (this.logoutEpoch !== epoch) {
      prk.fill(0);
      this.discardUnlock(record);
      return;
    }
    // A format-1 record gets its identity proofs now (PRK is here), written back if the record is still this session's.
    const walletProofs = record.walletProofs ? copyProofs(record.walletProofs) : this.walletProofsFor(prk, record.sessionPk, { stellar: record.addresses.stellar, evm: record.addresses.evm });
    if (!record.walletProofs && walletProofs) void this.upgradeRecord(record, walletProofs).catch(() => undefined);
    this.adopt({
      prk,
      addresses: { stellar: record.addresses.stellar, evm: record.addresses.evm, near, ...solana },
      expiresAtMs: record.expiresAtMs,
      path: record.path,
      sessionPk: record.sessionPk,
      keyPair: record.sessionKeyPair,
      persistence: 'session',
      // The unlock that answered says it is live, as of when it was sent.
      share: { shareId: record.shareId, counter: record.counter, createdAt: null, absExpiresAtMs, liveAt, livePerf },
      persist: null,
      consent: null,
      walletProofs,
      supportId: record.supportId ?? null,
      viaMember: record.viaMember === true,
      sealedEmail: record.sealedEmail ?? null,
      emailState: null,
      // D971: an unlock proves no person (a page can reload itself, and a wake follows any request), so the first
      // approval after it is told to the API at once, not up to TOUCH_EVERY_MS later.
      lastTouchAt: Number.NEGATIVE_INFINITY,
      personSeen: null,
      lastActivityAt: this.clock.now(),
      expiryTimer: null,
      idleTimer: null,
    });
    this.channel?.postMessage({ v: 1, t: 'counter', shareId: Uint8Array.from(record.shareId), counter: record.counter });
    // D756: a session from before NEAR (or whose NEAR record was missed) records it now, once (the mark stops it after).
    if (this.session) this.recordWallets(this.session, true);
  }

  /**
   * The unlock call for record `r`, given up after UNLOCK_TIMEOUT_MS (a rejection that is not an ApiError, as a
   * network failure). An answer that arrives after it was given up is zeroed: nobody takes it. `wake` (D971): a
   * dormant tab's unlock says so (`wake: true`, signed as `wake`), and the API then counts it as nobody's use: it
   * slides no idle limit and writes no last-use time. A page load's unlock counts as opening the app.
   */
  private async unlockCall(r: RecordV1, counter: number, wake: boolean): Promise<{ ks: number[]; counter: number; absExpiresAtMs: number; timings?: unknown }> {
    let over = false;
    try {
      return await this.withTimeout(UNLOCK_TIMEOUT_MS, async (signal) => {
        const res = await this.callShare(r.sessionKeyPair, r.shareId, counter, wake ? 'wake' : 'unlock', signal);
        if (over) res.ks.fill(0);
        return res;
      });
    } catch (e) {
      over = true;
      throw e;
    }
  }

  /** The signed body of a share action with an explicit counter. */
  private async shareBody(keyPair: CryptoKeyPair, shareId: Uint8Array, counter: number, action: 'unlock' | 'wake' | 'touch' | 'revoke' | 'revoke-all'): Promise<ShareActionBody> {
    const payload =
      action === 'unlock' ? vaultPayload.unlock() : action === 'wake' ? vaultPayload.wake() : action === 'touch' ? vaultPayload.touch() : action === 'revoke' ? vaultPayload.revoke() : vaultPayload.revokeAll();
    const signature = await signVaultMessage(keyPair.privateKey, { signer: this.env.signer, appId: this.config.appId, shareId, counter, payload });
    return { shareId: Array.from(shareId), counter, signature: Array.from(signature), ...(action === 'wake' ? { wake: true as const } : {}) };
  }

  /** One signed share call with an explicit counter. */
  private callShare(keyPair: CryptoKeyPair, shareId: Uint8Array, counter: number, action: 'unlock' | 'wake', signal?: AbortSignal): Promise<{ ks: number[]; counter: number; absExpiresAtMs: number; timings?: unknown }>;
  private callShare(keyPair: CryptoKeyPair, shareId: Uint8Array, counter: number, action: 'touch' | 'revoke' | 'revoke-all'): Promise<unknown>;
  private async callShare(keyPair: CryptoKeyPair, shareId: Uint8Array, counter: number, action: 'unlock' | 'wake' | 'touch' | 'revoke' | 'revoke-all', signal?: AbortSignal): Promise<unknown> {
    const body = await this.shareBody(keyPair, shareId, counter, action);
    const api = this.api!;
    switch (action) {
      case 'unlock':
      case 'wake':
        return api.unlock(body, signal);
      case 'touch':
        return this.withTimeout(TOUCH_TIMEOUT_MS, (signal) => api.touch(body, signal));
      case 'revoke':
        return api.revoke(body);
      case 'revoke-all':
        return api.revokeAll(body);
    }
  }

  /**
   * A signed share action for the current session, under the per-app lock, with the counter re-read from the record
   * (`n + 1`; one retry with the API's `expected` on 409 bad_counter). The new counter is written and broadcast.
   */
  /** `guard` runs under the per-app lock, just before each attempt is signed and sent; if it throws, nothing is sent. */
  private async shareAction<T>(action: 'touch' | 'revoke' | 'revoke-all', after?: (r: RecordV1 | null) => Promise<void>, guard?: () => void): Promise<T> {
    const first = this.live();
    if (first) await this.persisted(first);
    const s = this.live();
    if (!s?.share || s !== first) throw notLoggedIn();
    return this.nextCounter(
      s.sessionPk,
      s.share,
      async (counter) => {
        guard?.();
        return (await this.callShare(s.keyPair, s.share!.shareId, counter, action)) as T;
      },
      after,
    );
  }

  /**
   * Runs `call` with the share's next counter, under the per-app lock: the counter re-read from the record (`n + 1`,
   * one retry with the API's `expected` on 409 bad_counter), then written and broadcast.
   */
  private async nextCounter<T>(sessionPk: Uint8Array, share: Share, call: (counter: number) => Promise<T>, after?: (r: RecordV1 | null) => Promise<void>): Promise<T> {
    return this.o.locks.request(this.lockName, async () => {
      const read = this.store ? await this.readRecord().catch(() => null) : null;
      const record = read && read !== 'invalid' && sameSession(read, { sessionPk, shareId: share.shareId }) ? read : null;
      let counter = Math.max(share.counter, record?.counter ?? 0) + 1;
      for (let attempt = 0; ; attempt++) {
        try {
          const result = await call(counter);
          share.counter = counter;
          if (record) {
            record.counter = counter;
            // Only over the same session's record: a logout's lockless delete (D949) is never undone.
            await this.store!.update(this.recordId, record);
          }
          await after?.(record);
          this.channel?.postMessage({ v: 1, t: 'counter', shareId: Uint8Array.from(share.shareId), counter });
          return result;
        } catch (e) {
          const expected = e instanceof ApiError ? badCounterExpected(e) : null;
          if (expected !== null && attempt === 0) {
            counter = expected;
            continue;
          }
          throw e;
        }
      }
    });
  }

  private onBroadcast(data: unknown): void {
    const m = parseVaultBroadcast(data);
    if (!m) return;
    if (m.t === 'identity') {
      this.adoptBroadcastIdentity(m);
      return;
    }
    if (m.t === 'links') {
      // Another tab relayed a link change: only this tab's cached sign-in methods go (never data, never a session end).
      this.dropAccountCache();
      return;
    }
    const s = this.session;
    if (m.t === 'counter') {
      if (s?.share && bytesEqual(s.share.shareId, m.shareId)) s.share.counter = Math.max(s.share.counter, m.counter);
      return;
    }
    if (m.t === 'revoked' || m.t === 'signedOut') {
      // Only the tabs holding that share: a stale tab's 410 must not end a newer session in another tab. `signedOut`
      // comes just before `revoked` when the share was revoked (D695): the session ends on it, with the reason, and
      // the `revoked` then finds nothing to end.
      const reason: DisconnectReason | undefined = m.t === 'signedOut' ? 'signed_out' : undefined;
      if (s?.share && bytesEqual(s.share.shareId, m.shareId)) this.endSession(true, { reason });
      if (this.dormant && bytesEqual(this.dormant.shareId, m.shareId)) this.dropDormant(true, reason);
      return;
    }
    // logout: the user logged out of this app on this device. An unlock in flight here is discarded (D949), and a
    // sign-in or link still running in this tab ends, as it would in the tab that logged out.
    this.logoutEpoch++;
    // D1026: `data.reason: 'logout'`: the page's own sign-out (here, another tab's), no failure to show.
    this.abortPending(new VaultError('login_cancelled', 'Logged out in another tab', { reason: 'logout' }));
    this.pendingLink?.abort(new VaultError('login_cancelled', 'Logged out in another tab'));
    for (const l of this.leavingLinks) l.abort(new VaultError('login_cancelled', 'Logged out in another tab'));
    if (s) this.endSession(true);
    this.dropDormant(true);
  }

  /**
   * D949: a 'session'-mode session whose record is gone, or now another session's, ended in another tab whose broadcast
   * this tab missed (it was frozen or in the back/forward cache): a logout, or a logout and a new sign-in. It ends
   * here, with no key request served first, `signed_out` when another session's record replaced it (as a newer sign-in
   * is, D695), and its own share (never the record's) is revoked, detached and best effort, in case the other tab's
   * revoke was lost. Checked when the tab is shown or restored, before each request that uses the key and before an
   * identity token. Never during this tab's own sign-in: a session whose share and record are still being made
   * (`persist`) or that has no share yet is skipped, and its share is set only once its record is written. A read
   * that fails changes nothing.
   */
  private async checkRecordKept(): Promise<void> {
    const store = this.store;
    if (!store) return;
    const s = this.session;
    const d = s ? null : this.dormant;
    if (s && (s.persistence !== 'session' || !s.share || s.persist)) return;
    if (!s && !d) return;
    const mine = s ? { keyPair: s.keyPair, sessionPk: s.sessionPk, shareId: Uint8Array.from(s.share!.shareId), counter: s.share!.counter } : { keyPair: d!.keyPair, sessionPk: d!.sessionPk, shareId: Uint8Array.from(d!.shareId), counter: 0 };
    let raw: unknown;
    try {
      raw = await store.get(this.recordId);
    } catch {
      return;
    }
    const gone = raw === undefined || raw === null;
    if (!gone && sameStoredSession(raw, { sessionPk: mine.sessionPk, shareId: mine.shareId })) return;
    // Only if this tab is still on that session (no sign-in of its own finished while the record was read).
    if (s ? this.session !== s : this.dormant !== d) return;
    const reason: DisconnectReason | undefined = gone ? undefined : 'signed_out';
    void this.startLogoutRevoke({ keyPair: mine.keyPair, share: { shareId: mine.shareId, counter: mine.counter } }).catch(() => undefined);
    if (s) this.endSession(true, reason ? { reason } : {});
    else this.dropDormant(true, reason);
    throw reason ? new VaultError(ErrorCode.disconnected, 'This session was signed out', { reason }) : disconnected('Logged out');
  }

  // ---- logout and lost device ----

  /**
   * Logout (docs/batch-b-spec.md "Logout") is app-wide on this device, and local first (D949): the device is signed out
   * before the reply, and the API is told after it, without waiting for its answer.
   *
   *  1. The logout epoch moves on (an unlock in flight in this tab is never adopted), a sign-in or link pending in
   *     this tab is aborted (`login_cancelled`), and a share still being made is cancelled.
   *  2. This tab's session (or dormant session) ends at once: PRK zeroed, open approval windows and an export ended.
   *  3. The record is read and deleted in one transaction, without the per-app lock: another holder may be waiting on
   *     the network (an unlock, a touch), and every record write checks in its own transaction that the record is
   *     still this session's (RecordStore.update), so nothing brings it back. `logout` is broadcast to the other tabs.
   *  4. The server revokes are signed and sent (keepalive), not awaited: this tab's share and the share of the record
   *     taken if it is another session's (a newer sign-in in another tab).
   *  5. The reply. If the record couldn't be deleted, the reply waits for the revokes (at most
   *     LOGOUT_REVOKE_TIMEOUT_MS): a revoked share makes the record useless (its next unlock is refused and deletes it).
   *     If they fail too, the logout fails (`storage_unavailable`, `data.reason: 'logout_incomplete'`).
   *  6. After the reply, under the lock, the record is taken once more: one a sign-in in another tab wrote meanwhile
   *     (that tab ends on the broadcast; this is for a tab that missed it). Its share is revoked the same way.
   */
  private async logout(): Promise<void> {
    this.logoutEpoch++;
    // D1019: first, and at once (localStorage is synchronous): the delete below is asynchronous, and a page may go away
    // before the browser has run it. Without a store (this browser refused it at this load) nothing is deleted below,
    // and a mark already set stays: the first load whose storage works finishes the sign-out.
    if (this.store) this.markSignedOut();
    const s = this.live();
    const d = s ? null : this.dormant;
    // A share still being made for this login is revoked by its own job once it exists, and no record is written for
    // it (D79): logout doesn't wait for it.
    if (s?.persist) s.persist.cancelled = true;
    // D1026: the sign-in's page hears this at once (`finishLoginInner`), with `data.reason: 'logout'`: its own act.
    this.abortPending(new VaultError('login_cancelled', 'Logged out', { reason: 'logout' }));
    this.pendingLink?.abort(new VaultError('login_cancelled', 'Logged out'));
    for (const l of this.leavingLinks) l.abort(new VaultError('login_cancelled', 'Logged out'));
    // D990: a sign-out takes the sign-in card away (its loading words, a failure's "Try again").
    this.signinCard?.dispose();
    this.shareSheet?.cancel();
    this.methodsSeen = null;
    // This tab's copy is cleared first: in 'none' mode that is the consent itself, which is then stopped on the API. In
    // 'session' mode the record holds the consent until the delete below, and it ends on the API with the share.
    if (s) {
      const id = s.share ? null : (s.consent?.consentId ?? null);
      s.consent = null;
      if (id) this.sendConsentRevoke({ keyPair: s.keyPair, sessionPk: s.sessionPk, share: null }, id);
    }
    // What the server revoke needs (the session key and the share), kept only until that call settles.
    const own: { keyPair: CryptoKeyPair; sessionPk: Uint8Array; share: { shareId: Uint8Array; counter: number } } | null = s?.share
      ? { keyPair: s.keyPair, sessionPk: s.sessionPk, share: { shareId: Uint8Array.from(s.share.shareId), counter: s.share.counter } }
      : d
        ? { keyPair: d.keyPair, sessionPk: d.sessionPk, share: { shareId: Uint8Array.from(d.shareId), counter: 0 } }
        : null;
    if (s && this.session === s) this.endSession(false);
    const wasDormant = this.dormant !== null;
    this.dropDormant(false);

    const store = this.store;
    const targets: { keyPair: CryptoKeyPair; share: { shareId: Uint8Array; counter: number } }[] = [];
    // The shares already set to be revoked, so a record taken twice (or this tab's own) is revoked once.
    const planned = (shareId: Uint8Array): boolean => (own !== null && bytesEqual(own.share.shareId, shareId)) || targets.some((x) => bytesEqual(x.share.shareId, shareId));
    const take = async (): Promise<RecordV1 | null> => {
      const raw = await store!.take(this.recordId);
      await store!.delete(nearRecordedKey(this.recordId)).catch(() => undefined);
      return raw === undefined || raw === null ? null : parseRecord(raw);
    };
    const note = (r: RecordV1 | null): void => {
      if (!r) return;
      if (own && sameSession(r, { sessionPk: own.sessionPk, shareId: own.share.shareId })) own.share.counter = Math.max(own.share.counter, r.counter);
      else if (!planned(r.shareId)) targets.push({ keyPair: r.sessionKeyPair, share: { shareId: r.shareId, counter: r.counter } });
    };
    // Without a store nothing is stored.
    let removed = store === null;
    if (store) {
      try {
        note(await take());
        removed = true;
        this.clearSignedOutMark();
      } catch {
        // Once more, as a plain read then a plain delete (the one transaction may be what failed): the record read is
        // revoked as above when it is another session's. One written between the two is deleted unread; it is left
        // to the detached take below if it comes back, else to its share's idle limit (it opens nothing here: its
        // record is gone).
        note(
          await store.get(this.recordId).then(
            (raw) => (raw === undefined || raw === null ? null : parseRecord(raw)),
            () => null,
          ),
        );
        removed = await this.dropRecordAt(store).then(
          () => true,
          () => false,
        );
        // A record the browser would not delete keeps its mark: the next start tries again, and unlocks nothing.
        if (removed) this.clearSignedOutMark();
      }
    }
    this.channel?.postMessage({ v: 1, t: 'logout' });
    if (s || wasDormant) this.emit('accountsChanged', { addresses: null });

    // Signed and sent before the reply, so a page that goes away right after it has already sent them.
    const started = await Promise.all([...(own ? [own] : []), ...targets].map((x) => this.startLogoutRevoke(x).catch(() => ({ done: Promise.resolve(false) }))));
    if (store) {
      // Detached, after the reply: a record a sign-in in another tab wrote meanwhile (it waited for the lock).
      void this.o.locks
        .request(this.lockName, async () => {
          const before = targets.length;
          note(await take().catch(() => null));
          for (const x of targets.slice(before)) void this.startLogoutRevoke(x).catch(() => undefined);
        })
        .catch(() => undefined);
    }
    if (removed) return;
    // The record is still on this device: the logout counts only if its share is revoked.
    const ended = started.length > 0 && (await Promise.all(started.map((x) => x.done))).every(Boolean);
    if (!ended) {
      throw new VaultError('storage_unavailable', 'Signed out in this tab, but this browser kept the saved sign-in and Journear Passport could not be reached. Try again.', { reason: 'logout_incomplete' });
    }
  }

  /** D1019: the sign-out mark's key, per record (app, scope and signer), as the stored session's. */
  private get signedOutKey(): string {
    return SIGNED_OUT_KEY_PREFIX + this.recordId;
  }

  /** D1019: notes, synchronously, that this app was signed out on this device. Best effort (a browser may refuse localStorage). */
  private markSignedOut(): void {
    try {
      this.o.keptStore?.setItem(this.signedOutKey, '1');
    } catch {
      // Refused: the sign-out goes on as before D1019.
    }
  }

  /** D1019: whether a sign-out is marked and not finished. An unreadable localStorage reads as "none". */
  private signedOutMarked(): boolean {
    try {
      return (this.o.keptStore?.getItem(this.signedOutKey) ?? null) !== null;
    } catch {
      return false;
    }
  }

  private clearSignedOutMark(): void {
    try {
      this.o.keptStore?.removeItem(this.signedOutKey);
    } catch {
      // Left (a browser that took the mark and now refuses its removal): the next start signs out once more.
    }
  }

  private async revokeOtherDevices(): Promise<PortResultMap['hana_revokeOtherDevices']> {
    const first = this.live();
    if (!first) throw notLoggedIn();
    // Right after a login its share may still be in the making: wait for it rather than refuse.
    await this.persisted(first);
    const s = this.live();
    if (s !== first) throw sessionEnded(first);
    const share = s.share;
    if (!share) throw new VaultError(ErrorCode.unauthorized, 'This app does not keep the wallet across reloads', { reason: 'persistence_off' });
    if (share.createdAt === null || this.clock.now() - share.createdAt >= FRESH_LOGIN_MS) {
      throw new VaultError(ErrorCode.unauthorized, 'Only within 5 minutes of a fresh sign-in', { reason: 'share_not_fresh' });
    }
    try {
      const r = await this.shareAction<{ revoked: number }>('revoke-all');
      return { revoked: r.revoked };
    } catch (e) {
      if (e instanceof ApiError && e.code === 'share_not_fresh') throw new VaultError(ErrorCode.unauthorized, 'Only within 5 minutes of a fresh sign-in', { reason: 'share_not_fresh' }).fromRequest(e);
      if (e instanceof ApiError && (e.status === 404 || e.status === 410)) {
        // Signed out only when the API says revoked (D695); an expired or unknown share ends without a reason.
        const signedOut = this.shareRevoked(e);
        await this.deleteRecordIf(s).catch(() => undefined);
        this.broadcastRevoked(share.shareId, signedOut);
        if (this.session === s) this.endSession(true, signedOut ? { reason: 'signed_out' } : {});
        throw sessionEnded(s, 'This session was revoked').fromRequest(e);
      }
      throw e instanceof ApiError ? apiErrorToVault(e) : e;
    }
  }

  /**
   * After a signature a person approved: the tab notes the press (`personSeen`: the whole person check of a session
   * with no server share, see `personHere`), and the API is told with a touch, which slides the server idle limit and
   * writes the share's `last_approved_at` (D971: what the auto-approve person check and Passport Home read). Best
   * effort. Never called for an auto-signature (D539).
   *
   * At most one touch per TOUCH_EVERY_MS and tab (but at once while the API says the consent is `'idle'`). A press
   * inside that window is not dropped: it is reported by one delayed touch at the window's end, so the API's time is
   * never left behind the last press by more than a late or lost touch (another tab's auto-approve check reads the
   * API's time, not this tab's memory).
   *
   * SECURITY (the property the person check rests on): a touch is sent only for a press. The timer is armed here,
   * for the press just made, and by that press's own failed touch, once (`sendTouch`); nothing else arms it, it never
   * re-arms itself, and it reports nothing once the press is more than TOUCH_EVERY_MS old: that is checked when the
   * touch is started (a timer that fires late, after the device slept, is dropped) and again under the per-app lock
   * just before each attempt is signed (a touch that waited behind another tab's call is dropped too). A signed
   * touch is given up after TOUCH_TIMEOUT_MS. So the API's `last_approved_at` is never later than a real press plus
   * TOUCH_EVERY_MS plus TOUCH_TIMEOUT_MS, plus whatever the network does to a request already sent; and a page with
   * nobody there causes no touch at all.
   */
  private maybeTouch(): void {
    const s = this.live();
    if (!s) return;
    const press = { at: this.clock.now(), perf: this.perfNow() };
    s.personSeen = press;
    if (!s.share) return;
    s.unreported = { ...press, retried: false };
    const wait = Math.min(s.lastTouchAt + TOUCH_EVERY_MS - press.at, TOUCH_EVERY_MS);
    // While the API's last word on this session's consent is `'idle'`, a press is reported at once, whatever the
    // window: it is what makes auto-approve work again, and the API is waiting to hear of it.
    if (wait <= 0 || this.consentRead?.status === 'idle') this.sendTouch(s);
    else this.armTouch(s, wait);
  }

  /** Arms the one delayed touch of this session, unless one is already armed (it reports the latest press). */
  private armTouch(s: Session, ms: number): void {
    if (s.touchTimer !== null && s.touchTimer !== undefined) return;
    s.touchTimer = this.timers.setTimeout(() => {
      s.touchTimer = null;
      if (this.live() === s) this.sendTouch(s);
    }, ms);
  }

  /**
   * Sends the touch for the press not yet reported, if there is one and it is recent enough to report. If the API
   * gives no answer (`unlockUnanswered`: the network, the time limit, a 5xx, a 429, a page that isn't its JSON), the
   * press is sent once more after TOUCH_RETRY_MS. A refusal the API did answer with (a 400, 401, 403, a counter it
   * won't take) is not retried. After either, the next press sends its touch at once, whatever the window.
   */
  private sendTouch(s: Session): void {
    this.timers.clearTimeout(s.touchTimer);
    s.touchTimer = null;
    const press = s.unreported;
    const share = s.share;
    s.unreported = null;
    if (!press || !share) return;
    const at = this.clock.now();
    const perf = this.perfNow();
    // Too old to report as "a person is here": the timer fired late. The API's time stays where it is.
    const tooOld = (): boolean => Math.max(this.clock.now() - press.at, this.perfNow() - press.perf) > TOUCH_EVERY_MS;
    if (tooOld()) return;
    const before = s.lastTouchAt;
    s.lastTouchAt = at;
    // The same check again under the lock, just before signing: the wait for the lock (another tab's call that the
    // API is slow to answer) has no limit of its own, and a press must not be reported late.
    let dropped = false;
    const guard = (): void => {
      if (!tooOld()) return;
      dropped = true;
      throw new Error('touch dropped: the press is too old to report');
    };
    const landed = (): void => {
      s.touchLandedPerf = this.perfNow();
      this.noteShareLive(share, at, perf);
    };
    const sent = this.shareAction('touch', undefined, guard).then(landed, (e: unknown) => {
      if (this.session !== s) return;
      if (e instanceof ApiError && (e.status === 404 || e.status === 410)) {
        // Signed out only when the API says revoked (D695); an expired or unknown share ends without a reason.
        const signedOut = this.shareRevoked(e);
        void this.deleteRecordIf(s).catch(() => undefined);
        this.broadcastRevoked(share.shareId, signedOut);
        this.endSession(true, signedOut ? { reason: 'signed_out' } : {});
        return;
      }
      // The API was not told (no answer, a refusal, or the touch was dropped as too late). The window didn't start:
      // the next press sends at once.
      if (s.lastTouchAt === at) s.lastTouchAt = before;
      if (s.unreported) {
        // A newer press came in meanwhile, waiting for a window that never started: report it soon instead.
        this.timers.clearTimeout(s.touchTimer);
        s.touchTimer = null;
        this.armTouch(s, TOUCH_RETRY_MS);
      } else if (!dropped && unlockUnanswered(e) && !press.retried) {
        s.unreported = { ...press, retried: true };
        this.armTouch(s, TOUCH_RETRY_MS);
      }
    });
    s.touching = sent;
    void sent.finally(() => {
      if (s.touching === sent) s.touching = null;
    });
  }

  // ---- wallet directory (D310, D317) ----

  /**
   * Right after the login's result is on its way (a timer, so the signatures never delay it), while the session is
   * still this one and PRK is in memory, signs its wallet records and the session signature over the request and
   * sends them without waiting (wallet-record.ts): one call, a 15 s limit, every failure dropped. The login's result
   * never depends on it. At an unlock (`unlock`), only when NEAR should be recorded and this session's NEAR record
   * isn't marked as recorded yet (D756): how a user who signed in before NEAR, or with an older SDK, gets the row.
   */
  private recordWallets(s: Session, unlock = false): void {
    this.timers.setTimeout(() => void this.sendWalletRecords(s, unlock), 0);
  }

  /**
   * D982 piece 4c: the record write of a full sign-in whose early part allowed one (early-write.ts), or null. Its sends
   * go only while this session is still the signed-in one.
   */
  private earlyWriterFor(s: Session, success: LoginSuccess, writing: NonNullable<EarlyWriteDeps['writing']>): EarlyWriter | null {
    const plan = success.earlyWrite;
    const api = this.api;
    if (!plan || !api || plan.path !== s.path) return null;
    try {
      return new EarlyWriter(
        plan,
        {
          envName: this.env.name,
          signer: this.env.signer,
          appId: this.config.appId,
          scopeId: this.config.scopeId,
          path: s.path,
          sessionPublicKey: Uint8Array.from(s.sessionPk),
          addresses: { stellar: s.addresses.stellar, evm: s.addresses.evm, near: s.addresses.near },
          sign: async (message) => new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, s.keyPair.privateKey, message)),
          now: () => this.clock.now(),
        },
        { api, live: () => this.api === api && this.session === s, writing, ...(this.o.earlyTrack ? { track: this.o.earlyTrack } : {}) },
      );
    } catch {
      return null;
    }
  }

  private async sendWalletRecords(s: Session, unlock: boolean): Promise<void> {
    const api = this.api;
    const live = () => this.api === api && this.session === s && !s.prk.every((b) => b === 0);
    // A session that already ended (or went dormant: PRK zeroed) records nothing; the next login does.
    if (!api || !live()) return;
    // NEAR (D755) only for an SDK of 0.4.0 or later (the partner sees in its console what its SDK hands out, D725) and
    // only to an API that takes it (an older API refuses a three-chain body, which would lose the other two).
    const app = this.sdkTakesNear ? await this.appConfig().catch(() => null) : null;
    const withNear = this.sdkTakesNear && apiTakesNear(app);
    // Solana (D1099) only beside NEAR, for an SDK of 0.9.0 or later, in a build with the switch on (only then has the
    // session a Solana address), and only to an API that takes it (an older API refuses a four-chain body). An unlock
    // resends it only with NEAR's resend; otherwise the next sign-in records it (the rows are upserts).
    const withSolana = withNear && this.sdkTakesSolana && this.solana !== null && s.addresses.solana !== undefined && apiTakesSolana(app);
    // Sui (Sui phase 1) the same way: only beside NEAR, for an SDK of 0.9.0 or later, in a build with the switch on, and
    // only to an API that takes it.
    const withSui = withNear && this.sdkTakesSui && this.sui !== null && s.addresses.sui !== undefined && apiTakesSui(app);
    if (unlock && (!withNear || (await this.nearRecorded(s)))) return;
    if (!live()) return;
    const ctx = { env: this.env.name, signer: this.env.signer, appId: this.config.appId, scopeId: this.config.scopeId, path: s.path, sessionPublicKey: s.sessionPk, issuedAtMs: this.clock.now() };
    let signed;
    try {
      // The digest is refused as a raw EVM request from now on, before the next await (D179, D317).
      s.recordDigest = walletRecordEvmDigest(ctx, s.addresses.evm);
      // The chain keys sign synchronously inside (PRK checked live just above); then the session key, asynchronously.
      signed = await signWalletRecords(s.prk, s.keyPair.privateKey, ctx, {
        stellar: s.addresses.stellar,
        evm: s.addresses.evm,
        ...(withNear ? { near: s.addresses.near } : {}),
        ...(withSolana && s.addresses.solana !== undefined ? { solana: s.addresses.solana } : {}),
        ...(withSui && s.addresses.sui !== undefined ? { sui: s.addresses.sui } : {}),
      });
    } catch {
      return;
    }
    if (this.session !== s) return;
    void reportWallets((body, signal) => api.recordWallets(body, signal), signed.body, this.timers).then((answer) => {
      // D982 piece 4c: the full sign-in's answer (its `fingerprints`) to the record write; never an unlock's.
      if (!unlock) s.earlyWriter?.recordAnswered(answer);
      if (!withNear) return;
      if (nearRecordedIn(answer)) {
        void this.markNearRecorded(s, null).catch(() => undefined);
        return;
      }
      // D763: `near: false` (no migration 0019, or a conflict, D762): no unlock resends before the wait is over.
      const refused = nearRefusedIn(answer);
      if (refused !== null) {
        const wait = refused === 'near_account_taken' || refused === 'near_account_mismatch' ? NEAR_RECORD_CONFLICT_DEFER_MS : NEAR_RECORD_DEFER_MS;
        void this.markNearRecorded(s, this.clock.now() + wait).catch(() => undefined);
      }
    });
  }

  /**
   * Whether an unlock should skip the NEAR record: the API already recorded this session's NEAR account, or answered
   * `near: false` for it less than the wait ago (the entry beside the record, D756, D763).
   */
  private async nearRecorded(s: Session): Promise<boolean> {
    const store = this.store;
    if (!store) return false;
    try {
      const mark = parseNearRecorded(await store.get(nearRecordedKey(this.recordId)));
      if (!mark || mark.sessionPk !== toHex(s.sessionPk)) return false;
      return mark.deferredUntilMs === null || this.clock.now() < mark.deferredUntilMs;
    } catch {
      return false;
    }
  }

  /**
   * Marks this session's NEAR account as recorded (`deferUntilMs` null) or as refused until then ('session' mode only:
   * a 'none' session has no record to unlock).
   */
  private async markNearRecorded(s: Session, deferUntilMs: number | null): Promise<void> {
    const store = this.store;
    // Only while the session is still this one: a logout's deletion is never followed by a stale mark.
    if (!store || s.persistence !== 'session' || this.session !== s) return;
    const sessionPk = toHex(s.sessionPk);
    await store.put(nearRecordedKey(this.recordId), deferUntilMs === null ? { v: 1, t: 'near-recorded', sessionPk } : { v: 1, t: 'near-deferred', sessionPk, untilMs: deferUntilMs });
  }

  // ---- partner identity token (docs/identity-token-spec.md) ----

  /**
   * The digests the session's EVM wallet proof and wallet record (D317) sign: a raw EVM request for either is refused
   * (signing.ts, D179).
   */
  private reservedEvmDigests(evm: string): Uint8Array[] {
    const pk = (this.session ?? this.dormant)?.sessionPk;
    const record = this.session?.recordDigest;
    return pk ? [sha256(walletProofMessage({ signer: this.env.signer, appId: this.config.appId, sessionPublicKey: pk }, 'evm', evm)), ...(record ? [record] : [])] : [];
  }

  /** The wallet proofs for a session, or null if they can't be made (no identity token then; logged as a code). */
  private walletProofsFor(prk: Uint8Array, sessionPk: Uint8Array, addresses: { stellar: string; evm: string }): WalletProofs | null {
    try {
      return makeWalletProofs(prk, { signer: this.env.signer, appId: this.config.appId, sessionPublicKey: sessionPk }, addresses);
    } catch {
      console.warn('[Journear Passport vault] Could not make the identity wallet proofs (wallet_proofs); identity tokens are unavailable for this session.');
      return null;
    }
  }

  /** Writes the proofs into a format-1 record (making it format 2), under the lock, if it is still this session's. */
  private async upgradeRecord(of: RecordV1, walletProofs: WalletProofs): Promise<void> {
    const store = this.store;
    if (!store) return;
    await this.o.locks.request(this.lockName, async () => {
      const r = await this.readRecord();
      if (r === null || r === 'invalid' || !sameSession(r, of) || r.walletProofs) return;
      await store.update(this.recordId, { ...r, v: RECORD_VERSION, walletProofs: copyProofs(walletProofs) });
    });
  }

  // ---- email sharing (D411, D438–D443; email-share.ts) ----

  /** The live or dormant session's consent signer and its sealed address. */
  private consentTarget(): { signer: ConsentSigner; held: { sealedEmail: string | null; emailState: Session['emailState'] }; sessionPk: Uint8Array } | null {
    const s = this.live() ?? this.liveDormant();
    if (!s || !this.parentOrigin) return null;
    return {
      signer: { signer: this.env.signer, appId: this.config.appId, parentOrigin: this.parentOrigin, sessionPublicKey: Uint8Array.from(s.sessionPk), privateKey: s.keyPair.privateKey },
      held: s,
      sessionPk: s.sessionPk,
    };
  }

  /** One consent call, signed now; a stale clock is corrected and the call tried once more (as a mint). */
  private async consentCall<T>(signer: ConsentSigner, action: 'state' | 'granted' | 'declined' | 'revoke', sealedEmail: string | null, call: (proof: Awaited<ReturnType<typeof consentProof>>) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const proof = await consentProof(signer, action, sealedEmail, this.clock.now());
      try {
        return await call(proof);
      } catch (e) {
        if (attempt === 0 && e instanceof ApiError && e.code === 'stale_proof') {
          this.clock.refresh(e.details.serverTimeMs);
          continue;
        }
        if (attempt === 0 && e instanceof ApiError && e.code === 'proof_replayed') continue;
        throw e;
      }
    }
  }

  /** The API's setting and state for the session's address (null sealedEmail: the account's, D441). */
  private consentState(signer: ConsentSigner, sealedEmail: string | null) {
    return this.consentCall(signer, 'state', sealedEmail, (proof) => this.api!.emailConsentState({ ...proof, ...(sealedEmail ? { sealedEmail } : {}) }));
  }

  /** Records an answer and tells the partner (`emailSharingChanged`); the cached identity token is dropped silently. */
  private async recordConsent(signer: ConsentSigner, held: { sealedEmail: string | null; emailState: Session['emailState'] }, answer: 'granted' | 'declined' | 'revoke'): Promise<'granted' | 'declined'> {
    let state: 'granted' | 'declined';
    if (answer === 'revoke') {
      await this.consentCall(signer, 'revoke', null, (proof) => this.api!.emailConsentRevoke(proof));
      state = 'declined';
    } else {
      const sealedEmail = held.sealedEmail;
      if (!sealedEmail) throw new VaultError('email_sharing_unavailable', 'Journear has no address for this session', { reason: 'no_address' });
      state = await this.consentCall(signer, answer, sealedEmail, (proof) => this.api!.emailConsentDecide({ ...proof, sealedEmail, decision: answer }));
    }
    held.emailState = state;
    // The next getIdentityToken() mints with the email or without it. Not identityTokenChanged(null): that means logged out.
    if (this.identity && bytesEqual(this.identity.sessionPk, signer.sessionPublicKey)) this.identity = null;
    if (this.sdkTakesEmailSharing) this.emit('emailSharingChanged', { state });
    return state;
  }

  /** The approval popup's "Stop sharing" (D442): every address of this app and account. */
  private async revokeEmailSharing(): Promise<boolean> {
    const t = this.consentTarget();
    if (!t) return false;
    try {
      await this.recordConsent(t.signer, t.held, 'revoke');
      return true;
    } catch {
      return false;
    }
  }

  /** D438: a sealed address that arrived after the login (google-record): kept with the session and in its record. */
  private attachSealedEmail(s: Session, blob: string | null): void {
    if (!blob || this.session !== s || s.sealedEmail) return;
    s.sealedEmail = blob;
    if (s.persistence !== 'session') return;
    void this.persisted(s)
      .then(() =>
        this.o.locks.request(this.lockName, async () => {
          const store = this.store;
          if (!store || this.session !== s) return;
          const r = await this.readRecord().catch(() => null);
          if (r === null || r === 'invalid' || !bytesEqual(r.sessionPk, s.sessionPk) || r.sealedEmail) return;
          await store.update(this.recordId, { ...r, sealedEmail: blob });
        }),
      )
      .catch(() => undefined);
  }

  /**
   * D995: an address saved in the session's own record after this tab took the session up. A second tab that unlocks
   * while the tab that signed in still waits for its email match gets a record with no address; the address is written
   * into the record moments later (attachSealedEmail), and this tab takes it from there before it next needs one (an
   * identity token's mint, the sharing sheet). Only this very session's record (`sessionPk`), only when the session has
   * none; a read that fails changes nothing.
   */
  private async takeRecordedEmail(held: { sealedEmail: string | null }, sessionPk: Uint8Array): Promise<void> {
    if (held.sealedEmail || !this.store) return;
    const r = await this.readRecord().catch(() => null);
    if (r === null || r === 'invalid' || !r.sealedEmail || !bytesEqual(r.sessionPk, sessionPk)) return;
    if (held.sealedEmail || (this.session ?? this.dormant) !== held) return;
    held.sealedEmail = r.sealedEmail;
  }

  private shareRequest(blob: string, state: 'not_asked' | 'declined' | 'granted', signer: ConsentSigner, ownGoogleClient: boolean) {
    return {
      pk: this.config.publishableKey,
      appName: this.config.appName,
      parentOrigin: signer.parentOrigin,
      ...(this.frame ? { frame: this.frame } : {}),
      logoUrl: this.logoUrl,
      ownGoogleClient,
      state,
      sealedEmail: blob,
      previewProof: () => consentProof(signer, 'preview', blob, this.clock.now()),
    };
  }

  private newSheet(expect: WindowRef | 'partner' | null, signer: ConsentSigner, held: { sealedEmail: string | null; emailState: Session['emailState'] }): ShareSheet {
    this.shareSheet?.cancel();
    const sheet = new ShareSheet(
      { authOrigin: this.env.authOrigin, parentWindow: this.host.parent, timers: this.timers, clock: this.clock, record: (answer) => this.recordConsent(signer, held, answer) },
      expect,
    );
    this.shareSheet = sheet;
    return sheet;
  }

  /**
   * D411's `at_login`: after the key passed its check and before the login is answered, the sheet in the login popup
   * (which went to `/share-email?from=login` instead of closing) when this user hasn't answered it for this address. A
   * closed popup, no address, the API's refusal or any failure: the login goes on, asked again next time.
   */
  private async loginEmailShare(s: Session, success: LoginSuccess): Promise<void> {
    const sheet = this.newSheet(success.popup, { signer: this.env.signer, appId: this.config.appId, parentOrigin: this.parentOrigin!, sessionPublicKey: Uint8Array.from(s.sessionPk), privateKey: s.keyPair.privateKey }, s);
    try {
      if (!s.sealedEmail && success.sealedEmailLater) this.attachSealedEmail(s, await success.sealedEmailLater);
      const blob = s.sealedEmail;
      if (!blob || !success.popup || this.session !== s) return sheet.dismiss();
      await this.persisted(s);
      if (this.session !== s) return sheet.dismiss();
      const signer = { signer: this.env.signer, appId: this.config.appId, parentOrigin: this.parentOrigin!, sessionPublicKey: Uint8Array.from(s.sessionPk), privateKey: s.keyPair.privateKey };
      const st = await this.consentState(signer, blob);
      s.emailState = st.state === 'unavailable' ? null : st.state;
      if (st.setting !== 'at_login' || st.state !== 'not_asked' || this.session !== s) return sheet.dismiss();
      const app = await this.appConfig().catch(() => null);
      await sheet.run(this.shareRequest(blob, 'not_asked', signer, app?.google?.mode === 'own'));
    } catch {
      sheet.dismiss();
    } finally {
      // A dismissed sheet stays routed until it answered its window's late hello (ShareSheet.dismiss).
      if (this.shareSheet === sheet && sheet.ended) this.shareSheet = null;
    }
  }

  /**
   * hana_requestEmailSharing (D411): the sheet in the window the SDK opened in the partner's click (or, blocked, the
   * one the vault's launcher opens), for the session's address. Already shared: the sheet offers "Stop sharing".
   */
  private async requestEmailSharing(popupBlocked: boolean): Promise<PortResultMap['hana_requestEmailSharing']> {
    const t = this.consentTarget();
    if (!t) throw notLoggedIn();
    if (this.pending || this.pendingLink) throw new VaultError('busy', 'A sign-in is already running');
    const sheet = this.newSheet(popupBlocked ? null : 'partner', t.signer, t.held);
    let intent: LauncherHandle | null = null;
    try {
      if (t.held === this.session) await this.persisted(this.session);
      // D995: a sign-in that went ahead of its email match: the address is on its way (bounded; never rejects).
      if (t.held === this.session) await this.session.emailArriving;
      await this.takeRecordedEmail(t.held, t.sessionPk);
      const blob = t.held.sealedEmail;
      let st;
      try {
        st = await this.consentState(t.signer, blob);
      } catch (e) {
        throw e instanceof ApiError && (e.code === 'session_ended' || e.status === 410)
          ? new VaultError('session_ended', 'The Journear Passport session has ended')
          : new VaultError('email_sharing_unavailable', 'Email sharing is unavailable, try again later', { reason: 'unavailable' });
      }
      t.held.emailState = st.state === 'unavailable' ? null : st.state;
      if (st.setting === 'off') throw new VaultError('email_sharing_unavailable', 'Email sharing is off for this app', { reason: 'off' });
      if (!blob || st.state === 'unavailable') throw new VaultError('email_sharing_unavailable', 'Journear has no address for this session; sign in again', { reason: 'no_address' });
      if (popupBlocked) {
        intent = this.launcher.push('Share your email in Journear Passport', () => {
          const w = this.host.open(`${this.env.authOrigin}/share-email?from=vault`, `hana-share-${randomHex128()}`, LOGIN_FEATURES);
          if (!w) return;
          sheet.adopt(w);
          intent?.remove();
          intent = null;
        });
      }
      const app = await this.appConfig().catch(() => null);
      const outcome: SheetOutcome = await sheet.run(this.shareRequest(blob, st.state, t.signer, app?.google?.mode === 'own'), popupBlocked ? SHARE_LAUNCHER_HELLO_MS : undefined);
      if (outcome === 'failed') throw new VaultError('email_sharing_unavailable', 'Journear could not record the answer, try again', { reason: 'unavailable' });
      return { state: outcome === 'kept' ? 'granted' : outcome };
    } catch (e) {
      sheet.dismiss();
      throw e;
    } finally {
      intent?.remove();
      // A dismissed sheet stays routed until it answered its window's late hello (ShareSheet.dismiss).
      if (this.shareSheet === sheet && sheet.ended) this.shareSheet = null;
    }
  }

  /** The session an identity token is for: the live one, or the dormant one (no PRK needed), with its key and proofs. */
  private identityTarget(): IdentityTarget | null {
    const s = this.live();
    if (s) return { sessionPk: s.sessionPk, keyPair: s.keyPair, proofs: s.walletProofs, live: s, dormant: null, hasShare: s.share !== null };
    const d = this.liveDormant();
    if (d) return { sessionPk: d.sessionPk, keyPair: d.keyPair, proofs: d.walletProofs, live: null, dormant: d, hasShare: true };
    return null;
  }

  private cachedIdentity(sessionPk: Uint8Array, maxAgeMs?: number): PortResultMap['hana_identityToken'] | null {
    const c = this.identity;
    if (!c || !bytesEqual(c.sessionPk, sessionPk) || !cacheUsable(c, this.clock.now(), maxAgeMs)) return null;
    return { identityToken: c.token, expiresAtMs: c.expiresAtMs };
  }

  /**
   * The cached token for `t`, handed out only after the share check (D692): a token is a server-verifiable sign-in the
   * partner's backend trusts for up to an hour, so a tab signed out from Hana Home (a hidden one included) must not keep
   * serving it. The same rule as before a signature: a `'live'` answer within a minute, else a check (the light read,
   * which never wakes a dormant session), else the 3-minute grace, else `share_unconfirmed`. Null when nothing usable
   * is cached; `'ended'` when the check ended the session (the caller answers as logged out). A mint needs no check:
   * the API checks the share itself.
   */
  private async checkedCachedIdentity(t: IdentityTarget, maxAgeMs?: number): Promise<PortResultMap['hana_identityToken'] | 'ended' | null> {
    if (!this.cachedIdentity(t.sessionPk, maxAgeMs)) return null;
    const h: ShareHolder | null = t.live ? (t.live.share ? { kind: 'live', s: t.live, share: t.live.share } : null) : t.dormant ? { kind: 'dormant', d: t.dormant } : null;
    if (!(await this.confirmHolder(h))) return 'ended';
    return this.cachedIdentity(t.sessionPk, maxAgeMs);
  }

  /** Drops the identity token (the session ended or was replaced) and tells the partner page. */
  private dropIdentity(): void {
    if (!this.identity) return;
    this.identity = null;
    this.emit('identityTokenChanged', { identityToken: null, expiresAtMs: null });
  }

  /** Another tab's token for this tab's session (live or dormant): cached and reported, if it is newer. */
  private adoptBroadcastIdentity(m: Extract<VaultBroadcast, { t: 'identity' }>): void {
    const s = this.session ?? this.dormant;
    if (!s || !bytesEqual(s.sessionPk, m.sessionPk)) return;
    // D995: this tab's address is still on its way, so a token another tab minted meanwhile (it unlocked from the
    // record, which has no address yet) cannot carry it: not cached here, so this tab's own first token waits and does.
    if (this.session?.emailArriving) return;
    const c = this.identity;
    if (c && bytesEqual(c.sessionPk, m.sessionPk) && c.iatMs >= m.iatMs) return;
    this.identity = { sessionPk: Uint8Array.from(m.sessionPk), token: m.identityToken, iatMs: m.iatMs, expiresAtMs: m.expiresAtMs };
    this.emit('identityTokenChanged', { identityToken: m.identityToken, expiresAtMs: m.expiresAtMs });
  }

  /**
   * hana_identityToken: the cached token while it is fresh enough (cacheUsable), else a mint under the per-app Web
   * Lock (a tab that waited finds the token another tab just minted). Logged out: nulls, never an error.
   */
  private async identityToken(maxAgeMs?: number): Promise<PortResultMap['hana_identityToken']> {
    const none = { identityToken: null, expiresAtMs: null };
    const first = this.identityTarget();
    if (!first) return none;
    const hit = await this.checkedCachedIdentity(first, maxAgeMs);
    if (hit === 'ended') return none;
    if (hit) return hit;
    // Right after a login the share may still be in the making (D79): the API needs it in 'session' mode.
    if (first.live) await this.persisted(first.live);
    // D995: a sign-in that went ahead of its email match: the token waits for the address on its way (bounded; never
    // rejects), so the first token after a sign-in carries the shared email exactly as it did after an awaited match.
    if (first.live) await first.live.emailArriving;
    return this.o.locks.request(this.identityLockName, async () => {
      const t = this.identityTarget();
      if (!t) return none;
      const cached = await this.checkedCachedIdentity(t, maxAgeMs);
      if (cached === 'ended') return none;
      if (cached) return cached;
      const held = t.live ?? t.dormant;
      if (held) await this.takeRecordedEmail(held, t.sessionPk);
      return this.mintIdentity(t);
    });
  }

  private async mintIdentity(t: IdentityTarget): Promise<PortResultMap['hana_identityToken']> {
    // An app that keeps logins checks the session's share: a session this browser couldn't persist has none (D79).
    if (this.config.settings.persistence === 'session' && !t.hasShare) {
      throw new VaultError('identity_unavailable', 'This browser could not keep the Journear Passport session, so it has no identity token', { reason: 'no_share' });
    }
    const proofs = t.proofs;
    if (!proofs) throw new VaultError('identity_unavailable', 'Identity tokens are unavailable for this session', { reason: 'no_wallet_proofs' });
    const sessionPk = Uint8Array.from(t.sessionPk);
    for (let attempt = 0; ; attempt++) {
      const body = await mintBody(t.keyPair.privateKey, {
        signer: this.env.signer,
        appId: this.config.appId,
        sessionPublicKey: sessionPk,
        parentOrigin: this.parentOrigin!,
        issuedAtMs: this.clock.now(),
        proofs,
        sealedEmail: (t.live ?? t.dormant)?.sealedEmail ?? null,
      });
      let res;
      try {
        res = await this.api!.identityToken(body);
      } catch (e) {
        if (!(e instanceof ApiError)) throw new VaultError('identity_unavailable', 'Identity tokens are unavailable, try again later');
        // A clock that drifted: the API's time comes with the refusal. A replay can only be a nonce collision. Once each.
        if (attempt === 0 && e.code === 'stale_proof') {
          this.clock.refresh(e.details.serverTimeMs);
          continue;
        }
        if (attempt === 0 && e.code === 'proof_replayed') continue;
        throw this.identityError(e, t);
      }
      const now = this.identityTarget();
      // The session ended or changed while the request was in flight: its token is no longer anyone's.
      if (!now || !bytesEqual(now.sessionPk, sessionPk)) return { identityToken: null, expiresAtMs: null };
      const iatMs = tokenIatMs(res.identityToken) ?? this.clock.now();
      // D411: the token says where sharing stands for this session (the approval popup's "Stop sharing" reads it).
      const held = now.live ?? now.dormant;
      if (held) held.emailState = res.emailStatus === 'included' ? 'granted' : res.emailStatus === 'declined' ? 'declined' : res.emailStatus === 'not_asked' ? 'not_asked' : held.emailState;
      this.identity = { sessionPk, token: res.identityToken, iatMs, expiresAtMs: res.expiresAtMs };
      this.channel?.postMessage({ v: 1, t: 'identity', sessionPk: Uint8Array.from(sessionPk), identityToken: res.identityToken, iatMs, expiresAtMs: res.expiresAtMs });
      const state = { identityToken: res.identityToken, expiresAtMs: res.expiresAtMs };
      this.emit('identityTokenChanged', state);
      return state;
    }
  }

  /**
   * A refused mint as a port error. `410 session_ended`: the share or the on-chain session is gone, so the session ends
   * here too (record deleted, other tabs told, `sessionExpired`). `410 session_ending`: less than 30 s left; the session
   * ends on its own timers.
   */
  private identityError(e: ApiError, t: IdentityTarget): VaultError {
    return this.identityRefusal(e, t).fromRequest(e);
  }

  private identityRefusal(e: ApiError, t: IdentityTarget): VaultError {
    if (e.code === 'session_ended') {
      // The share revoked (D695): `data.reason` says signed out; the event stays `sessionExpired`, as before.
      const signedOut = this.shareRevoked(e);
      this.endIdentitySession(t, signedOut);
      return new VaultError('session_ended', 'The Journear Passport session has ended', signedOut ? { reason: 'signed_out' satisfies DisconnectReason } : undefined);
    }
    if (e.code === 'session_ending') return new VaultError('session_ended', 'The Journear Passport session ends in less than 30 seconds', { reason: 'session_ending' });
    if (e.status === 429) return new VaultError('rate_limited', 'Too many identity token requests, try again later');
    if (e.code === 'app_suspended' || e.code === 'origin_not_allowed' || e.code === 'scope_conflict') return apiErrorToVault(e);
    return new VaultError('identity_unavailable', 'Identity tokens are unavailable, try again later', { api: `${e.status} ${e.code}`.slice(0, 80) });
  }

  private endIdentitySession(t: IdentityTarget, signedOut: boolean): void {
    const s = t.live;
    if (s && this.session === s) {
      const share = s.share;
      if (share) {
        void this.deleteRecordIf(s).catch(() => undefined);
        this.broadcastRevoked(share.shareId, signedOut);
      }
      this.endSession(false, signedOut ? { reason: 'signed_out' } : {});
    } else if (t.dormant && this.dormant === t.dormant) {
      const d = t.dormant;
      void this.deleteRecordIf({ sessionPk: d.sessionPk, share: { shareId: d.shareId, counter: 0, createdAt: null } }).catch(() => undefined);
      this.broadcastRevoked(d.shareId, signedOut);
      this.dropDormant(false);
    } else return;
    this.emit('sessionExpired', null);
    this.emit('accountsChanged', { addresses: null });
  }

  // ---- signing ----

  private async sign(request: SignRequest): Promise<unknown> {
    const s = this.live();
    if (!s) throw notLoggedIn();
    // Raw signing is re-read before every raw request and every message that is a blind hash, which follows the same
    // rule (setting it to 'off' takes effect in open tabs). A test app's is refused outright (approvalSubject), with no
    // API read. refuseEarly read it already, before any wake; read again here only when that is no longer fresh.
    const rawSign: RawSign = Vault.needsRawSign(request) && !this.testApp ? await this.freshRawSign() : 'off';
    if (this.live() !== s) throw sessionEnded(s);
    // A test app's mainnet request (D39) is signed only under the mainnet demo (D428), confirmed fresh.
    const demo = this.testApp && Vault.namesMainnet(request);
    const mainnetDemo = demo ? await this.freshMainnetDemo() : null;
    if (this.live() !== s) throw sessionEnded(s);
    const signingAddresses = this.signingAddresses(s.addresses);
    const rules: SubjectRules = {
      rawSign,
      testApp: this.testApp,
      mainnetDemo,
      reservedEvmDigests: this.reservedEvmDigests(s.addresses.evm),
      ...this.solanaTokenRules(request),
      ...this.suiTokenRules(request),
      ...this.solanaMainnetRules(),
      ...this.suiMainnetRules(),
      ...this.suiSodaxRules(request, mainnetDemo?.nowMs ?? null),
      ...this.solanaSodaxRules(request, mainnetDemo?.nowMs ?? null),
    };
    // M5g: a Sodax deposit from Sui that hands over whole coins has no amount in its bytes. Under the demo's Sodax option
    // only, its coins' balances are read first, at the exact versions and digests the bytes name, from both mainnet
    // providers, which must agree (chain-network.ts readSuiWholeCoin); the subject is then read, valued and capped with
    // that amount, bound to exactly those coins. Any other request asks nothing here.
    const sodaxOption = request.method === 'sui_signTransaction' ? suiSodaxOptions(rules, signingAddresses) : undefined;
    if (sodaxOption && rules.sodaxSui && signingAddresses.sui !== undefined) {
      let bytes: Uint8Array;
      try {
        bytes = approvalContent(request).bytes;
      } catch {
        throw new VaultError(ErrorCode.unauthorized, 'The request is malformed', { reason: 'invalid_request' });
      }
      const wholeCoin = await readSuiWholeCoin(this.suiViews(), bytes, signingAddresses.sui, sodaxOption);
      if (this.live() !== s) throw sessionEnded(s);
      if (wholeCoin) rules.sodaxSui = { ...rules.sodaxSui, wholeCoin };
    }
    const subject = this.subjectOf(request, signingAddresses, rules);
    // D726: NEAR's bytes name no network, so the network a request claims is checked on this env's RPC before any
    // popup (a refusal costs no click). A transaction's block hash ties it to one network: every app's testnet claim
    // must name a testnet block (the popup then shows the network as checked), and a mainnet claim must not. A test
    // app's delegate action must be bound to testnet by its key, nonce and expiry (checkNearDelegate).
    if (request.method === 'near_signTransaction') {
      await this.checkNearBlock(subject.bytes, request.params.network);
      if (this.live() !== s) throw sessionEnded(s);
    }
    if (this.testApp && request.method === 'near_signDelegateAction') {
      await this.checkNearDelegate(subject.bytes, s);
      if (this.live() !== s) throw sessionEnded(s);
    }
    // Solana phase 1: the message names no network either; its recent blockhash must be a current one of the network
    // the request names on that network's providers, each first proved on it by its genesis hash, before any popup
    // (chain-network.ts). M3d: one network value end to end: read once from the request into the subject's context
    // (approvalContent), and that value, never the request again, is what the providers are asked about here, what the
    // window shows (the digest binds it) and what the signer is given (signing.ts approvedSolanaNetwork). A mainnet
    // request gets here only under the demo's rule, after the staff switch was read fresh (freshMainnetDemo, above).
    const solanaNetwork = 'solanaNetwork' in subject.context ? subject.context.solanaNetwork : null;
    if (request.method === 'solana_signTransaction') {
      if (solanaNetwork === null) throw new Error('A Solana subject without its network');
      await checkSolanaNetwork(this.solanaViews(), subject.bytes, solanaNetwork);
      if (this.live() !== s) throw sessionEnded(s);
    }
    // M6g: a Sodax deposit from Solana (the staff demo only: solanaSodaxRules, read whole by approvalSubject) also needs
    // gate 1 before any popup: Sodax's programs and config exactly as reviewed, on every mainnet provider
    // (chain-network.ts checkSodaxSolanaUpgrade). Asked again just before the key is used, below.
    const solanaDeposit = solanaSodaxDeposit(request, subject, rules, signingAddresses);
    if (solanaDeposit) {
      await checkSodaxSolanaUpgrade(this.solanaViews());
      if (this.live() !== s) throw sessionEnded(s);
    }
    // Sui phase 1: the transaction names its network only through the objects it spends; its gas coins must exist as
    // coins of this address on the network named on that network's providers, each first proved on it by its chain
    // identifier, before any popup (chain-network.ts). M3e, as Solana's: one network value end to end, the subject's
    // (read once from the request into its context), never the request again: what the providers are asked about here
    // (with the rule run for that network), what the window shows and what the signer is given (signing.ts
    // approvedSuiNetwork). A mainnet request gets here only under the demo's rule, after the staff switch was read
    // fresh. A Sui send has no ask again before signing: a coin at its version and digest is a fixed fact, not a
    // freshness one (a spent coin fails on chain).
    // M5f: a Sodax deposit from Sui (the staff demo only: suiSodaxRules) is asked about with the same option the signing
    // rule read it with, so its own coins are vouched for by both mainnet providers beside the gas coins; only the option
    // that check gives back is passed to the signer (`suiSodax`), never one built after it.
    const suiNetwork = 'suiNetwork' in subject.context ? subject.context.suiNetwork : null;
    let suiSodax: SuiSodaxOptions | null = null;
    if (request.method === 'sui_signTransaction') {
      if (suiNetwork === null) throw new Error('A Sui subject without its network');
      suiSodax = await checkSuiNetwork(this.suiViews(), subject.bytes, subject.address, suiNetwork, suiSodaxOptions(rules, signingAddresses));
      if (this.live() !== s) throw sessionEnded(s);
    }
    // A mainnet demo request always gets the approval popup and its banner: never auto-approved.
    const eligible = !demo && !NEVER_AUTO_APPROVED_KINDS.has(subject.kind);
    // The policy read below also names the consent, so it is loaded first: one read then answers both.
    if (eligible && this.policy && !s.consent) await this.withConsent(s, async (c) => ({ value: c }));
    if (this.live() !== s) throw sessionEnded(s);
    const policy = eligible ? await this.freshPolicy() : null;
    if (this.live() !== s) throw sessionEnded(s);
    let note: { label: string; active: boolean; reason?: string } | undefined;
    // The approval window's "Auto-approve is paused" line (`pausedLine`): only for a request the consent covers that
    // is asked for no other reason than the pause. It changes nothing about what is asked, approved or signed.
    let paused: (() => boolean) | undefined;
    if (policy) {
      const standing = await this.confirmConsent(s, policy);
      if (this.live() !== s) throw sessionEnded(s);
      // 'idle' (D971): the consent stands, but nobody has pressed anything for this sign-in within the person check's
      // limit. Nothing is auto-signed: this request, covered or not, goes to the approval popup, with no consent
      // screen and no note. Nothing ends: an Approve there is a person's press, and auto-approve works again after it
      // under the same consent.
      // 'hold': no answer for this consent, or it was just found revoked: the approval popup too, the same way.
      if (standing === 'active' || standing === 'none') {
        let auto = await this.tryAutoSign(s, request, subject, policy);
        if (auto.kind === 'signed') return auto.result;
        if (auto.kind === 'no_consent' && this.declinedPolicyId !== policy.policyId && this.clock.now() - this.consentRegisterFailedAt >= CONSENT_ASK_AGAIN_MS) {
          // A request the policy would cover: ask for consent first (the same popup), then sign under it.
          const would = matchAutoApprovePolicy(policy.policy, subject, { usage: null, nowMs: this.clock.now() });
          if (would.ok) {
            let granted: boolean;
            try {
              granted = await this.askConsent(s, policy, request);
            } catch (e) {
              if (!isConsentNotRecorded(e)) throw e;
              // Fail closed (D98): no consent. The request itself still goes to the approval popup.
              granted = false;
              this.launcher.flash('Auto-approve couldn’t be turned on', AUTO_APPROVED_FLASH_MS);
            }
            if (this.live() !== s) throw sessionEnded(s);
            // The consent screen can stay up for minutes: the policy must still be in force to sign under it.
            if (granted && (await this.freshPolicy())?.policyId === policy.policyId) {
              auto = await this.tryAutoSign(s, request, subject, policy);
              if (auto.kind === 'signed') return auto.result;
            }
          }
        }
        if (auto.kind === 'paused') paused = this.pausedLine(s, policy, auto.consentId);
        else if (auto.kind !== 'unconfirmed') {
          note = { label: policy.policy.label, active: auto.kind === 'miss' };
          if (auto.kind === 'miss') note.reason = auto.reason;
        }
      } else if (standing === 'idle') {
        const consentId = await this.coveredWhileIdle(s, subject, policy);
        if (this.live() !== s) throw sessionEnded(s);
        if (consentId !== null) paused = this.pausedLine(s, policy, consentId);
      }
    }
    // D682: a device signed out from Hana Home completes no approval: checked before the popup (so a refusal costs no
    // click; usually the minute's read already answered) and again after it when the popup stayed up past the bound.
    await this.shareConfirmed(s);
    if (this.live() !== s) throw sessionEnded(s);
    // Sodax rows piece B: the session's own addresses go to the window only beside a request the vault reads itself, with
    // the shared reader's full checks, as a Sodax swap or bridge to the user's own wallets (core sodaxOwnAddresses), for
    // every app. They are the session's, never the page's; the window's reviewed program calls (piece C, D1078) are their only reader.
    // Read with the reviewed listing (piece F3, D1131 point 2): every Sodax network with reviewed entries (Base, Stellar,
    // Arbitrum, Optimism, Polygon, BNB Chain, Avalanche and Ethereum), a superset of the demo's, so a network's card can
    // show once its entries are signed. What decides
    // signing is unchanged: this never refuses or allows anything.
    // M5f: beside that, the wide form (the session's Sui and Solana addresses where the SDK takes them), only for a
    // request that needs it (signed on Sui, or paying out on Sui or Solana), and only to a window that said it takes
    // it (approvals.ts); a Sodax deposit from Sui is never shown in a window that didn't (`reload`).
    // The mainnet demo signs a Sodax swap or bridge whoever it pays, so its window gets them for every one: it says
    // when the receiver isn't the user's own wallet.
    const demoRead = demo && mainnetDemo && (subject.chain === 'evm' || subject.chain === 'stellar') ? assessMainnetDemo(subject, mainnetDemo.nowMs, mainnetDemo.prices, { wallets: signingAddresses }, undefined, undefined, mainnetDemoConfig(mainnetDemo.sonic)) : null;
    const demoSodax = demoRead?.ok ? demoRead.sodax : undefined;
    const ownAddresses = demoSodax ? demoOwnAddresses(signingAddresses, demoSodax.pays.some((p) => p.at === 'solana' || p.at === 'sui')) : this.windowOwnAddresses(subject, signingAddresses, suiSodax !== null, suiSodax?.wholeCoin, solanaDeposit ? request : null);
    // M6g: a Solana deposit is shown only with the wide form and its details: without the wide form (the window's own
    // reading couldn't bind the receivers) it is refused here, before any popup.
    if (solanaDeposit && (ownAddresses.wide === null || ownAddresses.sodaxData === undefined)) throw solanaReload();
    // M5g: a whole coin's amount goes only beside the wide form. Without it the window couldn't read the deposit and would
    // wait until the timeout: refused here, before any popup, in the Tech Lead's words.
    if (suiSodax?.wholeCoin && ownAddresses.wide === null) throw new VaultError(ErrorCode.unauthorized, SUI_TRANSACTION_REFUSALS.sui_reload, { reason: 'sui_reload', chain: 'sui' });
    // M5g: a whole coin's amount (only as both providers gave it, and only for a Sodax deposit the network check passed)
    // goes to the window beside the wide form (windowOwnAddresses), so it can show it and its value against the cap.
    const outcome = await this.approvals!.requestApproval(subject, note, mainnetDemo?.prices, paused, ownAddresses, this.arrivals.get(request));
    // D1144 with D1156: every outcome that ends in a 4001 (rejected, window closed, timed out, unmatched) counts `rejected`.
    if (outcome !== 'approved' && outcome !== 'cancelled' && outcome !== 'reload') this.countActivity(subject, 'rejected');
    if (outcome === 'cancelled' || this.live() !== s) throw sessionEnded(s);
    if (outcome !== 'approved') throw notApproved(outcome, subject.chain);
    await this.shareConfirmed(s);
    if (this.live() !== s) throw sessionEnded(s);
    // A mainnet demo request (every chain's): the staff switch is confirmed again now, after the popup, which can stay
    // up for minutes. Usually free (the read before the popup is still fresh). Switched off meanwhile: refused as a
    // switched-off demo is before the popup (approvalSubject); unconfirmable: mainnet_demo_unconfirmed. Nothing signed.
    // Then the demo's whole assessment again on the same subject with that fresh time and those prices (every chain's):
    // a price that rose past the limit while the popup was up, or a price book that expired meanwhile, signs nothing. A
    // deadline that came is checked for a Solana or Sui deposit only; elsewhere Sodax's contracts refuse a late swap. A
    // Sui deposit's signer reads it again with the same fresh time.
    if (demo) {
      const still = await this.freshMainnetDemo();
      if (this.live() !== s) throw sessionEnded(s);
      const mainnet = mainnetOfRequest(request);
      if (!still) throw new VaultError(ErrorCode.unauthorized, mainnetNotAllowedLine(mainnet?.chain ?? 'evm'), { reason: 'mainnet_not_allowed', ...mainnet });
      if (mainnet) {
        const assessed = assessMainnetDemo(subject, still.nowMs, still.prices, { wallets: signingAddresses }, rules.sodaxSui?.wholeCoin, requestSodaxData(request), mainnetDemoConfig(still.sonic));
        if (!assessed.ok) throw demoRefusal(assessed, mainnet);
      }
      if (suiSodax) suiSodax = { ...suiSodax, nowMs: still.nowMs };
    }
    // M2g (M1): a Solana devnet request in a build with mainnet's view is asked of it once more, now, right before the
    // key is used: a mainnet blockhash too fresh for a provider before the popup is seen seconds later. M3d: a mainnet
    // request is asked again too (both mainnet providers still vouch for its blockhash). A refusal here signs nothing
    // (chain-network.ts recheckSolanaMainnet). The subject's network, as before the popup.
    if (request.method === 'solana_signTransaction' && solanaNetwork !== null) {
      await recheckSolanaMainnet(this.solanaViews(), subject.bytes, solanaNetwork);
      if (this.live() !== s) throw sessionEnded(s);
    }
    // M6g: the demo's state read fresh after the popup (its time and prices are what the signer values the deposit
    // with), then gate 1 again as the last wait before the key is used (a program upgraded while the popup was up signs
    // nothing). The signer runs the demo's whole assessment again on the same bytes and details before deriving the key
    // (signing.ts signRequest).
    let solanaSodax: SolanaSodaxSigning | null = null;
    if (solanaDeposit) {
      const fresh = await this.freshMainnetDemo();
      if (this.live() !== s) throw sessionEnded(s);
      if (!fresh) throw new VaultError(ErrorCode.unauthorized, mainnetNotAllowedLine('solana'), { reason: 'mainnet_not_allowed', chain: 'solana', network: 'mainnet' });
      await checkSodaxSolanaUpgrade(this.solanaViews());
      if (this.live() !== s) throw sessionEnded(s);
      solanaSodax = { receivers: solanaDeposit.receivers, nowMs: fresh.nowMs, prices: fresh.prices };
    }
    // M3d: a Solana (M3e: or Sui) mainnet demo signature's wallet proof is made in the same derivation as the signature
    // (no stored proof for either): public bytes, kept here only for the report below, never logged or sent to the page.
    // It proves the session controls the address; it is not tied to this transaction.
    let signedProof: WalletProof | null = null;
    const demoProof =
      demo && mainnetDemo && (solanaNetwork === 'mainnet' || suiNetwork === 'mainnet')
        ? { ctx: { signer: this.env.signer, appId: this.config.appId, sessionPublicKey: Uint8Array.from(s.sessionPk) }, take: (p: WalletProof) => void (signedProof = p) }
        : undefined;
    const result = signRequest(s.prk, request, subject, demoProof, suiSodax, solanaSodax);
    this.countActivity(subject, 'approved');
    this.maybeTouch();
    if (demo && mainnetDemo) this.reportDemoSignature(s, subject, mainnetDemo.prices, signedProof, suiSodax?.wholeCoin, solanaSodax ? requestSodaxData(request) : undefined);
    return result;
  }

  /**
   * The network check of a NEAR transaction (D726). A transaction runs only with a recent block hash of the network it
   * is sent to, so its block hash is what binds it to one. This env's RPC (its `network`, testnet) is asked about it:
   * - claimed `testnet`: the block must be a testnet block, else 4100 `near_block_unknown`; when no endpoint answers,
   *   `api_unavailable` (reason `near_rpc_unavailable`): fail closed, the popup shows the network as checked;
   * - claimed `mainnet` (a live app; a test app's was refused before): the block must not be a testnet block, else
   *   4100 `near_network_mismatch`; Hana has no mainnet RPC, so the popup shows mainnet as the app's claim.
   */
  private async checkNearBlock(txBytes: Uint8Array, claimed: 'testnet' | 'mainnet'): Promise<void> {
    if (this.testApp) this.requireIndependentNear();
    const blockHash = nearHashString(decodeNearTransaction(txBytes).blockHash);
    const here = this.env.network;
    let known: boolean;
    let either: boolean;
    try {
      // A test app's answer comes from both providers when the env has two (a lying RPC alone can't vouch for a block).
      const answers = await this.near!.blockExists(blockHash, this.testApp);
      known = answers.every(Boolean);
      either = answers.some(Boolean);
    } catch {
      if (claimed !== here) return;
      throw new VaultError('api_unavailable', `Journear couldn’t check this transaction’s block on NEAR ${here}, try again`, { reason: 'near_rpc_unavailable' });
    }
    if (claimed === here && !known) {
      throw new VaultError(ErrorCode.unauthorized, `This transaction’s block hash is not a NEAR ${here} block: use a recent one from a ${here} RPC${this.testApp ? `. ${TEST_APP_NETWORK_RULE}` : ''}`, {
        reason: 'near_block_unknown',
        chain: 'near',
        blockHash,
      });
    }
    if (claimed !== here && either) {
      throw new VaultError(ErrorCode.unauthorized, `This transaction names NEAR ${claimed}, but its block hash is a NEAR ${here} block`, { reason: 'near_network_mismatch', chain: 'near', blockHash });
    }
  }

  /**
   * A test app's NEAR checks trust no single RPC (D729): outside a local env (nearLocalEnv) the env must have a second,
   * independent provider (`rpcFallback`; sandbox-dev's is dRPC's near-testnet.drpc.org beside fastnear since D977), else the request fails
   * closed with `api_unavailable`, reason `near_rpc_single_provider`.
   */
  private requireIndependentNear(): void {
    if (nearLocalEnv(this.env) || this.near!.independentProviders()) return;
    throw new VaultError('api_unavailable', 'This Journear Passport environment has one NEAR provider, so it can’t check a test app’s NEAR request', { reason: 'near_rpc_single_provider' });
  }

  /**
   * A test app's delegate action must be bound to testnet (D726). A DelegateAction has no block hash; what ties it to a
   * network is its key, nonce and expiry, read here from this env's (testnet) RPC at final finality, from both providers
   * when the env has two (every answer must pass):
   * - the sender's access key must exist on testnet with this public key (else 4100 `near_key_unknown`: activate the
   *   account first);
   * - nonce > the key's nonce (else `near_delegate_nonce_used`), nonce > (height − NEAR_DELEGATE_MAX_BLOCKS) × 10^6
   *   (else `near_delegate_nonce_stale`), and nonce < height × 10^6, nearcore's upper bound (else
   *   `near_delegate_nonce_too_large`); `nearDelegateNonce` in `@hana-id/core/near` picks such a nonce;
   * - height < max_block_height ≤ height + NEAR_DELEGATE_MAX_BLOCKS (else `near_delegate_expiry`).
   * What this does and doesn't do: nearcore runs a delegate action on any network whose own height H has
   * nonce < H × 10^6 and H ≤ max_block_height (and the sender's key there a lower nonce). These bounds pin that to a
   * fixed window of heights around testnet's height at signing, at most 20,000 blocks wide. Mainnet, ~53 million blocks
   * behind testnet in 2026-11 and growing at the same ~1.7 blocks a second, passes through it about a year later: a
   * test app that keeps the signature could submit it there then, if the user's implicit account exists on mainnet with
   * this key (anyone can create it with a transfer). approvalSubject's rule for test apps' delegate actions
   * (nearTestAppDelegateProblem: calls and transfers to *.testnet accounts only) makes such a replay call an account that
   * doesn't exist on mainnet. For a test app the reads must come from two independent providers outside local* envs
   * (`near_rpc_single_provider` otherwise).
   * RPC down: `api_unavailable` (fail closed).
   *
   * D941, a key that is still settling: `hana.near.activate()` answers once the account's creation has executed
   * (optimistic finality), so a page that signs straight after it reaches here a block or two before the new key is
   * final on both providers. When a final read misses the key but the key is on its way (another provider has it at
   * final, or a read at optimistic finality shows it), the final reads are repeated after each of
   * NEAR_KEY_SETTLE_PAUSES_MS until every provider shows it. The wait has one deadline, NEAR_KEY_SETTLE_MS after it
   * starts on perfNow: no pause or read starts past it (the last pause is shortened to leave
   * NEAR_KEY_SETTLE_LAST_READ_MS for its read), each read during it gets min(time left, NEAR_KEY_SETTLE_READ_MS)
   * (a slow provider can't stretch it; a read that fails with its full time is `api_unavailable`, as any, while one the
   * deadline cut short ends the wait with the last answers: `near_key_unknown`), and it stops when the session ends
   * (signed out, never a pass). A key that shows nowhere is refused at once. Every check below still runs on final reads from every
   * provider: the wait only decides when they are made. It comes after the approval window opened in the click (it
   * shows "Loading the request…"), before anything is signed.
   */
  private async checkNearDelegate(delegateBytes: Uint8Array, s: Session): Promise<void> {
    const live = () => this.live() === s;
    this.requireIndependentNear();
    const da = decodeNearDelegateAction(delegateBytes);
    const publicKey = nearKeyString(da.publicKey);
    const read = async (timeoutMs?: number): Promise<({ nonce: bigint; blockHeight: bigint } | null)[]> => {
      try {
        return await this.near!.accessKey(da.senderId, publicKey, true, 'final', timeoutMs);
      } catch {
        throw new VaultError('api_unavailable', `Journear couldn’t check this delegate action on NEAR ${this.env.network}, try again`, { reason: 'near_rpc_unavailable' });
      }
    };
    let keys = await read();
    if (keys.some((k) => k === null)) {
      const deadline = this.perfNow() + NEAR_KEY_SETTLE_MS;
      const budget = () => Math.min(deadline - this.perfNow(), NEAR_KEY_SETTLE_READ_MS);
      if (await this.nearKeySettling(da.senderId, publicKey, keys, budget())) {
        for (const step of NEAR_KEY_SETTLE_PAUSES_MS) {
          const pause = Math.min(step, deadline - this.perfNow() - NEAR_KEY_SETTLE_LAST_READ_MS);
          if (!live() || !(pause >= 0)) break;
          await sleep(this.timers, pause);
          const ms = budget();
          if (!live() || !(ms >= NEAR_KEY_SETTLE_MIN_READ_MS)) break;
          try {
            keys = await read(ms);
          } catch (e) {
            // Cut short by the deadline: the wait ends with the last answers (a key still missing: near_key_unknown).
            if (ms < NEAR_KEY_SETTLE_READ_MS) break;
            throw e;
          }
          if (keys.every((k) => k !== null)) break;
        }
      }
      // The session ended while waiting: refused as signed out here (never a return without the checks below).
      if (!live()) throw sessionEnded(s);
    }
    const refuse = (reason: string, message: string) => new VaultError(ErrorCode.unauthorized, `${message}. ${TEST_APP_NETWORK_RULE}`, { reason, chain: 'near' });
    for (const key of keys) {
      if (!key) throw refuse('near_key_unknown', `This NEAR account has no such key on ${this.env.network} yet: create (activate) the account first`);
      if (da.nonce <= key.nonce) throw refuse('near_delegate_nonce_used', `This delegate action's nonce is used: build it again with nearDelegateNonce from the key's nonce and height on ${this.env.network}`);
      if (da.nonce <= nearDelegateNonceFloor(key.blockHeight)) throw refuse('near_delegate_nonce_stale', `This delegate action's nonce is too low for ${this.env.network}'s current height: build it with nearDelegateNonce`);
      if (da.nonce >= key.blockHeight * NEAR_NONCE_PER_BLOCK) throw refuse('near_delegate_nonce_too_large', 'This delegate action’s nonce is too large for the current block height');
      if (da.maxBlockHeight <= key.blockHeight || da.maxBlockHeight > key.blockHeight + BigInt(NEAR_DELEGATE_MAX_BLOCKS)) {
        throw refuse('near_delegate_expiry', `This delegate action must expire within ${NEAR_DELEGATE_MAX_BLOCKS} blocks of ${this.env.network}'s current height`);
      }
    }
  }

  /**
   * D941: whether a key the final reads miss is on its way: a provider already shows it at final finality, or one read
   * at optimistic finality (the env's providers in order) shows it. An optimistic read that fails says no (the key is
   * then refused as before). Decides only whether to read again: never what is checked. Within `budgetMs` in all (half
   * for each of the two providers it may ask in turn).
   */
  private async nearKeySettling(accountId: string, publicKey: string, finalKeys: readonly ({ nonce: bigint } | null)[], budgetMs: number): Promise<boolean> {
    if (finalKeys.some((k) => k !== null)) return true;
    if (!(budgetMs > 0)) return false;
    try {
      return (await this.near!.accessKey(accountId, publicKey, false, 'optimistic', Math.max(1, Math.floor(budgetMs / 2)))).some((k) => k !== null);
    } catch {
      return false;
    }
  }

  /**
   * The mainnet demo's usage event (D428): what was signed, on which network, for how much, from which address; never
   * a key, a signature or the transaction's bytes. Best effort: a failure never touches the signature.
   */
  private reportDemoSignature(s: Session, subject: ReturnType<typeof approvalSubject>, prices: MainnetDemoPriceBook, signedProof: WalletProof | null = null, suiWholeCoin?: SodaxSuiWholeCoinAmount, solanaSodaxData?: Uint8Array): void {
    // The mainnet demo covers Stellar, EVM, (M3d) Solana and (M3e) Sui (never NEAR, D726).
    const chain = subject.chain;
    if (chain !== 'stellar' && chain !== 'evm' && chain !== 'solana' && chain !== 'sui') return;
    // The same addresses the signing check used (signingAddresses): a swap or bridge it signed to the session's Solana or
    // Sui address is read the same way here, so it is reported.
    const assessed = assessMainnetDemo(subject, this.clock.now(), prices, { wallets: this.signingAddresses(s.addresses) }, suiWholeCoin, solanaSodaxData, mainnetDemoConfig(this.demoSonic));
    const api = this.api;
    // The session's proof of the signing address (the identity token's): without one there is nothing to report with.
    // Solana's (M3d) and Sui's (M3e) were made with the signature, by the same key, not stored with the session.
    const proof = chain === 'solana' || chain === 'sui' ? signedProof : s.walletProofs?.[chain];
    if (!assessed.ok || !api || !proof || proof.address !== subject.address) return;
    const network = assessed.network.chain === 'evm' ? String(assessed.network.chainId) : assessed.network.network;
    void demoEventBody(s.keyPair.privateKey, {
      signer: this.env.signer,
      appId: this.config.appId,
      sessionPublicKey: Uint8Array.from(s.sessionPk),
      issuedAtMs: this.clock.now(),
      event: { chain, network, kind: subject.kind, usdMicros: assessed.usdMicros.toString() },
      proof,
    })
      .then((body) => api.mainnetDemoEvent(body))
      .catch(() => undefined);
  }

  /**
   * The checks of a sponsored action that need neither the API nor a window (D855): a test app never on a mainnet
   * (D39), the chain one this build sponsors, the calls well formed, no other action of this account in flight.
   */
  private sponsorEarly(r: SponsoredRequest, evm: string): ReturnType<typeof sponsorPreflight> {
    if (this.testApp) {
      const mainnet = mainnetOfRequest(r);
      if (mainnet) throw new VaultError(ErrorCode.unauthorized, TEST_APP_NETWORK_RULE, { reason: 'mainnet_not_allowed', ...mainnet });
    }
    const plan = sponsorPreflight(r, evm, this.sponsorChains);
    if (this.sponsorFlights.has(plan.chain.chainId, plan.account)) throw new VaultError('busy', SPONSOR_TEXT.busy, { reason: 'sponsor_in_flight' });
    return plan;
  }

  /**
   * evm_sendSponsored (D855, D856; vault/evm-sponsor.ts has the rules): the checks above, the API's prepare (its answer
   * checked, never trusted for the delegate, relayer, chain or account), one approval of the subject built from the
   * build and the session, the approved bytes decoded and checked again, one derivation of the EVM key for the
   * authorization (first time only) and the Execute, and the send, posted by the vault itself so no signature reaches
   * the page (D832). Both API calls carry the session proof (D856). One action per account at a time.
   */
  private async sendSponsored(r: SponsoredRequest): Promise<PortResultMap['evm_sendSponsored']> {
    const s = this.live();
    if (!s) throw notLoggedIn();
    const plan = this.sponsorEarly(r, s.addresses.evm);
    return this.sponsorFlights.run(plan.chain.chainId, plan.account, async () => {
      const api = this.api;
      const parentOrigin = this.parentOrigin;
      const walletProof = s.walletProofs?.evm;
      if (!api || parentOrigin === null || !walletProof || walletProof.address.toLowerCase() !== plan.account.toLowerCase()) {
        throw new VaultError(ErrorCode.unauthorized, SPONSOR_TEXT.noSignIn, { reason: 'no_wallet_proof' });
      }
      // Right after a login the share may still be in the making (D79): the API checks it in 'session' mode and would
      // answer "session ended" (410, `unknown_share`) for a session that has only just begun. Before the proof, so
      // its time is the send's.
      if (s.persist) {
        await this.persisted(s);
        if (this.live() !== s) throw sessionEnded(s);
      }
      const proof = () => ({ signer: this.env.signer, appId: this.config.appId, parentOrigin, sessionPublicKey: Uint8Array.from(s.sessionPk), issuedAtMs: this.clock.now(), walletProof });
      const prepareBody = await withSessionProof(s.keyPair.privateKey, 'prepare', { chainId: plan.chain.chainId, account: plan.account, calls: wireCalls(plan) }, proof());
      let prepared: Record<string, unknown>;
      try {
        prepared = await this.withTimeout(SPONSOR_PREPARE_TIMEOUT_MS, (signal) => api.evmSponsor('prepare', prepareBody, signal));
      } catch (e) {
        throw sponsorApiError(e, 'prepare');
      }
      if (this.live() !== s) throw sessionEnded(s);
      const answer = parsePrepareAnswer(prepared);
      if (!answer) throw new VaultError('api_unavailable', SPONSOR_TEXT.notReady, { reason: 'bad_answer', detail: 'shape' }).fromRequest(typeof prepared.requestId === 'string' ? prepared.requestId : null);
      // The account's setup is read by the vault itself from the build's endpoints, never taken from the API (D855).
      precheckAnswer(plan, answer);
      const onChain = await readAccount(plan.chain, plan.account, this.o.fetch ?? ((...args) => fetch(...args)), this.timers);
      if (this.live() !== s) throw sessionEnded(s);
      const subject = sponsorSubject(plan, answer, onChain, { vaultNowMs: this.clock.now(), deviceNowMs: this.deviceNow() });
      const approval = sponsoredApproval(subject);
      // A copy of what the window shows: the approved bytes must still be exactly these when they are signed.
      const shown = Uint8Array.from(approval.bytes);
      // D682: a device signed out from Journear Passport Home completes no approval (as sign() checks).
      await this.shareConfirmed(s);
      if (this.live() !== s) throw sessionEnded(s);
      // Never auto-approved (D839): no policy is read, every action shows its window.
      const outcome = await this.approvals!.requestApproval(approval, undefined, undefined, undefined, undefined, this.arrivals.get(r));
      // D1144 with D1156: every outcome that ends in a 4001 counts `rejected`.
      if (outcome !== 'approved' && outcome !== 'cancelled' && outcome !== 'reload') this.countActivity(approval, 'rejected');
      if (outcome === 'cancelled' || this.live() !== s) throw sessionEnded(s);
      if (outcome !== 'approved') throw notApproved(outcome);
      await this.shareConfirmed(s);
      if (this.live() !== s) throw sessionEnded(s);
      const approved = approvedSubject(approval.bytes, shown, plan, this.clock.now());
      const signatures = signSponsored(s.prk, approved, this.sponsorChains.map((c) => c.chainId));
      this.countActivity(approval, 'approved');
      this.maybeTouch();
      const body = await withSessionProof(s.keyPair.privateKey, 'send', sendBody(approved, signatures), proof());
      let sent: Record<string, unknown>;
      try {
        sent = await this.withTimeout(SPONSOR_SEND_TIMEOUT_MS, (signal) => api.evmSponsor('send', body, signal));
      } catch (e) {
        throw sponsorApiError(e, 'send', approved.authNonce !== null);
      }
      const result = parseSendAnswer(sent);
      if (!result) throw new VaultError('api_unavailable', SPONSOR_TEXT.unknownOutcome, { reason: 'unknown_outcome' }).fromRequest(typeof sent.requestId === 'string' ? sent.requestId : null);
      return result;
    });
  }

  /**
   * Signs under the accepted policy if it covers the request: under the per-app lock, with the consent and today's
   * counters re-read (from the record in 'session' mode, so tabs share them), and the counters written back.
   */
  private async tryAutoSign(
    s: Session,
    request: SignRequest,
    subject: ReturnType<typeof approvalSubject>,
    policy: PolicyInForce,
  ): Promise<{ kind: 'signed'; result: unknown } | { kind: 'no_consent' } | { kind: 'miss'; reason: string } | { kind: 'unconfirmed' } | { kind: 'paused'; consentId: string }> {
    // Solana never auto-signs (NEVER_AUTO_APPROVED_KINDS has both Solana kinds): its signature must pass the test-send
    // check's ask again before signing (recheckSolanaMainnet), which only the popup path makes. Pinned here too, so a
    // change to the kinds can't skip it: refused, nothing signed.
    if (subject.chain === 'solana' || request.method.startsWith('solana_')) {
      throw new VaultError(ErrorCode.unauthorized, REQUEST_NOT_SIGNED, { reason: 'solana_never_auto_signed', chain: 'solana' });
    }
    type Outcome =
      | { kind: 'signed'; result: unknown; match: Extract<AutoApproveResult, { ok: true }> }
      | { kind: 'no_consent' }
      | { kind: 'miss'; reason: string }
      | { kind: 'unconfirmed' }
      | { kind: 'paused'; consentId: string };
    const outcome = await this.withConsent<Outcome>(s, async (consent) => {
      // A logout or expiry while the lock was awaited zeroed PRK: never sign with it.
      if (this.live() !== s) throw sessionEnded(s);
      const now = this.clock.now();
      // The lock can be slow: the policy must still be this one, confirmed within the bound, when the signature is made.
      if (this.policy?.policyId !== policy.policyId || !this.policyFresh()) return { value: { kind: 'unconfirmed' } };
      if (!consentActive(consent, policy, now, s.expiresAtMs)) return { value: { kind: 'no_consent' } };
      // Under the lock, on the consent actually read: never a consent the API hasn't just confirmed.
      if (!this.consentConfirmed(consent.consentId!)) return { value: { kind: 'unconfirmed' } };
      // D971, a session with no server share (the API stores no time for it and said `'active'`): the person check is
      // this tab's own memory, read here, in the same turn as the signature below, so nothing awaited before this
      // point can stretch its limit. Past it the request goes to the approval popup, as an `'idle'` answer's does:
      // `'paused'` when everything else held (the consent is live and confirmed, and it covers this request), so the
      // popup can say the pause is why it asks; `'unconfirmed'` (no note at all) for a request it doesn't cover.
      const match = matchAutoApprovePolicy(policy.policy, subject, { usage: consent, nowMs: now });
      if (!s.share && !this.personHere(s)) return { value: match.ok ? { kind: 'paused', consentId: consent.consentId! } : { kind: 'unconfirmed' } };
      if (!match.ok) return { value: { kind: 'miss', reason: match.reason } };
      const result = signRequest(s.prk, request, subject);
      const usage = recordAutoApproveUse(consent, now, match.spend);
      return { value: { kind: 'signed', result, match }, write: withUsage(consent, usage) };
    });
    if (outcome.kind === 'signed') {
      this.countActivity(subject, 'auto');
      this.emit('autoApproved', { kind: request.method, chain: outcome.match.chain, contract: outcome.match.contract.slice(0, 128), function: outcome.match.function.slice(0, 128) });
      this.launcher.flash(`Signed by Journear Passport under ${policy.policy.label}`, AUTO_APPROVED_FLASH_MS);
      return { kind: 'signed', result: outcome.result };
    }
    return outcome;
  }

  /**
   * Runs `fn` with the current consent and writes back what it returns (`write`; null clears it). In 'session' mode
   * this holds the per-app lock and reads and seals the consent in the record; a consent that fails to open deletes
   * the record and ends the session.
   */
  private async withConsent<T>(s: Session, fn: (consent: ConsentV1 | null) => Promise<{ value: T; write?: ConsentV1 | null }>): Promise<T> {
    // Right after a login the record may still be in the making: the consent goes to the record once it exists (or to
    // memory if it never will), never to a memory copy that the new record then silently drops.
    if (s.persist) {
      await this.persisted(s);
      if (this.session !== s) throw sessionEnded(s);
    }
    if (!s.share || !this.store) {
      // No record and no per-app lock here: one at a time per session, so parallel requests each see the last one's
      // counters and the daily limits bind.
      const run = async (): Promise<T> => {
        if (this.session !== s) throw sessionEnded(s);
        const out = await fn(s.consent);
        if (out.write !== undefined) s.consent = out.write;
        return out.value;
      };
      const queued = (s.consentQueue ?? Promise.resolve()).then(run);
      s.consentQueue = queued.catch(() => undefined);
      return queued;
    }
    const share = s.share;
    const store = this.store;
    let tampered = false;
    let gone = false;
    const value = await this.o.locks.request(this.lockName, async () => {
      const read = await this.readRecord().catch(() => null);
      // The session ended while the lock or the read was awaited: PRK is zeroed, so a failed open would not be tampering.
      if (this.session !== s) {
        gone = true;
        return null;
      }
      const record = read && read !== 'invalid' && sameSession(read, { sessionPk: s.sessionPk, shareId: share.shareId }) ? read : null;
      let consent: ConsentV1 | null = s.consent;
      if (record) {
        try {
          consent = await openConsent(s.prk, record);
        } catch {
          tampered = true;
          await this.dropRecordAt(store);
          return null;
        }
        // A consent from before registering existed: the API can't see it, so it can't be stopped remotely. It is
        // dropped here and the user is asked again.
        if (consent && !consent.consentId) {
          consent = null;
          delete record.consent;
          await store.update(this.recordId, record).catch(() => undefined);
        }
      }
      s.consent = consent;
      const out = await fn(consent);
      if (out.write !== undefined) {
        // Never seal under a PRK zeroed while `fn` ran. Clearing needs no key.
        if (out.write !== null && this.session !== s) {
          gone = true;
          return null;
        }
        s.consent = out.write;
        if (record) {
          if (out.write === null) delete record.consent;
          else record.consent = await sealConsent(s.prk, record, out.write);
          await store.update(this.recordId, record);
        }
      }
      return { v: out.value };
    });
    if (gone) throw sessionEnded(s);
    if (tampered || value === null) {
      this.endSession(true);
      throw disconnected('The vault record was tampered with');
    }
    return value.v;
  }

  /** True while consent `id` has an `'active'` answer asked within POLICY_FRESH_MS (or the register that recorded it). */
  private consentConfirmed(id: string): boolean {
    const r = this.consentRead;
    if (!r || r.id !== id || r.status !== 'active') return false;
    // The larger of two clocks: the corrected clock holds still after a device clock goes back, and a monotonic timer
    // may not run while the device sleeps. Either alone could stretch the 10 s.
    return Math.max(this.clock.now() - r.at, this.perfNow() - r.sent) < POLICY_FRESH_MS;
  }

  /**
   * Whether this session's consent may auto-sign now: `'none'` (no consent in force: the usual consent path), `'active'`
   * (confirmed `'active'` within POLICY_FRESH_MS), `'idle'` (D971: the API said the consent stands, but no person has
   * pressed anything for this sign-in within the person check's limit), or `'hold'`: the status couldn't be confirmed
   * (the read failed, or gave no answer; the consent stays), or the answer was `'revoked'` or `'unknown'` (the consent
   * is cleared). An `'idle'` or `'hold'` request goes to the approval popup. This is the existing read: it re-asks
   * only when the last answer is older. A session with no server share is always `'active'` to the API, which stores
   * no time for it: its person check is `personHere`, made in `tryAutoSign`.
   */
  private async confirmConsent(s: Session, policy: PolicyInForce): Promise<'none' | 'active' | 'idle' | 'hold'> {
    const consent = await this.withConsent(s, async (c) => ({ value: c }));
    if (!consentActive(consent, policy, this.clock.now(), s.expiresAtMs)) return 'none';
    const id = consent.consentId!;
    if (this.consentConfirmed(id)) return 'active';
    if (!(await this.consentEnded(s, id))) {
      // A read in flight that asked about another consent (or none) answers nothing here: let it finish, then ask.
      if (this.policyCheck && this.consentAsked !== id) await this.policyCheck.catch(() => undefined);
      if (!this.consentConfirmed(id)) await this.refreshPolicy().catch(() => undefined);
      // D971: 'idle' just after a person approved something in this tab: the touch that tells the API may still be on
      // its way. Wait for it and ask once more, so the request after an approval isn't sent to the popup for nothing.
      // The wait is bounded by the touch's own limit (TOUCH_TIMEOUT_MS). If the touch didn't land the answer stays
      // 'idle', and this request is asked in the popup like the one before it.
      if (this.live() === s && this.consentIdle(id) && s.touching) {
        await s.touching.catch(() => undefined);
        if (this.live() === s) await this.refreshPolicy().catch(() => undefined);
      }
    }
    if (this.live() !== s) return 'hold';
    if (await this.consentEnded(s, id)) return 'hold';
    if (this.consentConfirmed(id)) return 'active';
    return this.consentIdle(id) ? 'idle' : 'hold';
  }

  /** True while consent `id` has an `'idle'` answer asked within POLICY_FRESH_MS (the clocks of `consentConfirmed`). */
  private consentIdle(id: string): boolean {
    const r = this.consentRead;
    if (!r || r.id !== id || r.status !== 'idle') return false;
    return Math.max(this.clock.now() - r.at, this.perfNow() - r.sent) < POLICY_FRESH_MS;
  }

  /** True when the last answer about consent `id` was `'revoked'` or `'unknown'`: the local consent is cleared here. */
  private async consentEnded(s: Session, id: string): Promise<boolean> {
    const read = this.consentRead;
    if (read?.id !== id || read.status === 'active' || read.status === 'idle') return false;
    await this.clearConsentId(s, id);
    return true;
  }

  /**
   * The auto-approve person check's limit as this tab applies it to its own `personSeen` (the API applies the same to
   * the share's stored time): AUTO_APPROVE_PERSON_MS, or the app's idle limit when that is shorter.
   */
  private personCheckMs(): number {
    return Math.min(this.config.settings.idleTtlMs, AUTO_APPROVE_PERSON_MS);
  }

  /**
   * For a request the API's `'idle'` answer sent to the approval popup: the consent's id when the pause is the only
   * reason it is asked (the consent read under the lock is live and covers the request, its limits included), else
   * null. Only the popup's "Auto-approve is paused" line depends on it; the request is asked either way.
   */
  private async coveredWhileIdle(s: Session, subject: ReturnType<typeof approvalSubject>, policy: PolicyInForce): Promise<string | null> {
    return this.withConsent<string | null>(s, async (consent) => {
      const now = this.clock.now();
      if (!consentActive(consent, policy, now, s.expiresAtMs)) return { value: null };
      return { value: matchAutoApprovePolicy(policy.policy, subject, { usage: consent, nowMs: now }).ok ? consent.consentId! : null };
    });
  }

  /**
   * Whether the approval popup may say "Auto-approve is paused. Approving this turns it back on." for a request that
   * was found to be asked only because of the pause (`coveredWhileIdle`, or `tryAutoSign`'s `'paused'`). Asked each
   * time the request's message is built, because a request can wait in the queue (and for the user to open the
   * popup): false once anything this tab knows contradicts it. The policy and the consent must be the same and the
   * consent unexpired. With a server share, the API's last word on that consent must be `'idle'`, and no touch may
   * have been answered since that word was asked for (an Approve has then been reported). With none, the tab must
   * still have seen no press within the limit (`personHere`). Display only: it reads state and changes none, and
   * nothing about what is signed, the approval's digest or the Approve button depends on it.
   */
  private pausedLine(s: Session, policy: PolicyInForce, consentId: string): () => boolean {
    return () => {
      if (this.policy?.policyId !== policy.policyId) return false;
      if (s.consent?.consentId !== consentId || !consentActive(s.consent, policy, this.clock.now(), s.expiresAtMs)) return false;
      if (!s.share) return !this.personHere(s);
      const read = this.consentRead;
      return read?.id === consentId && read.status === 'idle' && !(s.touchLandedPerf !== undefined && s.touchLandedPerf >= read.sent);
    };
  }

  /**
   * D971, the person check of a session with no server share (`'none'` mode: no saved sign-in, so the API stores no
   * last-use time and answers `'active'` for its consent): true while a person's press in this tab for this session
   * (`personSeen`: the sign-in, a pressed approval, an Allow) is younger than the person check's limit. Read in
   * `tryAutoSign`, in the same turn as the signature: once it is false the consent still stands and nothing is
   * auto-signed under it; the request is asked in the approval popup, and the Approve there (a press: `maybeTouch`)
   * makes it true again. A session with a share never asks this: its tab forgets every press at a reload, and another
   * tab's press counts too, so the API's stored time is what is asked.
   *
   * The larger of two clocks, as `consentConfirmed`: the vault's corrected wall clock, which counts the time a device
   * sleeps, and the monotonic timer, which a device clock set back doesn't move. Both live in the vault's own frame:
   * the partner page can read or set neither. No press on record is nobody.
   *
   * What can't refresh it: `personSeen` is written at a sign-in, at a pressed approval and at an Allow, nowhere else.
   * A covered request restarts the in-memory idle limit (`lastActivityAt`: how long the key stays in memory), which
   * is another field with another purpose; it arms no timer and writes nothing that this reads.
   */
  private personHere(s: Session): boolean {
    const seen = s.personSeen;
    return !!seen && Math.max(this.clock.now() - seen.at, this.perfNow() - seen.perf) < this.personCheckMs();
  }

  /** Clears the local consent if it is still `id` (another tab may have replaced it since). */
  private async clearConsentId(s: Session, id: string): Promise<void> {
    if (this.session !== s) return;
    await this.withConsent(s, async (c) => (c?.consentId === id ? { value: undefined, write: null } : { value: undefined }));
  }

  /** A consent call's proof at `counter` (`'none'` mode: no shareId, counter 0). */
  private async consentProof(who: ConsentHolder, payload: Uint8Array, counter: number): Promise<ConsentProof> {
    return {
      ...(who.share ? { shareId: Array.from(who.share.shareId) } : {}),
      sessionPublicKey: Array.from(who.sessionPk),
      counter,
      signature: Array.from(await signVaultMessage(who.keyPair.privateKey, { signer: this.env.signer, appId: this.config.appId, shareId: who.share?.shareId ?? new Uint8Array(16), counter, payload })),
    };
  }

  /** One signed consent call: `'session'` mode under the share's counter (a stale one retried with `expected`), `'none'` with counter 0. */
  private serverConsentCall<T>(who: ConsentHolder, payload: Uint8Array, send: (proof: ConsentProof) => Promise<T>): Promise<T> {
    const proof = (counter: number): Promise<ConsentProof> => this.consentProof(who, payload, counter);
    if (!who.share) return proof(0).then(send);
    return this.nextCounter(who.sessionPk, who.share, async (counter) => send(await proof(counter)));
  }

  /**
   * Records a consent on the API (Hana Home, register before use). `503 session_not_visible` (the chain hasn't caught
   * up with a just-made session) is tried a few times, waiting its `Retry-After`; anything else ends it (a stale counter
   * is retried inside `serverConsentCall`; a repeated id is not, and neither is anything else).
   */
  private async registerConsent(s: Session, policy: PolicyInForce, consentId: string, expiresAtMs: number): Promise<void> {
    if (s.persist) await this.persisted(s);
    if (this.live() !== s) throw sessionEnded(s);
    const id = fromHex(consentId);
    const policyBytes = fromHex(policy.policyId);
    const payload = consentRegisterPayload({ consentId: id, policyId: policyBytes, expiresAtMs, parentOrigin: this.parentOrigin! });
    const who: ConsentHolder = { keyPair: s.keyPair, sessionPk: s.sessionPk, share: s.share };
    for (let attempt = 0; ; attempt++) {
      try {
        const at = this.clock.now();
        const sent = this.perfNow();
        await this.serverConsentCall(who, payload, (proof) => this.registerWithin({ ...proof, consentId: Array.from(id), policyId: Array.from(policyBytes), expiresAtMs }));
        this.consentRead = { id: consentId, status: 'active', at, sent };
        return;
      } catch (e) {
        if (!(e instanceof ApiError) || e.code !== 'session_not_visible' || attempt >= CONSENT_NOT_VISIBLE_RETRIES) throw e;
        const retryS = e.details.retryAfterS;
        await sleep(this.timers, Math.max(CONSENT_RETRY_MIN_MS, Math.min(typeof retryS === 'number' ? retryS * 1000 : CONSENT_RETRY_MIN_MS, CONSENT_RETRY_MAX_MS)));
        if (this.live() !== s) throw sessionEnded(s);
      }
    }
  }

  /**
   * D1064: one register call, waited for at most CONSENT_REGISTER_TIMEOUT_MS. One that times out rejects with
   * ConsentRegisterTimeout, whose `late` settles when the call itself does (it is not aborted): true if it succeeded
   * after all. The per-app lock is let go at the timeout either way.
   */
  private registerWithin(body: Parameters<VaultApi['registerConsent']>[0]): Promise<unknown> {
    const call = this.api!.registerConsent(body);
    let timer: unknown = null;
    const deadline = new Promise<never>((_, reject) => {
      timer = this.timers.setTimeout(() => reject(new ConsentRegisterTimeout(call.then(() => true, () => false))), CONSENT_REGISTER_TIMEOUT_MS);
    });
    return Promise.race([call, deadline]).finally(() => this.timers.clearTimeout(timer));
  }

  /**
   * D1064: a register that timed out may have been recorded all the same, or may still be. The consent is revoked now,
   * and again (CONSENT_REVOKE_RETRY_MS) while a revoke fails or finds nothing to stop; and once more, the same way, if
   * the call still succeeds. It was never stored, so nothing here uses it whatever the API answers (a row the API
   * keeps can only stop auto-signing, never allow it). The waits end with the session; a revoke that fails is logged.
   */
  private revokeUnconfirmedConsent(s: Session, id: string, late: Promise<boolean>): void {
    const who: ConsentHolder = { keyPair: s.keyPair, sessionPk: s.sessionPk, share: s.share };
    if (this.session === s) this.revokeUntilStopped(s, who, id, 0);
    else this.lastConsentRevoke(who, id);
    void late.then((succeeded) => {
      if (!succeeded) return;
      if (this.session === s) this.revokeUntilStopped(s, who, id, 0);
      else this.lastConsentRevoke(who, id);
    });
  }

  /**
   * D1064: one revoke for `id`; unless it stopped the consent, the next one after CONSENT_REVOKE_RETRY_MS[attempt], and
   * none after the last of those. A session that ended meanwhile already sent its last one (endSession).
   */
  private revokeUntilStopped(s: Session, who: ConsentHolder, id: string, attempt: number): void {
    if (this.session !== s) return;
    const pending = (s.consentRevokes ??= new Map());
    const entry = { who, timer: null as unknown };
    pending.set(id, entry);
    void this.revokeLogged(who, id).then((r) => {
      if (pending.get(id) !== entry || this.session !== s) return;
      const wait = CONSENT_REVOKE_RETRY_MS[attempt];
      if (r === 'stopped' || wait === undefined) {
        pending.delete(id);
        return;
      }
      entry.timer = this.timers.setTimeout(() => {
        if (pending.get(id) === entry) this.revokeUntilStopped(s, who, id, attempt + 1);
      }, wait);
    });
  }

  /**
   * D1064: the session ended with `id` not yet stopped: one last revoke, best effort and not waited for, outside the
   * per-app lock (the next counter as this tab last knew it, once more with the API's `expected`), given up after
   * CONSENT_REVOKE_TIMEOUT_MS.
   */
  private lastConsentRevoke(who: ConsentHolder, id: string): void {
    const api = this.api;
    if (!api) return;
    const consentId = fromHex(id);
    const payload = consentRevokePayload(consentId);
    const send = async (counter: number) => {
      const proof = await this.consentProof(who, payload, counter);
      return this.withTimeout(CONSENT_REVOKE_TIMEOUT_MS, (signal) => api.revokeConsent({ ...proof, consentId: Array.from(consentId) }, signal));
    };
    const first = who.share ? who.share.counter + 1 : 0;
    void send(first)
      .catch((e: unknown) => {
        const expected = e instanceof ApiError ? badCounterExpected(e) : null;
        if (who.share && expected !== null) return send(expected);
        throw e;
      })
      .catch(() => undefined);
  }

  /**
   * D1064: tells the API the consent `id` is stopped, given up after CONSENT_REVOKE_TIMEOUT_MS: `stopped`, `none` (the
   * API has no such consent) or `failed` (logged). Never rejects.
   */
  private async revokeLogged(who: ConsentHolder, id: string): Promise<'stopped' | 'none' | 'failed'> {
    const api = this.api;
    if (!api) return 'failed';
    const consentId = fromHex(id);
    try {
      await this.serverConsentCall(who, consentRevokePayload(consentId), (proof) => this.withTimeout(CONSENT_REVOKE_TIMEOUT_MS, (signal) => api.revokeConsent({ ...proof, consentId: Array.from(consentId) }, signal)));
      return 'stopped';
    } catch (e) {
      if (e instanceof ApiError && e.code === 'unknown_consent') return 'none';
      console.warn('[Journear Passport vault] An automatic-approvals consent whose save timed out could not be stopped on the server. It was never turned on here.');
      return 'failed';
    }
  }

  /** Best effort: tells the API the consent `id` is stopped. Only ever for a consent this device holds. */
  private sendConsentRevoke(who: ConsentHolder, id: string): void {
    const api = this.api;
    if (!api) return;
    const consentId = fromHex(id);
    void this.serverConsentCall(who, consentRevokePayload(consentId), (proof) => api.revokeConsent({ ...proof, consentId: Array.from(consentId) })).catch(() => undefined);
  }

  /**
   * The consent screen; on Allow, records the consent with the API and only then stores it. Fails closed. D1064: the
   * window is told "Allowed" only after both, and "Not allowed" when either failed (or the register timed out).
   */
  private async askConsent(s: Session, policy: PolicyInForce, request: PortRequest): Promise<boolean> {
    // The end the Allow is for, bounded by the session and by the share's absolute end (the API's rule).
    const expiresAtMs = Math.min(consentEnd(policy, this.clock.now(), s.expiresAtMs), s.share?.absExpiresAtMs ?? Number.POSITIVE_INFINITY);
    const answer = await this.approvals!.requestConsent(policy.policy, policy.policyId, expiresAtMs, this.arrivals.get(request));
    let saved = false;
    try {
      saved = await this.saveConsent(s, policy, answer.outcome, expiresAtMs);
      return saved;
    } finally {
      answer.saved(saved);
    }
  }

  /** askConsent after the screen: the answer taken, and for an Allow the consent recorded, then stored. */
  private async saveConsent(s: Session, policy: PolicyInForce, outcome: ConsentOutcome['outcome'], expiresAtMs: number): Promise<boolean> {
    if (outcome === 'cancelled' || this.live() !== s) throw sessionEnded(s);
    if (outcome !== 'approved') {
      this.declinedPolicyId = policy.policyId;
      return false;
    }
    this.declinedPolicyId = null;
    // An Allow is a person's press (the register below tells the API, which writes the share's `last_approved_at`;
    // with no server share this is the tab's own record of it, see `personHere`).
    s.personSeen = { at: this.clock.now(), perf: this.perfNow() };
    const consentId = randomHex128();
    try {
      await this.registerConsent(s, policy, consentId, expiresAtMs);
    } catch (e) {
      // D1064: no answer in time, so maybe recorded after all: stopped, to be safe (it is never stored).
      if (e instanceof ConsentRegisterTimeout) this.revokeUnconfirmedConsent(s, consentId, e.late);
      if (this.live() !== s) throw sessionEnded(s);
      if (e instanceof ApiError && e.status === 410 && (s.share || e.details.reason !== 'unknown_share')) {
        // The session is over on the server: end it here as a touch's 410 does, rather than offer a screen that can't work.
        // A session with no share is told `unknown_share` when the app keeps logins and it has none (its share was never
        // made, or the app switched to 'session' after this tab loaded). That session is fine in memory: it fails closed.
        // Signed out only when the API says revoked (D695).
        const signedOut = this.shareRevoked(e);
        void this.deleteRecordIf(s).catch(() => undefined);
        if (s.share) this.broadcastRevoked(s.share.shareId, signedOut);
        this.endSession(true, signedOut ? { reason: 'signed_out' } : {});
        throw sessionEnded(s, 'This session was revoked').fromRequest(e);
      }
      // The API says how late the share may really run (a lowered session TTL): the next Allow asks for that end.
      const cap = e instanceof ApiError && e.code === 'bad_expiry' ? e.details.maxExpiresAtMs : undefined;
      if (s.share && Number.isSafeInteger(cap) && (cap as number) < expiresAtMs) s.share.absExpiresAtMs = cap as number;
      this.consentRegisterFailedAt = this.clock.now();
      throw consentNotRecorded(e);
    }
    // A session that ended during the register: nothing is stored, and the row just made is stopped.
    if (this.live() !== s) {
      this.sendConsentRevoke({ keyPair: s.keyPair, sessionPk: s.sessionPk, share: s.share }, consentId);
      throw sessionEnded(s);
    }
    try {
      await this.withConsent(s, async () => ({ value: null, write: newConsent(policy, this.clock.now(), expiresAtMs, consentId) }));
    } catch (e) {
      this.sendConsentRevoke({ keyPair: s.keyPair, sessionPk: s.sessionPk, share: s.share }, consentId);
      throw e;
    }
    return true;
  }

  private async requestAutoApprove(request: PortRequest): Promise<PortResultMap['hana_requestAutoApprove']> {
    const s = this.live();
    if (!s) throw notLoggedIn();
    // The consent first, so the policy read below also asks about it (this tab may hold none in memory after a reload).
    if (this.policy && !s.consent) await this.withConsent(s, async (c) => ({ value: c }));
    // A stale policy is re-read first; if that fails, the consent screen still shows the cached one (signing re-checks).
    const policy = (await this.freshPolicy()) ?? this.policy;
    if (this.live() !== s) throw sessionEnded(s);
    if (!policy) throw new VaultError(ErrorCode.unauthorized, 'This app has no auto-approve policy in force');
    // A consent the API says has ended is cleared before this answers; one it can't confirm stays, and isn't reported as granted.
    const standing = await this.confirmConsent(s, policy);
    if (this.live() !== s) throw sessionEnded(s);
    const active = await this.withConsent(s, async (c) => ({ value: consentActive(c, policy, this.clock.now(), s.expiresAtMs) ? c : null }));
    if (active && standing === 'hold') throw new VaultError('api_unavailable', 'Journear could not confirm auto-approve right now', { granted: false, reason: 'consent_unconfirmed' });
    if (active) return { granted: true, policyId: policy.policyId, expiresAtMs: active.expiresAtMs };
    // Only a consent screen actually shown counts as activity (D112).
    this.noteActivity();
    const granted = await this.askConsent(s, policy, request);
    if (!granted) return { granted: false };
    const now = await this.withConsent(s, async (c) => ({ value: c }));
    return now ? { granted: true, policyId: policy.policyId, expiresAtMs: now.expiresAtMs } : { granted: false };
  }

  /**
   * The active consent's status. Live: read from the record (it is sealed under PRK, so reading it needs the key in
   * memory). Dormant: this tab's last known consent, without waking the session (a status poll must not bring PRK
   * back); its counters may lag auto-signs made by other tabs since, until the next request that uses the key.
   */
  private async autoApproveStatusResult(): Promise<PortResultMap['hana_autoApproveStatus']> {
    const s = this.live();
    const policy = this.policy;
    if (!policy) return null;
    if (!s) {
      const d = this.liveDormant();
      const now = this.clock.now();
      return d && consentActive(d.consent, policy, now, d.expiresAtMs) ? autoApproveStatus(d.consent, policy, now) : null;
    }
    return this.withConsent(s, async (c) => ({ value: consentActive(c, policy, this.clock.now(), s.expiresAtMs) ? autoApproveStatus(c, policy, this.clock.now()) : null }));
  }

  /**
   * Stops the consent: cleared here first, then the API is told, best effort. With no consent in force there is nothing
   * to tell it: the API is called only for a consent this tab holds (a stray call can't be turned into another's revoke
   * by a hostile page either, as the server keys every row by this session key).
   */
  private async revokeAutoApprove(): Promise<void> {
    const s = this.session;
    if (s) {
      const id = await this.withConsent(s, async (c) => ({ value: c?.consentId ?? null, write: null }));
      this.consentRead = null;
      if (id) this.sendConsentRevoke({ keyPair: s.keyPair, sessionPk: s.sessionPk, share: s.share }, id);
      return;
    }
    await this.revokeDormantConsent();
  }

  /**
   * The same while the session is dormant (no PRK, and a revoke must not wake it): deleting the sealed consent needs no
   * key. The tab's last known consent gives the id, and without one the API isn't called.
   */
  private async revokeDormantConsent(): Promise<void> {
    const d = this.liveDormant();
    if (!d) return;
    const id = d.consent?.consentId ?? null;
    d.consent = null;
    this.consentRead = null;
    const store = this.store;
    if (store) {
      await this.o.locks
        .request(this.lockName, async () => {
          const read = await this.readRecord().catch(() => null);
          if (!read || read === 'invalid' || !sameSession(read, { sessionPk: d.sessionPk, shareId: d.shareId }) || !read.consent) return;
          delete read.consent;
          await store.update(this.recordId, read);
        })
        .catch(() => undefined);
    }
    if (id) this.sendConsentRevoke({ keyPair: d.keyPair, sessionPk: d.sessionPk, share: { shareId: d.shareId, counter: 0, createdAt: null, absExpiresAtMs: null } }, id);
  }

  // ---- export (vault side; docs/batch-b-spec.md "Key export" steps 1–2) ----

  private startExport(chain: 'stellar' | 'evm' | 'near' | 'solana' | 'sui'): Promise<null> {
    const s = this.live();
    if (!s) return Promise.reject(notLoggedIn());
    // Solana phase 1: only in a build with the switch on (the session then has the address) and for an SDK that takes it.
    if (chain === 'solana' && (s.addresses.solana === undefined || !this.sdkTakesSolana)) return Promise.reject(new VaultError(ErrorCode.unsupportedMethod, 'Solana key export is not available here'));
    if (chain === 'sui' && (s.addresses.sui === undefined || !this.sdkTakesSui)) return Promise.reject(new VaultError(ErrorCode.unsupportedMethod, 'Sui key export is not available here'));
    const address = chain === 'solana' ? (s.addresses.solana as string) : chain === 'sui' ? (s.addresses.sui as string) : s.addresses[chain];
    // The export window signs in again on its own, with Google or (an app with email, batch 8b: D246 lifted) an email
    // code, and resolves the path through `get_identity` itself; it shows the key only if it is this session's address.
    // A wallet a passkey opened (docs/passkey-spec.md piece 6, D1041): the export window confirms with that passkey
    // instead, a fresh proof of its own. Only where a passkey session can be live at all (the build's passkey domain and
    // an SDK that takes passkeys, as `recordHeldBack` gates the saved session); anything else is refused as before.
    // D1045: never for a session a backup (a Google or email member) opened: the person may no longer hold the passkey
    // (that is what a backup is for), so the window is given no `passkeySub` and that same sign-in opens the wallet
    // there too (auth/export-path.ts), as for any wallet.
    const passkeySub = s.viaMember ? null : this.exportPasskeySub(s.path);
    if (!isOwnLoginPath(s.path, this.config.scopeId) && passkeySub === null && !this.backupExports(s)) return Promise.reject(new VaultError(ErrorCode.unsupportedMethod, 'Key export is not available for this wallet'));
    if (this.exportJob) return Promise.reject(new VaultError('busy', 'An export is already running'));
    return new Promise<null>((resolve, reject) => {
      const job: ExportJob = {
        chain,
        address,
        passkeySub,
        window: null,
        contextSent: false,
        intent: null,
        timer: null,
        poll: null,
        resolve: () => resolve(null),
        reject,
      };
      this.exportJob = job;
      job.intent = this.launcher.push('Export key in Journear Passport', () => this.openExportWindow(job));
      job.timer = this.timers.setTimeout(() => {
        if (!job.contextSent) this.finishExport(job, userRejected('The export was not started'));
      }, EXPORT_START_MS);
    });
  }

  /**
   * D1045: this session is a passkey wallet's, opened by a backup, where this vault holds such sessions at all (the
   * build's switch and an SDK that takes passkeys, as `recordHeldBack`). Only then is its export started.
   */
  private backupExports(s: Session): boolean {
    return s.viaMember && passkeyWalletsOpen(this.env, this.sdkVersion) && isPasskeyLoginPath(s.path, this.config.scopeId);
  }

  /**
   * The passkey identity whose own path `path` is, when this vault may export such a wallet: the build has a passkey
   * domain, the page's SDK takes passkeys, and the path is a passkey's own in this scope. Null otherwise.
   */
  private exportPasskeySub(path: string): string | null {
    if (!this.env.passkey || !sdkTakesPasskey(this.sdkVersion) || !isPasskeyLoginPath(path, this.config.scopeId)) return null;
    const owner = pathOwner(path);
    return owner && owner.provider === 'passkey' ? owner.sub : null;
  }

  /** The launcher click: a top-level window on authOrigin with a random name (no `popup` feature). */
  private openExportWindow(job: ExportJob): void {
    if (this.exportJob !== job || job.window) return;
    const w = this.host.open(`${this.env.authOrigin}/export`, `hana-export-${randomHex128()}`, '');
    if (!w) return;
    job.window = w;
    job.intent?.remove();
    job.intent = null;
    const started = this.deviceNow();
    const tick = () => {
      job.poll = null;
      if (this.exportJob !== job) return;
      let closed = true;
      try {
        closed = w.closed;
      } catch {
        // Treat an unreadable handle as closed.
      }
      if (closed) {
        this.finishExport(job, job.contextSent ? null : userRejected('The export window was closed'));
        return;
      }
      if (this.deviceNow() - started >= EXPORT_MAX_MS) {
        // The job's own limit: the window is told to end too, so it never outlives the vault's view of it (D111).
        this.cancelExport(userRejected('The export window was closed'));
        return;
      }
      job.poll = this.timers.setTimeout(tick, 1_000);
    };
    job.poll = this.timers.setTimeout(tick, 1_000);
  }

  private onExportHello(e: WindowMessageEvent): void {
    const job = this.exportJob;
    if (!job || !job.window || job.contextSent || e.source !== job.window || e.origin !== this.env.authOrigin) return;
    // The session may have ended (expiry with a delayed timer) since the export started: no context for it.
    const s = this.live();
    if (!s) {
      this.cancelExport(disconnected());
      return;
    }
    job.contextSent = true;
    job.window.postMessage(
      {
        v: 1,
        t: 'hana:export-context',
        pk: this.config.publishableKey,
        appName: this.config.appName,
        parentOrigin: this.parentOrigin!,
        ...(this.frame ? { frame: this.frame } : {}),
        scopeId: this.config.scopeId,
        signer: this.env.signer,
        keyIndex: 0,
        chain: job.chain,
        address: job.address,
        sessionExpiresAtMs: s.expiresAtMs,
        ...(this.logoUrl ? { logoUrl: this.logoUrl } : {}),
        // Only for a passkey's wallet (D1041): every other wallet's context is exactly the message it was.
        ...(job.passkeySub !== null ? { passkeySub: job.passkeySub } : {}),
      },
      this.env.authOrigin,
    );
    // The vault's part is done; the job stays (busy) until the export window closes, and the session's end still
    // reaches the window (cancelExport).
    job.resolve();
  }

  private finishExport(job: ExportJob, error: VaultError | null): void {
    if (this.exportJob !== job) return;
    this.exportJob = null;
    job.intent?.remove();
    this.timers.clearTimeout(job.timer);
    if (job.poll !== null) this.timers.clearTimeout(job.poll);
    if (error) job.reject(error);
  }

  /**
   * Ends a running export with the session (logout, revoke, expiry, a newer login) or at EXPORT_MAX_MS. A window that
   * has its context (it may already hold the key) is told `hana:export-end` and erases the key (D111, sweep AUTH-1);
   * it stays open to say why. One that hasn't is closed.
   */
  private cancelExport(error: VaultError): void {
    const job = this.exportJob;
    if (!job) return;
    if (job.window) {
      try {
        if (job.contextSent) job.window.postMessage({ v: 1, t: 'hana:export-end' }, this.env.authOrigin);
        else job.window.close();
      } catch {
        // Already gone.
      }
    }
    this.finishExport(job, job.contextSent ? null : error);
  }
}
