// The staff screens' BFF over the real AdminRpc and StaffRpc (docs/batch-c-spec.md "Admin BFF routes", "Tests: Admin
// and email"): the staff actor lands in `app_changes` and `audit_log`; an AdminRpc suspension works with the console
// Worker down; createApp and assignScopeOrg get the org's owners' subs from listMembers; contacts, members, invites,
// owner grants, apps, changes, keys; the audit view and its CSV; no user export route (the Users screen: users.test.ts).
import { newPublishableKey } from '@hana-id/console-core';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index.ts';
import { csvCell } from '../src/csv.ts';
import { ROUTE_TABLE } from '../src/routes.ts';
import { ADMIN, CSRF, STAFF_EMAIL, STAFF_SUB, adminRequest, downBinding, envWith, hotVersion, json, overrideBinding, seedConsoleMember, seedConsoleOrg, seedHotApp, staffJwt, stubNetwork, uid } from './helpers.ts';

beforeEach(async () => {
  await stubNetwork();
});
afterEach(() => vi.restoreAllMocks());

const lastChange = (appId: string) =>
  env.HOT_DB.prepare('SELECT kind, actor_kind, actor_id, request_id FROM app_changes WHERE app_id = ?1 ORDER BY seq DESC LIMIT 1').bind(appId).first<{ kind: string; actor_kind: string; actor_id: string; request_id: string }>();

describe('the staff actor', () => {
  it('lands in app_changes (an app suspension) and in audit_log (an org freeze), with the request id', async () => {
    const app = await seedHotApp();
    const res = await adminRequest(`/api/apps/${app.id}/suspend`, { body: { bit: 1 }, headers: { 'cf-ray': `ray-${uid()}-SIN` } });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ suspendedBy: 1 });
    const row = await lastChange(app.id);
    expect(row).toMatchObject({ actor_kind: 'hana', actor_id: STAFF_SUB });
    expect(row!.request_id).toMatch(/^ray-/u);
    expect(await json(await adminRequest(`/api/apps/${app.id}/resume`, { body: { bit: 1 } }))).toEqual({ suspendedBy: 0 });

    const org = await seedConsoleOrg();
    expect((await adminRequest(`/api/orgs/${org}/freeze`, { body: { frozen: true } })).status).toBe(200);
    const audit = await env.CONSOLE_TEST_DB.prepare("SELECT actor_kind, actor_id, actor_email FROM audit_log WHERE org_id = ? AND action LIKE 'org.%' ORDER BY seq DESC LIMIT 1").bind(org).first<{ actor_kind: string; actor_id: string; actor_email: string }>();
    expect(audit).toEqual({ actor_kind: 'hana', actor_id: STAFF_SUB, actor_email: STAFF_EMAIL });
  });

  it('the body cannot set the actor or the request id', async () => {
    const app = await seedHotApp();
    const res = await adminRequest(`/api/apps/${app.id}/suspend`, { body: { bit: 1, actor: { kind: 'system', id: 'x' }, requestId: 'req_forged_123' } });
    expect(res.status).toBe(200);
    const row = await lastChange(app.id);
    expect(row).toMatchObject({ actor_kind: 'hana', actor_id: STAFF_SUB });
    expect(row!.request_id).not.toBe('req_forged_123');
  });

  it('an AdminRpc suspension works with the console Worker down; a console route answers 503', async () => {
    const app = await seedHotApp();
    const down = envWith({ CONSOLE: downBinding() });
    const jwt = await staffJwt();
    const post = (path: string, body: unknown) => worker.fetch(new Request(`${ADMIN}${path}`, { method: 'POST', headers: { ...CSRF, 'cf-access-jwt-assertion': jwt }, body: JSON.stringify(body) }), down);
    const res = await post(`/api/apps/${app.id}/suspend`, { bit: 1 });
    expect(res.status).toBe(200);
    expect((await lastChange(app.id))!.kind).toMatch(/suspen/u);
    const org = await post(`/api/orgs/${app.org}/freeze`, { frozen: true });
    expect(org.status).toBe(503);
    // The freeze's first mirror write landed (D918): the answer says the platform keys were stopped anyway.
    expect(await json(org)).toMatchObject({ error: { code: 'console_freeze_failed', message: expect.stringMatching(/platform keys were already stopped/u) } });
  });

  it('RPC refusals keep their console-core status', async () => {
    const app = await seedHotApp();
    expect((await adminRequest(`/api/apps/${app.id}/origins`, { body: { orgId: app.org, add: ['https://x.partner.example'], expectedVersion: 999 } })).status).toBe(409);
    expect((await adminRequest(`/api/apps/${app.id}/origins`, { body: { orgId: app.org, add: ['javascript:alert(1)'], expectedVersion: (await hotVersion(app.id)).origins } })).status).toBe(400);
    expect((await adminRequest(`/api/apps/app_nope12345/delete`, { body: {} })).status).toBe(404);
    expect((await adminRequest(`/api/apps/${app.id}/suspend`, { body: { bit: 3 } })).status).toBe(400);
  });
});

