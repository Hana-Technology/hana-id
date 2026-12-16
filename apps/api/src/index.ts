// Hana ID API: relays hana-signer calls for registered apps (Cloudflare Worker + Durable Objects + D1).
import type { Env } from './env.ts';
import { type AppEndpoint, APP_CONFIG_ENDPOINT, APP_ENDPOINTS, appPreflight, handleAppConfig, handleAppEndpoint, handleHealth, handleOwnerAction, openPreflight } from './handlers.ts';
import { GOVERNANCE_ENDPOINT, handleGovernance } from './governance-status.ts';
import { json } from './http.ts';
import { detectDrift } from './changes/drift.ts';
import { labelsMaintenance } from './labels/cron.ts';
import { platformKeysMaintenance } from './platform/cron.ts';
import { handlePlatform, isPlatformPath } from './platform/request.ts';
import { detectLabelDrift } from './labels/drift.ts';
import { WALLET_RECORD_ENDPOINT, handleWalletRecord } from './directory/record.ts';
import { MAINNET_DEMO_EVENTS_ENDPOINT, handleMainnetDemoEvent } from './mainnet-demo.ts';
import { NEAR_ACTIVATE_ENDPOINT, NEAR_RELAY_ENDPOINT, handleNearActivate, handleNearRelay } from './near/relay.ts';
import { checkNearRelayFunds } from './near/relay-funds.ts';
import { nearBillingMaintenance } from './near/relay-billing.ts';
import { EVM_SPONSOR_PREPARE_ENDPOINT, EVM_SPONSOR_SEND_ENDPOINT, EVM_SPONSOR_STATUS_ENDPOINT, checkEvmSponsorRelay, handleEvmSponsorPrepare, handleEvmSponsorSend } from './evm/sponsor.ts';
import { handleEvmSponsorStatus } from './evm/sponsor-status.ts';
import { guardedChangesMaintenance } from './guarded/cron.ts';
import { HOME_APPS_ENDPOINT, handleHomeApps } from './home/apps.ts';
import { HOME_CONFIG_ENDPOINT, handleHomeConfig } from './home/config.ts';
import { HOME_DEVICES_ENDPOINT, handleHomeDevices } from './home/devices.ts';
import { handleHomeRevoke, isHomeRevokeEndpoint } from './home/revoke.ts';
import { HOME_LOGIN_ENDPOINT, handleHomeLogin } from './home/login.ts';
import { HOME_LINK_CANCEL_ENDPOINT, handleHomeLinkCancel } from './home/link-cancel.ts';
import { HOME_MISMATCH_ENDPOINT, handleHomeMismatch } from './home/mismatch.ts';
import { HOME_FINGERPRINT_WITHDRAW_ENDPOINT, handleHomeFingerprintWithdraw } from './home/fingerprint-withdraw.ts';
import { FINGERPRINT_CONFIRM_ENDPOINT, handleFingerprintConfirm } from './fingerprints/confirm.ts';
import { FINGERPRINT_WRITE_ENDPOINT, handleFingerprintWrite } from './fingerprints/write.ts';
import { EARLY_DISCARDED_ENDPOINT, handleEarlyDiscarded } from './fingerprints/discarded.ts';
import { FINGERPRINT_UNVERIFIED_ENDPOINT, handleFingerprintUnverified } from './fingerprints/unverified.ts';
import { checkRecordVolume } from './fingerprints/volume.ts';
import { WALLET_LOOKUP_ENDPOINT, handleWalletLookup } from './fingerprints/lookup.ts';
import { pruneFingerprintLogs, pruneLogLine } from './fingerprints/store.ts';
import { FINGERPRINT_WITHDRAW_ENDPOINT, handleFingerprintWithdraw } from './fingerprints/withdraw.ts';
import { HOME_NAME_SHARING_ENDPOINT, HOME_PROFILE_ENDPOINT, handleHomeNameSharing, handleHomeProfileGet, handleHomeProfileSet } from './home/profile.ts';
import { homePreflight } from './home/identity.ts';
import { syncIssuerKeys } from './issuer-keys.ts';
import { identityMaintenance } from './identity/maintenance.ts';
import { IDENTITY_PUBLIC_ENDPOINTS, handleIdentityPublic } from './identity/public.ts';
import { IDENTITY_TOKEN_ENDPOINT, handleIdentityToken } from './identity/token.ts';
import { EMAIL_CONSENT_ENDPOINTS, authPreflight, handleEmailConsent, isEmailConsentEndpoint } from './identity/email.ts';
import { log } from './log.ts';
import { checkOwnerPoolAllowance } from './owner-pool.ts';
import { LOGIN_ENDPOINT, handleLogin } from './login.ts';
// Evaluated for its effect at startup: the first ES256 check, where passkey sign-in is on (passkey/warm.ts).
import './passkey/warm.ts';
import { handleLoginRelay, isLoginRelayPath, loggedEndpoint } from './login-relay.ts';
import { LINK_ENDPOINTS, type LinkEndpoint, handleLinkEndpoint } from './links.ts';
import { HOME_LINK_RETIRE_ENDPOINT, HOME_RETIRE_ENDPOINTS, RETIRE_ENDPOINTS, type RetireEndpoint, handleHomeRetire, handleHomeRetireCancel, handleRetireEndpoint, removalOn } from './retire.ts';
import { syncEmailUsage } from './usage/email-sync.ts';
import { syncIdentityUsage } from './usage/identity-sync.ts';
import { checkRollupStale, rollupUsage } from './usage/rollup.ts';
import { ensureUsagePartitions } from './usage/partitions.ts';
import { vaultMaintenance } from './vault/cron.ts';
import { refreshSessionsFloor } from './vault/floor.ts';
import { pruneLatePasskeyOutcomes, settleLatePasskeyOutcomes } from './passkey/late.ts';
import { handleVaultConsent, isConsentEndpoint } from './vault/consents.ts';
import { handleVaultEndpoint, isVaultEndpoint, vaultPreflight } from './vault/endpoints.ts';
import { SHARE_STATUS_ENDPOINT, handleShareStatus } from './vault/share-status.ts';
import { BASE_CSP, handleVaultPage, isVaultPageRequest } from './vault/page.ts';
import { CRON_TRIGGER, isBillingRun, isRollupStaleRun, isHourlyRun, isLateOutcomesRun, isQuarterHourRun, isSafetyRun, isUsageRun } from './cron-schedule.ts';

