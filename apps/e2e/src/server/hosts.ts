// The two Hana page origins, served by apps/api's own page hosts (src/pages/host.ts) over the bundles src/build.ts
// built, exactly as the deployed vault and auth Workers serve them: the vault page is rendered per request by
// apps/api's handleVaultPage from D1 (frame-ancestors, CSP, inlined config), the auth pages get their per-page headers,
// and every other path is a static asset of that origin only.
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { PAGES_DIR } from '../build.ts';
import { e2eRelayer } from '../relayer-key.ts';
import { API_URL, AUTH_ORIGIN, E2E_ENV, ENV_NAME, ISSUER_URL, NEAR_RPC, NEAR_RPC_FALLBACK, VAULT_ORIGIN, e2eEvmSponsorVar } from '../stack.ts';
import type { ApiModules, Fetcher } from './api-modules.ts';
import type { D1Shim } from './d1.ts';
import type { Handler } from './http.ts';

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  // The brand's fonts and their licence (D426), as Cloudflare's assets binding types them.
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/** What Cloudflare's assets send for a file no rule names: asked for again on every load. */
export const ASSET_CACHE_DEFAULT = 'public, max-age=0, must-revalidate';
/** The assets root's rules file (D994, cut 8; packages/web scripts/build-auth-pages.ts writes the auth root's, build-vault.ts the vault root's). */
const HEADERS_FILE = '_headers';

/**
 * A `_headers` file's rules, in the one form the build writes: a path line with at most one `*` (which takes
 * anything, slashes included), then indented `Name: value` lines. Anything else throws: this stand-in must not
 * quietly read a rule another way than Cloudflare would.
 */
export function parseAssetHeaders(text: string): { path: string; headers: [string, string][] }[] {
  const rules: { path: string; headers: [string, string][] }[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const header = /^ {2}([A-Za-z-]+): (.+)$/u.exec(line);
    if (header) {
      const rule = rules.at(-1);
      if (!rule) throw new Error(`${HEADERS_FILE}: a header before any path`);
      rule.headers.push([header[1]!.toLowerCase(), header[2]!]);
    } else if (/^\/[A-Za-z0-9._/-]*(?:\*[A-Za-z0-9._/-]*)?$/u.test(line)) rules.push({ path: line, headers: [] });
    else throw new Error(`${HEADERS_FILE}: a line this stand-in can't read: ${JSON.stringify(line)}`);
  }
  return rules;
}

/** Whether a rule's path takes a request path. */
function ruleTakes(rule: string, path: string): boolean {
  if (!rule.includes('*')) return rule === path;
  const [head, tail] = rule.split('*') as [string, string];
  return path.length >= head.length + tail.length && path.startsWith(head) && path.endsWith(tail);
}

/**
 * A Workers static-assets binding over one directory: 200 with the file, or 404. As Cloudflare's: a file is sent with
 * ASSET_CACHE_DEFAULT unless the root's `_headers` names its path (read once, here), and `_headers` itself is never
 * served.
 */
