// Build and Check (contract:prepare, contract:verify) from the console: runs of its one slot with the deploy's token,
// lock and record rules, through the lib's own steps (against the simulated chain: no network, no cargo, no key), with
// no question answered and nothing sent; Stop at any time, which ends the build's process group.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnv, type Manifest, manifestPath } from '@hana-id/env';
import { contractPrepare, contractVerify, recordFile, type UpgradeDeps, type UpgradeRpc, verifiedFile } from '@hana-id/scripts/lib/contract-upgrade.ts';
import { writeCouncilKey } from '@hana-id/scripts/lib/council.ts';
import type { GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import { CARGO_NEAR_VERSION } from '@hana-id/scripts/lib/deploy-run.ts';
import { NearRpc, codeHashOf } from '@hana-id/scripts/lib/near.ts';
import type { Recorder, RunEvent } from '@hana-id/scripts/lib/run-record.ts';
import { councilPolicy, readPin } from '@hana-id/scripts/lib/sputnik.ts';
import { SimChain } from '@hana-id/scripts/test/sim-chain.ts';
import { fcEntry, fullEntry, keychainKey, NEAR, NOW, secretFragments, tempRoots } from '@hana-id/scripts/test/sim-fixtures.ts';
import { fakeSignerWasm } from '@hana-id/scripts/test/wasm-fixture.ts';
import type { Stamp } from '@hana-id/scripts/verify-stamp.mjs';
import { beforeEach, describe, expect, it } from 'vitest';
import { renderDeploy } from '../public/render.js';
import { type CheckRpc, type ContractKind, type ContractRunContext, NO_SEND, type PendingCheck, READ_METHODS, RPC_TIMEOUT_MS, SETTLE_NOT_SENT_MS, STOPPED, type SignRunDeps, actionsProblem, checkSend, consoleRpc, hashInError, runContractStep, runSigningStep, settleLook, spawnCargo, stoppableRpc } from '../src/contract-run.ts';
import { LOCK_FILE, NOT_SURE, UNSURE_FILE, deployController } from '../src/deploy.ts';
import { tempDir } from './temp.ts';
import { manifestForSharedPreflight } from '../../../scripts/test/sonic-switch-manifest.ts';

const ENV = 'sandbox-dev';
const tick = () => new Promise((r) => setTimeout(r, 5));
async function until(f: () => boolean, ms = 3_000): Promise<void> {
  for (let t = 0; t < ms && !f(); t += 5) await tick();
  expect(f()).toBe(true);
}

// ---- the controller, with a stand-in step ----

interface StepCall {
  kind: ContractKind;
  env: string;
  ctx: ContractRunContext;
}

function setup(o: { elsewhere?: boolean; contractElsewhere?: boolean | ((env: string) => boolean); lockDir?: string; alive?: (pid: number) => boolean } = {}) {
  const made: string[] = [];
  const finished: number[] = [];
  const steps: StepCall[] = [];
  const deploys: string[][] = [];
  let release: (code: number) => void = () => undefined;
  let hold = false;
  let n = 0;
  const lockDir = o.lockDir ?? tempDir();
  const held = () =>
    new Promise<number>((r) => {
      release = r;
    });
  const c = deployController({
    envs: () => [ENV, 'sandbox-x'],
    runningElsewhere: () => o.elsewhere ?? false,
    contractRunningElsewhere: (e) => (typeof o.contractElsewhere === 'function' ? o.contractElsewhere(e) : (o.contractElsewhere ?? false)),
    next: () => ({ resume: null, checks: true }),
    recorder: ((cmd: string): Recorder => {
      made.push(cmd);
      return { onEvent: () => undefined, log: () => undefined, logDir: () => '/nowhere', id: () => `rec-${cmd}`, finish: (x) => finished.push(x) };
    }) as never,
    lockDir: () => lockDir,
    alive: o.alive ?? (() => false),
    pid: 4242,
    random: () => `tok${++n}`.padEnd(43, 'x'),
    echo: () => undefined,
    deployAll: async (argv) => {
      deploys.push([...argv]);
      return hold ? held() : 0;
    },
    contractRun: async (kind, env, ctx) => {
      steps.push({ kind, env, ctx });
      ctx.log(`ran ${kind}`);
      return hold ? held() : 0;
    },
  });
  return {
    c,
    made,
    finished,
    steps,
    deploys,
    lockDir,
    hold: () => {
      hold = true;
    },
    finish: (code = 0) => release(code),
  };
}
const t = (s: ReturnType<typeof setup>) => s.c.state(ENV).token;

describe('Build and Check in the console\'s one run slot', () => {
  it('Build runs contract:prepare, Check contract:verify, on the env from the list; each recorded as its command', async () => {
    const s = setup();
    expect(s.c.startContract('contract-prepare', { env: ENV }, t(s))).toEqual({ ok: true, id: expect.any(String) });
    await until(() => s.c.state(ENV).run?.done === true);
    expect(s.c.startContract('contract-verify', { env: 'sandbox-x' }, t(s))).toMatchObject({ ok: true });
    await until(() => s.c.state('sandbox-x').run?.done === true);
    expect(s.steps.map((x) => [x.kind, x.env])).toEqual([
      ['contract-prepare', ENV],
      ['contract-verify', 'sandbox-x'],
    ]);
    expect(s.made).toEqual(['contract:prepare', 'contract:verify']);
    expect(s.finished).toEqual([0, 0]);
    expect(s.c.state(ENV).run).toMatchObject({ kind: 'contract-prepare', exit: 0, token: null, stoppable: false, recordId: 'rec-contract:prepare', lines: ['ran contract-prepare'] });
    expect(s.deploys).toEqual([]);
  });

  it('the action token: none, a guess or a used one is refused; a new one after each start', async () => {
    const s = setup();
    const first = t(s);
    for (const k of ['contract-prepare', 'contract-verify'] as const) for (const tok of [undefined, '', 'guess', `${first}x`]) expect(s.c.startContract(k, { env: ENV }, tok), `${k} ${String(tok)}`).toEqual({ ok: false, status: 403, why: 'reload the page and try again' });
    expect(s.c.startContract('contract-prepare', { env: ENV }, first)).toMatchObject({ ok: true });
    expect(t(s)).not.toBe(first);
    await until(() => s.c.state(ENV).run?.done === true);
    expect(s.c.startContract('contract-verify', { env: ENV }, first)).toMatchObject({ ok: false, status: 403 });
    expect(s.steps).toHaveLength(1);
  });

  it('no page input reaches a step unchecked: the env from the fixed list, and nothing but the env', () => {
    const s = setup();
    for (const [body, why] of [
      [{ env: 'sandbox-dev; rm -rf ~' }, 'unknown env'],
      [{ env: '../../.secrets' }, 'unknown env'],
      [{ env: 'mainnet' }, 'unknown env'],
      [{ env: [ENV] }, 'unknown env'],
      [{}, 'unknown env'],
      [null, 'unknown env'],
      [{ env: ENV, member: 'hana-id-council-a-dev1.testnet' }, 'send the env only'],
      [{ env: ENV, kind: 'contract-prepare' }, 'send the env only'],
      [{ env: ENV, argv: ['--dry-run'] }, 'send the env only'],
    ] as const) {
      expect(s.c.startContract('contract-prepare', body, t(s)), JSON.stringify(body)).toEqual({ ok: false, status: 400, why });
    }
    // A step only through its own path: the deploy's start takes the deploy's kinds only, and a made-up kind is refused.
    for (const kind of ['contract-prepare', 'contract-verify', 'contract-propose']) expect(s.c.start({ env: ENV, kind }, t(s)), kind).toEqual({ ok: false, status: 400, why: 'unknown action' });
    expect(s.c.startContract('contract-execute' as never, { env: ENV }, t(s))).toEqual({ ok: false, status: 400, why: 'unknown action' });
    expect(s.steps).toEqual([]);
  });

  it('one run at a time: a running deploy refuses Build and Check (any env), and a running Build refuses a deploy', { retry: 0 }, async () => {
    const s = setup();
    s.hold();
    expect(s.c.start({ env: ENV, kind: 'deploy' }, t(s))).toMatchObject({ ok: true });
    await until(() => s.deploys.length === 1);
    expect(s.c.startContract('contract-prepare', { env: ENV }, t(s))).toEqual({ ok: false, status: 409, why: 'a deploy runs already (sandbox-dev)' });
    expect(s.c.startContract('contract-verify', { env: 'sandbox-x' }, t(s))).toEqual({ ok: false, status: 409, why: 'a deploy runs already (sandbox-dev)' });
    expect(s.steps).toEqual([]);
    s.finish(0);
    await s.c.idle();
    expect(s.c.startContract('contract-prepare', { env: ENV }, t(s))).toMatchObject({ ok: true });
    await until(() => s.steps.length === 1);
    expect(s.c.busy()).toBe(true);
    expect(s.c.state('sandbox-x').busy).toBe(ENV);
    expect(s.c.start({ env: ENV, kind: 'deploy' }, t(s))).toEqual({ ok: false, status: 409, why: 'a contract step runs already (sandbox-dev)' });
    expect(s.c.start({ env: 'sandbox-x', kind: 'checks' }, t(s))).toMatchObject({ ok: false, status: 409 });
    expect(s.c.startContract('contract-verify', { env: ENV }, t(s))).toEqual({ ok: false, status: 409, why: 'a contract step runs already (sandbox-dev)' });
    s.finish(0);
    await s.c.idle();
    expect(s.deploys).toHaveLength(1);
    expect(s.steps).toHaveLength(1);
  });

  it('a deploy or a contract step running in a terminal refuses Build and Check; a terminal\'s contract step doesn\'t refuse a deploy', () => {
    const d = setup({ elsewhere: true });
    expect(d.c.startContract('contract-prepare', { env: ENV }, t(d))).toEqual({ ok: false, status: 409, why: 'a deploy runs in a terminal now' });
    const c = setup({ contractElsewhere: true });
    expect(c.c.startContract('contract-prepare', { env: ENV }, t(c))).toEqual({ ok: false, status: 409, why: 'a contract step runs in a terminal now (sandbox-dev)' });
    expect(c.c.startContract('contract-verify', { env: ENV }, t(c))).toEqual({ ok: false, status: 409, why: 'a contract step runs in a terminal now (sandbox-dev)' });
    expect(c.c.start({ env: ENV, kind: 'deploy' }, t(c))).toMatchObject({ ok: true });
    expect(d.steps).toEqual([]);
    expect(c.steps).toEqual([]);
  });

  it('Build checks every env for a contract step in a terminal (the wasm path is shared); Check only its own env (review, L5)', async () => {
    const s = setup({ contractElsewhere: (e) => e === 'sandbox-x' });
    expect(s.c.startContract('contract-prepare', { env: ENV }, t(s))).toEqual({ ok: false, status: 409, why: 'a contract step runs in a terminal now (sandbox-x)' });
    expect(s.c.startContract('contract-verify', { env: ENV }, t(s))).toMatchObject({ ok: true });
    await s.c.idle();
    expect(s.steps.map((x) => x.kind)).toEqual(['contract-verify']);
  });

  it('the lock file: another live console holding it refuses Build; it is held while Build runs and goes after', { retry: 0 }, async () => {
    const dir = tempDir();
    writeFileSync(join(dir, LOCK_FILE), '777 othernonce1\n', { mode: 0o600 });
    const blocked = setup({ lockDir: dir, alive: (pid) => pid === 777 });
    expect(blocked.c.startContract('contract-prepare', { env: ENV }, t(blocked))).toEqual({ ok: false, status: 409, why: `another deploy console is deploying this env (its lock: .secrets/${ENV}/${LOCK_FILE})` });
    const s = setup();
    s.hold();
    expect(s.c.startContract('contract-prepare', { env: ENV }, t(s))).toMatchObject({ ok: true });
    expect(readFileSync(join(s.lockDir, LOCK_FILE), 'utf8')).toMatch(/^4242 /u);
    s.finish(1);
    await s.c.idle();
    expect(existsSync(join(s.lockDir, LOCK_FILE))).toBe(false);
    expect(s.finished).toEqual([1]);
  });

  it('Stop at any time (no question needed): the run token only; the step sees stopped() and its build is ended', { retry: 0 }, async () => {
    const s = setup();
    s.hold();
    expect(s.c.startContract('contract-prepare', { env: ENV }, t(s))).toMatchObject({ ok: true });
    await until(() => s.steps.length === 1);
    const run = s.c.state(ENV).run!;
    expect(run.stoppable).toBe(true);
    let aborted = 0;
    s.steps[0]!.ctx.onAbort(() => aborted++);
    expect(s.c.stop({ id: run.id }, undefined)).toMatchObject({ ok: false, status: 403 });
    expect(s.c.stop({ id: run.id }, t(s))).toMatchObject({ ok: false, status: 403 });
    expect(s.c.stop({ id: 'other' }, run.token!)).toMatchObject({ ok: false, status: 409 });
    expect(s.steps[0]!.ctx.stopped()).toBe(false);
    expect(s.c.stop({ id: run.id }, run.token!)).toEqual({ ok: true });
    expect(s.steps[0]!.ctx.stopped()).toBe(true);
    expect(aborted).toBe(1);
    // Pressed again: nothing more.
    expect(s.c.stop({ id: run.id }, run.token!)).toEqual({ ok: true });
    expect(aborted).toBe(1);
    expect(s.c.state(ENV).run).toMatchObject({ stoppable: false });
    expect(s.c.state(ENV).run!.lines).toContain('deploy console: Stop pressed. Stopping…');
    // A build that starts after Stop was pressed is ended at once.
    let late = 0;
    s.steps[0]!.ctx.onAbort(() => late++);
    expect(late).toBe(1);
    s.finish(1);
    await s.c.idle();
    expect(s.c.state(ENV).run).toMatchObject({ done: true, exit: 1 });
  });

  it('the console stopping (Ctrl-C) ends the build too: it runs in its own process group', { retry: 0 }, async () => {
    const s = setup();
    s.hold();
    expect(s.c.startContract('contract-prepare', { env: ENV }, t(s))).toMatchObject({ ok: true });
    await until(() => s.steps.length === 1);
    let aborted = 0;
    s.steps[0]!.ctx.onAbort(() => aborted++);
    s.c.interrupt();
    expect(aborted).toBe(1);
    expect(s.steps[0]!.ctx.stopped()).toBe(true);
    s.finish(1);
    await s.c.idle();
  });

  it('the Deploy box shows the step running with Stop, and how it ended in the design\'s words', () => {
    const run = { id: 'r1', token: 'rt', env: ENV, kind: 'contract-prepare', from: null, startedAt: '2026-12-18T06:00:00.000Z', lines: ['contract:prepare sandbox-dev'], question: null, done: false, exit: null, error: null, recordId: null, stoppable: true };
    const live = renderDeploy({ token: 'x', busy: ENV, run, next: { resume: null, checks: false } });
    expect(live).toContain('Building');
    expect(live).toContain('data-act="stop-run"');
    expect(renderDeploy({ token: 'x', busy: ENV, run: { ...run, stoppable: false }, next: {} })).not.toContain('data-act="stop-run"');
    const ended = (kind: string, exit: number, lines: string[]) => renderDeploy({ token: 'x', busy: null, run: { ...run, kind, done: true, exit, token: null, stoppable: false, lines }, next: {} });
    expect(ended('contract-verify', 0, ['OK'])).toContain('Check passed.');
    expect(ended('contract-verify', 1, ['', 'FAILED: Code, Layout version. Read the lines above'])).toContain('Check failed: Code, Layout version. Read the lines above');
    expect(ended('contract-prepare', 0, [])).toContain('Built.');
    expect(ended('contract-prepare', 1, ['REFUSED: the checkout has <b>changes</b>'])).toContain('Build failed: the checkout has &lt;b&gt;changes&lt;/b&gt;');
  });
});

// ---- the lib's own steps, through runContractStep, against the simulated chain ----

const m: Manifest = loadEnv(ENV);
const MANIFEST = readFileSync(manifestPath(ENV), 'utf8');
// contract:prepare shares deploy:env's pre-flight: without sandbox-dev's mainnet-demo block while its pins await the
// Tech Lead (scripts/test/sonic-switch-manifest.ts). The signing steps check the committed manifest itself.
const PREPARE_MANIFEST = manifestForSharedPreflight(MANIFEST);
const PIN = readPin();
const HEAD = '6576104a9541ae2a3d5d6378f6b2f539d00ffcf3';
const TREE = '266ac008bdae0000000000000000000000000000';
const SOURCE = '9e1b2c3d4e5f60718293a4b5c6d7e8f901234567';
const LIVE = '2Vv9ihzaKq1fWbP3isJgTtZJy8cJjUEg2PkVc7rUCKB3';

/** A made-up public key (the steps here read keys, never use one). */
let keyN = 0;
const randomKey = () => `ed25519:${String(++keyN).padStart(4, '0')}${'5'.repeat(40)}`;

let chain: SimChain;
let roots: ReturnType<typeof tempRoots>;
let wasm: Buffer;
let wasmPath: string;

function fakeGit(): GitRun {
  const ok = (stdout: string) => ({ status: 0, stdout: `${stdout}\n` });
  return (args) => {
    const k = args.join(' ');
    if (k === 'rev-parse --verify HEAD') return ok(HEAD);
    if (k === 'rev-parse --verify HEAD^{tree}') return ok(TREE);
    if (k.startsWith('status ')) return { status: 0, stdout: '' };
    if (k === 'rev-parse --verify --quiet refs/remotes/origin/develop^{commit}') return ok(HEAD);
    if (k.startsWith('tag --points-at')) return ok('');
    if (k.startsWith('tag --list')) return ok('sandbox-dev-2026-12-08');
    if (k.startsWith('diff ')) return ok('contracts/hana-signer/src/lib.rs');
    if (k === `rev-parse --verify ${HEAD}:contracts/hana-signer`) return ok(SOURCE);
    throw new Error(`unexpected git ${k}`);
  };
}
const stamp = (): Stamp => ({ commit: HEAD, tree: TREE, finishedAt: new Date(NOW - 3_600_000).toISOString(), ms: 560_000, skipped: [], runs: 1, oldestPassAt: new Date(NOW - 3_600_000).toISOString(), flaky: [], earlierFailures: [] });

beforeEach(() => {
  roots = tempRoots();
  chain = new SimChain(m.signer, { now: NOW, daoCodeHash: PIN.code_hash });
  chain.addAccount(m.signer, [fullEntry(randomKey())]);
  chain.initV2(
    { owner: m.council!.dao, mpc: m.mpc, ckd_domain_id: m.ckdDomainId, change_delay_ms: m.changeDelayMs, governance_delay_ms: 60_000, issuer_key_delay_ms: 120_000, unrecorded_wallets: false, paused: false, sponsors: [m.relayer] },
    { state_version: 4 },
  );
  const signer = chain.accounts.get(m.signer)!;
  signer.codeHash = LIVE;
  signer.codeBytes = 600_000;
  signer.storageUsage = 650_000;
  chain.addAccount(m.relayer, [fullEntry(randomKey()), fcEntry(`ed25519:${'3'.repeat(41)}`, m.signer, ['x'], NEAR.toString())]);
  for (const member of m.council!.members) chain.addAccount(member, [fullEntry(randomKey())]);
  chain.addDao(m.council!.dao, councilPolicy(m.council!.members));
  wasm = fakeSignerWasm('v5 build');
  wasmPath = join(roots.dir, 'hana_signer.wasm');
});

/** The lib's deps the tests stand in for (git, the chain, the folders); the console adds log, onEvent, ask, interactive. */
const extra = (): UpgradeDeps => ({
  readManifestText: () => PREPARE_MANIFEST,
  git: fakeGit(),
  readStamp: () => stamp(),
  env: {},
  now: () => chain.now,
  rpc: () => chain.rpc(),
  readStateVersionSource: () => 'pub const STATE_VERSION: u32 = 5;\n',
  secretsRoot: roots.secretsRoot,
  home: roots.home,
  sputnikCodeHash: PIN.code_hash,
});

function ctx(o: { stopped?: () => boolean } = {}) {
  const lines: string[] = [];
  const events: RunEvent[] = [];
  let abort: (() => void) | null = null;
  const c: ContractRunContext = { log: (l) => lines.push(l), onEvent: (e) => events.push(e), stopped: o.stopped ?? (() => false), onAbort: (f) => (abort = f) };
  return { c, lines, events, abort: () => abort };
}

/** A cargo stand-in: writes the wasm where cargo-near would, after `wait` resolves. */
function fakeCargo(o: { wait?: Promise<number | null> } = {}) {
  const calls: { args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
  const run: typeof spawnCargo = async (args, env, so) => {
    calls.push({ args, env });
    so.onAbort(() => undefined);
    const code = o.wait ? await o.wait : 0;
    if (code === 0) writeFileSync(wasmPath, wasm);
    so.onAbort(null);
    return code;
  };
  return { run, calls };
}

describe('runContractStep: the lib\'s own contract:prepare and contract:verify', () => {
  it('Build: contract:prepare\'s build (cargo-near, through the console\'s runner), its views, its record; no question, nothing sent', async () => {
    const x = ctx();
    const cargo = fakeCargo();
    const code = await runContractStep('contract-prepare', ENV, x.c, { extra: extra(), spawnCargo: cargo.run, cargoVersion: () => `cargo-near-near ${CARGO_NEAR_VERSION}`, wasm: wasmPath });
    expect(code, x.lines.join('\n')).toBe(0);
    expect(cargo.calls.map((c) => c.args)).toEqual([['near', 'build', 'non-reproducible-wasm', '--no-abi']]);
    const record = JSON.parse(readFileSync(recordFile(ENV, roots.secretsRoot), 'utf8')) as { wasm: { codeHash: string } };
    expect(record.wasm.codeHash).toBe(codeHashOf(wasm));
    expect(chain.sent).toEqual([]);
    expect(x.events[0]).toEqual({ type: 'run-started', command: 'contract:prepare', env: ENV, head: HEAD, flags: [] });
    expect(x.events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'pass', exit: 0 });
    expect(x.lines.join('\n')).not.toContain('asked a question');
  });

  it('Build refuses a cargo-near that is not the pinned one, as the terminal does, before any build', async () => {
    const x = ctx();
    const cargo = fakeCargo();
    expect(await runContractStep('contract-prepare', ENV, x.c, { extra: extra(), spawnCargo: cargo.run, cargoVersion: () => 'cargo-near-near 0.21.0', wasm: wasmPath })).toBe(1);
    expect(cargo.calls).toEqual([]);
    expect(x.lines.join('\n')).toMatch(/FAILED: the build failed: cargo-near 0\.21\.0 is installed/u);
    expect(existsSync(recordFile(ENV, roots.secretsRoot))).toBe(false);
  });

  it('Build stopped during the build: the build is ended, the step fails, no record is written', async () => {
    let stopped = false;
    let end: (c: number | null) => void = () => undefined;
    const x = ctx({ stopped: () => stopped });
    const cargo = fakeCargo({ wait: new Promise((r) => (end = r)) });
    const p = runContractStep('contract-prepare', ENV, x.c, { extra: extra(), spawnCargo: cargo.run, cargoVersion: () => `cargo-near-near ${CARGO_NEAR_VERSION}`, wasm: wasmPath });
    await until(() => cargo.calls.length === 1);
    stopped = true;
    end(null);
    expect(await p).toBe(1);
    expect(x.lines.join('\n')).toContain(`FAILED: the build failed: ${STOPPED}`);
    expect(existsSync(recordFile(ENV, roots.secretsRoot))).toBe(false);
    expect(x.events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'fail' });
  });

  it('Check: contract:verify writes the same contract-verified.json pass as the terminal, through the lib', async () => {
    const cargo = fakeCargo();
    expect(await runContractStep('contract-prepare', ENV, ctx().c, { extra: extra(), spawnCargo: cargo.run, cargoVersion: () => `cargo-near-near ${CARGO_NEAR_VERSION}`, wasm: wasmPath })).toBe(0);
    // The upgrade, executed (as contract:execute leaves it).
    chain.accounts.get(m.signer)!.codeHash = codeHashOf(wasm);
    chain.governance!.state_version = 5;
    const x = ctx();
    expect(await runContractStep('contract-verify', ENV, x.c, { extra: extra() }), x.lines.join('\n')).toBe(0);
    const file = verifiedFile(ENV, roots.secretsRoot);
    const fromConsole = readFileSync(file, 'utf8');
    expect(JSON.parse(fromConsole)).toMatchObject({ env: ENV, commit: HEAD, source: SOURCE, codeHash: codeHashOf(wasm), stateVersion: 5, signer: m.signer });
    // The terminal's run, with the same inputs, writes the same bytes.
    expect(await contractVerify([ENV], { ...extra(), log: () => undefined })).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(fromConsole);
    expect(x.events.at(-1)).toEqual({ type: 'run-ended', verdict: 'pass', exit: 0 });
    expect(chain.sent).toEqual([]);
  });

  it('through the controller, with its own runner: Build then Check, the run records\' events, the pass written', async () => {
    const events: RunEvent[] = [];
    const made: string[] = [];
    let n = 0;
    const c = deployController({
      envs: () => [ENV],
      runningElsewhere: () => false,
      next: () => ({ resume: null, checks: false }),
      recorder: ((cmd: string): Recorder => {
        made.push(cmd);
        return { onEvent: (e) => events.push(e), log: () => undefined, logDir: () => '/nowhere', id: () => null, finish: () => undefined };
      }) as never,
      lockDir: () => tempDir(),
      alive: () => false,
      random: () => `tok${++n}`.padEnd(43, 'x'),
      echo: () => undefined,
      contractDeps: { extra: extra(), spawnCargo: fakeCargo().run, cargoVersion: () => `cargo-near-near ${CARGO_NEAR_VERSION}`, wasm: wasmPath },
    });
    expect(c.startContract('contract-prepare', { env: ENV }, c.state(ENV).token)).toMatchObject({ ok: true });
    await c.idle();
    expect(c.state(ENV).run, c.state(ENV).run!.lines.join('\n')).toMatchObject({ exit: 0 });
    chain.accounts.get(m.signer)!.codeHash = codeHashOf(wasm);
    chain.governance!.state_version = 5;
    expect(c.startContract('contract-verify', { env: ENV }, c.state(ENV).token)).toMatchObject({ ok: true });
    await c.idle();
    expect(c.state(ENV).run).toMatchObject({ kind: 'contract-verify', exit: 0 });
    expect(c.state(ENV).run!.lines.some((l) => l.startsWith('OK: '))).toBe(true);
    expect(made).toEqual(['contract:prepare', 'contract:verify']);
    expect(events.filter((e) => e.type === 'run-started').map((e) => (e as { command: string }).command)).toEqual(['contract:prepare', 'contract:verify']);
    expect(existsSync(verifiedFile(ENV, roots.secretsRoot))).toBe(true);
    expect(chain.sent).toEqual([]);
  });

  it('Stop landing after a build that exited 0: the step fails, no record (review, L3)', async () => {
    let stopped = false;
    const x = ctx({ stopped: () => stopped });
    const run: typeof spawnCargo = async (_args, _env, so) => {
      so.onAbort(() => undefined);
      writeFileSync(wasmPath, wasm);
      stopped = true;
      so.onAbort(null);
      return 0;
    };
    expect(await runContractStep('contract-prepare', ENV, x.c, { extra: extra(), spawnCargo: run, cargoVersion: () => `cargo-near-near ${CARGO_NEAR_VERSION}`, wasm: wasmPath })).toBe(1);
    expect(x.lines.join('\n')).toContain(`FAILED: the build failed: ${STOPPED}`);
    expect(existsSync(recordFile(ENV, roots.secretsRoot))).toBe(false);
    expect(x.events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'fail' });
  });

  it('Check before any Build: refused by the lib, nothing written', async () => {
    const x = ctx();
    expect(await runContractStep('contract-verify', ENV, x.c, { extra: extra() })).toBe(1);
    expect(x.lines.join('\n')).toMatch(/REFUSED: there is no record from contract:prepare/u);
    expect(existsSync(verifiedFile(ENV, roots.secretsRoot))).toBe(false);
  });

  it('the steps get no terminal and no answer: interactive is false, a question would get ""', async () => {
    let seen: UpgradeDeps | undefined;
    const x = ctx();
    await runContractStep('contract-verify', ENV, x.c, {
      extra: extra(),
      verify: async (_argv, d) => {
        seen = d;
        return 0;
      },
    });
    expect(seen!.interactive!()).toBe(false);
    expect(await seen!.ask!('Type the env name (sandbox-dev) to send it: ')).toBe('');
    expect(x.lines.at(-1)).toMatch(/asked a question; the console answers none here/u);
    expect(seen!.log).toBe(x.c.log);
    expect(seen!.onEvent).toBe(x.c.onEvent);
  });
});

