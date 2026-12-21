// contract:prepare / propose / approve / execute / verify (D991), end to end against the simulated chain (sim-chain.ts):
// no network, no cargo, no real key. Git, the verify record, the build, the question and the terminal are stand-ins;
// the council keys and the relayer's keychain key are throwaway keys in a temp folder. What is checked: every refusal
// of every step (and that it sends nothing), each happy path, that a run casts at most one vote, as the named member,
// that execute waits for the chain's clock, that nothing prints a secret key, and the record prepare writes.
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { manifestForSharedPreflight } from './sonic-switch-manifest.ts';
import { join } from 'node:path';
import { loadEnv, type Manifest, manifestPath, repoRoot } from '@hana-id/env';
import { KeyPair } from '@near-js/crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stamp } from '../verify-stamp.mjs';
import { CliError } from '../lib/cli.ts';
import { HOME_RELAYER_METHODS, OWNER_RELAYER_METHODS, SESSION_RELAYER_METHODS } from '../lib/contract.ts';
import {
  contractApprove,
  contractExecute,
  contractPrepare,
  contractPropose,
  contractUpgrade,
  contractVerify,
  EXECUTE_MARGIN_MS,
  envProblem,
  freeYocto,
  MAX_TRANSACTION_BYTES,
  passkeyNameUses,
  recordFile,
  recordProblem,
  relayKeysToReplace,
  relayerSponsorProblem,
  sizeProblem,
  STATE_MARGIN_BYTES,
  stateVersionOf,
  type ShownTx,
  type UpgradeDeps,
  type UpgradeRecord,
  UPGRADE_RECORD_FORMAT,
  upgradeNeedsYocto,
  type VerifiedRecord,
  verifiedFile,
  verifiedProblem,
} from '../lib/contract-upgrade.ts';
import { writeCouncilKey } from '../lib/council.ts';
import { codeInQuestion } from '../lib/deploy-all.ts';
import { type GitRun, NO_DOTENV_SCAN, preflight } from '../lib/deploy-env.ts';
import { codeHashOf, NearRpc, STORAGE_YOCTO_PER_BYTE } from '../lib/near.ts';
import { councilPolicy, functionCallKind, readPin } from '../lib/sputnik.ts';
import { createRecorder, listRuns, type OnEvent, readRunEvents, type RunEvent, sanitizeEvent } from '../lib/run-record.ts';
import { canonicalTx, codeCall, jsonCall, PlanChanged, type TxPlan, txActions, txCode } from '../lib/tx-plan.ts';
import { SimChain } from './sim-chain.ts';
import { fcEntry, fullEntry, keychainKey, NEAR, NOW, secretFragments, tempRoots } from './sim-fixtures.ts';
import { testTempDir } from './temp.ts';
import { fakeSignerWasm, fakeWasm } from './wasm-fixture.ts';

const ENV = 'sandbox-dev';
// Without sandbox-dev's mainnet-demo block while its pins await the Tech Lead (sonic-switch-manifest.ts).
const MANIFEST = manifestForSharedPreflight(readFileSync(manifestPath(ENV), 'utf8'));
const m: Manifest = loadEnv(ENV);
const council = m.council!;
const [A, B, C] = council.members as [string, string, string];
const DAO = council.dao;
const PIN = readPin();
const HEAD = '6576104a9541ae2a3d5d6378f6b2f539d00ffcf3';
const TREE = '266ac008bdae0000000000000000000000000000';
const LIVE = '2Vv9ihzaKq1fWbP3isJgTtZJy8cJjUEg2PkVc7rUCKB3';
const DELAY = 60_000;
const OLD_SESSION = SESSION_RELAYER_METHODS.filter((x) => x !== 'record_wallet_fingerprints');
const mode = (p: string) => statSync(p).mode & 0o777;

interface GitState {
  head?: string;
  status?: string;
  develop?: string | null;
  /** The status after the build (a build that writes a tracked file). */
  statusAfterBuild?: string;
  /** git can't read the contract's source at the record's commit. */
  noSource?: boolean;
  /** HEAD and its tree after the build (a checkout switched while it built). */
  headAfterBuild?: string;
  treeAfterBuild?: string;
}
/** The git tree of contracts/hana-signer at HEAD (contract:verify notes it, D1051). */
const SOURCE = '9e1b2c3d4e5f60718293a4b5c6d7e8f901234567';

let gitState: GitState;
let built = false;

function fakeGit(): GitRun {
  const ok = (stdout: string) => ({ status: 0, stdout: `${stdout}\n` });
  return (args) => {
    const k = args.join(' ');
    if (k === 'rev-parse --verify HEAD') return ok(built && gitState.headAfterBuild !== undefined ? gitState.headAfterBuild : (gitState.head ?? HEAD));
    if (k === 'rev-parse --verify HEAD^{tree}') return ok(built && gitState.treeAfterBuild !== undefined ? gitState.treeAfterBuild : TREE);
    if (k.startsWith('status ')) return { status: 0, stdout: built && gitState.statusAfterBuild !== undefined ? gitState.statusAfterBuild : (gitState.status ?? '') };
    if (k === 'rev-parse --verify --quiet refs/remotes/origin/develop^{commit}') return gitState.develop === null ? { status: 1, stdout: '' } : ok(gitState.develop ?? HEAD);
    if (k.startsWith('tag --points-at')) return ok('');
    if (k.startsWith('tag --list')) return ok('sandbox-dev-2026-12-08');
    if (k.startsWith('diff ')) return ok('contracts/hana-signer/src/lib.rs');
    if (k === `rev-parse --verify ${HEAD}:contracts/hana-signer`) return gitState.noSource ? { status: 128, stdout: '' } : ok(SOURCE);
    throw new Error(`unexpected git ${k}`);
  };
}

const stamp = (): Stamp => ({ commit: HEAD, tree: TREE, finishedAt: new Date(NOW - 3_600_000).toISOString(), ms: 560_000, skipped: [], runs: 1, oldestPassAt: new Date(NOW - 3_600_000).toISOString(), flaky: [], earlierFailures: [] });

let roots: ReturnType<typeof tempRoots>;
let chain: SimChain;
let secrets: KeyPair[];
let wasmPath: string;
let wasm: Buffer;
let hash: string;

/** A fresh simulated chain, council, keys and build (each test's, and again inside a test that compares two runs). */
function setup(): void {
  gitState = {};
  built = false;
  roots = tempRoots();
  chain = new SimChain(m.signer, { now: NOW, daoCodeHash: PIN.code_hash });
  secrets = [];
  // The signer: a v4 contract owned by the council DAO, 60 s governance delay, 50 NEAR, 600,000 bytes of code.
  chain.addAccount(m.signer, [fullEntry(KeyPair.fromRandom('ed25519'))]);
  chain.initV2(
    { owner: DAO, mpc: m.mpc, ckd_domain_id: m.ckdDomainId, change_delay_ms: m.changeDelayMs, governance_delay_ms: DELAY, issuer_key_delay_ms: 120_000, unrecorded_wallets: false, paused: false, sponsors: [m.relayer] },
    { state_version: 4 },
  );
  const signer = chain.accounts.get(m.signer)!;
  signer.codeHash = LIVE;
  signer.codeBytes = 600_000;
  signer.storageUsage = 650_000;
  chain.stateVersionAfterUpgrade = 5;
  // The relayer: its keychain key, three session keys from before v5, one owner-pool and one Home-pool key.
  const relayerKey = keychainKey(roots.home, m.relayer);
  secrets.push(relayerKey);
  chain.addAccount(m.relayer, [fullEntry(relayerKey)]);
  for (let i = 0; i < 3; i++) chain.accounts.get(m.relayer)!.keys.push(fcEntry(`ed25519:${'1'.repeat(40)}${'ABC'[i]}`, m.signer, [...OLD_SESSION], (2n * NEAR).toString()));
  chain.accounts.get(m.relayer)!.keys.push(fcEntry(`ed25519:${'2'.repeat(41)}`, m.signer, [...OWNER_RELAYER_METHODS], (NEAR / 2n).toString()));
  chain.accounts.get(m.relayer)!.keys.push(fcEntry(`ed25519:${'3'.repeat(41)}`, m.signer, [...HOME_RELAYER_METHODS], (5n * NEAR).toString()));
  for (const member of council.members) {
    const k = KeyPair.fromRandom('ed25519');
    writeCouncilKey(ENV, member, k, roots.secretsRoot);
    chain.addAccount(member, [fullEntry(k)]);
    secrets.push(k);
  }
  chain.addDao(DAO, councilPolicy(council.members));
  wasm = fakeSignerWasm('v5 build');
  wasmPath = join(roots.dir, 'hana_signer.wasm');
  writeFileSync(wasmPath, wasm);
  hash = codeHashOf(wasm);
}
beforeEach(setup);

afterEach(() => {
  vi.unstubAllGlobals();
});

interface Run {
  code: number;
  out: string;
  asked: string[];
  sent: { signer: string; receiver: string; methods: string[] }[];
}

interface Opts {
  answer?: string | ((q: string) => string);
  tty?: boolean;
  manifest?: string | null;
  deps?: Partial<UpgradeDeps>;
}

function depsFor(out: string[], asked: string[], o: Opts): UpgradeDeps {
  return {
    readManifestText: () => (o.manifest === undefined ? MANIFEST : o.manifest),
    git: fakeGit(),
    readStamp: () => stamp(),
    env: {},
    log: (l) => out.push(l),
    now: () => chain.now,
    rpc: () => chain.rpc(),
    build: () => {
      built = true;
      return wasmPath;
    },
    readStateVersionSource: () => 'pub const STATE_VERSION: u32 = 5;\n',
    secretsRoot: roots.secretsRoot,
    home: roots.home,
    ask: async (q) => {
      asked.push(q);
      const a = o.answer ?? ENV;
      return typeof a === 'function' ? a(q) : a;
    },
    interactive: () => o.tty ?? true,
    sputnikCodeHash: PIN.code_hash,
    ...o.deps,
  };
}

async function step(f: (argv: string[], d: UpgradeDeps) => Promise<number>, argv: string[], o: Opts = {}): Promise<Run> {
  const out: string[] = [];
  const asked: string[] = [];
  const before = chain.sent.length;
  const code = await f(argv, depsFor(out, asked, o));
  const text = out.join('\n');
  for (const s of secretFragments(secrets)) expect(text).not.toContain(s);
  const sent = chain.sent.slice(before).map((t) => ({ signer: t.signer, receiver: t.receiver, methods: t.actions.map((a) => a.functionCall?.methodName ?? a.enum) }));
  return { code, out: text, asked, sent };
}

const prepare = (o: Opts = {}) => step(contractPrepare, [ENV], o);
const propose = (member: string = A, o: Opts = {}, extra: string[] = []) => step(contractPropose, [ENV, '--member', member, ...extra], o);
const approve = (id: number, member: string, o: Opts = {}, extra: string[] = []) => step(contractApprove, [ENV, '--proposal', String(id), '--member', member, ...extra], o);
const execute = (o: Opts = {}, extra: string[] = []) => step(contractExecute, [ENV, ...extra], o);
const verify = (o: Opts = {}) => step(contractVerify, [ENV], o);
const record = (): UpgradeRecord => JSON.parse(readFileSync(recordFile(ENV, roots.secretsRoot), 'utf8')) as UpgradeRecord;
const proposals = () => chain.daos.get(DAO)!.proposals;
const gov = () => chain.governance!;

/** prepare, propose by A, approvals by A and B: the upgrade is pending. */
async function toPending(): Promise<void> {
  expect((await prepare()).code).toBe(0);
  expect((await propose(A)).code).toBe(0);
  expect((await approve(0, A)).code).toBe(0);
  expect((await approve(0, B)).code).toBe(0);
  expect(gov().pending_upgrade?.code_hash).toBe(hash);
}

/** A proposal on the DAO as another script or person made it. */
function addProposal(o: { method?: string; args?: object; gas?: bigint; description?: string; status?: string; votes?: Record<string, string>; submitted?: number; kind?: unknown } = {}): number {
  const id = proposals().length;
  const method = o.method ?? 'propose_upgrade';
  proposals().push({
    id,
    proposer: C,
    description: o.description ?? `hana-id ${ENV}: ${method}(...) on ${m.signer}`,
    kind: o.kind ?? functionCallKind(m.signer, method, o.args ?? { code_hash: hash }, o.gas),
    status: o.status ?? 'InProgress',
    votes: o.votes ?? {},
    submission_time: String(BigInt(o.submitted ?? chain.now) * 1_000_000n),
  });
  return id;
}

/** This build's propose_upgrade proposal kind, as contract:propose makes it. */
const upgradeKind = () => functionCallKind(m.signer, 'propose_upgrade', { code_hash: hash });
/** That kind with its one action changed. */
const withAction = (f: (a: ReturnType<typeof upgradeKind>['FunctionCall']['actions'][number]) => object) => ({ FunctionCall: { ...upgradeKind().FunctionCall, actions: upgradeKind().FunctionCall.actions.map(f) } });

