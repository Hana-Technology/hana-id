// Generates apps/api/wrangler.jsonc from an environment manifest (envs/<env>.json), plus wrangler.vault.jsonc and
// wrangler.auth.jsonc for the Workers of the two Hana page origins (scripts/pages-wrangler.ts). All three are per env
// and gitignored (they can carry a real D1 id): generate them, never commit them. The API tests use
// wrangler.vitest.jsonc, which vitest.config.ts writes with testWranglerConfig() (also gitignored).
//
//   pnpm --filter @hana-id/api gen <env> [--d1-id <uuid>] [--usage-hyperdrive-id <id>|off] [--dev-vars] [--issuer-binding]
//
// --issuer-binding  Also bind the env's email issuer Worker as EMAIL_ISSUER (removal notices, src/retire.ts). Refused
//              in an env without an `emailIssuer` block. Since D1069 the binding is written without the flag whenever
//              the manifest has both a `passkey` block and `emailIssuer` (`issuerBindingOf`), so `deploy:env` and
//              `deploy:all`, which run the plain `gen <env>`, keep removal notices working; the flag stays for an env
//              with an issuer and no passkey block (removals are off there: the routes are 404 without the passkey switch).
//
// --d1-id      D1 database id (`wrangler d1 create <cloudflare.d1Name>` prints it). Without it, the id already in
//              wrangler.jsonc is kept only when that file was generated for the same D1 database (same
//              `database_name`), else a local-only placeholder is written (fine for `wrangler dev` and tests).
// --d1-name    Rehearsals only (docs/operations.md "Hot DB migration 0006"): point the generated config's D1 binding at a
//              scratch database (its name must contain "rehearsal"; --d1-id required), so `wrangler d1 migrations
//              apply` and the admin CLI (its --d1-name) run on it exactly as they will on the env's database. Run gen
//              again without it afterwards.
// --usage-hyperdrive-id  The usage ledger writer's Hyperdrive config id (batch C4; `usage-setup <env> hyperdrive`
//              creates the configs and prints it once; afterwards read it, read-only, from `wrangler hyperdrive list`:
//              the row named usage.writerHyperdrive, never the admin's): binds USAGE_DB and turns usage capture on.
//              Without the flag, the id already in wrangler.jsonc is kept for the same Worker on the env's own D1 or a
//              rehearsal copy of it (D924); `off` drops it; an env with `usage` and no known id is refused.
// --dev-vars   Also write apps/api/.dev.vars (0600, gitignored) from .secrets/<env>/relayer-keys.json (session pool,
//              JSON array of ed25519 secret keys), .secrets/<env>/owner-relayer-keys.json (owner pool, same format),
//              .secrets/<env>/home-relayer-keys.json (Home pool, same format, when it exists) and
//              .secrets/<env>/keys-updater.json ({account_id, public_key, private_key}), as written by
//              scripts/deploy-contract.ts, and the identity token's IDENTITY_SIGNING_KEY and
//              IDENTITY_SUB_KEY from .secrets/<env>/identity-* (scripts/identity-key.ts), when they exist; the signing
//              key must be the manifest's active key, and the offline standby is never written. A KMS env gets the
//              sub key only (no AWS credentials in .dev.vars; a private signing key file there is refused). With
//              `evm.sponsor` in the manifest, also EVM_RELAY_KEYS from .secrets/<env>/evm-relay-keys.json (a JSON array
//              of one 0x-hex secp256k1 key whose address is `evm.sponsor.relayerAddress`, D834). Never prints secrets.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IDENTITY_SECRET_FILES, identitySealKeyId, type Manifest, type PinnedSponsorDelegates, accountIdFields, apiRpcFallbacksOf, customDomainPlacement, emailIssuerUrl, isDevEnv, evmSponsorDelegateProblems, hanaOwnOrigins, isLocalEnv, isLoopbackHost, loadEnv, longSessionsDevEnvProblem, neonPlanVar, p256Thumbprint, removalAlarmDefaults, repoRoot, solanaDevEnvProblem, solanaOrigins, suiDevEnvProblem, suiOrigins } from '@hana-id/env';
import { LOCAL_D1_PLACEHOLDER, rehearsalLine, usageCaptureLine } from '@hana-id/env/gen-report';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { IDENTITY_RATE_LIMITS } from '../src/identity/limits.ts';
import { PLATFORM_RATE_LIMITS } from '../src/platform/ip-limit.ts';
import { VAULT_RATE_LIMITS } from '../src/vault/limits.ts';
import { nearRelayVar } from '../src/near/relay-config.ts';
import { checksumEvmAddress, evmSponsorVar, parseEvmSponsorConfig } from '../src/evm/sponsor-config.ts';
import { workersDevHost, writePagesWranglerConfigs } from './pages-wrangler.ts';

const apiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
export const LOCAL_D1_ID = '00000000-0000-4000-8000-000000000000';
export const COMPATIBILITY_DATE = '2026-10-01';

/**
 * Batch B's runtime flags, off in every env until their step (docs/batch-b-spec.md, "Order of work"): BLS_PRECHECK
 * only after its CPU time is measured on the Workers Paid plan. (REJECT_PII_ON_SESSIONS is gone: the claim allow-list
 * is always on, D271.)
 */
export const FLAG_DEFAULTS = { BLS_PRECHECK: '0' } as const;

/**
 * The identity token's vars (docs/identity-token-spec.md): its `iss`, the JWKS (public keys only), the signer kind and
 * the kid that signs; for the AWS KMS signer (build step 7, D215) also the active key's ARN, and only that one (the
 * standby, next and previous ARNs stay in the manifest: a switch is a manifest change and a deploy). Empty when the
 * manifest has no `identityToken` (the API then answers 503 identity_unavailable). The AWS credentials are Worker
 * secrets (`identity-key <env> kms-put-aws-key`), never vars.
 */
export function identityVars(m: Manifest): Record<string, string> {
  const t = m.identityToken;
  if (!t) return {};
  const common = { IDENTITY_ISS: t.iss, IDENTITY_PUBLIC_KEYS: JSON.stringify(t.publicKeys), IDENTITY_SIGNER: t.signer.kind };
  if (t.signer.kind === 'aws-kms') return { ...common, IDENTITY_ACTIVE_KID: t.signer.keys.active.kid, IDENTITY_KMS_KEY_ARN: t.signer.keys.active.arn };
  if (m.network !== 'testnet') throw new Error(`envs/${m.name}.json: a Worker-secret identity signing key is testnet only (D127)`);
  return { ...common, IDENTITY_ACTIVE_KID: t.signer.activeKid };
}

