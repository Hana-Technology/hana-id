// Test harness for the vault: a fake Hana API (app config, /v1/login, /v1/derive, /v1/sessions, the login relay and
// the vault share endpoints), a fake NEAR RPC over the same in-memory chain, a simulated MPC (real BLS, so the vault's
// pairing check runs), a fake Google (real RS256), fake windows and popups, a real MessageChannel port, fake-indexeddb
// storage, a lock manager and BroadcastChannel bus shared by the "tabs" of one browser, and timers whose long delays
// (approval and login timeouts) run only when a test advances the clock.
import { bls12_381 as bls } from '@noble/curves/bls12-381';
import { base58 } from '@scure/base';
import { IDBFactory } from 'fake-indexeddb';
import { expect } from 'vitest';
import {
  CKD_DST,
  type PortEventName,
  approvalDigest,
  base64Decode,
  base64Encode,
  base64UrlDecode,
  base64UrlEncode,
  bytesEqual,
  ckdAppId,
  consentDigest,
  encryptRelayPayload,
  followSlot,
  type RelayPayload,
  fromHex,
  fromUtf8,
  identityKeyHex,
  identityMessage,
  identityTokenPayload,
  linkChangeNonce,
  relayIdFor,
  toHex,
  utf8,
  vaultMessage,
  vaultPayload,
  verifyEd25519,
  verifyWalletProof,
  walletProofsHash,
} from '@hana-id/core';
import { AUTO_APPROVE_PERSON_MS, consentRegisterPayload, consentRevokePayload } from '@hana-id/core/home';
import { type PasskeyOrigin, decodePasskeyProof, isPasskeyProofText, passkeyAud, passkeyCkdPayload, passkeySessionNonce, verifyPasskeyProofFor } from '@hana-id/core/passkey';
import { identityKey as linkIdentityKey, linkAccountNonce, sessionMessage as signedSessionMessage, signupBackupNonceFor, verifyEd25519 as verifySessionEd25519 } from '@hana-id/core';
import type { HanaEnv } from '../../src/hana-env.ts';
import { type GrpcProvider, grpcFake } from './sui-grpc-fake.ts';
import SODAX_SOLANA_GATE_RUNS from '../../../core/test/fixtures/sodax-solana-gate-runs.json' with { type: 'json' };

/**
 * M6g: the Sodax upgrade check's recorded answer (core's fixture: a real `getMultipleAccounts` of the pinned accounts,
 * read only), which the fake Solana mainnet providers give by default: Sodax's programs and config as pinned.
 */
export const SODAX_SOLANA_UPGRADE_RESULT: unknown = (JSON.parse(SODAX_SOLANA_GATE_RUNS.upgradeCheck[0]!.answer) as { result: unknown }).result;
/** The recorded upgrade answer's context slot (mainnet, 2026-12-18): the fake Solana providers' slots sit around it. */
export const SOLANA_ANSWER_SLOT = (SODAX_SOLANA_UPGRADE_RESULT as { context: { slot: number } }).context.slot;
import type { VaultConfig } from '../../src/vault/config.ts';
import type { LauncherCard, LauncherView } from '../../src/vault/launcher.ts';
import { type RecordStore, openRecordStore } from '../../src/vault/record.ts';
import { type Channel, type Locks, type Timers, type WindowMessageEvent, type WindowRef, localLocks } from '../../src/vault/runtime.ts';
import { type NavigationMarks, Vault, type VaultOptions } from '../../src/vault/vault.ts';

// ---- constants ----

export const PARTNER = 'https://partner.test';
export const SCOPE = 's1';
export const APP_ID = 'app_1';
export const CLIENT_ID = 'shared.apps.googleusercontent.com';
export const SUB = '110248495921238986420';
export const PK = 'pk_test_1111111111111111111111';
const G1 = bls.G1.ProjectivePoint;
const G2 = bls.G2.ProjectivePoint;
const MSK = 0x1234567890abcdefn;
/** The network's public key (msk·G2), computed once: a G2 multiplication is the costliest step of a fake CKD answer. */
const NETWORK_PK = G2.BASE.multiply(MSK).toRawBytes(true);
export const NETWORK_KEY = `bls12381g2:${base58.encode(NETWORK_PK)}`;

export const ENV: HanaEnv = Object.freeze({
  name: 'sandbox-test',
  network: 'testnet',
  apiUrl: 'https://api.test',
  vaultOrigin: 'https://vault.test',
  authOrigin: 'https://auth.test',
  signer: 'hana-signer.testnet',
  relayer: 'hana-relayer.testnet',
  rpc: 'https://rpc.test',
  ckdNetworkKey: NETWORK_KEY,
  devEnv: true,
});

/** A second RPC endpoint, for envs whose manifest sets rpcFallback (tests pass `{...ENV, rpcFallback: RPC_FALLBACK}`). */
export const RPC_FALLBACK = 'https://rpc-fallback.test';

/** Solana devnet providers of the fake (tests pass `{...ENV, solana: {network: 'devnet', rpc: SOLANA_RPC, ...}}`). */
export const SOLANA_RPC = 'https://solana-rpc.test';
export const SOLANA_RPC_FALLBACK = 'https://solana-rpc-fallback.test';
/**
 * M2d: Solana mainnet's two providers of the fake (`{...ENV, solana: {...}, solanaMainnet: {rpc: SOLANA_MAINNET_RPC,
 * rpcFallback: SOLANA_MAINNET_RPC_FALLBACK}}`): they answer mainnet's genesis hash by default, and log into `solanaCalls`.
 */
export const SOLANA_MAINNET_RPC = 'https://solana-mainnet-a.test';
export const SOLANA_MAINNET_RPC_FALLBACK = 'https://solana-mainnet-b.test';

/** Sui testnet GraphQL providers of the fake (tests pass `{...ENV, sui: {network: 'testnet', graphql: SUI_GRAPHQL, ...}}`). */
export const SUI_GRAPHQL = 'https://sui-graphql.test/graphql';
export const SUI_GRAPHQL_FALLBACK = 'https://sui-graphql-fallback.test/graphql';
/**
 * M2e: Sui mainnet's two gRPC-web providers of the fake (`{...ENV, sui: {...}, suiMainnet: {grpc: SUI_MAINNET_GRPC,
 * grpcFallback: SUI_MAINNET_GRPC_FALLBACK}}`). No mainnet request reaches them in M2; M2g's test-send check asks
 * them about each testnet request in a demo build. Every call is logged into `suiMainnetCalls`; each answers as
 * `suiMainnet` scripts it (by default: on mainnet, holding no coin), and one in `suiMainnetDown` fails as a network
 * failure.
 */
export const SUI_MAINNET_GRPC = 'https://sui-mainnet-a.test';
export const SUI_MAINNET_GRPC_FALLBACK = 'https://sui-mainnet-b.test';
/** Sui testnet's chain identifier (its genesis checkpoint's digest), as the fake answers it by default. */
const SUI_TESTNET_ID = '69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD';

export const HOUR = 3_600_000;
export const START_MS = 1_800_000_000_000;

export function makeConfig(over: Partial<Omit<VaultConfig, 'settings'>> & { settings?: Partial<VaultConfig['settings']> } = {}): VaultConfig {
  const { settings, ...rest } = over;
  return {
    v: 1,
    appId: APP_ID,
    appName: 'Partner',
    scopeId: SCOPE,
    origins: [PARTNER],
    publishableKey: PK,
    serverTimeMs: START_MS,
    ...rest,
    settings: { persistence: 'session', sessionTtlMs: 12 * HOUR, idleTtlMs: 2 * HOUR, rawSign: 'off', autoApprovePolicy: null, ...settings },
  };
}

/** FakeBackend.abortedRelayReads: how many reads with an aborted signal it takes before it breaks such a loop. */
export const ABORTED_READS_CAP = 100;

// ---- timers ----

/** Delays up to this run on the next real tick (polls, backoffs); longer ones only when the test advances the clock. */
const WARP_MAX_MS = 5_000;

export class TestTimers implements Timers {
  /** The device clock (Date.now). Assigning it moves only this clock: a device clock set forward or back. */
  now = START_MS;
  /**
   * A monotonic clock (performance.now) for tabs opened with `fakePerf`; `advance` moves it with `now`. Assigning it
   * moves only it; leaving it while `now` moves is a device that slept (a monotonic timer that stopped).
   */
  perf = 1_000;
  /** Time that really passed (every `advance`): the fake API's clock follows it, never a device clock that was set. */
  elapsed = 0;
  private seq = 0;
  private readonly manual = new Map<number, { at: number; fn: () => void }>();
  private readonly real = new Map<number, ReturnType<typeof setTimeout>>();

  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.seq;
    if (ms <= WARP_MAX_MS) {
      this.real.set(
        id,
        setTimeout(() => {
          this.real.delete(id);
          fn();
        }, 1),
      );
    } else this.manual.set(id, { at: this.now + ms, fn });
    return id;
  }

  clearTimeout(handle: unknown): void {
    const id = handle as number;
    this.manual.delete(id);
    const r = this.real.get(id);
    if (r !== undefined) clearTimeout(r);
    this.real.delete(id);
  }

  /** Moves the clock and fires every long timer now due, in order. */
  advance(ms: number): void {
    this.now += ms;
    this.perf += ms;
    this.elapsed += ms;
    for (;;) {
      const due = [...this.manual.entries()].filter(([, t]) => t.at <= this.now).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) return;
      this.manual.delete(due[0]);
      due[1].fn();
    }
  }

  /** When each long timer still pending is due (a test checks one was armed, or cleared). */
  dueAt(): number[] {
    return [...this.manual.values()].map((t) => t.at).sort((x, y) => x - y);
  }

  dispose(): void {
    for (const r of this.real.values()) clearTimeout(r);
    this.real.clear();
    this.manual.clear();
  }
}

// ---- Google ----

export interface Google {
  kid: string;
  jwk: { kid: string; n: string; e: string; kty: 'RSA'; alg: 'RS256' };
  token(claims: Record<string, unknown>): Promise<string>;
}

let googleKeys: Promise<CryptoKeyPair> | null = null;

export async function google(): Promise<Google> {
  googleKeys ??= crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const keys = await googleKeys;
  const jwk = (await crypto.subtle.exportKey('jwk', keys.publicKey)) as JsonWebKey;
  const kid = 'kid-1';
  return {
    kid,
    jwk: { kid, n: jwk.n!, e: jwk.e!, kty: 'RSA', alg: 'RS256' },
    async token(claims) {
      const enc = (o: unknown) => base64UrlEncode(utf8(JSON.stringify(o)));
      const input = `${enc({ alg: 'RS256', kid, typ: 'JWT' })}.${enc(claims)}`;
      const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, utf8(input)));
      return `${input}.${base64UrlEncode(sig)}`;
    },
  };
}

// ---- MPC ----

const g1 = (p: InstanceType<typeof G1>): string => `bls12381g1:${base58.encode(p.toRawBytes(true))}`;

/**
 * msk·H(pk ‖ app_id) for each app_id: a pure function of the signer and the path, kept so that a test's sign-ins don't
 * redo the hash to the curve and its multiplication each time (CPU a loaded machine runs ten times slower).
 */
const mskH = new Map<string, InstanceType<typeof G1>>();

/** (Y, C) = (y·G1, msk·H(pk ‖ app_id) + y·A), as the MPC answers a CKD request. */
export function mpcAnswer(pk1: string, path: string, signer = ENV.signer): { big_y: string; big_c: string } {
  const appId = ckdAppId(signer, path);
  const k = Buffer.from(appId).toString('hex');
  let sh = mskH.get(k);
  if (!sh) {
    sh = G1.fromAffine(bls.G1.hashToCurve(Uint8Array.from([...NETWORK_PK, ...appId]), { DST: CKD_DST }).toAffine()).multiply(MSK);
    mskH.set(k, sh);
  }
  const y = bls.G1.normPrivateKeyToScalar(bls.utils.randomPrivateKey());
  const a1 = G1.fromHex(base58.decode(pk1.slice('bls12381g1:'.length)));
  return { big_y: g1(G1.BASE.multiply(y)), big_c: g1(sh.add(a1.multiply(y))) };
}

// ---- fake chain + API + RPC ----

export interface ChainSession {
  path: string;
  scope_id: string;
  expires_at_ms: number;
  max_uses: number;
  used: number;
}

interface FakeShare {
  shareId: Uint8Array;
  ks: Uint8Array;
  sessionPk: Uint8Array;
  appId: string;
  counter: number;
  revoked: boolean;
  createdAt: number;
  /** min(session end, now + TTL), as the API sets it: a consent may not end after it (D513). */
  absExpiresAtMs: number;
  /** `vault_shares.idle_until`: set at creation, slid by a page load's unlock or a touch (never a wake), never past the share's end. */
  idleUntilMs: number;
  /** `vault_shares.last_opened_at` (D971): the sign-in, then each page load's unlock. A wake doesn't write it. */
  lastOpenedAtMs: number;
  /** `vault_shares.last_approved_at` (D971): the sign-in, a touch, an Allow's register. What the person check reads. */
  lastApprovedAtMs: number;
  /** How many of its unlocks said `wake: true`. */
  wakes: number;
}

/** A row of the fake API's `vault_consents`. */
export interface FakeConsent {
  shareId: Uint8Array | null;
  sessionPk: Uint8Array;
  expiresAtMs: number;
  revoked: boolean;
}

export interface ApiCall {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
  /** The request's keepalive flag and abort signal, when it set them. */
  keepalive?: boolean;
  signal?: AbortSignal;
}

type Handler = (call: ApiCall) => Response | Promise<Response | undefined> | undefined;

/** The relay slot a call names on the fixed route (D984): its x-hana-relay-id, when well formed; else null. */
export function relaySlotOf(call: Pick<ApiCall, 'path' | 'headers'>): string | null {
  const id = call.headers['x-hana-relay-id'];
  return call.path === '/v1/login-relay' && id !== undefined && /^[A-Za-z0-9_-]{43}$/u.test(id) ? id : null;
}

/** Whether a call is a relay read (GET) or write (POST) of slot `id`. */
export const isRelayCall = (call: Pick<ApiCall, 'path' | 'headers' | 'method'>, id: string, method: 'GET' | 'POST'): boolean => call.method === method && relaySlotOf(call) === id;

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
export const apiError = (status: number, code: string, extra: Record<string, unknown> = {}): Response => json(status, { error: code, code, requestId: 'rq', ...extra });

