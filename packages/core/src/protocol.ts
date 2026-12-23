// Cross-window protocol (docs/batch-b-spec.md "Protocol", "Login", "Approval flow", "Key export", "Unlock"): the
// message schemas and their validators, shared by the partner client, the vault, the auth pages and the tests.
//
// Every message is a plain object sent by structured clone; bytes travel as Uint8Array. Every receiver checks
// `v === 1`, an allow-list of `t`, `method` or `event` values, the exact field set and types, and a size cap
// (192 KiB for sign requests and approval requests, 8 KiB for everything else). The parse* functions return null for
// anything else, and the receiver drops it without a reply.
//
// SECURITY: no schema here has a field for key bytes, S, PRK, a CKD response, a Google token or a session secret. The
// one session secret that crosses postMessage is `relayKey` (hana:auth-params, vault → login popup on authOrigin).
import { checksumEvmAddress, isEvmAddress, isNearAccountId, isNearImplicitAccountId, isSolanaAddress, isStellarAddress, isSuiAddress, parseEvmAddress, suiAddress } from './addresses.ts';
import { base58 } from '@scure/base';
import { APPROVAL_KINDS, type ApprovalContext, type ApprovalKind, type NearNetwork, type SolanaNetwork, type SuiNetwork, approvalKindChain, isNearNetwork, isSolanaNetwork, isSuiNetwork, validateApprovalSubject } from './approval.ts';
import { base64Decode, base64Encode, from0xHex, toHex, utf8, utf8Length } from './bytes.ts';
import { NEP413_MAX_FIELD_BYTES, encodeNep413Message } from './near/codec.ts';
import { SOLANA_MAX_TRANSACTION_BYTES, decodeSolanaTransaction } from './solana/codec.ts';
import { SUI_MAX_TRANSACTION_BYTES } from './sui/codec.ts';
import { isDisplaySafeLine } from './display-safe.ts';
import { type UnconfirmedPortAddresses, isEarlyAttempt, isUnconfirmedPortAddresses } from './early-addresses.ts';
import { IDENTITY_MAX_MAX_AGE_MS, IDENTITY_MIN_MAX_AGE_MS } from './identity.ts';
import { isLogoUrl } from './logo.ts';
import { isSupportId } from './support-id.ts';
import { KEY_INDEX_LIMIT, MAX_USES_LIMIT, RELAY_ID_PATTERN, SALT_MAX_BYTES, SALT_MIN_BYTES, SHARE_ID_BYTES } from './layouts.ts';
import { type FollowProve, isFollowProve } from './relay.ts';
import { type EvmTxRequest, evmTxSigningPayload, parseEvmTxRequest } from './signers/evm.ts';
import { isTimings } from './timings.ts';
import { MAINNET_DEMO_SDK_EVM_CHAINS, MAINNET_DEMO_STELLAR_PASSPHRASE } from './demo-config.ts';
import { type MainnetDemoPricesEvent, parseMainnetDemoPricesEvent } from './mainnet-demo-prices.ts';

export const PROTOCOL_VERSION = 1;
/** Cap for sign requests (port). */
export const SIGN_MESSAGE_MAX_BYTES = 192 * 1024;
/** Cap for every other message. */
export const MESSAGE_MAX_BYTES = 8 * 1024;
/**
 * Cap for what a sign request turns into: the approval and consent requests (window) and sign-method replies (port).
 * Each carries content up to SIGN_MESSAGE_MAX_BYTES (the request's bytes, or the signed envelope: the input plus a
 * signature) plus fields of its own (app name, origin, address, ids), which MESSAGE_MAX_BYTES of headroom covers, so
 * every sign request the port accepts yields an approval request the popup accepts and a reply the SDK accepts.
 */
export const APPROVAL_MESSAGE_MAX_BYTES = SIGN_MESSAGE_MAX_BYTES + MESSAGE_MAX_BYTES;
/**
 * The most partner label text one hana:approve-request carries: the documents the vault checked for the app's
 * chain, at most 32 KiB together (the API's per-app limit; the vault sends none above it).
 */
export const APPROVAL_LABELS_MAX_BYTES = 32 * 1024;
/** At most this many label documents in one hana:approve-request (the API's entries per org). */
export const APPROVAL_LABELS_MAX = 16;
/**
 * Cap for hana:approve-request: APPROVAL_MESSAGE_MAX_BYTES plus room for its partner labels (and the field's own key
 * and list), so a request the popup takes without labels is still one it takes with them.
 */
export const APPROVE_REQUEST_MAX_BYTES = APPROVAL_MESSAGE_MAX_BYTES + APPROVAL_LABELS_MAX_BYTES + 1024;
const MAX_DEPTH = 24;
/**
 * The other apps that use the same wallet as the app a window is for (the apps of its scope): how many there are, and
 * the names of the first OTHER_APPS_NAMES_MAX, as the vault read them from Journear's own `GET /v1/app` and cut them
 * for display (an unsafe name already replaced by Journear's words). Present in a window message only when there is at
 * least one, so an app alone on its scope sends exactly the message older pages take. Never sent to the partner page.
 */
export interface OtherApps {
  count: number;
  names: string[];
}
/**
 * Where the page that uses the wallet (the vault's parent, `parentOrigin`) sits, as the vault checked it itself, never
 * as a page or the SDK said: absent when the parent is the top-level page. `{ top }`: the parent is framed, and the
 * browser's `location.ancestorOrigins` names the top-level page (every ancestor is one of the app's web addresses: the
 * vault refuses any other). `{ top: null }`: the parent is framed but the browser doesn't say by whom. The windows show
 * it only as a secondary fact under the page asking, never in its place: an app listing a site proves nothing about
 * who runs it. Never sent to the partner page.
 */
export type FrameSite = { top: string } | { top: null };

export function isFrameSite(v: unknown, parentOrigin: unknown): v is FrameSite {
  if (!isPlainObject(v) || !exactKeys(v, ['top'])) return false;
  return v.top === null || (isOrigin(v.top) && v.top !== parentOrigin);
}

/** How many other apps a window names at most; the rest are counted ("and 3 more"). */
export const OTHER_APPS_NAMES_MAX = 5;
/** The largest count a window takes (a scope holds far fewer apps; the bound only keeps the message honest). */
export const OTHER_APPS_COUNT_MAX = 10_000;
/** A name as the vault cuts it for display (60 characters and "…", each at most two UTF-16 units), with room. */
export const OTHER_APP_NAME_MAX = 128;

// ---- errors ----

/** Numeric codes (EIP-1193 style). */
export const ErrorCode = {
  /**
   * User rejected (approval Reject, popup closed, approval timeout). From REJECT_REASON_SDK_MIN on, `data.reason` says
   * which, when it is known (USER_REJECTED_REASONS); absent means unknown, never a Reject.
   */
  userRejected: 4001,
  /** Not logged in, address mismatch, or method not allowed for this app (for example raw signing off). */
  unauthorized: 4100,
  unsupportedMethod: 4200,
  /** Vault disconnected (logout, session expired). */
  disconnected: 4900,
  /** EVM chain not configured. */
  chainNotConfigured: 4902,
} as const;

/**
 * Why a request ended 4001 (`data.reason`), when that is known:
 * - `rejected`: the user pressed Reject in the approval window;
 * - `window_closed`: the window closed or went away with the request on show, without an answer;
 * - `timed_out`: the request reached its 5 minutes without an answer (whatever came after them).
 * A 4001 without one (an older vault or SDK, or a cause none of these names) is unknown: never read it as a Reject.
 */
export const USER_REJECTED_REASONS = ['rejected', 'window_closed', 'timed_out'] as const;
export type UserRejectedReason = (typeof USER_REJECTED_REASONS)[number];
export const isUserRejectedReason = (v: unknown): v is UserRejectedReason => (USER_REJECTED_REASONS as readonly unknown[]).includes(v);

/**
 * The first SDK version that takes `data.reason` on a 4001 (USER_REJECTED_REASONS). The vault adds it only for an SDK
 * whose `hana:hello` names this version or later: an older SDK gets exactly the 4001 it was built against.
 */
export const REJECT_REASON_SDK_MIN = '0.9.0';

/** String codes. */
export const STRING_ERROR_CODES = [
  'vault_unavailable',
  'popup_blocked',
  'coop_blocks_popup',
  'storage_unavailable',
  'login_timeout',
  'login_cancelled',
  'google_error',
  'no_google_client',
  'token_invalid',
  'token_has_pii',
  'config_mismatch',
  'ckd_failed',
  'derive_failed',
  'pairing_failed',
  'address_mismatch',
  'session_consumed',
  'rate_limited',
  'app_suspended',
  'origin_not_allowed',
  'api_unavailable',
  'busy',
  /** hana_identityToken: the API or its signer is unavailable (retryable). */
  'identity_unavailable',
  /** hana_identityToken: the Hana session ended (the vault also fires sessionExpired) or ends within 30 s. */
  'session_ended',
  /**
   * hana_login: the `method` asked for is not one the app offers here (its `login_methods`, its scope's clients, or an
   * env without an email issuer). Email login, build plan batch 8a.
   */
  'login_method_unavailable',
  /** hana_login (email): the user gave up after a wrong code (the popup handles wrong codes itself). */
  'code_invalid',
  /** hana_login (email): the user gave up after the code expired, was used or ran out of attempts. */
  'challenge_expired',
  /** hana_login: this sign-in method is a pending member of an account (the API's `409 link_pending`). */
  'link_pending',
  /**
   * hana_login, hana_linkAccount: the sign-in methods can't be linked (`data.reason`: `already_linked`,
   * `has_wallet`, `account_full`, `provider_taken`, `unlinked`, `both_wallets`, `link_mismatch`, `links_unavailable`,
   * `same_identity`).
   */
  'link_refused',
  /**
   * hana_requestEmailSharing: Hana can't ask now (`data.reason`: `off`, the app's `identity_email` setting;
   * `no_address`, the session has no address Hana can read, e.g. the issuer was unreachable at login; `unavailable`,
   * the API or its keys).
   */
  'email_sharing_unavailable',
  /**
   * hana_login (instant sign-in, D982 decision 15): an address sent to the partner's page early differed from the one
   * the key derived; the sign-in was stopped and its session revoked. No money was moved; the user signs in again.
   */
  'wallet_check_failed',
] as const;

export type StringErrorCode = (typeof STRING_ERROR_CODES)[number];
export type HanaErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode] | StringErrorCode;

export interface ProtocolError {
  code: HanaErrorCode;
  message: string;
  data?: unknown;
}

const NUMERIC_CODES: ReadonlySet<unknown> = new Set(Object.values(ErrorCode));
export const isHanaErrorCode = (v: unknown): v is HanaErrorCode => NUMERIC_CODES.has(v) || (STRING_ERROR_CODES as readonly unknown[]).includes(v);

// ---- size and shape helpers ----

/** UTF-8 size of a string, or Infinity when it can't fit in `room` (checked on length first, which is cheaper). */
const stringSize = (s: string, room: number): number => (s.length > room ? Number.POSITIVE_INFINITY : utf8Length(s));

/**
 * An estimate of a structured-clone message's size in bytes (UTF-8 for strings and keys, byte length for
 * Uint8Arrays), or Infinity once it passes `limit`, nests deeper than 24 levels, or holds anything but plain objects,
 * arrays, Uint8Arrays, strings, numbers, booleans, null and undefined (no Map, Date, ArrayBuffer, Blob, prototypes
 * other than Object's, cycles or shared references).
 */
export function messageSize(value: unknown, limit: number): number {
  let total = 0;
  const seen = new Set<object>();
  const walk = (v: unknown, depth: number): boolean => {
    if (depth > MAX_DEPTH) return false;
    if (v === null || v === undefined || typeof v === 'boolean') total += 1;
    else if (typeof v === 'number') total += 8;
    else if (typeof v === 'string') total += stringSize(v, limit - total);
    else if (v instanceof Uint8Array) total += v.byteLength;
    else if (typeof v === 'object') {
      if (seen.has(v)) return false;
      seen.add(v);
      if (Array.isArray(v)) {
        for (const item of v) if (!walk(item, depth + 1)) return false;
      } else {
        if (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) return false;
        for (const [k, item] of Object.entries(v)) {
          total += stringSize(k, limit - total);
          if (!walk(item, depth + 1)) return false;
        }
      }
    } else return false;
    return total <= limit;
  };
  return walk(value, 0) ? total : Number.POSITIVE_INFINITY;
}

type Obj = Record<string, unknown>;

const isPlainObject = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** Exactly the `required` keys plus any of `optional` (an optional key that is present must not be undefined). */
function exactKeys(o: Obj, required: readonly string[], optional: readonly string[] = []): boolean {
  const allowed = new Set([...required, ...optional]);
  for (const k of Object.keys(o)) if (!allowed.has(k) || o[k] === undefined) return false;
  return required.every((k) => Object.hasOwn(o, k));
}

const isStr = (v: unknown, min: number, max: number): v is string => typeof v === 'string' && v.length >= min && v.length <= max;
const isInt = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const isBytes = (v: unknown, min: number, max: number): v is Uint8Array => v instanceof Uint8Array && v.length >= min && v.length <= max;
/** The chains of the first protocol (autoApproved events, raw signing): Stellar and EVM. */
const isChain = (v: unknown): v is 'stellar' | 'evm' => v === 'stellar' || v === 'evm';
/** Every wallet chain (approval requests, exports): Stellar, EVM, NEAR, Solana and Sui. */
export type WalletChain = 'stellar' | 'evm' | 'near' | 'solana' | 'sui';
const isWalletChain = (v: unknown): v is WalletChain => v === 'stellar' || v === 'evm' || v === 'near' || v === 'solana' || v === 'sui';
/** The most bytes of a Sodax deposit's details (`sodaxData`) a request may carry. */
export const SODAX_DATA_MAX_BYTES = 8 * 1024;
/** A Sodax deposit's details as the port takes them: `0x`, then lowercase hex. */
export type SodaxDataHex = `0x${string}`;
/**
 * `0x`, then 0 to SODAX_DATA_MAX_BYTES bytes as lowercase hex: the one spelling the port takes (no uppercase, no
 * missing prefix, no odd length), so one set of details has exactly one request.
 */
export const isSodaxDataHex = (v: unknown): v is SodaxDataHex => typeof v === 'string' && v.length <= 2 + 2 * SODAX_DATA_MAX_BYTES && /^0x(?:[0-9a-f]{2})*$/u.test(v);
const isHex = (v: unknown): v is `0x${string}` => typeof v === 'string' && /^0x(?:[0-9a-fA-F]{2})*$/u.test(v);

/** `scheme://host[:port]` exactly as URL.origin prints it. */
export function isOrigin(v: unknown): v is string {
  if (!isStr(v, 1, 512)) return false;
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === v;
  } catch {
    return false;
  }
}

export const isPublishableKey = (v: unknown): v is string => typeof v === 'string' && /^pk_(?:test|live)_[1-9A-HJ-NP-Za-km-z]{16,64}$/u.test(v);
export const isScopeId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9]{1,64}$/u.test(v);
/** An app name: 1 to 200 characters, none of them a control, bidi or invisible one (sweep AUTH-2, display-safe.ts). */
const isAppName = (v: unknown): v is string => isStr(v, 1, 200) && isDisplaySafeLine(v);
const isClientId = (v: unknown): v is string => isStr(v, 1, 256);
const isNonce = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(v);
/** An identity key as the chain's views give it: 32 bytes, lowercase hex. */
const isIdentityKeyHex = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/u.test(v);
const isRelayId = (v: unknown): v is string => typeof v === 'string' && RELAY_ID_PATTERN.test(v);

/**
 * The sign-in methods (`GET /v1/app` `loginMethods`, `apps.login_methods` of migrations 0010 and 0048), in their fixed
 * order, and the kinds a wallet's sign-ins have (`AccountMethod.provider`, `LinkChange.provider`). `passkey` is
 * accepted here before any vault or API sends it (the vault deploys first).
 */
export const LOGIN_METHODS = ['google', 'email', 'passkey'] as const;
export type LoginMethod = (typeof LOGIN_METHODS)[number];
export const isLoginMethod = (v: unknown): v is LoginMethod => v === 'google' || v === 'email' || v === 'passkey';
/**
 * The methods that sign in with a token (Google's ID token, the email issuer's): the only ones a page may link
 * (`hana_linkAccount`) and the only ones the sign-in window is given as a link task, since a passkey can never be
 * linked as a new side. A page on PASSKEY_SDK_MIN or later may ask for a passkey by name in `hana_login` (since 0.8.0),
 * and the window is then told to open on its passkey step (`hana:auth-params` `method`).
 */
export const TOKEN_LOGIN_METHODS = ['google', 'email'] as const;
export type TokenLoginMethod = (typeof TOKEN_LOGIN_METHODS)[number];
export const isTokenLoginMethod = (v: unknown): v is TokenLoginMethod => v === 'google' || v === 'email';
/** Longest `emailHint` (RFC 5321's path limit): the popup only prefills its field with it, the issuer checks it. */
export const EMAIL_HINT_MAX = 254;
/**
 * An `emailHint`: one line of 3 to 254 characters with an `@`, no space, control, bidi or invisible character. Only a
 * prefill: the issuer normalizes and checks whatever the user sends.
 */
export const isEmailHint = (v: unknown): v is string => isStr(v, 3, EMAIL_HINT_MAX) && v.includes('@') && !/\s/u.test(v) && isDisplaySafeLine(v);
/**
 * The methods offered in auth-params: distinct, in their fixed order (a passkey, when offered, last). A passkey is
 * offered beside the token methods, never alone; it may be the one the page asked for by name (`method`).
 */
const isOfferedMethods = (v: unknown): v is LoginMethod[] =>
  Array.isArray(v) &&
  v.length >= 1 &&
  v.length <= LOGIN_METHODS.length &&
  v.every(isLoginMethod) &&
  v.some(isTokenLoginMethod) &&
  v.every((m, i) => i === 0 || LOGIN_METHODS.indexOf(m) > LOGIN_METHODS.indexOf(v[i - 1] as LoginMethod));
