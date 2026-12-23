// The Hana API of the local stack: apps/api's own Worker (api-modules.ts) on node:sqlite D1 (d1.ts), the mocked chain
// (chain.ts) and in-process Durable Objects (workers.ts). Routing, CORS, the origin rule, GET /v1/app, the vault
// endpoints (KEK wrapping, counters, the real SQL) and the login relay (the LoginRelay class itself) are the Worker's.
// Only POST /v1/login and POST /v1/derive (and batch 8b's /v1/sessions/revoke and /v1/link*, which need the relayer)
// are mocked here, since they need the relayer and the MPC: they run the real
// app gate first, then check every signature and the session nonce, and keep sessions on the mocked chain, where the
// Worker's own get_session read finds them. They don't check the Google token's RS256 signature (the vault does; the
// API's own check has its own tests in apps/api), but /v1/login applies the Worker's claim allow-list (apps/api
// claims.ts, `token_has_pii`). Every relayed transaction that carried a token is recorded (Chain.relayed).
//
// POST /v1/home/login (Hana Home's derive) is NOT mocked: the Worker's own handler runs whole (the Home identity gate,
// the token's RS256 check against the stack's Google key, the nonce, the chain reads, D1's `home_usage`, the directory
// writes). Only what it hands to the `home` relayer pool is answered here: `RELAYER_KEY` is a stand-in for the
// RelayerKey Durable Object (`relayHome`), which applies `create_session_and_derive` to the mocked chain and answers
// with the test MPC, instead of signing a NEAR transaction. HOME_RELAYER_KEYS holds one throwaway key per stack, which
// only routes (relayer-pool.ts claimKeyIndex) and never signs.
//
// POST /v1/home/link/cancel (Passport Home's cancel of a waiting link, D902) is NOT mocked either: the Worker's handler
// runs whole (the Home gate, the proof's RS256 check and nonce, the shared client, the chain prechecks, the claims and
// limits, the shares' revocation, the directory sync). The stand-in answers only its `cancel_link` on the `session` pool
// (`relayCancel`), applied to the mocked chain; RELAYER_KEYS holds one throwaway key for that, which never signs, and
// any other session-pool method still answers `relayer_unconfigured`, as before (those routes are mocked above).
//
// EVM gas sponsorship (/v1/evm/sponsor/*, D847, D851, D856) is the Worker's own: its routes, the session proof and the
// real EvmRelayer object (EVM_RELAYER, in memory, its alarm run soon after a change), signing with the stack's relayer
// key (src/relayer-key.ts) and broadcasting to the mocked EVM chain (partner.ts MockEvm), which mines each sponsored
// transaction at once. Each request gets EVM_SPONSOR for its own app (a manifest lists at most 8): the hosted demo's
// app (DEMO_PK) only the exact demo check-in (E2E_DEMO_SPONSOR_TARGETS), every other app the test targets. This file only
// counts the routes' answers per app for the tests and can hold an app's sends; it never answers them.
//
// Control endpoints for the tests (`/__e2e/*`, no CORS, so no page can call them):
//   POST /__e2e/apps                  {name?, scopeId?, origins, status?, settings?, publishableKey?, live?, loginMethods?, launched?, oneWallet?} → {appId, pk}
//                                     (with publishableKey: created once, then the same app is returned, its
//                                     early_addresses set to earlyAddresses when that is given (D1148: the demo's own
//                                     app); live: a pk_live_ key, on LIVE_SCOPE_ID unless scopeId says otherwise)
//   POST /__e2e/add-google            {pk}: Google turned on for an app without it: shared login on its scope on the
//                                     mocked chain, then `login_methods` 'google,email'
//   POST /__e2e/apps/<pk>/revoke      every live share of the app is revoked (an unlock then gets 410 share_revoked)
//   GET  /__e2e/apps/<pk>/shares      [{counter, revoked, partnerOrigin}], oldest first
//   GET  /__e2e/health                {ok, fingerprint, clockOffsetMs} (fingerprint.ts; the run's clock, clock-offset.ts)
//   GET  /__e2e/chain[?sub=<sub>]     {relayed: [{method, tokens: [{provider, sub, claims}]}], sessions}: the transactions
//                                     the relayer sent that carried a token (of `sub`), and the live sessions on its
//                                     path; claim names only, never a token
//   POST /__e2e/evm-sponsor           {appId, hold: true|false} holds the app's sends before the Worker until released;
//                                     {account, delegation: none|journear|other} sets the account's code on the EVM chain
//   GET  /__e2e/evm-sponsor?appId=    {prepares, sends, executed, proofRefusals}: the routes' answers for that app
//   POST /__e2e/links/expire          {rootSub}: the waiting period of the pending members of that root's accounts ends
//                                     now (D864's "too late" path) → {moved}
//   POST /__e2e/links/age             {rootSub, ageMs}: every member of that root's accounts started opening the wallet
//                                     ageMs ago (D875's older links) → {moved}
//   POST /__e2e/links/passkey-wallet  {scopeId, passkeySub, member: {provider: google|email, sub}}: D1045: a wallet made
//                                     with that passkey (its path opened) with `member` as its active backup since an
//                                     hour ago, as the contract leaves an account after link_identity and the wait. The
//                                     mocked chain makes no passkey sign-in (the window's passkey screens have their
//                                     own specs), so the account is put there; the backup's sign-in is the product's.
//                                     `pendingMs` (passkey linking piece 2): the backup was added later and still waits,
//                                     starting to work in that many ms, as link_identity leaves it
//   POST /__e2e/links/passkey-removal {scopeId, passkeySub, by?: {provider, sub} | null, inMs?, waitMs?, staleFallback?}:
//                                     passkey piece 6-5b: that wallet's removal as `retire_root` leaves it, asked by `by`
//                                     (the passkey itself or a backup), taking force in `inMs` (negative: in force
//                                     now) after a wait of `waitMs` (7 days unless given); `by: null` takes it away;
//                                     `staleFallback`: the env's rpcFallback goes on showing the removal after it is
//                                     stopped (two providers that disagree) → {waiting, effectiveAtMs, epoch}, also
//                                     with nothing but the wallet named (a read)
//   POST /__e2e/labels                {appId, text} → {labelId, changeId}: a partner label document in force for that app
//                                     now (D896), written straight to D1 as a version the guarded path took effect
//                                     (status 'active', announced and due in the past). Not the product's path (that is
//                                     the admin lanes', lane-labels.ts): the approval window's tests need a label that
//                                     is served, not its lifecycle. PARTNER_LABELS is "on" in this Worker's env only.
//   POST /__e2e/labels/remove         {labelId}: the entry is removed now (what an owner's removal does to delivery)
//   POST /__e2e/near-code             {account, codeHash, fallbackCodeHash?}: the account's code on the mocked chain as
//                                     `view_account` answers it on the env's rpc, and on its rpcFallback (the same unless
//                                     given: D900's two providers agreeing or not); codeHash null forgets the account
//   POST /__e2e/near-final-lag        {account, primaryMs, fallbackMs}: D941: once the account is created on the mocked
//                                     chain, its key stays invisible at final finality this long on the env's rpc and
//                                     its rpcFallback (optimistic reads see it at once), as testnet's providers lag
//   GET  /__e2e/app-reads?pk=<pk>     {reads: [ms…]}: when the vault's GET /v1/app reads of that app arrived (D896: a test
//                                     waits for the vault's labels read to be older than its freshness window)
//   POST /__e2e/instant-signin        {on} | {reset: true}: the env's instant sign-in switch (`env_settings.instant_signin`,
//                                     D982), as staff's admin route leaves it; counted (on while more `on` than `off`
//                                     came), as the tests that use it run in parallel; `reset` (global-setup) makes it 0
//                                     and off
//   GET  /__e2e/fingerprint-rows?address=<evm>  [{chain, state, written, confirmed, confirmerIsWriter}]: D982 piece 4c: the
//                                     wallet's fingerprint rows as the Worker's own record, write and confirm left them
//   POST /__e2e/fingerprint-forge     {address: <evm>, chain, onChain}: D982 piece 7: the wallet's established record for
//                                     `chain` is made to name another address (a fresh random wallet's), as a bad restore,
//                                     a compromised API or someone writing to D1 could: the row's address in D1, and with
//                                     onChain the slot's entry on the mocked chain too, recomputed from that address and
//                                     the row's own salt (so both NEAR providers agree with it: the worst case, a record
//                                     the early check verifies). D1's guard trigger is lifted for that one write, as a
//                                     direct write to D1 isn't held by it. → {address}: the planted address (test only)
//   GET  /__e2e/security-events?appId=<id>|scopeId=<id>  [{kind, detail}]: the security events the Worker wrote for
//                                     that app (or scope: Home's have no app), oldest first (their `detail` never holds an
//                                     address, a salt, a path or a sub)
//   GET  /__e2e/activity?appId=<id>   [{day, chain, kind, outcome, n}]: the browser-counted approvals the Worker's own
//                                     POST /v1/vault/activity added for that app (migration 0057, D1144)
//   GET  /__e2e/user-events?appId=<id>  [{kind, chain, network, address, usdMicros, userId}]: the app's `user_events` rows
//                                     (the mainnet demo's signatures and key exports), oldest first
//   POST /__e2e/mainnet-demo          {appId, on}: the app's staff switch for the mainnet demo (`apps.mainnet_demo`) set
//                                     straight in D1 → {changed}
//   GET  /__e2e/wallets?address=<a>   [{userId, supportCode, internalId, scopeId, wallets: [{chain, address}],
//                                     identities: [{provider, sub, role, status}]}]: the wallet directory's users listing
//                                     that address (migration 0011, written by the Worker's own POST /v1/wallets/record;
//                                     userId is end_users.token_sub, internalId end_users.user_id, D346)
import {
  base64UrlDecode,
  ckdPayload,
  fromHex,
  linkAccountNonce,
  linkChangeNonce,
  deriveWalletAddresses,
  identityKeyHex,
  linkedCkdPayload,
  revokePayload,
  fromUtf8,
  sessionMessage,
  sessionNonce,
  toHex,
  verifyEd25519,
} from '@hana-id/core';
import { FINGERPRINT_CHAINS, type FingerprintChain, isFingerprintChain, verifyWalletFingerprintWrite, walletFingerprint } from '@hana-id/core/wallet-fingerprint';
import { PASSKEY_ALG_ES256, PASSKEY_PROOF_PREFIX, decodePasskeyProof, passkeyAud, passkeyCkdPayload, passkeySessionNonce, verifyPasskeyProofFor } from '@hana-id/core/passkey';
import { ed25519 } from '@noble/curves/ed25519';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { DEFAULT_IDLE_TTL_MS, DEFAULT_SESSION_TTL_MS, WALLET_IMPORT_PATH } from '@hana-id/console-core';
import { base58 } from '@scure/base';
import { e2eRelayer } from '../relayer-key.ts';
import { API_URL, AUTH_ORIGIN, DEMO_PK, E2E_DEMO_SPONSOR_TARGETS, E2E_ENV, E2E_SPONSOR_TARGETS, ENV_NAME, LIVE_SCOPE_ID, NEAR_RPC, VAULT_ORIGIN, e2eEvmSponsorVar } from '../stack.ts';
import type { ApiApp, ApiCtx, ApiEnv, ApiModules, NewWalletAttempt } from './api-modules.ts';
import { EMAIL_CONSENT_KEY, IDENTITY_SEAL_KEY } from './email-sharing-keys.ts';
import { CHANGE_DELAY_MS, type Chain, type RelayedTx, mpcAnswer } from './chain.ts';
import type { D1Shim } from './d1.ts';
import { json } from './http.ts';
import { runClockOffsetMs } from '../clock-offset.ts';
import { isOneWalletKey, oneWalletOnFor, oneWalletTable, readsOn } from './one-wallet.ts';
import { pinnedClockOffset } from './stack-clock.ts';
import { switchHolders } from './switch-holders.ts';
import type { MockEvm } from './partner.ts';
import { ExecContext, MemoryNamespace, allowAllLimiter, allowAllRateLimit } from './workers.ts';

