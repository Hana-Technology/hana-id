// An organisation has at most MAX_OWNERS owners, those on their way included (sql.ts ownerRoom): held in the write that
// makes an invite or a grant, for staff and for owners alike, so that two at once can't both take the last place and
// accepting an invite, or a grant coming into force, never passes it. Nobody who is an owner already loses anything.
import { MAX_OWNERS, OWNER_LIMIT_TEXT } from '@hana-id/console-core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { applyGrants } from '../src/cron.ts';
import { issueInvite, acceptInvite } from '../src/invites.ts';
import { setMember } from '../src/members.ts';
import { hasOwnerRoom } from '../src/sql.ts';
import { getAs, member, postAs } from './c10.ts';
import { DAY, DELAY, auditRows, db, hana, linkPair, rid, roleOf, seedMember, seedOrg, seedUser, shiftClock, staffRpc, system, uid } from './helpers.ts';

afterEach(() => vi.restoreAllMocks());

const FULL = { ok: false, code: 'owner_limit', error: OWNER_LIMIT_TEXT };
const mail = () => `${uid()}@partner.example`;
const invite = (orgId: string, role: 'owner' | 'viewer' = 'owner', email = mail()) => staffRpc().issueInvite({ ...hana(), email, role, orgId });
const set = (orgId: string, userId: string, role: 'owner' | 'viewer' | null) => staffRpc().setMember({ ...hana(), orgId, userId, role });
const room = (orgId: string, now = Date.now()) => hasOwnerRoom(db, orgId, now);

async function orgWith(owners: number): Promise<string> {
  const org = await seedOrg();
  for (let k = 0; k < owners; k++) await seedMember(org, 'owner');
  return org;
}

it('the limit and its words', () => {
  expect(MAX_OWNERS).toBe(20);
  expect(OWNER_LIMIT_TEXT).toBe('An organisation can have up to 20 owners. Remove one first, or add this person as a viewer.');
});

describe('one owner too many', () => {
  let full: string;
  beforeAll(async () => {
    full = await orgWith(MAX_OWNERS);
  });

  it('is refused for staff however they add one, and writes nothing; a viewer is still welcome', async () => {
    const viewer = await seedMember(full, 'viewer');
    const outsider = await seedUser();
    const before = (await auditRows('org_id = ?', full)).length;
    expect(await invite(full)).toEqual(FULL);
    expect(await set(full, viewer.id, 'owner')).toEqual(FULL);
    expect(await set(full, outsider.id, 'owner')).toEqual(FULL);
    expect(await roleOf(full, outsider.id)).toBeUndefined();
    expect(await db.prepare('SELECT (SELECT COUNT(*) FROM invites WHERE org_id = ?1) + (SELECT COUNT(*) FROM owner_grants WHERE org_id = ?1) AS n').bind(full).first('n')).toBe(0);
    expect((await auditRows('org_id = ?', full)).length).toBe(before);
    expect(await invite(full, 'viewer')).toMatchObject({ ok: true });
    expect(await set(full, outsider.id, 'viewer')).toEqual({ ok: true });
  });

  it('is refused for an owner in the portal before any Google sign-in, with the message; a viewer isn’t', async () => {
    const org = await orgWith(MAX_OWNERS - 1);
    const m = await member('owner', { org });
    const v = await member('viewer', { org });
    const act = (kind: string, params: unknown) => postAs(m, `/api/orgs/${org}/actions`, { kind, params });
    const refused = { status: 409, body: { error: { code: 'owner_limit', message: OWNER_LIMIT_TEXT } } };
    expect(await act('member.invite', { email: mail(), role: 'owner' })).toMatchObject(refused);
    expect(await act('member.role', { userId: v.userId, role: 'owner' })).toMatchObject(refused);
    expect((await act('member.invite', { email: mail(), role: 'viewer' })).status).toBe(200);
    // Someone who is an owner already isn't one more.
    expect((await act('member.role', { userId: m.userId, role: 'owner' })).status).toBe(200);
    expect((await getAs(m, `/api/orgs/${org}/members`)).status).toBe(200);
  });

  it('is refused at the write itself, whatever was checked before it', async () => {
    const w = () => ({ actor: hana().actor, requestId: rid(), now: Date.now(), ipPrefix: null });
    const viewer = await seedMember(full, 'viewer');
    await expect(issueInvite(db, w(), { email: mail(), role: 'owner', orgId: full, createdByKind: 'hana', network: 'testnet' })).rejects.toMatchObject({ code: 'owner_limit' });
    await expect(setMember(db, w(), { orgId: full, userId: viewer.id, role: 'owner' })).rejects.toMatchObject({ code: 'owner_limit' });
  });

  it('of several at once, exactly one gets the last place', { retry: 0 }, async () => {
    const org = await orgWith(MAX_OWNERS - 1);
    const viewers = [await seedMember(org, 'viewer'), await seedMember(org, 'viewer')];
    const all = await Promise.all([invite(org), set(org, viewers[0]!.id, 'owner'), invite(org), set(org, viewers[1]!.id, 'owner')]);
    expect(all.filter((r) => r.ok)).toHaveLength(1);
    for (const r of all) if (!r.ok) expect(r).toEqual(FULL);
  });
});