const isMs = (v: unknown): v is number => isInt(v, 0, Number.MAX_SAFE_INTEGER);
const isAddressFor = (chain: WalletChain, v: unknown): v is string =>
  typeof v === 'string' && (chain === 'stellar' ? isStellarAddress(v) : chain === 'near' ? isNearImplicitAccountId(v) : chain === 'solana' ? isSolanaAddress(v) : chain === 'sui' ? isSuiAddress(v) : isEvmAddress(v));

// ---- port: requests ----

export const PORT_METHODS = [
  'hana_status',
  'hana_login',
  'hana_cancelLogin',
  /**
   * Quiet sign-in piece 1 (D1009): the page asked to sign in again while a sign-in runs. The vault answers whether its
   * sign-in is past the sign-in window (`loading`), and its card may say "Almost ready…". Nothing else changes.
   */
  'hana_signinNudge',
  'hana_logout',
  'hana_export',
  'hana_revokeOtherDevices',
  'stellar_getAddress',
  'stellar_signTransaction',
  'stellar_signAuthEntry',
  'stellar_signMessage',
  'eth_accounts',
  'eth_signTransaction',
  'personal_sign',
  'eth_signTypedData_v4',
  'hana_signRaw',
  'hana_requestAutoApprove',
  'hana_autoApproveStatus',
  'hana_revokeAutoApprove',
  'hana_identityToken',
  /** The wallet's sign-in methods (build plan batch 7, spec "SDK": `hana.account()`). */
  'hana_account',
  /** Add a sign-in method to the wallet (`hana.linkAccount({method})`, from a click). */
  'hana_linkAccount',
  /**
   * Show the email sharing sheet (`hana.requestEmailSharing()`, from a click: the SDK opens `/share-email` first,
   * `popupBlocked: true` when it couldn't, and the vault's launcher opens it).
   */
  'hana_requestEmailSharing',
  /** NEAR: sent only by an SDK of NEAR_SDK_MIN or later, to a vault that reported a NEAR address. */
  'near_signTransaction',
  'near_signMessage',
  'near_signDelegateAction',
  /**
   * A batch of EVM calls Journear's relayer sends for the user, the network fee paid by Journear (an EIP-7702
   * delegate). Sent only by an SDK of EVM_SPONSOR_SDK_MIN or later, for a chain the vault reported in
   * `sponsoredChains`. Always the approval popup, never auto-approved; the vault builds the approval subject from the API's prepare
   * answer and its own build manifest, never from the page.
   */
  'evm_sendSponsored',
  /**
   * Solana: sent only by an SDK of SOLANA_SDK_MIN or later, to a vault that reported a Solana address (a build with
   * the manifest's `solana` switch on). Only a plain SOL send (phase 1) or a token send in the one shape (phase 3,
   * and only in a build with the token-send check) is signed, on devnet only; every other transaction is refused.
   * A message is signed only as readable text or an off-chain message for the user's address alone
   * (solana/message.ts); everything else is refused before any window.
   */
  'solana_signTransaction',
  'solana_signMessage',
  /**
   * Sui: sent only by an SDK of SUI_SDK_MIN or later, to a vault that reported a Sui address (a build with the
   * manifest's `sui` switch on). Only a plain SUI send (phase 1) or a token send in the one shape (phase 3, and only in
   * a build with the token-send check) is signed, on testnet, or on mainnet only under the staff mainnet demo's rule;
   * every other transaction is refused.
   * A personal message (phase 2a) is signed only as readable text (sui/message.ts); everything else is refused before
   * any window.
   */
  'sui_signTransaction',
  'sui_signPersonalMessage',
  /**
   * The page asks for addresses before the wallet's key has confirmed them (`{mode: 'read-only'}`), for reading only.
   * Sent only by an SDK of 0.6.0 or later whose page set `unconfirmedAddresses: 'read-only'`, once the
   * vault is ready. The answer says whether this app may receive them at all; a vault that predates it answers 4200.
   */
  'hana_unconfirmedAddresses',
  /**
   * A message to sign (EARLY_SIGN_METHODS), handed over while the sign-in is still loading the wallet, so its approval
   * window can show the text at once. Never carries `popupOpened`. Answered `{wait: true}` at once when the vault doesn't
   * take it (the page then asks as usual once the wallet is there), else with that method's own answer once the user
   * has decided. A vault that predates it answers 4200.
   */
  'hana_signEarly',
] as const;

export type PortMethod = (typeof PORT_METHODS)[number];

/** Methods that produce a signature (192 KiB cap; approval or an accepted auto-approve policy). */
export const SIGN_METHODS = [
  'stellar_signTransaction',
  'stellar_signAuthEntry',
  'stellar_signMessage',
  'eth_signTransaction',
  'personal_sign',
  'eth_signTypedData_v4',
  'hana_signRaw',
  'near_signTransaction',
  'near_signMessage',
  'near_signDelegateAction',
  'evm_sendSponsored',
  'solana_signTransaction',
  'sui_signTransaction',
  'solana_signMessage',
  'sui_signPersonalMessage',
] as const satisfies readonly PortMethod[];

export type SignMethod = (typeof SIGN_METHODS)[number];
export const isSignMethod = (m: unknown): m is SignMethod => (SIGN_METHODS as readonly unknown[]).includes(m);

/**
 * Methods that may show the approval popup: the sign methods and the consent screen. Only these may carry
 * `popupOpened` (the partner page opened the approval popup in the user's click for this request).
 */
export const APPROVAL_POPUP_METHODS = [...SIGN_METHODS, 'hana_requestAutoApprove'] as const satisfies readonly PortMethod[];
export type ApprovalPopupMethod = (typeof APPROVAL_POPUP_METHODS)[number];
export const isApprovalPopupMethod = (m: unknown): m is ApprovalPopupMethod => (APPROVAL_POPUP_METHODS as readonly unknown[]).includes(m);

/** The sign methods whose request can be handed over before there is a wallet (hana_signEarly): messages only. */
export const EARLY_SIGN_METHODS = ['personal_sign', 'stellar_signMessage', 'near_signMessage'] as const satisfies readonly SignMethod[];
export type EarlySignMethod = (typeof EARLY_SIGN_METHODS)[number];
const isEarlySignMethod = (m: unknown): m is EarlySignMethod => (EARLY_SIGN_METHODS as readonly unknown[]).includes(m);

/** hana_signEarly's params: the method and its params as the method takes them; `personal_sign` has no address yet. */
export type EarlySignParams =
  | { method: 'personal_sign'; params: [message: `0x${string}`] }
  | { method: 'stellar_signMessage'; params: PortParamsMap['stellar_signMessage'] }
  | { method: 'near_signMessage'; params: PortParamsMap['near_signMessage'] };

export interface PortParamsMap {
  hana_status: undefined;
  /**
   * `{popupBlocked: true}` when window.open returned null. `method`: open that sign-in method directly instead of the
   * chooser (`hana.login({method})`); `emailHint` prefills the email field (only with no method or `method: 'email'`).
   * `method: 'passkey'` (PASSKEY_SDK_MIN and later; an older SDK refuses it itself) opens the window on its passkey
   * step, which still needs the user's click there; a vault that offers this page no passkey refuses it with
   * `login_method_unavailable`.
   */
  hana_login: { popupBlocked?: boolean; method?: LoginMethod; emailHint?: string } | undefined;
  hana_cancelLogin: undefined;
  hana_signinNudge: undefined;
  hana_logout: undefined;
  /** `near` only from an SDK of NEAR_SDK_MIN or later, `solana` and `sui` only from one of SOLANA_SDK_MIN (SUI_SDK_MIN) or later. */
  hana_export: { chain: WalletChain };
  hana_revokeOtherDevices: undefined;
  stellar_getAddress: undefined;
  stellar_signTransaction: { xdr: string; networkPassphrase: string; address?: string };
  stellar_signAuthEntry: { preimageXdr: string; networkPassphrase: string; address?: string };
  stellar_signMessage: { message: string | Uint8Array; address?: string };
  eth_accounts: undefined;
  eth_signTransaction: { tx: EvmTxRequest };
  personal_sign: [message: `0x${string}`, address: string];
  eth_signTypedData_v4: [address: string, typedData: string];
  hana_signRaw: { chain: 'stellar'; bytes: Uint8Array } | { chain: 'evm'; digest: Uint8Array };
  hana_requestAutoApprove: undefined;
  hana_autoApproveStatus: undefined;
  hana_revokeAutoApprove: undefined;
  /** `maxAgeMs`: a token minted at most this long ago (IDENTITY_MIN_MAX_AGE_MS..IDENTITY_MAX_MAX_AGE_MS). */
  hana_identityToken: { maxAgeMs?: number } | undefined;
  hana_account: undefined;
  /** `popupBlocked: true` when window.open returned null (the vault's launcher opens the popup instead). */
  hana_linkAccount: { method: TokenLoginMethod; popupBlocked?: boolean };
  hana_requestEmailSharing: { popupBlocked?: boolean } | undefined;
  /** `transaction`: base64 of a borsh NEAR `Transaction` whose signer is the user's implicit account and key. */
  near_signTransaction: { network: NearNetwork; transaction: string };
  /** NEP-413: `nonce` is base64 of 32 bytes; `recipient` and `callbackUrl` one line of visible text each. */
  near_signMessage: { message: string; recipient: string; nonce: string; callbackUrl?: string };
  /** `delegateAction`: base64 of a borsh NEP-366 `DelegateAction` (without NEP-461's prefix) from the user's account. */
  near_signDelegateAction: { network: NearNetwork; delegateAction: string };
  /** 1 to EVM_SPONSOR_MAX_CALLS calls on `chainId`, each value `0x0` (sponsored calls carry no value) with a function. */
  evm_sendSponsored: { chainId: number; calls: SponsoredCallRequest[] };
  // Solana phase 1; mainnet since plan piece M3d.
  /**
   * `transaction`: base64 of a Solana wire transaction (signature slots, then a legacy or v0 message) whose fee payer
   * and only signer is the user's address. `network`: `devnet`, or `mainnet`,
   * which is signed only in Journear's staff mainnet demo (any other app: `mainnet_not_allowed`).
   */
  /**
   * `sodaxData` (optional, sent only when the app gives it): the details of a Sodax deposit from Solana (the hub calls
   * whose keccak256 the deposit signs), as `0x` and lowercase hex of at most SODAX_DATA_MAX_BYTES bytes: one spelling
   * only. The vault refuses it beside anything that isn't a call to Sodax's asset manager on mainnet.
   */
  solana_signTransaction: { network: SolanaNetwork; transaction: string; sodaxData?: SodaxDataHex };
  // Sui phase 1; mainnet since plan piece M3e.
  /**
   * `transaction`: base64 of BCS `TransactionData` (unsigned, as `@mysten/sui` `tx.build()` makes it) whose sender
   * and gas owner is the user's address. `network`: `testnet`, or `mainnet`, which is
   * signed only in Journear's staff mainnet demo (any other app: `mainnet_not_allowed`).
   */
  sui_signTransaction: { network: SuiNetwork; transaction: string };
  /**
   * `message`: base64 of the bytes to sign as they are (no prefix is added). Signed only when they are readable text or
   * an off-chain message for the user's address alone, 1 to SOLANA_MESSAGE_MAX_BYTES bytes; the port takes any size up
   * to the sign cap (an empty one included) so the vault can say why it refuses one.
   */
  solana_signMessage: { message: string };
  /**
   * `message`: base64 of the message bytes (Sui hashes them under its personal-message intent; the vault adds nothing
   * else). Signed only when they are readable text, 1 to SUI_MESSAGE_MAX_BYTES bytes; the port takes any size up to
   * the sign cap (an empty one included) so the vault can say why it refuses one.
   */
  sui_signPersonalMessage: { message: string };
  hana_unconfirmedAddresses: { mode: 'read-only' };
  hana_signEarly: EarlySignParams;
}

/** One call of evm_sendSponsored: the target, `0x0` (always), and its calldata (a 4-byte selector and its arguments). */
export interface SponsoredCallRequest {
  to: string;
  value: '0x0';
  data: `0x${string}`;
}

/**
 * The limits of a sponsored batch, as `@hana-id/core/evm-sponsor` has them (EVM_SPONSOR_MAX_CALLS,
 * EVM_SPONSOR_MAX_CALL_DATA_BYTES): copied here so the root entry doesn't reach that module (a test keeps them equal).
 */
export const SPONSORED_MAX_CALLS = 8;
export const SPONSORED_MAX_CALL_DATA_BYTES = 8192;

const isSponsoredCall = (v: unknown): v is SponsoredCallRequest =>
  isPlainObject(v) &&
  exactKeys(v, ['to', 'value', 'data']) &&
  isAddressFor('evm', v.to) &&
  v.value === '0x0' &&
  isHex(v.data) &&
  v.data.length >= 2 + 8 &&
  v.data.length <= 2 + 2 * SPONSORED_MAX_CALL_DATA_BYTES;

/**
 * `popupOpened: true` (only on APPROVAL_POPUP_METHODS): the SDK opened `{authOrigin}/approve?from=partner&v=…` in the
 * user's click for this request, so the vault waits briefly for that popup's hello before it shows its launcher, and
 * tells the popup to close if the request ends without an approval screen.
 */
export type PortRequest = { [M in PortMethod]: { v: 1; id: string; method: M; params: PortParamsMap[M]; popupOpened?: true } }[PortMethod];

/** No params: absent, undefined, or an empty array (EIP-1193 callers send `[]`). Parsed as undefined. */
const noParams = (p: unknown): boolean => p === undefined || (Array.isArray(p) && p.length === 0);
const PASSPHRASE_MAX = 256;
const XDR_MAX = SIGN_MESSAGE_MAX_BYTES;

function isBase64(v: unknown, max: number): v is string {
  if (!isStr(v, 4, max)) return false;
  try {
    base64Decode(v);
    return true;
  } catch {
    return false;
  }
}

function isEvmTxRequest(v: unknown): v is EvmTxRequest {
  if (!isPlainObject(v)) return false;
  try {
    parseEvmTxRequest(v);
    return true;
  } catch {
    return false;
  }
}

