// Three of the routine check's speed rules (scripts/verify.mjs, scripts/verify-stamp.mjs): Playwright's workers sized
// as each stack starts; the unit packages a change selects with the checkout's file graph (a script naming one file,
// a test-only change); and a run skipped when the same tree already passed the same mode, which never touches what
// deploy:env reads.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { testTempDir } from './temp.ts';

type Cmd = { cmd: string; args: string[]; cwd: string; env: Record<string, string>; retry?: string };
type Step = { id: string; title: string; phase: number; lane: string; run: Cmd[]; skip: string | null; sizing?: { stacks: number }; after?: string[] };
type Selection = { all: true; reason: string } | { all: false; names: string[]; reason: string };
type Pkg = { name: string; dir: string; deps: string[] };
type Plan = { mode: string; jobs: Record<string, boolean>; steps: Step[] };
type State = { head: string; tree: string; clean: boolean; dir: string };
type Pass = { mode: 'quick' | 'default'; tree: string; commit: string; checkout: string | null; finishedAt: string; plan: string; steps: string[]; flaky: Record<string, string[]> };
const load = async <T>(file: string): Promise<T> => (await import(pathToFileURL(join(repoRoot, 'scripts', file)).href)) as T;
const V = await load<{
  E2E_LOCKED_MIN_WORKERS: number;
  E2E_MIN_WORKERS: number;
  e2eWorkersAtStart(o: { cpus: number; stacks: number; busy: number; own?: number; override?: number | null; locked?: boolean }): number;
  busyCores(ms?: number, deps?: { read?: () => { times: Record<string, number> }[]; wait?: (ms: number) => Promise<void> }): Promise<number>;
  ownCores(pids: number[], table?: string): number;
  workersAtStart(o?: { cpus?: number; override?: number | null; locked?: boolean; sample?: () => Promise<number>; own?: (pids: number[]) => number; log?: (l: string) => void }): (s: Step, running: Map<string, { pid?: number | null }>) => Promise<Step>;
  schedule(p: { steps: Step[] }, deps: { run: (s: Step, log: string) => { done: Promise<{ ok: boolean; ms: number }>; stop: () => void }; log?: (l: string) => void; logDir?: string; beforeStart?: (s: Step, running: Map<string, unknown>) => Promise<Step> }): Promise<{ results: Map<string, { result: string }> }>;
  workspacePackages(root?: string): Pkg[];
  scanReads(pkgs: Pkg[], root?: string): Map<string, { code: Set<string>; test: Set<string>; run: Set<string>; repo: string | null }>;
  ownerOf(file: string, pkgs: Pkg[]): Pkg | null;
  selectPackages(files: string[] | null, pkgs: Pkg[], reads: unknown, graph?: unknown): Selection;
  plan(o: Record<string, unknown>): Plan;
  parseArgs(argv: string[]): { rerun: boolean; mode: string };
  routinePlan(p: Plan, o: { tools: string; settings: string }): string;
  routineCarry(o: { p: Plan; before: State | null; rerun: boolean; plan: () => string; read?: (dir: string, mode: string, tree: string) => Pass | null; now: number; checkout?: string }): { carried: Map<string, { finishedAt: string; flaky: string[] }>; note: string | null; keep: boolean };
}>('verify.mjs');
const S = await load<{
  PASS_MODES: readonly string[];
  PASS_MAX_AGE_MS: number;
  passFile(dir: string, mode: string, tree: string): string;
  writePass(dir: string, p: Omit<Pass, 'flaky' | 'checkout'> & { flaky?: Record<string, string[]>; checkout: string }): string;
  readPass(dir: string, mode: string, tree: string): Pass | null;
  passProblem(pass: Pass | null, o: { mode: string; tree: string; plan: string; steps: string[]; now: number; checkout: string }): string | null;
  readStamp(dir: string, tree: string): unknown;
  NEVER_CARRIED: readonly string[];
}>('verify-stamp.mjs');
const R = await load<{
  fileGraph(o: { root: string }): unknown;
  scansRepo(file: string, text: string, pkgDir?: string): string | null;
  WALKS: RegExp;
  withoutComments(text: string): string;
  isTestFile(rel: string): boolean;
  checkoutFiles(root: string): string[];
}>('change-reach.mjs');

