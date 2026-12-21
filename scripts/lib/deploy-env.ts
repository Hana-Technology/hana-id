// deploy-env.ts's body (D958): the Workers of one testnet env deployed by one command, run by a person on their machine
// (a step toward D415's automatic deploys, which stay to be designed). It runs exactly the commands of the manual
// procedure (docs/operations.md "One-command deploy"), in the same order, each through the app's own `gen` / `run
// deploy` scripts, and stops at the first failure:
//
//   1. install    corepack pnpm install --frozen-lockfile
//   2. gen        corepack pnpm --filter @hana-id/<app> gen <env>: api, console, email-issuer, watchdog, files,
//                 console-auth, admin (local config files only)
//      pre-flight read-only, before anything is deployed: the tree is still clean; what the env runs now (the
//                 rollback point, `deploy-check <env> --skip-head`); every D1's migrations (`wrangler d1 migrations list
//                 <db> --remote`, as `deploy-check --d1`); the Neon ledger's (`usage-migrate <env>`, which lists
//                 without --yes); the reviewed NEAR contracts (`deploy-check <env> --only near-reviewed`)
//   3. deploy     files, api (`run deploy`), pages (`run deploy:pages`: vault, then sign-in), email-issuer, console,
//                 console-auth, admin, demo, stamps, watchdog. Just before the pages (also with `--only pages` or
//                 `--from pages`), a read: the live API must answer the login relay's fixed route (D984), or the
//                 pages of this checkout would break every sign-in
//   4. checks     deploy-check <env> --d1; --only watchdog --d1; --only near-reviewed
//   5. tag        after the check of every piece passed: the annotated deploy tag `<env>-<day>` (`…b` for the day's
//                 second) on the deployed commit, its message drafted from the pull requests and decisions since the
//                 last tag, pushed to origin without --force (D1051; a failure of either is reported, the deploy passed)
//
// It never applies a migration, deploys a contract or uploads a secret: those stay manual by design (a pending
// migration or a reviewed contract out of place stops the run before the first deploy). Before anything runs it
// refuses an env that isn't testnet, a dirty tree, a HEAD that is neither origin/develop nor tagged `<env>-YYYY-MM-DD`,
// CLOUDFLARE_ENV or WRANGLER_CI_OVERRIDE_NAME set, a CLOUDFLARE_ACCOUNT_ID naming another account than the manifest's
// `cloudflare.accountId` or `watchdog.cloudflare.accountId` (every command on each account is given that account), and a tree without a recorded `pnpm verify --full` pass
// (../verify-stamp.mjs; `--skip-verify-check "<reason>"` overrides it, loudly). A step's output is streamed and kept
// in the run's log folder (.secrets/<env>/runs/<run id>/, D1086; the CLI's run record, lib/run-record.ts, names it and
// keeps the run's events beside it for the deploy console); a known refusal text fails the step whatever its exit code ("Deploy refused", a gen's
// "placeholder" or ": off", the admin's gen without "feed and watcher: on").
//
// `--strict` (D1094: the strict rehearsal, and the deploy console's Worker leg) gives each Worker's `wrangler deploy`
// wrangler's `--strict` and runs the deploys piped instead of on the terminal (wrangler stops on --strict only when it
// can't ask): a Worker changed outside our deploy then stops its step with nothing uploaded (`judgeStrictDeploy`). The
// two questions --strict doesn't cover are checked first: before each Worker's upload its `wrangler deployments status
// --json` must show one version at 100% (`judgeRollout`: a gradual rollout stops the step, nothing uploaded), and before
// anything runs the Workers' web addresses and names must be those at the env's last deploy tag (`addressRefusals`; a
// custom domain at all is refused, `strictRefusals`). The resume a stop prints has no --strict, so wrangler asks on the
// terminal as usual. Without the flag nothing changes.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, createWriteStream, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { basename, join, relative } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { LOGIN_RELAY_PATH, RELAY_ID_HEADER, REVIEWED_NEAR_DEPLOYS } from '@hana-id/core';
import { PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD } from '@hana-id/core/evm-preview/permit2-pins';
import { type Manifest, evmMainnetPreviewPinProblems, evmPreviewDevEnvProblem, evmPreviewPinProblems, isDevEnv, parseManifest, repoRoot } from '@hana-id/env';
import { WRANGLER_ENV_REFUSED, dotEnvAssigned } from '@hana-id/env/local-build';
import { type Stamp, checkoutState, gitIn, readStamp, stampProblem } from '../verify-stamp.mjs';
import { CliError, parseCli } from './cli.ts';
import { mainAccountEnv, watchdogAccountEnv } from './cloudflare-account.ts';
import { GROUPS, d1Targets, pendingMigrations } from './deploy-check.ts';
import { type OnEvent, type RunEvent, newRunId, resolveLogDir, runLogDir, safeOnEvent } from './run-record.ts';
import { WRANGLER_ENDPOINT_REFUSED, WRANGLER_LOADED_DOTENV, unreadableDotEnv, wranglerChildEnv, wranglerEndpointRefusal } from '@hana-id/env/wrangler-env';

export const DEPLOY_ENV_USAGE = `Usage: pnpm deploy:env <env> [--dry-run] [--yes] [--from <step> | --only <step,…>] [--skip-verify-check "<reason>"] [--strict]
  Deploys every Worker of envs/<env>.json (testnet only) from this checkout, in the runbook's order, then checks
  them (docs/operations.md "One-command deploy"). Migrations, contracts and secrets stay manual: it stops before the
  first deploy when one is due.
  --dry-run   print the checks, the plan and every command; run nothing
  --yes       skip the one question (type the env name)
  --from <s>  deploy from step <s> on (after a stop: the command it prints)
  --only <s,…> deploy only these steps (comma-separated or repeated)
  --skip-verify-check "<reason>"  deploy without a recorded \`pnpm verify --full\` pass on this tree; the reason is
              printed and kept in the summary
  --strict    as the deploy console runs it (docs/operations.md "Deploy console"): each Worker's \`wrangler deploy
              --strict\`, run without a terminal, after a check of its deployment; a Worker changed outside our
              deploy, or a gradual rollout, stops its step, nothing uploaded
  After a pass whose check of every piece ran, it tags the commit <env>-<yyyy-mm-dd> (b, c… for the day's next) and
  pushes the tag to origin (never --force).
  Steps: ${['files', 'api', 'pages', 'email-issuer', 'console', 'console-auth', 'admin', 'demo', 'stamps', 'watchdog', 'check', 'check-watchdog', 'check-near-reviewed'].join(', ')}`;

/** The deploy steps, in the runbook's order (D950). */
export const DEPLOY_STEPS = ['files', 'api', 'pages', 'email-issuer', 'console', 'console-auth', 'admin', 'demo', 'stamps', 'watchdog'] as const;
/** The checks after them. */
export const CHECK_STEPS = ['check', 'check-watchdog', 'check-near-reviewed'] as const;
/** What `--from` and `--only` name. Install, gen and the pre-flight always run (local files and reads only). */
export const SELECTABLE: readonly string[] = [...DEPLOY_STEPS, ...CHECK_STEPS];
/** The gens, in the runbook's order. */
export const GEN_APPS = ['api', 'console', 'email-issuer', 'watchdog', 'files', 'console-auth', 'admin'] as const;

/**
 * A deploy tag: `<env>-YYYY-MM-DD` (go-live-after-freeze.md 1.3), or the same day's next deploy `<env>-YYYY-MM-DDb`,
 * `…c`, up to `…z` (as `sandbox-dev-2026-12-09b`, made by hand since 2026-12-09; deploy:env makes them since D1051).
 */
export const deployTagRe = (env: string): RegExp => {
  if (!/^[a-z0-9-]+$/u.test(env)) throw new Error(`Invalid env name: ${env}`); // nothing to escape in such a name
  return new RegExp(`^${env}-\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])[b-z]?$`, 'u');
};

export type StepKind = 'prep' | 'gen' | 'preflight' | 'deploy' | 'check';

export interface Cmd {
  /** The program and its arguments; run from the repository root. */
  argv: string[];
  /** Extra environment for this command. */
  env: Record<string, string>;
}

export interface RunResult {
  /** Exit status (128 + n for a signal). */
  code: number;
  /** Its stdout and stderr together. */
  output: string;
  /** True when the output was not seen (a deploy on the terminal without script(1)): judged by exit status only. */
  unseen?: boolean;
}

/** A deploy step that wrangler's `--strict` stopped: the Worker that got nothing, why, and whether an earlier deploy of the step went out. */
export interface StrictStop {
  worker: string;
  reason: string;
  /** True when an earlier `wrangler deploy` of the same step finished (pages: the vault, before the sign-in pages). */
  partly: boolean;
}

export type Verdict = { ok: true; note?: string } | { ok: false; why: string; pending?: string[]; strict?: StrictStop };

export interface Step {
  id: string;
  title: string;
  kind: StepKind;
  /** The command, or null for a check this script makes itself. */
  cmd: Cmd | null;
  /** For cmd null: the check. */
  internal?: (run: { deployed: readonly string[] }) => Verdict | Promise<Verdict>;
  /** For cmd null: what the plan shows for it. */
  shows?: string;
  skip: string | null;
  judge: (r: RunResult) => Verdict;
  /** Runs on the terminal (a deploy: wrangler must see a terminal to ask its questions, H1 of PR 188's review). */
  terminal: boolean;
  /**
   * With `--strict`, a deploy step's reads before its upload: each Worker's `wrangler deployments status --json`
   * (`rolloutReads`). Any that doesn't show one version at 100% stops the step with nothing uploaded.
   */
  before?: RolloutRead[];
}

/** One Worker's deployment read before a strict deploy: who it is (as the stop names it) and the command. */
export interface RolloutRead {
  worker: string;
  cmd: Cmd;
}

// ---- reading what a command printed ----

/** The first line of `output` matching `re`, trimmed and cut to 200 characters. */
const lineOf = (output: string, re: RegExp): string | null => {
  const line = output.split('\n').find((l) => re.test(l));
  return line === undefined ? null : line.trim().slice(0, 200);
};

/**
 * Texts that fail a step even when its exit status is 0 (D958). The deploy wrapper's refusals (packages/env
 * stamped-deploy.ts: "Deploy refused: …", exit 1) and, from a gen (exit 0 with each; the lines are
 * @hana-id/env/gen-report's): a local placeholder D1 id, the API's D1 left on a rehearsal database and, for an env with
 * a usage ledger (`usage` in the manifest), a ledger binding switched off ("usage capture: off", "feed and watcher:
 * off"). A deploy step's output is read from its terminal log when there is one (`terminalRunner`); without one only
 * its exit status counts.
 */
export const DEPLOY_REFUSED = /\bDeploy refused\b/u;
export const GEN_REFUSALS: readonly RegExp[] = [/placeholder/iu, /rehearsal database/u];
/** With a usage ledger: a gen's ledger binding off. */
export const GEN_LEDGER_OFF = /^(?:usage capture|feed and watcher): off\b/mu;
/** The admin's gen must say this when the env has a usage ledger (the 5-minute feed and watcher bound to it). */
export const ADMIN_FEED_ON = /^feed and watcher: on\b/mu;

/** A command's verdict: its exit status, then the refusal texts. `ledger`: the env has a usage ledger. */
export function judgeCommand(r: RunResult, kind: StepKind, o: { ledger?: boolean } = {}): Verdict {
  const refused = lineOf(r.output, DEPLOY_REFUSED);
  if (refused) return { ok: false, why: `refused: ${refused}${r.code === 0 ? ' (exit 0)' : ''}` };
  if (kind === 'gen') {
    for (const re of [...GEN_REFUSALS, ...(o.ledger === false ? [] : [GEN_LEDGER_OFF])]) {
      const line = lineOf(r.output, re);
      if (line) return { ok: false, why: `gen said: ${line}` };
    }
  }
  if (kind === 'check') {
    const fail = lineOf(r.output, /^FAIL:/u);
    if (fail) return { ok: false, why: fail };
  }
  if (r.code === 130) return { ok: false, why: 'interrupted (exit 130, Ctrl-C)' };
  if (r.code !== 0) return { ok: false, why: `exit ${r.code}` };
  return { ok: true };
}

/**
 * What a completed `wrangler deploy` prints last (wrangler 4.172.1, `deploy()`: after the upload and the triggers,
 * `logger.log("Current Version ID:", versionId)`). A deploy that a person declined at one of wrangler's questions
 * exits 0 without it: the dashboard-change questions return `aborted` before any upload, the gradual-rollout question
 * prints "Aborting deploy..." (`cancel`) and returns. So a deploy step needs this line once per `wrangler deploy` it
 * runs (pages runs two: the vault, then the sign-in pages).
 */
export const DEPLOY_DONE = /Current Version ID:/gu;
export const DEPLOY_ABORTED = /\bAborting deploy\b/u;
/** Said when a deploy's output can't be read (no script(1)): a declined question then goes unnoticed. */
export const UNSEEN_NOTE = 'output not read (no script(1) here): a wrangler question answered "no" can\'t be detected';

/** A deploy step's verdict: as any command, then wrangler's own evidence that each of its `deploys` finished. */
export function judgeDeploy(r: RunResult, deploys: number): Verdict {
  const v = judgeCommand(r, 'deploy');
  if (!v.ok) return v;
  if (r.unseen) return { ok: true, note: UNSEEN_NOTE };
  const aborted = lineOf(r.output, DEPLOY_ABORTED);
  if (aborted) return { ok: false, why: `wrangler stopped the deploy: ${aborted}${r.code === 0 ? ' (exit 0)' : ''}` };
  const done = (r.output.match(DEPLOY_DONE) ?? []).length;
  if (done < deploys) {
    const of = deploys > 1 ? ` (${done} of ${deploys} deploys)` : '';
    return { ok: false, why: `wrangler did not print "Current Version ID:"${of}, so it did not finish${deploys > 1 ? ' them all' : ''} (a question answered "no", exit ${r.code})` };
  }
  return v;
}

