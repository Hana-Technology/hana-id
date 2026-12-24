// The local stack the Playwright suite runs against (docs/batch-b-spec.md "Tests → Playwright"): the partner on
// http://localhost, a second partner site on http://site-b.localhost, the vault and auth origins on http://127.0.0.1
// (a `local` env, so both partner sites are cross-site to Hana, as in production), apps/api's own Worker for the Hana
// API (with /v1/login and /v1/derive mocked), a mocked NEAR RPC and EVM chain RPC, and a test MPC whose network key is
// pinned in the bundles. Live mode (below) adds a second env for pk_live_ apps, on https origins the tests route.
//
// The envs live here, not in envs/: a manifest there would put a loopback (or routed-only) env into every build's
// HANA_ENVS (the list the published partner client accepts). The bundles are built for them by src/build.ts with the
// real per-env build scripts of @hana-id/web, so each is pinned exactly as a deployed env's constants are.
import { bls12_381 as bls } from '@noble/curves/bls12-381';
import { base58 } from '@scure/base';
import type { HanaEnv } from '@hana-id/web';
import { DEMO_CHECK_IN, DEMO_CHECK_IN_CALLDATA } from '@hana-id/core';
import { SPONSOR_DELEGATES } from '@hana-id/core/evm-sponsor';
import { portBase, portsFrom } from './ports.ts';

export const ENV_NAME = 'local-e2e';

export { BROWSER_BLOCKED_PORTS, DEFAULT_PORT_BASE, portBase, portsFrom } from './ports.ts';

/**
 * The ports of this run. They are fixed for a run: the bundles inline the origins, so they can't change between the
 * build and the tests.
 */
export const PORTS = portsFrom(portBase());

export const PARTNER_ORIGIN = `http://localhost:${PORTS.partner}`;
export const SITE_B_ORIGIN = `http://site-b.localhost:${PORTS.siteB}`;
export const DEMO_ORIGIN = `http://localhost:${PORTS.demo}`;
/** The stamps site (apps/stamps). */
export const STAMPS_ORIGIN = `http://localhost:${PORTS.stamps}`;
export const VAULT_ORIGIN = `http://127.0.0.1:${PORTS.vault}`;
export const AUTH_ORIGIN = `http://127.0.0.1:${PORTS.auth}`;
export const API_URL = `http://127.0.0.1:${PORTS.api}`;
export const ISSUER_URL = `http://127.0.0.1:${PORTS.issuer}`;
/** The email tokens' iss (`{emailIssuer.url}/v1/email`, D230). */
export const EMAIL_ISS = `${ISSUER_URL}/v1/email`;
export const NEAR_RPC = `http://127.0.0.1:${PORTS.near}`;
export const NEAR_RPC_FALLBACK = `http://127.0.0.1:${PORTS.nearFallback}`;
export const EVM_RPC = `http://127.0.0.1:${PORTS.evm}`;

/**
 * The staff admin portal's lanes (src/server/admin-lane.ts): `demo` for a person's hand test, one per browser project
 * for the suite. Each is apps/admin's Worker on its own origin, with its own relayer.
 */
export const ADMIN_LANES = Object.freeze({
  demo: `http://127.0.0.1:${PORTS.admin}`,
  chromium: `http://127.0.0.1:${PORTS.adminChromium}`,
  firefox: `http://127.0.0.1:${PORTS.adminFirefox}`,
  webkit: `http://127.0.0.1:${PORTS.adminWebkit}`,
});
export type AdminLaneName = keyof typeof ADMIN_LANES;
/**
 * The partner console in each browser project's admin lane (D899, src/server/lane-console.ts): its origin and its auth
 * origin, served by that lane's thread over the lane's API.
 */
export const CONSOLE_LANES = Object.freeze({
  chromium: { origin: `http://127.0.0.1:${PORTS.consoleChromium}`, authOrigin: `http://127.0.0.1:${PORTS.consoleAuthChromium}` },
  firefox: { origin: `http://127.0.0.1:${PORTS.consoleFirefox}`, authOrigin: `http://127.0.0.1:${PORTS.consoleAuthFirefox}` },
  webkit: { origin: `http://127.0.0.1:${PORTS.consoleWebkit}`, authOrigin: `http://127.0.0.1:${PORTS.consoleAuthWebkit}` },
});
/** A foreign site, served by Playwright routes only (see tests/fixtures.ts): it never runs Hana code. */
export const EVIL_ORIGIN = 'http://evil.e2e.test';

/** The mocked EVM chain (anvil's id). */
export const EVM_CHAIN_ID = 31337;

/** Core's pinned delegate on the mocked chain (its deterministic local deployment, D834). */
export const E2E_SPONSOR_DELEGATE = (SPONSOR_DELEGATES[EVM_CHAIN_ID] as { address: string }).address;

/**
 * Gas sponsorship on the mocked chain (HanaEnv.evmSponsor, D834): core's pinned local delegate, the stack's relayer
 * (src/relayer-key.ts: a key made at the first run, kept in .build/; build.ts puts its address into the bundles) and
 * the mocked EVM RPC, ONE endpoint (only a local* env may have one: the vault reads the account's setup itself, D855).
 */
