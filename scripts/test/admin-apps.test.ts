// admin.ts app:create, app:origins:add/remove, app:suspend/resume, app:list and app:changes:announce (docs/batch-c-spec.md
// §CLI) against a real SQLite database with every apps/api migration (0006 included), so each write also passes or is
// refused by the migrations' CHECKs and triggers. The rows they leave are the ones the API's gate reads
// (apps/api/test/guarded.test.ts covers the gate on rows of this shape).
import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_IDLE_TTL_MS, DEFAULT_SESSION_TTL_MS, type SignInScope } from '@hana-id/console-core';
import { loadEnv } from '@hana-id/env';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type AppCmdDeps,
  appChangesAnnounce,
  appCreate,
  appList,
  appOriginsAdd,
  appOriginsRemove,
  appSuspension,
  cliActor,
  cliIds,
  findApp,
  appOriginsPark,
  appOriginsUnpark,
  REQUIRED_HOT_DB,
  REQUIRED_HOT_DB_ANNOUNCE,
  requireC3ApiFor,
  STALE_WRITE,
  withRehearsalD1,
  suspensionBits,
} from '../lib/admin-apps.ts';
import { addOriginsWrite, announceWrite, removeOriginsWrite, suspensionWrite, writeCommand } from '../lib/admin-sql.ts';
import { parseCli } from '../lib/cli.ts';
import { d1Of, newHotDb, seedHotApp, testIds } from './hot-db.ts';

const NOW = Date.UTC(2026, 10, 2, 9);
// sandbox-dev without its dashboard blocks: an env with no admin Worker, where app:changes:announce stands in for
// the acknowledged notice (sandbox-dev itself has one since M4; see the refusal test).
const { console: _console, files: _files, admin: _admin, usage: _usage, email: _email, ownerGrantDelayMs: _ownerGrant, ...sandbox } = loadEnv('sandbox-dev');
const DELAY = sandbox.appChangeDelayMs;
const SPEC = { strings: ['org', 'name', 'scope', 'environment', 'plan', 'app'], multiple: ['origin'], booleans: ['shared-wallet', 'email-only'] };
/** Fixture publishable keys (public by design; low-entropy so they read as fixtures). */
const fixtureKey = (word: string) => `pk_test_${word.repeat(6)}`;
const APP_KEY = fixtureKey('App');
const OLD_KEY = fixtureKey('Old');
const OTHER_KEY = fixtureKey('Oth');
const REVOKED_KEY = fixtureKey('Rev');

interface H {
  db: DatabaseSync;
  out: string[];
  now: number;
  onChain: Set<string>;
  /** A scope's clients, shared login and waiting changes; one with a Google client by default. */
  scopes: Record<string, SignInScope>;
  apiChecks: number;
  deps: AppCmdDeps;
}
let h: H;

beforeEach(() => {
  const db = newHotDb();
  const state = { db, out: [] as string[], now: NOW, onChain: new Set(['s1', 's7', 's8', 'global']), scopes: {}, apiChecks: 0 } as H;
  state.deps = {
    d1: d1Of(db),
    scopeOnChain: async (s) => (state.onChain.has(s) ? (state.scopes[s] ?? { clients: [['google', 'web.apps.googleusercontent.com']], allow_shared: false, pending: [] }) : null),
    now: () => state.now,
    log: (l) => state.out.push(l),
    actor: { id: 'cli:tester' },
    ids: testIds(),
    requireC3Api: async () => {
      state.apiChecks++;
    },
  };
  h = state;
});

const out = () => h.out.join('\n');
const args = (argv: string[]) => parseCli(argv, SPEC);
const create = (argv: string[], m = sandbox) => appCreate(m, args(argv), 'local D1 test', h.deps);
const origins = (appId: string) => h.db.prepare('SELECT origin, active_from, change_id FROM app_origins WHERE app_id = ? ORDER BY origin').all(appId);
const change = (id: string) => h.db.prepare('SELECT id, kind, origin, status, waiver, notified_at, active_from, proposed_by_kind, proposed_by, cancelled_by, ended_at FROM guarded_changes WHERE id = ?').get(id);
const ledger = (appId: string) =>
  (h.db.prepare("SELECT kind, detail_json, actor_kind, actor_id FROM app_changes WHERE app_id = ? AND kind != 'migration.baseline' ORDER BY seq").all(appId) as { kind: string; detail_json: string; actor_kind: string; actor_id: string }[]).map(
    (r) => ({ ...r, detail: JSON.parse(r.detail_json) as Record<string, unknown> }),
  );
/** The gate's origin predicate (apps/api/src/apps.ts getAppByKey): the origins in force at `now`. */
const inForce = (appId: string, now: number) => (h.db.prepare('SELECT origin FROM app_origins WHERE app_id = ? AND active_from <= ? ORDER BY origin').all(appId, now) as { origin: string }[]).map((r) => r.origin);

describe('app:create --shared-wallet (D915 after PR 145’s review)', () => {
  const mark = (scope: string) => (h.db.prepare('SELECT app_user_ids FROM scopes WHERE scope_id = ?').get(scope) as { app_user_ids: number } | undefined)?.app_user_ids;

  it('a new test scope is created marked, with the mark’s own ledger row; its app shares the wallet', async () => {
    await create(['--org', 'org_legacy', '--name', 'Partner', '--scope', 's7', '--environment', 'test', '--shared-wallet']);
    expect(mark('s7')).toBe(1);
    const rows = h.db.prepare("SELECT kind, app_id, detail_json, request_id FROM app_changes WHERE scope_id = 's7' ORDER BY seq").all() as { kind: string; app_id: string | null; detail_json: string; request_id: string }[];
    expect(rows.map((r) => [r.kind, r.app_id])).toEqual([
      ['scope.app_user_ids', null],
      ['app.created', 'app_1'],
    ]);
    expect(JSON.parse(rows[0]!.detail_json)).toEqual({ appUserIds: 1, apps: ['app_1'], atCreate: true });
    expect(rows[0]!.request_id).toBe(`${rows[1]!.request_id}:mark`);
    expect(JSON.parse(rows[1]!.detail_json)).toMatchObject({ appUserIds: true });
    expect(out()).toContain('shared by several partners’ apps: no auto-approve');
  });

  it('on an existing scope only when it is already marked; never for a live scope; not on a D1 without migration 0026', async () => {
    seedHotApp(h.db, { id: 'app_old', key: OLD_KEY, scope: 's1' });
    await expect(create(['--org', 'org_legacy', '--name', 'W', '--scope', 's1', '--shared-wallet'])).rejects.toThrow('exists and isn\'t marked as shared');
    h.db.prepare("UPDATE scopes SET app_user_ids = 1 WHERE scope_id = 's1'").run();
    await create(['--org', 'org_legacy', '--name', 'W', '--scope', 's1', '--shared-wallet']);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM app_changes WHERE kind = 'scope.app_user_ids'").get()).toEqual({ n: 0 });
    await expect(create(['--org', 'org_legacy', '--name', 'L', '--scope', 's8', '--environment', 'live', '--shared-wallet'])).rejects.toThrow('Only a test scope can be marked as shared');
    expect(mark('s8')).toBeUndefined();
    h.db = newHotDb({ before: '0026' });
    h.deps.d1 = d1Of(h.db);
    await expect(create(['--org', 'org_legacy', '--name', 'P', '--scope', 's8', '--environment', 'test', '--shared-wallet'])).rejects.toThrow('needs migration 0026');
    // Without the flag, a new scope is unmarked as before (on a D1 with 0026).
    h.db = newHotDb();
    h.deps.d1 = d1Of(h.db);
    await create(['--org', 'org_legacy', '--name', 'P', '--scope', 's8', '--environment', 'test', '--origin', 'https://p.example.com']);
    expect(mark('s8')).toBe(0);
  });
});

