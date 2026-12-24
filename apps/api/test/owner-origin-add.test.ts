// A web address an owner adds in the partner portal (`OWNER_ORIGIN_ADDS`, testnet only):
// - `instant`: in force once its notice was accepted for every recipient (the ack), never before; the reason in the
//   ledger; only for an owner's add with a fresh sign-in, whose remove link was stored before the first email;
// - `wait`, a missing or an unknown value, and any network but testnet: the env's delay, as before; every other kind of
//   change and proposer the same on both settings;
// - startOwnerNotice: one sender at a time, the notice sent now once a request and within its limits, a limiter down;
// - the emailed remove link: before the ack, while waiting, once live, until 7 days after the notice, never past them,
//   and nothing on another network.
import { ORIGIN_REMOVAL_LINK_MS, OWNER_NOTICE_CLAIM_MS, OWNER_NOTICE_NOW_LIMITS, newId } from '@hana-id/console-core';
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HotDb } from '../src/changes/db.ts';
import { ackNotice } from '../src/changes/lifecycle.ts';
import { ownerAddWaitMs, ownerOriginAdds } from '../src/guarded/config.ts';
import { AdminRpc } from '../src/rpc/admin.ts';
import { ConsoleRpc } from '../src/rpc/console.ts';
import { seedKey } from './platform-helpers.ts';
import { DELAY, type OrgApp, hana, link, linkToken, member, memberProposal, orgApp, ownClock, rid, rows, system } from './rpc-helpers.ts';
import { autoApprovePolicy } from './vault-helpers.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type Env = typeof env;
let clock: ReturnType<typeof ownClock>;
beforeEach(() => {
  clock = ownClock({ freeze: true, monotone: true });
});
afterEach(() => vi.restoreAllMocks());

const INSTANT: Partial<Env> = { OWNER_ORIGIN_ADDS: 'instant' };
const MAINNET: Partial<Env> = { NETWORK: 'mainnet', APP_CHANGE_DELAY_MS: String(DAY) };
const adminOn = (e: Partial<Env> = {}) => new AdminRpc(createExecutionContext(), { ...env, ...e } as Env);
const consoleOn = (e: Partial<Env> = {}) => new ConsoleRpc(createExecutionContext(), { ...env, ...e } as Env);
const site = () => `https://${newId('guardedChange').slice(3, 13).toLowerCase()}.example`;
const change = async (id: string) => (await rows<{ status: string; notified_at: number | null; active_from: number | null; waiver: string | null }>('SELECT status, notified_at, active_from, waiver FROM guarded_changes WHERE id = ?1', id))[0]!;
const row = async (id: string) => (await rows<{ active_from: number | null }>('SELECT active_from FROM app_origins WHERE change_id = ?1', id))[0];
const announced = async (id: string) => JSON.parse((await rows<{ d: string }>("SELECT detail_json AS d FROM app_changes WHERE kind = 'change.announced' AND json_extract(detail_json, '$.changeId') = ?1", id))[0]!.d) as { waiver: string | null; activeFrom: number };

/** The database, with `f` done once just before the call's batch (another request between a call's reads and its write). */
function beforeBatch(f: () => Promise<unknown>): D1Database {
  let done = false;
  return {
    prepare: (sql: string) => env.DB.prepare(sql),
    batch: async (s: D1PreparedStatement[]) => {
      if (!done) await f();
      done = true;
      return env.DB.batch(s);
    },
  } as unknown as D1Database;
}

async function ownerAdd(app?: OrgApp, requestId?: string): Promise<{ app: OrgApp; id: string; origin: string }> {
  const a = app ?? (await orgApp());
  const origin = site();
  return { app: a, origin, id: await memberProposal(a, { kind: 'origin_add', origin, ...(requestId ? { requestId } : {}) }) };
}
/** The notice job's steps for one web address: the link stored, then (every email accepted) the ack. */
async function start(id: string, e: Partial<Env>, o: { now?: true } = {}) {
  const t = linkToken();
  const r = await adminOn(e).startOwnerNotice({ ...system(), removals: [{ changeId: id, removalTokenHash: await t.hash }], ...o });
  return { r, token: t.token, ack: async () => adminOn(e).ackNotice({ ...system(), changeId: id, cancelTokenHash: await t.hash }) };
}
async function announce(id: string, e: Partial<Env>): Promise<string> {
  const s = await start(id, e);
  expect(s.r).toEqual({ ok: true });
  expect((await s.ack()).ok).toBe(true);
  return s.token;
}