export const e2eEvmSponsor = (relayer: string): NonNullable<HanaEnv['evmSponsor']> =>
  Object.freeze({ [String(EVM_CHAIN_ID)]: Object.freeze({ delegate: E2E_SPONSOR_DELEGATE, relayer, rpc: EVM_RPC }) });

/** Journear's demo check-in on the mocked chain: core's pin (D854), never a copy of its address. */
export const E2E_CHECK_IN = (DEMO_CHECK_IN[EVM_CHAIN_ID] as { address: string }).address;

/** The CheckIn demo (contracts/evm-delegate) and the two made-up contracts the sponsorship tests call. */
export const E2E_SPONSOR_TARGETS = Object.freeze([
  { address: E2E_CHECK_IN, selectors: [DEMO_CHECK_IN_CALLDATA], maxDataBytes: 4, label: 'Check-in' },
  { address: '0x4444444444444444444444444444444444444444', selectors: ['0x183ff085'], maxDataBytes: 4, label: 'Unknown' },
  { address: '0x1111111111111111111111111111111111111111', selectors: ['0xa9059cbb', '0x095ea7b3'], maxDataBytes: 68, label: 'Token' },
]);

/**
 * The hosted demo's app (DEMO_PK) on the stack's allowlist: Journear's demo check-in only, and only its exact call data
 * (`exactCalldata`, D835: no trailing bytes), as a deployed env would list the demo app for the gas-free card (D867).
 */
export const E2E_DEMO_SPONSOR_TARGETS = Object.freeze([{ address: E2E_CHECK_IN, selectors: [DEMO_CHECK_IN_CALLDATA], exactCalldata: [DEMO_CHECK_IN_CALLDATA], maxDataBytes: 4, label: 'Demo check-in' }]);

/**
 * The API's EVM_SPONSOR (D836) for the mocked chain in this local env, sponsoring `appIds` (the API answers each
 * request with its own app's var: a manifest lists at most 8 apps) for `targets`. Wide limits: the suite's browsers
 * share one relayer.
 */
export const e2eEvmSponsorVar = (relayer: string, appIds: readonly string[] = [], targets: readonly object[] = E2E_SPONSOR_TARGETS): string =>
  JSON.stringify({
    relayerAddress: relayer,
    chains: {
      [String(EVM_CHAIN_ID)]: {
        rpc: EVM_RPC,
        delegate: E2E_SPONSOR_DELEGATE,
        opStack: false,
        maxGasPerTx: 300_000,
        maxFeePerGasGwei: 10,
        maxPriorityFeePerGasGwei: 1,
        maxCallsPerBatch: 4,
        deadlineMaxS: 300,
        minGas: 100_000,
        dailyBudgetEth: 1,
        appDailyBudgetEth: 0.5,
        lowBalanceEth: 0.01,
        perUserPerDay: 1000,
        perAppPerDay: 50_000,
        sendsPerDay: 100_000,
        sendsPerMinute: 10_000,
        // local* only (D836): the wallet proof of the session (D856) ties the account to the user.
        requireKnownAccount: false,
      },
    },
    apps: Object.fromEntries(appIds.map((id) => [id, { [String(EVM_CHAIN_ID)]: targets }])),
  });

/**
 * The test MPC's master secret. Test-only and public on purpose: the e2e env pins its public key, so the mock MPC can
 * answer CKD requests that pass the vault's pairing check. It is a small constant so no scanner mistakes it for a key.
 */
export const TEST_MPC_MSK = 0x5eed_e2e0_0000_0001n;

const G2 = bls.G2.ProjectivePoint;

export const TEST_CKD_NETWORK_KEY = `bls12381g2:${base58.encode(G2.BASE.multiply(TEST_MPC_MSK).toRawBytes(true))}`;

/** The demo guestbook's account on the mocked testnet (the demo's `near.guestbook`, src/server/chain.ts). */
export const E2E_GUESTBOOK = 'e2e-guestbook.testnet';

/** The stamps contract's account on the mocked testnet (the site's `near.stamps`, src/server/stamps-contract.ts). */
export const E2E_STAMPS = 'e2e-stamps.testnet';

export const E2E_ENV: HanaEnv = Object.freeze({
  name: ENV_NAME,
  network: 'testnet',
  apiUrl: API_URL,
  vaultOrigin: VAULT_ORIGIN,
  authOrigin: AUTH_ORIGIN,
  signer: 'e2e-signer.testnet',
  relayer: 'e2e-relayer.testnet',
  rpc: NEAR_RPC,
  rpcFallback: NEAR_RPC_FALLBACK,
  ckdNetworkKey: TEST_CKD_NETWORK_KEY,
  devEnv: true,
  emailIssuerUrl: ISSUER_URL,
  emailIss: EMAIL_ISS,
  // Journear's reviewed NEAR contracts (D885) on the mocked testnet: the stack's models of the two contracts
  // (src/server/stamps-contract.ts, src/server/chain.ts, held against the real wasm, D805), as a reviewed env's build
  // carries its manifest's locked accounts. Live mode's env inherits them.
  nearReviewed: Object.freeze({ stamps: E2E_STAMPS, guestbook: E2E_GUESTBOOK }),
  // Passkey sign-in switched on for this env's pages (passkey piece 6-3): its passkey domain is the auth origin's
  // host, as the manifest's rule says. The vault offers a passkey only to an app whose row lists one and whose scope
  // has the passkey client on the mocked chain (src/server/chain.ts `passkeyScopes`, set by `newApp({loginMethods})`
  // with `passkey`), and only to a page on SDK 0.8.0 or later: every other spec's sign-in is as before. Live mode's
  // and the preview's envs leave it out (withoutPasskey).
  passkey: Object.freeze({ rpId: new URL(AUTH_ORIGIN).hostname }),
});

