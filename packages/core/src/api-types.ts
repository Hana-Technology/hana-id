// Hana ID API request and response types (apps/api; docs/batch-b-spec.md "API changes"), with the response guards a
// client must run before trusting a body. Moved from apps/smoke/src/api.ts (the smoke HTTP client stays there).
// Request bodies are camelCase JSON with bytes as number arrays; errors are `{error, code, ...details}` plus
// `requestId`.
import { isDisplaySafeLine } from './display-safe.ts';
import type { EvmSponsorSessionProof } from './sponsor-session.ts';

export type GoogleMode = 'own' | 'shared';

/** `GET /v1/app`. `name`, `serverTimeMs`, `autoApprovePolicy` and `rawSign` may be omitted by older APIs. */
export interface AppConfig {
  scopeId: string;
  signer: string;
  /**
   * The Google client the app signs in with, or null for an app that doesn't offer Google at all. Null comes only with
   * a `loginMethods` that names the app's methods and has no Google in it (isAppConfig): an app that offers Google and
   * has no usable client is refused by the API (`no_google_client`), never answered as an app without Google.
   */
  google: { clientId: string; mode: GoogleMode } | null;
  name?: string;
  serverTimeMs?: number;
  /**
   * The auto-approve policy JSON in force now (as the vault page inlines it, shape-checked only), or null. The vault
   * re-reads it while it stays open, so removing a policy stops auto-approval without a reload.
   */
  autoApprovePolicy?: Record<string, unknown> | null;
  /**
   * The app's raw-signing setting in force now. The vault re-reads it before every raw request (within the same 10 s as
   * the policy), so setting it to 'off' takes effect in open tabs; a vault treats a missing value as 'off'.
   */
  rawSign?: 'off' | 'approval';
  /**
   * Hana's mainnet demo exception to the test-networks-only rule: true only for a `pk_test_` app Hana staff switched on, in a dev testnet
   * env. The vault re-reads it before every mainnet request (within 10 s, as `rawSign`) and treats a missing value as
   * false; its own build must also be a dev testnet build.
   */
  mainnetDemo?: boolean;
  /**
   * Whether this app's pages may receive a wallet's addresses before its key confirms them (`unconfirmedAddresses`,
   * read-only): true only when Journear's staff switched the app on and the environment's switch is on. Typed unknown
   * on purpose: the vault takes only `true`, re-reads it before each send (within 10 s, as `rawSign`), and treats
   * anything else, a missing value or a failed read as off.
   */
  earlyAddresses?: unknown;
  /**
   * The mainnet demo's prices in force (only with `mainnetDemo: true`). Typed unknown on purpose: the vault runs
   * parseMainnetDemoPrices on it and uses the fixed table for anything it refuses, or for a missing value (an older API).
   */
  mainnetDemoPrices?: unknown;
  /**
   * The status of the auto-approve consent the vault named on its own read: 'active', 'idle' (it stands, but nobody
   * has pressed anything for this sign-in within the person check's limit), 'revoked' or 'unknown'. Absent on
   * any other read and when the API couldn't read it. Typed unknown on purpose: anything else counts as no answer.
   */
  consent?: unknown;
  /**
   * Whether the session's share the vault named on its own read was taken away: 'live' or 'revoked' (Hana Home's "Sign
   * out this device", the app's settings). Absent on any other read and when the API couldn't read it. Typed unknown on
   * purpose: anything but 'revoked' changes nothing.
   */
  share?: unknown;
  /**
   * Email login: the sign-in methods the app offers and its scope can serve, in the order google, email, passkey. Older
   * APIs omit it (Google only). Google is among them exactly when `google` isn't null. `passkey` only where the API's `PASSKEYS` switch is on, the app lists it and its scope's
   * passkey client (`passkey:<scopeId>`) is in force; nothing in the pages offers it yet, so a vault reads it and
   * passes nothing about it on.
   */
  loginMethods?: ('google' | 'email' | 'passkey')[];
  /** Present when `loginMethods` has email: the scope's email client, `email:<scopeId>`. */
  email?: { aud: string };
  /**
   * The app's logo on Hana's files origin (`<files origin>/logos/<app id>/<sha256 hex>.png`, logo.ts), or
   * null; older APIs omit it. Checked where used (logoUrlOn, against the files origin the build pins): a value of
   * another shape is dropped, never a reason to refuse the config (a logo is decoration).
   */
  logoUrl?: unknown;
  /**
   * The app's `identity_email` setting (when Hana asks the user to share their address with the app). Older
   * APIs omit it; a vault treats a missing value as 'off'.
   */
  identityEmail?: 'off' | 'on_request' | 'at_login';
  /** pk_test_ apps: the API's own total and phases; checked where used (isServerTimings). */
  timings?: unknown;
  /**
   * The wallet chains this API takes in the export window's `exportChain` and in `POST /v1/wallets/record`'s
   * `wallets`. Older APIs omit it: Stellar and EVM only. Typed unknown on purpose: read it with apiTakesNear,
   * apiTakesSolana and apiTakesSui, which treat anything else as "not that chain".
   */
  walletChains?: unknown;
  /**
   * The partner label documents in force for this app, on the vault's own read only, when the API has them turned on.
   * Typed unknown on purpose: read it only through the vault's `verifyDeliveredLabels`, which drops anything it can't
   * check.
   */
  partnerLabels?: unknown;
  /**
   * The other apps that use this app's wallet (its scope): `{count, names}`, on the vault's own read only, `count` 0
   * when the app is alone; absent on any other read and when the API couldn't read it. Typed unknown on purpose: the
   * vault reads it with its own check, and treats anything it refuses as no answer.
   */
  otherApps?: unknown;
  /**
   * Whether the API checks a person's other sign-in (Google or email, same address) before it opens a new wallet: `true`
   * while it does, on the vault's own read only, else absent. Typed unknown on purpose: the vault takes only `true`.
   */
  oneWallet?: unknown;
  requestId: string;
}

