// admin.ts passkey:stop:list, passkey:stop:set and passkey:stop:clear (docs/passkey-spec.md "Before the switch goes
// on" line 4; docs/operations.md "Passkey brakes") against a real SQLite database with every apps/api migration, so
// each write passes migration 0039's CHECKs, and against the API's OWN test of a stop (the statement of
// `passkeyStopped`, read from apps/api/src/passkey/limits.ts), so "stopped" here is what the API refuses on.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { repoRoot } from '@hana-id/env';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CLEAR_REACH,
  LOCAL_ONLY,
  NO_STOPS_TABLE,
  type PasskeyStopDeps,
  STOP_CHANGED,
  NO_HISTORY_LINE,
  REASON_REQUIRED,
  REASON_TOO_LONG,
  REASON_UNSAFE,
  STOP_NOT_WRITTEN,
  STOP_REACH,
  STOP_REASON_MAX,
  STOP_SET_CHANGED,
  clearStopSql,
  clearStopWrite,
  describeStop,
  passkeyStopClear,
  passkeyStopList,
  passkeyStopSet,
  setStopSql,
  setStopWrite,
  stopInForce,
  stopReason,
} from '../lib/admin-passkey.ts';
import { CliError, parseCli } from '../lib/cli.ts';
import { d1Of, newHotDb, seedHotApp } from './hot-db.ts';

const NOW = Date.UTC(2026, 11, 9, 12);
const HOUR = 3_600_000;
const WHERE = 'local D1 test';
/** Fixture publishable keys (public by design; low-entropy so they read as fixtures). */
const fixtureKey = (word: string) => `pk_test_${word.repeat(6)}`;
const KEY_A = fixtureKey('Aaa');
const KEY_B = fixtureKey('Bbb');

/** The API's own statement (apps/api/src/passkey/limits.ts `passkeyStopped`), with its two binds. */
const API_STOPPED_SQL = /'(SELECT 1 AS ok FROM passkey_relay_stops WHERE app_id = \?1 AND \(expires_at IS NULL OR expires_at > \?2\))'/u.exec(
  readFileSync(join(repoRoot, 'apps', 'api', 'src', 'passkey', 'limits.ts'), 'utf8'),
)?.[1];

interface H {
  db: DatabaseSync;
  out: string[];
  now: number;
  /** Runs just before a statement that starts with this word reaches the database (a write by someone else). */
  before: { word: string; run: () => void } | null;
  deps: PasskeyStopDeps;
}
let h: H;
let requests = 0;

function harness(db: DatabaseSync): H {
  const run = d1Of(db);
  const state = { db, out: [] as string[], now: NOW, before: null } as H;
  state.deps = {
    d1: (statement) => {
      if (state.before && statement.startsWith(state.before.word)) {
        const { run: between } = state.before;
        state.before = null;
        between();
      }
      return run(statement);
    },
    now: () => state.now,
    log: (line) => state.out.push(line),
    // The deployed database, unless a test says local.
    remote: true,
    actor: { id: 'cli:tester' },
    newRequestId: () => `cli_req_${++requests}`,
  };
  return state;
}

beforeEach(() => {
  const db = newHotDb();
  seedHotApp(db, { id: 'app_a', key: KEY_A, scope: 's1', name: 'Alpha' });
  seedHotApp(db, { id: 'app_b', key: KEY_B, scope: 's2', name: 'Beta' });
  h = harness(db);
});

const REASON = 'The contract refused proofs we accepted, cause not yet known';
const SET_WORDS = `Journear paused passkey sign-in for this app. Other ways to sign in still work. Reason: ${REASON}`;
const CLEARED_WORDS = `Journear turned passkey sign-in back on for this app. Reason: ${REASON}`;
const WILL_READ = (words: string) => `The partner will read this in the app's history: "${words}"`;
const NOW_READS = (words: string) => `Written to the app's history, where the partner reads it: "${words}"`;
const bare = (argv: string[]) => parseCli(argv, { strings: ['app', 'reason'], booleans: ['yes'] });
/** A command line with the reason every write needs (a test of the reason itself uses `bare`). */
const args = (argv: string[]) => bare([...argv, '--reason', REASON]);
const history = () =>
  (h.db.prepare("SELECT at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, actor_sub, request_id FROM app_changes WHERE kind != 'migration.baseline' ORDER BY seq").all() as Record<string, unknown>[]).map((r) => ({ ...r }));
