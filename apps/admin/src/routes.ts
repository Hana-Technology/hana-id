// The staff BFF (docs/batch-c-spec.md "Admin BFF routes"; D278): every route runs after the Access check and the CSRF
// rules (index.ts), with the staff actor, and calls `AdminRpc` (API) or `StaffRpc` (console). Each handler builds its
// RPC input from named fields only (the body can't set the actor, the request id or a field the route doesn't take);
// the RPCs validate every value with console-core's strict schemas, so a malformed one is their `bad_request`. Answers
// are the RPC's fields without `ok`, or `{error: {code, message}}` with the console-core status.
//
// The org methods of AdminRpc take the app's `orgId` (a backstop filter, as for the console), so the app routes carry
// it: in the body of writes, as `?org=` on reads.
//
// C12's reports, statements, rates and exports (report-routes.ts); C14's "Security & monitoring" (the watchdog through
// monitoring.ts, the governance snapshot), the pending-upgrades page and the playbooks (playbooks.ts); C13's retention
// screen (retention-routes.ts); C8b's Users screen (users.ts: `/api/users/search`, `/find`, `/get`, D275, and the
// staff member's own read counts, `/api/me/directory-reads`, D951); C15's
// Support ID lookup (`POST /api/support/lookup`, support.ts). D843's "Gas sponsorship" (evm-relay.ts). D894's
// "Partner labels" (partner-labels.ts).
import { ACCESS_JWT_HEADER } from '@hana-id/oidc';
import { type AppChange, type AuditRow, DIRECTORY_AUDIT_ACTIONS, type DirectoryAuditRow, type MemberView, NEW_ORG_INVITES_MAX, PLATFORM_CALLS_PAGE, PLATFORM_QUEUE_LIMIT, SHARED_SCOPE_TEST_ONLY } from '@hana-id/console-core';
import type { Env } from './env.ts';
import { auditCsv } from './export.ts';
import { errorResponse, json, readJson } from './http.ts';
import { errorName, log } from './log.ts';
import { exportFileRoute, exportRoute, issueRoute, rateOverrideRoute, ratesRoute, reportsRoute, statementRoute, statementsListRoute } from './report-routes.ts';
import { ackRoute, actionsRoute, alertsRoute, monitoringRoute, pendingUpgradesRoute } from './monitoring.ts';
import { getPlaybookRoute, listPlaybooksRoute } from './playbooks.ts';
import { retentionRoute } from './retention-routes.ts';
import { securityView } from './security.ts';
import { statusRoute } from './status.ts';
import { evmRelayActRoute, evmRelayDetailRoute } from './evm-relay.ts';
import { labelActRoute, labelControlRoute, labelRoute, labelsRoute } from './partner-labels.ts';
import { directoryReadsRoute, usersFindRoute, usersGetRoute, usersSearchRoute } from './users.ts';
import { supportLookupRoute } from './support.ts';
import { issuerViewRoute, linksViewRoute } from './email-views.ts';
import { type StaffRequest, staffCtx } from './rpc.ts';
import { scopeRegistrationOf } from './scope-registration.ts';

export interface RouteCtx {
  request: Request;
  env: Env;
  staff: StaffRequest;
  url: URL;
  params: Record<string, string>;
  /** The JSON body as an object (`{}` when empty); a non-object body is refused before the handler runs. */
  body: Record<string, unknown>;
}

type Handler = (c: RouteCtx) => Promise<Response>;

interface Route {
  method: 'GET' | 'POST' | 'PUT';
  pattern: string;
  handler: Handler;
}

type RpcAnswer = { ok: true; [k: string]: unknown } | { ok: false; code: string; error?: string };

/** The RPC's answer as HTTP. A call that throws (the other Worker unreachable) is 503 `upstream_unavailable`. */
export async function answer(route: string, staff: StaffRequest, call: () => Promise<RpcAnswer>, shape?: (r: Record<string, unknown>) => unknown): Promise<Response> {
  let a: RpcAnswer;
  try {
    a = await call();
  } catch (err) {
    log({ event: 'bff', route, requestId: staff.requestId, outcome: 'error', code: 'upstream_unavailable', error: errorName(err) }, 'error');
    return errorResponse('upstream_unavailable');
  }
  if (!a.ok) {
    log({ event: 'bff', route, requestId: staff.requestId, outcome: 'rejected', code: a.code });
    return errorResponse(a.code as Parameters<typeof errorResponse>[0], a.error);
  }
  log({ event: 'bff', route, requestId: staff.requestId, outcome: 'ok' });
  const { ok: _ok, ...rest } = a;
  return json(200, shape ? shape(rest) : rest);
}

/**
 * One write of the API's freeze mirror (D918): `ok`, `held` (an unfreeze inside the grace after the last freeze), or
 * `failed` (logged at error level).
 */
