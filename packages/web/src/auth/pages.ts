// The auth-origin pages (docs/batch-b-spec.md "Origins and pages"): where each one is served, the file the per-env build
// writes for it, and its CSP. The build puts the policy in a <meta> CSP, so the built files are locked down whoever
// serves them; the Worker (apps/api src/pages/host.ts) sends the full policy and the other headers itself
// (frame-ancestors only works as a header).
import { BRAND } from '@hana-id/brand';
import type { HanaEnv } from '../hana-env.ts';
import { SAFE_NEAR_ORIGIN_RE } from '../near-origin.ts';
import { MAINNET_DEMO_BALANCE_ORIGINS } from '@hana-id/core/demo-config';
import { GOOGLE_TOKENINFO_ORIGIN } from './google-origins.ts';
import { LOAD_WATCH_HASH } from './load-watch.ts';

export type AuthPageName = 'login' | 'email' | 'callback' | 'approve' | 'export' | 'share' | 'home' | 'home-callback' | 'unlock' | 'confirm';

export interface AuthPage {
  readonly name: AuthPageName;
  /** The path on authOrigin. */
  readonly path: string;
  /** The HTML file, relative to the auth origin's root dist/pages/<env>/auth. */
  readonly file: string;
  readonly title: string;
}

export const AUTH_PAGES: readonly AuthPage[] = Object.freeze([
  { name: 'login', path: '/login', file: 'login.html', title: `Sign in with ${BRAND.product}` },
  { name: 'email', path: '/login/email', file: 'login/email.html', title: 'Sign in with email' },
  { name: 'callback', path: '/login/callback', file: 'login/callback.html', title: `Signing in to ${BRAND.product}` },
  { name: 'approve', path: '/approve', file: 'approve.html', title: `Review in ${BRAND.product}` },
  { name: 'export', path: '/export', file: 'export.html', title: 'Export your key' },
  // D411: the email sharing sheet (share-page.ts).
  { name: 'share', path: '/share-email', file: 'share-email.html', title: 'Share your email' },
  // Passport Home (was Hana Home; home-page.ts): linked from nowhere yet, reached only by its address.
  { name: 'home', path: '/home', file: 'home.html', title: BRAND.home },
  // D491: the exit Google client's only redirect URI (home-callback-page.ts).
  { name: 'home-callback', path: '/home/callback', file: 'home/callback.html', title: `Signing in to ${BRAND.home}` },
  // D866: the staff unlock and unsuppress mails' pages (support-page.ts), one button each.
  { name: 'unlock', path: '/email/unlock', file: 'email/unlock.html', title: 'Unlock sign-in with your email' },
  { name: 'confirm', path: '/email/confirm', file: 'email/confirm.html', title: 'Confirm your email' },
]);

/** Google's JWKS host, which the export window reads (as the vault does). */
export const GOOGLE_CERTS_ORIGIN = 'https://www.googleapis.com';

/**
 * Every Hana page's base policy (the same list as apps/api vault/page.ts BASE_CSP). The auth pages' `script-src` adds
 * one hash to it (AUTH_SCRIPT_SRC); the vault page's does not.
 */
export const BASE_CSP: readonly string[] = Object.freeze([
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
]);

/**
 * D1118: the auth pages' `script-src`: their own origin's files, and the one inline script whose SHA-256 this is (the
 * load watcher, load-watch.ts), nothing else inline (never `'unsafe-inline'`). apps/api src/pages/host.ts sends the
 * same in the header policy.
 */
export const AUTH_SCRIPT_SRC = `script-src 'self' ${LOAD_WATCH_HASH}`;

const originOf = (url: string): string => new URL(url).origin;

/**
 * The `rpcFallbackSpares` origins not already `rpc`'s or `rpcFallback`'s, each once, in order (only with
 * `rpcFallback`); one that isn't a plain origin (SAFE_NEAR_ORIGIN_RE: a `*` or `;` would widen or split the
 * directive) is never listed, as the reader never asks it.
 */
const spareOrigins = (env: Pick<HanaEnv, 'rpc' | 'rpcFallback'> & Partial<Pick<HanaEnv, 'rpcFallbackSpares'>>): string[] => {
  if (!env.rpcFallback) return [];
  const out: string[] = [];
  const taken = new Set([originOf(env.rpc), originOf(env.rpcFallback)]);
  for (const url of env.rpcFallbackSpares ?? []) {
    let o: string;
    try {
      o = originOf(url);
    } catch {
      continue;
    }
    if (SAFE_NEAR_ORIGIN_RE.test(o) && !taken.has(o)) {
      taken.add(o);
      out.push(o);
    }
  }
  return out;
};