/**
 * With `--strict` (deploy:env's strict rehearsal): what wrangler 4.172.1 prints when strict mode stops a deploy before
 * its upload (`getDeployConfirmFunction`: no terminal and `--strict`, exit 1), and the warnings before it that say why.
 * The deploy wrapper names the Worker first (`strictDeployLine` of @hana-id/env/local-build); demo and stamps run
 * wrangler directly, so their step's own name stands in.
 */
export const STRICT_ABORTED = /Aborting the upload operation because of conflicts/u;
export const STRICT_WORKER = /^Strict deploy of Worker (\S+?):/gmu;
export const STRICT_REASONS: readonly (readonly [RegExp, string])[] = [
  [/set via the Cloudflare Dashboard/u, 'it was last changed in the Cloudflare dashboard, and its settings there differ from this deploy'],
  [/last updated via the script API/u, 'it was last updated through the script API, not by wrangler deploy'],
  [/conflicts? with (?:an )?existing remote secrets?/u, 'a variable or binding of this deploy has the name of one of its secrets'],
  [/already exist and belong to different workers/u, 'a Workflow of this deploy belongs to another Worker'],
];

/** The plain message of a strict stop. */
export const strictStopWhy = (worker: string): string => `wrangler stopped this step because of a change made outside our deploy (strict mode). Nothing was uploaded for ${worker}.`;

/**
 * A deploy step's verdict under `--strict`: wrangler's strict stop first (exit 1), named as a strict stop with the
 * Worker and why; anything else as `judgeDeploy`. `fallback`: what to call the Worker when the wrapper didn't name it.
 */
export function judgeStrictDeploy(r: RunResult, deploys: number, fallback: string): Verdict {
  const at = r.output.search(STRICT_ABORTED);
  if (at < 0 || lineOf(r.output, DEPLOY_REFUSED)) return judgeDeploy(r, deploys);
  const before = r.output.slice(0, at);
  const named = [...before.matchAll(STRICT_WORKER)].at(-1)?.[1];
  const worker = named ?? fallback;
  const reason = STRICT_REASONS.find(([re]) => re.test(before))?.[1] ?? 'wrangler\'s warning is just above its "Aborting the upload operation" line in the step\'s log';
  const partly = (before.match(DEPLOY_DONE) ?? []).length > 0;
  return { ok: false, why: strictStopWhy(worker), strict: { worker, reason, partly } };
}

/**
 * With `--strict`: the message of a step stopped by the read before its upload (`judgeRollout`): a gradual rollout, or
 * a deployment that couldn't be read. wrangler would have replaced a rollout without asking (it has no strict stop).
 */
export const rolloutStopWhy = (worker: string): string => `the check before the upload stopped this step (strict mode). Nothing was uploaded for ${worker}.`;

/**
 * A Worker's `wrangler deployments status --json` before a strict deploy: passes only on exactly one version at 100%.
 * Two or more versions is a gradual rollout in progress, which a deploy without a terminal would replace without
 * asking; a read that fails (a Worker never deployed, the login) or prints something else can't rule one out. Either
 * stops the step before its upload, as a strict stop.
 */
export function judgeRollout(r: RunResult, worker: string): Verdict {
  const stop = (reason: string): Verdict => ({ ok: false, why: rolloutStopWhy(worker), strict: { worker, reason, partly: false } });
  if (r.code !== 0) return stop(`its deployments could not be read (wrangler deployments status, exit ${r.code}), so a gradual rollout can't be ruled out: a Worker never deployed, or the wrangler login`);
  const from = r.output.indexOf('{');
  const to = r.output.lastIndexOf('}');
  let versions: unknown;
  try {
    versions = from >= 0 && to > from ? (JSON.parse(r.output.slice(from, to + 1)) as { versions?: unknown }).versions : undefined;
  } catch {
    versions = undefined;
  }
  const list = Array.isArray(versions) ? (versions as { percentage?: unknown }[]) : null;
  if (!list || !list.length || !list.every((v) => v && typeof v === 'object' && typeof v.percentage === 'number')) return stop('wrangler deployments status printed something unexpected, so a gradual rollout can\'t be ruled out');
  if (list.length > 1) return stop(`a gradual rollout is in progress: ${list.length} versions share its traffic (${list.map((v) => `${v.percentage}%`).join(', ')}). Finish it or roll it back in the dashboard first`);
  if (list[0]!.percentage !== 100) return stop(`its one version serves ${String(list[0]!.percentage)}% of its traffic, not 100%`);
  return { ok: true, note: 'one version at 100%' };
}

/**
 * What a rollout read leaves in the step log: only its `versions` (id and share), not the rest wrangler prints (the
 * deployment's author email, its message); output that isn't that JSON is kept with any email address masked.
 */
export function rolloutLogText(r: RunResult): string {
  const from = r.output.indexOf('{');
  const to = r.output.lastIndexOf('}');
  try {
    const versions = (JSON.parse(r.output.slice(from, to + 1)) as { versions?: unknown }).versions;
    if (from >= 0 && Array.isArray(versions)) {
      const kept = versions.map((v) => (v && typeof v === 'object' ? { version_id: (v as { version_id?: unknown }).version_id, percentage: (v as { percentage?: unknown }).percentage } : v));
      return `${JSON.stringify({ versions: kept })}\n`;
    }
  } catch {
    // not that JSON: kept below, masked
  }
  return `${r.output.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, '[email]')}${r.output.endsWith('\n') || r.output === '' ? '' : '\n'}(exit ${r.code})\n`;
}

/** The demo's and the stamps site's Worker names (their gen-wrangler.ts `demoWorkerName`, `stampsWorkerName`): their configs are made inside their deploy. */
export const demoWorker = (env: string): string => `hana-id-demo-${env}`;
export const stampsWorker = (env: string): string => `hana-id-stamps-${env}`;

/**
 * The reads before each strict deploy step, by step id: `wrangler deployments status --json` of each Worker it
 * deploys, from the config its gen made (the pages: the vault's and the sign-in Worker's), or by name for the demo and
 * the stamps site (their configs are made inside their deploy step), each on the account the step deploys to.
 */
export function rolloutReads(m: Manifest, step: string, account: Readonly<Record<string, string>>): RolloutRead[] {
  const read = (worker: string, dir: string, ...args: string[]): RolloutRead => ({ worker, cmd: cmd(pnpm('--dir', dir, 'exec', 'wrangler', 'deployments', 'status', '--json', ...args), { WRANGLER_SEND_METRICS: 'false', CI: '1', ...account }) });
  switch (step) {
    case 'files':
      return [read(m.files?.workerName ?? 'the files Worker', 'apps/files')];
    case 'api':
      return [read(m.cloudflare.workerName, 'apps/api')];
    case 'pages':
      return [read('the vault Worker', 'apps/api', '-c', 'wrangler.vault.jsonc'), read('the sign-in Worker', 'apps/api', '-c', 'wrangler.auth.jsonc')];
    case 'email-issuer':
      return [read(m.emailIssuer?.cloudflare.workerName ?? 'the email-issuer Worker', 'apps/email-issuer')];
    case 'console':
      return [read(m.console?.workerName ?? 'the console Worker', 'apps/console')];
    case 'console-auth':
      return [read(m.console?.authWorkerName ?? 'the console-auth Worker', 'apps/console-auth')];
    case 'admin':
      return [read(m.admin?.workerName ?? 'the admin Worker', 'apps/admin')];
    case 'demo':
      return [read(demoWorker(m.name), 'apps/api', '--name', demoWorker(m.name))];
    case 'stamps':
      return [read(stampsWorker(m.name), 'apps/api', '--name', stampsWorker(m.name))];
    case 'watchdog':
      return [read(m.watchdog?.cloudflare.workerName ?? 'the watchdog Worker', 'apps/watchdog')];
    default:
      return [];
  }
}

/** A strict deploy step's rollout reads: a deploy step with none is a bug (its rollout would go unchecked), never a plan. */
export function strictReads(m: Manifest, step: string, account: Readonly<Record<string, string>>): RolloutRead[] {
  const reads = rolloutReads(m, step, account);
  if (!reads.length) throw new Error(`deploy:env --strict: the deploy step ${step} has no rollout read (rolloutReads), so a gradual rollout could be replaced without a question`);
  return reads;
}

/**
 * The manifest fields a custom-domain takeover depends on: each Worker's web address and the Worker that serves it (a
 * hostname moved to another Worker, or new to one, is when wrangler asks to take a custom domain over).
 */
export const ADDRESS_FIELDS: readonly string[] = [
  'apiUrl',
  'cloudflare.workerName',
  'vaultOrigin',
  'authOrigin',
  'emailIssuer.url',
  'emailIssuer.cloudflare.workerName',
  'console.origin',
  'console.workerName',
  'console.authOrigin',
  'console.authWorkerName',
  'files.origin',
  'files.workerName',
  'admin.origin',
  'admin.workerName',
  'watchdog.url',
  'watchdog.cloudflare.workerName',
];

/** A field of a manifest's raw JSON by its dotted path, as text (undefined when absent). */
const fieldOf = (raw: unknown, path: string): string | undefined => {
  let v: unknown = raw;
  for (const k of path.split('.')) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
  return v === undefined || v === null ? undefined : typeof v === 'string' ? v : JSON.stringify(v);
};

/**
 * With `--strict`: why a deploy can't go on without a terminal because of the Workers' web addresses, or nothing. wrangler
 * asks before it takes a custom domain over from another Worker, and with no terminal it says yes; that happens only
 * when an address is new to a Worker. So every ADDRESS_FIELDS value must be the same as in envs/<env>.json at the env's
 * last deploy tag (no tag, or a manifest there that can't be read: refused). `then`: the terminal command named.
 */
export function addressRefusals(o: { git: GitRun; env: string; head: string | null; manifestText: string | null; then: string }): string[] {
  const { git, env } = o;
  const prev = o.head ? previousDeployTag(git, env, o.head) : null;
  const terminal = `deploy from your terminal, where wrangler asks: ${o.then}`;
  if (!prev) return [`there is no earlier ${env} deploy tag to compare the Workers' web addresses with, so a custom domain new to a Worker can't be ruled out: ${terminal}`];
  let before: unknown;
  let now: unknown;
  try {
    const r = git(['show', `${prev}:envs/${env}.json`]);
    before = r.status === 0 ? JSON.parse(r.stdout) : undefined;
  } catch {
    before = undefined;
  }
  try {
    now = o.manifestText === null ? undefined : JSON.parse(o.manifestText);
  } catch {
    now = undefined;
  }
  if (before === undefined || now === undefined) return [`envs/${env}.json could not be read ${before === undefined ? `at ${prev}` : 'here'}, so the Workers' web addresses can't be compared: ${terminal}`];
  // Each as "<before> → <now>, <field>": the field last, so a name such as console.authOrigin is not read as a secret's
  // name followed by its value when the line is redacted for the run record and the console.
  const changed = ADDRESS_FIELDS.filter((f) => fieldOf(before, f) !== fieldOf(now, f)).map((f) => `${fieldOf(before, f) ?? '(none)'} → ${fieldOf(now, f) ?? '(none)'}, ${f}`);
  if (!changed.length) return [];
  return [`a Worker's web address or name changed since ${prev} (${changed.join('; ')}): wrangler may ask to take a custom domain over, and without a terminal it would say yes: ${terminal}`];
}

/**
 * D1141: every API cron job runs on its own minutes of the one-minute trigger (apps/api/scripts/gen-wrangler.ts), so a
 * Worker left with another schedule (`*\/15`, set by hand: triggers are the Worker's settings, not its version) would
 * silently skip most of them. `wrangler deploy` replaces the schedules with the config's and lists each in its
 * triggers block (TRIGGERS_HEADER); a missing one means the PUT failed or wrangler changed.
 */
export const API_CRON = '* * * * *';

/**
 * What wrangler 4.172.1 prints once a deploy's triggers are set (`triggersDeploy`): `Deployed <worker> triggers (<s>
 * sec)` (`formatTime`: two decimals), then one line per target, `logger.log(" ", target)`: two spaces and the target
 * (a route, a custom domain, the workers.dev URL, `schedule: <cron>` for each cron, a queue, a workflow…). With no
 * target at all it prints `No targets deployed for <worker>` instead. scripts/test/deploy-env.test.ts checks these
 * calls in the installed wrangler, so a wrangler that words them differently fails the tests before any deploy.
 */
