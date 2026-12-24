// A guarded change's life after its proposal (docs/batch-c-spec.md "Guarded changes" → Lifecycle, Waivers, Notice and
// cancel, Expedite): the admin Worker's blocking notice (pendingNotices → send → ackNotice, which starts the clock), the
// cancel by an owner, by Hana staff or by the emailed link, and Hana's expedite of a member proposal. Activation and
// the 7-day expiry are the hourly job's (guarded/cron.ts).
//
// Versions: a cancel bumps the origins or settings version (it changes the set of origin rows or the settings); the
// ack and the expedite never do, so an owner's step-up in flight survives them.
import { bytesEqual, fromB64url, hex, sha256 } from '@hana-id/console-core';
import type { Env } from '../env.ts';
import { LOCALHOST_WILDCARD, isDevEnv, isLoopbackOrigin } from '../origins.ts';
import { PLATFORM_MIN_DELAY_MS, PRODUCTION_NETWORK, ownerAddNetwork, ownerOriginAdds, platformMinDelayMs } from '../guarded/config.ts';
import { type Writer, actorId, commitOnChange, committed, refuseReplay, refuse, replayRow, runWrite, expectReplay } from './cas.ts';
import type { HotDb } from './db.ts';
import { requireChangeConfig } from './origins.ts';
import { type Q, q, raw } from './sql.ts';
import { CHANGE_COLUMNS, type ChangeRow, FRAME_ONLY_OF, changeView } from './views.ts';

interface ChangePlan extends ChangeRow {
  replay: string | null;
  change_id: string | null;
  org_id: string | null;
  scope_id: string | null;
  deleted_at: number | null;
  environment: 'test' | 'live' | null;
  token_hash_hex: string | null;
  /** D931: a staff proposal under four eyes: its recorded wait (migration 0034's `staff_origin_waits`), else null. */
  sw_min_delay_ms: number | null;
}

/** The plan read of a change write: the change, its app (in `orgId` when given) and scope, and the replay check. */
async function planChange(db: HotDb, i: { changeId: string; orgId: string | null; w: Writer }): Promise<ChangePlan> {
  const org = i.orgId === null ? raw('1') : q`a.org_id = ${i.orgId}`;
  const cols = CHANGE_COLUMNS.split(', ').map((c) => `g.${c}`).join(', ');
  // D929 (H1, H2): with the platform's reach, only its own waiting web addresses on apps in its reach are found.
  const reach = i.w.reach;
  const r = await db.first<ChangePlan>(
    q`SELECT ${replayRow(i.w.requestId)} AS replay, g.id AS change_id, ${raw(cols)}, a.org_id, a.scope_id, a.deleted_at, s.environment, hex(g.cancel_token_hash) AS token_hash_hex,
             (SELECT sw.min_delay_ms FROM staff_origin_waits sw WHERE sw.change_id = g.id) AS sw_min_delay_ms
        FROM (SELECT 1) LEFT JOIN guarded_changes g ON g.id = ${i.changeId}${reach ? q` AND ${reach.change}` : raw('')}
        LEFT JOIN apps a ON a.id = g.app_id AND ${org}${reach ? q` AND ${reach.app}` : raw('')} LEFT JOIN scopes s ON s.scope_id = a.scope_id`,
  );
  // A replay must be of a write on this change's app (known only now).
  if (i.w.expect) i.w.expect.appId = r?.app_id ?? null;
  refuseReplay(r?.replay, i.w);
  if (!r || r.change_id === null || r.org_id === null) return refuse('not_found', 'No such change');
  return r;
}

const notInForce = (c: Pick<ChangeRow, 'status' | 'active_from'>, now: number): boolean => c.status === 'pending' && (c.active_from === null || c.active_from > now);

// ---- cancel ----

/**
 * Cancels a pending change that isn't in force yet: its origin row goes, or the pending settings value it wrote is
 * cleared (only while it is still that change's and still in the future), the version bumps, `app_changes
 * change.cancelled`. A change in force is ended by removing it (removeOrigins, turnOff), not cancelled.
 */