describe('four eyes on a shared wallet (D931, D917): the CLI adds no staff web address there', () => {
  it('app:create with origins on a scope marked as shared (new or existing), app:origins:add on such an app or a platform-created one, and the announce of one: refused, nothing written', async () => {
    await expect(create(['--org', 'org_legacy', '--name', 'Partner', '--scope', 's7', '--environment', 'test', '--origin', 'https://p.example.com', '--shared-wallet'])).rejects.toThrow(/waits for a second person \(four eyes\): add it in the admin portal/u);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM apps WHERE name = 'Partner'").get()).toEqual({ n: 0 });
    seedHotApp(h.db, { id: 'app_old', key: OLD_KEY, scope: 's1' });
    h.db.prepare("UPDATE scopes SET app_user_ids = 1 WHERE scope_id = 's1'").run();
    await expect(create(['--org', 'org_legacy', '--name', 'Second', '--scope', 's1', '--origin', 'https://p.example.com'])).rejects.toThrow(/four eyes/u);
    const before = h.db.prepare('SELECT COUNT(*) AS n FROM guarded_changes').get();
    await expect(appOriginsAdd(sandbox, args(['--app', 'app_old', '--origin', 'https://p.example.com']), 'local D1 test', h.deps)).rejects.toThrow(/four eyes/u);
    // A platform-created app on a plain scope too.
    h.db.exec("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at) VALUES ('s2', 'org_legacy', 'test', 1, 0, 0)");
    h.db.exec(`INSERT INTO apps (id, name, scope_id, org_id, publishable_key, status, plan, created_at, origins_version, created_by_kind) VALUES ('app_pl', 'Pl', 's2', 'org_legacy', '${APP_KEY}', 'active', 'free', 0, 0, 'platform')`);
    await expect(appOriginsAdd(sandbox, args(['--app', 'app_pl', '--origin', 'https://p.example.com']), 'local D1 test', h.deps)).rejects.toThrow(/four eyes/u);
    // On a shared wallet the app is created with no web address; a plain scope still needs one.
    await create(['--org', 'org_legacy', '--name', 'Bare', '--scope', 's1']);
    await expect(create(['--org', 'org_legacy', '--name', 'Plain', '--scope', 's8', '--environment', 'test'])).rejects.toThrow('At least one --origin is required');
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM guarded_changes').get()).toEqual(before);
    // A staff web address under four eyes (written by AdminRpc, with its wait) is never announced by the CLI.
    h.db.exec(`INSERT INTO staff_origin_waits (change_id, app_id, origin, proposed_by, proposer_email_key, min_delay_ms, at) VALUES ('gc_sp', 'app_old', 'https://sp.example.com', 'staff-1', 'staff@hana.example', 86400000, ${NOW})`);
    h.db.exec(`INSERT INTO guarded_changes (id, app_id, kind, origin, status, proposed_by_kind, proposed_by, proposed_at, request_id) VALUES ('gc_sp', 'app_old', 'origin_add', 'https://sp.example.com', 'pending', 'hana', 'staff-1', ${NOW}, 'r_sp')`);
    await expect(appChangesAnnounce(sandbox, 'gc_sp', 'local D1 test', h.deps)).rejects.toThrow(/waits for a second person/u);
    expect(change('gc_sp')).toMatchObject({ notified_at: null, active_from: null });
  });
});

describe('app:create: the app’s User ID mode (D919, migration 0030)', () => {
  const mode = (id: string) => (h.db.prepare('SELECT user_ids FROM apps WHERE id = ?').get(id) as { user_ids: string } | undefined)?.user_ids;

  it("follows the scope's mark at the write: 'app' on a marked scope (new or existing), 'scope' otherwise; the log says so", async () => {
    await create(['--org', 'org_legacy', '--name', 'Plain', '--scope', 's8', '--environment', 'test', '--origin', 'https://p.example.com']);
    expect(mode('app_1')).toBe('scope');
    expect(out()).not.toContain('its own User IDs');
    await create(['--org', 'org_legacy', '--name', 'Partner', '--scope', 's7', '--environment', 'test', '--shared-wallet']);
    expect(mode('app_2')).toBe('app');
    expect(out()).toContain('its own User IDs');
    seedHotApp(h.db, { id: 'app_old', key: OLD_KEY, scope: 's1' });
    h.db.prepare("UPDATE scopes SET app_user_ids = 1 WHERE scope_id = 's1'").run();
    await create(['--org', 'org_legacy', '--name', 'Second', '--scope', 's1', '--shared-wallet']);
    expect(mode('app_3')).toBe('app');
    // The app of before keeps its mode.
    expect(mode('app_old')).toBe('scope');
  });

  it('records the mode in the ledger’s app.created row, and a mark set between the read and the write creates nothing', async () => {
    await create(['--org', 'org_legacy', '--name', 'Partner', '--scope', 's7', '--environment', 'test', '--shared-wallet']);
    expect(ledger('app_1')[0]!.detail).toMatchObject({ userIds: 'app', appUserIds: true });
    seedHotApp(h.db, { id: 'app_old', key: OLD_KEY, scope: 's1' });
    await create(['--org', 'org_legacy', '--name', 'Plain', '--scope', 's1', '--origin', 'https://p.example.com']);
    expect(ledger('app_2')[0]!.detail).toMatchObject({ userIds: 'scope' });
    // The scope is marked after the plan read (the write's first statement here): the write inserts no app.
    const d1 = h.deps.d1;
    h.deps.d1 = (command: string) => {
      if (/INSERT INTO apps/u.test(command)) h.db.prepare("UPDATE scopes SET app_user_ids = 1 WHERE scope_id = 's1'").run();
      return d1(command);
    };
    await expect(create(['--org', 'org_legacy', '--name', 'Raced', '--scope', 's1', '--origin', 'https://p.example.com'])).rejects.toThrow();
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM apps WHERE name = 'Raced'").get()).toEqual({ n: 0 });
  });

  it('on a D1 without 0030 the app is created as before, with no mode to write', async () => {
    h.db = newHotDb({ before: '0030' });
    h.deps.d1 = d1Of(h.db);
    await create(['--org', 'org_legacy', '--name', 'Old', '--scope', 's8', '--environment', 'test', '--origin', 'https://p.example.com']);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM apps WHERE id = 'app_1'").get()).toEqual({ n: 1 });
    expect(out()).not.toContain('its own User IDs');
    // D967: this older form names the session limits too (their columns are migration 0003's).
    expect(h.db.prepare("SELECT session_ttl_ms, idle_ttl_ms FROM apps WHERE id = 'app_1'").get()).toEqual({ session_ttl_ms: 85_800_000, idle_ttl_ms: 85_800_000 });
  });
});

