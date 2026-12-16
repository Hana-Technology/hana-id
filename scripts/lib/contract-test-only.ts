// Which changes under contracts/hana-signer can't change the deployed contract (deploy:all's contract gate, D1051).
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
//   - and at the commit being deployed, the crate must prove it (testOnlyProblem): every `mod tests` or
//     `mod test_rsa` is right under `#[cfg(test)]`; no file outside the list uses `#[path]` or any `include*!` macro
//     (so nothing else can load a listed file); Cargo.toml has no `path` or `build` key and there is no build.rs; the
//     crate's .cargo/config.toml sets no rustflags or cfg; and the crate holds no symlink or submodule. Any of these
//     failing (or git failing to read it) makes the change count as a contract change, as before.
//
// Every other path under the folder (src, Cargo.toml, Cargo.lock, build.rs, rust-toolchain.toml, .cargo, scripts)
// still counts. scripts/test/contract-test-only.test.ts holds the list to the crate as it is.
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

const MOD_RE = new RegExp(String.raw`^\s*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+(${CONTRACT_TEST_MODULES.join('|')})\b`, 'u');
const PATH_ATTR_RE = /#!?\[\s*path\b|cfg_attr\s*\([^\]]*\bpath\s*=/u;
const INCLUDE_RE = /\binclude(?:_str|_bytes)?\s*!/u;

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
  if (/^[^#\n]*\b(?:path|build)\s*=/mu.test(cargo.text)) return `${CRATE}/Cargo.toml has a path or build key (a target or build script could be a listed file)`;
  const config = byRel.get('.cargo/config.toml') ?? byRel.get('.cargo/config');
  if (config && (config.text === null || /rustflags|\bcfg\b/iu.test(config.text))) return `${CRATE}/${config.rel} sets rustflags or a cfg (or could not be read)`;
  const lib = byRel.get('src/lib.rs');
  if (!lib || lib.text === null) return `${CRATE}/src/lib.rs could not be read`;
  for (const f of files) {
    if (!f.rel.endsWith('.rs') || isTestOnlyPath(`${CRATE}/${f.rel}`)) continue;
    if (f.text === null) return `${CRATE}/${f.rel} could not be read`;
    if (PATH_ATTR_RE.test(f.text)) return `${CRATE}/${f.rel} uses a #[path] attribute`;
    if (INCLUDE_RE.test(f.text)) return `${CRATE}/${f.rel} uses an include macro`;
    const lines = f.text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = MOD_RE.exec(lines[i]!);
      if (!m) continue;
      let j = i - 1;
      while (j >= 0 && lines[j]!.trim() === '') j--;
      if (j < 0 || lines[j]!.trim() !== '#[cfg(test)]') return `${CRATE}/${f.rel} declares mod ${m[1]} (line ${i + 1}) not right under #[cfg(test)]`;
    }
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
