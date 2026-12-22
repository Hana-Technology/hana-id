// deploy:prepare and deploy:migrate (D989): the steps before `deploy:env` that the Tech Lead typed by hand, about
// fifteen commands on 2026-12-09, as two commands a person runs on their own machine:
//
//   deploy:prepare <env>   reads only. deploy:env's own checks (testnet, a clean tree, a deployable commit, a recorded
//                          `verify --full` pass), then the app names the naming rule hides, every database's waiting
//                          migrations (the Neon usage ledger, the API's, the email issuer's, the console's and the
//                          watchdog's D1), a Time Travel bookmark of each D1 that has some, and the ledger snapshot
//                          (`ledger-check <env> snapshot --remote`) when the API's D1 has some; each Worker's secret
//                          NAMES (`wrangler secret list`) against this build's (env-secrets' workerSecretNames). One summary, a small
//                          record in .secrets/<env>/deploy-prepare.json (0600, no secret in it) and the next command.
//   deploy:migrate <env>   applies what the record lists, and only that: refused without a record of this env and this
//                          commit, made within PREPARE_MAX_AGE_MS, whose waiting list is still exactly what the
//                          databases say now. Asks the person to type the env name (as deploy:env), checks the age and
//                          the checkout again, takes a fresh bookmark of each D1 it changes and a fresh ledger snapshot,
//                          then for each database (the ledger, then each D1): the checkout unchanged and exactly the
//                          approved files waiting, the apply, and what it applied held to the approved list. Stops at
//                          the first failure saying which databases changed and which didn't, then runs `ledger-check
//                          compare` against the fresh snapshot and stops unless it reads identical ("kept" plainly,
//                          anything else loudly with the restore commands).
//
// Neither uploads a secret, deploys a Worker or a contract, or pushes a tag. Commands run without a shell (each argv as
// printed), through the same scripts a person would type (usage-migrate, ledger-check, wrangler), which keep their
// own rules on secrets: nothing here reads a secret file; the only file of .secrets/ read is this script's own record.
// Every wrangler command on the API's account gets CLOUDFLARE_ACCOUNT_ID from the manifest's cloudflare.accountId when
// it names one (2026-12-09, D989), the watchdog's `watchdog.cloudflare.accountId`; a shell CLOUDFLARE_ACCOUNT_ID
// naming another account than either stops both commands before any read.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { hasUnusualSpace, testAppWordIn } from '@hana-id/console-core/test-app-words';
import { type Manifest, repoRoot } from '@hana-id/env';
import { WRANGLER_ENV_REFUSED } from '@hana-id/env/local-build';
import { type Stamp, gitIn } from '../verify-stamp.mjs';
import { CliError, parseCli } from './cli.ts';
import { mainAccountEnv, watchdogAccountEnv } from './cloudflare-account.ts';
import { parseD1Json } from './d1.ts';
import { GROUPS, d1Targets, pendingMigrations, secretNamesOf } from './deploy-check.ts';
import { type Cmd, type DotEnvScan, type GitRun, type Preflight, type RunResult, askOnTerminal, defaultManifestText, defaultReadStamp, dotEnvScanOf, judgeD1List, judgeLedgerList, preflight, showCmd, signalStatus, notedNames, shellLine, verifyLines } from './deploy-env.ts';
import { type SecretName, type WorkerTarget, workerSecretNames, workerTargets } from './env-secrets.ts';
import { BOOKMARK, type OnEvent, type RunEvents, type RunStepKind, runEvents } from './run-record.ts';
import { readSecretJson, secretsDir, writeSecretJson } from './secrets.ts';
import { wranglerChildEnv } from '@hana-id/env/wrangler-env';

export const DEPLOY_PREPARE_USAGE = `Usage: pnpm deploy:prepare <env>
  Reads only: deploy:env's checks, the app names to look at, every database's waiting migrations, a restore point
  (Time Travel bookmark) of each D1 that has some, and the ledger snapshot. Prints one summary and the next command,
  and writes a small record (.secrets/<env>/deploy-prepare.json, no secret in it) for deploy:migrate.
  Testnet envs only (docs/operations.md "Simpler deploy").`;

export const DEPLOY_MIGRATE_USAGE = `Usage: pnpm deploy:migrate <env> [--dry-run] [--yes]
  Applies the database migrations deploy:prepare listed for this commit (the usage ledger's, then each D1's), then
  checks the ledger reads identical. Refused without a recent record from deploy:prepare.
  --dry-run   print the plan only; read and change nothing
  --yes       skip the one question (type the env name); needed when there is no terminal to ask on
  Testnet envs only (docs/operations.md "Simpler deploy").`;

/**
 * How long a prepare record counts for: 30 minutes. The summary the person approved, the bookmark and the ledger
 * snapshot describe the databases at that moment. The API keeps writing meanwhile, so the older the snapshot, the more
 * the comparison after the migration has to tell apart, and the more a restore to that bookmark would lose. Thirty
 * minutes is ample to read the summary and decide; anything older is prepared again (it takes a minute).
 */
export const PREPARE_MAX_AGE_MS = 30 * 60_000;
/** A record dated this far in the future (another machine's clock) is refused too. */
export const CLOCK_SKEW_MS = 2 * 60_000;
export const RECORD_FILE = 'deploy-prepare.json';
export const RECORD_FORMAT = 'hana-id/deploy-prepare/v1';

/** One database whose migrations deploy:migrate applies, in the order it applies them. */
export interface DbEntry {
  /** `ledger` (the Neon usage ledger) or a D1's deploy-check group: api, issuer, console, watchdog. */
  key: string;
  /** As shown: "usage ledger (Neon)", "api D1". */
  title: string;
  /** The D1's name, or null for the ledger. */
  db: string | null;
  /** The app directory the D1's wrangler runs in (relative to the repository root), or null for the ledger. */
  dir: string | null;
  pending: string[];
}

export interface RestorePoint {
  key: string;
  db: string;
  dir: string;
  bookmark: string;
  /** When it was read (ISO). */
  at: string;
}

export interface PrepareRecord {
  format: typeof RECORD_FORMAT;
  env: string;
  commit: string;
  preparedAt: string;
  databases: DbEntry[];
  restorePoints: RestorePoint[];
  /** The ledger snapshot's file, when the API's D1 has migrations waiting; null otherwise. */
  snapshot: string | null;
}

/** Runs one command from the repository root. `show`: its output goes to the terminal as it runs (always kept). */
export type Runner = (c: Cmd, o: { show: boolean }) => Promise<RunResult>;

interface CommonDeps {
  readManifestText?: (env: string) => string | null;
  git?: GitRun;
  readStamp?: (tree: string) => Stamp | null;
  env?: NodeJS.ProcessEnv;
  /** The noted names `.env` files set (default: the files, even when `env` is given; `null` reads none: deploy-env.ts dotEnvScanOf). */
  dotEnv?: DotEnvScan | null;
  run?: Runner;
  log?: (line: string) => void;
  now?: () => number;
  /** `.secrets/<env>` (validates the name). */
  secretsEnvDir?: (env: string) => string;
  /**
   * What the run does, as data (D1086, D1093): its start, each read or database change with its verdict, the question,
   * its end. For the deploy console; nothing else changes without it, and a hook that throws never stops the run. Never
   * a command's output, an env value or a snapshot's path; a D1's Time Travel bookmark only as a `restore-point` event
   * (checked whole against its format). deploy:all passes on only the restore points: its own record has the legs.
   */
  onEvent?: OnEvent;
}