describe('orgs, contacts, members, invites, grants', () => {
  it('GET /api/orgs/:org: the org, members, invites, live grants, contacts, apps and the owner/contact flag', async () => {
    const app = await seedHotApp(undefined, { contacts: ['sec@partner.example'] });
    await seedConsoleOrg(app.org, 'Acme');
    const owner = await seedConsoleMember(app.org, 'owner');
    const viewer = await seedConsoleMember(app.org, 'viewer');
    expect((await adminRequest(`/api/orgs/${app.org}/members/${viewer.id}`, { body: { role: 'owner' } })).status).toBe(200);
    const d = await json<{ org: { name: string }; members: unknown[]; grants: { userId: string }[]; securityContacts: string[]; apps: { id: string }[]; flags: { noSecurityContacts: boolean; ownersNotContacts: string[] } }>(await adminRequest(`/api/orgs/${app.org}`));
    expect(d.org.name).toBe('Acme');
    expect(d.members).toHaveLength(2);
    expect(d.grants.map((g) => g.userId)).toEqual([viewer.id]);
    expect(d.securityContacts).toEqual(['sec@partner.example']);
    expect(d.apps.map((a) => a.id)).toEqual([app.id]);
    expect(d.flags).toEqual({ noSecurityContacts: false, ownersNotContacts: [owner.email] });
    // No hash or token field anywhere in the answer. The field names, not the whole text: the random ids in it can
    // spell "hash" (usr_33eMbhAsh3…, D942: failed so once).
    const keys = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap(keys) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : []);
    expect(keys(d).filter((k) => /hash|token/iu.test(k))).toEqual([]);
    // Nor in a value under a harmless name, once the random ids (runs of letters and digits with a digit in them) are
    // taken out of the text.
    expect(JSON.stringify(d).replace(/[A-Za-z0-9]*\d[A-Za-z0-9]*/gu, '')).not.toMatch(/hash|token/iu);
    const members = await json<{ grants: unknown[] }>(await adminRequest(`/api/orgs/${app.org}/members`));
    expect(members.grants).toHaveLength(1);
    const grantId = (members.grants[0] as { id: string }).id;
    expect((await adminRequest(`/api/owner-grants/${grantId}/cancel`, { body: {} })).status).toBe(200);
    expect((await json<{ grants: unknown[] }>(await adminRequest(`/api/orgs/${app.org}/members`))).grants).toEqual([]);
  });

  it('PUT security-contacts lowercases and replaces; the API writes old and new into app_changes', async () => {
    const app = await seedHotApp(undefined, { contacts: ['old@partner.example'] });
    const res = await adminRequest(`/api/orgs/${app.org}/security-contacts`, { method: 'PUT', body: { emails: [' New@Partner.Example ', 'other@partner.example'] } });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ emails: ['new@partner.example', 'other@partner.example'] });
    const row = await env.HOT_DB.prepare("SELECT detail_json, actor_id FROM app_changes WHERE org_id = ?1 AND kind = 'org.security_contacts'").bind(app.org).first<{ detail_json: string; actor_id: string }>();
    expect(JSON.parse(row!.detail_json)).toEqual({ old: ['old@partner.example'], new: ['new@partner.example', 'other@partner.example'] });
    expect(row!.actor_id).toBe(STAFF_SUB);
  });

  it('invites: issue (no token in the answer), revoke; members: remove, disable', async () => {
    const org = await seedConsoleOrg();
    await seedConsoleMember(org, 'owner');
    const v = await seedConsoleMember(org, 'viewer');
    const issued = await adminRequest('/api/invites', { body: { email: `p-${uid()}@partner.example`, role: 'viewer', orgId: org } });
    expect(issued.status).toBe(200);
    const { invite } = await json<{ invite: { id: string; notifiedAt?: number } }>(issued);
    expect(invite.notifiedAt).toBeUndefined();
    expect((await adminRequest(`/api/invites/${invite.id}/revoke`, { body: {} })).status).toBe(200);
    expect((await adminRequest(`/api/invites/${invite.id}/revoke`, { body: {} })).status).toBe(409);
    expect((await adminRequest(`/api/users/${v.id}/disable`, { body: { disabled: true } })).status).toBe(200);
    expect((await adminRequest(`/api/orgs/${org}/members/${v.id}`, { body: { role: null } })).status).toBe(200);
    const left = await json<{ members: unknown[] }>(await adminRequest(`/api/orgs/${org}/members`));
    expect(left.members).toHaveLength(1);
  });
});

