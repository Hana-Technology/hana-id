// Which changes under contracts/hana-signer can't change the deployed contract (deploy:all's contract gate, D1117).
//
// deploy:all refuses a release whose contracts/hana-signer changed since the env's last deploy tag unless
// contract:verify passed for it. A change only to files the wasm build never reads can't change the wasm, so it
// doesn't need an upgrade. Comparing the wasm's code hash would be the strongest rule, but deploy:all never builds the
// contract and no build of it is recorded by source (CONTRACT_RELEASES is empty on testnet). The rule asks rustc
// instead, which is ground truth for what the build reads. A change counts as test-only only when all of these hold:
//
//   1. every changed file is on an explicit list (CONTRACT_TEST_ONLY_FILES, CONTRACT_TEST_ONLY_DIRS): src/tests.rs and
//      src/tests/, src/test_rsa.rs, the JSON fixtures only those modules read, and the crate's integration tests/. So
//      Cargo.toml, Cargo.lock, rust-toolchain.toml, .cargo, build.rs, scripts and every other src file always count;
//   2. the crate at the commit being deployed has no build.rs, symlink or submodule, a Cargo.toml with only today's
//      tables, keys and dependency names (CARGO_ALLOWED: so no dependency that could read files unseen by rustc's
//      dep-info, such as a proc macro), and at most today's exact .cargo/config.toml;
//   3. the checkout is at that commit with contracts/hana-signer clean, and a non-test `cargo check` of the contract's
//      real target (the lib, wasm32-unknown-unknown, the release profile, no features, --locked; the shell's RUSTFLAGS
//      and compiler wrappers unset) passes, and none of the changed files is among the source files rustc read (its
//      dep-info: every module, #[path] file and include, whatever macro produced them).
//
// Anything failing, or cargo or the wasm target missing, makes the change count as a contract change, as before, and
// the refusal says why (the step-by-step deploy still works). Known gap, as before this rule: cargo also reads a
// .cargo/config.toml or a workspace Cargo.toml above the crate; the gate never compared those.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute, join as joinPath, relative, resolve } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { repoRoot } from '@hana-id/env';
import type { GitRun } from './deploy-env.ts';

/** The contract's folder (contract-upgrade.ts CONTRACT_SOURCE; repeated here to keep this module's imports small). */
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
 * Why the crate at a commit fails the rule's checks on its files (point 2 above), or null. `files` is every file of the
 * crate at that commit.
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
    // Read only what testOnlyProblem looks into: Cargo.toml and .cargo/.
    const regular = m[1] === '100644' || m[1] === '100755';
    const needs = regular && (rel === 'Cargo.toml' || rel.startsWith('.cargo/'));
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

// ---- what the wasm build reads: rustc's dep-info from a non-test cargo check ----

/** What a cargo run returned; `error` when it couldn't start (cargo not on PATH). */
export interface CargoResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}
export type CargoRun = (args: readonly string[], cwd: string, env: NodeJS.ProcessEnv) => CargoResult;

/** The contract build's target, as `cargo near build` makes it: the lib, for wasm32, in the release profile. */
export const CHECK_ARGS: readonly string[] = ['check', '--lib', '--release', '--target', 'wasm32-unknown-unknown', '--locked', '--message-format=json'];
/** Shell variables that would make this check differ from the contract build: unset for it. */
export const CHECK_UNSET_RE = /^(?:RUSTFLAGS|RUSTC|RUSTC_WRAPPER|RUSTC_WORKSPACE_WRAPPER|RUSTDOCFLAGS|CARGO_ENCODED_RUSTFLAGS|CARGO_BUILD_\w+|CARGO_TARGET_(?!DIR$)\w+|CARGO_PROFILE_\w+|CARGO_UNSTABLE_\w+)$/u;

/** cargo, run for real (no shell). */
export const realCargo: CargoRun = (args, cwd, env) => {
  const r = spawnSync('cargo', [...args], { cwd, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...(r.error ? { error: r.error.message } : {}) };
};

/** The prerequisites of a dep-info file's first rule (make syntax as rustc writes it: `\ ` is a space). */
export function parseDepInfo(text: string): string[] | null {
  const line = text.split('\n').find((l) => l.trim() !== '' && !l.startsWith('#'));
  if (!line) return null;
  const tokens: string[] = [];
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '\\' && i + 1 < line.length) cur += line[++i]!;
    else if (c === ' ') {
      if (cur) tokens.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur) tokens.push(cur);
  const head = tokens.shift();
  if (!head?.endsWith(':')) return null;
  return tokens;
}

const STEP_BY_STEP = 'the step-by-step deploy (deploy:prepare, deploy:migrate, deploy:env) still works';

/**
 * The repository paths rustc read for the contract's non-test wasm build, from a `cargo check` in `crateDir` (the
 * checkout's contracts/hana-signer, at the commit being deployed), or why they can't be known.
 */