const KEY_INDEX_LIMIT = 0x8000_0000;

type Body = Record<string, unknown>;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra: Body = {},
  ) {
    super(code);
  }
}

const isBytes = (v: unknown, len?: number): v is number[] =>
  Array.isArray(v) && (len === undefined || v.length === len) && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);
const isObj = (v: unknown): v is Body => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => Number.isSafeInteger(v);
const bytes = (v: number[]): Uint8Array => Uint8Array.from(v);

/** The identity, nonce and claim names a token carries (an email token's JWS JSON payload, or a Google JWT's), unverified. */
function tokenIdentity(jwt: unknown): { provider: 'google' | 'email'; sub: string; nonce: unknown; claims: string[]; expMs: number } | null {
  if (typeof jwt !== 'string') return null;
  const email = jwt.startsWith('{');
  try {
    const payload = email ? (JSON.parse(jwt) as { payload?: unknown }).payload : jwt.split('.')[1];
    const claims = JSON.parse(fromUtf8(base64UrlDecode(typeof payload === 'string' ? payload : ''))) as { sub?: unknown; nonce?: unknown; exp?: unknown };
    if (!isObj(claims)) return null;
    return typeof claims.sub === 'string' ? { provider: email ? 'email' : 'google', sub: claims.sub, nonce: claims.nonce, claims: Object.keys(claims), expMs: Number(claims.exp) * 1000 } : null;
  } catch {
    return null;
  }
}

/** A relayed token as Chain.relayed records it: identity and claim names only. */
const relayedToken = (t: { provider: string; sub: string; claims: string[] }) => ({ provider: t.provider, sub: t.sub, claims: t.claims });

/** The endpoints the stack mocks (they need the relayer, or the MPC): the Worker's app gate runs first. */
const MOCKED = new Set(['/v1/login', '/v1/derive', '/v1/sessions/revoke', '/v1/link', '/v1/link/cancel', '/v1/link/unlink', '/v1/link/retire/cancel']);

/** A fresh VAULT_KEK per stack (`<id>:<base64 of 32 bytes>`, vault/kek.ts): shares live only as long as the stack. */
const newVaultKek = (): string => `1:${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64')}`;

/**
 * The identity token's configuration per stack (docs/identity-token-spec.md; what gen-wrangler and identity-key.ts set
 * on a real env): a fresh P-256 signing key and a standby, their JWKS, and a sub key. Throwaway, never written anywhere.
 */
function identityBindings(apiUrl: string): Record<string, string> {
  const key = () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = privateKey.export({ format: 'jwk' }) as { x: string; y: string; d: string };
    const kid = createHash('sha256').update(JSON.stringify({ crv: 'P-256', kty: 'EC', x: jwk.x, y: jwk.y })).digest('base64url');
    return { private: JSON.stringify({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d }), public: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, kid, use: 'sig', alg: 'ES256' } };
  };
  const [active, standby] = [key(), key()];
  return {
    IDENTITY_ISS: `${apiUrl}/v1/identity`,
    IDENTITY_PUBLIC_KEYS: JSON.stringify([active.public, standby.public]),
    IDENTITY_ACTIVE_KID: active.public.kid,
    IDENTITY_SIGNING_KEY: active.private,
    IDENTITY_SIGNING_KEY_STANDBY: standby.private,
    IDENTITY_SEAL_KEY,
    EMAIL_CONSENT_KEY,
    IDENTITY_SUB_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'),
  };
}

/** The secrets of `env` one env's Workers share (MockApiOptions.secretsOf). */
function sharedSecrets(env: ApiEnv): Partial<ApiEnv> {
  const { IDENTITY_ISS, IDENTITY_PUBLIC_KEYS, IDENTITY_ACTIVE_KID, IDENTITY_SIGNING_KEY, IDENTITY_SIGNING_KEY_STANDBY, IDENTITY_SUB_KEY, USER_ID_KEY, VAULT_KEK } = env;
  return { IDENTITY_ISS, IDENTITY_PUBLIC_KEYS, IDENTITY_ACTIVE_KID, IDENTITY_SIGNING_KEY, IDENTITY_SIGNING_KEY_STANDBY, IDENTITY_SUB_KEY, USER_ID_KEY, VAULT_KEK };
}

type LoginMethodsColumn = 'google' | 'email' | 'google,email' | 'google,passkey' | 'google,email,passkey';

export interface AppSpec {
  name?: string;
  scopeId?: string;
  origins: string[];
  status?: 'active' | 'suspended';
  /** `sessionTtlMs` and `idleTtlMs`: a new app's limits (D967: 23 h 50 min for both) unless a test needs shorter ones. */
  settings?: { persistence?: 'session' | 'none'; rawSign?: 'off' | 'approval'; autoApprovePolicy?: Body | null; sessionTtlMs?: number; idleTtlMs?: number };
  /** `apps.mainnet_demo` (migration 0013, D428): Hana staff's switch for the mainnet demo exception (a test app only). */
  mainnetDemo?: boolean;
  /** A fixed key, for a page that bakes its key in at build time (the demo): the app is created on first use only. */
  publishableKey?: string;
  /**
   * A live app: a `pk_live_` key, on LIVE_SCOPE_ID by default (D51: a test app on a live app's scope is refused). The
   * Worker and the vault then apply a live app's rules: no loopback origin (live mode's LIVE_PARTNER_ORIGIN instead,
   * src/stack.ts), raw signing when `rawSign` is 'approval', no timings.
   */
  live?: boolean;
  /**
   * `apps.login_methods` (migrations 0010, 0048): `'google,email'` turns email login on (default: Google only), `'email'`
   * is an app without Google (with `noGoogleOnScope`, as its scope is registered); with
   * `passkey` the app lists a passkey too and its scope's passkey client is put in force on the mocked chain.
   */
  loginMethods?: LoginMethodsColumn;
  /**
   * The scope takes no Google at all: no Google client of its own (no scope here has one) and shared login off, as one
   * registered for an email-only app. With `loginMethods: 'email'` that is an app without Google; with `'google,email'`
   * an app that lists Google and has lost its client.
   */
  noGoogleOnScope?: boolean;
  /** `apps.identity_email` (migration 0014): when the app may ask to see a person's email (default off). */
  identityEmail?: 'off' | 'on_request' | 'at_login';
  /**
   * `apps.first_login_at` is set, as the Worker's own /v1/login sets it at an app's first login (the mocked one here
   * doesn't): Hana Home then lists the app to a user the wallet directory has no row for (GET /v1/home/apps, D462).
   */
  launched?: boolean;
  /**
   * Mark the app's scope as shared by several partners' apps first (`scopes.app_user_ids`, migration 0026; a test scope
   * only; one way, as staff's mark: an existing scope's apps keep their User IDs). An app created on a marked scope gets
   * its own User IDs (`apps.user_ids` 'app', migration 0030, D919), as the API's createApp writes it.
   */
  sharedScope?: boolean;
  /**
   * D934 (migration 0035): those of `origins` the app may use only inside a frame (`app_origins.frame_only`), as a
   * guarded add marked frame-only leaves them once in force.
   */
  frameOnly?: string[];
  /** `apps.early_addresses` (migration 0040, D982): staff's setting for the app's own page to get early addresses. */
  earlyAddresses?: boolean;
  /**
   * "One wallet per person" on for this app's scope (one-wallet.ts): `'complete'`, every wallet of the scope is known to
   * the check, as on a scope made since; `'older'`, some may not be, and one Google wallet there has no known address. Give the app a scope of its own.
   */
  oneWallet?: 'complete' | 'older';
}

export interface MockApiOptions {
  /** The NEAR RPC the Worker reads (default the stack's). */
  nearRpc?: string;
  /** What /__e2e/health reports (fingerprint.ts). */
  fingerprint?: string;
  /**
   * The env this Worker serves (default E2E_ENV): live mode's second Worker, on the same D1 and chain, serves LIVE_ENV
   * (src/stack.ts). It has no control endpoints: the tests create apps through the default one.
   */
  serves?: { envName: string; vaultOrigin: string; authOrigin: string; apiUrl: string };
  /** The email issuer's iss and public keys (gen-wrangler's EMAIL_ISS / EMAIL_PUBLIC_KEYS), when the env has one. */
  email?: { iss: string; publicKeys: unknown[] };
  /** The stack's Google signing key, for `GET /__e2e/google-key` (google-backend.ts; the tests' stub signs with it). */
  googleKey?: () => Promise<unknown>;
  /** The mocked EVM chain (partner.ts): sponsorship's relayer broadcasts there; `/__e2e/evm-sponsor` sets accounts on it. */
  evm?: MockEvm;
  /**
   * The Solana and Sui wallets on (SOLANA_WALLETS and SUI_WALLETS, as gen-wrangler writes them for a manifest with the
   * `solana` and `sui` blocks): only the Solana and Sui mainnet demo env's Worker (src/stack.ts SOLSUI_ENV).
   */
  chainWallets?: boolean;
  /**
   * The Worker whose secrets this one shares (its identity token keys and sub key, USER_ID_KEY, VAULT_KEK and
   * FINGERPRINT_SALT_KEY): a second Worker of the same env on the same D1 (SOLSUI_ENV's), as a real env's Workers all
   * carry one set. Without it a user signed in through both gets two User IDs, so two directory rows for one wallet.
   */
  secretsOf?: MockApi;
}

/** The session proof's refusals (D856), counted apart for the tests. */
const PROOF_CODES = new Set(['missing_session_proof', 'bad_session_proof', 'stale_session_proof', 'invalid_session_signature', 'bad_wallet_proof', 'proof_replayed']);
const SPONSOR_ROUTES = new Set(['/v1/evm/sponsor/prepare', '/v1/evm/sponsor/send', '/v1/evm/sponsor/status']);

export class MockApi {
  /** The Worker's bindings. */
  readonly env: ApiEnv;
  private readonly exec = new ExecContext();
  private seq = 0;
  private readonly fingerprint: string;
  private readonly control: boolean;
  private readonly googleKey: (() => Promise<unknown>) | null;
  private readonly evm: MockEvm | null;
  /** The sponsorship routes' answers per app, and the apps whose sends are held. */
  private readonly sponsorLog = new Map<string, { prepares: number; sends: number; executed: number; proofRefusals: string[] }>();
  private readonly held = new Map<string, { promise: Promise<void>; release: () => void }>();

