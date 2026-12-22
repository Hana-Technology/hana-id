// The security feed (docs/batch-c-spec.md "Tests: Admin and email"): the first run only sets the cursors at each
// source's current position (D344); after it each `app_changes`, `audit_log` and `security_events` row is emailed once; a cursor advances only after its rows' sends were accepted and survives a
// restart (it lives in ops.state); the feed works with the console Worker down. Against the real API and console.
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { everyFiveMinutes } from '../src/cron.ts';
import { FEED_CURSORS, FEED_INIT_PAGE, FEED_INIT_PAGES, feedAudit, feedChanges, feedSecurityEvents, initKey, runFeed } from '../src/feed.ts';
import { Budget, RUN_BUDGET } from '../src/mail.ts';
import { staffCtx } from '../src/rpc.ts';
import { ALIAS, CONSOLE, FakeEmail, adminRequest, downBinding, envWith, hotVersion, linkIn, memoryOps, newOpsData, overrideBinding, seedConsoleOrg, seedHotApp, stubNetwork, uid, useFakeEmail, useMemoryOps } from './helpers.ts';

beforeEach(async () => {
  await stubNetwork();
});
afterEach(() => vi.restoreAllMocks());

const big = () => new Budget(1000);

/** Walks the whole feed until nothing more is sent (a test's rows sit behind the earlier tests' rows). */
async function drain(e: typeof env, data = newOpsData(), fake = new FakeEmail()): Promise<{ data: typeof data; fake: FakeEmail }> {
  for (let i = 0; i < 50; i++) {
    const before = fake.attempts.length;
    await runFeed(e, memoryOps(data), fake, big());
    if (fake.attempts.length === before) break;
  }
  return { data, fake };
}

