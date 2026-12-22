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
type Classification = { rust: boolean; web: boolean; e2e: boolean };
type Decision = { rust: boolean; web: boolean; e2e: boolean; evm: boolean; reason: string; files: string[] | null };
type Reach = { reach: Set<string>; pkgs: { name: string; dir: string }[]; files?: Set<string> };
const script = (await import(pathToFileURL(SCRIPT).href)) as {
  classify(f: string[], e2e?: Reach): Classification;
  checkoutReach(root?: string): Reach;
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
  // Its own limit: it starts the script as its own process, and took 2 to 3 s on a CI runner (2 CPUs, the
  // other packages’ suites beside it).
  it('the command line prints the same classification as the rules', () => {
    const files = ['contracts/hana-signer/src/lib.rs', 'docs/a.md'];
    expect(classifyCli(...files)).toEqual({ rust: true, web: false, e2e: false });
    expect(classify(...files)).toEqual({ rust: true, web: false, e2e: false });
  }, 20_000);

  it('docs only: neither the Rust jobs nor the web jobs', () => {
    expect(classify('docs/operations.md', 'docs/decisions.md', 'README.md', 'apps/e2e/README.md')).toEqual({ rust: false, web: false, e2e: false });
  });

  it('a package README ships in the tarball, so it runs the pack check (and Playwright: not a skipped kind)', () => {
    expect(classify('packages/web/README.md')).toEqual({ rust: false, web: true, e2e: true });
  });

  it('contracts only: the Rust jobs, not the web jobs (any file under contracts/, markdown included)', () => {
    expect(classify('contracts/hana-signer/src/lib.rs')).toEqual({ rust: true, web: false, e2e: false });
    expect(classify('contracts/hana-signer/rust-toolchain.toml')).toEqual({ rust: true, web: false, e2e: false });
    expect(classify('contracts/integration-tests/README.md')).toEqual({ rust: true, web: false, e2e: false });
  });

  it('the EVM delegate (Foundry, D841): neither the Rust jobs nor the web jobs; verify runs its own step', () => {
    expect(classify('contracts/evm-delegate/src/HanaDelegateExecutor.sol')).toEqual({ rust: false, web: false, e2e: false });
    expect(classify('contracts/evm-delegate/README.md', 'contracts/evm-delegate/artifacts/CheckIn.json')).toEqual({ rust: false, web: false, e2e: false });
    const { evmChanged, EVM_DIR } = script;
    expect(EVM_DIR).toBe('contracts/evm-delegate');
    expect(evmChanged(['contracts/evm-delegate/foundry.toml'])).toBe(true);
    expect(evmChanged(['pnpm-lock.yaml'])).toBe(true);
    expect(evmChanged(['packages/core/test/vectors/evm-sponsor-v1.json'])).toBe(true);
    expect(evmChanged(['scripts/ci-changes.mjs'])).toBe(true);
    expect(evmChanged(['contracts/hana-signer/src/lib.rs', 'apps/api/src/gas.ts', 'docs/decisions.md'])).toBe(false);
    expect(evmChanged(['contracts/evm-delegatex/a.sol'])).toBe(false);
  });

  it('the delegate artifact the stack serves runs Playwright, though it is under contracts/', () => {
    expect(classify('contracts/evm-delegate/artifacts/HanaDelegateExecutor.json')).toEqual({ rust: false, web: false, e2e: true });
  });

  it('app or package code: the web jobs, not the Rust jobs', () => {
    expect(classify('apps/api/src/login.ts')).toEqual({ rust: false, web: true, e2e: true });
    expect(classify('packages/core/src/index.ts')).toEqual({ rust: false, web: true, e2e: true });
    expect(classify('pnpm-lock.yaml')).toEqual({ rust: false, web: true, e2e: true });
  });

  it('the files the Rust tests read outside contracts/: both (Playwright for those its stack reaches)', () => {
    for (const f of ['apps/api/src/gas.ts', 'apps/api/src/relayer-config.ts']) expect(classify(f), f).toEqual({ rust: true, web: true, e2e: true });
    expect(classify('scripts/lib/contract.ts')).toEqual({ rust: true, web: true, e2e: false });
    expect(classify('packages/core/test/vectors/wallet-fingerprint-v1.json')).toEqual({ rust: true, web: true, e2e: false });
  });

  it('the CI definition itself: everything', () => {
    for (const f of ['.github/workflows/ci.yml', 'scripts/ci-changes.mjs', 'scripts/change-reach.mjs']) expect(classify(f), f).toEqual({ rust: true, web: true, e2e: true });
  });

  it('no files: nothing', () => {
    expect(classify()).toEqual({ rust: false, web: false, e2e: false });
  });
});