/** An env derived from E2E_ENV for another origin: no passkey domain (it would not be that origin's host). */
function withoutPasskey(e: HanaEnv): HanaEnv {
  const { passkey: _p, ...rest } = e;
  return rest;
}

// ---- the EVM transaction preview, switched on (D976 phase 2) ----
//
// The preview is off in every env but sandbox-dev (its manifest's `evm.preview`, D1076), and E2E_ENV keeps it off, so
// every other spec sees today's approval window. PREVIEW_ENV is E2E_ENV with the switch on, its auth pages built and served on an origin of
// their own (PORTS.previewAuth); the vault, API and chain are E2E_ENV's. Its two providers per chain are https names
// under the reserved `.test` domain (two registrable domains, as the manifest's rule asks): nothing resolves them,
// tests/approval-preview.spec.ts answers them in its browser context's routes with recorded answers (core's scripted
// node), so no request leaves the machine.

export const PREVIEW_ENV_NAME = 'local-e2e-preview';
export const PREVIEW_AUTH_ORIGIN = `http://127.0.0.1:${PORTS.previewAuth}`;
/** The preview's providers: Base Sepolia's and Sepolia's, each a first and a fallback on another registrable domain. */
export const PREVIEW_RPCS = Object.freeze({
  84532: Object.freeze({ rpc: 'https://base.e2e-preview.test', rpcFallback: 'https://base.e2e-preview-two.test' }),
  11155111: Object.freeze({ rpc: 'https://sepolia.e2e-preview.test', rpcFallback: 'https://sepolia.e2e-preview-two.test' }),
});
/**
 * The staff mainnet demo's preview in the same build (`evmMainnetPreview`, manifest `evm.mainnet.preview`, in no
 * manifest today): Base mainnet's two providers, `.test` names answered by the spec's routes like the others
 * (tests/approval-preview-mainnet-demo.spec.ts). The window asks them only for a demo request it accepts itself.
 */
export const MAINNET_PREVIEW_RPCS = Object.freeze({
  8453: Object.freeze({ rpc: 'https://base-mainnet.e2e-preview.test', rpcFallback: 'https://base-mainnet.e2e-preview-two.test' }),
});
/** The auth Worker's EVM_PREVIEW_ORIGINS for PREVIEW_ENV, as scripts/pages-wrangler.ts writes it: sorted, each once. */
export const PREVIEW_ORIGINS: readonly string[] = Object.freeze([...new Set<string>([...Object.values(PREVIEW_RPCS), ...Object.values(MAINNET_PREVIEW_RPCS)].flatMap((c) => [c.rpc, c.rpcFallback]))].sort());

/**
 * Where PREVIEW_ENV's auth pages are also served as if at AUTH_ORIGIN (src/server/main.ts `servedAt`): the live smoke
 * runner's test routes AUTH_ORIGIN here in its own browser context, so its approval windows have the preview on.
 */
export const LIVE_SMOKE_PREVIEW_UPSTREAM = `http://127.0.0.1:${PORTS.liveSmokePreviewAuth}`;

export const PREVIEW_ENV: HanaEnv = Object.freeze({
  ...withoutPasskey(E2E_ENV),
  name: PREVIEW_ENV_NAME,
  authOrigin: PREVIEW_AUTH_ORIGIN,
  evmPreview: Object.freeze({ '84532': PREVIEW_RPCS[84532], '11155111': PREVIEW_RPCS[11155111] }),
  evmMainnetPreview: Object.freeze({ '8453': MAINNET_PREVIEW_RPCS[8453] }),
});

// ---- Sonic's one switch, on ----
//
// sandbox-dev's manifest names 146 in `evm.mainnet.preview`: the window then reads a request the vault marks as under
// the Sonic switch (`mainnetDemoSonic`) with the Sonic config, and previews it on Sonic. PREVIEW_SONIC_ENV is
// PREVIEW_ENV with that block, its auth pages built and served on an origin of their own (PORTS.previewSonicAuth), so
// PREVIEW_ENV keeps Sonic off. Sonic's two providers are `.test` names answered by the spec's routes like the others.

export const PREVIEW_SONIC_ENV_NAME = 'local-e2e-preview-sonic';
export const PREVIEW_SONIC_AUTH_ORIGIN = `http://127.0.0.1:${PORTS.previewSonicAuth}`;
/** Sonic mainnet's two providers in PREVIEW_SONIC_ENV. */
export const SONIC_PREVIEW_RPCS = Object.freeze({
  146: Object.freeze({ rpc: 'https://sonic-mainnet.e2e-preview.test', rpcFallback: 'https://sonic-mainnet.e2e-preview-two.test' }),
});
/** The auth Worker's EVM_PREVIEW_ORIGINS for PREVIEW_SONIC_ENV: PREVIEW_ORIGINS and Sonic's two, sorted, each once. */
export const PREVIEW_SONIC_ORIGINS: readonly string[] = Object.freeze([...new Set<string>([...PREVIEW_ORIGINS, SONIC_PREVIEW_RPCS[146].rpc, SONIC_PREVIEW_RPCS[146].rpcFallback])].sort());