describe('the login-methods notice (D444 as amended)', () => {
  const staff = () => staffCtx({ actor: { kind: 'hana', id: 'access-sub-1', email: 'staff@hana.example' }, requestId: `req_staff_${uid().toLowerCase()}aaaa`, clientIp: '198.51.100.9' });
  // A staff method the admin's own code doesn't type (only its routes reach it through the generic proxy).
  const api = env.API as unknown as { updateSettings(c: unknown): Promise<{ ok: boolean }> };
  const setLogin = async (app: { id: string; org: string }, loginMethods: 'google' | 'google,email', more: Record<string, unknown> = {}) => {
    const r = await api.updateSettings({ ...staff(), orgId: app.org, appId: app.id, expectedVersion: (await hotVersion(app.id)).settings, loginMethods, ...more });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
  };

  it('turned on: its own mail to the alias and the contacts says what, which app and how to undo; no digest line as well', async () => {
    const { data } = await drain(env);
    const app = await seedHotApp();
    await setLogin(app, 'google,email');
    const { fake } = await drain(env, data);
    const mine = fake.about(app.id);
    expect(mine.map((m) => m.to).sort()).toEqual([ALIAS, app.contact].sort());
    for (const m of mine) {
      expect(m.subject).toContain(`Email login turned on for Test ${app.id}`);
      expect(m.text).toContain(`Email login was turned on for Test ${app.id} (${app.id})`);
      expect(m.text).toContain('google,email');
      expect(m.text).toContain('already in force');
      expect(m.text).toContain('turn it off now');
      expect(linkIn(m.text, `/orgs/${app.org}/apps/${app.id}/email`)).toBeTruthy();
      const hrefs = [...m.html.matchAll(/href="([^"]*)"/gu)].map((x) => x[1]!);
      expect(hrefs).toEqual([`${CONSOLE}/orgs/${app.org}/apps/${app.id}/email`]);
    }
    expect(fake.to(app.contact)).toHaveLength(1);
    expect(fake.to(app.contact)[0]!.subject).not.toContain('app change');
  });

  it('turned off says so; a change with another field also keeps its digest line', async () => {
    const { data } = await drain(env);
    const app = await seedHotApp();
    await setLogin(app, 'google,email', { persistence: 'none' });
    await setLogin(app, 'google');
    const { fake } = await drain(env, data);
    const mine = fake.to(app.contact);
    expect(mine.map((m) => m.subject).filter((s) => s.includes('Email login turned'))).toEqual([expect.stringContaining('turned on'), expect.stringContaining('turned off')]);
    expect(mine.filter((m) => m.subject.includes('app change'))).toHaveLength(1);
    expect(mine.find((m) => m.subject.includes('app change'))!.text).toContain('persistence');
  });

  it('a change by the staff CLI, with its reason, is one mail, not a digest line as well', async () => {
    const { data } = await drain(env);
    const app = await seedHotApp();
    await env.HOT_DB.prepare("INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id) VALUES (?1, ?2, ?3, ?4, 'settings.changed', ?5, 'hana', 'cli:tester', ?6)")
      .bind(Date.now(), app.org, app.id, app.scope, JSON.stringify({ loginMethods: 'google,email', reason: 'asked by the partner' }), `cli_${uid()}`)
      .run();
    const { fake } = await drain(env, data);
    expect(fake.to(app.contact).map((m) => m.subject)).toEqual([expect.stringContaining('Email login turned on')]);
  });

  it('turned on for an app that shares its wallet: suspend it or ask us', async () => {
    const { data } = await drain(env);
    const app = await seedHotApp();
    await env.HOT_DB.prepare("INSERT INTO apps (id, name, scope_id, org_id, publishable_key, status, plan) VALUES (?1, 'Beside', ?2, ?3, ?4, 'active', 'free')").bind(`${app.id}b`, app.scope, app.org, `pk_test_${'B'.repeat(8)}${uid().replace(/[^1-9A-HJ-NP-Za-km-z]/gu, 'x')}`).run();
    // As two apps that already differed: one may join the other.
    await env.HOT_DB.prepare("UPDATE apps SET login_methods = 'google,email' WHERE id = ?1").bind(`${app.id}b`).run();
    await setLogin(app, 'google,email');
    const { fake } = await drain(env, data);
    expect(fake.to(app.contact)[0]!.text.replace(/\s+/gu, ' ')).toContain('Several of your apps share this wallet: to stop email sign-in, suspend the app or ask Journear.');
  });

  it('a failed send holds the cursor and the retry reaches only who missed it; the name is optional; a short budget waits', async () => {
    const { data } = await drain(env);
    const app = await seedHotApp();
    await setLogin(app, 'google,email');
    const cursor = data.state.get(FEED_CURSORS.changes)!.value;
    // The API can't name the app: the notice goes out with the id.
    const noName = envWith({ API: overrideBinding(env.API, { getApp: () => Promise.reject(new Error('down')) }) });
    const fake = new FakeEmail();
    fake.failFor.add(app.contact);
    await feedChanges(noName, memoryOps(data), fake, big());
    expect(data.state.get(FEED_CURSORS.changes)!.value).toBe(cursor);
    expect(fake.attempts.find((m) => m.to === ALIAS && m.text.includes(app.id))!.subject).toContain(`turned on for ${app.id}`);
    fake.failFor.clear();
    await feedChanges(noName, memoryOps(data), fake, big());
    expect(fake.attempts.filter((m) => m.to === ALIAS && m.text.includes(app.id))).toHaveLength(1);
    expect(fake.to(app.contact)).toHaveLength(1);
    expect(Number(data.state.get(FEED_CURSORS.changes)!.value)).toBeGreaterThan(Number(cursor));

    const later = await seedHotApp();
    await setLogin(later, 'google,email');
    const held = data.state.get(FEED_CURSORS.changes)!.value;
    const f2 = new FakeEmail();
    await feedChanges(env, memoryOps(data), f2, new Budget(3, 2));
    expect(f2.about(later.id)).toEqual([]);
    expect(data.state.get(FEED_CURSORS.changes)!.value).toBe(held);
    await feedChanges(env, memoryOps(data), f2, big());
    expect(f2.about(later.id).map((m) => m.to).sort()).toEqual([ALIAS, later.contact].sort());
  });

  it('another settings change is not a notice', async () => {
    const { data } = await drain(env);
    const app = await seedHotApp();
    const r = await api.updateSettings({ ...staff(), orgId: app.org, appId: app.id, expectedVersion: (await hotVersion(app.id)).settings, persistence: 'none' });
    expect(r).toMatchObject({ ok: true });
    const { fake } = await drain(env, data);
    expect(fake.to(app.contact).filter((m) => m.subject.includes('Email login'))).toEqual([]);
    expect(fake.to(app.contact)).toHaveLength(1);
  });
});

