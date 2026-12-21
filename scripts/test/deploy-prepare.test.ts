// deploy:prepare and deploy:migrate (D989). The command runner, git, the verify record, the record file and the
// question are stand-ins: no test runs wrangler, pnpm, Neon or anything on the network. What is checked: prepare runs
// only reads, in order, and prints one summary (commit, the full check, app names, waiting migrations per database,
// restore points, the snapshot, secrets not checked, the contract warning, the next command); every refusal of both;
// migrate's order (ledger, then each D1, then the comparison), its stop at the first failure with what changed and what
// didn't, the comparison that isn't identical, and the dry run that runs nothing.
import { readFileSync } from 'node:fs';
import { manifestForSharedPreflight } from './sonic-switch-manifest.ts';
import { join } from 'node:path';
import { manifestPath, repoRoot } from '@hana-id/env';
import { describe, expect, it, vi } from 'vitest';
import type { Stamp } from '../verify-stamp.mjs';
import { CliError } from '../lib/cli.ts';
import type { Cmd, GitRun, RunResult } from '../lib/deploy-env.ts';
import { showCmd } from '../lib/deploy-env.ts';
import { workerSecretNames } from '../lib/env-secrets.ts';
import { loadEnv } from '@hana-id/env';
import {
  type MigrateDeps,
  type PrepareDeps,
  type PrepareRecord,
  PREPARE_MAX_AGE_MS,
  RECORD_FILE,
  RECORD_FORMAT,
  appsToLookAt,
  bookmarkOf,
  compareSecrets,
  deployMigrate,
  deployPrepare,
  isIdentical,
  recordProblem,
  shownName,
  snapshotPathOf,
  spawnCapture,
} from '../lib/deploy-prepare.ts';
import { BOOKMARK as RUN_BOOKMARK, type OnEvent, type RunEvent, sanitizeEvent } from '../lib/run-record.ts';
import { testTempDir } from './temp.ts';
import { dotEnvFiles, fakeDotEnv } from './dotenv-fs.ts';

// This checkout's .env files are never read; a test's fake ones are (dotenv-fs.ts).
vi.mock('node:fs', async (importOriginal) => (await import('./dotenv-fs.ts')).dotEnvFs(importOriginal));

const SHELL = 'shell:    set here or in a .env file wrangler loads (file:NAME), passed to every command, values not shown; check they are meant for sandbox-dev: ';
const ENV = 'sandbox-dev';
const HEAD = '6576104a9541ae2a3d5d6378f6b2f539d00ffcf3';
const TREE = '266ac008bdae0000000000000000000000000000';
const OTHER = '0db0232781b3000000000000000000000000abcd';
// Without sandbox-dev's mainnet-demo block while its pins await the Tech Lead (sonic-switch-manifest.ts).
const MANIFEST = manifestForSharedPreflight(readFileSync(manifestPath(ENV), 'utf8'));
const T0 = Date.parse('2026-12-09T10:00:00Z');
const SECRETS = join(repoRoot, '.secrets', ENV);
const RECORD = join(SECRETS, RECORD_FILE);
const SNAPSHOT = join(SECRETS, 'ledger-snapshot-20261209T100000000Z.json');
/** deploy:migrate's own snapshot, just before the change. */
const FRESH = join(SECRETS, 'ledger-snapshot-20261209T100600000Z.json');
const BOOKMARK = '00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683';
const BOOKMARK2 = '00000086-0000024c-00004c6d-0000000000000000000000000000abcd';

const D1 = { api: 'hana-id-sandbox-dev', issuer: 'hana-id-email-issuer-sandbox-dev', console: 'hana-id-console-sandbox-dev', watchdog: 'hana-id-watchdog-sandbox-dev' } as const;
const DIRS = { api: 'apps/api', issuer: 'apps/email-issuer', console: 'apps/console', watchdog: 'apps/watchdog' } as const;
/**
 * sandbox-dev's main Cloudflare account: every command on it names it. The watchdog's name its own account (D86),
 * which on sandbox-dev is the same one (D125).
 */
const ACCOUNT = 'f0b1e2c42c3e5bd63992958a19d4abca';
const ON = `CLOUDFLARE_ACCOUNT_ID=${ACCOUNT} `;
const on = (_k: string) => ON;
const list = (k: keyof typeof D1) => `${on(k)}corepack pnpm --dir ${DIRS[k]} exec wrangler d1 migrations list ${D1[k]} --remote`;
const apply = (k: keyof typeof D1) => `${on(k)}corepack pnpm --dir ${DIRS[k]} exec wrangler d1 migrations apply ${D1[k]} --remote`;
const bookmark = (k: keyof typeof D1) => `${on(k)}corepack pnpm --dir ${DIRS[k]} exec wrangler d1 time-travel info ${D1[k]}`;
const LEDGER_LIST = `corepack pnpm --filter @hana-id/scripts run usage-migrate ${ENV}`;
const LEDGER_APPLY = `${LEDGER_LIST} --yes`;
const APP_NAMES = `${ON}corepack pnpm --dir apps/api exec wrangler d1 execute ${D1.api} --remote --json --command SELECT id, name FROM apps`;
const SNAP = `corepack pnpm --filter @hana-id/scripts run ledger-check ${ENV} snapshot --remote`;
const COMPARE = `corepack pnpm --filter @hana-id/scripts run ledger-check ${ENV} compare --remote --before ${FRESH}`;
const ALL_LISTS = [LEDGER_LIST, list('api'), list('issuer'), list('console'), list('watchdog')];
/** sandbox-dev's Workers with secrets, as deploy:prepare reads their names (workerTargets' order). */
const WORKERS = { api: 'hana-id-api-sandbox-dev', issuer: 'hana-id-email-issuer-sandbox-dev', console: 'hana-id-console-sandbox-dev', admin: 'hana-id-admin-sandbox-dev', watchdog: 'hana-id-watchdog-sandbox-dev' } as const;
const WORKER_DIRS = { api: 'apps/api', issuer: 'apps/email-issuer', console: 'apps/console', admin: 'apps/admin', watchdog: 'apps/watchdog' } as const;
const secretList = (w: keyof typeof WORKERS) => `${on(w)}corepack pnpm --dir ${WORKER_DIRS[w]} exec wrangler secret list --name ${WORKERS[w]} --format json`;
const SECRET_LISTS = (['api', 'issuer', 'console', 'admin', 'watchdog'] as const).map(secretList);
/** Each Worker's deployed secret names: every required one of this build, no optional one. */
const deployedSecrets = (): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const x of workerSecretNames(loadEnv(ENV))) if (x.required) (out[x.worker] ??= []).push(x.name);
  return out;
};

/** The checkout as git reports it; a test may change it mid-run (a git pull, a new file). */
interface GitState {
  head?: string;
  status?: string;
  develop?: string | null;
  tags?: string[];
  diff?: string;
}

function fakeGit(o: GitState = {}): GitRun {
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
  /** The file ledger-check says it wrote. */
  snapshotFile: string;
  /** Each Worker's secret names, as `wrangler secret list` answers (by our Worker id). */
  secrets: Record<string, string[]>;
}

const world = (o: Partial<World['pending']> = {}): World => ({
  pending: { ledger: ['0012_relay_fees.sql'], api: ['0040_instant_signin.sql', '0041_instant_signin_alerts.sql'], issuer: [], console: [], watchdog: [], ...o },
  apps: [{ id: 'app_1', name: 'Acme Wallet' }],
  snapshotFile: SNAPSHOT,
  secrets: deployedSecrets(),
});

