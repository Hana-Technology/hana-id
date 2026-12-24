// The RPC and view types of docs/batch-c-spec.md "RPC interfaces" and "Types", as zod schemas (the RPC boundaries
// validate with them) with their TS types. The enum lists are the single source for the databases' CHECK lists: the
// migration tests compare them.
import { urlString, z } from '@hana-id/env/zod';
import { APP_CREATOR_KINDS } from './shared-scope.ts';
import { SIGN_IN_METHODS } from './sign-in-methods.ts';

// ---- enums shared with the migrations ----

export const ENVIRONMENTS = ['test', 'live'] as const;
/**
 * A new app's limits on how long a wallet stays unlocked in one browser ('session' mode; D967): how long after the
 * sign-in at most (`apps.session_ttl_ms`) and how long without use (`apps.idle_ttl_ms`). Both are the longest an app
 * may choose in an env without longer sessions, 23 h 50 min (10 min under a 24 h session), so a sign-in lasts about a
 * day, used or not. They are NOT raised where an env turns sessions of up to 7 days on (D1008): there an app's owner
 * or staff may set up to 7 days less 10 minutes, and whether new or existing apps get it by default is undecided.
 * Every writer that inserts an app names both columns with these: the columns' own DEFAULTs (12 h and 2 h, migration
 * 0003; SQLite can't change a DEFAULT without rebuilding the table) are reached by no writer, which a test holds.
 */
export const DEFAULT_SESSION_TTL_MS = 85_800_000;
export const DEFAULT_IDLE_TTL_MS = 85_800_000;
export const ROLES = ['owner', 'viewer'] as const;
/**
 * Who wrote an `app_changes` row (the API's ledger; its trigger `app_changes_actor_kind`, migration 0027). `platform`
 * is a network's backend through its platform key (D916; docs/partner-platform-spec.md): the ledger and the views can
 * hold and show it, and nothing acts as it yet (the `actor` union below has no `platform` member).
 */
export const ACTOR_KINDS = ['member', 'hana', 'system', 'link', 'platform'] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];
/** Who wrote a console `audit_log` row (CONSOLE_DB's CHECK): the console's own actors only, never `platform`. */
export const AUDIT_LOG_ACTOR_KINDS = ['member', 'hana', 'system', 'link'] as const;
/** Who proposed a guarded change (`guarded_changes.proposed_by_kind`; its triggers, migration 0027). */
export const PROPOSER_KINDS = ['member', 'hana', 'system', 'platform'] as const;
export type ProposerKind = (typeof PROPOSER_KINDS)[number];
export const GUARDED_CHANGE_KINDS = ['origin_add', 'policy_set', 'raw_sign_on'] as const;
export const GUARDED_CHANGE_STATUSES = ['pending', 'active', 'cancelled', 'ended'] as const;
export const WAIVERS = ['loopback', 'no_session'] as const;
export const SECURITY_EVENT_KINDS = ['drift', 'breaker', 'owner_cap', 'owner_allowance_low', 'home_budget_high', 'near_relay_budget_high', 'near_relay_balance_low', 'evm_relay_budget_high', 'evm_relay_balance_low', 'evm_relay_stuck', 'evm_relay_receipt_odd', 'evm_relay_nonce_taken', 'evm_billing_late', 'near_billing_late', 'evm_relay_closed_slot_mined', 'neon_compute_high', 'evm_relay_auto_resumed', 'label_proposed', 'label_blocked', 'label_live', 'platform_quota', 'platform_auth_failures', 'link_lookup_volume', 'shared_wallet_policy', 'shared_scope_unmarked', 'home_address_mismatch', 'passkey_first_time_high', 'passkey_verifier_mismatch', 'fingerprint_mismatch', 'fingerprint_conflict', 'fingerprint_withdrawals_held', 'lookup_budget_exhausted', 'early_addresses_discarded', 'fingerprint_record_unverified', 'fingerprint_write_volume', 'passkey_removal_burst', 'sessions_floor_raised', 'usage_rollup_stale', 'one_wallet'] as const;
export const ORG_KINDS = ['partner', 'internal'] as const;
export const ORG_STATUSES = ['active', 'frozen'] as const;
export const GRANTOR_KINDS = ['member', 'hana'] as const;
export const AUTH_FLOW_PURPOSES = ['login', 'step_up'] as const;
export const AUTH_FLOW_SCOPES = ['openid email', 'openid'] as const;
export const AUDIT_OUTCOMES = ['ok', 'failed'] as const;
/** Fresh sign-in kinds (docs/batch-c-spec.md "Fresh sign-in"). */
export const STEP_UP_KINDS = [
  'origin.add',
  'policy.set',
  'raw_sign.on',
  'app.resume',
  'app.settings',
  'owner_action',
  'member.invite',
  'member.role',
  'member.remove',
  'org.policy',
  /** D894: a partner label document proposed (a guarded change) or removed (immediate), both bound to the change. */
  'labels.set',
  'labels.remove',
  /**
   * D918: a platform key registered by an on-chain owner of each scope it names, a staff-registered key accepted (which
   * counts as its confirmation), and a waiting key confirmed so it is in force at once. Revoking and cancelling are
   * immediate owner routes (kill switches), with no fresh sign-in.
   */
  'platform.key_add',
  'platform.key_accept',
  'platform.key_confirm',
  /**
   * D931: an owner's confirmation of web addresses the platform asked for (or staff added to a shared wallet), bound to
   * exactly that set (layouts.ts originConfirmDigest); they are in force at once.
   */
  'origin.confirm',
] as const;
export const OWNER_ACTION_METHODS = ['propose_change', 'execute_change', 'cancel_change', 'remove_client', 'disable_shared_login'] as const;

