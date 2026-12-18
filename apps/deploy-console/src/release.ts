// The release steps in the deploy console: the COOP check, the COOP canary run from the page (docs/operations.md
// "Before each release: the COOP canary"; the Tech Lead's 2026-12-18 choice of the release steps that move into the
// console), then the SDK tag and the tarballs (./sdk-release.ts).
//
//   - It is a run of the console's one slot (./deploy.ts): the same action token, lock file, one-run rule and run
//     record as a deploy. The page sends the env only.
//   - The canary runs as a child process with a fixed argv (no shell; the env is one from the console's fixed list),
//     stdin closed, in a process group of its own, with a 5-minute limit. At the limit, or on Stop, the whole group
//     gets SIGTERM, then SIGKILL; whatever is left of the group is killed when the canary ends.
//   - It runs the canary's own script with tsx, not through `pnpm --filter … run`: pnpm's filtered run reports any
//     failure as exit 1, and the verdict needs the canary's own code (0 pass, 1 a finding, 2 inconclusive).
//   - Its output goes to the page line by line, cleaned of terminal control characters and redacted (./deploy.ts), and
//     to the run's run.log (redacted). The page escapes it.
//   - A pass (exit 0 only) on a clean checkout is noted in .secrets/<env>/coop-passed.json (0600, no secret), naming
//     the commit and its tree, the way contract:verify notes its pass in contract-verified.json. Only this code
//     writes it; the SDK tag (./sdk-release.ts) requires a pass for the commit it tags, at most 24 hours old
//     (coopPassProblem): the canary checks Google's behaviour, which changes. Any later check that ends without a
//     noted pass (a finding, inconclusive, the time limit, a pass not noted) removes the file; only Stop keeps it.
//   - The canary gets a minimal environment (never NODE_OPTIONS or the console's other variables), and its own
//     deadline (HANA_COOP_DEADLINE_MS, a little past the console's limit) so it ends even if the console is killed.
import { type ChildProcess, spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';
import { repoRoot } from '@hana-id/env';
import type { GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import { type OnEvent, type RunVerdict, runEvents } from '@hana-id/scripts/lib/run-record.ts';
import { COOP_DEADLINE_VAR } from '@hana-id/scripts/lib/coop-canary.ts';
import { readSecretJson, secretsDir, writeSecretJson } from '@hana-id/scripts/lib/secrets.ts';
import { gitIn } from '@hana-id/scripts/verify-stamp.mjs';
import { type SdkRunContext, type SdkTagResult, type TarballDeps, type TarballResult, runSdkTag, runSdkTarballs } from './sdk-release.ts';

/** The release steps' run kinds (POST /api/release/coop, /api/release/sdk-tag, /api/release/tarballs). */
export const RELEASE_KINDS = ['coop-canary', 'sdk-tag', 'sdk-tarballs'] as const;
export type ReleaseKind = (typeof RELEASE_KINDS)[number];
export const isReleaseKind = (k: unknown): k is ReleaseKind => (RELEASE_KINDS as readonly unknown[]).includes(k);
/** Each kind's command (its run record's). */
export const RELEASE_KIND_COMMAND = { 'coop-canary': 'coop-canary', 'sdk-tag': 'sdk-tag', 'sdk-tarballs': 'sdk-tarballs' } as const;
/** What each is called in a refusal ("a COOP check runs already"). */
export const RELEASE_KIND_LABEL: Readonly<Record<ReleaseKind, string>> = { 'coop-canary': 'a COOP check', 'sdk-tag': 'an SDK tag', 'sdk-tarballs': 'a tarball build' };

/** How long the canary may run (about 1.5 min normally). */
export const COOP_LIMIT_MS = 5 * 60_000;
/** How long the canary's group has after SIGTERM before SIGKILL. */
export const KILL_GRACE_MS = 5_000;

/** The folder the canary runs in, and its script. */
const SCRIPTS_DIR = join(repoRoot, 'scripts');
const CANARY_SCRIPT = 'coop-canary.ts';

/**
 * The canary's command: this Node, the scripts package's own tsx, the canary's script, the env. No shell, and nothing
 * from the page but the env, which is one of the console's.
 */
export function coopArgv(env: string, resolve: (id: string) => string = (id) => createRequire(join(SCRIPTS_DIR, 'package.json')).resolve(id)): string[] {
  const tsx = resolve('tsx/cli');
  // The repository's own tsx only (node_modules under this checkout), never one found elsewhere.
  if (!tsx.startsWith(`${repoRoot}${sep}`)) throw new Error(`tsx resolved outside this checkout (${tsx}): refused`);
  return [process.execPath, tsx, CANARY_SCRIPT, env];
}

/** How much past the console's limit the canary's own deadline is (the console's limit fires first). */
export const DEADLINE_SLACK_MS = 30_000;
/** The variables the canary gets from the console's environment, when set: what node, Playwright and its browsers need. */
export const CANARY_ENV_KEYS = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'PLAYWRIGHT_BROWSERS_PATH'] as const;

/**
 * The canary's environment: CANARY_ENV_KEYS from `base` and its own deadline. Nothing else: no NODE_OPTIONS (it could
 * load code into the canary), no token, no cloud login.
 */
export function canaryEnv(base: NodeJS.ProcessEnv, deadlineMs: number): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const k of CANARY_ENV_KEYS) if (typeof base[k] === 'string') out[k] = base[k];
  out[COOP_DEADLINE_VAR] = String(Math.round(deadlineMs));
  return out;
}

