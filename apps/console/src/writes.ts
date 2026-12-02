// The partner console's signed-in org routes beyond C9's reads (docs/batch-c-spec.md "Console BFF routes", "Roles and
// permissions"; batch C10): the step-up creation, the immediate owner writes, the on-chain scope view and helper, the
// logo routes (C11's backend) and the Users screen (D310). Every route reads the session and the member's role from
// CONSOLE_DB on the request (bff.ts), then applies the role matrix:
//
// - `viewer` routes need any usable membership; `owner` routes an owner now (a pending owner is a viewer);
// - a frozen org refuses every write except cancels and the kill switches (origin removal, turning the policy or raw
//   signing off, suspending, revoking a key), which stay open so an owner can always stop something (403 `org_frozen`);
// - an org the member can't use is 404, like one that doesn't exist (D296).
//
// The writes that go to the hot DB are ConsoleRpc calls with the member actor (the API checks them, counts the
// destructive ones in its breaker and writes `app_changes`); the console writes an outcome audit row after each, as for
// the logo (C11). No route here takes a Google token: the guarded changes, settings, resume, member changes and owner
// actions go through `POST …/actions` and a fresh sign-in (actions.ts). The read routes of C12 (usage, statements, the
// ledger CSV; reports.ts) and C14 (`/governance/pending-upgrades`; governance.ts) are routed here too, for any member.
import { APP_ID_RE, type Actor, type RpcFail, changeIdInput, inviteIdInput, keyIdInput, ownerGrantIdInput, patternBody, scopeIdInput } from '@hana-id/console-core';
import { z } from '@hana-id/env/zod';
import { type AuditAction, type Writer, auditInsert, entry } from './audit.ts';
import { appEmailRoute } from './email.ts';
import { type OrgCaller, actorOf, createAction } from './actions.ts';
import type { Env } from './env.ts';
import { RpcRefusal } from './errors.ts';
import { cancelOwnerGrant } from './grants.ts';
import { errorResponse, json, readJson } from './http.ts';
import { revokeInvite } from './invites.ts';
import { ipPrefix } from './ip.ts';
import type { RequestInfo } from './links.ts';
import { log } from './log.ts';
import { NearUnavailable, viewContractCode } from './near.ts';
import { logoRemoveRoute, logoUploadRoute } from './logo.ts';
import { policyCheckRoute } from './policy.ts';
import { pendingUpgradesRoute } from './governance.ts';
import { ledgerCsvRoute, statementFileRoute, statementViewRoute, statementsRoute, usageRoute } from './reports.ts';
import { helperRoute, scopeOfOrg, scopeRoute } from './scopes.ts';
import { linkRoute, usersRoute, usersScreenOn } from './users.ts';
import { CHANGE_ID, confirmationRoute } from './confirmations.ts';
import { PLATFORM_KEY_ID, activityRoute as platformActivityRoute, cancelRoute as cancelPlatformKeyRoute, keyRoute as platformKeyRoute, listRoute as platformKeysRoute, revokeRoute as revokePlatformKeyRoute } from './platform-keys.ts';

export interface RouteCall {
  request: Request;
  url: URL;
  env: Env;
  info: RequestInfo;
  caller: OrgCaller;
  /** The path's captures after the org: app, key, change, … */
  m: RegExpExecArray;
}

interface OrgRouteDef {
  method: 'GET' | 'POST';
  /** Matches the path after `/api/orgs/:org`. */
  re: RegExp;
  role: 'viewer' | 'owner';
  /** Allowed while the org is frozen: reads, cancels and the kill switches. */
  frozenOk: boolean;
  /** Off routes are 404 (the Users screen behind its flag). */
  enabled?: (env: Env) => boolean;
  /** A route that isn't `frozenOk` but records its own frozen refusal (it runs, and answers `org_frozen` itself). */
  recordsFrozen?: boolean;
  run: (c: RouteCall) => Promise<Response>;
}