describe('app_changes', () => {
  it('emails each row once to the org’s contacts; skips proposals and announcements; the cursor is in ops.state', async () => {
    // The first run only sets the cursor (D344); rows after it are emailed.
    const { data } = await drain(env);
    const app = await seedHotApp();
    await adminRequest(`/api/apps/${app.id}/suspend`, { body: { bit: 1 } });
    await adminRequest(`/api/apps/${app.id}/origins`, { body: { orgId: app.org, add: [`https://${uid()}.partner.example`], expectedVersion: 0 } });
    const { fake } = await drain(env, data);
    const mine = fake.to(app.contact);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.text).toContain(app.id);
    expect(mine[0]!.text).toContain("suspension.set");
    expect(mine[0]!.text).not.toContain('origin.proposed');
    // Designed (D704): the fixed heading, the row's code and app; still a blocking-class purpose (bypasses suppressions).
    expect(mine[0]!.html).toMatch(/>(A change|Changes) to your apps<\/h1>/u);
    expect(mine[0]!.html).toContain('>App suspended</div>');
    expect(mine[0]!.html).toContain('suspension<span>.</span><wbr>set</div>');
    expect(mine[0]!.bypassSuppressions).toBe(true);
    const max = await env.HOT_DB.prepare('SELECT MAX(seq) AS m FROM app_changes').first<number>('m');
    expect(Number(data.state.get(FEED_CURSORS.changes)!.value)).toBe(max);
    // A restart (a new store over the same state) sends nothing again.
    const again = new FakeEmail();
    await feedChanges(env, memoryOps(data), again, big());
    expect(again.attempts).toEqual([]);
  });

  it('a row whose time is not a valid one is mailed flagged with the rows after it, and the cursor moves past it (D704)', async () => {
    const { data } = await drain(env);
    const app = await seedHotApp();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // Past the Date range (8.64e15 ms) but a safe integer: before D704 the render threw and the cursor stayed here.
    await env.HOT_DB.prepare("INSERT INTO app_changes (at, org_id, app_id, kind, detail_json, actor_kind, actor_id, request_id) VALUES (8700000000000000, ?1, ?2, 'app.renamed', '{}', 'system', 'test', ?3)").bind(app.org, app.id, `req_${uid()}`).run();
    await adminRequest(`/api/apps/${app.id}/suspend`, { body: { bit: 1 } });
    const fake = new FakeEmail();
    const r = await feedChanges(env, memoryOps(data), fake, big());
    const mine = fake.to(app.contact);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.text).toContain(`- not a valid time: 8700000000000000 app.renamed on ${app.id} by system test`);
    expect(mine[0]!.text).toContain('suspension.set');
    const max = await env.HOT_DB.prepare('SELECT MAX(seq) AS m FROM app_changes').first<number>('m');
    expect(r.cursor).toBe(max);
    expect(Number(data.state.get(FEED_CURSORS.changes)!.value)).toBe(max);
  });

  it('a failed send keeps the cursor before that org’s rows; the retry sends them', async () => {
    const { data } = await drain(env);
    const app = await seedHotApp();
    await adminRequest(`/api/apps/${app.id}/suspend`, { body: { bit: 1 } });
    const cursor = data.state.get(FEED_CURSORS.changes)!.value;
    const fake = new FakeEmail();
    fake.failFor.add(app.contact);
    await feedChanges(env, memoryOps(data), fake, big());
    expect(data.state.get(FEED_CURSORS.changes)!.value).toBe(cursor);
    fake.failFor.clear();
    await feedChanges(env, memoryOps(data), fake, big());
    expect(fake.to(app.contact)).toHaveLength(1);
    expect(Number(data.state.get(FEED_CURSORS.changes)!.value)).toBeGreaterThan(Number(cursor));
  });

  it('an org without contacts goes to the alias; a contacts change goes to the old and the new contacts', async () => {
    const { data } = await drain(env);
    const app = await seedHotApp(undefined, { contacts: ['before@partner.example'] });
    await adminRequest(`/api/orgs/${app.org}/security-contacts`, { method: 'PUT', body: { emails: ['after@partner.example'] } });
    const fake = new FakeEmail();
    await feedChanges(env, memoryOps(data), fake, big());
    expect(fake.to('before@partner.example')).toHaveLength(1);
    expect(fake.to('after@partner.example')).toHaveLength(1);
    expect(fake.to('before@partner.example')[0]!.text).toContain('org.security_contacts');

    const lonely = await seedHotApp(undefined, { contacts: [] });
    await adminRequest(`/api/apps/${lonely.id}/suspend`, { body: { bit: 1 } });
    const f2 = new FakeEmail();
    await feedChanges(env, memoryOps(data), f2, big());
    expect(f2.about(lonely.id).map((m) => m.to)).toEqual([ALIAS]);
  });

  it('works with the console Worker down: app_changes still go out, the audit_log cursor waits', async () => {
    const { data } = await drain(env);
    const app = await seedHotApp();
    await adminRequest(`/api/apps/${app.id}/suspend`, { body: { bit: 1 } });
    const auditCursor = data.state.get(FEED_CURSORS.audit)?.value;
    const fake = new FakeEmail();
    const r = await runFeed(envWith({ CONSOLE: downBinding() }), memoryOps(data), fake, big());
    expect(fake.to(app.contact)).toHaveLength(1);
    expect(r.audit_log).toBeNull();
    expect(data.state.get(FEED_CURSORS.audit)?.value).toBe(auditCursor);
  });
});