/** True when an app config says the API takes NEAR in `exportChain` and the wallet record. */
export const apiTakesNear = (app: Pick<AppConfig, 'walletChains'> | null | undefined): boolean => Array.isArray(app?.walletChains) && (app.walletChains as unknown[]).includes('near');

/** True when an app config says the API takes Solana in `exportChain` and the wallet record. */
export const apiTakesSolana = (app: Pick<AppConfig, 'walletChains'> | null | undefined): boolean => Array.isArray(app?.walletChains) && (app.walletChains as unknown[]).includes('solana');

/** True when an app config says the API takes Sui in `exportChain` and the wallet record. */
export const apiTakesSui = (app: Pick<AppConfig, 'walletChains'> | null | undefined): boolean => Array.isArray(app?.walletChains) && (app.walletChains as unknown[]).includes('sui');

/** Contract Session as create_session and get_session return it. */
export interface SessionView {
  path: string;
  scope_id: string;
  expires_at_ms: number;
  max_uses: number;
  used: number;
}

export interface CkdResult {
  big_y: string;
  big_c: string;
}

export interface Relayed<T> {
  result: T;
  nearTx: string | null;
  requestId: string | null;
}

/** `POST /v1/sessions`. */
export interface CreateSessionBody {
  jwt: string;
  sessionPublicKey: number[];
  expiresAtMs: number;
  salt: number[];
  keyIndex: number;
  maxUses: number;
  /** The session key's proof of possession: `signCreate`, counter 0. Required by the API and by contract v3. */
  signature: number[];
}

/** `POST /v1/derive`. */
export interface DeriveBody {
  sessionPublicKey: number[];
  counter: number;
  signature: number[];
  pk1: string;
  pk2: string;
}

