// The manifest's `evm.preview` block (D976 phase 2; envs/README.md "evm.preview"): the approval window's EVM
// transaction preview, which tries an EVM transaction out on two public test-network providers before the user
// approves it (`eth_simulateV1`, nothing is sent). Optional: absent, the switch is OFF: the window shows no preview,
// fetches nothing for it, and its CSP names no provider. Testnet `local*`/`sandbox*` envs only (D1076: on in
// sandbox-dev's manifest since 2026-12-15, any other env needs a decision of its own), on the chains the engine covers,
// each with its Permit2 code hash pinned (evmPreviewPinProblems, checked by the page build, `gen api` and deploy:env).
//
// The block names, per chain, the two providers the window calls from the user's browser. They must be run by two
// different companies (decision 3 of D976: their answers must agree), so outside `local*` envs their registrable
// domains must differ. The URLs follow the rules of `evm.sponsor`'s (no keys: public endpoints only).
import { chainIdKey, evmSponsorSchema, forbiddenKeyPath, sponsorRpcUrlProblem } from './evm-sponsor.ts';
import { isDevEnv, isLocalEnv, siteOf } from './origins.ts';
import { urlString, z } from './zod.ts';

/**
 * The chains the preview may name, by chain ID: exactly @hana-id/core's `PREVIEW_CHAINS` (Sepolia and Base Sepolia).
 * This package doesn't depend on core; packages/web's gen-envs checks the two lists agree before it builds a page.
 */
export const PREVIEW_TEST_EVM_CHAIN_IDS: readonly number[] = Object.freeze([11155111, 84532]);

/**
 * The staff mainnet demo's chains the window's preview may name (`evm.mainnet.preview`), by chain ID: exactly
 * @hana-id/core's `PREVIEW_MAINNET_DEMO_CHAINS` (Base mainnet and Sonic mainnet). Mainnets, never in
 * PREVIEW_TEST_EVM_CHAIN_IDS. packages/web's gen-envs checks the two lists agree.
 *
 * Sonic (146) here is Sonic's one switch in the demo: a build whose block names 146 lets the vault sign on Sonic under
 * the demo (with SDK 0.10.0 or later), the window preview it, and the API take its events. Every build, `gen api` and
 * deploy refuse such a block while 146's Permit2 pin awaits the Tech Lead (PERMIT2_PINS_AWAITING_TECH_LEAD; re-derived
 * on 2026-12-22, so no longer). No manifest names it: only adding the block switches Sonic on.
 */
export const PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS: readonly number[] = Object.freeze([8453, 146]);

/** One chain's two providers. */
export const evmPreviewChainSchema = z
  .object({
    /** A public JSON-RPC endpoint that answers `eth_simulateV1` (https, no key: the URL is in the page). */
    rpc: urlString(),
    /** A second one, run by another company: both must give the same answer before the window shows an estimate. */
    rpcFallback: urlString(),
  })
  .strict();

const evmPreviewShape = z
  .object({
    /** Per chain, by decimal chain ID. */
    chains: z.record(chainIdKey, evmPreviewChainSchema),
  })
  .strict();

/**
 * The block. `__proto__`, `constructor` and `prototype` keys are refused anywhere in it before the shape is parsed, as
 * in `evm.sponsor` (zod's records would drop a `__proto__` key without a word).
 */
export const evmPreviewSchema = z.preprocess((v, ctx) => {
  const path = forbiddenKeyPath(v);
  if (path) ctx.addIssue({ code: 'custom', path, message: `evm.preview has a forbidden key ${String(path[path.length - 1])} at ${path.join('.')}` });
  return v;
}, evmPreviewShape);

/**
 * `evm.mainnet`: the staff mainnet demo's mainnet settings. Today only `preview`, the window's preview on the demo's
 * mainnets (evmMainnetPreviewProblems): the twin of `solana.mainnet.preview`, in the same shape as `evm.preview`.
 * Absent (every manifest today): the window previews no mainnet request, fetches nothing for one, and its CSP names no
 * mainnet provider.
 */
