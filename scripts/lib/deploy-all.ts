// deploy:all (D1051): the whole deploy of a testnet env as one command a person runs, with one confirmation bound to the
// plan it showed. The Tech Lead's part of a release was about eight hand-run commands (install, deploy:prepare,
// deploy:migrate refused without a terminal and run again with --yes, deploy:env, the tag and its push); now:
//
//   1. install       corepack pnpm install --frozen-lockfile
//   2. prepare       deploy:prepare's checks and reads (it changes nothing on the env) and its record
//   3. one summary   the database changes and restore points, the secrets by name, the contract's state, deploy:env's
//                    whole Worker plan, and how many confirmations this env takes (envs/<env>.json
//                    `deployConfirmations`: absent, one on testnet, two on any other network)
//   4. confirmation  a code bound to that exact plan: the env, the commit, its tree, the prepare record's hash, the
//                    Worker plan's commands, the confirmations setting, --contract-after and a random nonce. In a
//                    terminal, type the code or the env name. Without one, the run keeps the nonce in .secrets/<env>/
//                    (0600), prints the summary and the code and stops (exit CONFIRM_EXIT, nothing changed);
//                    `deploy:all <env> --confirm <code>` then spends the nonce (a code works once), reads the plan
//                    again and goes ahead only when its code is the same (code and record under 30 minutes old). No --yes.
//   5. migrate       deploy:migrate on exactly the confirmed record (when it lists database changes); any failure, or a
//                    ledger comparison that isn't identical, stops before any Worker
//   6. Workers       deploy:env on the confirmed commit and tree only, which deploys, checks, and then makes and pushes
//                    the deploy tag
//
// Refused before any code is given: what deploy:prepare refuses (testnet only, a clean tree, a deployable commit, a
// recorded verify --full pass), a required secret MISSING or not checked on a deployed Worker, and no contract:verify
// pass noted for this checkout's contracts/hana-signer source whose code the signer runs now: whether the source changed
// since the last deploy tag or not, since an earlier release may have put its upgrade off (D1157; a change only to
// listed test-only files the non-test wasm build doesn't read, by rustc's dep-info, is no change:
// contract-test-only.ts), unless
// --contract-after (a release whose own section puts the contract after the Workers). With two confirmations (a
// production env, or a testnet env that asks for them), step 4 comes again before step 6: after the database changes
// it prepares again and asks (or prints a new code) for the Workers.
//
// Nothing here uploads a secret or touches the contract: those stay the people's own steps (D415, D991).
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deployConfirmationsOf, type Manifest, repoRoot } from '@hana-id/env';
import { gitIn } from '../verify-stamp.mjs';
import { CliError, parseCli } from './cli.ts';
import { NEAR_BUILD, type SourcesRead, sourcesReadAt, testOnlyChange } from './contract-test-only.ts';
import { CONTRACT_SOURCE, VERIFIED_RECORD_FILE, type VerifiedRecord, contractSourceOf, verifiedProblem } from './contract-upgrade.ts';
import { type Cmd, type DeployEnvDeps, type GitRun, STRICT_PLAN_LINES, addressRefusals, askOnTerminal, defaultManifestText, deployEnv, dotEnvScanOf, notedNames, planListing, planSteps, previousDeployTag, showCmd, strictRefusals } from './deploy-env.ts';
import { type MigrateDeps, type PrepareDeps, type PrepareRecord, PREPARE_MAX_AGE_MS, RECORD_FILE, type SecretFindings, checks, databasesOf, deployMigrate, envName, readSecretFindings, recordHash, recordProblem, runPrepare, spawnCapture } from './deploy-prepare.ts';
import { NearRpc } from './near.ts';
import { type OnEvent, type RunEvent, safeOnEvent } from './run-record.ts';
import { readSecretJson, secretsDir, writeSecretJson } from './secrets.ts';

export const DEPLOY_ALL_USAGE = `Usage: pnpm deploy:all <env> [--confirm <code>] [--contract-after]
  The whole deploy of a testnet env (docs/operations.md "Simpler deploy"): install, deploy:prepare's reads, one
  summary (database changes, restore points, secrets, the contract, the Worker plan), one confirmation, then
  deploy:migrate, deploy:env (the Workers and their checks) and the deploy tag.
  In your own terminal it asks: type the code it shows, or the env name.
  Without a terminal the first run prints the summary and a code and changes nothing; run it again with
  --confirm <code> within 30 minutes. The code is for that exact plan: any change gives another code.
  --confirm <code>   the code a run printed; it works once (a run with it, deployed or refused, spends it),
                     and only the last code printed for the env works
  --contract-after   go ahead although no contract:verify pass shows the signer runs this checkout's
                     contracts/hana-signer source (changed since the last deploy tag or not: an earlier
                     release may have put the upgrade off): only when the release's own section puts the
                     contract after the Workers
  There is no --yes. An env with deployConfirmations "two" (any env not on testnet, unless it says otherwise)
  confirms the database changes and the Workers separately.`;