describe('the full path: prepare, propose, two approvals by two members, execute after the wait, verify', () => {
  it('upgrades the contract with five steps, one transaction per signing step, each by the account it names', async () => {
    const p = await prepare();
    expect(p.code).toBe(0);
    expect(p.sent).toEqual([]);
    const pr = await propose(A);
    expect(pr.code).toBe(0);
    expect(pr.sent).toEqual([{ signer: A, receiver: DAO, methods: ['add_proposal'] }]);
    expect(pr.out).toContain(`OK: proposal #0 on ${DAO} proposes ${hash}, by ${A}`);
    const a1 = await approve(0, A);
    expect(a1.sent).toEqual([{ signer: A, receiver: DAO, methods: ['act_proposal'] }]);
    expect(a1.out).toContain('It needs one more approval, from a different person');
    expect(gov().pending_upgrade).toBeNull();
    const a2 = await approve(0, B);
    expect(a2.sent).toEqual([{ signer: B, receiver: DAO, methods: ['act_proposal'] }]);
    expect(a2.out).toContain(`OK: #0 passed. ${m.signer} has the pending upgrade ${hash}`);
    expect(a2.out).toContain(`It can be executed from ${new Date(NOW + DELAY + EXECUTE_MARGIN_MS).toISOString()}`);
    chain.now += DELAY + EXECUTE_MARGIN_MS;
    const e = await execute();
    expect(e.code).toBe(0);
    expect(e.sent).toEqual([{ signer: m.relayer, receiver: m.signer, methods: ['execute_upgrade'] }]);
    expect(Buffer.from(chain.sent.at(-1)!.actions[0]!.functionCall!.args).equals(wasm)).toBe(true);
    expect(chain.sent.at(-1)!.actions[0]!.functionCall!.gas).toBe(300n * 10n ** 12n);
    expect(e.out).toContain(`OK: ${m.signer} runs ${hash}, layout version 5`);
    const v = await verify();
    expect(v.code).toBe(0);
    expect(v.out).toMatch(/Code: +PASS/u);
    expect(v.out).toMatch(/Layout version: +PASS {2}5 \(was 4\)/u);
    expect(v.out).toMatch(/Pending upgrade: +PASS {2}none/u);
    expect(v.out).toMatch(/Migration flag: +PASS {2}unrecorded_wallets false, as before/u);
    expect(v.out).toContain('3 relay keys of hana-id-relayer-dev1.testnet must be replaced after the upgrade');
    expect(v.sent).toEqual([]);
    // The pass is noted for deploy:all (D1051): this env, the build, and the contract source it was made from.
    const noted = JSON.parse(readFileSync(verifiedFile(ENV, roots.secretsRoot), 'utf8')) as VerifiedRecord;
    // It names the signer account and the network its RPC answered (PR 530's review, M1).
    expect(noted).toEqual({ format: 'hana-id/contract-verified/v2', env: ENV, commit: HEAD, source: SOURCE, codeHash: hash, stateVersion: 5, verifiedAt: new Date(chain.now).toISOString(), signer: m.signer, chainId: 'testnet' });
    expect(statSync(verifiedFile(ENV, roots.secretsRoot)).mode & 0o777).toBe(0o600);
    expect(v.out).toContain(`Noted for deploy:all: `);
    const at = { env: ENV, source: SOURCE, signer: m.signer, chainId: 'testnet' };
    expect(verifiedProblem(noted, at)).toBeNull();
    expect(verifiedProblem(noted, { ...at, source: TREE })).toMatch(/was for other contract source than this checkout's/u);
    expect(verifiedProblem(noted, { ...at, env: 'sandbox-x' })).toMatch(/is for sandbox-dev, not sandbox-x/u);
    expect(verifiedProblem(undefined, at)).toBe('no contract:verify pass is noted for this env');
    expect(verifiedProblem({ ...noted, format: 'x' }, at)).toMatch(/not one this version writes/u);
    // Another signer account or network: refused, with contract:verify to run again.
    expect(verifiedProblem(noted, { ...at, signer: 'other-signer.testnet' })).toBe(`the noted contract:verify pass read ${m.signer}, not this env's signer other-signer.testnet (envs/sandbox-dev.json): run corepack pnpm contract:verify sandbox-dev again to note it as this version does`);
    expect(verifiedProblem({ ...noted, chainId: 'mainnet' }, at)).toBe('the noted contract:verify pass read the "mainnet" network, not testnet: run corepack pnpm contract:verify sandbox-dev again to note it as this version does');
    // A pass noted before passes named them (v1, or v2 without them): refused, with contract:verify to run again.
    const { signer: _s, chainId: _c, ...old } = noted;
    expect(verifiedProblem({ ...old, format: 'hana-id/contract-verified/v1' }, at)).toBe('the noted contract:verify pass is from before passes named the signer account and the network: run corepack pnpm contract:verify sandbox-dev again to note it as this version does');
    expect(verifiedProblem(old, at)).toMatch(/^the noted contract:verify pass doesn't name the signer account and the network: run corepack pnpm contract:verify sandbox-dev again/u);
    expect(verifiedProblem({ ...noted, signer: 7 }, at)).toMatch(/doesn't name the signer account/u);
  });

  it('is reachable through contractUpgrade by step name; an unknown step is a usage error', async () => {
    const out: string[] = [];
    expect(await contractUpgrade(['verify', ENV], depsFor(out, [], {}))).toBe(1); // no record yet: a refusal, through the dispatcher
    expect(out.join('\n')).toContain('there is no record from contract:prepare');
    await expect(contractUpgrade(['deploy', ENV], {})).rejects.toThrow(CliError);
  });

  it('wires the root commands to the steps', () => {
    const root = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    for (const s of ['prepare', 'propose', 'approve', 'execute', 'verify']) expect(root.scripts[`contract:${s}`]).toBe(`pnpm --filter @hana-id/scripts run contract-upgrade ${s}`);
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'scripts', 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['contract-upgrade']).toBe('tsx contract-upgrade.ts');
  });
});

describe('contract:prepare', () => {
  it('builds, reads only, prints one summary and writes a private record with no secret in it', async () => {
    const r = await prepare();
    expect(r.code).toBe(0);
    expect(built).toBe(true);
    expect(r.sent).toEqual([]);
    expect(r.out).toContain(`New code:        ${wasmPath}, ${wasm.length} bytes, code hash ${hash}`);
    expect(r.out).toContain(`Live code:       ${m.signer} runs ${LIVE}, 600,000 bytes, layout version 4`);
    expect(r.out).toContain('After it:        layout version 5');
    expect(r.out).toContain('Waiting time:    60 s');
    expect(r.out).toContain('Pending:         no upgrade is pending');
    expect(r.out).toContain(`Council:         ${DAO}, 2 of 3`);
    expect(r.out).toContain('Balance:         ');
    expect(r.out).toMatch(/Balance: .*: enough/u);
    expect(r.out).toContain('Migration flag:  unrecorded_wallets false');
    expect(r.out).toContain('3 relay keys of hana-id-relayer-dev1.testnet must be replaced after the upgrade');
    expect(r.out).toContain('(session pool): lacks record_wallet_fingerprints');
    expect(r.out).toContain(`corepack pnpm contract:propose ${ENV} --member <your council account: ${A} or ${B} or ${C}>`);
    const file = recordFile(ENV, roots.secretsRoot);
    expect(mode(file)).toBe(0o600);
    const rec = record();
    expect(rec).toEqual({
      format: UPGRADE_RECORD_FORMAT,
      env: ENV,
      commit: HEAD,
      preparedAt: new Date(NOW).toISOString(),
      wasm: { path: wasmPath, bytes: wasm.length, codeHash: hash },
      stateVersionAfter: 5,
      before: { codeHash: LIVE, stateVersion: 4, unrecordedWallets: false },
    });
    const text = readFileSync(file, 'utf8');
    for (const s of secretFragments(secrets)) expect(text).not.toContain(s);
  });

  it.each([
    ['a mainnet manifest', { manifest: MANIFEST.replace('"network": "testnet"', '"network": "mainnet"') }, 'not testnet'],
    ['no manifest', { manifest: null }, 'does not exist'],
    ['an account-owned contract', { manifest: MANIFEST.replace('"ownerKind": "sputnik"', '"ownerKind": "account"') }, 'is not its council DAO'],
  ] as const)('refuses %s before building or reading anything', async (_n, o, why) => {
    const rpc = vi.fn(() => chain.rpc());
    const r = await prepare({ ...o, deps: { rpc } });
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED:');
    expect(r.out).toContain(why);
    expect(built).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['a dirty tree', () => { gitState.status = ' M scripts/x.ts'; }, 'uncommitted or untracked'],
    ['a commit that is neither origin/develop nor a deploy tag', () => { gitState.develop = 'f'.repeat(40); }, 'is neither origin/develop'],
  ] as const)('refuses %s (deploy:env\'s own checks)', async (_n, set, why) => {
    set();
    const r = await prepare();
    expect(r.code).toBe(1);
    expect(r.out).toContain(why);
    expect(built).toBe(false);
  });

  it('refuses without a recorded full check of this tree', async () => {
    const r = await prepare({ deps: { readStamp: () => null } });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/REFUSED: .*verify --full/u);
    expect(built).toBe(false);
  });

  it('a build that resolves later (the deploy console\'s) is awaited; one that rejects fails as a throw does', async () => {
    const later = await prepare({ deps: { build: async () => { await new Promise((r) => setTimeout(r, 5)); built = true; return wasmPath; } } });
    expect(later.code).toBe(0);
    expect(record().wasm.codeHash).toBe(hash);
    rmSync(recordFile(ENV, roots.secretsRoot));
    const rejected = await prepare({ deps: { build: () => Promise.reject(new Error('Wasm build failed (exit null)')) } });
    expect(rejected.code).toBe(1);
    expect(rejected.out).toContain('FAILED: Wasm build failed (exit null)');
    expect(rejected.out).not.toContain('the build failed: Wasm build failed');
    expect(() => readFileSync(recordFile(ENV, roots.secretsRoot))).toThrow();
  });

  it('fails without a record when the checkout moved to another commit or tree while it built (PR 568\'s review, M1)', async () => {
    gitState.headAfterBuild = 'b'.repeat(40);
    const moved = await prepare();
    expect(moved.code).toBe(1);
    expect(moved.out).toContain(`FAILED: the checkout changed while it built (HEAD was ${HEAD.slice(0, 12)} before the build, ${'b'.repeat(12)} after)`);
    expect(moved.out).toContain("Don't switch branches while it builds");
    expect(() => readFileSync(recordFile(ENV, roots.secretsRoot))).toThrow();
    gitState.headAfterBuild = undefined;
    built = false;
    gitState.treeAfterBuild = 'c'.repeat(40);
    expect((await prepare()).code).toBe(1);
    expect(() => readFileSync(recordFile(ENV, roots.secretsRoot))).toThrow();
    gitState.treeAfterBuild = undefined;
    built = false;
    expect((await prepare()).code).toBe(0);
  });

  it('fails without a record when the build fails, dirties the tree, or makes a wasm that must not go on chain', async () => {
    const failing = await prepare({ deps: { build: () => { throw new Error('cargo-near 0.21.0 is installed'); } } });
    expect(failing.code).toBe(1);
    expect(failing.out).toContain('FAILED: the build failed: cargo-near 0.21.0 is installed');
    gitState.statusAfterBuild = ' M contracts/hana-signer/Cargo.lock';
    const dirty = await prepare();
    expect(dirty.out).toContain("FAILED: the build changed files in this checkout");
    gitState.statusAfterBuild = undefined;
    writeFileSync(wasmPath, fakeWasm('plain cargo', ['env.log_utf8']));
    const plain = await prepare();
    expect(plain.code).toBe(1);
    expect(plain.out).toContain('FAILED:');
    for (const r of [failing, dirty, plain]) {
      expect(r.out).toContain('No record was written');
      expect(r.sent).toEqual([]);
    }
    expect(() => statSync(recordFile(ENV, roots.secretsRoot))).toThrow();
  });

  it('fails when STATE_VERSION cannot be read from the contract source', async () => {
    const r = await prepare({ deps: { readStateVersionSource: () => 'const X: u32 = 5;' } });
    expect(r.code).toBe(1);
    expect(r.out).toContain('no "pub const STATE_VERSION: u32 = N;"');
  });

  it.each([
    ['another network', () => {}, { rpc: () => ({ ...chain.rpc(), chainId: async () => 'mainnet' }) }, 'not testnet'],
    ['a contract owned by someone else', () => { chain.config!.owner = 'someone.testnet'; }, {}, 'not the council DAO'],
    ['a council that is not 2 of 3', () => { chain.daos.get(DAO)!.policy.default_vote_policy.threshold = [1, 3]; }, {}, 'default_vote_policy'],
    ['a council DAO with other code', () => { chain.accounts.get(DAO)!.codeHash = LIVE; }, {}, 'not the pinned Sputnik DAO'],
    ['a newer layout on chain than this build', () => { gov().state_version = 6; }, {}, 'newer than this build\'s 5'],
    ['an RPC read that fails', () => {}, { rpc: () => ({ ...chain.rpc(), blockTimeMs: async () => { throw new Error('HTTP 503'); } }) }, 'could not read the latest final block: HTTP 503'],
  ] as const)('fails on %s, with no record', async (_n, set, deps, why) => {
    set();
    const r = await prepare({ deps: deps as Partial<UpgradeDeps> });
    expect(r.code).toBe(1);
    expect(r.out).toContain(why);
    expect(r.out).toContain('No record was written');
  });

  it('warns loudly, and still records, on another pending upgrade, another open upgrade proposal and a short balance', async () => {
    gov().pending_upgrade = { code_hash: LIVE.replace('2', '3'), proposed_at_ms: NOW, executable_at_ms: NOW + DELAY };
    const other = addProposal({ args: { code_hash: LIVE } });
    chain.accounts.get(m.signer)!.amount = 650_000n * STORAGE_YOCTO_PER_BYTE + NEAR / 100n; // 0.01 NEAR free
    const r = await prepare();
    expect(r.code).toBe(0);
    expect(r.out).toContain('!!! WARNING: another upgrade is pending');
    expect(r.out).toContain(`!!! WARNING: open council proposal #${other} propose_upgrade`);
    expect(r.out).toMatch(/!!! WARNING: .* has 0\.0100 NEAR free and the upgrade needs about/u);
    expect(r.out).toContain('NOT ENOUGH');
    expect(record().wasm.codeHash).toBe(hash);
  });

  it('names the next step from where the upgrade stands', async () => {
    const id = addProposal({ votes: { [A]: 'Approve' } });
    expect((await prepare()).out).toContain(`Proposal #${id} proposes this build; approved by ${A} (2 needed)`);
    gov().pending_upgrade = { code_hash: hash, proposed_at_ms: NOW, executable_at_ms: NOW + DELAY };
    const pending = await prepare();
    expect(pending.out).toContain(`can be executed from ${new Date(NOW + DELAY + EXECUTE_MARGIN_MS).toISOString()}`);
    expect(pending.out).toContain(`corepack pnpm contract:execute ${ENV}`);
    gov().pending_upgrade = null;
    chain.accounts.get(m.signer)!.codeHash = hash;
    const live = await prepare();
    expect(live.out).toContain('already runs this build');
    expect(live.out).toContain(`corepack pnpm contract:verify ${ENV}`);
  });
});

describe('contract:prepare for code of layout v6 or later: the name passkey is free and the relayer is a sponsor', () => {
  const v7 = { readStateVersionSource: () => 'pub const STATE_VERSION: u32 = 7;\n' };
  beforeEach(() => {
    gov().state_version = 5;
  });

  it('passes and says so when both hold', async () => {
    const r = await prepare({ deps: v7 });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Passkey checks:  the name passkey is free and ${m.relayer} is a sponsor`);
    expect(record().stateVersionAfter).toBe(7);
  });

  it('does not run for code below layout v6', async () => {
    chain.config!.sponsors = [];
    const r = await prepare();
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('Passkey checks');
  });

  it.each([
    ['an issuer named passkey', () => { chain.issuersByProvider.passkey = { iss_values: ['https://x.example'], kids: [] }; }, 'get_issuer("passkey") is not null'],
    ['a shared client', () => { chain.config!.shared_clients = [['passkey', 'aud']]; }, 'get_config().shared_clients has the provider passkey'],
    ['a waiting console audience', () => { chain.config!.pending_console_audiences = [{ provider: 'passkey', aud: 'aud', effective_at_ms: NOW + 1 }]; }, 'get_config().pending_console_audiences has the provider passkey'],
    ['an exit client on a v5 state', () => { chain.config!.exit_clients = [['passkey', 'hana-home']]; }, 'get_config().exit_clients has the provider passkey'],
  ] as const)('fails, with no record, on %s', async (_n, set, why) => {
    set();
    const r = await prepare({ deps: v7 });
    expect(r.code).toBe(1);
    expect(r.out).toContain(why);
    expect(r.out).toContain('The provider name passkey is taken');
    expect(r.out).toContain('No record was written');
    expect(r.sent).toEqual([]);
    expect(() => statSync(recordFile(ENV, roots.secretsRoot))).toThrow();
  });

  it('fails, with no record, when the relayer is not a sponsor, and names the fix', async () => {
    chain.config!.sponsors = ['other.testnet'];
    const r = await prepare({ deps: v7 });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`the relayer ${m.relayer} is not one of ${m.signer}'s sponsors`);
    expect(r.out).toContain(`owner:call set_sponsors`);
    expect(r.out).toContain('No record was written');
  });

  it('reads get_self_issued("passkey") too', async () => {
    const sim = chain.rpc();
    const rpc = () => ({ ...sim, view: (async (a: string, method: string, args?: unknown) => (method === 'get_self_issued' ? { provider: 'passkey' } : sim.view(a, method, args))) as typeof sim.view });
    const r = await prepare({ deps: { ...v7, rpc } });
    expect(r.code).toBe(1);
    expect(r.out).toContain('get_self_issued("passkey") is not null');
  });

  it('as migrate does: an exit client named passkey is allowed on a v6 or later state, the other lists are not', () => {
    const exit = { exit_clients: [['passkey', 'hana-home']], pending_exit_clients: [{ provider: 'passkey', aud: 'hana-home', effective_at_ms: 1 }] };
    expect(passkeyNameUses(exit, null, null, 6)).toEqual([]);
    expect(passkeyNameUses(exit, null, null, 5)).toEqual(['get_config().exit_clients has the provider passkey', 'get_config().pending_exit_clients has the provider passkey']);
    expect(passkeyNameUses({ shared_clients: [['google', 'a']], console_audiences: [['passkey', 'c']] }, null, null, 7)).toEqual(['get_config().console_audiences has the provider passkey']);
    expect(relayerSponsorProblem(m, { sponsors: [m.relayer] })).toBeNull();
    expect(relayerSponsorProblem(m, {})).toContain('get_config().sponsors: null');
  });
});

describe('the steps that sign: refusals shared by propose, approve and execute', () => {
  const each = [
    ['propose', () => propose(A)],
    ['approve', () => approve(0, A)],
    ['execute', () => execute()],
  ] as const;

  it.each(each)('%s refuses up front without a terminal, before reading the record or the chain', async (_n, run) => {
    await prepare();
    const rpc = vi.fn(() => chain.rpc());
    const r = await (async () => {
      const out: string[] = [];
      const f = _n === 'propose' ? contractPropose : _n === 'approve' ? contractApprove : contractExecute;
      const argv = _n === 'propose' ? [ENV, '--member', A] : _n === 'approve' ? [ENV, '--proposal', '0', '--member', A] : [ENV];
      const code = await f(argv, { ...depsFor(out, [], { tty: false }), rpc, readRecord: () => { throw new Error('read'); } });
      return { code, out: out.join('\n') };
    })();
    expect(r.code).toBe(1);
    expect(r.out).toContain('there is no terminal to ask on');
    expect(rpc).not.toHaveBeenCalled();
    void run;
  });

  it.each(each)('%s refuses a mainnet manifest and an account-owned contract', async (_n, run) => {
    await prepare();
    for (const manifest of [MANIFEST.replace('"network": "testnet"', '"network": "mainnet"'), MANIFEST.replace('"ownerKind": "sputnik"', '"ownerKind": "account"')]) {
      const out: string[] = [];
      const f = _n === 'propose' ? contractPropose : _n === 'approve' ? contractApprove : contractExecute;
      const argv = _n === 'propose' ? [ENV, '--member', A] : _n === 'approve' ? [ENV, '--proposal', '0', '--member', A] : [ENV];
      expect(await f(argv, depsFor(out, [], { manifest }))).toBe(1);
      expect(out.join('\n')).toContain('REFUSED:');
    }
    void run;
    expect(chain.sent).toEqual([]);
  });

  it.each(each)('%s refuses without a record, at another commit, from a dirty tree, or when the wasm was rebuilt', async (_n, run) => {
    const none = await run();
    expect(none.out).toContain('there is no record from contract:prepare for this env');
    await prepare();
    gitState.head = 'a'.repeat(40);
    expect((await run()).out).toContain(`the record was made at commit ${HEAD.slice(0, 12)}`);
    gitState.head = undefined;
    gitState.status = '?? new.sql';
    expect((await run()).out).toContain('uncommitted or untracked changes');
    gitState.status = undefined;
    writeFileSync(wasmPath, fakeSignerWasm('another build'));
    expect((await run()).out).toContain('is not the build contract:prepare recorded');
    rmSync(wasmPath);
    const gone = await run();
    expect(gone.out).toContain('is gone');
    expect(gone.code).toBe(1);
    expect(chain.sent).toEqual([]);
  });

  it('a record written for another env, in the future, or by another version is refused', () => {
    const rec: UpgradeRecord = { format: UPGRADE_RECORD_FORMAT, env: ENV, commit: HEAD, preparedAt: new Date(NOW).toISOString(), wasm: { path: '/x.wasm', bytes: 10, codeHash: LIVE }, stateVersionAfter: 5, before: { codeHash: LIVE, stateVersion: 4, unrecordedWallets: false } };
    expect(recordProblem(rec, { env: ENV, head: HEAD, now: NOW })).toBeNull();
    expect(recordProblem(rec, { env: ENV, now: NOW })).toBeNull();
    expect(recordProblem(undefined, { env: ENV, now: NOW })).toContain('there is no record');
    expect(recordProblem({ ...rec, env: 'sandbox-x' }, { env: ENV, now: NOW })).toContain('is for sandbox-x');
    expect(recordProblem({ ...rec, preparedAt: new Date(NOW + 10 * 60_000).toISOString() }, { env: ENV, now: NOW })).toContain('in the future');
    expect(recordProblem({ ...rec, preparedAt: 'soon' }, { env: ENV, now: NOW })).toContain('no readable time');
    expect(recordProblem({ ...rec, format: 'v0' }, { env: ENV, now: NOW })).toContain('not one this version');
    expect(recordProblem({ ...rec, wasm: { ...rec.wasm, codeHash: 'not a hash!' } }, { env: ENV, now: NOW })).toContain('not one this version');
    expect(recordProblem({ ...rec, stateVersionAfter: '5' }, { env: ENV, now: NOW })).toContain('not one this version');
  });
});

describe('contract:propose', () => {
  beforeEach(async () => {
    await prepare();
  });

  it('requires --member, a council member, and has no way to approve in the same run', async () => {
    await expect(step(contractPropose, [ENV])).rejects.toThrow('--member <your council account> is required');
    await expect(propose('someone.testnet')).rejects.toThrow('is not a council member');
    await expect(propose(A, {}, ['--approve-with', B])).rejects.toThrow(CliError);
    await expect(propose(A, {}, ['--yes'])).rejects.toThrow(CliError);
    expect(chain.sent).toEqual([]);
  });

  it('shows what it sends and the key file by its path, and sends nothing on --dry-run (no question, no terminal needed)', async () => {
    const r = await propose(A, { tty: false }, ['--dry-run']);
    expect(r.code).toBe(0);
    expect(r.asked).toEqual([]);
    expect(r.sent).toEqual([]);
    expect(r.out).toContain(`add_proposal on ${DAO}: a FunctionCall proposal of propose_upgrade({"code_hash":"${hash}"}) on ${m.signer}`);
    expect(r.out).toContain(`signed by ${A} with the key file ${join(roots.secretsRoot, '.secrets', ENV, 'council', `${A}.json`)}`);
    expect(r.out).toContain('Dry run: nothing was sent.');
  });

  it.each([
    ['a wrong answer', 'sandbox-prod', 'Stopped: nothing was sent.'],
    ['no answer', '', 'No answer was read: run it in your own terminal.'],
  ])('stops on %s', async (_n, answer, text) => {
    const r = await propose(A, { answer });
    expect(r.code).toBe(1);
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]).toContain(`Type the env name (${ENV})`);
    expect(r.out).toContain(text);
    expect(r.sent).toEqual([]);
  });

  it('makes exactly the proposal contract:approve accepts, with the bond, and names the approvals next', async () => {
    const r = await propose(B);
    expect(r.code).toBe(0);
    const p = proposals()[0]!;
    expect(p.proposer).toBe(B);
    expect(p.description).toBe(`hana-id ${ENV}: propose_upgrade({"code_hash":"${hash}"}) on ${m.signer}`);
    expect(p.kind).toEqual(functionCallKind(m.signer, 'propose_upgrade', { code_hash: hash }));
    expect(chain.sent[0]!.actions[0]!.functionCall!.deposit).toBe(BigInt(councilPolicy(council.members).proposal_bond));
    expect(p.votes).toEqual({});
    expect(r.out).toContain(`corepack pnpm contract:approve ${ENV} --proposal 0 --member <their council account>`);
  });

  it.each([
    ['this build already proposed', () => addProposal(), 'this build is already proposed: #0'],
    ['an open proposal for another upgrade', () => addProposal({ args: { code_hash: LIVE } }), 'open proposal for another upgrade'],
    ['another upgrade pending', () => { gov().pending_upgrade = { code_hash: LIVE, proposed_at_ms: NOW, executable_at_ms: NOW + DELAY }; }, 'another upgrade is pending'],
    ['this build already approved', () => { gov().pending_upgrade = { code_hash: hash, proposed_at_ms: NOW, executable_at_ms: NOW + DELAY }; }, 'the council already approved this build'],
    ['this build already live', () => { chain.accounts.get(m.signer)!.codeHash = hash; }, 'already runs this build'],
    ['the member\'s key file missing', () => rmSync(join(roots.secretsRoot, '.secrets', ENV, 'council', `${A}.json`)), 'there is no key file for'],
    ['a council changed to 1 of 3', () => { chain.daos.get(DAO)!.policy.default_vote_policy.threshold = [1, 3]; }, 'default_vote_policy'],
  ] as const)('refuses with %s', async (_n, set, why) => {
    set();
    const r = await propose(A);
    expect(r.code).toBe(1);
    expect(r.out).toContain(why);
    expect(r.asked).toEqual([]);
    expect(r.sent).toEqual([]);
  });

  it('says a transaction may have been sent when sending fails after the answer', async () => {
    const out: string[] = [];
    const deps = depsFor(out, [], {});
    const sim = chain.rpc();
    deps.rpc = () => ({ ...sim, sendTx: async () => { throw new Error('Transaction 9xTx failed: ERR_MIN_BOND'); } });
    expect(await contractPropose([ENV, '--member', A], deps)).toBe(1);
    const text = out.join('\n');
    expect(text).toContain('!!! The step stopped after your answer: Transaction 9xTx failed: ERR_MIN_BOND');
    expect(text).toContain('A transaction may have been sent');
    expect(text).not.toContain('Nothing was sent');
  });

  it('expired or closed proposals for this build do not block a new one', async () => {
    addProposal({ status: 'Rejected' });
    addProposal({ submitted: NOW - 8 * 24 * 3_600_000 });
    const r = await propose(A);
    expect(r.code).toBe(0);
    expect(r.out).toContain('OK: proposal #2');
  });

  it('checks the chain again after the question: a proposal made meanwhile stops it', async () => {
    const r = await propose(A, {
      answer: () => {
        addProposal();
        return ENV;
      },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED after the question: this build is already proposed');
    expect(r.sent).toEqual([]);
  });
});

describe('contract:approve', () => {
  beforeEach(async () => {
    await prepare();
    await propose(A);
  });

  it('casts exactly one vote per run, as the named member; the same member twice is refused', async () => {
    const first = await approve(0, A);
    expect(first.code).toBe(0);
    expect(first.sent).toHaveLength(1);
    expect(proposals()[0]!.votes).toEqual({ [A]: 'Approve' });
    expect(first.out).toContain('With this approval it has 1 of 2: one more is needed, from a different council member (a different person)');
    const again = await approve(0, A);
    expect(again.code).toBe(1);
    expect(again.out).toContain(`${A} already voted on #0 (Approve): each member votes once, and the next approval must come from a different person`);
    expect(again.sent).toEqual([]);
    const second = await approve(0, C);
    expect(second.out).toContain('With this approval it has 2 of 2: it passes');
    expect(second.sent).toEqual([{ signer: C, receiver: DAO, methods: ['act_proposal'] }]);
    expect(proposals()[0]!.status).toBe('Approved');
  });

  it('requires --proposal as a number and --member; has no flag to approve as a second member', async () => {
    await expect(step(contractApprove, [ENV, '--member', A])).rejects.toThrow('--proposal <id> is required');
    await expect(step(contractApprove, [ENV, '--member', A, '--proposal', 'latest'])).rejects.toThrow('--proposal <id> is required');
    await expect(step(contractApprove, [ENV, '--proposal', '0'])).rejects.toThrow('--member <your council account> is required');
    await expect(approve(0, A, {}, ['--approve-with', B])).rejects.toThrow(CliError);
    await expect(approve(0, A, {}, ['--member', B])).rejects.toThrow('--member is given more than once');
    await expect(approve(0, A, {}, ['--proposal=0'])).rejects.toThrow('--proposal is given more than once');
    expect(chain.sent).toHaveLength(1); // the proposal only
  });

  it('shows the proposal, the build and the key file on --dry-run and sends nothing', async () => {
    const r = await approve(0, B, { tty: false }, ['--dry-run']);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`act_proposal(0, VoteApprove) on ${DAO}, signed by ${B} with the key file`);
    expect(r.out).toContain('the same code hash as the proposal');
    expect(r.sent).toEqual([]);
    expect(r.asked).toEqual([]);
  });

  it.each([
    ['a proposal that does not exist', 7, () => {}, 'has no proposal #7'],
    ['a proposal of another build', -1, () => addProposal({ args: { code_hash: LIVE } }), 'proposes another build than the one contract:prepare built here'],
    ['a proposal with other gas', -1, () => addProposal({ gas: 200n * 10n ** 12n }), 'differs from what contract:propose makes (its gas)'],
    ['a proposal with another description', -1, () => addProposal({ description: 'please approve' }), 'differs from what contract:propose makes (its description)'],
    ['a proposal of another method', -1, () => addProposal({ method: 'unpause', args: {} }), 'is not a propose_upgrade'],
    ['a proposal with a deposit', -1, () => addProposal({ kind: withAction((a) => ({ ...a, deposit: '1' })) }), 'differs from what contract:propose makes (its deposit)'],
    ['a proposal to another receiver', -1, () => addProposal({ kind: { FunctionCall: { ...upgradeKind().FunctionCall, receiver_id: 'someone-else.testnet' } } }), 'is not a propose_upgrade on'],
    ['a proposal of two calls (propose_upgrade, then another)', -1, () => addProposal({ kind: { FunctionCall: { ...upgradeKind().FunctionCall, actions: [...upgradeKind().FunctionCall.actions, ...functionCallKind(m.signer, 'unpause', {}).FunctionCall.actions] } } }), 'is not a propose_upgrade on'],
    ['a rejected proposal', -1, () => addProposal({ status: 'Rejected' }), 'is Rejected, not open for approval'],
    ['an expired proposal', -1, () => addProposal({ submitted: NOW - 8 * 24 * 3_600_000 }), 'has expired'],
    ['another upgrade pending', 0, () => { gov().pending_upgrade = { code_hash: LIVE, proposed_at_ms: NOW, executable_at_ms: NOW + DELAY }; }, 'another upgrade is pending'],
  ] as const)('refuses %s', async (_n, id, set, why) => {
    const made = set();
    const r = await approve(id === -1 ? (made as number) : id, B);
    expect(r.code).toBe(1);
    expect(r.out).toContain(why);
    expect(r.sent).toEqual([]);
  });

  it('refuses while another upgrade proposal is open, naming it; once that one is rejected, it goes through', async () => {
    const other = addProposal({ args: { code_hash: LIVE } });
    const r = await approve(0, B);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`REFUSED: the council has an open proposal for another upgrade: #${other} propose_upgrade`);
    expect(r.out).not.toContain('#0 propose_upgrade');
    expect(r.out).toContain('Reject it first');
    expect(r.sent).toEqual([]);
    // Once it is rejected (or expires), the approval goes through.
    proposals()[other]!.status = 'Rejected';
    expect((await approve(0, B)).code).toBe(0);
  });

  it('checks for another upgrade proposal again after the question', async () => {
    const r = await approve(0, B, { answer: () => { addProposal({ args: { code_hash: LIVE } }); return ENV; } });
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED after the question: the council has an open proposal for another upgrade');
    expect(r.sent).toEqual([]);
  });

  it('says a transaction may have been sent when sending fails after the answer, never "nothing was sent"', async () => {
    const out: string[] = [];
    const deps = depsFor(out, [], {});
    const sim = chain.rpc();
    deps.rpc = () => ({ ...sim, sendTx: async () => { throw new Error('Timed out waiting for transaction 9xTx'); } });
    expect(await contractApprove([ENV, '--proposal', '0', '--member', B], deps)).toBe(1);
    const text = out.join('\n');
    expect(text).toContain('!!! The step stopped after your answer: Timed out waiting for transaction 9xTx');
    expect(text).toContain(`A transaction may have been sent: when it got that far, its hash is in the line above. Before running any step again, see where things stand (reads only): corepack pnpm contract:prepare ${ENV}`);
    expect(text).not.toContain('Nothing was sent');
  });

  it('refuses when the member\'s key file is missing', async () => {
    rmSync(join(roots.secretsRoot, '.secrets', ENV, 'council', `${B}.json`));
    const r = await approve(0, B);
    expect(r.out).toContain(`there is no key file for ${B}`);
    expect(r.sent).toEqual([]);
  });

  it('checks the proposal again after the question: a vote cast meanwhile by the same member stops it', async () => {
    const r = await approve(0, B, {
      answer: () => {
        proposals()[0]!.votes[B] = 'Approve';
        return ENV;
      },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`REFUSED after the question: ${B} already voted on #0`);
    expect(r.sent).toEqual([]);
  });

  it('says so loudly when the passing vote leaves the proposal Failed', async () => {
    await approve(0, A);
    chain.config!.owner = 'moved.testnet'; // propose_upgrade then panics: Only the owner
    const r = await (async () => {
      const out: string[] = [];
      const deps = depsFor(out, [], {});
      // The owner check in chainProblems would refuse first; skip it to reach the vote (a contract that changes owner in between).
      let calls = 0;
      const sim = chain.rpc();
      deps.rpc = () => ({
        ...sim,
        view: (async (account: string, method: string, args?: unknown) => {
          const v = await sim.view<Record<string, unknown>>(account, method, args);
          if (method === 'get_config' && calls++ < 2) return { ...v, owner: DAO };
          return v;
        }) as typeof sim.view,
      });
      const code = await contractApprove([ENV, '--proposal', '0', '--member', B], deps);
      return { code, out: out.join('\n') };
    })();
    expect(r.code).toBe(1);
    expect(r.out).toContain('is Failed: the council passed it, but propose_upgrade failed on the signer');
  });
});