export { LoginRelay } from './login-relay.ts';
// The EVM relayer (D851): exported in every env, bound (with its migration) only where the manifest has evm.sponsor.
export { EvmRelayer } from './evm-relayer.ts';
// Batch C's RPC entrypoints (no route: bound by the console and the admin Worker only, docs/batch-c-spec.md "RPC"),
// and the email issuer's read-only app lookups (no route: bound by the issuer only, D434).
export { AdminRpc } from './rpc/admin.ts';
export { ConsoleRpc } from './rpc/console.ts';
export { IssuerRpc } from './rpc/issuer.ts';
export { RateLimiter } from './rate-limiter.ts';
export { RelayerKey } from './relayer-key.ts';
export type { Env } from './env.ts';

const ID_RE = /^[A-Za-z0-9-]{1,64}$/u;

/**
 * The cron fires every minute (one trigger from gen-wrangler.ts, `* * * * *`: the free plan allows 5 per account, and
 * this is still one; D1077). Every run refreshes the owner's "end every session" floor from the chain
 * (vault/floor.ts `refreshSessionsFloor`). The other jobs are spread over the hour's minutes so no run passes the
 * free plan's 50 outside calls (D1141; cron-schedule.ts has the table and each job's cap, test/cron-budget.test.ts the
 * recount): at :00, :15, :30 and :45 the Google JWKS sync with hana-signer (proposals and matured executions,
 * issuer-keys.ts; the governance spec's P = 15 min); at :01, :16, :31 and :46 the NEAR relay's billing and EVM
 * sponsorship's relay check; at :01 the usage ledger (its monthly partitions 12 months ahead, the recent identity
 * token and email counts, usage/*.ts); at :05 the owner pool's allowance (owner-pool.ts) and the NEAR relay account's
 * balance (near/relay-funds.ts), neither ever failing the run; at :10 the hourly jobs that read only D1 (vault
 * maintenance, the identity token's counts past their retention, guarded changes' activations and expiries
 * (guarded/cron.ts), drift detection (changes/drift.ts), partner labels, platform keys, instant sign-in's prune and
 * record count) and the late-outcome queue's prune; every other minute the passkey relay outcomes nobody heard
 * (passkey/late.ts, D1097).
 */
