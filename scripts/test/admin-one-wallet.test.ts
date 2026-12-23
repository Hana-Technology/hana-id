// admin one-wallet:* on real SQLite: the API's database with every migration, and the email issuer's two tables. What
// each command writes and refuses, how long `on` waits, and that a copy stopped anywhere is finished by running it again.
import type { DatabaseSync } from 'node:sqlite';
import { DatabaseSync as Sqlite } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { CLOSING_WAIT_MS, COPY_PAGE, OLD_SERVER_MS, type OneWalletDeps, READY_AFTER_MS, oneWalletComplete, oneWalletOff, oneWalletOn, oneWalletReport, oneWalletReset, oneWalletStatus } from '../lib/admin-one-wallet.ts';
import { signInOfScopeSql } from '../lib/admin-sign-in.ts';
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
  signerConfig: async () => ({ unrecorded_wallets: false }),
  now: () => clock,
  wait: async (ms) => {
    waits.push(ms);
    clock += ms;
  },
  log: (line) => out.push(line),
  actor: { id: 'cli:tester' },
  typeLine: () => Promise.reject(new Error('asked')),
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

  describe('the wallet directory', () => {
    const person = (n: number, o: { at?: number; provider?: string; sub?: string | null; status?: string; effective?: number | null } = {}): void => {
      const id = String(n).padStart(4, '0');
      api.prepare('INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, 1, 1)').run(`hu_${id.padStart(26, '0')}`, `u1_${id.padStart(22, '0')}`, id.padStart(8, '0'), 's1');
      api.prepare('INSERT INTO end_user_identities (scope_id, identity_key, user_id, provider, sub, role, status, effective_at, first_seen_at, observed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)').run('s1', id.padStart(64, '0'), `hu_${id.padStart(26, '0')}`, o.provider ?? 'google', o.sub === undefined ? `person${id}` : o.sub, 'root', o.status ?? 'active', o.effective ?? null, o.at ?? 1000 + n);
    };
    /** As the hourly job leaves its place after the row of person `n`. */
    const sentUpTo = (n: number): void => {
      const r = api.prepare('SELECT scope_id, identity_key, MAX(first_seen_at, COALESCE(effective_at, 0)) AS at FROM end_user_identities WHERE identity_key = ?').get(String(n).padStart(64, '0')) as { scope_id: string; identity_key: string; at: number };
      api.prepare('INSERT INTO one_wallet_import (id, scope_id, identity_key, row_at) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET identity_key = excluded.identity_key, row_at = excluded.row_at').run(r.scope_id, r.identity_key, r.at);
    };

    it('while older sign-ins are not all sent, the first on is refused, however long it was on report', async () => {
      for (let n = 0; n < 1500; n++) person(n);
      await oneWalletReport(M, YES, deps());
      clock += READY_AFTER_MS;
      await expect(oneWalletOn(M, YES, deps())).rejects.toThrow(/Too early: 1500 older sign-in\(s\)/u);
      sentUpTo(999);
      await expect(oneWalletOn(M, YES, deps())).rejects.toThrow(/Too early: 500 older/u);
      sentUpTo(1498);
      await expect(oneWalletOn(M, YES, deps())).rejects.toThrow(/Too early: 1 older/u);
      expect([state().state, changes()]).toEqual(['report', ['report off>report cli:tester because']]);
      expect(out.join('\n')).not.toContain('person0');
      sentUpTo(1499);
      expect(await oneWalletOn(M, YES, deps())).toBe(true);
    });

    it('a sign-in an old server let through in the first minutes counts too; later ones, which are marked, and rows nobody can send don’t', async () => {
      await oneWalletReport(M, YES, deps());
      person(1, { at: START + OLD_SERVER_MS });
      person(2, { sub: null });
      person(3, { provider: 'passkey', sub: 'f'.repeat(64) });
      person(4, { status: 'unlinked' });
      clock += READY_AFTER_MS;
      person(5, { at: START + OLD_SERVER_MS - 1 });
      await expect(oneWalletOn(M, YES, deps())).rejects.toThrow(/Too early: 1 older/u);
      await oneWalletStatus(M, 'local D1', deps());
      expect(out.join('\n')).toContain('not yet sent to the email service: 2; 1 of them must go before one-wallet:on');
      sentUpTo(5);
      expect(await oneWalletOn(M, YES, deps())).toBe(true);
    });

    it('after a reset everything has to go again; after an outage on off, nothing does', async () => {
      person(1);
      sentUpTo(1);
      await oneWalletReport(M, YES, deps());
      clock += READY_AFTER_MS;
      await oneWalletOn(M, YES, deps());
      person(2, { at: clock });
      await oneWalletOff(M, YES, deps());
      expect(await oneWalletOn(M, YES, deps())).toBe(true);
      await oneWalletReset(M, YES, deps());
      clock += READY_AFTER_MS;
      await expect(oneWalletOn(M, YES, deps())).rejects.toThrow(/Too early: 2 older/u);
    });
  });

  it('the contract must have recorded every wallet: refused otherwise, and when NEAR can’t say, each time', async () => {
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS;
    for (const config of [{ unrecorded_wallets: true }, {}, null, { unrecorded_wallets: 'false' }]) {
      await expect(oneWalletOn(M, YES, deps({ signerConfig: async () => config }))).rejects.toThrow(/unrecorded wallets/u);
    }
    await expect(oneWalletOn(M, YES, deps({ signerConfig: () => Promise.reject(new Error('https://rpc.example/key')) }))).rejects.toThrow(/^The contract’s get_config can’t be read on NEAR/u);
    expect(state().state).toBe('report');
    await oneWalletOn(M, YES, deps());
    await oneWalletOff(M, YES, deps());
    await expect(oneWalletOn(M, YES, deps({ signerConfig: async () => ({ unrecorded_wallets: true }) }))).rejects.toThrow(/unrecorded wallets/u);
  });

  it('… also when the command is run again because it stopped with the door closed', async () => {
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS;
    await expect(oneWalletOn(M, YES, deps({ wait: () => Promise.reject(new Error('stopped')) }))).rejects.toThrow('stopped');
    expect(state().state).toBe('closing');
    clock += CLOSING_WAIT_MS;
    await expect(oneWalletOn(M, YES, deps({ signerConfig: async () => ({ unrecorded_wallets: true }) }))).rejects.toThrow(/unrecorded wallets/u);
    await expect(oneWalletOn(M, YES, deps({ signerConfig: () => Promise.reject(new Error('down')) }))).rejects.toThrow(/can’t be read on NEAR/u);
    expect(state().state).toBe('closing');
    expect(await oneWalletOn(M, YES, deps())).toBe(true);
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

  it('the door is closed for the last minute’s list only: everything older is copied before', async () => {
    list(COPY_PAGE * 3);
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS;
    // The last minute: one of them is still being sent, and may yet be taken off the list again.
    list(2, 'google', clock - CLOSING_WAIT_MS + 1, 'late');
    const pages: string[] = [];
    const real = deps();
    const watched = deps({ issuer: async (s) => {
      if (s.startsWith('INSERT INTO wallet_marks')) pages.push(state().state);
      return real.issuer!(s);
    } });
    expect(await oneWalletOn(M, YES, watched)).toBe(true);
    expect(pages).toEqual(['report', 'report', 'report', 'closing']);
    expect(marks()).toHaveLength(COPY_PAGE * 3 + 2);
    expect(waits).toEqual([CLOSING_WAIT_MS]);
  });

  it('a copy that fails before the door is closed closes nothing; a reset meanwhile stops it', async () => {
    list(COPY_PAGE + 1);
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS;
    const real = deps();
    const losing = deps({ issuer: async (s) => (s.startsWith('INSERT INTO wallet_marks') ? [{ n: 2 }] : real.issuer!(s)) });
    await expect(oneWalletOn(M, YES, losing)).rejects.toThrow(/holds 2 of the 100 .*Run one-wallet:on again/u);
    expect(state().state).toBe('report');
    let reset = false;
    const meanwhile = deps({ issuer: async (s) => {
      const rows = await real.issuer!(s);
      if (!reset && s.startsWith('INSERT INTO wallet_marks')) {
        reset = true;
        clock += 1;
        await oneWalletReset(M, YES, deps());
      }
      return rows;
    } });
    await expect(oneWalletOn(M, YES, meanwhile)).rejects.toThrow(/changed meanwhile/u);
    expect(state()).toEqual({ state: 'closing', ready_at: null });
    expect(api.prepare('SELECT COUNT(*) AS n FROM one_wallet_unchecked WHERE copied_at IS NULL').get()).toEqual({ n: COPY_PAGE + 1 });
  });

  it('stopped half-way, at any step: the door stays closed, and the same command finishes without a second mark', async () => {
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS;
    list(COPY_PAGE * 2 + 1);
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
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS;
    list(3);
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

describe('off, reset and report from on: in production they ask for the environment’s name', () => {
  const PROD = { name: 'production' };
  const typing = (name: string, asked: string[] = []): OneWalletDeps => deps({ typeLine: async (prompt) => (asked.push(prompt), name) });

  it.each([['off', oneWalletOff], ['reset', oneWalletReset]] as const)('%s: nothing is written unless it is typed exactly, whatever --yes says', async (_name, command) => {
    await oneWalletReport(PROD, YES, deps());
    const before = changes();
    const asked: string[] = [];
    // A dry run asks nothing.
    expect(await command(PROD, { ...YES, yes: false }, typing('production', asked))).toBe(false);
    expect(asked).toEqual([]);
    for (const wrong of ['', 'y', 'yes', 'Production', 'sandbox-test']) await expect(command(PROD, YES, typing(wrong, asked)), wrong).rejects.toThrow(/nothing was written/u);
    await expect(command(PROD, YES, deps({ typeLine: () => Promise.reject(new Error('no terminal')) }))).rejects.toThrow('no terminal');
    expect([state().state, changes()]).toEqual(['report', before]);
    expect(asked[0]).toContain('production');
    expect(await command(PROD, YES, typing(' production\n', asked))).toBe(true);
    expect(changes()).toHaveLength(before.length + 1);
  });

  it('report while on stops the check as off does, so it asks too; a sandbox doesn’t', async () => {
    await turnOn();
    const before = changes();
    const asked: string[] = [];
    expect(await oneWalletReport(PROD, { ...YES, yes: false }, typing('production', asked))).toBe(false);
    expect(asked).toEqual([]);
    await expect(oneWalletReport(PROD, YES, typing('yes', asked))).rejects.toThrow(/nothing was written/u);
    expect([state().state, changes(), asked.length]).toEqual(['on', before, 1]);
    expect(await oneWalletReport(PROD, YES, typing('production'))).toBe(true);
    expect(state().state).toBe('report');
    expect(await oneWalletOn(M, YES, deps())).toBe(true);
    expect(await oneWalletReport(M, YES, deps())).toBe(true);
  });

  it('a sandbox asks nothing, and the other commands don’t ask in production', async () => {
    const never = deps({ typeLine: () => Promise.reject(new Error('asked')) });
    await oneWalletReport(PROD, YES, never);
    expect(await oneWalletOff(M, YES, never)).toBe(true);
    expect(await oneWalletReset(M, YES, never)).toBe(true);
    expect(await oneWalletReport(PROD, YES, never), 'from closing').toBe(true);
    clock += READY_AFTER_MS;
    expect(await oneWalletOn(PROD, YES, never)).toBe(true);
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

  it('a reset at any moment of a running `on` stands: that `on` stops, and the list goes to the email service again', async () => {
    const resetNow = async (): Promise<void> => {
      clock += 1;
      await oneWalletReset(M, YES, deps());
      clock += 1;
    };
    /** `on` with a reset right after the first statement that `when` picks. */
    const onWithReset = async (when: (s: string) => boolean): Promise<void> => {
      let done = false;
      const step = (f: (s: string) => Promise<Record<string, unknown>[]>) => async (s: string): Promise<Record<string, unknown>[]> => {
        const rows = await f(s);
        if (!done && when(s)) {
          done = true;
          await resetNow();
        }
        return rows;
      };
      await oneWalletOn(M, YES, deps({ api: step(deps().api), issuer: step(deps().issuer!) }));
    };
    // With nothing on the list, only the last write itself can notice.
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS;
    await expect(oneWalletOn(M, YES, deps({ wait: resetNow }))).rejects.toThrow(/changed meanwhile/u);
    expect(state()).toEqual({ state: 'closing', ready_at: null });
    list(2);
    await oneWalletReport(M, YES, deps());
    clock += READY_AFTER_MS;
    const cases: [string, () => Promise<unknown>][] = [
      ['while it waits its minute', () => oneWalletOn(M, YES, deps({ wait: async (ms) => { clock += ms; await resetNow(); } }))],
      ['right after it closed the door', () => onWithReset((s) => s.includes("'closing', 'cli:tester'") || (s.startsWith('INSERT INTO one_wallet_changes') && s.includes("'closing'")))],
      ['before a page is ticked off', () => onWithReset((s) => s.startsWith('INSERT INTO wallet_marks'))],
      ['after the last page', () => onWithReset((s) => s.startsWith('UPDATE one_wallet_unchecked'))],
    ];
    for (const [name, running] of cases) {
      await expect(running(), name).rejects.toThrow(/changed meanwhile/u);
      expect(state(), name).toEqual({ state: 'closing', ready_at: null });
      expect(api.prepare('SELECT COUNT(*) AS n FROM one_wallet_unchecked WHERE copied_at IS NULL').get(), name).toEqual({ n: 2 });
      await expect(oneWalletOn(M, YES, deps()), name).rejects.toThrow(/Too early/u);
      // Back to a switch that may be turned on, for the next one.
      clock += READY_AFTER_MS;
      await oneWalletReport(M, YES, deps());
    }
    expect(await oneWalletOn(M, YES, deps())).toBe(true);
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
    // Shown at 0 too, and explained.
    expect(text).toContain('would:unavailable: 0 / 0');
    expect(text).toMatch(/would:unavailable is how many new people `on` would turn away because the check had no answer in time/u);
    expect(text).toContain('not yet copied to the email service: 2');
    expect(text).toContain('report (off → report) by cli:tester: "because"');
    await turnOnFrom();
    expect(out.join('\n')).not.toContain('secretsub');
  });

  it("app:create marks a new scope as known to the check only while it is on, and never an existing scope", () => {
    const create = (n: number, scopeId: string, opts: { createScope: boolean; sharedWallet?: boolean; userIds?: 'app' }) => {
      const key = `pk_test_${'1'.repeat(20)}${n}`;
      const app = { id: `app_new${n}`, name: 'New', orgId: 'org_legacy', scopeId, environment: 'test' as const, keyId: `key_new${n}`, publishableKey: key, plan: 'free', loginMethods: 'google' as const, origins: [] };
      const siblings = String(run(api, signInOfScopeSql(scopeId))[0]!.methods);
      run(api, createAppWrite(app, { ...opts, siblings, now: clock, actor: { id: 'cli:tester' } as never, requestId: `cli_create${n}` }).statements.join(';\n'));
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
