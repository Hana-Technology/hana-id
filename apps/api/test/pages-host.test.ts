// The thin Workers of the two Hana page origins (src/pages/host.ts), with fake asset and API bindings, and the vault
// Worker in front of the real API Worker.
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import apiWorker from '../src/index.ts';
import authWorker from '../src/pages/auth-worker.ts';
import { AUTH_PAGES, LOGO_PAGES, authPageMetaCsp } from '../../../packages/web/src/auth/pages.ts';
import { LOAD_WATCH_HASH, LOAD_WATCH_JS } from '../../../packages/web/src/auth/load-watch.ts';
import { ASSET_CSP, AUTH_LOGO_PATHS, AUTH_SCRIPT_HASH, AUTH_PAGE_PATHS, type AuthHostEnv, type VaultHostEnv, vaultScriptRef, vaultScriptTag } from '../src/pages/host.ts';
import { VAULT_SCRIPT_TAG } from '../src/vault/page.ts';
import vaultWorker from '../src/pages/vault-worker.ts';
import { BUILD_PATH } from '../src/build.ts';
import { ORIGIN, chain, seedApp } from './helpers.ts';

afterEach(() => vi.restoreAllMocks());

const VAULT = 'https://vault.test';
const AUTH = 'https://auth.test';
const BASE = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'";
/** D1118: an auth page's base policy: its script-src also allows the load watcher, by its hash (and nothing else). */
const AUTH_BASE = BASE.replace("script-src 'self'", `script-src 'self' ${AUTH_SCRIPT_HASH}`);

/** A static-assets binding over an in-memory file map, recording every path asked for. */
function assets(files: Record<string, { body: string; type: string; headers?: Record<string, string> }>): Fetcher & { paths: string[] } {
  const paths: string[] = [];
  const fetcher = {
    paths,
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      paths.push(pathname);
      const file = files[pathname];
      if (!file) return new Response('missing', { status: 404 });
      const etag = `"${pathname}"`;
      if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { etag } });
      const headers = { 'content-type': file.type, etag, 'cache-control': 'public, max-age=0, must-revalidate', ...file.headers };
      return new Response(request.method === 'HEAD' ? null : file.body, { headers });
    },
    connect: () => {
      throw new Error('not used');
    },
  };
  return fetcher as unknown as Fetcher & { paths: string[] };
}

const PAGE_FILES = {
  '/login.html': { body: '<!doctype html><title>login</title>', type: 'text/html; charset=utf-8' },
  '/login/callback.html': { body: '<!doctype html><title>callback</title>', type: 'text/html; charset=utf-8' },
  '/login/email.html': { body: '<!doctype html><title>email</title>', type: 'text/html; charset=utf-8' },
  // A build's own header (here COOP) must not reach the page: the auth pages send no COOP.
  '/approve.html': { body: '<!doctype html><title>approve</title>', type: 'text/html; charset=utf-8', headers: { 'cross-origin-opener-policy': 'same-origin' } },
  '/export.html': { body: '<!doctype html><title>export</title>', type: 'text/html; charset=utf-8' },
  '/email/unlock.html': { body: '<!doctype html><title>unlock</title>', type: 'text/html; charset=utf-8' },
  '/email/confirm.html': { body: '<!doctype html><title>confirm</title>', type: 'text/html; charset=utf-8' },
  '/share-email.html': { body: '<!doctype html><title>share</title>', type: 'text/html; charset=utf-8' },
  '/home.html': { body: '<!doctype html><title>home</title>', type: 'text/html; charset=utf-8' },
  '/home/callback.html': { body: '<!doctype html><title>home callback</title>', type: 'text/html; charset=utf-8' },
  '/login.js': { body: 'export {}', type: 'text/javascript' },
  '/style.css': { body: 'body{}', type: 'text/css' },
};

function authEnv(overrides: Partial<AuthHostEnv> = {}): AuthHostEnv & { ASSETS: Fetcher & { paths: string[] } } {
  return { AUTH_ORIGIN: AUTH, API_URL: 'https://api.test/', NEAR_RPC: 'https://rpc.test/path', ASSETS: assets(PAGE_FILES), ...overrides } as AuthHostEnv & {
    ASSETS: Fetcher & { paths: string[] };
  };
}

/** The build's module and the pointer to it at /vault.js (D994's vault change; @hana-id/env/build-id `vaultPointer`). */
const MODULE = '/assets/vault-ABCD2345.js';
const INTEGRITY = `sha384-${'Ab0+/'.repeat(12)}AAAA`;
const POINTER = `/* hana-build 0485faa1c2d3 */\n/* hana-vault-script ${MODULE} ${INTEGRITY} */\n`;
const MODULE_TAG = `<script type="module" src="${MODULE}" integrity="${INTEGRITY}"></script>`;
const VAULT_FILES = {
  '/vault.js': { body: POINTER, type: 'text/javascript' },
  [MODULE]: { body: '/* hana-build 0485faa1c2d3 */\nexport {}', type: 'text/javascript', headers: { 'cache-control': 'public, max-age=3600, must-revalidate' } },
  '/vault.html': { body: '<!doctype html>', type: 'text/html' },
};
/** The page as the API renders it: the config, then the script by its fixed address. */
const API_PAGE = `<!doctype html><script type="application/json" id="hana-config">{}</script>\n${VAULT_SCRIPT_TAG}\n</head>`;

/** A fake API Worker: records what it receives and answers like vault/page.ts. */
function apiBinding(handler?: (request: Request) => Promise<Response>): Fetcher & { requests: Request[] } {
  const requests: Request[] = [];
  const fetcher = {
    requests,
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      requests.push(request);
      if (handler) return handler(request);
      return new Response(request.method === 'HEAD' ? null : API_PAGE, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `${BASE}; frame-ancestors https://partner.example`, 'x-request-id': 'r1' },
      });
    },
    connect: () => {
      throw new Error('not used');
    },
  };
  return fetcher as unknown as Fetcher & { requests: Request[] };
}

