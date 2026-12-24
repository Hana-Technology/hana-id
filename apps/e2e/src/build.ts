// Builds everything the suite serves into apps/e2e/.build/base-<port base> (gitignored; src/stack.ts BUILD_DIR):
//
//   pages/local-e2e/vault, pages/local-e2e/auth   the vault bundle and the auth pages, built for the e2e env by
//                                                 @hana-id/web's own per-env build scripts (the deployed pipeline)
//   pages/local-e2e-live/…                        the same for live mode's env (LIVE_ENV, src/stack.ts)
//   pages/local-e2e-preview/auth                  the auth pages of PREVIEW_ENV (the EVM preview switched on)
//   pages/local-e2e-preview-sonic/auth            the auth pages of PREVIEW_SONIC_ENV (Sonic's one switch on too)
//   pages/local-e2e-passkey/auth                  the auth pages of PASSKEY_ENV (passkeys switched on, piece 6-2)
//   pages/local-e2e-reject-first/auth             the auth pages of REJECT_FIRST_ENV ("Reject" first on red windows, D1049)
//   pages/local-e2e-simpler-consent/auth          the auth pages of SIMPLER_CONSENT_ENV (the shorter automatic-approvals
//                                                 window, D1058), and pages/local-e2e-simpler-consent-reject-first/auth
//                                                 with "Reject" first on too
//   pages/local-e2e-second-request/auth           the auth pages of SECOND_REQUEST_ENV (the fallback Google flow,
//                                                 second_request, D254), built from web-second-request/ below
//   web-second-request/                           a copy of @hana-id/web's src and scripts with GOOGLE_EMAIL_FLOW set to
//                                                 'second_request' (its node_modules a link to the package's own)
//   pages/local-e2e-signin-first/auth             the auth pages of SIGNIN_FIRST_ENV (sign-in first, email permission
//                                                 second, D1057), built from web-signin-first/ below
//   web-signin-first/                             the same kind of copy with SIGNIN_FIRST_FOR_RETURNING on
//   pages/local-e2e-queue-line/auth               the auth pages of QUEUE_LINE_ENV (reject-first and the queue line, D1056)
//   pages/local-e2e-reviewed-programs/auth        the auth pages of REVIEWED_PROGRAMS_ENV (reject-first and the reviewed
//                                                 program calls, D1078), built from web-reviewed-programs/ below
//   pages/local-e2e-solsui/vault, …/auth          the vault and the auth pages of SOLSUI_ENV (Solana and Sui mainnet
//                                                 sends in the staff demo switched on, this test env only)
//   pages/local-e2e-early-layout/vault, …/auth    the vault and the auth pages of EARLY_LAYOUT_ENV (the approval window's
//                                                 layout while the wallet loads, D1245)
//   pages/local-e2e-logos/auth, …-logos-all/auth  the auth pages of LOGOS_ENV and LOGOS_ALL_ENV (the coin and network
//                                                 logos, D1244)
//   web-reviewed-programs/                        the same kind of copy with the window's list test-signed
//   partner/app.js, partner/index.html            the partner test app (partner/app.ts): createHana from @hana-id/web,
//                                                 with the two e2e envs as its only known environments
//   demo/                                         the hosted demo (apps/demo): its page and src/main.ts, configured
//                                                 for the e2e env (DEMO_PK, the mocked EVM chain, its sponsorship)
//   console/                                      the partner console's SPA (apps/console/web), built by its own Vite
//                                                 config into this folder (D899: the lanes serve it)
//   stamps/                                       the stamps site (apps/stamps): its page and src/main.ts, configured
//                                                 for the e2e env (STAMPS_PK, the mocked stamps contract)
//
//   pnpm --filter @hana-id/e2e build
//
// src/server/main.ts (Playwright's webServer) runs it before serving, unless --no-build.
import './port-env.ts'; // first: this checkout's port base, before stack.ts reads it (`pnpm build` alone)
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { type Plugin, build } from 'esbuild';
import type { HanaEnv } from '@hana-id/web';
import { buildAuthPages } from '../../../packages/web/scripts/build-auth-pages.ts';
import { buildVault } from '../../../packages/web/scripts/build-vault.ts';
import { DEFAULT_STELLAR, type DemoConfig, demoEvmSponsor, validateDemoConfig } from '../../demo/src/config.ts';
import { type StampsConfig, validateStampsConfig } from '../../stamps/src/config.ts';
import { e2eRelayer } from './relayer-key.ts';
import { BUILD_DIR, CONSOLE_DIR, DEMO_PK, EARLY_LAYOUT_ENV, E2E_ENV as E2E_ENV_BASE, E2E_GUESTBOOK, E2E_STAMPS, ENV_NAME, EVM_CHAIN_ID, EVM_RPC, LIVE_ENV as LIVE_ENV_BASE, LOGOS_ALL_ENV, LOGOS_ENV, PASSKEY_ENV, PREVIEW_ENV, PREVIEW_SONIC_ENV, QUEUE_LINE_ENV, REJECT_FIRST_ENV, REVIEWED_PROGRAMS_ENV, withSignedReviewedCalls, SECOND_REQUEST_ENV, SIGNIN_FIRST_ENV, STAMPS_PK, withSecondRequest, withSigninFirst, VAULT_ORIGIN, e2eEvmSponsor, e2eEvmSponsorVar, portBase, SIMPLER_CONSENT_ENV, SIMPLER_CONSENT_REJECT_FIRST_ENV, SOLSUI_ENV } from './stack.ts';

