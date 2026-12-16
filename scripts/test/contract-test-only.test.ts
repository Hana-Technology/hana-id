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
import { CARGO_ALLOWED, CONTRACT_TEST_MODULES, CONTRACT_TEST_ONLY_DIRS, CONTRACT_TEST_ONLY_FILES, type CrateFile, cargoConfigProblem, cargoProblem, crateFilesAt, isTestOnlyPath, stripRust, testOnlyChange, testOnlyProblem } from '../lib/contract-test-only.ts';

const CRATE = 'contracts/hana-signer';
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

describe('testOnlyProblem: each way a listed file could reach the wasm fails the proof', () => {
  const base = head;
  const lib = (f: CrateFile[]) => text(f, 'src/lib.rs');
  /** The proof with src/lib.rs's `#[cfg(test)]\nmod tests;` replaced by `decl`. */
  const withTests = (decl: string) => {
    const f = base();
    return testOnlyProblem(edit(f, 'src/lib.rs', { text: lib(f).replace('#[cfg(test)]\nmod tests;', decl) }));
  };
  /** The proof with `code` added to the end of src/oidc.rs (a file off the list). */
  const inOidc = (code: string) => {
    const f = base();
    return testOnlyProblem(edit(f, 'src/oidc.rs', { text: `${text(f, 'src/oidc.rs')}\n${code}\n` }));
  };
  const named = (name: string) => `other than as "#[cfg(test)] mod ${name};" at its top level, right after the previous item`;

  it('allowed: the declaration as it is, on one line, split over lines, or as a raw identifier', () => {
    expect(withTests('#[cfg(test)]\nmod tests;')).toBeNull();
    expect(withTests('#[cfg(test)] mod tests;')).toBeNull();
    expect(withTests('#[cfg(test)]\nmod\ntests\n;')).toBeNull();
    expect(withTests('#[cfg(test)]\n// the tests\nmod /* here */ r#tests;')).toBeNull();
  });

  it.each([
    ['no attribute', 'mod tests;'],
    ['another cfg on the same line', '#[cfg(any(test, feature = "x"))] mod tests;'],
    ['cfg(not(test))', '#[cfg(not(test))]\nmod tests;'],
    ['cfg(test) with spaces', '#[cfg( test )]\nmod tests;'],
    ['another attribute between', '#[cfg(test)]\n#[allow(dead_code)]\nmod tests;'],
    ['another attribute before', '#[my_macro]\n#[cfg(test)]\nmod tests;'],
    ['after an item on the same line', 'const A: u8 = 0; mod tests;'],
    ['split over lines, no attribute', 'mod\ntests;'],
    ['a raw identifier, no attribute', 'mod r#tests;'],
    ['after a block comment', '/* #[cfg(test)] */ mod tests;'],
    ['after a line comment holding the attribute', '// #[cfg(test)]\nmod tests;'],
    ['after a string holding the attribute', 'const S: &str = "#[cfg(test)]"; mod tests;'],
    ['an inline module', '#[cfg(test)]\nmod tests {\n    mod email;\n}'],
    ['pub', '#[cfg(test)]\npub mod tests;'],
    ['inside a macro that could drop the attribute', 'strip! {\n    #[cfg(test)]\n    mod tests;\n}'],
    ['after a raw string ending the "comment" a stripper might see', 'const S: &str = r#"/*"#; mod tests; // */'],
  ])('refused: %s', (_why, decl) => expect(withTests(decl)).toContain(named('tests')));

  it('refused: the names anywhere else, macro-made modules included, in any file off the list', () => {
    expect(inOidc('m!(tests);')).toContain(named('tests'));
    expect(inOidc('m! { test_rsa }')).toContain(named('test_rsa'));
    expect(inOidc('use crate::tests as t;')).toContain(named('tests'));
    expect(inOidc('pub(crate) mod test_rsa;')).toContain('src/oidc.rs names test_rsa');
    expect(inOidc('#[cfg(test)]\nmod tests;')).toBeNull(); // src/oidc/tests.rs: not on the list, and under cfg(test)
    // A name in a comment or a string is not code.
    expect(inOidc('// mod tests;\nconst S: &str = "mod tests; include_str!(x)";\nconst C: char = \'"\';')).toBeNull();
  });

  it.each([
    ['include!', 'include!("tests/email.rs");'],
    ['include_str!', 'const F: &str = include_str!("test_fixture.json");'],
    ['include_bytes!', 'const F: &[u8] = include_bytes!("x");'],
    ['include_dir!', 'static D: Dir = include_dir!("src/tests");'],
    ['a path to it', 'const F: &str = core::include_str!("x");'],
    ['spaces before the !', 'const F: &str = include_str !("x");'],
    ['a name for it', 'use core::include_str as inc;'],
  ])('refused: %s', (_why, code) => expect(inOidc(code)).toContain('(an include macro, or a name for one)'));

  it.each([
    ['#[path]', '#[path = "tests/email.rs"]\nmod x;'],
    ['a comment inside', '#[/**/path = "tests.rs"]\nmod x;'],
    ['spaces', '# [ path = "tests.rs" ]\nmod x;'],
    ['in cfg_attr', '#[cfg_attr(feature = "x", path = "tests.rs")]\nmod y;'],
    ['an inner one', '#![path = "x"]'],
  ])('refused: an attribute naming path, %s', (_why, code) => expect(inOidc(code)).toContain('has an attribute naming path'));

  it('refused: a comment or literal that does not end, unbalanced brackets', () => {
    expect(inOidc('/* open')).toContain("doesn't end");
    expect(inOidc('const S: &str = "open')).toContain("doesn't end");
    expect(inOidc('fn f() {')).toContain("don't balance");
  });

  it('inside the list, paths and includes are fine (those files compile under test only)', () => {
    expect(testOnlyProblem(edit(base(), 'src/tests/new.rs', { text: '#[path = "x.rs"]\nmod x;\nconst F: &str = include_str!("y");\n' }))).toBeNull();
  });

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

  it('a symlink or a submodule anywhere in the crate; a file outside the list unread', () => {
    const f = base();
    expect(testOnlyProblem(edit(f, 'src/oidc.rs', { mode: '120000', text: null }))).toContain('src/oidc.rs is a symlink');
    expect(testOnlyProblem(edit(f, 'src/tests/email.rs', { mode: '120000', text: null }))).toContain('is a symlink');
    expect(testOnlyProblem(edit(f, 'vendor', { mode: '160000', text: null }))).toContain('vendor is a submodule');
    expect(testOnlyProblem(edit(f, 'src/oidc.rs', { text: null }))).toContain('src/oidc.rs could not be read');
  });
});

