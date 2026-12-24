// Generates packages/web/src/envs.generated.ts, the per-env build constants of the Hana pages, from every
// envs/<env>.json that sets both vaultOrigin and authOrigin (docs/batch-b-spec.md, Packages):
//
//   pnpm --filter @hana-id/web gen:envs
//
// build, typecheck and test run it first; the output is gitignored, so it can't drift from the manifests. Every
// manifest is validated by @hana-id/env, and the run fails if an included env's pinned CKD key is unusable or any of
// its values is still an UNSET placeholder.
//
//   pnpm --filter @hana-id/web gen:envs --package
//
// is the published package's variant (`build:lib`, docs/operations.md "Releasing the SDK packages"): the same file, and
// it also fails unless at least one env is included and none is a loopback `local*` env, since a partner's install
// must carry exactly the deployed envs.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Manifest, type PinnedSponsorDelegates, emailIssuerUrl, evmMainnetPreviewPinProblems, evmPreviewDevEnvProblem, evmPreviewPageChains, evmPreviewPinProblems, evmSponsorDelegateProblems, evmSponsorPageChains, isDevEnv, isLocalEnv, loadEnv, repoRoot, solanaDevEnvProblem, suiDevEnvProblem } from '@hana-id/env';
import { PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD, PREVIEW_CHAINS, PREVIEW_MAINNET_DEMO_CHAINS, isEndpointUrl, isPreviewChain, isPreviewMainnetDemoChain } from '@hana-id/core/evm-preview';
import { SPONSOR_DELEGATES } from '@hana-id/core/evm-sponsor';
import { grpcWebTransport } from '@hana-id/core/sui-preview';
import { REVIEWED_NEAR_DEPLOYS } from '@hana-id/core';
import type { HanaEnv } from '../src/hana-env.ts';
import { ckdKeyProblem } from './ckd-key.ts';

export const GENERATED_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'envs.generated.ts');