export const PREVIEW_SONIC_ENV: HanaEnv = Object.freeze({
  ...PREVIEW_ENV,
  name: PREVIEW_SONIC_ENV_NAME,
  authOrigin: PREVIEW_SONIC_AUTH_ORIGIN,
  evmMainnetPreview: Object.freeze({ '8453': MAINNET_PREVIEW_RPCS[8453], '146': SONIC_PREVIEW_RPCS[146] }),
});

// ---- passkeys switched on (piece 6-2) ----
//
// E2E_ENV has a passkey domain too (piece 6-3), but its auth origin is 127.0.0.1, and WebAuthn refuses an IP address
// as its domain: its window shows the passkey screens, and the device's sheet can't open there. PASSKEY_ENV is E2E_ENV
// with its auth pages built and served on their own origin (PORTS.passkeyAuth) at `localhost`, whose passkey domain is
// exactly that host (the manifest's rule), so the browser's own WebAuthn runs. Its vault, API and chain are E2E_ENV's;
// tests/passkey-window.spec.ts plays the vault's side of the window (D1033).

export const PASSKEY_ENV_NAME = 'local-e2e-passkey';
export const PASSKEY_AUTH_ORIGIN = `http://localhost:${PORTS.passkeyAuth}`;
export const PASSKEY_ENV: HanaEnv = Object.freeze({
  ...E2E_ENV,
  name: PASSKEY_ENV_NAME,
  authOrigin: PASSKEY_AUTH_ORIGIN,
  passkey: Object.freeze({ rpId: 'localhost' }),
});

// ---- "Reject" first on red windows, switched on (D1049, simpler approvals piece 3) ----
//
// The switch is off in every env (no manifest has `rejectMainOnRed`; D1070 kept it off until piece 6), and E2E_ENV
// keeps it off, so every other spec sees today's buttons.
// REJECT_FIRST_ENV is E2E_ENV with the switch on and nothing else changed: the same auth origin, so the
// partner page's SDK, the vault and the API are E2E_ENV's, unchanged. Its auth pages are built into a folder of their
// own and served on PORTS.rejectFirstAuth as if at AUTH_ORIGIN (src/server/main.ts `servedAt`); a spec that wants them
// routes AUTH_ORIGIN there in its own browser context (`REJECT_FIRST_UPSTREAM`), as live mode's routes do, so the real
// flow (partner page → SDK → vault → this window → the partner's result) runs with the switch on.

export const REJECT_FIRST_ENV_NAME = 'local-e2e-reject-first';
/** Where the reject-first env's auth pages are served (a spec's route sends AUTH_ORIGIN's requests here). */
export const REJECT_FIRST_UPSTREAM = `http://127.0.0.1:${PORTS.rejectFirstAuth}`;
export const REJECT_FIRST_ENV: HanaEnv = Object.freeze({ ...E2E_ENV, name: REJECT_FIRST_ENV_NAME, rejectMainOnRed: true as const });

// ---- the fallback Google flow, second_request (D254) ----
//
// How the sign-in window asks Google for the email scope is a code constant (packages/web auth/google.ts
// GOOGLE_EMAIL_FLOW, 'token_first' since D270), not an env field, so every other spec's pages run token_first.
// SECOND_REQUEST_ENV is E2E_ENV under another name: its auth pages are built from a copy of @hana-id/web's source with
// that one constant set to 'second_request' (src/build.ts `buildSecondRequestPages`; the source in the checkout is never
// touched) and served on PORTS.secondRequestAuth as if at AUTH_ORIGIN, as the reject-first env's are; a spec routes
// AUTH_ORIGIN there in its own browser context (`SECOND_REQUEST_UPSTREAM`, src/browser-routes.ts routeSecondRequest).
// The vault stays E2E_ENV's: its only use of the flow is a record-only login (an app without email login).

export const SECOND_REQUEST_ENV_NAME = 'local-e2e-second-request';
/** Where the second_request env's auth pages are served (a spec's route sends AUTH_ORIGIN's requests here). */
export const SECOND_REQUEST_UPSTREAM = `http://127.0.0.1:${PORTS.secondRequestAuth}`;
export const SECOND_REQUEST_ENV: HanaEnv = Object.freeze({ ...E2E_ENV, name: SECOND_REQUEST_ENV_NAME });
/** The one line of packages/web/src/auth/google.ts the copy changes: the flow in force (D270). */
export const FLOW_IN_FORCE = "export const GOOGLE_EMAIL_FLOW: GoogleEmailFlow = 'token_first';";

/**
 * google.ts's text with GOOGLE_EMAIL_FLOW set to 'second_request' (D254), for the copy src/build.ts builds. The line
 * must be there exactly once: a rename or a changed default fails the build instead of building another flow under the
 * fallback's name.
 */
export function withSecondRequest(googleTs: string): string {
  if (googleTs.split(FLOW_IN_FORCE).length !== 2) throw new Error(`packages/web/src/auth/google.ts must contain ${FLOW_IN_FORCE} exactly once`);
  return googleTs.replace(FLOW_IN_FORCE, FLOW_IN_FORCE.replace("'token_first'", "'second_request'"));
}