async function mirrorWrite(env: Env, staff: StaffRequest, orgId: string, frozen: boolean): Promise<'ok' | 'held' | 'failed'> {
  try {
    const r = await env.API.setPlatformOrgFrozen({ ...staffCtx(staff), orgId, frozen });
    if (r.ok) return 'ok';
    if (!frozen && r.code === 'conflict') {
      log({ event: 'bff', route: 'POST /api/orgs/:org/freeze', requestId: staff.requestId, outcome: 'rejected', code: 'mirror_held', step: 'platform_mirror' }, 'warn');
      return 'held';
    }
    log({ event: 'bff', route: 'POST /api/orgs/:org/freeze', requestId: staff.requestId, outcome: 'rejected', code: r.code, step: 'platform_mirror' }, 'error');
  } catch (err) {
    log({ event: 'bff', route: 'POST /api/orgs/:org/freeze', requestId: staff.requestId, outcome: 'error', code: 'upstream_unavailable', step: 'platform_mirror', error: errorName(err) }, 'error');
  }
  return 'failed';
}

/**
 * The staff freeze and unfreeze with the API's mirror (D918, the mirror's rule in docs/security.md):
 * - freeze: the mirror (it only tightens), then the console, then the mirror again, so the latest freeze of the mirror
 *   is after the console's and any unfreeze racing it falls inside the grace. If the console's freeze fails, the answer
 *   says the keys were stopped anyway and the hourly check turns them back on (the console stays active);
 * - unfreeze: the console, then a fresh read of it, then the mirror only if the console reads active. Inside the grace
 *   after a freeze the mirror stays frozen and the answer says the hourly check frees it.
 */
export async function staffFreeze(c: RouteCtx, frozen: boolean): Promise<Response> {
  const orgId = c.params.org!;
  const route = 'POST /api/orgs/:org/freeze';
  if (frozen) {
    const first = await mirrorWrite(c.env, c.staff, orgId, true);
    const res = await answer(route, c.staff, () => c.env.CONSOLE.freezeOrg({ ...staffCtx(c.staff), orgId, frozen }));
    if (!res.ok) {
      if (first !== 'ok') return res;
      log({ event: 'bff', route, requestId: c.staff.requestId, outcome: 'rejected', code: 'console_freeze_failed', step: 'platform_mirror' }, 'error');
      return json(res.status, { error: { code: 'console_freeze_failed', message: `The organisation wasn’t frozen (HTTP ${res.status}), but its platform keys were already stopped. Press Freeze again. If it stays unfrozen, the hourly check turns its platform keys back on.` } });
    }
    const second = await mirrorWrite(c.env, c.staff, orgId, true);
    return first === 'ok' || second === 'ok' ? json(200, { platformMirrored: true }) : mirrorFailed(true);
  }
  const res = await answer(route, c.staff, () => c.env.CONSOLE.freezeOrg({ ...staffCtx(c.staff), orgId, frozen }));
  if (!res.ok) return res;
  let status: string | null = null;
  try {
    const now = await c.env.CONSOLE.getOrg({ ...staffCtx(c.staff), orgId });
    status = now.ok ? now.org.status : null;
  } catch (err) {
    log({ event: 'bff', route, requestId: c.staff.requestId, outcome: 'error', code: 'upstream_unavailable', step: 'platform_mirror', error: errorName(err) }, 'error');
  }
  if (status !== 'active') {
    // Frozen again meanwhile (another staff member), or unreadable: the mirror stays as it is.
    log({ event: 'bff', route, requestId: c.staff.requestId, outcome: 'rejected', code: status === null ? 'console_unreadable' : 'frozen_meanwhile', step: 'platform_mirror' }, 'warn');
    return mirrorFailed(false);
  }
  const w = await mirrorWrite(c.env, c.staff, orgId, false);
  if (w === 'ok') return json(200, { platformMirrored: true });
  if (w === 'held')
    return json(409, { error: { code: 'mirror_held', message: 'The organisation is unfrozen. Its platform keys were stopped less than 10 minutes ago, so they stay stopped for now; the hourly check turns them back on.' } });
  return mirrorFailed(false);
}

const mirrorFailed = (frozen: boolean): Response =>
  json(502, {
    error: {
      code: 'mirror_failed',
      message: frozen
        ? 'The organisation is frozen, but its platform keys weren’t updated. Press Freeze again; the hourly check repeats it too.'
        : 'The organisation is unfrozen, but its platform keys weren’t turned back on. Press Unfreeze again; the hourly check repeats it too.',
    },
  });

const pick = (b: Record<string, unknown>, ...keys: string[]): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (b[k] !== undefined) out[k] = b[k];
  return out;
};

/** A query parameter as an integer when it is one (else the raw string, which the RPC's schema refuses). */
const intParam = (v: string | null): number | string | undefined => (v === null || v === '' ? undefined : /^\d{1,16}$/u.test(v) ? Number(v) : v);

