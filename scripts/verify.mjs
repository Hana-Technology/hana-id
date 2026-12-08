#!/usr/bin/env node
// `pnpm verify`: the local gate before a merge (D413; docs/operations.md "CI and git"), with CI on or off (D387,
// D857). Runs what CI runs for the change, picked from the diff against origin/develop with CI's own rules
// (scripts/ci-changes.mjs, D383), cheapest first, failing fast:
//
//   pnpm verify --quick   lockfile, gitleaks, typecheck and unit tests of the affected packages, the docs checks
//   pnpm verify           + what CI runs on a PR: contract (cargo test + wasm) and sandbox e2e if Rust changed; SDK
//                           pack check and Playwright on Chromium if web code changed; the EVM delegate (forge fmt,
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
//
// One retry for a failing test (D985): vitest suites (HANA_TEST_RETRY=1, scripts/vitest-retry.mjs), Playwright
// (--retries=1, but for the spec files that set their retries to 0: the timing-dependent security checks) and the
// sandbox lanes' cargo tests (each failed test rerun once by its exact name). A test that fails twice fails the run;
// one that passed only on its retry is named in a loud `!!! PASSED ONLY ON A RETRY` block at the end. Never retried:
// the lockfile, gitleaks, the typecheck, the contract crates, the reviewed NEAR rebuild, the EVM delegate, the
// advisories, the docs checks, the pack check.
//
// Resume (D985): a --full run on a clean tree keeps each step's pass (scripts/verify-stamp.mjs, the parts record);
// `--full --resume` carries over those still valid (same tree, checkout, tools and settings, commands; at most 6 hours
// old; never the lockfile) and runs the rest; the full pass is recorded only when every step has one, saying from how
// many runs. Playwright's workers per browser follow the load average when the run is planned (HANA_E2E_WORKERS=<n>
// sets them).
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
// + 50, or base … base + 170 in --full: every one of those ports is checked before anything runs, and a run on taken
// ports stops at once. Runs side by side: bases 200 apart when any of them is --full, 100 otherwise.
//
// Each step's output goes to a log in the system temp dir; a failing step's tail is printed, its running siblings are
// stopped and nothing after it starts. Unit tests run 4 packages at a time in all and never beside another heavy step:
// the PGlite suites start a WASM Postgres per test file (30 s / 60 s timeouts, D140) and time out on a loaded machine.
// A --full pass on a clean tree is recorded for `pnpm deploy:env` (scripts/verify-stamp.mjs, D958): a file in git's
// own folder, keyed by the commit's tree. No dependencies beyond Node's standard library.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createConnection } from 'node:net';
import { availableParallelism, loadavg, tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CI_FILES, EVM_DIR, classify, evmChanged, isDocOnly } from './ci-changes.mjs';
import { SKIP_ENV, STALE_ENV, WAIT_ENV, WAIT_EXIT_CODE, acquireLock, lockDir, lockLimits, skipRequested } from './verify-lock.mjs';
import { assembled, carryOver, checkoutState, gitIn, newParts, readParts, stampRefusal, writeParts, writeStamp } from './verify-stamp.mjs';
import { FLAKY_LOG_ENV, RETRY_ENV } from './vitest-retry.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** A change to these runs everything, as CI_FILES do in CI: they decide what runs (and, for vitest-retry.mjs, how every
 * vitest suite retries under verify, D985). No package counts as reading them: every vitest config names
 * vitest-retry.mjs, and a change elsewhere in scripts/ must not run every package for that. */
export const VERIFY_FILES = ['scripts/verify.mjs', 'scripts/verify-hook.mjs', '.githooks/pre-push', 'scripts/vitest-retry.mjs', 'scripts/vitest-retry.d.mts'];

/** Packages whose whole suites are docs checks (docs/playbooks.md generated from the package, and the commands and
 * decisions the playbooks cite; docs/integration.md's quoted example): they run in every tier, in the docs step. */