// ---- sign-in first, email permission second, switched on (D1057) ----
//
// The switch is a code constant (packages/web auth/signin-first.ts SIGNIN_FIRST_FOR_RETURNING), not an env field; it is
// on as it ships, so every spec's pages run this order on a browser's second Google sign-in (the specs check
// `google.kinds` from a fresh browser context, whose first sign-in is token_first). SIGNIN_FIRST_ENV is E2E_ENV under
// another name, kept so the switch can go off again in one line: its
// auth pages are built from a copy of @hana-id/web's source with that one constant on (src/build.ts
// `buildSigninFirstPages`) and served on PORTS.signinFirstAuth as if at AUTH_ORIGIN, as the second_request env's are; a
// spec routes AUTH_ORIGIN there in its own browser context (`SIGNIN_FIRST_UPSTREAM`, src/browser-routes.ts
// routeSigninFirst). The vault stays E2E_ENV's: the change is in the auth pages only.

export const SIGNIN_FIRST_ENV_NAME = 'local-e2e-signin-first';
/** Where the sign-in-first env's auth pages are served (a spec's route sends AUTH_ORIGIN's requests here). */
export const SIGNIN_FIRST_UPSTREAM = `http://127.0.0.1:${PORTS.signinFirstAuth}`;
export const SIGNIN_FIRST_ENV: HanaEnv = Object.freeze({ ...E2E_ENV, name: SIGNIN_FIRST_ENV_NAME });
/** The switch's line in packages/web/src/auth/signin-first.ts, off, and switched on (as it ships). */
export const SIGNIN_FIRST_OFF = 'export const SIGNIN_FIRST_FOR_RETURNING: boolean = false;';
export const SIGNIN_FIRST_ON = 'export const SIGNIN_FIRST_FOR_RETURNING: boolean = true;';

/**
 * signin-first.ts's text with SIGNIN_FIRST_FOR_RETURNING on, for the copy src/build.ts builds. Exactly one switch line
 * must be there, off or on: once the switch goes on in the source (the go-live's one-line change) the copy is the
 * source unchanged, so the env keeps building. Anything else (a rename, no line, two) fails the build instead of
 * building something else under this env's name.
 */
export function withSigninFirst(source: string): string {
  const off = source.split(SIGNIN_FIRST_OFF).length - 1;
  const on = source.split(SIGNIN_FIRST_ON).length - 1;
  if (off + on !== 1) throw new Error(`packages/web/src/auth/signin-first.ts must contain ${SIGNIN_FIRST_OFF} (or, switched on, ${SIGNIN_FIRST_ON}) exactly once`);
  return on === 1 ? source : source.replace(SIGNIN_FIRST_OFF, SIGNIN_FIRST_ON);
}

// ---- the shorter automatic-approvals window, switched on (D1058, simpler approvals piece 5) ----
//
// The switch is on in sandbox-dev's manifest only (D1070); E2E_ENV keeps it off. SIMPLER_CONSENT_ENV is E2E_ENV
// with `simplerConsent` on and nothing else changed; SIMPLER_CONSENT_REJECT_FIRST_ENV has both switches on (piece 3's
// and piece 5's are independent). Each env's auth pages are built into a folder of their own and served on a port of
// their own as if at AUTH_ORIGIN; a spec routes AUTH_ORIGIN there in its own browser context (src/browser-routes.ts
// `routeSimplerConsent`), so the real flow runs with the switch on.

export const SIMPLER_CONSENT_ENV_NAME = 'local-e2e-simpler-consent';
export const SIMPLER_CONSENT_REJECT_FIRST_ENV_NAME = 'local-e2e-simpler-consent-reject-first';
/** Where the shorter window's auth pages are served (a spec's route sends AUTH_ORIGIN's requests here). */
export const SIMPLER_CONSENT_UPSTREAM = `http://127.0.0.1:${PORTS.simplerConsentAuth}`;
/** The same, with "Reject" first on too. */
export const SIMPLER_CONSENT_REJECT_FIRST_UPSTREAM = `http://127.0.0.1:${PORTS.simplerConsentRejectFirstAuth}`;
export const SIMPLER_CONSENT_ENV: HanaEnv = Object.freeze({ ...E2E_ENV, name: SIMPLER_CONSENT_ENV_NAME, simplerConsent: true as const });
export const SIMPLER_CONSENT_REJECT_FIRST_ENV: HanaEnv = Object.freeze({ ...E2E_ENV, name: SIMPLER_CONSENT_REJECT_FIRST_ENV_NAME, rejectMainOnRed: true as const, simplerConsent: true as const });

// ---- The line for queued requests, switched on (D1056, simpler approvals piece 7) ----
//
// Off in E2E_ENV (on in sandbox-dev's manifest only, D1070). QUEUE_LINE_ENV is REJECT_FIRST_ENV with `queueLine` on too (so the line is
// tested beside the red form) and nothing else changed; its auth pages are served on PORTS.queueLineAuth as if at
// AUTH_ORIGIN, and a spec that wants them routes AUTH_ORIGIN there in its own browser context (`QUEUE_LINE_UPSTREAM`).