describe('stoppableRpc: reads only, and none after Stop', () => {
  it('an allow-list: the steps\' reads only; a raw call, a send, any other member is refused (review, L1)', async () => {
    const rpc = stoppableRpc(chain.rpc(), () => false) as unknown as Record<string, unknown>;
    for (const k of ['call', 'sendTx', 'url', 'timeoutMs', 'broadcast', 'status']) await expect((rpc[k] as () => Promise<unknown>)(), k).rejects.toThrow(NO_SEND);
    expect(READ_METHODS).toEqual(['chainId', 'account', 'accessKeys', 'view', 'codeSize', 'blockTimeMs']);
    // Not a thenable: awaiting it gives it back.
    expect((rpc as { then?: unknown }).then).toBeUndefined();
    expect(chain.sent).toEqual([]);
  });

  it('the console\'s NEAR RPC gives up on a request after 30 s (review, L6)', () => {
    expect(consoleRpc('https://rpc.testnet.near.org').timeoutMs).toBe(RPC_TIMEOUT_MS);
    expect(RPC_TIMEOUT_MS).toBe(30_000);
  });

  it('a send is refused; a read goes through until stopped, then is refused', async () => {
    let stopped = false;
    const rpc = stoppableRpc(chain.rpc(), () => stopped);
    await expect((rpc.sendTx as (...a: unknown[]) => Promise<unknown>)()).rejects.toThrow(NO_SEND);
    expect(await rpc.chainId()).toBe(await chain.rpc().chainId());
    stopped = true;
    await expect(rpc.chainId()).rejects.toThrow(STOPPED);
    expect(chain.sent).toEqual([]);
  });
});