describe('the setting', () => {
  it('is instant only for exactly `instant` on testnet; a missing or unknown value, or another network, waits', () => {
    expect(ownerOriginAdds({ OWNER_ORIGIN_ADDS: 'instant', NETWORK: 'testnet' })).toBe('instant');
    for (const v of [undefined, '', 'wait', 'Instant', 'on', 'true', 'passkey']) expect(ownerOriginAdds({ ...(v === undefined ? {} : { OWNER_ORIGIN_ADDS: v }), NETWORK: 'testnet' })).toBe('wait');
    for (const n of [undefined, '', 'mainnet', 'Testnet', 'sandbox']) expect(ownerOriginAdds({ OWNER_ORIGIN_ADDS: 'instant', ...(n === undefined ? {} : { NETWORK: n }) })).toBe('wait');
  });
});

describe('the wait the portal names', () => {
  it('none for instant, else the env’s delay; instant never counts off testnet; null when the delay is not configured', () => {
    const e = { APP_CHANGE_DELAY_MS: '60000', NETWORK: 'testnet', REFUSED_ORIGINS: '[]' };
    expect(ownerAddWaitMs({ ...e, OWNER_ORIGIN_ADDS: 'instant' })).toBe(0);
    for (const v of ['wait', 'passkey']) expect(ownerAddWaitMs({ ...e, OWNER_ORIGIN_ADDS: v })).toBe(60_000);
    expect(ownerAddWaitMs(e)).toBe(60_000);
    expect(ownerAddWaitMs({ ...e, NETWORK: 'mainnet', APP_CHANGE_DELAY_MS: String(DAY), OWNER_ORIGIN_ADDS: 'instant' })).toBe(DAY);
    expect(ownerAddWaitMs({ ...e, APP_CHANGE_DELAY_MS: 'x', OWNER_ORIGIN_ADDS: 'instant' })).toBeNull();
  });

  it('is in the partner’s view of an app, not in staff’s', async () => {
    const app = await orgApp();
    const get = async (e: Partial<Env>) => {
      const r = await consoleOn(e).getApp({ ...member(), orgId: app.org, appId: app.id });
      return r.ok ? r.app.ownerAddWaitMs : 'refused';
    };
    expect(await get(INSTANT)).toBe(0);
    expect(await get({})).toBe(DELAY);
    const staff = await adminOn(INSTANT).getApp({ ...hana(), orgId: app.org, appId: app.id });
    expect(staff.ok && 'ownerAddWaitMs' in staff.app).toBe(false);
  });
});