type PreviewFields = 'evmPreview' | 'evmMainnetPreview' | 'solanaPreview' | 'suiPreview' | 'solanaMainnetPreview' | 'suiMainnetPreview';
type CspEnv = Pick<HanaEnv, 'apiUrl' | 'rpc' | 'rpcFallback' | 'emailIssuerUrl' | 'filesOrigin'> & Partial<Pick<HanaEnv, 'devEnv' | 'network' | PreviewFields | 'passkey' | 'rpcFallbackSpares'>>;

/**
 * The test runs' providers: every origin of `env.evmPreview` (the EVM transaction preview, D976 phase 2) and of
 * `env.evmMainnetPreview` (the same on the staff mainnet demo's mainnets), of
 * `env.solanaPreview` (the Solana test run, Solana phase 2), of `env.suiPreview` (the Sui test run, Sui phase 2) and
 * of the mainnet test runs' `env.solanaMainnetPreview` and `env.suiMainnetPreview` (M2b, D1164), sorted, each once (the
 * same list as packages/env `evmPreviewOrigins`, `solanaPreviewOrigins` and `suiPreviewOrigins` together, which
 * apps/api's EVM_PREVIEW_ORIGINS carries). Empty with every switch off.
 */
export function previewOrigins(env: Partial<Pick<HanaEnv, PreviewFields | 'devEnv' | 'network'>>): string[] {
  const solana = [env.solanaPreview, env.solanaMainnetPreview].flatMap((p) => (p ? [p.rpc, ...(p.rpcFallback !== undefined ? [p.rpcFallback] : [])].map(originOf) : []));
  const sui = [env.suiPreview, env.suiMainnetPreview].flatMap((p) => (p ? [originOf(p.grpc), originOf(p.grpcFallback)] : []));
  // The staff mainnet demo's EVM preview (`env.evmMainnetPreview`): its origins only in a build with the block, and only
  // in a testnet dev build (the only one the window previews a mainnet request in; the build refuses the block anywhere else).
  const demoBuild = env.devEnv === true && env.network === 'testnet';
  const evm = [env.evmPreview, demoBuild ? env.evmMainnetPreview : undefined].flatMap((t) => Object.values(t ?? {}).flatMap((c) => [originOf(c.rpc), originOf(c.rpcFallback)]));
  const all = [...evm, ...solana, ...sui];
  return [...new Set(all)].sort();
}

/** Whether this build may show the mainnet demo's balance line (D428): a dev env on testnet only. */
export const demoBalanceBuild = (env: CspEnv): boolean => env.devEnv === true && env.network === 'testnet';

/**
 * The pages that show the app's name, and so its logo beside it (batch C11): the sign-in chooser, the email step, the
 * approval and consent popup, the export window and Hana Home's app list. The callback shows no app, so it loads no image from elsewhere.
 * apps/api src/pages/host.ts AUTH_LOGO_PATHS lists the same pages for the header policy.
 */
export const LOGO_PAGES: readonly AuthPageName[] = Object.freeze(['login', 'email', 'approve', 'export', 'share', 'home']);

/**
 * The page's `img-src`: the base policy's 'self' data:, plus the files origin on a logo page of an env that has one.
 * It replaces the base directive in place: a browser ignores a repeated directive, so a second `img-src` would be dead.
 */
export function imgSources(env: CspEnv, page: AuthPageName): string[] {
  return ["'self'", 'data:', ...(env.filesOrigin && LOGO_PAGES.includes(page) ? [originOf(env.filesOrigin)] : [])];
}

/**
 * What the page may fetch: the API (callback, email, export, home, home-callback), Google's tokeninfo (callback, with an
 * email issuer), the email issuer (callback, email, home), the NEAR RPC (export, home) and Google's JWKS (export, home). apps/api src/pages/host.ts sends the same lists in
 * the header policy: a browser enforces both, so they must agree.
 */
