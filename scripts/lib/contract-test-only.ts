// Which changes under contracts/hana-signer can't change the deployed contract (deploy:all's contract gate, D1117).
//
// deploy:all refuses a release whose contracts/hana-signer changed since the env's last deploy tag unless
// contract:verify passed for it. A change only to files that compile under `cargo test` alone can't change the wasm,
// so it doesn't need an upgrade. Comparing the wasm's code hash would be the strongest rule, but deploy:all never
// builds the contract and no build of it is recorded by source (CONTRACT_RELEASES is empty on testnet), so the rule is
// by path, and narrow:
//
//   - the paths are an explicit list (CONTRACT_TEST_ONLY_FILES, CONTRACT_TEST_ONLY_DIRS), not a pattern such as
//     "anything named test": src/tests.rs and src/tests/ (lib.rs's `#[cfg(test)] mod tests;`), src/test_rsa.rs
//     (`#[cfg(test)] mod test_rsa;`), the JSON fixtures only those modules read, and the crate's integration tests/;
//   - and the crate at the commit being deployed must prove it (testOnlyProblem). Each check is an allowlist that
//     fails closed on anything it doesn't know:
//       * every .rs file off the list, its comments and literals taken out (stripRust), names `tests` or `test_rsa`
//         only as `#[cfg(test)] mod tests;` / `#[cfg(test)] mod test_rsa;` at the file's top level, with that one
//         attribute right after the previous item's `;` or `}` (so not inside a macro's arguments, not after another attribute);
//         and it names no `include…` identifier and has no attribute naming `path` (so nothing else loads a listed
//         file);
//       * Cargo.toml, parsed as TOML, has only the tables, keys and dependency names the crate has today
//         (CARGO_ALLOWED): no path, git, workspace, build, patch, target or features key, no quoted-key tricks;
//       * .cargo/ holds only config.toml, exactly today's (CARGO_CONFIG_ALLOWED; no legacy `.cargo/config`), and
//         there is no build.rs, symlink or submodule in the crate.
//     Any check failing (or git failing to read the crate) makes the change count as a contract change, as before.
//
// Known gap, as before this rule: cargo also reads a .cargo/config.toml or a workspace Cargo.toml above the crate;
// those were never part of the gate (it compares contracts/hana-signer only).
//
// Every other path under the folder (src, Cargo.toml, Cargo.lock, build.rs, rust-toolchain.toml, .cargo, scripts)
// still counts. scripts/test/contract-test-only.test.ts holds the list and the allowlists to the crate as it is.
import { parse as parseToml } from 'smol-toml';
import type { GitRun } from './deploy-env.ts';

/** The contract's folder (contract-upgrade.ts CONTRACT_SOURCE; repeated here so this module imports nothing heavy). */
const CRATE = 'contracts/hana-signer';

/** Files, relative to the crate, that compile (or are read) under `cargo test` only. */
export const CONTRACT_TEST_ONLY_FILES: readonly string[] = [
  'src/tests.rs',
  'src/test_rsa.rs',
  'src/test_fixture.json',
  'src/email_fixture.json',
  'src/issuer_tokens_fixture.json',
  'src/v3_state_fixture.json',
  'src/v4_state_fixture.json',
];
/** Folders, relative to the crate, whose every file compiles under `cargo test` only. */
export const CONTRACT_TEST_ONLY_DIRS: readonly string[] = ['src/tests/', 'tests/'];
/** The modules lib.rs must declare under `#[cfg(test)]` for the list to hold. */
export const CONTRACT_TEST_MODULES: readonly string[] = ['tests', 'test_rsa'];

/** Whether a repository path (contracts/hana-signer/…) is on the test-only list. */
export function isTestOnlyPath(path: string): boolean {
  if (!path.startsWith(`${CRATE}/`)) return false;
  const rel = path.slice(CRATE.length + 1);
  if (rel.split('/').some((p) => p === '' || p === '.' || p === '..')) return false;
  return CONTRACT_TEST_ONLY_FILES.includes(rel) || CONTRACT_TEST_ONLY_DIRS.some((d) => rel.startsWith(d));
}

/** One file of the crate at a commit: its path relative to the crate, its git mode, and its text (null: not read). */
export interface CrateFile {
  rel: string;
  mode: string;
  text: string | null;
}

