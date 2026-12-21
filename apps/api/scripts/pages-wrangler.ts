// The wrangler configs of the two thin page Workers (src/pages/host.ts), written next to wrangler.jsonc by
// gen-wrangler.ts: apps/api/wrangler.vault.jsonc and apps/api/wrangler.auth.jsonc (docs/batch-b-spec.md "Order of work"
// step 0, "Data, secrets, code").
//
// Where each Worker lives follows from its manifest origin:
// - `https://<worker>.<subdomain>.workers.dev` (dev envs only): the Worker is named after the hostname's first label
//   and served on workers.dev. The subdomain must be the API's when apiUrl is on workers.dev too, since the vault
//   Worker's service binding only reaches a Worker on the same account.
// - any other https hostname: a Custom Domain route (`custom_domain: true`), Worker `<API worker>-vault`/`-auth`.
// - loopback (local* envs): no deployment target; `wrangler dev` listens on the origin's host and port.
// Every config turns preview URLs off, so the pages exist on their origin only.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Manifest, accountIdFields, emailIssuerUrl, evmMainnetPreviewPinProblems, evmPreviewDevEnvProblem, evmPreviewOrigins, evmPreviewPinProblems, isDevEnv, isLoopbackHost, solanaDevEnvProblem, solanaPreviewOrigins, suiDevEnvProblem, suiPreviewOrigins } from '@hana-id/env';

const apiDir = join(dirname(fileURLToPath(import.meta.url)), '..');

export type PageOrigin = 'vault' | 'auth';
export const PAGE_ORIGINS: readonly PageOrigin[] = ['vault', 'auth'];

/** Config file per page origin, in apps/api (deploy with `wrangler deploy -c <file>`). */
export const PAGES_CONFIG_FILES: Readonly<Record<PageOrigin, string>> = { vault: 'wrangler.vault.jsonc', auth: 'wrangler.auth.jsonc' };

/** The built pages of one origin, relative to apps/api (the @hana-id/web build writes packages/web/dist/pages/<env>/<origin>). */
export function pagesAssetsDir(envName: string, origin: PageOrigin): string {
  return `../../packages/web/dist/pages/${envName}/${origin}`;
}

const WORKERS_DEV_RE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.workers\.dev$/u;

/** `{worker, subdomain}` of a `<worker>.<subdomain>.workers.dev` hostname, or null. */
export function workersDevHost(hostname: string): { worker: string; subdomain: string } | null {
  const m = WORKERS_DEV_RE.exec(hostname);
  return m ? { worker: m[1]!, subdomain: m[2]! } : null;
}

type Placement = Record<string, unknown> & { name: string };

/** Name and deployment target of one page Worker. Throws for an origin it can't be deployed on. */
export function pagesPlacement(m: Manifest, origin: PageOrigin): Placement {
  const value = origin === 'vault' ? m.vaultOrigin : m.authOrigin;
  if (!m.vaultOrigin || !m.authOrigin || !value) throw new Error(`envs/${m.name}.json needs vaultOrigin and authOrigin`);
  const field = `${origin}Origin`;
  const url = new URL(value);
  if (isLoopbackHost(url.hostname)) {
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    return {
      name: `${m.cloudflare.workerName}-${origin}`,
      workers_dev: false,
      preview_urls: false,
      dev: { ip: url.hostname.replace(/^\[(.*)\]$/u, '$1'), port, local_protocol: url.protocol === 'https:' ? 'https' : 'http' },
    };
  }
  const dev = workersDevHost(url.hostname);
  if (dev) {
    // docs/batch-b-spec.md "Origins and pages": no workers.dev in production.
    if (!isDevEnv(m.name)) throw new Error(`${field} ${value}: workers.dev hostnames are for local*/sandbox* envs only; use a Hana-owned domain`);
    const api = workersDevHost(new URL(m.apiUrl).hostname);
    if (api && api.subdomain !== dev.subdomain) {
      throw new Error(`${field} ${value} is on workers.dev subdomain ${dev.subdomain} but apiUrl is on ${api.subdomain}: the service binding needs both Workers on one account`);
    }
    if (dev.worker === m.cloudflare.workerName) throw new Error(`${field} ${value} names the API Worker itself (${dev.worker})`);
    return { name: dev.worker, workers_dev: true, preview_urls: false };
  }
  // Custom Domains take a bare hostname.
  if (url.port) throw new Error(`${field} ${value}: a Custom Domain can't have a port`);
  return { name: `${m.cloudflare.workerName}-${origin}`, workers_dev: false, preview_urls: false, routes: [{ pattern: url.hostname, custom_domain: true }] };
}

