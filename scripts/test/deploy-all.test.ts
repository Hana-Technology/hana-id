// deploy:all (D1051): the whole deploy of a testnet env with one confirmation bound to the plan it showed. The command
// runners, git, the verify record, the prepare record, contract:verify's noted pass and the question are stand-ins: no
// test runs wrangler, pnpm, Neon, git push or anything on the network. What is checked: without a terminal the first run
// prints the summary and a code and changes nothing; only that code goes ahead, and a wrong, old, other-env or
// other-commit code, or one for a plan that changed since, is refused with nothing run; no --yes; a terminal takes the
// code or the env name; a database step that fails or reads "kept" never reaches the Workers; a missing secret, a
// changed and unverified contract (unless --contract-after) and a mainnet manifest are refused; an env with two
// confirmations asks again before the Workers; and the existing commands stay as they were.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnv, manifestPath, repoRoot } from '@hana-id/env';
import { adminFeedLine, usageCaptureLine } from '@hana-id/env/gen-report';
import { describe, expect, it, vi } from 'vitest';
import { type Stamp, gitIn } from '../verify-stamp.mjs';
import { CliError } from '../lib/cli.ts';
import { CONFIRM_EXIT, type DeployAllDeps, LIVE_READ_TIMEOUT_MS, NEEDS_CARGO, NONCE_FILE, SOURCES_READ_CACHE_FORMAT, cachedSourcesRead, codeInQuestion, confirmCode, contractState, deployAll, liveCodeHashOf, nonceProblem, planKey } from '../lib/deploy-all.ts';
import { NearRpc } from '../lib/near.ts';
import { type Cmd, type DeployEnvDeps, type GitRun, type RunResult, STRICT_PLAN_LINES, deployEnv, localDay, showCmd } from '../lib/deploy-env.ts';
import { RECORD_FILE, deployMigrate, recordHash } from '../lib/deploy-prepare.ts';
import type { SourcesRead } from '../lib/contract-test-only.ts';
import { workerSecretNames } from '../lib/env-secrets.ts';
import { testTempDir } from './temp.ts';
import { apiDeployOutput } from './wrangler-output.ts';
import { dotEnvFiles, fakeDotEnv } from './dotenv-fs.ts';
import { manifestForSharedPreflight } from './sonic-switch-manifest.ts';

// This checkout's .env files are never read; a test's fake ones are (dotenv-fs.ts).
vi.mock('node:fs', async (importOriginal) => (await import('./dotenv-fs.ts')).dotEnvFs(importOriginal));
import { type RunEvent, createRecorder, listRuns, runsDir } from '../lib/run-record.ts';

const ENV = 'sandbox-dev';
const HEAD = '6576104a9541ae2a3d5d6378f6b2f539d00ffcf3';
const TREE = '266ac008bdae0000000000000000000000000000';
const OTHER = '0db0232781b3000000000000000000000000abcd';
/** The git tree of contracts/hana-signer at HEAD. */
const SOURCE = '9e1b2c3d4e5f60718293a4b5c6d7e8f901234567';
// Without sandbox-dev's mainnet-demo block while its pins await the Tech Lead (sonic-switch-manifest.ts).
const MANIFEST = manifestForSharedPreflight(readFileSync(manifestPath(ENV), 'utf8'));
const T0 = Date.parse('2026-12-14T10:00:00Z');
/** The deploy tag's day: T0's day where the test runs (tags are named by the local day, deploy-env.ts `localDay`), so
 * 13 December in UTC−11 and 15 December in UTC+14. */
const TODAY = localDay(T0);
const SECRETS = join(repoRoot, '.secrets', ENV);
const RECORD = join(SECRETS, RECORD_FILE);
const ACCOUNT = 'f0b1e2c42c3e5bd63992958a19d4abca';
const ON = `CLOUDFLARE_ACCOUNT_ID=${ACCOUNT} `;
const D1 = { api: 'hana-id-sandbox-dev', issuer: 'hana-id-email-issuer-sandbox-dev', console: 'hana-id-console-sandbox-dev', watchdog: 'hana-id-watchdog-sandbox-dev' } as const;
const INSTALL = 'corepack pnpm install --frozen-lockfile';
const APP_NAMES = `${ON}corepack pnpm --dir apps/api exec wrangler d1 execute ${D1.api} --remote --json --command SELECT id, name FROM apps`;
const LEDGER_LIST = `corepack pnpm --filter @hana-id/scripts run usage-migrate ${ENV}`;
const LEDGER_APPLY = `${LEDGER_LIST} --yes`;
const SNAP = `corepack pnpm --filter @hana-id/scripts run ledger-check ${ENV} snapshot --remote`;

/** The remote state the fakes answer from. */
interface World {
  pending: Record<'ledger' | keyof typeof D1, string[]>;
  secrets: Record<string, string[]>;
  /** Bookmarks read so far (each read gives a new one, as a live database does). */
  bookmarks: number;
  snapshots: number;
  verdict: string;
}
const required = (): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const x of workerSecretNames(loadEnv(ENV))) if (x.required) (out[x.worker] ??= []).push(x.name);
  return out;
};
const world = (o: Partial<World['pending']> = {}): World => ({
  pending: { ledger: ['0012_relay_fees.sql'], api: ['0050_deploy_all.sql'], issuer: [], console: [], watchdog: [], ...o },
  secrets: required(),
  bookmarks: 0,
  snapshots: 0,
  verdict: 'Verdict: identical',
});

const box = (header: string, rows: string[][]): string => {
  const cols = [header.split('|').map((h) => h.trim()), ...rows];
  const w = cols[0]!.map((_, i) => Math.max(...cols.map((r) => [...r[i]!].length)));
  const line = (r: string[]) => `│ ${r.map((c, i) => c.padEnd(w[i]! - [...c].length + c.length)).join(' │ ')} │`;
  const rule = (l: string, m: string, r: string) => `${l}${w.map((n) => '─'.repeat(n + 2)).join(m)}${r}`;
  return [rule('┌', '┬', '┐'), line(cols[0]!), rule('├', '┼', '┤'), ...rows.map(line), rule('└', '┴', '┘')].join('\n');
};
const listOutput = (files: string[]): string => (files.length ? `Migrations to be applied:\n${box('Name', files.map((f) => [f]))}\n` : '✅ No migrations to apply!\n');
const applyOutput = (db: string, files: string[]): string =>
  `Migrations to be applied:\n${box('name', files.map((f) => [f]))}\n🌀 Executing on remote database ${db}:\n${box('name | status', files.map((f) => [f, '✅']))}\n`;

/** What prepare's and migrate's commands answer, from `w`; an apply empties its database's list. */
function respond(w: World, c: Cmd): RunResult {
  const s = showCmd(c);
  const key = (Object.keys(D1) as (keyof typeof D1)[]).find((k) => s.includes(` ${D1[k]} `) || s.endsWith(` ${D1[k]}`));
  if (s === INSTALL) return { code: 0, output: 'Done\n' };
  if (s === APP_NAMES) return { code: 0, output: `${JSON.stringify([{ results: [{ id: 'app_1', name: 'Acme Wallet' }], success: true }])}\n` };
  if (s === LEDGER_LIST) return { code: 0, output: w.pending.ledger.length ? `pending on ${ENV}: ${w.pending.ledger.join(', ')} (run again with --yes to apply)\n` : `${ENV} is up to date (11 applied)\n` };
  if (s === LEDGER_APPLY) {
    const done = w.pending.ledger;
    w.pending.ledger = [];
    return { code: 0, output: `${done.map((f) => `applied ${f}`).join('\n')}\n` };
  }
  const secret = /secret list --name (\S+) --format json$/u.exec(s);
  if (secret) {
    const id = { 'hana-id-api-sandbox-dev': 'api', 'hana-id-email-issuer-sandbox-dev': 'issuer', 'hana-id-console-sandbox-dev': 'console', 'hana-id-admin-sandbox-dev': 'admin', 'hana-id-watchdog-sandbox-dev': 'watchdog' }[secret[1]!]!;
    const names = w.secrets[id];
    return names ? { code: 0, output: `${JSON.stringify(names.map((name) => ({ name, type: 'secret_text' })))}\n` } : { code: 1, output: `Worker "${secret[1]}" not found\n` };
  }
  if (s === SNAP) return { code: 0, output: `snapshot written to ${join(SECRETS, `ledger-snapshot-${++w.snapshots}.json`)}\n` };
  if (s.startsWith(`corepack pnpm --filter @hana-id/scripts run ledger-check ${ENV} compare`)) return { code: 0, output: `  ${w.verdict}\n` };
  if (key && s.includes('migrations list')) return { code: 0, output: listOutput(w.pending[key]) };
  if (key && s.includes('migrations apply')) {
    const done = w.pending[key];
    w.pending[key] = [];
    return { code: 0, output: applyOutput(D1[key], done) };
  }
  if (key && s.includes('time-travel info')) return { code: 0, output: `⚠️ The current bookmark is '00000085-0000024c-00004c6d-${String(++w.bookmarks).padStart(32, '0')}'\n` };
  throw new Error(`unexpected command ${s}`);
}

/** What deploy:env's commands print when all is well (deploy-env.test.ts's normalOutput). */
function envOutput(c: Cmd): RunResult {
  const s = c.argv.join(' ');
  if (s.includes('@hana-id/admin gen')) return { code: 0, output: `${adminFeedLine('0123')}\n` };
  if (s.includes('@hana-id/api gen')) return { code: 0, output: `${usageCaptureLine('0123')}\n` };
  if (s.includes('migrations list')) return { code: 0, output: '✅ No migrations to apply!\n' };
  if (s.includes('usage-migrate')) return { code: 0, output: `${ENV} is up to date (12 applied)\n` };
  if (s.includes('--skip-head')) return { code: 0, output: `OK: every piece of ${ENV} runs 0db0232781b3\n` };
  if (s.includes('deploy-check')) return { code: 0, output: `OK: every piece of ${ENV} runs 6576104a9541 (this checkout)\n` };
  const done = 'Current Version ID: 0b6f2c1e-0000-4000-8000-000000000000\n';
  if (s.includes('deployments status --json')) return { code: 0, output: '{"versions":[{"version_id":"0b6f2c1e-0000-4000-8000-000000000000","percentage":100}]}\n' };
  if (/run deploy:pages(?::strict)?$/u.test(s)) return { code: 0, output: done + done };
  if (/@hana-id\/api run deploy(?: --strict)?$/u.test(s)) return { code: 0, output: apiDeployOutput({ worker: `hana-id-api-${ENV}` }) };
  if (/ run deploy(?: --strict)?$/u.test(s)) return { code: 0, output: done };
  return { code: 0, output: 'ok\n' };
}