describe('app:create', () => {
  it('on a new scope: needs --org and --environment, writes the scope, the app, its key by environment, origins as proposals with the no_session waiver', async () => {
    await expect(create(['--name', 'W', '--scope', 's7', '--origin', 'https://w.example.com'])).rejects.toThrow('--org is required');
    await expect(create(['--org', 'org_other', '--name', 'W', '--scope', 's7', '--origin', 'https://w.example.com'])).rejects.toThrow('until the console database exists');
    await expect(create(['--org', 'org_legacy', '--name', 'W', '--scope', 's7', '--origin', 'https://w.example.com'])).rejects.toThrow('pass --environment test|live');
    await create(['--org', 'org_legacy', '--name', 'Wallet', '--scope', 's7', '--environment', 'live', '--origin', 'https://W.example.com', '--origin', 'https://w2.example.com']);
    expect(h.db.prepare("SELECT org_id, environment, first_session_at, created_at, assigned_at FROM scopes WHERE scope_id = 's7'").get()).toEqual({ org_id: 'org_legacy', environment: 'live', first_session_at: null, created_at: NOW, assigned_at: NOW });
    expect(h.db.prepare("SELECT id, org_id, scope_id, publishable_key, status, suspended_by, origins_version FROM apps WHERE id = 'app_1'").get()).toEqual({
      id: 'app_1',
      org_id: 'org_legacy',
      scope_id: 's7',
      publishable_key: 'pk_live_PkPkPkPkPkPkPkPk1',
      status: 'active',
      suspended_by: 0,
      origins_version: 1,
    });
    // D967: the app's session limits are the shared defaults (23 h 50 min, used or not), named by the insert.
    expect(h.db.prepare("SELECT session_ttl_ms, idle_ttl_ms FROM apps WHERE id = 'app_1'").get()).toEqual({ session_ttl_ms: DEFAULT_SESSION_TTL_MS, idle_ttl_ms: DEFAULT_IDLE_TTL_MS });
    expect([DEFAULT_SESSION_TTL_MS, DEFAULT_IDLE_TTL_MS]).toEqual([85_800_000, 85_800_000]);
    expect(h.db.prepare("SELECT id, key, created_by, revoked_at FROM app_keys WHERE app_id = 'app_1'").all()).toEqual([{ id: 'key_1', key: 'pk_live_PkPkPkPkPkPkPkPk1', created_by: 'cli:tester', revoked_at: null }]);
    expect(origins('app_1')).toEqual([
      { origin: 'https://w.example.com', active_from: null, change_id: 'gc_1' },
      { origin: 'https://w2.example.com', active_from: null, change_id: 'gc_2' },
    ]);
    expect(change('gc_1')).toMatchObject({ kind: 'origin_add', status: 'pending', waiver: 'no_session', proposed_by_kind: 'hana', proposed_by: 'cli:tester', notified_at: null });
    expect(ledger('app_1')).toMatchObject([{ kind: 'app.created', actor_kind: 'hana', actor_id: 'cli:tester', detail: { scopeCreated: true, waiver: 'no_session', environment: 'live' } }]);
    expect(out()).toContain('app:changes:announce gc_1 (nobody is emailed)');
    // Not in force for the gate until announced.
    expect(inForce('app_1', NOW + 10 * DELAY)).toEqual([]);
  });

  it('on an existing scope: its environment, its org, no waiver, and refused within appChangeDelayMs of its assignment', async () => {
    seedHotApp(h.db, { id: 'app_old', key: OLD_KEY, scope: 's1', assignedAt: NOW - DELAY + 1 });
    await expect(create(['--org', 'org_legacy', '--name', 'W', '--scope', 's1', '--origin', 'https://w.example.com'])).rejects.toThrow('staff proposals on it are refused until');
    h.now = NOW + 1;
    await expect(create(['--org', 'org_legacy', '--name', 'W', '--scope', 's1', '--environment', 'live', '--origin', 'https://w.example.com'])).rejects.toThrow('is a test scope');
    await create(['--org', 'org_legacy', '--name', 'W', '--scope', 's1', '--origin', 'https://w.example.com']);
    expect(h.db.prepare("SELECT publishable_key FROM apps WHERE id = 'app_1'").get()).toEqual({ publishable_key: 'pk_test_PkPkPkPkPkPkPkPk1' });
    expect(change('gc_1')).toMatchObject({ waiver: null });
    expect(ledger('app_1')[0]!.detail).toMatchObject({ scopeCreated: false, waiver: null });
  });

  it('refuses a scope of another org, an unregistered scope, an unknown plan, bad origins, more than 20', async () => {
    seedHotApp(h.db, { id: 'app_o', key: OTHER_KEY, scope: 's8', orgId: 'org_other' });
    await expect(create(['--org', 'org_legacy', '--name', 'W', '--scope', 's8', '--origin', 'https://w.example.com'])).rejects.toThrow('belongs to org_other');
    await expect(create(['--org', 'org_legacy', '--name', 'W', '--scope', 's99', '--environment', 'test', '--origin', 'https://w.example.com'])).rejects.toThrow('is not registered');
    await expect(create(['--org', 'org_legacy', '--name', 'W', '--scope', 's7', '--environment', 'test', '--plan', 'gold', '--origin', 'https://w.example.com'])).rejects.toThrow('No plan "gold"');
    await expect(create(['--org', 'org_legacy', '--name', 'W', '--scope', 's7', '--environment', 'live', '--origin', 'http://localhost:5173'])).rejects.toThrow(/refused \(loopback\)/u);
    await expect(create(['--org', 'org_legacy', '--name', 'W', '--scope', 's7', '--environment', 'test', '--origin', sandbox.vaultOrigin!])).rejects.toThrow(/refused \(refused\)/u);
    const many = Array.from({ length: 21 }, (_, i) => ['--origin', `https://a${i}.example.com`]).flat();
    await expect(create(['--org', 'org_legacy', '--name', 'W', '--scope', 's7', '--environment', 'test', ...many])).rejects.toThrow('At most 20 origins');
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM scopes WHERE scope_id = 's7'").get()).toEqual({ n: 0 });
  });

  it('a scope created meanwhile aborts the whole write (no app, key or origin row)', async () => {
    const real = h.deps.d1;
    let raced = false;
    h.deps.d1 = (statement) => {
      if (!raced && statement.includes('INSERT INTO scopes')) {
        raced = true;
        h.db.exec("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at) VALUES ('s7', 'org_legacy', 'test', NULL, 0, 0)");
      }
      return real(statement);
    };
    await expect(create(['--org', 'org_legacy', '--name', 'W', '--scope', 's7', '--environment', 'test', '--origin', 'https://w.example.com'])).rejects.toThrow(/UNIQUE|constraint/iu);
    expect(h.db.prepare('SELECT (SELECT COUNT(*) FROM apps) AS apps, (SELECT COUNT(*) FROM app_keys) AS keys, (SELECT COUNT(*) FROM guarded_changes) AS changes').get()).toEqual({ apps: 0, keys: 0, changes: 0 });
  });
});