/**
 * Why `/approve` can't be given the EVM preview's origins (D1076, the switch-on for sandbox-dev), or null: the switch
 * in a testnet env not named `local*`/`sandbox*`, or a chain without a Permit2 pin in `permit2Pins` (core's
 * PERMIT2_CODE_HASHES, which gen-wrangler's CLI passes in: this file is loaded where core's sources can't be, as for
 * the sponsor delegates), or a chain whose pin is in `awaiting` (core's PERMIT2_PINS_AWAITING_TECH_LEAD, passed in
 * the same way: a pin the Tech Lead hasn't re-derived), as packages/web gen-envs refuses the pages' build. A block
 * with no table or no list given is refused.
 */
export function evmPreviewGenProblem(m: Manifest, permit2Pins: Readonly<Record<number, string>> | undefined, awaiting: readonly number[] | undefined): string | null {
  if (!m.evm?.preview) return null;
  const devEnv = evmPreviewDevEnvProblem(m);
  if (devEnv) return devEnv;
  if (permit2Pins === undefined) return `envs/${m.name}.json has evm.preview, but no Permit2 pin table was given to check it against (gen-wrangler's CLI passes core's PERMIT2_CODE_HASHES)`;
  if (awaiting === undefined) return `envs/${m.name}.json has evm.preview, but no list of Permit2 pins awaiting the Tech Lead's re-derive was given to check it against (gen-wrangler's CLI passes core's PERMIT2_PINS_AWAITING_TECH_LEAD)`;
  const pins = evmPreviewPinProblems(m, permit2Pins, awaiting);
  return pins.length ? pins.join('; ') : null;
}

/**
 * Why `/approve` can't be given the staff mainnet demo's preview origins (`evm.mainnet.preview`), or null: the block
 * outside a testnet `local*`/`sandbox*` env, or a chain without a Permit2 pin in `permit2Pins`, or one whose pin is in
 * `awaiting` (evmMainnetPreviewPinProblems, with core's tables passed in as for evmPreviewGenProblem). A block with no
 * table or no list given is refused.
 */
export function evmMainnetPreviewGenProblem(m: Manifest, permit2Pins: Readonly<Record<number, string>> | undefined, awaiting: readonly number[] | undefined): string | null {
  if (!m.evm?.mainnet?.preview) return null;
  if (permit2Pins === undefined) return `envs/${m.name}.json has evm.mainnet.preview, but no Permit2 pin table was given to check it against (gen-wrangler's CLI passes core's PERMIT2_CODE_HASHES)`;
  if (awaiting === undefined) return `envs/${m.name}.json has evm.mainnet.preview, but no list of Permit2 pins awaiting the Tech Lead's re-derive was given to check it against (gen-wrangler's CLI passes core's PERMIT2_PINS_AWAITING_TECH_LEAD)`;
  const pins = evmMainnetPreviewPinProblems(m, permit2Pins, awaiting);
  return pins.length ? pins.join('; ') : null;
}

/**
 * EVM_PREVIEW_ORIGINS for `/approve`: every origin of `evm.preview`, `evm.mainnet.preview` (the staff mainnet demo's),
 * `solana.preview`, `sui.preview` and the mainnet test runs' `solana.mainnet.preview` and `sui.mainnet.preview` (M2b, D1164), sorted, each once (what apps/api src/pages/host.ts `previewOrigins` accepts); absent when no such block is there. A `solana` or
 * `sui` block outside a testnet `local*`/`sandbox*` env is refused (solanaDevEnvProblem, suiDevEnvProblem), as the
 * pages' build refuses it.
 */
export function previewOriginsVar(m: Manifest): { EVM_PREVIEW_ORIGINS?: string } {
  const solana = solanaPreviewOrigins(m.solana);
  if (solana.length > 0) {
    const problem = solanaDevEnvProblem(m);
    if (problem) throw new Error(problem);
  }
  const sui = suiPreviewOrigins(m.sui);
  if (sui.length > 0) {
    const problem = suiDevEnvProblem(m);
    if (problem) throw new Error(problem);
  }
  // The staff mainnet demo's EVM preview (`evm.mainnet.preview`): its origins only with the block, which
  // evmMainnetPreviewGenProblem has already checked (a testnet dev env, its pins) when this is called from the config.
  const evmMainnet = evmPreviewOrigins(m.evm?.mainnet?.preview);
  if (evmMainnet.length > 0 && !(m.network === 'testnet' && isDevEnv(m.name))) throw new Error(`envs/${m.name}.json: evm.mainnet.preview is the staff mainnet demo's, for local*/sandbox* testnet envs only`);
  const all = [...new Set([...evmPreviewOrigins(m.evm?.preview), ...evmMainnet, ...solana, ...sui])].sort();
  return all.length > 0 ? { EVM_PREVIEW_ORIGINS: all.join(' ') } : {};
}

