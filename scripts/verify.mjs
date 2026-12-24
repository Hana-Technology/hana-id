#!/usr/bin/env node
// `pnpm verify`: the local gate before a merge (D413; docs/operations.md "CI and git"), with CI on or off (D387,
// D857). Runs what CI runs for the change, picked from the diff against origin/develop with CI's own rules
// (scripts/ci-changes.mjs, D383), cheapest first; a failure starts nothing new, and what is already running finishes:
//
//   pnpm verify --quick   lockfile, gitleaks, no conflict markers, typecheck and unit tests of the affected packages,
//                           the docs checks
//   pnpm verify           + what CI runs on a PR: contract (cargo test + wasm) and sandbox e2e if Rust changed; SDK
//                           pack check if web code changed, and Playwright on Chromium if the change can reach its stack
//                           (scripts/ci-changes.mjs reachesE2e); the EVM delegate (forge fmt,
//                           test + artifacts check) if it changed and Foundry is installed; the anvil lane (EVM gas
//                           sponsorship on a real node, D868) if sponsorship code changed and anvil is installed; the
//                           EVM preview's anvil lane (D976) if the preview engine changed and anvil is installed (CI's
//                           pushes after a merge add Playwright on Firefox and WebKit, as --full does)
//   pnpm verify --full    everything whatever changed: all packages, the Rust jobs, the pack check, Playwright on
//                           Chromium, Firefox and WebKit, and the reviewed NEAR rebuild (D885: each reviewed contract
//                           rebuilt with the deploy tool's command against every recorded code hash)
//
//   --all          ignore the diff: every package and job of the chosen tier (--full implies it)
//   --base <ref>   measure the change from merge-base(<ref>, HEAD) instead of origin/develop (the working tree and
//                  untracked files count too)
//   --plan         print what would run and exit; with --json as JSON; with --files <path>... (only with --plan, the
//                  rest of the arguments) for that list of changed files instead of the diff
//   --no-lock      run without waiting for the machine-wide lock (as HANA_VERIFY_NO_LOCK=1 does; see below)
//   --resume       (--full only) run only the steps without a pass that still counts from earlier --full runs on
//                  this tree (D985, below)
//   --rerun        (default tier and --quick) run every step even when this tree already passed the same run (below)
//
// One retry for a failing test (D985): vitest suites (HANA_TEST_RETRY=1, scripts/vitest-retry.mjs), Playwright
// (--retries=1) and the sandbox lanes' cargo tests (each failed test rerun once by its exact name). Never for the
// race tests (vitest `{ retry: 0 }`; one that looks like a race test without it gets a try whose pass doesn't count,
// scripts/race-tests.mjs) or the timing-dependent security checks (Playwright files and describes with retries 0,
// apps/e2e/test/no-retry.test.ts). A test that fails twice fails the
// run; one that passed only on its retry is named in a loud `!!! PASSED ONLY ON A RETRY` block at the end, with where
// its failed attempt's traces were kept (`<step>.log.evidence/`). Never retried: the lockfile, gitleaks, the
// typecheck, the contract crates, the reviewed NEAR rebuild, the EVM delegate, the advisories, the docs checks, the
// pack check.
//
// Resume (D985): a --full run on a clean tree keeps each step's pass, and at its end its failures
// (scripts/verify-stamp.mjs, the parts record); `--full --resume` carries over the passes still valid (same commit,
// tree and checkout, same tools, the same environment but for FINGERPRINT_ENV_IGNORED, same commands; at most 6 hours
// old; never the lockfile, the secrets scan or the advisories) and runs the rest. It carries nothing after a
// never-retried test failed (or may have: failures not all named, a stopped Playwright step with nothing readable, a
// run that didn't finish, a checkout that changed); that stays in the record until one run passes every step alone. The full pass is recorded only when every step has one, saying from how many runs and
// listing each earlier failure it went past: it shows each step passed once on this commit, not that the whole check
// passed in one go.
//
// Playwright's workers per browser are sized as its stack starts (e2eWorkersAtStart): a 1.5 s CPU sample, less what
// verify's own running steps use, from half the cores (one stack; the cores shared between several in --full) down to
// 4 while the run holds the verify lock (2 without it); HANA_E2E_WORKERS=<n> sets them.
//
// Same tree, same run (routineCarry): the default tier and --quick keep a pass of a clean checkout
// (scripts/verify-stamp.mjs, `pass-<mode>-<tree>.json`, keyed by the tree and a hash of the steps' commands, the tools
// and the settings); the same mode on the same tree within a day, with the same hash, runs only the lockfile and the
// secrets scan and carries the rest. `--rerun` runs every step. --full never reads or writes one: deploy:env's record
// (full-<tree>.json) means a --full pass and nothing else.
//
// One run at a time on the machine (2026-12-07, D413's dated line): every run but --plan first takes a lock shared by
// every worktree of this clone (scripts/verify-lock.mjs, in git's own folder) and holds it to the end, the steps it
// starts included. A run that finds it taken waits its turn, first come first served, printing who holds it and a
// line a minute; a holder whose process is gone, or that has held it over HANA_VERIFY_LOCK_STALE_MIN (45) minutes, is
// taken over; after HANA_VERIFY_LOCK_WAIT_MIN (60) minutes of waiting the run gives up with exit code 75.
//
// Phases run one after another; a phase's lanes run side by side, a lane's steps one after another, and a step may
// wait for another lane's step (`after`) (D423, D942):
//
//   0  lockfile
//   1  gitleaks | typecheck | contract (cargo test + wasm, then the reviewed NEAR rebuild in --full) | the sandbox
//      suite's compile | EVM delegate (forge) | dependency advisories (--full)          (every heavy build is here)
//   2  unit tests: @hana-id/api's suite | the rest, 3 at a time | docs checks           (alone: see below)
//   3  sandbox e2e: tests/e2e.rs | tests/governance.rs | tests/stamps.rs, then the API's test:sandbox | the rest
//      | anvil lane | EVM preview anvil lane | SDK pack check | Playwright, a stack per browser, each after the pack
//      check
//
// Playwright's stacks (D942): Chromium on the run's base (HANA_E2E_PORT_BASE, else the checkout's default); in --full
// Firefox on base + 60 and WebKit on base + 120, each built into apps/e2e/.build/base-<base>/. A run uses base … base
// + 50, or base … base + 170 in --full: every one of those ports is checked before anything runs. With
// HANA_E2E_PORT_BASE unset and a port of the checkout's base taken (another app: Discord's 6463), verify moves to the
// next base whose ports are all free, 200 apart in --full and 100 otherwise, and says which (2026-12-14, D1051); a set
// HANA_E2E_PORT_BASE is never moved: on taken ports that run stops at once. Nor does it move when an e2e stack answers
// on the checkout's base (another run of this checkout, or a stack left running), or when the run holds no verify
// lock (--no-lock: another run of this checkout may be going): those stop at once, as before. Runs side by side: bases
// 200 apart when any of them is --full, 100 otherwise.
//
// Each step's output goes to a log in the system temp dir. When a step fails, nothing new starts, but the steps already
// running go on to their end and report (each may fail too, and a pass among them counts as ever), and pnpm's runs over
// many packages go through all of them (`--no-bail`), so one failure doesn't hide the next. The failing logs' ends are
// printed, and last one short list of every failed step and failing test (failureList). Unit tests run 4 packages at a time in all and never beside another heavy step:
// the PGlite suites start a WASM Postgres per test file (30 s / 60 s timeouts, D140) and time out on a loaded machine.
// A --full pass on a clean tree is recorded for `pnpm deploy:env` (scripts/verify-stamp.mjs, D958): a file in git's
// own folder, keyed by the commit's tree. No dependencies beyond Node's standard library.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createConnection } from 'node:net';
import { availableParallelism, cpus as cpuTimes, homedir, loadavg, tmpdir } from 'node:os';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { closure, e2eReach, fileGraph, isTestFile, pathsNamed, resolveFile, scansRepo, withoutComments } from './change-reach.mjs';
import { CI_FILES, EVM_DIR, checkoutReach, classify, evmChanged, isDocOnly } from './ci-changes.mjs';
import { raceThatRan } from './race-tests.mjs';
import { SKIP_ENV, STALE_ENV, WAIT_ENV, WAIT_EXIT_CODE, acquireLock, lockDir, lockLimits, skipRequested } from './verify-lock.mjs';
import { NEVER_CARRIED, PASS_MODES, assembled, carryOver, checkoutState, failureLines, failuresRefusal, gitIn, newParts, passProblem, readParts, readPass, stampRefusal, writeParts, writePass, writeStamp } from './verify-stamp.mjs';
import { RETRY_ENV, TEST_LOG_ENV, TEST_WORKERS_ENV, parseTestWorkers } from './vitest-retry.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** A change to these runs everything, as CI_FILES do in CI: they decide what runs (and, for vitest-retry.mjs, how every
 * vitest suite retries under verify, D985). No package counts as reading them: every vitest config names
 * vitest-retry.mjs, and a change elsewhere in scripts/ must not run every package for that. */
export const VERIFY_FILES = ['scripts/verify.mjs', 'scripts/verify-hook.mjs', '.githooks/pre-push', 'scripts/vitest-retry.mjs', 'scripts/vitest-retry.d.mts', 'scripts/race-tests.mjs', 'scripts/race-tests.d.mts', 'scripts/vitest-slow.mjs', 'scripts/vitest-slow.d.mts', 'scripts/vitest-network.mjs', 'scripts/vitest-network.d.mts', 'scripts/vitest-network-setup.mjs', 'scripts/vitest-network-teardown.mjs', 'scripts/playwright-tests.mjs'];
/** Playwright's reporters under verify: the list for the log, its JSON report (the tests that passed only on their
 * retry, the failed ones), and scripts/playwright-tests.mjs, which writes each attempt as it ends, so a run that is
 * stopped still says what failed (D985). The path is from apps/e2e, where `pnpm run e2e` runs Playwright. */
export const PLAYWRIGHT_REPORTERS = 'list,json,../../scripts/playwright-tests.mjs';

/** Packages whose whole suites are docs checks (docs/playbooks.md generated from the package, and the commands and
 * decisions the playbooks cite; docs/integration.md's quoted example): they run in every tier, in the docs step. */
export const DOCS_PACKAGES = ['@hana-id/playbooks', '@hana-id/example-identity-verify'];
/** Docs-check files inside larger suites, also run in the docs step (D1015: the docs' records, the notes in
 * docs/verified/, the fixed "Last verified" lines and the decision files). */
export const DOCS_FILES = [
  { pkg: '@hana-id/core', file: 'test/integration-doc.test.ts' },
  { pkg: '@hana-id/scripts', file: 'test/docs-records.test.ts' },
];

// ---------------------------------------------------------------------------------------------------------------
// The workspace: its packages, their declared workspace dependencies and the paths their files name.

/** The `packages:` globs of pnpm-workspace.yaml (`dir/*` or a literal dir). */
export function workspaceGlobs(yaml) {
  const out = [];
  let inList = false;
  for (const line of yaml.split('\n')) {
    if (/^packages:\s*$/u.test(line)) {
      inList = true;
      continue;
    }
    if (!inList || /^\s*(?:#.*)?$/u.test(line)) continue;
    if (/^\S/u.test(line)) break;
    const m = /^\s+-\s+['"]?([^'"#\s]+)['"]?/u.exec(line);
    if (m?.[1]) out.push(m[1]);
  }
  return out;
}

/** @returns {{ name: string, dir: string, deps: string[] }[]} dirs relative to the root; deps: workspace ones only */
export function workspacePackages(root = ROOT) {
  const dirs = [];
  for (const glob of workspaceGlobs(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'))) {
    if (glob.endsWith('/*')) {
      const base = glob.slice(0, -2);
      for (const d of readdirSync(join(root, base)).sort()) if (existsSync(join(root, base, d, 'package.json'))) dirs.push(`${base}/${d}`);
    } else if (existsSync(join(root, glob, 'package.json'))) dirs.push(glob);
  }
  const pkgs = dirs.map((dir) => {
    const p = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
    return { name: p.name, dir, allDeps: Object.keys({ ...p.dependencies, ...p.devDependencies, ...p.peerDependencies, ...p.optionalDependencies }) };
  });
  const names = new Set(pkgs.map((p) => p.name));
  return pkgs.map(({ allDeps, ...p }) => ({ ...p, deps: allDeps.filter((d) => names.has(d)) }));
}

/** The package a repo path belongs to (the deepest package dir containing it), or undefined. */
export function ownerOf(file, pkgs) {
  let best;
  for (const p of pkgs) {
    if ((file === p.dir || file.startsWith(`${p.dir}/`)) && (!best || p.dir.length > best.dir.length)) best = p;
  }
  return best;
}

const SCAN_EXT = /\.(?:[cm]?[jt]sx?|json|jsonc|html)$/u;

// Where a file's named paths come from (pathsNamed, withoutComments) and what counts as a test (isTestFile):
// scripts/change-reach.mjs, which the Playwright rule (scripts/ci-changes.mjs) reads too.
export { isTestFile, pathsNamed, withoutComments };

/**
 * The paths each package's tracked files name (git ls-files: nothing under node_modules, nothing generated), split
 * into what its code names (`code`: other packages may import that code), what its tests and test configs name
 * (`test`), and what its package.json's scripts name (`run`: a build script, say; nothing imports it).
 *
 * @returns {Map<string, { code: Set<string>, test: Set<string>, run: Set<string> }>}
 */
export function scanReads(pkgs, root = ROOT) {
  const ls = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (ls.status !== 0) throw new Error(`git ls-files failed: ${ls.stderr}`);
  const rootFiles = new Set(readdirSync(root));
  const ownDirs = new Map(pkgs.map((p) => [p.name, new Set(readdirSync(join(root, p.dir)))]));
  const reads = new Map(pkgs.map((p) => [p.name, { code: new Set(), test: new Set(), run: new Set(), repo: null }]));
  for (const f of ls.stdout.split('\0')) {
    if (!f || !SCAN_EXT.test(f)) continue;
    const owner = ownerOf(f, pkgs);
    if (!owner) continue;
    let text;
    try {
      const abs = join(root, f);
      if (statSync(abs).size > 2 * 1024 * 1024) continue;
      text = readFileSync(abs, 'utf8');
    } catch {
      continue; // deleted in the working tree
    }
    const ctx = { rootFiles, ownDirs: ownDirs.get(owner.name) };
    const r = reads.get(owner.name);
    const add = (into, named) => {
      for (const p of named) if (!VERIFY_FILES.includes(p)) into.add(p);
    };
    if (f === `${owner.dir}/package.json`) {
      // Its scripts apart (`run`): `build:lib` naming scripts/sdk-build.ts makes no code of the package's.
      let j = null;
      try {
        j = JSON.parse(text);
      } catch {
        // not JSON: read as text, below
      }
      if (j && typeof j === 'object') {
        for (const v of Object.values(j.scripts ?? {})) if (typeof v === 'string') add(r.run, pathsNamed(f, v, ctx));
        add(r.code, pathsNamed(f, JSON.stringify({ ...j, scripts: undefined }), ctx));
        continue;
      }
    }
    const bare = withoutComments(text);
    const isTest = isTestFile(f.slice(owner.dir.length + 1));
    add(r[isTest ? 'test' : 'code'], pathsNamed(f, bare, ctx));
    // A guard test that walks the whole checkout reads files no path names: its package runs for every change but docs.
    if (isTest && !r.repo) {
      const how = scansRepo(f, bare, owner.dir);
      if (how) r.repo = `${f} ${how}`;
    }
  }
  return reads;
}

/** Whether a set of named paths covers a repo path (the path itself, or a dir above it). */
export function covers(paths, file) {
  for (const p of paths) if (file === p || file.startsWith(`${p}/`)) return true;
  return false;
}

/** Whether a named path reaches into a package (a path inside it, its dir, or a dir above it). */
const reaches = (path, pkg) => path === pkg.dir || path.startsWith(`${pkg.dir}/`) || pkg.dir.startsWith(`${path}/`);

/**
 * The packages to typecheck and test for a change. Conservative:
 *
 * - a file outside every package that is not documentation (contracts/, envs/, root config, the CI and verify
 *   definitions) runs every package: the tests read such files;
 * - a change to a package's code (any file of it but its tests and test configs) changes the code of every package
 *   that depends on it, transitively; each of those runs;
 * - a change to a package's tests runs that package only: nothing imports a test;
 * - a path another package names reaches that path, not the whole package it is in: the files it is, holds or
 *   imports (the file graph, scripts/change-reach.mjs) and the packages those import. A package whose code names a
 *   path a change reaches (a build script bundling another app) has changed code, and so its dependents run; one whose
 *   tests, test configs or package.json scripts name it runs itself (`build:lib` naming scripts/sdk-build.ts runs
 *   the package for a change to that file, not for every change in scripts/);
 * - documentation outside the packages (docs/, root Markdown) runs the packages that name it, without the transitive
 *   step (no code changed).
 *
 * Without the graph (synthetic tests), a path in code or tests reaches the package it is in when that package's code
 * changed (as before the graph), and a path a script names reaches only the changed files it covers.
 *
 * @param {string[] | null} files changed paths; null = everything
 * @param {Map<string, { code: Set<string>, test: Set<string>, run?: Set<string> }>} reads from scanReads
 * @param {ReturnType<typeof fileGraph> | null} [graph] the checkout's file graph
 * @returns {{ all: true, reason: string } | { all: false, names: string[], reason: string }}
 */
export function selectPackages(files, pkgs, reads, graph = null) {
  if (files === null) return { all: true, reason: 'everything (--all, --full or no usable base)' };
  const codeChanged = new Set();
  const testChanged = new Set();
  const changed = new Set();
  const docs = [];
  for (const f of files) {
    if (CI_FILES.includes(f) || VERIFY_FILES.includes(f)) return { all: true, reason: `${f} decides what runs: every package` };
    const owner = ownerOf(f, pkgs);
    if (owner) {
      (isTestFile(f.slice(owner.dir.length + 1)) ? testChanged : codeChanged).add(owner.name);
      changed.add(f);
    } else if (isDocOnly(f)) docs.push(f);
    else return { all: true, reason: `${f} is outside every package (the tests read such files): every package` };
  }
  const byName = new Map(pkgs.map((p) => [p.name, p]));
  const named = (n, kinds) => kinds.flatMap((k) => [...(reads.get(n)?.[k] ?? [])]);
  const affected = new Set(codeChanged);
  // Affected through another package (a dependency, a path it names), not only by its own change.
  const through = new Set();
  const reachOf = new Map();
  const reached = (path) => {
    if (!reachOf.has(path)) reachOf.set(path, closure(graph, [path], { intoPackages: false }));
    return reachOf.get(path);
  };
  const holdsPackages = (path) => pkgs.some((x) => x.dir.startsWith(`${path}/`));
  // What a package's code names, for the transitive step: with the graph, its code files' edges (the paths they import,
  // load or name as a whole string, the packages they import); else scanReads' `code`, which also counts paths in prose.
  const codeMemo = new Map();
  const codeOf = (p) => {
    if (codeMemo.has(p.name)) return codeMemo.get(p.name);
    let out = { paths: named(p.name, ['code']), imports: [] };
    if (graph) {
      const paths = new Set();
      const imports = new Set();
      for (const [f, e] of graph.edges) {
        if (ownerOf(f, pkgs) !== p || isTestFile(f.slice(p.dir.length + 1))) continue;
        for (const x of e.paths) paths.add(x);
        for (const x of e.rootFiles) if (resolveFile(graph, x).length) paths.add(x);
        for (const x of e.pkgs) imports.add(x.split('/').slice(0, 2).join('/'));
      }
      imports.delete(p.name);
      out = { paths: [...paths], imports: [...imports] };
    }
    codeMemo.set(p.name, out);
    return out;
  };
  const hit = (path, kind = 'code') => {
    for (const f of changed) if (f === path || f.startsWith(`${path}/`)) return true;
    if (graph) {
      const r = reached(path);
      for (const f of r.files) if (changed.has(f)) return true;
      for (const n of r.pkgs) if (affected.has(n)) return true;
      return false;
    }
    return kind !== 'run' && pkgs.some((x) => affected.has(x.name) && reaches(path, x));
  };
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of pkgs) {
      if (affected.has(p.name)) continue;
      // Its own paths aside: they are its own change, which selects it below (a tsconfig naming its vitest config).
      // A folder holding whole packages (`apps`, `packages`) is a scan, not a bundle: it reads, below.
      const code = codeOf(p);
      const elsewhere = code.paths.filter((path) => path !== p.dir && !path.startsWith(`${p.dir}/`) && !holdsPackages(path));
      if (p.deps.some((d) => affected.has(d)) || code.imports.some((n) => affected.has(n)) || elsewhere.some((x) => hit(x))) {
        affected.add(p.name);
        through.add(p.name);
        grew = true;
      }
    }
  }
  const selected = new Set([...affected, ...testChanged]);
  let readers = 0;
  let scanners = 0;
  for (const p of pkgs) {
    if (selected.has(p.name) || !changed.size || !reads.get(p.name)?.repo) continue;
    selected.add(p.name);
    scanners++;
  }
  for (const p of pkgs) {
    if (selected.has(p.name)) continue;
    const run = named(p.name, ['run']).filter((path) => path !== p.dir && !path.startsWith(`${p.dir}/`));
    if ([...named(p.name, ['test']), ...named(p.name, ['code']).filter(holdsPackages)].some((x) => hit(x)) || run.some((x) => hit(x, 'run')) || docs.some((d) => covers(named(p.name, ['code', 'test', 'run']), d))) {
      selected.add(p.name);
      readers++;
    }
  }
  const names = pkgs.map((p) => p.name).filter((n) => selected.has(n));
  const own = new Set([...codeChanged, ...testChanged]);
  const testsOnly = [...testChanged].filter((n) => !codeChanged.has(n)).length;
  const why = `${own.size} changed${testsOnly ? ` (${testsOnly} in tests only)` : ''}, ${through.size} depend on them, ${readers} read them${docs.length ? ` or the ${docs.length} changed doc(s)` : ''}${scanners ? `, ${scanners} scan the whole checkout` : ''}`;
  if (names.length === pkgs.length) return { all: true, reason: `every package: ${why}` };
  return { all: false, names, reason: why };
}

// ---------------------------------------------------------------------------------------------------------------
// The change.

function git(args, cwd = ROOT) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** Changed paths since merge-base(base, HEAD), the working tree and untracked files included; null = everything. */
export function changedFiles(base, cwd = ROOT) {
  if (git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], cwd).status !== 0) return { files: null, reason: `base ${base} not found: everything runs` };
  const from = git(['merge-base', base, 'HEAD'], cwd).stdout.trim();
  if (!from) return { files: null, reason: `no merge base with ${base}: everything runs` };
  const diff = git(['diff', '--name-only', '--no-renames', from], cwd);
  const untracked = git(['ls-files', '--others', '--exclude-standard'], cwd);
  if (diff.status !== 0 || untracked.status !== 0) return { files: null, reason: `git diff from ${base} failed: everything runs` };
  const files = [...new Set([...diff.stdout.split('\n'), ...untracked.stdout.split('\n')].filter(Boolean))].sort();
  return { files, from, reason: `${files.length} file(s) changed since ${base} (merge base ${from.slice(0, 9)}, working tree included)` };
}