export const QUEUE_LINE_ENV_NAME = 'local-e2e-queue-line';
/** Where the queue-line env's auth pages are served (a spec's route sends AUTH_ORIGIN's requests here). */
export const QUEUE_LINE_UPSTREAM = `http://127.0.0.1:${PORTS.queueLineAuth}`;
export const QUEUE_LINE_ENV: HanaEnv = Object.freeze({ ...REJECT_FIRST_ENV, name: QUEUE_LINE_ENV_NAME, queueLine: true as const });

// ---- Journear's reviewed program calls, switched on and test-signed (D1078, simpler approvals piece 6, piece C) ----
//
// Off in E2E_ENV and every env. Every real entry of core's list is unsigned (no signed review yet), so with the
// switch alone nothing on screen changes. REVIEWED_PROGRAMS_ENV is REJECT_FIRST_ENV with `reviewedPrograms` on, and its
// auth pages are built from a copy of @hana-id/web in which the window's list (src/auth/reviewed-list.ts) is core's
// with every entry given a test-only review and no open question (`withSignedReviewedCalls`), so the card, its red
// lines and its buttons can be seen and tested in the real window (src/reviewed-calls-fixture.ts, test only).
// Only this e2e build does that; nothing deployed is built from the copy. Its pages are served on PORTS.reviewedProgramsAuth as if at AUTH_ORIGIN
// (`REVIEWED_PROGRAMS_UPSTREAM`, src/browser-routes.ts `routeReviewedPrograms`).

export const REVIEWED_PROGRAMS_ENV_NAME = 'local-e2e-reviewed-programs';
/** Where the reviewed-programs env's auth pages are served (a spec's route sends AUTH_ORIGIN's requests here). */
export const REVIEWED_PROGRAMS_UPSTREAM = `http://127.0.0.1:${PORTS.reviewedProgramsAuth}`;
export const REVIEWED_PROGRAMS_ENV: HanaEnv = Object.freeze({ ...REJECT_FIRST_ENV, name: REVIEWED_PROGRAMS_ENV_NAME, reviewedPrograms: true as const });

// ---- The approval window's layout while the wallet loads, switched on (D1245) ----
//
// Off in E2E_ENV and in every manifest. EARLY_LAYOUT_ENV is E2E_ENV with `earlyLayout` on and nothing else changed. Both
// the vault (who is asking, and what a Cancel does to the next request) and the auth pages (the layout) read it, so both
// are built and served as if at VAULT_ORIGIN and AUTH_ORIGIN; a spec routes the two there in its own browser context
// (src/browser-routes.ts `routeEarlyLayout`), so the partner page's SDK and the API run unchanged.

export const EARLY_LAYOUT_ENV_NAME = 'local-e2e-early-layout';
/** Where the early-layout env's vault and auth pages are served (a spec's route sends those origins' requests here). */
export const EARLY_LAYOUT_VAULT_UPSTREAM = `http://127.0.0.1:${PORTS.earlyLayoutVault}`;
export const EARLY_LAYOUT_AUTH_UPSTREAM = `http://127.0.0.1:${PORTS.earlyLayoutAuth}`;
export const EARLY_LAYOUT_ENV: HanaEnv = Object.freeze({ ...E2E_ENV, name: EARLY_LAYOUT_ENV_NAME, earlyLayout: true as const });

// ---- The coin and network logos, switched on (D1244) ----
//
// Off in E2E_ENV and in every manifest, so every spec has the windows as they were before the logos. LOGOS_ENV is E2E_ENV
// with `logos` on and nothing else changed; LOGOS_ALL_ENV has the shorter automatic-approvals window, the queue's line and
// the early layout on beside it, as sandbox-dev will once all of them are on. Only the auth pages read the switch, so only
// they are built, served as if at AUTH_ORIGIN (src/browser-routes.ts `routeLogos`; the `logos` option of
// tests/fixtures.ts).

export const LOGOS_ENV_NAME = 'local-e2e-logos';
export const LOGOS_ALL_ENV_NAME = 'local-e2e-logos-all';
/** Where their auth pages are served (a spec's route sends AUTH_ORIGIN's requests here). */
export const LOGOS_UPSTREAM = `http://127.0.0.1:${PORTS.logosAuth}`;
export const LOGOS_ALL_UPSTREAM = `http://127.0.0.1:${PORTS.logosAllAuth}`;
export const LOGOS_ENV: HanaEnv = Object.freeze({ ...E2E_ENV, name: LOGOS_ENV_NAME, logos: true as const });
export const LOGOS_ALL_ENV: HanaEnv = Object.freeze({ ...E2E_ENV, name: LOGOS_ALL_ENV_NAME, logos: true as const, simplerConsent: true as const, queueLine: true as const, earlyLayout: true as const });

// ---- Solana and Sui mainnet sends in the staff mainnet demo, switched on (this test env only) ----
//
// No manifest has `solana.mainnet.demoSends` or `sui.mainnet.demoSends`, and E2E_ENV has no Solana or Sui at all, so
// every other spec is as before. SOLSUI_ENV is E2E_ENV with the `solana` and `sui` blocks, their mainnet providers
// (Solana's one, as the staff demo runs on one; Sui's pair), the window's mainnet test run and balance on the same
// providers, and both `demoSends` flags on. Its vault and auth pages are built under its own name and served on
// PORTS.solsuiVault and PORTS.solsuiAuth as if at VAULT_ORIGIN and AUTH_ORIGIN, and an API Worker with the Solana and
// Sui wallets on (the API records a chain's mainnet signature only then) on PORTS.solsuiApi as if at API_URL, over the
// same D1 and chain; a spec routes the three origins there in its own browser context (src/browser-routes.ts
// `routeSolSui`), so the partner page's SDK runs unchanged. Every provider is an https name under the reserved `.test`
// domain: nothing resolves them, src/solsui-providers.ts answers them in that context's routes, and no request leaves
// the machine.

