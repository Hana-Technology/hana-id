// The contract upgrade as guided steps a person runs (D991), in the style of deploy:prepare / deploy:migrate (D989).
// On 2026-12-09 the Tech Lead upgraded hana-signer on sandbox-dev to v5 with about a dozen hand-run commands (the build,
// the council's proposal, two approvals, a 60-second wait that two early tries didn't wait out, execute_upgrade, the
// checks, then the relay keys). Now:
//
//   contract:prepare <env>    reads only. deploy:env's own checks, then the build exactly as deploy-contract runs it
//                             (`cargo near build non-reproducible-wasm --no-abi`, cargo-near 0.22.0), its size and code
//                             hash, and the live contract through public RPC views: its code hash and layout version
//                             (`state_version`), the pending upgrade, the council's open proposals, the waiting time
//                             (`governance_delay_ms`), the free balance against what the bigger code locks, the relay
//                             keys whose methods don't match this build; for code of layout v6 or later, that the
//                             name `passkey` is free (its migrate refuses otherwise) and the relayer is a sponsor.
//                             One summary, a small record (.secrets/<env>/contract-upgrade.json, 0600, no secret in
//                             it) and the next command.
//   contract:propose <env> --member <m>                 the council's proposal of propose_upgrade(<that hash>), by m.
//   contract:approve <env> --proposal <id> --member <m> ONE approval, by m. A second, different member runs it again.
//   contract:execute <env>                              execute_upgrade with the built wasm, once the wait is over.
//   contract:verify <env>     reads only: the code hash is the built one, the layout version is this build's, nothing
//                             is pending, the migration flag (`unrecorded_wallets`) is as before, the balance, and the
//                             relay keys still to replace.
//
// Each step that signs refuses unless the chain is in the state it expects (the right proposal for exactly this build's
// hash, enough approvals, the wait over), asks the person to type the env name (there is no --yes; without a terminal
// it refuses before reading anything), checks the chain again after the answer, and sends exactly one transaction.
// Keys are never chosen for the person: --member is required, and the step names the key file it will sign with by its
// path only; the key is read by the same code paths the other scripts sign with (council.ts loadMemberKey, keys.ts
// loadLegacyCredential), at signing time. Dev envs on testnet only (sandbox*): elsewhere new code is only a published
// reproducible build (D86, D457), which deploy-contract --wasm takes.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDevEnv, type Manifest, parseManifest, repoRoot } from '@hana-id/env';
import { gitIn, type Stamp } from '../verify-stamp.mjs';
import { CliError, parseCli } from './cli.ts';
import { type ContractConfig, type GovernanceView, sameSet } from './contract.ts';
import { councilKeyFile, councilPublicKey, isNearAccount, loadMemberKey } from './council.ts';
import { NO_DOTENV_SCAN, askOnTerminal, defaultManifestText, defaultReadStamp, type GitRun, preflight, verifyLines } from './deploy-env.ts';
import { POOL_METHODS } from './deploy-plan.ts';
import { cargoBuildWasm, GAS_EXECUTE_UPGRADE } from './deploy-run.ts';
import { credentialsDir, KEY_POOLS, type KeyPool, legacyCredentialPublicKey, loadLegacyCredential } from './keys.ts';
import { type AccessKeyListEntry, type AccountView, codeHashOf, explorerTx, formatNear, NearRpc, STORAGE_YOCTO_PER_BYTE } from './near.ts';
import { castVoteTx, descriptionPrefix, votePlan } from './owner-tx.ts';
import { type OnEvent, type RunEvents, runEvents } from './run-record.ts';
import { readSecretJson, secretsDir, writeSecretJson } from './secrets.ts';
import {
  ADD_PROPOSAL_GAS,
  approvers,
  callDifferences,
  councilGroup,
  type DaoProposal,
  decodeFunctionCall,
  type ExpectedCall,
  functionCallKind,
  isOpen,
  PROPOSAL_CALL_GAS,
  policyProblems,
  readPin,
  readPolicyTemplate,
  recentProposals,
  type SputnikPolicy,
  votesNeeded,
} from './sputnik.ts';
import { canonicalTx, frozenPlan, jsonCall, loadPlanKey, NothingSent, PlanChanged, type TxPlan, txActions, txCode } from './tx-plan.ts';
import { signerWasmProblem } from './wasm-imports.ts';

export const CONTRACT_UPGRADE_USAGE = `Usage (testnet dev envs only; docs/operations.md "Upgrading the contract"):
  corepack pnpm contract:prepare <env>                                   reads only: builds, reads the chain, one summary
  corepack pnpm contract:propose <env> --member <council account> [--dry-run]
  corepack pnpm contract:approve <env> --proposal <id> --member <council account> [--dry-run]
  corepack pnpm contract:execute <env> [--dry-run]
  corepack pnpm contract:verify <env>                                    reads only: checks the upgrade afterwards
  Each step that signs shows what it will send, asks you to type the env name, and sends one transaction.
  --dry-run   do every check and show the plan; send nothing and ask nothing`;

export const STEPS = ['prepare', 'propose', 'approve', 'execute', 'verify'] as const;
export type Step = (typeof STEPS)[number];

export const UPGRADE_RECORD_FILE = 'contract-upgrade.json';
export const UPGRADE_RECORD_FORMAT = 'hana-id/contract-upgrade/v1';
/** A record dated this far in the future (another machine's clock) is refused. */
export const RECORD_CLOCK_SKEW_MS = 2 * 60_000;
/**
 * execute_upgrade is sent only once the latest final block is this far past `executable_at_ms`: the contract compares
 * its own block time, and a transaction lands in a later block than the final one read, so this is a margin on top.
 */
export const EXECUTE_MARGIN_MS = 5_000;
/** NEAR's largest transaction (max_transaction_size, 1.5 MiB). execute_upgrade carries the whole wasm. */
export const MAX_TRANSACTION_BYTES = 1_572_864;
/** Room the rest of the execute_upgrade transaction needs besides the wasm. */
export const TRANSACTION_OVERHEAD_BYTES = 10_000;
/** Bytes of state growth the balance check allows for on top of the code (v5 added 5; 0.02 NEAR). */
export const STATE_MARGIN_BYTES = 2_000;
/** Where STATE_VERSION, the layout version this build reads and writes, is defined. */
export const STATE_VERSION_SOURCE = join(repoRoot, 'contracts', 'hana-signer', 'src', 'governance.rs');

/** The RPC reads and the one send the steps use (NearRpc; the tests' simulated chain). */
export type UpgradeRpc = Pick<NearRpc, 'chainId' | 'account' | 'accessKeys' | 'view' | 'sendTx' | 'codeSize' | 'blockTimeMs'>;

export interface UpgradeRecord {
  format: typeof UPGRADE_RECORD_FORMAT;
  env: string;
  commit: string;
  preparedAt: string;
  wasm: { path: string; bytes: number; codeHash: string };
  /** STATE_VERSION of this build: the layout version the contract has after the upgrade. */
  stateVersionAfter: number;
  /** What contract:verify compares with afterwards. */
  before: { codeHash: string; stateVersion: number; unrecordedWallets: boolean | null };
}

/**
 * A contract:verify pass, noted for `deploy:all` (D1051): which build passed on the env, and the contract's source it
 * was built from (the git tree of contracts/hana-signer at the record's commit), so a later commit with the same source
 * counts as verified. `.secrets/<env>/contract-verified.json`, 0600, no secret.
 */
export interface VerifiedRecord {
  format: typeof VERIFIED_RECORD_FORMAT;
  env: string;
  /** The commit contract:prepare built at. */
  commit: string;
  /** `git rev-parse <commit>:contracts/hana-signer`. */
  source: string;
  codeHash: string;
  stateVersion: number;
  verifiedAt: string;
  /** The signer account the pass read, and the network's chain id its RPC answered (PR 530's review, M1). */
  signer: string;
  chainId: string;
}
export const VERIFIED_RECORD_FILE = 'contract-verified.json';
/** v2 (2026-12-17): the pass names the signer and the chain id. A v1 pass is refused: run contract:verify again. */
export const VERIFIED_RECORD_FORMAT = 'hana-id/contract-verified/v2';
/** The contract's source folder: what a build is made from (its own Cargo.lock and toolchain are in it). */
export const CONTRACT_SOURCE = 'contracts/hana-signer';

/** The git tree of the contract's source at `rev`, or null when git can't say. */
export function contractSourceOf(git: GitRun, rev: string): string | null {
  const r = git(['rev-parse', '--verify', `${rev}:${CONTRACT_SOURCE}`]);
  const t = r.stdout.trim();
  return r.status === 0 && /^[0-9a-f]{40,64}$/u.test(t) ? t : null;
}

export const verifiedFile = (env: string, secretsRoot?: string): string => join(secretsDir(env, secretsRoot), VERIFIED_RECORD_FILE);

/**
 * Whether a noted pass is for this env, its signer account and network, and this source (deploy:all, D1051, D1157):
 * null when it is, else why not.
 */
export function verifiedProblem(v: unknown, o: { env: string; source: string; signer: string; chainId: string }): string | null {
  if (v === undefined || v === null) return 'no contract:verify pass is noted for this env';
  const r = v as Partial<VerifiedRecord>;
  const again = `run corepack pnpm contract:verify ${o.env} again to note it as this version does`;
  if (r && typeof r === 'object' && (r.format as string | undefined) === 'hana-id/contract-verified/v1') return `the noted contract:verify pass is from before passes named the signer account and the network: ${again}`;
  if (r.format !== VERIFIED_RECORD_FORMAT || typeof r.source !== 'string' || typeof r.commit !== 'string' || typeof r.codeHash !== 'string' || typeof r.verifiedAt !== 'string') return 'the noted contract:verify pass is not one this version writes';
  if (typeof r.signer !== 'string' || typeof r.chainId !== 'string') return `the noted contract:verify pass doesn't name the signer account and the network: ${again}`;
  if (r.env !== o.env) return `the noted contract:verify pass is for ${String(r.env)}, not ${o.env}`;
  if (r.signer !== o.signer) return `the noted contract:verify pass read ${r.signer}, not this env's signer ${o.signer} (envs/${o.env}.json): ${again}`;
  if (r.chainId !== o.chainId) return `the noted contract:verify pass read the "${r.chainId}" network, not ${o.chainId}: ${again}`;
  if (r.source !== o.source) return `the last contract:verify pass on ${o.env} (${r.verifiedAt}, a build made at ${r.commit.slice(0, 12)}) was for other contract source than this checkout's`;
  return null;
}

