import { isDisplaySafeLine } from '@hana-id/core/display-safe';
import { urlString, z } from './zod.ts';
import { adminSchema, consoleSchema, dashboardRules, delayMs, emailSchema, filesSchema, OWNER_ORIGIN_ADDS, usageSchema } from './dashboard.ts';
import { CLOUDFLARE_ACCOUNT_ID_RE } from './cloudflare.ts';
import { emailIssuerRules, emailIssuerSchema } from './email-issuer.ts';
import { evmSponsorRules } from './evm-sponsor.ts';
import { evmPreviewRules, evmSchema } from './evm-preview.ts';
import { solanaRules, solanaSchema } from './solana.ts';
import { suiRules, suiSchema } from './sui.ts';
import { identityTokenRules, identityTokenSchema } from './identity.ts';
import { dnsNameProblem, hanaOriginProblem, isDevEnv, isLocalEnv, isLoopbackHost, siteOf } from './origins.ts';
import { REMOVAL_ALARM_MAX_LEVEL, removalAlarmProblems } from './removal-alarm.ts';

/** Independent RPC providers the pinned CKD network key must be read from, all agreeing (OPER-1, D100). */
export const MIN_CKD_SOURCES = 3;

/** A CKD key source as recorded: a host name with an optional port (no scheme, path or query, which may carry an API key). */
const CKD_SOURCE_HOST_RE = /^[a-z0-9.-]+(:\d{1,5})?$/u;
/** At most this many hosts in `ckdSourceOperators` (the recorded sources are at most 10; room to declare ahead of a re-pin). */
export const MAX_CKD_SOURCE_OPERATORS = 20;

/** At most this many `apiRpcFallbacks`: each can add a per-endpoint timeout to an API call (D435). */
export const MAX_API_RPC_FALLBACKS = 3;
/**
 * At most this many `rpcFallbackSpares`, so the pages' list of second NEAR providers (`rpcFallback`, then the spares)
 * is at most 3 long. Every entry is trusted as `rpcFallback` is (one of them, agreeing with `rpc`, confirms a path), so
 * the list stays short; and all of them share one read's time limit.
 */
export const MAX_RPC_FALLBACK_SPARES = 2;

const nearAccount = z.string().regex(/^(?=.{2,64}$)(([a-z\d]+[-_])*[a-z\d]+\.)*([a-z\d]+[-_])*[a-z\d]+$/u, 'Invalid NEAR account id');

/** Cloudflare Durable Object location hints (https://developers.cloudflare.com/durable-objects/reference/data-location/). */
export const DO_LOCATION_HINTS = ['wnam', 'enam', 'sam', 'weur', 'eeur', 'apac', 'oc', 'afr', 'me'] as const;

const clientId = z.string().min(1).max(255).regex(/^\S+$/u, 'Client IDs contain no whitespace');

/** Paging apps the watchdog can page through (D85: chosen at setup). */
export const PAGER_PROVIDERS = ['ntfy', 'pushover', 'pagerduty'] as const;

/** A warning and a critical threshold in NEAR (critical below warn), for the watchdog's relayer funds check. */
const nearThresholds = z
  .object({ warn: z.number().positive().max(100_000), critical: z.number().nonnegative().max(100_000) })
  .strict()
  .refine((t) => t.critical < t.warn, { message: 'critical must be below warn' });

const workerName = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u, 'A Worker name is 1-63 lowercase letters, digits and inner hyphens');

/** Signers in a self-issued issuer's policy, at most, and its keys (all signers together): the contract's limits. */
export const MAX_PINNED_SIGNERS = 3;
export const MAX_PINNED_KEYS = 8;
/** Identity keys the watchdog pins, at most: the JWKS holds up to 4 (active, standby, next, previous), plus room to pin ahead. */
export const MAX_PINNED_IDENTITY_KEYS = 8;
/** At most as many exit clients as the contract holds (`MAX_EXIT_CLIENTS`). */
export const MAX_PINNED_EXIT_CLIENTS = 4;
const provider = z.string().regex(/^[a-z0-9_-]{1,32}$/u, 'A provider is 1-32 characters of a-z 0-9 _ -');

/** An RSA key's RFC 7638 JWK thumbprint (unpadded base64url SHA-256): the email issuer's `kid` for that key. */
const keyThumbprint = z.string().regex(/^[A-Za-z0-9_-]{43}$/u, 'A pinned key is its RFC 7638 JWK thumbprint (43 base64url characters)');
/** A signer id as the contract accepts it (`valid_provider`). */
const signerId = z.string().regex(/^[a-z0-9_-]{1,32}$/u, 'A signer id is 1-32 lowercase letters, digits, _ or -');

/**
 * The signer policy the watchdog expects of a self-issued issuer (`docs/email-login-spec.md` "Watchdog"): every
 * signer's keys by thumbprint, and the number of distinct signers a token needs. 1-of-1 (`hana`) at launch; Level 1
 * adds `cosign` before its upgrade executes.
 */
const signerPolicyPins = z
  .object({
    required: z.number().int().min(1).max(MAX_PINNED_SIGNERS),
    signers: z.record(signerId, z.array(keyThumbprint).min(1).max(MAX_PINNED_KEYS)),
    /** Where Hana publishes the issuer's JWKS (compared with the pins, warning only). Default `{emailIssuer.url}/v1/email/jwks.json` (under `apiUrl` without one, D230). */
    jwksUrl: z.string().optional(),
  })
  .strict()
  .superRefine((p, ctx) => {
    const ids = Object.keys(p.signers);
    if (ids.length < 1 || ids.length > MAX_PINNED_SIGNERS) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['signers'], message: `1 to ${MAX_PINNED_SIGNERS} signers` });
    if (p.required > ids.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['required'], message: 'required must not exceed the number of signers' });
    const all = Object.values(p.signers).flat();
    if (all.length > MAX_PINNED_KEYS) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['signers'], message: `at most ${MAX_PINNED_KEYS} pinned keys in all` });
    // One key is one signer: the contract refuses a modulus registered twice, so a thumbprint pinned twice is a typo.
    if (new Set(all).size !== all.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['signers'], message: 'A key is pinned once, for one signer' });
  });

/**
 * Why `url` can't be the watchdog's status origin, or null: an https origin exactly (no credentials, port, path, query
 * or fragment), since the admin Worker sends its bearer token there and follows no redirect.
 */
export function watchdogUrlProblem(v: string): string | null {
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return 'is not a URL';
  }
  if (u.protocol !== 'https:') return 'must be https';
  if (u.username || u.password) return 'must not carry credentials';
  if (u.port) return 'must not have a port';
  if (u.origin !== v) return 'must be an origin only (no path, query or trailing slash)';
  return null;
}

const watchdogSchema = z.object({
  /**
   * The watchdog's own NEAR account: one of the contract's watchdogs (`add_watchdog`). Its Worker secret
   * `WATCHDOG_KEY` is a function-call key on it (receiver `signer`, methods `cancel_issuer_key_change`,
   * `confirm_issuer_key_change`, `pause`, `delete_updater_key`).
   */
  account: nearAccount,
  cloudflare: z.object({
    /** The watchdog's own Cloudflare account (separate login and MFA from the API's, D86). `UNSET` until created. */
    accountId: z.string().regex(/^(?:[0-9a-f]{32}|UNSET)$/u, 'A Cloudflare account id is 32 lowercase hex characters (or UNSET)'),
    /**
     * `true`: the watchdog deliberately runs on the API's Cloudflare account (D125: sandbox-dev's drills only), so
     * `accountId` may be `cloudflare.accountId`. Testnet only here; the watchdog's gen refuses it outside
     * `local*`/`sandbox*` envs; everywhere else the watchdog keeps its own account (D86). Without it the two ids must
     * differ whenever the manifest names both.
     */
    sameAccountAsApi: z.literal(true).optional(),
    workerName,
    d1Name: z.string().min(1),
  }),
  /**
   * The watchdog Worker's https origin on its own account (`https://<workerName>.<subdomain>.workers.dev`, or a custom
   * domain), with no path: the admin Worker reads its `/status`, `/alerts`, `/actions` and posts acks there with the
   * bearer `WATCHDOG_STATUS_TOKEN` (batch C14, D330). Not a secret. Optional: without it the admin's "Security &
   * monitoring" view shows the watchdog as not configured; a production admin config requires it.
   */
  url: z
    .string()
    .max(253 + 8)
    .superRefine((v, ctx) => {
      const problem = watchdogUrlProblem(v);
      if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `watchdog.url ${problem}` });
    })
    .optional(),
  /** Who gets warning and critical emails and the daily digest: both founders (D85). */
  alertEmails: z.array(z.string().email()).min(1).max(10),
  /** Sender address on the dedicated sending subdomain (D87). */
  alertFrom: z.string().email(),
  /** The paging app for critical alerts (D85). Its credentials are Worker secrets. */
  pager: z.enum(PAGER_PROVIDERS),
  /** Hour (UTC, 0-23) after which the daily info digest is sent; default 0. */
  digestHourUtc: z.number().int().min(0).max(23).optional(),
  /**
   * Thresholds (NEAR) of the relayer funds check (`relayer` account balance, each pool key's remaining allowance);
   * each pair optional. Defaults (apps/watchdog/src/relayer.ts): balance 5 / 1, session-pool key 0.5 / 0.1 (of its 2 NEAR
   * allowance), owner-pool key 0.1 / 0.02 (of 0.5 NEAR), Home-pool key 1 / 0.2 (of 5 NEAR). Raise the allowance pairs
   * if deploy-contract ran with a larger `--relayer-allowance` / `--owner-relayer-allowance` / `--home-relayer-allowance`.
   */
  relayerFunds: z
    .object({ balance: nearThresholds.optional(), sessionAllowance: nearThresholds.optional(), ownerAllowance: nearThresholds.optional(), homeAllowance: nearThresholds.optional() })
    .strict()
    .optional(),
  /**
   * Pinned keys of self-issued issuers (`docs/email-login-spec.md` "Watchdog"): `email: {required, signers: {hana:
   * [thumbprint, …]}}`. Set on the watchdog's own account: a pin change is a watchdog redeploy by the operator, outside
   * Hana's main account. Absent `email` = nothing pinned: the watchdog then treats every email key as unpinned
   * (cancels pending ones, pauses on an active one) and alerts on any email issuer on chain. Pin before the owner
   * posts the first email key (`docs/email-login-build-plan.md` batch 6).
   */
  pinnedIssuerKeys: z.object({ email: signerPolicyPins.optional() }).strict().optional(),
  /**
   * The partner identity token's public keys the watchdog accepts in the API's JWKS (`docs/identity-token-spec.md`
   * "JWKS and discovery", D210): RFC 7638 thumbprints of the P-256 keys, which are also their kids. Set on the
   * watchdog's own account, so a pin change is a watchdog redeploy by the operator. Absent = nothing pinned: every
   * published identity key is unpinned (critical, no pause). With `identityToken` in the manifest every one of its
   * `publicKeys` must be pinned here (`scripts/identity-key.ts` writes both); extra pins are allowed (a key pinned
   * before the API publishes it warns `identity_key_missing` until it does).
   */
  pinnedIdentityKeys: z.array(keyThumbprint).min(1).max(MAX_PINNED_IDENTITY_KEYS).optional(),
  /**
   * Hana Home's exit clients the watchdog expects on chain (`[provider, aud]`, D468, D493): one on chain that isn't
   * pinned here pages critical, and pauses the contract when it is in force. Pin before the council runs
   * `set_exit_clients` (docs/operations.md). Absent = nothing pinned.
   */
  pinnedExitClients: z.array(z.tuple([provider, z.string().min(1).max(256)])).min(1).max(MAX_PINNED_EXIT_CLIENTS).optional(),
  /** Exit sessions per hour that page `exit_volume_high` (D487, D493; alert only). Default 20 (the watchdog's constant). */
  exitAlertPerHour: z.number().int().min(1).max(100_000).optional(),
});