describe('app:changes:announce', () => {
  const announce = (id: string, m = sandbox) => appChangesAnnounce(m, id, 'local D1 test', h.deps);

  it('starts the clock: active_from = now + appChangeDelayMs on the change and its origin row; recorded with channel cli, emailed none', async () => {
    seedHotApp(h.db, { id: 'app_a', key: APP_KEY, scope: 's1', origins: ['https://old.example.com'] });
    await appOriginsAdd(sandbox, args(['--app', 'app_a', '--origin', 'https://new.example.com']), 'local D1 test', h.deps);
    h.now = NOW + 5;
    await announce('gc_1');
    expect(change('gc_1')).toMatchObject({ status: 'pending', notified_at: NOW + 5, active_from: NOW + 5 + DELAY, waiver: null });
    expect(origins('app_a')).toContainEqual({ origin: 'https://new.example.com', active_from: NOW + 5 + DELAY, change_id: 'gc_1' });
    expect(ledger('app_a').at(-1)).toMatchObject({ kind: 'change.announced', detail: { changeId: 'gc_1', channel: 'cli', emailed: 'none', activeFrom: NOW + 5 + DELAY } });
    expect(out()).toContain('Nobody was emailed');
    // The gate's predicate: refused until the clock passes, then allowed with no executor.
    expect(inForce('app_a', NOW + 5 + DELAY - 1)).toEqual(['https://old.example.com']);
    expect(inForce('app_a', NOW + 5 + DELAY)).toEqual(['https://new.example.com', 'https://old.example.com']);
    // Once only.
    await expect(announce('gc_1')).rejects.toThrow('was already announced');
  });

  it('refuses a web address a platform key proposed (D929: only the admin Worker announces those, with their 24 h wait), writing nothing', async () => {
    seedHotApp(h.db, { id: 'app_p', key: APP_KEY, scope: 's1', origins: [] });
    h.db.exec(`INSERT INTO platform_origin_waits (change_id, app_id, origin, key_id, min_delay_ms, at) VALUES ('gc_p', 'app_p', 'https://p.example.com', 'pkc_4Rm8Vq2Lz7Wx9Kd', 86400000, ${NOW})`);
    h.db.exec(`INSERT INTO guarded_changes (id, app_id, kind, origin, status, proposed_by_kind, proposed_by, proposed_at, request_id)
               VALUES ('gc_p', 'app_p', 'origin_add', 'https://p.example.com', 'pending', 'platform', 'pkc_4Rm8Vq2Lz7Wx9Kd', ${NOW}, 'pf_x')`);
    h.db.exec("INSERT INTO app_origins (app_id, origin, active_from, change_id) VALUES ('app_p', 'https://p.example.com', NULL, 'gc_p')");
    const before = ledger('app_p').length;
    await expect(announce('gc_p')).rejects.toThrow(/proposed by a platform key: only the admin Worker announces those/u);
    expect(change('gc_p')).toMatchObject({ status: 'pending', notified_at: null, active_from: null });
    expect(origins('app_p')).toEqual([{ origin: 'https://p.example.com', active_from: null, change_id: 'gc_p' }]);
    expect(ledger('app_p')).toHaveLength(before);
    // The write itself refuses one too (its commit row names no platform proposal), whoever builds it.
    const w = announceWrite(change('gc_p') as never, { id: 'app_p', org_id: 'org_legacy', scope_id: 's1' } as never, DELAY, { now: NOW, actor: h.deps.actor, requestId: 'r_direct' });
    for (const st of w.statements) h.db.exec(st);
    expect(change('gc_p')).toMatchObject({ notified_at: null, active_from: null });
  });

  it('no_session waiver: in force at once while the scope has no login; the full delay once it has', async () => {
    await create(['--org', 'org_legacy', '--name', 'W', '--scope', 's7', '--environment', 'test', '--origin', 'https://a.example.com', '--origin', 'https://b.example.com']);
    await announce('gc_1');
    expect(change('gc_1')).toMatchObject({ active_from: NOW, waiver: 'no_session' });
    h.db.exec("UPDATE scopes SET first_session_at = 1 WHERE scope_id = 's7'");
    await announce('gc_2');
    expect(change('gc_2')).toMatchObject({ active_from: NOW + DELAY, waiver: null });
  });

  it('no_session waiver: both initial origins of one app:create get it (they don’t count against each other)', async () => {
    await create(['--org', 'org_legacy', '--name', 'W', '--scope', 's7', '--environment', 'test', '--origin', 'https://a.example.com', '--origin', 'https://b.example.com']);
    await announce('gc_1');
    await announce('gc_2');
    expect([change('gc_1'), change('gc_2')]).toMatchObject([
      { active_from: NOW, waiver: 'no_session' },
      { active_from: NOW, waiver: 'no_session' },
    ]);
  });

  it('no_session waiver fails closed on any sign of a user in the scope, even with first_session_at lost (NULL)', async () => {
    const signs: [string, string][] = [
      ['a session marker', "INSERT INTO session_markers (app_id, first_at) VALUES ('app_1', 1)"],
      ['a vault share', "INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, created_at, idle_until, abs_expires_at) VALUES (x'01', 'app_1', x'02', x'03', 'https://a.example.com', x'04', 1, 1, 2, 3)"],
      ['an identity count', "INSERT INTO identity_usage (app_id, day, tokens) VALUES ('app_1', '2026-11-02', 1)"],
      ['another app of the scope with an origin in force', "INSERT INTO app_origins (app_id, origin, active_from) VALUES ('app_1', 'https://other.example.com', 0)"],
      // An origin that was in force and is gone (its row deleted) still counts: its ledger row says so (D235).
      [
        'an origin removed while in force',
        `INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id)
         VALUES (1, 'org_legacy', 'app_1', 's7', 'origin.removed', '{"origins":[{"origin":"https://gone.example.com","wasInForce":true}]}', 'hana', 'x', 'r_removed')`,
      ],
      [
        'an origin removed while in force by a console change',
        `INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id)
         VALUES (1, 'org_legacy', 'app_1', 's7', 'origin.proposed', '{"changes":[],"removed":[{"origin":"https://gone.example.com","wasInForce":true}]}', 'member', 'x', 'r_changed')`,
      ],
    ];
    for (const [what, sql] of signs) {
      h = { ...h, db: newHotDb(), out: [] };
      h.deps = { ...h.deps, d1: d1Of(h.db), ids: testIds() };
      await create(['--org', 'org_legacy', '--name', 'W', '--scope', 's7', '--environment', 'test', '--origin', 'https://a.example.com']);
      h.db.exec(sql);
      await announce('gc_1');
      expect(change('gc_1'), what).toMatchObject({ active_from: NOW + DELAY, waiver: null });
      expect(JSON.parse((ledger('app_1').at(-1)!.detail_json))).toMatchObject({ waiver: null, activeFrom: NOW + DELAY });
    }
  });

  it('no_session waiver: an announced origin of another proposal on the scope ends it', async () => {
    await create(['--org', 'org_legacy', '--name', 'W', '--scope', 's7', '--environment', 'test', '--origin', 'https://a.example.com']);
    // A second app on the scope, its origin proposed and announced (full delay), then due.
    h.now = NOW + DELAY;
    await create(['--org', 'org_legacy', '--name', 'W2', '--scope', 's7', '--origin', 'https://b.example.com']);
    await announce('gc_2');
    h.now = NOW + 2 * DELAY;
    await announce('gc_1');
    expect(change('gc_1')).toMatchObject({ active_from: NOW + 3 * DELAY, waiver: null });
  });

  it('no_session waiver is decided inside the write: a login landing between the CLI’s read and its write ends it (TOCTOU)', async () => {
    await create(['--org', 'org_legacy', '--name', 'W', '--scope', 's7', '--environment', 'test', '--origin', 'https://a.example.com']);
    const real = h.deps.d1;
    let raced = false;
    h.deps.d1 = (statement) => {
      if (!raced && statement.includes("'change.announced'")) {
        raced = true;
        h.db.exec("UPDATE scopes SET first_session_at = 5 WHERE scope_id = 's7'");
      }
      return real(statement);
    };
    await announce('gc_1');
    expect(raced).toBe(true);
    expect(change('gc_1')).toMatchObject({ active_from: NOW + DELAY, waiver: null });
  });

  it('is refused with an admin Worker, on a production network, and for a change that is not pending', async () => {
    seedHotApp(h.db, { id: 'app_a', key: APP_KEY, scope: 's1' });
    await appOriginsAdd(sandbox, args(['--app', 'app_a', '--origin', 'https://new.example.com']), 'local D1 test', h.deps);
    // sandbox-dev's real manifest has an admin block (M4): its admin Worker announces, so the CLI refuses.
    await expect(announce('gc_1', loadEnv('sandbox-dev'))).rejects.toThrow('sandbox-dev has an admin Worker');
    await expect(announce('gc_1', { ...sandbox, network: 'mainnet' as 'testnet' })).rejects.toThrow('refused on a production network');
    await expect(announce('gc_nope')).rejects.toThrow('No guarded change gc_nope');
    appOriginsRemove(args(['--app', 'app_a', '--origin', 'https://new.example.com']), 'local D1 test', h.deps);
    await expect(announce('gc_1')).rejects.toThrow('is cancelled, not pending');
    expect(change('gc_1')).toMatchObject({ notified_at: null });
  });
});