/** The owners' subs of an org (members in force as owners, not disabled): `createApp` and `assignScopeOrg` need them. */
async function ownerSubs(c: RouteCtx, orgId: unknown): Promise<{ ok: true; subs: string[] } | { ok: false; res: Response }> {
  let r;
  try {
    r = await c.env.CONSOLE.listMembers({ ...staffCtx(c.staff), orgId });
  } catch (err) {
    log({ event: 'bff', route: 'owner_subs', requestId: c.staff.requestId, outcome: 'error', code: 'upstream_unavailable', error: errorName(err) }, 'error');
    return { ok: false, res: errorResponse('upstream_unavailable') };
  }
  if (!r.ok) return { ok: false, res: errorResponse(r.code, r.error) };
  return { ok: true, subs: ownersOf(r.members).map((m) => m.sub!) };
}

export const ownersOf = (members: MemberView[]): MemberView[] => members.filter((m) => m.role === 'owner' && !m.disabled && typeof m.sub === 'string' && m.sub.length > 0);

/** The audit filters from the query string (all optional; the RPC's schema checks each). */
export function auditFilters(url: URL): Record<string, unknown> {
  const f: Record<string, unknown> = {};
  // Never `target` (a person's audit reference, D925): it isn't taken from a URL at all; the POST forms take it in the body.
  for (const k of ['orgId', 'appId', 'actorKind', 'actorId', 'action']) {
    const v = url.searchParams.get(k);
    if (v) f[k] = v;
  }
  for (const k of ['from', 'to']) {
    const v = intParam(url.searchParams.get(k));
    if (v !== undefined) f[k] = v;
  }
  return f;
}

/**
 * The URL's filters plus the body's `target` (D925 after PR 153's review): a person's audit reference stays out of every
 * URL (browser history, logs, referrers), as the Users screen's queries do (D410). The RPC's schema checks its form.
 */
const auditFiltersWithTarget = (c: RouteCtx): Record<string, unknown> => ({ ...auditFilters(c.url), ...(c.body.target !== undefined ? { target: c.body.target } : {}) });

/** The audit view's answer for `filters` (GET with the URL's, POST with the body's `target` too). */
async function auditRoute(c: RouteCtx, filters: Record<string, unknown>): Promise<Response> {
  const ctx = staffCtx(c.staff);
  const cursor = c.url.searchParams.get('cursor');
  const changesBefore = intParam(c.url.searchParams.get('changesBefore'));
  let audit, changes: { ok: true; changes: AppChange[] } | { ok: false; code: string; error?: string } | null = null;
  try {
    [audit, changes] = await Promise.all([
      c.env.CONSOLE.queryAudit({ ...ctx, filters, limit: 100, ...(cursor ? { cursor } : {}) }),
      typeof filters.orgId === 'string' ? c.env.API.listChanges({ ...ctx, orgId: filters.orgId, limit: 100, ...(changesBefore !== undefined ? { beforeSeq: changesBefore } : {}) }) : Promise.resolve(null),
    ]);
  } catch (err) {
    log({ event: 'bff', route: 'GET|POST /api/audit', requestId: c.staff.requestId, outcome: 'error', code: 'upstream_unavailable', error: errorName(err) }, 'error');
    return errorResponse('upstream_unavailable');
  }
  if (!audit.ok) return errorResponse(audit.code, audit.error);
  if (changes && !changes.ok) return errorResponse(changes.code as Parameters<typeof errorResponse>[0], changes.error);
  return json(200, { rows: audit.rows as AuditRow[], ...(audit.next ? { next: audit.next } : {}), changes: changes?.changes ?? null, directory: await directoryAudit(c) });
}

/**
 * The audit view's third source (D275): the email issuer's staff audit (`DirectoryRpc.auditSince`, newest first): every
 * Users-screen read and the issuer's own staff actions, filterable by staff email (`dirStaff`) and action (`dirAction`).
 * A failure of this source doesn't fail the page: it answers `{error}` in its place; null without an issuer.
 */
async function directoryAudit(c: RouteCtx): Promise<{ rows: DirectoryAuditRow[]; next?: number } | { error: string } | null> {
  if (!c.env.ISSUER) return null;
  const before = intParam(c.url.searchParams.get('dirBefore'));
  const staff = c.url.searchParams.get('dirStaff')?.trim().toLowerCase();
  const action = c.url.searchParams.get('dirAction');
  const limit = 100;
  try {
    const r = await c.env.ISSUER.auditSince({
      requestId: c.staff.requestId,
      accessJwt: c.request.headers.get(ACCESS_JWT_HEADER) ?? '',
      before: typeof before === 'number' ? before : Number.MAX_SAFE_INTEGER,
      limit,
      ...(staff ? { staff } : {}),
      ...(action && (DIRECTORY_AUDIT_ACTIONS as readonly string[]).includes(action) ? { action } : {}),
    });
    if (!r.ok) {
      log({ event: 'bff', route: 'GET /api/audit', requestId: c.staff.requestId, outcome: 'rejected', code: r.code });
      return { error: r.code };
    }
    const last = r.rows[r.rows.length - 1];
    return { rows: r.rows, ...(r.rows.length === limit && last ? { next: last.id } : {}) };
  } catch (err) {
    log({ event: 'bff', route: 'GET /api/audit', requestId: c.staff.requestId, outcome: 'error', code: 'directory_unavailable', error: errorName(err) }, 'error');
    return { error: 'directory_unavailable' };
  }
}