/**
 * The watchdog's Cloudflare account against the API's (D86, D125), as problems (field under watchdog.cloudflare, message).
 * Exported for its tests: a mainnet manifest is refused before the refinements run today (the network is testnet-only),
 * so the "outside testnet" rule is tested here directly (PR 273's review).
 */
export function watchdogAccountProblems(network: string, mainAccountId: string | undefined, wc: { accountId: string; sameAccountAsApi?: true | undefined }): { field: 'accountId' | 'sameAccountAsApi'; message: string }[] {
  const out: { field: 'accountId' | 'sameAccountAsApi'; message: string }[] = [];
  const shared = wc.sameAccountAsApi === true;
  if (shared && network !== 'testnet') out.push({ field: 'sameAccountAsApi', message: 'watchdog.cloudflare.sameAccountAsApi is refused outside testnet: the watchdog runs on its own Cloudflare account (D86)' });
  if (mainAccountId !== undefined && wc.accountId === mainAccountId && !shared) out.push({ field: 'accountId', message: "watchdog.cloudflare.accountId must be the watchdog's own account, not cloudflare.accountId (D86)" });
  if (shared && mainAccountId !== undefined && wc.accountId !== mainAccountId) out.push({ field: 'sameAccountAsApi', message: "watchdog.cloudflare.sameAccountAsApi says the watchdog shares the API's account, but its accountId is not cloudflare.accountId" });
  return out;
}

/**
 * The watchdog is a different party from every account it watches, and a different Worker from the API. Its account
 * is one of the contract's `watchdogs`, so `deploy-contract` adds it on chain (`add_watchdog`); a watchdog service
 * whose account the contract doesn't know can't cancel or pause anything.
 */
function watchdogRules(
  m: {
    name: string;
    network: string;
    signer: string;
    relayer: string;
    owner: string;
    mpc: string;
    watchdogs?: string[] | undefined;
    cloudflare: { workerName: string; accountId?: string | undefined };
    identityToken?: { publicKeys: { kid: string }[] } | undefined;
  },
  w: z.infer<typeof watchdogSchema>,
  ctx: z.RefinementCtx,
): void {
  if (!(m.watchdogs ?? []).includes(w.account)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['watchdog', 'account'], message: `watchdog.account ${w.account} must be listed in watchdogs (the contract's watchdog accounts)` });
  }
  // A workers.dev url names the Worker it reaches: it must be the watchdog's own (a typo would send the bearer elsewhere).
  const host = w.url && !watchdogUrlProblem(w.url) ? new URL(w.url).hostname : null;
  if (host?.endsWith('.workers.dev') && /^([a-z0-9-]+)\.[a-z0-9-]+\.workers\.dev$/u.exec(host)?.[1] !== w.cloudflare.workerName) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['watchdog', 'url'], message: `watchdog.url on workers.dev must be https://${w.cloudflare.workerName}.<subdomain>.workers.dev` });
  }
  for (const field of ['signer', 'relayer', 'owner', 'mpc'] as const) {
    if (w.account === m[field]) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['watchdog', 'account'], message: `watchdog.account must not be the ${field} account` });
  }
  // D86: the watchdog runs on its own Cloudflare account (separate login and MFA), never the env's main one. sandbox-dev
  // may share it only because its manifest says so (D125: the drills; watchdog.cloudflare.sameAccountAsApi). Refused
  // here on any network but testnet; the watchdog's gen also refuses it outside local*/sandbox* envs, and a test keeps
  // every committed manifest but sandbox-dev's from setting it (as allowSignerFullAccessKey).
  for (const p of watchdogAccountProblems(m.network, m.cloudflare.accountId, w.cloudflare)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['watchdog', 'cloudflare', p.field], message: p.message });
  }
  if (w.cloudflare.workerName === m.cloudflare.workerName) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['watchdog', 'cloudflare', 'workerName'], message: "watchdog.cloudflare.workerName must differ from the API's Worker name" });
  }
  if (new Set(w.alertEmails).size !== w.alertEmails.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['watchdog', 'alertEmails'], message: 'Duplicate alert email' });
  const jwksUrl = w.pinnedIssuerKeys?.email?.jwksUrl;
  const problem = jwksUrl === undefined ? null : endpointUrlProblem(jwksUrl, m.name);
  if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['watchdog', 'pinnedIssuerKeys', 'email', 'jwksUrl'], message: `watchdog.pinnedIssuerKeys.email.jwksUrl ${problem}` });
  const exitPins = (w.pinnedExitClients ?? []).map(([p, a]) => `${p}/${a}`);
  if (new Set(exitPins).size !== exitPins.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['watchdog', 'pinnedExitClients'], message: 'An exit client is pinned once' });
  const identityPins = w.pinnedIdentityKeys ?? [];
  if (new Set(identityPins).size !== identityPins.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['watchdog', 'pinnedIdentityKeys'], message: 'An identity key is pinned once' });
  // Pin before publish (D211): a key the API publishes that the watchdog doesn't pin pages as a forgery.
  for (const k of m.identityToken?.publicKeys ?? []) {
    if (!identityPins.includes(k.kid)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['watchdog', 'pinnedIdentityKeys'],
        message: `identityToken key ${k.kid} is not in watchdog.pinnedIdentityKeys: pin every published identity key (docs/operations.md "Identity token keys")`,
      });
    }
  }
}

/**
 * The NEAR meta-transaction relay (D733; docs/api.md "NEAR relay"): the account whose full-access keys
 * (`NEAR_RELAY_KEYS`, a Worker secret) pay for Hana wallets' NEAR transactions, the contracts it relays calls to
 * (empty = nothing is relayed), and its limits. Optional: without it the relay routes answer 503. Bounds as the API's
 * parser (apps/api/src/near/relay-config.ts) enforces them.
 */
export const nearRelaySchema = z
  .object({
    account: nearAccount,
    receivers: z.array(nearAccount).max(16),
    /** Gas all inner calls of one delegate may attach together, Tgas (default 50). */
    maxGasTgas: z.number().int().min(1).max(300).optional(),
    /** NEAR the relay may spend per UTC day across the env (default 5). */
    dailyBudgetNear: z.number().positive().max(1000).optional(),
    /** NEAR one app may spend per UTC day (default 1, or a fifth of `dailyBudgetNear` if less); below `dailyBudgetNear`. */
    appDailyBudgetNear: z.number().positive().max(1000).optional(),
    /** Relays per sender account per UTC day (default 100). */
    perSenderPerDay: z.number().int().min(1).max(10_000).optional(),
    /** Relays per app per UTC day (default 5000); below `relaysPerDay`. */
    perAppPerDay: z.number().int().min(1).max(1_000_000).optional(),
    /** Relays across the env per UTC day (default 20000). */
    relaysPerDay: z.number().int().min(1).max(10_000_000).optional(),
    /** Relays across the env per minute (default 300). */
    relaysPerMinute: z.number().int().min(1).max(100_000).optional(),
    /**
     * NEAR the relay account may hold at once for relays in flight (default 2): sets the in-flight cap per key, so
     * fund the account with at least this + `lowBalanceNear` + `dailyBudgetNear` (docs/operations.md "NEAR relay").
     */
    inFlightNear: z.number().positive().max(1000).optional(),
    /** Activations per app per UTC day (default 200); below `activationsPerDay`. */
    activationsPerAppPerDay: z.number().int().min(1).max(1_000_000).optional(),
    /** Activations across the env per UTC day (default 1000). */
    activationsPerDay: z.number().int().min(1).max(1_000_000).optional(),
    /**
     * Relay and activate only for a NEAR account the wallet directory holds for a user of the app's scope (default
     * true, D735). `false`, testnet only: anyone with a publishable key can spend the relay within the limits.
     */
    requireKnownAccount: z.boolean().optional(),
    /** Below this balance (NEAR) the hourly check writes `near_relay_balance_low` (default 2). */
    lowBalanceNear: z.number().positive().max(1000).optional(),
    /** The activation's Transfer in yocto (default "0": a zero Transfer creates an implicit account); at most 0.01 NEAR. */
    activationYocto: z
      .string()
      .regex(/^(0|[1-9]\d{0,22})$/u, 'activationYocto is a decimal yocto amount')
      .refine((v) => BigInt(v) <= 10n ** 22n, 'activationYocto is at most 0.01 NEAR')
      .optional(),
  })
  .strict();

/** A publishable test key: @hana-id/core's `isPublishableKey` shape, `pk_test_` only (near.test.ts keeps them equal). */
export const TEST_PUBLISHABLE_KEY_RE = /^pk_test_[1-9A-HJ-NP-Za-km-z]{16,64}$/u;

/** NEAR wallet settings (D733, D740, D797): the demo contracts and the meta-transaction relay. */
export const nearSchema = z
  .object({
    /** The demo guestbook contract (contracts/hana-guestbook). */
    demoGuestbook: nearAccount.optional(),
    /** The Journear Passport stamps demo contract (contracts/hana-stamps); must be one of `relay.receivers`. */
    demoStamps: nearAccount.optional(),
    /**
     * The stamps site's app key (D958): the publishable key of the app the hosted stamps site (apps/stamps) signs in
     * with, which `pnpm deploy:env` hands its deploy as HANA_STAMPS_PUBLISHABLE_KEY. Public by design (shipped in the
     * page); a `pk_test_` key only, and only with `demoStamps`. Never a secret: nothing secret goes in a manifest.
     */
    demoStampsPublishableKey: z.string().regex(TEST_PUBLISHABLE_KEY_RE, 'near.demoStampsPublishableKey must be a publishable test key (pk_test_…): the stamps site is testnet only').optional(),
    relay: nearRelaySchema.optional(),
  })
  .strict();

/**
 * The relay account is its own (never the signer, relayer, owner, MPC, a watchdog or a demo contract: its keys are
 * full-access and pay any deposit a delegate attaches, which the API refuses); receivers are distinct, never the relay
 * account, the signer or the relayer (a relayed call into hana-signer would act as the user's implicit account there).
 */
