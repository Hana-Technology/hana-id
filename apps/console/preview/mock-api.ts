// The console's local preview harness (dev only, never deployed): a Vite plugin that answers the SPA's `/api/*` calls
// with the fake data of preview/fixtures.ts, so every screen and state can be opened and screenshotted on localhost
// with no Worker, D1, session or Google. `GET /__preview/<scenario>?to=<path>` picks a scenario (a cookie) and goes to
// the path. The answers have the console's shapes; writes answer success (or, in `errors`, a representative refusal)
// and change nothing. The real console's CSRF, session and step-up checks are not imitated: this is a picture of the
// SPA, not of the security boundary (apps/console/README.md "Local preview").
import { canonicalJson, policyId, validateAutoApprovePolicy } from '@hana-id/core/policy';
import { normalisePartnerAppName } from '@hana-id/console-core';
import * as F from './fixtures.ts';

// `email-only`: every app offers email alone.
// `staff-proposer` (D931): an owner signed in with the email of the staff member who added a four-eyes web address.
export const SCENARIOS = ['owner', 'viewer', 'frozen', 'multi', 'new-org', 'signed-out', 'errors', 'session-ending', 'session-ended', 'not-chain-owner', 'near-chain-owner', 'staff-proposer', 'email-only'] as const;
export type Scenario = (typeof SCENARIOS)[number];

