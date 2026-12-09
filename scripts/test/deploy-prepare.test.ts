// deploy:prepare and deploy:migrate (D989). The command runner, git, the verify record, the record file and the
// question are stand-ins: no test runs wrangler, pnpm, Neon or anything on the network. What is checked: prepare runs
// only reads, in order, and prints one summary (commit, the full check, app names, waiting migrations per database,
// restore points, the snapshot, secrets not checked, the contract warning, the next command); every refusal of both;
// migrate's order (ledger, then each D1, then the comparison), its stop at the first failure with what changed and what
// didn't, the comparison that isn't identical, and the dry run that runs nothing.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { manifestPath, repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import type { Stamp } from '../verify-stamp.mjs';
import { CliError } from '../lib/cli.ts';
import type { Cmd, GitRun, RunResult } from '../lib/deploy-env.ts';
import { showCmd } from '../lib/deploy-env.ts';
import {
  type MigrateDeps,
  type PrepareDeps,
  type PrepareRecord,
  PREPARE_MAX_AGE_MS,
  RECORD_FILE,
  RECORD_FORMAT,
  SECRETS_NOT_CHECKED,
  appsToLookAt,
  bookmarkOf,
  deployMigrate,
  deployPrepare,
  isIdentical,
  recordProblem,
  shownName,
  snapshotPathOf,
  spawnCapture,
} from '../lib/deploy-prepare.ts';
import { testTempDir } from './temp.ts';

const ENV = 'sandbox-dev';
const HEAD = '6576104a9541ae2a3d5d6378f6b2f539d00ffcf3';
const TREE = '266ac008bdae0000000000000000000000000000';
const OTHER = '0db0232781b3000000000000000000000000abcd';
const MANIFEST = readFileSync(manifestPath(ENV), 'utf8');
const T0 = Date.parse('2026-12-09T10:00:00Z');
const SECRETS = join(repoRoot, '.secrets', ENV);
const RECORD = join(SECRETS, RECORD_FILE);
const SNAPSHOT = join(SECRETS, 'ledger-snapshot-20261209T100000000Z.json');
const BOOKMARK = '00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683';
const BOOKMARK2 = '00000086-0000024c-00004c6d-0000000000000000000000000000abcd';

const D1 = { api: 'hana-id-sandbox-dev', issuer: 'hana-id-email-issuer-sandbox-dev', console: 'hana-id-console-sandbox-dev', watchdog: 'hana-id-watchdog-sandbox-dev' } as const;
const DIRS = { api: 'apps/api', issuer: 'apps/email-issuer', console: 'apps/console', watchdog: 'apps/watchdog' } as const;
const list = (k: keyof typeof D1) => `corepack pnpm --dir ${DIRS[k]} exec wrangler d1 migrations list ${D1[k]} --remote`;
const apply = (k: keyof typeof D1) => `corepack pnpm --dir ${DIRS[k]} exec wrangler d1 migrations apply ${D1[k]} --remote`;
const bookmark = (k: keyof typeof D1) => `corepack pnpm --dir ${DIRS[k]} exec wrangler d1 time-travel info ${D1[k]} --json`;
const LEDGER_LIST = `corepack pnpm --filter @hana-id/scripts run usage-migrate ${ENV}`;
const LEDGER_APPLY = `${LEDGER_LIST} --yes`;
const APP_NAMES = `corepack pnpm --dir apps/api exec wrangler d1 execute ${D1.api} --remote --json --command SELECT id, name FROM apps`;
const SNAP = `corepack pnpm --filter @hana-id/scripts run ledger-check ${ENV} snapshot --remote`;
const COMPARE = `corepack pnpm --filter @hana-id/scripts run ledger-check ${ENV} compare --remote --before ${SNAPSHOT}`;
const ALL_LISTS = [LEDGER_LIST, list('api'), list('issuer'), list('console'), list('watchdog')];

function fakeGit(o: { head?: string; status?: string; develop?: string | null; tags?: string[]; diff?: string } = {}): GitRun {
  const ok = (stdout: string) => ({ status: 0, stdout: `${stdout}\n` });
  return (args) => {
    const k = args.join(' ');
    if (k === 'rev-parse --verify HEAD') return ok(o.head ?? HEAD);
    if (k === 'rev-parse --verify HEAD^{tree}') return ok(TREE);
    if (k.startsWith('status ')) return { status: 0, stdout: o.status ?? '' };
    if (k === 'rev-parse --verify --quiet refs/remotes/origin/develop^{commit}') return o.develop === null ? { status: 1, stdout: '' } : ok(o.develop ?? o.head ?? HEAD);
    if (k.startsWith('tag --points-at')) return ok((o.tags ?? []).join('\n'));
    if (k.startsWith('tag --list')) return ok('sandbox-dev-2026-12-08\nsandbox-dev-2026-12-02');
    if (k.startsWith('diff ')) return ok(o.diff ?? '');
    throw new Error(`unexpected git ${k}`);
  };
}

const stampOf = (o: Partial<Stamp> = {}): Stamp => ({ commit: HEAD, tree: TREE, finishedAt: new Date(T0 - 3_600_000).toISOString(), ms: 560_000, skipped: [], runs: 1, oldestPassAt: new Date(T0 - 3_600_000).toISOString(), flaky: [], earlierFailures: [], ...o });