describe('who counts', () => {
  it('an open owner invite, from the invite until its grant is in force, and never twice; the last place isn’t passed on the way', async () => {
    const org = await orgWith(MAX_OWNERS - 1);
    const p = { email: mail(), sub: `g-${uid()}` };
    const r = await invite(org, 'owner', p.email);
    if (!r.ok) throw new Error(r.code);
    const grantId = (await db.prepare('SELECT id FROM owner_grants WHERE invite_id = ?').bind(r.invite.id).first<string>('id'))!;
    expect(await room(org)).toBe(false);
    const link = await linkPair();
    expect(await staffRpc().ackMemberNotice({ ...system(), inviteId: r.invite.id, tokenHash: link.hashB64 })).toEqual({ ok: true });
    expect(await staffRpc().ackMemberNotice({ ...system(), grantId, tokenHash: (await linkPair()).hashB64 })).toEqual({ ok: true });
    const now = Date.now();
    const out = await acceptInvite(db, { tokenHash: link.hash, email: p.email, provider: 'google', sub: p.sub, hd: null, requestId: rid(), now, ipPrefix: null, country: null, network: 'testnet' }, () => DELAY);
    // The last place was kept for them.
    expect(out).toMatchObject({ ok: true, role: 'viewer' });
    expect(await room(org, now)).toBe(false);
    // In force by its time, then recorded.
    expect(await room(org, now + DELAY + 1)).toBe(false);
    await applyGrants(db, now + DELAY + 1);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM members WHERE org_id = ? AND role = 'owner'").bind(org).first('n')).toBe(MAX_OWNERS);
    expect(await room(org, now + DELAY + 1)).toBe(false);
  });

  it('a waiting promotion; cancelled, revoked, expired or removed, its place is free again', async () => {
    const org = await orgWith(MAX_OWNERS - 1);
    const viewer = await seedMember(org, 'viewer');
    expect(await set(org, viewer.id, 'owner')).toEqual({ ok: true });
    expect(await invite(org)).toEqual(FULL);
    expect(await set(org, viewer.id, 'viewer')).toEqual({ ok: true });
    const r = await invite(org);
    if (!r.ok) throw new Error(r.code);
    expect(await set(org, viewer.id, 'owner')).toEqual(FULL);
    expect(await staffRpc().revokeInvite({ ...hana(), inviteId: r.invite.id })).toEqual({ ok: true });
    expect(await invite(org)).toMatchObject({ ok: true });
    expect(await room(org)).toBe(false);
    // Expired: free at once, before the hourly job cancels its grant.
    shiftClock(7 * DAY + 1000);
    expect(await room(org, Date.now())).toBe(true);
    const owner = await db.prepare("SELECT user_id FROM members WHERE org_id = ? AND role = 'owner' LIMIT 1").bind(org).first<string>('user_id');
    expect(await set(org, viewer.id, 'owner')).toEqual({ ok: true });
    expect(await room(org, Date.now())).toBe(false);
    expect(await set(org, owner!, null)).toEqual({ ok: true });
    expect(await room(org, Date.now())).toBe(true);
  });

  it('a disabled owner: enabling them again works and never passes the limit', async () => {
    const org = await orgWith(MAX_OWNERS - 1);
    const off = await seedMember(org, 'owner', await seedUser({ disabled: true }));
    expect(await invite(org)).toEqual(FULL);
    expect(await staffRpc().disableUser({ ...hana(), userId: off.id, disabled: false })).toEqual({ ok: true });
    expect(await roleOf(org, off.id)).toBe('owner');
    expect(await room(org)).toBe(false);
  });

  it('only this organisation’s: another one is unaffected, and so is a new one’s first owner', async () => {
    const [crowded, other] = [await orgWith(MAX_OWNERS), await orgWith(1)];
    expect(await room(crowded)).toBe(false);
    expect(await invite(other)).toMatchObject({ ok: true });
    expect(await staffRpc().issueInvite({ ...hana(), email: mail(), role: 'owner', newOrgName: `New ${uid()}`, kind: 'internal' })).toMatchObject({ ok: true });
  });
});

it('an organisation already above the limit keeps every owner; it adds one again only below it', async () => {
  const org = await orgWith(MAX_OWNERS + 2);
  const owners = (await db.prepare('SELECT user_id FROM members WHERE org_id = ?').bind(org).all<{ user_id: string }>()).results.map((r) => r.user_id);
  for (const id of owners) expect(await roleOf(org, id)).toBe('owner');
  expect(await invite(org)).toEqual(FULL);
  // Making an owner an owner changes nothing, and isn't refused.
  expect(await set(org, owners[0]!, 'owner')).toEqual({ ok: true });
  for (const id of owners.slice(0, 2)) expect(await set(org, id, 'viewer')).toEqual({ ok: true });
  expect(await invite(org)).toEqual(FULL);
  expect(await set(org, owners[2]!, null)).toEqual({ ok: true });
  expect(await invite(org)).toMatchObject({ ok: true });
});
