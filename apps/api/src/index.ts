// Hana ID API: relays hana-signer calls for registered apps (Cloudflare Worker + Durable Objects + D1).
import type { Env } from './env.ts';
import { type AppEndpoint, APP_CONFIG_ENDPOINT, APP_ENDPOINTS, appPreflight, handleAppConfig, handleAppEndpoint, handleHealth, handleOwnerAction, openPreflight } from './handlers.ts';
import { GOVERNANCE_ENDPOINT, handleGovernance } from './governance-status.ts';
import { json } from './http.ts';
import { handlePlatform, isPlatformPath } from './platform/request.ts';
import { WALLET_RECORD_ENDPOINT, handleWalletRecord } from './directory/record.ts';
import { MAINNET_DEMO_EVENTS_ENDPOINT, handleMainnetDemoEvent } from './mainnet-demo.ts';
import { NEAR_ACTIVATE_ENDPOINT, NEAR_RELAY_ENDPOINT, handleNearActivate, handleNearRelay } from './near/relay.ts';
import { EVM_SPONSOR_PREPARE_ENDPOINT, EVM_SPONSOR_SEND_ENDPOINT, EVM_SPONSOR_STATUS_ENDPOINT, handleEvmSponsorPrepare, handleEvmSponsorSend } from './evm/sponsor.ts';
import { handleEvmSponsorStatus } from './evm/sponsor-status.ts';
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
import { WALLET_LOOKUP_ENDPOINT, handleWalletLookup } from './fingerprints/lookup.ts';
import { FINGERPRINT_WITHDRAW_ENDPOINT, handleFingerprintWithdraw } from './fingerprints/withdraw.ts';
import { HOME_NAME_SHARING_ENDPOINT, HOME_PROFILE_ENDPOINT, handleHomeNameSharing, handleHomeProfileGet, handleHomeProfileSet } from './home/profile.ts';
import { homePreflight } from './home/identity.ts';
import { IDENTITY_PUBLIC_ENDPOINTS, handleIdentityPublic } from './identity/public.ts';
import { IDENTITY_TOKEN_ENDPOINT, handleIdentityToken } from './identity/token.ts';
import { EMAIL_CONSENT_ENDPOINTS, authPreflight, handleEmailConsent, isEmailConsentEndpoint } from './identity/email.ts';
import { log } from './log.ts';
import { LOGIN_ENDPOINT, handleLogin } from './login.ts';
// Evaluated for its effect at startup: the first ES256 check, where passkey sign-in is on (passkey/warm.ts).
import './passkey/warm.ts';
import { handleLoginRelay, isLoginRelayPath, loggedEndpoint } from './login-relay.ts';
import { LINK_ENDPOINTS, type LinkEndpoint, handleLinkEndpoint } from './links.ts';
import { HOME_LINK_RETIRE_ENDPOINT, HOME_RETIRE_ENDPOINTS, RETIRE_ENDPOINTS, type RetireEndpoint, handleHomeRetire, handleHomeRetireCancel, handleRetireEndpoint, removalOn } from './retire.ts';
import { handleVaultConsent, isConsentEndpoint } from './vault/consents.ts';
import { handleVaultEndpoint, isVaultEndpoint, vaultPreflight } from './vault/endpoints.ts';
import { SHARE_STATUS_ENDPOINT, handleShareStatus } from './vault/share-status.ts';
import { ACTIVITY_ENDPOINT, handleVaultActivity } from './vault/activity.ts';
import { BASE_CSP, handleVaultPage, isVaultPageRequest } from './vault/page.ts';
import { runScheduled } from './cron-run.ts';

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
      if (pathname === ACTIVITY_ENDPOINT) {
        // Vault only, like /v1/vault/* (D1144): the vault frame's count of its approval windows, the browser's word.
        if (request.method === 'OPTIONS') return vaultPreflight(request, env);
        if (request.method === 'POST') return await handleVaultActivity(request, env, requestId);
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
    // D1141: every outside call of the run comes out of one CronBudget, in two phases (cron-run.ts).
    await runScheduled(env, controller.scheduledTime, controller.cron);
  },
} satisfies ExportedHandler<Env>;
