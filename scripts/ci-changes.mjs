#!/usr/bin/env node
// Which CI jobs a change needs (D383; docs/operations.md "CI and git"). The `changes` job in .github/workflows/ci.yml
// runs it and the other jobs read its outputs:
//
//   rust             the Rust jobs (contract: cargo test + wasm; sandbox e2e) run
//   web              the Playwright suite and the SDK pack check run
//   evm              the EVM delegate job (forge fmt, forge test, the artifacts check; D841) runs
//   playwright_browsers  the Playwright projects for this event, a JSON list: one CI job per browser, side by side
//
// gitleaks, the dependency advisories and the TypeScript job are not gated: they run on every push and PR (the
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
export const CI_FILES = ['.github/workflows/ci.yml', 'scripts/ci-changes.mjs'];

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

/** @param {string[]} files changed paths, relative to the repo root */
export function classify(files) {
  const ci = files.some((f) => CI_FILES.includes(f));
  const rust = ci || files.some((f) => (f.startsWith('contracts/') && !f.startsWith(`${EVM_DIR}/`)) || RUST_EXTERNAL_INPUTS.includes(f));
  const web = ci || files.some((f) => !isDocOnly(f) && !f.startsWith('contracts/'));
  return { rust, web };
}

/** The Playwright projects per event: Chromium on a PR; all three on a push (after a merge into `next`, `develop` or
 * `main`) and on a manual run (D857, replacing D383's nightly WebKit and Firefox run). CI's `playwright` job runs one
 * job per entry, in parallel (`strategy.matrix.browser`, 2026-12-21: one job for all three took longer than its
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
  const all = { rust: true, web: true, evm: true };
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
  return { ...classify(files), evm: evmChanged(files), reason: `${files.length} file(s) changed since ${base}`, files };
}

/** The job outputs for a decision, as CI's `changes` job writes them to $GITHUB_OUTPUT. */
export function outputsOf(event, d) {
  return { rust: String(d.rust), web: String(d.web), evm: String(d.evm), playwright_browsers: JSON.stringify(playwrightBrowsers(event)) };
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