/** An env with gas sponsorship on the mocked chain, its relayer the stack's own (src/relayer-key.ts, D834). */
const sponsored = (e: HanaEnv): HanaEnv => Object.freeze({ ...e, evmSponsor: e2eEvmSponsor(e2eRelayer().address) });
const E2E_ENV = sponsored(E2E_ENV_BASE);
const LIVE_ENV = sponsored(LIVE_ENV_BASE);

const e2eRoot = fileURLToPath(new URL('../', import.meta.url));
export const PAGES_DIR = fileURLToPath(new URL('pages/', BUILD_DIR));
export const PARTNER_DIR = fileURLToPath(new URL('partner/', BUILD_DIR));
export const DEMO_DIR = fileURLToPath(new URL('demo/', BUILD_DIR));
const demoRoot = fileURLToPath(new URL('../../demo/', import.meta.url));
export const STAMPS_DIR = fileURLToPath(new URL('stamps/', BUILD_DIR));
const CONSOLE_OUT = fileURLToPath(CONSOLE_DIR);
const consoleRoot = fileURLToPath(new URL('../../console/', import.meta.url));

/** The partner console's SPA (D899), by its own Vite config (as `pnpm --filter @hana-id/console build`), into stack.ts CONSOLE_DIR. */
function buildConsole(): void {
  const vite = fileURLToPath(new URL('node_modules/vite/bin/vite.js', `file://${consoleRoot}`));
  execFileSync(process.execPath, [vite, 'build', '--outDir', CONSOLE_OUT, '--emptyOutDir', '--logLevel', 'warn'], { cwd: consoleRoot, stdio: ['ignore', 'ignore', 'inherit'] });
}
const stampsRoot = fileURLToPath(new URL('../../stamps/', import.meta.url));

/**
 * The demo's configuration on the stack: the e2e env, its app key and the mocked EVM chain (no explorer), and the
 * chains of the env's sponsorship block, taken as a deploy takes them from a manifest's `evm.sponsor` (the stack's env
 * is no manifest: its block is the API's EVM_SPONSOR, the mocked chain), so the gas-free check-in card can appear (D867).
 */
const E2E_SPONSOR_BLOCK = JSON.parse(e2eEvmSponsorVar(e2eRelayer().address)) as { chains: Record<string, unknown> };
export const DEMO_CONFIG: DemoConfig = validateDemoConfig({
  environment: ENV_NAME,
  publishableKey: DEMO_PK,
  vaultOrigin: VAULT_ORIGIN,
  evm: { id: EVM_CHAIN_ID, name: 'Local test chain', rpcUrl: EVM_RPC, explorer: null },
  stellar: DEFAULT_STELLAR,
  apiUrl: E2E_ENV.apiUrl,
  near: { rpcUrl: E2E_ENV.rpc, rpcFallbackUrl: E2E_ENV.rpcFallback ?? null, guestbook: E2E_GUESTBOOK, explorer: null },
  evmSponsor: demoEvmSponsor({ evm: { sponsor: E2E_SPONSOR_BLOCK } })!,
  // The env's pages have passkeys (E2E_ENV.passkey), as a deploy takes it from a manifest's `passkey` block: the
  // demo's passkey button shows (passkey piece 6-3).
  ...(E2E_ENV.passkey ? { passkey: true as const } : {}),
});