const triggersHeader = (worker: string): RegExp => new RegExp(`^Deployed ${worker.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} triggers \\(\\d+\\.\\d{2} sec\\)$`, 'u');
/** Any worker's triggers line (to tell "another Worker's block" from "no block"). */
export const TRIGGERS_HEADER = /^Deployed \S+ triggers \(\d+\.\d{2} sec\)$/u;
const TARGET_LINE = /^ {2}(\S.*)$/u;
const SCHEDULE_TARGET = /^schedule: (.+)$/u;
/** A line that looks like a schedule anywhere else, or a target that names schedules or crons in other words. */
const SCHEDULE_ANYWHERE = /^\s*schedule:/iu;
const SCHEDULE_WORDS = /schedul|cron/iu;
/** A target's label (`schedule`, `queue`, …: words before a colon), and the shape of a place (a route, a domain, a URL). */
const TARGET_LABEL = /^([A-Za-z][A-Za-z ]*):/u;
const PLACE = /^\S*[./*]/u;
/**
 * Whether a target that isn't `schedule: <cron>` still names schedules or crons: by its label, or, with no label, in
 * its words unless it is a place (a route, a custom domain or the workers.dev URL, whose host may say "cron").
 */
const namesSchedules = (t: string): boolean => {
  const label = TARGET_LABEL.exec(t)?.[1];
  if (label !== undefined) return SCHEDULE_WORDS.test(label);
  return !PLACE.test(t) && SCHEDULE_WORDS.test(t);
};

/** The output's lines, carriage returns and trailing spaces dropped. */
const outputLines = (output: string): string[] => output.split(/\r\n|[\n\r\u2028\u2029]/u).map((l) => l.trimEnd());

/**
 * `worker`'s triggers block: the index of its one triggers line and the targets right after it (the indented lines up
 * to the first that isn't one). Null unless the output has exactly one triggers line, and it names `worker`.
 */
export function deployedTargets(output: string, worker: string): { at: number; targets: string[] } | null {
  const lines = outputLines(output);
  const at = lines.flatMap((l, i) => (TRIGGERS_HEADER.test(l) ? [i] : []));
  if (at.length !== 1 || !triggersHeader(worker).test(lines[at[0]!]!)) return null;
  const targets: string[] = [];
  for (const l of lines.slice(at[0]! + 1)) {
    const m = TARGET_LINE.exec(l);
    if (!m) break;
    targets.push(m[1]!);
  }
  return { at: at[0]!, targets };
}

/**
 * The API's deploy: as `base` judged it, and wrangler's triggers block for `worker` (the manifest's API Worker) must
 * list exactly one schedule, the one-minute trigger. Anything else fails the step: no triggers line, two, or one for
 * another Worker; a schedule line outside the block; a target in it that names schedules or crons another way;
 * another schedule, or a second one.
 */
export function judgeApiDeploy(r: RunResult, base: Verdict, worker: string): Verdict {
  if (!base.ok || r.unseen) return base;
  const see = 'See docs/operations.md "The API cron\'s call budget"';
  const block = deployedTargets(r.output, worker);
  if (block === null) {
    return {
      ok: false,
      why: `wrangler did not print one "Deployed ${worker} triggers (… sec)" line, so the API's one-minute trigger ("schedule: ${API_CRON}") can't be seen: the API is deployed, but check its trigger by hand before you go on. ${see}`,
    };
  }
  const lines = outputLines(r.output);
  const inBlock = (i: number): boolean => i > block.at && i <= block.at + block.targets.length;
  const stray = lines.find((l, i) => !inBlock(i) && SCHEDULE_ANYWHERE.test(l));
  if (stray !== undefined) return { ok: false, why: `wrangler printed a schedule line outside its triggers block ("${stray.trim().slice(0, 120)}"): its output isn't the shape this check knows. Check the API's trigger by hand. ${see}` };
  const odd = block.targets.find((t) => !SCHEDULE_TARGET.test(t) && namesSchedules(t));
  if (odd !== undefined) return { ok: false, why: `wrangler listed a trigger that names schedules or crons in words this check doesn't know ("${odd.slice(0, 120)}"). Check the API's trigger by hand. ${see}` };
  const schedules = block.targets.flatMap((t) => SCHEDULE_TARGET.exec(t)?.[1] ?? []);
  if (schedules.length === 1 && schedules[0] === API_CRON) return base;
  const saw = schedules.length ? schedules.map((c) => `"${c}"`).join(', ') : 'none';
  return { ok: false, why: `wrangler did not show the API's one-minute trigger ("schedule: ${API_CRON}"; it showed ${saw}): most cron jobs would not run. ${see}` };
}

/** The admin's gen: as any gen, and with a usage ledger it must print "feed and watcher: on". */
export function judgeAdminGen(r: RunResult, o: { ledger?: boolean } = {}): Verdict {
  const v = judgeCommand(r, 'gen', o);
  if (!v.ok) return v;
  if (o.ledger !== false && !ADMIN_FEED_ON.test(r.output)) return { ok: false, why: 'the admin gen did not print "feed and watcher: on" (its feed and watcher would be off)' };
  return v;
}

/** A D1's `wrangler d1 migrations list … --remote`: nothing pending, or which. */
export function judgeD1List(db: string): (r: RunResult) => Verdict {
  return (r) => {
    if (r.code !== 0) return { ok: false, why: `wrangler d1 migrations list ${db} --remote failed (exit ${r.code}): logged in to the env's Cloudflare account?` };
    const pending = pendingMigrations(r.output);
    if (pending === null) return { ok: false, why: `wrangler d1 migrations list ${db} --remote printed something unexpected` };
    if (pending.length > 0) return { ok: false, why: `${db} lacks ${pending.length} migration(s) of this checkout: ${pending.join(', ')}`, pending };
    return { ok: true, note: `${db}: every migration applied` };
  };
}

/** `usage-migrate <env>` without --yes (it only lists): nothing pending, or which. */
export function judgeLedgerList(env: string): (r: RunResult) => Verdict {
  return (r) => {
    const pending = new RegExp(`^pending on ${env}: (.+?) \\(run again with --yes to apply\\)`, 'mu').exec(r.output);
    if (pending) {
      const files = pending[1]!.split(', ');
      return { ok: false, why: `the Neon usage ledger lacks ${files.length} migration(s) of this checkout: ${files.join(', ')}`, pending: files };
    }
    if (r.code !== 0) return { ok: false, why: `usage-migrate ${env} failed (exit ${r.code}): .secrets/${env}/neon.json there, and Neon reachable (its allowance)?` };
    if (!new RegExp(`^${env} is up to date`, 'mu').test(r.output)) return { ok: false, why: `usage-migrate ${env} printed something unexpected` };
    return { ok: true, note: 'ledger: every migration applied' };
  };
}

/** `deploy-check <env> --skip-head` before the deploy: what the env runs now. Never fails the run. */
export function judgeRollbackPoint(env: string): (r: RunResult) => Verdict {
  return (r) => {
    const m = new RegExp(`^OK: every piece of ${env} runs ([0-9a-f]{12}(?:-dirty)?)`, 'mu').exec(r.output);
    return { ok: true, note: m ? `rollback point: every piece on ${m[1]}` : 'rollback point: not one commit, or not read (see its log)' };
  };
}

/** The rollback point's build id from its step's note, or null. */
const rollbackOf = (note: string | undefined): string | null => /every piece on (\S+)/u.exec(note ?? '')?.[1] ?? null;

// ---- the login relay's fixed route, before the pages (D984) ----

/** The step that reads it; it runs just before the pages, and only when the pages are deployed. */
export const RELAY_ROUTE_STEP = 'relay-route';
/** The request headers the pages' relay calls send (the preflight a browser makes for them). */
const RELAY_REQUEST_HEADERS = `${RELAY_ID_HEADER}, x-hana-relay-key`;

/** What the plan shows for the read. */
export const relayRouteShows = (apiUrl: string, vaultOrigin: string): string =>
  `OPTIONS ${apiUrl.replace(/\/+$/u, '')}${LOGIN_RELAY_PATH} (Origin: ${vaultOrigin}): must answer 204 allowing ${RELAY_ID_HEADER}`;

/**
 * Waits before each retry of the read (three tries over about 30 s): it runs straight after the API's `wrangler
 * deploy`, and a new version can take a few seconds to answer everywhere.
 */
export const RELAY_ROUTE_RETRY_MS: readonly number[] = [10_000, 20_000];

export interface RelayRouteOptions {
  /** The API was deployed earlier in this run: a failure then says to wait and resume, not to deploy it. */
  apiDeployedNow?: boolean;
  /** Per request. */
  timeoutMs?: number;
  retryMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The pages of this checkout call the login relay at its fixed route with the relay id in a header (D984); an API from
 * before D984 answers that route 404 without CORS, so every sign-in would fail. Asks the live API the browser's own
 * question (a preflight from the vault's origin) and passes only on 204 with RELAY_ID_HEADER among the allowed headers.
 * A network error or a 404 is asked again (RELAY_ROUTE_RETRY_MS: a version just deployed may not answer yet); any other
 * answer is final. A read: nothing is changed, no key is sent.
 */
export async function checkRelayRoute(fetchFn: typeof fetch, apiUrl: string, vaultOrigin: string, o: RelayRouteOptions = {}): Promise<Verdict> {
  const url = `${apiUrl.replace(/\/+$/u, '')}${LOGIN_RELAY_PATH}`;
  const retryMs = o.retryMs ?? RELAY_ROUTE_RETRY_MS;
  const sleep = o.sleep ?? sleepMs;
  const tries = retryMs.length + 1;
  // With the API deployed in this run: a network error or a 404 is most likely a version not answering yet; any other
  // answer is not a delay.
  const waitFix = `the API just deployed doesn't answer that route yet (${tries} tries over ${Math.round(retryMs.reduce((a, b) => a + b, 0) / 1000)} s); the pages of this checkout need it (D984): wait a minute, then resume with \`--from pages\` (the command below)`;
  const fix = o.apiDeployedNow
    ? `the pages of this checkout use that route (D984) and would break every sign-in against this API: check the API just deployed is this checkout's (\`deploy-check <env>\`), then resume with \`--from pages\``
    : `the pages of this checkout use that route (D984) and would break every sign-in against this API: deploy the API from this checkout first (\`--only api,pages\`), then the pages`;
  const ask = async (): Promise<Response | Error> => {
    try {
      return await fetchFn(url, {
        method: 'OPTIONS',
        headers: { origin: vaultOrigin, 'access-control-request-method': 'GET', 'access-control-request-headers': RELAY_REQUEST_HEADERS },
        redirect: 'manual',
        signal: AbortSignal.timeout(o.timeoutMs ?? 15_000),
      });
    } catch (e) {
      return e instanceof Error ? e : new Error(String(e));
    }
  };
  let res = await ask();
  let n = 1;
  for (const wait of retryMs) {
    if (!(res instanceof Error) && res.status !== 404) break;
    if (!(res instanceof Error)) await res.body?.cancel().catch(() => undefined);
    await sleep(wait);
    res = await ask();
    n++;
  }
  const after = n > 1 ? ` (after ${n} tries)` : '';
  if (res instanceof Error) return { ok: false, why: `OPTIONS ${url} failed${after} (${res.message}): the API's fixed login-relay route could not be checked, so the pages are not deployed${o.apiDeployedNow ? `; ${waitFix}` : ''}` };
  await res.body?.cancel().catch(() => undefined);
  const allowed = (res.headers.get('access-control-allow-headers') ?? '').split(',').map((h) => h.trim().toLowerCase());
  if (res.status !== 204) return { ok: false, why: `OPTIONS ${url} from ${vaultOrigin} answered ${res.status}, not 204${after}: ${o.apiDeployedNow && res.status === 404 ? waitFix : fix}` };
  if (!allowed.includes(RELAY_ID_HEADER)) return { ok: false, why: `OPTIONS ${url} from ${vaultOrigin} answered 204 without ${RELAY_ID_HEADER} in access-control-allow-headers: ${fix}` };
  return { ok: true, note: `the API answers ${LOGIN_RELAY_PATH} (${RELAY_ID_HEADER} allowed)${after}` };
}

// ---- the plan ----

const pnpm = (...args: string[]): string[] => ['corepack', 'pnpm', ...args];
const cmd = (argv: string[], env: Record<string, string> = {}): Cmd => ({ argv, env });

/** Whether core records reviewed NEAR contracts for the env (deploy-check's near-reviewed group). */
export const hasReviewedNear = (env: string): boolean => Object.keys(REVIEWED_NEAR_DEPLOYS[env] ?? {}).length > 0;

/**
 * Every step for the env, in order, each skipped (with why) when the manifest has no such piece. The stamps site's
 * public key comes from the manifest (`near.demoStampsPublishableKey`, D958). `treeClean`: whether git status is empty.
 */
export function planSteps(m: Manifest, o: { treeClean: () => boolean; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; strict?: boolean }): Step[] {
  const env = m.name;
  const steps: Step[] = [];
  // Every command on the API's Cloudflare account names it when the manifest does (CLOUDFLARE_ACCOUNT_ID, 2026-12-09:
  // a login that sees two accounts can't tell which otherwise). The watchdog's commands name its own account
  // (`watchdog.cloudflare.accountId`, D86: its config's account_id isn't enough for `d1 migrations list --remote`,
  // PR 273's review); preflight has refused a shell naming another account than either.
  const main = mainAccountEnv(m, {});
  const wd = watchdogAccountEnv(m, {});
  const ledger = m.usage !== undefined;
  const strict = o.strict === true;
  // With --strict every deploy step runs piped (no terminal): wrangler's --strict stops a deploy only when it can't ask.
  const add = (id: string, title: string, kind: StepKind, c: Cmd | null, skip: string | null, judge: (r: RunResult) => Verdict = kind === 'deploy' ? (strict ? (r) => judgeStrictDeploy(r, 1, `the ${id} Worker`) : (r) => judgeDeploy(r, 1)) : (r) => judgeCommand(r, kind, { ledger })) =>
    steps.push({ id, title, kind, cmd: c, skip, judge, terminal: kind === 'deploy' && !strict, ...(kind === 'deploy' && strict ? { before: strictReads(m, id, id === 'watchdog' ? wd : main) } : {}) });
  const missing = (what: string) => `envs/${env}.json has no ${what}`;

  add('install', 'install (frozen lockfile)', 'prep', cmd(pnpm('install', '--frozen-lockfile')), null);

  const genSkip: Record<(typeof GEN_APPS)[number], string | null> = {
    api: null,
    console: m.console ? null : missing('console block'),
    'email-issuer': m.emailIssuer ? null : missing('emailIssuer block'),
    watchdog: m.watchdog ? null : missing('watchdog block'),
    files: m.files ? null : missing('files block'),
    'console-auth': m.console ? null : missing('console block'),
    admin: m.admin ? null : missing('admin block'),
  };
  for (const app of GEN_APPS) {
    add(`gen-${app}`, `gen ${app}`, 'gen', cmd(pnpm('--filter', `@hana-id/${app}`, 'gen', env), app === 'watchdog' ? wd : main), genSkip[app], app === 'admin' ? (r) => judgeAdminGen(r, { ledger }) : undefined);
  }

  steps.push({
    id: 'tree-clean',
    title: 'tree still clean after gen',
    kind: 'preflight',
    cmd: null,
    internal: () => (o.treeClean() ? { ok: true } : { ok: false, why: 'the tree has uncommitted or untracked changes after gen: a deploy from it would be stamped -dirty' }),
    skip: null,
    judge: () => ({ ok: true }),
    terminal: false,
  });
  add('rollback-point', 'what the env runs now (rollback point)', 'preflight', cmd(pnpm('--filter', '@hana-id/scripts', 'run', 'deploy-check', env, '--skip-head'), main), null, judgeRollbackPoint(env));
  for (const t of d1Targets(m, [...GROUPS])) {
    const dir = t.dir.slice(repoRoot.length + 1);
    add(`migrations-${t.group}`, `pending migrations: ${t.name}`, 'preflight', cmd(pnpm('--dir', dir, 'exec', 'wrangler', 'd1', 'migrations', 'list', t.db, '--remote'), { WRANGLER_SEND_METRICS: 'false', CI: '1', ...(t.group === 'watchdog' ? wd : main) }), null, judgeD1List(t.db));
  }
  add('migrations-ledger', 'pending migrations: Neon usage ledger', 'preflight', cmd(pnpm('--filter', '@hana-id/scripts', 'run', 'usage-migrate', env)), m.usage ? null : missing('usage block'), judgeLedgerList(env));
  add('reviewed-near-before', 'reviewed NEAR contracts (before the pages)', 'preflight', cmd(pnpm('--filter', '@hana-id/scripts', 'run', 'deploy-check', env, '--only', 'near-reviewed')), hasReviewedNear(env) ? null : `core records no reviewed NEAR contracts for ${env}`, (r) => judgeCommand(r, 'check'));

  // --strict: `--strict` appended (pnpm passes it to the script's last command: the wrapper, or demo's and stamps' own
  // `wrangler deploy`); the pages' script runs two deploys, so it has its own strict twin, `deploy:pages:strict`.
  const deploy = (app: string, script = 'deploy') => (!strict ? pnpm('--filter', `@hana-id/${app}`, 'run', script) : script === 'deploy:pages' ? pnpm('--filter', `@hana-id/${app}`, 'run', 'deploy:pages:strict') : pnpm('--filter', `@hana-id/${app}`, 'run', script, '--strict'));
  add('files', 'deploy files', 'deploy', cmd(deploy('files'), main), genSkip.files);
  add('api', 'deploy api', 'deploy', cmd(deploy('api'), main), null, (r) => judgeApiDeploy(r, strict ? judgeStrictDeploy(r, 1, 'the api Worker') : judgeDeploy(r, 1), m.cloudflare.workerName));
  const pagesSkip = m.vaultOrigin && m.authOrigin ? null : missing('vaultOrigin and authOrigin');
  // A read, not a deploy: the live API (just deployed, or already there with --only pages / --from pages) must answer
  // the pages' relay route before they go live (D984; PR 243's review).
  steps.push({
    id: RELAY_ROUTE_STEP,
    title: 'the API answers the login relay route the pages use (D984)',
    kind: 'preflight',
    cmd: null,
    internal: ({ deployed }) => checkRelayRoute(o.fetch ?? fetch, m.apiUrl, m.vaultOrigin!, { apiDeployedNow: deployed.includes('api'), ...(o.sleep ? { sleep: o.sleep } : {}) }),
    shows: m.vaultOrigin ? relayRouteShows(m.apiUrl, m.vaultOrigin) : '',
    skip: pagesSkip,
    judge: () => ({ ok: true }),
    terminal: false,
  });
  add('pages', 'deploy pages (vault, then sign-in)', 'deploy', cmd(deploy('api', 'deploy:pages'), main), pagesSkip, strict ? (r) => judgeStrictDeploy(r, 2, 'the vault Worker') : (r) => judgeDeploy(r, 2));
  add('email-issuer', 'deploy email-issuer', 'deploy', cmd(deploy('email-issuer'), main), genSkip['email-issuer']);
  add('console', 'deploy console', 'deploy', cmd(deploy('console'), main), genSkip.console);
  add('console-auth', 'deploy console-auth', 'deploy', cmd(deploy('console-auth'), main), genSkip['console-auth']);
  add('admin', 'deploy admin', 'deploy', cmd(deploy('admin'), main), genSkip.admin);
  const devOnly = isDevEnv(env) ? null : `${env} is not a sandbox*/local* env: the demo sites run on those only`;
  add('demo', 'deploy demo', 'deploy', cmd(deploy('demo'), { HANA_DEMO_ENV: env, ...main }), devOnly);
  const key = m.near?.demoStampsPublishableKey;
  add('stamps', 'deploy stamps', 'deploy', cmd(deploy('stamps'), { HANA_STAMPS_ENV: env, ...(key ? { HANA_STAMPS_PUBLISHABLE_KEY: key } : {}), ...main }), devOnly ?? (m.near?.demoStamps ? null : missing('near.demoStamps')));
  add('watchdog', 'deploy watchdog', 'deploy', cmd(deploy('watchdog'), wd), genSkip.watchdog);

  const check = (...args: string[]) => cmd(pnpm('--filter', '@hana-id/scripts', 'run', 'deploy-check', env, ...args));
  add('check', 'check: every piece on this commit, D1 migrations', 'check', { ...check('--d1'), env: main }, null);
  add('check-watchdog', 'check: watchdog', 'check', { ...check('--only', 'watchdog', '--d1'), env: wd }, genSkip.watchdog);
  add('check-near-reviewed', 'check: reviewed NEAR contracts', 'check', check('--only', 'near-reviewed'), hasReviewedNear(env) ? null : `core records no reviewed NEAR contracts for ${env}`);
  return steps;
}

/** The plan's steps, one line each, as deploy:env prints them (deploy:all shows the same, D1051). */
export function planListing(steps: readonly Step[]): string[] {
  return steps.map((s, i) => {
    const what = s.cmd ? showCmd(s.cmd) : (s.shows ?? '(git status: nothing uncommitted or untracked)');
    return `  ${String(i + 1).padStart(2)}  ${s.kind.padEnd(9)} ${s.id.padEnd(22)} ${s.skip ? `skip: ${s.skip}` : what}`;
  });
}

/** Skips the deploy and check steps `--from` / `--only` leave out. */
export function selectSteps(steps: Step[], sel: { from?: string; only?: string[] }): Step[] {
  if (sel.from === undefined && sel.only === undefined) return steps;
  const order = steps.filter((s) => SELECTABLE.includes(s.id)).map((s) => s.id);
  const keep = sel.only ? new Set(sel.only) : new Set(order.slice(order.indexOf(sel.from!)));
  const why = sel.only ? 'not in --only' : `before --from ${sel.from}`;
  // The watchdog's D1 is read with its deploy or its check only: on an env whose watchdog has its own Cloudflare login
  // (D86), a run without both leaves it out entirely.
  const watchdogOut = !keep.has('watchdog') && !keep.has('check-watchdog');
  return steps.map((s) => {
    if (s.skip !== null) return s;
    if (SELECTABLE.includes(s.id) && !keep.has(s.id)) return { ...s, skip: why };
    if (s.id === 'migrations-watchdog' && watchdogOut) return { ...s, skip: 'the watchdog is neither deployed nor checked in this run' };
    if (s.id === RELAY_ROUTE_STEP && !keep.has('pages')) return { ...s, skip: 'the pages are not deployed in this run' };
    return s;
  });
}

/** A command as the person would type it (an env value whose name holds KEY shown cut, as the gens show keys). */
export function showCmd(c: Cmd): string {
  const env = Object.entries(c.env)
    .filter(([k]) => k !== 'WRANGLER_SEND_METRICS' && k !== 'CI')
    .map(([k, v]) => `${k}=${/KEY/u.test(k) ? `${v.slice(0, 12)}…` : v} `)
    .join('');
  return `${env}${c.argv.join(' ')}`;
}

// ---- the checks before anything runs ----

export type GitRun = (args: string[]) => { status: number; stdout: string };

export interface Preflight {
  refusals: string[];
  warnings: string[];
  manifest: Manifest | null;
  head: string | null;
  tree: string | null;
  /** How HEAD qualifies: origin/develop, or the deploy tags on it. */
  why: string | null;
  stamp: Stamp | null;
  /** Notes for the plan (what changed since the env's last deploy tag). */
  notes: string[];
}

const git1 = (git: GitRun, args: string[]): string | null => {
  const r = git(args);
  return r.status === 0 ? r.stdout.trim() : null;
};

/** The paths a deploy can't do by itself: a contract upgrade (manual, the council) and migrations (manual). */
export const MANUAL_PATHS = ['contracts/hana-signer', 'apps/api/migrations', 'apps/api/migrations-usage', 'apps/console/migrations', 'apps/email-issuer/migrations', 'apps/watchdog/migrations'];

/** The newest `<env>-YYYY-MM-DD` tag below HEAD (not on it), or null. */
export function previousDeployTag(git: GitRun, env: string, head: string): string | null {
  const re = deployTagRe(env);
  const onHead = new Set((git1(git, ['tag', '--points-at', head]) ?? '').split('\n').filter(Boolean));
  const tags = (git1(git, ['tag', '--list', `${env}-*`, '--merged', head, '--sort=-v:refname']) ?? '').split('\n').filter((t) => re.test(t) && !onHead.has(t));
  return tags[0] ?? null;
}

/**
 * Everything checked before anything runs, from local files and git only (so a dry run checks it too): the manifest
 * (exists, testnet, the schema), the environment, the tree, the commit, the verify record and the stamps key.
 */
/**
 * The pre-flight's refusals for the manifest's preview blocks (exported for its tests, which hand it manifests that
 * skipped the schema): `evm.preview` outside a dev env or with a chain unpinned or awaiting (evmPreviewPinProblems
 * repeats the dev-env refusal, defence in depth: each message once), and the staff mainnet demo's
 * `evm.mainnet.preview` likewise (a testnet dev env, each chain pinned and not awaiting the Tech Lead's re-derive), as
 * the pages' build and `gen api` refuse them.
 */
export function previewRefusals(m: Manifest, pins: Readonly<Record<number, string>>, awaiting: readonly number[] = PERMIT2_PINS_AWAITING_TECH_LEAD): string[] {
  const devEnv = evmPreviewDevEnvProblem(m);
  return [...new Set([...(devEnv ? [devEnv] : []), ...evmPreviewPinProblems(m, pins, awaiting)]), ...evmMainnetPreviewPinProblems(m, pins, awaiting)];
}

export function preflight(o: {
  env: string;
  manifestText: string | null;
  processEnv: NodeJS.ProcessEnv;
  git: GitRun;
  readStamp: (tree: string) => Stamp | null;
  now: number;
  skipVerifyReason: string | undefined;
  stampsSelected: boolean;
  /** The command named in the testnet refusal (deploy:prepare and deploy:migrate share these checks, D989). */
  command?: string;
  /** Tests only: the pinned Permit2 code hashes an `evm.preview` block is checked against (default core's PERMIT2_CODE_HASHES). */
  permit2Pins?: Readonly<Record<number, string>>;
  /** Tests only: the Permit2 pins awaiting the Tech Lead's check (default core's PERMIT2_PINS_AWAITING_TECH_LEAD). */
  permit2Awaiting?: readonly number[];
  /**
   * The `.env` files' names (dotEnvScanOf(deps)): one setting WRANGLER_ENDPOINT_REFUSED is refused (D1159). Required,
   * so a new caller can't leave the files out by accident; a command that runs no wrangler passes NO_DOTENV_SCAN.
   */
  dotEnv: DotEnvScan;
}): Preflight {
  const out: Preflight = { refusals: [], warnings: [], manifest: null, head: null, tree: null, why: null, stamp: null, notes: [] };
  const { env } = o;
  if (o.manifestText === null) out.refusals.push(`envs/${env}.json does not exist`);
  else {
    let raw: unknown;
    try {
      raw = JSON.parse(o.manifestText);
    } catch {
      raw = undefined;
      out.refusals.push(`envs/${env}.json is not JSON`);
    }
    const network = (raw as { network?: unknown } | undefined)?.network;
    if (raw !== undefined && network !== 'testnet') out.refusals.push(`envs/${env}.json is on ${JSON.stringify(network)}, not testnet: ${o.command === undefined ? 'deploy:env deploys' : `${o.command} acts on`} testnet envs only, never mainnet`);
    else if (raw !== undefined) {
      try {
        out.manifest = parseManifest(env, o.manifestText);
      } catch (e) {
        out.refusals.push(`envs/${env}.json does not pass the manifest schema: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 300)}`);
      }
    }
    // The schema allows testnet only today; checked again on what it returned, so a schema that one day admits another
    // network doesn't let this script deploy to it (D958).
    if (out.manifest && out.manifest.network !== 'testnet') {
      out.refusals.push(`envs/${env}.json is not testnet`);
      out.manifest = null;
    }
  }

  // The EVM preview's switch (D1076, on for sandbox-dev): only in a local*/sandbox* env, and only on chains whose
  // Permit2 code hash is pinned. The auth Worker's config (`gen api`, pages-wrangler) and the pages' build (packages/web
  // gen-envs, inside the pages step, after the API is deployed) refuse the same at their steps: refused here, nothing
  // runs. deploy:prepare, deploy:migrate and deploy:all share this pre-flight.
  if (out.manifest) out.refusals.push(...previewRefusals(out.manifest, o.permit2Pins ?? PERMIT2_CODE_HASHES, o.permit2Awaiting));

  for (const k of WRANGLER_ENV_REFUSED) if (o.processEnv[k] !== undefined) out.refusals.push(`${k} is set: it changes what wrangler deploys from a config; unset it`);
  out.refusals.push(...endpointRefusals(o.processEnv, o.dotEnv));
  // The manifest's Cloudflare accounts, which every command on them is given (D989 follow-up): a shell naming another
  // one is refused, never overridden either way. The gens of both always run, so both are checked: with the watchdog
  // on its own account, the shell's CLOUDFLARE_ACCOUNT_ID must be unset.
  if (out.manifest) {
    const m = out.manifest;
    for (const named of [mainAccountEnv, watchdogAccountEnv]) {
      try {
        named(m, o.processEnv);
      } catch (e) {
        // No API account in the manifest and the watchdog on its own (PR 273's re-check): the shell's value can't
        // serve both, so the fix is naming the API's account in the manifest, not setting the shell's.
        const noMain = named === watchdogAccountEnv && m.cloudflare.accountId === undefined;
        out.refusals.push(noMain ? `${(e as Error).message} The API's account can't come from the shell while the watchdog has its own: name cloudflare.accountId in envs/${env}.json (each command is then given its own account).` : (e as Error).message);
      }
    }
  }

  const key = out.manifest?.near?.demoStampsPublishableKey;
  const shell = o.processEnv.HANA_STAMPS_PUBLISHABLE_KEY;
  if (o.stampsSelected && out.manifest?.near?.demoStamps && isDevEnv(env) && !key) {
    out.refusals.push(`envs/${env}.json has near.demoStamps but no near.demoStampsPublishableKey: add the stamps site's public pk_test_ key there (docs/operations.md "Hosted stamps demo"), or leave stamps out with --only`);
  }
  if (shell !== undefined && key !== undefined && shell.trim() !== key) {
    out.refusals.push(`HANA_STAMPS_PUBLISHABLE_KEY is set to another key than envs/${env}.json's near.demoStampsPublishableKey: unset it (the manifest's is used)`);
  }

  const head = git1(o.git, ['rev-parse', '--verify', 'HEAD']);
  const tree = git1(o.git, ['rev-parse', '--verify', 'HEAD^{tree}']);
  const status = git1(o.git, ['status', '--porcelain=v1', '--untracked-files=normal']);
  if (head === null || tree === null || status === null) {
    out.refusals.push('not a git checkout (git rev-parse HEAD / git status failed)');
    return out;
  }
  out.head = head;
  out.tree = tree;
  if (status !== '') out.refusals.push('the tree has uncommitted or untracked changes (git status): deploy from a clean checkout');

  const develop = git1(o.git, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/develop^{commit}']);
  const tags = deployTagsOn(o.git, env, head);
  const reasons = [...(develop === head ? ['origin/develop (as of your last git fetch)'] : []), ...tags.map((t) => `tag ${t}`)];
  if (reasons.length === 0) {
    out.refusals.push(
      `HEAD ${head.slice(0, 12)} is neither origin/develop${develop ? ` (${develop.slice(0, 12)} as of your last git fetch)` : ' (no such ref: git fetch origin)'} nor tagged ${env}-YYYY-MM-DD: check out what goes live (git fetch origin, then develop with git pull --ff-only, or the tag)`,
    );
  } else out.why = reasons.join(', ');

  if (o.skipVerifyReason !== undefined) {
    out.warnings.push(`--skip-verify-check: deploying without a recorded \`pnpm verify --full\` pass on this tree. Reason given: ${o.skipVerifyReason}`);
  } else {
    out.stamp = o.readStamp(tree);
    const problem = stampProblem(out.stamp, { tree, now: o.now });
    if (problem) out.refusals.push(`${problem} (or, knowingly, --skip-verify-check "<reason>")`);
  }

  const prev = previousDeployTag(o.git, env, head);
  if (prev) {
    const changed = (git1(o.git, ['diff', '--name-only', '--no-renames', prev, head, '--', ...MANUAL_PATHS]) ?? '').split('\n').filter(Boolean);
    const contract = changed.filter((f) => f.startsWith('contracts/hana-signer/'));
    const migrations = changed.filter((f) => /\/migrations(?:-usage)?\/\d{4}_[^/]+\.sql$/u.test(f));
    if (contract.length) out.warnings.push(`contracts/hana-signer changed since ${prev} (${contract.length} file(s)): a contract upgrade is manual: the council's steps, from corepack pnpm contract:prepare ${env} (docs/operations.md "Upgrading the contract"). This script doesn't deploy or detect it: make sure it is done or not needed before you go on, unless the release's own section in docs/operations.md puts the contract after this deploy (the v5 to v7 upgrade does)`);
    out.notes.push(migrations.length ? `migration files changed since ${prev}: ${migrations.join(', ')} (the pre-flight asks each database which are pending)` : `no migration file changed since ${prev}`);
  } else out.notes.push(`no earlier ${env}-YYYY-MM-DD tag below HEAD to compare with`);
  return out;
}

// ---- the run ----

export const fmt = (ms: number): string => (ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}s`);

/** The summary table: step, result, duration. */
export function summaryTable(rows: string[][]): string {
  const head = ['step', 'result', 'duration'];
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (r: string[]) => r.map((c, i) => c.padEnd(w[i]!)).join('  ').trimEnd();
  return [line(head), line(w.map((n) => '-'.repeat(n))), ...rows.map(line)].join('\n');
}

/** Quotes a value for a POSIX shell. */
const sh = (v: string): string => (/^[\w@%+=:,./-]+$/u.test(v) ? v : `'${v.replace(/'/gu, `'\\''`)}'`);

export interface RunOptions {
  /** Run on the terminal (deploy steps): see `terminalRunner`. */
  terminal: boolean;
  /** Only return the output: copy it to neither the terminal nor the step log (the caller logs what it keeps). */
  quiet?: boolean;
}

export interface DeployEnvDeps {
  /**
   * The noted names `.env` files set (default: the files, even when `env` is given; `null` reads none, for tests that
   * must not see this checkout's files): see dotEnvScanOf.
   */
  dotEnv?: DotEnvScan | null;
  /** envs/<env>.json's text, or null when there is none. */
  readManifestText?: (env: string) => string | null;
  /** Tests only: the pinned Permit2 code hashes the pre-flight checks an `evm.preview` block against (default core's). */
  permit2Pins?: Readonly<Record<number, string>>;
  /** Tests only: the Permit2 pins awaiting the Tech Lead's check the pre-flight refuses (default core's). */
  permit2Awaiting?: readonly number[];
  git?: GitRun;
  /** The recorded `verify --full` pass of a tree. */
  readStamp?: (tree: string) => Stamp | null;
  env?: NodeJS.ProcessEnv;
  /** Runs one command from the repository root; its output to the terminal and to `logPath`. */
  run?: (c: Cmd, logPath: string, o: RunOptions) => Promise<RunResult>;
  /** Asks the one question; returns the answer. */
  ask?: (question: string) => Promise<string>;
  /** Whether there is a terminal to ask on (stdin is a TTY); without one and without --yes the run is refused (D989). */
  interactive?: () => boolean;
  log?: (line: string) => void;
  /**
   * The log folder (made on first use). Default: the run's folder under .secrets/<env>/runs/ (D1086; 0700, its files
   * 0600), where the CLI's run record keeps it too.
   */
  logDir?: () => string;
  /**
   * What the run does, as data (D1086): its start, each step's start and verdict, the deploy tag, its end. For the
   * deploy console; nothing else changes without it. Never a command's output or an env value.
   */
  onEvent?: OnEvent;
  now?: () => number;
  /** True once the person pressed Ctrl-C. */
  interrupted?: () => boolean;
  /** For the read of the API's login relay route before the pages, and its waits between tries. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** The git commands that write: the deploy tag and its push, after a pass (D1051). */
  gitWrite?: GitWrite;
  /**
   * The commit and tree a caller confirmed (deploy:all, PR 381's review, M2): any other HEAD or tree now is refused
   * before anything runs, so a HEAD moved while the database changes ran never reaches the Workers.
   */
  expect?: { head: string; tree: string };
}

/** The exit status for a child ended by a signal: 128 + its number, as a shell reports it. */
export function signalStatus(signal: NodeJS.Signals | null): number {
  if (!signal) return 1;
  const n = (osConstants.signals as Record<string, number | undefined>)[signal];
  return n === undefined ? 1 : 128 + n;
}

/** A child process's environment: this one without WRANGLER_ENV_REFUSED, plus the command's own, wrangler's log settings pinned (wrangler-env.ts). */
function childEnv(base: NodeJS.ProcessEnv, c: Cmd): NodeJS.ProcessEnv {
  const out = { ...base };
  for (const k of WRANGLER_ENV_REFUSED) delete out[k];
  return wranglerChildEnv(out, c.env);
}

/**
 * The runner for the steps that don't deploy (install, the gens, the pre-flight, the checks): no shell (the argv as
 * given), stdin inherited (`stdin: 'ignore'`: closed, as the deploy console runs every step), stdout and stderr teed to
 * the terminal and the step's log and kept for the verdict. None of these asks a question: the gens don't run wrangler,
 * and the pre-flight's and the checks' wrangler runs only read.
 */
export function spawnRunner(c: Cmd, logPath: string, opts: { cwd?: string; env?: NodeJS.ProcessEnv; out?: NodeJS.WritableStream; err?: NodeJS.WritableStream; stdin?: 'inherit' | 'ignore'; quiet?: boolean } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const file = createWriteStream(logPath, { flags: 'a', mode: 0o600 });
    if (!opts.quiet) file.write(`$ ${showCmd(c)}\n`);
    const chunks: string[] = [];
    const child = spawn(c.argv[0]!, c.argv.slice(1), { cwd: opts.cwd ?? repoRoot, env: childEnv(opts.env ?? process.env, c), stdio: [opts.stdin ?? 'inherit', 'pipe', 'pipe'] });
    const tee = (to: NodeJS.WritableStream) => (b: Buffer) => {
      if (!opts.quiet) {
        to.write(b);
        file.write(b);
      }
      chunks.push(b.toString('utf8'));
    };
    child.stdout!.on('data', tee(opts.out ?? process.stdout));
    child.stderr!.on('data', tee(opts.err ?? process.stderr));
    let started = true;
    child.on('error', (e) => {
      started = false;
      chunks.push(`deploy:env: could not start ${c.argv[0]}: ${e.message}\n`);
      file.end(() => resolve({ code: 127, output: chunks.join('') }));
    });
    child.on('close', (code, signal) => {
      if (!started) return;
      file.end(() => resolve({ code: code ?? signalStatus(signal), output: chunks.join('') }));
    });
  });
}