export const SOLSUI_ENV_NAME = 'local-e2e-solsui';
export const SOLSUI_VAULT_UPSTREAM = `http://127.0.0.1:${PORTS.solsuiVault}`;
export const SOLSUI_AUTH_UPSTREAM = `http://127.0.0.1:${PORTS.solsuiAuth}`;
export const SOLSUI_API_UPSTREAM = `http://127.0.0.1:${PORTS.solsuiApi}`;
/** The env's providers: devnet's and Sui testnet's pairs (never asked about a mainnet send), mainnet's (Solana one, Sui two). */
export const SOLSUI_PROVIDERS = Object.freeze({
  solanaDevnet: 'https://solana-devnet.e2e-solsui.test',
  solanaDevnetFallback: 'https://solana-devnet.e2e-solsui-two.test',
  solanaMainnet: 'https://solana-mainnet.e2e-solsui.test',
  suiTestnet: 'https://sui-testnet.e2e-solsui.test/graphql',
  suiTestnetFallback: 'https://sui-testnet.e2e-solsui-two.test/graphql',
  suiMainnet: 'https://sui-mainnet.e2e-solsui.test',
  suiMainnetFallback: 'https://sui-mainnet.e2e-solsui-two.test',
});
const P = SOLSUI_PROVIDERS;
export const SOLSUI_ENV: HanaEnv = Object.freeze({
  ...E2E_ENV,
  name: SOLSUI_ENV_NAME,
  solana: Object.freeze({ network: 'devnet' as const, rpc: P.solanaDevnet, rpcFallback: P.solanaDevnetFallback }),
  sui: Object.freeze({ network: 'testnet' as const, graphql: P.suiTestnet, graphqlFallback: P.suiTestnetFallback }),
  solanaMainnet: Object.freeze({ rpc: P.solanaMainnet }),
  solanaMainnetPreview: Object.freeze({ rpc: P.solanaMainnet }),
  suiMainnet: Object.freeze({ grpc: P.suiMainnet, grpcFallback: P.suiMainnetFallback }),
  suiMainnetPreview: Object.freeze({ grpc: P.suiMainnet, grpcFallback: P.suiMainnetFallback }),
  solanaMainnetSends: true as const,
  suiMainnetSends: true as const,
});
/** The vault page's SOLANA_RPC_ORIGINS and SUI_GRAPHQL_ORIGINS for SOLSUI_ENV, as gen-wrangler writes them. */
export const SOLSUI_VAULT_ORIGINS = Object.freeze({
  solana: Object.freeze([P.solanaDevnet, P.solanaDevnetFallback, P.solanaMainnet]),
  sui: Object.freeze([P.suiTestnet, P.suiTestnetFallback, P.suiMainnet, P.suiMainnetFallback].map((u) => new URL(u).origin)),
});
/** `/approve`'s EVM_PREVIEW_ORIGINS for SOLSUI_ENV: the window's mainnet providers, sorted, each once. */
export const SOLSUI_PREVIEW_ORIGINS: readonly string[] = Object.freeze([...new Set([P.solanaMainnet, P.suiMainnet, P.suiMainnetFallback])].sort());
/** The window's two lines in packages/web/src/auth/reviewed-list.ts, as built. */
export const WINDOW_LIST_LINES =
  'export const WINDOW_REVIEWED_PROGRAMS: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS;\nexport const WINDOW_REVIEW_NOTES: Readonly<Record<string, string>> = PROGRAM_REVIEW_NOTES;';
/** The test-only fixture the e2e copy re-exports in their place (src/reviewed-calls-fixture.ts). */
export const REVIEWED_CALLS_FIXTURE = decodeURIComponent(new URL('./reviewed-calls-fixture.ts', import.meta.url).pathname);
/** The lines in the e2e copy: the fixture's signed list and notes. Not a real review. */
export const WINDOW_LIST_SIGNED = `export { WINDOW_REVIEWED_PROGRAMS, WINDOW_REVIEW_NOTES } from ${JSON.stringify(REVIEWED_CALLS_FIXTURE)};`;
/**
 * reviewed-list.ts re-exporting the test-only fixture (WINDOW_LIST_SIGNED) in place of core's list and notes. The two
 * lines must be there exactly once: anything else (a rename, no line, two) fails the build instead of building
 * something else under this env's name.
 */
export function withSignedReviewedCalls(source: string): string {
  if (source.split(WINDOW_LIST_LINES).length !== 2) throw new Error(`packages/web/src/auth/reviewed-list.ts must contain ${WINDOW_LIST_LINES} exactly once`);
  return source.replace(WINDOW_LIST_LINES, WINDOW_LIST_SIGNED);
}