/** The stamps site's configuration on the stack: the e2e env, its app key, the mocked stamps contract (no explorer or faucet). */
export const STAMPS_CONFIG: StampsConfig = validateStampsConfig({
  environment: ENV_NAME,
  publishableKey: STAMPS_PK,
  vaultOrigin: VAULT_ORIGIN,
  apiUrl: E2E_ENV.apiUrl,
  near: { rpcUrl: E2E_ENV.rpc, rpcFallbackUrl: E2E_ENV.rpcFallback ?? null, stamps: E2E_STAMPS, collectTgas: 10, explorer: null, faucet: null },
});

/**
 * createHana resolves `environment` through @hana-id/web's generated envs.generated.ts. The partner and demo bundles
 * get a module with the given e2e envs alone instead, so they go through createHana exactly as a partner does: the
 * partner test app knows E2E_ENV and live mode's LIVE_ENV, the demo E2E_ENV only.
 */
const e2eEnvs = (envs: readonly HanaEnv[]): Plugin => ({
  name: 'hana-e2e-envs',
  setup(b) {
    b.onResolve({ filter: /\/envs\.generated(\.ts)?$/ }, () => ({ path: 'envs.generated', namespace: 'hana-e2e' }));
    b.onLoad({ filter: /.*/, namespace: 'hana-e2e' }, () => ({
      contents: `export const HANA_ENVS = Object.freeze({ ${envs.map((e) => `${JSON.stringify(e.name)}: Object.freeze(${JSON.stringify(e)})`).join(', ')} });`,
      loader: 'js',
    }));
  },
});