export interface PrepareDeps extends CommonDeps {
  /** Writes the record (0600, atomically: writeSecretJson). */
  writeRecord?: (file: string, value: PrepareRecord) => void;
}

export interface MigrateDeps extends CommonDeps {
  /** The record's parsed JSON, or undefined when there is none (readSecretJson: refused unless 0600). */
  readRecord?: (file: string) => unknown;
  ask?: (question: string) => Promise<string>;
  /** Whether there is a terminal to ask on (stdin is a TTY). */
  interactive?: () => boolean;
  /** True once the person pressed Ctrl-C. */
  interrupted?: () => boolean;
  /**
   * Set by deploy:all (D1051): the hash (recordHash) of the record the person confirmed there. A record that isn't that
   * one (deploy:prepare ran again meanwhile) is refused before anything is read; and the last line names no next command.
   */
  confirmedRecord?: string;
}

/** A record's hash as deploy:all binds its confirmation to it (D1051): SHA-256 of its JSON as read. */
export const recordHash = (v: unknown): string => createHash('sha256').update(JSON.stringify(v) ?? 'undefined').digest('hex');

// ---- commands ----

const pnpm = (...args: string[]): string[] => ['corepack', 'pnpm', ...args];
/** wrangler's own question and metrics off (CI), as deploy:env runs its reads. */
const WRANGLER_ENV = { WRANGLER_SEND_METRICS: 'false', CI: '1' };
/** A wrangler command; `account`: CLOUDFLARE_ACCOUNT_ID for the API's account when the manifest names it (accountFor). */
const wrangler = (dir: string, account: Readonly<Record<string, string>>, ...args: string[]): Cmd => ({ argv: pnpm('--dir', dir, 'exec', 'wrangler', ...args), env: { ...WRANGLER_ENV, ...account } });
/**
 * The account environment of a command on a database or Worker (`key`: a DbEntry's or WorkerTarget's): the manifest's
 * `cloudflare.accountId` for everything on the API's account, so a login that sees several accounts still reaches it
 * (2026-12-09); `watchdog.cloudflare.accountId` for the watchdog's (D86; `d1 migrations list --remote` asks the login
 * before it reads the config's account_id, PR 273's review); nothing when the manifest names no account (as before).
 * preflight has already refused a shell naming another account.
 */
export const accountFor = (m: Pick<Manifest, 'name' | 'cloudflare' | 'watchdog'>, key: string): Record<string, string> => (key === 'watchdog' ? watchdogAccountEnv(m, {}) : mainAccountEnv(m, {}));
const script = (...args: string[]): Cmd => ({ argv: pnpm('--filter', '@hana-id/scripts', 'run', ...args), env: {} });

export const APP_NAMES_SQL = 'SELECT id, name FROM apps';
export const appNamesCmd = (m: Manifest): Cmd => wrangler('apps/api', accountFor(m, 'api'), 'd1', 'execute', m.cloudflare.d1Name, '--remote', '--json', '--command', APP_NAMES_SQL);
export const d1ListCmd = (e: DbEntry, account: Readonly<Record<string, string>> = {}): Cmd => wrangler(e.dir!, account, 'd1', 'migrations', 'list', e.db!, '--remote');
export const d1ApplyCmd = (e: DbEntry, account: Readonly<Record<string, string>> = {}): Cmd => wrangler(e.dir!, account, 'd1', 'migrations', 'apply', e.db!, '--remote');
export const ledgerListCmd = (env: string): Cmd => script('usage-migrate', env);
export const ledgerApplyCmd = (env: string): Cmd => script('usage-migrate', env, '--yes');
/** The text form, as a person runs it (its line "⚠️ The current bookmark is '…'" is what the real runs showed). */
export const bookmarkCmd = (e: { dir: string | null; db: string | null }, account: Readonly<Record<string, string>> = {}): Cmd => wrangler(e.dir!, account, 'd1', 'time-travel', 'info', e.db!);
export const snapshotCmd = (env: string): Cmd => script('ledger-check', env, 'snapshot', '--remote');
export const compareCmd = (env: string, snapshot: string): Cmd => script('ledger-check', env, 'compare', '--remote', '--before', snapshot);
/** The restore of a D1 to a bookmark, as the person types it ("Restoring a D1 database (Time Travel)"). */
export const restoreLine = (p: { dir: string; db: string; bookmark: string }): string => `corepack pnpm --dir ${p.dir} exec wrangler d1 time-travel restore ${p.db} --bookmark=${p.bookmark}`;

/** Every database deploy:env's pre-flight reads, in the order deploy:migrate applies them: the ledger first, then each D1. */
export function databasesOf(m: Manifest): DbEntry[] {
  const out: DbEntry[] = [];
  if (m.usage) out.push({ key: 'ledger', title: 'usage ledger (Neon)', db: null, dir: null, pending: [] });
  for (const t of d1Targets(m, [...GROUPS])) out.push({ key: t.group, title: t.name, db: t.db, dir: t.dir.slice(repoRoot.length + 1), pending: [] });
  return out;
}

/** A database as the output names it: "api D1 (hana-id-sandbox-dev)", "usage ledger (Neon)". */
export const dbLabel = (e: Pick<DbEntry, 'title' | 'db'>): string => (e.db ? `${e.title} (${e.db})` : e.title);
const listCmd = (m: Manifest, e: DbEntry): Cmd => (e.db ? d1ListCmd(e, accountFor(m, e.key)) : ledgerListCmd(m.name));

/** A database's waiting migrations from its list command's output, or why it can't be read. */
export function readPending(env: string, e: DbEntry, r: RunResult): { pending: string[] } | { why: string } {
  const v = e.db ? judgeD1List(e.db)(r) : judgeLedgerList(env)(r);
  if (v.ok) return { pending: [] };
  if (v.pending) return { pending: v.pending };
  return { why: v.why };
}

/** The bookmark `wrangler d1 time-travel info <db>` printed (its text, or the JSON of `--json`), or null. */
export function bookmarkOf(output: string): string | null {
  const m = /"bookmark"\s*:\s*"([^"]+)"/u.exec(output) ?? /current bookmark is '([^']+)'/u.exec(output);
  const b = m?.[1];
  return b && /^[0-9A-Za-z-]{8,128}$/u.test(b) ? b : null;
}

/** The file `ledger-check <env> snapshot` says it wrote, or null. */
export function snapshotPathOf(output: string): string | null {
  return /snapshot written to (.+\.json)\s*$/mu.exec(output)?.[1] ?? null;
}

/** `ledger-check compare`'s verdict line, or null. */
export const verdictOf = (output: string): string | null => /^\s*(Verdict: [^\n]*)$/mu.exec(output)?.[1]?.trim().slice(0, 300) ?? null;
/** Only `identical` lets deploy:migrate finish (exit 0 and the verdict line). */
export const isIdentical = (r: RunResult): boolean => r.code === 0 && /^Verdict: identical\b/u.test(verdictOf(r.output) ?? '');
/** `kept` (exit 0): every row of before is there; the rest are rows the running env wrote or moved on since. */
export const isKept = (r: RunResult): boolean => r.code === 0 && /^Verdict: kept\b/u.test(verdictOf(r.output) ?? '');