  constructor(
    private readonly d1: D1Shim,
    private readonly chain: Chain,
    private readonly api: ApiModules,
    opts: MockApiOptions = {},
  ) {
    oneWalletTable(d1);
    this.fingerprint = opts.fingerprint ?? '';
    this.control = opts.serves === undefined;
    this.googleKey = opts.googleKey ?? null;
    const serves = opts.serves ?? { envName: ENV_NAME, vaultOrigin: VAULT_ORIGIN, authOrigin: AUTH_ORIGIN, apiUrl: API_URL };
    this.evm = opts.evm ?? null;
    const relayer = e2eRelayer();
    const env: ApiEnv = {
      DB: d1,
      ENV_NAME: serves.envName,
      // As the manifest's `network` (gen-wrangler.ts): the mainnet demo (D428) exists only on testnet.
      NETWORK: 'testnet',
      NEAR_RPC: opts.nearRpc ?? NEAR_RPC,
      SIGNER_ACCOUNT: E2E_ENV.signer,
      RELAYER_ACCOUNT: E2E_ENV.relayer,
      VAULT_ORIGIN: serves.vaultOrigin,
      AUTH_ORIGIN: serves.authOrigin,
      API_URL: serves.apiUrl,
      VAULT_KEK: newVaultKek(),
      DO_LOCATION_HINT: '',
      RATE_LIMITER: allowAllLimiter,
      VAULT_IP_LIMIT: allowAllRateLimit,
      VAULT_SHARE_LIMIT: allowAllRateLimit,
      VAULT_STATUS_IP_LIMIT: allowAllRateLimit,
      VAULT_STATUS_SHARE_LIMIT: allowAllRateLimit,
      IDENTITY_SESSION_LIMIT: allowAllRateLimit,
      IDENTITY_ROOT_LIMIT: allowAllRateLimit,
      PLATFORM_IP_LIMIT: allowAllRateLimit,
      PLATFORM_REVOKE_IP_LIMIT: allowAllRateLimit,
      ...identityBindings(serves.apiUrl),
      // The wallet directory's user ids (D312): a throwaway uid key, as usage-setup sets it on a real env.
      USER_ID_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'),
      ...(opts.secretsOf ? sharedSecrets(opts.secretsOf.env) : {}),
      // The mocked chain's sponsorship, no app yet (each request gets its own app's, sponsorRoute); the relayer object
      // reads the chain's settings from it. Only the default Worker sponsors: live mode's has no relayer.
      EVM_SPONSOR: e2eEvmSponsorVar(relayer.address),
      ...(this.control && this.evm ? { EVM_RELAY_KEYS: relayer.keysVar } : {}),
      ...(opts.email ? { EMAIL_ISS: opts.email.iss, EMAIL_PUBLIC_KEYS: JSON.stringify(opts.email.publicKeys) } : {}),
      // D896: partner labels served by GET /v1/app in the local stack (no checked-in manifest turns them on); an app
      // has labels only when a test writes some (/__e2e/labels), so every other window is as before.
      PARTNER_LABELS: 'on',
      // Passkey piece 6-3: GET /v1/app lists a passkey for an app whose row and scope have one (src/server/chain.ts
      // `passkeyScopes`); no other app's answer changes.
      PASSKEYS: 'on',
      ...(opts.chainWallets ? { SOLANA_WALLETS: 'on', SUI_WALLETS: 'on' } : {}),
    };
    env.LOGIN_RELAY = new MemoryNamespace(api.LoginRelay, () => env);
    if (this.control && this.evm) env.EVM_RELAYER = new MemoryNamespace(api.EvmRelayer, () => env, { soonAlarmMs: 250 });
    // The `home` pool (POST /v1/home/login, the Worker's own handler): one throwaway key, and the object that relays.
    env.HOME_RELAYER_KEYS = JSON.stringify([`ed25519:${base58.encode(crypto.getRandomValues(new Uint8Array(64)))}`]);
    // The `session` pool, for the Worker's own POST /v1/home/link/cancel (D902) and POST /v1/wallets/fingerprints (D982
    // piece 4c): one throwaway key, which never signs; its public key is on the mocked relayer account with the write
    // in its method list, so the Worker's pre-flight (fingerprints/pool.ts) lets the write through.
    const poolSeed = crypto.getRandomValues(new Uint8Array(32));
    const poolPublic = ed25519.getPublicKey(poolSeed);
    env.RELAYER_KEYS = JSON.stringify([`ed25519:${base58.encode(new Uint8Array([...poolSeed, ...poolPublic]))}`]);
    // Pushed, not set: the stack's Workers (the default and the live-mode one) share the mocked chain, each its own key.
    this.chain.sessionPoolKeys.push(`ed25519:${base58.encode(poolPublic)}`);
    // D982: the fingerprint salts' key (a throwaway one per stack), so POST /v1/wallets/record makes `pending` rows.
    env.FINGERPRINT_SALT_KEY = opts.secretsOf?.env.FINGERPRINT_SALT_KEY ?? Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
    env.RELAYER_KEY = {
      idFromName: (name: string): string => name,
      get: (_id: string) => ({ relay: async (pool: unknown, _keyIndex: unknown, call: { method: string; args: Body }) => (pool === 'session' ? this.relaySession(call) : this.relayHome(pool, call)) }),
    };
    this.env = env;
  }

  // ---- apps (D1 rows, read back by apps/api's own queries) ----

  /** How many tests hold the env's instant sign-in switch on (`/__e2e/instant-signin`, switch-holders.ts). */
  private instantSigninHolders = 0;

  /**
   * D982 piece 4c: the fingerprint rows of the wallet of `address` (EVM), in the fixed order: each chain's state, and
   * whether a writer and a confirmer are set and differ (never a salt, a session key or an address). Test only.
   */
  fingerprintRows(address: string): { chain: string; state: string; written: boolean; confirmed: boolean; confirmerIsWriter: boolean }[] {
    const user = this.d1.db.prepare('SELECT user_id FROM end_user_wallets WHERE address = ?').get(address) as { user_id: string } | undefined;
    if (!user) return [];
    const rows = this.d1.db
      .prepare("SELECT chain, state, writer_session_pk AS w, confirmed_by_pk AS c FROM wallet_fingerprints WHERE user_id = ? AND key_index = 0 ORDER BY CASE chain WHEN 'stellar' THEN 0 WHEN 'evm' THEN 1 ELSE 2 END")
      .all(user.user_id) as { chain: string; state: string; w: Uint8Array | null; c: Uint8Array | null }[];
    const same = (a: Uint8Array | null, b: Uint8Array | null) => a !== null && b !== null && Buffer.from(a).equals(Buffer.from(b));
    return rows.map((r) => ({ chain: r.chain, state: r.state, written: r.w !== null, confirmed: r.c !== null, confirmerIsWriter: same(r.w, r.c) }));
  }