function nearRelayRules(m: { network: string; signer: string; relayer: string; owner: string; mpc: string; watchdogs?: string[] | undefined; near?: z.infer<typeof nearSchema> | undefined }, ctx: z.RefinementCtx): void {
  const relay = m.near?.relay;
  if (!relay) return;
  const taken: [string, string][] = [['signer', m.signer], ['relayer', m.relayer], ['owner', m.owner], ['mpc', m.mpc], ...(m.watchdogs ?? []).map((w): [string, string] => ['watchdog', w])];
  if (m.near?.demoGuestbook) taken.push(['near.demoGuestbook', m.near.demoGuestbook]);
  if (m.near?.demoStamps) taken.push(['near.demoStamps', m.near.demoStamps]);
  for (const [what, account] of taken) {
    if (relay.account === account) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['near', 'relay', 'account'], message: `near.relay.account must be its own account, not the ${what}` });
  }
  if (new Set(relay.receivers).size !== relay.receivers.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['near', 'relay', 'receivers'], message: 'near.relay.receivers must be distinct' });
  // One app (one leaked publishable key) must never be able to use up the env's day (D736): each per-app cap below the env's.
  const pairs: [string, number, string, number][] = [
    ['perAppPerDay', relay.perAppPerDay ?? 5000, 'relaysPerDay', relay.relaysPerDay ?? 20_000],
    ['activationsPerAppPerDay', relay.activationsPerAppPerDay ?? 200, 'activationsPerDay', relay.activationsPerDay ?? 1000],
    ['appDailyBudgetNear', relay.appDailyBudgetNear ?? Math.min(1, (relay.dailyBudgetNear ?? 5) / 5), 'dailyBudgetNear', relay.dailyBudgetNear ?? 5],
  ];
  for (const [app, appValue, env, envValue] of pairs) {
    if (appValue >= envValue) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['near', 'relay', app], message: `near.relay.${app} (${appValue}) must be below ${env} (${envValue})` });
  }
  if (relay.appDailyBudgetNear !== undefined && Math.round(relay.appDailyBudgetNear * 1_000_000) < 1) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['near', 'relay', 'appDailyBudgetNear'], message: 'near.relay.appDailyBudgetNear is at least 0.000001' });
  if (relay.requireKnownAccount === false && m.network !== 'testnet') {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['near', 'relay', 'requireKnownAccount'], message: 'near.relay.requireKnownAccount: false is testnet only (the relay then pays for anyone holding a publishable key)' });
  }
  for (const r of relay.receivers) {
    if (r === relay.account || r === m.signer || r === m.relayer) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['near', 'relay', 'receivers'], message: `near.relay.receivers must not list ${r} (the relay account, the signer or the relayer)` });
    }
  }
}

/** D894: partner labels on is for testnet only until piece 3 and a go-live decision (the same rule as D702's Users screen). */
export function partnerLabelsProblem(m: { network: string; partnerLabels?: { enabled: boolean } | undefined }): string | null {
  if (m.partnerLabels?.enabled !== true || m.network === 'testnet') return null;
  return `partnerLabels.enabled is for testnet only (D894): turning partner labels on for ${m.network} needs its own decision first`;
}

/**
 * How many confirmations `deploy:all` asks for (D1051): the manifest's `deployConfirmations`, else `one` on testnet and
 * `two` on any other network (a production env keeps one confirmation before the database changes and one before the
 * Workers, D989).
 */
export const deployConfirmationsOf = (m: { network: string; deployConfirmations?: 'one' | 'two' | undefined }): 'one' | 'two' => m.deployConfirmations ?? (m.network === 'testnet' ? 'one' : 'two');

/** `deployConfirmations: "one"` off testnet (D1051): refused, a production env confirms each kind of change on its own. */
export function deployConfirmationsProblem(m: { network: string; deployConfirmations?: 'one' | 'two' | undefined }): string | null {
  return m.deployConfirmations === 'one' && m.network !== 'testnet' ? 'deployConfirmations "one" is for testnet envs only (D1051): elsewhere deploy:all confirms the database changes and the Workers separately' : null;
}

/** D1008: longer sessions on is for testnet only until a go-live decision (the same rule as partner labels'). */
export function longSessionsProblem(m: { network: string; longSessions?: { enabled: boolean } | undefined }): string | null {
  if (m.longSessions?.enabled !== true || m.network === 'testnet') return null;
  return `longSessions.enabled is for testnet only (D1008): turning sessions of up to 7 days on for ${m.network} needs its own decision first`;
}

/**
 * D1074: longer sessions on is for dev envs only (`local*`, `sandbox*`; on in sandbox-dev since 2026-12-15) until a
 * go-live decision (`mainnet-readiness.md` 1.24, 1.26): a testnet env of any other name (staging, a production-like
 * testnet env) needs that decision too. Not a schema rule, as the dev-env rule of `allowSignerFullAccessKey` and the
 * watchdog's `sameAccountAsApi` are not (a schema refusal would break every fixture that renames sandbox-dev): the
 * two generators that write the var (`LONG_SESSIONS`, the API's and the email issuer's `gen-wrangler`) refuse it.
 */
export function longSessionsDevEnvProblem(m: { name: string; longSessions?: { enabled: boolean } | undefined }): string | null {
  if (m.longSessions?.enabled !== true || isDevEnv(m.name)) return null;
  return `envs/${m.name}.json: longSessions.enabled is for local*/sandbox* envs only (D1074): turning sessions of up to 7 days on for ${m.name} needs its own decision first`;
}

/**
 * The approval window's switches (D1049, D1056, D1058; on for sandbox-dev since D1070) are for a testnet dev env
 * (`local*`, `sandbox*`) only until a go-live decision: any one set to `true` elsewhere is refused (false is the same
 * build as absent, so it passes). One message per switch that is on.
 */
export function approvalWindowProblems(m: { name: string; network: string; approvalWindow?: { rejectMainOnRed?: boolean | undefined; simplerConsent?: boolean | undefined; queueLine?: boolean | undefined; reviewedPrograms?: boolean | undefined; earlyLayout?: boolean | undefined; logos?: boolean | undefined } | undefined }): string[] {
  const w = m.approvalWindow;
  if (!w || (isDevEnv(m.name) && m.network === 'testnet')) return [];
  return (['rejectMainOnRed', 'simplerConsent', 'queueLine', 'reviewedPrograms', 'earlyLayout', 'logos'] as const)
    .filter((k) => w[k] === true)
    .map((k) => `approvalWindow.${k} is for a testnet dev env (local*, sandbox*) only: turning it on for ${m.name} on ${m.network} needs its own decision first`);
}

/**
 * passkey-spec.md piece 6, P5-a: the manifest's passkey switch. Its passkey domain must be the auth origin's exact host
 * ("Domains and pages": `rp_id = host(authOrigin)`, never a parent name), so a changed `authOrigin` can't move it
 * unseen; and it is testnet only until production's passkey domain is chosen (D966 decision 14) and passkeys are
 * decided for that network. Piece 6-1: it needs `rpcFallback` too, since the vault checks every passkey on two NEAR
 * providers and refuses each one with a single provider (passkey-spec.md 6.7). One message each; empty when there is
 * no block or nothing is wrong.
 */
export function passkeyProblems(m: { network: string; authOrigin?: string | undefined; rpcFallback?: string | undefined; passkey?: { rpId: string } | undefined }): string[] {
  if (!m.passkey) return [];
  const problems: string[] = [];
  if (m.network !== 'testnet') problems.push(`passkey is for testnet only: turning passkeys on for ${m.network} needs production's passkey domain and its own decision first`);
  let host: string | null = null;
  try {
    host = m.authOrigin === undefined ? null : new URL(m.authOrigin).hostname;
  } catch {
    host = null;
  }
  if (host === null) problems.push('passkey needs authOrigin: the passkey domain is the auth origin’s host');
  else if (m.passkey.rpId !== host) problems.push(`passkey.rpId must be the auth origin’s exact host (${host}), never a parent name or another host`);
  if (m.rpcFallback === undefined) problems.push('passkey needs rpcFallback: the vault checks each passkey on two NEAR providers and refuses it with one');
  return problems;
}

/**
 * D1062 (passkey linking piece 5, R1): a manifest with a `passkey` block needs `emailIssuer`. A backup of a passkey
 * wallet is refused at sign-in when the sign-in window has no follow-up channel for the member's notice (D1045 item
 * 6, D961), and a Google sign-in has that channel only through the env's email issuer. Without one, a person who lost
 * the passkey would find their backup opens nothing. The vault's refusal stays as the backstop. Null when fine.
 */
export function passkeyEmailIssuerProblem(m: { passkey?: { rpId: string } | undefined; emailIssuer?: object | undefined }): string | null {
  if (!m.passkey || m.emailIssuer) return null;
  return 'passkey needs emailIssuer: a backup of a passkey wallet is refused without a channel for its notice, and the email issuer is that channel (D1062)';
}

/** The longest operator name (`rpcOperator`, `rpcFallbackOperator`, `rpcFallbackSpareOperators`, `apiRpcFallbackOperators`). */
export const MAX_OPERATOR_NAME = 64;
/**
 * An operator name as compared (D903): NFKC, lower case, letters and digits only, so "FastNear", "FASTNEAR",
 * " Fast Near " and "Fast-NEAR" are one operator.
 */
export const operatorKey = (name: string): string => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** An operator name as written: trimmed, 1..MAX_OPERATOR_NAME characters, with a letter or digit, every character display-safe. */
const operatorName = z
  .string()
  .trim()
  .min(1)
  .max(MAX_OPERATOR_NAME)
  .refine((v) => operatorKey(v) !== '', 'an operator name needs a letter or digit')
  // Characters an operator name may not hold (after PR 129's review): controls, format characters (bidi overrides such
  // as U+202E, zero-width), private use, line and paragraph separators and the other invisible fillers: the one shared
  // rule, @hana-id/core `isDisplaySafeLine`, as for app names (D904: it was a copy until then).
  .refine((v) => isDisplaySafeLine(v), 'an operator name must not hold a control, format (bidi, zero-width), separator or other invisible character');

/**
 * The NEAR providers' operators (D903), as a list (empty = fine). Everywhere: an operator is named only for an
 * endpoint the manifest has, and `apiRpcFallbackOperators` names one per `apiRpcFallbacks` URL, in order. On a
 * production network (anything but testnet): `rpcFallback`, `rpcOperator` and `rpcFallbackOperator` are required,
 * and the two operators must differ (`operatorKey`): the pages' "both providers agree" checks (D263, D729, D900's code
 * hash) protect only when the two endpoints are run by different operators, and a different domain is no proof
 * (rpc.testnet.near.org is run by FastNear). With `apiRpcFallbacks`, `apiRpcFallbackOperators` is required there too
 * (the API only fails over to them, never compares answers, so they may share an operator). On testnet one operator
 * behind both is accepted (the Tech Lead, 2026-11-24): the fields are optional and may name the same operator.
 */
