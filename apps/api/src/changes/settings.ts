// Settings writes (docs/batch-c-spec.md "Other app settings, name and logo", "Policy and raw-signing input rules"),
// each a compare-and-swap on `settings_version` that bumps it:
// - updateSettings: persistence, session and idle TTLs (batch B's ranges), the Google web client (one of the scope's
//   on-chain Google clients, read uncached), the name, `identity_email` (D411: turning it on shares nothing until a
//   user agrees, off stops every email at once); immediate;
// - setLogo: the `logo_key` pointer only (the console uploads and re-encodes, batch C11); immediate;
// - turnOff: the policy removed or raw signing off, immediate, any pending value dropped and the guarded changes
//   ended or cancelled (a kill switch: no step-up, not counted by the breaker);
// - proposeChange: a policy set or raw-signing enable as a pending guarded change, nothing in `apps` until its notice
//   is acked (lifecycle.ts): a staff proposal (AdminRpc) or a member's with the API-verified step-up (ConsoleRpc,
//   changes/step-up.ts, the settings-change layout over the policyId and the stored settings_version).
import {
  LOGO_KEY_RE,
  SHARED_WALLET_NO_AUTO_APPROVE,
  SIGN_IN_EMAIL_NOT_READY,
  SIGN_IN_LAST_METHOD,
  SIGN_IN_METHODS,
  type SignInMethods,
  emailOffScopeProblem,
  emailOnlyScopeProblem,
  newId,
  nonceOf,
  normalisePartnerAppName,
  settingsChangeDigest,
  signInChangeProblem,
} from '@hana-id/console-core';
import type { Env } from '../env.ts';
import { IDLE_TTL_MIN_MS, SESSION_TTL_MIN_MS, sessionTtlMaxMs } from '../vault/settings.ts';
import { mainnetDemoEnv } from '../mainnet-demo-setting.ts';
import { type AppPlan, GOOGLE_MAYBE_USED, OTHER_SIGN_IN, expectVersion, planApp, sharedWallet, storedMainnetDemo } from './apps.ts';
import { type Writer, actorId, closeChanges, commitOnApp, committed, NOT_YET, refuse, runWrite, expectReplay } from './cas.ts';
import { scopeGoogleClients, scopeOnChain } from './chain.ts';
import type { HotDb } from './db.ts';
import { type ScopeView, getScope } from '../views.ts';
import { addGoogleOn, parseLoginMethods, tokenMethodsSetting, withTokenMethods } from '../login-methods.ts';
import { requireChangeConfig } from './origins.ts';
import { fitsTtl, pendingPolicy, policyInForce, rawSignInForce, storedPolicy, validatePolicy } from './policy.ts';
import { type Q, join, q, raw } from './sql.ts';
import { type StepUpToken, confirmStepUp, releaseStepUp, verifyStepUpToken } from './step-up.ts';
import { type ChangeRow, changeView } from './views.ts';

/**
 * An app name as stored: NFC, trimmed, 1..64 characters, one display-safe line, and not like a web address or the
 * service's names, "Hana", "Journear", "Passport Home" or "Passport" alone or as the wallet, nor a claim word beside
 * sentence punctuation (console-core normalisePartnerAppName, D686 as extended by D765 and D891). Applies to a new
 * app and to every rename; stored names are never rewritten.
 */
export function appName(input: string): string {
  const r = normalisePartnerAppName(input);
  return r.ok ? r.name : refuse('bad_request', r.problem);
}

export interface SettingsInput {
  orgId: string | null;
  appId: string;
  expectedVersion: number;
  persistence?: 'session' | 'none';
  sessionTtlMs?: number;
  idleTtlMs?: number;
  googleWebClientId?: string | null;
  name?: string;
  identityEmail?: 'off' | 'on_request' | 'at_login';
  loginMethods?: SignInMethods;
}

/** How long email's kill switch waits for the chain before it goes on without it. */
export const STOP_SCOPE_READ_MS = 3_000;