/** A snapshot file ledger-check wrote in `.secrets/<env>/` (the record's, or deploy:migrate's own). */
export const isLedgerFile = (p: string, secretsEnvDir: string): boolean => p.startsWith(`${secretsEnvDir}/ledger-`) && p.endsWith('.json') && !p.includes('..');

/** A name with each blank other than the ordinary space shown as [U+XXXX] (as D974's hand check did). */
export const shownName = (name: string): string => name.replace(/(?! )\p{Zs}|[\u{2800}\u{115f}\u{1160}\u{3164}\u{ffa0}]/gu, (c) => `[U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`);

/** The apps whose stored name the naming rule hides (a test-app word, or an unusual space), each as a line. */
export function appsToLookAt(rows: readonly { id?: unknown; name?: unknown }[]): string[] {
  const out: string[] = [];
  for (const r of rows) {
    if (typeof r.name !== 'string') continue;
    const word = testAppWordIn(r.name);
    if (word === null && !hasUnusualSpace(r.name)) continue;
    out.push(`${String(r.id)} ${JSON.stringify(shownName(r.name))}: ${word === null ? 'has a special space' : `has ${JSON.stringify(word)}`}`);
  }
  return out;
}

// ---- secrets, by name only (D989 follow-up) ----

/** `wrangler secret list --name <worker> --format json` from the Worker's folder (its generated config's account): names only. */
export const secretListCmd = (t: WorkerTarget, account: Readonly<Record<string, string>> = {}): Cmd => wrangler(t.dir, account, 'secret', 'list', '--name', t.workerName, '--format', 'json');

export interface SecretFindings {
  /** Required by this build, not on the deployed Worker: "<worker> <NAME>". */
  missing: { worker: string; name: string }[];
  /** Optional and not set: "<worker> <NAME> (needed for: …)". */
  optional: string[];
  /**
   * Optional alert-channel secrets not set, as what that means: "the Slack alert channel is off (watchdog
   * SLACK_WEBHOOK_URL; not needed to deploy)". Never a blocker: the Worker runs without them.
   */
  off: string[];
  /** Workers whose names could not be read, with why. */
  unread: string[];
}

/** This build's secret names (`workerSecretNames`) against each deployed Worker's (`wrangler secret list`). */
export function compareSecrets(table: readonly SecretName[], deployed: ReadonlyMap<string, readonly string[] | { why: string }>): SecretFindings {
  const out: SecretFindings = { missing: [], optional: [], off: [], unread: [] };
  for (const [worker, names] of deployed) if (!Array.isArray(names)) out.unread.push(`${worker}: ${(names as { why: string }).why}`);
  for (const s of table) {
    if (s.neverOnWorker) continue;
    const names = deployed.get(s.worker);
    if (!Array.isArray(names)) continue;
    if (names.includes(s.name) || (s.alsoAs !== undefined && names.includes(s.alsoAs))) continue;
    if (s.required) out.missing.push({ worker: s.worker, name: s.name });
    else if (s.whenUnset !== undefined) out.off.push(`${s.whenUnset} (${s.worker} ${s.name}; not needed to deploy)`);
    else out.optional.push(`${s.worker} ${s.name} (needed for: ${s.neededFor ?? 'an optional feature'})`);
  }
  return out;
}

/** Each deployed Worker's secret names (`wrangler secret list`) against this build's table; reads only, no value. */
export async function readSecretFindings(m: Manifest, step: (title: string, c: Cmd) => Promise<RunResult>): Promise<SecretFindings> {
  const table = workerSecretNames(m);
  const deployed = new Map<string, string[] | { why: string }>();
  for (const t of workerTargets(m).filter((x) => table.some((s) => s.worker === x.id))) {
    const r = await step(`secret names: ${t.id} Worker (${t.workerName})`, secretListCmd(t, accountFor(m, t.id)));
    const names = r.code === 0 ? secretNamesOf(r.output) : null;
    deployed.set(t.id, names ?? { why: `its secret names could not be read (exit ${r.code})${t.id === 'watchdog' ? '; on its own Cloudflare account?' : ''}` });
  }
  return compareSecrets(table, deployed);
}

/** A path as shown: relative to the repository root when inside it. */
const rel = (p: string): string => (p.startsWith(`${repoRoot}/`) ? p.slice(repoRoot.length + 1) : p);

// ---- shared checks ----

function envArg(argv: readonly string[], spec: { booleans: string[] }): { env: string; args: ReturnType<typeof parseCli> } {
  const args = parseCli(argv, spec);
  return { env: envName(args.positionals), args };
}

/** The one env named, checked as deploy:prepare and deploy:migrate check it (deploy:all too). */
export function envName(positionals: readonly string[]): string {
  if (positionals.length !== 1) throw new CliError('Name one env');
  const env = positionals[0]!;
  if (!/^[a-z0-9-]+$/u.test(env)) throw new CliError(`Invalid env name: ${env}`);
  if (env.startsWith('local')) throw new CliError('local* envs run on wrangler dev: nothing to prepare or migrate');
  return env;
}

/** deploy:env's own checks (testnet, a clean tree, a deployable commit, the verify record), from local files and git. */
export function checks(command: string, env: string, deps: CommonDeps) {
  return preflight({
    env,
    manifestText: (deps.readManifestText ?? defaultManifestText)(env),
    processEnv: deps.env ?? process.env,
    git: deps.git ?? gitIn(repoRoot),
    readStamp: deps.readStamp ?? defaultReadStamp,
    now: (deps.now ?? Date.now)(),
    skipVerifyReason: undefined,
    stampsSelected: true,
    command,
    dotEnv: dotEnvScanOf(deps),
  });
}

/** Names the noted variables set in the shell or a `.env` file wrangler loads (names only, never values), as deploy:env. */
function shellNote(deps: CommonDeps, env: string, log: (l: string) => void): void {
  const line = shellLine(notedNames(deps.env ?? process.env, dotEnvScanOf(deps)), env);
  if (line) log(line);
}

// ---- deploy:prepare ----

/** Runs deploy:prepare; returns the exit code (0: every read worked and the record is written). */
export async function deployPrepare(argv: readonly string[], deps: PrepareDeps = {}): Promise<number> {
  const { env } = envArg(argv, { booleans: [] });
  const log = deps.log ?? ((l: string) => console.log(l));
  const ev = runEvents(deps.onEvent);
  let o: PrepareOutcome;
  try {
    o = await runPrepare(env, deps, 'deploy:prepare', ev);
  } catch (e) {
    ev.end({ verdict: 'error', exit: 1, why: (e as Error).message });
    throw e;
  }
  for (const l of [...o.summary, ...o.next]) log(l);
  return o.code;
}


/** What prepare found, for deploy:prepare to print and for deploy:all (D1051) to build its one summary on. */
export interface PrepareOutcome {
  /** 0: every read worked and the record is written. */
  code: number;
  /** The summary (or the failures) as deploy:prepare prints it, the next command left out. */
  summary: string[];
  /** deploy:prepare's next command(s). */
  next: string[];
  record: PrepareRecord | null;
  /** The secrets by name (null when the checks refused before any read). */
  secrets: SecretFindings | null;
  pre: Preflight;
}

