// Migration 0062 (one wallet per person): the switch and its tables, two indexes on the wallet directory, and the kind
// `one_wallet` in `security_events`. Applied to a database at the migration before it holding a security event of every
// kind: every row and both indexes are kept and only the kind list grows; the switch is there, off, and stays; its
// change list can't be altered; the hourly job's reads by time use the new indexes. Applying it again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { SECURITY_EVENT_KINDS } from '@hana-id/console-core';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0062_one_wallet.sql';
const NEW_KIND = 'one_wallet';
const OLD_KINDS = SECURITY_EVENT_KINDS.filter((k) => k !== NEW_KIND);
type Obj = { type: string; name: string; tbl_name: string; sql: string | null };
const schema = async (): Promise<Map<string, Obj>> =>
  new Map((await db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results.map((r) => [r.name, r]));
const accepted = (sql: string, ...binds: unknown[]): Promise<boolean> =>
  db
    .prepare(sql)
    .bind(...binds)
    .run()
    .then(
      () => true,
      () => false,
    );
const events = async (): Promise<unknown[]> => (await db.prepare('SELECT * FROM security_events ORDER BY id').all()).results;
const event = (id: string, kind: string): Promise<boolean> => accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES (?1, 1, ?2, '{}')", id, kind);

let before: Map<string, Obj>;
let eventsBefore: unknown[];
let upTo: typeof env.TEST_MIGRATIONS;

beforeAll(async () => {
  const at = env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  expect(at).toBe(env.TEST_MIGRATIONS.filter((m) => m.name < FILE).length);
  upTo = env.TEST_MIGRATIONS.slice(0, at + 1);
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, at));
  for (const [i, k] of OLD_KINDS.entries()) expect(await event(`e${i}`, k), k).toBe(true);
  await db.prepare("UPDATE security_events SET notified_at = 5, org_id = 'o', app_id = 'a', scope_id = 's' WHERE id = 'e1'").run();
  expect(await event('x', NEW_KIND)).toBe(false);
  before = await schema();
  eventsBefore = await events();
  await applyD1Migrations(db, upTo);
});

describe('migration 0062_one_wallet', () => {
  it('keeps every security event and both indexes, and adds one kind', async () => {
    expect(eventsBefore).toHaveLength(OLD_KINDS.length);
    expect(await events()).toEqual(eventsBefore);
    const after = await schema();
    const was = before.get('security_events')!.sql!;
    expect(after.get('security_events')!.sql!.replace(`, '${NEW_KIND}'`, '')).toBe(was.replace('CREATE TABLE security_events (', 'CREATE TABLE "security_events" ('));
    for (const i of ['security_events_unnotified', 'security_events_kind_scope']) expect(after.get(i), i).toEqual(before.get(i));
    expect(await event('n', NEW_KIND)).toBe(true);
    expect(await event('m', 'one_wallets')).toBe(false);
    await db.prepare("DELETE FROM security_events WHERE id = 'n'").run();
  });

  it('changes nothing else: every other object is as it was, and only the new ones are added', async () => {
    const after = await schema();
    for (const [name, o] of before) if (name !== 'security_events') expect(after.get(name), name).toEqual(o);
    expect([...after.keys()].filter((n) => !before.has(n)).sort()).toEqual([
      'end_user_identities_effective',
      'end_user_identities_first_seen',
      'one_wallet',
      'one_wallet_changes',
      'one_wallet_changes_no_delete',
      'one_wallet_changes_no_update',
      'one_wallet_hours',
      'one_wallet_import',
      'one_wallet_no_delete',
      'one_wallet_scopes',
      'one_wallet_unchecked',
      'one_wallet_unchecked_waiting',
    ]);
  });

  it('the switch is one row, off, never first on; only the four states are taken and the row can’t be deleted', async () => {
    expect((await db.prepare('SELECT * FROM one_wallet').all()).results).toEqual([{ id: 1, state: 'off', changed_at: expect.any(Number) as number, changed_by: 'migration', ready_at: null }]);
    expect(await accepted("INSERT INTO one_wallet (id, state, changed_at, changed_by) VALUES (2, 'on', 1, 'x')")).toBe(false);
    for (const state of ['report', 'closing', 'on', 'off']) expect(await accepted('UPDATE one_wallet SET state = ?1 WHERE id = 1', state), state).toBe(true);
    expect(await accepted("UPDATE one_wallet SET state = 'ON' WHERE id = 1")).toBe(false);
    expect(await accepted('DELETE FROM one_wallet')).toBe(false);
  });

  it('a staff action’s line needs a reason and its own request, and never changes', async () => {
    const add = (request: string, reason = 'why'): Promise<boolean> => accepted("INSERT INTO one_wallet_changes (at, action, from_state, to_state, actor, reason, request_id) VALUES (1, 'report', 'off', 'report', 'me', ?2, ?1)", request, reason);
    expect(await add('r1')).toBe(true);
    expect(await add('r1')).toBe(false);
    expect(await add('r2', '')).toBe(false);
    expect(await accepted("UPDATE one_wallet_changes SET reason = 'other'")).toBe(false);
    expect(await accepted('DELETE FROM one_wallet_changes')).toBe(false);
  });

  it('lists Google and email sign-ins only, one per mark', async () => {
    const add = (mark: string, provider: string): Promise<boolean> => accepted("INSERT INTO one_wallet_unchecked (mark_id, scope_id, provider, sub, at, token_end_ms) VALUES (?1, 's', ?2, 'x', 1, 2)", mark, provider);
    expect(await add('a'.repeat(22), 'google')).toBe(true);
    expect(await add('a'.repeat(22), 'email')).toBe(false);
    expect(await add('b'.repeat(21), 'email')).toBe(false);
    expect(await add('b'.repeat(22), 'passkey')).toBe(false);
  });

  it('the wallet directory is read by time through an index', async () => {
    for (const [column, index] of [['first_seen_at', 'end_user_identities_first_seen'], ['effective_at', 'end_user_identities_effective']] as const) {
      const plan = (await db.prepare(`EXPLAIN QUERY PLAN SELECT scope_id FROM end_user_identities WHERE ${column} > 5`).all<{ detail: string }>()).results.map((r) => r.detail).join(' ');
      expect(plan).toContain(index);
    }
  });

  it('applying it again changes nothing', async () => {
    const now = await schema();
    await applyD1Migrations(db, upTo);
    expect(await schema()).toEqual(now);
  });
});