// ---------------------------------------------------------------------------------------------------------------
// The plan.

const GITLEAKS = ['--no-banner', '--redact', '--config', '.gitleaks.toml', '--exit-code', '1'];
export const BROWSERS = ['chromium', 'firefox', 'webkit'];

/** The deployable contracts the contract step tests and builds, in order: hana-signer, then the hackathon demo
 * guestbook (D744) and stamps contract (D796). The test-only mock-mpc is built by the sandbox tests. */
export const CONTRACT_CRATES = ['contracts/hana-signer', 'contracts/hana-guestbook', 'contracts/hana-stamps'];

/** Whether Foundry's `forge` runs here (the EVM delegate's step skips without it, D841). */
/** The passkey verifier's longer differential run (docs/passkey-spec.md "Tests"; D1000): this many seeded proofs,
 * written with the TypeScript verifier's verdict by packages/core/test/passkey-diff.test.ts into a file under
 * hana-signer's gitignored target/, then given to the contract's verifier built natively by the Rust test named
 * here (it reads PASSKEY_DIFF_CORPUS). A fixed seed: the same inputs every run, so a failure can be run again. About
 * 70 s on a busy machine (27 s to write, 40 s to compare, measured 2026-12-09). The fixed corpus of 1,200 runs in
 * the ordinary suites; this is for before a deploy. */
export const PASSKEY_DIFF = Object.freeze({
  cases: 40_000,
  seed: 1,
  file: resolve(ROOT, 'contracts/hana-signer/target/passkey-diff-long.json'),
  crate: 'contracts/hana-signer',
  rustTest: 'tests::webauthn::differential::the_contract_and_the_typescript_verifier_agree_on_every_input_of_the_corpus',
});

export function hasForge() {
  return spawnSync('forge', ['--version'], { stdio: 'ignore' }).status === 0;
}

/** Whether Foundry's `anvil` and `cast` run here (the anvil lane skips without them, D868). */
export function hasAnvil() {
  return ['anvil', 'cast'].every((t) => spawnSync(t, ['--version'], { stdio: 'ignore' }).status === 0);
}

/**
 * What the anvil lane (apps/api/test-anvil, D868: the sponsorship handlers, the relayer object and the delegate's real
 * bytecode on a local node) reads: a change to any of these runs it. Prefixes end in `/`.
 */
export const EVM_SPONSOR_INPUTS = [
  'apps/api/src/evm/',
  'apps/api/src/evm-relayer.ts',
  'apps/api/src/evm-relayer-staff.ts',
  'apps/api/src/handlers.ts',
  'apps/api/src/rate-limiter.ts',
  'apps/api/migrations/',
  'apps/api/test-anvil/',
  'apps/api/vitest.anvil.config.ts',
  'apps/api/vitest.config.ts',
  'apps/api/scripts/gen-wrangler.ts',
  'apps/api/test/evm-sponsor-helpers.ts',
  'apps/api/test/helpers.ts',
  'apps/api/test/vault-helpers.ts',
  'packages/core/src/evm-sponsor/',
  'packages/core/src/sponsor-session.ts',
  'packages/env/src/evm-sponsor.ts',
  'contracts/evm-delegate/',
  'scripts/lib/evm-delegate-artifacts.ts',
  'scripts/lib/evm-delegate-deploy.ts',
  'scripts/lib/evm-rpc.ts',
  'scripts/test/anvil.ts',
  'pnpm-lock.yaml',
];
/** Whether a change needs the anvil lane. */
export const evmSponsorChanged = (files) => files.some((f) => CI_FILES.includes(f) || EVM_SPONSOR_INPUTS.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p)));

/**
 * What the EVM preview's anvil lane (packages/core/test-anvil, D976: the preview engine and its fixture contracts on a
 * local node) reads: a change to any of these runs it. Prefixes end in `/`.
 */
export const EVM_PREVIEW_INPUTS = [
  'packages/core/src/evm-preview/',
  'packages/core/test-anvil/',
  'packages/core/vitest.anvil.config.ts',
  'packages/core/package.json',
  'packages/core/src/decode/evm.ts',
  'packages/core/src/decode/hex.ts',
  'packages/core/src/decode/json.ts',
  'packages/core/src/decode/summary.ts',
  'packages/core/src/display-safe.ts',
  'packages/core/src/known-tokens.ts',
  'packages/core/src/networks.ts',
  'scripts/test/anvil.ts',
  'pnpm-lock.yaml',
];
/** Whether a change needs the EVM preview's anvil lane. */
export const evmPreviewChanged = (files) => files.some((f) => CI_FILES.includes(f) || EVM_PREVIEW_INPUTS.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p)));

/** Whether the EVM delegate's Solidity dependencies are installed (by `pnpm install`: they are workspace packages). */
export function hasEvmDeps(root = ROOT) {
  return ['@openzeppelin/contracts/package.json', 'forge-std/src/Test.sol'].every((f) => existsSync(join(root, EVM_DIR, 'node_modules', f)));
}

/** The unit tests run this many packages at a time in all (pnpm's default: the PGlite and workerd suites time out on a
 * loaded machine, D140). */
export const UNIT_CONCURRENCY = 4;
/** The longest unit suite, started first in a lane of its own (D942). */
export const UNIT_LEAD = '@hana-id/api';

/** Sandbox tests run this many at a time, each with its own sandbox node (D423; CI's e2e job runs the same). */
export const SANDBOX_TEST_THREADS = 8;

/** The sandbox suite's crate (contracts/integration-tests). */
export const SANDBOX_CRATE = 'contracts/integration-tests';

/**
 * The temp folder the sandbox suite's tests run with (TMPDIR). The near-sandbox crate (via near-workspaces) writes a
 * `near-sandbox-port<port>.lock` file into the temp folder for every port it tries and never removes it, and a
 * sandbox node killed mid-run leaves its `.tmp…` home behind: thousands of entries in the shared temp folder. One
 * fixed per-user folder beside the binary cache, whatever TMPDIR says (unset over SSH it would be the world-writable
 * /tmp), for every run of every checkout: it keeps them out of the shared folder and still shares the port locks
 * between concurrent runs (they only work when every run uses the same folder). At most one file per port.
 */
export const sandboxTmp = (home = homedir()) => join(home, '.cache', 'hana-id', 'near-sandbox-tmp');

/**
 * Makes the sandbox temp folder (0700) and checks it: a real folder (not a link) owned by this user, its group and
 * other bits cleared if set. Throws otherwise.
 * @returns {string} the folder
 */
export function ensureSandboxTmp(dir = sandboxTmp(), { uid = process.getuid?.() } = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory()) throw new Error(`${dir} is not a folder (a link or a file); remove it and run again.`);
  if (uid !== undefined && st.uid !== uid) throw new Error(`${dir} is owned by uid ${st.uid}, not this user (${uid}); remove it and run again.`);
  if (st.mode & 0o077) chmodSync(dir, 0o700);
  return dir;
}

/**
 * The near-sandbox binary the sandbox lanes run (OPER-8). Without NEAR_SANDBOX_BIN_PATH, near-workspaces' build
 * script downloads it with no checksum (over rustls-webpki 0.103.17 since near-workspaces 0.24; RUSTSEC-2026-0382 was
 * 0.103.13's), and the tests then run it. So verify never lets it download: it runs only a binary whose SHA-256 is
 * pinned here. `version` is the release near-sandbox's crate (`crate`, in the sandbox crate's Cargo.lock)
 * names, the same as ci.yml's NEAR_SANDBOX_VERSION (release-supply-chain.test.ts ties the three together). `sha256`
 * is the extracted binary's, by `${process.platform}-${process.arch}`: darwin-arm64 is the dev Mac's (the S3 tarball
 * `Darwin-arm64/<version>/near-sandbox.tar.gz`, read 2026-12-16). CI pins its Linux tarball in ci.yml and runs
 * cargo itself, not verify. Another platform has no pin: add its binary's hash here to run the sandbox lanes there.
 */
export const NEAR_SANDBOX = Object.freeze({
  crate: '0.4.2',
  version: '2.14.1',
  sha256: Object.freeze({ 'darwin-arm64': 'f0faae2a35ae20cfec58682f9d2716635f6eb306a081e83da8a575ab1817fd54' }),
});

/**
 * The fixed per-user place for the checked near-sandbox binary, outside every checkout, so removing a worktree
 * never takes the only copy with it: `~/.cache/hana-id/near-sandbox/<version>/near-sandbox`. verify only reads it
 * (SHA-256 checked like any other copy); a person puts the binary there (docs/operations.md "CI and git").
 */
export function sandboxCachePath(version = NEAR_SANDBOX.version, home = homedir()) {
  return join(home, '.cache', 'hana-id', 'near-sandbox', version, 'near-sandbox');
}

/** Where near-workspaces' build script leaves the binary it downloaded, under a checkout. */
export function sandboxCopies(checkout, version = NEAR_SANDBOX.version) {
  const build = join(checkout, SANDBOX_CRATE, 'target', 'debug', 'build');
  let dirs;
  try {
    dirs = readdirSync(build).filter((d) => d.startsWith('near-sandbox-'));
  } catch {
    return [];
  }
  return dirs.map((d) => join(build, d, 'out', '.near', `near-sandbox-${version}`, 'near-sandbox')).filter((p) => existsSync(p));
}

/**
 * The checked near-sandbox binary for the sandbox lanes, or why there is none. NEAR_SANDBOX_BIN_PATH, when set, must
 * be a pinned binary. When it isn't set, the copy at the fixed per-user place (`sandboxCachePath`) is used if its hash
 * matches, else the first copy in this clone's checkouts (`git worktree list`) whose hash matches, and verify sets
 * NEAR_SANDBOX_BIN_PATH to it for every step. Nothing is downloaded.
 *
 * @returns {{ ok: true, path: string, how: string } | { ok: false, message: string }}
 */
export function sandboxBinary({ env = process.env, platform = `${process.platform}-${process.arch}`, cache = sandboxCachePath(), checkouts = () => worktrees(), hash = hashFile } = {}) {
  const pinned = NEAR_SANDBOX.sha256[platform];
  const dir = dirname(cache);
  const download = `mkdir -p ${dir} && curl -sSfL https://s3-us-west-1.amazonaws.com/build.nearprotocol.com/nearcore/Darwin-arm64/${NEAR_SANDBOX.version}/near-sandbox.tar.gz | tar -xzf - --strip-components=1 -C ${dir} Darwin-arm64/near-sandbox`;
  const how = `put one at ${cache}: ${download}, then \`shasum -a 256 ${cache}\` must print ${pinned ?? '(the pinned hash)'}; verify then finds it by itself (docs/operations.md "CI and git", the sandbox e2e)`;
  if (!pinned) {
    return { ok: false, message: `the sandbox lanes need a near-sandbox ${NEAR_SANDBOX.version} binary with a pinned SHA-256, and none is pinned for ${platform} (NEAR_SANDBOX in scripts/verify.mjs).` };
  }
  const given = env.NEAR_SANDBOX_BIN_PATH;
  if (given) {
    const got = hash(given);
    if (got === pinned) return { ok: true, path: given, how: 'NEAR_SANDBOX_BIN_PATH, SHA-256 checked' };
    return { ok: false, message: `NEAR_SANDBOX_BIN_PATH (${given}) is not the pinned near-sandbox ${NEAR_SANDBOX.version} for ${platform}: SHA-256 ${got}, expected ${pinned}. Point it at a checked copy, or ${how}.` };
  }
  if (existsSync(cache)) {
    const got = hash(cache);
    if (got === pinned) return { ok: true, path: cache, how: 'the per-user copy, SHA-256 checked' };
    return { ok: false, message: `${cache} is not the pinned near-sandbox ${NEAR_SANDBOX.version} for ${platform}: SHA-256 ${got}, expected ${pinned}. Remove it and ${how}.` };
  }
  for (const c of checkouts()) {
    for (const p of sandboxCopies(c)) if (hash(p) === pinned) return { ok: true, path: p, how: 'a checked copy another build downloaded' };
  }
  return { ok: false, message: `the sandbox lanes need the near-sandbox ${NEAR_SANDBOX.version} binary, and verify won't let near-workspaces download it unchecked (OPER-8). Nothing is at ${cache}, and no checkout of this clone has a copy with the pinned SHA-256; ${how}.` };
}

/** This clone's checkouts, the main one first (`git worktree list --porcelain`); [ROOT] when git can't say. */
function worktrees() {
  const r = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: ROOT, encoding: 'utf8' });
  const dirs = r.status === 0 ? r.stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length)) : [];
  return dirs.length ? dirs : [ROOT];
}

/**
 * The sandbox suite's lanes (D942): its two long test binaries each alone; the stamps tests, then the API's
 * meta-transaction tests (they read the stamps wasm those tests build); and the rest with the library's and the doc
 * tests. A new file under tests/ joins the last by itself.
 */
