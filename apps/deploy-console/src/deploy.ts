// The console's Deploy, Resume and "Run the checks again" buttons: they run deploy:all (or deploy:env for a resume or
// the checks) in this process, through the same functions the terminal runs, with the page answering their typed
// question. The console has no deploy step of its own:
//
//   - Deploy runs `deployAll([env], …)` with `strictWorkers`: install, prepare, the summary, the question (the plan's
//     code or the env name, asked through the page), the database changes, then `deploy:env --strict`, its checks and
//     the tag. An env with two confirmations is asked twice, as in the terminal.
//   - Resume runs `deployEnv([env, '--strict', '--from', step])`; the checks `deployEnv([env, '--only', <checks>])`.
//     Each asks for the env name, through the page. The step is the server's own (`next`); the page's must match it.
//     After a deploy that ended without a word, `next` also binds the resume to the run's commit (./resume.ts).
//   - No step runs on a terminal: every command's stdin is closed. A step that asks for one is refused (`pipedRun`).
//     wrangler's questions become a stop (`--strict`, and its two pre-checks: a gradual rollout, the web addresses), and
//     the page shows the terminal command that finishes it. Nothing here answers wrangler.
//   - One run at a time: one per console (in memory), none while a deploy is recorded as running on that env (a
//     terminal's), and a lock file in .secrets/<env>/ (0600) against a second console.
//   - Every request that changes something carries a token: the console's action token to start (new after each
//     start), the run's own token to answer or stop. The answer names the question and the code it saw; a question
//     whose code is not that one (the plan changed) is refused, and deploy:all reads the plan again after the answer.
//   - The page gets the run's own text lines (the summary, the plan, the results), each redacted, never a command's
//     output (that goes to the console's terminal and the step logs, as in a terminal run).
//   - The release steps (./release.ts: the COOP check; ./sdk-release.ts: the SDK tag and tarballs) are runs of this same
//     slot, with the same lock, token and record rules. None changes the env, and each can be stopped at any time (Stop
//     ends the running child's process group; at the SDK tag's question it is a "no": nothing is tagged).
//   - Build and Check (contract:prepare, contract:verify: ./contract-run.ts) are runs of this same slot, with the same
//     lock, token and record rules; neither uses a key. They can be stopped at any time (Stop ends the build).
//   - Propose, Approve and Execute (contract:propose, contract:approve, contract:execute: ./contract-run.ts
//     runSigningStep) are runs of this slot too, on only when the console was started with `--sign`, for an env the
//     sandbox gate passes (./sign-gate.ts). The page names the env, the member and the proposal, nothing else; the
//     question is the transaction's code, and the answer must carry the code the page was shown. A send that ended
//     unclear ("Not sure yet") is checked by its hash until it is settled, and no signing step runs on that env
//     until then; the check is saved in .secrets/<env>/ (public values only) and taken up again after a restart. An
//     Execute that went through runs Check (contract:verify) by itself; nothing executes by itself.
import { randomBytes } from 'node:crypto';
import { closeSync, constants as fsConstants, linkSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { type DeployAllDeps, codeInQuestion, deployAll } from '@hana-id/scripts/lib/deploy-all.ts';
import { type Cmd, CHECK_STEPS, type DeployEnvDeps, type RunOptions, type RunResult, SELECTABLE, deployEnv, spawnRunner } from '@hana-id/scripts/lib/deploy-env.ts';
import { PREPARE_MAX_AGE_MS } from '@hana-id/scripts/lib/deploy-prepare.ts';
import { type Recorder, type RunCommand, createRecorder, isContractCommand, redact } from '@hana-id/scripts/lib/run-record.ts';
import { ensureSecretDir, secretsDir } from '@hana-id/scripts/lib/secrets.ts';
import { type ReleaseKind, type ReleaseResult, type ReleaseRunDeps, RELEASE_KIND_COMMAND, RELEASE_KIND_LABEL, RELEASE_KINDS, isReleaseKind, runRelease } from './release.ts';
import { type ContractKind, CONTRACT_KIND_COMMAND, CONTRACT_KINDS, isContractKind, isSignKind, SIGN_KIND_COMMAND, SIGN_KINDS, type SignKind } from './contract-kinds.ts';
import type { checkSend, ContractRunDeps, runContractStep, runSigningStep, SignInput, SignRunDeps, SignView } from './contract-run.ts';
import { type Look, type PendingCheck, parsePendingCheck, type SendState, settleLook } from './pending-check.ts';
import { SANDBOX_ONLY, SIGN_OFF, committedProblem, signGate } from './sign-gate.ts';
import { processAlive } from './runs.ts';
import { tokenMatches } from './server.ts';

/** The deploy buttons' kinds (POST /api/deploy/start). */
export const RUN_KINDS = ['deploy', 'resume', 'checks'] as const;
/**
 * Every kind of run in the console's one slot: the deploy's, the release steps (POST /api/release/…), Build and Check
 * (POST /api/contract/build|check), and Propose, Approve and Execute (POST /api/contract/propose|approve|execute).
 */
export type RunKind = (typeof RUN_KINDS)[number] | ReleaseKind | ContractKind | SignKind;
export const ALL_RUN_KINDS: readonly RunKind[] = [...RUN_KINDS, ...RELEASE_KINDS, ...CONTRACT_KINDS, ...SIGN_KINDS];
/**
 * The runs Stop ends at any time (their child's process group), not only at a question: the release steps, Build and
 * Check. Not the signing steps: they stop only at their question.
 */
const stopsAnyTime = (kind: RunKind): boolean => isReleaseKind(kind) || isContractKind(kind);
/** What a run is called in a refusal ("a deploy runs already"). */
const runLabel = (kind: RunKind): string => (isReleaseKind(kind) ? RELEASE_KIND_LABEL[kind] : isContractKind(kind) || isSignKind(kind) ? 'a contract step' : 'a deploy');
/** What "Not sure yet" says while a send is checked by its hash; Propose, Approve and Execute wait for it on that env. */
export const NOT_SURE = 'Not sure yet. Checking…';
/** When an unclear send is checked again after the one at once: then every last value, until it is settled. */
export const CHECK_DELAYS_MS = [10_000, 30_000, 60_000] as const;
/** An unclear send's saved check, in .secrets/<env>/ (0600, public values only), until it is settled. */
export const UNSURE_FILE = 'deploy-console-unsure.json';

/** The lock file of a console's run, in .secrets/<env>/. */
export const LOCK_FILE = 'deploy-console.lock';
/** The most lines of a run's text kept for the page. */
export const LINES_KEPT = 2_000;
/** The most of one line the page gets. */
export const LINE_MAX = 400;

/** What an action answers: done, or refused with an HTTP status and why. */
export type ActionResult = { ok: true; id?: string } | { ok: false; status: number; why: string };

/** The question waiting for the page: deploy:all's (the plan's code or the env name) or deploy:env's (the env name). */
export interface QuestionView {
  id: string;
  /** The plan's code (deploy:all, the SDK tag, or the transaction's for a signing step), or null when only the env name is asked (deploy:env). */
  code: string | null;
  env: string;
  /** The SDK tag's question: the tag and the commit it goes on. */
  push?: { tag: string; commit: string };
  /** A signing step's "What is signed" (public values only), or null. */
  sign: SignView | null;
}

export interface RunStateView {
  id: string;
  /** The run's token, while it runs: the page sends it with an answer or a stop. */
  token: string | null;
  env: string;
  kind: RunKind;
  from: string | null;
  startedAt: string;
  lines: string[];
  question: QuestionView | null;
  done: boolean;
  exit: number | null;
  error: string | null;
  /** The run record's id (.secrets/<env>/runs/<id>.jsonl), once open. */
  recordId: string | null;
  /** Whether Stop is offered now: at a question, or any time in a release step, Build and Check (until Stop was pressed). */
  stoppable: boolean;
  /** How a release step ended, as data (its result line), once it has. */
  result: ReleaseResult | null;
  /** A signing step's member and proposal (what Try again sends again), or null. */
  input: SignInput | null;
  /** How a signing step's send ended (null: not a signing step, or not ended); 'unsure' until checked. */
  send: SendState | null;
}

export interface DeployStateView {
  /** The token a start must carry; a new one after each start. */
  token: string;
  /** This env's run: the one running, or the last one this console ran. */
  run: RunStateView | null;
  /** The env a run of this console is busy with, or null. */
  busy: string | null;
  /** The console was started with --sign: Propose, Approve and Execute are on. */
  sign: boolean;
  /** An unclear send on this env is being checked: Propose, Approve and Execute wait. */
  unsure: boolean;
}

interface Run {
  id: string;
  token: string;
  env: string;
  kind: RunKind;
  from: string | null;
  startedAt: string;
  lines: string[];
  question: (QuestionView & { resolve: (answer: string) => void; timer: NodeJS.Timeout }) | null;
  input: SignInput | null;
  send: SendState | null;
  done: boolean;
  exit: number | null;
  error: string | null;
  recorder: Recorder | null;
  /** A lost run's resume: the commit and tree deploy:env must find (./resume.ts), or null. */
  expect: { head: string; tree: string } | null;
  /** Stop was pressed (a release step, Build and Check). */
  stopping: boolean;
  /** Ends the running child now, while one runs (a release step, Build). */
  abort: (() => void) | null;
  /** How a release step ended. */
  result: ReleaseResult | null;
}

export interface ControllerDeps {
  /** The envs the console deploys (a fixed list: consoleEnvs). */
  envs: () => string[];
  /** Whether a deploy command (deploy:all, deploy:env, deploy:prepare, deploy:migrate) is recorded as running on the env. */
  runningElsewhere: (env: string) => boolean;
  deployAll?: typeof deployAll;
  deployEnv?: typeof deployEnv;
  recorder?: (command: RunCommand) => Recorder;
  /** The folder of the env's lock file (default .secrets/<env>/). */
  lockDir?: (env: string) => string;
  alive?: (pid: number) => boolean;
  pid?: number;
  now?: () => number;
  random?: () => string;
  /** How long a question waits before it counts as no answer (default: the plan's age limit, 30 minutes). */
  questionMs?: number;
  /** The console's terminal: each line of the run is printed there too, as in a terminal run. */
  echo?: (line: string) => void;
  /** Stand-ins for tests: merged into deployAll's deps (and deploy:env's, for a resume or the checks). */
  extra?: Partial<DeployAllDeps>;
  /** What the env's latest deploy offers (nextActions of its record): a resume must name its step. */
  next: (env: string) => NextActions;
  /** The runner of deploy:env's steps (default pipedRun). */
  envRun?: DeployEnvDeps['run'];
  /** Runs the COOP check (default runRelease). */
  releaseRun?: typeof runRelease;
  /** Stand-ins for tests, for runRelease. */
  releaseDeps?: ReleaseRunDeps;
  /** Whether a contract step (contract:prepare … contract:verify) is recorded as running on the env (a terminal's). */
  contractRunningElsewhere?: (env: string) => boolean;
  /** Runs Build and Check (default runContractStep). */
  contractRun?: typeof runContractStep;
  /** Stand-ins for tests, for runContractStep. */
  contractDeps?: ContractRunDeps;
  /** The console was started with --sign (default false: Propose, Approve and Execute are refused). */
  sign?: boolean;
  /** Runs Propose, Approve and Execute (default runSigningStep). */
  signRun?: typeof runSigningStep;
  /** Settles an unclear send (default checkSend). */
  checkSend?: typeof checkSend;
  /** Stand-ins for tests, for runSigningStep and checkSend (the gate reads its manifest through readManifestText). */
  signDeps?: SignRunDeps;
  /** The folder of the env's saved unclear-send check (default: the lock's folder, .secrets/<env>/). */
  unsureDir?: (env: string) => string;
  /** When an unclear send is checked again (default CHECK_DELAYS_MS). */
  checkDelaysMs?: readonly number[];
}

/**
 * deploy:env's runner in the console: every command without a terminal (stdin closed, output to the step's log and the
 * console's terminal). A step that asks for a terminal (a deploy without --strict) is refused, never run: the console
 * never lets wrangler ask.
 */
export function pipedRun(c: Cmd, logPath: string, o: RunOptions): Promise<RunResult> {
  if (o.terminal) return Promise.resolve({ code: 1, output: 'Deploy refused: the deploy console runs no step on a terminal; run this one in your own terminal\n' });
  return spawnRunner(c, logPath, { stdin: 'ignore', quiet: o.quiet === true });
}

const randomToken = (): string => randomBytes(32).toString('base64url');

/** The `from` a resume may name: a deploy or check step deploy:env knows. */
const isStep = (v: unknown): v is string => typeof v === 'string' && SELECTABLE.includes(v);

/** Who holds a lock: the console's pid and a nonce made at its start (a pid can be reused). */
export interface LockOwner {
  pid: number;
  nonce: string;
}
/** A lock (or the break-in file) that can't be read as an owner is someone's being written, until it is this old. */
export const LOCK_STALE_MS = 5_000;
const ownerLine = (o: LockOwner) => `${o.pid} ${o.nonce}\n`;

/** The owner a lock file names, 'unread' when it names none (empty, half-written, not ours), or null when it's gone. */
function readOwner(file: string): LockOwner | 'unread' | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unread';
  }
  const m = /^([1-9][0-9]{0,9}) ([A-Za-z0-9_-]{8,64})\n$/u.exec(text);
  return m ? { pid: Number(m[1]), nonce: m[2]! } : 'unread';
}