/** The env's page constants, or null when the manifest doesn't set the Hana origins (no pages for it). */
export function hanaEnv(m: Manifest): HanaEnv | null {
  if (m.vaultOrigin === undefined || m.authOrigin === undefined) return null;
  return {
    name: m.name,
    network: m.network,
    apiUrl: m.apiUrl,
    vaultOrigin: m.vaultOrigin,
    authOrigin: m.authOrigin,
    signer: m.signer,
    relayer: m.relayer,
    rpc: m.rpc,
    ...(m.rpcFallback ? { rpcFallback: m.rpcFallback } : {}),
    ...(m.rpcFallbackSpares ? { rpcFallbackSpares: [...m.rpcFallbackSpares] } : {}),
    ckdNetworkKey: m.ckdNetworkKey,
    devEnv: isDevEnv(m.name),
    // Email login: the issuer's origin (its own URL, D230, or the API's) and the tokens' iss.
    ...(m.emailIssuer ? { emailIssuerUrl: new URL(emailIssuerUrl(m)).origin, emailIss: m.emailIssuer.iss } : {}),
    // Batch C11: the logo origin (the dashboard's `files` block), the only image origin the auth pages may show.
    ...(m.files ? { filesOrigin: m.files.origin } : {}),
    // EVM gas sponsorship (D834): per chain, the delegate the vault may authorize and the relayer batches name.
    ...(m.evm?.sponsor ? { evmSponsor: evmSponsorPageChains(m.evm.sponsor) } : {}),
    // The EVM transaction preview (D976 phase 2): per chain, the two providers the approval window asks. Absent: off.
    ...(m.evm?.preview ? { evmPreview: evmPreviewPageChains(m.evm.preview) } : {}),
    // The same preview on the staff mainnet demo's mainnets: per chain, the window's two providers. Absent: off.
    ...(m.evm?.mainnet?.preview ? { evmMainnetPreview: evmPreviewPageChains(m.evm.mainnet.preview) } : {}),
    // Passkey sign-in (passkey-spec.md piece 6, P5-a): the passkey domain, only with the manifest's switch. Absent: off.
    ...(m.passkey ? { passkey: { rpId: m.passkey.rpId } } : {}),
    // D1049: "Reject" first on red approval windows, only with the manifest's switch on. Absent or false: off.
    ...(m.approvalWindow?.rejectMainOnRed === true ? { rejectMainOnRed: true as const } : {}),
    // D1058: the shorter automatic-approvals window ("More details"), only with the manifest's switch on. Absent or false: off.
    ...(m.approvalWindow?.simplerConsent === true ? { simplerConsent: true as const } : {}),
    // D1056: the line for queued requests, only with the manifest's switch on. Absent or false: off.
    ...(m.approvalWindow?.queueLine === true ? { queueLine: true as const } : {}),
    // D1078: Journear's reviewed program calls in the approval window, only with the manifest's switch on. Absent or false: off.
    ...(m.approvalWindow?.reviewedPrograms === true ? { reviewedPrograms: true as const } : {}),
    // D1245: the approval window's layout while the wallet loads, only with the manifest's switch on. Absent or false: off.
    ...(m.approvalWindow?.earlyLayout === true ? { earlyLayout: true as const } : {}),
    // The coin and network logos and what came with them, only with the manifest's switch on. Absent or false: off.
    ...(m.approvalWindow?.logos === true ? { logos: true as const } : {}),
    // Journear's reviewed NEAR contracts (D885): only those core records as deployed and locked on this env.
    ...nearReviewedOf(m),
    // Solana phase 1 (D1095): the switch and its devnet providers. Absent: off (solanaProblems refuses it outside dev envs).
    ...(m.solana ? { solana: { network: m.solana.network, rpc: m.solana.rpc, ...(m.solana.rpcFallback !== undefined ? { rpcFallback: m.solana.rpcFallback } : {}) } } : {}),
    // Sui phase 1 (D1095): the switch and its testnet GraphQL providers. Absent: off (suiProblems refuses it outside dev envs).
    ...(m.sui ? { sui: { network: m.sui.network, graphql: m.sui.graphql, ...(m.sui.graphqlFallback !== undefined ? { graphqlFallback: m.sui.graphqlFallback } : {}) } } : {}),
    // Solana phase 2: the approval window's test run, on its two providers (never the vault's).
    ...(m.solana?.preview ? { solanaPreview: { rpc: m.solana.preview.rpc, rpcFallback: m.solana.preview.rpcFallback } } : {}),
    // Sui phase 2 (D1112): the approval window's test run, on its two gRPC providers (never the vault's).
    ...(m.sui?.preview ? { suiPreview: { grpc: m.sui.preview.grpc, grpcFallback: m.sui.preview.grpcFallback } } : {}),
    // M2b (D1164): the mainnet providers, two each, only with the sub-blocks. Absent: off. Nothing signs for mainnet yet.
    // D1173: Solana's second may be absent in the staff mainnet demo (the schema refuses that anywhere else).
    ...(m.solana?.mainnet ? { solanaMainnet: { rpc: m.solana.mainnet.rpc, ...(m.solana.mainnet.rpcFallback !== undefined ? { rpcFallback: m.solana.mainnet.rpcFallback } : {}) } } : {}),
    ...(m.sui?.mainnet ? { suiMainnet: { grpc: m.sui.mainnet.grpc, grpcFallback: m.sui.mainnet.grpcFallback } } : {}),
    ...(m.solana?.mainnet?.preview ? { solanaMainnetPreview: { rpc: m.solana.mainnet.preview.rpc, ...(m.solana.mainnet.preview.rpcFallback !== undefined ? { rpcFallback: m.solana.mainnet.preview.rpcFallback } : {}) } } : {}),
    ...(m.sui?.mainnet?.preview ? { suiMainnetPreview: { grpc: m.sui.mainnet.preview.grpc, grpcFallback: m.sui.mainnet.preview.grpcFallback } } : {}),
    ...(m.solana?.mainnet?.demoSends === true ? { solanaMainnetSends: true as const } : {}),
    ...(m.sui?.mainnet?.demoSends === true ? { suiMainnetSends: true as const } : {}),
  };
}

/**
 * `{ nearReviewed }` for the env's manifest (D885): each reviewed contract that core's REVIEWED_NEAR_DEPLOYS records
 * for this env by name, at the account its manifest names; `{}` when there is none. The build enforces the record:
 * the env must be on testnet, and each account's sha256 must be the one the record was checked against (a manifest
 * that names another account, a redeploy to a new one, throws until that account is reviewed). The record names no
 * account (CLAUDE.md); test/gen-envs.test.ts pins the names too.
 */
