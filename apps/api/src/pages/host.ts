// Thin Workers for the two Hana page origins, for envs whose origins can't be routes on the API Worker (sandbox-dev on
// workers.dev; docs/batch-b-spec.md "Order of work" step 0). One Worker per origin, each deployed with only that
// origin's built pages as its static-assets binding (`packages/web/dist/pages/<env>/vault` or `/auth`, see
// scripts/pages-wrangler.ts), so neither origin can serve the other's pages:
//
// - vaultOrigin: `GET /vault` goes to the API Worker through the `API` service binding with the request unchanged (its
//   URL keeps the vault origin, which vault/page.ts checks), so the page is rendered there per request with the app's
//   D1 config inlined and its `frame-ancestors`. The API names the vault's script by its fixed address (`/vault.js`);
//   this Worker, which alone holds the build's files, writes the tag of the build's own module in its place: its
//   content-hashed name and its integrity value, read from the pointer the build left at `/vault.js` (D994's vault
//   change, 2026-12-09; `vaultPage` below). Every other path is a static asset (the module, the pointer).
// - authOrigin: `/login`, `/login/email`, `/login/callback`, `/approve`, `/export`, `/share-email`, `/home`, `/home/callback`,
//   `/email/unlock` and `/email/confirm` (D866) are the built HTML files (`<path>.html`), served
//   with each page's CSP and headers (their `script-src` allows the one inline script by its hash, AUTH_SCRIPT_HASH,
//   D1118). Every other path is a static asset.
//
// - both: `GET /.well-known/hana-build` is `{"build": <id> | null}`, the build id the Worker was deployed with
//   (HANA_BUILD, ../build.ts, D384), for `deploy-check`; the bundles carry their own (the first line of the vault's
//   module and of the pointer at `/vault.js`, the auth pages' `<meta name="hana-build">`).
//
// Nothing else is served: no other path reaches the API (so `{vaultOrigin}/v1/*` is not the API), HTML files are never
// served under their own names (only on their page route, with its headers), a request on any other host (a preview
// URL) gets 404, and only GET and HEAD are allowed.
import { MAINNET_DEMO_BALANCE_ORIGINS } from '@hana-id/core/demo-config';
import { BUILD_PATH, VAULT_POINTER_LIMIT, type VaultScriptRef, deployedBuild, parseVaultPointer } from '../build.ts';
import { log } from '../log.ts';
import { BASE_CSP, GOOGLE_CERTS_ORIGIN, PASSKEY_GET_POLICY, PASSKEY_PAGE_POLICY, VAULT_PAGE_PATH, VAULT_SCRIPT_PATH, VAULT_SCRIPT_TAG, nearSpareOrigins, originOf, pageHeaders } from '../vault/page.ts';

/** The vault origin's Worker (wrangler.vault.jsonc). */
export interface VaultHostEnv {
  /** Manifest `vaultOrigin`: the only origin this Worker answers on. */
  VAULT_ORIGIN: string;
  /** Static assets: packages/web/dist/pages/<env>/vault. */
  ASSETS: Fetcher;
  /** Service binding to the API Worker, which renders `/vault`. */
  API: Fetcher;
  /** The build id, set only by the `deploy:pages` script (../build.ts); served at BUILD_PATH. */
  HANA_BUILD?: string;
}