export interface UpgradeDeps {
  readManifestText?: (env: string) => string | null;
  git?: GitRun;
  readStamp?: (tree: string) => Stamp | null;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
  now?: () => number;
  rpc?: (url: string) => UpgradeRpc;
  /**
   * Builds the wasm and returns its path (default: deploy-contract's cargo-near build). The deploy console's resolves
   * later (cargoBuildWasmAsync), so its page keeps answering during the build.
   */
  build?: (log: (line: string) => void) => string | Promise<string>;
  readWasm?: (path: string) => Buffer;
  /** contracts/hana-signer/src/governance.rs's text (for STATE_VERSION). */
  readStateVersionSource?: () => string;
  /** The folder holding .secrets/ (default: the repository root). */
  secretsRoot?: string;
  /** The home folder holding ~/.near-credentials (default: the user's). */
  home?: string;
  writeRecord?: (file: string, value: UpgradeRecord) => void;
  readRecord?: (file: string) => unknown;
  /** Writes contract:verify's noted pass (D1051; default writeSecretJson, 0600). */
  writeVerified?: (file: string, value: VerifiedRecord) => void;
  ask?: (question: string) => Promise<string>;
  /** Whether there is a terminal to ask on (stdin is a TTY). */
  interactive?: () => boolean;
  /** The pinned Sputnik DAO code hash (default contracts/sputnik/pin.json). */
  sputnikCodeHash?: string;
  sputnikPolicy?: SputnikPolicy;
  /**
   * What the step does, as data (D1086, D1093), for the deploy console: its start, the build it works on (code hash,
   * proposal, member: public values), each check and the send with its verdict, the question, its end. It only
   * observes: without it nothing changes, and a hook that throws never stops the step. Never a key, a key file's
   * contents, a signature or a transaction. A --dry-run writes none.
   */
  onEvent?: OnEvent;
  /**
   * What the question asks to type (deploy console phase 3, the Tech Lead's 2026-12-18 choice): `env` (default, the CLI)
   * the env name; `code` the code of the transaction (txCode: `<env>-<6 hex>` of its signer, public key, receiver and
   * actions, and a random value of the run, so a code from an earlier run is refused). Either way, after the answer the chain is read and judged again and the transaction's code worked out
   * again: a different code is refused ("The plan changed. Read it again.") before any key is loaded.
   */
  confirmWith?: 'env' | 'code';
  /**
   * Called once the first reading passes, before the question (and on --dry-run), with exactly what would be signed:
   * a deep-frozen copy of the plan, its code and the key file's path. Public values only. It can't change what is
   * signed (the send uses its own frozen copy, compared in full after the answer); a hook that throws, or tries to change its
   * frozen argument, stops the step before the question (nothing is sent).
   */
  onPlan?: (p: ShownTx) => void;
}

/** What a signing step shows of its transaction (UpgradeDeps.onPlan). */
export interface ShownTx {
  step: 'propose' | 'approve' | 'execute';
  tx: TxPlan;
  code: string;
  /** The key file the send loads, by its path (never its contents). */
  keyFile: string;
}

/**
 * Runs one step with its run record (D1093): an error ends the record before it is thrown on, and a step that returned
 * without ending its record ends it by its exit code.
 */
async function recorded(deps: UpgradeDeps, f: (ev: RunEvents) => Promise<number>): Promise<number> {
  const ev = runEvents(deps.onEvent);
  let code: number;
  try {
    code = await f(ev);
  } catch (e) {
    ev.end({ verdict: 'error', exit: 1, why: (e as Error).message });
    throw e;
  }
  if (!ev.ended()) ev.end({ verdict: code === 0 ? 'pass' : 'fail', exit: code });
  return code;
}

// ---- small pieces ----

const iso = (ms: number): string => new Date(ms).toISOString();
const rel = (p: string): string => (p.startsWith(`${repoRoot}/`) ? p.slice(repoRoot.length + 1) : p);
const bytesText = (n: number): string => `${n.toLocaleString('en-US')} bytes`;
const BASE58_HASH = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;
const cmd = (step: Step, env: string, rest = ''): string => `corepack pnpm contract:${step} ${env}${rest ? ` ${rest}` : ''}`;

/** STATE_VERSION in contracts/hana-signer/src/governance.rs, or null when it can't be read there. */
export function stateVersionOf(source: string): number | null {
  const m = /^pub const STATE_VERSION: u32 = (\d+);/mu.exec(source);
  return m ? Number(m[1]) : null;
}

/** Why the env can't use these commands, or null. */
export function envProblem(m: Manifest): string | null {
  if (m.network !== 'testnet') return `envs/${m.name}.json is not testnet: these commands act on testnet envs only, never mainnet`;
  if (!isDevEnv(m.name) || m.name.startsWith('local')) {
    return `${m.name} is not a sandbox env: elsewhere new contract code is only a published reproducible build (D86, D457), which these commands don't make. Use deploy-contract ${m.name} --upgrade --wasm <that build> (docs/operations.md "Upgrading the contract by hand")`;
  }
  if (m.ownerKind !== 'sputnik' || !m.council || m.owner !== m.council.dao) {
    return `${m.name}'s contract owner is not its council DAO (ownerKind "${m.ownerKind}"): these commands are for a council-owned contract. Use deploy-contract ${m.name} --upgrade`;
  }
  return null;
}

/** The manifest when it is a testnet manifest that passes the schema (network read before the schema, then again). */
function testnetManifest(env: string, text: string | null): { m: Manifest } | { why: string } {
  if (text === null) return { why: `envs/${env}.json does not exist` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { why: `envs/${env}.json is not JSON` };
  }
  if ((raw as { network?: unknown } | null)?.network !== 'testnet') return { why: `envs/${env}.json is on ${JSON.stringify((raw as { network?: unknown } | null)?.network)}, not testnet: these commands act on testnet envs only, never mainnet` };
  let m: Manifest;
  try {
    m = parseManifest(env, text);
  } catch (e) {
    return { why: `envs/${env}.json does not pass the manifest schema: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 300)}` };
  }
  if (m.network !== 'testnet') return { why: `envs/${env}.json is not testnet` };
  return { m };
}

function parseStep(argv: readonly string[], spec: { strings?: string[]; booleans?: string[] }) {
  const args = parseCli(argv, { strings: spec.strings ?? [], booleans: spec.booleans ?? [] });
  // A flag given twice would silently take the last value (--member a --member b signs as b): refused instead.
  for (const f of spec.strings ?? []) if (argv.filter((a) => a === `--${f}` || a.startsWith(`--${f}=`)).length > 1) throw new CliError(`--${f} is given more than once`);
  if (args.positionals.length !== 1) throw new CliError('Name one env');
  const env = args.positionals[0]!;
  if (!/^[a-z0-9-]+$/u.test(env)) throw new CliError(`Invalid env name: ${env}`);
  if (env.startsWith('local')) throw new CliError('local* envs run on a local sandbox: nothing to upgrade here');
  return { env, args };
}

/** Free balance: what the account holds beyond what its storage already locks (may be negative). */
export const freeYocto = (a: Pick<AccountView, 'amount' | 'storage_usage'>): bigint => BigInt(a.amount) - BigInt(a.storage_usage) * STORAGE_YOCTO_PER_BYTE;

/** What the new code locks beyond the current code, plus room for state growth. Unknown current size: the whole code. */
export function upgradeNeedsYocto(newBytes: number, currentBytes: number | null): bigint {
  const more = currentBytes === null ? newBytes : Math.max(0, newBytes - currentBytes);
  return BigInt(more + STATE_MARGIN_BYTES) * STORAGE_YOCTO_PER_BYTE;
}

/** Why a wasm can't be sent in one execute_upgrade transaction, or null. */
export function sizeProblem(bytes: number): string | null {
  return bytes + TRANSACTION_OVERHEAD_BYTES > MAX_TRANSACTION_BYTES ? `the wasm is ${bytesText(bytes)}: with the transaction around it, more than NEAR's ${bytesText(MAX_TRANSACTION_BYTES)} limit for one transaction` : null;
}

/** The provider name layout v6 and later keep for a verified passkey (contracts/hana-signer/src/webauthn.rs PROVIDER). */
export const PASSKEY_PROVIDER = 'passkey';

/** The provider names of a get_config list: [provider, aud] pairs, or pending entries {provider, aud, effective_at_ms}. */
function providersIn(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((e) => {
    if (Array.isArray(e) && typeof e[0] === 'string') return [e[0]];
    const provider = e && typeof e === 'object' ? (e as { provider?: unknown }).provider : undefined;
    return typeof provider === 'string' ? [provider] : [];
  });
}

/**
 * Where the name `passkey` is in use, by the rule the v6-and-later `migrate` refuses with (`The provider name passkey is
 * taken`, contracts/hana-signer/src/migrate.rs `assert_passkey_name_free`): an issuer of that name (self-issued or not),
 * a console audience or shared client in force or waiting, and, on a state below layout v6, an exit client in force or
 * waiting (v6 and later let `["passkey","hana-home"]` in). Each such use makes `execute_upgrade` revert and uses up the
 * proposal, and v5 code has no method that removes an issuer. Empty: the name is free.
 */
export function passkeyNameUses(config: ContractConfig, issuer: unknown, selfIssued: unknown, liveVersion: number): string[] {
  const lists = ['console_audiences', 'pending_console_audiences', 'shared_clients', 'pending_shared_clients', ...(liveVersion < 6 ? ['exit_clients', 'pending_exit_clients'] : [])];
  const out: string[] = [];
  if (issuer !== null && issuer !== undefined) out.push(`get_issuer("${PASSKEY_PROVIDER}") is not null`);
  if (selfIssued !== null && selfIssued !== undefined) out.push(`get_self_issued("${PASSKEY_PROVIDER}") is not null`);
  for (const list of lists) if (providersIn(config[list]).includes(PASSKEY_PROVIDER)) out.push(`get_config().${list} has the provider ${PASSKEY_PROVIDER}`);
  return out;
}

/**
 * Why the relayer must be a sponsor before code of layout v6 or later goes on: from v6 the session methods are payable
 * and a passkey sign-up's storage is charged to a caller that is not a sponsor, which the relayer's function-call keys
 * can't pay (they attach nothing). Null when it is one.
 */
export function relayerSponsorProblem(m: Manifest, config: ContractConfig): string | null {
  if (Array.isArray(config.sponsors) && config.sponsors.includes(m.relayer)) return null;
  return `the relayer ${m.relayer} is not one of ${m.signer}'s sponsors (get_config().sponsors: ${JSON.stringify(config.sponsors ?? null)}): from layout v6 a passkey sign-up's storage would be charged to it, and its keys attach nothing. Add it first, through the council: corepack pnpm --filter @hana-id/scripts run admin ${m.name} owner:call set_sponsors --args '{"sponsors":[<the list above>, "${m.relayer}"]}' --member <m> (set_sponsors replaces the whole list), then run this again`;
}

export interface RelayKeyFinding {
  publicKey: string;
  /** The pool whose methods it is closest to. */
  pool: KeyPool;
  /** Methods this build's pool has and the key lacks. */
  missing: string[];
  /** Methods the key has and this build's pool doesn't. */
  extra: string[];
}

/**
 * The relayer's function-call keys for the signer whose methods match no pool of this build (from the chain only; no key
 * file is read). Each is shown against the pool it is closest to: the most methods in common, session first on a tie.
 * deploy-contract decides by the pool files and replaces each such key in one transaction per pool.
 */