function cancelBatch(w: Writer, c: ChangePlan, orgId: string | null, extra: Q, actor?: { kind: string; id: string }, cancelledBy?: string): Q[] {
  const by = cancelledBy ?? actorId(w.actor);
  const stmts: Q[] = [
    commitOnChange(
      w,
      { kind: 'change.cancelled', detail: { changeId: c.id, kind: c.kind, origin: c.origin, policyId: c.policy_id, by: actor?.kind ?? w.actor.kind } },
      c.id,
      orgId,
      q`g.status = 'pending' AND (g.active_from IS NULL OR g.active_from > ${w.now}) AND a.deleted_at IS NULL AND ${extra}`,
      actor,
    ),
    q`UPDATE guarded_changes SET status = 'cancelled', cancelled_by = ${by}, cancelled_at = ${w.now} WHERE id = ${c.id} AND status = 'pending' AND ${committed(w.requestId)}`,
  ];
  if (c.kind === 'origin_add') {
    stmts.push(
      q`DELETE FROM app_origins WHERE app_id = ${c.app_id} AND change_id = ${c.id} AND (active_from IS NULL OR active_from > ${w.now}) AND ${committed(w.requestId)}`,
      q`UPDATE apps SET origins_version = origins_version + 1 WHERE id = ${c.app_id} AND ${committed(w.requestId)}`,
    );
  } else if (c.kind === 'policy_set') {
    const mine = q`(auto_approve_pending = ${c.policy_json} AND auto_approve_effective_at > ${w.now})`;
    stmts.push(
      q`UPDATE apps SET settings_version = settings_version + 1,
               auto_approve_pending = CASE WHEN ${mine} THEN NULL ELSE auto_approve_pending END,
               auto_approve_effective_at = CASE WHEN ${mine} THEN NULL ELSE auto_approve_effective_at END
         WHERE id = ${c.app_id} AND ${committed(w.requestId)}`,
    );
  } else {
    const mine = q`(raw_sign_pending = 'approval' AND raw_sign_effective_at > ${w.now})`;
    stmts.push(
      q`UPDATE apps SET settings_version = settings_version + 1,
               raw_sign_pending = CASE WHEN ${mine} THEN NULL ELSE raw_sign_pending END,
               raw_sign_effective_at = CASE WHEN ${mine} THEN NULL ELSE raw_sign_effective_at END
         WHERE id = ${c.app_id} AND ${committed(w.requestId)}`,
    );
  }
  return stmts;
}

const cancelledRow = (c: ChangeRow, w: Writer, by: string): ChangeRow => ({ ...c, status: 'cancelled', cancelled_by: by, cancelled_at: w.now });

/** ConsoleRpc.cancelChange (an owner) and the AdminRpc org method (Hana staff): any pending change of the org's apps. */
export async function cancelChange(db: HotDb, w: Writer, i: { orgId: string; changeId: string }) {
  expectReplay(w, ['change.cancelled']);
  const c = await planChange(db, { changeId: i.changeId, orgId: i.orgId, w });
  if (c.deleted_at !== null) refuse('not_found', 'The app is deleted');
  if (!notInForce(c, w.now)) refuse('not_pending', c.status === 'pending' ? 'The change is already in force: remove it instead' : `The change is ${c.status}`);
  await runWrite(db, w, cancelBatch(w, c, i.orgId, raw('1')));
  return { change: changeView(cancelledRow(c, w, actorId(w.actor))) };
}

/**
 * ConsoleRpc.cancelChangeByLink: the emailed link's token T, checked against the stored sha256(T) (constant time), valid
 * until `active_from`, single use (a cancelled change is no longer pending). Recorded with the `link` actor.
 */
