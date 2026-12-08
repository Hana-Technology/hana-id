// The local gate (scripts/verify.mjs, scripts/verify-hook.mjs, .githooks/pre-push; D413): which packages and jobs a
// change selects in each tier, against synthetic workspaces and this repo's own; that every CI job has its step with
// CI's commands; and the pre-push hook's branch filter and refusals, as functions and as the shell hook git runs, in
// temp git repositories.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testTempDir } from './temp.ts';

type Pkg = { name: string; dir: string; deps: string[] };
type Reads = Map<string, { code: Set<string>; test: Set<string> }>;
type Selection = { all: true; reason: string } | { all: false; names: string[]; reason: string };
type Cmd = { cmd: string; args: string[]; cwd: string; env: Record<string, string> };
type Stack = { browser: string; base: number; ports: number[] };
type Step = { id: string; title: string; phase: number; lane: string; run: Cmd[]; skip: string | null; stack?: Stack; after?: string[] };
type Result = { result: string; ms: number; start: number };
type Run = { done: Promise<{ ok: boolean; ms: number; failed?: string; cwd?: string }>; stop: () => void };
type Plan = { mode: string; selection: Selection; jobs: { rust: boolean; web: boolean; evm: boolean }; steps: Step[] };
type Mode = 'quick' | 'default' | 'full';
interface VerifyModule {
  VERIFY_FILES: string[];
  DOCS_PACKAGES: string[];
  workspaceGlobs(yaml: string): string[];
  workspacePackages(root?: string): Pkg[];
  ownerOf(file: string, pkgs: Pkg[]): Pkg | undefined;
  pathsNamed(file: string, text: string, ctx?: { rootFiles?: Set<string>; ownDirs?: Set<string> }): Set<string>;
  withoutComments(text: string): string;
  isTestFile(path: string): boolean;
  scanReads(pkgs: Pkg[], root?: string): Reads;
  selectPackages(files: string[] | null, pkgs: Pkg[], reads: Reads): Selection;
  changedFiles(base: string, cwd?: string): { files: string[] | null; reason: string };
  hasForge(): boolean;
  hasAnvil(): boolean;
  hasEvmDeps(root?: string): boolean;
  plan(o: { mode: Mode; files: string[] | null; pkgs: Pkg[]; reads: Reads; dirty?: boolean; cpus?: number; forge?: boolean; evmDeps?: boolean; anvil?: boolean; portBase?: number | (() => number); sandboxTests?: string[] }): Plan;
  parseArgs(argv: string[]): { mode: Mode; all: boolean; base: string; plan: boolean; json: boolean; files: string[] | null };
  summaryTable(rows: string[][]): string;
  summaryRows(steps: Step[], results: Map<string, Result>, failed: object | null, wallMs: number): string[][];
  lanes(steps: Step[], phase: number): [string, Step[]][];
  schedule(
    p: { steps: Step[] },
    deps?: { run?: (s: Step, logPath: string) => Run; log?: (line: string) => void; logDir?: string },
  ): Promise<{ results: Map<string, Result>; failed: { s: Step } | null; ms: number }>;
  fmt(ms: number): string;
  failureHint(stepId: string, log: string): string | null;
  SANDBOX_TEST_THREADS: number;
  SANDBOX_SOLO_BINARIES: string[];
  UNIT_CONCURRENCY: number;
  UNIT_LEAD: string;
  E2E_WORKERS_PER_CORE: number;
  e2eWorkers(cpus: number, stacks: number): number | null;
  sandboxBinaries(root?: string): string[];
  STACK_PORT_OFFSETS: readonly number[];
  STACK_SPAN: number;
  LANE_STRIDE: number;
  DEFAULT_PORT_BASE: number;
  BROWSER_BLOCKED_PORTS: readonly number[];
  PORT_BASE_SPACING: { default: number; full: number };
  BROWSERS: string[];
  checkoutPortBase(root?: string): number;
  runPortBase(value?: string, root?: string): number;
  browserLanes(base: number, browsers: string[]): Stack[];
  lanesSpan(lanes: Stack[]): string;
  descendants(pid: number, table?: string): number[];
  checkLanePorts(lanes: Stack[], deps?: { isListening?: (port: number) => Promise<boolean>; health?: (apiPort: number) => Promise<boolean> }): Promise<string | null>;
}
type Update = { localRef: string; localSha: string; remoteRef: string; remoteSha: string };
type Decision = { action: 'skip' | 'refuse' | 'run'; message: string; args?: string[] };
interface HookModule {
  CONFIG_KEY: string;
  parseUpdates(text: string): Update[];
  decide(updates: Update[], repo: { head: string; dirty: boolean; hasCommit: (sha: string) => boolean }): Decision;
}

const load = async <T>(file: string): Promise<T> => (await import(pathToFileURL(join(repoRoot, 'scripts', file)).href)) as T;
const V = await load<VerifyModule>('verify.mjs');
const H = await load<HookModule>('verify-hook.mjs');

const names = (s: Selection) => (s.all ? 'all' : s.names);

describe('arguments', () => {
  it('takes one tier, a base, --all, and --files / --json only with --plan', () => {
    expect(V.parseArgs([])).toMatchObject({ mode: 'default', all: false, base: 'origin/develop', plan: false });
    expect(V.parseArgs(['--quick', '--all'])).toMatchObject({ mode: 'quick', all: true });
    expect(V.parseArgs(['--full', '--base', 'abc'])).toMatchObject({ mode: 'full', base: 'abc' });
    expect(V.parseArgs(['--plan', '--json', '--files', 'a', '--b'])).toMatchObject({ plan: true, json: true, files: ['a', '--b'] });
    expect(() => V.parseArgs(['--quick', '--full'])).toThrow(/exclude/u);
    expect(() => V.parseArgs(['--files', 'a'])).toThrow(/only for --plan/u);
    expect(() => V.parseArgs(['--json'])).toThrow(/only for --plan/u);
    expect(() => V.parseArgs(['--base'])).toThrow(/needs a ref/u);
    expect(() => V.parseArgs(['--base', '--quick'])).toThrow(/needs a ref/u);
    expect(() => V.parseArgs(['--fast'])).toThrow(/unknown option/u);
  });
});

describe('the workspace', () => {
  it('reads the package globs of pnpm-workspace.yaml, comments and later keys aside', () => {
    expect(V.workspaceGlobs("packages:\n  - apps/*\n  # a note\n  - 'scripts'\n\n  - examples/*\nallowBuilds:\n  esbuild: true\n")).toEqual(['apps/*', 'scripts', 'examples/*']);
  });

  it("finds this repo's packages, the nested React 18 one included, with their workspace dependencies only", () => {
    const pkgs = V.workspacePackages();
    const by = new Map(pkgs.map((p) => [p.name, p]));
    expect(by.get('@hana-id/react-on-react18')?.dir).toBe('packages/react/react18');
    expect(by.get('@hana-id/example-identity-verify')?.dir).toBe('examples/identity-verify');
    expect(by.get('@hana-id/scripts')?.dir).toBe('scripts');
    expect(by.get('@hana-id/oidc')?.deps).toEqual(['@hana-id/jwks']);
    for (const p of pkgs) for (const d of p.deps) expect(by.has(d), `${p.name} -> ${d}`).toBe(true);
  });

  it('gives a path to the deepest package containing it', () => {
    const pkgs = V.workspacePackages();
    expect(V.ownerOf('packages/react/react18/test/a.test.tsx', pkgs)?.name).toBe('@hana-id/react-on-react18');
    expect(V.ownerOf('packages/react/src/index.ts', pkgs)?.name).toBe('@hana-id/react');
    expect(V.ownerOf('apps/api', pkgs)?.name).toBe('@hana-id/api');
    expect(V.ownerOf('apps/apix/a.ts', pkgs)).toBeUndefined();
    expect(V.ownerOf('docs/operations.md', pkgs)).toBeUndefined();
  });

  it('finds the paths a file names: ../ paths, repoRoot joins, root-relative strings and root Markdown names', () => {
    const text = [
      "import x from '../../../contracts/hana-signer/src/test_fixture.json';",
      "const a = here('../api/src/shims/secp256k1.ts');",
      "readFileSync(join(repoRoot, 'docs', 'decisions.md'));",
      "const runbooks = ['docs/operations.md', 'README.md', 'NOT-THERE.md'];",
      "include: ['scripts/test/**/*.test.ts'],",
      "const url = 'https://example.test/docs/x';",
    ].join('\n');
    const got = V.pathsNamed('apps/admin/test/x.test.ts', text, { rootFiles: new Set(['README.md']), ownDirs: new Set(['scripts', 'src']) });
    expect([...got].sort()).toEqual(['apps/admin/api/src/shims/secp256k1.ts', 'contracts/hana-signer/src/test_fixture.json', 'docs/decisions.md', 'docs/operations.md', 'README.md'].sort());
    // From the package dir itself (a vitest config), `../api` is the sibling app.
    expect([...V.pathsNamed('apps/admin/vitest.config.ts', "here('../api/src/x.ts')")]).toEqual(['apps/api/src/x.ts']);
  });

  it('ignores paths named in comments', () => {
    const text = "// see docs/operations.md\n/* docs/a.md */\n * docs/b.md\nconst x = 1; // docs/c.md\nconst y = 'docs/d.md';";
    expect([...V.pathsNamed('scripts/a.ts', V.withoutComments(text))]).toEqual(['docs/d.md']);
  });

  it('tells tests and test configs from code', () => {
    for (const f of ['test/a.test.ts', 'test-usage/db.ts', 'scripts/test/gen.test.ts', 'tests/login.spec.ts', 'vitest.config.ts', 'vitest.usage.config.ts', 'playwright.config.ts', 'src/stamped-deploy.test.ts']) {
      expect(V.isTestFile(f), f).toBe(true);
    }
    for (const f of ['src/index.ts', 'scripts/gen-wrangler.ts', 'package.json', 'tsconfig.json', 'src/testing.ts']) expect(V.isTestFile(f), f).toBe(false);
  });
});

