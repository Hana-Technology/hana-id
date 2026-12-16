// The run record of a deploy (D1086): what `deploy:all` and `deploy:env` did, as data, kept on the deploying machine.
// The same record, events only (no run folder, no text), for `deploy:prepare`, `deploy:migrate` and the contract
// upgrade's five steps (`contract:prepare` … `contract:verify`, D1093).
//
//   .secrets/<env>/runs/<run id>.jsonl   one event per line: the run's start, each leg and step with its verdict and
//                                        time, the deploy tag, the run's end (the resume command it printed)
//   .secrets/<env>/runs/<run id>/        the run's text (run.log: the lines the terminal showed), each step's log
//                                        (NN-<step>.log, as deploy:env always wrote them) and summary.txt
//
// The folders are 0700 and the files 0600, as everything under .secrets/. The deploy libraries say what they do through
// an optional `onEvent` in their deps (no behaviour change without one); the CLIs hand it a recorder from this file.
// The deploy console (apps/deploy-console) reads these files and shows them; it never writes them.
//
// An event never carries a command's output, an env value, a key or the confirmation code: only step ids, verdicts,
// times and short reasons (a verdict's own sentence, which can quote one line a command printed). Every string is
// passed through `redact` before it is written, so a key, a token, a database URL or a password in a URL that ends up
// in such a sentence is cut out (defence in depth: the libraries already show only names, never values). Writing the
// record never stops a deploy: a failure is said once on stderr and the run goes on without it.
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, constants as fsConstants, fchmodSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, readdirSync, rmSync, unlinkSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureSecretDir, DIR_MODE, FILE_MODE, secretsDir } from './secrets.ts';

/** The commands that write a run record. */
export const RUN_COMMANDS = ['deploy:all', 'deploy:env', 'deploy:prepare', 'deploy:migrate', 'contract:prepare', 'contract:propose', 'contract:approve', 'contract:execute', 'contract:verify'] as const;
export type RunCommand = (typeof RUN_COMMANDS)[number];
/** The contract upgrade's steps (lib/contract-upgrade.ts STEPS): their runs are linked by build and proposal (D1093). */
export const CONTRACT_COMMANDS = ['contract:prepare', 'contract:propose', 'contract:approve', 'contract:execute', 'contract:verify'] as const;
export type ContractCommand = (typeof CONTRACT_COMMANDS)[number];
export const isContractCommand = (c: string): c is ContractCommand => (CONTRACT_COMMANDS as readonly string[]).includes(c);
/**
 * The kept runs are counted per group (D1093): the full deploys (deploy:all, deploy:env), the step-by-step ones
 * (deploy:prepare, deploy:migrate), and the contract upgrade's steps. Prepares run often: they never push out a deploy.
 */
export type RunGroup = 'deploy' | 'deploy-step' | 'contract';
export const runGroup = (command: string): RunGroup =>
  /^contract[:-]/u.test(command) ? 'contract' : /^deploy[:-](?:prepare|migrate)(?![a-z])/u.test(command) ? 'deploy-step' : 'deploy';
/** deploy:all's own legs; deploy:env's steps follow inside `workers`. */
export const LEGS = ['install', 'prepare', 'confirm', 'migrate', 'workers'] as const;
export type Leg = (typeof LEGS)[number];
/**
 * Step kinds: deploy:env's (lib/deploy-env.ts StepKind), then read (a read of a database, wrangler or the chain), apply
 * (deploy:migrate's change of one database), build (contract:prepare's build) and send (a contract step's one
 * transaction).
 */
export const STEP_KINDS = ['prep', 'gen', 'preflight', 'deploy', 'check', 'read', 'apply', 'build', 'send'] as const;
export type RunStepKind = (typeof STEP_KINDS)[number];
export type PartVerdict = 'pass' | 'fail' | 'skip';
/**
 * How a run ended: pass (deployed and checked), fail (something ran and a step failed), refused (stopped before
 * anything changed: a check before the run), stopped (the person's answer was not the one asked for), code-printed
 * (deploy:all without a terminal: the summary and a code, nothing changed), error (the command threw).
 */
export const RUN_VERDICTS = ['pass', 'fail', 'refused', 'stopped', 'code-printed', 'error'] as const;
export type RunVerdict = (typeof RUN_VERDICTS)[number];

