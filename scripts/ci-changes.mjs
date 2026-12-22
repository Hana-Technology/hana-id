#!/usr/bin/env node
// Which CI jobs a change needs (D383; docs/operations.md "CI and git"). The `changes` job in .github/workflows/ci.yml
// runs it and the other jobs read its outputs:
//
//   rust             the Rust jobs (contract: cargo test + wasm; sandbox e2e) run
//   web              the SDK pack check runs
//   e2e              the Playwright suite runs (e2eChanged: only a change that can reach its stack)
//   evm              the EVM delegate job (forge fmt, forge test, the artifacts check; D841) runs
//   playwright_browsers  the Playwright projects for this event, a JSON list: CI runs each in four jobs (D1224)
//
// gitleaks, the dependency advisories and the TypeScript jobs are not gated: they run on every push and PR (the
// TypeScript tests read docs/ and contracts/, so no path is safe to skip there).
//
//   node scripts/ci-changes.mjs                 (CI: reads CI_EVENT, CI_REF, CI_BASE; writes $GITHUB_OUTPUT)
//   node scripts/ci-changes.mjs --classify <file>...   (prints the classification of a file list as JSON)
//
// CI_BASE is the commit the change is measured from: for a push, the head of the last successful push run of CI on
// that branch (so a cancelled or failed run's changes are counted again by the next push); for a PR, its base. There
// is no scheduled run since D857 (CI's minutes are free while the repository is public, so a push to `next`,
// `develop` or `main` runs the three browsers itself). With no base, or one that is not an ancestor of HEAD
// (a force push, say), everything runs. No dependencies beyond Node's standard library: the job runs it before any
// install.
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { E2E_DIR, e2eReach, fileGraph, isE2eUnitTest, isPackageTest } from './change-reach.mjs';

/** Files outside contracts/ that the Rust tests read (contracts/integration-tests/tests/common/mod.rs; the wallet
 * fingerprint vectors, contracts/hana-signer/src/tests/email/fingerprints.rs; the passkey verifier's shared vectors,
 * Wycheproof files, differential corpus and the TypeScript side's refusal texts,
 * contracts/hana-signer/src/tests/webauthn/support.rs and contracts/integration-tests/tests/webauthn.rs). */
export const RUST_EXTERNAL_INPUTS = [
  'scripts/lib/contract.ts',
  'apps/api/src/gas.ts',
  'apps/api/src/relayer-config.ts',
  'packages/core/test/vectors/wallet-fingerprint-v1.json',
  'packages/core/test/vectors/passkey-v1.json',
  'packages/core/test/vectors/passkey-proof-v1.json',
  'packages/core/test/vectors/passkey-removal-v1.json',
  'packages/core/test/vectors/passkey-signup-backup-v1.json',
  'packages/core/test/vectors/passkey-diff-v1.json',
  'packages/core/test/vectors/wycheproof/ecdsa-p256-sha256-p1363.json',
  'packages/core/test/vectors/wycheproof/ecdsa-p256-sha256-der.json',
  'packages/core/test/vectors/wycheproof/rsa-2048-sha256-pkcs1v15.json',
  'packages/core/src/passkey/errors.ts',
];

/** A change to these runs every job: they decide what CI runs. */
export const CI_FILES = ['.github/workflows/ci.yml', 'scripts/ci-changes.mjs', 'scripts/change-reach.mjs'];

/** Docs that no Rust job, Playwright test or package tarball reads. Package READMEs ship in the tarballs. */
export function isDocOnly(file) {
  if (file.startsWith('docs/')) return true;
  return file.endsWith('.md') && !file.startsWith('packages/');
}

/** The EVM delegate contract (Foundry, D841): under contracts/ but not Rust. CI's `evm` job (D857) and `pnpm verify`'s
 * `evm` step run its checks when `evmChanged`. */
export const EVM_DIR = 'contracts/evm-delegate';

/** Files outside contracts/evm-delegate/ its checks read: the lockfile pins its Solidity dependencies, and its test
 * vector is a copy of the TypeScript signer's. */
export const EVM_EXTERNAL_INPUTS = ['pnpm-lock.yaml', 'packages/core/test/vectors/evm-sponsor-v1.json'];

/** Whether a change needs the EVM delegate's checks (forge test, the artifacts and vector check). */
export function evmChanged(files) {
  return files.some((f) => CI_FILES.includes(f) || f.startsWith(`${EVM_DIR}/`) || EVM_EXTERNAL_INPUTS.includes(f));
}

/** Folders the Playwright stack never starts or imports (traced: e2eReach reaches none of their files): the deploy
 * console and the watchdog, each a Worker of its own. */
export const NOT_E2E_DIRS = ['apps/deploy-console', 'apps/watchdog'];

/** Contract sources and builds the stack can't load (it has no Rust or Solidity toolchain): core names some of them as
 * labels (the reviewed calls' sources). What it loads from contracts/ is JSON: the delegate's artifact, fixtures. */
const NOT_LOADABLE = /^contracts\/.*\.(?:rs|sol|toml|lock)$/u;

/**
 * Whether one changed file can change what the Playwright suite tests. Every file its stack reaches does (e2eReach:
 * apps/e2e's specs, fixtures, server and builds, and every file they import, build, serve or read); of the rest, these
 * don't: scripts/ (deploys, the admin CLI, the checks: run by people and by verify, never by the stack), contracts/
 * (the Rust and Solidity sources; the sandbox lanes test them), apps/deploy-console and apps/watchdog, and a package's
 * unit tests and test configs (apps/e2e's own included: test/, vitest.config.ts). Anything else does, reached or not:
 * root config, envs/, every other app's and package's code. A path the checkout no longer has (deleted, or the old
 * name of a rename) does, docs apart: what named it is out of the reach's sight, and the stack may still read it.
 *
 * @param {Set<string>} reach e2eReach of the checkout
 * @param {{ name: string, dir: string }[]} pkgs the workspace's packages (for what is a unit test)
 * @param {Set<string> | null} [files] the checkout's files (the graph's): a changed path not among them is gone
 */