/** The exit status of a run that printed its code and changed nothing (not 0: a script must not read it as deployed). */
export const CONFIRM_EXIT = 3;
/** A confirmation code: the env and 6 hex characters of the plan's hash. */
export const CODE_HEX = 6;
export const codeRe = /^([a-z0-9-]+)-([0-9a-f]{6})$/u;
/** The random part a printed code is made with (PR 381's review, M1, L3): in .secrets/<env>/ (0600), spent on use. */
export const NONCE_FILE = 'deploy-all-confirm.json';
export const NONCE_FORMAT = 'hana-id/deploy-all-confirm/v1';
export interface NonceRecord {
  format: typeof NONCE_FORMAT;
  env: string;
  /** 32 hex characters from crypto.randomBytes: never printed. */
  nonce: string;
  createdAt: string;
}

/** Why a nonce record can't confirm a run now, or null. */
export function nonceProblem(v: unknown, o: { env: string; now: number }): string | null {
  if (v === undefined) return `no code is waiting for ${o.env}: none was printed, it was used already (a code works once), or a later run printed another`;
  const r = v as Partial<NonceRecord> | null;
  if (!r || typeof r !== 'object' || r.format !== NONCE_FORMAT || typeof r.nonce !== 'string' || !/^[0-9a-f]{32}$/u.test(r.nonce) || typeof r.createdAt !== 'string') return 'the waiting code\'s record is not one this version writes';
  if (r.env !== o.env) return `the waiting code's record is for ${String(r.env)}, not ${o.env}`;
  const at = Date.parse(r.createdAt);
  if (!Number.isFinite(at) || at > o.now + 60_000) return "the waiting code's record has no sensible time";
  if (o.now - at > PREPARE_MAX_AGE_MS) return `the code is older than ${PREPARE_MAX_AGE_MS / 60_000} minutes`;
  return null;
}

export interface DeployAllDeps extends PrepareDeps, MigrateDeps {
  /** deploy:env's own stand-ins: its runner (deploys on the terminal), log folder, the relay route read, the tag's git writes. */
  envDeps?: Pick<DeployEnvDeps, 'run' | 'logDir' | 'fetch' | 'sleep' | 'gitWrite'>;
  /**
   * What the run does, as data (D1086): its start, each leg (install, prepare, confirm, migrate, workers) and deploy:env's
   * steps inside the last, the tag, its end. For the deploy console; nothing else changes without it. Never a command's
   * output, an env value or the confirmation code.
   */
  onEvent?: OnEvent;
  /** contract:verify's noted pass (readSecretJson). */
  readVerified?: (file: string) => unknown;
  /** The waiting code's nonce record: read (readSecretJson), written (writeSecretJson, 0600), spent (rmSync). */
  readNonce?: (file: string) => unknown;
  writeNonce?: (file: string, value: NonceRecord) => void;
  removeNonce?: (file: string) => void;
  /** A fresh nonce (32 hex characters; crypto.randomBytes). */
  randomNonce?: () => string;
  /** The repository paths the contract's non-test wasm build reads, or why they can't be known (contract-test-only.ts sourcesReadAt: a cargo check). */
  contractSourcesRead?: SourcesRead;
  /** The signer's live code hash (liveCodeHashOf: the manifest's rpc, its chain id checked, a timeout; null: no such account). */
  liveCodeHash?: (m: Manifest) => Promise<string | null>;
  /**
   * The deploy console's run: the Workers leg is `deploy:env --strict` (no terminal; a Worker changed outside our
   * deploy or a gradual rollout stops its step with nothing uploaded), its plan and code are that plan's, and the
   * summary refuses what --strict refuses (an env not sandbox*, a custom domain, a web address or Worker name changed
   * since the last deploy tag) before any code is given. Without it (the terminal) nothing changes.
   */
  strictWorkers?: boolean;
}

/** The code in deploy:all's question ("Type the code (<code>) or the env name (<env>) …"), or null. */
export const codeInQuestion = (question: string): string | null => /\(([a-z0-9-]+-[0-9a-f]{6})\)/u.exec(question)?.[1] ?? null;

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
  /** The random nonce stored when the code was printed: without it the code can't be worked out from local files. */
  nonce: string;
}

/**
 * The code for a plan: `<env>-<6 hex of SHA-256 of its inputs>`. The nonce in it is only in .secrets/<env>/ and the
 * run that printed it, so the code comes from seeing the summary, not from the checkout; it works once.
 */
export function confirmCode(i: CodeInputs): string {
  const h = createHash('sha256').update(JSON.stringify(['hana-id/deploy-all/v2', i.env, i.head, i.tree, i.record, i.plan, i.confirmations, i.contractAfter, i.shell, i.nonce])).digest('hex');
  return `${i.env}-${h.slice(0, CODE_HEX)}`;
}

/** deploy:env's whole plan as the code binds it: one line per step. */
export const planKey = (m: Manifest, strict = false): string[] => planSteps(m, { treeClean: () => true, ...(strict ? { strict } : {}) }).map((s) => JSON.stringify([s.id, s.kind, s.skip, s.cmd, s.shows ?? null]));

export interface ContractState {
  /** The summary's line. */
  line: string;
  /** Why the run is refused (no --contract-after), or null. */
  blocked: string | null;
  /**
   * Only with `cargo: false` (the deploy console's panel, PR 530's review M2): telling whether a difference is test-only
   * needs rustc's cargo check, which this read doesn't run; `deploy:all` runs it at deploy. `blocked` is null then.
   */
  needsCargo?: true;
}

