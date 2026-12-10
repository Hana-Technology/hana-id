// The list of hana-signer's refusal texts the API holds (src/passkey/signer-panics.ts, D972) is the one its source
// gives today. A contract change that adds, removes or rewords a refusal fails here until the list is regenerated
// (`tsx scripts/signer-panics.ts --write`). The passkey check's own refusals (`Refusal::message`) are NOT in this
// list: they are what `isPasskeyVerifierMismatch` counts (src/passkey/verifier-panics.ts, its own generator and test).
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { repoRoot } from '@hana-id/env';
import { afterEach, describe, expect, it } from 'vitest';
import { SIGNER_PANICS_BEFORE_PASSKEYS } from '../../src/passkey/signer-panics.ts';
import { passkeyVerifierPanicTexts } from '../passkey-verifier-panics.ts';
import { assertMessages, signerPanicTexts, signerPanicsFile, signerSources, withoutTestItems } from '../signer-panics.ts';

describe('the signer’s refusal texts held by the API', () => {
  it('are current with the contract’s source', () => {
    const texts = signerPanicTexts(repoRoot);
    expect([...SIGNER_PANICS_BEFORE_PASSKEYS]).toEqual(texts);
    expect(readFileSync(join(repoRoot, 'apps/api/src/passkey/signer-panics.ts'), 'utf8')).toBe(signerPanicsFile(texts));
  });

  it('hold the refusals a login can meet that are not about a proof, and none of the passkey check’s own', () => {
    const texts = signerPanicTexts(repoRoot);
    for (const t of ['JWT must have three parts', 'Invalid token signature', 'Malformed JWT claims', 'Session expiry must be within 7 days', 'Session key already in use', 'Token is for an unregistered app', 'Client is not in this scope', 'Sign-in method link is pending', 'Account is full']) expect(texts).toContain(t);
    for (const t of passkeyVerifierPanicTexts(repoRoot)) expect(texts, t).not.toContain(t);
    for (const t of texts) expect(t.length >= 10 && t.includes(' ') && !t.includes('{'), t).toBe(true);
  });
});