interface GitState {
  head?: string;
  develop?: string;
  status?: string;
  /** Files changed since the last deploy tag (git diff --name-only). */
  diff?: string;
  /** Files changed since another commit (a noted contract:verify pass's), by that commit. */
  diffFrom?: Record<string, string>;
  /** The git tree of contracts/hana-signer at other commits (a noted pass's), by commit. */
  sources?: Record<string, string>;
  /** contracts/hana-signer at HEAD: the real crate as committed, with these files (relative to it) added or replaced. */
  crate?: Record<string, { mode?: string; text: string }>;
  /** envs/sandbox-dev.json at the last deploy tag (`git show`, the strict address check; default: as now). */
  shown?: string;
  /** Commits not in HEAD's history (`git merge-base --is-ancestor`; default: every commit is). */
  notAncestors?: string[];
}
const realGit = gitIn(repoRoot);
/** `git ls-tree -r` and `git show` of contracts/hana-signer at the fake HEAD: the real crate's, with `g.crate`'s edits. */
function crateGit(g: GitState, head: string, args: string[]): { status: number; stdout: string } | undefined {
  const at = (rev: string) => (rev === head ? 'HEAD' : rev);
  if (args[0] === 'ls-tree' && args.join(' ') === `ls-tree -r --full-name ${head} -- contracts/hana-signer`) {
    const r = realGit(['ls-tree', '-r', '--full-name', 'HEAD', '--', 'contracts/hana-signer']);
    const edits = g.crate ?? {};
    const kept = r.stdout.split('\n').filter((l) => l && !(l.split('\t')[1]!.slice('contracts/hana-signer/'.length) in edits));
    const added = Object.entries(edits).map(([rel, e]) => `${e.mode ?? '100644'} blob ${'0'.repeat(40)}\tcontracts/hana-signer/${rel}`);
    return { status: r.status, stdout: `${[...kept, ...added].join('\n')}\n` };
  }
  if (args[0] === 'show' && args.length === 2 && args[1]!.startsWith(`${head}:contracts/hana-signer/`)) {
    const rel = args[1]!.slice(`${head}:contracts/hana-signer/`.length);
    const e = g.crate?.[rel];
    return e ? { status: 0, stdout: e.text } : realGit(['show', `${at(head)}:contracts/hana-signer/${rel}`]);
  }
  return undefined;
}
function fakeGit(g: GitState): GitRun {
  const ok = (stdout: string) => ({ status: 0, stdout: `${stdout}\n` });
  return (args) => {
    const k = args.join(' ');
    const head = g.head ?? HEAD;
    if (k === 'rev-parse --verify HEAD') return ok(head);
    if (k === 'rev-parse --verify HEAD^{tree}') return ok(TREE);
    if (k.startsWith('status ')) return { status: 0, stdout: g.status ?? '' };
    if (k === 'rev-parse --verify --quiet refs/remotes/origin/develop^{commit}') return ok(g.develop ?? head);
    if (k.startsWith('tag --points-at')) return ok('');
    if (k.startsWith('tag --list')) return ok(k.includes(TODAY) ? '' : 'sandbox-dev-2026-12-11\nsandbox-dev-2026-12-10b');
    if (k.startsWith('diff ')) return ok(g.diffFrom?.[args[3]!] ?? g.diff ?? '');
    if (k.startsWith('merge-base --is-ancestor ')) return { status: g.notAncestors?.includes(args[2]!) ? 1 : 0, stdout: '' };
    const c = crateGit(g, head, args);
    if (c) return c;
    if (k.startsWith('log ')) return ok('Merge pull request #380 from Hana-Technology/feat/deploy-all\x1fpnpm deploy:all (D1051)\n\x1e');
    if (k === `rev-parse --verify ${head}:contracts/hana-signer`) return ok(SOURCE);
    if (/^show sandbox-dev-[\d-]+[b-z]?:envs\/sandbox-dev\.json$/u.test(k)) return ok(g.shown ?? MANIFEST);
    const src = /^rev-parse --verify ([0-9a-f]{40}):contracts\/hana-signer$/u.exec(k);
    if (src) return g.sources?.[src[1]!] ? ok(g.sources[src[1]!]!) : { status: 128, stdout: '' };
    throw new Error(`unexpected git ${k}`);
  };
}
const stampOf = (): Stamp => ({ commit: HEAD, tree: TREE, finishedAt: new Date(T0 - 3_600_000).toISOString(), ms: 560_000, skipped: [], runs: 1, oldestPassAt: new Date(T0 - 3_600_000).toISOString(), flaky: [], earlierFailures: [] });

interface RunOpts {
  tty?: boolean;
  answer?: string;
  manifest?: string;
  /** contract:verify's noted pass (default PASSED; give `verified: undefined` for none). */
  verified?: unknown;
  env?: NodeJS.ProcessEnv;
  /** What happens while the question waits. */
  whileAsked?: () => void;
  override?: (s: string) => RunResult | undefined;
  /** The signer's live code hash (default: the verified record's, LIVE). */
  live?: () => Promise<string | null>;
  /** What the non-test wasm build reads (default: the crate's non-test modules; contract-test-only.ts sourcesRead stood in). */
  reads?: SourcesRead;
  /** No manifest for the env (a mistyped name). */
  noManifest?: boolean;
  /** The CLI's hooks instead of the harness's: a recorder's (D1086). */
  onEvent?: (e: RunEvent) => void;
  logDir?: () => string;
  /** The deploy console's run (strictWorkers). */
  strict?: boolean;
  /** The noted names .env files set (deploy-env.ts DotEnvScan). */
  dotEnv?: (() => string[]) | 'files';
}
/** The code hash the signer runs in these tests. */
const LIVE = 'Gf8V8qkzZf5ahN3xBwqTbqGBk3VpuWqz4jUvxdmKsBM1';
const SIGNER = loadEnv(ENV).signer;
/** contract:verify's noted pass the harness reads unless a test gives its own (`verified`, undefined for none): this
 * checkout's contract source, and the code the signer runs (LIVE). */
const PASSED = { format: 'hana-id/contract-verified/v2', env: ENV, commit: OTHER, source: SOURCE, codeHash: LIVE, stateVersion: 7, verifiedAt: '2026-12-14T09:00:00.000Z', signer: SIGNER, chainId: 'testnet' };
/** The repository paths the contract's non-test wasm build reads today (rustc's dep-info: its modules). */
const NON_TEST_READS = ['lib', 'events', 'exit', 'fingerprints', 'governance', 'init', 'issuers', 'link_counter', 'links', 'migrate', 'oidc', 'passkeys', 'registry', 'retire', 'self_issued', 'sessions', 'webauthn'].map((m) => `contracts/hana-signer/src/${m}.rs`);
const nonTest: SourcesRead = () => NON_TEST_READS;
interface Result {
  code: number;
  out: string;
  /** prepare's and migrate's commands. */
  ran: string[];
  /** deploy:env's commands. */
  envRan: string[];
  writes: string[][];
  asked: string[];
  /** The run's events (D1086). */
  events: RunEvent[];
}

/** One machine across runs: the world, the record on disk, the clock and git. */
function session(o: { w?: World; git?: GitState; verified?: unknown } = {}) {
  const w = o.w ?? world();
  const g: GitState = { ...o.git };
  const disk = new Map<string, string>();
  const clock = { t: T0 };
  let nonces = 0;
  const logDir = testTempDir('deploy-all-');
  const run = async (argv: string[], r: RunOpts = {}): Promise<Result> => {
    const ran: string[] = [];
    const envRan: string[] = [];
    const writes: string[][] = [];
    const asked: string[] = [];
    const lines: string[] = [];
    const events: RunEvent[] = [];
    const deps: DeployAllDeps = {
      onEvent: r.onEvent ?? ((e) => events.push(e)),
      readManifestText: () => (r.noManifest ? null : (r.manifest ?? MANIFEST)),
      git: fakeGit(g),
      readStamp: () => stampOf(),
      env: r.env ?? {},
      // The test's scan, or none (`null`, the only opt-out; dotEnvScanOf); 'files': the real scan (on dotenv-fs.ts's fakes).
      ...(r.dotEnv === 'files' ? {} : { dotEnv: r.dotEnv ?? null }),
      log: (l) => lines.push(l),
      now: () => (clock.t += 1000),
      secretsEnvDir: () => SECRETS,
      run: async (c) => {
        const s = showCmd(c);
        ran.push(s);
        return r.override?.(s) ?? respond(w, c);
      },
      writeRecord: (file, value) => disk.set(file, JSON.stringify(value)),
      readRecord: (file) => (disk.has(file) ? JSON.parse(disk.get(file)!) : undefined),
      readVerified: () => ('verified' in r ? r.verified : 'verified' in o ? o.verified : PASSED),
      readNonce: (file) => (disk.has(file) ? JSON.parse(disk.get(file)!) : undefined),
      writeNonce: (file, value) => disk.set(file, JSON.stringify(value)),
      removeNonce: (file) => disk.delete(file),
      randomNonce: () => `${'ab'.repeat(15)}${(++nonces).toString(16).padStart(2, '0')}`,
      liveCodeHash: r.live ?? (async () => LIVE),
      contractSourcesRead: r.reads ?? (() => NON_TEST_READS),
      interactive: () => r.tty ?? false,
      ...(r.strict ? { strictWorkers: true } : {}),
      ask: async (q) => {
        asked.push(q);
        r.whileAsked?.();
        return r.answer ?? ENV;
      },
      envDeps: {
        run: async (c) => {
          const s = showCmd(c);
          envRan.push(s);
          return r.override?.(s) ?? envOutput(c);
        },
        logDir: r.logDir ?? (() => logDir),
        fetch: (async () => new Response(null, { status: 204, headers: { 'access-control-allow-headers': 'content-type, x-hana-relay-id, x-hana-relay-key' } })) as typeof fetch,
        sleep: async () => undefined,
        gitWrite: (a) => {
          writes.push(a);
          return { status: 0, output: '' };
        },
      },
    };
    const code = await deployAll(argv, deps);
    return { code, out: lines.join('\n'), ran, envRan, writes, asked, events };
  };
  return { run, w, g, disk, clock };
}

/** The code the run printed last (its header line names a code given to it). */
const codeIn = (out: string): string => [...out.matchAll(/--confirm (sandbox-dev-[0-9a-f]{6})/gu)].at(-1)![1]!;
const changes = (ran: string[]) => ran.filter((r) => / migrations apply | --yes$|secret put/u.test(r));
const deploys = (ran: string[]) => ran.filter((r) => / run deploy(?::pages)?$/u.test(r));

describe('deploy:all without a terminal: the first run prints the summary and a code, and changes nothing', () => {
  it('installs, prepares (reads only), shows one summary with the Worker plan, prints the code, exits CONFIRM_EXIT', async () => {
    const s = session();
    const r = await s.run([ENV]);
    expect(r.code).toBe(CONFIRM_EXIT);
    expect(r.ran[0]).toBe(INSTALL);
    expect(r.ran).toContain(APP_NAMES);
    expect(changes(r.ran)).toEqual([]);
    expect(r.envRan).toEqual([]);
    expect(r.writes).toEqual([]);
    expect(r.asked).toEqual([]);
    expect(s.disk.has(RECORD)).toBe(true);
    // The summary: the database changes, restore points, secrets, the contract, the confirmations, the Worker plan.
    expect(r.out).toContain(`════ ${ENV}: ready to deploy?`);
    expect(r.out).toMatch(/usage ledger \(Neon\) +0012_relay_fees\.sql/u);
    expect(r.out).toMatch(/api D1 \(hana-id-sandbox-dev\) +0050_deploy_all\.sql/u);
    expect(r.out).toContain('Restore points (each undoes everything after it');
    expect(r.out).toContain('every secret this build needs is set on the deployed Workers');
    expect(r.out).toContain('Contract:        contracts/hana-signer unchanged since sandbox-dev-2026-12-11: no contract upgrade in this release');
    expect(r.out).toContain('Confirmations:   one, for the database changes and the Workers together (testnet)');
    expect(r.out).toContain('This confirmation covers: the database changes above, then the Workers below.');
    expect(r.out).toMatch(/deploy +api +CLOUDFLARE_ACCOUNT_ID=\S+ corepack pnpm --filter @hana-id\/api run deploy/u);
    expect(r.out).toContain('the deploy tag, made on this commit and pushed to origin (never --force)');
    // No next command of the step-by-step path inside deploy:all.
    expect(r.out).not.toContain('corepack pnpm deploy:migrate');
    const code = codeIn(r.out);
    expect(r.out).toContain(`Nothing was changed. To go ahead with exactly this plan, run within 30 minutes:\n  corepack pnpm deploy:all ${ENV} --confirm ${code}`);
  });

  it('the same plan read twice gives the same code; a plan read again after a new prepare gives another', async () => {
    const s = session();
    const a = codeIn((await s.run([ENV])).out);
    const b = codeIn((await s.run([ENV])).out);
    // Each prepare reads a fresh bookmark: another record, another code.
    expect(a).not.toBe(b);
    const inputs = { env: ENV, head: HEAD, tree: TREE, record: 'r', plan: ['p'], confirmations: 'one' as const, contractAfter: false, shell: [], nonce: 'n' };
    expect(confirmCode(inputs)).toBe(confirmCode({ ...inputs }));
    for (const change of [{ nonce: 'm' }, { head: OTHER }, { tree: OTHER }, { record: 's' }, { plan: ['q'] }, { confirmations: 'two' as const }, { contractAfter: true }, { shell: ['CLOUDFLARE_API_TOKEN'] }, { env: 'sandbox-x' }]) {
      expect(confirmCode({ ...inputs, ...change }), JSON.stringify(change)).not.toBe(confirmCode(inputs));
    }
    expect(confirmCode(inputs)).toMatch(/^sandbox-dev-[0-9a-f]{6}$/u);
  });
});