/** The scope read uncached, or null when it isn't registered, can't be read or takes longer than `ms`. */
async function scopeWithin(env: Env, scopeId: string, ms: number): Promise<ScopeView | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => (timer = setTimeout(() => done(null), ms)));
  try {
    return await Promise.race([getScope(env, scopeId, { fresh: true }).catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Refuses a change of the app's ways to sign in that the shared rules don't allow (console-core sign-in-methods.ts),
 * and answers what the commit must still find: the scope's other apps as read, and, when Google goes, nobody signed in
 * meanwhile. Email alone also needs a scope the contract takes no Google sign-in for (read uncached): from then on no
 * Google wallet can be opened there, so nobody can slip in between that read and the commit. Google alone needs a scope
 * that takes Google, or nobody could sign in. `stop` (the kill switch) goes on without that check when the chain doesn't
 * answer: a stop must work while NEAR is down.
 */
async function signInHolds(env: Env, plan: AppPlan, to: SignInMethods, o: { stop?: boolean } = {}): Promise<Q> {
  const a = plan.app;
  const s = plan.signIn!;
  const problem = signInChangeProblem({
    from: tokenMethodsSetting(a.login_methods),
    to,
    others: s.others,
    googleMaybeUsed: s.googleMaybeUsed,
    passkey: parseLoginMethods(a.login_methods).includes('passkey'),
    addGoogleOn: addGoogleOn(env),
  });
  if (problem) refuse('conflict', problem);
  if (to === 'email') {
    const scope = await scopeOnChain(env, a.scope_id);
    const onChain = scope ? emailOnlyScopeProblem(a.scope_id, scope) : SIGN_IN_EMAIL_NOT_READY;
    if (onChain) refuse('conflict', onChain);
  }
  if (to === 'google') {
    const scope = o.stop ? await scopeWithin(env, a.scope_id, STOP_SCOPE_READ_MS) : await scopeOnChain(env, a.scope_id);
    const onChain = scope && emailOffScopeProblem(a.scope_id, scope);
    if (onChain) refuse('conflict', onChain);
  }
  return q`${raw(OTHER_SIGN_IN)} = ${s.othersJson} AND (${to === 'email' ? raw(`NOT ${GOOGLE_MAYBE_USED}`) : raw('1')})`;
}

export async function updateSettings(db: HotDb, env: Env, w: Writer, i: SettingsInput): Promise<{ version: number }> {
  expectReplay(w, ['settings.changed', 'app.renamed']);
  const plan = await planApp(db, { appId: i.appId, orgId: i.orgId, w, with: { changes: true, signIn: i.loginMethods !== undefined } });
  const a = plan.app;
  expectVersion(a.settings_version, i.expectedVersion);
  let holds: Q = raw('1');
  const set: Q[] = [];
  const changed: Record<string, unknown> = {};
  if (i.persistence !== undefined && i.persistence !== a.persistence) {
    set.push(q`persistence = ${i.persistence}`);
    changed.persistence = i.persistence;
  }
  const sessionTtl = i.sessionTtlMs ?? a.session_ttl_ms;
  const idleTtl = i.idleTtlMs ?? a.idle_ttl_ms;
  // The env's longest session length (D1008: 23 h 50 min, or 7 days less 10 minutes with longer sessions on). Checked
  // when the length itself changes: an app holding a longer one from while the switch was on (served as the env's
  // maximum meanwhile, vault/settings.ts) can still change its other settings, and can only set a length in range.
  const ttlMax = sessionTtlMaxMs(env);
  if (sessionTtl !== a.session_ttl_ms && (sessionTtl < SESSION_TTL_MIN_MS || sessionTtl > ttlMax)) refuse('bad_request', `sessionTtlMs must be between ${SESSION_TTL_MIN_MS} and ${ttlMax}`);
  if (idleTtl < IDLE_TTL_MIN_MS || idleTtl > sessionTtl) refuse('bad_request', `idleTtlMs must be between ${IDLE_TTL_MIN_MS} and the session TTL (${sessionTtl})`);
  if (sessionTtl !== a.session_ttl_ms) {
    // Every stored or proposed policy must still fit the lowered TTL (maxConsentMs ≤ session_ttl_ms), or the API
    // would stop serving it: a policy must be replaced or removed first.
    const texts = [a.auto_approve_policy, a.auto_approve_pending, ...plan.openChanges.filter((c) => c.kind === 'policy_set').map((c) => c.policy_json)];
    for (const t of texts) if (t !== null && !(await fitsTtl(t, sessionTtl))) refuse('policy_invalid', 'A stored or proposed auto-approve policy has maxConsentMs over the new session TTL: replace or remove it first');
    set.push(q`session_ttl_ms = ${sessionTtl}`);
    changed.sessionTtlMs = sessionTtl;
  }
  if (idleTtl !== a.idle_ttl_ms) {
    set.push(q`idle_ttl_ms = ${idleTtl}`);
    changed.idleTtlMs = idleTtl;
  }
  if (i.googleWebClientId !== undefined && i.googleWebClientId !== a.google_web_client_id) {
    if (i.googleWebClientId !== null && !(await scopeGoogleClients(env, a.scope_id)).includes(i.googleWebClientId)) {
      refuse('bad_request', `${i.googleWebClientId} is not one of the scope's Google clients on chain`);
    }
    set.push(q`google_web_client_id = ${i.googleWebClientId}`);
    changed.googleWebClientId = i.googleWebClientId;
  }
  if (i.identityEmail !== undefined && i.identityEmail !== a.identity_email) {
    if (i.identityEmail !== 'off' && i.identityEmail !== 'on_request' && i.identityEmail !== 'at_login') refuse('bad_request', 'identityEmail must be off, on_request or at_login');
    set.push(q`identity_email = ${i.identityEmail}`);
    changed.identityEmail = i.identityEmail;
  }
  // The partner sets the column's Google and email part; a `passkey` in it stays (passkey-spec.md piece 6, P5-a), and
  // the ledger row names the part the partner set, as before.
  if (i.loginMethods !== undefined && i.loginMethods !== tokenMethodsSetting(a.login_methods)) {
    if (!SIGN_IN_METHODS.includes(i.loginMethods)) refuse('bad_request', `loginMethods must be one of: ${SIGN_IN_METHODS.join(' | ')}`);
    holds = await signInHolds(env, plan, i.loginMethods);
    set.push(q`login_methods = ${withTokenMethods(a.login_methods, i.loginMethods)}`);
    changed.loginMethods = i.loginMethods;
  }
  if (i.name !== undefined) {
    const name = appName(i.name);
    if (name !== a.name) {
      set.push(q`name = ${name}`);
      changed.name = name;
    }
  }
  if (!set.length) return { version: a.settings_version };
  const kind = Object.keys(changed).length === 1 && 'name' in changed ? 'app.renamed' : 'settings.changed';
  await runWrite(db, w, [
    commitOnApp(w, { kind, detail: changed }, i.appId, i.orgId, q`a.settings_version = ${i.expectedVersion} AND a.deleted_at IS NULL AND ${holds}`),
    q`UPDATE apps SET settings_version = settings_version + 1, ${join(set, ', ')} WHERE id = ${i.appId} AND ${committed(w.requestId)}`,
  ]);
  return { version: i.expectedVersion + 1 };
}

export async function setLogo(db: HotDb, w: Writer, i: { orgId: string | null; appId: string; logoKey: string | null; expectedVersion: number }): Promise<{ version: number }> {
  expectReplay(w, ['app.logo_set', 'app.logo_removed']);
  if (i.logoKey !== null && LOGO_KEY_RE.exec(i.logoKey)?.[1] !== i.appId) refuse('bad_request', "The logo key is not this app's");
  const plan = await planApp(db, { appId: i.appId, orgId: i.orgId, w });
  expectVersion(plan.app.settings_version, i.expectedVersion);
  if (plan.app.logo_key === i.logoKey) return { version: plan.app.settings_version };
  await runWrite(db, w, [
    commitOnApp(w, { kind: i.logoKey === null ? 'app.logo_removed' : 'app.logo_set', detail: { logoKey: i.logoKey, previous: plan.app.logo_key } }, i.appId, i.orgId, q`a.settings_version = ${i.expectedVersion} AND a.deleted_at IS NULL`),
    q`UPDATE apps SET settings_version = settings_version + 1, logo_key = ${i.logoKey} WHERE id = ${i.appId} AND ${committed(w.requestId)}`,
  ]);
  return { version: i.expectedVersion + 1 };
}

/** turnOff: the policy removed, or raw signing off; immediate. Nothing to turn off answers the current version unchanged. */
export async function turnOff(db: HotDb, env: Env, w: Writer, i: { orgId: string | null; appId: string; what: 'policy' | 'raw_sign' | 'email'; expectedVersion: number }): Promise<{ version: number }> {
  expectReplay(w, ['policy.removed', 'raw_sign.off', 'email.off']);
  const plan = await planApp(db, { appId: i.appId, orgId: i.orgId, w, with: { changes: true, signIn: i.what === 'email' } });
  const a = plan.app;
  expectVersion(a.settings_version, i.expectedVersion);
  if (i.what === 'email') {
    // Off for this app at once, whatever the scope's client (a kill switch, as the policy and raw signing): logins with
    // email stop as soon as the issuer and `/v1/app` read this. Removing the scope's on-chain client is a separate owner action.
    // Refused where nothing would be left (the app's own methods, or a scope that takes no Google on chain), or where
    // another app on the scope would keep email beside this one's Google.
    if (!a.login_methods.split(',').includes('email')) return { version: a.settings_version };
    if (tokenMethodsSetting(a.login_methods) === 'email') refuse('conflict', SIGN_IN_LAST_METHOD);
    const holds = await signInHolds(env, plan, 'google', { stop: true });
    await runWrite(db, w, [
      commitOnApp(w, { kind: 'email.off', detail: {} }, i.appId, i.orgId, q`a.settings_version = ${i.expectedVersion} AND a.deleted_at IS NULL AND ${holds}`),
      q`UPDATE apps SET settings_version = settings_version + 1, login_methods = ${withTokenMethods(a.login_methods, 'google')} WHERE id = ${i.appId} AND ${committed(w.requestId)}`,
    ]);
    return { version: i.expectedVersion + 1 };
  }
  const kind = i.what === 'policy' ? 'policy_set' : 'raw_sign_on';
  const open = plan.openChanges.filter((c) => c.kind === kind);
  const isOn = i.what === 'policy' ? a.auto_approve_policy !== null || a.auto_approve_pending !== null : a.raw_sign !== 'off' || a.raw_sign_pending !== null;
  if (!isOn && !open.length) return { version: a.settings_version };
  const cancelled = open.filter((c) => c.status === 'pending' && (c.active_from === null || c.active_from > w.now)).map((c) => c.id);
  const clear =
    i.what === 'policy'
      ? q`auto_approve_policy = NULL, auto_approve_pending = NULL, auto_approve_effective_at = NULL`
      : q`raw_sign = 'off', raw_sign_pending = NULL, raw_sign_effective_at = NULL`;
  await runWrite(db, w, [
    commitOnApp(w, { kind: i.what === 'policy' ? 'policy.removed' : 'raw_sign.off', detail: { cancelled } }, i.appId, i.orgId, q`a.settings_version = ${i.expectedVersion} AND a.deleted_at IS NULL`),
    q`UPDATE apps SET settings_version = settings_version + 1, ${clear} WHERE id = ${i.appId} AND ${committed(w.requestId)}`,
    closeChanges(q`app_id = ${i.appId} AND kind = ${kind}`, w),
  ]);
  return { version: i.expectedVersion + 1 };
}

/**
 * AdminRpc.setMainnetDemo (D428): Hana staff switch the mainnet demo exception to D39 on or off, at once (a test app
 * in a dev env on testnet only; migration 0013's triggers refuse it for a live scope whatever writes it). ConsoleRpc
 * has no such method: a partner can't set it. Answers the current version unchanged when it is already so.
 */
export async function setMainnetDemo(db: HotDb, env: Env, w: Writer, i: { orgId: string | null; appId: string; on: boolean; expectedVersion: number }): Promise<{ version: number }> {
  expectReplay(w, ['mainnet_demo.on', 'mainnet_demo.off']);
  if (!mainnetDemoEnv(env)) refuse('env_mismatch', 'The mainnet demo exists only in a dev env on testnet');
  const plan = await planApp(db, { appId: i.appId, orgId: i.orgId, w });
  const a = plan.app;
  expectVersion(a.settings_version, i.expectedVersion);
  if (a.environment !== 'test') refuse('env_mismatch', 'The mainnet demo is for test apps (pk_test_) only');
  if ((await storedMainnetDemo(db, i.appId)) === i.on) return { version: a.settings_version };
  await runWrite(db, w, [
    commitOnApp(w, { kind: i.on ? 'mainnet_demo.on' : 'mainnet_demo.off', detail: { mainnetDemo: i.on } }, i.appId, i.orgId, q`a.settings_version = ${i.expectedVersion} AND a.deleted_at IS NULL`),
    q`UPDATE apps SET settings_version = settings_version + 1, mainnet_demo = ${i.on ? 1 : 0} WHERE id = ${i.appId} AND ${committed(w.requestId)}`,
  ]);
  return { version: i.expectedVersion + 1 };
}

/**
 * D915: app `a` of a commit row is not on a shared scope and wasn't created by the platform, as D1 holds it in the
 * write's own transaction, so a scope marked shared between the plan read and the commit still refuses the policy
 * (`version_conflict`: read the app again, which then answers the words).
 */
const NOT_SHARED_WALLET = raw(`(a.created_by_kind = 'hana' AND COALESCE((SELECT s.app_user_ids FROM scopes s WHERE s.scope_id = a.scope_id), 1) = 0)`);

/** ConsoleRpc.proposeChange: a member's policy set or raw-signing enable, bound to the member's step-up token. */
export async function proposeSettingByMember(
  db: HotDb,
  env: Env,
  w: Writer,
  i: { orgId: string; appId: string; kind: 'policy_set' | 'raw_sign_on'; policy?: unknown; expectedVersion: number; stepUpJwt: string },
): Promise<{ version: number; change: ReturnType<typeof changeView> }> {
  const token = await verifyStepUpToken(env, i.stepUpJwt, w.actor, w.now);
  return proposeSetting(db, env, w, i, token);
}

/**
 * A proposal of a policy set or a raw-signing enable: Hana staff's (AdminRpc.proposeChange, `token` null) or a member's
 * with a verified step-up token. Refused for raw signing on a test app (D39), for a policy on an app on a shared scope
 * or created by the platform (D915: `policy_invalid`, "Auto-approve is off for apps that share a wallet"), for a value
 * already in force, and while another change of the same kind is pending (cancel it first); a staff proposal also
 * within `appChangeDelayMs` of a scope assignment. Staff proposals never get a waiver and are never expedited.
 */
export async function proposeSetting(
  db: HotDb,
  env: Env,
  w: Writer,
  i: { orgId: string; appId: string; kind: 'policy_set' | 'raw_sign_on'; policy?: unknown; expectedVersion: number },
  token: StepUpToken | null = null,
): Promise<{ version: number; change: ReturnType<typeof changeView> }> {
  expectReplay(w, ['policy.proposed', 'raw_sign.proposed']);
  const config = requireChangeConfig(env);
  const plan = await planApp(db, { appId: i.appId, orgId: i.orgId, w, with: { changes: true } });
  const a = plan.app;
  expectVersion(a.settings_version, i.expectedVersion);
  if (!token && a.assigned_at > w.now - config.delayMs) refuse('conflict', 'The scope was assigned to this org less than appChangeDelayMs ago: staff proposals wait for it');
  let policy: { json: string; id: string } | null = null;
  if (i.kind === 'raw_sign_on') {
    if (i.policy !== undefined) refuse('bad_request', 'raw_sign_on takes no policy');
    if (a.environment === 'test') refuse('env_mismatch', 'Test apps never sign raw (D39)');
  } else {
    if (i.policy === undefined) refuse('bad_request', 'policy_set needs a policy');
    // D915 (H3): never for an app on a shared scope or created by the platform; held again in the commit predicate.
    if (sharedWallet(a)) refuse('policy_invalid', SHARED_WALLET_NO_AUTO_APPROVE);
    const r = await validatePolicy(i.policy, a.session_ttl_ms);
    if (!r.ok) return refuse('policy_invalid', r.problems.slice(0, 10).join('; '));
    policy = r.policy;
  }
  // The input is valid: now the app's state (one pending change per kind, nothing already in force).
  const pending = plan.openChanges.filter((c) => c.kind === i.kind && c.status === 'pending' && (c.active_from === null || c.active_from > w.now));
  if (pending.length) refuse('conflict', `Another ${i.kind} change is pending (${pending.map((c) => c.id).join(', ')}): cancel it first`);
  if (i.kind === 'raw_sign_on' && rawSignInForce(a, w.now) === 'approval') refuse('conflict', 'Raw signing is already on');
  if (policy) {
    const inForce = policyInForce(a, w.now);
    if (inForce !== null && (await storedPolicy(inForce, a.session_ttl_ms))?.id === policy.id) refuse('conflict', 'This policy is already in force');
    const stillPending = pendingPolicy(a, w.now);
    if (stillPending !== null && (await storedPolicy(stillPending, a.session_ttl_ms))?.id === policy.id) refuse('conflict', 'This policy is already pending');
  }
  if (token) {
    // Steps 4–6 of the API verification, after the version check and every input and state check.
    const expectedNonce = nonceOf(
      await settingsChangeDigest({ signer: env.SIGNER_ACCOUNT, appId: i.appId, kind: i.kind, ...(policy ? { policyId: policy.id } : {}), settingsVersion: a.settings_version }),
    );
    await confirmStepUp(env, token, { expectedNonce, scopeId: a.scope_id });
    w.sub = token.sub;
  }
  const by = token ? { kind: 'member' as const, sub: token.sub } : { kind: 'hana' as const, sub: null };
  const changeId = newId('guardedChange');
  try {
    await runWrite(db, w, [
      commitOnApp(
        w,
        { kind: i.kind === 'policy_set' ? 'policy.proposed' : 'raw_sign.proposed', detail: policy ? { changeId, policyId: policy.id } : { changeId } },
        i.appId,
        i.orgId,
        q`a.settings_version = ${i.expectedVersion} AND a.deleted_at IS NULL
          AND (${token ? raw('1') : q`(SELECT assigned_at FROM scopes WHERE scope_id = a.scope_id) <= ${w.now - config.delayMs}`})
          AND NOT EXISTS (SELECT 1 FROM guarded_changes g WHERE g.app_id = a.id AND g.kind = ${i.kind} AND ${NOT_YET(w.now, 'g')})
          AND (${i.kind === 'policy_set' ? NOT_SHARED_WALLET : raw('1')})`,
      ),
      q`UPDATE apps SET settings_version = settings_version + 1 WHERE id = ${i.appId} AND ${committed(w.requestId)}`,
      q`INSERT INTO guarded_changes (id, app_id, kind, policy_json, policy_id, status, proposed_by_kind, proposed_by, proposer_sub, proposed_at, request_id)
        SELECT ${changeId}, ${i.appId}, ${i.kind}, ${policy?.json ?? null}, ${policy?.id ?? null}, 'pending', ${by.kind}, ${actorId(w.actor)}, ${by.sub}, ${w.now}, ${w.requestId} WHERE ${committed(w.requestId)}`,
    ]);
  } catch (err) {
    // Nothing was written (the batch is all or nothing): the token may be used again.
    if (token && !w.wrote) await releaseStepUp(env, token);
    throw err;
  }
  const row: ChangeRow = {
    id: changeId,
    app_id: i.appId,
    kind: i.kind,
    origin: null,
    policy_json: policy?.json ?? null,
    policy_id: policy?.id ?? null,
    status: 'pending',
    proposed_by_kind: by.kind,
    proposed_by: actorId(w.actor),
    proposer_sub: by.sub,
    proposed_at: w.now,
    request_country: null,
    waiver: null,
    notified_at: null,
    active_from: null,
    expedited_by: null,
    cancelled_by: null,
    cancelled_at: null,
    request_id: w.requestId,
  };
  return { version: i.expectedVersion + 1, change: changeView(row) };
}