describe('app:origins:add', () => {
  beforeEach(() => seedHotApp(h.db, { id: 'app_a', key: APP_KEY, scope: 's1', origins: ['https://old.example.com'] }));
  const add = (...o: string[]) => appOriginsAdd(sandbox, args(['--app', 'app_a', ...o.flatMap((x) => ['--origin', x])]), 'local D1 test', h.deps);

  it('is a staff proposal: active_from NULL, a pending guarded change, one version bump and one app_changes row; never in force by itself', async () => {
    await add('https://new.example.com', 'http://localhost:5173');
    expect(origins('app_a')).toEqual([
      { origin: 'http://localhost:5173', active_from: null, change_id: 'gc_2' },
      { origin: 'https://new.example.com', active_from: null, change_id: 'gc_1' },
      { origin: 'https://old.example.com', active_from: 0, change_id: null },
    ]);
    expect(change('gc_2')).toMatchObject({ kind: 'origin_add', status: 'pending', proposed_by_kind: 'hana', waiver: null });
    expect(h.db.prepare("SELECT origins_version FROM apps WHERE id = 'app_a'").get()).toEqual({ origins_version: 1 });
    expect(ledger('app_a')).toMatchObject([{ kind: 'origin.proposed', detail: { changes: [{ changeId: 'gc_1' }, { changeId: 'gc_2' }] } }]);
    expect(inForce('app_a', NOW + 100 * DELAY)).toEqual(['https://old.example.com']);
  });

  it('skips origins already listed or proposed, and caps active-or-pending origins at 20', async () => {
    await add('https://new.example.com');
    await add('https://new.example.com', 'https://old.example.com');
    expect(out()).toContain('https://new.example.com: already proposed, not announced (gc_1)');
    expect(out()).toContain('https://old.example.com: already in force (from before 0006)');
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM guarded_changes WHERE app_id = 'app_a'").get()).toEqual({ n: 1 });
    await expect(add(...Array.from({ length: 19 }, (_, i) => `https://m${i}.example.com`))).rejects.toThrow('At most 20 active or pending origins');
    await add(...Array.from({ length: 18 }, (_, i) => `https://m${i}.example.com`));
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM app_origins WHERE app_id = 'app_a'").get()).toEqual({ n: 20 });
  });

  it('refuses by the console-core rules, a deleted app, and a stale read', async () => {
    await expect(add('http://plain.example.com')).rejects.toThrow(/not_https/u);
    await expect(add(sandbox.authOrigin!)).rejects.toThrow(/refused \(refused\)/u);
    h.db.exec("UPDATE apps SET deleted_at = 1 WHERE id = 'app_a'");
    await expect(add('https://new.example.com')).rejects.toThrow('is deleted');
    h.db.exec("UPDATE apps SET deleted_at = NULL WHERE id = 'app_a'");
    const app = findApp(h.deps, 'app_a');
    h.db.exec("UPDATE apps SET origins_version = 1 WHERE id = 'app_a'");
    const rows = h.deps.d1(writeCommand(addOriginsWrite(app, [{ changeId: 'gc_s', origin: 'https://s.example.com' }], { now: NOW, actor: { id: 'x' }, requestId: 'stale' })));
    expect(rows.at(-1)).toEqual({ committed: 0 });
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM guarded_changes WHERE id = 'gc_s'").get()).toEqual({ n: 0 });
    expect(STALE_WRITE).toContain('nothing was written');
  });
});