export const DOCS_PACKAGES = ['@hana-id/playbooks', '@hana-id/example-identity-verify'];
/** Docs-check files inside larger suites, also run in the docs step. */
export const DOCS_FILES = [{ pkg: '@hana-id/core', file: 'test/integration-doc.test.ts' }];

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
const RELATIVE = /(?<![\w.$/-])((?:\.\.\/)+[\w.@-]*(?:\/[\w.@-]+)*)/gu;
const REPO_ROOT_JOIN = /repoRoot\s*,\s*((?:['"][^'"]+['"]\s*,\s*)*['"][^'"]+['"])/gu;
const ROOT_RELATIVE = /['"`]((?:apps|packages|examples|scripts|docs|contracts|envs|legacy|\.github)\/[^'"`\s$]*)/gu;
const ROOT_MARKDOWN = /['"`]([\w.-]+\.md)['"`]/gu;

/**
 * Repo paths a file names: `../` paths from its dir, `join(repoRoot, '…', …)`, quoted root-relative paths (unless the
 * package has an entry of that name, as in a vitest config's `'scripts/test/**'`) and quoted names of root Markdown
 * files. Over-reporting only runs more tests.
 *
 * @param {string} file the file's repo path
 * @param {{ rootFiles?: Set<string>, ownDirs?: Set<string> }} [ctx] the repo root's entries; the package dir's entries
 */
export function pathsNamed(file, text, { rootFiles = new Set(), ownDirs = new Set() } = {}) {
  const out = new Set();
  const add = (p) => {
    const n = posix.normalize(p).replace(/\/+$/u, '');
    if (n && n !== '.' && !n.startsWith('..')) out.add(n);
  };
  for (const m of text.matchAll(RELATIVE)) add(posix.join(posix.dirname(file), m[1]));
  for (const m of text.matchAll(REPO_ROOT_JOIN)) add([...m[1].matchAll(/['"]([^'"]+)['"]/gu)].map((s) => s[1]).join('/'));
  for (const m of text.matchAll(ROOT_RELATIVE)) if (!ownDirs.has(m[1].split('/')[0])) add(m[1]);
  for (const m of text.matchAll(ROOT_MARKDOWN)) if (rootFiles.has(m[1])) add(m[1]);
  return out;
}

/** The text without comment lines (`//`, `/*`, ` * `) and trailing ` // …` comments: paths named in prose are not
 * reads. URLs (`https://`) are kept. */
export function withoutComments(text) {
  return text
    .split('\n')
    .filter((l) => !/^\s*(?:\/\/|\/\*|\*)/u.test(l))
    .map((l) => l.replace(/\s\/\/\s.*$/u, ''))
    .join('\n');
}

/** A test or a test config (path inside its package): no other package imports it. */
export function isTestFile(pathInPackage) {
  const parts = pathInPackage.split('/');
  const name = parts.at(-1) ?? '';
  return (
    parts.slice(0, -1).some((d) => d === 'test' || d === 'tests' || d.startsWith('test-')) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(name) ||
    /^(?:vitest|playwright)(?:\.[\w-]+)*\.config\.[cm]?[jt]s$/u.test(name)
  );
}

/**
 * The paths each package's tracked files name (git ls-files: nothing under node_modules, nothing generated), split
 * into what its code names (`code`: other packages may import that code) and what its tests and test configs name.
 *
 * @returns {Map<string, { code: Set<string>, test: Set<string> }>}
 */
export function scanReads(pkgs, root = ROOT) {
  const ls = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (ls.status !== 0) throw new Error(`git ls-files failed: ${ls.stderr}`);
  const rootFiles = new Set(readdirSync(root));
  const ownDirs = new Map(pkgs.map((p) => [p.name, new Set(readdirSync(join(root, p.dir)))]));
  const reads = new Map(pkgs.map((p) => [p.name, { code: new Set(), test: new Set() }]));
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
    const into = reads.get(owner.name)[isTestFile(f.slice(owner.dir.length + 1)) ? 'test' : 'code'];
    for (const p of pathsNamed(f, withoutComments(text), { rootFiles, ownDirs: ownDirs.get(owner.name) })) if (!VERIFY_FILES.includes(p)) into.add(p);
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
 * - a package's own change changes its code, and so the code of every package that depends on it or whose code
 *   names a path in it (a build script bundling another app), transitively; each of those runs, and so does every
 *   package whose tests or test configs name a path in one of them (a vitest config bundling another Worker, a test
 *   importing another app's helpers);
 * - documentation outside the packages (docs/, root Markdown) runs the packages that name it, without the transitive
 *   step (no code changed).
 *
 * @param {string[] | null} files changed paths; null = everything
 * @param {Map<string, { code: Set<string>, test: Set<string> }>} reads from scanReads
 * @returns {{ all: true, reason: string } | { all: false, names: string[], reason: string }}
 */
export function selectPackages(files, pkgs, reads) {
  if (files === null) return { all: true, reason: 'everything (--all, --full or no usable base)' };
  const changed = new Set();
  const docs = [];
  for (const f of files) {
    if (CI_FILES.includes(f) || VERIFY_FILES.includes(f)) return { all: true, reason: `${f} decides what runs: every package` };
    const owner = ownerOf(f, pkgs);
    if (owner) changed.add(owner.name);
    else if (isDocOnly(f)) docs.push(f);
    else return { all: true, reason: `${f} is outside every package (the tests read such files): every package` };
  }
  const byName = new Map(pkgs.map((p) => [p.name, p]));
  const named = (n, kinds) => kinds.flatMap((k) => [...(reads.get(n)?.[k] ?? [])]);
  const affected = new Set(changed);
  const queue = [...changed];
  while (queue.length) {
    const x = byName.get(queue.pop());
    for (const p of pkgs) {
      if (affected.has(p.name)) continue;
      if (p.deps.includes(x.name) || named(p.name, ['code']).some((path) => reaches(path, x))) {
        affected.add(p.name);
        queue.push(p.name);
      }
    }
  }
  const selected = new Set(affected);
  let readers = 0;
  for (const p of pkgs) {
    if (selected.has(p.name)) continue;
    const paths = named(p.name, ['code', 'test']);
    if (paths.some((path) => [...affected].some((a) => reaches(path, byName.get(a)))) || docs.some((d) => covers(paths, d))) {
      selected.add(p.name);
      readers++;
    }
  }
  const names = pkgs.map((p) => p.name).filter((n) => selected.has(n));
  const why = `${changed.size} changed, ${affected.size - changed.size} depend on them, ${readers} read them${docs.length ? ` or the ${docs.length} changed doc(s)` : ''}`;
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
  const meta = spawnSync('cargo', ['metadata', '--no-deps', '--offline', '--format-version', '1'], { cwd: join(root, SANDBOX_CRATE), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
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
export const STACK_PORT_OFFSETS = Object.freeze([0, 1, 2, 3, 10, 11, 20, 21, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 50]);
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

/** The share of the idle-machine workers a load allows: 1 up to half the cores busy, then down to 0 at every core. */
export function loadShare(cpus, load) {
  if (!(load > cpus / 2)) return 1;
  return Math.max(0, Math.min(1, (cpus - load) / (cpus / 2)));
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
 *   e2eWorkers (the machine's load average, HANA_E2E_WORKERS)
 *
 * A command's `retry` (D985) says how a failing test in it gets its one retry: 'vitest' (HANA_TEST_RETRY=1, read by
 * scripts/vitest-retry.mjs), 'playwright' (--retries=1) or 'cargo' (verify reruns the failed tests once, cargoRetry).
 * Commands without one never retry: the lockfile, gitleaks, the typecheck, the contract crates' cargo test and wasm, the
 * reviewed NEAR rebuild, the EVM delegate, the advisories, the docs checks, the pack check.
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
}) {
  const scope = mode === 'full' ? null : files;
  const sel = selectPackages(scope, pkgs, reads);
  const jobs = scope === null || scope.some((f) => VERIFY_FILES.includes(f)) ? { rust: true, web: true, evm: true } : { ...classify(scope), evm: evmChanged(scope) };
  const sponsor = scope === null || scope.some((f) => VERIFY_FILES.includes(f)) || evmSponsorChanged(scope);
  const preview = scope === null || scope.some((f) => VERIFY_FILES.includes(f)) || evmPreviewChanged(scope);
  const unit = sel.all ? sel : { ...sel, names: sel.names.filter((n) => !DOCS_PACKAGES.includes(n)) };
  const notQuick = mode === 'quick' ? 'not in --quick' : null;
  const browsers = mode === 'full' ? BROWSERS : ['chromium'];
  const webSkip = notQuick ?? (jobs.web ? null : 'no web change');
  const sandboxSkip = notQuick ?? (jobs.rust ? null : 'no Rust change');
  // The ports are worked out (and checked) only when the browsers run: a bad base fails a run that needs it.
  const stacks = webSkip ? browsers.map((browser) => ({ browser, base: null, ports: [] })) : browserLanes(typeof portBase === 'function' ? portBase() : portBase, browsers);
  const threads = ['--', `--test-threads=${SANDBOX_TEST_THREADS}`];
  const sandboxSolo = SANDBOX_SOLO_BINARIES.filter((b) => sandboxTests.includes(b));
  const sandboxBeforeApi = sandboxTests.includes(SANDBOX_BEFORE_API) ? [SANDBOX_BEFORE_API] : [];
  const sandboxRest = sandboxTests.filter((b) => !sandboxSolo.includes(b) && !sandboxBeforeApi.includes(b));
  const perStack = e2eWorkers(cpus, stacks.length, load, workers);
  const unitLead = unit.all || unit.names.includes(UNIT_LEAD);
  const unitRest = unit.all ? unit : { ...unit, names: unit.names.filter((n) => n !== UNIT_LEAD) };

  const step = (id, title, phase, run, skip = null, lane = id) => ({ id, title, phase, lane, run, skip });
  const cmd = (c, args, cwd = '.', env = {}, retry = null) => ({ cmd: c, args, cwd, env, ...(retry ? { retry } : {}) });
  // One retry for a failing test (D985): vitest's own, through scripts/vitest-retry.mjs.
  const vitest = (c) => ({ ...c, env: { ...c.env, [RETRY_ENV]: '1' }, retry: 'vitest' });
  // The sandbox suite's tests: verify reruns the failed ones once (cargoRetry); every target runs to its end first.
  const cargoTest = (args) => cmd('cargo', ['test', '--locked', '--no-fail-fast', ...args], SANDBOX_CRATE, {}, 'cargo');
  const recursive = (script, s, concurrency, env = {}) =>
    cmd('pnpm', ['-r', ...(s.all ? [] : s.names.flatMap((n) => ['--filter', n])), `--workspace-concurrency=${concurrency}`, '--reporter=append-only', script], '.', env);
  const count = (s) => (s.all ? 'all packages' : `${s.names.length} package${s.names.length === 1 ? '' : 's'}`);
  const empty = (s) => (!s.all && s.names.length === 0 ? 'no package affected' : null);

  const secrets = [cmd('gitleaks', ['git', ...GITLEAKS, '.'])];
  if (dirty) secrets.push(cmd('gitleaks', ['git', '--pre-commit', ...GITLEAKS, '.']), cmd('gitleaks', ['git', '--pre-commit', '--staged', ...GITLEAKS, '.']));
  secrets.push(cmd('node', ['scripts/secret-scan-selftest.mjs', 'gitleaks']));

  const steps = [
    // About 2 s when node_modules already match the lockfile; a lockfile out of step fails here, as in CI.
    step('install', 'lockfile (pnpm install --frozen-lockfile)', 0, [cmd('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'])]),
    step('secrets', `gitleaks (history${dirty ? ', uncommitted' : ''}, rule self-test)`, 1, secrets),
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
      ? [step('unit-api', `unit tests (${UNIT_LEAD})`, 2, [vitest(cmd('pnpm', ['--filter', UNIT_LEAD, '--reporter=append-only', 'test'], '.', { CI: 'true' }))])]
      : []),
    step('unit', `unit tests (${unitLead ? `${unitRest.all ? 'all packages' : `${unitRest.names.length} package${unitRest.names.length === 1 ? '' : 's'}`} but ${UNIT_LEAD}` : count(unit)})`, 2,
      [vitest(unitLead && unitRest.all ? cmd('pnpm', ['-r', '--filter', `!${UNIT_LEAD}`, `--workspace-concurrency=${UNIT_CONCURRENCY - 1}`, '--reporter=append-only', 'test'], '.', { CI: 'true' }) : recursive('test', unitRest, UNIT_CONCURRENCY - (unitLead ? 1 : 0), { CI: 'true' }))],
      empty(unitRest)),
    step('docs', 'docs checks (playbooks, integration guide)', 2, [
      cmd('pnpm', [...DOCS_PACKAGES.flatMap((n) => ['--filter', n]), '--reporter=append-only', 'test'], '.', { CI: 'true' }),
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
          cmd('pnpm', ['--filter', '@hana-id/e2e', 'run', 'e2e', '--forbid-only', '--project', l.browser, '--retries=1', '--reporter=list,json', ...(perStack ? [`--workers=${perStack}`] : [])], '.', l.base === null ? {} : { HANA_E2E_PORT_BASE: String(l.base), HANA_E2E_NO_REUSE: '1' }, 'playwright'),
        ], webSkip),
        { stack: l },
        BROWSERS_BESIDE_SANDBOX ? { after: ['pack'] } : {},
      ),
    ),
  ];
  return { mode, selection: sel, jobs, steps, workers: perStack };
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

/** What a command gets at run time beside its own env: where its runner writes the tests that passed only on a retry
 * (files beside the step's log; `k` the command's place in the step). */
export function retryEnv(c, logPath, k) {
  if (c.retry === 'vitest') return { [FLAKY_LOG_ENV]: `${logPath}.${k}.flaky.jsonl` };
  if (c.retry === 'playwright') return { PLAYWRIGHT_JSON_OUTPUT_FILE: `${logPath}.${k}.playwright.json` };
  return {};
}

/** The tests scripts/vitest-retry.mjs recorded (one JSON line each): "<file> > <test>". */
export function vitestFlaky(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (typeof v?.file === 'string' && typeof v?.test === 'string') out.push(`${v.file} > ${v.test}`);
    } catch {
      out.push(`(unreadable record: ${line.slice(0, 200)})`);
    }
  }
  return out;
}

/** The tests of a Playwright JSON report that passed only on a retry (status "flaky"): "<file>:<line> › <titles>". */
export function playwrightFlaky(report) {
  const out = [];
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        if (t.status === 'flaky') out.push(`${spec.file}:${spec.line} › ${[...titles, spec.title].join(' › ')}${t.projectName ? ` [${t.projectName}]` : ''}`);
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title]);
  };
  // The top-level suites are the files: their title is the file name, already in each spec's file.
  for (const file of report?.suites ?? []) walk(file, []);
  return out;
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
 * Runs a step's commands in order, output to its log. `done` resolves to { ok, ms, failed?, cwd?, flaky }; `stop()`
 * kills the running command's process group. `flaky`: the tests that passed only on their one retry (retryEnv,
 * cargoFailures).
 */
