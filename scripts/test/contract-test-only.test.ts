// deploy:all's test-only rule (contract-test-only.ts): which changes under contracts/hana-signer can't change the
// deployed contract. What is checked: the list is explicit and matches the crate as it is; only listed paths count as
// test-only (src, Cargo.toml, Cargo.lock, build.rs, the toolchain, .cargo and scripts never do); the crate's
// Cargo.toml and .cargo allowlists fail closed; and the ground truth, rustc's dep-info from a non-test cargo check:
// with cargo's output stood in (each way it can fail is a refusal that names the step-by-step deploy), and for real
// against copies of the crate: an honest `#[cfg(test)] mod tests;` is allowed, and the three inputs PR 476's second
// review found (a long \u{…} char, a lifetime before a string, a macro-made #[path]) are refused because rustc reads
// src/tests.rs.
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { gitIn } from '../verify-stamp.mjs';
import {
  CARGO_ALLOWED,
  CHECK_ARGS,
  CHECK_RUNS,
  NEAR_BUILD,
  CONTRACT_TEST_ONLY_DIRS,
  CONTRACT_TEST_ONLY_FILES,
  type CargoResult,
  type CrateFile,
  cargoConfigProblem,
  cargoProblem,
  crateFilesAt,
  isTestOnlyPath,
  parseDepInfo,
  realCargo,
  sourcesRead,
  sourcesReadAt,
  testOnlyChange,
  testOnlyProblem,
} from '../lib/contract-test-only.ts';
import { CARGO_NEAR_VERSION } from '../lib/deploy-run.ts';
import { testTempDir } from './temp.ts';

const CRATE = 'contracts/hana-signer';
const CRATE_DIR = join(repoRoot, CRATE);
const git = gitIn(repoRoot);
/** The crate as committed at HEAD (read once; each call gets its own copy). */
let headFiles: CrateFile[] | undefined;
const head = (): CrateFile[] => {
  if (!headFiles) {
    const files = crateFilesAt(git, 'HEAD');
    if (typeof files === 'string') throw new Error(files);
    headFiles = files;
  }
  return headFiles.map((f) => ({ ...f }));
};
const edit = (files: CrateFile[], rel: string, change: Partial<CrateFile> | null): CrateFile[] => {
  const rest = files.filter((f) => f.rel !== rel);
  if (change === null) return rest;
  const was = files.find((f) => f.rel === rel);
  return [...rest, { rel, mode: '100644', text: '', ...was, ...change }];
};
const text = (files: CrateFile[], rel: string): string => files.find((f) => f.rel === rel)!.text!;
const disk = (rel: string): string => readFileSync(join(CRATE_DIR, rel), 'utf8');
/** What the non-test build of the crate reads today (its modules), as sourcesRead returns it. */
const NON_TEST = ['lib', 'events', 'exit', 'fingerprints', 'governance', 'init', 'issuers', 'link_counter', 'links', 'migrate', 'oidc', 'passkeys', 'registry', 'retire', 'self_issued', 'sessions', 'webauthn'].map((m) => `${CRATE}/src/${m}.rs`);
const PASSKEYS = `${CRATE}/src/tests/email/passkeys.rs`;

