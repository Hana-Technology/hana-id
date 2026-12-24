// The notice of web addresses an owner added, on testnet (the API under test has `OWNER_ORIGIN_ADDS` `instant`): one
// email per request to the alias, every security contact and every owner, with a remove link per web address that works
// before and after the web address is live; live only once every email was accepted. And `NoticesNow`, the entrypoint the
// console calls right after the add: harmless when it fails, repeats, is forged or overlaps the 5-minute job.
import { linkToken, newId } from '@hana-id/console-core';
import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Budget, forgetAccepted } from '../src/mail.ts';
import { sendNoticeNow } from '../src/notices-now.ts';
import { runChangeNotices, runOwnerNoticeNow } from '../src/notices.ts';
import { ALIAS, FakeEmail, type HotApp, type SeededMember, downBinding, envWith, linkIn, overrideBinding, seedConsoleMember, seedConsoleOrg, seedHotApp, sha256Hex, stubNetwork, tokenOf, uid, useFakeEmail, visibleText } from './helpers.ts';

beforeEach(async () => {
  await stubNetwork();
  // Every test starts with nothing waiting, so a run of the job is about its own web addresses only.
  await env.HOT_DB.prepare("UPDATE guarded_changes SET status = 'cancelled' WHERE status = 'pending' AND proposed_by_kind IN ('member', 'hana', 'platform')").run();
});
afterEach(() => vi.restoreAllMocks());

const big = () => new Budget(1000);

