// Build and Check (contract:prepare, contract:verify) from the console: runs of its one slot with the deploy's token,
// lock and record rules, through the lib's own steps (against the simulated chain: no network, no cargo, no key), with
// no question answered and nothing sent; Stop at any time, which ends the build's process group.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnv, type Manifest, manifestPath } from '@hana-id/env';
import { contractVerify, recordFile, type UpgradeDeps, verifiedFile } from '@hana-id/scripts/lib/contract-upgrade.ts';
import type { GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import { CARGO_NEAR_VERSION } from '@hana-id/scripts/lib/deploy-run.ts';
import { codeHashOf } from '@hana-id/scripts/lib/near.ts';
import type { Recorder, RunEvent } from '@hana-id/scripts/lib/run-record.ts';
import { councilPolicy, readPin } from '@hana-id/scripts/lib/sputnik.ts';
import { SimChain } from '@hana-id/scripts/test/sim-chain.ts';
import { fcEntry, fullEntry, NEAR, NOW, tempRoots } from '@hana-id/scripts/test/sim-fixtures.ts';
import { fakeSignerWasm } from '@hana-id/scripts/test/wasm-fixture.ts';
import type { Stamp } from '@hana-id/scripts/verify-stamp.mjs';
import { beforeEach, describe, expect, it } from 'vitest';
import { renderDeploy } from '../public/render.js';
import { type ContractKind, type ContractRunContext, NO_SEND, READ_METHODS, RPC_TIMEOUT_MS, STOPPED, consoleRpc, runContractStep, spawnCargo, stoppableRpc } from '../src/contract-run.ts';
import { LOCK_FILE, deployController } from '../src/deploy.ts';
import { tempDir } from './temp.ts';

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
  readManifestText: () => MANIFEST,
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