/** The deploy console's words for a test-only question it leaves to the deploy (it never runs cargo). */
export const NEEDS_CARGO = 'needs a cargo check (runs at deploy)';
class NeedsCargo extends Error {}

/**
 * The contract's state for the summary. Whatever the source did since the env's last deploy tag, the run goes ahead
 * only on a contract:verify pass noted for this env, its signer account and network (M1), and this checkout's
 * contracts/hana-signer source, whose code hash the signer runs now (L4), or with --contract-after:
 *
 * - changed since the tag (or no earlier tag to compare with: PR 381's review, L5): the upgrade belongs to this
 *   release, so it must have been done and verified first;
 * - unchanged, or changed only in test-only files (D1157, PR 526's review, L1): the tag carries this source, but an
 *   earlier release may have put its upgrade off (--contract-after, or a deploy step by step) and the upgrade may
 *   still not have run. The tag says nothing about the live code, so the same evidence is asked: without it the run
 *   is refused, one choice a line. When the noted pass is for other source and the signer still runs that pass's
 *   code, the refusal says so first (an earlier release put the upgrade off, when the pass's commit is in this
 *   checkout's history; neutral words otherwise) and its remedy is contract:prepare at this commit, which says
 *   whether this source builds to that same code (then contract:verify notes it) or starts the upgrade. An env that
 *   has never noted a pass for its live code (sandbox-dev's v7 upgrade predates the record) is refused until one
 *   contract:verify notes it.
 *
 * The live hash is read only when a noted pass is there to compare, or to say which case a refusal is. A change only
 * to listed test-only files the non-test wasm build doesn't read (contract-test-only.ts: an explicit list, the crate's
 * Cargo.toml and .cargo allowlists, and rustc's dep-info from a cargo check of this commit) can't change the deployed
 * contract; a pass noted for a build this checkout differs from only in such files counts as a pass for this source.
 * Any other file under the folder (src, Cargo.toml, Cargo.lock, build.rs, …) counts. `cargo: false` never runs the
 * cargo check: where it would be needed the state says NEEDS_CARGO instead.
 */
export async function contractState(o: { git: GitRun; env: string; head: string; verified: unknown; contractAfter: boolean; liveCodeHash: () => Promise<string | null>; signer: string; chainId: string; sourcesRead?: SourcesRead; cargo?: boolean }): Promise<ContractState> {
  try {
    return await contractStateOf(o);
  } catch (e) {
    if (!(e instanceof NeedsCargo)) throw e;
    return { line: `${CONTRACT_SOURCE} at ${o.head.slice(0, 12)}: whether its difference from the last deploy tag or the noted contract:verify pass's build is test-only ${NEEDS_CARGO}`, blocked: null, needsCargo: true };
  }
}