/**
 * Email login's vars (docs/email-login-spec.md "API changes"; manifest `emailIssuer`): the email tokens' `iss` and the
 * issuer's public keys (the keys its JWKS serves, D196), which the API checks email tokens against before relaying them.
 * Empty without the block: every email token is then refused, Google logins are unaffected.
 */
export function emailVars(m: Manifest): Record<string, string> {
  const t = m.emailIssuer;
  if (!t) return {};
  // EMAIL_ISSUER_URL: the vault page's connect-src (the vault calls google-match, build plan batch 8b).
  return { EMAIL_ISS: t.iss, EMAIL_PUBLIC_KEYS: JSON.stringify(t.publicKeys), EMAIL_ISSUER_URL: emailIssuerUrl(m) };
}

/**
 * USAGE_DB's `localConnectionString` (`wrangler dev`): `.invalid` never resolves (RFC 6761), so a local login's usage
 * write fails at connect and is logged, as with Neon down. No credential: the password is a placeholder.
 */
export const LOCAL_USAGE_CONNECTION_STRING = 'postgresql://usage_writer:local-dev@usage-ledger.local.invalid:5432/usage';

/** A Hyperdrive config id (`wrangler hyperdrive create` prints it; not a secret: the credentials stay in the config). */
export const HYPERDRIVE_ID_RE = /^[0-9a-f]{32}$/u;

/**
 * Where the API Worker is reachable, from `apiUrl` (D404): a loopback URL (`local*` envs) or a `workers.dev` URL
 * (`https://<cloudflare.workerName>.<subdomain>.workers.dev`) add nothing (wrangler's default
 * `workers_dev`, as before); any other host is a Custom Domain on a zone of the env's account (`customDomainPlacement`:
 * `apiUrl` is then a bare https origin, and the Worker has no workers.dev URL).
 */
export function apiPlacement(m: Pick<Manifest, 'apiUrl' | 'cloudflare'>): Record<string, unknown> {
  const url = new URL(m.apiUrl);
  if (isLoopbackHost(url.hostname)) return {};
  if (workersDevHost(url.hostname)) return {};
  return customDomainPlacement('apiUrl', m.apiUrl);
}

/**
 * EVM gas sponsorship's var (D834; manifest `evm.sponsor`): EVM_SPONSOR, the block as the API's parser reads it. Empty
 * without the block (sponsorship off). With it, `pinned` (core's reviewed delegate table) is required and every chain's
 * `delegate` must be its entry, and the API's own parser must accept the var: a block the Worker would refuse fails
 * here, not silently at run time. The relayer's key is the secret EVM_RELAY_KEYS, never a var.
 */
export function evmSponsorVars(m: Manifest, pinned: PinnedSponsorDelegates | undefined): Record<string, string> {
  const sponsor = m.evm?.sponsor;
  if (!sponsor) return {};
  if (!pinned) throw new Error(`envs/${m.name}.json has evm.sponsor, but gen was given no pinned delegate table to check it against (D834)`);
  const problems = evmSponsorDelegateProblems(sponsor, pinned, m.name);
  if (problems.length) throw new Error(`envs/${m.name}.json evm.sponsor:\n${problems.join('\n')}`);
  const value = evmSponsorVar(sponsor);
  const setting = parseEvmSponsorConfig(value, { network: m.network, envName: m.name, pinnedDelegates: pinned });
  if (setting.status !== 'configured') throw new Error(`envs/${m.name}.json evm.sponsor: the API would refuse it (${setting.problem ?? setting.reason})`);
  return { EVM_SPONSOR: value };
}

/**
 * The most origins the vault page reads from SOLANA_RPC_ORIGINS or SUI_GRAPHQL_ORIGINS (apps/api src/vault/page.ts
 * `solanaRpcOrigins`): two test-network and two mainnet providers, which the schema keeps on different hosts.
 */
export const MAX_VAULT_CHAIN_ORIGINS = 4;

/** `origins`, or a throw when there are more than the vault page would read: it would drop the rest silently. */
export function vaultChainOrigins(m: Manifest, name: string, origins: string[]): string[] {
  if (origins.length > MAX_VAULT_CHAIN_ORIGINS) throw new Error(`envs/${m.name}.json gives ${name} ${origins.length} origins; the vault page reads at most ${MAX_VAULT_CHAIN_ORIGINS} (two test-network and two mainnet providers)`);
  return origins;
}

/**
 * The API's side of Sonic's one switch in the staff mainnet demo: MAINNET_DEMO_SONIC `"on"` only where the manifest's
 * `evm.mainnet.preview` names Sonic (146), so POST /v1/mainnet-demo/events takes an event on 146 only in an env whose
 * build signs there. Empty without it (every manifest but sandbox-dev's). Refused outside a testnet `local*`/`sandbox*` env, as the
 * schema does; the block's Permit2 pins are checked before any config is written (main: the pages' configs,
 * evmMainnetPreviewGenProblem), so `gen api` refuses a 146 block whose pin awaits the Tech Lead.
 */
export function mainnetDemoSonicVars(m: Manifest): Record<string, string> {
  const chains = m.evm?.mainnet?.preview?.chains;
  if (chains === undefined || !Object.hasOwn(chains, '146')) return {};
  if (m.network !== 'testnet' || !isDevEnv(m.name)) throw new Error(`envs/${m.name}.json: evm.mainnet.preview is the staff mainnet demo's, for local*/sandbox* testnet envs only`);
  return { MAINNET_DEMO_SONIC: 'on' };
}

/**
 * Solana phase 1's vars (manifest `solana`): SOLANA_RPC_ORIGINS, the devnet providers' origins (and, with
 * `solana.mainnet`, the mainnet pair's: M2b, D1164) as a JSON array, which the vault page's CSP `connect-src` adds (the
 * vault asks them about a transaction's blockhash), and SOLANA_WALLETS
 * `"on"`, the API's own switch for Solana records and export labels (D1099). Empty without the block (Solana off: the
 * CSP is as before and the API takes no Solana). Refused outside a testnet `local*`/`sandbox*` env, as the schema does.
 */
export function solanaVars(m: Manifest): Record<string, string> {
  if (!m.solana) return {};
  const problem = solanaDevEnvProblem(m);
  if (problem) throw new Error(problem);
  return { SOLANA_RPC_ORIGINS: JSON.stringify(vaultChainOrigins(m, 'SOLANA_RPC_ORIGINS', solanaOrigins(m.solana))), SOLANA_WALLETS: 'on' };
}