describe('the test-only list', () => {
  it('names only files that exist in the crate, and folders', () => {
    for (const f of CONTRACT_TEST_ONLY_FILES) expect(disk(f).length, f).toBeGreaterThan(0);
    for (const d of CONTRACT_TEST_ONLY_DIRS) expect(d.endsWith('/'), d).toBe(true);
  });

  it("lib.rs's #[cfg(test)] modules are the listed ones (a new one is a choice to make here)", () => {
    const cfgMods = [...disk('src/lib.rs').matchAll(/#\[cfg\(test\)\]\s*\n\s*mod\s+(\w+)\s*;/gu)].map((m) => m[1]);
    expect(cfgMods.sort()).toEqual(['test_rsa', 'tests']);
  });

  it('each listed fixture is read by a test-only file only', () => {
    const files = head();
    for (const f of CONTRACT_TEST_ONLY_FILES.filter((x) => x.endsWith('.json'))) {
      const name = f.split('/').at(-1)!;
      const readers = files.filter((x) => x.rel.endsWith('.rs') && disk(x.rel).includes(name)).map((x) => x.rel);
      expect(readers.length, name).toBeGreaterThan(0);
      for (const r of readers) expect(isTestOnlyPath(`${CRATE}/${r}`), `${name} read by ${r}`).toBe(true);
    }
  });

  it("the crate at HEAD passes the file checks; with rustc's reads stood in, a passkeys test change is test-only", () => {
    expect(testOnlyProblem(head())).toBeNull();
    expect(testOnlyChange(git, 'HEAD', [PASSKEYS], () => NON_TEST)).toEqual({ testOnly: true, why: null });
  });
});

describe('isTestOnlyPath: only listed paths', () => {
  it.each([
    'src/tests.rs',
    'src/tests/email/passkeys.rs',
    'src/tests/webauthn/support.rs',
    'src/test_rsa.rs',
    'src/v4_state_fixture.json',
    'tests/sandbox.rs',
  ])('%s is test-only', (rel) => expect(isTestOnlyPath(`${CRATE}/${rel}`)).toBe(true));

  it.each([
    'src/lib.rs',
    'src/passkeys.rs',
    'src/registry.rs',
    'src/testsx.rs',
    'src/tests',
    'src/test_rsa.rs.bak',
    'src/tests/../lib.rs',
    'src//tests/x.rs',
    'Cargo.toml',
    'Cargo.lock',
    'build.rs',
    'rust-toolchain.toml',
    '.cargo/config.toml',
    'scripts/gen-fixtures.mjs',
    'src/webauthn.rs',
  ])('%s is not', (rel) => expect(isTestOnlyPath(`${CRATE}/${rel}`)).toBe(false));

  it('nor anything outside the crate', () => {
    expect(isTestOnlyPath('contracts/sputnik/src/tests.rs')).toBe(false);
    expect(isTestOnlyPath('src/tests/x.rs')).toBe(false);
    expect(isTestOnlyPath('contracts/hana-signer-2/src/tests.rs')).toBe(false);
  });
});

describe("testOnlyProblem: the crate's files (a belt next to the dep-info check)", () => {
  const base = head;

  it('a build script', () => {
    expect(testOnlyProblem(edit(base(), 'build.rs', { text: 'fn main() {}\n' }))).toBe(`${CRATE}/build.rs exists (a build script can read any file)`);
  });

  const cargoWith = (change: (t: string) => string) => {
    const f = base();
    return testOnlyProblem(edit(f, 'Cargo.toml', { text: change(text(f, 'Cargo.toml')) }));
  };
  const notAllowed = (key: string) => `${CRATE}/Cargo.toml has ${key}, which the test-only rule doesn't allow (only the tables, keys and dependencies it has today)`;

  it.each([
    ['package.build', (t: string) => t.replace('[package]\n', '[package]\nbuild = "src/tests.rs"\n')],
    ['package.build, quoted', (t: string) => t.replace('[package]\n', '[package]\n"build" = "src/tests.rs"\n'), 'package.build'],
    ['package.workspace', (t: string) => t.replace('[package]\n', '[package]\nworkspace = ".."\n')],
    ['package.links', (t: string) => t.replace('[package]\n', '[package]\nlinks = "x"\n')],
    ['package.autotests', (t: string) => t.replace('[package]\n', '[package]\nautotests = false\n')],
    ['lib.path', (t: string) => t.replace('[lib]\n', '[lib]\npath = "src/tests.rs"\n')],
    ['lib.path, quoted', (t: string) => t.replace('[lib]\n', '[lib]\n"path" = "src/tests.rs"\n'), 'lib.path'],
    ['dependencies.serde.path', (t: string) => t.replace('serde = { version = "1"', 'serde = { path = "src/tests", version = "1"')],
    ['dependencies.serde.workspace', (t: string) => t.replace('serde = { version = "1", features = ["derive"] }', 'serde = { workspace = true }')],
    ['dependencies.base64.git', (t: string) => t.replace('base64 = "0.22"', 'base64 = { git = "file:///tmp/x" }')],
    ['dependencies.base64.package', (t: string) => t.replace('base64 = "0.22"', 'base64 = { version = "0.22", package = "include_dir" }')],
    ['dependencies.include_dir', (t: string) => t.replace('base64 = "0.22"', 'base64 = "0.22"\ninclude_dir = "0.7"')],
    ['patch', (t: string) => `${t}\n[patch.crates-io]\nserde = { git = "file:///tmp/x" }\n`],
    ['replace', (t: string) => `${t}\n[replace]\n"serde:1.0.0" = { path = "x" }\n`],
    ['workspace', (t: string) => `${t}\n[workspace]\n`],
    ['features', (t: string) => `${t}\n[features]\nx = []\n`],
    ['target', (t: string) => `${t}\n[target.wasm32-unknown-unknown.dependencies]\nx = "1"\n`],
    ['build-dependencies', (t: string) => `${t}\n[build-dependencies]\nx = "1"\n`],
    ['bin', (t: string) => `${t}\n[[bin]]\nname = "x"\npath = "src/tests.rs"\n`],
    ['profile.release.rustflags', (t: string) => t.replace('[profile.release]\n', '[profile.release]\nrustflags = ["--cfg", "test"]\n')],
    ['profile.release.build-override', (t: string) => t.replace('[profile.release]\n', '[profile.release]\nbuild-override = { opt-level = 0 }\n')],
    ['lints', (t: string) => `${t}\n[lints.rust]\nunsafe_code = "forbid"\n`],
  ])('refused: Cargo.toml with %s', (key, change, shown?: string) => expect(cargoWith(change)).toBe(notAllowed(shown ?? key)));

  it('Cargo.toml missing or not TOML', () => {
    expect(testOnlyProblem(edit(base(), 'Cargo.toml', null))).toContain('Cargo.toml could not be read');
    expect(cargoWith(() => '[package\n')).toBe(`${CRATE}/Cargo.toml doesn't parse as TOML`);
  });

  it.each([
    ['rustflags', '[build]\nrustflags = ["--cfg", "test"]\n'],
    ['target rustflags', '[target.wasm32-unknown-unknown]\nrustflags = ["-C", "x"]\n'],
    ['rustc-wrapper', '[resolver]\nincompatible-rust-versions = "fallback"\n[build]\nrustc-wrapper = "/tmp/x"\n'],
    ['linker', '[resolver]\nincompatible-rust-versions = "fallback"\n[target.wasm32-unknown-unknown]\nlinker = "/tmp/x"\n'],
    ['paths', 'paths = ["src/tests"]\n[resolver]\nincompatible-rust-versions = "fallback"\n'],
    ['source', '[resolver]\nincompatible-rust-versions = "fallback"\n[source.crates-io]\nreplace-with = "x"\n'],
    ['patch', '[resolver]\nincompatible-rust-versions = "fallback"\n[patch.crates-io]\nserde = { path = "x" }\n'],
    ['include', 'include = ["x.toml"]\n[resolver]\nincompatible-rust-versions = "fallback"\n'],
    ['another resolver value', '[resolver]\nincompatible-rust-versions = "allow"\n'],
  ])('refused: .cargo/config.toml with %s', (_why, t) => {
    expect(testOnlyProblem(edit(base(), '.cargo/config.toml', { text: t }))).toBe(`${CRATE}/.cargo/config.toml is not exactly [resolver] incompatible-rust-versions = "fallback"`);
  });

  it('refused: a legacy .cargo/config, or any other file in .cargo/', () => {
    expect(testOnlyProblem(edit(base(), '.cargo/config', { text: '[build]\nrustflags = ["--cfg", "test"]\n' }))).toBe(`${CRATE}/.cargo/config exists (only .cargo/config.toml, as it is today, is allowed in .cargo/)`);
    expect(testOnlyProblem(edit(base(), '.cargo/other.toml', { text: '' }))).toContain('.cargo/other.toml exists');
    expect(testOnlyProblem(edit(base(), '.cargo/config.toml', null))).toBeNull(); // none at all: cargo's defaults
  });

  it('a symlink or a submodule anywhere in the crate', () => {
    const f = base();
    expect(testOnlyProblem(edit(f, 'src/oidc.rs', { mode: '120000', text: null }))).toContain('src/oidc.rs is a symlink');
    expect(testOnlyProblem(edit(f, 'src/tests/email.rs', { mode: '120000', text: null }))).toContain('is a symlink');
    expect(testOnlyProblem(edit(f, 'vendor', { mode: '160000', text: null }))).toContain('vendor is a submodule');
  });
});

describe('the allowlists match the crate today', () => {
  it("Cargo.toml's tables, keys and dependencies are all allowed, and each allowed dependency is used", () => {
    const t = disk('Cargo.toml');
    expect(cargoProblem(t)).toBeNull();
    const shape = CARGO_ALLOWED as { keys: Record<string, { keys: Record<string, unknown> }> };
    for (const table of ['dependencies', 'dev-dependencies']) for (const name of Object.keys(shape.keys[table]!.keys)) expect(t, `${table} ${name}`).toMatch(new RegExp(`^${name} = `, 'mu'));
  });

  it('.cargo/config.toml is exactly the allowed one', () => {
    expect(cargoConfigProblem(disk('.cargo/config.toml'))).toBeNull();
  });
});

describe("rustc's dep-info, with cargo's output stood in", () => {
  const META = `${CRATE_DIR}/target/wasm32-unknown-unknown/release/deps/libhana_signer-4e67f8f73204788b.rmeta`;
  const DEP = `${CRATE_DIR}/target/wasm32-unknown-unknown/release/deps/hana_signer-4e67f8f73204788b.d`;
  const artifact = (o: { test?: boolean; kind?: string[]; filenames?: string[]; fresh?: boolean } = {}) =>
    JSON.stringify({ reason: 'compiler-artifact', package_id: 'path+file:///x#0.1.1', target: { kind: o.kind ?? ['cdylib', 'rlib'], name: 'hana_signer', src_path: `${CRATE_DIR}/src/lib.rs` }, profile: { test: o.test ?? false }, filenames: o.filenames ?? [META], fresh: o.fresh ?? false });
  const ok = (stdout = `${JSON.stringify({ reason: 'compiler-artifact', target: { name: 'serde', kind: ['lib'] } })}\n${artifact()}\n${JSON.stringify({ reason: 'build-finished', success: true })}\n`): CargoResult => ({ status: 0, stdout, stderr: '' });
  const depInfo = (files: string[]) => `${DEP}: ${files.join(' ')}\n\n${files.map((f) => `${f}:`).join('\n')}\n`;
  const relSrc = NON_TEST.map((f) => f.slice(CRATE.length + 1));
  const STEP = 'the step-by-step deploy (deploy:prepare, deploy:migrate, deploy:env) still works';
  const run = (cargo: CargoResult, dep: string | null = depInfo(relSrc), env: NodeJS.ProcessEnv = { PATH: '/bin' }) => {
    const seen: { args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }[] = [];
    // The clean before each check succeeds; `cargo` is what the check returns.
    const out = sourcesRead({ cargo: (args, cwd, e) => (seen.push({ args, cwd, env: e }), args[0] === 'clean' ? { status: 0, stdout: '', stderr: '' } : cargo), env, readFile: (p) => (p === DEP ? dep : null) });
    return { out, seen };
  };

  it("runs the contract build's target twice (cargo-near's RUSTFLAGS, and none), non-test, locked, in the crate, each in its own target folder, with the shell's flags, wrappers and toolchain choice unset", () => {
    const shell = { PATH: '/bin', RUSTFLAGS: '--cfg test', CARGO_ENCODED_RUSTFLAGS: 'x', RUSTC_WRAPPER: 'w', RUSTC_BOOTSTRAP: '1', RUSTUP_TOOLCHAIN: 'nightly', CARGO_BUILD_RUSTFLAGS: 'x', CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS: 'x', CARGO_PROFILE_RELEASE_DEBUG: 'true', CARGO_TARGET_DIR: '/t', CARGO_HOME: '/h' };
    const { out, seen } = run(ok(), depInfo([...relSrc, '/Users/x/.cargo/registry/src/serde-1/src/lib.rs']), shell);
    // Each run: clear the crate's own artifacts in its folder, then check.
    expect(seen.map((x) => x.args.join(' '))).toEqual([
      'clean -p hana-signer --target wasm32-unknown-unknown --release',
      'check --lib --release --target wasm32-unknown-unknown --locked --message-format=json',
      'clean -p hana-signer --target wasm32-unknown-unknown --release',
      'check --lib --release --target wasm32-unknown-unknown --locked --message-format=json',
    ]);
    for (const x of seen) expect(x.cwd).toBe(CRATE_DIR);
    const near = { PATH: '/bin', CARGO_HOME: '/h', CARGO_TARGET_DIR: join(CRATE_DIR, 'target/test-only-check/near'), RUSTFLAGS: '-C link-arg=-s --cfg near' };
    const plain = { PATH: '/bin', CARGO_HOME: '/h', CARGO_TARGET_DIR: join(CRATE_DIR, 'target/test-only-check/plain') };
    expect(seen.map((x) => x.env)).toEqual([near, near, plain, plain]);
    expect(out).toEqual([...NON_TEST, expect.stringMatching(/serde-1\/src\/lib\.rs$/u)]);
  });

  it("refused: hana-signer reported fresh (rustc didn't read the crate, so its dep-info could be the last run's), or the clean failing", () => {
    for (const fresh of [artifact({ fresh: true }), JSON.stringify({ reason: 'compiler-artifact', target: { name: 'hana_signer', kind: ['rlib'] }, fresh: true }), JSON.stringify({ reason: 'compiler-artifact', target: { name: 'hana_signer', kind: ['cdylib'] } })]) {
      expect(run(ok(`${fresh}\n${artifact()}\n`)).out).toBe(`the non-test cargo check (the contract build's RUSTFLAGS "-C link-arg=-s --cfg near") that shows which files the wasm build reads found hana-signer already checked (a fresh artifact), so rustc didn't read the crate this time: ${STEP}`);
    }
    const cleanFails = sourcesRead({ cargo: (a) => (a[0] === 'clean' ? { status: 101, stdout: '', stderr: 'error' } : ok()), env: {}, readFile: () => depInfo(relSrc) });
    expect(cleanFails).toBe(`the non-test cargo check (the contract build's RUSTFLAGS "-C link-arg=-s --cfg near") that shows which files the wasm build reads could not clear the last run (cargo clean -p hana-signer --target wasm32-unknown-unknown --release exited 101): ${STEP}`);
  });

  it('the union of both runs: a file read only with --cfg near, or only without, is in it', () => {
    let n = 0;
    const out = sourcesRead({ cargo: () => ok(), env: {}, readFile: () => depInfo(n++ === 0 ? [...relSrc, 'src/tests/near.rs'] : [...relSrc, 'src/tests/plain.rs']) });
    expect(out).toEqual(expect.arrayContaining([`${CRATE}/src/tests/near.rs`, `${CRATE}/src/tests/plain.rs`, ...NON_TEST]));
  });

  it("the pinned flags are cargo-near's for the version the contract is built with (bump both together)", () => {
    expect(NEAR_BUILD).toEqual({ cargoNear: CARGO_NEAR_VERSION, rustflags: '-C link-arg=-s --cfg near' });
    expect(CHECK_RUNS).toEqual([{ name: 'near', rustflags: NEAR_BUILD.rustflags }, { name: 'plain', rustflags: null }]);
    // The build itself passes no RUSTFLAGS of its own (cargo-near's defaults are the pinned ones).
    expect(readFileSync(join(repoRoot, 'scripts/lib/deploy-run.ts'), 'utf8')).toContain("const args = ['near', 'build', 'non-reproducible-wasm', '--no-abi'];");
  });

  it('parses dep-info as rustc writes it (escaped spaces, comments)', () => {
    expect(parseDepInfo('# env-dep:X=1\n/o/x.d: src/lib.rs src/a\\ b.rs\n\nsrc/lib.rs:\n')).toEqual(['src/lib.rs', 'src/a b.rs']);
    expect(parseDepInfo('')).toBeNull();
    expect(parseDepInfo('no rule here\n')).toBeNull();
  });

  it.each([
    ['cargo missing', { status: null, stdout: '', stderr: '', error: 'spawnSync cargo ENOENT' } as CargoResult, undefined, 'could not run (cargo: spawnSync cargo ENOENT; is cargo with the wasm32-unknown-unknown target installed?)'],
    ['the wasm target missing', { status: 101, stdout: '', stderr: "   Compiling x\nerror[E0463]: can't find crate for `core`\n" }, undefined, "failed (error[E0463]: can't find crate for `core`; run cargo check --lib --release --target wasm32-unknown-unknown --locked in contracts/hana-signer to see it)"],
    ['the build failing', { status: 101, stdout: '', stderr: 'error: could not compile `hana-signer`\n' }, undefined, 'failed (error: could not compile `hana-signer`'],
    ['no hana_signer artifact', ok(`${JSON.stringify({ reason: 'build-finished', success: true })}\n`), undefined, 'named no non-test hana_signer artifact'],
    ['a test-profile artifact only', ok(`${artifact({ test: true })}\n`), undefined, 'named no non-test hana_signer artifact'],
    ['not the cdylib', ok(`${artifact({ kind: ['bin'] })}\n`), undefined, 'named no non-test hana_signer artifact'],
    ['a line that is not JSON', ok(`${artifact()}\n{not json\n`), undefined, "printed a line that isn't JSON"],
    ['no dep-info file', ok(), null, `left no dep-info file rustc wrote (${DEP})`],
    ['dep-info without lib.rs', ok(), depInfo(['src/oidc.rs']), "'s dep-info doesn't list contracts/hana-signer/src/lib.rs"],
  ])('refused, naming the step-by-step deploy: %s', (_why, cargo, dep, msg) => {
    const { out } = run(cargo, dep === undefined ? depInfo(relSrc) : dep);
    expect(typeof out).toBe('string');
    expect(out).toContain(msg);
    expect((out as string).endsWith(`: ${STEP}`)).toBe(true);
  });

  it('only when the checkout is at the commit, with the crate clean before and after the cargo runs', () => {
    const at = (head: string, status: string[] | string) => {
      let i = 0;
      return (a: string[]) => (a[0] === 'rev-parse' ? { status: 0, stdout: `${head}\n` } : a[0] === 'status' ? { status: 0, stdout: typeof status === 'string' ? status : (status[i++] ?? '') } : { status: 1, stdout: '' });
    };
    const rev = 'a'.repeat(40);
    expect(sourcesReadAt(at('b'.repeat(40), ''), rev, { cargo: () => ok() })).toContain('the checkout is not at aaaaaaaaaaaa');
    expect(sourcesReadAt(at(rev, '?? contracts/hana-signer/src/tests/new.rs\n'), rev, { cargo: () => ok() })).toContain('has uncommitted or untracked files in this checkout');
    let ran = 0;
    expect(sourcesReadAt(at(rev, ''), rev, { cargo: () => (ran++, ok()), readFile: () => depInfo(relSrc) })).toEqual(NON_TEST);
    expect(ran).toBe(4);
    expect(sourcesReadAt(at(rev, ['', ' M contracts/hana-signer/src/lib.rs\n']), rev, { cargo: () => ok(), readFile: () => depInfo(relSrc) })).toBe(`${CRATE} changed in this checkout while the cargo check ran (a tracked or untracked file there), so what it read can't be trusted: ${STEP}`);
  });

  it('matches a read file case-folded and by identity, not only by its exact name', () => {
    const root = testTempDir('case-');
    mkdirSync(join(root, CRATE, 'src/tests'), { recursive: true });
    writeFileSync(join(root, CRATE, 'src/tests/zz.rs'), '');
    const file = `${CRATE}/src/tests/zz.rs`;
    const crate = head();
    expect(testOnlyProblem(crate)).toBeNull();
    for (const spelled of [`${CRATE}/src/tests/ZZ.rs`, `${CRATE}/SRC/Tests/zz.RS`, `${CRATE}/src/tests/zz.rs`]) {
      expect(testOnlyChange(git, 'HEAD', [file], () => [...NON_TEST, spelled], root).why, spelled).toBe(`the non-test wasm build reads ${file} (rustc's dep-info), so it is not test-only`);
    }
    // NFC: a decomposed é read matches a composed one changed.
    expect(testOnlyChange(git, 'HEAD', [`${CRATE}/src/tests/caf\u00e9.rs`], () => [...NON_TEST, `${CRATE}/src/tests/cafe\u0301.rs`], root).testOnly).toBe(false);
    expect(testOnlyChange(git, 'HEAD', [file], () => NON_TEST, root)).toEqual({ testOnly: true, why: null });
  });

  it('testOnlyChange: refused when rustc reads a changed file, or when the reads are unknown; never asked for an unlisted file', () => {
    expect(testOnlyChange(git, 'HEAD', [PASSKEYS, `${CRATE}/src/tests.rs`], () => [...NON_TEST, `${CRATE}/src/tests.rs`])).toEqual({ testOnly: false, why: `the non-test wasm build reads ${CRATE}/src/tests.rs (rustc's dep-info), so it is not test-only` });
    expect(testOnlyChange(git, 'HEAD', [PASSKEYS], () => `cargo: no: ${STEP}`)).toEqual({ testOnly: false, why: `cargo: no: ${STEP}` });
    let asked = 0;
    for (const other of ['src/lib.rs', 'Cargo.toml', 'Cargo.lock', 'build.rs', 'rust-toolchain.toml', '.cargo/config.toml']) {
      expect(testOnlyChange(git, 'HEAD', [PASSKEYS, `${CRATE}/${other}`], () => (asked++, NON_TEST)), other).toEqual({ testOnly: false, why: null });
    }
    expect(testOnlyChange(git, 'HEAD', [], () => (asked++, NON_TEST))).toEqual({ testOnly: false, why: null });
    // The file checks fail before cargo is asked.
    const noisy = (a: string[]) => (a[0] === 'ls-tree' ? { status: 128, stdout: '' } : git(a));
    expect(testOnlyChange(noisy, 'HEAD', [PASSKEYS], () => (asked++, NON_TEST)).why).toBe(`git could not list ${CRATE} at HEAD`);
    expect(asked).toBe(0);
  });
});

/** Whether cargo with the wasm target runs here (the real checks below need it; deploy:all refuses without it). */
const cargoHere = realCargo(['--version'], repoRoot, process.env).status === 0;

describe.skipIf(!cargoHere)("rustc's dep-info for real: copies of the crate, checked by cargo (non-test, wasm32, release; with and without --cfg near)", () => {
  const top = testTempDir('crate-');
  const target = join(top, 'target');
  /** A copy of the crate at <top>/<name>/contracts/hana-signer, its test modules stood in by small files. */
  const copy = (name: string, change: (lib: string) => string, extra: Record<string, string> = {}): string => {
    const root = join(top, name);
    const dir = join(root, CRATE);
    mkdirSync(dir, { recursive: true });
    for (const f of ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', '.cargo', 'src']) cpSync(join(CRATE_DIR, f), join(dir, f), { recursive: true });
    // The test modules stood in by small files, so a non-test build that reads one still compiles.
    rmSync(join(dir, 'src/tests'), { recursive: true });
    writeFileSync(join(dir, 'src/tests.rs'), '// stand-in for the test modules\n');
    for (const [rel, t] of Object.entries(extra)) {
      mkdirSync(join(dir, rel, '..'), { recursive: true });
      writeFileSync(join(dir, rel), t);
    }
    writeFileSync(join(dir, 'src/lib.rs'), change(readFileSync(join(dir, 'src/lib.rs'), 'utf8')));
    return root;
  };
  /**
   * sourcesRead on the copy, for real, in a process of its own (sources-read-child.ts), awaited: its cargo runs are
   * synchronous and take a minute or more here, and that long a block in this vitest 3 worker times out vitest's
   * worker-to-main RPC ("Timeout calling onTaskUpdate", the run failed with every test passed; 2026-12-17).
   */
  const readsIn = async (root: string): Promise<string[] | string> => {
    const { stdout } = await run(process.execPath, ['--import', 'tsx', CHILD, JSON.stringify({ crateDir: join(root, CRATE), root, targetDir: target })], { cwd: SCRIPTS, maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(stdout) as string[] | string;
  };
  /** testOnlyChange for `files` changed, with rustc's reads from the copy (a failed check is a refusal too). */
  const verdict = async (name: string, add: string, files: string[], extra: Record<string, string> = {}) => {
    const root = copy(name, (lib) => `${lib}\n${add}`, extra);
    const reads = await readsIn(root);
    return { reads, v: testOnlyChange(git, 'HEAD', files, () => reads, root) };
  };
  const TESTS = `${CRATE}/src/tests.rs`;
  const ZZ = `${CRATE}/src/tests/zz.rs`;
  const FIXTURE = `${CRATE}/src/test_fixture.json`;
  const STANDIN = { 'src/tests/zz.rs': '// a listed test file\n' };

  it('the crate as it is: an honest #[cfg(test)] mod tests; is not read, so a change to it is test-only', async () => {
    const root = copy('honest', (l) => l);
    const out = await readsIn(root);
    if (typeof out === 'string') throw new Error(out);
    expect(lib(out)).toBe(true);
    expect(out).not.toContain(TESTS);
    expect(out.filter((f) => f.startsWith(`${CRATE}/`)).sort()).toEqual([...NON_TEST].sort());
    expect(testOnlyChange(git, 'HEAD', [TESTS, `${CRATE}/src/tests/email/passkeys.rs`, FIXTURE], () => out, root)).toEqual({ testOnly: true, why: null });
    // Twice the others' limit: the first check into the empty target folder, so cargo compiles every dependency, for both
    // runs (128 to 132 s on GitHub's runner, 2026-12-22). One process start: nothing here to split.
  }, 480_000);

  it.each([
    ['a \\u{…} char longer than 8 characters', "const _A: char = '\\u{0_0_0_0_4_1}';\nmod tests;\n"],
    ['a lifetime right before a string', "fn _f() -> &'static str {\n    'r: loop {\n        break 'r\"/*\";\n    }\n}\nmod tests;\n"],
    ['an attribute built by a macro', 'macro_rules! m {\n    ($($a:tt)*) => {\n        #[$($a)*]\n        mod hidden;\n    };\n}\nm!(path = "tests.rs");\n'],
  ])('refused, because rustc reads src/tests.rs: %s (PR 476 second review)', async (why, add) => {
    const { reads, v } = await verdict(why.replace(/\W+/gu, '-'), add, [TESTS]);
    expect(reads).toContain(TESTS);
    expect(v).toEqual({ testOnly: false, why: `the non-test wasm build reads ${TESTS} (rustc's dep-info), so it is not test-only` });
  }, 240_000);

  it.each([
    ['#[cfg(near)] #[path] to a listed file', '#[cfg(near)]\n#[path = "tests/zz.rs"]\nmod z;\n', ZZ],
    ['#[cfg(near)] include_str! of a listed fixture', '#[cfg(near)]\nconst _F: &str = include_str!("test_fixture.json");\n', FIXTURE],
    ['#[cfg(not(near))] #[path] to a listed file (the plain run)', '#[cfg(not(near))]\n#[path = "tests/zz.rs"]\nmod z;\n', ZZ],
  ])('refused, because the build with cargo-near\'s flags (or without) reads it: %s (PR 476 third review)', async (why, add, file) => {
    const { reads, v } = await verdict(why.replace(/\W+/gu, '-'), add, [file], STANDIN);
    expect(reads).toContain(file);
    expect(v).toEqual({ testOnly: false, why: `the non-test wasm build reads ${file} (rustc's dep-info), so it is not test-only` });
  }, 240_000);

  it('a file changed with its old mtime after a warm run: rustc reads the crate again, so the new #[path] is seen (PR 476 fourth review)', async () => {
    const root = copy('mtime', (l) => l, STANDIN);
    const first = await readsIn(root);
    expect(first).not.toContain(ZZ);
    const libRs = join(root, CRATE, 'src/lib.rs');
    const { atime, mtime } = statSync(libRs);
    writeFileSync(libRs, `${readFileSync(libRs, 'utf8')}\n#[path = "tests/zz.rs"]\nmod z;\n`);
    utimesSync(libRs, atime, mtime);
    const second = await readsIn(root);
    expect(second).toContain(ZZ);
    expect(testOnlyChange(git, 'HEAD', [ZZ], () => second, root).testOnly).toBe(false);
  }, 240_000);

  it.each([
    ['#[path = "tests/ZZ.rs"]', '#[path = "tests/ZZ.rs"]\nmod z;\n', ZZ],
    ['include_bytes!("TEST_FIXTURE.JSON")', 'const _F: &[u8] = include_bytes!("TEST_FIXTURE.JSON");\n', FIXTURE],
  ])('refused, another spelling of a listed file (a case-insensitive file system reads it; a case-sensitive one fails the check): %s', async (why, add, file) => {
    const { reads, v } = await verdict(why.replace(/\W+/gu, '-'), add, [file], STANDIN);
    expect(v.testOnly).toBe(false);
    if (typeof reads === 'string') expect(v.why).toBe(reads);
    else expect(v.why).toBe(`the non-test wasm build reads ${file} (rustc's dep-info), so it is not test-only`);
  }, 240_000);
});
const lib = (out: string[]) => out.includes(`${CRATE}/src/lib.rs`);
const run = promisify(execFile);
const SCRIPTS = join(repoRoot, 'scripts');
const CHILD = join(SCRIPTS, 'test/sources-read-child.ts');

describe('cargo itself missing', () => {
  it('cargo not on PATH: refused, naming the step-by-step deploy (real spawn)', () => {
    const out = sourcesRead({ env: { PATH: '/nonexistent' } });
    expect(out).toMatch(/^the non-test cargo check \(the contract build's RUSTFLAGS "-C link-arg=-s --cfg near"\) that shows which files the wasm build reads could not run \(cargo: .*ENOENT.*\): the step-by-step deploy \(deploy:prepare, deploy:migrate, deploy:env\) still works$/u);
  });
});

describe('the dep-info check is what CHECK_ARGS says', () => {
  it('the lib, wasm32, release, locked: the target `cargo near build` makes', () => {
    expect(CHECK_ARGS).toEqual(['check', '--lib', '--release', '--target', 'wasm32-unknown-unknown', '--locked', '--message-format=json']);
  });
});
