// The local gate (scripts/verify.mjs, scripts/verify-hook.mjs, .githooks/pre-push; D413): which packages and jobs a
// change selects in each tier, against synthetic workspaces and this repo's own; that every CI job has its step with
// CI's commands; and the pre-push hook's branch filter and refusals, as functions and as the shell hook git runs, in
// temp git repositories.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withoutGitRepoEnv } from './git-env.ts';
import { testTempDir } from './temp.ts';

type Pkg = { name: string; dir: string; deps: string[] };
type Reads = Map<string, { code: Set<string>; test: Set<string>; run?: Set<string> }>;
type Selection = { all: true; reason: string } | { all: false; names: string[]; reason: string };
type Cmd = { cmd: string; args: string[]; cwd: string; env: Record<string, string>; retry?: 'vitest' | 'playwright' | 'cargo' };
type Stack = { browser: string; base: number; ports: number[] };
/** Runs `fn` after `ms`; answers how to cancel it (stopTree's grace timer, D942). */
type After = (fn: () => void, ms: number) => () => void;
type Step = { id: string; title: string; phase: number; lane: string; run: Cmd[]; skip: string | null; stack?: Stack; after?: string[] };
type StepOut = { ok: boolean; ms: number; failed?: string; cwd?: string; flaky?: string[]; failures?: string[]; neverRetried?: string[]; named?: boolean; unread?: boolean; evidence?: string | null };
type Result = { result: string; ms: number; start: number; flaky?: string[]; carried?: boolean; startedAt?: string; finishedAt?: string; evidence?: string | null; out?: StepOut };
type Failure = { s: Step; log: string; out: StepOut };
type Run = { done: Promise<StepOut>; stop: (o?: { now?: boolean }) => void };
type FailureRecord = { step: string; title: string; run: string; tests: string[]; log: string | null; evidence: string | null; refuses: string | null };
type Plan = { mode: string; selection: Selection; jobs: { rust: boolean; web: boolean; e2e: boolean; evm: boolean }; steps: Step[]; workers: number | null; testWorkers: number | null };
type CarriedPart = { fingerprint: string; startedAt: string; finishedAt: string; run: string; flaky: string[] };
type State = { head: string; tree: string; clean: boolean; dir: string };
type Mode = 'quick' | 'default' | 'full';
interface VerifyModule {
  VERIFY_FILES: string[];
  PASSKEY_DIFF: { cases: number; seed: number; file: string; crate: string; rustTest: string };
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
  plan(o: { mode: Mode; files: string[] | null; pkgs: Pkg[]; reads: Reads; dirty?: boolean; cpus?: number; forge?: boolean; evmDeps?: boolean; anvil?: boolean; portBase?: number | (() => number); sandboxTests?: string[]; load?: number; workers?: number | null; testWorkers?: number | null }): Plan;
  parseArgs(argv: string[]): { mode: Mode; all: boolean; base: string; plan: boolean; json: boolean; files: string[] | null; resume: boolean };
  summaryTable(rows: string[][]): string;
  summaryRows(steps: Step[], results: Map<string, Result>, failed: object | null, wallMs: number): string[][];
  lanes(steps: Step[], phase: number): [string, Step[]][];
  schedule(
    p: { steps: Step[] },
    deps?: {
      run?: (s: Step, logPath: string) => Run;
      log?: (line: string) => void;
      logDir?: string;
      carried?: Map<string, { finishedAt: string; flaky?: string[] }>;
      onPass?: (s: Step, part: { startedAt: string; finishedAt: string; flaky: string[] }) => void;
    },
  ): Promise<{ results: Map<string, Result>; failed: { s: Step } | null; failures: Failure[]; stopped: Failure[]; ms: number }>;
  LATE_LIMIT_MS: number;
  runStep(s: Step, logPath: string, o?: { grace?: number; after?: After }): Run;
  retryEnv(c: Cmd, logPath: string, k: number): Record<string, string>;
  failedPackages(output: string): string[];
  unnamedPackages(packages: string[], failed: string[]): string[];
  FAILURES_LISTED: number;
  failingLines(output: string): string[];
  failureList(failures: Failure[], read?: (path: string) => string, stopped?: Failure[]): string | null;
  failedTail(text: string, lines?: number): string;
  vitestResults(text: string, isRace?: (file: string, test: string) => boolean): { flaky: string[]; failed: string[]; neverRetried: string[]; races: string[] };
  playwrightFlaky(report: unknown): string[];
  playwrightResults(report: unknown): { flaky: string[]; failed: string[]; neverRetried: string[]; attachments: string[]; problem: string | null };
  keepEvidence(paths: string[], dir: string): number;
  failureRecords(steps: Step[], results: Map<string, Result>, o: { run: string; logDir: string }): FailureRecord[];
  passKeeper(o: {
    before: State;
    parts: { steps: Record<string, CarriedPart>; failures: FailureRecord[] } | null;
    fingerprints: Map<string, string>;
    runId: string;
    state?: () => State | null;
    save?: (parts: object) => void;
    read?: () => { failures: FailureRecord[] } | null;
    log?: (line: string) => void;
  }): { readonly parts: { steps: Record<string, CarriedPart>; failures: FailureRecord[] } | null; onPass(s: Step, part: { startedAt: string; finishedAt: string; flaky: string[] }): void; finish(records: FailureRecord[], o?: { passedAlone?: boolean; skipped?: string[] }): void };
  inheritedEnv(env?: Record<string, string | undefined>): Record<string, string | undefined>;
  playwrightLogResults(text: string | null): { flaky: string[]; failed: string[]; neverRetried: string[]; attachments: string[] } | null;
  stopTree(pid: number, o?: { grace?: number; kill?: (pid: number, signal: string) => void; list?: (pid: number) => number[]; after?: After }): { finish(): void };
  STOP_GRACE_MS: number;
  PLAYWRIGHT_REPORTERS: string;
  cargoFailures(output: string): { target: string[]; names: string[] }[] | null;
  cargoRerun(c: Cmd, failure: { target: string[]; names: string[] }): Cmd;
  cargoRerunPassed(output: string, n: number): boolean;
  passResult(flaky: string[]): string;
  flakyReport(steps: Step[], results: Map<string, Result>): string | null;
  stepFingerprint(s: Step): string;
  toolFingerprint(o?: { root?: string; version?: (cmd: string, args: string[], cwd: string) => string }): string;
  settingsFingerprint(o?: { env?: Record<string, string | undefined>; fileHash?: (path: string) => string }): { hash: string; names: string[] };
  FINGERPRINT_ENV_IGNORED: readonly string[];
  FINGERPRINT_ENV_IGNORED_PREFIXES: readonly string[];
  FINGERPRINT_FILES: readonly string[];
  TOOL_VERSIONS: readonly { cmd: string; args: string[]; crates?: boolean }[];
  prepareParts(o: {
    mode: string;
    resume: boolean;
    before: State | null;
    checkout: string;
    tools: () => string;
    settings: () => { hash: string; names: string[] };
    steps: Step[];
    now: number;
    read?: (dir: string, tree: string) => unknown;
  }): { parts: { steps: Record<string, CarriedPart>; tools: string; settings: string; checkout: string; tree: string; failures: FailureRecord[] } | null; carried: Map<string, CarriedPart>; fingerprints: Map<string, string>; notes: string[] };
  partsOf(steps: Step[], results: Map<string, Result>, carried: Map<string, CarriedPart>, runId: string): { run: string; startedAt: string; finishedAt: string; flaky: string[] }[];
  execute(p: { mode: string; steps: Step[] }, before: State | null, o: { resume: boolean; rerun: boolean; locked: boolean }, deps?: { state?: () => State | null; tools?: () => string }): Promise<number>;
  fmt(ms: number): string;
  failureHint(stepId: string, log: string): string | null;
  NEAR_SANDBOX: { crate: string; version: string; sha256: Record<string, string> };
  sandboxTmp(home?: string): string;
  ensureSandboxTmp(dir?: string, o?: { uid?: number }): string;
  sandboxCachePath(version?: string, home?: string): string;
  sandboxCopies(checkout: string, version?: string): string[];
  sandboxBinary(o?: { env?: Record<string, string | undefined>; platform?: string; cache?: string; checkouts?: () => string[]; hash?: (path: string) => string }):
    | { ok: true; path: string; how: string }
    | { ok: false; message: string };
  SANDBOX_TEST_THREADS: number;
  SANDBOX_SOLO_BINARIES: string[];
  UNIT_CONCURRENCY: number;
  UNIT_LEAD: string;
  E2E_WORKERS_PER_CORE: number;
  e2eWorkers(cpus: number, stacks: number, load?: number, override?: number | null): number | null;
  loadShare(cpus: number, load: number): number;
  parseWorkers(value: string | undefined): number | null;
  E2E_MIN_WORKERS: number;
  unitWorkers(cpus: number, load?: number, override?: number | null): number;
  UNIT_MIN_WORKERS: number;
  UNIT_WORKERS_PER_CORE: number;
  WORKERS_ENV: string;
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
  AUTO_PORT_BASE_TRIES: number;
  EPHEMERAL_PORTS_FROM: number;
  portBaseSet(value: string | undefined): boolean;
  nextPortBases(start: number, browsers: string[], o: { spacing: number; tries?: number }): number[];
  resolvePortBase(o: { value?: string; start: number; browsers: string[]; mode: string; locked?: boolean; check?: (lanes: Stack[]) => Promise<string | null>; health?: (apiPort: number) => Promise<boolean>; tries?: number }): Promise<{ base: number; note: string | null } | { error: string }>;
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
// Every module a test reads is loaded here, while the file is collected, never inside a test: a module load in a test
// waits on vitest's main process (it transforms the file), which every worker shares. The only two tests here that
// loaded a module did, and took 6 ms alone but went past 5 s under `pnpm verify` at load averages of 30 to 180
// (2026-12-09).
const PW = (await import(pathToFileURL(join(repoRoot, 'scripts', 'playwright-tests.mjs')).href)) as {
  attemptRecord(test: unknown, result: unknown, rootDir: string): Record<string, unknown>;
  default: new () => { onBegin(c: { rootDir: string }): void; onTestEnd(t: unknown, r: unknown): void; onEnd(r: { status: string }): void };
};
const ports = (await import(pathToFileURL(join(repoRoot, 'apps/e2e/src/ports.ts')).href)) as { portsFrom(b: number): Record<string, number>; DEFAULT_PORT_BASE: number; BROWSER_BLOCKED_PORTS: ReadonlySet<number> };
const cp = (await import(pathToFileURL(join(repoRoot, 'apps/e2e/src/checkout-port.ts')).href)) as { checkoutPortBase(root: string, linked?: boolean): number };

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

  it('--resume only with --full (D985)', () => {
    expect(V.parseArgs(['--full', '--resume'])).toMatchObject({ mode: 'full', resume: true });
    expect(V.parseArgs(['--full'])).toMatchObject({ resume: false });
    expect(() => V.parseArgs(['--resume'])).toThrow(/--resume is only for --full/u);
    expect(() => V.parseArgs(['--quick', '--resume'])).toThrow(/--resume is only for --full/u);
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
    // A change to a package's tests runs that package only: nothing imports a test.
    expect(sel('apps/tester/test/a.test.ts')).toEqual(['tester']);
    expect(sel('packages/base/test/a.test.ts')).toEqual(['base']);
    // A test file another package's tests name runs that package too.
    expect(sel('packages/base/test/helpers.ts')).toEqual(['base', 'tester']);
  });