const APP = patternBody(APP_ID_RE);
const version = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const ctxOf = (c: RouteCall) => ({ actor: actorOf(c.caller.session) as Actor, requestId: c.info.requestId, clientIp: c.info.clientIp });
const writerOf = (c: RouteCall): Writer => ({ actor: actorOf(c.caller.session), requestId: c.info.requestId, now: Date.now(), ipPrefix: ipPrefix(c.info.clientIp), country: c.info.country });

async function body<S extends z.ZodType>(c: RouteCall, schema: S, hint: string): Promise<{ ok: true; value: z.infer<S> } | { ok: false; res: Response }> {
  return bodyOf(c, schema as z.ZodType<z.infer<S>>, hint);
}

async function bodyOf<T>(c: RouteCall, schema: z.ZodType<T>, hint: string): Promise<{ ok: true; value: T } | { ok: false; res: Response }> {
  const b = await readJson(c.request);
  if (!b.ok) return { ok: false, res: errorResponse(b.code) };
  const p = schema.safeParse(b.value);
  return p.success ? { ok: true, value: p.data } : { ok: false, res: errorResponse('bad_request', hint) };
}

/** An RPC's answer, with its outcome audit row (after the RPC: app_changes is authoritative). */
async function answered<T extends object>(c: RouteCall, method: string, action: AuditAction, appId: string | null, r: ({ ok: true } & T) | RpcFail, details: (r: { ok: true } & T) => Record<string, string | number | boolean | null>, out: (r: { ok: true } & T) => unknown): Promise<Response> {
  log({ event: 'console_rpc', method, requestId: c.info.requestId, orgId: c.caller.orgId, outcome: r.ok ? 'ok' : 'rejected', ...(r.ok ? {} : { code: r.code }) });
  try {
    await auditInsert(c.env.CONSOLE_DB, entry(writerOf(c), action, { orgId: c.caller.orgId, appId, target: appId ?? c.caller.orgId, outcome: r.ok ? 'ok' : 'failed', details: r.ok ? details(r) : { code: r.code } })).run();
  } catch (err) {
    log({ event: 'audit_write_failed', requestId: c.info.requestId, error: err instanceof Error ? err.name : 'unknown' }, 'warn');
  }
  return r.ok ? json(200, out(r)) : errorResponse(r.code, r.error);
}

const appOf = (c: RouteCall): string => c.m[1]!;

/**
 * `GET /api/orgs/:org/scopes/:scope/labels` (D899): ConsoleRpc.listLabels as it answers (the entries, whether labels are
 * on here, Journear's switch over the org's labels, whether Journear reviews changes) and `now`, the server's clock, so
 * the page judges what is still waiting by it (D701).
 */
async function labelsRoute(c: RouteCall): Promise<Response> {
  const scopeId = scopeIdInput.parse(c.m[1]);
  const r = await c.env.API.listLabels({ ...ctxOf(c), orgId: c.caller.orgId, scopeId });
  if (!r.ok) {
    log({ event: 'console_rpc', method: 'listLabels', requestId: c.info.requestId, orgId: c.caller.orgId, outcome: 'rejected', code: r.code });
    return errorResponse(r.code);
  }
  const { ok: _ok, ...answer } = r;
  return json(200, { ...answer, now: Date.now() });
}
/** A NEAR account id (`isNearAccountId`'s rule: 2–64 characters, lowercase parts joined by dots). */
const NEAR_ACCOUNT = /^(?=.{2,64}$)(([a-z\d]+[-_])*[a-z\d]+\.)*([a-z\d]+[-_])*[a-z\d]+$/u;

/**
 * `GET /api/orgs/:org/near-code/:account` (D900): the account's code as the console's own NEAR endpoint reads it now
 * (final finality), for the Request labels form to show; the partner confirms it before it fills the code hash. Any
 * member; nothing is stored, and nothing trusts the answer (the approval window's vault reads the code itself).
 */