/** Removes terminal colour and cursor codes and carriage returns from a terminal log. */
export const plainText = (raw: string): string =>
  raw
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/gu, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\][^\u0007]*\u0007/gu, '')
    .replace(/\r/gu, '');

/** BSD script(1), which macOS ships: runs a command on a new pseudo-terminal and copies everything to a file. */
export const SCRIPT_BIN = '/usr/bin/script';

/**
 * The runner for the deploy steps (H1 of PR 188's review). wrangler asks before it overwrites what was changed in the
 * dashboard or a gradual rollout, but only when its stdin and stdout are both terminals; with its output piped it
 * answers its own questions "yes" (wrangler 4.172.1 `confirm`: `fallbackValue: true` when `isNonInteractiveOrCI()`).
 * So a deploy runs on the terminal, as by hand:
 *
 * - on macOS, through `script -q <log> <argv…>` (no shell: script runs the argv itself): the command gets a terminal of
 *   its own, everything it prints is shown and copied to the step's log (0600), and script exits with the command's
 *   status. The log is then read back, so "Deploy refused", "Aborting deploy" and the missing "Current Version ID:"
 *   of a declined question are still recognised (`judgeDeploy`);
 * - elsewhere (no BSD script), with stdin, stdout and stderr inherited: the step is judged by its exit status only
 *   (`unseen`), and its log says the output went to the terminal (the wrapper's refusals exit 1, so they still stop
 *   the run; a question answered "no" exits 0 and is NOT noticed: the summary says so).
 */
