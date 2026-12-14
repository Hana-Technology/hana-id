// deploy:all (D1050): the whole deploy of a testnet env as one command a person runs, with one confirmation bound to the
// plan it showed. The Tech Lead's part of a release was about eight hand-run commands (install, deploy:prepare,
// deploy:migrate refused without a terminal and run again with --yes, deploy:env, the tag and its push); now:
//
//   1. install       corepack pnpm install --frozen-lockfile
//   2. prepare       deploy:prepare's checks and reads (it changes nothing on the env) and its record
//   3. one summary   the database changes and restore points, the secrets by name, the contract's state, deploy:env's
//                    whole Worker plan, and how many confirmations this env takes (envs/<env>.json
//                    `deployConfirmations`: absent, one on testnet, two on any other network)
//   4. confirmation  a code bound to that exact plan: the env, the commit, its tree, the prepare record's hash, the
//                    Worker plan's commands, the confirmations setting and --contract-after. In a terminal, type the
//                    code or the env name. Without one, the run prints the summary and the code and stops (exit
//                    CONFIRM_EXIT, nothing changed); `deploy:all <env> --confirm <code>` then reads the plan again and
//                    goes ahead only when its code is the same (the record still under 30 minutes old). No --yes.
//   5. migrate       deploy:migrate on exactly the confirmed record (when it lists database changes); any failure, or a
//                    ledger comparison that isn't identical, stops before any Worker
//   6. Workers       deploy:env, which deploys, checks, and then makes and pushes the deploy tag
//
// Refused before any code is given: what deploy:prepare refuses (testnet only, a clean tree, a deployable commit, a
// recorded verify --full pass), a required secret MISSING or not checked on a deployed Worker, and contracts/hana-signer
// changed since the last deploy tag without a contract:verify pass noted for this contract source, unless
// --contract-after (a release whose own section puts the contract after the Workers). With two confirmations (a
// production env, or a testnet env that asks for them), step 4 comes again before step 6: after the database changes
// it prepares again and asks (or prints a new code) for the Workers.
//
// Nothing here uploads a secret or touches the contract: those stay the people's own steps (D415, D991).
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { deployConfirmationsOf, type Manifest, repoRoot } from '@hana-id/env';
import { gitIn } from '../verify-stamp.mjs';
import { CliError, parseCli } from './cli.ts';
import { CONTRACT_SOURCE, VERIFIED_RECORD_FILE, contractSourceOf, verifiedProblem } from './contract-upgrade.ts';
import { type Cmd, type DeployEnvDeps, type GitRun, NOTED_VARIABLES, askOnTerminal, deployEnv, planListing, planSteps, previousDeployTag, showCmd } from './deploy-env.ts';
import { type MigrateDeps, type PrepareDeps, type PrepareRecord, PREPARE_MAX_AGE_MS, RECORD_FILE, type SecretFindings, checks, databasesOf, deployMigrate, envName, readSecretFindings, recordHash, recordProblem, runPrepare, spawnCapture } from './deploy-prepare.ts';
import { readSecretJson, secretsDir } from './secrets.ts';

export const DEPLOY_ALL_USAGE = `Usage: pnpm deploy:all <env> [--confirm <code>] [--contract-after]
  The whole deploy of a testnet env (docs/operations.md "Simpler deploy"): install, deploy:prepare's reads, one
  summary (database changes, restore points, secrets, the contract, the Worker plan), one confirmation, then
  deploy:migrate, deploy:env (the Workers and their checks) and the deploy tag.
  In your own terminal it asks: type the code it shows, or the env name.
  Without a terminal the first run prints the summary and a code and changes nothing; run it again with
  --confirm <code> within 30 minutes. The code is for that exact plan: any change gives another code.
  --confirm <code>   the code a run printed
  --contract-after   go ahead although contracts/hana-signer changed since the last deploy tag and no
                     contract:verify passed for it: only when the release's own section puts the contract after
                     the Workers
  There is no --yes. An env with deployConfirmations "two" (any env not on testnet, unless it says otherwise)
  confirms the database changes and the Workers separately.`;