export function relayKeysToReplace(keys: readonly AccessKeyListEntry[], signer: string): { ok: number; replace: RelayKeyFinding[] } {
  let ok = 0;
  const replace: RelayKeyFinding[] = [];
  for (const k of keys) {
    const p = k.access_key.permission;
    if (p === 'FullAccess' || p.FunctionCall.receiver_id !== signer) continue;
    const methods = p.FunctionCall.method_names;
    if (KEY_POOLS.some((pool) => sameSet(methods, POOL_METHODS[pool]))) {
      ok += 1;
      continue;
    }
    let best: KeyPool = 'session';
    let score = -1;
    for (const pool of KEY_POOLS) {
      const common = methods.filter((x) => POOL_METHODS[pool].includes(x)).length;
      if (common > score) {
        best = pool;
        score = common;
      }
    }
    replace.push({ publicKey: k.public_key, pool: best, missing: POOL_METHODS[best].filter((x) => !methods.includes(x)), extra: methods.filter((x) => !POOL_METHODS[best].includes(x)) });
  }
  return { ok, replace };
}

function relayKeyLines(m: Manifest, r: { ok: number; replace: RelayKeyFinding[] }): string[] {
  if (!r.replace.length) return [`every relay key's methods match this build (${r.ok} key${r.ok === 1 ? '' : 's'})`];
  const out = [`${r.replace.length} relay key${r.replace.length === 1 ? '' : 's'} of ${m.relayer} must be replaced after the upgrade (their methods can't be edited):`];
  for (const f of r.replace) {
    const parts = [f.missing.length ? `lacks ${f.missing.join(', ')}` : '', f.extra.length ? `has ${f.extra.join(', ')} too` : ''].filter(Boolean).join('; ');
    out.push(`  ${f.publicKey} (${f.pool} pool): ${parts}`);
  }
  out.push(`  after contract:execute: corepack pnpm --filter @hana-id/scripts run deploy-contract ${m.name}   (read its plan: it should list only this key swap), then the same with --yes`);
  return out;
}

// ---- the chain, read ----

export interface ChainState {
  chainId: string;
  blockMs: number;
  signer: AccountView | null;
  codeBytes: number | null;
  config: ContractConfig | null;
  gov: GovernanceView | null;
  dao: AccountView | null;
  policy: SputnikPolicy | null;
  proposals: DaoProposal[];
  relayerKeys: AccessKeyListEntry[];
}

async function tryRead<T>(what: string, f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    throw new Error(`could not read ${what}: ${(e as Error).message.slice(0, 300)}`);
  }
}

/** Every read the steps judge by (views only). */
export async function readChain(m: Manifest, rpc: UpgradeRpc): Promise<ChainState> {
  const dao = m.council!.dao;
  const chainId = await tryRead(`the network's name from ${m.rpc}`, () => rpc.chainId());
  const blockMs = await tryRead('the latest final block', () => rpc.blockTimeMs());
  const signer = await tryRead(`${m.signer}`, () => rpc.account(m.signer));
  const codeBytes = signer ? await tryRead(`${m.signer}'s code size`, () => rpc.codeSize(m.signer)) : null;
  const config = signer ? await tryRead(`${m.signer} get_config`, () => rpc.view<ContractConfig>(m.signer, 'get_config')) : null;
  const gov = signer ? await tryRead(`${m.signer} get_governance`, () => rpc.view<GovernanceView>(m.signer, 'get_governance')) : null;
  const daoAccount = await tryRead(dao, () => rpc.account(dao));
  const policy = daoAccount ? await tryRead(`${dao} get_policy`, () => rpc.view<SputnikPolicy>(dao, 'get_policy')) : null;
  const proposals = daoAccount ? await tryRead(`${dao}'s proposals`, () => recentProposals(rpc, dao)) : [];
  const relayerKeys = await tryRead(`${m.relayer}'s access keys`, () => rpc.accessKeys(m.relayer));
  return { chainId, blockMs, signer, codeBytes, config, gov, dao: daoAccount, policy, proposals, relayerKeys };
}

/** What stops every step (the wrong network, no contract, an owner or council that isn't the manifest's). */
export function chainProblems(m: Manifest, s: ChainState, o: { sputnikCodeHash: string; sputnikPolicy: SputnikPolicy }): string[] {
  const out: string[] = [];
  const dao = m.council!.dao;
  if (s.chainId !== 'testnet') out.push(`${m.rpc} says it is "${s.chainId}", not testnet`);
  if (!s.signer) out.push(`${m.signer} does not exist`);
  else if (!s.config || !s.gov) out.push(`${m.signer} answers no get_config / get_governance: not a hana-signer with governance`);
  if (s.config && s.config.owner !== dao) out.push(`${m.signer}'s owner is ${String(s.config.owner)}, not the council DAO ${dao} (envs/${m.name}.json)`);
  if (!s.dao) out.push(`the council DAO ${dao} does not exist`);
  else if (s.dao.code_hash !== o.sputnikCodeHash) out.push(`${dao} runs code ${s.dao.code_hash}, not the pinned Sputnik DAO ${o.sputnikCodeHash} (contracts/sputnik/pin.json)`);
  else if (!s.policy) out.push(`${dao} answers no get_policy`);
  else for (const b of policyProblems(s.policy, m.council!.members, o.sputnikPolicy).blockers) out.push(`${dao}: ${b} (D81: exactly ${m.council!.members.join(', ')}, 2 of 3)`);
  return out;
}

/** The ExpectedCall of this build's proposal: what contract:propose makes, and what contract:approve accepts. */
export const upgradeCall = (m: Manifest, codeHash: string): ExpectedCall => ({
  receiver: m.signer,
  method: 'propose_upgrade',
  args: { code_hash: codeHash },
  deposit: 0n,
  gas: PROPOSAL_CALL_GAS,
  descriptionPrefix: descriptionPrefix(m),
});

/** A proposal in one line: its id, what it calls, who approved. */
function proposalText(p: DaoProposal): string {
  const calls = decodeFunctionCall(p.kind);
  const what = calls ? calls.map((c) => `${c.method}(${JSON.stringify(c.args)}) on ${c.receiver}`).join(' + ') : JSON.stringify(p.kind).slice(0, 120);
  const by = approvers(p);
  return `#${p.id} ${what}, proposed by ${p.proposer}, approved by ${by.join(', ') || 'nobody yet'}`;
}

/** Open proposals on the DAO that call propose_upgrade on the signer: this build's exact one(s), and every other. */
export function openUpgradeProposals(m: Manifest, s: ChainState, codeHash: string): { ours: DaoProposal[]; others: DaoProposal[] } {
  const ours: DaoProposal[] = [];
  const others: DaoProposal[] = [];
  if (!s.policy) return { ours, others };
  for (const p of s.proposals) {
    if (!isOpen(p, s.policy, s.blockMs)) continue;
    const differs = callDifferences(p, upgradeCall(m, codeHash));
    if (differs === null) continue;
    (differs.length === 0 ? ours : others).push(p);
  }
  return { ours, others };
}

const needed = (s: ChainState): number => {
  const group = s.policy ? councilGroup(s.policy) : null;
  return s.policy && group ? votesNeeded(s.policy.default_vote_policy.threshold, group.length) : 2;
};

/** Where the upgrade of this build stands, and the next command. */
export function nextStep(m: Manifest, s: ChainState, codeHash: string): string[] {
  const env = m.name;
  if (s.signer?.code_hash === codeHash) return [`${m.signer} already runs this build. Check it:`, `  ${cmd('verify', env)}`];
  const pending = s.gov?.pending_upgrade;
  if (pending?.code_hash === codeHash) {
    return [`The council approved this build; it can be executed from ${iso(pending.executable_at_ms + EXECUTE_MARGIN_MS)} (chain time). Then:`, `  ${cmd('execute', env)}`];
  }
  const { ours } = openUpgradeProposals(m, s, codeHash);
  const mine = ours[ours.length - 1];
  if (mine) {
    const have = approvers(mine);
    const left = m.council!.members.filter((x) => !have.includes(x));
    return [
      `Proposal #${mine.id} proposes this build; approved by ${have.join(', ') || 'nobody yet'} (${needed(s)} needed). Next, one approval per person, each in their own terminal:`,
      `  ${cmd('approve', env, `--proposal ${mine.id} --member <your council account: ${left.join(' or ')}>`)}`,
    ];
  }
  return [
    `Next: propose it, as one council member (it shows what it sends and asks you to type ${env}):`,
    `  ${cmd('propose', env, `--member <your council account: ${m.council!.members.join(' or ')}>`)}`,
    `Then two approvals, by two different people (contract:approve), the wait (${waitText(s)}), contract:execute, contract:verify.`,
  ];
}