describe('deploy:all --confirm <code>: only that plan goes ahead', () => {
  // PR 528's security review, L5 and M1: the confirmation code covers the noted names, the shell's and a .env file's.
  it.each([
    ['CLOUDFLARE_AUTH_PROFILE in the shell', { env: { CLOUDFLARE_AUTH_PROFILE: 'other-login' } }],
    ['CLOUDFLARE_API_HEADERS in the shell', { env: { CLOUDFLARE_API_HEADERS: '{"x":"y"}' } }],
    ['HTTPS_PROXY in the shell', { env: { HTTPS_PROXY: 'http://proxy' } }],
    ['a .env file setting CLOUDFLARE_API_TOKEN', { dotEnv: () => ['apps/api/.env:CLOUDFLARE_API_TOKEN'] }],
  ] as [string, RunOpts][])('a code made without %s is refused with it, and a code made with it goes ahead', async (_what, o) => {
    const s = session();
    const plain = codeIn((await s.run([ENV])).out);
    const refused = await s.run([ENV, '--confirm', plain], o);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain(`REFUSED: the code ${plain} is not this plan's`);
    expect(changes(refused.ran)).toEqual([]);
    const withIt = codeIn((await s.run([ENV], o)).out);
    expect((await s.run([ENV, '--confirm', withIt], o)).code).toBe(0);
  });

  // D1159: wrangler's settings that send the API calls or the login elsewhere refuse deploy:all before its summary or code.
  it.each(['CLOUDFLARE_API_BASE_URL', 'CF_API_BASE_URL', 'WRANGLER_TOKEN_URL', 'WRANGLER_AUTH_DOMAIN', 'WRANGLER_AUTH_URL', 'WRANGLER_API_ENVIRONMENT', 'CLOUDFLARE_COMPLIANCE_REGION'])('refuses %s, in the shell or a .env file: no code, nothing changed', async (name) => {
    const why = (where: string) => `${name} is set (${where}): it sends wrangler's API calls or login elsewhere; unset it and run again.`;
    const s = session();
    for (const [o, where] of [[{ env: { [name]: 'https://endpoint-secret-6.example' } }, 'in the shell'], [{ dotEnv: () => [`apps/api/.env:${name}`] }, 'in apps/api/.env']] as [RunOpts, string][]) {
      const r = await s.run([ENV], o);
      expect(r.code).toBe(1);
      expect(r.out).toContain(why(where));
      expect(r.out).not.toContain('endpoint-secret-6');
      expect(r.out).not.toMatch(/--confirm sandbox-dev-[0-9a-f]{6}/u);
      expect(changes(r.ran)).toEqual([]);
      expect(r.envRan).toEqual([]);
    }
  });

  // PR 528's review: an injected env alone doesn't switch the .env scan off; dotEnv: null does, for deploy:env's leg too.
  it('an injected env without dotEnv still reads the .env files (the code covers them); dotEnv: null reads none, in any leg', async () => {
    fakeDotEnv({ 'apps/api/.env': 'CF_EMAIL=someone-secret@example.com\n' });
    try {
      const s = session();
      const plain = codeIn((await s.run([ENV], { env: { PATH: '/bin' } })).out);
      expect(dotEnvFiles.read).toEqual([]);
      const first = await s.run([ENV], { env: { PATH: '/bin' }, dotEnv: 'files' });
      expect(first.out).toContain('apps/api/.env:CF_EMAIL');
      expect(first.out).not.toContain('someone-secret');
      expect(dotEnvFiles.read.length).toBeGreaterThan(0);
      expect(codeIn(first.out)).not.toBe(plain);
      const read = dotEnvFiles.read.length;
      // The scan's deploy:env leg too: the full run reads the files again after the confirmation.
      expect((await s.run([ENV, '--confirm', codeIn(first.out)], { env: { PATH: '/bin' }, dotEnv: 'files' })).code).toBe(0);
      expect(dotEnvFiles.read.length).toBeGreaterThan(read + 1);
      // dotEnv: null is passed on to deploy:env (not dropped as falsy): a whole run reads no file.
      fakeDotEnv({ 'apps/api/.env': 'CF_EMAIL=x@example.com\n' });
      const again = codeIn((await s.run([ENV], { env: { PATH: '/bin' } })).out);
      expect((await s.run([ENV, '--confirm', again], { env: { PATH: '/bin' } })).code).toBe(0);
      expect(dotEnvFiles.read).toEqual([]);
    } finally {
      fakeDotEnv();
    }
  });

  it('the right code: migrate exactly the record, then deploy:env, its checks and the tag; prepare is not run again', async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    const r = await s.run([ENV, '--confirm', code]);
    expect(r.code).toBe(0);
    expect(r.ran).not.toContain(APP_NAMES);
    expect(changes(r.ran)).toEqual([LEDGER_APPLY, `${ON}corepack pnpm --dir apps/api exec wrangler d1 migrations apply ${D1.api} --remote`]);
    expect(r.out).toContain('OK: usage ledger (Neon) (0012_relay_fees.sql); api D1 (hana-id-sandbox-dev) (0050_deploy_all.sql); the ledger check reads identical.');
    expect(r.out).not.toContain('Next: add any secret');
    expect(deploys(r.envRan).length).toBeGreaterThan(5);
    expect(r.out).toContain(`OK: every piece of ${ENV} runs 6576104a9541`);
    expect(r.writes.map((a) => a.slice(0, 3))).toEqual([['ls-remote', '--tags', 'origin'], ['tag', '-a', `sandbox-dev-${TODAY}`], ['push', '--no-follow-tags', 'origin']]);
    expect(r.out.indexOf('migrations apply')).toBeLessThan(r.out.indexOf('the Workers (deploy:env'));
  });

  it('no database change waiting: straight to the Workers', async () => {
    const s = session({ w: world({ ledger: [], api: [] }) });
    const first = await s.run([ENV]);
    expect(first.out).toContain('This confirmation covers: the Workers below.');
    const r = await s.run([ENV, '--confirm', codeIn(first.out)]);
    expect(r.code).toBe(0);
    expect(changes(r.ran)).toEqual([]);
    expect(deploys(r.envRan).length).toBeGreaterThan(5);
  });

  it('a wrong code, a mistyped one, another env\'s: refused, nothing run', async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    const wrong = code.replace(/.$/u, (c) => (c === '0' ? '1' : '0'));
    const r = await s.run([ENV, '--confirm', wrong]);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`REFUSED: the code ${wrong} is not this plan's`);
    expect(changes(r.ran)).toEqual([]);
    expect(r.envRan).toEqual([]);
    const other = await s.run([ENV, '--confirm', `sandbox-x-${code.slice(-6)}`]);
    expect(other.code).toBe(1);
    expect(other.out).toContain('is for another env than sandbox-dev');
    expect(other.ran).toEqual([]);
    await expect(s.run([ENV, '--confirm', 'yes'])).rejects.toThrow(CliError);
  });

  it('an old code: a later run since (another nonce and record) or the code over 30 minutes old: refused, nothing run', async () => {
    const s = session();
    const old = codeIn((await s.run([ENV])).out);
    await s.run([ENV]);
    const r = await s.run([ENV, '--confirm', old]);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`REFUSED: the code ${old} is not this plan's`);
    expect(changes(r.ran)).toEqual([]);
    const t = session();
    const code = codeIn((await t.run([ENV])).out);
    t.clock.t += 31 * 60_000;
    const late = await t.run([ENV, '--confirm', code]);
    expect(late.code).toBe(1);
    expect(late.out).toContain('REFUSED: the code is older than 30 minutes (.secrets/sandbox-dev/deploy-all-confirm.json)');
    expect(changes(late.ran)).toEqual([]);
    expect(late.envRan).toEqual([]);
  });

  it("the code is made with a random nonce kept in .secrets/<env>/ and never printed (PR 381's review, M1)", async () => {
    const s = session();
    const first = await s.run([ENV]);
    const code = codeIn(first.out);
    const file = join(SECRETS, NONCE_FILE);
    const kept = JSON.parse(s.disk.get(file)!) as { format: string; env: string; nonce: string; createdAt: string };
    expect(kept).toEqual({ format: 'hana-id/deploy-all-confirm/v1', env: ENV, nonce: `${'ab'.repeat(15)}01`, createdAt: expect.any(String) });
    expect(first.out).not.toContain(kept.nonce);
    // The same plan with another nonce has another code: the checkout alone doesn't give it.
    const inputs = { env: ENV, head: HEAD, tree: TREE, record: 'r', plan: ['p'], confirmations: 'one' as const, contractAfter: false, shell: [] };
    expect(confirmCode({ ...inputs, nonce: kept.nonce })).not.toBe(confirmCode({ ...inputs, nonce: '2'.padStart(32, '0') }));
    // No nonce on disk (never printed here, or removed): the right code is refused, nothing run.
    s.disk.delete(file);
    const r = await s.run([ENV, '--confirm', code]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED: no code is waiting for sandbox-dev: none was printed, it was used already (a code works once), or a later run printed another');
    expect(r.ran).toEqual([]);
    expect(r.envRan).toEqual([]);
    // A terminal run keeps no nonce: its code is for that run alone.
    const t = session();
    expect((await t.run([ENV], { tty: true, answer: 'no' })).code).toBe(1);
    expect(t.disk.has(file)).toBe(false);
    // A record not of this version, another env's, a time ahead: refused.
    expect(nonceProblem({ ...kept, format: 'x' }, { env: ENV, now: T0 })).toContain('not one this version writes');
    expect(nonceProblem({ ...kept, env: 'sandbox-x' }, { env: ENV, now: T0 })).toContain('is for sandbox-x');
    expect(nonceProblem({ ...kept, createdAt: new Date(T0 + 3_600_000).toISOString() }, { env: ENV, now: T0 })).toContain('no sensible time');
    expect(nonceProblem({ ...kept, createdAt: new Date(T0).toISOString() }, { env: ENV, now: T0 + 60_000 })).toBeNull();
  });

  it("a code works once (L3): deployed, the same code again is refused; a wrong code spends the waiting one too", async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    expect((await s.run([ENV, '--confirm', code])).code).toBe(0);
    expect(s.disk.has(join(SECRETS, NONCE_FILE))).toBe(false);
    const again = await s.run([ENV, '--confirm', code]);
    expect(again.code).toBe(1);
    expect(again.out).toContain('REFUSED: no code is waiting for sandbox-dev');
    expect(again.ran).toEqual([]);
    expect(again.envRan).toEqual([]);
    const t = session();
    const right = codeIn((await t.run([ENV])).out);
    const wrong = right.replace(/.$/u, (c) => (c === '0' ? '1' : '0'));
    const w = await t.run([ENV, '--confirm', wrong]);
    expect(w.out).toContain('It is spent now');
    const late = await t.run([ENV, '--confirm', right]);
    expect(late.code).toBe(1);
    expect(late.out).toContain('REFUSED: no code is waiting for sandbox-dev');
    expect(changes(late.ran)).toEqual([]);
  });

  it('HEAD moved while the database changes ran (M2): deploy:env refuses, no Worker deployed', async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    const r = await s.run([ENV, '--confirm', code], {
      override: (c) => {
        if (c.includes('migrations apply')) s.g.head = OTHER;
        return undefined;
      },
    });
    expect(r.code).toBe(1);
    expect(changes(r.ran).length).toBeGreaterThan(0);
    expect(r.out).toContain(`REFUSED: HEAD is ${OTHER} (tree ${TREE}), not the commit ${HEAD} (tree ${TREE}) that was confirmed`);
    expect(r.envRan).toEqual([]);
    expect(r.writes).toEqual([]);
  });

  it('another commit checked out since: refused, nothing run', async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    s.g.head = OTHER;
    const r = await s.run([ENV, '--confirm', code]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED: the record was made at commit 6576104a9541, and this checkout is at 0db0232781b3');
    expect(changes(r.ran)).toEqual([]);
    expect(r.envRan).toEqual([]);
  });

  it('a database change added since (the plan changed): refused, nothing applied', async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    s.w.pending.console = ['0009_new.sql'];
    const r = await s.run([ENV, '--confirm', code]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('the waiting migrations changed since deploy:prepare');
    expect(changes(r.ran)).toEqual([]);
    expect(r.envRan).toEqual([]);
  });

  it('a shell variable that changes where a deploy goes, set since: another plan', async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    const r = await s.run([ENV, '--confirm', code], { env: { HANA_DEMO_ORIGIN: 'https://x.example' } });
    expect(r.code).toBe(1);
    expect(r.out).toContain("is not this plan's");
  });

  it('has no --yes', async () => {
    const s = session();
    for (const yes of ['--yes', '--yes=true', '-y']) await expect(s.run([ENV, yes])).rejects.toThrow(/deploy:all has no --yes/u);
  });
});

