// The auth pages' CSP and headers (docs/batch-b-spec.md "Origins and pages"), and the per-env build: static HTML with
// a <meta> CSP, one inline script (the load watcher, D1118, allowed by its hash alone) and no inline style, nothing
// from another origin, and the env's constants inlined.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnv } from '@hana-id/env';
import { parseBuildMeta } from '@hana-id/env/build-id';
import { localBuild } from '@hana-id/env/local-build';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build as esbuild } from 'esbuild';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { BRAND, FONT_FILES, LOCKUP, MARK_BRACKET, MARK_CARD, MARK_VIEWBOX } from '@hana-id/brand';
import {
  ASSET_DIR,
  type BuiltEnv,
  FILES_DIR,
  HASHED_FILE,
  HEADERS_FILE,
  ASSET_EPOCH,
  HOME_HEADER,
  KEPT_CACHE,
  KEPT_PATHS,
  KEPT_SECONDS,
  ORIGIN_DIR,
  PASSPORT_BADGE,
  assetBanner,
  assetHeaders,
  buildAuthPages,
  integrityOf,
  LATE_IMPORT_INPUTS,
  LOAD_FAILED_HTML,
  loadWatchTag,
  scriptHashSource,
  keptProblem,
  lateImportProblem,
  pageHtml,
  warningProblem,
  selectEnvs,
} from '../../scripts/build-auth-pages.ts';
import { hanaEnv } from '../../scripts/gen-envs.ts';
import { MARK_ART, MARK_SOURCES } from '../../src/auth/marks-register.ts';
import { GOOGLE_TOKENINFO_ORIGIN, GOOGLE_TOKENINFO_URL } from '../../src/auth/google.ts';
import { LOAD_FAILED_TEXT, LOAD_WATCH_HASH, LOAD_WATCH_JS } from '../../src/auth/load-watch.ts';
import { AUTH_PAGES, AUTH_SCRIPT_SRC, BASE_CSP, LOGO_PAGES, authPageCsp, authPageMetaCsp, authPagePreconnect, connectSources, imgSources } from '../../src/auth/pages.ts';
import type { HanaEnv } from '../../src/hana-env.ts';

const sandboxEnv = hanaEnv(loadEnv('sandbox-dev')) as HanaEnv;
// Without the files origin: the policies below are the base ones; the batch C11 tests add a files origin themselves
// (sandbox-dev's manifest has one since M4, checked against its build at the end). Without the passkey domain too:
// sandbox-dev has one since D1068, and the passkey test below adds its own (and checks sandbox-dev's). Without the EVM
// preview's providers too (on in sandbox-dev's manifest since D1076, checked against its build at the end).
// Without the staff mainnet demo's preview providers too (sandbox-dev's Base and Sonic block, checked at the end).
const { filesOrigin: _sandboxFiles, passkey: _sandboxPasskey, evmPreview: _sandboxPreview, evmMainnetPreview: _sandboxMainnetPreview, ...sandbox } = sandboxEnv;
// D1118: every auth page's script-src also allows the load watcher, by its hash (load-watch.test.ts pins the value).
const BASE = `default-src 'none'; script-src 'self' ${LOAD_WATCH_HASH}; style-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'`;

/** The pages that show no app, so load no image from the files origin: the callbacks, and D866's support pages. */
const NO_LOGO: readonly string[] = ['callback', 'home-callback', 'unlock', 'confirm'];

