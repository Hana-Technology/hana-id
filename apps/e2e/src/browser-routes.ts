// The routes every browser context of the suite gets (tests/fixtures.ts, its `google` fixture) and the hand-test
// browser gets too (src/hand-test.ts, D880): Google's endpoints answered by the OIDC stub (src/google-stub.ts), the
// foreign site's static page, and live mode's https origins forwarded to the stack (src/stack.ts LIVE_UPSTREAMS). One
// definition, so a person trying the stack by hand meets exactly the routes the tests run with.
import type { APIResponse, BrowserContext, Route } from '@playwright/test';
import { GOOGLE_AUTH_URL, GOOGLE_CERTS_URL, GOOGLE_TOKENINFO_URL, type GoogleStub } from './google-stub.ts';
import { API_URL, AUTH_ORIGIN, EARLY_LAYOUT_AUTH_UPSTREAM, EARLY_LAYOUT_VAULT_UPSTREAM, EVIL_ORIGIN, EVM_RPC, ISSUER_URL, LIVE_SMOKE_PREVIEW_UPSTREAM, LIVE_UPSTREAMS, LOGOS_ALL_UPSTREAM, LOGOS_UPSTREAM, NEAR_RPC, NEAR_RPC_FALLBACK, QUEUE_LINE_UPSTREAM, REJECT_FIRST_UPSTREAM, REVIEWED_PROGRAMS_UPSTREAM, SECOND_REQUEST_UPSTREAM, SIGNIN_FIRST_UPSTREAM, SIMPLER_CONSENT_REJECT_FIRST_UPSTREAM, SIMPLER_CONSENT_UPSTREAM, SOLSUI_API_UPSTREAM, SOLSUI_AUTH_UPSTREAM, SOLSUI_VAULT_UPSTREAM, VAULT_ORIGIN } from './stack.ts';

/** The page script of a foreign site (EVIL_ORIGIN): never Hana code, served only by a route in the test's context. */
const EVIL_HTML = `<!doctype html><meta charset="utf-8"><title>evil</title><script>
window.received = [];
addEventListener('message', (e) => { window.received.push({ origin: e.origin, t: e.data && e.data.t }); });
</script><h1>evil</h1>`;

/** The part of a context the routes need (a BrowserContext; a recorder in the route-set test, test/hand-browser.test.ts). */
export type RouteTarget = Pick<BrowserContext, 'route'>;

/**
 * Routes Google's endpoints (authorization, JWKS, tokeninfo) to `google`, the foreign site to its static page, and
 * live mode's https origins to the stack (LIVE_UPSTREAMS), in `context`.
 */
export async function routeStubs(context: RouteTarget, google: GoogleStub): Promise<void> {
  await context.route(`${GOOGLE_AUTH_URL}**`, async (route) => route.fulfill(await google.authorize(new URL(route.request().url()))));
  await context.route(GOOGLE_CERTS_URL, async (route) =>
    route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store' }, body: JSON.stringify(await google.jwks()) }),
  );
  // token_first's callback asks tokeninfo from the browser (D270): a form POST, with Google's CORS for the page.
  await context.route(`${GOOGLE_TOKENINFO_URL}**`, async (route) => {
    const r = route.request();
    await route.fulfill(google.tokeninfo(r.method(), (await r.headerValue('origin')) ?? null, r.postData()));
  });
  await context.route(`${EVIL_ORIGIN}/**`, (route) => route.fulfill({ status: 200, headers: { 'content-type': 'text/html' }, body: EVIL_HTML }));
  await context.route((url) => Object.hasOwn(LIVE_UPSTREAMS, url.origin), forwardLive);
}

/**
 * "Reject" first on red windows, switched on (D1049), in `context` only: the e2e auth origin's requests go to the
 * reject-first env's auth pages (src/stack.ts REJECT_FIRST_ENV: E2E_ENV with the switch on), so the whole flow runs as
 * usual with those pages. Every other context keeps E2E_ENV's own pages, switch off.
 *
 * A page a route answers has no loopback address to Chromium, which then refuses its requests to a loopback one (local
 * network access): the origins the auth pages call (the API, the NEAR and EVM RPCs, the email issuer) are routed to
 * themselves here too, as live mode's are.
 */
export async function routeRejectFirst(context: RouteTarget): Promise<void> {
  await routeAuthPages(context, REJECT_FIRST_UPSTREAM);
}