/** The remote state the fakes answer from: each database's waiting files, changed by the applies. */
interface World {
  pending: Record<'ledger' | keyof typeof D1, string[]>;
  apps: { id: string; name: string }[];
}

const world = (o: Partial<World['pending']> = {}): World => ({
  pending: { ledger: ['0012_relay_fees.sql'], api: ['0040_instant_signin.sql', '0041_instant_signin_alerts.sql'], issuer: [], console: [], watchdog: [], ...o },
  apps: [{ id: 'app_1', name: 'Acme Wallet' }],
});

const listOutput = (files: string[]): string =>
  files.length ? `Migrations to be applied:\n┌──────┐\n${files.map((f) => `│ ${f} │`).join('\n')}\n└──────┘\n` : '✅ No migrations to apply!\n';

/** What each command answers, from `w`; an apply empties its database's list. */
function respond(w: World, c: Cmd): RunResult {
  const s = showCmd(c);
  const key = (Object.keys(D1) as (keyof typeof D1)[]).find((k) => s.includes(` ${D1[k]} `) || s.endsWith(` ${D1[k]} --json`));
  if (s === LEDGER_LIST) return { code: 0, output: w.pending.ledger.length ? `pending on ${ENV}: ${w.pending.ledger.join(', ')} (run again with --yes to apply)\n` : `${ENV} is up to date (11 applied)\n` };
  if (s === LEDGER_APPLY) {
    const done = w.pending.ledger;
    w.pending.ledger = [];
    return { code: 0, output: `${done.map((f) => `applied ${f}`).join('\n')}\n${ENV}: applied ${done.length} migration(s)\n` };
  }
  if (s === APP_NAMES) return { code: 0, output: `${JSON.stringify([{ results: w.apps, success: true }])}\n` };
  if (s === SNAP) return { code: 0, output: `${ENV}: ${D1.api} (remote), 2026-12-09T10:00:00.000Z: snapshot written to ${SNAPSHOT}\n  app_changes: 35 rows\n` };
  if (s.startsWith(`corepack pnpm --filter @hana-id/scripts run ledger-check ${ENV} compare`)) return { code: 0, output: 'Compared with …:\n  Verdict: identical. Every row, seq, rule, index and trigger is as before.\n' };
  if (key && s.includes('migrations list')) return { code: 0, output: listOutput(w.pending[key]) };
  if (key && s.includes('migrations apply')) {
    const done = w.pending[key];
    w.pending[key] = [];
    return { code: 0, output: `Migrations to be applied:\n${done.map((f) => `│ ${f} │ ✅ │`).join('\n')}\n` };
  }
  if (key && s.includes('time-travel info')) return { code: 0, output: `{\n  "bookmark": "${key === 'api' ? BOOKMARK : BOOKMARK2}"\n}\n` };
  throw new Error(`unexpected command ${s}`);
}

interface Run {
  code: number;
  ran: string[];
  out: string;
  asked: string[];
  written: { file: string; value: PrepareRecord }[];
}

async function prepare(argv: string[], o: { w?: World; git?: Parameters<typeof fakeGit>[0]; manifest?: string | null; stamp?: Stamp | null; override?: (s: string) => RunResult | undefined } = {}): Promise<Run> {
  const w = o.w ?? world();
  const ran: string[] = [];
  const lines: string[] = [];
  const written: Run['written'] = [];
  let t = T0;
  const deps: PrepareDeps = {
    readManifestText: () => (o.manifest === undefined ? MANIFEST : o.manifest),
    git: fakeGit(o.git),
    readStamp: () => (o.stamp === undefined ? stampOf() : o.stamp),
    env: {},
    run: async (c) => {
      const s = showCmd(c);
      ran.push(s);
      return o.override?.(s) ?? respond(w, c);
    },
    log: (l) => lines.push(l),
    now: () => (t += 1000),
    secretsEnvDir: () => SECRETS,
    writeRecord: (file, value) => written.push({ file, value: structuredClone(value) }),
  };
  const code = await deployPrepare(argv, deps);
  return { code, ran, out: lines.join('\n'), asked: [], written };
}

/** A record as prepare writes it for world() at T0. */
function recordOf(o: Partial<PrepareRecord> = {}, w: World = world()): PrepareRecord {
  const db = (k: keyof typeof D1, title: string) => ({ key: k, title, db: D1[k], dir: DIRS[k], pending: [...w.pending[k]] });
  return {
    format: RECORD_FORMAT,
    env: ENV,
    commit: HEAD,
    preparedAt: new Date(T0).toISOString(),
    databases: [{ key: 'ledger', title: 'usage ledger (Neon)', db: null, dir: null, pending: [...w.pending.ledger] }, db('api', 'api D1'), db('issuer', 'issuer D1'), db('console', 'console D1'), db('watchdog', 'watchdog D1')],
    restorePoints: [{ key: 'api', db: D1.api, dir: 'apps/api', bookmark: BOOKMARK, at: new Date(T0).toISOString() }],
    snapshot: SNAPSHOT,
    ...o,
  };
}

