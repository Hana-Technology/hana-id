// The one-wallet job (src/one-wallet-job.ts): what of the wallet directory goes to the email issuer and in which order,
// where it goes on after a stop, what it counts, what it raises and what it drops.
import type { WalletImportRequest } from '@hana-id/console-core';
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallBudget } from '../src/call-limit.ts';
import { cronJobsAt } from '../src/cron-schedule.ts';
import worker from '../src/index.ts';
import { CLOSING_ALERT_MS, CLOSING_FIRST_ALERT_MS, IMPORT_LAG_MS, NO_ANSWER_ALERT, OFF_ALERT_MS, ONE_WALLET_IMPORT_CALLS, ONE_WALLET_KEEP_MS, UNAVAILABLE_ALERT, oneWalletJob } from '../src/one-wallet-job.ts';
import { hourOf, jobHourOf } from '../src/one-wallet.ts';
import { FakeIssuer, dbWith, emailSubOf, setSwitch } from './one-wallet-helpers.ts';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 22, 9, 31);
let issuer: FakeIssuer;
let n = 0;

/** One directory row; `sub` null once the ledger's retention took it. */
async function row(o: { provider?: string; sub?: string | null; scope?: string; status?: string; firstSeen?: number; effective?: number | null; role?: string } = {}): Promise<string> {
  const i = ++n;
  const sub = o.sub === undefined ? `g${i}` : o.sub;
  const scope = o.scope ?? 's1';
  const user = `hu_${String(i).padStart(26, '0')}`;
  await env.DB.batch([
    env.DB.prepare('INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES (?1, ?2, ?3, ?4, 1, 1)').bind(user, `u1_${String(i).padStart(22, '0')}`, String(i).padStart(8, '0'), scope),
    env.DB.prepare('INSERT INTO end_user_identities (scope_id, identity_key, user_id, provider, sub, role, status, effective_at, first_seen_at, observed_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)').bind(
      scope,
      String(i).padStart(64, 'a'),
      user,
      o.provider ?? 'google',
      sub,
      o.role ?? 'root',
      o.status ?? 'active',
      o.effective ?? null,
      o.firstSeen ?? 1000 + i,
    ),
  ]);
  return sub ?? '';
}

const run = async (at = NOW, budget = new CallBudget(ONE_WALLET_IMPORT_CALLS), e: Partial<typeof env> = issuer.bindings): Promise<void> => oneWalletJob({ ...env, ...e }, at, budget);
const sent = (): string[] => issuer.imports.flatMap((r) => r.signIns.map((s) => s.sub));
const events = async (): Promise<{ reason: string; detail: Record<string, unknown> }[]> =>
  (await env.DB.prepare("SELECT detail_json FROM security_events WHERE kind = 'one_wallet' ORDER BY detected_at, id").all<{ detail_json: string }>()).results.map((r) => JSON.parse(r.detail_json) as Record<string, unknown>).map((detail) => ({ reason: detail.reason as string, detail }));
const count = (hour: number, who: string, metric: string, k: number): Promise<unknown> => env.DB.prepare('INSERT INTO one_wallet_hours (hour_ms, who, metric, count) VALUES (?1, ?2, ?3, ?4)').bind(hour, who, metric, k).run();
const readyAt = (ms: number | null): Promise<unknown> => env.DB.prepare('UPDATE one_wallet SET ready_at = ?1').bind(ms).run();