function vaultEnv(overrides: Partial<VaultHostEnv> = {}): VaultHostEnv & { API: Fetcher & { requests: Request[] }; ASSETS: Fetcher & { paths: string[] } } {
  return {
    VAULT_ORIGIN: VAULT,
    ASSETS: assets(VAULT_FILES),
    API: apiBinding(),
    ...overrides,
  } as VaultHostEnv & { API: Fetcher & { requests: Request[] }; ASSETS: Fetcher & { paths: string[] } };
}

type Handler<E> = { fetch: (request: Request, env: E) => Response | Promise<Response> };
const call = <E>(worker: unknown, env: E, url: string, init?: RequestInit): Promise<Response> => Promise.resolve((worker as Handler<E>).fetch(new Request(url, init), env));

const csp = (res: Response): string => res.headers.get('content-security-policy') ?? '';

function expectPageBasics(res: Response, base: string = BASE): void {
  expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(csp(res).startsWith(`${base}; `)).toBe(true);
}

describe('auth origin Worker', () => {
  it('serves each page from <route>.html with its full CSP and headers, and no COOP', async () => {
    const expected: Record<string, string> = {
      // The login popup fetches nothing (D77).
      '/login': `${AUTH_BASE}; frame-ancestors 'none'`,
      // No email issuer in this env: the email step may reach the API only (and stops at once).
      '/login/email': `${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test`,
      '/login/callback': `${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test`,
      '/approve': `${AUTH_BASE}; frame-ancestors 'none'`,
      '/export': `${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test https://rpc.test https://www.googleapis.com`,
      // D411: the email sharing sheet reads the sealed address from the API's preview, nothing else.
      '/share-email': `${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test`,
      // Hana Home: the API, Google's JWKS and, for opening a wallet, the NEAR RPC: exactly the export window's origins.
      '/home': `${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test https://rpc.test https://www.googleapis.com`,
      // D491: the exit Google client's only redirect: the relay write to the API, nothing else.
      '/home/callback': `${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test`,
      // D866: the support pages press the email issuer only; this env has none, so they fetch nothing.
      '/email/unlock': `${AUTH_BASE}; frame-ancestors 'none'`,
      '/email/confirm': `${AUTH_BASE}; frame-ancestors 'none'`,
    };
    expect(Object.keys(expected)).toEqual([...AUTH_PAGE_PATHS]);
    for (const path of AUTH_PAGE_PATHS) {
      const env = authEnv();
      const res = await call(authWorker, env, `${AUTH}${path}?x=1`);
      expect(res.status).toBe(200);
      expectPageBasics(res, AUTH_BASE);
      expect(csp(res)).toBe(expected[path]);
      // No COOP header (unsafe-none), even when the build's file carried one; no cross-origin CORP on a top-level page.
      // Hana Home alone cuts off whoever opened it, and keeps the sign-in child it opens itself; every other page stays
      // reachable from the partner page or the vault that opened it.
      expect(res.headers.get('cross-origin-opener-policy')).toBe(path === '/home' ? 'same-origin-allow-popups' : null);
      // Passkey piece 6-1: WebAuthn only in the sign-in window, Home and the export window, for their own origin.
      // Piece 6-4: the email step's page asks for a passkey (a later backup's proof) but never makes one.
      expect(res.headers.get('permissions-policy'), path).toBe(
        ['/login', '/home', '/export'].includes(path)
          ? 'publickey-credentials-get=(self), publickey-credentials-create=(self)'
          : path === '/login/email'
            ? 'publickey-credentials-get=(self), publickey-credentials-create=()'
            : 'publickey-credentials-get=(), publickey-credentials-create=()',
      );
      expect(res.headers.get('cross-origin-resource-policy')).toBeNull();
      expect(res.headers.get('etag')).toBeNull();
      expect(await res.text()).toBe(PAGE_FILES[`${path}.html` as keyof typeof PAGE_FILES].body);
      expect(env.ASSETS.paths).toEqual([`${path}.html`]);
    }
  });

  it('passkeys on (PASSKEYS = "on", piece 6-2): /login reaches the API (the login relay) and nothing else; off: as before', async () => {
    expect(csp(await call(authWorker, authEnv({ PASSKEYS: 'on' }), `${AUTH}/login`))).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test`);
    for (const off of [{}, { PASSKEYS: 'off' }, { PASSKEYS: '1' }]) expect(csp(await call(authWorker, authEnv(off), `${AUTH}/login`))).toBe(`${AUTH_BASE}; frame-ancestors 'none'`);
    // No other page's policy changes with it.
    for (const path of AUTH_PAGE_PATHS.filter((p) => p !== '/login')) {
      expect(csp(await call(authWorker, authEnv({ PASSKEYS: 'on' }), `${AUTH}${path}`)), path).toBe(csp(await call(authWorker, authEnv(), `${AUTH}${path}`)));
    }
  });

  it('the approval popup reaches the mainnet demo’s balance endpoints (Sonic’s pair, Base, Arbitrum, Stellar) only in a dev testnet env (D429)', async () => {
    expect(csp(await call(authWorker, authEnv({ MAINNET_DEMO_BALANCE: '1' }), `${AUTH}/approve`))).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://rpc.soniclabs.com https://sonic-rpc.publicnode.com https://mainnet.base.org https://arb1.arbitrum.io https://horizon.stellar.org`);
    expect(csp(await call(authWorker, authEnv(), `${AUTH}/approve`))).toBe(`${AUTH_BASE}; frame-ancestors 'none'`);
    // No other page gets them.
    for (const path of ['/login', '/login/callback', '/export']) {
      for (const origin of ['mainnet.base.org', 'arb1.arbitrum.io', 'horizon.stellar.org']) expect(csp(await call(authWorker, authEnv({ MAINNET_DEMO_BALANCE: '1' }), `${AUTH}${path}`)), path).not.toContain(origin);
    }
  });

  it('Sonic’s two balance providers are in /approve’s header only with MAINNET_DEMO_BALANCE set, and on no other page', async () => {
    const sonic = ['https://rpc.soniclabs.com', 'https://sonic-rpc.publicnode.com'];
    const on = csp(await call(authWorker, authEnv({ MAINNET_DEMO_BALANCE: '1' }), `${AUTH}/approve`));
    for (const origin of sonic) expect(on).toContain(origin);
    for (const vars of [{}, { MAINNET_DEMO_BALANCE: undefined }, { EVM_PREVIEW_ORIGINS: 'https://a.preview.test' }]) {
      const off = csp(await call(authWorker, authEnv(vars), `${AUTH}/approve`));
      for (const origin of sonic) expect(off).not.toContain(origin);
    }
    for (const path of AUTH_PAGE_PATHS.filter((p) => p !== '/approve')) {
      const header = csp(await call(authWorker, authEnv({ MAINNET_DEMO_BALANCE: '1' }), `${AUTH}${path}`));
      for (const origin of sonic) expect(header, path).not.toContain(origin);
    }
  });

  it('D976 phase 2: /approve reaches the EVM preview’s providers only with EVM_PREVIEW_ORIGINS set, after the demo’s origins', async () => {
    const preview = 'https://a.preview.test https://b.preview-two.test';
    expect(csp(await call(authWorker, authEnv({ EVM_PREVIEW_ORIGINS: preview }), `${AUTH}/approve`))).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://a.preview.test https://b.preview-two.test`);
    expect(csp(await call(authWorker, authEnv({ EVM_PREVIEW_ORIGINS: preview, MAINNET_DEMO_BALANCE: '1' }), `${AUTH}/approve`))).toBe(
      `${AUTH_BASE}; frame-ancestors 'none'; connect-src https://rpc.soniclabs.com https://sonic-rpc.publicnode.com https://mainnet.base.org https://arb1.arbitrum.io https://horizon.stellar.org https://a.preview.test https://b.preview-two.test`,
    );
    // Off (unset or empty): /approve as before.
    for (const off of [undefined, '']) expect(csp(await call(authWorker, authEnv({ EVM_PREVIEW_ORIGINS: off }), `${AUTH}/approve`))).toBe(`${AUTH_BASE}; frame-ancestors 'none'`);
    // No other page gets them.
    for (const path of AUTH_PAGE_PATHS.filter((p) => p !== '/approve')) expect(csp(await call(authWorker, authEnv({ EVM_PREVIEW_ORIGINS: preview }), `${AUTH}${path}`)), path).not.toContain('preview.test');
  });

  it('D976 phase 2: an EVM_PREVIEW_ORIGINS that isn’t a sorted list of origins is left out whole (logged): the stricter policy, never a looser one', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const bad of ['https://b.test https://a.test', 'https://a.test/path', 'http://a.test', 'https://a.test  https://b.test', '*', "https://a.test 'unsafe-inline'", 'https://a.test https://a.test', 'https://a.test;script-src *']) {
      const res = await call(authWorker, authEnv({ EVM_PREVIEW_ORIGINS: bad }), `${AUTH}/approve`);
      expect(res.status, bad).toBe(200);
      expect(csp(res), bad).toBe(`${AUTH_BASE}; frame-ancestors 'none'`);
    }
    expect(errors).toHaveBeenCalledTimes(8);
  });

  it('the email step reaches the issuer’s origin and the API, nothing else (batch 8a)', async () => {
    const res = await call(authWorker, authEnv({ EMAIL_ISSUER_URL: 'https://issuer.test/' }), `${AUTH}/login/email`);
    expect(res.status).toBe(200);
    expect(csp(res)).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://issuer.test https://api.test`);
    // The other pages are unchanged by it.
    const login = await call(authWorker, authEnv({ EMAIL_ISSUER_URL: 'https://issuer.test/' }), `${AUTH}/login`);
    expect(csp(login)).toBe(`${AUTH_BASE}; frame-ancestors 'none'`);
    // A malformed issuer URL is a misconfiguration, never a page with a looser policy.
    const bad = await call(authWorker, authEnv({ EMAIL_ISSUER_URL: 'not a url' }), `${AUTH}/login/email`);
    expect(bad.status).toBe(503);
    // …and only that page: the chooser and Google's callback keep working.
    for (const path of ['/login', '/login/callback', '/approve', '/export']) {
      expect((await call(authWorker, authEnv({ EMAIL_ISSUER_URL: 'not a url' }), `${AUTH}${path}`)).status, path).toBe(200);
    }
  });

  it('Hana Home reaches the email issuer too in an env with one (H10); /home/callback never does', async () => {
    const env = () => authEnv({ EMAIL_ISSUER_URL: 'https://issuer.test/' });
    expect(csp(await call(authWorker, env(), `${AUTH}/home`))).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test https://rpc.test https://www.googleapis.com https://issuer.test`);
    expect(csp(await call(authWorker, env(), `${AUTH}/home/callback`))).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test`);
    expect(csp(await call(authWorker, env(), `${AUTH}/export`))).not.toContain('issuer.test');
    // A malformed issuer URL doesn't take Hana Home down: it is served without the issuer's origin (never a looser
    // policy), so only its email sign-in fails; its callback works too.
    const broken = await call(authWorker, authEnv({ EMAIL_ISSUER_URL: 'not a url' }), `${AUTH}/home`);
    expect(broken.status).toBe(200);
    expect(csp(broken)).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test https://rpc.test https://www.googleapis.com`);
    expect((await call(authWorker, authEnv({ EMAIL_ISSUER_URL: 'not a url' }), `${AUTH}/home/callback`)).status).toBe(200);
  });

  it('token_first (D270): with an email issuer the callback may also reach Google’s tokeninfo, and only the callback', async () => {
    const withIssuer = authEnv({ EMAIL_ISSUER_URL: 'https://issuer.test/' });
    const callback = await call(authWorker, withIssuer, `${AUTH}/login/callback`);
    expect(callback.status).toBe(200);
    // And the issuer, for the head start of a first Google sign-in.
    expect(csp(callback)).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test https://oauth2.googleapis.com https://issuer.test`);
    // No other page gets it: the chooser, the email step, the approval popup and the export window.
    for (const path of ['/login', '/login/email', '/approve', '/export']) {
      expect(csp(await call(authWorker, authEnv({ EMAIL_ISSUER_URL: 'https://issuer.test/' }), `${AUTH}${path}`)), path).not.toContain('oauth2.googleapis.com');
    }
    // Without an issuer no login can be token_first: the callback reaches the API only.
    expect(csp(await call(authWorker, authEnv(), `${AUTH}/login/callback`))).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test`);
    // A malformed issuer URL drops it (token_first logins then fail closed at tokeninfo), never a looser policy.
    expect(csp(await call(authWorker, authEnv({ EMAIL_ISSUER_URL: 'not a url' }), `${AUTH}/login/callback`))).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test`);
    // D866: the support pages reach the issuer's origin and nothing else (no API, no Google), with no referrer.
    for (const path of ['/email/unlock', '/email/confirm']) {
      const res = await call(authWorker, withIssuer, `${AUTH}${path}#ug1.x`);
      expect(res.status).toBe(200);
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(csp(res), path).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://issuer.test`);
      // Only GET and HEAD: a press goes to the issuer, never to the page's own origin.
      expect((await call(authWorker, withIssuer, `${AUTH}${path}`, { method: 'POST' })).status).toBe(405);
    }
  });

  it('batch C11: the logo pages’ img-src adds FILES_ORIGIN in place, and only theirs (the callback shows no app)', async () => {
    const IMG = "img-src 'self' data: https://files.test";
    const withFiles = (path: string) => call(authWorker, authEnv({ FILES_ORIGIN: 'https://files.test' }), `${AUTH}${path}`);
    for (const path of AUTH_LOGO_PATHS) {
      const policy = csp(await withFiles(path));
      // The base directive is extended where it stands: a second img-src would be ignored by the browser.
      expect(policy, path).toBe(csp(await call(authWorker, authEnv(), `${AUTH}${path}`)).replace("img-src 'self' data:", IMG));
      expect(policy.match(/img-src/gu), path).toHaveLength(1);
    }
    expect(csp(await withFiles('/login'))).toBe(`${AUTH_BASE.replace("img-src 'self' data:", IMG)}; frame-ancestors 'none'`);
    expect(csp(await withFiles('/login/callback'))).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test`);
    expect(AUTH_PAGE_PATHS.filter((p) => !AUTH_LOGO_PATHS.includes(p))).toEqual(['/login/callback', '/home/callback', '/email/unlock', '/email/confirm']);
    // The origin only, whatever path or trailing slash the var carries.
    expect(csp(await call(authWorker, authEnv({ FILES_ORIGIN: 'https://files.test/' }), `${AUTH}/approve`))).toContain(`${IMG};`);
    // A FILES_ORIGIN that is no origin is left out (logged): the page still works, with the stricter policy.
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bad = await call(authWorker, authEnv({ FILES_ORIGIN: 'not a url' }), `${AUTH}/approve`);
    expect(bad.status).toBe(200);
    expect(csp(bad)).toBe(`${AUTH_BASE}; frame-ancestors 'none'`);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it('batch C11: every page’s header policy is its build’s meta policy plus frame-ancestors (a browser enforces both)', async () => {
    // packages/web's meta policy for the same env values: the directives must be the same set, frame-ancestors aside
    // (a <meta> CSP can't carry it). A gap here is how the export window once lost its NEAR fallback.
    const hanaEnv = { apiUrl: 'https://api.test/', rpc: 'https://rpc.test/path', rpcFallback: 'https://rpc.fallback.test/v1', emailIssuerUrl: 'https://issuer.test', filesOrigin: 'https://files.test' };
    const vars = { NEAR_RPC_FALLBACK: hanaEnv.rpcFallback, EMAIL_ISSUER_URL: 'https://issuer.test/', FILES_ORIGIN: hanaEnv.filesOrigin };
    const directives = (policy: string) => policy.split('; ').filter((d) => !d.startsWith('frame-ancestors')).sort();
    for (const variant of [{}, { filesOrigin: undefined }]) {
      const e = { ...hanaEnv, ...variant };
      for (const page of AUTH_PAGES) {
        const header = csp(await call(authWorker, authEnv({ ...vars, ...(e.filesOrigin ? {} : { FILES_ORIGIN: undefined }) }), `${AUTH}${page.path}`));
        expect(directives(header), `${page.path} ${JSON.stringify(variant)}`).toEqual(directives(authPageMetaCsp(e, page.name)));
        expect(header).toContain("frame-ancestors 'none'");
      }
    }
    // D976 phase 2: with the EVM preview switched on, the two policies still agree, on every page, demo or not.
    const preview = { '84532': { rpc: 'https://b.preview-two.test', rpcFallback: 'https://a.preview.test/v1' }, '11155111': { rpc: 'https://a.preview.test', rpcFallback: 'https://c.preview-three.test' } };
    for (const demo of [false, true]) {
      const e = { ...hanaEnv, evmPreview: preview, devEnv: demo, network: 'testnet' as const };
      for (const page of AUTH_PAGES) {
        const header = csp(await call(authWorker, authEnv({ ...vars, EVM_PREVIEW_ORIGINS: 'https://a.preview.test https://b.preview-two.test https://c.preview-three.test', ...(demo ? { MAINNET_DEMO_BALANCE: '1' } : {}) }), `${AUTH}${page.path}`));
        expect(directives(header), `${page.path} preview demo=${demo}`).toEqual(directives(authPageMetaCsp(e, page.name)));
      }
    }
    // M2b (D1164): with every test run on, the mainnet ones (`solanaMainnetPreview`, `suiMainnetPreview`) included, the
    // two policies still agree on every page; the mainnet origins are on /approve only.
    const all = {
      ...hanaEnv,
      evmPreview: preview,
      solanaPreview: { rpc: 'https://api.devnet.solana.test', rpcFallback: 'https://solana-devnet.two.test/public' },
      suiPreview: { grpc: 'https://fullnode.testnet.sui.test', grpcFallback: 'https://testnet.sui-two.test' },
      solanaMainnetPreview: { rpc: 'https://solana-rpc.mainnet.test', rpcFallback: 'https://solana-mainnet.two.test' },
      suiMainnetPreview: { grpc: 'https://fullnode.mainnet.sui.test', grpcFallback: 'https://rpc-mainnet.sui-two.test' },
    };
    const allOrigins = [
      'https://a.preview.test', 'https://b.preview-two.test', 'https://c.preview-three.test', 'https://api.devnet.solana.test', 'https://solana-devnet.two.test', 'https://fullnode.testnet.sui.test', 'https://testnet.sui-two.test',
      'https://solana-rpc.mainnet.test', 'https://solana-mainnet.two.test', 'https://fullnode.mainnet.sui.test', 'https://rpc-mainnet.sui-two.test',
    ].sort();
    for (const page of AUTH_PAGES) {
      const header = csp(await call(authWorker, authEnv({ ...vars, EVM_PREVIEW_ORIGINS: allOrigins.join(' ') }), `${AUTH}${page.path}`));
      expect(directives(header), `${page.path} every test run`).toEqual(directives(authPageMetaCsp(all, page.name)));
      if (page.path === '/approve') for (const o of allOrigins) expect(header, o).toContain(o);
      else expect(header, page.path).not.toContain('mainnet');
    }
    expect(AUTH_PAGES.map((p) => p.path)).toEqual([...AUTH_PAGE_PATHS]);
    expect(LOGO_PAGES.map((n) => AUTH_PAGES.find((p) => p.name === n)!.path)).toEqual([...AUTH_LOGO_PATHS]);
  });

  describe('D1118: the load watcher, the auth pages’ one inline script, allowed by its hash in the header policy', () => {
    const sha256Source = async (text: string): Promise<string> => `'sha256-${btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))))}'`;

    it('the Worker’s hash is the SHA-256 of the watcher’s text, and the same value the build’s meta policy carries', async () => {
      expect(AUTH_SCRIPT_HASH).toBe(await sha256Source(LOAD_WATCH_JS));
      expect(AUTH_SCRIPT_HASH).toBe(LOAD_WATCH_HASH);
    });

    it('every auth page: the header allows exactly the inline script the served page carries, and nothing else inline', async () => {
      const html = `<!doctype html><head><script>${LOAD_WATCH_JS}</script></head><body></body>`;
      const files = Object.fromEntries(AUTH_PAGE_PATHS.map((p) => [`${p}.html`, { body: html, type: 'text/html; charset=utf-8' }]));
      for (const path of AUTH_PAGE_PATHS) {
        const res = await call(authWorker, authEnv({ ASSETS: assets(files) }), `${AUTH}${path}`);
        expect(res.status, path).toBe(200);
        const body = await res.text();
        const inline = [...body.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map((m) => m[1] as string);
        expect(inline).toHaveLength(1);
        const scriptSrc = csp(res).split('; ').filter((d) => d.startsWith('script-src '));
        expect(scriptSrc, path).toEqual([`script-src 'self' ${await sha256Source(inline[0] as string)}`]);
        expect(csp(res), path).not.toMatch(/unsafe-inline|unsafe-eval|unsafe-hashes|strict-dynamic/u);
      }
    });

    it('nothing else gets it: the 503 and 404 answers, the assets and the vault origin keep script-src \'self\' alone', async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const answers = [
        await call(authWorker, authEnv({ ASSETS: assets({}) }), `${AUTH}/approve`),
        await call(authWorker, authEnv(), `${AUTH}/nothing`),
        await call(authWorker, authEnv(), `${AUTH}/login.js`),
        await call(vaultWorker, vaultEnv(), `${VAULT}/vault.js`),
      ];
      for (const res of answers) {
        expect(csp(res)).not.toContain('sha256-');
        await res.body?.cancel();
      }
      expect(errors).toHaveBeenCalled();
    });
  });

  it('HEAD gives the page headers and no body', async () => {
    const res = await call(authWorker, authEnv(), `${AUTH}/login`, { method: 'HEAD' });
    expect(res.status).toBe(200);
    expectPageBasics(res, AUTH_BASE);
    expect(await res.text()).toBe('');
  });

  it('never serves an HTML file under its own name, or a route with a trailing slash', async () => {
    for (const path of ['/login.html', '/login/callback.html', '/APPROVE.HTML', '/export.html', '/login/', '/']) {
      const env = authEnv();
      const res = await call(authWorker, env, `${AUTH}${path}`);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(csp(res)).toContain("frame-ancestors 'none'");
    }
  });

  it('refuses an asset the binding serves as HTML under another name', async () => {
    const env = authEnv({ ASSETS: assets({ '/page': { body: '<!doctype html>', type: 'text/html' } }) });
    expect((await call(authWorker, env, `${AUTH}/page`)).status).toBe(404);
  });

  it('serves scripts and styles as the binding has them, plus nosniff, no-referrer and same-origin CORP', async () => {
    const env = authEnv();
    const res = await call(authWorker, env, `${AUTH}/login.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/javascript');
    expect(res.headers.get('etag')).toBe('"/login.js"');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(await res.text()).toBe('export {}');
    // A revalidation keeps working.
    const again = await call(authWorker, env, `${AUTH}/login.js`, { headers: { 'if-none-match': '"/login.js"' } });
    expect(again.status).toBe(304);
    expect((await call(authWorker, env, `${AUTH}/style.css`)).headers.get('content-type')).toBe('text/css');
  });

  it('D426, D765: serves the brand’s fonts and their licences like any asset: the binding’s type, same-origin CORP, nosniff', async () => {
    const env = authEnv({
      ASSETS: assets({
        '/assets/files/ibm-plex-sans-400-ABCD1234.woff2': { body: 'wOF2', type: 'font/woff2' },
        '/assets/files/OFL-IBMPlexSans.txt': { body: 'SIL OPEN FONT LICENSE Version 1.1', type: 'text/plain' },
      }),
    });
    for (const [path, type] of [
      ['/assets/files/ibm-plex-sans-400-ABCD1234.woff2', 'font/woff2'],
      ['/assets/files/OFL-IBMPlexSans.txt', 'text/plain'],
    ] as const) {
      const res = await call(authWorker, env, `${AUTH}${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type'), path).toBe(type);
      // Same-origin CORP: only the auth origin's own pages can load them (font-src 'self'); no CORS header is needed.
      expect(res.headers.get('cross-origin-resource-policy'), path).toBe('same-origin');
      expect(res.headers.get('access-control-allow-origin'), path).toBeNull();
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(csp(res), path).toBe(ASSET_CSP);
    }
  });

  it('every asset carries a policy that runs, loads and frames nothing (an SVG opened as a document included)', async () => {
    const env = authEnv({
      ASSETS: assets({
        '/x.svg': { body: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', type: 'image/svg+xml' },
        '/x.js': { body: 'export {}', type: 'text/javascript', headers: { 'content-security-policy': "default-src *" } },
        '/x.xml': { body: '<x/>', type: 'application/xml' },
      }),
    });
    for (const path of ['/x.svg', '/x.js', '/x.xml']) {
      const res = await call(authWorker, env, `${AUTH}${path}`);
      expect(res.status).toBe(200);
      expect(csp(res)).toBe(ASSET_CSP);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    }
    expect(ASSET_CSP).toBe("default-src 'none'; frame-ancestors 'none'; sandbox");
    const vault = await call(vaultWorker, vaultEnv(), `${VAULT}/vault.js`);
    expect(csp(vault)).toBe(ASSET_CSP);
  });

  it('404s an unknown path, without a body on HEAD', async () => {
    expect((await call(authWorker, authEnv(), `${AUTH}/nope.js`)).status).toBe(404);
    const head = await call(authWorker, authEnv(), `${AUTH}/nope.js`, { method: 'HEAD' });
    expect(head.status).toBe(404);
    expect(await head.text()).toBe('');
  });

  it('answers only on AUTH_ORIGIN (not a preview URL or another host)', async () => {
    for (const url of ['https://abc123-auth.example.workers.dev/login', 'http://auth.test/login', 'https://auth.test:8443/login', `${VAULT}/login`]) {
      const env = authEnv();
      const res = await call(authWorker, env, url);
      expect(res.status, url).toBe(404);
      expect(env.ASSETS.paths).toEqual([]);
    }
  });

  it('allows only GET and HEAD', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      const res = await call(authWorker, authEnv(), `${AUTH}/login`, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, HEAD');
    }
  });

  it('adds the spares after rpcFallback to the export and home pages’ connect-src; an unusable value is a 503', async () => {
    const both = { NEAR_RPC_FALLBACK: 'https://rpc.fallback.test/v1', NEAR_RPC_FALLBACK_SPARES: JSON.stringify(['https://rpc.spare.test/near-testnet']) };
    expect(csp(await call(authWorker, authEnv(both), `${AUTH}/export`))).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test https://rpc.test https://rpc.fallback.test https://rpc.spare.test https://www.googleapis.com`);
    expect(csp(await call(authWorker, authEnv(both), `${AUTH}/home`))).toContain('connect-src https://api.test https://rpc.test https://rpc.fallback.test https://rpc.spare.test https://www.googleapis.com');
    // Pages that read no NEAR never list one.
    expect(csp(await call(authWorker, authEnv(both), `${AUTH}/login/callback`))).not.toContain('rpc.spare.test');
    expect(csp(await call(authWorker, authEnv({ NEAR_RPC_FALLBACK_SPARES: both.NEAR_RPC_FALLBACK_SPARES }), `${AUTH}/export`))).not.toContain('rpc.spare.test');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const bad of ['["not a url"]', '["https://*"]', '["https://a;b.zan.top"]']) {
      expect((await call(authWorker, authEnv({ ...both, NEAR_RPC_FALLBACK_SPARES: bad }), `${AUTH}/export`)).status, bad).toBe(503);
    }
    expect(errors).toHaveBeenCalledTimes(3);
    errors.mockRestore();
  });

  it('adds rpcFallback to the export page’s connect-src when set; an unusable value is a 503', async () => {
    const res = await call(authWorker, authEnv({ NEAR_RPC_FALLBACK: 'https://rpc.fallback.test/v1' }), `${AUTH}/export`);
    expect(csp(res)).toBe(`${AUTH_BASE}; frame-ancestors 'none'; connect-src https://api.test https://rpc.test https://rpc.fallback.test https://www.googleapis.com`);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await call(authWorker, authEnv({ NEAR_RPC_FALLBACK: 'not a url' }), `${AUTH}/export`)).status).toBe(503);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it('503 when a page file is missing from the build, or the CSP origins are misconfigured', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const missing = await call(authWorker, authEnv({ ASSETS: assets({}) }), `${AUTH}/approve`);
    expect(missing.status).toBe(503);
    expect(csp(missing)).toBe(`${BASE}; frame-ancestors 'none'`);
    for (const bad of [{ API_URL: 'not a url' }, { NEAR_RPC: '' }]) {
      const res = await call(authWorker, authEnv(bad), `${AUTH}/login`);
      expect(res.status).toBe(503);
      expect(csp(res)).not.toContain('connect-src');
    }
    expect(errors).toHaveBeenCalledTimes(3);
  });
});