// Only functions and classes may be exported here: workerd treats every named export of a Worker's entry as an
// entrypoint and refuses to load one that is a plain value (a service binding to this Worker then fails to start).
export { isBillingRun, isHourlyRun, isLateOutcomesRun, isQuarterHourRun, isSafetyRun, isUsageRun } from './cron-schedule.ts';

/** The router's own JSON errors (404, 405, 500), with `x-request-id` like every handled response. */
function routeError(status: number, code: string, error: string, requestId: string, extra: Record<string, string> = {}): Response {
  return json(status, { error, code, requestId }, { 'x-request-id': requestId, ...extra });
}

function newRequestId(request: Request): string {
  const ray = request.headers.get('cf-ray');
  return ray && ID_RE.test(ray) ? ray : crypto.randomUUID();
}

/**
 * A Hana page origin (`VAULT_ORIGIN`, `AUTH_ORIGIN`) in the request URL. Those origins serve only their pages
 * (docs/batch-b-spec.md "Origins and pages"), so here they get `/vault` (vault origin) and nothing else: never the
 * API, which would otherwise be same-origin with the vault's storage.
 */
function onHanaPageOrigin(url: URL, env: Env): boolean {
  return (!!env.VAULT_ORIGIN && url.origin === env.VAULT_ORIGIN) || (!!env.AUTH_ORIGIN && url.origin === env.AUTH_ORIGIN);
}