async function contractStateOf(o: Parameters<typeof contractState>[0]): Promise<ContractState> {
  const { git, env, head } = o;
  // rustc's view of what the wasm build reads at a commit (a non-test cargo check), asked at most once per commit.
  const memo = new Map<string, ReturnType<SourcesRead>>();
  const base: SourcesRead =
    o.cargo === false
      ? () => {
          throw new NeedsCargo();
        }
      : (o.sourcesRead ?? ((r) => sourcesReadAt(git, r)));
  const read: SourcesRead = (rev) => {
    if (!memo.has(rev)) memo.set(rev, base(rev));
    return memo.get(rev)!;
  };
  const prev = previousDeployTag(git, env, head);
  // `unchanged`: the summary's words for a source the last deploy tag already carries (no upgrade in this release).
  let changed = '';
  let unchanged: string | null = null;
  if (!prev) changed = `no earlier ${env} deploy tag to compare ${CONTRACT_SOURCE} with, so a contract change can't be ruled out`;
  else {
    const d = git(['diff', '--name-only', '--no-renames', prev, head, '--', CONTRACT_SOURCE]);
    if (d.status !== 0) return { line: `${CONTRACT_SOURCE}: could not compare with ${prev}`, blocked: `git could not compare ${CONTRACT_SOURCE} with ${prev}` };
    const files = d.stdout.split('\n').filter(Boolean);
    if (!files.length) unchanged = `${CONTRACT_SOURCE} unchanged since ${prev}`;
    else {
      // Only listed test-only files that the non-test wasm build doesn't read (rustc's dep-info from a cargo check of
      // this commit; contract-test-only.ts): the wasm is the one the last deploy had, so nothing to upgrade.
      const t = testOnlyChange(git, head, files, read);
      if (t.testOnly) unchanged = `${CONTRACT_SOURCE} changed since ${prev} only in test-only files (${files.length}: ${files.map((f) => f.slice(CONTRACT_SOURCE.length + 1)).join(', ')}), which can't change the deployed contract`;
      else changed = `${CONTRACT_SOURCE} changed since ${prev} (${files.length} file${files.length === 1 ? '' : 's'})${t.why ? `, all of them test-only by path, but the test-only rule can't apply: ${t.why}` : ''}`;
    }
  }
  const what = unchanged ?? changed;
  const source = contractSourceOf(git, head);
  const at0 = { env, signer: o.signer, chainId: o.chainId };
  let problem = source ? verifiedProblem(o.verified, { ...at0, source }) : `git can't read ${CONTRACT_SOURCE} at this commit`;
  // A pass noted for other source still counts when this checkout differs from the build it checked only in
  // test-only files (the same checks as above, rustc's dep-info included), and the record's commit has the source it
  // records; the signer's live code hash is still checked below. When that can't be shown, the refusal says why.
  let sameBuild = '';
  const rec = o.verified && typeof o.verified === 'object' ? (o.verified as Partial<VerifiedRecord>) : null;
  /** A pass for this env, signer and network, but for other contract source than this checkout's (not the same build). */
  let otherPass: VerifiedRecord | null = null;
  if (problem && source && rec && typeof rec.source === 'string' && typeof rec.commit === 'string' && /^[0-9a-f]{40,64}$/u.test(rec.commit) && verifiedProblem(rec, { ...at0, source: rec.source }) === null) {
    const v = rec as VerifiedRecord;
    const at = v.commit.slice(0, 12);
    const d = git(['diff', '--name-only', '--no-renames', v.commit, head, '--', CONTRACT_SOURCE]);
    const t = d.status === 0 ? testOnlyChange(git, head, d.stdout.split('\n').filter(Boolean), read) : null;
    if (!t) problem = `git could not compare ${CONTRACT_SOURCE} with ${at}, the commit of the build the noted contract:verify pass checked`;
    else if (t.why) problem = `this checkout differs from the build the noted contract:verify pass checked (made at ${at}) only in test-only files, but the test-only rule can't apply: ${t.why}`;
    else if (t.testOnly) {
      if (contractSourceOf(git, v.commit) !== v.source) problem = `the noted contract:verify pass's commit ${at} doesn't have the ${CONTRACT_SOURCE} source the pass records`;
      else {
        problem = null;
        sameBuild = ` (a build made at ${at}; this checkout differs from it only in test-only files)`;
      }
    } else otherPass = v;
  }
  if (!problem) {
    const v = o.verified as VerifiedRecord;
    let live: string | null;
    try {
      live = await o.liveCodeHash();
      if (live === null) problem = `${o.signer} does not exist on the network, so the noted contract:verify pass can't be its code`;
      else if (live !== v.codeHash) problem = `${o.signer} runs code ${live}, not the ${v.codeHash} the noted contract:verify pass checked`;
    } catch (e) {
      problem = `${o.signer}'s live code hash could not be read (${(e as Error).message}), so the noted contract:verify pass can't be matched to it`;
    }
    if (!problem) return { line: `${what}${unchanged ? ': no contract upgrade in this release' : ''}; contract:verify passed on ${env} for this source${sameBuild} (${v.verifiedAt}), and ${o.signer} runs that code (${v.codeHash})`, blocked: null };
  }
  const terminal = "run deploy:all with --contract-after from a terminal (the deploy console can't pass it)";
  if (!unchanged) {
    if (o.contractAfter) return { line: `${changed}, not verified (${problem}). --contract-after: the upgrade comes after this deploy, as the release's own section says; then: corepack pnpm contract:prepare ${env}`, blocked: null };
    return {
      line: `${changed}, NOT VERIFIED: ${problem}`,
      blocked: `${changed} and ${problem}. Upgrade the contract first (corepack pnpm contract:prepare ${env}, then the steps it prints, ending with contract:verify), or, when the release's own section in docs/operations.md puts the contract after the Workers (the v5 to v7 upgrade does), ${terminal}`,
    };
  }
  if (o.contractAfter) return { line: `${unchanged}, but the live contract is not shown to be its build (${problem}). --contract-after: the upgrade comes after this deploy; then: corepack pnpm contract:prepare ${env}`, blocked: null };
  // Unchanged since the tag, but nothing shows the signer runs this source's build. When it still runs the code of a
  // pass noted for other source, say so (L1): "put off" only when that pass's commit is in this checkout's history
  // (PR 530's review, L3a). Either way the source differs outside test-only files from that build, which may or may not
  // change the wasm: contract:prepare at this commit tells (L3b).
  let still = '';
  if (otherPass) {
    try {
      if ((await o.liveCodeHash()) === otherPass.codeHash) {
        const at = otherPass.commit.slice(0, 12);
        const ancestor = git(['merge-base', '--is-ancestor', otherPass.commit, head]).status === 0;
        still = ancestor
          ? `An earlier release put the contract upgrade off (deploy:all --contract-after, or a deploy step by step), or this source's change since builds to the same code: ${o.signer} still runs ${otherPass.codeHash}, the build of older contract source (made at ${at}) that contract:verify last checked.`
          : `${o.signer} runs ${otherPass.codeHash}, the build contract:verify last checked, made at ${at} from other contract source (a commit not in this checkout's history).`;
      }
    } catch {
      // Unreadable here: the refusal stands without saying which case it is.
    }
  }
  // One choice a line (the deploy console shows each log line up to LINE_MAX characters).
  const prepare = `  - first: corepack pnpm contract:prepare ${env} at this commit. If it says ${o.signer} already runs this build, then corepack pnpm contract:verify ${env}; if not, the steps it prints (the upgrade), ending with contract:verify`;
  const verify = `  - nothing owed (${o.signer} already runs this source's build): corepack pnpm contract:verify ${env} (it only reads, and notes the pass)`;
  const gone = `  - and if .secrets/${env}/contract-upgrade.json is gone: corepack pnpm contract:prepare ${env} at this commit first, then corepack pnpm contract:verify ${env}`;
  const upgrade = `  - the upgrade owed: corepack pnpm contract:prepare ${env}, then the steps it prints, ending with corepack pnpm contract:verify ${env}`;
  const after = `  - or, when the release's own section in docs/operations.md puts the contract after the Workers: ${terminal}`;
  return {
    line: `${unchanged}, but the live contract is NOT SHOWN to be its build: ${problem}`,
    blocked: [...(still ? [still] : []), `${unchanged}, but no contract:verify pass shows ${o.signer} runs this source's build: ${problem}. What to run:`, ...(still ? [prepare] : [verify, gone, upgrade]), after].join('\n'),
  };
}