export function terminalRunner(
  c: Cmd,
  logPath: string,
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; useScript?: boolean; stdio?: 'inherit' | 'ignore'; readLog?: (path: string) => string } = {},
): Promise<RunResult> {
  const useScript = opts.useScript ?? (process.platform === 'darwin' && existsSync(SCRIPT_BIN));
  return new Promise((resolve) => {
    // script(1) opens the log with the default mode (0644): made 0600 first, and script truncates it in place.
    writeFileSync(logPath, useScript ? '' : `$ ${showCmd(c)}\n(its output went to the terminal only: no script(1) here to copy it)\n`, { mode: 0o600 });
    const argv = useScript ? [SCRIPT_BIN, '-q', logPath, ...c.argv] : c.argv;
    const child = spawn(argv[0]!, argv.slice(1), { cwd: opts.cwd ?? repoRoot, env: childEnv(opts.env ?? process.env, c), stdio: opts.stdio ?? 'inherit' });
    let done = false;
    const finish = (code: number, extra = '') => {
      if (done) return;
      done = true;
      let output = extra;
      try {
        chmodSync(logPath, 0o600);
      } catch {
        // no log
      }
      if (!useScript) return resolve({ code, output, unseen: true });
      try {
        output = plainText((opts.readLog ?? ((p: string) => readFileSync(p, 'utf8')))(logPath)) + extra;
      } catch {
        // no log: no "Current Version ID:" either, so a deploy fails
      }
      resolve({ code, output });
    };
    child.on('error', (e) => finish(127, `deploy:env: could not start ${argv[0]}: ${e.message}\n`));
    child.on('close', (code, signal) => finish(code ?? signalStatus(signal)));
  });
}