/**
 * How a COOP check ended, and the console's exit code for it: the canary's own 0, 1 and 2, then the console's (the time
 * limit, Stop, a run that didn't end with one of the canary's codes).
 */
export const COOP_EXIT = { pass: 0, finding: 1, inconclusive: 2, failed: 3, timeout: 124, stopped: 130 } as const;
export type CoopOutcome = keyof typeof COOP_EXIT;

export interface CanaryExit {
  /** The exit code, or null when it ended by a signal or never started. */
  code: number | null;
  timedOut: boolean;
  stopped: boolean;
  /** Why it didn't start. */
  error?: string;
}

export function coopOutcome(r: CanaryExit): CoopOutcome {
  if (r.stopped) return 'stopped';
  if (r.timedOut) return 'timeout';
  if (r.code === 0) return 'pass';
  if (r.code === 1) return 'finding';
  if (r.code === 2) return 'inconclusive';
  return 'failed';
}

/** The result line for each outcome (the page has the same: public/render.js COOP_RESULT). */
export const COOP_RESULT: Readonly<Record<CoopOutcome, string>> = {
  pass: 'COOP check passed.',
  finding: "COOP check found a problem. Don't release.",
  inconclusive: "COOP check couldn't finish. Run it again.",
  failed: "COOP check didn't run.",
  timeout: 'COOP check took over 5 minutes: stopped.',
  stopped: 'COOP check stopped.',
};

const VERDICT: Readonly<Record<CoopOutcome, RunVerdict>> = { pass: 'pass', finding: 'fail', inconclusive: 'fail', failed: 'error', timeout: 'fail', stopped: 'stopped' };

function killGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // gone already
  }
}

/** Terminal colours and other control characters out of a line (tabs kept). */
const CONTROL = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[@-_]|[\x00-\x08\x0b-\x1f\x7f]/gu;
export const cleanLine = (l: string): string => l.replace(CONTROL, '');

