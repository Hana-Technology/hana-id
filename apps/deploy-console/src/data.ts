// The console's data: each route's read, with the real dependencies (this checkout's git, public HTTPS and NEAR RPC
// reads, the run records), a short cache so several tabs don't multiply the reads, and the wrangler reads in a child
// process (./wrangler-read.ts) one at a time per env.
import { spawn } from 'node:child_process';
import { constants as osConstants } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { gitIn } from '@hana-id/scripts/verify-stamp.mjs';
import type { GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import { readContract } from './contract.ts';
import { consoleEnvs, consoleManifest } from './envs.ts';
import { deployTags } from './git.ts';
import { readLanded } from './landed.ts';
import { logTail, readRuns } from './runs.ts';
import type { ConsoleActions, ConsoleData } from './server.ts';
import { DEPLOY_COMMANDS, type DeployController } from './deploy.ts';
import { coopPassView } from './release.ts';
import { type GhRun, ghRunner, readReleasePanel } from './release-panel.ts';
import { sdkView } from './sdk-release.ts';
import { type EnvNextDeps, envNext, publicNext } from './resume.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
export const WRANGLER_READ = join(HERE, 'wrangler-read.ts');
/** The longest the wrangler reads may take (several wrangler runs, each a login check and a read). */
export const WRANGLER_TIMEOUT_MS = 180_000;

/** The wrangler reads running now, by process group (each child leads its own). */
const running = new Set<number>();
/** The groups sent SIGTERM by stopWranglerReads whose SIGKILL hasn't been sent yet. */
const escalating = new Set<number>();

/** Stops a child's whole process group (the child, wrangler, and anything wrangler started): nothing is left behind. */
function killGroup(pid: number, signal: NodeJS.Signals): void {
  // -0 would be this console's own group and -1 every process it may signal: only a real child's group.
  if (!Number.isInteger(pid) || pid <= 1) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // already gone
  }
}

/** SIGKILL, now, to every wrangler read's group still running or still waiting for its SIGKILL. */
export function killWranglerReadsNow(): void {
  for (const pid of new Set([...running, ...escalating])) killGroup(pid, 'SIGKILL');
  escalating.clear();
}

let exitHooked = false;
/**
 * When the console exits through node (its stop, process.exit, an uncaught exception, a second stop signal), every
 * group still running or still in its grace gets SIGKILL, synchronously, before the process is gone. An end node never
 * sees (SIGKILL, SIGQUIT, an abort, an out-of-memory kill) skips this: a read then runs until wrangler ends by itself,
 * as the 180 s limit is this process's own timer and goes with it.
 */
function killReadsOnExit(): void {
  if (exitHooked) return;
  exitHooked = true;
  process.on('exit', killWranglerReadsNow);
}

/**
 * Stops every wrangler read still running: SIGTERM to each one's process group, then SIGKILL after `graceMs` for what
 * is left (they are in their own groups, so the terminal's signal doesn't reach them). Should the console exit within
 * the grace, its exit sends that SIGKILL at once (killReadsOnExit).
 */
export function stopWranglerReads(graceMs = 1_000): void {
  const pids = [...running];
  for (const pid of pids) {
    escalating.add(pid);
    killGroup(pid, 'SIGTERM');
  }
  if (pids.length)
    setTimeout(() => {
      for (const pid of pids) {
        if (!escalating.delete(pid)) continue;
        killGroup(pid, 'SIGKILL');
      }
    }, graceMs);
}

/**
 * Lets writes to a closed terminal fail quietly (EPIPE, EIO after SIGHUP): the console then still ends its deploy's
 * step and record instead of crashing on an unhandled 'error' (its run's lines still go to the record and the page).
 */
export function ignoreOutputErrors(streams: NodeJS.EventEmitter[] = [process.stdout, process.stderr]): void {
  for (const s of streams) if (!s.listeners('error').includes(swallow)) s.on('error', swallow);
}
const swallow = (): void => undefined;

/** While a deploy runs, a second stop signal this soon after the first is the same Ctrl-C passed on by pnpm. */
export const BUSY_REPEAT_MS = 1_000;

/** The signals that stop the console: Ctrl-C, a kill, and the terminal closing (PR 441's follow-up, 5). */
export const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/**
 * Calls `stop` once, on the first of STOP_SIGNALS, after stopping the wrangler reads. A second stop signal (Ctrl-C
 * pressed again) ends the console at once, as it did before, but SIGKILLs the reads' groups first: before, the second
 * signal's default action ended the console within the grace and left a read that ignored SIGTERM running. Under
 * `pnpm deploy:console` one Ctrl-C arrives twice (the terminal's and pnpm's, about 1 ms apart), so it takes this path
 * every time: the reads get SIGKILL with no grace, which is safe as they only read. While `busy` (a deploy the console
 * runs) a second signal within BUSY_REPEAT_MS of the first is that copy and is let go, so the deploy can stop before
 * its next step and record its end; one after that ends the console at once.
 */