/** `apps.suspended_by` bits: Hana per app, Hana for the whole org, the partner. Active iff 0. */
export const SUSPENSION_BITS = { hana: 1, org: 2, partner: 4 } as const;

// ---- result envelope and codes ----

export const RPC_CODES = [
  'bad_request',
  'not_found',
  'forbidden',
  'version_conflict',
  'already_applied',
  'not_owner',
  'origin_refused',
  'policy_invalid',
  'token_used',
  'near_unavailable',
  'rate_limited',
  'key_limit',
  /** One more owner than an organisation may have (owner-limit.ts). */
  'owner_limit',
  'env_mismatch',
  'scope_conflict',
  'not_pending',
  'conflict',
  'no_security_contact',
  'invalid_client_proof',
  'owner_nonce_mismatch',
  'passkeys_required',
  /** D894: a partner label document the parser or the server's rules refuse (the problems are listed in `error`). */
  'label_invalid',
  /** D925: a Support ID that more than one person of the org holds (40 bits collide rarely): ask for the User ID. */
  'ambiguous',
  'internal',
] as const;
export type RpcCode = (typeof RPC_CODES)[number];
export const rpcCode = z.enum(RPC_CODES);

/** RpcCode → HTTP status in the console and admin BFFs. */
export const RPC_HTTP_STATUS: Record<RpcCode, number> = {
  bad_request: 400,
  origin_refused: 400,
  policy_invalid: 400,
  label_invalid: 400,
  env_mismatch: 400,
  invalid_client_proof: 400,
  forbidden: 403,
  not_owner: 403,
  not_found: 404,
  version_conflict: 409,
  already_applied: 409,
  token_used: 409,
  scope_conflict: 409,
  not_pending: 409,
  conflict: 409,
  key_limit: 409,
  owner_limit: 409,
  ambiguous: 409,
  no_security_contact: 409,
  owner_nonce_mismatch: 409,
  passkeys_required: 403,
  rate_limited: 429,
  internal: 500,
  near_unavailable: 503,
};