describe('deploy:all in a terminal: the code or the env name', () => {
  it('typing the env name or the code goes ahead in the same run; anything else stops with nothing changed', async () => {
    for (const answer of [ENV, 'code']) {
      const s = session();
      let code = '';
      const r = await s.run([ENV], { tty: true, answer: answer === 'code' ? undefined : answer, whileAsked: () => undefined });
      if (answer === 'code') {
        code = /Type the code \((sandbox-dev-[0-9a-f]{6})\)/u.exec(r.asked[0]!)![1]!;
        expect(code).toMatch(/^sandbox-dev-/u);
      }
      expect(r.code).toBe(0);
      expect(r.asked).toHaveLength(1);
      expect(r.asked[0]).toMatch(/Type the code \(sandbox-dev-[0-9a-f]{6}\) or the env name \(sandbox-dev\) to go on: $/u);
      expect(changes(r.ran)).toHaveLength(2);
      expect(deploys(r.envRan).length).toBeGreaterThan(5);
    }
    const s = session();
    const no = await s.run([ENV], { tty: true, answer: 'no' });
    expect(no.code).toBe(1);
    expect(no.out).toContain('Stopped: nothing was changed.');
    expect(changes(no.ran)).toEqual([]);
    expect(no.envRan).toEqual([]);
    const none = await s.run([ENV], { tty: true, answer: '' });
    expect(none.out).toContain('No answer was read: in a shell without a terminal, run it with --confirm');
  });

  it('the plan changing while the question waits (another commit): nothing runs', async () => {
    const s = session();
    const r = await s.run([ENV], { tty: true, whileAsked: () => (s.g.status = '?? apps/api/migrations/0051_x.sql') });
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED: the tree has uncommitted or untracked changes');
    expect(changes(r.ran)).toEqual([]);
    expect(r.envRan).toEqual([]);
  });
});

describe('deploy:all: the database step decides whether the Workers go', () => {
  it('a failed apply: no Worker deployed', async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    const r = await s.run([ENV, '--confirm', code], { override: (c) => (c.includes('migrations apply') ? { code: 1, output: 'boom\n' } : undefined) });
    expect(r.code).toBe(1);
    expect(r.out).toContain('!!! STOPPED at api D1');
    expect(r.out).toContain(`deploy:all ${ENV} stopped at the database changes (above): no Worker was deployed.`);
    expect(r.envRan).toEqual([]);
    expect(r.writes).toEqual([]);
  });

  it('the ledger check reading "kept": no Worker deployed', async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    s.w.verdict = 'Verdict: kept (2 rows the env wrote since)';
    const r = await s.run([ENV, '--confirm', code]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('STOPPED: the ledger check read "kept", not "identical"');
    expect(r.envRan).toEqual([]);
  });

  it('migrate takes only the confirmed record: another one is refused before anything is read', async () => {
    const s = session();
    await s.run([ENV]);
    const raw = JSON.parse(s.disk.get(RECORD)!);
    const lines: string[] = [];
    const ran: string[] = [];
    const code = await deployMigrate([ENV, '--yes'], {
      readManifestText: () => MANIFEST,
      git: fakeGit({}),
      readStamp: () => stampOf(),
      env: {},
      dotEnv: null,
      log: (l) => lines.push(l),
      now: () => s.clock.t,
      secretsEnvDir: () => SECRETS,
      run: async (c) => (ran.push(showCmd(c)), respond(s.w, c)),
      readRecord: () => raw,
      interactive: () => true,
      confirmedRecord: recordHash({ ...raw, preparedAt: 'x' }),
    });
    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('is not the one confirmed in deploy:all');
    expect(ran).toEqual([]);
  });
});