const evmMainnetShape = z.object({ preview: evmPreviewSchema.optional() }).strict();
export const evmMainnetSchema = z.preprocess((v, ctx) => {
  const path = forbiddenKeyPath(v);
  if (path) ctx.addIssue({ code: 'custom', path, message: `evm.mainnet has a forbidden key ${String(path[path.length - 1])} at ${path.join('.')}` });
  return v;
}, evmMainnetShape);

/**
 * EVM wallet settings: gas sponsorship (D834, evm-sponsor.ts), the transaction preview on test networks (D976) and on
 * the staff mainnet demo's mainnets (`mainnet.preview`). Each optional.
 */
export const evmSchema = z.object({ sponsor: evmSponsorSchema.optional(), preview: evmPreviewSchema.optional(), mainnet: evmMainnetSchema.optional() }).strict();

export type EvmPreview = z.output<typeof evmPreviewShape>;
export type EvmMainnet = z.output<typeof evmMainnetShape>;

export interface EvmPreviewProblem {
  path: (string | number)[];
  message: string;
}

const safeSite = (url: string): string | null => {
  try {
    return siteOf(new URL(url).origin);
  } catch {
    return null;
  }
};

const safeOrigin = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/**
 * The rules of `evm.preview` beyond its shape, as a list (empty = fine): testnet only, and there a dev env (`local*`,
 * `sandbox*`) only (D1076, as `approvalWindow`'s switches: on in sandbox-dev's manifest since 2026-12-15, any other env
 * needs a decision of its own); 1 to 2 chains, each one the
 * engine covers; each endpoint usable (sponsorRpcUrlProblem: https, a DNS name, no credentials, path, query or
 * fragment; a loopback host only in `local*` envs); the two endpoints of a chain different origins, and outside
 * `local*` envs different registrable domains (two companies).
 */
export function evmPreviewProblems(m: { name: string; network: string; evm?: { preview?: EvmPreview | undefined } | undefined }): EvmPreviewProblem[] {
  const p = m.evm?.preview;
  if (!p) return [];
  const out: EvmPreviewProblem[] = [];
  const at = (path: (string | number)[], message: string) => out.push({ path: ['evm', 'preview', ...path], message });
  if (m.network !== 'testnet') at([], `evm.preview is testnet only (network ${m.network})`);
  else if (!isDevEnv(m.name)) at([], `evm.preview is for a testnet dev env (local*, sandbox*) only (D1076): switching the EVM transaction preview on for ${m.name} needs its own decision first`);
  const ids = Object.keys(p.chains);
  if (ids.length < 1 || ids.length > PREVIEW_TEST_EVM_CHAIN_IDS.length) at(['chains'], `evm.preview.chains has 1 to ${PREVIEW_TEST_EVM_CHAIN_IDS.length} chains`);
  const local = isLocalEnv(m.name);
  for (const [id, c] of Object.entries(p.chains)) {
    const f = (field: string, message: string) => at(['chains', id, field], `evm.preview.chains.${id}.${field} ${message}`);
    if (!PREVIEW_TEST_EVM_CHAIN_IDS.includes(Number(id))) at(['chains', id], `evm.preview.chains: ${id} is not a chain the preview covers (${PREVIEW_TEST_EVM_CHAIN_IDS.join(', ')})`);
    const rpcProblem = sponsorRpcUrlProblem(c.rpc, local);
    if (rpcProblem) f('rpc', rpcProblem);
    const fbProblem = sponsorRpcUrlProblem(c.rpcFallback, local);
    if (fbProblem) f('rpcFallback', fbProblem);
    if (rpcProblem || fbProblem) continue;
    if (safeOrigin(c.rpc) === safeOrigin(c.rpcFallback)) f('rpcFallback', 'must be another endpoint (origin) than rpc: the window asks both and compares their answers');
    else if (!local && safeSite(c.rpc) === safeSite(c.rpcFallback)) f('rpcFallback', `must be another provider (registrable domain) than rpc outside local* envs (both are ${safeSite(c.rpc)}): two companies must agree (D976)`);
  }
  return out;
}