describe('contract:execute', () => {
  beforeEach(async () => {
    await toPending();
  });

  it('refuses before the wait is over, by the chain\'s clock, and prints when to run it', async () => {
    const early = await execute();
    expect(early.code).toBe(1);
    expect(early.out).toContain(`not executable yet. The wait ends at ${new Date(NOW + DELAY).toISOString()} (chain time); run this again at or after ${new Date(NOW + DELAY + EXECUTE_MARGIN_MS).toISOString()}, in about ${(DELAY + EXECUTE_MARGIN_MS) / 1000} s`);
    expect(early.sent).toEqual([]);
    expect(early.asked).toEqual([]);
    // The local clock past it, the chain's not: still refused.
    chain.now += DELAY + EXECUTE_MARGIN_MS + 60_000;
    chain.blockTime = NOW + DELAY + EXECUTE_MARGIN_MS - 1;
    const lagging = await execute();
    expect(lagging.out).toContain('not executable yet');
    expect(lagging.sent).toEqual([]);
    chain.blockTime = null;
    expect((await execute()).code).toBe(0);
  });

  it('shows the plan with the relayer\'s key file by its path on --dry-run, and sends nothing', async () => {
    chain.now += DELAY + EXECUTE_MARGIN_MS;
    const r = await execute({ tty: false }, ['--dry-run']);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`signed by ${m.relayer} (anyone may execute; the relayer pays the gas) with the key file ${join(roots.home, '.near-credentials', 'testnet', `${m.relayer}.json`)}`);
    expect(r.out).toContain('Live now: ');
    expect(r.sent).toEqual([]);
  });

  it.each([
    ['nothing pending', () => { gov().pending_upgrade = null; }, 'no upgrade is pending'],
    ['another build pending', () => { gov().pending_upgrade = { code_hash: LIVE, proposed_at_ms: NOW, executable_at_ms: NOW }; }, `the pending upgrade is ${LIVE}, not this build`],
    ['this build live already', () => { chain.accounts.get(m.signer)!.codeHash = hash; }, 'already runs this build'],
    ['a short balance', () => { chain.accounts.get(m.signer)!.amount = 650_000n * STORAGE_YOCTO_PER_BYTE; }, 'send it at least'],
    ['no relayer key', () => rmSync(join(roots.home, '.near-credentials', 'testnet', `${m.relayer}.json`)), `there is no key for ${m.relayer}`],
  ] as const)('refuses with %s', async (_n, set, why) => {
    chain.now += DELAY + EXECUTE_MARGIN_MS;
    set();
    const r = await execute();
    expect(r.code).toBe(1);
    expect(r.out).toContain(why);
    expect(r.sent).toEqual([]);
  });

  it('stops before sending when the wasm changed while the question waited', async () => {
    chain.now += DELAY + EXECUTE_MARGIN_MS;
    const r = await execute({
      answer: () => {
        writeFileSync(wasmPath, fakeSignerWasm('rebuilt meanwhile'));
        return ENV;
      },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain('changed while the question waited');
    expect(r.sent).toEqual([]);
  });

  it('says the upgrade was used up and must be proposed again when migrate fails', async () => {
    chain.now += DELAY + EXECUTE_MARGIN_MS;
    chain.failMigrate = true;
    const r = await execute();
    expect(r.code).toBe(1);
    expect(r.sent).toHaveLength(1);
    expect(r.out).toContain(`still runs ${LIVE}`);
    expect(r.out).toContain('The pending upgrade was used up and the old code stays');
  });

  it('reads the chain after a transaction that reports a failure, and says whether anything changed', async () => {
    chain.now += DELAY + EXECUTE_MARGIN_MS;
    const out: string[] = [];
    const deps = depsFor(out, [], {});
    const sim = chain.rpc();
    deps.rpc = () => ({ ...sim, sendTx: async () => { throw new Error('Transaction x failed: Exceeded the prepaid gas'); } });
    expect(await contractExecute([ENV], deps)).toBe(1);
    expect(out.join('\n')).toContain('the transaction reported a failure, or no answer came (it may still have been sent): Transaction x failed: Exceeded the prepaid gas');
    expect(out.join('\n')).toContain(`The upgrade is still pending, so far. If no answer came, the transaction may still land: check before trying again (corepack pnpm contract:prepare ${ENV} reads where it stands).`);
    expect(out.join('\n')).not.toContain('nothing changed');
  });
});

describe('contract:verify', () => {
  it('fails each check that does not hold, before execute (and notes no pass)', async () => {
    await toPending();
    const r = await verify();
    expect(() => statSync(verifiedFile(ENV, roots.secretsRoot))).toThrow();
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Code: +FAIL/u);
    expect(r.out).toMatch(/Layout version: +FAIL {2}4, not this build's 5/u);
    expect(r.out).toMatch(/Pending upgrade: +FAIL/u);
    expect(r.out).toContain('FAILED: Code, Layout version, Pending upgrade');
  });

  it('fails when the migration flag changed', async () => {
    await toPending();
    chain.now += DELAY + EXECUTE_MARGIN_MS;
    await execute();
    chain.config!.unrecorded_wallets = true;
    const r = await verify();
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Migration flag: +FAIL {2}unrecorded_wallets true, was false \(links are refused/u);
  });

  it('a pass git can\'t tie to the contract source is not noted, and says so', async () => {
    await toPending();
    chain.now += DELAY + EXECUTE_MARGIN_MS;
    await execute();
    gitState.noSource = true;
    const r = await verify();
    expect(r.code).toBe(0);
    expect(r.out).toContain('Not noted for deploy:all');
    expect(() => statSync(verifiedFile(ENV, roots.secretsRoot))).toThrow();
  });

  it('needs no terminal and no clean tree, and refuses without a record or on a mainnet manifest', async () => {
    expect((await verify({ tty: false })).out).toContain('there is no record from contract:prepare');
    await prepare();
    gitState.status = ' M x';
    expect((await verify({ tty: false })).out).toMatch(/Code: +FAIL/u);
    const r = await verify({ manifest: MANIFEST.replace('"network": "testnet"', '"network": "mainnet"') });
    expect(r.code).toBe(1);
    expect(r.out).toContain('not testnet');
  });
});

describe('the pieces', () => {
  it('reads STATE_VERSION from the contract source, as it is written there', () => {
    expect(stateVersionOf(readFileSync(join(repoRoot, 'contracts', 'hana-signer', 'src', 'governance.rs'), 'utf8'))).toBeGreaterThanOrEqual(5);
    expect(stateVersionOf('// pub const STATE_VERSION: u32 = 9;')).toBeNull();
  });

  it('lists relay keys whose methods match no pool of this build, from the chain alone', () => {
    const keys = [
      fullEntry('ed25519:full'),
      fcEntry('ed25519:s1', m.signer, [...SESSION_RELAYER_METHODS]),
      fcEntry('ed25519:s2', m.signer, [...OLD_SESSION]),
      fcEntry('ed25519:o1', m.signer, [...OWNER_RELAYER_METHODS]),
      fcEntry('ed25519:h1', m.signer, [...HOME_RELAYER_METHODS]),
      fcEntry('ed25519:x1', m.signer, ['propose_change', 'cancel_change', 'derive_key']),
      fcEntry('ed25519:other', 'other.testnet', ['anything']),
    ];
    const r = relayKeysToReplace(keys, m.signer);
    expect(r.ok).toBe(3);
    expect(r.replace).toEqual([
      { publicKey: 'ed25519:s2', pool: 'session', missing: ['record_wallet_fingerprints'], extra: [] },
      { publicKey: 'ed25519:x1', pool: 'owner', missing: ['remove_client', 'disable_shared_login', 'execute_change'], extra: ['derive_key'] },
    ]);
  });

  it('counts the balance the new code needs beyond the live code, and the whole code when its size is unknown', () => {
    expect(freeYocto({ amount: (10n * NEAR).toString(), storage_usage: 100_000 })).toBe(10n * NEAR - 100_000n * STORAGE_YOCTO_PER_BYTE);
    expect(upgradeNeedsYocto(626_599, 588_600)).toBe(BigInt(626_599 - 588_600 + STATE_MARGIN_BYTES) * STORAGE_YOCTO_PER_BYTE);
    expect(upgradeNeedsYocto(500_000, 600_000)).toBe(BigInt(STATE_MARGIN_BYTES) * STORAGE_YOCTO_PER_BYTE);
    expect(upgradeNeedsYocto(1000, null)).toBe(BigInt(1000 + STATE_MARGIN_BYTES) * STORAGE_YOCTO_PER_BYTE);
  });

  it('refuses a wasm too big for one transaction', () => {
    expect(sizeProblem(626_599)).toBeNull();
    expect(sizeProblem(MAX_TRANSACTION_BYTES)).toContain('more than NEAR\'s');
  });

  it('takes sandbox envs owned by their council only', () => {
    expect(envProblem(m)).toBeNull();
    expect(envProblem({ ...m, name: 'staging' })).toContain('published reproducible build');
    expect(envProblem({ ...m, name: 'local-dev' })).toContain('not a sandbox env');
    expect(envProblem({ ...m, ownerKind: 'account', owner: 'owner.testnet' })).toContain('not its council DAO');
    expect(envProblem({ ...m, network: 'mainnet' as 'testnet' })).toContain('never mainnet');
  });

  it('deploy:env and deploy:prepare name contract:prepare when the contract changed since the last deploy tag', () => {
    const pre = preflight({ env: ENV, manifestText: MANIFEST, processEnv: {}, git: fakeGit(), readStamp: () => stamp(), now: NOW, skipVerifyReason: undefined, stampsSelected: false, dotEnv: NO_DOTENV_SCAN });
    expect(pre.warnings.join('\n')).toContain(`a contract upgrade is manual: the council's steps, from corepack pnpm contract:prepare ${ENV} (docs/operations.md "Upgrading the contract")`);
    expect(pre.warnings.join('\n')).toContain("unless the release's own section in docs/operations.md puts the contract after this deploy");
  });

  it('refuses a local env by name', async () => {
    await expect(step(contractPrepare, ['local-dev'])).rejects.toThrow('local* envs');
    await expect(step(contractPrepare, [])).rejects.toThrow('Name one env');
  });

  it('NearRpc names the transaction hash when the RPC fails while it waits for the outcome (the transaction may land)', async () => {
    const kp = KeyPair.fromRandom('ed25519');
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { method: string };
      if (body.method === 'query') return new Response(JSON.stringify({ result: { nonce: 1, block_hash: '11111111111111111111111111111111', permission: 'FullAccess' } }));
      if (body.method === 'send_tx') return new Response(JSON.stringify({ error: { cause: { name: 'TIMEOUT_ERROR' }, data: 'timeout' } }));
      return new Response(JSON.stringify({ error: { cause: { name: 'INTERNAL_ERROR' }, data: 'node restarting' } }));
    });
    const err = await new NearRpc('https://rpc.invalid').sendTx({ accountId: 'a.testnet', keyPair: kp }, 'b.testnet', []).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/^While waiting for transaction [1-9A-HJ-NP-Za-km-z]{43,44}: INTERNAL_ERROR: node restarting$/u);
  });

  it('NearRpc reads the code size (view_code) and the final block time', async () => {
    const calls: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { method: string; params: { request_type?: string } };
      calls.push(body.params);
      if (body.method === 'block') return new Response(JSON.stringify({ result: { header: { timestamp: 1, timestamp_nanosec: '1800000000123456789' } } }));
      if (body.params.request_type === 'view_code') return new Response(JSON.stringify({ result: { code_base64: Buffer.from('abcdef').toString('base64') } }));
      return new Response(JSON.stringify({ error: { cause: { name: 'NO_CONTRACT_CODE' }, data: 'no code' } }));
    });
    const rpc = new NearRpc('https://rpc.invalid');
    expect(await rpc.codeSize('a.testnet')).toBe(6);
    expect(await rpc.blockTimeMs()).toBe(1_800_000_000_123);
    expect(calls[0]).toEqual({ request_type: 'view_code', finality: 'final', account_id: 'a.testnet' });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { cause: { name: 'NO_CONTRACT_CODE' }, data: 'no code' } })));
    expect(await rpc.codeSize('b.testnet')).toBeNull();
  });
});