/** `POST /v1/sessions/revoke`. */
export interface RevokeBody {
  sessionPublicKey: number[];
  counter: number;
  signature: number[];
}

/** `POST /v1/login` (create_session_and_derive): CreateSessionBody plus the counter-1 derive signature and app key. */
export interface LoginBody extends CreateSessionBody {
  signature: number[];
  pk1: string;
  pk2: string;
  /**
   * An automatic link : the `auto_link` email token, and its mode. `signature` is then over
   * the linked CKD payload (core links.ts `linkedCkdPayload`).
   */
  linkJwt?: string;
  linkImmediate?: boolean;
  /**
   * The export window only: which chain's key it is exporting, a label for the API's `key_exported` event. Not in
   * the session nonce, the contract call or the CKD payload; the API refuses it from any other page. `'near'` only to
   * an API whose `GET /v1/app` lists it in `walletChains` (older APIs refuse the value, failing the export),
   * and `'solana'` and `'sui'` the same way.
   */
  exportChain?: 'stellar' | 'evm' | 'near' | 'solana' | 'sui';
  /**
   * For the API's check before a new wallet only, never relayed and not in anything signed. `noGoogleHere`: the person
   * answered "No" to "Used Google here before?" (only with an email token, as `jwt` or as `linkJwt`). `ahead`: this
   * Google sign-in was sent without waiting for google-match.
   */
  noGoogleHere?: true;
  ahead?: true;
}

export { MAINNET_DEMO_EVENTS_ENDPOINT } from './demo-config.ts';

// Plan piece M3b.
/**
 * One mainnet demo signature, as the vault reports it after signing: never a key or the signed bytes. `network` is the
 * EVM chain ID in decimal, `pubnet` (Stellar) or `mainnet` (Solana, Sui: the API takes these; no vault sends them
 * yet); `usdMicros` the value the vault assessed, in decimal. Bound to the session:
 * `signature` is the session key's over identityMessage with
 * `mainnetDemoEventPayload`, `walletProof` the session's proof of the signing address (the address's own key over
 * this session and app), as the identity token's.
 */
export interface MainnetDemoEventBody {
  sessionPublicKey: number[];
  issuedAtMs: number;
  nonce: number[];
  signature: number[];
  walletProof: { address: string; signature: number[] };
  chain: 'stellar' | 'evm' | 'solana' | 'sui';
  network: string;
  kind: string;
  usdMicros: string;
}

/** `POST /v1/link` (link_identity). */
export interface LinkBody {
  accountJwt: string;
  newJwt: string;
  epoch: number;
  salt: number[];
  /** Adding email only: the person answered "No" to "Used Google here before?" (after `409 google_wallet_unknown`). */
  noGoogleHere?: true;
}

/** `POST /v1/link/cancel`, `/v1/link/unlink` (cancel_link, unlink_identity). `memberKey`: hex identity key. */
export interface LinkChangeBody {
  jwt: string;
  memberKey: string;
  epoch: number;
  salt: number[];
}

/** `POST /v1/login` 200. `session` is informational only: the vault re-syncs from NEAR, never from this. */
export interface LoginResponse {
  result: CkdResult;
  session: { scope_id: string; expires_at_ms: number; max_uses: number; used: 1 };
  nearTx: string | null;
  requestId: string | null;
  /** pk_test_ apps only: the API's own total and phases; check with isServerTimings. */
  timings?: unknown;
  /**
   * The user's Support ID (`HANA-XXXX-XXXX`, support-id.ts), absent when the API can't compute it. Checked
   * where used (`supportIdFrom`): a malformed value is dropped, never a reason to refuse the login.
   */
  supportId?: unknown;
}

/** `POST /v1/login-relay` body (the slot named in `x-hana-relay-id`), and `GET` 200 (plus serverTimeMs). base64url. */
export interface RelayWriteBody {
  iv: string;
  ct: string;
}

