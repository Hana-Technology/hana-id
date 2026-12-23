// `createHana`, the partner client (docs/batch-b-spec.md "Partner client"):
//
//   const hana = createHana({ publishableKey: 'pk_test_…', environment: 'sandbox-dev', evm?, stellar?, container? });
//   await hana.ready;            // handshake done, status known (an unlock has run); rejects vault_unavailable (vault-connection.ts)
//   hana.status;                 // 'logged_out' | 'unlocking' | 'logging_in' | 'logged_in' | 'error'
//   hana.on('statusChanged' | 'accountsChanged' | 'sessionExpired' | 'disconnect', cb);
//   hana.login();                // call synchronously in a click handler
//   hana.prepareApproval();      // in a click handler, before awaiting a quote: opens the approval popup now (D99)
//   hana.logout(); hana.exportKey(chain); hana.revokeOtherDevices();
//   await hana.getIdentityToken();  // a short-lived JWT for the partner's backend, or null (no popup; any handler)
//   await hana.getProfile();        // the name the user shared with this app, from that token, or null
//   hana.stellar; hana.ethereum; hana.near; hana.solana and hana.sui (only where switched on); hana.evm (gas sponsorship
//   for EVM actions, not live); hana.signRaw(params);
//
// The client holds no key material and no token: it mounts the vault iframe (vault-connection.ts), opens the login
// popup (login.ts) and, inside the user's click, the approval popup for signing requests (approval-window.ts, D99),
// and relays requests over the port. Everything it learns is public (addresses, expiry, status, the user's Support ID).
// Beyond the spec's list it also exposes cancelLogin() (the port's hana_cancelLogin), the auto-approve port methods,
// destroy() (React's HanaProvider unmount; then `destroyed`, D936), `eip6963` (the announcement wallet lists hold,
// D936), and the `loginProgress`, `autoApproved` and `launcher` events.
import {
  type EarlySignMethod,
  type EarlySignParams,
  parsePortRequest,
  ErrorCode,
  IDENTITY_MAX_MAX_AGE_MS,
  IDENTITY_MIN_MAX_AGE_MS,
  UNLOCK_TIMING_STAGES,
  isApprovalPopupMethod,
  type AccountResult,
  type AutoApproveStatus,
  type DisconnectReason,
  type LinkChange,
  type TokenLoginMethod,
  type LoginResult,
  type PasskeyRemoval,
  type MainnetDemoState,
  type Persistence,
  type PortEvent,
  type PortEventMap,
  type PortMethod,
  type PortParamsMap,
  type PortResultMap,
  isPublishableKey,
  isTestPublishableKey,
} from '@hana-id/core';
import { MAINNET_DEMO_ASSETS, type MainnetDemoPageAsset, type MainnetDemoPriceEntry, type MainnetDemoPriceSource, type MainnetDemoPricesEvent, usdMicrosToString } from '@hana-id/core/mainnet-demo-prices';
import { VERSION } from '../version.ts';
import { APPROVE_POPUP_FEATURES, type ApprovalTicket, ApprovalWindows, hasUserActivation } from './approval-window.ts';
import { randomHex } from './random.ts';
import { Emitter } from './emitter.ts';
import { HanaError, RpcCode, asHanaError, hanaError } from './errors.ts';
import { type Eip6963Announcement, type Eip6963ProviderDetail, type EvmConfig, HanaEthereumProvider, announceEip6963, rdnsFor, validateEvmConfig } from './ethereum.ts';
import { LoginAttempt, type LoginOptions, type LoginRequest, loginRequest, openLoginPopup } from './login.ts';
import { type HanaProfile, profileFromIdentityToken, sameProfile } from './profile.ts';
import { type FetchLike } from './rpc.ts';
import { partnerPageIssues } from './requirements.ts';
import { HanaNear } from './near.ts';
import { HanaSolana } from './solana.ts';
import { HanaSui } from './sui.ts';
import { HanaEvm } from './evm-sponsor.ts';
import { HanaStellarSigner, type StellarConfig, validateStellarConfig } from './stellar.ts';
import { SignOutMark } from './sign-out-mark.ts';
import { type ReadyStatus, VaultConnection } from './vault-connection.ts';
import { type UnconfirmedAddresses, type UnconfirmedAddressesEndEvent, type UnconfirmedAddressesEvent, unconfirmedAddresses } from './unconfirmed.ts';

export interface HanaConfig {
  publishableKey: string;
  /** The Hana deployment, e.g. 'sandbox-dev': one of HANA_ENVIRONMENTS (the envs/ manifests this build carries). */
  environment: string;
  evm?: EvmConfig;
  stellar?: StellarConfig;
  /** Where the vault iframe and launcher go (default document.body). */
  container?: HTMLElement;
  /**
   * `'read-only'`: this page asks for a returning wallet's addresses while its sign-in is still finishing, before the
   * key has confirmed them (the `unconfirmedAddresses` and `unconfirmedAddressesEnd` events, `hana.unconfirmedAddresses`).
   * They come only when Journear has also switched this on for your app; otherwise nothing is ever sent. They are for
   * read-only use (showing the shortened form, fetching balances): never show one as a deposit address, never let users
   * copy one, never send to or sign with one until it is confirmed. Off when left out.
   */
  unconfirmedAddresses?: 'read-only';
  /**
   * Quiet sign-in: the SDK says a sign-in's progress to screen readers from one visually hidden
   * `role="status"` element it adds to the page: "Signing in…" when the wallet starts loading, "Signed in." when it is
   * ready. On by default. `false`: the element is never added (for an app that announces sign-in itself).
   */
  announce?: boolean;
}

/**
 * The words the SDK's status element says. Fixed; nothing of the
 * user's. `failed` is the card's own failure heading, said here only when no card is on show to say it.
 */
export const ANNOUNCE_TEXT = Object.freeze({ signingIn: 'Signing in…', signedIn: 'Signed in.', failed: 'Sign-in didn’t finish.' });
/** How long "Signed in." and "Sign-in didn’t finish." stay in the status element: said once, then emptied. */
export const ANNOUNCE_CLEAR_MS = 5_000;

/** How long a held `confirmed` waits after `loginProgress: done` for the sign-in's addresses before it ends anyway. */
export const EARLY_CONFIRM_BACKSTOP_MS = 2_000;

export type HanaStatus = 'logged_out' | 'unlocking' | 'logging_in' | 'logged_in' | 'error';
/**
 * A sign-in's step, as `loginProgress` reports it. `wallet_found` / `wallet_new` (instant sign-in, SDK 0.7.0): after
 * `chain`, a returning wallet was recognised, or this is a first sign-in; information only, the sign-in can still fail.
 * `passkey` (SDK 0.8.0): the sign-in window asked the device for a passkey (its prompt is up).
 */
export type HanaLoginStage = PortEventMap['loginProgress']['stage'];

/**
 * `hana.account()`: the wallet's sign-in methods, and for a wallet made with a passkey its removal while one waits
 * or once it is in force (else null).
 */
export interface HanaAccount extends AccountResult {
  passkeyRemoval: PasskeyRemoval | null;
}

/** The `disconnect` event: `code` 4900, and `reason` when the vault said why (`signed_out`). */
export interface HanaDisconnect {
  code: number;
  reason?: DisconnectReason;
}

export interface HanaAddresses {
  stellar: string;
  evm: string;
  /**
   * The NEAR implicit account id (64 lowercase hex). Absent only while Hana's vault predates NEAR (a deployment
   * in progress); `hana.near.accountId` is the same value or null.
   */
  near?: string;
  /**
   * The Solana address (base58). Present only where Journear has switched Solana on for this environment (off
   * everywhere for now); `hana.solana.address` is the same value or null.
   */
  solana?: string;
  /**
   * The Sui address ("0x" and 64 lowercase hex characters). Present only where Journear has switched Sui on for this
   * environment (off everywhere for now); `hana.sui.address` is the same value or null.
   */
  sui?: string;
}

export interface HanaEvents {
  statusChanged: [HanaStatus];
  /** `hana.walletLoading` changed (quiet sign-in). */
  walletLoadingChanged: [boolean];
  accountsChanged: [HanaAddresses | null];
  sessionExpired: [];
  /**
   * The session or the vault ended without this page asking (always `code` 4900): Hana ended the session on this
   * device, another tab of the app logged out, or the vault connection is gone. `reason: 'signed_out'` when Hana signed
   * this device out (its session was revoked: Hana Home's "Sign out this device", `revokeOtherDevices()` on another
   * device, a newer sign-in to the app in another tab of this device, or the app's settings): no reload is needed, only
   * a new login. Without `reason`, the vault doesn't say why (a lost vault connection, another tab's logout, a share
   * that expired or that Hana doesn't know, a record that failed to open, a vault or another tab older than this field).
   */
  disconnect: [HanaDisconnect];
  loginProgress: [PortEventMap['loginProgress']];
  autoApproved: [PortEventMap['autoApproved']];
  /**
   * The vault's launcher (a 320×72 px Hana element) is shown or hidden; `label` is its text. `clickable` is true when
   * it is a button the user has to click to continue ("Review in Hana", "Sign in with Hana", an export), and false
   * for a short notice that needs nothing from the user ("Signed by Hana under …") and whenever it is hidden. Prompt
   * the user to click only when `visible && clickable`.
   */
  launcher: [{ visible: boolean; label: string; clickable: boolean }];
  /**
   * `persistence` changed after login: 'none' when the vault could not save the session for reloads. The wallet
   * keeps working on this page; the next page load needs a new login.
   */
  persistenceChanged: [Persistence];
  /**
   * The identity token changed: a new one was minted (here or in another tab of the session), or null once the
   * session ended (logout, expiry, revocation, a newer login).
   */
  identityTokenChanged: [string | null];
  /**
   * The user's shared name (`hana.profile`) changed: a new identity token carries a different `given_name` or
   * `family_name` than the last one, or the token went (null) or came back after none. It doesn't fire for a new
   * token with the same name. A change the user makes in Hana Home arrives with the next token minted for this app (up
   * to about 55 min later: see getProfile).
   */
  profileChanged: [HanaProfile | null];
  /**
   * `supportId` changed: the user's Support ID arrived with a login or a restored session, or went (null) with the
   * session.
   */
  supportIdChanged: [string | null];
  /**
   * A sign-in method of the wallet was added (`pending` until `effectiveAtMs`, or `active`), became active, or was
   * removed. Show pending ones to the user with a way to cancel: the mailbox of
   * a pending email may not be theirs.
   */
  linkChanged: [LinkChange];
  /**
   * The user shared their email with this app (`'granted'`) or stopped sharing it (`'declined'`) on this device
   * (the sheet requestEmailSharing() opens, the approval popup's "Stop sharing", the sheet at login). The next
   * getIdentityToken() has the `email` claim, or not.
   */
  emailSharingChanged: ['granted' | 'declined'];
  /**
   * Hana's mainnet demo for this test app changed: on with its rules and prices, or off (null). Only a sandbox build of
   * Hana's vault sends it, for apps Hana staff switched on; `hana.mainnetDemo` holds the latest. It fires again when
   * the prices change.
   */
  mainnetDemoChanged: [MainnetDemo | null];
  /**
   * A returning wallet's addresses while its sign-in is still finishing, NOT YET CONFIRMED by its key: only for a page
   * created with `unconfirmedAddresses: 'read-only'`, and only when Journear switched it on for the app. Never in
   * `login()`, `accountsChanged` or `hana.addresses`. Show `display` with a "still loading" mark and nothing to copy;
   * `readOnlyAddress` is for read-only use such as a balance. `unconfirmedAddressesEnd` always follows.
   */
  unconfirmedAddresses: [UnconfirmedAddressesEvent];
  /**
   * What became of the last `unconfirmedAddresses` (the same `attempt`), exactly once, before `login()` settles:
   * `confirmed`, only once `hana.addresses` already holds the signed-in addresses (right after their
   * `accountsChanged`; use those from now on), or `discard` (drop them).
   */
  unconfirmedAddressesEnd: [UnconfirmedAddressesEndEvent];
  /**
   * `destroy()` ran: the client is gone for good (`hana.destroyed` is true from then on). It fires once, after
   * `hana.ethereum` said `accountsChanged []` and `disconnect`, and is the last event: every listener is dropped
   * right after it. Drop the client and anything you built on it (a connector over `hana.ethereum`).
   */
  destroyed: [];
}