// ---- the run record (D1093): the steps only observed ----

/** A hook that keeps each event as the recorder would (sanitized), and checks none is refused or changed. */
function hook(): { onEvent: OnEvent; events: RunEvent[]; changed: { given: RunEvent; kept: RunEvent | null }[]; steps: () => string[]; end: () => Extract<RunEvent, { type: 'run-ended' }> | undefined; upgrade: () => object } {
  const events: RunEvent[] = [];
  const changed: { given: RunEvent; kept: RunEvent | null }[] = [];
  return {
    onEvent: (e) => {
      // As the recorder keeps it (an expect here would be swallowed: the hook can't fail the step).
      const kept = sanitizeEvent(e);
      if (JSON.stringify(kept) !== JSON.stringify(e)) changed.push({ given: e, kept });
      if (kept) events.push(kept);
    },
    events,
    changed,
    steps: () => events.flatMap((e) => (e.type === 'step-ended' ? [`${e.step}:${e.verdict}`] : [])),
    end: () => events.find((e): e is Extract<RunEvent, { type: 'run-ended' }> => e.type === 'run-ended'),
    upgrade: () => Object.assign({}, ...events.filter((e) => e.type === 'upgrade').map(({ type: _t, ...rest }) => rest)),
  };
}
const withHook = (h: { onEvent: OnEvent }, o: Opts = {}): Opts => ({ ...o, deps: { ...o.deps, onEvent: h.onEvent } });

