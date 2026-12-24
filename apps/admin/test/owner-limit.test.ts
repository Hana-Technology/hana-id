// The most owners an organisation may have (MAX_OWNERS), the most security contacts (SECURITY_CONTACTS_MAX) and one
// run's calls (RUN_BUDGET) go together: with as many of both as allowed, every kind of notice goes out in one ordinary
// run, after the call the run makes before its notices and the page read of every earlier step. The biggest, an
// invite's and a platform key's, take exactly all of it: with one owner more they would never be sent, so changing one
// of the three numbers alone fails here. Against the real API and console.
import { MAX_OWNERS, SECURITY_CONTACTS_MAX, newId, parsePlatformPublicKey } from '@hana-id/console-core';
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Budget, RUN_BUDGET, forgetAccepted } from '../src/mail.ts';
import { runNotices } from '../src/notices.ts';
import { ADMIN, CSRF, FakeEmail, type HotApp, STAFF_EMAIL, adminRequest, envWith, hotVersion, seedConsoleMember, seedConsoleOrg, seedHotApp, seedLabelChange, staffJwt, stubNetwork, uid } from './helpers.ts';

/** What an ordinary run calls before its notices: the ledger's connection, or the check whether it is due. */
const BEFORE_NOTICES = 1;
/** With the ledger opened to catch up on Neon's free plan: that check, the connection and the wake-up's report. */
const MOST_BEFORE_NOTICES = 3;

const hot = () => env.HOT_DB;
const DAY = 86_400_000;

beforeEach(async () => {
  await stubNetwork();
  forgetAccepted();
});
afterEach(() => vi.restoreAllMocks());

interface Crowd {
  app: HotApp;
  owner: { id: string; sub: string; email: string };
}

async function crowd(owners = MAX_OWNERS): Promise<Crowd> {
  const org = await seedConsoleOrg();
  const app = await seedHotApp(org, { contacts: Array.from({ length: SECURITY_CONTACTS_MAX }, () => `sec-${uid()}@partner.example`) });
  const owner = await seedConsoleMember(org, 'owner');
  for (let k = 1; k < owners; k++) await seedConsoleMember(org, 'owner');
  return { app, owner };
}

async function invite({ app }: Crowd, role: 'owner' | 'viewer'): Promise<void> {
  expect((await adminRequest('/api/invites', { body: { email: `${uid()}@partner.example`, role, orgId: app.org } })).status).toBe(200);
}

async function platformKey({ app, owner }: Crowd): Promise<string> {
  const id = newId('platformKey');
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const p = await parsePlatformPublicKey(JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }));
  if (!p.ok) throw new Error(p.problem);
  await hot()
    .prepare(
      `INSERT INTO platform_keys (id, org_id, label, alg, public_key, thumbprint, scopes_json, status, proposed_by_kind, proposed_by, proposer_sub, proposer_email_key, proposed_at, four_eyes, min_delay_ms, request_id)
       VALUES (?1, ?2, 'Partner backend', 'ES256', ?3, ?4, ?5, 'pending', 'member', ?6, ?7, ?8, ?9, 0, 86400000, ?10)`,
    )
    .bind(id, app.org, p.key.raw, p.key.thumbprint, JSON.stringify([app.scope]), owner.id, owner.sub, owner.email, Date.now(), `r_${id}`)
    .run();
  return id;
}

