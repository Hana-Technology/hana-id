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
//
// Mainnet M2b (D1164, D1137): an optional `mainnet` sub-block names the mainnet providers the vault will ask the same
// question of (`rpc` and `rpcFallback`, both required: two companies must both answer and agree, never one) and,
// optionally, the window's mainnet test run (`mainnet.preview`, two again). Nested in the block, so it exists only where
// the block may: a testnet `local*`/`sandbox*` env. Nothing reads it to sign yet: the port still takes only `devnet`
// (M3 opens mainnet). D1137 point 3: with it present, the devnet `rpcFallback` stays optional in a dev env.
//
// D1173: the staff mainnet demo may run Solana mainnet on one provider (PublicNode): `mainnet.rpcFallback` and
// `mainnet.preview.rpcFallback` may be left out, but only in an env whose mainnet use is the staff demo (a testnet
// `local*`/`sandbox*` env, the same mark the vault's and the window's demo build read: `devEnv` on testnet), never in
// a live or production env. Two given: every two-provider rule above still applies. Before live apps sign on Solana
// mainnet a second independent provider is a must (mainnet-readiness row 7.31).
import { sponsorRpcUrlProblem } from './evm-sponsor.ts';
import { isDevEnv, isLocalEnv, privateSuffixOf, siteOf } from './origins.ts';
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

/**
 * The window's mainnet test run (M2b): solanaPreviewSchema's shape, except that `rpcFallback` may be left out in the
 * staff mainnet demo only (D1173; solanaProblems refuses it anywhere else).
 */
export const solanaMainnetPreviewSchema = z
  .object({
    /** A public Solana mainnet JSON-RPC endpoint that answers simulateTransaction (https, no key). */
    rpc: urlString(),
    /** A second one, run by another company: required outside the staff mainnet demo (D1173). */
    rpcFallback: urlString().optional(),
  })
  .strict();

/**
 * The mainnet providers (M2b): the vault's pair (`rpc`, `rpcFallback`: two companies) and optionally the window's
 * mainnet test run (`preview`). Public endpoints only, as the devnet ones. `rpcFallback` (and `preview.rpcFallback`)
 * may be left out only in the staff mainnet demo (D1173: one provider, PublicNode); solanaProblems refuses one
 * provider anywhere else.
 */
export const solanaMainnetSchema = z
  .object({
    /** A public Solana mainnet JSON-RPC endpoint (https, no path, no key: the URL is in the page). */
    rpc: urlString(),
    /** A second one, run by another company: both must answer and agree. Required outside the staff mainnet demo (D1173). */
    rpcFallback: urlString().optional(),
    /** Optional: the approval window's mainnet test run (solanaMainnetPreviewSchema). */
    preview: solanaMainnetPreviewSchema.optional(),
    /**
     * M3d: `true` lets the staff mainnet demo sign Solana mainnet sends in this env (a demo build; each app still needs
     * the staff switch). Absent, every Solana mainnet request is refused before any popup. Never set before the
     * test-send check (D1165) is deployed and seen working (docs/operations.md, the switch-on steps).
     */
    demoSends: z.literal(true).optional(),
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
    /** Optional (M2b): the mainnet providers (solanaMainnetSchema). Read by no signing path until M3. */
    mainnet: solanaMainnetSchema.optional(),
  })
  .strict();

export type SolanaBlock = z.output<typeof solanaSchema>;
export type SolanaPreview = z.output<typeof solanaPreviewSchema>;
export type SolanaMainnet = z.output<typeof solanaMainnetSchema>;
export type SolanaMainnetPreview = z.output<typeof solanaMainnetPreviewSchema>;

/**
 * Whether an env's mainnet use is the staff demo (D1173): a testnet `local*`/`sandbox*` env, the manifest's side of the
 * vault's and the window's demo build (`devEnv` on testnet). Only there may a Solana mainnet block name one provider.
 */