/** Asks one question on the terminal; '' when there is no answer (end of input, Ctrl-C). deploy:migrate asks with it too. */
export async function askOnTerminal(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const abort = new AbortController();
  rl.on('SIGINT', () => abort.abort()); // Ctrl-C at the question: stop, nothing run
  try {
    return await rl.question(question, { signal: abort.signal });
  } catch {
    return '';
  } finally {
    rl.close();
  }
}

/** The plan's lines about the recorded `verify --full` pass (deploy:prepare prints the same). */
export function verifyLines(stamp: Stamp): string[] {
  const runs = stamp.runs > 1 ? `, assembled from ${stamp.runs} runs (--resume), the oldest part from ${stamp.oldestPassAt}` : '';
  const out = [`  verify:   \`verify --full\` passed on ${stamp.commit.slice(0, 12)} (this tree) at ${stamp.finishedAt}${runs}`];
  for (const k of stamp.skipped) out.push(`  verify:   that run skipped ${k}`);
  for (const t of stamp.flaky) out.push(`  verify:   passed only on a retry: ${t}`);
  // An assembled pass went past them (--resume); a pass of one run came after them (D985).
  const after = stamp.runs > 1 ? 'passed on resume' : 'then one run passed every step';
  for (const t of stamp.earlierFailures) out.push(`  verify:   failed in an earlier run, ${after}: ${t}`);
  return out;
}

/**
 * Variables that change where a deploy goes, who it acts as, which API it calls, how it connects or what it builds;
 * the plan names any that are set, in the shell or in a `.env` file wrangler loads, never their values (several carry
 * credentials: an API token or key, Access secrets, CLOUDFLARE_API_HEADERS, which wrangler adds to every API call).
 * deploy:all's confirmation code covers the names set. The wrangler ones are those of wrangler 4.172.1 that change the
 * account, the API endpoint, the login, the credentials or the built code (PR 527's review, LOW-3; PR 528's security
 * review), with the old CF_* names it still reads when the new one is unset: the login (CLOUDFLARE_AUTH_PROFILE picks
 * another saved login, CLOUDFLARE_AUTH_USE_KEYRING the store it is read from; the account is pinned, so the worst case
 * is a refusal), the OAuth client id and Access (a deploy with no saved login starts the login flow), the bundle (build
 * conditions, platform, NODE_ENV) and the connection (Node's proxy and TLS variables, both cases of the proxy ones).
 * The settings that send the API calls or the login elsewhere (base URL, staging, compliance region, auth domain and
 * URL, token URL) are refused instead (WRANGLER_ENDPOINT_REFUSED, D1159).
 */
export const NOTED_VARIABLES = [
  'HANA_STAMPS_ORIGIN',
  'HANA_DEMO_ORIGIN',
  'HANA_DEMO_PUBLISHABLE_KEY',
  'CLOUDFLARE_ACCOUNT_ID',
  'CF_ACCOUNT_ID',
  'CLOUDFLARE_API_TOKEN',
  'CF_API_TOKEN',
  'CLOUDFLARE_API_KEY',
  'CF_API_KEY',
  'CLOUDFLARE_EMAIL',
  'CF_EMAIL',
  'CLOUDFLARE_AUTH_PROFILE',
  'CLOUDFLARE_AUTH_USE_KEYRING',
  'CLOUDFLARE_API_HEADERS',
  'WRANGLER_CLIENT_ID',
  'WRANGLER_CF_AUTHORIZATION_TOKEN',
  'CLOUDFLARE_ACCESS_CLIENT_ID',
  'CLOUDFLARE_ACCESS_CLIENT_SECRET',
  'WRANGLER_BUILD_CONDITIONS',
  'WRANGLER_BUILD_PLATFORM',
  'NODE_ENV',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'NODE_EXTRA_CA_CERTS',
  'NODE_TLS_REJECT_UNAUTHORIZED',
] as const;

/** The names a `.env` file is scanned for: the noted ones, and the refused endpoint settings (D1159). */
export const DOTENV_SCANNED: readonly string[] = [...NOTED_VARIABLES, ...WRANGLER_ENDPOINT_REFUSED];

/** The noted names `.env` files set, as `<repo path>:<NAME>` (names only); see defaultDotEnvScan. */
export type DotEnvScan = () => string[];

/**
 * The noted names a `.env`/`.env.*` file in an app's folder sets (`apps/<app>`, where every wrangler of a deploy runs;
 * wrangler loads `.env` and `.env.local` there into its own environment, PR 528's security review, M1), as
 * `apps/api/.env:NAME`; an unreadable file as `apps/api/.env:(unreadable)`. Never a value.
 */
export const defaultDotEnvScan: DotEnvScan = () => {
  const apps = join(repoRoot, 'apps');
  let dirs: string[] = [];
  try {
    dirs = readdirSync(apps, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(apps, d.name));
  } catch {
    // no apps folder: nothing to read
  }
  return dotEnvAssigned(DOTENV_SCANNED, dirs, (d) => readdirSync(d), (f) => readFileSync(f, 'utf8')).map((a) => `${relative(repoRoot, a.file)}:${a.name ?? '(unreadable)'}`);
};

/** The scan that reads no file: what `dotEnv: null` means (a test's explicit opt-out). */
export const NO_DOTENV_SCAN: DotEnvScan = () => [];

/**
 * The scan a command uses: `dotEnv` when given; none when it is `null` (the only way to skip it); otherwise the files.
 * An injected `env` alone doesn't skip the scan (PR 528's review): a `.env` file wrangler loads acts whatever the
 * shell holds, so a caller that passes its own environment still has the files read.
 */
export const dotEnvScanOf = (deps: { dotEnv?: DotEnvScan | null }): DotEnvScan => (deps.dotEnv === null ? NO_DOTENV_SCAN : (deps.dotEnv ?? defaultDotEnvScan));

/** A scan entry's file and name (`apps/api/.env:NAME`; the name is `(unreadable)` for a file that can't be read). */
const entryOf = (e: string): { file: string; name: string } => {
  const at = e.lastIndexOf(':');
  return { file: e.slice(0, at), name: e.slice(at + 1) };
};
const isEndpointName = (name: string): boolean => (WRANGLER_ENDPOINT_REFUSED as readonly string[]).includes(name);

/**
 * The refusals for wrangler's endpoint settings (D1159): each of WRANGLER_ENDPOINT_REFUSED set in the shell, or in a
 * `.env` file wrangler loads (WRANGLER_LOADED_DOTENV: `.env`, `.env.local`; a `.env.example` is never loaded, so never
 * refuses), and such a file that can't be read (it could set one). Names only, never a value.
 */
export function endpointRefusals(processEnv: NodeJS.ProcessEnv, scan: DotEnvScan): string[] {
  const out = WRANGLER_ENDPOINT_REFUSED.filter((k) => processEnv[k] !== undefined).map((k) => wranglerEndpointRefusal(k, 'in the shell'));
  for (const { file, name } of scan().map(entryOf)) {
    if (!(WRANGLER_LOADED_DOTENV as readonly string[]).includes(basename(file))) continue;
    if (isEndpointName(name)) out.push(wranglerEndpointRefusal(name, `in ${file}`));
    else if (name === '(unreadable)') out.push(unreadableDotEnv(file));
  }
  return out;
}

/** The noted names that are set: the shell's (NOTED_VARIABLES order), then the `.env` files' (`file:NAME`; the refused endpoint settings are refusals, not notes). */
export function notedNames(processEnv: NodeJS.ProcessEnv, scan: DotEnvScan): string[] {
  return [...NOTED_VARIABLES.filter((k) => processEnv[k] !== undefined), ...scan().filter((e) => !isEndpointName(entryOf(e).name))];
}

/**
 * The plan's line naming them, or null for none. The names come last (PR 528's review, N1): the run record's redact
 * reads a secret-looking name followed by more words as `name value`, and cut "(values not shown)" off the line.
 */
export function shellLine(names: readonly string[], env: string): string | null {
  return names.length ? `  shell:    set here or in a .env file wrangler loads (file:NAME), passed to every command, values not shown; check they are meant for ${env}: ${names.join(', ')}` : null;
}

/**
 * What the plan says with `--strict` (D1094; the deploy console's Worker leg): wrangler 4.172.1's `--strict` stops a
 * deploy only when it can't ask, so the deploys run piped; its two questions with no strict stop are checked first.
 */
export const STRICT_PLAN_LINES: readonly string[] = [
  '',
  '!!! --strict: every Worker deploy runs `wrangler deploy --strict` without a terminal, so wrangler asks nothing.',
  '    A Worker changed outside our deploy (in the dashboard, through the script API, a secret with the name of one of',
  '    our settings, a Workflow of another Worker) stops its step: nothing uploaded for it, the run stops there.',
  '    The two questions with no strict stop are checked first: each Worker\'s `wrangler deployments status` must show',
  '    one version at 100% (a gradual rollout stops its step before the upload), and the Workers\' web addresses and',
  '    names must be those of the last deploy tag (custom domains are refused anyway: every Worker on workers.dev).',
  '    A stop is finished in a terminal without --strict, where wrangler asks (docs/operations.md "Deploy console").',
];

/** The manifest's addresses the Worker steps deploy to (each gen makes a Custom Domain of one off workers.dev). */
export const strictOrigins = (m: Manifest): [string, string | undefined][] => [
  ['apiUrl', m.apiUrl],
  ['vaultOrigin', m.vaultOrigin],
  ['authOrigin', m.authOrigin],
  ['emailIssuer.url', m.emailIssuer?.url],
  ['console.origin', m.console?.origin],
  ['console.authOrigin', m.console?.authOrigin],
  ['files.origin', m.files?.origin],
  ['admin.origin', m.admin?.origin],
  ['watchdog.url', m.watchdog?.url],
];

/**
 * Why `--strict` is refused here, or nothing (PR 452's security review). Without a terminal wrangler takes over a
 * custom domain or DNS record held by another Worker without asking, and `--strict` doesn't stop that: so a strict
 * run is only for a sandbox* env whose every Worker is on workers.dev, with no custom domain from the shell
 * (HANA_DEMO_ORIGIN, HANA_STAMPS_ORIGIN).
 */
export function strictRefusals(env: string, m: Manifest | null, processEnv: NodeJS.ProcessEnv): string[] {
  const out: string[] = [];
  if (!isDevEnv(env)) out.push(`--strict is for the strict rehearsal on a sandbox* env only; ${env} is not one. Run it without --strict`);
  for (const k of ['HANA_DEMO_ORIGIN', 'HANA_STAMPS_ORIGIN'] as const) {
    if (processEnv[k] !== undefined) out.push(`--strict with ${k} set: that site would go on a custom domain, which wrangler would take over from another Worker without asking. Unset ${k}, or run without --strict`);
  }
  if (m) {
    const off = strictOrigins(m).filter(([, url]) => {
      if (url === undefined) return false;
      try {
        return !new URL(url).hostname.endsWith('.workers.dev');
      } catch {
        return true;
      }
    });
    if (off.length) out.push(`--strict with a Worker on a custom domain (${off.map(([k, v]) => `${k} ${v}`).join(', ')}): wrangler would take a custom domain over from another Worker without asking. Run it without --strict`);
  }
  return out;
}