const ROUTES: Route[] = [
  {
    method: 'GET',
    pattern: '/api/me',
    handler: async (c) => json(200, { email: c.staff.actor.email, sub: c.staff.actor.id, env: c.env.ENV_NAME, consoleOrigin: c.env.CONSOLE_ORIGIN, accessExp: c.staff.accessExp, ...renewField(c.env), scopeRegistration: scopeRegistrationOf(c.env.SCOPE_REGISTRATION) }),
  },
  // ---- the System status page (D425): read-only, cached 30 s in the isolate ----
  { method: 'GET', pattern: '/api/status', handler: (c) => statusRoute(c.env, c.staff, c.request) },
  // ---- D1077, "refresh now": the API reads the owner's sessions floor from the chain at once (no value is sent) ----
  { method: 'POST', pattern: '/api/sessions-floor/refresh', handler: (c) => answer('POST /api/sessions-floor/refresh', c.staff, () => c.env.API.refreshSessionsFloor(staffCtx(c.staff))) },
  // ---- Gas sponsorship (D843): EVM gas sponsorship's relayer and its staff tools (audited before and after) ----
  { method: 'GET', pattern: '/api/evm-relay/:chain', handler: evmRelayDetailRoute },
  { method: 'POST', pattern: '/api/evm-relay/:chain/act', handler: evmRelayActRoute },
  // ---- Partner labels (D894): the staff feed of label changes, Block and Allow, the switches (audited before and after) ----
  { method: 'GET', pattern: '/api/labels', handler: labelsRoute },
  { method: 'POST', pattern: '/api/labels/controls', handler: labelControlRoute },
  { method: 'GET', pattern: '/api/labels/:changeId', handler: labelRoute },
  { method: 'POST', pattern: '/api/labels/:changeId/act', handler: labelActRoute },

  // ---- orgs ----
  {
    method: 'GET',
    pattern: '/api/orgs',
    handler: (c) => answer('GET /api/orgs', c.staff, () => c.env.CONSOLE.listOrgs({ ...staffCtx(c.staff), limit: 100, ...(c.url.searchParams.get('cursor') ? { cursor: c.url.searchParams.get('cursor') } : {}) })),
  },
  {
    method: 'GET',
    pattern: '/api/orgs/:org',
    handler: async (c) => {
      const ctx = staffCtx(c.staff);
      let org, contacts, apps;
      try {
        [org, contacts, apps] = await Promise.all([
          c.env.CONSOLE.getOrg({ ...ctx, orgId: c.params.org }),
          c.env.API.getSecurityContacts({ ...ctx, orgId: c.params.org }),
          c.env.API.listApps({ ...ctx, orgId: c.params.org }),
        ]);
      } catch (err) {
        log({ event: 'bff', route: 'GET /api/orgs/:org', requestId: c.staff.requestId, outcome: 'error', code: 'upstream_unavailable', error: errorName(err) }, 'error');
        return errorResponse('upstream_unavailable');
      }
      if (!org.ok) return errorResponse(org.code, org.error);
      if (!contacts.ok) return errorResponse(contacts.code, contacts.error);
      if (!apps.ok) return errorResponse(apps.code, apps.error);
      // The owner/contact mismatch flag (D285): an owner who isn't a security contact, or no contact at all.
      const owners = ownersOf(org.members).map((m) => m.email.toLowerCase());
      const flags = { noSecurityContacts: contacts.emails.length === 0, ownersNotContacts: owners.filter((e) => !contacts.emails.includes(e)) };
      return json(200, { org: org.org, members: org.members, invites: org.invites, grants: org.grants ?? [], securityContacts: contacts.emails, apps: apps.apps, flags });
    },
  },
  {
    // D918: the console's freeze with the API's mirror (`staffFreeze`: mirror, console, mirror; unfreeze: console, a
    // fresh read, mirror). A mirror that didn't land is said in the answer; the hourly check repeats it too.
    method: 'POST',
    pattern: '/api/orgs/:org/freeze',
    handler: async (c) => {
      if (typeof c.body.frozen !== 'boolean') return answer('POST /api/orgs/:org/freeze', c.staff, () => c.env.CONSOLE.freezeOrg({ ...staffCtx(c.staff), orgId: c.params.org, ...pick(c.body, 'frozen') }));
      return staffFreeze(c, c.body.frozen);
    },
  },
  // ---- platform keys (D918): the org's keys and switch; staff register (held for an owner's acceptance or a second
  // staff member), approve (never the registrant), stop and cancel; the switch with the key review ----
  { method: 'GET', pattern: '/api/orgs/:org/platform', handler: (c) => answer('GET /api/orgs/:org/platform', c.staff, () => c.env.API.listPlatformKeys({ ...staffCtx(c.staff), orgId: c.params.org })) },
  { method: 'POST', pattern: '/api/orgs/:org/platform-keys', handler: (c) => answer('POST /api/orgs/:org/platform-keys', c.staff, () => c.env.API.registerPlatformKey({ ...staffCtx(c.staff), orgId: c.params.org, ...pick(c.body, 'scopeIds', 'label', 'publicKey', 'reason') })) },
  { method: 'POST', pattern: '/api/orgs/:org/platform-keys/:id/approve', handler: (c) => answer('POST /api/orgs/:org/platform-keys/:id/approve', c.staff, () => c.env.API.approvePlatformKey({ ...staffCtx(c.staff), orgId: c.params.org, keyId: c.params.id, ...pick(c.body, 'reason') })) },
  { method: 'POST', pattern: '/api/orgs/:org/platform-keys/:id/revoke', handler: (c) => answer('POST /api/orgs/:org/platform-keys/:id/revoke', c.staff, () => c.env.API.revokePlatformKey({ ...staffCtx(c.staff), orgId: c.params.org, keyId: c.params.id, ...pick(c.body, 'reason') })) },
  { method: 'POST', pattern: '/api/orgs/:org/platform-keys/:id/cancel', handler: (c) => answer('POST /api/orgs/:org/platform-keys/:id/cancel', c.staff, () => c.env.API.cancelPlatformKey({ ...staffCtx(c.staff), orgId: c.params.org, keyId: c.params.id })) },
  // D930: the org's platform calls (`?app=&before=`) and the queue across orgs (reads only).
  {
    method: 'GET',
    pattern: '/api/orgs/:org/platform-calls',
    handler: (c) => {
      const app = c.url.searchParams.get('app');
      const before = intParam(c.url.searchParams.get('before'));
      return answer('GET /api/orgs/:org/platform-calls', c.staff, () => c.env.API.platformCalls({ ...staffCtx(c.staff), orgId: c.params.org, limit: PLATFORM_CALLS_PAGE, ...(app ? { appId: app } : {}), ...(before !== undefined ? { before } : {}) }));
    },
  },
  { method: 'GET', pattern: '/api/platform-queue', handler: (c) => answer('GET /api/platform-queue', c.staff, () => c.env.API.platformQueue({ ...staffCtx(c.staff), limit: PLATFORM_QUEUE_LIMIT })) },
  // D931: a second staff member confirms web addresses another staff member added to a platform-created app or a shared
  // wallet (four eyes), with a reason; the API refuses the proposer (by Access subject or email) and a platform proposal.
  {
    method: 'POST',
    pattern: '/api/platform/confirm-staff-origins',
    handler: (c) => answer('POST /api/platform/confirm-staff-origins', c.staff, () => c.env.API.confirmStaffOrigins({ ...staffCtx(c.staff), ...pick(c.body, 'orgId', 'appId', 'changeIds', 'reason') })),
  },
  { method: 'POST', pattern: '/api/orgs/:org/platform-switch', handler: (c) => answer('POST /api/orgs/:org/platform-switch', c.staff, () => c.env.API.setPlatformOrg({ ...staffCtx(c.staff), orgId: c.params.org, ...pick(c.body, 'enabled', 'reason', 'reviewedKeys') })) },
  { method: 'POST', pattern: '/api/orgs/:org/suspend', handler: (c) => answer('POST /api/orgs/:org/suspend', c.staff, () => c.env.API.suspendOrg({ ...staffCtx(c.staff), orgId: c.params.org, ...pick(c.body, 'suspended') })) },
  {
    method: 'PUT',
    pattern: '/api/orgs/:org/security-contacts',
    handler: (c) => {
      // Lowercased here (the RPC refuses an uppercase address rather than guess).
      const emails = Array.isArray(c.body.emails) ? c.body.emails.map((e) => (typeof e === 'string' ? e.trim().toLowerCase() : e)) : c.body.emails;
      return answer('PUT /api/orgs/:org/security-contacts', c.staff, () => c.env.API.setSecurityContacts({ ...staffCtx(c.staff), orgId: c.params.org, emails }));
    },
  },
  {
    method: 'GET',
    pattern: '/api/orgs/:org/members',
    handler: (c) => answer('GET /api/orgs/:org/members', c.staff, () => c.env.CONSOLE.getOrg({ ...staffCtx(c.staff), orgId: c.params.org }), (r) => ({ members: r.members, invites: r.invites, grants: r.grants ?? [] })),
  },
  { method: 'POST', pattern: '/api/orgs/:org/members/:user', handler: (c) => answer('POST /api/orgs/:org/members/:user', c.staff, () => c.env.CONSOLE.setMember({ ...staffCtx(c.staff), orgId: c.params.org, userId: c.params.user, role: c.body.role === undefined ? undefined : c.body.role })) },
  {
    method: 'GET',
    pattern: '/api/orgs/:org/changes',
    handler: (c) => answer('GET /api/orgs/:org/changes', c.staff, () => c.env.API.listChanges({ ...staffCtx(c.staff), orgId: c.params.org, limit: 100, ...(intParam(c.url.searchParams.get('beforeSeq')) !== undefined ? { beforeSeq: intParam(c.url.searchParams.get('beforeSeq')) } : {}) })),
  },

  // ---- invites, members, owner grants ----
  { method: 'POST', pattern: '/api/invites', handler: (c) => answer('POST /api/invites', c.staff, () => c.env.CONSOLE.issueInvite({ ...staffCtx(c.staff), ...pick(c.body, 'email', 'role', 'orgId', 'newOrgName', 'kind') })) },
  // Invites to organisations not created yet (D696): open, and ended in the last 30 days; the Organisations page's panel.
  { method: 'GET', pattern: '/api/invites/new-orgs', handler: (c) => answer('GET /api/invites/new-orgs', c.staff, () => c.env.CONSOLE.newOrgInvites({ ...staffCtx(c.staff), limit: NEW_ORG_INVITES_MAX })) },
  { method: 'POST', pattern: '/api/invites/:id/revoke', handler: (c) => answer('POST /api/invites/:id/revoke', c.staff, () => c.env.CONSOLE.revokeInvite({ ...staffCtx(c.staff), inviteId: c.params.id })) },
  { method: 'POST', pattern: '/api/users/:user/disable', handler: (c) => answer('POST /api/users/:user/disable', c.staff, () => c.env.CONSOLE.disableUser({ ...staffCtx(c.staff), userId: c.params.user, ...pick(c.body, 'disabled') })) },
  { method: 'POST', pattern: '/api/owner-grants/:id/cancel', handler: (c) => answer('POST /api/owner-grants/:id/cancel', c.staff, () => c.env.CONSOLE.cancelOwnerGrant({ ...staffCtx(c.staff), grantId: c.params.id })) },

  // ---- apps and scopes ----
  {
    method: 'POST',
    pattern: '/api/apps',
    handler: async (c) => {
      if (c.body.appUserIds === true && c.body.environment !== 'test') return errorResponse('env_mismatch', SHARED_SCOPE_TEST_ONLY);
      const subs = await ownerSubs(c, c.body.orgId);
      if (!subs.ok) return subs.res;
      return answer('POST /api/apps', c.staff, () => c.env.API.createApp({ ...staffCtx(c.staff), ...pick(c.body, 'orgId', 'scopeId', 'environment', 'name', 'appUserIds'), origins: c.body.origins ?? [], orgOwnerSubs: subs.subs }));
    },
  },
  {
    method: 'POST',
    pattern: '/api/scopes/:scope/assign',
    handler: async (c) => {
      const subs = await ownerSubs(c, c.body.orgId);
      if (!subs.ok) return subs.res;
      return answer('POST /api/scopes/:scope/assign', c.staff, () => c.env.API.assignScopeOrg({ ...staffCtx(c.staff), scopeId: c.params.scope, orgId: c.body.orgId, orgOwnerSubs: subs.subs }));
    },
  },
  // D915: mark the scope as shared by several partners' apps (one way); the API refuses it while any app on it has a policy.
  // A live scope is refused here too, before the API's own refusal (after PR 145's review: test scopes only for now).
  {
    method: 'POST',
    pattern: '/api/scopes/:scope/app-user-ids',
    handler: (c) =>
      answer('POST /api/scopes/:scope/app-user-ids', c.staff, async () => {
        const listed = await c.env.API.listApps({ ...staffCtx(c.staff), ...pick(c.body, 'orgId') });
        if (listed.ok && listed.apps.some((a) => a.scopeId === c.params.scope && a.environment !== 'test')) return { ok: false, code: 'env_mismatch', error: SHARED_SCOPE_TEST_ONLY };
        return c.env.API.setScopeAppUserIds({ ...staffCtx(c.staff), scopeId: c.params.scope, ...pick(c.body, 'orgId') });
      }),
  },
  { method: 'GET', pattern: '/api/apps/:app', handler: (c) => answer('GET /api/apps/:app', c.staff, () => c.env.API.getApp({ ...staffCtx(c.staff), orgId: c.url.searchParams.get('org') ?? undefined, appId: c.params.app })) },
  { method: 'POST', pattern: '/api/apps/:app/suspend', handler: (c) => answer('POST /api/apps/:app/suspend', c.staff, () => c.env.API.setSuspended({ ...staffCtx(c.staff), appId: c.params.app, bit: c.body.bit ?? 1, suspended: true })) },
  { method: 'POST', pattern: '/api/apps/:app/resume', handler: (c) => answer('POST /api/apps/:app/resume', c.staff, () => c.env.API.setSuspended({ ...staffCtx(c.staff), appId: c.params.app, bit: c.body.bit, suspended: false })) },
  { method: 'POST', pattern: '/api/apps/:app/delete', handler: (c) => answer('POST /api/apps/:app/delete', c.staff, () => c.env.API.deleteApp({ ...staffCtx(c.staff), appId: c.params.app })) },
  // D934: `frameOnly`, those of `add` the app may use only inside its other web addresses (each guarded as any add).
  { method: 'POST', pattern: '/api/apps/:app/origins', handler: (c) => answer('POST /api/apps/:app/origins', c.staff, () => c.env.API.addOrigins({ ...staffCtx(c.staff), appId: c.params.app, ...pick(c.body, 'orgId', 'add', 'frameOnly', 'expectedVersion') })) },
  { method: 'POST', pattern: '/api/apps/:app/origins/remove', handler: (c) => answer('POST /api/apps/:app/origins/remove', c.staff, () => c.env.API.removeOrigins({ ...staffCtx(c.staff), appId: c.params.app, ...pick(c.body, 'orgId', 'remove', 'expectedVersion') })) },
  // D934: a tightening, at once, as a removal is: the web addresses then work only inside the app's other ones.
  { method: 'POST', pattern: '/api/apps/:app/origins/frame-only', handler: (c) => answer('POST /api/apps/:app/origins/frame-only', c.staff, () => c.env.API.frameOnlyOrigins({ ...staffCtx(c.staff), appId: c.params.app, ...pick(c.body, 'orgId', 'origins', 'expectedVersion') })) },
  { method: 'POST', pattern: '/api/apps/:app/changes', handler: (c) => answer('POST /api/apps/:app/changes', c.staff, () => c.env.API.proposeChange({ ...staffCtx(c.staff), appId: c.params.app, ...pick(c.body, 'orgId', 'kind', 'policy', 'expectedVersion') })) },
  { method: 'POST', pattern: '/api/apps/:app/off', handler: (c) => answer('POST /api/apps/:app/off', c.staff, () => c.env.API.turnOff({ ...staffCtx(c.staff), appId: c.params.app, ...pick(c.body, 'orgId', 'what', 'expectedVersion') })) },
  // The mainnet demo exception to D39 (D428): the API refuses it outside a dev testnet env and for a live app.
  { method: 'POST', pattern: '/api/apps/:app/mainnet-demo', handler: (c) => answer('POST /api/apps/:app/mainnet-demo', c.staff, () => c.env.API.setMainnetDemo({ ...staffCtx(c.staff), appId: c.params.app, ...pick(c.body, 'orgId', 'on', 'expectedVersion') })) },
  { method: 'POST', pattern: '/api/apps/:app/keys/:key/revoke', handler: (c) => answer('POST /api/apps/:app/keys/:key/revoke', c.staff, () => c.env.API.revokeKey({ ...staffCtx(c.staff), appId: c.params.app, keyId: c.params.key, ...pick(c.body, 'orgId') })) },

  // ---- guarded changes ----
  {
    method: 'POST',
    pattern: '/api/changes/:id/cancel',
    // D894 after review: a partner label change is never cancelled by staff here; Block it on Partner labels, with a note.
    handler: (c) =>
      c.params.id?.startsWith('lc_')
        ? Promise.resolve(errorResponse('forbidden', 'Staff don’t cancel request label changes. Open it on Partner labels and use Block this change, with a note.'))
        : answer('POST /api/changes/:id/cancel', c.staff, () => c.env.API.cancelChange({ ...staffCtx(c.staff), changeId: c.params.id, ...pick(c.body, 'orgId') })),
  },
  { method: 'POST', pattern: '/api/changes/:id/expedite', handler: (c) => answer('POST /api/changes/:id/expedite', c.staff, () => c.env.API.expediteChange({ ...staffCtx(c.staff), changeId: c.params.id, ...pick(c.body, 'reason') })) },

  // ---- audit ----
  {
    method: 'GET',
    pattern: '/api/audit',
    handler: (c) => auditRoute(c, auditFilters(c.url)),
  },
  // D925 after PR 153's review: the same, with a person's audit reference (`target`) in the body, never in the URL.
  { method: 'POST', pattern: '/api/audit', handler: (c) => auditRoute(c, auditFiltersWithTarget(c)) },
  { method: 'GET', pattern: '/api/audit.csv', handler: (c) => auditCsv(c.env, c.staff, auditFilters(c.url)) },
  { method: 'POST', pattern: '/api/audit.csv', handler: (c) => auditCsv(c.env, c.staff, auditFiltersWithTarget(c)) },


  // ---- the feed's and the notices' state ----
  { method: 'GET', pattern: '/api/security', handler: (c) => securityView(c.env, c.staff) },

  // ---- Security & monitoring, pending upgrades, playbooks (C14) ----
  { method: 'GET', pattern: '/api/monitoring', handler: (c) => monitoringRoute(c.env, c.staff) },
  { method: 'GET', pattern: '/api/monitoring/alerts', handler: (c) => alertsRoute(c.env, c.staff, c.url) },
  { method: 'GET', pattern: '/api/monitoring/actions', handler: (c) => actionsRoute(c.env, c.staff, c.url) },
  { method: 'POST', pattern: '/api/monitoring/alerts/:id/ack', handler: (c) => ackRoute(c.env, c.staff, c.params.id!) },
  { method: 'GET', pattern: '/api/governance/pending-upgrades', handler: (c) => pendingUpgradesRoute(c.env, c.staff) },
  { method: 'GET', pattern: '/api/playbooks', handler: async (c) => listPlaybooksRoute(c.url) },
  { method: 'GET', pattern: '/api/playbooks/:id', handler: async (c) => getPlaybookRoute(c.params.id!) },
  // ---- reports, statements, rates, exports (C12) ----
  { method: 'GET', pattern: '/api/reports', handler: reportsRoute },
  { method: 'GET', pattern: '/api/statements', handler: statementsListRoute },
  { method: 'GET', pattern: '/api/statements/:org/:month', handler: statementRoute },
  { method: 'POST', pattern: '/api/statements/:org/:month/issue', handler: issueRoute },
  { method: 'POST', pattern: '/api/exports/:org/:month', handler: exportRoute },
  { method: 'GET', pattern: '/api/exports/:org/:month/:file', handler: exportFileRoute },
  { method: 'GET', pattern: '/api/rates', handler: ratesRoute },
  { method: 'PUT', pattern: '/api/rates/:day', handler: rateOverrideRoute },
  // ---- retention (C13): the monthly job's runs, read only ----
  { method: 'GET', pattern: '/api/retention', handler: retentionRoute },
  { method: 'GET', pattern: '/api/email/issuer', handler: issuerViewRoute },
  { method: 'GET', pattern: '/api/email/links', handler: linksViewRoute },
  // ---- the Users screen (C8b, D275): POST, so no address, sub or code is in a URL ----
  { method: 'POST', pattern: '/api/users/search', handler: usersSearchRoute },
  { method: 'POST', pattern: '/api/users/find', handler: usersFindRoute },
  { method: 'POST', pattern: '/api/users/get', handler: usersGetRoute },
  // D951: the signed-in staff member's own directory read counts (the Your account page); counts only.
  { method: 'GET', pattern: '/api/me/directory-reads', handler: directoryReadsRoute },
  // ---- C15: the Support ID lookup (support.ts) ----
  { method: 'POST', pattern: '/api/support/lookup', handler: supportLookupRoute },
];