export async function cancelChangeByLink(db: HotDb, w: Writer, i: { changeId: string; token: string }) {
  expectReplay(w, ['change.cancelled'], undefined, { kind: 'link', id: i.changeId });
  const c = await planChange(db, { changeId: i.changeId, orgId: null, w });
  // A token that isn't canonical b64url of 32 bytes can't be any link's: refused like a wrong one, never `internal`.
  let raw: Uint8Array;
  try {
    raw = fromB64url(i.token);
  } catch {
    return refuse('forbidden', 'This cancel link is not valid for this change');
  }
  const presented = await sha256(raw);
  // An unannounced change has no link yet; a wrong token and no token look the same to the caller.
  if (c.token_hash_hex === null || !bytesEqual(presented, hexBytes(c.token_hash_hex))) refuse('forbidden', 'This cancel link is not valid for this change');
  if (c.deleted_at !== null) refuse('not_found', 'The app is deleted');
  if (!notInForce(c, w.now)) refuse('not_pending', c.status === 'pending' ? 'The change is already in force' : `The change is ${c.status}`);
  const link = { kind: 'link', id: c.id };
  await runWrite(db, w, cancelBatch(w, c, null, q`hex(g.cancel_token_hash) = ${hex(presented).toUpperCase()}`, link, 'link'));
  return { change: changeView(cancelledRow(c, w, 'link')) };
}

function hexBytes(h: string): Uint8Array {
  const out = new Uint8Array(h.length / 2);
  for (let k = 0; k < out.length; k++) out[k] = Number.parseInt(h.slice(2 * k, 2 * k + 2), 16);
  return out;
}

// ---- notices ----

export interface Notice {
  change: ReturnType<typeof changeView>;
  contacts: string[];
  /** What the notice describes besides the change (an additive field, D226). */
  app: { id: string; name: string; orgId: string; scopeId: string; environment: 'test' | 'live' };
  /** policy_set: the proposed policy (canonical JSON, parsed), for the notice's description of it. */
  policy?: unknown;
  /**
   * D930: a web address the platform proposed (an additive field). `requestId` groups one request's addresses into one
   * email (finding L14); `waitMs` is the wait the ack will give it from the announcement, the one `ackNotice` computes
   * (the greater of the env's delay, the platform minimum and the wait its proposal recorded), so the email states the
   * real time; `keyLabel` names the proposing key (its org's, null if it can't be read).
   */
  platform?: { keyId: string; keyLabel: string | null; requestId: string; waitMs: number };
  /**
   * D931: a staff proposal under four eyes (a platform-created app or a shared wallet): it waits `waitMs` from the
   * announcement unless a second person (an owner, or another staff member) confirms it; no waiver. Its email goes to
   * every owner too, with the Confirm link.
   */
  secondPerson?: { requestId: string; waitMs: number };
  /**
   * A web address an owner added with a fresh sign-in, on testnet: one email per request, to every owner too, with a
   * remove link (armed by `startOwnerNotice` before the first send). `instant`: it works once the notice is acked;
   * otherwise `waitMs` later.
   */
  ownerAdd?: { requestId: string; instant: boolean; waitMs: number };
}

/** A web address an owner added with a fresh Google sign-in (`g`): the only change that can be `instant`. */
export const OWNER_ADD = (g: string): Q => q`(${raw(g)}.kind = 'origin_add' AND ${raw(g)}.proposed_by_kind = 'member' AND ${raw(g)}.proposer_sub IS NOT NULL)`;

/** The rows `pendingNotices` reads: the change, its app and scope, the org's contacts, and a platform proposal's wait and key. */
type NoticeRow = ChangeRow & { app_name: string; org_id: string; scope_id: string; environment: 'test' | 'live'; contacts: string; pw_min_delay_ms: number | null; pk_label: string | null; sw_min_delay_ms: number | null; owner_add: number };

/**
 * AdminRpc.pendingNotices: every pending change not yet announced (oldest first, one request's changes together), with
 * its org's security contacts; a platform proposal also with its wait and its key (D930). `env` gives the wait the ack
 * applies; without it (a config that can't be read) a platform proposal says the platform minimum, the least it waits.
 * `exceptOrgs`: without these orgs' changes. `changeId`: only the unannounced web addresses of that change's own request on its app, if an owner added them.
 */