export function assetsFetcher(root: string): Fetcher {
  let rules: ReturnType<typeof parseAssetHeaders> | null = null;
  const rulesNow = (): ReturnType<typeof parseAssetHeaders> => {
    if (rules) return rules;
    let text = '';
    try {
      text = readFileSync(join(root, HEADERS_FILE), 'utf8');
    } catch {
      // No rules file: every file gets the default.
    }
    rules = parseAssetHeaders(text);
    return rules;
  };
  return {
    async fetch(request: Request): Promise<Response> {
      const path = decodeURIComponent(new URL(request.url).pathname);
      const file = normalize(join(root, path));
      if (!file.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) return new Response('Not found', { status: 404 });
      if (path === `/${HEADERS_FILE}`) return new Response('Not found', { status: 404 });
      try {
        const body = await readFile(file);
        const headers = new Headers({ 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': ASSET_CACHE_DEFAULT });
        for (const rule of rulesNow()) if (ruleTakes(rule.path, path)) for (const [name, value] of rule.headers) headers.set(name, value);
        return new Response(body, { status: 200, headers });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    },
  };
}

/**
 * The env a pair of Hana page hosts serves: the stack's E2E_ENV by default, or live mode's LIVE_ENV. `nearRpc` is the
 * RPC the pages read (their CSP `connect-src`), as the env's manifest names it.
 */
export interface PagesEnv {
  envName: string;
  vaultOrigin: string;
  authOrigin: string;
  apiUrl: string;
  nearRpc: string;
  /** The env's `rpcFallback` (both pages' connect-src), when it has one. */
  nearRpcFallback?: string;
  /** The email issuer's origin (/login/email's connect-src), when the env has one. */
  emailIssuerUrl?: string;
  /** EVM_SPONSOR (the vault page's connect-src names the sponsored chains' RPC, D855), when the env has it. */
  evmSponsor?: string;
  /** EVM_PREVIEW_ORIGINS (/approve's connect-src names the preview's providers, D976), when the env switches it on. */
  evmPreviewOrigins?: string;
  /** PASSKEYS on (/login's connect-src names the API, piece 6-2), when the env has a passkey domain. */
  passkeys?: boolean;
  /** SOLANA_RPC_ORIGINS and SUI_GRAPHQL_ORIGINS (the vault page's connect-src), when the env has the chain's block. */
  solanaRpcOrigins?: readonly string[];
  suiGraphqlOrigins?: readonly string[];
}

// `passkeys`: E2E_ENV has a passkey domain (piece 6-3), so its /login may reach the login relay at the API, as a deploy
// of a manifest with a `passkey` block sets it (D1088: a whole passkey sign-in on this stack, the device's prompt played
// in the window: tests/passkey-instant-signin.spec.ts).
export const E2E_PAGES: PagesEnv = { envName: ENV_NAME, vaultOrigin: VAULT_ORIGIN, authOrigin: AUTH_ORIGIN, apiUrl: API_URL, nearRpc: NEAR_RPC, nearRpcFallback: NEAR_RPC_FALLBACK, emailIssuerUrl: ISSUER_URL, evmSponsor: e2eEvmSponsorVar(e2eRelayer().address), passkeys: E2E_ENV.passkey !== undefined };

export function vaultHost(api: ApiModules, d1: D1Shim, pages: PagesEnv = E2E_PAGES): Handler {
  // EMAIL_ISSUER_URL: the vault page's connect-src names the issuer (the vault calls google-match, batch 8b).
  const apiEnv = {
    DB: d1,
    ENV_NAME: pages.envName,
    // The manifest's network: the vault page inlines the mainnet demo (D428) only on testnet.
    NETWORK: 'testnet',
    API_URL: pages.apiUrl,
    NEAR_RPC: pages.nearRpc,
    ...(pages.nearRpcFallback ? { NEAR_RPC_FALLBACK: pages.nearRpcFallback } : {}),
    VAULT_ORIGIN: pages.vaultOrigin,
    ...(pages.emailIssuerUrl ? { EMAIL_ISSUER_URL: pages.emailIssuerUrl } : {}),
    ...(pages.evmSponsor ? { EVM_SPONSOR: pages.evmSponsor } : {}),
    ...(pages.solanaRpcOrigins ? { SOLANA_RPC_ORIGINS: JSON.stringify(pages.solanaRpcOrigins) } : {}),
    ...(pages.suiGraphqlOrigins ? { SUI_GRAPHQL_ORIGINS: JSON.stringify(pages.suiGraphqlOrigins) } : {}),
  };
  let n = 0;
  const env = {
    VAULT_ORIGIN: pages.vaultOrigin,
    ASSETS: assetsFetcher(join(PAGES_DIR, pages.envName, 'vault')),
    API: { fetch: (request: Request) => api.handleVaultPage(request, apiEnv, `rq_vault_${(n += 1)}`) },
  };
  return (request) => api.handleVaultHost(request, env);
}

export function authHost(api: ApiModules, pages: PagesEnv = E2E_PAGES): Handler {
  const env = {
    AUTH_ORIGIN: pages.authOrigin,
    API_URL: pages.apiUrl,
    NEAR_RPC: pages.nearRpc,
    ...(pages.nearRpcFallback ? { NEAR_RPC_FALLBACK: pages.nearRpcFallback } : {}),
    ...(pages.emailIssuerUrl ? { EMAIL_ISSUER_URL: pages.emailIssuerUrl } : {}),
    ...(pages.evmPreviewOrigins ? { EVM_PREVIEW_ORIGINS: pages.evmPreviewOrigins } : {}),
    ...(pages.passkeys ? { PASSKEYS: 'on' } : {}),
    // As scripts/pages-wrangler.ts sets it: the e2e env is a dev env on testnet.
    MAINNET_DEMO_BALANCE: '1',
    ASSETS: assetsFetcher(join(PAGES_DIR, pages.envName, 'auth')),
  };
  return (request) => api.handleAuthHost(request, env);
}