/**
 * Sui phase 1's vars (manifest `sui`), as Solana's: SUI_GRAPHQL_ORIGINS, the testnet GraphQL providers' origins (and,
 * with `sui.mainnet`, the mainnet gRPC-web pair's: M2b, D1164; the var keeps its name, as renaming a Worker var would
 * be churn for no behaviour) as a JSON array, which the vault page's CSP `connect-src` adds (the vault asks them about
 * a transaction's gas coins), and
 * SUI_WALLETS `"on"`, the API's own switch for Sui records and export labels. Empty without the block (Sui off).
 * Refused outside a testnet `local*`/`sandbox*` env, as the schema does.
 */
export function suiVars(m: Manifest): Record<string, string> {
  if (!m.sui) return {};
  const problem = suiDevEnvProblem(m);
  if (problem) throw new Error(problem);
  return { SUI_GRAPHQL_ORIGINS: JSON.stringify(vaultChainOrigins(m, 'SUI_GRAPHQL_ORIGINS', suiOrigins(m.sui))), SUI_WALLETS: 'on' };
}

/** The EVM relayer object's binding and the migration that creates its class (D851). */
export const EVM_RELAYER_BINDING = Object.freeze({ name: 'EVM_RELAYER', class_name: 'EvmRelayer' });
export const EVM_RELAYER_MIGRATION = Object.freeze({ tag: 'v3', new_sqlite_classes: Object.freeze(['EvmRelayer']) });

/**
 * The Durable Objects: every env's three, and the EVM relayer (D851) only in an env whose manifest has `evm.sponsor`.
 * An env without the block gets exactly the bindings and migrations it had before (no v3), so its next deploy creates
 * no class. With the block, `v3` creates `EvmRelayer` (SQLite-backed). Deployed migrations are append-only: once an
 * env has deployed v3, keep `evm.sponsor` in its manifest (removing it would drop v3 from the list and the next deploy
 * would fail); turn sponsorship off with the off switch instead (docs/operations.md "EVM sponsorship relay").
 */
export function durableObjectsConfig(withEvmRelayer: boolean): { durable_objects: { bindings: { name: string; class_name: string }[] }; migrations: { tag: string; new_sqlite_classes: string[] }[] } {
  return {
    durable_objects: {
      bindings: [
        { name: 'RELAYER_KEY', class_name: 'RelayerKey' },
        { name: 'RATE_LIMITER', class_name: 'RateLimiter' },
        { name: 'LOGIN_RELAY', class_name: 'LoginRelay' },
        ...(withEvmRelayer ? [{ ...EVM_RELAYER_BINDING }] : []),
      ],
    },
    migrations: [
      { tag: 'v1', new_sqlite_classes: ['RelayerKey', 'RateLimiter'] },
      { tag: 'v2', new_sqlite_classes: ['LoginRelay'] },
      ...(withEvmRelayer ? [{ tag: EVM_RELAYER_MIGRATION.tag, new_sqlite_classes: [...EVM_RELAYER_MIGRATION.new_sqlite_classes] }] : []),
    ],
  };
}

/**
 * Whether the API's config binds the email issuer as `EMAIL_ISSUER` (D1021's removal notices): always when the manifest
 * has both a `passkey` block and `emailIssuer` (D1069: removals are reachable only with the passkey switch on, and a passkey block
 * needs `emailIssuer` since D1062, so every passkey env gets the binding from the plain `gen <env>` every deploy command
 * runs), else only with `--issuer-binding` (`asked`). Never without an issuer.
 */
export function issuerBindingOf(m: Pick<Manifest, 'passkey' | 'emailIssuer'>, asked: boolean): boolean {
  if (!m.emailIssuer) return false;
  return asked || m.passkey !== undefined;
}

/**
 * `usageHyperdriveId`: the usage ledger writer's Hyperdrive config (docs/batch-c-spec.md "Bindings"), bound as
 * `USAGE_DB`. Without it the Worker has no binding and capture is off (logins are unaffected either way).
 * `sponsorDelegates`: the pinned delegate table `evm.sponsor` is checked against (evmSponsorVars).
 */