export async function pendingNotices(db: HotDb, limit: number, env?: Env, changeId?: string, exceptOrgs: readonly string[] = []): Promise<Notice[]> {
  const testnet = ownerAddNetwork(env?.NETWORK);
  if (changeId !== undefined && !testnet) return [];
  const only =
    changeId === undefined
      ? raw('1')
      : q`${OWNER_ADD('g')} AND EXISTS (SELECT 1 FROM guarded_changes one WHERE one.id = ${changeId} AND one.request_id = g.request_id AND one.app_id = g.app_id)`;
  const cols = CHANGE_COLUMNS.split(', ').map((c) => `g.${c}`).join(', ');
  const rows = await db.all<NoticeRow>(
    q`SELECT ${raw(cols)}, a.name AS app_name, a.org_id, a.scope_id, s.environment,
             (SELECT json_group_array(email) FROM (SELECT email FROM org_security_contacts WHERE org_id = a.org_id ORDER BY email)) AS contacts,
             (SELECT pw.min_delay_ms FROM platform_origin_waits pw WHERE pw.change_id = g.id) AS pw_min_delay_ms,
             (SELECT sw.min_delay_ms FROM staff_origin_waits sw WHERE sw.change_id = g.id) AS sw_min_delay_ms,
             CASE WHEN g.proposed_by_kind = 'platform' THEN (SELECT pk.label FROM platform_keys pk WHERE pk.id = g.proposed_by AND pk.org_id = a.org_id) END AS pk_label,
             ${OWNER_ADD('g')} AS owner_add, ${raw(FRAME_ONLY_OF('g'))}
        FROM guarded_changes g JOIN apps a ON a.id = g.app_id JOIN scopes s ON s.scope_id = a.scope_id
       WHERE g.status = 'pending' AND g.notified_at IS NULL AND a.deleted_at IS NULL AND ${only}
         AND a.org_id NOT IN (SELECT value FROM json_each(${JSON.stringify(exceptOrgs)}))
       ORDER BY g.proposed_at, g.request_id, g.id LIMIT ${limit}`,
  );
  let envWait = PLATFORM_MIN_DELAY_MS;
  let ownerWait: number | null = null;
  if (env) {
    try {
      ownerWait = requireChangeConfig(env).delayMs;
      envWait = Math.max(ownerWait, platformMinDelayMs(env));
    } catch {
      // The ack refuses without a config anyway; the notice then names the least a platform proposal waits.
    }
  }
  return rows.map((r) => {
    const n: Notice = {
      change: changeView(r),
      contacts: JSON.parse(r.contacts) as string[],
      app: { id: r.app_id, name: r.app_name, orgId: r.org_id, scopeId: r.scope_id, environment: r.environment },
    };
    if (r.policy_json !== null) n.policy = JSON.parse(r.policy_json) as unknown;
    if (r.proposed_by_kind === 'platform') {
      // As ackNotice: MAX(the env's delay, the platform minimum, the recorded wait, or the minimum when none is recorded).
      n.platform = { keyId: r.proposed_by, keyLabel: r.pk_label, requestId: r.request_id, waitMs: Math.max(envWait, r.pw_min_delay_ms ?? PLATFORM_MIN_DELAY_MS) };
    } else if (r.proposed_by_kind === 'hana' && r.sw_min_delay_ms !== null) {
      // D931: as ackNotice gives it: MAX(the env's delay, the platform minimum, the recorded wait).
      n.secondPerson = { requestId: r.request_id, waitMs: Math.max(envWait, r.sw_min_delay_ms) };
    } else if (testnet && r.owner_add === 1 && ownerWait !== null) {
      const instant = ownerOriginAdds(env!) === 'instant';
      n.ownerAdd = { requestId: r.request_id, instant, waitMs: instant ? 0 : ownerWait };
    }
    return n;
  });
}

/**
 * The `no_session` waiver (spec "Waivers"), decided inside the acking statements themselves so nothing can change in
 * between (C3 review M1), and fail closed. Only for a candidate: a member proposal with a verified step-up (C6 records
 * `proposer_sub`), or a Hana proposal marked at proposal time, which only createApp does for the initial origins of a
 * scope row it created. Granted only while the scope shows no sign that a user has a key in it: `first_session_at` is
 * NULL (the API writes it at every session-pool relay attempt, D209), no origin of the scope's apps is or was in force
 * other than those proposed in the same request (an origin removed while in force, by removeOrigins or by the removes a
 * changeOrigins sent with its adds, counts: its row is gone but its ledger row says so, D235), and no app of the scope
 * has a vault share, a session marker
 * (migration 0009, written by the API once a session-pool relay settled; it replaced the legacy `usage` rows in batch
 * C4, D220) or an identity count. The same rule as the CLI's `app:changes:announce` (scripts/lib/admin-sql.ts
 * `noSessionWaiver`, D206). Nothing here reads the usage ledger (Neon): the waiver depends on the hot DB only.
 */