const waitText = (s: ChainState): string => {
  const ms = s.config?.governance_delay_ms;
  if (typeof ms !== 'number') return 'governance_delay_ms, unreadable';
  return ms < 120_000 ? `${ms / 1000} s` : ms < 7_200_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`;
};

// ---- the record ----

export const recordFile = (env: string, secretsRoot?: string): string => join(secretsDir(env, secretsRoot), UPGRADE_RECORD_FILE);

/** Why the record can't be used, or null. `head`: undefined skips the commit check (contract:verify). */
export function recordProblem(v: unknown, o: { env: string; head?: string; now: number }): string | null {
  if (v === undefined || v === null) return 'there is no record from contract:prepare for this env';
  const r = v as Partial<UpgradeRecord>;
  const w = r.wasm as Partial<UpgradeRecord['wasm']> | undefined;
  const b = r.before as Partial<UpgradeRecord['before']> | undefined;
  if (
    r.format !== UPGRADE_RECORD_FORMAT ||
    typeof r.commit !== 'string' ||
    typeof r.preparedAt !== 'string' ||
    !w ||
    typeof w.path !== 'string' ||
    !Number.isInteger(w.bytes) ||
    typeof w.codeHash !== 'string' ||
    !BASE58_HASH.test(w.codeHash) ||
    !Number.isInteger(r.stateVersionAfter) ||
    !b ||
    typeof b.codeHash !== 'string' ||
    !Number.isInteger(b.stateVersion)
  ) {
    return 'the record is not one this version of contract:prepare writes';
  }
  if (r.env !== o.env) return `the record is for ${String(r.env)}, not ${o.env}`;
  const at = Date.parse(r.preparedAt);
  if (!Number.isFinite(at)) return 'the record has no readable time';
  if (at > o.now + RECORD_CLOCK_SKEW_MS) return `the record is dated ${r.preparedAt}, in the future`;
  if (o.head !== undefined && r.commit !== o.head) return `the record was made at commit ${r.commit.slice(0, 12)}, and this checkout is at ${o.head.slice(0, 12)}`;
  return null;
}

// ---- contract:prepare ----

export async function contractPrepare(argv: readonly string[], deps: UpgradeDeps = {}): Promise<number> {
  return recorded(deps, (ev) => runContractPrepare(argv, deps, ev));
}

async function runContractPrepare(argv: readonly string[], deps: UpgradeDeps, ev: RunEvents): Promise<number> {
  const { env } = parseStep(argv, {});
  const log = deps.log ?? ((l: string) => console.log(l));
  const now = deps.now ?? Date.now;
  const git = deps.git ?? gitIn(repoRoot);
  const pre = preflight({
    env,
    manifestText: (deps.readManifestText ?? defaultManifestText)(env),
    processEnv: deps.env ?? process.env,
    git,
    readStamp: deps.readStamp ?? defaultReadStamp,
    now: now(),
    skipVerifyReason: undefined,
    stampsSelected: false,
    command: 'contract:prepare',
    // It runs no wrangler, so no .env file is read for wrangler's endpoint settings (the shell's are still refused).
    dotEnv: NO_DOTENV_SCAN,
  });
  log(`contract:prepare ${env}: builds the contract and reads the chain; changes nothing on ${env}`);
  const refusals = [...pre.refusals];
  const envWhy = pre.manifest ? envProblem(pre.manifest) : null;
  if (envWhy) refusals.push(envWhy);
  // The run record opens once the env is a sandbox env these steps act on (as deploy:all's: PR 441's review, L5).
  if (pre.manifest && !envWhy) ev.start({ type: 'run-started', command: 'contract:prepare', env, head: pre.head, flags: [] });
  if (refusals.length || !pre.manifest || !pre.head) {
    ev.end({ verdict: 'refused', exit: 1, why: refusals.join(' · ') });
    log('');
    for (const r of refusals) log(`REFUSED: ${r}`);
    log(`\nNothing was built or read, and no record was written. Fix the above, then run this again:\n  ${cmd('prepare', env)}`);
    return 1;
  }
  const m = pre.manifest;
  /** The record's step running now (build, then chain). */
  let open: ((verdict: 'pass' | 'fail', why?: string) => void) | null = null;
  const fail = (lines: string[]): number => {
    open?.('fail', lines.join(' · '));
    ev.end({ verdict: 'fail', exit: 1, why: lines.join(' · ') });
    log('');
    for (const l of lines) log(`FAILED: ${l}`);
    log(`\nNo record was written, so the next steps will refuse. Nothing was changed on ${env}. Fix the above, then run this again:\n  ${cmd('prepare', env)}`);
    return 1;
  };

  // The build, exactly as deploy-contract runs it (cargo-near 0.22.0, --no-abi: without it the hash differs).
  open = ev.step('build', 'build', 'build (contracts/hana-signer)');
  log('── build (contracts/hana-signer)');
  let wasmPath: string;
  try {
    wasmPath = await (deps.build ?? cargoBuildWasm)(log);
  } catch (e) {
    const why = (e as Error).message;
    // cargoBuildWasm's own "Wasm build failed (exit n)" already says it.
    return fail([/^wasm build failed/iu.test(why) ? why : `the build failed: ${why}`]);
  }
  // The commit and tree again (PR 568's review, M1): a checkout switched while it built (another terminal, an editor)
  // would make the record name one commit and the wasm another's. A switch and a switch back within one build (A to B
  // to A) leaves the same commit and tree and is not caught.
  const headAfter = git(['rev-parse', '--verify', 'HEAD']);
  const treeAfter = git(['rev-parse', '--verify', 'HEAD^{tree}']);
  if (headAfter.status !== 0 || headAfter.stdout.trim() !== pre.head || treeAfter.status !== 0 || treeAfter.stdout.trim() !== pre.tree) {
    return fail([`the checkout changed while it built (HEAD was ${pre.head.slice(0, 12)} before the build, ${headAfter.status === 0 ? headAfter.stdout.trim().slice(0, 12) : 'unreadable'} after): the wasm may be another commit's. Don't switch branches while it builds`]);
  }
  const status = git(['status', '--porcelain=v1', '--untracked-files=normal']);
  if (status.status !== 0 || status.stdout.trim() !== '') return fail(['the build changed files in this checkout (git status is not clean): the code hash would not be this commit\'s']);
  const code = (deps.readWasm ?? readFileSync)(wasmPath);
  const wasmWhy = signerWasmProblem(code) ?? sizeProblem(code.length);
  if (wasmWhy) return fail([`${rel(wasmPath)}: ${wasmWhy}`]);
  const codeHash = codeHashOf(code);
  const after = stateVersionOf((deps.readStateVersionSource ?? (() => readFileSync(STATE_VERSION_SOURCE, 'utf8')))());
  if (after === null) return fail([`no "pub const STATE_VERSION: u32 = N;" in ${rel(STATE_VERSION_SOURCE)}`]);
  open('pass', `${bytesText(code.length)}, layout version ${after}`);
  ev.emit({ type: 'upgrade', codeHash, layout: after });

  // The chain, by views only.
  open = ev.step('chain', 'read', `reading ${env} (views only)`);
  log(`── reading ${env} from ${m.rpc} (views only)`);
  let s: ChainState;
  const rpc = (deps.rpc ?? ((u) => new NearRpc(u)))(m.rpc);
  try {
    s = await readChain(m, rpc);
  } catch (e) {
    return fail([(e as Error).message]);
  }
  const problems = chainProblems(m, s, { sputnikCodeHash: deps.sputnikCodeHash ?? readPin().code_hash, sputnikPolicy: deps.sputnikPolicy ?? readPolicyTemplate() });
  if (s.gov && s.gov.state_version > after) problems.push(`${m.signer} is at layout version ${s.gov.state_version}, newer than this build's ${after}: its migrate would refuse that state (an older build can't come back by upgrade)`);
  if (problems.length) return fail(problems);
  // Code of layout v6 or later: its migrate refuses a state that uses the name `passkey`, and its passkey sign-ups need
  // the relayer to be a sponsor (docs/operations.md "Upgrading the signer to v6 (passkeys)", steps 3 and 4).
  if (after >= 6) {
    let issuer: unknown;
    let selfIssued: unknown;
    try {
      issuer = await tryRead(`${m.signer} get_issuer("${PASSKEY_PROVIDER}")`, () => rpc.view<unknown>(m.signer, 'get_issuer', { provider: PASSKEY_PROVIDER }));
      selfIssued = await tryRead(`${m.signer} get_self_issued("${PASSKEY_PROVIDER}")`, () => rpc.view<unknown>(m.signer, 'get_self_issued', { provider: PASSKEY_PROVIDER }));
    } catch (e) {
      return fail([(e as Error).message]);
    }
    const uses = passkeyNameUses(s.config!, issuer, selfIssued, s.gov!.state_version);
    if (uses.length) problems.push(`the name ${PASSKEY_PROVIDER} is taken on ${m.signer} (${uses.join('; ')}): this build's migrate refuses that state (The provider name passkey is taken), so execute_upgrade would revert and use up the proposal. Stop and tell the Tech Lead`);
    const sponsor = relayerSponsorProblem(m, s.config!);
    if (sponsor) problems.push(sponsor);
    if (problems.length) return fail(problems);
  }
  open('pass');
  open = null;
  const gov = s.gov!;
  const config = s.config!;
  const signer = s.signer!;
  const warnings: string[] = [];
  const pending = gov.pending_upgrade;
  if (pending && pending.code_hash !== codeHash) warnings.push(`another upgrade is pending on ${m.signer}: ${pending.code_hash} (executable from ${iso(pending.executable_at_ms)}). contract:propose and contract:approve refuse while it is there: find out whose it is first`);
  const { ours, others } = openUpgradeProposals(m, s, codeHash);
  for (const p of others) warnings.push(`open council proposal ${proposalText(p)} proposes another upgrade. contract:propose refuses while it is open: reject it (corepack pnpm --filter @hana-id/scripts run admin ${env} owner:vote ${p.id} --member <m> --reject --yes) or let it expire`);
  const free = freeYocto(signer);
  const need = upgradeNeedsYocto(code.length, s.codeBytes);
  if (signer.code_hash !== codeHash && free < need) warnings.push(`${m.signer} has ${formatNear(free < 0n ? 0n : free)} free and the upgrade needs about ${formatNear(need)}: send it at least ${formatNear(need - free)} before contract:execute, which refuses until then (short, the upgrade fails and has to be proposed again)`);
  const relay = relayKeysToReplace(s.relayerKeys, m.signer);
  const unrecorded = typeof config.unrecorded_wallets === 'boolean' ? config.unrecorded_wallets : null;

  const out: string[] = [];
  const say = (l = '') => out.push(l);
  say();
  say(`════ ${env}: the contract upgrade (contract:prepare; nothing was changed) ════`);
  say(`  Commit:          ${pre.head}${pre.why ? ` (${pre.why})` : ''}`);
  if (pre.stamp) for (const l of verifyLines(pre.stamp)) say(l.replace(/^ {2}verify: {3}/u, '  Full check:      '));
  say(`  New code:        ${rel(wasmPath)}, ${bytesText(code.length)}, code hash ${codeHash}`);
  say(`  Live code:       ${m.signer} runs ${signer.code_hash}${s.codeBytes === null ? '' : `, ${bytesText(s.codeBytes)}`}, layout version ${gov.state_version}`);
  say(`  After it:        layout version ${after} (STATE_VERSION in ${rel(STATE_VERSION_SOURCE)})${after === gov.state_version ? ', the same: no layout change' : ''}`);
  say(`  Waiting time:    ${waitText(s)} between the council's approval and the moment it can be executed (governance_delay_ms)`);
  say(`  Pending:         ${pending ? `${pending.code_hash}${pending.code_hash === codeHash ? ' (this build)' : ' (ANOTHER build)'}, executable from ${iso(pending.executable_at_ms)}` : 'no upgrade is pending'}`);
  say(`  Council:         ${m.council!.dao}, ${needed(s)} of ${m.council!.members.length} (${m.council!.members.join(', ')}), as envs/${env}.json says`);
  say(`  Open proposals:  ${ours.length ? `this build: ${ours.map(proposalText).join('; ')}` : 'none for this build'}${others.length ? `; ${others.length} for ANOTHER upgrade` : ''}`);
  say(`  Balance:         ${formatNear(free < 0n ? 0n : free)} free; the upgrade locks about ${formatNear(need)} more${s.codeBytes === null ? ' (the live code size could not be read: counted whole)' : ''}: ${free >= need ? 'enough' : 'NOT ENOUGH'}`);
  say(`  Migration flag:  unrecorded_wallets ${unrecorded === null ? 'not in get_config' : String(unrecorded)} (contract:verify checks it is unchanged)`);
  say(`  Paused:          ${config.paused === true ? 'yes (execute_upgrade is allowed while paused)' : 'no'}`);
  if (after >= 6) say(`  Passkey checks:  the name ${PASSKEY_PROVIDER} is free and ${m.relayer} is a sponsor (layout v6 and later need both)`);
  const rk = relayKeyLines(m, relay);
  say(`  Relay keys:      ${rk[0]}`);
  for (const l of rk.slice(1)) say(`                   ${l}`);

  const file = recordFile(env, deps.secretsRoot);
  const record: UpgradeRecord = {
    format: UPGRADE_RECORD_FORMAT,
    env,
    commit: pre.head,
    preparedAt: iso(now()),
    wasm: { path: wasmPath, bytes: code.length, codeHash },
    stateVersionAfter: after,
    before: { codeHash: signer.code_hash, stateVersion: gov.state_version, unrecordedWallets: unrecorded },
  };
  (deps.writeRecord ?? writeSecretJson)(file, record);
  say(`  Record:          ${rel(file)} (for the next steps: this commit and this build only)`);
  for (const w of warnings) say(`\n!!! WARNING: ${w}`);
  say();
  for (const l of nextStep(m, s, codeHash)) say(l);
  ev.end({ verdict: 'pass', exit: 0, ...(warnings.length ? { why: `${warnings.length} warning${warnings.length === 1 ? '' : 's'}: ${warnings.join(' · ')}` } : {}) });
  for (const l of out) log(l);
  return 0;
}