export function wranglerConfig(m: Manifest, d1Id: string, opts: { usageHyperdriveId?: string; sponsorDelegates?: PinnedSponsorDelegates; issuerBinding?: boolean } = {}): Record<string, unknown> {
  // The binding to the email issuer (removal notices, src/retire.ts `tellIssuer`): with the manifest's passkey switch
  // and an issuer (D1069), or when asked for (`--issuer-binding`), and only in an env that has an issuer
  // (docs/operations.md "Removing a passkey: the API's part").
  if (opts.issuerBinding && !m.emailIssuer) throw new Error(`envs/${m.name}.json has no emailIssuer block: there is no issuer Worker to bind (--issuer-binding)`);
  const bindIssuer = issuerBindingOf(m, opts.issuerBinding === true);
  if (opts.usageHyperdriveId !== undefined && !HYPERDRIVE_ID_RE.test(opts.usageHyperdriveId)) throw new Error('A Hyperdrive id is 32 lowercase hex characters');
  // The API checks callers against both Hana origins (and the login relay serves only them).
  if (!m.vaultOrigin || !m.authOrigin) throw new Error(`envs/${m.name}.json needs vaultOrigin and authOrigin`);
  // D1074: LONG_SESSIONS only in local*/sandbox* envs (the schema refuses it off testnet).
  const longSessions = longSessionsDevEnvProblem(m);
  if (longSessions) throw new Error(longSessions);
  return {
    $schema: 'node_modules/wrangler/config-schema.json',
    name: m.cloudflare.workerName,
    // The env's Cloudflare account, when the manifest names it (D404).
    ...accountIdFields(m.cloudflare.accountId, 'cloudflare.accountId'),
    main: 'src/index.ts',
    compatibility_date: COMPATIBILITY_DATE,
    compatibility_flags: ['nodejs_compat'],
    ...apiPlacement(m),
    // @near-js/crypto imports secp256k1 (CJS/native, unused: relayer keys are ed25519).
    alias: { secp256k1: './src/shims/secp256k1.ts' },
    // Workers Logs keeps the Worker's own JSON log lines (src/log.ts: no tokens, keys, signatures or relay ids), but
    // not the platform's per-request invocation records, which carry the request URL: the login relay's older route is
    // `/v1/login-relay/<relayId>`, a live capability for its 120 s slot (security sweep APIV-3, D100). Pages built since
    // D984 send the relayId in a header to a fixed URL (the path route stays for older pages). These stay off for good,
    // or until someone has checked how `x-hana-relay-id` and `x-hana-relay-key` appear in Cloudflare's request records
    // and tail events: removing the path route takes the id out of the URL, not out of the request's headers.
    observability: { enabled: true, logs: { invocation_logs: false } },
    // Run next to D1 and the Durable Objects rather than where the request lands: workers.dev routing from
    // Malaysia lands many requests in Europe (MRS), and each serial D1 query then crosses continents.
    // A fixed region next to D1 (APAC) and the Durable Objects: Smart Placement only moves requests from locations it
    // has learned, so requests landing in Paris or Marseille kept running there after each deploy.
    placement: { region: 'aws:ap-east-1' },
    vars: {
      NEAR_RPC: m.rpc,
      ...(m.rpcFallback ? { NEAR_RPC_FALLBACK: m.rpcFallback } : {}),
      // The vault's later second providers (rpcFallbackSpares), for the vault page's connect-src only.
      ...(m.rpcFallbackSpares ? { NEAR_RPC_FALLBACK_SPARES: JSON.stringify(m.rpcFallbackSpares) } : {}),
      // The API's own failover list after NEAR_RPC (D435): apiRpcFallbacks, else rpcFallback; none, no var.
      ...(apiRpcFallbacksOf(m).length ? { NEAR_RPC_FALLBACKS: JSON.stringify(apiRpcFallbacksOf(m)) } : {}),
      // D1040: the shared Google clients, for the wallet lookup's "known good audience" rule only; none, no var.
      ...(m.sharedGoogleClientIds.length ? { SHARED_GOOGLE_CLIENTS: JSON.stringify(m.sharedGoogleClientIds) } : {}),
      SIGNER_ACCOUNT: m.signer,
      RELAYER_ACCOUNT: m.relayer,
      ENV_NAME: m.name,
      MPC_ACCOUNT: m.mpc,
      VAULT_ORIGIN: m.vaultOrigin,
      AUTH_ORIGIN: m.authOrigin,
      // The API's own URL, for the vault page's CSP connect-src. VAULT_KEK is a secret.
      API_URL: m.apiUrl,
      ...FLAG_DEFAULTS,
      ...(m.cloudflare.durableObjectLocation ? { DO_LOCATION_HINT: m.cloudflare.durableObjectLocation } : {}),
      // Batch C (docs/batch-c-spec.md "Bindings"): the guarded-change delay, the network for the production origin
      // rules, and every Hana origin, which no app may list as its own. Read from batch C3 on.
      APP_CHANGE_DELAY_MS: String(m.appChangeDelayMs),
      // Hana Home's daily ceiling, only when the manifest sets one (0 is a real value: no derive at all).
      ...(m.homeDerivesPerDay !== undefined ? { HOME_DERIVES_PER_DAY: String(m.homeDerivesPerDay) } : {}),
      // Hana's own org for the Home derives no partner pays for, only when the manifest names one.
      ...(m.hanaOrgId !== undefined ? { HANA_ORG_ID: m.hanaOrgId } : {}),
      NETWORK: m.network,
      // D894: partner labels (proposals and their delivery in GET /v1/app), only when the manifest turns them on.
      ...(m.partnerLabels?.enabled === true ? { PARTNER_LABELS: 'on' } : {}),
      // D1008: sessions of up to 7 days (and app session lengths up to 7 days less 10 minutes), only when the manifest
      // turns them on; absent, the API keeps 24 hours. On only after the env's contract is layout v6 (operations.md).
      ...(m.longSessions?.enabled === true ? { LONG_SESSIONS: 'on' } : {}),
      // Google may be added to an email-only app, only when the manifest says so; absent, the API refuses it.
      ...(m.addGoogleToEmailOnly?.enabled === true ? { ADD_GOOGLE_TO_EMAIL_ONLY: 'on' } : {}),
      // Passkey sign-in (passkey-spec.md piece 6, P5-a): only with the manifest's `passkey` block; absent, every passkey
      // proof is refused and GET /v1/app never lists `passkey`. On only after the env's contract is layout v7 with the
      // block's (rp_id, origin) pair in force (operations.md "Passkey brakes").
      ...(m.passkey ? { PASSKEYS: 'on' } : {}),
      // D1060: the passkey removal burst alarm's levels, always written, resolved: the manifest's `removalAlarm`, else the
      // network's defaults. The API reads a missing or unreadable value as the strict mainnet block, never as off.
      REMOVAL_ALARM: JSON.stringify(m.removalAlarm ?? removalAlarmDefaults(m.network)),
      REFUSED_ORIGINS: JSON.stringify(hanaOwnOrigins(m)),
      // The logo origin for `GET /v1/app`'s logoUrl (batch C11); only with the dashboard blocks.
      ...(m.files ? { FILES_ORIGIN: m.files.origin } : {}),
      // The partner identity token (its secrets come from scripts/identity-key.ts).
      ...identityVars(m),
      // Email login: the email issuer's iss and public keys (no secret).
      ...emailVars(m),
      // The NEAR meta-transaction relay (D733): its account, receivers and limits; its keys are the secret NEAR_RELAY_KEYS.
      ...(m.near?.relay ? { NEAR_RELAY: nearRelayVar(m.near.relay) } : {}),
      // EVM gas sponsorship (D834): relayer, chains, limits and the staff-only allowlist; its key is the secret EVM_RELAY_KEYS.
      ...evmSponsorVars(m, opts.sponsorDelegates),
      ...solanaVars(m),
      ...suiVars(m),
      // Sonic in the staff mainnet demo: the API takes its events only with the manifest's 146 preview block.
      ...mainnetDemoSonicVars(m),
      // D872: the Neon plan's monthly compute allowance (a free plan), only when the manifest sets one: the API notes
      // each ledger wake-up in D1 and raises `neon_compute_high` at 70% and 90% of the estimate.
      ...(m.usage?.neonPlan ? { NEON_PLAN: neonPlanVar(m.usage.neonPlan) } : {}),
    },
    d1_databases: [{ binding: 'DB', database_name: m.cloudflare.d1Name, database_id: d1Id, migrations_dir: 'migrations' }],
    // The email issuer's default entrypoint (its fetch handler), for the one request the API makes to it. The issuer
    // Worker must already be deployed when a config with this binding is.
    ...(bindIssuer && m.emailIssuer ? { services: [{ binding: 'EMAIL_ISSUER', service: m.emailIssuer.cloudflare.workerName }] } : {}),
    // The usage ledger's writer (role usage_writer, caching disabled on the config), batch C4; optional. `wrangler dev`
    // needs a local connection string for a Hyperdrive binding: an unroutable placeholder, so local capture fails open
    // (usage_write_failed in the dev log) and never reaches a real ledger.
    ...(opts.usageHyperdriveId ? { hyperdrive: [{ binding: 'USAGE_DB', id: opts.usageHyperdriveId, localConnectionString: LOCAL_USAGE_CONNECTION_STRING }] } : {}),
    // The EVM relayer only with evm.sponsor (durableObjectsConfig).
    ...durableObjectsConfig(m.evm?.sponsor !== undefined),
    // The vault's per-IP and per-share flood limits, the identity token's per-session and per-root ones, and the
    // platform API's per-IP flood brake and its self-revoke allowance (D943), counted where the request runs with no
    // network hop (D95).
    ratelimits: [...VAULT_RATE_LIMITS, ...IDENTITY_RATE_LIMITS, ...PLATFORM_RATE_LIMITS].map((r) => ({ name: r.name, namespace_id: r.namespace_id, simple: { ...r.simple } })),
    // Every minute since D1077, one trigger (the free plan allows 5 per account): every run refreshes the sessions floor;
    // the other jobs each have their minutes, so no run passes the call budget (D1141, src/cron-schedule.ts): the
    // quarter-hour runs sync Google's JWKS with hana-signer, :01 does the usage ledger, :05 the safety checks, :10 vault
    // maintenance and the other hourly D1 jobs. Every env needs this trigger: a quarter-hour one never runs :01, :05 or :10.
    triggers: { crons: ['* * * * *'] },
  };
}