/** The NEAR RPC read of the gate (PR 530's review, L2): this long at most, and only from the manifest's network. */
export const LIVE_READ_TIMEOUT_MS = 15_000;
/** The signer's live code hash from `rpc` (null: no such account), after checking the RPC is on the manifest's network. */
export async function liveCodeHashOf(m: Pick<Manifest, 'rpc' | 'signer' | 'network'>, rpc: Pick<NearRpc, 'chainId' | 'account'> = new NearRpc(m.rpc, LIVE_READ_TIMEOUT_MS)): Promise<string | null> {
  const chain = await rpc.chainId();
  if (chain !== m.network) throw new Error(`${m.rpc} says it is "${chain}", not ${m.network}`);
  return (await rpc.account(m.signer))?.code_hash ?? null;
}

/** The cache of rustc's view (PR 530's review, M2): `contracts/hana-signer/target/test-only-check/`, 0600 by rewrite. */
export const SOURCES_READ_CACHE = join(repoRoot, CONTRACT_SOURCE, 'target', 'test-only-check', 'sources-read.json');
export const SOURCES_READ_CACHE_FORMAT = 'hana-id/contract-sources-read/v1';

/**
 * sourcesReadAt with a file cache, so the plan, the re-read after the question and the `--confirm` run don't each
 * spend about 10 s on the same cargo check (PR 530's review, M2). Keyed exactly: the commit, its contracts/hana-signer
 * tree and the cargo-near build flags it checks with; only a successful read (a list) is kept. Anything else (no file,
 * another key, a file this version doesn't write, a write that fails) runs the check: it fails closed to the check.
 */
export function cachedSourcesRead(o: { git: GitRun; read: SourcesRead; file?: string; readFile?: (f: string) => string; writeFile?: (f: string, text: string) => void }): SourcesRead {
  const file = o.file ?? SOURCES_READ_CACHE;
  const readText = o.readFile ?? ((f: string) => readFileSync(f, 'utf8'));
  const writeText =
    o.writeFile ??
    ((f: string, text: string) => {
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, text, { mode: 0o600 });
    });
  return (rev) => {
    const tree = contractSourceOf(o.git, rev);
    const key = tree && /^[0-9a-f]{40,64}$/u.test(rev) ? [rev, tree, `${NEAR_BUILD.cargoNear} ${NEAR_BUILD.rustflags}`] : null;
    if (key) {
      try {
        const c = JSON.parse(readText(file)) as { format?: unknown; key?: unknown; reads?: unknown };
        // The list as the uncached path accepts it (PR 530's re-check, L5): non-empty, only paths, lib.rs among them.
        if (c.format === SOURCES_READ_CACHE_FORMAT && JSON.stringify(c.key) === JSON.stringify(key) && Array.isArray(c.reads) && c.reads.length > 0 && c.reads.every((r) => typeof r === 'string') && c.reads.includes(`${CONTRACT_SOURCE}/src/lib.rs`)) return c.reads as string[];
      } catch {
        // no cache, or not one this version reads: run the check
      }
    }
    const reads = o.read(rev);
    if (key && typeof reads !== 'string') {
      try {
        writeText(file, `${JSON.stringify({ format: SOURCES_READ_CACHE_FORMAT, key, reads })}\n`);
      } catch {
        // not kept: the next run checks again
      }
    }
    return reads;
  };
}

/** The plan as a run reads it, and its code. */
interface Plan {
  code: string;
  head: string;
  tree: string;
  recordHash: string;
  record: PrepareRecord;
  secrets: SecretFindings;
  contract: ContractState;
  confirmations: 'one' | 'two';
  /** deploy:env's steps, as it prints them. */
  listing: string[];
}

/** deploy:all's arguments, checked (a CliError before anything runs). */
function deployAllArgs(argv: readonly string[]): { env: string; given: string | undefined; contractAfter: boolean } {
  if (argv.some((a) => a === '--yes' || a.startsWith('--yes=') || a === '-y')) {
    throw new CliError('deploy:all has no --yes: it goes ahead on the code it printed (--confirm <code>), or on your answer in a terminal');
  }
  const args = parseCli(argv, { booleans: ['contract-after'], strings: ['confirm'] });
  const env = envName(args.positionals);
  const given = args.str('confirm')?.trim();
  if (given !== undefined && !codeRe.test(given)) throw new CliError(`--confirm takes the code a run printed (${env}-<6 hex characters>), not ${JSON.stringify(given)}`);
  return { env, given, contractAfter: args.flag('contract-after') };
}