/** The auth origin's Worker (wrangler.auth.jsonc). */
export interface AuthHostEnv {
  /** Manifest `authOrigin`: the only origin this Worker answers on. */
  AUTH_ORIGIN: string;
  /** Manifest `apiUrl` and `rpc` (and `rpcFallback` when set), for the pages' CSP `connect-src`. */
  API_URL: string;
  NEAR_RPC: string;
  NEAR_RPC_FALLBACK?: string;
  /** Manifest `rpcFallbackSpares` (a JSON array of URLs): the export and home pages' later second providers, in their connect-src. */
  NEAR_RPC_FALLBACK_SPARES?: string;
  /**
   * Email login (manifest `emailIssuer`, D230): the issuer's origin, `/login/email`'s only connect-src besides the API.
   * Unset: that page gets the API alone (it then stops at once, as its build does).
   */
  EMAIL_ISSUER_URL?: string;
  /**
   * Batch C11: manifest `files.origin`, where app logos live; the logo pages' (AUTH_LOGO_PATHS) only `img-src` besides
   * 'self' and data:. Unset in an env without the dashboard blocks.
   */
  FILES_ORIGIN?: string;
  /**
   * The mainnet demo (D428, D429): '1' in a dev env on testnet only (scripts/pages-wrangler.ts), where `/approve` may
   * read a demo wallet's balance from Hana's pinned public endpoints (core MAINNET_DEMO_BALANCE_ORIGINS: Base, Arbitrum,
   * Stellar, and Sonic's pair, Sonic Labs and PublicNode), as the build's meta policy says. Unset: `/approve` fetches nothing.
   */
  MAINNET_DEMO_BALANCE?: string;
  /**
   * The EVM transaction preview (D976 phase 2, manifest `evm.preview`) and the Solana and Sui test runs (their phase
   * 2, manifest `solana.preview` and `sui.preview`; M2b: and `solana.mainnet.preview`, `sui.mainnet.preview`): their providers' origins together, sorted, each once, separated by
   * one space (scripts/pages-wrangler.ts `previewOriginsVar`, packages/env `evmPreviewOrigins`, `solanaPreviewOrigins`
   * and `suiPreviewOrigins`), which
   * `/approve` may ask, as the build's meta policy says. Unset: both switches are off and `/approve` gets no such origin. A value that isn't such a list is left out
   * whole (logged): the page then has the stricter policy and its preview can't reach a provider (the quiet line).
   */
  EVM_PREVIEW_ORIGINS?: string;
  /**
   * Passkey sign-in (the manifest's `passkey` block, docs/passkey-spec.md piece 6-2): `"on"` gives `/login` the API in
   * its connect-src (it relays a passkey's answer and reads the vault's notices through the login relay), as the
   * build's meta policy does. Anything else: `/login` fetches nothing, as before.
   */
  PASSKEYS?: string;
  /** Static assets: packages/web/dist/pages/<env>/auth. */
  ASSETS: Fetcher;
  /** The build id, set only by the `deploy:pages` script (../build.ts); served at BUILD_PATH. */
  HANA_BUILD?: string;
}

/**
 * D1118: the CSP source of the auth pages' one inline script, the load watcher (packages/web src/auth/load-watch.ts
 * LOAD_WATCH_JS, written into every page by its build): `'sha256-…'` of its bytes. Added to every auth page's
 * `script-src`, and to nothing else (the vault page, the error pages and the assets keep `script-src 'self'`). It must
 * equal packages/web's LOAD_WATCH_HASH, which the build's meta policy carries: a browser enforces both policies, so a
 * page whose header lacked it would run no watcher. test/pages-host.test.ts hashes the watcher's text and pins the two.
 * The page and this header deploy together (one Worker serves both), so a change to the watcher changes both at once.
 */
export const AUTH_SCRIPT_HASH = "'sha256-1UjRiGuQzNiuJjJAUxU42bdFV95VoNCzVUcOtN8XZRM='";

/** Google's tokeninfo, which the callback page calls under token_first (packages/web auth/google.ts). */
export const GOOGLE_TOKENINFO_ORIGIN = 'https://oauth2.googleapis.com';

