// The hosts a run talks to, read from the env manifest (envs/<env>.json): never a hard-coded host. "Ours" are the
// Workers we run (their 5xx is our failure); "providers" are third parties (their refusals are theirs, and capped by
// the budget).
import { isDevEnvName } from '../src/config.ts';

/** The manifest fields read here (a structural slice of @hana-id/env's Manifest), so the tests can hand any shape. */
export interface OriginsManifest {
  name: string;
  network: string;
  apiUrl?: string | undefined;
  vaultOrigin?: string | undefined;
  authOrigin?: string | undefined;
  emailIssuer?: { url?: string | undefined } | undefined;
  rpc?: string | undefined;
  rpcFallback?: string | undefined;
  rpcFallbackSpares?: readonly string[] | undefined;
  evm?: { preview?: { chains: Readonly<Record<string, { rpc: string; rpcFallback: string }>> } | undefined } | undefined;
}

export interface SmokeOrigins {
  env: string;
  vaultOrigin: string;
  authOrigin: string;
  apiUrl: string;
  emailIssuerUrl: string | null;
  /** The Workers we run, by host. */
  ourHosts: ReadonlySet<string>;
  /** Per preview chain: its two providers' hosts. */
  previewHosts: Readonly<Record<string, readonly string[]>>;
  /** The vault's NEAR RPC hosts (first, fallback, spares). */
  nearHosts: readonly string[];
  /** Every third-party host the run may reach: the preview providers and the NEAR RPCs. */
  providerHosts: ReadonlySet<string>;
}

const hostOf = (url: string): string => new URL(url).host;

/** The run's hosts, or a thrown Error naming why the runner must not run against this env. */
export function smokeOrigins(m: OriginsManifest): SmokeOrigins {
  if (m.network !== 'testnet' || !isDevEnvName(m.name)) throw new Error(`live smoke: ${m.name} on ${m.network} is refused; it runs only against a testnet local*/sandbox* env`);
  const need = (v: string | undefined, field: string): string => {
    if (!v) throw new Error(`live smoke: envs/${m.name}.json has no ${field}`);
    return new URL(v).origin;
  };
  const vaultOrigin = need(m.vaultOrigin, 'vaultOrigin');
  const authOrigin = need(m.authOrigin, 'authOrigin');
  const apiUrl = need(m.apiUrl, 'apiUrl');
  const emailIssuerUrl = m.emailIssuer?.url ? new URL(m.emailIssuer.url).origin : null;
  const ours = [vaultOrigin, authOrigin, apiUrl, ...(emailIssuerUrl ? [emailIssuerUrl] : [])].map(hostOf);
  const previewHosts = Object.fromEntries(Object.entries(m.evm?.preview?.chains ?? {}).map(([id, c]) => [id, Object.freeze([hostOf(c.rpc), hostOf(c.rpcFallback)])]));
  const nearHosts = [...new Set([m.rpc, m.rpcFallback, ...(m.rpcFallbackSpares ?? [])].filter((u): u is string => Boolean(u)).map(hostOf))];
  return Object.freeze({
    env: m.name,
    vaultOrigin,
    authOrigin,
    apiUrl,
    emailIssuerUrl,
    ourHosts: new Set(ours),
    previewHosts: Object.freeze(previewHosts),
    nearHosts: Object.freeze(nearHosts),
    providerHosts: new Set([...Object.values(previewHosts).flat(), ...nearHosts]),
  });
}
