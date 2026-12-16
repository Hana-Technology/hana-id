// The run record of a deploy (D1086): what `deploy:all` and `deploy:env` did, as data, kept on the deploying machine.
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
import { appendFileSync, chmodSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, readSync, statSync, fstatSync } from 'node:fs';
import { join } from 'node:path';
import { ensureSecretDir, DIR_MODE, FILE_MODE, secretsDir } from './secrets.ts';

/** The commands that write a run record. */
export const RUN_COMMANDS = ['deploy:all', 'deploy:env'] as const;
export type RunCommand = (typeof RUN_COMMANDS)[number];
/** deploy:all's own legs; deploy:env's steps follow inside `workers`. */
export const LEGS = ['install', 'prepare', 'confirm', 'migrate', 'workers'] as const;
export type Leg = (typeof LEGS)[number];
/** deploy:env's step kinds (lib/deploy-env.ts StepKind). */
export const STEP_KINDS = ['prep', 'gen', 'preflight', 'deploy', 'check'] as const;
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
  | {
      type: 'run-ended';
      verdict: RunVerdict;
      exit: number;
      failedAt?: string;
      why?: string;
      /** The command the run printed to go on from where it stopped. */
      resume?: string;
      /** The deploy steps this run finished, and the one that may be partly out. */
      deployed?: string[];
      partly?: string | null;
      /** What the env ran before (deploy-check --skip-head's build id), when read. */
      rollback?: string | null;
    };

/** An event as written: the event, its time, and on run-started the process id (the console tells a dead run by it). */
export type RecordedEvent = RunEvent & { at: string; pid?: number };

/** `onEvent` in the deploy libraries' deps. */
export type OnEvent = (e: RunEvent) => void;

// ---- redaction ----

const REDACTED = '[redacted]';

/**
 * Cuts secrets out of a line: NEAR keys (`ed25519:…`, `secp256k1:…`), PEM private keys, JWTs, `Bearer` tokens, any
 * database URL (postgres, mysql, redis, mongodb: Neon's URL carries its password), a user and password in any URL,
 * `0x` + 64 hex (an EVM key), 64 or more hex characters, a `key=value` whose name says secret, token, password or key,
 * and any other run of 32 or more base64-like characters that mixes letters and digits and is not plain hex (a
 * Cloudflare API token, a raw key). Git hashes (40 hex), NEAR code hashes and public keys (base58, 43 or 44
 * characters) are kept: they are public and the reasons need them.
 */
export function redact(line: string): string {
  return line
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu, `${REDACTED} (private key)`)
    .replace(/\b(ed25519|secp256k1):[1-9A-HJ-NP-Za-km-z]{20,}/gu, `$1:${REDACTED}`)
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/gu, `${REDACTED} (token)`)
    .replace(/\b(bearer)\s+[\w.~+/=-]{8,}/giu, `$1 ${REDACTED}`)
    .replace(/\b(postgres(?:ql)?|mysql|redis|rediss|mongodb(?:\+srv)?):\/\/\S+/giu, `$1://${REDACTED}`)
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/giu, `$1${REDACTED}@`)
    .replace(/\b0x[0-9a-fA-F]{64}\b/gu, `0x${REDACTED}`)
    .replace(/\b[0-9a-fA-F]{64,}\b/gu, REDACTED)
    .replace(/\b([\w-]*(?:secret|token|password|passwd|api[_-]?key|private[_-]?key)[\w-]*)(\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/giu, `$1$2${REDACTED}`)
    .replace(/[A-Za-z0-9_+/=-]{32,}/gu, (s) => (keepLong(s) ? s : REDACTED));
}

/**
 * A long run `redact` keeps: plain hex under 64 characters (git hashes), base58 of 43 or 44 (NEAR code hashes and
 * public keys), a UUID (a Worker version), one with no digit or no letter, or a path or name whose every part (between
 * `-`, `_`, `/`, `.`, `+`, `=`) is tame: lowercase letters and digits (at most 24), a capitalised word, or a time stamp
 * like 20261216T140212Z. A token's parts mix cases and digits, so they are not.
 */