async function migrate(
  argv: string[],
  o: { w?: World; record?: unknown; git?: Parameters<typeof fakeGit>[0]; manifest?: string | null; stamp?: Stamp | null; answer?: string; interactive?: boolean; at?: number; override?: (s: string, w: World) => RunResult | undefined; interruptAfter?: number } = {},
): Promise<Run & { w: World }> {
  const w = o.w ?? world();
  const ran: string[] = [];
  const lines: string[] = [];
  const asked: string[] = [];
  const read: string[] = [];
  let t = o.at ?? T0 + 5 * 60_000;
  const deps: MigrateDeps = {
    readManifestText: () => (o.manifest === undefined ? MANIFEST : o.manifest),
    git: fakeGit(o.git),
    readStamp: () => (o.stamp === undefined ? stampOf() : o.stamp),
    env: {},
    run: async (c) => {
      const s = showCmd(c);
      ran.push(s);
      return o.override?.(s, w) ?? respond(w, c);
    },
    log: (l) => lines.push(l),
    now: () => (t += 1000),
    secretsEnvDir: () => SECRETS,
    readRecord: (file) => {
      read.push(file);
      return o.record === undefined ? recordOf() : o.record === null ? undefined : o.record;
    },
    ask: async (q) => {
      asked.push(q);
      return o.answer ?? ENV;
    },
    interactive: () => o.interactive ?? true,
    interrupted: () => o.interruptAfter !== undefined && ran.length >= o.interruptAfter,
  };
  const code = await deployMigrate(argv, deps);
  if (read.length) expect(read).toEqual([RECORD]);
  return { code, ran, out: lines.join('\n'), asked, written: [], w };
}

const changes = (ran: string[]) => ran.filter((r) => / migrations apply | --yes$|time-travel restore|secret put/u.test(r));