  it("a path a package's script names reaches that path only, not the package it is in", () => {
    const withRun = new Map([...reads].map(([n, r]) => [n, { ...r, run: new Set<string>() }]));
    withRun.get('top')!.run.add('packages/loner/build.ts');
    const s = (...files: string[]) => names(V.selectPackages(files, pkgs, withRun));
    expect(s('packages/loner/build.ts')).toEqual(['top', 'loner']);
    expect(s('packages/loner/other.ts')).toEqual(['loner']);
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
    // Not the packages built on nothing it touches; the ones with a test that walks the whole checkout run (below).
    for (const n of ['@hana-id/admin', '@hana-id/react', '@hana-id/sodax', '@hana-id/demo']) expect(has(leaf, n), n).toBe(false);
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

  // The first plan reads every file of the checkout (what reaches the Playwright stack) and keeps it for the others:
  // done here, so it doesn't count against the first test's limit.
  beforeAll(() => {
    plan('quick', ['packages/web/src/index.ts']);
  }, 60_000);

  it('--quick: lockfile, gitleaks, typecheck, unit tests and docs checks, never the Rust, pack or browser jobs', () => {
    const p = plan('quick', ['packages/web/src/index.ts', 'contracts/hana-signer/src/lib.rs']);
    expect(ran(p)).toEqual(['install', 'secrets', 'conflicts', 'typecheck', 'unit-api', 'unit', 'docs']);
    for (const id of ['contract', 'sandbox-build', 'evm', 'sandbox-e2e', 'sandbox-governance', 'sandbox', 'sandbox-rest', 'anvil', 'anvil-preview', 'pack', 'e2e']) expect(step(p, id).skip, id).toBe('not in --quick');
  });

  it('default: what CI runs on a PR, by CI’s rules (scripts/ci-changes.mjs)', () => {
    const web = plan('default', ['packages/web/src/index.ts']);
    expect(ran(web)).toEqual(['install', 'secrets', 'conflicts', 'typecheck', 'unit-api', 'unit', 'docs', 'pack', 'e2e']);
    expect(step(web, 'e2e').run.map(line)).toEqual(['pnpm --filter @hana-id/e2e run e2e --forbid-only --project chromium --retries=1 --reporter=list,json,../../scripts/playwright-tests.mjs']);
    // On the run's own base (HANA_E2E_PORT_BASE, else the checkout's), one stack.
    // Never a stack it didn't start (HANA_E2E_NO_REUSE: playwright.config.ts then doesn't reuse a listening server).
    expect(step(web, 'e2e').run[0]!.env).toEqual({ HANA_E2E_PORT_BASE: '4830', HANA_E2E_NO_REUSE: '1' });
    expect(step(web, 'e2e').title).toBe('Playwright (chromium)');
    expect(step(web, 'contract').skip).toBe('no Rust change');

    const rust = plan('default', ['contracts/hana-signer/src/lib.rs']);
    expect(ran(rust)).toEqual(['install', 'secrets', 'conflicts', 'typecheck', 'contract', 'sandbox-build', 'unit-api', 'unit', 'docs', 'sandbox-e2e', 'sandbox-governance', 'sandbox', 'sandbox-rest']);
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
    expect(ran(docs)).toEqual(['install', 'secrets', 'conflicts', 'typecheck', 'unit', 'docs']);
    // A doc the API's suite doesn't read: no lane of its own.
    expect(step(docs, 'unit').title).not.toContain('but');
    expect(step(docs, 'evm').skip).toBe('no EVM delegate change');
  });

  it('the EVM delegate (D841): its change runs forge and the artifacts check, not the Rust lanes', () => {
    const evm = plan('default', ['contracts/evm-delegate/src/HanaDelegateExecutor.sol']);
    // The anvil lane deploys the delegate's artifacts, so it runs too (D868).
    expect(ran(evm)).toEqual(['install', 'secrets', 'conflicts', 'typecheck', 'evm', 'unit-api', 'unit', 'docs', 'anvil']);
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
      expect(step(p, 'anvil-preview').run.map((c) => [line(c), c.env])).toEqual([['pnpm --filter @hana-id/core run test:anvil', { HANA_ANVIL_REQUIRED: '1', HANA_TEST_RETRY: '1' }]]);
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
      expect(step(p, 'anvil').run.map((c) => [line(c), c.env])).toEqual([['pnpm --filter @hana-id/api run test:anvil', { HANA_ANVIL_REQUIRED: '1', HANA_TEST_RETRY: '1' }]]);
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
      expect(p.jobs, f).toEqual({ rust: true, web: true, e2e: true, evm: true });
      expect(p.selection.all, f).toBe(true);
    }
  });

  it('--full: every package and job whatever changed, Playwright on all three browsers', () => {
    const p = plan('full', ['docs/operations.md']);
    expect(ran(p)).toEqual(['install', 'secrets', 'conflicts', 'typecheck', 'contract', 'reviewed-near', 'passkey-diff', 'sandbox-build', 'evm', 'audit', 'unit-api', 'unit', 'docs', 'sandbox-e2e', 'sandbox-governance', 'sandbox', 'sandbox-rest', 'anvil', 'anvil-preview', 'pack', 'e2e', 'e2e-firefox', 'e2e-webkit']);
    expect(p.selection.all).toBe(true);
    // D885: the reviewed NEAR rebuild, in the contract lane after its builds, only in --full.
    expect(step(p, 'reviewed-near').run.map(line)).toEqual(['pnpm --filter @hana-id/scripts run reviewed-near-rebuild']);
    expect(step(plan('default', ['contracts/hana-stamps/src/lib.rs']), 'reviewed-near').skip).toBe('only in --full');
    // D1000: the passkey verifier's longer differential run, in the contract lane after its builds, only in --full.
    // The generator writes the file the Rust test reads; the Rust test is named in full and still exists (a renamed
    // test would make `cargo test <name> -- --exact` pass having run nothing).
    const diff = step(p, 'passkey-diff');
    expect(diff.run.map(line)).toEqual([
      'pnpm --filter @hana-id/core exec vitest run test/passkey-diff.test.ts',
      `cargo test --locked ${V.PASSKEY_DIFF.rustTest} -- --exact`,
    ]);
    expect(diff.run.map((c) => c.cwd)).toEqual(['.', 'contracts/hana-signer']);
    expect(diff.run[0]!.env).toEqual({ PASSKEY_DIFF_OUT: V.PASSKEY_DIFF.file, PASSKEY_DIFF_CASES: '40000', PASSKEY_DIFF_SEED: '1' });
    expect(diff.run[1]!.env).toEqual({ PASSKEY_DIFF_CORPUS: V.PASSKEY_DIFF.file });
    expect(V.PASSKEY_DIFF.file).toBe(join(repoRoot, 'contracts', 'hana-signer', 'target', 'passkey-diff-long.json'));
    const rust = readFileSync(join(repoRoot, 'contracts', 'hana-signer', 'src', 'tests', 'webauthn', 'differential.rs'), 'utf8');
    expect(V.PASSKEY_DIFF.rustTest).toBe(`tests::webauthn::differential::${/\nfn (the_contract_and_the_typescript_verifier_agree\w+)\(\)/u.exec(rust)![1]}`);
    expect(rust).toContain('std::env::var("PASSKEY_DIFF_CORPUS")');
    const generator = readFileSync(join(repoRoot, 'packages', 'core', 'test', 'passkey-diff.test.ts'), 'utf8');
    for (const name of ['PASSKEY_DIFF_OUT', 'PASSKEY_DIFF_CASES', 'PASSKEY_DIFF_SEED']) expect(generator, name).toContain(`process.env.${name}`);
    expect(step(plan('default', ['contracts/hana-signer/src/webauthn.rs']), 'passkey-diff').skip).toBe('only in --full');
    expect(step(p, 'typecheck').run.map(line)).toEqual(['pnpm -r --no-bail --workspace-concurrency=4 --reporter=append-only typecheck']);
    // A stack per browser (D942): every browser still runs, each on its own ports, LANE_STRIDE apart.
    expect(['e2e', 'e2e-firefox', 'e2e-webkit'].map((id) => [step(p, id).title, ...step(p, id).run.map((c) => `${c.env.HANA_E2E_PORT_BASE} ${line(c)}`)])).toEqual([
      ['Playwright (chromium)', '4830 pnpm --filter @hana-id/e2e run e2e --forbid-only --project chromium --retries=1 --reporter=list,json,../../scripts/playwright-tests.mjs --workers=2'],
      ['Playwright (firefox)', '4890 pnpm --filter @hana-id/e2e run e2e --forbid-only --project firefox --retries=1 --reporter=list,json,../../scripts/playwright-tests.mjs --workers=2'],
      ['Playwright (webkit)', '4950 pnpm --filter @hana-id/e2e run e2e --forbid-only --project webkit --retries=1 --reporter=list,json,../../scripts/playwright-tests.mjs --workers=2'],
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
      install: 0, secrets: 1, conflicts: 1, typecheck: 1, contract: 1, 'reviewed-near': 1, 'passkey-diff': 1, 'sandbox-build': 1, evm: 1, audit: 1, 'unit-api': 2, unit: 2, docs: 2,
      'sandbox-e2e': 3, 'sandbox-governance': 3, sandbox: 3, 'sandbox-rest': 3, anvil: 3, 'anvil-preview': 3, pack: 3, e2e: 3, 'e2e-firefox': 3, 'e2e-webkit': 3,
    });
    const laneIds = (ph: number) => V.lanes(p.steps, ph).map(([lane, steps]) => [lane, steps.map((s) => s.id)]);
    expect(laneIds(1)).toEqual([['secrets', ['secrets']], ['conflicts', ['conflicts']], ['typecheck', ['typecheck']], ['contract', ['contract', 'reviewed-near', 'passkey-diff']], ['sandbox-build', ['sandbox-build']], ['evm', ['evm']], ['audit', ['audit']]]);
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
    // --no-fail-fast (D985): every target runs to its end, so each failed test is known for its one retry.
    expect(step(p, 'sandbox-e2e').run.map(line)).toEqual([`cargo test --locked --no-fail-fast --test e2e ${T}`]);
    expect(step(p, 'sandbox-governance').run.map(line)).toEqual([`cargo test --locked --no-fail-fast --test governance ${T}`]);
    // The API's tests read the stamps wasm the stamps tests build: one after the other in a lane.
    expect(step(p, 'sandbox').run.map(line)).toEqual([`cargo test --locked --no-fail-fast --test stamps ${T}`, 'pnpm --filter @hana-id/api run test:sandbox']);
    expect(step(p, 'sandbox').run[1]!.env).toEqual({ HANA_SANDBOX_REQUIRED: '1', HANA_TEST_RETRY: '1' });
    expect(step(p, 'sandbox-rest').run.map(line)).toEqual([`cargo test --locked --no-fail-fast --lib --bins --test allocator --test email --test fingerprints --test guestbook --test layouts --test passkeys --test webauthn ${T}`, 'cargo test --locked --doc']);
    for (const id of ['sandbox-build', 'sandbox-e2e', 'sandbox-governance', 'sandbox', 'sandbox-rest']) expect(step(p, id).run[0]!.cwd).toBe('contracts/integration-tests');
  });

  it('sandbox e2e: every cargo test that starts a sandbox runs with TMPDIR in one fixed folder, so the crate\'s port lock files stay out of the shared temp folder', () => {
    const p = plan('full', null);
    // Per user, beside the binary cache, whatever TMPDIR says (unset over SSH it would be the shared /tmp).
    expect(V.sandboxTmp()).toBe(join(homedir(), '.cache', 'hana-id', 'near-sandbox-tmp'));
    expect(V.sandboxTmp('/h')).toBe('/h/.cache/hana-id/near-sandbox-tmp');
    const starts = p.steps.filter((s) => /^sandbox(?:-|$)/u.test(s.id)).flatMap((s) => s.run).filter((c) => c.cmd === 'cargo' && c.args.includes('--no-fail-fast'));
    expect(starts.length).toBe(4);
    for (const c of starts) expect(c.env).toEqual({ TMPDIR: V.sandboxTmp() });
    // The failed tests' one rerun keeps the command's env.
    expect(V.cargoRerun(starts[0]!, { target: ['--test', 'e2e'], names: ['a'] }).env).toEqual({ TMPDIR: V.sandboxTmp() });
  });

  describe('ensureSandboxTmp: a real folder of this user, 0700', () => {
    const mode = (d: string) => statSync(d).mode & 0o777;
    it('creates it at 0700, parents included', () => {
      const d = join(testTempDir('sbt-'), 'a', 'b');
      expect(V.ensureSandboxTmp(d)).toBe(d);
      expect(mode(d)).toBe(0o700);
    });
    it('tightens an existing 0755 folder and keeps what is in it', () => {
      const d = testTempDir('sbt-');
      chmodSync(d, 0o755);
      writeFileSync(join(d, 'near-sandbox-port1.lock'), '');
      V.ensureSandboxTmp(d);
      expect(mode(d)).toBe(0o700);
      expect(existsSync(join(d, 'near-sandbox-port1.lock'))).toBe(true);
    });
    it('refuses a link, even to a folder, and a file', () => {
      const root = testTempDir('sbt-');
      mkdirSync(join(root, 'real'));
      symlinkSync(join(root, 'real'), join(root, 'link'));
      expect(() => V.ensureSandboxTmp(join(root, 'link'))).toThrow(/not a folder/u);
      writeFileSync(join(root, 'file'), '');
      expect(() => V.ensureSandboxTmp(join(root, 'file'))).toThrow();
    });
    it('refuses a folder another user owns', () => {
      const d = testTempDir('sbt-');
      expect(() => V.ensureSandboxTmp(d, { uid: statSync(d).uid + 1 })).toThrow(/owned by uid/u);
    });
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
    // 8 cores, 4 packages side by side: 4 vitest workers each (2 a core in all, unitWorkers).
    expect(unit[0]!.env).toEqual({ CI: 'true', HANA_TEST_RETRY: '1', HANA_TEST_WORKERS: '4' });
    expect(unit[0]!.args).toContain('--workspace-concurrency=4');
    expect(p.steps.some((s) => s.id === 'unit-api')).toBe(false);
    expect(unit[0]!.args).toContain('@hana-id/scripts');
    for (const d of V.DOCS_PACKAGES) expect(unit[0]!.args).not.toContain(d);
    expect(step(p, 'typecheck').run[0]!.args).toContain('@hana-id/playbooks');
    expect(step(p, 'docs').run.map(line)).toEqual([
      'pnpm --no-bail --filter @hana-id/playbooks --filter @hana-id/example-identity-verify --reporter=append-only test',
      'pnpm --filter @hana-id/core exec vitest run test/integration-doc.test.ts',
      'pnpm --filter @hana-id/scripts exec vitest run test/docs-records.test.ts',
    ]);
  });

  it(`unit tests: the API's suite first, in a lane of its own; the rest ${V.UNIT_CONCURRENCY - 1} at a time beside it (${V.UNIT_CONCURRENCY} packages in all, D140, D942)`, () => {
    const all = plan('full', null);
    expect(step(all, 'unit-api').run.map((c) => [line(c), c.env])).toEqual([[`pnpm --filter ${V.UNIT_LEAD} --reporter=append-only test`, { CI: 'true', HANA_TEST_RETRY: '1', HANA_TEST_WORKERS: '4' }]]);
    expect(step(all, 'unit').run.map(line)).toEqual([`pnpm -r --no-bail --filter !${V.UNIT_LEAD} --workspace-concurrency=${V.UNIT_CONCURRENCY - 1} --reporter=append-only test`]);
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

  it('the conflict-marker check runs in every tier, on its own, never retried (2026-12-10)', () => {
    for (const mode of ['quick', 'default', 'full'] as const) {
      const c = step(plan(mode, mode === 'full' ? null : []), 'conflicts');
      expect([c.skip, c.phase, c.lane, c.run.map((r) => [line(r), r.retry ?? null])]).toEqual([null, 1, 'conflicts', [['node scripts/conflict-markers.mjs', null]]]);
    }
  });

  it('nothing changed: typecheck and unit tests skip; gitleaks and the docs checks still run', () => {
    const p = plan('default', []);
    expect(step(p, 'typecheck').skip).toBe('no package affected');
    expect(step(p, 'unit').skip).toBe('no package affected');
    expect(ran(p)).toEqual(['install', 'secrets', 'conflicts', 'docs']);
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
    const covered: Record<string, string[]> = { audit: ['audit'], changes: [], 'full-run': [], secrets: ['secrets'], contract: ['contract'], evm: ['evm'], typescript: ['install', 'typecheck', 'unit', 'anvil', 'anvil-preview'], packages: ['pack'], playwright: ['e2e', 'e2e-firefox', 'e2e-webkit'], e2e: ['sandbox-build', 'sandbox-e2e', 'sandbox-governance', 'sandbox', 'sandbox-rest'] };
    expect(jobs.sort()).toEqual(Object.keys(covered).sort());
  });

  it("runs CI's commands", () => {
    expect(yml).toContain('gitleaks git --no-banner --redact --config .gitleaks.toml --exit-code 1 .');
    expect(cmds('secrets')).toContain('gitleaks git --no-banner --redact --config .gitleaks.toml --exit-code 1 .');
    expect(yml).toContain('node scripts/secret-scan-selftest.mjs ./gitleaks');
    expect(cmds('secrets')).toContain('node scripts/secret-scan-selftest.mjs gitleaks');
    for (const c of ['cargo test --locked', 'cargo near build non-reproducible-wasm', `cargo test --locked $TARGETS -- --test-threads=${V.SANDBOX_TEST_THREADS}`, 'pnpm run pack:check', 'pnpm -r typecheck', 'pnpm -r $PACKAGES --no-bail --workspace-concurrency=2 test', 'pnpm install --frozen-lockfile']) {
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
  it("knows the stack's ports, its default base and the browsers' bad ports as apps/e2e does", () => {
    expect([...V.STACK_PORT_OFFSETS]).toEqual(Object.values(ports.portsFrom(0)).sort((a, b) => a - b));
    expect(V.STACK_SPAN).toBe(51);
    expect(V.DEFAULT_PORT_BASE).toBe(ports.DEFAULT_PORT_BASE);
    expect([...V.BROWSER_BLOCKED_PORTS]).toEqual([...ports.BROWSER_BLOCKED_PORTS]);
  });

  it("picks a checkout's default base as apps/e2e/src/checkout-port.ts does: 4410 in the main checkout, a hashed one in a worktree", () => {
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
    expect(err).toMatch(/firefox's stack \(base 4890 … 4940\): ports 4910, 4911, 4912, 4913, 4914, 4920, 4921, 4922, 4923, 4924, 4925, 4930, 4931, 4932, 4933, 4934, 4935, 4936, 4937, 4938, 4939, 4940 in use/u);
    expect(err).toMatch(/webkit's stack \(base 4950 … 5000\): ports 4950, 4951, 4952, 4953, 4954, 4960/u);
    expect(err).toContain('4830 … 5000');
    expect(err).toContain(`at least ${V.PORT_BASE_SPACING.full} apart`);
    expect(err).not.toContain('chromium');
  });

  // HANA_E2E_PORT_BASE unset and a port of the checkout's base taken by another app (Discord's 6463, 2026-12-14): the
  // run moves to the next free base by itself (D1051); a set base is never moved.
  const takenBy = (ports: number[]) => {
    const seen: number[] = [];
    const check = async (lanes: Stack[]) => {
      seen.push(lanes[0]!.base);
      return V.checkLanePorts(lanes, { isListening: async (p) => ports.includes(p), health: async () => false });
    };
    return { check, seen };
  };

  it('the next bases: spacing apart (200 for --full, 100 otherwise), upwards then from the default, never on a refused port', () => {
    const full = V.nextPortBases(6430, V.BROWSERS, { spacing: V.PORT_BASE_SPACING.full, tries: 400 });
    // 6630's Firefox stack would put a port on 6666 (IRC), which browsers refuse: skipped.
    expect(full.slice(0, 3)).toEqual([6830, 7030, 7230]);
    for (const b of full) {
      expect(Math.abs(b - 6430)).toBeGreaterThanOrEqual(V.PORT_BASE_SPACING.full);
      expect(() => V.browserLanes(b, V.BROWSERS)).not.toThrow();
      expect(b + 170).toBeLessThan(V.EPHEMERAL_PORTS_FROM);
    }
    // After the top of the range it comes back from the default base (4410), up to the start.
    const wrap = V.nextPortBases(48_800, ['chromium'], { spacing: V.PORT_BASE_SPACING.default, tries: 4 });
    expect(wrap).toEqual([48_900, 49_000, 49_100, 4410]);
    // 4950's Firefox stack would land on 5060 (SIP): skipped in --full, fine for Chromium alone.
    expect(V.nextPortBases(4750, V.BROWSERS, { spacing: 200, tries: 2 })).not.toContain(4950);
    expect(V.nextPortBases(4850, ['chromium'], { spacing: 100, tries: 1 })).toEqual([4950]);
    expect(V.nextPortBases(4410, V.BROWSERS, { spacing: 200 })).toHaveLength(V.AUTO_PORT_BASE_TRIES);
    // Two moved runs, each 200 from its own start, never land on one another's ports when both start 200 apart.
    const a = V.nextPortBases(4410, V.BROWSERS, { spacing: 200, tries: 5 });
    for (let i = 1; i < a.length; i++) expect(a[i]! - a[i - 1]!).toBeGreaterThanOrEqual(V.PORT_BASE_SPACING.full);
  });

  it('a taken port on the checkout\'s base (HANA_E2E_PORT_BASE unset): the next free base, said in a note', async () => {
    // Discord's 6463 inside the default tier's stack on 6430.
    const t = takenBy([6463]);
    const r = await V.resolvePortBase({ value: undefined, start: 6430, browsers: ['chromium'], mode: 'default', check: t.check, health: async () => false });
    expect(r).toEqual({ base: 6730, note: expect.stringContaining('port 6463 in use') });
    expect((r as { note: string }).note).toContain("this checkout's base 6430 has ports taken");
    expect((r as { note: string }).note).toContain('this run uses base 6730, 100 apart (HANA_E2E_PORT_BASE is unset; set it to choose the base)');
    expect(t.seen).toEqual([6430, 6730]); // 6530 and 6630 put a port on 6566 and 6666, which browsers refuse: not tried
    // --full: 200 apart, and a base taken too is skipped and named.
    const f = takenBy([4500, 4700]);
    const rf = await V.resolvePortBase({ value: '', start: 4410, browsers: V.BROWSERS, mode: 'full', check: f.check, health: async () => false });
    expect(rf).toEqual({ base: 4810, note: expect.stringContaining('this run uses base 4810 (4610 were taken too), 200 apart') });
    expect(f.seen).toEqual([4410, 4610, 4810]);
  });

  it("the ports may be this checkout's own: never moved, the run stops as before (PR 381's review, L7)", async () => {
    // An e2e stack answers on the checkout's base: another run of this checkout, or one left running.
    const t = takenBy([6463]);
    const up = await V.resolvePortBase({ value: undefined, start: 6430, browsers: ['chromium'], mode: 'default', check: t.check, health: async (api) => api === 6460 });
    expect(up).toEqual({ error: expect.stringContaining("An e2e stack answers on this checkout's base") });
    expect(t.seen).toEqual([6430]);
    // No verify lock (--no-lock): another run of this checkout may hold them.
    const u = takenBy([6463]);
    const unlocked = await V.resolvePortBase({ value: undefined, start: 6430, browsers: ['chromium'], mode: 'default', locked: false, check: u.check, health: async () => false });
    expect(unlocked).toEqual({ error: expect.stringContaining('This run holds no verify lock (--no-lock)') });
    expect(u.seen).toEqual([6430]);
  });

  it('free ports: the checkout\'s base, no note, one check', async () => {
    const t = takenBy([]);
    expect(await V.resolvePortBase({ start: 4410, value: undefined, browsers: V.BROWSERS, mode: 'full', check: t.check, health: async () => false })).toEqual({ base: 4410, note: null });
    expect(t.seen).toEqual([4410]);
  });

  it('a set HANA_E2E_PORT_BASE is never moved, and nothing is checked here (the run refuses taken ports, as before)', async () => {
    const t = takenBy([6463]);
    expect(await V.resolvePortBase({ value: '6430', start: 6430, browsers: ['chromium'], mode: 'default', check: t.check, health: async () => false })).toEqual({ base: 6430, note: null });
    expect(t.seen).toEqual([]);
    expect(V.portBaseSet(' 6430 ')).toBe(true);
    expect(V.portBaseSet('  ')).toBe(false);
    expect(V.portBaseSet(undefined)).toBe(false);
  });

  it('every base tried taken: an error naming the bases tried and the way out, and no base', async () => {
    const t = { check: async () => "the Playwright stacks' ports are taken: chromium's stack (base 4410 … 4460): port 4410 in use." };
    const r = await V.resolvePortBase({ value: undefined, start: 4410, browsers: ['chromium'], mode: 'default', check: t.check, health: async () => false, tries: 3 });
    expect(r).toEqual({ error: expect.stringContaining('HANA_E2E_PORT_BASE is unset, so verify tried 3 other bases 100 apart too (4510, 4610, 4710): each had a port taken') });
    expect((r as { error: string }).error).toContain('set HANA_E2E_PORT_BASE to a base whose range is free');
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

describe('the near-sandbox binary (OPER-8)', () => {
  const PIN = V.NEAR_SANDBOX.sha256['darwin-arm64'] ?? '';
  const binary = (dir: string, build = 'near-sandbox-0123abcd', version = V.NEAR_SANDBOX.version) => {
    const d = join(dir, 'contracts', 'integration-tests', 'target', 'debug', 'build', build, 'out', '.near', `near-sandbox-${version}`);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'near-sandbox'), 'bin');
    return join(d, 'near-sandbox');
  };
  const hashes = (map: Record<string, string>) => (p: string) => map[p] ?? 'unreadable (ENOENT)';

  it('pins the dev Mac\'s binary', () => {
    expect(PIN).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('takes NEAR_SANDBOX_BIN_PATH when its hash is the pinned one, as runs that already set it do', () => {
    const r = V.sandboxBinary({ env: { NEAR_SANDBOX_BIN_PATH: '/x/near-sandbox' }, platform: 'darwin-arm64', checkouts: () => [], hash: hashes({ '/x/near-sandbox': PIN }) });
    expect(r).toEqual({ ok: true, path: '/x/near-sandbox', how: 'NEAR_SANDBOX_BIN_PATH, SHA-256 checked' });
  });

  it('refuses a NEAR_SANDBOX_BIN_PATH with another hash, or one it cannot read, and never looks elsewhere', () => {
    const checkouts = vi.fn(() => ['/repo']);
    const wrong = V.sandboxBinary({ env: { NEAR_SANDBOX_BIN_PATH: '/x/near-sandbox' }, platform: 'darwin-arm64', checkouts, hash: hashes({ '/x/near-sandbox': 'f'.repeat(64) }) });
    expect(wrong.ok).toBe(false);
    expect(!wrong.ok && wrong.message).toContain(`expected ${PIN}`);
    const missing = V.sandboxBinary({ env: { NEAR_SANDBOX_BIN_PATH: '/nowhere' }, platform: 'darwin-arm64', checkouts, hash: hashes({}) });
    expect(!missing.ok && missing.message).toContain('unreadable');
    expect(checkouts).not.toHaveBeenCalled();
  });

  it('without NEAR_SANDBOX_BIN_PATH, uses the first checked copy in the clone\'s checkouts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'verify-sandbox-'));
    try {
      const tampered = binary(join(dir, 'main'));
      const good = binary(join(dir, 'wt'), 'near-sandbox-9999');
      binary(join(dir, 'wt'), 'near-sandbox-old', '2.0.0');
      expect(V.sandboxCopies(join(dir, 'wt'))).toEqual([good]);
      const r = V.sandboxBinary({ env: {}, platform: 'darwin-arm64', cache: join(dir, 'no-cache', 'near-sandbox'), checkouts: () => [join(dir, 'main'), join(dir, 'wt')], hash: hashes({ [tampered]: '0'.repeat(64), [good]: PIN }) });
      expect(r).toEqual({ ok: true, path: good, how: 'a checked copy another build downloaded' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses when no checked copy exists, saying how to get one, rather than letting near-workspaces download it', () => {
    const r = V.sandboxBinary({ env: {}, platform: 'darwin-arm64', cache: '/nowhere/cache/near-sandbox', checkouts: () => ['/nowhere'], hash: hashes({}) });
    expect(r.ok).toBe(false);
    const message = r.ok ? '' : r.message;
    expect(message).toContain('OPER-8');
    expect(message).toContain(`Darwin-arm64/${V.NEAR_SANDBOX.version}/near-sandbox.tar.gz`);
    expect(message).toContain(PIN);
    // It says where to put the copy: the fixed per-user place verify reads by itself.
    expect(message).toContain('put one at /nowhere/cache/near-sandbox');
    expect(message).toContain('mkdir -p /nowhere/cache && curl');
    expect(message).toContain('--strip-components=1 -C /nowhere/cache Darwin-arm64/near-sandbox');
  });

  it('keeps the per-user copy at ~/.cache/hana-id/near-sandbox/<version>/near-sandbox, outside every checkout', () => {
    expect(V.sandboxCachePath('2.14.1', '/home/u')).toBe('/home/u/.cache/hana-id/near-sandbox/2.14.1/near-sandbox');
    expect(V.sandboxCachePath()).toBe(join(homedir(), '.cache', 'hana-id', 'near-sandbox', V.NEAR_SANDBOX.version, 'near-sandbox'));
  });

  it('without NEAR_SANDBOX_BIN_PATH, uses the per-user copy when its hash is the pinned one, before any checkout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'verify-sandbox-'));
    try {
      const cache = join(dir, 'cache', 'near-sandbox');
      mkdirSync(dirname(cache), { recursive: true });
      writeFileSync(cache, 'bin');
      const checkouts = vi.fn(() => [join(dir, 'wt')]);
      const r = V.sandboxBinary({ env: {}, platform: 'darwin-arm64', cache, checkouts, hash: hashes({ [cache]: PIN }) });
      expect(r).toEqual({ ok: true, path: cache, how: 'the per-user copy, SHA-256 checked' });
      expect(checkouts).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a per-user copy with another hash rather than looking elsewhere', () => {
    const dir = mkdtempSync(join(tmpdir(), 'verify-sandbox-'));
    try {
      const cache = join(dir, 'cache', 'near-sandbox');
      mkdirSync(dirname(cache), { recursive: true });
      writeFileSync(cache, 'bin');
      const good = binary(join(dir, 'wt'));
      const checkouts = vi.fn(() => [join(dir, 'wt')]);
      const r = V.sandboxBinary({ env: {}, platform: 'darwin-arm64', cache, checkouts, hash: hashes({ [cache]: 'e'.repeat(64), [good]: PIN }) });
      expect(r.ok).toBe(false);
      expect(!r.ok && r.message).toContain(`${cache} is not the pinned near-sandbox`);
      expect(!r.ok && r.message).toContain(`expected ${PIN}`);
      expect(checkouts).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses on a platform with no pinned hash, even with NEAR_SANDBOX_BIN_PATH set', () => {
    const r = V.sandboxBinary({ env: { NEAR_SANDBOX_BIN_PATH: '/x' }, platform: 'linux-x64', checkouts: () => [], hash: hashes({ '/x': PIN }) });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toContain('none is pinned for linux-x64');
  });

  it('is checked before any sandbox lane runs, and the steps get the path it picked', () => {
    const src = readFileSync(join(repoRoot, 'scripts', 'verify.mjs'), 'utf8');
    const exec = src.slice(src.indexOf('async function execute('));
    const check = exec.indexOf('sandboxBinary()');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(exec.indexOf('prepareParts('));
    expect(check).toBeLessThan(exec.indexOf('schedule('));
    expect(exec.slice(check, exec.indexOf('prepareParts('))).toContain('process.env.NEAR_SANDBOX_BIN_PATH = bin.path');
  });
});

describe('a hint for a known failure', () => {
  // The last lines of the sandbox lane's log when near-workspaces' build script could not download near-sandbox.
  const downloadFailed = [
    '   Compiling near-jsonrpc-client v0.23.0',
    'error: failed to run custom build command for `near-workspaces v0.24.1`',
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

describe('the run: phases in order, lanes side by side, a lane one step at a time, nothing new after a failure', () => {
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

  it('a failure: the steps already running finish and report, nothing after them in their lanes starts, and no later phase', async () => {
    const f = fake({ sandbox: 5, pack: 1_000 }, ['sandbox']);
    const passed: string[] = [];
    const said: string[] = [];
    const out = await scheduled({ steps: [...steps, st('later', 3)] }, { ...quiet, log: (l) => said.push(l), run: f.run, onPass: (s) => passed.push(s.id) });
    expect(out.failed?.s.id).toBe('sandbox');
    expect(out.failures.map((x) => x.s.id)).toEqual(['sandbox']);
    // pack ran its whole second, unstopped, and its pass is a pass (kept for --resume as any other).
    expect(f.events.slice(-2)).toEqual(['end sandbox', 'end pack']);
    expect(f.events.some((e) => e.startsWith('stop'))).toBe(false);
    expect(out.results.get('sandbox')!.result).toBe('FAIL');
    expect([out.results.get('pack')!.result, out.results.get('pack')!.ms]).toEqual(['pass', 1_000]);
    expect(passed).toEqual(['install', 'unit', 'docs', 'pack']);
    expect(out.results.has('e2e')).toBe(false);
    expect(out.results.has('later')).toBe(false);
    expect(said).toContain('  …      nothing new starts; still running, to their end (15m00s at most): pack');
  });

  it('a step still running 15 minutes after the first failure is stopped: never a pass, and named at the end', async () => {
    expect(V.LATE_LIMIT_MS).toBe(15 * 60_000);
    // pack ends just inside the limit; hang never does, and says it passed when stopped.
    const f = fake({ sandbox: 5, pack: V.LATE_LIMIT_MS - 10, hang: 100 * V.LATE_LIMIT_MS }, ['sandbox']);
    const run = (s: Step): Run => {
      const r = f.run(s);
      return s.id === 'hang' ? { ...r, done: r.done.then((o) => ({ ...o, ok: true })) } : r;
    };
    const passed: string[] = [];
    const said: string[] = [];
    const at = [st('sandbox', 0), st('pack', 0), st('hang', 0), st('later', 1)];
    const running = V.schedule({ steps: at }, { ...quiet, log: (l) => said.push(l), run, onPass: (s) => passed.push(s.id) });
    await vi.advanceTimersByTimeAsync(V.LATE_LIMIT_MS + 4);
    expect(f.events.some((e) => e.startsWith('stop'))).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const out = await running;
    expect(f.events.filter((e) => e.startsWith('stop'))).toEqual(['stop hang']);
    expect([...out.results].map(([id, r]) => [id, r.result])).toEqual([['sandbox', 'FAIL'], ['pack', 'pass'], ['hang', 'stopped']]);
    expect(passed).toEqual(['pack']);
    expect([out.failures.map((x) => x.s.id), out.stopped.map((x) => x.s.id)]).toEqual([['sandbox'], ['hang']]);
    expect(said).toContain('  …      15m00s after the first failure: stopping hang');
    expect(V.failureList(out.failures, () => '', out.stopped)).toContain('\n  STOP   step hang: still running 15m00s after the first failure\n');
    // Its limit goes with the run: nothing is left to fire.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('without a failure nothing is ever stopped, however long it takes', async () => {
    const f = fake({ sandbox: 3 * V.LATE_LIMIT_MS });
    const running = V.schedule({ steps: [st('sandbox', 0)] }, { ...quiet, run: f.run });
    await vi.advanceTimersByTimeAsync(3 * V.LATE_LIMIT_MS);
    expect([(await running).failed, f.events]).toEqual([null, ['start sandbox', 'end sandbox']]);
  });

  it('two steps that fail are both failures, the first one first, neither a pass', async () => {
    const f = fake({ unit: 50, docs: 10 }, ['unit', 'docs']);
    const passed: string[] = [];
    const out = await scheduled({ steps }, { ...quiet, run: f.run, onPass: (s) => passed.push(s.id) });
    expect(out.failures.map((x) => x.s.id)).toEqual(['docs', 'unit']);
    expect(out.failed?.s.id).toBe('docs');
    expect(['unit', 'docs'].map((id) => out.results.get(id)!.result)).toEqual(['FAIL', 'FAIL']);
    expect(passed).toEqual(['install']);
    expect(f.events.filter((e) => e.startsWith('start'))).toEqual(['start install', 'start unit', 'start docs']);
    // Every one of them goes in the record --resume reads, each that can't name its tests refusing one.
    const holds = steps.map((s): Step => ({ ...s, run: [{ cmd: 'x', args: [], cwd: '.', env: {}, retry: 'vitest' }] }));
    const records = V.failureRecords(holds, out.results, { run: 'r', logDir: '/l' });
    expect(records.map((x) => [x.step, x.refuses !== null])).toEqual([['unit', true], ['docs', true]]);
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
    expect(f.events).toEqual(['start sandbox', 'start pack', 'end sandbox', 'end pack']);
    expect(out.results.has('e2e')).toBe(false);
  });

  it('a failure in an early phase starts nothing after it', async () => {
    const f = fake({ docs: 1_000 }, ['unit']);
    const out = await scheduled({ steps }, { ...quiet, run: f.run });
    expect(out.failed?.s.id).toBe('unit');
    expect(f.events.filter((e) => e.startsWith('start'))).toEqual(['start install', 'start unit', 'start docs']);
    expect(out.results.get('docs')!.result).toBe('pass');
  });
});

describe('a failing run shows more at once, and records no more than before', () => {
  const st = (id: string, phase: number, run: Cmd[], lane = id): Step => ({ id, title: `step ${id}`, phase, lane, run, skip: null });

  it('pnpm --no-bail runs every package after a failed one, names each failed one, and still fails', () => {
    const dir = testTempDir('hana-verify-no-bail-');
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
    // The repo's own pnpm: outside the repo a machine's `pnpm` can be another version, which skips the packages after a
    // failed one that depend on it.
    const { packageManager } = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { packageManager: string };
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'root', private: true, packageManager }));
    const pkg = (name: string, script: string, dependencies = {}) => {
      mkdirSync(join(dir, 'packages', name), { recursive: true });
      writeFileSync(join(dir, 'packages', name, 'package.json'), JSON.stringify({ name, version: '1.0.0', scripts: { test: script }, dependencies }));
    };
    pkg('a', 'echo a-ran && exit 3');
    pkg('b', 'echo b-ran');
    pkg('c', 'echo c-ran && exit 2', { a: 'workspace:*' });
    pkg('d', 'echo d-ran', { c: 'workspace:*' });
    // The unit step's own command, but for its package filter.
    const pkgs = V.workspacePackages();
    const unit = V.plan({ mode: 'full', files: null, pkgs, reads: V.scanReads(pkgs), cpus: 8, portBase: 4830 }).steps.find((x) => x.id === 'unit')!.run[0]!;
    const args = unit.args.filter((x, i, all) => x !== '--filter' && all[i - 1] !== '--filter');
    expect(args).toEqual(['-r', '--no-bail', '--workspace-concurrency=3', '--reporter=append-only', 'test']);
    const go = () => {
      const r = spawnSync('pnpm', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, CI: 'true' } });
      return { status: r.status, out: `${r.stdout}${r.stderr}` };
    };
    const { status, out } = go();
    for (const n of ['a', 'b', 'c', 'd']) expect(out).toMatch(new RegExp(`${n}-ran`, 'u'));
    expect(status).toBe(1);
    expect(V.failedPackages(out).sort()).toEqual(['packages/a', 'packages/c']);
    pkg('a', 'echo ok');
    // A package killed by a signal: pnpm ends there, and not with the 1 of failed tests.
    pkg('c', 'kill -9 $$', { a: 'workspace:*' });
    expect([0, 1]).not.toContain(go().status);
    pkg('c', 'echo ok', { a: 'workspace:*' });
    expect(go().status).toBe(0);
  }, 60_000);

  it('the failed packages and what a log names, from pnpm\'s, vitest\'s and tsc\'s own lines', () => {
    const log = [
      'packages/web test$ vitest run',
      'packages/web test:  \u001b[41m FAIL \u001b[49m test/a.test.ts > a > b',
      'packages/web test:  FAIL  test/a.test.ts > a > b',
      // A package's own output that looks like pnpm's line, in front of it the package: not pnpm's.
      'scripts test: packages/x test: Failed',
      'packages/web test: Failed',
      'packages/core typecheck: src/x.ts(3,14): error TS2322: Type \'a\' is not assignable.',
      'packages/core typecheck: Failed',
      'scripts test: Done',
    ].join('\n');
    expect(V.failedPackages(log)).toEqual(['packages/web', 'packages/core']);
    expect(V.failingLines(log)).toEqual(['packages/web: test/a.test.ts > a > b', "packages/core: src/x.ts(3,14): error TS2322: Type 'a' is not assignable."]);
    expect(V.unnamedPackages(['packages/web', 'packages/core'], ['packages/web/test/a.test.ts > a'])).toEqual(['packages/core']);
    // The failed packages' own ends, not the last package's.
    expect(V.failedTail(log)).toBe(['packages/web test$ vitest run', 'packages/web test:   FAIL  test/a.test.ts > a > b', 'packages/web test:  FAIL  test/a.test.ts > a > b', 'packages/web test: Failed', '', "packages/core typecheck: src/x.ts(3,14): error TS2322: Type 'a' is not assignable.", 'packages/core typecheck: Failed'].join('\n'));
    expect(V.failedTail('1\n2\n3', 2)).toBe('2\n3');
  });

  it('the list at the end: every failed step with its failing tests, what its log names, or its command', () => {
    const failed = (id: string, out: Partial<StepOut>): Failure => ({ s: st(id, 0, []), log: `/l/${id}.log`, out: { ok: false, ms: 1, failed: `run ${id}`, ...out } });
    const logs: Record<string, string> = { '/l/docs.log': ' FAIL  test/docs.test.ts > c', '/l/types.log': 'packages/x typecheck: Failed', '/l/odd.log': 'nothing readable' };
    const many = Array.from({ length: V.FAILURES_LISTED + 2 }, (_, i) => `t${i}`);
    expect(V.failureList([failed('unit', { failures: ['a.test.ts > a', 'b.test.ts > b'] }), failed('docs', {}), failed('types', {}), failed('odd', {})], (path) => logs[path]!)!.split('\n')).toEqual([
      'FAILED: 4 steps',
      '  FAIL   step unit', '           a.test.ts > a', '           b.test.ts > b', '           log: /l/unit.log',
      '  FAIL   step docs', '           test/docs.test.ts > c', '           log: /l/docs.log',
      '  FAIL   step types', '           packages/x: failed', '           log: /l/types.log',
      '  FAIL   step odd', '           `run odd`', '           log: /l/odd.log',
    ]);
    expect(V.failureList([failed('unit', { failures: many })])!.split('\n').slice(-2)).toEqual(['           … and 2 more', '           log: /l/unit.log']);
    expect(V.failureList([])).toBeNull();
  });

  it('a package that failed with no test named: the step\'s failures are not all named, which refuses a resume', async () => {
    const record = (file: string) => `require("fs").appendFileSync(process.env.HANA_VERIFY_TEST_LOG, JSON.stringify({ kind: "failed", file: "${file}", test: "t", retried: true }) + "\\n");`;
    const go = async (lines: string, code = 1) => {
      const s = st('unit', 0, [{ cmd: 'node', args: ['-e', `${record('packages/brand/test/brand.test.ts')} console.log(${JSON.stringify(lines)}); process.exitCode = ${code}`], cwd: '.', env: {}, retry: 'vitest' }]);
      const out = await V.runStep(s, join(testTempDir('hana-verify-unnamed-'), 'unit.log')).done;
      return { out, refuses: V.failureRecords([s], new Map([['unit', { result: 'FAIL', ms: 1, start: 0, out }]]), { run: 'r', logDir: '/l' })[0]!.refuses };
    };
    const named = await go('packages/brand test: Failed');
    expect([named.out.failures, named.out.named, named.refuses]).toEqual([['packages/brand/test/brand.test.ts > t'], true, null]);
    const crashed = await go('packages/brand test: Failed\npackages/env test: Failed');
    expect([crashed.out.failures, crashed.out.named]).toEqual([['packages/brand/test/brand.test.ts > t', 'packages/env: failed with no failing test named'], false]);
    expect(crashed.refuses).toMatch(/could not all be named/u);
    // Ended otherwise than by failed tests (a kill): the packages still running then say nothing.
    expect((await go('packages/brand test: Failed', 137)).refuses).toMatch(/could not all be named/u);
  });

  describe('the records of a whole run, on small real commands', () => {
    beforeEach(() => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });
    const printed = () => vi.mocked(console.log).mock.calls.map((c) => String(c[0])).join('\n');
    const go = async (mode: string, steps: Step[], dir: string, o: { resume?: boolean } = {}) => {
      const state = { head: A, tree: B, clean: true, dir };
      const code = await V.execute({ mode, steps }, state, { resume: false, rerun: false, locked: false, ...o }, { state: () => state, tools: () => 'tools' });
      const files = existsSync(dir) ? readdirSync(dir).sort() : [];
      return { code, files };
    };
    const node = (js: string): Cmd => ({ cmd: 'node', args: ['-e', js], cwd: '.', env: {} });
    const now = (code: number) => node(`process.exitCode = ${code}`);
    /**
     * Two commands side by side, the second ending after the first whatever the machine's speed: the first writes its
     * pid, the second waits until that process is gone (its parent, verify, has then seen it end). No fixed wait.
     */
    const inOrder = (first: { code?: number; js?: string }, second: { code?: number; js?: string }): [Cmd, Cmd] => {
      const pid = JSON.stringify(join(testTempDir('hana-verify-order-'), 'pid'));
      const { code = 0, js = '' } = second;
      return [
        node(`const fs = require('fs'); fs.writeFileSync(${pid} + '.part', String(process.pid)); fs.renameSync(${pid} + '.part', ${pid}); process.exitCode = ${first.code ?? 0}; ${first.js ?? ''}`),
        // Gives up after a minute, so a broken order leaves no process behind.
        node(`const fs = require('fs'); ${js}
          const until = Date.now() + 60_000;
          const gone = () => { try { process.kill(Number(fs.readFileSync(${pid}, 'utf8')), 0); return false; } catch (e) { return e.code === 'ESRCH'; } };
          const look = () => { if (gone()) process.exitCode = ${code}; else if (Date.now() > until) process.exitCode = 99; else setTimeout(look, 5); };
          look();`),
      ];
    };
    const records = { full: `full-${B}.json`, default: `pass-default-${B}.json`, quick: `pass-quick-${B}.json` } as const;

    it.each(['full', 'default', 'quick'] as const)('%s: only a run whose every step passed records its pass and exits 0', async (mode) => {
      const passing = testTempDir('hana-verify-records-');
      const ok = await go(mode, [st('a', 0, [now(0)]), st('b', 0, [now(0)]), st('c', 1, [now(0)])], passing);
      expect(ok.code).toBe(0);
      expect(ok.files).toContain(records[mode]);
      const [failsFirst, passesAfter] = inOrder({ code: 1 }, { code: 0 });
      const [passesFirst, failsAfter] = inOrder({ code: 0 }, { code: 1 });
      const [failsOnce, failsToo] = inOrder({ code: 1 }, { code: 1 });
      const failing: Record<string, Step[]> = {
        // b passes after a failed: its pass doesn't make the run one.
        'a sibling passes after the failure': [st('a', 0, [failsFirst]), st('b', 0, [passesAfter]), st('c', 1, [now(0)])],
        'a sibling passed before it': [st('a', 0, [failsAfter]), st('b', 0, [passesFirst])],
        'the last step fails': [st('a', 0, [now(0)]), st('b', 1, [now(1)])],
        'two fail': [st('a', 0, [failsOnce]), st('b', 0, [failsToo])],
      };
      for (const [name, steps] of Object.entries(failing)) {
        const dir = testTempDir('hana-verify-records-');
        const r = await go(mode, steps, dir);
        expect(r.code, name).toBe(1);
        // A --full run keeps its parts for --resume; no other file, so nothing deploy:env or a routine run reads.
        expect(r.files, name).toEqual(mode === 'full' ? [`parts-${B}.json`] : []);
      }
      expect(printed()).toMatch(/FAILED: 2 steps\n {2}FAIL {3}step a\n[^\n]+\n[^\n]+\n {2}FAIL {3}step b\n/u);
    });

    it('--full --resume after it: the pass that ended beside the failure is carried, the failed step and those that never ran run', async () => {
      const dir = testTempDir('hana-verify-records-');
      const marker = join(dir, 'fixed');
      const ran = join(dir, 'ran.txt');
      const logs = (id: string) => `require('fs').appendFileSync(${JSON.stringify(ran)}, '${id} ');`;
      const [a, b] = inOrder({ js: `${logs('a')} process.exitCode = fs.existsSync(${JSON.stringify(marker)}) ? 0 : 1` }, { js: logs('b') });
      const steps = [st('a', 0, [a]), st('b', 0, [b]), st('c', 1, [node(logs('c'))])];
      expect((await go('full', steps, dir)).code).toBe(1);
      expect(readFileSync(ran, 'utf8').trim().split(' ').sort()).toEqual(['a', 'b']);
      writeFileSync(marker, '');
      const again = await go('full', steps, dir, { resume: true });
      expect([again.code, again.files.includes(records.full)]).toEqual([0, true]);
      expect(readFileSync(ran, 'utf8').trim().split(' ').sort()).toEqual(['a', 'a', 'b', 'c']);
      const stamp = JSON.parse(readFileSync(join(dir, records.full), 'utf8')) as { runs: number; earlierFailures: string[] };
      expect(stamp.runs).toBe(2);
      expect(stamp.earlierFailures).toEqual([expect.stringMatching(/^step a: /u)]);
    });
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

// A repository, git and node processes per test: ~20 ms each idle, a few hundred ms each under `pnpm verify`'s load
// (one timed out at vitest's 5 s), so 60 s.
describe('the pre-push hook in a git repository', { timeout: 60_000 }, () => {
  withoutGitRepoEnv();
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

// git processes: ~20 ms each idle, a few hundred ms each under `pnpm verify`'s load, so 60 s rather than vitest's 5 s.
describe('changed files', { timeout: 60_000 }, () => {
  withoutGitRepoEnv();
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });
  const git = (args: string[], input?: string) => {
    const r = spawnSync('git', args, { cwd: dir, input, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };
  /** One fast-import commit: `ref` gets a commit adding `file` (content "1\n") on top of mark `from`. */
  const commit = (ref: string, mark: number, file: string, from?: number) =>
    [`commit ${ref}`, `mark :${mark}`, 'committer t <t@example.test> 0 +0000', `data ${file.length}`, file, ...(from ? [`from :${from}`] : []), `M 100644 :1 ${file}`, ''].join('\n');

  it('from the merge base with the base ref, with the working tree and untracked files; everything without a base', () => {
    // The history is written by one fast-import, not ten init/add/commit/checkout calls: each git process can cost a
    // few hundred ms on a busy machine, and those ten plus changedFiles' five ran this test past vitest's 5 s.
    dir = mkdtempSync(join(tmpdir(), 'hana-verify-diff-'));
    git(['init', '-q', '-b', 'feat']);
    git(['fast-import', '--quiet'], [
      'blob\nmark :1\ndata 2\n1\n',
      commit('refs/heads/develop', 2, 'a.md'),
      commit('refs/heads/feat', 3, 'b.ts', 2),
      commit('refs/heads/develop', 4, 'later.ts', 2), // develop moved on: not part of the branch's change
    ].join('\n'));
    git(['reset', '-q', '--hard']); // HEAD is feat: a.md and b.ts checked out
    expect(git(['ls-tree', '-r', '--name-only', 'develop']).split('\n')).toEqual(['a.md', 'later.ts']);
    writeFileSync(join(dir, 'a.md'), '2\n');
    writeFileSync(join(dir, 'new.ts'), '1\n');
    expect(V.changedFiles('develop', dir).files).toEqual(['a.md', 'b.ts', 'new.ts']);
    expect(V.changedFiles('origin/nope', dir)).toMatchObject({ files: null, reason: expect.stringMatching(/everything runs/u) });
  });
});

describe('Playwright workers: load-aware, or set by HANA_E2E_WORKERS (D985)', () => {
  const pkgs = V.workspacePackages();
  const reads = V.scanReads(pkgs);
  const workersOf = (p: Plan) => p.steps.filter((s) => s.stack && !s.skip).map((s) => s.run[0]!.args.find((a) => a.startsWith('--workers=')) ?? null);

  it('up to half the cores busy: as on an idle machine (one stack: Playwright\'s default; three: the cores shared)', () => {
    for (const load of [0, 4, 8]) {
      expect(V.e2eWorkers(16, 1, load)).toBeNull();
      expect(V.e2eWorkers(16, 3, load)).toBe(5);
    }
    expect(V.loadShare(16, 8)).toBe(1);
  });

  it('from there to every core busy, fewer workers in step, never under 2 per stack', () => {
    expect(V.loadShare(16, 12)).toBe(0.5);
    expect(V.loadShare(16, 16)).toBe(0);
    expect(V.loadShare(16, 40)).toBe(0);
    expect(V.e2eWorkers(16, 1, 12)).toBe(4);
    expect(V.e2eWorkers(16, 3, 12)).toBe(V.E2E_MIN_WORKERS);
    expect(V.e2eWorkers(32, 3, 20)).toBe(7);
    expect(V.e2eWorkers(16, 1, 40)).toBe(V.E2E_MIN_WORKERS);
    expect(V.e2eWorkers(16, 3, 40)).toBe(V.E2E_MIN_WORKERS);
    expect(V.E2E_MIN_WORKERS).toBe(2);
  });

  it('HANA_E2E_WORKERS sets the number per stack outright; anything but 1 … 64 is refused', () => {
    expect(V.WORKERS_ENV).toBe('HANA_E2E_WORKERS');
    expect(V.parseWorkers(undefined)).toBeNull();
    expect(V.parseWorkers('')).toBeNull();
    expect(V.parseWorkers('3')).toBe(3);
    expect(V.parseWorkers('64')).toBe(64);
    for (const bad of ['0', '-1', '2.5', 'two', ' 3', '65', '03']) expect(() => V.parseWorkers(bad), bad).toThrow(/HANA_E2E_WORKERS must be a whole number/u);
    expect(V.e2eWorkers(16, 3, 40, 6)).toBe(6);
    expect(V.e2eWorkers(16, 1, 0, 1)).toBe(1);
  });

  it('the plan passes them to each stack\'s Playwright', () => {
    const at = (o: { load?: number; workers?: number | null; mode?: Mode }) => V.plan({ mode: o.mode ?? 'full', files: null, pkgs, reads, cpus: 16, portBase: 4830, load: o.load, workers: o.workers });
    expect(workersOf(at({}))).toEqual(['--workers=5', '--workers=5', '--workers=5']);
    expect(workersOf(at({ load: 30 }))).toEqual(['--workers=2', '--workers=2', '--workers=2']);
    expect(workersOf(at({ workers: 4 }))).toEqual(['--workers=4', '--workers=4', '--workers=4']);
    expect(workersOf(at({ mode: 'default' }))).toEqual([null]);
    expect(workersOf(at({ mode: 'default', load: 14 }))).toEqual(['--workers=2']);
    expect(at({ load: 30 }).workers).toBe(2);
  });
});

describe('unit-test workers: at most 2 a core in all, load-aware, or set by HANA_TEST_WORKERS (D985)', () => {
  const pkgs = V.workspacePackages();
  const reads = V.scanReads(pkgs);
  const unitSteps = (p: Plan) => p.steps.filter((s) => s.id === 'unit' || s.id === 'unit-api');
  const envOf = (p: Plan) => unitSteps(p).map((s) => s.run[0]!.env.HANA_TEST_WORKERS ?? null);

  it('up to half the cores busy: the packages side by side share 2 workers a core (5 each on the mini\'s 10 cores, not vitest\'s 9)', () => {
    expect(V.UNIT_WORKERS_PER_CORE).toBe(2);
    expect(V.UNIT_CONCURRENCY).toBe(4);
    for (const load of [0, 2, 5]) expect(V.unitWorkers(10, load)).toBe(5);
    for (const load of [0, 4, 8]) expect(V.unitWorkers(16, load)).toBe(8);
    // In all, never more than 2 a core (vitest's own number would be 4 × 9 = 36 on 10 cores, 4 × 15 = 60 on 16).
    for (const cpus of [1, 2, 3, 4, 8, 10, 12, 16, 24, 64]) {
      expect(V.unitWorkers(cpus, 0) * V.UNIT_CONCURRENCY, `${cpus} cores`).toBeLessThanOrEqual(Math.max(V.UNIT_CONCURRENCY, cpus * V.UNIT_WORKERS_PER_CORE));
      expect(V.unitWorkers(cpus, 0), `${cpus} cores`).toBeGreaterThanOrEqual(1);
    }
    // Small machines: at least 1, never more than vitest's own number (the cores less one).
    expect(V.unitWorkers(1, 0)).toBe(1);
    expect(V.unitWorkers(2, 0)).toBe(1);
    expect(V.unitWorkers(3, 0)).toBe(1);
    expect(V.unitWorkers(4, 0)).toBe(2);
  });

  it('from there to every core busy, fewer workers per package in step (of that cap), never under 2 unless the cap is less', () => {
    expect(V.unitWorkers(16, 9)).toBe(7);
    expect(V.unitWorkers(16, 12)).toBe(4);
    expect(V.unitWorkers(16, 14)).toBe(V.UNIT_MIN_WORKERS);
    expect(V.unitWorkers(16, 16)).toBe(V.UNIT_MIN_WORKERS);
    expect(V.unitWorkers(16, 180)).toBe(V.UNIT_MIN_WORKERS);
    expect(V.UNIT_MIN_WORKERS).toBe(2);
    // On 1 or 2 cores vitest's own number (and the cap) is 1, under the floor: it stays 1.
    expect(V.unitWorkers(2, 40)).toBe(1);
    expect(V.unitWorkers(1, 40)).toBe(1);
    // On 3 cores the cap is 1 (2 a core × 3 cores / 4 packages, rounded down): it stays 1.
    expect(V.unitWorkers(3, 40)).toBe(1);
    expect(V.unitWorkers(4, 40)).toBe(V.UNIT_MIN_WORKERS);
    // Never more than vitest's own number (the cores less one, at least 1).
    for (const cpus of [1, 2, 16]) {
      const own = Math.max(cpus - 1, 1);
      for (let load = 0; load <= 40; load++) expect(V.unitWorkers(cpus, load), `${cpus} cores, load ${load}`).toBeLessThanOrEqual(own);
    }
  });

  it('HANA_TEST_WORKERS sets the number outright; anything but 1 … 64 is refused', () => {
    expect(V.unitWorkers(16, 180, 6)).toBe(6);
    expect(V.unitWorkers(16, 0, 1)).toBe(1);
    expect(R.parseTestWorkers(undefined)).toBeNull();
    expect(R.parseTestWorkers('')).toBeNull();
    expect(R.parseTestWorkers('64')).toBe(64);
    for (const bad of ['0', '-1', '2.5', 'two', ' 3', '65', '03']) expect(() => R.parseTestWorkers(bad), bad).toThrow(/HANA_TEST_WORKERS must be a whole number/u);
  });

  it('the plan gives the unit steps (only) the number; the same commands otherwise, so the same tests run', () => {
    const at = (o: { load?: number; testWorkers?: number | null }) => V.plan({ mode: 'full', files: null, pkgs, reads, cpus: 16, forge: true, evmDeps: true, anvil: true, portBase: 4830, load: o.load, testWorkers: o.testWorkers });
    const idle = at({});
    expect(envOf(idle)).toEqual(['8', '8']);
    expect(idle.testWorkers).toBe(8);
    const busy = at({ load: 30 });
    expect(envOf(busy)).toEqual(['2', '2']);
    expect(busy.testWorkers).toBe(2);
    expect(envOf(at({ load: 12 }))).toEqual(['4', '4']);
    expect(envOf(at({ load: 0, testWorkers: 4 }))).toEqual(['4', '4']);
    // Nothing else changes: every step's commands, arguments and env, but for the workers (Playwright's are load-aware too).
    const strip = (p: Plan) => p.steps.map((s) => ({ ...s, run: s.run.map((c) => ({ ...c, args: c.args.filter((a) => !a.startsWith('--workers=')), env: Object.fromEntries(Object.entries(c.env).filter(([k]) => k !== 'HANA_TEST_WORKERS')) })) }));
    expect(strip(at({ load: 12 }))).toEqual(strip(idle));
    expect(busy.steps.filter((s) => s.id !== 'unit' && s.id !== 'unit-api').every((s) => s.run.every((c) => !('HANA_TEST_WORKERS' in c.env)))).toBe(true);
    // A pass carries across loads (--resume): the workers are not part of a step's fingerprint.
    expect(busy.steps.map((s) => V.stepFingerprint(s))).toEqual(idle.steps.map((s) => V.stepFingerprint(s)));
  });

  it('vitest reads the number only under verify (beside HANA_TEST_RETRY=1), as its maxWorkers', () => {
    expect(R.verifyRetry({ HANA_TEST_WORKERS: '3' })).toEqual({});
    expect(R.verifyRetry({ HANA_TEST_RETRY: '1', HANA_TEST_WORKERS: '3' }).maxWorkers).toBe(3);
    expect(R.verifyRetry({ HANA_TEST_RETRY: '1' })).not.toHaveProperty('maxWorkers');
  });

  it('under verify a test\'s limit is 15 s, not vitest\'s 5 s, unless its config sets its own after the spread', () => {
    expect(R.VERIFY_TEST_TIMEOUT).toBe(15_000);
    expect(R.verifyRetry({ HANA_TEST_RETRY: '1' }).testTimeout).toBe(15_000);
    expect(R.verifyRetry({})).not.toHaveProperty('testTimeout');
    // A config's own testTimeout comes after `...verifyRetry()`, so it wins (a longer limit is never cut to 15 s).
    const configs = spawnSync('git', ['ls-files', '*vitest*.config.*', '*vite.config.*'], { cwd: repoRoot, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
    const wrong = configs.filter((f) => {
      const text = readFileSync(join(repoRoot, f), 'utf8');
      const spread = text.indexOf('...verifyRetry()');
      const own = text.indexOf('testTimeout');
      return spread >= 0 && own >= 0 && own < spread;
    });
    expect(configs.length).toBeGreaterThan(30);
    expect(wrong).toEqual([]);
    expect(() => R.verifyRetry({ HANA_TEST_RETRY: '1', HANA_TEST_WORKERS: 'many' })).toThrow(/HANA_TEST_WORKERS must be a whole number/u);
  });
});

describe('one retry for a failing test (D985)', () => {
  const pkgs = V.workspacePackages();
  const reads = V.scanReads(pkgs);
  const full = V.plan({ mode: 'full', files: null, pkgs, reads, cpus: 8, forge: true, evmDeps: true, anvil: true, portBase: 4830 });
  const retries = (id: string) => full.steps.find((s) => s.id === id)!.run.map((c) => c.retry ?? null);

  it('which commands retry, and how: vitest suites, Playwright, the sandbox suite; never the checks that must not', () => {
    expect(Object.fromEntries(full.steps.map((s) => [s.id, s.run.map((c) => c.retry ?? null)]))).toEqual({
      install: [null],
      secrets: [null, null],
      conflicts: [null],
      typecheck: [null],
      contract: [null, null, null, null, null, null],
      'reviewed-near': [null],
      'passkey-diff': [null, null],
      'sandbox-build': [null],
      evm: [null, null, null],
      audit: [null],
      'unit-api': ['vitest'],
      unit: ['vitest'],
      docs: [null, null, null],
      'sandbox-e2e': ['cargo'],
      'sandbox-governance': ['cargo'],
      sandbox: ['cargo', 'vitest'],
      'sandbox-rest': ['cargo', null],
      anvil: ['vitest'],
      'anvil-preview': ['vitest'],
      pack: [null],
      e2e: ['playwright'],
      'e2e-firefox': ['playwright'],
      'e2e-webkit': ['playwright'],
    });
    // vitest's retry is switched on by the env scripts/vitest-retry.mjs reads, on those commands only.
    for (const s of full.steps) for (const c of s.run) expect(c.env.HANA_TEST_RETRY === '1', `${s.id} ${c.cmd}`).toBe(c.retry === 'vitest');
    for (const id of ['e2e', 'e2e-firefox', 'e2e-webkit']) expect(full.steps.find((s) => s.id === id)!.run[0]!.args).toEqual(expect.arrayContaining(['--retries=1', '--reporter=list,json,../../scripts/playwright-tests.mjs']));
    // No Playwright retry anywhere else, and the docs checks run without the retry env.
    for (const s of full.steps.filter((x) => !x.id.startsWith('e2e'))) for (const c of s.run) expect(c.args.some((a) => a.startsWith('--retries')), s.id).toBe(false);
    expect(retries('docs')).toEqual([null, null, null]);
  });

  it('the runner records go beside the step\'s log, one per command', () => {
    expect(V.retryEnv({ cmd: 'pnpm', args: [], cwd: '.', env: {}, retry: 'vitest' }, '/l/unit.log', 0)).toEqual({ HANA_VERIFY_TEST_LOG: '/l/unit.log.0.tests.jsonl' });
    expect(V.retryEnv({ cmd: 'pnpm', args: [], cwd: '.', env: {}, retry: 'playwright' }, '/l/e2e.log', 0)).toEqual({ PLAYWRIGHT_JSON_OUTPUT_FILE: '/l/e2e.log.0.playwright.json', HANA_VERIFY_TEST_LOG: '/l/e2e.log.0.tests.jsonl' });
    expect(V.retryEnv({ cmd: 'cargo', args: [], cwd: '.', env: {}, retry: 'cargo' }, '/l/s.log', 1)).toEqual({});
    expect(V.retryEnv({ cmd: 'pnpm', args: [], cwd: '.', env: {} }, '/l/s.log', 1)).toEqual({});
  });

  it('vitest: the records scripts/vitest-retry.mjs writes', () => {
    const lines = [
      { kind: 'flaky', file: 'apps/api/test/a.test.ts', test: 'a > b', retries: 1 },
      { file: 'apps/api/test/c.test.ts', test: 'c', retries: 1 },
      { kind: 'failed', file: 'apps/api/test/d.test.ts', test: 'd', retried: true },
      { kind: 'failed', file: 'apps/api/test/e.test.ts', test: 'races', retried: false },
      { kind: 'failed', file: 'apps/api/test/f.test.ts', test: '(the file: boom)', retried: null },
    ];
    const text = `${lines.map((l) => JSON.stringify(l)).join('\n\n')}\n`;
    expect(V.vitestResults(text, () => false)).toEqual({
      flaky: ['apps/api/test/a.test.ts > a > b', 'apps/api/test/c.test.ts > c'],
      races: [],
      failed: ['apps/api/test/d.test.ts > d', 'apps/api/test/e.test.ts > races', 'apps/api/test/f.test.ts > (the file: boom)'],
      // Only a test that failed without its retry: a race test (retry 0). A file that failed outside its tests isn't one.
      neverRetried: ['apps/api/test/e.test.ts > races'],
    });
    // One that looks like a race test without `{ retry: 0 }`: its pass on the retry is a failure, and failing (its retry
    // too) is a never-retried failure, as if it had set it. A file that failed outside its tests still isn't one.
    const asked: string[] = [];
    expect(V.vitestResults(text, (file, test) => (asked.push(`${file} > ${test}`), /\/[ad]\.test/u.test(file)))).toEqual({
      flaky: ['apps/api/test/c.test.ts > c'],
      races: ['apps/api/test/a.test.ts > a > b'],
      failed: ["apps/api/test/a.test.ts > a > b (passed only on its retry, which doesn't count: it looks like a race test)", 'apps/api/test/d.test.ts > d', 'apps/api/test/e.test.ts > races', 'apps/api/test/f.test.ts > (the file: boom)'],
      neverRetried: ['apps/api/test/a.test.ts > a > b', 'apps/api/test/d.test.ts > d', 'apps/api/test/e.test.ts > races'],
    });
    expect(asked).toEqual(['apps/api/test/a.test.ts > a > b', 'apps/api/test/c.test.ts > c', 'apps/api/test/d.test.ts > d']);
    expect(V.vitestResults('')).toEqual({ flaky: [], failed: [], neverRetried: [], races: [] });
    // A line it can't read counts as a never-retried failure: what it was is not known.
    expect(V.vitestResults('{oops')).toEqual({ flaky: [], failed: ['(an unreadable record: {oops)'], neverRetried: ['(an unreadable record: {oops)'], races: [] });
  });

  it('Playwright: the "flaky" tests of its JSON report, with their describe titles and browser', () => {
    const report = {
      suites: [
        {
          title: 'approval-dividers.spec.ts',
          file: 'approval-dividers.spec.ts',
          specs: [
            { title: 'even dividers', file: 'approval-dividers.spec.ts', line: 84, tests: [{ projectName: 'webkit', status: 'flaky' }] },
            { title: 'steady', file: 'approval-dividers.spec.ts', line: 90, tests: [{ projectName: 'webkit', status: 'expected' }] },
          ],
          suites: [{ title: 'at 390 x 844', specs: [{ title: 'inner', file: 'approval-dividers.spec.ts', line: 120, tests: [{ projectName: 'webkit', status: 'flaky' }, { projectName: 'webkit', status: 'unexpected' }] }] }],
        },
      ],
    };
    expect(V.playwrightFlaky(report)).toEqual(['approval-dividers.spec.ts:84 › even dividers [webkit]', 'approval-dividers.spec.ts:120 › at 390 x 844 › inner [webkit]']);
    expect(V.playwrightFlaky({})).toEqual([]);
  });

  it('Playwright: the failed tests, the never-retried ones among them, the failed attempts\' files, and its own counts checked', () => {
    const attempt = (status: string, path?: string) => ({ status, attachments: path ? [{ name: 'trace', contentType: 'application/zip', path }] : [] });
    const report = {
      stats: { expected: 1, unexpected: 2, flaky: 1, skipped: 0 },
      suites: [
        {
          title: 'a.spec.ts',
          specs: [
            { title: 'flaky', file: 'a.spec.ts', line: 1, tests: [{ projectName: 'chromium', status: 'flaky', results: [attempt('failed', '/r/a-flaky/trace.zip'), attempt('passed', '/r/a-flaky-retry1/trace.zip')] }] },
            { title: 'twice', file: 'a.spec.ts', line: 2, tests: [{ projectName: 'chromium', status: 'unexpected', results: [attempt('failed', '/r/a-twice/trace.zip'), attempt('timedOut')] }] },
            { title: 'fine', file: 'a.spec.ts', line: 3, tests: [{ projectName: 'chromium', status: 'expected', results: [attempt('passed', '/r/fine/trace.zip')] }] },
          ],
          suites: [{ title: 'never retried (D985)', specs: [{ title: 'guard', file: 'a.spec.ts', line: 9, tests: [{ projectName: 'chromium', status: 'unexpected', results: [attempt('failed', '/r/guard/trace.zip')] }] }] }],
        },
      ],
    };
    expect(V.playwrightResults(report)).toEqual({
      flaky: ['a.spec.ts:1 › flaky [chromium]'],
      failed: ['a.spec.ts:2 › twice [chromium]', 'a.spec.ts:9 › never retried (D985) › guard [chromium]'],
      neverRetried: ['a.spec.ts:9 › never retried (D985) › guard [chromium]'],
      attachments: ['/r/a-flaky/trace.zip', '/r/a-flaky-retry1/trace.zip', '/r/a-twice/trace.zip', '/r/guard/trace.zip'],
      problem: null,
    });
    // Counts that don't match what's in it: a problem (the step fails).
    expect(V.playwrightResults({ ...report, stats: { ...report.stats, flaky: 0 } }).problem).toBe("its counts (0 flaky, 2 failed) don't match the tests in it (1 flaky, 2 failed)");
    expect(V.playwrightResults({ ...report, stats: { ...report.stats, unexpected: 3 } }).problem).toMatch(/3 failed\) don't match/u);
    expect(V.playwrightResults({ suites: [] }).problem).toMatch(/^its counts \(none\)/u);
  });

  it('Playwright: the attempts file scripts/playwright-tests.mjs writes as each attempt ends', () => {
    const a = (test: string, status: string, retries: number, retry = 0, o: object = {}) => JSON.stringify({ kind: 'attempt', test, status, expected: 'passed', retry, retries, attachments: [`/r/${retry}.zip`], ...o });
    const text = [
      '{"kind":"start"}',
      a('a.spec.ts:1 › flaky [webkit]', 'failed', 1),
      a('a.spec.ts:1 › flaky [webkit]', 'passed', 1, 1),
      a('a.spec.ts:2 › twice [webkit]', 'timedOut', 1),
      a('a.spec.ts:2 › twice [webkit]', 'failed', 1, 1),
      a('a.spec.ts:3 › guard [webkit]', 'failed', 0),
      a('a.spec.ts:4 › fine [webkit]', 'passed', 1),
      a('a.spec.ts:5 › expected to fail [webkit]', 'failed', 0, 0, { expected: 'failed' }),
      // Failed once, then stopped during its retry: a failure, not a never-retried one.
      a('a.spec.ts:6 › cut short [webkit]', 'failed', 1),
      a('a.spec.ts:6 › cut short [webkit]', 'interrupted', 1, 1),
      a('a.spec.ts:7 › only interrupted [webkit]', 'interrupted', 0),
      '{"kind":"end","status":"interrupted"}',
    ].join('\n');
    expect(V.playwrightLogResults(text)).toEqual({
      flaky: ['a.spec.ts:1 › flaky [webkit]'],
      failed: ['a.spec.ts:2 › twice [webkit]', 'a.spec.ts:3 › guard [webkit]', 'a.spec.ts:6 › cut short [webkit]'],
      neverRetried: ['a.spec.ts:3 › guard [webkit]'],
      attachments: ['/r/0.zip', '/r/1.zip', '/r/0.zip', '/r/1.zip', '/r/0.zip', '/r/0.zip'],
    });
    // Can't be read: no file, no start line (the reporter never loaded), a line that isn't a record.
    expect(V.playwrightLogResults(null)).toBeNull();
    expect(V.playwrightLogResults('')).toBeNull();
    expect(V.playwrightLogResults(a('a.spec.ts:3 › guard [webkit]', 'failed', 0))).toBeNull();
    expect(V.playwrightLogResults('{"kind":"start"}\n{"kind":"att')).toBeNull();
    expect(V.playwrightLogResults('{"kind":"start"}\n{"kind":"other"}')).toBeNull();
    expect(V.playwrightLogResults('{"kind":"start"}\n')).toEqual({ flaky: [], failed: [], neverRetried: [], attachments: [] });
  });

  it('the attempts reporter names a test as the JSON report does, and writes nothing without its file', () => {
    const test = { titlePath: () => ['', 'webkit', 'a.spec.ts', 'never retried (D985)', 'guard'], location: { file: '/e2e/tests/a.spec.ts', line: 9 }, expectedStatus: 'passed', retries: 0 };
    const result = { status: 'failed', retry: 0, attachments: [{ name: 'trace', path: '/r/trace.zip' }, { name: 'stdout', body: 'x' }] };
    expect(PW.attemptRecord(test, result, '/e2e/tests')).toEqual({ kind: 'attempt', test: 'a.spec.ts:9 › never retried (D985) › guard [webkit]', status: 'failed', expected: 'passed', retry: 0, retries: 0, attachments: ['/r/trace.zip'] });
    const path = join(testTempDir('hana-verify-pw-log-'), 't.jsonl');
    vi.stubEnv('HANA_VERIFY_TEST_LOG', path);
    const rep = new PW.default();
    rep.onBegin({ rootDir: '/e2e/tests' });
    rep.onTestEnd(test, result);
    rep.onEnd({ status: 'failed' });
    vi.unstubAllEnvs();
    expect(V.playwrightLogResults(readFileSync(path, 'utf8'))).toEqual({ flaky: [], failed: ['a.spec.ts:9 › never retried (D985) › guard [webkit]'], neverRetried: ['a.spec.ts:9 › never retried (D985) › guard [webkit]'], attachments: ['/r/trace.zip'] });
    vi.stubEnv('HANA_VERIFY_TEST_LOG', '');
    new PW.default().onTestEnd(test, result);
    vi.unstubAllEnvs();
  });

  it('stopTree: SIGINT to the group and every descendant, SIGTERM after the grace or as soon as the command ends; at once on SIGTERM when there is no grace', () => {
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      let kids = [11, 12];
      const kill = (pid: number, sig: string) => {
        if (pid === 12 && sig === 'SIGTERM') throw new Error('ESRCH');
        sent.push(`${pid} ${sig}`);
      };
      V.stopTree(10, { grace: 1_000, kill, list: () => kids });
      expect(sent).toEqual(['-10 SIGINT', '11 SIGINT', '12 SIGINT']);
      kids = [13];
      vi.advanceTimersByTime(999);
      expect(sent).toHaveLength(3);
      vi.advanceTimersByTime(1);
      // The descendants seen at the stop and those seen now (12, gone already, is passed over).
      expect(sent.slice(3)).toEqual(['-10 SIGTERM', '11 SIGTERM', '13 SIGTERM']);
      sent.length = 0;
      kids = [11];
      const h = V.stopTree(10, { grace: 1_000, kill, list: () => kids });
      h.finish();
      vi.advanceTimersByTime(5_000);
      expect(sent).toEqual(['-10 SIGINT', '11 SIGINT', '-10 SIGTERM', '11 SIGTERM']);
      sent.length = 0;
      V.stopTree(10, { grace: 0, kill, list: () => kids });
      expect(sent).toEqual(['-10 SIGTERM', '11 SIGTERM']);
      expect(V.STOP_GRACE_MS).toBe(15_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Playwright: the failed attempts\' files are copied beside the log before the next run empties test-results', () => {
    const results = testTempDir('hana-verify-results-');
    mkdirSync(join(results, 'a-guard-chromium'));
    writeFileSync(join(results, 'a-guard-chromium', 'trace.zip'), 'trace');
    writeFileSync(join(results, 'shot.png'), 'png');
    const dir = join(testTempDir('hana-verify-logs-'), 'e2e.log.evidence');
    expect(V.keepEvidence([join(results, 'a-guard-chromium', 'trace.zip'), join(results, 'shot.png'), join(results, 'gone.zip'), join(results, 'shot.png')], dir)).toBe(2);
    expect(readdirSync(dir).sort()).toEqual(['001-a-guard-chromium-trace.zip', `002-${basename(results)}-shot.png`]);
    expect(readFileSync(join(dir, '001-a-guard-chromium-trace.zip'), 'utf8')).toBe('trace');
    expect(V.keepEvidence([join(results, 'gone.zip')], join(results, 'none'))).toBe(0);
    expect(existsSync(join(results, 'none'))).toBe(false);
  });

  // `cargo test --no-fail-fast --lib --test a --test b` with a failing lib test and two failing tests in tests/a.rs
  // (cargo 1.94); the panic message of the lib test prints a fake `failures:` list of its own.
  const cargoOutput = [
    '     Running unittests src/lib.rs (target/debug/deps/vrc-d723bc7c2da7d00a)',
    '',
    'running 2 tests',
    'test t::ok1 ... ok',
    'test t::bad_lib ... FAILED',
    '',
    'failures:',
    '',
    '---- t::bad_lib stdout ----',
    '',
    "thread 't::bad_lib' (142883519) panicked at src/lib.rs:1:63:",
    'x',
    'failures:',
    '    fake',
    'note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace',
    '',
    '',
    'failures:',
    '    t::bad_lib',
    '',
    'test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s',
    '',
    'error: test failed, to rerun pass `--lib`',
    '     Running tests/a.rs (target/debug/deps/a-5cc10021c5a8b472)',
    '',
    'running 3 tests',
    'test good ... ok',
    'test bad_a ... FAILED',
    'test inner::bad_b ... FAILED',
    '',
    'failures:',
    '',
    '---- bad_a stdout ----',
    '',
    "thread 'bad_a' (142883522) panicked at tests/a.rs:2:21:",
    'assertion failed: std::env::var("PASS").is_ok()',
    '',
    '---- inner::bad_b stdout ----',
    '',
    "thread 'inner::bad_b' (142883524) panicked at tests/a.rs:3:33:",
    'assertion failed: std::env::var("PASS").is_ok()',
    '',
    '',
    'failures:',
    '    bad_a',
    '    inner::bad_b',
    '',
    'test result: FAILED. 1 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s',
    '',
    'error: test failed, to rerun pass `--test a`',
    '     Running tests/b.rs (target/debug/deps/b-5fc34065f00a30b0)',
    '',
    'running 1 test',
    'test fine ... ok',
    '',
    'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s',
    '',
    'error: 2 targets failed:',
    '    `--lib`',
    '    `--test a`',
  ].join('\n');

  it('cargo: each failed test by target, from cargo\'s own output', () => {
    expect(V.cargoFailures(cargoOutput)).toEqual([
      { target: ['--lib'], names: ['t::bad_lib'] },
      { target: ['--test', 'a'], names: ['bad_a', 'inner::bad_b'] },
    ]);
  });

  it('cargo: no retry when the failures can\'t all be named for certain', () => {
    // A build error: no test ran.
    expect(V.cargoFailures('error[E0425]: cannot find value `x` in this scope\nerror: could not compile `integration-tests`')).toBeNull();
    // A test binary that crashed (no test result line before cargo's hint).
    expect(V.cargoFailures("running 3 tests\ntest a ... ok\nerror: test failed, to rerun pass `--test e2e`\n\nCaused by:\n  process didn't exit successfully: (signal: 9, SIGKILL)")).toBeNull();
    // A count that doesn't add up (2 failed, 1 named).
    expect(V.cargoFailures('failures:\n    a\n\ntest result: FAILED. 1 passed; 2 failed; 0 ignored;\n\nerror: test failed, to rerun pass `--test e2e`')).toBeNull();
    // One target named, the next crashed.
    expect(V.cargoFailures(`${cargoOutput.split('     Running tests/b.rs')[0]}     Running tests/b.rs\nerror: test failed, to rerun pass \`--test b\``)).toBeNull();
    // Doc tests are never rerun this way; nor is an odd target.
    expect(V.cargoFailures('failures:\n    src/lib.rs - x (line 3)\n\ntest result: FAILED. 0 passed; 1 failed;\n\nerror: test failed, to rerun pass `--doc`')).toBeNull();
    expect(V.cargoFailures('failures:\n    a\n\ntest result: FAILED. 0 passed; 1 failed;\n\nerror: test failed, to rerun pass `--test $(x)`')).toBeNull();
    expect(V.cargoFailures('')).toBeNull();
  });

  it('cargo: the rerun names each failed test exactly, keeps the thread count, and must run exactly those', () => {
    const c: Cmd = { cmd: 'cargo', args: ['test', '--locked', '--no-fail-fast', '--lib', '--test', 'a', '--', '--test-threads=8'], cwd: 'contracts/integration-tests', env: {}, retry: 'cargo' };
    const again = V.cargoRerun(c, { target: ['--test', 'a'], names: ['bad_a', 'inner::bad_b'] });
    expect([again.cmd, ...again.args].join(' ')).toBe('cargo test --locked --test a -- --exact bad_a inner::bad_b --test-threads=8');
    expect(again.cwd).toBe(c.cwd);
    expect(again.retry).toBeUndefined();
    expect(V.cargoRerunPassed('test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 3 filtered out', 2)).toBe(true);
    // A name that matched nothing: fewer ran than failed.
    expect(V.cargoRerunPassed('test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 4 filtered out', 2)).toBe(false);
    expect(V.cargoRerunPassed('test result: ok. 0 passed; 0 failed;', 0 + 1)).toBe(false);
    expect(V.cargoRerunPassed('test result: FAILED. 1 passed; 1 failed;', 2)).toBe(false);
    expect(V.cargoRerunPassed('', 1)).toBe(false);
  });

  // The real runStep, on stand-in commands: a fake `cargo` on PATH, node scripts as vitest and Playwright.
  describe('runStep', () => {
    const bin = testTempDir('hana-verify-fake-bin-');
    // First run: one test fails (or, as FAKE_CARGO says, the binary crashes); a rerun with --exact passes the tests it
    // names, unless FAKE_CARGO=twice (fails again) or nomatch (runs none of them).
    writeFileSync(
      join(bin, 'cargo'),
      `#!/usr/bin/env node
const a = process.argv.slice(2);
const mode = process.env.FAKE_CARGO;
if (a.includes('--exact')) {
  const names = a.slice(a.indexOf('--exact') + 1).filter((x) => !x.startsWith('--'));
  if (mode === 'twice') { console.log('failures:\\n    ' + names[0] + '\\n\\ntest result: FAILED. 0 passed; 1 failed;'); process.exit(101); }
  console.log('test result: ok. ' + (mode === 'nomatch' ? 0 : names.length) + ' passed; 0 failed; 0 ignored;');
  process.exit(0);
}
if (mode === 'pass') { console.log('test result: ok. 3 passed; 0 failed;'); process.exit(0); }
if (mode === 'crash') { console.log('running 3 tests\\nerror: test failed, to rerun pass \`--test e2e\`'); process.exit(101); }
console.log('running 3 tests\\nfailures:\\n    slow_one\\n\\ntest result: FAILED. 2 passed; 1 failed; 0 ignored;\\n\\nerror: test failed, to rerun pass \`--test e2e\`');
process.exit(101);
`,
    );
    chmodSync(join(bin, 'cargo'), 0o755);
    const env = (mode: string) => ({ PATH: `${bin}:${process.env.PATH}`, FAKE_CARGO: mode });
    const cargo = (mode: string): Cmd => ({ cmd: 'cargo', args: ['test', '--locked', '--no-fail-fast', '--test', 'e2e', '--', '--test-threads=8'], cwd: '.', env: env(mode), retry: 'cargo' });
    const stepOf = (run: Cmd[]): Step => ({ id: 's', title: 'step s', phase: 0, lane: 's', run, skip: null });
    const go = async (run: Cmd[]) => {
      const log = join(testTempDir('hana-verify-runstep-'), 's.log');
      const out = await V.runStep(stepOf(run), log).done;
      return { ...out, log: readFileSync(log, 'utf8') };
    };

    it('cargo: a test that fails then passes on its one rerun passes the step, named as flaky', async () => {
      const out = await go([cargo('flaky')]);
      expect(out.ok).toBe(true);
      expect(out.flaky).toEqual(['. --test e2e: slow_one']);
      expect(out.log).toContain('verify: retrying once (D985): --test e2e: slow_one');
      expect(out.log).toContain('$ cargo test --locked --test e2e -- --exact slow_one --test-threads=8');
      expect(out.log).toContain('verify: retry passed: --test e2e');
    });

    it('cargo: a test that fails twice, a rerun that runs nothing, a crash: the step fails', async () => {
      for (const mode of ['twice', 'nomatch', 'crash']) {
        const out = await go([cargo(mode)]);
        expect(out.ok, mode).toBe(false);
        expect(out.failed, mode).toBe('cargo test --locked --no-fail-fast --test e2e -- --test-threads=8');
        expect(out.flaky, mode).toEqual([]);
      }
      expect((await go([cargo('crash')])).log).toContain('verify: no retry: the failed tests could not all be named');
      const twice = await go([cargo('twice')]);
      expect(twice.log).toContain('verify: retry FAILED: --test e2e');
      // What failed, for --resume's record: named when cargo named it; a crash names nothing.
      expect([twice.failures, twice.named, twice.neverRetried]).toEqual([['. --test e2e: slow_one'], true, []]);
      expect([(await go([cargo('crash')])).named, (await go([cargo('crash')])).failures]).toEqual([false, []]);
    });

    it('cargo: a command without `retry` is never rerun (its failed tests are still named)', async () => {
      const out = await go([{ ...cargo('flaky'), retry: undefined }]);
      expect(out.ok).toBe(false);
      expect(out.log).not.toContain('retrying once');
      expect([out.failures, out.named]).toEqual([['. --test e2e: slow_one'], true]);
    });

    it('vitest: a retry never saves a test that looks like a race test: the step fails, and no resume goes past it', async () => {
      const root = testTempDir('hana-verify-race-');
      // The source verify judges is the repo's own: a real race test (its describe set retry 0, so only a record made up
      // here says it was retried), a real test beside it in time only, and a file that isn't there.
      const passedOnRetry = (file: string, test: string): Cmd => ({ cmd: 'node', args: ['-e', `require("fs").appendFileSync(process.env.HANA_VERIFY_TEST_LOG, ${JSON.stringify(`${JSON.stringify({ kind: 'flaky', file, test, retries: 1 })}\n`)})`], cwd: '.', env: {}, retry: 'vitest' });
      const source = readFileSync(join(repoRoot, 'apps/api/test/owner-actions.test.ts'), 'utf8');
      const title = /it\('(relays concurrent copies of one owner token only once[^']*)'/u.exec(source)![1]!;
      for (const [file, test] of [['apps/api/test/owner-actions.test.ts', title], ['apps/api/test/no-such.test.ts', 'anything']] as const) {
        const s = stepOf([passedOnRetry(file, test)]);
        const log = join(root, `${test.length}.log`);
        const out = await V.runStep(s, log).done;
        expect([out.ok, out.flaky, out.neverRetried]).toEqual([false, [], [`${file} > ${test}`]]);
        expect(readFileSync(log, 'utf8')).toContain("which doesn't count for a test that looks like a race test");
        expect(V.failureRecords([s], new Map([['s', { result: 'FAIL', ms: 1, start: 0, out }]]), { run: 'r', logDir: root })[0]!.refuses).toMatch(/^a never-retried test failed/u);
      }
      const plain = await go([passedOnRetry('packages/brand/test/brand.test.ts', 'no title in it')]);
      expect([plain.ok, plain.flaky]).toEqual([true, ['packages/brand/test/brand.test.ts > no title in it']]);
    });

    const writeJson = (value: unknown) => `require("fs").writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, ${JSON.stringify(JSON.stringify(value))})`;
    const report = (tests: { status: string; results?: { status: string; attachments?: { path: string }[] }[] }[]) => ({
      stats: { flaky: tests.filter((t) => t.status === 'flaky').length, unexpected: tests.filter((t) => t.status === 'unexpected').length },
      suites: [{ title: 'x.spec.ts', specs: tests.map((t, i) => ({ title: `t${i}`, file: 'x.spec.ts', line: i + 1, tests: [{ projectName: 'webkit', ...t }] })) }],
    });

    it('vitest and Playwright: what they record is the step\'s flaky list; a Playwright run without its report fails', async () => {
      const vitest: Cmd = { cmd: 'node', args: ['-e', 'require("fs").appendFileSync(process.env.HANA_VERIFY_TEST_LOG, JSON.stringify({ kind: "flaky", file: "packages/brand/test/brand.test.ts", test: "a > b", retries: 1 }) + "\\n")'], cwd: '.', env: {}, retry: 'vitest' };
      const pw: Cmd = { cmd: 'node', args: ['-e', writeJson(report([{ status: 'flaky' }]))], cwd: '.', env: {}, retry: 'playwright' };
      const out = await go([vitest, pw]);
      expect(out.ok).toBe(true);
      expect(out.flaky).toEqual(['packages/brand/test/brand.test.ts > a > b', 'x.spec.ts:1 › t0 [webkit]']);
      const none = await go([{ ...pw, args: ['-e', ''] }]);
      expect(none.ok).toBe(false);
      expect(none.log).toContain("Playwright's JSON report is missing");
      const bad = await go([{ ...pw, args: ['-e', 'require("fs").writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, "{")'] }]);
      expect(bad.ok).toBe(false);
      expect(bad.log).toContain("Playwright's JSON report is unreadable");
      // Its own count of flaky tests says 2, the tests in it 1: the step fails, and nothing it names is relied on.
      const off = await go([{ ...pw, args: ['-e', writeJson({ ...report([{ status: 'flaky' }]), stats: { flaky: 2, unexpected: 0 } })] }]);
      expect([off.ok, off.named]).toEqual([false, false]);
      expect(off.log).toContain("Playwright's JSON report: its counts (2 flaky, 0 failed) don't match the tests in it (1 flaky, 0 failed)");
      // A command without `retry` gets neither file, nor the retry's switch, even when they are set around verify (in the
      // shell, or by the verify these tests run inside).
      const probe = 'process.exit(process.env.HANA_VERIFY_TEST_LOG || process.env.PLAYWRIGHT_JSON_OUTPUT_FILE || process.env.HANA_TEST_RETRY ? 1 : 0)';
      vi.stubEnv('HANA_VERIFY_TEST_LOG', '/outer/tests.jsonl');
      vi.stubEnv('PLAYWRIGHT_JSON_OUTPUT_FILE', '/outer/report.json');
      vi.stubEnv('HANA_TEST_RETRY', '1');
      try {
        const plain = await go([{ cmd: 'node', args: ['-e', probe], cwd: '.', env: {} }]);
        expect(plain.ok).toBe(true);
        expect(plain.flaky).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
      }
      expect(V.inheritedEnv({ HOME: '/h', HANA_TEST_RETRY: '1', HANA_VERIFY_TEST_LOG: '/x', PLAYWRIGHT_JSON_OUTPUT_FILE: '/y', HANA_TEST_WORKERS: '3' })).toEqual({ HOME: '/h' });
    });

    // A stand-in Playwright: writes the attempts file as scripts/playwright-tests.mjs does, then waits to be stopped.
    // On SIGINT it writes its JSON report when `report` is set (as Playwright does), and ignores it when `deaf` is set.
    const standIn = (o: { lines?: unknown[]; report?: unknown; deaf?: boolean }): Cmd => ({
      cmd: 'node',
      args: [
        '-e',
        [
          'const fs = require("fs");',
          `for (const l of ${JSON.stringify(o.lines ?? [])}) fs.appendFileSync(process.env.HANA_VERIFY_TEST_LOG, JSON.stringify(l) + "\\n");`,
          // Deaf: it notes the SIGINT (its pid, in <log>.sigint) and carries on.
          `process.on("SIGINT", () => { ${o.deaf ? 'fs.writeFileSync(process.env.HANA_VERIFY_TEST_LOG + ".sigint", String(process.pid));' : `${o.report ? writeJson(o.report) : ''}; process.exit(130);`} });`,
          'fs.writeFileSync(process.env.HANA_VERIFY_TEST_LOG + ".ready", "");',
          'setInterval(() => {}, 1000);',
        ].join('\n'),
      ],
      cwd: '.',
      env: {},
      retry: 'playwright',
    });
    /** A started step, once its command is ready to be stopped. */
    const readyStep = async (c: Cmd, o: { grace?: number; after?: After } = {}) => {
      const log = join(testTempDir('hana-verify-runstep-'), 's.log');
      const r = V.runStep(stepOf([c]), log, { grace: 15_000, ...o });
      await vi.waitFor(() => expect(existsSync(`${log}.0.tests.jsonl.ready`)).toBe(true), { timeout: 10_000 });
      return { r, attempts: `${log}.0.tests.jsonl` };
    };
    const stopWhenReady = async (c: Cmd) => {
      const { r } = await readyStep(c);
      r.stop();
      return r.done;
    };
    /** The stop's grace, held by the test: stopTree's timer is captured, and runs out only when the test fires it. */
    const heldGrace = () => {
      const g: { ms: number | null; fire: (() => void) | null; cleared: boolean; after: After } = {
        ms: null,
        fire: null,
        cleared: false,
        after: (fn, ms) => {
          g.ms = ms;
          g.fire = fn;
          return () => {
            g.cleared = true;
          };
        },
      };
      return g;
    };
    const attempt = (test: string, status: string, retries: number, retry = 0) => ({ kind: 'attempt', test, status, expected: 'passed', retry, retries, attachments: [] });

    it('stopped: a never-retried test that had failed is named from the attempts file, though Playwright wrote no report', async () => {
      const out = await stopWhenReady(standIn({ lines: [{ kind: 'start' }, attempt('a.spec.ts:9 › guard [chromium]', 'failed', 0), attempt('a.spec.ts:3 › t [chromium]', 'passed', 1)] }));
      expect([out.ok, out.failures, out.neverRetried, out.named, out.unread]).toEqual([false, ['a.spec.ts:9 › guard [chromium]'], ['a.spec.ts:9 › guard [chromium]'], true, false]);
    });

    it('stopped before any result could be read (no attempts file, no report): unread, which refuses a resume', async () => {
      const out = await stopWhenReady({ ...standIn({}), args: ['-e', 'require("fs").writeFileSync(process.env.HANA_VERIFY_TEST_LOG + ".ready", ""); process.on("SIGINT", () => process.exit(130)); setInterval(() => {}, 1000);'] });
      expect([out.ok, out.failures, out.named, out.unread]).toEqual([false, [], false, true]);
    });

    // The grace is the test's (heldGrace), never the wall clock: the one test that waited out a real 1.5 s grace and
    // timed two child processes against 5 s passed only on a retry at a load average of 48 (2026-12-09).
    it('stop: SIGINT first (Playwright writes its report on it): one that ends on it is never sent SIGTERM by the grace', async () => {
      const report = { stats: { flaky: 0, unexpected: 0 }, suites: [] };
      const g = heldGrace();
      const { r } = await readyStep(standIn({ lines: [{ kind: 'start' }], report }), { grace: V.STOP_GRACE_MS, after: g.after });
      r.stop();
      const polite = await r.done;
      expect([polite.named, polite.unread]).toEqual([false, false]);
      // The grace was armed for its full length and cleared when the command ended: it never ran out.
      expect([g.ms, g.cleared]).toEqual([V.STOP_GRACE_MS, true]);
    });

    it('stop: SIGTERM after the grace to one that ignores SIGINT', async () => {
      const g = heldGrace();
      const { r, attempts } = await readyStep(standIn({ lines: [{ kind: 'start' }], deaf: true }), { grace: V.STOP_GRACE_MS, after: g.after });
      let ended = false;
      void r.done.then(() => (ended = true));
      r.stop();
      await vi.waitFor(() => expect(existsSync(`${attempts}.sigint`)).toBe(true), { timeout: 10_000 });
      // It had the SIGINT and is still running: only the grace's end stops it.
      const pid = Number(readFileSync(`${attempts}.sigint`, 'utf8'));
      expect(() => process.kill(pid, 0)).not.toThrow();
      expect([ended, g.ms, g.cleared]).toEqual([false, V.STOP_GRACE_MS, false]);
      g.fire!();
      const deaf = await r.done;
      expect(deaf.ok).toBe(false);
      expect(() => process.kill(pid, 0)).toThrow();
    });

    it('a failed step names its failed tests and the never-retried ones, and keeps the failed attempts\' traces', async () => {
      const results = testTempDir('hana-verify-pw-results-');
      writeFileSync(join(results, 'trace.zip'), 'trace');
      const pw: Cmd = {
        cmd: 'node',
        args: ['-e', `${writeJson(report([{ status: 'flaky', results: [{ status: 'failed', attachments: [{ path: join(results, 'trace.zip') }] }, { status: 'passed' }] }, { status: 'unexpected', results: [{ status: 'failed' }] }]))}; process.exit(1)`],
        cwd: '.',
        env: {},
        retry: 'playwright',
      };
      const out = await go([pw]);
      expect([out.ok, out.failures, out.neverRetried, out.named]).toEqual([false, ['x.spec.ts:2 › t1 [webkit]'], ['x.spec.ts:2 › t1 [webkit]'], true]);
      expect(out.evidence).toMatch(/s\.log\.evidence$/u);
      expect(readdirSync(out.evidence!)).toEqual([`001-${basename(results)}-trace.zip`]);
      const vitest: Cmd = {
        cmd: 'node',
        args: ['-e', 'const fs = require("fs"); fs.appendFileSync(process.env.HANA_VERIFY_TEST_LOG, JSON.stringify({ kind: "failed", file: "apps/x/test/r.test.ts", test: "races", retried: false }) + "\\n"); process.exit(1)'],
        cwd: '.',
        env: {},
        retry: 'vitest',
      };
      expect(await go([vitest])).toMatchObject({ ok: false, failures: ['apps/x/test/r.test.ts > races'], neverRetried: ['apps/x/test/r.test.ts > races'], named: true });
      // A vitest command that failed without a failed test named (a crash before any test): not named.
      expect(await go([{ ...vitest, args: ['-e', 'process.exit(1)'] }])).toMatchObject({ ok: false, failures: [], named: false });
    });
  });

  it('the summary: a step\'s count of flaky tests, and the loud block at the end naming each', () => {
    expect(V.passResult([])).toBe('pass');
    expect(V.passResult(['a', 'b'])).toBe('pass (2 passed only on a retry)');
    const st = (id: string): Step => ({ id, title: `step ${id}`, phase: 0, lane: id, run: [], skip: null });
    const results = new Map<string, Result>([
      ['a', { result: 'pass', ms: 1, start: 0, flaky: [] }],
      ['b', { result: 'pass (1 passed only on a retry)', ms: 1, start: 0, flaky: ['x.spec.ts:3 › t [webkit]'], evidence: '/tmp/v/b.log.evidence' }],
      ['c', { result: 'pass (1 passed only on a retry), carried over (2026-12-08T10:00:00.000Z)', ms: 0, start: 0, flaky: ['test/a.test.ts > a'], carried: true }],
    ]);
    const report = V.flakyReport([st('a'), st('b'), st('c')], results)!;
    expect(report).toContain('!!! PASSED ONLY ON A RETRY: 2 tests failed once, then passed on the one retry.');
    expect(report).toContain('!!!   step b: x.spec.ts:3 › t [webkit]');
    expect(report).toContain('!!!   step c (an earlier run): test/a.test.ts > a');
    expect(report).toContain("!!!   step b: the failed attempts' traces and screenshots: /tmp/v/b.log.evidence");
    expect(V.flakyReport([st('a')], results)).toBeNull();
    // A carried step takes no time in the table.
    expect(V.summaryRows([st('c')], results, null, 5).slice(0, 1)).toEqual([['step c', 'pass (1 passed only on a retry), carried over (2026-12-08T10:00:00.000Z)', '', '']]);
    expect(V.summaryRows([st('c')], results, null, 5).at(-1)).toEqual(['steps added up', '', '', '0.0s']);
  });
});

type RetryModule = {
  verifyRetry(env?: Record<string, string | undefined>): { retry?: number; testTimeout?: number; reporters?: unknown[]; maxWorkers?: number };
  VERIFY_TEST_TIMEOUT: number;
  parseTestWorkers(value: string | undefined): number | null;
  retryReporter(path: string | null, root?: string): { onTestCaseResult(t: unknown): void; onTestRunEnd(modules: unknown[], unhandled?: unknown[]): void };
};
const R = await load<RetryModule>('vitest-retry.mjs');

describe('every vitest suite takes verify\'s one retry, and only under verify (D985)', () => {

  it('each vitest command of each package runs a config that spreads verifyRetry() into its test options', () => {
    const missing: string[] = [];
    let checked = 0;
    for (const p of V.workspacePackages()) {
      const scripts = (JSON.parse(readFileSync(join(repoRoot, p.dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
      for (const [name, script] of Object.entries(scripts)) {
        for (const m of script.matchAll(/vitest run(?: -c (\S+))?/gu)) {
          const config = m[1] ?? ['vitest.config.ts', 'vitest.config.mts', 'vite.config.ts'].find((f) => existsSync(join(repoRoot, p.dir, f)));
          checked++;
          if (!config || !readFileSync(join(repoRoot, p.dir, config), 'utf8').includes('...verifyRetry()')) missing.push(`${p.dir} ${name}: ${config ?? 'no config'}`);
        }
      }
    }
    expect(missing).toEqual([]);
    expect(checked).toBeGreaterThan(30);
  });

  it('off unless HANA_TEST_RETRY=1: no retry and the package\'s own reporters', () => {
    expect(R.verifyRetry({})).toEqual({});
    expect(R.verifyRetry({ HANA_TEST_RETRY: '' })).toEqual({});
    expect(R.verifyRetry({ HANA_TEST_RETRY: '0' })).toEqual({});
    const on = R.verifyRetry({ HANA_TEST_RETRY: '1' });
    expect(on.retry).toBe(1);
    expect(on.reporters?.[0]).toBe('default');
    for (const bad of ['2', 'true', 'yes']) expect(() => R.verifyRetry({ HANA_TEST_RETRY: bad }), bad).toThrow(/one retry at most/u);
  });

  it('its reporter writes each test that passed only on its retry and each that failed, named from the repo root', () => {
    const path = join(testTempDir('hana-verify-tests-'), 't.jsonl');
    const rep = R.retryReporter(path, '/repo');
    const tc = (state: string, d: { flaky: boolean; retryCount: number }, errors?: { message?: string }[]) => ({ fullName: 'a > b', module: { moduleId: '/repo/apps/api/test/a.test.ts' }, result: () => ({ state, ...(errors ? { errors } : {}) }), diagnostic: () => d });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    rep.onTestCaseResult(tc('passed', { flaky: false, retryCount: 0 }));
    expect(existsSync(path)).toBe(false);
    rep.onTestCaseResult(tc('passed', { flaky: true, retryCount: 1 }));
    expect(log).toHaveBeenCalledWith('verify: PASSED ONLY ON A RETRY: apps/api/test/a.test.ts > a > b');
    // The failed try's error, as vitest keeps it on a test that passed on its retry: its first line, said and kept.
    rep.onTestCaseResult(tc('passed', { flaky: true, retryCount: 1 }, [{ message: 'Test timed out in 5000ms.\nIf this is a long-running test…' }]));
    expect(log).toHaveBeenLastCalledWith('verify: PASSED ONLY ON A RETRY: apps/api/test/a.test.ts > a > b (the failed try: Test timed out in 5000ms.)');
    expect(readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { error?: string }).map((l) => l.error)).toEqual([undefined, 'Test timed out in 5000ms.']);
    log.mockRestore();
    rep.onTestCaseResult(tc('failed', { flaky: false, retryCount: 1 }));
    rep.onTestCaseResult(tc('failed', { flaky: false, retryCount: 0 }));
    rep.onTestRunEnd([{ moduleId: '/repo/apps/api/test/c.test.ts', errors: () => [{ message: 'boom\nat x' }] }, { moduleId: '/repo/apps/api/test/d.test.ts', errors: () => [] }], [{ message: 'stray' }]);
    expect(V.vitestResults(readFileSync(path, 'utf8'), () => false)).toEqual({
      races: [],
      flaky: ['apps/api/test/a.test.ts > a > b', 'apps/api/test/a.test.ts > a > b'],
      failed: ['apps/api/test/a.test.ts > a > b', 'apps/api/test/a.test.ts > a > b', 'apps/api/test/c.test.ts > (the file: boom)', '(outside any test) > stray'],
      neverRetried: ['apps/api/test/a.test.ts > a > b'],
    });
  });
});

describe('--full --resume: what a run keeps and carries (D985)', () => {
  const pkgs = V.workspacePackages();
  const reads = V.scanReads(pkgs);
  const planAt = (o: { portBase?: number; workers?: number | null; cpus?: number } = {}) =>
    V.plan({ mode: 'full', files: null, pkgs, reads, cpus: o.cpus ?? 8, forge: true, evmDeps: true, anvil: true, portBase: o.portBase ?? 4830, workers: o.workers });
  const fingerprints = (p: Plan) => Object.fromEntries(p.steps.map((s) => [s.id, V.stepFingerprint(s)]));
  const clean: State = { head: 'a'.repeat(40), tree: 'b'.repeat(40), clean: true, dir: '/git/hana-verify' };
  const now = Date.parse('2026-12-08T12:00:00Z');

  it("a step's fingerprint: the same at another port base or worker count; another when a command, its env or its retry changes", () => {
    expect(fingerprints(planAt({ portBase: 7430, workers: 3 }))).toEqual(fingerprints(planAt()));
    const s = planAt().steps.find((x) => x.id === 'e2e')!;
    const fp = V.stepFingerprint(s);
    const changed = (run: Cmd[]) => V.stepFingerprint({ ...s, run });
    expect(changed([{ ...s.run[0]!, args: [...s.run[0]!.args, '--grep', 'x'] }])).not.toBe(fp);
    expect(changed([{ ...s.run[0]!, env: { ...s.run[0]!.env, HANA_E2E_NO_REUSE: '0' } }])).not.toBe(fp);
    expect(changed([{ ...s.run[0]!, retry: undefined }])).not.toBe(fp);
    expect(changed([{ ...s.run[0]!, cwd: 'apps' }])).not.toBe(fp);
    expect(V.stepFingerprint({ ...s, title: 'other' })).not.toBe(fp);
  });

  it('the tools fingerprint: every tool version, in the checkout and each crate', () => {
    const versions = new Map<string, string>();
    const version = (cmd: string, args: string[], cwd: string) => versions.get(`${cmd} ${args.join(' ')}`) ?? `${cmd} 1.0 in ${cwd.slice(repoRoot.length)}`;
    const fp = () => V.toolFingerprint({ version });
    const base = fp();
    expect(fp()).toBe(base);
    for (const t of V.TOOL_VERSIONS) {
      versions.set(`${t.cmd} ${t.args.join(' ')}`, 'other');
      expect(fp(), `${t.cmd} ${t.args.join(' ')}`).not.toBe(base);
      versions.clear();
    }
  });

  it('the settings fingerprint: every environment variable by its value\'s hash, the files some name; not the ignored ones', () => {
    const env = { HOME: '/home/me', LANG: 'en_GB.UTF-8', NEAR_SANDBOX_BIN_PATH: '/bin/sandbox' };
    const fp = (extra: Record<string, string | undefined> = {}, hash = 'h1') => V.settingsFingerprint({ env: { ...env, ...extra }, fileHash: () => hash });
    const base = fp();
    expect(base.names).toEqual(['HOME', 'LANG', 'NEAR_SANDBOX_BIN_PATH']);
    expect(base.hash).toMatch(/^[0-9a-f]{64}$/u);
    // Any variable counts, by value: those the reviewer named, and ones nobody listed.
    for (const k of ['RUSTC', 'RUSTC_WRAPPER', 'RUST_MIN_STACK', 'RUSTFLAGS', 'USAGE_TEST_DATABASE_URL', 'SPUTNIK_DAO_WASM', 'SECRET_SCAN_CONFIG', 'PASSKEY_FUZZ_ROUNDS', 'TZ', 'LC_ALL', 'LC_CTYPE', 'CI', 'NODE_OPTIONS', 'CARGO_TARGET_DIR', 'PLAYWRIGHT_BROWSERS_PATH', 'HANA_E2E_STRICT', 'SOME_NEW_SETTING']) {
      expect(fp({ [k]: '1' }).hash, k).not.toBe(base.hash);
    }
    expect(fp({ LANG: 'C' }).hash).not.toBe(base.hash);
    // A file one names: its contents count (the same path, another binary).
    expect(fp({}, 'h2').hash).not.toBe(base.hash);
    for (const k of V.FINGERPRINT_FILES) expect(fp({ [k]: '/x' }, 'h2').hash, k).not.toBe(fp({ [k]: '/x' }, 'h3').hash);
    expect(V.FINGERPRINT_FILES).toEqual(['NEAR_SANDBOX_BIN_PATH', 'SPUTNIK_DAO_WASM', 'SECRET_SCAN_CONFIG']);
    // Not where stacks listen, the workers, the lock, the retry's own; nor the shell's and terminal's bookkeeping.
    for (const k of V.FINGERPRINT_ENV_IGNORED) expect(fp({ [k]: '7' }).hash, k).toBe(base.hash);
    for (const k of ['npm_lifecycle_event', 'WARP_TERMINAL_SESSION_UUID', 'CLAUDE_CODE_SESSION_ID', 'ITERM_SESSION_ID']) expect(fp({ [k]: '7' }).hash, k).toBe(base.hash);
    expect(V.FINGERPRINT_ENV_IGNORED).toEqual(expect.arrayContaining(['HANA_E2E_PORT_BASE', 'HANA_E2E_WORKERS', 'HANA_VERIFY_NO_LOCK', 'HANA_VERIFY_LOCK_STALE_MIN', 'HANA_VERIFY_LOCK_WAIT_MIN', 'HANA_TEST_RETRY', 'HANA_VERIFY_TEST_LOG', 'PATH', 'PWD', 'SHLVL', 'TERM']));
    // Values are never kept: only the hash and the names.
    expect(JSON.stringify(fp({ SECRET_THING: 'hunter2' }))).not.toContain('hunter2');
  });

  const steps = planAt().steps;
  const prep = (o: Partial<Parameters<VerifyModule['prepareParts']>[0]> = {}) =>
    V.prepareParts({ mode: 'full', resume: true, before: clean, checkout: '/repo', tools: () => 'tools-1', settings: () => ({ hash: 'settings-1', names: ['HOME'] }), steps, now, read: () => null, ...o });
  const failureOf = (o: Partial<FailureRecord> = {}): FailureRecord => ({ step: 'e2e', title: 'Playwright (chromium)', run: 'r1', tests: ['demo-gas-free.spec.ts:118 › x [chromium]'], log: '/t/e2e.log', evidence: null, refuses: null, ...o });
  const recordOf = (ids: string[], o: { tools?: string; checkout?: string; commit?: string; hoursAgo?: number; failures?: FailureRecord[] } = {}) => ({
    kind: 'verify --full parts',
    version: 2,
    tree: clean.tree,
    commit: o.commit ?? clean.head,
    checkout: o.checkout ?? '/repo',
    tools: o.tools ?? 'tools-1',
    settings: 'settings-1',
    settingNames: ['HOME'],
    failures: o.failures ?? [],
    steps: Object.fromEntries(
      ids.map((id) => [id, { fingerprint: V.stepFingerprint(steps.find((s) => s.id === id)!), startedAt: new Date(now - (o.hoursAgo ?? 1) * 3_600_000 - 60_000).toISOString(), finishedAt: new Date(now - (o.hoursAgo ?? 1) * 3_600_000).toISOString(), run: 'r1', flaky: [] }]),
    ),
  });

  it('keeps nothing outside --full, outside git, or on a tree with changes (and asks for no tool versions then)', () => {
    const tools = vi.fn(() => 'tools-1');
    expect(prep({ mode: 'default', tools }).parts).toBeNull();
    expect(prep({ before: null, tools })).toMatchObject({ parts: null, notes: ['not a git checkout: this run\'s passes are not kept and none is carried over'] });
    const dirty = prep({ before: { ...clean, clean: false }, tools });
    expect(dirty.parts).toBeNull();
    expect(dirty.carried.size).toBe(0);
    expect(dirty.notes[0]).toMatch(/uncommitted or untracked changes: this run's passes are not kept and none is carried over \(--resume needs a clean tree\)/u);
    expect(tools).not.toHaveBeenCalled();
  });

  it('a plain --full starts the record afresh: nothing carried, whatever an earlier run left', () => {
    const p = prep({ resume: false, read: () => recordOf(['typecheck', 'unit'], { failures: [failureOf()] }) });
    expect(p.parts).toMatchObject({ tree: clean.tree, commit: clean.head, checkout: '/repo', tools: 'tools-1', settings: 'settings-1', settingNames: ['HOME'], steps: {}, failures: [] });
    expect(p.carried.size).toBe(0);
    expect(p.notes).toEqual([]);
    expect(p.fingerprints.size).toBe(steps.filter((s) => !s.skip).length);
  });

  it('a plain --full keeps an earlier failure that refuses a resume, for the whole tree (another commit of it too)', () => {
    const refusing = failureOf({ refuses: 'a never-retried test failed (approval.spec.ts:1 › y)' });
    const p = prep({ resume: false, read: () => recordOf(['typecheck'], { failures: [failureOf({ step: 'unit' }), refusing] }) });
    expect([p.carried.size, p.parts!.steps, p.parts!.failures]).toEqual([0, {}, [refusing]]);
    expect(p.notes).toEqual(['--full: kept in the record until one run passes every step by itself: Playwright (chromium): a never-retried test failed (approval.spec.ts:1 › y)']);
    expect(prep({ resume: false, read: () => recordOf([], { commit: 'c'.repeat(40), failures: [refusing] }) }).parts!.failures).toEqual([refusing]);
  });

  it('an amend keeps the tree, and the failure: never-retried failure on A; amend to B; --full on B fails elsewhere; --resume on B is refused', () => {
    let record: unknown = null;
    const store = { read: () => (record ? (structuredClone(record) as { failures: FailureRecord[] }) : null), save: (p: object) => (record = structuredClone(p)) };
    const onB: State = { ...clean, head: 'e'.repeat(40) };
    const race = failureOf({ step: 'unit', title: 'unit tests', run: 'r1', refuses: 'a never-retried test failed (apps/api/test/r.test.ts > races)' });
    record = { ...recordOf(['install', 'typecheck']), failures: [race] };
    const second = prep({ resume: false, before: onB, read: store.read });
    expect((second.parts as unknown as { commit: string }).commit).toBe(onB.head);
    const k = V.passKeeper({ before: onB, parts: second.parts as never, fingerprints: second.fingerprints, runId: 'r2', state: () => onB, save: store.save, read: store.read, log: () => {} });
    k.onPass(steps.find((x) => x.id === 'typecheck')!, { startedAt: new Date(now - 60_000).toISOString(), finishedAt: new Date(now).toISOString(), flaky: [] });
    k.finish([failureOf({ run: 'r2' })]);
    const third = prep({ before: onB, read: store.read });
    expect(third.carried.size).toBe(0);
    expect(third.notes[0]).toMatch(/^--resume: nothing carried over: an earlier run left a failure no resume may pass over: unit tests: a never-retried test failed/u);
  });

  it('--resume carries what still counts, starts the record with only that, and says what runs again and why', () => {
    const p = prep({ read: () => recordOf(['install', 'typecheck', 'unit', 'e2e-webkit']) });
    expect([...p.carried.keys()]).toEqual(['typecheck', 'unit', 'e2e-webkit']);
    expect(Object.keys(p.parts!.steps)).toEqual(['typecheck', 'unit', 'e2e-webkit']);
    expect(p.notes).toEqual(['--resume: install runs again: always runs again', `--resume: 3 of ${steps.filter((s) => !s.skip).length} steps carried over from earlier runs; ${steps.filter((s) => !s.skip).length - 3} run now`]);
  });

  it('--resume keeps the earlier runs\' failures in the record and says them; one that refuses a resume makes it a plain --full', () => {
    const p = prep({ read: () => recordOf(['typecheck'], { failures: [failureOf()] }) });
    expect([...p.carried.keys()]).toEqual(['typecheck']);
    expect(p.parts!.failures).toEqual([failureOf()]);
    expect(p.notes.at(-1)).toBe('--resume: failed in an earlier run (kept in the record if this run passes): Playwright (chromium): demo-gas-free.spec.ts:118 › x [chromium]');
    const refused = prep({ read: () => recordOf(['typecheck'], { failures: [failureOf({ refuses: 'a never-retried test failed (approval.spec.ts:1 › y)' })] }) });
    expect(refused.carried.size).toBe(0);
    // The failure that refused it stays in the new record.
    expect(refused.parts!.failures).toEqual([failureOf({ refuses: 'a never-retried test failed (approval.spec.ts:1 › y)' })]);
    expect(refused.notes).toEqual([
      '--resume: nothing carried over: an earlier run left a failure no resume may pass over: Playwright (chromium): a never-retried test failed (approval.spec.ts:1 › y); that needs one run of `corepack pnpm verify --full` that passes every step by itself; every step runs, as a plain --full',
      '--resume: kept in the record until one run passes every step by itself: Playwright (chromium): a never-retried test failed (approval.spec.ts:1 › y)',
    ]);
  });

  it('--resume carries nothing for another commit with the same tree', () => {
    const p = prep({ read: () => recordOf(['typecheck'], { commit: 'c'.repeat(40) }) });
    expect(p.carried.size).toBe(0);
    expect(p.notes[0]).toBe(`--resume: nothing carried over: the passes are for commit cccccccccccc, not this one (aaaaaaaaaaaa); every step runs, as a plain --full`);
  });

  it('--resume carries nothing for other tools, another checkout or stale passes', () => {
    expect(prep({ read: () => recordOf(['typecheck'], { tools: 'tools-0' }) }).notes[0]).toMatch(/^--resume: nothing carried over: the tools changed/u);
    expect(prep({ settings: () => ({ hash: 'settings-2', names: ['HOME', 'RUSTC_WRAPPER'] }), read: () => recordOf(['typecheck']) }).notes[0]).toMatch(/^--resume: nothing carried over: the environment changed since \(set now: RUSTC_WRAPPER\)/u);
    expect(prep({ read: () => recordOf(['typecheck'], { checkout: '/other' }) }).carried.size).toBe(0);
    const stale = prep({ read: () => recordOf(['typecheck'], { hoursAgo: 7 }) });
    expect(stale.carried.size).toBe(0);
    expect(stale.notes[0]).toMatch(/^--resume: typecheck runs again: its pass .* is older than 6 hours/u);
    // Another port base and worker count: still carried.
    const other = prep({ steps: planAt({ portBase: 4630, workers: 2 }).steps, read: () => recordOf(['e2e']) });
    expect([...other.carried.keys()]).toEqual(['e2e']);
  });

  it('the full pass is assembled from every step that runs: carried parts and this run\'s, each flaky test named by step', () => {
    const st = (id: string, skip: string | null = null): Step => ({ id, title: `step ${id}`, phase: 0, lane: id, run: [], skip });
    const carried = new Map([['a', { fingerprint: 'f', startedAt: '2026-12-08T08:00:00.000Z', finishedAt: '2026-12-08T08:10:00.000Z', run: 'r1', flaky: ['t1'] }]]);
    const results = new Map<string, Result>([
      ['a', { result: 'pass, carried over', ms: 0, start: 0, flaky: ['t1'], carried: true }],
      ['b', { result: 'pass', ms: 1, start: 0, flaky: ['t2'], startedAt: '2026-12-08T11:00:00.000Z', finishedAt: '2026-12-08T11:05:00.000Z' }],
      ['c', { result: 'FAIL', ms: 1, start: 0 }],
    ]);
    expect(V.partsOf([st('a'), st('b'), st('c'), st('d', 'not here')], results, carried, 'r2')).toEqual([
      { run: 'r1', startedAt: '2026-12-08T08:00:00.000Z', finishedAt: '2026-12-08T08:10:00.000Z', flaky: ['step a: t1'] },
      { run: 'r2', startedAt: '2026-12-08T11:00:00.000Z', finishedAt: '2026-12-08T11:05:00.000Z', flaky: ['step b: t2'] },
    ]);
  });
  const unfinished = (runId: string): FailureRecord => ({ step: '(run)', title: `the --full run of ${runId}`, run: runId, tests: [], log: null, evidence: null, refuses: 'it did not finish (Ctrl-C, a crash or a kill), so what failed in it is not known' });

  it('a pass is kept only while the checkout is still clean on the HEAD and tree the run started on (the run\'s keeper)', () => {
    const st = (id: string): Step => ({ id, title: `step ${id}`, phase: 0, lane: id, run: [], skip: null });
    const saved: { steps: Record<string, unknown>; failures: FailureRecord[] }[] = [];
    const lines: string[] = [];
    let now: State | null = clean;
    const carried = { fingerprint: 'fz', startedAt: '2026-12-08T09:00:00.000Z', finishedAt: '2026-12-08T09:05:00.000Z', run: 'r1', flaky: [] };
    const keeper = V.passKeeper({
      before: clean,
      parts: { steps: { z: carried }, failures: [] },
      fingerprints: new Map([['a', 'fa'], ['b', 'fb'], ['c', 'fc']]),
      runId: 'r2',
      state: () => now,
      save: (p) => saved.push(structuredClone(p) as (typeof saved)[number]),
      log: (l) => lines.push(l),
    });
    // The record starts as prepareParts left it, with this run marked unfinished until its end.
    expect(saved).toEqual([{ steps: { z: carried }, failures: [unfinished('r2')] }]);
    const part = { startedAt: '2026-12-08T11:00:00.000Z', finishedAt: '2026-12-08T11:05:00.000Z', flaky: [] };
    keeper.onPass(st('a'), part);
    expect(keeper.parts!.steps.a).toEqual({ fingerprint: 'fa', ...part, run: 'r2' });
    expect(saved).toHaveLength(2);
    // A file changed in the checkout: the record is written once more, with no pass at all (this run's or carried) and
    // a failure that refuses a resume; then nothing more of the run is kept.
    now = { ...clean, clean: false };
    keeper.onPass(st('b'), part);
    expect(keeper.parts).toBeNull();
    expect(lines).toEqual(['verify: the checkout changed during the run (seen after step b): the record keeps no pass, and --resume will run every step']);
    expect(saved.at(-1)).toEqual({
      steps: {},
      failures: [{ step: '(checkout)', title: 'the checkout', run: 'r2', tests: [], log: null, evidence: null, refuses: "it changed during the run of r2 (seen after step b), so what that run passed can't be relied on" }],
    });
    now = clean;
    keeper.onPass(st('c'), part);
    keeper.finish([failureOf()]);
    expect(saved).toHaveLength(3);
    // And the next --resume carries nothing.
    const next = V.prepareParts({ mode: 'full', resume: true, before: clean, checkout: '/repo', tools: () => 'tools-1', settings: () => ({ hash: 'settings-1', names: ['HOME'] }), steps, now: Date.now(), read: () => ({ ...recordOf([]), ...saved.at(-1) }) });
    expect(next.carried.size).toBe(0);
    expect(next.notes[0]).toMatch(/^--resume: nothing carried over: an earlier run left a failure no resume may pass over: the checkout: it changed during the run of r2/u);
    // HEAD moved, or another tree (a checkout of another commit), each stops it too.
    for (const moved of [{ ...clean, head: 'c'.repeat(40) }, { ...clean, tree: 'd'.repeat(40) }, null]) {
      const k = V.passKeeper({ before: clean, parts: { steps: {}, failures: [] }, fingerprints: new Map([['a', 'fa']]), runId: 'r', state: () => moved, save: () => {}, log: () => {} });
      k.onPass(st('a'), part);
      expect(k.parts, JSON.stringify(moved)).toBeNull();
    }
  });

  it('the keeper replaces its unfinished mark with the run\'s failures at the end, or clears them all after a pass of one run; a record it can\'t write stops the keeping', () => {
    const earlier = failureOf({ run: 'r0', refuses: 'a never-retried test failed (approval.spec.ts:1 › y)' });
    const k = V.passKeeper({ before: clean, parts: { steps: {}, failures: [earlier] }, fingerprints: new Map(), runId: 'r', state: () => clean, save: () => {}, log: () => {} });
    expect(k.parts!.failures).toEqual([earlier, unfinished('r')]);
    k.finish([failureOf()]);
    expect(k.parts!.failures).toEqual([earlier, failureOf()]);
    const alone = V.passKeeper({ before: clean, parts: { steps: {}, failures: [earlier] }, fingerprints: new Map(), runId: 'r', state: () => clean, save: () => {}, log: () => {} });
    alone.finish([], { passedAlone: true });
    expect(alone.parts!.failures).toEqual([]);
    const lines: string[] = [];
    const broken = V.passKeeper({ before: clean, parts: { steps: {}, failures: [] }, fingerprints: new Map(), runId: 'r', state: () => clean, save: () => { throw new Error('read-only'); }, log: (l) => lines.push(l) });
    expect(broken.parts).toBeNull();
    expect(lines).toEqual(["verify: could not keep this run's passes for --resume: read-only"]);
    // Nothing kept at all (not --full, or a tree with changes): it does nothing.
    const none = V.passKeeper({ before: clean, parts: null, fingerprints: new Map(), runId: 'r', state: () => { throw new Error('not asked'); }, save: () => { throw new Error('not asked'); } });
    none.finish([failureOf()]);
    expect(none.parts).toBeNull();
  });

  it('before each write the keeper takes in failures that refuse a resume which another run put on disk (two runs at once)', () => {
    const other = failureOf({ step: 'e2e-webkit', run: 'rX', refuses: 'a never-retried test failed (stamps.spec.ts:277 › x [webkit])' });
    let disk: { failures: FailureRecord[] } | null = null;
    const saved: { failures: FailureRecord[] }[] = [];
    const k = V.passKeeper({
      before: clean,
      parts: { steps: {}, failures: [] },
      fingerprints: new Map([['a', 'fa']]),
      runId: 'r',
      state: () => clean,
      read: () => disk,
      save: (p) => saved.push(structuredClone(p) as (typeof saved)[number]),
      log: () => {},
    });
    expect(saved[0]!.failures).toEqual([unfinished('r')]);
    // The other run writes its blocking failure (and one that doesn't block, not taken in) beside ours.
    disk = { failures: [unfinished('r'), other, failureOf({ run: 'rX' })] };
    k.onPass({ id: 'a', title: 'step a', phase: 0, lane: 'a', run: [], skip: null }, { startedAt: '2026-12-08T11:00:00.000Z', finishedAt: '2026-12-08T11:05:00.000Z', flaky: [] });
    expect(saved.at(-1)!.failures).toEqual([unfinished('r'), other]);
    k.finish([]);
    expect(saved.at(-1)!.failures).toEqual([other]);
    // What this run cleared itself (a pass of one run) is not taken back in from disk; a new one is.
    const fresh = failureOf({ step: 'unit', run: 'rY', refuses: 'a never-retried test failed (apps/api/test/r.test.ts > races)' });
    const k2 = V.passKeeper({ before: clean, parts: { steps: {}, failures: [other] }, fingerprints: new Map(), runId: 'r2', state: () => clean, read: () => disk, save: (p) => saved.push(structuredClone(p) as (typeof saved)[number]), log: () => {} });
    disk = { failures: [other, unfinished('r2'), fresh] };
    k2.finish([], { passedAlone: true });
    expect(saved.at(-1)!.failures).toEqual([fresh]);
  });

  it('a pass of one run keeps a failure that refuses a resume when that run skipped its step (anvil missing, say)', () => {
    const anvil = failureOf({ step: 'anvil', title: 'EVM gas sponsorship on anvil', refuses: 'a never-retried test failed (apps/api/test-anvil/halts.test.ts > 9c)' });
    const unit = failureOf({ step: 'unit', refuses: 'a never-retried test failed (apps/api/test/r.test.ts > races)' });
    const k = V.passKeeper({ before: clean, parts: { steps: {}, failures: [anvil, unit, failureOf()] }, fingerprints: new Map(), runId: 'r', state: () => clean, read: () => null, save: () => {}, log: () => {} });
    k.finish([], { passedAlone: true, skipped: ['anvil', 'anvil-preview'] });
    expect(k.parts!.failures).toEqual([anvil]);
  });

  it('a never-retried failure is never resumed past: a refused resume that fails elsewhere keeps it, and the third run is refused too', () => {
    const st = (id: string): Step => ({ id, title: `step ${id}`, phase: 0, lane: id, run: [], skip: null });
    let record: unknown = null;
    const store = { read: () => (record ? (structuredClone(record) as { failures: FailureRecord[] }) : null), save: (p: object) => (record = structuredClone(p)) };
    const run = (resume: boolean, runId: string, passes: string[], failures: FailureRecord[]) => {
      const p = prep({ resume, read: store.read });
      const k = V.passKeeper({ before: clean, parts: p.parts as never, fingerprints: p.fingerprints, runId, state: () => clean, save: store.save, read: store.read, log: () => {} });
      for (const id of passes) k.onPass(steps.find((s) => s.id === id) ?? st(id), { startedAt: new Date(now - 60_000).toISOString(), finishedAt: new Date(now).toISOString(), flaky: [] });
      k.finish(failures);
      return p;
    };
    const race = failureOf({ step: 'unit', title: 'unit tests', run: 'r1', refuses: 'a never-retried test failed (apps/api/test/r.test.ts > races)' });
    // 1. A plain --full: a race test fails.
    run(false, 'r1', ['install', 'typecheck'], [race]);
    // 2. --resume is refused, runs every step, and fails on something else.
    const second = run(true, 'r2', ['install', 'typecheck', 'unit'], [failureOf({ run: 'r2' })]);
    expect(second.carried.size).toBe(0);
    expect((record as { failures: FailureRecord[] }).failures).toEqual([race, failureOf({ run: 'r2' })]);
    // 3. --resume is still refused: the race failure is still in the record.
    const third = run(true, 'r3', [], []);
    expect(third.carried.size).toBe(0);
    expect(third.notes[0]).toMatch(/^--resume: nothing carried over: an earlier run left a failure no resume may pass over: unit tests: a never-retried test failed/u);
    // A run killed part way leaves its unfinished mark, which refuses the next resume as well.
    record = null;
    const p = prep({ resume: false, read: store.read });
    V.passKeeper({ before: clean, parts: p.parts as never, fingerprints: p.fingerprints, runId: 'r9', state: () => clean, save: store.save, log: () => {} }).onPass(st('typecheck'), { startedAt: new Date(now - 60_000).toISOString(), finishedAt: new Date(now).toISOString(), flaky: [] });
    expect(prep({ read: store.read }).notes[0]).toMatch(/^--resume: nothing carried over: an earlier run left a failure no resume may pass over: the --full run of r9: it did not finish/u);
  });

  it('what a failed run leaves: each failed step, a stopped one with failed tests of its own, and which refuse a resume', () => {
    const st = (id: string, retry?: Cmd['retry']): Step => ({ id, title: `step ${id}`, phase: 0, lane: id, run: [{ cmd: 'x', args: [], cwd: '.', env: {}, ...(retry ? { retry } : {}) }], skip: null });
    const steps = [st('secrets'), st('unit', 'vitest'), st('e2e', 'playwright'), st('e2e-webkit', 'playwright'), st('ok', 'vitest'), st('sandbox', 'cargo'), st('e2e-firefox', 'playwright'), st('e2e-chromium2', 'playwright')];
    const results = new Map<string, Result>([
      ['secrets', { result: 'FAIL', ms: 1, start: 0, out: { ok: false, ms: 1, failures: [], neverRetried: [], named: false, evidence: null } }],
      ['unit', { result: 'FAIL', ms: 1, start: 0, out: { ok: false, ms: 1, failures: ['apps/api/test/r.test.ts > races'], neverRetried: ['apps/api/test/r.test.ts > races'], named: true, evidence: null } }],
      ['e2e', { result: 'FAIL', ms: 1, start: 0, out: { ok: false, ms: 1, failures: [], neverRetried: [], named: false, evidence: '/t/e2e.log.evidence' } }],
      ['e2e-webkit', { result: 'stopped', ms: 1, start: 0, out: { ok: false, ms: 1, failures: ['x.spec.ts:2 › t [webkit]'], neverRetried: [], named: true, evidence: null } }],
      ['ok', { result: 'pass', ms: 1, start: 0, flaky: [] }],
      ['sandbox', { result: 'stopped', ms: 1, start: 0, out: { ok: false, ms: 1, failures: [], neverRetried: [], named: false, evidence: null } }],
      ['e2e-firefox', { result: 'stopped', ms: 1, start: 0, out: { ok: false, ms: 1, failures: [], neverRetried: [], named: false, unread: true, evidence: null } }],
      ['e2e-chromium2', { result: 'stopped', ms: 1, start: 0, out: { ok: false, ms: 1, failures: ['x.spec.ts:9 › guard [chromium]'], neverRetried: ['x.spec.ts:9 › guard [chromium]'], named: true, evidence: null } }],
    ]);
    expect(V.failureRecords(steps, results, { run: 'r1', logDir: '/t' })).toEqual([
      // gitleaks names no test and holds no never-retried one: kept with its log, no refusal.
      { step: 'secrets', title: 'step secrets', run: 'r1', tests: [], log: '/t/secrets.log', evidence: null, refuses: null },
      { step: 'unit', title: 'step unit', run: 'r1', tests: ['apps/api/test/r.test.ts > races'], log: '/t/unit.log', evidence: null, refuses: 'a never-retried test failed (apps/api/test/r.test.ts > races)' },
      { step: 'e2e', title: 'step e2e', run: 'r1', tests: [], log: '/t/e2e.log', evidence: '/t/e2e.log.evidence', refuses: 'its failed tests could not all be named, so a never-retried one may be among them' },
      // Stopped, but a test of its own had failed: kept, so a resume that passes it still says so.
      { step: 'e2e-webkit', title: 'step e2e-webkit', run: 'r1', tests: ['x.spec.ts:2 › t [webkit]'], log: '/t/e2e-webkit.log', evidence: null, refuses: null },
      // Stopped before any of its results could be read: a never-retried test may have failed in it.
      { step: 'e2e-firefox', title: 'step e2e-firefox', run: 'r1', tests: [], log: '/t/e2e-firefox.log', evidence: null, refuses: 'it was stopped before its test results could be read, so a never-retried test may have failed in it' },
      // Stopped, with a never-retried test that had failed by then (read from the attempts' file).
      { step: 'e2e-chromium2', title: 'step e2e-chromium2', run: 'r1', tests: ['x.spec.ts:9 › guard [chromium]'], log: '/t/e2e-chromium2.log', evidence: null, refuses: 'a never-retried test failed (x.spec.ts:9 › guard [chromium])' },
    ]);
  });
});