describe('pending invites to new organisations (D696)', () => {
  it('GET /api/invites/new-orgs lists an issued new-org invite with its kind, then revoked through the route; no address in a log line', async () => {
    const logs = vi.spyOn(console, 'log');
    const email = `first-${uid()}@newco.example`;
    const issued = await adminRequest('/api/invites', { body: { email, role: 'owner', newOrgName: 'Newco Labs', kind: 'internal' } });
    expect(issued.status).toBe(200);
    const { invite } = await json<{ invite: { id: string } }>(issued);
    const list = async () => {
      const res = await adminRequest('/api/invites/new-orgs');
      expect(res.status).toBe(200);
      return json<{ invites: { id: string; email: string; newOrgName: string; newOrgKind: string; orgId?: string; notifiedAt?: number; revokedAt?: number; expiresAt: number }[]; truncated: boolean }>(res);
    };
    const before = await list();
    expect(before.truncated).toBe(false);
    expect(before.invites.find((i) => i.id === invite.id)).toMatchObject({ email, newOrgName: 'Newco Labs', newOrgKind: 'internal', role: 'owner', createdByKind: 'hana', createdBy: STAFF_SUB });
    expect(before.invites.every((i) => i.orgId === undefined)).toBe(true);
    // The field names, and the values with the random ids taken out (runs of letters and digits with a digit in
    // them): a base58 id spells "hash" in some case about once in 55,000 ids.
    {
      const names = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap(names) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...names(x)]) : []);
      expect(names(before).filter((k) => /token|hash/iu.test(k))).toEqual([]);
      expect(JSON.stringify(before).replace(/[A-Za-z0-9]*\d[A-Za-z0-9]*/gu, '')).not.toMatch(/token|hash/iu);
    }
    expect((await adminRequest(`/api/invites/${invite.id}/revoke`, { body: {} })).status).toBe(200);
    expect((await list()).invites.find((i) => i.id === invite.id)?.revokedAt).toEqual(expect.any(Number));
    // An invite to an existing org is the org page's, never this list's.
    const org = await seedConsoleOrg();
    const toOrg = await json<{ invite: { id: string } }>(await adminRequest('/api/invites', { body: { email: `p-${uid()}@partner.example`, role: 'viewer', orgId: org } }));
    expect((await list()).invites.some((i) => i.id === toOrg.invite.id)).toBe(false);
    const text = logs.mock.calls.flat().join('\n');
    expect(text).toContain('GET /api/invites/new-orgs');
    expect(text).not.toContain(email);
  });

  it('is staff only, as every org route: no Access token is 401, an identity not on the staff list is 403, a write method is 405', async () => {
    expect((await adminRequest('/api/invites/new-orgs', { jwt: null })).status).toBe(401);
    const notStaff = await adminRequest('/api/invites/new-orgs', { jwt: await staffJwt({ email: 'someone@hana.example' }) });
    expect(notStaff.status).toBe(403);
    expect(await json<{ error: { code: string } }>(notStaff)).toMatchObject({ error: { code: 'not_staff' } });
    expect((await adminRequest('/api/invites/new-orgs', { method: 'POST', body: {} })).status).toBe(405);
  });

  it('answers 503 when the console Worker is down', async () => {
    const res = await worker.fetch(new Request(`${ADMIN}/api/invites/new-orgs`, { headers: { 'cf-access-jwt-assertion': await staffJwt() } }), envWith({ CONSOLE: downBinding() }));
    expect(res.status).toBe(503);
    expect(await json(res)).toMatchObject({ error: { code: 'upstream_unavailable' } });
  });
});