/** Params validators by method. Each returns the params to use (undefined for none), or null if invalid. */
const PARAMS: { [M in PortMethod]: (p: unknown) => PortParamsMap[M] | null } = {
  hana_status: (p) => (noParams(p) ? undefined : null),
  hana_login: (p) => {
    if (noParams(p)) return undefined;
    if (
      isPlainObject(p) &&
      exactKeys(p, [], ['popupBlocked', 'method', 'emailHint']) &&
      (p.popupBlocked === undefined || typeof p.popupBlocked === 'boolean') &&
      (p.method === undefined || isLoginMethod(p.method)) &&
      (p.emailHint === undefined || (isEmailHint(p.emailHint) && (p.method === undefined || p.method === 'email')))
    ) {
      return p as { popupBlocked?: boolean; method?: LoginMethod; emailHint?: string };
    }
    return null;
  },
  hana_cancelLogin: (p) => (noParams(p) ? undefined : null),
  hana_signinNudge: (p) => (noParams(p) ? undefined : null),
  hana_logout: (p) => (noParams(p) ? undefined : null),
  hana_export: (p) => (isPlainObject(p) && exactKeys(p, ['chain']) && isWalletChain(p.chain) ? { chain: p.chain } : null),
  hana_revokeOtherDevices: (p) => (noParams(p) ? undefined : null),
  stellar_getAddress: (p) => (noParams(p) ? undefined : null),
  stellar_signTransaction: (p) =>
    isPlainObject(p) && exactKeys(p, ['xdr', 'networkPassphrase'], ['address']) && isBase64(p.xdr, XDR_MAX) && isStr(p.networkPassphrase, 1, PASSPHRASE_MAX) && (p.address === undefined || isAddressFor('stellar', p.address))
      ? (p as PortParamsMap['stellar_signTransaction'])
      : null,
  stellar_signAuthEntry: (p) =>
    isPlainObject(p) && exactKeys(p, ['preimageXdr', 'networkPassphrase'], ['address']) && isBase64(p.preimageXdr, XDR_MAX) && isStr(p.networkPassphrase, 1, PASSPHRASE_MAX) && (p.address === undefined || isAddressFor('stellar', p.address))
      ? (p as PortParamsMap['stellar_signAuthEntry'])
      : null,
  stellar_signMessage: (p) =>
    isPlainObject(p) && exactKeys(p, ['message'], ['address']) && (isStr(p.message, 0, SIGN_MESSAGE_MAX_BYTES) || isBytes(p.message, 0, SIGN_MESSAGE_MAX_BYTES)) && (p.address === undefined || isAddressFor('stellar', p.address))
      ? (p as PortParamsMap['stellar_signMessage'])
      : null,
  eth_accounts: (p) => (noParams(p) ? undefined : null),
  eth_signTransaction: (p) => (isPlainObject(p) && exactKeys(p, ['tx']) && isEvmTxRequest(p.tx) ? { tx: p.tx } : null),
  personal_sign: (p) => (Array.isArray(p) && p.length === 2 && isHex(p[0]) && isAddressFor('evm', p[1]) ? [p[0], p[1]] : null),
  eth_signTypedData_v4: (p) => (Array.isArray(p) && p.length === 2 && isAddressFor('evm', p[0]) && isStr(p[1], 2, SIGN_MESSAGE_MAX_BYTES) ? [p[0], p[1]] : null),
  hana_signRaw: (p) => {
    if (!isPlainObject(p)) return null;
    if (p.chain === 'stellar' && exactKeys(p, ['chain', 'bytes']) && isBytes(p.bytes, 1, 4096)) return { chain: 'stellar', bytes: p.bytes };
    if (p.chain === 'evm' && exactKeys(p, ['chain', 'digest']) && isBytes(p.digest, 32, 32)) return { chain: 'evm', digest: p.digest };
    return null;
  },
  hana_requestAutoApprove: (p) => (noParams(p) ? undefined : null),
  hana_autoApproveStatus: (p) => (noParams(p) ? undefined : null),
  hana_revokeAutoApprove: (p) => (noParams(p) ? undefined : null),
  hana_identityToken: (p) => {
    if (noParams(p)) return undefined;
    if (isPlainObject(p) && exactKeys(p, [], ['maxAgeMs']) && (p.maxAgeMs === undefined || isInt(p.maxAgeMs, IDENTITY_MIN_MAX_AGE_MS, IDENTITY_MAX_MAX_AGE_MS))) return p as { maxAgeMs?: number };
    return null;
  },
  hana_account: (p) => (noParams(p) ? undefined : null),
  hana_requestEmailSharing: (p) => {
    if (noParams(p)) return undefined;
    return isPlainObject(p) && exactKeys(p, [], ['popupBlocked']) && (p.popupBlocked === undefined || typeof p.popupBlocked === 'boolean') ? (p as { popupBlocked?: boolean }) : null;
  },
  hana_linkAccount: (p) =>
    isPlainObject(p) && exactKeys(p, ['method'], ['popupBlocked']) && isTokenLoginMethod(p.method) && (p.popupBlocked === undefined || typeof p.popupBlocked === 'boolean')
      ? (p as { method: TokenLoginMethod; popupBlocked?: boolean })
      : null,
  near_signTransaction: (p) =>
    isPlainObject(p) && exactKeys(p, ['network', 'transaction']) && isNearNetwork(p.network) && isBase64(p.transaction, XDR_MAX) ? { network: p.network, transaction: p.transaction } : null,
  near_signDelegateAction: (p) =>
    isPlainObject(p) && exactKeys(p, ['network', 'delegateAction']) && isNearNetwork(p.network) && isBase64(p.delegateAction, XDR_MAX) ? { network: p.network, delegateAction: p.delegateAction } : null,
  near_signMessage: (p) => {
    if (!isPlainObject(p) || !exactKeys(p, ['message', 'recipient', 'nonce'], ['callbackUrl'])) return null;
    if (!isStr(p.message, 0, SIGN_MESSAGE_MAX_BYTES) || !isNep413Field(p.recipient) || (p.callbackUrl !== undefined && !isNep413Field(p.callbackUrl))) return null;
    if (!isBase64(p.nonce, 44) || base64Decode(p.nonce).length !== 32) return null;
    const out = { message: p.message, recipient: p.recipient, nonce: p.nonce, ...(p.callbackUrl !== undefined ? { callbackUrl: p.callbackUrl as string } : {}) };
    // The payload must encode (no lone surrogate in the message): the popup shows exactly what is signed.
    try {
      nep413Bytes(out);
    } catch {
      return null;
    }
    return out;
  },
  evm_sendSponsored: (p) =>
    isPlainObject(p) &&
    exactKeys(p, ['chainId', 'calls']) &&
    isInt(p.chainId, 1, Number.MAX_SAFE_INTEGER) &&
    Array.isArray(p.calls) &&
    p.calls.length >= 1 &&
    p.calls.length <= SPONSORED_MAX_CALLS &&
    p.calls.every(isSponsoredCall)
      ? { chainId: p.chainId, calls: (p.calls as SponsoredCallRequest[]).map((c) => ({ to: c.to, value: c.value, data: c.data })) }
      : null,
  solana_signTransaction: (p) =>
    isPlainObject(p) &&
    exactKeys(p, ['network', 'transaction'], ['sodaxData']) &&
    isSolanaNetwork(p.network) &&
    isBase64(p.transaction, SOLANA_TX_BASE64_MAX) &&
    base64Decode(p.transaction).length <= SOLANA_MAX_TRANSACTION_BYTES &&
    (p.sodaxData === undefined || isSodaxDataHex(p.sodaxData))
      ? { network: p.network, transaction: p.transaction, ...(p.sodaxData !== undefined ? { sodaxData: p.sodaxData as SodaxDataHex } : {}) }
      : null,
  sui_signTransaction: (p) =>
    isPlainObject(p) && exactKeys(p, ['network', 'transaction']) && isSuiNetwork(p.network) && isBase64(p.transaction, SUI_TX_BASE64_MAX) && base64Decode(p.transaction).length <= SUI_MAX_TRANSACTION_BYTES
      ? { network: p.network, transaction: p.transaction }
      : null,
  solana_signMessage: (p) => (isPlainObject(p) && exactKeys(p, ['message']) && (p.message === '' || isBase64(p.message, XDR_MAX)) ? { message: p.message as string } : null),
  sui_signPersonalMessage: (p) => (isPlainObject(p) && exactKeys(p, ['message']) && (p.message === '' || isBase64(p.message, XDR_MAX)) ? { message: p.message as string } : null),
  hana_unconfirmedAddresses: (p) => (isPlainObject(p) && exactKeys(p, ['mode']) && p.mode === 'read-only' ? { mode: 'read-only' } : null),
  hana_signEarly: (p) => {
    if (!isPlainObject(p) || !exactKeys(p, ['method', 'params']) || !isEarlySignMethod(p.method)) return null;
    if (p.method === 'personal_sign') return Array.isArray(p.params) && p.params.length === 1 && isHex(p.params[0]) ? { method: p.method, params: [p.params[0]] } : null;
    const params = PARAMS[p.method](p.params);
    return params === null ? null : ({ method: p.method, params } as EarlySignParams);
  },
};

/** The longest base64 of a Solana transaction (SOLANA_MAX_TRANSACTION_BYTES, padded). */
const SOLANA_TX_BASE64_MAX = 4 * Math.ceil(SOLANA_MAX_TRANSACTION_BYTES / 3);
/** The longest base64 of a Sui transaction (SUI_MAX_TRANSACTION_BYTES, padded). */
const SUI_TX_BASE64_MAX = 4 * Math.ceil(SUI_MAX_TRANSACTION_BYTES / 3);

/** A NEP-413 recipient or callback URL: one line of 1 to NEP413_MAX_FIELD_BYTES bytes of visible text. */
const isNep413Field = (v: unknown): v is string => isStr(v, 1, NEP413_MAX_FIELD_BYTES) && utf8Length(v) <= NEP413_MAX_FIELD_BYTES && isDisplaySafeLine(v);

/** The NEP-413 bytes (tag ‖ borsh payload) a near_signMessage signs the sha256 of. */
const nep413Bytes = (p: PortParamsMap['near_signMessage']): Uint8Array =>
  encodeNep413Message({ message: p.message, nonce: base64Decode(p.nonce), recipient: p.recipient, callbackUrl: p.callbackUrl ?? null });

/** The size cap for a port request with `method`. */
export const portRequestCap = (method: unknown): number => (isSignMethod(method) ? SIGN_MESSAGE_MAX_BYTES : MESSAGE_MAX_BYTES);

/** Validates a port request (vault side). Unknown methods are null here; the vault answers them 4200 only if `id` is valid. */
export function parsePortRequest(data: unknown): PortRequest | null {
  if (!isPlainObject(data) || messageSize(data, portRequestCap(data.method)) === Number.POSITIVE_INFINITY) return null;
  if (!exactKeys(data, ['v', 'id', 'method'], ['params', 'popupOpened']) || data.v !== PROTOCOL_VERSION || !isStr(data.id, 1, 64)) return null;
  const method = data.method;
  if (!(PORT_METHODS as readonly unknown[]).includes(method)) return null;
  if (data.popupOpened !== undefined && (data.popupOpened !== true || !isApprovalPopupMethod(method))) return null;
  const params = PARAMS[method as PortMethod](data.params);
  if (params === null) return null;
  return { v: 1, id: data.id, method, params, ...(data.popupOpened === true ? { popupOpened: true } : {}) } as PortRequest;
}

/**
 * For a request parsePortRequest refused: the id to answer 4200 to if it is a well-formed request for an unknown
 * method (so EIP-1193 callers get "unsupported method" instead of a hang), else null (drop silently).
 */
export function unsupportedMethodId(data: unknown): string | null {
  if (!isPlainObject(data) || messageSize(data, MESSAGE_MAX_BYTES) === Number.POSITIVE_INFINITY) return null;
  if (!exactKeys(data, ['v', 'id', 'method'], ['params']) || data.v !== PROTOCOL_VERSION || !isStr(data.id, 1, 64)) return null;
  if (!isStr(data.method, 1, 64) || (PORT_METHODS as readonly unknown[]).includes(data.method)) return null;
  return data.id;
}

// ---- port: results, replies and events ----

export type VaultStatus = 'logged_in' | 'logged_out';
export type Persistence = 'session' | 'none';

export interface PortAddresses {
  stellar: string;
  evm: string;
  /**
   * The NEAR implicit account id. Sent only to an SDK of NEAR_SDK_MIN or later (an older SDK's validators refuse
   * a key they don't know, and would drop the whole answer); absent from a vault that predates NEAR.
   */
  near?: string;
  /**
   * The Solana address (base58). Sent only to an SDK of SOLANA_SDK_MIN or later, and only by a build with the
   * manifest's `solana` switch on; absent otherwise.
   */
  solana?: string;
  /**
   * The Sui address ("0x" and 64 lowercase hex characters). Sent only to an SDK of SUI_SDK_MIN or later, and only by
   * a build with the manifest's `sui` switch on; absent otherwise.
   */
  sui?: string;
  /**
   * The Sui account's Ed25519 public key (standard base64 of its 32 bytes), sent with `sui` and never without it: the
   * key `sui` is the hash of (a Sui address is a hash, so the key can't be read from it). Wallet Standard accounts
   * carry it. Absent from a vault that predates it; the SDK then reports no Sui public key.
   */
  suiPublicKey?: string;
}

/**
 * The first SDK version that takes `sui` in PortAddresses and sends sui_signTransaction, sui_signPersonalMessage and
 * `hana_export({chain: 'sui'})`: the same release as Solana's. The vault adds `sui` to the addresses only for an SDK
 * whose `hana:hello` names this version or later.
 */
export const SUI_SDK_MIN = '0.9.0';

/**
 * The first SDK version that takes `solana` in PortAddresses and sends solana_signTransaction, solana_signMessage and
 * `hana_export({chain: 'solana'})`. The vault adds `solana` to the addresses only for an SDK whose `hana:hello` names
 * this version or later (an older SDK's validators refuse a key they don't know).
 */
export const SOLANA_SDK_MIN = '0.9.0';

/**
 * The first SDK version that takes `near` in PortAddresses and sends the near_* methods. The vault adds `near` to the
 * addresses only for an SDK whose `hana:hello` names this version or later.
 */
export const NEAR_SDK_MIN = '0.4.0';

/**
 * The first SDK version that takes `sponsoredChains` in StatusResult and sends evm_sendSponsored. The vault adds
 * `sponsoredChains` only for an SDK whose `hana:hello` names this version or later (an older SDK's validators refuse a
 * key they don't know).
 */
export const EVM_SPONSOR_SDK_MIN = '0.5.0';

/**
 * Quiet sign-in: the first SDK that holds signing calls made while the wallet loads and knows the
 * `approvalWaiting` event (an older one would drop the message).
 */
export const APPROVAL_WAIT_SDK_MIN = '0.6.0';
/**
 * The first SDK that takes a passkey anywhere: the sign-in window's passkey method, `passkey` in `hana.account()` and
 * `linkChanged`, the `passkey` sign-in stage. The vault offers passkeys only to a page on this SDK or later; an older
 * SDK's page signs in exactly as before and is never sent anything that names a passkey (an older SDK refuses an
 * account answer naming one).
 */
export const PASSKEY_SDK_MIN = '0.8.0';

/** The states of hana:approve-wait. */
export const APPROVE_WAIT_STATES = ['loading', 'slow', 'done'] as const;
export type ApproveWaitState = (typeof APPROVE_WAIT_STATES)[number];

export interface StatusResult {
  status: VaultStatus;
  addresses?: PortAddresses;
  expiresAtMs?: number;
  persistence: Persistence;
  /**
   * The logged-in user's Support ID (`HANA-XXXX-XXXX`, support-id.ts), the code to give Hana with request
   * IDs when escalating. Only while logged in, only when the API sent one with the session, and only to an SDK of
   * SUPPORT_ID_SDK_MIN or later (the vault reads the hello's `sdk`).
   */
  supportId?: string;
  /**
   * The EVM chains whose network fees Journear pays in this build (its manifest's `evm.sponsor`), ascending:
   * the chains evm_sendSponsored may name. Present only when there is one, and only to an SDK of EVM_SPONSOR_SDK_MIN
   * or later. A build property, so the same logged in or out; the vault and the API still decide each request.
   */
  sponsoredChains?: number[];
}

/** At most this many sponsored chains in a status (the manifest's bound). */
export const SPONSORED_CHAINS_MAX = 4;

/** 1 to SPONSORED_CHAINS_MAX distinct positive chain IDs, ascending. */
const isSponsoredChains = (v: unknown): v is number[] =>
  Array.isArray(v) && v.length >= 1 && v.length <= SPONSORED_CHAINS_MAX && v.every((c, i) => isInt(c, 1, Number.MAX_SAFE_INTEGER) && (i === 0 || c > (v[i - 1] as number)));

export interface LoginResult {
  addresses: PortAddresses;
  expiresAtMs: number;
  persistence: Persistence;
  /** The user's Support ID, as in StatusResult. */
  supportId?: string;
  /** Informational (`storage_unavailable`: persistence fell back to 'none'). */
  warning?: 'storage_unavailable';
  /** pk_test_ apps only: per-stage ms, no secrets (timings.ts, LOGIN_TIMING_STAGES). */
  timings?: Record<string, number>;
}

/** A partner identity token and when it expires, or nulls while logged out (hana_identityToken, identityTokenChanged). */
export interface IdentityTokenState {
  identityToken: string | null;
  expiresAtMs: number | null;
}

export interface AutoApproveStatus {
  policyId: string;
  label: string;
  expiresAtMs: number;
  used: { count: number; native: string };
}

/**
 * One sign-in method of the wallet's account (`hana.account()`; no `sub`, no address): the root (`root: true`, always
 * active) or a member, pending until `effectiveAtMs` or active since then. `provider: 'passkey'` is taken by an SDK
 * built from this code on; an older SDK (0.7.0 and earlier) refuses the whole answer, so a vault names a passkey here
 * and in `LinkChange` only to an SDK that takes it (SDK 0.8.0 or later).
 */
export interface AccountMethod {
  provider: LoginMethod;
  status: 'active' | 'pending';
  /** When the method could (or can) open the wallet; null for the wallet's own method (the root). */
  effectiveAtMs: number | null;
  root: boolean;
}

/**
 * The removal of the passkey a wallet was made with, as `hana.account()` reports it to an SDK of
 * PASSKEY_SDK_MIN or later: asked by one of the wallet's sign-ins, waiting 7 days (production), then in force. Read on
 * both NEAR providers; when they differ the account answer is an error, never a guess.
 */
export interface PasskeyRemoval {
  /** When it takes force (while it waits), or when it took force (once in force), ms since the epoch. */
  effectiveAtMs: number;
  /**
   * The kind of sign-in that asked: the passkey itself or one of the wallet's backups. Null when the sign-in that
   * asked is no longer in the wallet.
   */
  requestedByKind: LoginMethod | null;
  /** In force: the passkey no longer opens the wallet. */
  inForce: boolean;
  /** In force and recorded on chain: it can no longer change. */
  final: boolean;
}

export interface AccountResult {
  methods: AccountMethod[];
  /**
   * The removal of the passkey the wallet was made with, waiting or in force; null for none (and for a wallet not made
   * with a passkey). Sent only to an SDK of PASSKEY_SDK_MIN or later: an older one refuses an answer with this key.
   */
  passkeyRemoval?: PasskeyRemoval | null;
}

/** A sign-in method added, activated or removed (`linkChanged`); `effectiveAtMs` for pending and active ones. */
export interface LinkChange {
  provider: LoginMethod;
  status: 'pending' | 'active' | 'removed';
  effectiveAtMs: number | null;
}

const isAccountMethod = (v: unknown): v is AccountMethod =>
  isPlainObject(v) &&
  exactKeys(v, ['provider', 'status', 'effectiveAtMs', 'root']) &&
  isLoginMethod(v.provider) &&
  (v.status === 'active' || v.status === 'pending') &&
  (v.effectiveAtMs === null || isMs(v.effectiveAtMs)) &&
  typeof v.root === 'boolean';
const isPasskeyRemoval = (v: unknown): v is PasskeyRemoval =>
  isPlainObject(v) &&
  exactKeys(v, ['effectiveAtMs', 'requestedByKind', 'inForce', 'final']) &&
  isMs(v.effectiveAtMs) &&
  (v.requestedByKind === null || isLoginMethod(v.requestedByKind)) &&
  typeof v.inForce === 'boolean' &&
  typeof v.final === 'boolean' &&
  // Only a removal in force can be recorded.
  (!v.final || v.inForce);
const isLinkChange = (v: unknown): v is LinkChange =>
  isPlainObject(v) &&
  exactKeys(v, ['provider', 'status', 'effectiveAtMs']) &&
  isLoginMethod(v.provider) &&
  (v.status === 'pending' || v.status === 'active' || v.status === 'removed') &&
  (v.effectiveAtMs === null || isMs(v.effectiveAtMs));

/** hana_signEarly's answer: `wait` (not taken: ask as usual once the wallet is there), or the method's own answer. */
export type EarlySignResult = { wait: true } | { [M in EarlySignMethod]: { method: M; result: PortResultMap[M] } }[EarlySignMethod];