/** 404 on a Hana page origin, with the page Workers' headers: nothing to run, frame or sniff. */
function pageOriginNotFound(head: boolean, requestId: string): Response {
  return new Response(head ? null : 'Not found\n', {
    status: 404,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-security-policy': [...BASE_CSP, "frame-ancestors 'none'"].join('; '),
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-request-id': requestId,
    },
  });
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const requestId = newRequestId(request);
    const url = new URL(request.url);
    const { pathname } = url;
    try {
      if (isVaultPageRequest(request, env)) {
        if (request.method === 'GET' || request.method === 'HEAD') return await handleVaultPage(request, env, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'GET, HEAD' });
      }
      if (onHanaPageOrigin(url, env)) return pageOriginNotFound(request.method === 'HEAD', requestId);
      if (pathname === '/v1/health') {
        if (request.method === 'GET' || request.method === 'HEAD') return handleHealth(env, requestId);
        if (request.method === 'OPTIONS') return openPreflight();
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'GET' });
      }
      // D927: a network's backend, signed with its platform key (docs/partner-platform-spec.md A3); never a browser (no
      // CORS, a request with an Origin is refused). Every method and path under the prefix is the platform's to answer.
      if (isPlatformPath(pathname)) return await handlePlatform(request, url, env, requestId, ctx);
      if (pathname === GOVERNANCE_ENDPOINT) {
        if (request.method === 'GET' || request.method === 'HEAD') return await handleGovernance(request, env, requestId);
        if (request.method === 'OPTIONS') return openPreflight();
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'GET' });
      }
      if (pathname === APP_CONFIG_ENDPOINT) {
        if (request.method === 'OPTIONS') return await appPreflight(request, env);
        if (request.method === 'GET') return await handleAppConfig(request, env, requestId, ctx);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'GET, OPTIONS' });
      }
      if (APP_ENDPOINTS.includes(pathname)) {
        if (request.method === 'OPTIONS') return await appPreflight(request, env);
        if (request.method === 'POST') return await handleAppEndpoint(request, env, pathname as AppEndpoint, requestId, ctx);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === LOGIN_ENDPOINT) {
        if (request.method === 'OPTIONS') return await appPreflight(request, env);
        if (request.method === 'POST') return await handleLogin(request, env, requestId, ctx);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (RETIRE_ENDPOINTS.includes(pathname) || HOME_RETIRE_ENDPOINTS.includes(pathname)) {
        // Removing a passkey (retire.ts): these paths exist only with `PASSKEYS` on and a contract of layout v7.
        // Otherwise nothing here answers and the request falls through to the unknown path's 404 below, for every
        // method, exactly as before the routes were written.
        let on: boolean;
        try {
          on = await removalOn(env);
        } catch {
          return routeError(502, 'near_unavailable', 'Could not read the contract settings', requestId);
        }
        if (on) {
          const home = HOME_RETIRE_ENDPOINTS.includes(pathname);
          if (request.method === 'OPTIONS') return home ? homePreflight(request, env) : await appPreflight(request, env);
          // Home's request (D1042) and Home's cancel each have a handler of their own; the app's two share one.
          if (request.method === 'POST' && pathname === HOME_LINK_RETIRE_ENDPOINT) return await handleHomeRetire(request, env, requestId, ctx);
          if (request.method === 'POST') return home ? await handleHomeRetireCancel(request, env, requestId, ctx) : await handleRetireEndpoint(request, env, pathname as RetireEndpoint, requestId, ctx);
          return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
        }
      }
      if (LINK_ENDPOINTS.includes(pathname)) {
        if (request.method === 'OPTIONS') return await appPreflight(request, env);
        if (request.method === 'POST') return await handleLinkEndpoint(request, env, pathname as LinkEndpoint, requestId, ctx);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (isLoginRelayPath(pathname)) return await handleLoginRelay(request, env, requestId);
      if (isVaultEndpoint(pathname)) {
        if (request.method === 'OPTIONS') return vaultPreflight(request, env);
        if (request.method === 'POST') return await handleVaultEndpoint(request, env, pathname, requestId, ctx);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === SHARE_STATUS_ENDPOINT) {
        // Vault only, like /v1/vault/* (D690: the share's status, for an open tab signed out from Hana Home).
        if (request.method === 'OPTIONS') return vaultPreflight(request, env);
        if (request.method === 'POST') return await handleShareStatus(request, env, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (isConsentEndpoint(pathname)) {
        // Vault only, like /v1/vault/* (Hana Home H4: the server's record of auto-approve consents).
        if (request.method === 'OPTIONS') return vaultPreflight(request, env);
        if (request.method === 'POST') return await handleVaultConsent(request, env, pathname, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === IDENTITY_TOKEN_ENDPOINT) {
        // Vault only, like /v1/vault/* (same preflight: Origin must be VAULT_ORIGIN).
        if (request.method === 'OPTIONS') return vaultPreflight(request, env);
        if (request.method === 'POST') return await handleIdentityToken(request, env, requestId, ctx);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (isEmailConsentEndpoint(pathname)) {
        // D411: the vault's consent calls (vault only, like the mint) and the auth popup's preview (AUTH_ORIGIN only).
        if (request.method === 'OPTIONS') return pathname === EMAIL_CONSENT_ENDPOINTS.preview ? authPreflight(request, env) : vaultPreflight(request, env);
        if (request.method === 'POST') return await handleEmailConsent(request, env, pathname, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === WALLET_RECORD_ENDPOINT) {
        // Vault only, like /v1/vault/* (the wallet directory, D310).
        if (request.method === 'OPTIONS') return vaultPreflight(request, env);
        if (request.method === 'POST') return await handleWalletRecord(request, env, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === WALLET_LOOKUP_ENDPOINT || pathname === FINGERPRINT_WRITE_ENDPOINT || pathname === FINGERPRINT_CONFIRM_ENDPOINT || pathname === FINGERPRINT_WITHDRAW_ENDPOINT || pathname === EARLY_DISCARDED_ENDPOINT || pathname === FINGERPRINT_UNVERIFIED_ENDPOINT) {
        // Vault only, like the wallet record (instant sign-in, D982): the lookup, the write, the confirm, the withdrawal
        // and the "early addresses discarded" and "unverified record" reports.
        if (request.method === 'OPTIONS') return vaultPreflight(request, env);
        if (request.method === 'POST') {
          if (pathname === WALLET_LOOKUP_ENDPOINT) return await handleWalletLookup(request, env, requestId, ctx);
          if (pathname === FINGERPRINT_WRITE_ENDPOINT) return await handleFingerprintWrite(request, env, requestId, ctx);
          if (pathname === FINGERPRINT_CONFIRM_ENDPOINT) return await handleFingerprintConfirm(request, env, requestId);
          if (pathname === FINGERPRINT_WITHDRAW_ENDPOINT) return await handleFingerprintWithdraw(request, env, requestId);
          if (pathname === FINGERPRINT_UNVERIFIED_ENDPOINT) return await handleFingerprintUnverified(request, env, requestId);
          return await handleEarlyDiscarded(request, env, requestId);
        }
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === MAINNET_DEMO_EVENTS_ENDPOINT) {
        // Vault only (D428): one mainnet demo signature, reported after it is made.
        if (request.method === 'OPTIONS') return vaultPreflight(request, env);
        if (request.method === 'POST') return await handleMainnetDemoEvent(request, env, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === NEAR_RELAY_ENDPOINT || pathname === NEAR_ACTIVATE_ENDPOINT) {
        // The app gate (D735): the SDK from the partner's page, or the vault. A Hana wallet's NEAR meta transaction, or its account's activation.
        if (request.method === 'OPTIONS') return await appPreflight(request, env);
        if (request.method === 'POST') return pathname === NEAR_RELAY_ENDPOINT ? await handleNearRelay(request, env, requestId, ctx) : await handleNearActivate(request, env, requestId, ctx);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === EVM_SPONSOR_PREPARE_ENDPOINT || pathname === EVM_SPONSOR_SEND_ENDPOINT) {
        // EVM gas sponsorship (D847): the app gate, the vault only (D832). 503 sponsorship_unconfigured without its config.
        if (request.method === 'OPTIONS') return await appPreflight(request, env);
        if (request.method === 'POST') return pathname === EVM_SPONSOR_SEND_ENDPOINT ? await handleEvmSponsorSend(request, env, requestId, ctx) : await handleEvmSponsorPrepare(request, env, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === EVM_SPONSOR_STATUS_ENDPOINT) {
        // EVM gas sponsorship's availability for the app (D847): the partner page or the vault, no chain read.
        if (request.method === 'OPTIONS') return await appPreflight(request, env);
        if (request.method === 'GET') return await handleEvmSponsorStatus(request, env, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'GET, OPTIONS' });
      }
      if (pathname === HOME_CONFIG_ENDPOINT) {
        // Hana Home (docs/hana-home-spec.md): `AUTH_ORIGIN` only. No identity yet: the page calls it before a sign-in.
        if (request.method === 'OPTIONS') return homePreflight(request, env);
        if (request.method === 'GET') return await handleHomeConfig(request, env, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'GET, OPTIONS' });
      }
      if (pathname === HOME_APPS_ENDPOINT) {
        // Hana Home's app list (H2): a Home identity sees its own rows only. No key is derived here.
        if (request.method === 'OPTIONS') return homePreflight(request, env);
        if (request.method === 'GET') return await handleHomeApps(request, env, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'GET, OPTIONS' });
      }
      if (pathname === HOME_DEVICES_ENDPOINT) {
        // Hana Home's devices (H9): a Home identity's own live shares, consents and email sharing. D1 only.
        if (request.method === 'OPTIONS') return homePreflight(request, env);
        if (request.method === 'GET') return await handleHomeDevices(request, env, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'GET, OPTIONS' });
      }
      if (isHomeRevokeEndpoint(pathname)) {
        // Hana Home's stops (H9): a consent, a device, email sharing; only the identity's own rows (404 otherwise).
        if (request.method === 'OPTIONS') return homePreflight(request, env);
        if (request.method === 'POST') return await handleHomeRevoke(request, env, pathname, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === HOME_PROFILE_ENDPOINT) {
        // Hana Home's name (D714): the identity's own first and last name, and the apps it shares it with. D1 only.
        if (request.method === 'OPTIONS') return homePreflight(request, env);
        if (request.method === 'GET') return await handleHomeProfileGet(request, env, requestId);
        if (request.method === 'POST') return await handleHomeProfileSet(request, env, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'GET, POST, OPTIONS' });
      }
      if (pathname === HOME_NAME_SHARING_ENDPOINT) {
        // Hana Home's name sharing (D714): start or stop sharing the name with one app; only the account's own row.
        if (request.method === 'OPTIONS') return homePreflight(request, env);
        if (request.method === 'POST') return await handleHomeNameSharing(request, env, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === HOME_LOGIN_ENDPOINT) {
        // Hana Home's derive (H3): a Home identity, no app gate, relayed through the Home pool.
        if (request.method === 'OPTIONS') return homePreflight(request, env);
        if (request.method === 'POST') return await handleHomeLogin(request, env, requestId, ctx);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === HOME_FINGERPRINT_WITHDRAW_ENDPOINT) {
        // Passport Home's withdrawal of a wallet fingerprint whose address differs from the one it derived (D982).
        if (request.method === 'OPTIONS') return homePreflight(request, env);
        if (request.method === 'POST') return await handleHomeFingerprintWithdraw(request, env, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === HOME_MISMATCH_ENDPOINT) {
        // Passport Home's report of a wallet whose own address differs from the record (D967): a staff alert, no chain call.
        if (request.method === 'OPTIONS') return homePreflight(request, env);
        if (request.method === 'POST') return await handleHomeMismatch(request, env, requestId);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (pathname === HOME_LINK_CANCEL_ENDPOINT) {
        // Passport Home cancels a waiting link (D902): a Home identity and a fresh Google proof of the same account, no app gate.
        if (request.method === 'OPTIONS') return homePreflight(request, env);
        if (request.method === 'POST') return await handleHomeLinkCancel(request, env, requestId, ctx);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      if (IDENTITY_PUBLIC_ENDPOINTS.includes(pathname)) {
        if (request.method === 'GET' || request.method === 'HEAD') return handleIdentityPublic(request, env, pathname, requestId);
        if (request.method === 'OPTIONS') return openPreflight();
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'GET, HEAD, OPTIONS' });
      }
      if (pathname === '/v1/owner-actions') {
        if (request.method === 'OPTIONS') return openPreflight();
        if (request.method === 'POST') return await handleOwnerAction(request, env, requestId, ctx);
        return routeError(405, 'method_not_allowed', 'Method not allowed', requestId, { allow: 'POST, OPTIONS' });
      }
      return routeError(404, 'not_found', 'Not found', requestId);
    } catch {
      log({ event: 'request', requestId, endpoint: loggedEndpoint(pathname), outcome: 'error', status: 500, code: 'internal' }, 'error');
      return routeError(500, 'internal', 'Internal error', requestId);
    }
  },

  async scheduled(controller, env, _ctx): Promise<void> {
    const at = controller.scheduledTime;
    // D1077, every run: the owner's floor from the chain, and the sweep after a raise. Outside `jobs` (read by position);
    // it logs its own failures and never fails the run.
    const floor = refreshSessionsFloor(env).catch(() => log({ event: 'sessions_floor_refresh', outcome: 'error', code: 'internal' }, 'error'));
    // D1141: each job on its own minutes (cron-schedule.ts), so no run passes the call budget. Those minutes need the
    // one-minute trigger: another schedule would skip most jobs without a word, so it is said here.
    if (controller.cron !== CRON_TRIGGER) log({ event: 'cron_trigger_unexpected', outcome: 'error', code: 'unexpected_trigger' }, 'error');
    const hourly = isHourlyRun(at);
    // Independent jobs: one failing must not skip the other. The sync records the JWKS observation from its fetch.
    // `undefined` keeps the positions of the hourly jobs below on a run without the sync.
    const jobs: Promise<unknown>[] = [isQuarterHourRun(at) ? syncIssuerKeys(env) : Promise.resolve(undefined)];
    if (hourly) jobs.push(vaultMaintenance(env), identityMaintenance(env), guardedChangesMaintenance(env), detectDrift(env), labelsMaintenance(env), detectLabelDrift(env));
    // Usage fails open: these log their own failures and never fail the run (the next hour tries again). Partitions
    // first, so the copy and the hour's events have their months. Then (D1132) the per-app usage roll-up, after the
    // identity copy (it reads the tokens just copied), in the same Neon window: no wake-up of its own. Outside `jobs`
    // (read by position). None of them throws by design; one that does anyway is logged by the step it came from.
    let usageStep: 'copies' | 'rollup' = 'copies';
    const usage = isUsageRun(at)
      ? ensureUsagePartitions(env)
          .then(() => Promise.all([syncIdentityUsage(env), syncEmailUsage(env)]))
          .then(() => {
            usageStep = 'rollup';
            return rollupUsage(env, at);
          })
          .catch(() => log(usageStep === 'rollup' ? { event: 'usage_rollup_failed', code: 'internal' } : { event: 'usage_sync_failed', code: 'internal' }, 'error'))
      : undefined;
    // The safety checks, on a quiet minute of their own (D1141); both log their own failures and never throw.
    const safety = isSafetyRun(at) ? Promise.all([checkOwnerPoolAllowance(env), checkNearRelayFunds(env)]).catch(() => undefined) : undefined;
    // EVM sponsorship (D848): the relayer's balance and stuck transactions; nothing without its config. Outside `jobs`
    // and never failing the run.
    const billingMinute = isBillingRun(at);
    const evmRelayCheck = billingMinute ? checkEvmSponsorRelay(env).catch(() => undefined) : undefined;
    // D863: the NEAR relay's billing records read at FINAL, copied to the usage ledger, lateness checked. Also outside
    // `jobs`; never fails the run (nothing to do before migration 0023).
    const nearBilling = billingMinute ? nearBillingMaintenance(env).catch(() => undefined) : undefined;
    // D1132: the usage roll-up's stale check at :15 (ROLLUP_STALE_MINUTE), an invocation of its own, so a roll-up that
    // never runs (or hangs in the :01 run) is noticed too. One D1 read; never fails the run.
    const rollupStale = isRollupStaleRun(at) ? checkRollupStale(env, at) : undefined;
    // D918: platform keys' activation, expiry and lapse (hourly). Outside `jobs` too; it logs its own failures and does
    // nothing before migration 0028.
    const platformKeys = hourly ? platformKeysMaintenance(env).catch(() => log({ event: 'platform_keys_cron', outcome: 'error', code: 'internal' }, 'error')) : undefined;
    // D982: instant sign-in's lookups and withdrawals past their retention (hourly); never fails the run, nothing before
    // migration 0040.
    const fingerprintLogs = hourly
      ? pruneFingerprintLogs(env).then((r) => {
          // Before migration 0040 there is nothing to prune: no line at all (review of PR 246, item 10).
          if (r === 'missing') return;
          const [line, level] = pruneLogLine(r);
          log(line, level);
        })
      : undefined;
    // D982, the alerts piece: the hourly count of records written, a spike alerted once per hour; nothing while the
    // env's switch is off. Never fails the run.
    const recordVolume = hourly
      ? checkRecordVolume(env, at)
          .then((r) => {
            if (r === 'off') return;
            log({ event: 'fingerprint_record_volume', outcome: r ? 'ok' : 'error', code: r ? (r.alerted ? 'spike' : undefined) : 'internal', records: r ? r.records : 0 }, r?.alerted ? 'warn' : r ? 'info' : 'warn');
          })
          .catch(() => log({ event: 'fingerprint_record_volume', outcome: 'error', code: 'internal' }, 'warn'))
      : undefined;
    // D1097 (D972 T8): passkey relay outcomes nobody heard, read from the chain and recorded (passkey/late.ts), on every
    // minute but the issuer-key and billing ones (D1141); hourly, rows past their 7 days deleted. Outside `jobs`; logs
    // its own failures and never fails the run. Nothing before migration 0051, and no line while the queue is empty.
    const lateOutcomes = (
      isLateOutcomesRun(at)
        ? settleLatePasskeyOutcomes(env)
            .then((r) => {
              if (r === 'missing' || r.read === 0) return;
              log({ event: 'passkey_late_outcomes', outcome: 'ok', lateOutcomes: r }, r.gaveUp || r.unreadable ? 'warn' : 'info');
            })
            .catch(() => log({ event: 'passkey_late_outcomes', outcome: 'error', code: 'internal' }, 'error'))
        : Promise.resolve()
    )
      .then(() => (hourly ? pruneLatePasskeyOutcomes(env) : undefined))
      .catch(() => log({ event: 'passkey_late_outcomes_prune', outcome: 'error', code: 'internal' }, 'warn'));
    const [issuerKeys, vault, identity, guarded, drift, labels, labelDrift] = await Promise.allSettled(jobs);
    await lateOutcomes;
    await usage;
    await safety;
    await fingerprintLogs;
    await recordVolume;
    await evmRelayCheck;
    await nearBilling;
    await platformKeys;
    await rollupStale;
    await floor;
    if (vault?.status === 'rejected') log({ event: 'vault_maintenance', outcome: 'error', code: 'internal' }, 'error');
    if (identity?.status === 'rejected') log({ event: 'identity_maintenance', outcome: 'error', code: 'internal' }, 'error');
    if (guarded?.status === 'rejected') log({ event: 'guarded_change_cron', outcome: 'error', code: 'internal' }, 'error');
    if (drift?.status === 'rejected') log({ event: 'drift_detection', outcome: 'error', code: 'internal' }, 'error');
    // D894: partner labels' hourly job and drift check, logged and thrown as the guarded changes' are.
    if (labels?.status === 'rejected') log({ event: 'labels_cron', outcome: 'error', code: 'internal' }, 'error');
    if (labelDrift?.status === 'rejected') log({ event: 'label_drift_detection', outcome: 'error', code: 'internal' }, 'error');
    if (issuerKeys?.status === 'rejected') throw issuerKeys.reason;
    if (vault?.status === 'rejected') throw vault.reason;
    if (identity?.status === 'rejected') throw identity.reason;
    if (guarded?.status === 'rejected') throw guarded.reason;
    if (drift?.status === 'rejected') throw drift.reason;
    if (labels?.status === 'rejected') throw labels.reason;
    if (labelDrift?.status === 'rejected') throw labelDrift.reason;
  },
} satisfies ExportedHandler<Env>;