/** One request's web addresses, added by an owner (testnet) or asked for by a platform key. */
async function addresses({ app, owner }: Crowd, by: 'member' | 'platform', n: number): Promise<string[]> {
  const request = `req_${uid()}`;
  const ids: string[] = [];
  const keyId = newId('platformKey');
  for (let k = 0; k < n; k++) {
    const id = newId('guardedChange');
    const origin = `https://w${k}-${uid().toLowerCase()}.partner.example`;
    if (by === 'platform') await hot().prepare('INSERT INTO platform_origin_waits (change_id, app_id, origin, key_id, min_delay_ms, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(id, app.id, origin, keyId, DAY, Date.now()).run();
    await hot()
      .prepare("INSERT INTO guarded_changes (id, app_id, kind, origin, status, proposed_by_kind, proposed_by, proposer_sub, proposed_at, request_id) VALUES (?1, ?2, 'origin_add', ?3, 'pending', ?4, ?5, ?6, ?7, ?8)")
      .bind(id, app.id, origin, by, by === 'member' ? owner.id : keyId, by === 'member' ? owner.sub : null, Date.now(), request)
      .run();
    await hot().prepare('INSERT INTO app_origins (app_id, origin, active_from, change_id) VALUES (?1, ?2, NULL, ?3)').bind(app.id, origin, id).run();
    ids.push(id);
  }
  return ids;
}

/** A web address one staff member added to a wallet partners share, announced, and a second one confirmed. */
async function confirmedByStaff({ app }: Crowd): Promise<void> {
  await hot().prepare('UPDATE scopes SET app_user_ids = 1 WHERE scope_id = ?1').bind(app.scope).run();
  const origin = `https://w-${uid().toLowerCase()}.partner.example`;
  expect((await adminRequest(`/api/apps/${app.id}/origins`, { body: { orgId: app.org, add: [origin], expectedVersion: (await hotVersion(app.id)).origins } })).status).toBe(200);
  const id = await hot().prepare('SELECT id FROM guarded_changes WHERE app_id = ?1').bind(app.id).first<string>('id');
  expect(await run(0)).toMatchObject({ acked: 1, waiting: 0 });
  const second = { email: 'second@hana.example', sub: '22222222-3333-4444-8555-666666666666' };
  const headers = new Headers({ ...CSRF, 'cf-access-jwt-assertion': await staffJwt(second), 'cf-connecting-ip': '198.51.100.9' });
  const body = JSON.stringify({ orgId: app.org, appId: app.id, changeIds: [id], reason: 'Checked with the owner on a call to their listed number' });
  const worker = (await import('../src/index.ts')).default as unknown as { fetch: (r: Request, e: typeof env, c: ExecutionContext) => Promise<Response> };
  const res = await worker.fetch(new Request(`${ADMIN}/api/platform/confirm-staff-origins`, { method: 'POST', headers, body }), envWith({ STAFF_EMAILS: JSON.stringify([STAFF_EMAIL, second.email]) }), createExecutionContext());
  expect(res.status).toBe(200);
}

/** A run's notices, once it has made `before` calls. */
async function run(before: number) {
  const budget = new Budget();
  budget.take(before);
  const email = new FakeEmail();
  const r = await runNotices(env, email, budget);
  const steps = Object.values(r);
  return { acked: steps.reduce((n, s) => n + (s?.acked ?? 0), 0), waiting: steps.reduce((n, s) => n + (s?.failed ?? 0) + (s?.skipped ?? 0), 0), people: new Set(email.sent.map((m) => m.to)).size, spent: budget.spent };
}

const EVERYONE = MAX_OWNERS + SECURITY_CONTACTS_MAX + 1;

describe(`with ${MAX_OWNERS} owners and ${SECURITY_CONTACTS_MAX} security contacts, one ordinary run sends`, () => {
  it('an invite, using the whole budget', async () => {
    const c = await crowd();
    await invite(c, 'viewer');
    expect(await run(BEFORE_NOTICES)).toEqual({ acked: 1, waiting: 0, people: EVERYONE + 1, spent: RUN_BUDGET });
  });

  it('a new platform key, using the whole budget', async () => {
    await platformKey(await crowd());
    expect(await run(BEFORE_NOTICES)).toEqual({ acked: 1, waiting: 0, people: EVERYONE, spent: RUN_BUDGET });
  });

  it('a waiting owner, even in the run that has the least left', async () => {
    // Their own place is kept from the start, so one owner fewer is in force.
    const c = await crowd(MAX_OWNERS - 1);
    const viewer = await seedConsoleMember(c.app.org, 'viewer');
    expect((await adminRequest(`/api/orgs/${c.app.org}/members/${viewer.id}`, { body: { role: 'owner' } })).status).toBe(200);
    expect(await run(MOST_BEFORE_NOTICES)).toMatchObject({ acked: 1, waiting: 0, people: EVERYONE - 1 });
  });

  it('a web address an owner added, even in the run that has the least left', async () => {
    await addresses(await crowd(), 'member', 1);
    expect(await run(MOST_BEFORE_NOTICES)).toMatchObject({ acked: 1, waiting: 0, people: EVERYONE });
  });

  it('a platform request’s web address, even in the run that has the least left', async () => {
    await addresses(await crowd(), 'platform', 1);
    expect(await run(MOST_BEFORE_NOTICES)).toMatchObject({ acked: 1, waiting: 0, people: EVERYONE });
  });

  it('a confirmation, even in the run that has the least left', async () => {
    const c = await crowd();
    await confirmedByStaff(c);
    expect(await run(MOST_BEFORE_NOTICES)).toMatchObject({ acked: 1, waiting: 0, people: EVERYONE });
  });

  it('new request labels (the contacts and the alias only), even in the run that has the least left', async () => {
    await seedLabelChange({ app: (await crowd()).app });
    expect(await run(MOST_BEFORE_NOTICES)).toMatchObject({ acked: 1, waiting: 0, people: SECURITY_CONTACTS_MAX + 1 });
  });
});

it('one owner more, and an invite or a platform key would never go out: the limit is as high as the budget allows', async () => {
  const c = await crowd(MAX_OWNERS + 1);
  await invite(c, 'viewer');
  expect(await run(BEFORE_NOTICES)).toMatchObject({ acked: 0, waiting: 1, people: 0 });
  await env.CONSOLE_TEST_DB.prepare('UPDATE invites SET revoked_at = 1 WHERE org_id = ?').bind(c.app.org).run();
  await platformKey(c);
  expect(await run(BEFORE_NOTICES)).toMatchObject({ acked: 0, waiting: 1, people: 0 });
});