/**
 * The fixed manifest the API tests' wrangler config is generated from: no real account, origin or D1 id, and none of
 * an env's optional settings (such as a Durable Object location hint), so editing envs/*.json never changes the tests.
 * Vars here are placeholders; vitest.config.ts sets the bindings the tests use.
 */
export const TEST_MANIFEST: Manifest = {
  name: 'sandbox-test',
  network: 'testnet',
  signer: 'signer.test.near',
  relayer: 'relayer.test.near',
  owner: 'owner.test.near',
  mpc: 'mpc.test.near',
  ckdDomainId: 2,
  ckdNetworkKey: 'UNSET',
  rpc: 'https://rpc.test.invalid',
  apiUrl: 'https://api.test',
  vaultOrigin: 'https://vault.test',
  authOrigin: 'https://auth.test',
  changeDelayMs: 60_000,
  appChangeDelayMs: 60_000,
  googleClientIds: [],
  sharedGoogleClientIds: [],
  consoleAudiences: [],
  cloudflare: { workerName: 'hana-id-api-test', d1Name: 'hana-id-test' },
};

/**
 * The API tests' wrangler config: the generator's output for TEST_MANIFEST, with the local placeholder D1 id, and the
 * EVM relayer's binding and migration as an env with `evm.sponsor` gets them (TEST_MANIFEST has no block, so
 * EVM_SPONSOR stays unset: test/evm-relayer.test.ts gives each object its own config).
 */
export function testWranglerConfig(): Record<string, unknown> {
  // Local only: no Custom Domain route for the placeholder apiUrl (vitest's workers pool never deploys).
  const { routes: _r, workers_dev: _w, preview_urls: _p, ...config } = wranglerConfig(TEST_MANIFEST, LOCAL_D1_ID);
  return { ...config, ...durableObjectsConfig(true) };
}

/**
 * The D1 id in an existing wrangler.jsonc, but only when it was generated for the same database (`d1Name`): an id
 * left over from another environment must never be paired with this env's database name.
 */
export function existingD1Id(path: string, d1Name: string): string | null {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, 'utf8');
  const id = /"database_id"\s*:\s*"([^"]+)"/u.exec(text)?.[1];
  const name = /"database_name"\s*:\s*"([^"]+)"/u.exec(text)?.[1];
  return id && id !== LOCAL_D1_ID && name === d1Name ? id : null;
}

const SECRET_KEY_RE = /^ed25519:[1-9A-HJ-NP-Za-km-z]+$/u;

/** A pool's keys as a single-quoted dotenv value (JSON array of ed25519 keys; base58 never contains a quote). */
function poolLine(name: 'RELAYER_KEYS' | 'OWNER_RELAYER_KEYS' | 'HOME_RELAYER_KEYS' | 'NEAR_RELAY_KEYS', file: string, keys: unknown): string {
  if (!Array.isArray(keys) || keys.length === 0 || !keys.every((k) => typeof k === 'string' && SECRET_KEY_RE.test(k))) {
    throw new Error(`${file} must be a non-empty JSON array of ed25519:<base58> secret keys`);
  }
  return `${name}='${JSON.stringify(keys)}'`;
}

/**
 * .dev.vars content (dotenv syntax, as wrangler parses it). RELAYER_KEYS and OWNER_RELAYER_KEYS are single-quoted:
 * dotenv takes single-quoted values literally, whereas inside double quotes it does not unescape `\"`, so a JSON
 * string there would not parse.
 */
export interface IdentityDevSecrets {
  /** The key that signs now (`identity-signing-key.json`). The standby stays offline, never in .dev.vars (D177). */
  signingKey?: unknown;
  subKey?: string;
  /** Email sharing (D438, D439): IDENTITY_SEAL_KEY (`identity-seal-key`) and EMAIL_CONSENT_KEY (`email-consent-key`). */
  sealKey?: string;
  consentKey?: string;
}

const COORD_RE = /^[A-Za-z0-9_-]{43}$/u;
const SUB_KEY_RE = /^[A-Za-z0-9+/]{43}=$/u;

/** A P-256 private JWK as a single-quoted dotenv value (its JSON has no quote of the single kind). */
function identityKeyLine(name: 'IDENTITY_SIGNING_KEY', file: string, jwk: unknown): { line: string; kid: string } {
  const k = jwk as { kty?: unknown; crv?: unknown; x?: unknown; y?: unknown; d?: unknown } | null;
  if (!k || k.kty !== 'EC' || k.crv !== 'P-256' || ![k.x, k.y, k.d].every((v) => typeof v === 'string' && COORD_RE.test(v))) {
    throw new Error(`${file} must be a P-256 private JWK {kty: "EC", crv: "P-256", x, y, d}`);
  }
  const value = JSON.stringify({ kty: 'EC', crv: 'P-256', x: k.x, y: k.y, d: k.d });
  return { line: `${name}='${value}'`, kid: p256Thumbprint({ kty: 'EC', crv: 'P-256', x: k.x as string, y: k.y as string }) };
}

/**
 * The identity token's .dev.vars lines: the key that signs now and the sub key, and email sharing's seal and consent
 * keys when their files exist (D438, D439). The signing key must be the manifest's
 * active key (`identityToken.signer.activeKid`, in `publicKeys`): a key the JWKS doesn't publish would sign tokens no
 * partner can verify. The standby is never written: it stays off the Worker until a switch (D177).
 */