const olderThan = (file: string, ms: number, now: number): boolean => {
  try {
    return now - lstatSync(file).mtimeMs > ms;
  } catch {
    return false;
  }
};

/** Writes the owner to a private temp file and links it to `file`: the lock appears whole or not at all. */
function linkLock(file: string, owner: LockOwner): boolean {
  const tmp = `${file}.${owner.pid}.${owner.nonce}.tmp`;
  const fd = openSync(tmp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
  try {
    writeSync(fd, ownerLine(owner));
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(tmp, file);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    return false;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/**
 * Takes the env's lock file (0600, made whole by a link): false when another live console holds it. A lock is taken
 * over when its process is dead or is this one (a pid reused, or our own lock left behind), or when it names no owner
 * and is older than LOCK_STALE_MS. Taking one over happens under a second lock (`<file>.break`, made the same way), and
 * the lock is read again under it: of two consoles racing for a dead lock, one takes it and the other is refused.
 */
export function takeLock(file: string, owner: LockOwner, alive: (pid: number) => boolean, now: () => number = Date.now): boolean {
  if (linkLock(file, owner)) return true;
  const held = (o: LockOwner | 'unread' | null): boolean => {
    if (o === null) return false;
    if (o === 'unread') return !olderThan(file, LOCK_STALE_MS, now());
    return o.pid !== owner.pid && alive(o.pid);
  };
  const seen = readOwner(file);
  if (held(seen)) return false;
  const brk = `${file}.break`;
  if (!linkLock(brk, owner)) {
    // Another console is taking it over now, or one died doing so (its break file then goes after LOCK_STALE_MS).
    if (!olderThan(brk, LOCK_STALE_MS, now())) return false;
    rmSync(brk, { force: true });
    if (!linkLock(brk, owner)) return false;
  }
  try {
    const again = readOwner(file);
    if (held(again) || JSON.stringify(again) !== JSON.stringify(seen)) return false;
    rmSync(file, { force: true });
    return linkLock(file, owner);
  } finally {
    rmSync(brk, { force: true });
  }
}

/** Whether a live console other than `pid` holds the lock (a lock naming no owner counts while under LOCK_STALE_MS). */
export function lockHeld(file: string, pid: number, alive: (pid: number) => boolean, now: () => number = Date.now): boolean {
  const o = readOwner(file);
  if (o === null) return false;
  if (o === 'unread') return !olderThan(file, LOCK_STALE_MS, now());
  return o.pid !== pid && alive(o.pid);
}

/** Removes the lock file when it is this console's (its pid and nonce). */
export function dropLock(file: string, owner: LockOwner): void {
  const o = readOwner(file);
  if (o && o !== 'unread' && o.pid === owner.pid && o.nonce === owner.nonce) rmSync(file, { force: true });
}

export interface DeployController {
  state: (env: string) => DeployStateView;
  start: (body: unknown, token: string | undefined) => ActionResult;
  /** The COOP check (coop-canary): the body names the env only. */
  startRelease: (kind: ReleaseKind, body: unknown, token: string | undefined) => ActionResult;
  /** Build (contract-prepare) or Check (contract-verify): the body names the env only. */
  startContract: (kind: ContractKind, body: unknown, token: string | undefined) => ActionResult;
  /** Propose, Approve or Execute: the env, and the member (Propose, Approve) and proposal (Approve). */
  startSigning: (kind: SignKind, body: unknown, token: string | undefined) => ActionResult;
  answer: (body: unknown, token: string | undefined) => ActionResult;
  stop: (body: unknown, token: string | undefined) => ActionResult;
  /** The console is stopping: a waiting question is answered "no", and the run stops before its next step. */
  interrupt: () => void;
  /** Whether a run of this console runs now. */
  busy: () => boolean;
  /** Resolves once no run runs. */
  idle: () => Promise<void>;
}

const refuse = (status: number, why: string): ActionResult => ({ ok: false, status, why });
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function deployController(deps: ControllerDeps): DeployController {
  const now = deps.now ?? Date.now;
  const random = deps.random ?? randomToken;
  const pid = deps.pid ?? process.pid;
  const alive = deps.alive ?? processAlive;
  const echo = deps.echo ?? ((l: string) => console.log(l));
  const owner: LockOwner = { pid, nonce: randomBytes(12).toString('base64url') };
  const envDir = deps.lockDir ?? ((e: string) => {
    const d = secretsDir(e);
    ensureSecretDir(d);
    return d;
  });
  const lockFile = (env: string) => join(envDir(env), LOCK_FILE);
  const unsureFile = (env: string) => join((deps.unsureDir ?? envDir)(env), UNSURE_FILE);
  let actionToken = random();
  let active: Run | null = null;
  /** The last run per env, kept for the page after it ends. */
  const last = new Map<string, Run>();
  let interrupted = false;
  let waiters: (() => void)[] = [];
  /**
   * Unclear sends being checked, by env: no signing step runs on that env until the check settles it. A saved check
   * that can't be read (check null) keeps the env off until the file is removed by a person.
   */
  const unsure = new Map<string, { check: PendingCheck | null; timer: NodeJS.Timeout | null; inFlight: boolean; tries: number; absentLooks: number }>();

  /** Saves the env's unclear send (written whole: a private temp file renamed over it). */
  const saveUnsure = (env: string, check: PendingCheck) => {
    const file = unsureFile(env);
    const tmp = `${file}.${pid}.tmp`;
    try {
      rmSync(tmp, { force: true });
      writeFileSync(tmp, `${JSON.stringify(check)}\n`, { mode: 0o600, flag: 'wx' });
      renameSync(tmp, file);
    } catch (e) {
      rmSync(tmp, { force: true });
      echo(`deploy console: could not save the unclear send's check (${(e as Error).message.slice(0, 200)}): it holds until this console stops`);
    }
  };
  const dropUnsure = (env: string) => rmSync(unsureFile(env), { force: true });

  const view = (r: Run): RunStateView => ({
    id: r.id,
    token: r.done ? null : r.token,
    env: r.env,
    kind: r.kind,
    from: r.from,
    startedAt: r.startedAt,
    lines: r.lines.slice(-400),
    question: r.question ? { id: r.question.id, code: r.question.code, env: r.question.env, sign: r.question.sign, ...(r.question.push ? { push: r.question.push } : {}) } : null,
    done: r.done,
    exit: r.exit,
    error: r.error,
    recordId: r.recorder?.id() ?? null,
    stoppable: !r.done && (stopsAnyTime(r.kind) ? !r.stopping : r.question !== null),
    result: r.result,
    input: r.input,
    // While a signing step runs its send is not known yet; an unclear one reads 'unsure' until its check settles it.
    send: r.done ? r.send : null,
  });

  /** Answers the waiting question (once). */
  const settle = (r: Run, answer: string) => {
    const q = r.question;
    if (!q) return;
    r.question = null;
    clearTimeout(q.timer);
    q.resolve(answer);
  };

  /** Starts a run in the one slot, once nothing else runs (here, in a terminal, or in another console). */
  function begin(kind: RunKind, env: string, from: string | null, expect: Run['expect'], input: SignInput | null = null): ActionResult {
    if (interrupted) return refuse(409, 'the console is stopping');
    if (active) return refuse(409, `${runLabel(active.kind)} runs already (${active.env})`);
    // Signing is off while any step of this env, or a contract step of any env (they share the wasm), runs in a terminal.
    if (isSignKind(kind) && (deps.runningElsewhere(env) || deps.envs().some((e) => deps.contractRunningElsewhere?.(e)))) return refuse(409, 'A step is running in a terminal.');
    if (deps.runningElsewhere(env)) return refuse(409, 'a deploy runs in a terminal now');
    // Build writes the one wasm path every env's steps read (contracts/hana-signer/target): a contract step running in a
    // terminal on any env refuses it; Check reads only its own env's record.
    const contractBusy = kind === 'contract-prepare' ? deps.envs().find((e) => deps.contractRunningElsewhere?.(e)) : isContractKind(kind) && deps.contractRunningElsewhere?.(env) ? env : undefined;
    if (contractBusy !== undefined) return refuse(409, `a contract step runs in a terminal now (${contractBusy})`);
    const file = lockFile(env);
    if (!takeLock(file, owner, alive, now)) return refuse(409, `another deploy console is deploying this env (its lock: .secrets/${env}/${LOCK_FILE})`);
    const r: Run = { id: random(), token: random(), env, kind, from, startedAt: new Date(now()).toISOString(), lines: [], question: null, input, send: null, done: false, exit: null, error: null, recorder: null, expect, stopping: false, abort: null, result: null };
    active = r;
    last.set(env, r);
    actionToken = random();
    void launch(r, () => dropLock(file, owner));
    return { ok: true, id: r.id };
  }

  async function launch(r: Run, release: () => void): Promise<void> {
    const command: RunCommand = isReleaseKind(r.kind) ? RELEASE_KIND_COMMAND[r.kind] : isContractKind(r.kind) ? CONTRACT_KIND_COMMAND[r.kind] : isSignKind(r.kind) ? SIGN_KIND_COMMAND[r.kind] : r.kind === 'deploy' ? 'deploy:all' : 'deploy:env';
    // The contract steps' records are events only, as from the terminal (scripts/contract-upgrade.ts).
    const rec = (deps.recorder ?? ((c: RunCommand) => createRecorder(c, isContractCommand(c) ? { folder: false } : {})))(command);
    r.recorder = rec;
    const log = (line: string) => {
      echo(line);
      rec.log(line);
      for (const l of line.split('\n')) r.lines.push(redact(l).slice(0, LINE_MAX));
      if (r.lines.length > LINES_KEPT) r.lines.splice(0, r.lines.length - LINES_KEPT);
    };
    /** A question for the page: its code (or null: the env name), and a signing step's plan. */
    const pageQuestion = (question: string, code: string | null, sign: SignView | null): Promise<string> =>
      new Promise((resolve) => {
        if (interrupted) return resolve('');
        echo(`${question.trim()} (answer it in the deploy console's page)`);
        // No answer in time counts as none: the run stops, nothing changed (deploy:all's plan is too old by then anyway).
        const timer = setTimeout(() => settle(r, ''), deps.questionMs ?? PREPARE_MAX_AGE_MS);
        r.question = { id: random(), code, env: r.env, sign, resolve, timer };
      });
    const ask = (question: string): Promise<string> => {
      const code = codeInQuestion(question);
      // deploy:all's question always carries its plan's code; one without is not a question the page may answer.
      if (r.kind === 'deploy' && code === null) {
        log("deploy console: deploy:all asked a question without its plan's code, so the page can't answer it: the run stops, nothing changed.");
        return Promise.resolve('');
      }
      return pageQuestion(question, code, null);
    };
    const extra = deps.extra ?? {};
    const common = { ...extra, interactive: () => true, ask, log, onEvent: rec.onEvent, interrupted: () => interrupted || (extra.interrupted?.() ?? false) };
    const envRun = deps.envRun ?? pipedRun;
    let code = 1;
    let check: PendingCheck | null = null;
    try {
      if (isSignKind(r.kind)) {
        // Loaded when a step runs, as Build and Check. The plan arrives before the question, and goes with it.
        let plan: SignView | null = null;
        const out = await (deps.signRun ?? (await import('./contract-run.ts')).runSigningStep)(
          r.kind,
          r.env,
          r.input ?? {},
          {
            log,
            onEvent: rec.onEvent,
            onPlan: (v) => {
              plan = v;
            },
            ask: (question, c) => (plan && plan.code === c ? pageQuestion(question, c, plan) : Promise.resolve('')),
          },
          deps.signDeps,
        );
        code = out.exit;
        r.send = out.send;
        check = out.check;
        log(out.send === 'sent' ? 'Sent.' : out.send === 'not-sent' ? 'Not sent.' : NOT_SURE);
      } else if (isReleaseKind(r.kind)) {
        code = await (deps.releaseRun ?? runRelease)(
          r.kind,
          r.env,
          {
            log,
            onEvent: rec.onEvent,
            stopped: () => r.stopping || interrupted,
            onAbort: (f) => {
              r.abort = f;
              // Stop pressed just before the canary started: end it at once.
              if (f && (r.stopping || interrupted)) f();
            },
            recordId: () => rec.id(),
            onResult: (res) => {
              r.result = res;
            },
            // The SDK tag's question: the code it gives (bound to the tag and commit), or the env name.
            ask: (question, about) =>
              new Promise((resolve) => {
                if (interrupted || r.stopping) return resolve('');
                echo(`${question} (answer it in the deploy console's page)`);
                const timer = setTimeout(() => settle(r, ''), deps.questionMs ?? PREPARE_MAX_AGE_MS);
                r.question = { id: random(), code: about.code, env: r.env, push: { tag: about.tag, commit: about.commit }, sign: null, resolve, timer };
              }),
          },
          deps.releaseDeps,
        );
      } else if (isContractKind(r.kind)) {
        // Loaded when a step runs: the console starts without the contract-upgrade library.
        code = await (deps.contractRun ?? (await import('./contract-run.ts')).runContractStep)(
          r.kind,
          r.env,
          {
            log,
            onEvent: rec.onEvent,
            stopped: () => r.stopping || interrupted,
            onAbort: (f) => {
              r.abort = f;
              // Stop pressed just before the build started: end it at once.
              if (f && (r.stopping || interrupted)) f();
            },
          },
          deps.contractDeps,
        );
      } else if (r.kind === 'deploy') {
        code = await (deps.deployAll ?? deployAll)([r.env], { ...common, strictWorkers: true, envDeps: { ...extra.envDeps, logDir: rec.logDir, run: envRun } });
      } else {
        const argv = r.kind === 'resume' ? [r.env, '--strict', '--from', r.from!] : [r.env, '--only', CHECK_STEPS.join(',')];
        const { envDeps: ed, ...rest } = common;
        code = await (deps.deployEnv ?? deployEnv)(argv, { ...rest, ...ed, logDir: rec.logDir, run: envRun, ...(r.expect ? { expect: r.expect } : {}) });
      }
    } catch (e) {
      r.error = redact((e as Error)?.message ?? String(e)).slice(0, 300);
      log(`deploy console: the run stopped with an error: ${r.error}`);
      code = 1;
    } finally {
      if (r.question) settle(r, '');
      r.abort = null;
      try {
        rec.finish(code);
      } catch {
        // the recorder never throws; kept safe anyway
      }
      r.exit = code;
      r.done = true;
      release();
      active = null;
      if (check) {
        saveUnsure(r.env, check);
        watchUnsure(r.env, check, r);
      }
      // Execute went through: Check (contract:verify) runs by itself. Nothing else follows by itself.
      const verify = r.kind === 'contract-execute' && code === 0 && r.send === 'sent' && !interrupted;
      if (verify) log('Live: new code. Checking…');
      const w = waiters;
      waiters = [];
      if (verify && begin('contract-verify', r.env, null, null).ok) waiters = w;
      else for (const f of w) f();
    }
  }

  /**
   * Checks an unclear send: at once, then after each delay, until it is settled or the console stops. "Sent." at the
   * first look that shows it; "Not sent." only after enough absent looks in a row, long enough after the send
   * (settleLook).
   */
  function watchUnsure(env: string, check: PendingCheck, r: Run | null): void {
    const delays = deps.checkDelaysMs ?? CHECK_DELAYS_MS;
    const entry = { check, timer: null as NodeJS.Timeout | null, inFlight: false, tries: 0, absentLooks: 0 };
    unsure.set(env, entry);
    const once = async () => {
      if (interrupted || entry.inFlight) return;
      entry.inFlight = true;
      let look: Look = 'unsure';
      try {
        look = await (deps.checkSend ?? (await import('./contract-run.ts')).checkSend)(check, deps.signDeps);
      } catch {
        look = 'unsure';
      }
      entry.inFlight = false;
      entry.tries++;
      const settled = settleLook(entry.absentLooks, look, now(), check.sentAtMs);
      entry.absentLooks = settled.absentLooks;
      const got: SendState = settled.verdict;
      if (got !== 'unsure') {
        const line = got === 'sent' ? 'Sent.' : 'Not sent.';
        if (r) {
          r.send = got;
          r.lines.push(line);
        }
        echo(`deploy console: the unclear send on ${env} is settled: ${line}`);
        dropUnsure(env);
        unsure.delete(env);
        return;
      }
      if (interrupted) return;
      const wait = delays[Math.min(entry.tries - 1, delays.length - 1)] ?? 60_000;
      entry.timer = setTimeout(() => void once(), wait);
      entry.timer.unref?.();
    };
    void once();
  }

  // A console started with --sign takes up the checks a stopped one left (never read without --sign).
  if (deps.sign === true) {
    for (const env of deps.envs()) {
      let raw: string;
      try {
        raw = readFileSync(unsureFile(env), 'utf8');
      } catch {
        continue;
      }
      let check: PendingCheck | null = null;
      try {
        check = parsePendingCheck(JSON.parse(raw), env);
      } catch {
        check = null;
      }
      if (check) {
        echo(`deploy console: an unclear send on ${env} is still being checked (${check.hash ?? 'no hash'}): Propose, Approve and Execute wait for it.`);
        watchUnsure(env, check, null);
      } else {
        unsure.set(env, { check: null, timer: null, inFlight: false, tries: 0, absentLooks: 0 });
        echo(`deploy console: .secrets/${env}/${UNSURE_FILE} is not a check this console can read: Propose, Approve and Execute stay off on ${env}. See where things stand (corepack pnpm contract:prepare ${env}), then remove that file.`);
      }
    }
  }

  return {
    state: (env) => {
      const r = active?.env === env ? active : (last.get(env) ?? null);
      return { token: actionToken, run: r ? view(r) : null, busy: active?.env ?? null, sign: deps.sign === true, unsure: unsure.has(env) };
    },

    start: (body, token) => {
      if (!tokenMatches(token, actionToken)) return refuse(403, 'reload the page and try again');
      const b = obj(body);
      const env = b.env;
      if (typeof env !== 'string' || !deps.envs().includes(env)) return refuse(400, 'unknown env');
      if (!(RUN_KINDS as readonly unknown[]).includes(b.kind)) return refuse(400, 'unknown action');
      const kind = b.kind as RunKind;
      if (kind === 'resume' ? !isStep(b.from) : b.from !== undefined) return refuse(400, 'unknown step');
      // Resume only from the step the latest deploy offers (never after a strict stop: that is finished in a terminal).
      // The step run is the server's own; the page's only has to be the same.
      const offer = kind === 'resume' ? deps.next(env) : null;
      if (offer && (offer.resume === null || offer.resume !== b.from)) return refuse(409, 'that step is not one to resume from now: reload the page');
      return begin(kind, env, offer?.resume ?? null, offer?.expect ?? null);
    },

    startRelease: (kind, body, token) => {
      if (!tokenMatches(token, actionToken)) return refuse(403, 'reload the page and try again');
      if (!isReleaseKind(kind)) return refuse(400, 'unknown action');
      const b = obj(body);
      const env = b.env;
      if (typeof env !== 'string' || !deps.envs().includes(env)) return refuse(400, 'unknown env');
      // The env is all it takes: no flag or argument from the page.
      if (Object.keys(b).some((k) => k !== 'env')) return refuse(400, 'send the env only');
      return begin(kind, env, null, null);
    },

    startContract: (kind, body, token) => {
      if (!tokenMatches(token, actionToken)) return refuse(403, 'reload the page and try again');
      if (!isContractKind(kind)) return refuse(400, 'unknown action');
      const b = obj(body);
      const env = b.env;
      if (typeof env !== 'string' || !deps.envs().includes(env)) return refuse(400, 'unknown env');
      // The env is all it takes: no flag, step or member from the page.
      if (Object.keys(b).some((k) => k !== 'env')) return refuse(400, 'send the env only');
      return begin(kind, env, null, null);
    },

    startSigning: (kind, body, token) => {
      if (!tokenMatches(token, actionToken)) return refuse(403, 'reload the page and try again');
      if (!isSignKind(kind)) return refuse(400, 'unknown action');
      // Off unless started with --sign: nothing below runs, so no key path is touched.
      if (deps.sign !== true) return refuse(409, SIGN_OFF);
      const b = obj(body);
      const env = b.env;
      if (typeof env !== 'string' || !deps.envs().includes(env)) return refuse(400, 'unknown env');
      // The env, the member (Propose, Approve) and the proposal (Approve): nothing else from the page.
      const fields = kind === 'contract-execute' ? ['env'] : kind === 'contract-propose' ? ['env', 'member'] : ['env', 'member', 'proposal'];
      if (Object.keys(b).some((k) => !fields.includes(k)) || fields.some((k) => !(k in b))) return refuse(400, `send ${fields.join(', ')} only`);
      const gate = signGate(env, deps.signDeps?.readManifestText);
      if ('why' in gate) {
        echo(`deploy console: ${SANDBOX_ONLY} ${gate.why}`);
        return refuse(409, SANDBOX_ONLY);
      }
      const dirty = committedProblem(env, gate.text, deps.signDeps?.committedManifest);
      if (dirty) return refuse(409, dirty);
      const input: SignInput = {};
      if (kind !== 'contract-execute') {
        // A council member from the manifest: a key is never picked for the person, and nothing else is a member.
        if (typeof b.member !== 'string' || !gate.m.council!.members.includes(b.member)) return refuse(400, 'unknown council member');
        input.member = b.member;
      }
      if (kind === 'contract-approve') {
        // The proposal's number, which the step checks on both providers to be exactly this build's call.
        if (typeof b.proposal !== 'number' || !Number.isSafeInteger(b.proposal) || b.proposal < 0 || b.proposal >= 2 ** 31) return refuse(400, 'unknown proposal');
        input.proposal = b.proposal;
      }
      if (unsure.has(env)) return refuse(409, NOT_SURE);
      return begin(kind, env, null, null, input);
    },

    answer: (body, token) => {
      const b = obj(body);
      const r = active;
      if (!r || !tokenMatches(token, r.token)) return refuse(403, 'reload the page and try again');
      if (b.id !== r.id) return refuse(409, 'that deploy is not running');
      const q = r.question;
      if (!q || b.question !== q.id) return refuse(409, 'that question is not waiting any more');
      // The confirmation is bound to the plan the page showed: another code means the plan changed since.
      if (q.code !== null && b.code !== q.code) return refuse(409, 'the plan changed since you read it: read the new one');
      if (typeof b.answer !== 'string' || b.answer.length > 200) return refuse(400, 'type the answer');
      settle(r, b.answer);
      return { ok: true };
    },

    stop: (body, token) => {
      const b = obj(body);
      const r = active;
      if (!r || !tokenMatches(token, r.token)) return refuse(403, 'reload the page and try again');
      if (b.id !== r.id) return refuse(409, 'that deploy is not running');
      // A release step, Build and Check stop at any time: the reads refuse from now on, and the child's processes are ended.
      if (stopsAnyTime(r.kind)) {
        if (!r.stopping) {
          r.stopping = true;
          r.lines.push('deploy console: Stop pressed. Stopping…');
          echo(`deploy console: Stop pressed in the page: stopping ${isReleaseKind(r.kind) ? 'the release step' : 'the step'}.`);
          // At the SDK tag's question: no answer, nothing pushed.
          if (r.question) settle(r, '');
          r.abort?.();
        }
        return { ok: true };
      }
      if (!r.question) return refuse(409, 'it can be stopped here only at a question; Ctrl-C in the console\'s terminal stops it before its next step');
      settle(r, '');
      return { ok: true };
    },

    interrupt: () => {
      interrupted = true;
      for (const u of unsure.values()) if (u.timer) clearTimeout(u.timer);
      if (active) {
        settle(active, '');
        // The canary or the build is in its own process group: the terminal's Ctrl-C doesn't reach it.
        active.abort?.();
      }
    },

    busy: () => active !== null,

    idle: () => (active ? new Promise<void>((resolve) => waiters.push(resolve)) : Promise.resolve()),
  };
}

/** The deploy commands a console run must not overlap (each changes the env, or the record deploy:all reads). */
export const DEPLOY_COMMANDS: readonly string[] = ['deploy:all', 'deploy:env', 'deploy:prepare', 'deploy:migrate'];

/** A line of what to do after a lost run: text, a command to copy, or both. */
export interface RecoveryLine {
  text?: string;
  cmd?: string;
}

/** What the buttons offer after the env's latest deploy run (runs.ts latestDeploy). */
export interface NextActions {
  /** Resume from this step (deploy:env --strict --from), or null. */
  resume: string | null;
  /** Run the checks again. */
  checks: boolean;
  /** The latest deploy ended without a word: the line for the page (why no Resume, or under it) and what to do (./resume.ts). */
  lost?: { line: string; recovery: RecoveryLine[] };
  /** A lost run's resume: the commit and tree it ran, which deploy:env must find. Never sent to the page. */
  expect?: { head: string; tree: string };
}

/**
 * Resume is offered only for a deploy that failed at a step with a plain `deploy:env <env> --from <step>` resume, and
 * never for a strict stop: that one is finished in a terminal, where wrangler asks. The checks, after any deploy that
 * ended. A deploy that ended without a word (lost) gets its Resume from ./resume.ts (envNext), which reads its record.
 */
export function nextActions(latest: { command: string; status: string; env: string; resume: string | null; stop?: unknown } | null): NextActions {
  if (!latest || latest.status === 'running') return { resume: null, checks: false };
  const deploy = latest.command === 'deploy:all' || latest.command === 'deploy:env';
  const m = /^corepack pnpm deploy:env ([a-z0-9-]+) --from ([a-z-]+)(?: --strict)?$/u.exec(latest.resume ?? '');
  const resume = deploy && latest.status === 'fail' && !latest.stop && m && m[1] === latest.env && isStep(m[2]) ? m[2]! : null;
  return { resume, checks: deploy };
}