/** Every transaction the chain received, in full: signer, receiver, each action's method, args, gas and deposit. */
const sentInFull = () => JSON.stringify(chain.sent.map((t) => ({ signer: t.signer, receiver: t.receiver, actions: t.actions })), (_k, v) => (typeof v === 'bigint' ? `${v}n` : v instanceof Uint8Array ? Buffer.from(v).toString('base64') : v));

/** The five steps from a fresh start, with the hooks given (or none); the output with the temp folders named alike. */
async function fullPath(hooks: Record<'prepare' | 'propose' | 'approve1' | 'approve2' | 'execute' | 'verify', { onEvent: OnEvent } | null>) {
  setup();
  const o = (k: keyof typeof hooks): Opts => (hooks[k] ? withHook(hooks[k]!) : {});
  const runs = [await prepare(o('prepare')), await propose(A, o('propose')), await approve(0, A, o('approve1')), await approve(0, B, o('approve2'))];
  chain.now += DELAY + EXECUTE_MARGIN_MS;
  runs.push(await execute(o('execute')), await verify(o('verify')));
  const plain = (t: string) => t.split(roots.dir).join('<tmp>');
  return { codes: runs.map((r) => r.code), outs: runs.map((r) => plain(r.out)), asked: runs.map((r) => r.asked), sent: plain(sentInFull()), secrets: secretFragments(secrets) };
}

