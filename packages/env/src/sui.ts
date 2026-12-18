// The manifest's `sui` block (D1095, Sui phase 1; envs/README.md "sui"): the switch for the Sui row (the address in
// `hana.addresses`, the key export, a plain SUI send on testnet). Optional: absent, the switch is OFF: the vault derives
// and reports no Sui address, refuses every Sui request, its CSP names no Sui provider, and the API takes no Sui record
// or export label. Off in every checked-in manifest; only a testnet `local*`/`sandbox*` env may turn it on.
//
// The block names the Sui testnet GraphQL endpoints the vault asks, before any popup, for the chain identifier (must be
// testnet's, pinned in @hana-id/core) and for the transaction's gas coins (each must exist on testnet at exactly its
// version and digest, owned by the user): `graphql`, and optionally `graphqlFallback`; every one named must answer,
// and agree. One is enough to sign on testnet (D1095 point 4: only Mysten answers a browser today); a second must be
// another endpoint, and outside `local*` envs another company (registrable domain). Public endpoints only (the URL is
// in the page: no key), with the rules of `evm.sponsor`'s URLs, except that the path is `/graphql` (Sui's GraphQL
// endpoint answers nowhere else). The network is always `testnet`.
//
// Phase 2 adds `preview` (D1112): the two testnet gRPC providers the approval window's test run asks (GetServiceInfo,
// then SimulateTransaction of the unsigned send; nothing is sent or signed). It never gates signing: the vault never
// calls them (D1112 point 7). Absent: no test run, no fetch, no origin in the window's CSP. Each is an origin only
// (gRPC-web answers at `/{service}/{method}`): https, no path, no key. Two origins always, and outside `local*` envs two
// companies (registrable domains).
//
// Mainnet M2b (D1164, D1137): an optional `mainnet` sub-block names the mainnet gRPC-web providers the vault will ask
// the same questions of (`grpc` and `grpcFallback`, both required: two companies must both answer and agree, never
// one) and, optionally, the window's mainnet test run (`mainnet.preview`, two again). Each is an origin only, as
// `preview`'s. Nested in the block, so it exists only where the block may: a testnet `local*`/`sandbox*` env. Nothing
// reads it to sign yet: the port still takes only `testnet` (M3 opens mainnet). D1137 point 3: with it present, the
// testnet `graphqlFallback` stays optional in a dev env.
import { sponsorRpcUrlProblem } from './evm-sponsor.ts';
import { isDevEnv, isLocalEnv, privateSuffixOf, siteOf } from './origins.ts';
import { urlString, z } from './zod.ts';

/** The one path a Sui GraphQL endpoint has. */
export const SUI_GRAPHQL_PATH = '/graphql';

/** The test run's two providers: both must give the same answer before the window says anything. */
export const suiPreviewSchema = z
  .object({
    /** A public Sui testnet gRPC-web endpoint that answers SimulateTransaction: an https origin, no path, no key. */
    grpc: urlString(),
    /** A second one, run by another company (outside `local*` envs). */
    grpcFallback: urlString(),
  })
  .strict();

/**
 * The mainnet providers (M2b): the vault's gRPC-web pair (`grpc`, `grpcFallback`: both required, two companies) and
 * optionally the window's mainnet test run (`preview`, the test run's shape). Origins only, public, no key.
 */
export const suiMainnetSchema = z
  .object({
    /** A public Sui mainnet gRPC-web endpoint: an https origin, no path, no key. */
    grpc: urlString(),
    /** A second one, run by another company (outside `local*` envs): both must answer and agree. */
    grpcFallback: urlString(),
    /** Optional: the approval window's mainnet test run, on two gRPC providers (suiPreviewSchema's shape). */
    preview: suiPreviewSchema.optional(),
    /**
     * `true` lets the staff mainnet demo sign Sui mainnet sends in this env (M3e; a demo build; each app still needs the
     * staff switch). Absent, every Sui mainnet request is refused before any popup. Never set before the test-send
     * check (D1165) is deployed and seen working (docs/operations.md, the switch-on steps).
     */
    demoSends: z.literal(true).optional(),
  })
  .strict();

export const suiSchema = z
  .object({
    /** The only network phase 1 signs for. */
    network: z.literal('testnet'),
    /** A public Sui testnet GraphQL endpoint (https, path `/graphql`, no key: the URL is in the page). */
    graphql: urlString(),
    /** Optional: a second one, run by another company; then both must answer and agree. */
    graphqlFallback: urlString().optional(),
    /** Optional: the approval window's test run of a plain SUI send, on two gRPC providers (suiPreviewSchema). */
    preview: suiPreviewSchema.optional(),
    /** Optional (M2b): the mainnet providers (suiMainnetSchema). Read by no signing path until M3. */
    mainnet: suiMainnetSchema.optional(),
  })
  .strict();

export type SuiBlock = z.output<typeof suiSchema>;
export type SuiPreview = z.output<typeof suiPreviewSchema>;
export type SuiMainnet = z.output<typeof suiMainnetSchema>;