export const isSolanaMainnetDemoEnv = (m: { name: string; network: string }): boolean => m.network === 'testnet' && isDevEnv(m.name);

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
 * (solanaPreviewUrlProblem), two origins, and outside `local*` envs two registrable domains. `mainnet` (M2b): its pair
 * as `rpcFallback`'s rule (sponsorRpcUrlProblem), its `preview` as `preview`'s; and no mainnet endpoint on a host
 * the block's devnet endpoints use, on any port (in `local*` envs, an origin), and none under a shared hosting suffix
 * (PSL private section, `privateSuffixOf`) outside `local*`: one host can't be two networks. Each mainnet pair's
 * `rpcFallback` is required outside the staff mainnet demo (isSolanaMainnetDemoEnv, D1173); left out there, its one
 * provider still meets every single-endpoint rule, and two given meet every pair rule.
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
  if (s.mainnet !== undefined) {
    const mn = s.mainnet;
    // The host, on any port; in `local*` envs, where every provider is a loopback port, the origin.
    const hostKey = (u: string): string | null => safe(() => (local ? new URL(u).origin : new URL(u).hostname));
    const testHosts = new Set([s.rpc, ...(s.rpcFallback !== undefined ? [s.rpcFallback] : []), ...(s.preview ? [s.preview.rpc, s.preview.rpcFallback] : [])].map(hostKey).filter((h): h is string => h !== null));
    const demo = isSolanaMainnetDemoEnv(m);
    const pair = (path: string[], a: string, b: string | undefined, rule: (v: string, local: boolean) => string | null, asker: string) => {
      const label = ['solana', ...path].join('.');
      const pa = rule(a, local);
      if (pa) at([...path, 'rpc'], `${label}.rpc ${pa}`);
      if (b === undefined && !demo) at([...path, 'rpcFallback'], `${label}.rpcFallback is required outside the staff mainnet demo (a testnet local*/sandbox* env): one provider is the demo's accepted risk only, never a live or production env's (D1173; docs/mainnet-readiness.md row 7.31)`);
      const pb = b === undefined ? null : rule(b, local);
      if (pb) at([...path, 'rpcFallback'], `${label}.rpcFallback ${pb}`);
      if (pa || pb) return;
      if (b !== undefined) {
        const oa = safe(() => new URL(a).origin);
        const ob = safe(() => new URL(b).origin);
        if (oa === ob) at([...path, 'rpcFallback'], `${label}.rpcFallback must be another endpoint (origin) than rpc: ${asker} asks both and compares their answers`);
        else if (!local && safe(() => siteOf(oa as string)) === safe(() => siteOf(ob as string))) at([...path, 'rpcFallback'], `${label}.rpcFallback must be another provider (registrable domain) than rpc outside local* envs (both are ${safe(() => siteOf(oa as string))}): two companies must agree`);
      }
      const named: (readonly ['rpc' | 'rpcFallback', string])[] = b === undefined ? [['rpc', a]] : [['rpc', a], ['rpcFallback', b]];
      for (const [f, u] of named) {
        const k = hostKey(u);
        if (k !== null && testHosts.has(k)) at([...path, f], `${label}.${f} must not be on a host the block's devnet endpoints use (${k}${local ? '' : ', on any port'}): one host can't be asked to be two networks`);
        const h = safe(() => new URL(u).hostname);
        const shared = !local && h !== null ? privateSuffixOf(h) : null;
        if (shared) at([...path, f], `${label}.${f} is under the shared hosting suffix ${shared}: two tenants there are not two companies; name each provider's own domain`);
      }
    };
    pair(['mainnet'], mn.rpc, mn.rpcFallback, sponsorRpcUrlProblem, 'the vault');
    if (mn.preview !== undefined) pair(['mainnet', 'preview'], mn.preview.rpc, mn.preview.rpcFallback, solanaPreviewUrlProblem, 'the window');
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
 * The mainnet providers in the order the vault will ask them (M2b): `mainnet.rpc`, then `mainnet.rpcFallback` when set
 * (left out only in the staff mainnet demo, D1173); empty without `mainnet`.
 */
export const solanaMainnetEndpoints = (s: SolanaBlock): string[] => (s.mainnet ? [s.mainnet.rpc, ...(s.mainnet.rpcFallback !== undefined ? [s.mainnet.rpcFallback] : [])] : []);

/**
 * Every endpoint's origin, the devnet ones and the `mainnet` pair's, sorted, each once: what the vault page's CSP
 * `connect-src` adds when the switch is on (apps/api SOLANA_RPC_ORIGINS). Empty when the block is absent; without
 * `mainnet`, the devnet ones only. The test runs' providers (`preview`, `mainnet.preview`) are not among them: the
 * vault never calls those.
 */
export function solanaOrigins(s: SolanaBlock | undefined): string[] {
  if (!s) return [];
  return [...new Set([...solanaEndpoints(s), ...solanaMainnetEndpoints(s)].map((u) => new URL(u).origin))].sort();
}

/**
 * The test runs' endpoints' origins (`preview`'s and `mainnet.preview`'s), sorted, each once: what `/approve`'s CSP
 * `connect-src` adds (the build's meta policy and the auth Worker's header, which apps/api pages-wrangler writes with
 * the EVM preview's into EVM_PREVIEW_ORIGINS). Empty when the block, or both previews, are absent.
 */
export function solanaPreviewOrigins(s: SolanaBlock | undefined): string[] {
  if (!s) return [];
  const pairs = [s.preview, s.mainnet?.preview].filter((p): p is SolanaMainnetPreview => p !== undefined);
  return [...new Set(pairs.flatMap((p) => [p.rpc, ...(p.rpcFallback !== undefined ? [p.rpcFallback] : [])].map((u) => new URL(u).origin)))].sort();
}