describe('apps, changes, keys', () => {
  it('createApp and assignScopeOrg pass the org’s usable owners’ subs from listMembers (not viewers, not disabled)', async () => {
    const org = await seedConsoleOrg();
    const o1 = await seedConsoleMember(org, 'owner');
    await seedConsoleMember(org, 'viewer');
    await seedConsoleMember(org, 'owner', { disabled: true });
    const calls: Record<string, unknown>[] = [];
    const api = overrideBinding(env.API, {
      createApp: async (c) => {
        calls.push(c as Record<string, unknown>);
        return { ok: true, app: { id: 'app_new' }, publishableKey: 'pk_test_x', createdScope: false };
      },
      assignScopeOrg: async (c) => {
        calls.push(c as Record<string, unknown>);
        return { ok: true, apps: 2 };
      },
    });
    const jwt = await staffJwt();
    const post = (path: string, body: unknown) => worker.fetch(new Request(`${ADMIN}${path}`, { method: 'POST', headers: { ...CSRF, 'cf-access-jwt-assertion': jwt }, body: JSON.stringify(body) }), envWith({ API: api }));
    const res = await post('/api/apps', { orgId: org, scopeId: 'sabc', environment: 'test', name: 'App', origins: ['https://a.partner.example'], orgOwnerSubs: ['forged'] });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ app: { id: 'app_new' }, publishableKey: 'pk_test_x', createdScope: false });
    expect(calls[0]).toMatchObject({ orgId: org, scopeId: 'sabc', environment: 'test', name: 'App', origins: ['https://a.partner.example'], orgOwnerSubs: [o1.sub], actor: { kind: 'hana', id: STAFF_SUB } });
    expect((await post('/api/scopes/sabc/assign', { orgId: org })).status).toBe(200);
    expect(calls[1]).toMatchObject({ scopeId: 'sabc', orgId: org, orgOwnerSubs: [o1.sub] });
    // The real API refuses an app for an org with no security contact before it reads the chain.
    const real = await adminRequest('/api/apps', { body: { orgId: org, scopeId: 'sabc', environment: 'test', name: 'App', origins: [] } });
    expect(real.status).toBe(409);
    expect(await json(real)).toMatchObject({ error: { code: 'no_security_contact' } });
  });

  it('origins: propose and remove; changes: cancel and the expedite rules; keys: revoke; app detail and the org’s changes', async () => {
    const app = await seedHotApp();
    const v = await hotVersion(app.id);
    const added = await json<{ changes: { id: string; status: string }[] }>(await adminRequest(`/api/apps/${app.id}/origins`, { body: { orgId: app.org, add: ['https://new.partner.example'], expectedVersion: v.origins } }));
    expect(added.changes[0]).toMatchObject({ status: 'pending' });
    const id = added.changes[0]!.id;
    // A staff proposal is never expedited.
    expect((await adminRequest(`/api/changes/${id}/expedite`, { body: { reason: 'Confirmed with the contact by phone today' } })).status).toBe(403);
    expect((await adminRequest(`/api/changes/${id}/cancel`, { body: { orgId: app.org } })).status).toBe(200);
    const detail = await json<{ app: { origins: { origin: string }[]; keys: { id: string }[]; originsVersion: number } }>(await adminRequest(`/api/apps/${app.id}?org=${app.org}`));
    expect(detail.app.origins.map((o) => o.origin)).toEqual(['https://app.partner.example']);
    expect((await adminRequest(`/api/apps/${app.id}?org=org_other12345`)).status).toBe(404);
    const removed = await adminRequest(`/api/apps/${app.id}/origins/remove`, { body: { orgId: app.org, remove: ['https://app.partner.example'], expectedVersion: detail.app.originsVersion } });
    expect(removed.status).toBe(200);
    expect((await adminRequest(`/api/apps/${app.id}/keys/${detail.app.keys[0]!.id}/revoke`, { body: { orgId: app.org } })).status).toBe(200);
    expect((await adminRequest(`/api/apps/${app.id}/off`, { body: { orgId: app.org, what: 'policy', expectedVersion: (await hotVersion(app.id)).settings } })).status).toBe(200);
    const changes = await json<{ changes: { kind: string; actorId: string }[] }>(await adminRequest(`/api/orgs/${app.org}/changes`));
    expect(changes.changes.map((c) => c.kind)).toEqual(expect.arrayContaining(['origin.proposed', 'change.cancelled', 'origin.removed', 'key.revoked']));
    expect(changes.changes.every((c) => c.actorId === STAFF_SUB || c.actorId !== '')).toBe(true);
    expect((await adminRequest(`/api/apps/${app.id}/delete`, { body: {} })).status).toBe(200);
  });
});