describe('deploy:all: refused before any code', () => {
  it('a required secret missing on a deployed Worker: no code; then, on the confirm run too', async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    const name = s.w.secrets.api!.shift()!;
    const r = await s.run([ENV]);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`REFUSED: this build needs api ${name}, and the deployed api Worker doesn't have it`);
    expect(r.out).toContain('no code is given until the above is fixed');
    expect(r.out).not.toMatch(/--confirm sandbox-dev-/u);
    const late = await s.run([ENV, '--confirm', code]);
    expect(late.code).toBe(1);
    expect(late.out).toContain(`REFUSED: this build needs api ${name}`);
    expect(changes(late.ran)).toEqual([]);
  });

  it("a Worker whose secret names can't be read: refused (a missing one can't be ruled out)", async () => {
    const s = session();
    delete s.w.secrets.console;
    const r = await s.run([ENV]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("REFUSED: the secret names of a Worker could not be read (console: its secret names could not be read (exit 1)), so a missing one can't be ruled out");
  });

  it('the contract changed since the last tag and not verified: refused, unless --contract-after; a noted pass for this source goes', async () => {
    const s = session({ git: { diff: 'contracts/hana-signer/src/lib.rs\ncontracts/hana-signer/Cargo.toml' }, verified: undefined });
    const r = await s.run([ENV]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED: contracts/hana-signer changed since sandbox-dev-2026-12-11 (2 files) and no contract:verify pass is noted for this env. Upgrade the contract first (corepack pnpm contract:prepare sandbox-dev');
    expect(r.out).toContain('--contract-after');
    const after = await s.run([ENV, '--contract-after']);
    expect(after.code).toBe(CONFIRM_EXIT);
    expect(after.out).toContain('--contract-after: the upgrade comes after this deploy');
    const code = codeIn(after.out);
    expect(after.out).toContain(`--confirm ${code} --contract-after`);
    // The code is for the plan with --contract-after: without it, refused (and spent).
    expect((await s.run([ENV, '--confirm', code])).code).toBe(1);
    const after2 = codeIn((await s.run([ENV, '--contract-after'])).out);
    expect((await s.run([ENV, '--confirm', after2, '--contract-after'])).code).toBe(0);
    const verified = { format: 'hana-id/contract-verified/v2', env: ENV, commit: OTHER, source: SOURCE, codeHash: LIVE, stateVersion: 7, verifiedAt: '2026-12-14T09:00:00.000Z', signer: SIGNER, chainId: 'testnet' };
    const ok = await session({ git: { diff: 'contracts/hana-signer/src/lib.rs' } }).run([ENV], { verified });
    expect(ok.code).toBe(CONFIRM_EXIT);
    expect(ok.out).toContain(`contracts/hana-signer changed since sandbox-dev-2026-12-11 (1 file); contract:verify passed on sandbox-dev for this source (2026-12-14T09:00:00.000Z), and ${SIGNER} runs that code (${LIVE})`);
    const otherSource = await session({ git: { diff: 'contracts/hana-signer/src/lib.rs' } }).run([ENV], { verified: { ...verified, source: TREE } });
    expect(otherSource.code).toBe(1);
    expect(otherSource.out).toContain('was for other contract source than this checkout');
  });

  it("a noted pass whose code the signer doesn't run (L4): refused; the live hash unreadable: refused; read only when a pass is noted (unchanged source too, D1157)", async () => {
    const verified = { format: 'hana-id/contract-verified/v2', env: ENV, commit: OTHER, source: SOURCE, codeHash: LIVE, stateVersion: 7, verifiedAt: '2026-12-14T09:00:00.000Z', signer: SIGNER, chainId: 'testnet' };
    const git = { git: { diff: 'contracts/hana-signer/src/lib.rs' } };
    const other = await session(git).run([ENV], { verified, live: async () => '11111111111111111111111111111111' });
    expect(other.code).toBe(1);
    expect(other.out).toContain(`REFUSED: contracts/hana-signer changed since sandbox-dev-2026-12-11 (1 file) and ${SIGNER} runs code 11111111111111111111111111111111, not the ${LIVE} the noted contract:verify pass checked`);
    const down = await session(git).run([ENV], { verified, live: async () => { throw new Error('fetch failed'); } });
    expect(down.code).toBe(1);
    expect(down.out).toContain(`${SIGNER}'s live code hash could not be read (fetch failed)`);
    const gone = await session(git).run([ENV], { verified, live: async () => null });
    expect(gone.out).toContain(`${SIGNER} does not exist on the network`);
    // --contract-after still goes, as for no pass.
    expect((await session(git).run([ENV, '--contract-after'], { verified, live: async () => 'x' })).code).toBe(CONFIRM_EXIT);
    let reads = 0;
    const live = async () => (reads++, LIVE);
    await contractState({ git: fakeGit({ diff: 'contracts/hana-signer/src/lib.rs' }), env: ENV, head: HEAD, verified: undefined, contractAfter: false, liveCodeHash: live, signer: SIGNER, chainId: 'testnet', sourcesRead: nonTest });
    await contractState({ git: fakeGit({}), env: ENV, head: HEAD, verified: undefined, contractAfter: false, liveCodeHash: live, signer: SIGNER, chainId: 'testnet', sourcesRead: nonTest });
    expect(reads).toBe(0);
    // An unchanged source with a pass noted: the live hash is read and compared (D1157).
    await contractState({ git: fakeGit({}), env: ENV, head: HEAD, verified, contractAfter: false, liveCodeHash: live, signer: SIGNER, chainId: 'testnet', sourcesRead: nonTest });
    expect(reads).toBe(1);
  });

  it('contractState, as a function; no earlier deploy tag (L5): a change is not ruled out, so a verified pass or --contract-after is needed', async () => {
    const git = fakeGit({});
    const live = async () => LIVE;
    const base = { env: ENV, head: HEAD, verified: undefined, contractAfter: false, liveCodeHash: live, signer: SIGNER, chainId: 'testnet', sourcesRead: nonTest };
    // Unchanged since the tag needs a noted pass too (D1157): without one, refused; with one, the line says so.
    expect((await contractState({ ...base, git })).blocked).toContain('contracts/hana-signer unchanged since sandbox-dev-2026-12-11, but no contract:verify pass shows');
    expect(await contractState({ ...base, git, verified: PASSED })).toEqual({ line: `contracts/hana-signer unchanged since sandbox-dev-2026-12-11: no contract upgrade in this release; contract:verify passed on sandbox-dev for this source (2026-12-14T09:00:00.000Z), and ${SIGNER} runs that code (${LIVE})`, blocked: null });
    const none: GitRun = (a) => (a[0] === 'tag' ? { status: 0, stdout: '' } : git(a));
    const open = await contractState({ ...base, git: none });
    expect(open.blocked).toContain("no earlier sandbox-dev deploy tag to compare contracts/hana-signer with, so a contract change can't be ruled out and no contract:verify pass is noted for this env");
    expect((await contractState({ ...base, git: none, contractAfter: true })).blocked).toBeNull();
    const verified = { format: 'hana-id/contract-verified/v2', env: ENV, commit: OTHER, source: SOURCE, codeHash: LIVE, stateVersion: 7, verifiedAt: '2026-12-14T09:00:00.000Z', signer: SIGNER, chainId: 'testnet' };
    expect((await contractState({ ...base, git: none, verified })).blocked).toBeNull();
  });

  it('a mainnet manifest, a dirty tree, no verify record: refused before the install, nothing run', async () => {
    const s = session();
    const main = await s.run([ENV], { manifest: MANIFEST.replace('"network": "testnet"', '"network": "mainnet"') });
    expect(main.code).toBe(1);
    expect(main.out).toContain('not testnet: deploy:all acts on testnet envs only, never mainnet');
    expect(main.ran).toEqual([]);
    s.g.status = ' M x';
    const dirty = await s.run([ENV]);
    expect(dirty.code).toBe(1);
    expect(dirty.ran).toEqual([]);
  });

  it('a failed install: nothing more runs', async () => {
    const r = await session().run([ENV], { override: (c) => (c === INSTALL ? { code: 1, output: 'ERR_PNPM_OUTDATED_LOCKFILE\n' } : undefined) });
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED: the install failed (exit 1');
    expect(r.ran).toEqual([INSTALL]);
  });
});

describe('deploy:all: a change only to test-only contract files (contract-test-only.ts) is no contract change', () => {
  const PASSKEYS = 'contracts/hana-signer/src/tests/email/passkeys.rs';
  const refusedAsToday = (n: number) =>
    `REFUSED: contracts/hana-signer changed since sandbox-dev-2026-12-11 (${n} file${n === 1 ? '' : 's'}) and no contract:verify pass is noted for this env. Upgrade the contract first (corepack pnpm contract:prepare sandbox-dev`;
  const verified = { format: 'hana-id/contract-verified/v2', env: ENV, commit: OTHER, source: TREE, codeHash: LIVE, stateVersion: 7, verifiedAt: '2026-12-14T09:00:00.000Z', signer: SIGNER, chainId: 'testnet' };

  it('the 2026-12-16 release: only src/tests/email/passkeys.rs changed: a code is given, then it deploys; the live hash is still checked against the noted pass (D1157)', async () => {
    const s = session({ git: { diff: PASSKEYS } });
    let reads = 0;
    const live = async () => (reads++, LIVE);
    const r = await s.run([ENV], { live });
    expect(r.code).toBe(CONFIRM_EXIT);
    expect(r.out).toContain("Contract:        contracts/hana-signer changed since sandbox-dev-2026-12-11 only in test-only files (1: src/tests/email/passkeys.rs), which can't change the deployed contract: no contract upgrade in this release");
    expect(r.out).not.toContain('REFUSED');
    const done = await s.run([ENV, '--confirm', codeIn(r.out)], { live });
    expect(done.code).toBe(0);
    expect(deploys(done.envRan).length).toBeGreaterThan(0);
    expect(reads).toBeGreaterThan(0);
  });

  it('a src change still refuses, with the same message as before; so does one mixed with a test-only file', async () => {
    const one = await session({ git: { diff: 'contracts/hana-signer/src/passkeys.rs' }, verified: undefined }).run([ENV]);
    expect(one.code).toBe(1);
    expect(one.out).toContain(refusedAsToday(1));
    const mixed = await session({ git: { diff: `${PASSKEYS}\ncontracts/hana-signer/src/lib.rs` }, verified: undefined }).run([ENV]);
    expect(mixed.code).toBe(1);
    expect(mixed.out).toContain(refusedAsToday(2));
    expect(mixed.out).not.toContain('test-only');
  });

  it.each(['Cargo.toml', 'Cargo.lock', 'build.rs', 'rust-toolchain.toml', '.cargo/config.toml', 'src/registry.rs'])('a %s change still refuses, alone or with a test-only file', async (f) => {
    const alone = await session({ git: { diff: `contracts/hana-signer/${f}` }, verified: undefined }).run([ENV]);
    expect(alone.code).toBe(1);
    expect(alone.out).toContain(refusedAsToday(1));
    const mixed = await session({ git: { diff: `${PASSKEYS}\ncontracts/hana-signer/${f}` }, verified: undefined }).run([ENV]);
    expect(mixed.code).toBe(1);
    expect(mixed.out).toContain(refusedAsToday(2));
  });

  it("test-only files changed but the rule can't apply (a build.rs, a legacy .cargo/config, rustc reads the file, cargo missing): refused, saying why", async () => {
    const STEP = 'the step-by-step deploy (deploy:prepare, deploy:migrate, deploy:env) still works';
    const cases: [GitState['crate'], SourcesRead | undefined, string][] = [
      [{ 'build.rs': { text: 'fn main() {}\n' } }, undefined, 'contracts/hana-signer/build.rs exists (a build script can read any file)'],
      [{ '.cargo/config': { text: '[build]\nrustflags = ["--cfg", "test"]\n' } }, undefined, 'contracts/hana-signer/.cargo/config exists'],
      [undefined, () => [...NON_TEST_READS, PASSKEYS], `the non-test wasm build reads ${PASSKEYS} (rustc's dep-info), so it is not test-only`],
      [undefined, () => `the non-test cargo check that shows which files the wasm build reads could not run (cargo: spawnSync cargo ENOENT; is cargo with the wasm32-unknown-unknown target installed?): ${STEP}`, `could not run (cargo: spawnSync cargo ENOENT; is cargo with the wasm32-unknown-unknown target installed?): ${STEP}`],
    ];
    for (const [crate, reads, why] of cases) {
      const r = await session({ git: { diff: PASSKEYS, ...(crate ? { crate } : {}) }, verified: undefined }).run([ENV], reads ? { reads } : {});
      expect(r.code, why).toBe(1);
      expect(r.out).toContain(`REFUSED: contracts/hana-signer changed since sandbox-dev-2026-12-11 (1 file), all of them test-only by path, but the test-only rule can't apply: `);
      expect(r.out).toContain(why);
      expect(r.out).toMatch(/can't apply: [^\n]+ and no contract:verify pass is noted for this env\. Upgrade the contract first/u);
    }
  });

  it('rustc is asked once per plan, and only for a test-only change', async () => {
    let asked = 0;
    const reads: SourcesRead = () => (asked++, NON_TEST_READS);
    await session({ git: { diff: PASSKEYS } }).run([ENV], { reads });
    expect(asked).toBe(1);
    await session({ git: { diff: 'contracts/hana-signer/src/lib.rs' } }).run([ENV], { reads });
    await session({ git: { diff: '' } }).run([ENV], { reads });
    expect(asked).toBe(1);
  });

  it('a pass noted for a build this checkout differs from only in test-only files counts (the live hash still checked); a src difference does not', async () => {
    const git = { diff: 'contracts/hana-signer/src/lib.rs', diffFrom: { [OTHER]: PASSKEYS }, sources: { [OTHER]: TREE } };
    const ok = await session({ git }).run([ENV], { verified });
    expect(ok.code).toBe(CONFIRM_EXIT);
    expect(ok.out).toContain(`contract:verify passed on sandbox-dev for this source (a build made at ${OTHER.slice(0, 12)}; this checkout differs from it only in test-only files) (2026-12-14T09:00:00.000Z), and ${SIGNER} runs that code (${LIVE})`);
    const wrongLive = await session({ git }).run([ENV], { verified, live: async () => '11111111111111111111111111111111' });
    expect(wrongLive.code).toBe(1);
    expect(wrongLive.out).toContain(`runs code 11111111111111111111111111111111, not the ${LIVE}`);
    const src = await session({ git: { ...git, diffFrom: { [OTHER]: `${PASSKEYS}\ncontracts/hana-signer/src/lib.rs` } } }).run([ENV], { verified });
    expect(src.code).toBe(1);
    expect(src.out).toContain('was for other contract source than this checkout');
    const otherEnv = await session({ git }).run([ENV], { verified: { ...verified, env: 'sandbox-other' } });
    expect(otherEnv.code).toBe(1);
    expect(otherEnv.out).toContain('the noted contract:verify pass is for sandbox-other');
    for (const bad of [null, 'x', { ...verified, commit: '--output=x' }]) expect((await session({ git }).run([ENV], { verified: bad })).code).toBe(1);
  });

  it("the pass's commit doesn't have the source it records (or git can't read it): refused, saying so", async () => {
    for (const sources of [{ [OTHER]: SOURCE }, {}] as Record<string, string>[]) {
      const r = await session({ git: { diff: 'contracts/hana-signer/src/lib.rs', diffFrom: { [OTHER]: PASSKEYS }, sources } }).run([ENV], { verified });
      expect(r.code).toBe(1);
      expect(r.out).toContain(`REFUSED: contracts/hana-signer changed since sandbox-dev-2026-12-11 (1 file) and the noted contract:verify pass's commit ${OTHER.slice(0, 12)} doesn't have the contracts/hana-signer source the pass records. Upgrade the contract first`);
    }
  });

  it("the difference from the pass's build is test-only but the proof fails: refused, saying why (not \"other contract source\")", async () => {
    const r = await session({ git: { diff: 'contracts/hana-signer/src/lib.rs', diffFrom: { [OTHER]: PASSKEYS }, sources: { [OTHER]: TREE }, crate: { 'build.rs': { text: 'fn main() {}\n' } } } }).run([ENV], { verified });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`REFUSED: contracts/hana-signer changed since sandbox-dev-2026-12-11 (1 file) and this checkout differs from the build the noted contract:verify pass checked (made at ${OTHER.slice(0, 12)}) only in test-only files, but the test-only rule can't apply: contracts/hana-signer/build.rs exists (a build script can read any file). Upgrade the contract first`);
    expect(r.out).not.toContain('other contract source');
    const read = await session({ git: { diff: 'contracts/hana-signer/src/lib.rs', diffFrom: { [OTHER]: PASSKEYS }, sources: { [OTHER]: TREE } } }).run([ENV], { verified, reads: () => [...NON_TEST_READS, PASSKEYS] });
    expect(read.code).toBe(1);
    expect(read.out).toContain(`only in test-only files, but the test-only rule can't apply: the non-test wasm build reads ${PASSKEYS} (rustc's dep-info), so it is not test-only. Upgrade the contract first`);
  });

  it("git can't compare with the pass's commit: refused, saying so", async () => {
    const s = session({ git: { diff: 'contracts/hana-signer/src/lib.rs', sources: { [OTHER]: TREE } } });
    const base = fakeGit(s.g);
    const git: GitRun = (a) => (a[0] === 'diff' && a[3] === OTHER ? { status: 128, stdout: '' } : base(a));
    const st = await contractState({ git, env: ENV, head: HEAD, verified, contractAfter: false, liveCodeHash: async () => LIVE, signer: SIGNER, chainId: 'testnet', sourcesRead: nonTest });
    expect(st.blocked).toContain(`and git could not compare contracts/hana-signer with ${OTHER.slice(0, 12)}, the commit of the build the noted contract:verify pass checked. Upgrade the contract first`);
  });

  it('contractState, as a function: test-only is unchanged (a noted pass still needed, D1157); no earlier tag still needs a pass or --contract-after', async () => {
    const base = { env: ENV, head: HEAD, verified: undefined, contractAfter: false, liveCodeHash: async () => LIVE, signer: SIGNER, chainId: 'testnet', sourcesRead: nonTest };
    expect((await contractState({ ...base, git: fakeGit({ diff: PASSKEYS }) })).blocked).toContain("only in test-only files (1: src/tests/email/passkeys.rs), which can't change the deployed contract, but no contract:verify pass shows");
    expect((await contractState({ ...base, git: fakeGit({ diff: PASSKEYS }), verified: PASSED })).blocked).toBeNull();
    const g = fakeGit({ diff: PASSKEYS });
    const none: GitRun = (a) => (a[0] === 'tag' ? { status: 0, stdout: '' } : g(a));
    expect((await contractState({ ...base, git: none })).blocked).toContain("no earlier sandbox-dev deploy tag to compare contracts/hana-signer with, so a contract change can't be ruled out");
  });
});

describe('deploy:all: the contract unchanged since the last tag still needs a noted pass whose code is live (D1157, PR 526 review L1)', () => {
  const PASSKEYS = 'contracts/hana-signer/src/tests/email/passkeys.rs';
  /** A pass noted for older contract source (TREE, a build made at OTHER, whose src differs from this checkout's). */
  const older = { ...PASSED, source: TREE };
  const olderGit: GitState = { diff: '', sources: { [OTHER]: TREE }, diffFrom: { [OTHER]: 'contracts/hana-signer/src/lib.rs' } };
  const VERIFY_IT = `  - nothing owed (${SIGNER} already runs this source's build): corepack pnpm contract:verify sandbox-dev (it only reads, and notes the pass)`;
  const GONE = '  - and if .secrets/sandbox-dev/contract-upgrade.json is gone: corepack pnpm contract:prepare sandbox-dev at this commit first, then corepack pnpm contract:verify sandbox-dev';
  const UPGRADE = '  - the upgrade owed: corepack pnpm contract:prepare sandbox-dev, then the steps it prints, ending with corepack pnpm contract:verify sandbox-dev';
  const TERMINAL = "run deploy:all with --contract-after from a terminal (the deploy console can't pass it)";

  it('unchanged, with a pass for this source whose code is live: a code is given, then it deploys', async () => {
    const s = session();
    const r = await s.run([ENV]);
    expect(r.code).toBe(CONFIRM_EXIT);
    expect(r.out).toContain(`Contract:        contracts/hana-signer unchanged since sandbox-dev-2026-12-11: no contract upgrade in this release; contract:verify passed on sandbox-dev for this source (2026-12-14T09:00:00.000Z), and ${SIGNER} runs that code (${LIVE})`);
    const done = await s.run([ENV, '--confirm', codeIn(r.out)]);
    expect(done.code).toBe(0);
    expect(deploys(done.envRan).length).toBeGreaterThan(0);
  });

  const PREPARE = `  - first: corepack pnpm contract:prepare sandbox-dev at this commit. If it says ${SIGNER} already runs this build, then corepack pnpm contract:verify sandbox-dev; if not, the steps it prints (the upgrade), ending with contract:verify`;
  const PUT_OFF = `An earlier release put the contract upgrade off (deploy:all --contract-after, or a deploy step by step), or this source's change since builds to the same code: ${SIGNER} still runs ${LIVE}, the build of older contract source (made at ${OTHER.slice(0, 12)}) that contract:verify last checked.`;

  it('unchanged after a release that put the upgrade off: refused before any code, saying so; the remedy is contract:prepare at this commit (L3b)', async () => {
    const r = await session({ git: olderGit, verified: older }).run([ENV]);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`REFUSED: ${PUT_OFF}\ncontracts/hana-signer unchanged since sandbox-dev-2026-12-11, but no contract:verify pass shows ${SIGNER} runs this source's build: the last contract:verify pass on sandbox-dev`);
    expect(r.out).toContain(`What to run:\n${PREPARE}\n  - or, when the release's own section in docs/operations.md puts the contract after the Workers: ${TERMINAL}`);
    // contract:verify alone would only note the older build again: not offered here; no "still hasn't run" claim.
    expect(r.out).not.toContain(VERIFY_IT);
    expect(r.out).not.toContain("still hasn't run");
    expect(r.out).toContain('Contract:        contracts/hana-signer unchanged since sandbox-dev-2026-12-11, but the live contract is NOT SHOWN to be its build');
    expect(r.out).not.toContain('--confirm sandbox-dev-');
    expect(changes(r.ran)).toEqual([]);
    expect(r.envRan).toEqual([]);
    expect(r.events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'refused', why: expect.stringContaining('An earlier release put the contract upgrade off') });
    // The same after a test-only change since the tag.
    const t = await session({ git: { ...olderGit, diff: PASSKEYS, diffFrom: { [OTHER]: `${PASSKEYS}\ncontracts/hana-signer/src/lib.rs` } }, verified: older }).run([ENV]);
    expect(t.code).toBe(1);
    expect(t.out).toContain('REFUSED: An earlier release put the contract upgrade off');
    expect(t.out).toContain("only in test-only files (1: src/tests/email/passkeys.rs), which can't change the deployed contract, but no contract:verify pass shows");
  });

  it('the pass\'s commit not in this checkout\'s history: neutral words, no "put off" claim (L3a); the same remedy', async () => {
    const r = await session({ git: { ...olderGit, notAncestors: [OTHER] }, verified: older }).run([ENV]);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`REFUSED: ${SIGNER} runs ${LIVE}, the build contract:verify last checked, made at ${OTHER.slice(0, 12)} from other contract source (a commit not in this checkout's history).\n`);
    expect(r.out).not.toContain('put the contract upgrade off');
    expect(r.out).toContain(`What to run:\n${PREPARE}\n`);
  });

  it('the console\'s run (no --contract-after there): refused the same way, the message in its log and its run record', async () => {
    const r = await session({ git: olderGit, verified: older }).run([ENV], { strict: true });
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED: An earlier release put the contract upgrade off');
    expect(r.out).toContain("(the deploy console can't pass it)");
    expect(r.events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'refused', why: expect.stringContaining('contract:prepare sandbox-dev at this commit') });
  });

  it('a pass noted for another signer account or network, or from before passes named them: refused, with contract:verify to run again (M1)', async () => {
    const again = 'run corepack pnpm contract:verify sandbox-dev again to note it as this version does';
    let reads = 0;
    const live = async () => (reads++, LIVE);
    const other = await session({ verified: { ...PASSED, signer: 'hana-id-signer-other.testnet' } }).run([ENV], { live });
    expect(other.code).toBe(1);
    expect(other.out).toContain(`the noted contract:verify pass read hana-id-signer-other.testnet, not this env's signer ${SIGNER} (envs/sandbox-dev.json): ${again}`);
    const net = await session({ verified: { ...PASSED, chainId: 'mainnet' } }).run([ENV], { live });
    expect(net.code).toBe(1);
    expect(net.out).toContain(`the noted contract:verify pass read the "mainnet" network, not testnet: ${again}`);
    const { signer: _s, chainId: _c, ...bare } = PASSED;
    const v1 = await session({ verified: { ...bare, format: 'hana-id/contract-verified/v1' } }).run([ENV], { live });
    expect(v1.code).toBe(1);
    expect(v1.out).toContain(`the noted contract:verify pass is from before passes named the signer account and the network: ${again}`);
    expect(v1.out).toContain(VERIFY_IT);
    const noNames = await session({ verified: bare }).run([ENV], { live });
    expect(noNames.code).toBe(1);
    expect(noNames.out).toContain(`the noted contract:verify pass doesn't name the signer account and the network: ${again}`);
    // None of them is matched to the live code (the live hash isn't read), and a changed source is refused the same way.
    expect(reads).toBe(0);
    const changed = await session({ git: { diff: 'contracts/hana-signer/src/lib.rs' }, verified: { ...PASSED, signer: 'x.testnet' } }).run([ENV]);
    expect(changed.code).toBe(1);
    expect(changed.out).toContain("the noted contract:verify pass read x.testnet, not this env's signer");
  });

  it('--contract-after still goes ahead, and its code needs --contract-after', async () => {
    const s = session({ git: olderGit, verified: older });
    const r = await s.run([ENV, '--contract-after']);
    expect(r.code).toBe(CONFIRM_EXIT);
    expect(r.out).toContain('Contract:        contracts/hana-signer unchanged since sandbox-dev-2026-12-11, but the live contract is not shown to be its build (the last contract:verify pass on sandbox-dev');
    expect(r.out).toContain('--contract-after: the upgrade comes after this deploy; then: corepack pnpm contract:prepare sandbox-dev');
    const done = await s.run([ENV, '--confirm', codeIn(r.out), '--contract-after']);
    expect(done.code).toBe(0);
  });

  it('a pass for this source whose code the signer does not run: refused (no "put off" claim); the live hash read is that comparison', async () => {
    const r = await session().run([ENV], { live: async () => '11111111111111111111111111111111' });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`REFUSED: contracts/hana-signer unchanged since sandbox-dev-2026-12-11, but no contract:verify pass shows ${SIGNER} runs this source's build: ${SIGNER} runs code 11111111111111111111111111111111, not the ${LIVE} the noted contract:verify pass checked. What to run:\n${VERIFY_IT}`);
    expect(r.out).not.toContain('put the contract upgrade off');
    // A pass for older source and other live code: refused, without claiming which case it is.
    const o = await session({ git: olderGit, verified: older }).run([ENV], { live: async () => '11111111111111111111111111111111' });
    expect(o.code).toBe(1);
    expect(o.out).toContain('was for other contract source than this checkout');
    expect(o.out).not.toContain('put the contract upgrade off');
  });

  it('the RPC fails: refused (fail closed), with the --contract-after way out; --contract-after goes', async () => {
    const down = async (): Promise<string | null> => {
      throw new Error('fetch failed');
    };
    const r = await session().run([ENV], { live: down });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`REFUSED: contracts/hana-signer unchanged since sandbox-dev-2026-12-11, but no contract:verify pass shows ${SIGNER} runs this source's build: ${SIGNER}'s live code hash could not be read (fetch failed), so the noted contract:verify pass can't be matched to it. What to run:`);
    expect(r.out).toContain(TERMINAL);
    const gone = await session().run([ENV], { live: async () => null });
    expect(gone.code).toBe(1);
    expect(gone.out).toContain(`${SIGNER} does not exist on the network`);
    expect((await session().run([ENV, '--contract-after'], { live: down })).code).toBe(CONFIRM_EXIT);
    // An older pass and the RPC down: refused, without the "put off" claim.
    const o = await session({ git: olderGit, verified: older }).run([ENV], { live: down });
    expect(o.code).toBe(1);
    expect(o.out).not.toContain('put the contract upgrade off');
  });

  it('the first run after this ships (no pass ever noted, the live code this source\'s build): refused, with the contract:verify line; after it, goes', async () => {
    let reads = 0;
    const live = async () => (reads++, LIVE);
    const r = await session({ verified: undefined }).run([ENV], { live });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`REFUSED: contracts/hana-signer unchanged since sandbox-dev-2026-12-11, but no contract:verify pass shows ${SIGNER} runs this source's build: no contract:verify pass is noted for this env. What to run:\n${VERIFY_IT}\n${GONE}\n${UPGRADE}\n`);
    // Each line fits the deploy console's LINE_MAX (400).
    for (const l of r.out.split('\n')) expect(l.length).toBeLessThanOrEqual(400);
    expect(r.out).toContain(TERMINAL);
    expect(r.out).not.toContain('put the contract upgrade off');
    expect(reads).toBe(0);
    // sandbox-dev today: contract:verify notes the 2026-12-14 build (made at an older commit whose source differs from
    // this checkout's only in test-only files, src/tests/email/...), whose code is live: the next run goes ahead.
    const today = await session({ git: { diff: PASSKEYS, sources: { [OTHER]: TREE }, diffFrom: { [OTHER]: PASSKEYS } }, verified: older }).run([ENV], { live });
    expect(today.code).toBe(CONFIRM_EXIT);
    expect(today.out).toContain(`contract:verify passed on sandbox-dev for this source (a build made at ${OTHER.slice(0, 12)}; this checkout differs from it only in test-only files) (2026-12-14T09:00:00.000Z), and ${SIGNER} runs that code (${LIVE})`);
    expect(reads).toBeGreaterThan(0);
  });
});

