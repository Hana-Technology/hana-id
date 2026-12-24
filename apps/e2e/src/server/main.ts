// Starts the local stack (Playwright's webServer, playwright.config.ts): builds the bundles, then serves, with the
// default port base 4410 (HANA_E2E_PORT_BASE, src/ports.ts; each port is base + the offset shown; a linked worktree's
// default base is its own, src/checkout-port.ts)
//
//   http://localhost:4410                  the partner test app
//   http://site-b.localhost:4411           the partner test app on a second partner site
//   http://localhost:4412                  the hosted demo (apps/demo's Worker handler over its e2e build)
//   http://localhost:4413                  the stamps site (apps/stamps' Worker handler over its e2e build)
//   http://127.0.0.1:4420                  vaultOrigin (apps/api's vault host and vault page)
//   http://127.0.0.1:4430                  authOrigin (apps/api's auth host)
//   http://127.0.0.1:4440                  the Hana API: apps/api's Worker, /v1/login and /v1/derive mocked (and the
//                                          tests' /__e2e control endpoints)
//   http://127.0.0.1:4442                  the email issuer (apps/email-issuer's Worker, the outbox stub; /__e2e/outbox)
//   http://127.0.0.1:4443                  the staff admin portal, hand-test lane (apps/admin's Worker and SPA behind the
//                                          stack's Access stand-in, its own API copy and relayer: admin-lane.ts); sign in
//                                          at /__e2e/access/sign-in?as=staff
//   http://127.0.0.1:4444, :4445, :4446    the same, one lane per browser project (chromium, firefox, webkit)
//   http://127.0.0.1:4447, :4448, :4449    the partner console in those lanes (apps/console's Worker and SPA over the
//                                          lane's API, D899: lane-console.ts); sign in at /__e2e/console/sign-in
//   http://127.0.0.1:4452, :4453, :4454    the console's auth origin in those lanes (the fresh sign-in)
//   http://127.0.0.1:4450                  the mocked NEAR RPC
//   http://127.0.0.1:4451                  the same chain, as the env's rpcFallback (D263)
//   http://127.0.0.1:4460                  the mocked EVM chain RPC
//   http://localhost:4433                  the passkey env's auth host (PASSKEY_ENV, src/stack.ts; piece 6-2)
//   http://127.0.0.1:4434                  the reject-first env's auth pages (REJECT_FIRST_ENV, D1049), served as if at
//                                          the e2e auth origin, which a spec's route sends here
//   http://127.0.0.1:4435                  the second_request env's auth pages (SECOND_REQUEST_ENV, D254), the same way
//   http://127.0.0.1:4436                  the sign-in-first env's auth pages (SIGNIN_FIRST_ENV, D1057), the same way
//   http://127.0.0.1:4437                  the queue-line env's auth pages (QUEUE_LINE_ENV, D1056), the same way
//   http://127.0.0.1:4438, :4439           the shorter automatic-approvals window's auth pages (SIMPLER_CONSENT_ENV,
//                                          and with "Reject" first too; D1058), served the same way
//   http://127.0.0.1:4456, :4457, :4458    the Solana and Sui mainnet demo env's vault, auth pages and API (SOLSUI_ENV,
//                                          src/stack.ts), served as if at the e2e vault, auth and API origins
//   http://127.0.0.1:4422, :4423           the early-layout env's vault and auth pages (EARLY_LAYOUT_ENV, D1245), served
//                                          as if at the e2e vault and auth origins
//   http://127.0.0.1:4424, :4425           the auth pages with the coin and network logos on (LOGOS_ENV, and LOGOS_ALL_ENV
//                                          with the other window switches too; D1244), as if at the e2e auth origin
//   http://127.0.0.1:4459                  the preview env's auth pages served as if at the e2e auth origin (the live
//                                          smoke runner's test routes that origin here)
//   http://127.0.0.1:4421, :4431, :4441    live mode's vault, auth and API hosts (LIVE_ENV, src/stack.ts): the same
//                                          apps/api code on the same D1 and chain, serving the https origins the
//                                          tests route to them
//
//   [HANA_E2E_PORT_BASE=4510] pnpm --filter @hana-id/e2e serve [--no-build]
//
// Google is not served here: the tests route accounts.google.com and www.googleapis.com to an OIDC stub inside the
// browser context (src/google-stub.ts), so the bundles keep their hard-coded Google endpoints.
import '../port-env.ts'; // first: this checkout's port base, before stack.ts reads it
import './stack-clock-install.ts'; // then the stack's clock (stack-clock.ts), before any other module reads the time
import { buildAll } from '../build.ts';
import { stackFingerprint } from '../fingerprint.ts';
import { ADMIN_LANES, CONSOLE_LANES, EARLY_LAYOUT_ENV_NAME, EMAIL_ISS, LIVE_API_URL, LIVE_AUTH_ORIGIN, LIVE_ENV_NAME, LIVE_NEAR_RPC, LIVE_VAULT_ORIGIN, LOGOS_ALL_ENV_NAME, LOGOS_ENV_NAME, PASSKEY_AUTH_ORIGIN, PASSKEY_ENV_NAME, PORTS, PREVIEW_AUTH_ORIGIN, PREVIEW_ENV_NAME, PREVIEW_ORIGINS, PREVIEW_SONIC_AUTH_ORIGIN, PREVIEW_SONIC_ENV_NAME, PREVIEW_SONIC_ORIGINS, QUEUE_LINE_ENV_NAME, REJECT_FIRST_ENV_NAME, REVIEWED_PROGRAMS_ENV_NAME, SECOND_REQUEST_ENV_NAME, SIGNIN_FIRST_ENV_NAME, SIMPLER_CONSENT_ENV_NAME, SIMPLER_CONSENT_REJECT_FIRST_ENV_NAME, SOLSUI_ENV_NAME, SOLSUI_PREVIEW_ORIGINS, SOLSUI_VAULT_ORIGINS } from '../stack.ts';
import { MockApi } from './api.ts';
import { GoogleBackend } from './google-backend.ts';
import { installClockPropagation } from './stack-clock.ts';
import { newAccessKeys } from './access.ts';
import { AdminLanes } from './admin-lane.ts';
import { LocalIssuer, newIssuerKey } from './issuer.ts';
import { loadApiModules } from './api-modules.ts';
import { Chain } from './chain.ts';
import { D1Shim } from './d1.ts';
import { demoHost } from './demo.ts';
import { stampsHost } from './stamps.ts';
import { E2E_PAGES, authHost, type PagesEnv, vaultHost } from './hosts.ts';
import { dropStylesheets } from './drop-stylesheet.ts';
import { serve, servedAt } from './http.ts';
import { MockEvm, partnerHost } from './partner.ts';
import { e2eRelayer } from '../relayer-key.ts';

