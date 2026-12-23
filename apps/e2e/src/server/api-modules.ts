// The API Worker's own code that the local stack runs unchanged (apps/api/src): the Worker itself (routing, the app
// gate and origin rule, GET /v1/app, the vault endpoints, the login relay and its Durable Object), the vault page
// renderer and the two page hosts, and EVM gas sponsorship's routes with the real relayer object over the mocked EVM
// chain (partner.ts MockEvm). So the suite checks the real wire format, CORS, frame-ancestors, CSP and page headers,
// not a copy of them. Only POST /v1/login and /v1/derive are mocked (api.ts): they need the NEAR relayer and the MPC.
//
// They are loaded at runtime (tsx compiles them) through a computed specifier, so this package's typecheck doesn't pull
// the Worker sources and their Cloudflare types in; the interfaces below are the slice of their exports used here.
import { registerCloudflareModule } from './workers.ts';

/** apps/api/src/apps.ts App. */
export interface ApiApp {
  id: string;
  name: string;
  scope_id: string;
  publishable_key: string;
  status: string;
  suspended_by: number;
  environment: 'test' | 'live';
  google_web_client_id: string | null;
  scope_conflict: boolean;
  /** Migration 0030 (D919): 'scope' or 'app'. */
  user_ids: string;
  origins: string[];
}

/** What apps/api reads from D1 (see d1.ts). */
export interface D1Like {
  prepare(sql: string): unknown;
}

/** The part of a Workers `Fetcher` the hosts call. */
export interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

/** apps/api/src/env.ts Env, as the stack fills it (api.ts). */
export type ApiEnv = Record<string, unknown>;

/** apps/api/src/handlers.ts Ctx: the request's log context; `cors` is what its answers carry. */
export interface ApiCtx {
  cors: Record<string, string>;
  /** handlers.ts Ctx.exposeTimings: a pk_test_ app's success carries the request's own timings. */
  exposeTimings?: boolean;
}

/** apps/api/src/handlers.ts Gate. */
export type ApiGate = { ok: true; app: ApiApp } | { ok: false; response: Response };