describe('deploy:prepare: reads only, then one summary', () => {
  it('runs the reads in order: app names, every database\'s list, a bookmark of each D1 that changes, the snapshot', async () => {
    const h = await prepare([ENV]);
    expect(h.code).toBe(0);
    expect(h.ran).toEqual([APP_NAMES, ...ALL_LISTS, bookmark('api'), SNAP]);
    expect(changes(h.ran)).toEqual([]);
  });

  it('prints the summary: commit, full check, app names, waiting migrations, restore point, snapshot, secrets, next command', async () => {
    const w = world({ console: ['0008_console_x.sql'] });
    w.apps.push({ id: 'app_2', name: 'Sandbox Pay' }, { id: 'app_3', name: 'Acme Wallet' });
    const h = await prepare([ENV], { w });
    expect(h.code).toBe(0);
    const summary = h.out.slice(h.out.indexOf('════'));
    expect(summary).toContain(`  Commit:          ${HEAD} (origin/develop (as of your last git fetch))`);
    expect(summary).toContain(`  Full check:      \`verify --full\` passed on 6576104a9541 (this tree) at ${new Date(T0 - 3_600_000).toISOString()}`);
    expect(summary).toContain('  App names:       2 show as "Unnamed app" (a test-app word or a special space); tell their owners:');
    expect(summary).toContain('app_2 "Sandbox Pay": has "Sandbox"');
    expect(summary).toContain('app_3 "Acme[U+00A0]Wallet": has a special space');
    expect(summary).not.toContain('app_1');
    expect(summary).toMatch(/usage ledger \(Neon\) +0012_relay_fees\.sql/u);
    expect(summary).toMatch(/api D1 \(hana-id-sandbox-dev\) +0040_instant_signin\.sql, 0041_instant_signin_alerts\.sql/u);
    expect(summary).toMatch(/issuer D1 \(hana-id-email-issuer-sandbox-dev\) +none/u);
    expect(summary).toMatch(/console D1 \(hana-id-console-sandbox-dev\) +0008_console_x\.sql/u);
    expect(summary).toMatch(/watchdog D1 \(hana-id-watchdog-sandbox-dev\) +none/u);
    expect(summary).toContain(`    ${D1.api}: bookmark ${BOOKMARK}, at `);
    expect(summary).toContain(`    ${D1.console}: bookmark ${BOOKMARK2}, at `);
    expect(summary).toContain('usage ledger: Neon keeps its own history');
    expect(summary).toContain('  Ledger snapshot: .secrets/sandbox-dev/ledger-snapshot-20261209T100000000Z.json');
    expect(summary).toContain(`  Secrets:         ${SECRETS_NOT_CHECKED}`);
    expect(summary).toContain('  Record:          .secrets/sandbox-dev/deploy-prepare.json (for deploy:migrate: this commit only, for 30 minutes)');
    expect(summary).toMatch(/Next: apply the 4 database changes above[^\n]*\n {2}corepack pnpm deploy:migrate sandbox-dev\n/u);
    expect(summary).toContain('then deploy: corepack pnpm deploy:env sandbox-dev');
  });

  it('writes the record: env, commit, time, waiting lists per database, bookmarks, snapshot; nothing secret', async () => {
    const h = await prepare([ENV]);
    expect(h.written).toHaveLength(1);
    const { file, value } = h.written[0]!;
    expect(file).toBe(RECORD);
    expect(value).toMatchObject({ format: RECORD_FORMAT, env: ENV, commit: HEAD, snapshot: SNAPSHOT });
    expect(Date.parse(value.preparedAt)).toBeGreaterThan(T0);
    expect(value.databases.map((d) => [d.key, d.db, d.pending])).toEqual([
      ['ledger', null, ['0012_relay_fees.sql']],
      ['api', D1.api, ['0040_instant_signin.sql', '0041_instant_signin_alerts.sql']],
      ['issuer', D1.issuer, []],
      ['console', D1.console, []],
      ['watchdog', D1.watchdog, []],
    ]);
    expect(value.restorePoints).toEqual([{ key: 'api', db: D1.api, dir: 'apps/api', bookmark: BOOKMARK, at: expect.any(String) }]);
    expect(Object.keys(value).sort()).toEqual(['commit', 'databases', 'env', 'format', 'preparedAt', 'restorePoints', 'snapshot']);
  });

  it('with nothing waiting: no bookmark, no snapshot, and the next command is deploy:env', async () => {
    const h = await prepare([ENV], { w: world({ ledger: [], api: [] }) });
    expect(h.code).toBe(0);
    expect(h.ran).toEqual([APP_NAMES, ...ALL_LISTS]);
    expect(h.out).toContain('  Restore points:  none needed: no D1 changes');
    expect(h.out).toContain('  Ledger snapshot: not needed: the API D1 has no change waiting');
    expect(h.out).toMatch(/Next: no database change is waiting\.[^\n]*\n {2}corepack pnpm deploy:env sandbox-dev$/u);
    expect(h.written[0]!.value.snapshot).toBeNull();
  });

  it('takes the ledger snapshot only when the API D1 changes (the comparison reads the API\'s ledger tables)', async () => {
    const h = await prepare([ENV], { w: world({ api: [], console: ['0008_console_x.sql'] }) });
    expect(h.ran).toEqual([APP_NAMES, ...ALL_LISTS, bookmark('console')]);
    expect(h.written[0]!.value.snapshot).toBeNull();
  });

  it('carries deploy:env\'s contract warning and its note on migration files changed since the last deploy tag', async () => {
    const h = await prepare([ENV], { git: { diff: 'contracts/hana-signer/src/lib.rs\napps/api/migrations/0040_instant_signin.sql' } });
    expect(h.code).toBe(0);
    expect(h.out).toContain('!!! WARNING: contracts/hana-signer changed since sandbox-dev-2026-12-08 (1 file(s)): a contract upgrade is manual');
    expect(h.out).toContain('  Note:            migration files changed since sandbox-dev-2026-12-08: apps/api/migrations/0040_instant_signin.sql');
  });

  it('a read that fails: the summary says so, no record is written, exit 1', async () => {
    const h = await prepare([ENV], { override: (s) => (s === list('issuer') ? { code: 1, output: 'Authentication error\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(h.written).toEqual([]);
    expect(h.out).toMatch(/issuer D1 \(hana-id-email-issuer-sandbox-dev\) +COULD NOT BE READ/u);
    expect(h.out).toContain(`FAILED: wrangler d1 migrations list ${D1.issuer} --remote failed (exit 1)`);
    expect(h.out).toContain('No record was written, so deploy:migrate will refuse. Nothing was changed.');
    const snap = await prepare([ENV], { override: (s) => (s === SNAP ? { code: 1, output: 'boom\n' } : undefined) });
    expect(snap.code).toBe(1);
    expect(snap.written).toEqual([]);
    expect(snap.out).toContain('  Ledger snapshot: FAILED');
    const names = await prepare([ENV], { override: (s) => (s === APP_NAMES ? { code: 0, output: 'not json\n' } : undefined) });
    expect(names.code).toBe(1);
    expect(names.out).toContain('  App names:       could not be read');
  });

  it('refuses a mainnet env, as deploy:env does, before anything is read', async () => {
    const h = await prepare([ENV], { manifest: MANIFEST.replace('"network": "testnet"', '"network": "mainnet"') });
    expect(h.code).toBe(1);
    expect(h.ran).toEqual([]);
    expect(h.written).toEqual([]);
    expect(h.out).toContain('REFUSED: envs/sandbox-dev.json is on "mainnet", not testnet: deploy:prepare acts on testnet envs only, never mainnet');
    expect(h.out).toContain('Nothing was read and no record was written.');
  });

  it('refuses what deploy:env refuses (a dirty tree, a commit that can\'t be deployed, no full check), reading nothing', async () => {
    for (const [o, msg] of [
      [{ git: { status: ' M x.ts' } }, 'the tree has uncommitted or untracked changes'],
      [{ git: { develop: OTHER } }, 'is neither origin/develop'],
      [{ stamp: null }, '--skip-verify-check'],
      [{ manifest: null }, 'envs/sandbox-dev.json does not exist'],
    ] as const) {
      const h = await prepare([ENV], o);
      expect(h.code).toBe(1);
      expect(h.ran).toEqual([]);
      expect(h.written).toEqual([]);
      expect(h.out).toContain(msg);
    }
  });

  it('refuses a local env and a bad argument list', async () => {
    await expect(prepare(['local-dev'])).rejects.toThrow(CliError);
    await expect(prepare([])).rejects.toThrow('Name one env');
    await expect(prepare([ENV, '--yes'])).rejects.toThrow(CliError);
  });
});

describe('deploy:migrate: the happy path', () => {
  it('rechecks the lists, asks, takes a fresh bookmark, applies the ledger then each D1, then compares', async () => {
    const h = await migrate([ENV]);
    expect(h.code).toBe(0);
    expect(h.ran).toEqual([...ALL_LISTS, bookmark('api'), LEDGER_APPLY, apply('api'), list('api'), COMPARE]);
    expect(h.asked).toEqual(['\nThis changes 2 databases of sandbox-dev. Type the env name (sandbox-dev) to go on: ']);
    expect(h.out).toContain('  1. usage ledger (Neon): 0012_relay_fees.sql');
    expect(h.out).toContain(`  2. api D1 (${D1.api}): 0040_instant_signin.sql, 0041_instant_signin_alerts.sql`);
    expect(h.out).toContain(`  then the ledger check, which must read "identical":\n       $ ${COMPARE}`);
    expect(h.out).toContain(`OK: usage ledger (Neon) (0012_relay_fees.sql); api D1 (${D1.api}) (0040_instant_signin.sql, 0041_instant_signin_alerts.sql); the ledger check reads identical.`);
    expect(h.out).toMatch(/Next: [^\n]*corepack pnpm deploy:env sandbox-dev$/u);
    expect(h.w.pending).toEqual({ ledger: [], api: [], issuer: [], console: [], watchdog: [] });
  });

  it('asks before anything changes: the question comes after the reads and before the first change', async () => {
    const order: string[] = [];
    const h = await migrate([ENV], { override: (s) => (order.push(s), undefined) });
    expect(h.code).toBe(0);
    // The lists are reads; the bookmark and applies come after the answer.
    expect(order.slice(0, 5)).toEqual(ALL_LISTS);
    const typed = await migrate([ENV], { answer: 'yes' });
    expect(typed.code).toBe(1);
    expect(typed.ran).toEqual(ALL_LISTS);
    expect(typed.out).toContain('Stopped: Nothing was changed.');
    const none = await migrate([ENV], { answer: '' });
    expect(none.ran).toEqual(ALL_LISTS);
    expect(none.out).toContain('Stopped: Nothing was changed. No answer was read: run it in your own terminal, or pass --yes.');
  });

  it('--yes skips the question, also without a terminal', async () => {
    const h = await migrate([ENV, '--yes'], { interactive: false });
    expect(h.code).toBe(0);
    expect(h.asked).toEqual([]);
    expect(changes(h.ran)).toEqual([LEDGER_APPLY, apply('api')]);
  });

  it('applies the D1s in deploy-check\'s order and compares only when the API D1 changed', async () => {
    const w = world({ ledger: [], api: [], console: ['0008_console_x.sql'], issuer: ['0005_issuer_x.sql'] });
    const h = await migrate([ENV], { w, record: recordOf({ snapshot: null }, world({ ledger: [], api: [], console: ['0008_console_x.sql'], issuer: ['0005_issuer_x.sql'] })) });
    expect(h.code).toBe(0);
    expect(h.ran).toEqual([...ALL_LISTS, bookmark('issuer'), bookmark('console'), apply('issuer'), list('issuer'), apply('console'), list('console')]);
    expect(h.out).not.toContain('ledger check');
  });

  it('nothing waiting in the record: says so and points at deploy:env, running nothing', async () => {
    const empty = world({ ledger: [], api: [] });
    const h = await migrate([ENV], { w: empty, record: recordOf({ snapshot: null, restorePoints: [] }, empty) });
    expect(h.code).toBe(0);
    expect(h.ran).toEqual([]);
    expect(h.out).toContain('Nothing to apply: deploy:prepare found every database up to date. Nothing was changed.');
    expect(h.out).toContain('Next: corepack pnpm deploy:env sandbox-dev');
  });

  it('a whole run: prepare\'s record is what migrate accepts', async () => {
    const w = world();
    const p = await prepare([ENV], { w });
    const h = await migrate([ENV], { w, record: p.written[0]!.value });
    expect(h.code).toBe(0);
    expect(changes(h.ran)).toEqual([LEDGER_APPLY, apply('api')]);
  });
});

describe('deploy:migrate: --dry-run', () => {
  it('prints the plan from the record and runs nothing, not even a read', async () => {
    const h = await migrate([ENV, '--dry-run'], { interactive: false });
    expect(h.code).toBe(0);
    expect(h.ran).toEqual([]);
    expect(h.asked).toEqual([]);
    expect(h.out).toContain(`       $ ${LEDGER_APPLY}`);
    expect(h.out).toContain(`       $ ${apply('api')}`);
    expect(h.out).toContain('Dry run: nothing was read or changed.');
  });
});

describe('deploy:migrate: refusals (nothing read, nothing changed)', () => {
  const refused = (h: Run, msg: string | RegExp) => {
    expect(h.code).toBe(1);
    expect(changes(h.ran)).toEqual([]);
    if (typeof msg === 'string') expect(h.out).toContain(msg);
    else expect(h.out).toMatch(msg);
  };

  it('no record', async () => {
    const h = await migrate([ENV], { record: null });
    refused(h, 'REFUSED: no record from deploy:prepare for this env (.secrets/sandbox-dev/deploy-prepare.json)');
    expect(h.ran).toEqual([]);
    expect(h.out).toContain('Run deploy:prepare first (it reads only), then this again:\n  corepack pnpm deploy:prepare sandbox-dev\n  corepack pnpm deploy:migrate sandbox-dev');
  });

  it('a stale record (over 30 minutes), and one dated in the future', async () => {
    const stale = await migrate([ENV], { at: T0 + PREPARE_MAX_AGE_MS + 1 });
    refused(stale, 'REFUSED: the record is 30 minutes old (made 2026-12-09T10:00:00.000Z); it counts for 30');
    expect(stale.ran).toEqual([]);
    const future = await migrate([ENV], { at: T0 - 10 * 60_000 });
    refused(future, 'REFUSED: the record is dated 2026-12-09T10:00:00.000Z, in the future');
  });

  it('a record of another commit, or of another env, or not a record', async () => {
    refused(await migrate([ENV], { record: recordOf({ commit: OTHER }) }), 'REFUSED: the record was made at commit 0db0232781b3, and this checkout is at 6576104a9541');
    refused(await migrate([ENV], { record: recordOf({ env: 'sandbox-other' }) }), 'REFUSED: the record is for sandbox-other, not sandbox-dev');
    refused(await migrate([ENV], { record: { format: 'x' } }), 'REFUSED: the record is not one this version of deploy:prepare writes');
    refused(await migrate([ENV], { record: recordOf({ snapshot: null }) }), 'REFUSED: the record has no ledger snapshot, and the API D1 has changes waiting');
  });

  it('the waiting migrations changed since prepare: stop, run prepare again', async () => {
    const w = world({ api: ['0040_instant_signin.sql', '0041_instant_signin_alerts.sql', '0042_instant_signin_spike_age.sql'] });
    const h = await migrate([ENV], { w });
    refused(h, `api D1 (${D1.api}): deploy:prepare listed 0040_instant_signin.sql, 0041_instant_signin_alerts.sql, now 0040_instant_signin.sql, 0041_instant_signin_alerts.sql, 0042_instant_signin_spike_age.sql`);
    expect(h.ran).toEqual(ALL_LISTS);
    expect(h.asked).toEqual([]);
    expect(h.out).toContain('Run deploy:prepare again, then this:\n  corepack pnpm deploy:prepare sandbox-dev');
    // Something applied meanwhile (by hand) counts as a change too.
    const gone = await migrate([ENV], { w: world({ ledger: [] }) });
    refused(gone, 'usage ledger (Neon): deploy:prepare listed 0012_relay_fees.sql, now none');
    // A list that can't be read stops it too.
    const unread = await migrate([ENV], { override: (s) => (s === list('watchdog') ? { code: 1, output: 'x' } : undefined) });
    refused(unread, `REFUSED: wrangler d1 migrations list ${D1.watchdog} --remote failed (exit 1)`);
  });

  it('a mainnet env, as deploy:env refuses it', async () => {
    const h = await migrate([ENV, '--yes'], { manifest: MANIFEST.replace('"network": "testnet"', '"network": "mainnet"') });
    refused(h, 'REFUSED: envs/sandbox-dev.json is on "mainnet", not testnet: deploy:migrate acts on testnet envs only, never mainnet');
    expect(h.ran).toEqual([]);
  });

  it('no terminal and no --yes: refused before anything is read', async () => {
    const h = await migrate([ENV], { interactive: false });
    refused(h, 'REFUSED: there is no terminal to ask on, and this asks you to type sandbox-dev before it changes anything: run it in your own terminal, or pass --yes');
    expect(h.ran).toEqual([]);
    expect(h.asked).toEqual([]);
  });

  it('what deploy:env refuses: a dirty tree, a commit that can\'t be deployed, no full check', async () => {
    for (const o of [{ git: { status: '?? new.sql' } }, { git: { develop: OTHER } }, { stamp: null }] as const) {
      const h = await migrate([ENV], o);
      expect(h.code).toBe(1);
      expect(h.ran).toEqual([]);
      expect(h.out).toContain('Nothing was changed.');
    }
  });

  it('a fresh bookmark that can\'t be read: nothing is changed without one', async () => {
    const h = await migrate([ENV], { override: (s) => (s === bookmark('api') ? { code: 1, output: 'x' } : undefined) });
    refused(h, `REFUSED: no Time Travel bookmark of ${D1.api} could be read (exit 1): nothing is changed without one`);
  });
});

describe('deploy:migrate: a failure part-way stops at once and says what changed', () => {
  it('the API D1\'s apply fails after the ledger: ledger changed, API partly, the rest not; no compare', async () => {
    const w = world({ console: ['0008_console_x.sql'] });
    const record = recordOf({}, world({ console: ['0008_console_x.sql'] }));
    const h = await migrate([ENV], {
      w,
      record,
      override: (s, ww) => {
        if (s === apply('api')) {
          ww.pending.api = ['0041_instant_signin_alerts.sql'];
          return { code: 1, output: '│ 0040_instant_signin.sql │ ✅ │\n│ 0041_instant_signin_alerts.sql │ ❌ │\nMigration 0041_instant_signin_alerts.sql failed\n' };
        }
        return undefined;
      },
    });
    expect(h.code).toBe(1);
    expect(h.ran).toEqual([...ALL_LISTS, bookmark('api'), bookmark('console'), LEDGER_APPLY, apply('api'), list('api')]);
    expect(h.ran).not.toContain(apply('console'));
    expect(h.ran).not.toContain(COMPARE);
    expect(h.out).toContain(`!!! STOPPED at api D1 (${D1.api}): wrangler d1 migrations apply failed (exit 1)`);
    expect(h.out).toContain('Changed by this run: usage ledger (Neon) (0012_relay_fees.sql).');
    expect(h.out).toContain(`May be partly changed: api D1 (${D1.api}) (still waiting: 0041_instant_signin_alerts.sql).`);
    expect(h.out).toContain(`Not changed: console D1 (${D1.console}).`);
    expect(h.out).toContain('Nothing more was applied and the ledger was not compared. Do not run deploy:env.');
    expect(h.out).toContain(`  corepack pnpm --dir apps/api exec wrangler d1 time-travel restore ${D1.api} --bookmark=${BOOKMARK}`);
    expect(h.out).not.toContain(`time-travel restore ${D1.console}`);
    expect(h.out).toContain('usage ledger: each file is applied in its own transaction');
  });

  it('the ledger fails first: nothing else changed, every D1 listed as not changed', async () => {
    const h = await migrate([ENV], { override: (s) => (s === LEDGER_APPLY ? { code: 1, output: 'Error: relation exists\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(changes(h.ran)).toEqual([LEDGER_APPLY]);
    expect(h.out).toContain('!!! STOPPED at usage ledger (Neon): usage-migrate failed (exit 1)');
    expect(h.out).toContain('Changed by this run: nothing.');
    expect(h.out).toContain('May be partly changed: usage ledger (Neon).');
    expect(h.out).toContain(`Not changed: api D1 (${D1.api}).`);
    expect(h.out).not.toContain('time-travel restore');
  });

  it('wrangler exits 0 but the files are still waiting (its question answered no): a failure', async () => {
    const h = await migrate([ENV], { override: (s) => (s === apply('api') ? { code: 0, output: 'About to apply 2 migration(s)\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain(`!!! STOPPED at api D1 (${D1.api}): still waiting afterwards: 0040_instant_signin.sql, 0041_instant_signin_alerts.sql`);
    expect(h.ran).not.toContain(COMPARE);
  });

  it('a migration marked ❌ with exit 0 is a failure too', async () => {
    const h = await migrate([ENV], { override: (s, w) => (s === apply('api') ? ((w.pending.api = []), { code: 0, output: '│ 0040_instant_signin.sql │ ❌ │\n' }) : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain('wrangler marked a migration failed (❌)');
  });

  it('Ctrl-C between two databases: stops before the next one', async () => {
    const h = await migrate([ENV], { interruptAfter: 7 });
    expect(h.code).toBe(1);
    expect(changes(h.ran)).toEqual([LEDGER_APPLY]);
    expect(h.out).toContain(`!!! STOPPED at api D1 (${D1.api}): interrupted (Ctrl-C) before it started`);
    expect(h.out).toContain(`Not changed: api D1 (${D1.api}).`);
  });
});

describe('deploy:migrate: the ledger check must read identical', () => {
  it('any other verdict stops it loudly, with every restore command', async () => {
    for (const [code, output] of [
      [0, '  Verdict: kept. Every row, seq, rule, index and trigger of before is there; …\n'],
      [1, '  Verdict: ROLL BACK. app_changes: 3 rows lost.\n'],
      [2, "  Verdict: can't judge. Nothing compared.\n"],
    ] as const) {
      const h = await migrate([ENV], { override: (s) => (s === COMPARE ? { code, output } : undefined) });
      expect(h.code).toBe(1);
      expect(h.out).toContain(`!!! STOPPED: the ledger check did not read "identical": ${output.trim().replace(/\n.*/su, '')} (exit ${code}).`);
      expect(h.out).toContain('!!! Every migration above was applied. Do NOT run deploy:env.');
      expect(h.out).toContain(`  corepack pnpm --dir apps/api exec wrangler d1 time-travel restore ${D1.api} --bookmark=${BOOKMARK}`);
      expect(h.out).toContain('restore the Neon branch to');
      expect(h.out).not.toContain('OK:');
    }
  });

  it('isIdentical: exit 0 and a verdict line starting "Verdict: identical"', () => {
    expect(isIdentical({ code: 0, output: '  Verdict: identical. Every row …\n' })).toBe(true);
    expect(isIdentical({ code: 0, output: '  Verdict: identical, to a snapshot already taken after 0027 (see the warning): …\n' })).toBe(true);
    expect(isIdentical({ code: 1, output: '  Verdict: identical.\n' })).toBe(false);
    expect(isIdentical({ code: 0, output: '  Verdict: kept.\n' })).toBe(false);
    expect(isIdentical({ code: 0, output: 'no verdict\n' })).toBe(false);
  });
});

describe('deploy:prepare: the readers', () => {
  it('bookmarkOf reads wrangler\'s JSON and its text, and nothing else', () => {
    expect(bookmarkOf(`{\n  "bookmark": "${BOOKMARK}"\n}`)).toBe(BOOKMARK);
    expect(bookmarkOf(`🚧 Time Traveling...\n⚠️ The current bookmark is '${BOOKMARK}'\n`)).toBe(BOOKMARK);
    expect(bookmarkOf('{"bookmark": "x; rm -rf /"}')).toBeNull();
    expect(bookmarkOf('nothing')).toBeNull();
  });

  it('snapshotPathOf reads ledger-check\'s line', () => {
    expect(snapshotPathOf(`sandbox-dev: hana-id-sandbox-dev (remote), t: snapshot written to ${SNAPSHOT}\n  app_changes: 1 rows`)).toBe(SNAPSHOT);
    expect(snapshotPathOf('nothing written')).toBeNull();
  });

  it('appsToLookAt lists test-app words and special spaces, shown visibly', () => {
    expect(appsToLookAt([{ id: 'a', name: 'Acme' }, { id: 'b', name: 'Testnet Pay' }, { id: 'c', name: 'Go Pay' }, { id: 'd', name: null }])).toEqual(['b "Testnet Pay": has "Testnet"', 'c "Go[U+2009]Pay": has a special space']);
    expect(shownName('A⠀B C')).toBe('A[U+2800]B C');
  });

  it('recordProblem refuses a record naming other databases than the manifest, odd file names, a snapshot elsewhere', () => {
    const o = { env: ENV, head: HEAD, now: T0 + 60_000, secretsEnvDir: SECRETS };
    const bad = recordOf();
    bad.databases[1] = { ...bad.databases[1]!, db: 'hana-id-other' };
    expect(recordProblem(bad, { ...o, expected: recordOf().databases })).toBe('the record names other databases than envs/sandbox-dev.json does now');
    expect(recordProblem(recordOf(), { ...o, expected: recordOf().databases.slice(1) })).toMatch(/other databases/u);
    const odd = recordOf();
    odd.databases[1] = { ...odd.databases[1]!, pending: ['--help'] };
    expect(recordProblem(odd, o)).toBe('the record is not one this version of deploy:prepare writes');
    expect(recordProblem(recordOf({ snapshot: '/tmp/x.json' }), o)).toBe("the record's ledger snapshot is not a ledger-check file in .secrets/sandbox-dev/");
    expect(recordProblem(recordOf({ snapshot: `${SECRETS}/ledger-../../x.json` }), o)).toMatch(/not a ledger-check file/u);
    expect(recordProblem(recordOf(), { ...o, expected: recordOf().databases })).toBeNull();
  });

  it('the commands come from the manifest, not the record (only the waiting files are taken from it)', async () => {
    const r = recordOf();
    r.databases[1] = { ...r.databases[1]!, dir: '/elsewhere', title: 'x' };
    const h = await migrate([ENV], { record: r });
    expect(h.code).toBe(0);
    expect(h.ran).toContain(apply('api'));
  });

  it('names the shell variables that change the account (never their values)', async () => {
    const lines: string[] = [];
    await deployMigrate([ENV, '--dry-run'], { readManifestText: () => MANIFEST, git: fakeGit(), readStamp: () => stampOf(), env: { CLOUDFLARE_ACCOUNT_ID: 'abc123secretish' }, log: (l) => lines.push(l), now: () => T0 + 60_000, secretsEnvDir: () => SECRETS, readRecord: () => recordOf() });
    expect(lines.join('\n')).toContain('shell:    set here, and passed to every command: CLOUDFLARE_ACCOUNT_ID (values not shown)');
    expect(lines.join('\n')).not.toContain('abc123secretish');
  });

  it('recordProblem accepts a fresh record of this env and commit', () => {
    expect(recordProblem(recordOf(), { env: ENV, head: HEAD, now: T0 + 60_000 })).toBeNull();
    expect(recordProblem(recordOf(), { env: ENV, head: HEAD, now: T0 + PREPARE_MAX_AGE_MS })).toBeNull();
    expect(recordProblem(recordOf(), { env: ENV, head: HEAD, now: T0 + PREPARE_MAX_AGE_MS + 1 })).toMatch(/minutes old/u);
  });
});

describe('spawnCapture (the real runner, on node -e only)', () => {
  it('keeps the output, passes the command\'s env, drops CLOUDFLARE_ENV, closes stdin', async () => {
    const dir = testTempDir('prepare-runner-');
    const prog = 'console.log("x=" + process.env.X + " cf=" + process.env.CLOUDFLARE_ENV + " tty=" + Boolean(process.stdin.isTTY)); console.error("err"); process.exit(4)';
    const r = await spawnCapture({ argv: [process.execPath, '-e', prog], env: { X: 'y' } }, { show: false }, { cwd: dir, env: { PATH: process.env.PATH, CLOUDFLARE_ENV: 'no' } });
    expect(r.code).toBe(4);
    expect(r.output).toContain('x=y cf=undefined tty=false');
    expect(r.output).toContain('err');
    const missing = await spawnCapture({ argv: ['hana-no-such-program-deploy-prepare'], env: {} }, { show: false }, { cwd: dir, env: { PATH: '' } });
    expect(missing.code).toBe(127);
  });
});