/** Each auth page's directives on top of the base policy (docs/batch-b-spec.md "Origins and pages"). */
/** `origins.rpc` is the NEAR RPC origin, or the primary and fallback origins separated by a space. */
export function authPageDirectives(pathname: string, origins: { api: string; rpc: string; emailIssuer?: string | null; demoBalance?: boolean; preview?: readonly string[]; passkeys?: boolean }): string[] | null {
  switch (pathname) {
    case '/login/callback':
      // token_first (D270): the callback asks Google's tokeninfo for the access token's `sub`, in an env with an email
      // issuer only, and sends that issuer its head start (packages/web auth/google-seen.ts). packages/web
      // src/auth/pages.ts's meta policy lists the same: a browser enforces both.
      return ["frame-ancestors 'none'", `connect-src ${origins.api}${origins.emailIssuer ? ` ${GOOGLE_TOKENINFO_ORIGIN} ${origins.emailIssuer}` : ''}`];
    case '/login/email':
      // The email step (build plan batch 8a): the issuer's start, resend and verify, and the relay write to the API.
      return ["frame-ancestors 'none'", `connect-src ${origins.emailIssuer ? `${origins.emailIssuer} ` : ''}${origins.api}`];
    // The login popup fetches nothing (D77); with passkeys on, the login relay at the API (piece 6-2).
    case '/login':
      return origins.passkeys ? ["frame-ancestors 'none'", `connect-src ${origins.api}`] : ["frame-ancestors 'none'"];
    // The approval popup decodes and renders what the vault sent; in a dev testnet env it may also read a mainnet demo
    // wallet's balance from Hana's pinned endpoints (Sonic's pair among them), and with the EVM transaction preview on
    // ask its providers (packages/web src/auth/pages.ts lists the same, in the same order).
    case '/approve': {
      const connect = [...new Set([...(origins.demoBalance ? MAINNET_DEMO_BALANCE_ORIGINS : []), ...(origins.preview ?? [])])];
      return connect.length > 0 ? ["frame-ancestors 'none'", `connect-src ${connect.join(' ')}`] : ["frame-ancestors 'none'"];
    }
    case '/export':
      return ["frame-ancestors 'none'", `connect-src ${origins.api} ${origins.rpc} ${GOOGLE_CERTS_ORIGIN}`];
    case '/share-email':
      // D411: the email sharing sheet reads the sealed address from the API's preview endpoint; nothing else.
      return ["frame-ancestors 'none'", `connect-src ${origins.api}`];
    case '/home':
      // Hana Home (docs/hana-home-spec.md "Pages and packages"): the API (`/v1/home/*`, the login relay's read) and
      // Google's JWKS for its own token check, and the NEAR RPC origins, read only when the user opens a wallet there
      // (the app's registration, the path on both providers, a lost outcome) or presses "Show ways to sign in" on an
      // app's page (D874: `get_identity` and `get_account` on both providers): the export window's list, plus the email
      // issuer for its email sign-in (H10) in an env that has one.
      return ["frame-ancestors 'none'", `connect-src ${origins.api} ${origins.rpc} ${GOOGLE_CERTS_ORIGIN}${origins.emailIssuer ? ` ${origins.emailIssuer}` : ''}`];
    case '/home/callback':
      // The exit Google client's only redirect (D491): the relay write to the API, nothing else.
      return ["frame-ancestors 'none'", `connect-src ${origins.api}`];
    case '/email/unlock':
    case '/email/confirm':
      // D866: the support pages press one issuer endpoint, nothing else; without an issuer they fetch nothing (and say
      // something went wrong). packages/web src/auth/pages.ts lists the same.
      return origins.emailIssuer ? ["frame-ancestors 'none'", `connect-src ${origins.emailIssuer}`] : ["frame-ancestors 'none'"];
    default:
      return null;
  }
}

/**
 * The auth pages that show the app's name and so its logo (batch C11): their `img-src` adds FILES_ORIGIN. packages/web
 * src/auth/pages.ts LOGO_PAGES lists the same pages for the meta policy: a browser enforces both, so they must agree.
 * The callback shows no app and loads no image from elsewhere. Hana Home lists apps with their logos.
 */
export const AUTH_LOGO_PATHS: readonly string[] = ['/login', '/login/email', '/approve', '/export', '/share-email', '/home'];

/** The auth pages' routes; each is served from the built file `<route>.html`. */
export const AUTH_PAGE_PATHS = ['/login', '/login/email', '/login/callback', '/approve', '/export', '/share-email', '/home', '/home/callback', '/email/unlock', '/email/confirm'] as const;

/**
 * Headers one page gets beyond the policy. Hana Home (D558): `Cross-Origin-Opener-Policy: same-origin-allow-popups`, so a
 * page on another origin that opened `/home` keeps no handle on it (it can't navigate it or read whether it closed),
 * while the sign-in child `/home` itself opens keeps its opener. No other auth page sends COOP: the login, approval and
 * export windows are opened by the partner page or the vault and must stay reachable from them.
 */