export function connectSources(env: CspEnv, page: AuthPageName): string[] {
  switch (page) {
    case 'login':
      // The popup checks the vault's message, shows the method chooser and goes to Google or to /login/email; it
      // fetches nothing (D77). With passkeys on (the manifest's `passkey` block, piece 6-2) it relays a passkey's answer
      // and reads the vault's notices itself (the login relay, as /login/email does): the API, nothing else.
      return env.passkey ? [originOf(env.apiUrl)] : [];
    case 'email':
      // The email step: the issuer's start, resend and verify (no other origin), and the relay write to the API. An
      // env without an email issuer gets the API only, and the page stops at once.
      return env.emailIssuerUrl ? [originOf(env.emailIssuerUrl), originOf(env.apiUrl)] : [originOf(env.apiUrl)];
    case 'callback':
      // token_first (D270, auth/google.ts accessTokenSub): the callback asks Google's tokeninfo for the access token's
      // `sub`. Only an env with an email issuer can run it (the vault sends the follow-up key only there), so only
      // such an env's callback may reach tokeninfo; it is listed whatever GOOGLE_EMAIL_FLOW says, so the flow's switch
      // stays one line and the header policy (which can't read the flow) always matches this one.
      // And the issuer itself, for the head start (auth/google-seen.ts).
      return env.emailIssuerUrl ? [originOf(env.apiUrl), GOOGLE_TOKENINFO_ORIGIN, originOf(env.emailIssuerUrl)] : [originOf(env.apiUrl)];
    case 'export':
    case 'home':
      // Both NEAR providers: the page falls back to rpcFallback, and a linked identity's path is read on both
      // (D263), the second of them from rpcFallback or, when it fails, a spare (rpcFallbackSpares): every one listed.
      // The Worker's header policy lists the same; a browser enforces both policies, so the meta one must too.
      // Hana Home reads them only once the user opens a wallet (home-export.ts); listing and viewing read no chain.
      // Hana Home also calls the email issuer for its email sign-in (H10), in an env that has one: the export window's
      // list plus that origin.
      return [
        originOf(env.apiUrl),
        originOf(env.rpc),
        ...(env.rpcFallback && originOf(env.rpcFallback) !== originOf(env.rpc) ? [originOf(env.rpcFallback)] : []),
        ...spareOrigins(env),
        GOOGLE_CERTS_ORIGIN,
        ...(page === 'home' && env.emailIssuerUrl ? [originOf(env.emailIssuerUrl)] : []),
      ];
    case 'home-callback':
      // The relay write to the API, nothing else: no tokeninfo (no email scope is ever asked for here).
      return [originOf(env.apiUrl)];
    case 'approve':
      // The popup decodes and renders what the vault sent. In a dev testnet build it also reads a mainnet demo wallet's
      // balance from Hana's pinned public endpoints: one each for Base, Arbitrum and Stellar, and Sonic's pair (Sonic
      // Labs and PublicNode, which must agree; read only where the manifest names Sonic, `evm.mainnet.preview`). With the
      // EVM transaction preview switched on (manifest `evm.preview`) it also asks the preview's providers, and only those; switched off, nothing more. A production build without the preview fetches nothing.
      // The header policy (apps/api host.ts) lists the same, in the same order.
      return [...new Set([...(demoBalanceBuild(env) ? MAINNET_DEMO_BALANCE_ORIGINS : []), ...previewOrigins(env)])];
    case 'share':
      // D411: the sheet reads the sealed address from the API (`/v1/identity/email-consent/preview`); nothing else.
      return [originOf(env.apiUrl)];
    case 'unlock':
    case 'confirm':
      // D866: one POST to the email issuer when the user presses the button; nothing else (no API, no image from
      // elsewhere). An env without an email issuer gets nothing, and the page says it went wrong.
      return env.emailIssuerUrl ? [originOf(env.emailIssuerUrl)] : [];
  }
}

/**
 * D994 (cut 8, the design's G5): the origins a page's HTML names in `<link rel="preconnect">`, so the browser opens
 * those connections while the page's script loads. Only the Google callback page has any, and only origins already
 * in its own `connect-src` (the API, and Google's tokeninfo and the issuer in an env with one): its first run asks them
 * at once (callback-page.ts), and nothing is sent by a hint beyond the connection the page would open a moment later.
 * Never an origin the policy doesn't list, so the policy is not widened by it.
 */
export function authPagePreconnect(env: CspEnv, page: AuthPageName): string[] {
  return page === 'callback' ? [...new Set(connectSources(env, page))] : [];
}

/** The page's CSP directives without frame-ancestors (the part a <meta> CSP can carry). */
export function authPageMetaCsp(env: CspEnv, page: AuthPageName): string {
  const connect = connectSources(env, page);
  const img = `img-src ${imgSources(env, page).join(' ')}`;
  const base = BASE_CSP.map((d) => (d.startsWith('img-src ') ? img : d.startsWith('script-src ') ? AUTH_SCRIPT_SRC : d));
  return [...base, ...(connect.length > 0 ? [`connect-src ${connect.join(' ')}`] : [])].join('; ');
}

/**
 * The page's full CSP, as the Worker must send it: the meta policy plus `frame-ancestors 'none'` (no auth page may be
 * framed). The spec's table, kept here so the meta policy is tested against it.
 */
export const authPageCsp = (env: CspEnv, page: AuthPageName): string => `${authPageMetaCsp(env, page)}; frame-ancestors 'none'`;