describe("deploy:all's contract reads: the network checked, a timeout, and cargo at most once a commit (PR 530's review, L2, M2, N2)", () => {
  const PASSKEYS = 'contracts/hana-signer/src/tests/email/passkeys.rs';
  const m = { rpc: 'https://rpc.example/', signer: SIGNER, network: 'testnet' as const };

  it('liveCodeHashOf: the code hash from an RPC on the manifest\'s network; another network is an error (a refusal at the gate)', async () => {
    const rpc = (chain: string, account: { code_hash: string } | null) => ({ chainId: async () => chain, account: async () => account as never });
    expect(await liveCodeHashOf(m, rpc('testnet', { code_hash: LIVE }))).toBe(LIVE);
    expect(await liveCodeHashOf(m, rpc('testnet', null))).toBeNull();
    await expect(liveCodeHashOf(m, rpc('mainnet', { code_hash: LIVE }))).rejects.toThrow('https://rpc.example/ says it is "mainnet", not testnet');
    // At the gate: refused, fail closed, with --contract-after still a way out.
    const r = await session().run([ENV], { live: () => liveCodeHashOf(m, rpc('mainnet', { code_hash: LIVE })) });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`${SIGNER}'s live code hash could not be read (https://rpc.example/ says it is "mainnet", not testnet)`);
  });

  it('NearRpc with a timeout aborts a request that hangs; the gate\'s read uses one', async () => {
    expect(LIVE_READ_TIMEOUT_MS).toBeGreaterThan(0);
    const seen: (AbortSignal | undefined)[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = ((_u: unknown, init?: RequestInit) => {
      seen.push(init?.signal ?? undefined);
      if (!init?.signal) return Promise.reject(new Error('no signal'));
      return new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(new Error('aborted by the timeout'))));
    }) as typeof fetch;
    try {
      await expect(new NearRpc('https://rpc.example/', 20).chainId()).rejects.toThrow('aborted by the timeout');
      expect(seen[0]).toBeInstanceOf(AbortSignal);
      // No timeout of its own: a send gets no signal (a read gets the client's 20 s retry limit, near.test.ts).
      await new NearRpc('https://rpc.example/').call('send_tx', {}).catch(() => undefined);
      expect(seen[1]).toBeUndefined();
    } finally {
      globalThis.fetch = real;
    }
  }, 2_000);

  it('cachedSourcesRead: one cargo check for the plan, the re-read and the --confirm run; keyed exactly; only a success kept; a bad file runs the check', () => {
    const files = new Map<string, string>();
    let checks = 0;
    const result: { v: string[] | string } = { v: NON_TEST_READS };
    const read = () => (checks++, result.v);
    const g = fakeGit({});
    const make = (git: GitRun = g) => cachedSourcesRead({ git, read, file: '/cache.json', readFile: (f) => files.get(f) ?? (() => { throw new Error('ENOENT'); })(), writeFile: (f, t) => files.set(f, t) });
    expect(make()(HEAD)).toEqual(NON_TEST_READS);
    expect(make()(HEAD)).toEqual(NON_TEST_READS); // another run (the --confirm one): from the file
    expect(checks).toBe(1);
    expect(JSON.parse(files.get('/cache.json')!)).toMatchObject({ format: SOURCES_READ_CACHE_FORMAT, key: [HEAD, SOURCE, expect.stringContaining('--cfg near')] });
    // Another commit, or the same commit with another contract tree: the check runs again.
    const other = 'a'.repeat(40);
    const g2: GitRun = (a) => (a.join(' ') === `rev-parse --verify ${other}:contracts/hana-signer` ? { status: 0, stdout: `${SOURCE}\n` } : g(a));
    make(g2)(other);
    expect(checks).toBe(2);
    const g3: GitRun = (a) => (a.join(' ') === `rev-parse --verify ${HEAD}:contracts/hana-signer` ? { status: 0, stdout: `${TREE}\n` } : g(a));
    make(g3)(HEAD);
    expect(checks).toBe(3);
    // A failed check is never kept; a file this version doesn't write (or a list of non-strings) runs the check.
    files.clear();
    result.v = 'cargo: spawnSync cargo ENOENT';
    expect(make()(HEAD)).toBe('cargo: spawnSync cargo ENOENT');
    expect(files.size).toBe(0);
    result.v = NON_TEST_READS;
    for (const bad of ['not json', JSON.stringify({ format: 'x', key: [HEAD, SOURCE], reads: [] }), JSON.stringify({ format: SOURCES_READ_CACHE_FORMAT, key: [HEAD, SOURCE, 'x'], reads: [] }), JSON.stringify({ format: SOURCES_READ_CACHE_FORMAT, key: JSON.parse(files.get('/cache.json') ?? 'null')?.key ?? null, reads: [1] })]) {
      files.set('/cache.json', bad);
      const before = checks;
      make()(HEAD);
      expect(checks).toBe(before + 1);
    }
    // The exact key but a list the uncached path wouldn't accept (empty, or no src/lib.rs): the check runs (L5).
    const key = JSON.parse(files.get('/cache.json')!).key;
    for (const reads of [[], ['contracts/hana-signer/src/registry.rs'], NON_TEST_READS.filter((r) => !r.endsWith('/lib.rs'))]) {
      files.set('/cache.json', JSON.stringify({ format: SOURCES_READ_CACHE_FORMAT, key, reads }));
      const before = checks;
      expect(make()(HEAD)).toEqual(NON_TEST_READS);
      expect(checks, JSON.stringify(reads)).toBe(before + 1);
    }
    // The same key and an accepted list: no check.
    const before = checks;
    make()(HEAD);
    expect(checks).toBe(before);
    // A write that fails: the result still comes back; the next run checks again.
    const failing = cachedSourcesRead({ git: g, read, file: '/x', readFile: () => { throw new Error('ENOENT'); }, writeFile: () => { throw new Error('EACCES'); } });
    expect(failing(HEAD)).toEqual(NON_TEST_READS);
  });

  it('contractState with cargo: false (the console panel) never runs the check: NEEDS_CARGO, not a refusal; without the question it answers as the gate', async () => {
    let checks = 0;
    const base = { env: ENV, head: HEAD, verified: PASSED, contractAfter: false, liveCodeHash: async () => LIVE, signer: SIGNER, chainId: 'testnet', sourcesRead: () => (checks++, NON_TEST_READS), cargo: false };
    const t = await contractState({ ...base, git: fakeGit({ diff: PASSKEYS }) });
    expect(t).toMatchObject({ blocked: null, needsCargo: true });
    expect(t.line).toContain(NEEDS_CARGO);
    // The same-build question too (a pass for a build that differs only in test-only files).
    const sb = await contractState({ ...base, verified: { ...PASSED, source: TREE }, git: fakeGit({ diff: '', diffFrom: { [OTHER]: PASSKEYS }, sources: { [OTHER]: TREE } }) });
    expect(sb.needsCargo).toBe(true);
    expect(checks).toBe(0);
    // No test-only question: the gate's own answer, refusals included.
    expect((await contractState({ ...base, git: fakeGit({}) })).blocked).toBeNull();
    expect((await contractState({ ...base, verified: undefined, git: fakeGit({}) })).blocked).toContain('no contract:verify pass is noted for this env');
    expect((await contractState({ ...base, git: fakeGit({ diff: 'contracts/hana-signer/src/lib.rs' }), verified: undefined })).blocked).toContain('Upgrade the contract first');
  });

  it('within one evaluation the cargo check runs once for the commit, for both the tag\'s and the pass\'s comparison (N2)', async () => {
    const asked: string[] = [];
    const st = await contractState({ git: fakeGit({ diff: PASSKEYS, diffFrom: { [OTHER]: PASSKEYS }, sources: { [OTHER]: TREE } }), env: ENV, head: HEAD, verified: { ...PASSED, source: TREE }, contractAfter: false, liveCodeHash: async () => LIVE, signer: SIGNER, chainId: 'testnet', sourcesRead: (rev) => (asked.push(rev), NON_TEST_READS) });
    expect(st.blocked).toBeNull();
    expect(asked).toEqual([HEAD]);
  });
});