/**
 * deploy:prepare's work: the checks, the reads (each logged as it runs), the record. The summary comes back unprinted.
 * `command`: which command runs it (deploy:all names itself in the refusals' "run this again"). `ev`: deploy:prepare's
 * own run record (D1093); deploy:all gives none (its record has the prepare leg).
 */
export async function runPrepare(env: string, deps: PrepareDeps = {}, command = 'deploy:prepare', ev?: RunEvents): Promise<PrepareOutcome> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const now = deps.now ?? Date.now;
  const run = deps.run ?? spawnCapture;
  const pre = checks(command, env, deps);
  if (pre.manifest) ev?.start({ type: 'run-started', command: 'deploy:prepare', env, head: pre.head, flags: [] });
  const evStep = (id: string, kind: RunStepKind, title: string) => ev?.step(id, kind, title) ?? (() => undefined);
  const failed = (summary: string[], secrets: SecretFindings | null = null): PrepareOutcome => {
    ev?.end({ verdict: pre.refusals.length || !pre.manifest || !pre.head ? 'refused' : 'fail', exit: 1, why: (pre.refusals.length ? pre.refusals : failures).join(' · ') || 'see the terminal' });
    return { code: 1, summary, next: [], record: null, secrets, pre };
  };

  const failures: string[] = [];
  log(`${command === 'deploy:prepare' ? 'deploy:prepare' : `${command}: prepare`} ${env}: reads only, changes nothing on ${env}`);
  shellNote(deps, env, log);
  if (pre.refusals.length || !pre.manifest || !pre.head) {
    return failed(['', ...pre.refusals.map((r) => `REFUSED: ${r}`), '\nNothing was read and no record was written. Fix the above, then run this again:', `  corepack pnpm ${command} ${env}`]);
  }
  const m = pre.manifest;
  const step = async (title: string, c: Cmd, show = false): Promise<RunResult> => {
    log(`── ${title}\n$ ${showCmd(c)}`);
    return run(c, { show });
  };

  // a. The app names the naming rule shows as "Unnamed app" (D974's deploy check, PR 232).
  let looks: string[] | null = null;
  {
    const done = evStep('app-names', 'read', 'app names to look at');
    const r = await step('app names to look at', appNamesCmd(m));
    try {
      if (r.code !== 0) throw new Error(`exit ${r.code}`);
      looks = appsToLookAt(parseD1Json<{ id?: unknown; name?: unknown }>(r.output));
      done('pass', looks.length ? `${looks.length} to look at` : undefined);
    } catch (e) {
      failures.push(`the app names could not be read (${(e as Error).message}): logged in to ${env}'s Cloudflare account?`);
      done('fail', failures.at(-1));
    }
  }

  // b, f. Every database's waiting migrations.
  const dbs = databasesOf(m);
  const unread = new Set<string>();
  for (const e of dbs) {
    const done = evStep(`waiting-${e.key}`, 'read', `waiting migrations: ${dbLabel(e)}`);
    const r = await step(`waiting migrations: ${dbLabel(e)}`, listCmd(m, e));
    const p = readPending(env, e, r);
    if ('why' in p) {
      unread.add(e.key);
      failures.push(p.why);
      done('fail', p.why);
    } else {
      e.pending = p.pending;
      done('pass', p.pending.length ? `${p.pending.length} waiting` : 'none waiting');
    }
  }

  // c. Secrets, by name only: this build's table against each deployed Worker's names (never a value or a file).
  const secretsDone = evStep('secrets', 'read', 'secrets, by name');
  const secrets = await readSecretFindings(m, step);
  secretsDone('pass', [secrets.missing.length ? `${secrets.missing.length} missing` : '', secrets.unread.length ? `${secrets.unread.length} not checked` : ''].filter(Boolean).join(', ') || undefined);

  // d. A restore point of each D1 that will change.
  const restorePoints: RestorePoint[] = [];
  for (const e of dbs.filter((x) => x.db && x.pending.length)) {
    const done = evStep(`restore-${e.key}`, 'read', `restore point: ${dbLabel(e)}`);
    const r = await step(`restore point: ${dbLabel(e)}`, bookmarkCmd(e, accountFor(m, e.key)));
    const bookmark = r.code === 0 ? bookmarkOf(r.output) : null;
    if (bookmark) {
      restorePoints.push({ key: e.key, db: e.db!, dir: e.dir!, bookmark, at: new Date(now()).toISOString() });
      done('pass');
    } else {
      failures.push(`no Time Travel bookmark of ${e.db} could be read (exit ${r.code})`);
      done('fail', failures.at(-1));
    }
  }

  // e. The ledger snapshot, when the API's D1 will change (the comparison after it reads the API's ledger tables).
  let snapshot: string | null = null;
  const api = dbs.find((e) => e.key === 'api');
  if (api?.pending.length) {
    const done = evStep('ledger-snapshot', 'read', 'ledger snapshot (API D1)');
    const r = await step('ledger snapshot (API D1)', snapshotCmd(env), true);
    snapshot = r.code === 0 ? snapshotPathOf(r.output) : null;
    if (!snapshot) failures.push(`the ledger snapshot failed (exit ${r.code}; its output is above)`);
    done(snapshot ? 'pass' : 'fail', snapshot ? undefined : failures.at(-1));
  }

  // The summary.
  const waiting = dbs.filter((e) => e.pending.length);
  const count = waiting.reduce((n, e) => n + e.pending.length, 0);
  const width = Math.max(...dbs.map((e) => dbLabel(e).length));
  const out: string[] = [];
  const say = (l = '') => out.push(l);
  say();
  say(`════ ${env}: ready to deploy? (deploy:prepare; nothing was changed) ════`);
  say(`  Commit:          ${pre.head}${pre.why ? ` (${pre.why})` : ''}`);
  if (pre.stamp) for (const l of verifyLines(pre.stamp)) say(l.replace(/^ {2}verify: {3}/u, '  Full check:      '));
  say(`  App names:       ${looks === null ? 'could not be read' : looks.length === 0 ? 'none needs a look' : `${looks.length} show as "Unnamed app" (a test-app word or a special space); tell their owners:`}`);
  for (const l of looks ?? []) say(`                     ${l}`);
  say('  Database changes waiting (deploy:migrate applies them in this order):');
  for (const e of dbs) say(`    ${dbLabel(e).padEnd(width)}  ${unread.has(e.key) ? 'COULD NOT BE READ' : e.pending.length ? e.pending.join(', ') : 'none'}`);
  if (restorePoints.length) {
    say('  Restore points (each undoes everything after it; deploy:migrate takes fresh ones just before it changes anything):');
    for (const p of restorePoints) say(`    ${p.db}: bookmark ${p.bookmark}, at ${p.at}`);
  } else say(`  Restore points:  ${waiting.some((e) => e.db) ? 'NOT READ' : 'none needed: no D1 changes'}`);
  if (waiting.some((e) => e.key === 'ledger')) say('    usage ledger: Neon keeps its own history (point-in-time restore; docs/operations.md "Usage ledger")');
  say(`  Ledger snapshot: ${snapshot ? rel(snapshot) : api?.pending.length ? 'FAILED' : 'not needed: the API D1 has no change waiting'}`);
  say('  Secrets (names only, from wrangler secret list; no value or secret file is read):');
  for (const x of secrets.missing) say(`    MISSING on the deployed ${x.worker} Worker: ${x.name}`);
  for (const x of secrets.optional) say(`    optional, not set: ${x}`);
  for (const x of secrets.off) say(`    not set: ${x}`);
  for (const x of secrets.unread) say(`    not checked: ${x}`);
  if (!secrets.missing.length && !secrets.unread.length) say('    every secret this build needs is set on the deployed Workers');
  const secretWarning = () => {
    if (secrets.missing.length) say(`\n!!! WARNING: this build needs secrets the deployed Workers don't have: ${secrets.missing.map((x) => `${x.worker} ${x.name}`).join(', ')}. Add each before deploy:env (its section in docs/operations.md says how it is made): corepack pnpm --filter @hana-id/scripts run env-secrets ${env} --worker <worker> --secret <NAME> --yes`);
  };
  for (const n of pre.notes) say(`  Note:            ${n}`);
  const warnings = () => {
    for (const w of pre.warnings) say(`\n!!! WARNING: ${w}`);
  };

  if (failures.length) {
    warnings();
    secretWarning();
    say();
    for (const f of failures) say(`FAILED: ${f}`);
    say(`\nNo record was written${command === 'deploy:prepare' ? ', so deploy:migrate will refuse' : ''}. Nothing was changed. Fix the above, then run this again:`);
    say(`  corepack pnpm ${command} ${env}`);
    return failed(out, secrets);
  }

  const file = join((deps.secretsEnvDir ?? secretsDir)(env), RECORD_FILE);
  const record: PrepareRecord = { format: RECORD_FORMAT, env, commit: pre.head, preparedAt: new Date(now()).toISOString(), databases: dbs, restorePoints, snapshot };
  (deps.writeRecord ?? writeSecretJson)(file, record);
  say(`  Record:          ${rel(file)} (for deploy:migrate: this commit only, for ${PREPARE_MAX_AGE_MS / 60_000} minutes)`);
  warnings();
  secretWarning();
  const next: string[] = [''];
  const secretStep = secrets.missing.length ? 'add the secrets named MISSING above (env-secrets)' : secrets.unread.length ? 'add any secret this release needs (some Workers were not checked)' : '';
  if (waiting.length) {
    next.push(`Next: apply the ${count} database change${count === 1 ? '' : 's'} above (it shows them again and asks you to type ${env}):`);
    next.push(`  corepack pnpm deploy:migrate ${env}`);
    next.push(`Then ${secretStep ? `${secretStep}, then ` : ''}deploy: corepack pnpm deploy:env ${env}`);
  } else {
    next.push(`Next: no database change is waiting. ${secretStep ? `${secretStep[0]!.toUpperCase()}${secretStep.slice(1)}, then deploy:` : 'Deploy:'}`);
    next.push(`  corepack pnpm deploy:env ${env}`);
  }
  ev?.end({ verdict: 'pass', exit: 0, ...(secrets.missing.length ? { why: `${secrets.missing.length} secret${secrets.missing.length === 1 ? '' : 's'} MISSING on the deployed Workers` } : {}) });
  return { code: 0, summary: out, next, record, secrets, pre };
}