describe('an owner’s web address', () => {
  it('instant: not in force before the ack, in force at the ack, with its reason in the ledger', async () => {
    const { id } = await ownerAdd();
    const s = await start(id, INSTANT);
    expect(await change(id)).toMatchObject({ status: 'pending', notified_at: null, active_from: null });
    expect(await row(id)).toEqual({ active_from: null });
    clock.advance(10 * DAY);
    // The emails were never all accepted: no ack, never live, whatever time passes.
    expect(await row(id)).toEqual({ active_from: null });
    await s.ack();
    expect(await change(id)).toEqual({ status: 'pending', notified_at: Date.now(), active_from: Date.now(), waiver: null });
    expect(await row(id)).toEqual({ active_from: Date.now() });
    expect(await announced(id)).toMatchObject({ waiver: 'owner_instant', activeFrom: Date.now() });
  });

  it.each([
    ['no setting', {}],
    ['wait', { OWNER_ORIGIN_ADDS: 'wait' }],
    ['an unknown value', { OWNER_ORIGIN_ADDS: 'passkey' }],
  ] as [string, Partial<Env>][])('%s: waits the env’s delay', async (_n, e) => {
    const { id } = await ownerAdd();
    await announce(id, e);
    expect(await row(id)).toEqual({ active_from: Date.now() + DELAY });
    expect((await announced(id)).waiver).toBeNull();
  });

  it('`exceptOrgs` leaves those orgs’ notices out of the page, and nobody else’s', async () => {
    const { id } = await ownerAdd();
    const all = await adminOn(INSTANT).pendingNotices({ ...system(), limit: 100 });
    const orgId = all.ok ? all.notices.find((n) => n.change.id === id)!.app.orgId : '';
    const ids = async (exceptOrgs: string[]) => {
      const r = await adminOn(INSTANT).pendingNotices({ ...system(), limit: 100, exceptOrgs });
      return r.ok ? r.notices.map((n) => n.change.id) : r.code;
    };
    expect(await ids([orgId])).not.toContain(id);
    expect(await ids([`org_${'1'.repeat(17)}`])).toContain(id);
    expect(await ids([])).toContain(id);
    expect(await ids(Array.from({ length: 51 }, () => orgId))).toBe('bad_request');
  });

  it('mainnet: a day’s wait on both settings, no owner-add notice, no start, no link', async () => {
    for (const e of [MAINNET, { ...MAINNET, ...INSTANT }]) {
      const { id } = await ownerAdd();
      const page = await adminOn(e).pendingNotices({ ...system(), limit: 100 });
      expect(page.ok && page.notices.find((n) => n.change.id === id)).toMatchObject({ change: { id } });
      expect(page.ok && page.notices.find((n) => n.change.id === id)!.ownerAdd).toBeUndefined();
      expect(await adminOn(e).pendingNotices({ ...system(), limit: 20, changeId: id })).toEqual({ ok: true, notices: [] });
      const s = await start(id, e);
      expect(s.r).toMatchObject({ ok: false, code: 'forbidden' });
      await s.ack();
      expect(await row(id)).toEqual({ active_from: Date.now() + DAY });
      expect((await announced(id)).waiver).toBeNull();
      expect(await consoleOn(e).removalPreview({ ...link(id), changeId: id, token: s.token })).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await consoleOn(e).removeOriginByLink({ ...link(id), changeId: id, token: s.token })).toMatchObject({ ok: false, code: 'forbidden' });
    }
  });

  it('an ack whose remove link was not stored first (an older admin Worker) keeps the wait', async () => {
    const a = await ownerAdd();
    await adminOn(INSTANT).ackNotice({ ...system(), changeId: a.id, cancelTokenHash: await linkToken().hash });
    expect(await row(a.id)).toEqual({ active_from: Date.now() + DELAY });
    const b = await ownerAdd();
    await start(b.id, INSTANT);
    await adminOn(INSTANT).ackNotice({ ...system(), changeId: b.id, cancelTokenHash: await linkToken().hash });
    expect(await row(b.id)).toEqual({ active_from: Date.now() + DELAY });
  });

  it('a waiver keeps its own reason', async () => {
    const app = await orgApp({ origins: [], firstSession: null });
    const { id } = await ownerAdd(app);
    await announce(id, INSTANT);
    expect(await change(id)).toMatchObject({ active_from: Date.now(), waiver: 'no_session' });
    expect((await announced(id)).waiver).toBe('no_session');
  });
});