// The outputs below are the shapes the real tools printed on sandbox-dev (2026-12-09; docs/go-live-after-freeze.md).
const box = (header: string, rows: string[][]): string => {
  const cols = [header.split('|').map((h) => h.trim()), ...rows];
  const w = cols[0]!.map((_, i) => Math.max(...cols.map((r) => [...r[i]!].length)));
  const line = (r: string[]) => `│ ${r.map((c, i) => c.padEnd(w[i]! - [...c].length + c.length)).join(' │ ')} │`;
  const rule = (l: string, m: string, r: string) => `${l}${w.map((n) => '─'.repeat(n + 2)).join(m)}${r}`;
  return [rule('┌', '┬', '┐'), line(cols[0]!), rule('├', '┼', '┤'), ...rows.map(line), rule('└', '┴', '┘')].join('\n');
};

/** `wrangler d1 migrations list <db> --remote`. */
const listOutput = (files: string[]): string =>
  files.length ? `Migrations to be applied:\n${box('Name', files.map((f) => [f]))}\n` : '✅ No migrations to apply!\n';

/** `wrangler d1 migrations apply <db> --remote` under CI: the list, the question answered by itself, then per file a status table of all of them. */
function applyOutput(db: string, files: string[], failAt = -1): string {
  const out = [`Migrations to be applied:\n${box('name', files.map((f) => [f]))}`, `? About to apply ${files.length} migration(s)`, 'Your database may not be available to serve requests during the migration, continue?', '🤖 Using fallback value in non-interactive context: yes'];
  for (let i = 0; i < files.length; i++) {
    out.push(`🌀 Executing on remote database ${db} (0f1e2d3c-0000-4000-8000-000000000000):`, '🌀 To execute on your local development database, remove the --remote flag from your wrangler command.');
    if (i === failAt) {
      out.push(box('name | status', files.map((f, j) => [f, j < i ? '✅' : j === i ? '❌' : '🕒️'])), `Migration ${files[i]} failed with the following errors:`);
      break;
    }
    out.push(`🚣 Executed ${3 + i} commands in 2.${i}ms`, box('name | status', files.map((f, j) => [f, j <= i ? '✅' : '🕒️'])));
  }
  return `${out.join('\n')}\n`;
}

/** `wrangler d1 time-travel info <db>` (text). */
const bookmarkOutput = (db: string, b: string): string => `🚧 Time Traveling...\n⚠️ The current bookmark is '${b}'\n⚡️ To restore to this specific bookmark, run:\n \`wrangler d1 time-travel restore ${db} --bookmark=${b}\`\n`;

/** `ledger-check <env> compare` on sandbox-dev (every snapshot there is after 0027). */
const compareOutput = (verdict: string): string =>
  `${ENV}: ${D1.api} (remote), 2026-12-09T10:07:00.000Z: snapshot written to ${join(SECRETS, 'ledger-after-20261209T100700000Z.json')}\n  app_changes: 35 rows, max(seq) 35, sha256 ab\nCompared with ${FRESH} (2026-12-09T10:06:00.000Z):\n  WARNING: the snapshot before already has 0027's triggers: it was taken after the migration, so this comparison proves nothing about 0027.\n  ${verdict}\n`;
const IDENTICAL = 'Verdict: identical, to a snapshot already taken after 0027 (see the warning): it says nothing about the migration itself.';

/** What each command answers, from `w`; an apply empties its database's list. */
function respond(w: World, c: Cmd): RunResult {
  const s = showCmd(c);
  const key = (Object.keys(D1) as (keyof typeof D1)[]).find((k) => s.includes(` ${D1[k]} `) || s.endsWith(` ${D1[k]}`));
  if (s === LEDGER_LIST) return { code: 0, output: w.pending.ledger.length ? `pending on ${ENV}: ${w.pending.ledger.join(', ')} (run again with --yes to apply)\n` : `${ENV} is up to date (11 applied)\n` };
  if (s === LEDGER_APPLY) {
    const done = w.pending.ledger;
    w.pending.ledger = [];
    return { code: 0, output: `${done.map((f) => `applied ${f}`).join('\n')}\n${ENV}: applied ${done.length} migration(s)\n` };
  }
  const worker = (Object.keys(WORKERS) as (keyof typeof WORKERS)[]).find((k) => s === secretList(k));
  if (worker) return { code: 0, output: `${JSON.stringify((w.secrets[worker] ?? []).map((name) => ({ name, type: 'secret_text' })), null, 2)}\n` };
  if (s === APP_NAMES) return { code: 0, output: `${JSON.stringify([{ results: w.apps, success: true }])}\n` };
  if (s === SNAP) return { code: 0, output: `${ENV}: ${D1.api} (remote), 2026-12-09T10:00:00.000Z: snapshot written to ${w.snapshotFile}\n  app_changes: 35 rows, max(seq) 35, sha256 ab\n` };
  if (s.startsWith(`corepack pnpm --filter @hana-id/scripts run ledger-check ${ENV} compare`)) return { code: 0, output: compareOutput(IDENTICAL) };
  if (key && s.includes('migrations list')) return { code: 0, output: listOutput(w.pending[key]) };
  if (key && s.includes('migrations apply')) {
    const done = w.pending[key];
    w.pending[key] = [];
    return { code: 0, output: done.length ? applyOutput(D1[key], done) : '✅ No migrations to apply!\n' };
  }
  if (key && s.includes('time-travel info')) return { code: 0, output: bookmarkOutput(D1[key], key === 'api' ? BOOKMARK : BOOKMARK2) };
  throw new Error(`unexpected command ${s}`);
}

interface Run {
  code: number;
  ran: string[];
  out: string;
  asked: string[];
  written: { file: string; value: PrepareRecord }[];
}