describe('frame-only web addresses (D934)', () => {
  it('a staff add marked frame-only is a pending change with the mark; a tightening works at once, once; the ledger says so as the staff actor', async () => {
    const app = await seedHotApp(undefined, { origins: ['https://app.partner.example', 'https://kept.partner.example'] });
    const v = await hotVersion(app.id);
    const added = await json<{ changes: { id: string; origin: string; frameOnly?: true }[] }>(
      await adminRequest(`/api/apps/${app.id}/origins`, { body: { orgId: app.org, add: ['https://widget.network.example', 'https://shop.partner.example'], frameOnly: ['https://widget.network.example'], expectedVersion: v.origins } }),
    );
    expect(added.changes.map((c) => [c.origin, c.frameOnly ?? false])).toEqual([
      ['https://shop.partner.example', false],
      ['https://widget.network.example', true],
    ]);
    expect(await env.HOT_DB.prepare('SELECT origin, frame_only FROM app_origins WHERE app_id = ?1 ORDER BY origin').bind(app.id).all().then((r) => r.results)).toEqual([
      { origin: 'https://app.partner.example', frame_only: 0 },
      { origin: 'https://kept.partner.example', frame_only: 0 },
      { origin: 'https://shop.partner.example', frame_only: 0 },
      { origin: 'https://widget.network.example', frame_only: 1 },
    ]);
    // A mark on an address it doesn't add: refused, nothing written.
    const stray = await adminRequest(`/api/apps/${app.id}/origins`, { body: { orgId: app.org, add: ['https://other.partner.example'], frameOnly: ['https://nope.example'], expectedVersion: (await hotVersion(app.id)).origins } });
    expect(stray.status).toBe(400);
    // The tightening: at once, one ledger row by the staff member.
    const before = (await hotVersion(app.id)).origins;
    const tight = await adminRequest(`/api/apps/${app.id}/origins/frame-only`, { body: { orgId: app.org, origins: ['https://app.partner.example'], expectedVersion: before } });
    expect(tight.status).toBe(200);
    expect(await json(tight)).toEqual({ version: before + 1 });
    expect(await env.HOT_DB.prepare("SELECT frame_only FROM app_origins WHERE app_id = ?1 AND origin = 'https://app.partner.example'").bind(app.id).first()).toEqual({ frame_only: 1 });
    expect(await env.HOT_DB.prepare("SELECT actor_kind, actor_id FROM app_changes WHERE kind = 'origin.frame_only' AND app_id = ?1").bind(app.id).first()).toEqual({ actor_kind: 'hana', actor_id: STAFF_SUB });
    // Again: already frame-only (409); another org's app: 404.
    expect((await adminRequest(`/api/apps/${app.id}/origins/frame-only`, { body: { orgId: app.org, origins: ['https://app.partner.example'], expectedVersion: before + 1 } })).status).toBe(409);
    expect((await adminRequest(`/api/apps/${app.id}/origins/frame-only`, { body: { orgId: 'org_other12345', origins: ['https://app.partner.example'], expectedVersion: before + 1 } })).status).toBe(404);
    // Never the last web address in force that works on its own page (the waiting shop one doesn't count): 409.
    expect((await adminRequest(`/api/apps/${app.id}/origins/frame-only`, { body: { orgId: app.org, origins: ['https://kept.partner.example'], expectedVersion: before + 1 } })).status).toBe(409);
    // The app's read marks both.
    const detail = await json<{ app: { origins: { origin: string; frameOnly?: true }[] } }>(await adminRequest(`/api/apps/${app.id}?org=${app.org}`));
    expect(detail.app.origins.filter((o) => o.frameOnly).map((o) => o.origin)).toEqual(['https://app.partner.example', 'https://widget.network.example']);
  });
});