/**
 * wrangler config of one page Worker (see src/pages/host.ts for what it serves). `permit2Pins`: the pinned Permit2
 * table an `evm.preview` block is checked against (evmPreviewGenProblem); needed only with the block.
 */
export function pagesWranglerConfig(m: Manifest, origin: PageOrigin, compatibilityDate: string, opts: { permit2Pins?: Readonly<Record<number, string>>; permit2Awaiting?: readonly number[] } = {}): Record<string, unknown> {
  const preview = evmPreviewGenProblem(m, opts.permit2Pins, opts.permit2Awaiting);
  if (preview) throw new Error(preview);
  const mainnetPreview = evmMainnetPreviewGenProblem(m, opts.permit2Pins, opts.permit2Awaiting);
  if (mainnetPreview) throw new Error(mainnetPreview);
  const placement = pagesPlacement(m, origin);
  const other = pagesPlacement(m, origin === 'vault' ? 'auth' : 'vault');
  if (other.name === placement.name) throw new Error(`vaultOrigin and authOrigin give the same Worker name ${placement.name}`);
  return {
    $schema: 'node_modules/wrangler/config-schema.json',
    ...placement,
    // The API's account (the vault's service binding reaches only a Worker on the same account), D404.
    ...accountIdFields(m.cloudflare.accountId, 'cloudflare.accountId'),
    main: `src/pages/${origin}-worker.ts`,
    compatibility_date: compatibilityDate,
    observability: { enabled: true },
    vars:
      origin === 'vault'
        ? { VAULT_ORIGIN: m.vaultOrigin }
        : {
            AUTH_ORIGIN: m.authOrigin,
            API_URL: m.apiUrl,
            NEAR_RPC: m.rpc,
            ...(m.rpcFallback ? { NEAR_RPC_FALLBACK: m.rpcFallback } : {}),
            // The export and home pages' later second providers (rpcFallbackSpares), for their connect-src.
            ...(m.rpcFallbackSpares ? { NEAR_RPC_FALLBACK_SPARES: JSON.stringify(m.rpcFallbackSpares) } : {}),
            // Email login (D230): /login/email's connect-src names the issuer's own origin.
            ...(m.emailIssuer ? { EMAIL_ISSUER_URL: emailIssuerUrl(m) } : {}),
            // Batch C11: the logo pages' img-src names the files origin (the build's meta policy does too).
            ...(m.files ? { FILES_ORIGIN: m.files.origin } : {}),
            // The mainnet demo (D428): /approve reads a demo wallet's balance, in a dev env on testnet only.
            ...(isDevEnv(m.name) && m.network === 'testnet' ? { MAINNET_DEMO_BALANCE: '1' } : {}),
            // The EVM transaction preview (D976 phase 2) and the Solana and Sui test runs (their phase 2): /approve's
            // connect-src names their providers, only when the manifest's `evm.preview`, `solana.preview` or
            // `sui.preview` switches one on (the build's meta policy does too). One var for all: sorted, each origin once.
            ...previewOriginsVar(m),
            // Passkey sign-in (piece 6-2): /login's connect-src names the API, only with the manifest's `passkey` block
            // (the build's meta policy does too).
            ...(m.passkey ? { PASSKEYS: 'on' } : {}),
          },
    // The Worker runs first on every request: it alone decides which paths exist and sets the pages' headers.
    assets: { directory: pagesAssetsDir(m.name, origin), binding: 'ASSETS', run_worker_first: true, html_handling: 'none', not_found_handling: 'none' },
    // The vault page is rendered by the API Worker (D1 config inlined), reached through this binding.
    ...(origin === 'vault' ? { services: [{ binding: 'API', service: m.cloudflare.workerName }] } : {}),
  };
}

/** Writes both page Workers' configs into `dir` (default apps/api). Returns their paths. */
export function writePagesWranglerConfigs(m: Manifest, compatibilityDate: string, dir: string = apiDir, opts: { permit2Pins?: Readonly<Record<number, string>>; permit2Awaiting?: readonly number[] } = {}): string[] {
  // Build both before writing either, so a refused env leaves no half-updated pair.
  const configs = PAGE_ORIGINS.map((origin) => [origin, pagesWranglerConfig(m, origin, compatibilityDate, opts)] as const);
  return configs.map(([origin, config]) => {
    const path = join(dir, PAGES_CONFIG_FILES[origin]);
    const header = `// Generated by apps/api/scripts/gen-wrangler.ts from envs/${m.name}.json: edit the manifest, not this file.\n`;
    writeFileSync(path, header + JSON.stringify(config, null, 2) + '\n');
    return path;
  });
}