describe('deploy:all with two confirmations (deployConfirmations "two"; any env not on testnet by default)', () => {
  const TWO = MANIFEST.replace('"network": "testnet",', '"network": "testnet",\n  "deployConfirmations": "two",');

  it('without a terminal: the first code covers the database changes only; then a new summary and code for the Workers', async () => {
    const s = session();
    const first = await s.run([ENV], { manifest: TWO });
    expect(first.out).toContain('Confirmations:   two: one before the database changes, another before the Workers (envs/sandbox-dev.json deployConfirmations "two")');
    expect(first.out).toContain('This confirmation covers: the database changes above (the Workers below get their own confirmation after them).');
    const second = await s.run([ENV, '--confirm', codeIn(first.out)], { manifest: TWO });
    expect(second.code).toBe(CONFIRM_EXIT);
    expect(changes(second.ran)).toHaveLength(2);
    expect(second.envRan).toEqual([]);
    expect(second.out).toContain('The database changes are done. On sandbox-dev the Workers get their own confirmation');
    const workers = codeIn(second.out);
    expect(workers).not.toBe(codeIn(first.out));
    const third = await s.run([ENV, '--confirm', workers], { manifest: TWO });
    expect(third.code).toBe(0);
    expect(changes(third.ran)).toEqual([]);
    expect(deploys(third.envRan).length).toBeGreaterThan(5);
  });

  it('in a terminal: asked twice, once before each kind of change', async () => {
    const s = session();
    const r = await s.run([ENV], { manifest: TWO, tty: true });
    expect(r.code).toBe(0);
    expect(r.asked).toHaveLength(2);
    // The second question comes after the database changes and before the first Worker deploy.
    expect(r.asked[1]).toMatch(/Type the code \(sandbox-dev-[0-9a-f]{6}\)/u);
    expect(r.out.indexOf('The database changes are done.')).toBeGreaterThan(r.out.indexOf('migrations apply'));
    expect(changes(r.ran)).toHaveLength(2);
    expect(deploys(r.envRan).length).toBeGreaterThan(5);
  });
});

describe("deploy:all as the deploy console runs it (strictWorkers): the same steps, the Workers through deploy:env --strict", () => {
  const strictDeploys = (ran: string[]) => ran.filter((r) => / run deploy(?::pages:strict| --strict)$/u.test(r));

  it('the same legs and the same question; the Workers leg is deploy:env --strict, each Worker after its deployment read', async () => {
    const s = session();
    const r = await s.run([ENV], { tty: true, strict: true });
    expect(r.code).toBe(0);
    expect(r.ran[0]).toBe(INSTALL);
    expect(changes(r.ran)).toHaveLength(2);
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]).toMatch(/^\nType the code \(sandbox-dev-[0-9a-f]{6}\) or the env name \(sandbox-dev\) to go on: $/u);
    expect(codeInQuestion(r.asked[0]!)).toMatch(/^sandbox-dev-[0-9a-f]{6}$/u);
    expect(deploys(r.envRan)).toEqual([]);
    expect(strictDeploys(r.envRan)).toHaveLength(10);
    expect(r.envRan.filter((c) => c.includes('deployments status --json'))).toHaveLength(11);
    // The summary shows the strict plan and what it means before the question.
    expect(r.out).toContain('The Workers (deploy:env sandbox-dev --strict, after the database changes; it stops at the first failure):');
    expect(r.out.indexOf(STRICT_PLAN_LINES[1]!)).toBeLessThan(r.out.indexOf('════ 3. the database changes'));
    expect(r.out).toContain('════ 4. the Workers (deploy:env sandbox-dev --strict) ════');
    expect(r.events[0]).toMatchObject({ type: 'run-started', command: 'deploy:all', flags: ['console'] });
    expect(r.events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'pass' });
  });

  it("the code is the strict plan's: the Worker plan it binds is deploy:env --strict's", () => {
    const m = loadEnv(ENV);
    expect(planKey(m, true)).not.toEqual(planKey(m));
    expect(planKey(m, true).join('\n')).toContain('--strict');
    expect(planKey(m).join('\n')).not.toContain('strict');
  });

  it('a strict stop inside deploy:all: the run ends failed at the Worker, with the stop and the terminal resume, and nothing after it uploads', async () => {
    const s = session();
    const r = await s.run([ENV], {
      tty: true,
      strict: true,
      override: (c) => (c.endsWith('@hana-id/console run deploy --strict') ? { code: 1, output: '▲ [WARNING] You are about to upload a Worker that was last updated via the script API.\n✘ [ERROR] Aborting the upload operation because of conflicts. To override and upload anyway, remove the `--strict` flag\n' } : undefined),
    });
    expect(r.code).toBe(1);
    expect(strictDeploys(r.envRan).map((c) => /@hana-id\/([\w-]+) run/u.exec(c)![1])).toEqual(['files', 'api', 'api', 'email-issuer', 'console']);
    expect(r.out).toContain('What wrangler found: it was last updated through the script API, not by wrangler deploy.');
    expect(r.events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'fail', failedAt: 'console', resume: 'corepack pnpm deploy:env sandbox-dev --from console', stop: { worker: 'the console Worker' } });
  });

  it("refused before any code when deploy:env --strict would refuse (strictRefusals, addressRefusals): a web address changed since the last tag, HANA_DEMO_ORIGIN", async () => {
    const raw = JSON.parse(MANIFEST) as { admin: Record<string, unknown> };
    const moved = await session({ git: { shown: JSON.stringify({ ...raw, admin: { ...raw.admin, origin: 'https://admin-old.tingtc.workers.dev' } }) } }).run([ENV], { tty: true, strict: true });
    expect(moved.code).toBe(1);
    expect(moved.asked).toEqual([]);
    expect(changes(moved.ran)).toEqual([]);
    expect(moved.envRan).toEqual([]);
    expect(moved.out).toContain("REFUSED: a Worker's web address or name changed since sandbox-dev-2026-12-11 (https://admin-old.tingtc.workers.dev → https://hana-id-admin-sandbox-dev.tingtc.workers.dev, admin.origin)");
    expect(moved.out).toContain('deploy from your terminal, where wrangler asks: corepack pnpm deploy:all sandbox-dev');
    const demo = await session().run([ENV], { tty: true, strict: true, env: { HANA_DEMO_ORIGIN: 'https://demo.example.com' } });
    expect(demo.asked).toEqual([]);
    expect(demo.out).toContain('REFUSED: --strict with HANA_DEMO_ORIGIN set');
    // The terminal's deploy:all doesn't refuse these (wrangler asks there).
    expect((await session({ git: { shown: JSON.stringify({ ...raw, admin: { ...raw.admin, origin: 'https://admin-old.tingtc.workers.dev' } }) } }).run([ENV], { tty: true })).code).toBe(0);
  });

  it('two confirmations: asked twice, as in the terminal', async () => {
    const TWO = MANIFEST.replace('"network": "testnet",', '"network": "testnet",\n  "deployConfirmations": "two",');
    const r = await session().run([ENV], { manifest: TWO, tty: true, strict: true });
    expect(r.code).toBe(0);
    expect(r.asked).toHaveLength(2);
    expect(codeInQuestion(r.asked[0]!)).not.toBe(codeInQuestion(r.asked[1]!));
    expect(changes(r.ran)).toHaveLength(2);
    expect(strictDeploys(r.envRan)).toHaveLength(10);
  });

  it('the terminal path is unchanged: no --strict, no deployment reads, no address check, no console flag', async () => {
    const r = await session().run([ENV], { tty: true });
    expect(r.code).toBe(0);
    expect(r.envRan.join('\n')).not.toMatch(/strict|deployments status/u);
    expect(r.out).not.toMatch(/strict/iu);
    expect(r.events[0]).toMatchObject({ type: 'run-started', flags: [] });
    expect(codeInQuestion('no code here')).toBeNull();
  });
});