describe('the allowlists match the crate today', () => {
  it("Cargo.toml's tables, keys and dependencies are all allowed, and each allowed dependency is used", () => {
    const t = readFileSync(join(repoRoot, CRATE, 'Cargo.toml'), 'utf8');
    expect(cargoProblem(t)).toBeNull();
    const shape = CARGO_ALLOWED as { keys: Record<string, { keys: Record<string, unknown> }> };
    for (const table of ['dependencies', 'dev-dependencies']) for (const name of Object.keys(shape.keys[table]!.keys)) expect(t, `${table} ${name}`).toMatch(new RegExp(`^${name} = `, 'mu'));
  });

  it('.cargo/config.toml is exactly the allowed one', () => {
    expect(cargoConfigProblem(readFileSync(join(repoRoot, CRATE, '.cargo/config.toml'), 'utf8'))).toBeNull();
  });

  it('stripRust keeps code and takes out comments and literals', () => {
    // Nested block comments, a line comment, an escaped quote, a raw string, char literals (one a quote), a lifetime.
    expect(stripRust('a /* b /* c */ d */ e // f\ng "h\\"i" r#"j"# \'k\' \'l b\'"\' x')).toBe('a   e  \ng "" "" \' \' \'l b\' \' x');
    expect(stripRust('const S: &str = r#"/*"#; mod tests; // */')).toBe('const S: &str = ""; mod tests;  ');
    expect(stripRust('fn f<\'a>(x: &\'a str) {}')).toBe('fn f<\'a>(x: &\'a str) {}');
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