export function nearOperatorProblems(m: {
  network: string;
  rpcFallback?: string | undefined;
  rpcFallbackSpares?: readonly string[] | undefined;
  apiRpcFallbacks?: readonly string[] | undefined;
  rpcOperator?: string | undefined;
  rpcFallbackOperator?: string | undefined;
  rpcFallbackSpareOperators?: readonly string[] | undefined;
  apiRpcFallbackOperators?: readonly string[] | undefined;
}): { path: (string | number)[]; message: string }[] {
  const out: { path: (string | number)[]; message: string }[] = [];
  const at = (path: (string | number)[], message: string) => out.push({ path, message });
  if (m.rpcFallbackOperator !== undefined && m.rpcFallback === undefined) at(['rpcFallbackOperator'], 'rpcFallbackOperator names the operator of rpcFallback, which the manifest doesn’t have');
  if (m.rpcFallbackSpareOperators !== undefined) {
    if (m.rpcFallbackSpares === undefined) at(['rpcFallbackSpareOperators'], 'rpcFallbackSpareOperators names the operators of rpcFallbackSpares, which the manifest doesn’t have');
    else if (m.rpcFallbackSpareOperators.length !== m.rpcFallbackSpares.length) {
      at(['rpcFallbackSpareOperators'], `rpcFallbackSpareOperators must name one operator per rpcFallbackSpares URL, in order (${m.rpcFallbackSpares.length}, got ${m.rpcFallbackSpareOperators.length})`);
    }
  }
  if (m.apiRpcFallbackOperators !== undefined) {
    if (m.apiRpcFallbacks === undefined) at(['apiRpcFallbackOperators'], 'apiRpcFallbackOperators names the operators of apiRpcFallbacks, which the manifest doesn’t have');
    else if (m.apiRpcFallbackOperators.length !== m.apiRpcFallbacks.length) {
      at(['apiRpcFallbackOperators'], `apiRpcFallbackOperators must name one operator per apiRpcFallbacks URL, in order (${m.apiRpcFallbacks.length}, got ${m.apiRpcFallbackOperators.length})`);
    }
  }
  if (m.network === 'testnet') return out;
  const where = `on a production network (${m.network})`;
  if (m.rpcFallback === undefined) at(['rpcFallback'], `rpcFallback is required ${where}: the pages confirm what they read on two providers run by different operators (D263, D729, D900, D903)`);
  if (m.rpcOperator === undefined) at(['rpcOperator'], `rpcOperator is required ${where}: name who runs rpc (a different domain is no proof of a different operator, D903)`);
  if (m.rpcFallback !== undefined && m.rpcFallbackOperator === undefined) at(['rpcFallbackOperator'], `rpcFallbackOperator is required ${where}: name who runs rpcFallback (D903)`);
  if (m.rpcOperator !== undefined && m.rpcFallbackOperator !== undefined && operatorKey(m.rpcOperator) === operatorKey(m.rpcFallbackOperator)) {
    at(['rpcFallbackOperator'], `rpc and rpcFallback must be run by different operators ${where} (both are ${m.rpcOperator.trim()}): one operator behind both makes the two-provider checks one provider’s word (D903)`);
  }
  if (m.apiRpcFallbacks !== undefined && m.apiRpcFallbackOperators === undefined) at(['apiRpcFallbackOperators'], `apiRpcFallbackOperators is required ${where}: name who runs each apiRpcFallbacks URL, in order (D903)`);
  // The spares stand in for rpcFallback when it fails, so each is held to rpcFallback's rule: named, and not rpc's operator.
  if (m.rpcFallbackSpares !== undefined && m.rpcFallbackSpareOperators === undefined) at(['rpcFallbackSpareOperators'], `rpcFallbackSpareOperators is required ${where}: name who runs each rpcFallbackSpares URL, in order`);
  if (m.rpcOperator !== undefined && m.rpcFallbackSpareOperators !== undefined) {
    for (const [i, op] of m.rpcFallbackSpareOperators.entries()) {
      if (operatorKey(op) === operatorKey(m.rpcOperator)) {
        at(['rpcFallbackSpareOperators', i], `rpc and rpcFallbackSpares[${i}] must be run by different operators ${where} (both are ${m.rpcOperator.trim()}): a spare stands in for rpcFallback, and one operator behind it and rpc makes the two-provider checks one provider’s word`);
      }
    }
  }
  return out;
}

/**
 * Who runs the pinned CKD key's sources (D904), as a list (empty = fine). `fetch-ckd-key` pins the key only when every
 * source answers and all of them report the same block hash and the same key (`readCkdKeyAgreed`): one failure or one
 * disagreement and nothing is written. So a wrong pin needs every source to give the same wrong answer, and what that
 * costs an attacker is the number of different operators behind the sources, not the number of hosts or domains (two
 * hosts of one operator are one source of truth; rpc.testnet.near.org is run by FastNear). On a production network
 * (anything but testnet): a pinned key needs its recorded source, every recorded host needs its operator in
 * `ckdSourceOperators`, and the hosts must be run by at least MIN_CKD_SOURCES different operators (`operatorKey`), so
 * a wrong pin needs that many independent operators to give the same wrong answer, as D100 meant by "three independent
 * providers". On testnet the map is optional, may be partial and may name one operator for several hosts (the Tech Lead,
 * 2026-11-24). Everywhere a host may be declared before it is recorded, so the map can be written before a re-pin.
 */
export function ckdSourceOperatorProblems(m: {
  network: string;
  ckdNetworkKey: string;
  ckdNetworkKeySource?: { rpcs: readonly string[] } | undefined;
  ckdSourceOperators?: Readonly<Record<string, string>> | undefined;
}): { path: (string | number)[]; message: string }[] {
  if (m.network === 'testnet') return [];
  const out: { path: (string | number)[]; message: string }[] = [];
  const where = `on a production network (${m.network})`;
  const source = m.ckdNetworkKeySource;
  if (source === undefined) {
    if (!m.ckdNetworkKey.includes('UNSET')) out.push({ path: ['ckdNetworkKeySource'], message: `ckdNetworkKeySource is required with a pinned ckdNetworkKey ${where}: pin it with fetch-ckd-key, which records where the key was read (D100, D904)` });
    return out;
  }
  const operators = m.ckdSourceOperators ?? {};
  const unnamed = source.rpcs.filter((host) => !Object.hasOwn(operators, host));
  if (unnamed.length > 0) {
    out.push({ path: ['ckdSourceOperators'], message: `ckdSourceOperators must name who runs every ckdNetworkKeySource host ${where}; none for ${unnamed.join(', ')} (a different domain is no proof of a different operator, D904)` });
    return out;
  }
  // One name per operator, as first written: "FastNear" and "fast near" are one.
  const distinct = new Map<string, string>();
  for (const host of source.rpcs) if (!distinct.has(operatorKey(operators[host]!))) distinct.set(operatorKey(operators[host]!), operators[host]!);
  if (distinct.size < MIN_CKD_SOURCES) {
    out.push({
      path: ['ckdSourceOperators'],
      message: `the pinned CKD key's sources must be run by at least ${MIN_CKD_SOURCES} different operators ${where}, got ${distinct.size} (${[...distinct.values()].join(', ')}): every source must agree, so a wrong pin needs only the operators behind them to agree on it (D904)`,
    });
  }
  return out;
}

/**
 * One host, one operator (D904, after PR 133's review): every field that names who runs a host must agree when two of
 * them name the same host, on every network. The hosts: `rpc`'s (`rpcOperator`), `rpcFallback`'s
 * (`rpcFallbackOperator`), each `rpcFallbackSpares` URL's (`rpcFallbackSpareOperators`, in order, when the counts match), each `apiRpcFallbacks` URL's (`apiRpcFallbackOperators`, in order, when the counts match) and
 * each `ckdSourceOperators` key; compared by `operatorKey`. Without it a host named "FastNear" as an API fallback and
 * "Pagoda" as a CKD source would count as two operators where there is one. Only declared names are compared: a host
 * named in one field alone, or in none, is not a contradiction.
 */
export function operatorConflictProblems(m: {
  rpc: string;
  rpcFallback?: string | undefined;
  rpcFallbackSpares?: readonly string[] | undefined;
  apiRpcFallbacks?: readonly string[] | undefined;
  rpcOperator?: string | undefined;
  rpcFallbackOperator?: string | undefined;
  rpcFallbackSpareOperators?: readonly string[] | undefined;
  apiRpcFallbackOperators?: readonly string[] | undefined;
  ckdSourceOperators?: Readonly<Record<string, string>> | undefined;
}): { path: (string | number)[]; message: string }[] {
  const hostOf = (url: string): string | null => {
    try {
      return new URL(url).host;
    } catch {
      return null;
    }
  };
  const named: { host: string; operator: string; path: (string | number)[] }[] = [];
  const add = (url: string | undefined, operator: string | undefined, path: (string | number)[]) => {
    const host = url === undefined ? null : hostOf(url);
    if (host !== null && operator !== undefined) named.push({ host, operator, path });
  };
  add(m.rpc, m.rpcOperator, ['rpcOperator']);
  add(m.rpcFallback, m.rpcFallbackOperator, ['rpcFallbackOperator']);
  if (m.rpcFallbackSpares !== undefined && m.rpcFallbackSpareOperators?.length === m.rpcFallbackSpares.length) {
    m.rpcFallbackSpares.forEach((url, i) => add(url, m.rpcFallbackSpareOperators![i], ['rpcFallbackSpareOperators', i]));
  }
  if (m.apiRpcFallbacks !== undefined && m.apiRpcFallbackOperators?.length === m.apiRpcFallbacks.length) {
    m.apiRpcFallbacks.forEach((url, i) => add(url, m.apiRpcFallbackOperators![i], ['apiRpcFallbackOperators', i]));
  }
  for (const [host, operator] of Object.entries(m.ckdSourceOperators ?? {})) named.push({ host, operator, path: ['ckdSourceOperators', host] });
  const out: { path: (string | number)[]; message: string }[] = [];
  const first = new Map<string, { operator: string; path: (string | number)[] }>();
  for (const n of named) {
    const seen = first.get(n.host);
    if (seen === undefined) first.set(n.host, n);
    else if (operatorKey(seen.operator) !== operatorKey(n.operator)) {
      out.push({ path: n.path, message: `${n.host} is run by ${seen.operator.trim()} in ${seen.path.join('.')} but by ${n.operator.trim()} in ${n.path.join('.')}: one host has one operator (D904)` });
    }
  }
  return out;
}

/** One environment's accounts and endpoints. Every account name the code uses comes from here. */
/** D1060: one removal alarm level (a count in a window). */
const removalLevel = z.number().int().min(1).max(REMOVAL_ALARM_MAX_LEVEL);
const removalWindowLevels = z.object({ hour: removalLevel.optional(), day: removalLevel.optional(), week: removalLevel.optional() }).strict();