/** Runs deploy:env; returns the exit code (0: every step passed and the checks say every piece runs this commit). */
export async function deployEnv(argv: readonly string[], deps: DeployEnvDeps = {}): Promise<number> {
  const args = parseCli(argv, { booleans: ['dry-run', 'yes', 'strict'], strings: ['from', 'skip-verify-check'], multiple: ['only'] });
  if (args.positionals.length !== 1) throw new CliError('Name one env');
  const env = args.positionals[0]!;
  if (!/^[a-z0-9-]+$/u.test(env)) throw new CliError(`Invalid env name: ${env}`);
  if (env.startsWith('local')) throw new CliError('local* envs run on wrangler dev, never deployed');
  const from = args.str('from');
  const only = args.list('only').flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);
  if (from !== undefined && only.length) throw new CliError('Pass --from or --only, not both');
  for (const s of [...(from !== undefined ? [from] : []), ...only]) if (!SELECTABLE.includes(s)) throw new CliError(`Unknown step "${s}" (one of ${SELECTABLE.join(', ')})`);
  const skipVerify = args.str('skip-verify-check');
  if (skipVerify !== undefined && skipVerify.trim() === '') throw new CliError('--skip-verify-check needs a reason');
  const dryRun = args.flag('dry-run');
  const strict = args.flag('strict');

  const log = deps.log ?? ((l: string) => console.log(l));
  const git = deps.git ?? gitIn(repoRoot);
  const now = deps.now ?? Date.now;
  const processEnv = deps.env ?? process.env;
  const stampsSelected = only.length ? only.includes('stamps') : from === undefined || SELECTABLE.indexOf(from) <= SELECTABLE.indexOf('stamps');

  const manifestText = (deps.readManifestText ?? defaultManifestText)(env);
  const pre = preflight({
    env,
    manifestText,
    processEnv,
    git,
    readStamp: deps.readStamp ?? defaultReadStamp,
    now: now(),
    skipVerifyReason: skipVerify?.trim(),
    stampsSelected,
    ...(deps.permit2Pins ? { permit2Pins: deps.permit2Pins } : {}),
    ...(deps.permit2Awaiting ? { permit2Awaiting: deps.permit2Awaiting } : {}),
    dotEnv: dotEnvScanOf(deps),
  });

  if (strict) pre.refusals.push(...strictRefusals(env, pre.manifest, processEnv));
  // A custom domain new to a Worker: wrangler would take it over without asking (D1094's third point).
  if (strict && pre.manifest) pre.refusals.push(...addressRefusals({ git, env, head: pre.head, manifestText, then: `corepack pnpm deploy:env ${env}${resumeFlags({ only, from, skipVerify })}` }));
  if (deps.expect && (pre.head !== deps.expect.head || pre.tree !== deps.expect.tree)) {
    pre.refusals.push(
      `HEAD is ${pre.head ?? '?'} (tree ${pre.tree ?? '?'}), not the commit ${deps.expect.head} (tree ${deps.expect.tree}) that was confirmed: the checkout changed since. Run deploy:all again for this commit's summary and code`,
    );
  }
  // The run's events (D1086): none for a dry run, which changes nothing and leaves no record.
  // A run with no testnet manifest leaves no record either (PR 441's review, L5: a mistyped env writes nothing).
  const emit: OnEvent = dryRun || !pre.manifest ? () => undefined : safeOnEvent(deps.onEvent);
  const flags = [...(args.flag('yes') ? ['--yes'] : []), ...(from !== undefined ? [`--from ${from}`] : []), ...(only.length ? [`--only ${only.join(',')}`] : []), ...(skipVerify !== undefined ? ['--skip-verify-check'] : []), ...(strict ? ['--strict'] : [])];
  emit({ type: 'run-started', command: 'deploy:env', env, head: pre.head, flags });
  const treeClean = () => git1(git, ['status', '--porcelain=v1', '--untracked-files=normal']) === '';
  const steps = pre.manifest ? selectSteps(planSteps(pre.manifest, { treeClean, ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}), ...(strict ? { strict } : {}) }), { ...(from !== undefined ? { from } : {}), ...(only.length ? { only } : {}) }) : [];
  const build = pre.head ? `${pre.head.slice(0, 12)}` : '?';

  // The plan.
  log(`deploy:env ${env}${dryRun ? ' (dry run: nothing runs)' : ''}`);
  log(`  env:      ${env} (${pre.manifest ? 'testnet' : 'manifest refused'})`);
  log(`  commit:   ${pre.head ?? '?'}${pre.why ? ` (${pre.why})` : ''}`);
  if (pre.stamp) for (const l of verifyLines(pre.stamp)) log(l);
  const key = pre.manifest?.near?.demoStampsPublishableKey;
  if (key) log(`  stamps:   app key ${key.slice(0, 12)}… from envs/${env}.json near.demoStampsPublishableKey (a public pk_test_ key)`);
  const shell = shellLine(notedNames(processEnv, dotEnvScanOf(deps)), env);
  if (shell) log(shell);
  for (const n of pre.notes) log(`  note:     ${n}`);
  for (const w of pre.warnings) log(`\n!!! WARNING: ${w}\n`);
  if (strict) for (const l of STRICT_PLAN_LINES) log(l);
  if (steps.length) {
    log(strict ? '\nSteps (in order; a step stops the run when it fails; deploys run without a terminal, with --strict):' : '\nSteps (in order; a step stops the run when it fails; deploys run on the terminal):');
    for (const l of planListing(steps)) log(l);
  }
  if (pre.refusals.length) {
    log('');
    for (const r of pre.refusals) log(`REFUSED: ${r}`);
    log(`\n${dryRun ? 'Dry run: a real run would refuse. ' : ''}Nothing was run.`);
    emit({ type: 'run-ended', verdict: 'refused', exit: 1, why: pre.refusals.join(' · ') });
    return 1;
  }
  if (dryRun) {
    log('\nDry run: nothing was run. Migrations, contract deploys and secret uploads are never run by this script.');
    return 0;
  }
  if (!args.flag('yes') && !(deps.interactive ?? (() => process.stdin.isTTY === true))()) {
    // After the plan (the useful part), before anything runs: the question can't be asked here (D989).
    log(`\nREFUSED: there is no terminal to ask on, and this asks you to type ${env} before it deploys: run it in your own terminal, or pass --yes.`);
    log('Nothing was run.');
    emit({ type: 'run-ended', verdict: 'refused', exit: 1, why: 'no terminal to ask on, and no --yes' });
    return 1;
  }
  if (!args.flag('yes')) {
    emit({ type: 'waiting', for: 'env-name' });
    const answer = (await (deps.ask ?? askOnTerminal)(`\nThis deploys ${build} to ${env}. Type the env name (${env}) to go on: `)).trim();
    if (answer !== env) {
      // No answer at all: end of input (no terminal: an assistant's shell, a pipe) or Ctrl-C (D989).
      log(answer === '' ? 'Stopped: nothing was run. No answer was read: run it in your own terminal, or pass --yes.' : 'Stopped: nothing was run.');
      emit({ type: 'run-ended', verdict: 'stopped', exit: 1, why: answer === '' ? 'no answer was read' : 'the answer was not the env name' });
      return 1;
    }
  }

  // The run's log folder: never a reason to stop (PR 441's review, M1): a folder that can't be made is a temp one.
  const dir = resolveLogDir(env, deps.logDir ?? (() => runLogDir(env, newRunId('deploy:env', now()))), (l) => log(`!!! ${l}`));
  const run = deps.run ?? ((c: Cmd, p: string, o: RunOptions) => (o.terminal ? terminalRunner(c, p) : spawnRunner(c, p, { quiet: o.quiet === true })));
  const t0 = now();
  const results = new Map<string, { result: string; ms: number }>();
  const deployed: string[] = [];
  let failed: { step: Step; why: string; pending?: string[]; strict?: StrictStop } | null = null;
  let rollback: string | null = null;
  /** Why the checkout isn't the one planned any more, or null (M1 of PR 188's review). */
  const drift = (): string | null => {
    const head = git1(git, ['rev-parse', '--verify', 'HEAD']);
    if (head !== pre.head) return `HEAD is now ${head ? head.slice(0, 12) : 'unreadable'}, not the planned ${build}: nothing more is deployed from it`;
    if (!treeClean()) return 'the tree has uncommitted or untracked changes now: a deploy from it would be stamped -dirty';
    return null;
  };

  for (const [i, s] of steps.entries()) {
    if (failed) break;
    if (s.skip) {
      results.set(s.id, { result: `skip: ${s.skip}`, ms: 0 });
      emit({ type: 'step-ended', step: s.id, kind: s.kind, verdict: 'skip', ms: 0, why: s.skip });
      continue;
    }
    if (deps.interrupted?.()) {
      results.set(s.id, { result: 'FAIL', ms: 0 });
      failed = { step: s, why: 'interrupted (Ctrl-C) before it started' };
      emit({ type: 'step-ended', step: s.id, kind: s.kind, verdict: 'fail', ms: 0, why: failed.why });
      break;
    }
    if (s.kind === 'deploy' || s.kind === 'check') {
      const moved = drift();
      if (moved) {
        results.set(s.id, { result: 'FAIL', ms: 0 });
        failed = { step: s, why: `before it started: ${moved}` };
        emit({ type: 'step-ended', step: s.id, kind: s.kind, verdict: 'fail', ms: 0, why: failed.why });
        break;
      }
    }
    const started = now();
    log(`\n── ${s.title}${(s.before ?? []).map((b) => `\n$ ${showCmd(b.cmd)}`).join('')}${s.cmd ? `\n$ ${showCmd(s.cmd)}` : s.shows ? `\n  ${s.shows}` : ''}`);
    emit({ type: 'step-started', step: s.id, kind: s.kind, title: s.title });
    let v: Verdict | null = null;
    const logName = `${String(i + 1).padStart(2, '0')}-${s.id}.log`;
    if (s.cmd) {
      // --strict: each Worker's deployment read first; one that isn't a single version at 100% stops the step here.
      for (const b of s.before ?? []) {
        const r = await run(b.cmd, join(dir, logName), { terminal: false, quiet: true });
        try {
          appendFileSync(join(dir, logName), `$ ${showCmd(b.cmd)}\n${rolloutLogText(r)}`, { mode: 0o600 });
        } catch {
          // a log that can't be written never stops a deploy
        }
        const bv: Verdict = deps.interrupted?.() ? { ok: false, why: 'interrupted (Ctrl-C)' } : judgeRollout(r, b.worker);
        if (!bv.ok) {
          v = bv;
          break;
        }
      }
      if (!v) {
        const r = await run(s.cmd, join(dir, logName), { terminal: s.terminal });
        v = deps.interrupted?.() ? { ok: false, why: 'interrupted (Ctrl-C)' } : s.judge(r);
      }
    } else v = await s.internal!({ deployed });
    const ms = now() - started;
    if (v.ok) {
      results.set(s.id, { result: v.note ? `pass (${v.note})` : 'pass', ms });
      if (s.id === 'rollback-point') rollback = rollbackOf(v.note);
      if (s.kind === 'deploy') deployed.push(s.id);
      log(`   pass   ${s.title} (${fmt(ms)})${v.note ? `: ${v.note}` : ''}`);
    } else {
      results.set(s.id, { result: s.kind !== 'deploy' ? 'FAIL' : v.strict && !v.strict.partly ? 'FAIL (strict mode: nothing uploaded)' : 'FAIL (may be partly deployed)', ms });
      failed = { step: s, why: v.why, ...(v.pending ? { pending: v.pending } : {}), ...(v.strict ? { strict: v.strict } : {}) };
      log(`   FAIL   ${s.title} (${fmt(ms)}): ${v.why}`);
    }
    emit({ type: 'step-ended', step: s.id, kind: s.kind, verdict: v.ok ? 'pass' : 'fail', ms, ...(v.ok ? (v.note ? { why: v.note } : {}) : { why: v.why }), ...(s.cmd ? { log: logName } : {}) });
  }
  // The OK line names the commit every step ran on: checked once more after the last one.
  if (!failed) {
    const moved = drift();
    if (moved) {
      const last = [...steps].reverse().find((s) => !s.skip)!;
      failed = { step: last, why: `after the last step: ${moved}` };
    }
  }

  const rows = steps.map((s) => {
    const r = results.get(s.id);
    return [s.id, r?.result ?? 'not run', r && !r.result.startsWith('skip') ? fmt(r.ms) : ''];
  });
  rows.push(['total', failed ? 'FAIL' : 'pass', fmt(now() - t0)]);
  const lines: string[] = [];
  const say = (l = '') => lines.push(l);
  /** The deploy step that failed after it started: it may have deployed part of what it deploys (M2). */
  const partly = failed && failed.step.kind === 'deploy' && results.get(failed.step.id)?.result.startsWith('FAIL (may') ? failed.step.id : null;
  const partlyWhat = partly === 'pages' ? 'pages (the vault may already be live, the sign-in pages not)' : partly;

  /** The command the run printed to go on (D1086's run record keeps it). */
  let resume: string | undefined;
  if (failed) {
    say();
    say(`FAILED at ${failed.step.id}: ${failed.why}`);
    if (failed.pending) {
      say(`Nothing was deployed: migrations are manual by design. Apply them from this checkout first, as the runbook says (docs/operations.md "Checking a deploy", "Migrations: apply from the deployed commit", and the section of each migration), then run this again:`);
      resume = `corepack pnpm deploy:env ${env}${resumeFlags({ only, from, skipVerify, strict })}`;
      say(`  ${resume}`);
    } else if (deployed.length === 0 && !partly && failed.step.kind !== 'deploy' && failed.step.kind !== 'check') {
      say('Nothing was deployed by this run. Fix the cause, then run the same command again:');
      resume = `corepack pnpm deploy:env ${env}${resumeFlags({ only, from, skipVerify, strict })}`;
      say(`  ${resume}`);
    } else {
      say(deployed.length ? `Deployed by this run, on ${build}: ${deployed.join(', ')}.` : partly ? 'No deploy step of this run finished.' : 'Nothing was deployed by this run.');
      if (partlyWhat) say(`May be partly deployed: ${partlyWhat}. Treat it as deployed when rolling back.`);
      if (failed.step.kind === 'check') say('The deploys finished; the check found a problem: its FAIL lines are above (docs/operations.md "Checking a deploy").');
      else if (deployed.length || partly) say(`The env is now on mixed commits: those on ${build}, the rest on what they ran before${rollback ? ` (${rollback})` : ''}.`);
      const rest = steps.filter((s) => SELECTABLE.includes(s.id) && !s.skip).map((s) => s.id);
      // The read before the pages resumes with the pages (it runs again with them).
      const at = failed.step.id === RELAY_ROUTE_STEP ? 'pages' : failed.step.id;
      const remaining = rest.slice(Math.max(0, rest.indexOf(at)));
      if (failed.strict) {
        // A strict stop resumes without --strict: wrangler then shows the change on the terminal and asks, as always.
        say(`What wrangler found: ${failed.strict.reason}.`);
        say('Resume without --strict: wrangler then shows you that change on the terminal and asks before it overwrites it, as in every deploy (from the same checkout, on the same commit):');
      } else say('Resume, once the cause is fixed (from the same checkout, on the same commit):');
      resume = `corepack pnpm deploy:env ${env}${only.length ? ` --only ${remaining.join(',')}` : ` --from ${at}`}${resumeFlags({ skipVerify, strict: strict && !failed.strict })}`;
      say(`  ${resume}`);
      const back = [...deployed, ...(partly ? [partly] : [])].reverse();
      if (back.length) say(`Or roll back these, newest first: ${back.join(', ')}${rollback ? `, to ${rollback}` : ''} (docs/operations.md "One-command deploy", "If it stops": each Worker's \`wrangler rollback\`).`);
    }
  }
  say();
  say(summaryTable(rows));
  const unseen = steps.filter((s) => results.get(s.id)?.result.includes(UNSEEN_NOTE)).map((s) => s.id);
  if (unseen.length) say(`\n!!! Not checked: ${unseen.join(', ')} ran without script(1), so their output wasn't read. A wrangler question answered "no" there ends the deploy with exit 0 and shows here as pass: read their output above, or run on macOS.`);
  if (skipVerify !== undefined) say(`\n!!! Deployed WITHOUT a recorded \`pnpm verify --full\` pass (--skip-verify-check): ${skipVerify.trim()}`);
  if (rollback) say(`Rollback point (read before the deploy): every piece on ${rollback}`);
  if (!failed && pre.head) {
    // The tag says every piece runs this commit: only after the run's own check of every piece passed (D1051).
    if (results.get('check')?.result.startsWith('pass')) {
      const tagLines = deployTag({ git, write: deps.gitWrite ?? gitWriteIn(repoRoot), env, head: pre.head, now: now(), skipVerify: skipVerify?.trim() });
      for (const l of tagLines) say(l);
      emit(tagEvent(tagLines));
    } else {
      say(`Deploy tag: none made: this run left out its check of every piece (step check), so it doesn't show every piece runs ${build}. Once one does (\`deploy:env ${env} --only check\`), that run makes it.`);
      emit({ type: 'tag', tag: null, pushed: false, why: 'this run left out its check of every piece' });
    }
  }
  say(`Logs: ${dir}`);
  say(failed ? `FAILED: ${env} at ${failed.step.id}: ${failed.why}` : `OK: every piece of ${env} runs ${build}`);
  for (const l of lines) log(l);
  try {
    writeFileSync(join(dir, 'summary.txt'), `${lines.join('\n')}\n`, { mode: 0o600 });
  } catch {
    // the summary is on the terminal anyway
  }
  emit(
    failed
      ? { type: 'run-ended', verdict: 'fail', exit: 1, failedAt: failed.step.id, why: failed.why, ...(resume ? { resume } : {}), deployed: [...deployed], partly, rollback, ...(failed.strict ? { stop: { worker: failed.strict.worker, reason: failed.strict.reason } } : {}) }
      : { type: 'run-ended', verdict: 'pass', exit: 0, deployed: [...deployed], partly: null, rollback },
  );
  return failed ? 1 : 0;
}