export const SANDBOX_SOLO_BINARIES = ['e2e', 'governance'];
/** The test binary the API's sandbox tests follow in their lane. */
export const SANDBOX_BEFORE_API = 'stamps';

/** The sandbox suite's integration-test targets as Cargo reports them (`cargo metadata --no-deps --offline`, kind
 * `test`), so a target in any form (`tests/x.rs`, `tests/x/main.rs`, a `[[test]]` table) is in a lane. Without a
 * working `cargo`, the auto-discovered ones: each `.rs` file under `tests/`, and each folder there with a `main.rs`. */
export function sandboxBinaries(root = ROOT) {
  // No manifest: Cargo can't answer, so it isn't asked (starting it can take seconds on a loaded machine).
  const meta = existsSync(join(root, SANDBOX_CRATE, 'Cargo.toml'))
    ? spawnSync('cargo', ['metadata', '--no-deps', '--offline', '--format-version', '1'], { cwd: join(root, SANDBOX_CRATE), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    : { status: null, stdout: '' };
  if (meta.status === 0) {
    try {
      return JSON.parse(meta.stdout).packages.flatMap((p) => p.targets.filter((t) => t.kind.includes('test')).map((t) => t.name)).sort();
    } catch {
      // not JSON: fall through to the files
    }
  }
  try {
    const dir = join(root, SANDBOX_CRATE, 'tests');
    return readdirSync(dir)
      .filter((f) => (f.endsWith('.rs') ? true : existsSync(join(dir, f, 'main.rs'))))
      .map((f) => f.replace(/\.rs$/u, ''))
      .sort();
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The Playwright stacks' ports (D942). Each browser runs against a stack of its own: base, base + 60, base + 120.

/** The stack's ports are its base plus these (apps/e2e/src/ports.ts `portsFrom`; scripts/test/verify.test.ts keeps
 * the two equal). */
export const STACK_PORT_OFFSETS = Object.freeze([0, 1, 2, 3, 4, 10, 11, 12, 13, 14, 15, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50]);
/** A stack's span: base … base + 50. */
export const STACK_SPAN = Math.max(...STACK_PORT_OFFSETS) + 1;
/** The distance between the stacks of one run: more than a stack's span, so they never meet. */
export const LANE_STRIDE = 60;
/** The default base in the main checkout (apps/e2e/src/ports.ts `DEFAULT_PORT_BASE`). */
export const DEFAULT_PORT_BASE = 4410;
/** The Fetch standard's bad ports at or above 1024 (apps/e2e/src/ports.ts `BROWSER_BLOCKED_PORTS`). */
export const BROWSER_BLOCKED_PORTS = Object.freeze([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

/** The bases a linked worktree can get by default (apps/e2e/src/checkout-port.ts `WORKTREE_PORT_BASES`). */
const WORKTREE_PORT_BASES = Array.from({ length: 446 }, (_, k) => DEFAULT_PORT_BASE + 100 * (k + 1)).filter(
  (b) => b + 50 < 49_152 && !STACK_PORT_OFFSETS.some((o) => BROWSER_BLOCKED_PORTS.includes(b + o)),
);

/** A checkout's default port base, as apps/e2e/src/checkout-port.ts picks it: 4410 in the main checkout, a hashed one
 * in a linked worktree (its `.git` is a file). */
export function checkoutPortBase(root = ROOT) {
  let linked = false;
  try {
    linked = statSync(join(root, '.git')).isFile();
  } catch {
    // no .git: the main checkout's default
  }
  if (!linked) return DEFAULT_PORT_BASE;
  let path = root;
  try {
    path = realpathSync(root);
  } catch {
    // hashed as given
  }
  const h = createHash('sha256').update(path.replace(/\/+$/u, '')).digest().readUInt32BE(0);
  return WORKTREE_PORT_BASES[h % WORKTREE_PORT_BASES.length];
}

/**
 * The run's port base: HANA_E2E_PORT_BASE when set (checked as apps/e2e/src/ports.ts checks it), else the checkout's.
 * Throws with the reason on a value the stack would refuse.
 */
export function runPortBase(value = process.env.HANA_E2E_PORT_BASE, root = ROOT) {
  if (value === undefined || value.trim() === '') return checkoutPortBase(root);
  const n = Number(value);
  if (!/^\d+$/u.test(value.trim()) || !Number.isSafeInteger(n) || n < 1024 || n + STACK_SPAN - 1 > 65535) {
    throw new Error(`HANA_E2E_PORT_BASE must be an integer from 1024 to ${65536 - STACK_SPAN} (a stack uses base … base + ${STACK_SPAN - 1}), not ${JSON.stringify(value)}`);
  }
  return n;
}

/**
 * The browsers' stacks for a run: browser k on base + k × LANE_STRIDE, every port checked. Throws when two stacks
 * would share a port, a port is past 65535, or one is a port browsers refuse.
 *
 * @returns {{ browser: string, base: number, ports: number[] }[]}
 */
export function browserLanes(base, browsers) {
  const lanes = browsers.map((browser, k) => {
    const b = base + k * LANE_STRIDE;
    return { browser, base: b, ports: STACK_PORT_OFFSETS.map((o) => b + o) };
  });
  const owner = new Map();
  for (const l of lanes) {
    for (const p of l.ports) {
      if (p > 65535) throw new Error(`base ${base}: ${l.browser}'s stack (base ${l.base}) would need port ${p}, past 65535: pick a lower HANA_E2E_PORT_BASE`);
      if (BROWSER_BLOCKED_PORTS.includes(p)) {
        throw new Error(`base ${base}: ${l.browser}'s stack (base ${l.base}) would use port ${p}, which browsers refuse (the Fetch standard's bad ports): pick another HANA_E2E_PORT_BASE`);
      }
      if (owner.has(p)) throw new Error(`base ${base}: ${owner.get(p)}'s and ${l.browser}'s stacks would both use port ${p}`);
      owner.set(p, l.browser);
    }
  }
  return lanes;
}

/** Whether the browsers' stacks run beside the sandbox suite's lanes (after the pack check), or after them. */
export const BROWSERS_BESIDE_SANDBOX = true;

/**
 * Playwright workers per stack: null keeps Playwright's default (half the cores) for one stack; several stacks share
 * E2E_WORKERS_PER_CORE × cores between them, at least E2E_MIN_WORKERS each.
 *
 * Load-aware (D985): `load` is the machine's 1-minute load average when the run is planned, before its own steps start
 * (other agents' runs, builds, browsers). Up to half the cores busy changes nothing; from there to every core busy the
 * workers fall in step, to E2E_MIN_WORKERS per stack: Playwright's 10 s waits failed on a loaded machine with the
 * workers sized for an idle one. `override` (HANA_E2E_WORKERS, parseWorkers) sets the number per stack outright.
 */
export const E2E_WORKERS_PER_CORE = 1;
export const E2E_MIN_WORKERS = 2;
export function e2eWorkers(cpus, stacks, load = 0, override = null) {
  if (override !== null) return override;
  const idle = stacks <= 1 ? null : Math.max(E2E_MIN_WORKERS, Math.floor((cpus * E2E_WORKERS_PER_CORE) / stacks));
  const share = loadShare(cpus, load);
  if (share >= 1) return idle;
  return Math.max(E2E_MIN_WORKERS, Math.floor((idle ?? Math.floor(cpus / 2)) * share));
}

/** At least this many Playwright workers per stack while the run holds the verify lock (below the cap, e2eWorkersAtStart):
 * the lock means no other verify is running, and on 2 workers the suite took 16.5 minutes against 4.4 on 8, failing no
 * more often (2026-12-21, the analysis of the batch runs): the desktop alone keeps the load average at 5 to 9. */
export const E2E_LOCKED_MIN_WORKERS = 4;

/**
 * Playwright workers per stack, sized as the step starts (not when the run is planned: the unit tests and the pack
 * check have ended by then, and the load average still counts them for minutes). `busy`: the cores in use in a short
 * CPU sample (busyCores); `own`: the cores verify's own running steps use in it (ownCores: a sandbox lane, another
 * browser's stack), which are not load to back off from. The rest sizes the workers as e2eWorkers does, from the cap
 * (half the cores for one stack, Playwright's own default; the cores shared between several) down to E2E_MIN_WORKERS,
 * or E2E_LOCKED_MIN_WORKERS under the verify lock; never over the cap. `override` (HANA_E2E_WORKERS) sets the number
 * outright.
 */
export function e2eWorkersAtStart({ cpus, stacks, busy, own = 0, override = null, locked = false }) {
  if (override !== null) return override;
  const cap = stacks <= 1 ? Math.max(1, Math.floor(cpus / 2)) : Math.max(E2E_MIN_WORKERS, Math.floor((cpus * E2E_WORKERS_PER_CORE) / stacks));
  const others = Math.max(0, busy - own);
  const sized = e2eWorkers(cpus, stacks, others) ?? cap;
  return Math.min(cap, Math.max(locked ? E2E_LOCKED_MIN_WORKERS : E2E_MIN_WORKERS, sized));
}

/** The cores in use over a short sample: the machine's CPU times twice, `ms` apart. */
export async function busyCores(ms = 1500, { read = cpuTimes, wait = (t) => new Promise((r) => setTimeout(r, t)) } = {}) {
  const sum = (cs) => cs.reduce((a, c) => ({ idle: a.idle + c.times.idle, all: a.all + c.times.user + c.times.nice + c.times.sys + c.times.irq + c.times.idle }), { idle: 0, all: 0 });
  const a = read();
  await wait(ms);
  const b = read();
  const x = sum(a);
  const y = sum(b);
  const all = y.all - x.all;
  if (!(all > 0)) return 0;
  return b.length * Math.max(0, Math.min(1, 1 - (y.idle - x.idle) / all));
}

/**
 * The cores the process trees of `pids` use (each process's %CPU over 100), from one `ps -axo pid=,ppid=,%cpu=`
 * listing: verify's own running steps.
 */
export function ownCores(pids, table = spawnSync('ps', ['-axo', 'pid=,ppid=,%cpu='], { encoding: 'utf8' }).stdout ?? '') {
  const kids = new Map();
  const cpu = new Map();
  for (const line of table.split('\n')) {
    const [pid, ppid, pc] = line.trim().split(/\s+/u).map(Number);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
    cpu.set(pid, Number.isFinite(pc) ? pc : 0);
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  let total = 0;
  const seen = new Set();
  const queue = pids.filter((p) => Number.isInteger(p));
  while (queue.length) {
    const p = queue.pop();
    if (seen.has(p)) continue;
    seen.add(p);
    total += cpu.get(p) ?? 0;
    queue.push(...(kids.get(p) ?? []));
  }
  return total / 100;
}

/**
 * Sizes a Playwright step's workers as it starts (e2eWorkersAtStart), for schedule's `beforeStart`: the step with its
 * `--workers=` replaced, and a line saying how. Other steps pass through as they are.
 */
export function workersAtStart({ cpus = availableParallelism(), override = null, locked = false, sample = busyCores, own = ownCores, log = console.log } = {}) {
  return async (s, running) => {
    if (!s.sizing) return s;
    const busy = await sample();
    const mine = own([...running.values()].map((r) => r.pid).filter(Boolean));
    const n = e2eWorkersAtStart({ cpus, stacks: s.sizing.stacks, busy, own: mine, override, locked });
    const how = override !== null ? WORKERS_ENV : `${busy.toFixed(1)} of ${cpus} cores busy, ${Math.min(busy, mine).toFixed(1)} of them verify's own${locked ? `; at least ${Math.min(E2E_LOCKED_MIN_WORKERS, n)} under the verify lock` : ''}`;
    log(`  size   ${s.title}: ${n} worker${n === 1 ? '' : 's'} (${how})`);
    return { ...s, run: s.run.map((c) => (c.retry === 'playwright' ? { ...c, args: [...c.args.filter((a) => !a.startsWith('--workers=')), `--workers=${n}`] } : c)) };
  };
}

/** The share of the idle-machine workers a load allows: 1 up to half the cores busy, then down to 0 at every core. */
export function loadShare(cpus, load) {
  if (!(load > cpus / 2)) return 1;
  return Math.max(0, Math.min(1, (cpus - load) / (cpus / 2)));
}

/**
 * vitest workers per unit-test package. The unit tests run UNIT_CONCURRENCY packages side by side (the API in its lane,
 * three more beside it), and vitest's own number is a worker per core less one in each: 4 × 9 = 36 workers on the Mac
 * mini's 10 cores (D1200). There a test of 0.4 s alone went past vitest's 5 s twice on 2026-12-21 (verify-bm650 and
 * bm650c, both at vitest's own number on an idle mini). So all packages together get at most UNIT_WORKERS_PER_CORE
 * workers a core: 5 a package on the mini (20 in all), 8 on 16 cores. Not one a core: 3 a package (12 in all) made the
 * phase 51 s longer on the mini (web 110 → 179 s, the API 275 → 323 s; much of a worker's time is waiting for its
 * workerd or its imports, not running). Load-aware (D985, as e2eWorkers): with more than half the cores busy at the
 * start, each package's workers fall in step, to UNIT_MIN_WORKERS (or the cap, if fewer): at load averages of 30 to 180
 * on 16 cores (2026-12-09) tests of 2 ms went past 5 s, their processes not running. Never more than vitest's own number
 * (the cores less one). Fewer workers run the same tests, fewer at a time. `override` (HANA_TEST_WORKERS,
 * parseTestWorkers in scripts/vitest-retry.mjs) sets the number outright.
 */
export const UNIT_MIN_WORKERS = 2;
export const UNIT_WORKERS_PER_CORE = 2;
export function unitWorkers(cpus, load = 0, override = null) {
  if (override !== null) return override;
  // vitest's own number: on a 1- or 2-core machine that is 1, under UNIT_MIN_WORKERS.
  const own = Math.max(cpus - 1, 1);
  const cap = Math.min(own, Math.max(1, Math.floor((cpus * UNIT_WORKERS_PER_CORE) / UNIT_CONCURRENCY)));
  const share = loadShare(cpus, load);
  if (share >= 1) return cap;
  return Math.min(cap, Math.max(UNIT_MIN_WORKERS, Math.floor(cap * share)));
}

/** The environment variable that sets Playwright's workers per stack (D985). */
export const WORKERS_ENV = 'HANA_E2E_WORKERS';
/** HANA_E2E_WORKERS: unset or empty = null (load-aware); else a whole number 1 … 64. Throws on anything else. */
export function parseWorkers(value) {
  if (value === undefined || value === '') return null;
  if (!/^[1-9]\d*$/u.test(value) || Number(value) > 64) throw new Error(`${WORKERS_ENV} must be a whole number of workers per browser stack, 1 to 64, not ${JSON.stringify(value)}`);
  return Number(value);
}

/** The ports a run's stacks use, as a range for messages: `base … last`. */
export const lanesSpan = (lanes) => `${lanes[0].base} … ${lanes.at(-1).base + STACK_SPAN - 1}`;

/** Whether something listens on 127.0.0.1:`port` (a connection is accepted). */
function listening(port) {
  return new Promise((res) => {
    const s = createConnection({ host: '127.0.0.1', port });
    s.setTimeout(1000);
    s.once('connect', () => {
      s.destroy();
      res(true);
    });
    s.once('timeout', () => {
      s.destroy();
      res(false);
    });
    s.once('error', () => res(false));
  });
}

/**
 * Checks before the run that the browsers' stacks can have their ports: every one must be free. Each run starts its
 * own stacks: a stack already up, even this checkout's on exactly that base, is refused too (one left running by a
 * stopped run kept its ports and health check but died at its next log line, its stdout gone, D942), and anything
 * else (another run's stack on an overlapping base, the machine's own servers) is an error now, not a timeout or a
 * wrong stack 15 minutes in.
 *
 * @returns {Promise<string | null>} the error, or null
 */
export async function checkLanePorts(lanes, { isListening = listening, health = stackHealth } = {}) {
  const problems = [];
  for (const l of lanes) {
    const busy = [];
    for (const p of l.ports) if (await isListening(p)) busy.push(p);
    if (busy.length === 0) continue;
    const stack = await health(l.base + 30);
    problems.push(`${l.browser}'s stack (base ${l.base} … ${l.base + STACK_SPAN - 1}): port${busy.length > 1 ? 's' : ''} ${busy.join(', ')} in use${stack ? ` (an e2e stack is up on base ${l.base}: stop it, \`node --import tsx src/server/main.ts\` in apps/e2e)` : ''}`);
  }
  if (problems.length === 0) return null;
  return [
    `the Playwright stacks' ports are taken: ${problems.join('; ')}.`,
    `This run's stacks use ${lanesSpan(lanes)} (${lanes.length} stack${lanes.length === 1 ? '' : 's'} ${LANE_STRIDE} apart, each base … base + ${STACK_SPAN - 1}).`,
    'Another run, a stack left running or another server is on them: stop it, or set HANA_E2E_PORT_BASE to a base whose range is free',
    `(runs side by side: bases at least ${PORT_BASE_SPACING.full} apart when any of them is --full, ${PORT_BASE_SPACING.default} for the default tier).`,
  ].join('\n');
}

/** How far apart two runs' HANA_E2E_PORT_BASE must be so their stacks never meet (docs/operations.md, D942). */
export const PORT_BASE_SPACING = Object.freeze({ default: 100, full: 200 });

/** How many other bases a run tries when HANA_E2E_PORT_BASE is unset and its checkout's base has a port taken. */
export const AUTO_PORT_BASE_TRIES = 20;
/** The usual start of the ephemeral range (macOS; IANA): no stack port goes there, the OS hands those out. */
export const EPHEMERAL_PORTS_FROM = 49_152;

/** Whether HANA_E2E_PORT_BASE is set (to anything but blanks): then it is never moved. */
export const portBaseSet = (value) => value !== undefined && value.trim() !== '';

/**
 * The other bases a run tries, in order, when HANA_E2E_PORT_BASE is unset and a port of `start` (the checkout's base)
 * is taken (2026-12-14, D1051): `spacing` apart (PORT_BASE_SPACING: 200 when the run is --full, 100 otherwise, so a
 * moved run keeps the rule for runs side by side), upwards from `start`, then from DEFAULT_PORT_BASE up to `start`; each
 * at least `spacing` from `start`, below the ephemeral range, and with no stack on a port browsers refuse
 * (browserLanes); at most `tries`.
 *
 * @returns {number[]}
 */
export function nextPortBases(start, browsers, { spacing, tries = AUTO_PORT_BASE_TRIES }) {
  const span = LANE_STRIDE * (browsers.length - 1) + STACK_SPAN;
  const top = EPHEMERAL_PORTS_FROM - span;
  const out = [];
  const take = (b) => {
    if (out.length >= tries || Math.abs(b - start) < spacing || b > top || b < 1024) return;
    try {
      browserLanes(b, browsers);
    } catch {
      return;
    }
    out.push(b);
  };
  for (let b = start + spacing; b <= top && out.length < tries; b += spacing) take(b);
  for (let b = DEFAULT_PORT_BASE; b <= start - spacing && out.length < tries; b += spacing) take(b);
  return out;
}

/**
 * The run's port base, once its browsers are known (plan's stacks), before anything runs (2026-12-14, D1051):
 *
 * - HANA_E2E_PORT_BASE set: that base, never moved (`execute` refuses it on taken ports, as before);
 * - unset: the checkout's base when every port of its stacks is free; else the first of nextPortBases whose are, with
 *   a note saying which ports were taken and which base it took; none free: an error, and nothing runs;
 * - never moved, the run stopping as before (PR 381's review, L7), when the ports may be this checkout's own: an e2e
 *   stack answers its health check on one of the checkout's stacks (another run of this checkout, or one left
 *   running), or the run holds no verify lock (`locked` false: --no-lock, so another run of this checkout may be going;
 *   one verify at a time). Moving is only for ports another program holds.
 *
 * `value` is HANA_E2E_PORT_BASE as the caller read it (main passes process.env's; no default from the environment, so
 * the tests stay hermetic). `check` is checkLanePorts and `health` stackHealth (stand-ins in the tests). Ports are
 * checked again just before the run starts (execute).
 *
 * @returns {Promise<{ base: number, note: string | null } | { error: string }>}
 */
export async function resolvePortBase({ value, start, browsers, mode, locked = true, check = checkLanePorts, health = stackHealth, tries = AUTO_PORT_BASE_TRIES }) {
  if (portBaseSet(value)) return { base: start, note: null };
  const own = browserLanes(start, browsers);
  const taken = await check(own);
  if (!taken) return { base: start, note: null };
  if (!locked) return { error: `${taken}\nThis run holds no verify lock (--no-lock), so another run of this checkout may hold them: verify doesn't move to another base then.` };
  for (const l of own) {
    if (await health(l.base + 30)) return { error: `${taken}\nAn e2e stack answers on this checkout's base (another run of this checkout, or one left running): verify doesn't move away from it. Stop it, or set HANA_E2E_PORT_BASE.` };
  }
  const spacing = PORT_BASE_SPACING[mode === 'full' ? 'full' : 'default'];
  const tried = [];
  for (const b of nextPortBases(start, browsers, { spacing, tries })) {
    if (!(await check(browserLanes(b, browsers)))) {
      const first = taken.split('\n')[0].replace(/^the Playwright stacks' ports are taken: /u, '').replace(/\.$/u, '');
      return { base: b, note: `this checkout's base ${start} has ports taken (${first}); this run uses base ${b}${tried.length ? ` (${tried.join(', ')} were taken too)` : ''}, ${spacing} apart (HANA_E2E_PORT_BASE is unset; set it to choose the base)` };
    }
    tried.push(b);
  }
  return {
    error: `${taken}\nHANA_E2E_PORT_BASE is unset, so verify tried ${tried.length} other base${tried.length === 1 ? '' : 's'} ${spacing} apart too${tried.length ? ` (${tried.join(', ')})` : ''}: each had a port taken. Stop what holds them, or set HANA_E2E_PORT_BASE to a base whose range is free.`,
  };
}

/** Whether an e2e stack answers its health check on `apiPort`. */
async function stackHealth(apiPort) {
  try {
    const res = await fetch(`http://127.0.0.1:${apiPort}/__e2e/health`, { signal: AbortSignal.timeout(2000) });
    const body = await res.json();
    return res.ok && typeof body?.fingerprint === 'string';
  } catch {
    return false;
  }
}

/**
 * The steps of a run, in phases, cheapest first: phases one after another; in a phase, lanes side by side and a
 * lane's steps in plan order (a step's lane defaults to its id: a lane of its own).
 *
 * @param {{ mode: 'quick' | 'default' | 'full', files: string[] | null, pkgs: object[],
 *   reads: Map<string, { code: Set<string>, test: Set<string> }>, dirty?: boolean, cpus?: number,
 *   forge?: boolean, evmDeps?: boolean, anvil?: boolean, load?: number, workers?: number | null }} o forge, evmDeps,
 *   anvil: whether Foundry's forge, the delegate's dependencies and anvil (with cast) are there; load, workers: for
 *   e2eWorkers (the machine's load average, HANA_E2E_WORKERS); load, testWorkers: for unitWorkers (HANA_TEST_WORKERS)
 *
 * A command's `retry` (D985) says how a failing test in it gets its one retry: 'vitest' (HANA_TEST_RETRY=1, read by
 * scripts/vitest-retry.mjs), 'playwright' (--retries=1) or 'cargo' (verify reruns the failed tests once, cargoRetry).
 * Commands without one never retry: the lockfile, gitleaks, the conflict markers, the typecheck, the contract crates'
 * cargo test and wasm, the reviewed NEAR rebuild, the EVM delegate, the advisories, the docs checks, the pack check.
 */
export function plan({
  mode,
  files,
  pkgs,
  reads,
  dirty = false,
  cpus = availableParallelism(),
  forge = hasForge(),
  evmDeps = hasEvmDeps(),
  anvil = hasAnvil(),
  portBase = runPortBase,
  sandboxTests = sandboxBinaries(),
  load = 0,
  workers = null,
  testWorkers = null,
  graph = null,
}) {
  const scope = mode === 'full' ? null : files;
  const sel = selectPackages(scope, pkgs, reads, graph);
  const e2eReachOf = () => (graph ? { reach: e2eReach(graph), pkgs: graph.pkgs, files: graph.files } : checkoutReach());
  const jobs = scope === null || scope.some((f) => VERIFY_FILES.includes(f)) ? { rust: true, web: true, e2e: true, evm: true } : { ...classify(scope, e2eReachOf()), evm: evmChanged(scope) };
  const sponsor = scope === null || scope.some((f) => VERIFY_FILES.includes(f)) || evmSponsorChanged(scope);
  const preview = scope === null || scope.some((f) => VERIFY_FILES.includes(f)) || evmPreviewChanged(scope);
  const unit = sel.all ? sel : { ...sel, names: sel.names.filter((n) => !DOCS_PACKAGES.includes(n)) };
  const notQuick = mode === 'quick' ? 'not in --quick' : null;
  const browsers = mode === 'full' ? BROWSERS : ['chromium'];
  const webSkip = notQuick ?? (jobs.web ? null : 'no web change');
  const e2eSkip = notQuick ?? (jobs.e2e ? null : 'no change reaches the Playwright stack');
  const sandboxSkip = notQuick ?? (jobs.rust ? null : 'no Rust change');
  // The ports are worked out (and checked) only when the browsers run: a bad base fails a run that needs it.
  const stacks = e2eSkip ? browsers.map((browser) => ({ browser, base: null, ports: [] })) : browserLanes(typeof portBase === 'function' ? portBase() : portBase, browsers);
  const threads = ['--', `--test-threads=${SANDBOX_TEST_THREADS}`];
  const sandboxSolo = SANDBOX_SOLO_BINARIES.filter((b) => sandboxTests.includes(b));
  const sandboxBeforeApi = sandboxTests.includes(SANDBOX_BEFORE_API) ? [SANDBOX_BEFORE_API] : [];
  const sandboxRest = sandboxTests.filter((b) => !sandboxSolo.includes(b) && !sandboxBeforeApi.includes(b));
  const perStack = e2eWorkers(cpus, stacks.length, load, workers);
  const perPackage = unitWorkers(cpus, load, testWorkers);
  // The unit tests' vitest workers per package (unitWorkers): the same tests, fewer at a time.
  const unitEnv = { CI: 'true', [TEST_WORKERS_ENV]: String(perPackage) };
  const unitLead = unit.all || unit.names.includes(UNIT_LEAD);
  const unitRest = unit.all ? unit : { ...unit, names: unit.names.filter((n) => n !== UNIT_LEAD) };

  const step = (id, title, phase, run, skip = null, lane = id) => ({ id, title, phase, lane, run, skip });
  const cmd = (c, args, cwd = '.', env = {}, retry = null) => ({ cmd: c, args, cwd, env, ...(retry ? { retry } : {}) });
  // One retry for a failing test (D985): vitest's own, through scripts/vitest-retry.mjs.
  const vitest = (c) => ({ ...c, env: { ...c.env, [RETRY_ENV]: '1' }, retry: 'vitest' });
  // The sandbox suite's tests: verify reruns the failed ones once (cargoRetry); every target runs to its end first.
  const cargoTest = (args) => cmd('cargo', ['test', '--locked', '--no-fail-fast', ...args], SANDBOX_CRATE, { TMPDIR: sandboxTmp() }, 'cargo');
  // `--no-bail`: the packages after a failed one still run; pnpm then exits 1 if any failed.
  const recursive = (script, s, concurrency, env = {}) =>
    cmd('pnpm', ['-r', '--no-bail', ...(s.all ? [] : s.names.flatMap((n) => ['--filter', n])), `--workspace-concurrency=${concurrency}`, '--reporter=append-only', script], '.', env);
  const count = (s) => (s.all ? 'all packages' : `${s.names.length} package${s.names.length === 1 ? '' : 's'}`);
  const empty = (s) => (!s.all && s.names.length === 0 ? 'no package affected' : null);

  const secrets = [cmd('gitleaks', ['git', ...GITLEAKS, '.'])];
  if (dirty) secrets.push(cmd('gitleaks', ['git', '--pre-commit', ...GITLEAKS, '.']), cmd('gitleaks', ['git', '--pre-commit', '--staged', ...GITLEAKS, '.']));
  secrets.push(cmd('node', ['scripts/secret-scan-selftest.mjs', 'gitleaks']));

  const steps = [
    // About 2 s when node_modules already match the lockfile; a lockfile out of step fails here, as in CI.
    step('install', 'lockfile (pnpm install --frozen-lockfile)', 0, [cmd('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'])]),
    step('secrets', `gitleaks (history${dirty ? ', uncommitted' : ''}, rule self-test)`, 1, secrets),
    // Unresolved merge conflicts in tracked files (their working-tree copies): under a second, in every tier. A standard
    // run once passed with markers left in five docs files, which no test reads as text (2026-12-10).
    step('conflicts', 'merge conflict markers (tracked files)', 1, [cmd('node', ['scripts/conflict-markers.mjs'])]),
    step('typecheck', `typecheck (${count(sel)})`, 1, [recursive('typecheck', sel, Math.max(4, Math.floor(cpus / 2)))], empty(sel)),
    // Beside the typecheck, not the unit tests: from cold its cargo builds use every core for minutes (D140).
    step('contract', 'contract (cargo test + wasm)', 1, CONTRACT_CRATES.flatMap((dir) => [
      cmd('cargo', ['test', '--locked'], dir),
      cmd('cargo', ['near', 'build', 'non-reproducible-wasm'], dir),
    ]), notQuick ?? (jobs.rust ? null : 'no Rust change')),
    // Journear's reviewed NEAR calls (D885): rebuild each reviewed contract with the deploy tool's command and compare
    // with every recorded deploy's code hash. In the contract lane, after its cargo builds (never beside the unit
    // tests, D140), into its own target directory. Before a deploy, not each merge. Skips (passing) without cargo-near
    // or Rust at the recorded versions, and says so in its log.
    step('reviewed-near', 'reviewed NEAR rebuild (code hashes)', 1, [cmd('pnpm', ['--filter', '@hana-id/scripts', 'run', 'reviewed-near-rebuild'])], mode === 'full' ? null : 'only in --full', 'contract'),
    // The passkey verifier against the TypeScript verifier on PASSKEY_DIFF.cases seeded proofs (D1000): in the
    // contract lane after its builds (the comparison is one test of hana-signer's test binary, built there).
    // `--exact`: one test, by its full name; verify.test.ts fails if the source no longer has it.
    step('passkey-diff', `passkey differential run (${PASSKEY_DIFF.cases} proofs: TypeScript verifier against the contract's)`, 1, [
      cmd('pnpm', ['--filter', '@hana-id/core', 'exec', 'vitest', 'run', 'test/passkey-diff.test.ts'], '.',
        { PASSKEY_DIFF_OUT: PASSKEY_DIFF.file, PASSKEY_DIFF_CASES: String(PASSKEY_DIFF.cases), PASSKEY_DIFF_SEED: String(PASSKEY_DIFF.seed) }),
      cmd('cargo', ['test', '--locked', PASSKEY_DIFF.rustTest, '--', '--exact'], PASSKEY_DIFF.crate, { PASSKEY_DIFF_CORPUS: PASSKEY_DIFF.file }),
    ], mode === 'full' ? null : 'only in --full', 'contract'),
    // The sandbox suite's test binaries, compiled here beside the other builds (from cold every core for a minute or
    // two), so its lanes later only run them.
    step('sandbox-build', 'sandbox e2e build (cargo test --no-run)', 1, [cmd('cargo', ['test', '--locked', '--no-run'], SANDBOX_CRATE)], sandboxSkip),
    // The EVM delegate (D841): the formatting, its Foundry tests, then the checked-in artifacts and test vector against the build. An
    // optional toolchain, as the browsers are: without forge, or before `pnpm install`, it skips and says why.
    step('evm', 'EVM delegate (forge fmt, test + artifacts check)', 1, [
      cmd('forge', ['fmt', '--check'], EVM_DIR),
      cmd('forge', ['test'], EVM_DIR),
      cmd('node', ['scripts/generate.mjs', '--check'], EVM_DIR),
    ], notQuick ?? (!jobs.evm ? 'no EVM delegate change'
      : !forge ? 'Foundry not installed (no `forge` on PATH; contracts/evm-delegate/README.md)'
        : !evmDeps ? 'its Solidity dependencies are not installed (run `corepack pnpm install`, then verify again)' : null)),
    // Needs the network and cargo-audit, and an advisory can fail it with no change here: before a deploy, not each merge.
    step('audit', 'dependency advisories', 1, [cmd('node', ['scripts/dep-audit.mjs'])], mode === 'full' ? null : 'only in --full'),
    // CI=true as in CI: vitest then fails on a stray `.only`. 4 packages at a time (pnpm's default), for the PGlite and
    // workerd suites; a phase of their own with the light docs checks. The API's suite, the longest by far, starts at
    // once in a lane of its own (D942: pnpm's dependency order started it last, after core, env and console-core), and
    // the rest share the other 3.
    ...(unitLead
      ? [step('unit-api', `unit tests (${UNIT_LEAD})`, 2, [vitest(cmd('pnpm', ['--filter', UNIT_LEAD, '--reporter=append-only', 'test'], '.', unitEnv))])]
      : []),
    step('unit', `unit tests (${unitLead ? `${unitRest.all ? 'all packages' : `${unitRest.names.length} package${unitRest.names.length === 1 ? '' : 's'}`} but ${UNIT_LEAD}` : count(unit)})`, 2,
      [vitest(unitLead && unitRest.all ? cmd('pnpm', ['-r', '--no-bail', '--filter', `!${UNIT_LEAD}`, `--workspace-concurrency=${UNIT_CONCURRENCY - 1}`, '--reporter=append-only', 'test'], '.', unitEnv) : recursive('test', unitRest, UNIT_CONCURRENCY - (unitLead ? 1 : 0), unitEnv))],
      empty(unitRest)),
    step('docs', 'docs checks (playbooks, integration guide, docs records)', 2, [
      cmd('pnpm', ['--no-bail', ...DOCS_PACKAGES.flatMap((n) => ['--filter', n]), '--reporter=append-only', 'test'], '.', { CI: 'true' }),
      ...DOCS_FILES.map((d) => cmd('pnpm', ['--filter', d.pkg, 'exec', 'vitest', 'run', d.file], '.', { CI: 'true' })),
    ]),
    // The sandbox nodes take ephemeral ports (near-sandbox asks the OS for free ones); the Playwright stacks their fixed
    // HANA_E2E_PORT_BASE … +50 each (below the ephemeral range). The suite's long binaries run in lanes of their own
    // (D942: each test binary is bound by its longest test while its nodes mostly wait for blocks); the wasm builds
    // the binaries share are locked across processes (tests/common/mod.rs `lock_beside`). Its last lane then runs the
    // API's NEAR meta-transaction tests on the same near-sandbox binary (apps/api test-sandbox/, D731).
    ...sandboxSolo.map((b) => step(`sandbox-${b}`, `sandbox e2e (tests/${b}.rs)`, 3, [cargoTest(['--test', b, ...threads])], sandboxSkip)),
    step('sandbox', `sandbox e2e (${sandboxBeforeApi.map((b) => `tests/${b}.rs, then `).join('')}API test:sandbox)`, 3, [
      ...sandboxBeforeApi.map((b) => cargoTest(['--test', b, ...threads])),
      vitest(cmd('pnpm', ['--filter', '@hana-id/api', 'run', 'test:sandbox'], '.', { HANA_SANDBOX_REQUIRED: '1' })),
    ], sandboxSkip),
    step('sandbox-rest', `sandbox e2e (${sandboxRest.length ? `tests/{${sandboxRest.join(',')}}.rs, ` : ''}lib, doc)`, 3, [
      cargoTest(['--lib', '--bins', ...sandboxRest.flatMap((b) => ['--test', b]), ...threads]),
      cmd('cargo', ['test', '--locked', '--doc'], SANDBOX_CRATE),
    ], sandboxSkip),
    // EVM gas sponsorship on a local anvil (D868): the real handlers and relayer object (Workers pool) and the delegate's
    // real bytecode, on its own free loopback port. Required once it runs (anvil is there): a missing node fails it.
    step('anvil', 'anvil lane (EVM sponsorship on a local node)', 3, [vitest(cmd('pnpm', ['--filter', '@hana-id/api', 'run', 'test:anvil'], '.', { HANA_ANVIL_REQUIRED: '1' }))],
      notQuick ?? (!sponsor ? 'no EVM sponsorship change' : !anvil ? 'anvil not installed (no `anvil`/`cast` on PATH; contracts/evm-delegate/README.md)' : null)),
    // The EVM preview's engine on a local anvil (D976): honest and dishonest fixture tokens, each on its own free
    // loopback port. Required once it runs (anvil is there).
    step('anvil-preview', 'anvil lane (EVM preview engine on a local node)', 3, [vitest(cmd('pnpm', ['--filter', '@hana-id/core', 'run', 'test:anvil'], '.', { HANA_ANVIL_REQUIRED: '1' }))],
      notQuick ?? (!preview ? 'no EVM preview change' : !anvil ? 'anvil not installed (no `anvil`/`cast` on PATH; contracts/evm-delegate/README.md)' : null)),
    // Before the browsers: pack's `build:lib` rewrites packages/web/src/envs.generated.ts and the SDK's dist/ while a
    // stack's build bundles @hana-id/web's pages.
    step('pack', 'SDK pack check', 3, [cmd('pnpm', ['run', 'pack:check'])], webSkip),
    // One stack per browser (D942), each on its own ports and with its own build (apps/e2e/.build/base-<base>/), side
    // by side: each stack serves the load one stack served before, and no browser's tests share another's state. One
    // retry for a failing test (D985), but for the spec files that set their own retries to 0 (the timing-dependent
    // security checks, apps/e2e/playwright.config.ts); the JSON report (its file set by runStep) names the tests that
    // passed only on it.
    ...stacks.map((l, k) =>
      Object.assign(
        step(k === 0 ? 'e2e' : `e2e-${l.browser}`, `Playwright (${l.browser})`, BROWSERS_BESIDE_SANDBOX ? 3 : 4, [
          cmd('pnpm', ['--filter', '@hana-id/e2e', 'run', 'e2e', '--forbid-only', '--project', l.browser, '--retries=1', `--reporter=${PLAYWRIGHT_REPORTERS}`, ...(perStack ? [`--workers=${perStack}`] : [])], '.', l.base === null ? {} : { HANA_E2E_PORT_BASE: String(l.base), HANA_E2E_NO_REUSE: '1' }, 'playwright'),
        ], e2eSkip),
        { stack: l, sizing: { stacks: stacks.length } },
        BROWSERS_BESIDE_SANDBOX ? { after: ['pack'] } : {},
      ),
    ),
  ];
  return { mode, selection: sel, jobs, steps, workers: perStack, testWorkers: perPackage };
}

// ---------------------------------------------------------------------------------------------------------------
// The run.

export const fmt = (ms) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}s`);

function tail(path, lines) {
  try {
    return readFileSync(path, 'utf8').split('\n').slice(-lines).join('\n');
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------------------------------------------
// One retry for a failing test (D985). A test that fails twice fails the step; a test that passed only on its retry is
// named in the step's result and, loudly, at the end of the run (and in a --full pass's record).

/** What a command gets at run time beside its own env: where its runner writes what its tests did (files beside the
 * step's log; `k` the command's place in the step). */
export function retryEnv(c, logPath, k) {
  if (c.retry === 'vitest') return { [TEST_LOG_ENV]: `${logPath}.${k}.tests.jsonl` };
  if (c.retry === 'playwright') return { PLAYWRIGHT_JSON_OUTPUT_FILE: `${logPath}.${k}.playwright.json`, [TEST_LOG_ENV]: `${logPath}.${k}.tests.jsonl` };
  return {};
}

/**
 * What scripts/vitest-retry.mjs recorded (one JSON line each): the tests that passed only on a retry, the failed ones
 * ("<file> > <test>"), and among those the ones never retried (`{ retry: 0 }`: a race test). A test that looks like a race
 * test (`isRace`, scripts/race-tests.mjs) but didn't set that counts as one that did: its pass on the retry is a failure
 * (`races` names it), and its failure a never-retried one. An unreadable line counts as a never-retried failure: what it
 * was is not known.
 */
export function vitestResults(text, isRace = (file, test) => raceThatRan(file, test, { root: ROOT })) {
  const out = { flaky: [], failed: [], neverRetried: [], races: [] };
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let v;
    try {
      v = JSON.parse(line);
    } catch {
      v = null;
    }
    if (typeof v?.file !== 'string' || typeof v?.test !== 'string') {
      out.failed.push(`(an unreadable record: ${line.slice(0, 200)})`);
      out.neverRetried.push(`(an unreadable record: ${line.slice(0, 200)})`);
      continue;
    }
    const name = `${v.file} > ${v.test}`;
    if (v.kind === 'failed') {
      out.failed.push(name);
      // `retried` null: a file that failed outside its tests, no test of its own.
      if (v.retried === false || (v.retried !== null && isRace(v.file, v.test))) out.neverRetried.push(name);
    } else if (isRace(v.file, v.test)) {
      out.failed.push(`${name} (passed only on its retry, which doesn't count: it looks like a race test)`);
      out.neverRetried.push(name);
      out.races.push(name);
    } else out.flaky.push(name);
  }
  return out;
}

const plainText = (text) => stripVTControlCharacters(text);

/** The folders of the packages pnpm says failed in a run over several (`packages/web test: Failed`, a line of pnpm's own:
 * a package's output has its folder and script in front). None for a run of one package. */
export function failedPackages(output) {
  return [...new Set([...plainText(output).matchAll(/^(\S+) [\w:-]+: Failed\r?$/gmu)].map((m) => m[1]))];
}

/** The failed packages none of whose tests is among `failed` ("<file from the repo root> > <test>"): one that crashed, or
 * failed before its tests. What failed in them is not known. */
export const unnamedPackages = (packages, failed) => packages.filter((p) => !failed.some((f) => f.startsWith(`${p}/`)));

/** The tests of a Playwright JSON report that passed only on a retry (status "flaky"): "<file>:<line> › <titles>". */
export function playwrightFlaky(report) {
  return playwrightResults(report).flaky;
}

/**
 * What a Playwright JSON report says: the tests that passed only on a retry (status "flaky"), the failed ones
 * ("unexpected"), among those the ones never retried (one attempt that failed or timed out: a spec with retries 0, a
 * timing-dependent security check), the files the failed attempts left (traces, screenshots: `attachments`), and a
 * `problem` when its own counts (`stats`) don't match what was found: then nothing it says is relied on.
 */
export function playwrightResults(report) {
  const out = { flaky: [], failed: [], neverRetried: [], attachments: [], problem: null };
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        if (t.status !== 'flaky' && t.status !== 'unexpected') continue;
        const name = `${spec.file}:${spec.line} › ${[...titles, spec.title].join(' › ')}${t.projectName ? ` [${t.projectName}]` : ''}`;
        const attempts = (t.results ?? []).filter((r) => r.status !== 'skipped');
        if (t.status === 'flaky') out.flaky.push(name);
        else {
          out.failed.push(name);
          if (attempts.length <= 1 && attempts.every((r) => r.status === 'failed' || r.status === 'timedOut')) out.neverRetried.push(name);
        }
        for (const r of attempts) for (const a of r.attachments ?? []) if (typeof a?.path === 'string') out.attachments.push(a.path);
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title]);
  };
  // The top-level suites are the files: their title is the file name, already in each spec's file.
  for (const file of report?.suites ?? []) walk(file, []);
  const stats = report?.stats;
  if (!stats || stats.flaky !== out.flaky.length || stats.unexpected !== out.failed.length) {
    out.problem = `its counts (${stats ? `${stats.flaky} flaky, ${stats.unexpected} failed` : 'none'}) don't match the tests in it (${out.flaky.length} flaky, ${out.failed.length} failed)`;
  }
  return out;
}

/**
 * What scripts/playwright-tests.mjs wrote, attempt by attempt as each ended (it survives a run that was stopped before
 * Playwright wrote its JSON report): the tests that passed only on a retry, the failed ones (an attempt that didn't end
 * as expected, not followed by one that did; an attempt interrupted by the stop doesn't count either way), among those
 * the never-retried ones (retries 0), and the failed attempts' files. null when it can't be read: no file, no `start`
 * line (Playwright never loaded the reporter) or a line that isn't a record: then what failed is not known.
 */
export function playwrightLogResults(text) {
  if (text === null) return null;
  let started = false;
  const attempts = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let v;
    try {
      v = JSON.parse(line);
    } catch {
      return null;
    }
    if (v?.kind === 'start') started = true;
    else if (v?.kind === 'attempt' && typeof v.test === 'string' && typeof v.status === 'string') attempts.set(v.test, [...(attempts.get(v.test) ?? []), v]);
    else if (v?.kind !== 'end') return null;
  }
  if (!started) return null;
  const out = { flaky: [], failed: [], neverRetried: [], attachments: [] };
  const bad = (a) => a.status !== 'skipped' && a.status !== 'interrupted' && a.status !== (a.expected ?? 'passed');
  for (const [name, as] of attempts) {
    const ended = as.filter((a) => a.status !== 'interrupted');
    if (!ended.some(bad)) continue;
    for (const a of ended) for (const f of a.attachments ?? []) if (typeof f === 'string') out.attachments.push(f);
    if (!bad(ended.at(-1))) out.flaky.push(name);
    else out.failed.push(name);
    if (ended.some((a) => bad(a) && a.retries === 0)) out.neverRetried.push(name);
  }
  return out;
}

/**
 * Copies the files a Playwright run's failed attempts left (traces, screenshots, videos) into `dir`, before the next
 * run of that stack empties its test-results folder. Returns how many were copied.
 */
export function keepEvidence(paths, dir) {
  let n = 0;
  for (const path of new Set(paths)) {
    try {
      if (!statSync(path).isFile()) continue;
      mkdirSync(dir, { recursive: true });
      copyFileSync(path, join(dir, `${String(n + 1).padStart(3, '0')}-${basename(dirname(path))}-${basename(path)}`));
      n++;
    } catch {
      // gone already: nothing to keep
    }
  }
  return n;
}

/**
 * The failed tests of a `cargo test --no-fail-fast` run, per target: [{ target: ['--test', 'governance'], names }], or
 * null when they can't all be named for certain (a build error, a test binary that crashed or was stopped, a count that
 * doesn't add up): then there is no retry. Each target's names are the last `failures:` list before its `test result:
 * FAILED. … N failed` line, and must be exactly N; the target is cargo's own `to rerun pass` hint after it.
 */
export function cargoFailures(output) {
  const lines = output.split('\n');
  const failures = [];
  let list = [];
  let listing = false;
  let result = null;
  let hints = 0;
  for (const line of lines) {
    if (line === 'failures:') {
      list = [];
      listing = true;
      continue;
    }
    if (listing) {
      const m = /^ {4}(\S+)$/u.exec(line);
      if (m) {
        list.push(m[1]);
        continue;
      }
      if (line === '' && list.length === 0) continue;
      listing = false;
    }
    const r = /^test result: FAILED\. \d+ passed; (\d+) failed;/u.exec(line);
    if (r) {
      result = Number(r[1]) === list.length && list.length > 0 ? [...new Set(list)] : 'miscounted';
      continue;
    }
    const h = /^error: test failed, to rerun pass `([^`]+)`$/u.exec(line);
    if (h) {
      hints++;
      if (!Array.isArray(result)) return null;
      const target = h[1].split(' ');
      if (target.includes('--doc') || !target.every((a) => /^[\w:./-]+$/u.test(a))) return null;
      failures.push({ target, names: result });
      result = null;
    }
  }
  return hints > 0 && failures.length === hints && result === null ? failures : null;
}

/** The command that runs a target's failed tests again, each by its exact name, with the original's test arguments. */
export function cargoRerun(c, failure) {
  const testArgs = c.args.includes('--') ? c.args.slice(c.args.indexOf('--') + 1) : [];
  return { cmd: 'cargo', args: ['test', '--locked', ...failure.target, '--', '--exact', ...failure.names, ...testArgs], cwd: c.cwd, env: c.env };
}

/** Whether a rerun ran exactly `n` tests, every one passing (a name that matched nothing would leave it short). */
export function cargoRerunPassed(output, n) {
  if (/^test result: FAILED/mu.test(output)) return false;
  const passed = [...output.matchAll(/^test result: ok\. (\d+) passed; 0 failed;/gmu)].reduce((sum, m) => sum + Number(m[1]), 0);
  return passed === n;
}

/** The retry's own settings, which a command gets only from verify, for that command (retryEnv, the `vitest` steps),
 * and the unit tests' workers (unitWorkers: the unit steps only). */
export const RETRY_OWN_ENV = Object.freeze([RETRY_ENV, TEST_LOG_ENV, 'PLAYWRIGHT_JSON_OUTPUT_FILE', TEST_WORKERS_ENV]);

/**
 * The environment a step's command starts from: verify's own, without the retry's settings. Set in the shell, or by an
 * outer verify (verify's tests run inside one), they would retry the steps that must never retry (the docs checks) and
 * point a command's records at another run's file.
 */
export function inheritedEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !RETRY_OWN_ENV.includes(k)));
}

/** Reads a file from a byte offset (a command's own part of the step's log). */
function readFrom(path, offset) {
  try {
    return readFileSync(path).subarray(offset).toString('utf8');
  } catch {
    return '';
  }
}

const readText = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

/**
 * Runs a step's commands in order, output to its log. `done` resolves to { ok, ms, failed?, cwd?, flaky, failures,
 * neverRetried, named, unread, evidence }; `stop()` ends the running command and everything it started (stopTree).
 *
 * flaky: the tests that passed only on their one retry (retryEnv, cargoFailures). For a step that failed: failures, its
 * failing command's failed tests as far as they could be named, `named` whether they all could be, and among them
 * `neverRetried` (a race test or a timing-dependent security check that failed: --resume refuses to go on from that),
 * and `unread` when a Playwright run's results could not be read at all (stopped before it wrote any). evidence: the
 * folder beside the log the failed Playwright attempts' traces were copied to, or null. `stop()` asks the command to end
 * (SIGINT: Playwright then writes its report) and ends it after `grace` ms (SIGTERM); `after` is stopTree's, for the
 * tests.
 */
export function runStep(s, logPath, { grace = STOP_GRACE_MS, after } = {}) {
  const fd = openSync(logPath, 'a');
  let child = null;
  let stopped = false;
  let stopping = null;
  const started = Date.now();
  const evidenceDir = `${logPath}.evidence`;
  const exec = (c, env) =>
    new Promise((res) => {
      appendFileSync(fd, `$ ${c.cwd === '.' ? '' : `(cd ${c.cwd}) `}${c.cmd} ${c.args.join(' ')}\n`);
      child = spawn(c.cmd, c.args, { cwd: join(ROOT, c.cwd), env: { ...inheritedEnv(), ...c.env, ...env }, stdio: ['ignore', fd, fd], detached: true });
      child.on('error', (e) => {
        appendFileSync(fd, `verify: could not start ${c.cmd}: ${e.message}\n`);
        res(127);
      });
      child.on('close', (code, signal) => res(code ?? (signal ? 128 : 1)));
    }).finally(() => {
      child = null;
      // A stopped command has ended: whatever it started and left running ends now, not after the grace.
      stopping?.finish();
      stopping = null;
    });
  const done = (async () => {
    const flaky = [];
    let evidence = null;
    const end = (ok, extra = {}) => ({ ok, ms: Date.now() - started, flaky, failures: [], neverRetried: [], named: false, unread: false, evidence, ...extra });
    try {
      for (const [k, c] of s.run.entries()) {
        if (stopped) return end(false);
        const extra = retryEnv(c, logPath, k);
        const from = statSync(logPath).size;
        let code = await exec(c, extra);
        let failures = [];
        let neverRetried = [];
        let named = false;
        let unread = false;
        if (c.retry === 'vitest') {
          const r = vitestResults(readText(extra[TEST_LOG_ENV]) ?? '');
          flaky.push(...r.flaky);
          if (r.races.length) {
            appendFileSync(fd, `verify: passed only on the retry, which doesn't count for a test that looks like a race test (a lost race is a regression), so the step fails: ${r.races.join('; ')}. Find why its first try failed\n`);
            code = code || 1;
          }
          // Since every package runs whatever fails, one may name its failed tests while another crashed: then not all
          // are named. Nor when it ended otherwise than with failed tests' 1: a kill ends the other packages too.
          const unnamed = code === 0 ? [] : unnamedPackages(failedPackages(readFrom(logPath, from)), r.failed);
          failures = [...r.failed, ...unnamed.map((p) => `${p}: failed with no failing test named`)];
          [neverRetried, named] = [r.neverRetried, code === 1 && r.failed.length > 0 && unnamed.length === 0];
        }
        if (c.retry === 'playwright') {
          // Its JSON report says what it did; the attempts' file (scripts/playwright-tests.mjs) says it too, as each
          // attempt ended, and is all there is when the run was stopped before the report was written.
          const log = playwrightLogResults(readText(extra[TEST_LOG_ENV]));
          const text = readText(extra.PLAYWRIGHT_JSON_OUTPUT_FILE);
          let r = null;
          try {
            r = text ? playwrightResults(JSON.parse(text)) : null;
          } catch {
            r = null;
          }
          if (keepEvidence([...(r?.attachments ?? []), ...(log?.attachments ?? [])], evidenceDir)) evidence = evidenceDir;
          if (!r) {
            appendFileSync(fd, `verify: Playwright's JSON report is ${text ? 'unreadable' : 'missing'}, so a test that passed only on its retry could go unnamed: the step fails\n`);
            code = code || 1;
          } else if (r.problem) {
            appendFileSync(fd, `verify: Playwright's JSON report: ${r.problem}, so what it names can't be relied on: the step fails\n`);
            code = code || 1;
          } else flaky.push(...r.flaky);
          if (r && !r.problem) [failures, named] = [r.failed, r.failed.length > 0];
          else if (log) [failures, named] = [log.failed, stopped || log.failed.length > 0];
          // A never-retried test that failed, by either account.
          neverRetried = [...new Set([...(r?.neverRetried ?? []), ...(log?.neverRetried ?? [])])];
          // Stopped with neither readable: what failed before the stop is not known.
          if (!log && (!r || r.problem)) unread = true;
        }
        if (code !== 0 && c.cmd === 'cargo' && c.args[0] === 'test' && !stopped) {
          const found = cargoFailures(readFrom(logPath, from));
          if (found) [failures, named] = [found.flatMap((f) => f.names.map((n) => `${c.cwd} ${f.target.join(' ')}: ${n}`)), true];
          if (c.retry === 'cargo') {
            if (!found) appendFileSync(fd, 'verify: no retry: the failed tests could not all be named (a build error, a crash or a stop)\n');
            else {
              let all = true;
              for (const f of found) {
                if (stopped) return end(false);
                appendFileSync(fd, `\nverify: retrying once (D985): ${f.target.join(' ')}: ${f.names.join(', ')}\n`);
                const again = cargoRerun(c, f);
                const at = statSync(logPath).size;
                const rc = await exec(again, {});
                const passed = rc === 0 && cargoRerunPassed(readFrom(logPath, at), f.names.length);
                appendFileSync(fd, `verify: retry ${passed ? 'passed' : 'FAILED'}: ${f.target.join(' ')}\n`);
                if (!passed) {
                  all = false;
                  failures = f.names.map((n) => `${c.cwd} ${f.target.join(' ')}: ${n}`);
                  break;
                }
                flaky.push(...f.names.map((n) => `${c.cwd} ${f.target.join(' ')}: ${n}`));
              }
              if (all) code = 0;
            }
          }
        }
        // A cargo run that was stopped names nothing (cargoFailures isn't asked); the vitest and Playwright records name
        // what had failed by the stop.
        if (code !== 0) return end(false, { failed: `${c.cmd} ${c.args.join(' ')}`, cwd: c.cwd, failures, neverRetried, named, unread });
      }
      return end(true);
    } finally {
      closeSync(fd);
    }
  })();
  const stop = ({ now = false } = {}) => {
    stopped = true;
    if (child?.pid) stopping = stopTree(child.pid, { grace: now ? 0 : grace, ...(after ? { after } : {}) });
  };
  return {
    done,
    stop,
    get pid() {
      return child?.pid ?? null;
    },
  };
}