export async function startStack(fingerprint: string): Promise<void> {
  const modules = await loadApiModules();
  const d1 = new D1Shim();
  const chain = new Chain();
  // Email login (batch 8a): the issuer's throwaway key, active on the mocked chain and known to the API.
  const issuerKey = newIssuerKey();
  chain.emailKey = { kid: issuerKey.publicJwk.kid, n: issuerKey.publicJwk.n, e: issuerKey.publicJwk.e };
  // Google's server-side endpoints for the Workers in this process (google-match's tokeninfo, userinfo, JWKS, revoke).
  const google = await GoogleBackend.create();
  google.install();
  // A pinned test's calls from here to the stack's other servers (the mocked NEAR RPC) stay on its clock.
  installClockPropagation();
  chain.googleKid = google.kid;
  const evm = new MockEvm(e2eRelayer().address);
  const api = new MockApi(d1, chain, modules, { fingerprint, email: { iss: EMAIL_ISS, publicKeys: [issuerKey.publicJwk] }, googleKey: () => google.privateJwk(), evm });
  // The stack's Cloudflare Access stand-in (access.ts): one team key, for the issuer's staff routes and the admin lanes.
  const access = newAccessKeys();
  const issuer = await LocalIssuer.start(d1, issuerKey, access);
  api.env.EMAIL_ISSUER = issuer.binding();
  const loopback = ['127.0.0.1'];

  // Browsers resolve localhost and *.localhost to 127.0.0.1 or ::1; listen on both where the machine has IPv6 loopback.
  const partnerHosts = ['127.0.0.1', ...(await hasIpv6Loopback() ? ['::1'] : [])];
  await serve(PORTS.partner, partnerHosts, partnerHost());
  await serve(PORTS.siteB, partnerHosts, partnerHost());
  await serve(PORTS.demo, partnerHosts, demoHost());
  await serve(PORTS.stamps, partnerHosts, stampsHost());
  await serve(PORTS.vault, loopback, vaultHost(modules, d1));
  // The network-change spec's dropped stylesheet (drop-stylesheet.ts): only for a context that sends its cookie.
  await serve(PORTS.auth, loopback, dropStylesheets(authHost(modules)));
  // The preview env's auth pages (D976 phase 2): E2E_ENV's API and vault, the EVM preview switched on. Passkeys OFF
  // here (D1088 review): the one auth host left with /login's passkeys-off policy (`frame-ancestors 'none'` alone), so
  // a spec still loads /login under it (tests/approval-preview.spec.ts).
  await serve(PORTS.previewAuth, loopback, authHost(modules, { ...E2E_PAGES, envName: PREVIEW_ENV_NAME, authOrigin: PREVIEW_AUTH_ORIGIN, evmPreviewOrigins: PREVIEW_ORIGINS.join(' '), passkeys: false }));
  await serve(PORTS.previewSonicAuth, loopback, authHost(modules, { ...E2E_PAGES, envName: PREVIEW_SONIC_ENV_NAME, authOrigin: PREVIEW_SONIC_AUTH_ORIGIN, evmPreviewOrigins: PREVIEW_SONIC_ORIGINS.join(' '), passkeys: false }));
  // The same build behind E2E_ENV's own auth origin, for the live smoke runner's test (it routes AUTH_ORIGIN here).
  await serve(PORTS.liveSmokePreviewAuth, loopback, servedAt(E2E_PAGES.authOrigin, authHost(modules, { ...E2E_PAGES, envName: PREVIEW_ENV_NAME, evmPreviewOrigins: PREVIEW_ORIGINS.join(' '), passkeys: false })));
  // Passkeys on (piece 6-2): served at localhost, as a WebAuthn domain must be a name.
  await serve(PORTS.passkeyAuth, partnerHosts, authHost(modules, { ...E2E_PAGES, envName: PASSKEY_ENV_NAME, authOrigin: PASSKEY_AUTH_ORIGIN, passkeys: true }));
  // "Reject" first on red windows (D1049): E2E_ENV's auth host over the switch-on build, as if at its own origin.
  await serve(PORTS.rejectFirstAuth, loopback, servedAt(E2E_PAGES.authOrigin, authHost(modules, { ...E2E_PAGES, envName: REJECT_FIRST_ENV_NAME })));
  // The fallback Google flow, second_request (D254): E2E_ENV's auth host over that build, as if at its own origin.
  await serve(PORTS.secondRequestAuth, loopback, servedAt(E2E_PAGES.authOrigin, authHost(modules, { ...E2E_PAGES, envName: SECOND_REQUEST_ENV_NAME })));
  // Sign-in first, email permission second (D1057): E2E_ENV's auth host over the switch-on build, as if at its own origin.
  await serve(PORTS.signinFirstAuth, loopback, servedAt(E2E_PAGES.authOrigin, authHost(modules, { ...E2E_PAGES, envName: SIGNIN_FIRST_ENV_NAME })));
  // The line for queued requests (D1056), with reject-first on: the same way, over its own build.
  await serve(PORTS.queueLineAuth, loopback, servedAt(E2E_PAGES.authOrigin, authHost(modules, { ...E2E_PAGES, envName: QUEUE_LINE_ENV_NAME })));
  // Journear's reviewed program calls (D1078), test-signed, with reject-first on: the same way, over its own build.
  await serve(PORTS.reviewedProgramsAuth, loopback, servedAt(E2E_PAGES.authOrigin, authHost(modules, { ...E2E_PAGES, envName: REVIEWED_PROGRAMS_ENV_NAME })));
  // The shorter automatic-approvals window (D1058), alone and with "Reject" first: the same, over their own builds.
  await serve(PORTS.simplerConsentAuth, loopback, servedAt(E2E_PAGES.authOrigin, authHost(modules, { ...E2E_PAGES, envName: SIMPLER_CONSENT_ENV_NAME })));
  await serve(PORTS.simplerConsentRejectFirstAuth, loopback, servedAt(E2E_PAGES.authOrigin, authHost(modules, { ...E2E_PAGES, envName: SIMPLER_CONSENT_REJECT_FIRST_ENV_NAME })));
  await serve(PORTS.api, loopback, (req) => api.handle(req));
  // Solana and Sui mainnet sends in the staff demo (SOLSUI_ENV): its vault, its auth pages and an API Worker with the two
  // chains' wallets on, on the same D1 and chain, each as if at E2E_ENV's own origin (a spec's routes send them here).
  // Its Worker carries the default one's secrets (one env's set), so a user signed in through both has one User ID.
  const solsui: PagesEnv = { ...E2E_PAGES, envName: SOLSUI_ENV_NAME, evmPreviewOrigins: SOLSUI_PREVIEW_ORIGINS.join(' '), solanaRpcOrigins: SOLSUI_VAULT_ORIGINS.solana, suiGraphqlOrigins: SOLSUI_VAULT_ORIGINS.sui };
  const solsuiApi = new MockApi(d1, chain, modules, { serves: { envName: SOLSUI_ENV_NAME, vaultOrigin: E2E_PAGES.vaultOrigin, authOrigin: E2E_PAGES.authOrigin, apiUrl: E2E_PAGES.apiUrl }, email: { iss: EMAIL_ISS, publicKeys: [issuerKey.publicJwk] }, chainWallets: true, secretsOf: api });
  await serve(PORTS.solsuiVault, loopback, servedAt(E2E_PAGES.vaultOrigin, vaultHost(modules, d1, solsui)));
  await serve(PORTS.solsuiAuth, loopback, servedAt(E2E_PAGES.authOrigin, authHost(modules, solsui)));
  await serve(PORTS.solsuiApi, loopback, servedAt(E2E_PAGES.apiUrl, (req) => solsuiApi.handle(req)));
  // The approval window's layout while the wallet loads (D1245): both hosts over the switch-on builds, as if at their own
  // origins.
  const earlyLayout: PagesEnv = { ...E2E_PAGES, envName: EARLY_LAYOUT_ENV_NAME };
  await serve(PORTS.earlyLayoutVault, loopback, servedAt(E2E_PAGES.vaultOrigin, vaultHost(modules, d1, earlyLayout)));
  await serve(PORTS.earlyLayoutAuth, loopback, servedAt(E2E_PAGES.authOrigin, authHost(modules, earlyLayout)));
  // The coin and network logos (D1244), alone and with the other switches: E2E_ENV's auth host over their builds.
  await serve(PORTS.logosAuth, loopback, servedAt(E2E_PAGES.authOrigin, authHost(modules, { ...E2E_PAGES, envName: LOGOS_ENV_NAME })));
  await serve(PORTS.logosAllAuth, loopback, servedAt(E2E_PAGES.authOrigin, authHost(modules, { ...E2E_PAGES, envName: LOGOS_ALL_ENV_NAME })));
  await serve(PORTS.issuer, loopback, issuer.handler());
  // The staff admin portal's lanes: each starts on its first request (admin-lane.ts).
  const lanes = new AdminLanes({ access, issuer: issuer.directoryRpc });
  const lanePorts = { demo: PORTS.admin, chromium: PORTS.adminChromium, firefox: PORTS.adminFirefox, webkit: PORTS.adminWebkit } as const;
  for (const [name, origin] of Object.entries(ADMIN_LANES)) await serve(lanePorts[name as keyof typeof lanePorts], loopback, lanes.handler(name, origin));
  // The partner console in the browser lanes (D899): the same lane thread answers its two origins.
  const consolePorts = { chromium: [PORTS.consoleChromium, PORTS.consoleAuthChromium], firefox: [PORTS.consoleFirefox, PORTS.consoleAuthFirefox], webkit: [PORTS.consoleWebkit, PORTS.consoleAuthWebkit] } as const;
  for (const name of Object.keys(CONSOLE_LANES) as (keyof typeof CONSOLE_LANES)[]) for (const port of consolePorts[name]) await serve(port, loopback, lanes.handler(name, ADMIN_LANES[name]));
  // Live mode (LIVE_ENV): a second Worker and pair of page hosts for the https origins, on the same D1 and chain.
  const live: PagesEnv = { envName: LIVE_ENV_NAME, vaultOrigin: LIVE_VAULT_ORIGIN, authOrigin: LIVE_AUTH_ORIGIN, apiUrl: LIVE_API_URL, nearRpc: LIVE_NEAR_RPC };
  const liveApi = new MockApi(d1, chain, modules, { serves: live });
  await serve(PORTS.liveVault, loopback, servedAt(LIVE_VAULT_ORIGIN, vaultHost(modules, d1, live)));
  await serve(PORTS.liveAuth, loopback, servedAt(LIVE_AUTH_ORIGIN, authHost(modules, live)));
  await serve(PORTS.liveApi, loopback, servedAt(LIVE_API_URL, (req) => liveApi.handle(req)));
  await serve(PORTS.near, loopback, chain.handler());
  // The env's rpcFallback: another endpoint on the same chain (a member's path is confirmed on both, D263).
  await serve(PORTS.nearFallback, loopback, chain.handler('fallback'));
  await serve(PORTS.evm, loopback, evm.handler());
}

async function hasIpv6Loopback(): Promise<boolean> {
  const { createServer } = await import('node:net');
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen(0, '::1', () => s.close(() => resolve(true)));
  });
}

// apps/api's info-level request logs (one JSON line per request) would bury Playwright's output: LOG=1 shows them.
// Warnings and errors always show.
if (!process.env.LOG) {
  const info = console.log.bind(console);
  console.log = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].startsWith('{"level":"info"')) return;
    info(...args);
  };
}

// Of the code as it is before the build reads it: what /__e2e/health reports to tests/global-setup.ts.
const fingerprint = stackFingerprint();
if (!process.argv.includes('--no-build')) await buildAll();
await startStack(fingerprint);
console.log('[e2e] stack ready');