async function nearCodeRoute(c: RouteCall): Promise<Response> {
  const account = c.m[1]!;
  if (!NEAR_ACCOUNT.test(account)) return errorResponse('bad_request', 'Expected a NEAR account id');
  try {
    const view = await viewContractCode(c.env, account);
    return json(200, view === null ? { account, exists: false } : { account, exists: true, codeHash: view.codeHash, sharedCode: view.sharedCode });
  } catch (err) {
    if (!(err instanceof NearUnavailable)) throw err;
    log({ event: 'near_code_unavailable', requestId: c.info.requestId, orgId: c.caller.orgId }, 'warn');
    return errorResponse('near_unavailable', 'NEAR RPC is unavailable: try again');
  }
}

const reportCaller = (c: RouteCall) => ({ orgId: c.caller.orgId, actor: actorOf(c.caller.session) });

const ROUTES: OrgRouteDef[] = [
  // ---- fresh sign-in ----
  { method: 'POST', re: /^\/actions$/u, role: 'owner', frozenOk: false, run: (c) => createAction(c.request, c.env, c.info, c.caller) },

  // ---- immediate owner writes (spec "Roles": no fresh sign-in) ----
  {
    method: 'POST',
    re: new RegExp(`^/apps/(${APP})/origins/remove$`, 'u'),
    role: 'owner',
    frozenOk: true,
    run: async (c) => {
      const b = await body(c, z.object({ remove: z.array(z.string().min(1).max(2048)).min(1).max(20), expectedVersion: version }).strict(), 'Expected {remove, expectedVersion}');
      if (!b.ok) return b.res;
      const r = await c.env.API.removeOrigins({ ...ctxOf(c), orgId: c.caller.orgId, appId: appOf(c), ...b.value });
      return answered(c, 'removeOrigins', 'origins.removed', appOf(c), r, (x) => ({ version: x.version, removed: b.value.remove.length }), (x) => ({ version: x.version }));
    },
  },
  {
    // D934: a tightening, like a removal: immediate, no fresh sign-in, open while the org is frozen.
    method: 'POST',
    re: new RegExp(`^/apps/(${APP})/origins/frame-only$`, 'u'),
    role: 'owner',
    frozenOk: true,
    run: async (c) => {
      const b = await body(c, z.object({ origins: z.array(z.string().min(1).max(2048)).min(1).max(20), expectedVersion: version }).strict(), 'Expected {origins, expectedVersion}');
      if (!b.ok) return b.res;
      const r = await c.env.API.frameOnlyOrigins({ ...ctxOf(c), orgId: c.caller.orgId, appId: appOf(c), ...b.value });
      return answered(c, 'frameOnlyOrigins', 'origin.frame_only', appOf(c), r, (x) => ({ version: x.version, origins: b.value.origins.length }), (x) => ({ version: x.version }));
    },
  },
  {
    method: 'POST',
    re: new RegExp(`^/apps/(${APP})/off$`, 'u'),
    role: 'owner',
    frozenOk: true,
    run: async (c) => {
      const b = await body(c, z.object({ what: z.enum(['policy', 'raw_sign', 'email']), expectedVersion: version }).strict(), 'Expected {what: "policy" | "raw_sign" | "email", expectedVersion}');
      if (!b.ok) return b.res;
      const r = await c.env.API.turnOff({ ...ctxOf(c), orgId: c.caller.orgId, appId: appOf(c), ...b.value });
      return answered(c, 'turnOff', 'app.turned_off', appOf(c), r, (x) => ({ version: x.version, what: b.value.what }), (x) => ({ version: x.version }));
    },
  },
  {
    // A guarded change (`gc_`) or a request labels version (`lc_`, D894, D899): cancelled at once, no fresh sign-in.
    method: 'POST',
    re: /^\/changes\/((?:gc|lc)_[A-Za-z0-9]{1,64})\/cancel$/u,
    role: 'owner',
    frozenOk: true,
    run: async (c) => {
      const b = await body(c, z.object({}).strict(), 'Expected {}');
      if (!b.ok) return b.res;
      const changeId = changeIdInput.parse(c.m[1]);
      const r = await c.env.API.cancelChange({ ...ctxOf(c), orgId: c.caller.orgId, changeId });
      const appId = r.ok && 'appId' in r.change ? r.change.appId : null;
      return answered(c, 'cancelChange', 'change.cancelled', appId, r, (): Record<string, string> => (changeId.startsWith('lc_') ? { changeId } : {}), (x) => x.change);
    },
  },
  {
    method: 'POST',
    re: new RegExp(`^/apps/(${APP})/suspend$`, 'u'),
    role: 'owner',
    frozenOk: true,
    run: async (c) => {
      const b = await body(c, z.object({}).strict(), 'Expected {} (resuming is a fresh sign-in: the app.resume action)');
      if (!b.ok) return b.res;
      const r = await c.env.API.setSuspended({ ...ctxOf(c), orgId: c.caller.orgId, appId: appOf(c), suspended: true });
      // D930: a take-over of the backend's suspension keeps the action code, with `takenOver` in its details.
      return answered(c, 'setSuspended', 'app.suspended', appOf(c), r, (x) => ({ suspendedBy: x.suspendedBy, ...(x.takenOver ? { takenOver: true } : {}) }), (x) => ({ suspendedBy: x.suspendedBy, ...(x.takenOver ? { takenOver: true } : {}) }));
    },
  },
  {
    method: 'POST',
    re: new RegExp(`^/apps/(${APP})/profile$`, 'u'),
    role: 'owner',
    frozenOk: false,
    run: async (c) => {
      const b = await body(c, z.object({ name: z.string().min(1).max(256), expectedVersion: version }).strict(), 'Expected {name, expectedVersion}');
      if (!b.ok) return b.res;
      const r = await c.env.API.updateSettings({ ...ctxOf(c), orgId: c.caller.orgId, appId: appOf(c), name: b.value.name, expectedVersion: b.value.expectedVersion });
      return answered(c, 'updateSettings', 'app.renamed', appOf(c), r, (x) => ({ version: x.version }), (x) => ({ version: x.version }));
    },
  },
  {
    method: 'POST',
    re: new RegExp(`^/apps/(${APP})/logo$`, 'u'),
    role: 'owner',
    frozenOk: false,
    run: (c) => logoUploadRoute(c.request, c.env, c.info, { orgId: c.caller.orgId, appId: appOf(c), actor: actorOf(c.caller.session) }),
  },
  {
    method: 'POST',
    re: new RegExp(`^/apps/(${APP})/logo/remove$`, 'u'),
    role: 'owner',
    frozenOk: false,
    run: async (c) => {
      const b = await body(c, z.object({ expectedVersion: version }).strict(), 'Expected {expectedVersion}');
      if (!b.ok) return b.res;
      return logoRemoveRoute(c.env, c.info, { orgId: c.caller.orgId, appId: appOf(c), actor: actorOf(c.caller.session) }, b.value.expectedVersion);
    },
  },
  {
    method: 'POST',
    re: new RegExp(`^/apps/(${APP})/policy/check$`, 'u'),
    role: 'owner',
    frozenOk: false,
    run: async (c) => {
      const r = await c.env.API.getApp({ ...ctxOf(c), orgId: c.caller.orgId, appId: appOf(c) });
      if (!r.ok) return errorResponse(r.code);
      return policyCheckRoute(c.request, r.app.settings.sessionTtlMs);
    },
  },
  {
    method: 'POST',
    re: new RegExp(`^/apps/(${APP})/keys$`, 'u'),
    role: 'owner',
    frozenOk: false,
    run: async (c) => {
      const b = await body(c, z.object({}).strict(), 'Expected {}');
      if (!b.ok) return b.res;
      const r = await c.env.API.createKey({ ...ctxOf(c), orgId: c.caller.orgId, appId: appOf(c) });
      return answered(c, 'createKey', 'key.created', appOf(c), r, (x) => ({ keyId: x.key.id }), (x) => x.key);
    },
  },
  {
    method: 'POST',
    re: new RegExp(`^/apps/(${APP})/keys/(key_[A-Za-z0-9_]{1,96})/rotate$`, 'u'),
    role: 'owner',
    frozenOk: false,
    run: async (c) => {
      const b = await body(c, z.object({}).strict(), 'Expected {}');
      if (!b.ok) return b.res;
      const keyId = keyIdInput.parse(c.m[2]);
      const r = await c.env.API.rotateKey({ ...ctxOf(c), orgId: c.caller.orgId, appId: appOf(c), keyId });
      return answered(c, 'rotateKey', 'key.rotated', appOf(c), r, (x) => ({ keyId, newKeyId: x.key.id }), (x) => ({ ...x.key, oldKeyRevokedAt: x.oldKeyRevokedAt }));
    },
  },
  {
    method: 'POST',
    re: new RegExp(`^/apps/(${APP})/keys/(key_[A-Za-z0-9_]{1,96})/revoke$`, 'u'),
    role: 'owner',
    frozenOk: true,
    run: async (c) => {
      const b = await body(c, z.object({}).strict(), 'Expected {}');
      if (!b.ok) return b.res;
      const keyId = keyIdInput.parse(c.m[2]);
      const r = await c.env.API.revokeKey({ ...ctxOf(c), orgId: c.caller.orgId, appId: appOf(c), keyId });
      return answered(c, 'revokeKey', 'key.revoked', appOf(c), r, () => ({ keyId }), () => ({}));
    },
  },

  // ---- members: cancels (issuing, role changes and removals are step-ups) ----
  {
    method: 'POST',
    re: /^\/invites\/(inv_[A-Za-z0-9]{1,64})\/revoke$/u,
    role: 'owner',
    frozenOk: true,
    run: async (c) => {
      const b = await body(c, z.object({}).strict(), 'Expected {}');
      if (!b.ok) return b.res;
      await revokeInvite(c.env.CONSOLE_DB, writerOf(c), inviteIdInput.parse(c.m[1]), c.caller.orgId);
      return json(200, {});
    },
  },
  {
    method: 'POST',
    re: /^\/owner-grants\/(og_[A-Za-z0-9]{1,64})\/cancel$/u,
    role: 'owner',
    frozenOk: true,
    run: async (c) => {
      const b = await body(c, z.object({}).strict(), 'Expected {}');
      if (!b.ok) return b.res;
      await cancelOwnerGrant(c.env.CONSOLE_DB, writerOf(c), ownerGrantIdInput.parse(c.m[1]), c.caller.orgId);
      return json(200, {});
    },
  },

  // ---- request labels (D899): a scope's entries, any member; proposing and removing are step-ups (actions.ts) ----
  { method: 'GET', re: /^\/scopes\/(global|s[0-9a-z]{1,32})\/labels$/u, role: 'viewer', frozenOk: true, run: (c) => labelsRoute(c) },
  { method: 'GET', re: /^\/near-code\/([a-z0-9._-]{2,64})$/u, role: 'viewer', frozenOk: true, run: (c) => nearCodeRoute(c) },

  // ---- platform keys (D918): any member reads; an owner stops or cancels at once (kill switches, frozen orgs too);
  // registering, accepting and confirming are step-ups (actions.ts) ----
  { method: 'GET', re: /^\/platform-keys$/u, role: 'viewer', frozenOk: true, run: (c) => platformKeysRoute(c.env, c.info, c.caller) },
  // D930: the org's platform calls, for any member (reads only, as the Audit).
  { method: 'GET', re: /^\/platform-activity$/u, role: 'viewer', frozenOk: true, run: (c) => platformActivityRoute(c.env, c.info, c.caller, c.url) },
  // D931: the confirmation page's view and this member's ability (any member: a viewer sees why there's no Confirm).
  { method: 'GET', re: new RegExp(`^/confirmations/(${CHANGE_ID})$`, 'u'), role: 'viewer', frozenOk: true, run: (c) => confirmationRoute(c.env, c.info, c.caller, c.m[1]!) },
  { method: 'GET', re: new RegExp(`^/platform-keys/(${PLATFORM_KEY_ID})$`, 'u'), role: 'viewer', frozenOk: true, run: (c) => platformKeyRoute(c.env, c.info, c.caller, c.m[1]!) },
  { method: 'POST', re: new RegExp(`^/platform-keys/(${PLATFORM_KEY_ID})/revoke$`, 'u'), role: 'owner', frozenOk: true, run: (c) => revokePlatformKeyRoute(c.request, c.env, c.info, c.caller, c.m[1]!) },
  { method: 'POST', re: new RegExp(`^/platform-keys/(${PLATFORM_KEY_ID})/cancel$`, 'u'), role: 'owner', frozenOk: true, run: (c) => cancelPlatformKeyRoute(c.request, c.env, c.info, c.caller, c.m[1]!) },

  // ---- on chain ----
  { method: 'GET', re: /^\/scopes\/(global|s[0-9a-z]{1,32})$/u, role: 'viewer', frozenOk: true, run: (c) => scopeRoute(c.env, ctxOf(c), c.caller.orgId, c.m[1]!, c.caller.session.sub) },
  { method: 'GET', re: /^\/scopes\/(global|s[0-9a-z]{1,32})\/client-proof-helper$/u, role: 'owner', frozenOk: true, run: (c) => helperRoute(c.env, ctxOf(c), c.caller.orgId, c.m[1]!, c.url) },
  {
    method: 'POST',
    re: /^\/scopes\/(global|s[0-9a-z]{1,32})\/execute$/u,
    role: 'owner',
    frozenOk: false,
    run: async (c) => {
      const b = await body(c, z.object({ changeId: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict(), 'Expected {changeId}');
      if (!b.ok) return b.res;
      const scopeId = scopeIdInput.parse(c.m[1]);
      if (!(await scopeOfOrg(c.env, ctxOf(c), c.caller.orgId, scopeId))) return errorResponse('not_found');
      // `execute_change` takes no owner token: anyone may call it once the timelock has passed (spec "Roles").
      const r = await c.env.API.ownerAction({ ...ctxOf(c), orgId: c.caller.orgId, body: { method: 'execute_change', args: { scope_id: scopeId, change_id: b.value.changeId } } });
      log({ event: 'console_rpc', method: 'ownerAction', requestId: c.info.requestId, orgId: c.caller.orgId, outcome: r.ok && r.status < 400 ? 'ok' : 'rejected', ...(r.ok ? { status: r.status } : { code: r.code }) });
      const ok = r.ok && r.status < 400;
      try {
        await auditInsert(
          c.env.CONSOLE_DB,
          entry(writerOf(c), 'owner_action.executed', {
            orgId: c.caller.orgId,
            target: scopeId,
            nearTx: r.ok ? (r.nearTx ?? null) : null,
            outcome: ok ? 'ok' : 'failed',
            details: r.ok ? { status: r.status, changeId: b.value.changeId, ...(r.code ? { code: r.code } : {}) } : { code: r.code, changeId: b.value.changeId },
          }),
        ).run();
      } catch (err) {
        log({ event: 'audit_write_failed', requestId: c.info.requestId, error: err instanceof Error ? err.name : 'unknown' }, 'warn');
      }
      if (!r.ok) return errorResponse(r.code, r.error);
      return json(ok ? 200 : 422, { status: r.status, ...(r.nearTx ? { nearTx: r.nearTx } : {}), ...(r.code ? { code: r.code } : {}), ...(r.error ? { error: r.error } : {}) });
    },
  },

  // ---- the Email login page (build plan batch 9, D444, D447): any member, a read ----
  { method: 'GET', re: new RegExp(`^/apps/(${APP})/email$`, 'u'), role: 'viewer', frozenOk: true, run: (c) => appEmailRoute(c.env, ctxOf(c), c.caller.orgId, appOf(c), c.caller.session.sub) },

  // ---- reports and statements (C12's backend, reports.ts) and pending upgrades (C14's, governance.ts): any member ----
  { method: 'GET', re: /^\/usage$/u, role: 'viewer', frozenOk: true, run: (c) => usageRoute(c.env, c.info, reportCaller(c), c.url) },
  { method: 'GET', re: /^\/statements$/u, role: 'viewer', frozenOk: true, run: (c) => statementsRoute(c.env, c.info, reportCaller(c)) },
  { method: 'GET', re: /^\/statements\/(\d{4}-\d{2})$/u, role: 'viewer', frozenOk: true, run: (c) => statementViewRoute(c.env, c.info, reportCaller(c), c.m[1]!) },
  { method: 'GET', re: /^\/statements\/(\d{4}-\d{2})\.(csv|pdf)$/u, role: 'viewer', frozenOk: true, run: (c) => statementFileRoute(c.env, c.info, reportCaller(c), c.m[1]!, c.m[2] as 'csv' | 'pdf') },
  { method: 'GET', re: /^\/ledger\/(\d{4}-\d{2})\.csv$/u, role: 'viewer', frozenOk: true, run: (c) => ledgerCsvRoute(c.env, c.info, reportCaller(c), c.m[1]!, c.url) },
  { method: 'GET', re: /^\/governance\/pending-upgrades$/u, role: 'viewer', frozenOk: true, run: (c) => pendingUpgradesRoute(c.env, c.info, actorOf(c.caller.session), c.caller.orgId) },

  // ---- end users (D310, behind USERS_SCREEN) ----
  { method: 'GET', re: /^\/users$/u, role: 'viewer', frozenOk: true, enabled: usersScreenOn, run: (c) => usersRoute(c.env, c.url, c.info, { ...ctxOf(c), orgId: c.caller.orgId }, undefined) },
  { method: 'GET', re: /^\/users\/([^/]{1,64})$/u, role: 'viewer', frozenOk: true, enabled: usersScreenOn, run: (c) => usersRoute(c.env, c.url, c.info, { ...ctxOf(c), orgId: c.caller.orgId }, c.m[1]) },
  // D925: one person across the org's apps (owners only, D913 question 5). Not while frozen (PR 153's review: a freeze is
  // staff's containment, and a look-up removes pseudonymity): the route records that refusal itself.
  {
    method: 'POST',
    re: /^\/users\/link$/u,
    role: 'owner',
    frozenOk: false,
    recordsFrozen: true,
    enabled: usersScreenOn,
    run: (c) => linkRoute(c.env, c.request, c.info, { ...ctxOf(c), orgId: c.caller.orgId }, writerOf(c), { hd: c.caller.session.hd, orgStatus: c.caller.orgStatus }),
  },
];

export const ORG_PREFIX = /^\/api\/orgs\/(org_[A-Za-z0-9]{1,64})(\/.*)$/u;

/** The routes a path names (every method), for the 404 / 405 answers; empty when none. */
export function writeRoutesFor(pathname: string, env: Env): { orgId: string; rest: string; defs: OrgRouteDef[] } | null {
  const m = ORG_PREFIX.exec(pathname);
  if (!m) return null;
  const defs = ROUTES.filter((r) => r.re.test(m[2]!) && (r.enabled?.(env) ?? true));
  return defs.length ? { orgId: m[1]!, rest: m[2]!, defs } : null;
}

/** Runs the matched route for a resolved caller, applying the role and frozen rules. */
export async function runOrgRoute(def: OrgRouteDef, rest: string, request: Request, env: Env, info: RequestInfo, caller: OrgCaller): Promise<Response> {
  if (def.role === 'owner' && caller.role !== 'owner') return errorResponse('forbidden', 'Only an owner of the organisation can do this');
  if (!def.frozenOk && caller.orgStatus !== 'active' && !def.recordsFrozen) return errorResponse('org_frozen', 'Journear has frozen this organisation: only cancels and kill switches work until it is unfrozen');
  const m = def.re.exec(rest)!;
  try {
    return await def.run({ request, url: new URL(request.url), env, info, caller, m });
  } catch (err) {
    if (err instanceof RpcRefusal) {
      log({ event: 'console_write', requestId: info.requestId, orgId: caller.orgId, outcome: 'rejected', code: err.code });
      return errorResponse(err.code, err.message);
    }
    throw err;
  }
}

/** For the role-matrix test: every route's method, pattern, role and frozen rule. */
export const ROUTE_TABLE = ROUTES.map((r) => ({ method: r.method, pattern: r.re.source, role: r.role, frozenOk: r.frozenOk }));
/** The app id part of the routes (test/id-patterns.test.ts checks it is console-core's APP_ID_RE). */
export const APP_PATTERN = APP;