export function nearReviewedOf(m: Manifest): { nearReviewed?: NonNullable<HanaEnv['nearReviewed']> } {
  const record = Object.hasOwn(REVIEWED_NEAR_DEPLOYS, m.name) ? REVIEWED_NEAR_DEPLOYS[m.name] : undefined;
  if (!record) return {};
  if (m.network !== 'testnet') throw new Error(`envs/${m.name}.json has reviewed NEAR contracts (core's REVIEWED_NEAR_DEPLOYS) but its network is ${String(m.network)}: reviewed calls are testnet only (D885).`);
  const pinned = (field: 'demoStamps' | 'demoGuestbook', account: string | undefined, accountSha256: string | undefined): string | undefined => {
    if (account === undefined || accountSha256 === undefined) return undefined;
    if (createHash('sha256').update(account, 'utf8').digest('hex') !== accountSha256) {
      throw new Error(`envs/${m.name}.json near.${field} ${account} is not the account core's REVIEWED_NEAR_DEPLOYS was checked against: review the new account first (docs/operations.md "Reviewed NEAR calls: adding one", D885).`);
    }
    return account;
  };
  const stamps = pinned('demoStamps', m.near?.demoStamps, record.stamps?.accountSha256);
  const guestbook = pinned('demoGuestbook', m.near?.demoGuestbook, record.guestbook?.accountSha256);
  const accounts = { ...(stamps ? { stamps } : {}), ...(guestbook ? { guestbook } : {}) };
  return Object.keys(accounts).length > 0 ? { nearReviewed: accounts } : {};
}

/**
 * Why an env's `evm.sponsor` can't go into the pages, one message each (empty = fine, or no block): every chain's
 * delegate must be the pinned, reviewed one (D834), so without the table nothing with the block is built.
 */
export function sponsorProblems(m: Manifest, pinned: PinnedSponsorDelegates | undefined): string[] {
  if (!m.evm?.sponsor || hanaEnv(m) === null) return [];
  if (!pinned) return [`envs/${m.name}.json has evm.sponsor, but gen-envs was given no pinned delegate table to check it against (D834).`];
  return evmSponsorDelegateProblems(m.evm.sponsor, pinned, m.name).map((p) => `envs/${m.name}.json ${p}.`);
}

/**
 * Why an env's `evm.preview` can't go into the pages, one message each (empty = fine, or no block): the manifest's own
 * rules (packages/env) are checked again against the engine's (@hana-id/core/evm-preview): every chain one it runs on
 * and every endpoint a URL its transport accepts, so a block the window couldn't use never builds. And (D1076, the
 * switch-on for sandbox-dev) only in a `local*`/`sandbox*` env (evmPreviewDevEnvProblem), and only on chains whose
 * Permit2 code hash is pinned in `permit2Pins` (evmPreviewPinProblems; default core's PERMIT2_CODE_HASHES) and not
 * awaiting the Tech Lead's re-derive (`awaiting`, default core's PERMIT2_PINS_AWAITING_TECH_LEAD).
 */
export function previewProblems(m: Manifest, permit2Pins: Readonly<Record<number, string>> = PERMIT2_CODE_HASHES, awaiting: readonly number[] = PERMIT2_PINS_AWAITING_TECH_LEAD): string[] {
  if (!m.evm?.preview || hanaEnv(m) === null) return [];
  const devEnv = evmPreviewDevEnvProblem(m);
  // evmPreviewPinProblems repeats the dev-env refusal (defence in depth): each message once.
  const all = [
    ...(devEnv ? [`${devEnv}.`] : []),
    ...Object.entries(m.evm.preview.chains).flatMap(([id, c]) => [
      ...(isPreviewChain(Number(id)) ? [] : [`envs/${m.name}.json evm.preview.chains.${id}: the preview's engine doesn't run on chain ${id}.`]),
      ...(['rpc', 'rpcFallback'] as const).flatMap((f) => (isEndpointUrl(c[f]) ? [] : [`envs/${m.name}.json evm.preview.chains.${id}.${f} is not an endpoint the preview's engine accepts.`])),
    ]),
    ...evmPreviewPinProblems(m, permit2Pins, awaiting).map((p) => `${p}.`),
  ];
  return [...new Set(all)];
}

/**
 * Why an env's `evm.mainnet.preview` (the staff mainnet demo's preview) can't go into the pages, one message each (empty
 * = fine, or no block): the manifest's rules checked again against the engine's: every chain one of its mainnet-demo
 * table (PREVIEW_MAINNET_DEMO_CHAINS) and never a test network, every endpoint a URL its transport accepts; and the
 * block's Permit2 pins (evmMainnetPreviewPinProblems: a testnet dev env first, then each chain pinned in `permit2Pins`
 * and not in `awaiting`; defaults core's PERMIT2_CODE_HASHES and PERMIT2_PINS_AWAITING_TECH_LEAD).
 */