export const manifestSchema = z
  .object({
    name: z.string().regex(/^[a-z0-9-]+$/u),
    network: z.enum(['testnet']),
    /** hana-signer contract account: the MPC predecessor, so it is part of every user's address. */
    signer: nearAccount,
    /** Account whose function-call keys the API uses to pay gas. */
    relayer: nearAccount,
    /** Contract admin (`owner` in hana-signer). */
    owner: nearAccount,
    mpc: nearAccount,
    ckdDomainId: z.number().int().nonnegative(),
    /** The MPC's CKD public key, pinned (fetch with scripts/fetch-ckd-key.ts). */
    ckdNetworkKey: z.string(),
    /**
     * Where `ckdNetworkKey` was read (scripts/fetch-ckd-key.ts writes it): the final block every source answered at,
     * and the hosts of the ≥ MIN_CKD_SOURCES RPC endpoints of independent providers (distinct registrable domains)
     * that all returned the same key and block hash there. Hosts only, never a URL that could carry an API key.
     * Optional until each env re-pins with the multi-source fetch.
     */
    ckdNetworkKeySource: z
      .object({
        blockHeight: z.number().int().nonnegative(),
        blockHash: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/u, 'blockHash is a base58 block hash'),
        rpcs: z
          .array(z.string().regex(CKD_SOURCE_HOST_RE, 'rpcs are host names (no scheme, path or query)'))
          .min(MIN_CKD_SOURCES)
          .max(10),
      })
      .strict()
      .optional(),
    /**
     * Who runs each host the pinned CKD key may be read from (D904): host (as `ckdNetworkKeySource.rpcs` records it) to
     * the company or project operating it, as its own terms name it ("FastNear"), not the domain. Keyed by host rather
     * than a list beside `rpcs`: `fetch-ckd-key` rewrites the source whole, in the order it read, so a list would be
     * lost or silently paired with other hosts on a re-pin, and a host can be declared before it is first read. Required
     * for every recorded host on a production network, where they must span MIN_CKD_SOURCES operators
     * (`ckdSourceOperatorProblems`); optional on testnet. Read by nothing but the manifest's rules, `deploy-check` and
     * `fetch-ckd-key`'s check before it reads on a production network.
     */
    ckdSourceOperators: z
      .record(z.string().regex(CKD_SOURCE_HOST_RE, 'ckdSourceOperators keys are host names, as ckdNetworkKeySource.rpcs records them (no scheme, path or query)'), operatorName)
      .refine((r) => Object.keys(r).length >= 1 && Object.keys(r).length <= MAX_CKD_SOURCE_OPERATORS, `ckdSourceOperators names 1 to ${MAX_CKD_SOURCE_OPERATORS} hosts`)
      .optional(),
    /** NEAR RPC: https outside `local*` envs (there, http only for a loopback host). */
    rpc: urlString(),
    /**
     * Second NEAR RPC (https, not `rpc` itself), from an independent provider (another registrable domain outside
     * `local*` envs). The vault and the export window read from it when `rpc` errors or times out (get_session
     * re-syncs, registry views, tx polling), each read's answer from one endpoint; and they confirm on both, read
     * separately, any path that isn't the signed-in identity's own (an account member's, D263). Required with
     * `emailIssuer` outside `local*` envs (linking makes members). It joins `rpc` in those pages' CSP `connect-src`.
     */
    rpcFallback: urlString().optional(),
    /**
     * More second NEAR providers for the pages, after `rpcFallback`: 1–MAX_RPC_FALLBACK_SPARES URLs (https; http only
     * for a loopback host in `local*` envs), asked in this order only when the one before FAILED a read that must come
     * from two providers (a network error, HTTP 429 or 5xx, an error answer, no answer in time). Never for an answer:
     * a disagreeing or malformed one is final. A path is still confirmed only by `rpc` and one second provider
     * agreeing, each read alone, so every spare is held to `rpcFallback`'s rules: not `rpc`'s host or (outside
     * `local*` envs) registrable domain, no host twice in the list, `rpcFallback` required. Needs `rpcFallback`.
     * Joins `rpc` and `rpcFallback` in the vault's and the export and home pages' CSP `connect-src`. Not read by the
     * API's own failover (`apiRpcFallbacks`), the warm-up (it opens `rpcFallback` alone) or the operators' scripts.
     */
    rpcFallbackSpares: z.array(urlString()).min(1).max(MAX_RPC_FALLBACK_SPARES).optional(),
    /**
     * Who runs `rpc` and `rpcFallback` (D903): the company or project operating each endpoint, as its own terms name
     * it ("FastNear"), not the domain. Required on a production network, where the two must differ
     * (`nearOperatorProblems`); optional on testnet, where one operator behind both is accepted. Never read by code
     * but the manifest's rules and `deploy-check`.
     */
    rpcOperator: operatorName.optional(),
    rpcFallbackOperator: operatorName.optional(),
    /** Who runs each `rpcFallbackSpares` URL, in order: required with it on a production network, where none may be `rpcOperator`. */
    rpcFallbackSpareOperators: z.array(operatorName).min(1).max(MAX_RPC_FALLBACK_SPARES).optional(),
    /**
     * The API's own NEAR RPC fallbacks (D435), asked in this order after `rpc` when an endpoint gives no JSON-RPC
     * answer (a network error, a timeout, HTTP 5xx or 429, a body that isn't JSON-RPC, a node with no synced block);
     * never for a JSON-RPC answer, an error answer included. 1–MAX_API_RPC_FALLBACKS https URLs (http only for a
     * loopback host in `local*` envs), distinct, none of them `rpc`. Unset: the API falls back to `rpcFallback` alone
     * (apiRpcFallbacksOf). Each one is trusted like `rpc` for the API's views whenever the earlier ones fail. Only the
     * API reads it (`NEAR_RPC_FALLBACKS`): the pages, the watchdog and the admin Worker keep `rpc` and `rpcFallback`.
     */
    apiRpcFallbacks: z.array(urlString()).min(1).max(MAX_API_RPC_FALLBACKS).optional(),
    /** Who runs each `apiRpcFallbacks` URL, in order (D903): required with it on a production network, optional on testnet. */
    apiRpcFallbackOperators: z.array(operatorName).min(1).max(MAX_API_RPC_FALLBACKS).optional(),
    /** The API's base URL: https outside `local*` envs (there, http only for a loopback host). */
    apiUrl: urlString(),
    /**
     * Origin of the key vault page (`GET /vault`, a hidden iframe in partner pages). Optional until every deployed env
     * has it; requires `authOrigin`. Rules (both origins): see origins.ts `hanaOriginProblem`, and the two must be
     * different sites outside dev envs.
     */
    vaultOrigin: z.string().optional(),
    /**
     * Origin of the login, callback, approval and export pages. Google redirects to `{authOrigin}/login/callback`, so
     * changing it breaks own-client partners' redirect registrations (not addresses).
     */
    authOrigin: z.string().optional(),
    /** Timelock for adding client IDs / changing owners, in ms (contract allows 0..7 days). */
    changeDelayMs: z.number().int().min(0).max(7 * 24 * 60 * 60 * 1000),
    /**
     * Batch C's delay for guarded changes (origin adds, auto-approve policies, raw-signing enables), in ms: 60 s to
     * 7 days; at least 24 h on a production network, where `changeDelayMs` must be no shorter (docs/batch-c-spec.md
     * "Manifest"). It replaces batch B's raw-sign/policy delay rule for the API and the CLI (from batch C3).
     */
    appChangeDelayMs: delayMs,
    /**
     * A web address (origin) an owner adds in the partner portal, apart from `appChangeDelayMs`: `wait` (it waits
     * `appChangeDelayMs` after its notice email) or `instant` (it works once every email of its notice was accepted).
     * Absent: `wait`. `instant` is for testnet only (`ownerOriginAddsProblem`) and writes the API var
     * `OWNER_ORIGIN_ADDS = "instant"` and the console's `NOTICE_NOW` binding to the admin Worker, which must be deployed
     * already: a new env leaves this out until its first deploy is done (envs/README.md).
     */
    ownerOriginAdds: z.enum(OWNER_ORIGIN_ADDS).optional(),
    /**
     * D894: partner labels (D892). `enabled: true` writes the API var `PARTNER_LABELS = "on"`: owners may propose label
     * documents and `GET /v1/app` delivers the ones in force to the vault. Absent or false (every env until piece 3 and
     * a go-live step): proposals are refused and nothing is delivered; staff blocks and switches work either way.
     * Refused on any network but testnet until that decision (`partnerLabelsProblem`).
     */
    partnerLabels: z.object({ enabled: z.boolean() }).strict().optional(),
    /**
     * D1008: sessions of up to 7 days (D999's "stay unlocked for 7 days"). `enabled: true` writes the var
     * `LONG_SESSIONS = "on"` for the API and the email issuer: the API then opens and serves sessions that end up to
     * 7 days ahead, and an app's session length may be set up to 7 days less 10 minutes. Absent or false (every env
     * until its contract is layout v6): 24 hours and 23 h 50 min, as before. Turn it on only AFTER the env's API of
     * that build is deployed and the contract there is upgraded to layout v6 (docs/operations.md "Longer sessions":
     * an older contract refuses a session over 24 hours, at the relayer's cost). An auto-approve consent stays at
     * 23 h 50 min at most either way. Refused on any network but testnet until that decision (`longSessionsProblem`),
     * and by the generators outside `local*`/`sandbox*` envs (`longSessionsDevEnvProblem`, D1074). On in sandbox-dev
     * since D1074 (2026-12-15).
     */
    longSessions: z.object({ enabled: z.boolean() }).strict().optional(),
    /**
     * Google may be added to an app that offers email alone. `enabled: true` writes the API var
     * `ADD_GOOGLE_TO_EMAIL_ONLY = "on"`, and the staff CLI (`app:settings --login-methods`) reads the same switch.
     * Absent or false (every env): refused. Turn it on only once the wallet page gives a person one wallet whichever
     * way they sign in, and that build is deployed there.
     */
    addGoogleToEmailOnly: z.object({ enabled: z.boolean() }).strict().optional(),
    /**
     * Passkey sign-in (passkey-spec.md piece 6, P5-a): `{ "rpId": "<the auth origin's host>" }`. Present: the API gets
     * the var `PASSKEYS = "on"` (`POST /v1/login` takes a passkey proof, `GET /v1/app` may list `passkey` for an app
     * that has it and whose scope's passkey client is in force) and the pages' build gets `HanaEnv.passkey` with this
     * passkey domain. Absent: all of it is off. Only sandbox-dev's manifest has it (D1068); deploy it only with the
     * env's contract at layout v7 (fail closed until this `(rp_id, origin)` pair is in force; docs/operations.md
     * "Passkey brakes", "Switching passkeys on (sandbox-dev)"). Its limits are piece 7's. Rules:
     * `passkeyProblems` (testnet only; the auth origin's exact host) and `passkeyEmailIssuerProblem` (needs `emailIssuer`, D1062).
     */
    passkey: z.object({ rpId: z.string().min(1).max(253) }).strict().optional(),
    /**
     * D1069: the scopes the env's public demo pages use (`["s2"]` on sandbox-dev). Staff tools that would change who can
     * sign in to a scope refuse these unless told otherwise (`scope:add-passkey-client --allow-demo-scope`). Absent: none.
     */
    demoScopes: z
      .array(z.string().regex(/^s[1-9]\d{0,9}$/u, 'a scope id (s1, s2, …)'))
      .min(1)
      .max(16)
      .refine((v) => new Set(v).size === v.length, 'each scope once')
      .optional(),
    /**
     * D1060: the passkey removal burst alarm's levels (`removal-alarm.ts`): `{ requests: { warn: {hour?, day?, week?},
     * alarm: {hour?, day?, week?} }, disputedCancels: { warn, alarm } }`. The API counts, env-wide, the removal requests
     * and cancels it relayed; a count reaching a level writes one `passkey_removal_burst` security event for that
     * window (emailed by the admin feed; alert only, never a refusal or a pause). Absent: `removalAlarmDefaults` for the
     * network (testnet's: requests warn at 10 an hour or 30 a day, alarm at 30 an hour or 100 a day; disputed cancels 3 and 10 a
     * day). `gen` writes the resolved levels as the API var `REMOVAL_ALARM`. Rules: `removalAlarmProblems`.
     */
    removalAlarm: z
      .object({
        requests: z.object({ warn: removalWindowLevels, alarm: removalWindowLevels }).strict(),
        disputedCancels: z.object({ warn: removalLevel, alarm: removalLevel }).strict(),
      })
      .strict()
      .optional(),
    /**
     * D1049 (simpler approvals, piece 3): the approval window's buttons on a window with a red box.
     * `rejectMainOnRed: true` puts `HanaEnv.rejectMainOnRed` into the auth pages' build: on a request window with a red
     * box "Reject" is the main (filled) button and the other reads "Approve anyway" (outlined); on an
     * automatic-approvals window with a red line, "Don't allow" and "Allow anyway". Absent or false (every env until
     * piece 6 has reviewed that env's pilot partners' programs and tokens, D1007; D1070 kept it off on sandbox-dev):
     * the buttons are as before. Turned on per env only on the Tech Lead's word (docs/operations.md "Reject first on
     * red windows").
     *
     * D1058 (simpler approvals, piece 5): `simplerConsent: true` puts `HanaEnv.simplerConsent` into the auth pages'
     * build: the automatic-approvals window shows a short main view and today's rows word for word under "More
     * details". Absent or false: the window is as before. Turned on per env only on the Tech Lead's word
     * (docs/operations.md "The shorter automatic-approvals window"); on for sandbox-dev since D1070.
     *
     * The line for queued requests: `queueLine: true` puts `HanaEnv.queueLine` into the auth pages' build: a
     * request window with more requests waiting says so as the last row of the "who is asking" box ("2 more after
     * this."), every request after the first in the window starts with "New request.", and the screen between two
     * requests says "Loading the request…" in place of "Go back to {App}.". Absent or false: the windows are as before.
     * Turned on per env only on the Tech Lead's word; on for sandbox-dev since D1070.
     *
     * D1078 (simpler approvals piece 6, piece C): `reviewedPrograms: true` puts `HanaEnv.reviewedPrograms` into the
     * auth pages' build: the approval window reads a request against Journear's reviewed program calls
     * (packages/core/src/reviewed-programs.ts; a Sodax swap or bridge read completely, with the vault's ownAddresses,
     * gets its own title and card, and one whose money goes to someone else a red line of its own). An entry counts
     * only once the Tech Lead has signed it (docs/program-review.md), so with every entry unsigned the switch
     * changes nothing on screen. Absent or false: the window is as before. Off in every env at merge; turned on per env
     * only on the Tech Lead's word (docs/operations.md "Reviewed program calls").
     *
     * D1245: `earlyLayout: true` puts `HanaEnv.earlyLayout` into the vault's and the auth pages' build: an approval
     * window opened while the wallet loads shows its normal layout at once (who is asking, grey bars, Cancel, Approve
     * with a spinner) in place of "Almost ready…" alone, and after Cancel the vault refuses the request that follows by
     * itself, once. Absent or false: the window and the vault are as before. Off in every env at merge, sandbox-dev
     * included: it goes live only after Sodax's testing period, on the Tech Lead's word (docs/operations.md "The
     * approval window's early layout").
     *
     * `logos: true` puts `HanaEnv.logos` into the auth pages' build: the logos of listed coins and networks, "Bridged
     * USDT" and "Wrapped ETH" for the copies, the app's tile on every window that names the app, and Passport Home's
     * trademark notices. Absent or false: every page is as before them. Off in every env, sandbox-dev included: it goes
     * live only after the partner's testing period, on the Tech Lead's word (docs/operations.md "Coin and network logos").
     *
     * The six switches are independent; each is optional, but the block names at least one (`{}` is refused). Each
     * is refused `true` outside a testnet dev env (`local*`, `sandbox*`): `approvalWindowProblems`.
     */
    // queueLine: D1056 (simpler approvals piece 7); how to turn it on: docs/operations.md "The line for queued requests".
    approvalWindow: z
      .object({ rejectMainOnRed: z.boolean().optional(), simplerConsent: z.boolean().optional(), queueLine: z.boolean().optional(), reviewedPrograms: z.boolean().optional(), earlyLayout: z.boolean().optional(), logos: z.boolean().optional() })
      .strict()
      .refine((w) => w.rejectMainOnRed !== undefined || w.simplerConsent !== undefined || w.queueLine !== undefined || w.reviewedPrograms !== undefined || w.earlyLayout !== undefined || w.logos !== undefined, { message: 'approvalWindow names at least one switch (rejectMainOnRed, simplerConsent, queueLine, reviewedPrograms, earlyLayout, logos)' })
      .optional(),
    /** Hana Home derives per UTC day across the env; 0 turns them off. Absent: the API's default (500). */
    homeDerivesPerDay: z.number().int().min(0).max(9_999_999).optional(),
    /**
     * Hana's own org in the usage ledger (an internal org staff made in the admin console): Hana Home derives that no
     * partner pays for are recorded for it. Absent: they are recorded for the legacy org.
     */
    hanaOrgId: z.string().regex(/^org_[A-Za-z0-9]{1,60}$/u).optional(),
    /**
     * Batch C's dashboard (docs/batch-c-spec.md "Manifest"): set together with `files`, `admin`, `usage`, `email` and
     * `ownerGrantDelayMs`, or none of them (`dashboard.ts`). Without them the env runs the API only.
     */
    console: consoleSchema.optional(),
    files: filesSchema.optional(),
    admin: adminSchema.optional(),
    usage: usageSchema.optional(),
    email: emailSchema.optional(),
    /** How long a new owner stays a viewer (D89), in ms; same bounds as `appChangeDelayMs`. */
    ownerGrantDelayMs: delayMs.optional(),
    /** Hana's own Google client IDs, registered to the reserved `global` scope at deploy. */
    googleClientIds: z.array(clientId),
    /**
     * Hana's shared Google login client(s) (`set_shared_clients` at deploy; the contract allows 5). Apps without their
     * own Google client log in through one of these into a scope registered with `allow_shared`. A client ID can't be
     * both shared and a scope's own client.
     */
    sharedGoogleClientIds: z.array(clientId).max(5),
    /** Client IDs of the Hana console, accepted for OIDC owner actions: [provider, aud]. */
    consoleAudiences: z.array(z.tuple([z.string(), z.string()])),
    /**
     * Who `owner` is (docs/governance-spec.md "Owner = multisig", D81): `account` = a plain NEAR account whose
     * full-access key the scripts read from ~/.near-credentials; `sputnik` = a Sputnik DAO v2 council (`council.dao`,
     * which `owner` must then equal), driven through proposals (scripts/lib/owner-tx.ts).
     */
    ownerKind: z.enum(['account', 'sputnik']).optional(),
    /**
     * The owner council: a Sputnik DAO v2 created by `factory` (the DAO account is `<name>.<factory>`) with exactly
     * three members, 2 of 3 for every proposal kind (contracts/sputnik/policy.json). Present before it becomes the
     * owner (migration: the old owner proposes it, the DAO accepts).
     */
    council: z
      .object({
        factory: nearAccount,
        dao: nearAccount,
        members: z.array(nearAccount).length(3),
      })
      .optional(),
    /** Watchdog accounts (≤ 3) the contract lets cancel, confirm and pause (docs/governance-spec.md "Watchdogs"). */
    watchdogs: z.array(nearAccount).max(3).optional(),
    /**
     * `issuer_key_delay_ms` for `new` (contract allows 0..7 days; D80). deploy-contract refuses less
     * than the security bound 3·(W + T) = 18 min outside dev envs (`delays.ts` `governanceDelayProblems`).
     */
    issuerKeyDelayMs: z.number().int().min(0).max(7 * 24 * 60 * 60 * 1000).optional(),
    /**
     * `governance_delay_ms` for `new` (contract allows 0..30 days; D80). deploy-contract refuses less
     * than 24 h outside dev envs (72 h on mainnet).
     */
    governanceDelayMs: z.number().int().min(0).max(30 * 24 * 60 * 60 * 1000).optional(),
    /**
     * The signer account may keep a full-access key (D86): sandbox-dev only. Refused here on any network but testnet;
     * deploy-contract also refuses it on a non-dev env (`local*`, `sandbox*` only), and a test keeps every committed
     * manifest but sandbox-dev's from setting it. Every other env's signer has only the updater keys the contract
     * installed; deploy-contract blocks on any other key.
     */
    allowSignerFullAccessKey: z.boolean().optional(),
    /**
     * How many confirmations `pnpm deploy:all <env>` asks for (D1051): `one` covers the database changes and the Worker
     * deploy together; `two` asks once before the database changes and again before the Workers (D989's two). Absent:
     * `one` on testnet, `two` on any other network (deployConfirmationsOf). `one` is refused on any network but testnet.
     */
    deployConfirmations: z.enum(['one', 'two']).optional(),
    cloudflare: z.object({
      /**
       * The Cloudflare account every Worker of the env except the watchdog deploys to (the API, its two page Workers,
       * the email issuer, the dashboard Workers and the demo): every `gen` writes it as the config's `account_id`, and
       * refuses a `CLOUDFLARE_ACCOUNT_ID` in the shell that names another account (`cloudflare.ts` accountIdFields,
       * D404). The scripts that run wrangler for these Workers outside a generated config (deploy-check, deploy:env,
       * deploy:prepare, admin `--remote`, …) set `CLOUDFLARE_ACCOUNT_ID` to it (`cloudflare.ts` accountIdEnv), so a login
       * that sees several accounts still reaches this one. Optional: without it wrangler deploys to `CLOUDFLARE_ACCOUNT_ID`
       * or the login's account. Not a secret.
       */
      accountId: z.string().regex(CLOUDFLARE_ACCOUNT_ID_RE, 'A Cloudflare account id is 32 lowercase hex characters').optional(),
      workerName: z.string().min(1),
      d1Name: z.string().min(1),
      /**
       * Region for the Durable Objects every request shares (relayer keys, per-app and owner-action limiters), passed
       * as a location hint when they are first created. Per-IP limiters stay near their client. Optional: without it
       * Cloudflare places each object near the first request that uses it. Changing it creates new objects there.
       */
      durableObjectLocation: z.enum(DO_LOCATION_HINTS).optional(),
    }),
    /**
     * The watchdog service (apps/watchdog, docs/governance-spec.md "Watchdog service"). Optional: an env without it
     * has no watchdog Worker (`gen` for apps/watchdog refuses it). It runs on its own Cloudflare account (D86).
     */
    watchdog: watchdogSchema.optional(),
    /**
     * The partner identity token (docs/identity-token-spec.md, D127): issuer, signer and the public keys of the JWKS.
     * Optional: without it the API answers `/v1/identity/*` with 503 identity_unavailable.
     * `scripts/identity-key.ts <env> init` writes it.
     */
    identityToken: identityTokenSchema.optional(),
    /**
     * The email issuer (apps/email-issuer, docs/email-login-spec.md "Issuer configuration"): iss, Worker and D1, signer,
     * the JWKS's public keys, the user-mail sender. Optional: without it there is no issuer Worker (its `gen` refuses).
     * `scripts/email-issuer.ts <env> init` writes it.
     */
    emailIssuer: emailIssuerSchema.optional(),
    /**
     * NEAR as a wallet chain (D740, D733, D797). Optional, additive. `demoGuestbook`: the account of the hackathon demo
     * contract (`contracts/hana-guestbook`) a user's NEAR wallet writes to through a relayed meta transaction;
     * `deploy-guestbook` deploys it. `demoStamps`: the Journear Passport stamps contract (`contracts/hana-stamps`),
     * `deploy-stamps` deploys it, and it is one of `relay.receivers`. Each a named `.testnet` account of its own
     * (`nearRules`). `demoStampsPublishableKey`: the stamps site's public `pk_test_` app key (D958), for `pnpm
     * deploy:env`. `relay`: the meta-transaction relay (`nearRelaySchema`, `nearRelayRules`).
     */
    near: nearSchema.optional(),
    /**
     * EVM wallet settings (D834–D836). Optional, additive. `sponsor`: gas sponsorship through Journear's own relayer
     * and the pinned EIP-7702 delegate (`evm-sponsor.ts`: `evmSponsorSchema`, `evmSponsorProblems`); absent, the
     * feature is off everywhere. Testnet only. `preview`: the approval window's EVM transaction preview (D976 phase 2,
     * `evm-preview.ts`: `evmPreviewSchema`, `evmPreviewProblems`), two public providers per chain; absent, the window
     * has no preview and its CSP no provider. Testnet `local*`/`sandbox*` envs only (D1076; on in sandbox-dev's manifest),
     * each chain with a pinned Permit2 code hash (checked at build and deploy, `evmPreviewPinProblems`).
     * `mainnet.preview`: the same preview on the staff mainnet demo's mainnets (`evmMainnetPreviewProblems`), in the same
     * shape; testnet `local*`/`sandbox*` envs only, each chain with a pinned Permit2 code hash not awaiting the Tech Lead
     * (`evmMainnetPreviewPinProblems`); absent (every manifest but sandbox-dev's), no mainnet preview and no mainnet provider.
     */
    evm: evmSchema.optional(),
    /**
     * Solana phase 1 (D1095, `solana.ts`: `solanaSchema`, `solanaProblems`): the switch for the Solana row (address,
     * key export, a plain SOL send on devnet) and its devnet providers. Optional; absent, Solana is off. Testnet
     * `local*`/`sandbox*` envs only; off in every checked-in manifest until the Tech Lead approves its wording.
     */
    solana: solanaSchema.optional(),
    /**
     * Sui phase 1 (D1095, `sui.ts`: `suiSchema`, `suiProblems`): the switch for the Sui row (address, key export, a
     * plain SUI send on testnet) and its testnet GraphQL providers. Optional; absent, Sui is off. Testnet
     * `local*`/`sandbox*` envs only; off in every checked-in manifest.
     */
    sui: suiSchema.optional(),
    /**
     * Not a manifest key (D1164): the mainnet providers go in `solana.mainnet` and `sui.mainnet`, where the chain's
     * dev-env rule covers them. Refused loudly rather than dropped, so a misplaced block can't look accepted.
     */
    mainnet: z.never({ error: 'mainnet is not a top-level manifest key: the mainnet providers go in solana.mainnet and sui.mainnet (envs/README.md)' }).optional(),
  })
  .superRefine((m, ctx) => {
    localEnvRules(m, ctx);
    nearRelayRules(m, ctx);
    evmSponsorRules(m, ctx);
    evmPreviewRules(m, ctx);
    solanaRules(m, ctx);
    suiRules(m, ctx);
    for (const field of ['rpc', 'rpcFallback', 'apiUrl'] as const) {
      const value = m[field];
      const problem = value === undefined ? null : endpointUrlProblem(value, m.name) ?? (field === 'apiUrl' ? null : nearHostProblem(value));
      if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `${field} ${problem}` });
    }
    if (m.ckdNetworkKeySource) ckdSourceRules(m.ckdNetworkKeySource, ctx);
    hanaOrigins(m, ctx);
    if (m.watchdog) watchdogRules(m, m.watchdog, ctx);
    if (m.identityToken) identityTokenRules(m, m.identityToken, ctx);
    if (m.emailIssuer) emailIssuerRules(m, m.emailIssuer, ctx);
    governance(m, ctx);
    if (m.near) nearRules(m, m.near, ctx);
    dashboardRules(m, ctx);
    const labels = partnerLabelsProblem(m);
    if (labels) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['partnerLabels', 'enabled'], message: labels });
    const long = longSessionsProblem(m);
    if (long) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['longSessions', 'enabled'], message: long });
    const confirmations = deployConfirmationsProblem(m);
    if (confirmations) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['deployConfirmations'], message: confirmations });
    for (const message of passkeyProblems(m)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['passkey'], message });
    for (const message of approvalWindowProblems(m)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['approvalWindow'], message });
    if (m.removalAlarm !== undefined) for (const message of removalAlarmProblems(m.removalAlarm)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['removalAlarm'], message });
    const noNotice = passkeyEmailIssuerProblem(m);
    if (noNotice) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['passkey'], message: noNotice });
    if (m.rpcFallback !== undefined && m.rpcFallback === m.rpc) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['rpcFallback'], message: 'rpcFallback must be a different endpoint from rpc' });
    } else if (m.rpcFallback !== undefined && !isLocalEnv(m.name) && safeSite(m.rpcFallback) !== null && safeSite(m.rpcFallback) === safeSite(m.rpc)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['rpcFallback'], message: `rpcFallback must be another provider (registrable domain) than rpc outside local* envs (both are ${safeSite(m.rpc)})` });
    }
    for (const p of rpcFallbackSpareProblems(m)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: p.path, message: p.message });
    for (const [i, url] of (m.apiRpcFallbacks ?? []).entries()) {
      const problem = endpointUrlProblem(url, m.name);
      if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['apiRpcFallbacks', i], message: `apiRpcFallbacks[${i}] ${problem}` });
      else if (url === m.rpc) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['apiRpcFallbacks', i], message: 'apiRpcFallbacks must not repeat rpc (it is always asked first)' });
      else if (m.apiRpcFallbacks?.indexOf(url) !== i) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['apiRpcFallbacks', i], message: `apiRpcFallbacks lists ${url} twice` });
    }
    for (const p of nearOperatorProblems(m)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: p.path, message: p.message });
    for (const p of ckdSourceOperatorProblems(m)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: p.path, message: p.message });
    for (const p of operatorConflictProblems(m)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: p.path, message: p.message });
    if (m.emailIssuer && m.rpcFallback === undefined && !isLocalEnv(m.name)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['rpcFallback'], message: 'an env with emailIssuer needs rpcFallback outside local* envs: a linked identity’s path is confirmed on two providers (D263)' });
    }
    const dup = (list: string[]) => list.find((v, i) => list.indexOf(v) !== i);
    for (const field of ['googleClientIds', 'sharedGoogleClientIds'] as const) {
      const d = dup(m[field]);
      if (d !== undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `Duplicate client ID ${d}` });
    }
    // The contract rejects a (provider, aud) that is both a shared client and a scope's client; googleClientIds and
    // the console audiences become clients of the `global` scope.
    const scopeClients = new Set([...m.googleClientIds, ...m.consoleAudiences.filter(([p]) => p === 'google').map(([, a]) => a)]);
    for (const id of m.sharedGoogleClientIds) {
      if (scopeClients.has(id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['sharedGoogleClientIds'], message: `${id} is also in googleClientIds or consoleAudiences; a client is either shared or a scope's own` });
      }
    }
  });