export async function buildPartner(): Promise<void> {
  rmSync(PARTNER_DIR, { recursive: true, force: true });
  mkdirSync(PARTNER_DIR, { recursive: true });
  await build({
    absWorkingDir: e2eRoot,
    entryPoints: ['partner/app.ts'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    sourcemap: false,
    outfile: `${PARTNER_DIR}app.js`,
    // Stellar Wallets Kit 1.9's dependencies expect Node's `global`. src/stack.ts reads the port base from the
    // environment: the bundle gets this run's value inlined.
    define: { global: 'globalThis', 'process.env.HANA_E2E_PORT_BASE': JSON.stringify(String(portBase())) },
    plugins: [e2eEnvs([E2E_ENV, LIVE_ENV])],
    logLevel: 'warning',
  });
  copyFileSync(`${e2eRoot}partner/index.html`, `${PARTNER_DIR}index.html`);
}

/** Vite's entry tag in apps/demo/index.html, which the e2e build swaps for its esbuild output. */
const DEMO_ENTRY = '<script type="module" src="/src/main.ts"></script>';

/**
 * The demo, bundled by esbuild like the partner app (Vite builds the deployed one from the same index.html and
 * src/main.ts), with the e2e env as createHana's only environment and DEMO_CONFIG baked in.
 */
export async function buildDemo(): Promise<void> {
  rmSync(DEMO_DIR, { recursive: true, force: true });
  mkdirSync(DEMO_DIR, { recursive: true });
  await build({
    absWorkingDir: demoRoot,
    entryPoints: ['src/main.ts'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    sourcemap: false,
    // src/main.ts imports its stylesheet: esbuild writes it next to app.js as app.css, and the brand's fonts it names
    // as files beside them (D426; Vite does the same for the deployed page, under assets/).
    outfile: `${DEMO_DIR}app.js`,
    loader: { '.woff2': 'file' },
    assetNames: 'assets/[name]-[hash]',
    define: { __HANA_DEMO_CONFIG__: JSON.stringify(DEMO_CONFIG) },
    plugins: [e2eEnvs([E2E_ENV])],
    logLevel: 'warning',
  });
  const html = readFileSync(`${demoRoot}index.html`, 'utf8');
  if (html.split(DEMO_ENTRY).length !== 2) throw new Error(`apps/demo/index.html must contain ${DEMO_ENTRY} exactly once`);
  writeFileSync(`${DEMO_DIR}index.html`, html.replace(DEMO_ENTRY, '<script type="module" src="/app.js"></script>\n    <link rel="stylesheet" href="/app.css" />'));
  copyFileSync(`${demoRoot}public/favicon.svg`, `${DEMO_DIR}favicon.svg`);
}

/** Vite's entry tag in apps/stamps/index.html, swapped for the esbuild output as the demo's is. */
const STAMPS_ENTRY = '<script type="module" src="/src/main.ts"></script>';

/** The stamps site, bundled by esbuild like the demo, with the e2e env as createHana's only environment. */
export async function buildStamps(): Promise<void> {
  rmSync(STAMPS_DIR, { recursive: true, force: true });
  mkdirSync(STAMPS_DIR, { recursive: true });
  await build({
    absWorkingDir: stampsRoot,
    entryPoints: ['src/main.ts'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    sourcemap: false,
    outfile: `${STAMPS_DIR}app.js`,
    loader: { '.woff2': 'file' },
    assetNames: 'assets/[name]-[hash]',
    define: { __HANA_STAMPS_CONFIG__: JSON.stringify(STAMPS_CONFIG) },
    plugins: [e2eEnvs([E2E_ENV])],
    logLevel: 'warning',
  });
  const html = readFileSync(`${stampsRoot}index.html`, 'utf8');
  if (html.split(STAMPS_ENTRY).length !== 2) throw new Error(`apps/stamps/index.html must contain ${STAMPS_ENTRY} exactly once`);
  writeFileSync(`${STAMPS_DIR}index.html`, html.replace(STAMPS_ENTRY, '<script type="module" src="/app.js"></script>\n    <link rel="stylesheet" href="/app.css" />'));
  copyFileSync(`${stampsRoot}public/favicon.svg`, `${STAMPS_DIR}favicon.svg`);
}

const webRoot = fileURLToPath(new URL('../../../packages/web/', import.meta.url));
/** Where the copy of @hana-id/web with the fallback flow compiled in is made (inside this port base's build folder). */
export const SECOND_REQUEST_WEB_DIR = fileURLToPath(new URL('web-second-request/', BUILD_DIR));
/**
 * SECOND_REQUEST_ENV's auth pages (src/stack.ts): @hana-id/web's own build script (build-auth-pages.ts), run from a
 * copy of the package's src and scripts in which only GOOGLE_EMAIL_FLOW differs, so the pages are built exactly as a
 * deploy builds them (integrity values, `_headers`, the build id) with the fallback flow compiled in. The flow is a
 * code constant with no build switch (auth/google.ts): a copy keeps the deployed build script and source unchanged.
 * The copy's node_modules is a link to the package's own, so it resolves the same dependencies.
 */
export async function buildSecondRequestPages(): Promise<void> {
  await buildCopiedPages(SECOND_REQUEST_WEB_DIR, 'src/auth/google.ts', withSecondRequest, SECOND_REQUEST_ENV);
}

/** Where the copy of @hana-id/web with sign-in first switched on is made (D1057). */
export const SIGNIN_FIRST_WEB_DIR = fileURLToPath(new URL('web-signin-first/', BUILD_DIR));
/**
 * SIGNIN_FIRST_ENV's auth pages (src/stack.ts), built the same way from a copy in which only
 * SIGNIN_FIRST_FOR_RETURNING differs (auth/signin-first.ts, D1057: a code constant with no build switch).
 */
export async function buildSigninFirstPages(): Promise<void> {
  await buildCopiedPages(SIGNIN_FIRST_WEB_DIR, 'src/auth/signin-first.ts', withSigninFirst, SIGNIN_FIRST_ENV);
}

/** Where the copy of @hana-id/web with the window's reviewed list test-signed is made (D1078). */
export const REVIEWED_PROGRAMS_WEB_DIR = fileURLToPath(new URL('web-reviewed-programs/', BUILD_DIR));
/**
 * REVIEWED_PROGRAMS_ENV's auth pages (src/stack.ts), built the same way from a copy in which only the window's list
 * differs (auth/reviewed-list.ts: core's entries test-signed, `withSignedReviewedCalls`), so the card runs while every
 * real entry is unsigned.
 */
export async function buildReviewedProgramsPages(): Promise<void> {
  await buildCopiedPages(REVIEWED_PROGRAMS_WEB_DIR, 'src/auth/reviewed-list.ts', withSignedReviewedCalls, REVIEWED_PROGRAMS_ENV);
}

/** A copy of @hana-id/web's src and scripts in `root` with `file` changed by `change`, then its own auth-page build for `env`. */
async function buildCopiedPages(root: string, file: string, change: (source: string) => string, env: HanaEnv): Promise<void> {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  for (const part of ['src', 'scripts']) cpSync(`${webRoot}${part}`, `${root}${part}`, { recursive: true });
  for (const f of ['package.json', 'tsconfig.json']) copyFileSync(`${webRoot}${f}`, `${root}${f}`);
  symlinkSync(`${webRoot}node_modules`, `${root}node_modules`, 'dir');
  writeFileSync(`${root}${file}`, change(readFileSync(`${root}${file}`, 'utf8')));
  const script = pathToFileURL(`${root}scripts/build-auth-pages.ts`).href;
  const copy = (await import(script)) as { buildAuthPages: typeof buildAuthPages };
  await copy.buildAuthPages(env, PAGES_DIR);
}

export async function buildAll(): Promise<void> {
  for (const env of [E2E_ENV, LIVE_ENV]) {
    await buildVault(env, PAGES_DIR);
    await buildAuthPages(env, PAGES_DIR);
  }
  // The EVM preview switched on (D976 phase 2): its auth pages only; its vault is E2E_ENV's.
  await buildAuthPages(PREVIEW_ENV, PAGES_DIR);
  await buildAuthPages(PREVIEW_SONIC_ENV, PAGES_DIR);
  // Passkeys switched on (piece 6-2): its auth pages only; the spec plays its vault.
  await buildAuthPages(PASSKEY_ENV, PAGES_DIR);
  // "Reject" first on red windows (D1049): its auth pages only, served behind E2E_ENV's auth origin.
  await buildAuthPages(REJECT_FIRST_ENV, PAGES_DIR);
  // The fallback Google flow (D254): its auth pages only, served behind E2E_ENV's auth origin; its vault is E2E_ENV's.
  await buildSecondRequestPages();
  // Sign-in first, email permission second (D1057): its auth pages only, served behind E2E_ENV's auth origin.
  await buildSigninFirstPages();
  // The line for queued requests (D1056), with reject-first on: its auth pages only, behind E2E_ENV's auth origin.
  await buildAuthPages(QUEUE_LINE_ENV, PAGES_DIR);
  // Journear's reviewed program calls (D1078), test-signed, with reject-first on: its auth pages only, as above.
  await buildReviewedProgramsPages();
  // The shorter automatic-approvals window (D1058), alone and with "Reject" first: their auth pages only.
  await buildAuthPages(SIMPLER_CONSENT_ENV, PAGES_DIR);
  await buildAuthPages(SIMPLER_CONSENT_REJECT_FIRST_ENV, PAGES_DIR);
  // Solana and Sui mainnet sends in the staff demo, switched on (this test env only): its vault and its auth pages.
  await buildVault(SOLSUI_ENV, PAGES_DIR);
  await buildAuthPages(SOLSUI_ENV, PAGES_DIR);
  // The approval window's layout while the wallet loads (D1245): its vault and its auth pages, the switch being in both.
  await buildVault(EARLY_LAYOUT_ENV, PAGES_DIR);
  await buildAuthPages(EARLY_LAYOUT_ENV, PAGES_DIR);
  // The coin and network logos (D1244), alone and with the other switches: their auth pages only, sponsored as E2E_ENV's are.
  await buildAuthPages(sponsored(LOGOS_ENV), PAGES_DIR);
  await buildAuthPages(sponsored(LOGOS_ALL_ENV), PAGES_DIR);
  await buildPartner();
  await buildDemo();
  await buildStamps();
  buildConsole();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await buildAll();
  console.log(`built ${fileURLToPath(BUILD_DIR)}`);
}