export const AUTH_PAGE_HEADERS: Readonly<Record<string, Record<string, string>>> = Object.freeze({
  // Passkey piece 6-1: the three pages a passkey is asked for in (the sign-in window, Home, the export window) allow
  // WebAuthn for their own origin; every other page keeps pageHeaders' `()` for both.
  '/login': { 'permissions-policy': PASSKEY_PAGE_POLICY },
  // Piece 6-4: the follow-up mode's passkey prompt for a later backup (`get()` only; it never makes a passkey).
  '/login/email': { 'permissions-policy': PASSKEY_GET_POLICY },
  '/export': { 'permissions-policy': PASSKEY_PAGE_POLICY },
  '/home': { 'cross-origin-opener-policy': 'same-origin-allow-popups', 'permissions-policy': PASSKEY_PAGE_POLICY },
});

const ERROR_HTML = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Journear Passport</title></head><body></body></html>\n';

/** Headers of every response that isn't a page or an asset: nothing to run, frame or sniff. */
function plainHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'content-type': 'text/plain; charset=utf-8',
    'content-security-policy': [...BASE_CSP, "frame-ancestors 'none'"].join('; '),
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    ...extra,
  };
}

const notFound = (head: boolean): Response => new Response(head ? null : 'Not found\n', { status: 404, headers: plainHeaders() });

const methodNotAllowed = (): Response => new Response('Method not allowed\n', { status: 405, headers: plainHeaders({ allow: 'GET, HEAD' }) });

/** 503 page (no config script, framed nowhere): the vault script finds no config, so the SDK raises `vault_unavailable`. */
const unavailable = (head: boolean): Response =>
  new Response(head ? null : ERROR_HTML, { status: 503, headers: pageHeaders(["frame-ancestors 'none'"]) });

/**
 * The policy of every static asset: should one ever be opened as a document (an SVG, XML or XHTML file in the build,
 * opened directly or framed), it runs nothing, loads nothing and can't be framed. Browsers don't apply a response's
 * CSP to the scripts and styles a page loads, so the pages' own bundles are unaffected (a Web Worker script would be:
 * none is built).
 */
export const ASSET_CSP = "default-src 'none'; frame-ancestors 'none'; sandbox";

/**
 * A static asset (scripts, styles, images) as the assets binding has it, plus ASSET_CSP, `nosniff`, `no-referrer`
 * and a same-origin CORP (only the origin's own pages load them). HTML is refused: pages exist only on their routes.
 */
/**
 * No Hana origin ever sets a cookie: whatever a binding answers (the assets binding, the API Worker behind /vault),
 * a `Set-Cookie` header is dropped before the response leaves the page Worker.
 */