/** The vault's price book as a page reads it: the whole book, or its four-asset view from a vault that predates it. */
function demoPricesForPage(book: MainnetDemoPricesEvent): MainnetDemoPrices {
  const given = book.assets as Partial<Record<(typeof MAINNET_DEMO_ASSETS)[number], MainnetDemoPriceEntry>>;
  const listed = MAINNET_DEMO_ASSETS.filter((a) => given[a] !== undefined);
  const assets = Object.fromEntries(
    listed.map((a) => {
      const e = given[a] as MainnetDemoPriceEntry;
      return [a, { usd: usdMicrosToString(BigInt(e.usdMicros)), usdMicros: e.usdMicros, source: e.source }];
    }),
  ) as MainnetDemoPrices['assets'];
  return { source: listed.every((a) => given[a]?.source === 'live') ? 'live' : 'fixed', atMs: book.atMs, assets };
}

/** One asset's price as the vault values it. */
export interface MainnetDemoPrice {
  /** USD per whole unit, as a decimal string: `"2251.7985"`. */
  usd: string;
  /** The same in millionths of a dollar, in decimal, for exact arithmetic. */
  usdMicros: string;
  /** `live`: from Hana's price feed; `fixed`: Hana's reviewed table, used when no live price is available for the asset. */
  source: MainnetDemoPriceSource;
}

/** The prices the vault values requests with. */
export interface MainnetDemoPrices {
  /** `live` only when every asset's price here is live; check each asset's `source` for the detail. */
  source: MainnetDemoPriceSource;
  /**
   * The time (ms) of the oldest live price the vault holds, or null when every asset here is on the fixed table. It
   * can be the time of an asset the vault prices but doesn't list here, so it is never newer than the prices shown.
   */
  atMs: number | null;
  /**
   * ETH, XLM, USDC and EURC; SOL, SUI, S (Sonic's coin) and USDT too (since SDK 0.10.0), absent only while Journear
   * Passport's side of your environment is older than this SDK. A token is valued at its asset's price: wS at S's,
   * WETH on Sonic at ETH's.
   */
  assets: Record<MainnetDemoPageAsset, MainnetDemoPrice> & { SOL?: MainnetDemoPrice; SUI?: MainnetDemoPrice; S?: MainnetDemoPrice; USDT?: MainnetDemoPrice };
}

/**
 * Hana's mainnet demo for this test app: the mainnets it may sign on, the per-transaction cap and the prices in force.
 * The vault values each request itself with exactly these prices, and refuses one over the cap (4100
 * `mainnet_demo_over_cap`, `data.usd` and `data.capUsd` strings such as `"$12.40"`) or one it can't value
 * (`mainnet_demo_unknown_call`, `mainnet_demo_unpriced`). It doesn't check a Sodax swap's minimum, or that a Sodax swap
 * or bridge from Base, Arbitrum, Sonic or Stellar pays the user's own wallet: your page sets both. One signed on
 * Solana or Sui must pay the user (`mainnet_demo_wrong_destination`). Your page can aim under the cap: value the amount, plus the transaction's maximum fee in
 * the native asset, at `prices`, and compare with `txCapUsd`.
 */
export interface MainnetDemo extends MainnetDemoState {
  /** The cap in dollars, `"9.99"`. */
  txCapUsd: string;
  /** The prices in force, or null while the vault hasn't sent them (a vault older than this SDK). */
  prices: MainnetDemoPrices | null;
}

export interface IdentityTokenOptions {
  /**
   * A token minted at most this long ago, else a fresh one (a partner backend checking `iat` for a sensitive action).
   * At least 30 s (smaller values count as 30 s), at most 1 h.
   */
  maxAgeMs?: number;
}

export type SignRawParams = PortParamsMap['hana_signRaw'];

/** The Hana origins of an env (the partner client needs nothing else from the manifest). */
export interface HanaOrigins {
  vaultOrigin: string;
  authOrigin: string;
  /** The env's Hana API (manifest `apiUrl`), which `hana.near.relay` calls. */
  apiUrl?: string;
}

export interface HanaClientDeps {
  win: Window;
  origins: HanaOrigins;
  fetch: FetchLike;
  /** Monotonic ms for pk_test_ timings; defaults to performance.now. */
  now?: () => number;
  /** Timers for the held `confirmed`'s backstop (2 s after the sign-in is done); default the global ones. */
  timers?: ClientTimers;
}

/** The two timer calls the client makes, injectable for tests. */
export interface ClientTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const GLOBAL_TIMERS: ClientTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** A call that joined a running sign-in gets that sign-in's outcome, with its own copy of the addresses. */
/** Quiet sign-in: at most this many signing calls wait for one loading wallet (the vault's own queue limit). */
export const MAX_WAITING_CALLS = 100;
/** How often the SDK looks whether its waiting approval window was closed. */
export const WAITING_WINDOW_POLL_MS = 500;

/** The signing calls waiting for the wallet of one sign-in attempt, and that attempt alone. */
interface WalletWait {
  attempt: LoginAttempt;
  calls: number;
  /** The close watch's timer. */
  watch: unknown;
  /** Ends the wait early for every call (the waiting window was closed by the person, a sign-out). */
  end(e: HanaError): void;
  /** Resolves when the wallet is ready; rejects when the sign-in ended without one, or with `end`'s error. */
  promise: Promise<void>;
}

const ownCopy = (joined: Promise<HanaAddresses>): Promise<HanaAddresses> => joined.then((a) => ({ ...a }));

/** The vault's own parts of the iframe's load (unlock timings), taken out of the frame load the partner sees. */
const VAULT_LOAD_STAGES: readonly string[] = UNLOCK_TIMING_STAGES.filter((s) => s.startsWith('vault'));

export class HanaClient extends Emitter<HanaEvents> {
  /** Resolves when the handshake is done and the status is known; rejects with `vault_unavailable`. */
  readonly ready: Promise<void>;
  readonly stellar: HanaStellarSigner;
  readonly ethereum: HanaEthereumProvider;
  /** NEAR: the implicit account, transactions, delegate actions, NEP-413 messages and the relay. */
  readonly near: HanaNear;
  /** Solana: the address, a plain SOL send, a token send and messages on devnet (only where Journear has switched Solana on). */
  readonly solana: HanaSolana;
  /** Sui: the address, a plain SUI send, a token send and personal messages on Sui testnet (only where Journear has switched Sui on). */
  readonly sui: HanaSui;
  /** Gas sponsorship for EVM actions (not live yet): `sendSponsored`, `sponsorship`, `sponsoredChains`. */
  readonly evm: HanaEvm;
  readonly vaultOrigin: string;
  readonly authOrigin: string;