describe('Playwright: only a change that can reach its stack', () => {
  const reachOf = script.checkoutReach();
  const e2e = (...files: string[]) => script.classify(files, reachOf).e2e;

  it('a reached file deleted or renamed: the checkout no longer has it, so it counts (a skipped dir does not hide it)', () => {
    // As CI and verify see them: the graph of the checkout without the file, and the old path among the changes.
    const gone = ['packages/core/test/helpers.ts', 'packages/core/test/fixtures/sodax-sample-requests.json', 'packages/web/test/vault/sui-grpc-fake.ts', 'contracts/hana-signer/src/test_fixture.json', 'contracts/evm-delegate/artifacts/HanaDelegateExecutor.json'];
    for (const f of gone) {
      expect(reachOf.files?.has(f), f).toBe(true);
      const without = { ...reachOf, files: new Set([...(reachOf.files ?? [])].filter((x) => x !== f)) };
      expect(script.classify([f], without).e2e, f).toBe(true);
      // A rename lists the old path and the new one.
      expect(script.classify([f, f.replace(/(\.\w+)$/u, '-renamed$1')], without).e2e, f).toBe(true);
    }
    // A gone doc is still a doc; a file still there takes its path's rule.
    const docs = { ...reachOf, files: new Set([...(reachOf.files ?? [])].filter((x) => x !== 'docs/operations.md')) };
    expect(script.classify(['docs/operations.md'], docs).e2e).toBe(false);
    expect(e2e('scripts/lib/contract.ts')).toBe(false);
  });

  it('the stack reaches what apps/e2e starts and imports: its server, the apps it loads, the packages they import', () => {
    for (const f of ['apps/e2e/src/server/main.ts', 'apps/e2e/tests/login.spec.ts', 'apps/e2e/playwright.config.ts', 'apps/api/src/index.ts', 'apps/admin/src/index.ts', 'apps/console/web/index.html', 'apps/demo/src/main.ts', 'packages/web/scripts/build-vault.ts', 'packages/core/src/index.ts', 'packages/env/src/index.ts', 'packages/playbooks/src/index.ts']) {
      expect(reachOf.reach.has(f), f).toBe(true);
    }
    // Test helpers and fixtures the specs import, and the delegate's artifact the mocked chain serves.
    for (const f of ['packages/core/test/helpers.ts', 'contracts/hana-signer/src/test_fixture.json', 'contracts/evm-delegate/artifacts/HanaDelegateExecutor.json']) expect(reachOf.reach.has(f), f).toBe(true);
  });

  it('the stack reaches no script, no deploy console, no watchdog, and no unit test of its own', () => {
    expect([...reachOf.reach].filter((f) => f.startsWith('scripts/'))).toEqual([]);
    expect([...reachOf.reach].filter((f) => /^apps\/(?:deploy-console|watchdog)\//u.test(f))).toEqual([]);
    expect([...reachOf.reach].filter((f) => f.startsWith('apps/e2e/test/') || f === 'apps/e2e/vitest.config.ts')).toEqual([]);
  });

  it('skips Playwright for scripts, unit tests, the deploy console, the watchdog and contract sources', () => {
    for (const f of ['scripts/deploy-env.ts', 'scripts/sdk-build.ts', 'scripts/lib/secrets.ts', 'scripts/test/verify.test.ts', 'packages/core/test/derivation.test.ts', 'packages/web/test/vault/partner-labels.test.ts', 'apps/api/test/login.test.ts', 'apps/api/vitest.config.ts', 'apps/e2e/test/no-retry.test.ts', 'apps/e2e/vitest.config.ts', 'apps/deploy-console/src/server.ts', 'apps/watchdog/src/index.ts', 'contracts/hana-signer/src/lib.rs', 'contracts/hana-stamps/src/lib.rs', 'contracts/evm-delegate/src/HanaDelegateExecutor.sol']) {
      expect(e2e(f), f).toBe(false);
    }
  });

  it('runs Playwright for any file the stack uses, a test helper or fixture included, and for anything not in a skipped kind', () => {
    for (const f of ['apps/e2e/tests/instant-signin.spec.ts', 'apps/e2e/tests/fixtures.ts', 'apps/e2e/src/build.ts', 'packages/core/test/helpers.ts', 'contracts/hana-signer/src/test_fixture.json', 'apps/api/src/login.ts', 'apps/api/migrations/0001_init.sql', 'packages/react/src/index.ts', 'envs/sandbox-dev.json', 'package.json', 'pnpm-lock.yaml', 'tsconfig.base.json']) {
      expect(e2e(f), f).toBe(true);
    }
  });

  it("batch 616 (core and vault code with their tests) runs it; batch 617 (a script, its tests, docs) doesn't", () => {
    const b616 = ['docs/architecture.md', 'docs/security.md', 'docs/verified/2026-12-21-fix-sodax-deadline-lower-bound.md', 'packages/core/src/reviewed-programs.ts', 'packages/core/src/sodax-deposit.ts', 'packages/core/test/deadline-floor.ts', 'packages/core/test/mainnet-demo-min-output.test.ts', 'packages/core/test/mainnet-demo.test.ts', 'packages/core/test/sodax-deposit.test.ts', 'packages/core/test/sodax-f1-differential.test.ts', 'packages/core/test/sodax-m5b-differential.test.ts', 'packages/core/test/sodax-m6b-differential.test.ts', 'packages/core/test/sodax-solana-deposit.test.ts', 'packages/core/test/sodax-sui-deposit.test.ts', 'packages/web/src/auth/approve-page.ts', 'packages/web/src/vault/vault.ts', 'packages/web/test/auth/reviewed-programs.test.ts', 'packages/web/test/vault/chains.ts', 'packages/web/test/vault/mainnet-demo.test.ts', 'packages/web/test/vault/solana-sodax-signer.test.ts', 'packages/web/test/vault/solana-sodax-vault.test.ts', 'packages/web/test/vault/sui-sodax-vault.test.ts'];
    // As that batch's checkout had them: its new files are there (a path gone from the checkout would count).
    const at = { ...reachOf, files: new Set([...(reachOf.files ?? []), ...b616]) };
    expect(script.classify(b616, at).e2e).toBe(true);
    // Its tests alone would not: the code is what reaches the stack.
    expect(script.classify(b616.filter((f) => f.includes('/test/') || f.startsWith('docs/')), at).e2e).toBe(false);
    const b617 = ['docs/operations.md', 'docs/verified/2026-12-21-chore-watch-record-nits.md', 'scripts/lib/reviewed-programs-check.ts', 'scripts/test/reviewed-programs-check.test.ts', 'scripts/test/reviewed-programs-solana.test.ts', 'scripts/test/reviewed-programs-sui.test.ts'];
    expect(e2e(...b617)).toBe(false);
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
    expect(run({ ...push, CI_BASE: good }).outputs).toEqual({ rust: 'true', web: 'false', e2e: 'false', evm: 'false', playwright_browsers: ALL });
  });

  // Its own limit: it starts the script as its own process, and took 2 to 3 s on a CI runner (2 CPUs, the
  // other packages’ suites beside it).
  it('the command line (CI_EVENT, CI_REF, CI_BASE in; $GITHUB_OUTPUT and the log out) gives the decision’s outputs', () => {
    const good = repo();
    commit('contracts/hana-signer/src/lib.rs');
    commit('docs/b.md');
    const env = { CI_EVENT: 'pull_request', CI_REF: 'refs/pull/1/merge', CI_BASE: good };
    const cli = runCli(env);
    expect(cli.outputs).toEqual({ rust: 'true', web: 'false', e2e: 'false', evm: 'false', playwright_browsers: CHROMIUM });
    expect(run(env).outputs).toEqual(cli.outputs);
    expect(cli.log).toBe(`2 file(s) changed since ${good}\n  contracts/hana-signer/src/lib.rs\n  docs/b.md\nrust=true\nweb=false\ne2e=false\nevm=false\nplaywright_browsers=["chromium"]\n`);
  }, 20_000);

  it('a develop push of docs only, measured from the last good run, skips both', () => {
    const good = repo();
    commit('docs/b.md');
    expect(run({ ...push, CI_BASE: good }).outputs).toEqual({ rust: 'false', web: 'false', e2e: 'false', evm: 'false', playwright_browsers: ALL });
  });

  it('runs everything with no base, a malformed one, an unknown one, or one that is not an ancestor', () => {
    repo();
    const side = commit('apps/x.ts');
    git('reset', '-q', '--hard', 'HEAD~1');
    commit('docs/c.md');
    for (const base of ['', 'HEAD~1', 'f'.repeat(40), side]) {
      const { outputs, log } = run({ ...push, CI_BASE: base });
      expect(outputs, base).toEqual({ rust: 'true', web: 'true', e2e: 'true', evm: 'true', playwright_browsers: ALL });
      expect(log).toMatch(/everything runs/u);
    }
  });

  it('main and a manual run: everything, all three browsers', () => {
    const good = repo();
    commit('docs/b.md');
    expect(run({ CI_EVENT: 'push', CI_REF: 'refs/heads/main', CI_BASE: good }).outputs).toEqual({ rust: 'true', web: 'true', e2e: 'true', evm: 'true', playwright_browsers: ALL });
    expect(run({ CI_EVENT: 'workflow_dispatch', CI_REF: 'refs/heads/develop', CI_BASE: good }).outputs).toEqual({ rust: 'true', web: 'true', e2e: 'true', evm: 'true', playwright_browsers: ALL });
  });

  it('a PR is measured from where it branched, not from its base branch’s newer commits', () => {
    repo();
    const fork = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-b', 'feature');
    commit('docs/feature.md');
    git('checkout', '-q', 'develop');
    const baseHead = commit('contracts/x.rs'); // on develop after the fork, not part of the PR
    git('checkout', '-q', 'feature');
    expect(run({ CI_EVENT: 'pull_request', CI_REF: 'refs/pull/1/merge', CI_BASE: baseHead }).outputs).toEqual({ rust: 'false', web: 'false', e2e: 'false', evm: 'false', playwright_browsers: CHROMIUM });
    expect(fork).toMatch(/^[0-9a-f]{40}$/u);
  });

  it('a change to the wallet fingerprint vectors alone runs the Rust jobs (the contract’s unit tests read the file) and the web jobs', () => {
    const good = repo();
    commit('packages/core/test/vectors/wallet-fingerprint-v1.json');
    expect(run({ ...push, CI_BASE: good }).outputs).toEqual({ rust: 'true', web: 'true', e2e: 'true', evm: 'false', playwright_browsers: ALL });
  });

  it('a push to next measures from its own last good run; all three browsers after a merge, Chromium on a PR (D857)', () => {
    const good = repo();
    commit('apps/api/src/login.ts');
    const next = { CI_EVENT: 'push', CI_REF: 'refs/heads/next' };
    expect(run({ ...next, CI_BASE: good }).outputs).toEqual({ rust: 'false', web: 'true', e2e: 'true', evm: 'false', playwright_browsers: ALL });
    expect(run({ CI_EVENT: 'pull_request', CI_REF: 'refs/pull/2/merge', CI_BASE: good }).outputs).toEqual({ rust: 'false', web: 'true', e2e: 'true', evm: 'false', playwright_browsers: CHROMIUM });
  });

  it('the EVM delegate job: a change under contracts/evm-delegate/ or one of its outside inputs, measured like the rest', () => {
    const good = repo();
    commit('contracts/evm-delegate/src/HanaDelegateExecutor.sol');
    expect(run({ ...push, CI_BASE: good }).outputs).toEqual({ rust: 'false', web: 'false', e2e: 'false', evm: 'true', playwright_browsers: ALL });
    const after = commit('docs/d.md');
    expect(run({ ...push, CI_BASE: after }).outputs.evm).toBe('false');
    commit('packages/core/test/vectors/evm-sponsor-v1.json');
    expect(run({ ...push, CI_BASE: after }).outputs).toEqual({ rust: 'false', web: 'true', e2e: 'true', evm: 'true', playwright_browsers: ALL });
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

  it('gates the Rust jobs on `rust`, the pack check on `web`, Playwright on `e2e` and the EVM delegate job on `evm`', () => {
    for (const id of ['contract', 'e2e']) expect(job(id), id).toContain("needs.changes.outputs.rust == 'true'");
    expect(job('packages')).toContain("needs.changes.outputs.web == 'true'");
    expect(job('playwright')).toContain("needs.changes.outputs.e2e == 'true'");
    expect(job('changes')).toContain('e2e: ${{ steps.changes.outputs.e2e }}');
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