export function withoutCookies(res: Response): Response {
  if (!res.headers.has('set-cookie')) return res;
  const headers = new Headers(res.headers);
  headers.delete('set-cookie');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function staticAsset(request: Request, assets: Fetcher, head: boolean): Promise<Response> {
  if (new URL(request.url).pathname.toLowerCase().endsWith('.html')) return notFound(head);
  const res = await assets.fetch(request);
  // 304 answers a conditional request for an asset already in the browser's cache.
  if (res.status !== 200 && res.status !== 304) {
    await res.body?.cancel();
    return notFound(head);
  }
  if (/^\s*text\/html\b/iu.test(res.headers.get('content-type') ?? '')) {
    await res.body?.cancel();
    return notFound(head);
  }
  if (head) await res.body?.cancel();
  const headers = new Headers(res.headers);
  headers.delete('set-cookie');
  headers.set('content-security-policy', ASSET_CSP);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('cross-origin-resource-policy', 'same-origin');
  return new Response(head ? null : res.body, { status: res.status, headers });
}

/** BUILD_PATH: the Worker's build id as JSON, uncached, with the headers of a response that runs nothing. */
function buildResponse(value: string | undefined, head: boolean): Response {
  return new Response(head ? null : `${JSON.stringify({ build: deployedBuild(value) })}\n`, { status: 200, headers: plainHeaders({ 'content-type': 'application/json; charset=utf-8' }) });
}

/** Common gate: only the configured origin, only GET and HEAD. Returns the refusal, or null to go on. */
function gate(request: Request, origin: string): Response | null {
  const head = request.method === 'HEAD';
  if (new URL(request.url).origin !== origin) return notFound(head);
  if (request.method !== 'GET' && !head) return methodNotAllowed();
  return null;
}

/**
 * What the build's pointer at `/vault.js` names (D994's vault change): the vault's one module, by its content-hashed
 * path and its integrity value, both of the builds' own shapes or nothing (`parseVaultPointer`). Read from this
 * Worker's own assets, which are deployed with it as one version, so the page names a file of this version's build.
 * The browser's request for that file is a second request: while a deploy of this Worker spreads across Cloudflare
 * it can land on the other version, which has no file of that name (a 404, never kept: the vault does not start for
 * that one load, a reload fixes it; docs/security.md "The vault's script"). Never throws: null when there is no pointer (nothing built, or a build from before the change).
 */
export async function vaultScriptRef(assets: Fetcher, origin: string): Promise<VaultScriptRef | null> {
  try {
    const res = await assets.fetch(new Request(new URL(VAULT_SCRIPT_PATH, origin), { method: 'GET' }));
    if (res.status !== 200) {
      await res.body?.cancel();
      return null;
    }
    const text = await res.text();
    return text.length > VAULT_POINTER_LIMIT ? null : parseVaultPointer(text);
  } catch {
    return null;
  }
}

/** The vault page's script tag for the build's module. Both values were checked by `parseVaultPointer`. */
export const vaultScriptTag = (ref: VaultScriptRef): string => `<script type="module" src="${ref.path}" integrity="${ref.integrity}"></script>`;

/**
 * The API's vault page with its script tag written for this build's module. Only a 200 page is touched; any other
 * answer (403 unknown app, 503) is passed on as it is: it has no script. The API's tag (VAULT_SCRIPT_TAG) must be
 * there exactly once: the inlined config can't contain it (`jsonForHtml` escapes `<` and `>`), so anything else is
 * not the page this Worker knows, and is refused (503, no config, as when the API can't be reached) rather than
 * served with a script tag nobody checked. Without a pointer the page is refused the same way: `/vault.js` runs
 * nothing, so the page could do nothing anyway. Every header of the API's answer is kept (its CSP unchanged: the
 * module is same-origin, `script-src 'self'`); only the body's length changes.
 */
async function vaultPage(res: Response, ref: VaultScriptRef | null, head: boolean): Promise<Response> {
  if (res.status !== 200) return withoutCookies(res);
  const refuse = (code: string): Response => {
    log({ event: 'vault_host', endpoint: VAULT_PAGE_PATH, outcome: 'error', status: 503, code }, 'error');
    return unavailable(head);
  };
  if (!ref) {
    await res.body?.cancel();
    return refuse('script_missing');
  }
  if (head) return withoutCookies(res);
  const html = await res.text();
  const parts = html.split(VAULT_SCRIPT_TAG);
  if (parts.length !== 2) return refuse('page_unexpected');
  const headers = new Headers(res.headers);
  headers.delete('set-cookie');
  headers.delete('content-length');
  return new Response(`${parts[0]}${vaultScriptTag(ref)}${parts[1]}`, { status: 200, headers });
}

export async function handleVaultHost(request: Request, env: VaultHostEnv): Promise<Response> {
  const refused = gate(request, env.VAULT_ORIGIN);
  if (refused) return refused;
  const head = request.method === 'HEAD';
  const { pathname } = new URL(request.url);
  if (pathname === BUILD_PATH) return buildResponse(env.HANA_BUILD, head);
  if (pathname === VAULT_PAGE_PATH) {
    // Side by side: the pointer is this Worker's own file and never throws, so the page waits for the API alone.
    const pointer = vaultScriptRef(env.ASSETS, env.VAULT_ORIGIN);
    let res: Response;
    try {
      res = await env.API.fetch(request);
    } catch {
      await pointer;
      log({ event: 'vault_host', endpoint: VAULT_PAGE_PATH, outcome: 'error', status: 503, code: 'api_unavailable' }, 'error');
      return unavailable(head);
    }
    return vaultPage(res, await pointer, head);
  }
  return staticAsset(request, env.ASSETS, head);
}

export async function handleAuthHost(request: Request, env: AuthHostEnv): Promise<Response> {
  const refused = gate(request, env.AUTH_ORIGIN);
  if (refused) return refused;
  const head = request.method === 'HEAD';
  const url = new URL(request.url);
  if (url.pathname === BUILD_PATH) return buildResponse(env.HANA_BUILD, head);
  if (!(AUTH_PAGE_PATHS as readonly string[]).includes(url.pathname)) return staticAsset(request, env.ASSETS, head);
  const api = originOf(env.API_URL);
  const primary = originOf(env.NEAR_RPC);
  const fallback = env.NEAR_RPC_FALLBACK ? originOf(env.NEAR_RPC_FALLBACK) : null;
  // The export window falls back to rpcFallback when the primary fails (Q9): both are in its connect-src; and its
  // two-provider reads ask the spares after rpcFallback when it fails, so they are too (beside rpcFallback only).
  const spares = nearSpareOrigins(env.NEAR_RPC_FALLBACK_SPARES);
  const rpc = primary && (!env.NEAR_RPC_FALLBACK || fallback) && spares !== null ? [...new Set([primary, ...(fallback ? [fallback, ...spares] : [])])].join(' ') : null;
  const emailIssuer = env.EMAIL_ISSUER_URL ? originOf(env.EMAIL_ISSUER_URL) : null;
  // A malformed EMAIL_ISSUER_URL breaks only the email step's page (never a looser policy there). Hana Home is served
  // without the issuer's origin (its email sign-in then can't reach the issuer and says so; Google sign-in works); the
  // other pages don't use it.
  const issuerBroken = url.pathname === '/login/email' && !!env.EMAIL_ISSUER_URL && !emailIssuer;
  const preview = url.pathname === '/approve' ? previewOrigins(env.EVM_PREVIEW_ORIGINS) : [];
  const directives = api && rpc && !issuerBroken ? authPageDirectives(url.pathname, { api, rpc, emailIssuer, demoBalance: env.MAINNET_DEMO_BALANCE === '1', preview, passkeys: env.PASSKEYS === 'on' }) : null;
  if (!directives) {
    log({ event: 'auth_page', endpoint: url.pathname, outcome: 'error', status: 503, code: 'misconfigured' }, 'error');
    return unavailable(head);
  }
  // Only the file's bytes are taken from the binding: the headers are this page's, whatever the build shipped.
  const asset = await env.ASSETS.fetch(new Request(new URL(`${url.pathname}.html`, url.origin), { method: 'GET' }));
  if (asset.status !== 200) {
    await asset.body?.cancel();
    log({ event: 'auth_page', endpoint: url.pathname, outcome: 'error', status: 503, code: 'page_missing' }, 'error');
    return unavailable(head);
  }
  if (head) await asset.body?.cancel();
  return new Response(head ? null : asset.body, { status: 200, headers: pageHeaders(directives, AUTH_PAGE_HEADERS[url.pathname] ?? {}, logoImgOrigins(url.pathname, env.FILES_ORIGIN), [AUTH_SCRIPT_HASH]) });
}

/**
 * EVM_PREVIEW_ORIGINS as a list (D976 phase 2): https origins (http only on a loopback host, for the local e2e stack),
 * each written exactly as its origin, sorted, each once. Unset or empty: none (the switch is off). Anything else is left
 * out whole and logged: the page gets the stricter policy (never a looser one), and its preview can't reach a provider.
 */
export function previewOrigins(value: string | undefined): string[] {
  if (value === undefined || value === '') return [];
  const list = value.split(' ');
  const ok = list.every((o) => {
    try {
      const u = new URL(o);
      return u.origin === o && (u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')));
    } catch {
      return false;
    }
  });
  const sorted = [...new Set(list)].sort();
  if (ok && sorted.length === list.length && sorted.every((o, i) => o === list[i])) return list;
  log({ event: 'auth_page', endpoint: '/approve', outcome: 'error', status: 200, code: 'preview_origins_misconfigured' }, 'error');
  return [];
}

/**
 * The files origin for a logo page's `img-src`, or none. A FILES_ORIGIN that isn't an origin is left out (and logged):
 * the page then shows no logo but still works, with the stricter policy, never a looser one.
 */
function logoImgOrigins(pathname: string, filesOrigin: string | undefined): string[] {
  if (!filesOrigin || !AUTH_LOGO_PATHS.includes(pathname)) return [];
  const origin = originOf(filesOrigin);
  if (!origin) {
    log({ event: 'auth_page', endpoint: pathname, outcome: 'error', status: 200, code: 'files_origin_misconfigured' }, 'error');
    return [];
  }
  return [origin];
}