function keepLong(s: string): boolean {
  if (/^[0-9a-fA-F]+$/u.test(s) && s.length < 64) return true;
  if (/^[1-9A-HJ-NP-Za-km-z]{43,44}$/u.test(s)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(s)) return true;
  if (!/[0-9]/u.test(s) || !/[A-Za-z]/u.test(s)) return true;
  const parts = s.split(/[-_/.+=]/u).filter(Boolean);
  return parts.length > 1 && parts.every((p) => /^[a-z0-9]{1,24}$/u.test(p) || /^[A-Z][a-z]+$/u.test(p) || /^\d{8}T\d{6}Z$/u.test(p));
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
export const RUN_ID_RE = /^\d{8}T\d{6}Z-(?:deploy-all|deploy-env)-[0-9a-f]{6}$/u;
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

/** Makes a folder for run records: .secrets/<env> and its runs/ (0700), and below it `sub` (0700). */
function ensureRunDir(env: string, root: string | undefined, sub?: string): string {
  ensureSecretDir(secretsDir(env, root));
  const dir = runsDir(env, root);
  ensureSecretDir(dir);
  if (sub === undefined) return dir;
  const d = join(dir, sub);
  if (!existsSync(d)) mkdirSync(d, { mode: DIR_MODE });
  chmodSync(d, DIR_MODE);
  return d;
}

/** A run's log folder, made 0700: deploy:env's default when no recorder gives one. */
export function runLogDir(env: string, id: string, root?: string): string {
  if (!RUN_ID_RE.test(id)) throw new Error(`not a run id: ${id}`);
  return ensureRunDir(env, root, id);
}

function appendPrivate(file: string, data: string): void {
  appendFileSync(file, data, { mode: FILE_MODE });
  chmodSync(file, FILE_MODE);
}

// ---- writing ----

export interface Recorder {
  /** The libraries' onEvent: the first event must be run-started (it names the env and opens the record). */
  onEvent: OnEvent;
  /** A line the terminal showed, for run.log (kept until the record is open). */
  log: (line: string) => void;
  /** The run's log folder (deploy:env's step logs and summary.txt), made on first use. */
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
}

/** A recorder for one run of `command`. Nothing is written before its run-started event. */
export function createRecorder(command: RunCommand, o: RecorderOptions = {}): Recorder {
  const now = o.now ?? Date.now;
  const warn = o.warn ?? ((l: string) => process.stderr.write(`${l}\n`));
  let env: string | null = null;
  let id: string | null = null;
  let broken = false;
  const pending: string[] = [];
  const fail = (e: unknown) => {
    if (!broken) warn(`deploy run record: could not write under .secrets/<env>/runs (${(e as Error).message}); the run goes on without its record`);
    broken = true;
  };
  const eventsFile = () => join(runsDir(env!, o.root), `${id}.jsonl`);
  const logFile = () => join(ensureRunDir(env!, o.root, id!), RUN_LOG);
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
      const e = sanitizeEvent(raw);
      if (!e || broken) return;
      if (e.type === 'run-started') {
        if (id !== null) return; // one run per recorder
        try {
          env = e.env;
          id = newRunId(command, now(), o.random);
          ensureRunDir(env, o.root, id);
        } catch (err) {
          fail(err);
          return;
        }
        write(e, { pid: o.pid ?? process.pid });
        if (pending.length) {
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
    },
    log: (line) => {
      if (broken) return;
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
      if (id === null) throw new Error('the run record is not open yet (no run-started event)');
      return ensureRunDir(env!, o.root, id);
    },
    id: () => id,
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
  if (!existsSync(dir)) return [];
  const out: RunFile[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.jsonl')) continue;
    const id = f.slice(0, -'.jsonl'.length);
    if (!RUN_ID_RE.test(id)) continue;
    const file = join(dir, f);
    try {
      const st = statSync(file);
      if (st.isFile()) out.push({ id, file, mtimeMs: st.mtimeMs });
    } catch {
      // gone meanwhile
    }
  }
  return out.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)).slice(0, o.limit ?? 50);
}

/** A record's events (each sanitized again on the way in), and how many lines were not events. */
export function readRunEvents(file: string, maxBytes = RECORD_MAX_BYTES): { events: RecordedEvent[]; bad: number; truncated: boolean } {
  const st = statSync(file);
  const truncated = st.size > maxBytes;
  const raw = truncated ? readHead(file, maxBytes) : readFileSync(file, 'utf8');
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

function readHead(file: string, bytes: number): string {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(bytes, fstatSync(fd).size));
    readSync(fd, buf, 0, buf.length, 0);
    return buf.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** The last `bytes` of a file. */
export function readTail(file: string, bytes: number): string {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const n = Math.min(bytes, size);
    const buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, size - n);
    return buf.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** Where a run's step log is: only a run id and a step log name the record gave (no other path is built). */
export function stepLogPath(env: string, id: string, log: string, root?: string): string {
  if (!RUN_ID_RE.test(id)) throw new Error('not a run id');
  if (!LOG_NAME.test(log)) throw new Error('not a step log name');
  return join(runsDir(env, root), id, log);
}