/** Every descendant of `pid` (from one `ps` listing), children before their own children. */
export function descendants(pid, table = spawnSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).stdout ?? '') {
  const kids = new Map();
  for (const line of table.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line);
    if (m) kids.set(Number(m[2]), [...(kids.get(Number(m[2])) ?? []), Number(m[1])]);
  }
  const out = [];
  const queue = [pid];
  while (queue.length) for (const k of kids.get(queue.shift()) ?? []) (out.push(k), queue.push(k));
  return out;
}

/** How long a stopped step's command has to end after SIGINT before it gets SIGTERM (Playwright writes its JSON report
 * and stops its web servers in that time). */
export const STOP_GRACE_MS = 15_000;

/**
 * Stops a step's command and everything it started: its process group, and every descendant by pid, since some leave
 * the group (Playwright starts its webServer, the e2e stack, in a group of its own). A stack left running after its
 * Playwright run was stopped kept its ports, answered the health check, and died at its next log line (its stdout
 * gone), failing the next run's tests (D942). SIGINT first: Playwright handles only SIGINT, and on it ends its run
 * and writes its report (on SIGTERM it dies without); then, after `grace` ms, SIGTERM to the group and every descendant
 * seen then or before, or as soon as the command itself has ended (`finish()`, so nothing it started outlives verify).
 * `kill`, `list` and `after` (runs a function after `ms`, answering how to cancel it: by default an unref'd timer) are
 * stand-ins for the tests.
 */