export type RunEvent =
  | { type: 'run-started'; command: RunCommand; env: string; head: string | null; flags: string[] }
  | { type: 'leg-started'; leg: Leg }
  | { type: 'leg-ended'; leg: Leg; verdict: PartVerdict; why?: string }
  | { type: 'step-started'; step: string; kind: RunStepKind; title: string }
  | { type: 'step-ended'; step: string; kind: RunStepKind; verdict: PartVerdict; ms: number; why?: string; log?: string }
  /** The run waits for the person in the terminal: deploy:all's code (or the env name), deploy:env's env name. */
  | { type: 'waiting'; for: 'confirm' | 'env-name' }
  | { type: 'tag'; tag: string | null; pushed: boolean; why?: string }
  /**
   * The contract upgrade a contract step works on (D1093): the build's code hash, the council's proposal when the step
   * knows it (contract:approve's --proposal, the id contract:propose made), the member who signs, the layout version
   * after it. Public values only: never a key, a signature or a transaction.
   */
  | { type: 'upgrade'; codeHash: string; proposal?: number; member?: string; layout?: number }
  | {
      type: 'run-ended';
      verdict: RunVerdict;
      exit: number;
      failedAt?: string;
      why?: string;
      /** The command the run printed to go on from where it stopped. */
      resume?: string;
      /** The deploy (or deploy:migrate's apply) steps this run finished, and the one that may be partly out. */
      deployed?: string[];
      partly?: string | null;
      /** What the env ran before (deploy-check --skip-head's build id), when read. */
      rollback?: string | null;
    };

/** An event as written: the event, its time, and on run-started the process id (the console tells a dead run by it). */
export type RecordedEvent = RunEvent & { at: string; pid?: number };

/** `onEvent` in the deploy libraries' deps. */
export type OnEvent = (e: RunEvent) => void;

/**
 * The libraries' one way to call `onEvent`: a hook that throws is said once on stderr and never stops the deploy
 * (PR 441's review, L6).
 */
export function safeOnEvent(f: OnEvent | undefined, warn: (line: string) => void = (l) => process.stderr.write(`${l}\n`)): OnEvent {
  if (!f) return () => undefined;
  let said = false;
  return (e) => {
    const failed = (err: unknown): void => {
      if (!said) warn(`deploy run record: the event hook failed (${redact((err as Error)?.message ?? String(err))}); the run goes on without it`);
      said = true;
    };
    try {
      // A hook typed to return nothing may still be async: its rejection is caught too, never left unhandled.
      const r: unknown = f(e);
      if (r !== null && typeof r === 'object' && typeof (r as PromiseLike<unknown>).then === 'function') (r as PromiseLike<unknown>).then(undefined, failed);
    } catch (err) {
      failed(err);
    }
  };
}

/**
 * A run's events, for the commands whose library opens its own record (deploy:prepare, deploy:migrate, the contract
 * steps: D1093): nothing before `start` (once the env is known to be a testnet env, as deploy:all's record: PR 441's
 * review, L5), one end only, and a hook that throws is said once and never stops the command (safeOnEvent).
 */
export interface RunEvents {
  emit: OnEvent;
  start: (e: Extract<RunEvent, { type: 'run-started' }>) => void;
  end: (e: Omit<Extract<RunEvent, { type: 'run-ended' }>, 'type'>) => void;
  /** Starts a step; the function it returns ends it (once) with its verdict and, on a fail or skip, why. */
  step: (id: string, kind: RunStepKind, title: string) => (verdict: 'pass' | 'fail' | 'skip', why?: string) => void;
  /** Whether the run ended (an end was given). */
  ended: () => boolean;
}

export function runEvents(onEvent: OnEvent | undefined, now: () => number = Date.now): RunEvents {
  const raw = safeOnEvent(onEvent);
  let started = false;
  let ended = false;
  const emit: OnEvent = (e) => {
    if (!started || ended || e.type === 'run-started') return;
    if (e.type === 'run-ended') ended = true;
    raw(e);
  };
  return {
    emit,
    start: (e) => {
      if (started) return;
      started = true;
      raw(e);
    },
    end: (e) => emit({ type: 'run-ended', ...e }),
    step: (id, kind, title) => {
      const t0 = now();
      emit({ type: 'step-started', step: id, kind, title });
      let done = false;
      return (verdict, why) => {
        if (done) return;
        done = true;
        emit({ type: 'step-ended', step: id, kind, verdict, ms: Math.max(0, now() - t0), ...(why ? { why } : {}) });
      };
    },
    ended: () => ended,
  };
}