// ---- the steps that sign ----

interface Started {
  step: 'propose' | 'approve' | 'execute';
  m: Manifest;
  env: string;
  record: UpgradeRecord;
  code: Buffer;
  rpc: UpgradeRpc;
  /** The manifest's rpcFallback, a second provider (approve reads the proposal on both), or null when it has none. */
  fallback: UpgradeRpc | null;
  log: (l: string) => void;
  dryRun: boolean;
  args: ReturnType<typeof parseCli>;
  /** The step's run record (D1093): a no-op on --dry-run. */
  ev: RunEvents;
  /** How the send ended, for the record, when not by its exit code alone (set by the step's send). */
  outcome?: { verdict: 'pass' | 'fail' | 'refused'; why: string };
}

/**
 * The checks every signing step makes before reading the chain: a testnet sandbox env owned by its council, a terminal
 * to ask on (unless --dry-run), a clean checkout at the record's commit, and the wasm on disk still the recorded build.
 */
function start(step: 'propose' | 'approve' | 'execute', argv: readonly string[], deps: UpgradeDeps, strings: string[], ev: RunEvents): Started | number {
  const { env, args } = parseStep(argv, { strings, booleans: ['dry-run'] });
  const log = deps.log ?? ((l: string) => console.log(l));
  const dryRun = args.flag('dry-run');
  log(`contract:${step} ${env}${dryRun ? ' (dry run: it checks and shows the plan, and sends nothing)' : ''}`);
  const refuse = (why: string, after = ''): number => {
    ev.end({ verdict: 'refused', exit: 1, why });
    log(`\nREFUSED: ${why}\n\nNothing was sent.${after}`);
    return 1;
  };
  const mt = testnetManifest(env, (deps.readManifestText ?? defaultManifestText)(env));
  if ('why' in mt) return refuse(mt.why);
  const envWhy = envProblem(mt.m);
  if (envWhy) return refuse(envWhy);
  // The run record (D1093) opens once the env is a sandbox env these steps act on; a dry run writes none.
  if (!dryRun) ev.start({ type: 'run-started', command: `contract:${step}`, env, head: null, flags: [] });
  // Up front, before anything is read: the step can only go on after the env name is typed.
  if (!dryRun && !(deps.interactive ?? (() => process.stdin.isTTY === true))()) {
    return refuse(`there is no terminal to ask on, and this step asks you to type ${deps.confirmWith === 'code' ? 'the code it shows' : env} before it sends anything: run it in your own terminal (or add --dry-run to see the plan)`);
  }
  const git = deps.git ?? gitIn(repoRoot);
  const head = git(['rev-parse', '--verify', 'HEAD']);
  const st = git(['status', '--porcelain=v1', '--untracked-files=normal']);
  if (head.status !== 0 || st.status !== 0) return refuse('not a git checkout (git rev-parse HEAD / git status failed)');
  if (st.stdout.trim() !== '') return refuse('the checkout has uncommitted or untracked changes (git status): the steps run from the clean checkout contract:prepare built');
  const file = recordFile(env, deps.secretsRoot);
  const raw = (deps.readRecord ?? readSecretJson)(file);
  const problem = recordProblem(raw, { env, head: head.stdout.trim(), now: (deps.now ?? Date.now)() });
  if (problem) return refuse(`${problem} (${rel(file)})`, ` Run contract:prepare first (it builds and reads only):\n  ${cmd('prepare', env)}`);
  const record = raw as UpgradeRecord;
  let code: Buffer;
  try {
    code = (deps.readWasm ?? readFileSync)(record.wasm.path);
  } catch {
    return refuse(`the built wasm ${rel(record.wasm.path)} is gone`, ` Run contract:prepare again:\n  ${cmd('prepare', env)}`);
  }
  if (codeHashOf(code) !== record.wasm.codeHash || code.length !== record.wasm.bytes) {
    return refuse(`${rel(record.wasm.path)} is not the build contract:prepare recorded (code hash ${codeHashOf(code)}, recorded ${record.wasm.codeHash}): something rebuilt it`, ` Run contract:prepare again:\n  ${cmd('prepare', env)}`);
  }
  const wasmWhy = signerWasmProblem(code);
  if (wasmWhy) return refuse(`${rel(record.wasm.path)}: ${wasmWhy}`);
  ev.emit({ type: 'upgrade', codeHash: record.wasm.codeHash, layout: record.stateVersionAfter });
  const rpcAt = deps.rpc ?? ((u) => new NearRpc(u));
  return { step, m: mt.m, env, record, code, rpc: rpcAt(mt.m.rpc), fallback: mt.m.rpcFallback ? rpcAt(mt.m.rpcFallback) : null, log, dryRun, args, ev };
}

/** --member: required (a key is never chosen for the person), and a member of the manifest's council. */
function memberArg(m: Manifest, args: ReturnType<typeof parseCli>): string {
  const member = args.str('member');
  if (!member) throw new CliError(`--member <your council account> is required (one of ${m.council!.members.join(', ')}): the step signs as that member, and never picks one for you`);
  if (!m.council!.members.includes(member)) throw new CliError(`--member ${member} is not a council member of ${m.name} (${m.council!.members.join(', ')})`);
  return member;
}

/** The member's key file, by path only (dev envs: .secrets/<env>/council/<member>.json, as council.ts loadMemberKey reads it). */
const memberKeyPath = (m: Manifest, member: string, secretsRoot?: string): string => councilKeyFile(m.name, member, secretsRoot);

/** The public key of the member's key file, for the plan (its `public_key` field: the secret key is not read here). */
function memberKey(m: Manifest, member: string, secretsRoot?: string): { publicKey: string } | { refusal: string } {
  const keyPath = memberKeyPath(m, member, secretsRoot);
  const k = councilPublicKey(m.name, member, secretsRoot);
  if (!k) return { refusal: `there is no key file for ${member} at ${rel(keyPath)}` };
  if (k.accountId !== member) return { refusal: `the key file ${rel(keyPath)} is for ${k.accountId === undefined ? 'no account' : isNearAccount(k.accountId) ? k.accountId : 'another account'} (its account_id), not ${member}` };
  if (!k.publicKey) return { refusal: `the key file ${rel(keyPath)} names no public_key for ${member}: the step shows the key it signs with before it asks` };
  return { publicKey: k.publicKey };
}

/** The relayer's key in the legacy keychain, by path only (keys.ts findLegacyCredential reads it; it also takes a folder). */
function relayerKeyPath(m: Manifest, home?: string): { path: string; shown: string; exists: boolean } {
  const dir = credentialsDir(m.network, home ?? homedir());
  const file = join(dir, `${m.relayer}.json`);
  const sub = join(dir, m.relayer);
  const shown = (p: string) => (home ? p : p.replace(homedir(), '~'));
  if (existsSync(file)) return { path: file, shown: shown(file), exists: true };
  if (existsSync(sub)) return { path: sub, shown: `${shown(sub)}/ (the first *.json in it)`, exists: true };
  return { path: file, shown: shown(file), exists: false };
}

interface Judged {
  /** Why the step can't send now (null: it can). */
  refusal: string | null;
  /** Extra lines after a refusal (where things stand). */
  after?: string[];
  /** What it will send, for the plan. */
  plan: string[];
  /** Exactly what it will send (with no refusal): the send builds its transaction from this. */
  tx?: TxPlan;
  /** The key file the send loads, by its path. */
  keyFile?: string;
}

/**
 * Shows the plan, asks for the env name (or, with confirmWith 'code', the transaction's code), reads and judges the
 * chain again, refuses when the transaction's code is not the one shown before the question, then sends with the plan
 * it shown: `send` builds its transaction from that TxPlan.
 */
async function confirmAndSend(st: Started, deps: UpgradeDeps, judge: () => Promise<Judged>, send: (tx: TxPlan) => Promise<number>): Promise<number> {
  const { log, env, ev, m } = st;
  const byCode = deps.confirmWith === 'code';
  const checked = ev.step('check', 'read', 'the chain, read and judged');
  const first = await judge();
  checked(first.refusal ? 'fail' : 'pass', first.refusal ?? undefined);
  if (first.refusal) {
    ev.end({ verdict: 'refused', exit: 1, why: first.refusal });
    log(`\nREFUSED: ${first.refusal}`);
    for (const l of first.after ?? []) log(l);
    log('\nNothing was sent.');
    return 1;
  }
  if (!first.tx || first.keyFile === undefined) throw new Error(`contract:${st.step}: the reading passed with no transaction plan`);
  // The transaction as the question shows it, in full: what is compared after the answer and just before the send.
  const shown = frozenPlan(first.tx);
  const canonicalAtQuestion = canonicalTx(env, m.network, shown);
  // A random value of this run goes into the code only: a code typed for an earlier run of this step is refused here.
  const code = txCode(env, m.network, shown, randomBytes(16).toString('hex'));
  // The hook gets its own frozen copy: it can't change what is signed.
  deps.onPlan?.(Object.freeze({ step: st.step, tx: frozenPlan(shown), code, keyFile: first.keyFile }));
  log('');
  for (const l of first.plan) log(l);
  if (st.dryRun) {
    log(`\nDry run: nothing was sent. Without --dry-run it asks you to type ${byCode ? 'its code' : env}, checks the chain again, then sends it.`);
    return 0;
  }
  ev.emit({ type: 'waiting', for: byCode ? 'confirm' : 'env-name' });
  const question = byCode ? `\nThis sends one transaction on ${env}. Type the code (${code}) to send it: ` : `\nThis sends one transaction on ${env}. Type the env name (${env}) to send it: `;
  const answer = (await (deps.ask ?? askOnTerminal)(question)).trim();
  if (answer !== (byCode ? code : env)) {
    ev.end({ verdict: 'stopped', exit: 1, why: answer === '' ? 'no answer was read' : byCode ? 'the answer was not the code' : 'the answer was not the env name' });
    log(`Stopped: nothing was sent.${answer === '' ? ' No answer was read: run it in your own terminal.' : ''}`);
    return 1;
  }
  // The question may have waited: the chain is read and judged again.
  const checkedAgain = ev.step('check-again', 'read', 'the chain, read and judged again after the answer');
  const again = await judge();
  // The transaction it would send now must be the one shown before the question, by its code.
  const changed = !again.refusal && (!again.tx || canonicalTx(env, m.network, again.tx) !== canonicalAtQuestion);
  const refusal = again.refusal ?? (changed ? 'The plan changed. Read it again.' : null);
  checkedAgain(refusal ? 'fail' : 'pass', refusal ?? undefined);
  if (refusal) {
    ev.end({ verdict: 'refused', exit: 1, why: `after the question: ${refusal}` });
    log(`\nREFUSED after the question: ${refusal}`);
    for (const l of again.after ?? []) log(l);
    log('\nNothing was sent.');
    return 1;
  }
  const sending = ev.step('send', 'send', 'one transaction');
  try {
    // `shown` is frozen: the plan compared after the answer is the one sent.
    const exit = await send(shown);
    const o = st.outcome ?? (exit === 0 ? { verdict: 'pass' as const, why: '' } : { verdict: 'fail' as const, why: 'see the terminal' });
    sending(exit === 0 ? 'pass' : 'fail', o.why || undefined);
    ev.end({ verdict: o.verdict, exit, ...(o.why ? { why: o.why } : {}) });
    return exit;
  } catch (e) {
    if (e instanceof PlanChanged) {
      // Thrown before the transaction was built or sent (the key file or the wasm is not the plan's).
      sending('fail', 'The plan changed. Read it again.');
      ev.end({ verdict: 'refused', exit: 1, why: 'The plan changed. Read it again.' });
      log(`\nREFUSED: The plan changed. Read it again. (${e.message.slice(0, 300)})\n\nNothing was sent.`);
      return 1;
    }
    if (e instanceof NothingSent) {
      // Thrown before the transaction was built or sent (its key could not be loaded).
      sending('fail', 'stopped before sending: nothing was sent');
      ev.end({ verdict: 'refused', exit: 1, why: 'stopped before sending: the key could not be loaded; nothing was sent' });
      log(`\nREFUSED: ${e.message.slice(0, 400)}\n\nNothing was sent.`);
      return 1;
    }
    // A fixed sentence: the error names the transaction (its hash), which the record never holds (D1093).
    sending('fail', 'stopped after the answer: see the terminal');
    ev.end({ verdict: 'fail', exit: 1, why: 'stopped after the answer; a transaction may have been sent: see the terminal' });
    // A send can fail after the transaction reached the chain (a failed receipt, no answer in time): never say "nothing was sent" here.
    log(`\n!!! The step stopped after your answer: ${(e as Error).message.slice(0, 500)}`);
    log(`A transaction may have been sent: when it got that far, its hash is in the line above. Before running any step again, see where things stand (reads only): ${cmd('prepare', env)}`);
    return 1;
  }
}

