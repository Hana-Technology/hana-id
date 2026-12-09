// The refusal texts hana-signer can give today, read from its source (contracts/hana-signer/src, test code left out),
// for apps/api/src/passkey/signer-panics.ts (D972). The contract has no passkey check yet, so none of these is a
// verdict on a passkey proof: the API never counts one as a "verifier mismatch" (passkey/limits.ts).
//
//   corepack pnpm --filter @hana-id/api exec tsx scripts/signer-panics.ts --write
//
// A test (scripts/test/signer-panics.test.ts) fails while the committed list differs from the source.
//
// Which code is read (2026-12-09, docs/passkey-spec.md "To confirm" 29): the files of the contract's module tree,
// from `lib.rs` through every `mod name;` that is not test code, and in each only the code compiled outside tests.
// Each item marked `#[cfg(test)]` is left out on its own (a `mod tests;` declaration, whose file is then never read,
// or an inline `mod unit { … }`, a `fn`, an `impl` …) and the code after it is read. Until then the scan stopped at
// a file's first `#[cfg(test)]`, which in lib.rs is the `mod test_rsa;` near its top, so lib.rs's own refusals were
// missed. Any other `cfg` makes the script throw rather than guess, and so do a `#[path]` module (or a `cfg_attr`
// that adds one), a declared module with no file (or two), and a `#[cfg(test)]` on a match arm or a field. An
// `assert!` / `require!` message is taken with the same lexer, so a condition holding a `;` (`[0u8; 32]`) is read.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

/** A text shorter than this, or without a space, is not kept: matched as a substring it could hit anything. */
const MIN_LENGTH = 10;