export interface SpawnCanaryOptions {
  log: (line: string) => void;
  /** Given the function that stops the canary while it runs, and null once it ended. */
  onAbort: (abort: (() => void) | null) => void;
  limitMs?: number;
  graceMs?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Runs `argv` (no shell, stdin closed, its own process group) and resolves with how it ended. Each output line goes to
 * `log`. At the limit or on abort the group gets SIGTERM, then SIGKILL after the grace; once the child exits, anything
 * left in its group is killed.
 */
export function spawnCanary(argv: readonly string[], o: SpawnCanaryOptions): Promise<CanaryExit> {
  return new Promise((resolve) => {
    let timedOut = false;
    let stopped = false;
    let settled = false;
    let hard: NodeJS.Timeout | undefined;
    let timer: NodeJS.Timeout | undefined;
    let pid: number | undefined;
    const killNow = () => killGroup(pid, 'SIGKILL');
    const finish = (r: CanaryExit) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(hard);
      process.off('exit', killNow);
      o.onAbort(null);
      resolve(r);
    };
    let child: ChildProcess;
    try {
      child = spawn(argv[0]!, argv.slice(1), { cwd: o.cwd ?? SCRIPTS_DIR, env: o.env ?? canaryEnv(process.env, (o.limitMs ?? COOP_LIMIT_MS) + DEADLINE_SLACK_MS), stdio: ['ignore', 'pipe', 'pipe'], detached: true, shell: false });
    } catch (e) {
      finish({ code: null, timedOut, stopped, error: (e as Error).message });
      return;
    }
    pid = child.pid;
    process.on('exit', killNow);
    const end = (why: 'limit' | 'stop') => {
      if (settled) return;
      if (why === 'limit') timedOut = true;
      else stopped = true;
      killGroup(pid, 'SIGTERM');
      hard ??= setTimeout(killNow, o.graceMs ?? KILL_GRACE_MS);
    };
    timer = setTimeout(() => end('limit'), o.limitMs ?? COOP_LIMIT_MS);
    o.onAbort(() => end('stop'));
    const reader = () => {
      let rest = '';
      return {
        data: (b: Buffer) => {
          const parts = (rest + b.toString('utf8')).split('\n');
          rest = parts.pop() ?? '';
          for (const p of parts) o.log(cleanLine(p.replace(/\r$/u, '')));
        },
        flush: () => {
          if (rest) o.log(cleanLine(rest));
          rest = '';
        },
      };
    };
    const out = reader();
    const err = reader();
    child.stdout?.on('data', out.data);
    child.stderr?.on('data', err.data);
    child.on('error', (e) => {
      // Not started (no such program): no close follows with a code.
      if (pid === undefined) finish({ code: null, timedOut, stopped, error: e.message });
    });
    // Its exit: whatever it left in its group goes too (so the pipes close and `close` comes).
    child.on('exit', () => killGroup(pid, 'SIGKILL'));
    child.on('close', (code) => {
      out.flush();
      err.flush();
      finish({ code, timedOut, stopped });
    });
  });
}

// ---- the noted pass ----

/** The COOP check's noted pass: the env, the commit and tree it ran from, when. `.secrets/<env>/coop-passed.json`, 0600. */
export interface CoopPass {
  format: typeof COOP_PASS_FORMAT;
  env: string;
  /** HEAD when it ran (the checkout was clean, and HEAD the same before and after). */
  commit: string;
  /** `git rev-parse HEAD^{tree}`. */
  tree: string;
  passedAt: string;
  /** The run record's id. */
  run: string | null;
}
export const COOP_PASS_FILE = 'coop-passed.json';
export const COOP_PASS_FORMAT = 'hana-id/coop-passed/v1';
export const coopPassFile = (env: string, secretsRoot?: string): string => join(secretsDir(env, secretsRoot), COOP_PASS_FILE);

/** The noted pass, or undefined when there is none or it can't be read (not private, not JSON). */
export function readCoopPass(env: string, secretsRoot?: string): unknown {
  try {
    return readSecretJson<unknown>(coopPassFile(env, secretsRoot));
  } catch {
    return undefined;
  }
}

/** Removes the noted pass (an unlink: there is a file or there isn't). Never throws; says whether one was removed. */
export function clearCoopPass(env: string, secretsRoot?: string): boolean {
  try {
    rmSync(coopPassFile(env, secretsRoot));
    return true;
  } catch {
    return false;
  }
}

const HEX = /^[0-9a-f]{40,64}$/u;
/** How long a COOP pass counts: Google's pages change, so a pass is for this commit and today only. */
export const COOP_PASS_MAX_AGE_MS = 24 * 60 * 60_000;

/** The parsed time of a well-formed pass for `env`, or null. */
function passTime(v: unknown, env: string): { pass: CoopPass; at: number } | 'malformed' | 'other-env' {
  const r = v as Partial<CoopPass>;
  if (!r || typeof r !== 'object' || r.format !== COOP_PASS_FORMAT || typeof r.commit !== 'string' || !HEX.test(r.commit) || typeof r.tree !== 'string' || !HEX.test(r.tree) || typeof r.passedAt !== 'string') return 'malformed';
  const at = Date.parse(r.passedAt);
  if (!Number.isFinite(at) || new Date(at).toISOString() !== r.passedAt) return 'malformed';
  if (r.env !== env) return 'other-env';
  return { pass: r as CoopPass, at };
}

/**
 * Whether a noted pass is one for this env and commit, from the last 24 hours (COOP_PASS_MAX_AGE_MS) and not from the
 * future: null when it is, else why not (the SDK tag's check).
 */