/**
 * D1076 (decision D3: "switch on for sandbox-dev after phase 4"): the preview is for dev envs only (`local*`,
 * `sandbox*`; on in sandbox-dev's manifest since 2026-12-15) until a decision of its own for any other env: a testnet
 * env of another name (staging, a production-like testnet env) needs that decision first. The schema refuses it
 * (evmPreviewProblems); this is the same rule again for the two generators that write the switch (packages/web
 * gen-envs, the pages' constants; apps/api pages-wrangler, `/approve`'s `EVM_PREVIEW_ORIGINS`) and deploy:env's
 * pre-flight, which may be handed a manifest that didn't come through the schema (a test's renamed copy).
 */
export function evmPreviewDevEnvProblem(m: { name: string; evm?: { preview?: EvmPreview | undefined } | undefined }): string | null {
  if (!m.evm?.preview || isDevEnv(m.name)) return null;
  return `envs/${m.name}.json: evm.preview is for local*/sandbox* envs only (D1076): switching the EVM transaction preview on for ${m.name} needs its own decision first`;
}

/** A pinned code hash's shape: keccak-256, lowercase hex. */
const PIN_RE = /^0x[0-9a-f]{64}$/u;

/**
 * Why an env's `evm.preview` can't be built or deployed for want of a Permit2 pin, one message per chain (empty = fine,
 * or no block): every chain the block names needs its Permit2 code hash in `pinned` (@hana-id/core's
 * `PERMIT2_CODE_HASHES`, passed in by the caller: this package doesn't depend on core), a keccak-256 in lowercase hex.
 * The preview trusts the logs and reads of Permit2's address as Permit2's own (D976 phase 3), and the pin is what the
 * provider probe checks the providers' code there against: without it the probe can't pass on that chain, so the
 * switch is refused rather than shipped unchecked (D1076's switch-on for sandbox-dev; docs/operations.md
 * "Permit2 code hash pins"). Defence in depth (review of PR 423): a block on any network but testnet, or in an env not
 * named `local*`/`sandbox*`, is refused here too, first, whatever the pins say, so a caller that checks only the pins
 * still can't build or deploy the switch where the schema would refuse it. A chain in `awaiting` (core's
 * `PERMIT2_PINS_AWAITING_TECH_LEAD`: a pin the Tech Lead hasn't re-derived yet) is refused as if it had no pin.
 */
export function evmPreviewPinProblems(m: { name: string; network: string; evm?: { preview?: EvmPreview | undefined } | undefined }, pinned: Readonly<Record<number, string>>, awaiting: readonly number[]): string[] {
  const p = m.evm?.preview;
  if (!p) return [];
  if (m.network !== 'testnet') return [`envs/${m.name}.json: evm.preview is testnet only (network ${m.network}): nothing is checked against the Permit2 pins until that is fixed`];
  const devEnv = evmPreviewDevEnvProblem(m);
  if (devEnv) return [devEnv];
  return Object.keys(p.chains)
    .sort((a, b) => Number(a) - Number(b))
    .flatMap((id) => {
      const pin = Object.hasOwn(pinned, id) ? pinned[Number(id)] : undefined;
      if (pin === undefined) return [`envs/${m.name}.json evm.preview.chains.${id}: no Permit2 code hash is pinned for chain ${id} (PERMIT2_CODE_HASHES, docs/operations.md "Permit2 code hash pins"): pin it in a reviewed change before the preview is switched on for that chain`];
      if (awaiting.includes(Number(id))) return [`envs/${m.name}.json evm.preview.chains.${id}: the Permit2 pin for chain ${id} awaits the Tech Lead's re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins"): the preview can't be switched on for that chain until then`];
      if (!PIN_RE.test(pin)) return [`envs/${m.name}.json evm.preview.chains.${id}: the Permit2 pin for chain ${id} is not a keccak-256 in lowercase hex (PERMIT2_CODE_HASHES)`];
      return [];
    });
}

