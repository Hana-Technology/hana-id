// What a changed file can reach (scripts/change-reach.mjs): the edges it reads from a file (relative paths, `${…}`
// folders, whole root-relative literals and not prose, imports of workspace packages by their exports, package.json
// scripts kept apart, JSON as leaves) on a synthetic checkout, and the closures built from them.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';

type Edges = { paths: Set<string>; rootFiles: Set<string>; pkgs: Set<string>; run: Set<string> };
type Graph = { files: Set<string>; pkgs: { name: string; dir: string; deps: string[] }[]; edges: Map<string, Edges> };
const R = (await import(pathToFileURL(join(repoRoot, 'scripts', 'change-reach.mjs')).href)) as {
  fileGraph(o: { root: string; files?: string[]; read?: (p: string) => string | null }): Graph;
  closure(g: Graph, starts: string[], o?: { intoPackages?: boolean }): { files: Set<string>; pkgs: Set<string> };
  packageEntries(g: Graph, specifier: string): string[];
  e2eSeeds(g: Graph): string[];
  e2eReach(g: Graph): Set<string>;
  isPackageTest(file: string, pkgs: { name: string; dir: string }[]): boolean;
  isE2eUnitTest(file: string): boolean;
};

/** A checkout from a map of path -> text. */
function graphOf(tree: Record<string, string>): Graph {
  return R.fileGraph({ root: '/nowhere', files: Object.keys(tree).sort(), read: (p) => tree[p] ?? null });
}
const sorted = (s: Iterable<string>) => [...s].sort();

const TREE: Record<string, string> = {
  'apps/e2e/package.json': JSON.stringify({ name: '@hana-id/e2e', scripts: { typecheck: 'tsx ../../packages/lib/scripts/gen.ts && tsc' }, dependencies: { '@hana-id/lib': 'workspace:*' } }),
  'apps/e2e/src/main.ts': [
    "import { a } from './util.ts';",
    "import { lib } from '@hana-id/lib';",
    "const SRC = (app: string, path: string) => new URL(`../../${app}/src/${path}`, import.meta.url).href;",
    "await import(SRC('api', 'index.ts'));",
    "const art = new URL('../../../contracts/delegate/artifacts/D.json', import.meta.url);",
    "const label = 'contracts/crate/src/lib.rs';",
    "const prose = \"From `apps/watchdog`, deploy it\";",
    "const dirLabel = 'apps/watchdog';",
  ].join('\n'),
  'apps/e2e/src/util.ts': 'export const a = 1;',
  'apps/e2e/test/unit.test.ts': "import '../../../scripts/check.ts';",
  'apps/e2e/vitest.config.ts': "export default { test: { include: ['test/**'] } };",
  'apps/api/package.json': JSON.stringify({ name: '@hana-id/api' }),
  'apps/api/src/index.ts': "import { b } from './b.ts';",
  'apps/api/src/b.ts': "import { lib } from '@hana-id/lib/sub';",
  'apps/api/scripts/dev.ts': "import '../../../scripts/deploy.ts';",
  'apps/watchdog/package.json': JSON.stringify({ name: '@hana-id/watchdog' }),
  'apps/watchdog/src/index.ts': '',
  'packages/lib/package.json': JSON.stringify({ name: '@hana-id/lib', exports: { '.': './src/index.ts', './sub': { types: './src/sub.d.ts', import: './src/sub.ts' } }, scripts: { build: 'tsx ../../scripts/build.ts' } }),
  'packages/lib/src/index.ts': "export const lib = 1; // see '../../../scripts/old.ts'",
  'packages/lib/src/sub.ts': "import './helper';",
  'packages/lib/src/helper.ts': '',
  'packages/lib/scripts/gen.ts': "import '../../../scripts/genlib.ts';",
  'packages/lib/test/helpers.ts': '',
  'contracts/delegate/artifacts/D.json': JSON.stringify({ source: '../src/D.sol', path: 'contracts/delegate/src/D.sol' }),
  'contracts/delegate/src/D.sol': '',
  'contracts/crate/src/lib.rs': '',
  'scripts/package.json': JSON.stringify({ name: '@hana-id/scripts' }),
  'scripts/build.ts': '',
  'scripts/check.ts': '',
  'scripts/deploy.ts': '',
  'scripts/genlib.ts': '',
  'scripts/old.ts': '',
};