export interface Answer {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

const ok = (body: unknown): Answer => ({ status: 200, body });
const fail = (status: number, code: string, message: string, extra: Record<string, unknown> = {}): Answer => ({ status, body: { error: { code, message }, ...extra } });

interface ActionRecord {
  id: string;
  kind: string;
  status: 'pending' | 'ok' | 'failed' | 'expired';
  decoded: Record<string, unknown>;
  expiresAt: number;
  returnTo?: string;
  outcome?: Record<string, unknown>;
}

/** The harness's state: the actions built in this run (a fresh sign-in's review page reads them back). */
export class PreviewState {
  readonly actions = new Map<string, ActionRecord>();
  /** The Email login page's state; `/__preview/<scenario>?email=<state>` picks it. */
  emailState = 'off';
  /** When it was picked: `unlocking` waits 60 s from then, as sandbox-dev's timelock does, then is ready. */
  emailSince = Date.now();
  pickEmail(state: string, now = Date.now()): void {
    this.emailState = state;
    this.emailSince = now;
  }
  private n = 0;
  nextActionId(): string {
    this.n += 1;
    // The real shape (base58: no 0), so the SPA's address check (D952) takes it.
    return `act_Pv${String(this.n).replace(/0/gu, 'o').padStart(10, 'x')}`;
  }
}

/** A few fixed actions, so each state of the review page has a URL (`/actions/act_demo…`, ids of the real shape, D952). */
function demoAction(id: string, now: number): ActionRecord | undefined {
  const app = F.appDetails(now)[0]!;
  const policy = F.livePolicy();
  const originDecoded = { appId: app.id, appName: app.name, environment: 'live', add: [{ origin: 'https://checkout.lumenpay.io', display: 'https://checkout.lumenpay.io', idn: false }, { origin: new URL('https://lumènpay.io').origin, display: 'https://lumènpay.io', idn: true }], remove: [], originsVersion: 7, waitMs: 86_400_000 };
  const expiresAt = now + 4 * 60_000 + 20_000;
  switch (id) {
    case 'act_demoaddorigin':
      return { id, kind: 'origin.add', status: 'pending', decoded: originDecoded, expiresAt };
    case 'act_demoautoapprove':
      return { id, kind: 'policy.set', status: 'pending', decoded: { appId: app.id, appName: app.name, policyId: policy.policyId, label: policy.label, policy: policy.json, parentOrigin: 'https://app.lumenpay.io', sessionTtlMs: app.settings.sessionTtlMs, settingsVersion: 12 }, expiresAt };
    case 'act_demosettings':
      return { id, kind: 'app.settings', status: 'pending', decoded: { appId: app.id, appName: app.name, from: app.settings, changes: { sessionTtlMs: 8 * 3_600_000, idleTtlMs: 45 * 60_000 }, settingsVersion: 12 }, expiresAt };
    case 'act_demoinvitation':
      return { id, kind: 'member.invite', status: 'pending', decoded: { email: 'noor.haddad@examplelabs.example', role: 'owner', ownerWait: true }, expiresAt };
    case 'act_demoowneraction':
      return { id, kind: 'owner_action', status: 'pending', decoded: { scopeId: 'slumenlive', actionNonce: 6, method: 'remove_client', provider: 'google', aud: '204871935513-k2v9mq8d0w7hj1n3s6e4c5t0b8a2f9xg.apps.googleusercontent.com', immediate: true, googleRemovalWarning: 'locks_out_google_users' }, expiresAt };
    case 'act_demoaddoriginok':
      return { id, kind: 'origin.add', status: 'ok', decoded: originDecoded, expiresAt: now - 60_000, outcome: { status: 'ok', version: 8, changeId: 'gc_Ch4kq81Ns' } };
    case 'act_demoremoveerror':
      return { id, kind: 'member.remove', status: 'failed', decoded: { userId: 'usr_Sm9Lk2Vb7q', email: 'sam.okafor@examplelabs.example' }, expiresAt: now - 60_000, outcome: { status: 'failed', code: 'sub_mismatch' } };
    case 'act_demoregisterkey':
      return { id, kind: 'platform.key_add', status: 'pending', decoded: { scopeIds: ['slumentest'], label: 'Production backend', thumbprint: F.platformKeys(now)[0]!.thumbprint, fourEyes: false }, expiresAt, returnTo: `/orgs/${F.ORG_ID}/platform-keys` };
    case 'act_demokeyconfirm':
      return { id, kind: 'platform.key_confirm', status: 'pending', decoded: { keyId: 'pkc_Ws4Bn8Rt5Wp1Qa', label: 'Standby key', thumbprint: F.platformKeys(now)[1]!.thumbprint, scopeIds: ['slumentest', 'srewardstest'], proposedByKind: 'member', fourEyes: true }, expiresAt, returnTo: `/orgs/${F.ORG_ID}/platform-keys` };
    // D931: an owner's confirmation of two of Coffee Club's web addresses (one an IDN), before and after the sign-in.
    case 'act_democonfirmnow':
      return { id, kind: 'origin.confirm', status: 'pending', decoded: decodedFor('origin.confirm', { appId: 'app_Pk3Cf8Ld2w', changeIds: ['gc_Pk4Ws9Ra1', 'gc_Pk6Id3Ka7'] }, now), expiresAt, returnTo: `/orgs/${F.ORG_ID}/apps/app_Pk3Cf8Ld2w/origins` };
    case 'act_democonfirmok':
      return { id, kind: 'origin.confirm', status: 'ok', decoded: decodedFor('origin.confirm', { appId: 'app_Pk3Cf8Ld2w', changeIds: ['gc_Pk4Ws9Ra1', 'gc_Pk6Id3Ka7'] }, now), expiresAt: now - 60_000, returnTo: `/orgs/${F.ORG_ID}/apps/app_Pk3Cf8Ld2w/origins`, outcome: { status: 'ok', confirmedAt: now - 90_000, confirmed: 2 } };
    case 'act_democonfirmerror':
      return { id, kind: 'origin.confirm', status: 'failed', decoded: decodedFor('origin.confirm', { appId: 'app_Pk3Cf8Ld2w', changeIds: ['gc_Pk4Ws9Ra1'] }, now), expiresAt: now - 60_000, returnTo: `/orgs/${F.ORG_ID}/apps/app_Pk3Cf8Ld2w/origins`, outcome: { status: 'failed', code: 'not_owner' } };
    // D934: adding the network's widget (only inside Coffee Club's other web addresses) and a kiosk page.
    case 'act_demoframeorigin':
      return { id, kind: 'origin.add', status: 'pending', decoded: decodedFor('origin.add', { appId: 'app_Pk3Cf8Ld2w', add: ['https://pay.lumenpay.example', 'https://tables.coffeeclub.example'], frameOnly: ['https://pay.lumenpay.example'] }, now), expiresAt, returnTo: `/orgs/${F.ORG_ID}/apps/app_Pk3Cf8Ld2w/origins` };
    case 'act_demotimedout':
      return { id, kind: 'raw_sign.on', status: 'expired', decoded: { appId: app.id, appName: app.name, settingsVersion: 12 }, expiresAt: now - 30_000 };
    default:
      return undefined;
  }
}

/** The policy check the console runs (apps/console/src/policy.ts), at the app's session length. */
function checked(policy: unknown, sessionTtlMs: number): { ok: true; policy: unknown; policyId: string; label: string } | { ok: false; problems: readonly string[] } {
  const r = validateAutoApprovePolicy(policy, { sessionTtlMs });
  if (!r.ok) return { ok: false, problems: r.problems };
  return { ok: true, policy: JSON.parse(canonicalJson(r.policy)) as unknown, policyId: policyId(r.policy, { sessionTtlMs }), label: r.policy.label };
}

/** What a built action shows, from the request's params (the real console builds it from the stored app). */
function decodedFor(kind: string, params: Record<string, unknown>, now: number): Record<string, unknown> {
  const app = F.appDetails(now).find((a) => a.id === params.appId);
  const base = app ? { appId: app.id, appName: app.name, environment: app.environment, settingsVersion: app.settingsVersion } : {};
  const asOrigin = (s: unknown) => {
    const display = String(s);
    let origin = display;
    try {
      origin = new URL(display).origin;
    } catch {
      /* the real console refuses it (origin_refused); the picture shows it as typed */
    }
    return { origin, display, idn: origin !== display };
  };
  switch (kind) {
    case 'origin.add': {
      // D934: the marked ones, as the console builds them (actions.ts: frameOnly on those adds only).
      const marked = new Set(((params.frameOnly as unknown[]) ?? []).map((x) => asOrigin(x).origin));
      return { ...base, add: ((params.add as unknown[]) ?? []).map(asOrigin).map((o) => ({ ...o, ...(marked.has(o.origin) ? { frameOnly: true } : {}) })), remove: [] };
    }
    case 'policy.set': {
      const ttl = app?.settings.sessionTtlMs ?? 43_200_000;
      const v = checked(params.policy, ttl);
      return { ...base, ...(v.ok ? { policyId: v.policyId, label: v.label, policy: v.policy } : {}), parentOrigin: app?.origins[0]?.display ?? null, sessionTtlMs: ttl };
    }
    case 'app.settings': {
      const { appId: _drop, ...changes } = params;
      return { ...base, from: app?.settings, changes };
    }
    case 'app.resume':
      return { ...base, otherSuspensions: ((app?.suspendedBy ?? 0) & 3) !== 0 };
    case 'member.invite':
      return { email: params.email, role: params.role, ownerWait: params.role === 'owner' };
    case 'member.role':
    case 'member.remove': {
      const m = F.members(now).members.find((x) => x.userId === params.userId);
      return { userId: params.userId, email: m?.email ?? 'someone@examplelabs.example', ...(kind === 'member.role' ? { role: params.role } : {}) };
    }
    case 'org.policy':
      return { requiredHd: params.requiredHd ?? null };
    case 'platform.key_add':
      return { scopeIds: params.scopeIds, label: params.label, thumbprint: 'Xk2Lq7Vb9Nm4Wc1Rt8Pz5Hd3Gf6Js0Ya2Ue7Ok4Ib9', fourEyes: false };
    case 'platform.key_accept':
    case 'platform.key_confirm': {
      const k = F.platformKeys(now).find((x) => x.id === params.keyId);
      return k ? { keyId: k.id, label: k.label, thumbprint: k.thumbprint, scopeIds: k.scopes, proposedByKind: k.proposedByKind, fourEyes: k.fourEyes } : {};
    }
    case 'origin.confirm': {
      // D931: as the console builds it (confirmations.ts buildConfirmation): the ticked web addresses, sorted.
      const ids = ((params.changeIds as unknown[]) ?? []).map(String).sort();
      const v = ids[0] ? F.confirmationView(now, ids[0]) : undefined;
      if (!v) return base;
      const framed = framedIds(now);
      const shown = v.changes.filter((c) => ids.includes(c.changeId)).map((c) => ({ changeId: c.changeId, origin: c.origin, display: c.display, idn: c.idn, activeFrom: c.activeFrom, ...(framed.has(c.changeId) ? { frameOnly: true } : {}) }));
      return { appId: v.app.id, appName: v.app.name, scopeId: v.app.scopeId, proposedByKind: v.proposedByKind, ...(v.keyLabel !== undefined ? { keyLabel: v.keyLabel } : {}), changes: shown };
    }
    case 'owner_action':
      return { scopeId: params.scopeId, actionNonce: 6, method: params.method, ...(params.aud ? { aud: params.aud, provider: String(params.aud).startsWith('email:') ? 'email' : 'google', immediate: true } : {}), ...(params.change ? { change: (params.change as { kind?: string }).kind === 'AddEmailClient' ? { kind: 'AddClient', provider: 'email', aud: `email:${String(params.scopeId)}` } : params.change } : {}) };
    default:
      return base;
  }
}

/** D934: the change ids whose web addresses the apps may use only inside their other web addresses (the API's getConfirmation marks each one, D934). */
function framedIds(now: number): Set<string> {
  return new Set(F.appDetails(now).flatMap((a) => a.origins.filter((o) => o.frameOnly === true && o.changeId !== undefined).map((o) => o.changeId!)));
}

/** The page an action returns to, as the console builds it (apps/console/src/actions.ts `returnPath`, D711), from its known names only. */
function returnFor(orgId: string, kind: string, params: Record<string, unknown>, r: unknown): string {
  const page = typeof r === 'object' && r !== null ? (r as { page?: unknown }).page : undefined;
  const appId = typeof params.appId === 'string' ? params.appId : typeof r === 'object' && r !== null && typeof (r as { appId?: unknown }).appId === 'string' ? (r as { appId: string }).appId : undefined;
  const def: Record<string, string> = { 'origin.add': 'origins', 'origin.confirm': 'origins', 'policy.set': 'signing', 'raw_sign.on': 'signing', 'app.resume': 'suspend', 'app.settings': 'sessions', owner_action: 'scope' };
  const p = typeof page === 'string' && ['origins', 'signing', 'suspend', 'sessions', 'email', 'scope', 'members', 'platform-keys'].includes(page) ? page : (def[kind] ?? (kind.startsWith('platform.') ? 'platform-keys' : 'members'));
  if (p === 'members') return `/orgs/${orgId}/members`;
  if (p === 'platform-keys') return `/orgs/${orgId}/platform-keys`;
  if (p === 'scope') return `/orgs/${orgId}/scopes/${String(params.scopeId)}`;
  return appId && F.appDetails(Date.now()).some((x) => x.id === appId) ? `/orgs/${orgId}/apps/${appId}/${p}` : `/orgs/${orgId}`;
}

const ORG_PATH = /^\/api\/orgs\/([^/]+)(\/.*)?$/u;

/** The answer to one `/api/*` request in a scenario (pure apart from `state.actions`; the tests call it). */
export function answer(scenario: Scenario, method: string, url: URL, body: unknown, state: PreviewState, now = Date.now()): Answer {
  const path = url.pathname;
  const role = scenario === 'viewer' ? 'viewer' : 'owner';
  const frozen = scenario === 'frozen';
  if (path === '/api/auth/start' && method === 'POST') return ok({ startUrl: '/__preview/owner?to=/' });
  // D931: the confirmation notice's removal link (no session: any scenario). `errors`: the link has expired.
  if ((path === '/api/remove/preview' || path === '/api/remove') && method === 'POST') {
    const b = (body ?? {}) as { changeId?: unknown; token?: unknown };
    if (typeof b.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(b.token)) return fail(400, 'bad_request', 'Expected {changeId, token}');
    if (scenario === 'errors') return fail(403, 'forbidden', 'This link has expired: an owner can remove the web address in the partner portal');
    const p = F.removalPreview(now, String(b.changeId));
    if (!p) return fail(403, 'forbidden', 'This link is not valid for this web address');
    if (path === '/api/remove/preview') return ok(p);
    if (!p.removable) return fail(409, 'not_pending', 'This web address was already removed');
    return ok({ changeId: p.changeId, appName: p.appName, origin: p.origin, display: p.display, idn: p.idn });
  }
  if (scenario === 'signed-out') return fail(401, 'unauthenticated', 'Sign in again');
  if (path === '/api/auth/logout' && method === 'POST') return ok({});
  // The session's end: `session-ending` is 4 min from its 12 h absolute end (the warning; inside a demo action's
  // 4 min 20 s, so the fresh sign-in page says the session ends first); in `session-ended` the reads work but every
  // write answers 401, as a session that ended mid-task does (the banner, Try again).
  if (scenario === 'session-ended' && method === 'POST') return fail(401, 'unauthenticated', 'Sign in again');
  if (path === '/api/me') return ok({ ...F.me({ multi: scenario === 'multi', users: scenario !== 'new-org', role, frozen }), sessionExpiresAt: now + (scenario === 'session-ending' ? 4 * 60_000 : 9 * 3_600_000) });

  const act = /^\/api\/actions\/([^/]+)(\/google)?$/u.exec(path);
  if (act) {
    const id = act[1]!;
    const a = state.actions.get(id) ?? demoAction(id, now);
    if (!a) return fail(404, 'not_found', 'Not found');
    if (act[2] && method === 'POST') {
      if (a.status !== 'pending') return fail(409, 'step_up_expired', 'This confirmation has expired or was used: start again');
      // Stands in for Google: the real flow goes to the auth origin, then Google, then back to /actions/:id#.
      state.actions.set(id, { ...a, status: 'ok', outcome: { status: 'ok' } });
      return ok({ startUrl: `/actions/${id}` });
    }
    return ok(a);
  }
  if (path === '/api/cancel' || path === '/api/owner-grants/cancel' || path === '/api/platform-keys/cancel' || path === '/api/platform-keys/revoke') return scenario === 'errors' ? fail(409, 'not_pending', 'not_pending') : ok({});
  // D931: which organisation the email's Confirm link's change is in.
  const confirmOrg = /^\/api\/confirmations\/([^/]+)\/org$/u.exec(path);
  if (confirmOrg) {
    const v = F.confirmationView(now, confirmOrg[1]!);
    return v ? ok({ orgId: F.ORG_ID, appId: v.app.id }) : fail(404, 'not_found', 'Not found');
  }
  const keyOrg = /^\/api\/platform-keys\/([^/]+)\/org$/u.exec(path);
  if (keyOrg) return F.platformKeys(now).some((k) => k.id === keyOrg[1]) ? ok({ orgId: F.ORG_ID }) : fail(404, 'not_found', 'Not found');

  const m = ORG_PATH.exec(path);
  if (!m) return fail(404, 'not_found', 'Not found');
  const orgId = m[1]!;
  const rest = m[2] ?? '';
  if (orgId !== F.ORG_ID && !(scenario === 'multi' && orgId === F.ORG2_ID)) return fail(404, 'not_found', 'Not found');
  const apps = scenario === 'new-org' || orgId === F.ORG2_ID ? [] : scenario === 'email-only' ? F.appDetails(now).map((a) => ({ ...a, settings: { ...a.settings, googleWebClientId: null, loginMethods: 'email' as const } })) : F.appDetails(now);

  if (method === 'POST') return write(scenario, orgId, rest, body, state, now);

  if (rest === '') return ok(F.org(orgId, role, frozen));
  if (scenario === 'errors' && rest === '/apps') return fail(503, 'near_unavailable', 'NEAR RPC is unavailable: try again');
  if (scenario === 'errors' && rest !== '/apps' && !rest.startsWith('/apps/')) return fail(429, 'rate_limited', 'Too many requests; try again in a minute', {});
  if (rest === '/apps') return ok({ apps: apps.map(F.summaryOf) });
  const appM = /^\/apps\/([^/]+)$/u.exec(rest);
  if (appM) {
    const a = apps.find((x) => x.id === appM[1]);
    return a ? ok({ app: a, now, ...(a.createdByKey || a.changes.some((c) => c.proposedByKind === 'platform') ? { keyLabels: keyLabels(now) } : {}) }) : fail(404, 'not_found', 'Not found');
  }
  const emailM = /^\/apps\/([^/]+)\/email$/u.exec(rest);
  if (emailM) {
    const a = apps.find((x) => x.id === emailM[1]);
    if (!a) return fail(404, 'not_found', 'Not found');
    if (scenario === 'errors') return fail(503, 'near_unavailable', 'NEAR RPC is unavailable: try again');
    return ok(F.emailStatus(a, now, scenario === 'email-only' ? 'on' : state.emailState, state.emailSince));
  }
  if (rest === '/members') return ok(scenario === 'new-org' ? { members: [F.members(now).members[0]!], invites: [], grants: [] } : F.members(now));
  if (rest === '/audit') return ok({ ...F.audit(now), keyLabels: keyLabels(now) });
  // D930: what the backend did with its platform keys (`?app=` narrows it).
  if (rest === '/platform-activity') {
    const only = url.searchParams.get('app');
    const calls = apps.length ? F.platformCalls(now).filter((c) => !only || c.appId === only) : [];
    return ok({ calls, keyLabels: keyLabels(now), apps: apps.filter((a) => a.createdByKind === 'platform').map((a) => ({ id: a.id, name: a.name })), appNames: Object.fromEntries(apps.map((a) => [a.id, a.name])), platform: { enabled: true } });
  }
  // D918: the org's platform keys and one key's page.
  // Two live keys at most (the quota): the default shows a working and a waiting one (no Register form); `multi` a key
  // awaiting acceptance and a stopped one, with the form.
  if (rest === '/platform-keys') return ok({ keys: apps.length ? F.platformKeys(now).filter((k) => (scenario === 'multi' ? k.state === 'awaiting_acceptance' || k.state === 'revoked' : k.state !== 'awaiting_acceptance')) : [], platform: { enabled: true, frozen }, scopes: apps.filter((a) => a.environment === 'test').map((a) => a.scopeId), people: F.PLATFORM_PEOPLE, role, now });
  const keyM = /^\/platform-keys\/([^/]+)$/u.exec(rest);
  if (keyM) {
    const k = F.platformKeys(now).find((x) => x.id === keyM[1]);
    return k ? ok({ key: { ...k, ...(k.id === 'pkc_Ws4Bn8Rt5Wp1Qa' && role === 'owner' ? { registeredByYou: true } : {}) }, people: F.PLATFORM_PEOPLE, role, ...F.platformKeyAbilities(k.id, role, frozen), owners: 2, now }) : fail(404, 'not_found', 'No such platform key in this organisation');
  }
  // D931: the confirmation page: the request's web addresses and whether this member may confirm them now.
  const confM = /^\/confirmations\/([^/]+)$/u.exec(rest);
  if (confM) {
    const found = apps.length ? F.confirmationView(now, confM[1]!) : undefined;
    if (!found) return fail(404, 'not_found', 'No such web address waiting on this app');
    // `staff-proposer`: the owner is the staff member who added a four-eyes web address: nothing is theirs to confirm.
    const mine = scenario === 'staff-proposer' && found.proposedByKind === 'hana';
    const v = mine ? { ...found, sameAsProposer: true as const, changes: found.changes.map((c) => ({ ...c, confirmable: false })) } : found;
    // D934: marked as the API's getConfirmation marks them (its `frameOnly`), on top of the fixtures' view.
    const framed = framedIds(now);
    const shown = { ...v, changes: v.changes.map((c) => (framed.has(c.changeId) ? { ...c, frameOnly: true as const } : c)) };
    return ok({ confirmation: shown, ability: F.confirmAbility(v, { role, frozen, chainOwner: scenario !== 'not-chain-owner' && scenario !== 'near-chain-owner' }), role, now });
  }
  // `not-chain-owner`: an owner in the console whose Google account isn't an on-chain owner of the scope, another owner
  // here is (D652); `near-chain-owner`: no owner here is, only a NEAR account (D954).
  if (rest.startsWith('/scopes/')) return ok(F.scope(now, scenario === 'not-chain-owner' ? 'other-member' : scenario === 'near-chain-owner' ? 'near' : scenario === 'email-only' ? 'email-only' : 'mine'));
  if (rest === '/usage') {
    const by = url.searchParams.get('by') === 'month' ? 'month' : 'day';
    const ids = (url.searchParams.get('apps') ?? '').split(',').filter(Boolean);
    return ok({ rows: apps.length ? F.usage(now, by, ids) : [] });
  }
  if (rest === '/statements') return ok({ statements: apps.length ? F.statements(now) : [] });
  const st = /^\/statements\/(\d{4}-\d{2})$/u.exec(rest);
  if (st) {
    const s = F.statements(now).find((x) => x.month === st[1]);
    return s ? ok({ statement: { ...s, totals: {} }, view: F.statementView(s) }) : fail(404, 'not_found', `No ${st[1]} statement`);
  }
  if (rest === '/governance/pending-upgrades') return ok({ pendingUpgrades: F.pendingUpgrades(now) });
  const userM = /^\/users\/([^/?]+)$/u.exec(rest);
  if (userM) {
    const user = F.userDetail(now, decodeURIComponent(userM[1]!));
    return user ? ok({ user }) : fail(404, 'not_found', 'No such user');
  }
  if (rest === '/users') return ok({ users: F.users(now) });
  return fail(404, 'not_found', 'Not found');
}

/** The org's platform keys by id → label (D930: the screens name a key by its label). */
const keyLabels = (now: number): Record<string, string> => Object.fromEntries(F.platformKeys(now).map((k) => [k.id, k.label]));

function write(scenario: Scenario, orgId: string, rest: string, body: unknown, state: PreviewState, now: number): Answer {
  const b = (body ?? {}) as Record<string, unknown>;
  if (scenario === 'viewer') return fail(403, 'forbidden', 'Only an owner of the organisation can do this');
  // D925: one person across the org's apps (a read, though a POST; owners only).
  if (rest === '/users/link') {
    const link = F.userLink(now, String(b.query ?? '').trim());
    return link ? ok({ link }) : fail(404, 'not_found', 'Not found');
  }
  if (scenario === 'errors') {
    if (rest === '/actions') return fail(400, 'origin_refused', 'https://localhost.lumenpay.io: loopback names are refused for live apps');
    if (rest.endsWith('/policy/check')) return fail(400, 'policy_invalid', 'label: required; evm.chains[0].maxFeeWei: must be a decimal string', { problems: ['label: required', 'evm.chains[0].maxFeeWei: must be a decimal string'] });
    if (rest.endsWith('/keys')) return fail(409, 'key_limit', 'At most 5 unrevoked keys per app: revoke one first');
    if (rest.includes('/logo')) return fail(400, 'logo_type', 'logo_type');
    return fail(409, 'version_conflict', 'version_conflict');
  }
  if (rest === '/actions') {
    const kind = String(b.kind);
    const params = (b.params ?? {}) as Record<string, unknown>;
    const id = state.nextActionId();
    const a: ActionRecord = { id, kind, status: 'pending', decoded: decodedFor(kind, params, now), expiresAt: now + 5 * 60_000, returnTo: returnFor(orgId, kind, params, b.returnTo) };
    state.actions.set(id, a);
    return ok({ id, kind, decoded: a.decoded, expiresAt: a.expiresAt, returnTo: a.returnTo });
  }
  if (rest.endsWith('/policy/check')) {
    const v = checked(b.policy, 12 * 3_600_000);
    return v.ok ? ok({ policyId: v.policyId, label: v.label, policy: v.policy }) : fail(400, 'policy_invalid', v.problems.join('; '), { problems: v.problems });
  }
  // A rename gets the API's own refusal (the app-name rule, D686 and D967), word for word.
  if (rest.endsWith('/profile') && typeof b.name === 'string') {
    const named = normalisePartnerAppName(b.name);
    if (!named.ok) return fail(400, 'bad_request', named.problem);
  }
  if (/\/keys(\/[^/]+\/(rotate))?$/u.test(rest)) return ok({ id: 'key_new', prefix: 'pk_test_', key: 'pk_test_new', createdBy: 'usr_Ak3Pz8Qw2n', createdAt: now });
  if (rest.includes('/logo')) return ok({ logoUrl: undefined, version: 13 });
  if (rest.endsWith('/suspend')) return ok({ suspendedBy: 4 });
  if (rest.endsWith('/execute')) return ok({ status: 'ok', nearTx: '7sKq2Vb9Lm4Xc1Rt8Wz5Yn3Pd6Gh0Jf2Ns9Ua4Ee7Hk' });
  void orgId;
  return ok({ version: 1 });
}