/** What a run did, for its end event (D1086). */
interface RunTrack {
  /** An event of this run: dropped until `start` (the env checked), never throws. */
  emit: OnEvent;
  /** Opens the run's record once the env is known to be a testnet env (PR 441's review, L5). */
  start: (head: string | null) => void;
  started: boolean;
  /** A leg that changes the env started (the database changes, the Workers). */
  changed: boolean;
  /** The person's answer was not the one asked for. */
  stopped: boolean;
  /** The database changes were applied. */
  migrated: boolean;
  /** The leg running now, and why the last refusal or stop happened. */
  leg: string | null;
  why: string | null;
  /** deploy:env's own end, when it ran. */
  envEnd: Extract<RunEvent, { type: 'run-ended' }> | null;
}

/** Runs deploy:all; returns the exit code (0: deployed and checked; CONFIRM_EXIT: a code was printed, nothing changed). */
export async function deployAll(argv: readonly string[], deps: DeployAllDeps = {}): Promise<number> {
  const a = deployAllArgs(argv);
  const raw = safeOnEvent(deps.onEvent);
  const t: RunTrack = {
    emit: (e) => {
      if (t.started) raw(e);
    },
    start: (head) => {
      if (t.started) return;
      t.started = true;
      raw({ type: 'run-started', command: 'deploy:all', env: a.env, head, flags: [...(a.given !== undefined ? ['--confirm'] : []), ...(a.contractAfter ? ['--contract-after'] : []), ...(deps.strictWorkers ? ['console'] : [])] });
    },
    started: false,
    changed: false,
    stopped: false,
    migrated: false,
    leg: null,
    why: null,
    envEnd: null,
  };
  const emit = t.emit;
  let code: number;
  try {
    code = await runDeployAll(a, deps, t);
  } catch (e) {
    emit({ type: 'run-ended', verdict: 'error', exit: 1, why: (e as Error).message });
    throw e;
  }
  if (t.leg) emit({ type: 'leg-ended', leg: t.leg as 'install', verdict: code === 0 ? 'pass' : code === CONFIRM_EXIT ? 'skip' : 'fail', ...(t.why ? { why: t.why } : {}) });
  // deploy:env refused after this run applied database changes: the env did change.
  if (t.envEnd) emit({ ...t.envEnd, exit: code, ...(t.migrated && (t.envEnd.verdict === 'refused' || t.envEnd.verdict === 'stopped') ? { verdict: 'fail', failedAt: 'workers' } : {}) });
  else if (code === 0) emit({ type: 'run-ended', verdict: 'pass', exit: 0 });
  else if (code === CONFIRM_EXIT) emit({ type: 'run-ended', verdict: 'code-printed', exit: code });
  else emit({ type: 'run-ended', verdict: t.stopped ? 'stopped' : t.changed ? 'fail' : 'refused', exit: code, ...(t.why ? { why: t.why } : {}), ...(t.leg ? { failedAt: t.leg } : {}) });
  return code;
}