describe('edges', () => {
  const g = graphOf(TREE);

  it('reads the workspace packages, with their workspace dependencies and exports', () => {
    expect(g.pkgs.map((p) => p.name).sort()).toEqual(['@hana-id/api', '@hana-id/e2e', '@hana-id/lib', '@hana-id/scripts', '@hana-id/watchdog']);
    expect(g.pkgs.find((p) => p.name === '@hana-id/e2e')?.deps).toEqual(['@hana-id/lib']);
  });

  it('a file names its relative imports, the `${…}` folders the file quotes a name for, and whole root-relative literals', () => {
    const e = g.edges.get('apps/e2e/src/main.ts')!;
    expect(sorted(e.paths)).toEqual(['apps/api/src', 'apps/e2e/src/util.ts', 'contracts/delegate/artifacts/D.json']);
    // A quoted label stays a file reference; prose in backticks, or inside a longer string, is not one.
    expect(sorted(e.rootFiles)).toEqual(['apps/watchdog', 'contracts/crate/src/lib.rs']);
    expect(sorted(e.pkgs)).toEqual(['@hana-id/lib']);
  });

  it('a package.json names its workspace dependencies; the paths its scripts name are kept apart', () => {
    const e = g.edges.get('packages/lib/package.json')!;
    expect(sorted(e.run)).toEqual(['scripts/build.ts']);
    expect(sorted(e.paths)).toEqual([]);
    expect(sorted(g.edges.get('apps/e2e/package.json')!.pkgs)).toEqual(['@hana-id/lib']);
  });

  it('JSON other than package.json is a leaf; comments name nothing', () => {
    expect(g.edges.has('contracts/delegate/artifacts/D.json')).toBe(false);
    expect(sorted(g.edges.get('packages/lib/src/index.ts')!.paths)).toEqual([]);
  });

  it('only an import names a package: from, import(), require(), a mock', () => {
    const h = graphOf({
      'a/package.json': JSON.stringify({ name: '@hana-id/a' }),
      'a/x.ts': "import { y } from '@hana-id/b';\nconst c = await import('@hana-id/c');\nrequire('@hana-id/d');\nvi.mock('@hana-id/e/sub');\nconst filter = ['--filter', '@hana-id/f'];",
      ...Object.fromEntries(['b', 'c', 'd', 'e', 'f'].map((n) => [`${n}/package.json`, JSON.stringify({ name: `@hana-id/${n}` })])),
    });
    expect(sorted(h.edges.get('a/x.ts')!.pkgs)).toEqual(['@hana-id/b', '@hana-id/c', '@hana-id/d', '@hana-id/e/sub']);
  });
});

describe('closures', () => {
  const g = graphOf(TREE);

  it('an import by name loads the export it names (or every export) and what those import, not the package\'s scripts', () => {
    expect(sorted(R.packageEntries(g, '@hana-id/lib/sub'))).toEqual(['packages/lib/package.json', 'packages/lib/src/sub.ts']);
    expect(sorted(R.packageEntries(g, '@hana-id/lib/unlisted'))).toEqual(['packages/lib/package.json', 'packages/lib/src/index.ts', 'packages/lib/src/sub.ts']);
    // An app without exports: every file of it but its tests.
    expect(sorted(R.packageEntries(g, '@hana-id/api'))).toEqual(['apps/api/package.json', 'apps/api/scripts/dev.ts', 'apps/api/src/b.ts', 'apps/api/src/index.ts']);
  });

  it("the Playwright reach: apps/e2e's files but its unit tests, and what they import, load or name as a file", () => {
    expect(sorted(R.e2eSeeds(g))).toEqual(['apps/e2e/package.json', 'apps/e2e/src/main.ts', 'apps/e2e/src/util.ts']);
    expect(sorted(R.e2eReach(g))).toEqual([
      'apps/api/src/b.ts',
      'apps/api/src/index.ts',
      'apps/e2e/package.json',
      'apps/e2e/src/main.ts',
      'apps/e2e/src/util.ts',
      'contracts/crate/src/lib.rs',
      'contracts/delegate/artifacts/D.json',
      'packages/lib/package.json',
      'packages/lib/src/helper.ts',
      'packages/lib/src/index.ts',
      'packages/lib/src/sub.ts',
    ]);
  });

  it('without following packages, a closure collects the packages it imports', () => {
    const c = R.closure(g, ['apps/api/src'], { intoPackages: false });
    expect(sorted(c.files)).toEqual(['apps/api/src/b.ts', 'apps/api/src/index.ts']);
    expect(sorted(c.pkgs)).toEqual(['@hana-id/lib']);
  });

  it('a named folder is its files but their tests, unless it is a test folder', () => {
    expect(sorted(R.closure(g, ['packages/lib']).files)).not.toContain('packages/lib/test/helpers.ts');
    expect(sorted(R.closure(g, ['packages/lib/test']).files)).toEqual(['packages/lib/test/helpers.ts']);
    // A path that names no file (deleted, generated) counts as itself.
    expect(sorted(R.closure(g, ['packages/lib/gone.ts']).files)).toEqual(['packages/lib/gone.ts']);
  });

  it('tells unit tests, apps/e2e\'s own included, from the rest', () => {
    expect(R.isPackageTest('packages/lib/test/helpers.ts', g.pkgs)).toBe(true);
    expect(R.isPackageTest('apps/e2e/vitest.config.ts', g.pkgs)).toBe(true);
    expect(R.isPackageTest('scripts/check.ts', g.pkgs)).toBe(false);
    expect(R.isPackageTest('docs/a.md', g.pkgs)).toBe(false);
    expect(R.isE2eUnitTest('apps/e2e/test/unit.test.ts')).toBe(true);
    expect(R.isE2eUnitTest('apps/e2e/vitest.config.ts')).toBe(true);
    expect(R.isE2eUnitTest('apps/e2e/tests/login.spec.ts')).toBe(false);
  });
});