describe('the run record of each step (D1093): it only observes', () => {
  it('the whole upgrade with hooks: the same output, questions and transactions, byte for byte, as without', async () => {
    const hs = { prepare: hook(), propose: hook(), approve1: hook(), approve2: hook(), execute: hook(), verify: hook() };
    const recorded = await fullPath(hs);
    const all = JSON.stringify(Object.values(hs).map((h) => h.events));
    // No key, key file contents or transaction bytes in any event.
    for (const x of recorded.secrets) expect(all).not.toContain(x);
    expect(all).not.toContain(Buffer.from(wasm).toString('base64').slice(0, 40));
    expect(all).not.toContain('private_key');
    const plain = await fullPath({ prepare: null, propose: null, approve1: null, approve2: null, execute: null, verify: null });
    expect(recorded.codes).toEqual([0, 0, 0, 0, 0, 0]);
    expect({ ...recorded, secrets: [] }).toEqual({ ...plain, secrets: [] });
  });

  it('each step says what it did: its checks, the question, the send, the build and proposal it worked on', async () => {
    const hs = { prepare: hook(), propose: hook(), approve1: hook(), approve2: hook(), execute: hook(), verify: hook() };
    await fullPath(hs);
    // What the steps emit already fits the record: the sanitizer had nothing to cut or drop.
    for (const h of Object.values(hs)) expect(h.changed).toEqual([]);
    expect(hs.prepare.events[0]).toEqual({ type: 'run-started', command: 'contract:prepare', env: ENV, head: HEAD, flags: [] });
    expect(hs.prepare.steps()).toEqual(['build:pass', 'chain:pass']);
    expect(hs.prepare.upgrade()).toEqual({ codeHash: hash, layout: 5 });
    expect(hs.prepare.end()).toMatchObject({ verdict: 'pass', exit: 0 });
    for (const [k, cmd] of [['propose', 'contract:propose'], ['approve1', 'contract:approve'], ['approve2', 'contract:approve'], ['execute', 'contract:execute']] as const) {
      const h = hs[k];
      expect(h.events[0]).toEqual({ type: 'run-started', command: cmd, env: ENV, head: null, flags: [] });
      expect(h.steps()).toEqual(['check:pass', 'check-again:pass', 'send:pass']);
      expect(h.events.some((e) => e.type === 'waiting' && e.for === 'env-name')).toBe(true);
      expect(h.end()).toMatchObject({ verdict: 'pass', exit: 0 });
    }
    // The proposal links the steps: propose learns it from the chain, approve from --proposal.
    expect(hs.propose.upgrade()).toEqual({ codeHash: hash, layout: 5, proposal: 0, member: A });
    expect(hs.approve1.upgrade()).toEqual({ codeHash: hash, layout: 5, proposal: 0, member: A });
    expect(hs.approve2.upgrade()).toEqual({ codeHash: hash, layout: 5, proposal: 0, member: B });
    expect(hs.approve1.end()!.why).toMatch(/one more approval is needed/u);
    expect(hs.approve2.end()!.why).toMatch(/passed: the upgrade is pending/u);
    expect(hs.execute.upgrade()).toEqual({ codeHash: hash, layout: 5 });
    expect(hs.verify.steps()).toEqual(['chain:pass', 'code:pass', 'layout-version:pass', 'pending-upgrade:pass', 'migration-flag:pass', 'balance:pass']);
    expect(hs.verify.end()).toEqual({ type: 'run-ended', verdict: 'pass', exit: 0 });
  });

  it('with the CLIs\' recorder: one private events-only record per step under .secrets/<env>/runs, no key in any', async () => {
    let t = Date.UTC(2026, 11, 16, 9);
    // A folder of its own (fullPath sets the chain and its temp folders up afresh).
    const root = testTempDir('hana-runs-');
    const rec = (c: 'prepare' | 'propose' | 'approve' | 'execute' | 'verify') => createRecorder(`contract:${c}`, { root, folder: false, now: () => (t += 1000), warn: (l) => { throw new Error(l); } });
    const r = { prepare: rec('prepare'), propose: rec('propose'), approve1: rec('approve'), approve2: rec('approve'), execute: rec('execute'), verify: rec('verify') };
    await fullPath(r);
    const runs = listRuns(ENV, { root });
    expect(runs.map((x) => x.id.slice(17, -7))).toEqual(['contract-verify', 'contract-execute', 'contract-approve', 'contract-approve', 'contract-propose', 'contract-prepare']);
    const dir = join(root, '.secrets', ENV, 'runs');
    expect(readdirSync(dir).every((f) => f.endsWith('.jsonl'))).toBe(true);
    for (const x of runs) {
      expect(mode(x.file)).toBe(0o600);
      const text = readFileSync(x.file, 'utf8');
      for (const f of secretFragments(secrets)) expect(text).not.toContain(f);
      const { events, bad } = readRunEvents(x.file);
      expect(bad).toBe(0);
      expect(events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'pass' });
    }
    expect(mode(dir)).toBe(0o700);
  });

  it('a dry run writes no record; a manifest these steps refuse (mainnet, not council-owned) writes none either', async () => {
    await prepare();
    const h = hook();
    expect((await propose(A, withHook(h), ['--dry-run'])).code).toBe(0);
    expect((await approve(0, A, withHook(h), ['--dry-run'])).code).toBe(1);
    expect((await execute(withHook(h), ['--dry-run'])).code).toBe(1);
    for (const manifest of [MANIFEST.replace('"network": "testnet"', '"network": "mainnet"'), MANIFEST.replace('"ownerKind": "sputnik"', '"ownerKind": "account"')]) {
      await prepare(withHook(h, { manifest }));
      await propose(A, withHook(h, { manifest }));
      await verify(withHook(h, { manifest }));
    }
    expect(h.events).toEqual([]);
  });

  it('refused (no terminal; no record from prepare; before the wait) and stopped (the answer) say why, and send nothing', async () => {
    const noTty = hook();
    await propose(A, withHook(noTty, { tty: false }));
    expect(noTty.events.map((e) => e.type)).toEqual(['run-started', 'run-ended']);
    expect(noTty.end()).toMatchObject({ verdict: 'refused', exit: 1, why: expect.stringContaining('no terminal to ask on') });
    const noRecord = hook();
    await execute(withHook(noRecord));
    expect(noRecord.end()).toMatchObject({ verdict: 'refused', why: expect.stringContaining('no record from contract:prepare') });
    expect(noRecord.upgrade()).toEqual({});
    await toPending();
    const early = hook();
    const e = await execute(withHook(early));
    expect(e.sent).toEqual([]);
    expect(early.steps()).toEqual(['check:fail']);
    expect(early.end()).toMatchObject({ verdict: 'refused', why: expect.stringContaining('not executable yet') });
    chain.now += DELAY + EXECUTE_MARGIN_MS;
    const no = hook();
    const n = await execute(withHook(no, { answer: 'nope' }));
    expect(n.sent).toEqual([]);
    expect(no.end()).toMatchObject({ verdict: 'stopped', why: 'the answer was not the env name' });
  });

  it('a send that fails after the answer: the send step fails, the end says a transaction may have been sent, and no tx hash is kept', async () => {
    await prepare();
    // As NearRpc.sendTx words its errors: they name the transaction's hash (base58 of 32 bytes, as a code hash).
    const txHash = '7Bq3uFcaX2Gk9mWJpNTrVYdLhE4sZc8oQe1RnKyPtDiA';
    expect(txHash).toMatch(/^[1-9A-HJ-NP-Za-km-z]{44}$/u);
    const root = testTempDir('hana-runs-');
    for (const message of [`Transaction ${txHash} failed: ERR_MIN_BOND`, `NEAR rejected transaction ${txHash}: InvalidNonce`, `Timed out waiting for transaction ${txHash}: it may or may not have landed: read the chain before sending again`, `While waiting for transaction ${txHash}: 502`]) {
      const h = hook();
      // And the CLI's own recorder, writing the record file as contract:propose does.
      const rec = createRecorder('contract:propose', { root, folder: false, warn: (l) => { throw new Error(l); } });
      const out: string[] = [];
      const deps = depsFor(out, [], withHook({ onEvent: (e) => (h.onEvent(e), rec.onEvent(e)) }));
      const sim = chain.rpc();
      deps.rpc = () => ({ ...sim, sendTx: async () => { throw new Error(message); } });
      expect(await contractPropose([ENV, '--member', A], deps)).toBe(1);
      expect(h.steps()).toEqual(['check:pass', 'check-again:pass', 'send:fail']);
      expect(h.end()).toMatchObject({ verdict: 'fail', exit: 1, why: 'stopped after the answer; a transaction may have been sent: see the terminal' });
      expect(JSON.stringify(h.events)).not.toContain(txHash);
      const file = listRuns(ENV, { root }).find((r) => r.id === rec.id())!.file;
      expect(readRunEvents(file).events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'fail' });
      expect(readFileSync(file, 'utf8')).not.toContain(txHash);
      // The terminal still shows it, as before.
      expect(out.join('\n')).toContain(txHash);
    }
  });

  it('a mistyped --proposal never links the step to another upgrade: only a proposal the chain shows is this build\'s', async () => {
    // The review's case: prepare, propose #0, approve #0, then a typo.
    await prepare();
    expect((await propose(A)).code).toBe(0);
    expect((await approve(0, A)).code).toBe(0);
    // #5 does not exist; #1 is another build's (someone else's proposal): both refused, neither linked.
    addProposal({ args: { code_hash: 'GKYvBnM2wJ4v8p6RkzTqXo1fH3sLcD9yNmPaEuVtWr5' } });
    for (const id of [5, 1]) {
      const h = hook();
      expect((await approve(id, C, withHook(h))).code).toBe(1);
      expect(h.end()).toMatchObject({ verdict: 'refused' });
      expect(h.upgrade()).toEqual({ codeHash: hash, layout: 5, member: C });
    }
  });

  it('propose links its proposal only once the chain reads it back as this build\'s call', async () => {
    await prepare();
    const h = hook();
    const deps = depsFor([], [], withHook(h));
    const sim = chain.rpc();
    // The chain returns another call under the new id (a DAO that is not what it seems).
    deps.rpc = () => ({ ...sim, view: (async (c: string, method: string, args?: unknown) => (method === 'get_proposal' ? { ...(await sim.view<object>(c, method, args)), kind: { Transfer: {} } } : sim.view(c, method, args))) as typeof sim.view });
    expect(await contractPropose([ENV, '--member', A], deps)).toBe(1);
    expect(h.end()).toMatchObject({ verdict: 'fail', why: expect.stringContaining('is not the call this step made') });
    expect(h.upgrade()).toEqual({ codeHash: hash, layout: 5, member: A });
  });

  it('contract:verify before execute: each failing check, and the end names the first', async () => {
    await toPending();
    const h = hook();
    expect((await verify(withHook(h))).code).toBe(1);
    expect(h.steps()).toEqual(['chain:pass', 'code:fail', 'layout-version:fail', 'pending-upgrade:fail', 'migration-flag:pass', 'balance:pass']);
    expect(h.end()).toMatchObject({ verdict: 'fail', failedAt: 'code', why: 'failed: Code, Layout version, Pending upgrade' });
  });

  it('contract:prepare: a failed build ends fail at the build step; a refusal (no full check) is refused', async () => {
    const h = hook();
    expect((await prepare(withHook(h, { deps: { build: () => { throw new Error('cargo exited 101'); } } }))).code).toBe(1);
    expect(h.steps()).toEqual(['build:fail']);
    expect(h.end()).toMatchObject({ verdict: 'fail', why: expect.stringContaining('the build failed: cargo exited 101') });
    const r = hook();
    await prepare(withHook(r, { deps: { readStamp: () => null } }));
    expect(r.end()).toMatchObject({ verdict: 'refused' });
  });

  it('a hook that throws: every step sends, prints and exits as without it; said once per step on stderr', async () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const broken = { onEvent: () => { throw new Error('hook broke'); } };
      const a = await fullPath({ prepare: broken, propose: broken, approve1: broken, approve2: broken, execute: broken, verify: broken });
      expect(write).toHaveBeenCalledTimes(6);
      const b = await fullPath({ prepare: null, propose: null, approve1: null, approve2: null, execute: null, verify: null });
      expect({ ...a, secrets: [] }).toEqual({ ...b, secrets: [] });
    } finally {
      write.mockRestore();
    }
  });

  it('an error thrown by a step (a usage error after the record opened) ends the record as an error', async () => {
    await prepare();
    const h = hook();
    await expect(contractApprove([ENV, '--member', A], depsFor([], [], withHook(h)))).rejects.toThrow(CliError);
    expect(h.end()).toMatchObject({ verdict: 'error', exit: 1, why: expect.stringContaining('--proposal <id> is required') });
  });
});