export interface RelayReadResponse extends RelayWriteBody {
  serverTimeMs: number;
  /** How long the value sat in the slot before this read answered (API clock, ms). Newer APIs only. */
  heldMs?: number;
}

/** `POST /v1/vault/shares` (the create-share vault message, signed by the session key). */
export interface CreateShareBody {
  sessionPublicKey: number[];
  signature: number[];
}

export interface CreateShareResponse {
  shareId: number[];
  ks: number[];
  absExpiresAtMs: number;
  idleUntilMs: number;
  requestId?: string;
  /** pk_test_ apps only: the API's own total and phases; check with isServerTimings. */
  timings?: unknown;
}

/** `POST /v1/vault/unlock`, `/touch`, `/revoke`, `/revoke-all`. */
export interface ShareActionBody {
  shareId: number[];
  counter: number;
  signature: number[];
  /**
   * Only on POST /v1/vault/unlock, and only ever `true`: this unlock is a quiet tab's wake, signed under the
   * action `wake`. The API then counts it as nobody's use: no idle slide, no last-use time. Absent: a page load's.
   */
  wake?: true;
}

export interface UnlockResponse {
  ks: number[];
  counter: number;
  idleUntilMs: number;
  absExpiresAtMs: number;
  requestId?: string;
  /** pk_test_ apps only: the API's own total and phases; check with isServerTimings. */
  timings?: unknown;
}

export interface TouchResponse {
  counter: number;
  idleUntilMs: number;
  requestId?: string;
}

export interface RevokeShareResponse {
  revoked: true;
  requestId?: string;
}

export interface RevokeAllResponse {
  revoked: number;
  requestId?: string;
}

/** Error codes of the signing and vault endpoints. */
export type VaultApiErrorCode =
  | 'persistence_off'
  | 'invalid_signature'
  | 'unknown_session'
  | 'scope_mismatch'
  | 'session_not_spent'
  | 'origin_not_allowed'
  | 'share_exists'
  | 'near_unavailable'
  | 'unknown_share'
  | 'bad_counter'
  | 'share_expired'
  | 'share_revoked'
  | 'share_not_fresh'
  | 'scope_conflict'
  | 'token_has_pii'
  | 'session_exists'
  | 'contract_rejected'
  | 'ckd_failed'
  | 'near_error'
  | 'timeout'
  | 'invalid_app_key'
  | 'bad_relay_id'
  | 'relay_used'
  | 'relay_forbidden'
  | 'relay_gone';

/** An API error: HTTP status, the API's `code` and message, plus the body's other fields (`expected`, `claim`, …). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly nearTx: string | null,
    readonly requestId: string | null,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(`${status} ${code}: ${message}`);
    this.name = 'ApiError';
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isMs = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isByteArray = (v: unknown, len: number): v is number[] => Array.isArray(v) && v.length === len && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);

/**
 * Reads an API response: the JSON object for a 2xx, else throws ApiError (non-JSON bodies, e.g. a proxy error page,
 * become `non_json_response` with a short excerpt).
 */
export async function parseApiResponse(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  const headerId = res.headers.get('x-request-id');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ApiError(res.status, 'non_json_response', text.slice(0, 200) || res.statusText, null, headerId);
  }
  if (!isObj(body)) throw new ApiError(res.status, 'bad_response', 'Response is not a JSON object', null, headerId);
  if (!res.ok) {
    const { error, code, nearTx, requestId, ...details } = body;
    throw new ApiError(res.status, str(code) ?? 'error', str(error) ?? res.statusText, str(nearTx), str(requestId) ?? headerId, details);
  }
  return body;
}

