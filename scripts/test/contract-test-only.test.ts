// deploy:all's test-only rule (contract-test-only.ts): which changes under contracts/hana-signer can't change the
// deployed contract. What is checked: the list is explicit and matches the crate as it is (each listed file exists,
// lib.rs's #[cfg(test)] modules are exactly the listed ones, the crate at HEAD proves the list); only listed paths
// count as test-only (src, Cargo.toml, Cargo.lock, build.rs, the toolchain, .cargo and scripts never do); and the proof
// fails, so the change counts again, on each way a listed file could reach the wasm.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { gitIn } from '../verify-stamp.mjs';
import { CONTRACT_TEST_MODULES, CONTRACT_TEST_ONLY_DIRS, CONTRACT_TEST_ONLY_FILES, type CrateFile, crateFilesAt, isTestOnlyPath, testOnlyChange, testOnlyProblem } from '../lib/contract-test-only.ts';

const CRATE = 'contracts/hana-signer';
const git = gitIn(repoRoot);
/** The crate as committed at HEAD. */
const head = (): CrateFile[] => {
  const files = crateFilesAt(git, 'HEAD');
  if (typeof files === 'string') throw new Error(files);
  return files;
};
const edit = (files: CrateFile[], rel: string, change: Partial<CrateFile> | null): CrateFile[] => {
  const rest = files.filter((f) => f.rel !== rel);
  if (change === null) return rest;
  const was = files.find((f) => f.rel === rel);
  return [...rest, { rel, mode: '100644', text: '', ...was, ...change }];
};
const text = (files: CrateFile[], rel: string): string => files.find((f) => f.rel === rel)!.text!;