export function noSessionWaiver(t: string, now: number): Q {
  const T = raw(t);
  const scope = raw(`(SELECT scope_id FROM apps WHERE id = ${t}.app_id)`);
  const scopeApps = raw(`(SELECT id FROM apps WHERE scope_id = (SELECT scope_id FROM apps WHERE id = ${t}.app_id))`);
  return q`(((${T}.waiver = 'no_session' AND ${T}.proposed_by_kind = 'hana') OR (${T}.proposed_by_kind = 'member' AND ${T}.proposer_sub IS NOT NULL))
    AND (SELECT first_session_at FROM scopes WHERE scope_id = ${scope}) IS NULL
    AND NOT EXISTS (SELECT 1 FROM guarded_changes o WHERE o.app_id IN ${scopeApps} AND o.kind = 'origin_add'
                     AND o.active_from IS NOT NULL AND o.active_from <= ${now} AND o.request_id != ${T}.request_id)
    AND NOT EXISTS (SELECT 1 FROM app_origins ao WHERE ao.app_id IN ${scopeApps} AND ao.active_from IS NOT NULL AND ao.active_from <= ${now}
                     AND (ao.change_id IS NULL OR ao.change_id NOT IN (SELECT gr.id FROM guarded_changes gr WHERE gr.request_id = ${T}.request_id)))
    AND NOT EXISTS (SELECT 1 FROM app_changes rc, json_each(rc.detail_json, CASE WHEN rc.kind = 'origin.removed' THEN '$.origins' ELSE '$.removed' END) rr
                     WHERE rc.app_id IN ${scopeApps} AND rc.kind IN ('origin.removed', 'origin.proposed') AND json_extract(rr.value, '$.wasInForce') = 1)
    AND NOT EXISTS (SELECT 1 FROM vault_shares WHERE app_id IN ${scopeApps})
    AND NOT EXISTS (SELECT 1 FROM session_markers WHERE app_id IN ${scopeApps})
    AND NOT EXISTS (SELECT 1 FROM identity_usage WHERE app_id IN ${scopeApps}))`;
}

/**
 * The `loopback` waiver: a loopback origin (or the localhost wildcard) proposed by a member on a test scope, in a dev
 * env on a non-production network. Its inputs never change (the origin, the scope's environment, the env), so it is
 * decided in code. Hana proposals never get it (spec "Staff proposals": no waiver except createApp's no_session).
 */
export function loopbackWaiver(env: Env, network: string, c: Pick<ChangeRow, 'kind' | 'origin' | 'proposed_by_kind'>, environment: 'test' | 'live'): boolean {
  return (
    c.proposed_by_kind === 'member' &&
    c.kind === 'origin_add' &&
    c.origin !== null &&
    (c.origin === LOCALHOST_WILDCARD || isLoopbackOrigin(c.origin)) &&
    environment === 'test' &&
    isDevEnv(env.ENV_NAME) &&
    network !== PRODUCTION_NETWORK
  );
}

/**
 * AdminRpc.ackNotice: the admin Worker's notice was accepted by the email provider for every recipient. In one CAS
 * batch: `notified_at`, `active_from` (now + appChangeDelayMs, or now under a waiver), the cancel link's token hash, and
 * the change's effect in the hot DB: the origin row's `active_from`, or the app's pending policy or raw signing with
 * `*_effective_at = active_from` (a matured pending value is first kept as the stored one, so an ack never takes a
 * value in force away). No version bump.
 *
 * Where the env's `OWNER_ORIGIN_ADDS` is `instant` (testnet only), a web address an owner added with a fresh sign-in is
 * in force at the ack, and the `change.announced` row says so (`waiver: 'owner_instant'`; the change's own `waiver`
 * column stays null, as its CHECK takes only the two waivers). Only when this very link was stored before the first
 * email (`startOwnerNotice`): an admin Worker that sends the old email, with no remove link, gets the old wait.
 */