export function stopTree(pid, { grace = STOP_GRACE_MS, kill = process.kill.bind(process), list = descendants, after = graceTimer } = {}) {
  const seen = new Set(list(pid));
  const send = (signal) => {
    for (const target of [-pid, ...seen]) {
      try {
        kill(target, signal);
      } catch {
        // already gone
      }
    }
  };
  let cancel = null;
  const finish = () => {
    cancel?.();
    cancel = null;
    for (const d of list(pid)) seen.add(d);
    send('SIGTERM');
  };
  if (grace <= 0) {
    send('SIGTERM');
    return { finish: () => {} };
  }
  send('SIGINT');
  cancel = after(finish, grace);
  return { finish };
}

/** stopTree's grace by default: a timer that doesn't keep verify alive by itself. */
function graceTimer(fn, ms) {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

/** A phase's lanes, of its steps that run (not skipped), in plan order: [lane, steps][]. */
export function lanes(steps, phase) {
  const out = new Map();
  for (const s of steps) if (s.phase === phase && !s.skip) out.set(s.lane, [...(out.get(s.lane) ?? []), s]);
  return [...out];
}

/** @param {string[][]} rows [step, result, start, duration] */
export function summaryTable(rows) {
  const head = ['step', 'result', 'start', 'duration'];
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r) => r.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd();
  return [line(head), line(w.map((n) => '-'.repeat(n))), ...rows.map(line)].join('\n');
}