function matchRoute(path: string): { routes: { route: Route; params: Record<string, string> }[] } {
  const parts = path.split('/');
  const out: { route: Route; params: Record<string, string> }[] = [];
  for (const route of ROUTES) {
    const pat = route.pattern.split('/');
    if (pat.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < pat.length; i++) {
      const p = pat[i]!;
      if (p.startsWith(':')) {
        let v: string;
        try {
          v = decodeURIComponent(parts[i]!);
        } catch {
          ok = false;
          break;
        }
        if (!v || v.length > 128) {
          ok = false;
          break;
        }
        params[p.slice(1)] = v;
      } else if (p !== parts[i]) {
        ok = false;
        break;
      }
    }
    if (ok) out.push({ route, params });
  }
  return { routes: out };
}

/** The route table's method-and-pattern list (the BFF route snapshot test). */
export const ROUTE_TABLE: readonly string[] = ROUTES.map((r) => `${r.method} ${r.pattern}`);

export async function handleApi(request: Request, env: Env, staff: StaffRequest): Promise<Response> {
  const url = new URL(request.url);
  const { routes } = matchRoute(url.pathname);
  if (routes.length === 0) return errorResponse('not_found');
  const hit = routes.find((r) => r.route.method === request.method || (request.method === 'HEAD' && r.route.method === 'GET'));
  if (!hit) return errorResponse('method_not_allowed', undefined, { allow: [...new Set(routes.map((r) => r.route.method))].join(', ') });
  let body: Record<string, unknown> = {};
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const read = await readJson(request);
    if (!read.ok) return errorResponse(read.code);
    if (!read.value || typeof read.value !== 'object' || Array.isArray(read.value)) return errorResponse('bad_request', 'Expected a JSON object');
    body = read.value as Record<string, unknown>;
  }
  return hit.route.handler({ request, env, staff, url, params: hit.params, body });
}

/**
 * The SPA's Renew link (D424 amended): the Access team's login for this application, which issues a fresh token while
 * the team session lasts and returns to `/signed-in` (a plain visit of the console doesn't: Access keeps an unexpired
 * application token). Public values only (the team domain and the AUD are in every Access JWT). Omitted when either is
 * malformed; the SPA then falls back to `/signed-in`.
 */
export function renewField(env: { ACCESS_TEAM_DOMAIN: string; ACCESS_AUD: string; ADMIN_ORIGIN: string }): { renewUrl?: string } {
  const team = env.ACCESS_TEAM_DOMAIN ?? '';
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/u.test(team) || !/^[0-9a-f]{64}$/u.test(env.ACCESS_AUD ?? '')) return {};
  let host: string;
  try {
    host = new URL(env.ADMIN_ORIGIN).host;
  } catch {
    return {};
  }
  return { renewUrl: `https://${team}/cdn-cgi/access/login/${host}?kid=${env.ACCESS_AUD}&redirect_url=${encodeURIComponent('/signed-in')}` };
}