/** The response headers every cross-origin page may read (Fetch's CORS-safelisted response-header names). */
const CORS_SAFELISTED = new Set(['cache-control', 'content-language', 'content-length', 'content-type', 'expires', 'last-modified', 'pragma']);

/**
 * A cross-origin response as the page's fetch sees it: a header that isn't safelisted is hidden unless the response
 * names it in `access-control-expose-headers` (as a browser does), so a test catches a server that forgets to expose one.
 */
export function corsView(res: Response): Response {
  const exposed = new Set((res.headers.get('access-control-expose-headers') ?? '').split(',').map((h) => h.trim().toLowerCase()));
  const headers = new Headers();
  res.headers.forEach((v, k) => {
    if (CORS_SAFELISTED.has(k) || exposed.has(k)) headers.set(k, v);
  });
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export class FakeBackend {
  readonly sessions = new Map<string, ChainSession>();
  readonly shares = new Map<string, FakeShare>();
  readonly txs = new Map<string, unknown>();
  /** NEAR block hashes (base58) the fake RPC knows (`block`); any other is UNKNOWN_BLOCK. */
  readonly nearBlocks = new Set<string>();
  /**
   * The fake Solana providers: blockhashes (base58) each one calls valid (`isBlockhashValid`), keyed by origin, its
   * genesis hash (devnet's unless a test sets another), the providers that fail, and every call made.
   */
  readonly solanaBlockhashes = new Map<string, Set<string>>();
  readonly solanaGenesis = new Map<string, string>();
  readonly solanaDown = new Set<string>();
  /** M2g: the finalized block time (unix seconds) each Solana provider answers; default the API's clock less 13 s. */
  readonly solanaBlockTime = new Map<string, number>();
  readonly solanaCalls: { endpoint: string; method: string; params: unknown[]; init: RequestInit | undefined }[] = [];
  /**
   * M6g: what each Solana provider answers to the Sodax upgrade check (`getMultipleAccounts`), keyed by origin: a
   * `result` in place of the recorded one (SODAX_SOLANA_UPGRADE_RESULT), or `error` for a JSON-RPC error answer, or
   * a function of how many times it was asked (1 first) giving either.
   */
  readonly solanaUpgrade = new Map<string, unknown>();
  /**
   * Each Solana provider's finalized slot (`getSlot`) and the context slot its `isBlockhashValid` answers at (a
   * function of how many times it was asked, 1 first). Defaults as on mainnet: the answers at the recorded upgrade
   * answer's slot (SOLANA_ANSWER_SLOT), finalized 3 slots behind. A call that names `minContextSlot` above the
   * answer's slot gets the node's JSON-RPC error (-32016), as a real node behind it does.
   */
  readonly solanaFinalized = new Map<string, number>();
  readonly solanaBlockhashSlot = new Map<string, number | ((n: number) => number)>();
  /**
   * The fake Sui providers: the objects each one knows (`${id}@${version}` → digest and owner), keyed by origin, its
   * genesis checkpoint's digest (testnet's unless a test sets another), the providers that fail, and every call made.
   */
  readonly suiObjects = new Map<string, Map<string, { digest: string; owner: string }>>();
  readonly suiChain = new Map<string, string>();
  readonly suiDown = new Set<string>();
  readonly suiCalls: { endpoint: string; query: string; variables: { keys: { address: string; version: number }[] } | undefined; init: RequestInit | undefined }[] = [];
  /** M2e: every call to a Sui mainnet gRPC-web provider of the fake (M2g: only the test-send check's). */
  readonly suiMainnetCalls: { url: string; init: RequestInit | undefined }[] = [];
  /** M2g: what each Sui mainnet provider of the fake answers (sui-grpc-fake.ts; a test may replace an entry). */
  readonly suiMainnet: Record<string, GrpcProvider> = { [SUI_MAINNET_GRPC]: {}, [SUI_MAINNET_GRPC_FALLBACK]: {} };
  readonly suiMainnetDown = new Set<string>();
  private readonly suiMainnetFake = grpcFake(this.suiMainnet).fetchFn;
  /** NEAR access keys the fake RPC knows (`view_access_key`): `account|ed25519:…` → nonce, read at `nearHeight`. */
  readonly nearKeys = new Map<string, number>();
  nearHeight = 277_000_000;
  /** D900: contract accounts the fake RPC knows (`view_account`): their code hash, and a global contract if any. */
  readonly nearCode = new Map<string, { codeHash: string; globalAccount?: string; globalHash?: string; omitGlobal?: true }>();
  readonly relay = new Map<string, { iv: string; ct: string } | 'consumed'>();
  readonly calls: ApiCall[] = [];
  /**
   * D979: Google's JWKS as the fake serves it to a vault that fetches it itself (no `jwks` option): its keys, its
   * status, a hold before it answers, and each fetch (as the number of API calls made before it).
   */
  googleJwks: unknown[] = [];
  jwksStatus = 200;
  jwksHold: Promise<void> | null = null;
  readonly jwksFetches: number[] = [];
  readonly rpcCalls: { method: string; params: Record<string, unknown>; endpoint: string; status?: number }[] = [];
  /**
   * Called for every RPC call before it is answered: a promise returned holds the answer (a rejection fails it).
   * `endpoint`: the origin asked (ENV.rpc or RPC_FALLBACK), for a test that holds one provider's read.
   */
  rpcGate: ((body: { method: string; params: Record<string, unknown> }, endpoint: string) => Promise<unknown> | undefined) | null = null;
  /**
   * Called for every RPC call before it is answered: an HTTP status to answer with instead (a provider's 429 or 503),
   * or undefined to answer normally. Such a call is recorded in `rpcCalls` with its `status`.
   */
  rpcStatus: ((body: { method: string; params: Record<string, unknown> }, endpoint: string) => number | undefined) | null = null;
  readonly overrides = new Map<string, Handler>();
  /**
   * The fake relay's long-poll: a GET on an empty slot waits up to two rounds of this many ms (real time) before its 204,
   * and wakes at once on any write. Short by default to keep tests fast; a test that compares request counts sets it
   * long, so a read never ends empty before the window's answer lands (under load the answer can come after 30 ms,
   * which adds one empty GET and makes the count depend on the machine).
   */
  relayPollMs = 15;
  /** The on-chain registry the RPC answers views from: `get_scope` by id, `scope_for_client` by `<provider>|<aud>`. */
  readonly scopes = new Map<string, { id: string; allow_shared: boolean }>([[SCOPE, { id: SCOPE, allow_shared: true }]]);
  readonly clientScopes = new Map<string, string>();
  /** `get_config().shared_clients`: the shared Google client in force. */
  sharedClients: [string, string][] = [['google', CLIENT_ID]];
  /** RPC endpoints (origins) that fail every call with a network error. */
  readonly rpcDown = new Set<string>();
  /** D900: RPC endpoints (origins) that never answer (until the caller's own timeout aborts the request). */
  readonly rpcHang = new Set<string>();
  /**
   * A lying (or stale) provider: per endpoint (origin), a view answer that differs from the chain's; `undefined` from
   * the function gives the honest answer.
   */
  readonly viewLies = new Map<string, (method: string, args: Record<string, unknown>) => unknown>();
  /** Per endpoint: a JSON-RPC body to answer instead (a lying or different provider), or undefined to answer normally. */
  readonly rpcLies = new Map<string, (body: { method: string; params: Record<string, unknown> }) => Record<string, unknown> | undefined>();
  /**
   * What GET /v1/app answers. `otherApps` as the API answers the vault's own read of an app alone on its scope (D912);
   * a test of an older API or a failed read deletes it.
   */
  app: Record<string, unknown> = { scopeId: SCOPE, signer: ENV.signer, google: { clientId: CLIENT_ID, mode: 'shared' }, name: 'Partner', otherApps: { count: 0, names: [] } };
  /** The auto-approve policy in force that GET /v1/app answers: each new tab's page sets it (the page is current). */
  autoApprovePolicy: Record<string, unknown> | null = null;
  /** The raw-signing setting in force that GET /v1/app answers (each new tab's page sets it, as for the policy). */
  rawSign: 'off' | 'approval' = 'off';
  /**
   * The API's clock. A `Browser` makes it follow the time its timers were advanced by (so shares and consents age as
   * on the real API); a test that sets a device clock (`timers.now = …`) and wants the API to agree assigns this.
   */
  serverNow: () => number = () => START_MS;
  /**
   * `apps.session_ttl_ms` and `apps.idle_ttl_ms` as the API reads them: each new tab's page sets them from its config
   * (`openTab`), as the vault page and the API read one row. Shares are judged against them as the API's `advanceShare`
   * and `shareLive` do: refused from `idle_until` on and from min(`abs_expires_at`, created + session TTL) on.
   */
  limits = { sessionTtlMs: 12 * HOUR, idleTtlMs: 2 * HOUR };

  /** The share's end as the API caps it now: min(`abs_expires_at`, `created_at` + the app's session TTL). */
  shareEnd(share: FakeShare): number {
    return Math.min(share.absExpiresAtMs, share.createdAt + this.limits.sessionTtlMs);
  }

  /** As the API's `shareLive`: not revoked, before `idle_until` and before its end. */
  shareLive(share: FakeShare | undefined): boolean {
    return !!share && !share.revoked && this.serverNow() < share.idleUntilMs && this.serverNow() < this.shareEnd(share);
  }
  /** `vault_consents` (Hana Home), by consent id in hex. */
  readonly consents = new Map<string, FakeConsent>();
  /**
   * What GET /v1/app says about a consent when the vault names one: overrides the row's answer. `'omit'` leaves the
   * field out (a D1 failure, D511); any other value is sent as is (a value of an unknown shape).
   */
  consentAnswer: ((idHex: string) => unknown) | null = null;
  /** The same for `share` (the vault's `x-hana-share`): `'omit'` leaves it out (the API's D1 read failed). */
  shareAnswer: ((idHex: string) => unknown) | null = null;
  /** The API's own timings to answer /v1/login, /v1/vault/shares and /v1/vault/unlock with (a pk_test_ API), or none. */
  serverTimings: { totalMs: number; phases: Record<string, number> } | null = null;
  /** The relay read's `heldMs`, or none (an older API). */
  relayHeldMs: number | null = null;
  /** Batch C15: the `supportId` /v1/login and /v1/sessions answer with (any value, to test the vault's check), or none. */
  supportId: unknown = undefined;
  /** What the callback adds to the relay slot for a pk_test_ login (its own and /login's stage durations), or none. */
  popupTimings: Record<string, number> | null = null;
  /** The on-chain email keys (`get_issuer_keys("email")`) and signer policy (`get_self_issued("email")`), or none. */
  emailKeys: { kid: string; n: string; e: string }[] | null = null;
  emailPolicy: { provider: string; signers: { id: string; kids: string[] }[]; required: number; overlap_until_ms: null } | null = null;
  /** The identity tokens' lifetime this fake API mints with (seconds); the real one caps it at the session's end. */
  identityTtlS = 3600;
  /** D411: the mint's `emailStatus` (the vault keeps it as the session's consent state). */
  identityEmailStatus = 'off';
  /**
   * Accounts and links, as contract v3 keeps them (batches 7 and 8b): identities whose own path was derived (`opened`),
   * and accounts by root identity key, each with its members.
   */
  readonly opened = new Set<string>();
  /**
   * Piece 6: the passkey views as the contract answers them. `get_passkey_config` (`origins` as `[rp_id, origin]`
   * pairs), the records under `cred|key_id` (hex), the RSA lists under `cred`, and each identity's `retirement` (by
   * identity key). A passkey proof at /v1/login is verified as the contract does (the core verifier, these views, the
   * session's own nonce), and a registering one's key recorded.
   */
  passkeyConfig: { origins: [string, string][]; pending_origins: { rp_id: string; origin: string; effective_at_ms: number }[] } = { origins: [], pending_origins: [] };
  readonly passkeyRecords = new Map<string, { alg: number; key: string }>();
  readonly rsaLists = new Map<string, string[]>();
  readonly retirements = new Map<string, Record<string, unknown>>();
  /** The /v1/login bodies that carried a passkey proof, and what the fake contract made of each. */
  readonly passkeyLogins: { body: Record<string, unknown>; outcome: string }[] = [];
  /**
   * Piece 6-5: the removal changes a passkey's proof made (`/v1/link/retire/cancel`, `/v1/link/unlink`): the path, the
   * body and what the fake contract made of it. `removalAnswer`: a test's answer instead (a Response; `landed` makes
   * the change first, as a relay whose answer was lost), or null to let the fake contract answer.
   */
  readonly removalCalls: { path: string; body: Record<string, unknown>; outcome: string }[] = [];
  removalAnswer: ((path: string) => { response: Response; landed?: boolean } | null) | null = null;
  readonly accounts = new Map<string, { root: { provider: string; sub: string }; members: { key: string; provider: string; sub: string; effective_at_ms: number; active: boolean; auto: boolean }[]; epoch: number; unlinked: string[] }>();
  /** `get_config().unrecorded_wallets` (links open only when it is false, D135). */
  unrecordedWallets = false;
  /** `change_delay_ms`: a pending link's wait. */
  changeDelayMs = 24 * HOUR;
  /** The email issuer's google-match: the test's answer for each call (the request is recorded), or a 503. */
  /** D980: may answer later (a Promise), so a test can hold google-match and see what runs beside it. */
  googleMatch: ((body: Record<string, unknown>) => Record<string, unknown> | Response | Promise<Record<string, unknown> | Response>) | null = null;
  readonly matchCalls: Record<string, unknown>[] = [];
  /** D994 (cut 9): every OPTIONS the vault sent the issuer (the warm-up), with how many google-match calls came before. */
  readonly issuerWarms: { path: string; headers: Record<string, string>; hasBody: boolean; credentials: RequestCredentials | undefined; at: number }[] = [];
  /** The warm-up fails as a network error. */
  issuerWarmDown = false;
  /**
   * The email issuer's google-record (token_first, D270): the test's answer (default `{accepted: true}`), a Response, or
   * a promise that never settles (a hung issuer). Each request is recorded.
   */
  googleRecord: (body: Record<string, unknown>) => Record<string, unknown> | Response | Promise<never> = () => ({ accepted: true });
  readonly recordCalls: Record<string, unknown>[] = [];
  /**
   * POST /v1/wallets/record (the wallet directory, D317): the test's answer (default `{recorded: true}`), a Response,
   * or a promise that never settles (a hung API). The requests are in `calls`.
   */
  walletRecord: (body: Record<string, unknown>, signal?: AbortSignal) => Record<string, unknown> | Response | Promise<never> = () => ({ recorded: true });
  /** POSTs to the login relay (the vault's follow-up notices, the popup's answers in tests). */
  readonly relayWrites: string[] = [];
  private txSeq = 0;
  private mintSeq = 0;
  private readonly relayWaiters = new Set<() => void>();
  /**
   * Relay reads sent with a signal that was already aborted. A browser's fetch rejects those at once, without a
   * request, so a poll loop that doesn't check its signal spins on microtasks and freezes the page; here the read
   * rejects at once too, and after ABORTED_READS_CAP of them it answers 410 instead, so such a loop ends (as
   * `token_invalid`) rather than hanging the test run.
   */
  abortedRelayReads = 0;

  count(path: string): number {
    return this.calls.filter((c) => c.path === path).length;
  }

  /** The account an identity key is in (as root or member), with its root key. */
  accountOf(key: string): { rootKey: string; account: NonNullable<ReturnType<FakeBackend['accounts']['get']>> } | null {
    for (const [rootKey, account] of this.accounts) if (rootKey === key || account.members.some((m) => m.key === key)) return { rootKey, account };
    return null;
  }

  /** Makes `member` a member of `root`'s account (pending until `effectiveAtMs` when not `active`). */
  link(root: { provider: string; sub: string }, member: { provider: string; sub: string }, o: { active?: boolean; effectiveAtMs?: number; auto?: boolean } = {}): void {
    const rootKey = identityKeyHex(SCOPE, root.provider, root.sub);
    const a = this.accounts.get(rootKey) ?? { root, members: [], epoch: 0, unlinked: [] };
    a.members.push({ key: identityKeyHex(SCOPE, member.provider, member.sub), provider: member.provider, sub: member.sub, effective_at_ms: o.effectiveAtMs ?? this.serverNow(), active: o.active ?? true, auto: o.auto ?? true });
    a.epoch += 1;
    this.accounts.set(rootKey, a);
  }

  /** `get_identity` as the contract answers it. */
  identityView(provider: string, sub: string): Record<string, unknown> {
    const key = identityKeyHex(SCOPE, provider, sub);
    const found = this.accountOf(key);
    const m = found?.account.members.find((x) => x.key === key);
    if (found && m) {
      // Layout v7 (links.rs `get_identity`): a member's view carries its account root's removal.
      const rootRetirement = this.retirements.get(found.rootKey);
      return { key, status: m.active ? 'member' : 'pending', opened: this.opened.has(key), root: found.account.root, effective_at_ms: m.effective_at_ms, account_epoch: found.account.epoch, ...(rootRetirement ? { retirement: rootRetirement } : {}) };
    }
    const retirement = this.retirements.get(key);
    return { key, status: 'own', opened: this.opened.has(key), account_epoch: found?.account.epoch ?? 0, ...(retirement ? { retirement } : {}) };
  }

  accountView(provider: string, sub: string): Record<string, unknown> | null {
    const found = this.accountOf(identityKeyHex(SCOPE, provider, sub));
    if (!found) return null;
    const a = found.account;
    // Layout v7: the removal of the account's root, waiting or in force (the root's identity key in `retirements`).
    const retirement = this.retirements.get(found.rootKey);
    return { root: a.root, members: a.members.map(({ sub: _s, ...m }) => (void _s, m)), epoch: a.epoch, unlinked: a.unlinked, ...(retirement ? { retirement } : {}) };
  }

  /**
   * Piece 6-5: a passkey's change to its removal, as the contract checks it (retire.rs, links.rs): the ORDINARY proof
   * over the action's `link_change` nonce (the passkey's root key, the actor or member, the account's epoch, the
   * body's salt), not removed; then the stop (the removal deleted, the epoch moved) or the unlink (the member gone, the
   * epoch moved, a waiting removal void when no active backup is left).
   */
  private async passkeyChange(path: string, b: Record<string, unknown>): Promise<Response> {
    const record = (body: Record<string, unknown>) => this.removalCalls.push({ path, body, outcome: '' }) - 1;
    const at = record(b);
    const say = (outcome: string, r: Response): Response => {
      this.removalCalls[at]!.outcome = outcome;
      return r;
    };
    const d = decodePasskeyProof(b.jwt as string);
    if (!d.ok || d.proof.form !== 'ordinary') return say('refused', apiError(422, 'link_refused', { reason: 'registering_proof' }));
    const sub = toHex(d.proof.keyId);
    const rootKey = identityKeyHex(SCOPE, 'passkey', sub);
    const account = this.accounts.get(rootKey);
    const epoch = account?.epoch ?? 0;
    // D1059: a banner's Cancel by the passkey (`cancel_link` of a waiting member) beside piece 6-5's two.
    const action = path === '/v1/link/retire/cancel' ? 'cancel-retire-root' : path === '/v1/link/cancel' ? 'cancel' : 'unlink';
    const member = action === 'cancel-retire-root' ? rootKey : (b.memberKey as string);
    const nonce = base64UrlDecode(linkChangeNonce(ENV.signer, SCOPE, action, fromHex(rootKey), fromHex(member), b.epoch as number, Uint8Array.from(b.salt as number[])));
    const origins: PasskeyOrigin[] = this.passkeyConfig.origins.map(([rpId, origin]) => ({ rpId, origin }));
    const rec = (cred: Uint8Array, keyId: Uint8Array) => {
      const r = this.passkeyRecords.get(`${toHex(cred)}|${toHex(keyId)}`);
      return r ? { alg: r.alg as 1 | 2, key: fromHex(r.key) } : null;
    };
    const v = await verifyPasskeyProofFor(b.jwt as string, { nowMs: this.serverNow(), origins, record: rec }, { aud: passkeyAud(SCOPE), nonce });
    if (!v.ok) return say('refused', apiError(401, 'token_invalid'));
    if (this.retirements.get(rootKey)?.in_force === true) return say('refused', apiError(409, 'sign_in_removed'));
    if (b.epoch !== epoch) return say('refused', apiError(422, 'link_refused', { reason: 'stale_epoch' }));
    if (action === 'cancel-retire-root') {
      if (!this.retirements.has(rootKey)) return say('refused', apiError(422, 'link_refused', { reason: 'no_removal' }));
      this.retirements.delete(rootKey);
      if (account) account.epoch += 1;
      return say('stopped', json(200, { result: null, nearTx: this.nextTx(), requestId: 'rq' }));
    }
    const i = account?.members.findIndex((m) => m.key === member) ?? -1;
    if (!account || i < 0) return say('refused', apiError(422, 'link_refused', { reason: 'no_such_member' }));
    // links.rs: `cancel_link` takes a waiting member only (an active one is `unlink_identity`'s).
    if (action === 'cancel') {
      if (account.members[i]!.active) return say('refused', apiError(422, 'link_refused', { reason: 'link_active' }));
      account.members.splice(i, 1);
      account.epoch += 1;
      return say('cancelled', json(200, { result: null, nearTx: this.nextTx(), requestId: 'rq' }));
    }
    account.members.splice(i, 1);
    account.epoch += 1;
    account.unlinked.push(member);
    if (!account.members.some((m) => m.active)) this.retirements.delete(rootKey);
    return say('unlinked', json(200, { result: null, nearTx: this.nextTx(), requestId: 'rq' }));
  }

  /**
   * Piece 6-5b: a backup's stop of its wallet's waiting removal (`cancel_retire_root` by an active member, retire.rs),
   * as the API and the contract check it: the token's own identity is an active member of an account whose root is a
   * passkey, its `nonce` claim is the `link_change` nonce of `cancel-retire-root` for that root, that member, the
   * account's epoch and the body's salt, no removal in force, the epoch current, a removal waiting; then the removal
   * is deleted and the epoch moved. (The token's signature is the vault's own check, tested there.)
   */
  private backupStop(path: string, b: Record<string, unknown>): Response {
    const at = this.removalCalls.push({ path, body: b, outcome: '' }) - 1;
    const say = (outcome: string, r: Response): Response => {
      this.removalCalls[at]!.outcome = outcome;
      return r;
    };
    let who: { provider: 'google' | 'email'; sub: string };
    let nonce: unknown;
    try {
      const jwt = b.jwt as string;
      who = FakeBackend.tokenIdentity(jwt);
      nonce = (JSON.parse(fromUtf8(base64UrlDecode(jwt.startsWith('{') ? (JSON.parse(jwt) as { payload: string }).payload : jwt.split('.')[1]!))) as { nonce?: unknown }).nonce;
    } catch {
      return say('refused', apiError(401, 'token_invalid'));
    }
    const memberKey = identityKeyHex(SCOPE, who.provider, who.sub);
    const found = this.accountOf(memberKey);
    const member = found?.account.members.find((m) => m.key === memberKey);
    if (!found || !member || found.rootKey === memberKey) return say('refused', apiError(422, 'link_refused', { reason: 'not_in_account' }));
    const expected = linkChangeNonce(ENV.signer, SCOPE, 'cancel-retire-root', fromHex(found.rootKey), fromHex(memberKey), b.epoch as number, Uint8Array.from(b.salt as number[]));
    if (nonce !== expected) return say('refused', apiError(422, 'link_refused', { reason: 'link_mismatch' }));
    if (found.account.root.provider !== 'passkey') return say('refused', apiError(422, 'link_refused', { reason: 'not_a_passkey' }));
    if (!member.active) return say('refused', apiError(409, 'link_pending'));
    if (b.epoch !== found.account.epoch) return say('refused', apiError(422, 'link_refused', { reason: 'stale_epoch' }));
    if (this.retirements.get(found.rootKey)?.in_force === true) return say('refused', apiError(409, 'sign_in_removed'));
    if (!this.retirements.has(found.rootKey)) return say('refused', apiError(422, 'link_refused', { reason: 'no_removal' }));
    this.retirements.delete(found.rootKey);
    found.account.epoch += 1;
    return say('stopped', json(200, { result: null, nearTx: this.nextTx(), requestId: 'rq' }));
  }

  /** The identity a token names (Google compact or email JWS JSON). */
  static tokenIdentity(jwt: string): { provider: 'google' | 'email'; sub: string } {
    const email = jwt.startsWith('{');
    const claims = JSON.parse(fromUtf8(base64UrlDecode(email ? (JSON.parse(jwt) as { payload: string }).payload : jwt.split('.')[1]!))) as { sub: string };
    return { provider: email ? 'email' : 'google', sub: claims.sub };
  }

  /** The contract's path identity for a session of `who` (an active member opens its root's path). */
  pathIdentityOf(who: { provider: string; sub: string }): { provider: string; sub: string } | 'pending' {
    const v = this.identityView(who.provider, who.sub);
    if (v.status === 'pending') return 'pending';
    return v.status === 'member' ? (v.root as { provider: string; sub: string }) : who;
  }

  /**
   * The contract's `auto_link` (the four cases, simplified): case A (the link identity has a wallet) joins the session
   * identity to its account at once; otherwise the link identity joins the session identity's account, at once or
   * pending. Returns an error reason, or null when linked.
   */
  autoLink(x: { provider: string; sub: string }, linkJwt: string, immediate: boolean): string | null {
    if (this.unrecordedWallets) return 'links_unavailable';
    const e = FakeBackend.tokenIdentity(linkJwt);
    const xKey = identityKeyHex(SCOPE, x.provider, x.sub);
    const eKey = identityKeyHex(SCOPE, e.provider, e.sub);
    const eFound = this.accountOf(eKey);
    const eHas = (eFound !== null && eFound.rootKey !== eKey) || this.opened.has(eKey);
    const xFound = this.accountOf(xKey);
    const xHas = (xFound !== null && xFound.rootKey !== xKey) || this.opened.has(xKey);
    if (xHas && eHas) return 'both_wallets';
    if (eHas) {
      if (!immediate) return 'link_mismatch';
      const root = eFound ? eFound.account.root : e;
      this.link(root, x, { active: true });
      return null;
    }
    const root = xFound ? xFound.account.root : x;
    this.link(root, e, immediate ? { active: true } : { active: false, effectiveAtMs: this.serverNow() + this.changeDelayMs });
    return null;
  }

  /** The vault's (or a test's) POST to a relay slot. */
  writeRelayValue(relayId: string, value: { iv: string; ct: string }): boolean {
    if (this.relay.has(relayId)) return false;
    this.relay.set(relayId, value);
    this.relayWrites.push(relayId);
    for (const w of [...this.relayWaiters]) w();
    return true;
  }

  /** Reads (and consumes) a slot a test plays the popup for, waiting up to 4 s. */
  async takeRelay(relayId: string): Promise<{ iv: string; ct: string }> {
    const deadline = Date.now() + 4000;
    for (;;) {
      const v = this.relay.get(relayId);
      if (v && v !== 'consumed') {
        this.relay.set(relayId, 'consumed');
        return v;
      }
      if (Date.now() > deadline) throw new Error(`Nothing in relay slot ${relayId.slice(0, 8)}…`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  /** Writes the relay slot as the callback page would (encrypted under relayKey). */
  async writeRelay(relayId: string, relayKey: Uint8Array, payload: RelayPayload): Promise<void> {
    const withTimings = this.popupTimings ? { ...payload, timings: { ...this.popupTimings } } : payload;
    this.relay.set(relayId, await encryptRelayPayload(relayKey, relayId, withTimings));
    for (const w of [...this.relayWaiters]) w();
  }

  writeRelayRaw(relayId: string, value: { iv: string; ct: string }): void {
    this.relay.set(relayId, value);
    for (const w of [...this.relayWaiters]) w();
  }

  nextTx(): string {
    this.txSeq += 1;
    return `tx${this.txSeq}`;
  }

  /** The chain side of create_session (+ derive counter 1): used = 1 and the MPC's answer, or an error message. */
  createSession(body: Record<string, unknown>, derive: boolean, passkeyWho?: { provider: string; sub: string }): { ok: true; result?: unknown; session: ChainSession } | { ok: false; reason: string } {
    const pkHex = toHex(Uint8Array.from(body.sessionPublicKey as number[]));
    if (this.sessions.has(pkHex)) return { ok: false, reason: 'session_key_in_use' };
    // The path identity, as contract v3 resolves it: the identity's own path, or its account root's (batch 7).
    const who = passkeyWho ?? FakeBackend.tokenIdentity(body.jwt as string);
    const pi = this.pathIdentityOf(who);
    if (pi === 'pending') return { ok: false, reason: 'link_pending' };
    let path = `${SCOPE}#${pi.provider}#${pi.sub}#${body.keyIndex as number}`;
    if (typeof body.linkJwt === 'string') {
      const refused = this.autoLink(who, body.linkJwt, body.linkImmediate === true);
      if (refused) return { ok: false, reason: refused };
      const after = this.pathIdentityOf(who);
      if (after !== 'pending') path = `${SCOPE}#${after.provider}#${after.sub}#${body.keyIndex as number}`;
    }
    const session: ChainSession = { path, scope_id: SCOPE, expires_at_ms: body.expiresAtMs as number, max_uses: body.maxUses as number, used: derive ? 1 : 0 };
    this.sessions.set(pkHex, session);
    if (derive) this.opened.add(identityKeyHex(SCOPE, path.split('#')[1]!, path.split('#')[2]!));
    return { ok: true, session, ...(derive ? { result: mpcAnswer(body.pk1 as string, session.path) } : {}) };
  }

  /** Piece 6-4: every passkey sign-up that carried a backup (`linkJwt`), and what became of it. */
  readonly signupLinks: { body: Record<string, unknown>; outcome: string }[] = [];
  /** `get_config().retire_delay_ms` (the v7 mark), by endpoint origin (`*`: every provider); absent: a contract before v7. */
  readonly retireDelayMs = new Map<string, unknown>();

  /**
   * `signup_link` (D1030) as the API's precheck and the contract judge it: the session key signed the passkey CKD
   * payload with the token's hash; the token's nonce is this session's and passkey's `signup_backup` nonce; the passkey
   * has no wallet or account; the backup has no wallet and is in no account. Null: linked (active at once).
   */
  private async signupLink(b: Record<string, unknown>, passkey: { provider: string; sub: string }): Promise<string | null> {
    const link = b.linkJwt as string;
    const signed = await verifySessionEd25519(Uint8Array.from(b.sessionPublicKey as number[]), Uint8Array.from(b.signature as number[]), signedSessionMessage(1, passkeyCkdPayload(b.jwt as string, b.pk1 as string, b.pk2 as string, link)));
    if (!signed) return 'bad_signature';
    if (b.linkImmediate !== undefined) return 'bad_request';
    const claims = JSON.parse(fromUtf8(base64UrlDecode(link.startsWith('{') ? (JSON.parse(link) as { payload: string }).payload : link.split('.')[1]!))) as { nonce?: string };
    const session = { signer: ENV.signer, scopeId: SCOPE, sessionPublicKey: Uint8Array.from(b.sessionPublicKey as number[]), expiresAtMs: b.expiresAtMs as number, keyIndex: b.keyIndex as number, maxUses: b.maxUses as number, salt: Uint8Array.from(b.salt as number[]) };
    if (claims.nonce !== signupBackupNonceFor(session, passkey.sub)) return 'link_mismatch';
    const pKey = identityKeyHex(SCOPE, 'passkey', passkey.sub);
    if (this.opened.has(pKey) || this.accountOf(pKey)) return 'link_refused';
    const backup = FakeBackend.tokenIdentity(link);
    const bKey = identityKeyHex(SCOPE, backup.provider, backup.sub);
    if (this.opened.has(bKey)) return 'has_wallet';
    if (this.accountOf(bKey)) return 'already_linked';
    return null;
  }

  /** Piece 6-4: every /v1/link whose account side was a passkey proof, and what became of it. */
  readonly passkeyLinks: { body: Record<string, unknown>; outcome: string }[] = [];

  /** The API's and the contract's check of a passkey `accountJwt` (P5-b): an ordinary proof over that link's nonce. */
  private async checkPasskeyLink(b: Record<string, unknown>, n: { provider: string; sub: string }): Promise<{ provider: string; sub: string } | { refused: string }> {
    const d = decodePasskeyProof(b.accountJwt as string);
    if (!d.ok || d.proof.form !== 'ordinary') return { refused: 'not_ordinary' };
    const sub = toHex(d.proof.keyId);
    const nonce = base64UrlDecode(
      linkAccountNonce(ENV.signer, SCOPE, linkIdentityKey(SCOPE, 'passkey', sub), linkIdentityKey(SCOPE, n.provider, n.sub), b.epoch as number, Uint8Array.from(b.salt as number[])),
    );
    const now = this.serverNow();
    const origins: PasskeyOrigin[] = this.passkeyConfig.origins.map(([rpId, origin]) => ({ rpId, origin }));
    const record = (cred: Uint8Array, keyId: Uint8Array) => {
      const r = this.passkeyRecords.get(`${toHex(cred)}|${toHex(keyId)}`);
      return r ? { alg: r.alg as 1 | 2, key: Uint8Array.from((r.key.match(/../gu) ?? []).map((h) => Number.parseInt(h, 16))) } : null;
    };
    const v = await verifyPasskeyProofFor(b.accountJwt as string, { nowMs: now, origins, record }, { aud: passkeyAud(SCOPE), nonce });
    if (!v.ok) return { refused: v.code };
    return { provider: 'passkey', sub: v.proof.sub };
  }

  private async checkPasskeyLogin(b: Record<string, unknown>): Promise<{ provider: string; sub: string } | { refused: string }> {
    // The pairs in force at the block's time: the list, and each addition whose time has come.
    const now = this.serverNow();
    const origins: PasskeyOrigin[] = [
      ...this.passkeyConfig.origins.map(([rpId, origin]) => ({ rpId, origin })),
      ...this.passkeyConfig.pending_origins.filter((p) => p.effective_at_ms <= now).map((p) => ({ rpId: p.rp_id, origin: p.origin })),
    ];
    const nonce = passkeySessionNonce({
      signer: ENV.signer,
      scopeId: SCOPE,
      sessionPublicKey: Uint8Array.from(b.sessionPublicKey as number[]),
      expiresAtMs: b.expiresAtMs as number,
      keyIndex: b.keyIndex as number,
      maxUses: b.maxUses as number,
      salt: Uint8Array.from(b.salt as number[]),
    });
    const record = (cred: Uint8Array, keyId: Uint8Array) => {
      const r = this.passkeyRecords.get(`${toHex(cred)}|${toHex(keyId)}`);
      return r ? { alg: r.alg as 1 | 2, key: Uint8Array.from((r.key.match(/../gu) ?? []).map((h) => Number.parseInt(h, 16))) } : null;
    };
    const v = await verifyPasskeyProofFor(b.jwt as string, { nowMs: this.serverNow(), origins, record }, { aud: passkeyAud(SCOPE), nonce });
    if (!v.ok) return { refused: v.code };
    const key = identityKeyHex(SCOPE, 'passkey', v.proof.sub);
    if (this.retirements.get(key)?.in_force === true) return { refused: 'removed' };
    if (v.proof.form === 'registering') {
      const place = `${toHex(v.proof.cred)}|${toHex(v.proof.keyId)}`;
      if (!this.passkeyRecords.has(place)) {
        this.passkeyRecords.set(place, { alg: v.proof.alg, key: toHex(v.proof.key) });
        if (v.proof.alg === 2) this.rsaLists.set(toHex(v.proof.cred), [...(this.rsaLists.get(toHex(v.proof.cred)) ?? []), toHex(v.proof.keyId)]);
      }
    }
    return { provider: 'passkey', sub: v.proof.sub };
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    if (url.origin === SUI_MAINNET_GRPC || url.origin === SUI_MAINNET_GRPC_FALLBACK) {
      this.suiMainnetCalls.push({ url: url.href, init });
      if (this.suiMainnetDown.has(url.origin)) throw new TypeError('Failed to fetch');
      return this.suiMainnetFake(input, init);
    }
    if (url.href === SUI_GRAPHQL || url.href === SUI_GRAPHQL_FALLBACK) {
      const b = body as { query: string; variables?: { keys: { address: string; version: number }[] } };
      this.suiCalls.push({ endpoint: url.href, query: b.query, variables: b.variables, init });
      if (this.suiDown.has(url.href)) throw new TypeError('Failed to fetch');
      // The chain-only query (a fee from the address balance alone): no multiGetObjects field asked, none answered.
      if (b.variables === undefined) return json(200, { data: { checkpoint: { digest: this.suiChain.get(url.href) ?? SUI_TESTNET_ID } } });
      const known = this.suiObjects.get(url.href) ?? new Map<string, { digest: string; owner: string }>();
      const objects = b.variables.keys.flatMap((k) => {
        const o = known.get(`${k.address}@${k.version}`);
        return o ? [{ address: k.address, version: k.version, digest: o.digest, owner: { __typename: 'AddressOwner', address: { address: o.owner } } }] : [];
      });
      return json(200, { data: { checkpoint: { digest: this.suiChain.get(url.href) ?? SUI_TESTNET_ID }, multiGetObjects: objects } });
    }
    if (url.origin === SOLANA_RPC || url.origin === SOLANA_RPC_FALLBACK || url.origin === SOLANA_MAINNET_RPC || url.origin === SOLANA_MAINNET_RPC_FALLBACK) {
      const genesisDefault = url.origin === SOLANA_MAINNET_RPC || url.origin === SOLANA_MAINNET_RPC_FALLBACK ? '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' : 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
      const b = body as { id: number; method: string; params: unknown[] };
      this.solanaCalls.push({ endpoint: url.origin, method: b.method, params: b.params, init });
      if (this.solanaDown.has(url.origin)) throw new TypeError('Failed to fetch');
      if (b.method === 'getGenesisHash') return json(200, { jsonrpc: '2.0', id: b.id, result: this.solanaGenesis.get(url.origin) ?? genesisDefault });
      const minSlot = (b.params[1] as { minContextSlot?: unknown } | undefined)?.minContextSlot;
      const behind = { jsonrpc: '2.0', id: b.id, error: { code: -32016, message: 'Minimum context slot has not been reached' } };
      if (b.method === 'isBlockhashValid') {
        const asked = this.solanaCalls.filter((c) => c.endpoint === url.origin && c.method === 'isBlockhashValid').length;
        const set = this.solanaBlockhashSlot.get(url.origin);
        const slot = typeof set === 'function' ? set(asked) : (set ?? SOLANA_ANSWER_SLOT);
        if (typeof minSlot === 'number' && minSlot > slot) return json(200, behind);
        return json(200, { jsonrpc: '2.0', id: b.id, result: { context: { slot }, value: this.solanaBlockhashes.get(url.origin)?.has(b.params[0] as string) === true } });
      }
      if (b.method === 'getSlot') return json(200, { jsonrpc: '2.0', id: b.id, result: this.solanaFinalized.get(url.origin) ?? SOLANA_ANSWER_SLOT - 3 });
      if (b.method === 'getBlockTime') return json(200, { jsonrpc: '2.0', id: b.id, result: this.solanaBlockTime.get(url.origin) ?? Math.floor(this.serverNow() / 1000) - 13 });
      if (b.method === 'getMultipleAccounts') {
        const asked = this.solanaCalls.filter((c) => c.endpoint === url.origin && c.method === 'getMultipleAccounts').length;
        const set = this.solanaUpgrade.get(url.origin);
        const given = typeof set === 'function' ? (set as (n: number) => unknown)(asked) : set;
        if (given === 'error') return json(200, { jsonrpc: '2.0', id: b.id, error: { code: -32005, message: 'unavailable' } });
        const result = given ?? SODAX_SOLANA_UPGRADE_RESULT;
        const at = (result as { context?: { slot?: unknown } } | null)?.context?.slot;
        if (typeof minSlot === 'number' && typeof at === 'number' && minSlot > at) return json(200, behind);
        return json(200, { jsonrpc: '2.0', id: b.id, result });
      }
      return json(200, { jsonrpc: '2.0', id: b.id, error: { code: -32601, message: 'Method not found' } });
    }
    if (url.origin === ENV.rpc || url.origin === RPC_FALLBACK) {
      if (this.rpcDown.has(url.origin)) throw new TypeError('Failed to fetch');
      // A test's hold or failure of one view call (the answer waits for the returned promise; a rejection is a network failure).
      const gate = this.rpcGate?.(body as { method: string; params: Record<string, unknown> }, url.origin);
      if (gate) await gate;
      const status = this.rpcStatus?.(body as { method: string; params: Record<string, unknown> }, url.origin);
      if (status !== undefined) {
        this.rpcCalls.push({ ...(body as { method: string; params: Record<string, unknown> }), endpoint: url.origin, status });
        return json(status, { error: 'rate limited' });
      }
      if (this.rpcHang.has(url.origin)) {
        const signal = init?.signal;
        return new Promise<Response>((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
      }
      return this.rpc(body as { method: string; params: Record<string, unknown> }, url.origin);
    }
    if (url.href === 'https://www.googleapis.com/oauth2/v3/certs') {
      this.jwksFetches.push(this.calls.length);
      if (this.jwksHold) await this.jwksHold;
      return json(this.jwksStatus, { keys: this.googleJwks });
    }
    // D994 (cut 9): the vault's warm-up, google-match's own preflight sent by hand: no body, answered before any handler.
    if (url.origin === 'https://issuer.test' && init?.method === 'OPTIONS') {
      this.issuerWarms.push({ path: url.pathname, headers, hasBody: init.body !== undefined && init.body !== null, credentials: init.credentials, at: this.matchCalls.length });
      if (this.issuerWarmDown) throw new TypeError('Failed to fetch');
      return new Response(null, { status: 204 });
    }
    if (url.origin === 'https://issuer.test' && url.pathname === '/v1/email/google-match') {
      const b = body as Record<string, unknown>;
      this.matchCalls.push(b);
      if (!this.googleMatch) return corsView(apiError(503, 'unavailable'));
      const r = await this.googleMatch(b);
      // The issuer is another origin: the vault reads only what its CORS exposes.
      return corsView(r instanceof Response ? r : json(200, r));
    }
    if (url.origin === 'https://issuer.test' && url.pathname === '/v1/email/google-record') {
      const b = body as Record<string, unknown>;
      this.recordCalls.push(b);
      const r = await this.googleRecord(b);
      return corsView(r instanceof Response ? r : json(200, r));
    }
    const call: ApiCall = { method: init?.method ?? 'GET', path: url.pathname, headers, body, ...(init?.keepalive ? { keepalive: true } : {}), ...(init?.signal ? { signal: init.signal } : {}) };
    this.calls.push(call);
    const override = this.overrides.get(url.pathname);
    if (override) {
      const r = await override(call);
      if (r) return r;
    }
    return this.route(call, url, init?.signal ?? undefined);
  };

  private supportIdField(): { supportId?: unknown } {
    return this.supportId === undefined ? {} : { supportId: this.supportId };
  }

  private async route(call: ApiCall, url: URL, signal?: AbortSignal): Promise<Response> {
    const b = call.body as Record<string, unknown>;
    if (call.path === '/v1/app') return json(200, { autoApprovePolicy: this.autoApprovePolicy, rawSign: this.rawSign, ...this.app, ...this.consentField(call.headers['x-hana-consent']), ...this.shareField(call.headers['x-hana-share']), serverTimeMs: this.serverNow(), ...this.timingsField(), requestId: 'rq' });
    if (call.path === '/v1/login') {
      let passkeyWho: { provider: string; sub: string } | undefined;
      if (typeof b.jwt === 'string' && isPasskeyProofText(b.jwt)) {
        const checked = await this.checkPasskeyLogin(b);
        if ('refused' in checked) {
          this.passkeyLogins.push({ body: b, outcome: checked.refused });
          return apiError(422, 'contract_rejected', { reason: checked.refused });
        }
        passkeyWho = checked;
        // Piece 6-4: the backup chosen at sign-up (`signup_link`, D1030/D1034), judged as the API and the contract do.
        if (typeof b.linkJwt === 'string') {
          const refused = await this.signupLink(b, checked);
          this.signupLinks.push({ body: b, outcome: refused ?? 'linked' });
          if (refused) return apiError(refused === 'link_refused' ? 422 : 409, refused);
          const { linkJwt: _l, ...rest } = b;
          void _l;
          const r = this.createSession(rest, true, passkeyWho);
          this.passkeyLogins.push({ body: b, outcome: r.ok ? 'opened' : r.reason });
          if (!r.ok) return apiError(422, 'link_refused', { reason: r.reason });
          this.link(checked, FakeBackend.tokenIdentity(b.linkJwt as string), { active: true, effectiveAtMs: this.serverNow(), auto: false });
          const tx = this.nextTx();
          this.txs.set(tx, r.result);
          return json(200, { result: r.result, session: { scope_id: SCOPE, expires_at_ms: b.expiresAtMs, max_uses: b.maxUses, used: 1 }, nearTx: tx, ...this.timingsField(), ...this.supportIdField(), requestId: 'rq' });
        }
      }
      const r = this.createSession(b, true, passkeyWho);
      if (passkeyWho) this.passkeyLogins.push({ body: b, outcome: r.ok ? 'opened' : r.reason });
      const nearTx = this.nextTx();
      if (!r.ok && r.reason === 'session_key_in_use') return apiError(409, 'session_exists', { nearTx: null });
      if (!r.ok && r.reason === 'link_pending') return apiError(409, 'link_pending');
      if (!r.ok && r.reason === 'links_unavailable') return apiError(409, 'links_unavailable');
      if (!r.ok) return apiError(422, 'link_refused', { reason: r.reason });
      this.txs.set(nearTx, r.result);
      return json(200, { result: r.result, session: { scope_id: SCOPE, expires_at_ms: b.expiresAtMs, max_uses: b.maxUses, used: 1 }, nearTx, ...this.timingsField(), ...this.supportIdField(), requestId: 'rq' });
    }
    if (call.path === '/v1/sessions') {
      const r = this.createSession(b, false);
      if (!r.ok) return apiError(409, 'session_exists');
      return json(200, { result: r.session, nearTx: this.nextTx(), ...this.supportIdField(), requestId: 'rq' });
    }
    if (call.path === '/v1/derive') {
      const s = this.sessions.get(toHex(Uint8Array.from(b.sessionPublicKey as number[])));
      if (!s) return apiError(409, 'no_session');
      if (b.counter !== s.used + 1 || s.used >= s.max_uses) return apiError(409, 'bad_counter', { nextCounter: s.used + 1 });
      s.used += 1;
      const nearTx = this.nextTx();
      const result = mpcAnswer(b.pk1 as string, s.path);
      this.txs.set(nearTx, result);
      return json(200, { result, nearTx, requestId: 'rq' });
    }
    if (call.path === '/v1/sessions/revoke') {
      const s = this.sessions.get(toHex(Uint8Array.from(b.sessionPublicKey as number[])));
      if (!s) return apiError(409, 'no_session');
      if (b.counter !== s.used + 1) return apiError(409, 'bad_counter');
      (s as ChainSession & { revoked?: boolean }).revoked = true;
      this.sessions.delete(toHex(Uint8Array.from(b.sessionPublicKey as number[])));
      return json(200, { result: null, nearTx: this.nextTx(), requestId: 'rq' });
    }
    if (call.path === '/v1/link') {
      const n = FakeBackend.tokenIdentity(b.newJwt as string);
      // Piece 6-4 (P5-b): the account's side may be its passkey's ordinary proof over the `link_account` nonce.
      let a: { provider: string; sub: string };
      if (typeof b.accountJwt === 'string' && isPasskeyProofText(b.accountJwt)) {
        const checked = await this.checkPasskeyLink(b, n);
        if ('refused' in checked) {
          this.passkeyLinks.push({ body: b, outcome: checked.refused });
          return apiError(401, 'token_invalid');
        }
        this.passkeyLinks.push({ body: b, outcome: 'linked' });
        a = checked;
      } else a = FakeBackend.tokenIdentity(b.accountJwt as string);
      const effectiveAtMs = this.serverNow() + this.changeDelayMs;
      this.link(a, n, { active: false, effectiveAtMs, auto: false });
      return json(200, { result: { effectiveAtMs }, nearTx: this.nextTx(), requestId: 'rq' });
    }
    if (call.path === '/v1/link/retire/cancel' || ((call.path === '/v1/link/unlink' || call.path === '/v1/link/cancel') && typeof b.jwt === 'string' && isPasskeyProofText(b.jwt))) {
      // Piece 6-5b: a token here is a backup's stop; a passkey proof is the passkey's own change (piece 6-5).
      const byToken = typeof b.jwt === 'string' && !isPasskeyProofText(b.jwt);
      const change = (): Response | Promise<Response> => (byToken ? this.backupStop(call.path, b) : this.passkeyChange(call.path, b));
      const answer = this.removalAnswer?.(call.path) ?? null;
      if (answer) {
        if (answer.landed) await change();
        else this.removalCalls.push({ path: call.path, body: b, outcome: 'answered' });
        return answer.response;
      }
      return change();
    }
    if (call.path === '/v1/link/cancel' || call.path === '/v1/link/unlink') {
      for (const a of this.accounts.values()) {
        const i = a.members.findIndex((m) => m.key === b.memberKey);
        if (i >= 0) {
          a.members.splice(i, 1);
          a.epoch += 1;
          if (call.path === '/v1/link/unlink') a.unlinked.push(b.memberKey as string);
          return json(200, { result: null, nearTx: this.nextTx(), requestId: 'rq' });
        }
      }
      return apiError(422, 'contract_rejected', { reason: 'no_such_member' });
    }
    // The relay's fixed route only (D984): the slot's id in x-hana-relay-id, never in the path. The API still answers
    // `/v1/login-relay/<id>` for pages built before it; this vault must not use it, so here that path is a 404.
    if (call.path === '/v1/login-relay' && call.method === 'POST') {
      const relayId = relaySlotOf(call);
      if (relayId === null) return apiError(400, 'bad_relay_id');
      return this.writeRelayValue(relayId, b as { iv: string; ct: string }) ? new Response(null, { status: 204 }) : apiError(409, 'relay_used');
    }
    if (call.path === '/v1/login-relay') {
      const relayId = relaySlotOf(call);
      if (relayId === null) return apiError(400, 'bad_relay_id');
      const key = call.headers['x-hana-relay-key'];
      if (signal?.aborted) {
        this.abortedRelayReads += 1;
        if (this.abortedRelayReads > ABORTED_READS_CAP) return apiError(410, 'relay_gone');
        throw new DOMException('aborted', 'AbortError');
      }
      if (!key || base64UrlEncode(new Uint8Array(await crypto.subtle.digest('SHA-256', base64UrlDecode(key)))) !== relayId) return apiError(403, 'relay_forbidden');
      for (let i = 0; i < 2 && !this.relay.has(relayId); i++) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(done, this.relayPollMs);
          function done() {
            clearTimeout(t);
            waiters.delete(done);
            resolve();
          }
          const waiters = this.relayWaiters;
          waiters.add(done);
          signal?.addEventListener('abort', done, { once: true });
        });
        if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
      }
      const v = this.relay.get(relayId);
      if (v === undefined) return new Response(null, { status: 204 });
      if (v === 'consumed') return apiError(410, 'relay_gone');
      this.relay.set(relayId, 'consumed');
      return json(200, { ...v, serverTimeMs: this.serverNow(), ...(this.relayHeldMs === null ? {} : { heldMs: this.relayHeldMs }) });
    }
    if (call.path === '/v1/identity/token') return this.identityToken(call);
    if (call.path === '/v1/wallets/record') {
      const r = await this.walletRecord(b, signal);
      return r instanceof Response ? r : json(200, { ...r, requestId: 'rq' });
    }
    if (call.path === '/v1/vault/consents' || call.path === '/v1/vault/consents/revoke') return this.consentCall(call, call.path === '/v1/vault/consents');
    if (call.path === '/v1/vault/shares') return this.createShare(call);
    if (call.path === '/v1/vault/share-status') return this.shareStatusCall(call);
    // D1144: the approval counter's report (an override answers otherwise).
    if (call.path === '/v1/vault/activity') return json(200, { recorded: true, requestId: 'rq' });
    if (call.path.startsWith('/v1/vault/')) return this.shareAction(call, call.path.slice('/v1/vault/'.length));
    void url;
    return apiError(404, 'not_found');
  }

  private timingsField(): { timings?: unknown } {
    return this.serverTimings ? { timings: structuredClone(this.serverTimings) } : {};
  }

  /**
   * POST /v1/identity/token as the API judges it, in short: the session proof (signature, ±60 s), a live chain session,
   * an unrevoked share in 'session' mode, both wallet proofs. The token is a fake ES256 JWS: its payload has `iat`, `exp`
   * and a mint number `n`; the vault only reads `iat`.
   */
  private async identityToken(call: ApiCall): Promise<Response> {
    const b = call.body as { sessionPublicKey: number[]; issuedAtMs: number; nonce: number[]; signature: number[]; walletProofs: Record<'stellar' | 'evm', { address: string; signature: number[] }>; sealedEmail?: string };
    const pk = Uint8Array.from(b.sessionPublicKey);
    const proofs = {
      stellar: { address: b.walletProofs.stellar.address, signature: Uint8Array.from(b.walletProofs.stellar.signature) },
      evm: { address: b.walletProofs.evm.address, signature: Uint8Array.from(b.walletProofs.evm.signature) },
    };
    if (Math.abs(this.serverNow() - b.issuedAtMs) > 60_000) return apiError(400, 'stale_proof', { serverTimeMs: this.serverNow() });
    const payload = identityTokenPayload({ parentOrigin: call.headers['x-hana-parent-origin'] ?? '', walletProofsHash: walletProofsHash(proofs), sealedEmail: b.sealedEmail ?? null });
    const msg = identityMessage({ signer: ENV.signer, appId: APP_ID, sessionPublicKey: pk, issuedAtMs: b.issuedAtMs, nonce: Uint8Array.from(b.nonce), payload });
    if (!(await verifyEd25519(pk, Uint8Array.from(b.signature), msg))) return apiError(401, 'invalid_signature');
    const share = [...this.shares.values()].find((s) => toHex(s.sessionPk) === toHex(pk));
    if (share?.revoked) return apiError(410, 'session_ended', { reason: 'share_revoked' });
    if (!this.sessions.has(toHex(pk))) return apiError(410, 'session_ended', { reason: 'no_session' });
    for (const chain of ['stellar', 'evm'] as const) {
      if (verifyWalletProof({ signer: ENV.signer, appId: APP_ID, sessionPublicKey: pk }, chain, proofs[chain]) === null) return apiError(400, 'bad_wallet_proof', { chain });
    }
    const iat = Math.floor(this.serverNow() / 1000);
    const exp = iat + this.identityTtlS;
    this.mintSeq += 1;
    const part = (o: unknown) => base64UrlEncode(utf8(JSON.stringify(o)));
    const identityToken = `${part({ alg: 'ES256', kid: 'k'.repeat(43), typ: 'hana-identity+jwt' })}.${part({ iat, exp, n: this.mintSeq, wallets: [proofs.stellar.address, proofs.evm.address] })}.${'A'.repeat(86)}`;
    return json(200, { identityToken, expiresAtMs: exp * 1000, emailStatus: this.identityEmailStatus, requestId: 'rq' });
  }

  private async createShare(call: ApiCall): Promise<Response> {
    const b = call.body as { sessionPublicKey: number[]; signature: number[] };
    const pk = Uint8Array.from(b.sessionPublicKey);
    const msg = vaultMessage({ signer: ENV.signer, appId: APP_ID, shareId: new Uint8Array(16), counter: 0, payload: vaultPayload.createShare(call.headers['x-hana-parent-origin'] ?? '') });
    if (!(await verifyEd25519(pk, Uint8Array.from(b.signature), msg))) return apiError(401, 'invalid_signature');
    const session = this.sessions.get(toHex(pk));
    if (!session) return apiError(404, 'unknown_session');
    if (session.used !== session.max_uses) return apiError(409, 'session_not_spent');
    for (const s of this.shares.values()) if (toHex(s.sessionPk) === toHex(pk)) return apiError(409, 'share_exists');
    const shareId = crypto.getRandomValues(new Uint8Array(16));
    const ks = crypto.getRandomValues(new Uint8Array(32));
    // As the API's share creation: the end is the session's or now + the app's session TTL, the idle limit inside it.
    const now = this.serverNow();
    const absExpiresAtMs = Math.min(session.expires_at_ms, now + this.limits.sessionTtlMs);
    const idleUntilMs = Math.min(now + this.limits.idleTtlMs, absExpiresAtMs);
    this.shares.set(toHex(shareId), { shareId, ks, sessionPk: pk, appId: APP_ID, counter: 0, revoked: false, createdAt: now, absExpiresAtMs, idleUntilMs, lastOpenedAtMs: now, lastApprovedAtMs: now, wakes: 0 });
    return json(201, { shareId: Array.from(shareId), ks: Array.from(ks), absExpiresAtMs, idleUntilMs, ...this.timingsField(), requestId: 'rq' });
  }

  /**
   * Whether the fake API has POST /v1/vault/share-status. `'old'`: an API older than it, as a browser sees it (the
   * unknown route's answer has no CORS headers, so the preflight fails and fetch rejects with a TypeError);
   * `'old-readable'`: the same API's `404 not_found`, readable (same origin).
   */
  shareStatusEndpoint: true | 'old' | 'old-readable' = true;

  /**
   * POST /v1/vault/share-status (D690), as the API answers it: `{share}` for the share named, no chain call. `shareAnswer`
   * applies as on GET /v1/app; its `'omit'` (the D1 read failed) is the endpoint's 503.
   */
  private shareStatusCall(call: ApiCall): Response {
    if (this.shareStatusEndpoint === 'old') throw new TypeError('Failed to fetch');
    if (this.shareStatusEndpoint === 'old-readable') return apiError(404, 'not_found');
    const b = call.body as { shareId?: unknown };
    if (!b || !Array.isArray(b.shareId) || b.shareId.length !== 16 || Object.keys(b).length !== 1) return apiError(400, 'bad_request');
    const hex = toHex(Uint8Array.from(b.shareId as number[]));
    const answered = this.shareAnswer?.(hex);
    if (answered === 'omit') return apiError(503, 'share_status_unavailable');
    if (answered !== undefined) return json(200, { share: answered, serverTimeMs: this.serverNow(), requestId: 'rq' });
    return json(200, { share: this.shareLive(this.shares.get(hex)) ? 'live' : 'revoked', serverTimeMs: this.serverNow(), requestId: 'rq' });
  }

  /** `share` on GET /v1/app, for the vault's `x-hana-share` header (H9): 'revoked' for a revoked or unknown share. */
  private shareField(header: string | undefined): { share?: unknown } {
    if (header === undefined) return {};
    const hex = toHex(base64UrlDecode(header));
    const answered = this.shareAnswer?.(hex);
    if (answered === 'omit') return {};
    if (answered !== undefined) return { share: answered };
    return { share: this.shareLive(this.shares.get(hex)) ? 'live' : 'revoked' };
  }

  /** `consent` on GET /v1/app, for the vault's `x-hana-consent` header. */
  private consentField(header: string | undefined): { consent?: unknown } {
    if (header === undefined) return {};
    const hex = toHex(base64UrlDecode(header));
    const answered = this.consentAnswer?.(hex);
    if (answered === 'omit') return {};
    return { consent: answered ?? this.consentStatusOf(hex) };
  }

  /**
   * As the API's consentStatus: `'unknown'` for no row, `'revoked'` for a stopped or expired consent or a dead share,
   * and `'idle'` (D971) for a share's consent once nobody has pressed anything for that sign-in within the person
   * check's limit (AUTO_APPROVE_PERSON_MS, or the app's idle limit when shorter), on the API's clock.
   */
  consentStatusOf(hex: string): 'active' | 'idle' | 'revoked' | 'unknown' {
    const c = this.consents.get(hex);
    if (!c) return 'unknown';
    if (c.revoked || this.serverNow() >= c.expiresAtMs) return 'revoked';
    if (!c.shareId) return 'active';
    const share = this.shares.get(toHex(c.shareId));
    if (!this.shareLive(share)) return 'revoked';
    return this.serverNow() < share!.lastApprovedAtMs + Math.min(this.limits.idleTtlMs, AUTO_APPROVE_PERSON_MS) ? 'active' : 'idle';
  }

  /** POST /v1/vault/consents and /revoke, as the API judges them in short: a signature over the vault message, the counter in order, a repeated id refused. */
  private async consentCall(call: ApiCall, register: boolean): Promise<Response> {
    const b = call.body as { shareId?: number[]; sessionPublicKey: number[]; counter: number; signature: number[]; consentId: number[]; policyId?: number[]; expiresAtMs?: number };
    // As the API's `toBody`: exactly these keys, and a counter that fits the mode.
    const keys = ['sessionPublicKey', 'counter', 'signature', 'consentId', ...(register ? ['policyId', 'expiresAtMs'] : []), ...('shareId' in b ? ['shareId'] : [])];
    if (Object.keys(b).length !== keys.length || !keys.every((k) => k in b)) return apiError(400, 'bad_request');
    if ('shareId' in b ? b.counter < 1 : b.counter !== 0) return apiError(400, 'bad_request');
    const pk = Uint8Array.from(b.sessionPublicKey);
    const consentId = Uint8Array.from(b.consentId);
    const hex = toHex(consentId);
    const shareId = b.shareId ? Uint8Array.from(b.shareId) : null;
    const payload = register ? consentRegisterPayload({ consentId, policyId: Uint8Array.from(b.policyId!), expiresAtMs: b.expiresAtMs!, parentOrigin: call.headers['x-hana-parent-origin'] ?? '' }) : consentRevokePayload(consentId);
    const msg = vaultMessage({ signer: ENV.signer, appId: APP_ID, shareId: shareId ?? new Uint8Array(16), counter: b.counter, payload });
    if (!(await verifyEd25519(pk, Uint8Array.from(b.signature), msg))) return apiError(401, 'invalid_signature');
    const share = shareId ? this.shares.get(toHex(shareId)) : undefined;
    if (shareId) {
      if (!share || toHex(share.sessionPk) !== toHex(pk)) return apiError(404, 'unknown_share');
      if (share.revoked) return apiError(410, 'session_ended', { reason: 'share_revoked' });
      if (register && b.expiresAtMs! > share.absExpiresAtMs) return apiError(400, 'bad_expiry', { maxExpiresAtMs: share.absExpiresAtMs });
      if (register ? this.consents.has(hex) : false) return apiError(409, 'consent_exists');
      if (b.counter !== share.counter + 1) return apiError(409, 'bad_counter', { expected: share.counter + 1 });
      share.counter = b.counter;
      // An Allow is a person's press (the API writes it in the register's own counter move); the device's revoke isn't.
      if (register) share.lastApprovedAtMs = this.serverNow();
    } else if (register && this.consents.has(hex)) {
      return apiError(409, 'consent_exists');
    }
    if (register) {
      for (const c of this.consents.values()) if (toHex(c.sessionPk) === toHex(pk)) c.revoked = true;
      this.consents.set(hex, { shareId, sessionPk: pk, expiresAtMs: b.expiresAtMs!, revoked: false });
      return json(201, { counter: b.counter, grantedAtMs: this.serverNow(), expiresAtMs: b.expiresAtMs, requestId: 'rq' });
    }
    const row = this.consents.get(hex);
    if (!row || toHex(row.sessionPk) !== toHex(pk)) return apiError(404, 'unknown_consent');
    const was = row.revoked;
    row.revoked = true;
    return json(200, { revoked: !was, counter: b.counter, requestId: 'rq' });
  }

  private async shareAction(call: ApiCall, action: string): Promise<Response> {
    const b = call.body as { shareId: number[]; counter: number; signature: number[]; wake?: unknown };
    // As the API's `toShareRequest`: `wake`, when present, is exactly `true` and only on unlock (D971).
    const wake = 'wake' in b;
    if (wake && (action !== 'unlock' || b.wake !== true)) return apiError(400, 'bad_request');
    const share = this.shares.get(toHex(Uint8Array.from(b.shareId)));
    const payload =
      action === 'unlock' ? (wake ? vaultPayload.wake() : vaultPayload.unlock()) : action === 'touch' ? vaultPayload.touch() : action === 'revoke' ? vaultPayload.revoke() : vaultPayload.revokeAll();
    // As the API: a share with no row (never made, another app's, or pruned, revoked or not: D1014) is unknown.
    if (!share || share.appId !== APP_ID) return apiError(404, 'unknown_share');
    const msg = vaultMessage({ signer: ENV.signer, appId: APP_ID, shareId: share.shareId, counter: b.counter, payload });
    if (!(await verifyEd25519(share.sessionPk, Uint8Array.from(b.signature), msg))) return apiError(401, 'invalid_signature');
    if (share.revoked) return apiError(410, 'share_revoked');
    // Unlock and touch, as the API's `advanceShare`: refused from the idle limit or the end on (410 share_expired), else
    // the idle limit slides by the app's current value, never past the end, and the use's time is written: a page
    // load's unlock is an opening, a touch a person's approval. A wake (D971) is refused the same way but slides and
    // writes nothing. A revoke works on an expired share too.
    const now = this.serverNow();
    const end = this.shareEnd(share);
    const advances = action === 'unlock' || action === 'touch';
    if (advances && (now >= share.idleUntilMs || now >= end)) return apiError(410, 'share_expired');
    if (b.counter !== share.counter + 1) return apiError(409, 'bad_counter', { expected: share.counter + 1 });
    share.counter = b.counter;
    if (advances && !wake) share.idleUntilMs = Math.min(now + this.limits.idleTtlMs, end);
    if (action === 'unlock' && wake) share.wakes += 1;
    if (action === 'unlock' && !wake) share.lastOpenedAtMs = now;
    if (action === 'touch') share.lastApprovedAtMs = now;
    if (action === 'unlock') return json(200, { ks: Array.from(share.ks), counter: share.counter, idleUntilMs: share.idleUntilMs, absExpiresAtMs: end, ...this.timingsField(), requestId: 'rq' });
    if (action === 'touch') return json(200, { counter: share.counter, idleUntilMs: share.idleUntilMs, requestId: 'rq' });
    if (action === 'revoke') {
      share.revoked = true;
      return json(200, { revoked: true, requestId: 'rq' });
    }
    if (this.serverNow() - share.createdAt >= 5 * 60_000) return apiError(403, 'share_not_fresh');
    let revoked = 0;
    for (const s of this.shares.values()) {
      if (s !== share && !s.revoked) {
        s.revoked = true;
        revoked += 1;
      }
    }
    return json(200, { revoked, requestId: 'rq' });
  }

  private rpc(body: { method: string; params: Record<string, unknown> }, endpoint: string): Response {
    this.rpcCalls.push({ ...body, endpoint });
    const lied = this.rpcLies.get(endpoint)?.(body);
    if (lied !== undefined) return json(200, { jsonrpc: '2.0', id: 'x', ...lied });
    if (body.method === 'query' && body.params.request_type === 'view_account') {
      const c = this.nearCode.get(body.params.account_id as string);
      if (c === undefined) return json(200, { jsonrpc: '2.0', id: 'x', error: { name: 'HANDLER_ERROR', cause: { name: 'UNKNOWN_ACCOUNT', info: {} } } });
      // nearcore's AccountView: a global contract's account reports code_hash all 1s (the default) with the global field set;
      // an older node omits the global fields altogether (`omitGlobal`).
      const global = c.omitGlobal ? {} : { global_contract_hash: c.globalHash ?? null, global_contract_account_id: c.globalAccount ?? null };
      return json(200, { jsonrpc: '2.0', id: 'x', result: { amount: '1', locked: '0', code_hash: c.codeHash, storage_usage: 100, storage_paid_at: 0, ...global, block_height: this.nearHeight, block_hash: '11111111111111111111111111111111' } });
    }
    if (body.method === 'query' && body.params.request_type === 'view_access_key') {
      const nonce = this.nearKeys.get(`${body.params.account_id as string}|${body.params.public_key as string}`);
      if (nonce === undefined) return json(200, { jsonrpc: '2.0', id: 'x', error: { name: 'HANDLER_ERROR', cause: { name: 'UNKNOWN_ACCESS_KEY', info: {} } } });
      return json(200, { jsonrpc: '2.0', id: 'x', result: { nonce, permission: 'FullAccess', block_height: this.nearHeight, block_hash: '11111111111111111111111111111111' } });
    }
    if (body.method === 'query') {
      const args = JSON.parse(fromUtf8(base64Decode(body.params.args_base64 as string))) as Record<string, unknown>;
      const answer = (v: unknown) => json(200, { jsonrpc: '2.0', id: 'x', result: { result: Array.from(utf8(JSON.stringify(v))) } });
      const lie = this.viewLies.get(endpoint)?.(body.params.method_name as string, args);
      if (lie !== undefined) return answer(lie);
      if (body.params.method_name === 'get_scope') return answer(this.scopes.get(args.scope_id as string) ?? null);
      if (body.params.method_name === 'scope_for_client') return answer(this.clientScopes.get(`${args.provider as string}|${args.aud as string}`) ?? null);
      if (body.params.method_name === 'get_config') {
        const v7 = this.retireDelayMs.get(endpoint) ?? this.retireDelayMs.get('*');
        return answer({ shared_clients: this.sharedClients, pending_shared_clients: [], unrecorded_wallets: this.unrecordedWallets, ...(v7 !== undefined ? { retire_delay_ms: v7 } : {}) });
      }
      if (body.params.method_name === 'get_identity') return answer(this.identityView(args.provider as string, args.sub as string));
      if (body.params.method_name === 'get_account') return answer(this.accountView(args.provider as string, args.sub as string));
      if (body.params.method_name === 'get_issuer_keys') return answer(args.provider === 'email' ? this.emailKeys : null);
      if (body.params.method_name === 'get_self_issued') return answer(args.provider === 'email' ? this.emailPolicy : null);
      if (body.params.method_name === 'get_passkey_config') return answer(this.passkeyConfig);
      if (body.params.method_name === 'get_passkey') return answer(this.passkeyRecords.get(`${args.cred as string}|${args.key_id as string}`) ?? null);
      if (body.params.method_name === 'get_rsa_passkeys') {
        const from = args.from as number;
        return answer((this.rsaLists.get(args.cred as string) ?? []).slice(from, from + Math.min(args.limit as number, 100)));
      }
      return answer(this.sessions.get(toHex(Uint8Array.from(args.session_public_key as number[]))) ?? null);
    }
    if (body.method === 'block') {
      const id = body.params.block_id as string;
      if (!this.nearBlocks.has(id)) return json(200, { jsonrpc: '2.0', id: 'x', error: { name: 'HANDLER_ERROR', cause: { name: 'UNKNOWN_BLOCK', info: {} } } });
      return json(200, { jsonrpc: '2.0', id: 'x', result: { header: { hash: id, height: this.nearHeight } } });
    }
    if (body.method === 'EXPERIMENTAL_tx_status') {
      const v = this.txs.get(body.params.tx_hash as string);
      if (v === undefined) return json(200, { jsonrpc: '2.0', id: 'x', error: { name: 'HANDLER_ERROR', cause: { name: 'UNKNOWN_TRANSACTION' } } });
      if (v === 'failure') return json(200, { jsonrpc: '2.0', id: 'x', result: { status: { Failure: {} } } });
      return json(200, { jsonrpc: '2.0', id: 'x', result: { status: { SuccessValue: base64Encode(utf8(JSON.stringify(v))) } } });
    }
    return json(200, { jsonrpc: '2.0', id: 'x', error: { message: 'unknown method' } });
  }
}

// ---- windows ----

export interface Posted {
  message: Record<string, unknown>;
  targetOrigin: string;
}

export class FakeWindow implements WindowRef {
  closed = false;
  readonly posted: Posted[] = [];
  focused = 0;
  private readonly waiters: (() => void)[] = [];

  constructor(
    readonly url: string = '',
    readonly name: string = '',
    readonly features: string = '',
    readonly opener: unknown = null,
  ) {}

  postMessage(message: unknown, targetOrigin: string): void {
    // A structured clone, as the browser delivers it (the sender may zero its copy afterwards).
    this.posted.push({ message: structuredClone(message) as Record<string, unknown>, targetOrigin });
    for (const w of this.waiters.splice(0)) w();
  }

  focus(): void {
    this.focused += 1;
  }

  close(): void {
    this.closed = true;
  }

  /** The `n`th (0-based) message of type `t`, waiting for it. */
  async next(t: string, n = 0, timeoutMs = 3000): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.posted.filter((p) => p.message.t === t)[n];
      if (found) return found.message;
      if (Date.now() > deadline) throw new Error(`No ${t} #${n} posted to ${this.url}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 20);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}

export class FakeLauncherView implements LauncherView {
  label: string | null = null;
  /** D990: the card drawn with the label, if any (the frame's own drawing: never sent to the page). */
  card: LauncherCard | null = null;
  private onClick: (() => void) | null = null;
  readonly history: string[] = [];
  readonly cards: LauncherCard[] = [];

  show(label: string, onClick: (() => void) | null, card?: LauncherCard): void {
    this.label = label;
    this.onClick = onClick;
    this.card = card ?? null;
    this.history.push(label);
    if (card) this.cards.push(card);
  }

  /** Whether what is shown has a click action. */
  get clickable(): boolean {
    return this.onClick !== null;
  }

  hide(): void {
    this.label = null;
    this.card = null;
    this.onClick = null;
  }

  click(): void {
    if (!this.onClick) throw new Error(`The launcher has no click action (${this.label ?? 'hidden'})`);
    this.onClick();
  }
}

// ---- the browser (shared by tabs) ----

export class Bus {
  private readonly members = new Map<string, Set<(d: unknown) => void>>();
  readonly sent: { name: string; data: unknown }[] = [];

  channel(name: string): Channel {
    const set = this.members.get(name) ?? new Set();
    this.members.set(name, set);
    let listener: ((d: unknown) => void) | null = null;
    const self = (d: unknown) => listener?.(d);
    set.add(self);
    return {
      postMessage: (m) => {
        const data = structuredClone(m);
        this.sent.push({ name, data });
        for (const other of set) if (other !== self) queueMicrotask(() => other(structuredClone(data)));
      },
      onMessage: (l) => {
        listener = l;
      },
      close: () => set.delete(self),
    };
  }
}

export class Browser {
  readonly idb = new IDBFactory();
  readonly locks: Locks = localLocks();
  readonly bus = new Bus();
  readonly backend = new FakeBackend();
  readonly timers = new TestTimers();
  storeFails = false;

  constructor() {
    // The API's clock follows the time that passed here, so a share's idle limit and end run out as on the real API.
    this.backend.serverNow = () => START_MS + this.timers.elapsed;
  }

  openStore = (): Promise<RecordStore> => (this.storeFails ? Promise.reject(new Error('blocked')) : openRecordStore(this.idb));
}

/**
 * One tab's side of the browser's locks: what the tab holds, or waits for, is let go when the tab closes, as a real
 * document's Web Locks are when it goes away (the lock's own callback may go on in the closed tab: nothing waits on it).
 */
function tabLocks(shared: Locks, gone: Promise<void>, isGone: () => boolean): Locks {
  const settled = (run: Promise<unknown>): Promise<void> =>
    Promise.race([
      run.then(
        () => undefined,
        () => undefined,
      ),
      gone,
    ]);
  return {
    request: <T>(name: string, callback: () => Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        void shared.request(name, () => {
          if (isGone()) return Promise.resolve();
          const run = callback();
          run.then(resolve, reject);
          return settled(run);
        });
      }),
    requestIfAvailable: <T>(name: string, callback: (held: boolean) => Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        void shared.requestIfAvailable(name, (held) => {
          const run = callback(held);
          run.then(resolve, reject);
          return held ? settled(run) : Promise.resolve();
        });
      }),
  };
}

// ---- one vault (a tab's iframe) ----

export interface Reply {
  id: string;
  result?: unknown;
  error?: { code: number | string; message: string; data?: unknown };
}

export interface Tab {
  vault: Vault;
  browser: Browser;
  parent: FakeWindow;
  launcher: FakeLauncherView;
  opened: FakeWindow[];
  /** window.open returns null while true (a popup blocker); default false. */
  blockPopups: boolean;
  port: MessagePort;
  events: { event: string; data: unknown }[];
  replies: Reply[];
  /** Every message the vault posted on its port (events and replies), as received. */
  portMessages: unknown[];
  dispatch(e: Partial<WindowMessageEvent> & { data: unknown }): void;
  hello(opts?: { origin?: string; source?: unknown; ports?: MessagePort[]; sdk?: string }): void;
  ready(): Promise<Record<string, unknown>>;
  /** `extra`: envelope fields beside the params (`popupOpened: true`, D99). */
  request(method: string, params?: unknown, extra?: Record<string, unknown>): Promise<Reply>;
  waitEvent(event: PortEventName, n?: number): Promise<unknown>;
  /** Waits until `check` is true, re-checking on every port message (and every 20 ms), for up to 4 s of real time. */
  waitUntil(check: () => boolean, what: string): Promise<void>;
  /** The tab is hidden or shown (document.visibilityState), with its `visibilitychange` event. */
  setVisibility(state: 'visible' | 'hidden'): void;
  /** A back/forward-cache restore: `pageshow` with `persisted` (no visibilitychange). */
  pageRestore(): void;
  /** The vault's page going away (`pagehide`); `persisted`: into the back/forward cache. */
  pageHide(persisted?: boolean): void;
  close(): void;
}

let idSeq = 0;

export interface TabOptions {
  config?: VaultConfig;
  env?: HanaEnv;
  ancestorOrigin?: string;
  /** location.ancestorOrigins as a whole (parent first). */
  ancestorOrigins?: string[];
  /**
   * D934: `window.parent === window.top` (default: by `ancestorOrigins` when given, a single entry being top-level,
   * else true); 'throws' makes the host's read throw.
   */
  parentIsTop?: boolean | 'throws';
  loginFlow?: 'combined' | 'split';
  googleJwk?: Google['jwk'];
  options?: Partial<VaultOptions>;
  /** The vault document's navigation timing (unlock timings' `vault*` stages). */
  navigation?: NavigationMarks;
  /** The SDK version the tab's hello names (default '0.0.0': an SDK before every versioned field, e.g. supportId). */
  sdk?: string;
  /** The tab starts hidden (document.visibilityState; `Tab.setVisibility` changes it). */
  hidden?: boolean;
  /** A host without visibility (an older host, or a browser without the Page Visibility API): counts as shown. */
  noVisibility?: boolean;
  /** The vault's monotonic clock is `browser.timers.perf` (default: the real performance.now). */
  fakePerf?: boolean;
}

export function openTab(browser: Browser, o: TabOptions = {}): Tab {
  const parent = new FakeWindow('partner', '', '', null);
  const launcher = new FakeLauncherView();
  const opened: FakeWindow[] = [];
  const listeners: ((e: WindowMessageEvent) => void)[] = [];
  let visibility: 'visible' | 'hidden' = o.hidden ? 'hidden' : 'visible';
  const visibilityListeners: (() => void)[] = [];
  const restoreListeners: (() => void)[] = [];
  const pageHideListeners: ((e: { persisted: boolean }) => void)[] = [];
  let tabGone = false;
  let goneNow: () => void = () => undefined;
  const gone = new Promise<void>((resolve) => (goneNow = resolve));
  const config = o.config ?? makeConfig();
  // The page a tab loads inlines what the API serves at that moment.
  browser.backend.autoApprovePolicy = config.settings.autoApprovePolicy;
  browser.backend.rawSign = config.settings.rawSign;
  browser.backend.limits = { sessionTtlMs: config.settings.sessionTtlMs, idleTtlMs: config.settings.idleTtlMs };
  const vault = new Vault({
    env: o.env ?? ENV,
    config,
    host: {
      parent,
      ancestorOrigin: () => o.ancestorOrigin,
      ancestorOrigins: () => o.ancestorOrigins,
      parentIsTop: () => {
        if (o.parentIsTop === 'throws') throw new Error('top unreadable');
        return o.parentIsTop ?? (o.ancestorOrigins ? o.ancestorOrigins.length <= 1 : true);
      },
      onMessage: (l) => listeners.push(l),
      open: (url, name, features) => {
        if (tab.blockPopups) return null;
        const w = new FakeWindow(url, name, features, null);
        opened.push(w);
        return w;
      },
      navigationTiming: () => o.navigation ?? null,
      ...(o.noVisibility ? {} : { visibility: () => visibility, onVisibilityChange: (l: () => void) => visibilityListeners.push(l), onPageRestore: (l: () => void) => restoreListeners.push(l) }),
      onPageHide: (l: (e: { persisted: boolean }) => void) => pageHideListeners.push(l),
    },
    openStore: browser.openStore,
    locks: tabLocks(browser.locks, gone, () => tabGone),
    channel: (name) => browser.bus.channel(name),
    launcherView: launcher,
    fetch: browser.backend.fetch,
    timers: browser.timers,
    deviceNow: () => browser.timers.now,
    ...(o.fakePerf ? { perfNow: () => browser.timers.perf } : {}),
    jwks: async (kid) => (o.googleJwk && o.googleJwk.kid === kid ? o.googleJwk : null),
    ...(o.loginFlow ? { loginFlow: o.loginFlow } : {}),
    ...o.options,
    // D995: the grace a Google sign-in gives the two providers' standing answer stays on the test's clock (TestTimers
    // runs a 300 ms timer on the next real tick, which would race the fake chain's answers and make "went ahead" or
    // "waited" depend on the machine). A sign-in here decides on the providers' answers alone; a test of the grace
    // itself advances the clock by this much (or sets its own `standingGraceMs`).
    // The hold for a background match still unanswered at the key likewise (ADDRESS_HOLD_MS is under TestTimers'
    // warp, so it would end on the next tick): a test ends it by advancing the clock, or by letting the match answer.
    popupWatch: { standingGraceMs: TEST_STANDING_GRACE_MS, addressHoldMs: TEST_ADDRESS_HOLD_MS, checkAheadAfterMs: TEST_CHECK_AHEAD_AFTER_MS, ...o.options?.popupWatch },
  });
  const { port1, port2 } = new MessageChannel();
  const events: { event: string; data: unknown }[] = [];
  const replies: Reply[] = [];
  const portMessages: unknown[] = [];
  const waiters: (() => void)[] = [];
  port1.onmessage = (m) => {
    portMessages.push(m.data);
    const d = m.data as Record<string, unknown>;
    if ('event' in d) events.push({ event: d.event as string, data: d.data });
    else replies.push(d as unknown as Reply);
    for (const w of waiters.splice(0)) w();
  };
  // 2026-12-07 (D956's dated line): a wait still running when the tab closes (each file's afterEach closes its tabs)
  // ends then, in the test that left it, instead of running on to its deadline in real time and failing whichever
  // test is running by then (a `void t.request(…)` whose reply the closed port never delivered, seen under load). A
  // test settles every request it starts before it ends: it awaits or asserts the reply, or ends what is waiting.
  let closed = false;
  const waitFor = async <T>(find: () => T | undefined, what: string, timeoutMs = 4000): Promise<T> => {
    const deadline = Date.now() + timeoutMs;
    const startedIn = expect.getState().currentTestName ?? 'outside a test';
    for (;;) {
      const v = find();
      if (v !== undefined) return v;
      if (closed) throw new Error(`The tab closed (its test ended) still waiting for ${what}, started in "${startedIn}": settle it before the test ends`);
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 20);
        waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  };
  const tab: Tab = {
    vault,
    browser,
    parent,
    launcher,
    opened,
    blockPopups: false,
    port: port1,
    events,
    replies,
    portMessages,
    dispatch: (e) => {
      const full: WindowMessageEvent = { origin: e.origin ?? ENV.authOrigin, source: e.source ?? null, ports: e.ports ?? [], data: e.data };
      for (const l of listeners) l(full);
    },
    hello: (h = {}) => {
      tab.dispatch({ data: { v: 1, t: 'hana:hello', sdk: h.sdk ?? o.sdk ?? '0.0.0' }, origin: h.origin ?? PARTNER, source: h.source ?? parent, ports: h.ports ?? [port2] });
    },
    ready: async () => (await waitFor(() => events.find((e) => e.event === 'ready'), 'ready')).data as Record<string, unknown>,
    request: (method, params, extra) => {
      idSeq += 1;
      const id = `r${idSeq}`;
      port1.postMessage({ ...(params === undefined ? { v: 1, id, method } : { v: 1, id, method, params }), ...extra });
      return waitFor(() => replies.find((r) => r.id === id), `reply to ${method}`, 8000);
    },
    waitEvent: async (event, n = 0) => (await waitFor(() => events.filter((e) => e.event === event)[n], `event ${event}`)).data,
    waitUntil: async (check, what) => {
      await waitFor(() => (check() ? true : undefined), what);
    },
    setVisibility: (state) => {
      visibility = state;
      for (const l of visibilityListeners) l();
    },
    pageRestore: () => {
      for (const l of restoreListeners) l();
    },
    pageHide: (persisted = false) => {
      for (const l of pageHideListeners) l({ persisted });
    },
    close: () => {
      closed = true;
      tabGone = true;
      goneNow();
      port1.close();
      port2.close();
      for (const w of waiters.splice(0)) w();
    },
  };
  return tab;
}

// ---- the login popup and callback, as the auth pages would run them ----

/** D995: the standing grace every test tab runs with (`openTab`), on the test's clock: over TestTimers' 5 s warp. */
export const TEST_STANDING_GRACE_MS = 60_000;
/**
 * D995: the hold for a late address, on the test's clock (see readyTab); production's value is ADDRESS_HOLD_MS. Longer
 * than TestTimers' warp and shorter than the background match's own 30 s bound, so a test of the bound meets it first.
 */
export const TEST_ADDRESS_HOLD_MS = 12_000;

/**
 * D994 cut B: when a test tab computes the pairing check's left-hand side during the chain step (`openTab`), on the
 * test's clock: over TestTimers' 5 s warp, so it happens only when a test moves the clock there (production's value is
 * CHECK_AHEAD_AFTER_MS, 2 s; on the next real tick it would block the thread some 10 ms just as the fake key arrives).
 */
export const TEST_CHECK_AHEAD_AFTER_MS = 60_000;

export interface LoginRun {
  popup: FakeWindow;
  params: Record<string, unknown>;
}

/** A login popup the partner opened (its opener is the partner window): hello, then the vault's auth-params. */
export async function popupHello(tab: Tab, popup = new FakeWindow(`${ENV.authOrigin}/login`, 'hana-login-x', '', tab.parent)): Promise<LoginRun> {
  const deadline = Date.now() + 4000;
  // The popup repeats its hello every 100 ms until the vault answers (it ignores hellos until the login is prepared).
  while (!popup.posted.some((p) => p.message.t === 'hana:auth-params')) {
    if (Date.now() > deadline) throw new Error('No auth-params');
    tab.dispatch({ data: { v: 1, t: 'hana:auth-hello' }, origin: ENV.authOrigin, source: popup });
    await new Promise((r) => setTimeout(r, 10));
  }
  return { popup, params: await popup.next('hana:auth-params') };
}

export function tokenClaims(params: Record<string, unknown>, over: Record<string, unknown> = {}, nowMs = START_MS): Record<string, unknown> {
  const now = Math.floor(nowMs / 1000);
  return { iss: 'https://accounts.google.com', azp: CLIENT_ID, aud: CLIENT_ID, sub: SUB, iat: now, exp: now + 3600, nonce: params.nonce, jti: 'j1', ...over };
}

/** The callback: Google's answer, encrypted under the popup's relayKey, into the relay slot. */
export async function deliverToken(tab: Tab, g: Google, run: LoginRun, over: Record<string, unknown> = {}, nowMs?: number): Promise<string> {
  const token = await g.token(tokenClaims(run.params, over, nowMs ?? tab.browser.timers.now));
  const relayKey = run.params.relayKey as Uint8Array;
  if (run.params.emailRecord === true) {
    // token_first's record-only login (an app without email login, D269, D270): the callback relays the access token
    // to follow-up slot 1, then the openid ID token with `access: 'follow'` (auth/callback-page.ts).
    const { id } = followSlot(run.params.followKey as Uint8Array, 1);
    tab.browser.backend.writeRelayRaw(id, await encryptRelayPayload(relayKey, id, { accessToken: ACCESS_TOKEN }));
    await tab.browser.backend.writeRelay(run.params.relayId as string, relayKey, { idToken: token, access: 'follow' });
    return token;
  }
  // A login of an app with email (batch 8b): the access token beside the ID token, a relay format the vault still
  // reads (D273; the popups send it in slot 1 instead, as the follow-up tests do).
  // A key sent only for a passkey (piece 6: `methods` without email) gives the window no follow-up mode (login-page.ts).
  const passkeyOnly = Array.isArray(run.params.methods) && !(run.params.methods as string[]).includes('email');
  const extra = run.params.followKey && !passkeyOnly ? { accessToken: ACCESS_TOKEN } : {};
  await tab.browser.backend.writeRelay(run.params.relayId as string, relayKey, { idToken: token, ...extra });
  return token;
}

/** The Google access token the tests' popup relays for google-match (never a real one). */
export const ACCESS_TOKEN = 'ya29.test-access-token';

// ---- email login (build plan batch 8a) ----

export const EMAIL_ISSUER = 'https://issuer.test';
export const EMAIL_ISS = `${EMAIL_ISSUER}/v1/email`;
export const EMAIL_SUB = `e1.${'Q'.repeat(43)}`;
/** The env with an email issuer pinned. */
export const EMAIL_ENV: HanaEnv = Object.freeze({ ...ENV, emailIssuerUrl: EMAIL_ISSUER, emailIss: EMAIL_ISS });

export interface EmailIssuer {
  kid: string;
  chainKey: { kid: string; n: string; e: string };
  /** A token as Hana's issuer writes it: JWS General JSON, one RS256 signature. */
  token(claims: Record<string, unknown>): Promise<string>;
}

export async function emailIssuer(kid = 'email-kid-1'): Promise<EmailIssuer> {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const b64 = (v: unknown) => base64UrlEncode(utf8(JSON.stringify(v)));
  return {
    kid,
    chainKey: { kid, n: pub.n as string, e: pub.e as string },
    async token(claims) {
      const payload = b64(claims);
      const protectedHeader = b64({ alg: 'RS256', kid });
      const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, utf8(`${protectedHeader}.${payload}`)));
      return JSON.stringify({ payload, signatures: [{ protected: protectedHeader, signature: base64UrlEncode(sig) }] });
    },
  };
}

/** Turns email on for the backend: GET /v1/app offers it, the scope holds `email:<scope>`, the chain lists the key. */
export function enableEmail(backend: FakeBackend, issuer: EmailIssuer): void {
  backend.app = { ...backend.app, loginMethods: ['google', 'email'], email: { aud: `email:${SCOPE}` } };
  backend.clientScopes.set(`email|email:${SCOPE}`, SCOPE);
  backend.emailKeys = [issuer.chainKey];
  backend.emailPolicy = { provider: 'email', signers: [{ id: 'hana', kids: [issuer.kid] }], required: 1, overlap_until_ms: null };
  // google-match: no email identity matches (case C) unless a test says otherwise.
  backend.googleMatch = () => ({ decision: 'none', googleHosted: true, linkable: true });
}

export function emailClaims(params: Record<string, unknown>, over: Record<string, unknown> = {}, nowMs = START_MS): Record<string, unknown> {
  const now = Math.floor(nowMs / 1000);
  return { iss: EMAIL_ISS, aud: `email:${SCOPE}`, sub: EMAIL_SUB, iat: now, exp: now + 600, nonce: params.nonce, jti: 'jti-email-1', ...over };
}

/** /login/email: the issuer's token, encrypted under the popup's relayKey, into the relay slot. */
export async function deliverEmailToken(tab: Tab, issuer: EmailIssuer, run: LoginRun, over: Record<string, unknown> = {}): Promise<string> {
  const token = await issuer.token(emailClaims(run.params, over, tab.browser.timers.now));
  await tab.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token });
  return token;
}

/** The test Google identity has its own opened wallet: a returning person (a new wallet never uses the split flow). */
export function returning(browser: Browser): Browser {
  browser.backend.opened.add(identityKeyHex(SCOPE, 'google', SUB));
  return browser;
}

/**
 * Waits until the tab's background persist (the share and record made after a login was reported, D79) has settled.
 * Tests that look at the record, the share or the next reload right after a login wait for it.
 */
export async function persisted(tab: Tab): Promise<void> {
  const session = (tab.vault as unknown as { session: { persist: { done: Promise<void> } | null } | null }).session;
  await session?.persist?.done;
}

/** A whole partner-mode login: hana_login, the popup's hello, the token through the relay; then its persist settles. */
export async function login(tab: Tab, g: Google, over: Record<string, unknown> = {}): Promise<{ reply: Reply; run: LoginRun; token: string }> {
  const pending = tab.request('hana_login');
  const run = await popupHello(tab);
  const token = await deliverToken(tab, g, run, over);
  const reply = await pending;
  await persisted(tab);
  return { reply, run, token };
}

export async function readyTab(browser: Browser, o: TabOptions = {}): Promise<Tab> {
  const tab = openTab(browser, o);
  tab.hello();
  await tab.ready();
  return tab;
}

/**
 * Waits until the launcher shows `label` (null: hidden) and the partner page has been told so: the vault sets its view
 * synchronously but the `ui` event crosses the port later, so a test that reads the events must wait for both.
 */
export async function waitLauncher(tab: Tab, label: string | null): Promise<void> {
  await tab.waitUntil(() => {
    if (tab.launcher.label !== label) return false;
    const ui = tab.events.filter((e) => e.event === 'ui').at(-1)?.data as { launcher: string; label: string } | undefined;
    return label === null ? ui === undefined || ui.launcher === 'hide' : ui?.launcher === 'show' && ui.label === label;
  }, `launcher ${label ?? 'hidden'}`);
}

// ---- the approval popup, as the auth page would run it ----

/** Clicks the launcher and connects the approval popup it opens. */
export function openApproval(tab: Tab, o: { takes?: boolean | 2 | 3 | readonly (2 | 3)[] } = {}): FakeWindow {
  tab.launcher.click();
  const popup = tab.opened.at(-1)!;
  // M5f: a current window says it takes the wide ownAddresses right before its hello; an older one doesn't. M6g: `3`,
  // a window that also takes a Solana deposit's details. M6h: a list, each said in that order (the window says 2, then 3).
  for (const own of takesOf(o.takes)) tab.dispatch({ data: { v: 1, t: 'hana:approve-takes', own }, origin: ENV.authOrigin, source: popup });
  tab.dispatch({ data: { v: 1, t: 'hana:approve-hello' }, origin: ENV.authOrigin, source: popup });
  return popup;
}

/**
 * An approval popup the partner page opened in the user's click (D99): `/approve?from=partner&v=…`, its opener the
 * partner window, saying hello to the vault.
 */
/** The hana:approve-takes a test window says before its hello, in order. */
const takesOf = (t: boolean | 2 | 3 | readonly (2 | 3)[] | undefined): readonly (2 | 3)[] => (Array.isArray(t) ? t : t === true ? [2] : t === 2 || t === 3 ? [t] : []);

export function partnerApproval(tab: Tab, opener: unknown = tab.parent, o: { takes?: boolean | 2 | 3 | readonly (2 | 3)[] } = {}): FakeWindow {
  const popup = new FakeWindow(`${ENV.authOrigin}/approve?from=partner&v=hana-vault-x`, 'hana-approve-p', 'popup,width=420,height=680', opener);
  for (const own of takesOf(o.takes)) tab.dispatch({ data: { v: 1, t: 'hana:approve-takes', own }, origin: ENV.authOrigin, source: popup });
  tab.dispatch({ data: { v: 1, t: 'hana:approve-hello' }, origin: ENV.authOrigin, source: popup });
  return popup;
}

export function approveDigest(m: Record<string, unknown>): Uint8Array {
  return approvalDigest({
    id: m.id as string,
    kind: m.kind as never,
    chain: m.chain as 'stellar' | 'evm',
    address: m.address as string,
    parentOrigin: m.parentOrigin as string,
    context: m.context as never,
    bytes: m.bytes as Uint8Array,
  });
}

export function answer(tab: Tab, popup: FakeWindow, m: Record<string, unknown>, approved: boolean, digest: Uint8Array = approveDigest(m)): void {
  tab.dispatch({ data: { v: 1, t: 'hana:approve-result', id: m.id, approved, digest }, origin: ENV.authOrigin, source: popup });
}

/** D1156: the three ways a request on show ends unapproved, and the `data.reason` each gives the SDK (0.9.0 on). */
export const REJECT_ENDS = [
  ['reject', 'rejected'],
  ['close', 'window_closed'],
  ['ttl', 'timed_out'],
] as const;
export type RejectEnd = (typeof REJECT_ENDS)[number][0];

/**
 * D1156: ends the request on show in `popup` (`m`) the way `end` says: Reject pressed, the window closed (the vault's
 * 0.5 s poll), or its 5 min reached.
 */
export function endUnapproved(tab: Tab, popup: FakeWindow, m: Record<string, unknown>, end: RejectEnd): void {
  if (end === 'reject') answer(tab, popup, m, false);
  else if (end === 'close') popup.closed = true;
  else tab.browser.timers.advance(5 * 60_000);
}

export function answerConsent(tab: Tab, popup: FakeWindow, m: Record<string, unknown>, allowed: boolean): void {
  const digest = consentDigest({ id: m.id as string, policyId: m.policyId as string, parentOrigin: m.parentOrigin as string, expiresAtMs: m.expiresAtMs as number });
  tab.dispatch({ data: { v: 1, t: 'hana:consent-result', id: m.id, allowed, digest }, origin: ENV.authOrigin, source: popup });
}

export const relayIdOf = relayIdFor;
export const sleepReal = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** For each `disconnect` the tab sent, the `disconnectReason` right before it (D695: `signed_out`), or null. */
export function disconnectedWith(tab: Tab): (string | null)[] {
  return tab.events.flatMap((e, i) => {
    if (e.event !== 'disconnect') return [];
    const before = tab.events[i - 1];
    return [before?.event === 'disconnectReason' ? (before.data as { reason: string }).reason : null];
  });
}

/** The `signedOut` and `revoked` broadcasts the browser's tabs sent about `shareId`, in order (D695). */
export function shareBroadcasts(browser: Browser, shareId: Uint8Array): string[] {
  return browser.bus.sent
    .map((m) => m.data as { t: string; shareId?: Uint8Array })
    .filter((m) => (m.t === 'signedOut' || m.t === 'revoked') && m.shareId !== undefined && bytesEqual(m.shareId, shareId))
    .map((m) => m.t);
}