export function identityDevVarsLines(m: Pick<Manifest, 'name' | 'identityToken'>, secrets: IdentityDevSecrets): string[] {
  const lines: string[] = [];
  if (secrets.signingKey !== undefined) {
    const { line, kid } = identityKeyLine('IDENTITY_SIGNING_KEY', IDENTITY_SECRET_FILES.signingKey, secrets.signingKey);
    const t = m.identityToken;
    if (!t) throw new Error(`.secrets/${m.name} has an identity signing key but envs/${m.name}.json has no identityToken (run scripts/identity-key.ts ${m.name} init)`);
    // A KMS env signs in KMS only: a private key file next to it is a leftover to remove, never a key to run with.
    if (t.signer.kind === 'aws-kms') throw new Error(`.secrets/${m.name}/${IDENTITY_SECRET_FILES.signingKey} exists but envs/${m.name}.json signs with AWS KMS: move the file out of .secrets/${m.name}`);
    if (!t.publicKeys.some((k) => k.kid === kid)) throw new Error(`The identity signing key in .secrets/${m.name} doesn't match envs/${m.name}.json identityToken.publicKeys`);
    if (t.signer.kind === 'worker-secret' && kid !== t.signer.activeKid) throw new Error(`The identity signing key in .secrets/${m.name} doesn't have the active kid ${t.signer.activeKid}`);
    lines.push(line);
  }
  if (secrets.subKey !== undefined) {
    const v = secrets.subKey.trim();
    if (!SUB_KEY_RE.test(v) || Buffer.from(v, 'base64').length !== 32) throw new Error(`${IDENTITY_SECRET_FILES.subKey} must be base64 of 32 bytes`);
    lines.push(`IDENTITY_SUB_KEY='${v}'`);
  }
  if (secrets.sealKey !== undefined) {
    const v = secrets.sealKey.trim();
    if (identitySealKeyId(v) === null) throw new Error(`${IDENTITY_SECRET_FILES.sealKey} must be <id>:<base64 of 32 bytes>`);
    lines.push(`IDENTITY_SEAL_KEY='${v}'`);
  }
  if (secrets.consentKey !== undefined) {
    const v = secrets.consentKey.trim();
    if (!SUB_KEY_RE.test(v) || Buffer.from(v, 'base64').length !== 32) throw new Error(`${IDENTITY_SECRET_FILES.emailConsentKey} must be base64 of 32 bytes`);
    lines.push(`EMAIL_CONSENT_KEY='${v}'`);
  }
  return lines;
}

const EVM_KEY_RE = /^0x[0-9a-f]{64}$/u;

/**
 * The EVM relayer's .dev.vars line (D834): EVM_RELAY_KEYS, a JSON array of exactly one `0x` + 64 lowercase hex
 * secp256k1 private key whose address is the manifest's `evm.sponsor.relayerAddress` (every signed batch names that
 * one relayer). A key file for an env without `evm.sponsor`, or for another address, is refused. Messages never
 * include the key.
 */
export function evmRelayKeysLine(m: Pick<Manifest, 'name' | 'evm'>, keys: unknown): string {
  const file = 'evm-relay-keys.json';
  const relayer = m.evm?.sponsor?.relayerAddress;
  if (!relayer) throw new Error(`.secrets/${m.name}/${file} exists but envs/${m.name}.json has no evm.sponsor`);
  if (!Array.isArray(keys) || keys.length !== 1 || typeof keys[0] !== 'string' || !EVM_KEY_RE.test(keys[0])) {
    throw new Error(`${file} must be a JSON array of one 0x + 64 lowercase hex secp256k1 private key`);
  }
  const key = keys[0];
  let address: string;
  try {
    address = checksumEvmAddress(`0x${Buffer.from(keccak_256(secp256k1.getPublicKey(Buffer.from(key.slice(2), 'hex'), false).subarray(1)).subarray(-20)).toString('hex')}`);
  } catch {
    throw new Error(`${file}: the key is not a valid secp256k1 private key`);
  }
  if (address !== relayer) throw new Error(`.secrets/${m.name}/${file}: the key's address is ${address}, not evm.sponsor.relayerAddress ${relayer}`);
  return `EVM_RELAY_KEYS='${JSON.stringify([key])}'`;
}

export function devVarsContent(secrets: { relayerKeys?: unknown; ownerRelayerKeys?: unknown; homeRelayerKeys?: unknown; nearRelayKeys?: unknown; evmRelayKeysLine?: string; keysUpdaterKey?: string; identity?: string[] }): string {
  const lines: string[] = [];
  if (secrets.relayerKeys !== undefined) lines.push(poolLine('RELAYER_KEYS', 'relayer-keys.json', secrets.relayerKeys));
  if (secrets.ownerRelayerKeys !== undefined) lines.push(poolLine('OWNER_RELAYER_KEYS', 'owner-relayer-keys.json', secrets.ownerRelayerKeys));
  if (secrets.homeRelayerKeys !== undefined) lines.push(poolLine('HOME_RELAYER_KEYS', 'home-relayer-keys.json', secrets.homeRelayerKeys));
  // The NEAR relay's full-access keys (D734), when near-relay-keys made them for this env.
  if (secrets.nearRelayKeys !== undefined) lines.push(poolLine('NEAR_RELAY_KEYS', 'near-relay-keys.json', secrets.nearRelayKeys));
  // The EVM relayer's key (D834), already checked against the manifest (evmRelayKeysLine).
  if (secrets.evmRelayKeysLine !== undefined) lines.push(secrets.evmRelayKeysLine);
  if (secrets.keysUpdaterKey !== undefined) {
    if (!SECRET_KEY_RE.test(secrets.keysUpdaterKey)) throw new Error('keys-updater.json has no ed25519 private_key');
    lines.push(`KEYS_UPDATER_KEY=${secrets.keysUpdaterKey}`);
  }
  lines.push(...(secrets.identity ?? []));
  return lines.length ? lines.join('\n') + '\n' : '';
}

/**
 * A secret JSON file from .secrets/, or undefined when absent, as scripts/lib/secrets.ts reads them (OPER-5): refused
 * when group or others can read it, and a parse error names the file only (Node's SyntaxError quotes the text around
 * the error, i.e. the end of a key).
 */
function readSecretJsonIfExists(path: string): unknown {
  if (!existsSync(path)) return undefined;
  const mode = statSync(path).mode & 0o777;
  if ((mode & 0o077) !== 0) throw new Error(`${path} has mode ${mode.toString(8)}; secret files must be 0600 (chmod 600 ${path})`);
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    throw new Error(`${path} is not valid JSON (check for a missing or trailing comma)`);
  }
}