describe('a shared scope (D915)', () => {
  it('marks the app’s scope through the real API as the staff actor, once; then a staff policy is refused in the shared words; another org is not_found', async () => {
    const app = await seedHotApp();
    const res = await adminRequest(`/api/scopes/${app.scope}/app-user-ids`, { body: { orgId: app.org } });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ changed: true });
    expect(await env.HOT_DB.prepare('SELECT app_user_ids FROM scopes WHERE scope_id = ?1').bind(app.scope).first()).toEqual({ app_user_ids: 1 });
    expect(await env.HOT_DB.prepare("SELECT actor_kind, actor_id FROM app_changes WHERE kind = 'scope.app_user_ids' AND scope_id = ?1").bind(app.scope).first()).toEqual({ actor_kind: 'hana', actor_id: STAFF_SUB });
    expect(await json(await adminRequest(`/api/scopes/${app.scope}/app-user-ids`, { body: { orgId: app.org } }))).toEqual({ changed: false });
    const detail = await json<{ app: { sharedScope: boolean; sharedWallet: boolean } }>(await adminRequest(`/api/apps/${app.id}?org=${app.org}`));
    expect(detail.app).toMatchObject({ sharedScope: true, sharedWallet: true });
    const policy = await adminRequest(`/api/apps/${app.id}/changes`, { body: { orgId: app.org, kind: 'policy_set', policy: { v: 1 }, expectedVersion: (await hotVersion(app.id)).settings } });
    expect(policy.status).toBe(400);
    expect(await json(policy)).toEqual({ error: { code: 'policy_invalid', message: 'Auto-approve is off for apps that share a wallet' } });
    expect((await adminRequest(`/api/scopes/${app.scope}/app-user-ids`, { body: { orgId: 'org_other12345' } })).status).toBe(404);
  });

  it('a live scope is refused by the route before the API is asked to mark it, and createApp with the mark for a live app too', async () => {
    const app = await seedHotApp();
    const live = `s${uid().toLowerCase()}`;
    const key = newPublishableKey('live');
    await env.HOT_DB.prepare("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at) VALUES (?1, ?2, 'live', NULL, 1, 1)").bind(live, app.org).run();
    await env.HOT_DB.prepare("INSERT INTO apps (id, name, scope_id, org_id, publishable_key, status, plan) VALUES (?1, 'Live', ?2, ?3, ?4, 'active', 'free')").bind(`app_${uid()}`, live, app.org, key).run();
    const calls: string[] = [];
    const api = overrideBinding(env.API, {
      setScopeAppUserIds: async () => {
        calls.push('setScopeAppUserIds');
        return { ok: true, changed: true };
      },
    });
    const jwt = await staffJwt();
    const post = (path: string, body: unknown) => worker.fetch(new Request(`${ADMIN}${path}`, { method: 'POST', headers: { ...CSRF, 'cf-access-jwt-assertion': jwt }, body: JSON.stringify(body) }), envWith({ API: api }));
    const res = await post(`/api/scopes/${live}/app-user-ids`, { orgId: app.org });
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: { code: 'env_mismatch', message: 'Only a test scope can be marked as shared for now: a live shared scope needs its own security review first' } });
    expect(calls).toEqual([]);
    // The real API refuses it too.
    expect(await json(await adminRequest(`/api/scopes/${live}/app-user-ids`, { body: { orgId: app.org } }))).toMatchObject({ error: { code: 'env_mismatch' } });
    const created = await adminRequest('/api/apps', { body: { orgId: app.org, scopeId: 'snewlive1', environment: 'live', name: 'Live app', origins: [], appUserIds: true } });
    expect(created.status).toBe(400);
    expect(await json(created)).toMatchObject({ error: { code: 'env_mismatch' } });
  });
});