// ---- Rust: comments and literals out, then an allowlist ----

/**
 * The Rust text with every comment (line, block, nested, doc) turned into a space and every string, byte string, raw
 * string and char literal into an empty one (`""`, `' '`), so neither can hide or fake code. Null when a comment or
 * literal doesn't end (the file can't be read with confidence: the caller fails closed).
 */
export function stripRust(src: string): string | null {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i]!;
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      while (i < n && src[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    if (c === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (src[i] === '/' && src[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (src[i] === '*' && src[i + 1] === '/') {
          depth--;
          i += 2;
        } else i++;
      }
      if (depth > 0) return null;
      out += ' ';
      continue;
    }
    // A raw string: r"…", r#"…"#, br…, cr… (the prefix not the end of a longer identifier).
    const raw = /^(?:b|c)?r(#*)"/u.exec(src.slice(i, i + 300));
    if (raw && !/\w/u.test(src[i - 1] ?? '')) {
      const close = `"${raw[1]}`;
      const end = src.indexOf(close, i + raw[0].length);
      if (end < 0) return null;
      out += '""';
      i = end + close.length;
      continue;
    }
    if (c === '"') {
      i++;
      while (i < n && src[i] !== '"') i += src[i] === '\\' ? 2 : 1;
      if (i >= n) return null;
      out += '""';
      i++;
      continue;
    }
    if (c === "'") {
      // A char or byte literal ('x', '\n', '\u{1F600}'), or else a lifetime or label ('a), kept as it is.
      const lit = /^'(?:\\(?:u\{[0-9a-fA-F_]{1,8}\}|x[0-9a-fA-F]{2}|.)|[^\\'\n])'/u.exec(src.slice(i, i + 16));
      if (lit) {
        out += "' '";
        i += lit[0].length;
        continue;
      }
    }
    out += c;
    i++;
  }
  return out;
}

const NAME_RE = new RegExp(String.raw`\b(?:r#)?(${CONTRACT_TEST_MODULES.join('|')})\b`, 'gu');
const CFG_TEST = '#[cfg(test)]';

/** Bracket depth (), [], {} at each position of stripped Rust text; null when they don't balance. */
function depths(code: string): number[] | null {
  const at: number[] = new Array<number>(code.length);
  let d = 0;
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if (c === ')' || c === ']' || c === '}') d--;
    if (d < 0) return null;
    at[i] = d;
    if (c === '(' || c === '[' || c === '{') d++;
  }
  return d === 0 ? at : null;
}

/** Whether stripped text, trimmed, is empty or ends an item (`;` or `}`): no attribute or macro attaches to what follows. */
const endsItem = (before: string): boolean => {
  const b = before.trimEnd();
  return b === '' || b.endsWith(';') || b.endsWith('}');
};