export function coopPassProblem(v: unknown, o: { env: string; commit: string; now?: number }): string | null {
  if (v === undefined || v === null) return 'Run the COOP check first.';
  const t = passTime(v, o.env);
  if (t === 'malformed') return 'the noted COOP pass is not one this version writes: run the COOP check again';
  if (t === 'other-env') return `the noted COOP pass is for ${String((v as { env?: unknown }).env)}, not ${o.env}`;
  const now = o.now ?? Date.now();
  if (t.at > now) return `the noted COOP pass (${t.pass.passedAt}) is in the future: run the COOP check again`;
  if (now - t.at > COOP_PASS_MAX_AGE_MS) return `the last COOP pass (${t.pass.passedAt}) is over 24 hours old: run the COOP check again`;
  if (t.pass.commit !== o.commit) return `the last COOP pass (${t.pass.passedAt}) was on ${t.pass.commit.slice(0, 12)}, not ${o.commit.slice(0, 12)}: run the COOP check on this commit`;
  return null;
}

/** The page's view of the noted pass: its commit, time, and whether it is past COOP_PASS_MAX_AGE_MS; or null. */
export function coopPassView(env: string, secretsRoot?: string, now: number = Date.now()): { commit: string; passedAt: string; expired: boolean; maxAgeMs: number } | null {
  const t = passTime(readCoopPass(env, secretsRoot), env);
  if (typeof t === 'string') return null;
  return { commit: t.pass.commit, passedAt: t.pass.passedAt, expired: t.at > now || now - t.at > COOP_PASS_MAX_AGE_MS, maxAgeMs: COOP_PASS_MAX_AGE_MS };
}

interface Checkout {
  head: string | null;
  tree: string | null;
  clean: boolean;
}