export function mainnetPreviewProblems(m: Manifest, permit2Pins: Readonly<Record<number, string>> = PERMIT2_CODE_HASHES, awaiting: readonly number[] = PERMIT2_PINS_AWAITING_TECH_LEAD): string[] {
  const p = m.evm?.mainnet?.preview;
  if (!p || hanaEnv(m) === null) return [];
  const all = [
    ...Object.entries(p.chains).flatMap(([id, c]) => [
      ...(isPreviewMainnetDemoChain(Number(id)) && !isPreviewChain(Number(id)) ? [] : [`envs/${m.name}.json evm.mainnet.preview.chains.${id}: chain ${id} is not in the preview's mainnet-demo table (PREVIEW_MAINNET_DEMO_CHAINS).`]),
      ...(['rpc', 'rpcFallback'] as const).flatMap((f) => (isEndpointUrl(c[f]) ? [] : [`envs/${m.name}.json evm.mainnet.preview.chains.${id}.${f} is not an endpoint the preview's engine accepts.`])),
    ]),
    ...evmMainnetPreviewPinProblems(m, permit2Pins, awaiting).map((p) => `${p}.`),
  ];
  return [...new Set(all)];
}

/**
 * Why an env's `solana.preview` or `solana.mainnet.preview` can't go into the pages, one message each (empty = fine, or
 * no block): each endpoint must be a URL the test run's transport accepts (the same transport as the EVM preview's),
 * so a block the window couldn't use never builds. The dev-env rule is solanaDevEnvProblem's (the whole `solana` block).
 */
export function solanaPreviewProblems(m: Manifest): string[] {
  if (!m.solana || hanaEnv(m) === null) return [];
  const pairs = [['solana.preview', m.solana.preview], ['solana.mainnet.preview', m.solana.mainnet?.preview]] as const;
  // `rpcFallback` absent: the staff mainnet demo's one provider (D1173), only `mainnet.preview`'s (the schema's rule).
  return pairs.flatMap(([at, p]) => (p ? (['rpc', 'rpcFallback'] as const).flatMap((f) => { const u: string | undefined = p[f]; return u === undefined || isEndpointUrl(u) ? [] : [`envs/${m.name}.json ${at}.${f} is not an endpoint the test run accepts.`]; }) : []));
}

/** Whether the gRPC-web transport (core sui-preview) takes `url`: an https origin (http on a loopback host), no path. */
const grpcWebAccepts = (url: string): boolean => {
  try {
    grpcWebTransport(url);
    return true;
  } catch {
    return false;
  }
};

/**
 * Why an env's `sui.preview` or `sui.mainnet.preview` can't go into the pages, one message each (empty = fine, or no
 * block): each endpoint must be an origin the test run's gRPC-web transport accepts (https, no path), so a block the
 * window couldn't use never builds. The dev-env rule is suiDevEnvProblem's (the whole `sui` block).
 */
export function suiPreviewProblems(m: Manifest): string[] {
  if (!m.sui || hanaEnv(m) === null) return [];
  const pairs = [['sui.preview', m.sui.preview], ['sui.mainnet.preview', m.sui.mainnet?.preview]] as const;
  return pairs.flatMap(([at, p]) => (p ? (['grpc', 'grpcFallback'] as const).flatMap((f) => (grpcWebAccepts(p[f]) ? [] : [`envs/${m.name}.json ${at}.${f} is not an endpoint the test run accepts.`])) : []));
}

/**
 * Why an env's mainnet vault pairs (`solana.mainnet`, `sui.mainnet`; M2b, D1164) can't go into the pages, one message
 * each (empty = fine, or no sub-block): the Solana pair must be URLs the vault's JSON-RPC transport accepts
 * (isEndpointUrl) with no path or query, as the schema says (an API key can't ride in either); the Sui pair origins
 * the gRPC-web transport accepts. So a pair the vault couldn't use, or one carrying a key, never builds.
 * The dev-env rule is the whole block's (solanaDevEnvProblem, suiDevEnvProblem).
 */