// ---- redaction ----

const REDACTED = '[redacted]';

/** The names that say a value is secret, in `name=value`, `"name": "value"`, `name: value` and `--name value`. */
const SECRET_NAME = String.raw`[\w-]*(?:secret|token|passw(?:or)?d|passphrase|pwd|api[_-]?key|apikey|auth[_-]?key|private[_-]?key|access[_-]?key|signing[_-]?key|credential|cookie|mnemonic|seed[_-]?phrase|kek|salt|dsn)[\w-]*`;
/** Prefixes of service tokens: Neon (`npg_`, `napi_`), GitHub, GitLab, Slack, Stripe-like secret keys, SendGrid. */
const TOKEN_PREFIXES = /\b(?:npg|napi|ghp|gho|ghu|ghs|ghr|github_pat|glpat|sk_live|rk_live|sk)_[A-Za-z0-9_]{8,}|\bxox[abprs]-[A-Za-z0-9-]{8,}|\bSG\.[\w-]{16,}\.[\w-]{16,}/gu;

/**
 * Cuts secrets out of a line, erring toward cutting (PR 441's review, M2): PEM private keys, NEAR keys (`ed25519:…`,
 * `secp256k1:…`), JWTs, service tokens by prefix (`npg_`, `ghp_`, …), an `Authorization` header's value and any
 * `Bearer` or `Basic` credential, any database URL (postgres, mysql, redis, mongodb: Neon's URL carries its password),
 * the user part of any URL (`https://token@host`, `https://user:pass@host`) and any `user:pass@host`, `0x` + 64 hex (an
 * EVM key), hex of 32 characters or more except a 40-character git hash, a value named secret, token, password, key
 * and the like (`name=value`, JSON's `"name": "value"`, `--name value`), a run of 12 or more lowercase words of 3 to 8
 * letters (a seed phrase), and any other run of 32 or more base64-like characters unless `keepLong` says it is a name.
 * NEAR code hashes and public keys (base58, 43 or 44 characters) and run ids are kept: they are public and the
 * reasons need them.
 */