describe('spawnCargo: no terminal, its own process group, progress for the page, Stop ends it', () => {
  const sink = () => {
    const chunks: string[] = [];
    return { chunks, stream: { write: (b: Buffer) => chunks.push(b.toString()) } as unknown as NodeJS.WritableStream };
  };

  it('resolves with the exit status; the output goes to the terminal streams, not the page', async () => {
    const out = sink();
    const lines: string[] = [];
    const code = await spawnCargo(['-e', "process.stdout.write('hi\\n'); process.exit(3)"], process.env, { log: (l) => lines.push(l), onAbort: () => undefined, program: process.execPath, cwd: tempDir(), out: out.stream, err: sink().stream });
    expect(code).toBe(3);
    expect(out.chunks.join('')).toBe('hi\n');
    expect(lines).toEqual([]);
  });

  it('stdin is closed (it can\'t ask), and a progress line counts the crates compiled', async () => {
    const lines: string[] = [];
    const script = "process.stderr.write('   Compiling a v1\\n   Compiling b v1\\n'); process.stdin.on('data', () => process.exit(9)); process.stdin.on('end', () => setTimeout(() => process.exit(0), 150));";
    const code = await spawnCargo(['-e', script], process.env, { log: (l) => lines.push(l), onAbort: () => undefined, program: process.execPath, cwd: tempDir(), progressMs: 40, out: sink().stream, err: sink().stream });
    expect(code).toBe(0);
    expect(lines.some((l) => /^ {2}building: \d+ s so far, 2 crates compiled$/u.test(l))).toBe(true);
  });

  it('Stop ends the whole group: the child and what it started are gone (review, L2)', { retry: 0, timeout: 15_000 }, async () => {
    let abort: (() => void) | null = null;
    const pidFile = join(tempDir(), 'grandchild.pid');
    const grand = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000);`;
    // The grandchild holds the pipes too (stdio inherited): spawnCargo must not wait for them.
    const script = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grand)}], { stdio: 'inherit' }); setTimeout(() => {}, 60000);`;
    const p = spawnCargo(['-e', script], process.env, { log: () => undefined, onAbort: (f) => (abort = f), program: process.execPath, cwd: tempDir(), out: sink().stream, err: sink().stream });
    await until(() => abort !== null && existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '', 5_000);
    const gpid = Number(readFileSync(pidFile, 'utf8'));
    expect(() => process.kill(gpid, 0)).not.toThrow();
    (abort as unknown as () => void)();
    expect(await p).toBeNull();
    expect(abort).toBeNull();
    const gone = () => {
      try {
        process.kill(gpid, 0);
        return false;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'ESRCH';
      }
    };
    await until(gone, 5_000);
  });
});

