// The manifest's `evm.preview` block (D976 phase 2; envs/README.md "evm.preview"): the approval window's EVM
// transaction preview, which tries an EVM transaction out on two public test-network providers before the user
// approves it (`eth_simulateV1`, nothing is sent). Optional: absent, the switch is OFF: the window shows no preview,
// fetches nothing for it, and its CSP names no provider. Testnet only, on the chains the engine covers.
//
// The block names, per chain, the two providers the window calls from the user's browser. They must be run by two
// different companies (decision 3 of D976: their answers must agree), so outside `local*` envs their registrable
// domains must differ. The URLs follow the rules of `evm.sponsor`'s (no keys: public endpoints only).
import { chainIdKey, evmSponsorSchema, forbiddenKeyPath, sponsorRpcUrlProblem } from './evm-sponsor.ts';
import { isLocalEnv, siteOf } from './origins.ts';
import { urlString, z } from './zod.ts';

/**
 * The chains the preview may name, by chain ID: exactly @hana-id/core's `PREVIEW_CHAINS` (Sepolia and Base Sepolia).
 * This package doesn't depend on core; packages/web's gen-envs checks the two lists agree before it builds a page.
 */
export const PREVIEW_TEST_EVM_CHAIN_IDS: readonly number[] = Object.freeze([11155111, 84532]);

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

/** EVM wallet settings: gas sponsorship (D834, evm-sponsor.ts) and the transaction preview (D976). Each optional. */
export const evmSchema = z.object({ sponsor: evmSponsorSchema.optional(), preview: evmPreviewSchema.optional() }).strict();

export type EvmPreview = z.output<typeof evmPreviewShape>;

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
 * The rules of `evm.preview` beyond its shape, as a list (empty = fine): testnet only; 1 to 2 chains, each one the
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

/** evmPreviewProblems as zod issues (the manifest schema's superRefine). */
export function evmPreviewRules(m: Parameters<typeof evmPreviewProblems>[0], ctx: z.RefinementCtx): void {
  for (const { path, message } of evmPreviewProblems(m)) ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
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