export function redact(line: string): string {
  return line
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu, `${REDACTED} (private key)`)
    .replace(/\b(ed25519|secp256k1):[1-9A-HJ-NP-Za-km-z]{20,}/gu, `$1:${REDACTED}`)
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/gu, `${REDACTED} (token)`)
    .replace(TOKEN_PREFIXES, REDACTED)
    .replace(/\b((?:proxy-)?authorization)(["']?\s*[:=]\s*)["']?(?:(?:basic|bearer|token|digest|negotiate|bot)\s+)?[^\s"',;]+["']?/giu, `$1$2${REDACTED}`)
    .replace(/\b(bearer)\s+[\w.~+/=-]{6,}/giu, `$1 ${REDACTED}`)
    .replace(/\b(basic)\s+(?=[A-Za-z0-9+/]*[0-9+/=])[A-Za-z0-9+/]{6,}={0,2}/giu, `$1 ${REDACTED}`)
    .replace(/\b(postgres(?:ql)?|mysql|redis|rediss|mongodb(?:\+srv)?):\/\/\S+/giu, `$1://${REDACTED}`)
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@?#]+@/giu, `$1${REDACTED}@`)
    .replace(/(^|[\s"'(=,])([\w.%+-]+):[^\s/@:"']{3,}@(?=[\w-]+(?:\.[\w-]+)+)/gu, `$1$2:${REDACTED}@`)
    .replace(/\b0x[0-9a-fA-F]{64}\b/gu, `0x${REDACTED}`)
    .replace(/\b[0-9a-fA-F]{32,}\b/gu, (h) => (h.length === 40 ? h : REDACTED))
    .replace(new RegExp(String.raw`(--?${SECRET_NAME})(\s+|=)(?!-)("[^"]*"|'[^']*'|\S+)`, 'giu'), `$1$2${REDACTED}`)
    .replace(new RegExp(String.raw`\b(${SECRET_NAME})(["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)`, 'giu'), `$1$2${REDACTED}`)
    .replace(/\b[a-z]{3,8}(?: [a-z]{3,8}){11,}\b/gu, `${REDACTED} (words)`)
    .replace(/[A-Za-z0-9_+/=-]{32,}/gu, (s) => (keepLong(s) ? s : REDACTED));
}

/**
 * A long run `redact` keeps: a 40-character git hash, base58 of 43 or 44 (NEAR code hashes and public keys), a UUID
 * (a Worker version), one with no digit or no letter, or a path or name whose every part (between `-`, `_`, `/`, `.`,
 * `+`, `=`) reads as a word: lowercase letters, digits, a capitalised word, a time stamp like 20261216T140212Z, letters
 * and digits in at most three changes (`base64url`, `ed25519`, `secp256k1`), and at most one other short part (a run id's 6
 * random hex). A token's parts change between letters and digits all the time, so they are not kept.
 */
function keepLong(s: string): boolean {
  if (/^[0-9a-f]{40}$/iu.test(s)) return true;
  if (/^[1-9A-HJ-NP-Za-km-z]{43,44}$/u.test(s)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(s)) return true;
  if (!/[0-9]/u.test(s) || !/[A-Za-z]/u.test(s)) return true;
  const parts = s.split(/[-_/.+=]/u).filter(Boolean);
  if (parts.length < 2) return false;
  let odd = 0;
  for (const p of parts) {
    if (/^[a-z]{1,24}$/u.test(p) || /^\d{1,24}$/u.test(p) || /^[A-Z][a-z]+$/u.test(p) || /^\d{8}T\d{6}Z$/u.test(p)) continue;
    if (/^[a-z0-9]{1,16}$/u.test(p) && (p.match(/[a-z]+|\d+/gu) ?? []).length <= 4) continue;
    if (/^[a-z0-9]{1,6}$/u.test(p) && odd++ === 0) continue;
    return false;
  }
  return true;
}

/** The most a string in an event keeps (after redaction). */
export const EVENT_TEXT_MAX = 600;
const text = (v: unknown): string | undefined => (typeof v === 'string' ? redact(v).slice(0, EVENT_TEXT_MAX) : undefined);
const name = (v: unknown, re: RegExp): string | undefined => (typeof v === 'string' && re.test(v) ? v : undefined);
const STEP_ID = /^[a-z0-9-]{1,40}$/u;
const LOG_NAME = /^\d{2}-[a-z0-9-]{1,40}\.log$/u;
const HEAD = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;
const ENV = /^[a-z0-9-]{1,40}$/u;
const TAG = /^[a-z0-9-]{1,60}$/u;
/** A NEAR code hash (base58 of 32 bytes). */
const CODE_HASH = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;
/** A NEAR account id (2 to 64 characters, lowercase parts joined by `-`, `_` or `.`). */
const ACCOUNT = /^(?=.{2,64}$)[a-z0-9]+(?:[-_.][a-z0-9]+)*$/u;
const uint = (v: unknown, max: number): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined);
const pick = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (list.includes(v as T) ? (v as T) : undefined);
const opt = <K extends string, V>(k: K, v: V | undefined): { [P in K]?: V } => (v === undefined ? {} : ({ [k]: v } as { [P in K]?: V }));

/**
 * The event as it may be written: only the fields its type has, each checked (ids against their patterns, every
 * string redacted and cut, lists bounded); null for an event that isn't one. What the libraries emit already fits;
 * this is what keeps a mistake there from writing anything else.
 */
export function sanitizeEvent(e: unknown): RunEvent | null {
  const r = (e ?? {}) as Record<string, unknown>;
  switch (r.type) {
    case 'run-started': {
      const command = pick(r.command, RUN_COMMANDS);
      const env = name(r.env, ENV);
      if (!command || !env) return null;
      const flags = Array.isArray(r.flags) ? r.flags.filter((f): f is string => typeof f === 'string').slice(0, 12).map((f) => redact(f).slice(0, 80)) : [];
      return { type: 'run-started', command, env, head: name(r.head, HEAD) ?? null, flags };
    }
    case 'leg-started':
    case 'leg-ended': {
      const leg = pick(r.leg, LEGS);
      if (!leg) return null;
      if (r.type === 'leg-started') return { type: 'leg-started', leg };
      const verdict = pick(r.verdict, ['pass', 'fail', 'skip'] as const);
      return verdict ? { type: 'leg-ended', leg, verdict, ...opt('why', text(r.why)) } : null;
    }
    case 'step-started': {
      const step = name(r.step, STEP_ID);
      const kind = pick(r.kind, STEP_KINDS);
      return step && kind ? { type: 'step-started', step, kind, title: text(r.title)?.slice(0, 120) ?? step } : null;
    }
    case 'step-ended': {
      const step = name(r.step, STEP_ID);
      const kind = pick(r.kind, STEP_KINDS);
      const verdict = pick(r.verdict, ['pass', 'fail', 'skip'] as const);
      if (!step || !kind || !verdict) return null;
      const ms = typeof r.ms === 'number' && Number.isFinite(r.ms) && r.ms >= 0 ? Math.round(r.ms) : 0;
      return { type: 'step-ended', step, kind, verdict, ms, ...opt('why', text(r.why)), ...opt('log', name(r.log, LOG_NAME)) };
    }
    case 'waiting': {
      const f = pick(r.for, ['confirm', 'env-name'] as const);
      return f ? { type: 'waiting', for: f } : null;
    }
    case 'tag':
      return { type: 'tag', tag: name(r.tag, TAG) ?? null, pushed: r.pushed === true, ...opt('why', text(r.why)) };
    case 'upgrade': {
      const codeHash = name(r.codeHash, CODE_HASH);
      if (!codeHash) return null;
      return { type: 'upgrade', codeHash, ...opt('proposal', uint(r.proposal, 2 ** 31)), ...opt('member', name(r.member, ACCOUNT)), ...opt('layout', uint(r.layout, 10_000)) };
    }
    case 'run-ended': {
      const verdict = pick(r.verdict, RUN_VERDICTS);
      if (!verdict) return null;
      const exit = typeof r.exit === 'number' && Number.isInteger(r.exit) ? r.exit : 1;
      const deployed = Array.isArray(r.deployed) ? r.deployed.filter((s): s is string => typeof s === 'string' && STEP_ID.test(s)).slice(0, 30) : undefined;
      return {
        type: 'run-ended',
        verdict,
        exit,
        ...opt('failedAt', name(r.failedAt, STEP_ID)),
        ...opt('why', text(r.why)),
        ...opt('resume', text(r.resume)),
        ...opt('deployed', deployed),
        ...(r.partly === null || typeof r.partly === 'string' ? { partly: name(r.partly, STEP_ID) ?? null } : {}),
        ...(r.rollback === null || typeof r.rollback === 'string' ? { rollback: typeof r.rollback === 'string' ? (text(r.rollback)?.slice(0, 40) ?? null) : null } : {}),
      };
    }
    default:
      return null;
  }
}

// ---- where the records are ----

export const RUNS_DIR = 'runs';
/** A run id: its start time (UTC), the command, 6 random hex characters. */
export const RUN_ID_RE = /^\d{8}T\d{6}Z-(?:deploy-(?:all|env|prepare|migrate)|contract-(?:prepare|propose|approve|execute|verify))-[0-9a-f]{6}$/u;
/** The group of a run id (its command). */
const idGroup = (id: string): RunGroup => runGroup(id.slice(17));
export const RUN_LOG = 'run.log';

/** .secrets/<env>/runs (the env name is checked: secretsDir refuses a path trick). */
export const runsDir = (env: string, root?: string): string => join(secretsDir(env, root), RUNS_DIR);

/** A new run id. */
export function newRunId(command: RunCommand, nowMs: number, random: () => string = () => randomBytes(3).toString('hex')): string {
  const d = new Date(nowMs).toISOString(); // 2026-12-16T14:02:12.345Z
  const stamp = `${d.slice(0, 4)}${d.slice(5, 7)}${d.slice(8, 10)}T${d.slice(11, 13)}${d.slice(14, 16)}${d.slice(17, 19)}Z`;
  const id = `${stamp}-${command.replace(':', '-')}-${random()}`;
  if (!RUN_ID_RE.test(id)) throw new Error(`not a run id: ${id}`);
  return id;
}

/** Throws unless `d` is a real folder (not a link to one: PR 441's review, L8). */
function assertPlainDir(d: string): void {
  const st = lstatSync(d);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${d} is ${st.isSymbolicLink() ? 'a link' : 'not a folder'}: refused`);
}

/** Makes `d` (0700) when absent; refuses a link or a file in its place. */
function ensurePlainDir(d: string): void {
  if (!lstatOrNull(d)) mkdirSync(d, { mode: DIR_MODE });
  assertPlainDir(d);
  chmodSync(d, DIR_MODE);
}

const lstatOrNull = (p: string) => {
  try {
    return lstatSync(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
};

/** Makes a folder for run records: .secrets/<env> and its runs/ (0700), and below it `sub` (0700). No link followed. */
function ensureRunDir(env: string, root: string | undefined, sub?: string): string {
  ensureSecretDir(secretsDir(env, root));
  const dir = runsDir(env, root);
  ensurePlainDir(dir);
  if (sub === undefined) return dir;
  const d = join(dir, sub);
  ensurePlainDir(d);
  return d;
}

/** A run's log folder, made 0700: deploy:env's default when no recorder gives one. */
export function runLogDir(env: string, id: string, root?: string): string {
  if (!RUN_ID_RE.test(id)) throw new Error(`not a run id: ${id}`);
  return ensureRunDir(env, root, id);
}

/** Appends to a 0600 file, never through a link (O_NOFOLLOW) and only to a regular file. */
function appendPrivate(file: string, data: string): void {
  const fd = openSync(file, fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_NOFOLLOW, FILE_MODE);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${file} is not a file: refused`);
    fchmodSync(fd, FILE_MODE);
    writeSync(fd, data);
  } finally {
    closeSync(fd);
  }
}

/**
 * A private folder in the system temp directory for a run's logs when .secrets/<env>/runs can't be used: a deploy
 * never stops over its record (PR 441's review, M1). mkdtemp makes it 0700.
 */
export function fallbackLogDir(env: string, why: string, warn: (line: string) => void = stderrLine): string {
  const d = mkdtempSync(join(tmpdir(), `hana-deploy-${ENV.test(env) ? env : 'run'}-`));
  warn(`deploy run record: could not use .secrets/${ENV.test(env) ? env : '<env>'}/runs (${redact(why)}); the run goes on without its record, and this run's logs are in ${d}`);
  return d;
}

/** `get()`'s folder, or the temp fallback when it throws. */
export function resolveLogDir(env: string, get: () => string, warn: (line: string) => void = stderrLine): string {
  try {
    return get();
  } catch (e) {
    return fallbackLogDir(env, (e as Error)?.message ?? String(e), warn);
  }
}

const stderrLine = (l: string) => {
  process.stderr.write(`${l}\n`);
};

/**
 * How many runs of an env are kept, per group (the full deploys; deploy:prepare and deploy:migrate; the contract
 * upgrade's steps: D1093): older run folders and records go when a new run starts (PR 441's review, L3).
 */
export const KEEP_RUNS = 30;

/**
 * Deletes the env's runs past the newest `keep` of `current`'s group (by id: their start time), never `current`: a run
 * of one group never removes the other's, so a day of deploys keeps the last upgrade's steps (D1093). Only names that
 * are run ids (the record and its folder); a link is never followed or removed. Returns the ids removed.
 */
export function pruneRuns(env: string, current: string, o: { root?: string; keep?: number } = {}): string[] {
  const dir = runsDir(env, o.root);
  if (!lstatOrNull(dir)) return [];
  assertPlainDir(dir);
  const group = idGroup(current);
  const ids = new Set<string>();
  for (const f of readdirSync(dir)) {
    const id = f.endsWith('.jsonl') ? f.slice(0, -'.jsonl'.length) : f;
    if (RUN_ID_RE.test(id) && idGroup(id) === group) ids.add(id);
  }
  const sorted = [...ids].sort().reverse();
  const keep = new Set(sorted.slice(0, o.keep ?? KEEP_RUNS));
  keep.add(current);
  const removed: string[] = [];
  for (const id of sorted) {
    if (keep.has(id)) continue;
    const record = join(dir, `${id}.jsonl`);
    const folder = join(dir, id);
    let did = false;
    const r = lstatOrNull(record);
    if (r?.isFile()) {
      unlinkSync(record);
      did = true;
    }
    const f = lstatOrNull(folder);
    // rmSync removes links inside the folder as links; it never follows one.
    if (f?.isDirectory() && !f.isSymbolicLink()) {
      rmSync(folder, { recursive: true, force: true });
      did = true;
    }
    if (did) removed.push(id);
  }
  return removed;
}

// ---- writing ----

export interface Recorder {
  /** The libraries' onEvent: the first event must be run-started (it names the env and opens the record). */
  onEvent: OnEvent;
  /** A line the terminal showed, for run.log (kept until the record is open). */
  log: (line: string) => void;
  /** The run's log folder (deploy:env's step logs and summary.txt): made with the record; a temp folder when it can't be. Never throws. */
  logDir: () => string;
  /** The run's id once open, else null. */
  id: () => string | null;
}

export interface RecorderOptions {
  /** The folder holding .secrets/ (default: the repository root). */
  root?: string;
  now?: () => number;
  pid?: number;
  random?: () => string;
  /** Where a write failure is said (once). */
  warn?: (line: string) => void;
  /** How many runs are kept (default KEEP_RUNS). */
  keep?: number;
  /**
   * false: the record's events only, with no run folder (deploy:prepare, deploy:migrate and the contract steps, D1093):
   * `log` keeps nothing, and a record that can't be written makes no temp folder either. Default true.
   */
  folder?: boolean;
}

/**
 * A recorder for one run of `command`. Nothing is written before its run-started event, which makes the run's folder
 * at once (before anything changes the env) and prunes runs past KEEP_RUNS. Nothing it does throws: a folder it can't
 * use is said once on stderr, the run goes on without its record, and `logDir` gives a temp folder instead.
 */
export function createRecorder(command: RunCommand, o: RecorderOptions = {}): Recorder {
  const folder = o.folder !== false;
  const now = o.now ?? Date.now;
  const warn = o.warn ?? stderrLine;
  let env: string | null = null;
  let id: string | null = null;
  let dir: string | null = null;
  let broken = false;
  const pending: string[] = [];
  const fail = (e: unknown) => {
    if (!broken) warn(`deploy run record: could not write under .secrets/<env>/runs (${redact((e as Error)?.message ?? String(e))}); the run goes on without its record`);
    broken = true;
  };
  const eventsFile = () => join(runsDir(env!, o.root), `${id}.jsonl`);
  const logFile = () => join(dir!, RUN_LOG);
  const write = (e: RunEvent, extra: Partial<RecordedEvent> = {}) => {
    if (broken || id === null) return;
    try {
      appendPrivate(eventsFile(), `${JSON.stringify({ ...e, at: new Date(now()).toISOString(), ...extra })}\n`);
    } catch (err) {
      fail(err);
    }
  };
  return {
    onEvent: (raw) => {
      try {
        const e = sanitizeEvent(raw);
        if (!e || broken) return;
        if (e.type === 'run-started') {
          if (id !== null) return; // one run per recorder
          env = e.env;
          try {
            id = newRunId(command, now(), o.random);
            if (folder) dir = ensureRunDir(env, o.root, id);
            else ensureRunDir(env, o.root);
          } catch (err) {
            broken = true;
            if (folder) dir = fallbackLogDir(env, (err as Error)?.message ?? String(err), warn);
            else warn(`deploy run record: could not use .secrets/${env}/runs (${redact((err as Error)?.message ?? String(err))}); the run goes on without its record`);
            return;
          }
          try {
            pruneRuns(env, id, { ...(o.root ? { root: o.root } : {}), ...(o.keep !== undefined ? { keep: o.keep } : {}) });
          } catch (err) {
            warn(`deploy run record: could not remove old runs (${redact((err as Error)?.message ?? String(err))}); this run goes on`);
          }
          write(e, { pid: o.pid ?? process.pid });
          if (folder && pending.length) {
            try {
              appendPrivate(logFile(), pending.map((l) => `${redact(l)}\n`).join(''));
            } catch (err) {
              fail(err);
            }
            pending.length = 0;
          }
          return;
        }
        write(e);
      } catch (err) {
        fail(err);
      }
    },
    log: (line) => {
      if (broken || !folder) return;
      if (id === null) {
        if (pending.length < 200) pending.push(line);
        return;
      }
      try {
        appendPrivate(logFile(), `${redact(line)}\n`);
      } catch (err) {
        fail(err);
      }
    },
    logDir: () => {
      if (dir === null) dir = fallbackLogDir(env ?? 'run', 'the run record was not open (no run-started event)', warn);
      return dir;
    },
    id: () => (broken ? null : id),
  };
}

// ---- reading (the deploy console) ----

/** The most of one record read (a run writes a few hundred lines). */
export const RECORD_MAX_BYTES = 4 * 1024 * 1024;

export interface RunFile {
  id: string;
  file: string;
  mtimeMs: number;
}

/** The env's run records, newest first (by id: the start time), at most `limit`. Only names that are run ids. */
export function listRuns(env: string, o: { root?: string; limit?: number } = {}): RunFile[] {
  const dir = runsDir(env, o.root);
  if (!lstatOrNull(dir)) return [];
  assertPlainDir(dir);
  const out: RunFile[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.jsonl')) continue;
    const id = f.slice(0, -'.jsonl'.length);
    if (!RUN_ID_RE.test(id)) continue;
    const file = join(dir, f);
    try {
      const st = lstatSync(file);
      if (st.isFile()) out.push({ id, file, mtimeMs: st.mtimeMs });
    } catch {
      // gone meanwhile
    }
  }
  return out.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)).slice(0, o.limit ?? 50);
}