describe('the first run starts at the current position (D344)', () => {
  it('sends nothing and stores each source’s latest seq; a later row is sent once; a restart keeps the cursor', async () => {
    // History before the feed's first run, in both sources.
    const old = await seedHotApp();
    await seedConsoleOrg(old.org);
    await adminRequest(`/api/apps/${old.id}/suspend`, { body: { bit: 1 } });
    await adminRequest(`/api/orgs/${old.org}/freeze`, { body: { frozen: true } });
    const data = newOpsData();
    const fake = new FakeEmail();
    const r = await runFeed(env, memoryOps(data), fake, big());
    expect(r.app_changes).toMatchObject({ emailedGroups: 0, initialised: true });
    expect(r.audit_log).toMatchObject({ emailedGroups: 0, initialised: true });
    expect(fake.attempts.filter((m) => m.text.includes(old.id) || m.text.includes(old.org))).toEqual([]);
    const maxChange = await env.HOT_DB.prepare('SELECT MAX(seq) AS m FROM app_changes').first<number>('m');
    const maxAudit = await env.CONSOLE_TEST_DB.prepare('SELECT MAX(seq) AS m FROM audit_log').first<number>('m');
    expect(Number(data.state.get(FEED_CURSORS.changes)!.value)).toBe(maxChange);
    expect(Number(data.state.get(FEED_CURSORS.audit)!.value)).toBe(maxAudit);

    // A new row after the first run: sent once, to its org's contacts.
    const app = await seedHotApp();
    await adminRequest(`/api/apps/${app.id}/suspend`, { body: { bit: 1 } });
    const f1 = new FakeEmail();
    await feedChanges(env, memoryOps(data), f1, big());
    expect(f1.to(app.contact)).toHaveLength(1);
    expect(f1.about(old.id)).toEqual([]);
    // A restart (a new store over the same state) keeps the cursor: nothing again.
    const f2 = new FakeEmail();
    await feedChanges(env, memoryOps(data), f2, big());
    expect(f2.attempts).toEqual([]);
    expect(Number(data.state.get(FEED_CURSORS.changes)!.value)).toBeGreaterThan(maxChange!);
  });

  it('an empty source starts at 0 and then sends its first row', async () => {
    const data = newOpsData();
    const empty = { ...env, API: overrideBinding(env.API, { changesSince: async () => ({ ok: true, changes: [] }) }) } as typeof env;
    const r = await feedChanges(empty, memoryOps(data), new FakeEmail(), big());
    expect(r).toMatchObject({ read: 0, initialised: true, cursor: 0 });
    expect(data.state.get(FEED_CURSORS.changes)!.value).toBe('0');
  });

  it('a history longer than one run’s silent walk continues next run, still silent, before the cursor is set', async () => {
    const data = newOpsData();
    const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ seq: from + i + 1, at: 1, kind: 'suspension.set', orgId: 'org_x', appId: 'app_x', detail: {}, actorKind: 'hana', actorId: 'x', requestId: `r${from + i}` }));
    const total = FEED_INIT_PAGE * FEED_INIT_PAGES + 7;
    const long = { ...env, API: overrideBinding(env.API, { changesSince: async (c: unknown) => { const { seq, limit } = c as { seq: number; limit: number }; return { ok: true, changes: rows(seq, Math.max(0, Math.min(limit, total - seq))) }; } }) } as typeof env;
    const fake = new FakeEmail();
    const first = await feedChanges(long, memoryOps(data), fake, big());
    expect(first).toMatchObject({ initialised: false, cursor: FEED_INIT_PAGE * FEED_INIT_PAGES });
    expect(data.state.has(FEED_CURSORS.changes)).toBe(false);
    expect(data.state.get(initKey(FEED_CURSORS.changes))!.value).toBe(String(FEED_INIT_PAGE * FEED_INIT_PAGES));
    const second = await feedChanges(long, memoryOps(data), fake, big());
    expect(second).toMatchObject({ initialised: true, cursor: total });
    expect(data.state.get(FEED_CURSORS.changes)!.value).toBe(String(total));
    expect(fake.attempts).toEqual([]);
  });
});