export interface ExecutionContextLike {
  waitUntil(p: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface ApiModules {
  /** apps/api/src/index.ts: the Worker. */
  worker: { fetch(request: Request, env: ApiEnv, ctx: ExecutionContextLike): Promise<Response> };
  /** apps/api/src/login-relay.ts: the relay's Durable Object class. */
  LoginRelay: new (state: unknown, env: unknown) => object;
  /** apps/api/src/evm-relayer.ts: the EVM sponsorship relayer's Durable Object class (D851). */
  EvmRelayer: new (state: unknown, env: unknown) => object;
  /** apps/api/src/handlers.ts: what every app endpoint runs first (key, origin rule, rate limits). */
  appGate(request: Request, env: ApiEnv, ctx: ApiCtx, kind: 'relay' | 'config'): Promise<ApiGate>;
  newCtx(env: ApiEnv, requestId: string, endpoint: string, request?: Request): ApiCtx;
  /** A JSON answer with the request's CORS and request id, logged as the Worker logs it. */
  done(ctx: ApiCtx, status: number, body: Record<string, unknown>): Response;
  getAppByKey(db: D1Like, publishableKey: string): Promise<ApiApp | null>;
  /** apps/api/src/claims.ts: the ID token's first claim outside the allow-list (`token_has_pii`), or null. */
  disallowedClaim(jwt: string): string | null;
  /**
   * apps/api/src/directory/store.ts: the Support ID the Worker's /v1/login and /v1/sessions answer with (C15), the short
   * form of the `sub` the app's identity tokens carry (D919: the scope's for a 'scope' app, its own for an 'app' app);
   * undefined without the env's keys.
   */
  sessionSupportId(env: ApiEnv, app: { id: string; scope_id: string; user_ids: string }, root: { provider: string; sub: string }): Promise<string | undefined>;
  /** apps/api/src/one-wallet.ts: the check before a login that would open a wallet, and what a refused one is answered. */
  NewWalletAttempt: new (env: ApiEnv, exec: ExecutionContextLike, at: { requestId: string; endpoint: string; appId: string; scopeId: string }, switchRead: Promise<{ ok: true; value: unknown }>, ask: Record<string, unknown>) => NewWalletAttempt;
  newWalletRefusal(v: { open: false; reason: string }): { status: number; body: Record<string, unknown>; headers: Record<string, string> };
  readSwitch(env: ApiEnv, scopeId: string): Promise<unknown>;
  /** apps/api/src/origins.ts: the hosts the origin rule treats as loopback (pk_test_ keys in dev envs only). */
  isLoopbackOrigin(origin: string): boolean;
  /** apps/api/src/vault/page.ts: GET {vaultOrigin}/vault?pk=… */
  handleVaultPage(request: Request, env: ApiEnv, requestId: string): Promise<Response>;
  /** apps/api/src/pages/host.ts: the vault and auth origins' Workers. */
  handleVaultHost(request: Request, env: { VAULT_ORIGIN: string; ASSETS: Fetcher; API: Fetcher }): Promise<Response>;
  handleAuthHost(request: Request, env: { AUTH_ORIGIN: string; API_URL: string; NEAR_RPC: string; EMAIL_ISSUER_URL?: string; ASSETS: Fetcher }): Promise<Response>;
  /** apps/api/src/fingerprints/settings.ts: forgets the wallet record's cached read of the env's switch (D982). */
  clearInstantSigninCache(): void;
  /** apps/api/src/views.ts: forgets this isolate's cached views of a scope (its clients changed on the mocked chain). */
  forgetScope(scopeId: string): void;
  /** apps/api/src/mainnet-demo-prices.ts: forgets the isolate's live prices and its refresh gate (`keepCache`: not the cached entry). */
  clearMainnetDemoPrices(o?: { keepCache?: boolean }): Promise<void>;
}

/** The part of apps/api's NewWalletAttempt the mocked login uses. */
export interface NewWalletAttempt {
  readonly verdict: Promise<{ open: true } | { open: false; reason: string }>;
  sent(relayed: Promise<{ ok: boolean; neverSent?: boolean }>, walletOpened: (r: { ok: boolean }) => boolean): void;
  abandon(): void;
}

const API_SRC = new URL('../../../api/src/', import.meta.url);

const load = async <T>(path: string): Promise<T> => (await import(new URL(path, API_SRC).href)) as T;

export async function loadApiModules(): Promise<ApiModules> {
  // The Worker's Durable Object classes extend `cloudflare:workers`' DurableObject.
  registerCloudflareModule();
  const [index, handlers, apps, origins, page, host, claims, directory] = await Promise.all([
    load<{ default: ApiModules['worker']; LoginRelay: ApiModules['LoginRelay']; EvmRelayer: ApiModules['EvmRelayer'] }>('index.ts'),
    load<Pick<ApiModules, 'appGate' | 'newCtx' | 'done'>>('handlers.ts'),
    load<Pick<ApiModules, 'getAppByKey'>>('apps.ts'),
    load<Pick<ApiModules, 'isLoopbackOrigin'>>('origins.ts'),
    load<Pick<ApiModules, 'handleVaultPage'>>('vault/page.ts'),
    load<Pick<ApiModules, 'handleVaultHost' | 'handleAuthHost'>>('pages/host.ts'),
    load<Pick<ApiModules, 'disallowedClaim'>>('claims.ts'),
    load<Pick<ApiModules, 'sessionSupportId'>>('directory/store.ts'),
  ]);
  const oneWallet = await load<Pick<ApiModules, 'NewWalletAttempt' | 'newWalletRefusal' | 'readSwitch'>>('one-wallet.ts');
  const settings = await load<Pick<ApiModules, 'clearInstantSigninCache'>>('fingerprints/settings.ts');
  const views = await load<Pick<ApiModules, 'forgetScope'>>('views.ts');
  const prices = await load<Pick<ApiModules, 'clearMainnetDemoPrices'>>('mainnet-demo-prices.ts');
  return {
    worker: index.default,
    LoginRelay: index.LoginRelay,
    EvmRelayer: index.EvmRelayer,
    appGate: handlers.appGate,
    newCtx: handlers.newCtx,
    done: handlers.done,
    getAppByKey: apps.getAppByKey,
    isLoopbackOrigin: origins.isLoopbackOrigin,
    disallowedClaim: claims.disallowedClaim,
    sessionSupportId: directory.sessionSupportId,
    handleVaultPage: page.handleVaultPage,
    handleVaultHost: host.handleVaultHost,
    handleAuthHost: host.handleAuthHost,
    clearInstantSigninCache: settings.clearInstantSigninCache,
    NewWalletAttempt: oneWallet.NewWalletAttempt,
    newWalletRefusal: oneWallet.newWalletRefusal,
    readSwitch: oneWallet.readSwitch,
    forgetScope: views.forgetScope,
    clearMainnetDemoPrices: prices.clearMainnetDemoPrices,
  };
}
