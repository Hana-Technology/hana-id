// What a changed file can reach, file by file: the paths and workspace packages each file names, read from the
// checkout's own files (docs/operations.md "CI and git", "What runs when"). scripts/ci-changes.mjs reads it to tell
// whether a change can reach the Playwright stack, and scripts/verify.mjs to pick the unit-test packages.
//
// A file's edges: the `../` and `./` paths it names (imports, `new URL(…, import.meta.url)`, a command's path), quoted
// root-relative paths (`'apps/…'`, `'contracts/…'`), `join(repoRoot, '…', …)`, and the `@hana-id/<name>` packages it
// imports (by an import, a require or a mock). A path ending in a `${…}` part (`new URL(\`../../../${app}/src/${path}\`, …)`) names each folder at that
// place whose name the same file quotes (`SRC('admin', 'index.ts')`). A named folder is every file under it, its tests
// aside unless the folder is itself a test folder. A package named by import is every file of it but its tests and
// test configs. A package.json names the workspace packages it depends on; the paths its scripts name are kept apart
// (`run`): the stack never runs a package's scripts, and a package whose script names a file reaches that file only.
// Over-reporting only runs more tests. No dependencies beyond Node's standard library: CI's `changes` job runs it
// before any install.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';

const RELATIVE = /(?<![\w.$/-])((?:\.\.\/)+[\w.@-]*(?:\/[\w.@-]+)*)/gu;
const REPO_ROOT_JOIN = /repoRoot\s*,\s*((?:['"][^'"]+['"]\s*,\s*)*['"][^'"]+['"])/gu;
const ROOT_RELATIVE = /['"`]((?:apps|packages|examples|scripts|docs|contracts|envs|legacy|\.github)\/[^'"`\s$]*)/gu;
const ROOT_MARKDOWN = /['"`]([\w.-]+\.md)['"`]/gu;
/** `./x` specifiers (RELATIVE takes `../` ones). */
const DOT_RELATIVE = /['"`](\.\/[\w.@-]+(?:\/[\w.@-]+)*\/?)['"`]/gu;
/** A path whose next part is a `${…}`: the folder it stands in, and the literal path after it (`/src`). */
const TEMPLATE_DIR = /`((?:\.\.\/)+(?:[\w.@-]+\/)*)\$\{[^}]*\}((?:\/[\w.@-]+)*)/gu;
/** A string literal that is a root-relative path, whole ('…' or "…"; one in backticks is prose more often than code). */
const ROOT_LITERAL = /(['"])((?:apps|packages|examples|scripts|docs|contracts|envs|legacy|\.github)\/[^'"`\s$]*)\1/gu;
/** An import of a workspace package: `from '…'`, `import '…'`, `import('…')`, `require('…')`, `vi.mock('…')`,
 * `import.meta.resolve('…')`. A package's name in any other string (a `pnpm --filter` argument, a list) loads nothing. */
const PACKAGE_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bmock\s*\(\s*|\bresolve\s*\(\s*)['"`](@hana-id\/[\w.-]+)((?:\/[^'"`\s]*)?)['"`]/gu;
const QUOTED_NAME = /['"]([\w.-]+)['"]/gu;
/** The files whose text is read for edges; any other file is a leaf, and so is a JSON file but package.json (data, an
 * artifact naming its sources, a tsconfig naming what the type checker reads: none of it loads anything). */
export const SCAN_EXT = /\.(?:[cm]?[jt]sx?|html|css)$/u;
/** What an extensionless or `.js` specifier may be on disk. */
const RESOLVE_SUFFIXES = ['', '.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs', '.jsx', '.json', '/index.ts', '/index.tsx', '/index.js', '/index.mjs'];

/**
 * Repo paths a file names: `../` paths from its dir, `join(repoRoot, '…', …)`, quoted root-relative paths (unless the
 * package has an entry of that name, as in a vitest config's `'scripts/test/**'`) and quoted names of root Markdown
 * files. Over-reporting only runs more tests.
 *
 * @param {string} file the file's repo path
 * @param {{ rootFiles?: Set<string>, ownDirs?: Set<string> }} [ctx] the repo root's entries; the package dir's entries
 */
export function pathsNamed(file, text, { rootFiles = new Set(), ownDirs = new Set() } = {}) {
  const out = new Set();
  const add = (p) => {
    const n = posix.normalize(p).replace(/\/+$/u, '');
    if (n && n !== '.' && !n.startsWith('..')) out.add(n);
  };
  for (const m of text.matchAll(RELATIVE)) add(posix.join(posix.dirname(file), m[1]));
  for (const m of text.matchAll(REPO_ROOT_JOIN)) add([...m[1].matchAll(/['"]([^'"]+)['"]/gu)].map((s) => s[1]).join('/'));
  for (const m of text.matchAll(ROOT_RELATIVE)) if (!ownDirs.has(m[1].split('/')[0])) add(m[1]);
  for (const m of text.matchAll(ROOT_MARKDOWN)) if (rootFiles.has(m[1])) add(m[1]);
  return out;
}

/** The text without comment lines (`//`, `/*`, ` * `) and trailing ` // …` comments: paths named in prose are not
 * reads. URLs (`https://`) are kept. */
export function withoutComments(text) {
  return text
    .split('\n')
    .filter((l) => !/^\s*(?:\/\/|\/\*|\*)/u.test(l))
    .map((l) => l.replace(/\s\/\/\s.*$/u, ''))
    .join('\n');
}

/** A test or a test config (path inside its package): no other package imports it. */
export function isTestFile(pathInPackage) {
  const parts = pathInPackage.split('/');
  const name = parts.at(-1) ?? '';
  return (
    parts.slice(0, -1).some((d) => d === 'test' || d === 'tests' || d.startsWith('test-')) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(name) ||
    /^(?:vitest|playwright)(?:\.[\w-]+)*\.config\.[cm]?[jt]s$/u.test(name)
  );
}

/**
 * Whether a test reads the whole checkout (a guard that walks every source for an import, a string or an option), and
 * how: it lists or searches the files with git or ripgrep (`git ls-files`, `git grep`, `rg`, `--show-toplevel`),
 * finds the root by its `pnpm-workspace.yaml`, climbs to the root from its own folder or its package's (`new
 * URL('../../../', import.meta.url)`, `join(here, '..', '..', '..')`, `resolve(process.cwd(), '../..')`: vitest runs
 * in the package's folder; `dirname(dirname(import.meta.dirname))`; a folder climbed again through a name it was
 * given), reads computed paths from the root (`` `../../../${file}` ``), or walks `repoRoot` itself, joins it with a
 * name it computes (`readdirSync(repoRoot)`, `join(repoRoot, dir)`, `const root = repoRoot`) or walks a top folder.
 * Such a test reads files no path names, so its package runs for every change but docs. null when the text shows none.
 *
 * @param {string} file the test's repo path
 * @param {string} text its text, comments removed (withoutComments)
 * @param {string} [pkgDir] its package's folder (where vitest runs it: `process.cwd()`); default: the test's folder
 */
export function scansRepo(file, text, pkgDir = posix.dirname(file)) {
  if (/\bls-files\b|--show-toplevel/u.test(text)) return 'lists the files with git';
  if (/\bgit\s+grep\b|(['"`])git\1\s*,\s*\[\s*(['"`])grep\2/u.test(text)) return 'searches the files with git grep';
  if (/\b(?:exec\w*|spawn\w*)\(\s*(['"`])rg\b/u.test(text)) return 'searches the files with rg';
  if (/pnpm-workspace\.yaml/u.test(text)) return 'finds the repo root (pnpm-workspace.yaml)';
  for (const m of text.matchAll(/(['"`])((?:\.\.\/)*\.\.\/?)\1/gu)) {
    const at = posix.normalize(posix.join(posix.dirname(file), m[2]));
    if (at === '.' || at === './' || at.startsWith('..')) return `names the repo root (${m[2]})`;
  }
  for (const m of text.matchAll(/`((?:\.\.\/)+)\$\{/gu)) {
    // `new URL(`../../../${file}`, import.meta.url)`: the root, then a name the test computes (from a table, say).
    const at = posix.normalize(posix.join(posix.dirname(file), m[1]));
    if (at === '.' || at === './' || at.startsWith('..')) return `reads computed paths from the repo root (${m[1]}\${…})`;
  }
  const climb = climbsToRoot(file, text, pkgDir);
  if (climb) return `climbs to the repo root (${climb})`;
  for (const m of text.matchAll(/(?:(['"])\.\.\1\s*,\s*)+(['"])\.\.\2/gu)) {
    // `join(here, '..', '..')` from a folder the text doesn't show: counted from the test's own (where `here` mostly is).
    const ups = m[0].split('..').length - 1;
    if (ups >= posix.dirname(file).split('/').length) return `names the repo root (${ups} × '..')`;
  }
  // A walker over the top folders: `for (const dir of ['apps', 'packages', 'scripts'])`, `dirs('apps', 'src')`.
  if (WALKS.test(text) && /(['"])(?:apps|packages|scripts|examples|contracts)\1(?!\s*[,)]?\s*['"`/])/u.test(text) && /\b(?:repoRoot|root|repo|ROOT|REPO)\b/u.test(text)) {
    return 'walks a top folder of the repo';
  }
  if (/\b(?:readdirSync|readdir|walk\w*|glob\w*|list\w*|scan\w*)\s*\(\s*repoRoot\b(?!\s*,\s*['"`])/u.test(text)) return 'walks repoRoot';
  if (/\bjoin\(\s*repoRoot\s*,\s*(?!['"`])[\w$]/u.test(text)) return 'joins repoRoot with a computed name';
  if (/=\s*repoRoot\s*;/u.test(text)) return 'aliases repoRoot';
  return null;
}

/**
 * The statement that climbs to the repo root, or null: statement by statement, how many folders up from the test's
 * folder (`import.meta.dirname`, `import.meta.url`, `__dirname`) or its package's (`process.cwd()`) a statement lands,
 * counting `..` parts in whole literals (`'..'`, `'../..'`, `'../'`) and `dirname(` calls; a name a statement assigns
 * keeps its folder, so `new URL('../../', pkgDir)` climbs on from where `pkgDir` is. A climb to the root followed by
 * names (`join(here, '..', '..', '..', 'packages', 'brand', 'x.css')`) counts too: pathsNamed doesn't read such joins.
 */
function climbsToRoot(file, text, pkgDir) {
  const depth = (dir) => (dir === '.' || dir === '' ? 0 : dir.split('/').length);
  const fileDir = depth(posix.dirname(file));
  const named = new Map();
  const left = (stmt) => {
    let base = null;
    let ofFile = false;
    if (/\bprocess\.cwd\(\)/u.test(stmt)) base = depth(pkgDir);
    else if (/\bimport\.meta\.(?:dirname|filename|url)\b|\b__(?:dirname|filename)\b/u.test(stmt)) {
      base = fileDir;
      ofFile = /\bimport\.meta\.(?:filename|url)\b|\b__filename\b/u.test(stmt) && !/\bnew URL\(/u.test(stmt);
    } else {
      for (const [n, d] of named) if (new RegExp(`(?<![\\w$.])${n.replace(/\$/gu, '\\$')}(?![\\w$])`, 'u').test(stmt) && (base === null || d < base)) base = d;
    }
    if (base === null) return null;
    let ups = 0;
    for (const m of stmt.matchAll(/(['"`])((?:\.\.\/?)+)\1/gu)) ups += m[2].split('..').length - 1;
    ups += (stmt.match(/\bdirname\(/gu) ?? []).length;
    // A file's own path (`fileURLToPath(import.meta.url)`, `__filename`): its first step up is its folder.
    if (ofFile && ups > 0) ups--;
    return base - ups;
  };
  for (const stmt of text.split(/[;\n]/u)) {
    const d = left(stmt);
    if (d === null) continue;
    if (d <= 0) return stmt.trim().slice(0, 80);
    const m = /\b(?:const|let|var)\s+([\w$]+)\s*=/u.exec(stmt) ?? /^\s*([\w$]+)\s*=(?!=)/u.exec(stmt);
    if (m) named.set(m[1], d);
  }
  return null;
}

/** A recursive directory walk (or a listing of every file): what a repo-wide guard does. */
export const WALKS = /\breaddir(?:Sync)?\b[\s\S]*\b(?:isDirectory|withFileTypes|recursive\s*:)|\bls-files\b/u;

/** The checkout's files on disk: tracked, and untracked ones not ignored (a new file counts before it is committed). */
export function checkoutFiles(root) {
  const ls = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (ls.status !== 0) throw new Error(`git ls-files failed: ${ls.stderr}`);
  // A file deleted but not staged is still in the index: it is gone all the same (reachesE2e counts it as gone).
  return [...new Set(ls.stdout.split('\0').filter(Boolean))].filter((f) => existsSync(join(root, f))).sort();
}

/** ownerIn's answers, per package list: a selection asks for the same few thousand files again for each path it follows. */
const ownersIn = new WeakMap();

/** The deepest package dir holding a path, from a list of { name, dir } that no longer changes. */
function ownerIn(file, pkgs) {
  let known = ownersIn.get(pkgs);
  if (!known) ownersIn.set(pkgs, (known = new Map()));
  if (known.has(file)) return known.get(file);
  let best;
  for (const p of pkgs) if ((file === p.dir || file.startsWith(`${p.dir}/`)) && (!best || p.dir.length > best.dir.length)) best = p;
  known.set(file, best);
  return best;
}

/** Whether a repo path is a test or test config of the package holding it. Outside every package: no. */
export function isPackageTest(file, pkgs) {
  const owner = ownerIn(file, pkgs);
  return Boolean(owner) && isTestFile(file.slice(owner.dir.length + 1));
}

/**
 * The file graph of a checkout.
 *
 * @param {{ root: string, files?: string[], read?: (path: string) => string | null }} o files: the checkout's files
 *   (checkoutFiles); read: a file's text, null when it can't be read (deleted in the working tree, too large)
 * @returns {{ files: Set<string>, pkgs: { name: string, dir: string, deps: string[] }[],
 *   edges: Map<string, { paths: Set<string>, rootFiles: Set<string>, pkgs: Set<string>, run: Set<string> }> }} paths:
 *   files or folders; rootFiles: quoted root-relative paths, which count only when they name a file
 */
export function fileGraph({ root, files = checkoutFiles(root), read = (p) => readText(join(root, p)) }) {
  const all = new Set(files);
  const manifests = files.filter((f) => f === 'package.json' || f.endsWith('/package.json'));
  const pkgs = [];
  const parsed = new Map();
  for (const m of manifests) {
    let j;
    try {
      j = JSON.parse(read(m) ?? '');
    } catch {
      continue;
    }
    parsed.set(m, j);
    if (m === 'package.json' || typeof j?.name !== 'string') continue;
    const dir = posix.dirname(m);
    pkgs.push({ name: j.name, dir, deps: Object.keys({ ...j.dependencies, ...j.devDependencies, ...j.peerDependencies, ...j.optionalDependencies }), exports: exportsOf(j, dir) });
  }
  const names = new Set(pkgs.map((p) => p.name));
  for (const p of pkgs) p.deps = p.deps.filter((d) => names.has(d));
  const rootFiles = new Set(files.filter((f) => !f.includes('/')));
  const dirs = new Set();
  for (const f of files) for (let i = f.indexOf('/'); i !== -1; i = f.indexOf('/', i + 1)) dirs.add(f.slice(0, i));
  const ownDirsOf = new Map();
  const ownDirs = (owner) => {
    if (!owner) return new Set();
    if (!ownDirsOf.has(owner.dir)) ownDirsOf.set(owner.dir, new Set(files.filter((f) => f.startsWith(`${owner.dir}/`)).map((f) => f.slice(owner.dir.length + 1).split('/')[0])));
    return ownDirsOf.get(owner.dir);
  };
  const edges = new Map();
  for (const f of files) {
    if (!SCAN_EXT.test(f) && !parsed.has(f)) continue;
    const owner = ownerIn(f, pkgs);
    const ctx = { rootFiles, ownDirs: ownDirs(owner) };
    const e = { paths: new Set(), rootFiles: new Set(), pkgs: new Set(), run: new Set() };
    if (parsed.has(f)) {
      const j = parsed.get(f);
      const pkg = pkgs.find((p) => `${p.dir}/package.json` === f);
      for (const d of pkg?.deps ?? []) e.pkgs.add(d);
      for (const s of Object.values(j?.scripts ?? {})) if (typeof s === 'string') for (const p of pathsNamed(f, s, ctx)) e.run.add(p);
      edges.set(f, e);
      continue;
    }
    const raw = read(f);
    if (raw === null) continue;
    const text = withoutComments(raw);
    const norm = (p) => posix.normalize(p).replace(/\/+$/u, '');
    for (const m of text.matchAll(RELATIVE)) {
      const p = norm(posix.join(posix.dirname(f), m[1]));
      if (p && p !== '.' && !p.startsWith('..')) e.paths.add(p);
    }
    for (const m of text.matchAll(REPO_ROOT_JOIN)) e.paths.add(norm([...m[1].matchAll(/['"]([^'"]+)['"]/gu)].map((x) => x[1]).join('/')));
    // Root-relative string literals count as files only (rootFiles): a folder named that way is a label more often than
    // a read (a crate's name); a folder the code really loads is named by a relative path. In backticks, or inside
    // a longer string, a path is prose ("From `apps/watchdog`, …") and not counted.
    for (const m of text.matchAll(ROOT_LITERAL)) if (!ctx.ownDirs.has(m[2].split('/')[0])) e.rootFiles.add(norm(m[2]));
    for (const m of text.matchAll(DOT_RELATIVE)) e.paths.add(posix.normalize(posix.join(posix.dirname(f), m[1])).replace(/\/+$/u, ''));
    const quoted = new Set([...text.matchAll(QUOTED_NAME)].map((m) => m[1]));
    for (const m of text.matchAll(TEMPLATE_DIR)) {
      const dir = posix.normalize(posix.join(posix.dirname(f), m[1])).replace(/\/+$/u, '');
      if (dir.startsWith('..')) continue;
      e.paths.delete(dir);
      for (const q of quoted) {
        const p = `${dir}/${q}${m[2]}`;
        if (all.has(p) || dirs.has(p)) e.paths.add(p);
      }
    }
    for (const m of text.matchAll(PACKAGE_SPECIFIER)) if (names.has(m[1])) e.pkgs.add(m[1] + m[2]);
    edges.set(f, e);
  }
  return { files: all, pkgs, edges };
}

/**
 * What a package.json lets an import by name load: `exports` (a key's targets, conditions included; a `*` pattern its
 * folder), else `main`/`module`; null when it says neither (an app: the whole package counts).
 *
 * @returns {Map<string, string[]> | null} subpath ('.', './derivation') -> repo paths
 */
function exportsOf(j, dir) {
  const out = new Map();
  const targets = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(targets) : []);
  const at = (t) => posix.normalize(posix.join(dir, t.replace(/\*.*$/u, ''))).replace(/\/+$/u, '');
  const e = j?.exports;
  if (typeof e === 'string' || Array.isArray(e)) out.set('.', targets(e).map(at));
  else if (e && typeof e === 'object') {
    const keyed = Object.keys(e).some((k) => k.startsWith('.'));
    if (!keyed) out.set('.', targets(e).map(at));
    else for (const [k, v] of Object.entries(e)) out.set(k.replace(/\*.*$/u, ''), targets(v).map(at));
  } else {
    const main = [j?.main, j?.module].filter((x) => typeof x === 'string');
    if (main.length) out.set('.', main.map(at));
  }
  return out.size ? out : null;
}

function readText(abs) {
  try {
    if (statSync(abs).size > 2 * 1024 * 1024) return null;
    return readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

/** The file a named path stands for, as a specifier resolves it; none for a folder or a missing file. */
export function resolveFile(graph, path) {
  for (const s of RESOLVE_SUFFIXES) if (graph.files.has(path + s)) return [path + s];
  if (path.endsWith('.js')) for (const s of ['.ts', '.tsx']) if (graph.files.has(path.slice(0, -3) + s)) return [path.slice(0, -3) + s];
  return [];
}

/** Every file a named path stands for in the graph: the file (as a specifier resolves it), or a folder's files. */
export function resolveNamed(graph, path, index = folderIndex(graph)) {
  const file = resolveFile(graph, path);
  if (file.length) return file;
  const under = index(path);
  if (!under.length) return [];
  const testDir = path.split('/').some((d) => d === 'test' || d === 'tests' || d.startsWith('test-'));
  return testDir ? under : under.filter((f) => !isPackageTest(f, graph.pkgs));
}

/** The files under a folder, by a sorted scan (memoised per graph). */
function folderIndex(graph) {
  if (graph._folders) return graph._folders;
  const sorted = [...graph.files].sort();
  const memo = new Map();
  graph._folders = (dir) => {
    if (memo.has(dir)) return memo.get(dir);
    const prefix = `${dir}/`;
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] < prefix) lo = mid + 1;
      else hi = mid;
    }
    const out = [];
    for (let i = lo; i < sorted.length && sorted[i].startsWith(prefix); i++) out.push(sorted[i]);
    memo.set(dir, out);
    return out;
  };
  return graph._folders;
}

/** A package's files but its tests and test configs. */
export function packageFiles(graph, name) {
  const p = graph.pkgs.find((x) => x.name === name);
  if (!p) return [];
  return folderIndex(graph)(p.dir).filter((f) => ownerIn(f, graph.pkgs) === p && !isTestFile(f.slice(p.dir.length + 1)));
}

/**
 * What an import by name (`@hana-id/core`, `@hana-id/core/derivation`) loads first: the export's targets (every
 * export's, for a subpath the package doesn't list) and its package.json; a package without exports or main, every file
 * of it but its tests (packageFiles).
 */
export function packageEntries(graph, specifier) {
  const name = specifier.split('/').slice(0, 2).join('/');
  const p = graph.pkgs.find((x) => x.name === name);
  if (!p) return [];
  if (!p.exports) return packageFiles(graph, name);
  const sub = `.${specifier.slice(name.length)}`;
  const listed = p.exports.get(sub) ?? [...p.exports.entries()].find(([k]) => k.endsWith('/') && sub.startsWith(k))?.[1];
  const index = folderIndex(graph);
  const paths = listed ?? [...p.exports.values()].flat();
  return [`${p.dir}/package.json`, ...paths.flatMap((t) => resolveNamed(graph, t, index))];
}

/**
 * The closure of some starting paths: every file they reach, and the packages named by import on the way. With
 * `intoPackages`, a package named is followed into its files (packageFiles); without, it is only collected.
 *
 * @returns {{ files: Set<string>, pkgs: Set<string> }}
 */
export function closure(graph, starts, { intoPackages = true } = {}) {
  const index = folderIndex(graph);
  const files = new Set();
  const pkgs = new Set();
  const queue = [];
  const addFile = (f) => {
    if (files.has(f)) return;
    files.add(f);
    queue.push(f);
  };
  const seen = new Set();
  const addPkg = (spec) => {
    if (seen.has(spec)) return;
    seen.add(spec);
    pkgs.add(spec.split('/').slice(0, 2).join('/'));
    if (intoPackages) for (const f of packageEntries(graph, spec)) addFile(f);
  };
  for (const s of starts) {
    const r = resolveNamed(graph, s, index);
    if (r.length) for (const f of r) addFile(f);
    // A path that names no file (deleted, generated) still counts as itself.
    else files.add(s);
  }
  while (queue.length) {
    const e = graph.edges.get(queue.pop());
    if (!e) continue;
    for (const p of e.paths) for (const f of resolveNamed(graph, p, index)) addFile(f);
    for (const p of e.rootFiles) for (const f of resolveFile(graph, p)) addFile(f);
    for (const n of e.pkgs) addPkg(n);
  }
  return { files, pkgs };
}

/** The Playwright suite's package. */
export const E2E_DIR = 'apps/e2e';

/** apps/e2e's own unit tests (vitest: test/, its config), which the Playwright run never loads. */
export const isE2eUnitTest = (file) => file.startsWith(`${E2E_DIR}/test/`) || file === `${E2E_DIR}/vitest.config.ts`;

/** Where the Playwright run starts: every file of apps/e2e but its unit tests and its docs. */
export function e2eSeeds(graph) {
  return [...graph.files].filter((f) => f.startsWith(`${E2E_DIR}/`) && !isE2eUnitTest(f) && !f.endsWith('.md'));
}

/** Every file the Playwright stack imports, builds, serves or reads (its specs, fixtures, server and builds). */
export function e2eReach(graph) {
  return closure(graph, e2eSeeds(graph)).files;
}