export function runStep(s, logPath) {
  const fd = openSync(logPath, 'a');
  let child = null;
  let stopped = false;
  const started = Date.now();
  const exec = (c, env) =>
    new Promise((res) => {
      appendFileSync(fd, `$ ${c.cwd === '.' ? '' : `(cd ${c.cwd}) `}${c.cmd} ${c.args.join(' ')}\n`);
      child = spawn(c.cmd, c.args, { cwd: join(ROOT, c.cwd), env: { ...process.env, ...c.env, ...env }, stdio: ['ignore', fd, fd], detached: true });
      child.on('error', (e) => {
        appendFileSync(fd, `verify: could not start ${c.cmd}: ${e.message}\n`);
        res(127);
      });
      child.on('close', (code, signal) => res(code ?? (signal ? 128 : 1)));
    }).finally(() => {
      child = null;
    });
  const done = (async () => {
    const flaky = [];
    try {
      for (const [k, c] of s.run.entries()) {
        if (stopped) return { ok: false, ms: Date.now() - started, flaky };
        const extra = retryEnv(c, logPath, k);
        const from = statSync(logPath).size;
        let code = await exec(c, extra);
        if (c.retry === 'vitest') flaky.push(...vitestFlaky(readText(extra[FLAKY_LOG_ENV]) ?? ''));
        if (c.retry === 'playwright') {
          const report = readText(extra.PLAYWRIGHT_JSON_OUTPUT_FILE);
          try {
            if (report) flaky.push(...playwrightFlaky(JSON.parse(report)));
          } catch {
            if (code === 0) {
              appendFileSync(fd, 'verify: could not read Playwright\'s JSON report, so a test that passed only on its retry could go unnamed: the step fails\n');
              code = 1;
            }
          }
          if (code === 0 && !report) {
            appendFileSync(fd, 'verify: Playwright wrote no JSON report, so a test that passed only on its retry could go unnamed: the step fails\n');
            code = 1;
          }
        }
        if (code !== 0 && c.retry === 'cargo' && !stopped) {
          const failures = cargoFailures(readFrom(logPath, from));
          if (!failures) appendFileSync(fd, 'verify: no retry: the failed tests could not all be named (a build error, a crash or a stop)\n');
          else {
            let all = true;
            for (const f of failures) {
              if (stopped) return { ok: false, ms: Date.now() - started, flaky };
              appendFileSync(fd, `\nverify: retrying once (D985): ${f.target.join(' ')}: ${f.names.join(', ')}\n`);
              const again = cargoRerun(c, f);
              const at = statSync(logPath).size;
              const rc = await exec(again, {});
              const passed = rc === 0 && cargoRerunPassed(readFrom(logPath, at), f.names.length);
              appendFileSync(fd, `verify: retry ${passed ? 'passed' : 'FAILED'}: ${f.target.join(' ')}\n`);
              if (!passed) {
                all = false;
                break;
              }
              flaky.push(...f.names.map((n) => `${c.cwd} ${f.target.join(' ')}: ${n}`));
            }
            if (all) code = 0;
          }
        }
        if (code !== 0) return { ok: false, ms: Date.now() - started, failed: `${c.cmd} ${c.args.join(' ')}`, cwd: c.cwd, flaky };
      }
      return { ok: true, ms: Date.now() - started, flaky };
    } finally {
      closeSync(fd);
    }
  })();
  const stop = () => {
    stopped = true;
    if (child?.pid) stopTree(child.pid);
  };
  return { done, stop };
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

/**
 * Stops a step's command and everything it started: its process group, and every descendant by pid, since some leave
 * the group (Playwright starts its webServer, the e2e stack, in a group of its own). A stack left running after its
 * Playwright run was stopped kept its ports, answered the health check, and died at its next log line (its stdout
 * gone), failing the next run's tests (D942).
 */
function stopTree(pid) {
  const all = descendants(pid);
  for (const target of [-pid, ...all]) {
    try {
      process.kill(target, 'SIGTERM');
    } catch {
      // already gone
    }
  }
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

/**
 * Runs the plan: phases in order; a phase's lanes side by side, a lane's steps one after another. At the first
 * failure the running steps are stopped (result "stopped") and nothing else starts ("not run" in the table). A step in
 * `carried` (--resume, D985) doesn't run: its earlier pass counts, and the steps after it go on at once.
 *
 * @param {{ steps: object[] }} p
 * @param {{ run?: (s: object, logPath: string) => { done: Promise<object>, stop: () => void },
 *   log?: (line: string) => void, logDir?: string, carried?: Map<string, { finishedAt: string, flaky: string[] }>,
 *   onPass?: (s: object, part: { startedAt: string, finishedAt: string, flaky: string[] }) => void }} [deps] onPass:
 *   called as each step passes (the parts record); run, log, logDir: stand-ins for the tests
 * @returns {Promise<{ results: Map<string, { result: string, ms: number, start: number, flaky: string[],
 *   carried?: boolean, startedAt?: string, finishedAt?: string }>, failed: object | null, ms: number, logDir: string }>}
 */
export async function schedule(p, { run = runStep, log = console.log, logDir, carried = new Map(), onPass = () => {} } = {}) {
  const dir = logDir ?? mkdtempSync(join(tmpdir(), 'hana-verify-'));
  const results = new Map();
  const running = new Map();
  let failed = null;
  const t0 = Date.now();
  const onSignal = () => {
    for (const r of running.values()) r.stop();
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
      if (failed) return;
      const earlier = carried.get(s.id);
      if (earlier) {
        const flaky = earlier.flaky ?? [];
        results.set(s.id, { result: `${passResult(flaky)}, carried over (${earlier.finishedAt})`, ms: 0, start: 0, flaky, carried: true });
        log(`  carry  ${s.title} (passed in an earlier run, ${earlier.finishedAt})`);
        ended.get(s.id).resolve();
        continue;
      }
      if (s.after?.length) await Promise.all(s.after.map((id) => ended.get(id)?.promise));
      if (failed) return;
      const logPath = join(dir, `${s.id}.log`);
      const start = Date.now() - t0;
      const startedAt = new Date().toISOString();
      log(`  start  ${s.title}`);
      const r = run(s, logPath);
      running.set(s.id, r);
      const out = await r.done;
      running.delete(s.id);
      const flaky = out.flaky ?? [];
      if (out.ok) {
        const finishedAt = new Date().toISOString();
        results.set(s.id, { result: passResult(flaky), ms: out.ms, start, flaky, startedAt, finishedAt });
        log(`  pass   ${s.title} (${fmt(out.ms)})${flaky.length ? ` !!! ${flaky.length} test(s) passed only on a retry` : ''}`);
        onPass(s, { startedAt, finishedAt, flaky });
      } else if (failed) {
        results.set(s.id, { result: 'stopped', ms: out.ms, start });
        log(`  stop   ${s.title} (${fmt(out.ms)}: ${failed.s.title} failed)`);
      } else {
        failed = { s, log: logPath, out };
        results.set(s.id, { result: 'FAIL', ms: out.ms, start });
        log(`  FAIL   ${s.title} (${fmt(out.ms)})`);
        for (const [id, other] of running) if (id !== s.id) other.stop();
        // Nothing else starts: a step waiting on another lane's step stops waiting.
        for (const e of ended.values()) e.resolve();
      }
      ended.get(s.id).resolve();
    }
  };
  try {
    for (const ph of [...new Set(p.steps.map((s) => s.phase))].sort((a, b) => a - b)) {
      if (failed) break;
      await Promise.all(lanes(p.steps, ph).map(([, steps]) => runLane(steps)));
    }
  } finally {
    clearInterval(heartbeat);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
  return { results, failed, ms: Date.now() - t0, logDir: dir };
}

/**
 * A line of help for a failure whose cause is known from its log, or null. The sandbox lane's first build in a fresh
 * worktree downloads the near-sandbox binary (about 71 MB) in near-workspaces' build script; when that fails, the
 * binary another checkout already has can be reused (docs/operations.md "CI and git", the sandbox e2e).
 */
export function failureHint(stepId, log) {
  if (/^sandbox(?:-|$)/u.test(stepId) && /Could not install sandbox|failed to run custom build command for `near-workspaces/u.test(log)) {
    return 'hint: the near-sandbox binary did not download; set NEAR_SANDBOX_BIN_PATH to one another checkout has and run again (docs/operations.md "CI and git", the sandbox e2e).';
  }
  return null;
}

/**
 * The loud end-of-run block (D985): every test that passed only on its one retry, by step, those of carried passes
 * included; null when there are none.
 */
export function flakyReport(steps, results) {
  const lines = [];
  for (const s of steps) {
    const r = results.get(s.id);
    for (const t of r?.flaky ?? []) lines.push(`!!!   ${s.title}${r.carried ? ' (an earlier run)' : ''}: ${t}`);
  }
  if (lines.length === 0) return null;
  return [
    '',
    '!!! '.padEnd(100, '!'),
    `!!! PASSED ONLY ON A RETRY: ${lines.length} test${lines.length === 1 ? '' : 's'} failed once, then passed on the one retry. The run counts;`,
    '!!! each of these is flaky: find its cause (docs/operations.md "CI and git", the retry).',
    ...lines,
    '!!! '.padEnd(100, '!'),
  ].join('\n');
}

/**
 * After a run: records a --full pass for `pnpm deploy:env` (D958) when stampRefusal allows it. Returns the line to
 * print, or null for a run that isn't --full (nothing to say).
 *
 * `parts` (D985): every step's pass the full pass is made of, this run's and those carried over by --resume ({ run,
 * startedAt, finishedAt, flaky }, verify-stamp.mjs assembled): the record says how many runs, its oldest part, and every
 * test that passed only on a retry; a part grown past PARTS_MAX_AGE_MS by now is refused.
 *
 * @param {{ mode: string, ok: boolean, before: object | null, after: object | null, ms: number, skipped?: string[],
 *   parts?: object[], expectedParts?: number | null, now?: Date, write?: typeof writeStamp }} o skipped: the steps that
 *   did not run ("<title>: <why>"), kept in the record so deploy:env's plan shows them (a missing Foundry or anvil,
 *   say); expectedParts: how many steps run (each must have a pass)
 */
export function recordFullPass({ mode, ok, before, after, ms, skipped = [], parts = [], expectedParts = null, now = new Date(), write = writeStamp }) {
  if (mode !== 'full') return null;
  const why = stampRefusal({ mode, ok, before, after });
  if (why) return `verify: no full pass recorded for deploy:env: ${why}`;
  if (expectedParts !== null && parts.length !== expectedParts) return `verify: no full pass recorded for deploy:env: ${parts.length} of the ${expectedParts} steps that run have a pass`;
  const a = assembled(parts, { now: now.getTime() });
  if (a.problem) return `verify: no full pass recorded for deploy:env: ${a.problem}; run \`corepack pnpm verify --full\` again`;
  try {
    const path = write(after.dir, { commit: after.head, tree: after.tree, finishedAt: now.toISOString(), ms, skipped, runs: a.runs, oldestPassAt: a.oldestPassAt, flaky: a.flaky });
    const from = a.runs > 1 ? `, assembled from ${a.runs} runs, the oldest part from ${a.oldestPassAt}` : '';
    const retried = a.flaky.length ? `; ${a.flaky.length} test(s) passed only on a retry, listed in the record` : '';
    return `verify: full pass recorded for deploy:env (tree ${after.tree.slice(0, 12)}, commit ${after.head.slice(0, 12)}${from}${retried}): ${path}`;
  } catch (e) {
    return `verify: could not record the full pass for deploy:env: ${e.message}`;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// --resume (D985): a --full run on a clean tree keeps each step's pass (verify-stamp.mjs, the parts record); `--full
// --resume` carries the ones that still count and runs the rest.

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** The environment a step's pass depends on beyond the tree: the tools' and tests' settings (hashed, never written). */
export const FINGERPRINT_ENV = /^(?:HANA_|NEAR_|CI$|NODE_OPTIONS$|NODE_ENV$|RUSTFLAGS$|RUSTDOCFLAGS$|RUSTUP_TOOLCHAIN$|CARGO_|FOUNDRY_|PLAYWRIGHT_|VITEST)/u;
/** Settings that don't change what a step checks: where a run's stacks listen and their workers, the verify lock, the
 * retry's own switches and files (verify sets those per command). */
export const FINGERPRINT_ENV_IGNORED = Object.freeze(['HANA_E2E_PORT_BASE', WORKERS_ENV, SKIP_ENV, STALE_ENV, WAIT_ENV, RETRY_ENV, FLAKY_LOG_ENV]);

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
]);

/**
 * The tools and settings a run's steps depend on beyond the tree, as one hash: Node (this one and the one on PATH),
 * the platform, TOOL_VERSIONS, the near-sandbox binary NEAR_SANDBOX_BIN_PATH names (its bytes), and the values of the
 * FINGERPRINT_ENV settings. Any change and nothing is carried over.
 */
export function toolFingerprint({ env = process.env, root = ROOT, version = toolVersion, fileHash = hashFile } = {}) {
  const versions = TOOL_VERSIONS.flatMap((t) => (t.crates ? ['.', ...CONTRACT_CRATES, SANDBOX_CRATE] : ['.']).map((dir) => [`${dir}: ${t.cmd} ${t.args.join(' ')}`, version(t.cmd, t.args, join(root, dir))]));
  const sandbox = env.NEAR_SANDBOX_BIN_PATH ? fileHash(env.NEAR_SANDBOX_BIN_PATH) : null;
  const settings = Object.keys(env).filter((k) => FINGERPRINT_ENV.test(k) && !FINGERPRINT_ENV_IGNORED.includes(k)).sort().map((k) => [k, sha256(env[k] ?? '')]);
  return sha256(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, versions, sandbox, settings }));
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
 * the tree's record afresh (an earlier run's passes no longer count); --resume carries what verify-stamp.mjs carryOver
 * allows and starts the record with just those.
 *
 * @param {{ mode: string, resume: boolean, before: object | null, checkout: string, tools: () => string,
 *   steps: object[], now: number, read?: typeof readParts }} o tools: called only when passes can be kept
 * @returns {{ parts: object | null, carried: Map<string, object>, fingerprints: Map<string, string>, notes: string[] }}
 */
export function prepareParts({ mode, resume, before, checkout, tools, steps, now, read = readParts }) {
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
  const run = steps.filter((s) => !s.skip).map((s) => ({ id: s.id, fingerprint: stepFingerprint(s) }));
  out.fingerprints = new Map(run.map((r) => [r.id, r.fingerprint]));
  out.parts = newParts({ tree: before.tree, commit: before.head, checkout, tools: t });
  if (!resume) return out;
  const c = carryOver(read(before.dir, before.tree), { tree: before.tree, checkout, tools: t, steps: run, now });
  if (c.refused) {
    out.notes.push(`--resume: nothing carried over: ${c.refused}; every step runs`);
    return out;
  }
  for (const [id, p] of c.carried) out.parts.steps[id] = p;
  out.carried = c.carried;
  for (const d of c.dropped) out.notes.push(`--resume: ${d.id} runs again: ${d.why}`);
  out.notes.push(`--resume: ${c.carried.size} of ${run.length} steps carried over from earlier runs; ${run.length - c.carried.size} run now`);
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

async function execute(p, before = null, o = { resume: false }) {
  const stacks = p.steps.filter((s) => s.stack && !s.skip).map((s) => s.stack);
  if (stacks.length) {
    const taken = await checkLanePorts(stacks);
    if (taken) {
      console.log(`verify: ${taken}\nNothing was run.`);
      return 1;
    }
  }
  const runId = `${new Date().toISOString()} pid ${process.pid}`;
  const keep = prepareParts({ mode: p.mode, resume: o.resume, before, checkout: realpathSync(ROOT), tools: () => toolFingerprint(), steps: p.steps, now: Date.now() });
  for (const n of keep.notes) console.log(`verify: ${n}`);
  let parts = keep.parts;
  const save = () => {
    try {
      writeParts(before.dir, parts);
    } catch (e) {
      console.log(`verify: could not keep this run's passes for --resume: ${e.message}`);
      parts = null;
    }
  };
  if (parts) save();
  // Each pass is kept only while the checkout is still clean on the tree and HEAD the run started on.
  const onPass = (s, part) => {
    if (!parts) return;
    const now = checkoutState(gitIn(ROOT), ROOT);
    if (!now?.clean || now.head !== before.head || now.tree !== before.tree) {
      console.log(`verify: the checkout changed during the run (seen after ${s.title}): its passes are no longer kept for --resume`);
      parts = null;
      return;
    }
    parts.steps[s.id] = { fingerprint: keep.fingerprints.get(s.id), startedAt: part.startedAt, finishedAt: part.finishedAt, run: runId, flaky: part.flaky };
    save();
  };
  const { results, failed, ms, logDir } = await schedule(p, { carried: keep.carried, onPass });
  if (failed) {
    console.log(`\n--- ${failed.s.title}: \`${failed.out.failed}\`${failed.out.cwd === '.' ? '' : ` (in ${failed.out.cwd})`} failed. Last lines of ${failed.log}:\n`);
    console.log(tail(failed.log, 60));
    console.log('---');
    const hint = failureHint(failed.s.id, tail(failed.log, 400));
    if (hint) console.log(hint);
  }
  console.log(`\n${summaryTable(summaryRows(p.steps, results, failed, ms))}\n\nLogs: ${logDir}`);
  const flaky = flakyReport(p.steps, results);
  if (flaky) console.log(flaky);
  const recorded = recordFullPass({
    mode: p.mode,
    ok: !failed,
    before,
    after: p.mode === 'full' ? checkoutState(gitIn(ROOT), ROOT) : null,
    ms,
    skipped: p.steps.filter((s) => s.skip).map((s) => `${s.title}: ${s.skip}`),
    parts: partsOf(p.steps, results, keep.carried, runId),
    expectedParts: p.steps.filter((s) => !s.skip).length,
  });
  if (recorded) console.log(recorded);
  if (failed && parts) console.log('verify: this run\'s passes are kept: on this same commit, `corepack pnpm verify --full --resume` runs only the failed and stopped steps (and the lockfile).');
  return failed ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------------------------

export function parseArgs(argv) {
  const o = { mode: 'default', all: false, base: 'origin/develop', plan: false, json: false, files: null, help: false, lock: true, resume: false };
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
  }
  const pkgs = workspacePackages();
  const reads = scanReads(pkgs);
  const change = o.files
    ? { files: o.files, reason: `${o.files.length} file(s) given` }
    : o.all || o.mode === 'full'
      ? { files: null, reason: 'everything (--all or --full)' }
      : changedFiles(o.base);
  const dirty = !o.files && git(['status', '--porcelain']).stdout.trim() !== '';
  let p;
  try {
    p = plan({ mode: o.mode, files: change.files, pkgs, reads, dirty, load: loadavg()[0], workers: parseWorkers(process.env[WORKERS_ENV]) });
  } catch (e) {
    console.error(`verify: ${e.message}`);
    process.exit(2);
  }
  if (o.json) {
    console.log(JSON.stringify({ mode: p.mode, change: change.reason, files: change.files, selection: p.selection, jobs: p.jobs, steps: p.steps }, null, 2));
    return;
  }
  const head = git(['rev-parse', '--short', 'HEAD']).stdout.trim();
  console.log(`verify ${o.mode === 'default' ? '(default)' : `--${o.mode}`} at ${head}${dirty ? ' + uncommitted changes' : ''}`);
  console.log(`  change:   ${change.reason}`);
  console.log(`  packages: ${p.selection.all ? 'all' : p.selection.names.join(', ') || 'none'} (${p.selection.reason})`);
  console.log(`  jobs:     Rust ${p.jobs.rust ? 'affected' : 'not affected'}, web ${p.jobs.web ? 'affected' : 'not affected'}, EVM ${p.jobs.evm ? 'affected' : 'not affected'}`);
  const stacks = p.steps.filter((s) => s.stack && !s.skip).map((s) => s.stack);
  if (stacks.length) {
    const load = loadavg()[0];
    const workers = process.env[WORKERS_ENV] ? `${p.workers} per browser (${WORKERS_ENV})` : `${p.workers ?? 'Playwright\'s default'}${p.workers ? ' per browser' : ''} (load ${load.toFixed(1)} on ${availableParallelism()} cores; ${WORKERS_ENV} sets it)`;
    console.log(`  ports:    ${lanesSpan(stacks)} (${stacks.map((l) => `${l.browser} ${l.base}`).join(', ')}; HANA_E2E_PORT_BASE)`);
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
  process.exitCode = await execute(p, o.mode === 'full' ? checkoutState(gitIn(ROOT), ROOT) : null, { resume: o.resume });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