/** Codes only the console BFF answers, with their status. */
export const CONSOLE_ERROR_STATUS = {
  unauthenticated: 401,
  csrf: 403,
  not_invited: 403,
  invite_invalid: 403,
  user_disabled: 403,
  org_frozen: 403,
  step_up_required: 403,
  already_member: 409,
  step_up_expired: 409,
  logo_type: 400,
  logo_too_large: 413,
  rate_limited: 429,
} as const;
export type ConsoleErrorCode = keyof typeof CONSOLE_ERROR_STATUS;

/** Every RPC answers `{ok: true, …}` or `{ok: false, code, error?}`. */
export type RpcOk<T extends object> = { ok: true } & T;
export type RpcFail = { ok: false; code: RpcCode; error?: string };
export type Rpc<T extends object> = Promise<RpcOk<T> | RpcFail>;

export const rpcFail = z.object({ ok: z.literal(false), code: rpcCode, error: z.string().max(500).optional() }).strict();
export const rpcResult = <T extends z.ZodRawShape>(shape: T) => z.union([z.object({ ok: z.literal(true), ...shape }).strict(), rpcFail]);

/** The BFFs' error body: `{error: {code, message}}`. */
export const errorBody = z.object({ error: z.object({ code: z.string().min(1), message: z.string() }).strict() }).strict();

// ---- primitives ----

/** UTC day, YYYY-MM-DD, a real calendar date. */
export const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'Not a calendar date');
export type Day = z.infer<typeof day>;
/** A month, YYYY-MM. */
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/u);
export const role = z.enum(ROLES);
export type Role = z.infer<typeof role>;
export const environment = z.enum(ENVIRONMENTS);
export const ms = z.number().int().nonnegative();
const id = z.string().min(1).max(128);
const email = z.string().email().max(254);
/** A request id: the idempotency key of every write (`app_changes.request_id`, the ledger's `request_id`). */
export const requestId = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/u);
/** b64url of 32 bytes (sha256 values passed over RPC). */
export const b64url32 = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
const decimal = z.string().regex(/^(0|[1-9]\d*)$/u);

// ---- actors and context ----

export const actor = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('member'), id, sub: z.string().min(1).max(255), email, sessionHash: b64url32 }).strict(),
  z.object({ kind: z.literal('hana'), id: z.string().min(1).max(255), email }).strict(),
  z.object({ kind: z.literal('system'), id }).strict(),
  z.object({ kind: z.literal('link'), id }).strict(),
]);
export type Actor = z.infer<typeof actor>;

export const ctx = z.object({ actor, requestId, clientIp: z.string().min(1).max(64) });
export type Ctx = z.infer<typeof ctx>;

// ---- views (docs/batch-c-spec.md "Types") ----

export const keyView = z
  .object({ id, prefix: z.enum(['pk_test_', 'pk_live_']), key: z.string(), createdBy: z.string(), createdAt: ms, revokedAt: ms.optional() })
  .strict();
export type KeyView = z.infer<typeof keyView>;

export const guardedChange = z
  .object({
    id,
    appId: id,
    kind: z.enum(GUARDED_CHANGE_KINDS),
    origin: z.string().optional(),
    display: z.string().optional(),
    idn: z.boolean().optional(),
    policyId: z.string().regex(/^[0-9a-f]{64}$/u).optional(),
    status: z.enum(GUARDED_CHANGE_STATUSES),
    proposedByKind: z.enum(PROPOSER_KINDS),
    proposedBy: z.string(),
    proposedAt: ms,
    requestCountry: z.string().optional(),
    waiver: z.enum(WAIVERS).optional(),
    notifiedAt: ms.optional(),
    activeFrom: ms.nullable().optional(),
    expeditedBy: z.string().optional(),
    cancelledBy: z.string().optional(),
    cancelledAt: ms.optional(),
    /** D931: the proposing request (its web addresses are confirmed together), for a platform or four-eyes proposal. */
    requestId: z.string().optional(),
    /** D931: a staff proposal under four eyes (a platform-created app or a shared wallet): it waits for a second person. */
    secondPerson: z.boolean().optional(),
    /** D931: when a second person confirmed it (it came into force then), and whether an owner or staff. */
    confirmedAt: ms.optional(),
    confirmedByKind: z.enum(['member', 'hana']).optional(),
    /**
     * D934: an origin add whose web address the app may use only inside a frame (inside one of its other web
     * addresses, as a network's widget), as its gate row holds it (migration 0035).
     */
    frameOnly: z.literal(true).optional(),
  })
  .strict();