/** Reads and judges the chain the same way for every step; a read failure is a refusal. */
async function judged(st: Started, deps: UpgradeDeps, f: (s: ChainState) => Judged | Promise<Judged>): Promise<Judged> {
  let s: ChainState;
  try {
    s = await readChain(st.m, st.rpc);
  } catch (e) {
    return { refusal: (e as Error).message, plan: [] };
  }
  const problems = chainProblems(st.m, s, { sputnikCodeHash: deps.sputnikCodeHash ?? readPin().code_hash, sputnikPolicy: deps.sputnikPolicy ?? readPolicyTemplate() });
  if (problems.length) return { refusal: problems.join('; '), plan: [] };
  return f(s);
}

/** The refusals propose and approve share: already live, already approved, another upgrade pending. */
function settledProblem(st: Started, s: ChainState): Judged | null {
  const hash = st.record.wasm.codeHash;
  if (s.signer?.code_hash === hash) return { refusal: `${st.m.signer} already runs this build (${hash})`, after: nextStep(st.m, s, hash), plan: [] };
  const pending = s.gov!.pending_upgrade;
  if (pending?.code_hash === hash) return { refusal: 'the council already approved this build: it is the pending upgrade', after: nextStep(st.m, s, hash), plan: [] };
  if (pending) {
    return {
      refusal: `another upgrade is pending on ${st.m.signer}: ${pending.code_hash} (executable from ${iso(pending.executable_at_ms)}). A new approval would replace it without anyone deciding to: find out whose it is first. The council cancels it with cancel_upgrade (admin ${st.env} owner:call cancel_upgrade)`,
      plan: [],
    };
  }
  return null;
}

/**
 * Why the plan's key can't sign for `account`, or null: the public key must be a full-access key of that account on
 * chain (the key file's `public_key` field is what the plan shows; this checks the chain agrees before the question).
 */
async function keyOnChainProblem(rpc: UpgradeRpc, account: string, publicKey: string, keyFile: string, keys?: readonly AccessKeyListEntry[]): Promise<string | null> {
  let list: readonly AccessKeyListEntry[];
  try {
    list = keys ?? (await rpc.accessKeys(account));
  } catch (e) {
    return `could not read ${account}'s access keys: ${(e as Error).message.slice(0, 200)}`;
  }
  if (list.some((k) => k.public_key === publicKey && k.access_key.permission === 'FullAccess')) return null;
  return `the key file ${rel(keyFile)} names ${publicKey}, which is not a full-access key of ${account} on chain`;
}

/** The council's proposal bond in contracts/sputnik/policy.json (what the console accepts to send). */
const pinnedBond = (deps: UpgradeDeps): string => (deps.sputnikPolicy ?? readPolicyTemplate()).proposal_bond;

// ---- contract:propose ----

export async function contractPropose(argv: readonly string[], deps: UpgradeDeps = {}): Promise<number> {
  return recorded(deps, (ev) => runContractPropose(argv, deps, ev));
}

async function runContractPropose(argv: readonly string[], deps: UpgradeDeps, ev: RunEvents): Promise<number> {
  const st = start('propose', argv, deps, ['member'], ev);
  if (typeof st === 'number') return st;
  const { m, env, record, log } = st;
  const member = memberArg(m, st.args);
  ev.emit({ type: 'upgrade', codeHash: record.wasm.codeHash, member });
  const keyPath = memberKeyPath(m, member, deps.secretsRoot);
  const hash = record.wasm.codeHash;
  const dao = m.council!.dao;
  const description = `${descriptionPrefix(m)}propose_upgrade(${JSON.stringify({ code_hash: hash })}) on ${m.signer}`;
  let need = 2;
  const judge = () =>
    judged(st, deps, async (s) => {
      const settled = settledProblem(st, s);
      if (settled) return settled;
      const { ours, others } = openUpgradeProposals(m, s, hash);
      if (ours.length) return { refusal: `this build is already proposed: ${ours.map(proposalText).join('; ')}`, after: nextStep(m, s, hash), plan: [] };
      if (others.length) return { refusal: otherUpgradeRefusal(env, others), plan: [] };
      const key = memberKey(m, member, deps.secretsRoot);
      if ('refusal' in key) return { refusal: key.refusal, plan: [] };
      const onChain = await keyOnChainProblem(st.rpc, member, key.publicKey, keyPath);
      if (onChain) return { refusal: onChain, plan: [] };
      const bond = s.policy!.proposal_bond;
      // The console (asked for the code) sends no bond but the pinned policy's; the CLI shows the bond and goes on.
      if (deps.confirmWith === 'code' && bond !== pinnedBond(deps)) return { refusal: `the council's proposal bond is ${bond} yocto, not ${pinnedBond(deps)} as contracts/sputnik/policy.json says`, plan: [] };
      need = needed(s);
      const proposal = { description, kind: functionCallKind(m.signer, 'propose_upgrade', { code_hash: hash }, PROPOSAL_CALL_GAS) };
      return {
        refusal: null,
        tx: { signer: member, publicKey: key.publicKey, receiver: dao, actions: [jsonCall('add_proposal', { proposal }, ADD_PROPOSAL_GAS, BigInt(bond))] },
        keyFile: keyPath,
        plan: [
          'It sends one transaction:',
          `  add_proposal on ${dao}: a FunctionCall proposal of propose_upgrade({"code_hash":"${hash}"}) on ${m.signer} (100 Tgas, no deposit),`,
          `  with the council's bond of ${formatNear(BigInt(bond))} (returned when the proposal passes or is rejected),`,
          `  signed by ${member} with the key file ${rel(keyPath)}.`,
          `  The code: ${rel(record.wasm.path)}, ${bytesText(record.wasm.bytes)}, built at ${record.commit.slice(0, 12)} on ${record.preparedAt}.`,
          `Proposing is not an approval: ${needed(s)} council members approve it afterwards, each a different person (contract:approve).`,
        ],
      };
    });
  return confirmAndSend(st, deps, judge, async (plan) => {
    const key = loadPlanKey(plan, () => loadMemberKey(m, member, { secretsRoot: deps.secretsRoot, home: deps.home }));
    const { hash: tx, value } = await st.rpc.sendTx({ accountId: key.accountId, keyPair: key.keyPair }, plan.receiver, txActions(plan));
    log(`  sent: ${explorerTx(tx)}`);
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      st.outcome = { verdict: 'fail', why: 'the proposal transaction went through but returned no proposal id' };
      log(`\nThe proposal transaction went through but returned ${JSON.stringify(value)}, not a proposal id. Look it up before going on: corepack pnpm --filter @hana-id/scripts run admin ${env} owner:proposals`);
      return 1;
    }
    const p = await st.rpc.view<DaoProposal>(dao, 'get_proposal', { id: value });
    if (callDifferences(p, upgradeCall(m, hash))?.length !== 0) {
      st.outcome = { verdict: 'fail', why: `proposal #${value} is not the call this step made: do not approve it` };
      log(`\n!!! Proposal #${value} on ${dao} is not the call this step made (${proposalText(p)}). Do not approve it; find out why.`);
      return 1;
    }
    // Only now, read back as this build's call, does the proposal link the upgrade's steps in the console (D1093).
    ev.emit({ type: 'upgrade', codeHash: hash, proposal: value, member });
    st.outcome = { verdict: 'pass', why: `proposal #${value}, by ${member}` };
    log(`\nOK: proposal #${value} on ${dao} proposes ${hash}, by ${member}. Nobody has approved it yet.`);
    log(`Next: ${need} approvals, each by a different person, each in their own terminal:`);
    log(`  ${cmd('approve', env, `--proposal ${value} --member <their council account>`)}`);
    return 0;
  });
}

/** propose and approve refuse while another upgrade proposal is open: two would race, and whichever passes last wins. */
function otherUpgradeRefusal(env: string, others: readonly DaoProposal[]): string {
  return `the council has an open proposal for another upgrade: ${others.map(proposalText).join('; ')}. Two open upgrade proposals would race: whichever passes last wins. Reject it first (corepack pnpm --filter @hana-id/scripts run admin ${env} owner:vote <id> --member <m> --reject --yes) or let it expire`;
}

// ---- contract:approve ----

/** A proposal's content: what can't change after it is added (its votes and status can). */
const proposalContent = (p: DaoProposal): string => JSON.stringify([p.id, p.proposer, p.description, p.kind, p.submission_time]);

/**
 * Why proposal `id` can't be trusted as `p` (read on the env's `rpc`), or null: the manifest's `rpcFallback`, a second
 * provider, must say it is testnet and give the same proposal. One provider that lies can't then make a member approve
 * another proposal than the one shown.
 */