describe('auth page policies', () => {
  it('sets the spec’s CSP per page: base policy, connect-src and frame-ancestors none', () => {
    // The login popup fetches nothing (D77): no connect-src, so default-src 'none' applies.
    expect(authPageCsp(sandbox, 'login')).toBe(`${BASE}; frame-ancestors 'none'`);
    // The callback reaches Google's tokeninfo and the issuer (its head start) too when the env has an email issuer (below).
    const tokeninfo = sandbox.emailIssuerUrl ? ` https://oauth2.googleapis.com ${new URL(sandbox.emailIssuerUrl).origin}` : '';
    expect(authPageCsp(sandbox, 'callback')).toBe(`${BASE}; connect-src https://hana-id-api-sandbox-dev.tingtc.workers.dev${tokeninfo}; frame-ancestors 'none'`);
    // The approval popup reaches the preview's providers only, and this env values has none.
    expect(authPageCsp(sandbox, 'approve')).toBe(`${BASE}; frame-ancestors 'none'`);
    const { rpcFallback: _fallback, ...oneRpc } = sandbox;
    expect(authPageCsp(oneRpc, 'export')).toBe(
      `${BASE}; connect-src https://hana-id-api-sandbox-dev.tingtc.workers.dev https://test.rpc.fastnear.com https://www.googleapis.com; frame-ancestors 'none'`,
    );
  });

  it('no page may read an account’s balance: none reaches the endpoints the demo’s balance line had', () => {
    for (const env of [sandbox, { ...sandbox, devEnv: false }]) {
      for (const p of AUTH_PAGES) for (const o of ['mainnet.base.org', 'arb1.arbitrum.io', 'horizon.stellar.org', 'rpc.soniclabs.com', 'sonic-rpc.publicnode.com', 'sonic.drpc.org']) expect(authPageCsp(env, p.name), `${p.name} ${o}`).not.toContain(o);
    }
  });

  it('the export window may reach both NEAR providers (D263): its meta policy lists rpcFallback, as the header does', () => {
    // A browser enforces the meta and the header policy together: a fallback missing from the meta one blocks every
    // read of it, and a linked identity's export is refused path_unconfirmed (sandbox-dev, 2026-11-04).
    const { rpcFallbackSpares: _spares, ...noSpares } = sandbox;
    const two = { ...noSpares, rpc: 'https://test.rpc.fastnear.com', rpcFallback: 'https://rpc.testnet.near.org/' };
    expect(authPageMetaCsp(two, 'export')).toContain(
      'connect-src https://hana-id-api-sandbox-dev.tingtc.workers.dev https://test.rpc.fastnear.com https://rpc.testnet.near.org https://www.googleapis.com',
    );
    // sandbox-dev's own pair (D977): fastnear and dRPC, in the export window's and Passport Home's policies.
    for (const page of ['export', 'home'] as const) {
      const csp = authPageCsp(sandbox, page);
      expect(csp, page).toContain('https://test.rpc.fastnear.com https://near-testnet.drpc.org https://api.zan.top https://www.googleapis.com');
      expect(csp, page).not.toContain('rpc.testnet.near.org');
    }
    // The same origin twice is listed once.
    expect(authPageMetaCsp({ ...two, rpcFallback: 'https://test.rpc.fastnear.com/other' }, 'export')).toContain(
      'connect-src https://hana-id-api-sandbox-dev.tingtc.workers.dev https://test.rpc.fastnear.com https://www.googleapis.com',
    );
  });

  it('the export window and Passport Home list every second provider: rpcFallback, then each rpcFallbackSpares origin', () => {
    // A spare missing from either policy would block the very read that replaces a failing rpcFallback.
    expect(sandbox.rpcFallbackSpares).toEqual(['https://api.zan.top/near-testnet']);
    const env = { ...sandbox, rpc: 'https://rpc1.example', rpcFallback: 'https://rpc2.example', rpcFallbackSpares: ['https://rpc3.example/near', 'https://rpc4.example'] };
    for (const page of ['export', 'home'] as const) {
      expect(connectSources(env, page).slice(0, 5), page).toEqual([new URL(sandbox.apiUrl).origin, 'https://rpc1.example', 'https://rpc2.example', 'https://rpc3.example', 'https://rpc4.example']);
    }
    // An origin already listed is listed once; spares without rpcFallback are never asked, so never listed.
    expect(connectSources({ ...env, rpcFallbackSpares: ['https://rpc1.example/x', 'https://rpc2.example/y', 'https://rpc3.example'] }, 'export')).toEqual([new URL(sandbox.apiUrl).origin, 'https://rpc1.example', 'https://rpc2.example', 'https://rpc3.example', 'https://www.googleapis.com']);
    // A wildcard or a `;` (which would widen or split connect-src) is never listed.
    expect(connectSources({ ...env, rpcFallbackSpares: ['https://*', 'https://*.zan.top/x', 'https://a;b.zan.top', 'not a url'] }, 'export')).toEqual([new URL(sandbox.apiUrl).origin, 'https://rpc1.example', 'https://rpc2.example', 'https://www.googleapis.com']);
    const { rpcFallback: _f, ...noFallback } = env;
    expect(connectSources(noFallback, 'export')).toEqual([new URL(sandbox.apiUrl).origin, 'https://rpc1.example', 'https://www.googleapis.com']);
    // No other page reads NEAR: none lists a spare.
    for (const p of AUTH_PAGES.filter((x) => x.name !== 'export' && x.name !== 'home')) expect(authPageCsp(sandbox, p.name), p.name).not.toContain('api.zan.top');
  });

  it('the meta policy is the header policy without frame-ancestors (which a <meta> CSP ignores)', () => {
    for (const p of AUTH_PAGES) {
      expect(authPageMetaCsp(sandbox, p.name)).not.toContain('frame-ancestors');
      expect(authPageCsp(sandbox, p.name)).toBe(`${authPageMetaCsp(sandbox, p.name)}; frame-ancestors 'none'`);
    }
  });

  it('the email step’s connect-src is the issuer and the API only (batch 8a), the API only without an issuer', () => {
    // The live manifest may or may not carry an emailIssuer block: strip it for the "without" half.
    const { emailIssuerUrl: _url, emailIss: _iss, ...noIssuer } = sandbox;
    expect(authPageCsp(noIssuer, 'email')).toBe(`${BASE}; connect-src https://hana-id-api-sandbox-dev.tingtc.workers.dev; frame-ancestors 'none'`);
    const withIssuer = { ...noIssuer, emailIssuerUrl: 'https://hana-id-email-sandbox-dev.tingtc.workers.dev', emailIss: 'https://hana-id-email-sandbox-dev.tingtc.workers.dev/v1/email' };
    expect(authPageCsp(withIssuer, 'email')).toBe(
      `${BASE}; connect-src https://hana-id-email-sandbox-dev.tingtc.workers.dev https://hana-id-api-sandbox-dev.tingtc.workers.dev; frame-ancestors 'none'`,
    );
    // The chooser stays fetch-free with email on (D77).
    expect(authPageCsp(withIssuer, 'login')).toBe(`${BASE}; frame-ancestors 'none'`);
  });

  it('passkeys on (the manifest’s `passkey` block, piece 6-2): the sign-in window reaches the API only, as the header does; off: fetch-free', () => {
    const on = { ...sandbox, passkey: { rpId: 'auth.example' } };
    expect(authPageCsp(on, 'login')).toBe(`${BASE}; connect-src https://hana-id-api-sandbox-dev.tingtc.workers.dev; frame-ancestors 'none'`);
    expect(authPageCsp({ ...sandbox, passkey: undefined }, 'login')).toBe(`${BASE}; frame-ancestors 'none'`);
    // No other page's policy changes with it.
    for (const p of AUTH_PAGES.filter((x) => x.name !== 'login')) expect(authPageCsp(on, p.name), p.name).toBe(authPageCsp({ ...sandbox, passkey: undefined }, p.name));
    // sandbox-dev's own build (D1068): the sign-in window reaches its API.
    expect(sandboxEnv.passkey).toEqual({ rpId: new URL(sandboxEnv.authOrigin).hostname });
    expect(authPageCsp(sandboxEnv, 'login')).toContain(`; connect-src ${sandboxEnv.apiUrl}; frame-ancestors 'none'`);
  });

  it('token_first (D270): with an email issuer the callback’s meta policy also lists Google’s tokeninfo, as the header does', () => {
    const { emailIssuerUrl: _url, emailIss: _iss, ...noIssuer } = sandbox;
    const withIssuer = { ...noIssuer, emailIssuerUrl: 'https://hana-id-email-sandbox-dev.tingtc.workers.dev', emailIss: 'https://hana-id-email-sandbox-dev.tingtc.workers.dev/v1/email' };
    // The same string apps/api's pages/host.ts sends (its test pins it): a browser enforces both policies.
    expect(authPageMetaCsp(withIssuer, 'callback')).toBe(`${BASE}; connect-src https://hana-id-api-sandbox-dev.tingtc.workers.dev https://oauth2.googleapis.com https://hana-id-email-sandbox-dev.tingtc.workers.dev`);
    expect(GOOGLE_TOKENINFO_URL.startsWith(`${GOOGLE_TOKENINFO_ORIGIN}/`)).toBe(true);
    // Only the callback: no other page may reach it.
    for (const p of AUTH_PAGES.filter((x) => x.name !== 'callback')) expect(authPageMetaCsp(withIssuer, p.name), p.name).not.toContain('oauth2.googleapis.com');
    // Without an issuer no login can be token_first.
    expect(authPageMetaCsp(noIssuer, 'callback')).toBe(`${BASE}; connect-src https://hana-id-api-sandbox-dev.tingtc.workers.dev`);
  });

  it('batch C11: the pages that show the app’s name add the files origin to img-src in place; the callback doesn’t', () => {
    const files = { ...sandbox, filesOrigin: 'https://files.example' };
    const IMG = "img-src 'self' data: https://files.example";
    expect(LOGO_PAGES).toEqual(['login', 'email', 'approve', 'export', 'share', 'home']);
    for (const p of AUTH_PAGES) {
      const policy = authPageMetaCsp(files, p.name);
      // One img-src only: a browser ignores a repeated directive.
      expect(policy.match(/img-src/gu), p.name).toHaveLength(1);
      expect(imgSources(files, p.name), p.name).toEqual(NO_LOGO.includes(p.name) ? ["'self'", 'data:'] : ["'self'", 'data:', 'https://files.example']);
      // Everything else is the policy without a files origin.
      expect(policy, p.name).toBe(NO_LOGO.includes(p.name) ? authPageMetaCsp(sandbox, p.name) : authPageMetaCsp({ ...sandbox, filesOrigin: undefined }, p.name).replace("img-src 'self' data:", IMG));
    }
    expect(authPageCsp(files, 'login')).toBe(`${BASE.replace("img-src 'self' data:", IMG)}; frame-ancestors 'none'`);
    expect(authPageMetaCsp(files, 'callback')).not.toContain('files.example');
    // The origin alone, whatever the manifest value carries after it; an env without the dashboard blocks: no change.
    expect(authPageMetaCsp({ ...sandbox, filesOrigin: 'https://files.example/' }, 'approve')).toContain(`${IMG};`);
    const { filesOrigin: _f, ...noFiles } = files;
    for (const p of AUTH_PAGES) expect(authPageMetaCsp(noFiles, p.name), p.name).toContain("img-src 'self' data:;");
  });

  it('serves the ten pages at the spec’s paths (D411 adds /share-email, Hana Home /home and /home/callback, D866 the support pages)', () => {
    expect(AUTH_PAGES.map((p) => [p.path, p.file])).toEqual([
      ['/login', 'login.html'],
      ['/login/email', 'login/email.html'],
      ['/login/callback', 'login/callback.html'],
      ['/approve', 'approve.html'],
      ['/export', 'export.html'],
      ['/share-email', 'share-email.html'],
      ['/home', 'home.html'],
      ['/home/callback', 'home/callback.html'],
      ['/email/unlock', 'email/unlock.html'],
      ['/email/confirm', 'email/confirm.html'],
    ]);
    // Hana Home: the API, Google's JWKS and the two NEAR providers (opening a wallet reads the chain, a linked identity's
    // path on both, D263): the export window's origins, plus the email issuer in an env with one (its email sign-in, H10).
    const { rpcFallbackSpares: _spares, ...noSpares } = sandbox;
    const withBoth = { ...noSpares, rpc: 'https://rpc1.example', rpcFallback: 'https://rpc2.example', emailIssuerUrl: 'https://issuer.example' };
    expect(connectSources(withBoth, 'home')).toEqual([new URL(sandbox.apiUrl).origin, 'https://rpc1.example', 'https://rpc2.example', 'https://www.googleapis.com', 'https://issuer.example']);
    expect(connectSources(withBoth, 'home')).toEqual([...connectSources(withBoth, 'export'), 'https://issuer.example']);
    const { rpcFallback: _none, emailIssuerUrl: _noIssuer, ...single } = withBoth;
    expect(connectSources(single, 'home')).toEqual([new URL(sandbox.apiUrl).origin, 'https://rpc1.example', 'https://www.googleapis.com']);
    expect(connectSources(single, 'home')).toEqual(connectSources(single, 'export'));
    // The exit client's callback (D491): the relay write to the API, nothing else, even in an env with an email issuer.
    expect(connectSources(withBoth, 'home-callback')).toEqual([new URL(sandbox.apiUrl).origin]);
    // D411: the sheet reads the address from the API, nothing else.
    expect(connectSources(sandbox, 'share')).toEqual([new URL(sandbox.apiUrl).origin]);
    // D866: the support pages press the issuer, nothing else; without an issuer they fetch nothing.
    for (const p of ['unlock', 'confirm'] as const) {
      expect(connectSources(withBoth, p)).toEqual(['https://issuer.example']);
      expect(connectSources(single, p)).toEqual([]);
      expect(authPageCsp(single, p)).toBe(`${BASE}; frame-ancestors 'none'`);
    }
  });

  it('page HTML escapes what it writes into attributes', () => {
    const html = pageHtml(sandbox, AUTH_PAGES[0]!, '/assets/a"b.js', '/assets/c.css', '0485faa1c2d3');
    expect(html).toContain('src="/assets/a&quot;b.js"');
  });

  it('D384: every page carries its build id in one <meta name="hana-build">; nothing else is accepted as one', () => {
    for (const page of AUTH_PAGES) {
      const html = pageHtml(sandbox, page, '/assets/a.js', '/assets/c.css', '0485faa1c2d3-dirty');
      expect(html).toContain('<meta name="hana-build" content="0485faa1c2d3-dirty">');
      expect(parseBuildMeta(html)?.id).toBe('0485faa1c2d3-dirty');
      expect(() => pageHtml(sandbox, page, '/assets/a.js', '/assets/c.css', '"><script>')).toThrow(/build id/u);
    }
  });

  it('every page opts out of browser auto-translation (AUTH-4)', () => {
    for (const page of AUTH_PAGES) {
      const html = pageHtml(sandbox, page, '/assets/a.js', '/assets/c.css', '0485faa1c2d3');
      expect(html).toContain('<html lang="en" translate="no">');
      expect(html).toContain('<meta name="google" content="notranslate">');
    }
  });

  it('the logos switch: `data-logos` on the approval page alone, and only with it on; every other page’s document is the same', () => {
    for (const page of AUTH_PAGES) {
      const off = pageHtml(sandbox, page, '/assets/a.js', '/assets/c.css', '0485faa1c2d3');
      const on = pageHtml({ ...sandbox, logos: true }, page, '/assets/a.js', '/assets/c.css', '0485faa1c2d3');
      expect(off).not.toContain('data-logos');
      expect(on).toBe(page.name === 'approve' ? off.replace('translate="no">', 'translate="no" data-logos>') : off);
    }
    // The stylesheet's one rule that depends on it: amounts under their token in a very narrow window.
    const css = readFileSync(join(import.meta.dirname, '../../src/auth/css/approval.css'), 'utf8');
    const narrow = /@media \(max-width: 300px\) \{\n([\s\S]*?)\n\}/u.exec(css)?.[1] ?? '';
    const selectors = [...narrow.matchAll(/^ {2}(\S.*) \{$/gmu)].map((m) => m[1] as string);
    expect(selectors).toHaveLength(4);
    for (const s of selectors) expect(s).toMatch(/^:where\(html\[data-logos\]\) \.move/u);
  });
});

describe('per-env build', () => {
  let out: string;
  let built: BuiltEnv;
  // A second env with its own signer, relayer and origins, to show each bundle carries only its env's constants.
  const prod: HanaEnv = {
    ...sandboxEnv,
    name: 'prod-test',
    signer: 'hana-signer-prod.example',
    relayer: 'hana-relayer-prod.example',
    apiUrl: 'https://api.hana-prod.example',
    vaultOrigin: 'https://vault.hana-prod.example',
    authOrigin: 'https://auth.hana-login.example',
    devEnv: false,
    filesOrigin: 'https://files.hana-prod.example',
  };
  let builtProd: BuiltEnv;

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), 'hana-auth-pages-'));
    built = await buildAuthPages(sandboxEnv, out, '0485faa1c2d3');
    builtProd = await buildAuthPages(prod, out, '0485faa1c2d3');
  }, 60_000);
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? files(p) : [p];
    });
  const assetText = (b: BuiltEnv) => files(join(b.dir, ASSET_DIR)).filter((f) => f.endsWith('.js')).map((f) => readFileSync(f, 'utf8')).join('\n');

  it('passkey piece 6-1: no page calls a WebAuthn Signal API (nothing ever asks a browser to forget a passkey)', () => {
    for (const b of [built, builtProd]) expect(assetText(b)).not.toMatch(/signal(?:Unknown|AllAccepted)Credentials?|signalCurrentUserDetails/u);
  });

  it('writes every page with a meta CSP, one same-origin stylesheet and one same-origin module script, nothing inline', () => {
    for (const page of AUTH_PAGES) {
      const html = readFileSync(join(built.dir, page.file), 'utf8');
      expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${authPageMetaCsp(sandboxEnv, page.name)}">`);
      const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gu)];
      // D1118: the load watcher (no attributes, its text exactly LOAD_WATCH_JS), then the module (no text).
      expect(scripts).toHaveLength(2);
      expect(scripts[0]?.[1]).toBe('');
      expect(scripts[0]?.[2]).toBe(LOAD_WATCH_JS);
      expect(scripts[1]?.[1]).toMatch(/^ type="module" src="\/assets\/[a-z]+(?:-[a-z]+)?-[A-Z0-9]+\.js" integrity="sha384-[A-Za-z0-9+\/]{64}" data-hana$/u);
      expect(scripts[1]?.[2]).toBe('');
      expect(html).not.toMatch(/<style|\sstyle=|\son[a-z]+=/u);
      // No URL to another origin, except inside the CSP itself and the callback's preconnect hints (D994), which name
      // only origins of that page's own connect-src and load nothing.
      const hints = [...html.matchAll(/<link rel="preconnect" href="([^"]+)" crossorigin>\n/gu)];
      expect(hints.map((m) => m[1])).toEqual(authPagePreconnect(sandboxEnv, page.name));
      expect(hints.length > 0).toBe(page.name === 'callback');
      expect(html.replace(/content="[^"]*"/gu, '').replace(/<link rel="preconnect" [^>]*>/gu, '')).not.toMatch(/https?:\/\//u);
      const links = [...html.matchAll(/<link\b[^>]*href="([^"]+)"/gu)].map((m) => m[1]);
      // D979: the stylesheet, then the module's own chunks as modulepreload hints (same origin, under script-src 'self').
      expect(links).toEqual([...hints.map((m) => m[1]), built.pages[page.name].stylesheet, ...built.pages[page.name].preload]);
      for (const chunk of built.pages[page.name].preload) {
        expect(chunk).toMatch(/^\/assets\/chunks\/chunk-[A-Z0-9]+\.js$/u);
        expect(html).toContain(`<link rel="modulepreload" href="${chunk}" integrity="${integrityOf(readFileSync(join(built.dir, chunk.slice(1))))}" data-hana>`);
        expect(existsSync(join(built.dir, chunk.slice(1)))).toBe(true);
      }
      expect(built.pages[page.name].stylesheet).toMatch(/^\/assets\/auth-[A-Z0-9]+\.css$/u);
      expect(existsSync(join(built.dir, built.pages[page.name].script.slice(1)))).toBe(true);
      expect(existsSync(join(built.dir, built.pages[page.name].stylesheet.slice(1)))).toBe(true);
    }
  });

  it('D979: each page preloads exactly the chunks its module imports statically, and the sign-in pages have some', () => {
    const importsOf = (url: string): string[] =>
      [...readFileSync(join(built.dir, url.slice(1)), 'utf8').matchAll(/(?:\}\s*from|\bimport)\s*"(\.\.?\/[^"]+)"/gu)].map((m) => new URL(m[1] as string, `https://auth.test${url}`).pathname);
    for (const page of AUTH_PAGES) {
      const { script, preload } = built.pages[page.name];
      const want = new Set<string>();
      const queue = [script];
      while (queue.length > 0) for (const i of importsOf(queue.shift() as string)) if (!want.has(i)) (want.add(i), queue.push(i));
      expect(new Set(preload), page.name).toEqual(want);
    }
    for (const name of ['login', 'callback'] as const) expect(built.pages[name].preload.length, name).toBeGreaterThan(0);
  });

  it('the coin and network logos are in the approval page’s own files only: no other page loads one, and where they came from is in none', () => {
    const inFiles = (script: string, preload: readonly string[]) => [script, ...preload].filter((u) => readFileSync(join(built.dir, u.slice(1)), 'utf8').includes(MARK_ART.usdc as string));
    for (const page of AUTH_PAGES) {
      const { script, preload } = built.pages[page.name];
      expect(inFiles(script, preload), page.name).toHaveLength(page.name === 'approve' ? 1 : 0);
      for (const u of [script, ...preload]) expect(readFileSync(join(built.dir, u.slice(1)), 'utf8'), page.name).not.toContain(MARK_SOURCES.usdc.originalSha256);
    }
  });

  /** The faces src/auth/fonts.css declares (D765, D789): Plex Sans for text, Plex Mono for codes (Home's lockup is outlined). */
  const FACES = ['ibm-plex-mono-400', 'ibm-plex-mono-500', 'ibm-plex-sans-400', 'ibm-plex-sans-500', 'ibm-plex-sans-600'];

  it('D426, D765: the brand’s fonts are files on this origin, under /assets/files/, with their OFL licences beside them', () => {
    const filesDir = join(built.dir, ASSET_DIR, FILES_DIR);
    const shipped = readdirSync(filesDir).sort();
    // The faces the pages use (fonts.css), content-hashed, and one licence per family.
    const fonts = shipped.filter((f) => f.endsWith('.woff2'));
    expect(fonts.map((f) => f.replace(/-[A-Z0-9]+\.woff2$/u, '')).sort()).toEqual(FACES);
    const licences = shipped.filter((f) => !f.endsWith('.woff2'));
    expect(licences).toEqual(['OFL-IBMPlexMono.txt', 'OFL-IBMPlexSans.txt']);
    for (const l of licences) {
      const brandOfl = readFileSync(fileURLToPath(import.meta.resolve(`@hana-id/brand/fonts/${l}`)));
      expect(readFileSync(join(filesDir, l)).equals(brandOfl), l).toBe(true);
    }
    // Each is the brand's own file, byte for byte (its sha256 in @hana-id/brand's manifest), and no Montserrat is left.
    const hashes = new Set(FONT_FILES.map((f) => f.sha256));
    for (const f of fonts) expect(hashes.has(createHash('sha256').update(readFileSync(join(filesDir, f))).digest('hex')), f).toBe(true);
    expect(shipped.join(' ')).not.toMatch(/montserrat/iu);
  });

  it('D426, D765: the stylesheet loads only those files, relatively from this origin, with font-display optional', () => {
    const css = readFileSync(join(built.dir, built.pages.login.stylesheet.slice(1)), 'utf8');
    const urls = [...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gu)].map((m) => m[1]!);
    // The fonts, and the design system's one data: URI (select.jp-input's chevron, an image under img-src 'self' data:).
    const fontUrls = urls.filter((u) => !u.startsWith('data:'));
    expect(fontUrls).toHaveLength(FACES.length);
    for (const u of fontUrls) {
      expect(u).toMatch(/^\.\/files\/[\w-]+\.woff2$/u);
      expect(existsSync(join(built.dir, ASSET_DIR, u))).toBe(true);
    }
    const dataUris = css.match(/url\("data:[^"]*"\)/gu) ?? [];
    expect(dataUris).toHaveLength(1);
    expect(dataUris[0]).toMatch(/^url\("data:image\/svg\+xml,/u);
    expect(css).toMatch(/select\.jp-input\{[^}]*background-image:url\("data:image\/svg\+xml,/u);
    const rest = css.replace(/url\("data:image\/svg\+xml,[^"]*"\)/u, '');
    expect(rest).not.toMatch(/@import|https?:|data:|\/\//u);
    const faces = [...css.matchAll(/@font-face\{([^}]*)\}/gu)].map((m) => m[1]!);
    expect(faces).toHaveLength(FACES.length);
    for (const f of faces) expect(f).toContain('font-display:optional');
    // The design system's tokens and components are in, the old brand's are gone, and every page shares this stylesheet.
    expect(css).toContain('--jp-primary:');
    expect(css).toContain('.jp-modal{');
    expect(css).not.toMatch(/--hana-|Montserrat/u);
    for (const page of AUTH_PAGES) expect(built.pages[page.name].stylesheet).toBe(built.pages.login.stylesheet);
  });

  it('D765: no --hana- variable and no colour of its own in the pages’ stylesheets: only the brand’s tokens', () => {
    const dir = new URL('../../src/auth/', import.meta.url);
    const sheets = ['auth.css', ...readdirSync(new URL('css/', dir)).map((f) => `css/${f}`)];
    for (const f of sheets) {
      const css = readFileSync(new URL(f, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
      expect(css, f).not.toMatch(/--hana-|Montserrat/u);
      expect(css, f).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/iu);
    }
  });

  it('D426, D765: the faces in src/auth/fonts.css are the brand’s files with the brand’s unicode-range', () => {
    const own = readFileSync(new URL('../../src/auth/fonts.css', import.meta.url), 'utf8');
    const brand = readFileSync(fileURLToPath(import.meta.resolve('@hana-id/brand/fonts.css')), 'utf8');
    const faces = (css: string) =>
      new Map([...css.matchAll(/@font-face\s*\{([^}]*)\}/gu)].map((m) => [/url\('[^']*\/(\w[\w-]*\.woff2)'\)/u.exec(m[1]!)![1]!, /unicode-range:([^;]*);/u.exec(m[1]!)![1]!.trim()]));
    const mine = faces(own);
    const theirs = faces(brand);
    expect([...mine.keys()].sort()).toEqual(FACES.map((f) => `${f}.woff2`));
    for (const [file, range] of mine) expect(range, file).toBe(theirs.get(file));
  });

  it('D765: every popup has the one badge after its content, outside #app: the mark inline and the brand’s words only', () => {
    for (const page of AUTH_PAGES.filter((p) => p.name !== 'home')) {
      const html = readFileSync(join(built.dir, page.file), 'utf8');
      expect(html.split(PASSPORT_BADGE), page.name).toHaveLength(2);
      expect(html, page.name).toContain(`<body class="popup"><div class="jp-modal popup-modal"><main id="app"><noscript>${BRAND.product} needs JavaScript to continue.</noscript></main>${LOAD_FAILED_HTML}${PASSPORT_BADGE}</div></body>`);
      expect(html, page.name).not.toContain('home-top');
    }
    expect(PASSPORT_BADGE).not.toMatch(/https?:|href|<image|<use|<img|style=|\son[a-z]+=|<script/iu);
    // Its only text is the badge's: nothing a reader could take for the app's name, nothing a partner controls.
    expect(PASSPORT_BADGE.replace(/<[^>]+>/gu, '')).toBe(BRAND.badge);
    expect(BRAND.badge).toBe('Secured by Journear Passport');
    // The mark is decorative (the words beside it name the brand), the brand's two shapes (D789).
    expect(PASSPORT_BADGE).toContain('aria-hidden="true"');
    expect(PASSPORT_BADGE).toContain(`viewBox="${MARK_VIEWBOX}"`);
    expect(PASSPORT_BADGE).toContain(`<path class="card" d="${MARK_CARD}"></path><path class="bracket" d="${MARK_BRACKET}"></path>`);
  });

  describe('D1118: the load watcher, the one inline script of every page', () => {
    const sha256Source = (text: string): string => `'sha256-${createHash('sha256').update(Buffer.from(text, 'utf8')).digest('base64')}'`;

    it('every built page: the policy allows exactly the inline script it carries, by its SHA-256, and no other inline script', () => {
      for (const b of [built, builtProd]) {
        const env = b === built ? sandboxEnv : prod;
        for (const page of AUTH_PAGES) {
          const html = readFileSync(join(b.dir, page.file), 'utf8');
          const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map((m) => m[1] as string);
          expect(inline, page.name).toHaveLength(1);
          const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/u.exec(html)?.[1] ?? '';
          // The policy's script-src, as written in the page: 'self' and the hash of exactly the bytes between the tags.
          const scriptSrc = meta.split('; ').filter((d) => d.startsWith('script-src '));
          expect(scriptSrc, page.name).toEqual([`script-src 'self' ${sha256Source(inline[0] as string)}`]);
          expect(scriptSrc[0]).toBe(AUTH_SCRIPT_SRC);
          expect(meta).toBe(authPageMetaCsp(env, page.name));
          expect(html, page.name).not.toMatch(/unsafe-inline|unsafe-eval|unsafe-hashes|strict-dynamic/u);
        }
      }
    });

    it('it comes right after the meta policy, before the title, every link and the module; the line is there, hidden, outside #app', () => {
      for (const page of AUTH_PAGES) {
        const html = readFileSync(join(built.dir, page.file), 'utf8');
        const head = html.slice(html.indexOf('<head>'), html.indexOf('</head>'));
        const lines = head.split('\n');
        const at = lines.findIndex((l) => l.startsWith('<script>'));
        expect(lines[at - 1], page.name).toMatch(/^<meta http-equiv="Content-Security-Policy" /u);
        expect(lines[at], page.name).toBe(loadWatchTag());
        expect(lines.slice(0, at).some((l) => /<link|<script|<title/u.test(l)), page.name).toBe(false);
        const body = html.slice(html.indexOf('<body'));
        expect(body.split(LOAD_FAILED_HTML), page.name).toHaveLength(2);
        expect(body.indexOf(LOAD_FAILED_HTML)).toBeGreaterThan(body.indexOf('</main>'));
      }
      // Empty: the watcher writes the words and the button only when it shows the line, so a healthy page has no
      // extra text or button (approve-in-click and support-pages e2e read every button of a page).
      expect(LOAD_FAILED_HTML).toBe('<div id="load-failed" class="load-failed" role="alert" hidden></div>');
      expect(LOAD_FAILED_HTML).not.toMatch(/https?:|href|style=|\son[a-z]+=|<script/iu);
    });

    it('the build marks its own module, modulepreload and stylesheet tags with data-hana, and nothing else', () => {
      for (const page of AUTH_PAGES) {
        const html = readFileSync(join(built.dir, page.file), 'utf8');
        const tags = [...html.matchAll(/<(?:script|link)\b[^>]*>/gu)].map((m) => m[0]);
        const marked = tags.filter((t) => / data-hana>$/u.test(t));
        expect(marked.length, page.name).toBe(2 + built.pages[page.name].preload.length);
        for (const t of marked) expect(t, page.name).toMatch(/^<(?:script type="module" src|link rel="(?:stylesheet|modulepreload)" href)="\/assets\//u);
        expect(tags.filter((t) => !marked.includes(t)).every((t) => t === '<script>' || t.startsWith('<link rel="preconnect"')), page.name).toBe(true);
      }
    });

    it('the hash is the watcher’s; the build refuses a watcher whose text the policy would block, or that could end its own tag', () => {
      expect(LOAD_WATCH_HASH).toBe(sha256Source(LOAD_WATCH_JS));
      expect(scriptHashSource(LOAD_WATCH_JS)).toBe(LOAD_WATCH_HASH);
      expect(AUTH_SCRIPT_SRC).toBe(`script-src 'self' ${LOAD_WATCH_HASH}`);
      expect(loadWatchTag()).toBe(`<script>${LOAD_WATCH_JS}</script>`);
      // One character more and the hash no longer matches: the build stops instead of writing a page with no watcher.
      expect(() => loadWatchTag(`${LOAD_WATCH_JS} `)).toThrow(/hashes to/u);
      expect(() => loadWatchTag(LOAD_WATCH_JS, "'sha256-AAAA'")).toThrow(/hashes to/u);
      const close = 'var a="</script>";';
      expect(() => loadWatchTag(close, scriptHashSource(close))).toThrow(/must not contain/u);
      const comment = 'var a="<!--";';
      expect(() => loadWatchTag(comment, scriptHashSource(comment))).toThrow(/must not contain/u);
    });

    it('the vault page’s base policy keeps script-src \'self\' alone; only the auth pages add the hash', () => {
      expect(BASE_CSP).toContain("script-src 'self'");
      expect(BASE_CSP.some((d) => d.includes('sha256-'))).toBe(false);
    });

    it('the module never carries the watcher’s text: only startPage is bundled', () => {
      for (const b of [built, builtProd]) expect(assetText(b)).not.toContain(LOAD_WATCH_JS.slice(0, 60));
      // The line's words are the watcher's own, in its inline text only (written into the page when it shows the line).
      expect(LOAD_FAILED_TEXT).toEqual({ line: 'Couldn’t load.', button: 'Try again' });
    });
  });

  it('D765: Passport Home has the Journear lockup above its content, and no popup badge', () => {
    const html = readFileSync(join(built.dir, 'home.html'), 'utf8');
    expect(html).toContain(`<body class="home-page">${HOME_HEADER}<main id="app">`);
    expect(html).not.toContain('passport-badge');
    expect(HOME_HEADER).toContain(`role="img" aria-label="${BRAND.product}"`);
    expect(HOME_HEADER).not.toMatch(/https?:\/\/(?!www\.w3\.org)|href|<image|<use|<img|style=|\son[a-z]+=|<script/iu);
    // D789: the brand's lockup, drawn from @hana-id/brand's LOCKUP: the mark, then "Journear" and "PASSPORT" outlined
    // (no live text, so no face to wait for), laid out as logo/journear-lockup.svg.
    expect(HOME_HEADER.replace(/<[^>]+>/gu, '')).toBe('');
    expect(HOME_HEADER).toContain(`viewBox="${LOCKUP.viewBox}"`);
    expect(HOME_HEADER).toContain(`<g transform="${LOCKUP.mark}"><path class="card" d="${MARK_CARD}"></path><path class="bracket" d="${MARK_BRACKET}"></path></g>`);
    expect(HOME_HEADER).toContain(`<path class="word" transform="${LOCKUP.word.transform}" d="${LOCKUP.word.d}"></path>`);
    expect(HOME_HEADER).toContain(`<path class="sub" transform="${LOCKUP.sub.transform}" d="${LOCKUP.sub.d}"></path>`);
  });

  it('batch C11: an env with a files origin builds it into the logo pages’ meta img-src, and not the callback’s', () => {
    for (const page of AUTH_PAGES) {
      const html = readFileSync(join(builtProd.dir, page.file), 'utf8');
      expect(html, page.name).toContain(`<meta http-equiv="Content-Security-Policy" content="${authPageMetaCsp(prod, page.name)}">`);
      expect(html.includes("img-src 'self' data: https://files.hana-prod.example;"), page.name).toBe(!NO_LOGO.includes(page.name));
    }
    // sandbox-dev's manifest has its dashboard blocks (M4): its logo pages carry its files origin the same way.
    expect(sandboxEnv.filesOrigin).toBe(loadEnv('sandbox-dev').files!.origin);
    for (const page of AUTH_PAGES) {
      const html = readFileSync(join(built.dir, page.file), 'utf8');
      expect(html.includes(`img-src 'self' data: ${sandboxEnv.filesOrigin};`), page.name).toBe(!NO_LOGO.includes(page.name));
    }
  });

  it('D1076: sandbox-dev’s build has the EVM preview on: /approve’s meta connect-src names its four providers, and no other page does', () => {
    const providers = ['https://base-sepolia-rpc.publicnode.com', 'https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.base.org', 'https://sepolia.drpc.org'];
    expect(Object.keys(sandboxEnv.evmPreview ?? {}).sort()).toEqual(['11155111', '84532']);
    for (const page of AUTH_PAGES) {
      const html = readFileSync(join(built.dir, page.file), 'utf8');
      for (const o of providers) expect(html.includes(o), `${page.name} ${o}`).toBe(page.name === 'approve');
    }
    // The staff demo's mainnet previews' providers beside them (the manifest's `evm.mainnet.preview`), and nothing else.
    expect(authPageMetaCsp(sandboxEnv, 'approve')).toContain('connect-src https://base-rpc.publicnode.com https://base-sepolia-rpc.publicnode.com https://ethereum-sepolia-rpc.publicnode.com https://mainnet.base.org https://rpc.soniclabs.com https://sepolia.base.org https://sepolia.drpc.org https://sonic-rpc.publicnode.com');
  });

  it('loads no third-party script: bundles import only their own chunks', () => {
    for (const f of files(join(built.dir, ASSET_DIR)).filter((x) => x.endsWith('.js'))) {
      const src = readFileSync(f, 'utf8');
      // esbuild's static imports (`import{a as b}from"./chunks/…"`) and any dynamic import.
      for (const m of src.matchAll(/\}\s*from\s*"([^"]+)"|\bimport\s*\(\s*["'`]([^"'`]+)/gu)) expect(m[1] ?? m[2]).toMatch(/^\.\.?\//u);
      expect(src).not.toMatch(/https?:\/\/[^"'`\s]*\.m?js\b/u);
      expect(src).not.toMatch(/accounts\.google\.com\/gsi/u);
    }
  });

  it('inlines each env’s own pinned constants', () => {
    const sandboxJs = assetText(built);
    const prodJs = assetText(builtProd);
    for (const v of [sandboxEnv.signer, sandboxEnv.relayer, sandboxEnv.vaultOrigin, sandboxEnv.authOrigin, sandboxEnv.ckdNetworkKey]) expect(sandboxJs).toContain(v);
    for (const v of [prod.signer, prod.relayer, prod.vaultOrigin, prod.authOrigin]) expect(prodJs).toContain(v);
    expect(prodJs).not.toContain(sandboxEnv.signer);
    expect(sandboxJs).not.toContain(prod.signer);
    expect(prodJs).not.toContain('__HANA_ENV__');
  });

  it('lays out the auth origin’s own assets root, as the auth Worker serves it: <env>/auth/<path>.html and /assets/…', () => {
    expect(built.dir).toBe(join(out, 'sandbox-dev', ORIGIN_DIR));
    expect(builtProd.dir).toBe(join(out, 'prod-test', 'auth'));
    // The Worker (apps/api src/pages/host.ts) serves `/login` from `<root>/login.html`, and so on for each route.
    for (const page of AUTH_PAGES) expect(existsSync(join(built.dir, `${page.path.slice(1)}.html`))).toBe(true);
    // Nothing is written next to the origin roots, so the vault root (<env>/vault) holds only the vault's files.
    expect(readdirSync(join(out, 'sandbox-dev'))).toEqual(['auth']);
    expect(readdirSync(built.dir).sort()).toEqual([HEADERS_FILE, ASSET_DIR, 'approve.html', 'email', 'export.html', 'home', 'home.html', 'login', 'login.html', 'share-email.html'].sort());
    expect(readdirSync(join(built.dir, 'email')).sort()).toEqual(['confirm.html', 'unlock.html']);
    expect(readdirSync(join(built.dir, 'login')).sort()).toEqual(['callback.html', 'email.html']);
    expect(readdirSync(join(built.dir, 'home'))).toEqual(['callback.html']);
  });

  describe('D994 (cut 8): browsers may keep the content-hashed files for an hour', () => {
    /** Cloudflare's `_headers` rule match for the one form the build writes: a path with one `*` that takes anything. */
    const ruleFor = (path: string): string | undefined =>
      KEPT_PATHS.find((rule) => {
        const [head, tail] = rule.split('*') as [string, string];
        return path.startsWith(head) && path.endsWith(tail) && path.length >= head.length + tail.length;
      });

    it('the lifetime is one constant, one hour (the Tech Lead’s choice): no `immutable`, nothing used past the hour without asking again', () => {
      expect(KEPT_SECONDS).toBe(3_600);
      expect(KEPT_CACHE).toBe('public, max-age=3600, must-revalidate');
      expect(KEPT_CACHE).toBe(`public, max-age=${KEPT_SECONDS}, must-revalidate`);
      expect(KEPT_CACHE).not.toMatch(/immutable|stale-while-revalidate|stale-if-error/u);
    });

    it('writes `_headers` at the auth root: three rules, one header each, nothing else', () => {
      expect(HEADERS_FILE).toBe('_headers');
      expect(KEPT_PATHS).toEqual(['/assets/*.js', '/assets/*.css', '/assets/files/*.woff2']);
      const text = readFileSync(join(built.dir, HEADERS_FILE), 'utf8');
      expect(text).toBe(assetHeaders());
      expect(text).toBe(
        ['/assets/*.js', '  Cache-Control: public, max-age=3600, must-revalidate', '/assets/*.css', '  Cache-Control: public, max-age=3600, must-revalidate', '/assets/files/*.woff2', '  Cache-Control: public, max-age=3600, must-revalidate', ''].join(
          '\n',
        ),
      );
      // The same for every env: nothing of an env is in it.
      expect(readFileSync(join(builtProd.dir, HEADERS_FILE), 'utf8')).toBe(text);
    });

    it('every file a rule reaches is named by its content’s hash; the pages and the licences are reached by none', () => {
      const all = files(built.dir).map((f) => `/${f.slice(built.dir.length + 1).split('\\').join('/')}`);
      const kept = all.filter((path) => ruleFor(path));
      expect(kept.length).toBeGreaterThan(10);
      for (const path of kept) expect(path, path).toMatch(HASHED_FILE);
      const asked = all.filter((path) => !ruleFor(path)).sort();
      // Asked for again on every load: the ten pages (the Worker sends them `no-store` itself), the rules' own file
      // (never served) and the fonts' licence texts.
      const licences = asked.filter((path) => path.startsWith(`/${ASSET_DIR}/`));
      expect(licences.length).toBeGreaterThan(0);
      for (const path of licences) expect(path).toMatch(/^\/assets\/files\/OFL-[A-Za-z]+\.txt$/u);
      expect(asked.filter((path) => !licences.includes(path))).toEqual([`/${HEADERS_FILE}`, ...AUTH_PAGES.map((p) => `/${p.file}`)].sort());
      // Every script, stylesheet and font the pages name is among the kept ones.
      for (const page of AUTH_PAGES) for (const url of [built.pages[page.name].script, built.pages[page.name].stylesheet, ...built.pages[page.name].preload]) expect(kept, url).toContain(url);
    });

    it('a hashed file’s name follows its content: another build id changes no name, another env’s constants change them', () => {
      const names = (b: BuiltEnv) => files(join(b.dir, ASSET_DIR)).map((f) => f.slice(b.dir.length)).filter((f) => f.endsWith('.js')).sort();
      // prod-test inlines other constants: its bundles are other files under other names (never the same name).
      const shared = names(built).filter((n) => names(builtProd).includes(n));
      for (const n of shared) expect(readFileSync(join(built.dir, n), 'utf8'), n).toBe(readFileSync(join(builtProd.dir, n), 'utf8'));
      expect(built.pages.login.script).not.toBe(builtProd.pages.login.script);
    });

    it('the build refuses to write the rules over a script, stylesheet or font that has no hash in its name, or that it did not write', () => {
      const ok = ['login-ABCDEFGH.js', 'chunks/chunk-A2B3C4D5.js', 'auth-ZZZZZZZZ.css', 'files/inter-QRSTUVWX.woff2', 'files/OFL-Inter.txt'];
      expect(keptProblem(ok, new Set(ok))).toBeNull();
      expect(keptProblem([...ok, 'vault.js'], new Set([...ok, 'vault.js']))).toBe('vault.js has no content hash in its name');
      expect(keptProblem([...ok, 'files/font.woff2'], new Set(ok))).toBe('files/font.woff2 has no content hash in its name');
      expect(keptProblem([...ok, 'auth-abcdefgh.css'], new Set(ok))).toBe('auth-abcdefgh.css has no content hash in its name');
      expect(keptProblem([...ok, 'left-ABCDEFGH.js'], new Set(ok))).toBe('left-ABCDEFGH.js was not written by this build');
      // Anything a rule can't reach is not its business.
      expect(keptProblem([...ok, 'files/notes.txt', 'x.map'], new Set(ok))).toBeNull();
    });

    it('every page names its stylesheet, its module and each of the module’s chunks with that file’s own sha384, the chunks before the module', () => {
      for (const page of AUTH_PAGES) {
        const html = readFileSync(join(built.dir, page.file), 'utf8');
        const { script, stylesheet, preload } = built.pages[page.name];
        const sri = (url: string) => integrityOf(readFileSync(join(built.dir, url.slice(1))));
        expect(html).toContain(`<link rel="stylesheet" href="${stylesheet}" integrity="${sri(stylesheet)}" data-hana>`);
        expect(html).toContain(`<script type="module" src="${script}" integrity="${sri(script)}" data-hana></script>`);
        // One integrity value per tag that loads a file, and no tag that loads one without it.
        const loading = [...html.matchAll(/<(?:link rel="(?:stylesheet|modulepreload)"|script type="module")[^>]*>/gu)].map((m) => m[0]);
        expect(loading).toHaveLength(2 + preload.length);
        for (const tag of loading) expect(tag, tag).toMatch(/ integrity="sha384-[A-Za-z0-9+\/]{64}" data-hana>$/u);
        // A chunk's load starts from its link, with its value, before the module that imports it is asked for.
        for (const chunk of preload) expect(html.indexOf(`href="${chunk}"`), chunk).toBeLessThan(html.indexOf('<script type="module"'));
        // Every chunk the module imports statically, at any depth, is one of those links (none is loaded unnamed).
        const seen = new Set<string>();
        const queue = [script];
        while (queue.length > 0) {
          const from = queue.shift() as string;
          const text = readFileSync(join(built.dir, from.slice(1)), 'utf8');
          for (const m of text.matchAll(/(?:from|import)\s*"(\.{1,2}\/[^"]+\.js)"/gu)) {
            const url = new URL(m[1] as string, `https://x.example${from}`).pathname;
            expect(existsSync(join(built.dir, url.slice(1))), `${from} imports ${url}`).toBe(true);
            if (!seen.has(url)) {
              seen.add(url);
              queue.push(url);
            }
          }
        }
        expect([...seen].sort()).toEqual([...preload].sort());
      }
    });

    it('no bundle imports anything later than the page’s load (`import()`): there would be no tag to carry its integrity', () => {
      expect(assetText(built)).not.toMatch(/\bimport\s*\(/u);
    });

    describe('the build refuses a later import, in both forms esbuild leaves one', () => {
      /** Bundles `source` (with a second file beside it) as the pages' build does, in memory. */
      const bundle = async (source: string) => {
        // The real path: esbuild names its outputs relative to it (macOS's temp directory is behind a link).
        const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hana-late-import-')));
        try {
          writeFileSync(join(dir, 'entry.ts'), source);
          writeFileSync(join(dir, 'lazy.ts'), 'export const lazy = 1;\n');
          const r = await esbuild({ absWorkingDir: dir, entryPoints: { entry: 'entry.ts' }, bundle: true, splitting: true, format: 'esm', platform: 'browser', minify: true, outdir: join(dir, 'out'), metafile: true, write: false, logLevel: 'silent' });
          const text = new Map(r.outputFiles.map((f) => [f.path, f.text]));
          return { r, problem: lateImportProblem(r.metafile.outputs, (out) => text.get(join(dir, out)) ?? '') };
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      };

      it('a file imported by name: esbuild lists it as a dynamic import', async () => {
        const { r, problem } = await bundle("export const late = () => import('./lazy.ts');\n");
        expect(Object.values(r.metafile.outputs).flatMap((o) => o.imports.map((i) => i.kind))).toContain('dynamic-import');
        expect(problem).toMatch(/^out\/entry\.js \(built from entry\.ts\) imports out\/lazy-[A-Z0-9]+\.js with import\(\), which no integrity value would cover$/u);
      }, 30_000);

      it('a file imported through a variable: esbuild lists nothing and warns of nothing; the output’s text gives it away', async () => {
        const { r, problem } = await bundle('const which = (globalThis as { x?: string }).x ?? "";\nexport const late = () => import(which);\n');
        expect(Object.values(r.metafile.outputs).flatMap((o) => o.imports)).toEqual([]);
        expect(r.warnings).toEqual([]);
        expect(problem).toBe('out/entry.js (built from entry.ts) has an import() esbuild did not bundle, which no integrity value would cover');
      }, 30_000);

      it('the message names the output’s source files from the metafile: all of a few, the first twelve of many, none when there are none', () => {
        const text = () => 'x=()=>import(y)';
        const many = Object.fromEntries(Array.from({ length: LATE_IMPORT_INPUTS + 3 }, (_, i) => [`src/f${i}.ts`, {}]));
        expect(lateImportProblem({ 'out/a.js': { imports: [], inputs: { 'src/a.ts': {}, 'src/b.ts': {} } } }, text)).toBe('out/a.js (built from src/a.ts, src/b.ts) has an import() esbuild did not bundle, which no integrity value would cover');
        expect(lateImportProblem({ 'out/a.js': { imports: [], inputs: many } }, text)).toBe(
          `out/a.js (built from ${Array.from({ length: LATE_IMPORT_INPUTS }, (_, i) => `src/f${i}.ts`).join(', ')} and 3 more) has an import() esbuild did not bundle, which no integrity value would cover`,
        );
        expect(lateImportProblem({ 'out/a.js': { imports: [{ path: 'out/l.js', kind: 'dynamic-import' }] } }, () => '')).toBe('out/a.js imports out/l.js with import(), which no integrity value would cover');
        expect(LATE_IMPORT_INPUTS).toBe(12);
      });

      it('the search is blunt: the same characters in a string refuse the build too; a bundle without them passes', async () => {
        expect((await bundle('console.log("see import(x)");\n')).problem).toMatch(/has an import\(\) esbuild did not bundle/u);
        expect((await bundle("import { lazy } from './lazy.ts';\nconsole.log(lazy, 'important (not a call)');\n")).problem).toBeNull();
      }, 30_000);
    });

    describe('the build refuses to go on past an esbuild warning', () => {
      it('no warning: no problem; a warning: its text and place', () => {
        expect(warningProblem([])).toBeNull();
        expect(warningProblem([{ text: 'Duplicate key "a" in object literal', location: { file: 'src/x.ts', line: 3 } }, { text: 'Something else', location: null }])).toBe(
          'esbuild warned (2): Duplicate key "a" in object literal (src/x.ts:3); Something else',
        );
      });

      it('a real one, from esbuild itself (run silenced, as the build runs it): it is returned, not lost', async () => {
        const r = await esbuild({ stdin: { contents: 'export const never = (x: number) => x === NaN;\n', loader: 'ts', sourcefile: 'nan.ts' }, bundle: true, format: 'esm', write: false, logLevel: 'silent' });
        expect(r.warnings.length).toBeGreaterThan(0);
        expect(warningProblem(r.warnings)).toMatch(/^esbuild warned \(1\): .*NaN.* \(nan\.ts:1\)$/u);
      }, 30_000);

      it('the pages’ own build has none (it would have thrown), and says which epoch it built', () => {
        expect(built.epoch).toBe(ASSET_EPOCH);
        expect(builtProd.epoch).toBe(ASSET_EPOCH);
      });
    });

    describe('the asset epoch: raising it renames every script and stylesheet', () => {
      let outNext: string;
      let outSame: string;
      let next: BuiltEnv;
      let same: BuiltEnv;
      beforeAll(async () => {
        outNext = mkdtempSync(join(tmpdir(), 'hana-auth-epoch-next-'));
        outSame = mkdtempSync(join(tmpdir(), 'hana-auth-epoch-same-'));
        next = await buildAuthPages(sandboxEnv, outNext, '0485faa1c2d3', ASSET_EPOCH + 1);
        same = await buildAuthPages(sandboxEnv, outSame, '0485faa1c2d3');
      }, 60_000);
      afterAll(() => {
        rmSync(outNext, { recursive: true, force: true });
        rmSync(outSame, { recursive: true, force: true });
      });
      const under = (b: BuiltEnv, ext: RegExp) => files(join(b.dir, ASSET_DIR)).map((f) => f.slice(b.dir.length)).filter((f) => ext.test(f)).sort();
      const code = /\.(?:js|css)$/u;
      const integrities = (b: BuiltEnv) => AUTH_PAGES.flatMap((page) => [...readFileSync(join(b.dir, page.file), 'utf8').matchAll(/ integrity="(sha384-[^"]+)"/gu)].map((m) => m[1] as string));

      it('it is a whole number from 1, written first in every script and stylesheet', () => {
        expect(Number.isSafeInteger(ASSET_EPOCH) && ASSET_EPOCH >= 1).toBe(true);
        expect(assetBanner(7)).toBe('/* hana-assets 7 */');
        for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => assetBanner(bad), String(bad)).toThrow(/Invalid asset epoch/u);
        for (const f of under(built, code)) expect(readFileSync(join(built.dir, f), 'utf8').startsWith(`${assetBanner(ASSET_EPOCH)}\n`), f).toBe(true);
        for (const f of under(next, code)) expect(readFileSync(join(next.dir, f), 'utf8').startsWith(`${assetBanner(ASSET_EPOCH + 1)}\n`), f).toBe(true);
      });

      it('the same epoch and source build to the same names and values (a clean redeploy alone renames nothing)', () => {
        expect(under(same, code)).toEqual(under(built, code));
        expect(integrities(same)).toEqual(integrities(built));
      });

      it('one more: no script, chunk or stylesheet keeps its name, and no integrity value stays', () => {
        const before = under(built, code);
        const after = under(next, code);
        expect(after).toHaveLength(before.length);
        expect(before.length).toBeGreaterThan(AUTH_PAGES.length);
        expect(after.filter((f) => before.includes(f))).toEqual([]);
        for (const page of AUTH_PAGES) {
          const a = built.pages[page.name];
          const b = next.pages[page.name];
          expect(b.script, page.name).not.toBe(a.script);
          expect(b.stylesheet, page.name).not.toBe(a.stylesheet);
          expect(b.preload).toHaveLength(a.preload.length);
          expect(b.preload.filter((c) => a.preload.includes(c)), page.name).toEqual([]);
        }
        const was = new Set(integrities(built));
        expect(was.size).toBeGreaterThan(AUTH_PAGES.length);
        expect(integrities(next).filter((v) => was.has(v))).toEqual([]);
        // The new pages still name exactly their own build's files, each with its own value.
        for (const page of AUTH_PAGES) {
          const html = readFileSync(join(next.dir, page.file), 'utf8');
          for (const url of [next.pages[page.name].script, next.pages[page.name].stylesheet, ...next.pages[page.name].preload]) expect(html).toContain(`"${url}" integrity="${integrityOf(readFileSync(join(next.dir, url.slice(1))))}"`);
        }
      });

      it('what it does not rename: the fonts (data, not script), and nothing but the code changes', () => {
        expect(under(next, /\.woff2$/u)).toEqual(under(built, /\.woff2$/u));
        expect(under(next, /\.woff2$/u).length).toBeGreaterThan(0);
        expect(readFileSync(join(next.dir, HEADERS_FILE), 'utf8')).toBe(readFileSync(join(built.dir, HEADERS_FILE), 'utf8'));
      });
    });

    it('integrityOf is sha384 over the bytes, base64; pageHtml refuses anything else as a value', () => {
      const bytes = new TextEncoder().encode('console.log(1)\n');
      expect(integrityOf(bytes)).toBe(`sha384-${createHash('sha384').update(bytes).digest('base64')}`);
      const page = AUTH_PAGES.find((p) => p.name === 'login')!;
      const ok = pageHtml(sandboxEnv, page, '/assets/a.js', '/assets/a.css', '0485faa1c2d3', ['/assets/chunks/c.js'], { '/assets/a.js': integrityOf(bytes), '/assets/chunks/c.js': integrityOf(bytes) });
      expect(ok).toContain(`<script type="module" src="/assets/a.js" integrity="${integrityOf(bytes)}" data-hana></script>`);
      expect(ok).toContain(`<link rel="modulepreload" href="/assets/chunks/c.js" integrity="${integrityOf(bytes)}" data-hana>`);
      // No value given for the stylesheet: the tag is written without one (the build always gives one).
      expect(ok).toContain('<link rel="stylesheet" href="/assets/a.css" data-hana>');
      for (const bad of ['sha256-abc', 'sha384-short', `${integrityOf(bytes)}" onload="x`, '']) expect(() => pageHtml(sandboxEnv, page, '/assets/a.js', '/assets/a.css', '0485faa1c2d3', [], { '/assets/a.js': bad }), bad).toThrow(/Not an integrity value/u);
    });

    it('the callback page’s preconnect hints are its own connect-src, in order; no other page has any', () => {
      expect(authPagePreconnect(sandbox, 'callback')).toEqual(connectSources(sandbox, 'callback'));
      expect(authPagePreconnect(sandbox, 'callback')).toEqual([new URL(sandbox.apiUrl).origin, GOOGLE_TOKENINFO_ORIGIN, new URL(sandbox.emailIssuerUrl as string).origin]);
      const { emailIssuerUrl: _u, emailIss: _i, ...noIssuer } = sandbox;
      expect(authPagePreconnect(noIssuer as typeof sandbox, 'callback')).toEqual([new URL(sandbox.apiUrl).origin]);
      for (const page of AUTH_PAGES) if (page.name !== 'callback') expect(authPagePreconnect(sandbox, page.name)).toEqual([]);
      const html = readFileSync(join(built.dir, 'login/callback.html'), 'utf8');
      const csp = authPageMetaCsp(sandboxEnv, 'callback');
      for (const origin of authPagePreconnect(sandboxEnv, 'callback')) {
        expect(csp.split('; ').find((d) => d.startsWith('connect-src '))?.split(' ')).toContain(origin);
        expect(html).toContain(`<link rel="preconnect" href="${origin}" crossorigin>`);
      }
      // Before the stylesheet and the script: the connections start while those load.
      expect(html.indexOf('rel="preconnect"')).toBeLessThan(html.indexOf('rel="stylesheet"'));
      expect(html.indexOf('rel="preconnect"')).toBeGreaterThan(html.indexOf('http-equiv="Content-Security-Policy"'));
    });
  });

  it('replaces only its own root on a rebuild: stale auth files go, the vault’s root stays', async () => {
    const vaultDir = join(out, 'sandbox-dev', 'vault');
    mkdirSync(vaultDir, { recursive: true });
    writeFileSync(join(vaultDir, 'vault.js'), '// vault');
    writeFileSync(join(built.dir, ASSET_DIR, 'stale-OLD.js'), '// stale');
    const before = readdirSync(join(built.dir, ASSET_DIR)).filter((f) => f.endsWith('.js') && !f.startsWith('stale')).sort();
    // Another build id (D384) changes the pages' meta, never the bundles' content hashes (browsers keep their cache).
    const again = await buildAuthPages(sandboxEnv, out, '111111111111-dirty');
    expect(readFileSync(join(vaultDir, 'vault.js'), 'utf8')).toBe('// vault');
    expect(existsSync(join(again.dir, ASSET_DIR, 'stale-OLD.js'))).toBe(false);
    expect(readdirSync(join(again.dir, ASSET_DIR)).filter((f) => f.endsWith('.js')).sort()).toEqual(before);
    for (const page of AUTH_PAGES) expect(parseBuildMeta(readFileSync(join(again.dir, page.file), 'utf8'))?.id).toBe('111111111111-dirty');
    rmSync(vaultDir, { recursive: true, force: true });
    built = await buildAuthPages(sandboxEnv, out, '0485faa1c2d3');
  }, 60_000);

  it('D384: stamps every page with the build id it was given, by default this checkout’s', async () => {
    expect(built.buildId).toBe('0485faa1c2d3');
    for (const page of AUTH_PAGES) expect(parseBuildMeta(readFileSync(join(built.dir, page.file), 'utf8'))?.id).toBe('0485faa1c2d3');
    const local = await buildAuthPages(prod, out);
    expect(local.buildId).toBe(localBuild().id);
    expect(parseBuildMeta(readFileSync(join(local.dir, 'login.html'), 'utf8'))?.id).toBe(localBuild().id);
    await expect(buildAuthPages(prod, out, 'nope')).rejects.toThrow(/build id/u);
    // A refused id deletes nothing: the last build stays.
    expect(existsSync(join(local.dir, 'login.html'))).toBe(true);
  }, 60_000);

  it('refuses an env name that is not a plain manifest name (it becomes a deleted path)', async () => {
    await expect(buildAuthPages({ ...sandboxEnv, name: '../x' }, out)).rejects.toThrow(/Invalid environment name/u);
  });

  it('fails for an env whose pinned CKD key is unusable, and for an env without the Hana origins', async () => {
    await expect(buildAuthPages({ ...sandboxEnv, name: 'sandbox-bad', ckdNetworkKey: 'UNSET' }, out)).rejects.toThrow(/sandbox-bad\.json ckdNetworkKey/u);
    expect(() => selectEnvs(['no-such-env'])).toThrow(/does not exist or does not set vaultOrigin and authOrigin/u);
    expect(selectEnvs([]).map((e) => e.name)).toContain('sandbox-dev');
  });
});