export interface PortResultMap {
  hana_status: StatusResult;
  hana_login: LoginResult;
  hana_cancelLogin: null;
  /** `loading`: the vault has a sign-in running that is past its sign-in window (the window was let go, or has left). */
  hana_signinNudge: { loading: boolean };
  hana_logout: null;
  hana_export: null;
  hana_revokeOtherDevices: { revoked: number };
  stellar_getAddress: { address: string };
  stellar_signTransaction: { signedTxXdr: string; signerAddress: string };
  stellar_signAuthEntry: { signedAuthEntry: string; signerAddress: string };
  stellar_signMessage: { signedMessage: string; signerAddress: string };
  eth_accounts: string[];
  eth_signTransaction: `0x${string}`;
  personal_sign: `0x${string}`;
  eth_signTypedData_v4: `0x${string}`;
  hana_signRaw: { signature: Uint8Array };
  hana_requestAutoApprove: { granted: boolean; policyId?: string; expiresAtMs?: number };
  hana_autoApproveStatus: AutoApproveStatus | null;
  hana_revokeAutoApprove: null;
  hana_identityToken: IdentityTokenState;
  hana_account: AccountResult;
  hana_linkAccount: LinkChange;
  /** Where sharing stands after the sheet: shared, not shared ("Not now", or stopped), or the window closed. */
  hana_requestEmailSharing: { state: EmailSharingResult };
  /** base64 64-byte Ed25519 signature, base64 borsh SignedTransaction, base58 transaction hash. */
  near_signTransaction: { signature: string; signedTransaction: string; hash: string };
  /** NEP-413's answer: the user's implicit account id, `ed25519:` key and base64 signature. */
  near_signMessage: { accountId: string; publicKey: string; signature: string };
  /** base64 64-byte signature and base64 borsh SignedDelegateAction (for hana.near.relay or any NEP-366 relayer). */
  near_signDelegateAction: { signature: string; signedDelegateAction: string };
  /** The relayer's transaction hash, once the receipt shows the batch executed (the delegate's `Executed` event). */
  evm_sendSponsored: { transactionHash: `0x${string}`; status: 'executed' };
  /** base58 64-byte signature (the transaction's id) and base64 of the signed wire transaction, ready to send. */
  solana_signTransaction: { signature: string; signedTransaction: string };
  /** The signer's address and base58 of the 64-byte signature over the message bytes as they were sent. */
  solana_signMessage: { address: string; signature: string };
  /**
   * As Sui wallets answer `sui:signTransaction`: `bytes` (base64, the transaction signed, exactly the request's) and
   * `signature` (base64 of Sui's serialized signature, 0x00 ‖ signature ‖ public key); `digest`, the transaction's id
   * (base58), for linking to it.
   */
  sui_signTransaction: { bytes: string; signature: string; digest: string };
  /**
   * The signer's Sui address and `signature`, base64 of Sui's serialized signature (0x00 ‖ signature ‖ public key)
   * over the personal-message digest of the bytes as they were sent.
   */
  sui_signPersonalMessage: { address: string; signature: string };
  /**
   * `enabled`: whether this app may receive unconfirmed addresses (Journear's staff switched it on, and the SDK is new
   * enough). False changes nothing else: sign-in works as without the request.
   */
  hana_unconfirmedAddresses: { enabled: boolean };
  hana_signEarly: EarlySignResult;
}

/**
 * The first SDK version that knows `hana_requestEmailSharing` and the `emailSharingChanged` event. The vault sends
 * the event only to an SDK whose `hana:hello` names this version or later.
 */
export const EMAIL_SHARING_SDK_MIN = '0.3.0';

/** hana_requestEmailSharing's answer: `dismissed` = the sheet was closed, nothing recorded. */
export type EmailSharingResult = 'granted' | 'declined' | 'dismissed';

/** A compact ES256 JWS as the API mints it (core identity.ts isIdentityTokenResponse's shape), at most ~4 KiB. */
const isIdentityJwt = (v: unknown): v is string => typeof v === 'string' && v.length <= 4096 && /^[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{86}$/u.test(v);
const isIdentityTokenState = (v: unknown): v is IdentityTokenState =>
  isPlainObject(v) &&
  exactKeys(v, ['identityToken', 'expiresAtMs']) &&
  ((v.identityToken === null && v.expiresAtMs === null) || (isIdentityJwt(v.identityToken) && isMs(v.expiresAtMs)));

const isPersistence = (v: unknown): v is Persistence => v === 'session' || v === 'none';
const isPortAddresses = (v: unknown): v is PortAddresses =>
  isPlainObject(v) &&
  exactKeys(v, ['stellar', 'evm'], ['near', 'solana', 'sui', 'suiPublicKey']) &&
  isAddressFor('stellar', v.stellar) &&
  isAddressFor('evm', v.evm) &&
  (v.near === undefined || isAddressFor('near', v.near)) &&
  (v.solana === undefined || isAddressFor('solana', v.solana)) &&
  (v.sui === undefined || isAddressFor('sui', v.sui)) &&
  (v.suiPublicKey === undefined || (typeof v.sui === 'string' && isSuiPublicKeyOf(v.suiPublicKey, v.sui)));
/** `key` is the canonical base64 of a 32-byte Ed25519 public key whose Sui address is `address`. */
function isSuiPublicKeyOf(key: unknown, address: string): boolean {
  if (typeof key !== 'string' || key.length !== 44 || !isBase64(key, 44)) return false;
  const bytes = base64Decode(key);
  return bytes.length === 32 && base64Encode(bytes) === key && suiAddress(bytes) === address;
}
const isSig64Base64 = (v: unknown): v is string => isBase64(v, 88) && base64Decode(v as string).length === 64;
const isBase58Hash = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/u.test(v)) return false;
  try {
    return base58.decode(v).length === 32;
  } catch {
    return false;
  }
};
/** A Solana signature as wallets and explorers print it: base58 of exactly 64 bytes. */
const isBase58Signature = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/u.test(v)) return false;
  try {
    const b = base58.decode(v);
    return b.length === 64 && base58.encode(b) === v;
  } catch {
    return false;
  }
};
/** Sui's serialized Ed25519 signature: base64 of 97 bytes, the first 0x00. */
const isSuiSignature = (v: unknown): v is string => {
  if (!isBase64(v, 132)) return false;
  const b = base64Decode(v as string);
  return b.length === 97 && b[0] === 0;
};
const isPolicyId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/u.test(v);
const isSig65 = (v: unknown): v is `0x${string}` => typeof v === 'string' && /^0x[0-9a-fA-F]{130}$/u.test(v);
const isSignedBy = (v: unknown, key: string): boolean => isPlainObject(v) && exactKeys(v, [key, 'signerAddress']) && isAddressFor('stellar', v.signerAddress);

function isStatusResult(v: unknown, extra: readonly string[] = []): v is StatusResult {
  if (!isPlainObject(v) || !exactKeys(v, ['status', 'persistence'], ['addresses', 'expiresAtMs', 'supportId', 'sponsoredChains', ...extra])) return false;
  if (!isPersistence(v.persistence)) return false;
  if (v.sponsoredChains !== undefined && !isSponsoredChains(v.sponsoredChains)) return false;
  if (v.status === 'logged_out') return v.addresses === undefined && v.expiresAtMs === undefined && v.supportId === undefined;
  return v.status === 'logged_in' && isPortAddresses(v.addresses) && isMs(v.expiresAtMs) && (v.supportId === undefined || isSupportId(v.supportId));
}


const RESULTS: { [M in PortMethod]: (r: unknown) => boolean } = {
  hana_status: (r) => isStatusResult(r),
  hana_login: (r) =>
    isPlainObject(r) &&
    exactKeys(r, ['addresses', 'expiresAtMs', 'persistence'], ['warning', 'timings', 'supportId']) &&
    isPortAddresses(r.addresses) &&
    isMs(r.expiresAtMs) &&
    isPersistence(r.persistence) &&
    (r.warning === undefined || r.warning === 'storage_unavailable') &&
    (r.timings === undefined || isTimings(r.timings)) &&
    (r.supportId === undefined || isSupportId(r.supportId)),
  hana_cancelLogin: (r) => r === null,
  hana_signinNudge: (r) => isPlainObject(r) && exactKeys(r, ['loading']) && typeof r.loading === 'boolean',
  hana_logout: (r) => r === null,
  hana_export: (r) => r === null,
  hana_revokeOtherDevices: (r) => isPlainObject(r) && exactKeys(r, ['revoked']) && isInt(r.revoked, 0, 1_000_000),
  stellar_getAddress: (r) => isPlainObject(r) && exactKeys(r, ['address']) && isAddressFor('stellar', r.address),
  stellar_signTransaction: (r) => isSignedBy(r, 'signedTxXdr') && isBase64((r as Obj).signedTxXdr, APPROVAL_MESSAGE_MAX_BYTES),
  stellar_signAuthEntry: (r) => isSignedBy(r, 'signedAuthEntry') && isBase64((r as Obj).signedAuthEntry, 88) && base64Decode((r as Obj).signedAuthEntry as string).length === 64,
  stellar_signMessage: (r) => isSignedBy(r, 'signedMessage') && isBase64((r as Obj).signedMessage, 88) && base64Decode((r as Obj).signedMessage as string).length === 64,
  eth_accounts: (r) => Array.isArray(r) && r.length <= 1 && r.every((a) => isAddressFor('evm', a)),
  eth_signTransaction: (r) => isHex(r) && r.length > 2,
  personal_sign: isSig65,
  eth_signTypedData_v4: isSig65,
  hana_signRaw: (r) => isPlainObject(r) && exactKeys(r, ['signature']) && (isBytes(r.signature, 64, 64) || (isBytes(r.signature, 65, 65) && (r.signature[64] === 27 || r.signature[64] === 28))),
  hana_requestAutoApprove: (r) =>
    isPlainObject(r) &&
    exactKeys(r, ['granted'], ['policyId', 'expiresAtMs']) &&
    typeof r.granted === 'boolean' &&
    (r.policyId === undefined || isPolicyId(r.policyId)) &&
    (r.expiresAtMs === undefined || isMs(r.expiresAtMs)),
  hana_autoApproveStatus: (r) =>
    r === null ||
    (isPlainObject(r) &&
      exactKeys(r, ['policyId', 'label', 'expiresAtMs', 'used']) &&
      isPolicyId(r.policyId) &&
      isStr(r.label, 1, 80) &&
      isMs(r.expiresAtMs) &&
      isPlainObject(r.used) &&
      exactKeys(r.used, ['count', 'native']) &&
      isInt(r.used.count, 0, 1_000_000) &&
      typeof r.used.native === 'string' &&
      /^[0-9]{1,78}$/u.test(r.used.native)),
  hana_revokeAutoApprove: (r) => r === null,
  hana_identityToken: isIdentityTokenState,
  hana_account: (r) =>
    isPlainObject(r) &&
    exactKeys(r, ['methods'], ['passkeyRemoval']) &&
    Array.isArray(r.methods) &&
    r.methods.length >= 1 &&
    r.methods.length <= 4 &&
    r.methods.every(isAccountMethod) &&
    (r.passkeyRemoval === undefined || r.passkeyRemoval === null || isPasskeyRemoval(r.passkeyRemoval)),
  hana_linkAccount: (r) => isLinkChange(r) && r.status !== 'removed',
  hana_requestEmailSharing: (r) => isPlainObject(r) && exactKeys(r, ['state']) && (r.state === 'granted' || r.state === 'declined' || r.state === 'dismissed'),
  near_signTransaction: (r) =>
    isPlainObject(r) && exactKeys(r, ['signature', 'signedTransaction', 'hash']) && isSig64Base64(r.signature) && isBase64(r.signedTransaction, APPROVAL_MESSAGE_MAX_BYTES) && isBase58Hash(r.hash),
  near_signMessage: (r) =>
    isPlainObject(r) &&
    exactKeys(r, ['accountId', 'publicKey', 'signature']) &&
    isAddressFor('near', r.accountId) &&
    typeof r.publicKey === 'string' &&
    /^ed25519:[1-9A-HJ-NP-Za-km-z]{32,44}$/u.test(r.publicKey) &&
    isSig64Base64(r.signature),
  near_signDelegateAction: (r) => isPlainObject(r) && exactKeys(r, ['signature', 'signedDelegateAction']) && isSig64Base64(r.signature) && isBase64(r.signedDelegateAction, APPROVAL_MESSAGE_MAX_BYTES),
  evm_sendSponsored: (r) => isPlainObject(r) && exactKeys(r, ['transactionHash', 'status']) && typeof r.transactionHash === 'string' && /^0x[0-9a-fA-F]{64}$/u.test(r.transactionHash) && r.status === 'executed',
  solana_signTransaction: (r) => isPlainObject(r) && exactKeys(r, ['signature', 'signedTransaction']) && isBase58Signature(r.signature) && isBase64(r.signedTransaction, SOLANA_TX_BASE64_MAX),
  sui_signTransaction: (r) => isPlainObject(r) && exactKeys(r, ['bytes', 'signature', 'digest']) && isBase64(r.bytes, SUI_TX_BASE64_MAX) && isSuiSignature(r.signature) && isBase58Hash(r.digest),
  solana_signMessage: (r) => isPlainObject(r) && exactKeys(r, ['address', 'signature']) && isAddressFor('solana', r.address) && isBase58Signature(r.signature),
  sui_signPersonalMessage: (r) => isPlainObject(r) && exactKeys(r, ['address', 'signature']) && isAddressFor('sui', r.address) && isSuiSignature(r.signature),
  hana_unconfirmedAddresses: (r) => isPlainObject(r) && exactKeys(r, ['enabled']) && typeof r.enabled === 'boolean',
  hana_signEarly: (r) => isPlainObject(r) && ((exactKeys(r, ['wait']) && r.wait === true) || (exactKeys(r, ['method', 'result']) && isEarlySignMethod(r.method) && RESULTS[r.method](r.result))),
};

export type PortReply<M extends PortMethod = PortMethod> = { v: 1; id: string; result: PortResultMap[M] } | { v: 1; id: string; error: ProtocolError };

function isProtocolError(v: unknown): v is ProtocolError {
  return isPlainObject(v) && exactKeys(v, ['code', 'message'], ['data']) && isHanaErrorCode(v.code) && isStr(v.message, 0, 1024);
}

/** The mainnet demo's rules as the vault states them (core mainnet-demo.ts `mainnetDemoState`). */
export interface MainnetDemoState {
  /**
   * The EVM mainnets the app may sign for: a subset of MAINNET_DEMO_SDK_EVM_CHAINS (Base, Arbitrum and Sonic, 146). The
   * vault names only chains it signs on, and Sonic only to an SDK at MAINNET_DEMO_SONIC_SDK_MIN or later.
   */
  evmChains: number[];
  /** Stellar's public network passphrase: the one Stellar mainnet the demo signs for. */
  stellarNetworkPassphrase: string;
  /** The per-transaction cap, fee included, USD micros in decimal ("9990000" = $9.99). */
  txCapUsdMicros: string;
  /** When Hana's fixed price table was reviewed (YYYY-MM-DD), and until when it may be used (ms). */
  pricesReviewedAt: string;
  pricesValidUntilMs: number;
}

function isMainnetDemoState(d: unknown): d is MainnetDemoState {
  if (!isPlainObject(d) || !exactKeys(d, ['evmChains', 'stellarNetworkPassphrase', 'txCapUsdMicros', 'pricesReviewedAt', 'pricesValidUntilMs'])) return false;
  const chains = d.evmChains;
  return (
    Array.isArray(chains) &&
    chains.length <= MAINNET_DEMO_SDK_EVM_CHAINS.length &&
    new Set(chains).size === chains.length &&
    chains.every((c) => typeof c === 'number' && MAINNET_DEMO_SDK_EVM_CHAINS.includes(c)) &&
    d.stellarNetworkPassphrase === MAINNET_DEMO_STELLAR_PASSPHRASE &&
    typeof d.txCapUsdMicros === 'string' &&
    /^\d{1,12}$/u.test(d.txCapUsdMicros) &&
    typeof d.pricesReviewedAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/u.test(d.pricesReviewedAt) &&
    isMs(d.pricesValidUntilMs)
  );
}

/** Validates a reply (SDK side) to a request it sent with `method`, or null. */
export function parsePortReply<M extends PortMethod>(data: unknown, method: M): PortReply<M> | null {
  const cap = isSignMethod(method) ? APPROVAL_MESSAGE_MAX_BYTES : MESSAGE_MAX_BYTES;
  if (!isPlainObject(data) || messageSize(data, cap) === Number.POSITIVE_INFINITY) return null;
  if (data.v !== PROTOCOL_VERSION || !isStr(data.id, 1, 64)) return null;
  if (exactKeys(data, ['v', 'id', 'error'])) return isProtocolError(data.error) ? { v: 1, id: data.id, error: data.error } : null;
  if (!exactKeys(data, ['v', 'id', 'result']) || !RESULTS[method](data.result)) return null;
  return { v: 1, id: data.id, result: data.result as PortResultMap[M] };
}

/**
 * `key_pending`: the token is signed with a Google key that isn't active on chain yet (the API's `503
 * issuer_key_pending`): the vault waits the API's `retryAfterS` (at most 30 s) and tries once more, then reports
 * `chain` again. An SDK that predates it drops the event (the stage list is validated).
 *
 * `wallet_found` / `wallet_new` (instant sign-in; SDK 0.7.0 and later): after `chain`, a returning
 * wallet was recognised, or this is a first sign-in. They carry nothing else (no address), and are not "signed in": the
 * sign-in can still fail. The vault sends them only to an SDK of 0.7.0 or later.
 *
 * `passkey` (PASSKEY_SDK_MIN and later): the sign-in window asked the device for a passkey (its sheet is up). The vault
 * sends it only to an SDK of PASSKEY_SDK_MIN or later.
 */
export const LOGIN_STAGES = ['popup_connected', 'google', 'email_code', 'passkey', 'token', 'linking', 'chain', 'wallet_found', 'wallet_new', 'key_pending', 'done'] as const;