export interface SuiProblem {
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

/** Why a Sui GraphQL URL can't be used, or null: the sponsor URL rules on its origin, and the path exactly `/graphql`. */
export function suiGraphqlUrlProblem(value: string, localEnv: boolean): string | null {
  const url = safe(() => new URL(value));
  if (!url) return 'is not a URL';
  if (url.pathname !== SUI_GRAPHQL_PATH || !value.endsWith(SUI_GRAPHQL_PATH)) return `must have the path ${SUI_GRAPHQL_PATH} and no other`;
  return sponsorRpcUrlProblem(value.slice(0, -SUI_GRAPHQL_PATH.length), localEnv);
}

/**
 * Why a URL can't be one of the test run's gRPC endpoints, or null: the sponsor URL rules (https, a DNS name, no
 * credentials, path, query or fragment; a loopback host only in `local*` envs). An origin only: gRPC-web answers at
 * `/{service}/{method}` under it.
 */
export function suiPreviewUrlProblem(value: string, localEnv: boolean): string | null {
  return sponsorRpcUrlProblem(value, localEnv);
}

/**
 * The rules of `sui` beyond its shape, as a list (empty = fine): testnet only, and there a dev env (`local*`,
 * `sandbox*`) only; each endpoint usable (suiGraphqlUrlProblem); a second endpoint another origin, and outside `local*`
 * envs another registrable domain. `preview`: two usable endpoints (suiPreviewUrlProblem), two origins, and outside
 * `local*` envs two registrable domains. `mainnet` (M2b): its pair and its `preview` as `preview`'s (origins only, two
 * origins, two companies outside `local*`), both required; no mainnet endpoint on a host the block's testnet endpoints
 * use, on any port (in `local*` envs, an origin), and none under a shared hosting suffix (PSL private section,
 * `privateSuffixOf`) outside `local*`: one host can't be two networks, and two tenants of one host aren't two companies.
 */
export function suiProblems(m: { name: string; network: string; sui?: SuiBlock | undefined }): SuiProblem[] {
  const s = m.sui;
  if (!s) return [];
  const out: SuiProblem[] = [];
  const at = (path: (string | number)[], message: string) => out.push({ path: ['sui', ...path], message });
  if (m.network !== 'testnet') at([], `sui is testnet only (network ${m.network})`);
  else if (!isDevEnv(m.name)) at([], `sui is for a testnet dev env (local*, sandbox*) only: switching Sui on for ${m.name} needs its own decision first`);
  const local = isLocalEnv(m.name);
  const mainProblem = suiGraphqlUrlProblem(s.graphql, local);
  if (mainProblem) at(['graphql'], `sui.graphql ${mainProblem}`);
  if (s.graphqlFallback !== undefined) {
    const fbProblem = suiGraphqlUrlProblem(s.graphqlFallback, local);
    if (fbProblem) at(['graphqlFallback'], `sui.graphqlFallback ${fbProblem}`);
    if (!mainProblem && !fbProblem) {
      const a = safe(() => new URL(s.graphql).origin);
      const b = safe(() => new URL(s.graphqlFallback as string).origin);
      if (a === b) at(['graphqlFallback'], 'sui.graphqlFallback must be another endpoint (origin) than graphql: the vault asks both and compares their answers');
      else if (!local && safe(() => siteOf(a as string)) === safe(() => siteOf(b as string))) at(['graphqlFallback'], `sui.graphqlFallback must be another provider (registrable domain) than graphql outside local* envs (both are ${safe(() => siteOf(a as string))})`);
    }
  }
  if (s.preview !== undefined) {
    const p = s.preview;
    const pa = suiPreviewUrlProblem(p.grpc, local);
    if (pa) at(['preview', 'grpc'], `sui.preview.grpc ${pa}`);
    const pb = suiPreviewUrlProblem(p.grpcFallback, local);
    if (pb) at(['preview', 'grpcFallback'], `sui.preview.grpcFallback ${pb}`);
    if (!pa && !pb) {
      const a = safe(() => new URL(p.grpc).origin);
      const b = safe(() => new URL(p.grpcFallback).origin);
      if (a === b) at(['preview', 'grpcFallback'], 'sui.preview.grpcFallback must be another endpoint (origin) than grpc: the window asks both and compares their answers');
      else if (!local && safe(() => siteOf(a as string)) === safe(() => siteOf(b as string))) at(['preview', 'grpcFallback'], `sui.preview.grpcFallback must be another provider (registrable domain) than grpc outside local* envs (both are ${safe(() => siteOf(a as string))}): two companies must agree`);
    }
  }
  if (s.mainnet !== undefined) {
    const mn = s.mainnet;
    // The host, on any port; in `local*` envs, where every provider is a loopback port, the origin.
    const hostKey = (u: string): string | null => safe(() => (local ? new URL(u).origin : new URL(u).hostname));
    const testHosts = new Set([s.graphql, ...(s.graphqlFallback !== undefined ? [s.graphqlFallback] : []), ...(s.preview ? [s.preview.grpc, s.preview.grpcFallback] : [])].map(hostKey).filter((h): h is string => h !== null));
    const pair = (path: string[], a: string, b: string, asker: string) => {
      const label = ['sui', ...path].join('.');
      const pa = suiPreviewUrlProblem(a, local);
      if (pa) at([...path, 'grpc'], `${label}.grpc ${pa}`);
      const pb = suiPreviewUrlProblem(b, local);
      if (pb) at([...path, 'grpcFallback'], `${label}.grpcFallback ${pb}`);
      if (pa || pb) return;
      const oa = safe(() => new URL(a).origin);
      const ob = safe(() => new URL(b).origin);
      if (oa === ob) at([...path, 'grpcFallback'], `${label}.grpcFallback must be another endpoint (origin) than grpc: ${asker} asks both and compares their answers`);
      else if (!local && safe(() => siteOf(oa as string)) === safe(() => siteOf(ob as string))) at([...path, 'grpcFallback'], `${label}.grpcFallback must be another provider (registrable domain) than grpc outside local* envs (both are ${safe(() => siteOf(oa as string))}): two companies must agree`);
      for (const [f, u] of [['grpc', a], ['grpcFallback', b]] as const) {
        const k = hostKey(u);
        if (k !== null && testHosts.has(k)) at([...path, f], `${label}.${f} must not be on a host the block's testnet endpoints use (${k}${local ? '' : ', on any port'}): one host can't be asked to be two networks`);
        const h = safe(() => new URL(u).hostname);
        const shared = !local && h !== null ? privateSuffixOf(h) : null;
        if (shared) at([...path, f], `${label}.${f} is under the shared hosting suffix ${shared}: two tenants there are not two companies; name each provider's own domain`);
      }
    };
    pair(['mainnet'], mn.grpc, mn.grpcFallback, 'the vault');
    if (mn.preview !== undefined) pair(['mainnet', 'preview'], mn.preview.grpc, mn.preview.grpcFallback, 'the window');
  }
  return out;
}

/**
 * The same dev-env rule again for the generators that write the switch (packages/web gen-envs, the pages' constants;
 * apps/api gen-wrangler, SUI_GRAPHQL_ORIGINS and SUI_WALLETS), which may be handed a manifest that didn't come through
 * the schema.
 */
export function suiDevEnvProblem(m: { name: string; network: string; sui?: SuiBlock | undefined }): string | null {
  if (!m.sui) return null;
  if (m.network !== 'testnet') return `envs/${m.name}.json: sui is testnet only (network ${m.network})`;
  if (!isDevEnv(m.name)) return `envs/${m.name}.json: sui is for local*/sandbox* envs only: switching Sui on for ${m.name} needs its own decision first`;
  return null;
}

/** suiProblems as zod issues (the manifest schema's superRefine). */
export function suiRules(m: Parameters<typeof suiProblems>[0], ctx: z.RefinementCtx): void {
  for (const { path, message } of suiProblems(m)) ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
}

/** The endpoints in the order the vault asks them: `graphql`, then `graphqlFallback` when set. */
export const suiEndpoints = (s: SuiBlock): string[] => [s.graphql, ...(s.graphqlFallback !== undefined ? [s.graphqlFallback] : [])];

/** The mainnet pair in the order the vault will ask it (M2b): `mainnet.grpc`, then `mainnet.grpcFallback`; empty without `mainnet`. */
export const suiMainnetEndpoints = (s: SuiBlock): string[] => (s.mainnet ? [s.mainnet.grpc, s.mainnet.grpcFallback] : []);

/**
 * Every endpoint's origin, the testnet GraphQL ones and the `mainnet` gRPC pair's, sorted, each once: what the vault
 * page's CSP `connect-src` adds when the switch is on (apps/api SUI_GRAPHQL_ORIGINS, which so also carries the gRPC
 * origins). Empty when the block is absent; without `mainnet`, the testnet ones only. The test runs' providers
 * (`preview`, `mainnet.preview`) are not among them: the vault never calls those.
 */
export function suiOrigins(s: SuiBlock | undefined): string[] {
  if (!s) return [];
  return [...new Set([...suiEndpoints(s), ...suiMainnetEndpoints(s)].map((u) => new URL(u).origin))].sort();
}

/**
 * The test runs' endpoints' origins (`preview`'s and `mainnet.preview`'s), sorted, each once: what `/approve`'s CSP
 * `connect-src` adds (the build's meta policy and the auth Worker's header, which apps/api pages-wrangler writes with
 * the EVM preview's and the Solana test run's into EVM_PREVIEW_ORIGINS). Empty when the block, or both previews, are
 * absent.
 */
export function suiPreviewOrigins(s: SuiBlock | undefined): string[] {
  if (!s) return [];
  const pairs = [s.preview, s.mainnet?.preview].filter((p): p is SuiPreview => p !== undefined);
  return [...new Set(pairs.flatMap((p) => [new URL(p.grpc).origin, new URL(p.grpcFallback).origin]))].sort();
}