describe('package selection (synthetic workspace)', () => {
  // base <- mid <- top (declared deps); builder's code names a path in mid (bundles it); tester's tests name base;
  // reader's tests name docs/guide.md; loner stands alone.
  const pkgs: Pkg[] = [
    { name: 'base', dir: 'packages/base', deps: [] },
    { name: 'mid', dir: 'packages/mid', deps: ['base'] },
    { name: 'top', dir: 'apps/top', deps: ['mid'] },
    { name: 'builder', dir: 'apps/builder', deps: [] },
    { name: 'after-builder', dir: 'apps/after-builder', deps: ['builder'] },
    { name: 'tester', dir: 'apps/tester', deps: [] },
    { name: 'after-tester', dir: 'apps/after-tester', deps: ['tester'] },
    { name: 'reader', dir: 'packages/reader', deps: [] },
    { name: 'loner', dir: 'packages/loner', deps: [] },
  ];
  const reads: Reads = new Map(pkgs.map((p) => [p.name, { code: new Set<string>(), test: new Set<string>() }]));
  reads.get('builder')!.code.add('packages/mid/src');
  reads.get('tester')!.test.add('packages/base/test/helpers.ts');
  reads.get('reader')!.test.add('docs/guide.md');
  reads.get('loner')!.test.add('docs');
  const sel = (...files: string[]) => names(V.selectPackages(files, pkgs, reads));

  it("a package's change: it, its dependents and code readers transitively, and its test readers (not theirs)", () => {
    expect(sel('packages/base/src/a.ts')).toEqual(['base', 'mid', 'top', 'builder', 'after-builder', 'tester']);
    expect(sel('packages/mid/src/a.ts')).toEqual(['mid', 'top', 'builder', 'after-builder']);
    expect(sel('apps/top/src/a.ts')).toEqual(['top']);
    expect(sel('apps/tester/test/a.test.ts')).toEqual(['tester', 'after-tester']);
  });

  it('a doc outside the packages: the packages that name it or a dir above it, nothing transitive', () => {
    expect(sel('docs/guide.md')).toEqual(['reader', 'loner']);
    expect(sel('docs/other.md')).toEqual(['loner']);
    expect(sel('README.md')).toEqual([]);
  });

  it('anything else outside the packages, and the CI and verify definitions, run every package', () => {
    for (const f of ['contracts/hana-signer/src/lib.rs', 'envs/sandbox-dev.json', 'pnpm-lock.yaml', 'package.json', '.gitleaks.toml', '.github/workflows/ci.yml', 'scripts/ci-changes.mjs', ...V.VERIFY_FILES]) {
      const s = V.selectPackages(['packages/loner/a.ts', f], pkgs, reads);
      expect(s.all, f).toBe(true);
    }
    expect(V.selectPackages(null, pkgs, reads).all).toBe(true);
  });

  it('no change: no package', () => {
    expect(sel()).toEqual([]);
  });
});

describe("package selection (this repo's workspace)", () => {
  const pkgs = V.workspacePackages();
  const reads = V.scanReads(pkgs);
  const sel = (...files: string[]) => V.selectPackages(files, pkgs, reads);
  const has = (s: Selection, n: string) => s.all || s.names.includes(n);

  it('a doc runs the suites that read it, not the whole workspace', () => {
    const ops = sel('docs/operations.md');
    expect(ops.all).toBe(false);
    for (const n of ['@hana-id/playbooks', '@hana-id/scripts']) expect(has(ops, n), n).toBe(true);
    expect(has(ops, '@hana-id/api')).toBe(false);
    const guide = sel('docs/integration.md');
    for (const n of ['@hana-id/core', '@hana-id/example-identity-verify']) expect(has(guide, n), n).toBe(true);
    // The playbooks doc is generated from @hana-id/playbooks; the admin Worker no longer names it (its security digest
    // pointed partners at it until D704), so a change to the doc alone doesn't run the admin's suites.
    expect(has(sel('docs/playbooks.md'), '@hana-id/playbooks')).toBe(true);
    expect(has(sel('docs/playbooks.md'), '@hana-id/admin')).toBe(false);
  });

  it('a leaf package runs with its readers only; @hana-id/react runs its React 18 suite too', () => {
    const leaf = sel('examples/identity-verify/src/verify.ts');
    expect(leaf.all).toBe(false);
    expect(has(leaf, '@hana-id/example-identity-verify')).toBe(true);
    for (const n of ['@hana-id/api', '@hana-id/web', '@hana-id/core', '@hana-id/admin']) expect(has(leaf, n), n).toBe(false);
    expect(has(sel('packages/react/src/index.ts'), '@hana-id/react-on-react18')).toBe(true);
  });

  it('the API reaches the admin suite (its vitest config bundles the API Worker) and the e2e suite', () => {
    for (const n of ['@hana-id/admin', '@hana-id/e2e', '@hana-id/api']) expect(has(sel('apps/api/src/index.ts'), n), n).toBe(true);
  });

  it('@hana-id/core reaches everything built on it', () => {
    const s = sel('packages/core/src/index.ts');
    for (const n of ['@hana-id/web', '@hana-id/react', '@hana-id/react-on-react18', '@hana-id/sodax', '@hana-id/console-core', '@hana-id/api']) expect(has(s, n), n).toBe(true);
  });

  it('contracts/ runs every package (the TS tests read its fixtures)', () => {
    expect(sel('contracts/hana-signer/src/test_fixture.json').all).toBe(true);
  });
});