// ---- deploy:migrate ----

/** A migration file's name, as the record may hold it (D1's and the ledger's are both NNNN_words.sql). */
const MIGRATION_FILE_RE = /^\d{4}_[A-Za-z0-9_-]+\.sql$/u;

/**
 * Why a record can't be used for this run, or null (then it is a PrepareRecord). `expected`: the databases the manifest
 * has now (databasesOf), which the record must name exactly, in order: the commands are built from the manifest, and
 * only the waiting files are taken from the record. `secretsEnvDir`: where its snapshot must be.
 */
export function recordProblem(v: unknown, o: { env: string; head: string; now: number; expected?: readonly DbEntry[]; secretsEnvDir?: string }): string | null {
  if (v === undefined || v === null) return 'no record from deploy:prepare for this env';
  const r = v as Partial<PrepareRecord>;
  if (r.format !== RECORD_FORMAT || typeof r.commit !== 'string' || typeof r.preparedAt !== 'string' || !Array.isArray(r.databases) || !Array.isArray(r.restorePoints)) return 'the record is not one this version of deploy:prepare writes';
  if (r.env !== o.env) return `the record is for ${String(r.env)}, not ${o.env}`;
  if (!r.databases.every((d) => d && typeof d.key === 'string' && typeof d.title === 'string' && Array.isArray(d.pending) && d.pending.every((p) => typeof p === 'string' && MIGRATION_FILE_RE.test(p)))) return 'the record is not one this version of deploy:prepare writes';
  if (o.expected && !sameList(r.databases.map((d) => `${d.key}:${d.db ?? ''}`), o.expected.map((d) => `${d.key}:${d.db ?? ''}`))) return `the record names other databases than envs/${o.env}.json does now`;
  if (r.commit !== o.head) return `the record was made at commit ${r.commit.slice(0, 12)}, and this checkout is at ${o.head.slice(0, 12)}`;
  const at = Date.parse(r.preparedAt);
  if (!Number.isFinite(at)) return 'the record has no readable time';
  if (at > o.now + CLOCK_SKEW_MS) return `the record is dated ${r.preparedAt}, in the future`;
  const age = o.now - at;
  if (age > PREPARE_MAX_AGE_MS) return `the record is ${Math.floor(age / 60_000)} minutes old (made ${r.preparedAt}); it counts for ${PREPARE_MAX_AGE_MS / 60_000}`;
  const api = r.databases.find((d) => d.key === 'api');
  if (api?.pending.length && typeof r.snapshot !== 'string') return 'the record has no ledger snapshot, and the API D1 has changes waiting';
  if (typeof r.snapshot === 'string' && o.secretsEnvDir !== undefined && !isLedgerFile(r.snapshot, o.secretsEnvDir)) return `the record's ledger snapshot is not a ledger-check file in .secrets/${o.env}/`;
  return null;
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const sameSet = (a: readonly string[], b: readonly string[]): boolean => sameList([...a].sort(), [...b].sort());

/** Runs deploy:migrate; returns the exit code (0: every listed migration applied and the ledger reads identical). */
export async function deployMigrate(argv: readonly string[], deps: MigrateDeps = {}): Promise<number> {
  const ev = runEvents(deps.onEvent);
  const progress: ApplyProgress = { applied: [], applying: null, started: false };
  try {
    return await runMigrate(argv, deps, ev, progress);
  } catch (e) {
    // A throw during a database's apply: that database may be partly changed (the record says so, D1093).
    const why = (e as Error).message;
    progress.applying?.close('fail', why);
    ev.end({ verdict: 'error', exit: 1, why, ...(progress.applying ? { failedAt: progress.applying.id, deployed: [...progress.applied], partly: progress.started ? progress.applying.id : null } : {}) });
    throw e;
  }
}

/** Where deploy:migrate's changes stand, for its run record's end when it throws (D1093). */
interface ApplyProgress {
  /** The apply steps that passed. */
  applied: string[];
  /** The apply step running, and its closer. */
  applying: { id: string; close: (verdict: 'pass' | 'fail', why?: string) => void } | null;
  /** Whether the running step's apply command started (from then on its database may be partly changed). */
  started: boolean;
}

async function runMigrate(argv: readonly string[], deps: MigrateDeps, ev: RunEvents, progress: ApplyProgress): Promise<number> {
  const { env, args } = envArg(argv, { booleans: ['dry-run', 'yes'] });
  const dryRun = args.flag('dry-run');
  const yes = args.flag('yes');
  const log = deps.log ?? ((l: string) => console.log(l));
  const now = deps.now ?? Date.now;
  const run = deps.run ?? spawnCapture;
  const pre = checks('deploy:migrate', env, deps);
  const nothing = 'Nothing was changed.';
  // The run record (D1093): a dry run writes none, as deploy:env's.
  if (!dryRun && pre.manifest) ev.start({ type: 'run-started', command: 'deploy:migrate', env, head: pre.head, flags: yes ? ['--yes'] : [] });

  log(`deploy:migrate ${env}${dryRun ? ' (dry run: nothing is read or changed)' : ''}`);
  shellNote(deps, env, log);
  /** `why`: the record's reason, when the lines name something the record must not hold (a path). */
  const refuse = (lines: string[], after = nothing, why = lines.join(' · ')): number => {
    ev.end({ verdict: 'refused', exit: 1, why });
    log('');
    for (const l of lines) log(`REFUSED: ${l}`);
    log(`\n${after}`);
    return 1;
  };
  if (pre.refusals.length || !pre.manifest || !pre.head) return refuse(pre.refusals);
  // Checked before anything is read: without a terminal the question can't be asked, so a run would stop there anyway.
  if (!dryRun && !yes && !(deps.interactive ?? (() => process.stdin.isTTY === true))()) {
    return refuse([`there is no terminal to ask on, and this asks you to type ${env} before it changes anything: run it in your own terminal, or pass --yes`]);
  }
  const dir = (deps.secretsEnvDir ?? secretsDir)(env);
  const file = join(dir, RECORD_FILE);
  const raw = (deps.readRecord ?? readSecretJson)(file);
  const expected = databasesOf(pre.manifest);
  const problem = recordProblem(raw, { env, head: pre.head, now: now(), expected, secretsEnvDir: dir });
  if (problem) return refuse([`${problem} (${rel(file)})`], `${nothing} Run deploy:prepare first (it reads only), then this again:\n  corepack pnpm deploy:prepare ${env}\n  corepack pnpm deploy:migrate ${env}`);
  // deploy:all (D1051): only the record its confirmation was bound to.
  if (deps.confirmedRecord !== undefined && recordHash(raw) !== deps.confirmedRecord) return refuse([`the record (${rel(file)}) is not the one confirmed in deploy:all: deploy:prepare ran again meanwhile?`], `${nothing} Run deploy:all again for a new summary and code.`);
  const recorded = raw as PrepareRecord;
  // The commands come from the manifest; the record gives only what is waiting.
  const record: PrepareRecord = { ...recorded, databases: expected.map((e, i) => ({ ...e, pending: [...recorded.databases[i]!.pending] })) };
  const todo = record.databases.filter((d) => d.pending.length);
  const m = pre.manifest;
  const applyCmd = (d: DbEntry): Cmd => (d.db ? d1ApplyCmd(d, accountFor(m, d.key)) : ledgerApplyCmd(env));

  log(`  commit:   ${pre.head}${pre.why ? ` (${pre.why})` : ''}`);
  log(`  prepared: ${record.preparedAt} (${rel(file)})`);
  for (const n of pre.notes) log(`  note:     ${n}`);
  for (const w of pre.warnings) log(`\n!!! WARNING: ${w}`);
  if (!todo.length) {
    ev.end({ verdict: 'pass', exit: 0, why: 'nothing to apply', deployed: [] });
    log(`\nNothing to apply: deploy:prepare found every database up to date. ${nothing}`);
    log(`Next: corepack pnpm deploy:env ${env}`);
    return 0;
  }
  const api = todo.find((d) => d.key === 'api');
  const plan = (): void => {
    log('\nIt applies, in this order, and stops at the first failure:');
    todo.forEach((d, i) => log(`  ${i + 1}. ${dbLabel(d)}: ${d.pending.join(', ')}\n       $ ${showCmd(applyCmd(d))}`));
    if (api) log(`  then the ledger check, which must read "identical", against a ledger snapshot taken just before the first change:\n       $ ${showCmd(snapshotCmd(env))}\n       $ ${showCmd(compareCmd(env, '<that snapshot>'))}`);
    const d1s = todo.filter((d) => d.db);
    if (d1s.length) log(`  Just before the first change it notes a restore point (Time Travel bookmark) of ${d1s.map((d) => d.db).join(', ')}.`);
    log('  Before each database it checks again that this checkout is unchanged and that exactly the listed files are waiting.');
  };
  if (dryRun) {
    plan();
    log(`\nDry run: nothing was read or changed. A real run first checks that exactly these are still waiting, then asks you to type ${env}.`);
    return 0;
  }

  // The waiting list must be exactly the record's (reads only).
  const changedLists: string[] = [];
  for (const d of record.databases) {
    const done = ev.step(`waiting-${d.key}`, 'read', `still waiting? ${dbLabel(d)}`);
    log(`── still waiting? ${dbLabel(d)}`);
    const p = readPending(env, d, await run(listCmd(m, d), { show: false }));
    if ('why' in p) {
      done('fail', p.why);
      return refuse([p.why]);
    }
    const same = sameList(p.pending, d.pending);
    if (!same) changedLists.push(`${dbLabel(d)}: deploy:prepare listed ${d.pending.join(', ') || 'none'}, now ${p.pending.join(', ') || 'none'}`);
    done(same ? 'pass' : 'fail', same ? undefined : changedLists.at(-1));
  }
  if (changedLists.length) return refuse([`the waiting migrations changed since deploy:prepare:\n    ${changedLists.join('\n    ')}`], `${nothing} Run deploy:prepare again, then this:\n  corepack pnpm deploy:prepare ${env}`);
  plan();

  if (!yes) {
    ev.emit({ type: 'waiting', for: 'env-name' });
    const answer = (await (deps.ask ?? askOnTerminal)(`\nThis changes ${todo.length} database${todo.length === 1 ? '' : 's'} of ${env}. Type the env name (${env}) to go on: `)).trim();
    if (answer !== env) {
      ev.end({ verdict: 'stopped', exit: 1, why: answer === '' ? 'no answer was read' : 'the answer was not the env name' });
      log(`Stopped: ${nothing}${answer === '' ? ' No answer was read: run it in your own terminal, or pass --yes.' : ''}`);
      return 1;
    }
  }

  // The question may have waited: the record's age, the checkout and every list again (H1, M2 of PR 264's review).
  const git = deps.git ?? gitIn(repoRoot);
  const drift = (): string | null => {
    const head = git(['rev-parse', '--verify', 'HEAD']);
    if (head.status !== 0 || head.stdout.trim() !== record.commit) return `HEAD is now ${head.status === 0 ? head.stdout.trim().slice(0, 12) : 'unreadable'}, not the prepared ${record.commit.slice(0, 12)}`;
    const st = git(['status', '--porcelain=v1', '--untracked-files=all']);
    if (st.status !== 0 || st.stdout.trim() !== '') return 'the checkout has uncommitted or untracked changes now (a new migration file, say)';
    return null;
  };
  const ageNow = now() - Date.parse(record.preparedAt);
  if (ageNow > PREPARE_MAX_AGE_MS) return refuse([`the record is now ${Math.floor(ageNow / 60_000)} minutes old (made ${record.preparedAt}; the question waited); it counts for ${PREPARE_MAX_AGE_MS / 60_000}`], `${nothing} Run deploy:prepare again, then this:\n  corepack pnpm deploy:prepare ${env}`);
  const moved = drift();
  if (moved) return refuse([`${moved}: nothing is applied from a checkout other than the one prepared`]);

  // A fresh ledger snapshot first (prepare's is for the summary): the less the env writes between it and the comparison,
  // the likelier "identical" (M3 of PR 264's review). It comes before the bookmarks, as in the "Ledger rebuild" runbook
  // (step 4), so a restore to a bookmark brings back everything the snapshot saw.
  let snapshot: string | null = null;
  if (api) {
    const c = snapshotCmd(env);
    const done = ev.step('ledger-snapshot', 'read', 'ledger snapshot (API D1), just before the change');
    log(`── ledger snapshot (API D1), just before the change\n$ ${showCmd(c)}`);
    const r = await run(c, { show: true });
    snapshot = r.code === 0 ? snapshotPathOf(r.output) : null;
    done(snapshot && isLedgerFile(snapshot, dir) ? 'pass' : 'fail', snapshot && isLedgerFile(snapshot, dir) ? undefined : `the ledger snapshot failed (exit ${r.code})`);
    if (!snapshot || !isLedgerFile(snapshot, dir)) {
      // The record says why without the path the snapshot named (the terminal shows it).
      return refuse([`the ledger snapshot failed (exit ${r.code}${snapshot ? `; it wrote ${snapshot}, not a ledger-check file in .secrets/${env}/` : ''}): nothing is changed without one`], nothing, `the ledger snapshot failed (exit ${r.code}${snapshot ? '; not a ledger-check file' : ''}): nothing is changed without one`);
    }
  }
  // Then fresh restore points, just before the first change: a restore to one loses only what was written since.
  const points: RestorePoint[] = [];
  for (const d of todo.filter((x) => x.db)) {
    const done = ev.step(`restore-${d.key}`, 'read', `restore point: ${dbLabel(d)}`);
    log(`── restore point: ${dbLabel(d)}`);
    const r = await run(bookmarkCmd(d, accountFor(m, d.key)), { show: false });
    const bookmark = r.code === 0 ? bookmarkOf(r.output) : null;
    done(bookmark ? 'pass' : 'fail', bookmark ? undefined : `no Time Travel bookmark of ${d.db} could be read (exit ${r.code})`);
    if (!bookmark) return refuse([`no Time Travel bookmark of ${d.db} could be read (exit ${r.code}): nothing is changed without one`]);
    points.push({ key: d.key, db: d.db!, dir: d.dir!, bookmark, at: new Date(now()).toISOString() });
    // In the record too (deploy:all's as well): a run that dies mid-change can still name its exact restore.
    if (BOOKMARK.test(bookmark)) ev.emit({ type: 'restore-point', key: d.key, db: d.db!, bookmark });
    else log(`   (the run record keeps no restore point for ${d.db}: its bookmark is not in the expected format; the line below has it)`);
    log(`   ${d.db}: bookmark ${bookmark}`);
  }
  const ledgerBefore = new Date(now()).toISOString();
  // The ledger's restore point is a time (Neon's point-in-time restore): this event's own.
  if (todo.some((d) => d.key === 'ledger')) ev.emit({ type: 'restore-point', key: 'ledger' });

  const changed: string[] = [];
  /** The apply steps that finished, and the one running (the run record's, D1093). */
  const applied = progress.applied;
  const restoreFor = (keys: readonly string[]): string[] => {
    const lines: string[] = [];
    for (const k of keys) {
      const p = points.find((x) => x.key === k);
      if (p) lines.push(`  ${restoreLine(p)}`);
      else if (k === 'ledger') lines.push(`  usage ledger: each file is applied in its own transaction, so a file that failed left nothing behind. To undo the files applied, restore the Neon branch to ${ledgerBefore} (point-in-time restore; docs/operations.md "Usage ledger").`);
    }
    return lines;
  };
  const stop = (at: DbEntry, why: string, partly: string | null): number => {
    const notChanged = todo.slice(todo.indexOf(at) + (partly === null ? 0 : 1)).map(dbLabel);
    const lines = [
      '',
      `!!! STOPPED at ${dbLabel(at)}: ${why}`,
      `Changed by this run: ${changed.length ? changed.join('; ') : 'nothing'}.`,
      ...(partly !== null ? [`May be partly changed: ${dbLabel(at)}${partly ? ` (${partly})` : ''}.`] : []),
      `Not changed: ${notChanged.length ? notChanged.join(', ') : 'none (it was the last one)'}.`,
      'Nothing more was applied and the ledger was not compared. Do not run deploy:env.',
    ];
    const keys = [...todo.slice(0, todo.indexOf(at)).map((d) => d.key), ...(partly !== null ? [at.key] : [])];
    if (keys.length) lines.push('To undo, once you know what failed (docs/operations.md "Restoring a D1 database (Time Travel)"):', ...restoreFor(keys));
    progress.applying?.close('fail', why);
    progress.applying = null;
    const interrupted = partly === null && why.startsWith('interrupted');
    ev.end({ verdict: changed.length || partly !== null ? 'fail' : interrupted ? 'stopped' : 'refused', exit: 1, failedAt: `apply-${at.key}`, why, deployed: [...applied], partly: partly !== null ? `apply-${at.key}` : null });
    for (const l of lines) log(l);
    return 1;
  };

  for (const d of todo) {
    progress.applying = { id: `apply-${d.key}`, close: ev.step(`apply-${d.key}`, 'apply', `apply: ${dbLabel(d)}`) };
    progress.started = false;
    if (deps.interrupted?.()) return stop(d, 'interrupted (Ctrl-C) before it started', null);
    // Just before each database: the same checkout, and exactly the approved files waiting (H1).
    const movedNow = drift();
    if (movedNow) return stop(d, `before it started: ${movedNow}`, null);
    const before = readPending(env, d, await run(listCmd(m, d), { show: false }));
    if ('why' in before) return stop(d, `before it started: ${before.why}`, null);
    if (!sameList(before.pending, d.pending)) return stop(d, `before it started: waiting now ${before.pending.join(', ') || 'none'}, not the approved ${d.pending.join(', ')}`, null);
    const c = applyCmd(d);
    log(`\n── apply: ${dbLabel(d)}\n$ ${showCmd(c)}`);
    progress.started = true;
    const r = await run(c, { show: true });
    if (!d.db) {
      const applied = [...r.output.matchAll(/^applied (\S+\.sql)$/gmu)].map((x) => x[1]!);
      if (r.code !== 0 || !sameList(applied, d.pending)) {
        const extra = applied.filter((f) => !d.pending.includes(f));
        const why = r.code !== 0 ? `usage-migrate failed (exit ${r.code})` : extra.length ? `changed beyond the approved list: usage-migrate applied ${applied.join(', ')} (approved: ${d.pending.join(', ')})` : `usage-migrate applied ${applied.join(', ') || 'nothing'}, not ${d.pending.join(', ')}`;
        return stop(d, why, applied.length ? `applied: ${applied.join(', ')}` : '');
      }
    } else {
      // What wrangler said it would apply (its "Migrations to be applied" table), then the list read again: wrangler
      // exits 0 when its question is answered no, and marks a failed file ❌ without always failing.
      const listed = pendingMigrations(r.output);
      const after = readPending(env, d, await run(d1ListCmd(d, accountFor(m, d.key)), { show: false }));
      const left = 'why' in after ? null : after.pending;
      const detail = left === null ? 'what is still waiting could not be read' : left.length ? `still waiting: ${left.join(', ')}` : '';
      let why: string | null = null;
      // "No migrations to apply!" right after the check found the approved files waiting: something else applied them
      // in between. This run changed nothing there, but the database may have changed since its bookmark: say what the
      // list reads now, keep its restore line, and stop so the operator looks.
      if (r.code === 0 && listed !== null && !listed.length && !r.output.includes('❌')) {
        const waiting = left === null ? 'what is waiting now could not be read' : left.length ? `still waiting now: ${left.join(', ')}` : 'nothing is waiting now';
        return stop(d, `wrangler applied nothing ("No migrations to apply!"): the files may already have been applied by another run since the check just before. Find out what applied them before going on`, `not by this run; ${waiting}`);
      }
      if (r.code !== 0) why = `wrangler d1 migrations apply failed (exit ${r.code})`;
      else if (r.output.includes('❌')) why = 'wrangler marked a migration failed (❌)';
      else if (listed === null) why = "wrangler's apply printed no list of what it applies";
      else if (!sameSet(listed, d.pending)) why = `changed beyond the approved list: wrangler's apply listed ${listed.join(', ') || 'nothing'} (approved: ${d.pending.join(', ')})`;
      else if (left === null) why = 'the list could not be read again afterwards';
      else if (left.length) why = `still waiting afterwards: ${left.join(', ')}`;
      if (why) return stop(d, why, detail);
    }
    changed.push(`${dbLabel(d)} (${d.pending.join(', ')})`);
    progress.applying?.close('pass', `${d.pending.length} applied`);
    applied.push(`apply-${d.key}`);
    progress.applying = null;
    progress.started = false;
    log(`   done: ${dbLabel(d)}`);
  }

  if (api) {
    const c = compareCmd(env, snapshot!);
    const done = ev.step('ledger-compare', 'check', 'ledger check (must read identical)');
    log(`\n── ledger check (must read identical)\n$ ${showCmd(c)}`);
    const r = await run(c, { show: true });
    const compared = (why: string): void => {
      done('fail', why);
      ev.end({ verdict: 'fail', exit: 1, failedAt: 'ledger-compare', why, deployed: [...applied], partly: null });
    };
    if (isKept(r)) compared(`the ledger check read "kept", not "identical"`);
    else if (!isIdentical(r)) compared(`the ledger check did not read "identical" (exit ${r.code}); every migration was applied`);
    else done('pass');
    if (isKept(r)) {
      // The runbook's "go on" verdict ("Ledger rebuild"), but not the "identical" the Tech Lead asked this to require:
      // it stops, plainly, without nudging a restore that would throw real writes away (M3).
      const lines = [
        '',
        `STOPPED: the ledger check read "kept", not "identical" (${verdictOf(r.output)}).`,
        `What it means: every row, rule, index and trigger that was there before the migrations is still there, none changed or lost; the differences are rows ${env} itself wrote or moved on since the snapshot (it keeps running during the change).`,
        'What to check: the rows the comparison names above are the env\'s own recent writes (an app change, a security event, a job moving a row on), not something the migration did.',
        `If they are: the migrations are fine. Next: corepack pnpm deploy:env ${env}`,
        'If they are not, or you are unsure: stop and ask before deploying (docs/operations.md "Ledger rebuild" says what each verdict means). The restore points are above.',
        `Changed by this run: ${changed.join('; ')}.`,
      ];
      for (const l of lines) log(l);
      return 1;
    }
    if (!isIdentical(r)) {
      const lines = [
        '',
        '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!',
        `!!! STOPPED: the ledger check did not read "identical": ${verdictOf(r.output) ?? 'no verdict line'} (exit ${r.code}).`,
        `!!! Every migration above was applied. Do NOT run deploy:env.`,
        '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!',
        `Changed by this run: ${changed.join('; ')}.`,
        'Read the comparison above with the migration\'s own section in docs/operations.md ("Ledger rebuild" says what each verdict means) before you decide. To undo:',
        ...restoreFor(todo.map((d) => d.key)),
      ];
      for (const l of lines) log(l);
      return 1;
    }
  }
  ev.end({ verdict: 'pass', exit: 0, deployed: [...applied], partly: null });
  log('');
  log(`OK: ${changed.join('; ')}${api ? '; the ledger check reads identical' : ''}.`);
  if (points.length) log(`Restore points taken before the change: ${points.map((p) => `${p.db} ${p.bookmark}`).join(', ')}.`);
  if (deps.confirmedRecord === undefined) log(`Next: add any secret deploy:prepare named MISSING, then deploy: corepack pnpm deploy:env ${env}`);
  return 0;
}

// ---- the real runner ----

/**
 * Runs a command without a shell from the repository root, stdin closed (none of these asks: wrangler's reads, and its
 * apply with CI set, which the person already confirmed here), its output kept for the verdict and shown when `show`.
 */
export function spawnCapture(c: Cmd, o: { show: boolean }, opts: { cwd?: string; env?: NodeJS.ProcessEnv; out?: NodeJS.WritableStream; err?: NodeJS.WritableStream } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const base = { ...(opts.env ?? process.env) };
    for (const k of WRANGLER_ENV_REFUSED) delete base[k];
    // Kept as bytes and decoded once: a character (❌, ✅) split across two chunks would otherwise be lost.
    const chunks: Buffer[] = [];
    const child = spawn(c.argv[0]!, c.argv.slice(1), { cwd: opts.cwd ?? repoRoot, env: wranglerChildEnv(base, c.env), stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = (to: NodeJS.WritableStream) => (b: Buffer) => {
      if (o.show) to.write(b);
      chunks.push(b);
    };
    child.stdout!.on('data', keep(opts.out ?? process.stdout));
    child.stderr!.on('data', keep(opts.err ?? process.stderr));
    let started = true;
    child.on('error', (e) => {
      started = false;
      resolve({ code: 127, output: `could not start ${c.argv[0]}: ${e.message}\n` });
    });
    child.on('close', (code, signal) => {
      if (started) resolve({ code: code ?? signalStatus(signal), output: Buffer.concat(chunks).toString('utf8') });
    });
  });
}