export function mainnetCheckProblems(m: Manifest): string[] {
  const bareOrigin = (url: string): boolean => {
    try {
      const u = new URL(url);
      return u.pathname === '/' && u.search === '' && !url.includes('?') && !url.includes('#');
    } catch {
      return false;
    }
  };
  if (hanaEnv(m) === null) return [];
  const sol = m.solana?.mainnet;
  const sui = m.sui?.mainnet;
  return [
    // `rpcFallback` absent: the staff mainnet demo's one provider (D1173; the schema's rule).
    ...(sol ? (['rpc', 'rpcFallback'] as const).flatMap((f) => { const u: string | undefined = sol[f]; return u === undefined || (isEndpointUrl(u) && bareOrigin(u)) ? [] : [`envs/${m.name}.json solana.mainnet.${f} is not an endpoint the vault accepts (https, no path or query).`]; }) : []),
    ...(sui ? (['grpc', 'grpcFallback'] as const).flatMap((f) => (grpcWebAccepts(sui[f]) ? [] : [`envs/${m.name}.json sui.mainnet.${f} is not an endpoint the vault accepts.`])) : []),
  ];
}

/**
 * Why the pages can't be built at all for the Permit2 pins, one message each (empty = fine): a chain the engine covers
 * (`previewChains`, default core's PREVIEW_CHAINS) whose pin the Tech Lead hasn't re-derived (`awaiting`, default core's
 * PERMIT2_PINS_AWAITING_TECH_LEAD), checked on every build whatever the manifests say; and a chain of the staff mainnet
 * demo's table (`mainnetDemoChains`, default core's PREVIEW_MAINNET_DEMO_CHAINS) still awaiting that any of `manifests`
 * names in `evm.mainnet.preview` (any manifest, with pages or not): that part is checked only against what the manifests
 * ask for.
 */
export function awaitingPinProblems(
  previewChains: readonly number[] = Object.keys(PREVIEW_CHAINS).map(Number),
  awaiting: readonly number[] = PERMIT2_PINS_AWAITING_TECH_LEAD,
  manifests: readonly Manifest[] = [],
  mainnetDemoChains: readonly number[] = Object.keys(PREVIEW_MAINNET_DEMO_CHAINS).map(Number),
): string[] {
  const named = new Set(manifests.flatMap((m) => Object.keys(m.evm?.mainnet?.preview?.chains ?? {}).map(Number)));
  return [
    ...previewChains.filter((id) => awaiting.includes(id)).map((id) => `chain ${id} is in the preview's PREVIEW_CHAINS, but its Permit2 pin awaits the Tech Lead's re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins").`),
    ...mainnetDemoChains.filter((id) => awaiting.includes(id) && named.has(id)).map((id) => `chain ${id} is in the preview's PREVIEW_MAINNET_DEMO_CHAINS and a manifest's evm.mainnet.preview names it, but its Permit2 pin awaits the Tech Lead's re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins").`),
  ];
}

/**
 * The env's values that are still placeholders (containing `UNSET`, envs/README.md), one message each. ckdNetworkKey is
 * left to ckdKeyProblem, which also checks that the key decodes.
 */
export function placeholderProblems(env: HanaEnv): string[] {
  return Object.entries(env)
    .filter(([field, value]) => field !== 'ckdNetworkKey' && typeof value === 'string' && value.includes('UNSET'))
    .map(([field]) => `envs/${env.name}.json ${field} is still an UNSET placeholder.`);
}

/**
 * Why these envs can't go into the published @hana-id/web, or null: a partner's install must carry at least one env,
 * and only deployed ones, so a loopback `local*` env (dev machines only) is refused rather than shipped.
 */
export function packageEnvsProblem(envs: readonly HanaEnv[]): string | null {
  if (envs.length === 0) return 'no envs/<env>.json sets both vaultOrigin and authOrigin, so the package would know no environment.';
  const local = envs.filter((e) => isLocalEnv(e.name)).map((e) => e.name);
  if (local.length > 0) return `${local.join(', ')} ${local.length === 1 ? 'is a' : 'are'} local (loopback) env${local.length === 1 ? '' : 's'}: move ${local.length === 1 ? 'it' : 'them'} out of envs/ before building the package.`;
  return null;
}

/** The included envs (both origins), sorted by name. */
function includedEnvs(manifests: readonly Manifest[]): HanaEnv[] {
  return manifests.map(hanaEnv).filter((e): e is HanaEnv => e !== null).sort((a, b) => (a.name < b.name ? -1 : 1));
}