/** A secret text file from .secrets/, or undefined when absent (0600 enforced as for the JSON ones). */
function readSecretTextIfExists(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  const mode = statSync(path).mode & 0o777;
  if ((mode & 0o077) !== 0) throw new Error(`${path} has mode ${mode.toString(8)}; secret files must be 0600 (chmod 600 ${path})`);
  return readFileSync(path, 'utf8');
}

/** Writes <apiDir>/.dev.vars (0600) from <root>/.secrets/<env>/. Returns the number of secrets; never their values. */
export function writeDevVars(envName: string, root: string = repoRoot, dir: string = apiDir, manifest?: Pick<Manifest, 'name' | 'identityToken' | 'evm'>): { path: string; count: number } {
  const secrets = join(root, '.secrets', envName);
  const relayerKeys = readSecretJsonIfExists(join(secrets, 'relayer-keys.json'));
  const ownerRelayerKeys = readSecretJsonIfExists(join(secrets, 'owner-relayer-keys.json'));
  const homeRelayerKeys = readSecretJsonIfExists(join(secrets, 'home-relayer-keys.json'));
  const nearRelayKeys = readSecretJsonIfExists(join(secrets, 'near-relay-keys.json'));
  const evmRelayKeys = readSecretJsonIfExists(join(secrets, 'evm-relay-keys.json'));
  const evmLine = evmRelayKeys === undefined ? undefined : evmRelayKeysLine(manifest ?? { name: envName, evm: undefined }, evmRelayKeys);
  const updaterFile = join(secrets, 'keys-updater.json');
  let keysUpdaterKey: string | undefined;
  const updater = readSecretJsonIfExists(updaterFile) as { private_key?: unknown } | undefined;
  if (updater !== undefined) {
    if (typeof updater?.private_key !== 'string') throw new Error(`${updaterFile} has no ed25519 private_key`);
    keysUpdaterKey = updater.private_key;
  }
  const identity = identityDevVarsLines(manifest ?? { name: envName, identityToken: undefined }, {
    signingKey: readSecretJsonIfExists(join(secrets, IDENTITY_SECRET_FILES.signingKey)),
    subKey: readSecretTextIfExists(join(secrets, IDENTITY_SECRET_FILES.subKey)),
    sealKey: readSecretTextIfExists(join(secrets, IDENTITY_SECRET_FILES.sealKey)),
    consentKey: readSecretTextIfExists(join(secrets, IDENTITY_SECRET_FILES.emailConsentKey)),
  });
  const content = devVarsContent({ relayerKeys, ownerRelayerKeys, homeRelayerKeys, nearRelayKeys, evmRelayKeysLine: evmLine, keysUpdaterKey, identity });
  const path = join(dir, '.dev.vars');
  // A fresh 0600 file renamed over the old one: an existing world-readable .dev.vars never holds the new secrets.
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
  return { path, count: [relayerKeys, ownerRelayerKeys, homeRelayerKeys, nearRelayKeys, evmLine, keysUpdaterKey].filter((v) => v !== undefined).length + identity.length };
}

/**
 * The usage writer's Hyperdrive id in an existing wrangler.jsonc, but only when it was generated for the same Worker
 * (`name`) and D1 database: an id left over from another environment must never bind this env's API to that ledger.
 * `ownD1Name`: the env's own database when `m` points at a rehearsal copy (`gen --d1-name`), or the other way round.
 * A config for the same Worker on the env's own database or on a rehearsal copy of it (a name containing
 * "rehearsal") keeps its id both ways, so `gen <env> --d1-name <rehearsal> …` and then `gen <env> --d1-id <id>`
 * (docs/operations.md "Ledger rebuild" step 1) leave usage capture as it was (D924).
 */
export function existingUsageHyperdriveId(path: string, m: Pick<Manifest, 'cloudflare'>, ownD1Name: string = m.cloudflare.d1Name): string | null {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, 'utf8');
  let config: { name?: unknown; d1_databases?: { database_name?: unknown }[]; hyperdrive?: { binding?: unknown; id?: unknown }[] };
  try {
    config = JSON.parse(text.replace(/^\/\/.*\n/u, '')) as typeof config;
  } catch {
    return null;
  }
  const db = config.d1_databases?.[0]?.database_name;
  // The env's own database, the one this config points at, or a rehearsal copy (the Worker name is the env's either way).
  const sameDatabase = db === m.cloudflare.d1Name || db === ownD1Name || (typeof db === 'string' && db.includes('rehearsal'));
  if (config.name !== m.cloudflare.workerName || !sameDatabase) return null;
  const id = config.hyperdrive?.find((h) => h.binding === 'USAGE_DB')?.id;
  return typeof id === 'string' && HYPERDRIVE_ID_RE.test(id) ? id : null;
}

/** The usage Hyperdrive id a config gets: the flag's (`off`: none), else the existing file's (existingUsageHyperdriveId). */
export function resolvedUsageHyperdriveId(path: string, m: Pick<Manifest, 'cloudflare'>, usageArg: string | undefined, ownD1Name?: string): string | null {
  return usageArg === 'off' ? null : (usageArg ?? existingUsageHyperdriveId(path, m, ownD1Name));
}

/**
 * Writes <dir>/wrangler.jsonc for the env. `usageArg`: a Hyperdrive id, `off` (no binding), or undefined (keep the
 * existing file's, for the same Worker and database).
 */
export function writeWranglerConfig(manifest: Manifest, d1Arg: string | undefined, dir: string = apiDir, usageArg?: string, sponsorDelegates?: PinnedSponsorDelegates, ownD1Name?: string, issuerBinding = false): { path: string; d1Id: string; usageHyperdriveId: string | null } {
  const path = join(dir, 'wrangler.jsonc');
  const d1Id = d1Arg ?? existingD1Id(path, manifest.cloudflare.d1Name) ?? LOCAL_D1_ID;
  const usageHyperdriveId = resolvedUsageHyperdriveId(path, manifest, usageArg, ownD1Name);
  const header = `// Generated by apps/api/scripts/gen-wrangler.ts from envs/${manifest.name}.json: edit the manifest, not this file.\n`;
  writeFileSync(path, header + JSON.stringify(wranglerConfig(manifest, d1Id, { usageHyperdriveId: usageHyperdriveId ?? undefined, ...(sponsorDelegates ? { sponsorDelegates } : {}), ...(issuerBinding ? { issuerBinding } : {}) }), null, 2) + '\n');
  return { path, d1Id, usageHyperdriveId };
}