type MainnetPreviewManifest = { name: string; network: string; evm?: { preview?: EvmPreview | undefined; mainnet?: EvmMainnet | undefined } | undefined };

/**
 * The rules of `evm.mainnet.preview` beyond its shape, as a list (empty = fine): the staff mainnet demo's, so only in a
 * testnet dev env (`local*`, `sandbox*`: the vault and the window run the demo only in such a build); 1 to N chains,
 * each one of the demo's (PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS, never a test network); each endpoint public and keyless
 * (sponsorRpcUrlProblem: https, a DNS name, no credentials, path, query or fragment; a loopback host only in `local*`
 * envs); the two endpoints of a chain different origins, and outside `local*` envs different registrable domains (two
 * companies must agree); and outside `local*` envs no mainnet endpoint at an origin `evm.preview` names for a test
 * network (one origin can't vouch for two networks). The Permit2 pins are checked at build and deploy
 * (evmMainnetPreviewPinProblems): this package doesn't depend on core.
 */
export function evmMainnetPreviewProblems(m: MainnetPreviewManifest): EvmPreviewProblem[] {
  const p = m.evm?.mainnet?.preview;
  if (!p) return [];
  const out: EvmPreviewProblem[] = [];
  const at = (path: (string | number)[], message: string) => out.push({ path: ['evm', 'mainnet', 'preview', ...path], message });
  if (m.network !== 'testnet') at([], `evm.mainnet.preview is the staff mainnet demo's, for a testnet env only (network ${m.network})`);
  else if (!isDevEnv(m.name)) at([], `evm.mainnet.preview is the staff mainnet demo's, for a testnet dev env (local*, sandbox*) only: ${m.name} is not one`);
  const ids = Object.keys(p.chains);
  const most = PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS.length;
  if (ids.length < 1 || ids.length > most) at(['chains'], `evm.mainnet.preview.chains has 1 to ${most} chain${most === 1 ? '' : 's'}`);
  const local = isLocalEnv(m.name);
  const testOrigins = new Set(Object.values(m.evm?.preview?.chains ?? {}).flatMap((c) => [safeOrigin(c.rpc), safeOrigin(c.rpcFallback)]));
  for (const [id, c] of Object.entries(p.chains)) {
    const f = (field: string, message: string) => at(['chains', id, field], `evm.mainnet.preview.chains.${id}.${field} ${message}`);
    if (!PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS.includes(Number(id)) || PREVIEW_TEST_EVM_CHAIN_IDS.includes(Number(id))) at(['chains', id], `evm.mainnet.preview.chains: ${id} is not one of the staff mainnet demo's chains the preview covers (${PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS.join(', ')})`);
    const rpcProblem = sponsorRpcUrlProblem(c.rpc, local);
    if (rpcProblem) f('rpc', rpcProblem);
    const fbProblem = sponsorRpcUrlProblem(c.rpcFallback, local);
    if (fbProblem) f('rpcFallback', fbProblem);
    if (rpcProblem || fbProblem) continue;
    if (safeOrigin(c.rpc) === safeOrigin(c.rpcFallback)) f('rpcFallback', 'must be another endpoint (origin) than rpc: the window asks both and compares their answers');
    else if (!local && safeSite(c.rpc) === safeSite(c.rpcFallback)) f('rpcFallback', `must be another provider (registrable domain) than rpc outside local* envs (both are ${safeSite(c.rpc)}): two companies must agree`);
    if (!local) for (const field of ['rpc', 'rpcFallback'] as const) if (testOrigins.has(safeOrigin(c[field]))) f(field, 'is also a test network provider in evm.preview: a mainnet endpoint must be an origin of its own');
  }
  return out;
}