export interface PortEventMap {
  /**
   * The vault took the hello (every check passed) and is starting: opening its storage and unlocking a stored session,
   * which can wait on the network. `ready` follows. The SDK then gives `ready` longer, and tells "the vault never
   * answered" from "the vault was slow to start". An SDK that predates it drops it.
   */
  connected: null;
  /** `timings`: pk_test_ apps only, the vault's boot and unlock stages (timings.ts, UNLOCK_TIMING_STAGES). */
  ready: StatusResult & { warning?: 'storage_unavailable'; timings?: Record<string, number> };
  /**
   * The mainnet demo: the vault of an app Hana staff switched to it says so, with its rules (sent by a dev
   * testnet build only, after the hello and whenever GET /v1/app changes it; null once off). The SDK's EVM provider
   * then lets exactly `evmChains` through its early test-networks check; the vault still decides every request. An SDK that
   * predates it drops it.
   */
  mainnetDemo: MainnetDemoState | null;
  /**
   * The prices the vault values requests with: sent before `mainnetDemo` when the demo turns on, and whenever they
   * change. A separate event so that an SDK that predates it keeps the `mainnetDemo` event it can read, and simply
   * drops this one. The whole book (eight assets: SOL, SUI, S and USDT included) to an SDK from
   * MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN and MAINNET_DEMO_SONIC_SDK_MIN, else its four-asset view (mainnetDemoPagePrices):
   * a 0.9.0 SDK's check takes exactly ETH, XLM, USDC and EURC and drops anything else (mainnetDemoPricesForSdk). This
   * SDK's check takes either.
   */
  mainnetDemoPrices: MainnetDemoPricesEvent;
  accountsChanged: { addresses: PortAddresses | null };
  /**
   * The session in this tab ended without a request from this page (4900): its share was found revoked or gone,
   * another tab of the app logged out, or its record failed to open. `disconnectReason` comes just before it when the
   * vault knows why.
   */
  disconnect: { code: number };
  /**
   * Why the `disconnect` that comes right after it happened (sent only just before one, in the same turn): `signed_out`,
   * Hana ended this device's session because its share was revoked (Hana Home's "Sign out this device",
   * `revokeOtherDevices()` on another device, a newer sign-in of the app in another tab of this device, or the app's
   * settings). The SDK adds it to that `disconnect` for the page. A separate
   * event because `disconnect` takes exactly `{code}`: an SDK that predates this one keeps the `disconnect` it can read,
   * and simply drops this.
   */
  disconnectReason: { reason: DisconnectReason };
  sessionExpired: null;
  loginProgress: { stage: (typeof LOGIN_STAGES)[number] };
  ui: { launcher: 'show' | 'hide'; label: string };
  /**
   * Whether the launcher the next `ui {launcher: 'show'}` announces has a click action: true for a button that opens
   * a Hana window ("Review in Hana", "Sign in with Hana", an export), false for a short notice that does nothing
   * when clicked ("Signed by Hana under …"). Sent just before that `ui` event. A separate event because `ui` takes
   * exactly its two fields: an SDK that predates this one keeps the `ui` event it can read, and simply drops this.
   */
  launcherKind: { clickable: boolean };
  /**
   * Whether the vault has an approval popup open (one its launcher opened, or one the partner page opened that it
   * adopted). The SDK then reuses it instead of opening another in the next click.
   */
  approvalWindow: { open: boolean };
  /**
   * Quiet sign-in: an approval window the page opened while the wallet was loading took the vault's
   * hana:approve-wait and is on show, saying so. Only then does the SDK read that window's closing as the user's
   * "no" (4001). Sent only to an SDK of APPROVAL_WAIT_SDK_MIN or later.
   */
  approvalWaiting: null;
  autoApproved: { kind: SignMethod; chain: 'stellar' | 'evm'; contract: string; function: string };
  /**
   * The session's persistence changed after it was reported: today only to 'none', when the share and record made
   * after a login could not be made, so the next page load needs a full login.
   */
  persistenceChanged: { persistence: Persistence };
  /**
   * The current identity token changed: minted in this tab or another tab of the session (the per-app channel), or
   * null once the session ended (logout, expiry, revocation, a newer login).
   */
  identityTokenChanged: IdentityTokenState;
  // The spec's "Notices".
  /**
   * A sign-in method of the logged-in wallet was added (pending or active), became active, or was removed:
   * partners show pending ones with a way to cancel.
   */
  linkChanged: LinkChange;
  /**
   * The user shared their email with the app or stopped sharing it, on this device (the sheet, the approval
   * popup's account line). The vault dropped its cached identity token: the next getIdentityToken() has the email or
   * not. Sent only to an SDK of EMAIL_SHARING_SDK_MIN or later.
   */
  emailSharingChanged: { state: 'granted' | 'declined' };
  /**
   * NOT YET CONFIRMED: the addresses of the wallet this sign-in is opening, before its key has confirmed them, for
   * reading only (balances, a greeting). Sent only to a port that asked with `hana_unconfirmedAddresses` (an SDK of
   * 0.7.0 or later), only for an app Journear's staff switched on, after `loginProgress: chain`; never
   * through any other event or answer. `attempt` is new for each sign-in. Exactly one `unconfirmedAddressesEnd` with
   * the same `attempt` follows before the sign-in's answer.
   */
  unconfirmedAddresses: { attempt: string; addresses: UnconfirmedPortAddresses };
  /**
   * What became of the `unconfirmedAddresses` of `attempt`: `confirmed` (the key derived the same addresses; sent just
   * before `loginProgress: done`, after which the ordinary addresses arrive as always) or `discard` (anything else:
   * throw them away and remove anything shown from them).
   */
  unconfirmedAddressesEnd: { attempt: string; outcome: 'confirmed' | 'discard' };
}

/** Why a session ended, where the vault knows it for certain (the `disconnectReason` event). */
export const DISCONNECT_REASONS = ['signed_out'] as const;
export type DisconnectReason = (typeof DISCONNECT_REASONS)[number];
export const isDisconnectReason = (v: unknown): v is DisconnectReason => (DISCONNECT_REASONS as readonly unknown[]).includes(v);

export type PortEventName = keyof PortEventMap;
export type PortEvent = { [E in PortEventName]: { v: 1; event: E; data: PortEventMap[E] } }[PortEventName];

const EVENTS: { [E in PortEventName]: (d: unknown) => boolean } = {
  connected: (d) => d === null,
  mainnetDemo: (d) => d === null || isMainnetDemoState(d),
  mainnetDemoPrices: (d) => parseMainnetDemoPricesEvent(d, null) !== null,
  ready: (d) =>
    isPlainObject(d) && (d.warning === undefined || d.warning === 'storage_unavailable') && (d.timings === undefined || isTimings(d.timings)) && isStatusResult(d, ['warning', 'timings']),
  accountsChanged: (d) => isPlainObject(d) && exactKeys(d, ['addresses']) && (d.addresses === null || isPortAddresses(d.addresses)),
  disconnect: (d) => isPlainObject(d) && exactKeys(d, ['code']) && isInt(d.code, 0, 9999),
  disconnectReason: (d) => isPlainObject(d) && exactKeys(d, ['reason']) && isDisconnectReason(d.reason),
  sessionExpired: (d) => d === null,
  loginProgress: (d) => isPlainObject(d) && exactKeys(d, ['stage']) && (LOGIN_STAGES as readonly unknown[]).includes(d.stage),
  ui: (d) => isPlainObject(d) && exactKeys(d, ['launcher', 'label']) && (d.launcher === 'show' || d.launcher === 'hide') && isStr(d.label, 0, 80),
  launcherKind: (d) => isPlainObject(d) && exactKeys(d, ['clickable']) && typeof d.clickable === 'boolean',
  approvalWindow: (d) => isPlainObject(d) && exactKeys(d, ['open']) && typeof d.open === 'boolean',
  approvalWaiting: (d) => d === null,
  autoApproved: (d) =>
    isPlainObject(d) && exactKeys(d, ['kind', 'chain', 'contract', 'function']) && isSignMethod(d.kind) && isChain(d.chain) && isStr(d.contract, 1, 128) && isStr(d.function, 1, 128),
  persistenceChanged: (d) => isPlainObject(d) && exactKeys(d, ['persistence']) && isPersistence(d.persistence),
  identityTokenChanged: isIdentityTokenState,
  linkChanged: isLinkChange,
  emailSharingChanged: (d) => isPlainObject(d) && exactKeys(d, ['state']) && (d.state === 'granted' || d.state === 'declined'),
  unconfirmedAddresses: (d) => isPlainObject(d) && exactKeys(d, ['attempt', 'addresses']) && isEarlyAttempt(d.attempt) && isUnconfirmedPortAddresses(d.addresses),
  unconfirmedAddressesEnd: (d) => isPlainObject(d) && exactKeys(d, ['attempt', 'outcome']) && isEarlyAttempt(d.attempt) && (d.outcome === 'confirmed' || d.outcome === 'discard'),
};

/** Validates a vault → SDK event, or null. */
export function parsePortEvent(data: unknown): PortEvent | null {
  if (!isPlainObject(data) || messageSize(data, MESSAGE_MAX_BYTES) === Number.POSITIVE_INFINITY) return null;
  if (!exactKeys(data, ['v', 'event'], ['data']) || data.v !== PROTOCOL_VERSION || typeof data.event !== 'string' || !Object.hasOwn(EVENTS, data.event)) return null;
  const event = data.event as PortEventName;
  const payload = Object.hasOwn(data, 'data') ? data.data : null;
  return EVENTS[event](payload) ? ({ v: 1, event, data: payload } as PortEvent) : null;
}

/** True if `data` is a port message from the vault that is an event (has `event`), so the SDK routes it there. */
export const isPortEventShape = (data: unknown): boolean => isPlainObject(data) && Object.hasOwn(data, 'event');

// ---- window messages ----

export type GoogleClientMode = 'own' | 'shared';

// Approval request kinds and contexts are approval.ts's (ApprovalKind, ApprovalContext): the digest binds the kind,
// and the popup's decoders and the auto-approve matcher switch on it. APPROVAL_KIND maps each sign method to its kind.

