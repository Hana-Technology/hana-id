// Which CI jobs a change needs (scripts/ci-changes.mjs, D383): the path rules, the base-commit rules against a real
// git repository in a temp dir, that every file outside contracts/ the Rust tests read is a Rust input, and that
// .github/workflows/ci.yml gates its jobs on the outputs.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = join(repoRoot, 'scripts', 'ci-changes.mjs');
/** The `playwright_browsers` output: Chromium on a PR, all three otherwise (one CI job each). */
const CHROMIUM = '["chromium"]';
const ALL = '["chromium","firefox","webkit"]';
type Classification = { rust: boolean; web: boolean };
type Decision = { rust: boolean; web: boolean; evm: boolean; reason: string; files: string[] | null };
const script = (await import(pathToFileURL(SCRIPT).href)) as {
  classify(f: string[]): Classification;
  evmChanged(f: string[]): boolean;
  EVM_DIR: string;
  decide(o: { event: string; ref: string; base: string | undefined; cwd: string }): Decision;
  outputsOf(event: string, d: Decision): Record<string, string>;
};

/** The script's own rules, called in this process: a Node process per list was most of this file's time under load. */
const classify = (...files: string[]): Classification => script.classify(files);

/** The same lists through the command line, as CI's `changes` job and verify run it. */
function classifyCli(...files: string[]): Classification {
  const res = spawnSync(process.execPath, [SCRIPT, '--classify', ...files], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
  return JSON.parse(res.stdout) as Classification;
}

describe('path rules', () => {
  it('the command line prints the same classification as the rules', () => {
    const files = ['contracts/hana-signer/src/lib.rs', 'docs/a.md'];
    expect(classifyCli(...files)).toEqual({ rust: true, web: false });
    expect(classify(...files)).toEqual({ rust: true, web: false });
  });

  it('docs only: neither the Rust jobs nor the web jobs', () => {
    expect(classify('docs/operations.md', 'docs/decisions.md', 'README.md', 'apps/e2e/README.md')).toEqual({ rust: false, web: false });
  });

  it('a package README ships in the tarball, so it runs the pack check', () => {
    expect(classify('packages/web/README.md')).toEqual({ rust: false, web: true });
  });

  it('contracts only: the Rust jobs, not the web jobs (any file under contracts/, markdown included)', () => {
    expect(classify('contracts/hana-signer/src/lib.rs')).toEqual({ rust: true, web: false });
    expect(classify('contracts/hana-signer/rust-toolchain.toml')).toEqual({ rust: true, web: false });
    expect(classify('contracts/integration-tests/README.md')).toEqual({ rust: true, web: false });
  });

  it('the EVM delegate (Foundry, D841): neither the Rust jobs nor the web jobs; verify runs its own step', () => {
    expect(classify('contracts/evm-delegate/src/HanaDelegateExecutor.sol')).toEqual({ rust: false, web: false });
    expect(classify('contracts/evm-delegate/README.md', 'contracts/evm-delegate/artifacts/CheckIn.json')).toEqual({ rust: false, web: false });
    const { evmChanged, EVM_DIR } = script;
    expect(EVM_DIR).toBe('contracts/evm-delegate');
    expect(evmChanged(['contracts/evm-delegate/foundry.toml'])).toBe(true);
    expect(evmChanged(['pnpm-lock.yaml'])).toBe(true);
    expect(evmChanged(['packages/core/test/vectors/evm-sponsor-v1.json'])).toBe(true);
    expect(evmChanged(['scripts/ci-changes.mjs'])).toBe(true);
    expect(evmChanged(['contracts/hana-signer/src/lib.rs', 'apps/api/src/gas.ts', 'docs/decisions.md'])).toBe(false);
    expect(evmChanged(['contracts/evm-delegatex/a.sol'])).toBe(false);
  });

  it('app or package code: the web jobs, not the Rust jobs', () => {
    expect(classify('apps/api/src/login.ts')).toEqual({ rust: false, web: true });
    expect(classify('packages/core/src/index.ts')).toEqual({ rust: false, web: true });
    expect(classify('pnpm-lock.yaml')).toEqual({ rust: false, web: true });
  });

  it('the files the Rust tests read outside contracts/: both', () => {
    for (const f of ['scripts/lib/contract.ts', 'apps/api/src/gas.ts', 'apps/api/src/relayer-config.ts', 'packages/core/test/vectors/wallet-fingerprint-v1.json']) {
      expect(classify(f), f).toEqual({ rust: true, web: true });
    }
  });

  it('the CI definition itself: everything', () => {
    expect(classify('.github/workflows/ci.yml')).toEqual({ rust: true, web: true });
    expect(classify('scripts/ci-changes.mjs')).toEqual({ rust: true, web: true });
  });

  it('no files: nothing', () => {
    expect(classify()).toEqual({ rust: false, web: false });
  });
});

// Each test spawns git (and the command line test node) a dozen times or more: well under 5 s on an idle machine, past
// vitest's 5 s default on a loaded one (2026-12-10, a quick check at load average 70+), so 30 s here.
describe('base commit', { timeout: 30_000 }, () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  const git = (...args: string[]) => {
    const res = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);
    return res.stdout.trim();
  };
  const commit = (file: string) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), `${Math.random()}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', file);
    return git('rev-parse', 'HEAD');
  };
  /** The script's decision and outputs for a CI run in `dir`, made in this process (its git calls are still real). */
  function run(env: { CI_EVENT: string; CI_REF: string; CI_BASE: string }) {
    const d = script.decide({ event: env.CI_EVENT, ref: env.CI_REF, base: env.CI_BASE, cwd: dir });
    return { outputs: script.outputsOf(env.CI_EVENT, d), log: d.reason };
  }
  /** The same run as CI's `changes` job makes it: the script in `dir`, its outputs read back from $GITHUB_OUTPUT. */
  function runCli(env: Record<string, string>) {
    const out = join(dir, '.out');
    writeFileSync(out, '');
    const res = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: out, ...env } });
    expect(res.status, res.stderr).toBe(0);
    const outputs = Object.fromEntries(readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    return { outputs, log: res.stdout };
  }
  function repo() {
    dir = mkdtempSync(join(tmpdir(), 'hana-ci-changes-'));
    git('init', '-q', '-b', 'develop');
    return commit('docs/a.md');
  }
  const push = { CI_EVENT: 'push', CI_REF: 'refs/heads/develop' };

  it('a develop push measures from the last good run: a docs change after a contract change still runs Rust', () => {
    const good = repo();
    commit('contracts/hana-signer/src/lib.rs'); // its run was cancelled by the next push
    commit('docs/b.md');
    expect(run({ ...push, CI_BASE: good }).outputs).toEqual({ rust: 'true', web: 'false', evm: 'false', playwright_browsers: ALL });
  });

  it('the command line (CI_EVENT, CI_REF, CI_BASE in; $GITHUB_OUTPUT and the log out) gives the decision’s outputs', () => {
    const good = repo();
    commit('contracts/hana-signer/src/lib.rs');
    commit('docs/b.md');
    const env = { CI_EVENT: 'pull_request', CI_REF: 'refs/pull/1/merge', CI_BASE: good };
    const cli = runCli(env);
    expect(cli.outputs).toEqual({ rust: 'true', web: 'false', evm: 'false', playwright_browsers: CHROMIUM });
    expect(run(env).outputs).toEqual(cli.outputs);
    expect(cli.log).toBe(`2 file(s) changed since ${good}\n  contracts/hana-signer/src/lib.rs\n  docs/b.md\nrust=true\nweb=false\nevm=false\nplaywright_browsers=["chromium"]\n`);
  });

  it('a develop push of docs only, measured from the last good run, skips both', () => {
    const good = repo();
    commit('docs/b.md');
    expect(run({ ...push, CI_BASE: good }).outputs).toEqual({ rust: 'false', web: 'false', evm: 'false', playwright_browsers: ALL });
  });

  it('runs everything with no base, a malformed one, an unknown one, or one that is not an ancestor', () => {
    repo();
    const side = commit('apps/x.ts');
    git('reset', '-q', '--hard', 'HEAD~1');
    commit('docs/c.md');
    for (const base of ['', 'HEAD~1', 'f'.repeat(40), side]) {
      const { outputs, log } = run({ ...push, CI_BASE: base });
      expect(outputs, base).toEqual({ rust: 'true', web: 'true', evm: 'true', playwright_browsers: ALL });
      expect(log).toMatch(/everything runs/u);
    }
  });

  it('main and a manual run: everything, all three browsers', () => {
    const good = repo();
    commit('docs/b.md');
    expect(run({ CI_EVENT: 'push', CI_REF: 'refs/heads/main', CI_BASE: good }).outputs).toEqual({ rust: 'true', web: 'true', evm: 'true', playwright_browsers: ALL });
    expect(run({ CI_EVENT: 'workflow_dispatch', CI_REF: 'refs/heads/develop', CI_BASE: good }).outputs).toEqual({ rust: 'true', web: 'true', evm: 'true', playwright_browsers: ALL });
  });

  it('a PR is measured from where it branched, not from its base branch’s newer commits', () => {
    repo();
    const fork = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-b', 'feature');
    commit('docs/feature.md');
    git('checkout', '-q', 'develop');
    const baseHead = commit('contracts/x.rs'); // on develop after the fork, not part of the PR
    git('checkout', '-q', 'feature');
    expect(run({ CI_EVENT: 'pull_request', CI_REF: 'refs/pull/1/merge', CI_BASE: baseHead }).outputs).toEqual({ rust: 'false', web: 'false', evm: 'false', playwright_browsers: CHROMIUM });
    expect(fork).toMatch(/^[0-9a-f]{40}$/u);
  });

  it('a change to the wallet fingerprint vectors alone runs the Rust jobs (the contract’s unit tests read the file) and the web jobs', () => {
    const good = repo();
    commit('packages/core/test/vectors/wallet-fingerprint-v1.json');
    expect(run({ ...push, CI_BASE: good }).outputs).toEqual({ rust: 'true', web: 'true', evm: 'false', playwright_browsers: ALL });
  });

  it('a push to next measures from its own last good run; all three browsers after a merge, Chromium on a PR (D857)', () => {
    const good = repo();
    commit('apps/api/src/login.ts');
    const next = { CI_EVENT: 'push', CI_REF: 'refs/heads/next' };
    expect(run({ ...next, CI_BASE: good }).outputs).toEqual({ rust: 'false', web: 'true', evm: 'false', playwright_browsers: ALL });
    expect(run({ CI_EVENT: 'pull_request', CI_REF: 'refs/pull/2/merge', CI_BASE: good }).outputs).toEqual({ rust: 'false', web: 'true', evm: 'false', playwright_browsers: CHROMIUM });
  });

  it('the EVM delegate job: a change under contracts/evm-delegate/ or one of its outside inputs, measured like the rest', () => {
    const good = repo();
    commit('contracts/evm-delegate/src/HanaDelegateExecutor.sol');
    expect(run({ ...push, CI_BASE: good }).outputs).toEqual({ rust: 'false', web: 'false', evm: 'true', playwright_browsers: ALL });
    const after = commit('docs/d.md');
    expect(run({ ...push, CI_BASE: after }).outputs.evm).toBe('false');
    commit('packages/core/test/vectors/evm-sponsor-v1.json');
    expect(run({ ...push, CI_BASE: after }).outputs).toEqual({ rust: 'false', web: 'true', evm: 'true', playwright_browsers: ALL });
  });
});

describe('the Rust tests’ inputs outside contracts/', () => {
  function rustFiles(d: string): string[] {
    return readdirSync(d).flatMap((n) => {
      const p = join(d, n);
      if (n === 'target' || n === 'node_modules') return [];
      return statSync(p).isDirectory() ? rustFiles(p) : n.endsWith('.rs') ? [p] : [];
    });
  }
  const sources = rustFiles(join(repoRoot, 'contracts')).map((p) => ({ p, text: readFileSync(p, 'utf8') }));

  it('every repo-root path the Rust tests read is a Rust input of the classifier', () => {
    const found = new Set<string>();
    for (const { text } of sources) {
      for (const m of text.matchAll(/expect\("repo root"\)((?:\s*\.join\("[^"]+"\))+)/gu)) {
        found.add([...(m[1] ?? '').matchAll(/\.join\("([^"]+)"\)/gu)].map((j) => j[1]).join('/'));
      }
    }
    expect([...found].sort()).toEqual([
      'apps/api/src/gas.ts',
      'apps/api/src/relayer-config.ts',
      'packages/core/src/passkey/errors.ts',
      'packages/core/test/vectors/passkey-diff-v1.json',
      'packages/core/test/vectors/passkey-proof-v1.json',
      'packages/core/test/vectors/passkey-removal-v1.json',
      'packages/core/test/vectors/passkey-signup-backup-v1.json',
      'packages/core/test/vectors/passkey-v1.json',
      'packages/core/test/vectors/wallet-fingerprint-v1.json',
      'packages/core/test/vectors/wycheproof/ecdsa-p256-sha256-der.json',
      'packages/core/test/vectors/wycheproof/ecdsa-p256-sha256-p1363.json',
      'packages/core/test/vectors/wycheproof/rsa-2048-sha256-pkcs1v15.json',
      'scripts/lib/contract.ts',
    ]);
    for (const f of found) expect(classify(f).rust, f).toBe(true);
  });

  it('no Rust source reads outside the repo root by another route (relative paths stay inside contracts/)', () => {
    const contracts = join(repoRoot, 'contracts');
    for (const { p, text } of sources) {
      for (const m of text.matchAll(/include_(?:str|bytes)!\("([^"]+)"\)/gu)) {
        const target = resolve(dirname(p), m[1] ?? '');
        expect(relative(contracts, target).startsWith('..'), `${relative(repoRoot, p)}: ${m[1]}`).toBe(false);
      }
      for (const m of text.matchAll(/CARGO_MANIFEST_DIR"\)\)\.join\("([^"]+)"\)/gu)) {
        const crate = join(contracts, relative(contracts, p).split('/')[0] ?? '');
        expect(relative(contracts, resolve(crate, m[1] ?? '')).startsWith('..'), `${relative(repoRoot, p)}: ${m[1]}`).toBe(false);
      }
    }
  });
});

describe('.github/workflows/ci.yml', () => {
  const yml = readFileSync(join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');
  const job = (id: string) => {
    const start = yml.indexOf(`\n  ${id}:\n`);
    expect(start, id).toBeGreaterThan(0);
    const next = yml.slice(start + 1).search(/\n {2}[a-z0-9-]+:\n/u);
    return next < 0 ? yml.slice(start) : yml.slice(start, start + 1 + next);
  };

  it('gates the Rust jobs on `rust`, the web jobs on `web` and the EVM delegate job on `evm`', () => {
    for (const id of ['contract', 'e2e']) expect(job(id), id).toContain("needs.changes.outputs.rust == 'true'");
    for (const id of ['playwright', 'packages']) expect(job(id), id).toContain("needs.changes.outputs.web == 'true'");
    expect(job('evm')).toContain("needs.changes.outputs.evm == 'true'");
    expect(job('changes')).toContain('evm: ${{ steps.changes.outputs.evm }}');
  });

  it('runs gitleaks, the advisories and the TypeScript job on every push and PR, ungated; no schedule (D857)', () => {
    for (const id of ['secrets', 'audit', 'typescript']) {
      expect(job(id), id).not.toContain('needs.changes');
      expect(job(id), id).not.toMatch(/\n {4}if:/u);
    }
    expect(yml.split('\njobs:\n')[0]).not.toMatch(/^\s+schedule:/mu);
    expect(yml).not.toContain("'schedule'");
  });

  it('runs one Playwright job per browser from the changes job\'s list, and runs the changes script', () => {
    expect(job('changes')).toContain('playwright_browsers: ${{ steps.changes.outputs.playwright_browsers }}');
    expect(job('playwright')).toContain('browser: ${{ fromJSON(needs.changes.outputs.playwright_browsers) }}');
    expect(job('playwright')).toContain('--project "$BROWSER"');
    expect(job('changes')).toContain('node scripts/ci-changes.mjs');
  });
});