describe('the plan', () => {
  const pkgs = V.workspacePackages();
  const reads = V.scanReads(pkgs);
  const plan = (mode: Mode, files: string[] | null, dirty = false, tools: { forge: boolean; evmDeps: boolean; anvil?: boolean } = { forge: true, evmDeps: true }) =>
    V.plan({ mode, files, pkgs, reads, dirty, cpus: 8, anvil: true, portBase: 4830, ...tools });
  const step = (p: Plan, id: string) => {
    const s = p.steps.find((x) => x.id === id);
    if (!s) throw new Error(`no step ${id}`);
    return s;
  };
  const ran = (p: Plan) => p.steps.filter((s) => !s.skip).map((s) => s.id);
  const line = (c: Cmd) => [c.cmd, ...c.args].join(' ');

  it('--quick: lockfile, gitleaks, typecheck, unit tests and docs checks, never the Rust, pack or browser jobs', () => {
    const p = plan('quick', ['packages/web/src/index.ts', 'contracts/hana-signer/src/lib.rs']);
    expect(ran(p)).toEqual(['install', 'secrets', 'typecheck', 'unit-api', 'unit', 'docs']);
    for (const id of ['contract', 'sandbox-build', 'evm', 'sandbox-e2e', 'sandbox-governance', 'sandbox', 'sandbox-rest', 'anvil', 'anvil-preview', 'pack', 'e2e']) expect(step(p, id).skip, id).toBe('not in --quick');
  });

  it('default: what CI runs on a PR, by CI’s rules (scripts/ci-changes.mjs)', () => {
    const web = plan('default', ['packages/web/src/index.ts']);
    expect(ran(web)).toEqual(['install', 'secrets', 'typecheck', 'unit-api', 'unit', 'docs', 'pack', 'e2e']);
    expect(step(web, 'e2e').run.map(line)).toEqual(['pnpm --filter @hana-id/e2e run e2e --forbid-only --project chromium']);
    // On the run's own base (HANA_E2E_PORT_BASE, else the checkout's), one stack.
    // Never a stack it didn't start (HANA_E2E_NO_REUSE: playwright.config.ts then doesn't reuse a listening server).
    expect(step(web, 'e2e').run[0]!.env).toEqual({ HANA_E2E_PORT_BASE: '4830', HANA_E2E_NO_REUSE: '1' });
    expect(step(web, 'e2e').title).toBe('Playwright (chromium)');
    expect(step(web, 'contract').skip).toBe('no Rust change');

    const rust = plan('default', ['contracts/hana-signer/src/lib.rs']);
    expect(ran(rust)).toEqual(['install', 'secrets', 'typecheck', 'contract', 'sandbox-build', 'unit-api', 'unit', 'docs', 'sandbox-e2e', 'sandbox-governance', 'sandbox', 'sandbox-rest']);
    expect(step(rust, 'pack').skip).toBe('no web change');

    // The demo guestbook is a contract too (D744): its change runs the contract and sandbox lanes.
    const guestbook = plan('default', ['contracts/hana-guestbook/src/lib.rs']);
    expect(ran(guestbook)).toEqual(ran(rust));
    // And the stamps contract (D796).
    expect(ran(plan('default', ['contracts/hana-stamps/src/lib.rs']))).toEqual(ran(rust));

    const both = plan('default', ['apps/api/src/gas.ts']);
    expect(ran(both)).toContain('contract');
    expect(ran(both)).toContain('e2e');

    const docs = plan('default', ['docs/operations.md']);
    expect(ran(docs)).toEqual(['install', 'secrets', 'typecheck', 'unit', 'docs']);
    // A doc the API's suite doesn't read: no lane of its own.
    expect(step(docs, 'unit').title).not.toContain('but');
    expect(step(docs, 'evm').skip).toBe('no EVM delegate change');
  });

  it('the EVM delegate (D841): its change runs forge and the artifacts check, not the Rust lanes', () => {
    const evm = plan('default', ['contracts/evm-delegate/src/HanaDelegateExecutor.sol']);
    // The anvil lane deploys the delegate's artifacts, so it runs too (D868).
    expect(ran(evm)).toEqual(['install', 'secrets', 'typecheck', 'evm', 'unit-api', 'unit', 'docs', 'anvil']);
    expect(step(evm, 'contract').skip).toBe('no Rust change');
    expect(step(evm, 'evm').run.map((c) => [c.cwd, line(c)])).toEqual([
      ['contracts/evm-delegate', 'forge fmt --check'],
      ['contracts/evm-delegate', 'forge test'],
      ['contracts/evm-delegate', 'node scripts/generate.mjs --check'],
    ]);
    // The lockfile pins its Solidity dependencies.
    expect(ran(plan('default', ['pnpm-lock.yaml']))).toContain('evm');
  });

  it('the EVM delegate skips, saying why, without Foundry or before its dependencies are installed', () => {
    const files = ['contracts/evm-delegate/src/HanaDelegateExecutor.sol'];
    expect(step(plan('default', files, false, { forge: false, evmDeps: true }), 'evm').skip).toMatch(/^Foundry not installed \(no `forge` on PATH/u);
    expect(step(plan('default', files, false, { forge: true, evmDeps: false }), 'evm').skip).toMatch(/Solidity dependencies are not installed \(run `corepack pnpm install`/u);
    expect(step(plan('full', null, false, { forge: false, evmDeps: false }), 'evm').skip).toMatch(/^Foundry not installed/u);
    expect(typeof V.hasForge()).toBe('boolean');
    expect(V.hasEvmDeps('/nonexistent')).toBe(false);
  });

  it('the EVM preview anvil lane (D976): a change to the engine or its fixtures runs it (anvil on PATH), required; anything else skips it, saying why', () => {
    for (const f of ['packages/core/src/evm-preview/source.ts', 'packages/core/test-anvil/evm-preview/engine.test.ts', 'packages/core/test-anvil/evm-preview/fixtures/src/Fixtures.sol', 'packages/core/vitest.anvil.config.ts', 'packages/core/src/known-tokens.ts', 'scripts/test/anvil.ts']) {
      const p = plan('default', [f], false, { forge: true, evmDeps: true, anvil: true });
      expect(ran(p), f).toContain('anvil-preview');
      expect(step(p, 'anvil-preview').run.map((c) => [line(c), c.env])).toEqual([['pnpm --filter @hana-id/core run test:anvil', { HANA_ANVIL_REQUIRED: '1' }]]);
    }
    expect(step(plan('default', ['packages/core/src/passkey/key.ts']), 'anvil-preview').skip).toBe('no EVM preview change');
    expect(step(plan('default', ['apps/api/src/evm/sponsor.ts']), 'anvil-preview').skip).toBe('no EVM preview change');
    expect(step(plan('default', ['docs/operations.md']), 'anvil-preview').skip).toBe('no EVM preview change');
    expect(step(plan('default', ['packages/core/src/evm-preview/view.ts'], false, { forge: true, evmDeps: true, anvil: false }), 'anvil-preview').skip).toMatch(/^anvil not installed/u);
    expect(step(plan('full', ['docs/operations.md'], false, { forge: true, evmDeps: true, anvil: true }), 'anvil-preview').skip).toBeNull();
  });

  it('the anvil lane (D868): a change to EVM sponsorship code runs it (anvil on PATH), required; anything else skips it, saying why', () => {
    for (const f of ['apps/api/src/evm/sponsor.ts', 'apps/api/src/evm-relayer.ts', 'packages/core/src/evm-sponsor/tx.ts', 'contracts/evm-delegate/artifacts/HanaDelegateExecutor.json', 'apps/api/test-anvil/lane.ts', 'apps/api/migrations/0022_evm_sponsor.sql', 'scripts/test/anvil.ts']) {
      const p = plan('default', [f]);
      expect(ran(p), f).toContain('anvil');
      expect(step(p, 'anvil').run.map((c) => [line(c), c.env])).toEqual([['pnpm --filter @hana-id/api run test:anvil', { HANA_ANVIL_REQUIRED: '1' }]]);
    }
    expect(step(plan('default', ['apps/api/src/gas.ts']), 'anvil').skip).toBe('no EVM sponsorship change');
    expect(step(plan('default', ['docs/operations.md']), 'anvil').skip).toBe('no EVM sponsorship change');
    expect(step(plan('default', ['apps/api/src/evm/sponsor.ts'], false, { forge: true, evmDeps: true, anvil: false }), 'anvil').skip).toMatch(/^anvil not installed \(no `anvil`\/`cast` on PATH/u);
    expect(step(plan('full', ['docs/operations.md'], false, { forge: true, evmDeps: true, anvil: true }), 'anvil').skip).toBeNull();
    expect(step(plan('full', null, false, { forge: true, evmDeps: true, anvil: false }), 'anvil').skip).toMatch(/^anvil not installed/u);
    expect(typeof V.hasAnvil()).toBe('boolean');
  });

  it('a change to the verify or CI definitions runs every job', () => {
    for (const f of ['scripts/verify.mjs', '.githooks/pre-push', '.github/workflows/ci.yml']) {
      const p = plan('default', [f]);
      expect(p.jobs, f).toEqual({ rust: true, web: true, evm: true });
      expect(p.selection.all, f).toBe(true);
    }
  });

  it('--full: every package and job whatever changed, Playwright on all three browsers', () => {
    const p = plan('full', ['docs/operations.md']);
    expect(ran(p)).toEqual(['install', 'secrets', 'typecheck', 'contract', 'reviewed-near', 'sandbox-build', 'evm', 'audit', 'unit-api', 'unit', 'docs', 'sandbox-e2e', 'sandbox-governance', 'sandbox', 'sandbox-rest', 'anvil', 'anvil-preview', 'pack', 'e2e', 'e2e-firefox', 'e2e-webkit']);
    expect(p.selection.all).toBe(true);
    // D885: the reviewed NEAR rebuild, in the contract lane after its builds, only in --full.
    expect(step(p, 'reviewed-near').run.map(line)).toEqual(['pnpm --filter @hana-id/scripts run reviewed-near-rebuild']);
    expect(step(plan('default', ['contracts/hana-stamps/src/lib.rs']), 'reviewed-near').skip).toBe('only in --full');
    expect(step(p, 'typecheck').run.map(line)).toEqual(['pnpm -r --workspace-concurrency=4 --reporter=append-only typecheck']);
    // A stack per browser (D942): every browser still runs, each on its own ports, LANE_STRIDE apart.
    expect(['e2e', 'e2e-firefox', 'e2e-webkit'].map((id) => [step(p, id).title, ...step(p, id).run.map((c) => `${c.env.HANA_E2E_PORT_BASE} ${line(c)}`)])).toEqual([
      ['Playwright (chromium)', '4830 pnpm --filter @hana-id/e2e run e2e --forbid-only --project chromium --workers=2'],
      ['Playwright (firefox)', '4890 pnpm --filter @hana-id/e2e run e2e --forbid-only --project firefox --workers=2'],
      ['Playwright (webkit)', '4950 pnpm --filter @hana-id/e2e run e2e --forbid-only --project webkit --workers=2'],
    ]);
    expect(p.steps.filter((s) => s.stack).map((s) => s.stack!.browser)).toEqual(V.BROWSERS);
    // Workers: the default tier's one stack keeps Playwright's own default; the three stacks share the cores.
    expect(V.e2eWorkers(16, 1)).toBeNull();
    expect(V.e2eWorkers(16, 3)).toBe(Math.floor(16 * V.E2E_WORKERS_PER_CORE / 3));
    expect(V.e2eWorkers(4, 3)).toBe(2);
  });

  it('cheapest first: lockfile; gitleaks + typecheck + the builds; unit + docs; sandbox lanes beside pack; then a stack per browser (D423, D942)', () => {
    const p = plan('full', null);
    expect(Object.fromEntries(p.steps.map((s) => [s.id, s.phase]))).toEqual({
      install: 0, secrets: 1, typecheck: 1, contract: 1, 'reviewed-near': 1, 'sandbox-build': 1, evm: 1, audit: 1, 'unit-api': 2, unit: 2, docs: 2,
      'sandbox-e2e': 3, 'sandbox-governance': 3, sandbox: 3, 'sandbox-rest': 3, anvil: 3, 'anvil-preview': 3, pack: 3, e2e: 3, 'e2e-firefox': 3, 'e2e-webkit': 3,
    });
    const laneIds = (ph: number) => V.lanes(p.steps, ph).map(([lane, steps]) => [lane, steps.map((s) => s.id)]);
    expect(laneIds(1)).toEqual([['secrets', ['secrets']], ['typecheck', ['typecheck']], ['contract', ['contract', 'reviewed-near']], ['sandbox-build', ['sandbox-build']], ['evm', ['evm']], ['audit', ['audit']]]);
    // The sandbox suite's lanes, the anvil lane, the pack check and a stack per browser, side by side; each browser
    // after the pack check (it rewrites @hana-id/web's generated envs and dist/ while a stack's build bundles them).
    expect(laneIds(3)).toEqual([
      ['sandbox-e2e', ['sandbox-e2e']], ['sandbox-governance', ['sandbox-governance']], ['sandbox', ['sandbox']], ['sandbox-rest', ['sandbox-rest']],
      ['anvil', ['anvil']], ['anvil-preview', ['anvil-preview']], ['pack', ['pack']], ['e2e', ['e2e']], ['e2e-firefox', ['e2e-firefox']], ['e2e-webkit', ['e2e-webkit']],
    ]);
    for (const id of ['e2e', 'e2e-firefox', 'e2e-webkit']) expect(step(p, id).after, id).toEqual(['pack']);
    expect(laneIds(4)).toEqual([]);
  });

  it('the unit tests share their phase with the docs checks only, in every tier (D140: PGlite and workerd time out under load)', () => {
    for (const p of [plan('full', null), plan('default', ['apps/api/src/gas.ts']), plan('quick', ['apps/api/src/gas.ts'])]) {
      const unit = step(p, 'unit');
      expect(p.steps.filter((s) => s.phase === unit.phase).map((s) => s.id).sort()).toEqual(['docs', 'unit', 'unit-api']);
    }
  });

  it('skipped steps leave their lane: a web-only change runs the pack check then Playwright alone in the last phase', () => {
    const web = plan('default', ['packages/web/src/index.ts']);
    expect(V.lanes(web.steps, 3).map(([lane, steps]) => [lane, steps.map((s) => s.id)])).toEqual([['pack', ['pack']], ['e2e', ['e2e']]]);
    expect(step(web, 'e2e').after).toEqual(['pack']);
    expect(V.lanes(plan('quick', null).steps, 3)).toEqual([]);
  });

  it(`sandbox e2e: built in phase 1, then its long binaries in lanes of their own, ${V.SANDBOX_TEST_THREADS} tests at a time each, the API's tests after the stamps tests`, () => {
    const p = plan('full', null);
    const T = `-- --test-threads=${V.SANDBOX_TEST_THREADS}`;
    expect(step(p, 'sandbox-build').run.map(line)).toEqual(['cargo test --locked --no-run']);
    expect(step(p, 'sandbox-e2e').run.map(line)).toEqual([`cargo test --locked --test e2e ${T}`]);
    expect(step(p, 'sandbox-governance').run.map(line)).toEqual([`cargo test --locked --test governance ${T}`]);
    // The API's tests read the stamps wasm the stamps tests build: one after the other in a lane.
    expect(step(p, 'sandbox').run.map(line)).toEqual([`cargo test --locked --test stamps ${T}`, 'pnpm --filter @hana-id/api run test:sandbox']);
    expect(step(p, 'sandbox').run[1]!.env).toEqual({ HANA_SANDBOX_REQUIRED: '1' });
    expect(step(p, 'sandbox-rest').run.map(line)).toEqual([`cargo test --locked --lib --bins --test email --test guestbook --test layouts ${T}`, 'cargo test --locked --doc']);
    for (const id of ['sandbox-build', 'sandbox-e2e', 'sandbox-governance', 'sandbox', 'sandbox-rest']) expect(step(p, id).run[0]!.cwd).toBe('contracts/integration-tests');
  });

  it('sandbox e2e without a working cargo: tests/*.rs and tests/*/main.rs, as Cargo discovers them', () => {
    const root = testTempDir('hana-verify-sandbox-');
    const tests = join(root, 'contracts/integration-tests/tests');
    mkdirSync(join(tests, 'big'), { recursive: true });
    mkdirSync(join(tests, 'common'));
    writeFileSync(join(tests, 'one.rs'), '');
    writeFileSync(join(tests, 'big', 'main.rs'), '');
    writeFileSync(join(tests, 'common', 'mod.rs'), '');
    expect(V.sandboxBinaries(root)).toEqual(['big', 'one']);
  });

  it("sandbox e2e: every target `cargo test` runs (CI's one command), exactly once across the lanes; a new tests/*.rs joins the last lane", () => {
    // What Cargo itself reports as the crate's targets (asked here, not through verify): every test target must be in
    // a lane, and the other kinds must be ones the lanes run (`--lib`, `--bins`).
    const meta = spawnSync('cargo', ['metadata', '--no-deps', '--offline', '--format-version', '1'], { cwd: join(repoRoot, 'contracts/integration-tests'), encoding: 'utf8' });
    const crate = join(repoRoot, 'contracts/integration-tests/tests');
    const cargoTargets: { kind: string[]; name: string }[] =
      meta.status === 0
        ? (JSON.parse(meta.stdout) as { packages: { targets: { kind: string[]; name: string }[] }[] }).packages.flatMap((p) => p.targets)
        : // No cargo here (a TypeScript-only machine): Cargo's auto-discovery, from the files.
          [{ kind: ['lib'], name: 'integration_tests' }, ...readdirSync(crate).filter((f) => f.endsWith('.rs') || existsSync(join(crate, f, 'main.rs'))).map((f) => ({ kind: ['test'], name: f.replace(/\.rs$/u, '') }))];
    const cargoTests = cargoTargets.filter((t) => t.kind.includes('test')).map((t) => t.name).sort();
    expect(cargoTests.length).toBeGreaterThan(0);
    expect(V.sandboxBinaries()).toEqual(cargoTests);
    expect(cargoTargets.flatMap((t) => t.kind).filter((k) => !['lib', 'bin', 'test'].includes(k))).toEqual([]);
    expect(V.SANDBOX_SOLO_BINARIES.every((b) => cargoTests.includes(b))).toBe(true);
    const targets = (sandboxTests: string[]) => {
      const p = V.plan({ mode: 'full', files: null, pkgs, reads, cpus: 8, forge: true, evmDeps: true, anvil: true, portBase: 4830, sandboxTests });
      const out: string[] = [];
      for (const s of p.steps.filter((x) => x.phase === 3 && x.id.startsWith('sandbox'))) {
        for (const c of s.run.filter((x) => x.cmd === 'cargo')) {
          const a = c.args;
          if (a.includes('--doc')) out.push('doc');
          if (a.includes('--lib')) out.push('lib');
          if (a.includes('--bins')) out.push('bins');
          a.forEach((x, i) => x === '--test' && out.push(`test ${a[i + 1]}`));
          if (!a.includes('--doc')) expect(a.slice(a.indexOf('--'))).toEqual(['--', `--test-threads=${V.SANDBOX_TEST_THREADS}`]);
        }
      }
      return out.sort();
    };
    expect(targets(cargoTests)).toEqual(['bins', 'doc', 'lib', ...cargoTests.map((b) => `test ${b}`)].sort());
    // The plan's default reads them the same way.
    expect(targets(V.sandboxBinaries())).toEqual(targets(cargoTests));
    expect(targets([...V.sandboxBinaries(), 'new_suite'])).toContain('test new_suite');
  });

  it('unit tests: the selected packages but the docs ones, 4 at a time, CI=true (vitest refuses a stray .only)', () => {
    const p = plan('quick', ['docs/operations.md']);
    const unit = step(p, 'unit').run;
    expect(unit).toHaveLength(1);
    expect(unit[0]!.env).toEqual({ CI: 'true' });
    expect(unit[0]!.args).toContain('--workspace-concurrency=4');
    expect(p.steps.some((s) => s.id === 'unit-api')).toBe(false);
    expect(unit[0]!.args).toContain('@hana-id/scripts');
    for (const d of V.DOCS_PACKAGES) expect(unit[0]!.args).not.toContain(d);
    expect(step(p, 'typecheck').run[0]!.args).toContain('@hana-id/playbooks');
    expect(step(p, 'docs').run.map(line)).toEqual([
      'pnpm --filter @hana-id/playbooks --filter @hana-id/example-identity-verify --reporter=append-only test',
      'pnpm --filter @hana-id/core exec vitest run test/integration-doc.test.ts',
    ]);
  });

  it(`unit tests: the API's suite first, in a lane of its own; the rest ${V.UNIT_CONCURRENCY - 1} at a time beside it (${V.UNIT_CONCURRENCY} packages in all, D140, D942)`, () => {
    const all = plan('full', null);
    expect(step(all, 'unit-api').run.map((c) => [line(c), c.env])).toEqual([[`pnpm --filter ${V.UNIT_LEAD} --reporter=append-only test`, { CI: 'true' }]]);
    expect(step(all, 'unit').run.map(line)).toEqual([`pnpm -r --filter !${V.UNIT_LEAD} --workspace-concurrency=${V.UNIT_CONCURRENCY - 1} --reporter=append-only test`]);
    expect(step(all, 'unit').title).toBe(`unit tests (all packages but ${V.UNIT_LEAD})`);
    // A selection with the API in it: the API alone, the rest by name without it, every one of them once.
    const some = plan('default', ['apps/api/src/gas.ts']);
    const rest = step(some, 'unit').run[0]!.args;
    expect(rest).not.toContain(V.UNIT_LEAD);
    expect(rest).toContain(`--workspace-concurrency=${V.UNIT_CONCURRENCY - 1}`);
    const named = rest.filter((a, i) => rest[i - 1] === '--filter');
    if (some.selection.all) throw new Error('a change to the API selects some packages, not all');
    expect([...named, V.UNIT_LEAD].sort()).toEqual(some.selection.names.filter((n) => !V.DOCS_PACKAGES.includes(n)).sort());
  });

  it('nothing changed: typecheck and unit tests skip; gitleaks and the docs checks still run', () => {
    const p = plan('default', []);
    expect(step(p, 'typecheck').skip).toBe('no package affected');
    expect(step(p, 'unit').skip).toBe('no package affected');
    expect(ran(p)).toEqual(['install', 'secrets', 'docs']);
  });

  it('gitleaks scans the history, and the uncommitted changes when the tree is dirty, then self-tests its rules', () => {
    expect(step(plan('quick', []), 'secrets').run.map(line)).toEqual([
      'gitleaks git --no-banner --redact --config .gitleaks.toml --exit-code 1 .',
      'node scripts/secret-scan-selftest.mjs gitleaks',
    ]);
    expect(step(plan('quick', [], true), 'secrets').run.map(line)).toEqual([
      'gitleaks git --no-banner --redact --config .gitleaks.toml --exit-code 1 .',
      'gitleaks git --pre-commit --no-banner --redact --config .gitleaks.toml --exit-code 1 .',
      'gitleaks git --pre-commit --staged --no-banner --redact --config .gitleaks.toml --exit-code 1 .',
      'node scripts/secret-scan-selftest.mjs gitleaks',
    ]);
  });
});

describe('.github/workflows/ci.yml: every job has its step, with the same commands', () => {
  const yml = readFileSync(join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');
  const jobs = [...yml.slice(yml.indexOf('\njobs:\n')).matchAll(/\n {2}([a-z0-9-]+):\n/gu)].map((m) => m[1]);
  const p = V.plan({ mode: 'full', files: null, pkgs: V.workspacePackages(), reads: V.scanReads(V.workspacePackages()), cpus: 8, portBase: 4830 });
  const cmds = (...ids: string[]) => p.steps.filter((s) => ids.includes(s.id)).flatMap((s) => s.run.map((c) => [c.cmd, ...c.args].join(' ')));

  it('knows every CI job (a new job needs a verify step, or a reason here)', () => {
    const covered: Record<string, string[]> = { audit: ['audit'], changes: [], secrets: ['secrets'], contract: ['contract'], evm: ['evm'], typescript: ['install', 'typecheck', 'unit', 'anvil', 'anvil-preview'], packages: ['pack'], playwright: ['e2e', 'e2e-firefox', 'e2e-webkit'], e2e: ['sandbox-build', 'sandbox-e2e', 'sandbox-governance', 'sandbox', 'sandbox-rest'] };
    expect(jobs.sort()).toEqual(Object.keys(covered).sort());
  });

  it("runs CI's commands", () => {
    expect(yml).toContain('gitleaks git --no-banner --redact --config .gitleaks.toml --exit-code 1 .');
    expect(cmds('secrets')).toContain('gitleaks git --no-banner --redact --config .gitleaks.toml --exit-code 1 .');
    expect(yml).toContain('node scripts/secret-scan-selftest.mjs ./gitleaks');
    expect(cmds('secrets')).toContain('node scripts/secret-scan-selftest.mjs gitleaks');
    for (const c of ['cargo test --locked', 'cargo near build non-reproducible-wasm', `cargo test --locked -- --test-threads=${V.SANDBOX_TEST_THREADS}`, 'pnpm run pack:check', 'pnpm -r typecheck', 'pnpm -r test', 'pnpm install --frozen-lockfile']) {
      expect(yml, c).toContain(`run: ${c}`);
    }
    expect(cmds('contract')).toEqual(['cargo test --locked', 'cargo near build non-reproducible-wasm', 'cargo test --locked', 'cargo near build non-reproducible-wasm', 'cargo test --locked', 'cargo near build non-reproducible-wasm']);
    // CI's e2e job runs both, the second required (HANA_SANDBOX_REQUIRED, D857); verify runs the same targets in lanes
    // (the plan's test above: each target once, at the same thread count) and the same API command, last.
    expect(cmds('sandbox').at(-1)).toBe('pnpm --filter @hana-id/api run test:sandbox');
    expect(yml).toContain('run: pnpm --filter @hana-id/api run test:sandbox');
    expect(yml).toContain("HANA_SANDBOX_REQUIRED: '1'");
    // The anvil lane (D868) in the TypeScript job, which has Foundry: required there, as verify runs it.
    expect(cmds('anvil')).toEqual(['pnpm --filter @hana-id/api run test:anvil']);
    expect(yml).toContain('run: pnpm --filter @hana-id/api run test:anvil');
    expect(yml).toContain("HANA_ANVIL_REQUIRED: '1'");
    // The EVM preview's anvil lane (D976), in the same job, required as well.
    expect(cmds('anvil-preview')).toEqual(['pnpm --filter @hana-id/core run test:anvil']);
    expect(yml).toContain('run: pnpm --filter @hana-id/core run test:anvil');
    // The EVM delegate job (D841, D857): the same three commands, in its directory.
    expect(cmds('evm')).toEqual(['forge fmt --check', 'forge test', 'node scripts/generate.mjs --check']);
    for (const c of cmds('evm')) expect(yml, c).toContain(`run: ${c}`);
    expect(yml).toContain(`working-directory: ${p.steps.find((s) => s.id === 'evm')!.run[0]!.cwd}`);
    // Foundry at the version the delegate's README documents, the release tarball checksum-verified, in both jobs.
    const foundry = /Foundry (\d+\.\d+\.\d+)/u.exec(readFileSync(join(repoRoot, 'contracts', 'evm-delegate', 'README.md'), 'utf8'))?.[1];
    expect(foundry).toBeDefined();
    expect(yml.split(`FOUNDRY_VERSION: ${foundry}\n`)).toHaveLength(3);
    expect(yml.match(/FOUNDRY_SHA256: [0-9a-f]{64}\n/gu)).toHaveLength(2);
    expect(yml).not.toContain('foundry-toolchain');
    // Playwright with --forbid-only, as verify's e2e step.
    expect(cmds('e2e')[0]).toContain('--forbid-only');
    expect(yml).toContain('pnpm run e2e --forbid-only');
    expect(cmds('pack')).toEqual(['pnpm run pack:check']);
    expect(p.steps.find((s) => s.id === 'contract')!.run.map((c) => c.cwd)).toEqual(['contracts/hana-signer', 'contracts/hana-signer', 'contracts/hana-guestbook', 'contracts/hana-guestbook', 'contracts/hana-stamps', 'contracts/hana-stamps']);
    // CI's contract job runs every crate too (D744, D796).
    expect(yml).toContain('working-directory: contracts/hana-guestbook');
    expect(yml).toContain('working-directory: contracts/hana-stamps');
    expect(p.steps.find((s) => s.id === 'sandbox')!.run[0]!.cwd).toBe('contracts/integration-tests');
  });
});

describe("the Playwright stacks' ports (D942)", () => {
  it("knows the stack's ports, its default base and the browsers' bad ports as apps/e2e does", async () => {
    const ports = (await import(pathToFileURL(join(repoRoot, 'apps/e2e/src/ports.ts')).href)) as { portsFrom(b: number): Record<string, number>; DEFAULT_PORT_BASE: number; BROWSER_BLOCKED_PORTS: ReadonlySet<number> };
    expect([...V.STACK_PORT_OFFSETS]).toEqual(Object.values(ports.portsFrom(0)).sort((a, b) => a - b));
    expect(V.STACK_SPAN).toBe(51);
    expect(V.DEFAULT_PORT_BASE).toBe(ports.DEFAULT_PORT_BASE);
    expect([...V.BROWSER_BLOCKED_PORTS]).toEqual([...ports.BROWSER_BLOCKED_PORTS]);
  });

  it("picks a checkout's default base as apps/e2e/src/checkout-port.ts does: 4410 in the main checkout, a hashed one in a worktree", async () => {
    const cp = (await import(pathToFileURL(join(repoRoot, 'apps/e2e/src/checkout-port.ts')).href)) as { checkoutPortBase(root: string, linked?: boolean): number };
    const dir = testTempDir('hana-verify-ports-');
    const main = join(dir, 'main');
    mkdirSync(join(main, '.git'), { recursive: true });
    expect(V.checkoutPortBase(main)).toBe(4410);
    for (let i = 0; i < 12; i++) {
      const linked = join(dir, `wt-${i}`);
      mkdirSync(linked);
      writeFileSync(join(linked, '.git'), 'gitdir: elsewhere\n');
      expect(V.checkoutPortBase(linked), linked).toBe(cp.checkoutPortBase(linked, true));
    }
    expect(V.checkoutPortBase(repoRoot)).toBe(cp.checkoutPortBase(repoRoot));
  });

  it('takes HANA_E2E_PORT_BASE when set, refusing what the stack refuses', () => {
    expect(V.runPortBase('4830')).toBe(4830);
    expect(V.runPortBase(' 5430 ')).toBe(5430);
    expect(V.runPortBase('', repoRoot)).toBe(V.checkoutPortBase(repoRoot));
    // With no argument it reads HANA_E2E_PORT_BASE (unset: the checkout's).
    const env = process.env.HANA_E2E_PORT_BASE;
    expect(V.runPortBase()).toBe(env?.trim() ? Number(env) : V.checkoutPortBase());
    for (const bad of ['abc', '1000', '65500', '4830.5', '-4830']) expect(() => V.runPortBase(bad), bad).toThrow(/HANA_E2E_PORT_BASE must be an integer/u);
  });

  it('puts each browser on its own stack, LANE_STRIDE apart, never sharing a port', () => {
    const lanes = V.browserLanes(4830, V.BROWSERS);
    expect(lanes.map((l) => [l.browser, l.base])).toEqual([['chromium', 4830], ['firefox', 4890], ['webkit', 4950]]);
    expect(V.LANE_STRIDE).toBeGreaterThanOrEqual(V.STACK_SPAN);
    const all = lanes.flatMap((l) => l.ports);
    expect(new Set(all).size).toBe(all.length);
    expect(lanes[0]!.ports).toEqual(V.STACK_PORT_OFFSETS.map((o) => 4830 + o));
    expect(V.lanesSpan(lanes)).toBe('4830 … 5000');
    // The default tier: Chromium alone, on the base itself.
    expect(V.browserLanes(4830, ['chromium']).map((l) => l.base)).toEqual([4830]);
  });

  it('refuses a base whose stacks would land on a port browsers refuse, or past 65535, naming the stack', () => {
    // 4950: Firefox's stack on 5010 would put its EVM RPC on 5060 (SIP).
    expect(() => V.browserLanes(4950, V.BROWSERS)).toThrow(/firefox's stack \(base 5010\) would use port 5060/u);
    expect(() => V.browserLanes(4950, ['chromium'])).not.toThrow();
    expect(() => V.browserLanes(65_400, V.BROWSERS)).toThrow(/past 65535/u);
  });

  it('two runs side by side never meet when their bases are PORT_BASE_SPACING apart', () => {
    const full = V.LANE_STRIDE * (V.BROWSERS.length - 1) + V.STACK_SPAN;
    expect(V.PORT_BASE_SPACING.full).toBeGreaterThanOrEqual(full);
    expect(V.PORT_BASE_SPACING.default).toBeGreaterThanOrEqual(V.STACK_SPAN);
    const a = V.browserLanes(5430, V.BROWSERS).flatMap((l) => l.ports);
    const b = V.browserLanes(5430 + V.PORT_BASE_SPACING.full, V.BROWSERS).flatMap((l) => l.ports);
    expect(a.filter((p) => b.includes(p))).toEqual([]);
    // 100 apart (the habit before D942) is enough for the default tier, not for two --full runs.
    const c = V.browserLanes(5130, V.BROWSERS).flatMap((l) => l.ports);
    const d = V.browserLanes(5230, V.BROWSERS).flatMap((l) => l.ports);
    expect(c.some((p) => d.includes(p))).toBe(true);
    expect(V.browserLanes(5130, ['chromium'])[0]!.ports.some((p) => V.browserLanes(5230, ['chromium'])[0]!.ports.includes(p))).toBe(false);
  });

  it('checks before the run that every port of every stack is free', async () => {
    const lanes = V.browserLanes(4830, V.BROWSERS);
    expect(await V.checkLanePorts(lanes, { isListening: async () => false, health: async () => false })).toBeNull();
    // A stack already up on Firefox's own base (one a stopped run left behind): refused too, saying what it is.
    const upOn4890 = (p: number) => p >= 4890 && p <= 4940;
    const left = await V.checkLanePorts(lanes, { isListening: async (p) => upOn4890(p), health: async (api) => api === 4920 });
    expect(left).toMatch(/firefox's stack \(base 4890 … 4940\): ports 4890, .* in use \(an e2e stack is up on base 4890: stop it/u);
    // Another run's stack on an overlapping base (here 4910 … 4960): an error at once, naming the ports and the way out.
    const other = new Set(V.STACK_PORT_OFFSETS.map((o) => 4910 + o));
    const err = await V.checkLanePorts(lanes, { isListening: async (p) => other.has(p), health: async () => false });
    expect(err).toMatch(/firefox's stack \(base 4890 … 4940\): ports 4910, 4911, 4920, 4921, 4930, 4931, 4940 in use/u);
    expect(err).toMatch(/webkit's stack \(base 4950 … 5000\): ports 4950, 4951, 4952, 4953, 4960/u);
    expect(err).toContain('4830 … 5000');
    expect(err).toContain(`at least ${V.PORT_BASE_SPACING.full} apart`);
    expect(err).not.toContain('chromium');
  });

  it('finds every descendant of a process, also those in another process group (a stopped step leaves none behind)', () => {
    const table = ['  1     0', ' 10     1', ' 11    10', ' 12    11', ' 13    10', ' 20     1', ' 21    20'].join('\n');
    expect(V.descendants(10, table).sort((a, b) => a - b)).toEqual([11, 12, 13]);
    expect(V.descendants(12, table)).toEqual([]);
  });

  it('sees a real listener on a stack port', async () => {
    const { createServer } = await import('node:net');
    const server = createServer();
    const port = await new Promise<number>((res) => server.listen(0, '127.0.0.1', () => res((server.address() as { port: number }).port)));
    const lane = { browser: 'chromium', base: port, ports: [port] };
    try {
      expect(await V.checkLanePorts([lane], { health: async () => false })).toMatch(new RegExp(`port ${port} in use`, 'u'));
    } finally {
      await new Promise((res) => server.close(res));
    }
    expect(await V.checkLanePorts([lane], { health: async () => false })).toBeNull();
  });
});

describe('the summary', () => {
  it('formats durations and lines up the table', () => {
    expect(V.fmt(1234)).toBe('1.2s');
    expect(V.fmt(125_000)).toBe('2m05s');
    expect(V.summaryTable([['typecheck (all packages)', 'pass', '+2.0s', '17.0s'], ['e2e', 'skip: no web change', '', '']]).split('\n')).toEqual([
      'step                      result               start  duration',
      '------------------------  -------------------  -----  --------',
      'typecheck (all packages)  pass                 +2.0s  17.0s',
      'e2e                       skip: no web change',
    ]);
  });

  it("rows: each step's result, start and duration, steps not reached, the wall-clock total and the steps added up", () => {
    const st = (id: string, skip: string | null = null): Step => ({ id, title: id, phase: 0, lane: id, run: [], skip });
    const results = new Map<string, Result>([
      ['a', { result: 'pass', ms: 60_000, start: 0 }],
      ['b', { result: 'FAIL', ms: 30_000, start: 1_000 }],
    ]);
    expect(V.summaryRows([st('a'), st('b'), st('c'), st('d', 'no web change')], results, {}, 61_000)).toEqual([
      ['a', 'pass', '+0.0s', '1m00s'],
      ['b', 'FAIL', '+1.0s', '30.0s'],
      ['c', 'not run', '', ''],
      ['d', 'skip: no web change', '', ''],
      ['total (wall clock)', 'FAIL', '', '1m01s'],
      ['steps added up', '', '', '1m30s'],
    ]);
    expect(V.summaryRows([st('a')], new Map([['a', { result: 'pass', ms: 1_000, start: 0 }]]), null, 1_200).at(-2)).toEqual(['total (wall clock)', 'pass', '', '1.2s']);
  });
});

describe('a hint for a known failure', () => {
  // The last lines of the sandbox lane's log when near-workspaces' build script could not download near-sandbox.
  const downloadFailed = [
    '   Compiling near-jsonrpc-client v0.22.0',
    'error: failed to run custom build command for `near-workspaces v0.23.0`',
    '',
    'Caused by:',
    "  process didn't exit successfully: `…/build-script-build` (exit status: 101)",
    '  --- stdout',
    '  cargo:rerun-if-env-changed=NEAR_SANDBOX_BIN_PATH',
    '  --- stderr',
    "  thread 'main' panicked at build.rs:7:39:",
    '  Could not install sandbox: DownloadError("timeout")',
  ].join('\n');

  it('the sandbox lane, failing at the near-sandbox download: reuse a binary with NEAR_SANDBOX_BIN_PATH', () => {
    const hint = V.failureHint('sandbox', downloadFailed);
    expect(hint).toMatch(/^hint: .*NEAR_SANDBOX_BIN_PATH/u);
    expect(hint).toContain('docs/operations.md');
    expect(hint?.split('\n')).toHaveLength(1);
  });

  it('nothing for a failing sandbox test, or for another step', () => {
    expect(V.failureHint('sandbox', "test guestbook_meta_tx ... FAILED\nthread 'guestbook_meta_tx' panicked at tests/guestbook.rs:90:5")).toBeNull();
    expect(V.failureHint('contract', downloadFailed)).toBeNull();
    expect(V.failureHint('sandbox', '')).toBeNull();
  });
});

describe('the run: phases in order, lanes side by side, a lane one step at a time, stopping at the first failure', () => {
  // On fake timers (setTimeout, setInterval and Date together): on real ones a loaded machine reordered the steps'
  // ends and fired a 10 ms timer less than 10 ms after the Date.now() read before it (libuv times a timer from the
  // loop's cached time), so these tests depended on the machine's load. Now every step ends at its exact time.
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  /** Runs the schedule to its end on the fake clock (2 s: past every fake step, well short of the 60 s heartbeat). */
  const scheduled = async (...args: Parameters<VerifyModule['schedule']>) => {
    const out = V.schedule(...args);
    await vi.advanceTimersByTimeAsync(2_000);
    return out;
  };
  const st = (id: string, phase: number, lane = id, skip: string | null = null): Step => ({ id, title: `step ${id}`, phase, lane, run: [], skip });
  /** A stand-in for runStep: step `id` takes `ms[id]` ms (default 5) and fails when listed in `fail`; stop() ends it
   * at once, failed, as a killed command does. Records the start, end and stop events in order. */
  function fake(ms: Record<string, number>, fail: string[] = []) {
    const events: string[] = [];
    const run = (s: Step): Run => {
      events.push(`start ${s.id}`);
      let finish: (ok: boolean) => void = () => {};
      const done = new Promise<{ ok: boolean; ms: number }>((res) => {
        const t = setTimeout(() => finish(!fail.includes(s.id)), ms[s.id] ?? 5);
        finish = (ok) => {
          clearTimeout(t);
          finish = () => {};
          events.push(`end ${s.id}`);
          res({ ok, ms: ms[s.id] ?? 5 });
        };
      });
      return {
        done,
        stop: () => {
          events.push(`stop ${s.id}`);
          finish(false);
        },
      };
    };
    return { events, run };
  }
  const steps = [st('install', 0), st('unit', 1), st('docs', 1), st('sandbox', 2), st('pack', 2, 'web'), st('e2e', 2, 'web'), st('skipped', 2, 'web', 'not here')];
  // Never written (the fake runner ignores it), but a run's own directory, not the shared temp dir's fixed names.
  const quiet = { log: () => {}, logDir: testTempDir('hana-verify-test-') };

  it('runs the lanes of a phase side by side and a lane in order; the next phase waits for every lane', async () => {
    const f = fake({ sandbox: 80, pack: 10, e2e: 10 });
    const out = await scheduled({ steps }, { ...quiet, run: f.run });
    expect(out.failed).toBeNull();
    // The first two phases, then the third phase's two lanes starting together; the web lane's two 10 ms steps run one
    // after the other while the 80 ms sandbox runs beside them, and the phase ends with it.
    expect(f.events).toEqual(['start install', 'end install', 'start unit', 'start docs', 'end unit', 'end docs', 'start sandbox', 'start pack', 'end pack', 'start e2e', 'end e2e', 'end sandbox']);
    expect([...out.results.keys()].sort()).toEqual(['docs', 'e2e', 'install', 'pack', 'sandbox', 'unit']);
    for (const r of out.results.values()) expect(r.result).toBe('pass');
    expect(Object.fromEntries([...out.results].map(([id, r]) => [id, r.start]))).toEqual({ install: 0, unit: 5, docs: 5, sandbox: 10, pack: 10, e2e: 20 });
    expect(out.ms).toBe(90);
  });

  it('a failure stops the running siblings, starts nothing after it in their lanes, and runs no later phase', async () => {
    const f = fake({ sandbox: 5, pack: 1_000 }, ['sandbox']);
    const out = await scheduled({ steps: [...steps, st('later', 3)] }, { ...quiet, run: f.run });
    expect(out.failed?.s.id).toBe('sandbox');
    expect(f.events.slice(-3)).toEqual(['end sandbox', 'stop pack', 'end pack']);
    expect(out.results.get('sandbox')!.result).toBe('FAIL');
    expect(out.results.get('pack')!.result).toBe('stopped');
    expect(out.results.has('e2e')).toBe(false);
    expect(out.results.has('later')).toBe(false);
  });

  it('a step that waits on another lane\'s step (`after`) starts when it ends, beside the rest of its phase', async () => {
    const f = fake({ sandbox: 80, pack: 10, e2e: 10, firefox: 10 });
    const withAfter = [st('install', 0), st('sandbox', 1), st('pack', 1), { ...st('e2e', 1, 'e2e'), after: ['pack'] }, { ...st('firefox', 1, 'firefox'), after: ['pack'] }];
    const out = await scheduled({ steps: withAfter }, { ...quiet, run: f.run });
    expect(out.failed).toBeNull();
    expect(f.events).toEqual(['start install', 'end install', 'start sandbox', 'start pack', 'end pack', 'start e2e', 'start firefox', 'end e2e', 'end firefox', 'end sandbox']);
    expect(out.results.get('e2e')!.start).toBe(15);
    // A skipped step is no wait.
    const g = fake({ e2e: 10 });
    await scheduled({ steps: [st('pack', 0, 'pack', 'no web change'), { ...st('e2e', 0), after: ['pack'] }] }, { ...quiet, run: g.run });
    expect(g.events).toEqual(['start e2e', 'end e2e']);
  });

  it('a failure while a step waits on another lane: the waiting step never starts', async () => {
    const f = fake({ sandbox: 5, pack: 1_000 }, ['sandbox']);
    const out = await scheduled({ steps: [st('sandbox', 0), st('pack', 0), { ...st('e2e', 0, 'e2e'), after: ['pack'] }] }, { ...quiet, run: f.run });
    expect(out.failed?.s.id).toBe('sandbox');
    expect(f.events).toEqual(['start sandbox', 'start pack', 'end sandbox', 'stop pack', 'end pack']);
    expect(out.results.has('e2e')).toBe(false);
  });

  it('a failure in an early phase starts nothing after it', async () => {
    const f = fake({ docs: 1_000 }, ['unit']);
    const out = await scheduled({ steps }, { ...quiet, run: f.run });
    expect(out.failed?.s.id).toBe('unit');
    expect(f.events.filter((e) => e.startsWith('start'))).toEqual(['start install', 'start unit', 'start docs']);
    expect(out.results.get('docs')!.result).toBe('stopped');
  });
});

describe('the root scripts', () => {
  it('pnpm verify and pnpm verify:install-hook run the scripts; pnpm install points git at .githooks', () => {
    const scripts = (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
    expect(scripts.verify).toBe('node scripts/verify.mjs');
    expect(scripts['verify:install-hook']).toBe('node scripts/verify-hook.mjs install');
    expect(scripts.prepare).toBe('git config core.hooksPath .githooks');
  });
});

// ---------------------------------------------------------------------------------------------------------------

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const Z = '0'.repeat(40);
const up = (remoteRef: string, localSha = A, remoteSha = B, localRef = 'refs/heads/x'): Update => ({ localRef, localSha, remoteRef, remoteSha });
const clean = { head: A, dirty: false, hasCommit: (s: string) => s === B };

describe('the pre-push decision', () => {
  it('parses the ref lines git writes on stdin', () => {
    expect(H.parseUpdates(`refs/heads/develop ${A} refs/heads/develop ${B}\n\nrefs/tags/v1 ${C} refs/tags/v1 ${Z}\n`)).toEqual([
      { localRef: 'refs/heads/develop', localSha: A, remoteRef: 'refs/heads/develop', remoteSha: B },
      { localRef: 'refs/tags/v1', localSha: C, remoteRef: 'refs/tags/v1', remoteSha: Z },
    ]);
  });

  it('feature branches, tags, and deleting a branch push unchecked', () => {
    expect(H.decide([up('refs/heads/feat/x')], clean).action).toBe('skip');
    expect(H.decide([up('refs/tags/v1.0.0')], clean).action).toBe('skip');
    expect(H.decide([up('refs/heads/develop', Z)], clean).action).toBe('skip');
    expect(H.decide([up('refs/heads/developer')], clean).action).toBe('skip');
    expect(H.decide([], clean).action).toBe('skip');
    // A feature branch's checks don't depend on the working tree.
    expect(H.decide([up('refs/heads/feat/x', C)], { ...clean, dirty: true }).action).toBe('skip');
  });

  it('develop: --quick from the tip it replaces; everything when that tip is unknown here or the branch is new', () => {
    expect(H.decide([up('refs/heads/develop')], clean)).toMatchObject({ action: 'run', args: ['--quick', '--base', B] });
    expect(H.decide([up('refs/heads/develop', A, C)], clean)).toMatchObject({ action: 'run', args: ['--quick', '--all'] });
    expect(H.decide([up('refs/heads/develop', A, Z)], clean)).toMatchObject({ action: 'run', args: ['--quick', '--all'] });
  });

  it('main: --quick on every package (CI ran everything on main)', () => {
    expect(H.decide([up('refs/heads/main')], clean)).toMatchObject({ action: 'run', args: ['--quick', '--all'] });
    expect(H.decide([up('refs/heads/develop'), up('refs/heads/main')], clean)).toMatchObject({ action: 'run', args: ['--quick', '--all'] });
  });

  it('a feature branch pushed with develop: develop is checked', () => {
    expect(H.decide([up('refs/heads/feat/x', C), up('refs/heads/develop')], clean)).toMatchObject({ action: 'run', args: ['--quick', '--base', B] });
  });

  it('refuses what it cannot check: a commit other than HEAD, a dirty tree, two commits at once', () => {
    expect(H.decide([up('refs/heads/develop', C)], clean)).toMatchObject({ action: 'refuse', message: expect.stringMatching(/not the checked-out HEAD/u) });
    expect(H.decide([up('refs/heads/develop')], { ...clean, dirty: true })).toMatchObject({ action: 'refuse', message: expect.stringMatching(/uncommitted/u) });
    expect(H.decide([up('refs/heads/develop'), up('refs/heads/main', C)], clean)).toMatchObject({ action: 'refuse', message: expect.stringMatching(/one at a time/u) });
  });

  it('never offers a way around it', () => {
    const src = readFileSync(join(repoRoot, 'scripts', 'verify-hook.mjs'), 'utf8') + readFileSync(join(repoRoot, '.githooks', 'pre-push'), 'utf8');
    expect(src).not.toMatch(/--no-verify|process\.env\.(?!PATH)[A-Z_]*SKIP/u);
    for (const d of [H.decide([up('refs/heads/develop', C)], clean), H.decide([up('refs/heads/develop')], { ...clean, dirty: true })]) expect(d.message).not.toMatch(/no-verify/u);
  });
});

describe('the pre-push hook in a git repository', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };
  /** A repo with the real hook and hook script, and a stand-in scripts/verify.mjs that records its arguments and
   * exits with the code in verify-exit (the real one would run the whole gate). */
  function repo() {
    dir = mkdtempSync(join(tmpdir(), 'hana-verify-hook-'));
    git('init', '-q', '-b', 'develop');
    mkdirSync(join(dir, 'scripts'));
    mkdirSync(join(dir, '.githooks'));
    copyFileSync(join(repoRoot, 'scripts', 'verify-hook.mjs'), join(dir, 'scripts', 'verify-hook.mjs'));
    copyFileSync(join(repoRoot, '.githooks', 'pre-push'), join(dir, '.githooks', 'pre-push'));
    chmodSync(join(dir, '.githooks', 'pre-push'), 0o755);
    writeFileSync(
      join(dir, 'scripts', 'verify.mjs'),
      "import { readFileSync, writeFileSync } from 'node:fs';\nwriteFileSync(new URL('../verify-args', import.meta.url), JSON.stringify(process.argv.slice(2)));\nprocess.exit(Number(readFileSync(new URL('../verify-exit', import.meta.url), 'utf8')));\n",
    );
    writeFileSync(join(dir, '.gitignore'), 'verify-args\nverify-exit\n');
    writeFileSync(join(dir, 'verify-exit'), '0');
    git('add', '-A');
    git('commit', '-q', '-m', 'one');
    const first = git('rev-parse', 'HEAD');
    writeFileSync(join(dir, 'a.txt'), 'a\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'two');
    return { first, head: git('rev-parse', 'HEAD') };
  }
  const hook = (stdin: string) => spawnSync('sh', ['.githooks/pre-push', 'origin', 'https://example.test/r.git'], { cwd: dir, input: stdin, encoding: 'utf8' });
  const argsSeen = () => {
    try {
      return JSON.parse(readFileSync(join(dir, 'verify-args'), 'utf8')) as string[];
    } catch {
      return null;
    }
  };

  it('does nothing until turned on with verify:install-hook, then gates develop', () => {
    const { first, head } = repo();
    const line = `refs/heads/develop ${head} refs/heads/develop ${first}\n`;
    expect(hook(line).status).toBe(0);
    expect(argsSeen()).toBeNull();

    const on = spawnSync(process.execPath, ['scripts/verify-hook.mjs', 'install'], { cwd: dir, encoding: 'utf8' });
    expect(on.status, on.stderr).toBe(0);
    expect(git('config', '--bool', H.CONFIG_KEY)).toBe('true');
    expect(git('config', 'core.hooksPath')).toBe('.githooks');
    expect(spawnSync(process.execPath, ['scripts/verify-hook.mjs', 'install', '--status'], { cwd: dir, encoding: 'utf8' }).stdout).toMatch(/pre-push verify: on/u);

    const r = hook(line);
    expect(r.status, r.stderr).toBe(0);
    expect(argsSeen()).toEqual(['--quick', '--base', first]);
    expect(r.stderr).toMatch(/verify passed/u);

    const off = spawnSync(process.execPath, ['scripts/verify-hook.mjs', 'install', '--uninstall'], { cwd: dir, encoding: 'utf8' });
    expect(off.status).toBe(0);
    rmSync(join(dir, 'verify-args'));
    expect(hook(line).status).toBe(0);
    expect(argsSeen()).toBeNull();
  });

  it('stops the push when verify fails', () => {
    const { first, head } = repo();
    git('config', '--bool', H.CONFIG_KEY, 'true');
    writeFileSync(join(dir, 'verify-exit'), '1');
    const r = hook(`refs/heads/develop ${head} refs/heads/develop ${first}\n`);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/verify failed, so the push was stopped/u);
  });

  it('feature branches push without running verify', () => {
    const { first, head } = repo();
    git('config', '--bool', H.CONFIG_KEY, 'true');
    const r = hook(`refs/heads/feat/x ${head} refs/heads/feat/x ${first}\n`);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
    expect(argsSeen()).toBeNull();
  });

  it('refuses a dirty tree and a commit other than HEAD without running verify', () => {
    const { first, head } = repo();
    git('config', '--bool', H.CONFIG_KEY, 'true');
    let r = hook(`refs/heads/develop ${first} refs/heads/develop ${Z}\n`);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/not the checked-out HEAD/u);
    writeFileSync(join(dir, 'b.txt'), 'untracked\n');
    r = hook(`refs/heads/main ${head} refs/heads/main ${first}\n`);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/uncommitted or untracked/u);
    expect(argsSeen()).toBeNull();
  });
});

describe('changed files', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };

  it('from the merge base with the base ref, with the working tree and untracked files; everything without a base', () => {
    dir = mkdtempSync(join(tmpdir(), 'hana-verify-diff-'));
    git('init', '-q', '-b', 'develop');
    writeFileSync(join(dir, 'a.md'), '1\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'a');
    git('checkout', '-q', '-b', 'feat');
    writeFileSync(join(dir, 'b.ts'), '1\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'b');
    git('checkout', '-q', 'develop');
    writeFileSync(join(dir, 'later.ts'), '1\n'); // develop moved on: not part of the branch's change
    git('add', '-A');
    git('commit', '-q', '-m', 'later');
    git('checkout', '-q', 'feat');
    writeFileSync(join(dir, 'a.md'), '2\n');
    writeFileSync(join(dir, 'new.ts'), '1\n');
    expect(V.changedFiles('develop', dir).files).toEqual(['a.md', 'b.ts', 'new.ts']);
    expect(V.changedFiles('origin/nope', dir)).toMatchObject({ files: null, reason: expect.stringMatching(/everything runs/u) });
  });
});