beforeEach(async () => {
  issuer = new FakeIssuer();
  await env.DB.batch(['end_user_identities', 'end_users', 'one_wallet_import', 'one_wallet_hours', 'one_wallet_unchecked'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  await env.DB.prepare("DELETE FROM security_events WHERE kind = 'one_wallet'").run();
  await setSwitch('report');
  await readyAt(null);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await readyAt(null);
  await setSwitch('off');
});

describe('the wallet directory goes to the email issuer', () => {
  it('every Google and email sign-in that opens a wallet, oldest first, once; then only what is new', async () => {
    const a = await row({ firstSeen: 5000 });
    const b = await row({ provider: 'email', sub: emailSubOf('b'), firstSeen: 3000, role: 'member' });
    await row({ provider: 'passkey', sub: 'c'.repeat(64) });
    await row({ sub: null });
    await row({ status: 'unlinked' });
    await row({ status: 'cancelled' });
    await run();
    expect(sent()).toEqual([b, a]);
    await run(NOW + HOUR);
    expect(sent()).toEqual([b, a]);
    const c = await row({ firstSeen: NOW });
    await run(NOW + HOUR);
    expect(sent()).toEqual([b, a, c]);
  });

  it('one seen in the last two minutes waits for the next run', async () => {
    const late = await row({ firstSeen: NOW - IMPORT_LAG_MS });
    await run();
    expect(sent()).toEqual([]);
    await run(NOW + HOUR);
    expect(sent()).toEqual([late]);
  });

  it('a link that starts later goes when it has started, though the pass was past its row, and whatever its row still says', async () => {
    const pending = await row({ firstSeen: 2000, status: 'pending', effective: NOW + 30 * 60_000, role: 'member' });
    await row({ firstSeen: 4000 });
    await run();
    expect(sent()).not.toContain(pending);
    await run(NOW + HOUR);
    expect(sent().filter((s) => s === pending)).toHaveLength(1);
  });

  it('pages of 200, at most five calls a run, and goes on where it stopped; rows of one moment are neither lost nor sent twice', { timeout: 60_000 }, async () => {
    const total = 200 * ONE_WALLET_IMPORT_CALLS + 7;
    const ids = Array.from({ length: total }, (_, i) => i);
    await env.DB.prepare("INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) SELECT printf('hu_p%025d', value), printf('u1_p%021d', value), printf('%08d', value), 's1', 1, 1 FROM json_each(?1)").bind(JSON.stringify(ids)).run();
    await env.DB.prepare("INSERT INTO end_user_identities (scope_id, identity_key, user_id, provider, sub, role, status, first_seen_at, observed_at) SELECT 's1', printf('%064d', value), printf('hu_p%025d', value), 'google', 'p' || value, 'root', 'active', 7000, 7000 FROM json_each(?1)").bind(JSON.stringify(ids)).run();
    const budget = new CallBudget(ONE_WALLET_IMPORT_CALLS);
    await run(NOW, budget);
    expect(issuer.imports.map((r) => r.signIns.length)).toEqual([200, 200, 200, 200, 200]);
    expect(budget.take()).toBe(false);
    await run(NOW + HOUR);
    expect(issuer.imports.at(-1)!.signIns).toHaveLength(7);
    expect(new Set(sent()).size).toBe(total);
    expect(sent()).toHaveLength(total);
  });

  it('a failed call keeps the place: the same sign-ins go again an hour later', async () => {
    const a = await row();
    for (const reply of [() => new Response(null, { status: 500 }), () => Response.json({ v: 1 }), () => Promise.reject(new Error('gone'))]) {
      issuer.onImport = reply;
      await run();
    }
    await run(NOW, undefined, { EMAIL_ISSUER: undefined });
    issuer.onImport = null;
    issuer.imports.length = 0;
    await run(NOW + HOUR);
    expect(sent()).toEqual([a]);
  });

  it('a reset during the run is not undone: the place is not kept, and everything goes again', async () => {
    const warned: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => void warned.push(a.map(String).join(' ')));
    const a = await row({ firstSeen: 1 });
    const place = async (): Promise<unknown> => (await env.DB.prepare('SELECT row_at FROM one_wallet_import').all()).results;
    await run();
    expect(await place()).toEqual([{ row_at: 1 }]);
    const b = await row({ firstSeen: 2 });
    issuer.onImport = async (body) => {
      await env.DB.batch([env.DB.prepare('DELETE FROM one_wallet_import'), env.DB.prepare("UPDATE one_wallet SET state = 'closing', ready_at = NULL, changed_at = changed_at + 1")]);
      return issuer.take(body);
    };
    await run(NOW + HOUR);
    expect(await place()).toEqual([]);
    expect(warned.join('\n')).toContain('switch_changed');
    issuer.onImport = null;
    issuer.imports.length = 0;
    await run(NOW + 2 * HOUR);
    expect(sent()).toEqual([a, b]);
    expect(await place()).toEqual([{ row_at: 2 }]);
  });

  it('a row the call can’t carry is left out and said so, and doesn’t stop the others', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    await row({ provider: 'email', sub: 'e1.short', firstSeen: 1 });
    const good = await row({ firstSeen: 2 });
    await run();
    expect(sent()).toEqual([good]);
    const line = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.event === 'one_wallet_import');
    expect(line).toMatchObject({ outcome: 'ok', records: 1, skipped: 1 });
    expect(lines.join('\n')).not.toContain('e1.short');
  });

  it('nothing is sent while the switch is off, and in every other state it is', async () => {
    await row();
    await setSwitch('off');
    await run();
    expect(issuer.imports).toEqual([]);
    for (const [i, state] of (['closing', 'on', 'report'] as const).entries()) {
      await setSwitch(state);
      await run(NOW + i);
      expect(issuer.imports, state).toHaveLength(i + 1);
    }
  });

  it('runs at :31 only, on its own share of the run’s calls', async () => {
    expect(cronJobsAt(NOW, 4).find((j) => j.job === 'one_wallet')).toEqual({ job: 'one_wallet', worst: ONE_WALLET_IMPORT_CALLS });
    await row();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 429 }));
    const at = async (minute: number): Promise<void> => {
      const ctx = createExecutionContext();
      await worker.scheduled(createScheduledController({ cron: '* * * * *', scheduledTime: Date.UTC(2026, 11, 22, 9, minute) }), { ...env, ...issuer.bindings }, ctx).catch(() => undefined);
      await waitOnExecutionContext(ctx);
    };
    await at(32);
    expect(issuer.imports).toEqual([]);
    await at(31);
    expect(issuer.imports).toHaveLength(1);
  });
});