function checkout(git: GitRun): Checkout {
  const one = (args: string[]): string | null => {
    const r = git(args);
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const head = one(['rev-parse', '--verify', 'HEAD']);
  const tree = one(['rev-parse', '--verify', 'HEAD^{tree}']);
  const status = one(['status', '--porcelain=v1', '--untracked-files=normal']);
  return { head: head && HEX.test(head) ? head : null, tree: tree && HEX.test(tree) ? tree : null, clean: status === '' };
}

// ---- the run ----

/** What the controller gives a release run (as Build and Check get). */
export interface ReleaseRunContext {
  log: (line: string) => void;
  onEvent: OnEvent;
  /** Stop was pressed, or the console is stopping. */
  stopped: () => boolean;
  onAbort: (abort: (() => void) | null) => void;
  /** The run record's id, once open. */
  recordId: () => string | null;
  /** How it ended, as data (the page's result line). */
  onResult?: (r: ReleaseResult) => void;
  /** Asks the page (the SDK tag's confirmation); resolves with what was typed, '' for none. */
  ask?: SdkRunContext['ask'];
}

/** How a release step ended, as the page shows it. */
export type ReleaseResult = CoopRunResult | SdkTagResult | TarballResult;

/** How a COOP check ended, as the page shows it. */
export interface CoopRunResult {
  outcome: CoopOutcome;
  /** The commit a pass was noted for, or null. */
  noted: string | null;
  /** Why a pass was not noted: the checkout has changes, HEAD or its tree moved, the file couldn't be written. */
  notNoted: 'dirty' | 'moved' | 'write' | null;
  /** An earlier noted pass was removed. */
  cleared: boolean;
}

export interface ReleaseRunDeps {
  git?: GitRun;
  /** The canary's command (default coopArgv). */
  argv?: (env: string) => string[];
  spawnCanary?: typeof spawnCanary;
  limitMs?: number;
  graceMs?: number;
  /** The folder holding .secrets/ (default: the repository root). */
  secretsRoot?: string;
  writePass?: (file: string, value: CoopPass) => void;
  now?: () => number;
  /** The environment the canary's is picked from (default process.env; canaryEnv keeps only what it needs). */
  env?: NodeJS.ProcessEnv;
  /** Stand-ins for the SDK tag and tarballs (./sdk-release.ts). */
  sdk?: TarballDeps;
}

/** Runs a release step of the console; resolves with its exit code (COOP_EXIT). */
export async function runRelease(kind: ReleaseKind, env: string, ctx: ReleaseRunContext, deps: ReleaseRunDeps = {}): Promise<number> {
  if (kind === 'sdk-tag' || kind === 'sdk-tarballs') {
    const sctx: SdkRunContext = { log: ctx.log, onEvent: ctx.onEvent, stopped: ctx.stopped, onAbort: ctx.onAbort, ...(ctx.ask ? { ask: ctx.ask } : {}), ...(ctx.onResult ? { onResult: ctx.onResult } : {}) };
    const sdeps: TarballDeps = { ...(deps.secretsRoot ? { secretsRoot: deps.secretsRoot } : {}), ...(deps.now ? { now: deps.now } : {}), ...(deps.git ? { git: deps.git } : {}), ...(deps.env ? { env: deps.env } : {}), ...deps.sdk };
    return kind === 'sdk-tag' ? runSdkTag(env, sctx, sdeps) : runSdkTarballs(env, sctx, sdeps);
  }
  if (kind !== 'coop-canary') throw new Error(`unknown release step: ${String(kind)}`);
  const git = deps.git ?? gitIn(repoRoot);
  const ev = runEvents(ctx.onEvent, deps.now);
  const before = checkout(git);
  ev.start({ type: 'run-started', command: 'coop-canary', env, head: before.head, flags: [] });
  const finish = (outcome: CoopOutcome, o: { why?: string; noted?: string; notNoted?: CoopRunResult['notNoted'] } = {}): number => {
    // Only a noted pass leaves a pass on file: anything else but Stop says nothing good about Google today.
    const cleared = !o.noted && outcome !== 'stopped' ? clearCoopPass(env, deps.secretsRoot) : false;
    const extra = o.noted ? `Noted for ${o.noted.slice(0, 12)}.` : o.notNoted ? NOT_NOTED[o.notNoted] : o.why;
    ctx.log(`${COOP_RESULT[outcome]}${extra ? ` ${extra}` : ''}${cleared ? ' The earlier pass is removed.' : ''}`);
    ctx.onResult?.({ outcome, noted: o.noted ?? null, notNoted: o.notNoted ?? null, cleared });
    ev.end({ verdict: VERDICT[outcome], exit: COOP_EXIT[outcome], ...(outcome === 'pass' ? {} : { why: o.why ? `${COOP_RESULT[outcome]} ${o.why}` : COOP_RESULT[outcome] }) });
    return COOP_EXIT[outcome];
  };
  if (ctx.stopped()) return finish('stopped');
  const limitMs = deps.limitMs ?? COOP_LIMIT_MS;
  ctx.log(`deploy console: the COOP canary on ${env} (scripts/${CANARY_SCRIPT} ${env}; at most ${Math.round(limitMs / 60_000)} min).`);
  const done = ev.step('coop-canary', 'check', 'COOP canary');
  const r = await (deps.spawnCanary ?? spawnCanary)((deps.argv ?? coopArgv)(env), { log: ctx.log, onAbort: ctx.onAbort, limitMs, env: canaryEnv(deps.env ?? process.env, limitMs + DEADLINE_SLACK_MS), ...(deps.graceMs !== undefined ? { graceMs: deps.graceMs } : {}) });
  const outcome = coopOutcome(r);
  done(outcome === 'pass' ? 'pass' : 'fail', outcome === 'pass' ? undefined : r.error ? `${COOP_RESULT[outcome]} ${r.error}` : COOP_RESULT[outcome]);
  if (outcome !== 'pass') return finish(outcome, { ...(r.error ? { why: `(${r.error})` } : outcome === 'failed' ? { why: `(exit ${r.code ?? 'by a signal'})` } : {}) });
  // A pass is noted only for a commit: the checkout clean, and HEAD and its tree the same before and after.
  const after = checkout(git);
  if (!before.clean || !after.clean) return finish('pass', { notNoted: 'dirty' });
  if (!before.head || !before.tree || after.head !== before.head || after.tree !== before.tree) return finish('pass', { notNoted: 'moved' });
  const pass: CoopPass = { format: COOP_PASS_FORMAT, env, commit: before.head, tree: before.tree, passedAt: new Date((deps.now ?? Date.now)()).toISOString(), run: ctx.recordId() };
  try {
    (deps.writePass ?? writeSecretJson)(coopPassFile(env, deps.secretsRoot), pass);
  } catch {
    return finish('pass', { notNoted: 'write' });
  }
  return finish('pass', { noted: before.head });
}

/** Why a pass was not noted, as the result line says it (the page has the same: public/render.js NOT_NOTED). */
export const NOT_NOTED: Readonly<Record<'dirty' | 'moved' | 'write', string>> = {
  dirty: 'Not noted: the checkout has changes. Commit or stash, then run it again.',
  moved: 'Not noted: HEAD moved while it ran. Run it again.',
  write: `Not noted: ${COOP_PASS_FILE} could not be written.`,
};