async function prepare(argv: string[], o: { w?: World; git?: Parameters<typeof fakeGit>[0]; manifest?: string | null; stamp?: Stamp | null; env?: NodeJS.ProcessEnv; dotEnv?: (() => string[]) | 'files'; override?: (s: string) => RunResult | undefined; onEvent?: OnEvent } = {}): Promise<Run> {
  const w = o.w ?? world();
  const ran: string[] = [];
  const lines: string[] = [];
  const written: Run['written'] = [];
  let t = T0;
  const deps: PrepareDeps = {
    readManifestText: () => (o.manifest === undefined ? MANIFEST : o.manifest),
    git: fakeGit(o.git),
    readStamp: () => (o.stamp === undefined ? stampOf() : o.stamp),
    env: o.env ?? {},
    // The test's scan, or none (`null`, the only opt-out; dotEnvScanOf); 'files': the real scan (on dotenv-fs.ts's fakes).
    ...(o.dotEnv === 'files' ? {} : { dotEnv: o.dotEnv ?? null }),
    run: async (c) => {
      const s = showCmd(c);
      ran.push(s);
      return o.override?.(s) ?? respond(w, c);
    },
    log: (l) => lines.push(l),
    now: () => (t += 1000),
    secretsEnvDir: () => SECRETS,
    writeRecord: (file, value) => written.push({ file, value: structuredClone(value) }),
    ...(o.onEvent ? { onEvent: o.onEvent } : {}),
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
  o: {
    w?: World;
    record?: unknown;
    git?: GitState;
    manifest?: string | null;
    stamp?: Stamp | null;
    answer?: string;
    interactive?: boolean;
    at?: number;
    override?: (s: string, w: World, g: GitState) => RunResult | undefined;
    interruptAfter?: number;
    /** What happens while the question waits (another session, a git pull, the clock). */
    whileAsked?: (w: World, g: GitState) => number | void;
    env?: NodeJS.ProcessEnv;
    dotEnv?: () => string[];
    onEvent?: OnEvent;
  } = {},
): Promise<Run & { w: World }> {
  const w = o.w ?? world();
  w.snapshotFile = FRESH;
  const g: GitState = { ...o.git };
  const ran: string[] = [];
  const lines: string[] = [];
  const asked: string[] = [];
  const read: string[] = [];
  let t = o.at ?? T0 + 5 * 60_000;
  const deps: MigrateDeps = {
    readManifestText: () => (o.manifest === undefined ? MANIFEST : o.manifest),
    git: fakeGit(g),
    readStamp: () => (o.stamp === undefined ? stampOf() : o.stamp),
    env: o.env ?? {},
    dotEnv: o.dotEnv ?? null,
    run: async (c) => {
      const s = showCmd(c);
      ran.push(s);
      return o.override?.(s, w, g) ?? respond(w, c);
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
      const waited = o.whileAsked?.(w, g);
      if (typeof waited === 'number') t += waited;
      return o.answer ?? ENV;
    },
    interactive: () => o.interactive ?? true,
    interrupted: () => o.interruptAfter !== undefined && ran.length >= o.interruptAfter,
    ...(o.onEvent ? { onEvent: o.onEvent } : {}),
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
    expect(h.ran).toEqual([APP_NAMES, ...ALL_LISTS, ...SECRET_LISTS, bookmark('api'), SNAP]);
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
    expect(summary).toContain('  Secrets (names only, from wrangler secret list; no value or secret file is read):');
    expect(summary).toContain('    optional, not set: api FINGERPRINT_SALT_KEY (needed for: instant sign-in)');
    expect(summary).toContain('    every secret this build needs is set on the deployed Workers');
    expect(summary).not.toContain('MISSING');
    expect(summary).toContain('  Record:          .secrets/sandbox-dev/deploy-prepare.json (for deploy:migrate: this commit only, for 30 minutes)');
    expect(summary).toMatch(/Next: apply the 4 database changes above[^\n]*\n {2}corepack pnpm deploy:migrate sandbox-dev\n/u);
    expect(summary).toContain('Then deploy: corepack pnpm deploy:env sandbox-dev');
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
    expect(h.ran).toEqual([APP_NAMES, ...ALL_LISTS, ...SECRET_LISTS]);
    expect(h.out).toContain('  Restore points:  none needed: no D1 changes');
    expect(h.out).toContain('  Ledger snapshot: not needed: the API D1 has no change waiting');
    expect(h.out).toMatch(/Next: no database change is waiting\.[^\n]*\n {2}corepack pnpm deploy:env sandbox-dev$/u);
    expect(h.written[0]!.value.snapshot).toBeNull();
  });

  it('takes the ledger snapshot only when the API D1 changes (the comparison reads the API\'s ledger tables)', async () => {
    const h = await prepare([ENV], { w: world({ api: [], console: ['0008_console_x.sql'] }) });
    expect(h.ran).toEqual([APP_NAMES, ...ALL_LISTS, ...SECRET_LISTS, bookmark('console')]);
    expect(h.written[0]!.value.snapshot).toBeNull();
  });

  it('names a secret this build needs that a deployed Worker lacks (by name only), and a Worker it could not read', async () => {
    const w = world();
    w.secrets.api = w.secrets.api!.filter((n) => n !== 'VAULT_KEK');
    const h = await prepare([ENV], { w, override: (s) => (s === secretList('watchdog') ? { code: 1, output: 'Authentication error [code: 10000]\n' } : undefined) });
    expect(h.code).toBe(0);
    expect(h.out).toContain('    MISSING on the deployed api Worker: VAULT_KEK');
    expect(h.out).toContain('    not checked: watchdog: its secret names could not be read (exit 1); on its own Cloudflare account?');
    expect(h.out).toContain("!!! WARNING: this build needs secrets the deployed Workers don't have: api VAULT_KEK.");
    expect(h.out).toContain('Then add the secrets named MISSING above (env-secrets), then deploy: corepack pnpm deploy:env sandbox-dev');
    expect(h.out).not.toContain('every secret this build needs is set');
    // The record is still written: secrets are added by hand between deploy:migrate and deploy:env.
    expect(h.written).toHaveLength(1);
  });

  it('compareSecrets: the standby slot counts for the identity key; a KMS-only name is never asked for', () => {
    const f = compareSecrets(
      [
        { worker: 'api', name: 'IDENTITY_SIGNING_KEY', required: true, alsoAs: 'IDENTITY_SIGNING_KEY_STANDBY' },
        { worker: 'issuer', name: 'ISSUER_SIGNING_KEY', required: false, neverOnWorker: true },
        { worker: 'api', name: 'FINGERPRINT_SALT_KEY', required: false, neededFor: 'instant sign-in' },
      ],
      new Map([['api', ['IDENTITY_SIGNING_KEY_STANDBY']], ['issuer', []]]),
    );
    expect(f).toEqual({ missing: [], optional: ['api FINGERPRINT_SALT_KEY (needed for: instant sign-in)'], off: [], unread: [] });
  });

  it('compareSecrets: an unset alert-channel secret is "not set" with what that means, never MISSING (2026-12-09)', () => {
    const f = compareSecrets(
      [
        { worker: 'watchdog', name: 'SLACK_WEBHOOK_URL', required: false, neededFor: 'the Slack alert channel', whenUnset: 'the Slack alert channel is off' },
        { worker: 'watchdog', name: 'HEARTBEAT_URL', required: true },
      ],
      new Map([['watchdog', []]]),
    );
    expect(f).toEqual({ missing: [{ worker: 'watchdog', name: 'HEARTBEAT_URL' }], optional: [], off: ['the Slack alert channel is off (watchdog SLACK_WEBHOOK_URL; not needed to deploy)'], unread: [] });
    // Set: nothing to say.
    expect(compareSecrets([{ worker: 'watchdog', name: 'SLACK_WEBHOOK_URL', required: false, whenUnset: 'x' }], new Map([['watchdog', ['SLACK_WEBHOOK_URL']]])).off).toEqual([]);
  });

  it("the parked Slack channel (no SLACK_WEBHOOK_URL on the watchdog) is reported as off, not as a secret to add before deploying", async () => {
    const w = world();
    expect(w.secrets.watchdog).not.toContain('SLACK_WEBHOOK_URL');
    const h = await prepare([ENV], { w });
    expect(h.code).toBe(0);
    expect(h.out).toContain('    not set: the Slack alert channel is off (watchdog SLACK_WEBHOOK_URL; not needed to deploy)');
    expect(h.out).not.toContain('MISSING');
    expect(h.out).not.toContain("!!! WARNING: this build needs secrets the deployed Workers don't have");
    expect(h.out).toContain('    every secret this build needs is set on the deployed Workers');
    expect(h.out).toMatch(/Then deploy: corepack pnpm deploy:env sandbox-dev$/mu);
  });

  it('a secret the watchdog really needs to run is still MISSING with the warning (HEARTBEAT_URL, its pager)', async () => {
    const w = world();
    w.secrets.watchdog = w.secrets.watchdog!.filter((n) => n !== 'HEARTBEAT_URL' && n !== 'NTFY_TOPIC_URL');
    const h = await prepare([ENV], { w });
    expect(h.out).toContain('    MISSING on the deployed watchdog Worker: NTFY_TOPIC_URL');
    expect(h.out).toContain('    MISSING on the deployed watchdog Worker: HEARTBEAT_URL');
    expect(h.out).toContain("!!! WARNING: this build needs secrets the deployed Workers don't have: watchdog NTFY_TOPIC_URL, watchdog HEARTBEAT_URL.");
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
    // Lists (before the question), then a fresh bookmark and snapshot, then per database: its list again, its apply
    // (and a D1's list after it); then the comparison against the fresh snapshot.
    expect(h.ran).toEqual([...ALL_LISTS, SNAP, bookmark('api'), LEDGER_LIST, LEDGER_APPLY, list('api'), apply('api'), list('api'), COMPARE]);
    expect(h.asked).toEqual(['\nThis changes 2 databases of sandbox-dev. Type the env name (sandbox-dev) to go on: ']);
    expect(h.out).toContain('  1. usage ledger (Neon): 0012_relay_fees.sql');
    expect(h.out).toContain(`  2. api D1 (${D1.api}): 0040_instant_signin.sql, 0041_instant_signin_alerts.sql`);
    expect(h.out).toContain('  then the ledger check, which must read "identical", against a ledger snapshot taken just before the first change:');
    expect(h.out).toContain('Before each database it checks again that this checkout is unchanged and that exactly the listed files are waiting.');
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
    expect(h.ran).toEqual([...ALL_LISTS, bookmark('issuer'), bookmark('console'), list('issuer'), apply('issuer'), list('issuer'), list('console'), apply('console'), list('console')]);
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
    // The snapshot came first (runbook order) and changes nothing; no apply ran.
    expect(h.ran).toContain(SNAP);
    expect(changes(h.ran)).toEqual([]);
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
          return { code: 1, output: applyOutput(D1.api, ['0040_instant_signin.sql', '0041_instant_signin_alerts.sql'], 1) };
        }
        return undefined;
      },
    });
    expect(h.code).toBe(1);
    expect(h.ran).toEqual([...ALL_LISTS, SNAP, bookmark('api'), bookmark('console'), LEDGER_LIST, LEDGER_APPLY, list('api'), apply('api'), list('api')]);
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
    // Asked on a terminal and answered no: the list and the question, then exit 0 with nothing applied.
    const declined = `Migrations to be applied:\n${box('name', [['0040_instant_signin.sql'], ['0041_instant_signin_alerts.sql']])}\n? About to apply 2 migration(s)\nYour database may not be available to serve requests during the migration, continue? › no\n`;
    const h = await migrate([ENV], { override: (s) => (s === apply('api') ? { code: 0, output: declined } : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain(`!!! STOPPED at api D1 (${D1.api}): still waiting afterwards: 0040_instant_signin.sql, 0041_instant_signin_alerts.sql`);
    expect(h.ran).not.toContain(COMPARE);
  });

  it('a migration marked ❌ with exit 0 is a failure too', async () => {
    const h = await migrate([ENV], { override: (s, w) => (s === apply('api') ? ((w.pending.api = []), { code: 0, output: applyOutput(D1.api, ['0040_instant_signin.sql', '0041_instant_signin_alerts.sql'], 0) }) : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain('wrangler marked a migration failed (❌)');
  });

  it('wrangler says "No migrations to apply!" after the check found them waiting: another run may have applied them; stops', async () => {
    // Applied by someone else in the seconds between the re-list and the apply.
    const h = await migrate([ENV], { override: (s, w) => (s === apply('api') ? ((w.pending.api = []), { code: 0, output: '✅ No migrations to apply!\n' }) : undefined) });
    expect(h.code).toBe(1);
    expect(h.ran).toEqual([...ALL_LISTS, SNAP, bookmark('api'), LEDGER_LIST, LEDGER_APPLY, list('api'), apply('api'), list('api')]);
    expect(h.out).toContain(`!!! STOPPED at api D1 (${D1.api}): wrangler applied nothing ("No migrations to apply!"): the files may already have been applied by another run since the check just before. Find out what applied them before going on`);
    expect(h.out).toContain(`May be partly changed: api D1 (${D1.api}) (not by this run; nothing is waiting now).`);
    expect(h.out).not.toContain('changed beyond the approved list');
    expect(h.out).toContain(`time-travel restore ${D1.api} --bookmark=${BOOKMARK}`);
    expect(h.ran).not.toContain(COMPARE);
    // Still waiting when read again, or unreadable: said as it is.
    const still = await migrate([ENV], { override: (s) => (s === apply('api') ? { code: 0, output: '✅ No migrations to apply!\n' } : undefined) });
    expect(still.code).toBe(1);
    expect(still.out).toContain('(not by this run; still waiting now: 0040_instant_signin.sql, 0041_instant_signin_alerts.sql).');
    let lists = 0;
    const unread = await migrate([ENV], {
      override: (s) => (s === apply('api') ? { code: 0, output: '✅ No migrations to apply!\n' } : s === list('api') && ++lists === 3 ? { code: 1, output: 'x' } : undefined),
    });
    expect(unread.code).toBe(1);
    expect(unread.out).toContain('(not by this run; what is waiting now could not be read).');
  });

  it('Ctrl-C between two databases: stops before the next one', async () => {
    const h = await migrate([ENV], { interruptAfter: 9 });
    expect(h.code).toBe(1);
    expect(changes(h.ran)).toEqual([LEDGER_APPLY]);
    expect(h.out).toContain(`!!! STOPPED at api D1 (${D1.api}): interrupted (Ctrl-C) before it started`);
    expect(h.out).toContain(`Not changed: api D1 (${D1.api}).`);
  });
});

describe('deploy:migrate: never applies what the person did not see (PR 264 review, H1, M2)', () => {
  it('a migration file appearing while the question waits: stops before the first change', async () => {
    const h = await migrate([ENV], {
      whileAsked: (w, g) => {
        g.status = '?? apps/api/migrations/0043_y.sql';
        w.pending.api.push('0043_y.sql');
      },
    });
    expect(h.code).toBe(1);
    expect(changes(h.ran)).toEqual([]);
    expect(h.out).toContain('REFUSED: the checkout has uncommitted or untracked changes now (a new migration file, say): nothing is applied from a checkout other than the one prepared');
  });

  it('HEAD moving while the question waits (a git pull): stops before the first change', async () => {
    const h = await migrate([ENV], { whileAsked: (_w, g) => void (g.head = OTHER) });
    expect(h.code).toBe(1);
    expect(changes(h.ran)).toEqual([]);
    expect(h.out).toContain('REFUSED: HEAD is now 0db0232781b3, not the prepared 6576104a9541');
  });

  it('HEAD moving part-way: stops before the next database, saying what changed', async () => {
    const w = world({ console: ['0008_console_x.sql'] });
    const h = await migrate([ENV], {
      w,
      record: recordOf({}, world({ console: ['0008_console_x.sql'] })),
      override: (s, _w, g) => {
        if (s === apply('api')) g.head = OTHER;
        return undefined;
      },
    });
    expect(h.code).toBe(1);
    expect(changes(h.ran)).toEqual([LEDGER_APPLY, apply('api')]);
    expect(h.out).toContain(`!!! STOPPED at console D1 (${D1.console}): before it started: HEAD is now 0db0232781b3, not the prepared 6576104a9541`);
    expect(h.out).toMatch(/Changed by this run: usage ledger \(Neon\) \(0012_relay_fees\.sql\); api D1/u);
    expect(h.out).toContain(`Not changed: console D1 (${D1.console}).`);
  });

  it('a file added to a later database\'s list after the answer (without touching this checkout): stops before that database', async () => {
    const h = await migrate([ENV], { override: (s, w) => (s === LEDGER_APPLY ? void w.pending.api.push('0043_y.sql') : undefined) ?? undefined });
    expect(h.code).toBe(1);
    expect(changes(h.ran)).toEqual([LEDGER_APPLY]);
    expect(h.out).toContain(`!!! STOPPED at api D1 (${D1.api}): before it started: waiting now 0040_instant_signin.sql, 0041_instant_signin_alerts.sql, 0043_y.sql, not the approved 0040_instant_signin.sql, 0041_instant_signin_alerts.sql`);
  });

  it('a D1 apply that lists an extra file: stops with "changed beyond the approved list"', async () => {
    const files = ['0040_instant_signin.sql', '0041_instant_signin_alerts.sql', '0043_y.sql'];
    const h = await migrate([ENV], { override: (s, w) => (s === apply('api') ? ((w.pending.api = []), { code: 0, output: applyOutput(D1.api, files) }) : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain(`!!! STOPPED at api D1 (${D1.api}): changed beyond the approved list: wrangler's apply listed 0040_instant_signin.sql, 0041_instant_signin_alerts.sql, 0043_y.sql (approved: 0040_instant_signin.sql, 0041_instant_signin_alerts.sql)`);
    expect(h.out).toContain(`May be partly changed: api D1 (${D1.api}).`);
    expect(h.ran).not.toContain(COMPARE);
  });

  it('the ledger exiting 0 having applied another set: stops ("changed beyond the approved list")', async () => {
    const h = await migrate([ENV], { override: (s, w) => (s === LEDGER_APPLY ? ((w.pending.ledger = []), { code: 0, output: `applied 0012_relay_fees.sql\napplied 0013_more.sql\n${ENV}: applied 2 migration(s)\n` }) : undefined) });
    expect(h.code).toBe(1);
    expect(changes(h.ran)).toEqual([LEDGER_APPLY]);
    expect(h.out).toContain('!!! STOPPED at usage ledger (Neon): changed beyond the approved list: usage-migrate applied 0012_relay_fees.sql, 0013_more.sql (approved: 0012_relay_fees.sql)');
    expect(h.out).toContain('May be partly changed: usage ledger (Neon) (applied: 0012_relay_fees.sql, 0013_more.sql).');
  });

  it('a D1 apply that worked but whose list then can\'t be read: stops', async () => {
    let applied = false;
    const h = await migrate([ENV], {
      override: (s) => {
        if (s === apply('api')) applied = true;
        return applied && s === list('api') ? { code: 1, output: 'Authentication error\n' } : undefined;
      },
    });
    expect(h.code).toBe(1);
    expect(h.out).toContain(`!!! STOPPED at api D1 (${D1.api}): the list could not be read again afterwards`);
    expect(h.out).toContain(`May be partly changed: api D1 (${D1.api}) (what is still waiting could not be read).`);
  });

  it('the record grows too old while the question waits: refused after the answer, nothing changed', async () => {
    const h = await migrate([ENV], { whileAsked: () => 40 * 60_000 });
    expect(h.code).toBe(1);
    expect(changes(h.ran)).toEqual([]);
    expect(h.out).toMatch(/REFUSED: the record is now 4\d minutes old \(made 2026-12-09T10:00:00\.000Z; the question waited\); it counts for 30/u);
  });
});

describe('deploy:migrate: the ledger check must read identical', () => {
  it('ROLL BACK, can\'t judge, or no verdict line: stops loudly, with every restore command', async () => {
    for (const [code, verdict, shown] of [
      [1, 'Verdict: ROLL BACK. app_changes: 3 rows lost.', 'Verdict: ROLL BACK. app_changes: 3 rows lost.'],
      [2, "Verdict: can't judge. Nothing compared: don't restore on this; fix what is named above and run compare again.", "Verdict: can't judge."],
      [0, 'nothing compared', 'no verdict line'],
    ] as const) {
      const h = await migrate([ENV], { override: (s) => (s === COMPARE ? { code, output: compareOutput(verdict) } : undefined) });
      expect(h.code).toBe(1);
      expect(h.out).toContain(`!!! STOPPED: the ledger check did not read "identical": ${shown}`);
      expect(h.out).toContain(`(exit ${code}).`);
      expect(h.out).toContain('!!! Every migration above was applied. Do NOT run deploy:env.');
      expect(h.out).toContain(`  corepack pnpm --dir apps/api exec wrangler d1 time-travel restore ${D1.api} --bookmark=${BOOKMARK}`);
      expect(h.out).toContain('restore the Neon branch to');
      expect(h.out).not.toContain('OK:');
    }
  });

  it('kept: stops (exit 1) with its own plain message, what to check and the next command, and no restore command', async () => {
    const kept = 'Verdict: kept. Every row, seq, rule, index and trigger of before is there; the differences above are rows written or moved on by the running jobs since the first snapshot, each only as a job moves it.';
    const h = await migrate([ENV], { override: (s) => (s === COMPARE ? { code: 0, output: compareOutput(kept) } : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain('STOPPED: the ledger check read "kept", not "identical"');
    expect(h.out).toContain('none changed or lost');
    expect(h.out).toContain('What to check: the rows the comparison names above are the env\'s own recent writes');
    expect(h.out).toContain('If they are: the migrations are fine. Next: corepack pnpm deploy:env sandbox-dev');
    expect(h.out).not.toContain('time-travel restore');
    expect(h.out).not.toContain('!!!');
    expect(h.out).not.toContain('OK:');
  });

  it('compares against its own fresh snapshot, taken after the answer and before the bookmarks, not prepare\'s', async () => {
    const h = await migrate([ENV]);
    expect(h.code).toBe(0);
    // Snapshot, then bookmarks (the "Ledger rebuild" runbook's order): a restore to a bookmark brings back all it saw.
    expect(h.ran.indexOf(SNAP)).toBeLessThan(h.ran.indexOf(bookmark('api')));
    expect(h.ran.indexOf(bookmark('api'))).toBeLessThan(h.ran.indexOf(LEDGER_APPLY));
    expect(h.ran).toContain(COMPARE);
    expect(h.ran.join('\n')).not.toContain(`--before ${SNAPSHOT}`);
    // A snapshot that fails, or one written outside .secrets/<env>/: nothing is changed.
    const failed = await migrate([ENV], { override: (s) => (s === SNAP ? { code: 1, output: 'boom\n' } : undefined) });
    expect(failed.code).toBe(1);
    expect(changes(failed.ran)).toEqual([]);
    expect(failed.out).toContain('REFUSED: the ledger snapshot failed (exit 1): nothing is changed without one');
    const elsewhere = await migrate([ENV], { override: (s) => (s === SNAP ? { code: 0, output: 'snapshot written to /tmp/ledger-x.json\n' } : undefined) });
    expect(changes(elsewhere.ran)).toEqual([]);
    expect(elsewhere.out).toContain('not a ledger-check file in .secrets/sandbox-dev/');
  });

  it('isIdentical: exit 0 and a verdict line starting "Verdict: identical"', () => {
    expect(isIdentical({ code: 0, output: '  Verdict: identical. Every row …\n' })).toBe(true);
    expect(isIdentical({ code: 0, output: '  Verdict: identical, to a snapshot already taken after 0027 (see the warning): …\n' })).toBe(true);
    expect(isIdentical({ code: 1, output: '  Verdict: identical.\n' })).toBe(false);
    expect(isIdentical({ code: 0, output: '  Verdict: kept.\n' })).toBe(false);
    expect(isIdentical({ code: 0, output: 'no verdict\n' })).toBe(false);
  });
});

describe("deploy:prepare and deploy:migrate: the manifest's Cloudflare account (2026-12-09)", () => {
  const withoutAccount = (() => {
    const raw = JSON.parse(MANIFEST) as { cloudflare: Record<string, unknown> };
    const { accountId: _a, ...cloudflare } = raw.cloudflare;
    return JSON.stringify({ ...raw, cloudflare });
  })();

  it("every read names its account: the API's for its Workers and D1s, the watchdog's own for its D1 and secret list", async () => {
    const h = await prepare([ENV]);
    expect(h.code).toBe(0);
    const wrangler = h.ran.filter((r) => r.includes('exec wrangler'));
    expect(wrangler.every((r) => r.startsWith(ON))).toBe(true);
    expect(wrangler).toHaveLength(1 + 4 + 5 + 1); // app names, 4 D1 lists, 5 secret lists, 1 bookmark
    // A watchdog on its own account: its two reads name that account (PR 273's review: `d1 migrations list --remote`
    // asks the login before it reads the config's account_id), the rest the API's.
    const WD = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
    const raw = JSON.parse(MANIFEST) as { watchdog: { cloudflare: Record<string, unknown> } };
    const { sameAccountAsApi: _s, ...wdc } = raw.watchdog.cloudflare;
    const own = JSON.stringify({ ...raw, watchdog: { ...raw.watchdog, cloudflare: { ...wdc, accountId: WD } } });
    const w = world();
    const asApi = (s: string) => (s.startsWith(`CLOUDFLARE_ACCOUNT_ID=${WD} `) ? respond(w, { argv: s.replace(`CLOUDFLARE_ACCOUNT_ID=${WD} `, '').split(' '), env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT } }) : undefined);
    const o = await prepare([ENV], { w, manifest: own, override: asApi });
    expect(o.code).toBe(0);
    expect(o.ran.filter((r) => r.includes('apps/watchdog'))).toEqual([`CLOUDFLARE_ACCOUNT_ID=${WD} ${list('watchdog').slice(ON.length)}`, `CLOUDFLARE_ACCOUNT_ID=${WD} ${secretList('watchdog').slice(ON.length)}`]);
    // The Neon ledger and the snapshot run through scripts that are not wrangler: nothing added.
    expect(h.ran.filter((r) => r.includes('@hana-id/scripts')).every((r) => !r.includes('CLOUDFLARE_ACCOUNT_ID'))).toBe(true);
  });

  it('every apply and bookmark of deploy:migrate on the API account names it', async () => {
    const h = await migrate([ENV, '--yes']);
    expect(h.code).toBe(0);
    expect(h.ran).toContain(apply('api'));
    expect(apply('api').startsWith(ON)).toBe(true);
    expect(h.ran).toContain(bookmark('api'));
    expect(bookmark('api').startsWith(ON)).toBe(true);
  });

  it("deploy:migrate's watchdog D1: its list, bookmark and apply name the watchdog's account (PR 273's review)", async () => {
    const pending = { ledger: [], api: [], watchdog: ['0009_watchdog_x.sql'] };
    const h = await migrate([ENV], { w: world(pending), record: recordOf({ snapshot: null }, world(pending)) });
    expect(h.code).toBe(0);
    expect(h.ran).toEqual([...ALL_LISTS, bookmark('watchdog'), list('watchdog'), apply('watchdog'), list('watchdog')]);
    for (const r of h.ran.filter((x) => x.includes('apps/watchdog'))) expect(r.startsWith(`CLOUDFLARE_ACCOUNT_ID=${ACCOUNT} `)).toBe(true);
  });

  it("a manifest without cloudflare.accountId: the API's commands as before, naming no account; the watchdog's name its own", async () => {
    const w = world();
    // The fakes answer by the command as shown with the account; here each command is the same without it.
    const asWith = (s: string) => (s.includes('exec wrangler') && !s.includes('watchdog') ? respond(w, { argv: s.split(' '), env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT } }) : undefined);
    const h = await prepare([ENV], { w, manifest: withoutAccount, override: asWith });
    expect(h.code).toBe(0);
    expect(h.ran.filter((r) => r.includes('CLOUDFLARE_ACCOUNT_ID'))).toEqual([list('watchdog'), secretList('watchdog')]);
    expect(h.ran).toContain(`corepack pnpm --dir apps/api exec wrangler d1 migrations list ${D1.api} --remote`);
  });

  it('a shell CLOUDFLARE_ACCOUNT_ID naming another account: refused before anything is read (prepare and migrate)', async () => {
    const other = 'ffffffffffffffffffffffffffffffff';
    const p = await prepare([ENV], { env: { CLOUDFLARE_ACCOUNT_ID: other } });
    expect(p.code).toBe(1);
    expect(p.ran).toEqual([]);
    expect(p.out).toContain(`REFUSED: CLOUDFLARE_ACCOUNT_ID in your shell names another Cloudflare account than envs/${ENV}.json cloudflare.accountId (${ACCOUNT})`);
    expect(p.written).toEqual([]);
    const m = await migrate([ENV, '--yes'], { env: { CLOUDFLARE_ACCOUNT_ID: other } });
    expect(m.code).toBe(1);
    expect(m.ran).toEqual([]);
    // The manifest's own account in the shell is fine.
    expect((await prepare([ENV], { env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT } })).code).toBe(0);
  });

  it("no API account in the manifest and the watchdog on its own: the refusal says to name cloudflare.accountId (PR 273's re-check)", async () => {
    const WD = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
    const raw = JSON.parse(withoutAccount) as { watchdog: { cloudflare: Record<string, unknown> } };
    const { sameAccountAsApi: _s, ...wdc } = raw.watchdog.cloudflare;
    const bareOwn = JSON.stringify({ ...raw, watchdog: { ...raw.watchdog, cloudflare: { ...wdc, accountId: WD } } });
    const p = await prepare([ENV], { manifest: bareOwn, env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT } });
    expect(p.code).toBe(1);
    expect(p.ran).toEqual([]);
    expect(p.out).toContain(`watchdog.cloudflare.accountId (${WD}).`);
    expect(p.out).toContain(`name cloudflare.accountId in envs/${ENV}.json`);
    expect(p.written).toEqual([]);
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
    await deployMigrate([ENV, '--dry-run'], { readManifestText: () => MANIFEST, git: fakeGit(), readStamp: () => stampOf(), env: { CLOUDFLARE_ACCOUNT_ID: 'abc123secretish' }, dotEnv: null, log: (l) => lines.push(l), now: () => T0 + 60_000, secretsEnvDir: () => SECRETS, readRecord: () => recordOf() });
    expect(lines.join('\n')).toContain(`${SHELL}CLOUDFLARE_ACCOUNT_ID`);
    expect(lines.join('\n')).not.toContain('abc123secretish');
  });

  // PR 528's security review, L5: deploy:prepare names the new variables, from the shell and from a .env file.
  it("deploy:prepare's shell line names the login, API and connection variables and a .env file's, never a value", async () => {
    const h = await prepare([ENV], { env: { CLOUDFLARE_AUTH_PROFILE: 'other-login', CLOUDFLARE_API_HEADERS: '{"x-auth":"hdr-secret-1"}', HTTPS_PROXY: 'http://u:pw-2@proxy', NODE_ENV: 'development' }, dotEnv: () => ['apps/api/.env:WRANGLER_CLIENT_ID'] });
    expect(h.out).toContain(`${SHELL}CLOUDFLARE_AUTH_PROFILE, CLOUDFLARE_API_HEADERS, NODE_ENV, HTTPS_PROXY, apps/api/.env:WRANGLER_CLIENT_ID\n`);
    for (const v of ['other-login', 'hdr-secret-1', 'pw-2', 'development']) expect(h.out).not.toContain(v);
  });

  // D1159: wrangler's settings that send the API calls or the login elsewhere refuse deploy:prepare and deploy:migrate,
  // from the shell or a .env file, before anything runs; named, never shown.
  it.each(['CLOUDFLARE_API_BASE_URL', 'CF_API_BASE_URL', 'WRANGLER_TOKEN_URL', 'WRANGLER_AUTH_DOMAIN', 'WRANGLER_AUTH_URL', 'WRANGLER_API_ENVIRONMENT', 'CLOUDFLARE_COMPLIANCE_REGION'])('deploy:prepare and deploy:migrate refuse %s, in the shell or a .env file', async (name) => {
    const why = (where: string) => `REFUSED: ${name} is set (${where}): it sends wrangler's API calls or login elsewhere; unset it and run again.`;
    for (const h of [await prepare([ENV], { env: { [name]: 'https://endpoint-secret-5.example' } }), await migrate([ENV, '--yes'], { env: { [name]: 'https://endpoint-secret-5.example' } })]) {
      expect(h.code).toBe(1);
      expect(changes(h.ran)).toEqual([]);
      expect(h.out).toContain(why('in the shell'));
      expect(h.out).not.toContain('endpoint-secret-5');
    }
    for (const h of [await prepare([ENV], { dotEnv: () => [`apps/admin/.env:${name}`] }), await migrate([ENV, '--yes'], { dotEnv: () => [`apps/admin/.env:${name}`] })]) {
      expect(h.code).toBe(1);
      expect(changes(h.ran)).toEqual([]);
      expect(h.out).toContain(why('in apps/admin/.env'));
    }
  });

  // PR 528's review: an injected env alone doesn't switch the .env scan off (only dotEnv: null does).
  it('deploy:prepare with an injected env but no dotEnv still reads the .env files, names only', async () => {
    fakeDotEnv({ 'apps/api/.env': 'WRANGLER_CLIENT_ID=client-secret-3\n' });
    try {
      const h = await prepare([ENV], { env: { NODE_ENV: 'x' }, dotEnv: 'files' });
      expect(h.out).toContain(`${SHELL}NODE_ENV, apps/api/.env:WRANGLER_CLIENT_ID\n`);
      expect(h.out).not.toContain('client-secret-3');
      expect([...new Set(dotEnvFiles.read)]).toEqual(['apps/api/.env']);
      fakeDotEnv({ 'apps/api/.env': 'WRANGLER_CLIENT_ID=x\n' });
      expect((await prepare([ENV], { env: { NODE_ENV: 'x' } })).out).not.toContain('apps/api/.env');
      expect(dotEnvFiles.read).toEqual([]);
    } finally {
      fakeDotEnv();
    }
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
    // A character split across two chunks (❌ is three bytes) is kept whole: decoded once at the end.
    const split = 'process.stdout.write(Buffer.from([0xe2, 0x9d])); setTimeout(() => process.stdout.write(Buffer.from([0x8c, 0x0a])), 50)';
    const r2 = await spawnCapture({ argv: [process.execPath, '-e', split], env: {} }, { show: false }, { cwd: dir, env: { PATH: process.env.PATH } });
    expect(r2.output).toBe('❌\n');
    const missing = await spawnCapture({ argv: ['hana-no-such-program-deploy-prepare'], env: {} }, { show: false }, { cwd: dir, env: { PATH: '' } });
    expect(missing.code).toBe(127);
  });
});

// ---- the run record (D1093) ----

/** The events a run gives its hook, each as the recorder would keep it (sanitized: nothing else is written). */
function hook(): { onEvent: OnEvent; events: RunEvent[]; types: () => string[]; steps: () => string[]; end: () => Extract<RunEvent, { type: 'run-ended' }> | undefined } {
  const events: RunEvent[] = [];
  return {
    onEvent: (e) => {
      const kept = sanitizeEvent(e);
      expect(kept).not.toBeNull();
      events.push(e);
    },
    events,
    types: () => events.map((e) => e.type),
    steps: () => events.flatMap((e) => (e.type === 'step-ended' ? [`${e.step}:${e.verdict}`] : [])),
    end: () => events.find((e): e is Extract<RunEvent, { type: 'run-ended' }> => e.type === 'run-ended'),
  };
}
/** Nothing a run prints of a database's state: no bookmark, no snapshot path, no command's output. */
/** No command output in the events; a bookmark only in a restore point, whole, in its own field. */
const noOutputIn = (events: RunEvent[]) => {
  const all = JSON.stringify(events.filter((e) => e.type !== 'restore-point'));
  for (const x of [BOOKMARK, BOOKMARK2, SNAPSHOT, FRESH, 'ledger-snapshot-2026', 'Executed', '🌀']) expect(all).not.toContain(x);
  for (const e of events) if (e.type === 'restore-point') expect(Object.keys(e).sort()).toEqual(e.key === 'ledger' ? ['key', 'type'] : ['bookmark', 'db', 'key', 'type']);
};

describe('deploy:prepare: its run record (D1093)', () => {
  it('each read as a step, then the end; the same output, reads and record as without the hook', async () => {
    const h = hook();
    const withHook = await prepare([ENV], { onEvent: h.onEvent });
    const without = await prepare([ENV]);
    expect(withHook).toEqual(without);
    expect(h.events[0]).toEqual({ type: 'run-started', command: 'deploy:prepare', env: ENV, head: HEAD, flags: [] });
    expect(h.steps()).toEqual(['app-names:pass', 'waiting-ledger:pass', 'waiting-api:pass', 'waiting-issuer:pass', 'waiting-console:pass', 'waiting-watchdog:pass', 'secrets:pass', 'restore-api:pass', 'ledger-snapshot:pass']);
    expect(h.end()).toEqual({ type: 'run-ended', verdict: 'pass', exit: 0 });
    expect(h.types().filter((t) => t === 'run-ended')).toHaveLength(1);
    noOutputIn(h.events);
  });

  it('a read that fails: that step fails and the run ends fail, with the same output as without the hook', async () => {
    const fail = (s: string) => (s === list('issuer') ? { code: 1, output: 'Authentication error [code: 10000]\n' } : undefined);
    const h = hook();
    const a = await prepare([ENV], { override: fail, onEvent: h.onEvent });
    expect(a).toEqual(await prepare([ENV], { override: fail }));
    expect(a.code).toBe(1);
    expect(h.steps()).toContain('waiting-issuer:fail');
    expect(h.end()).toMatchObject({ verdict: 'fail', exit: 1 });
  });

  it('a refusal (a dirty tree) is recorded as refused; a mainnet or missing manifest writes no record', async () => {
    const h = hook();
    expect((await prepare([ENV], { git: { status: ' M x' }, onEvent: h.onEvent })).code).toBe(1);
    expect(h.types()).toEqual(['run-started', 'run-ended']);
    expect(h.end()).toMatchObject({ verdict: 'refused', exit: 1 });
    expect(h.end()!.why).toMatch(/uncommitted|changes/u);
    const none = hook();
    await prepare([ENV], { manifest: MANIFEST.replace('"network": "testnet"', '"network": "mainnet"'), onEvent: none.onEvent });
    await prepare([ENV], { manifest: null, onEvent: none.onEvent });
    expect(none.events).toEqual([]);
  });

  it('a hook that throws changes nothing: same output, same exit, said once on stderr', async () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const a = await prepare([ENV], {
        onEvent: () => {
          throw new Error('hook broke');
        },
      });
      expect(a).toEqual(await prepare([ENV]));
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      write.mockRestore();
    }
  });
});

describe('deploy:migrate: its run record (D1093)', () => {
  it('the happy path: still-waiting reads, the question, the snapshot, the restore point, each apply, the ledger check, the end', async () => {
    const h = hook();
    const a = await migrate([ENV], { onEvent: h.onEvent });
    const b = await migrate([ENV]);
    expect({ ...a, w: undefined }).toEqual({ ...b, w: undefined });
    expect(a.code).toBe(0);
    expect(h.events[0]).toEqual({ type: 'run-started', command: 'deploy:migrate', env: ENV, head: HEAD, flags: [] });
    expect(h.types()).toContain('waiting');
    expect(h.types().indexOf('waiting')).toBeLessThan(h.events.findIndex((e) => e.type === 'step-started' && e.step === 'ledger-snapshot'));
    expect(h.steps()).toEqual(['waiting-ledger:pass', 'waiting-api:pass', 'waiting-issuer:pass', 'waiting-console:pass', 'waiting-watchdog:pass', 'ledger-snapshot:pass', 'restore-api:pass', 'apply-ledger:pass', 'apply-api:pass', 'ledger-compare:pass']);
    expect(h.end()).toEqual({ type: 'run-ended', verdict: 'pass', exit: 0, deployed: ['apply-ledger', 'apply-api'], partly: null });
    // The restore points as data: the D1's fresh bookmark (the one its restore line names), then the ledger's time.
    const points = h.events.filter((e) => e.type === 'restore-point');
    expect(points).toEqual([{ type: 'restore-point', key: 'api', db: D1.api, bookmark: expect.stringMatching(RUN_BOOKMARK) }, { type: 'restore-point', key: 'ledger' }]);
    expect(h.events.indexOf(points[1]!)).toBeLessThan(h.events.findIndex((e) => e.type === 'step-started' && e.step === 'apply-ledger'));
    noOutputIn(h.events);
  });

  it('a bookmark not in its exact format: no restore point in the record, and one line says so', async () => {
    const h = hook();
    const a = await migrate([ENV], { onEvent: h.onEvent, override: (s) => (s.includes('time-travel info') ? { code: 0, output: "⚠️ The current bookmark is 'not-a-bookmark'\n" } : undefined) });
    expect(h.events.filter((e) => e.type === 'restore-point')).toEqual([{ type: 'restore-point', key: 'ledger' }]);
    expect(a.out).toContain('(the run record keeps no restore point for hana-id-sandbox-dev: its bookmark is not in the expected format; the line below has it)');
    expect(a.out).toContain('hana-id-sandbox-dev: bookmark not-a-bookmark');
  });

  it('--yes: no question; a dry run writes no record', async () => {
    const h = hook();
    await migrate([ENV, '--yes'], { onEvent: h.onEvent });
    expect(h.events[0]).toMatchObject({ flags: ['--yes'] });
    expect(h.types()).not.toContain('waiting');
    const dry = hook();
    const d = await migrate([ENV, '--dry-run'], { onEvent: dry.onEvent });
    expect(d).toMatchObject({ code: 0 });
    expect(dry.events).toEqual([]);
  });

  it('a failure part-way: the apply fails, the end says what changed and what may be partly changed', async () => {
    const override = (s: string, w: World) => (s === apply('api') ? ((w.pending.api = ['0041_instant_signin_alerts.sql']), { code: 1, output: applyOutput(D1.api, ['0040_instant_signin.sql', '0041_instant_signin_alerts.sql'], 1) }) : undefined);
    const h = hook();
    const a = await migrate([ENV], { override, onEvent: h.onEvent });
    expect({ ...a, w: undefined }).toEqual({ ...(await migrate([ENV], { override })), w: undefined });
    expect(a.code).toBe(1);
    expect(h.steps().slice(-2)).toEqual(['apply-ledger:pass', 'apply-api:fail']);
    expect(h.end()).toMatchObject({ verdict: 'fail', exit: 1, failedAt: 'apply-api', deployed: ['apply-ledger'], partly: 'apply-api' });
    noOutputIn(h.events);
  });

  it('the person\'s answer is not the env name: stopped, nothing applied', async () => {
    const h = hook();
    expect((await migrate([ENV], { answer: 'no', onEvent: h.onEvent })).code).toBe(1);
    expect(h.end()).toMatchObject({ verdict: 'stopped', why: 'the answer was not the env name' });
    expect(h.steps().some((s) => s.startsWith('apply-'))).toBe(false);
  });

  it('refusals: no record from prepare, a changed waiting list; Ctrl-C before the first database is stopped', async () => {
    const h = hook();
    await migrate([ENV], { record: null, onEvent: h.onEvent });
    expect(h.end()).toMatchObject({ verdict: 'refused', exit: 1 });
    expect(h.end()!.why).toMatch(/no record from deploy:prepare/u);
    const changed = hook();
    await migrate([ENV], { w: world({ issuer: ['0003_new.sql'] }), onEvent: changed.onEvent });
    expect(changed.steps()).toContain('waiting-issuer:fail');
    expect(changed.end()).toMatchObject({ verdict: 'refused' });
    const ctrlc = hook();
    const ran = await migrate([ENV], { interruptAfter: 0, onEvent: ctrlc.onEvent });
    expect(ran.code).toBe(1);
    expect(ctrlc.end()).toMatchObject({ verdict: 'stopped', failedAt: 'apply-ledger', deployed: [], partly: null });
  });

  it('the ledger check reading "kept": the run ends fail at ledger-compare, every apply done', async () => {
    const override = (s: string) => (s.startsWith(`corepack pnpm --filter @hana-id/scripts run ledger-check ${ENV} compare`) ? { code: 0, output: compareOutput('Verdict: kept, 2 rows the env wrote since.') } : undefined);
    const h = hook();
    expect((await migrate([ENV], { override, onEvent: h.onEvent })).code).toBe(1);
    expect(h.steps().at(-1)).toBe('ledger-compare:fail');
    expect(h.end()).toMatchObject({ verdict: 'fail', failedAt: 'ledger-compare', deployed: ['apply-ledger', 'apply-api'] });
  });

  it('a snapshot written elsewhere: refused, and the record never names the path it wrote (the terminal does)', async () => {
    const h = hook();
    const r = await migrate([ENV], { override: (s) => (s === SNAP ? { code: 0, output: 'snapshot written to /tmp/ledger-x.json\n' } : undefined), onEvent: h.onEvent });
    expect(r.code).toBe(1);
    expect(r.out).toContain('it wrote /tmp/ledger-x.json');
    expect(h.steps()).toContain('ledger-snapshot:fail');
    expect(h.end()).toEqual({ type: 'run-ended', verdict: 'refused', exit: 1, why: 'the ledger snapshot failed (exit 0; not a ledger-check file): nothing is changed without one' });
    expect(JSON.stringify(h.events)).not.toContain('/tmp/ledger-x.json');
  });

  it('a throw during an apply: the record ends in error, that database maybe partly changed, the ones before applied', async () => {
    const h = hook();
    await expect(
      migrate([ENV], {
        override: (s) => {
          if (s === apply('api')) throw new Error('spawn wrangler ENOENT');
          return undefined;
        },
        onEvent: h.onEvent,
      }),
    ).rejects.toThrow('spawn wrangler ENOENT');
    expect(h.steps().slice(-2)).toEqual(['apply-ledger:pass', 'apply-api:fail']);
    expect(h.end()).toEqual({ type: 'run-ended', verdict: 'error', exit: 1, why: 'spawn wrangler ENOENT', failedAt: 'apply-api', deployed: ['apply-ledger'], partly: 'apply-api' });
    // A throw before that database's apply command started (its check just before): not partly changed.
    const before = hook();
    let lists = 0;
    await expect(
      migrate([ENV], {
        override: (s) => {
          // The ledger's list: first the still-waiting read, then its check just before its apply.
          if (s === LEDGER_LIST && ++lists === 2) throw new Error('list broke');
          return undefined;
        },
        onEvent: before.onEvent,
      }),
    ).rejects.toThrow('list broke');
    expect(before.end()).toMatchObject({ verdict: 'error', failedAt: 'apply-ledger', deployed: [], partly: null });
    // A throw outside any apply (the first read) ends in error with no apply named.
    const early = hook();
    await expect(migrate([ENV], { override: () => { throw new Error('first read broke'); }, onEvent: early.onEvent })).rejects.toThrow('first read broke');
    expect(early.end()).toEqual({ type: 'run-ended', verdict: 'error', exit: 1, why: 'first read broke' });
  });

  it('a hook that throws changes nothing: the same output, commands and exit', async () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const a = await migrate([ENV], {
        onEvent: () => {
          throw new Error('hook broke');
        },
      });
      const b = await migrate([ENV]);
      expect({ ...a, w: undefined }).toEqual({ ...b, w: undefined });
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      write.mockRestore();
    }
  });
});