describe('audit and CSV', () => {
  it('GET /api/audit: console rows by filter, and with an org filter its app changes', async () => {
    const app = await seedHotApp();
    await seedConsoleOrg(app.org);
    await adminRequest(`/api/orgs/${app.org}/freeze`, { body: { frozen: true } });
    await adminRequest(`/api/apps/${app.id}/suspend`, { body: { bit: 1 } });
    const d = await json<{ rows: { action: string; orgId: string }[]; changes: { kind: string }[] | null }>(await adminRequest(`/api/audit?orgId=${app.org}`));
    expect(d.rows.map((r) => r.action)).toContain('org.frozen');
    expect(d.rows.every((r) => r.orgId === app.org)).toBe(true);
    expect(d.changes!.length).toBeGreaterThan(0);
    const all = await json<{ changes: unknown }>(await adminRequest('/api/audit'));
    expect(all.changes).toBeNull();
    expect((await adminRequest('/api/audit?from=abc')).status).toBe(400);
  });

  it('GET /api/audit.csv merges both sources newest first, safe against formula injection', async () => {
    const app = await seedHotApp();
    await seedConsoleOrg(app.org, '=HYPERLINK("http://evil.example")');
    await adminRequest(`/api/orgs/${app.org}/freeze`, { body: { frozen: true } });
    // A partner-controlled value in a detail: the app's name.
    await env.HOT_DB.prepare('UPDATE apps SET name = ?1 WHERE id = ?2').bind('@SUM(1+1)', app.id).run();
    await adminRequest(`/api/apps/${app.id}/delete`, { body: {} });
    const res = await adminRequest(`/api/audit.csv?orgId=${app.org}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="audit-sandbox-test-\d{4}-\d{2}-\d{2}\.csv"$/u);
    const text = await res.text();
    const lines = text.split('\r\n');
    expect(lines[0]).toBe('source,seq,at,org_id,app_id,scope_id,action,actor_kind,actor_id,actor_email,target,outcome,request_id,near_tx,country,detail');
    expect(text).toContain('app_changes');
    expect(text).toContain('audit_log');
    expect(text).toContain('app.deleted');
    // The detail JSON is one quoted cell: the name inside it can't start a cell.
    expect(text).not.toMatch(/(^|,)@SUM/mu);
    const ats = lines.slice(1).filter(Boolean).map((l) => l.split(',')[2]!);
    expect([...ats].sort().reverse()).toEqual(ats);
  });

  it('D925 after PR 153’s review: a person’s audit reference filters only from a POST body, never from a URL; the CSV too', async () => {
    const org = await seedConsoleOrg();
    const ref = 'lr1_AbCdEfGhIjKlMnOpQrStUA';
    const other = 'lr1_ZyXwVuTsRqPoNmLkJiHgFA';
    for (const [target, rid] of [[ref, `req_lk_${Date.now()}a`], [other, `req_lk_${Date.now()}b`]] as const)
      await env.CONSOLE_TEST_DB.prepare(
        "INSERT INTO audit_log (at, actor_kind, actor_id, actor_email, org_id, action, target, details_json, request_id, outcome) VALUES (?, 'member', 'usr_owner1', 'owner@partner.example', ?, 'users.link_view', ?, '{\"by\":\"panel\",\"kind\":\"userId\",\"of\":\"scope\"}', ?, 'ok')",
      )
        .bind(Date.now(), org, target, rid)
        .run();
    // In the body: only that person's rows.
    const posted = await json<{ rows: { target: string }[] }>(await adminRequest(`/api/audit?orgId=${org}`, { body: { target: ref } }));
    expect(posted.rows.map((r) => r.target)).toEqual([ref]);
    // In the URL: ignored, as if not given (both rows).
    const fromUrl = await json<{ rows: { target: string }[] }>(await adminRequest(`/api/audit?orgId=${org}&target=${ref}`));
    expect(fromUrl.rows.map((r) => r.target).sort()).toEqual([ref, other].sort());
    // Not a reference: refused by the RPC's schema (a User ID is never a filter).
    expect((await adminRequest(`/api/audit?orgId=${org}`, { body: { target: 'u1_AbCdEfGhIjKlMnOpQrStUA' } })).status).toBe(400);
    // The CSV: by POST with the body's reference, and the GET form ignores one in its URL.
    const csv = await (await adminRequest(`/api/audit.csv?orgId=${org}`, { body: { target: ref } })).text();
    expect(csv).toContain(ref);
    expect(csv).not.toContain(other);
    const csvGet = await (await adminRequest(`/api/audit.csv?orgId=${org}&target=${ref}`)).text();
    expect(csvGet).toContain(other);
  });

  it('csvCell: quoting and the formula prefix, numbers untouched', () => {
    expect(csvCell('=cmd|calc')).toBe("'=cmd|calc");
    expect(csvCell('@x')).toBe("'@x");
    expect(csvCell('-x')).toBe("'-x");
    expect(csvCell('+1+1')).toBe("'+1+1");
    expect(csvCell('-12')).toBe('-12');
    expect(csvCell(-12)).toBe('-12');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
    expect(csvCell(null)).toBe('');
  });
});

describe('the route table', () => {
  it('is the spec’s C8 routes, C12’s, C13’s, C14’s, C8b’s Users routes, C15’s lookup (POST), the System status (D425), Gas sponsorship (D843), Partner labels (D894), the sessions floor’s refresh now (D1077) and the staff member’s own read count (D951); no user export', () => {
    expect(ROUTE_TABLE).toMatchInlineSnapshot(`
      [
        "GET /api/me",
        "GET /api/status",
        "POST /api/sessions-floor/refresh",
        "GET /api/evm-relay/:chain",
        "POST /api/evm-relay/:chain/act",
        "GET /api/labels",
        "POST /api/labels/controls",
        "GET /api/labels/:changeId",
        "POST /api/labels/:changeId/act",
        "GET /api/orgs",
        "GET /api/orgs/:org",
        "POST /api/orgs/:org/freeze",
        "GET /api/orgs/:org/platform",
        "POST /api/orgs/:org/platform-keys",
        "POST /api/orgs/:org/platform-keys/:id/approve",
        "POST /api/orgs/:org/platform-keys/:id/revoke",
        "POST /api/orgs/:org/platform-keys/:id/cancel",
        "GET /api/orgs/:org/platform-calls",
        "GET /api/platform-queue",
        "POST /api/platform/confirm-staff-origins",
        "POST /api/orgs/:org/platform-switch",
        "POST /api/orgs/:org/suspend",
        "PUT /api/orgs/:org/security-contacts",
        "GET /api/orgs/:org/members",
        "POST /api/orgs/:org/members/:user",
        "GET /api/orgs/:org/changes",
        "POST /api/invites",
        "GET /api/invites/new-orgs",
        "POST /api/invites/:id/revoke",
        "POST /api/users/:user/disable",
        "POST /api/owner-grants/:id/cancel",
        "POST /api/apps",
        "POST /api/scopes/:scope/assign",
        "POST /api/scopes/:scope/app-user-ids",
        "GET /api/apps/:app",
        "POST /api/apps/:app/suspend",
        "POST /api/apps/:app/resume",
        "POST /api/apps/:app/delete",
        "POST /api/apps/:app/origins",
        "POST /api/apps/:app/origins/remove",
        "POST /api/apps/:app/origins/frame-only",
        "POST /api/apps/:app/changes",
        "POST /api/apps/:app/off",
        "POST /api/apps/:app/mainnet-demo",
        "POST /api/apps/:app/keys/:key/revoke",
        "POST /api/changes/:id/cancel",
        "POST /api/changes/:id/expedite",
        "GET /api/audit",
        "POST /api/audit",
        "GET /api/audit.csv",
        "POST /api/audit.csv",
        "GET /api/security",
        "GET /api/monitoring",
        "GET /api/monitoring/alerts",
        "GET /api/monitoring/actions",
        "POST /api/monitoring/alerts/:id/ack",
        "GET /api/governance/pending-upgrades",
        "GET /api/playbooks",
        "GET /api/playbooks/:id",
        "GET /api/reports",
        "GET /api/statements",
        "GET /api/statements/:org/:month",
        "POST /api/statements/:org/:month/issue",
        "POST /api/exports/:org/:month",
        "GET /api/exports/:org/:month/:file",
        "GET /api/rates",
        "PUT /api/rates/:day",
        "GET /api/retention",
        "GET /api/email/issuer",
        "GET /api/email/links",
        "POST /api/users/search",
        "POST /api/users/find",
        "POST /api/users/get",
        "GET /api/me/directory-reads",
        "POST /api/support/lookup",
      ]
    `);
    // The only exports are C12's ledger CSVs (/api/exports/:org/:month): no user export.
    expect(ROUTE_TABLE.join('\n')).not.toMatch(/users?\/export|export\/users?|\.csv.*users|users.*\.csv|GET \/api\/support/u);
    // The Users routes and the Support ID lookup are POST only: no address, sub or code in a URL.
    expect(ROUTE_TABLE.filter((x) => /\/api\/(users\/(search|find|get)|support\/lookup)$/u.test(x)).every((x) => x.startsWith('POST '))).toBe(true);
  });
});