describe('app:origins:remove', () => {
  it('is immediate: rows gone, an origin in force ends, a pending one is cancelled, one version bump', async () => {
    seedHotApp(h.db, { id: 'app_a', key: APP_KEY, scope: 's1', origins: ['https://old.example.com'] });
    await appOriginsAdd(sandbox, args(['--app', 'app_a', '--origin', 'https://p.example.com', '--origin', 'https://q.example.com']), 'local D1 test', h.deps);
    await appChangesAnnounce(sandbox, 'gc_2', 'local D1 test', h.deps);
    h.now = NOW + DELAY;
    appOriginsRemove(args(['--app', APP_KEY, '--origin', 'https://old.example.com', '--origin', 'https://P.example.com', '--origin', 'https://q.example.com', '--origin', 'https://never.example.com']), 'local D1 test', h.deps);
    expect(origins('app_a')).toEqual([]);
    expect(change('gc_1')).toMatchObject({ status: 'cancelled', cancelled_by: 'cli:tester', ended_at: null });
    expect(change('gc_2')).toMatchObject({ status: 'ended', ended_at: NOW + DELAY, cancelled_by: null });
    expect(h.db.prepare("SELECT origins_version FROM apps WHERE id = 'app_a'").get()).toEqual({ origins_version: 2 });
    expect(ledger('app_a').at(-1)).toMatchObject({ kind: 'origin.removed' });
    expect(out()).toContain('https://never.example.com: not listed');
  });

  it('removes an entry the rules would now refuse, matched as given', async () => {
    seedHotApp(h.db, { id: 'app_a', key: APP_KEY, scope: 's1', origins: ['https://a;b.example.com'] });
    appOriginsRemove(args(['--app', 'app_a', '--origin', 'https://a;b.example.com']), 'local D1 test', h.deps);
    expect(origins('app_a')).toEqual([]);
  });
});

describe('app:suspend and app:resume', () => {
  it('set and clear Hana’s bit only; status follows the bitmask (trigger); resume keeps the org and partner bits', async () => {
    seedHotApp(h.db, { id: 'app_a', key: APP_KEY, scope: 's1' });
    const run = (suspend: boolean) => appSuspension(suspend, args(['--app', 'app_a']), 'local D1 test', h.deps);
    const state = () => h.db.prepare("SELECT status, suspended_by FROM apps WHERE id = 'app_a'").get();
    run(true);
    expect(state()).toEqual({ status: 'suspended', suspended_by: 1 });
    run(true);
    expect(out()).toContain('already suspended by Hana');
    h.db.exec("UPDATE apps SET suspended_by = 5 WHERE id = 'app_a'");
    run(false);
    expect(state()).toEqual({ status: 'suspended', suspended_by: 4 });
    expect(out()).toContain('Still suspended by another bit');
    h.db.exec("UPDATE apps SET suspended_by = 1 WHERE id = 'app_a'");
    run(false);
    expect(state()).toEqual({ status: 'active', suspended_by: 0 });
    expect(ledger('app_a').map((r) => r.kind)).toEqual(['suspension.set', 'suspension.cleared', 'suspension.cleared']);
    // A legacy status left 'suspended' with no bit (a pre-0006 CLI after the migration) is resumed too.
    h.db.exec("UPDATE apps SET status = 'suspended' WHERE id = 'app_a'");
    run(false);
    expect(state()).toEqual({ status: 'active', suspended_by: 0 });
    expect(suspensionBits(7)).toBe('hana+org+partner');
  });

  it('refuse a deleted app: it keeps Hana’s bit for good (AdminRpc.deleteApp, D225)', async () => {
    seedHotApp(h.db, { id: 'app_d', key: APP_KEY, scope: 's1' });
    h.db.exec("UPDATE apps SET deleted_at = 1, suspended_by = 1 WHERE id = 'app_d'");
    expect(() => appSuspension(false, args(['--app', 'app_d']), 'local D1 test', h.deps)).toThrow(/deleted/u);
    expect(h.db.prepare("SELECT status, suspended_by FROM apps WHERE id = 'app_d'").get()).toEqual({ status: 'suspended', suspended_by: 1 });
    expect(ledger('app_d')).toEqual([]);
  });
});