describe('vault origin Worker', () => {
  it('forwards GET /vault to the API Worker unchanged; the page comes back with its headers as they were and the script tag of the build’s module', async () => {
    const env = vaultEnv();
    const res = await call(vaultWorker, env, `${VAULT}/vault?pk=pk_test_abc`);
    expect(res.status).toBe(200);
    // No directive changes: the module is same-origin, under the page's own `script-src 'self'`.
    expect(csp(res)).toBe(`${BASE}; frame-ancestors https://partner.example`);
    expect(res.headers.get('x-request-id')).toBe('r1');
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await res.text();
    // Exactly the API's page with that one tag replaced: nothing added, nothing else touched.
    expect(html).toBe(API_PAGE.replace(VAULT_SCRIPT_TAG, MODULE_TAG));
    expect(html).not.toContain('src="/vault.js"');
    expect(html.match(/<script /gu)).toHaveLength(2);
    expect(env.API.requests).toHaveLength(1);
    // The API sees the vault origin in the URL (vault/page.ts serves /vault only there) and the query untouched.
    expect(env.API.requests[0]!.url).toBe(`${VAULT}/vault?pk=pk_test_abc`);
    expect(env.API.requests[0]!.method).toBe('GET');
    // The one file read: the pointer, from this Worker's own assets.
    expect(env.ASSETS.paths).toEqual(['/vault.js']);
  });

  it('the page’s own headers decide: `no-store`, the API’s CSP and CORP, no length left from the page before the tag', async () => {
    const page = (headers: Record<string, string>) => apiBinding(async () => new Response(API_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(API_PAGE.length), ...headers } }));
    const res = await call(vaultWorker, vaultEnv({ API: page({ 'content-security-policy': `${BASE}; frame-ancestors https://a.example; connect-src https://api.test`, 'cross-origin-resource-policy': 'cross-origin', 'set-cookie': 'sid=1' }) }), `${VAULT}/vault?pk=pk_test_abc`);
    expect(csp(res)).toBe(`${BASE}; frame-ancestors https://a.example; connect-src https://api.test`);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.has('set-cookie')).toBe(false);
    const html = await res.text();
    expect(html).toContain(MODULE_TAG);
    const length = res.headers.get('content-length');
    if (length !== null) expect(Number(length)).toBe(new TextEncoder().encode(html).byteLength);
  });

  it('forwards HEAD /vault too, with no body read or written', async () => {
    const env = vaultEnv();
    const res = await call(vaultWorker, env, `${VAULT}/vault?pk=pk_test_abc`, { method: 'HEAD' });
    expect(env.API.requests.map((r) => r.method)).toEqual(['HEAD']);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it('keeps the API status (403 unknown app) and its body untouched, and serves a 503 page with no config when the API is unreachable', async () => {
    const env = vaultEnv({ API: apiBinding(async () => new Response(`<!doctype html>${VAULT_SCRIPT_TAG}`, { status: 403 })) });
    const refused = await call(vaultWorker, env, `${VAULT}/vault?pk=pk_test_x`);
    expect(refused.status).toBe(403);
    // Only a 200 page is rewritten: an answer that is not the page is passed on as it came.
    expect(await refused.text()).toBe(`<!doctype html>${VAULT_SCRIPT_TAG}`);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const down = vaultEnv({ API: apiBinding(async () => Promise.reject(new Error('service binding failed'))) });
    const res = await call(vaultWorker, down, `${VAULT}/vault?pk=pk_test_x`);
    expect(res.status).toBe(503);
    expectPageBasics(res);
    expect(csp(res)).toBe(`${BASE}; frame-ancestors 'none'`);
    expect(await res.text()).not.toContain('hana-config');
    expect(errors).toHaveBeenCalledTimes(1);
    expect(JSON.parse(errors.mock.calls[0]![0] as string)).toMatchObject({ event: 'vault_host', code: 'api_unavailable', status: 503 });
  });

  it('no pointer, or a file there that is not one: the page is refused (503, no config, no script), never served with an unchecked tag', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bad: Record<string, string | null> = {
      'nothing built': null,
      'a bundle from before the change': '/* hana-build 0485faa1c2d3 */\nexport {}',
      'another origin': POINTER.replace(MODULE, `https://evil.example${MODULE}`),
      'a path outside the build’s shape': POINTER.replace(MODULE, '/assets/other-ABCD2345.js'),
      'a value that would close the attribute': POINTER.replace(INTEGRITY, `${INTEGRITY.slice(0, -1)}"`),
      'two values': POINTER.replace(INTEGRITY, `${INTEGRITY} sha384-x`),
      'code after the lines': `${POINTER}export {};`,
      'too long': `${POINTER}${' '.repeat(600)}`,
    };
    for (const [what, body] of Object.entries(bad)) {
      const env = vaultEnv({ ASSETS: assets(body === null ? {} : { '/vault.js': { body, type: 'text/javascript' } }) });
      for (const method of ['GET', 'HEAD']) {
        const res = await call(vaultWorker, env, `${VAULT}/vault?pk=pk_test_abc`, { method });
        expect(res.status, what).toBe(503);
        expectPageBasics(res);
        expect(csp(res)).toBe(`${BASE}; frame-ancestors 'none'`);
        const html = await res.text();
        expect(html, what).not.toContain('hana-config');
        expect(html, what).not.toContain('<script');
      }
    }
    expect(errors).toHaveBeenCalledTimes(Object.keys(bad).length * 2);
    for (const c of errors.mock.calls) expect(JSON.parse(c[0] as string)).toMatchObject({ event: 'vault_host', code: 'script_missing', status: 503 });
    // The assets binding itself failing is the same refusal, not a thrown error.
    const broken = { fetch: async () => Promise.reject(new Error('assets down')), connect: () => undefined } as unknown as Fetcher;
    expect((await call(vaultWorker, vaultEnv({ ASSETS: broken as Fetcher & { paths: string[] } }), `${VAULT}/vault?pk=pk_test_abc`)).status).toBe(503);
    expect(await vaultScriptRef(broken, VAULT)).toBeNull();
  });

  it('a 200 page without exactly one of the API’s tag is refused (503): this Worker writes a tag only where it knows the page', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const body of ['<!doctype html><script type="application/json" id="hana-config">{}</script>', `${API_PAGE}${VAULT_SCRIPT_TAG}`, API_PAGE.replace(VAULT_SCRIPT_TAG, '<script type="module" src="/vault.js" async></script>'), '']) {
      const env = vaultEnv({ API: apiBinding(async () => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } })) });
      const res = await call(vaultWorker, env, `${VAULT}/vault?pk=pk_test_abc`);
      expect(res.status, body).toBe(503);
      expect(await res.text()).not.toContain('<script');
    }
    expect(errors).toHaveBeenCalledTimes(4);
    for (const c of errors.mock.calls) expect(JSON.parse(c[0] as string)).toMatchObject({ event: 'vault_host', code: 'page_unexpected', status: 503 });
  });

  it('the tag is one module script, by path and integrity value, with nothing else on it', () => {
    expect(vaultScriptTag({ path: MODULE, integrity: INTEGRITY })).toBe(MODULE_TAG);
    expect(VAULT_SCRIPT_TAG).toBe('<script type="module" src="/vault.js"></script>');
  });

  it('serves the pointer and the module as static assets: the pointer asked for again every time, the module with the build’s one-hour rule, both with this Worker’s headers', async () => {
    const env = vaultEnv();
    const pointer = await call(vaultWorker, env, `${VAULT}/vault.js`);
    expect(pointer.status).toBe(200);
    expect(await pointer.text()).toBe(POINTER);
    expect(pointer.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    const module = await call(vaultWorker, env, `${VAULT}${MODULE}`);
    expect(module.status).toBe(200);
    // The assets binding's header (the build's `_headers` rule) is passed on as it is.
    expect(module.headers.get('cache-control')).toBe('public, max-age=3600, must-revalidate');
    for (const res of [pointer, module]) {
      expect(res.headers.get('content-type')).toBe('text/javascript');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(csp(res)).toBe(ASSET_CSP);
    }
    // A conditional request for the kept module is answered 304, as for any asset.
    expect((await call(vaultWorker, env, `${VAULT}${MODULE}`, { headers: { 'if-none-match': `"${MODULE}"` } })).status).toBe(304);
    expect(env.API.requests).toEqual([]);
  });

  it('never forwards anything but /vault to the API (so the vault origin is not the API)', async () => {
    for (const path of ['/v1/app', '/v1/vault/unlock', '/v1/login', '/v1/login-relay/x', '/v1/login-relay', '/vault/', '/vault.html', '/', '/Vault']) {
      const env = vaultEnv();
      const res = await call(vaultWorker, env, `${VAULT}${path}`);
      expect(res.status, path).toBe(404);
      expect(env.API.requests).toEqual([]);
    }
  });

  it('refuses other methods, even on /vault, without reaching the API', async () => {
    for (const method of ['POST', 'OPTIONS', 'DELETE']) {
      const env = vaultEnv();
      const res = await call(vaultWorker, env, `${VAULT}/vault?pk=pk_test_abc`, { method });
      expect(res.status).toBe(405);
      expect(env.API.requests).toEqual([]);
    }
  });

  it('answers only on VAULT_ORIGIN', async () => {
    for (const url of ['https://abc123-vault.example.workers.dev/vault?pk=pk_test_abc', `${AUTH}/vault?pk=pk_test_abc`, 'http://vault.test/vault.js']) {
      const env = vaultEnv();
      expect((await call(vaultWorker, env, url)).status, url).toBe(404);
      expect(env.API.requests).toEqual([]);
      expect(env.ASSETS.paths).toEqual([]);
    }
  });

  it('through the real API Worker: the vault page is rendered from D1 for the vault origin', async () => {
    expect(env.VAULT_ORIGIN).toBe(VAULT);
    const near = chain();
    const app = await seedApp({ origins: [ORIGIN] });
    // The service binding: the API Worker's own fetch handler, with the test bindings.
    const api = apiBinding(async (request) => {
      const ctx = createExecutionContext();
      const res = await apiWorker.fetch(request as Request<unknown, IncomingRequestCfProperties>, env, ctx);
      await waitOnExecutionContext(ctx);
      return res;
    });
    const res = await call(vaultWorker, vaultEnv({ API: api }), `${VAULT}/vault?pk=${app.key}`);
    expect(res.status).toBe(200);
    expect(csp(res)).toContain(`frame-ancestors ${ORIGIN};`);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    const html = await res.text();
    expect(html).toContain('<script type="application/json" id="hana-config">');
    expect(html).toContain(`"publishableKey":"${app.key}"`);
    // The API named the fixed address; the vault Worker wrote the build's module in its place.
    expect(html).toContain(MODULE_TAG);
    expect(html).not.toContain(VAULT_SCRIPT_TAG);
    expect(html.match(/<script /gu)).toHaveLength(2);
    // D1 only: rendering reads no chain.
    expect(near.rpcMethods).toEqual([]);
    const unknown = await call(vaultWorker, vaultEnv({ API: api }), `${VAULT}/vault?pk=pk_test_${'1'.repeat(24)}`);
    expect(unknown.status).toBe(403);
    expect(await unknown.text()).not.toContain('hana-config');
  });
});