export type GuardedChange = z.infer<typeof guardedChange>;

export const appSummary = z
  .object({
    id,
    name: z.string(),
    scopeId: z.string(),
    environment,
    suspendedBy: z.number().int().min(0).max(7),
    deleted: z.boolean(),
    activeOrigins: z.number().int().nonnegative(),
    pendingChanges: z.number().int().nonnegative(),
    logoUrl: urlString().optional(),
    /** Email login is on (`apps.login_methods` lists it; an API before batch 9's build omits it). */
    emailOn: z.boolean().optional(),
    /**
     * D925: the app's scope is marked as shared (`scopes.app_user_ids`), so the Users screen offers its owners the search
     * across apps. An API before D925's build omits it in the list (the detail has had it since D915).
     */
    sharedScope: z.boolean().optional(),
    /** D930: who created the app (`platform`: a network's backend through its platform key), for the list's marker. */
    createdByKind: z.enum(APP_CREATOR_KINDS).optional(),
    createdAt: ms,
  })
  .strict();
export type AppSummary = z.infer<typeof appSummary>;

export const appDetail = appSummary
  .extend({
    orgId: id,
    originsVersion: z.number().int().nonnegative(),
    settingsVersion: z.number().int().nonnegative(),
    /** The partner's view only: how long after its notice email a web address an owner adds works (0: at once); null when not configured. An older API omits it. */
    ownerAddWaitMs: ms.nullable().optional(),
    origins: z.array(z.object({ origin: z.string(), display: z.string(), idn: z.boolean(), activeFrom: ms.nullable(), changeId: id.optional(), frameOnly: z.literal(true).optional() }).strict()),
    settings: z
      .object({
        persistence: z.enum(['session', 'none']),
        sessionTtlMs: ms,
        idleTtlMs: ms,
        googleWebClientId: z.string().nullable(),
        rawSign: z.enum(['off', 'approval']),
        policy: z.object({ policyId: z.string().regex(/^[0-9a-f]{64}$/u), label: z.string(), json: z.unknown().optional() }).strict().nullable(),
        /** D411: `identity_email` (an API before migration 0014's build omits it). */
        identityEmail: z.enum(['off', 'on_request', 'at_login']).optional(),
        /** `apps.login_methods` (an API before batch 9's build omits it): who may sign in. */
        loginMethods: z.enum(SIGN_IN_METHODS).optional(),
        /** Only for an email-only app: whether Google can be added to it here (the env's `addGoogleToEmailOnly` switch). */
        canAddGoogle: z.boolean().optional(),
        /**
         * D1008: the longest `sessionTtlMs` this env takes (23 h 50 min, or 7 days less 10 minutes where the env's longer
         * sessions are on). An API before that build omits it: the forms then use 23 h 50 min.
         */
        sessionTtlMaxMs: ms.optional(),
        /**
         * Hana's mainnet demo exception (D428): in the staff view (AdminRpc.getApp) only, where staff set it; a partner's
         * view (ConsoleRpc.getApp) leaves it out.
         */
        mainnetDemo: z.boolean().optional(),
      })
      .strict(),
    /**
     * D915 (migration 0026): the app's scope is marked as shared by several partners' apps (`scopes.app_user_ids`), and
     * who created the app. `sharedWallet` is `autoApproveRefused` of the two: no auto-approve policy, and the screens
     * hide the policy editor. An API before 0026's build omits all three.
     */
    sharedScope: z.boolean().optional(),
    createdByKind: z.enum(APP_CREATOR_KINDS).optional(),
    sharedWallet: z.boolean().optional(),
    /**
     * D919 (migration 0030): which User ID the app gives its users, fixed at creation: `scope`, the person's one User ID
     * for every app of the scope; `app`, an ID of the app's own (an app created on a scope marked as shared). An API
     * before 0030's build omits it.
     */
    userIds: z.enum(['scope', 'app']).optional(),
    /** Another app (not deleted) is on the same wallet settings, so their ways to sign in change together; absent: none. */
    otherAppsOnWallet: z.literal(true).optional(),
    /** D930: the platform key (`pkc_…`) that created the app, for an app the platform created. */
    createdByKey: z.string().regex(/^pkc_[1-9A-HJ-NP-Za-km-z]{12,17}$/u).optional(),
    /**
     * D930: who holds the partner suspension (bit 4) while it is set: `member` (an owner in the console, or staff on
     * that bit) or `platform` (the org's backend through its platform key, which may lift only its own).
     */
    partnerBitBy: z.enum(['member', 'platform']).optional(),
    changes: z.array(guardedChange),
    keys: z.array(keyView),
  })
  .strict();