export interface WindowMessageMap {
  /** SDK → vault, with the MessageChannel port transferred. */
  'hana:hello': { sdk: string };
  /** Login popup (or export-mode child) → vault (or export window). */
  'hana:auth-hello': Record<string, never>;
  /** Vault (or export window) → login popup. Carries relayKey, the one session secret that crosses postMessage. */
  'hana:auth-params': {
    pk: string;
    appName: string;
    parentOrigin: string;
    scopeId: string;
    signer: string;
    /**
     * The app's Google client, or null for an app that doesn't offer Google: null together with `mode`, and only with
     * `methods` that have no Google (and never for a Google link task, or the email record of a Google sign-in).
     */
    clientId: string | null;
    mode: GoogleClientMode | null;
    sessionPublicKey: Uint8Array;
    expiresAtMs: number;
    salt: Uint8Array;
    keyIndex: number;
    maxUses: number;
    nonce: string;
    relayId: string;
    relayKey: Uint8Array;
    /**
     * Email login: the methods the popup offers, present only when email or a passkey is among them (a
     * Google-only app's message is exactly the one older pages take); `method` skips the chooser; `emailHint` prefills the address.
     * `passkey` is offered only with `passkeyExpiresAtMs` and the follow-up key, and only to a page on PASSKEY_SDK_MIN or later.
     * `method: 'passkey'` (the page asked for one by name, since 0.8.0): only with `passkey` among `methods`; the window
     * opens on its passkey step instead of the chooser (the device's prompt still waits for a click in the window).
     */
    methods?: LoginMethod[];
    method?: LoginMethod;
    emailHint?: string;
    /**
     * A sign-in that offers a passkey: the end time of the passkey's proof (`expires_at_ms`, on the vault's
     * server-corrected clock). The window builds the challenge from it, this message's `scopeId` (the audience
     * `passkey:<scopeId>`) and the session nonce it recomputes; the vault builds the proof from the same values.
     */
    passkeyExpiresAtMs?: number;
    /**
     * The backup chosen at sign-up may be offered (email only): sent only with `passkey` and `email` among `methods`,
     * when the vault read on both NEAR providers that the contract takes it (`get_config` lists `retire_delay_ms`).
     */
    signupBackup?: true;
    /**
     * Linking: the follow-up channel's key (core links.ts `followSlot`), sent only in a login
     * that offers email (or a link task): after Google's answer the popup waits for the vault's follow-up notices
     * (google-match's screens, link banners) and answers them through the relay, end-to-end encrypted under relayKey.
     */
    followKey?: Uint8Array;
    /**
     * token_first: a login of an app without email login, in an env with an email issuer. The popup asks Google
     * for the email in the login's own request and relays the access token in follow-up slot 1, for the issuer's user
     * directory only: no google-match, no follow-up notices; the popup closes once the ID token is relayed.
     * Only with `followKey`, never with `task`, nor with `methods` that offer email (a passkey offered beside Google
     * keeps it: slot 1 is only ever a Google sign-in's).
     */
    emailRecord?: true;
    /**
     * `hana.linkAccount({method})`: this popup signs in the new method with `prove` (its nonce or email commitment)
     * instead of a login; the session fields are unused. Then the vault asks (follow-up `prove`) for the account's.
     * `backup`: the wallet was made with a passkey, so the new method is its backup and that passkey confirms it (the
     * window opens on its "Add a backup" screen, and the account's `prove` is the passkey's).
     */
    task?: { kind: 'link'; provider: TokenLoginMethod; prove: FollowProve; backup?: true };
    /**
     * The app's logo (logo.ts), shown beside its name; present only when the app has one on the files origin
     * the vault's build pins, so an app without a logo sends exactly the message older pages take.
     */
    logoUrl?: string;
    /**
     * An app whose `identity_email` is `at_login`: the popup doesn't close at the end of the sign-in; it goes to
     * `/share-email?from=login`, where the vault shows the email sharing sheet if this user hasn't answered it yet.
     */
    emailShare?: true;
    /** The other apps that use this wallet (OtherApps), shown under who is asking. Only when there is one. */
    otherApps?: OtherApps;
    /**
     * The vault doesn't know whether other apps use this wallet (no answer yet, none kept): the window says they may.
     * Never beside `otherApps`.
     */
    otherAppsUnknown?: true;
    /** Where the page asking sits (FrameSite), only when it is framed. */
    frame?: FrameSite;
  };
  /**
   * Hana Home page → its own sign-in child (`/login?mode=home`), in answer to the child's `hana:auth-hello`. The nonce
   * commits to the Home key, its end and salt (home.ts `homeNonce`), never to a session, so the token Google answers can
   * open nothing on chain. Carries relayKey, as `hana:auth-params` does. The child takes it only from its same-origin
   * opener on the Home page.
   */
  'hana:home-params': {
    signer: string;
    clientId: string;
    homePublicKey: Uint8Array;
    expiresAtMs: number;
    salt: Uint8Array;
    nonce: string;
    relayId: string;
    relayKey: Uint8Array;
    /**
     * `clientId` is Hana Home's exit Google client: Google answers to `/home/callback`, the exit client's only redirect,
     * never to `/login/callback`. Absent for the shared client.
     */
    exit?: true;
  };
  /**
   * Hana Home page → its own sign-in child (`/login?mode=home`), for opening one app's wallet: a session of exactly one
   * use and key index 0 in `scopeId`, whose nonce (`sessionNonce`) the child recomputes from these fields. The child
   * asks Google to sign the user in again (`max_age=0`). Carries relayKey; taken only from the same-origin opener on
   * the Home page. It names no app and carries no partner string.
   */
  'hana:home-derive-params': {
    signer: string;
    clientId: string;
    scopeId: string;
    sessionPublicKey: Uint8Array;
    expiresAtMs: number;
    salt: Uint8Array;
    nonce: string;
    relayId: string;
    relayKey: Uint8Array;
    /** As `hana:home-params`: the exit Google client, answered to `/home/callback`. */
    exit?: true;
  };
  /**
   * Hana Home page → its own sign-in child (`/login?mode=home`), to cancel one link that is still waiting: a Google
   * sign-in whose nonce is the contract's `link_change` "cancel" nonce over (signer, scope, root, member, epoch, salt),
   * which the child recomputes from these fields (`linkChangeNonce`), so the child never sends Google a nonce for any
   * other change. The shared Google client only (no `exit`: the exit client can't make link changes). Carries relayKey;
   * taken only from the same-origin opener on the Home page. It names no app.
   */
  'hana:home-cancel-params': {
    signer: string;
    clientId: string;
    scopeId: string;
    /** The account root's identity key, hex. */
    rootKey: string;
    /** The waiting member's identity key, hex. */
    memberKey: string;
    epoch: number;
    salt: Uint8Array;
    nonce: string;
    relayId: string;
    relayKey: Uint8Array;
  };
  /**
   * Hana Home page → its own sign-in child (`/login?mode=home`), for a backup to ask to remove the passkey a wallet
   * was made with: a Google sign-in whose nonce is the contract's `link_change` "retire-root" nonce over
   * (signer, scope, root, actor, epoch, salt), which the child recomputes from these fields (`linkChangeNonce`, the
   * action fixed there), so this message can never make the child ask Google for any other change's nonce, and the
   * cancel's message can never make it ask for this one. `rootKey` is the passkey's identity key, `actorKey` the
   * asking backup's own (the nonce's member field names the actor for a removal). The shared Google client only (no
   * `exit`). Carries relayKey; taken only from the same-origin opener on the Home page. It names no app.
   */
  'hana:home-retire-params': {
    signer: string;
    clientId: string;
    scopeId: string;
    /** The account root's identity key (the passkey's), hex. */
    rootKey: string;
    /** The asking backup's own identity key, hex. */
    actorKey: string;
    epoch: number;
    salt: Uint8Array;
    nonce: string;
    relayId: string;
    relayKey: Uint8Array;
  };
  /**
   * Login popup → vault: the popup is about to navigate to Google (`google`, from any Hana page, every time), it is
   * back from Google on Hana's callback with its opener (`back`), the code was sent (`email_code`, from
   * `/login/email`), the device's passkey sheet is up (`passkey`, only in a login that offered a passkey), the popup
   * relayed its answer and is closing itself (`relayed`), or the vault's `leave` notice let
   * it go and it is closing itself while the wallet loads in the app (`left`). A signal only: it carries nothing, and the vault takes it only from the window its pending login answered.
   * In a login that offered email `google` and `email_code` are also the partner's `loginProgress`; `google` and
   * `back` and `relayed` tell the vault's watch on the popup's window a navigation or a self-close from a
   * user's close.
   */
  'hana:auth-progress': { stage: 'google' | 'email_code' | 'passkey' | 'relayed' | 'back' | 'left' };
  /**
   * Vault → login popup: the vault took the popup's `hana:auth-progress` of that stage (from the popup it
   * answered). A page that signals and then navigates or closes waits for it, up to the web package's
   * SIGNAL_ACK_WAIT_MS, so Chromium's null `event.source` on a message posted just before a navigation can't drop the
   * signal. Carries nothing but the stage; the popup takes it only from vaultOrigin and a window it signalled.
   */
  'hana:auth-progress-ack': { stage: 'google' | 'email_code' | 'passkey' | 'relayed' | 'back' | 'left' };
  /**
   * Approval popup → vault, immediately before its hana:approve-hello (messages from one window arrive in order): this
   * window takes `ownAddresses` with the `sui` and `solana` keys (`own: 2`), and also a Sodax deposit from Solana with
   * its details, `sodaxData` (`own: 3`). The vault sends the wide form only to a window that said so, and the details
   * only to one that said 3, each only beside a request that needs it; an older vault ignores the message (a type it
   * doesn't list), and an older window never sends it, so it gets exactly the older message.
   */
  'hana:approve-takes': { own: 2 | 3 };
  'hana:approve-hello': Record<string, never>;
  'hana:approve-request': {
    id: string;
    appName: string;
    parentOrigin: string;
    kind: ApprovalKind;
    chain: WalletChain;
    address: string;
    bytes: Uint8Array;
    context: ApprovalContext;
    position: number;
    queued: number;
    /**
     * Present when the app has an auto-approve policy in force: its label, whether the user's consent to it is active
     * (the popup then offers "Stop auto-approving"), and why this request wasn't auto-approved (a matcher reason).
     */
    autoApprove?: AutoApproveNote;
    /**
     * The user's auto-approve consent covers this request, and it is asked only because auto-approve is paused (no
     * approval from the user for a while): the popup says so in one line, and that approving turns it back on. The
     * vault decides; the popup only shows it. Never together with `autoApprove`. It is no part of what is approved:
     * the digest, the bytes and the Approve button are the same with it or without it.
     */
    autoApprovePaused?: true;
    /** A pk_test_ app: the popup says that Hana signs only for test networks for it. */
    testApp?: true;
    /**
     * A pk_test_ app with Hana's mainnet demo on, as the vault last read it: the popup's test-app note then says what
     * the demo allows. Absent otherwise, so the message is exactly the older one.
     */
    mainnetDemo?: true;
    /**
     * With `mainnetDemo`: the vault's one Sonic switch is on (core mainnetDemoSonicOn), so the window reads a Sonic
     * request with the Sonic config and its lists of networks name Sonic. Absent otherwise.
     */
    mainnetDemoSonic?: true;
    /**
     * The app's logo (logo.ts), shown beside its name; present only when the app has one on the files origin
     * the vault's build pins, so an app without a logo sends exactly the message older pages take.
     */
    logoUrl?: string;
    /**
     * The session's Support ID (`HANA-XXXX-XXXX`), shown on the account line; present only when the
     * session has one, so a session without it sends exactly the message older pages take.
     */
    supportId?: string;
    /**
     * The session's address is shared with this app: the account line offers "Stop sharing"
     * (`hana:email-revoke`). Present only then, so other requests send exactly the message older pages take.
     */
    emailShared?: true;
    /**
     * The mainnet demo's price book: present only on a demo request, so every other request sends the message
     * older pages take. The popup checks it itself with parseMainnetDemoPrices and shows the fixed table's value when
     * it refuses it; the vault has already decided the request with the same book.
     */
    demoPrices?: unknown;
    /**
     * The partner label documents (their text, `journear-labels/1`) the vault took from its own `GET /v1/app`
     * read under its freshness window (PARTNER_LABELS_FRESH_MS), after its own hash, parse, network and duplicate
     * checks, for this request's chain. The popup parses each again with its own parser and shows a label only for a
     * request that matches one exactly. Present only when there is one, so every other request sends the message older
     * pages take.
     */
    partnerLabels?: string[];
    /**
     * What only the chain can tell a label match, as the vault read it: for a NEAR request to an account a label
     * describes, that account's code hash (canonical base58 of 32 bytes) when both of the env's providers agreed on it
     * at a final block. Only beside `partnerLabels`; the popup uses it only when `account` is the request's receiver.
     */
    partnerLabelFacts?: { near: { account: string; codeHash: string } };
    /** The other apps that use this wallet (OtherApps), shown under who is asking. Only when there is one. */
    otherApps?: OtherApps;
    /**
     * The vault doesn't know whether other apps use this wallet (no answer yet, none kept): the window says they may.
     * Never beside `otherApps`.
     */
    otherAppsUnknown?: true;
    /** Where the page asking sits (FrameSite), only when it is framed. */
    frame?: FrameSite;
    /**
     * The session's own addresses (OwnAddresses), from the vault's own session: present only on a request the vault
     * itself reads completely as a Sodax deposit with hub calls (a swap or the bridge, core sodaxOwnAddresses), so
     * every other request sends exactly the message older pages take. The window takes it only as the validator
     * allows (isOwnAddresses: the signing chain's address equal to `address`). It is no part of what is approved: the
     * digest, the bytes and the Approve button are the same with it or without it. Only the reviewed program calls read it (with the window's switch `reviewedPrograms` on).
     */
    ownAddresses?: OwnAddresses;
    // Plan piece M5g.
    /**
     * A Sodax deposit from Sui that hands over whole coins, in the staff mainnet demo: the coins and their total as
     * both of the vault's mainnet providers gave it (SuiWholeCoinField), so the window can read the deposit with its
     * amount, show it and value it against the cap. Only beside the wide `ownAddresses` (a window that said it takes
     * them), on a Sui transaction. The window's reader uses it only when its coins are exactly the deposit's (id,
     * version and digest); like `ownAddresses` it is no part of what is approved.
     */
    suiWholeCoin?: SuiWholeCoinField;
    /**
     * A Sodax deposit from Solana in the staff mainnet demo: the details the app handed over with it (the request's
     * `sodaxData`, as the port took it), so the window can read the deposit. Only beside the wide `ownAddresses` (a
     * window that said `own: 3`), on a Solana transaction. Only their keccak256 is trusted, against the hash the signed
     * bytes hold: the window must not show or value anything from them before that check passes. Like `ownAddresses`
     * it is no part of what is approved (the bytes bind its hash).
     */
    sodaxData?: SodaxDataHex;
  };
  'hana:approve-result': { id: string; approved: boolean; digest: Uint8Array };
  'hana:approve-bye': Record<string, never>;
  /**
   * Vault → approval popup: close now, without answering. Sent when the request a partner-opened popup was
   * opened for ended without an approval screen (auto-approved under the accepted policy, or refused), when the vault
   * already has a popup in use, and when the vault drops its popup (logout, a stale window).
   */
  'hana:approve-close': Record<string, never>;
  /**
   * Vault → approval popup: this vault answers every result (hana:approve-answered). Sent once per popup, after
   * the first request it shows (again after a reload's hello). A popup told so says "Approved" / "Allowed" only on the
   * vault's `approved`; a popup never told (an older vault) answers as before. A page that predates it drops it.
   */
  'hana:approve-confirms': Record<string, never>;
  /**
   * Vault → approval popup: what the vault made of the popup's answer for `id` (hana:approve-result or
   * hana:consent-result): `approved` only when it took an approval with a matching digest within the request's 5 min;
   * `rejected` for everything else (a rejection, a mismatch, too late, an id it no longer has on show). For the consent
   * screen, an Allow taken is answered only once the consent is recorded and stored: `approved` then, or
   * `not_recorded` when that failed or its outcome is unknown (nothing is allowed; the popup says "Not allowed").
   */
  'hana:approve-answered': { id: string; outcome: 'approved' | 'rejected' | 'not_recorded' };
  /**
   * Quiet sign-in. Vault → a partner-opened approval popup it adopted while a sign-in is loading the wallet,
   * before any request: `loading` (hold the adopt timeout and say "Almost ready…"), `slow` (say "Taking a bit
   * longer…"), `done` (the wallet is ready: the adopt timeout runs from now). It carries nothing of a request. A page
   * that predates it drops it and closes after its adopt timeout, as before.
   */
  'hana:approve-wait': { state: ApproveWaitState };
  /** Approval popup → vault: it took hana:approve-wait `loading` and is showing the wait. */
  'hana:approve-waiting': Record<string, never>;
  /**
   * Vault → approval popup, only in a build with the early layout on: who is asking, sent just before
   * hana:approve-wait so the waiting window's header can show it. The same facts as the request's own header, and
   * nothing of a request. A page that predates it (or has the switch off) drops it and shows the wait's words alone.
   */
  'hana:approve-app': {
    appName: string;
    parentOrigin: string;
    /** A pk_test_ app. */
    testApp?: true;
    /** That test app has the mainnet demo on (only with `testApp`). */
    mainnetDemo?: true;
    logoUrl?: string;
    /** Where the page asking sits (FrameSite), only when it is framed. */
    frame?: FrameSite;
  };
  /**
   * Vault → approval popup, only in a build with the early layout on, to a window waiting for the wallet: the message
   * it will be asked to approve, exactly as it will be signed (`bytes` as in hana:approve-request), so the window can
   * show it before there is an account. It asks nothing: the hana:approve-request with the same `id`, sent once the
   * wallet is ready and every check has passed, does. A page that predates it (or has the switch off) drops it.
   */
  'hana:approve-early': { id: string; kind: EarlyMessageKind; bytes: Uint8Array };
  /**
   * Approval popup → vault: Cancel was pressed in a window still waiting for its request, just before
   * hana:approve-bye. It answers no request the window was sent (it showed none). A vault that predates it drops it and
   * takes the bye as before.
   */
  'hana:approve-cancel': Record<string, never>;
  'hana:export-hello': Record<string, never>;
  'hana:export-context': {
    pk: string;
    appName: string;
    parentOrigin: string;
    scopeId: string;
    signer: string;
    keyIndex: number;
    chain: WalletChain;
    address: string;
    /**
     * The vault session's end (server-corrected ms): the export window erases the key and ends no later than this
     *. Optional so an older vault bundle's context still parses.
     */
    sessionExpiresAtMs?: number;
    /**
     * The app's logo (logo.ts), shown beside its name; present only when the app has one on the files origin
     * the vault's build pins, so an app without a logo sends exactly the message older pages take.
     */
    logoUrl?: string;
    /** Where the page asking sits (FrameSite), only when it is framed. */
    frame?: FrameSite;
    /**
     * Only for a wallet a passkey opened: the passkey identity's `sub` (64 lowercase hex characters, a hash of
     * its public key: public chain data). The export window then confirms with a passkey, and takes only the proof
     * of this very passkey. Absent for every other wallet, so their message is exactly the one older pages take.
     */
    passkeySub?: string;
  };
  /**
   * Vault → export window: the session ended (logout, revoke, expiry, a newer login) or the vault's export job did;
   * the window erases the key and ends the export.
   */
  'hana:export-end': Record<string, never>;
  /** Vault → approval popup: the consent screen for the app's auto-approve policy. */
  'hana:consent-request': {
    id: string;
    appName: string;
    parentOrigin: string;
    /** The normalized policy; the popup validates it and recomputes policyId itself before display. */
    policy: Record<string, unknown>;
    policyId: string;
    /** When the consent would end: min(now + maxConsentMs, session expiry). */
    expiresAtMs: number;
    position: number;
    queued: number;
    /** A pk_test_ app (as in hana:approve-request). */
    testApp?: true;
    /** The mainnet demo is on for it (as in hana:approve-request). */
    mainnetDemo?: true;
    /** With `mainnetDemo`: the vault's Sonic switch is on (as in hana:approve-request). */
    mainnetDemoSonic?: true;
    /**
     * The app's logo (logo.ts), shown beside its name; present only when the app has one on the files origin
     * the vault's build pins, so an app without a logo sends exactly the message older pages take.
     */
    logoUrl?: string;
    /** The other apps that use this wallet (as in hana:approve-request). */
    otherApps?: OtherApps;
    /** As in hana:approve-request. */
    otherAppsUnknown?: true;
    /** Where the page asking sits (FrameSite), only when it is framed. */
    frame?: FrameSite;
  };
  /** Approval popup → vault: Allow (guarded like Approve) or Decline, with consentDigest of what it rendered. */
  'hana:consent-result': { id: string; allowed: boolean; digest: Uint8Array };
  /** Approval popup → vault: "Stop auto-approving". */
  'hana:auto-approve-stop': Record<string, never>;
  /**
   * The email sharing sheet (`/share-email`) → vault, from the login popup at the end of an `at_login` sign-in
   * or from the window `requestEmailSharing()` opened. The vault answers only a window it expects.
   */
  'hana:email-share-hello': Record<string, never>;
  /**
   * Vault → the sheet: what to ask. `state` is the session's for its address (`granted`: the sheet offers "Stop
   * sharing"). The address isn't here: the sheet reads it from the API (`POST /v1/identity/email-consent/preview`) with
   * `sealedEmail` and `proof`, a single-use session proof the vault made for that, so the vault never sees it.
   */
  'hana:email-share-request': {
    pk: string;
    appName: string;
    parentOrigin: string;
    /** The app signs users in with its own Google client: the sheet says Google may give it the address anyway. */
    ownGoogleClient: boolean;
    state: 'not_asked' | 'declined' | 'granted';
    sealedEmail: string;
    proof: { sessionPublicKey: Uint8Array; issuedAtMs: number; nonce: Uint8Array; signature: Uint8Array };
    logoUrl?: string;
    /** Where the page asking sits (FrameSite), only when it is framed. */
    frame?: FrameSite;
  };
  /** Vault → the sheet: nothing to ask (already answered, sharing off, no address): the window closes. */
  'hana:email-share-close': Record<string, never>;
  /**
   * The sheet → vault: the user's answer. `granted` (Share email), `declined` (Not now), `revoke` (Stop sharing, on an
   * already shared address), `keep` (Done, on an already shared address).
   */
  'hana:email-share-answer': { answer: 'granted' | 'declined' | 'revoke' | 'keep' };
  /** Vault → the sheet: the answer was recorded (`state`) or couldn't be (`failed`); the sheet closes. */
  'hana:email-share-done': { state: 'granted' | 'declined' | 'failed' };
  /**
   * The approval popup's account line → vault: "Stop sharing" (the request carried `emailShared`). The
   * vault revokes every address of this app and account, then answers `hana:email-revoked`.
   */
  'hana:email-revoke': Record<string, never>;
  'hana:email-revoked': { ok: boolean };
}

/** hana:approve-request's note on the app's auto-approve policy. */
export interface AutoApproveNote {
  label: string;
  active: boolean;
  /** The matcher's reason (policy/match.ts AutoApproveReason) when an active consent didn't cover this request. */
  reason?: string;
}

export type WindowMessageType = keyof WindowMessageMap;
export type WindowMessage<T extends WindowMessageType = WindowMessageType> = { [K in T]: { v: 1; t: K } & WindowMessageMap[K] }[T];

/** 128-bit random request id, 32 lowercase hex characters (approval requests). */
export const newRequestId = (): string => toHex(crypto.getRandomValues(new Uint8Array(16)));
const isRequestId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/u.test(v);

function isApprovalContext(v: unknown): v is ApprovalContext {
  if (!isPlainObject(v)) return false;
  if (Object.keys(v).length === 0) return true;
  if (exactKeys(v, ['networkPassphrase'])) return isStr(v.networkPassphrase, 1, PASSPHRASE_MAX);
  if (exactKeys(v, ['chainId'])) return isInt(v.chainId, 1, Number.MAX_SAFE_INTEGER);
  if (exactKeys(v, ['nearNetwork'])) return isNearNetwork(v.nearNetwork);
  if (exactKeys(v, ['solanaNetwork'])) return isSolanaNetwork(v.solanaNetwork);
  if (exactKeys(v, ['suiNetwork'])) return isSuiNetwork(v.suiNetwork);
  return false;
}

/** The approval kind of each sign method (the `kind` of hana:approve-request and of the approval digest). */
export const APPROVAL_KIND: Readonly<Record<SignMethod, ApprovalKind>> = {
  stellar_signTransaction: 'stellar_tx',
  stellar_signAuthEntry: 'stellar_auth_entry',
  stellar_signMessage: 'stellar_message',
  eth_signTransaction: 'evm_tx',
  personal_sign: 'personal_sign',
  eth_signTypedData_v4: 'eip712',
  hana_signRaw: 'raw',
  near_signTransaction: 'near_tx',
  near_signMessage: 'near_message',
  near_signDelegateAction: 'near_delegate',
  evm_sendSponsored: 'evm_sponsored',
  solana_signTransaction: 'solana_tx',
  sui_signTransaction: 'sui_tx',
  solana_signMessage: 'solana_message',
  sui_signPersonalMessage: 'sui_message',
};
/** The approval kinds of EARLY_SIGN_METHODS: what hana:approve-early can carry. */
export type EarlyMessageKind = 'personal_sign' | 'stellar_message' | 'near_message';
const isEarlyMessageKind = (v: unknown): v is EarlyMessageKind => EARLY_SIGN_METHODS.some((m) => APPROVAL_KIND[m] === v);
/** The longest message shown before the wallet is there. The port's and the window's limits hold it with room to spare. */
export const EARLY_MESSAGE_MAX_BYTES = 4096;
const isApprovalKind = (v: unknown): v is ApprovalKind => (APPROVAL_KINDS as readonly unknown[]).includes(v);

/** approval.ts's check that kind, chain, context and bytes fit together, as a predicate. */
function isApprovalSubject(m: Obj): boolean {
  try {
    validateApprovalSubject(m as never);
    return true;
  } catch {
    return false;
  }
}