async function runDeployAll({ env, given, contractAfter }: { env: string; given: string | undefined; contractAfter: boolean }, deps: DeployAllDeps, t: RunTrack): Promise<number> {
  /** The legs, as data: the one running now ends when the next starts (or with the run). */
  const leg = (name: 'install' | 'prepare' | 'confirm' | 'migrate' | 'workers') => {
    if (t.leg) t.emit({ type: 'leg-ended', leg: t.leg as typeof name, verdict: 'pass' });
    t.leg = name;
    t.why = null;
    if (name === 'migrate' || name === 'workers') t.changed = true;
    t.emit({ type: 'leg-started', leg: name });
  };
  const log = deps.log ?? ((l: string) => console.log(l));
  const run = deps.run ?? spawnCapture;
  const git = deps.git ?? gitIn(repoRoot);
  const processEnv = deps.env ?? process.env;
  const interactive = (deps.interactive ?? (() => process.stdin.isTTY === true))();
  const dir = (deps.secretsEnvDir ?? secretsDir)(env);
  const file = join(dir, RECORD_FILE);
  const readRecord = deps.readRecord ?? readSecretJson;
  const nonceFile = join(dir, NONCE_FILE);
  const strict = deps.strictWorkers === true;
  const rel = (p: string): string => (p.startsWith(`${repoRoot}/`) ? p.slice(repoRoot.length + 1) : p);
  const refuse = (lines: string[], after = 'Nothing was changed.'): number => {
    t.why = lines.join(' · ') || null;
    log('');
    for (const l of lines) log(`REFUSED: ${l}`);
    log(`\n${after}`);
    return 1;
  };

  log(`deploy:all ${env}${given ? ` --confirm ${given}` : ''}${contractAfter ? ' --contract-after' : ''}`);
  if (given !== undefined && codeRe.exec(given)![1] !== env) return refuse([`the code ${given} is for another env than ${env}`]);
  // The checks before anything runs (local files and git only): as deploy:prepare's.
  const first = checks('deploy:all', env, deps);
  // The record starts once the env is a testnet env's manifest: a mistyped name writes nothing (PR 441's review, L5).
  if (first.manifest?.network === 'testnet') t.start(first.head);
  if (first.refusals.length || !first.manifest || !first.head) return refuse(first.refusals, 'Nothing was run.');
  const m = first.manifest;
  const confirmations = deployConfirmationsOf(m);
  // A given code's nonce, spent at once (PR 381's review, L3): whatever this run does, the code works no more.
  let nonce: string | null = null;
  if (given !== undefined) {
    const raw = (deps.readNonce ?? readSecretJson)(nonceFile);
    if (raw !== undefined) (deps.removeNonce ?? ((f: string) => rmSync(f, { force: true })))(nonceFile);
    const problem = nonceProblem(raw, { env, now: (deps.now ?? Date.now)() });
    if (problem) return refuse([`${problem} (${rel(nonceFile)})`], `Nothing was changed. Run it again for a new summary and code:\n  corepack pnpm deploy:all ${env}${contractAfter ? ' --contract-after' : ''}`);
    nonce = (raw as NonceRecord).nonce;
  }
  const liveCodeHash = async (): Promise<string | null> => (deps.liveCodeHash ? deps.liveCodeHash(m) : liveCodeHashOf(m));
  // rustc's view of the wasm build, cached by commit across this run's reads and the --confirm run (M2).
  const sourcesRead = deps.contractSourcesRead ?? cachedSourcesRead({ git, read: (rev) => sourcesReadAt(git, rev) });

  leg('install');
  log('\n════ 1. install ════');
  const install: Cmd = { argv: ['corepack', 'pnpm', 'install', '--frozen-lockfile'], env: {} };
  log(`$ ${showCmd(install)}`);
  const inst = await run(install, { show: true });
  if (inst.code !== 0) return refuse([`the install failed (exit ${inst.code}; its output is above)`]);

  /** The plan from the record on disk (no prepare): the code a run gives, and what the summary shows. */
  const readPlan = async (secrets: SecretFindings | null, withNonce: string): Promise<Plan | { refused: string[] }> => {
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
    const contract = await contractState({ git, env, head: pre.head, verified: (deps.readVerified ?? readSecretJson)(join(dir, VERIFIED_RECORD_FILE)), contractAfter, liveCodeHash, signer: pre.manifest.signer, chainId: pre.manifest.network, sourcesRead });
    const hash = recordHash(raw);
    const shell = notedNames(processEnv, dotEnvScanOf(deps));
    const code = confirmCode({ env, head: pre.head, tree: pre.tree, record: hash, plan: planKey(pre.manifest, strict), confirmations, contractAfter, shell, nonce: withNonce });
    return { code, head: pre.head, tree: pre.tree, recordHash: hash, record: raw as PrepareRecord, secrets: found, contract, confirmations, listing: planListing(planSteps(pre.manifest, { treeClean: () => true, ...(strict ? { strict } : {}) })) };
  };
  const blockers = (p: Plan): string[] => [
    ...p.secrets.missing.map((x) => `this build needs ${x.worker} ${x.name}, and the deployed ${x.worker} Worker doesn't have it: add it first (its section in docs/operations.md says how it is made): corepack pnpm --filter @hana-id/scripts run env-secrets ${env} --worker ${x.worker} --secret ${x.name} --yes`),
    ...p.secrets.unread.map((x) => `the secret names of a Worker could not be read (${x}), so a missing one can't be ruled out. If it is a Worker's first deploy, use the steps one by one (deploy:prepare, deploy:migrate, deploy:env)`),
    ...(p.contract.blocked ? [p.contract.blocked] : []),
    // The console's run: what deploy:env --strict would refuse, before any code is given (nothing has changed yet).
    ...(strict ? [...strictRefusals(env, m, processEnv), ...addressRefusals({ git, env, head: p.head, manifestText: (deps.readManifestText ?? defaultManifestText)(env), then: `corepack pnpm deploy:all ${env}` })] : []),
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
    log(`\nThe Workers (deploy:env ${env}${strict ? ' --strict' : ''}, ${waiting.length ? 'after the database changes' : 'no database change waiting'}; it stops at the first failure):`);
    for (const l of p.listing) log(l);
    log('  then, once its check of every piece passes: the deploy tag, made on this commit and pushed to origin (never --force)');
    if (strict) for (const l of STRICT_PLAN_LINES) log(l);
  };

  let code = given ?? null;
  for (let round = 1; round <= 3; round++) {
    let plan: Plan;
    if (code !== null && nonce !== null) {
      // A code given (or, in a later round, never): the plan read again from the record, without preparing again.
      leg('confirm');
      log('\n════ 2. the confirmed plan, read again ════');
      const p = await readPlan(null, nonce);
      if ('refused' in p) return refuse(p.refused, `Nothing was changed. Run it again for a new summary and code:\n  corepack pnpm deploy:all ${env}${contractAfter ? ' --contract-after' : ''}`);
      plan = p;
      const blocked = blockers(plan);
      if (blocked.length) return refuse(blocked);
      if (plan.code !== code) {
        return refuse(
          [`the code ${code} is not this plan's: something changed since it was printed (the commit, a file, the database changes or restore points deploy:prepare recorded, the Worker plan, the shell, --contract-after), or the code was mistyped. It is spent now`],
          `Nothing was changed. Run it again for a new summary and code:\n  corepack pnpm deploy:all ${env}${contractAfter ? ' --contract-after' : ''}`,
        );
      }
      log(`  Commit:   ${first.head}`);
      for (const d of waitingOf(plan)) log(`  Database: ${d.db ? `${d.title} (${d.db})` : d.title}: ${d.pending.join(', ')}`);
      showPlan(plan, round === 1 ? 'all' : 'workers');
      log(`\nConfirmed by --confirm ${code}: going ahead.`);
    } else {
      leg('prepare');
      log(`\n════ 2. prepare (reads only) ════`);
      const o = await runPrepare(env, deps, 'deploy:all');
      for (const l of o.summary) log(l);
      if (o.code !== 0) {
        t.why = 'deploy:prepare refused or failed (its lines are above in the terminal)';
        return 1;
      }
      // A fresh nonce for this code (M1): stored only when a code is printed for another run to give back.
      const fresh = (deps.randomNonce ?? (() => randomBytes(16).toString('hex')))();
      const p = await readPlan(o.secrets, fresh);
      if ('refused' in p) return refuse(p.refused);
      plan = p;
      showPlan(plan, round === 1 ? 'all' : 'workers');
      const blocked = blockers(plan);
      if (blocked.length) return refuse(blocked, 'Nothing was changed, and no code is given until the above is fixed.');
      const again = `corepack pnpm deploy:all ${env} --confirm ${plan.code}${contractAfter ? ' --contract-after' : ''}`;
      leg('confirm');
      if (!interactive) {
        (deps.writeNonce ?? writeSecretJson)(nonceFile, { format: NONCE_FORMAT, env, nonce: fresh, createdAt: new Date((deps.now ?? Date.now)()).toISOString() });
        log(`\nNothing was changed. To go ahead with exactly this plan, run within ${PREPARE_MAX_AGE_MS / 60_000} minutes:`);
        log(`  ${again}`);
        log('(It works once. Any change before then gives another code, and this one is refused; so does a later run of deploy:all, which prints a new code.)');
        return CONFIRM_EXIT;
      }
      t.emit({ type: 'waiting', for: 'confirm' });
      const answer = (await (deps.ask ?? askOnTerminal)(`\nType the code (${plan.code}) or the env name (${env}) to go on: `)).trim();
      if (answer !== plan.code && answer !== env) {
        log(`Stopped: nothing was changed.${answer === '' ? ` No answer was read: in a shell without a terminal, run it with --confirm (${again}).` : ''}`);
        t.stopped = true;
        t.why = answer === '' ? 'no answer was read' : 'the answer was neither the code nor the env name';
        return 1;
      }
      // The question can wait: the same plan still (the record's age, the commit, the files), or nothing runs.
      const now = await readPlan(plan.secrets, fresh);
      if ('refused' in now) return refuse(now.refused, `Nothing was changed. Run it again:\n  corepack pnpm deploy:all ${env}`);
      if (now.code !== plan.code) return refuse(['the plan changed while the question waited'], `Nothing was changed. Run it again:\n  corepack pnpm deploy:all ${env}`);
    }

    if (waitingOf(plan).length) {
      leg('migrate');
      log(`\n════ 3. the database changes (deploy:migrate ${env}) ════`);
      // Its steps are this run's migrate leg: deploy:migrate's own record (D1093) is not opened from here. Only its
      // restore points come into this run's record, so a run that dies mid-change can name its exact restore.
      const mc = await deployMigrate([env, '--yes'], { ...deps, onEvent: (e) => (e.type === 'restore-point' ? t.emit(e) : undefined), interactive: () => true, confirmedRecord: plan.recordHash });
      if (mc !== 0) {
        log(`\ndeploy:all ${env} stopped at the database changes (above): no Worker was deployed.`);
        t.why = 'stopped at the database changes: no Worker was deployed';
        return mc;
      }
      t.migrated = true;
      if (plan.confirmations === 'two') {
        log(`\nThe database changes are done. On ${env} the Workers get their own confirmation (${confirmLine('two')}): preparing them.`);
        code = null;
        continue;
      }
    }
    leg('workers');
    log(`\n════ ${waitingOf(plan).length ? 4 : 3}. the Workers (deploy:env ${env}${strict ? ' --strict' : ''}) ════`);
    const envDeps: DeployEnvDeps = {
      ...(deps.readManifestText ? { readManifestText: deps.readManifestText } : {}),
      ...(deps.git ? { git: deps.git } : {}),
      ...(deps.readStamp ? { readStamp: deps.readStamp } : {}),
      ...(deps.env ? { env: deps.env } : {}),
      // `null` (no scan) is passed on too: a truthiness test would drop it, and deploy:env would read the files.
      ...(deps.dotEnv !== undefined ? { dotEnv: deps.dotEnv } : {}),
      ...(deps.log ? { log: deps.log } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.interrupted ? { interrupted: deps.interrupted } : {}),
      ...deps.envDeps,
      // deploy:env's steps and tag go into this run's record; its own start and end are this run's workers leg.
      onEvent: (e) => {
        if (e.type === 'run-started') return;
        if (e.type === 'run-ended') {
          t.envEnd = e;
          if (e.why) t.why = e.why;
          return;
        }
        t.emit(e);
      },
      interactive: () => true,
      // The commit and tree confirmed (M2): a HEAD moved during the database changes is refused there.
      expect: { head: plan.head, tree: plan.tree },
    };
    return deployEnv([env, '--yes', ...(strict ? ['--strict'] : [])], envDeps);
  }
  // Only when the databases still had changes after two rounds of migrating: something keeps adding them.
  return refuse(['the databases still list changes after the ones confirmed were applied: something else is adding migrations'], 'No Worker was deployed.');
}