interface Setup {
  app: HotApp;
  owner: SeededMember;
  owner2: SeededMember;
  viewer: SeededMember;
}
async function setup(): Promise<Setup> {
  const org = await seedConsoleOrg();
  const [owner, owner2, viewer] = [await seedConsoleMember(org, 'owner'), await seedConsoleMember(org, 'owner'), await seedConsoleMember(org, 'viewer')];
  await seedConsoleMember(org, 'owner', { disabled: true });
  return { app: await seedHotApp(org), owner, owner2, viewer };
}
/** `n` web addresses `s.owner` added in one request, as ConsoleRpc.changeOrigins leaves them. */
async function added(s: Setup, n = 1): Promise<{ id: string; origin: string }[]> {
  const request = `req_${uid()}`;
  const out: { id: string; origin: string }[] = [];
  for (let k = 0; k < n; k++) {
    const id = newId('guardedChange');
    const origin = `https://w${k}-${uid().toLowerCase()}.partner.example`;
    await env.HOT_DB.prepare("INSERT INTO guarded_changes (id, app_id, kind, origin, status, proposed_by_kind, proposed_by, proposer_sub, proposed_at, request_id) VALUES (?1, ?2, 'origin_add', ?3, 'pending', 'member', ?4, ?5, ?6, ?7)")
      .bind(id, s.app.id, origin, s.owner.id, s.owner.sub, Date.now(), request)
      .run();
    await env.HOT_DB.prepare('INSERT INTO app_origins (app_id, origin, active_from, change_id) VALUES (?1, ?2, NULL, ?3)').bind(s.app.id, origin, id).run();
    out.push({ id, origin });
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}
/** A web address staff proposed, waiting for its notice. */
async function staffAdd(s: Setup): Promise<string> {
  const id = newId('guardedChange');
  await env.HOT_DB.prepare("INSERT INTO guarded_changes (id, app_id, kind, origin, status, proposed_by_kind, proposed_by, proposed_at, request_id) VALUES (?1, ?2, 'origin_add', ?3, 'pending', 'hana', 'staff-1', ?4, ?5)")
    .bind(id, s.app.id, `https://${uid().toLowerCase()}.example`, Date.now(), `req_${uid()}`)
    .run();
  return id;
}
/** The same under four eyes (a wallet partners share), a minute ago: its notice goes to every owner too. */
async function secondPersonAdd(s: Setup, ago = 60_000): Promise<string> {
  const id = newId('guardedChange');
  const origin = `https://${uid().toLowerCase()}.example`;
  await env.HOT_DB.prepare('INSERT INTO staff_origin_waits (change_id, app_id, origin, proposed_by, proposer_email_key, min_delay_ms, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)').bind(id, s.app.id, origin, 'staff-1', 'staff@hana.example', 86_400_000, Date.now()).run();
  await env.HOT_DB.prepare("INSERT INTO guarded_changes (id, app_id, kind, origin, status, proposed_by_kind, proposed_by, proposed_at, request_id) VALUES (?1, ?2, 'origin_add', ?3, 'pending', 'hana', 'staff-1', ?4, ?5)")
    .bind(id, s.app.id, origin, Date.now() - ago, `req_${uid()}`)
    .run();
  return id;
}
/** A web address a platform key asked for: its notice goes to every owner too. */
async function platformAdd(s: Setup): Promise<string> {
  const id = newId('guardedChange');
  const origin = `https://${uid().toLowerCase()}.example`;
  const keyId = newId('platformKey');
  await env.HOT_DB.prepare('INSERT INTO platform_origin_waits (change_id, app_id, origin, key_id, min_delay_ms, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(id, s.app.id, origin, keyId, 86_400_000, Date.now()).run();
  await env.HOT_DB.prepare("INSERT INTO guarded_changes (id, app_id, kind, origin, status, proposed_by_kind, proposed_by, proposed_at, request_id) VALUES (?1, ?2, 'origin_add', ?3, 'pending', 'platform', ?4, ?5, ?6)")
    .bind(id, s.app.id, origin, keyId, Date.now() - 180_000, `req_${uid()}`)
    .run();
  return id;
}
/** Proposed a minute before the others: first on the job's page. */
const first = (...ids: string[]) => Promise.all(ids.map((id) => env.HOT_DB.prepare('UPDATE guarded_changes SET proposed_at = proposed_at - 60000 WHERE id = ?1').bind(id).run()));
const live = async (id: string): Promise<boolean> => ((await env.HOT_DB.prepare('SELECT active_from AS a FROM app_origins WHERE change_id = ?1').bind(id).first<{ a: number | null }>())?.a ?? Infinity) <= Date.now();
const hashOf = (id: string) => env.HOT_DB.prepare('SELECT hex(cancel_token_hash) AS h FROM guarded_changes WHERE id = ?1').bind(id).first<string>('h');

describe('the email', () => {
  it('goes to the alias, every contact and every owner, once each, with a remove link; then the web address is live', async () => {
    const s = await setup();
    const [c] = await added(s);
    const fake = new FakeEmail();
    expect(await runChangeNotices(env, fake, big())).toMatchObject({ acked: 1, failed: 0 });
    expect(fake.sent.map((m) => m.to).sort()).toEqual([ALIAS, s.app.contact, s.owner.email, s.owner2.email].sort());
    const m = fake.sent[0]!;
    expect(m.subject).toContain('New web address added for');
    for (const body of [m.text, visibleText(m.html)]) {
      expect(body).toContain(c!.origin);
      expect(body).toContain(s.owner.email);
      expect(body).toContain('It works now, or in a few minutes.');
      expect(body).toContain('works for 7 days');
      expect(body).toContain('opening the link alone changes nothing');
      expect(body).not.toContain('/cancel/');
    }
    const token = tokenOf(linkIn(m.text, `/remove/${c!.id}`));
    expect([...token]).toEqual([...(await linkToken('originRemove', new Uint8Array(32).fill(1), c!.id))]);
    expect(await hashOf(c!.id)).toBe((await sha256Hex(token)).toUpperCase());
    expect(await live(c!.id)).toBe(true);
    const again = new FakeEmail();
    await runChangeNotices(env, again, big());
    expect(again.attempts).toEqual([]);
  });

  it('several web addresses of one request: one email, a link each', async () => {
    const s = await setup();
    const cs = await added(s, 3);
    const fake = new FakeEmail();
    expect(await runChangeNotices(env, fake, big())).toMatchObject({ acked: 3 });
    expect(fake.to(ALIAS)).toHaveLength(1);
    for (const c of cs) {
      expect(linkIn(fake.to(ALIAS)[0]!.text, `/remove/${c.id}`)).toBeTruthy();
      expect(await live(c.id)).toBe(true);
    }
  });

  it('refused for one recipient: never live, though the link that reached the others works', async () => {
    const s = await setup();
    const [c] = await added(s);
    const fake = new FakeEmail();
    fake.failFor.add(s.owner2.email);
    expect(await runChangeNotices(env, fake, big())).toMatchObject({ acked: 0, failed: 1 });
    expect(await live(c!.id)).toBe(false);
    const token = tokenOf(linkIn(fake.to(ALIAS)[0]!.text, `/remove/${c!.id}`));
    expect(await hashOf(c!.id)).toBe((await sha256Hex(token)).toUpperCase());
  });

  it('owners unreadable, no email key, no link key: nothing sent, nothing live', async () => {
    const s = await setup();
    const [c] = await added(s);
    const fake = new FakeEmail();
    await runChangeNotices(envWith({ CONSOLE: downBinding() }), fake, big());
    await runChangeNotices(envWith({ CANCEL_LINK_KEY: undefined }), fake, big());
    const off = new FakeEmail();
    off.configured = false;
    await runChangeNotices(env, off, big());
    expect([...fake.attempts, ...off.attempts]).toEqual([]);
    expect(await live(c!.id)).toBe(false);
  });

  it('more web addresses than the run has room for: the first ones now, the rest by a later run', async () => {
    const s = await setup();
    const cs = await added(s, 5);
    const fake = new FakeEmail();
    // The page, the members, the start, 4 emails, 3 acks.
    expect(await runChangeNotices(env, fake, new Budget(10))).toMatchObject({ acked: 3, skipped: 2 });
    expect((await Promise.all(cs.map((c) => live(c.id)))).filter(Boolean)).toHaveLength(3);
  });

  it('an org with too many owners for a run: an error for staff, and every other org’s notices go out in the same run', async () => {
    const crowd = await setup();
    for (let k = 0; k < 40; k++) await seedConsoleMember(crowd.app.org, 'owner');
    const [stuck] = await added(crowd);
    const second = await secondPersonAdd(crowd);
    const contacts = { ...crowd, app: await seedHotApp(undefined, { contacts: Array.from({ length: 40 }, (_, k) => `c${k}@${uid().toLowerCase()}.example`) }) };
    const single = await staffAdd(contacts);
    await first(stuck!.id, single);
    const next = await setup();
    const [c] = await added(next);
    const staff = await staffAdd(next);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = new FakeEmail();
    const r = await runChangeNotices(env, fake, new Budget());
    expect(r).toMatchObject({ acked: 2, failed: 3, skipped: 0 });
    expect(await live(c!.id)).toBe(true);
    expect(fake.about(staff).length).toBeGreaterThan(0);
    // Nobody of the crowded org got a part of it, and its address is not live.
    expect([stuck!.id, second, single].flatMap((x) => fake.about(x))).toEqual([]);
    expect(await live(stuck!.id)).toBe(false);
    const errors = logged.mock.calls.map((x) => String(x[0]));
    for (const [org, n] of [[crowd.app.org, 2], [contacts.app.org, 1]] as const) expect(errors.filter((l) => l.includes('too_many_recipients') && l.includes(org))).toHaveLength(n);
  });

  it.each([
    ['web addresses its owners added', async (s: Setup) => (await added(s))[0]!.id],
    ['staff proposals under four eyes', (s: Setup) => secondPersonAdd(s, 180_000)],
    ['platform key proposals', (s: Setup) => platformAdd(s)],
  ])('more than a page of %s of a crowded org, older than everything: other orgs’ notices still go out, run after run', async (what, add) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const crowd = await setup();
    for (let k = 0; k < 40; k++) await seedConsoleMember(crowd.app.org, 'owner');
    const stuck: string[] = [];
    for (let k = 0; k < 25; k++) stuck.push(await add(crowd));
    // Four-eyes and platform rows can't be moved (a trigger): they are written as older already.
    if (what.startsWith('web')) for (let k = 0; k < 3; k++) await first(...stuck);
    const fake = new FakeEmail();
    for (let run = 0; run < 3; run++) {
      const other = await setup();
      const ids = [await staffAdd(other), (await added(other))[0]!.id, await secondPersonAdd(other)];
      await runChangeNotices(env, fake, new Budget());
      for (const id of ids) expect(await hashOf(id), id).toMatch(/^[0-9A-F]{64}$/u);
    }
    expect(stuck.flatMap((x) => fake.about(x))).toEqual([]);
    expect(await Promise.all(stuck.map(live))).not.toContain(true);
  });

  it('more than a page of an org with a recipient that always refuses: other orgs’ notices still go out; its own once accepted', async () => {
    const bad = await setup();
    const stuck: string[] = [];
    for (let k = 0; k < 25; k++) stuck.push(await staffAdd(bad));
    await first(...stuck);
    const fake = new FakeEmail();
    fake.failFor.add(bad.app.contact);
    for (let run = 0; run < 3; run++) {
      forgetAccepted();
      const id = await staffAdd(await setup());
      await runChangeNotices(env, fake, new Budget());
      expect(await hashOf(id)).toMatch(/^[0-9A-F]{64}$/u);
    }
    fake.failFor.clear();
    for (let run = 0; run < 3; run++) await runChangeNotices(env, fake, new Budget());
    expect(await Promise.all(stuck.map(hashOf))).not.toContain('');
  });

  it('a notice of an org whose earlier one can’t go out is still sent, after the others', async () => {
    const s = await setup();
    const [refused] = await added(s);
    await first(refused!.id);
    const fine = await staffAdd(s);
    const fake = new FakeEmail();
    fake.failFor.add(s.owner2.email);
    expect(await runChangeNotices(env, fake, new Budget())).toMatchObject({ acked: 1, failed: 1 });
    expect(await hashOf(fine)).toMatch(/^[0-9A-F]{64}$/u);
    expect(await live(refused!.id)).toBe(false);
  });

  it('one that only doesn’t fit what is left waits for a later run, and smaller ones after it still go', async () => {
    const wide = await setup();
    for (let k = 0; k < 8; k++) await seedConsoleMember(wide.app.org, 'owner');
    const [w] = await added(wide);
    await first(w!.id);
    const small = await setup();
    const id = await staffAdd(small);
    const fake = new FakeEmail();
    expect(await runChangeNotices(env, fake, new Budget(10))).toMatchObject({ acked: 1, failed: 0, skipped: 1 });
    expect(fake.about(id).length).toBeGreaterThan(0);
    expect(await live(w!.id)).toBe(false);
    expect(await runChangeNotices(env, fake, new Budget())).toMatchObject({ acked: 1 });
    expect(await live(w!.id)).toBe(true);
  });

  it('a staff proposal keeps its email, its people and its wait', async () => {
    const s = await setup();
    const id = newId('guardedChange');
    await env.HOT_DB.prepare("INSERT INTO guarded_changes (id, app_id, kind, origin, status, proposed_by_kind, proposed_by, proposed_at, request_id) VALUES (?1, ?2, 'origin_add', ?3, 'pending', 'hana', 'staff-1', ?4, ?5)")
      .bind(id, s.app.id, `https://${uid().toLowerCase()}.example`, Date.now(), `req_${uid()}`)
      .run();
    const fake = new FakeEmail();
    await runChangeNotices(env, fake, big());
    expect(fake.about(id).map((m) => m.to).sort()).toEqual([ALIAS, s.app.contact].sort());
    expect(fake.about(id)[0]!.text).toContain('/cancel/');
    expect((await env.HOT_DB.prepare('SELECT active_from - notified_at AS w FROM guarded_changes WHERE id = ?1').bind(id).first<number>('w'))!).toBe(60_000);
  });
});

describe('sent right after the add (NoticesNow)', () => {
  it('sends that request’s notice, as the job does, and answers nothing', async () => {
    const s = await setup();
    const [c] = await added(s);
    const other = await added(await setup());
    const fake = useFakeEmail();
    expect(await sendNoticeNow(env, { changeId: c!.id })).toBeUndefined();
    expect(fake.sent.map((m) => m.to).sort()).toEqual([ALIAS, s.app.contact, s.owner.email, s.owner2.email].sort());
    expect(await live(c!.id)).toBe(true);
    expect(await live(other[0]!.id)).toBe(false);
  });

  it('is an entrypoint of this Worker with that one method', async () => {
    const entry = (exports as unknown as Record<string, { sendNow(i: unknown): Promise<unknown> }>).NoticesNow!;
    expect(await entry.sendNow({ changeId: newId('guardedChange') })).toBeUndefined();
  });

  it('forged: anything but a waiting owner’s add sends nothing', async () => {
    const s = await setup();
    const fake = useFakeEmail();
    const staff = newId('guardedChange');
    await env.HOT_DB.prepare("INSERT INTO guarded_changes (id, app_id, kind, origin, status, proposed_by_kind, proposed_by, proposed_at, request_id) VALUES (?1, ?2, 'origin_add', 'https://forged.example', 'pending', 'hana', 'staff-1', ?3, ?4)")
      .bind(staff, s.app.id, Date.now(), `req_${uid()}`)
      .run();
    for (const input of [undefined, null, 'gc_x', {}, { changeId: 7 }, { changeId: "gc_1' OR 1=1" }, { changeId: newId('guardedChange') }, { changeId: staff }, { changeId: staff, to: 'x@evil.example' }]) {
      expect(await sendNoticeNow(env, input)).toBeUndefined();
    }
    expect(fake.attempts).toEqual([]);
  });

  it('takes no content from its caller: extra fields change nothing', async () => {
    const s = await setup();
    const [c] = await added(s);
    const fake = useFakeEmail();
    await sendNoticeNow(env, { changeId: c!.id, to: ['x@evil.example'], text: 'hello', origin: 'https://evil.example' });
    expect(fake.sent.map((m) => m.to)).not.toContain('x@evil.example');
    expect(JSON.stringify(fake.sent)).not.toContain('evil.example');
  });

  it('repeated, or beside the job: nobody is emailed twice', async () => {
    const s = await setup();
    const [c] = await added(s);
    const fake = useFakeEmail();
    // As separate isolates would: none remembers what another sent.
    const spy = vi.spyOn(fake, 'send').mockImplementation(async (m) => {
      forgetAccepted();
      fake.sent.push(m);
      await new Promise((r) => setTimeout(r, 5));
      return { ok: true, id: 'x' };
    });
    await Promise.all([sendNoticeNow(env, { changeId: c!.id }), runChangeNotices(env, fake, big()), sendNoticeNow(env, { changeId: c!.id }), runChangeNotices(env, fake, big())]);
    await sendNoticeNow(env, { changeId: c!.id });
    expect(spy).toHaveBeenCalledTimes(4);
    expect(await live(c!.id)).toBe(true);
  });

  it('refused by the email provider: not live, not tried again by a repeat; nothing thrown', async () => {
    const s = await setup();
    const [c] = await added(s);
    const fake = useFakeEmail();
    fake.failFor.add(s.owner.email);
    await sendNoticeNow(env, { changeId: c!.id });
    const n = fake.attempts.length;
    await sendNoticeNow(env, { changeId: c!.id });
    expect(fake.attempts).toHaveLength(n);
    expect(await live(c!.id)).toBe(false);
  });

  it('the API or the console down: nothing thrown, nothing sent; the job sends it later', async () => {
    const s = await setup();
    const [c] = await added(s);
    const fake = useFakeEmail();
    await sendNoticeNow(envWith({ API: downBinding() }), { changeId: c!.id });
    await sendNoticeNow(envWith({ CONSOLE: downBinding() }), { changeId: c!.id });
    expect(fake.attempts).toEqual([]);
    expect(await runChangeNotices(env, fake, big())).toMatchObject({ acked: 1 });
    expect(await live(c!.id)).toBe(true);
  });

  it('an API that ignores the id and answers other notices: nothing sent', async () => {
    const s = await setup();
    const [c] = await added(s);
    const API = overrideBinding(env.API, { pendingNotices: (i) => (env.API.pendingNotices as (x: unknown) => unknown)({ ...(i as object), changeId: undefined }) });
    const fake = new FakeEmail();
    expect(await runOwnerNoticeNow(envWith({ API }), fake, big(), newId('guardedChange'))).toEqual({ acked: 0, failed: 0, skipped: 0 });
    expect(fake.attempts).toEqual([]);
    expect(await live(c!.id)).toBe(false);
  });

  it('a full request of 20: within its calls, the rest left for the job', async () => {
    const s = await setup();
    const cs = await added(s, 20);
    const fake = useFakeEmail();
    await sendNoticeNow(env, { changeId: cs[0]!.id });
    const lives = (await Promise.all(cs.map((c) => live(c.id)))).filter(Boolean).length;
    expect(lives).toBe(17);
  });
});