/** The tag event from deployTag's lines (D1086): the tag made or already there, whether origin has it, or why none. */
export function tagEvent(lines: readonly string[]): RunEvent {
  const made = /^Deploy tag: made (\S+) on /u.exec(lines[0] ?? '');
  if (made) return { type: 'tag', tag: made[1]!, pushed: lines.some((l) => l.startsWith('Deploy tag: pushed to origin')), ...(lines.some((l) => l.startsWith('!!!')) ? { why: 'made here, but the push to origin failed' } : {}) };
  const there = /^Deploy tag: this commit is tagged (\S+?),? .*?already/u.exec(lines[0] ?? '');
  if (there) return { type: 'tag', tag: there[1]!, pushed: /on origin already/u.test(lines[0]!) };
  return { type: 'tag', tag: null, pushed: false, why: (lines[0] ?? 'no tag').replace(/^!!! /u, '').slice(0, 300) };
}

/** A local calendar date as YYYY-MM-DD (the deploy tags are named by the day of the deploy where it was run). */
export const localDay = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** The git commands that write (the tag and its push): exit status, and stdout and stderr together. */
export type GitWrite = (args: string[]) => { status: number; output: string };

/**
 * The real one: no shell, never a prompt (gitWriteEnv: a push that needs a login or a passphrase fails instead of
 * waiting).
 */
export function gitWriteIn(cwd: string): GitWrite {
  return (args) => {
    const cfg = spawnSync('git', ['config', '--get', 'core.sshCommand'], { cwd, encoding: 'utf8', timeout: 10_000 });
    const sshCommand = cfg.status === 0 ? cfg.stdout.trim() || null : null;
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: gitWriteEnv(process.env, sshCommand), timeout: 120_000 });
    return { status: r.status ?? 1, output: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `${r.error.message}\n` : ''}` };
  };
}

/**
 * The environment of a git write: the caller's, with no terminal prompt, no askpass helper (GIT_ASKPASS and
 * SSH_ASKPASS empty, SSH_ASKPASS_REQUIRE=never), and ssh in batch mode: `ssh -o BatchMode=yes`, or the repository's
 * `core.sshCommand` with `-o BatchMode=yes` appended (GIT_SSH_COMMAND would override it otherwise). A GIT_SSH_COMMAND
 * the person set is kept as it is.
 */
export function gitWriteEnv(base: NodeJS.ProcessEnv, sshCommand: string | null = null): NodeJS.ProcessEnv {
  const ssh = base.GIT_SSH_COMMAND ?? (sshCommand ? `${sshCommand} -o BatchMode=yes` : 'ssh -o BatchMode=yes');
  return { ...base, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', GIT_SSH_COMMAND: ssh };
}

/**
 * A tag's push: an explicit refs/tags refspec, never --force (a tag of that name on the remote is refused, not moved),
 * and --no-follow-tags (push.followTags=true would carry every other local annotated tag reachable from it along).
 */
export const tagPushArgv = (name: string, remote = 'origin'): string[] => ['push', '--no-follow-tags', remote, `refs/tags/${name}:refs/tags/${name}`];

/** The deploy tags on a commit. */
const deployTagsOn = (git: GitRun, env: string, head: string): string[] => (git1(git, ['tag', '--points-at', head]) ?? '').split('\n').filter((t) => deployTagRe(env).test(t));

/** The day's tag for a new deploy: `<env>-<day>`, or the first of `…b` to `…z` not taken yet; null when all are. */
export function nextDeployTag(git: GitRun, env: string, now: number, remote: readonly string[] = []): string | null {
  const day = `${env}-${localDay(now)}`;
  const taken = new Set([...(git1(git, ['tag', '--list', `${day}*`]) ?? '').split('\n').map((t) => t.trim()).filter(Boolean), ...remote]);
  for (const s of ['', ...'bcdefghijklmnopqrstuvwxyz']) if (!taken.has(`${day}${s}`)) return `${day}${s}`;
  return null;
}

const ORDINALS: Record<string, string> = { b: 'second', c: 'third', d: 'fourth', e: 'fifth' };
/** How many pull requests a tag's message names at most (the rest are counted). */
export const TAG_MESSAGE_MAX_PRS = 40;

/**
 * The deploy tag's message, drafted from git (D1051): its first line names the env, the day (and "(second)" for a `b`
 * tag) and how many pull requests were merged since the env's last deploy tag; then the decision numbers (D10 and up:
 * `D1` alone is Cloudflare's database) and each pull request's number and title (GitHub's merge commit: "Merge pull
 * request #N from …", the title its next line) since that tag.
 */
export function tagMessage(git: GitRun, env: string, head: string, name: string, o: { skipVerify?: string | undefined } = {}): string {
  const day = name.slice(env.length + 1, env.length + 11);
  const suffix = name.slice(env.length + 11);
  const which = suffix ? ` (${ORDINALS[suffix] ?? `deploy ${suffix}`})` : '';
  const prev = previousDeployTag(git, env, head);
  const skipped = o.skipVerify !== undefined ? [`Deployed WITHOUT a recorded verify --full pass (--skip-verify-check): ${o.skipVerify}`] : [];
  const by = `Tagged by deploy:env after every step and its check passed on ${head}.`;
  if (!prev) return [`${env} deploy ${day}${which}: ${head.slice(0, 12)} (no earlier ${env} deploy tag to list the changes from)`, '', ...skipped, by].join('\n');
  const raw = git1(git, ['log', '--format=%s%x1f%b%x1e', `${prev}..${head}`]) ?? '';
  const commits = raw.split('\x1e').map((c) => c.trim()).filter(Boolean).map((c) => {
    const [subject = '', body = ''] = c.split('\x1f');
    return { subject: subject.trim(), body };
  });
  const prs: string[] = [];
  for (const c of commits) {
    const m = /^Merge pull request #(\d+) from (\S+)/u.exec(c.subject);
    if (!m) continue;
    const title = c.body.split('\n').map((l) => l.trim()).find(Boolean) ?? m[2]!;
    prs.push(`#${m[1]} ${title}`.slice(0, 200));
  }
  const ds = [...new Set(commits.flatMap((c) => [...`${c.subject}\n${c.body}`.matchAll(/\bD(\d{2,5})\b/gu)].map((x) => Number(x[1]))))].sort((a, b) => a - b);
  const lines = [`${env} deploy ${day}${which}: ${prs.length} pull request${prs.length === 1 ? '' : 's'} merged since ${prev}`, ''];
  if (ds.length) lines.push(`Decisions: ${ds.map((d) => `D${d}`).join(', ')}`, '');
  if (prs.length) {
    lines.push(`Pull requests since ${prev}:`, ...prs.slice(0, TAG_MESSAGE_MAX_PRS).map((p) => `- ${p}`));
    if (prs.length > TAG_MESSAGE_MAX_PRS) lines.push(`- and ${prs.length - TAG_MESSAGE_MAX_PRS} more`);
    lines.push('');
  }
  lines.push(...skipped, by);
  return lines.join('\n');
}

/** A git command's output as shown: its last lines, a password in a URL taken out. */
const shownGitOutput = (output: string): string[] =>
  output
    .replace(/(\/\/)[^/@\s]+@/gu, '$1')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-15)
    .map((l) => `    ${l}`);

/**
 * After a deploy whose check of every piece passed (D1051; before it the commands were printed for the person, D989):
 * the annotated deploy tag on the deployed commit (`git tag -a <env>-<day>[b…] <commit> -m <tagMessage>`), then its push
 * to origin (`git push origin refs/tags/<tag>:refs/tags/<tag>`: never --force, so a tag of that name already there is
 * refused, not moved), with git's output. A commit already tagged gets no new tag; an existing tag is never moved.
 * A failure of either is said loudly with the command to run by hand, and doesn't fail the deploy: it passed.
 */
/**
 * origin's tags (`git ls-remote --tags origin`, through the runner that never prompts): each name, and the commit each
 * points at (the peeled `^{}` line of an annotated tag); null when origin can't be read.
 */
export function remoteTags(write: GitWrite, remote = 'origin'): Map<string, string> | null {
  const r = write(['ls-remote', '--tags', remote]);
  if (r.status !== 0) return null;
  const out = new Map<string, string>();
  for (const line of r.output.split('\n')) {
    const m = /^([0-9a-f]{40,64})\s+refs\/tags\/(\S+?)(\^\{\})?$/u.exec(line.trim());
    if (!m) continue;
    // The peeled line names the commit; a lightweight tag's own line already does.
    if (m[3] || !out.has(m[2]!)) out.set(m[2]!, m[1]!);
  }
  return out;
}

export function deployTag(o: { git: GitRun; write: GitWrite; env: string; head: string; now: number; skipVerify?: string | undefined }): string[] {
  const { git, write, env, head } = o;
  const onHead = deployTagsOn(git, env, head);
  if (onHead.length) return [`Deploy tag: this commit is tagged ${onHead.join(', ')} already; no new tag is made.`];
  // origin's tags first (PR 381's review, L6): a name taken there would be refused at the push and leave a stray tag
  // here; a deploy tag already there on this commit (made on another machine, not fetched) is enough.
  const remote = remoteTags(write);
  if (remote === null) return [`!!! Deploy tag: none made: origin's tags could not be read (git ls-remote --tags origin), so a free name can't be picked. The deploy itself passed. Tag it by hand once origin answers (git fetch origin --tags first).`];
  const re = deployTagRe(env);
  const remoteOnHead = [...remote].filter(([n, c]) => re.test(n) && c === head).map(([n]) => n);
  if (remoteOnHead.length) return [`Deploy tag: this commit is tagged ${remoteOnHead.join(', ')} on origin already; no new tag is made (git fetch origin --tags to see it here).`];
  const name = nextDeployTag(git, env, o.now, [...remote.keys()]);
  if (name === null) return [`!!! Deploy tag: none made: every tag of the day, ${env}-${localDay(o.now)} to …z, exists already. Tag this deploy by hand.`];
  const message = tagMessage(git, env, head, name, { skipVerify: o.skipVerify });
  const made = write(['tag', '-a', name, head, '-m', message]);
  if (made.status !== 0) {
    return [
      `!!! Deploy tag: \`git tag -a ${name}\` failed (exit ${made.status}); nothing was tagged or pushed. The deploy itself passed. Its output:`,
      ...shownGitOutput(made.output),
      `  Tag it by hand: git tag -a ${name} ${head} -m "${message.split('\n')[0]}"`,
      `  then: git push origin ${name}`,
    ];
  }
  const out = [`Deploy tag: made ${name} on ${head.slice(0, 12)}: "${message.split('\n')[0]}"`];
  const pushed = write(tagPushArgv(name));
  if (pushed.status === 0) out.push(`Deploy tag: pushed to origin (git push origin ${name}):`, ...shownGitOutput(pushed.output));
  else out.push(`!!! Deploy tag: made here, but the push to origin failed (exit ${pushed.status}). The deploy itself passed. git said:`, ...shownGitOutput(pushed.output), `  Push it yourself (never --force): git push origin ${name}`);
  return out;
}

/** The flags a resume repeats. */
function resumeFlags(o: { only?: string[]; from?: string | undefined; skipVerify?: string | undefined; strict?: boolean }): string {
  const parts: string[] = [];
  if (o.only?.length) parts.push(`--only ${o.only.join(',')}`);
  if (o.from !== undefined) parts.push(`--from ${o.from}`);
  if (o.skipVerify !== undefined) parts.push(`--skip-verify-check ${sh(o.skipVerify.trim())}`);
  if (o.strict) parts.push('--strict');
  return parts.length ? ` ${parts.join(' ')}` : '';
}

/** envs/<env>.json's text, or null (deploy:prepare and deploy:migrate read it the same way). */
export function defaultManifestText(env: string): string | null {
  try {
    return readFileSync(join(repoRoot, 'envs', `${env}.json`), 'utf8');
  } catch {
    return null;
  }
}

/** The recorded `verify --full` pass of a tree in this clone, or null. */
export function defaultReadStamp(tree: string): Stamp | null {
  const state = checkoutState(gitIn(repoRoot), repoRoot);
  return state ? readStamp(state.dir, tree) : null;
}