describe('build id (D384)', () => {
  const both = [
    { name: 'vault', worker: vaultWorker, origin: VAULT, env: (o: Partial<VaultHostEnv> = {}) => vaultEnv(o) },
    { name: 'auth', worker: authWorker, origin: AUTH, env: (o: Partial<AuthHostEnv> = {}) => authEnv(o) },
  ] as const;

  it('GET /.well-known/hana-build answers the Worker’s build id as uncached JSON that runs nothing, without the assets or the API', async () => {
    expect(BUILD_PATH).toBe('/.well-known/hana-build');
    for (const w of both) {
      const env = w.env({ HANA_BUILD: '0485faa1c2d3-dirty' });
      const res = await call(w.worker, env, `${w.origin}${BUILD_PATH}`);
      expect(res.status, w.name).toBe(200);
      expect(await res.json()).toEqual({ build: '0485faa1c2d3-dirty' });
      expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(csp(res)).toBe(`${BASE}; frame-ancestors 'none'`);
      expect(res.headers.has('set-cookie')).toBe(false);
      expect(env.ASSETS.paths).toEqual([]);
      if ('API' in env) expect((env.API as Fetcher & { requests: Request[] }).requests).toEqual([]);
    }
  });

  it('is null for a Worker deployed without the deploy script, or with a malformed var', async () => {
    for (const w of both) {
      for (const HANA_BUILD of [undefined, '', 'latest']) {
        const res = await call(w.worker, w.env(HANA_BUILD === undefined ? {} : { HANA_BUILD }), `${w.origin}${BUILD_PATH}`);
        expect(await res.json(), `${w.name} ${HANA_BUILD}`).toEqual({ build: null });
      }
    }
  });

  it('HEAD has no body; other methods, other hosts and near-miss paths are refused as before', async () => {
    for (const w of both) {
      const head = await call(w.worker, w.env({ HANA_BUILD: '0485faa1c2d3' }), `${w.origin}${BUILD_PATH}`, { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe('');
      expect((await call(w.worker, w.env(), `${w.origin}${BUILD_PATH}`, { method: 'POST' })).status).toBe(405);
      expect((await call(w.worker, w.env(), `https://other.example${BUILD_PATH}`)).status).toBe(404);
      for (const path of [`${BUILD_PATH}/`, `${BUILD_PATH}.json`, '/.well-known/hana-builds']) expect((await call(w.worker, w.env(), `${w.origin}${path}`)).status, path).toBe(404);
    }
  });
});