describe('every other change waits as before, on both settings', () => {
  const ackAs = async (id: string, e: Partial<Env>) => {
    const hash = await linkToken().hash;
    // As if its link had been stored first: the kind and the proposer alone must keep it out.
    await env.DB.prepare('UPDATE guarded_changes SET cancel_token_hash = ?2 WHERE id = ?1')
      .bind(id, Uint8Array.from(atob(hash.replace(/-/gu, '+').replace(/_/gu, '/')), (c) => c.charCodeAt(0)))
      .run()
      .catch(() => undefined);
    await ackNotice(new HotDb(env.DB), { ...env, ...e } as Env, { actor: { kind: 'system', id: 'admin-cron' }, requestId: rid(), now: Date.now() }, { changeId: id, cancelTokenHash: hash });
    return (await change(id)).active_from! - Date.now();
  };
  for (const [name, e] of [['wait', {}], ['instant', INSTANT]] as [string, Partial<Env>][]) {
    it(`${name}: a member’s add without a sign-in, a policy, raw signing`, async () => {
      const a = await ownerAdd();
      await env.DB.prepare('UPDATE guarded_changes SET proposer_sub = NULL WHERE id = ?1').bind(a.id).run();
      expect((await start(a.id, e)).r).toMatchObject({ ok: false, code: 'not_pending' });
      expect(await ackAs(a.id, e)).toBe(DELAY);
      const policy = JSON.stringify(autoApprovePolicy('x'));
      const p = await memberProposal(await orgApp(), { kind: 'policy_set', policyJson: policy, policyId: 'p'.repeat(43) });
      expect((await start(p, e)).r).toMatchObject({ ok: false, code: 'not_pending' });
      expect(await ackAs(p, e)).toBe(DELAY);
      const r = await memberProposal(await orgApp(), { kind: 'raw_sign_on' });
      expect((await start(r, e)).r).toMatchObject({ ok: false, code: 'not_pending' });
      expect(await ackAs(r, e)).toBe(DELAY);
      const page = await adminOn(e).pendingNotices({ ...system(), limit: 100 });
      expect(page.ok && page.notices.filter((n) => [a.id, p, r].includes(n.change.id) && n.ownerAdd)).toEqual([]);
    });

    it(`${name}: staff, staff on a shared wallet, and the platform’s backend`, async () => {
      const app = await orgApp();
      const staff = await adminOn(e).addOrigins({ ...hana(), orgId: app.org, appId: app.id, add: [site()], expectedVersion: 0 });
      const staffId = staff.ok ? staff.changes[0]!.id : '';
      expect((await start(staffId, e)).r).toMatchObject({ ok: false, code: 'not_pending' });
      expect(await ackAs(staffId, e)).toBe(DELAY);
      const shared = await orgApp();
      await env.DB.prepare('UPDATE scopes SET app_user_ids = 1 WHERE scope_id = ?1').bind(shared.scope).run();
      const second = await adminOn(e).addOrigins({ ...hana(), orgId: shared.org, appId: shared.id, add: [site()], expectedVersion: 0 });
      const secondId = second.ok ? second.changes[0]!.id : '';
      expect((await start(secondId, e)).r).toMatchObject({ ok: false, code: 'not_pending' });
      expect(await ackAs(secondId, e)).toBe(DAY);
      const k = await seedKey({ org: shared, scopes: [shared.scope] });
      const plat = newId('guardedChange');
      const at = site();
      await env.DB.prepare('INSERT INTO platform_origin_waits (change_id, app_id, origin, key_id, min_delay_ms, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(plat, shared.id, at, k.id, DAY, Date.now()).run();
      await env.DB.prepare("INSERT INTO guarded_changes (id, app_id, kind, origin, status, proposed_by_kind, proposed_by, proposed_at, request_id) VALUES (?1, ?2, 'origin_add', ?3, 'pending', 'platform', ?4, ?5, ?6)")
        .bind(plat, shared.id, at, k.id, Date.now(), `pf_${plat}`)
        .run();
      await env.DB.prepare('INSERT INTO app_origins (app_id, origin, active_from, change_id) VALUES (?1, ?2, NULL, ?3)').bind(shared.id, at, plat).run();
      expect((await start(plat, e)).r).toMatchObject({ ok: false, code: 'not_pending' });
      const page = await adminOn(e).pendingNotices({ ...system(), limit: 100 });
      expect(page.ok && page.notices.find((n) => n.change.id === plat)).toMatchObject({ platform: { waitMs: DAY } });
      expect(page.ok && page.notices.find((n) => n.change.id === plat)!.ownerAdd).toBeUndefined();
      expect(await ackAs(plat, e)).toBeGreaterThanOrEqual(DAY);
    });
  }
});

describe('the notice page', () => {
  it('marks an owner’s add with its request and whether it waits', async () => {
    const { id } = await ownerAdd();
    const of = async (e: Partial<Env>) => {
      const p = await adminOn(e).pendingNotices({ ...system(), limit: 100 });
      return p.ok ? p.notices.find((n) => n.change.id === id)!.ownerAdd : null;
    };
    expect(await of(INSTANT)).toEqual({ requestId: `r_${id}`, instant: true, waitMs: 0 });
    expect(await of({})).toEqual({ requestId: `r_${id}`, instant: false, waitMs: DELAY });
  });

  it('for one change: its own request on its own app, unannounced, an owner’s, and nothing else', async () => {
    const app = await orgApp();
    const request = `r_${rid()}`;
    const a = await ownerAdd(app, request);
    const b = await ownerAdd(app, request);
    await ownerAdd(app);
    const only = async (changeId: string) => {
      const p = await adminOn(INSTANT).pendingNotices({ ...system(), limit: 20, changeId });
      return p.ok ? p.notices.map((n) => n.change.id).sort() : null;
    };
    expect(await only(a.id)).toEqual([a.id, b.id].sort());
    await announce(a.id, INSTANT);
    expect(await only(a.id)).toEqual([b.id]);
    expect(await only(newId('guardedChange'))).toEqual([]);
    const staff = await adminOn().addOrigins({ ...hana(), orgId: app.org, appId: app.id, add: [site()], expectedVersion: 0 });
    expect(await only(staff.ok ? staff.changes[0]!.id : '')).toEqual([]);
  });
});

describe('startOwnerNotice', () => {
  it('only the system; one request’s addresses of one app; none announced or cancelled', async () => {
    const a = await ownerAdd();
    const b = await ownerAdd();
    const hash = async () => linkToken().hash;
    expect(await adminOn(INSTANT).startOwnerNotice({ ...hana(), removals: [{ changeId: a.id, removalTokenHash: await hash() }] })).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await adminOn(INSTANT).startOwnerNotice({ ...system(), removals: [{ changeId: a.id, removalTokenHash: await hash() }, { changeId: b.id, removalTokenHash: await hash() }] })).toMatchObject({ ok: false, code: 'bad_request' });
    await announce(a.id, INSTANT);
    expect((await start(a.id, INSTANT)).r).toMatchObject({ ok: false, code: 'not_pending' });
  });

  it('the job and the notice sent now never both send: whoever starts first, until the claim ends', async () => {
    const a = await ownerAdd();
    expect((await start(a.id, INSTANT, { now: true })).r.ok).toBe(true);
    expect((await start(a.id, INSTANT)).r).toMatchObject({ ok: false, code: 'conflict' });
    clock.advance(OWNER_NOTICE_CLAIM_MS + 1);
    expect((await start(a.id, INSTANT)).r.ok).toBe(true);
    const b = await ownerAdd();
    expect((await start(b.id, INSTANT)).r.ok).toBe(true);
    expect((await start(b.id, INSTANT, { now: true })).r).toMatchObject({ ok: false, code: 'conflict' });
  });

  it('sent now once a request, however often it is asked for', async () => {
    const a = await ownerAdd();
    expect((await start(a.id, INSTANT, { now: true })).r.ok).toBe(true);
    clock.advance(OWNER_NOTICE_CLAIM_MS + 1);
    for (let k = 0; k < 3; k++) expect((await start(a.id, INSTANT, { now: true })).r).toMatchObject({ ok: false, code: 'conflict' });
    expect((await start(a.id, INSTANT)).r.ok).toBe(true);
  });

  it(`sent now at most ${OWNER_NOTICE_NOW_LIMITS.orgPerHour} times an hour for an org; the job still sends the rest`, async () => {
    const app = await orgApp();
    for (let k = 0; k < OWNER_NOTICE_NOW_LIMITS.orgPerHour; k++) expect((await start((await ownerAdd(app)).id, INSTANT, { now: true })).r.ok).toBe(true);
    const more = await ownerAdd(app);
    expect((await start(more.id, INSTANT, { now: true })).r).toMatchObject({ ok: false, code: 'rate_limited' });
    expect((await start((await ownerAdd()).id, INSTANT, { now: true })).r.ok).toBe(true);
    expect((await start(more.id, INSTANT)).r.ok).toBe(true);
  });

  it(`sent now at most ${OWNER_NOTICE_NOW_LIMITS.allPerHour} times an hour in all, whatever the org; the job still sends the rest`, async () => {
    // The object of the total, under a name of this test's own, so the other tests' hour isn't used up.
    const ns = env.RATE_LIMITER;
    const own = `test-${rid()}`;
    const e = { ...INSTANT, RATE_LIMITER: { idFromName: (n: string) => ns.idFromName(n.endsWith('owner-notices') ? own : n), get: ns.get.bind(ns) } as unknown as Env['RATE_LIMITER'] };
    const total = ns.get(ns.idFromName(own));
    for (let k = 0; k < OWNER_NOTICE_NOW_LIMITS.allPerHour - 1; k++) await total.hit([{ name: 'now:hour', windowMs: HOUR, max: OWNER_NOTICE_NOW_LIMITS.allPerHour }], Date.now());
    expect((await start((await ownerAdd()).id, e, { now: true })).r).toEqual({ ok: true });
    const more = await ownerAdd();
    expect((await start(more.id, e, { now: true })).r).toMatchObject({ ok: false, code: 'rate_limited' });
    expect((await start(more.id, e)).r).toEqual({ ok: true });
  });

  it('one cancelled between the check and the write: refused, so nothing is sent for the request', async () => {
    const app = await orgApp();
    const request = `r_${rid()}`;
    const [a, b] = [await ownerAdd(app, request), await ownerAdd(app, request)];
    const e = { ...INSTANT, DB: beforeBatch(() => env.DB.prepare("UPDATE guarded_changes SET status = 'cancelled', cancelled_at = ?2, cancelled_by = 'usr_member' WHERE id = ?1").bind(b.id, Date.now()).run()) };
    const removals = await Promise.all([a, b].map(async (x) => ({ changeId: x.id, removalTokenHash: await linkToken().hash })));
    expect(await adminOn(e).startOwnerNotice({ ...system(), removals })).toMatchObject({ ok: false, code: 'not_pending' });
  });

  it('a limiter that can’t answer: the job goes on, the notice sent now waits for it', async () => {
    const down = { ...INSTANT, RATE_LIMITER: { idFromName: () => { throw new Error('down'); } } as unknown as Env['RATE_LIMITER'] };
    const a = await ownerAdd();
    expect((await start(a.id, down, { now: true })).r).toMatchObject({ ok: false, code: 'rate_limited' });
    expect((await start(a.id, down)).r.ok).toBe(true);
  });
});