/** The exit status of a run that printed its code and changed nothing (not 0: a script must not read it as deployed). */
export const CONFIRM_EXIT = 3;
/** A confirmation code: the env and 6 hex characters of the plan's hash. */
export const CODE_HEX = 6;
export const codeRe = /^([a-z0-9-]+)-([0-9a-f]{6})$/u;

export interface DeployAllDeps extends PrepareDeps, MigrateDeps {
  /** deploy:env's own stand-ins: its runner (deploys on the terminal), log folder, the relay route read, the tag's git writes. */
  envDeps?: Pick<DeployEnvDeps, 'run' | 'logDir' | 'fetch' | 'sleep' | 'gitWrite'>;
  /** contract:verify's noted pass (readSecretJson). */
  readVerified?: (file: string) => unknown;
}

/** What a confirmation code is made from: the plan, as exactly as the run can name it. */
export interface CodeInputs {
  env: string;
  head: string;
  tree: string;
  /** recordHash of the prepare record. */
  record: string;
  /** The Worker plan: each step's id, kind, skip and command (env included). */
  plan: string[];
  confirmations: 'one' | 'two';
  contractAfter: boolean;
  /** The names (never values) of the shell variables that change where a deploy goes, set here. */
  shell: string[];
}

/** The code for a plan: `<env>-<6 hex of SHA-256 of its inputs>`. It stops accidents, not someone set on going ahead. */
export function confirmCode(i: CodeInputs): string {
  const h = createHash('sha256').update(JSON.stringify(['hana-id/deploy-all/v1', i.env, i.head, i.tree, i.record, i.plan, i.confirmations, i.contractAfter, i.shell])).digest('hex');
  return `${i.env}-${h.slice(0, CODE_HEX)}`;
}

/** deploy:env's whole plan as the code binds it: one line per step. */
export const planKey = (m: Manifest): string[] => planSteps(m, { treeClean: () => true }).map((s) => JSON.stringify([s.id, s.kind, s.skip, s.cmd, s.shows ?? null]));

export interface ContractState {
  /** The summary's line. */
  line: string;
  /** Why the run is refused (no --contract-after), or null. */
  blocked: string | null;
}

/**
 * The contract's state for the summary: unchanged since the env's last deploy tag; changed and verified (a
 * contract:verify pass noted for this checkout's contracts/hana-signer source); or changed and not verified, which is
 * refused unless --contract-after.
 */
export function contractState(o: { git: GitRun; env: string; head: string; verified: unknown; contractAfter: boolean }): ContractState {
  const { git, env, head } = o;
  const prev = previousDeployTag(git, env, head);
  if (!prev) return { line: `no earlier ${env} deploy tag to compare ${CONTRACT_SOURCE} with`, blocked: null };
  const d = git(['diff', '--name-only', '--no-renames', prev, head, '--', CONTRACT_SOURCE]);
  if (d.status !== 0) return { line: `${CONTRACT_SOURCE}: could not compare with ${prev}`, blocked: `git could not compare ${CONTRACT_SOURCE} with ${prev}` };
  const files = d.stdout.split('\n').filter(Boolean);
  if (!files.length) return { line: `${CONTRACT_SOURCE} unchanged since ${prev}: no contract upgrade in this release`, blocked: null };
  const changed = `${CONTRACT_SOURCE} changed since ${prev} (${files.length} file${files.length === 1 ? '' : 's'})`;
  const source = contractSourceOf(git, head);
  const problem = source ? verifiedProblem(o.verified, { env, source }) : `git can't read ${CONTRACT_SOURCE} at this commit`;
  if (!problem) {
    const at = (o.verified as { verifiedAt: string }).verifiedAt;
    return { line: `${changed}; contract:verify passed on ${env} for this source (${at})`, blocked: null };
  }
  if (o.contractAfter) return { line: `${changed}, not verified (${problem}). --contract-after: the upgrade comes after this deploy, as the release's own section says; then: corepack pnpm contract:prepare ${env}`, blocked: null };
  return {
    line: `${changed}, NOT VERIFIED: ${problem}`,
    blocked: `${changed} and ${problem}. Upgrade the contract first (corepack pnpm contract:prepare ${env}, then the steps it prints, ending with contract:verify), or, when the release's own section in docs/operations.md puts the contract after the Workers (the v5 to v7 upgrade does), run this with --contract-after`,
  };
}