/** Why a .rs file off the list could load a listed file (or can't be read with confidence), or null. */
export function rustProblem(rel: string, text: string): string | null {
  const at = `${CRATE}/${rel}`;
  const code = stripRust(text);
  if (code === null) return `${at} has a comment or literal that doesn't end`;
  const depth = depths(code);
  if (!depth) return `${at} has brackets that don't balance`;
  const inc = /\binclude\w*/u.exec(code);
  if (inc) return `${at} names ${inc[0]} (an include macro, or a name for one)`;
  // Attributes, `#[…]` and `#![…]`, with any spaces between their parts: none may name `path`.
  for (const m of code.matchAll(/#\s*!?\s*\[/gu)) {
    let i = m.index + m[0].length;
    for (let d = 1; i < code.length && d > 0; i++) d += code[i] === '[' ? 1 : code[i] === ']' ? -1 : 0;
    if (/\bpath\b/u.test(code.slice(m.index, i))) return `${at} has an attribute naming path`;
  }
  // `tests` and `test_rsa` only as `#[cfg(test)] mod <name>;`, at the top level, right after the previous item.
  for (const m of code.matchAll(NAME_RE)) {
    const pre = code.slice(0, m.index);
    const decl = /#\[cfg\(test\)\]\s*mod\s+$/u.exec(pre);
    const ok = decl !== null && /^(?:r#)?\w+\s*;/u.test(code.slice(m.index)) && depth[decl.index] === 0 && endsItem(pre.slice(0, decl.index)) && code.startsWith(CFG_TEST, decl.index);
    if (!ok) return `${at} names ${m[0]} other than as "#[cfg(test)] mod ${m[1]};" at its top level, right after the previous item`;
  }
  return null;
}

// ---- Cargo.toml and .cargo: allowlists ----

/** A TOML value's allowed form: a string, strings, any scalar, a dependency, a table of these keys only, or a table of any keys. */
export type Shape = 'string' | 'strings' | 'scalar' | 'dep' | { keys: Readonly<Record<string, Shape>> } | { anyKey: Shape };
const deps = (names: readonly string[]): Shape => ({ keys: Object.fromEntries(names.map((n) => [n, 'dep' as const])) });
/**
 * The tables, keys and dependency names Cargo.toml may have: the crate's today. A dependency is a version string or a
 * table of only version, features and default-features. Anything else (path, git, workspace, build, links, patch,
 * replace, target, features, bin, test, build-dependencies, a profile's rustflags…) fails the rule.
 */
export const CARGO_ALLOWED: Shape = {
  keys: {
    package: { keys: { name: 'string', description: 'string', version: 'string', edition: 'string', license: 'string', 'rust-version': 'string' } },
    lib: { keys: { 'crate-type': 'strings' } },
    dependencies: deps(['near-sdk', 'serde', 'borsh', 'schemars', 'base64', 'num-bigint']),
    'dev-dependencies': deps(['near-sdk', 'ed25519-dalek', 'p256']),
    profile: {
      keys: {
        release: { keys: { 'codegen-units': 'scalar', 'opt-level': 'scalar', lto: 'scalar', debug: 'scalar', panic: 'scalar', 'overflow-checks': 'scalar' } },
        dev: { keys: { package: { anyKey: { keys: { 'opt-level': 'scalar' } } } } },
      },
    },
  },
};
/** The only .cargo/config.toml the crate may have: today's. */
export const CARGO_CONFIG_ALLOWED = { resolver: { 'incompatible-rust-versions': 'fallback' } } as const;

const isTable = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date);
const join = (at: string, k: string): string => (at ? `${at}.${k}` : k);

/** Where `v` leaves `shape` (its dotted key), or null. */
export function shapeProblem(v: unknown, shape: Shape, at = ''): string | null {
  switch (shape) {
    case 'string':
      return typeof v === 'string' ? null : at;
    case 'strings':
      return Array.isArray(v) && v.every((x) => typeof x === 'string') ? null : at;
    case 'scalar':
      return typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint' || typeof v === 'boolean' ? null : at;
    case 'dep':
      if (typeof v === 'string') return null;
      if (!isTable(v)) return at;
      for (const [k, x] of Object.entries(v)) {
        const ok = (k === 'version' && typeof x === 'string') || (k === 'default-features' && typeof x === 'boolean') || (k === 'features' && Array.isArray(x) && x.every((f) => typeof f === 'string'));
        if (!ok) return join(at, k);
      }
      return null;
  }
  if (!isTable(v)) return at;
  for (const [k, x] of Object.entries(v)) {
    const sub = 'anyKey' in shape ? shape.anyKey : Object.hasOwn(shape.keys, k) ? shape.keys[k] : undefined;
    if (sub === undefined) return join(at, k);
    const p = shapeProblem(x, sub, join(at, k));
    if (p) return p;
  }
  return null;
}

/** Why the crate's Cargo.toml has anything beyond CARGO_ALLOWED, or null. */
export function cargoProblem(text: string): string | null {
  let v: unknown;
  try {
    v = parseToml(text);
  } catch {
    return `${CRATE}/Cargo.toml doesn't parse as TOML`;
  }
  const p = shapeProblem(v, CARGO_ALLOWED);
  return p ? `${CRATE}/Cargo.toml has ${p}, which the test-only rule doesn't allow (only the tables, keys and dependencies it has today)` : null;
}

/** Why the crate's .cargo/config.toml isn't exactly CARGO_CONFIG_ALLOWED, or null. */
export function cargoConfigProblem(text: string): string | null {
  let v: unknown;
  try {
    v = parseToml(text);
  } catch {
    return `${CRATE}/.cargo/config.toml doesn't parse as TOML`;
  }
  return JSON.stringify(v) === JSON.stringify(CARGO_CONFIG_ALLOWED) ? null : `${CRATE}/.cargo/config.toml is not exactly [resolver] incompatible-rust-versions = "fallback"`;
}

/**
 * Why the crate at a commit doesn't prove that the listed paths compile under test alone, or null when it does.
 * `files` is every file of the crate at that commit.
 */
export function testOnlyProblem(files: readonly CrateFile[]): string | null {
  const byRel = new Map(files.map((f) => [f.rel, f]));
  const odd = files.find((f) => f.mode !== '100644' && f.mode !== '100755');
  if (odd) return `${CRATE}/${odd.rel} is a ${odd.mode === '120000' ? 'symlink' : odd.mode === '160000' ? 'submodule' : `git mode ${odd.mode} entry`}`;
  if (byRel.has('build.rs')) return `${CRATE}/build.rs exists (a build script can read any file)`;
  const cargo = byRel.get('Cargo.toml');
  if (!cargo || cargo.text === null) return `${CRATE}/Cargo.toml could not be read`;
  const cp = cargoProblem(cargo.text);
  if (cp) return cp;
  const dotCargo = files.filter((f) => f.rel.startsWith('.cargo/'));
  const extra = dotCargo.find((f) => f.rel !== '.cargo/config.toml');
  if (extra) return `${CRATE}/${extra.rel} exists (only .cargo/config.toml, as it is today, is allowed in .cargo/)`;
  const config = dotCargo[0];
  if (config) {
    if (config.text === null) return `${CRATE}/.cargo/config.toml could not be read`;
    const p = cargoConfigProblem(config.text);
    if (p) return p;
  }
  const lib = byRel.get('src/lib.rs');
  if (!lib || lib.text === null) return `${CRATE}/src/lib.rs could not be read`;
  for (const f of files) {
    if (!f.rel.endsWith('.rs') || isTestOnlyPath(`${CRATE}/${f.rel}`)) continue;
    if (f.text === null) return `${CRATE}/${f.rel} could not be read`;
    const p = rustProblem(f.rel, f.text);
    if (p) return p;
  }
  return null;
}

/** Every file of the crate at `rev`, from git, or why it can't be read. */
export function crateFilesAt(git: GitRun, rev: string): CrateFile[] | string {
  const ls = git(['ls-tree', '-r', '--full-name', rev, '--', CRATE]);
  if (ls.status !== 0) return `git could not list ${CRATE} at ${rev.slice(0, 12)}`;
  const out: CrateFile[] = [];
  for (const line of ls.stdout.split('\n').filter(Boolean)) {
    const m = /^(\d{6}) (\w+) [0-9a-f]+\t(.+)$/u.exec(line);
    if (!m || !m[3]!.startsWith(`${CRATE}/`)) return `git listed ${CRATE} at ${rev.slice(0, 12)} in a form this check doesn't read`;
    const rel = m[3]!.slice(CRATE.length + 1);
    // Read only what testOnlyProblem looks into: the .rs files outside the list, Cargo.toml and .cargo/.
    const regular = m[1] === '100644' || m[1] === '100755';
    const needs = regular && ((rel.endsWith('.rs') && !isTestOnlyPath(m[3]!)) || rel === 'Cargo.toml' || rel.startsWith('.cargo/'));
    let text: string | null = null;
    if (needs) {
      const s = git(['show', `${rev}:${m[3]}`]);
      if (s.status !== 0) return `git could not read ${m[3]} at ${rev.slice(0, 12)}`;
      text = s.stdout;
    }
    out.push({ rel, mode: m[1]!, text });
  }
  if (!out.length) return `${CRATE} is empty at ${rev.slice(0, 12)}`;
  return out;
}

/**
 * Whether `files` (changed repository paths under the crate) can't change the wasm built at `rev`: testOnly when every
 * one is on the list and the crate at `rev` proves the list; `why` names the proof's failure when every one is listed.
 */
export function testOnlyChange(git: GitRun, rev: string, files: readonly string[]): { testOnly: boolean; why: string | null } {
  if (!files.length || !files.every(isTestOnlyPath)) return { testOnly: false, why: null };
  const crate = crateFilesAt(git, rev);
  const problem = typeof crate === 'string' ? crate : testOnlyProblem(crate);
  return problem ? { testOnly: false, why: problem } : { testOnly: true, why: null };
}