describe('the attempts with no known end', () => {
  it('are asked for once a run, for the hour that ended two minutes ago, and written per scope; a repeated run doesn’t add them up', async () => {
    issuer.onImport = (body: WalletImportRequest) => ({ v: 1, unmarked: [], unknown: body.countFromMs < body.countToMs ? [{ scopeId: 's1', count: 3 }, { scopeId: 's2', count: 0 }] : [] });
    await run();
    await run();
    const until = NOW - IMPORT_LAG_MS;
    expect(issuer.imports.map((r) => [r.countFromMs, r.countToMs])).toEqual([[until - HOUR, until], [until - HOUR, until]]);
    expect((await env.DB.prepare("SELECT who, count FROM one_wallet_hours WHERE metric = 'unknown'").all()).results).toEqual([{ who: 's1', count: 3 }]);
  });

  it('links that only wait their day are taken off, never below zero, and only those of the same 60 minutes', async () => {
    const at = Date.UTC(2026, 11, 22, 9, 31);
    const until = at - IMPORT_LAG_MS;
    expect([until - HOUR - 1, until - HOUR, until - 1, until].map(jobHourOf)).toEqual([hourOf(until) - HOUR, hourOf(until), hourOf(until), hourOf(until) + HOUR]);
    issuer.onImport = () => ({ v: 1, unmarked: [], unknown: [{ scopeId: 's1', count: 3 }, { scopeId: 's2', count: 1 }, { scopeId: 's3', count: 1 }] });
    const hour = hourOf(NOW - IMPORT_LAG_MS);
    await count(hour, 's1', 'link_waits', 2);
    await count(hour, 's2', 'link_waits', 5);
    await count(hour - HOUR, 's3', 'link_waits', 1);
    await run();
    await run();
    expect((await env.DB.prepare("SELECT who, count FROM one_wallet_hours WHERE metric = 'unknown' ORDER BY who").all()).results).toEqual([{ who: 's1', count: 1 }, { who: 's2', count: 0 }, { who: 's3', count: 1 }]);
  });
});

