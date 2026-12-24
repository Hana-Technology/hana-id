import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { duplicateJsonKey } from './json-duplicates.ts';
import { type Manifest, manifestSchema } from './schema.ts';

export { duplicateJsonKey } from './json-duplicates.ts';
export { parseRemovalAlarm, REMOVAL_ALARM_MAINNET, REMOVAL_ALARM_MAX_LEVEL, REMOVAL_ALARM_TESTNET, REMOVAL_ALARM_WINDOWS, removalAlarmDefaults, removalAlarmProblems, type RemovalAlarmLevels, type RemovalAlarmWindow, type RemovalWindowLevels } from './removal-alarm.ts';

export { apiRpcFallbacksOf, ckdSourceOperatorProblems, DO_LOCATION_HINTS, endpointUrlProblem, MAX_API_RPC_FALLBACKS, MAX_RPC_FALLBACK_SPARES, nearHostProblem, rpcFallbackSpareProblems, MAX_CKD_SOURCE_OPERATORS, MAX_OPERATOR_NAME, type Manifest, manifestSchema, MIN_CKD_SOURCES, nearOperatorProblems, nearRelaySchema, operatorConflictProblems, nearSchema, operatorKey, PAGER_PROVIDERS, longSessionsDevEnvProblem, longSessionsProblem, partnerLabelsProblem, approvalWindowProblems, passkeyEmailIssuerProblem, passkeyProblems, TEST_PUBLISHABLE_KEY_RE, deployConfirmationsOf, deployConfirmationsProblem } from './schema.ts';
export {
  checksumEvmAddress,
  EVM_SPONSOR_BOUNDS,
  evmSponsorChainSchema,
  evmSponsorDelegateProblems,
  evmSponsorPageChains,
  evmSponsorProblems,
  evmSponsorSchema,
  evmSponsorTargetSchema,
  FORBIDDEN_SPONSOR_KEYS,
  isSponsorLoopbackHost,
  sponsorCalldataProblem,
  sponsorDecimalUnits,
  sponsorRpcUrlProblem,
  LOCAL_EVM_CHAIN_IDS,
  OP_STACK_TEST_CHAIN_IDS,
  SPONSOR_TEST_EVM_CHAIN_IDS,
  type EvmSponsor,
  type EvmSponsorChain,
  type EvmSponsorProblem,
  type PinnedSponsorDelegates,
} from './evm-sponsor.ts';
export {
  evmMainnetPreviewPinProblems,
  evmMainnetPreviewProblems,
  evmMainnetSchema,
  evmPreviewChainSchema,
  PREVIEW_MAINNET_DEMO_EVM_CHAIN_IDS,
  type EvmMainnet,
  evmPreviewDevEnvProblem,
  evmPreviewOrigins,
  evmPreviewPageChains,
  evmPreviewPinProblems,
  evmPreviewProblems,
  evmPreviewSchema,
  evmSchema,
  PREVIEW_TEST_EVM_CHAIN_IDS,
  type EvmPreview,
  type EvmPreviewProblem,
} from './evm-preview.ts';
export { SUI_GRAPHQL_PATH, suiDevEnvProblem, suiEndpoints, suiGraphqlUrlProblem, suiMainnetEndpoints, suiMainnetSchema, suiOrigins, suiPreviewOrigins, suiPreviewSchema, suiPreviewUrlProblem, suiProblems, suiRules, suiSchema, type SuiBlock, type SuiMainnet, type SuiPreview, type SuiProblem } from './sui.ts';
export { isSolanaMainnetDemoEnv, solanaDevEnvProblem, solanaEndpoints, solanaMainnetEndpoints, solanaMainnetPreviewSchema, solanaMainnetSchema, solanaOrigins, solanaPreviewOrigins, solanaPreviewSchema, solanaPreviewUrlProblem, solanaProblems, solanaRules, solanaSchema, type SolanaBlock, type SolanaMainnet, type SolanaMainnetPreview, type SolanaPreview, type SolanaProblem } from './solana.ts';
export {
  accessSessionDurationOf,
  accessSessionDurationProblem,
  appChangeDelayProblems,
  DASHBOARD_BLOCKS,
  DEFAULT_ACCESS_SESSION_DURATION,
  DEFAULT_OPS_EVERY_MINUTES,
  emailFromProblem,
  hanaOwnOrigins,
  MAX_APP_CHANGE_DELAY_MS,
  MIN_APP_CHANGE_DELAY_MS,
  PRODUCTION_APP_CHANGE_DELAY_MS,
  neonPlanSchema,
  neonPlanVar,
  OWNER_ORIGIN_ADDS,
  type OwnerOriginAdds,
  ownerOriginAddsProblem,
  opsEveryMinutesOf,
  opsEveryMinutesProblem,
  usersScreenProblem,
} from './dashboard.ts';
export {
  EMAIL_ISSUER_SECRET_FILES,
  EMAIL_KEY_MAX_BITS,
  EMAIL_KEY_MIN_BITS,
  EMAIL_SENDERS,
  emailIssuerFor,
  emailIssuerSchema,
  emailIssuerUrl,
  emailJwksUrl,
  emailPublicKeySchema,
  workersDevIssuerUrl,
  rsaJwkThumbprint,
  rsaModulusBits,
  type EmailIssuerConfig,
  type EmailPublicKey,
} from './email-issuer.ts';
export { IDENTITY_SECRET_FILES, identitySealKeyId, KMS_KEY_ARN_RE, KMS_KEY_ROLES, identityIssuerFor, identityPublicKeySchema, identityTokenSchema, kmsArnParts, p256Thumbprint, type AwsKmsSignerConfig, type IdentityPublicKey, type IdentityTokenConfig, type KmsKeyRole } from './identity.ts';
export { ACCOUNT_ID_VARIABLES, accountIdEnv, accountIdFields, CLOUDFLARE_ACCOUNT_ID_RE, customDomainPlacement } from './cloudflare.ts';
export { dnsNameProblem, ENV_ALERT_LABELS, type EnvAlertLabel, envAlertLabel, hanaOriginProblem, isDevEnv, isLocalEnv, isLoopbackHost, LOCALHOST_WILDCARD, partnerOriginProblem, privateSuffixOf, siteOf } from './origins.ts';
export {
  type DelayValues,
  governanceDelayProblems,
  MAINNET_GOVERNANCE_DELAY_MS,
  MIN_GOVERNANCE_DELAY_MS,
  MIN_ISSUER_KEY_DELAY_MS,
  TX_LANDING_MS,
  WATCHDOG_INTERVAL_MS,
} from './delays.ts';