async function secondProviderProblem(st: Started, id: number, p: DaoProposal): Promise<string | null> {
  const { m } = st;
  if (!st.fallback) return `envs/${m.name}.json has no rpcFallback: an approval reads the proposal on two NEAR providers (the vote itself doesn't name what it approves)`;
  let chainId: string;
  let q: DaoProposal;
  try {
    chainId = await st.fallback.chainId();
    q = await st.fallback.view<DaoProposal>(m.council!.dao, 'get_proposal', { id });
  } catch (e) {
    return `could not read proposal #${id} on the second provider ${m.rpcFallback} (rpcFallback): ${(e as Error).message.slice(0, 200)}`;
  }
  if (chainId !== 'testnet') return `the second provider ${m.rpcFallback} (rpcFallback) says it is "${chainId}", not testnet`;
  if (!q || typeof q !== 'object' || proposalContent(q) !== proposalContent(p)) {
    let other: string;
    try {
      other = proposalText(q);
    } catch {
      other = String(JSON.stringify(q)).slice(0, 200);
    }
    return `the two NEAR providers disagree about proposal #${id}: ${m.rpc} shows ${proposalText(p)}; ${m.rpcFallback} shows ${other}. Nothing is approved on one provider's word`;
  }
  return null;
}

export async function contractApprove(argv: readonly string[], deps: UpgradeDeps = {}): Promise<number> {
  return recorded(deps, (ev) => runContractApprove(argv, deps, ev));
}

async function runContractApprove(argv: readonly string[], deps: UpgradeDeps, ev: RunEvents): Promise<number> {
  const st = start('approve', argv, deps, ['member', 'proposal'], ev);
  if (typeof st === 'number') return st;
  const { m, env, record, log } = st;
  const member = memberArg(m, st.args);
  const idText = st.args.str('proposal');
  if (idText === undefined || !/^\d+$/u.test(idText)) throw new CliError('--proposal <id> is required: the number contract:propose printed (it is checked to be exactly this build\'s proposal)');
  const id = Number(idText);
  ev.emit({ type: 'upgrade', codeHash: record.wasm.codeHash, member });
  // The council's proposal links this run with the upgrade's other steps in the console (D1093), once the chain shows
  // it is exactly this build's call: never a mistyped --proposal.
  let linked = false;
  const keyPath = memberKeyPath(m, member, deps.secretsRoot);
  const hash = record.wasm.codeHash;
  const dao = m.council!.dao;
  const judge = () =>
    judged(st, deps, async (s) => {
      const settled = settledProblem(st, s);
      if (settled) return settled;
      let p: DaoProposal;
      try {
        p = await st.rpc.view<DaoProposal>(dao, 'get_proposal', { id });
      } catch (e) {
        return { refusal: `the council ${dao} has no proposal #${id} (${(e as Error).message.slice(0, 200)})`, plan: [] };
      }
      const differs = callDifferences(p, upgradeCall(m, hash));
      if (differs === null) return { refusal: `proposal #${id} is not a propose_upgrade on ${m.signer}: ${proposalText(p)}`, plan: [] };
      if (differs.includes('args')) return { refusal: `proposal #${id} proposes another build than the one contract:prepare built here (${hash}): ${proposalText(p)}`, plan: [] };
      if (differs.length) return { refusal: `proposal #${id} differs from what contract:propose makes (its ${differs.join(', ')}): ${proposalText(p)}`, plan: [] };
      // The vote is not tied on chain to what it approves (the pinned Sputnik's act_proposal(id, action, memo) takes no
      // proposal kind), so the proposal is read on a second provider too and must be the same there.
      const second = await secondProviderProblem(st, id, p);
      if (second) return { refusal: second, plan: [] };
      if (!linked) {
        linked = true;
        ev.emit({ type: 'upgrade', codeHash: hash, proposal: id, member });
      }
      const others = openUpgradeProposals(m, s, hash).others.filter((o) => o.id !== id);
      if (others.length) return { refusal: otherUpgradeRefusal(env, others), plan: [] };
      if (p.status !== 'InProgress') return { refusal: `proposal #${id} is ${p.status}, not open for approval`, plan: [] };
      if (!isOpen(p, s.policy!, s.blockMs)) return { refusal: `proposal #${id} has expired (the council's proposals last ${Number(BigInt(s.policy!.proposal_period) / 3_600_000_000_000n)} h)`, plan: [] };
      const voted = p.votes?.[member];
      if (voted) return { refusal: `${member} already voted on #${id} (${voted}): each member votes once, and the next approval must come from a different person`, after: nextStep(m, s, hash), plan: [] };
      const key = memberKey(m, member, deps.secretsRoot);
      if ('refusal' in key) return { refusal: key.refusal, plan: [] };
      const onChain = await keyOnChainProblem(st.rpc, member, key.publicKey, keyPath);
      if (onChain) return { refusal: onChain, plan: [] };
      const have = approvers(p);
      const need = needed(s);
      const passes = have.length + 1 >= need;
      return {
        refusal: null,
        tx: votePlan(dao, id, member, 'VoteApprove', key.publicKey),
        keyFile: keyPath,
        plan: [
          'It sends one transaction: ONE approval, as one council member.',
          `  act_proposal(${id}, VoteApprove) on ${dao}, signed by ${member} with the key file ${rel(keyPath)}.`,
          `  Proposal #${id}: propose_upgrade({"code_hash":"${hash}"}) on ${m.signer}, proposed by ${p.proposer}; approved so far by ${have.join(', ') || 'nobody'}.`,
          `  This build: ${rel(record.wasm.path)}, ${bytesText(record.wasm.bytes)}, built here at ${record.commit.slice(0, 12)}: the same code hash as the proposal.`,
          passes
            ? `  With this approval it has ${have.length + 1} of ${need}: it passes, propose_upgrade runs at once, and the upgrade can be executed ${waitText(s)} later.`
            : `  With this approval it has ${have.length + 1} of ${need}: one more is needed, from a different council member (a different person).`,
        ],
      };
    });
  return confirmAndSend(st, deps, judge, async (plan) => {
    const key = loadPlanKey(plan, () => loadMemberKey(m, member, { secretsRoot: deps.secretsRoot, home: deps.home }));
    const r = await castVoteTx(m, dao, id, member, 'VoteApprove', { rpc: st.rpc, log: (l) => log(`  ${l.trim()}`), secretsRoot: deps.secretsRoot, home: deps.home }, plan, key);
    if (r.status === 'InProgress') {
      const p = await st.rpc.view<DaoProposal>(dao, 'get_proposal', { id });
      const have = approvers(p);
      const left = m.council!.members.filter((x) => !have.includes(x));
      st.outcome = { verdict: 'pass', why: `approved by ${have.join(', ')}; one more approval is needed` };
      log(`\nOK: ${member} approved #${id} (approved by ${have.join(', ')}). It needs one more approval, from a different person:`);
      log(`  ${cmd('approve', env, `--proposal ${id} --member <${left.join(' or ')}>`)}`);
      return 0;
    }
    if (r.status !== 'Approved') {
      st.outcome = { verdict: 'fail', why: `after this approval proposal #${id} is ${r.status}` };
      log(`\n!!! After this approval proposal #${id} is ${r.status}${r.status === 'Failed' ? ': the council passed it, but propose_upgrade failed on the signer (see the transaction above); nothing is pending' : ''}.`);
      return 1;
    }
    const gov = await st.rpc.view<GovernanceView>(m.signer, 'get_governance');
    const pending = gov.pending_upgrade;
    if (pending?.code_hash !== hash) {
      st.outcome = { verdict: 'fail', why: `proposal #${id} passed, but the pending upgrade is not this build` };
      log(`\n!!! Proposal #${id} passed, but get_governance shows ${pending ? `the pending upgrade ${pending.code_hash}` : 'no pending upgrade'}, not ${hash}. Find out why before going on.`);
      return 1;
    }
    st.outcome = { verdict: 'pass', why: `#${id} passed: the upgrade is pending, executable from ${iso(pending.executable_at_ms + EXECUTE_MARGIN_MS)}` };
    log(`\nOK: #${id} passed. ${m.signer} has the pending upgrade ${hash}.`);
    log(`It can be executed from ${iso(pending.executable_at_ms + EXECUTE_MARGIN_MS)} (chain time; ${iso(pending.executable_at_ms)} plus a ${EXECUTE_MARGIN_MS / 1000} s margin). At or after that time:`);
    log(`  ${cmd('execute', env)}`);
    return 0;
  });
}

// ---- contract:execute ----

export async function contractExecute(argv: readonly string[], deps: UpgradeDeps = {}): Promise<number> {
  return recorded(deps, (ev) => runContractExecute(argv, deps, ev));
}