/**
 * Why an env's `evm.mainnet.preview` can't be built or deployed, one message per problem (empty = fine, or no block):
 * first, whatever the pins say, a block outside a testnet `local*`/`sandbox*` env (a caller handed a manifest that
 * skipped the schema still can't build or deploy it); then every chain it names needs its Permit2 code hash in `pinned`
 * (core's PERMIT2_CODE_HASHES, passed in), a keccak-256 in lowercase hex, and not in `awaiting` (core's
 * PERMIT2_PINS_AWAITING_TECH_LEAD: a pin the Tech Lead hasn't re-derived), as evmPreviewPinProblems says for
 * `evm.preview`. Run by the pages' build (packages/web gen-envs), the auth Worker's config (apps/api pages-wrangler)
 * and deploy:env's pre-flight.
 */
export function evmMainnetPreviewPinProblems(m: MainnetPreviewManifest, pinned: Readonly<Record<number, string>>, awaiting: readonly number[]): string[] {
  const p = m.evm?.mainnet?.preview;
  if (!p) return [];
  if (m.network !== 'testnet') return [`envs/${m.name}.json: evm.mainnet.preview is for a testnet env only (network ${m.network}): nothing is checked against the Permit2 pins until that is fixed`];
  if (!isDevEnv(m.name)) return [`envs/${m.name}.json: evm.mainnet.preview is the staff mainnet demo's, for local*/sandbox* envs only: ${m.name} is not one`];
  return Object.keys(p.chains)
    .sort((a, b) => Number(a) - Number(b))
    .flatMap((id) => {
      const pin = Object.hasOwn(pinned, id) ? pinned[Number(id)] : undefined;
      if (pin === undefined) return [`envs/${m.name}.json evm.mainnet.preview.chains.${id}: no Permit2 code hash is pinned for chain ${id} (PERMIT2_CODE_HASHES, docs/operations.md "Permit2 code hash pins"): pin it in a reviewed change before the preview is switched on for that chain`];
      if (awaiting.includes(Number(id))) return [`envs/${m.name}.json evm.mainnet.preview.chains.${id}: the Permit2 pin for chain ${id} awaits the Tech Lead's re-derive (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins"): the preview can't be switched on for that chain until then`];
      if (!PIN_RE.test(pin)) return [`envs/${m.name}.json evm.mainnet.preview.chains.${id}: the Permit2 pin for chain ${id} is not a keccak-256 in lowercase hex (PERMIT2_CODE_HASHES)`];
      return [];
    });
}

/** evmPreviewProblems and evmMainnetPreviewProblems as zod issues (the manifest schema's superRefine). */
export function evmPreviewRules(m: MainnetPreviewManifest, ctx: z.RefinementCtx): void {
  for (const { path, message } of [...evmPreviewProblems(m), ...evmMainnetPreviewProblems(m)]) ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
}

/** The pages' table (packages/web HanaEnv.evmPreview): per chain, the two endpoints, exactly as the manifest has them. */
export function evmPreviewPageChains(preview: EvmPreview): Record<string, { rpc: string; rpcFallback: string }> {
  return Object.fromEntries(
    Object.entries(preview.chains)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([id, c]) => [id, { rpc: c.rpc, rpcFallback: c.rpcFallback }]),
  );
}

/**
 * Every endpoint's origin, sorted, each once: what `/approve`'s CSP `connect-src` adds when the switch is on (the
 * build's meta policy and the auth Worker's header, apps/api `EVM_PREVIEW_ORIGINS`). Empty when the block is absent.
 */
export function evmPreviewOrigins(preview: EvmPreview | undefined): string[] {
  if (!preview) return [];
  const all = Object.values(preview.chains).flatMap((c) => [new URL(c.rpc).origin, new URL(c.rpcFallback).origin]);
  return [...new Set(all)].sort();
}