/**
 * The fallback Google flow, second_request (D254), in `context` only: the e2e auth origin's requests go to the
 * second_request env's auth pages (src/stack.ts SECOND_REQUEST_ENV: E2E_ENV's pages with that flow compiled in), so a
 * Google sign-in asks for the ID token first and the email scope second. Every other context keeps token_first.
 */
export async function routeSecondRequest(context: RouteTarget): Promise<void> {
  await routeAuthPages(context, SECOND_REQUEST_UPSTREAM);
}

/**
 * Sign-in first, email permission second, switched on (D1057), in `context` only: the e2e auth origin's requests go to
 * the sign-in-first env's auth pages (src/stack.ts SIGNIN_FIRST_ENV: E2E_ENV's pages with SIGNIN_FIRST_FOR_RETURNING
 * on), so a returning browser signs in first. Every other context keeps E2E_ENV's own pages, switch off.
 */
export async function routeSigninFirst(context: RouteTarget): Promise<void> {
  await routeAuthPages(context, SIGNIN_FIRST_UPSTREAM);
}

/**
 * The line for queued requests, switched on with reject-first (D1056), in `context` only: as `routeRejectFirst`, to the
 * queue-line env's auth pages (src/stack.ts QUEUE_LINE_ENV). Every other context keeps E2E_ENV's own pages.
 */
export async function routeQueueLine(context: RouteTarget): Promise<void> {
  await routeAuthPages(context, QUEUE_LINE_UPSTREAM);
}

/**
 * Journear's reviewed program calls, switched on and test-signed, with reject-first (D1078), in `context` only: as
 * `routeRejectFirst`, to the reviewed-programs env's auth pages (src/stack.ts REVIEWED_PROGRAMS_ENV). Every other
 * context keeps E2E_ENV's own pages.
 */
export async function routeReviewedPrograms(context: RouteTarget): Promise<void> {
  await routeAuthPages(context, REVIEWED_PROGRAMS_UPSTREAM);
}

/**
 * The EVM preview switched on, in `context` only: as `routeRejectFirst`, to PREVIEW_ENV's auth pages served behind the
 * e2e auth origin (src/stack.ts LIVE_SMOKE_PREVIEW_UPSTREAM), for the live smoke runner's own test (apps/live-smoke).
 */
export async function routeLiveSmokePreview(context: RouteTarget): Promise<void> {
  await routeAuthPages(context, LIVE_SMOKE_PREVIEW_UPSTREAM);
}

/** The e2e auth origin's requests to `upstream`, and the origins its pages call to themselves (above). */
async function routeAuthPages(context: RouteTarget, upstream: string): Promise<void> {
  const self = new Set([API_URL, NEAR_RPC, NEAR_RPC_FALLBACK, EVM_RPC, ISSUER_URL].map((u) => new URL(u).origin));
  await context.route((url) => url.origin === AUTH_ORIGIN, (route) => forward(route, upstream));
  await context.route((url) => self.has(url.origin), (route) => forward(route, new URL(route.request().url()).origin));
}

/**
 * Solana and Sui mainnet sends in the staff demo, switched on, in `context` only: the e2e vault, auth and API origins'
 * requests go to SOLSUI_ENV's vault, auth pages and API Worker (src/stack.ts; the Solana and Sui wallets on), so the
 * partner page's SDK runs unchanged against them. The origins those pages call besides are routed to themselves, as
 * `routeRejectFirst` does. The chains' providers are the spec's own routes (src/solsui-providers.ts). Every other
 * context keeps E2E_ENV's own vault, pages and API.
 */
export async function routeSolSui(context: RouteTarget): Promise<void> {
  const upstream: Record<string, string> = { [VAULT_ORIGIN]: SOLSUI_VAULT_UPSTREAM, [AUTH_ORIGIN]: SOLSUI_AUTH_UPSTREAM, [new URL(API_URL).origin]: SOLSUI_API_UPSTREAM };
  const self = new Set([NEAR_RPC, NEAR_RPC_FALLBACK, EVM_RPC, ISSUER_URL].map((u) => new URL(u).origin));
  await context.route((url) => Object.hasOwn(upstream, url.origin), (route) => forward(route, upstream[new URL(route.request().url()).origin] as string));
  await context.route((url) => self.has(url.origin), (route) => forward(route, new URL(route.request().url()).origin));
}