// ---- Propose, Approve and Execute: the library's own signing steps, asked for the code through the page ----

describe('Propose, Approve and Execute from the console (the simulated chain, test keys in temp folders)', () => {
  const [A, B, C] = m.council!.members as [string, string, string];
  let keys: ReturnType<typeof keychainKey>[];
  let lockDir: string;

  beforeEach(async () => {
    keys = [];
    // Test keys only, in this test's temp folders: each member's council key file and the relayer's keychain key.
    const scratch = tempRoots().home;
    for (const member of m.council!.members) {
      const k = keychainKey(scratch, member);
      writeCouncilKey(ENV, member, k, roots.secretsRoot);
      chain.accounts.get(member)!.keys.push(fullEntry(k));
      keys.push(k);
    }
    const rk = keychainKey(roots.home, m.relayer);
    chain.accounts.get(m.relayer)!.keys.push(fullEntry(rk));
    keys.push(rk);
    chain.stateVersionAfterUpgrade = 5;
    writeFileSync(wasmPath, wasm);
    // contract:prepare's record of this build (the lib's own step).
    expect(await contractPrepare([ENV], { ...extra(), build: () => wasmPath, log: () => undefined, interactive: () => false })).toBe(0);
    lockDir = tempDir();
  });

  /** The two providers the unclear-send check reads, over the simulated chain: `known` says which know a hash. */
  const simCheck = (o: { known?: (url: string, hash: string) => boolean | 'no-answer'; urls?: string[] } = {}): ((url: string) => CheckRpc) => (url) => {
    o.urls?.push(url);
    const r = chain.rpc();
    const k = (hash: string) => (o.known ? o.known(url, hash) : chain.sent.length > 0);
    // A provider with no answer gives none to any read.
    const read = <F extends (...a: never[]) => Promise<unknown>>(f: F) => ((...a: Parameters<F>) => (k('') === 'no-answer' ? Promise.reject(new Error('NEAR RPC HTTP 429')) : f(...a))) as F;
    return {
      chainId: read(r.chainId),
      account: read(r.account),
      accessKeys: read(r.accessKeys),
      view: read(r.view),
      codeSize: read(r.codeSize),
      blockTimeMs: read(r.blockTimeMs),
      accessKey: read(async (a: string, pk: string) => {
        const e = chain.keysOf(a).find((x) => x.public_key === pk);
        return e ? { nonce: e.access_key.nonce } : null;
      }),
      txKnown: async (hash: string) => {
        const got = k(hash);
        if (got === 'no-answer') throw new Error('NEAR RPC HTTP 429');
        return got;
      },
    } as unknown as CheckRpc;
  };

  /** A transaction hash (32 bytes, base58), as NearRpc's onSigned gives it. */
  const HASH_X = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
  /**
   * An RPC over the simulated chain whose send is signed (onSigned, as NearRpc), lands (or not) and gives no clear
   * answer. `nearLike`: it is a NearRpc (reports signing); `error`: what the send throws.
   */
  function landsUnclear(o: { lands?: boolean; signs?: boolean; nearLike?: boolean; error?: string; signedHash?: string } = {}) {
    return (): UpgradeRpc => {
      const real = chain.rpc();
      const sendTx = async (s: Parameters<typeof real.sendTx>[0], r: string, a: Parameters<typeof real.sendTx>[2], _t?: number, opts?: { onSigned?: (t: { hash: string; nonce: string; publicKey: string }) => void }) => {
        if (o.signs !== false) opts?.onSigned?.({ hash: o.signedHash ?? HASH_X, nonce: '2', publicKey: s.keyPair.getPublicKey().toString() });
        if (o.lands !== false) await real.sendTx(s, r, a);
        throw new Error(o.error ?? `Timed out waiting for transaction ${HASH_X}: it may or may not have landed: read the chain before sending again`);
      };
      const rpc = { ...real, sendTx };
      return (o.nearLike ? Object.assign(Object.create(NearRpc.prototype), rpc) : rpc) as UpgradeRpc;
    };
  }
  const silent = { log: () => undefined, onEvent: () => undefined, onPlan: () => undefined, ask: async (_q: string, code: string) => code };

  function controller(o: { signDeps?: Partial<SignRunDeps>; checkDelaysMs?: number[]; now?: () => number } = {}) {
    let n = 0;
    const out: string[] = [];
    const c = deployController({
      sign: true,
      ...(o.now ? { now: o.now } : {}),
      envs: () => [ENV],
      runningElsewhere: () => false,
      contractRunningElsewhere: () => false,
      next: () => ({ resume: null, checks: false }),
      recorder: ((): Recorder => ({ onEvent: () => undefined, log: () => undefined, logDir: () => '/nowhere', id: () => null, finish: () => undefined })) as never,
      lockDir: () => lockDir,
      alive: () => false,
      random: () => `tok${++n}`.padEnd(43, 'x'),
      echo: (l) => out.push(l),
      signDeps: { readManifestText: () => MANIFEST, extra: extra(), checkRpc: simCheck(), ...(o.now ? { now: o.now } : {}), ...o.signDeps },
      contractDeps: { extra: extra() },
      checkDelaysMs: o.checkDelaysMs ?? [5],
    });
    return { c, out };
  }
  type Ctl = ReturnType<typeof controller>['c'];
  const press = (c: Ctl, kind: 'contract-propose' | 'contract-approve' | 'contract-execute', body: Record<string, unknown>) => c.startSigning(kind, { env: ENV, ...body }, c.state(ENV).token);
  async function question(c: Ctl) {
    await until(() => c.state(ENV).run?.question !== null && c.state(ENV).run?.question !== undefined);
    return { run: c.state(ENV).run!, q: c.state(ENV).run!.question! };
  }
  const answer = (c: Ctl, code: string | null, typed: string) => {
    const r = c.state(ENV).run!;
    return c.answer({ id: r.id, question: r.question?.id, code, answer: typed }, r.token ?? undefined);
  };
  const ended = (c: Ctl) => until(() => c.state(ENV).run?.done === true && c.state(ENV).busy === null);
  /** Nothing secret ever reaches the page. */
  const noSecrets = (c: Ctl) => {
    const page = JSON.stringify(c.state(ENV));
    for (const f of secretFragments(keys)) expect(page).not.toContain(f);
  };

  it('the whole upgrade: Propose, two Approves, Execute (then Check by itself); one transaction per typed code', async () => {
    const { c } = controller();
    // Propose as A: the plan and its code on the page, before anything is signed.
    expect(press(c, 'contract-propose', { member: A })).toMatchObject({ ok: true });
    let { q } = await question(c);
    expect(q.code).toMatch(new RegExp(`^${ENV}-[0-9a-f]{6}$`, 'u'));
    expect(q.sign).toMatchObject({ code: q.code, signedBy: A, to: m.council!.dao, call: 'add_proposal', deposit: '0.1000 NEAR', gas: expect.stringMatching(/ Tgas$/u) });
    expect(q.sign!.key).toBe(keys[0]!.getPublicKey().toString());
    expect(q.sign!.keyFile).toContain(`council/${A}.json`);
    expect(chain.sent).toHaveLength(0);
    noSecrets(c);
    expect(answer(c, q.code, q.code!)).toEqual({ ok: true });
    await ended(c);
    expect(c.state(ENV).run).toMatchObject({ kind: 'contract-propose', exit: 0, send: 'sent' });
    expect(c.state(ENV).run!.lines).toContain('Sent.');
    expect(chain.sent.map((t) => [t.signer, t.receiver])).toEqual([[A, m.council!.dao]]);

    // Approve as B, then C: the proposal number from the chain, checked on both providers by the step.
    for (const [member, n] of [[B, 2], [C, 3]] as const) {
      expect(press(c, 'contract-approve', { member, proposal: 0 })).toMatchObject({ ok: true });
      ({ q } = await question(c));
      expect(q.sign).toMatchObject({ signedBy: member, call: 'act_proposal', args: '{"id":0,"action":"VoteApprove","memo":null}', deposit: '0.0000 NEAR' });
      expect(answer(c, q.code, q.code!)).toEqual({ ok: true });
      await ended(c);
      expect(c.state(ENV).run, c.state(ENV).run!.lines.join('\n')).toMatchObject({ exit: 0, send: 'sent' });
      expect(chain.sent).toHaveLength(n);
    }
    expect(chain.governance!.pending_upgrade?.code_hash).toBe(codeHashOf(wasm));

    // Execute before the wait ends: refused by the step, nothing sent. Never by itself afterwards either.
    expect(press(c, 'contract-execute', {})).toMatchObject({ ok: true });
    await ended(c);
    expect(c.state(ENV).run).toMatchObject({ exit: 1, send: 'not-sent', question: null });
    expect(chain.sent).toHaveLength(3);
    chain.now += 70_000;
    await tick();
    expect(chain.sent).toHaveLength(3);
    expect(c.busy()).toBe(false);

    // Execute after it: the relayer signs; the live code is the new one; Check runs by itself.
    expect(press(c, 'contract-execute', {})).toMatchObject({ ok: true });
    ({ q } = await question(c));
    expect(q.sign).toMatchObject({ signedBy: m.relayer, to: m.signer, call: 'execute_upgrade', args: `the wasm, code hash ${codeHashOf(wasm)}` });
    expect(answer(c, q.code, q.code!)).toEqual({ ok: true });
    await until(() => c.state(ENV).run?.kind === 'contract-verify' && c.state(ENV).run?.done === true);
    expect(chain.sent).toHaveLength(4);
    expect(chain.accounts.get(m.signer)!.codeHash).toBe(codeHashOf(wasm));
    noSecrets(c);
  });

  it('one send per code: a second answer, or a second send in the same run, is refused', async () => {
    const { c } = controller();
    expect(press(c, 'contract-propose', { member: A })).toMatchObject({ ok: true });
    const { q } = await question(c);
    expect(answer(c, q.code, q.code!)).toEqual({ ok: true });
    // The question is gone the moment it is answered.
    expect(answer(c, q.code, q.code!)).toMatchObject({ ok: false });
    await ended(c);
    expect(chain.sent).toHaveLength(1);

    // A step that tried to send twice: the second never reaches the chain.
    const lines: string[] = [];
    let second: unknown;
    const twice = (async (argv: readonly string[], d: UpgradeDeps) => {
      const rpc = d.rpc!(m.rpc) as UpgradeRpc;
      d.onPlan!(Object.freeze({ step: 'approve' as const, tx: { signer: B, publicKey: keys[1]!.getPublicKey().toString(), receiver: m.council!.dao, actions: [{ method: 'act_proposal', args: '{"id":0,"action":"VoteApprove"}', gas: '200000000000000', deposit: '0' }] }, code: `${ENV}-abcdef`, keyFile: 'x' }));
      expect(await d.ask!(`Type the code (${ENV}-abcdef) to send it: `)).toBe(`${ENV}-abcdef`);
      const { txActions } = await import('@hana-id/scripts/lib/tx-plan.ts');
      const act = txActions({ signer: B, publicKey: '', receiver: m.council!.dao, actions: [{ method: 'act_proposal', args: '{"id":0,"action":"VoteApprove"}', gas: '200000000000000', deposit: '0' }] });
      await rpc.sendTx({ accountId: B, keyPair: keys[1]! }, m.council!.dao, act);
      second = await rpc.sendTx({ accountId: B, keyPair: keys[1]! }, m.council!.dao, act).catch((e: Error) => e);
      return 0;
    }) as unknown as typeof contractPrepare;
    const out = await runSigningStep('contract-approve', ENV, { member: B, proposal: 0 }, { log: (l) => lines.push(l), onEvent: () => undefined, onPlan: () => undefined, ask: async (_q, code) => code }, { readManifestText: () => MANIFEST, extra: extra(), approve: twice });
    expect((second as Error).constructor.name).toBe('NothingSent');
    expect((second as Error).message).toMatch(/one transaction per code/u);
    expect(chain.sent).toHaveLength(2);
    expect(out.send).toBe('sent');
  });

  it('Propose, Approve and Execute refuse Stop away from their question (only Build and Check stop at any time)', async () => {
    for (const [kind, body] of [['contract-propose', { member: A }], ['contract-approve', { member: B, proposal: 0 }], ['contract-execute', {}]] as const) {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let reached = false;
      // A stand-in step held before any question: the run is busy, nothing asked yet.
      const step = (async () => {
        reached = true;
        await held;
        return 1;
      }) as never;
      const { c } = controller({ signDeps: { propose: step, approve: step, execute: step } });
      expect(press(c, kind, body)).toMatchObject({ ok: true });
      await until(() => reached);
      const r = c.state(ENV).run!;
      expect(r).toMatchObject({ kind, done: false, question: null, stoppable: false });
      expect(c.stop({ id: r.id }, r.token ?? undefined)).toMatchObject({ ok: false, status: 409, why: expect.stringMatching(/only at a question/u) });
      expect(c.state(ENV).run!.lines.join('\n')).not.toContain('Stop pressed');
      release();
      await ended(c);
      expect(c.state(ENV).run).toMatchObject({ kind, exit: 1 });
      expect(chain.sent).toHaveLength(0);
    }
  });

  it('a stale or other-run code is refused, and a wrong typed code sends nothing', async () => {
    const { c } = controller();
    expect(press(c, 'contract-propose', { member: A })).toMatchObject({ ok: true });
    const first = (await question(c)).q;
    // Stop at the question: nothing sent.
    const r1 = c.state(ENV).run!;
    expect(c.stop({ id: r1.id }, r1.token ?? undefined)).toEqual({ ok: true });
    await ended(c);
    expect(c.state(ENV).run).toMatchObject({ send: 'not-sent', exit: 1 });

    // Try again: a new run, a new code (a random value of the run goes into it), for the same transaction.
    expect(press(c, 'contract-propose', { member: A })).toMatchObject({ ok: true });
    const second = (await question(c)).q;
    expect(second.code).not.toBe(first.code);
    expect(second.sign!.args).toBe(first.sign!.args);
    // The code the page showed in the earlier run: refused before the step sees it.
    expect(answer(c, first.code, first.code!)).toEqual({ ok: false, status: 409, why: 'the plan changed since you read it: read the new one' });
    expect(c.state(ENV).run!.question?.id).toBe(second.id);
    // This run's question, but the earlier code typed: the step stops, nothing sent.
    expect(answer(c, second.code, first.code!)).toEqual({ ok: true });
    await ended(c);
    expect(c.state(ENV).run).toMatchObject({ send: 'not-sent', exit: 1 });
    expect(chain.sent).toHaveLength(0);
  });

  it('"Not sure yet": Try again is off until the transaction is checked by its hash, on both providers', async () => {
    // The node took the transaction but gave no answer: NearRpc's timeout, naming the hash.
    const flaky = landsUnclear();
    const urls: string[] = [];
    let fallbackAnswers = false;
    // Neither provider answers at first (the env's rpc lags: no transaction, no effect yet); then rpcFallback knows it.
    const known = (url: string) => (url === m.rpc || !fallbackAnswers ? ('no-answer' as const) : true);
    const { c } = controller({ signDeps: { extra: { ...extra(), rpc: flaky }, checkRpc: simCheck({ known, urls }) } });
    expect(press(c, 'contract-approve', { member: B, proposal: 99 })).toMatchObject({ ok: true });
    await ended(c);
    // (proposal 99 doesn't exist: refused, nothing sent; now the real one)
    expect(c.state(ENV).run).toMatchObject({ send: 'not-sent' });
    // Propose first, so there is a proposal to vote on.
    expect(press(c, 'contract-propose', { member: A })).toMatchObject({ ok: true });
    let { q } = await question(c);
    expect(answer(c, q.code, q.code!)).toEqual({ ok: true });
    await ended(c);
    expect(c.state(ENV).run).toMatchObject({ send: 'unsure' });
    expect(c.state(ENV).unsure).toBe(true);
    expect(c.state(ENV).run!.lines).toContain(NOT_SURE);
    // Try again (and any other signing step on this env) waits.
    for (const [kind, body] of [['contract-propose', { member: A }], ['contract-approve', { member: B, proposal: 0 }], ['contract-execute', {}]] as const) expect(press(c, kind, body)).toEqual({ ok: false, status: 409, why: NOT_SURE });
    await until(() => urls.includes(m.rpcFallback!) && urls.filter((u) => u === m.rpcFallback).length >= 3);
    expect(c.state(ENV).unsure).toBe(true);
    // The second provider answers: settled as sent; Try again is on again.
    fallbackAnswers = true;
    await until(() => c.state(ENV).unsure === false);
    expect(c.state(ENV).run).toMatchObject({ send: 'sent' });
    expect(c.state(ENV).run!.lines.at(-1)).toBe('Sent.');
    expect(chain.sent).toHaveLength(1);
    expect(press(c, 'contract-approve', { member: B, proposal: 0 })).toMatchObject({ ok: true });
    ({ q } = await question(c));
    expect(q.sign!.signedBy).toBe(B);
  });

  it('the unclear-send check: either provider knowing the hash or showing the effect is "Sent."; both saying no is "Not sent."', async () => {
    const pending = (o: Partial<PendingCheck> = {}): PendingCheck => ({ kind: 'contract-approve', env: ENV, hash: HASH_X, signer: B, publicKey: keys[1]!.getPublicKey().toString(), nonce: '2', sentAtMs: NOW, codeHash: codeHashOf(wasm), proposal: 0, member: B, ...o });
    const urls: string[] = [];
    const deps = (known: (url: string) => boolean | 'no-answer'): SignRunDeps => ({ readManifestText: () => MANIFEST, checkRpc: simCheck({ known, urls }) });
    // The effect on chain: the proposal (Propose), the member's vote (Approve), the live code (Execute).
    expect(await checkSend(pending({ kind: 'contract-propose', proposal: null, member: A, signer: A, publicKey: keys[0]!.getPublicKey().toString() }), deps(() => false))).toBe('absent');
    expect(new Set(urls)).toEqual(new Set([m.rpc, m.rpcFallback]));
    // No proposal to read the vote on: not settled.
    expect(await checkSend(pending(), deps(() => false))).toBe('unsure');
    expect(await runSigningStep('contract-propose', ENV, { member: A }, silent, { readManifestText: () => MANIFEST, extra: extra() })).toMatchObject({ send: 'sent', exit: 0 });
    expect(await checkSend(pending({ kind: 'contract-propose', proposal: null, member: A }), deps(() => false))).toBe('sent');
    expect(await checkSend(pending(), deps(() => false))).toBe('absent');
    // The key's nonce already at the send's (something with it landed), or not known: never "absent".
    expect(await checkSend(pending({ nonce: '1' }), deps(() => false))).toBe('unsure');
    expect(await checkSend(pending({ nonce: null, publicKey: null }), deps(() => false))).toBe('unsure');
    // No hash: only the effect can settle it.
    expect(await checkSend(pending({ hash: null }), deps(() => false))).toBe('unsure');
    expect(await checkSend(pending(), deps((u) => u === m.rpcFallback))).toBe('sent');
    expect(await checkSend(pending(), deps((u) => (u === m.rpc ? false : 'no-answer')))).toBe('unsure');
    chain.accounts.get(m.signer)!.codeHash = codeHashOf(wasm);
    expect(await checkSend(pending({ kind: 'contract-execute', signer: m.relayer, member: null, proposal: null }), deps(() => false))).toBe('sent');
    // A provider that says it is another chain counts for nothing.
    const mainnet = (url: string) => ({ ...simCheck({ known: () => true })(url), chainId: async () => 'mainnet' }) as CheckRpc;
    expect(await checkSend(pending(), { readManifestText: () => MANIFEST, checkRpc: mainnet })).toBe('unsure');
    // An env the gate refuses now is not looked at: never settled as absent.
    const mainnetManifest = JSON.stringify({ ...JSON.parse(MANIFEST), network: 'mainnet' });
    const looked: string[] = [];
    expect(await checkSend(pending(), { readManifestText: () => mainnetManifest, checkRpc: simCheck({ known: () => false, urls: looked }) })).toBe('unsure');
    expect(looked).toEqual([]);
  });

  it('"Not sent." is settled only after two absent looks, the last at least 90 s after the send', () => {
    const T = NOW;
    expect(settleLook(0, 'sent', T, T)).toEqual({ verdict: 'sent', absentLooks: 0 });
    expect(settleLook(0, 'absent', T + 200_000, T)).toEqual({ verdict: 'unsure', absentLooks: 1 });
    expect(settleLook(1, 'absent', T + SETTLE_NOT_SENT_MS - 1, T)).toEqual({ verdict: 'unsure', absentLooks: 2 });
    expect(settleLook(1, 'absent', T + SETTLE_NOT_SENT_MS, T)).toEqual({ verdict: 'not-sent', absentLooks: 2 });
    expect(settleLook(5, 'unsure', T + 500_000, T)).toEqual({ verdict: 'unsure', absentLooks: 0 });
  });

  it('a send still in flight: absent on both providers for 90 s before "Not sent."; the check is saved until then', async () => {
    let t = NOW;
    const { c } = controller({ now: () => t, signDeps: { extra: { ...extra(), rpc: landsUnclear({ lands: false }) }, checkRpc: simCheck({ known: () => false }) } });
    expect(press(c, 'contract-propose', { member: A })).toMatchObject({ ok: true });
    const { q } = await question(c);
    expect(answer(c, q.code, q.code!)).toEqual({ ok: true });
    await ended(c);
    expect(c.state(ENV)).toMatchObject({ unsure: true, run: { send: 'unsure' } });
    const file = join(lockDir, UNSURE_FILE);
    const saved = JSON.parse(readFileSync(file, 'utf8')) as PendingCheck;
    expect(saved).toEqual({ kind: 'contract-propose', env: ENV, hash: HASH_X, signer: A, publicKey: keys[0]!.getPublicKey().toString(), nonce: '2', sentAtMs: NOW, codeHash: codeHashOf(wasm), proposal: null, member: A });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    for (const f of secretFragments(keys)) expect(readFileSync(file, 'utf8')).not.toContain(f);
    // Many absent looks, but too soon after the send: still not sure.
    for (let i = 0; i < 20; i++) await tick();
    expect(c.state(ENV).unsure).toBe(true);
    expect(press(c, 'contract-propose', { member: A })).toEqual({ ok: false, status: 409, why: NOT_SURE });
    t += SETTLE_NOT_SENT_MS;
    await until(() => c.state(ENV).unsure === false);
    expect(c.state(ENV).run).toMatchObject({ send: 'not-sent' });
    expect(existsSync(file)).toBe(false);
    expect(chain.sent).toHaveLength(0);
  });

  it('a restart takes up a saved check: the buttons stay off until it is settled; an unreadable one keeps them off', async () => {
    const saved: PendingCheck = { kind: 'contract-approve', env: ENV, hash: HASH_X, signer: B, publicKey: keys[1]!.getPublicKey().toString(), nonce: '2', sentAtMs: NOW, codeHash: codeHashOf(wasm), proposal: 0, member: B };
    const file = join(lockDir, UNSURE_FILE);
    writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
    let look: 'sent' | 'unsure' = 'unsure';
    const looked: PendingCheck[] = [];
    const mk = (sign: boolean) => deployController({ sign, envs: () => [ENV], runningElsewhere: () => false, next: () => ({ resume: null, checks: false }), lockDir: () => lockDir, echo: () => undefined, signDeps: { readManifestText: () => MANIFEST }, checkDelaysMs: [5], checkSend: async (ch) => (looked.push(ch), look) });
    // Without --sign the file is not even read.
    expect(mk(false).state(ENV).unsure).toBe(false);
    expect(looked).toEqual([]);
    const c = mk(true);
    expect(c.state(ENV).unsure).toBe(true);
    expect(c.startSigning('contract-approve', { env: ENV, member: B, proposal: 0 }, c.state(ENV).token)).toEqual({ ok: false, status: 409, why: NOT_SURE });
    await until(() => looked.length >= 2);
    expect(looked[0]).toEqual(saved);
    look = 'sent';
    await until(() => c.state(ENV).unsure === false);
    expect(existsSync(file)).toBe(false);
    // A file that is not a saved check: off, and never looked at.
    writeFileSync(file, '{"kind":"contract-approve","hash":"nope"}', { mode: 0o600 });
    looked.length = 0;
    const d = mk(true);
    expect(d.state(ENV).unsure).toBe(true);
    expect(d.startSigning('contract-execute', { env: ENV }, d.state(ENV).token)).toEqual({ ok: false, status: 409, why: NOT_SURE });
    await tick();
    expect(looked).toEqual([]);
    d.interrupt();
  });

  it('the page shows a public key, never anything with a secret key\'s length', async () => {
    const { shownPublicKey } = await import('../src/contract-run.ts');
    const pub = keys[0]!.getPublicKey().toString();
    expect(shownPublicKey(pub)).toBe(pub);
    // An ed25519 secret key (64 bytes) where the public key should be: blanked.
    expect(shownPublicKey(keys[0]!.toString())).not.toContain(keys[0]!.toString().slice(8, 30));
    expect(shownPublicKey('ed25519:short')).toBe('ed25519:short');
  });

  it('a send error that names no transaction (before it was signed) is "Not sent."; one naming it is "Not sure yet"', async () => {
    expect(hashInError('Timed out waiting for transaction 9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin: it may or may not have landed')).toBe('9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin');
    expect(hashInError(`NEAR rejected transaction ${HASH_X}: InvalidNonce`)).toBe(HASH_X);
    // Only a real 32-byte base58 hash.
    expect(hashInError('NEAR rejected transaction abc123: InvalidNonce')).toBeNull();
    expect(hashInError('Transaction hash7 failed: boom')).toBeNull();
    expect(hashInError('Key ed25519:xyz is not an access key of a.testnet')).toBeNull();
    expect(hashInError('NEAR RPC HTTP 429')).toBeNull();
    const run = (rpc: () => UpgradeRpc) => runSigningStep('contract-propose', ENV, { member: A }, silent, { readManifestText: () => MANIFEST, extra: { ...extra(), rpc } });
    // A NearRpc that failed before signing (no onSigned): nothing was sent.
    expect(await run(landsUnclear({ signs: false, lands: false, nearLike: true, error: 'NEAR RPC HTTP 429' }))).toEqual({ exit: 1, send: 'not-sent', check: null });
    expect(chain.sent).toHaveLength(0);
  });

  it('a malformed answer after signing (an error naming no transaction) is "Not sure yet", never "Not sent."', async () => {
    const run = (rpc: () => UpgradeRpc) => runSigningStep('contract-propose', ENV, { member: A }, silent, { readManifestText: () => MANIFEST, extra: { ...extra(), rpc } });
    // NearRpc signed (onSigned), then its answer could not be read: the hash comes from onSigned.
    const typeError = "Cannot read properties of undefined (reading 'find')";
    const a = await run(landsUnclear({ lands: false, nearLike: true, error: typeError }));
    expect(a).toMatchObject({ send: 'unsure', check: { hash: HASH_X, nonce: '2', signer: A } });
    // An RPC that doesn't report signing, failing with no hash: not sure, with no hash (only the effect can settle it).
    const b = await run(landsUnclear({ signs: false, lands: false, error: typeError }));
    expect(b).toMatchObject({ send: 'unsure', check: { hash: null, nonce: null, publicKey: null } });
    // A NearRpc that signed but whose hash can't be read: signed is signed, still not sure.
    const c = await run(landsUnclear({ lands: false, nearLike: true, error: typeError, signedHash: 'not-a-hash' }));
    expect(c).toMatchObject({ send: 'unsure', check: { hash: null, nonce: '2' } });
    expect(chain.sent).toHaveLength(0);
  });

  it('a provider that turns into another chain between the start and the send: refused before signing', async () => {
    for (const which of [m.rpc, m.rpcFallback!]) {
      let flip = false;
      const rpc = (url: string) => ({ ...chain.rpc(), chainId: async () => (flip && url === which ? 'mainnet' : 'testnet') }) as unknown as UpgradeRpc;
      const lines: string[] = [];
      const out = await runSigningStep('contract-propose', ENV, { member: A }, { ...silent, log: (l) => lines.push(l), ask: async (_q, code) => ((flip = true), code) }, { readManifestText: () => MANIFEST, extra: { ...extra(), rpc } });
      expect(out, which).toMatchObject({ exit: 1, send: 'not-sent' });
      // The env's rpc is read again by the step's own judge after the answer, which refuses first; rpcFallback is not
      // (Propose reads one provider), so the console's check at the send is what refuses it.
      const why = which === m.rpc ? '(?:Sandbox envs only\\.|REFUSED after the question:)' : 'Sandbox envs only\\.';
      expect(lines.join('\n')).toMatch(new RegExp(`${why} ${which.replace(/[.]/gu, '\\.')} says it is "mainnet"`, 'u'));
      expect(chain.sent).toHaveLength(0);
    }
  });

  /** A stand-in step that shows `plan`, is answered, then sends `send` (each a plan) through the console's RPC. */
  function fakeStep(plan: Parameters<typeof actionsProblem>[0], send: Parameters<typeof actionsProblem>[0] = plan, signer = keys[1]!) {
    const got: { onPlan?: unknown; send?: unknown } = {};
    const step = (async (_argv: readonly string[], d: UpgradeDeps) => {
      const rpc = d.rpc!(m.rpc) as UpgradeRpc;
      try {
        d.onPlan!(Object.freeze({ step: 'approve' as const, tx: plan, code: `${ENV}-abcdef`, keyFile: 'x' }));
      } catch (e) {
        got.onPlan = e;
        return 1;
      }
      await d.ask!(`Type the code (${ENV}-abcdef) to send it: `);
      const { txActions } = await import('@hana-id/scripts/lib/tx-plan.ts');
      got.send = await rpc.sendTx({ accountId: send.signer, keyPair: signer }, send.receiver, txActions(send)).catch((e: Error) => e);
      return 0;
    }) as unknown as typeof contractPrepare;
    return { step, got };
  }
  it('the page is asked only the question that names the plan\'s code', async () => {
    const asked: string[] = [];
    const step = (async (_argv: readonly string[], d: UpgradeDeps) => {
      d.onPlan!(Object.freeze({ step: 'approve' as const, tx: vote(), code: `${ENV}-abcdef`, keyFile: 'x' }));
      const other = await d.ask!('Send it? [y/N] ');
      const right = await d.ask!(`Type the code (${ENV}-abcdef) to send it: `);
      return other === '' && right === `${ENV}-abcdef` ? 0 : 1;
    }) as unknown as typeof contractPrepare;
    const out = await runSigningStep('contract-approve', ENV, { member: B, proposal: 0 }, { ...silent, ask: async (q, c) => (asked.push(q), c) }, { readManifestText: () => MANIFEST, extra: extra(), approve: step });
    expect(out.exit).toBe(0);
    expect(asked).toEqual([`Type the code (${ENV}-abcdef) to send it: `]);
  });

  const vote = (o: { signer?: string; receiver?: string; args?: string; gas?: string; method?: string } = {}) => ({ signer: o.signer ?? B, publicKey: keys[1]!.getPublicKey().toString(), receiver: o.receiver ?? m.council!.dao, actions: [{ method: o.method ?? 'act_proposal', args: o.args ?? '{"id":0,"action":"VoteApprove"}', gas: o.gas ?? '200000000000000', deposit: '0' }] });

  it('a plan the gate refuses (a mainnet receiver) stops the step at the plan: never shown, never asked', async () => {
    const shown: unknown[] = [];
    const asked: string[] = [];
    const f = fakeStep(vote({ receiver: 'dao.sputnik-dao.near' }));
    const out = await runSigningStep('contract-approve', ENV, { member: B, proposal: 0 }, { ...silent, onPlan: (v) => shown.push(v), ask: async (q, c) => (asked.push(q), c) }, { readManifestText: () => MANIFEST, extra: extra(), approve: f.step });
    expect((f.got.onPlan as Error).message).toMatch(/^Sandbox envs only\. the transaction goes to dao\.sputnik-dao\.near/u);
    expect(shown).toEqual([]);
    expect(asked).toEqual([]);
    expect(out.send).toBe('not-sent');
  });

  it.each([
    ['other arguments (another proposal)', { args: '{"id":1,"action":"VoteApprove"}' }, /arguments are not the plan's/u],
    ['other gas', { gas: '300000000000000' }, /gas or deposit is not the plan's/u],
    ['another method', { method: 'add_proposal' }, /calls add_proposal, not the plan's act_proposal/u],
    ['another member signing', { signer: 'hana-id-council-c-dev1.testnet' }, /its signer or receiver/u],
  ])('the send is refused when it is not the plan shown: %s', async (_what, other, why) => {
    const send = vote(other);
    const f = fakeStep(vote(), send, send.signer === B ? keys[1]! : keys[2]!);
    const out = await runSigningStep('contract-approve', ENV, { member: B, proposal: 0 }, silent, { readManifestText: () => MANIFEST, extra: extra(), approve: f.step });
    expect((f.got.send as Error).constructor.name).toBe('NothingSent');
    expect((f.got.send as Error).message).toMatch(why);
    expect(out.send).toBe('not-sent');
    expect(chain.sent).toHaveLength(0);
  });

  it('a manifest with changes not committed is refused before the step', async () => {
    const lines: string[] = [];
    let ran = false;
    const out = await runSigningStep('contract-execute', ENV, {}, { ...silent, log: (l) => lines.push(l) }, { readManifestText: () => MANIFEST, committedManifest: () => MANIFEST.replace('"rpc"', '"rpc" ').trimEnd(), execute: async () => ((ran = true), 0), extra: extra() });
    expect(out.send).toBe('not-sent');
    expect(ran).toBe(false);
    expect(lines[0]).toBe(`REFUSED: envs/${ENV}.json has changes not committed (git diff envs/${ENV}.json): signing uses the committed manifest only`);
    const { c } = controller({ signDeps: { committedManifest: () => null } });
    expect(c.startSigning('contract-execute', { env: ENV }, c.state(ENV).token)).toEqual({ ok: false, status: 409, why: `envs/${ENV}.json is not committed (git show HEAD:envs/${ENV}.json): signing uses the committed manifest only` });
  });

  it('the library signs with the manifest text the gate checked, even when envs/<env>.json changes after the gate read it', async () => {
    // One file read by both the gate and (without the console's pass-through) the library: the gate's read gets the
    // checked text, every later read gets a mainnet copy.
    const mainnet = JSON.stringify({ ...JSON.parse(MANIFEST), network: 'mainnet' });
    const fileReads: string[] = [];
    const file = (env: string) => (fileReads.push(env), fileReads.length === 1 ? MANIFEST : mainnet);
    // A stand-in step: what the library would read as the manifest.
    let libRead: string | null | undefined;
    const propose: SignRunDeps['propose'] = async (_argv, d) => ((libRead = d!.readManifestText!(ENV)), 0);
    expect(await runSigningStep('contract-propose', ENV, { member: A }, silent, { readManifestText: file, extra: { ...extra(), readManifestText: file }, propose })).toMatchObject({ exit: 0 });
    expect(libRead).toBe(MANIFEST);
    expect(fileReads).toEqual([ENV]);
    // The library's own step over the simulated chain: it signs for the gated (testnet) text and sends once.
    fileReads.length = 0;
    expect(await runSigningStep('contract-propose', ENV, { member: A }, silent, { readManifestText: file, extra: { ...extra(), readManifestText: file } })).toMatchObject({ send: 'sent', exit: 0 });
    expect(fileReads).toEqual([ENV]);
    expect(chain.sent).toHaveLength(1);
  });

  it('the judge runs only on a press: reading the state, however often, never starts a step', async () => {
    const ran: string[] = [];
    const c = deployController({
      sign: true,
      envs: () => [ENV],
      runningElsewhere: () => false,
      next: () => ({ resume: null, checks: false }),
      lockDir: () => lockDir,
      echo: () => undefined,
      signRun: async (kind) => (ran.push(kind), { exit: 0, send: 'sent', check: null }),
      signDeps: { readManifestText: () => MANIFEST },
    });
    for (let i = 0; i < 50; i++) c.state(ENV);
    expect(ran).toEqual([]);
    expect(c.state(ENV)).toMatchObject({ sign: true, unsure: false, run: null });
  });

  it('the page names the env, a member from the manifest and a proposal number, nothing else', () => {
    const { c } = controller();
    for (const [kind, body, why] of [
      ['contract-propose', {}, 'send env, member only'],
      ['contract-propose', { member: 'someone.testnet' }, 'unknown council member'],
      ['contract-propose', { member: A, proposal: 1 }, 'send env, member only'],
      ['contract-approve', { member: B }, 'send env, member, proposal only'],
      ['contract-approve', { member: B, proposal: '0' }, 'unknown proposal'],
      ['contract-approve', { member: B, proposal: -1 }, 'unknown proposal'],
      ['contract-approve', { member: B, proposal: 1.5 }, 'unknown proposal'],
      ['contract-approve', { member: B, proposal: 2 ** 31 }, 'unknown proposal'],
      ['contract-approve', { member: m.relayer, proposal: 0 }, 'unknown council member'],
      ['contract-execute', { member: A }, 'send env only'],
      ['contract-execute', { wasm: '/tmp/x.wasm' }, 'send env only'],
    ] as const) expect(press(c, kind, body), `${kind} ${JSON.stringify(body)}`).toEqual({ ok: false, status: 400, why });
    expect(c.startSigning('contract-execute', { env: 'sandbox-other' }, c.state(ENV).token)).toEqual({ ok: false, status: 400, why: 'unknown env' });
    expect(c.startSigning('contract-execute', { env: ENV }, 'guess')).toEqual({ ok: false, status: 403, why: 'reload the page and try again' });
    expect(chain.sent).toHaveLength(0);
  });

  it('off while a step runs in a terminal: "A step is running in a terminal."', () => {
    const c = deployController({ sign: true, envs: () => [ENV], runningElsewhere: () => false, contractRunningElsewhere: () => true, next: () => ({ resume: null, checks: false }), lockDir: () => lockDir, echo: () => undefined, signDeps: { readManifestText: () => MANIFEST } });
    expect(c.startSigning('contract-execute', { env: ENV }, c.state(ENV).token)).toEqual({ ok: false, status: 409, why: 'A step is running in a terminal.' });
  });
});