/** Repo root (packages/env/src → ../../..). */
export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export function manifestPath(name: string): string {
  if (!/^[a-z0-9-]+$/u.test(name)) throw new Error(`Invalid environment name: ${name}`);
  return join(repoRoot, 'envs', `${name}.json`);
}

/** Reads and validates envs/<name>.json (`parseManifest`). */
export function loadEnv(name: string): Manifest {
  return parseManifest(name, readFileSync(manifestPath(name), 'utf8'));
}

/**
 * D935: the env name the apps' fixed test manifests use (TEST_MANIFEST in each gen-wrangler), with which alone the API's
 * rate limiter lifts its clamp on callers' times (`LIMITER_TRUST_CALLER_CLOCK`, set only by the API's vitest config).
 * The schema accepts it (those test manifests are parsed by it in their own tests); a file in `envs/` may not use it.
 */
export const TEST_ENV_NAME = 'sandbox-test';

/** Validates the text of envs/<name>.json: valid JSON with no key twice in one object (D904), then the schema. */
export function parseManifest(name: string, text: string): Manifest {
  const raw: unknown = JSON.parse(text);
  const duplicate = duplicateJsonKey(text);
  if (duplicate !== null) throw new Error(`envs/${name}.json has a key twice in one object (${duplicate}): JSON keeps only the last, which a reader of the file may not see`);
  const manifest = manifestSchema.parse(raw);
  if (manifest.name !== name) throw new Error(`Manifest ${name}.json declares name "${manifest.name}"`);
  if (manifest.name === TEST_ENV_NAME) throw new Error(`envs/${name}.json: the name ${TEST_ENV_NAME} is reserved for the tests (the rate limiter's test-only clock); use another`);
  return manifest;
}