// docs/passkey-spec.md "To confirm" 29 (2026-12-09): the scan stopped at each file's first `#[cfg(test)]`, which in
// lib.rs is the `mod test_rsa;` declaration near its top, so every refusal written in lib.rs's body was missing.
describe('the scan reads all of the contract’s non-test code', () => {
  const src = join(repoRoot, 'contracts/hana-signer/src');
  /** The test modules' own files (lib.rs declares `#[cfg(test)] mod test_rsa;` and `mod tests;`). */
  const TEST_FILES = /^(?:test_rsa\.rs|tests\.rs|tests\/.*)$/u;
  /** Rust files under src, relative to it. */
  const rustFiles = (): string[] =>
    readdirSync(src, { withFileTypes: true, recursive: true })
      .filter((e) => e.isFile() && e.name.endsWith('.rs'))
      .map((e) => relative(src, join(e.parentPath, e.name)))
      .sort();

  /**
   * A second reading that does not share the scanner's way of finding test code: line by line, as rustfmt lays the
   * contract out. A `#[cfg(test)]` line must be followed by `mod name;` (that line is dropped) or `mod name {` (lines
   * are dropped up to the `}` at the same indent); anything else fails here, so this reading cannot quietly drift.
   */
  function nonTestByLines(source: string, file: string): string {
    const lines = source.split('\n');
    const kept: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.trim() !== '#[cfg(test)]') {
        kept.push(line);
        continue;
      }
      const indent = line.slice(0, line.indexOf('#'));
      const next = lines[i + 1] ?? '';
      if (new RegExp(`^${indent}(?:pub(?:\\([a-z]+\\))? )?mod \\w+;$`, 'u').test(next)) {
        i += 1;
      } else if (new RegExp(`^${indent}(?:pub(?:\\([a-z]+\\))? )?mod \\w+ \\{$`, 'u').test(next)) {
        let end = i + 2;
        while (end < lines.length && lines[end] !== `${indent}}`) end++;
        expect(end, `${file}: the test module after line ${i + 1} has no closing brace`).toBeLessThan(lines.length);
        i = end;
      } else {
        expect.fail(`${file}:${i + 1}: a #[cfg(test)] item this test cannot read: ${next}`);
      }
    }
    return kept.join('\n');
  }

  it('reads every .rs file but the test modules’ files', () => {
    const read = signerSources(repoRoot)
      .map((s) => s.file)
      .sort();
    expect(read).toContain('lib.rs');
    expect(read).toEqual(rustFiles().filter((f) => !TEST_FILES.test(f)));
  });

  /**
   * A second way of FINDING texts too, sharing nothing with the scanner's patterns: on each line that names a refusal
   * (panic, assert, require, expect, `Err(`, ok_or, map_err), every string literal, cut at its first `{` as the list
   * is, that the list's own rule keeps (10 characters or more, a space). Comment lines are skipped.
   */
  function textsByLines(code: string): string[] {
    const out: string[] = [];
    for (const line of code.split('\n')) {
      if (/^\s*\/\//u.test(line) || !/panic|assert|require|expect|Err\(|ok_or|map_err/u.test(line)) continue;
      for (const m of line.matchAll(/"((?:[^"\\]|\\.)*)"/gu)) {
        const t = m[1]!.replace(/\\(["\\'])/gu, '$1').split('{')[0]!.trim();
        if (t.length >= 10 && t.includes(' ')) out.push(t);
      }
    }
    return out;
  }
  /** Texts the line reading finds in non-test code that are not refusals, each with why. */
  const NOT_REFUSALS: Record<string, string> = {
    // sessions.rs, StoredSession's borsh reader: a `borsh::io::Error` for a stored record, never a panic text.
    'truncated session record': 'a borsh io::Error from deserialising a stored session, not a refusal',
  };

  it('finds every refusal in non-test code, lib.rs’s body included, and none that only test code has', () => {
    const listed = new Set(SIGNER_PANICS_BEFORE_PASSKEYS);
    const nonTest = new Set<string>();
    const inTests = new Set<string>();
    for (const file of rustFiles()) {
      const source = readFileSync(join(src, file), 'utf8');
      const kept = TEST_FILES.test(file) ? [] : textsByLines(nonTestByLines(source, file));
      for (const t of kept) nonTest.add(t);
      for (const t of textsByLines(source)) if (!kept.includes(t)) inTests.add(t);
    }
    const testOnly = [...inTests].filter((t) => !nonTest.has(t));
    expect([...nonTest].filter((t) => !listed.has(t) && !NOT_REFUSALS[t]), 'texts in non-test code missing from the list').toEqual([]);
    expect(Object.keys(NOT_REFUSALS).filter((t) => !nonTest.has(t) || listed.has(t)), 'stale NOT_REFUSALS entries').toEqual([]);
    expect([...listed].filter((t) => !nonTest.has(t)), 'listed texts the line reading does not find').toEqual([]);
    // Test code has refusal-shaped texts of its own (tests.rs, registry.rs's `mod unit`); they stay out.
    expect(testOnly.length).toBeGreaterThan(0);
    expect(testOnly.filter((t) => listed.has(t))).toEqual([]);
    // The texts the first scan missed: written in lib.rs after its `#[cfg(test)] mod test_rsa;`, and one whose
    // assert! condition holds a `;` (fingerprints.rs, `e.entry != [0u8; 32]`).
    for (const t of ['Invalid aud', 'Only the owner can do this', 'Too many sponsors', 'Too many shared clients', 'Duplicate shared client', 'Too many console audiences', 'Duplicate console audience', "Attached deposit doesn't cover storage: need", "An entry can't be all zeros"]) {
      expect(listed.has(t), t).toBe(true);
    }
  });
});