/** The summary's rows: each step with its result, its start (from the run's start) and its duration; then the
 * wall-clock total and the steps' durations added up (what the run took one step at a time). A step carried over from
 * an earlier run (--resume, D985) shows when that pass finished, and takes no time here. */
export function summaryRows(steps, results, failed, wallMs) {
  const rows = steps.map((s) => {
    if (s.skip) return [s.title, `skip: ${s.skip}`, '', ''];
    const r = results.get(s.id);
    if (r?.carried) return [s.title, r.result, '', ''];
    return [s.title, r?.result ?? 'not run', r ? `+${fmt(r.start)}` : '', r ? fmt(r.ms) : ''];
  });
  const summed = [...results.values()].filter((r) => !r.carried).reduce((n, r) => n + r.ms, 0);
  rows.push(['total (wall clock)', failed ? 'FAIL' : 'pass', '', fmt(wallMs)], ['steps added up', '', '', fmt(summed)]);
  return rows;
}

/** A step's result in the table: `pass`, or how many of its tests passed only on their retry (D985). */
export const passResult = (flaky) => (flaky.length ? `pass (${flaky.length} passed only on a retry)` : 'pass');

/** How long the steps still running after the first failure have to end before they are stopped: far past what any of
 * them takes beside a failure, so only a step that hangs meets it. */
export const LATE_LIMIT_MS = 15 * 60_000;

/**
 * Runs the plan: phases in order; a phase's lanes side by side, a lane's steps one after another. From the first
 * failure on nothing else starts ("not run" in the table); the steps already running go on to their end, each with its
 * own result, so `failures` may hold more than one. One still running LATE_LIMIT_MS after the first failure is stopped
 * (stopTree): `stopped`, never a pass. A step in `carried` (--resume, D985) doesn't run: its earlier pass counts, and
 * the steps after it go on at once.
 *
 * @param {{ steps: object[] }} p
 * @param {{ run?: (s: object, logPath: string) => { done: Promise<object>, stop: () => void },
 *   log?: (line: string) => void, logDir?: string, carried?: Map<string, { finishedAt: string, flaky: string[] }>,
 *   onPass?: (s: object, part: { startedAt: string, finishedAt: string, flaky: string[] }) => void,
 *   beforeStart?: (s: object, running: Map<string, { pid?: number | null }>) => Promise<object> }} [deps] beforeStart:
 *   the step as it is to run, asked just before it starts (workersAtStart: Playwright's workers); onPass:
 *   called as each step passes (the parts record); run, log, logDir: stand-ins for the tests
 * @returns {Promise<{ results: Map<string, { result: string, ms: number, start: number, flaky: string[],
 *   carried?: boolean, startedAt?: string, finishedAt?: string, evidence?: string | null, out?: object }>,
 *   failed: object | null, failures: object[], stopped: object[], ms: number, logDir: string }>} out: a failed step's
 *   runStep result; failures: every failed step ({ s, log, out }) as it ended, `failed` the first of them; stopped: the
 *   steps stopped at LATE_LIMIT_MS, the same way
 */