describe('the transaction plan and its code (deploy console phase 3, P2)', () => {
  /** onPlan's plans, by step, in the order given. */
  const planHook = () => {
    const shown: ShownTx[] = [];
    return { shown, deps: { onPlan: (p: ShownTx) => shown.push(structuredClone(p)) } satisfies Partial<UpgradeDeps> };
  };
  /** Answers each question with the code in it (the console's way, confirmWith 'code'). */
  const byCode = (extra: Partial<UpgradeDeps> = {}): Opts => ({ answer: (q) => codeInQuestion(q) ?? 'no code in the question', deps: { confirmWith: 'code', ...extra } });
  const councilFile = (member: string) => join(roots.secretsRoot, '.secrets', ENV, 'council', `${member}.json`);
  const relayerFile = () => join(roots.home, '.near-credentials', 'testnet', `${m.relayer}.json`);
  /** The key file keeps its public_key and account, and its secret key no longer parses: loading it would throw. */
  const spoilSecret = (file: string) => {
    const j = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
    writeFileSync(file, JSON.stringify({ ...j, private_key: 'not a key' }), { mode: 0o600 });
  };
  /** A new key for `member` on disk and on chain (as if the key file were replaced). */
  const newMemberKey = (member: string): KeyPair => {
    const k = KeyPair.fromRandom('ed25519');
    writeCouncilKey(ENV, member, k, roots.secretsRoot);
    chain.accounts.get(member)!.keys.push(fullEntry(k));
    secrets.push(k);
    return k;
  };

  /** The sent transaction, as fields comparable with a plan: what the chain received. */
  const sentAsPlan = (i: number) => {
    const t = chain.sent[i]!;
    return {
      signer: t.signer,
      publicKey: t.publicKey,
      receiver: t.receiver,
      actions: t.actions.map((a) => {
        const f = a.functionCall!;
        const bytes = Buffer.from(f.args);
        return f.methodName === 'execute_upgrade'
          ? { method: f.methodName, argsCodeHash: codeHashOf(bytes), gas: f.gas.toString(), deposit: f.deposit.toString() }
          : { method: f.methodName, args: bytes.toString('utf8'), gas: f.gas.toString(), deposit: f.deposit.toString() };
      }),
    };
  };

  it('the CLI is unchanged: output, questions and transactions of propose, two approvals and execute, byte for byte as before the plan', async () => {
    const want = JSON.parse(readFileSync(join(repoRoot, 'scripts', 'test', 'fixtures', 'contract-upgrade-cli.json'), 'utf8')) as Record<string, unknown>;
    const plain = await fullPath({ prepare: null, propose: null, approve1: null, approve2: null, execute: null, verify: null });
    setup();
    const dry = [await prepare(), await propose(A, { tty: false }, ['--dry-run'])];
    expect((await propose(A)).code).toBe(0);
    dry.push(await approve(0, B, { tty: false }, ['--dry-run']));
    const wrong = await approve(0, B, { answer: 'nope' });
    const p = (t: string) => t.split(roots.dir).join('<tmp>');
    expect({ outs: plain.outs.slice(1, 5), asked: plain.asked.slice(1, 5), sent: plain.sent, dry: dry.slice(1).map((r) => p(r.out)), wrong: p(wrong.out), wrongAsked: wrong.asked }).toEqual(want);
    // The CLI asks for the env name, never a code.
    for (const q of plain.asked.flat()) expect(codeInQuestion(q)).toBeNull();
  });

  it('the CLI’s refusals are unchanged too: an already proposed build, another build’s proposal, an execute with nothing pending', async () => {
    const want = JSON.parse(readFileSync(join(repoRoot, 'scripts', 'test', 'fixtures', 'contract-upgrade-cli-refusals.json'), 'utf8')) as Record<string, unknown>;
    const p = (t: string) => t.split(roots.dir).join('<tmp>');
    await prepare();
    await propose(A);
    const again = await propose(B);
    addProposal({ args: { code_hash: LIVE } });
    const other = await approve(1, B);
    await approve(0, A);
    await approve(0, B);
    const early = await execute();
    expect({ outs: [p(again.out), p(other.out), p(early.out)], codes: [again.code, other.code, early.code], asked: [again.asked, other.asked, early.asked] }).toEqual(want);
  });

  it('each step’s plan names the signer, the key file’s public key, the receiver and each action; the wasm by its code hash', async () => {
    const h = planHook();
    const o: Opts = { deps: h.deps };
    await prepare();
    expect((await propose(A, o)).code).toBe(0);
    expect((await approve(0, A, o)).code).toBe(0);
    expect((await approve(0, B, o)).code).toBe(0);
    chain.now += DELAY + EXECUTE_MARGIN_MS;
    expect((await execute(o)).code).toBe(0);
    const pk = (i: number) => secrets[i]!.getPublicKey().toString();
    const bond = councilPolicy(council.members).proposal_bond;
    const proposal = { description: `hana-id ${ENV}: propose_upgrade({"code_hash":"${hash}"}) on ${m.signer}`, kind: upgradeKind() };
    expect(h.shown.map((x) => x.step)).toEqual(['propose', 'approve', 'approve', 'execute']);
    expect(h.shown[0]!.tx).toEqual({ signer: A, publicKey: pk(1), receiver: DAO, actions: [{ method: 'add_proposal', args: JSON.stringify({ proposal }), gas: '100000000000000', deposit: bond }] });
    expect(h.shown[1]!.tx).toEqual({ signer: A, publicKey: pk(1), receiver: DAO, actions: [{ method: 'act_proposal', args: '{"id":0,"action":"VoteApprove","memo":null}', gas: '300000000000000', deposit: '0' }] });
    expect(h.shown[2]!.tx).toEqual({ signer: B, publicKey: pk(2), receiver: DAO, actions: [{ method: 'act_proposal', args: '{"id":0,"action":"VoteApprove","memo":null}', gas: '300000000000000', deposit: '0' }] });
    expect(h.shown[3]!.tx).toEqual({ signer: m.relayer, publicKey: pk(0), receiver: m.signer, actions: [{ method: 'execute_upgrade', argsCodeHash: hash, gas: '300000000000000', deposit: '0' }] });
    expect(h.shown.map((x) => x.keyFile)).toEqual([councilFile(A), councilFile(A), councilFile(B), relayerFile()]);
    for (const x of h.shown) expect(x.code).toMatch(/^sandbox-dev-[0-9a-f]{6}$/u);
    // No secret key, and not the wasm's bytes, in anything shown.
    const all = JSON.stringify(h.shown);
    for (const x of secretFragments(secrets)) expect(all).not.toContain(x);
    expect(all).not.toContain('private_key');
    expect(all).not.toContain(wasm.toString('base64').slice(0, 40));
  });

  it('each send equals its plan: signer, public key, receiver, method, args, gas and deposit (and the wasm hashes to the plan’s)', async () => {
    const h = planHook();
    await prepare();
    await propose(A, { deps: h.deps });
    await approve(0, A, { deps: h.deps });
    await approve(0, B, { deps: h.deps });
    chain.now += DELAY + EXECUTE_MARGIN_MS;
    await execute({ deps: h.deps });
    expect(chain.sent).toHaveLength(4);
    for (let i = 0; i < 4; i++) expect(sentAsPlan(i)).toEqual(h.shown[i]!.tx);
    expect(Buffer.from(chain.sent[3]!.actions[0]!.functionCall!.args).equals(wasm)).toBe(true);
    // txActions builds exactly those actions from the plan.
    const built = txActions(h.shown[0]!.tx)[0]!.functionCall!;
    const sent = chain.sent[0]!.actions[0]!.functionCall!;
    expect([built.methodName, Buffer.from(built.args).toString(), built.gas, built.deposit]).toEqual([sent.methodName, Buffer.from(sent.args).toString(), sent.gas, sent.deposit]);
  });

  it('txCode: <env>-<6 hex>, read by codeInQuestion; the same plan gives the same code', () => {
    const plan: TxPlan = { signer: A, publicKey: secrets[1]!.getPublicKey().toString(), receiver: DAO, actions: [jsonCall('act_proposal', { id: 0, action: 'VoteApprove', memo: null }, 300n * 10n ** 12n, 0n)] };
    const code = txCode(ENV, 'testnet', plan);
    expect(code).toMatch(/^sandbox-dev-[0-9a-f]{6}$/u);
    expect(codeInQuestion(`Type the code (${code}) to send it: `)).toBe(code);
    expect(txCode(ENV, 'testnet', structuredClone(plan))).toBe(code);
    // Only the transaction's fields: the canonical text is exactly them.
    expect(JSON.parse(canonicalTx(ENV, 'testnet', plan))).toEqual(['hana-id/tx-plan/v1', ENV, 'testnet', A, plan.publicKey, DAO, [['json', 'act_proposal', '{"id":0,"action":"VoteApprove","memo":null}', '300000000000000', '0']]]);
  });

  it('txCode: every field changes the code', () => {
    const base: TxPlan = { signer: A, publicKey: secrets[1]!.getPublicKey().toString(), receiver: DAO, actions: [jsonCall('add_proposal', { proposal: 1 }, 100n, 5n)] };
    const wasmPlan: TxPlan = { signer: m.relayer, publicKey: secrets[0]!.getPublicKey().toString(), receiver: m.signer, actions: [codeCall('execute_upgrade', wasm, 300n, 0n)] };
    const variants: [string, string, string, TxPlan][] = [
      ['env', 'sandbox-other', 'testnet', base],
      ['network', ENV, 'mainnet', base],
      ['signer', ENV, 'testnet', { ...base, signer: B }],
      ['public key', ENV, 'testnet', { ...base, publicKey: secrets[2]!.getPublicKey().toString() }],
      ['receiver', ENV, 'testnet', { ...base, receiver: m.signer }],
      ['method', ENV, 'testnet', { ...base, actions: [{ ...base.actions[0]!, method: 'act_proposal' }] }],
      ['args', ENV, 'testnet', { ...base, actions: [jsonCall('add_proposal', { proposal: 2 }, 100n, 5n)] }],
      ['gas', ENV, 'testnet', { ...base, actions: [jsonCall('add_proposal', { proposal: 1 }, 101n, 5n)] }],
      ['deposit', ENV, 'testnet', { ...base, actions: [jsonCall('add_proposal', { proposal: 1 }, 100n, 6n)] }],
      ['one more action', ENV, 'testnet', { ...base, actions: [...base.actions, ...base.actions] }],
      ['no action', ENV, 'testnet', { ...base, actions: [] }],
    ];
    const code = txCode(ENV, 'testnet', base);
    for (const [what, env, network, plan] of variants) expect(txCode(env, network, plan), what).not.toBe(code);
    // The wasm by its code hash: other code, another code; the same hash as JSON args is not the same action.
    const wcode = txCode(ENV, 'testnet', wasmPlan);
    expect(txCode(ENV, 'testnet', { ...wasmPlan, actions: [codeCall('execute_upgrade', fakeSignerWasm('another build'), 300n, 0n)] })).not.toBe(wcode);
    const asJson = { method: 'execute_upgrade', args: (wasmPlan.actions[0] as { argsCodeHash: string }).argsCodeHash, gas: '300', deposit: '0' };
    expect(txCode(ENV, 'testnet', { ...wasmPlan, actions: [asJson] })).not.toBe(wcode);
    // Every code differs from every other here.
    expect(new Set(variants.map(([, e, n, p]) => txCode(e, n, p))).size).toBe(variants.length);
  });

  it('txActions refuses code that is not the plan’s (PlanChanged), and a code call with no code', () => {
    const plan: TxPlan = { signer: m.relayer, publicKey: secrets[0]!.getPublicKey().toString(), receiver: m.signer, actions: [codeCall('execute_upgrade', wasm, 300n, 0n)] };
    expect(() => txActions(plan, () => fakeSignerWasm('rebuilt'))).toThrow(PlanChanged);
    expect(() => txActions(plan)).toThrow('none was given');
    expect(Buffer.from(txActions(plan, () => wasm)[0]!.functionCall!.args).equals(wasm)).toBe(true);
  });

  it('confirmWith code: the question asks for the code; the right code sends one transaction per answer, through the whole upgrade', async () => {
    const h = planHook();
    await prepare();
    const runs = [await propose(A, byCode(h.deps)), await approve(0, A, byCode(h.deps)), await approve(0, B, byCode(h.deps))];
    chain.now += DELAY + EXECUTE_MARGIN_MS;
    runs.push(await execute(byCode(h.deps)));
    expect(runs.map((r) => r.code)).toEqual([0, 0, 0, 0]);
    expect(runs.map((r) => r.sent.length)).toEqual([1, 1, 1, 1]);
    expect(runs.map((r) => r.asked.length)).toEqual([1, 1, 1, 1]);
    runs.forEach((r, i) => {
      expect(r.asked[0]).toBe(`\nThis sends one transaction on ${ENV}. Type the code (${h.shown[i]!.code}) to send it: `);
      expect(r.out).not.toContain(h.shown[i]!.code); // shown in the question only
    });
    expect(chain.accounts.get(m.signer)!.codeHash).toBe(hash);
  });

  it.each([
    ['the env name', ENV],
    ['another code', 'sandbox-dev-000000'],
    ['nothing', ''],
  ])('confirmWith code: answering %s stops with nothing sent', async (_n, answer) => {
    await prepare();
    const r = await propose(A, { answer, deps: { confirmWith: 'code' } });
    expect(r.code).toBe(1);
    expect(r.asked).toHaveLength(1);
    expect(r.out).toContain('Stopped: nothing was sent.');
    expect(r.sent).toEqual([]);
  });

  it('confirmWith code: a plan that changed after the question (the key file) is refused, "The plan changed. Read it again.", before any key is loaded', async () => {
    await prepare();
    const r = await propose(A, {
      answer: (q) => {
        newMemberKey(A);
        // Loading the key now would throw: the refusal must come first.
        spoilSecret(councilFile(A));
        return codeInQuestion(q)!;
      },
      deps: { confirmWith: 'code' },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED after the question: The plan changed. Read it again.');
    expect(r.out).toContain('Nothing was sent.');
    expect(r.out).not.toContain('does not hold a NEAR secret key');
    expect(r.sent).toEqual([]);
    expect(proposals()).toEqual([]);
  });

  it('confirmWith code: a council bond other than contracts/sputnik/policy.json says is refused before the question; the CLI shows it and goes on', async () => {
    await prepare();
    chain.daos.get(DAO)!.policy.proposal_bond = '7';
    const r = await propose(A, byCode());
    expect(r.code).toBe(1);
    expect(r.out).toContain(`the council's proposal bond is 7 yocto, not ${councilPolicy(council.members).proposal_bond} as contracts/sputnik/policy.json says`);
    expect(r.asked).toEqual([]);
    expect(r.sent).toEqual([]);
    const cli = await propose(A);
    expect(cli.code).toBe(0);
    expect(chain.sent[0]!.actions[0]!.functionCall!.deposit).toBe(7n);
  });

  it('confirmWith code: a key file replaced while the question waited changes the code, and is refused before the key is loaded', async () => {
    await prepare();
    await propose(A);
    const r = await approve(0, B, {
      answer: (q) => {
        newMemberKey(B);
        spoilSecret(councilFile(B));
        return codeInQuestion(q)!;
      },
      deps: { confirmWith: 'code' },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED after the question: The plan changed. Read it again.');
    expect(r.sent).toEqual([]);
    expect(proposals()[0]!.votes).toEqual({});
  });

  it('a stale answer from an earlier run is refused: the same plan in two runs gives two codes, and the first run’s code stops the second', async () => {
    await prepare();
    const h = planHook();
    let first = '';
    const r1 = await propose(A, { answer: (q) => ((first = codeInQuestion(q)!), 'no'), deps: { confirmWith: 'code', ...h.deps } });
    expect(r1.code).toBe(1);
    let second = '';
    const r2 = await propose(A, { answer: (q) => ((second = codeInQuestion(q)!), first), deps: { confirmWith: 'code', ...h.deps } });
    expect(h.shown[0]!.tx).toEqual(h.shown[1]!.tx); // the same transaction
    expect(second).not.toBe(first);
    expect(r2.code).toBe(1);
    expect(r2.out).toContain('Stopped: nothing was sent.');
    expect(r2.sent).toEqual([]);
    // The run nonce goes into the code only: with the same nonce, the same plan gives the same code.
    expect(txCode(ENV, 'testnet', h.shown[0]!.tx, 'n')).toBe(txCode(ENV, 'testnet', h.shown[1]!.tx, 'n'));
    expect(txCode(ENV, 'testnet', h.shown[0]!.tx, 'n')).not.toBe(txCode(ENV, 'testnet', h.shown[0]!.tx, 'm'));
  });

  it('confirmWith code: without a terminal it refuses, naming the code, not the env name', async () => {
    await prepare();
    const r = await propose(A, { tty: false, deps: { confirmWith: 'code' } });
    expect(r.code).toBe(1);
    expect(r.out).toContain('this step asks you to type the code it shows before it sends anything');
    expect(r.out).not.toContain(`asks you to type ${ENV}`);
    expect(r.sent).toEqual([]);
  });

  it.each([['propose'], ['approve'], ['execute']] as const)('%s: a key file gone between the second reading and the send says "Nothing was sent", never "may have been sent"', async (which) => {
    await prepare();
    if (which === 'approve') await propose(A);
    if (which === 'execute') {
      await propose(A);
      await approve(0, A);
      await approve(0, B);
      chain.now += DELAY + EXECUTE_MARGIN_MS;
    }
    const before = chain.sent.length;
    const onEvent: OnEvent = (e) => {
      if (e.type === 'step-ended' && e.step === 'check-again') rmSync(which === 'propose' ? councilFile(A) : which === 'approve' ? councilFile(B) : relayerFile());
    };
    const r =
      which === 'propose'
        ? await propose(A, { deps: { onEvent } })
        : which === 'approve'
          ? await approve(0, B, { deps: { onEvent } })
          : await execute({ deps: { onEvent } });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/REFUSED: could not load the key for [a-z0-9.-]+: No /u);
    expect(r.out).toContain('Nothing was sent.');
    expect(r.out).not.toContain('may have been sent');
    expect(chain.sent.length).toBe(before);
  });

  it('the CLI (env name) refuses a plan that changed after the question as well, and sends nothing', async () => {
    await prepare();
    const r = await propose(A, {
      answer: () => {
        chain.daos.get(DAO)!.policy.proposal_bond = '7';
        return ENV;
      },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED after the question: The plan changed. Read it again.');
    expect(r.sent).toEqual([]);
  });

  it('another approval landing during the question is caught by the judge (already passed), not by the code', async () => {
    await prepare();
    await propose(A);
    await approve(0, A);
    const r = await approve(0, B, {
      answer: (q) => {
        proposals()[0]!.votes[C] = 'Approve';
        proposals()[0]!.status = 'Approved';
        return codeInQuestion(q)!;
      },
      deps: { confirmWith: 'code' },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED after the question: proposal #0 is Approved, not open for approval');
    expect(r.sent).toEqual([]);
  });

  it('a key file whose key is not the plan’s at the send: refused (PlanChanged), nothing sent, never "may have been sent"', async () => {
    await prepare();
    // The key file is replaced after the second reading and before the send loads it (the record's hook runs between).
    const onEvent: OnEvent = (e) => {
      if (e.type === 'step-ended' && e.step === 'check-again') newMemberKey(A);
    };
    const r = await propose(A, { deps: { onEvent } });
    expect(r.code).toBe(1);
    expect(r.out).toContain('REFUSED: The plan changed. Read it again. (the key loaded for');
    expect(r.out).toContain('Nothing was sent.');
    expect(r.out).not.toContain('may have been sent');
    expect(r.sent).toEqual([]);
    expect(proposals()).toEqual([]);
  });

  it.each([['propose'], ['approve'], ['execute']] as const)('%s: onPlan cannot change what is signed: a hook that mutates its argument stops the step, and nothing is sent', async (which) => {
    await prepare();
    if (which !== 'propose') await propose(A);
    if (which === 'execute') {
      await approve(0, A);
      await approve(0, B);
      chain.now += DELAY + EXECUTE_MARGIN_MS;
    }
    const before = chain.sent.length;
    const onPlan = (p: ShownTx) => {
      const a = p.tx.actions[0] as { args?: string; gas: string; deposit: string };
      a.gas = '1';
      a.deposit = '999';
      if (a.args !== undefined) a.args = '{}';
      (p.tx as { receiver: string }).receiver = 'attacker.testnet';
    };
    const run = which === 'propose' ? propose(A, byCode({ onPlan })) : which === 'approve' ? approve(0, B, byCode({ onPlan })) : execute(byCode({ onPlan }));
    await expect(run).rejects.toThrow(TypeError);
    expect(chain.sent.length).toBe(before);
  });

  it.each([['propose'], ['approve'], ['execute']] as const)('%s: a hook whose mutation is swallowed changes nothing: the send is the plan shown', async (which) => {
    await prepare();
    if (which !== 'propose') await propose(A);
    if (which === 'execute') {
      await approve(0, A);
      await approve(0, B);
      chain.now += DELAY + EXECUTE_MARGIN_MS;
    }
    const before = chain.sent.length;
    let shown: TxPlan | null = null;
    const onPlan = (p: ShownTx) => {
      shown = structuredClone(p.tx);
      try {
        (p.tx.actions[0] as { gas: string }).gas = '1';
      } catch {
        // frozen
      }
      try {
        p.tx.actions.push(p.tx.actions[0]!);
      } catch {
        // frozen
      }
    };
    const r = which === 'propose' ? await propose(A, byCode({ onPlan })) : which === 'approve' ? await approve(0, B, byCode({ onPlan })) : await execute(byCode({ onPlan }));
    expect(r.code).toBe(0);
    expect(chain.sent.length).toBe(before + 1);
    expect(sentAsPlan(before)).toEqual(shown);
    expect(shown!.actions).toHaveLength(1);
    expect(shown!.actions[0]!.gas).not.toBe('1');
  });

  it('refuses, before the question, a key file whose public key is not a full-access key of the signer on chain', async () => {
    await prepare();
    // A council key file replaced with a key the account doesn't have.
    writeCouncilKey(ENV, A, KeyPair.fromRandom('ed25519'), roots.secretsRoot);
    const r = await propose(A);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`which is not a full-access key of ${A} on chain`);
    expect(r.asked).toEqual([]);
    expect(r.sent).toEqual([]);
    // A function-call key of the account is not enough.
    const fc = KeyPair.fromRandom('ed25519');
    writeCouncilKey(ENV, B, fc, roots.secretsRoot);
    chain.accounts.get(B)!.keys = [fcEntry(fc.getPublicKey().toString(), DAO, ['act_proposal'], '1')];
    await propose(C);
    const a = await approve(0, B);
    expect(a.code).toBe(1);
    expect(a.out).toContain(`which is not a full-access key of ${B} on chain`);
    expect(a.sent).toEqual([]);
  });

  it.each([['propose'], ['approve']] as const)('%s refuses, before the question, when the signer’s access keys cannot be read', async (which) => {
    await prepare();
    if (which === 'approve') await propose(A);
    const member = which === 'propose' ? A : B;
    const sim = chain.rpc();
    const rpc = () => ({ ...sim, accessKeys: async (id: string) => (id === member ? Promise.reject(new Error('HTTP 503')) : sim.accessKeys(id)) });
    const r = which === 'propose' ? await propose(member, { deps: { rpc } }) : await approve(0, member, { deps: { rpc } });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`could not read ${member}'s access keys: HTTP 503`);
    expect(r.asked).toEqual([]);
    expect(r.sent).toEqual([]);
  });

  it('refuses execute when the relayer’s keychain key is not a full-access key of the relayer on chain', async () => {
    await toPending();
    chain.now += DELAY + EXECUTE_MARGIN_MS;
    keychainKey(roots.home, m.relayer);
    const r = await execute();
    expect(r.code).toBe(1);
    expect(r.out).toContain(`which is not a full-access key of ${m.relayer} on chain`);
    expect(r.asked).toEqual([]);
    expect(r.sent).toEqual([]);
  });

  it('a council key file’s account_id is echoed only when it is a NEAR account name', async () => {
    await prepare();
    const j = JSON.parse(readFileSync(councilFile(A), 'utf8')) as Record<string, string>;
    writeFileSync(councilFile(A), JSON.stringify({ ...j, account_id: 'Evil\u001b[2J name with spaces' }), { mode: 0o600 });
    const r = await propose(A);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`is for another account (its account_id), not ${A}`);
    expect(r.out).not.toContain('Evil');
    expect(r.sent).toEqual([]);
  });

  it('refuses a council key file whose account_id names another account, saying so', async () => {
    await prepare();
    const j = JSON.parse(readFileSync(councilFile(A), 'utf8')) as Record<string, string>;
    writeFileSync(councilFile(A), JSON.stringify({ ...j, account_id: B }), { mode: 0o600 });
    const r = await propose(A);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`is for ${B} (its account_id), not ${A}`);
    expect(r.sent).toEqual([]);
  });

  it('refuses a key file that names no public_key, before the question', async () => {
    await prepare();
    const j = JSON.parse(readFileSync(councilFile(A), 'utf8')) as Record<string, string>;
    delete j.public_key;
    writeFileSync(councilFile(A), JSON.stringify(j), { mode: 0o600 });
    const r = await propose(A);
    expect(r.code).toBe(1);
    expect(r.out).toContain('names no public_key');
    expect(r.asked).toEqual([]);
    expect(r.sent).toEqual([]);
  });
});

describe('contract:approve reads the proposal on two providers (the pinned Sputnik’s act_proposal takes no proposal kind)', () => {
  /** rpc for the manifest's rpc, and `second` for its rpcFallback. */
  const twoProviders = (second: (sim: ReturnType<SimChain['rpc']>) => ReturnType<SimChain['rpc']>): Partial<UpgradeDeps> => ({
    rpc: (url) => (url === m.rpcFallback ? second(chain.rpc()) : chain.rpc()),
  });
  const withProposal = (f: (p: Record<string, unknown>) => unknown) => (sim: ReturnType<SimChain['rpc']>) => ({
    ...sim,
    view: (async (account: string, method: string, args?: unknown) => {
      const v = await sim.view(account, method, args as Record<string, unknown>);
      return method === 'get_proposal' ? f(v as Record<string, unknown>) : v;
    }) as typeof sim.view,
  });

  beforeEach(async () => {
    await prepare();
    await propose(A);
  });

  it('reads both: they agree, it approves', async () => {
    const urls: string[] = [];
    const r = await approve(0, B, { deps: { rpc: (u) => (urls.push(u), chain.rpc()) } });
    expect(r.code).toBe(0);
    expect(urls).toEqual([m.rpc, m.rpcFallback]);
    expect(m.rpcFallback).not.toBe(m.rpc);
  });

  it.each([
    ['another build', (p: Record<string, unknown>) => ({ ...p, kind: functionCallKind(m.signer, 'propose_upgrade', { code_hash: LIVE }) }), 'the two NEAR providers disagree about proposal #0'],
    ['another description', (p: Record<string, unknown>) => ({ ...p, description: 'x' }), 'the two NEAR providers disagree about proposal #0'],
    ['another proposer', (p: Record<string, unknown>) => ({ ...p, proposer: C }), 'the two NEAR providers disagree'],
    ['another time', (p: Record<string, unknown>) => ({ ...p, submission_time: '1' }), 'the two NEAR providers disagree'],
    ['nothing', () => null, 'the two NEAR providers disagree'],
  ])('refuses when the second provider shows %s', async (_n, f, why) => {
    const r = await approve(0, B, { deps: twoProviders(withProposal(f)) });
    expect(r.code).toBe(1);
    expect(r.out).toContain(why);
    expect(r.sent).toEqual([]);
    expect(r.asked).toEqual([]);
  });

  it('refuses when the first provider lies (shows this build for a proposal that is not), as the second tells the truth', async () => {
    // The chain's proposal #1 is another call; the env's rpc says it is this build's.
    addProposal({ method: 'unpause', args: {} });
    const lie = withProposal((p) => ({ ...p, kind: upgradeKind(), description: `hana-id ${ENV}: propose_upgrade(${JSON.stringify({ code_hash: hash })}) on ${m.signer}` }));
    const r = await approve(1, B, { deps: { rpc: (url) => (url === m.rpcFallback ? chain.rpc() : lie(chain.rpc())) } });
    expect(r.code).toBe(1);
    expect(r.out).toContain('the two NEAR providers disagree about proposal #1');
    expect(r.sent).toEqual([]);
  });

  it('a vote landing between the two reads does not matter (votes and status are not compared)', async () => {
    const r = await approve(0, B, { deps: twoProviders(withProposal((p) => ({ ...p, votes: { [C]: 'Approve' } }))) });
    expect(r.code).toBe(0);
  });

  it.each([
    ['cannot be read', (sim: ReturnType<SimChain['rpc']>) => ({ ...sim, view: (async () => { throw new Error('HTTP 503'); }) as typeof sim.view }), 'could not read proposal #0 on the second provider'],
    ['is not testnet', (sim: ReturnType<SimChain['rpc']>) => ({ ...sim, chainId: async () => 'mainnet' }), 'says it is "mainnet", not testnet'],
  ])('refuses when the second provider %s', async (_n, second, why) => {
    const r = await approve(0, B, { deps: twoProviders(second) });
    expect(r.code).toBe(1);
    expect(r.out).toContain(why);
    expect(r.sent).toEqual([]);
  });

  it('refuses an env with no rpcFallback', async () => {
    const j = JSON.parse(MANIFEST) as Record<string, unknown>;
    // (The schema asks for rpcFallback with passkeys and an email issuer: a manifest without those.)
    delete j.rpcFallback;
    delete j.rpcFallbackOperator;
    delete j.rpcFallbackSpares;
    delete j.passkey;
    delete j.emailIssuer;
    const r = await approve(0, B, { manifest: JSON.stringify(j) });
    expect(r.code).toBe(1);
    expect(r.out).toContain('has no rpcFallback: an approval reads the proposal on two NEAR providers');
    expect(r.sent).toEqual([]);
  });
});