describe('the test-only list', () => {
  it('names only files that exist in the crate, and folders', () => {
    for (const f of CONTRACT_TEST_ONLY_FILES) expect(readFileSync(join(repoRoot, CRATE, f), 'utf8').length, f).toBeGreaterThan(0);
    for (const d of CONTRACT_TEST_ONLY_DIRS) expect(d.endsWith('/'), d).toBe(true);
  });

  it("lib.rs's #[cfg(test)] modules are exactly the listed ones (a new one is a choice to make here)", () => {
    const lib = text(head(), 'src/lib.rs');
    const cfgMods = [...lib.matchAll(/#\[cfg\(test\)\]\s*\n\s*mod\s+(\w+)\s*;/gu)].map((m) => m[1]);
    expect(cfgMods.sort()).toEqual([...CONTRACT_TEST_MODULES].sort());
  });

  it('each listed fixture is read by a test-only file only', () => {
    const files = head();
    for (const f of CONTRACT_TEST_ONLY_FILES.filter((x) => x.endsWith('.json'))) {
      const name = f.split('/').at(-1)!;
      const readers = files.filter((x) => x.rel.endsWith('.rs') && readFileSync(join(repoRoot, CRATE, x.rel), 'utf8').includes(name)).map((x) => x.rel);
      expect(readers.length, name).toBeGreaterThan(0);
      for (const r of readers) expect(isTestOnlyPath(`${CRATE}/${r}`), `${name} read by ${r}`).toBe(true);
    }
  });

  it('the crate at HEAD proves the list', () => {
    expect(testOnlyProblem(head())).toBeNull();
    expect(testOnlyChange(git, 'HEAD', [`${CRATE}/src/tests/email/passkeys.rs`])).toEqual({ testOnly: true, why: null });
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

describe('testOnlyProblem: each way a listed file could reach the wasm', () => {
  const base = head;
  const lib = (f: CrateFile[]) => text(f, 'src/lib.rs');

  it('mod tests or mod test_rsa not right under #[cfg(test)]', () => {
    const f = base();
    expect(testOnlyProblem(edit(f, 'src/lib.rs', { text: lib(f).replace('#[cfg(test)]\nmod tests;', 'mod tests;') }))).toContain('declares mod tests');
    expect(testOnlyProblem(edit(f, 'src/lib.rs', { text: lib(f).replace('#[cfg(test)]\nmod test_rsa;', '#[cfg(not(test))]\nmod test_rsa;') }))).toContain('declares mod test_rsa');
    expect(testOnlyProblem(edit(f, 'src/lib.rs', { text: lib(f).replace('#[cfg(test)]\nmod tests;', '#[cfg(test)]\n#[allow(dead_code)]\nmod tests;') }))).toContain('declares mod tests');
    expect(testOnlyProblem(edit(f, 'src/lib.rs', { text: `${lib(f)}\npub mod tests {\n    mod email;\n}\n` }))).toContain('declares mod tests');
    // In any file outside the list, not only lib.rs.
    expect(testOnlyProblem(edit(f, 'src/oidc.rs', { text: `${text(f, 'src/oidc.rs')}\npub(crate) mod test_rsa;\n` }))).toContain('src/oidc.rs declares mod test_rsa');
  });

  it('a #[path] attribute or an include macro outside the list', () => {
    const f = base();
    expect(testOnlyProblem(edit(f, 'src/oidc.rs', { text: `#[path = "tests/email.rs"]\nmod x;\n${text(f, 'src/oidc.rs')}` }))).toContain('#[path]');
    expect(testOnlyProblem(edit(f, 'src/oidc.rs', { text: `#[cfg_attr(feature = "x", path = "tests.rs")]\nmod y;\n${text(f, 'src/oidc.rs')}` }))).toContain('#[path]');
    expect(testOnlyProblem(edit(f, 'src/oidc.rs', { text: `const F: &str = include_str!("test_fixture.json");\n${text(f, 'src/oidc.rs')}` }))).toContain('include macro');
    expect(testOnlyProblem(edit(f, 'src/oidc.rs', { text: `const F: &[u8] = include_bytes!("x");\n${text(f, 'src/oidc.rs')}` }))).toContain('include macro');
    expect(testOnlyProblem(edit(f, 'src/new.rs', { text: 'include!("tests/email.rs");\n' }))).toContain('src/new.rs uses an include macro');
    // Inside the list, both are fine: those files compile under test only.
    expect(testOnlyProblem(edit(f, 'src/tests/new.rs', { text: '#[path = "x.rs"]\nmod x;\nconst F: &str = include_str!("y");\n' }))).toBeNull();
  });

  it('a build script, or Cargo.toml naming a path or a build script', () => {
    const f = base();
    expect(testOnlyProblem(edit(f, 'build.rs', { text: 'fn main() {}\n' }))).toContain('build.rs exists');
    const cargo = text(f, 'Cargo.toml');
    expect(testOnlyProblem(edit(f, 'Cargo.toml', { text: cargo.replace('[package]\n', '[package]\nbuild = "src/tests.rs"\n') }))).toContain('path or build key');
    expect(testOnlyProblem(edit(f, 'Cargo.toml', { text: cargo.replace('[lib]\n', '[lib]\npath = "src/tests.rs"\n') }))).toContain('path or build key');
    expect(testOnlyProblem(edit(f, 'Cargo.toml', { text: `${cargo}\n[dependencies.x]\nversion = "1"\npath = "tests/x"\n` }))).toContain('path or build key');
    expect(testOnlyProblem(edit(f, 'Cargo.toml', null))).toContain('Cargo.toml could not be read');
  });

  it(".cargo/config.toml setting rustflags or a cfg", () => {
    const f = base();
    expect(testOnlyProblem(edit(f, '.cargo/config.toml', { text: '[build]\nrustflags = ["--cfg", "test"]\n' }))).toContain('rustflags or a cfg');
    expect(testOnlyProblem(edit(f, '.cargo/config.toml', { text: '[target.wasm32-unknown-unknown]\nrustflags = ["-C", "x"]\n' }))).toContain('rustflags or a cfg');
  });

  it('a symlink or a submodule anywhere in the crate; a file outside the list unread', () => {
    const f = base();
    expect(testOnlyProblem(edit(f, 'src/oidc.rs', { mode: '120000', text: null }))).toContain('src/oidc.rs is a symlink');
    expect(testOnlyProblem(edit(f, 'src/tests/email.rs', { mode: '120000', text: null }))).toContain('is a symlink');
    expect(testOnlyProblem(edit(f, 'vendor', { mode: '160000', text: null }))).toContain('vendor is a submodule');
    expect(testOnlyProblem(edit(f, 'src/oidc.rs', { text: null }))).toContain('src/oidc.rs could not be read');
  });
});

describe('testOnlyChange', () => {
  it('a listed change passes only with the proof; any unlisted file makes it a contract change (no why: the old message)', () => {
    expect(testOnlyChange(git, 'HEAD', [`${CRATE}/src/tests/email/passkeys.rs`, `${CRATE}/src/test_fixture.json`]).testOnly).toBe(true);
    for (const other of ['src/lib.rs', 'Cargo.toml', 'Cargo.lock', 'build.rs', 'rust-toolchain.toml']) {
      expect(testOnlyChange(git, 'HEAD', [`${CRATE}/src/tests/email/passkeys.rs`, `${CRATE}/${other}`]), other).toEqual({ testOnly: false, why: null });
    }
    expect(testOnlyChange(git, 'HEAD', [])).toEqual({ testOnly: false, why: null });
  });

  it("git failing to list or read the crate: not test-only, with why", () => {
    const failing = (fail: string) => (args: string[]) => (args[0] === fail ? { status: 128, stdout: '' } : git(args));
    expect(testOnlyChange(failing('ls-tree'), 'HEAD', [`${CRATE}/src/tests.rs`])).toEqual({ testOnly: false, why: `git could not list ${CRATE} at HEAD` });
    expect(testOnlyChange(failing('show'), 'HEAD', [`${CRATE}/src/tests.rs`]).why).toMatch(/^git could not read contracts\/hana-signer\/.+ at HEAD$/u);
    expect(testOnlyChange(() => ({ status: 0, stdout: '' }), 'HEAD', [`${CRATE}/src/tests.rs`]).why).toBe(`${CRATE} is empty at HEAD`);
    expect(testOnlyChange(() => ({ status: 0, stdout: 'garbage\n' }), 'HEAD', [`${CRATE}/src/tests.rs`]).why).toContain("in a form this check doesn't read");
  });

  it('reads only what the proof looks into (no test file is read)', () => {
    const shown: string[] = [];
    const spy = (args: string[]) => {
      if (args[0] === 'show') shown.push(args[1]!);
      return git(args);
    };
    expect(testOnlyChange(spy, 'HEAD', [`${CRATE}/src/tests.rs`]).testOnly).toBe(true);
    expect(shown).toContain(`HEAD:${CRATE}/src/lib.rs`);
    expect(shown).toContain(`HEAD:${CRATE}/Cargo.toml`);
    expect(shown.filter((s) => isTestOnlyPath(s.slice('HEAD:'.length)))).toEqual([]);
  });
});
