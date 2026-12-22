// admin one-wallet:* on real SQLite: the API's database with every migration, and the email issuer's two tables. What
// each command writes and refuses, how long `on` waits, and that a copy stopped anywhere is finished by running it again.
import type { DatabaseSync } from 'node:sqlite';
import { DatabaseSync as Sqlite } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { CLOSING_WAIT_MS, COPY_PAGE, type OneWalletDeps, READY_AFTER_MS, oneWalletComplete, oneWalletOff, oneWalletOn, oneWalletReport, oneWalletReset, oneWalletStatus } from '../lib/admin-one-wallet.ts';
import { createAppWrite } from '../lib/admin-sql.ts';
import { newHotDb, seedHotApp } from './hot-db.ts';

const M = { name: 'sandbox-test' };
const MIN = 60_000;
const START = Date.UTC(2026, 11, 22, 6, 0);
const YES = { reason: 'because', yes: true, where: 'local D1' };

let api: DatabaseSync;
let issuer: DatabaseSync;
let clock: number;
let waits: number[];
let out: string[];
let ids: number;

/** Statements as one transaction, as D1 runs them; the rows of the last one. */
function run(db: DatabaseSync, statement: string): Record<string, unknown>[] {
  const parts = statement.split(/;\n/u);
  db.exec('BEGIN');
  try {
    let rows: Record<string, unknown>[] = [];
    for (const p of parts) rows = db.prepare(p).all() as Record<string, unknown>[];
    db.exec('COMMIT');
    return rows;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

const deps = (o: Partial<OneWalletDeps> = {}): OneWalletDeps => ({
  api: async (s) => run(api, s),
  issuer: async (s) => run(issuer, s),
  now: () => clock,
  wait: async (ms) => {
    waits.push(ms);
    clock += ms;
  },
  log: (line) => out.push(line),
  actor: { id: 'cli:tester' },
  newRequestId: () => `cli_${++ids}`,
  ...o,
});

const state = () => ({ ...(api.prepare('SELECT state, ready_at FROM one_wallet').get() as { state: string; ready_at: number | null }) });
const changes = () => (api.prepare('SELECT action, from_state, to_state, actor, reason FROM one_wallet_changes ORDER BY seq').all() as Record<string, unknown>[]).map((r) => `${r.action} ${r.from_state}>${r.to_state} ${r.actor} ${r.reason}`);
const list = (n: number, provider = 'google', at = clock, prefix = 'u') => {
  for (let i = 0; i < n; i++) api.prepare('INSERT INTO one_wallet_unchecked (mark_id, scope_id, provider, sub, at, token_end_ms) VALUES (?, ?, ?, ?, ?, ?)').run(`${prefix}${i}`.padEnd(22, '_'), 's1', provider, provider === 'google' ? `${prefix}${i}` : `e1.${prefix}${i}`, at, at + 1000);
};
const marks = () => issuer.prepare('SELECT * FROM wallet_marks ORDER BY sign_in').all() as Record<string, unknown>[];

beforeEach(() => {
  api = newHotDb();
  issuer = new Sqlite(':memory:');
  // The two tables of the issuer's migration 0007, as the command writes them.
  issuer.exec(`CREATE TABLE google_addresses (google_sub TEXT NOT NULL, email_sub TEXT NOT NULL, seen_ms INTEGER NOT NULL, PRIMARY KEY (google_sub, email_sub)) WITHOUT ROWID;
    CREATE TABLE wallet_marks (scope_id TEXT NOT NULL, sign_in TEXT NOT NULL CHECK (sign_in GLOB 'google:?*' OR sign_in GLOB 'email:e1.*'), mark_id TEXT NOT NULL CHECK (length(mark_id) = 22),
      how TEXT NOT NULL CHECK (how IN ('check', 'report', 'list', 'directory')), at_ms INTEGER NOT NULL, token_end_ms INTEGER NOT NULL, has_wallet INTEGER NOT NULL DEFAULT 0, no_address INTEGER NOT NULL DEFAULT 0,
      blocked_ms INTEGER, PRIMARY KEY (scope_id, sign_in, mark_id)) WITHOUT ROWID;`);
  clock = START;
  waits = [];
  out = [];
  ids = 0;
});

describe('report and off', () => {
  it('a dry run writes nothing; with --yes the change and one audit line; the same state again writes nothing', async () => {
    expect(await oneWalletReport(M, { ...YES, yes: false }, deps())).toBe(false);
    expect([state().state, changes()]).toEqual(['off', []]);
    expect(out.join('\n')).toContain('Dry run: one wallet per person in sandbox-test (local D1): off → report, reason: because');
    expect(await oneWalletReport(M, YES, deps())).toBe(true);
    expect(await oneWalletReport(M, YES, deps())).toBe(false);
    expect(await oneWalletOff(M, YES, deps())).toBe(true);
    expect(changes()).toEqual(['report off>report cli:tester because', 'off report>off cli:tester because']);
    expect(out.join('\n')).toContain('the Tech Lead’s yes');
  });

  it('a switch that moved between the read and the write is left alone', async () => {
    const d = deps();
    let n = 0;
    const moved = deps({
      api: async (s) => {
        if (s.startsWith('INSERT INTO one_wallet_changes') && n++ === 0) api.exec("UPDATE one_wallet SET state = 'closing'");
        return d.api(s);
      },
    });
    await expect(oneWalletReport(M, YES, moved)).rejects.toThrow(/nothing was written/u);
    expect([state().state, changes()]).toEqual(['closing', []]);
  });

  it('without the migration, or without the row, it says so', async () => {
    api = newHotDb({ before: '0062' });
    await expect(oneWalletStatus(M, 'x', deps())).rejects.toThrow(/lacks migration 0062/u);
    api = newHotDb();
    api.exec('DROP TRIGGER one_wallet_no_delete; DELETE FROM one_wallet');
    await expect(oneWalletReport(M, YES, deps())).rejects.toThrow(/has no row/u);
  });
});

describe('on', () => {
  it('the first time: refused from off, refused before 70 minutes of report, then on', async () => {
    await expect(oneWalletOn(M, YES, deps())).rejects.toThrow(/run one-wallet:report first/u);
    await oneWalletReport(M, YES, deps());
    clock = START + READY_AFTER_MS - 1;
    await expect(oneWalletOn(M, YES, deps())).rejects.toThrow(/Too early.*1 more to go/u);
    clock = START + READY_AFTER_MS;
    expect(await oneWalletOn(M, { ...YES, yes: false }, deps())).toBe(false);
    expect(state().state).toBe('report');
    expect(await oneWalletOn(M, YES, deps())).toBe(true);
    expect(waits).toEqual([CLOSING_WAIT_MS]);
    expect(state()).toEqual({ state: 'on', ready_at: clock });
    expect(changes().slice(1)).toEqual(['on report>closing cli:tester because', 'on closing>on cli:tester because']);
    expect(await oneWalletOn(M, YES, deps())).toBe(false);
  });

  it('time spent on off in between starts the 70 minutes again', async () => {
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS;
    await oneWalletOff(M, YES, deps());
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS - MIN;
    await expect(oneWalletOn(M, YES, deps())).rejects.toThrow(/Too early/u);
  });

  it('copies every listed sign-in, over several pages, with no_address where Google’s address is unknown, and never twice', async () => {
    issuer.exec("INSERT INTO google_addresses VALUES ('u0', 'e1.a', 1)");
    list(COPY_PAGE + 3);
    list(2, 'email', clock, 'm');
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS;
    await oneWalletOn(M, YES, deps());
    expect(marks()).toHaveLength(COPY_PAGE + 5);
    expect(marks().find((x) => x.sign_in === 'google:u0')).toMatchObject({ scope_id: 's1', how: 'list', at_ms: START, token_end_ms: START + 1000, has_wallet: 0, no_address: 0 });
    expect(marks().find((x) => x.sign_in === 'google:u1')).toMatchObject({ no_address: 1 });
    expect(marks().find((x) => x.sign_in === 'email:e1.m0')).toMatchObject({ no_address: 0 });
    // Off in an outage, one more listed, on again: only the new one is copied, and no 70 minutes are asked for.
    await oneWalletOff(M, YES, deps());
    issuer.exec("DELETE FROM wallet_marks WHERE sign_in = 'google:u0'");
    list(1, 'google', clock, 'z');
    const readyAt = state().ready_at;
    expect(await oneWalletOn(M, YES, deps())).toBe(true);
    expect(marks().filter((x) => x.sign_in === 'google:u0' || x.sign_in === 'google:z0').map((x) => x.sign_in)).toEqual(['google:z0']);
    expect(state().ready_at).toBe(readyAt);
  });

  it('stopped half-way, at any step: the door stays closed, and the same command finishes without a second mark', async () => {
    list(COPY_PAGE * 2 + 1);
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS;
    const real = deps();
    /** Fails the n-th statement after the door closed. */
    const failing = (n: number): OneWalletDeps => {
      let seen = 0;
      const step = (f: (s: string) => Promise<Record<string, unknown>[]>) => async (s: string): Promise<Record<string, unknown>[]> => {
        const closed = state().state === 'closing';
        const rows = await f(s);
        // After it ran: the write landed and the answer was lost.
        if (closed && ++seen === n) throw new Error('connection lost');
        return rows;
      };
      return deps({ api: step(real.api), issuer: step(real.issuer!) });
    };
    for (const n of [2, 3, 4, 5]) await expect(oneWalletOn(M, YES, failing(n)), String(n)).rejects.toThrow('connection lost');
    expect(state().state).toBe('closing');
    expect(await oneWalletOn(M, YES, deps())).toBe(true);
    expect(marks()).toHaveLength(COPY_PAGE * 2 + 1);
    expect(state().state).toBe('on');
  });

  it('a copy the email service doesn’t hold in full keeps the door closed', async () => {
    list(3);
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS;
    const real = deps();
    const losing = deps({ issuer: async (s) => {
      const rows = await real.issuer!(s);
      return s.startsWith('INSERT INTO wallet_marks') ? [{ n: 2 }] : rows;
    } });
    await expect(oneWalletOn(M, YES, losing)).rejects.toThrow(/holds 2 of the 3/u);
    expect(state().state).toBe('closing');
    expect(api.prepare('SELECT COUNT(*) AS n FROM one_wallet_unchecked WHERE copied_at IS NOT NULL').get()).toMatchObject({ n: 0 });
  });

  it('refused without an email issuer, or before its migration', async () => {
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS;
    await expect(oneWalletOn(M, YES, deps({ issuer: null }))).rejects.toThrow(/no emailIssuer/u);
    issuer = new Sqlite(':memory:');
    await expect(oneWalletOn(M, YES, deps())).rejects.toThrow(/lacks migration 0007/u);
    expect(state().state).toBe('report');
  });
});

async function turnOn(): Promise<void> {
  await oneWalletReport(M, YES, deps());
  clock += READY_AFTER_MS;
  await oneWalletOn(M, YES, deps());
}

describe('complete', () => {
  const complete = () => (api.prepare('SELECT scope_id, how FROM one_wallet_scopes').all() as object[]).map((r) => ({ ...r }));

  it('only while on, only a scope that exists, and only once', async () => {
    seedHotApp(api, { id: 'app_a', key: `pk_test_${'a'.repeat(20)}`, scope: 's1', firstSessionAt: null });
    await expect(oneWalletComplete(M, 's1', YES, deps())).rejects.toThrow(/Only while the check is on/u);
    await turnOn();
    await expect(oneWalletComplete(M, 's9', YES, deps())).rejects.toThrow(/No scope/u);
    await expect(oneWalletComplete(M, undefined, YES, deps())).rejects.toThrow(/--scope/u);
    expect(await oneWalletComplete(M, 's1', { ...YES, yes: false }, deps())).toBe(false);
    expect(complete()).toEqual([]);
    expect(await oneWalletComplete(M, 's1', YES, deps())).toBe(true);
    expect(complete()).toEqual([{ scope_id: 's1', how: 'staff' }]);
    expect(api.prepare("SELECT scope_id FROM one_wallet_changes WHERE action = 'complete'").get()).toMatchObject({ scope_id: 's1' });
    expect(await oneWalletComplete(M, 's1', YES, deps())).toBe(false);
  });

  it('refused with any sign of use: a first session, a vault share, a session marker, an identity count, a directory row, a mark', async () => {
    await turnOn();
    seedHotApp(api, { id: 'app_a', key: `pk_test_${'a'.repeat(20)}`, scope: 's1', firstSessionAt: null });
    api.exec('PRAGMA foreign_keys = OFF');
    const columns = (table: string): string[] => (api.prepare(`PRAGMA table_info(${table})`).all() as { name: string; notnull: number; dflt_value: unknown }[]).filter((c) => c.notnull && c.dflt_value === null).map((c) => c.name);
    const insert = (table: string, values: Record<string, unknown>): void => {
      const names = [...new Set([...columns(table), ...Object.keys(values)])];
      api.exec('PRAGMA ignore_check_constraints = ON');
      api.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((n) => (values[n] ?? 1) as never));
      api.exec('PRAGMA ignore_check_constraints = OFF');
    };
    const signs: [string, () => void, () => void][] = [
      ['first session', () => api.exec("UPDATE scopes SET first_session_at = 5 WHERE scope_id = 's1'"), () => api.exec("UPDATE scopes SET first_session_at = NULL WHERE scope_id = 's1'")],
      ...(['vault_shares', 'session_markers', 'identity_usage'] as const).map((t): [string, () => void, () => void] => [t, () => insert(t, { app_id: 'app_a' }), () => api.exec(`DELETE FROM ${t}`)]),
      ['end_user_identities', () => insert('end_user_identities', { scope_id: 's1' }), () => api.exec('DELETE FROM end_user_identities')],
      ['a mark', () => issuer.exec(`INSERT INTO wallet_marks (scope_id, sign_in, mark_id, how, at_ms, token_end_ms) VALUES ('s1', 'google:x', '${'q'.repeat(22)}', 'check', 1, 1)`), () => issuer.exec('DELETE FROM wallet_marks')],
    ];
    for (const [name, add, remove] of signs) {
      add();
      await expect(oneWalletComplete(M, 's1', YES, deps()), name).rejects.toThrow(/has been used/u);
      remove();
    }
    expect(complete()).toEqual([]);
    // A sign that appears between the read and the write stops the write itself.
    const real = deps();
    const racing = deps({ api: async (s) => {
      if (s.startsWith('INSERT INTO one_wallet_changes')) api.exec("UPDATE scopes SET first_session_at = 5 WHERE scope_id = 's1'");
      return real.api(s);
    } });
    await expect(oneWalletComplete(M, 's1', YES, racing)).rejects.toThrow(/nothing was written/u);
    expect(complete()).toEqual([]);
  });
});

describe('reset and status', () => {
  it('reset closes the door, forgets complete scopes, the import’s place and what was copied, and asks for 70 minutes again', async () => {
    list(2);
    await turnOn();
    api.exec("INSERT INTO one_wallet_scopes VALUES ('s1', 1, 'created'); INSERT INTO one_wallet_import VALUES (1, 's1', 'k', 5)");
    expect(await oneWalletReset(M, { ...YES, yes: false }, deps())).toBe(false);
    expect(state().state).toBe('on');
    expect(await oneWalletReset(M, YES, deps())).toBe(true);
    expect(state()).toEqual({ state: 'closing', ready_at: null });
    const count = (sql: string): unknown => (api.prepare(sql).get() as { n: number }).n;
    expect([count('SELECT COUNT(*) AS n FROM one_wallet_scopes'), count('SELECT COUNT(*) AS n FROM one_wallet_import'), count('SELECT COUNT(*) AS n FROM one_wallet_unchecked WHERE copied_at IS NULL')]).toEqual([0, 0, 2]);
    clock += READY_AFTER_MS - 1;
    await expect(oneWalletOn(M, YES, deps())).rejects.toThrow(/Too early/u);
    // Again while closing: the 70 minutes start over.
    await oneWalletReset(M, YES, deps());
    clock += READY_AFTER_MS - 1;
    await expect(oneWalletOn(M, YES, deps())).rejects.toThrow(/Too early/u);
    clock += 1;
    // The email service was restored without its marks: the list goes to it once more.
    issuer.exec('DELETE FROM wallet_marks');
    waits = [];
    expect(await oneWalletOn(M, YES, deps())).toBe(true);
    expect(waits).toEqual([]);
    expect(marks()).toHaveLength(2);
  });

  it('status prints the switch, the counts of today and of 7 days and the last changes, and never a sign-in', async () => {
    list(2, 'google', clock, 'secretsub');
    await oneWalletReport(M, YES, deps());
    const hour = clock - (clock % 3_600_000);
    for (const [h, metric, n] of [[hour, 'new', 3], [hour - 86_400_000, 'new', 4], [hour - 8 * 86_400_000, 'new', 9], [hour, 'would:has_wallet', 1]] as const) api.prepare('INSERT INTO one_wallet_hours VALUES (?, ?, ?, ?)').run(h, 'app_a', metric, n);
    await oneWalletStatus(M, 'local D1', deps());
    const text = out.join('\n');
    expect(text).toContain('one wallet per person in sandbox-test (local D1): report');
    expect(text).toContain('new: 3 / 7');
    expect(text).toContain('would:has_wallet: 1 / 1');
    expect(text).toContain('not yet copied to the email service: 2');
    expect(text).toContain('report (off → report) by cli:tester: "because"');
    await turnOnFrom();
    expect(out.join('\n')).not.toContain('secretsub');
  });

  it("app:create marks a new scope as known to the check only while it is on, and never an existing scope", () => {
    const create = (n: number, scopeId: string, opts: { createScope: boolean; sharedWallet?: boolean; userIds?: 'app' }) => {
      const key = `pk_test_${'1'.repeat(20)}${n}`;
      const app = { id: `app_new${n}`, name: 'New', orgId: 'org_legacy', scopeId, environment: 'test' as const, keyId: `key_new${n}`, publishableKey: key, plan: 'free', origins: [] };
      run(api, createAppWrite(app, { ...opts, now: clock, actor: { id: 'cli:tester' } as never, requestId: `cli_create${n}` }).statements.join(';\n'));
    };
    const known = () => (api.prepare('SELECT scope_id, how FROM one_wallet_scopes ORDER BY scope_id').all() as { scope_id: string; how: string }[]).map((r) => `${r.scope_id} ${r.how}`);
    ['off', 'report', 'closing'].forEach((st, i) => {
      api.prepare('UPDATE one_wallet SET state = ?').run(st);
      create(i, `snew${i}`, { createScope: true });
    });
    expect(known()).toEqual([]);
    api.prepare("UPDATE one_wallet SET state = 'on'").run();
    create(3, 'snew3', { createScope: true });
    create(4, 'snew4', { createScope: true, sharedWallet: true, userIds: 'app' });
    create(5, 'snew0', { createScope: false });
    expect(known()).toEqual(['snew3 created', 'snew4 created']);
  });
});

async function turnOnFrom(): Promise<void> {
  clock += READY_AFTER_MS;
  await oneWalletOn(M, YES, deps());
}