describe('app:list', () => {
  it('shows the org, environment, suspension bits, keys (revoked marked), origins in force and pending changes', async () => {
    seedHotApp(h.db, { id: 'app_a', key: APP_KEY, scope: 's1', origins: ['https://old.example.com'] });
    await appOriginsAdd(sandbox, args(['--app', 'app_a', '--origin', 'https://new.example.com']), 'local D1 test', h.deps);
    h.db.prepare("INSERT INTO app_keys (id, app_id, key, created_by, created_at, revoked_at) VALUES ('key_r', 'app_a', ?, 't', 2, 3)").run(REVOKED_KEY);
    h.db.exec("UPDATE apps SET suspended_by = 2 WHERE id = 'app_a'");
    appList(args([]), 'local D1 test', h.deps);
    expect(out()).toContain('app_a  suspended(org) org=org_legacy test scope=s1 plan=free  "Settings test"');
    expect(out()).toContain(`keys: ${APP_KEY} ${REVOKED_KEY} (revoked)`);
    expect(out()).toContain('origins: https://old.example.com');
    expect(out()).toContain('pending gc_1 origin_add https://new.example.com: not announced');
  });

  const METHODS = { app_a: 'google', app_b: 'email', app_c: 'google,email', app_d: 'google,passkey', app_e: 'google,email,passkey' };
  const seedMethods = (methods: Record<string, string>) =>
    Object.entries(methods).forEach(([id, m], i) => {
      seedHotApp(h.db, { id, key: fixtureKey(`Li${i}`), scope: `list${i}` });
      h.db.prepare('UPDATE apps SET login_methods = ? WHERE id = ?').run(m, id);
    });
  const list = (...argv: string[]) => {
    h.out.length = 0;
    appList(args(argv), 'local D1 test', h.deps);
    return h.out;
  };
  /** The listed apps, each with its sign-in line. */
  const shown = (lines: string[]) => lines.filter((l) => /^app_|sign-in methods/u.test(l)).map((l) => (l.startsWith('app_') ? l.split(' ')[0] : l.trim()));

  it('shows how people sign in to each app, and writes nothing', () => {
    seedMethods(METHODS);
    const changes = () => h.db.prepare('SELECT total_changes() AS n').get();
    const before = changes();
    expect(shown(list())).toEqual([
      'app_a', 'sign-in methods: Google',
      'app_b', 'sign-in methods: Email only',
      'app_c', 'sign-in methods: Google and email',
      'app_d', 'sign-in methods: Google and passkey',
      'app_e', 'sign-in methods: Google, email and passkey',
    ]);
    list('--email-only');
    expect(changes()).toEqual(before);
  });

  it('--email-only lists only the apps with email and nothing else, and says so when there are none', () => {
    expect(list('--email-only')).toEqual(['No apps in local D1 test.']);
    seedMethods(METHODS);
    expect(shown(list('--email-only'))).toEqual(['app_b', 'sign-in methods: Email only']);
    h.db.exec("UPDATE apps SET login_methods = 'google,email' WHERE id = 'app_b'");
    expect(list('--email-only')).toEqual(['No email-only apps in local D1 test.']);
  });

  it.each(['0048', '0010'])('a database from before migration %s: unknown, and --email-only says it can’t tell', (before) => {
    h.db = newHotDb({ before });
    h.deps.d1 = d1Of(h.db);
    seedHotApp(h.db, { id: 'app_a', key: APP_KEY, scope: 's1' });
    expect(shown(list())).toEqual(['app_a', 'sign-in methods: unknown (migration 0048 not applied)']);
    expect(list('--email-only')).toEqual(["Can't tell which apps are email only in local D1 test: sign-in methods unknown (migration 0048 not applied)."]);
  });
});

describe('the deployed API must read the C3 schema before any proposal (M2)', () => {
  it('app:create, app:origins:add and app:changes:announce ask it; a refusal writes nothing', async () => {
    seedHotApp(h.db, { id: 'app_a', key: APP_KEY, scope: 's1' });
    await create(['--org', 'org_legacy', '--name', 'W', '--scope', 's7', '--environment', 'test', '--origin', 'https://a.example.com']);
    await appOriginsAdd(sandbox, args(['--app', 'app_a', '--origin', 'https://new.example.com']), 'local D1 test', h.deps);
    await appChangesAnnounce(sandbox, 'gc_1', 'local D1 test', h.deps);
    expect(h.apiChecks).toBe(3);
    h.deps.requireC3Api = async () => {
      throw new Error('old API');
    };
    const before = h.db.prepare('SELECT (SELECT COUNT(*) FROM guarded_changes) AS g, (SELECT COUNT(*) FROM app_changes) AS c, (SELECT COUNT(*) FROM apps) AS a').get();
    await expect(appOriginsAdd(sandbox, args(['--app', 'app_a', '--origin', 'https://x.example.com']), 'local D1 test', h.deps)).rejects.toThrow('old API');
    await expect(create(['--org', 'org_legacy', '--name', 'W', '--scope', 's1', '--origin', 'https://y.example.com'])).rejects.toThrow('old API');
    await expect(appChangesAnnounce(sandbox, 'gc_2', 'local D1 test', h.deps)).rejects.toThrow('old API');
    expect(h.db.prepare('SELECT (SELECT COUNT(*) FROM guarded_changes) AS g, (SELECT COUNT(*) FROM app_changes) AS c, (SELECT COUNT(*) FROM apps) AS a').get()).toEqual(before);
    // Removals and suspensions never need it.
    await appOriginsRemove(args(['--app', 'app_a', '--origin', 'https://new.example.com']), 'local D1 test', h.deps);
  });

  it('requireC3ApiFor: no check for the local database; GET /v1/health hotDb ≥ 6 with --remote', async () => {
    const health = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
    let fetched = 0;
    const counting = (async () => {
      fetched++;
      return { ok: true, json: async () => ({ hotDb: 6 }) };
    }) as unknown as typeof fetch;
    await requireC3ApiFor(sandbox, false, counting)();
    expect(fetched).toBe(0);
    await requireC3ApiFor(sandbox, true, counting)();
    expect(fetched).toBe(1);
    expect(REQUIRED_HOT_DB).toBe(6);
    await expect(requireC3ApiFor(sandbox, true, health({ ok: true }))()).rejects.toThrow('hotDb null, need ≥ 6');
    await expect(requireC3ApiFor(sandbox, true, health({ hotDb: 5 }))()).rejects.toThrow('hotDb 5');
    await expect(requireC3ApiFor(sandbox, true, health({}, false))()).rejects.toThrow('does not report');
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    await expect(requireC3ApiFor(sandbox, true, down)()).rejects.toThrow('Could not read');    // An announcement needs the batch C4 API (hot DB 0009: the session markers the waiver reads).
    expect(REQUIRED_HOT_DB_ANNOUNCE).toBe(9);
    await expect(requireC3ApiFor(sandbox, true, health({ hotDb: 6 }))(REQUIRED_HOT_DB_ANNOUNCE)).rejects.toThrow('need ≥ 9');
    await requireC3ApiFor(sandbox, true, health({ hotDb: 9 }))(REQUIRED_HOT_DB_ANNOUNCE);
  });
});