/** A sign-in window's progress signal. `passkey`: the device's passkey sheet is up (a sign-in that offered a passkey). */
const isAuthProgressStage = (v: unknown): boolean => v === 'email_code' || v === 'google' || v === 'passkey' || v === 'relayed' || v === 'back' || v === 'left';

/**
 * auth-params' Google client against what the message offers. Google is offered when `methods` names it, or when there
 * is no `methods` at all (a Google-only app's message). Offered: a client and its mode. Not offered: both null, no
 * passkey (offered only beside Google, as isAppConfig has it), and nothing that only a Google sign-in uses.
 */
function authGoogleFields(m: Obj): boolean {
  if (!Array.isArray(m.methods) || m.methods.includes('google')) return isClientId(m.clientId) && (m.mode === 'own' || m.mode === 'shared');
  return m.clientId === null && m.mode === null && !(m.methods as unknown[]).includes('passkey') && m.emailRecord === undefined && !(isPlainObject(m.task) && m.task.provider === 'google');
}

const FIELDS: { [K in WindowMessageType]: (m: Obj) => boolean } = {
  'hana:hello': (m) => exactKeys(m, ['v', 't', 'sdk']) && typeof m.sdk === 'string' && /^[0-9A-Za-z.+-]{1,32}$/u.test(m.sdk),
  'hana:auth-hello': (m) => exactKeys(m, ['v', 't']),
  'hana:auth-params': (m) =>
    exactKeys(m, ['v', 't', 'pk', 'appName', 'parentOrigin', 'scopeId', 'signer', 'clientId', 'mode', 'sessionPublicKey', 'expiresAtMs', 'salt', 'keyIndex', 'maxUses', 'nonce', 'relayId', 'relayKey'], ['methods', 'method', 'emailHint', 'followKey', 'task', 'emailRecord', 'logoUrl', 'emailShare', 'otherApps', 'otherAppsUnknown', 'frame', 'passkeyExpiresAtMs', 'signupBackup']) &&
    (m.logoUrl === undefined || isLogoUrl(m.logoUrl)) &&
    (m.signupBackup === undefined || (m.signupBackup === true && Array.isArray(m.methods) && m.methods.includes('passkey') && m.methods.includes('email'))) &&
    (m.frame === undefined || isFrameSite(m.frame, m.parentOrigin)) &&
    otherAppsFields(m) &&
    (m.emailShare === undefined || (m.emailShare === true && m.task === undefined)) &&
    (m.followKey === undefined || (isBytes(m.followKey, 32, 32) && (Array.isArray(m.methods) || m.task !== undefined || m.emailRecord === true))) &&
    (m.emailRecord === undefined || (m.emailRecord === true && m.followKey !== undefined && (m.methods === undefined || !(m.methods as unknown[]).includes('email')) && m.task === undefined)) &&
    (m.task === undefined ||
      (m.followKey !== undefined &&
        isPlainObject(m.task) &&
        exactKeys(m.task, ['kind', 'provider', 'prove'], ['backup']) &&
        m.task.kind === 'link' &&
        (m.task.backup === undefined || m.task.backup === true) &&
        isTokenLoginMethod(m.task.provider) &&
        isFollowProve(m.task.prove) &&
        m.task.prove.method === m.task.provider &&
        m.method === undefined &&
        m.emailHint === undefined)) &&
    (m.methods === undefined || (isOfferedMethods(m.methods) && (m.methods.includes('email') || m.methods.includes('passkey')))) &&
    // A passkey: its proof's end time beside it, and the follow-up channel (the vault's answers before the wallet opens).
    (Array.isArray(m.methods) && m.methods.includes('passkey') ? isMs(m.passkeyExpiresAtMs) && m.followKey !== undefined : m.passkeyExpiresAtMs === undefined) &&
    (m.method === undefined || (isLoginMethod(m.method) && Array.isArray(m.methods) && m.methods.includes(m.method))) &&
    (m.emailHint === undefined || (isEmailHint(m.emailHint) && (m.method === undefined || m.method === 'email') && Array.isArray(m.methods) && m.methods.includes('email'))) &&
    isPublishableKey(m.pk) &&
    isAppName(m.appName) &&
    isOrigin(m.parentOrigin) &&
    isScopeId(m.scopeId) &&
    isNearAccountId(m.signer) &&
    authGoogleFields(m) &&
    isBytes(m.sessionPublicKey, 32, 32) &&
    isMs(m.expiresAtMs) &&
    isBytes(m.salt, SALT_MIN_BYTES, SALT_MAX_BYTES) &&
    isInt(m.keyIndex, 0, KEY_INDEX_LIMIT) &&
    isInt(m.maxUses, 1, MAX_USES_LIMIT) &&
    isNonce(m.nonce) &&
    isRelayId(m.relayId) &&
    isBytes(m.relayKey, 32, 32),
  'hana:home-params': (m) =>
    exactKeys(m, ['v', 't', 'signer', 'clientId', 'homePublicKey', 'expiresAtMs', 'salt', 'nonce', 'relayId', 'relayKey'], ['exit']) &&
    (m.exit === undefined || m.exit === true) &&
    isNearAccountId(m.signer) &&
    isClientId(m.clientId) &&
    isBytes(m.homePublicKey, 32, 32) &&
    isMs(m.expiresAtMs) &&
    isBytes(m.salt, 32, 32) &&
    isNonce(m.nonce) &&
    isRelayId(m.relayId) &&
    isBytes(m.relayKey, 32, 32),
  'hana:home-derive-params': (m) =>
    exactKeys(m, ['v', 't', 'signer', 'clientId', 'scopeId', 'sessionPublicKey', 'expiresAtMs', 'salt', 'nonce', 'relayId', 'relayKey'], ['exit']) &&
    (m.exit === undefined || m.exit === true) &&
    isNearAccountId(m.signer) &&
    isClientId(m.clientId) &&
    isScopeId(m.scopeId) &&
    isBytes(m.sessionPublicKey, 32, 32) &&
    isMs(m.expiresAtMs) &&
    isBytes(m.salt, SALT_MIN_BYTES, SALT_MAX_BYTES) &&
    isNonce(m.nonce) &&
    isRelayId(m.relayId) &&
    isBytes(m.relayKey, 32, 32),
  'hana:home-cancel-params': (m) =>
    exactKeys(m, ['v', 't', 'signer', 'clientId', 'scopeId', 'rootKey', 'memberKey', 'epoch', 'salt', 'nonce', 'relayId', 'relayKey']) &&
    isNearAccountId(m.signer) &&
    isClientId(m.clientId) &&
    isScopeId(m.scopeId) &&
    isIdentityKeyHex(m.rootKey) &&
    isIdentityKeyHex(m.memberKey) &&
    m.rootKey !== m.memberKey &&
    isMs(m.epoch) &&
    isBytes(m.salt, SALT_MIN_BYTES, SALT_MAX_BYTES) &&
    isNonce(m.nonce) &&
    isRelayId(m.relayId) &&
    isBytes(m.relayKey, 32, 32),
  'hana:home-retire-params': (m) =>
    exactKeys(m, ['v', 't', 'signer', 'clientId', 'scopeId', 'rootKey', 'actorKey', 'epoch', 'salt', 'nonce', 'relayId', 'relayKey']) &&
    isNearAccountId(m.signer) &&
    isClientId(m.clientId) &&
    isScopeId(m.scopeId) &&
    isIdentityKeyHex(m.rootKey) &&
    isIdentityKeyHex(m.actorKey) &&
    m.rootKey !== m.actorKey &&
    isMs(m.epoch) &&
    isBytes(m.salt, SALT_MIN_BYTES, SALT_MAX_BYTES) &&
    isNonce(m.nonce) &&
    isRelayId(m.relayId) &&
    isBytes(m.relayKey, 32, 32),
  'hana:auth-progress': (m) => exactKeys(m, ['v', 't', 'stage']) && isAuthProgressStage(m.stage),
  'hana:auth-progress-ack': (m) => exactKeys(m, ['v', 't', 'stage']) && isAuthProgressStage(m.stage),
  'hana:approve-takes': (m) => exactKeys(m, ['v', 't', 'own']) && (m.own === 2 || m.own === 3),
  'hana:approve-hello': (m) => exactKeys(m, ['v', 't']),
  'hana:approve-request': (m) => {
    if (!exactKeys(m, ['v', 't', 'id', 'appName', 'parentOrigin', 'kind', 'chain', 'address', 'bytes', 'context', 'position', 'queued'], ['autoApprove', 'testApp', 'mainnetDemo', 'mainnetDemoSonic', 'logoUrl', 'supportId', 'emailShared', 'demoPrices', 'partnerLabels', 'partnerLabelFacts', 'otherApps', 'otherAppsUnknown', 'frame', 'autoApprovePaused', 'ownAddresses', 'suiWholeCoin', 'sodaxData'])) return false;
    if (!otherAppsFields(m)) return false;
    if (m.suiWholeCoin !== undefined && (m.kind !== 'sui_tx' || m.chain !== 'sui' || m.ownAddresses === undefined || !isSuiWholeCoinField(m.suiWholeCoin))) return false;
    if (m.ownAddresses !== undefined && !isOwnAddresses(m.ownAddresses, m.kind, m.chain, m.address)) return false;
    if (m.sodaxData !== undefined && (m.kind !== 'solana_tx' || m.chain !== 'solana' || m.ownAddresses === undefined || !isSodaxDataHex(m.sodaxData))) return false;
    if (m.frame !== undefined && !isFrameSite(m.frame, m.parentOrigin)) return false;
    if (m.autoApprovePaused !== undefined && (m.autoApprovePaused !== true || m.autoApprove !== undefined)) return false;
    if (m.partnerLabels !== undefined && !isLabelTexts(m.partnerLabels)) return false;
    if (m.partnerLabelFacts !== undefined && (m.partnerLabels === undefined || !isLabelFacts(m.partnerLabelFacts))) return false;
    if (m.mainnetDemo !== undefined && (m.mainnetDemo !== true || m.testApp !== true)) return false;
    if (m.mainnetDemoSonic !== undefined && (m.mainnetDemoSonic !== true || m.mainnetDemo !== true)) return false;
    if (m.demoPrices !== undefined && !isPlainObject(m.demoPrices)) return false;
    if (m.logoUrl !== undefined && !isLogoUrl(m.logoUrl)) return false;
    if (m.emailShared !== undefined && m.emailShared !== true) return false;
    if (m.supportId !== undefined && !isSupportId(m.supportId)) return false;
    if (m.autoApprove !== undefined && !isAutoApproveNote(m.autoApprove)) return false;
    if (m.testApp !== undefined && m.testApp !== true) return false;
    if (!isRequestId(m.id) || !isAppName(m.appName) || !isOrigin(m.parentOrigin) || !isApprovalKind(m.kind) || !isWalletChain(m.chain)) return false;
    const expected = approvalKindChain(m.kind);
    if (expected !== null && expected !== m.chain) return false;
    return (
      isAddressFor(m.chain, m.address) &&
      isBytes(m.bytes, 0, SIGN_MESSAGE_MAX_BYTES) &&
      isApprovalContext(m.context) &&
      isApprovalSubject(m) &&
      isInt(m.queued, 1, 1000) &&
      isInt(m.position, 1, m.queued as number)
    );
  },
  'hana:approve-result': (m) => exactKeys(m, ['v', 't', 'id', 'approved', 'digest']) && isRequestId(m.id) && typeof m.approved === 'boolean' && isBytes(m.digest, 32, 32),
  'hana:approve-bye': (m) => exactKeys(m, ['v', 't']),
  'hana:approve-close': (m) => exactKeys(m, ['v', 't']),
  'hana:approve-confirms': (m) => exactKeys(m, ['v', 't']),
  'hana:approve-answered': (m) => exactKeys(m, ['v', 't', 'id', 'outcome']) && isRequestId(m.id) && (m.outcome === 'approved' || m.outcome === 'rejected' || m.outcome === 'not_recorded'),
  'hana:approve-wait': (m) => exactKeys(m, ['v', 't', 'state']) && (APPROVE_WAIT_STATES as readonly unknown[]).includes(m.state),
  'hana:approve-waiting': (m) => exactKeys(m, ['v', 't']),
  'hana:approve-app': (m) =>
    exactKeys(m, ['v', 't', 'appName', 'parentOrigin'], ['testApp', 'mainnetDemo', 'logoUrl', 'frame']) &&
    isAppName(m.appName) &&
    isOrigin(m.parentOrigin) &&
    (m.testApp === undefined || m.testApp === true) &&
    (m.mainnetDemo === undefined || (m.mainnetDemo === true && m.testApp === true)) &&
    (m.logoUrl === undefined || isLogoUrl(m.logoUrl)) &&
    (m.frame === undefined || isFrameSite(m.frame, m.parentOrigin)),
  'hana:approve-early': (m) => exactKeys(m, ['v', 't', 'id', 'kind', 'bytes']) && isRequestId(m.id) && isEarlyMessageKind(m.kind) && isBytes(m.bytes, 1, EARLY_MESSAGE_MAX_BYTES),
  'hana:approve-cancel': (m) => exactKeys(m, ['v', 't']),
  'hana:export-hello': (m) => exactKeys(m, ['v', 't']),
  'hana:export-end': (m) => exactKeys(m, ['v', 't']),
  'hana:export-context': (m) =>
    exactKeys(m, ['v', 't', 'pk', 'appName', 'parentOrigin', 'scopeId', 'signer', 'keyIndex', 'chain', 'address'], ['sessionExpiresAtMs', 'logoUrl', 'frame', 'passkeySub']) &&
    (m.sessionExpiresAtMs === undefined || isMs(m.sessionExpiresAtMs)) &&
    (m.passkeySub === undefined || (typeof m.passkeySub === 'string' && /^[0-9a-f]{64}$/u.test(m.passkeySub))) &&
    (m.frame === undefined || isFrameSite(m.frame, m.parentOrigin)) &&
    (m.logoUrl === undefined || isLogoUrl(m.logoUrl)) &&
    isPublishableKey(m.pk) &&
    isAppName(m.appName) &&
    isOrigin(m.parentOrigin) &&
    isScopeId(m.scopeId) &&
    isNearAccountId(m.signer) &&
    isInt(m.keyIndex, 0, KEY_INDEX_LIMIT) &&
    isWalletChain(m.chain) &&
    isAddressFor(m.chain, m.address),
  'hana:consent-request': (m) =>
    exactKeys(m, ['v', 't', 'id', 'appName', 'parentOrigin', 'policy', 'policyId', 'expiresAtMs', 'position', 'queued'], ['testApp', 'mainnetDemo', 'mainnetDemoSonic', 'logoUrl', 'otherApps', 'otherAppsUnknown', 'frame']) &&
    otherAppsFields(m) &&
    (m.frame === undefined || isFrameSite(m.frame, m.parentOrigin)) &&
    (m.testApp === undefined || m.testApp === true) &&
    (m.mainnetDemo === undefined || (m.mainnetDemo === true && m.testApp === true)) &&
    (m.mainnetDemoSonic === undefined || (m.mainnetDemoSonic === true && m.mainnetDemo === true)) &&
    (m.logoUrl === undefined || isLogoUrl(m.logoUrl)) &&
    isRequestId(m.id) &&
    isAppName(m.appName) &&
    isOrigin(m.parentOrigin) &&
    isPlainObject(m.policy) &&
    isPolicyId(m.policyId) &&
    isMs(m.expiresAtMs) &&
    isInt(m.queued, 1, 1000) &&
    isInt(m.position, 1, m.queued as number),
  'hana:consent-result': (m) => exactKeys(m, ['v', 't', 'id', 'allowed', 'digest']) && isRequestId(m.id) && typeof m.allowed === 'boolean' && isBytes(m.digest, 32, 32),
  'hana:auto-approve-stop': (m) => exactKeys(m, ['v', 't']),
  'hana:email-share-hello': (m) => exactKeys(m, ['v', 't']),
  'hana:email-share-request': (m) =>
    exactKeys(m, ['v', 't', 'pk', 'appName', 'parentOrigin', 'ownGoogleClient', 'state', 'sealedEmail', 'proof'], ['logoUrl', 'frame']) &&
    (m.frame === undefined || isFrameSite(m.frame, m.parentOrigin)) &&
    isPublishableKey(m.pk) &&
    isAppName(m.appName) &&
    isOrigin(m.parentOrigin) &&
    typeof m.ownGoogleClient === 'boolean' &&
    (m.state === 'not_asked' || m.state === 'declined' || m.state === 'granted') &&
    isStr(m.sealedEmail, 5, 1024) &&
    (m.sealedEmail as string).startsWith('se1.') &&
    isPlainObject(m.proof) &&
    exactKeys(m.proof, ['sessionPublicKey', 'issuedAtMs', 'nonce', 'signature']) &&
    isBytes(m.proof.sessionPublicKey, 32, 32) &&
    isMs(m.proof.issuedAtMs) &&
    isBytes(m.proof.nonce, 16, 16) &&
    isBytes(m.proof.signature, 64, 64) &&
    (m.logoUrl === undefined || isLogoUrl(m.logoUrl)),
  'hana:email-share-close': (m) => exactKeys(m, ['v', 't']),
  'hana:email-share-answer': (m) => exactKeys(m, ['v', 't', 'answer']) && (m.answer === 'granted' || m.answer === 'declined' || m.answer === 'revoke' || m.answer === 'keep'),
  'hana:email-share-done': (m) => exactKeys(m, ['v', 't', 'state']) && (m.state === 'granted' || m.state === 'declined' || m.state === 'failed'),
  'hana:email-revoke': (m) => exactKeys(m, ['v', 't']),
  'hana:email-revoked': (m) => exactKeys(m, ['v', 't', 'ok']) && typeof m.ok === 'boolean',
};

/**
 * OtherApps as a window takes it: a count of at least one, and exactly the first min(count, OTHER_APPS_NAMES_MAX)
 * names, each a non-empty display-safe line of at most OTHER_APP_NAME_MAX units (no control, bidi or invisible
 * character), nothing else.
 */