export function onStopSignals(stop: () => void, o: { busy?: () => boolean; now?: () => number } = {}): void {
  let done = false;
  let firstAt = 0;
  const now = o.now ?? Date.now;
  const onSignal = (sig: NodeJS.Signals) => {
    if (done) {
      // A deploy of the console runs: the copy of the same Ctrl-C (pnpm's, about 1 ms later) is not a second press, so
      // the deploy stops at its next step and records its end, as Ctrl-C does in the terminal. A press after it quits.
      if (o.busy?.() && now() - firstAt < BUSY_REPEAT_MS) return;
      killWranglerReadsNow();
      process.exit(128 + (osConstants.signals[sig] ?? 0));
    }
    done = true;
    firstAt = now();
    stopWranglerReads();
    stop();
  };
  for (const sig of STOP_SIGNALS) process.on(sig, onSignal);
}

/**
 * Runs ./wrangler-read.ts for the env as a child of this node (with tsx's loader) and returns the JSON it printed. The
 * child leads a process group of its own, so on the time limit the whole group is stopped, wrangler included (PR 441's
 * review, L4): SIGTERM, then SIGKILL after `graceMs`.
 */
export function runWranglerRead(env: string, o: { file?: string; timeoutMs?: number; graceMs?: number; execArgv?: string[] } = {}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...(o.execArgv ?? process.execArgv), o.file ?? WRANGLER_READ, env], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    const pid = child.pid;
    if (pid !== undefined) {
      running.add(pid);
      killReadsOnExit();
    }
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout!.on('data', (b: Buffer) => {
      size += b.length;
      if (size < 4 * 1024 * 1024) chunks.push(b);
    });
    let timedOut = false;
    let hard: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      if (pid === undefined) return;
      killGroup(pid, 'SIGTERM');
      hard = setTimeout(() => killGroup(pid, 'SIGKILL'), o.graceMs ?? 5_000);
    }, o.timeoutMs ?? WRANGLER_TIMEOUT_MS);
    const done = () => {
      clearTimeout(timer);
      if (pid !== undefined) running.delete(pid);
    };
    child.on('error', (e) => {
      done();
      if (hard) clearTimeout(hard);
      reject(e);
    });
    child.on('close', (code, signal) => {
      done();
      // The child is gone; anything it left in its group goes with the group (the grace kill, when timed out).
      if (timedOut && pid !== undefined) killGroup(pid, 'SIGKILL');
      if (hard) clearTimeout(hard);
      const last = Buffer.concat(chunks).toString('utf8').trim().split('\n').at(-1) ?? '';
      if (!timedOut) {
        try {
          const v = JSON.parse(last) as { error?: string };
          if (v && typeof v === 'object' && typeof v.error === 'string') return reject(new Error(v.error));
          return resolve(v);
        } catch {
          // below
        }
      }
      return reject(new Error(timedOut ? `the wrangler reads stopped (${signal ?? 'timed out'}): over ${(o.timeoutMs ?? WRANGLER_TIMEOUT_MS) / 1000} s?` : `the wrangler reads failed (exit ${code})`));
    });
  });
}

/** One read at a time per key (a read in flight is shared), and its answer kept for `ttlMs` after it ends. */
export function cached<T>(ttlMs: number, now: () => number = Date.now): (key: string, f: () => Promise<T>) => Promise<T> {
  const store = new Map<string, { endedAt: number | null; p: Promise<T> }>();
  return (key, f) => {
    const hit = store.get(key);
    if (hit && (hit.endedAt === null || now() - hit.endedAt < ttlMs)) return hit.p;
    const entry: { endedAt: number | null; p: Promise<T> } = { endedAt: null, p: f() };
    store.set(key, entry);
    entry.p.then(
      () => {
        entry.endedAt = now();
      },
      () => {
        if (store.get(key) === entry) store.delete(key);
      },
    );
    return entry.p;
  };
}

export interface DataDeps {
  git?: GitRun;
  fetch?: typeof fetch;
  root?: string;
  wranglerRead?: (env: string) => Promise<unknown>;
  /** The Release panel's gh runner (tests stub it). */
  gh?: GhRun;
}