describe('app:origins:park and app:origins:unpark (rollback below C3)', () => {
  it('park deletes exactly the origin rows not in force (dry run first), unpark rebuilds them from their changes', async () => {
    seedHotApp(h.db, { id: 'app_a', key: APP_KEY, scope: 's1', origins: ['https://old.example.com'] });
    await appOriginsAdd(sandbox, args(['--app', 'app_a', '--origin', 'https://p.example.com', '--origin', 'https://q.example.com', '--origin', 'https://r.example.com']), 'local D1 test', h.deps);
    await appChangesAnnounce(sandbox, 'gc_2', 'local D1 test', h.deps); // q: pending until NOW + DELAY
    h.now = NOW + DELAY;
    await appChangesAnnounce(sandbox, 'gc_3', 'local D1 test', h.deps); // r: pending until NOW + 2 DELAY
    h.now = NOW + DELAY + 1; // q now in force
    const all = () => (h.db.prepare("SELECT origin, active_from FROM app_origins WHERE app_id = 'app_a' ORDER BY origin").all() as { origin: string; active_from: number | null }[]);
    appOriginsPark(false, 'local D1 test', h.deps);
    expect(out()).toContain('2 origin row(s) to park');
    expect(all()).toHaveLength(4);
    appOriginsPark(true, 'local D1 test', h.deps);
    expect(all()).toEqual([
      { origin: 'https://old.example.com', active_from: 0 },
      { origin: 'https://q.example.com', active_from: NOW + DELAY },
    ]);
    expect(ledger('app_a').at(-1)).toMatchObject({
      kind: 'origin.parked',
      detail: { rows: [{ origin: 'https://p.example.com', changeId: 'gc_1' }, { origin: 'https://r.example.com', changeId: 'gc_3' }] },
    });
    // What a pre-C3 API would read (every row): only origins in force.
    appOriginsPark(true, 'local D1 test', h.deps);
    expect(out()).toContain('No origin rows to park');
    await appOriginsUnpark(true, 'local D1 test', h.deps);
    expect(all()).toEqual([
      { origin: 'https://old.example.com', active_from: 0 },
      { origin: 'https://p.example.com', active_from: null },
      { origin: 'https://q.example.com', active_from: NOW + DELAY },
      { origin: 'https://r.example.com', active_from: NOW + 2 * DELAY },
    ]);
    expect(ledger('app_a').at(-1)).toMatchObject({ kind: 'origin.unparked' });
  });
});

describe('unpark restores only what park removed, and only while its change is open', () => {
  const rows = () => (h.db.prepare("SELECT origin FROM app_origins WHERE app_id = 'app_a' ORDER BY origin").all() as { origin: string }[]).map((r) => r.origin);
  beforeEach(() => seedHotApp(h.db, { id: 'app_a', key: APP_KEY, scope: 's1', origins: ['https://old.example.com'] }));

  it('park → remove → unpark: the removed origin stays removed (its change is closed even with no row)', async () => {
    await appOriginsAdd(sandbox, args(['--app', 'app_a', '--origin', 'https://p.example.com', '--origin', 'https://q.example.com']), 'local D1 test', h.deps);
    appOriginsPark(true, 'local D1 test', h.deps);
    expect(rows()).toEqual(['https://old.example.com']);
    await appOriginsRemove(args(['--app', 'app_a', '--origin', 'https://p.example.com']), 'local D1 test', h.deps);
    expect(change('gc_1')).toMatchObject({ status: 'cancelled', cancelled_by: 'cli:tester' });
    expect(out()).not.toContain('https://p.example.com: not listed');
    await appOriginsUnpark(true, 'local D1 test', h.deps);
    expect(rows()).toEqual(['https://old.example.com', 'https://q.example.com']);
    expect(ledger('app_a').at(-1)).toMatchObject({ kind: 'origin.unparked', detail: { changes: ['gc_2'] } });
    // Once restored, an older park list never restores it again after a later delete.
    h.db.exec("DELETE FROM app_origins WHERE origin = 'https://q.example.com'");
    await appOriginsUnpark(true, 'local D1 test', h.deps);
    expect(rows()).toEqual(['https://old.example.com']);
  });

  it('an origin row deleted directly (not parked) is never resurrected', async () => {
    await appOriginsAdd(sandbox, args(['--app', 'app_a', '--origin', 'https://p.example.com']), 'local D1 test', h.deps);
    h.db.exec("DELETE FROM app_origins WHERE origin = 'https://p.example.com'");
    expect(change('gc_1')).toMatchObject({ status: 'pending' });
    await appOriginsUnpark(true, 'local D1 test', h.deps);
    expect(out()).toContain('No parked origins');
    expect(rows()).toEqual(['https://old.example.com']);
  });
});

describe('--d1-name (rehearsal databases)', () => {
  it('points the command at a database whose name contains "rehearsal", nothing else', () => {
    expect(withRehearsalD1(sandbox, undefined)).toBe(sandbox);
    expect(withRehearsalD1(sandbox, 'hana-id-sandbox-dev-rehearsal-0006').cloudflare.d1Name).toBe('hana-id-sandbox-dev-rehearsal-0006');
    expect(sandbox.cloudflare.d1Name).toBe('hana-id-sandbox-dev');
    for (const bad of ['hana-id-sandbox-dev', 'hana-id-prod', 'Rehearsal', 'x rehearsal']) expect(() => withRehearsalD1(sandbox, bad), bad).toThrow('rehearsal databases');
  });
});

describe('the commit protocol (D207)', () => {
  it('no write depends on changes() or on a transaction around the command', () => {
    const app = { id: 'app_a', org_id: 'org_legacy', scope_id: 's1', origins_version: 0, suspended_by: 0 };
    const opts = { now: NOW, actor: { id: 'x' }, requestId: 'r' };
    const writes = [addOriginsWrite(app, [{ changeId: 'gc', origin: 'https://a.example.com' }], opts), removeOriginsWrite(app, [], opts), suspensionWrite(app, true, opts)];
    for (const w of writes) {
      expect(w.statements.join('\n')).not.toMatch(/changes\(\)/u);
      expect(w.statements[0]).toMatch(/^INSERT INTO app_changes/u);
    }
  });
});

describe('ids and actor', () => {
  it('uses console-core ids and the operator login as the actor', async () => {
    expect(cliIds.change()).toMatch(/^gc_[1-9A-HJ-NP-Za-km-z]{12,17}$/u);
    expect(cliIds.key()).toMatch(/^key_/u);
    expect(cliIds.app()).toMatch(/^app_/u);
    expect(cliIds.publishableKey('live')).toMatch(/^pk_live_/u);
    expect(cliIds.request()).toMatch(/^cli_[0-9a-f-]{36}$/u);
    expect(cliActor().id).toMatch(/^cli:[A-Za-z0-9._-]+$/u);
  });
});