export type AppDetail = z.infer<typeof appDetail>;

export const usageRow = z
  .object({
    orgId: id,
    appId: id.optional(),
    scopeId: z.string().optional(),
    period: z.union([day, month]),
    logins: z.number().int().nonnegative(),
    derives: z.number().int().nonnegative(),
    revokes: z.number().int().nonnegative(),
    unlocks: z.number().int().nonnegative(),
    ownerActions: z.number().int().nonnegative(),
    /** C12 (D324): ok link, link_cancel and link_unlink relays (email login), and identity tokens minted (D223). */
    linkActions: z.number().int().nonnegative().optional(),
    identityTokens: z.number().int().nonnegative().optional(),
    /**
     * What the row is about: an app, a scope's owner actions, or a scope's Hana Home logins (a user opening their wallet
     * from Hana Home; such a row has no appId, and its gas is that of those logins only). Absent on rows made before
     * Hana Home logins were counted: then a row without an appId is a scope's owner actions.
     */
    kind: z.enum(['app', 'scope', 'home']).optional(),
    /** Hana Home logins that released a key (only on a `home` row). */
    homeLogins: z.number().int().nonnegative().optional(),
    activeUsers: z.number().int().nonnegative().optional(),
    newUsers: z.number().int().nonnegative(),
    failuresByCode: z.record(z.string(), z.number().int().nonnegative()),
    tgas: z.string(),
    relayedRejectedTgas: z.string(),
    errorTgas: z.string(),
    burntYocto: decimal,
    /** The relayed-then-rejected part of burntYocto and of usdMicros (D91: not billed by default). */
    relayedRejectedBurntYocto: decimal.optional(),
    usdMicros: decimal.optional(),
    relayedRejectedUsdMicros: decimal.optional(),
    p50: z.object({ login: z.number().optional(), derive: z.number().optional() }).strict(),
    p95: z.object({ login: z.number().optional(), derive: z.number().optional() }).strict(),
    unsettled: z.number().int().nonnegative(),
    /** Events of the row received after the as_of of the month's statement (late events; Hana handles them by hand). */
    afterStatement: z.number().int().nonnegative().optional(),
  })
  .strict();
export type UsageRow = z.infer<typeof usageRow>;

export const statementMeta = z
  .object({ orgId: id, month, asOf: ms, csvSha256: z.string().regex(/^[0-9a-f]{64}$/u), pdfSha256: z.string().regex(/^[0-9a-f]{64}$/u).optional(), issuedBy: z.string(), issuedAt: ms })
  .strict();
export type StatementMeta = z.infer<typeof statementMeta>;