/** Whether any deploy run on the env is in progress on this machine (its record: started, no end, its process alive). */
const anyDeployRunning = (runs: { running: readonly { command: string }[] }): boolean => runs.running.some((r) => DEPLOY_COMMANDS.includes(r.command));

/**
 * Whether a deploy command is recorded as running on the env (from this machine's run records): any of them, not only
 * the newest, so a newer run that ended can't hide one still going. One-way: a terminal deploy started while the
 * console runs one is not stopped by this (D1094 point 4).
 */
export function deployRunning(env: string, o: { root?: string; alive?: (pid: number) => boolean } = {}): boolean {
  return anyDeployRunning(readRuns(env, { tags: [], ...(o.root ? { root: o.root } : {}), ...(o.alive ? { alive: o.alive } : {}) }));
}

/** Whether a contract step is recorded as running on the env (from this machine's run records). */
const anyContractRunning = (runs: { upgrades: readonly { running: boolean }[] }): boolean => runs.upgrades.some((u) => u.running);

/** Whether a contract step (contract:prepare … contract:verify) is recorded as running on the env. */
export function contractRunning(env: string, o: { root?: string; alive?: (pid: number) => boolean } = {}): boolean {
  return anyContractRunning(readRuns(env, { tags: [], ...(o.root ? { root: o.root } : {}), ...(o.alive ? { alive: o.alive } : {}) }));
}

/**
 * The buttons' routes: the controller's state with what the env's latest run offers (Resume, the checks, and after a
 * run that ended without a word the line and the terminal steps: ./resume.ts). `o` as envNext's deps, and the envs
 * whose contract steps Build waits for.
 */
export function consoleActions(controller: DeployController, o: EnvNextDeps & { envs?: () => string[] } = {}): ConsoleActions {
  const { envs, ...nextDeps } = o;
  return {
    state: (env) => {
      const read = (e: string) => readRuns(e, { tags: [], ...(o.root ? { root: o.root } : {}), ...(o.alive ? { alive: o.alive } : {}) });
      const runs = read(env);
      const s = controller.state(env);
      // A contract step in a terminal on any env: Build writes the wasm path they all share.
      const contractElsewhere = !s.busy && (anyContractRunning(runs) || (envs?.() ?? []).some((e) => e !== env && anyContractRunning(read(e))));
      // The COOP check's noted pass (its commit and time), for the Release box.
      return { ...s, elsewhere: !s.busy && anyDeployRunning(runs), contractElsewhere, next: publicNext(envNext(env, nextDeps)), coopPass: coopPassView(env, o.root), sdk: sdkView({ env, ...(o.root ? { secretsRoot: o.root } : {}) }) };
    },
    start: controller.start,
    answer: controller.answer,
    stop: controller.stop,
    coop: (body, token) => controller.startRelease('coop-canary', body, token),
    sdkTag: (body, token) => controller.startRelease('sdk-tag', body, token),
    tarballs: (body, token) => controller.startRelease('sdk-tarballs', body, token),
    build: (body, token) => controller.startContract('contract-prepare', body, token),
    check: (body, token) => controller.startContract('contract-verify', body, token),
    propose: (body, token) => controller.startSigning('contract-propose', body, token),
    approve: (body, token) => controller.startSigning('contract-approve', body, token),
    execute: (body, token) => controller.startSigning('contract-execute', body, token),
  };
}

export function consoleData(deps: DataDeps = {}): ConsoleData {
  const git = deps.git ?? gitIn(repoRoot);
  const envs = consoleEnvs();
  const manifest = (env: string) => {
    const got = consoleManifest(env);
    if ('why' in got) throw new Error(got.why);
    return got.m;
  };
  const landedCache = cached<unknown>(5_000);
  const contractCache = cached<unknown>(5_000);
  const wranglerFlight = cached<unknown>(0);
  const releaseCache = cached<unknown>(30_000);
  const gh = deps.gh ?? ghRunner();
  return {
    envs: () => envs,
    landed: (env) => landedCache(env, () => readLanded(manifest(env), { git, ...(deps.fetch ? { fetch: deps.fetch } : {}) })),
    contract: (env) => contractCache(env, () => readContract(manifest(env), { git })),
    // A read in flight is shared; once it ends, the next press reads again.
    wrangler: (env) => wranglerFlight(env, () => (deps.wranglerRead ?? runWranglerRead)(env)),
    runs: async (env) => readRuns(env, { tags: deployTags(git, env), ...(deps.root ? { root: deps.root } : {}) }),
    log: async (env, run, log) => logTail(env, run, log, deps.root ? { root: deps.root } : {}),
    release: () => releaseCache('release', () => readReleasePanel({ git, gh, cwd: repoRoot })),
  };
}