describe('alerts', () => {
  it('a wallet the check never saw, first seen after it was on: at once, with counts and scopes only', async () => {
    await readyAt(5000);
    await setSwitch('on');
    await row({ firstSeen: 4999 });
    await row({ firstSeen: 5001, scope: 's7' });
    const marked = await row({ firstSeen: 5002 });
    issuer.marks.push({ scopeId: 's1', signIn: `google:${marked}`, markId: 'm'.repeat(22), hasWallet: false });
    // One that went out while the check was off is on the list: known, only not handed over yet.
    const listed = await row({ firstSeen: 5003 });
    await env.DB.prepare("INSERT INTO one_wallet_unchecked (mark_id, scope_id, provider, sub, at, token_end_ms) VALUES (?1, 's1', 'google', ?2, 1, 2)").bind('l'.repeat(22), listed).run();
    await run();
    expect(await events()).toEqual([{ reason: 'unmarked_wallet', detail: { reason: 'unmarked_wallet', wallets: 1, scopes: ['s7'] } }]);
    expect(issuer.markOf(`google:${marked}`)!.hasWallet).toBe(true);
  });

  it('a full page of them is looked up in one statement: a run may only make so many', async () => {
    await readyAt(5000);
    await setSwitch('on');
    for (let i = 0; i < 60; i++) await row({ firstSeen: 5001 + i });
    const batch = vi.spyOn(env.DB, 'batch');
    await run();
    // The place with its alert, the clean-up's two, and nothing that grows with the sign-ins.
    expect(batch.mock.calls.map(([statements]) => statements.length)).toEqual([2, 2]);
    expect((await events()).map((e) => e.detail.wallets)).toEqual([60]);
  });

  it('nothing of that before the check was ever on', async () => {
    await row({ firstSeen: 5001 });
    await run();
    expect(await events()).toEqual([]);
  });

  it('no answers: ten in an hour, once for that hour however often the job runs', async () => {
    const hour = NOW - (NOW % HOUR) - HOUR;
    await count(hour, 'app_a', 'refused:unavailable', UNAVAILABLE_ALERT - 1);
    await count(hour, 'app_a', 'new', 500);
    await run();
    expect(await events()).toEqual([]);
    await count(hour, 'app_b', 'refused:unavailable', 1);
    await run();
    await run(NOW + 60_000);
    expect(await events()).toEqual([{ reason: 'unavailable', detail: { reason: 'unavailable', hour: new Date(hour).toISOString(), unavailable: UNAVAILABLE_ALERT } }]);
  });

  it('too few answers with an address: at least 20, and more than a tenth of the new wallets asked for', async () => {
    const hour = NOW - (NOW % HOUR);
    await count(hour, 'app_a', 'refused:no_address', NO_ANSWER_ALERT.atLeast);
    await count(hour, 'app_a', 'new', NO_ANSWER_ALERT.atLeast * 5);
    await count(hour, 'app_a', 'link', NO_ANSWER_ALERT.atLeast * 4);
    await run();
    expect(await events()).toEqual([]);
    await count(hour, 'app_b', 'refused:no_address', 1);
    await run();
    expect((await events()).map((e) => e.reason)).toEqual(['no_answer']);
  });

  it('left off for more than two hours, only once it had been on', async () => {
    await setSwitch('off');
    const off = (ms: number): Promise<unknown> => env.DB.prepare('UPDATE one_wallet SET changed_at = ?1').bind(NOW - ms).run();
    await off(OFF_ALERT_MS * 5);
    await run();
    expect(await events()).toEqual([]);
    await readyAt(5000);
    await off(OFF_ALERT_MS);
    await run();
    expect(await events()).toEqual([]);
    await off(OFF_ALERT_MS + 1);
    await run();
    await run(NOW + 60_000);
    expect((await events()).map((e) => e.detail)).toEqual([{ reason: 'off', hours: 2 }]);
  });

  it('an unmarked wallet raises its alert once, also when the answer is lost or the database fails anywhere in the run', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await readyAt(5000);
    await setSwitch('on');
    const failing = (what: RegExp) => ({ ...issuer.bindings, DB: dbWith((s) => (what.test(s) ? new Error('D1') : undefined)) });
    const cut: Partial<typeof env> = { EMAIL_ISSUER: { fetch: async (u: RequestInfo, i?: RequestInit) => (await issuer.bindings.EMAIL_ISSUER.fetch(u, i), Promise.reject(new Error('cut'))) } as unknown as Fetcher };
    const cases: [string, Partial<typeof env>, 'this run' | 'the next'][] = [
      ['the list can’t be read', failing(/one_wallet_unchecked\)/u), 'this run'],
      ['the counts can’t be written', failing(/'unknown'/u), 'this run'],
      ['the place can’t be kept', failing(/INSERT INTO one_wallet_import/u), 'the next'],
      ['the alert can’t be written', failing(/INSERT INTO security_events/u), 'the next'],
      ['nothing can be written', failing(/INSERT INTO/u), 'the next'],
      ['the answer never arrives', cut, 'the next'],
    ];
    for (const [i, [name, bindings, when]] of cases.entries()) {
      await env.DB.prepare("DELETE FROM security_events WHERE kind = 'one_wallet'").run();
      const scope = `s${i + 2}`;
      await row({ firstSeen: 5001 + i, scope });
      issuer.onImport = (b) => ({ ...issuer.take(b), unknown: [{ scopeId: 's1', count: 1 }] });
      const at = NOW + i * 10 * HOUR;
      const one = [{ reason: 'unmarked_wallet', wallets: 1, scopes: [scope] }];
      await run(at, undefined, bindings);
      expect((await events()).map((e) => e.detail), name).toEqual(when === 'this run' ? one : []);
      for (const later of [1, 2]) await run(at + later * HOUR);
      expect((await events()).map((e) => e.detail), `${name}, later`).toEqual(one);
    }
  });

  it('new wallets kept closed: after ten minutes, or two hours before the first on and after a reset', async () => {
    const since = async (ms: number): Promise<string[]> => {
      await env.DB.prepare('UPDATE one_wallet SET changed_at = ?1').bind(NOW - ms).run();
      await run();
      return (await events()).map((e) => e.reason);
    };
    await setSwitch('closing');
    expect(await since(CLOSING_FIRST_ALERT_MS)).toEqual([]);
    await readyAt(5000);
    expect(await since(CLOSING_ALERT_MS)).toEqual([]);
    expect(await since(CLOSING_ALERT_MS + 1)).toEqual(['closing']);
    expect((await events())[0]!.detail).toEqual({ reason: 'closing', minutes: 10 });
    await env.DB.prepare("DELETE FROM security_events WHERE kind = 'one_wallet'").run();
    await readyAt(null);
    expect(await since(CLOSING_FIRST_ALERT_MS + 1)).toEqual(['closing']);
    await env.DB.prepare("DELETE FROM security_events WHERE kind = 'one_wallet'").run();
    await setSwitch('report');
    expect(await since(CLOSING_FIRST_ALERT_MS * 9)).toEqual([]);
  });

  it('nothing in a log line or an event names a sign-in, and the job never throws', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    await readyAt(1);
    await setSwitch('on');
    const sub = await row({ sub: 'verysecretsub', firstSeen: 5000 });
    await run();
    issuer.onImport = () => Promise.reject(new Error(`refused ${sub}`));
    await row({ firstSeen: 6000 });
    await run();
    await run(NOW, undefined, { ...issuer.bindings, DB: dbWith((s) => (s.includes('end_user_identities') ? new Error(`D1 ${sub}`) : undefined)) });
    const all = [...lines, JSON.stringify(await events())].join('\n');
    expect(all).toContain('"event":"one_wallet_import","outcome":"error","code":"internal"');
    expect(all).toContain('unmarked_wallet');
    expect(all).not.toContain(sub);
    expect(all).not.toMatch(/a{20}/u);
  });
});

it('counts and handed-over list entries go after 400 days, and entries still waiting never', async () => {
  const old = NOW - ONE_WALLET_KEEP_MS - HOUR;
  await count(old - (old % HOUR), 'app_a', 'new', 1);
  await count(NOW - (NOW % HOUR), 'app_a', 'new', 1);
  const add = (id: string, copied: number | null): Promise<unknown> => env.DB.prepare("INSERT INTO one_wallet_unchecked (mark_id, scope_id, provider, sub, at, token_end_ms, copied_at) VALUES (?1, 's1', 'google', 'x', 1, 2, ?2)").bind(id.repeat(22), copied).run();
  await add('a', old);
  await add('b', NOW - HOUR);
  await add('c', null);
  await run();
  expect((await env.DB.prepare('SELECT hour_ms FROM one_wallet_hours').all()).results).toHaveLength(1);
  expect((await env.DB.prepare('SELECT mark_id FROM one_wallet_unchecked ORDER BY mark_id').all<{ mark_id: string }>()).results.map((r) => r.mark_id[0])).toEqual(['b', 'c']);
});