describe('deploy:all deploys exactly what deploy:env deploys (the same code path, not a copy of its flags)', () => {
  /** deploy:env run on its own (`deploy:env <env> --yes`), with deploy:all's stand-ins: its commands and git writes. */
  async function direct(): Promise<{ code: number; ran: string[]; writes: string[][] }> {
    const ran: string[] = [];
    const writes: string[][] = [];
    const clock = { t: T0 };
    const deps: DeployEnvDeps = {
      readManifestText: () => MANIFEST,
      git: fakeGit({}),
      readStamp: () => stampOf(),
      env: {},
      dotEnv: null,
      log: () => undefined,
      now: () => (clock.t += 1000),
      interactive: () => true,
      run: async (c) => {
        ran.push(showCmd(c));
        return envOutput(c);
      },
      logDir: () => testTempDir('deploy-env-direct-'),
      fetch: (async () => new Response(null, { status: 204, headers: { 'access-control-allow-headers': 'content-type, x-hana-relay-id, x-hana-relay-key' } })) as typeof fetch,
      sleep: async () => undefined,
      gitWrite: (a) => {
        writes.push(a);
        return { status: 0, output: '' };
      },
    };
    const code = await deployEnv([ENV, '--yes'], deps);
    return { code, ran, writes };
  }

  it("the same commands in the same order (every gen, deploy and check, the API's included) and the same tag", async () => {
    const s = session({ w: world({ ledger: [], api: [] }) });
    const viaAll = await s.run([ENV, '--confirm', codeIn((await s.run([ENV])).out)]);
    const alone = await direct();
    expect(viaAll.code).toBe(0);
    expect(alone.code).toBe(0);
    expect(viaAll.envRan).toEqual(alone.ran);
    expect(viaAll.writes).toEqual(alone.writes);
  });

  it("the API's config is generated as the step-by-step path generates it: `gen <env>`, no --issuer-binding (since D1069 gen binds the issuer itself from the manifest's passkey block)", async () => {
    const s = session({ w: world({ ledger: [], api: [] }) });
    const viaAll = await s.run([ENV, '--confirm', codeIn((await s.run([ENV])).out)]);
    const alone = await direct();
    for (const ran of [viaAll.envRan, alone.ran]) {
      expect(ran.filter((c) => c.includes('@hana-id/api gen'))).toEqual([`${ON}corepack pnpm --filter @hana-id/api gen ${ENV}`]);
      expect(ran.filter((c) => c.includes('@hana-id/api run'))).toEqual([`${ON}corepack pnpm --filter @hana-id/api run deploy`, `${ON}corepack pnpm --filter @hana-id/api run deploy:pages`]);
      expect(ran.join('\n')).not.toContain('--issuer-binding');
    }
  });
});

describe('deploy:all: the wiring', () => {
  it('the root command and the scripts package run lib/deploy-all.ts; the step-by-step commands stay', () => {
    const root = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(root.scripts['deploy:all']).toBe('pnpm --filter @hana-id/scripts run deploy-all');
    for (const c of ['deploy:prepare', 'deploy:migrate', 'deploy:env']) expect(root.scripts[c]).toBeDefined();
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'scripts', 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['deploy-all']).toBe('tsx deploy-all.ts');
  });
});

describe('deploy:all: the run as events, for the run record (D1086)', () => {
  const legs = (es: RunEvent[]) => es.filter((e) => e.type === 'leg-started' || e.type === 'leg-ended').map((e) => `${e.type === 'leg-started' ? '+' : '-'}${e.leg}${e.type === 'leg-ended' ? ` ${e.verdict}` : ''}`);

  it('without a terminal: install, prepare, confirm skipped, run-ended code-printed; the code is in no event', async () => {
    const s = session();
    const r = await s.run([ENV]);
    expect(r.code).toBe(CONFIRM_EXIT);
    expect(r.events[0]).toEqual({ type: 'run-started', command: 'deploy:all', env: ENV, head: HEAD, flags: [] });
    expect(legs(r.events)).toEqual(['+install', '-install pass', '+prepare', '-prepare pass', '+confirm', '-confirm skip']);
    expect(r.events.at(-1)).toEqual({ type: 'run-ended', verdict: 'code-printed', exit: CONFIRM_EXIT });
    expect(JSON.stringify(r.events)).not.toContain(codeIn(r.out));
  });

  it('--confirm: confirm, migrate, workers with deploy:env\'s steps and tag inside, one run-ended pass', async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    const r = await s.run([ENV, '--confirm', code]);
    expect(r.code).toBe(0);
    expect(r.events[0]).toMatchObject({ type: 'run-started', command: 'deploy:all', flags: ['--confirm'] });
    expect(legs(r.events)).toEqual(['+install', '-install pass', '+confirm', '-confirm pass', '+migrate', '-migrate pass', '+workers', '-workers pass']);
    // deploy:env's own start and end are not repeated: one run-started, one run-ended.
    expect(r.events.filter((e) => e.type === 'run-started')).toHaveLength(1);
    expect(r.events.filter((e) => e.type === 'run-ended')).toHaveLength(1);
    const workers = r.events.findIndex((e) => e.type === 'leg-started' && e.leg === 'workers');
    expect(r.events.findIndex((e) => e.type === 'step-started' && e.step === 'api')).toBeGreaterThan(workers);
    expect(r.events.find((e) => e.type === 'tag')).toMatchObject({ tag: `sandbox-dev-${TODAY}`, pushed: true });
    expect(r.events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'pass', exit: 0, partly: null });
    expect(JSON.stringify(r.events)).not.toContain(code);
    // deploy:migrate's and deploy:prepare's own records (D1093) are not opened inside deploy:all: their steps are its legs.
    const steps = r.events.flatMap((e) => (e.type === 'step-started' ? [e.step] : []));
    expect(steps.filter((x) => /^(?:waiting|apply|restore)-|^(?:ledger-snapshot|ledger-compare|app-names|secrets)$/u.test(x))).toEqual([]);
    expect(r.events.some((e) => e.type === 'step-started' && (e.kind === 'read' || e.kind === 'apply'))).toBe(false);
    // Only deploy:migrate's restore points come in, inside the migrate leg: a crashed run can name its exact restore.
    const points = r.events.filter((e) => e.type === 'restore-point');
    expect(points.length).toBeGreaterThan(0);
    const migrate = r.events.findIndex((e) => e.type === 'leg-started' && e.leg === 'migrate');
    for (const p of points) expect(r.events.indexOf(p)).toBeGreaterThan(migrate);
    expect(r.events.indexOf(points.at(-1)!)).toBeLessThan(workers);
  });

  it('a refused code: run-ended refused with why, no leg changes anything', async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    const wrong = code.replace(/.$/u, (c) => (c === '0' ? '1' : '0'));
    const r = await s.run([ENV, '--confirm', wrong]);
    expect(r.code).toBe(1);
    expect(r.events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'refused', exit: 1, failedAt: 'confirm', why: expect.stringContaining('is not this plan') });
    expect(r.events.some((e) => e.type === 'leg-started' && (e.leg === 'migrate' || e.leg === 'workers'))).toBe(false);
  });

  it('in a terminal: waiting for the code; another answer is stopped', async () => {
    const s = session();
    const r = await s.run([ENV], { tty: true, answer: 'no' });
    expect(r.code).toBe(1);
    expect(r.events.some((e) => e.type === 'waiting' && e.for === 'confirm')).toBe(true);
    expect(r.events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'stopped' });
  });

  it('a Worker that fails: run-ended fail from deploy:env, with its resume command', async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    const r = await s.run([ENV, '--confirm', code], { override: (x) => (x.endsWith('@hana-id/api run deploy') ? { code: 1, output: 'boom\n' } : undefined) });
    expect(r.code).toBe(1);
    expect(legs(r.events).slice(-2)).toEqual(['+workers', '-workers fail']);
    expect(r.events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'fail', exit: 1, failedAt: 'api', resume: `corepack pnpm deploy:env ${ENV} --from api`, deployed: ['files'] });
  });

  // PR 441's review, L5: the record starts once the env is a testnet env's manifest.
  it('a mistyped env: no event at all (so no record and no .secrets/<typo>/runs)', async () => {
    const s = session();
    const r = await s.run([ENV], { noManifest: true });
    expect(r.code).toBe(1);
    expect(r.events).toEqual([]);
  });

  // PR 441's review, L6.
  it('an event hook that throws never stops the deploy: the same run, the same output', async () => {
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    const r = await s.run([ENV, '--confirm', code], {
      onEvent: () => {
        throw new Error('the hook broke');
      },
    });
    expect(r.code).toBe(0);
    expect(r.envRan.some((x) => x.endsWith('@hana-id/api run deploy'))).toBe(true);
    expect(r.out).toContain(`OK: every piece of ${ENV} runs`);
  });

  // PR 441's review, M1: .secrets/<env>/runs unusable (here a file in its place): the deploy goes to its end, the run's
  // logs in a temp folder, said once.
  it('a runs folder that cannot be made: the deploy runs to the end with its logs in a temp folder', async () => {
    const root = testTempDir('deploy-all-rec-');
    mkdirSync(join(root, '.secrets', ENV), { recursive: true, mode: 0o700 });
    writeFileSync(runsDir(ENV, root), 'not a folder');
    const warned: string[] = [];
    const rec = createRecorder('deploy:all', { root, warn: (l) => warned.push(l) });
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    let used: string | null = null;
    try {
      const r = await s.run([ENV, '--confirm', code], {
        onEvent: rec.onEvent,
        logDir: () => (used = rec.logDir()),
      });
      expect(r.code).toBe(0);
      expect(r.out).toContain(`OK: every piece of ${ENV} runs`);
      expect(used).not.toBeNull();
      expect(used!.startsWith(tmpdir())).toBe(true);
      expect(existsSync(join(used!, 'summary.txt'))).toBe(true);
      expect(warned).toHaveLength(1);
      expect(warned[0]).toContain(`this run's logs are in ${used}`);
      expect(rec.id()).toBeNull();
      // The run passed: the CLI's finish removes the temp folder (PR 441's follow-up, 4).
      rec.finish(r.code);
      expect(existsSync(used!)).toBe(false);
    } finally {
      if (used) rmSync(used, { recursive: true, force: true });
    }
  });

  it('with a real recorder: the record opens before any leg that changes the env, and holds the whole run', async () => {
    const root = testTempDir('deploy-all-rec-');
    const rec = createRecorder('deploy:all', { root, warn: () => undefined });
    const s = session();
    const code = codeIn((await s.run([ENV])).out);
    const r = await s.run([ENV, '--confirm', code], { onEvent: rec.onEvent, logDir: rec.logDir });
    expect(r.code).toBe(0);
    const [run] = listRuns(ENV, { root });
    expect(run?.id).toBe(rec.id());
    expect(existsSync(join(runsDir(ENV, root), rec.id()!, 'summary.txt'))).toBe(true);
  });
});