/**
 * `root`/`dir` override the repo root (for .secrets/) and the output directory; `loadManifest` the manifest (tests);
 * `sponsorDelegates` the pinned delegate table an `evm.sponsor` block is checked against (evmSponsorVars), and
 * `permit2Pins` the pinned Permit2 code hashes an `evm.preview` block is (pages-wrangler evmPreviewGenProblem), with
 * `permit2Awaiting` the pins still awaiting the Tech Lead's re-derive; the CLI (`cli`) passes core's SPONSOR_DELEGATES,
 * PERMIT2_CODE_HASHES and PERMIT2_PINS_AWAITING_TECH_LEAD.
 */
export function main(argv: string[], opts: { root?: string; dir?: string; loadManifest?: (name: string) => Manifest; sponsorDelegates?: PinnedSponsorDelegates; permit2Pins?: Readonly<Record<number, string>>; permit2Awaiting?: readonly number[] } = {}): void {
  const valueFlags = ['--d1-id', '--d1-name', '--usage-hyperdrive-id'];
  const envName = argv.find((a, i) => !a.startsWith('--') && !valueFlags.includes(argv[i - 1] ?? ''));
  if (!envName) {
    console.error('usage: gen-wrangler <env> [--d1-id <uuid>] [--d1-name <rehearsal db> --d1-id <uuid>] [--usage-hyperdrive-id <id>|off] [--dev-vars]');
    process.exit(2);
  }
  const usageFlag = argv.indexOf('--usage-hyperdrive-id');
  const usageArg = usageFlag >= 0 ? argv[usageFlag + 1] : undefined;
  if (usageFlag >= 0 && (!usageArg || (usageArg !== 'off' && !HYPERDRIVE_ID_RE.test(usageArg)))) {
    throw new Error('--usage-hyperdrive-id needs the writer Hyperdrive config id (32 hex characters: the row named usage.writerHyperdrive in `corepack pnpm --dir apps/api exec wrangler hyperdrive list`) or `off`');
  }
  const idFlag = argv.indexOf('--d1-id');
  const d1Arg = idFlag >= 0 ? argv[idFlag + 1] : undefined;
  if (idFlag >= 0 && (!d1Arg || !/^[0-9a-f-]{36}$/u.test(d1Arg))) throw new Error('--d1-id needs a D1 database uuid');

  const nameFlag = argv.indexOf('--d1-name');
  const d1Name = nameFlag >= 0 ? argv[nameFlag + 1] : undefined;
  if (nameFlag >= 0 && (!d1Name || !/^[a-z0-9-]{1,64}$/u.test(d1Name) || !d1Name.includes('rehearsal'))) {
    throw new Error('--d1-name is for rehearsal databases: a D1 name containing "rehearsal"');
  }
  if (d1Name && !d1Arg) throw new Error("--d1-name needs --d1-id (the scratch database's uuid)");
  const loaded = (opts.loadManifest ?? loadEnv)(envName);
  const manifest: Manifest = d1Name ? { ...loaded, cloudflare: { ...loaded.cloudflare, d1Name } } : loaded;
  // An env with a usage ledger (`usage` in its manifest) never gets a config without its USAGE_DB binding by accident
  // (D924): with no id from the flag or the existing file, gen refuses unless told `off`, before writing anything.
  const outDir = opts.dir ?? apiDir;
  const usageHyperdriveId0 = resolvedUsageHyperdriveId(join(outDir, 'wrangler.jsonc'), manifest, usageArg, loaded.cloudflare.d1Name);
  if (loaded.usage && !isLocalEnv(loaded.name) && usageHyperdriveId0 === null && usageArg !== 'off') {
    throw new Error(
      `envs/${loaded.name}.json has a usage ledger (usage.writerHyperdrive ${loaded.usage.writerHyperdrive}), but no writer Hyperdrive id is known for this config: pass --usage-hyperdrive-id <writer id>: the id of the config named ${loaded.usage.writerHyperdrive} (never ${loaded.usage.adminHyperdrive}) in \`corepack pnpm --dir apps/api exec wrangler hyperdrive list\` (read-only), or --usage-hyperdrive-id off to write it with usage capture off. Nothing written.`,
    );
  }
  if (d1Name) console.log(rehearsalLine(loaded.name, d1Name));
  // The page Workers first: they refuse more envs (workers.dev outside dev envs), and a refusal then writes nothing.
  const pages = writePagesWranglerConfigs(manifest, COMPATIBILITY_DATE, opts.dir, { ...(opts.permit2Pins ? { permit2Pins: opts.permit2Pins } : {}), ...(opts.permit2Awaiting ? { permit2Awaiting: opts.permit2Awaiting } : {}) });
  const { path, d1Id, usageHyperdriveId } = writeWranglerConfig(manifest, d1Arg, opts.dir, usageArg, opts.sponsorDelegates, loaded.cloudflare.d1Name, argv.includes('--issuer-binding'));
  console.log(`wrote ${path} (env ${manifest.name}, worker ${manifest.cloudflare.workerName}${d1Id === LOCAL_D1_ID ? LOCAL_D1_PLACEHOLDER : ''})`);
  console.log(usageCaptureLine(usageHyperdriveId));
  // D1069: say so when the API is bound to the issuer (removal notices); nothing is printed without it.
  if (issuerBindingOf(manifest, argv.includes('--issuer-binding'))) console.log(`email issuer binding: EMAIL_ISSUER → ${manifest.emailIssuer!.cloudflare.workerName} (passkey removal notices${manifest.passkey ? '; from the manifest\'s passkey block' : '; --issuer-binding'})`);
  for (const p of pages) console.log(`wrote ${p}`);

  if (argv.includes('--dev-vars')) {
    const { path: devVars, count } = writeDevVars(manifest.name, opts.root, opts.dir, manifest);
    console.log(`wrote ${devVars} (${count} secret(s), values not shown)`);
  }
}

/**
 * The command line: `main` with core's pinned delegate table (`@hana-id/core/evm-sponsor` SPONSOR_DELEGATES) and its
 * pinned Permit2 code hashes (`@hana-id/core/evm-preview/permit2-pins` PERMIT2_CODE_HASHES, D1076), loaded here rather than at
 * module load because vitest.config.ts imports this file under Node's own type stripping, which core's sources don't
 * support.
 */
export async function cli(argv: string[], opts: Omit<Parameters<typeof main>[1] & object, 'sponsorDelegates' | 'permit2Pins' | 'permit2Awaiting'> = {}): Promise<void> {
  const { SPONSOR_DELEGATES } = await import('@hana-id/core/evm-sponsor');
  const { PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD } = await import('@hana-id/core/evm-preview/permit2-pins');
  main(argv, { ...opts, sponsorDelegates: SPONSOR_DELEGATES, permit2Pins: PERMIT2_CODE_HASHES, permit2Awaiting: PERMIT2_PINS_AWAITING_TECH_LEAD });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await cli(process.argv.slice(2));