describe('audit_log', () => {
  it('emails each console row once (the notices’ own rows are skipped) and persists its cursor', async () => {
    const { data } = await drain(env);
    const app = await seedHotApp();
    await seedConsoleOrg(app.org);
    await adminRequest(`/api/orgs/${app.org}/freeze`, { body: { frozen: true } });
    const fake = new FakeEmail();
    await feedAudit(env, memoryOps(data), fake, big());
    const mine = fake.to(app.contact);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.text).toContain('org.frozen');
    // Designed (D704), and still a routine purpose: SendGrid's suppression lists apply (D401 as amended).
    expect(mine[0]!.html).toContain('>Console activity</h1>');
    expect(mine[0]!.bypassSuppressions).toBe(false);
    const max =await env.CONSOLE_TEST_DB.prepare('SELECT MAX(seq) AS m FROM audit_log').first<number>('m');
    expect(Number(data.state.get(FEED_CURSORS.audit)!.value)).toBe(max);
    const again = new FakeEmail();
    await feedAudit(env, memoryOps(data), again, big());
    expect(again.attempts).toEqual([]);
  });
});

describe('security_events', () => {
  it('emails a Hana Home budget alert to the alias, with no org and counts only (D541)', async () => {
    await drain(env);
    const id = `se_${uid()}`;
    await env.HOT_DB.prepare("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES (?1, ?2, 'home_budget_high', '{\"day\":\"2026-11-09\",\"derives\":400,\"ceiling\":500,\"thresholdPct\":80}')").bind(id, Date.now()).run();
    const fake = new FakeEmail();
    await feedSecurityEvents(env, fake, big());
    const mine = fake.about(id);
    expect(mine.map((m) => m.to)).toEqual([ALIAS]);
    expect(mine[0]!.text).toContain('home_budget_high');
    expect(await env.HOT_DB.prepare('SELECT notified_at FROM security_events WHERE id = ?1').bind(id).first('notified_at')).not.toBeNull();
  });

  it('D1060: a passkey removal burst (an env-wide count, no org) is emailed to the security alias alone, once, with its counts and words', async () => {
    await drain(env);
    const id = `se_${uid()}`;
    const detail = { counter: 'requests', level: 'alarm', window: 'hour', windowStart: 1_900_000_000_000, windowMs: 3_600_000, threshold: 30, source: 'api_relay', requests: { hour: 30, day: 41, week: 41 }, cancels: { hour: 2, day: 3 }, disputedCancels: { day: 1 } };
    await env.HOT_DB.prepare("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES (?1, ?2, 'passkey_removal_burst', ?3)").bind(id, Date.now(), JSON.stringify(detail)).run();
    const fake = new FakeEmail();
    await feedSecurityEvents(env, fake, big());
    const mine = fake.about(id);
    expect(mine.map((m) => m.to)).toEqual([ALIAS]);
    expect(mine[0]!.text).toContain('passkey_removal_burst');
    // The text carries the kind and its counts; the designed part carries the kind's title (D704).
    expect(mine[0]!.text).toContain('"level":"alarm"');
    expect(mine[0]!.text).toContain('"requests":{"hour":30,"day":41,"week":41}');
    expect(mine[0]!.html).toContain('Passkeys: many passkey removals asked');
    expect(mine[0]!.subject).toContain('passkey_removal_burst');
    expect(await env.HOT_DB.prepare('SELECT notified_at FROM security_events WHERE id = ?1').bind(id).first('notified_at')).not.toBeNull();
    const again = new FakeEmail();
    await feedSecurityEvents(env, again, big());
    expect(again.about(id)).toEqual([]);
  });

  it('a passkey address refusal that was not counted goes to the alias only; a counted passkey mismatch goes to the org’s contacts too', async () => {
    await drain(env);
    const app = await seedHotApp();
    const [uncounted, counted] = [`se_${uid()}`, `se_${uid()}`];
    const insert = "INSERT INTO security_events (id, detected_at, kind, org_id, app_id, scope_id, detail_json) VALUES (?1, ?2, 'passkey_verifier_mismatch', ?3, ?4, ?5, ?6)";
    await env.HOT_DB.prepare(insert).bind(uncounted, Date.now(), app.org, app.id, app.scope, JSON.stringify({ nearTx: 'tx1', counted: false, reason: 'address_not_in_force', overThreshold: false, threshold: 5, stopped: false })).run();
    await env.HOT_DB.prepare(insert).bind(counted, Date.now(), app.org, app.id, app.scope, JSON.stringify({ nearTx: 'tx2', overThreshold: false, threshold: 5, stopped: false })).run();
    const fake = new FakeEmail();
    await feedSecurityEvents(env, fake, big());
    expect([...new Set(fake.sent.filter((m) => m.text.includes(uncounted)).map((m) => m.to))]).toEqual([ALIAS]);
    expect([...new Set(fake.sent.filter((m) => m.text.includes(counted)).map((m) => m.to))].sort()).toEqual([ALIAS, app.contact].sort());
    expect(fake.sent.filter((m) => m.to === app.contact).some((m) => m.text.includes(uncounted))).toBe(false);
    for (const id of [uncounted, counted]) expect(await env.HOT_DB.prepare('SELECT notified_at FROM security_events WHERE id = ?1').bind(id).first('notified_at')).not.toBeNull();
  });

  it('emails the alias and the org’s contacts once, then marks each event notified', async () => {
    await drain(env);
    const app = await seedHotApp();
    const id = `se_${uid()}`;
    await env.HOT_DB.prepare("INSERT INTO security_events (id, detected_at, kind, org_id, app_id, scope_id, detail_json) VALUES (?1, ?2, 'drift', ?3, ?4, ?5, '{\"what\":\"origin\"}')").bind(id, Date.now(), app.org, app.id, app.scope).run();
    const fake = new FakeEmail();
    fake.failFor.add(ALIAS);
    await feedSecurityEvents(env, fake, big());
    expect(await env.HOT_DB.prepare('SELECT notified_at FROM security_events WHERE id = ?1').bind(id).first('notified_at')).toBeNull();
    fake.failFor.clear();
    await feedSecurityEvents(env, fake, big());
    const mine = fake.sent.filter((m) => m.text.includes(id));
    expect([...new Set(mine.map((m) => m.to))].sort()).toEqual([ALIAS, app.contact].sort());
    // The contact's copy, accepted on the first run, was not sent again on the retry (D401); the alias's was retried.
    expect(mine.filter((m) => m.to === app.contact)).toHaveLength(1);
    expect(fake.attempts.filter((m) => m.to === ALIAS && m.text.includes(id))).toHaveLength(2);
    expect(await env.HOT_DB.prepare('SELECT notified_at FROM security_events WHERE id = ?1').bind(id).first('notified_at')).not.toBeNull();
    const again = new FakeEmail();
    await feedSecurityEvents(env, again, big());
    expect(again.about(id)).toEqual([]);
  });

  it('the digest is designed (D704), and an event whose time is not a valid one is mailed flagged with the rest, never stuck', async () => {
    await drain(env);
    const app = await seedHotApp();
    const bad = `se_${uid()}`;
    const good = `se_${uid()}`;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Past the Date range (8.64e15 ms) but a safe integer: before D704 the render threw and every run stopped here.
    await env.HOT_DB.prepare("INSERT INTO security_events (id, detected_at, kind, org_id, app_id, detail_json) VALUES (?1, 8700000000000000, 'drift', ?2, ?3, '{\"what\":\"origin\"}')").bind(bad, app.org, app.id).run();
    await env.HOT_DB.prepare("INSERT INTO security_events (id, detected_at, kind, org_id, app_id, detail_json) VALUES (?1, ?2, 'breaker', ?3, ?4, '{}')").bind(good, Date.now(), app.org, app.id).run();
    const fake = new FakeEmail();
    await feedSecurityEvents(env, fake, big());
    const mine = fake.sent.filter((m) => m.to === app.contact);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.text).toContain(`- not a valid time: 8700000000000000 drift (${bad})`);
    expect(mine[0]!.text).toContain(`breaker (${good})`);
    expect(mine[0]!.html).toContain('>Security events were recorded</h1>');
    expect(mine[0]!.html).not.toContain('href=');
    expect(error.mock.calls.map((a) => String(a[0])).some((l) => l.includes('"event":"digest_bad_time"'))).toBe(true);
    for (const id of [bad, good]) expect(await env.HOT_DB.prepare('SELECT notified_at FROM security_events WHERE id = ?1').bind(id).first('notified_at')).not.toBeNull();
  });
});