// The message of `env::panic_str(…)`, `panic!(…)` and `.expect(…)`. The message of `assert!` / `require!` is taken
// with the lexer instead (assertMessages): their condition can hold anything, `[0u8; 32]` included.
const PANIC = /(?:panic_str\(\s*&?(?:format!\(\s*)?|panic!\(\s*|expect\(\s*)"((?:[^"\\]|\\.)*)"\s*[,)]/gsu;
// The texts of a `Result`'s error that end in `env::panic_str(&err)` (the token checks in oidc.rs and self_issued.rs
// return them: "JWT must have three parts", "Invalid token signature"): `Err("…")`, `Err(format!("…"`,
// `.map_err(|_| "…")`, `.ok_or("…")`, `.ok_or_else(|| "…")`, with or without `.into()` / `.to_string()`.
const ERR = /(?:\bErr\(\s*(?:format!\(\s*)?|\bmap_err\(\s*\|[^|]*\|\s*(?:format!\(\s*)?|\bok_or\(\s*|\bok_or_else\(\s*\|\|\s*(?:format!\(\s*)?)"((?:[^"\\]|\\.)*)"/gsu;

const TEST_ATTRIBUTE = '#[cfg(test)]';
const IDENT = /[\p{L}\p{N}_]/u;
const startsWord = (s: string, i: number): boolean => i === 0 || !IDENT.test(s[i - 1]!);
const lineOf = (s: string, i: number): number => s.slice(0, i).split('\n').length;

/**
 * If a comment, a string (plain, byte or raw) or a character literal starts at `i`, the index just after it; else -1.
 * A lifetime (`'a`) is not a literal. Enough of Rust's lexer to tell code from text and comments.
 */
function literalEnd(s: string, i: number): number {
  const c = s[i];
  if (c === '/' && s[i + 1] === '/') {
    const end = s.indexOf('\n', i);
    return end === -1 ? s.length : end;
  }
  if (c === '/' && s[i + 1] === '*') {
    let depth = 1;
    let j = i + 2;
    while (j < s.length && depth > 0) {
      if (s.startsWith('/*', j)) (depth++, (j += 2));
      else if (s.startsWith('*/', j)) (depth--, (j += 2));
      else j++;
    }
    if (depth > 0) throw new Error(`signer-panics: line ${lineOf(s, i)}: unclosed block comment`);
    return j;
  }
  if ((c === 'r' || (c === 'b' && s[i + 1] === 'r')) && startsWord(s, i)) {
    const start = c === 'b' ? i + 1 : i;
    const raw = /^r(#*)"/u.exec(s.slice(start, start + 260));
    if (!raw) return -1;
    const close = `"${raw[1]}`;
    const end = s.indexOf(close, start + raw[0].length);
    if (end === -1) throw new Error(`signer-panics: line ${lineOf(s, i)}: unclosed raw string`);
    return end + close.length;
  }
  if (c === '"') {
    let j = i + 1;
    while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
    if (j >= s.length) throw new Error(`signer-panics: line ${lineOf(s, i)}: unclosed string`);
    return j + 1;
  }
  if (c === "'") {
    if (s[i + 1] === '\\') {
      const end = s.indexOf("'", i + 3);
      if (end === -1) throw new Error(`signer-panics: line ${lineOf(s, i)}: unclosed character literal`);
      return end + 1;
    }
    const cp = s.codePointAt(i + 1);
    const width = cp !== undefined && cp > 0xffff ? 2 : 1;
    return s[i + 1 + width] === "'" ? i + 2 + width : -1;
  }
  return -1;
}

const CLOSER: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/** The index just after the bracketed group that opens at `i` (`(`, `[` or `{`), text and comments skipped. */
function groupEnd(s: string, i: number): number {
  const stack: string[] = [];
  for (let j = i; j < s.length; ) {
    const lit = literalEnd(s, j);
    if (lit !== -1) {
      j = lit;
      continue;
    }
    const c = s[j]!;
    if (CLOSER[c]) stack.push(CLOSER[c]);
    else if (c === ')' || c === ']' || c === '}') {
      if (stack.pop() !== c) throw new Error(`signer-panics: line ${lineOf(s, j)}: unbalanced "${c}"`);
      if (stack.length === 0) return j + 1;
    }
    j++;
  }
  throw new Error(`signer-panics: line ${lineOf(s, i)}: unclosed "${s[i]}"`);
}

/** Skips whitespace and comments from `i`. */
function skipTrivia(s: string, i: number): number {
  let j = i;
  for (;;) {
    if (j < s.length && /\s/u.test(s[j]!)) j++;
    else if (s.startsWith('//', j) || s.startsWith('/*', j)) j = literalEnd(s, j);
    else return j;
  }
}

/**
 * The end of the item that starts at `i` (just after its `#[cfg(test)]`): its other attributes, then up to a `;`
 * outside any bracket (`mod tests;`, `use …;`, `const …;`) or the end of its first `{ … }` block (`mod unit { … }`,
 * `fn`, `impl`). A `;` left after a block (`static X: T = T { … };`) is harmless: it holds no text. A `,` or `=>`
 * outside brackets first means the attribute is on a match arm, a struct literal's field or the like, whose end this
 * cannot tell: it throws rather than cut real code (so does a generic list `<A, B>`, which it does not track).
 */
function itemEnd(s: string, i: number): number {
  let j = skipTrivia(s, i);
  while (s.startsWith('#[', j)) j = skipTrivia(s, groupEnd(s, j + 1));
  while (j < s.length) {
    const lit = literalEnd(s, j);
    if (lit !== -1) {
      j = lit;
      continue;
    }
    const c = s[j]!;
    if (c === ';') return j + 1;
    if (c === '{') return groupEnd(s, j);
    if (c === '(' || c === '[') {
      j = groupEnd(s, j);
      continue;
    }
    if (c === ',' || (c === '=' && s[j + 1] === '>')) {
      throw new Error(`signer-panics: line ${lineOf(s, i)}: a ${TEST_ATTRIBUTE} on something that is not an item (a match arm, a field?) is not supported`);
    }
    if (c === '}' || c === ')' || c === ']') break;
    j++;
  }
  throw new Error(`signer-panics: line ${lineOf(s, i)}: the ${TEST_ATTRIBUTE} item has no end`);
}

/**
 * A Rust source with every item marked `#[cfg(test)]` cut out (each replaced by a line break); comments are kept, as
 * the scan has always read them. Throws on any other `cfg` (`#[cfg(feature = …)]`, `#[cfg(not(test))]`, `cfg!(…)`, a
 * `cfg_attr` that adds a `cfg` or a `path`): which side of those is compiled is not this script's to guess.
 */
export function withoutTestItems(source: string): string {
  let out = '';
  let from = 0;
  const unknown = (i: number, end: number): never => {
    throw new Error(`signer-panics: line ${lineOf(source, i)} has a cfg this scan does not know (only ${TEST_ATTRIBUTE}): ${source.slice(i, end)}`);
  };
  for (let i = 0; i < source.length; ) {
    const lit = literalEnd(source, i);
    if (lit !== -1) {
      i = lit;
      continue;
    }
    if (source[i] === '#' && (source[i + 1] === '[' || source.startsWith('![', i + 1))) {
      const open = source.indexOf('[', i);
      const end = groupEnd(source, open);
      if (source.slice(i, end) === TEST_ATTRIBUTE) {
        out += `${source.slice(from, i)}\n`;
        from = i = itemEnd(source, end);
        continue;
      }
      const body = source.slice(open + 1, end - 1);
      if (/^\s*cfg\s*\(/u.test(body)) unknown(i, end);
      const attr = /^\s*cfg_attr\s*\(/u.exec(body);
      if (attr && /\bcfg\s*\(|\bpath\b/u.test(body.slice(attr[0].length))) unknown(i, end);
      i = end;
      continue;
    }
    if (source[i] === 'c' && startsWord(source, i) && /^cfg!\s*\(/u.test(source.slice(i, i + 10))) unknown(i, groupEnd(source, source.indexOf('(', i)));
    i++;
  }
  return out + source.slice(from);
}

/** The arguments of the call whose `(` is at `open`, split at the commas outside any bracket, text and comments skipped. */
function callArguments(s: string, open: number): string[] {
  const end = groupEnd(s, open) - 1;
  const args: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let j = open + 1; j < end; ) {
    const lit = literalEnd(s, j);
    if (lit !== -1) {
      j = lit;
      continue;
    }
    const c = s[j]!;
    if (CLOSER[c]) depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      args.push(s.slice(start, j));
      start = j + 1;
    }
    j++;
  }
  args.push(s.slice(start, end));
  return args;
}

/**
 * The messages of `assert!(…)` / `require!(…)` in code: after the condition, the first argument that is a plain
 * string literal (the format string; its arguments follow it). Read with the lexer, so the condition can hold
 * anything (`e.entry != [0u8; 32]`, strings, closures); comments are not read.
 */
export function assertMessages(code: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < code.length; ) {
    const lit = literalEnd(code, i);
    if (lit !== -1) {
      i = lit;
      continue;
    }
    if ((code[i] === 'a' || code[i] === 'r') && startsWord(code, i)) {
      const m = /^(?:assert|require)!\s*\(/u.exec(code.slice(i, i + 20));
      if (m) {
        const open = i + m[0].length - 1;
        const message = callArguments(code, open)
          .slice(1)
          .map((a) => /^\s*"((?:[^"\\]|\\.)*)"\s*$/su.exec(a)?.[1])
          .find((a) => a !== undefined);
        if (message !== undefined) out.push(message);
        i = open + 1;
        continue;
      }
    }
    i++;
  }
  return out;
}

/** The `mod name;` declarations of a source already cut of its test items (a `mod name { … }` is read in place). */
export function declaredModules(code: string): string[] {
  const names: string[] = [];
  let depth = 0;
  for (let i = 0; i < code.length; ) {
    const lit = literalEnd(code, i);
    if (lit !== -1) {
      i = lit;
      continue;
    }
    const c = code[i]!;
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '#' && /^#!?\[\s*path\b/u.test(code.slice(i, i + 20))) throw new Error(`signer-panics: line ${lineOf(code, i)}: a #[path] module is not supported`);
    else if (c === 'm' && startsWord(code, i)) {
      const m = /^mod\s+(?:r#)?([\p{L}_][\p{L}\p{N}_]*)\s*;/u.exec(code.slice(i, i + 200));
      if (m) {
        if (depth !== 0) throw new Error(`signer-panics: line ${lineOf(code, i)}: \`mod ${m[1]};\` inside a block is not supported`);
        names.push(m[1]!);
      }
    }
    i++;
  }
  return names;
}

/**
 * The contract's source files compiled outside tests, each with its test items cut out: `lib.rs`, then every module
 * it (and they) declare that is not `#[cfg(test)]`. `file` is relative to the crate's `src`.
 */
export function signerSources(root: string): { file: string; code: string }[] {
  const src = join(root, 'contracts/hana-signer/src');
  const out: { file: string; code: string }[] = [];
  const queue = [join(src, 'lib.rs')];
  while (queue.length > 0) {
    const path = queue.shift()!;
    const code = withoutTestItems(readFileSync(path, 'utf8'));
    out.push({ file: relative(src, path), code });
    const base = /(?:^|\/)(?:lib|main|mod)\.rs$/u.test(path) ? dirname(path) : path.slice(0, -'.rs'.length);
    for (const name of declaredModules(code)) {
      const found = [join(base, `${name}.rs`), join(base, name, 'mod.rs')].filter((p) => existsSync(p));
      if (found.length !== 1) throw new Error(`signer-panics: module ${name} (declared in ${relative(src, path)}) has ${found.length} files`);
      queue.push(found[0]!);
    }
  }
  return out;
}

/** The refusal texts in one source (already without its test items): the part before a `{…}` placeholder, unescaped. */
export function refusalTexts(code: string): string[] {
  const out = new Set<string>();
  for (const raw of [...[...code.matchAll(PANIC), ...code.matchAll(ERR)].map((m) => m[1]!), ...assertMessages(code)]) {
    const text = raw.replace(/\\(["\\'])/gu, '$1').split('{')[0]!.trim();
    if (text.length >= MIN_LENGTH && text.includes(' ')) out.add(text);
  }
  return [...out];
}

/** Every refusal text in the contract's own code (test code left out), sorted. */
export function signerPanicTexts(root: string): string[] {
  return [...new Set(signerSources(root).flatMap(({ code }) => refusalTexts(code)))].sort();
}

export function signerPanicsFile(texts: readonly string[]): string {
  return `// GENERATED by apps/api/scripts/signer-panics.ts from contracts/hana-signer/src: do not edit (a test fails when stale).
// Every refusal text hana-signer has before its passkey change (D972). None is a verdict on a passkey proof.
export const SIGNER_PANICS_BEFORE_PASSKEYS: readonly string[] = [
${texts.map((t) => `  ${JSON.stringify(t)},`).join('\n')}
];
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(import.meta.dirname, '../../..');
  const file = join(root, 'apps/api/src/passkey/signer-panics.ts');
  const content = signerPanicsFile(signerPanicTexts(root));
  if (process.argv.includes('--write')) {
    writeFileSync(file, content);
    console.log(`wrote ${file}`);
  } else console.log(content);
}