/** The plan as a run reads it, and its code. */
interface Plan {
  code: string;
  recordHash: string;
  record: PrepareRecord;
  secrets: SecretFindings;
  contract: ContractState;
  confirmations: 'one' | 'two';
  /** deploy:env's steps, as it prints them. */
  listing: string[];
}

/** Runs deploy:all; returns the exit code (0: deployed and checked; CONFIRM_EXIT: a code was printed, nothing changed). */
export async function deployAll(argv: readonly string[], deps: DeployAllDeps = {}): Promise<number> {
  if (argv.some((a) => a === '--yes' || a.startsWith('--yes=') || a === '-y')) {
    throw new CliError('deploy:all has no --yes: it goes ahead on the code it printed (--confirm <code>), or on your answer in a terminal');
  }
  const args = parseCli(argv, { booleans: ['contract-after'], strings: ['confirm'] });
  const env = envName(args.positionals);
  const given = args.str('confirm')?.trim();
  if (given !== undefined && !codeRe.test(given)) throw new CliError(`--confirm takes the code a run printed (${env}-<6 hex characters>), not ${JSON.stringify(given)}`);
  const contractAfter = args.flag('contract-after');
  const log = deps.log ?? ((l: string) => console.log(l));
  const run = deps.run ?? spawnCapture;
  const git = deps.git ?? gitIn(repoRoot);
  const processEnv = deps.env ?? process.env;
  const interactive = (deps.interactive ?? (() => process.stdin.isTTY === true))();
  const dir = (deps.secretsEnvDir ?? secretsDir)(env);
  const file = join(dir, RECORD_FILE);
  const readRecord = deps.readRecord ?? readSecretJson;
  const rel = (p: string): string => (p.startsWith(`${repoRoot}/`) ? p.slice(repoRoot.length + 1) : p);
  const refuse = (lines: string[], after = 'Nothing was changed.'): number => {
    log('');
    for (const l of lines) log(`REFUSED: ${l}`);
    log(`\n${after}`);
    return 1;
  };

  log(`deploy:all ${env}${given ? ` --confirm ${given}` : ''}${contractAfter ? ' --contract-after' : ''}`);
  if (given !== undefined && codeRe.exec(given)![1] !== env) return refuse([`the code ${given} is for another env than ${env}`]);
  // The checks before anything runs (local files and git only): as deploy:prepare's.
  const first = checks('deploy:all', env, deps);
  if (first.refusals.length || !first.manifest || !first.head) return refuse(first.refusals, 'Nothing was run.');
  const m = first.manifest;
  const confirmations = deployConfirmationsOf(m);

  log('\n════ 1. install ════');
  const install: Cmd = { argv: ['corepack', 'pnpm', 'install', '--frozen-lockfile'], env: {} };
  log(`$ ${showCmd(install)}`);
  const inst = await run(install, { show: true });
  if (inst.code !== 0) return refuse([`the install failed (exit ${inst.code}; its output is above)`]);

  /** The plan from the record on disk (no prepare): the code a run gives, and what the summary shows. */
  const readPlan = async (secrets: SecretFindings | null): Promise<Plan | { refused: string[] }> => {
    const pre = checks('deploy:all', env, deps);
    if (pre.refusals.length || !pre.manifest || !pre.head || !pre.tree) return { refused: pre.refusals };
    const raw = readRecord(file);
    const problem = recordProblem(raw, { env, head: pre.head, now: (deps.now ?? Date.now)(), expected: databasesOf(pre.manifest), secretsEnvDir: dir });
    if (problem) return { refused: [`${problem} (${rel(file)})`] };
    const found =
      secrets ??
      (await readSecretFindings(pre.manifest, (title, c) => {
        log(`── ${title}\n$ ${showCmd(c)}`);
        return run(c, { show: false });
      }));
    const contract = contractState({ git, env, head: pre.head, verified: (deps.readVerified ?? readSecretJson)(join(dir, VERIFIED_RECORD_FILE)), contractAfter });
    const hash = recordHash(raw);
    const shell = NOTED_VARIABLES.filter((k) => processEnv[k] !== undefined);
    const code = confirmCode({ env, head: pre.head, tree: pre.tree, record: hash, plan: planKey(pre.manifest), confirmations, contractAfter, shell });
    return { code, recordHash: hash, record: raw as PrepareRecord, secrets: found, contract, confirmations, listing: planListing(planSteps(pre.manifest, { treeClean: () => true })) };
  };
  const blockers = (p: Plan): string[] => [
    ...p.secrets.missing.map((x) => `this build needs ${x.worker} ${x.name}, and the deployed ${x.worker} Worker doesn't have it: add it first (its section in docs/operations.md says how it is made): corepack pnpm --filter @hana-id/scripts run env-secrets ${env} --worker ${x.worker} --secret ${x.name} --yes`),
    ...p.secrets.unread.map((x) => `the secret names of a Worker could not be read (${x}), so a missing one can't be ruled out. If it is a Worker's first deploy, use the steps one by one (deploy:prepare, deploy:migrate, deploy:env)`),
    ...(p.contract.blocked ? [p.contract.blocked] : []),
  ];
  const waitingOf = (p: Plan) => p.record.databases.filter((d) => d.pending.length);
  const confirmLine = (n: 'one' | 'two') =>
    n === 'one'
      ? `one, for the database changes and the Workers together (${m.network}${m.deployConfirmations ? `; envs/${env}.json deployConfirmations "one"` : ''})`
      : `two: one before the database changes, another before the Workers (${m.deployConfirmations ? `envs/${env}.json deployConfirmations "two"` : `${m.network} env`})`;
  const showPlan = (p: Plan, stage: 'all' | 'workers') => {
    log(`  Contract:        ${p.contract.line}`);
    log(`  Confirmations:   ${confirmLine(p.confirmations)}`);
    const waiting = waitingOf(p);
    const covers = waiting.length && (p.confirmations === 'one' || stage === 'all') ? (p.confirmations === 'one' ? 'the database changes above, then the Workers below' : 'the database changes above (the Workers below get their own confirmation after them)') : 'the Workers below';
    log(`  This confirmation covers: ${covers}.`);
    log(`\nThe Workers (deploy:env ${env}, ${waiting.length ? 'after the database changes' : 'no database change waiting'}; it stops at the first failure):`);
    for (const l of p.listing) log(l);
    log('  then, once its check of every piece passes: the deploy tag, made on this commit and pushed to origin (never --force)');
  };

  let code = given ?? null;
  for (let round = 1; round <= 3; round++) {
    let plan: Plan;
    if (code !== null) {
      // A code given (or, in a later round, never): the plan read again from the record, without preparing again.
      log('\n════ 2. the confirmed plan, read again ════');
      const p = await readPlan(null);
      if ('refused' in p) return refuse(p.refused, `Nothing was changed. Run it again for a new summary and code:\n  corepack pnpm deploy:all ${env}${contractAfter ? ' --contract-after' : ''}`);
      plan = p;
      const blocked = blockers(plan);
      if (blocked.length) return refuse(blocked);
      if (plan.code !== code) {
        return refuse(
          [`the code ${code} is not this plan's: something changed since it was printed (the commit, a file, the database changes or restore points deploy:prepare recorded, the Worker plan, the shell, --contract-after), or the code was mistyped`],
          `Nothing was changed. Run it again for a new summary and code:\n  corepack pnpm deploy:all ${env}${contractAfter ? ' --contract-after' : ''}`,
        );
      }
      log(`  Commit:   ${first.head}`);
      for (const d of waitingOf(plan)) log(`  Database: ${d.db ? `${d.title} (${d.db})` : d.title}: ${d.pending.join(', ')}`);
      showPlan(plan, round === 1 ? 'all' : 'workers');
      log(`\nConfirmed by --confirm ${code}: going ahead.`);
    } else {
      log(`\n════ 2. prepare (reads only) ════`);
      const o = await runPrepare(env, deps, 'deploy:all');
      for (const l of o.summary) log(l);
      if (o.code !== 0) return 1;
      const p = await readPlan(o.secrets);
      if ('refused' in p) return refuse(p.refused);
      plan = p;
      showPlan(plan, round === 1 ? 'all' : 'workers');
      const blocked = blockers(plan);
      if (blocked.length) return refuse(blocked, 'Nothing was changed, and no code is given until the above is fixed.');
      const again = `corepack pnpm deploy:all ${env} --confirm ${plan.code}${contractAfter ? ' --contract-after' : ''}`;
      if (!interactive) {
        log(`\nNothing was changed. To go ahead with exactly this plan, run within ${PREPARE_MAX_AGE_MS / 60_000} minutes:`);
        log(`  ${again}`);
        log('(Any change before then gives another code, and this one is refused.)');
        return CONFIRM_EXIT;
      }
      const answer = (await (deps.ask ?? askOnTerminal)(`\nType the code (${plan.code}) or the env name (${env}) to go on: `)).trim();
      if (answer !== plan.code && answer !== env) {
        log(`Stopped: nothing was changed.${answer === '' ? ` No answer was read: in a shell without a terminal, run it with --confirm (${again}).` : ''}`);
        return 1;
      }
      // The question can wait: the same plan still (the record's age, the commit, the files), or nothing runs.
      const now = await readPlan(plan.secrets);
      if ('refused' in now) return refuse(now.refused, `Nothing was changed. Run it again:\n  corepack pnpm deploy:all ${env}`);
      if (now.code !== plan.code) return refuse(['the plan changed while the question waited'], `Nothing was changed. Run it again:\n  corepack pnpm deploy:all ${env}`);
    }

    if (waitingOf(plan).length) {
      log(`\n════ 3. the database changes (deploy:migrate ${env}) ════`);
      const mc = await deployMigrate([env, '--yes'], { ...deps, interactive: () => true, confirmedRecord: plan.recordHash });
      if (mc !== 0) {
        log(`\ndeploy:all ${env} stopped at the database changes (above): no Worker was deployed.`);
        return mc;
      }
      if (plan.confirmations === 'two') {
        log(`\nThe database changes are done. On ${env} the Workers get their own confirmation (${confirmLine('two')}): preparing them.`);
        code = null;
        continue;
      }
    }
    log(`\n════ ${waitingOf(plan).length ? 4 : 3}. the Workers (deploy:env ${env}) ════`);
    const envDeps: DeployEnvDeps = {
      ...(deps.readManifestText ? { readManifestText: deps.readManifestText } : {}),
      ...(deps.git ? { git: deps.git } : {}),
      ...(deps.readStamp ? { readStamp: deps.readStamp } : {}),
      ...(deps.env ? { env: deps.env } : {}),
      ...(deps.log ? { log: deps.log } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.interrupted ? { interrupted: deps.interrupted } : {}),
      ...deps.envDeps,
      interactive: () => true,
    };
    return deployEnv([env, '--yes'], envDeps);
  }
  // Only when the databases still had changes after two rounds of migrating: something keeps adding them.
  return refuse(['the databases still list changes after the ones confirmed were applied: something else is adding migrations'], 'No Worker was deployed.');
}

