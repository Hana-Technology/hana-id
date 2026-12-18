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
import { chmodSync, closeSync, constants as fsConstants, fchmodSync, readFileSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, readdirSync, rmSync, unlinkSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { ensureSecretDir, DIR_MODE, FILE_MODE, secretsDir } from './secrets.ts';

/** The commands that write a run record. */
export const RUN_COMMANDS = ['deploy:all', 'deploy:env', 'deploy:prepare', 'deploy:migrate', 'contract:prepare', 'contract:propose', 'contract:approve', 'contract:execute', 'contract:verify', 'coop-canary', 'sdk-tag', 'sdk-tarballs'] as const;
export type RunCommand = (typeof RUN_COMMANDS)[number];
/** The contract upgrade's steps (lib/contract-upgrade.ts STEPS): their runs are linked by build and proposal (D1093). */
export const CONTRACT_COMMANDS = ['contract:prepare', 'contract:propose', 'contract:approve', 'contract:execute', 'contract:verify'] as const;
export type ContractCommand = (typeof CONTRACT_COMMANDS)[number];
export const isContractCommand = (c: string): c is ContractCommand => (CONTRACT_COMMANDS as readonly string[]).includes(c);
/**
 * The release steps the deploy console runs (the COOP check: the COOP canary; the SDK tag; the SDK tarballs). Not a
 * deploy: never a deploy's latest.
 */
export const RELEASE_COMMANDS = ['coop-canary', 'sdk-tag', 'sdk-tarballs'] as const;
export const isReleaseCommand = (c: string): c is (typeof RELEASE_COMMANDS)[number] => (RELEASE_COMMANDS as readonly string[]).includes(c);
/**
 * The kept runs are counted per group (D1093): the full deploys (deploy:all, deploy:env), the step-by-step ones
 * (deploy:prepare, deploy:migrate), the contract upgrade's steps, and the release steps (the COOP check, the SDK tag and tarballs). Prepares
 * and COOP checks run often: they never push out a deploy.
 */
export const RUN_GROUPS = ['deploy', 'deploy-step', 'contract', 'release'] as const;
export type RunGroup = (typeof RUN_GROUPS)[number];
export const runGroup = (command: string): RunGroup =>
  /^contract[:-]/u.test(command) ? 'contract' : /^(?:coop-canary|sdk-tag|sdk-tarballs)(?![a-z])/u.test(command) ? 'release' : /^deploy[:-](?:prepare|migrate)(?![a-z])/u.test(command) ? 'deploy-step' : 'deploy';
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
  /**
   * A restore point deploy:migrate took just before it changed a database (also in deploy:all's record): a D1's Time
   * Travel bookmark (`key` its group: api, issuer, console, watchdog), or for the usage ledger (`key` ledger, no db or
   * bookmark) the time before it, which is the event's own time. A bookmark is not a secret: it only names a moment
   * of the database for `wrangler d1 time-travel restore`. So a crashed run's restore commands can be given exactly.
   */
  | { type: 'restore-point'; key: string; db?: string; bookmark?: string }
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
      /**
       * A step stopped before its upload because wrangler would have asked (deploy:env --strict): the Worker and what
       * was found. Its resume is the terminal's, where wrangler asks.
       */
      stop?: { worker: string; reason: string };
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

/**
 * Whether a name says its value is secret: it contains PASS, PWD, SECRET, TOKEN, KEY, CRED, AUTH, COOKIE, MNEMONIC,
 * SEED, KEK, SALT, DSN or SIGNATURE (any case: `ADMIN_PASS`, `api_key`, `X-Auth-Key`, `client_secret`), or is `pw` or
 * has it as a part (`db_pw`).
 */
export function isSecretName(name: string): boolean {
  return /pass|pwd|secret|token|key|cred|auth|cookie|mnemonic|seed|kek|salt|dsn|signature/iu.test(name) || /(?:^|[-_])pw(?:$|[-_])/iu.test(name);
}

/**
 * Names that look secret but are not, before a colon or a space in the deploy's own lines (PR 443's review, 4):
 * deploy:env's step ids (`console-auth`, `gen-console-auth`) and the run's status words (`passed`, `FAILED`, …).
 */
const NOT_SECRET_NAMES = new Set([
  ...['files', 'api', 'pages', 'email-issuer', 'console', 'console-auth', 'admin', 'demo', 'stamps', 'watchdog', 'check', 'check-watchdog', 'check-near-reviewed'],
  ...['install', 'tree-clean', 'rollback-point', 'migrations-ledger', 'reviewed-near-before'],
  // This repo's command that uploads secrets (`pnpm env-secrets sandbox-dev`): an env name follows, not a secret.
  'env-secrets',
  ...['passed', 'failed', 'refused', 'skipped', 'stopped', 'bypassed'],
]);
const notSecretName = (n: string): boolean => NOT_SECRET_NAMES.has(n.toLowerCase()) || /^gen-[a-z-]{1,40}$/u.test(n) || /^migrations-[a-z-]{1,40}$/u.test(n);

let plain: Set<string> | null = null;
/**
 * Ordinary words: the BIP-39 English list and plain-words.txt (the lowercase words used 5 or more times in
 * docs/operations.md, architecture.md, security.md and scripts/lib/*.ts when it was made, less the BIP-39 ones).
 */
function plainWords(): Set<string> {
  plain ??= new Set([...bip39Words(), ...readFileSync(fileURLToPath(new URL('./plain-words.txt', import.meta.url)), 'utf8').split('\n').filter(Boolean)]);
  return plain;
}

/**
 * Names whose only secret-looking part is KEY or AUTH (`relayer key`, `auth worker`): most of the false positives in
 * the deploy's own lines. Any other secret part (PASS, PWD, SECRET, TOKEN, CRED, COOKIE, SEED, …) makes a strong name.
 */
const weakName = (n: string): boolean =>
  !/pass|pwd|secret|token|cred|cookie|mnemonic|seed|kek|salt|dsn|signature/iu.test(n) && !/(?:^|[-_])pw(?:$|[-_])/iu.test(n);

/** Grammar words, kept after a weak name (`the relayer key is not set`). */
const GRAMMAR = new Set(['the', 'a', 'an', 'is', 'was', 'not', 'no', 'none', 'missing', 'expired', 'invalid', 'required', 'empty', 'unset', 'set', 'uploaded', 'changed', 'rotated', 'removed', 'from', 'for', 'of', 'in', 'on', 'to', 'and', 'or', 'with']);

/**
 * Whether a value after a secret-looking name reads as words, not a secret (PR 443's review, 4). Never a quoted value
 * or a value after `=`, and never after a strong name (PASS, PWD, SECRET, TOKEN, CRED, …): there every value is cut,
 * `token: the Access token is missing` too. After a weak name (KEY or AUTH only): a `<placeholder>`, a grammar word
 * (`the`, `missing`, …), an env name of envs/ or an ordinary word. A real password is often a plain word (`password: sunshine`,
 * `db_pass: monkey`), so after a strong name an ordinary word is cut.
 */
function plainValue(v: string, n: string, sep: string): boolean {
  if (sep.includes('=') || /^["']/u.test(v) || !weakName(n)) return false;
  if (/^<[\w -]{1,40}>[.,;:!?)]?$/u.test(v)) return true;
  const w = v.replace(/[.,;:!?)…]+$/u, '');
  if (GRAMMAR.has(w.toLowerCase())) return true;
  if (/^[a-z0-9]+(?:-[a-z0-9]+){0,3}$/u.test(w) && ENV_NAMES().has(w)) return true;
  return /^[A-Za-z]{1,14}$/u.test(w) && plainWords().has(w.toLowerCase());
}

let envNames: Set<string> | null = null;
/** The env names of envs/*.json (an env's name is not a secret: `pnpm env-secrets sandbox-dev`). */
const ENV_NAMES = (): Set<string> => {
  if (!envNames) {
    try {
      envNames = new Set(readdirSync(join(repoRoot, 'envs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length)));
    } catch {
      envNames = new Set();
    }
  }
  return envNames;
};

/** Service tokens by their prefix: Neon, GitHub, GitLab, Slack, Anthropic and OpenAI-style `sk-`, Stripe, SendGrid, AWS, Google, Hugging Face. */
const TOKEN_PREFIXES =
  /\b(?:npg|napi|ghp|gho|ghu|ghs|ghr|github_pat|sk_live|sk_test|rk_live|sk)_[A-Za-z0-9_]{8,}|\b(?:sk|rk|pk_live)-[A-Za-z0-9_-]{12,}|\bglpat-[\w-]{12,}|\bxox[abeoprs]-[\w-]{8,}|\bSG\.[\w-]{16,}\.[\w-]{16,}|\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b|\bAIza[\w-]{30,}|\bhf_[A-Za-z0-9]{20,}/gu;

/** The most of one line redact looks at: past it the line is cut, at a space where it can be (PR 441's follow-up, 3). */
export const REDACT_LINE_MAX = 4000;

/** `line` cut to REDACT_LINE_MAX, back to the last space so no word is cut in half, with a mark. */
function capLine(line: string): string {
  if (line.length <= REDACT_LINE_MAX) return line;
  const cut = line.slice(0, REDACT_LINE_MAX);
  const sp = cut.lastIndexOf(' ');
  let kept = sp > REDACT_LINE_MAX / 2 ? cut.slice(0, sp) : '';
  // What the cut may have split (PR 443's review, 1): a trailing run of BIP-39 words (part of a seed phrase), and a
  // secret-looking name in the last 600 characters with all that follows it (its value may run past the cut).
  kept = dropTrailingWords(kept);
  const tail = kept.slice(-600);
  const re = /(?<![\w-])([A-Za-z_][\w-]{0,63})(?=["']?[ \t]{0,4}[=:]|[ \t])/gu;
  let last = -1;
  for (const m of tail.matchAll(re)) if (isSecretName(m[1]!) && !notSecretName(m[1]!)) last = m.index;
  if (last >= 0) kept = kept.slice(0, kept.length - tail.length + last);
  return `${kept.trimEnd()} … (line cut)`;
}

/** `s` without its trailing BIP-39 words (with the separators a seed phrase may have between them). */
function dropTrailingWords(s: string): string {
  const words = bip39Words();
  let end = s.length;
  for (;;) {
    const m = /([A-Za-z]{3,8})((?:[\s,;]|-|\d{1,2}[.)])*)$/u.exec(s.slice(Math.max(0, end - 40), end));
    if (!m || !words.has(m[1]!.toLowerCase())) return s.slice(0, end);
    end -= m[0].length;
  }
}

/**
 * Cuts secrets out of a line, erring toward cutting (PR 441's review, M2, and its follow-up): PEM private keys, NEAR
 * keys (`ed25519:…`, `secp256k1:…`), JWTs, service tokens by prefix (`npg_`, `ghp_`, `sk-ant-…`, `xoxb-`, `glpat-`,
 * `AKIA…`, …), an `Authorization` header's value and any `Bearer` or `Basic` credential, any database URL (Neon's URL
 * carries its password), the user part of any URL and any `user:pass@host`, `0x` + 64 hex (an EVM key), hex of 33
 * characters or more except a 40-character git hash, a value whose name says secret (`isSecretName`: `name=value`,
 * `name: value`, JSON's `"name": "value"`, `--name value`), a seed phrase (12 or more BIP-39 English words in a row, any
 * case, spaces or commas between), and any other run of 32 or more base64-like characters unless `keepLong` says it is
 * a name. Kept, as the reasons need them: git hashes, NEAR code hashes and public keys, UUIDs, run ids, 32-hex
 * Cloudflare account ids, paths, env names and ordinary sentences.
 *
 * Linear in the line's length: every quantifier that could rescan is bounded or anchored on a literal, and the line is
 * cut at REDACT_LINE_MAX first (a 64 KiB adversarial line takes milliseconds: run-record.test.ts).
 */
export function redact(input: string): string {
  // Seed phrases first: a name rule (`seed: …`) would cut only the phrase's first word.
  return cutSeedPhrases(capLine(input))
    .replace(/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/gu, `${REDACTED} (private key)`)
    .replace(/\b(ed25519|secp256k1):[1-9A-HJ-NP-Za-km-z]{20,}/gu, `$1:${REDACTED}`)
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/gu, `${REDACTED} (token)`)
    .replace(TOKEN_PREFIXES, REDACTED)
    .replace(/\b((?:proxy-)?authorization)(["']?[ \t]{0,4}[:=][ \t]{0,4})["']?(?:(?:basic|bearer|token|digest|negotiate|bot)[ \t]{1,4})?[^\s"',;]{1,2000}["']?/giu, `$1$2${REDACTED}`)
    .replace(/\b(bearer)[ \t]{1,4}[\w.~+/=-]{6,}/giu, `$1 ${REDACTED}`)
    .replace(/\b(basic)[ \t]{1,4}(?=[A-Za-z0-9+/]{0,200}[0-9+/=])[A-Za-z0-9+/]{6,}={0,2}/giu, `$1 ${REDACTED}`)
    .replace(/\b(postgres(?:ql)?|mysql|redis|rediss|mongodb(?:\+srv)?):\/\/\S+/giu, `$1://${REDACTED}`)
    .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,15}:\/\/)[^\s/@?#]{1,500}@/giu, `$1${REDACTED}@`)
    .replace(/(?<![\w.%+-])([\w.%+-]{1,64}):[^\s/@:"']{3,200}@(?=[\w-]{1,63}\.[\w-])/gu, `$1:${REDACTED}@`)
    .replace(/\b0x[0-9a-fA-F]{64}\b/gu, `0x${REDACTED}`)
    .replace(/\b[0-9a-fA-F]{33,}\b/gu, (h) => (h.length === 40 ? h : REDACTED))
    // After a strong name and a colon, an unquoted value runs to a comma, semicolon or brace or the end of the line (up
    // to 500 characters), as a password may be words (`PASSWORD: correct horse battery staple`).
    .replace(/(?<![\w-])(?=[\w-]{0,63}?(?:pass|pwd|secret|token|cred|cookie|mnemonic|seed|kek|salt|dsn|signature))([A-Za-z_][\w-]{0,63})(["']?[ \t]{0,4}:[ \t]{0,4})(?!["'\s])([^,;}\n]{1,500})/giu, (m, n: string, sep: string, v: string) => {
      if (!isSecretName(n) || notSecretName(n) || weakName(n) || v.startsWith(REDACTED)) return m;
      return `${n}${sep}${REDACTED}`;
    })
    // A quoted value runs to its closing quote or, with none, to the end of the line, however long (PR 443's review, 2).
    .replace(/(?<![\w-])(--?)([A-Za-z][\w-]{0,63})([ \t]{1,4}|=)(?!-)("[^"\n]*"?|'[^'\n]*'?|[^\s"']{1,500})/gu, (m, dash: string, n: string, sep: string, v: string) =>
      // `--secret NAME`: this repo's CLIs take a secret's name there, never its value.
      isSecretName(n) && !notSecretName(n) && !(/^secrets?$/iu.test(n) && /^[A-Z][A-Z0-9_]{1,63}$/u.test(v)) && !plainValue(v, n, sep) ? `${dash}${n}${sep}${REDACTED}` : m,
    )
    .replace(/(?<![\w-])([A-Za-z_][\w-]{0,63})(["']?[ \t]{0,4}[=:][ \t]{0,4})("[^"\n]*"?|'[^'\n]*'?|[^\s,;}"']{1,500})/gu, (m, n: string, sep: string, v: string) =>
      isSecretName(n) && !notSecretName(n) && !plainValue(v, n, sep) ? `${n}${sep}${REDACTED}` : m,
    )
    // `password hunter2`, `the password is hunter2` (PR 443's review, 3): a secret name, maybe is or was, a value
    // that doesn't read as a word.
    .replace(/^[\s\S]*$/u, cutSpacedValues)
    .replace(/[A-Za-z0-9_+/=-]{32,}/gu, (t) => (keepLong(t) ? t : REDACTED));
}

/**
 * The value after a secret name and a space (`password hunter2`, `the password is hunter2`), cut unless it reads as a
 * word. Each word is looked at as a name once (a match consumes only the name, so `the password …` is not missed),
 * and the value after it is read with a sticky regex: linear in the line.
 */
function cutSpacedValues(line: string): string {
  const nameRe = /(?<![\w-])[A-Za-z_][\w-]{0,63}/gu;
  const valueRe = /([ \t]{1,4}(?:(?:is|was)[ \t]{1,4})?)(?![-\[])("[^"\n]*"?|'[^'\n]*'?|[^\s"',;]{1,500})/uy;
  let out = '';
  let at = 0;
  for (const m of line.matchAll(nameRe)) {
    if (m.index < at) continue;
    const n = m[0];
    if (!isSecretName(n) || notSecretName(n)) continue;
    // The bare words `pass` and `passes` (any case) are the commands' own verdicts, not a secret's name: `contract:verify
    // pass is noted`, `Code: PASS  <signer> runs …` (PR 530's review, L4). Only here: `pass=x`, `pass: x`, `--pass x`
    // and every longer name (`passphrase`, `password`, `db_pass`) are still cut by the rules above and this one.
    if (/^pass(?:es)?$/iu.test(n)) continue;
    valueRe.lastIndex = m.index + n.length;
    const v = valueRe.exec(line);
    // `Uploaded secret ADMIN_PASS` (wrangler): after `secret`, an upper-case name is a secret's name, not its value.
    if (!v || plainValue(v[2]!, n, v[1]!) || (/^secrets?$/iu.test(n) && /^[A-Z][A-Z0-9_]{1,63}$/u.test(v[2]!))) continue;
    out += `${line.slice(at, valueRe.lastIndex - v[2]!.length)}${REDACTED}`;
    at = valueRe.lastIndex;
  }
  return at === 0 ? line : out + line.slice(at);
}

let bip39: Set<string> | null = null;
/** The 2,048 BIP-39 English words (bip39-english.txt, checked by its SHA-256 in run-record.test.ts). */
function bip39Words(): Set<string> {
  bip39 ??= new Set(readFileSync(fileURLToPath(new URL('./bip39-english.txt', import.meta.url)), 'utf8').split('\n').filter(Boolean));
  return bip39;
}

/** The words of a seed phrase that follow each other in a line: 12 or more BIP-39 words with only spaces, commas or semicolons between. */
export const SEED_MIN_WORDS = 12;

/** Cuts every run of SEED_MIN_WORDS or more BIP-39 words (any case) separated by spaces, commas or semicolons. One pass. */
function cutSeedPhrases(line: string): string {
  const words = bip39Words();
  const spans: [number, number][] = [];
  const re = /[A-Za-z]+/gu;
  let count = 0;
  let start = 0;
  let end = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    const w = m[0];
    const listed = w.length >= 3 && w.length <= 8 && words.has(w.toLowerCase());
    const gap = end < 0 ? '' : line.slice(end, m.index);
    // Between words: spaces, commas, semicolons, a dash, or a number (`1. abandon 2. ability …`): PR 443's review, 3.
    const joined = end >= 0 && gap.length >= 1 && gap.length <= 8 && /^[\s,;]*(?:-|\d{1,2}[.)])?[\s,;]*$/u.test(gap);
    if (listed && count > 0 && joined) {
      count++;
    } else {
      if (count >= SEED_MIN_WORDS) spans.push([start, end]);
      count = listed ? 1 : 0;
      start = m.index;
    }
    end = m.index + w.length;
  }
  if (count >= SEED_MIN_WORDS) spans.push([start, end]);
  if (!spans.length) return line;
  let out = '';
  let at = 0;
  for (const [a, b] of spans) {
    out += `${line.slice(at, a)}${REDACTED} (words)`;
    at = b;
  }
  return out + line.slice(at);
}

/**
 * A long run `redact` keeps: a 40-character git hash or a 32-character hex id (a Cloudflare account id), base58 of 43
 * or 44 (NEAR code hashes and public keys), a UUID, or a path or name whose every part (between `-`, `_`, `/`, `.`, `+`,
 * `=`) reads as a word: lowercase, Capitalised, UPPER, camelCase or PascalCase letters (24 at most), digits, a time stamp
 * like 20261216T140212Z, or lowercase letters and digits (16 at most), with at most three such mixed parts and six
 * changes between letters and digits in all (`base64url`, `secp256k1`, a run id's 6 random hex). A token changes
 * between letters and digits all the time, or is one long part, so it is not kept.
 */
function keepLong(s: string): boolean {
  if (/^[0-9a-f]{40}$/iu.test(s) || /^[0-9a-f]{32}$/iu.test(s)) return true;
  if (/^[1-9A-HJ-NP-Za-km-z]{43,44}$/u.test(s)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(s)) return true;
  let mixed = 0;
  let changes = 0;
  for (const p of s.split(/[-_/.+=]/u)) {
    if (p === '') continue;
    if (p.length <= 24 && (/^(?:[a-z]+|[A-Z][a-z]*|[A-Z]+|\d+)$/u.test(p) || /^[a-z]+(?:[A-Z][a-z]+){1,4}$/u.test(p) || /^(?:[A-Z][a-z]+){1,5}$/u.test(p))) continue;
    if (/^\d{8}T\d{6}Z$/u.test(p)) continue;
    if (/^[a-z0-9]{2,16}$/u.test(p)) {
      mixed++;
      changes += (p.match(/[a-z]+|\d+/gu) ?? []).length - 1;
      continue;
    }
    return false;
  }
  return mixed <= 3 && changes <= 6;
}

/** The most a string in an event keeps (after redaction). */
export const EVENT_TEXT_MAX = 600;
const text = (v: unknown): string | undefined => (typeof v === 'string' ? redact(v).slice(0, EVENT_TEXT_MAX) : undefined);
const name = (v: unknown, re: RegExp): string | undefined => (typeof v === 'string' && re.test(v) ? v : undefined);
const STEP_ID = /^[a-z0-9-]{1,40}$/u;
const LOG_NAME = /^\d{2}-[a-z0-9-]{1,40}\.log$/u;
const HEAD = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;
const ENV = /^[a-z0-9-]{1,40}$/u;
/** A database's group in deploy:migrate (deploy-prepare.ts databasesOf: ledger, api, issuer, console, watchdog). */
const DB_KEY = /^[a-z]{2,20}$/u;
/** A D1 database's name (Cloudflare: letters, digits, `-`, `_`). */
export const D1_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;
/**
 * A D1 Time Travel bookmark, as `wrangler d1 time-travel info` prints it ("⚠️ The current bookmark is '…'", or the
 * JSON's "bookmark"): four hex groups, 8-8-8-32 (docs/operations.md shows one). Matched whole: never through redact.
 */
export const BOOKMARK = /^[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32}$/u;
const TAG = /^[a-z0-9-]{1,60}$/u;
/** A NEAR code hash (base58 of 32 bytes). */
const CODE_HASH = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;
/** A NEAR account id (2 to 64 characters, lowercase parts joined by `-`, `_` or `.`). */
const ACCOUNT = /^(?=.{2,64}$)[a-z0-9]+(?:[-_.][a-z0-9]+)*$/u;
const uint = (v: unknown, max: number): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined);
const pick = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (list.includes(v as T) ? (v as T) : undefined);
const opt = <K extends string, V>(k: K, v: V | undefined): { [P in K]?: V } => (v === undefined ? {} : ({ [k]: v } as { [P in K]?: V }));

/** A run-ended event's strict stop, checked: both texts redacted and cut. */
const stopOf = (v: unknown): { worker: string; reason: string } | undefined => {
  const o = (v ?? null) as { worker?: unknown; reason?: unknown } | null;
  const worker = text(o?.worker)?.slice(0, 120);
  const reason = text(o?.reason);
  return worker && reason ? { worker, reason } : undefined;
};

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
    case 'restore-point': {
      const key = name(r.key, DB_KEY);
      if (!key) return null;
      if (key === 'ledger') return r.db === undefined && r.bookmark === undefined ? { type: 'restore-point', key } : null;
      const db = name(r.db, D1_NAME);
      const bookmark = name(r.bookmark, BOOKMARK);
      return db && bookmark ? { type: 'restore-point', key, db, bookmark } : null;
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
        ...(stopOf(r.stop) ? { stop: stopOf(r.stop)! } : {}),
      };
    }
    default:
      return null;
  }
}

// ---- where the records are ----

export const RUNS_DIR = 'runs';
/** A run id: its start time (UTC), the command, 6 random hex characters. */
export const RUN_ID_RE = /^\d{8}T\d{6}Z-(?:deploy-(?:all|env|prepare|migrate)|contract-(?:prepare|propose|approve|execute|verify)|coop-canary|sdk-tag|sdk-tarballs)-[0-9a-f]{6}$/u;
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
  /**
   * The run ended with `exit`: a temp log folder (the fallback) is removed when the run passed (its logs are not needed
   * and are not redacted) and kept, and named, when it did not (they are what to read next). PR 441's follow-up, 4.
   */
  finish: (exit: number) => void;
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
  /** `dir` is a temp folder, not the run's own under .secrets/<env>/runs. */
  let fallback = false;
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
            if (folder) {
              dir = fallbackLogDir(env, (err as Error)?.message ?? String(err), warn);
              fallback = true;
            } else warn(`deploy run record: could not use .secrets/${env}/runs (${redact((err as Error)?.message ?? String(err))}); the run goes on without its record`);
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
      if (dir === null) {
        dir = fallbackLogDir(env ?? 'run', 'the run record was not open (no run-started event)', warn);
        fallback = true;
      }
      return dir;
    },
    id: () => (broken ? null : id),
    finish: (exit) => {
      if (!fallback || dir === null) return;
      if (exit !== 0) {
        warn(`deploy run record: this run's logs are kept in ${dir} (the run did not pass); delete the folder when done`);
        return;
      }
      try {
        rmSync(dir, { recursive: true, force: true });
        warn(`deploy run record: the run passed; its temporary log folder ${dir} is removed`);
      } catch (err) {
        warn(`deploy run record: could not remove ${dir} (${redact((err as Error)?.message ?? String(err))}); delete it by hand`);
      }
    },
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