export function sourcesRead(o: { cargo?: CargoRun; crateDir?: string; env?: NodeJS.ProcessEnv; readFile?: (path: string) => string | null; root?: string } = {}): string[] | string {
  const crateDir = o.crateDir ?? joinPath(repoRoot, CRATE);
  const root = o.root ?? repoRoot;
  const env = Object.fromEntries(Object.entries(o.env ?? process.env).filter(([k]) => !CHECK_UNSET_RE.test(k)));
  const can = `the non-test cargo check that shows which files the wasm build reads`;
  const r = (o.cargo ?? realCargo)(CHECK_ARGS, crateDir, env);
  if (r.error !== undefined) return `${can} could not run (cargo: ${r.error}; is cargo with the wasm32-unknown-unknown target installed?): ${STEP_BY_STEP}`;
  if (r.status !== 0) {
    const last = r.stderr.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('error')).at(0) ?? `exit ${String(r.status)}`;
    return `${can} failed (${last}; run cargo ${CHECK_ARGS.slice(0, -1).join(' ')} in ${CRATE} to see it): ${STEP_BY_STEP}`;
  }
  let artifact: { target?: { name?: string; kind?: string[]; src_path?: string }; profile?: { test?: boolean }; filenames?: string[] } | undefined;
  for (const l of r.stdout.split('\n')) {
    if (!l.startsWith('{')) continue;
    try {
      const m = JSON.parse(l) as { reason?: string; target?: { name?: string; kind?: string[]; src_path?: string }; profile?: { test?: boolean }; filenames?: string[] };
      if (m.reason === 'compiler-artifact' && m.target?.name === 'hana_signer' && m.target.kind?.includes('cdylib')) artifact = m;
    } catch {
      return `${can} printed a line that isn't JSON: ${STEP_BY_STEP}`;
    }
  }
  const meta = artifact?.filenames?.find((f) => /\/libhana_signer-[0-9a-f]+\.rmeta$/u.test(f));
  if (!artifact || artifact.profile?.test !== false || !meta) return `${can} named no non-test hana_signer artifact: ${STEP_BY_STEP}`;
  const depFile = meta.replace(/\/libhana_signer-([0-9a-f]+)\.rmeta$/u, '/hana_signer-$1.d');
  const text = (o.readFile ?? ((p) => {
    try {
      return readFileSync(p, 'utf8');
    } catch {
      return null;
    }
  }))(depFile);
  const deps = text === null ? null : parseDepInfo(text);
  if (!deps) return `${can} left no dep-info file rustc wrote (${depFile}): ${STEP_BY_STEP}`;
  const paths = deps.map((d) => relative(root, isAbsolute(d) ? d : resolve(crateDir, d)).split('\\').join('/'));
  if (!paths.includes(`${CRATE}/src/lib.rs`)) return `${can}'s dep-info doesn't list ${CRATE}/src/lib.rs: ${STEP_BY_STEP}`;
  return paths;
}

/** sourcesRead for the commit being deployed: only when the checkout is at it with contracts/hana-signer clean. */
export function sourcesReadAt(git: GitRun, rev: string, o: Parameters<typeof sourcesRead>[0] = {}): string[] | string {
  const h = git(['rev-parse', '--verify', 'HEAD']);
  if (h.status !== 0 || h.stdout.trim() !== rev) return `the checkout is not at ${rev.slice(0, 12)}, so the cargo check can't show what that commit's wasm build reads: ${STEP_BY_STEP}`;
  const st = git(['status', '--porcelain', '--untracked-files=all', '--', CRATE]);
  if (st.status !== 0 || st.stdout.trim() !== '') return `${CRATE} has uncommitted or untracked files in this checkout, so the cargo check can't show what ${rev.slice(0, 12)}'s wasm build reads: ${STEP_BY_STEP}`;
  return sourcesRead(o);
}

/** What the rule asks for the files rustc read: the default runs sourcesReadAt once per run. */
export type SourcesRead = (rev: string) => string[] | string;

/**
 * Whether `files` (changed repository paths under the crate) can't change the wasm built at `rev`: testOnly when every
 * one is on the list, the crate at `rev` passes testOnlyProblem, and rustc's non-test build reads none of them; `why`
 * names what failed when every one is listed.
 */
export function testOnlyChange(git: GitRun, rev: string, files: readonly string[], read: SourcesRead = (r) => sourcesReadAt(git, r)): { testOnly: boolean; why: string | null } {
  if (!files.length || !files.every(isTestOnlyPath)) return { testOnly: false, why: null };
  const crate = crateFilesAt(git, rev);
  const problem = typeof crate === 'string' ? crate : testOnlyProblem(crate);
  if (problem) return { testOnly: false, why: problem };
  const reads = read(rev);
  if (typeof reads === 'string') return { testOnly: false, why: reads };
  const set = new Set(reads);
  const used = files.filter((f) => set.has(f));
  if (used.length) return { testOnly: false, why: `the non-test wasm build reads ${used.join(', ')} (rustc's dep-info), so ${used.length === 1 ? 'it is' : 'they are'} not test-only` };
  return { testOnly: true, why: null };
}