  readonly #win: Window;
  readonly #conn: VaultConnection;
  #status: HanaStatus = 'unlocking';
  #addresses: HanaAddresses | null = null;
  /** The Sui account's public key (base64) the vault reported beside `#addresses.sui` (checked to hash to it), or null. */
  #suiPublicKey: string | null = null;
  #expiresAtMs: number | null = null;
  #supportId: string | null = null;
  #persistence: Persistence | null = null;
  #warning: 'storage_unavailable' | null = null;
  #error: HanaError | null = null;
  #lastLogin: LoginResult | null = null;
  #readyTimings: Record<string, number> | null = null;
  #identity: { token: string; expiresAtMs: number } | null = null;
  /** The profile #identity's token carries (profile.ts), kept with it. */
  #profile: HanaProfile | null = null;
  readonly #now: () => number;
  readonly #createdAt: number;
  readonly #testApp: boolean;
  #attempt: LoginAttempt | null = null;
  /** D1009: the running attempt's own login() promise, which a repeat login() that joins it is given. */
  #attemptPromise: Promise<HanaAddresses> | null = null;
  #destroyed = false;
  /** The handshake failed or the port died: status stays 'error'. */
  #vaultDown = false;
  #eip6963: Eip6963Announcement | null = null;
  /** The vault's latest `mainnetDemo` announcement, or null. */
  #mainnetDemo: MainnetDemo | null = null;
  /** The vault's latest price book, kept apart so the announcement can arrive on either side of it. */
  #mainnetDemoPrices: MainnetDemoPrices | null = null;
  /** Whether the launcher the next `ui` show announces can be clicked (the vault's `launcherKind` event). */
  #launcherClickable = true;
  /** Quiet sign-in: `walletLoading`, and what the status element needs. */
  #walletLoading = false;
  #launcherVisible = false;
  readonly #announce: boolean;
  readonly #container: HTMLElement | null;
  #announcer: HTMLElement | null = null;
  #sayTimer: unknown = null;
  /** The vault's `disconnectReason`, for the `disconnect` that comes right after it (and no other event). */
  #disconnectReason: DisconnectReason | null = null;
  /** Whether `ready` resolved: the vault has said whatever it was going to say about the demo. */
  #mainnetDemoKnown = false;
  /** Every logout() in flight on this client (any caller), settling when they all have; null when none (D949). */
  #loggingOut: Promise<void> | null = null;
  /** Moves on at each sign-in this client learns of (a login's result, or addresses arriving): see #logout. */
  #signIns = 0;
  /** D1020: the page-side sign-out mark of this app on this origin (sign-out-mark.ts). */
  readonly #signOutMark: SignOutMark;
  /**
   * D1020: a sign-out was asked for before the vault was ready (a mark an earlier page left, or logout() during the
   * start): the sign-in the vault restores with `ready` is not shown; the sign-out, already sent, ends it.
   */
  #signedOutBeforeReady = false;
  /** The chains the vault's `ready` said it sponsors (`sponsoredChains`, a build property), or none. */
  #sponsoredChains: readonly number[] = [];
  readonly #windows: ApprovalWindows;
  /** Quiet sign-in: the signing calls waiting for the wallet of the sign-in that is loading it, else null. */
  #wait: WalletWait | null = null;
  /** The page asked for unconfirmed addresses (`unconfirmedAddresses: 'read-only'`). */
  readonly #unconfirmedAsked: boolean;
  /** The open sign-in's unconfirmed addresses, between `unconfirmedAddresses` and its end; else null. */
  #unconfirmed: UnconfirmedAddressesEvent | null = null;
  /**
   * The vault said `confirmed` for `#unconfirmed`: its End waits until the sign-in's own addresses are in `addresses`
   * (the login's result, or the `accountsChanged` that comes with it), so a listener never sees neither.
   */
  #confirmHeld = false;
  /** The backstop after `loginProgress: done` for a held `confirmed` (EARLY_CONFIRM_BACKSTOP_MS); null when none. */
  #confirmBackstop: unknown = null;
  readonly #timers: ClientTimers;