export function isAppConfig(v: unknown): v is AppConfig {
  return (
    isObj(v) &&
    typeof v.scopeId === 'string' &&
    typeof v.signer === 'string' &&
    isAppGoogle(v.google, v.loginMethods) &&
    // A name with a control, bidi or invisible character is refused (sweep AUTH-2): the export page shows it.
    (v.name === undefined || (typeof v.name === 'string' && isDisplaySafeLine(v.name))) &&
    (v.serverTimeMs === undefined || isMs(v.serverTimeMs)) &&
    (v.autoApprovePolicy === undefined || v.autoApprovePolicy === null || isObj(v.autoApprovePolicy)) &&
    (v.rawSign === undefined || v.rawSign === 'off' || v.rawSign === 'approval') &&
    (v.identityEmail === undefined || v.identityEmail === 'off' || v.identityEmail === 'on_request' || v.identityEmail === 'at_login') &&
    (v.mainnetDemo === undefined || typeof v.mainnetDemo === 'boolean') &&
    (v.loginMethods === undefined || isLoginMethodList(v.loginMethods)) &&
    // `email` comes exactly with the email method, and names this scope's client.
    (Array.isArray(v.loginMethods) && v.loginMethods.includes('email')
      ? isObj(v.email) && v.email.aud === `email:${v.scopeId}`
      : v.email === undefined)
  );
}

/**
 * `google` against `loginMethods`: a client exactly when Google is offered (a missing list is an older API's Google-only
 * app), null exactly when the list is there and has no Google. Every other mix is refused, so a lost or half-written
 * client can't turn an app that has Google into one without it.
 */
function isAppGoogle(google: unknown, loginMethods: unknown): boolean {
  const offered = loginMethods === undefined || (Array.isArray(loginMethods) && loginMethods.includes('google'));
  if (google === null) return !offered;
  return offered && isObj(google) && typeof google.clientId === 'string' && google.clientId.length > 0 && (google.mode === 'own' || google.mode === 'shared');
}

/**
 * `loginMethods`: distinct, known, in the order google, email, passkey. A passkey only beside Google: the API answers
 * none without it, and the pages' passkey screens (its backup, "use another way") count on Google being there. So
 * `["passkey"]` and `["email","passkey"]` are refused, not half supported.
 */
const LOGIN_METHOD_LISTS = new Set(['["google"]', '["email"]', '["google","email"]', '["google","passkey"]', '["google","email","passkey"]']);
const isLoginMethodList = (v: unknown): v is ('google' | 'email' | 'passkey')[] => Array.isArray(v) && LOGIN_METHOD_LISTS.has(JSON.stringify(v));

export function isSessionView(v: unknown): v is SessionView {
  return (
    isObj(v) &&
    typeof v.path === 'string' &&
    typeof v.scope_id === 'string' &&
    typeof v.expires_at_ms === 'number' &&
    typeof v.max_uses === 'number' &&
    typeof v.used === 'number'
  );
}

export const isCkdResult = (v: unknown): v is CkdResult => isObj(v) && typeof v.big_y === 'string' && typeof v.big_c === 'string';

export const isLoginResponse = (v: unknown): v is LoginResponse =>
  isObj(v) &&
  isCkdResult(v.result) &&
  isObj(v.session) &&
  typeof v.session.scope_id === 'string' &&
  isMs(v.session.expires_at_ms) &&
  isMs(v.session.max_uses) &&
  v.session.used === 1 &&
  (v.nearTx === null || typeof v.nearTx === 'string');

export const isRelayReadResponse = (v: unknown): v is RelayReadResponse => isObj(v) && typeof v.iv === 'string' && typeof v.ct === 'string' && isMs(v.serverTimeMs);

export const isCreateShareResponse = (v: unknown): v is CreateShareResponse =>
  isObj(v) && isByteArray(v.shareId, 16) && isByteArray(v.ks, 32) && isMs(v.absExpiresAtMs) && isMs(v.idleUntilMs);

export const isUnlockResponse = (v: unknown): v is UnlockResponse => isObj(v) && isByteArray(v.ks, 32) && isMs(v.counter) && isMs(v.idleUntilMs) && isMs(v.absExpiresAtMs);