export function reachesE2e(file, reach, pkgs, files = null) {
  if (CI_FILES.includes(file)) return true;
  if (isDocOnly(file)) return false;
  if (files && !files.has(file)) return true;
  if (reach.has(file) && !NOT_LOADABLE.test(file)) return true;
  if (file.startsWith('scripts/') || file.startsWith('contracts/')) return false;
  if (NOT_E2E_DIRS.some((d) => file.startsWith(`${d}/`))) return false;
  if (file.startsWith(`${E2E_DIR}/`)) return !isE2eUnitTest(file);
  return !isPackageTest(file, pkgs);
}

/** The reach of the checkout at `root` (default: this script's), memoised: the graph reads every file once. */
const reachOf = new Map();
export function checkoutReach(root = resolve(fileURLToPath(new URL('..', import.meta.url)))) {
  if (!reachOf.has(root)) {
    const graph = fileGraph({ root });
    reachOf.set(root, { reach: e2eReach(graph), pkgs: graph.pkgs, files: graph.files });
  }
  return reachOf.get(root);
}

/**
 * @param {string[]} files changed paths, relative to the repo root
 * @param {{ reach: Set<string>, pkgs: { name: string, dir: string }[], files?: Set<string> }} [e2e] the checkout's e2e
 *   reach (checkoutReach); with `files`, a changed path gone from the checkout counts as reached
 */
export function classify(files, e2e = checkoutReach()) {
  const ci = files.some((f) => CI_FILES.includes(f));
  const rust = ci || files.some((f) => (f.startsWith('contracts/') && !f.startsWith(`${EVM_DIR}/`)) || RUST_EXTERNAL_INPUTS.includes(f));
  const web = ci || files.some((f) => !isDocOnly(f) && !f.startsWith('contracts/'));
  const e2eRuns = ci || files.some((f) => reachesE2e(f, e2e.reach, e2e.pkgs, e2e.files ?? null));
  return { rust, web, e2e: e2eRuns };
}

/** The Playwright projects per event: Chromium on a PR; all three on a push (after a merge into `next`, `develop` or
 * `main`) and on a manual run (D857, replacing D383's nightly WebKit and Firefox run). CI's `playwright` job runs four
 * jobs per entry (a quarter of the suite each, D1224), in parallel (`strategy.matrix.browser`, 2026-12-21: one job for all three took longer than its
 * 40-minute limit on a 4-vCPU runner). */
export const PLAYWRIGHT_BROWSERS = Object.freeze(['chromium', 'firefox', 'webkit']);

export function playwrightBrowsers(event) {
  return event === 'pull_request' ? ['chromium'] : [...PLAYWRIGHT_BROWSERS];
}

function git(args, cwd) {
  return spawnSync('git', args, { encoding: 'utf8', ...(cwd ? { cwd } : {}) });
}

/** The decision for one CI run, in the repository at `cwd` (default: this process's). `files` is null when everything
 * must run. */
export function decide({ event, ref, base, cwd }) {
  const all = { rust: true, web: true, e2e: true, evm: true };
  if (event === 'workflow_dispatch' || ref === 'refs/heads/main') return { ...all, reason: `${event} on ${ref}: everything runs`, files: null };
  if (!/^[0-9a-f]{40}$/u.test(base ?? '')) return { ...all, reason: 'no base commit (first run of its kind): everything runs', files: null };
  if (git(['cat-file', '-e', `${base}^{commit}`], cwd).status !== 0) return { ...all, reason: `base ${base} is not in this clone: everything runs`, files: null };
  if (git(['merge-base', '--is-ancestor', base, 'HEAD'], cwd).status !== 0) {
    if (event !== 'pull_request') return { ...all, reason: `base ${base} is not an ancestor of HEAD: everything runs`, files: null };
  }
  // A PR is measured from where it branched (its base branch may have moved on).
  const from = event === 'pull_request' ? git(['merge-base', base, 'HEAD'], cwd).stdout.trim() : base;
  const diff = git(['diff', '--name-only', '--no-renames', from, 'HEAD'], cwd);
  if (diff.status !== 0 || !from) return { ...all, reason: `git diff from ${base} failed: everything runs`, files: null };
  const files = diff.stdout.split('\n').filter(Boolean);
  return { ...classify(files, checkoutReach(cwd ? resolve(cwd) : undefined)), evm: evmChanged(files), reason: `${files.length} file(s) changed since ${base}`, files };
}

/** The job outputs for a decision, as CI's `changes` job writes them to $GITHUB_OUTPUT. */
export function outputsOf(event, d) {
  return { rust: String(d.rust), web: String(d.web), e2e: String(d.e2e), evm: String(d.evm), playwright_browsers: JSON.stringify(playwrightBrowsers(event)) };
}

function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--classify') {
    process.stdout.write(`${JSON.stringify(classify(argv.slice(1)))}\n`);
    return;
  }
  const event = process.env.CI_EVENT ?? '';
  const ref = process.env.CI_REF ?? '';
  const d = decide({ event, ref, base: process.env.CI_BASE });
  const outputs = outputsOf(event, d);
  console.log(d.reason);
  for (const f of d.files ?? []) console.log(`  ${f}`);
  for (const [k, v] of Object.entries(outputs)) console.log(`${k}=${v}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([k, v]) => `${k}=${v}\n`).join(''));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
