import type { EvmRelayer } from './evm-relayer.ts';
import type { LoginRelay } from './login-relay.ts';
import type { RateLimiter } from './rate-limiter.ts';
import type { RelayerKey } from './relayer-key.ts';

/** Worker bindings. Vars come from the manifest (scripts/gen-wrangler.ts); secrets via `wrangler secret put`. */
export interface Env {
  /** NEAR JSON-RPC endpoint: the first the API asks (near/rpc.ts rpcEndpoints). */
  NEAR_RPC: string;
  /**
   * Manifest `rpcFallback`, when set: the vault reads from it when NEAR_RPC fails, so the vault page's CSP
   * `connect-src` lists it too. The API's own fallbacks are NEAR_RPC_FALLBACKS.
   */
  NEAR_RPC_FALLBACK?: string;
  /**
   * Manifest `rpcFallbackSpares`, when set (a JSON array of URLs): the second NEAR providers the vault asks after
   * NEAR_RPC_FALLBACK when it fails a two-provider read, so the vault page's CSP `connect-src` lists them too. The
   * API itself never reads them.
   */
  NEAR_RPC_FALLBACK_SPARES?: string;
  /**
   * The API's own NEAR RPC fallbacks, in order after NEAR_RPC (D435): a JSON array of URLs, from the manifest's
   * `apiRpcFallbacks`, or `[rpcFallback]` when that is unset; written only when non-empty. A call moves to the next
   * one only when an endpoint gives no JSON-RPC answer (near/rpc.ts Rpc).
   */
  NEAR_RPC_FALLBACKS?: string;
  /**
   * Journear's shared Google clients as this env's manifest lists them (`sharedGoogleClientIds`): a JSON array of
   * client ids, written only when non-empty (D1040). Read by the wallet lookup alone, and only to decide whether the
   * identity budget may be asked beside the audience's chain reads (fingerprints/lookup.ts `audienceKnownGood`): it
   * never admits a token. Whether a client is shared, and whether the app's scope allows it, is the chain's answer.
   */
  SHARED_GOOGLE_CLIENTS?: string;
  /** hana-signer contract account: the only receiver the relayer ever calls. */
  SIGNER_ACCOUNT: string;
  /** Account whose function-call keys (RELAYER_KEYS, OWNER_RELAYER_KEYS) pay gas. */
  RELAYER_ACCOUNT: string;
  ENV_NAME: string;
  /** MPC contract (manifest `mpc`): a failed receipt on it means the CKD failed after the session was committed. */
  MPC_ACCOUNT: string;
  /** Origin of the vault page (manifest `vaultOrigin`); unset in envs without Hana pages. */
  VAULT_ORIGIN?: string;
  /** Origin of the login, callback, approval and export pages (manifest `authOrigin`). */
  AUTH_ORIGIN?: string;
  /**
   * `"on"`: passkey proofs are accepted at POST /v1/login (passkey/verify.ts; docs/passkey-spec.md piece 5, D972).
   * Anything else, absent included: every passkey proof is refused (`login_method_disabled`) before it is read. No
   * generated or deployed config sets it (scripts/gen-wrangler.ts writes none; a test checks): the contract and the
   * pages passkey sign-in needs are not built, and the manifest's switch comes with a later piece.
   */
  PASSKEYS?: string;
  /**
   * The email issuer Worker (its default entrypoint), bound only in an env with an `emailIssuer` block
   * (scripts/gen-wrangler.ts). Used for one thing: telling the issuer that a passkey's removal was relayed, so it mails
   * the wallet's other email sign-ins (retire.ts `tellIssuer`; POST /v1/email/removal-notice, which answers no request
   * from outside). Absent: no notice is asked for (logged), and the removal itself is not affected.
   */
  EMAIL_ISSUER?: Fetcher;
  /** "1": BLS pairing precheck of the app key on /v1/login and /v1/derive (Workers Paid plan only). Default off. */
  BLS_PRECHECK?: string;
  /** Optional Durable Object location hint for the shared objects (manifest cloudflare.durableObjectLocation). */
  DO_LOCATION_HINT?: string;
  /**
   * D935 (after PR 161's third review): `'1'` lifts the rate limiter's clamp on callers' times, so tests can run objects at
   * simulated future times. Set only by vitest.config.ts, and honoured only with ENV_NAME `sandbox-test` (no manifest is
   * named so; tested). Never in a generated or deployed config.
   */
  LIMITER_TRUST_CALLER_CLOCK?: string;
  /** Secret: session pool. JSON array of `ed25519:...` secret keys (create_session, create_session_and_derive, derive_key, revoke_session and the link methods). */
  RELAYER_KEYS: string;
  /**
   * Optional secret (D436): a CoinGecko API key (Pro, else Demo) for the sandbox mainnet demo's live prices. Sent only in
   * CoinGecko's own header, and only for an app with the demo on, in a dev testnet env. Without it the public API, then
   * the fixed table, are used.
   */
  COINGECKO_API_KEY?: string;
  /** Secret: owner pool. JSON array of `ed25519:...` secret keys, small allowance, used by /v1/owner-actions only. */
  OWNER_RELAYER_KEYS?: string;
  /** Secret: Home pool. JSON array of `ed25519:...` secret keys, one by default, used by POST /v1/home/login only. Without it that endpoint answers 503. */
  HOME_RELAYER_KEYS?: string;
  /**
   * Optional var (manifest `near.relay`, D733): the NEAR meta-transaction relay's account, receiver allowlist and limits
   * as JSON (near/relay-config.ts). Absent or unreadable: POST /v1/near/relay and /v1/near/activate answer 503
   * relayer_unconfigured.
   */
  NEAR_RELAY?: string;
  /**
   * Optional secret (D734): JSON array of `ed25519:...` secret keys, full-access keys of the NEAR relay account (never
   * RELAYER_ACCOUNT's pool keys: a function-call key can't sign a Delegate action). One Durable Object per key.
   */
  NEAR_RELAY_KEYS?: string;
  /**
   * Optional var (manifest `evm.sponsor`, D834): EVM gas sponsorship's relayer address, chains, limits and staff-only
   * allowlist as JSON (evm/sponsor-config.ts). Absent or unreadable: sponsorship is unconfigured (off).
   */
  EVM_SPONSOR?: string;
  /**
   * Optional var (manifest `solana`, Solana phase 1): a JSON array of the devnet providers' origins (and the
   * `solana.mainnet` pair's, M2b), which the vault page's CSP connect-src adds. Absent or unreadable: no Solana origin (the vault's Solana check then can't reach a
   * provider and refuses; nothing else changes).
   */
  SOLANA_RPC_ORIGINS?: string;
  /**
   * Optional var (manifest `solana`, D1099): `"on"` where the env's manifest has the `solana` block (gen-wrangler
   * writes it with SOLANA_RPC_ORIGINS). Anything else, absent included: the API takes no Solana record or export label
   * and doesn't list `solana` in `walletChains` (solana/switch.ts).
   */
  SOLANA_WALLETS?: string;
  /**
   * Optional var (manifest `evm.mainnet.preview` naming Sonic, 146): `"on"` where the env's build signs on Sonic under the
   * staff mainnet demo (gen-wrangler mainnetDemoSonicVars). Anything else, absent included: POST /v1/mainnet-demo/events
   * refuses an event on 146, as on any other mainnet the demo doesn't sign on.
   */
  MAINNET_DEMO_SONIC?: string;
  /**
   * Optional var (manifest `sui`, Sui phase 1): a JSON array of the testnet GraphQL providers' origins (and the
   * `sui.mainnet` gRPC-web pair's, M2b: the name stays), which the vault page's CSP connect-src adds. Absent or unreadable: no Sui origin (the vault's Sui check then can't reach a provider
   * and refuses; nothing else changes).
   */
  SUI_GRAPHQL_ORIGINS?: string;
  /**
   * Optional var (manifest `sui`): `"on"` where the env's manifest has the `sui` block (gen-wrangler writes it with
   * SUI_GRAPHQL_ORIGINS). Anything else, absent included: the API takes no Sui record or export label and doesn't list
   * `sui` in `walletChains` (sui/switch.ts).
   */
  SUI_WALLETS?: string;
  /** Optional secret (D834): JSON array of one `0x`-hex secp256k1 private key, the EVM relayer EOA's (`relayerAddress`). */
  EVM_RELAY_KEYS?: string;
  /**
   * Optional secret (D851): the one trusted RPC endpoint for a sponsored chain's reads (`EVM_SPONSOR_RPC_84532`), a
   * keyed provider URL; without it the manifest's `rpc` is read. https only; never logged (evm/sponsor-chain.ts).
   */
  [evmSponsorRpc: `EVM_SPONSOR_RPC_${number}`]: string | undefined;
  /** The EVM relayer objects (evm-relayer.ts, D851): bound only in an env whose manifest has `evm.sponsor`. */
  EVM_RELAYER?: DurableObjectNamespace<EvmRelayer>;
  /**
   * Var (manifest `removalAlarm`, D1060; `gen` always writes it): the passkey removal burst alarm's levels as JSON
   * (`@hana-id/env/removal-alarm`). Missing or unreadable: the strict mainnet levels (removal-alarm.ts).
   */
  REMOVAL_ALARM?: string;
  /** Optional var (manifest `homeDerivesPerDay`): Home derives allowed per UTC day across the env, 0 for none. Default 500 (home/login.ts). */
  HOME_DERIVES_PER_DAY?: string;
  /**
   * Optional var (manifest `hanaOrgId`): Hana's own org, which a Hana Home derive's usage event is written for when no
   * partner pays for it (home/billing.ts). Without it those events go to the legacy org.
   */
  HANA_ORG_ID?: string;
  /**
   * Optional var: the allowance (decimal yoctoNEAR) the owner-pool keys were added with, when deploy-contract ran with
   * another `--owner-relayer-allowance` than its 0.5 NEAR default: the base of the hourly `owner_allowance_low` check.
   */
  OWNER_POOL_ALLOWANCE_YOCTO?: string;
  /**
   * Secret: the keys-updater key, a function-call key on SIGNER_ACCOUNT that the contract installed with exactly
   * UPDATER_METHODS (set_issuer_key, propose_issuer_key_removal, execute_issuer_key_change; relayer-config.ts).
   */
  KEYS_UPDATER_KEY?: string;
  /** The API's own URL (manifest apiUrl), for the vault page's CSP connect-src. */
  API_URL?: string;
  /** Secret: vault share wrapping key, `<id>:<base64 of 32 bytes>` (vault/kek.ts). Without it the vault endpoints answer 503. */
  VAULT_KEK?: string;
  /** Secret, during a KEK rotation only: the previous VAULT_KEK, read to unwrap and re-wrap older shares. */
  VAULT_KEK_PREVIOUS?: string;
  /**
   * The partner identity token (docs/identity-token-spec.md; manifest `identityToken`, scripts/gen-wrangler.ts): the
   * `iss`, the JWKS (a JSON array of public P-256 JWKs) and the kid of the key that signs. Without them every
   * /v1/identity/* endpoint answers 503 identity_unavailable.
   */
  IDENTITY_ISS?: string;
  IDENTITY_PUBLIC_KEYS?: string;
  IDENTITY_ACTIVE_KID?: string;
  /**
   * Secrets (scripts/identity-key.ts), testnet and local* only: P-256 private JWKs. Whichever has the thumbprint
   * IDENTITY_ACTIVE_KID signs; the other is the standby, already in every partner's JWKS cache.
   */
  IDENTITY_SIGNING_KEY?: string;
  IDENTITY_SIGNING_KEY_STANDBY?: string;
  /**
   * Var: the signer kind (manifest `identityToken.signer.kind`, identity/signers.ts): `worker-secret` (the secrets
   * above) or `aws-kms` (D215). Absent (a config generated before build step 7) means `worker-secret`.
   */
  IDENTITY_SIGNER?: string;
  /** Var, `aws-kms` only: the active key's ARN (`identityToken.signer.keys.active.arn`); its region picks the endpoint. */
  IDENTITY_KMS_KEY_ARN?: string;
  /**
   * Secrets, `aws-kms` only (scripts/identity-key.ts kms-put-aws-key): the access key of the dedicated IAM user whose
   * only permission is kms:Sign on the active key (D215, D219). Never logged.
   */
  IDENTITY_AWS_ACCESS_KEY_ID?: string;
  IDENTITY_AWS_SECRET_ACCESS_KEY?: string;
  /** Secret: the `sub`/`sid` HMAC key, base64 of 32 bytes. Never rotated (a new key changes every user's `sub`). */
  IDENTITY_SUB_KEY?: string;
  /**
   * Email sharing with partners (D411, D438, D439; identity/email.ts; scripts/identity-key.ts `email-keys`). Secrets:
   * IDENTITY_SEAL_KEY (`<id>:<base64 of 32 bytes>`, shared with the email issuer, which seals the verified address for
   * the API), IDENTITY_SEAL_KEY_PREVIOUS during a rotation only (still opened), and EMAIL_CONSENT_KEY (base64 of 32
   * bytes, API only: the consent rows' address MAC). Without them the consent endpoints answer 503
   * email_sharing_unavailable and tokens carry no email. Never logged.
   */
  IDENTITY_SEAL_KEY?: string;
  IDENTITY_SEAL_KEY_PREVIOUS?: string;
  EMAIL_CONSENT_KEY?: string;
  /** Optional var: the global hourly mint ceiling (identity/limits.ts IDENTITY_GLOBAL_PER_HOUR by default). */
  IDENTITY_GLOBAL_HOURLY_MAX?: string;
  /**
   * Batch C (manifest `appChangeDelayMs`, `network`, the Hana origins; scripts/gen-wrangler.ts): the guarded-change
   * delay in ms, the NEAR network, and every Hana origin as a JSON array, which no app may list as its own. A missing or
   * out-of-range delay makes every guarded change refuse with `internal` (guarded/config.ts).
   */
  APP_CHANGE_DELAY_MS?: string;
  /**
   * Manifest `ownerOriginAdds` (scripts/gen-wrangler.ts): `"instant"` puts a web address an owner adds in force once its
   * notice was accepted for every recipient, on testnet only; anything else, a missing value included, is the wait
   * (guarded/config.ts `ownerOriginAdds`).
   */
  OWNER_ORIGIN_ADDS?: string;
  /**
   * D894 (manifest `partnerLabels.enabled`, scripts/gen-wrangler.ts): `"on"` turns partner labels' proposals and their
   * delivery in `GET /v1/app` on; anything else (absent in every deployed env until piece 3 and a go-live step) leaves
   * them off: proposals are refused and `GET /v1/app` has no `partnerLabels` field. Staff blocks and kill switches work
   * either way (they only turn labels off).
   */
  PARTNER_LABELS?: string;
  /**
   * D1008 (manifest `longSessions.enabled`, scripts/gen-wrangler.ts): `"on"` lets this API open and serve sessions of
   * up to 7 days (validate.ts `maxSessionMs`) and lets an app's session length be up to 7 days less 10 minutes
   * (vault/settings.ts `sessionTtlMaxMs`). Anything else (absent in every env until the contract there is layout v6,
   * docs/operations.md "Longer sessions") keeps 24 hours and 23 h 50 min. The tombstone of a dead share is 7 days
   * either way (vault/cron.ts), so the switch is safe to turn on, and off again, at any time.
   */
  LONG_SESSIONS?: string;
  /**
   * Manifest `addGoogleToEmailOnly.enabled` (scripts/gen-wrangler.ts): `"on"` lets Google be added to an email-only app.
   * Anything else (absent in every env until one person gets one wallet whichever way they sign in): refused, in the
   * app's settings and in the owner actions that would let Google into its scope.
   */
  ADD_GOOGLE_TO_EMAIL_ONLY?: string;
  NETWORK?: string;
  REFUSED_ORIGINS?: string;
  /** The logo origin (manifest `files.origin`), from batch C11; unset without the dashboard blocks. */
  FILES_ORIGIN?: string;
  /**
   * Batch C4 (docs/batch-c-spec.md "Usage capture"): the usage ledger's writer, a Hyperdrive config (role
   * `usage_writer`, which may only call `usage.record_event`, `usage.record_identity_tokens`, `usage.record_email_counts` and `usage.ensure_partitions`) bound by
   * `gen --usage-hyperdrive-id`. Optional: without it capture is off and every endpoint answers as before.
   */
  USAGE_DB?: Hyperdrive;
  /**
   * D872: the usage ledger's Neon plan when it has a monthly compute allowance (the free plan), JSON
   * `{computeHoursPerMonth, computeUnits}` from the manifest's `usage.neonPlan`. With it every ledger connection is noted
   * in D1 (`neon_compute`, usage/neon-compute.ts) and `neon_compute_high` is raised at 70% and 90% of the estimate;
   * without it nothing is noted.
   */
  NEON_PLAN?: string;
  /**
   * Secret (`usage-setup <env> user-id-key`): the uid key, base64 of 32 bytes (docs/batch-c-spec.md "uid"). Without
   * it events carry no uid (MAU and new users go uncounted). Never logged, never rotated within a contract term.
   */
  USER_ID_KEY?: string;
  /**
   * Secret (instant sign-in, D982; `.secrets/<env>/fingerprint-salt-key`, uploaded with `env-secrets <env> --secret
   * FINGERPRINT_SALT_KEY --yes`): base64 of 32 bytes, the key every fingerprint salt is worked out from
   * (fingerprints/salt.ts). Without it no fingerprint row is written. Never logged, never replaced.
   */
  FINGERPRINT_SALT_KEY?: string;
  /**
   * Email login (manifest `emailIssuer`, scripts/gen-wrangler.ts): the email tokens' `iss` and the issuer's public keys
   * (a JSON array of public RSA JWKs, the JWKS the issuer serves, D196). Without them every email token is refused
   * (`unsupported_issuer`); Google logins are unaffected.
   */
  EMAIL_ISS?: string;
  EMAIL_PUBLIC_KEYS?: string;
  /**
   * The email issuer's URL (manifest `emailIssuer.url`, else `apiUrl`; D230): the vault page's CSP `connect-src` adds
   * its origin, since the vault calls the issuer's google-match (build plan batch 8b). Absent without an issuer.
   */
  EMAIL_ISSUER_URL?: string;
  /**
   * The build id (D384, build.ts): set only by the `deploy` script (`wrangler deploy --var HANA_BUILD:<id>`), never by
   * `gen`; reported by GET /v1/health as `build`. Absent: deployed without the script.
   */
  HANA_BUILD?: string;
  /** Optional per-method gas overrides in Tgas (see gas.ts), e.g. GAS_DERIVE_KEY_TGAS. */
  [gasOverride: `GAS_${string}_TGAS`]: string | undefined;
  DB: D1Database;
  RELAYER_KEY: DurableObjectNamespace<RelayerKey>;
  RATE_LIMITER: DurableObjectNamespace<RateLimiter>;
  LOGIN_RELAY: DurableObjectNamespace<LoginRelay>;
  /** Rate Limiting bindings (vault/limits.ts, D95): the vault's per-IP and per-share flood limits, counted per location. */
  VAULT_IP_LIMIT: RateLimit;
  VAULT_SHARE_LIMIT: RateLimit;
  /** POST /v1/vault/share-status's per-IP ceiling and per-share window (vault/limits.ts, D690). */
  VAULT_STATUS_IP_LIMIT: RateLimit;
  VAULT_STATUS_SHARE_LIMIT: RateLimit;
  /** POST /v1/identity/token's per-session-key flood limit (identity/limits.ts). */
  IDENTITY_SESSION_LIMIT: RateLimit;
  /** POST /v1/identity/token's per-account-root flood limit (identity/limits.ts, D176). */
  IDENTITY_ROOT_LIMIT: RateLimit;
  /**
   * The platform API's per-IP flood brake, every `/v1/platform…` request before anything else (platform/ip-limit.ts,
   * D943), and the self-revoke's own allowance once the brake refuses one.
   */
  PLATFORM_IP_LIMIT: RateLimit;
  PLATFORM_REVOKE_IP_LIMIT: RateLimit;
}
