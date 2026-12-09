// The two Hana page origins, served by apps/api's own page hosts (src/pages/host.ts) over the bundles src/build.ts
// built, exactly as the deployed vault and auth Workers serve them: the vault page is rendered per request by
// apps/api's handleVaultPage from D1 (frame-ancestors, CSP, inlined config), the auth pages get their per-page headers,
// and every other path is a static asset of that origin only.
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { PAGES_DIR } from '../build.ts';
import { e2eRelayer } from '../relayer-key.ts';
import { API_URL, AUTH_ORIGIN, ENV_NAME, ISSUER_URL, NEAR_RPC, NEAR_RPC_FALLBACK, VAULT_ORIGIN, e2eEvmSponsorVar } from '../stack.ts';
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

/** A Workers static-assets binding over one directory: 200 with the file, or 404. */
export function assetsFetcher(root: string): Fetcher {
  return {
    async fetch(request: Request): Promise<Response> {
      const path = decodeURIComponent(new URL(request.url).pathname);
      const file = normalize(join(root, path));
      if (!file.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) return new Response('Not found', { status: 404 });
      try {
        const body = await readFile(file);
        return new Response(body, { status: 200, headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' } });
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
}

export const E2E_PAGES: PagesEnv = { envName: ENV_NAME, vaultOrigin: VAULT_ORIGIN, authOrigin: AUTH_ORIGIN, apiUrl: API_URL, nearRpc: NEAR_RPC, nearRpcFallback: NEAR_RPC_FALLBACK, emailIssuerUrl: ISSUER_URL, evmSponsor: e2eEvmSponsorVar(e2eRelayer().address) };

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
    // As scripts/pages-wrangler.ts sets it: the e2e env is a dev env on testnet.
    MAINNET_DEMO_BALANCE: '1',
    ASSETS: assetsFetcher(join(PAGES_DIR, pages.envName, 'auth')),
  };
  return (request) => api.handleAuthHost(request, env);
}