  constructor(config: HanaConfig, deps: HanaClientDeps) {
    super();
    this.#now = deps.now ?? (() => performance.now());
    this.#timers = deps.timers ?? GLOBAL_TIMERS;
    this.#createdAt = this.#now();
    if (typeof config !== 'object' || config === null) throw new TypeError('createHana takes a config object');
    if (!isPublishableKey(config.publishableKey)) throw new TypeError('publishableKey must be a pk_test_… or pk_live_… key');
    // A live app's RPC, Horizon and Soroban RPC URLs must be https (loopback excepted, D115).
    const live = !isTestPublishableKey(config.publishableKey);
    const evm = config.evm === undefined ? undefined : validateEvmConfig(config.evm, live);
    const stellar = config.stellar === undefined ? undefined : validateStellarConfig(config.stellar, live);
    if (config.unconfirmedAddresses !== undefined && config.unconfirmedAddresses !== 'read-only') throw new TypeError("unconfirmedAddresses must be 'read-only' or left out");
    this.#unconfirmedAsked = config.unconfirmedAddresses === 'read-only';
    if (config.announce !== undefined && typeof config.announce !== 'boolean') throw new TypeError('announce must be true, false or left out');
    this.#announce = config.announce !== false;
    this.#container = config.container ?? null;
    this.#win = deps.win;
    this.#testApp = isTestPublishableKey(config.publishableKey);
    this.vaultOrigin = deps.origins.vaultOrigin;
    this.authOrigin = deps.origins.authOrigin;

    this.stellar = new HanaStellarSigner(
      { stellarAddress: () => this.#addresses?.stellar ?? null, login: () => this.login(), request: (m, p) => this.#request(m, p), messageWait: (m, p, send) => this.#messageWait(m, p, send), testApp: this.#testApp },
      stellar,
    );
    this.evm = new HanaEvm({
      evmAddress: () => this.#addresses?.evm ?? null,
      sponsoredChains: () => this.#sponsoredChains,
      request: (m, p) => this.#request(m, p),
      walletWait: () => this.#walletWait(),
      messageWait: (m, p, send) => this.#messageWait(m, p, send),
      testApp: this.#testApp,
      // `sponsorship()` before `ready` waits for it (D871): the chains come with it.
      ready: () => this.ready,
      apiUrl: deps.origins.apiUrl ?? null,
      publishableKey: config.publishableKey,
      fetch: deps.fetch,
    });

    this.ethereum = new HanaEthereumProvider(
      {
        evmAddress: () => this.#addresses?.evm ?? null,
        // EIP-5792 (wallet_sendCalls): the same sponsored actions, never a transparent sponsoring of eth_sendTransaction.
        sponsoredChains: () => this.#sponsoredChains,
        sendSponsored: (p) => this.evm.sendSponsored(p),
        ready: () => this.ready,
        login: () => this.login(),
        // wallet_revokePermissions (wagmi's disconnect) is this app's logout on this device, the same call (D949).
        logout: () => this.logout(),
        // Account requests wait for any sign-out in flight (bounded in the provider).
        signingOut: () => this.#loggingOut,
        request: (m, p) => this.#request(m, p),
        walletWait: () => this.#walletWait(),
        prepareApproval: () => this.prepareApproval(),
        fetch: deps.fetch,
        testApp: isTestPublishableKey(config.publishableKey),
        // The mainnet demo (D428): exactly the EVM mainnets the vault said this app may use, else none.
        demoEvmChains: () => this.#mainnetDemo?.evmChains ?? [],
      },
      evm,
    );

    this.near = new HanaNear({
      nearAccountId: () => this.#addresses?.near ?? null,
      request: (m, p) => this.#request(m, p),
      walletWait: () => this.#walletWait(),
      messageWait: (m, p, send) => this.#messageWait(m, p, send),
      apiUrl: deps.origins.apiUrl ?? null,
      publishableKey: config.publishableKey,
      fetch: deps.fetch,
    });

    this.solana = new HanaSolana({
      solanaAddress: () => this.#addresses?.solana ?? null,
      request: (m, p) => this.#request(m, p),
      walletWait: () => this.#walletWait(),
      testApp: this.#testApp,
    });

    this.sui = new HanaSui({
      suiAddress: () => this.#addresses?.sui ?? null,
      suiPublicKey: () => (this.#addresses?.sui !== undefined ? this.#suiPublicKey : null),
      request: (m, p) => this.#request(m, p),
      walletWait: () => this.#walletWait(),
      testApp: this.#testApp,
    });

    this.#conn = new VaultConnection({
      win: deps.win,
      container: config.container ?? null,
      vaultOrigin: this.vaultOrigin,
      publishableKey: config.publishableKey,
      sdkVersion: VERSION,
      onEvent: (e) => this.#onEvent(e),
      onDisconnect: (launcherWasVisible) => this.#onDisconnect(launcherWasVisible),
      now: this.#now,
    });
    this.#windows = new ApprovalWindows(deps.win, this.authOrigin, this.#conn.frameName, this.#now);
    this.ready = this.#conn.ready.then(
      (s) => this.#onReady(s),
      (e: unknown) => {
        const h = asHanaError(e);
        this.#vaultDown = true;
        this.#error = h;
        this.#setStatus('error');
        throw h;
      },
    );
    this.ready.catch(() => {});
    // D1020: a sign-out an earlier page of this app asked for and did not see finished is sent again now, before
    // anything else reaches the vault, and nothing it restores meanwhile is shown. Its mark goes when the vault answers.
    this.#signOutMark = new SignOutMark(deps.win, this.vaultOrigin, config.publishableKey);
    const left = this.#signOutMark.read();
    if (left !== null) void this.#signOut(left).catch(() => undefined);
    if (evm !== undefined) this.#eip6963 = announceEip6963(deps.win, this.ethereum, rdnsFor(this.authOrigin));
    // In the page before it has anything to say: screen readers speak changes to a status region they already know.
    this.#mountAnnouncer();
  }

  /**
   * Quiet sign-in: true while a sign-in this page started is loading the wallet: from its `loginProgress`
   * stage `chain` (the sign-in window has done its part) until that sign-in ends, either way. `status` is
   * `logging_in` throughout. Worked out from what the page is already told. The `walletLoadingChanged` event says
   * each change. For your own loading state; signing calls made meanwhile wait for the wallet by themselves.
   */
  get walletLoading(): boolean {
    return this.#walletLoading;
  }

  /**
   * Quiet sign-in: the wallet's addresses once there is a wallet. Signed in: resolves at once. While a
   * sign-in runs: resolves with that sign-in's addresses, or rejects with its error. Before `ready`: waits for it.
   * Signed out with no sign-in running: rejects 4100. It never opens a window and never starts a sign-in.
   */
  walletReady(): Promise<HanaAddresses> {
    if (this.#destroyed) return Promise.reject(hanaError(ErrorCode.disconnected));
    if (this.#vaultDown && this.#error) return Promise.reject(this.#error);
    if (this.#status === 'logged_in' && this.#addresses) return Promise.resolve({ ...this.#addresses });
    const running = this.#attempt;
    const joined = this.#attemptPromise;
    if (running && joined && !running.settled) return ownCopy(joined);
    if (this.#status === 'unlocking') return this.ready.then(() => this.walletReady());
    return Promise.reject(hanaError(ErrorCode.unauthorized));
  }

  /**
   * Works `walletLoading` out again after anything that can change it. `ended`: the loading sign-in just ended with a
   * wallet, or failed by itself (not by the page's own cancel, sign-out, replacement or destroy()).
   */
  #syncLoading(ended: 'signed_in' | 'failed' | null = null): void {
    const a = this.#attempt;
    const next = !this.#destroyed && a !== null && !a.settled && a.loading;
    if (next === this.#walletLoading) return;
    this.#walletLoading = next;
    this.#say(next ? ANNOUNCE_TEXT.signingIn : ended === 'signed_in' ? ANNOUNCE_TEXT.signedIn : ended === 'failed' ? ANNOUNCE_TEXT.failed : '');
    this.emit('walletLoadingChanged', next);
  }

  /**
   * The status element: one visually hidden `role="status"` element beside the vault frame. Text only through
   * `textContent`, styles only through the CSSOM (a strict CSP allows both). Never added with `announce: false`.
   */
  #mountAnnouncer(): void {
    if (!this.#announce || this.#announcer || this.#destroyed) return;
    const doc = this.#win.document;
    const parent = this.#container ?? doc.body;
    if (!parent) return; // Before the body exists: mounted at the first words.
    const el = doc.createElement('div');
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-atomic', 'true');
    el.setAttribute('data-hana-status', '');
    const hidden: [string, string][] = [
      ['position', 'absolute'],
      ['width', '1px'],
      ['height', '1px'],
      ['margin', '-1px'],
      ['padding', '0'],
      ['border', '0'],
      ['overflow', 'hidden'],
      ['clip-path', 'inset(50%)'],
      ['white-space', 'nowrap'],
    ];
    for (const [k, v] of hidden) el.style.setProperty(k, v);
    parent.append(el);
    this.#announcer = el;
  }

  /** Says `text` (or nothing). Silent while Journear's own card is on show: its frame speaks then. */
  #say(text: string): void {
    this.#mountAnnouncer();
    if (this.#sayTimer !== null) this.#timers.clearTimeout(this.#sayTimer);
    this.#sayTimer = null;
    const el = this.#announcer;
    if (!el) return;
    const words = this.#launcherVisible ? '' : text;
    el.textContent = words;
    // An end is said once: left in place it would be read again by anyone who walks the page later, and would be
    // untrue after a sign-out. "Signing in…" stays for as long as it is true.
    if (words === ANNOUNCE_TEXT.signedIn || words === ANNOUNCE_TEXT.failed) {
      this.#sayTimer = this.#timers.setTimeout(() => {
        this.#sayTimer = null;
        if (this.#announcer?.textContent === words) this.#announcer.textContent = '';
      }, ANNOUNCE_CLEAR_MS);
    }
  }

  get status(): HanaStatus {
    return this.#status;
  }

  /**
   * The page's EIP-6963 announcement for this client's environment (`eip6963:announceProvider`), frozen: `info`
   * (`uuid`, `name`, `icon`, `rdns`) and `provider`; null without `evm`. Wallet lists hold this detail. Every client of
   * the environment in the page has the same one, before and after any `destroy()`, so a list that keeps the first
   * announcement of a uuid (wagmi) keeps one working entry. Its `provider` forwards to the `hana.ethereum` of the
   * newest live client, else the next newest, else rejects with 4900. The uuid is random, lives in memory for the
   * page's lifetime only, and is never stored.
   */
  get eip6963(): Eip6963ProviderDetail | null {
    return this.#eip6963?.detail ?? null;
  }

  /** True once `destroy()` ran (the `destroyed` event). */
  get destroyed(): boolean {
    return this.#destroyed;
  }

  /** True for a `pk_test_` key: test networks only, and plaintext http RPC URLs allowed (the adapters read it). */
  get testApp(): boolean {
    return this.#testApp;
  }

  /**
   * Hana's mainnet demo for this test app, as the vault stated it, or null: not on, or not known yet (tell those apart
   * with `mainnetDemoKnown`). See MainnetDemo; `mainnetDemoChanged` tells you when it changes.
   */
  get mainnetDemo(): MainnetDemo | null {
    return this.#mainnetDemo;
  }

  /**
   * True once `ready` has resolved. Until then a null `mainnetDemo` means "not known yet"; after it, null means the
   * demo is off for this app. It stays false if the vault never connected.
   */
  get mainnetDemoKnown(): boolean {
    return this.#mainnetDemoKnown;
  }

  /**
   * The open sign-in's addresses NOT YET CONFIRMED by its key (`unconfirmedAddresses`), else null: before the event,
   * after its end, and always for a page that didn't ask. Never the same as `addresses`; see `UnconfirmedAddress`.
   */
  get unconfirmedAddresses(): UnconfirmedAddresses | null {
    return this.#unconfirmed?.addresses ?? null;
  }

  /** `{stellar, evm, near, solana?, sui?}` while logged in, else null. */
  get addresses(): HanaAddresses | null {
    return this.#addresses === null ? null : { ...this.#addresses };
  }

  /** When the session ends (ms since the epoch, server-corrected), while logged in. */
  get expiresAtMs(): number | null {
    return this.#expiresAtMs;
  }

  /**
   * The logged-in user's Support ID (`HANA-XXXX-XXXX`), or null: logged out, or the session has none (an API that
   * couldn't compute it, or a session saved by an older vault). The short form of the identity token's `sub`, the same
   * in every app of your scope; it carries no address or email. Show it where your users look for help, put it in your
   * diagnostics, and give it to Hana with the request IDs when you escalate.
   */
  get supportId(): string | null {
    return this.#supportId;
  }

  /** The app's persistence mode as the vault runs it ('none' after a storage fallback), once ready. */
  get persistence(): Persistence | null {
    return this.#persistence;
  }

  /** `storage_unavailable` when persistence fell back to 'none' (informational). */
  get warning(): 'storage_unavailable' | null {
    return this.#warning;
  }

  /** The last failure (vault_unavailable, a failed login, …); cleared by a successful login. */
  get error(): HanaError | null {
    return this.#error;
  }

  /** The last identity token this page received (getIdentityToken or identityTokenChanged), or null. */
  get identityToken(): string | null {
    return this.#identity?.token ?? null;
  }

  /** When that token expires (ms since the epoch), or null. */
  get identityTokenExpiresAtMs(): number | null {
    return this.#identity?.expiresAtMs ?? null;
  }

  /**
   * The name in the last identity token this page received (`identityToken`), or null when there is none (logged out,
   * or no token yet: call getProfile()). `profileChanged` fires when it changes. The same object until it does.
   */
  get profile(): HanaProfile | null {
    return this.#profile;
  }

  /** The last login's full result (pk_test_ apps also get per-stage `timings`). */
  get lastLogin(): LoginResult | null {
    return this.#lastLogin;
  }

  /**
   * pk_test_ apps: the handshake's (and, after a reload, the unlock's) per-stage ms, from createHana to `ready`
   * (`UNLOCK_TIMING_STAGES` and `UNLOCK_TIMING_DETAILS` in @hana-id/core). Null for pk_live_ apps and before `ready`.
   */
  get readyTimings(): Record<string, number> | null {
    return this.#readyTimings === null ? null : { ...this.#readyTimings };
  }

  /**
   * Logs in and resolves with the addresses. Call it synchronously in a click handler: the popup is opened before
   * anything else, so the browser's user activation still holds. Already logged in: resolves at once, no popup. A
   * blocked popup falls back to the vault's "Sign in with Hana" launcher, and the call resolves after that login.
   * A repeat call while a sign-in runs JOINS it (quiet sign-in): it opens no window and resolves or rejects as
   * the first call does (each call its own copy of the addresses). While the sign-in window is open it is brought to the front; while the wallet is loading
   * (`loginProgress: chain` seen) the vault's card may say "Almost ready…". A repeat call REPLACES the running
   * sign-in (the first rejects with `login_cancelled`) only when it asks for another method or email hint, when the
   * running one still waits on a blocked window, or when its window is closed and the vault says it is not past it.
   *
   * `options.method` ('google' | 'email' | 'passkey') opens that method directly; without it, an app with email on
   * shows the popup's chooser ("Continue with Google", "Continue with email"). `options.emailHint` prefills the email
   * field. `'passkey'` opens the window on its passkey step (the user still clicks there before the device asks); it
   * rejects with `login_method_unavailable` where the app offers no passkey.
   */
  login(options?: LoginOptions): Promise<HanaAddresses> {
    if (this.#destroyed) return Promise.reject(hanaError(ErrorCode.disconnected));
    const request = loginRequest(options);
    if (request instanceof HanaError) return Promise.reject(request);
    if (this.#vaultDown && this.#error) return Promise.reject(this.#error);
    if (this.#status === 'logged_in' && this.#addresses) return Promise.resolve({ ...this.#addresses });
    const running = this.#attempt;
    const joined = this.#attemptPromise;
    // Rules 1 and 2 (docs/quiet-signin-spec.md section 3): another method, or a blocked window this click can open.
    if (!running || !joined || running.settled || running.asksOther(request) || running.waitingOnBlockedWindow) return this.#startLogin(request);
    // Rule 3: the wallet is loading. The same sign-in carries on; the card may say so.
    if (running.loading) {
      // A window that stayed (a linked method to show, the email-sharing sheet, a slow read) comes to the front: the
      // card draws nothing while its window is open.
      if (running.windowOpen) running.focusWindow();
      this.#conn.request('hana_signinNudge').catch(() => {});
      return ownCopy(joined);
    }
    // Rule 4: its window is open. The same sign-in, and its window to the front.
    if (running.windowOpen) {
      running.focusWindow();
      return ownCopy(joined);
    }
    // Rule 5: no open window of this page's and no `chain` yet. The user closed it (the vault's cancel is a moment
    // behind), or it closed itself and `chain` hasn't reached this page: the vault says which, before anything is
    // replaced. No answer, a refusal, or the attempt ending first: replace, as before.
    const ended = joined.then(
      () => false,
      () => false,
    );
    const asked = this.#conn.request('hana_signinNudge').then(
      (r) => r.loading === true,
      () => false,
    );
    return Promise.race([asked, ended]).then((loading) => {
      if (this.#attempt === running && !running.settled) return loading ? ownCopy(joined) : this.#startLogin(request);
      // Something newer began meanwhile (another repeat call replaced it): this call is judged against that one.
      return this.#attempt && !this.#attempt.settled ? this.login(options) : this.#startLogin(request);
    });
  }

  /** Starts a sign-in (replacing a running one): the popup first, synchronously, so a click's user activation holds. */
  #startLogin(request: LoginRequest): Promise<HanaAddresses> {
    if (this.#destroyed) return Promise.reject(hanaError(ErrorCode.disconnected));
    if (this.#vaultDown && this.#error) return Promise.reject(this.#error);
    if (this.#status === 'logged_in' && this.#addresses) return Promise.resolve({ ...this.#addresses });
    const calledAt = this.#now();
    const popup = openLoginPopup(this.#win, this.authOrigin, this.#conn.frameName);
    const openedAt = this.#now();
    // A sign-in still open is over: its unconfirmed addresses go before anything of this one arrives.
    this.#endUnconfirmed('discard');
    this.#attempt?.supersede();
    const attempt = new LoginAttempt(
      { ready: () => this.#conn.ready, send: (m, p) => this.#conn.send(m, p) },
      popup,
      () => this.#status === 'logged_in' || (this.#status === 'logging_in' && this.#addresses !== null),
      this.#now,
      request,
    );
    this.#attempt = attempt;
    // A loading sign-in that this one replaced is over.
    this.#syncLoading();
    this.#setStatus('logging_in');
    const promise = attempt.promise.then(
      (outcome) => {
        const current = this.#attempt === attempt;
        if (current) {
          this.#attempt = null;
          this.#attemptPromise = null;
          // The vault ends them before it answers; if it didn't, they are void now (a held `confirmed` goes out below).
          if (!this.#confirmHeld) this.#endUnconfirmed('discard');
        }
        if (outcome.kind === 'login') this.#applyLogin(this.#withClientTimings(outcome.result, calledAt, openedAt, attempt));
        else if (this.#addresses) this.#setStatus('logged_in');
        // Still open (a held `confirmed` the addresses didn't release): void.
        if (current) this.#endUnconfirmed('discard');
        // After the addresses and the status: a page that sees `walletLoading` go false finds the wallet there.
        this.#syncLoading(this.#addresses !== null ? 'signed_in' : null);
        if (!this.#addresses) throw hanaError(ErrorCode.unauthorized);
        return { ...this.#addresses };
      },
      (e: unknown) => {
        const h = asHanaError(e);
        if (this.#attempt === attempt) {
          this.#attempt = null;
          this.#attemptPromise = null;
          this.#endUnconfirmed('discard');
          this.#error = h;
          this.#setStatus(this.#vaultDown ? 'error' : this.#addresses ? 'logged_in' : 'logged_out');
          // The page's own cancel, sign-out or other method (`login_cancelled`) is no news to the person.
          this.#syncLoading(h.code === 'login_cancelled' ? null : 'failed');
        }
        throw h;
      },
    );
    this.#attemptPromise = promise;
    return promise;
  }

  /**
   * Opens the Hana approval popup now, inside the user's click, for a signing call that comes after an await (a quote
   * fetch, a chain switch): call it synchronously at the top of the click handler. The next signing request uses that
   * window. The signing methods do this themselves, so a handler that calls them before any await needs nothing else.
   * Opens nothing when logged out, without user activation, when the browser blocks it (the vault's launcher is then the
   * fallback) or when an approval popup is already open (it is reused). `cancel()` closes a window no request used.
   * While a sign-in is loading the wallet (quiet sign-in) the window opens too and says "Almost ready…" until
   * the wallet is there; it closes if that sign-in fails.
   */
  prepareApproval(): ApprovalTicket {
    if (this.#destroyed) return { cancel: () => {} };
    if (this.#status !== 'logged_in') {
      const wait = this.#waitFor();
      if (wait === null) return { cancel: () => {} };
      return this.#openWaiting(wait);
    }
    return this.#windows.prepare();
  }

  /** The sign-in that is loading the wallet (its `chain` step was seen and it hasn't ended), else null. */
  #waitFor(): WalletWait | null {
    const attempt = this.#attempt;
    const joined = this.#attemptPromise;
    if (this.#destroyed || !attempt || !joined || attempt.settled || !attempt.loading || this.#status === 'logged_in') return null;
    const running = this.#wait;
    if (running && running.attempt === attempt) return running;
    // Bound to this attempt and no other: a sign-in that replaces it rejects it (`joined` rejects `login_cancelled`).
    let end!: (e: HanaError) => void;
    const early = new Promise<never>((_, reject) => {
      end = reject;
    });
    const outcome = joined.then(
      () => {
        if (!this.#addresses) throw hanaError(ErrorCode.unauthorized);
      },
      (e: unknown) => {
        const h = asHanaError(e);
        // A vault that is gone (destroy(), a dead frame) is 4900, as for any call.
        if (h.code === ErrorCode.disconnected) throw h;
        throw hanaError(ErrorCode.unauthorized, 'The sign-in ended before the wallet was ready', { reason: 'signin_ended', signin: h.code });
      },
    );
    const wait: WalletWait = { attempt, calls: 0, watch: null, end, promise: Promise.resolve() };
    const over = () => {
      if (this.#wait === wait) this.#wait = null;
      if (wait.watch !== null) this.#timers.clearTimeout(wait.watch);
      wait.watch = null;
    };
    wait.promise = Promise.race([outcome, early]).then(
      () => {
        over();
        // From now the waiting window is an approval window like any other: the calls below claim it, in order.
        this.#windows.walletReady();
      },
      (e: unknown) => {
        over();
        // Nothing was sent to the vault: nothing can be signed. The window opened under this sign-in goes with it.
        this.#windows.closeWaiting();
        throw e;
      },
    );
    wait.promise.catch(() => {});
    this.#wait = wait;
    return wait;
  }

  /**
   * In the click: opens the approval window as a waiting one (the vault tells it to say "Almost ready…"), or, when
   * none can open (no activation, a blocker), asks the vault's card to say it. Watches the window for the wait.
   */
  #openWaiting(wait: WalletWait): ApprovalTicket {
    const ticket = this.#windows.prepare(true);
    if (this.#windows.waitingWindow() === 'open') this.#watchWaiting(wait);
    else this.#nudgeCard();
    return ticket;
  }

  /**
   * The waiting window's close watch. Closed after the vault said the window took the wait (`approvalWaiting`): the
   * person closed it, every waiting call rejects 4001 (`data.reason: 'window_closed'`) and the sign-in carries on. Closed without that word (an older
   * approval page or vault closes itself after its own timeout): the calls keep waiting, the card says "Almost ready…",
   * and the request goes to the vault's "Review in Journear Passport" button when the wallet is ready.
   */
  #watchWaiting(wait: WalletWait): void {
    if (wait.watch !== null) return;
    wait.watch = this.#timers.setTimeout(() => {
      wait.watch = null;
      if (this.#wait !== wait) return;
      const w = this.#windows.waitingWindow();
      if (w === 'open') return this.#watchWaiting(wait);
      if (w === 'closed_acked') wait.end(hanaError(ErrorCode.userRejected, 'The approval window was closed', { reason: 'window_closed' }));
      else if (w === 'closed_unacked') this.#nudgeCard();
    }, WAITING_WINDOW_POLL_MS);
  }

  #nudgeCard(): void {
    this.#conn.request('hana_signinNudge').catch(() => {});
  }

  /**
   * Quiet sign-in piece 2 (D1009), for every signing entry point, synchronously in the caller's click: null when no
   * sign-in is loading the wallet (the call goes on as before). Otherwise the approval window opens now, and the
   * promise settles when that sign-in does: with the call's hold on the window once the wallet is ready (cancel() it if
   * the call ends without sending a request), or rejected: 4100 when the sign-in failed, was cancelled or was replaced
   * (`data.signin` is its code), 4001 when the person closed the waiting window. Nothing reaches the vault before then.
   */
  #walletWait(): Promise<ApprovalTicket> | null {
    const wait = this.#waitFor();
    if (wait === null) return null;
    if (wait.calls >= MAX_WAITING_CALLS) return Promise.reject(hanaError(ErrorCode.unauthorized, 'Too many requests are waiting for the wallet', { reason: 'too_many_waiting' }));
    wait.calls += 1;
    this.#openWaiting(wait);
    const hold = this.#windows.hold();
    return wait.promise.then(() => hold);
  }

  /**
   * A message to sign while a sign-in is loading the wallet: the vault gets it now (`hana_signEarly`), so its waiting
   * window can show the text at once, and asks for it itself when the wallet is there; this settles with that answer. Only
   * the first call of the wait, and only with that window open: a message never goes ahead of a call made before it.
   * Where the vault doesn't take it (`wait`, or 4200 from one that predates it) the call is `send` once the wallet is
   * there, as any call that waited. Null when there is nothing to hand over: the caller goes on as it does without this.
   */
  #messageWait<M extends EarlySignMethod>(method: M, params: () => Extract<EarlySignParams, { method: M }>['params'], send: () => Promise<PortResultMap[M]>): Promise<PortResultMap[M]> | null {
    const wait = this.#waitFor();
    if (wait === null || wait.calls > 0) return null;
    let early: EarlySignParams;
    try {
      early = { method, params: params() } as EarlySignParams;
    } catch {
      return null; // Not a message this method takes: refused where it is today.
    }
    // One the port wouldn't carry goes the usual way too (an older vault gives no answer to one that is too long).
    if (!parsePortRequest({ v: 1, id: '0', method: 'hana_signEarly', params: early })) return null;
    const wallet = this.#walletWait();
    if (wallet === null) return null;
    let refused = false;
    const go = async (hold: ApprovalTicket): Promise<PortResultMap[M]> => {
      try {
        return await send();
      } catch (e) {
        hold.cancel();
        throw e;
      }
    };
    if (this.#windows.waitingWindow() !== 'open') return wallet.then(go); // Blocked: nothing to show it in.
    const asked = this.#conn.request('hana_signEarly', early).then(
      (r) => {
        refused = 'wait' in r;
        return 'wait' in r ? null : { result: r.result as PortResultMap[M] };
      },
      (e: unknown) => {
        const h = asHanaError(e);
        if (h.code !== ErrorCode.unsupportedMethod) throw h;
        refused = true;
        return null;
      },
    );
    const later = wallet.then((hold) => {
      if (refused) return go(hold);
      // The vault's own request uses the waiting window from here on: no other call claims it.
      const claimed = this.#windows.claim();
      return asked.then(
        (r) => {
          if (r) return r.result;
          if (claimed) this.#windows.unclaim();
          return go(hold);
        },
        (e: unknown) => {
          hold.cancel();
          throw e;
        },
      );
    });
    const answered = asked.then(
      (r) => (r ? r.result : later),
      // The sign-in ended: said as every waiting call says it.
      (e: HanaError) => ((e.data as { reason?: unknown } | undefined)?.reason === 'signin_ended' ? later : Promise.reject(e)),
    );
    return Promise.race([later, answered]);
  }

  /** Ends a pending login: it rejects with `login_cancelled`, or `popup_blocked` if it was waiting on the launcher. */
  cancelLogin(): void {
    this.#attempt?.cancel();
  }

  /**
   * Signs this app out on this device, in every tab, for every chain. Resolves once the device is signed out (the saved
   * sign-in deleted, keys wiped, open windows ended, the other tabs told); Journear Passport's servers are told right
   * after, in the background, so a reload straight after it stays signed out.
   */
  logout(): Promise<void> {
    // Quiet sign-in (D1009): calls waiting for a wallet that is being signed out end now; their window closes.
    this.#wait?.end(hanaError(ErrorCode.unauthorized, 'Signed out before the wallet was ready', { reason: 'signin_ended', signin: 'logout' }));
    // D1020: marked in the page's own storage now, synchronously, before anything is sent: a page that goes away before
    // the vault has signed out (wagmi's disconnect waits 100 ms) is finished by the next client. A destroyed client
    // sends nothing, so it marks nothing.
    return this.#signOut(this.#destroyed ? null : this.#signOutMark.set());
  }

  /** One sign-out sent to the vault, counted among the sign-outs in flight; `mark`: the mark it removes once answered. */
  #signOut(mark: string | null): Promise<void> {
    const run = this.#logout(mark);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    const prev = this.#loggingOut;
    const all = prev === null ? settled : Promise.all([prev, settled]).then(() => undefined);
    this.#loggingOut = all;
    void all.then(() => {
      if (this.#loggingOut === all) this.#loggingOut = null;
    });
    return run;
  }

  async #logout(mark: string | null): Promise<void> {
    const signIns = this.#signIns;
    if (this.#destroyed) throw hanaError(ErrorCode.disconnected);
    // Before `ready`: what the vault restores is not shown (D1020), and the request goes as soon as the vault's port
    // is connected, not after `ready`, so a vault still starting marks the sign-out itself (D1019).
    if (!this.#conn.isReady) this.#signedOutBeforeReady = true;
    await this.#conn.requestConnected('hana_logout');
    // The vault signed out: the mark has done its work (a later sign-out's own mark is left).
    this.#signOutMark.clearIf(mark);
    // The vault signed out before it answered (its accountsChanged came first). An answer can take a while when the
    // device couldn't delete the saved sign-in (up to the revoke's limit): a sign-in that finished meanwhile is newer
    // than this logout and is kept.
    if (this.#signIns !== signIns) return;
    this.#setIdentity(null);
    this.#setAddresses(null);
    this.#expiresAtMs = null;
    this.#setSupportId(null);
    if (this.#status !== 'logging_in') this.#setStatus('logged_out');
  }

  /**
   * The wallet's sign-in methods: its own (`root: true`) and the ones linked to it, each
   * `active` or `pending` until `effectiveAtMs`. No identifiers or addresses. Rejects 4100 when logged out.
   * `passkeyRemoval`: for a wallet made with a passkey, its removal while one waits or once it is in force, else null.
   */
  account(): Promise<HanaAccount> {
    return this.#request('hana_account').then((r) => ({ methods: r.methods, passkeyRemoval: r.passkeyRemoval ?? null }));
  }

  /**
   * Adds a sign-in method to the wallet (`'google'` or `'email'`). Call it synchronously in a
   * click handler, like login(): the Hana popup signs in the new method, then the wallet's own, and the link waits
   * `change_delay_ms` (24 h on mainnet) before it opens the wallet; it resolves with `{provider, status: 'pending',
   * effectiveAtMs}`. Rejects with `link_refused` (`data.reason`) when the methods can't be linked.
   */
  linkAccount(options: { method: TokenLoginMethod }): Promise<LinkChange> {
    if (this.#destroyed) return Promise.reject(hanaError(ErrorCode.disconnected));
    const method = typeof options === 'object' && options !== null ? (options as { method?: unknown }).method : undefined;
    if (method !== 'google' && method !== 'email') return Promise.reject(hanaError(RpcCode.invalidParams, "method must be 'google' or 'email'"));
    if (this.#status !== 'logged_in') return Promise.reject(hanaError(ErrorCode.unauthorized));
    const popup = openLoginPopup(this.#win, this.authOrigin, this.#conn.frameName);
    return this.#request('hana_linkAccount', { method, ...(popup ? {} : { popupBlocked: true }) }).catch((e: unknown) => {
      try {
        popup?.close();
      } catch {
        // A COOP-severed handle: nothing to do.
      }
      throw e;
    });
  }

  /**
   * Asks the user to share their email with this app, on Hana's sheet (the app's name and the exact address,
   * "Share email" / "Not now"); when it is already shared, the sheet offers "Stop sharing". Call it synchronously in a
   * click handler, like login(): the sheet opens in a Hana popup (the vault's launcher when the browser blocks it or the
   * call isn't in a click). Resolves
   * `'granted'`, `'declined'` (Not now, or stopped) or `'dismissed'` (the window was closed: nothing changed). Rejects
   * with `email_sharing_unavailable` (`data.reason`: `off` when the app's `identity_email` setting is off, `no_address`
   * when Hana has no address for this session, `unavailable`) or 4100 when logged out. Once granted, identity tokens
   * carry `email` and `email_verified: true`.
   */
  requestEmailSharing(): Promise<'granted' | 'declined' | 'dismissed'> {
    if (this.#destroyed) return Promise.reject(hanaError(ErrorCode.disconnected));
    if (this.#status !== 'logged_in') return Promise.reject(hanaError(ErrorCode.unauthorized));
    let popup: Window | null = null;
    // Only in the user's click, as the sign-in and approval windows: otherwise the vault's launcher asks for the click.
    if (hasUserActivation(this.#win)) {
      try {
        popup = this.#win.open(`${this.authOrigin}/share-email?from=partner&v=${encodeURIComponent(this.#conn.frameName)}`, `hana-share-${randomHex(16)}`, APPROVE_POPUP_FEATURES) ?? null;
      } catch {
        popup = null;
      }
    }
    return this.#request('hana_requestEmailSharing', popup ? undefined : { popupBlocked: true }).then(
      (r) => r.state,
      (e: unknown) => {
        try {
          popup?.close();
        } catch {
          // A COOP-severed handle: nothing to do.
        }
        throw e;
      },
    );
  }

  /**
   * Starts a key export: the vault shows its launcher, and the key is shown only in a Hana window. `near` needs a vault
   * that reported a NEAR account, `solana` one that reported a Solana address, `sui` one that reported a Sui address
   * (4100 otherwise: an older vault would drop the request).
   */
  exportKey(chain: 'stellar' | 'evm' | 'near' | 'solana' | 'sui'): Promise<null> {
    if (chain === 'near' && !this.#addresses?.near) return Promise.reject(hanaError(ErrorCode.unauthorized, 'Not logged in, or this Journear Passport vault has no NEAR account yet'));
    if (chain === 'solana' && !this.#addresses?.solana) return Promise.reject(hanaError(ErrorCode.unauthorized, 'Not logged in, or Solana isn’t on in this Journear Passport environment'));
    if (chain === 'sui' && !this.#addresses?.sui) return Promise.reject(hanaError(ErrorCode.unauthorized, 'Not logged in, or Sui isn’t on in this Journear Passport environment'));
    return this.#request('hana_export', { chain });
  }

  /** Revokes this user's shares on other devices; allowed within 5 min of a fresh login. */
  revokeOtherDevices(): Promise<{ revoked: number }> {
    return this.#request('hana_revokeOtherDevices');
  }

  /** Raw signing: 4100 unless the app enables it, and always behind an approval with the raw warning. */
  signRaw(params: SignRawParams): Promise<{ signature: Uint8Array }> {
    return this.#request('hana_signRaw', params);
  }

  /** Asks the user to accept the app's auto-approve policy (consent screen in a Hana popup); 4100 without a policy. */
  requestAutoApprove(): Promise<{ granted: boolean; policyId?: string; expiresAtMs?: number }> {
    return this.#request('hana_requestAutoApprove');
  }

  autoApproveStatus(): Promise<AutoApproveStatus | null> {
    return this.#request('hana_autoApproveStatus');
  }

  revokeAutoApprove(): Promise<null> {
    return this.#request('hana_revokeAutoApprove');
  }

  /**
   * The partner identity token: an ES256 JWT for this app that the partner's
   * backend verifies against Hana's JWKS. Resolves null while logged out (never rejects for that). Silent: no popup, no
   * user activation needed, and it doesn't count as activity. The vault caches the token across this session's tabs
   * and mints a new one when less than 5 min remain or the cached one is older than `maxAgeMs`. Rejects with
   * `identity_unavailable` (retryable), `session_ended` (the session is over; `sessionExpired` fires too) or
   * `rate_limited`.
   */
  async getIdentityToken(opts: IdentityTokenOptions = {}): Promise<string | null> {
    if (this.#destroyed) throw hanaError(ErrorCode.disconnected);
    if (typeof opts !== 'object' || opts === null) throw new TypeError('getIdentityToken takes an options object');
    let maxAgeMs: number | undefined;
    if (opts.maxAgeMs !== undefined) {
      if (typeof opts.maxAgeMs !== 'number' || !Number.isFinite(opts.maxAgeMs) || opts.maxAgeMs <= 0) {
        throw hanaError(RpcCode.invalidParams, 'maxAgeMs must be a positive number of milliseconds');
      }
      maxAgeMs = Math.min(IDENTITY_MAX_MAX_AGE_MS, Math.max(IDENTITY_MIN_MAX_AGE_MS, Math.ceil(opts.maxAgeMs)));
    }
    const r = await this.#request('hana_identityToken', maxAgeMs === undefined ? undefined : { maxAgeMs });
    this.#setIdentity(r.identityToken === null || r.expiresAtMs === null ? null : { token: r.identityToken, expiresAtMs: r.expiresAtMs });
    return r.identityToken;
  }

  /**
   * The name the user set in Hana Home and shared with this app: `{givenName, familyName}`, each null when not set or
   * not shared, read from the identity token's `given_name` and `family_name` claims (getIdentityToken, with the same
   * `maxAgeMs`). Resolves null while logged out. Rejects exactly as getIdentityToken does.
   *
   * For display only: the page reads the token without checking its signature. Anything your backend trusts must come
   * from the token itself, verified there against Hana's JWKS.
   *
   * When the user changes or stops sharing their name in Hana Home, this app sees it with its next identity token. The
   * vault reuses a token until less than 5 min of its lifetime (at most 1 h) remain, so that is up to about 55 min;
   * `getProfile({ maxAgeMs })` asks for a token minted at most that long ago (at least 30 s), so for a fresher name.
   * Parts that aren't a name Hana would sign (too long, control or invisible characters) read as null.
   */
  async getProfile(opts: IdentityTokenOptions = {}): Promise<HanaProfile | null> {
    return profileFromIdentityToken(await this.getIdentityToken(opts));
  }

  /**
   * Turns the wallet off on this page, for good: removes the vault iframe; pending and later calls reject with 4900;
   * `hana.ethereum` emits `accountsChanged []` and `disconnect` (4900), then rejects every request with 4900 and lets
   * go of this client (it refuses from before the first of those events); the page's EIP-6963 entry
   * (`hana.eip6963.provider`) moves to the next newest live client of the environment, or, with none, rejects with 4900
   * and stops answering `eip6963:requestProvider` until a new client is created; `destroyed` fires; every listener
   * is dropped. It doesn't log out: a new client on the page finds the session as a reload would. Idempotent.
   */
  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#attempt?.abort(hanaError(ErrorCode.disconnected));
    this.#attempt = null;
    this.#attemptPromise = null;
    this.#syncLoading();
    if (this.#sayTimer !== null) this.#timers.clearTimeout(this.#sayTimer);
    this.#sayTimer = null;
    this.#announcer?.remove();
    this.#announcer = null;
    this.#endUnconfirmed('discard');
    // This client leaves the page's entry first: it moves at once to the next newest live client, else it stays for this
    // one's last events (so wagmi hears the wallet go). hana.ethereum refuses everything before it says them.
    this.#eip6963?.release();
    this.ethereum.retire();
    this.#eip6963?.stop();
    this.#conn.destroy();
    this.emit('destroyed');
    this.removeAllListeners();
  }

  #request<M extends PortMethod>(method: M, params?: PortParamsMap[M]): Promise<PortResultMap[M]> {
    if (this.#destroyed) return Promise.reject(hanaError(ErrorCode.disconnected));
    if (!isApprovalPopupMethod(method)) return this.#conn.request(method, params);
    // Quiet sign-in (D1009): while a sign-in is loading the wallet the call waits for it. Its approval window opens in
    // this click all the same; the request itself is sent, unchanged, only once the wallet is there.
    const wait = this.#walletWait();
    if (wait !== null) {
      return wait.then((hold) => {
        // A request that fails lets go of the waiting window, as the EVM, NEAR and sponsored calls do: one no request
        // claimed then closes at once instead of saying "Almost ready…" until its own time runs out. (A window the
        // request did claim is the vault's to close; letting go of it does nothing.)
        const sent = this.#destroyed ? Promise.reject(hanaError(ErrorCode.disconnected)) : this.#sendApproval(method, params);
        sent.catch(() => hold.cancel());
        return sent;
      });
    }
    return this.#sendApproval(method, params);
  }

  #sendApproval<M extends PortMethod>(method: M, params?: PortParamsMap[M]): Promise<PortResultMap[M]> {
    // Synchronously, before the first await: a call from a click opens the approval popup in that click (D99).
    this.prepareApproval();
    const popupOpened = this.#windows.claim();
    return this.#conn.request(method, params, popupOpened ? { popupOpened } : undefined);
  }

  /**
   * A pk_test_ login's timings with this page's stages added (timings.ts): `open` (window.open), `wait` (until the
   * vault's handshake was done and hana_login sent) and `port` (the hana_login round trip minus the vault's own time).
   */
  #withClientTimings(r: LoginResult, calledAt: number, openedAt: number, attempt: LoginAttempt): LoginResult {
    if (!this.#testApp) {
      // pk_live_ apps never get timings (the vault sends none; this holds even if one did).
      const { timings: _drop, ...rest } = r;
      return rest;
    }
    if (!r.timings) return r;
    const rtt = attempt.repliedAt - attempt.sentAt;
    const vault = r.timings.vault ?? rtt;
    return {
      ...r,
      timings: { ...r.timings, open: Math.max(0, openedAt - calledAt), wait: Math.max(0, attempt.sentAt - openedAt), port: Math.max(0, rtt - vault) },
    };
  }

  /**
   * A pk_test_ app's `ready` timings with this page's stages added (timings.ts): `mount` (createHana → the iframe in the
   * document), `retry` (only after a retry: the first iframe → the one that answered), `frameStart` (its load as seen
   * here, minus the vault's own load stages) and `port` (iframe load → `ready` minus the vault's own time after the
   * hello).
   */
  #handshakeTimings(s: ReadyStatus): Record<string, number> | null {
    const marks = this.#conn.handshakeMarks;
    if (!this.#testApp || !s.timings || !marks) return null;
    const vaultLoad = VAULT_LOAD_STAGES.reduce((sum, k) => sum + (s.timings?.[k] ?? 0), 0);
    const roundTrip = marks.readyAt - marks.loadAt;
    return {
      ...s.timings,
      mount: Math.max(0, marks.firstAppendedAt - this.#createdAt),
      ...(marks.appendedAt > marks.firstAppendedAt ? { retry: marks.appendedAt - marks.firstAppendedAt } : {}),
      frameStart: Math.max(0, marks.loadAt - marks.appendedAt - vaultLoad),
      port: Math.max(0, roundTrip - (s.timings.vault ?? roundTrip)),
    };
  }

  #onReady(s: ReadyStatus): void {
    this.#mainnetDemoKnown = true;
    this.#readyTimings = this.#handshakeTimings(s);
    this.#persistence = s.persistence;
    this.#warning = s.warning ?? null;
    this.#sponsoredChains = Object.freeze([...(s.sponsoredChains ?? [])]);
    // D1020: a sign-out asked for before `ready` is already on its way: the sign-in restored here is about to end.
    if (s.status === 'logged_in' && s.addresses && !this.#signedOutBeforeReady) {
      this.#expiresAtMs = s.expiresAtMs ?? null;
      this.#setSupportId(s.supportId ?? null);
      this.#setAddresses(s.addresses);
    }
    if (this.#status === 'unlocking') this.#setStatus(this.#addresses ? 'logged_in' : 'logged_out');
    this.ethereum.connected();
    // The page's own layer: ask on this port. An older vault answers 4200 and never sends the events.
    if (this.#unconfirmedAsked) this.#conn.request('hana_unconfirmedAddresses', { mode: 'read-only' }).catch(() => undefined);
  }

  #applyLogin(r: LoginResult): void {
    this.#signIns += 1;
    // D1020: a sign-in the user just finished is newer than any sign-out mark, whoever left it.
    this.#signOutMark.clear();
    this.#lastLogin = r;
    this.#persistence = r.persistence;
    this.#warning = r.warning ?? this.#warning;
    this.#expiresAtMs = r.expiresAtMs;
    this.#setSupportId(r.supportId ?? null);
    this.#error = null;
    this.#setAddresses(r.addresses);
    this.#releaseConfirmed();
    this.#setStatus('logged_in');
  }

  /**
   * After the vault switched to another session on its own (a login in another tab of this app): the Support ID is
   * read again with hana_status, and kept only if the vault still reports the same addresses.
   */
  #refreshSupportId(addresses: HanaAddresses): void {
    this.#conn.request('hana_status').then(
      (st) => {
        const now = this.#addresses;
        if (st.status === 'logged_in' && now && st.addresses?.stellar === now.stellar && st.addresses.evm === now.evm && now.stellar === addresses.stellar) this.#setSupportId(st.supportId ?? null);
      },
      () => {},
    );
  }

  #onEvent(e: PortEvent): void {
    // `disconnectReason` names the next event only, which the vault sends at once: anything else in between drops it.
    const reason = this.#disconnectReason;
    this.#disconnectReason = null;
    switch (e.event) {
      case 'connected':
      case 'ready':
        return; // handled through conn.ready
      case 'accountsChanged': {
        const prev = this.#addresses;
        const next = e.data.addresses;
        const changed = prev?.stellar !== next?.stellar || prev?.evm !== next?.evm || prev?.near !== next?.near || prev?.solana !== next?.solana || prev?.sui !== next?.sui;
        // D1020: a sign-in the vault reports on its own (one it started) is newer than a mark an earlier page left,
        // but only when its addresses are new to this client (none before, or others): the session this client
        // already shows, reported again, is the one another tab's unfinished sign-out is about. While this client's
        // own sign-out is in flight its mark stays (its answer removes it).
        if (next !== null && changed && this.#loggingOut === null) this.#signOutMark.clear();
        // Another session's addresses: its Support ID isn't known until hana_status says (a login's own result sets
        // it right after this event, which the refresh then confirms).
        if (changed) this.#setSupportId(null);
        this.#setAddresses(next);
        // A held `confirmed` ends here even when the addresses didn't change (a sign-in back into the wallet the page
        // already has, e.g. one the vault started itself: "Continue signing in", with no login() answer to wait for).
        this.#settleHeld();
        if (next === null) this.#expiresAtMs = null;
        else if (changed) this.#refreshSupportId(next);
        if (this.#status === 'logged_in' || this.#status === 'logged_out') this.#setStatus(e.data.addresses ? 'logged_in' : 'logged_out');
        return;
      }
      case 'disconnectReason':
        this.#disconnectReason = e.data.reason;
        return;
      case 'disconnect':
        this.#loggedOut();
        this.emit('disconnect', reason === null ? { code: e.data.code } : { code: e.data.code, reason });
        return;
      case 'sessionExpired':
        this.#loggedOut();
        this.emit('sessionExpired');
        return;
      case 'loginProgress':
        if (e.data.stage === 'popup_connected') this.#attempt?.connected();
        // D1009: from the first `chain` the attempt is loading, whatever stage follows (a repeat login() joins it).
        if (e.data.stage === 'chain') {
          this.#attempt?.sawChain();
          this.#syncLoading();
        }
        // The vault's `accountsChanged` follows `done` at once; should it never come, a held `confirmed` still ends.
        if (e.data.stage === 'done' && this.#confirmHeld && this.#confirmBackstop === null) {
          this.#confirmBackstop = this.#timers.setTimeout(() => {
            this.#confirmBackstop = null;
            this.#settleHeld();
          }, EARLY_CONFIRM_BACKSTOP_MS);
        }
        this.emit('loginProgress', e.data);
        return;
      case 'launcherKind':
        this.#launcherClickable = e.data.clickable;
        return;
      case 'ui': {
        const visible = e.data.launcher === 'show';
        // Journear's card speaks for itself (its frame has a live region): the SDK's status element goes quiet.
        this.#launcherVisible = visible;
        if (visible && this.#announcer) this.#announcer.textContent = '';
        this.emit('launcher', { visible, label: e.data.label, clickable: visible && this.#launcherClickable });
        // The next show is a button unless the vault says otherwise first.
        this.#launcherClickable = true;
        return;
      }
      case 'approvalWaiting':
        this.#windows.waitingAcked();
        return;
      case 'approvalWindow':
        this.#windows.vaultWindowOpen = e.data.open;
        return;
      case 'autoApproved':
        this.emit('autoApproved', e.data);
        return;
      case 'persistenceChanged':
        if (this.#persistence === e.data.persistence) return;
        this.#persistence = e.data.persistence;
        this.emit('persistenceChanged', e.data.persistence);
        return;
      case 'identityTokenChanged':
        this.#setIdentity(e.data.identityToken === null || e.data.expiresAtMs === null ? null : { token: e.data.identityToken, expiresAtMs: e.data.expiresAtMs });
        return;
      case 'linkChanged':
        this.emit('linkChanged', e.data);
        return;
      case 'emailSharingChanged':
        this.emit('emailSharingChanged', e.data.state);
        return;
      case 'unconfirmedAddresses': {
        // Only for a page that asked; never into the address state.
        if (!this.#unconfirmedAsked || this.#destroyed) return;
        const addresses = unconfirmedAddresses(e.data.addresses);
        if (!addresses) return;
        this.#endUnconfirmed('discard');
        const ev: UnconfirmedAddressesEvent = Object.freeze({ attempt: e.data.attempt, addresses });
        this.#unconfirmed = ev;
        this.emit('unconfirmedAddresses', ev);
        return;
      }
      case 'unconfirmedAddressesEnd':
        if (this.#unconfirmed === null || this.#unconfirmed.attempt !== e.data.attempt || this.#confirmHeld) return;
        // `confirmed` waits for the sign-in's own addresses (the login's result or its `accountsChanged`): the
        // unconfirmed ones stay until then, so `addresses` is set when the End fires.
        if (e.data.outcome === 'confirmed') this.#confirmHeld = true;
        else this.#endUnconfirmed('discard');
        return;
      case 'mainnetDemoPrices':
        if (!this.#testApp) return;
        this.#mainnetDemoPrices = demoPricesForPage(e.data);
        if (this.#mainnetDemo) this.#setMainnetDemo({ ...this.#mainnetDemo, prices: this.#mainnetDemoPrices });
        return;
      case 'mainnetDemo': {
        // Only a test app's vault may say so (a live app's mainnets need no exception).
        if (!this.#testApp) return;
        const d = e.data;
        if (d === null) this.#mainnetDemoPrices = null;
        this.#setMainnetDemo(d === null ? null : { ...d, evmChains: [...d.evmChains], txCapUsd: (Number(BigInt(d.txCapUsdMicros) / 10_000n) / 100).toFixed(2), prices: this.#mainnetDemoPrices });
        return;
      }
    }
  }

  #setMainnetDemo(next: MainnetDemo | null): void {
    if (JSON.stringify(next) === JSON.stringify(this.#mainnetDemo)) return;
    this.#mainnetDemo = next;
    this.emit('mainnetDemoChanged', next);
  }

  /**
   * Records the current identity token and emits identityTokenChanged when it is a different one, then profileChanged
   * when its name differs from the last token's (both getters are updated before either event).
   */
  #setIdentity(next: { token: string; expiresAtMs: number } | null): void {
    if ((this.#identity?.token ?? null) === (next?.token ?? null)) return;
    this.#identity = next;
    const profile = profileFromIdentityToken(next?.token ?? null);
    const profileChanged = !sameProfile(this.#profile, profile);
    if (profileChanged) this.#profile = profile;
    this.emit('identityTokenChanged', next?.token ?? null);
    // Unless a listener above already moved the token on (that change emitted its own events).
    if (profileChanged && this.#identity === next) this.emit('profileChanged', profile);
  }

  #loggedOut(): void {
    this.#setIdentity(null);
    this.#setAddresses(null);
    this.#expiresAtMs = null;
    this.#setSupportId(null);
    if (this.#status === 'logged_in') this.#setStatus('logged_out');
  }

  #onDisconnect(launcherWasVisible: boolean): void {
    this.#vaultDown = true;
    // The connection itself died: its disconnect below never has a reason. Clearing a reason the vault sent for a
    // disconnect that never came is defence in depth only: nothing reads it once the vault is down.
    this.#disconnectReason = null;
    // The connection hid the frame; tell a partner that mirrors the launcher (PART-1).
    this.#launcherVisible = false;
    if (launcherWasVisible && !this.#destroyed) this.emit('launcher', { visible: false, label: '', clickable: false });
    this.#attempt?.abort(hanaError(ErrorCode.disconnected));
    this.#attempt = null;
    this.#attemptPromise = null;
    // The vault is gone mid-load, and its card with it: the status says so (never after destroy(): the page's own act).
    this.#syncLoading(this.#destroyed ? null : 'failed');
    this.#endUnconfirmed('discard');
    this.#setIdentity(null);
    this.#setAddresses(null);
    this.#expiresAtMs = null;
    this.#setSupportId(null);
    if (!this.#destroyed) {
      this.#error = hanaError(ErrorCode.disconnected);
      this.#setStatus('error');
      this.emit('disconnect', { code: ErrorCode.disconnected });
      this.ethereum.disconnected();
    }
  }

  /** The vault's addresses (PortAddresses): `suiPublicKey` is kept apart, for `hana.sui.publicKey`, never in `addresses`. */
  #setAddresses(next: (HanaAddresses & { suiPublicKey?: string }) | null): void {
    const prev = this.#addresses;
    // The key is the address's (core checks it hashes to it), so it is news only beside a new address: no event of its own.
    this.#suiPublicKey = next?.sui !== undefined ? (next.suiPublicKey ?? null) : null;
    if (prev?.stellar === next?.stellar && prev?.evm === next?.evm && prev?.near === next?.near && prev?.solana === next?.solana && prev?.sui === next?.sui) return;
    if (next !== null) this.#signIns += 1;
    this.#addresses = next === null ? null : { stellar: next.stellar, evm: next.evm, ...(next.near !== undefined ? { near: next.near } : {}), ...(next.solana !== undefined ? { solana: next.solana } : {}), ...(next.sui !== undefined ? { sui: next.sui } : {}) };
    this.emit('accountsChanged', this.#addresses === null ? null : { ...this.#addresses });
    this.ethereum.accountsChanged(next?.evm ?? null);
    this.#releaseConfirmed();
  }

  /**
   * A held `confirmed` goes out once `addresses` is set: `confirmed` only when every unconfirmed address is exactly the
   * signed-in one for its chain, else `discard`. Nothing while `addresses` is null.
   */
  #releaseConfirmed(): void {
    const open = this.#unconfirmed;
    const now = this.#addresses;
    if (!this.#confirmHeld || open === null || now === null) return;
    const same = Object.values(open.addresses).every((a) => a !== undefined && now[a.chain] === a.readOnlyAddress);
    this.#endUnconfirmed(same ? 'confirmed' : 'discard');
  }

  /** A held `confirmed` ends now, whatever happens: released against `addresses`, else `discard`. */
  #settleHeld(): void {
    this.#releaseConfirmed();
    if (this.#confirmHeld) this.#endUnconfirmed('discard');
  }

  /** Ends the open sign-in's unconfirmed addresses (if any): cleared first, then `unconfirmedAddressesEnd`, once. */
  #endUnconfirmed(outcome: 'confirmed' | 'discard'): void {
    if (this.#confirmBackstop !== null) {
      this.#timers.clearTimeout(this.#confirmBackstop);
      this.#confirmBackstop = null;
    }
    const open = this.#unconfirmed;
    if (open === null) return;
    this.#unconfirmed = null;
    this.#confirmHeld = false;
    this.emit('unconfirmedAddressesEnd', Object.freeze({ attempt: open.attempt, outcome }));
  }

  #setSupportId(next: string | null): void {
    if (this.#supportId === next) return;
    this.#supportId = next;
    this.emit('supportIdChanged', next);
  }

  #setStatus(s: HanaStatus): void {
    if (this.#status === s) return;
    // "Signed in." is untrue the moment the session goes (sign-out, expiry, the vault down).
    if (this.#status === 'logged_in' && this.#announcer?.textContent === ANNOUNCE_TEXT.signedIn) this.#say('');
    this.#status = s;
    this.emit('statusChanged', s);
  }
}

/** Logs each partner-page issue once per page (console.warn), so integrators see unsupported setups early. */
const warned = new Set<string>();
export function warnPartnerIssues(win: Window): void {
  for (const issue of partnerPageIssues(win)) {
    if (warned.has(issue.code)) continue;
    warned.add(issue.code);
    console.warn(`[Journear Passport] ${issue.message}`);
  }
}
