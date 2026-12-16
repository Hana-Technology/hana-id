// The manifest's `solana` block (D1095, Solana phase 1; envs/README.md "solana"): the switch for the Solana row (the
// address in `hana.addresses`, the key export, a plain SOL send on devnet). Optional: absent, the switch is OFF: the
// vault derives and reports no Solana address, refuses every Solana request, and its CSP names no Solana provider.
// Off in every checked-in manifest until the Tech Lead approves its wording; only a testnet `local*`/`sandbox*` env may
// turn it on.
//
// The block names the devnet providers the vault asks whether a transaction's recent blockhash is devnet's before any
// popup: `rpc`, and optionally `rpcFallback`; every one named must answer, and agree. One is enough to sign (phase 1);
// a second must be another endpoint, and outside `local*` envs another company (registrable domain). Public endpoints
// only (the URL is in the page: no key), with the rules of `evm.sponsor`'s URLs. The network is always `devnet`: its
// genesis hash is a constant in @hana-id/core, not a manifest value, so no env can point "devnet" at another cluster.
import { sponsorRpcUrlProblem } from './evm-sponsor.ts';
import { isDevEnv, isLocalEnv, siteOf } from './origins.ts';
import { urlString, z } from './zod.ts';

export const solanaSchema = z
  .object({
    /** The only network phase 1 signs for. */
    network: z.literal('devnet'),
    /** A public Solana devnet JSON-RPC endpoint (https, no key: the URL is in the page). */
    rpc: urlString(),
    /** Optional: a second one, run by another company; then both must answer and agree. */
    rpcFallback: urlString().optional(),
  })
  .strict();

export type SolanaBlock = z.output<typeof solanaSchema>;

export interface SolanaProblem {
  path: (string | number)[];
  message: string;
}

const safe = <T>(f: () => T): T | null => {
  try {
    return f();
  } catch {
    return null;
  }
};

/**
 * The rules of `solana` beyond its shape, as a list (empty = fine): testnet only, and there a dev env (`local*`,
 * `sandbox*`) only; each endpoint usable (sponsorRpcUrlProblem: https, a DNS name, no credentials, path, query or
 * fragment; a loopback host only in `local*` envs); a second endpoint another origin, and outside `local*` envs another
 * registrable domain.
 */
export function solanaProblems(m: { name: string; network: string; solana?: SolanaBlock | undefined }): SolanaProblem[] {
  const s = m.solana;
  if (!s) return [];
  const out: SolanaProblem[] = [];
  const at = (path: (string | number)[], message: string) => out.push({ path: ['solana', ...path], message });
  if (m.network !== 'testnet') at([], `solana is testnet only (network ${m.network})`);
  else if (!isDevEnv(m.name)) at([], `solana is for a testnet dev env (local*, sandbox*) only: switching Solana on for ${m.name} needs its own decision first`);
  const local = isLocalEnv(m.name);
  const rpcProblem = sponsorRpcUrlProblem(s.rpc, local);
  if (rpcProblem) at(['rpc'], `solana.rpc ${rpcProblem}`);
  if (s.rpcFallback !== undefined) {
    const fbProblem = sponsorRpcUrlProblem(s.rpcFallback, local);
    if (fbProblem) at(['rpcFallback'], `solana.rpcFallback ${fbProblem}`);
    if (!rpcProblem && !fbProblem) {
      const a = safe(() => new URL(s.rpc).origin);
      const b = safe(() => new URL(s.rpcFallback as string).origin);
      if (a === b) at(['rpcFallback'], 'solana.rpcFallback must be another endpoint (origin) than rpc: the vault asks both and compares their answers');
      else if (!local && safe(() => siteOf(a as string)) === safe(() => siteOf(b as string))) at(['rpcFallback'], `solana.rpcFallback must be another provider (registrable domain) than rpc outside local* envs (both are ${safe(() => siteOf(a as string))})`);
    }
  }
  return out;
}

/**
 * The same dev-env rule again for the generators that write the switch (packages/web gen-envs, the pages' constants;
 * apps/api gen-wrangler, the vault page's SOLANA_RPC_ORIGINS), which may be handed a manifest that didn't come through
 * the schema.
 */
export function solanaDevEnvProblem(m: { name: string; network: string; solana?: SolanaBlock | undefined }): string | null {
  if (!m.solana) return null;
  if (m.network !== 'testnet') return `envs/${m.name}.json: solana is testnet only (network ${m.network})`;
  if (!isDevEnv(m.name)) return `envs/${m.name}.json: solana is for local*/sandbox* envs only: switching Solana on for ${m.name} needs its own decision first`;
  return null;
}

/** solanaProblems as zod issues (the manifest schema's superRefine). */
export function solanaRules(m: Parameters<typeof solanaProblems>[0], ctx: z.RefinementCtx): void {
  for (const { path, message } of solanaProblems(m)) ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
}

/** The endpoints in the order the vault asks them: `rpc`, then `rpcFallback` when set. */
export const solanaEndpoints = (s: SolanaBlock): string[] => [s.rpc, ...(s.rpcFallback !== undefined ? [s.rpcFallback] : [])];

/**
 * Every endpoint's origin, sorted, each once: what the vault page's CSP `connect-src` adds when the switch is on
 * (apps/api SOLANA_RPC_ORIGINS). Empty when the block is absent.
 */
export function solanaOrigins(s: SolanaBlock | undefined): string[] {
  if (!s) return [];
  return [...new Set(solanaEndpoints(s).map((u) => new URL(u).origin))].sort();
}