describe("Playwright's workers, sized as each stack starts", () => {
  it('an idle machine: the cap (half the cores for one stack, the cores shared between three)', () => {
    expect(V.e2eWorkersAtStart({ cpus: 16, stacks: 1, busy: 0 })).toBe(8);
    expect(V.e2eWorkersAtStart({ cpus: 16, stacks: 3, busy: 0 })).toBe(5);
    expect(V.e2eWorkersAtStart({ cpus: 16, stacks: 1, busy: 7 })).toBe(8);
  });

  it("verify's own running steps are not load to back off from", () => {
    expect(V.e2eWorkersAtStart({ cpus: 16, stacks: 1, busy: 14, own: 0 })).toBe(2);
    expect(V.e2eWorkersAtStart({ cpus: 16, stacks: 1, busy: 14, own: 8 })).toBe(8);
    expect(V.e2eWorkersAtStart({ cpus: 16, stacks: 1, busy: 12, own: 0 })).toBe(4);
    // More own than busy (the sample and ps disagree): nothing else counts.
    expect(V.e2eWorkersAtStart({ cpus: 16, stacks: 1, busy: 3, own: 5 })).toBe(8);
  });

  it('at least 4 under the verify lock, 2 without it; never over the cap', () => {
    expect(V.E2E_LOCKED_MIN_WORKERS).toBe(4);
    expect(V.e2eWorkersAtStart({ cpus: 16, stacks: 1, busy: 16, locked: true })).toBe(4);
    expect(V.e2eWorkersAtStart({ cpus: 16, stacks: 1, busy: 16, locked: false })).toBe(V.E2E_MIN_WORKERS);
    expect(V.e2eWorkersAtStart({ cpus: 16, stacks: 3, busy: 16, locked: true })).toBe(4);
    // A 4-core machine: the cap (2) is under the floor.
    expect(V.e2eWorkersAtStart({ cpus: 4, stacks: 1, busy: 4, locked: true })).toBe(2);
    expect(V.e2eWorkersAtStart({ cpus: 1, stacks: 1, busy: 0, locked: true })).toBe(1);
  });

  it('HANA_E2E_WORKERS sets them outright', () => {
    expect(V.e2eWorkersAtStart({ cpus: 16, stacks: 3, busy: 16, override: 7, locked: true })).toBe(7);
    expect(V.e2eWorkersAtStart({ cpus: 16, stacks: 1, busy: 0, override: 1 })).toBe(1);
  });

  it('the CPU sample: the busy share of the time between two reads, times the cores', async () => {
    const cpu = (idle: number, busy: number) => ({ times: { user: busy, nice: 0, sys: 0, irq: 0, idle } });
    const reads = [[cpu(0, 0), cpu(0, 0)], [cpu(100, 100), cpu(200, 0)]];
    let waited = 0;
    const busy = await V.busyCores(1500, { read: () => reads.shift()!, wait: async (ms) => void (waited = ms) });
    expect(waited).toBe(1500);
    // Core 1: half busy; core 2: idle.
    expect(busy).toBeCloseTo(0.5, 5);
    expect(await V.busyCores(1, { read: () => [cpu(0, 0)], wait: async () => {} })).toBe(0);
  });

  it("verify's own cores: the %CPU of each running step's process tree", () => {
    const table = ['  10     1  50.0', '  11    10 100.0', '  12    11  25.0', '  20     1 300.0', '  30    20  10.0', 'junk'].join('\n');
    expect(V.ownCores([10], table)).toBeCloseTo(1.75, 5);
    expect(V.ownCores([10, 20], table)).toBeCloseTo(4.85, 5);
    expect(V.ownCores([], table)).toBe(0);
  });

  it('a Playwright step gets its --workers as it starts; other steps pass through', async () => {
    const lines: string[] = [];
    const size = V.workersAtStart({ cpus: 16, locked: true, sample: async () => 15, own: (pids) => (pids.includes(42) ? 9 : 0), log: (l) => lines.push(l) });
    const e2e: Step = { id: 'e2e', title: 'Playwright (chromium)', phase: 3, lane: 'e2e', skip: null, sizing: { stacks: 1 }, run: [{ cmd: 'pnpm', args: ['run', 'e2e', '--workers=2'], cwd: '.', env: {}, retry: 'playwright' }] };
    const out = await size(e2e, new Map([['sandbox', { pid: 42 }]]));
    expect(out.run[0]!.args).toEqual(['run', 'e2e', '--workers=8']);
    expect(lines[0]).toMatch(/Playwright \(chromium\): 8 workers \(15\.0 of 16 cores busy, 9\.0 of them verify's own; at least 4 under the verify lock\)/u);
    expect((await size(e2e, new Map())).run[0]!.args).toEqual(['run', 'e2e', '--workers=4']);
    const unit: Step = { id: 'unit', title: 'unit', phase: 2, lane: 'unit', skip: null, run: [] };
    expect(await size(unit, new Map())).toBe(unit);
  });

  it('schedule runs the step beforeStart returns', async () => {
    const ran: string[][] = [];
    const steps: Step[] = [{ id: 'e2e', title: 'e2e', phase: 0, lane: 'e2e', skip: null, sizing: { stacks: 1 }, run: [{ cmd: 'x', args: ['--workers=2'], cwd: '.', env: {} }] }];
    await V.schedule({ steps }, {
      run: (s) => {
        ran.push(s.run[0]!.args);
        return { done: Promise.resolve({ ok: true, ms: 1 }), stop: () => {} };
      },
      log: () => {},
      logDir: testTempDir('vr-'),
      beforeStart: async (s) => ({ ...s, run: [{ ...s.run[0]!, args: ['--workers=6'] }] }),
    });
    expect(ran).toEqual([['--workers=6']]);
  });

  it('the plan marks each stack for sizing and runs Playwright at normal priority', () => {
    const pkgs = V.workspacePackages();
    const p = V.plan({ mode: 'full', files: null, pkgs, reads: V.scanReads(pkgs), cpus: 16, portBase: 4830 });
    const stacks = p.steps.filter((s) => s.sizing);
    expect(stacks.map((s) => s.id)).toEqual(['e2e', 'e2e-firefox', 'e2e-webkit']);
    for (const s of stacks) expect(s.sizing).toEqual({ stacks: 3 });
    for (const s of p.steps) for (const c of s.run) expect(c.cmd, s.id).not.toMatch(/^(?:re)?nice$/u);
  });
});

describe('unit packages, with the file graph', () => {
  const pkgs = V.workspacePackages();
  const reads = V.scanReads(pkgs);
  const graph = R.fileGraph({ root: repoRoot });
  const sel = (...files: string[]) => V.selectPackages(files, pkgs, reads, graph);
  const has = (s: Selection, n: string) => s.all || s.names.includes(n);

  it('a script that a package script names runs that package, not the whole workspace', () => {
    const s = sel('scripts/sdk-build.ts');
    expect(s.all).toBe(false);
    for (const n of ['@hana-id/scripts', '@hana-id/core', '@hana-id/web', '@hana-id/react', '@hana-id/sodax']) expect(has(s, n), n).toBe(true);
    for (const n of ['@hana-id/demo', '@hana-id/react-on-react18', '@hana-id/console-core']) expect(has(s, n), n).toBe(false);
  });

  it("another script doesn't run the SDK packages", () => {
    const s = sel('scripts/lib/reviewed-programs-check.ts', 'scripts/test/reviewed-programs-check.test.ts');
    expect(s.all).toBe(false);
    for (const n of ['@hana-id/react', '@hana-id/sodax', '@hana-id/react-on-react18', '@hana-id/console-core']) expect(has(s, n), n).toBe(false);
    expect(has(s, '@hana-id/scripts')).toBe(true);
  });

  it("a test-only change runs its package (and the packages whose tests name that file), not the package's dependents", () => {
    const s = sel('packages/core/test/derivation.test.ts');
    expect(s.all).toBe(false);
    expect(has(s, '@hana-id/core')).toBe(true);
    for (const n of ['@hana-id/react', '@hana-id/sodax', '@hana-id/console-core', '@hana-id/admin']) expect(has(s, n), n).toBe(false);
    // The e2e specs import packages/core/test/helpers.ts: its package runs too.
    expect(has(sel('packages/core/test/helpers.ts'), '@hana-id/e2e')).toBe(true);
  });

  it('a change to core code still runs everything built on it', () => {
    const s = sel('packages/core/src/index.ts');
    for (const n of ['@hana-id/core', '@hana-id/web', '@hana-id/react', '@hana-id/react-on-react18', '@hana-id/sodax', '@hana-id/console-core', '@hana-id/api', '@hana-id/admin', '@hana-id/e2e', '@hana-id/scripts']) expect(has(s, n), n).toBe(true);
  });
});

describe('a test that walks the whole checkout runs for every change but docs', () => {
  const pkgs = V.workspacePackages();
  const reads = V.scanReads(pkgs);
  const graph = R.fileGraph({ root: repoRoot });
  const sel = (...files: string[]) => V.selectPackages(files, pkgs, reads, graph);
  const has = (s: Selection, n: string) => s.all || s.names.includes(n);

  it('the ways a test names the whole checkout', () => {
    const f = 'packages/core/test/x.test.ts';
    expect(R.scansRepo(f, "execSync('git ls-files -co', { cwd })")).toMatch(/git/u);
    expect(R.scansRepo(f, "execSync('git rev-parse --show-toplevel')")).toMatch(/git/u);
    expect(R.scansRepo(f, "const root = new URL('../../../', import.meta.url);")).toMatch(/repo root/u);
    expect(R.scansRepo(f, "const root = fileURLToPath(new URL('../../..', import.meta.url));")).toMatch(/repo root/u);
    expect(R.scansRepo(f, "const repo = join(here, '..', '..', '..');")).toMatch(/repo root/u);
    expect(R.scansRepo(f, 'for (const e of readdirSync(repoRoot)) walk(e);')).toMatch(/walks repoRoot/u);
    expect(R.scansRepo(f, 'for (const d of dirs) walk(join(repoRoot, d));')).toMatch(/computed/u);
    expect(R.scansRepo(f, 'const root = repoRoot;')).toMatch(/aliases/u);
    expect(R.scansRepo(f, "readFileSync(new URL(`../../../${row.source}`, import.meta.url))")).toMatch(/computed paths/u);
    expect(R.scansRepo(f, "for (const dir of ['apps', 'packages']) for (const x of readdirSync(join(root, dir), { recursive: true })) read(x);")).toMatch(/top folder/u);
    // From the package's folder (vitest's cwd): two up from packages/core is the root, one is not.
    const d = 'packages/core';
    expect(R.scansRepo(f, "const root = join(process.cwd(), '..', '..'); for (const e of readdirSync(root, { recursive: true })) check(e);", d)).toMatch(/climbs/u);
    expect(R.scansRepo(f, "const root = resolve(process.cwd(), '../..');", d)).toMatch(/climbs/u);
    expect(R.scansRepo(f, "const up = resolve(process.cwd(), '..');", d)).toBeNull();
    expect(R.scansRepo('scripts/test/x.test.ts', "const root = resolve(process.cwd(), '..');", 'scripts')).toMatch(/climbs/u);
    expect(R.scansRepo(f, 'const root = dirname(dirname(dirname(import.meta.dirname)));', d)).toMatch(/climbs/u);
    expect(R.scansRepo(f, 'const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));', d)).toMatch(/climbs/u);
    expect(R.scansRepo(f, 'const pkg = dirname(dirname(fileURLToPath(import.meta.url)));', d)).toBeNull();
    // Two steps through a name: the package's folder, then two more up.
    expect(R.scansRepo(f, "const pkgDir = new URL('../', import.meta.url);\nconst root = new URL('../../', pkgDir);", d)).toMatch(/climbs/u);
    expect(R.scansRepo(f, "const pkgDir = new URL('../', import.meta.url);\nconst src = new URL('src/', pkgDir);", d)).toBeNull();
    expect(R.scansRepo(f, "let dir = here; while (!existsSync(join(dir, 'pnpm-workspace.yaml'))) dir = dirname(dir);", d)).toMatch(/pnpm-workspace/u);
    expect(R.scansRepo(f, "execSync('git grep -l allowPlaceholderDelegateInTests')", d)).toMatch(/git grep/u);
    expect(R.scansRepo(f, "spawnSync('git', ['grep', '-l', 'x'])", d)).toMatch(/git grep/u);
    expect(R.scansRepo(f, "execSync('rg -l allowPlaceholderDelegateInTests')", d)).toMatch(/rg/u);
    expect(R.scansRepo(f, "execFileSync('rg', ['-l', 'x'])", d)).toMatch(/rg/u);
    // Its own folder, or a named file under the root: the paths say what it reads.
    expect(R.scansRepo(f, "const src = new URL('../src/', import.meta.url);")).toBeNull();
    expect(R.scansRepo(f, "const root = join(here, '..', '..');")).toBeNull();
    expect(R.scansRepo(f, "readFileSync(join(repoRoot, 'envs', 'sandbox-dev.json'))")).toBeNull();
  });

  it("core's guards are found: an import, an option or a version text anywhere in the repo", () => {
    for (const f of ['partner-labels-review.test.ts', 'wallet-fingerprint.test.ts', 'evm-sponsor.test.ts', 'evm-preview/transport.test.ts', 'reviewed-programs.test.ts']) {
      const path = `packages/core/test/${f}`;
      expect(R.scansRepo(path, R.withoutComments(readFileSync(join(repoRoot, path), 'utf8'))), path).not.toBeNull();
    }
    expect(reads.get('@hana-id/core')?.repo).toBeTruthy();
  });

  it('every test in the checkout that reaches the repo root is found (a scanner the rules miss fails here)', () => {
    // A cruder reading than scansRepo's, line by line: git listing the files, or one line climbing to the root.
    const missed: string[] = [];
    for (const f of R.checkoutFiles(repoRoot)) {
      if (!/\.[cm]?[jt]sx?$/u.test(f) || f.startsWith('legacy/')) continue;
      const owner = V.ownerOf(f, pkgs);
      if (!owner || !R.isTestFile(f.slice(owner.dir.length + 1))) continue;
      let text: string;
      try {
        text = R.withoutComments(readFileSync(join(repoRoot, f), 'utf8'));
      } catch {
        continue;
      }
      const depth = dirname(f).split('/').length;
      const climbs = text.split('\n').some((line) => /import\.meta|__dirname|process\.cwd|\bhere\b/u.test(line) && (line.match(/\.\.(?=['"`/])/gu)?.length ?? 0) >= depth && !/\.\.\/+(?!\.\.)[\w@.-]/u.test(line));
      const lists = /\bls-files\b|--show-toplevel/u.test(text);
      if ((climbs || lists) && !R.scansRepo(f, text)) missed.push(f);
    }
    expect(missed).toEqual([]);
  });

  // Walk their own package's folders only (its src/, public/), by `new URL(…, import.meta.url)`.
  const OWN_WALKS: Record<string, string> = {
    'apps/admin/scripts/test/gen-wrangler.test.ts': "the admin's src/ and public/",
    'apps/admin/scripts/test/mail-purposes.test.ts': "the admin's src/",
    'apps/admin/test-spa/ux.test.ts': "the admin's src/",
    'apps/files/scripts/test/files.test.ts': "the files app's src/",
  };

  it("a recursive walk in a package that scans nothing is found, or named here as walking that package's own folders", () => {
    // A guard climbing some way scansRepo can't read would select too little: every such walk outside the scanning
    // packages is either found (its package then scans) or listed in OWN_WALKS after a look at where it walks.
    const unknown: string[] = [];
    for (const f of R.checkoutFiles(repoRoot)) {
      if (!/\.[cm]?[jt]sx?$/u.test(f) || f.startsWith('legacy/')) continue;
      const owner = V.ownerOf(f, pkgs);
      if (!owner || reads.get(owner.name)?.repo || !R.isTestFile(f.slice(owner.dir.length + 1))) continue;
      let text: string;
      try {
        text = R.withoutComments(readFileSync(join(repoRoot, f), 'utf8'));
      } catch {
        continue;
      }
      if (!R.WALKS.test(text) || !/\bprocess\.cwd\b|\bimport\.meta\.(?:dirname|filename|url)\b|\b__(?:dir|file)name\b/u.test(text)) continue;
      if (!R.scansRepo(f, text, owner.dir) && !OWN_WALKS[f]) unknown.push(f);
    }
    expect(unknown).toEqual([]);
    for (const f of Object.keys(OWN_WALKS)) expect(R.checkoutFiles(repoRoot), `${f} is gone: take it off OWN_WALKS`).toContain(f);
  });

  it('a change outside the guarded module still runs the guard (a test-only option passed in a deploy script)', () => {
    // packages/core/test/evm-sponsor.test.ts lists the files and refuses `allowPlaceholderDelegateInTests` outside tests.
    for (const f of ['scripts/lib/evm-delegate-deploy.ts', 'apps/watchdog/src/x.ts', 'packages/sodax/src/index.ts', 'apps/files/src/index.ts']) {
      const s = sel(f);
      expect(has(s, '@hana-id/core'), f).toBe(true);
      expect(s.reason, f).toMatch(/scan the whole checkout/u);
    }
  });

  it('the checkout\'s files are the ones on disk: a deletion not yet staged is gone too', () => {
    const dir = testTempDir('vr-gone-');
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(dir, 'src', 'b.ts'), 'export const b = 1;\n');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, stdio: 'pipe' });
    git('init', '-q');
    git('add', '.');
    git('commit', '-q', '-m', 'files');
    expect(R.checkoutFiles(dir)).toEqual(['src/a.ts', 'src/b.ts']);
    rmSync(join(dir, 'src', 'b.ts'));
    writeFileSync(join(dir, 'src', 'c.ts'), 'export const c = 1;\n');
    expect(R.checkoutFiles(dir)).toEqual(['src/a.ts', 'src/c.ts']);
  });

  it('docs alone run no scanner', () => {
    const s = sel('docs/operations.md');
    expect(has(s, '@hana-id/core')).toBe(false);
  });

  it("a scanner's package runs for any other change, even with no path to it", () => {
    const tiny: Pkg[] = [
      { name: '@hana-id/a', dir: 'packages/a', deps: [] },
      { name: '@hana-id/b', dir: 'packages/b', deps: [] },
    ];
    const r = (repo: string | null) => ({ code: new Set<string>(), test: new Set<string>(), run: new Set<string>(), repo });
    const s = V.selectPackages(['packages/a/src/x.ts'], tiny, new Map([['@hana-id/a', r(null)], ['@hana-id/b', r('packages/b/test/x.test.ts lists the files with git')]]));
    expect(s.all).toBe(true);
    const none = V.selectPackages(['packages/a/src/x.ts'], tiny, new Map([['@hana-id/a', r(null)], ['@hana-id/b', r(null)]]));
    expect(none.all === false && none.names).toEqual(['@hana-id/a']);
  });
});

describe('a routine run skipped when the same tree already passed it', () => {
  const TREE = 'a'.repeat(40);
  const HEAD = 'b'.repeat(40);
  const HERE = '/checkouts/hana-id';
  const step = (id: string, skip: string | null = null): Step => ({ id, title: id, phase: 0, lane: id, skip, run: [{ cmd: 'echo', args: [id], cwd: '.', env: {} }] });
  const plan = (mode: string, steps = ['install', 'secrets', 'typecheck', 'unit', 'e2e'].map((id) => step(id))): Plan => ({ mode, jobs: {}, steps });
  const before = (dir: string, clean = true): State => ({ head: HEAD, tree: TREE, clean, dir });

  it('--rerun: the default tier and --quick only', () => {
    expect(V.parseArgs(['--rerun']).rerun).toBe(true);
    expect(V.parseArgs(['--quick', '--rerun']).rerun).toBe(true);
    expect(() => V.parseArgs(['--full', '--rerun'])).toThrow(/--full always runs every step/u);
  });

  it('a pass is kept per mode and tree, never for --full, and never where deploy:env looks', () => {
    const dir = testTempDir('vr-pass-');
    expect(S.PASS_MODES).toEqual(['quick', 'default']);
    expect(() => S.passFile(dir, 'full', TREE)).toThrow(/--full/u);
    const at = S.writePass(dir, { mode: 'default', tree: TREE, commit: HEAD, finishedAt: '2026-12-21T10:00:00.000Z', plan: 'h', steps: ['typecheck'], checkout: HERE });
    expect(at).toBe(join(dir, `pass-default-${TREE}.json`));
    expect(readdirSync(dir)).toEqual([`pass-default-${TREE}.json`]);
    expect(S.readStamp(dir, TREE)).toBeNull();
    expect(S.readPass(dir, 'quick', TREE)).toBeNull();
    expect(S.readPass(dir, 'default', TREE)?.steps).toEqual(['typecheck']);
    expect(S.readPass(dir, 'default', TREE)?.checkout).toBe(HERE);
    expect(() => S.writePass(dir, { mode: 'default', tree: TREE, commit: HEAD, finishedAt: '2026-12-21T10:00:00.000Z', plan: 'h', steps: [], checkout: 'relative/path' })).toThrow(/absolute path/u);
  });

  it('a pass counts for the same mode, tree and plan hash, every step that runs, within a day', () => {
    const now = Date.parse('2026-12-21T12:00:00.000Z');
    const pass: Pass = { mode: 'default', tree: TREE, commit: HEAD, finishedAt: '2026-12-21T10:00:00.000Z', plan: 'h', steps: ['typecheck', 'unit'], flaky: {}, checkout: HERE };
    const o = { mode: 'default', tree: TREE, plan: 'h', steps: ['typecheck', 'unit'], now, checkout: HERE };
    expect(S.passProblem(pass, o)).toBeNull();
    expect(S.passProblem(null, o)).toMatch(/no earlier pass/u);
    expect(S.passProblem(pass, { ...o, mode: 'full' })).toMatch(/runs every step/u);
    expect(S.passProblem(pass, { ...o, mode: 'quick' })).toMatch(/another run/u);
    expect(S.passProblem(pass, { ...o, plan: 'other' })).toMatch(/other steps or commands/u);
    expect(S.passProblem(pass, { ...o, steps: ['typecheck', 'unit', 'e2e'] })).toMatch(/no pass for e2e/u);
    expect(S.passProblem(pass, { ...o, now: now + S.PASS_MAX_AGE_MS })).toMatch(/older than 24 hours/u);
    // Another worktree of the same tree (its own installed packages and builds), or a record without the field.
    expect(S.passProblem(pass, { ...o, checkout: '/elsewhere/hana-id' })).toMatch(/another checkout \(\/.+\)/u);
    expect(S.passProblem({ ...pass, checkout: null }, o)).toMatch(/another checkout \(not recorded\)/u);
  });

  it('the plan hash changes with a step that now runs, a command, the tools or the settings; not with the workers', () => {
    const base = V.routinePlan(plan('default'), { tools: 't', settings: 's' });
    expect(V.routinePlan(plan('default'), { tools: 't', settings: 's' })).toBe(base);
    expect(V.routinePlan(plan('quick'), { tools: 't', settings: 's' })).not.toBe(base);
    expect(V.routinePlan(plan('default'), { tools: 't2', settings: 's' })).not.toBe(base);
    expect(V.routinePlan(plan('default'), { tools: 't', settings: 's2' })).not.toBe(base);
    const skipped = plan('default', ['install', 'secrets', 'typecheck', 'unit'].map((id) => step(id)).concat(step('e2e', 'no change reaches the Playwright stack')));
    expect(V.routinePlan(skipped, { tools: 't', settings: 's' })).not.toBe(base);
    const withWorkers = plan('default');
    withWorkers.steps[4]!.run[0]!.args.push('--workers=3');
    expect(V.routinePlan(withWorkers, { tools: 't', settings: 's' })).toBe(base);
  });

  it('carries every step but the lockfile and the secrets scan from a pass that counts', () => {
    const dir = testTempDir('vr-carry-');
    const p = plan('default');
    const hash = 'h';
    S.writePass(dir, { mode: 'default', tree: TREE, commit: HEAD, finishedAt: new Date(Date.now() - 60_000).toISOString(), plan: hash, steps: ['install', 'secrets', 'typecheck', 'unit', 'e2e'], flaky: { unit: ['a flaky test'] }, checkout: HERE });
    const c = V.routineCarry({ p, before: before(dir), rerun: false, plan: () => hash, now: Date.now(), checkout: HERE });
    expect([...c.carried.keys()]).toEqual(['typecheck', 'unit', 'e2e']);
    expect(c.carried.get('unit')?.flaky).toEqual(['a flaky test']);
    for (const id of S.NEVER_CARRIED) expect(c.carried.has(id)).toBe(false);
    expect(c.note).toMatch(/only the lockfile and the secrets scan run again/u);
    expect(c.keep).toBe(false);
  });

  it('carries nothing on --full, a checkout with changes, --rerun, or a pass that no longer counts', () => {
    const dir = testTempDir('vr-none-');
    mkdirSync(dir, { recursive: true });
    S.writePass(dir, { mode: 'default', tree: TREE, commit: HEAD, finishedAt: new Date().toISOString(), plan: 'h', steps: ['typecheck', 'unit', 'e2e'], checkout: HERE });
    const now = Date.now();
    const full = V.routineCarry({ p: plan('full'), before: before(dir), rerun: false, plan: () => 'h', now });
    expect([full.carried.size, full.keep]).toEqual([0, false]);
    const dirty = V.routineCarry({ p: plan('default'), before: before(dir, false), rerun: false, plan: () => 'h', now });
    expect([dirty.carried.size, dirty.keep]).toEqual([0, false]);
    const rerun = V.routineCarry({ p: plan('default'), before: before(dir), rerun: true, plan: () => 'h', now });
    expect([rerun.carried.size, rerun.keep]).toEqual([0, true]);
    const changed = V.routineCarry({ p: plan('default'), before: before(dir), rerun: false, plan: () => 'other', now, checkout: HERE });
    expect([changed.carried.size, changed.keep]).toEqual([0, true]);
    expect(changed.note).toMatch(/doesn't count \(it ran other steps/u);
    const fresh = V.routineCarry({ p: plan('quick'), before: before(dir), rerun: false, plan: () => 'h', now });
    expect([fresh.carried.size, fresh.keep, fresh.note]).toEqual([0, true, null]);
    // The stamp folder is the repository's, shared by its worktrees: a pass of this tree in another one carries nothing.
    const counts = V.routineCarry({ p: plan('default'), before: before(dir), rerun: false, plan: () => 'h', now, checkout: HERE });
    expect(counts.carried.size).toBe(3);
    const other = V.routineCarry({ p: plan('default'), before: before(dir), rerun: false, plan: () => 'h', now, checkout: '/elsewhere/hana-id' });
    expect([other.carried.size, other.keep]).toEqual([0, true]);
    expect(other.note).toMatch(/another checkout/u);
  });
});