const out = () => h.out.join('\n');
const rows = () => h.db.prepare('SELECT app_id, stopped_at, mismatches, expires_at FROM passkey_relay_stops ORDER BY app_id').all() as { app_id: string; stopped_at: number; mismatches: number; expires_at: number | null }[];
/** What the API answers for the app at `now`: its own statement on this database. */
const apiStopped = (appId: string, now = h.now): boolean => h.db.prepare(API_STOPPED_SQL!).get(appId, now) !== undefined;
/** An automatic stop as the API writes one (limits.ts `recordPasskeyMismatch`): 5 refusals, an end an hour ahead. */
const automatic = (appId: string, stoppedAt: number) => h.db.prepare('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches, expires_at) VALUES (?, ?, 5, ?)').run(appId, stoppedAt, stoppedAt + HOUR);
const ledgerRows = () => (h.db.prepare("SELECT COUNT(*) AS n FROM app_changes WHERE kind != 'migration.baseline'").get() as { n: number }).n;

describe('the API’s test of a stop', () => {
  it('is the statement this file runs', () => {
    expect(API_STOPPED_SQL).toBe('SELECT 1 AS ok FROM passkey_relay_stops WHERE app_id = ?1 AND (expires_at IS NULL OR expires_at > ?2)');
  });

  it('stopInForce agrees with it at every edge', () => {
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    automatic('app_b', NOW - HOUR + 10);
    const [a, b] = rows();
    for (const now of [NOW - 1, NOW, NOW + 9, NOW + 10, NOW + 11, NOW + 10 * HOUR]) {
      expect([stopInForce(a!, now), stopInForce(b!, now)], String(now - NOW)).toEqual([apiStopped('app_a', now), apiStopped('app_b', now)]);
    }
    // A person's stop holds at any time; an automatic one up to, and not at, its end.
    expect([stopInForce(b!, NOW + 9), stopInForce(b!, NOW + 10), stopInForce(a!, NOW + 1000 * HOUR)]).toEqual([true, false, true]);
  });
});