describe('the scanner on fixtures', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  /** A repo root whose contracts/hana-signer/src holds these files. */
  function crate(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'hana-signer-panics-'));
    dirs.push(root);
    for (const [name, body] of Object.entries(files)) {
      const path = join(root, 'contracts/hana-signer/src', name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    }
    return root;
  }

  const LIB = `//! A crate. Comments may say #[cfg(test)] and "quotes" without effect.
mod plain;
mod nested;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod test_rsa;

#[cfg_attr(not(test), allow(dead_code))]
pub fn first<'a>(x: &'a str) {
    assert!(x.len() > 1, "Refusal after the test module declarations");
}

#[cfg(test)]
mod unit {
    use super::*;
    // A } in a comment, /* and a { in a block comment */
    fn g() {
        let s = "a } in a string";
        let r = r#"a raw "}" string"#;
        let c = '}';
        let b = b'{';
        env::panic_str("Refusal inside a test block");
    }
}

pub fn second() {
    require!(y, "Refusal after the test block");
    assert!(e.entry != [0u8; 32], "Refusal whose condition holds a semicolon");
    assert!(s == "a, b" && f(|a, b| a < b), "Refusal after a string with a comma: {}", s);
    // assert!(x, "Refusal in a comment");
}

#[cfg(test)]
#[allow(dead_code)]
fn helper() {
    panic!("Refusal in a test function");
}

#[cfg(test)]
use std::collections::{BTreeMap, HashMap};

impl X {
    #[cfg(test)]
    pub fn only_in_tests(&self) {
        self.x.expect("Refusal in a test method");
    }
    pub fn real(&self) -> Result<(), String> {
        Err("Refusal in a real method".into())
    }
}
`;

  it('cuts only the test items: refusals after a #[cfg(test)] module declaration and block are found, those inside test code are not', () => {
    const root = crate({
      'lib.rs': LIB,
      'plain.rs': 'pub fn p() { x.ok_or("Refusal in a declared module") }\n',
      'nested/mod.rs': 'mod deeper;\npub fn n() { panic!("Refusal in a mod.rs module") }\n',
      'nested/deeper.rs': 'pub fn d() { x.unwrap_or_else(|| env::panic_str(&format!("Refusal two levels down: {}", y))) }\n',
      'tests.rs': 'mod more;\n#[test]\nfn t() { panic!("Refusal in the test file"); }\n',
      'tests/more.rs': 'fn m() { panic!("Refusal in a module of the test file"); }\n',
      'test_rsa.rs': 'pub fn k() { panic!("Refusal in the RSA test helper"); }\n',
      'stray.rs': 'pub fn s() { panic!("Refusal in a file no module declares"); }\n',
    });
    expect(signerSources(root).map((s) => s.file)).toEqual(['lib.rs', 'plain.rs', 'nested/mod.rs', 'nested/deeper.rs']);
    expect(signerPanicTexts(root)).toEqual([
      'Refusal after a string with a comma:',
      'Refusal after the test block',
      'Refusal after the test module declarations',
      'Refusal in a declared module',
      'Refusal in a mod.rs module',
      'Refusal in a real method',
      'Refusal two levels down:',
      'Refusal whose condition holds a semicolon',
    ]);
  });

  it('takes an assert!’s message with the lexer: after the condition, whatever the condition holds', () => {
    expect(assertMessages('assert!(x != [0u8; 32], "A");')).toEqual(['A']);
    expect(assertMessages('assert!(a == "x, y", "B {} {}", "c", d);')).toEqual(['B {} {}']);
    expect(assertMessages('require!(m.get(&(a, b)).is_none(), "C");\nassert!(ok);')).toEqual(['C']);
    expect(assertMessages('assert!(x, MESSAGE); debug_assert!(y, "D"); my_assert!(z, "E");')).toEqual([]);
    expect(assertMessages('// assert!(x, "F");\nlet s = "assert!(x, \\"G\\")";')).toEqual([]);
  });

  it('keeps what lies around a cut item and leaves the rest of the source as it was', () => {
    const out = withoutTestItems(LIB);
    for (const kept of ['mod plain;', 'mod nested;', 'pub fn first', 'pub fn second', 'impl X {', 'pub fn real', '//! A crate. Comments may say #[cfg(test)]']) expect(out).toContain(kept);
    for (const cut of ['mod tests;', 'mod test_rsa;', 'mod unit', 'fn helper', 'only_in_tests', 'BTreeMap']) expect(out).not.toContain(cut);
    expect(withoutTestItems('fn a() {}\n')).toBe('fn a() {}\n');
  });

  it('throws on a cfg it does not know, a #[path] module, a module with no file or two, and a test item with no end', () => {
    for (const other of ['#[cfg(not(test))]\nfn a() {}', '#[cfg(feature = "x")]\nfn a() {}', '#[cfg(all(test, unix))]\nmod t;', 'fn a() { if cfg!(test) {} }', '#[cfg_attr(unix, cfg(test))]\nfn a() {}', '#[cfg( test )]\nmod t;']) {
      expect(() => withoutTestItems(other), other).toThrow(/cfg this scan does not know/u);
    }
    expect(() => withoutTestItems('#[cfg_attr(not(test), allow(dead_code))]\nfn a() {}')).not.toThrow();
    expect(() => withoutTestItems('#[cfg(test)]\nfn a(')).toThrow(/unclosed/u);
    expect(() => withoutTestItems('mod m {\n    #[cfg(test)]\n}\n')).toThrow(/has no end/u);
    // On a match arm or a struct literal's field the item's end is not a `;` or a block: thrown, never cut past.
    expect(() => withoutTestItems('fn a(x: u8) {\n    match x {\n        #[cfg(test)]\n        1 => panic!("T"),\n        _ => {}\n    }\n}\n')).toThrow(/not an item/u);
    expect(() => withoutTestItems('fn a() -> S {\n    S {\n        #[cfg(test)]\n        a: 1,\n        b: f("Real code after the field"),\n    }\n}\n')).toThrow(/not an item/u);
    expect(() => withoutTestItems('#[cfg_attr(unix, path = "x.rs")]\nmod a;\n')).toThrow(/cfg this scan does not know/u);
    expect(() => signerSources(crate({ 'lib.rs': '#[path = "other.rs"]\nmod a;\n', 'other.rs': '' }))).toThrow(/#\[path\]/u);
    expect(() => signerSources(crate({ 'lib.rs': 'mod missing;\n' }))).toThrow(/module missing .* has 0 files/u);
    expect(() => signerSources(crate({ 'lib.rs': 'mod both;\n', 'both.rs': '', 'both/mod.rs': '' }))).toThrow(/has 2 files/u);
  });
});