export const isTouchResponse = (v: unknown): v is TouchResponse => isObj(v) && isMs(v.counter) && isMs(v.idleUntilMs);

export const isRevokeShareResponse = (v: unknown): v is RevokeShareResponse => isObj(v) && v.revoked === true;

export const isRevokeAllResponse = (v: unknown): v is RevokeAllResponse => isObj(v) && isMs(v.revoked);

/** `409 bad_counter` carries `{expected}`: the counter the API wants next. */
export const badCounterExpected = (err: ApiError): number | null => (err.code === 'bad_counter' && isMs(err.details.expected) ? err.details.expected : null);

// ---- EVM gas sponsorship (D847; docs/api.md "EVM gas sponsorship"; built, not live) ----
// The vault's calls (prepare, send) and anyone's status. Integers that can pass 2^53 are decimal strings; addresses and
// hex data `0x` strings (addresses EIP-55 in answers). Errors are the API's usual `{error, code, requestId, …}`.

/** One call of a sponsored batch: an allowlisted contract, value "0", its calldata. */
export interface EvmSponsorCall {
  to: string;
  value: string;
  data: string;
}

/** `POST /v1/evm/sponsor/prepare`. The API requires `sessionProof` (the session proof of the request); the vault adds it. */
export interface EvmSponsorPrepareBody {
  chainId: number;
  account: string;
  calls: EvmSponsorCall[];
  sessionProof?: EvmSponsorSessionProof;
}

/** Why sponsorship is not offered for a batch or an app right now (prepare's and status's `reason`). */
export type EvmSponsorUnavailableReason = 'delegated_elsewhere' | 'not_available' | 'budget_exhausted' | 'gas_too_high' | 'chain_not_enabled' | 'app_not_sponsored' | 'paused';

const EVM_SPONSOR_REASONS: readonly string[] = ['delegated_elsewhere', 'not_available', 'budget_exhausted', 'gas_too_high', 'chain_not_enabled', 'app_not_sponsored', 'paused'];

export interface EvmSponsorPrepareResponse {
  /** `none`: no code yet (the send carries an authorization); `journear`: delegated to the pinned delegate; `other`: refused. */
  delegation: 'none' | 'journear' | 'other';
  /** The account's pending transaction nonce: an authorization signs it. */
  accountNonce: string;
  /** The delegate's next Execute nonce (null when delegated elsewhere). */
  executeNonce: string | null;
  /** The API's clock, unix seconds (the deadline window is checked against it). */
  serverNow: number;
  relayer: string;
  implementation: string;
  minGasFloor: string;
  /** The largest minGas whose transaction fits the chain's gas cap for these calls. */
  maxMinGas: string;
  deadlineMaxS: number;
  allowed: boolean;
  reason?: EvmSponsorUnavailableReason;
  requestId?: string;
}

/** A signed EIP-7702 authorization, sent only for an account not yet delegated. */
export interface EvmSponsorAuthorizationBody {
  chainId: number;
  address: string;
  nonce: string;
  yParity: 0 | 1;
  r: string;
  s: string;
}

/** `POST /v1/evm/sponsor/send`. */
export interface EvmSponsorSendBody extends EvmSponsorPrepareBody {
  executeNonce: string;
  /** Unix seconds: at least 30 s and at most `deadlineMaxS` ahead of the API's clock. */
  deadline: string;
  relayer: string;
  minGas: string;
  /** 65 bytes r ‖ s ‖ v over the Execute's EIP-712 digest. */
  signature: string;
  authorization?: EvmSponsorAuthorizationBody;
}

/** `POST /v1/evm/sponsor/send` 200: the batch ran (`Executed` from the account). `replay` when it answers a copy. */
export interface EvmSponsorSendResponse {
  transactionHash: string;
  status: 'executed';
  replay?: true;
  requestId?: string;
}