/** A window message's `otherApps` (OtherApps) or `otherAppsUnknown` (exactly true), at most one of them. */
function otherAppsFields(m: Obj): boolean {
  if (m.otherAppsUnknown !== undefined && (m.otherAppsUnknown !== true || m.otherApps !== undefined)) return false;
  return m.otherApps === undefined || isOtherApps(m.otherApps);
}

export function isOtherApps(v: unknown): v is OtherApps {
  if (!isPlainObject(v) || !exactKeys(v, ['count', 'names'])) return false;
  if (!isInt(v.count, 1, OTHER_APPS_COUNT_MAX) || !Array.isArray(v.names)) return false;
  if (v.names.length !== Math.min(v.count as number, OTHER_APPS_NAMES_MAX)) return false;
  return v.names.every((n) => isStr(n, 1, OTHER_APP_NAME_MAX) && n.trim() === n && isDisplaySafeLine(n));
}

/** 1 to APPROVAL_LABELS_MAX non-empty texts, together at most APPROVAL_LABELS_MAX_BYTES of UTF-8. */
function isLabelTexts(v: unknown): v is string[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > APPROVAL_LABELS_MAX) return false;
  let total = 0;
  for (const t of v) {
    if (typeof t !== 'string' || t.length === 0 || t.length > APPROVAL_LABELS_MAX_BYTES) return false;
    total += utf8Length(t);
    if (total > APPROVAL_LABELS_MAX_BYTES) return false;
  }
  return true;
}

/** D900: `{near: {account, codeHash}}`, a NEAR account id and a canonical base58 hash of 32 bytes, nothing else. */
function isLabelFacts(v: unknown): boolean {
  if (!isPlainObject(v) || !exactKeys(v, ['near'])) return false;
  const n = v.near;
  if (!isPlainObject(n) || !exactKeys(n, ['account', 'codeHash'])) return false;
  if (typeof n.account !== 'string' || !isNearAccountId(n.account) || typeof n.codeHash !== 'string' || n.codeHash.length > 44) return false;
  try {
    const bytes = base58.decode(n.codeHash);
    return bytes.length === 32 && base58.encode(bytes) === n.codeHash;
  } catch {
    return false;
  }
}

/**
 * The user's own addresses a Sodax deposit can deliver to, as the vault's session holds them: the EVM address in its
 * EIP-55 form and the Stellar account (G…) always; the Sui address (0x and 64 lowercase hex) and the Solana address
 * (base58) only in the wide form. The vault sends them beside a request it reads as a Sodax deposit with hub calls
 * (sodaxOwnAddresses), so the approval window can prove with its own reading of the bytes that what comes out is
 * delivered to the user (the Sodax rows). The wide form goes only to a window that said it takes it
 * (hana:approve-takes), and only beside a request that needs it: one signed on Sui, or one paying out on Sui or Solana.
 */
export interface OwnAddresses {
  readonly evm: string;
  readonly stellar: string;
  readonly sui?: string;
  readonly solana?: string;
}

/**
 * `ownAddresses` on an approve request: `{evm, stellar}` with optional `sui` and `solana`, nothing else; the EVM address
 * in its EIP-55 form only (no lowercase or uppercase spelling), a Stellar account (G…, canonical StrKey; no contract or
 * muxed address), a canonical Sui address, a Solana address; on an EVM, Stellar, Sui or Solana transaction only, and the
 * signing chain's own equal to the request's `address`, which the digest binds (so the field can't disagree with what
 * is approved): a Sui transaction must carry `sui`, a Solana one `solana`. Anything else and the whole message is refused: a window drops a
 * request it can't parse, so nothing is approved from it.
 */
export function isOwnAddresses(v: unknown, kind: unknown, chain: unknown, address: unknown): v is OwnAddresses {
  if (!isPlainObject(v) || !exactKeys(v, ['evm', 'stellar'], ['sui', 'solana'])) return false;
  if (typeof v.evm !== 'string' || typeof v.stellar !== 'string' || !isStellarAddress(v.stellar) || !isEvmAddress(v.evm)) return false;
  if (checksumEvmAddress(parseEvmAddress(v.evm)) !== v.evm) return false;
  if (v.sui !== undefined && (typeof v.sui !== 'string' || !isSuiAddress(v.sui))) return false;
  if (v.solana !== undefined && (typeof v.solana !== 'string' || !isSolanaAddress(v.solana))) return false;
  if (kind === 'evm_tx' && chain === 'evm') return v.evm === address;
  if (kind === 'stellar_tx' && chain === 'stellar') return v.stellar === address;
  if (kind === 'sui_tx' && chain === 'sui') return v.sui !== undefined && v.sui === address;
  if (kind === 'solana_tx' && chain === 'solana') return v.solana !== undefined && v.solana === address;
  return false;
}

/**
 * The window's one way to read `ownAddresses` (for the Sodax rows): a copy, only when the message carries
 * them and they pass isOwnAddresses again (a parsed message already did; this keeps the rule where it is used). Null
 * otherwise: an older vault sends none, and the window then reads the request as it does today.
 */
export function ownAddressesOf(msg: Pick<WindowMessage<'hana:approve-request'>, 'kind' | 'chain' | 'address' | 'ownAddresses'>): OwnAddresses | null {
  const own = msg.ownAddresses;
  if (own === undefined || !isOwnAddresses(own, msg.kind, msg.chain, msg.address)) return null;
  return { evm: own.evm, stellar: own.stellar, ...(own.sui !== undefined ? { sui: own.sui } : {}), ...(own.solana !== undefined ? { solana: own.solana } : {}) };
}

/** `suiWholeCoin` on an approve request: decimal strings for the u64s, so the message stays plain data. */
export interface SuiWholeCoinField {
  readonly coins: readonly { readonly objectId: string; readonly version: string; readonly digest: string }[];
  readonly amount: string;
}

/** The most coins one whole-coin deposit can name (a merge of every token coin a batch may ask about). */
const SUI_WHOLE_COIN_MAX_COINS = 64;
const U64_TEXT = /^(?:0|[1-9]\d{0,19})$/u;
const isU64Text = (v: unknown): v is string => typeof v === 'string' && U64_TEXT.test(v) && BigInt(v) <= 0xffff_ffff_ffff_ffffn;
const isSuiDigestText = (v: unknown): boolean => {
  if (typeof v !== 'string' || v.length > 44) return false;
  try {
    return base58.decode(v).length === 32;
  } catch {
    return false;
  }
};

/**
 * `suiWholeCoin`: exactly `{coins, amount}`; 1 to 64 coins, each exactly `{objectId, version, digest}` with a canonical
 * Sui object id, a u64 version and a digest of 32 bytes in base58, no id twice; an amount above 0 that fits a u64.
 */
export function isSuiWholeCoinField(v: unknown): v is SuiWholeCoinField {
  if (!isPlainObject(v) || !exactKeys(v, ['coins', 'amount'])) return false;
  if (!isU64Text(v.amount) || v.amount === '0' || !Array.isArray(v.coins) || v.coins.length === 0 || v.coins.length > SUI_WHOLE_COIN_MAX_COINS) return false;
  const ids = new Set<string>();
  for (const c of v.coins as unknown[]) {
    if (!isPlainObject(c) || !exactKeys(c, ['objectId', 'version', 'digest'])) return false;
    if (typeof c.objectId !== 'string' || !isSuiAddress(c.objectId) || !isU64Text(c.version) || !isSuiDigestText(c.digest) || ids.has(c.objectId)) return false;
    ids.add(c.objectId);
  }
  return true;
}

/** A whole coin's amount for the wire (the vault's side of SuiWholeCoinField). */
export function suiWholeCoinField(w: { readonly coins: readonly { readonly objectId: string; readonly version: bigint; readonly digest: string }[]; readonly amount: bigint }): SuiWholeCoinField {
  return { coins: w.coins.map((c) => ({ objectId: c.objectId, version: c.version.toString(), digest: c.digest })), amount: w.amount.toString() };
}

/**
 * The window's one way to read `suiWholeCoin`: the coins and amount as the deposit reader takes them
 * (SodaxSuiReadOptions.wholeCoin), only when the message carries a field that passes isSuiWholeCoinField again on a
 * Sui transaction; null otherwise (the deposit then reads as unread, with no Approve, as before).
 */
export function suiWholeCoinOf(msg: Pick<WindowMessage<'hana:approve-request'>, 'kind' | 'chain' | 'suiWholeCoin'>): { coins: { objectId: string; version: bigint; digest: string }[]; amount: bigint } | null {
  const w = msg.suiWholeCoin;
  if (w === undefined || msg.kind !== 'sui_tx' || msg.chain !== 'sui' || !isSuiWholeCoinField(w)) return null;
  return { coins: w.coins.map((c) => ({ objectId: c.objectId, version: BigInt(c.version), digest: c.digest })), amount: BigInt(w.amount) };
}

/** Whether `own` is the wide form (hana:approve-takes): it carries a Sui or a Solana address. */
export const isWideOwnAddresses = (own: OwnAddresses): boolean => own.sui !== undefined || own.solana !== undefined;

function isAutoApproveNote(v: unknown): v is AutoApproveNote {
  return (
    isPlainObject(v) &&
    exactKeys(v, ['label', 'active'], ['reason']) &&
    isStr(v.label, 1, 80) &&
    typeof v.active === 'boolean' &&
    (v.reason === undefined || (typeof v.reason === 'string' && /^[a-z_]{1,40}$/u.test(v.reason)))
  );
}

/**
 * Validates a window message whose `t` is in `allowed` (each receiver passes only the types it expects at that point),
 * or null. The origin and source checks are the receiver's (event.origin, event.source); this checks only the data.
 */
export function parseWindowMessage<T extends WindowMessageType>(data: unknown, allowed: readonly T[]): WindowMessage<T> | null {
  if (!isPlainObject(data) || data.v !== PROTOCOL_VERSION || typeof data.t !== 'string' || !(allowed as readonly string[]).includes(data.t) || !Object.hasOwn(FIELDS, data.t)) return null;
  const cap = data.t === 'hana:approve-request' ? APPROVE_REQUEST_MAX_BYTES : data.t === 'hana:consent-request' ? APPROVAL_MESSAGE_MAX_BYTES : MESSAGE_MAX_BYTES;
  if (messageSize(data, cap) === Number.POSITIVE_INFINITY) return null;
  return FIELDS[data.t as WindowMessageType](data) ? (data as WindowMessage<T>) : null;
}

// ---- approval request content ----

/** The approval `chain` of a sign request. */
export function approvalChain(request: Extract<PortRequest, { method: SignMethod }>): WalletChain {
  return request.method === 'hana_signRaw' ? request.params.chain : (approvalKindChain(APPROVAL_KIND[request.method]) as WalletChain);
}

/**
 * The `bytes` and `context` of the approval request for a sign request: exactly what gets signed (or hashed into what
 * gets signed), which the popup decodes itself.
 * - stellar_signTransaction: the envelope XDR bytes, context {networkPassphrase}
 * - stellar_signAuthEntry: the HashIdPreimage XDR bytes, context {networkPassphrase}
 * - stellar_signMessage: the message bytes (UTF-8 for a string), no context
 * - eth_signTransaction: the EIP-1559 (0x02 ‖ rlp) or EIP-155 legacy signing payload, context {chainId}
 * - personal_sign: the message bytes, no context
 * - eth_signTypedData_v4: the UTF-8 of the typed-data JSON string, no context (the domain carries the chain)
 * - hana_signRaw: the raw bytes or the 32-byte digest, no context
 * - near_signTransaction: the borsh Transaction, context {nearNetwork}
 * - near_signDelegateAction: the borsh DelegateAction (no NEP-461 prefix), context {nearNetwork}
 * - near_signMessage: NEP-413's u32le(2^31 + 413) ‖ borsh(Payload), no context (NEP-413 names no network)
 * - solana_signTransaction: the transaction's message (legacy or v0), what Ed25519 signs as it is, context
 *   {solanaNetwork}; a transaction that doesn't decode (solana/codec.ts, strict) throws
 * - sui_signTransaction: the BCS TransactionData as sent (its intent digest is what Ed25519 signs), context
 *   {suiNetwork}
 * - solana_signMessage: the message bytes, what Ed25519 signs as they are, no context (a message names no network);
 *   the vault refuses any the message rule refuses (solana/message.ts) before any popup
 * - sui_signPersonalMessage: the message bytes (their personal-message intent digest is what Ed25519 signs), no
 *   context; the vault refuses any the message rule refuses (sui/message.ts) before any popup
 * - evm_sendSponsored: none here. Its subject (`@hana-id/core/evm-sponsor` encodeSponsorSubject, context {chainId})
 *   holds what the vault chooses (the delegate, the relayer, the nonces, the deadline, the gas floor) from the API's
 *   prepare answer and its own build manifest, so the vault builds it (sponsoredApprovalContent); this throws.
 */
export function approvalContent(request: Extract<PortRequest, { method: SignMethod }>): { bytes: Uint8Array; context: ApprovalContext } {
  switch (request.method) {
    case 'stellar_signTransaction':
      return { bytes: base64Decode(request.params.xdr), context: { networkPassphrase: request.params.networkPassphrase } };
    case 'stellar_signAuthEntry':
      return { bytes: base64Decode(request.params.preimageXdr), context: { networkPassphrase: request.params.networkPassphrase } };
    case 'stellar_signMessage': {
      const m = request.params.message;
      return { bytes: typeof m === 'string' ? utf8(m) : Uint8Array.from(m), context: {} };
    }
    case 'eth_signTransaction': {
      // parseEvmTxRequest bounds chainId to a safe integer, so the port refuses a larger one up front.
      const tx = parseEvmTxRequest(request.params.tx);
      return { bytes: evmTxSigningPayload(tx), context: { chainId: Number(tx.chainId) } };
    }
    case 'personal_sign':
      return { bytes: from0xHex(request.params[0]), context: {} };
    case 'eth_signTypedData_v4':
      return { bytes: utf8(request.params[1]), context: {} };
    case 'hana_signRaw':
      return { bytes: Uint8Array.from(request.params.chain === 'stellar' ? request.params.bytes : request.params.digest), context: {} };
    case 'near_signTransaction':
      return { bytes: base64Decode(request.params.transaction), context: { nearNetwork: request.params.network } };
    case 'near_signDelegateAction':
      return { bytes: base64Decode(request.params.delegateAction), context: { nearNetwork: request.params.network } };
    case 'near_signMessage':
      return { bytes: nep413Bytes(request.params), context: {} };
    case 'solana_signTransaction':
      return { bytes: decodeSolanaTransaction(base64Decode(request.params.transaction)).messageBytes, context: { solanaNetwork: request.params.network } };
    case 'sui_signTransaction':
      return { bytes: base64Decode(request.params.transaction), context: { suiNetwork: request.params.network } };
    case 'solana_signMessage':
    case 'sui_signPersonalMessage':
      return { bytes: base64Decode(request.params.message), context: {} };
    case 'evm_sendSponsored':
      throw new Error('A sponsored action’s approval subject is built by the vault (sponsoredApprovalContent)');
  }
}

// ---- BroadcastChannel `hana-vault:<appId>` (outcomes only, never key material) ----

/**
 * - `counter`: a tab advanced this share's counter (unlock, touch).
 * - `revoked`: this share is dead (the API said 410, or a newer login on this device replaced it); only the tabs
 *   holding that share end their session.
 * - `signedOut`: sent just before `revoked` when the share was revoked (not expired or unknown): a tab that knows it
 *   ends its session with `disconnectReason` `signed_out`, and the `revoked` after it then finds nothing to end. A tab
 *   of an older build drops it and ends on `revoked`, as before.
 * - `logout`: the user logged out of this app on this device; every tab of the app ends its session.
 * - `identity`: an identity token minted for a session; the tabs of that session share it (no key material: the token
 *   is what the partner page gets anyway).
 * - `links`: a tab relayed a link change (a cancel or a removal of a sign-in method): every tab drops its cached list
 *   of the wallet's sign-in methods. It carries nothing, so it can only clear a cache; a tab of an older build drops it.
 */
export type VaultBroadcast =
  | { v: 1; t: 'counter'; shareId: Uint8Array; counter: number }
  | { v: 1; t: 'logout' }
  | { v: 1; t: 'links' }
  | { v: 1; t: 'revoked'; shareId: Uint8Array }
  | { v: 1; t: 'signedOut'; shareId: Uint8Array }
  /** A tab minted an identity token for the session of `sessionPk`: the tabs of that session cache it too. */
  | { v: 1; t: 'identity'; sessionPk: Uint8Array; identityToken: string; iatMs: number; expiresAtMs: number };

/** Validates a per-app BroadcastChannel message, or null. */
export function parseVaultBroadcast(data: unknown): VaultBroadcast | null {
  if (!isPlainObject(data) || data.v !== PROTOCOL_VERSION || messageSize(data, MESSAGE_MAX_BYTES) === Number.POSITIVE_INFINITY) return null;
  if (data.t === 'counter') {
    return exactKeys(data, ['v', 't', 'shareId', 'counter']) && isBytes(data.shareId, SHARE_ID_BYTES, SHARE_ID_BYTES) && isMs(data.counter) ? (data as VaultBroadcast) : null;
  }
  if (data.t === 'revoked' || data.t === 'signedOut') return exactKeys(data, ['v', 't', 'shareId']) && isBytes(data.shareId, SHARE_ID_BYTES, SHARE_ID_BYTES) ? (data as VaultBroadcast) : null;
  if (data.t === 'logout' || data.t === 'links') return exactKeys(data, ['v', 't']) ? (data as VaultBroadcast) : null;
  if (data.t === 'identity') {
    return exactKeys(data, ['v', 't', 'sessionPk', 'identityToken', 'iatMs', 'expiresAtMs']) &&
      isBytes(data.sessionPk, 32, 32) &&
      isIdentityJwt(data.identityToken) &&
      isMs(data.iatMs) &&
      isMs(data.expiresAtMs) &&
      (data.iatMs as number) < (data.expiresAtMs as number)
      ? (data as VaultBroadcast)
      : null;
  }
  return null;
}