export const appChange = z
  .object({
    seq: z.number().int().positive(),
    at: ms,
    orgId: id,
    appId: id.optional(),
    scopeId: z.string().optional(),
    kind: z.string().min(1),
    detail: z.record(z.string(), z.unknown()),
    actorKind: z.enum(ACTOR_KINDS),
    actorId: z.string(),
    actorSub: z.string().optional(),
    requestId: z.string(),
  })
  .strict();
export type AppChange = z.infer<typeof appChange>;

export const securityEvent = z
  .object({
    id,
    detectedAt: ms,
    kind: z.enum(SECURITY_EVENT_KINDS),
    orgId: id.optional(),
    appId: id.optional(),
    scopeId: z.string().optional(),
    detail: z.record(z.string(), z.unknown()),
    notifiedAt: ms.optional(),
  })
  .strict();
export type SecurityEvent = z.infer<typeof securityEvent>;

export const scopeRow = z.object({ scopeId: z.string(), orgId: id, environment, assignedAt: ms }).strict();
export type ScopeRow = z.infer<typeof scopeRow>;

export const ownerActionBody = z.object({ method: z.enum(OWNER_ACTION_METHODS), args: z.record(z.string(), z.unknown()) }).strict();
export type OwnerActionBody = z.infer<typeof ownerActionBody>;

// StaffRpc views mirror their CONSOLE_DB rows with allowlisted columns only: never token_hash, cancel_token_hash or
// cookies (docs/batch-c-spec.md "Types").

export const orgView = z
  .object({ id, name: z.string(), kind: z.enum(ORG_KINDS), status: z.enum(ORG_STATUSES), requiredHd: z.string().optional(), createdAt: ms, contractRef: z.string().optional(), billingEmail: email.optional() })
  .strict();
export type OrgView = z.infer<typeof orgView>;

export const memberView = z
  .object({ orgId: id, userId: id, email, sub: z.string().optional(), role, roleSince: ms, addedBy: z.string(), addedAt: ms, disabled: z.boolean(), pendingOwnerFrom: ms.optional() })
  .strict();
export type MemberView = z.infer<typeof memberView>;

export const inviteView = z
  .object({
    id,
    email,
    orgId: id.optional(),
    newOrgName: z.string().optional(),
    /** The kind of the org a new-org invite creates (`invites.new_org_kind`, D242); set exactly with `newOrgName`. Additive (D696). */
    newOrgKind: z.enum(ORG_KINDS).optional(),
    role,
    createdByKind: z.enum(GRANTOR_KINDS),
    createdBy: z.string(),
    notifiedAt: ms.optional(),
    createdAt: ms,
    expiresAt: ms,
    acceptedAt: ms.optional(),
    acceptedUserId: id.optional(),
    revokedAt: ms.optional(),
  })
  .strict();
export type InviteView = z.infer<typeof inviteView>;

export const ownerGrantView = z
  .object({
    id,
    orgId: id,
    userId: id.optional(),
    inviteId: id.optional(),
    grantedByKind: z.enum(GRANTOR_KINDS),
    grantedBy: z.string(),
    createdAt: ms,
    notifiedAt: ms.optional(),
    ownerFrom: ms.optional(),
    cancelledAt: ms.optional(),
    appliedAt: ms.optional(),
  })
  .strict();
export type OwnerGrantView = z.infer<typeof ownerGrantView>;

export const auditRow = z
  .object({
    seq: z.number().int().positive(),
    at: ms,
    actorKind: z.enum(AUDIT_LOG_ACTOR_KINDS),
    actorId: z.string(),
    actorEmail: z.string().optional(),
    actorSub: z.string().optional(),
    orgId: id.optional(),
    appId: id.optional(),
    action: z.string().min(1),
    target: z.string().optional(),
    details: z.record(z.string(), z.unknown()),
    stepUpId: id.optional(),
    requestId: z.string(),
    nearTx: z.string().optional(),
    country: z.string().optional(),
    outcome: z.enum(AUDIT_OUTCOMES),
  })
  .strict();
export type AuditRow = z.infer<typeof auditRow>;
