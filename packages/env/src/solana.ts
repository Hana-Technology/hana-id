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
//
// Phase 2 adds `preview` (D1104): the two devnet providers the approval window's test run asks (getMultipleAccounts,
// then simulateTransaction; nothing is sent). It never gates signing: the vault never calls them. Absent: no test run,
// no fetch, no origin in the window's CSP. Its URLs may carry a short plain path (OnFinality's keyless endpoint is
// `/public`), never a key. And the rule the mainnet-readiness list's row 7.24 asks for is written now, waiting for the
// day: outside `local*`/`sandbox*` envs, the devnet check itself needs `rpcFallback`, from another company.
import { sponsorRpcUrlProblem } from './evm-sponsor.ts';
import { isDevEnv, isLocalEnv, siteOf } from './origins.ts';
import { urlString, z } from './zod.ts';

/** The test run's two providers: both must give the same answer before the window says anything. */
export const solanaPreviewSchema = z
  .object({
    /** A public devnet JSON-RPC endpoint that answers simulateTransaction (https, no key: the URL is in the page). */
    rpc: urlString(),
    /** A second one, run by another company (outside `local*` envs). */
    rpcFallback: urlString(),
  })
  .strict();

export const solanaSchema = z
  .object({
    /** The only network phase 1 signs for. */
    network: z.literal('devnet'),
    /** A public Solana devnet JSON-RPC endpoint (https, no key: the URL is in the page). */
    rpc: urlString(),
    /** Optional: a second one, run by another company; then both must answer and agree. */
    rpcFallback: urlString().optional(),
    /** Optional: the approval window's test run of a plain SOL send, on two providers (solanaPreviewSchema). */
    preview: solanaPreviewSchema.optional(),
  })
  .strict();

export type SolanaBlock = z.output<typeof solanaSchema>;
export type SolanaPreview = z.output<typeof solanaPreviewSchema>;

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
 * A path segment the test run's URLs may have: a plain word, lowercase letters only (single hyphens between them), at
 * most 12 characters, such as `public` or `solana-devnet`. No digits, so a key can't pass for a word.
 */
const PLAIN_SEGMENT = /^(?=.{1,12}$)[a-z]+(?:-[a-z]+)*$/u;

/**
 * Why `value` can't be one of the test run's endpoints, or null: sponsorRpcUrlProblem's rules (https, a DNS name, no
 * credentials, query or fragment; a loopback host only in `local*` envs), except that a short plain path is allowed:
 * at most two segments of PLAIN_SEGMENT, written exactly as the URL parser reads it (no `..`, `//`, `%`, trailing
 * slash or anything it would rewrite). Long, mixed-case or digit-bearing segments are refused, so an API key can't
 * hide in the path.
 */
export function solanaPreviewUrlProblem(value: string, localEnv: boolean): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'is not a URL';
  }
  if (url.pathname === '/') return sponsorRpcUrlProblem(value, localEnv);
  if (url.username || url.password) return 'must not carry credentials (no API keys in manifest URLs: a keyed RPC goes in a secret)';
  if (url.search || url.hash || value.includes('?') || value.includes('#')) return 'must have no query or fragment (no API keys in manifest URLs: a keyed RPC goes in a secret)';
  const segments = url.pathname.slice(1).split('/');
  if (segments.length > 2 || !segments.every((seg) => PLAIN_SEGMENT.test(seg)) || value !== `${url.origin}${url.pathname}`) {
    return 'must have no path beyond at most two short plain segments (plain lowercase words: letters and single hyphens, no digits, at most 12 characters each, such as /public): no API keys in manifest URLs';
  }
  return sponsorRpcUrlProblem(`${url.origin}/`, localEnv);
}

/**
 * The rules of `solana` beyond its shape, as a list (empty = fine): testnet only, and there a dev env (`local*`,
 * `sandbox*`) only; each endpoint usable (sponsorRpcUrlProblem: https, a DNS name, no credentials, path, query or
 * fragment; a loopback host only in `local*` envs); a second endpoint another origin, and outside `local*` envs another
 * registrable domain. Outside `local*`/`sandbox*` envs (mainnet-readiness row 7.24) `rpcFallback` is required: two
 * providers from two companies must vouch for the devnet check, never one. `preview`: two usable endpoints
 * (solanaPreviewUrlProblem), two origins, and outside `local*` envs two registrable domains.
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
  } else if (!isDevEnv(m.name)) {
    at(['rpcFallback'], 'solana.rpcFallback is required outside local*/sandbox* envs: two providers from two companies must vouch that a transaction is on devnet, never one (docs/mainnet-readiness.md row 7.24)');
  }
  if (s.preview !== undefined) {
    const p = s.preview;
    const pa = solanaPreviewUrlProblem(p.rpc, local);
    if (pa) at(['preview', 'rpc'], `solana.preview.rpc ${pa}`);
    const pb = solanaPreviewUrlProblem(p.rpcFallback, local);
    if (pb) at(['preview', 'rpcFallback'], `solana.preview.rpcFallback ${pb}`);
    if (!pa && !pb) {
      const a = safe(() => new URL(p.rpc).origin);
      const b = safe(() => new URL(p.rpcFallback).origin);
      if (a === b) at(['preview', 'rpcFallback'], 'solana.preview.rpcFallback must be another endpoint (origin) than rpc: the window asks both and compares their answers');
      else if (!local && safe(() => siteOf(a as string)) === safe(() => siteOf(b as string))) at(['preview', 'rpcFallback'], `solana.preview.rpcFallback must be another provider (registrable domain) than rpc outside local* envs (both are ${safe(() => siteOf(a as string))}): two companies must agree`);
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
 * (apps/api SOLANA_RPC_ORIGINS). Empty when the block is absent. The test run's providers (`preview`) are not among
 * them: the vault never calls those.
 */
export function solanaOrigins(s: SolanaBlock | undefined): string[] {
  if (!s) return [];
  return [...new Set(solanaEndpoints(s).map((u) => new URL(u).origin))].sort();
}

/**
 * The test run's two endpoints' origins, sorted, each once: what `/approve`'s CSP `connect-src` adds (the build's meta
 * policy and the auth Worker's header, which apps/api pages-wrangler writes with the EVM preview's into
 * EVM_PREVIEW_ORIGINS). Empty when the block or its `preview` is absent.
 */
export function solanaPreviewOrigins(s: SolanaBlock | undefined): string[] {
  if (!s?.preview) return [];
  return [...new Set([new URL(s.preview.rpc).origin, new URL(s.preview.rpcFallback).origin])].sort();
}