export async function ackNotice(db: HotDb, env: Env, w: Writer, i: { changeId: string; cancelTokenHash: string }) {
  expectReplay(w, ['change.announced']);
  const config = requireChangeConfig(env);
  const c = await planChange(db, { changeId: i.changeId, orgId: null, w });
  if (c.deleted_at !== null) refuse('not_found', 'The app is deleted');
  if (c.status !== 'pending' || c.notified_at !== null) refuse('not_pending', c.status === 'pending' ? 'The change is already announced' : `The change is ${c.status}`);
  const hash = fromB64url(i.cancelTokenHash);
  const blob = hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength) as ArrayBuffer;
  const later = w.now + config.delayMs;
  const loopback = loopbackWaiver(env, config.network, c, c.environment ?? 'live');
  // D929 (A4.5, N3): a web address the platform proposed waits the greater of the env's delay, the platform minimum
  // (24 h in every env but a `local*` test env) and the wait its proposal recorded, never with a waiver; the ack writes
  // that time as its earliest (`platform_origin_waits.unconfirmed_active_from`, first), which the database then holds
  // (migration 0033's triggers): the change's `active_from` and its origin row's are that time, never sooner.
  const platform = c.proposed_by_kind === 'platform';
  // D931 (four eyes, D917): a staff proposal on a platform-created app or a shared wallet waits like a platform one
  // (its earliest time in `staff_origin_waits`, held by migration 0034), with no waiver, unless a second person confirms it.
  const second = !platform && c.proposed_by_kind === 'hana' && c.sw_min_delay_ms !== null;
  const platformWait = Math.max(config.delayMs, platformMinDelayMs(env));
  const waitTable = raw(second ? 'staff_origin_waits' : 'platform_origin_waits');
  const recordedWait = (t: string): Q => q`COALESCE((SELECT pw.min_delay_ms FROM ${waitTable} pw WHERE pw.change_id = ${raw(t)}.id), ${PLATFORM_MIN_DELAY_MS})`;
  const instant = ownerOriginAdds(env) === 'instant';
  const ownerInstant = (t: string): Q => (instant ? q`(${OWNER_ADD(t)} AND ${raw(t)}.cancel_token_hash = ${blob})` : raw('0'));
  const at = (t: string): Q =>
    platform || second
      ? q`(${w.now} + MAX(${platformWait}, ${recordedWait(t)}))`
      : loopback
        ? q`${w.now}`
        : q`CASE WHEN ${noSessionWaiver(t, w.now)} OR ${ownerInstant(t)} THEN ${w.now} ELSE ${later} END`;
  const waiver = (t: string): Q => (platform || second ? raw('NULL') : loopback ? q`'loopback'` : q`CASE WHEN ${noSessionWaiver(t, w.now)} THEN 'no_session' END`);
  const reason = (t: string): Q => q`COALESCE(${waiver(t)}, CASE WHEN ${platform || second ? raw('0') : ownerInstant(t)} THEN 'owner_instant' END)`;
  const activeFrom = q`(SELECT active_from FROM guarded_changes WHERE id = ${c.id})`;
  const stmts: Q[] = [
    commitOnChange(
      w,
      {
        kind: 'change.announced',
        detail: q`json_object('changeId', g.id, 'kind', g.kind, 'origin', g.origin, 'policyId', g.policy_id, 'activeFrom', ${at('g')}, 'waiver', ${reason('g')}, 'channel', 'email')`,
      },
      c.id,
      null,
      q`g.status = 'pending' AND g.notified_at IS NULL AND a.deleted_at IS NULL`,
    ),
  ];
  if (platform || second) {
    stmts.push(
      q`UPDATE ${waitTable} SET unconfirmed_active_from = ${w.now} + MAX(${platformWait}, min_delay_ms)
         WHERE change_id = ${c.id} AND unconfirmed_active_from IS NULL AND ${committed(w.requestId)}`,
    );
  }
  stmts.push(
    q`UPDATE guarded_changes SET notified_at = ${w.now}, active_from = ${platform || second ? q`(SELECT pw.unconfirmed_active_from FROM ${waitTable} pw WHERE pw.change_id = guarded_changes.id)` : at('guarded_changes')}, waiver = ${waiver('guarded_changes')}, cancel_token_hash = ${blob}
       WHERE id = ${c.id} AND status = 'pending' AND notified_at IS NULL AND ${committed(w.requestId)}`,
  );
  if (c.kind === 'origin_add') {
    stmts.push(q`UPDATE app_origins SET active_from = ${activeFrom} WHERE app_id = ${c.app_id} AND change_id = ${c.id} AND active_from IS NULL AND ${committed(w.requestId)}`);
  } else if (c.kind === 'policy_set') {
    stmts.push(
      q`UPDATE apps SET auto_approve_policy = CASE WHEN auto_approve_pending IS NOT NULL AND auto_approve_effective_at <= ${w.now} THEN auto_approve_pending ELSE auto_approve_policy END,
               auto_approve_pending = ${c.policy_json}, auto_approve_effective_at = ${activeFrom}
         WHERE id = ${c.app_id} AND ${committed(w.requestId)}`,
    );
  } else {
    stmts.push(
      q`UPDATE apps SET raw_sign = CASE WHEN raw_sign_pending = 'approval' AND raw_sign_effective_at <= ${w.now} THEN 'approval' ELSE raw_sign END,
               raw_sign_pending = 'approval', raw_sign_effective_at = ${activeFrom}
         WHERE id = ${c.app_id} AND ${committed(w.requestId)}`,
    );
  }
  stmts.push(q`SELECT ${raw(CHANGE_COLUMNS)} FROM guarded_changes WHERE id = ${c.id}`);
  const results = await runWrite(db, w, stmts);
  const row = results[results.length - 1]!.results[0] as ChangeRow;
  return { change: changeView(row) };
}