/** A record's events (each sanitized again on the way in), and how many lines were not events. */
export function readRunEvents(file: string, maxBytes = RECORD_MAX_BYTES): { events: RecordedEvent[]; bad: number; truncated: boolean } {
  const { text: raw, truncated } = readHead(file, maxBytes);
  const events: RecordedEvent[] = [];
  let bad = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      bad++;
      continue;
    }
    const e = sanitizeEvent(v);
    const at = (v as { at?: unknown }).at;
    if (!e || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) {
      bad++;
      continue;
    }
    const pid = (v as { pid?: unknown }).pid;
    events.push({ ...e, at, ...(e.type === 'run-started' && typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? { pid } : {}) });
  }
  return { events, bad, truncated };
}

/** Opens a regular file for reading, never through a link (O_NOFOLLOW). */
function openPlain(file: string): number {
  const fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  if (!fstatSync(fd).isFile()) {
    closeSync(fd);
    throw new Error(`${file} is not a file: refused`);
  }
  return fd;
}

function readHead(file: string, bytes: number): { text: string; truncated: boolean } {
  const fd = openPlain(file);
  try {
    const size = fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(bytes, size));
    readSync(fd, buf, 0, buf.length, 0);
    return { text: buf.toString('utf8'), truncated: size > bytes };
  } finally {
    closeSync(fd);
  }
}