/**
 * D931 (the `local*` guard, docs/partner-platform-spec.md A15): a `local*` env runs on wrangler dev only, so it must be
 * on testnet with its API on a loopback http URL. A real host can then never be `local*`, and the 24 h platform
 * minimum's `local*` exception (the API's `isLocalTestEnv`, which checks the same three things again) can't reach one.
 */
function localEnvRules(m: { name: string; network: string; apiUrl: string }, ctx: z.RefinementCtx): void {
  if (!isLocalEnv(m.name)) return;
  if (m.network !== 'testnet') ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['network'], message: 'a local* env is on testnet only (it runs on wrangler dev, never deployed)' });
  let url: URL | null = null;
  try {
    url = new URL(m.apiUrl);
  } catch {
    url = null;
  }
  if (!url || url.protocol !== 'http:' || !isLoopbackHost(url.hostname)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['apiUrl'], message: 'a local* env has its API on a loopback http URL (http://127.0.0.1:…), so a deployed host is never local*' });
  }
}

/**
 * Why an RPC or API URL can't be used in env `envName`, or null: https everywhere; plain http only for a loopback host
 * in a `local*` env (a local sandbox). Over http anyone on the path answers every view, the pinned CKD key's fetch
 * included (OPER-1).
 */
export function endpointUrlProblem(value: string, envName: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'is not a URL';
  }
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && isLocalEnv(envName) && isLoopbackHost(url.hostname)) return null;
  return 'must be an https URL (http only for a loopback host in local* envs)';
}