/**
 * The approval window's layout while the wallet loads, switched on (D1245), in `context` only: the e2e vault and auth
 * origins' requests go to EARLY_LAYOUT_ENV's (src/stack.ts), or, with `only`, one of them alone (an old vault with the
 * new pages, or the reverse, as in the minutes of a deploy). The origins those pages call besides are routed to
 * themselves, as `routeRejectFirst` does. Every other context keeps E2E_ENV's own vault and pages, switch off.
 */
export async function routeEarlyLayout(context: RouteTarget, opts: { only?: 'vault' | 'auth' } = {}): Promise<void> {
  const upstream: Record<string, string> = {
    ...(opts.only === 'auth' ? {} : { [VAULT_ORIGIN]: EARLY_LAYOUT_VAULT_UPSTREAM }),
    ...(opts.only === 'vault' ? {} : { [AUTH_ORIGIN]: EARLY_LAYOUT_AUTH_UPSTREAM }),
  };
  const self = new Set([API_URL, NEAR_RPC, NEAR_RPC_FALLBACK, EVM_RPC, ISSUER_URL].map((u) => new URL(u).origin));
  await context.route((url) => Object.hasOwn(upstream, url.origin), (route) => forward(route, upstream[new URL(route.request().url()).origin] as string));
  await context.route((url) => self.has(url.origin), (route) => forward(route, new URL(route.request().url()).origin));
}

/**
 * The coin and network logos, switched on (D1244), in `context` only: as `routeSimplerConsent`, to the pages of LOGOS_ENV,
 * or, with `all`, of LOGOS_ALL_ENV (the shorter automatic-approvals window, the queue's line and the early layout on too).
 */
export async function routeLogos(context: RouteTarget, opts: { all?: boolean } = {}): Promise<void> {
  const upstream = opts.all ? LOGOS_ALL_UPSTREAM : LOGOS_UPSTREAM;
  const self = new Set([API_URL, NEAR_RPC, NEAR_RPC_FALLBACK, EVM_RPC, ISSUER_URL].map((u) => new URL(u).origin));
  await context.route((url) => url.origin === AUTH_ORIGIN, (route) => forward(route, upstream));
  await context.route((url) => self.has(url.origin), (route) => forward(route, new URL(route.request().url()).origin));
}

/**
 * The shorter automatic-approvals window, switched on (D1058), in `context` only: as `routeRejectFirst`, to the pages of
 * SIMPLER_CONSENT_ENV, or, with `rejectFirst`, of SIMPLER_CONSENT_REJECT_FIRST_ENV (both switches on).
 */
export async function routeSimplerConsent(context: RouteTarget, opts: { rejectFirst?: boolean } = {}): Promise<void> {
  const upstream = opts.rejectFirst ? SIMPLER_CONSENT_REJECT_FIRST_UPSTREAM : SIMPLER_CONSENT_UPSTREAM;
  const self = new Set([API_URL, NEAR_RPC, NEAR_RPC_FALLBACK, EVM_RPC, ISSUER_URL].map((u) => new URL(u).origin));
  await context.route((url) => url.origin === AUTH_ORIGIN, (route) => forward(route, upstream));
  await context.route((url) => self.has(url.origin), (route) => forward(route, new URL(route.request().url()).origin));
}

/**
 * A request to one of live mode's https origins, forwarded to the stack server behind it (as a TLS-terminating front
 * would: method, headers and body unchanged, the server's response, headers included, as is). The servers rewrite the
 * URL back to the https origin (src/server/http.ts servedAt). Long polls (the login relay) take as long as they take.
 */
async function forwardLive(route: Route): Promise<void> {
  await forward(route, LIVE_UPSTREAMS[new URL(route.request().url()).origin] as string);
}

/** `route`'s request, sent to the server at `upstream` (same path and query), and its response as is. */
async function forward(route: Route, upstream: string): Promise<void> {
  const url = new URL(route.request().url());
  let response: APIResponse;
  try {
    response = await route.fetch({ url: `${upstream}${url.pathname}${url.search}`, maxRedirects: 0, timeout: 0 });
  } catch {
    // The page went away mid-request (a closed popup, the end of a test).
    await route.abort().catch(() => undefined);
    return;
  }
  await route.fulfill({ response }).catch(() => undefined);
}