describe('passkey:stop:set', () => {
  it('is a dry run without --yes: it says what it would do and writes nothing', () => {
    expect(passkeyStopSet(args(['--app', 'app_a']), WHERE, h.deps)).toBe(false);
    expect(rows()).toEqual([]);
    expect(apiStopped('app_a')).toBe(false);
    expect(h.out).toEqual(['Dry run: app_a "Alpha" (local D1 test): passkey sign-in not stopped → stopped by a person, until it is cleared', WILL_READ(SET_WORDS), 'Run again with --yes to write it.']);
    expect(ledgerRows()).toBe(0);
  });

  it('with --yes writes a person’s stop, which the API refuses on from then, for that app only', () => {
    expect(passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toBe(true);
    expect(rows()).toEqual([{ app_id: 'app_a', stopped_at: NOW, mismatches: 0, expires_at: null }]);
    expect([apiStopped('app_a'), apiStopped('app_a', NOW + 1000 * HOUR), apiStopped('app_b')]).toEqual([true, true, false]);
    expect(h.out).toEqual([
      '2026-12-09T12:00:00.000Z app_a "Alpha" (local D1 test): passkey sign-in not stopped → stopped by a person, until it is cleared',
      NOW_READS(SET_WORDS),
      `${STOP_REACH} Clear it with passkey:stop:clear once the cause is known.`,
    ]);
    // One line in the app's history (D1005): the kind, the reason alone as its detail, the staff CLI as its actor.
    expect(history()).toEqual([
      { at: NOW, org_id: 'org_legacy', app_id: 'app_a', scope_id: 's1', kind: 'passkey.stop_set', detail_json: JSON.stringify({ reason: REASON }), actor_kind: 'hana', actor_id: 'cli:tester', actor_sub: null, request_id: `cli_req_${requests}` },
    ]);
  });

  it('takes the app by its publishable key too', () => {
    expect(passkeyStopSet(args(['--app', KEY_B, '--yes']), WHERE, h.deps)).toBe(true);
    expect(rows().map((r) => r.app_id)).toEqual(['app_b']);
  });

  it('does not write a person’s stop twice: the first one’s time stays', () => {
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    h.now = NOW + 5 * HOUR;
    h.out.length = 0;
    expect(passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toBe(false);
    expect(rows()).toEqual([{ app_id: 'app_a', stopped_at: NOW, mismatches: 0, expires_at: null }]);
    expect(h.out).toEqual(['app_a "Alpha": already stopped by a person since 2026-12-09T12:00:00.000Z, until it is cleared; nothing written (local D1 test)']);
    // And no second line in the history.
    expect(ledgerRows()).toBe(1);
  });

  it('puts a person’s stop in place of an automatic one, live or ended', () => {
    automatic('app_a', NOW - 10 * 60_000); // live: ends in 50 minutes
    automatic('app_b', NOW - 3 * HOUR); // ended two hours ago
    expect([apiStopped('app_a'), apiStopped('app_b')]).toEqual([true, false]);
    expect(passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toBe(true);
    expect(passkeyStopSet(args(['--app', 'app_b', '--yes']), WHERE, h.deps)).toBe(true);
    expect(rows()).toEqual([
      { app_id: 'app_a', stopped_at: NOW, mismatches: 0, expires_at: null },
      { app_id: 'app_b', stopped_at: NOW, mismatches: 0, expires_at: null },
    ]);
    // Neither lifts by itself any more.
    expect([apiStopped('app_a', NOW + 2 * HOUR), apiStopped('app_b', NOW + 2 * HOUR)]).toEqual([true, true]);
    expect(out()).toContain('passkey sign-in stopped automatically since 2026-12-09T11:50:00.000Z (5 refused proofs), lifts by itself at 2026-12-09T12:50:00.000Z → stopped by a person, until it is cleared');
    expect(out()).toContain('passkey sign-in not stopped: an automatic stop of 2026-12-09T09:00:00.000Z (5 refused proofs) ended at 2026-12-09T10:00:00.000Z → stopped by a person, until it is cleared');
  });

  it('refuses an app that does not exist or is deleted, and a call with no --app, writing nothing', () => {
    expect(() => passkeyStopSet(args(['--app', 'app_zzz', '--yes']), WHERE, h.deps)).toThrow('No app app_zzz');
    // A value is data, never SQL: a quote in it names no app and runs nothing.
    expect(() => passkeyStopSet(args(['--app', "app_a' OR '1'='1", '--yes']), WHERE, h.deps)).toThrow('No app');
    h.db.exec("UPDATE apps SET deleted_at = 1 WHERE id = 'app_b'");
    expect(() => passkeyStopSet(args(['--app', 'app_b', '--yes']), WHERE, h.deps)).toThrow('App app_b is deleted');
    expect(() => passkeyStopSet(args(['--yes']), WHERE, h.deps)).toThrow(CliError);
    expect(rows()).toEqual([]);
    expect(ledgerRows()).toBe(0);
  });

  it('fails loudly when the row does not come back as written', () => {
    const real = h.deps.d1;
    // The write answers "committed" but the stop read back is not the one written: absent, then not a person's.
    h.deps.d1 = (statement) => (statement.startsWith('INSERT') ? [{ committed: 1 }] : real(statement));
    expect(() => passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toThrow(STOP_NOT_WRITTEN);
    automatic('app_a', NOW);
    expect(() => passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toThrow(STOP_NOT_WRITTEN);
    expect(h.out).toEqual([]);
  });

  it('writes the stop and its history line together or not at all', () => {
    // Another operator's stop lands between this command's read and its write: neither row of this command is written.
    h.before = { word: 'INSERT', run: () => h.db.prepare('INSERT INTO passkey_relay_stops (app_id, stopped_at) VALUES (?, ?)').run('app_a', NOW - 5) };
    expect(() => passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toThrow(STOP_SET_CHANGED);
    expect(rows()).toEqual([{ app_id: 'app_a', stopped_at: NOW - 5, mismatches: 0, expires_at: null }]);
    expect(ledgerRows()).toBe(0);
    // The app is deleted in between: the same.
    h.before = { word: 'INSERT', run: () => h.db.exec("UPDATE apps SET deleted_at = 1 WHERE id = 'app_b'") };
    expect(() => passkeyStopSet(args(['--app', 'app_b', '--yes']), WHERE, h.deps)).toThrow(STOP_SET_CHANGED);
    expect(rows().map((r) => r.app_id)).toEqual(['app_a']);
    expect(ledgerRows()).toBe(0);
    expect(h.out).toEqual([]);
    // The history row cannot be written (a request id already used: the ledger's UNIQUE): the stop is not written either.
    h.db.exec('DELETE FROM passkey_relay_stops');
    h.db.exec("UPDATE apps SET deleted_at = NULL WHERE id = 'app_b'");
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    const used = `cli_req_${requests}`;
    h.deps.newRequestId = () => used;
    expect(() => passkeyStopSet(args(['--app', 'app_b', '--yes']), WHERE, h.deps)).toThrow();
    expect(rows().map((r) => r.app_id)).toEqual(['app_a']);
    expect(ledgerRows()).toBe(1);
  });

  it('the one command is the history row, then the stop only if that row is there, then the read of the row', () => {
    expect(setStopWrite({ now: 5, app: { id: "a'b", org_id: 'o', scope_id: 's' }, reason: "it's; DROP", actor: { id: 'cli:x' }, requestId: 'r1' })).toBe(
      [
        `INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id) SELECT 5, 'o', 'a''b', 's', 'passkey.stop_set', '{"reason":"it''s; DROP"}', 'hana', 'cli:x', 'r1' WHERE EXISTS (SELECT 1 FROM apps WHERE id = 'a''b' AND deleted_at IS NULL) AND NOT EXISTS (SELECT 1 FROM passkey_relay_stops WHERE app_id = 'a''b' AND expires_at IS NULL)`,
        "INSERT INTO passkey_relay_stops (app_id, stopped_at) SELECT 'a''b', 5 WHERE EXISTS (SELECT 1 FROM app_changes WHERE request_id = 'r1') ON CONFLICT (app_id) DO UPDATE SET stopped_at = excluded.stopped_at, mismatches = 0, expires_at = NULL",
        "SELECT COUNT(*) AS committed FROM app_changes WHERE request_id = 'r1';",
      ].join(';\n'),
    );
  });

  describe('--reason', () => {
    const both = [passkeyStopSet, passkeyStopClear] as const;

    it('is required, and refused when empty or only spaces, before anything is read or written', () => {
      automatic('app_b', NOW - 60_000);
      for (const run of both) {
        for (const argv of [['--app', 'app_b', '--yes'], ['--app', 'app_b', '--reason', '', '--yes'], ['--app', 'app_b', '--reason', ' \t\n ', '--yes']]) {
          let thrown: unknown;
          try {
            run(bare(argv), WHERE, h.deps);
          } catch (e) {
            thrown = e;
          }
          expect(thrown, argv.join(' ')).toBeInstanceOf(CliError);
          expect((thrown as Error).message).toBe(REASON_REQUIRED);
        }
      }
      expect(REASON_REQUIRED).toContain('the partner reads it');
      expect(rows()).toEqual([{ app_id: 'app_b', stopped_at: NOW - 60_000, mismatches: 5, expires_at: NOW - 60_000 + HOUR }]);
      expect(ledgerRows()).toBe(0);
      expect(h.out).toEqual([]);
    });

    it('takes 200 characters and refuses 201, counted as characters', () => {
      expect(STOP_REASON_MAX).toBe(200);
      expect(stopReason('é'.repeat(200))).toBe('é'.repeat(200));
      expect(stopReason('😀'.repeat(200))).toBe('😀'.repeat(200));
      expect(() => stopReason('a'.repeat(201))).toThrow(REASON_TOO_LONG);
      for (const run of both) expect(() => run(bare(['--app', 'app_a', '--reason', 'a'.repeat(201), '--yes']), WHERE, h.deps)).toThrow(CliError);
      // The spaces around it are not part of it, for the bound or for what is stored.
      expect(stopReason(`  ${'a'.repeat(200)}  `)).toBe('a'.repeat(200));
      expect(rows()).toEqual([]);
      expect(ledgerRows()).toBe(0);
    });

    it('does not judge its words, stores it as typed, and it is data, never SQL', () => {
      const typed = `it's "odd"; DROP TABLE app_changes; -- <b>שלום</b> 你好, a: b · c`;
      expect(passkeyStopSet(bare(['--app', 'app_a', '--reason', `  ${typed} `, '--yes']), WHERE, h.deps)).toBe(true);
      expect(history().map((r) => JSON.parse(String(r.detail_json)))).toEqual([{ reason: typed }]);
      expect(out()).toContain(`Reason: ${typed}"`);
      expect(passkeyStopClear(bare(['--app', 'app_a', '--reason', 'x', '--yes']), WHERE, h.deps)).toBe(true);
      expect(history().map((r) => [r.kind, JSON.parse(String(r.detail_json))])).toEqual([['passkey.stop_set', { reason: typed }], ['passkey.stop_cleared', { reason: 'x' }]]);
    });

    // The partner's console and email show it: nothing that can break a line, hide text or reorder it gets in.
    it.each([
      ['a line break', 'first\nsecond'],
      ['a carriage return', 'a\rb'],
      ['a tab', 'a\tb'],
      ['an escape', 'a\u001b[2Jb'],
      ['a NUL', 'a\u0000b'],
      ['a bidi override', 'a\u202eb'],
      ['a bidi isolate', 'a\u2066b'],
      ['a zero-width space', 'a\u200bb'],
      ['a zero-width joiner', 'a\u200db'],
      ['a line separator', 'a\u2028b'],
      ['a byte-order mark', 'a\ufeffb'],
      ['a private-use character', 'a\ue000b'],
    ])('refuses %s, writing nothing', (_name, reason) => {
      for (const run of both) {
        let thrown: unknown;
        try {
          run(bare(['--app', 'app_a', '--reason', reason, '--yes']), WHERE, h.deps);
        } catch (e) {
          thrown = e;
        }
        expect(thrown).toBeInstanceOf(CliError);
        expect((thrown as Error).message).toBe(REASON_UNSAFE);
      }
      expect(rows()).toEqual([]);
      expect(ledgerRows()).toBe(0);
      expect(h.out).toEqual([]);
    });

    it('stores it NFC-normalised, and counts its length after that', () => {
      // "e" with a combining acute is one character once normalised.
      expect(stopReason('cafe\u0301')).toBe('caf\u00e9');
      expect(stopReason('e\u0301'.repeat(200))).toBe('\u00e9'.repeat(200));
      expect(passkeyStopSet(bare(['--app', 'app_a', '--reason', 'cafe\u0301', '--yes']), WHERE, h.deps)).toBe(true);
      expect(JSON.parse(String(history()[0]!.detail_json))).toEqual({ reason: 'caf\u00e9' });
    });
  });

  it('writes the statement operations.md gave for a hand-typed stop, with the app and the time as values', () => {
    expect(setStopSql("a'b", 5)).toBe(
      "INSERT INTO passkey_relay_stops (app_id, stopped_at) VALUES ('a''b', 5) ON CONFLICT (app_id) DO UPDATE SET stopped_at = excluded.stopped_at, mismatches = 0, expires_at = NULL RETURNING app_id, stopped_at, mismatches, expires_at",
    );
  });
});

describe('passkey:stop:clear', () => {
  it('says so when there is nothing to clear', () => {
    expect(passkeyStopClear(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toBe(false);
    expect(h.out).toEqual(['app_a "Alpha": no passkey relay stop; nothing to clear (local D1 test)']);
  });

  it('is a dry run without --yes', () => {
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    h.out.length = 0;
    expect(passkeyStopClear(args(['--app', 'app_a']), WHERE, h.deps)).toBe(false);
    expect(apiStopped('app_a')).toBe(true);
    expect(h.out).toEqual(['Dry run: app_a "Alpha" (local D1 test): passkey sign-in stopped by a person since 2026-12-09T12:00:00.000Z, until it is cleared → not stopped', WILL_READ(CLEARED_WORDS), 'Run again with --yes to clear it.']);
    expect(ledgerRows()).toBe(1);
  });

  it('with --yes clears a person’s stop and leaves every other app’s', () => {
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    passkeyStopSet(args(['--app', 'app_b', '--yes']), WHERE, h.deps);
    h.now = NOW + HOUR;
    h.out.length = 0;
    expect(passkeyStopClear(args(['--app', KEY_A, '--yes']), WHERE, h.deps)).toBe(true);
    expect(rows().map((r) => r.app_id)).toEqual(['app_b']);
    expect([apiStopped('app_a'), apiStopped('app_b')]).toEqual([false, true]);
    expect(h.out).toEqual([
      '2026-12-09T13:00:00.000Z app_a "Alpha" (local D1 test): passkey sign-in stopped by a person since 2026-12-09T12:00:00.000Z, until it is cleared → not stopped',
      NOW_READS(CLEARED_WORDS),
      `${CLEAR_REACH} An automatic stop can be written again if the contract goes on refusing proofs the API accepted.`,
    ]);
    // The two stops' lines, then this clearing's: its own kind, reason, time and request id.
    expect(history().map((r) => [r.kind, r.app_id, r.at])).toEqual([['passkey.stop_set', 'app_a', NOW], ['passkey.stop_set', 'app_b', NOW], ['passkey.stop_cleared', 'app_a', NOW + HOUR]]);
    expect(history()[2]).toEqual({ at: NOW + HOUR, org_id: 'org_legacy', app_id: 'app_a', scope_id: 's1', kind: 'passkey.stop_cleared', detail_json: JSON.stringify({ reason: REASON }), actor_kind: 'hana', actor_id: 'cli:tester', actor_sub: null, request_id: `cli_req_${requests}` });
  });

  it('clears an automatic stop too, live or ended', () => {
    automatic('app_a', NOW - 10 * 60_000);
    automatic('app_b', NOW - 3 * HOUR);
    expect(passkeyStopClear(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toBe(true);
    expect(passkeyStopClear(args(['--app', 'app_b', '--yes']), WHERE, h.deps)).toBe(true);
    expect(rows()).toEqual([]);
    // The live one was switched back on, and the history says so. The ended one was not in force: clearing it
    // switched nothing back on, so it leaves no line, and the command says that.
    expect(history().map((r) => [r.kind, r.app_id])).toEqual([['passkey.stop_cleared', 'app_a']]);
    expect(h.out.filter((l) => l === NO_HISTORY_LINE)).toHaveLength(1);
    expect(h.out[1]).toBe(NOW_READS(CLEARED_WORDS));
  });

  it('says in the dry run whether a line will be written', () => {
    automatic('app_b', NOW - 3 * HOUR);
    expect(passkeyStopClear(args(['--app', 'app_b']), WHERE, h.deps)).toBe(false);
    expect(h.out[1]).toBe(NO_HISTORY_LINE);
  });

  it('the one command is the history row while that very stop is there, then its DELETE only if the row is there', () => {
    expect(clearStopWrite({ now: 7, app: { id: 'a', org_id: 'o', scope_id: 's' }, reason: 'why', actor: { id: 'cli:x' }, requestId: 'r2' }, { app_id: 'a', stopped_at: 5, mismatches: 5, expires_at: 9 })).toBe(
      [
        `INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id) SELECT 7, 'o', 'a', 's', 'passkey.stop_cleared', '{"reason":"why"}', 'hana', 'cli:x', 'r2' WHERE EXISTS (SELECT 1 FROM passkey_relay_stops WHERE app_id = 'a' AND stopped_at = 5 AND expires_at = 9)`,
        "DELETE FROM passkey_relay_stops WHERE app_id = 'a' AND stopped_at = 5 AND expires_at = 9 AND EXISTS (SELECT 1 FROM app_changes WHERE request_id = 'r2')",
        "SELECT COUNT(*) AS committed FROM app_changes WHERE request_id = 'r2';",
      ].join(';\n'),
    );
  });

  it('clears only the stop it showed: one written in between stays, and the command says nothing was cleared', () => {
    automatic('app_a', NOW - 3 * HOUR); // ended
    // Between this command's read and its DELETE the API writes a new automatic stop (or an operator a person's).
    h.before = { word: 'DELETE', run: () => h.db.prepare('UPDATE passkey_relay_stops SET stopped_at = ?, expires_at = ? WHERE app_id = ?').run(NOW, NOW + HOUR, 'app_a') };
    expect(() => passkeyStopClear(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toThrow(STOP_CHANGED);
    expect(rows()).toEqual([{ app_id: 'app_a', stopped_at: NOW, mismatches: 5, expires_at: NOW + HOUR }]);
    expect(apiStopped('app_a')).toBe(true);
    expect(h.out).toEqual([]);

    // The same when only the time differs: a person's stop that another operator cleared and wrote again.
    h.db.exec('DELETE FROM passkey_relay_stops');
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    h.out.length = 0;
    // (A stop in force is cleared by the command that starts with its history row.)
    h.before = { word: 'INSERT', run: () => h.db.prepare('UPDATE passkey_relay_stops SET stopped_at = ? WHERE app_id = ?').run(NOW + 1, 'app_a') };
    expect(() => passkeyStopClear(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toThrow(STOP_CHANGED);
    expect(rows()).toEqual([{ app_id: 'app_a', stopped_at: NOW + 1, mismatches: 0, expires_at: null }]);
    expect(h.out).toEqual([]);
    // Nothing cleared, so no "turned back on" line: only the stop's own.
    expect(history().map((r) => r.kind)).toEqual(['passkey.stop_set']);

    // The same when a person's stop was written over a live automatic one in between (only `expires_at` and the time differ)…
    h.db.exec('DELETE FROM passkey_relay_stops');
    automatic('app_a', NOW - 60_000);
    h.before = { word: 'INSERT', run: () => h.db.prepare('UPDATE passkey_relay_stops SET expires_at = NULL, mismatches = 0 WHERE app_id = ?').run('app_a') };
    expect(() => passkeyStopClear(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toThrow(STOP_CHANGED);
    expect(rows()).toEqual([{ app_id: 'app_a', stopped_at: NOW - 60_000, mismatches: 0, expires_at: null }]);
    // …and when an automatic one of the same instant took a person's place (cannot happen through the API; the
    // statement holds all the same).
    h.before = { word: 'INSERT', run: () => h.db.prepare('UPDATE passkey_relay_stops SET expires_at = ?, mismatches = 5 WHERE app_id = ?').run(NOW + HOUR, 'app_a') };
    expect(() => passkeyStopClear(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toThrow(STOP_CHANGED);
    expect(rows()).toHaveLength(1);
    expect(history().map((r) => r.kind)).toEqual(['passkey.stop_set']);
  });

  it('names the row by its app, its time and its end', () => {
    expect(clearStopSql({ app_id: "a'b", stopped_at: 5, mismatches: 0, expires_at: null })).toBe("DELETE FROM passkey_relay_stops WHERE app_id = 'a''b' AND stopped_at = 5 AND expires_at IS NULL RETURNING app_id");
    expect(clearStopSql({ app_id: 'a', stopped_at: 5, mismatches: 5, expires_at: 9 })).toBe("DELETE FROM passkey_relay_stops WHERE app_id = 'a' AND stopped_at = 5 AND expires_at = 9 RETURNING app_id");
  });

  it('refuses an app that does not exist', () => {
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    expect(() => passkeyStopClear(args(['--app', 'app_zzz', '--yes']), WHERE, h.deps)).toThrow('No app app_zzz');
    expect(rows()).toHaveLength(1);
  });

  // An app is deleted softly (its row stays, and with it its stop): a stop written before the deletion must still be
  // clearable, or it would sit in the list for good.
  it('clears the stop of an app deleted since, which set still refuses', () => {
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    h.db.exec("UPDATE apps SET deleted_at = 1 WHERE id = 'app_a'");
    h.out.length = 0;
    expect(() => passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toThrow('App app_a is deleted');
    expect(passkeyStopClear(args(['--app', 'app_a']), WHERE, h.deps)).toBe(false);
    expect(h.out[0]).toBe('Dry run: app_a "Alpha" (deleted app) (local D1 test): passkey sign-in stopped by a person since 2026-12-09T12:00:00.000Z, until it is cleared → not stopped');
    expect(h.out[1]).toBe(NO_HISTORY_LINE);
    expect(passkeyStopClear(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toBe(true);
    expect(rows()).toEqual([]);
    // A deleted app has no sign-ins: clearing its left-over stop turns nothing back on and writes no line.
    expect(history().map((r) => r.kind)).toEqual(['passkey.stop_set']);
  });
});

describe('passkey:stop:list', () => {
  it('says when there are none', () => {
    expect(passkeyStopList(WHERE, h.deps)).toEqual([]);
    expect(h.out).toEqual(['No passkey relay stops (local D1 test).']);
  });

  it('shows every row, whose it is and whether it holds, the newest first, and changes nothing', () => {
    automatic('app_b', NOW - 3 * HOUR);
    h.now = NOW - HOUR;
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    h.now = NOW;
    h.out.length = 0;
    const before = rows();
    expect(passkeyStopList(WHERE, h.deps).map((r) => r.app_id)).toEqual(['app_a']);
    expect(h.out).toEqual([
      'app_a "Alpha": stopped by a person since 2026-12-09T11:00:00.000Z, until it is cleared',
      'app_b "Beta": not stopped: an automatic stop of 2026-12-09T09:00:00.000Z (5 refused proofs) ended at 2026-12-09T10:00:00.000Z',
      '1 in force of 2 (local D1 test). Read only: nothing was changed.',
    ]);
    expect(rows()).toEqual(before);
    // A live automatic stop counts as in force.
    h.db.exec('DELETE FROM passkey_relay_stops');
    automatic('app_b', NOW - 60_000);
    h.out.length = 0;
    expect(passkeyStopList(WHERE, h.deps).map((r) => r.app_id)).toEqual(['app_b']);
    expect(h.out[0]).toBe('app_b "Beta": stopped automatically since 2026-12-09T11:59:00.000Z (5 refused proofs), lifts by itself at 2026-12-09T12:59:00.000Z');
  });

  it('marks the stop of a deleted app, does not count it as in force, and says how to clear it', () => {
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    passkeyStopSet(args(['--app', 'app_b', '--yes']), WHERE, h.deps);
    h.db.exec("UPDATE apps SET deleted_at = 1 WHERE id = 'app_a'");
    h.out.length = 0;
    expect(passkeyStopList(WHERE, h.deps).map((r) => r.app_id)).toEqual(['app_b']);
    expect(h.out).toEqual([
      'app_a "Alpha" (deleted app): stopped by a person since 2026-12-09T12:00:00.000Z, until it is cleared',
      'app_b "Beta": stopped by a person since 2026-12-09T12:00:00.000Z, until it is cleared',
      '1 in force of 2, 1 of a deleted app (left over: clear with passkey:stop:clear) (local D1 test). Read only: nothing was changed.',
    ]);
  });

  it('prints an app’s name safely', () => {
    h.db.prepare('UPDATE apps SET name = ? WHERE id = ?').run('Al\u202Epha', 'app_a');
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    h.out.length = 0;
    passkeyStopList(WHERE, h.deps);
    expect(out()).not.toContain('\u202E');
    expect(h.out[0]).toContain('app_a "Al\\u{202e}pha"');
    // The write commands too, in a dry run and in a write.
    h.out.length = 0;
    passkeyStopClear(args(['--app', 'app_a']), WHERE, h.deps);
    passkeyStopClear(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    passkeyStopSet(args(['--app', 'app_a']), WHERE, h.deps);
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    expect(out()).not.toContain('\u202E');
    expect(h.out.filter((l) => l.includes('app_a "Al\\u{202e}pha"'))).toHaveLength(5);
  });

  it('describes one refused proof in the singular', () => {
    expect(describeStop({ app_id: 'a', stopped_at: NOW, mismatches: 1, expires_at: NOW + HOUR }, NOW)).toContain('(1 refused proof)');
  });
});

describe('against the local database (no --remote)', () => {
  // The deployed API never reads a developer's local D1: a stop written there stops nothing, and the output must not
  // say "from the next request every passkey sign-in answers 503".
  beforeEach(() => {
    h.deps.remote = false;
  });

  it('set says that nothing deployed is affected, in the dry run and after the write, and never the 503 sentence', () => {
    passkeyStopSet(args(['--app', 'app_a']), WHERE, h.deps);
    expect(h.out[3]).toBe(LOCAL_ONLY);
    h.out.length = 0;
    expect(passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toBe(true);
    expect(h.out).toEqual(['2026-12-09T12:00:00.000Z app_a "Alpha" (local D1 test): passkey sign-in not stopped → stopped by a person, until it is cleared', NOW_READS(SET_WORDS), LOCAL_ONLY]);
    expect(out()).not.toContain('From the next request');
    expect(LOCAL_ONLY).toContain('the deployed API is not affected');
    expect(LOCAL_ONLY).toContain('--remote');
  });

  it('clear says the same', () => {
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    h.out.length = 0;
    passkeyStopClear(args(['--app', 'app_a']), WHERE, h.deps);
    expect(h.out[3]).toBe(LOCAL_ONLY);
    h.out.length = 0;
    expect(passkeyStopClear(args(['--app', 'app_a', '--yes']), WHERE, h.deps)).toBe(true);
    expect(h.out[2]).toBe(LOCAL_ONLY);
    expect(out()).not.toContain('From the next request');
  });

  it('list says which database it read', () => {
    passkeyStopList(WHERE, h.deps);
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    h.out.length = 0;
    passkeyStopList(WHERE, h.deps);
    expect(h.out[h.out.length - 1]).toBe('This is the LOCAL database: the deployed one is read with --remote.');
  });

  it('against the deployed database none of the local sentences is printed', () => {
    h.deps.remote = true;
    passkeyStopSet(args(['--app', 'app_a']), WHERE, h.deps);
    passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    passkeyStopList(WHERE, h.deps);
    passkeyStopClear(args(['--app', 'app_a']), WHERE, h.deps);
    passkeyStopClear(args(['--app', 'app_a', '--yes']), WHERE, h.deps);
    expect(out()).not.toContain('LOCAL');
  });
});

describe('a database before migration 0039', () => {
  it('each command says to apply it, and nothing else', () => {
    const old = harness(newHotDb({ before: '0039' }));
    seedHotApp(old.db, { id: 'app_a', key: KEY_A, scope: 's1' });
    for (const run of [() => passkeyStopList(WHERE, old.deps), () => passkeyStopSet(args(['--app', 'app_a', '--yes']), WHERE, old.deps), () => passkeyStopClear(args(['--app', 'app_a', '--yes']), WHERE, old.deps)]) {
      let thrown: unknown;
      try {
        run();
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(CliError);
      expect((thrown as Error).message).toBe(NO_STOPS_TABLE);
    }
    expect(old.out).toEqual([]);
  });
});

describe('admin.ts', () => {
  const source = readFileSync(join(repoRoot, 'scripts', 'admin.ts'), 'utf8');
  it('the usage text says the reason is required, that the partner reads it, and in which words', () => {
    const usage = source.split('const USAGE = `')[1]!.split('`;')[0]!.replace(/\s+/gu, ' ');
    expect(usage).toContain('passkey:stop:set --app <app id | publishable key> --reason "<why>" [--yes]');
    expect(usage).toContain('passkey:stop:clear --app <app id | publishable key> --reason "<why>" [--yes]');
    expect(usage).toContain('--reason is required (one line, 1 to 200 characters) and THE PARTNER READS IT, as typed');
    expect(usage).toContain(`"${SET_WORDS.replace(REASON, '<why>')}"`);
    expect(usage).toContain(`"${CLEARED_WORDS.replace(REASON, '<why>')}"`);
  });
  it.each(['passkey:stop:list', 'passkey:stop:set', 'passkey:stop:clear'])('%s is a command, has a case and is in the usage text', (command) => {
    expect(source.split('const COMMANDS = [')[1]!.split('] as const')[0]).toContain(`'${command}'`);
    expect(source).toContain(`case '${command}':`);
    expect(source.split('const USAGE = `')[1]!.split('`;')[0]).toContain(command);
  });
});