/**
 * envs.generated.ts for these manifests, sorted by name. Throws if an included env's CKD key has a problem, a value
 * is still a placeholder, its `evm.sponsor` delegates aren't `sponsorDelegates`' (sponsorProblems) or its
 * `evm.preview` can't go in (previewProblems: the engine's rules, a dev env, a Permit2 pin in `permit2Pins` for every
 * chain it names, none in `permit2Awaiting`, default core's PERMIT2_PINS_AWAITING_TECH_LEAD); with `forPackage`, also
 * if packageEnvsProblem refuses the set.
 */
export function envsModule(
  manifests: readonly Manifest[],
  opts: { forPackage?: boolean; sponsorDelegates?: PinnedSponsorDelegates; permit2Pins?: Readonly<Record<number, string>>; permit2Awaiting?: readonly number[] } = {},
): string {
  const envs = includedEnvs(manifests);
  const problems = [
    ...awaitingPinProblems(undefined, opts.permit2Awaiting, manifests),
    ...envs.flatMap((e) => [ckdKeyProblem(e), ...placeholderProblems(e)]),
    ...manifests.flatMap((m) => [...sponsorProblems(m, opts.sponsorDelegates), ...previewProblems(m, opts.permit2Pins, opts.permit2Awaiting), ...mainnetPreviewProblems(m, opts.permit2Pins, opts.permit2Awaiting), ...solanaPreviewProblems(m), ...suiPreviewProblems(m), ...mainnetCheckProblems(m), ...(hanaEnv(m) === null ? [] : [solanaDevEnvProblem(m), suiDevEnvProblem(m)])]),
  ].filter((p): p is string => p !== null);
  if (problems.length > 0) throw new Error(`Can't build the Hana pages:\n${problems.join('\n')}`);
  const packageProblem = opts.forPackage ? packageEnvsProblem(envs) : null;
  if (packageProblem) throw new Error(`Can't build the @hana-id/web package: ${packageProblem}`);
  // JSON.stringify of validated strings and booleans is a valid TypeScript literal.
  const entries = envs.map((e) => `  ${JSON.stringify(e.name)}: Object.freeze(${JSON.stringify(e)}),`).join('\n');
  return [
    '// Generated by packages/web/scripts/gen-envs.ts from envs/*.json: edit the manifests, not this file.',
    "import type { HanaEnv } from './hana-env.ts';",
    '',
    '/** Every env whose manifest sets vaultOrigin and authOrigin, by name. */',
    `export const HANA_ENVS: Readonly<Record<string, HanaEnv>> = Object.freeze({${entries ? `\n${entries}\n` : ''}});`,
    '',
  ].join('\n');
}

/** Every manifest in `envsDir` (validated, names matching their files). */
export function loadManifests(envsDir: string = join(repoRoot, 'envs')): Manifest[] {
  return readdirSync(envsDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => loadEnv(f.slice(0, -'.json'.length)));
}

/**
 * Writes the generated module; `out` overrides the path (tests), `forPackage` applies the published build's checks,
 * `sponsorDelegates` is the pinned delegate table `evm.sponsor` blocks are checked against (default core's
 * SPONSOR_DELEGATES). Returns the included env names.
 */
export function main(opts: { manifests?: readonly Manifest[]; out?: string; forPackage?: boolean; sponsorDelegates?: PinnedSponsorDelegates } = {}): string[] {
  const manifests = opts.manifests ?? loadManifests();
  const out = opts.out ?? GENERATED_PATH;
  writeAtomically(out, envsModule(manifests, { forPackage: opts.forPackage ?? false, sponsorDelegates: opts.sponsorDelegates ?? SPONSOR_DELEGATES }));
  return includedEnvs(manifests).map((e) => e.name);
}

/**
 * Writes `text` to `path` unless it is there already, through a temp file renamed over it: `pnpm -r typecheck` and
 * `test` run this from several packages at once while others' tsc and vitest read the file, which must never see it
 * empty or half-written (a plain write truncates first).
 */
export function writeAtomically(path: string, text: string): void {
  try {
    if (readFileSync(path, 'utf8') === text) return;
  } catch {
    // not there yet
  }
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const names = main({ forPackage: process.argv.includes('--package') });
  console.log(`wrote ${GENERATED_PATH} (${names.length ? names.join(', ') : 'no env sets vaultOrigin and authOrigin'})`);
}