/**
 * The last `bytes` of a file, from the start of a line: when the window begins inside one, that partial line is
 * dropped (it could be the end of a secret cut in half, which redact would not know: PR 441's review, M2). Never
 * through a link.
 */
export function readTail(file: string, bytes: number): string {
  const fd = openPlain(file);
  try {
    const size = fstatSync(fd).size;
    if (size <= bytes) {
      const all = Buffer.alloc(size);
      readSync(fd, all, 0, size, 0);
      return all.toString('utf8');
    }
    // One byte more, before the window: a newline there means the window starts a line.
    const buf = Buffer.alloc(bytes + 1);
    readSync(fd, buf, 0, bytes + 1, size - bytes - 1);
    const text = buf.toString('utf8');
    const nl = text.indexOf('\n');
    return nl < 0 ? '' : text.slice(nl + 1);
  } finally {
    closeSync(fd);
  }
}

/** Where a run's step log is: only a run id and a step log name the record gave (no other path is built). */
export function stepLogPath(env: string, id: string, log: string, root?: string): string {
  if (!RUN_ID_RE.test(id)) throw new Error('not a run id');
  if (!LOG_NAME.test(log)) throw new Error('not a step log name');
  const runs = runsDir(env, root);
  for (const d of [runs, join(runs, id)]) {
    const st = lstatOrNull(d);
    if (st && (st.isSymbolicLink() || !st.isDirectory())) throw new Error(`${d} is ${st.isSymbolicLink() ? 'a link' : 'not a folder'}: refused`);
  }
  return join(runs, id, log);
}