/** `GET /v1/evm/sponsor/status?chainId=`: `remainingToday` is this app's own day budget left (wei). */
export interface EvmSponsorStatusResponse {
  available: boolean;
  reason?: EvmSponsorUnavailableReason;
  remainingToday?: string;
  requestId?: string;
}

/** The sponsorship routes' error codes (besides the app gate's and `bad_request`). */
export type EvmSponsorErrorCode =
  | 'sponsorship_unconfigured'
  | 'missing_session_proof'
  | 'bad_session_proof'
  | 'stale_session_proof'
  | 'invalid_session_signature'
  | 'bad_wallet_proof'
  | 'proof_replayed'
  | 'session_ended'
  | 'session_not_visible'
  | 'scope_mismatch'
  | 'near_unavailable'
  | 'account_mismatch'
  | 'account_busy'
  | 'account_pending'
  | 'outcome_unknown'
  | 'internal_error'
  | 'batch_too_large'
  | 'chain_not_enabled'
  | 'app_not_sponsored'
  | 'too_many_calls'
  | 'value_not_allowed'
  | 'target_not_allowed'
  | 'call_not_sponsored'
  | 'wrong_relayer'
  | 'min_gas_out_of_range'
  | 'deadline_out_of_range'
  | 'invalid_signature'
  | 'bad_authorization'
  | 'authorization_not_pinned'
  | 'invalid_authorization_signature'
  | 'nonce_stale'
  | 'in_progress'
  | 'account_unrecorded'
  | 'directory_unavailable'
  | 'rate_limited'
  | 'rate_limiter_unavailable'
  | 'evm_rpc_unavailable'
  | 'delegated_elsewhere'
  | 'delegation_required'
  | 'authorization_nonce_stale'
  | 'gas_too_high'
  | 'gas_price_too_high'
  | 'too_many_failures'
  | 'app_budget_exhausted'
  | 'budget_exhausted'
  | 'simulation_reverted'
  | 'audit_unavailable'
  | 'relayer_unavailable'
  | 'relayer_busy'
  | 'sponsorship_paused'
  | 'reverted'
  | 'not_executed'
  | 'timeout';

const isAddress = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/u.test(v);
const isHash = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-f]{64}$/u.test(v);
const isDecimal = (v: unknown, digits = 78): v is string => typeof v === 'string' && v.length <= digits && /^(0|[1-9][0-9]*)$/u.test(v);
const isReason = (v: unknown): boolean => v === undefined || (typeof v === 'string' && EVM_SPONSOR_REASONS.includes(v));

export const isEvmSponsorPrepareResponse = (v: unknown): v is EvmSponsorPrepareResponse =>
  isObj(v) &&
  (v.delegation === 'none' || v.delegation === 'journear' || v.delegation === 'other') &&
  isDecimal(v.accountNonce, 20) &&
  (v.executeNonce === null ? v.delegation === 'other' : isDecimal(v.executeNonce, 20)) &&
  isMs(v.serverNow) &&
  isAddress(v.relayer) &&
  isAddress(v.implementation) &&
  isDecimal(v.minGasFloor, 20) &&
  isDecimal(v.maxMinGas, 20) &&
  isMs(v.deadlineMaxS) &&
  typeof v.allowed === 'boolean' &&
  isReason(v.reason) &&
  (v.allowed ? v.reason === undefined : typeof v.reason === 'string');

export const isEvmSponsorSendResponse = (v: unknown): v is EvmSponsorSendResponse => isObj(v) && isHash(v.transactionHash) && v.status === 'executed' && (v.replay === undefined || v.replay === true);

export const isEvmSponsorStatusResponse = (v: unknown): v is EvmSponsorStatusResponse =>
  isObj(v) && typeof v.available === 'boolean' && isReason(v.reason) && (v.available ? v.reason === undefined : typeof v.reason === 'string') && (v.remainingToday === undefined || isDecimal(v.remainingToday));