describe('the emailed remove link', () => {
  const preview = (id: string, token: string, e = INSTANT) => consoleOn(e).removalPreview({ ...link(id), changeId: id, token });
  const remove = (id: string, token: string, e = INSTANT) => consoleOn(e).removeOriginByLink({ ...link(id), changeId: id, token });

  it('once live: the preview changes nothing, the removal stops it at once, once', async () => {
    const { id, app, origin } = await ownerAdd();
    const token = await announce(id, INSTANT);
    clock.advance(DAY);
    const p = await preview(id, token);
    expect(p).toMatchObject({ ok: true, removal: { origin, added: true, confirmedByKind: 'member', confirmedBy: 'usr_member', removable: true } });
    expect(await row(id)).toBeDefined();
    expect(await remove(id, token)).toMatchObject({ ok: true, removed: { origin } });
    expect(await row(id)).toBeUndefined();
    expect((await change(id)).status).toBe('ended');
    const [l] = await rows<{ d: string; k: string }>("SELECT detail_json AS d, actor_kind AS k FROM app_changes WHERE app_id = ?1 AND kind = 'origin.removed'", app.id);
    expect(l!.k).toBe('link');
    expect(JSON.parse(l!.d)).toEqual({ origins: [{ origin, wasInForce: true }], changeId: id, byLink: 'owner_notice' });
    clock.advance(5000);
    expect(await remove(id, token)).toMatchObject({ ok: false, code: 'not_pending' });
  });

  it('before the ack, and while it waits (setting `wait`)', async () => {
    const a = await ownerAdd();
    const s = await start(a.id, INSTANT);
    expect(await remove(a.id, s.token)).toMatchObject({ ok: true });
    expect((await change(a.id)).status).toBe('cancelled');
    expect(await s.ack()).toMatchObject({ ok: false, code: 'not_pending' });
    expect(await row(a.id)).toBeUndefined();
    const b = await ownerAdd();
    const token = await announce(b.id, {});
    clock.advance(5000);
    expect(await remove(b.id, token, {})).toMatchObject({ ok: true });
    expect((await change(b.id)).status).toBe('cancelled');
  });

  it('a link replaced between the check and the write removes nothing', async () => {
    const { id } = await ownerAdd();
    const s = await start(id, INSTANT);
    const e = { ...INSTANT, DB: beforeBatch(() => env.DB.prepare("UPDATE guarded_changes SET cancel_token_hash = zeroblob(32) WHERE id = ?1").bind(id).run()) };
    expect((await remove(id, s.token, e)).ok).toBe(false);
    expect(await row(id)).toBeDefined();
    expect((await change(id)).status).toBe('pending');
  });

  it('works until 7 days after the notice, not after', async () => {
    const a = await ownerAdd();
    const token = await announce(a.id, INSTANT);
    clock.advance(ORIGIN_REMOVAL_LINK_MS - 1);
    expect(await preview(a.id, token)).toMatchObject({ ok: true });
    clock.advance(1);
    expect(await preview(a.id, token)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await remove(a.id, token)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await row(a.id)).toBeDefined();
  });

  it('a wrong token, or a change that isn’t an owner’s add, is refused the same way', async () => {
    const a = await ownerAdd();
    await announce(a.id, INSTANT);
    const wrong = await preview(a.id, linkToken().token);
    expect(wrong).toMatchObject({ ok: false, code: 'forbidden' });
    const p = await memberProposal(await orgApp(), { kind: 'raw_sign_on' });
    const t = linkToken();
    await adminOn(INSTANT).ackNotice({ ...system(), changeId: p, cancelTokenHash: await t.hash });
    clock.advance(5000);
    expect(await remove(p, t.token)).toEqual(await remove(a.id, linkToken().token));
  });
});