// ---- live mode: a pk_live_ app end to end ----
//
// Every env allows loopback partner origins only for pk_test_ keys (apps/api origins.ts, the vault's parentAllowed),
// so a live app needs a partner page on a real-looking origin, and that page must be https: the SDK and the vault need
// a secure context, which an http page on a non-loopback host isn't. An https page can't embed or call the stack's
// http://127.0.0.1 Hana origins (WebKit blocks it as mixed content, Chromium as local network access), so live mode
// has a second env, LIVE_ENV, whose every origin is https on a `.test` name (reserved, RFC 2606). Nothing resolves
// those names: each test's browser context routes them (tests/fixtures.ts, LIVE_UPSTREAMS) to the stack's servers,
// as a TLS-terminating front would. The Hana hosts behind them are apps/api's own (vault page, auth pages, Worker) on
// the same D1 and mocked chain, configured with LIVE_ENV's origins; the bundles are built for LIVE_ENV by the same
// per-env build scripts. So a live app goes through the production rules unchanged: no env rule is relaxed, and no
// production env or manifest is touched.

export const LIVE_ENV_NAME = 'local-e2e-live';

/** The partner test app in live mode (the same page as PARTNER_ORIGIN, with `?env=local-e2e-live`). */
export const LIVE_PARTNER_ORIGIN = 'https://partner.e2e-live.test';
export const LIVE_VAULT_ORIGIN = 'https://vault.e2e-hana.test';
export const LIVE_AUTH_ORIGIN = 'https://auth.e2e-hana-auth.test';
export const LIVE_API_URL = 'https://api.e2e-hana.test';
export const LIVE_NEAR_RPC = 'https://rpc.e2e-near.test';
export const LIVE_EVM_RPC = 'https://rpc.e2e-evm.test';

/** Where each live origin is served: the routes in tests/fixtures.ts forward to these. */
export const LIVE_UPSTREAMS: Readonly<Record<string, string>> = Object.freeze({
  [LIVE_PARTNER_ORIGIN]: PARTNER_ORIGIN,
  [LIVE_VAULT_ORIGIN]: `http://127.0.0.1:${PORTS.liveVault}`,
  [LIVE_AUTH_ORIGIN]: `http://127.0.0.1:${PORTS.liveAuth}`,
  [LIVE_API_URL]: `http://127.0.0.1:${PORTS.liveApi}`,
  [LIVE_NEAR_RPC]: NEAR_RPC,
  [LIVE_EVM_RPC]: EVM_RPC,
});

/**
 * An env's constants without the email issuer and the second RPC: live mode runs no issuer, so no link, and its pages
 * (https) couldn't reach the stack's http fallback anyway.
 */
function withoutEmail(e: HanaEnv): HanaEnv {
  const { emailIssuerUrl: _u, emailIss: _i, rpcFallback: _f, ...rest } = e;
  return rest;
}

/** The live-mode env: E2E_ENV's chain accounts and test MPC, with the https origins above. */
export const LIVE_ENV: HanaEnv = Object.freeze({
  ...withoutEmail(withoutPasskey(E2E_ENV)),
  name: LIVE_ENV_NAME,
  apiUrl: LIVE_API_URL,
  vaultOrigin: LIVE_VAULT_ORIGIN,
  authOrigin: LIVE_AUTH_ORIGIN,
  rpc: LIVE_NEAR_RPC,
});

/**
 * The scope of the stack's live apps. A pk_test_ app on a scope a pk_live_ app uses is refused (`scope_conflict`,
 * D51), so live apps never use the test apps' scope (`e2e`). Scope ids are `[a-z0-9]{1,64}` (@hana-id/core isScopeId).
 */
export const LIVE_SCOPE_ID = 'e2elive';

/** The scope's shared Google client (any string: the OIDC stub accepts any client id the API hands out). */
export const GOOGLE_CLIENT_ID = 'e2e-shared.apps.googleusercontent.com';
/**
 * Hana Home's exit Google client (D484), on the mocked chain's exit list beside the email exit `("email", "hana-home")`
 * (H6, as on sandbox-dev). The Google stub lets it answer only to `{authOrigin}/home/callback` (D491).
 */
export const EXIT_CLIENT_ID = 'e2e-exit.apps.googleusercontent.com';

/**
 * The demo's app key. The demo bakes its key in at build time, as the hosted one does, so its e2e app has this fixed
 * key (POST /__e2e/apps with `publishableKey` creates it once and returns it after that). Public, like every pk.
 */
export const DEMO_PK = 'pk_test_DemoE2eDemoE2eDemoE2e';

/** The stamps site's app key, baked in at build time as the deployed site's is (POST /__e2e/apps creates it once). */
export const STAMPS_PK = 'pk_test_StampsE2eStampsE2eStamps';

/**
 * Where src/build.ts writes the bundles, and the servers read them: a folder per port base (`.build/base-<base>/`),
 * since the bundles inline this run's origins. Stacks on different bases in one checkout (`pnpm verify --full` runs
 * one per browser, D942) then never build over each other's bundles. The relayer key (src/relayer-key.ts) stays in
 * `.build/`, shared: each stack's chain is its own.
 */
export const BUILD_DIR = new URL(`../.build/base-${PORTS.partner}/`, import.meta.url);
/** The partner console's SPA build (src/build.ts, D899): the lanes serve it (src/server/lane-console.ts). */
export const CONSOLE_DIR = new URL('console/', BUILD_DIR);