  /**
   * D982 piece 7 (the `/__e2e/fingerprint-forge` control): the established fingerprint row of the wallet of `address`
   * (EVM) for `chain` names a fresh random wallet's address; with `onChain`, the slot's entry on the mocked chain is
   * recomputed for it from the row's own salt. Test only: it stands for a record the product never makes.
   */
  forgeFingerprint(address: string, chain: FingerprintChain, onChain: boolean): { address: string } {
    const user = this.d1.db.prepare('SELECT user_id FROM end_user_wallets WHERE address = ?').get(address) as { user_id: string } | undefined;
    if (!user) throw new Error('no such wallet');
    const row = this.d1.db
      .prepare("SELECT address, salt FROM wallet_fingerprints WHERE user_id = ? AND key_index = 0 AND generation = 1 AND chain = ? AND state IN ('on_chain', 'confirmed')")
      .get(user.user_id, chain) as { address: string; salt: Uint8Array } | undefined;
    if (!row) throw new Error('no established record for that chain');
    const salt = Uint8Array.from(row.salt);
    const entryFor = (path: string, a: string) => Array.from(walletFingerprint({ signer: E2E_ENV.signer, path, generation: 1, derivationVersion: 1, chain, address: a, salt }));
    // The wallet's path: the one whose entry for `chain` is the row's (the chain keys its entries by path).
    let path: string | null = null;
    for (const [p, held] of this.chain.fingerprints) {
      const e = held.entries.find((x) => x.chain === chain);
      if (e && Buffer.from(e.entry).equals(Buffer.from(entryFor(p, row.address)))) path = p;
    }
    if (path === null) throw new Error('no entry on chain for that record');
    const planted = deriveWalletAddresses(crypto.getRandomValues(new Uint8Array(32)))[chain];
    // Migration 0040's guard (`wallet_fingerprints_fixed`) refuses an established row's new address to any query the
    // Worker makes; someone writing to D1 directly isn't held by it. So does this control: the trigger is dropped,
    // the row changed and the trigger put back, in one transaction.
    const db = this.d1.db;
    const guard = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'wallet_fingerprints_fixed'").get() as { sql: string };
    db.exec('BEGIN');
    try {
      db.exec('DROP TRIGGER wallet_fingerprints_fixed');
      db.prepare('UPDATE wallet_fingerprints SET address = ? WHERE user_id = ? AND key_index = 0 AND generation = 1 AND chain = ?').run(planted, user.user_id, chain);
      db.exec(guard.sql);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    if (onChain) {
      const held = this.chain.fingerprints.get(path)!;
      held.entries = held.entries.map((x) => (x.chain === chain ? { chain, entry: entryFor(path, planted) } : x));
    }
    return { address: planted };
  }

  /** The security events the Worker wrote for an app, or a scope (Home's have no app), oldest first (test only). */
  securityEvents(by: { appId: string } | { scopeId: string }): { kind: string; detail: unknown }[] {
    const [col, v] = 'appId' in by ? ['app_id', by.appId] : ['scope_id', by.scopeId];
    const rows = this.d1.db.prepare(`SELECT kind, detail_json AS d FROM security_events WHERE ${col} = ? ORDER BY detected_at, id`).all(v) as { kind: string; d: string }[];
    return rows.map((r) => ({ kind: r.kind, detail: JSON.parse(r.d) as unknown }));
  }

  /** The app's `user_events` rows (the mainnet demo's signatures and key exports), oldest first. */
  userEvents(appId: string): { kind: string; chain: string | null; network: string | null; address: string | null; usdMicros: number | null; userId: string | null }[] {
    return this.d1.db.prepare('SELECT kind, chain, network, address, usd_micros AS usdMicros, user_id AS userId FROM user_events WHERE app_id = ? ORDER BY at, id').all(appId) as never;
  }

  /** D1144: the app's `app_activity_days` rows (one per period, a day or a month), their members parsed. */
  activityRows(appId: string): { period: string; approvals: Record<string, [number, number, number, number]> }[] {
    const rows = this.d1.db.prepare('SELECT period, approvals_json FROM app_activity_days WHERE app_id = ? ORDER BY period').all(appId) as { period: string; approvals_json: string }[];
    return rows.map((r) => ({ period: r.period, approvals: JSON.parse(r.approvals_json) }));
  }

  createApp(spec: AppSpec): { appId: string; pk: string } {
    if (spec.publishableKey !== undefined) {
      if (spec.live) throw new Error('a live app gets a fresh key: publishableKey is for pk_test_ apps');
      if (!/^pk_test_[1-9A-HJ-NP-Za-km-z]{16,64}$/u.test(spec.publishableKey)) throw new Error('publishableKey must be a pk_test_ key');
      const existing = this.d1.db.prepare('SELECT app_id AS id FROM app_keys WHERE key = ?').get(spec.publishableKey) as { id: string } | undefined;
      if (existing) {
        // D1148: the demo page's key is built in, so its one app is switched for the test that needs early addresses.
        if (spec.earlyAddresses !== undefined) this.d1.db.prepare('UPDATE apps SET early_addresses = ? WHERE id = ?').run(spec.earlyAddresses ? 1 : 0, existing.id);
        return { appId: existing.id, pk: spec.publishableKey };
      }
    }
    this.seq += 1;
    // `app_` and letters or digits only, as real app ids (the sponsorship manifest refuses any other key, D835).
    const appId = `app_e2e${this.seq}x${toHex(crypto.getRandomValues(new Uint8Array(4)))}`;
    const pk = spec.publishableKey ?? `${spec.live ? 'pk_live_' : 'pk_test_'}${base58.encode(crypto.getRandomValues(new Uint8Array(16)))}`;
    const s = spec.settings ?? {};
    const scopeId = spec.scopeId ?? (spec.live ? LIVE_SCOPE_ID : 'e2e');
    const now = Date.now();
    // The hot DB after migration 0006: the scope row (one environment per scope; a key of the other one is refused by
    // its triggers), the app, its key in app_keys, and its origins in force (active_from 0, as migrated).
    // Only when the scope has no row yet: an INSERT OR IGNORE of an unmarked row over a marked scope is refused by 0026's
    // trigger (it runs before the conflict is resolved, so a mark can't be undone that way).
    this.d1.db
      .prepare("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at, app_user_ids) SELECT ?, 'org_legacy', ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM scopes WHERE scope_id = ?)")
      .run(scopeId, spec.live ? 'live' : 'test', now, now, now, spec.sharedScope ? 1 : 0, scopeId);
    if (spec.sharedScope) this.d1.db.prepare('UPDATE scopes SET app_user_ids = 1 WHERE scope_id = ? AND app_user_ids = 0').run(scopeId);
    // The User ID mode from the scope's mark, as the API's createApp writes it (D919): 'app' on a marked scope.
    this.d1.db
      .prepare(
        // The limits a new app gets, as the API's createApp names them (D967), so the suite signs in for 23 h 50 min
        // as production does; never the columns' own DEFAULTs (12 h, 2 h).
        `INSERT INTO apps (id, name, scope_id, publishable_key, status, persistence, raw_sign, auto_approve_policy, session_ttl_ms, idle_ttl_ms, user_ids)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE s.app_user_ids WHEN 1 THEN 'app' WHEN 0 THEN 'scope' END FROM scopes s WHERE s.scope_id = ?`,
      )
      .run(
        appId,
        spec.name ?? 'E2E Partner',
        scopeId,
        pk,
        spec.status ?? 'active',
        s.persistence ?? 'session',
        s.rawSign ?? 'off',
        s.autoApprovePolicy ? JSON.stringify(s.autoApprovePolicy) : null,
        s.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS,
        s.idleTtlMs ?? DEFAULT_IDLE_TTL_MS,
        scopeId,
      );
    if (spec.status === 'suspended') this.d1.db.prepare('UPDATE apps SET suspended_by = 1 WHERE id = ?').run(appId);
    if (spec.loginMethods) this.d1.db.prepare('UPDATE apps SET login_methods = ? WHERE id = ?').run(spec.loginMethods, appId);
    if (spec.identityEmail) this.d1.db.prepare('UPDATE apps SET identity_email = ? WHERE id = ?').run(spec.identityEmail, appId);
    if (spec.noGoogleOnScope) this.setSharedLogin(scopeId, false);
    if (spec.loginMethods?.split(',').includes('passkey') && !this.chain.passkeyScopes.has(scopeId)) {
      this.chain.passkeyScopes.add(scopeId);
      // The scope's clients changed on the chain: GET /v1/app sees the passkey client at once, not after a view of the
      // scope cached before it (views.ts, 10 s) runs out.
      this.api.forgetScope(scopeId);
    }
    if (spec.mainnetDemo) this.d1.db.prepare('UPDATE apps SET mainnet_demo = 1 WHERE id = ?').run(appId);
    if (spec.earlyAddresses) this.d1.db.prepare('UPDATE apps SET early_addresses = 1 WHERE id = ?').run(appId);
    if (spec.oneWallet) oneWalletOnFor(this.d1, scopeId, spec.oneWallet === 'complete');
    if (spec.launched) this.d1.db.prepare('UPDATE apps SET first_login_at = ? WHERE id = ?').run(now, appId);
    this.d1.db.prepare("INSERT INTO app_keys (id, app_id, key, created_by, created_at) VALUES (?, ?, ?, 'e2e', ?)").run(`key_${appId}`, appId, pk, now);
    const insert = this.d1.db.prepare('INSERT INTO app_origins (app_id, origin, active_from) VALUES (?, ?, 0)');
    for (const o of spec.origins) insert.run(appId, o);
    const frameOnly = this.d1.db.prepare('UPDATE app_origins SET frame_only = 1 WHERE app_id = ? AND origin = ?');
    for (const o of spec.frameOnly ?? []) frameOnly.run(appId, o);
    return { appId, pk };
  }

  /** Shared login of a scope on the mocked chain, on or off (the contract's `SetAllowShared`), seen by the API at once. */
  private setSharedLogin(scopeId: string, on: boolean): void {
    if (on) this.chain.sharedLoginOff.delete(scopeId);
    else this.chain.sharedLoginOff.add(scopeId);
    this.api.forgetScope(scopeId);
  }

  /** Google turned on for an app that had none: shared login on its scope, then the app's list, in the real order. */
  private addGoogle(pk: string): void {
    const app = this.d1.db.prepare('SELECT a.id, a.scope_id FROM apps a JOIN app_keys k ON k.app_id = a.id WHERE k.key = ?').get(pk) as { id: string; scope_id: string } | undefined;
    if (!app) throw new HttpError(404, 'no_app');
    this.setSharedLogin(app.scope_id, true);
    this.d1.db.prepare("UPDATE apps SET login_methods = 'google,email' WHERE id = ?").run(app.id);
  }



  /**
   * D896: a partner label document in force for `appId` now: a new entry of the app's org and scope and one version of
   * it, as the guarded path leaves a version once it took effect (announced, its time passed, recorded active). The
   * text is stored exactly as given, with its sha256 and size: the vault re-hashes and re-parses it, as for any.
   */
  seedLabel(appId: string, text: string): { labelId: string; changeId: string } {
    const app = this.d1.db.prepare('SELECT org_id, scope_id FROM apps WHERE id = ?').get(appId) as { org_id: string; scope_id: string } | undefined;
    if (!app) throw new HttpError(404, 'no_app');
    const doc = JSON.parse(text) as { context?: Record<string, Record<string, string>> };
    const c = doc.context ?? {};
    const contextKey = c.near ? `near:${c.near.network}:${c.near.account}` : c.soroban ? `soroban:${c.soroban.networkPassphrase}:${c.soroban.contract}` : `stellar:${c.stellar?.networkPassphrase ?? ''}`;
    const id = toHex(crypto.getRandomValues(new Uint8Array(8)));
    const labelId = `pl_e2e${id}`;
    const changeId = `lc_e2e${id}`;
    const bytes = Buffer.from(text, 'utf8');
    const now = Date.now();
    this.d1.db.prepare("INSERT INTO partner_labels (id, org_id, scope_id, created_at, created_by) VALUES (?, ?, ?, ?, 'e2e')").run(labelId, app.org_id, app.scope_id, now);
    this.d1.db
      .prepare(
        `INSERT INTO label_changes (id, label_id, org_id, scope_id, doc_text, doc_schema, doc_sha256, doc_bytes, context_key, apps_json, status, proposed_by, proposer_sub, proposed_at, notified_at, active_from, activated_recorded_at, request_id)
         VALUES (?, ?, ?, ?, ?, 'journear-labels/1', ?, ?, ?, ?, 'active', 'e2e', 'e2e', ?, ?, ?, ?, ?)`,
      )
      .run(changeId, labelId, app.org_id, app.scope_id, text, createHash('sha256').update(bytes).digest('hex'), bytes.length, contextKey, JSON.stringify([appId]), now - 2_000, now - 1_500, now - 1_000, now - 1_000, `rq_e2e${id}`);
    return { labelId, changeId };
  }

  /** D896: removes a seeded entry now (`removed_at`): GET /v1/app stops serving it at once. */
  removeLabel(labelId: string): number {
    return Number(this.d1.db.prepare("UPDATE partner_labels SET removed_at = ?, removed_by = 'e2e' WHERE id = ? AND removed_at IS NULL").run(Date.now(), labelId).changes);
  }

  /** Revokes every live share of the app (apps/api's vault_shares rows) and returns how many. */
  revokeApp(pk: string): number {
    const r = this.d1.db
      .prepare('UPDATE vault_shares SET revoked_at = ? WHERE app_id = (SELECT app_id FROM app_keys WHERE key = ?) AND revoked_at IS NULL')
      .run(Date.now(), pk);
    return Number(r.changes);
  }

  /** The app's shares, oldest first. */
  shares(pk: string): { counter: number; revoked: boolean; partnerOrigin: string; lastOpenedAtMs: number | null; lastApprovedAtMs: number | null }[] {
    return this.d1.db
      .prepare('SELECT counter, revoked_at, partner_origin, last_opened_at, last_approved_at FROM vault_shares WHERE app_id = (SELECT app_id FROM app_keys WHERE key = ?) ORDER BY created_at, rowid')
      .all(pk)
      .map((r) => ({
        counter: Number(r.counter),
        revoked: r.revoked_at !== null,
        partnerOrigin: String(r.partner_origin),
        lastOpenedAtMs: r.last_opened_at === null ? null : Number(r.last_opened_at),
        lastApprovedAtMs: r.last_approved_at === null ? null : Number(r.last_approved_at),
      }));
  }

  /**
   * D971: moves the stored time of the last press back by `ageMs` on every share of the app, as if that long had
   * passed with nobody approving anything (the auto-approve person check reads it; a test can't wait 2 hours).
   */
  ageLastApproved(pk: string, ageMs: number): number {
    return Number(this.d1.db.prepare('UPDATE vault_shares SET last_approved_at = last_approved_at - ? WHERE app_id = (SELECT app_id FROM app_keys WHERE key = ?) AND last_approved_at IS NOT NULL').run(ageMs, pk).changes);
  }

  // ---- HTTP ----

  /** D896: when each vault read of GET /v1/app arrived, by publishable key. */
  private readonly appReads = new Map<string, number[]>();

  async handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/v1/app' && req.method === 'GET' && req.headers.get('origin') === this.env.VAULT_ORIGIN) {
      const pk = req.headers.get('x-hana-key') ?? '';
      this.appReads.set(pk, [...(this.appReads.get(pk) ?? []), Date.now()].slice(-50));
    }
    if (url.pathname.startsWith('/__e2e/')) return this.control ? this.controlEndpoint(req, url) : json(404, { error: 'not_found' });
    if (req.method === 'POST' && MOCKED.has(url.pathname)) return this.mocked(req, url.pathname);
    if (SPONSOR_ROUTES.has(url.pathname)) return this.sponsorRoute(req, url);
    const res = await this.api.worker.fetch(req, this.envOf(req), this.exec);
    // A pinned test's GET /v1/app ahead of the run's time (stack-clock.ts) may have set the Worker's price refresh gate
    // to its time, which would hold every other test's refreshes off until then: forgotten, so the next request of any
    // other test refreshes at once (the stack's CoinGecko answers in-process). Its prices were the fixed table anyway.
    if (url.pathname === '/v1/app' && (pinnedClockOffset() ?? 0) > 0) await this.api.clearMainnetDemoPrices({ keepCache: true });
    return res;
  }

  /** The env as this request's app reads it: with "one wallet per person" on where its test asked for it. */
  private envOf(req: Request): ApiEnv {
    return isOneWalletKey(this.d1, req.headers.get('x-hana-key') ?? '') ? { ...this.env, DB: readsOn(this.d1) } : this.env;
  }

  /** A sponsorship route, answered by the Worker with this app's EVM_SPONSOR; counted, and held while the test asks. */
  private async sponsorRoute(req: Request, url: URL): Promise<Response> {
    const key = req.headers.get('x-hana-key') ?? '';
    const app = this.d1.db.prepare('SELECT app_id AS id FROM app_keys WHERE key = ?').get(key) as { id: string } | undefined;
    // The hosted demo's app: the exact check-in only (its gas-free card, D867); every other app: the test targets.
    const targets = key === DEMO_PK ? E2E_DEMO_SPONSOR_TARGETS : E2E_SPONSOR_TARGETS;
    const env = app ? { ...this.env, EVM_SPONSOR: e2eEvmSponsorVar(e2eRelayer().address, [app.id], targets) } : this.env;
    const route = url.pathname.slice('/v1/evm/sponsor/'.length);
    if (!app || req.method !== 'POST') return this.api.worker.fetch(req, env, this.exec);
    const log = this.logFor(app.id);
    if (route === 'prepare') log.prepares += 1;
    if (route === 'send') {
      log.sends += 1;
      await this.held.get(app.id)?.promise;
    }
    const res = await this.api.worker.fetch(req, env, this.exec);
    const b = (await res.clone().json().catch(() => ({}))) as { code?: unknown; status?: unknown };
    if (route === 'send' && res.status === 200 && b.status === 'executed') log.executed += 1;
    if (typeof b.code === 'string' && PROOF_CODES.has(b.code)) log.proofRefusals.push(b.code);
    return res;
  }

  private logFor(appId: string) {
    let l = this.sponsorLog.get(appId);
    if (!l) {
      l = { prepares: 0, sends: 0, executed: 0, proofRefusals: [] };
      this.sponsorLog.set(appId, l);
    }
    return l;
  }

  /** POST /__e2e/evm-sponsor and GET /__e2e/evm-sponsor?appId= (see the header). */
  private async sponsorControl(req: Request, url: URL): Promise<Response> {
    if (req.method === 'GET') return json(200, this.logFor(url.searchParams.get('appId') ?? ''));
    const b = (await req.json()) as Body;
    if (typeof b.hold === 'boolean' && typeof b.appId === 'string') {
      const held = this.held.get(b.appId);
      if (b.hold && !held) {
        let release!: () => void;
        const promise = new Promise<void>((r) => (release = r));
        this.held.set(b.appId, { promise, release });
      } else if (!b.hold && held) {
        held.release();
        this.held.delete(b.appId);
      }
    }
    if (typeof b.account === 'string' && (b.delegation === 'none' || b.delegation === 'journear' || b.delegation === 'other')) this.evm?.setDelegation(b.account, b.delegation);
    return json(200, { ok: true });
  }

  /** The mocked endpoints: the Worker's app gate (key, origin rule, CORS), then the mock. */
  private async mocked(req: Request, endpoint: string): Promise<Response> {
    const ctx = this.api.newCtx(this.env, crypto.randomUUID(), endpoint, req);
    const gate = await this.api.appGate(req, this.env, ctx, 'relay');
    if (!gate.ok) return gate.response;
    // As apps/api's /v1/login: a test-scope app's success carries the request's own timings.
    if (endpoint === '/v1/login') ctx.exposeTimings = gate.app.environment === 'test';
    try {
      const b = await this.body(req);
      if (endpoint === '/v1/login') return await this.login(ctx, gate.app, b, this.envOf(req));
      if (endpoint === '/v1/derive') return await this.derive(ctx, b);
      if (endpoint === '/v1/sessions/revoke') return await this.revoke(ctx, b);
      return await this.links(ctx, gate.app, endpoint, b, this.envOf(req));
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return this.api.done(ctx, e.status, { error: e.code, code: e.code, ...e.extra });
    }
  }

  private async body(req: Request): Promise<Body> {
    let v: unknown;
    try {
      v = await req.json();
    } catch {
      throw new HttpError(400, 'bad_request');
    }
    if (!isObj(v)) throw new HttpError(400, 'bad_request');
    return v;
  }

  // ---- /v1/login, /v1/derive (the chain side is chain.ts) ----

  private async login(ctx: ApiCtx, app: ApiApp, b: Body, env: ApiEnv): Promise<Response> {
    if (
      typeof b.jwt !== 'string' ||
      !isBytes(b.sessionPublicKey, 32) ||
      !isInt(b.expiresAtMs) ||
      !isBytes(b.salt) ||
      !isInt(b.keyIndex) ||
      !isInt(b.maxUses) ||
      !isBytes(b.signature, 64) ||
      typeof b.pk1 !== 'string' ||
      typeof b.pk2 !== 'string'
    ) {
      throw new HttpError(400, 'bad_request');
    }
    if (b.keyIndex < 0 || b.keyIndex >= KEY_INDEX_LIMIT) throw new HttpError(400, 'bad_request');
    // An automatic link (batch 8b, D133): an email token and its mode; the session signature is then over the linked
    // CKD payload. Its `auto_link` nonce is the vault's to check (and apps/api's precheck, with its own tests).
    if (b.linkJwt !== undefined && !(typeof b.linkJwt === 'string' && b.linkJwt.startsWith('{'))) throw new HttpError(400, 'bad_request');
    if (b.linkImmediate !== undefined && (typeof b.linkImmediate !== 'boolean' || b.linkJwt === undefined)) throw new HttpError(400, 'bad_request');
    // The export window's chain label (D430), as apps/api's toLogin checks it.
    if (b.exportChain !== undefined && b.exportChain !== 'stellar' && b.exportChain !== 'evm' && b.exportChain !== 'near') throw new HttpError(400, 'bad_request');
    const sessionPublicKey = bytes(b.sessionPublicKey);
    const commitment = { signer: E2E_ENV.signer, scopeId: app.scope_id, sessionPublicKey, expiresAtMs: b.expiresAtMs, keyIndex: b.keyIndex, maxUses: b.maxUses, salt: bytes(b.salt) };
    // D1088: a passkey proof (`passkey:…`), judged as the contract judges it (`passkeySignIn`); the sign-up's backup
    // (`signup_link`) is not stood in here. Else an email token (JWS JSON, `{"payload":…}`) or a Google one; the path
    // is the contract's (the identity's own, or its account root's, batch 7). The token's signature is the vault's to
    // check here (and apps/api's own tests'), as for Google.
    const isPasskey = b.jwt.startsWith(PASSKEY_PROOF_PREFIX);
    if (isPasskey && b.linkJwt !== undefined) throw new HttpError(400, 'bad_request');
    const who = isPasskey ? await this.passkeySignIn(app, b.jwt, passkeySessionNonce(commitment)) : tokenIdentity(b.jwt);
    // apps/api's claim allow-list (claims.ts, the real function): a Google token with any other claim (an email, a
    // Workspace domain) is refused before it can be relayed, as the Worker's /v1/login does.
    const claim = who?.provider === 'google' ? this.api.disallowedClaim(b.jwt) : null;
    if (claim) throw new HttpError(400, 'token_has_pii', { data: { claim } });
    const nonce = sessionNonce(commitment);
    if (!who || (!isPasskey && who.nonce !== nonce)) throw new HttpError(401, 'token_invalid');
    if (this.chain.session(sessionPublicKey)) throw new HttpError(409, 'session_exists');
    const link = typeof b.linkJwt === 'string' ? { jwt: b.linkJwt, immediate: b.linkImmediate === true } : null;
    const signed = isPasskey ? passkeyCkdPayload(b.jwt, b.pk1, b.pk2) : link ? linkedCkdPayload(b.pk1, b.pk2, link.jwt, link.immediate) : ckdPayload(b.pk1, b.pk2);
    if (!(await verifyEd25519(sessionPublicKey, bytes(b.signature), sessionMessage(1, signed)))) throw new HttpError(401, 'invalid_signature');
    // The contract refuses a Google token on a scope with no Google client and shared login off.
    if (who.provider === 'google' && this.chain.sharedLoginOff.has(app.scope_id)) throw new HttpError(403, 'shared_login_disabled');
    const self = { provider: who.provider, sub: who.sub };
    if (this.chain.pathIdentity(app.scope_id, self) === 'pending') throw new HttpError(409, 'link_pending');
    // The Worker's own check before a login that would open a wallet, or links one (apps/api login.ts step 9), where the
    // app's test turned it on: the real code, the issuer's real answer over the binding, the mocked chain's standings.
    const attempt = await this.newWalletCheck(env, ctx, app, b, who, self, link?.jwt ?? null);
    if (attempt instanceof Response) return attempt;
    // The relayer sends create_session_and_derive: what reached the chain (the contract may still refuse a link below).
    const linkWho = typeof b.linkJwt === 'string' ? tokenIdentity(b.linkJwt) : null;
    this.chain.relayed.push({ method: 'create_session_and_derive', tokens: [relayedToken(who), ...(linkWho ? [relayedToken(linkWho)] : [])] });
    if (link) {
      const e = tokenIdentity(link.jwt);
      if (!e || e.provider !== 'email') throw new HttpError(400, 'bad_request');
      const refused = this.chain.autoLink(app.scope_id, self, { provider: 'email', sub: e.sub }, link.immediate);
      if (refused) {
        attempt?.abandon();
        throw new HttpError(422, 'link_refused', { reason: refused });
      }
    }
    const pi = this.chain.pathIdentity(app.scope_id, self);
    if (pi === 'pending') throw new HttpError(409, 'link_pending');
    const session = { path: `${app.scope_id}#${pi.provider}#${pi.sub}#${b.keyIndex}`, scope_id: app.scope_id, expires_at_ms: b.expiresAtMs, max_uses: b.maxUses, used: 1 };
    this.chain.sessions.set(toHex(sessionPublicKey), session);
    this.chain.sessionOpened.set(toHex(sessionPublicKey), Date.now());
    // The path's identity has a wallet now (`opened`, D130).
    this.chain.opened.add(identityKeyHex(app.scope_id, pi.provider, pi.sub));
    attempt?.sent(Promise.resolve({ ok: true }), (r) => r.ok);
    const result = mpcAnswer(b.pk1, session.path);
    const nearTx = this.chain.newTxHash();
    this.chain.txs.set(nearTx, result);
    // As the Worker's /v1/login (C15, D919): the Support ID this app gives the account root, by the Worker's own code.
    const supportId = await this.api.sessionSupportId(this.env, app, pi);
    return this.api.done(ctx, 200, { result, session: { scope_id: session.scope_id, expires_at_ms: session.expires_at_ms, max_uses: session.max_uses, used: 1 }, nearTx, ...(supportId ? { supportId } : {}) });
  }

  /** A Google wallet from before the check, sent as the hourly job sends it: no address is known for it. */
  private async olderGoogleWallet(scopeId: string): Promise<void> {
    const body = { v: 1, signIns: [{ scopeId, provider: 'google', sub: `9${String(Date.now()).padStart(20, '0')}` }], countFromMs: 0, countToMs: 1 };
    const issuer = this.env.EMAIL_ISSUER as { fetch(url: string, init: RequestInit): Promise<Response> };
    const res = await issuer.fetch(`https://email-issuer.internal${WALLET_IMPORT_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (res.status !== 200) throw new Error(`wallet-import: ${res.status}`);
  }

  private async newWalletCheck(env: ApiEnv, ctx: ApiCtx, app: ApiApp, b: Body, who: { provider: string; sub: string; expMs?: number }, self: { provider: string; sub: string }, linkJwt: string | null): Promise<NewWalletAttempt | Response | null> {
    if (env === this.env) return null;
    const pi = this.chain.pathIdentity(app.scope_id, self);
    const opens = pi !== 'pending' && this.chain.opened.has(identityKeyHex(app.scope_id, pi.provider, pi.sub));
    if (opens && !linkJwt) return null;
    const linked = linkJwt ? tokenIdentity(linkJwt) : null;
    const signIns = [who, linked].filter((x) => x !== null && (x.provider === 'google' || x.provider === 'email')).map((x) => ({ provider: x!.provider, sub: x!.sub, tokenEndMs: x!.expMs ?? 0 }));
    // The account a link joins (apps/api link-check.ts): the side that has the wallet, else the one that signs in.
    const theirs = linked ? this.chain.pathIdentity(app.scope_id, { provider: linked.provider, sub: linked.sub }) : null;
    const theirsOpens = theirs !== null && theirs !== 'pending' && this.chain.opened.has(identityKeyHex(app.scope_id, theirs.provider, theirs.sub));
    const joins = theirsOpens ? theirs : linked ? pi : null;
    return this.askCheck(env, ctx, app, '/v1/login', {
      signIns,
      joins: joins === 'pending' ? null : joins,
      unread: false,
      noGoogleHere: b.noGoogleHere === true,
      matchFirst: Promise.resolve(b.ahead === true),
      linkWaits: linkJwt !== null && b.linkImmediate !== true,
    });
  }

  /** The Worker's own check before a sign-in is added to a wallet (apps/api links.ts): the added one is asked about. */
  private async addedSignInCheck(env: ApiEnv, ctx: ApiCtx, app: ApiApp, b: Body, a: { provider: string; sub: string }, n: { provider: string; sub: string; expMs?: number }): Promise<NewWalletAttempt | Response | null> {
    if (env === this.env) return null;
    const root = this.chain.pathIdentity(app.scope_id, a);
    if (root === 'pending') return null;
    return this.askCheck(env, ctx, app, '/v1/link', {
      signIns: [{ provider: n.provider, sub: n.sub, tokenEndMs: n.expMs ?? 0 }],
      joins: { provider: root.provider, sub: root.sub },
      unread: false,
      noGoogleHere: b.noGoogleHere === true,
      matchFirst: Promise.resolve(false),
      linkWaits: true,
      adds: true,
    });
  }

  private async askCheck(env: ApiEnv, ctx: ApiCtx, app: ApiApp, endpoint: string, ask: Record<string, unknown>): Promise<NewWalletAttempt | Response> {
    const attempt = new this.api.NewWalletAttempt(env, this.exec, { requestId: crypto.randomUUID(), endpoint, appId: app.id, scopeId: app.scope_id }, this.api.readSwitch(env, app.scope_id).then((value) => ({ ok: true as const, value })), ask);
    const verdict = await attempt.verdict;
    if (verdict.open) return attempt;
    attempt.abandon();
    const no = this.api.newWalletRefusal(verdict);
    return this.api.done(ctx, no.status, no.body);
  }

  /**
   * The RelayerKey object's `relay` for the `home` pool (apps/api relayer-key.ts RelayResult): the Worker's
   * /v1/home/login checked the token, its nonce, the session signature and the identity's standing before it got here,
   * as it does before a real relay. `create_session_and_derive` on the mocked chain, as `login` above: the path is the
   * contract's (a member's root's), the session is one the Worker's `get_session` then finds, and the answer is the
   * test MPC's. A refusal is the contract's panic (`contract_rejected`, executed by the signer).
   */
  private relayHome(pool: unknown, call: { method: string; args: Body }): Body {
    if (pool !== 'home' || call.method !== 'create_session_and_derive') return { ok: false, status: 400, code: 'method_not_allowed', error: 'Not relayed by this pool' };
    const a = call.args;
    const who = tokenIdentity(a.jwt);
    const panic = (error: string): Body => ({ ok: false, status: 422, code: 'contract_rejected', error, executor: E2E_ENV.signer, nearTx: this.chain.newTxHash() });
    if (!who || typeof a.scope_id !== 'string' || !isBytes(a.session_public_key, 32) || !isInt(a.expires_at_ms) || !isInt(a.key_index) || !isInt(a.max_uses) || typeof a.pk1 !== 'string') return panic('Malformed arguments');
    const sessionPublicKey = bytes(a.session_public_key);
    this.chain.relayed.push({ method: 'create_session_and_derive', tokens: [relayedToken(who)] });
    if (this.chain.session(sessionPublicKey)) return panic('Session key in use');
    const pi = this.chain.pathIdentity(a.scope_id, { provider: who.provider, sub: who.sub });
    if (pi === 'pending') return panic('Sign-in method link is pending');
    const session = { path: `${a.scope_id}#${pi.provider}#${pi.sub}#${a.key_index}`, scope_id: a.scope_id, expires_at_ms: a.expires_at_ms, max_uses: a.max_uses, used: 1 };
    this.chain.sessions.set(toHex(sessionPublicKey), session);
    this.chain.sessionOpened.set(toHex(sessionPublicKey), Date.now());
    this.chain.opened.add(identityKeyHex(a.scope_id, pi.provider, pi.sub));
    const result = mpcAnswer(a.pk1, session.path);
    const nearTx = this.chain.newTxHash();
    this.chain.txs.set(nearTx, result);
    return { ok: true, result, nearTx };
  }

  /**
   * The RelayerKey object's `relay` for the `session` pool, `cancel_link` only (D902): the Worker's
   * /v1/home/link/cancel verified the proof (RS256, its nonce over this root, member and epoch) and prechecked the
   * contract's rules before it got here. Applied to the mocked chain as links.rs would: the epoch must be the account's
   * and the member still pending, else the contract's panic (reverted). Anything else on this pool is answered as an
   * unconfigured relayer, as before D902.
   */
  private relaySession(call: { method: string; args: Body }): Body {
    return call.method === 'record_wallet_fingerprints' ? this.relayFingerprints(call.args) : this.relayCancel(call);
  }

  /**
   * D982 piece 4c: `record_wallet_fingerprints` as contract v5 applies it (fingerprints.rs): a live session used at least
   * once, derivation version 1, 1 to 3 entries in the fixed order, none all zeros, the session key's signature over the
   * write message for this signer and the session's own path (core's `verifyWalletFingerprintWrite`, the contract's
   * rule); then each entry written once (Chain.recordFingerprints). Anything else is the contract's panic.
   */
  private relayFingerprints(a: Body): Body {
    const panic = (error: string): Body => ({ ok: false, status: 422, code: 'contract_rejected', error, executor: E2E_ENV.signer, nearTx: this.chain.newTxHash() });
    if (!isBytes(a.session_public_key, 32) || !isBytes(a.signature, 64) || a.derivation_version !== 1 || !Array.isArray(a.entries)) return panic('Malformed arguments');
    const sessionPublicKey = bytes(a.session_public_key);
    const s = this.chain.session(sessionPublicKey);
    if (!s) return panic('No session');
    if (s.used < 1) return panic('Session has not been used');
    const raw = a.entries as unknown[];
    const entries: { chain: FingerprintChain; entry: Uint8Array }[] = [];
    for (const e of raw) {
      const x = e as { chain?: unknown; entry?: unknown };
      if (typeof x.chain !== 'string' || !(FINGERPRINT_CHAINS as readonly string[]).includes(x.chain) || !isBytes(x.entry, 32)) return panic('Malformed entry');
      entries.push({ chain: x.chain as FingerprintChain, entry: bytes(x.entry) });
    }
    const write = { signer: E2E_ENV.signer, path: s.path, generation: 1, derivationVersion: 1, entries };
    // The payload builder refuses what the contract refuses (count, order, a chain twice, all zeros).
    if (!verifyWalletFingerprintWrite(sessionPublicKey, write, bytes(a.signature))) return panic('Invalid signature');
    const result = this.chain.recordFingerprints(
      s.path,
      entries.map((e) => ({ chain: e.chain, entry: [...e.entry] })),
    );
    return { ok: true, result, nearTx: this.chain.newTxHash() };
  }

  private relayCancel(call: { method: string; args: Body }): Body {
    if (call.method !== 'cancel_link') return { ok: false, status: 503, code: 'relayer_unconfigured', error: 'The relayer is not configured' };
    const a = call.args;
    const who = tokenIdentity(a.jwt);
    const panic = (error: string): Body => ({ ok: false, status: 422, code: 'contract_rejected', error, executor: E2E_ENV.signer, nearTx: this.chain.newTxHash() });
    if (!who || typeof a.member_key !== 'string' || !isInt(a.epoch)) return panic('Malformed arguments');
    this.chain.relayed.push({ method: 'cancel_link', tokens: [relayedToken(who)] });
    const found = this.chain.accountOf(a.member_key);
    if (!found) return panic('No such member');
    if (found.account.epoch !== a.epoch) return panic('Wrong epoch');
    const member = found.account.members.find((m) => m.key === a.member_key);
    if (!member || this.chain.isActive(member)) return panic('No such member');
    if (!this.chain.unlink(a.member_key, false)) return panic('No such member');
    return { ok: true, result: null, nearTx: this.chain.newTxHash() };
  }

  private async derive(ctx: ApiCtx, b: Body): Promise<Response> {
    if (!isBytes(b.sessionPublicKey, 32) || !isInt(b.counter) || !isBytes(b.signature, 64) || typeof b.pk1 !== 'string' || typeof b.pk2 !== 'string') {
      throw new HttpError(400, 'bad_request');
    }
    const s = this.chain.session(bytes(b.sessionPublicKey));
    if (!s) throw new HttpError(409, 'no_session');
    if (b.counter !== s.used + 1 || s.used >= s.max_uses) throw new HttpError(409, 'bad_counter', { nextCounter: s.used + 1 });
    if (!(await verifyEd25519(bytes(b.sessionPublicKey), bytes(b.signature), sessionMessage(b.counter, ckdPayload(b.pk1, b.pk2))))) {
      throw new HttpError(401, 'invalid_signature');
    }
    s.used += 1;
    const result = mpcAnswer(b.pk1, s.path);
    const nearTx = this.chain.newTxHash();
    this.chain.txs.set(nearTx, result);
    return this.api.done(ctx, 200, { result, nearTx });
  }

  /** revoke_session (D137's recovery): the session's next counter, signed over "revoke". */
  private async revoke(ctx: ApiCtx, b: Body): Promise<Response> {
    if (!isBytes(b.sessionPublicKey, 32) || !isInt(b.counter) || !isBytes(b.signature, 64)) throw new HttpError(400, 'bad_request');
    const s = this.chain.session(bytes(b.sessionPublicKey));
    if (!s) throw new HttpError(409, 'no_session');
    if (b.counter !== s.used + 1) throw new HttpError(409, 'bad_counter', { nextCounter: s.used + 1 });
    if (!(await verifyEd25519(bytes(b.sessionPublicKey), bytes(b.signature), sessionMessage(b.counter, revokePayload())))) throw new HttpError(401, 'invalid_signature');
    this.chain.sessions.delete(toHex(bytes(b.sessionPublicKey)));
    return this.api.done(ctx, 200, { result: null, nearTx: this.chain.newTxHash() });
  }

  /**
   * link_identity, cancel_link, unlink_identity on the mocked chain (the tokens' signatures and nonces are the vault's
   * to check here, and apps/api's precheck's in its own tests): the epoch must be the account's.
   */
  private async links(ctx: ApiCtx, app: ApiApp, endpoint: string, b: Body, env: ApiEnv): Promise<Response> {
    if (!isInt(b.epoch) || !isBytes(b.salt)) throw new HttpError(400, 'bad_request');
    if (endpoint === '/v1/link/retire/cancel') return this.retireCancel(ctx, app, b);
    if (endpoint === '/v1/link') {
      const a = typeof b.accountJwt === 'string' && b.accountJwt.startsWith(PASSKEY_PROOF_PREFIX) ? await this.passkeyAccount(app, b) : tokenIdentity(b.accountJwt);
      const n = tokenIdentity(b.newJwt);
      if (!a || !n) throw new HttpError(400, 'bad_request');
      if (a.provider === 'passkey') {
        // As apps/api's precheck (D1065): while the passkey's removal waits, nothing is added.
        const r = this.chain.removalView(identityKeyHex(app.scope_id, a.provider, a.sub));
        if (r && r.in_force !== true) throw new HttpError(409, 'removal_waiting');
        if (r) throw new HttpError(409, 'sign_in_removed');
      }
      // As apps/api's precheck: a sign-in that is in an account, or has a wallet of its own, can't be added.
      const newIk = identityKeyHex(app.scope_id, n.provider, n.sub);
      if (this.chain.opened.has(newIk)) throw new HttpError(422, 'link_refused', { reason: 'has_wallet' });
      if (this.chain.accountOf(newIk)) throw new HttpError(422, 'link_refused', { reason: 'already_linked' });
      // The Worker's own check of the address being added (apps/api links.ts), where the app's test turned it on.
      const attempt = await this.addedSignInCheck(env, ctx, app, b, a, n);
      if (attempt instanceof Response) return attempt;
      this.chain.relayed.push({ method: 'link_identity', tokens: [relayedToken(a), relayedToken(n)] });
      const root = this.chain.pathIdentity(app.scope_id, a);
      if (root === 'pending') throw new HttpError(409, 'link_pending');
      const account = this.chain.accountOf(identityKeyHex(app.scope_id, root.provider, root.sub));
      if ((account?.account.epoch ?? 0) !== b.epoch) throw new HttpError(422, 'contract_rejected', { reason: 'wrong_epoch' });
      const effectiveAtMs = Date.now() + CHANGE_DELAY_MS;
      this.chain.link(app.scope_id, root, n, { active: false, effectiveAtMs, auto: false });
      attempt?.sent(Promise.resolve({ ok: true }), (r) => r.ok);
      return this.api.done(ctx, 200, { result: { effectiveAtMs }, nearTx: this.chain.newTxHash() });
    }
    const t = tokenIdentity(b.jwt);
    if (typeof b.memberKey !== 'string' || !t) throw new HttpError(400, 'bad_request');
    this.chain.relayed.push({ method: endpoint === '/v1/link/unlink' ? 'unlink_identity' : 'cancel_link', tokens: [relayedToken(t)] });
    const found = this.chain.accountOf(b.memberKey);
    if (!found || found.account.epoch !== b.epoch) throw new HttpError(422, 'contract_rejected', { reason: 'wrong_epoch' });
    // cancel_link drops only a pending member; past its time it is active, and only unlink_identity removes it (as
    // apps/api's precheck and links.rs refuse: no_such_member).
    const member = found.account.members.find((m) => m.key === b.memberKey);
    if (endpoint === '/v1/link/cancel' && member && this.chain.isActive(member)) throw new HttpError(422, 'link_refused', { reason: 'no_such_member' });
    // unlink_identity drops only an active member (a pending one is cancelled instead).
    if (endpoint === '/v1/link/unlink' && member && !this.chain.isActive(member)) throw new HttpError(422, 'link_refused', { reason: 'no_such_member' });
    if (!this.chain.unlink(b.memberKey, endpoint === '/v1/link/unlink')) throw new HttpError(422, 'contract_rejected', { reason: 'no_such_member' });
    return this.api.done(ctx, 200, { result: null, nearTx: this.chain.newTxHash() });
  }

  /**
   * D1088: a passkey sign-in's proof in `create_session_and_derive`, judged as the contract judges it: the core verifier
   * against the mocked chain's record (an ordinary proof) or the key the proof carries (a registering one, whose record
   * is then written, as `register_passkey` does), this env's passkey domain pair, the scope's passkey audience and this
   * session's nonce. Its identity (`sub` = the key id), or 401 `token_invalid`.
   */
  private async passkeySignIn(app: ApiApp, text: string, nonce: Uint8Array): Promise<{ provider: 'passkey'; sub: string; nonce: unknown; claims: string[] }> {
    const record = (cred: Uint8Array, keyId: Uint8Array) => {
      const r = this.chain.passkeyRecords.get(`${toHex(cred)}|${toHex(keyId)}`);
      return r ? { alg: r.alg as typeof PASSKEY_ALG_ES256, key: fromHex(r.key) } : null;
    };
    const origins = E2E_ENV.passkey ? [{ rpId: E2E_ENV.passkey.rpId, origin: new URL(E2E_ENV.authOrigin).origin }] : [];
    const verified = await verifyPasskeyProofFor(text, { nowMs: Date.now(), origins, record }, { aud: passkeyAud(app.scope_id), nonce });
    if (!verified.ok) throw new HttpError(401, 'token_invalid');
    const p = verified.proof;
    if (p.form === 'registering') this.chain.passkeyRecords.set(`${toHex(p.cred)}|${p.sub}`, { alg: p.alg, key: toHex(p.key) });
    return { provider: 'passkey', sub: p.sub, nonce: null, claims: [] };
  }

  /**
   * A passkey wallet's own proof in `link_identity` (`hana.linkAccount()` on a passkey wallet), judged as the contract
   * judges it: an ordinary proof by the core verifier against the mocked chain's record, this env's passkey domain
   * pair, the scope's passkey audience, and the `link_account` nonce of that passkey, the new sign-in (the body's
   * `newJwt`), the body's epoch and salt. Its identity, or 401 `token_invalid`.
   */
  private async passkeyAccount(app: ApiApp, b: Body): Promise<{ provider: 'passkey'; sub: string; nonce: unknown; claims: string[] }> {
    const n = tokenIdentity(b.newJwt);
    const decoded = decodePasskeyProof(b.accountJwt as string);
    if (!n || !decoded.ok || decoded.proof.form !== 'ordinary') throw new HttpError(401, 'token_invalid');
    const rootIk = identityKeyHex(app.scope_id, 'passkey', toHex(decoded.proof.keyId));
    const nonce = base64UrlDecode(linkAccountNonce(E2E_ENV.signer, app.scope_id, fromHex(rootIk), fromHex(identityKeyHex(app.scope_id, n.provider, n.sub)), b.epoch as number, bytes(b.salt as number[])));
    const record = (cred: Uint8Array, keyId: Uint8Array) => {
      const r = this.chain.passkeyRecords.get(`${toHex(cred)}|${toHex(keyId)}`);
      return r ? { alg: r.alg as typeof PASSKEY_ALG_ES256, key: fromHex(r.key) } : null;
    };
    const origins = E2E_ENV.passkey ? [{ rpId: E2E_ENV.passkey.rpId, origin: new URL(E2E_ENV.authOrigin).origin }] : [];
    const verified = await verifyPasskeyProofFor(b.accountJwt as string, { nowMs: Date.now(), origins, record }, { aud: passkeyAud(app.scope_id), nonce });
    if (!verified.ok || verified.proof.form !== 'ordinary') throw new HttpError(401, 'token_invalid');
    return { provider: 'passkey', sub: verified.proof.sub, nonce: null, claims: [] };
  }

  /**
   * `cancel_retire_root` by a backup's token (passkey piece 6-5b), as apps/api's retire.ts and retire.rs check it,
   * with the codes that route answers: the token's own identity is an active member of an account made with a
   * passkey; its `nonce` claim is the `link_change` nonce of `cancel-retire-root` for that root, that member, the
   * body's epoch and salt (so a token made for anything else changes nothing here); the epoch is the account's; a
   * removal waits. (The token's signature is the vault's to check, and apps/api's in its own tests.) The Worker's own
   * route is off on this stack's chain (it lists no `retire_delay_ms`), which is why this one is mocked.
   */
  private retireCancel(ctx: ApiCtx, app: ApiApp, b: Body): Response {
    const t = tokenIdentity(b.jwt);
    if (!t) throw new HttpError(400, 'bad_request');
    const memberKey = identityKeyHex(app.scope_id, t.provider, t.sub);
    const found = this.chain.accountOf(memberKey);
    const member = found?.account.members.find((m) => m.key === memberKey);
    if (!found || !member) throw new HttpError(422, 'link_refused', { reason: 'not_in_account' });
    const expected = linkChangeNonce(E2E_ENV.signer, app.scope_id, 'cancel-retire-root', fromHex(found.rootKey), fromHex(memberKey), b.epoch as number, bytes(b.salt as number[]));
    if (t.nonce !== expected) throw new HttpError(422, 'link_refused', { reason: 'link_mismatch' });
    if (found.account.root.provider !== 'passkey') throw new HttpError(422, 'link_refused', { reason: 'not_a_passkey' });
    if (!this.chain.isActive(member)) throw new HttpError(409, 'link_pending');
    this.chain.relayed.push({ method: 'cancel_retire_root', tokens: [relayedToken(t)] });
    const made = this.chain.cancelRemoval(found.rootKey, b.epoch as number);
    if (made === 'wrong_epoch') throw new HttpError(422, 'link_refused', { reason: 'stale_epoch' });
    if (made === 'no_removal') throw new HttpError(422, 'link_refused', { reason: 'no_removal' });
    if (made === 'in_force') throw new HttpError(409, 'sign_in_removed');
    return this.api.done(ctx, 200, { result: null, nearTx: this.chain.newTxHash() });
  }

  /**
   * What reached the mocked chain: the relayed transactions that carried a token (with `sub`: of that `sub` only) and
   * the live sessions whose path names `sub`. Identities and claim names only, never a token.
   */
  chainView(sub: string | null): { relayed: RelayedTx[]; sessions: number } {
    const relayed = sub === null ? this.chain.relayed : this.chain.relayed.filter((t) => t.tokens.some((x) => x.sub === sub));
    const sessions = sub === null ? this.chain.sessions.size : [...this.chain.sessions.values()].filter((s) => s.path.split('#')[2] === sub).length;
    return { relayed, sessions };
  }

  /** The wallet directory's users that list `address`, with their wallets and identities (tests only). */
  walletUsers(address: string): {
    userId: string;
    supportCode: string;
    internalId: string;
    scopeId: string;
    wallets: { chain: string; address: string }[];
    identities: { provider: string; sub: string | null; role: string; status: string }[];
    /** D919: the apps of a shared scope the user signed in on, with that app's User ID and Support code (`end_user_apps`). */
    apps: { appId: string; appSub: string; supportCode: string }[];
  }[] {
    const users = this.d1.db.prepare('SELECT u.user_id, u.token_sub, u.support_code, u.scope_id FROM end_users u WHERE u.user_id IN (SELECT user_id FROM end_user_wallets WHERE address = ?) ORDER BY u.user_id').all(address);
    return users.map((u) => ({
      userId: String(u.token_sub),
      supportCode: String(u.support_code),
      internalId: String(u.user_id),
      scopeId: String(u.scope_id),
      wallets: this.d1.db
        .prepare("SELECT chain, address FROM end_user_wallets WHERE user_id = ? ORDER BY CASE chain WHEN 'stellar' THEN 0 WHEN 'evm' THEN 1 ELSE 2 END, address")
        .all(String(u.user_id))
        .map((w) => ({ chain: String(w.chain), address: String(w.address) })),
      identities: this.d1.db
        .prepare('SELECT provider, sub, role, status FROM end_user_identities WHERE user_id = ? ORDER BY role DESC, provider')
        .all(String(u.user_id))
        .map((i) => ({ provider: String(i.provider), sub: i.sub === null ? null : String(i.sub), role: String(i.role), status: String(i.status) })),
      apps: this.d1.db
        .prepare('SELECT app_id, app_sub, support_code FROM end_user_apps WHERE user_id = ? ORDER BY app_id')
        .all(String(u.user_id))
        .map((a) => ({ appId: String(a.app_id), appSub: String(a.app_sub), supportCode: String(a.support_code) })),
    }));
  }

  // ---- control ----

  private async controlEndpoint(req: Request, url: URL): Promise<Response> {
    // Pages can't reach these: no CORS, and a browser request always carries an Origin on POST.
    if (req.headers.get('origin') !== null) return json(403, { error: 'forbidden' });
    const p = url.pathname;
    if (p === '/__e2e/health') return json(200, { ok: true, fingerprint: this.fingerprint, clockOffsetMs: runClockOffsetMs() });
    if (p === '/__e2e/google-key' && req.method === 'GET' && this.googleKey) return json(200, await this.googleKey());
    if (p === '/__e2e/chain' && req.method === 'GET') return json(200, this.chainView(url.searchParams.get('sub')));
    if (p === '/__e2e/evm-sponsor') return this.sponsorControl(req, url);
    if (p === '/__e2e/wallets' && req.method === 'GET') return json(200, this.walletUsers(url.searchParams.get('address') ?? ''));
    if (p === '/__e2e/apps' && req.method === 'POST') {
      const spec = (await req.json()) as AppSpec;
      const app = this.createApp(spec);
      if (spec.oneWallet === 'older') await this.olderGoogleWallet(spec.scopeId as string);
      return json(201, app);
    }
    if (p === '/__e2e/add-google' && req.method === 'POST') {
      this.addGoogle(((await req.json()) as { pk: string }).pk);
      return json(200, { ok: true });
    }
    if (p === '/__e2e/instant-signin' && req.method === 'POST') {
      // Counted (switch-holders.ts): the suite's instant sign-in tests run in parallel, each turning the env's switch on
      // and then off in its `finally`; global-setup resets it, so an `on` left by a killed run doesn't outlive it.
      const next = switchHolders(this.instantSigninHolders, await req.json());
      if (next === null) return json(400, { error: 'bad_request' });
      this.instantSigninHolders = next;
      const on = next > 0;
      this.d1.db
        .prepare("INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES ('instant_signin', ?, ?, 'e2e') ON CONFLICT (name) DO UPDATE SET value = excluded.value, changed_at = excluded.changed_at")
        .run(this.instantSigninHolders > 0 ? 1 : 0, Date.now());
      // The wallet record's cached read of the switch (RECORD_SWITCH_TTL_MS) sees the change at once.
      this.api.clearInstantSigninCache();
      return json(200, { on });
    }
    if (p === '/__e2e/fingerprint-rows' && req.method === 'GET') return json(200, this.fingerprintRows(url.searchParams.get('address') ?? ''));
    if (p === '/__e2e/fingerprint-forge' && req.method === 'POST') {
      const b = (await req.json()) as { address?: unknown; chain?: unknown; onChain?: unknown };
      if (typeof b.address !== 'string' || typeof b.chain !== 'string' || !isFingerprintChain(b.chain)) return json(400, { error: 'bad_request' });
      try {
        return json(200, this.forgeFingerprint(b.address, b.chain, b.onChain === true));
      } catch (e) {
        return json(409, { error: String((e as Error).message) });
      }
    }
    if (p === '/__e2e/mainnet-demo' && req.method === 'POST') {
      // Staff's switch (`apps.mainnet_demo`) on or off for one app, written straight to D1: the admin portal's change
      // record (who, when, why) is bypassed; only the stack's tests can call this.
      const { appId, on } = (await req.json()) as { appId?: unknown; on?: unknown };
      if (typeof appId !== 'string' || typeof on !== 'boolean') return json(400, { error: 'bad_request' });
      return json(200, { changed: Number(this.d1.db.prepare('UPDATE apps SET mainnet_demo = ? WHERE id = ?').run(on ? 1 : 0, appId).changes) });
    }
    if (p === '/__e2e/user-events' && req.method === 'GET') return json(200, this.userEvents(url.searchParams.get('appId') ?? ''));
    if (p === '/__e2e/activity' && req.method === 'GET') return json(200, this.activityRows(url.searchParams.get('appId') ?? ''));
    if (p === '/__e2e/security-events' && req.method === 'GET') {
      const scopeId = url.searchParams.get('scopeId');
      return json(200, this.securityEvents(scopeId === null ? { appId: url.searchParams.get('appId') ?? '' } : { scopeId }));
    }
    if (p === '/__e2e/labels' && req.method === 'POST') {
      const { appId, text } = (await req.json()) as { appId?: unknown; text?: unknown };
      if (typeof appId !== 'string' || typeof text !== 'string') return json(400, { error: 'bad_request' });
      try {
        return json(201, this.seedLabel(appId, text));
      } catch (e) {
        return e instanceof HttpError ? json(e.status, { error: e.code }) : json(400, { error: 'bad_label' });
      }
    }
    if (p === '/__e2e/near-code' && req.method === 'POST') {
      const { account, codeHash, fallbackCodeHash } = (await req.json()) as { account?: unknown; codeHash?: unknown; fallbackCodeHash?: unknown };
      if (typeof account !== 'string' || !(codeHash === null || typeof codeHash === 'string') || !(fallbackCodeHash === undefined || typeof fallbackCodeHash === 'string')) return json(400, { error: 'bad_request' });
      if (codeHash === null) this.chain.contractCode.delete(account);
      else this.chain.contractCode.set(account, { primary: codeHash, fallback: fallbackCodeHash ?? codeHash });
      return json(200, {});
    }
    if (p === '/__e2e/near-final-lag' && req.method === 'POST') {
      const { account, primaryMs, fallbackMs } = (await req.json()) as { account?: unknown; primaryMs?: unknown; fallbackMs?: unknown };
      const ms = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 60_000;
      if (typeof account !== 'string' || !ms(primaryMs) || !ms(fallbackMs)) return json(400, { error: 'bad_request' });
      this.chain.finalLag.set(account, { primaryMs, fallbackMs });
      return json(200, {});
    }
    if (p === '/__e2e/app-reads' && req.method === 'GET') return json(200, { reads: this.appReads.get(url.searchParams.get('pk') ?? '') ?? [] });
    if (p === '/__e2e/labels/remove' && req.method === 'POST') {
      const { labelId } = (await req.json()) as { labelId?: unknown };
      if (typeof labelId !== 'string') return json(400, { error: 'bad_request' });
      return json(200, { removed: this.removeLabel(labelId) });
    }
    if (p === '/__e2e/links/expire' && req.method === 'POST') {
      const { rootSub } = (await req.json()) as { rootSub?: unknown };
      if (typeof rootSub !== 'string') return json(400, { error: 'bad_request' });
      return json(200, { moved: this.chain.expirePending(rootSub) });
    }
    if (p === '/__e2e/passkeys/record' && req.method === 'POST') {
      // A passkey's record as `register_passkey` leaves it: the hash of its credential id and its key id (hex).
      const { cred, keyId, alg, key } = (await req.json()) as { cred?: unknown; keyId?: unknown; alg?: unknown; key?: unknown };
      const hex64 = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/u.test(v);
      if (!hex64(cred) || !hex64(keyId) || alg !== PASSKEY_ALG_ES256 || typeof key !== 'string' || !/^[0-9a-f]{66}$/u.test(key)) return json(400, { error: 'bad_request' });
      this.chain.passkeyRecords.set(`${cred}|${keyId}`, { alg, key });
      return json(200, { ok: true });
    }
    if (p === '/__e2e/links/passkey-wallet' && req.method === 'POST') {
      const { scopeId, passkeySub, member, pendingMs } = (await req.json()) as { scopeId?: unknown; passkeySub?: unknown; member?: { provider?: unknown; sub?: unknown }; pendingMs?: unknown };
      if (typeof scopeId !== 'string' || typeof passkeySub !== 'string' || !/^[0-9a-f]{64}$/u.test(passkeySub)) return json(400, { error: 'bad_request' });
      if (pendingMs !== undefined && !(Number.isSafeInteger(pendingMs) && (pendingMs as number) > 0)) return json(400, { error: 'bad_request' });
      if (!member || (member.provider !== 'google' && member.provider !== 'email') || typeof member.sub !== 'string' || member.sub === '') return json(400, { error: 'bad_request' });
      const root = { provider: 'passkey', sub: passkeySub };
      this.chain.opened.add(identityKeyHex(scopeId, root.provider, root.sub));
      const waiting = typeof pendingMs === 'number';
      this.chain.link(scopeId, root, { provider: member.provider, sub: member.sub }, { active: !waiting, effectiveAtMs: waiting ? Date.now() + pendingMs : Date.now() - 3_600_000, auto: false });
      return json(200, { path: `${scopeId}#passkey#${passkeySub}#0` });
    }
    if (p === '/__e2e/links/passkey-removal' && req.method === 'POST') {
      const { scopeId, passkeySub, by, inMs, waitMs, staleFallback } = (await req.json()) as { scopeId?: unknown; passkeySub?: unknown; by?: { provider?: unknown; sub?: unknown } | null; inMs?: unknown; waitMs?: unknown; staleFallback?: unknown };
      if (typeof scopeId !== 'string' || typeof passkeySub !== 'string' || !/^[0-9a-f]{64}$/u.test(passkeySub)) return json(400, { error: 'bad_request' });
      const rootKey = identityKeyHex(scopeId, 'passkey', passkeySub);
      const account = this.chain.accounts.get(rootKey);
      if (!account) return json(404, { error: 'not_found' });
      if (by !== undefined) {
        if (by === null) this.chain.removals.delete(rootKey);
        else {
          if (typeof by.provider !== 'string' || typeof by.sub !== 'string' || !Number.isSafeInteger(inMs)) return json(400, { error: 'bad_request' });
          const wait = Number.isSafeInteger(waitMs) ? (waitMs as number) : 7 * 86_400_000;
          const at = Date.now() + (inMs as number);
          // A new request moves the epoch, as `retire_root` does; moving a waiting one's time (tests only) moves nothing.
          if (!this.chain.removals.has(rootKey)) account.epoch += 1;
          this.chain.removals.set(rootKey, { requested_by: identityKeyHex(scopeId, by.provider, by.sub), requested_at_ms: at - wait, effective_at_ms: at });
        }
      }
      if (staleFallback === true) this.chain.staleRemovals.set(rootKey, null);
      const r = this.chain.removals.get(rootKey);
      return json(200, { waiting: r !== undefined && r.effective_at_ms > Date.now(), effectiveAtMs: r?.effective_at_ms ?? null, epoch: account.epoch });
    }
    if (p === '/__e2e/links/age' && req.method === 'POST') {
      const { rootSub, ageMs } = (await req.json()) as { rootSub?: unknown; ageMs?: unknown };
      if (typeof rootSub !== 'string' || !Number.isSafeInteger(ageMs) || (ageMs as number) < 0) return json(400, { error: 'bad_request' });
      return json(200, { moved: this.chain.ageMembers(rootSub, ageMs as number) });
    }
    const m = /^\/__e2e\/apps\/(pk_(?:test|live)_[1-9A-HJ-NP-Za-km-z]+)\/(revoke|shares|age-approved)$/u.exec(p);
    if (m?.[2] === 'revoke' && req.method === 'POST') return json(200, { revoked: this.revokeApp(m[1] as string) });
    if (m?.[2] === 'shares' && req.method === 'GET') return json(200, this.shares(m[1] as string));
    if (m?.[2] === 'age-approved' && req.method === 'POST') {
      const { ageMs } = (await req.json()) as { ageMs?: unknown };
      if (!Number.isSafeInteger(ageMs) || (ageMs as number) < 0) return json(400, { error: 'bad_request' });
      return json(200, { moved: this.ageLastApproved(m[1] as string, ageMs as number) });
    }
    return json(404, { error: 'not_found' });
  }
}