/**
 * The API's NEAR RPC fallbacks, in order after `rpc` (D435): `apiRpcFallbacks`, or `rpcFallback` alone when that is
 * unset, or none. The API's gen writes them as `NEAR_RPC_FALLBACKS`.
 */
export function apiRpcFallbacksOf(m: Pick<Manifest, 'apiRpcFallbacks' | 'rpcFallback'>): string[] {
  if (m.apiRpcFallbacks) return [...m.apiRpcFallbacks];
  return m.rpcFallback ? [m.rpcFallback] : [];
}

/** A host as a CSP source may name it: lowercase DNS labels (no `*`, `;`, spaces or other punctuation). */
const NEAR_HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/u;

/**
 * Why a NEAR RPC URL's host can't be one (`rpc`, `rpcFallback`, `rpcFallbackSpares`), or null; after
 * endpointUrlProblem, which has checked the scheme. Its origin goes into the pages' CSP `connect-src`, so the host
 * must be a plain DNS name (a real one under a registrable domain: dnsNameProblem) or a loopback host: never a
 * wildcard such as `*.zan.top`, a `;` that would end the directive, or an IP; and the URL carries no user name or
 * password.
 */
export function nearHostProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'is not a URL';
  }
  if (url.username !== '' || url.password !== '') return 'must not carry a user name or password';
  if (isLoopbackHost(url.hostname)) return null;
  if (!NEAR_HOST_RE.test(url.hostname)) return 'must name a plain DNS host (letters, digits, hyphens and dots; no wildcard or punctuation)';
  const dns = dnsNameProblem(url.hostname);
  return dns === null ? null : `host ${dns}`;
}