describe('the 5-minute cron', () => {
  it('runs the notices, the feed and the watcher with the Worker’s own sender and store; records its last run', async () => {
    const fake = useFakeEmail();
    const data = useMemoryOps();
    const app = await seedHotApp();
    await adminRequest(`/api/apps/${app.id}/origins`, { body: { orgId: app.org, add: [`https://${uid()}.partner.example`], expectedVersion: 0 } });
    const s = await everyFiveMinutes(env);
    expect(s.feed).toBe(true);
    expect(s.watcher).toBe(true);
    expect(fake.to(app.contact).some((m) => m.subject.includes('New allowed origin proposed for'))).toBe(true);
    expect(JSON.parse(data.state.get('cron.last_run')!.value)).toMatchObject({ feed: true, watcher: true });
    // Every call over the real service bindings came out of the run's budget, recorded per job (D380): at least the
    // notices' two pages and the feed's reads.
    expect(s.calls.notices).toBeGreaterThanOrEqual(2);
    expect(s.calls.feed).toBeGreaterThanOrEqual(1);
    expect(Object.values(s.calls).reduce((a, b) => a + b, 0)).toBe(RUN_BUDGET - s.budgetLeft);
  });

  it('without USAGE_DB the notices still go out; the feed and the watcher are skipped', async () => {
    const fake = useFakeEmail();
    const app = await seedHotApp();
    await adminRequest(`/api/apps/${app.id}/origins`, { body: { orgId: app.org, add: [`https://${uid()}.partner.example`], expectedVersion: 0 } });
    const s = await everyFiveMinutes(envWith({ USAGE_DB: undefined }));
    expect(s).toMatchObject({ feed: false, watcher: false });
    expect(fake.to(app.contact).some((m) => m.subject.includes('New allowed origin proposed for'))).toBe(true);
  });
});