async function runContractExecute(argv: readonly string[], deps: UpgradeDeps, ev: RunEvents): Promise<number> {
  const st = start('execute', argv, deps, [], ev);
  if (typeof st === 'number') return st;
  const { m, env, record, log } = st;
  const hash = record.wasm.codeHash;
  const relayerKey = relayerKeyPath(m, deps.home);
  const judge = () =>
    judged(st, deps, async (s) => {
      if (s.signer?.code_hash === hash) return { refusal: `${m.signer} already runs this build (${hash})`, after: nextStep(m, s, hash), plan: [] };
      const pending = s.gov!.pending_upgrade;
      if (!pending) return { refusal: 'no upgrade is pending: the council has not approved this build yet', after: nextStep(m, s, hash), plan: [] };
      if (pending.code_hash !== hash) return { refusal: `the pending upgrade is ${pending.code_hash}, not this build (${hash}): executing it is not this step's to do`, plan: [] };
      const due = pending.executable_at_ms + EXECUTE_MARGIN_MS;
      if (s.blockMs < due) {
        return {
          refusal: `not executable yet. The wait ends at ${iso(pending.executable_at_ms)} (chain time); run this again at or after ${iso(due)}, in about ${Math.ceil((due - s.blockMs) / 1000)} s by the chain's clock. Sent now, the transaction would do nothing.`,
          plan: [],
        };
      }
      const free = freeYocto(s.signer!);
      const need = upgradeNeedsYocto(record.wasm.bytes, s.codeBytes);
      if (free < need) return { refusal: `${m.signer} has ${formatNear(free < 0n ? 0n : free)} free and the new code locks about ${formatNear(need)}: send it at least ${formatNear(need - free)} first. Short, the upgrade fails and the council must propose it again`, plan: [] };
      const size = sizeProblem(record.wasm.bytes);
      if (size) return { refusal: size, plan: [] };
      if (!relayerKey.exists) return { refusal: `there is no key for ${m.relayer} at ${relayerKey.shown}`, plan: [] };
      // The public key of the file loadLegacyCredential will load (its `public_key` field: the secret key is not read here).
      const rk = legacyCredentialPublicKey(m.relayer, m.network, deps.home);
      if (!rk) return { refusal: `there is no key for ${m.relayer} at ${relayerKey.shown}`, plan: [] };
      if (!rk.publicKey) return { refusal: `the key file ${rk.file} names no public_key for ${m.relayer}: the step shows the key it signs with before it asks`, plan: [] };
      const onChain = await keyOnChainProblem(st.rpc, m.relayer, rk.publicKey, rk.file, s.relayerKeys);
      if (onChain) return { refusal: onChain, plan: [] };
      return {
        refusal: null,
        // The wasm by its code hash: the send reads the file again and sends it only if it still has this hash.
        tx: { signer: m.relayer, publicKey: rk.publicKey, receiver: m.signer, actions: [{ method: 'execute_upgrade', argsCodeHash: hash, gas: GAS_EXECUTE_UPGRADE.toString(), deposit: '0' }] },
        keyFile: rk.file,
        plan: [
          'It sends one transaction:',
          `  execute_upgrade on ${m.signer} with the wasm as its input (${rel(record.wasm.path)}, ${bytesText(record.wasm.bytes)}, code hash ${hash}), 300 Tgas,`,
          `  signed by ${m.relayer} (anyone may execute; the relayer pays the gas) with the key file ${relayerKey.shown}.`,
          `  The contract deploys it and runs its migrate in one step: if migrate fails, the old code stays and the council must propose again.`,
          `  Live now: ${s.signer!.code_hash}, layout version ${s.gov!.state_version}; after: ${hash}, layout version ${record.stateVersionAfter}.`,
          `  Due since ${iso(due)}; ${formatNear(free)} free, about ${formatNear(need)} needed.`,
        ],
      };
    });
  return confirmAndSend(st, deps, judge, async (plan) => {
    // The bytes sent are read and checked again here: the file could have been rebuilt while the question waited.
    const code = (deps.readWasm ?? readFileSync)(record.wasm.path);
    if (codeHashOf(code) !== hash) {
      st.outcome = { verdict: 'refused', why: 'the wasm changed while the question waited: nothing was sent' };
      log(`\nREFUSED: ${rel(record.wasm.path)} changed while the question waited (code hash ${codeHashOf(code)}). Nothing was sent. Run contract:prepare again.`);
      return 1;
    }
    const key = loadPlanKey(plan, () => loadLegacyCredential(m.relayer, m.network, deps.home));
    // Built from the plan before the send (PlanChanged if the bytes are not the plan's code hash): never "may have been sent".
    const actions = txActions(plan, () => code);
    let sendError: string | null = null;
    try {
      const { hash: tx } = await st.rpc.sendTx({ accountId: key.accountId, keyPair: key.keyPair }, plan.receiver, actions);
      log(`  sent: ${explorerTx(tx)}`);
    } catch (e) {
      sendError = (e as Error).message.slice(0, 500);
      log(`  the transaction reported a failure, or no answer came (it may still have been sent): ${sendError}`);
    }
    const account = await st.rpc.account(m.signer);
    const gov = await st.rpc.view<GovernanceView>(m.signer, 'get_governance');
    if (account?.code_hash !== hash) {
      st.outcome = { verdict: 'fail', why: gov.pending_upgrade === null ? 'the old code stays and the pending upgrade was used up: the council proposes again' : 'the old code stays; the upgrade is still pending' };
      log(`\n!!! ${m.signer} still runs ${account?.code_hash ?? '(unreadable)'}, not ${hash}.`);
      if (gov.pending_upgrade === null) log('The pending upgrade was used up and the old code stays: the new code\'s migrate failed, or the balance was short. Nothing else changed. Find the cause (the transaction above), then the council proposes again (contract:propose).');
      else log(`The upgrade is still pending, so far. If no answer came, the transaction may still land: check before trying again (corepack pnpm contract:prepare ${env} reads where it stands).`);
      return 1;
    }
    st.outcome = { verdict: 'pass', why: `runs the new code, layout version ${gov.state_version}${sendError ? ' (the transaction reported a failure, but the code is the new one)' : ''}` };
    log(`\nOK: ${m.signer} runs ${hash}, layout version ${gov.state_version}.${sendError ? ' (The transaction reported a failure above, but the code is the new one: read it.)' : ''}`);
    log(`Next, check it (reads only):\n  ${cmd('verify', env)}`);
    return 0;
  });
}

// ---- contract:verify ----

export async function contractVerify(argv: readonly string[], deps: UpgradeDeps = {}): Promise<number> {
  return recorded(deps, (ev) => runContractVerify(argv, deps, ev));
}

async function runContractVerify(argv: readonly string[], deps: UpgradeDeps, ev: RunEvents): Promise<number> {
  const { env } = parseStep(argv, {});
  const log = deps.log ?? ((l: string) => console.log(l));
  log(`contract:verify ${env}: reads only`);
  const refuse = (why: string): number => {
    ev.end({ verdict: 'refused', exit: 1, why });
    log(`\nREFUSED: ${why}`);
    return 1;
  };
  const mt = testnetManifest(env, (deps.readManifestText ?? defaultManifestText)(env));
  if ('why' in mt) return refuse(mt.why);
  const envWhy = envProblem(mt.m);
  if (envWhy) return refuse(envWhy);
  ev.start({ type: 'run-started', command: 'contract:verify', env, head: null, flags: [] });
  const m = mt.m;
  const file = recordFile(env, deps.secretsRoot);
  const raw = (deps.readRecord ?? readSecretJson)(file);
  const problem = recordProblem(raw, { env, now: (deps.now ?? Date.now)() });
  if (problem) return refuse(`${problem} (${rel(file)}): contract:verify compares the chain with what contract:prepare recorded`);
  const record = raw as UpgradeRecord;
  ev.emit({ type: 'upgrade', codeHash: record.wasm.codeHash, layout: record.stateVersionAfter });
  let s: ChainState;
  const reading = ev.step('chain', 'read', `reading ${env} (views only)`);
  try {
    s = await readChain(m, (deps.rpc ?? ((u) => new NearRpc(u)))(m.rpc));
  } catch (e) {
    reading('fail', (e as Error).message);
    return refuse((e as Error).message);
  }
  const problems = chainProblems(m, s, { sputnikCodeHash: deps.sputnikCodeHash ?? readPin().code_hash, sputnikPolicy: deps.sputnikPolicy ?? readPolicyTemplate() });
  reading(problems.length ? 'fail' : 'pass', problems.length ? problems.join('; ') : undefined);
  if (problems.length) return refuse(problems.join('; '));
  const hash = record.wasm.codeHash;
  const gov = s.gov!;
  const config = s.config!;
  const rows: [string, boolean, string][] = [];
  rows.push(['Code', s.signer!.code_hash === hash, `${m.signer} runs ${s.signer!.code_hash}${s.signer!.code_hash === hash ? ', the build contract:prepare made' : `, not the build contract:prepare made (${hash})`} at ${record.commit.slice(0, 12)}`]);
  rows.push(['Layout version', gov.state_version === record.stateVersionAfter, `${gov.state_version}${gov.state_version === record.stateVersionAfter ? '' : `, not this build's ${record.stateVersionAfter}`} (was ${record.before.stateVersion})`]);
  rows.push(['Pending upgrade', gov.pending_upgrade === null, gov.pending_upgrade ? `${gov.pending_upgrade.code_hash}, executable from ${iso(gov.pending_upgrade.executable_at_ms)}` : 'none']);
  const flag = typeof config.unrecorded_wallets === 'boolean' ? config.unrecorded_wallets : null;
  rows.push(['Migration flag', flag === record.before.unrecordedWallets, `unrecorded_wallets ${String(flag)}${flag === record.before.unrecordedWallets ? ', as before' : `, was ${String(record.before.unrecordedWallets)}`}${flag === true ? ' (links are refused until the council calls accept_unrecorded_wallets)' : ''}`]);
  const free = freeYocto(s.signer!);
  rows.push(['Balance', free >= 0n, `${formatNear(free < 0n ? 0n : free)} free`]);
  const { ours, others } = openUpgradeProposals(m, s, hash);
  for (const [name, ok, text] of rows) {
    const id = VERIFY_STEP_IDS[name] ?? 'check';
    ev.step(id, 'check', name)(ok ? 'pass' : 'fail', text);
  }
  const width = Math.max(...rows.map(([n]) => n.length));
  log('');
  for (const [name, ok, text] of rows) log(`  ${`${name}:`.padEnd(width + 1)} ${ok ? 'PASS' : 'FAIL'}  ${text}`);
  log(`  Paused:          ${config.paused === true ? 'yes' : 'no'}`);
  if (ours.length || others.length) log(`  Open proposals:  ${[...ours, ...others].map(proposalText).join('; ')}: reject any nobody needs (admin ${env} owner:vote <id> --member <m> --reject --yes)`);
  const rk = relayKeyLines(m, relayKeysToReplace(s.relayerKeys, m.signer));
  log(`  Relay keys:      ${rk[0]}`);
  for (const l of rk.slice(1)) log(`                   ${l}`);
  const failed = rows.filter(([, ok]) => !ok).map(([n]) => n);
  if (failed.length) {
    ev.end({ verdict: 'fail', exit: 1, failedAt: VERIFY_STEP_IDS[failed[0]!] ?? 'check', why: `failed: ${failed.join(', ')}` });
    log(`\nFAILED: ${failed.join(', ')}. Read the lines above (docs/operations.md "Upgrading the contract", "If a step stops").`);
    return 1;
  }
  log(`\nOK: ${m.signer} runs the build contract:prepare made, at layout version ${record.stateVersionAfter}, with nothing pending and the migration flag as before.`);
  // Noted for deploy:all (D1051): a deploy whose contract changed since the last tag goes ahead once this passed for
  // the same contract source.
  const source = contractSourceOf(deps.git ?? gitIn(repoRoot), record.commit);
  const vfile = verifiedFile(env, deps.secretsRoot);
  if (source) {
    (deps.writeVerified ?? writeSecretJson)(vfile, { format: VERIFIED_RECORD_FORMAT, env, commit: record.commit, source, codeHash: hash, stateVersion: record.stateVersionAfter, verifiedAt: iso((deps.now ?? Date.now)()), signer: m.signer, chainId: s.chainId });
    log(`Noted for deploy:all: ${rel(vfile)} (this pass, for the contract source at ${record.commit.slice(0, 12)}).`);
  } else log(`Not noted for deploy:all: git can't read ${CONTRACT_SOURCE} at ${record.commit.slice(0, 12)} here (deploy:all will ask for --contract-after or another contract:verify).`);
  ev.end({ verdict: 'pass', exit: 0, ...(source ? {} : { why: 'not noted for deploy:all: git could not read the contract source at the record\'s commit' }) });
  log('Still by hand: the relay keys above (if any), a demo sign-in with the same addresses as before, acknowledging the watchdog\'s governance_change alert, and the record of the upgrade in docs/operations.md "What sandbox-dev runs".');
  return 0;
}

/** contract:verify's checks as step ids in its run record (D1093). */
const VERIFY_STEP_IDS: Readonly<Record<string, string>> = { Code: 'code', 'Layout version': 'layout-version', 'Pending upgrade': 'pending-upgrade', 'Migration flag': 'migration-flag', Balance: 'balance' };

/** Runs one step with argv after the step's name. */
export async function contractUpgrade(argv: readonly string[], deps: UpgradeDeps = {}): Promise<number> {
  const [step, ...rest] = argv;
  switch (step) {
    case 'prepare':
      return contractPrepare(rest, deps);
    case 'propose':
      return contractPropose(rest, deps);
    case 'approve':
      return contractApprove(rest, deps);
    case 'execute':
      return contractExecute(rest, deps);
    case 'verify':
      return contractVerify(rest, deps);
    default:
      throw new CliError(`Name a step: ${STEPS.join(', ')}`);
  }
}