// ---- expedite ----

/**
 * AdminRpc.expediteChange: only an announced, pending, member-proposed change not yet in force. Sets `active_from = now`
 * (and the matching `*_effective_at`), records the staff id and the reason, `app_changes change.expedited` (the feed).
 * Staff proposals are never expedited.
 */
export async function expediteChange(db: HotDb, w: Writer, i: { changeId: string; reason: string }) {
  expectReplay(w, ['change.expedited']);
  const c = await planChange(db, { changeId: i.changeId, orgId: null, w });
  if (c.deleted_at !== null) refuse('not_found', 'The app is deleted');
  if (c.proposed_by_kind !== 'member') refuse('forbidden', 'Only a member-proposed change can be expedited');
  if (c.status !== 'pending' || c.notified_at === null) refuse('not_pending', 'Only an announced, pending change can be expedited');
  if (c.active_from !== null && c.active_from <= w.now) refuse('not_pending', 'The change is already in force');
  const reason = i.reason.trim();
  const stmts: Q[] = [
    commitOnChange(
      w,
      { kind: 'change.expedited', detail: { changeId: c.id, kind: c.kind, origin: c.origin, policyId: c.policy_id, reason, wasActiveFrom: c.active_from } },
      c.id,
      null,
      q`g.status = 'pending' AND g.notified_at IS NOT NULL AND g.proposed_by_kind = 'member' AND g.active_from > ${w.now} AND a.deleted_at IS NULL`,
    ),
    q`UPDATE guarded_changes SET active_from = ${w.now}, expedited_by = ${actorId(w.actor)}, expedite_reason = ${reason} WHERE id = ${c.id} AND ${committed(w.requestId)}`,
  ];
  if (c.kind === 'origin_add') {
    stmts.push(q`UPDATE app_origins SET active_from = ${w.now} WHERE app_id = ${c.app_id} AND change_id = ${c.id} AND ${committed(w.requestId)}`);
  } else if (c.kind === 'policy_set') {
    stmts.push(q`UPDATE apps SET auto_approve_effective_at = ${w.now} WHERE id = ${c.app_id} AND auto_approve_pending = ${c.policy_json} AND ${committed(w.requestId)}`);
  } else {
    stmts.push(q`UPDATE apps SET raw_sign_effective_at = ${w.now} WHERE id = ${c.app_id} AND raw_sign_pending = 'approval' AND ${committed(w.requestId)}`);
  }
  await runWrite(db, w, stmts);
  return { change: changeView({ ...c, active_from: w.now, expedited_by: actorId(w.actor) }) };
}

export { notInForce };