/**
 * `rpcFallbackSpares`' own rules, as a list (empty = fine): each is a second provider in `rpcFallback`'s place, so
 * each must be independent of `rpc` as `rpcFallback` must: a usable URL (endpointUrlProblem, nearHostProblem), not `rpc`'s host, and
 * outside `local*` envs not `rpc`'s registrable domain; no host twice in the list (`rpcFallback`'s included: a repeat
 * is the same provider asked again, not another one); and only with `rpcFallback`, the list's first entry.
 */
export function rpcFallbackSpareProblems(m: { name: string; rpc: string; rpcFallback?: string | undefined; rpcFallbackSpares?: readonly string[] | undefined }): { path: (string | number)[]; message: string }[] {
  const out: { path: (string | number)[]; message: string }[] = [];
  if (m.rpcFallbackSpares === undefined) return out;
  if (m.rpcFallback === undefined) out.push({ path: ['rpcFallbackSpares'], message: 'rpcFallbackSpares needs rpcFallback: the spares are asked only after it' });
  const hostOf = (url: string): string | null => {
    try {
      return new URL(url).host.toLowerCase();
    } catch {
      return null;
    }
  };
  const rpcHost = hostOf(m.rpc);
  const seen = new Set<string>();
  const firstHost = m.rpcFallback === undefined ? null : hostOf(m.rpcFallback);
  if (firstHost !== null) seen.add(firstHost);
  for (const [i, url] of m.rpcFallbackSpares.entries()) {
    const at = (message: string) => out.push({ path: ['rpcFallbackSpares', i], message: `rpcFallbackSpares[${i}] ${message}` });
    const problem = endpointUrlProblem(url, m.name) ?? nearHostProblem(url);
    if (problem) {
      at(problem);
      continue;
    }
    const host = hostOf(url)!;
    if (host === rpcHost) at('must be another endpoint (host) than rpc: it stands in for rpcFallback, read beside rpc');
    else if (!isLocalEnv(m.name) && safeSite(url) !== null && safeSite(url) === safeSite(m.rpc)) at(`must be another provider (registrable domain) than rpc outside local* envs (both are ${safeSite(m.rpc)})`);
    else if (seen.has(host)) at(`repeats the host ${host}, already in the list (rpcFallback, then the spares): each entry must be another provider`);
    seen.add(host);
  }
  return out;
}

/** The registrable domain of a URL, or null when it doesn't parse (endpointUrlProblem reports that). */
function safeSite(url: string): string | null {
  try {
    return siteOf(new URL(url).origin);
  } catch {
    return null;
  }
}

/**
 * A recorded CKD key source names distinct hosts on ≥ MIN_CKD_SOURCES registrable domains. (A key reset to a
 * placeholder by hand may leave a stale source; fetch-ckd-key rewrites both together, and the build refuses the
 * placeholder anyway.)
 */
function ckdSourceRules(source: { rpcs: string[] }, ctx: z.RefinementCtx): void {
  if (new Set(source.rpcs).size !== source.rpcs.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ckdNetworkKeySource', 'rpcs'], message: 'ckdNetworkKeySource.rpcs must be distinct' });
  }
  const sites = new Set(source.rpcs.map((h) => siteOf(`https://${h}`)));
  if (sites.size < MIN_CKD_SOURCES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['ckdNetworkKeySource', 'rpcs'],
      message: `ckdNetworkKeySource.rpcs must span at least ${MIN_CKD_SOURCES} providers (registrable domains), got ${sites.size}`,
    });
  }
}

interface GovernanceFields {
  name: string;
  network: string;
  signer: string;
  relayer: string;
  owner: string;
  ownerKind?: 'account' | 'sputnik' | undefined;
  council?: { factory: string; dao: string; members: string[] } | undefined;
  watchdogs?: string[] | undefined;
  allowSignerFullAccessKey?: boolean | undefined;
}

/**
 * Governance fields (docs/governance-spec.md): a council's DAO is `<one label>.<factory>`, its members are three
 * distinct accounts other than the env's own; `ownerKind: "sputnik"` means `owner` is the council's DAO; watchdogs are
 * distinct and none of the env's accounts; a signer full-access key is allowed only in a testnet dev env (D86).
 */
function governance(m: GovernanceFields, ctx: z.RefinementCtx): void {
  const own = new Set([m.signer, m.relayer]);
  if (m.council) {
    const { factory, dao, members } = m.council;
    const name = dao.endsWith(`.${factory}`) ? dao.slice(0, -factory.length - 1) : '';
    if (!name || name.includes('.')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['council', 'dao'], message: `council.dao must be <name>.${factory} (one label, created by the factory)` });
    }
    if (new Set(members).size !== members.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['council', 'members'], message: 'council.members must be distinct' });
    for (const a of members) {
      if (a === dao || own.has(a) || a === m.owner) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['council', 'members'], message: `council member ${a} must not be the DAO, the signer, the relayer or the owner` });
      }
    }
    if (own.has(dao)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['council', 'dao'], message: 'council.dao must not be the signer or the relayer' });
  }
  if (m.ownerKind === 'sputnik') {
    if (!m.council) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ownerKind'], message: 'ownerKind "sputnik" needs a council' });
    else if (m.owner !== m.council.dao) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['owner'], message: `ownerKind "sputnik": owner must be council.dao (${m.council.dao})` });
  }
  const watchdogs = m.watchdogs ?? [];
  if (new Set(watchdogs).size !== watchdogs.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['watchdogs'], message: 'watchdogs must be distinct' });
  for (const w of watchdogs) {
    if (own.has(w) || w === m.owner || w === m.council?.dao || m.council?.members.includes(w)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['watchdogs'], message: `watchdog ${w} must be its own account (not the signer, relayer, owner or a council account)` });
    }
  }
  // The network enum is testnet-only today; this keeps the rule when mainnet manifests become possible. The dev-env
  // rule is deploy-contract's (a schema refusal would break every fixture that renames sandbox-dev).
  if (m.allowSignerFullAccessKey && m.network !== 'testnet') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['allowSignerFullAccessKey'],
      message: 'allowSignerFullAccessKey is refused outside testnet: a mainnet signer never has a full-access key (D86)',
    });
  }
}

/**
 * The demo contracts' accounts, `near.demoGuestbook` (D740) and `near.demoStamps` (D797): on testnet each a named
 * account ending in `.testnet` (a top-level account or a sub-account, never an implicit or `.near` account), and an
 * account of its own: deploy-guestbook and deploy-stamps deploy code to them, so neither may be the signer, the
 * relayer, the owner, the MPC, a governance account or the other demo contract. `demoStamps` is relayed (most of its
 * stamps are meta transactions), so it must be one of `near.relay.receivers`.
 */
function nearRules(
  m: GovernanceFields & { mpc: string; watchdog?: { account: string } | undefined },
  near: { demoGuestbook?: string | undefined; demoStamps?: string | undefined; demoStampsPublishableKey?: string | undefined; relay?: { receivers: string[] } | undefined },
  ctx: z.RefinementCtx,
): void {
  const demos = [
    ['demoGuestbook', 'deploy-guestbook', near.demoGuestbook],
    ['demoStamps', 'deploy-stamps', near.demoStamps],
  ] as const;
  for (const [field, tool, demo] of demos) {
    if (demo === undefined) continue;
    const path = ['near', field];
    if (m.network === 'testnet' && !demo.endsWith('.testnet')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `near.${field} ${demo} must be a .testnet account on testnet` });
    }
    const taken: [string, string | undefined][] = [
      ['signer', m.signer],
      ['relayer', m.relayer],
      ['owner', m.owner],
      ['mpc', m.mpc],
      ['council.factory', m.council?.factory],
      ['council.dao', m.council?.dao],
      ...(m.council?.members ?? []).map((a): [string, string] => ['a council member', a]),
      ...(m.watchdogs ?? []).map((a): [string, string] => ['a watchdog', a]),
      ['watchdog.account', m.watchdog?.account],
      ...(field === 'demoStamps' ? [['near.demoGuestbook', near.demoGuestbook] as [string, string | undefined]] : []),
    ];
    for (const [role, account] of taken) {
      if (account === demo) ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `near.${field} must be its own account, not ${role} (${demo}): ${tool} deploys code to it` });
    }
  }
  if (near.demoStampsPublishableKey !== undefined && near.demoStamps === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['near', 'demoStampsPublishableKey'], message: 'near.demoStampsPublishableKey needs near.demoStamps: it is the stamps site\'s key, and there is no stamps site without the contract' });
  }
  if (near.demoStamps !== undefined && !(near.relay?.receivers ?? []).includes(near.demoStamps)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['near', 'demoStamps'], message: `near.demoStamps ${near.demoStamps} must be one of near.relay.receivers: its stamps are relayed meta transactions` });
  }
}

/**
 * `vaultOrigin`/`authOrigin`: both or neither, each a valid Hana origin for the env, distinct, never `apiUrl`'s origin,
 * and outside dev envs on different sites from each other and from `apiUrl` (the Hana origins host nothing else).
 */
function hanaOrigins(m: { name: string; apiUrl: string; vaultOrigin?: string | undefined; authOrigin?: string | undefined }, ctx: z.RefinementCtx): void {
  const { vaultOrigin, authOrigin } = m;
  if (vaultOrigin === undefined && authOrigin === undefined) return;
  if (vaultOrigin === undefined || authOrigin === undefined) {
    const missing = vaultOrigin === undefined ? 'vaultOrigin' : 'authOrigin';
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [missing], message: 'vaultOrigin and authOrigin are set together or not at all' });
    return;
  }
  let valid = true;
  for (const [field, origin] of [['vaultOrigin', vaultOrigin], ['authOrigin', authOrigin]] as const) {
    const problem = hanaOriginProblem(origin, m.name);
    if (problem) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `${field} ${problem}` });
      valid = false;
    }
  }
  if (!valid) return;
  // Popups authenticate the vault by origin and the vault authenticates the popups the same way: one origin for both
  // would let either page pose as the other.
  if (vaultOrigin === authOrigin) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['authOrigin'], message: 'vaultOrigin and authOrigin must be different origins' });
  } else if (!isDevEnv(m.name) && siteOf(vaultOrigin) === siteOf(authOrigin)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['authOrigin'],
      message: `vaultOrigin and authOrigin must be different sites outside local*/sandbox* envs (both are ${siteOf(vaultOrigin)})`,
    });
  }
  // The partner-callable API on a Hana origin would be same-origin with the vault's storage or the token pages.
  let api: string | null = null;
  try {
    api = new URL(m.apiUrl).origin;
  } catch {
    return; // apiUrl's own check reports it
  }
  for (const [field, origin] of [['vaultOrigin', vaultOrigin], ['authOrigin', authOrigin]] as const) {
    if (origin === api) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `${field} must not be apiUrl's origin (${api})` });
    else if (!isDevEnv(m.name) && siteOf(origin) === siteOf(api)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `${field} must be a different site from apiUrl outside local*/sandbox* envs (both are ${siteOf(api)})` });
    }
  }
}

export type Manifest = z.infer<typeof manifestSchema>;