export async function schedule(p, { run = runStep, log = console.log, logDir, carried = new Map(), onPass = () => {}, beforeStart = null } = {}) {
  const dir = logDir ?? mkdtempSync(join(tmpdir(), 'hana-verify-'));
  const results = new Map();
  const running = new Map();
  const failures = [];
  const stopped = [];
  /** The steps told to stop at the limit. */
  const late = new Set();
  let limit = null;
  const stopLate = () => {
    if (running.size) log(`  …      ${fmt(LATE_LIMIT_MS)} after the first failure: stopping ${[...running.keys()].join(', ')}`);
    for (const [id, r] of running) (late.add(id), r.stop());
  };
  const t0 = Date.now();
  const onSignal = () => {
    for (const r of running.values()) r.stop({ now: true });
    process.exit(130);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  const heartbeat = setInterval(() => {
    if (running.size) log(`  …      still running: ${[...running.keys()].join(', ')} (${fmt(Date.now() - t0)} in)`);
  }, 60_000);

  // Each step's end (whatever its result), for the steps that wait on another lane's step (`after`, D942).
  const ended = new Map(p.steps.map((s) => {
    let resolve;
    const promise = new Promise((r) => (resolve = r));
    if (s.skip) resolve();
    return [s.id, { promise, resolve }];
  }));
  const runLane = async (steps) => {
    for (const s of steps) {
      if (failures.length) return;
      const earlier = carried.get(s.id);
      if (earlier) {
        const flaky = earlier.flaky ?? [];
        results.set(s.id, { result: `${passResult(flaky)}, carried over (${earlier.finishedAt})`, ms: 0, start: 0, flaky, carried: true });
        log(`  carry  ${s.title} (passed in an earlier run, ${earlier.finishedAt})`);
        ended.get(s.id).resolve();
        continue;
      }
      if (s.after?.length) await Promise.all(s.after.map((id) => ended.get(id)?.promise));
      if (failures.length) return;
      const ready = beforeStart ? await beforeStart(s, running) : s;
      if (failures.length) return;
      const logPath = join(dir, `${s.id}.log`);
      const start = Date.now() - t0;
      const startedAt = new Date().toISOString();
      log(`  start  ${s.title}`);
      const r = run(ready, logPath);
      running.set(s.id, r);
      const out = await r.done;
      running.delete(s.id);
      const flaky = out.flaky ?? [];
      if (late.has(s.id)) {
        stopped.push({ s, log: logPath, out });
        results.set(s.id, { result: 'stopped', ms: out.ms, start, out });
        log(`  stop   ${s.title} (${fmt(out.ms)})`);
      } else if (out.ok) {
        const finishedAt = new Date().toISOString();
        results.set(s.id, { result: passResult(flaky), ms: out.ms, start, flaky, startedAt, finishedAt, evidence: out.evidence ?? null });
        log(`  pass   ${s.title} (${fmt(out.ms)})${flaky.length ? ` !!! ${flaky.length} test(s) passed only on a retry` : ''}`);
        onPass(s, { startedAt, finishedAt, flaky });
      } else {
        failures.push({ s, log: logPath, out });
        results.set(s.id, { result: 'FAIL', ms: out.ms, start, out });
        log(`  FAIL   ${s.title} (${fmt(out.ms)})`);
        // Said at once: the steps still running may take minutes.
        for (const line of whatFailed(failures.at(-1), (path) => readText(path) ?? '')) log(line);
        if (failures.length === 1) {
          log(`  …      nothing new starts${running.size ? `; still running, to their end (${fmt(LATE_LIMIT_MS)} at most): ${[...running.keys()].join(', ')}` : ''}`);
          limit = setTimeout(stopLate, LATE_LIMIT_MS);
          // A step waiting on another lane's step stops waiting (it never starts).
          for (const e of ended.values()) e.resolve();
        }
      }
      ended.get(s.id).resolve();
    }
  };
  try {
    for (const ph of [...new Set(p.steps.map((s) => s.phase))].sort((a, b) => a - b)) {
      if (failures.length) break;
      await Promise.all(lanes(p.steps, ph).map(([, steps]) => runLane(steps)));
    }
  } finally {
    clearInterval(heartbeat);
    clearTimeout(limit);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
  return { results, failed: failures[0] ?? null, failures, stopped, ms: Date.now() - t0, logDir: dir };
}

/**
 * A line of help for a failure whose cause is known from its log, or null. The sandbox lane's first build in a fresh
 * worktree downloads the near-sandbox binary (an archive of about 29 MB for 2.14.1) in near-workspaces' build script;
 * when that fails, the checked binary at the per-user place (`sandboxCachePath`) or another checkout's can be reused (docs/operations.md "CI and git", the sandbox e2e).
 */
export function failureHint(stepId, log) {
  if (/^sandbox(?:-|$)/u.test(stepId) && /Could not install sandbox|failed to run custom build command for `near-workspaces/u.test(log)) {
    return 'hint: the near-sandbox binary did not download; put the checked one at ~/.cache/hana-id/near-sandbox/<version>/near-sandbox, or set NEAR_SANDBOX_BIN_PATH to one another checkout has, and run again (docs/operations.md "CI and git", the sandbox e2e).';
  }
  return null;
}

/** How many failing tests (or lines) the list at the end names per step; the rest are counted. */
export const FAILURES_LISTED = 25;

/**
 * What a failed step's log says failed, for a step whose failing tests nothing recorded (the typecheck, the docs checks):
 * vitest's `FAIL  <file> > <test>` lines and TypeScript's errors, each once, with the package's folder where pnpm put it
 * in front. For reading only: what refuses a resume never rests on it.
 */
export function failingLines(output) {
  const out = new Set();
  for (const line of plainText(output).split('\n')) {
    const m = /^(?:(\S+) [\w:-]+: )?\s*(?:FAIL\s+(\S.*\S)|(\S+\(\d+,\d+\): error TS\d+: .*\S))\s*$/u.exec(line);
    if (m) out.add(`${m[1] ? `${m[1]}: ` : ''}${m[2] ?? m[3]}`);
  }
  return [...out];
}

/** What failed in a failed step, a line each: its failing tests, else what its log names (failingLines, the packages),
 * else its command; then its log. */
function whatFailed({ log, out }, read) {
  let what = out.failures ?? [];
  if (!what.length) what = failingLines(read(log));
  if (!what.length) what = failedPackages(read(log)).map((p) => `${p}: failed`);
  if (!what.length && !out.ok) what = [`\`${out.failed ?? 'its command'}\``];
  const more = what.length - FAILURES_LISTED;
  return [...what.slice(0, FAILURES_LISTED).map((t) => (t.length > 300 ? `${t.slice(0, 300)}…` : t)), ...(more > 0 ? [`… and ${more} more`] : []), `log: ${log}`].map((l) => `           ${l}`);
}

/**
 * The run's last lines when it failed: one short list of every failed step and, under each, what failed in it
 * (whatFailed), then the steps stopped at LATE_LIMIT_MS; null when nothing failed.
 *
 * @param {{ s: object, log: string, out: object }[]} failures schedule's
 * @param {(path: string) => string} [read] a log's text
 * @param {{ s: object, log: string, out: object }[]} [stopped] schedule's
 */
export function failureList(failures, read = (path) => readText(path) ?? '', stopped = []) {
  if (!failures.length) return null;
  return [`FAILED: ${failures.length} step${failures.length === 1 ? '' : 's'}`, ...failures.flatMap((f) => [`  FAIL   ${f.s.title}`, ...whatFailed(f, read)]), ...stopped.flatMap((f) => [`  STOP   ${f.s.title}: still running ${fmt(LATE_LIMIT_MS)} after the first failure`, ...whatFailed(f, read)])].join('\n');
}

/** The end of a failed step's log: its last `lines` lines or, when pnpm ran several packages, that of each failed one's
 * own lines (the log's end is then often a package that passed), `lines` in all, at least 20 each. */
export function failedTail(text, lines = 60) {
  const all = plainText(text).split('\n');
  const packages = failedPackages(text);
  if (!packages.length) return all.slice(-lines).join('\n');
  const each = Math.max(20, Math.floor(lines / packages.length));
  return packages.map((p) => all.filter((l) => l.startsWith(`${p} `)).slice(-each).join('\n')).join('\n\n');
}

/**
 * The loud end-of-run block (D985): every test that passed only on its one retry, by step, those of carried passes
 * included, and where the failed attempts' traces were kept; null when there are none.
 */
export function flakyReport(steps, results) {
  const lines = [];
  let n = 0;
  for (const s of steps) {
    const r = results.get(s.id);
    for (const t of r?.flaky ?? []) (n++, lines.push(`!!!   ${s.title}${r.carried ? ' (an earlier run)' : ''}: ${t}`));
    if (r?.flaky?.length && r.evidence) lines.push(`!!!   ${s.title}: the failed attempts' traces and screenshots: ${r.evidence}`);
  }
  if (n === 0) return null;
  return [
    '',
    '!!! '.padEnd(100, '!'),
    `!!! PASSED ONLY ON A RETRY: ${n} test${n === 1 ? '' : 's'} failed once, then passed on the one retry. The run counts;`,
    '!!! each of these is flaky: find its cause (docs/operations.md "CI and git", the retry).',
    ...lines,
    '!!! '.padEnd(100, '!'),
  ].join('\n');
}

/**
 * What a run's failed and stopped steps leave in the parts record for --resume (D985): each failed step (and each
 * stopped one that had failed tests of its own) with its failed tests, its log, the failed attempts' traces, and why it
 * refuses a resume, or null. A resume is refused when a never-retried test failed (a race test or a timing-dependent
 * security check: passing it in a later run would hide that it failed once), when a step whose tests include such
 * ones failed without its failures all named, or when a stopped Playwright step's results could not be read at all.
 *
 * @param {object[]} steps the plan's steps
 * @param {Map<string, object>} results schedule's
 * @param {{ run: string, logDir: string }} o
 */
export function failureRecords(steps, results, { run, logDir }) {
  const out = [];
  for (const s of steps) {
    const r = results.get(s.id);
    if (!r?.out || (r.result !== 'FAIL' && !r.out.failures?.length && !r.out.neverRetried?.length && !r.out.unread)) continue;
    const o = r.out;
    const holdsNeverRetried = s.run.some((c) => c.retry === 'vitest' || c.retry === 'playwright');
    const refuses = o.neverRetried?.length
      ? `a never-retried test failed (${o.neverRetried[0]}${o.neverRetried.length > 1 ? `, and ${o.neverRetried.length - 1} more` : ''})`
      : r.result === 'FAIL' && holdsNeverRetried && !o.named
        ? 'its failed tests could not all be named, so a never-retried one may be among them'
        : o.unread
          ? 'it was stopped before its test results could be read, so a never-retried test may have failed in it'
          : null;
    out.push({ step: s.id, title: s.title, run, tests: (o.failures ?? []).slice(0, 50), log: join(logDir, `${s.id}.log`), evidence: o.evidence ?? null, refuses });
  }
  return out;
}

/**
 * After a run: records a --full pass for `pnpm deploy:env` (D958) when stampRefusal allows it. Returns the line to
 * print, or null for a run that isn't --full (nothing to say).
 *
 * `parts` (D985): every step's pass the full pass is made of, this run's and those carried over by --resume ({ run,
 * startedAt, finishedAt, flaky }, verify-stamp.mjs assembled): the record says how many runs, its oldest part, and every
 * test that passed only on a retry; a part grown past PARTS_MAX_AGE_MS by now is refused. `earlierFailures`: what failed
 * in the earlier runs those passes came from (verify-stamp.mjs readParts' failures), written into the record; one that
 * refuses a resume (a never-retried test) refuses the record too, unless every part is this run's (`runId`): one run
 * that passed every step by itself is what such a failure asks for.
 *
 * @param {{ mode: string, ok: boolean, before: object | null, after: object | null, ms: number, skipped?: string[],
 *   parts?: object[], expectedParts?: number | null, earlierFailures?: object[], runId?: string | null, now?: Date,
 *   write?: typeof writeStamp }} o
 *   skipped: the steps that did not run ("<title>: <why>"), kept in the record so deploy:env's plan shows them (a missing
 *   Foundry or anvil, say); expectedParts: how many steps run (each must have a pass)
 */
export function recordFullPass({ mode, ok, before, after, ms, skipped = [], parts = [], expectedParts = null, earlierFailures = [], runId = null, now = new Date(), write = writeStamp }) {
  if (mode !== 'full') return null;
  const why = stampRefusal({ mode, ok, before, after });
  if (why) return `verify: no full pass recorded for deploy:env: ${why}`;
  if (expectedParts !== null && parts.length !== expectedParts) return `verify: no full pass recorded for deploy:env: ${parts.length} of the ${expectedParts} steps that run have a pass`;
  const a = assembled(parts, { now: now.getTime() });
  if (a.problem) return `verify: no full pass recorded for deploy:env: ${a.problem}; run \`corepack pnpm verify --full\` again`;
  const alone = runId !== null && parts.length > 0 && parts.every((p) => p.run === runId);
  const refusal = alone ? null : failuresRefusal(earlierFailures);
  if (refusal) return `verify: no full pass recorded for deploy:env: ${refusal}`;
  try {
    const earlier = failureLines(earlierFailures);
    const path = write(after.dir, { commit: after.head, tree: after.tree, finishedAt: now.toISOString(), ms, skipped, runs: a.runs, oldestPassAt: a.oldestPassAt, flaky: a.flaky, earlierFailures: earlier });
    const from = a.runs > 1 ? `, assembled from ${a.runs} runs, the oldest part from ${a.oldestPassAt}` : '';
    const retried = a.flaky.length ? `; ${a.flaky.length} test(s) passed only on a retry, listed in the record` : '';
    const failedBefore = earlier.length ? `; ${earlier.length} failure(s) of the earlier runs, ${alone ? 'then this run passed every step' : 'passed on resume'}, listed in the record` : '';
    return `verify: full pass recorded for deploy:env (tree ${after.tree.slice(0, 12)}, commit ${after.head.slice(0, 12)}${from}${retried}${failedBefore}): ${path}`;
  } catch (e) {
    return `verify: could not record the full pass for deploy:env: ${e.message}`;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// --resume (D985): a --full run on a clean tree keeps each step's pass (verify-stamp.mjs, the parts record); `--full
// --resume` carries the ones that still count and runs the rest.

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * Environment variables that don't change what a step checks, left out of settingsFingerprint (every other one counts,
 * by its value's hash): verify's own (where a run's stacks listen, their workers, the lock, the retry's switch and
 * files: verify sets those per command), and the shell's and terminal's bookkeeping, which changes from one session to
 * the next. PATH is left out too: what it finds is counted by version (TOOL_VERSIONS), and it holds a per-shell folder
 * on some setups (fnm). `npm_*` and pnpm's own are left out: they differ between `pnpm verify` and `node
 * scripts/verify.mjs`, and pnpm's version is counted.
 */
export const FINGERPRINT_ENV_IGNORED = Object.freeze([
  'HANA_E2E_PORT_BASE', WORKERS_ENV, TEST_WORKERS_ENV, SKIP_ENV, STALE_ENV, WAIT_ENV, RETRY_ENV, TEST_LOG_ENV,
  'PATH', 'PWD', 'OLDPWD', 'SHLVL', '_', 'TERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'TERM_SESSION_ID', 'COLORTERM', 'COLUMNS', 'LINES',
  'SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY', 'SSH_SOCKET_DIR', 'DISPLAY', 'WINDOWID', 'TMUX', 'TMUX_PANE', 'STY',
  'XPC_FLAGS', 'XPC_SERVICE_NAME', '__CFBundleIdentifier', '__CF_USER_TEXT_ENCODING', 'SECURITYSESSIONID', 'LaunchInstanceID', 'Apple_PubSub_Socket_Render', 'OSLogRateLimit',
  'EDITOR', 'VISUAL', 'GIT_EDITOR', 'PAGER', 'LESS', 'MANPATH', 'INFOPATH', 'FPATH', 'LSCOLORS', 'LS_COLORS', 'CLICOLOR', 'HISTFILE', 'HISTSIZE',
  'FNM_MULTISHELL_PATH', 'CONDA_CHANGEPS1', 'INIT_CWD', 'PNPM_SCRIPT_SRC_DIR', 'NODE', 'COREPACK_ROOT', 'CLAUDECODE', 'AI_AGENT',
  // Windows only (whether a command name is looked up in the current folder first); nothing that runs here reads it:
  // checked 2026-12-08 in the node, git, gitleaks, cargo, rustc, forge, anvil, cast, cargo-near, cargo-audit, workerd
  // and near-sandbox binaries, the Rust standard library and every package's JavaScript. COREPACK_ENABLE_AUTO_PIN, by
  // contrast, still counts: pnpm runs through corepack, which with it set writes a `packageManager` field into a folder's
  // package.json that has none (as a test's temporary project may).
  'NoDefaultCurrentDirectoryInExePath',
]);
/** Prefixes of the same kind: terminals' and agents' per-session values, and npm's per-invocation ones. */
export const FINGERPRINT_ENV_IGNORED_PREFIXES = Object.freeze(['npm_', 'WARP_', 'ITERM_', 'VSCODE_', 'KITTY_', 'GHOSTTY_', 'ALACRITTY_', 'WEZTERM_', 'CLAUDE_', 'SPACESHIP_']);
/** Settings that name a file the steps read: its contents count too (a different near-sandbox binary or Sputnik DAO
 * wasm at the same path is a different check). */
export const FINGERPRINT_FILES = Object.freeze(['NEAR_SANDBOX_BIN_PATH', 'SPUTNIK_DAO_WASM', 'SECRET_SCAN_CONFIG']);

const ignoredSetting = (k) => FINGERPRINT_ENV_IGNORED.includes(k) || FINGERPRINT_ENV_IGNORED_PREFIXES.some((p) => k.startsWith(p));

/** A step's commands as a hash: a carried pass must be for the same ones (the port base and the worker count aside). */
export function stepFingerprint(s) {
  const run = s.run.map((c) => ({
    cmd: c.cmd,
    args: c.args.filter((a) => !a.startsWith('--workers=')),
    cwd: c.cwd,
    env: Object.entries(c.env).filter(([k]) => !FINGERPRINT_ENV_IGNORED.includes(k)).sort(([a], [b]) => (a < b ? -1 : 1)),
    retry: c.retry ?? null,
  }));
  return sha256(JSON.stringify({ id: s.id, title: s.title, run }));
}

/** The tools whose versions a carried pass must share (each asked in the checkout and in every crate: a crate's
 * rust-toolchain file picks its own Rust). A missing tool counts as its own value. */
export const TOOL_VERSIONS = Object.freeze([
  { cmd: 'node', args: ['--version'] },
  { cmd: 'pnpm', args: ['--version'] },
  { cmd: 'git', args: ['--version'] },
  { cmd: 'gitleaks', args: ['version'] },
  { cmd: 'cargo', args: ['--version'], crates: true },
  { cmd: 'rustc', args: ['--version'], crates: true },
  { cmd: 'cargo', args: ['near', '--version'] },
  { cmd: 'cargo', args: ['audit', '--version'] },
  { cmd: 'forge', args: ['--version'] },
  { cmd: 'anvil', args: ['--version'] },
  { cmd: 'cast', args: ['--version'] },
]);

/**
 * The tools a run's steps depend on beyond the tree, as one hash: Node (this one and the one on PATH), the platform and
 * TOOL_VERSIONS (cast too: the anvil lanes' scripts call it). Any change and nothing is carried over.
 */
export function toolFingerprint({ root = ROOT, version = toolVersion } = {}) {
  const versions = TOOL_VERSIONS.flatMap((t) => (t.crates ? ['.', ...CONTRACT_CRATES, SANDBOX_CRATE] : ['.']).map((dir) => [`${dir}: ${t.cmd} ${t.args.join(' ')}`, version(t.cmd, t.args, join(root, dir))]));
  return sha256(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, versions }));
}

/**
 * The environment a run's steps see, as one hash: every variable but the ignored ones (FINGERPRINT_ENV_IGNORED and its
 * prefixes), by name and the hash of its value, and the contents of the files FINGERPRINT_FILES name. Values are never
 * kept or printed; `names` (the variables counted) are, so a refusal can say which were added or removed.
 *
 * @returns {{ hash: string, names: string[] }}
 */
export function settingsFingerprint({ env = process.env, fileHash = hashFile } = {}) {
  const names = Object.keys(env).filter((k) => env[k] !== undefined && !ignoredSetting(k)).sort();
  const values = names.map((k) => [k, sha256(env[k] ?? '')]);
  const files = FINGERPRINT_FILES.filter((k) => env[k]).map((k) => [k, fileHash(env[k])]);
  return { hash: sha256(JSON.stringify({ values, files })), names };
}

function toolVersion(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 60_000 });
  if (r.error || r.status !== 0) return `absent (${r.error?.code ?? r.status})`;
  return `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().slice(0, 500);
}

function hashFile(path) {
  try {
    return sha256(readFileSync(path));
  } catch (e) {
    return `unreadable (${e.code ?? e.message})`;
  }
}

/**
 * What a --full run keeps and carries (D985). Only a --full run on a clean tree keeps its passes. A plain --full starts
 * the tree's record afresh (an earlier run's passes no longer count, nor its failures but those that refuse a resume:
 * those stay, for the tree, until one run passes every step by itself); --resume carries what verify-stamp.mjs
 * carryOver allows, with the earlier runs' failures, and starts the record with just those. A refused resume runs every
 * step and starts the record as a plain --full does.
 *
 * @param {{ mode: string, resume: boolean, before: object | null, checkout: string, tools: () => string,
 *   settings: () => { hash: string, names: string[] }, steps: object[], now: number, read?: typeof readParts }} o tools,
 *   settings: called only when passes can be kept
 * @returns {{ parts: object | null, carried: Map<string, object>, fingerprints: Map<string, string>, notes: string[] }}
 */
export function prepareParts({ mode, resume, before, checkout, tools, settings, steps, now, read = readParts }) {
  const out = { parts: null, carried: new Map(), fingerprints: new Map(), notes: [] };
  if (mode !== 'full') return out;
  if (!before) {
    out.notes.push(`not a git checkout: this run's passes are not kept${resume ? ' and none is carried over' : ''}`);
    return out;
  }
  if (!before.clean) {
    out.notes.push(`the tree has uncommitted or untracked changes: this run's passes are not kept${resume ? ' and none is carried over' : ''} (--resume needs a clean tree)`);
    return out;
  }
  const t = tools();
  const e = settings();
  const run = steps.filter((s) => !s.skip).map((s) => ({ id: s.id, fingerprint: stepFingerprint(s) }));
  out.fingerprints = new Map(run.map((r) => [r.id, r.fingerprint]));
  out.parts = newParts({ tree: before.tree, commit: before.head, checkout, tools: t, settings: e.hash, settingNames: e.names });
  const earlier = read(before.dir, before.tree);
  // A failure no resume may pass over stays in the record of its tree, whatever runs next and on whichever commit of
  // that tree (an amend keeps the tree, and a pass of the tree counts for every commit of it), until one run passes
  // every step by itself (execute clears it then): a plain --full or a refused resume that fails elsewhere keeps it.
  const keepRefusing = () => {
    if (!earlier) return;
    for (const f of earlier.failures.filter((x) => x.refuses)) {
      out.parts.failures.push(f);
      out.notes.push(`${resume ? '--resume' : '--full'}: kept in the record until one run passes every step by itself: ${f.title}: ${f.refuses}`);
    }
  };
  if (!resume) {
    keepRefusing();
    return out;
  }
  const c = carryOver(earlier, { tree: before.tree, commit: before.head, checkout, tools: t, settings: e.hash, settingNames: e.names, steps: run, now });
  if (c.refused) {
    out.notes.push(`--resume: nothing carried over: ${c.refused}; every step runs, as a plain --full`);
    keepRefusing();
    return out;
  }
  for (const [id, p] of c.carried) out.parts.steps[id] = p;
  out.parts.failures = [...earlier.failures];
  out.carried = c.carried;
  for (const d of c.dropped) out.notes.push(`--resume: ${d.id} runs again: ${d.why}`);
  out.notes.push(`--resume: ${c.carried.size} of ${run.length} steps carried over from earlier runs; ${run.length - c.carried.size} run now`);
  for (const line of failureLines(earlier.failures)) out.notes.push(`--resume: failed in an earlier run (kept in the record if this run passes): ${line}`);
  return out;
}

/** Every step's pass a full pass is made of (carried and this run's), for recordFullPass, each test named by step. */
export function partsOf(steps, results, carried, runId) {
  return steps
    .filter((s) => !s.skip)
    .map((s) => {
      const c = carried.get(s.id);
      const r = results.get(s.id);
      const p = c ?? (r?.finishedAt ? { run: runId, startedAt: r.startedAt, finishedAt: r.finishedAt, flaky: r.flaky } : null);
      return p && { run: p.run, startedAt: p.startedAt, finishedAt: p.finishedAt, flaky: (p.flaky ?? []).map((t) => `${s.title}: ${t}`) };
    })
    .filter(Boolean);
}

/**
 * Keeps a run's passes in the parts record as they come (D985), and its failures at the end. While the run goes, the
 * record holds a failure that refuses a resume ("did not finish"): a run stopped by Ctrl-C, a crash or a kill leaves it,
 * since what failed in it is not known; `finish` replaces it with what did fail (or, when this run passed every step by
 * itself, `passedAlone`, clears every failure but those of a step it skipped). Before each write it takes in the
 * failures that refuse a resume which another run (two at once, under --no-lock) put in the record and this run hasn't
 * seen. A pass is kept only while the checkout is still clean on the tree and
 * HEAD the run started on: once it isn't (seen after any step), the record is written without any pass and with a
 * failure that refuses a resume, so the next --resume carries nothing, and nothing more of the run is kept.
 *
 * @param {{ before: object, parts: object | null, fingerprints: Map<string, string>, runId: string,
 *   state?: () => object | null, save?: (parts: object) => void, read?: () => object | null, log?: (line: string) => void }} o
 *   state: the checkout now (checkoutState); save: writes the record (writeParts); read: the record on disk now
 *   (readParts); a save that throws stops the keeping
 */
export function passKeeper({
  before,
  parts,
  fingerprints,
  runId,
  state = () => checkoutState(gitIn(ROOT), ROOT),
  save = (p) => writeParts(before.dir, p),
  read = () => readParts(before.dir, before.tree),
  log = console.log,
}) {
  let kept = parts;
  const keyOf = (f) => JSON.stringify([f.step, f.title, f.run, f.refuses]);
  // Every failure this run has had in its record (cleared ones too): only others, new on disk, are taken in.
  const seen = new Set((parts?.failures ?? []).map(keyOf));
  const ownFailure = (step, title, refuses) => ({ step, title, run: runId, tests: [], log: null, evidence: null, refuses });
  const unfinished = ownFailure('(run)', `the --full run of ${runId}`, 'it did not finish (Ctrl-C, a crash or a kill), so what failed in it is not known');
  const write = () => {
    try {
      const onDisk = read();
      for (const f of onDisk?.failures ?? []) {
        if (!f.refuses || seen.has(keyOf(f))) continue;
        seen.add(keyOf(f));
        kept.failures.push(f);
      }
      for (const f of kept.failures) seen.add(keyOf(f));
      save(kept);
    } catch (e) {
      log(`verify: could not keep this run's passes for --resume: ${e.message}`);
      kept = null;
    }
  };
  if (kept) {
    kept.failures.push(unfinished);
    write();
  }
  const unchanged = (what) => {
    const now = state();
    if (now?.clean && now.head === before.head && now.tree === before.tree) return true;
    log(`verify: the checkout changed during the run (seen ${what}): the record keeps no pass, and --resume will run every step`);
    kept.steps = {};
    kept.failures = [...kept.failures.filter((f) => f !== unfinished), ownFailure('(checkout)', 'the checkout', `it changed during the run of ${runId} (seen ${what}), so what that run passed can't be relied on`)];
    write();
    kept = null;
    return false;
  };
  return {
    get parts() {
      return kept;
    },
    onPass(s, part) {
      if (!kept || !unchanged(`after ${s.title}`)) return;
      kept.steps[s.id] = { fingerprint: fingerprints.get(s.id), startedAt: part.startedAt, finishedAt: part.finishedAt, run: runId, flaky: part.flaky };
      write();
    },
    finish(records, { passedAlone = false, skipped = [] } = {}) {
      if (!kept || !unchanged('at the end')) return;
      // A pass of one run clears what refused a resume, but for a step it skipped (it never ran again).
      kept.failures = passedAlone ? kept.failures.filter((f) => f.refuses && skipped.includes(f.step)) : [...kept.failures.filter((f) => f !== unfinished), ...records];
      write();
    },
  };
}

/**
 * The hash a routine pass is kept under (verify-stamp.mjs writePass): the mode, each step's id, whether it runs (and
 * why not) and its commands (stepFingerprint: the port base and the worker count aside), the tools and the settings.
 * Another base that selects other packages, a skipped step that now runs, a new node or pnpm: another hash.
 */
export function routinePlan(p, { tools, settings }) {
  const steps = p.steps.map((s) => ({ id: s.id, skip: s.skip ?? null, fingerprint: s.skip ? null : stepFingerprint(s) }));
  return sha256(JSON.stringify({ kind: 'verify routine pass', mode: p.mode, steps, tools, settings }));
}

/**
 * What a routine run (default or --quick) carries from a pass of the same tree (verify-stamp.mjs passProblem): every
 * step that runs but the lockfile and the secrets scan (NEVER_CARRIED), as schedule's `carried`. Nothing for --full, a
 * checkout with changes, `--rerun`, or a pass that doesn't count (the note says why), another checkout's among them.
 *
 * @param {{ p: object, before: object | null, rerun: boolean, plan: () => string, read?: typeof readPass, now: number,
 *   checkout?: string }} o checkout: this checkout's real path (default: this script's)
 * @returns {{ carried: Map<string, { finishedAt: string, flaky: string[] }>, note: string | null, keep: boolean }} keep:
 *   whether this run's pass is to be recorded (a routine run on a clean checkout that carried nothing)
 */
export function routineCarry({ p, before, rerun, plan, read = readPass, now, checkout = realpathSync(ROOT) }) {
  const none = (note, keep) => ({ carried: new Map(), note, keep });
  if (!PASS_MODES.includes(p.mode) || !before) return none(null, false);
  if (!before.clean) return none(null, false);
  if (rerun) return none('--rerun: every step runs, whatever passed on this tree before', true);
  const steps = p.steps.filter((s) => !s.skip && !NEVER_CARRIED.includes(s.id)).map((s) => s.id);
  const prev = read(before.dir, p.mode, before.tree);
  if (!prev) return none(null, true);
  const why = passProblem(prev, { mode: p.mode, tree: before.tree, plan: plan(), steps, now, checkout });
  if (why) return none(`an earlier pass of this tree doesn't count (${why}): every step runs`, true);
  const carried = new Map(steps.map((id) => [id, { finishedAt: prev.finishedAt, flaky: prev.flaky[id] ?? [] }]));
  const label = p.mode === 'quick' ? '`pnpm verify --quick`' : '`pnpm verify`';
  return {
    carried,
    note: `this tree (${before.tree.slice(0, 12)}) passed ${label} with the same steps at ${prev.finishedAt} (commit ${prev.commit.slice(0, 12)}): only the lockfile and the secrets scan run again; \`--rerun\` runs every step`,
    keep: false,
  };
}

/**
 * Runs a plan and records what it earned: the exit code, 1 when any step failed. A run with any failed step records no
 * full pass (deploy:env's) and no routine pass, whatever passed beside it. `state` (the checkout now) and `tools` (their
 * versions' hash) are stand-ins for the tests.
 */
export async function execute(p, before = null, o = { resume: false, rerun: false, locked: false }, { state = () => checkoutState(gitIn(ROOT), ROOT), tools = () => toolFingerprint() } = {}) {
  const stacks = p.steps.filter((s) => s.stack && !s.skip).map((s) => s.stack);
  if (stacks.length) {
    const taken = await checkLanePorts(stacks);
    if (taken) {
      console.log(`verify: ${taken}\nNothing was run.`);
      return 1;
    }
  }
  // Before the settings are fingerprinted: the binary verify picks is part of them, as one set by hand is.
  if (p.steps.some((s) => /^sandbox(?:-|$)/u.test(s.id) && !s.skip)) {
    const bin = sandboxBinary();
    if (!bin.ok) {
      console.log(`verify: ${bin.message}\nNothing was run.`);
      return 1;
    }
    console.log(`verify: near-sandbox: ${bin.path} (${bin.how})`);
    process.env.NEAR_SANDBOX_BIN_PATH = bin.path;
    try {
      ensureSandboxTmp();
    } catch (e) {
      console.log(`verify: the sandbox temp folder: ${e.message}\nNothing was run.`);
      return 1;
    }
  }
  const runId = `${new Date().toISOString()} pid ${process.pid}`;
  const prep = prepareParts({ mode: p.mode, resume: o.resume, before, checkout: realpathSync(ROOT), tools, settings: () => settingsFingerprint(), steps: p.steps, now: Date.now() });
  for (const n of prep.notes) console.log(`verify: ${n}`);
  const earlierFailures = prep.parts ? [...prep.parts.failures] : [];
  const keeper = passKeeper({ before, parts: prep.parts, fingerprints: prep.fingerprints, runId, state });
  let planHash = null;
  const routinePlanHash = () => (planHash ??= routinePlan(p, { tools: tools(), settings: settingsFingerprint().hash }));
  const routine = routineCarry({ p, before, rerun: Boolean(o.rerun), plan: routinePlanHash, now: Date.now() });
  if (routine.note) console.log(`verify: ${routine.note}`);
  const carried = p.mode === 'full' ? prep.carried : routine.carried;
  const beforeStart = workersAtStart({ override: parseWorkers(process.env[WORKERS_ENV]), locked: Boolean(o.locked) });
  const { results, failed, failures, stopped, ms, logDir } = await schedule(p, { carried, onPass: keeper.onPass, beforeStart });
  if (routine.keep && !failed) {
    const after = state();
    if (after?.clean && after.head === before.head && after.tree === before.tree) {
      const ran = p.steps.filter((s) => !s.skip).map((s) => s.id);
      const flaky = Object.fromEntries(ran.map((id) => [id, results.get(id)?.flaky ?? []]).filter(([, f]) => f.length));
      try {
        writePass(before.dir, { mode: p.mode, tree: before.tree, commit: before.head, finishedAt: new Date().toISOString(), plan: routinePlanHash(), steps: ran, flaky, checkout: realpathSync(ROOT) });
        console.log(`verify: pass kept for this tree (${before.tree.slice(0, 12)}): the same run on it within a day carries it (\`--rerun\` runs every step)`);
      } catch (e) {
        console.log(`verify: could not keep this run's pass: ${e.message}`);
      }
    } else console.log('verify: the checkout changed during the run: its pass is not kept');
  }
  for (const f of failures) {
    console.log(`\n--- ${f.s.title}: \`${f.out.failed}\`${f.out.cwd === '.' ? '' : ` (in ${f.out.cwd})`} failed. Last lines of ${f.log}:\n`);
    console.log(failedTail(readText(f.log) ?? ''));
    console.log('---');
    if (f.out.evidence) console.log(`The failed attempts' traces and screenshots: ${f.out.evidence}`);
    const hint = failureHint(f.s.id, tail(f.log, 400));
    if (hint) console.log(hint);
  }
  console.log(`\n${summaryTable(summaryRows(p.steps, results, failed, ms))}\n\nLogs: ${logDir}`);
  const flaky = flakyReport(p.steps, results);
  if (flaky) console.log(flaky);
  const records = failureRecords(p.steps, results, { run: runId, logDir });
  const recorded = recordFullPass({
    mode: p.mode,
    ok: !failed,
    before,
    after: p.mode === 'full' ? state() : null,
    ms,
    skipped: p.steps.filter((s) => s.skip).map((s) => `${s.title}: ${s.skip}`),
    parts: partsOf(p.steps, results, prep.carried, runId),
    expectedParts: p.steps.filter((s) => !s.skip).length,
    earlierFailures,
    runId,
  });
  if (recorded) console.log(recorded);
  keeper.finish(records, {
    passedAlone: !failed && prep.carried.size === 0 && Boolean(recorded?.startsWith('verify: full pass recorded')),
    skipped: p.steps.filter((s) => s.skip).map((s) => s.id),
  });
  if (failed && keeper.parts) {
    const refusal = failuresRefusal(keeper.parts.failures);
    console.log(
      refusal
        ? `verify: \`--resume\` will run every step: ${refusal}.`
        : 'verify: this run\'s passes are kept: on this same commit, `corepack pnpm verify --full --resume` runs only the failed steps and those that never ran (and the lockfile, the secrets scan and the advisories).',
    );
  }
  const list = failureList(failures, undefined, stopped);
  if (list) console.log(`\n${list}`);
  return failed ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------------------------

export function parseArgs(argv) {
  const o = { mode: 'default', all: false, base: 'origin/develop', plan: false, json: false, files: null, help: false, lock: true, resume: false, rerun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--quick' || a === '--full') {
      const m = a.slice(2);
      if (o.mode !== 'default' && o.mode !== m) throw new Error('--quick and --full exclude each other');
      o.mode = m;
    } else if (a === '--all') o.all = true;
    else if (a === '--base') {
      o.base = argv[++i];
      if (!o.base || o.base.startsWith('-')) throw new Error('--base needs a ref');
    } else if (a === '--plan') o.plan = true;
    else if (a === '--no-lock') o.lock = false;
    else if (a === '--resume') o.resume = true;
    else if (a === '--rerun') o.rerun = true;
    else if (a === '--json') o.json = true;
    else if (a === '--files') {
      o.files = argv.slice(i + 1);
      break;
    } else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown option ${a} (see --help)`);
  }
  if (o.files && !o.plan) throw new Error('--files is only for --plan: a real run measures the diff');
  if (o.json && !o.plan) throw new Error('--json is only for --plan');
  if (o.resume && o.mode !== 'full') throw new Error('--resume is only for --full: it carries over the steps an earlier --full run passed on this tree');
  if (o.rerun && o.mode === 'full') throw new Error('--rerun is for the default tier and --quick: --full always runs every step (--resume is its way to carry passes)');
  return o;
}

function help() {
  return readFileSync(fileURLToPath(import.meta.url), 'utf8')
    .split('\n')
    .slice(1)
    .filter((l) => l.startsWith('//'))
    .map((l) => l.replace(/^\/\/ ?/u, ''))
    .join('\n');
}

/**
 * Takes the machine-wide verify lock for this run (held until the process exits: verify-lock.mjs releases it then),
 * or says why the run goes without it. Throws on a bad limit in the environment.
 *
 * @param {{ lock: boolean, mode: string }} o the parsed arguments
 * @param {{ env?: NodeJS.ProcessEnv, root?: string, log?: (line: string) => void, acquire?: typeof acquireLock,
 *   lockOptions?: object }} [deps] stand-ins for the tests (lockOptions: acquireLock's clock, sleep and liveness check)
 * @returns {Promise<{ ok: true, skipped?: string } | { ok: false, message: string }>}
 */
export async function takeLock(o, { env = process.env, root = ROOT, log = console.log, acquire = acquireLock, lockOptions = {} } = {}) {
  if (!o.lock || skipRequested(env)) {
    const why = o.lock ? `${SKIP_ENV}=1` : '--no-lock';
    log(`verify: running without the verify lock (${why}): other verify runs on this machine are not waited for.`);
    return { ok: true, skipped: why };
  }
  const dir = lockDir(root);
  if (!dir) {
    log('verify: not a git checkout: running without the verify lock.');
    return { ok: true, skipped: 'not a git checkout' };
  }
  // As the waiting lines show it, in brackets: `verify, default tier`, `verify --full`, `verify --quick`.
  const label = o.mode === 'default' ? 'verify, default tier' : `verify --${o.mode}`;
  return acquire({ dir, cwd: root, label, log, ...lockLimits(env), onExit: true, ...lockOptions });
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`verify: ${e.message}`);
    process.exit(2);
  }
  if (o.help) {
    console.log(help());
    return;
  }
  // Before the change is measured: the run checks the tree as it is when its turn comes.
  let locked = false;
  if (!o.plan) {
    let lock;
    try {
      lock = await takeLock(o);
    } catch (e) {
      console.error(`verify: ${e.message}`);
      process.exit(2);
    }
    if (!lock.ok) {
      console.log(lock.message);
      process.exit(WAIT_EXIT_CODE);
    }
    locked = !lock.skipped;
  }
  const pkgs = workspacePackages();
  const reads = scanReads(pkgs);
  const graph = fileGraph({ root: ROOT });
  const change = o.files
    ? { files: o.files, reason: `${o.files.length} file(s) given` }
    : o.all || o.mode === 'full'
      ? { files: null, reason: 'everything (--all or --full)' }
      : changedFiles(o.base);
  const dirty = !o.files && git(['status', '--porcelain']).stdout.trim() !== '';
  let p;
  const planWith = (extra = {}) => plan({ mode: o.mode, files: change.files, pkgs, reads, graph, dirty, load: loadavg()[0], workers: parseWorkers(process.env[WORKERS_ENV]), testWorkers: parseTestWorkers(process.env[TEST_WORKERS_ENV]), ...extra });
  try {
    p = planWith();
  } catch (e) {
    console.error(`verify: ${e.message}`);
    process.exit(2);
  }
  // HANA_E2E_PORT_BASE unset and a port of this checkout's base taken: the next free base (D1051). Not for --plan,
  // which reads nothing.
  let portNote = null;
  const planned = p.steps.filter((s) => s.stack && !s.skip).map((s) => s.stack);
  if (!o.plan && planned.length) {
    const r = await resolvePortBase({ value: process.env.HANA_E2E_PORT_BASE, start: planned[0].base, browsers: planned.map((l) => l.browser), mode: o.mode, locked });
    if ('error' in r) {
      console.log(`verify: ${r.error}\nNothing was run.`);
      process.exitCode = 1;
      return;
    }
    if (r.base !== planned[0].base) {
      p = planWith({ portBase: r.base });
      portNote = r.note;
    }
  }
  if (o.json) {
    console.log(JSON.stringify({ mode: p.mode, change: change.reason, files: change.files, selection: p.selection, jobs: p.jobs, steps: p.steps }, null, 2));
    return;
  }
  const head = git(['rev-parse', '--short', 'HEAD']).stdout.trim();
  console.log(`verify ${o.mode === 'default' ? '(default)' : `--${o.mode}`} at ${head}${dirty ? ' + uncommitted changes' : ''}`);
  console.log(`  change:   ${change.reason}`);
  console.log(`  packages: ${p.selection.all ? 'all' : p.selection.names.join(', ') || 'none'} (${p.selection.reason})`);
  console.log(`  jobs:     Rust ${p.jobs.rust ? 'affected' : 'not affected'}, web ${p.jobs.web ? 'affected' : 'not affected'}, Playwright ${p.jobs.e2e ? 'affected' : 'not affected'}, EVM ${p.jobs.evm ? 'affected' : 'not affected'}`);
  if (p.steps.some((s) => (s.id === 'unit' || s.id === 'unit-api') && !s.skip)) {
    const how = process.env[TEST_WORKERS_ENV] ? TEST_WORKERS_ENV : `at most ${UNIT_WORKERS_PER_CORE} a core in all; load ${loadavg()[0].toFixed(1)} on ${availableParallelism()} cores; ${TEST_WORKERS_ENV} sets it`;
    console.log(`  unit:     ${p.testWorkers} vitest workers per package, ${UNIT_CONCURRENCY} packages at a time (${how})`);
  }
  const stacks = p.steps.filter((s) => s.stack && !s.skip).map((s) => s.stack);
  if (stacks.length) {
    const load = loadavg()[0];
    const workers = process.env[WORKERS_ENV]
      ? `${p.workers} per browser (${WORKERS_ENV})`
      : `sized as each browser's stack starts, from a CPU sample (at least ${E2E_LOCKED_MIN_WORKERS} under the verify lock; load ${load.toFixed(1)} on ${availableParallelism()} cores now; ${WORKERS_ENV} sets it)`;
    console.log(`  ports:    ${lanesSpan(stacks)} (${stacks.map((l) => `${l.browser} ${l.base}`).join(', ')}; HANA_E2E_PORT_BASE)`);
    if (portNote) console.log(`  ports:    ${portNote}`);
    console.log(`  workers:  ${workers}`);
  }
  console.log('');
  if (o.plan) {
    for (const s of p.steps) {
      console.log(`${s.skip ? 'skip   ' : `phase ${s.phase}`}  ${s.title}${s.skip ? ` (${s.skip})` : s.lane === s.id ? '' : ` (lane ${s.lane}: one step after another)`}`);
      if (!s.skip) for (const c of s.run) console.log(`         ${c.cwd === '.' ? '' : `(cd ${c.cwd}) `}${Object.entries(c.env).map(([k, v]) => `${k}=${v} `).join('')}${c.cmd} ${c.args.join(' ')}${c.retry ? `   [one retry: ${c.retry}]` : ''}`);
    }
    return;
  }
  // Every mode reads the checkout: --full for its stamp and parts, the others for a routine pass of the same tree.
  process.exitCode = await execute(p, checkoutState(gitIn(ROOT), ROOT), { resume: o.resume, rerun: o.rerun, locked });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
