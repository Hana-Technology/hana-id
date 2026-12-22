import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GUIDE_APP_PACKAGES, GUIDE_APP_PARTS, GUIDE_PARTS, SDK_PACKAGES, codeBlocks, fencedBlocks, fileListProblems, guideAppFiles, guideModule, docPathProblems, internalWordingProblems, localPathProblems, manifestProblems, sampleModule, scriptCommentProblems, typeCommentProblems } from '../lib/pack-check.ts';
import { buildPackage, outDirOf, publishedJs, rewriteDtsSpecifiers, sameCode } from '../lib/sdk-build.ts';
import { UNRELEASED_SDK_MINIMUMS, checkSdkMinimums, checkVersion, setSdkVersion, withPackageVersion, withVersionConstant } from '../lib/sdk-version.ts';

const [core, web] = SDK_PACKAGES;

describe('rewriteDtsSpecifiers', () => {
  it('rewrites relative .ts/.tsx specifiers in from, export-from, import() and side-effect imports', () => {
    const text = [
      "export * from './a.ts';",
      'export { b } from "../b/index.ts";',
      "import type { C } from './c.tsx';",
      "export type D = import('./d.ts').D;",
      "import './e.mts';",
      "export * from './f.cts';",
    ].join('\n');
    expect(rewriteDtsSpecifiers(text)).toBe(
      [
        "export * from './a.js';",
        'export { b } from "../b/index.js";',
        "import type { C } from './c.js';",
        "export type D = import('./d.js').D;",
        "import './e.mjs';",
        "export * from './f.cjs';",
      ].join('\n'),
    );
  });

  it('leaves package specifiers, .js specifiers, .d.ts references and non-import text alone', () => {
    const text = [
      "import { x } from '@hana-id/core';",
      "import { y } from 'some-pkg/file.ts';",
      "export * from './already.js';",
      "export * from './types.d.ts';",
      "/** Reads './config.ts' at build time. */",
      "export declare const name = './x.ts';",
    ].join('\n');
    expect(rewriteDtsSpecifiers(text)).toBe(text);
  });
});

describe('publishedJs', () => {
  it('takes comments out, and the lines they stood alone on', () => {
    expect(publishedJs('// a\n/* b\n b */\nconst x = 1; // c\n  /** d */\nf(/* e */ x, /* f */ 2);\nconst o = {\n  // g\n};\n// end')).toBe('const x = 1;\nf(x, 2);\nconst o = {\n};\n');
  });

  it('leaves comment-like text in strings, templates and regular expressions', () => {
    const js = "const a = 'https://x // y';\nconst b = `/* ${a /* gone */} // */`;\nconst c = /\\/\\*[/*]/u.test(a) ? 1 / 2 : a / 2;\n";
    expect(publishedJs(js)).toBe(js.replace(' /* gone */}', ' }'));
  });

  it('keeps the code the same where a comment separates tokens or ends a line', () => {
    expect(publishedJs('const/**/x = 1;\n')).toBe('const x = 1;\n');
    expect(publishedJs('function f() { return /* a\n b */ 1; }\n')).toContain('return \n');
  });

  // Every line terminator ends a `return` (automatic semicolons), so a comment that holds one leaves one behind.
  it.each([['\\n', '\n'], ['\\r', '\r'], ['\\r\\n', '\r\n'], ['U+2028', '\u2028'], ['U+2029', '\u2029']])('keeps what a comment holding %s does to the code', (_name, br) => {
    const js = `function f() { return /* a${br} b */ 1; }`;
    const run = (code: string): unknown => (new Function(`${code}; return f();`) as () => unknown)();
    expect(run(js)).toBeUndefined();
    expect(run(publishedJs(js))).toBeUndefined();
    expect(publishedJs(`a();${br}// b${br}c();${br}`)).toBe(`a();${br}c();${br}`);
  });

  it('compares line breaks between tokens as well as the tokens', () => {
    for (const br of ['\n', '\r', '\u2028', '\u2029']) {
      expect(sameCode(`function f() { return /* a${br} b */ 1; }`, 'function f() { return 1; }')).toBe(false);
      expect(sameCode(`function f() { return /* a${br} b */ 1; }`, 'function f() { return \n1; }')).toBe(true);
    }
    expect(sameCode('f(1);', 'f(2);')).toBe(false);
    expect(sameCode('// a\nf(1); // b\n', 'f(1);')).toBe(true);
  });

  it('keeps licence notices and bundler annotations', () => {
    const js = [
      '/*! Header */',
      '/*\n * Copyright (c) 2025 NEAR One Limited; MIT licensed.\n */',
      '/** @license MIT */',
      '/**\n * A port.\n * @preserve\n */',
      '// SPDX-License-Identifier: MIT',
      'export const a = /* @__PURE__ */ f();',
      'export const b = /*#__PURE__*/ f();',
      '/* @__NO_SIDE_EFFECTS__ */',
      'export function g() { }',
      "export const c = () => import(/* webpackIgnore: true */ /* @vite-ignore */ './c.js');",
      '',
    ].join('\n');
    expect(publishedJs(js)).toBe(js);
  });

  it('takes out an ordinary comment that only mentions one', () => {
    for (const c of ['// see the Copyright page', '/* the notice (Copyright (c) 2025 X) is elsewhere */', '/* webpackFoo is not set here */', '// why @license is missing', '/* add @__PURE__ here one day */', '/* no @vite-ignore: a note */', '// the SPDX-License-Identifier line']) {
      expect(publishedJs(`${c}\nf();\n`), c).toBe('f();\n');
    }
  });
});

describe('buildPackage', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** A tiny package under scripts/ (so `typescript` resolves from scripts' own install). */
  function fixture(tsconfig: object): string {
    const dir = mkdtempSync(join(import.meta.dirname, '..', '.tmp-sdk-build-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', type: 'module' }));
    writeFileSync(join(dir, 'src', 'a.ts'), "export const a = 1;\n");
    writeFileSync(join(dir, 'src', 'index.ts'), "export * from './a.ts';\nexport type A = typeof import('./a.ts').a;\n");
    writeFileSync(join(dir, 'tsconfig.build.json'), JSON.stringify(tsconfig));
    return dir;
  }
  // `lib` and `skipLibCheck`: the fixture's two small files need no DOM and no check of TypeScript's own declarations,
  // which were nearly all of each compile's time (65 files, 0.7–1 s of checking on a loaded machine; 59 files and none
  // with these). What buildPackage does with the output, which these tests are about, is the same.
  const options = {
    target: 'ES2022',
    lib: ['ES2022'],
    skipLibCheck: true,
    module: 'ESNext',
    moduleResolution: 'Bundler',
    strict: true,
    allowImportingTsExtensions: true,
    rewriteRelativeImportExtensions: true,
    declaration: true,
    rootDir: 'src',
    types: [],
  };

  // Each buildPackage runs tsc twice (its config, then the build), a Node process loading TypeScript each time: about
  // 0.2–0.45 s a test alone, and 2–3.6 s with five runs side by side beside 32 CPU burners (load average about 280;
  // 4.7–6.3 s, past vitest's 5 s, before the fixture's `lib` and `skipLibCheck`). The processes are the subject (the
  // release build runs the real compiler), so these two get a limit of their own, 30 s (about eight times the
  // slowest run seen; D956).
  const TSC_TEST_MS = 30_000;

  it('cleans the outDir, emits JS without its notes and declarations with their JSDoc, and fixes the declarations', { timeout: TSC_TEST_MS }, () => {
    const dir = fixture({ compilerOptions: { ...options, outDir: 'dist' }, include: ['src'] });
    writeFileSync(join(dir, 'src', 'a.ts'), '/*! Licence. */\n// The Tech Lead checked it (D1112).\n/** One. */\nexport const a = /* @__PURE__ */ Number(1); // M5 plan\n');
    mkdirSync(join(dir, 'dist'));
    writeFileSync(join(dir, 'dist', 'stale.js'), '');
    expect(buildPackage(dir)).toEqual(['dist/a.d.ts', 'dist/a.js', 'dist/index.d.ts', 'dist/index.js']);
    expect(() => readFileSync(join(dir, 'dist', 'stale.js'))).toThrow();
    expect(readFileSync(join(dir, 'dist', 'a.js'), 'utf8')).toBe('/*! Licence. */\nexport const a = /* @__PURE__ */ Number(1);\n');
    const declared = readFileSync(join(dir, 'dist', 'a.d.ts'), 'utf8');
    expect(declared).toContain('/** One. */\nexport declare const a: number;');
    expect(declared).not.toContain('Tech Lead');
    expect(readFileSync(join(dir, 'dist', 'index.js'), 'utf8')).toContain('"./a.js"');
    const dts = readFileSync(join(dir, 'dist', 'index.d.ts'), 'utf8');
    expect(dts).toContain("from './a.js'");
    expect(dts).toContain("import('./a.js')");
  });

  it('refuses a config that emits anything but JavaScript and declarations (a source map)', { timeout: TSC_TEST_MS }, () => {
    const dir = fixture({ compilerOptions: { ...options, outDir: 'dist', sourceMap: true }, include: ['src'] });
    expect(() => buildPackage(dir)).toThrow(/a\.js\.map: only \.js and \.d\.ts are published/u);
  });

  it('fails on a type error, and refuses an outDir that is the package itself or outside it', { timeout: TSC_TEST_MS }, () => {
    const bad = fixture({ compilerOptions: { ...options, outDir: 'dist', noEmitOnError: true }, include: ['src'] });
    writeFileSync(join(bad, 'src', 'a.ts'), 'export const a: number = "x";\n');
    expect(() => buildPackage(bad)).toThrow(/TS2322/u);
    expect(() => outDirOf(fixture({ compilerOptions: { ...options, outDir: '.' }, files: ['src/index.ts'] }))).toThrow(/is not inside/u);
    expect(() => outDirOf(fixture({ compilerOptions: { ...options, outDir: '../elsewhere' }, files: ['src/index.ts'] }))).toThrow(/is not inside/u);
  });
});

describe('fileListProblems', () => {
  const ok = ['README.md', 'package.json', 'dist/index.js', 'dist/index.d.ts', 'dist/decode/index.js'];

  it('accepts dist JavaScript and declarations plus package.json, README.md and LICENSE', () => {
    expect(fileListProblems(core, ok)).toEqual([]);
    expect(fileListProblems(core, [...ok, 'LICENSE'])).toEqual([]);
    expect(fileListProblems(web, ['README.md', 'package.json', 'dist/lib/index.js', 'dist/lib/index.d.ts'])).toEqual([]);
  });

  it('names forbidden files with the reason, and anything else outside the allowlist', () => {
    const files = [
      ...ok,
      '.secrets/relayer.json',
      '.env',
      '.dev.vars',
      'envs/sandbox-dev.json',
      'dist/test/x.js',
      'dist/x.test.js',
      'fixtures/a.json',
      'src/index.ts',
      'dist/pages/sandbox-dev/vault/index.html',
      'tsconfig.json',
      'dist/extra.css',
      'LICENSE.txt',
      'dist/index.js.map',
    ];
    expect(fileListProblems(core, files)).toEqual([
      '@hana-id/core: .secrets/relayer.json is a .secrets file',
      '@hana-id/core: .env is an env/dev-vars file',
      '@hana-id/core: .dev.vars is an env/dev-vars file',
      '@hana-id/core: envs/sandbox-dev.json is a raw envs/*.json manifest',
      '@hana-id/core: dist/test/x.js is a test or fixture file',
      '@hana-id/core: dist/x.test.js is a test file',
      '@hana-id/core: fixtures/a.json is a test or fixture file',
      '@hana-id/core: src/index.ts is a source file',
      '@hana-id/core: dist/pages/sandbox-dev/vault/index.html is a Hana page bundle (served by Hana, never packed)',
      '@hana-id/core: unexpected file tsconfig.json',
      '@hana-id/core: unexpected file dist/extra.css',
      '@hana-id/core: unexpected file LICENSE.txt',
      '@hana-id/core: dist/index.js.map is a source map (it carries the sources, with their internal notes)',
    ]);
    // web's build is dist/lib: a file directly in dist/ is unexpected.
    expect(fileListProblems(web, ['README.md', 'package.json', 'dist/lib/index.js', 'dist/lib/index.d.ts', 'dist/index.js'])).toEqual(['@hana-id/web: unexpected file dist/index.js']);
  });

  it('requires package.json, README.md and the root entry', () => {
    expect(fileListProblems(core, ['dist/other.js'])).toEqual([
      '@hana-id/core: package.json is missing',
      '@hana-id/core: README.md is missing',
      '@hana-id/core: dist/index.js is missing',
      '@hana-id/core: dist/index.d.ts is missing',
    ]);
  });
});

describe('manifestProblems', () => {
  const files = ['package.json', 'README.md', 'LICENSE', 'dist/lib/index.js', 'dist/lib/index.d.ts'];
  const good = {
    name: '@hana-id/web',
    version: '0.1.0',
    license: 'Apache-2.0',
    type: 'module',
    sideEffects: false,
    engines: { node: '>=22' },
    exports: { '.': { types: './dist/lib/index.d.ts', import: './dist/lib/index.js' }, './package.json': './package.json' },
    dependencies: { '@hana-id/core': '^0.1.0' },
  };

  it('accepts a packed manifest', () => {
    expect(manifestProblems(web, good, files, '0.1.0')).toEqual([]);
  });

  it('names each problem', () => {
    const bad = {
      ...good,
      version: '0.0.0',
      type: 'commonjs',
      sideEffects: true,
      engines: {},
      exports: { '.': { import: './src/index.ts', types: './src/index.ts' }, './x': './dist/lib/x.js' },
      dependencies: { '@hana-id/core': 'workspace:^' },
    };
    expect(manifestProblems(web, bad, files, '0.1.0')).toEqual([
      '@hana-id/web: version "0.0.0" is not the release version 0.1.0',
      '@hana-id/web: type is not "module"',
      '@hana-id/web: sideEffects is not false',
      '@hana-id/web: engines.node is missing',
      '@hana-id/web: the workspace: protocol was not rewritten',
      '@hana-id/web: exports["."]: "types" must come first',
      '@hana-id/web: exports["./x"] lacks types/import',
      '@hana-id/web: exports names ./src/index.ts, which is not in the tarball',
      '@hana-id/web: exports names ./src/index.ts, which is not in the tarball',
      '@hana-id/web: exports names ./dist/lib/x.js, which is not in the tarball',
      '@hana-id/web: dependencies.@hana-id/core is "workspace:^", not ^0.1.0',
    ]);
    expect(manifestProblems(web, { ...good, name: '@hana-id/other', dependencies: { '@hana-id/core': '0.1.0' } }, files, '0.1.0')).toEqual([
      '@hana-id/web: name is "@hana-id/other"',
      '@hana-id/web: dependencies.@hana-id/core is "0.1.0", not ^0.1.0',
    ]);
  });

  it('matches the license field to the LICENSE file: shipped for a licence, absent for UNLICENSED', () => {
    const noLicenseFile = files.filter((f) => f !== 'LICENSE');
    expect(manifestProblems(web, { ...good, license: 'UNLICENSED' }, noLicenseFile, '0.1.0')).toEqual([]);
    expect(manifestProblems(web, good, noLicenseFile, '0.1.0')).toEqual(['@hana-id/web: license is "Apache-2.0" but LICENSE is not in the tarball']);
    expect(manifestProblems(web, { ...good, license: 'UNLICENSED' }, files, '0.1.0')).toEqual(['@hana-id/web: license is UNLICENSED but the tarball has a LICENSE file']);
    const { license: _omit, ...unlicensed } = good;
    expect(manifestProblems(web, unlicensed, files, '0.1.0')).toEqual(['@hana-id/web: license is missing']);
  });
});

describe('internalWordingProblems', () => {
  const found = (text: string, file = 'dist/a.d.ts') => internalWordingProblems('@hana-id/core', file, text);

  it('refuses the Tech Lead, decision numbers, sign-offs and plan references', () => {
    for (const [text, what] of [
      ['the Tech Lead checked it on 2026-12-22', 'the Tech Lead'],
      ['const ROWS_FOR_TECH_LEAD = 1', 'the Tech Lead'],
      ['awaiting sign-off', 'a sign-off'],
      ['as decided (D1112)', 'a decision number'],
      ['D71/D72', 'a decision number'],
      ['the M5 plan', 'a plan reference'],
      ['the opt-in (M3c)', 'a plan reference'],
      ['plan section 7', 'a plan reference'],
      ['Sui phase 3', 'a plan reference'],
      ['question 13', 'a plan reference'],
      ["piece B's own", 'a plan reference'],
      ["on the plan's list", 'a plan reference'],
      ['signed off by us', 'a sign-off'],
      ['who signs off', 'a sign-off'],
      ['read by a person', 'who checked it'],
      ['TODO: tidy', 'a to-do'],
      ['FIXME later', 'a to-do'],
      ['since PR 691', 'a pull request'],
      ['(PR #7)', 'a pull request'],
      ['see decision 1112', 'a decision number'],
      ['asked Mark Jones', 'a staff name'],
      ['signer: Ting Tze Chuen', 'a staff name'],
    ] as const) {
      expect(found(text), text).toEqual([`@hana-id/core: dist/a.d.ts names ${what}: ${text}`]);
    }
  });

  it('finds a note in every kind of file, a source map too, and one broken over two lines', () => {
    for (const file of ['dist/a.js', 'dist/a.d.ts', 'README.md', 'package.json', 'LICENSE']) expect(found('Checked by the Tech Lead.', file)).toHaveLength(1);
    expect(found('/**\n * off the list awaiting the Tech\n * Lead and on\n */')).toHaveLength(1);
    expect(found('// see Sui phase\n// 3\n')).toHaveLength(1);
    expect(found('/**\n * as decided in D11\n * 12\n */')).toHaveLength(1);
    expect(found('// as decided, D-\n// 1112\n')).toHaveLength(1);
    expect(found('/**\n * awaiting sign-\n * off\n */')).toHaveLength(1);
    expect(found('// signed\n// off\n')).toHaveLength(1);
    const map = JSON.stringify({ version: 3, sources: ['../src/a.ts'], sourcesContent: ['// checked by the Tech\n// Lead (D1172)\nexport const a = 1;\n'] });
    expect(found(map, 'dist/a.js.map').map((p) => p.split(': ')[1])).toEqual(['dist/a.js.map names the Tech Lead', 'dist/a.js.map names a decision number']);
  });

  it('leaves encoded data, the allowed code and ordinary words alone', () => {
    expect(found(`'${'Ab1+'.repeat(8)}/D123/${'x9Z='.repeat(4)}'`)).toEqual([]);
    expect(found("'0xD1234567890abcdefD123'; '6F9619FF-D123-D011-B42D-00C04FC964FF'")).toEqual([]);
    expect(found("KNOWN_TOKENS_AWAITING_TECH_LEAD; waitsOn: ['M5f']; type W = 'S5' | \"M5f\";")).toEqual([]);
    expect(found('the free plan; per-phase ms; pieces of text; a question; technical leads; design offset')).toEqual([]);
    expect(found('Apple M1; signed off-chain; sign offline; raw signing off; a person approved it; the PR agency; your decision; PRs; 3D 1080')).toEqual([]);
    expect(found("export const PROGRAM_SIGNER = 'Ting Tze Chuen'; export declare const PROGRAM_SIGNER: \"Ting Tze Chuen\";")).toEqual([]);
  });

  it('allows only the exact text: the same words in a note are still refused', () => {
    expect(found('KNOWN_TOKENS_AWAITING_TECH_LEAD: rows awaiting the Tech Lead')).toHaveLength(1);
    expect(found('the vault part (piece M5f)')).toHaveLength(1);
  });
});

describe('docPathProblems', () => {
  it('refuses a repo docs path in a README and package.json, but not in a web address', () => {
    expect(docPathProblems('@hana-id/core', 'README.md', 'Read docs/security.md.\nFine.')).toEqual(['@hana-id/core: README.md names a path in our docs: Read docs/security.md.']);
    expect(docPathProblems('@hana-id/core', 'package.json', '{\n  "x": "see docs/operations.md"\n}')).toHaveLength(1);
    expect(docPathProblems('@hana-id/core', 'README.md', 'https://example.com/docs/start and @mysten/docs/a')).toEqual([]);
    expect(docPathProblems('@hana-id/core', 'dist/a.js', "'docs/program-reviews/'")).toEqual([]);
  });
});

describe('scriptCommentProblems', () => {
  it('refuses a comment in packed JavaScript, whatever it says, but not a licence notice', () => {
    expect(scriptCommentProblems('@hana-id/core', 'dist/a.js', '// a redirect nobody explained\nexport const a = 1;\n')).toEqual(['@hana-id/core: dist/a.js has a comment that is neither a licence notice nor a bundler annotation']);
    expect(scriptCommentProblems('@hana-id/core', 'dist/a.js', '/*! MIT */\nexport const a = 1;\n')).toEqual([]);
    expect(scriptCommentProblems('@hana-id/core', 'dist/a.d.ts', '/** Docs. */\nexport declare const a = 1;\n')).toEqual([]);
  });
});

describe('localPathProblems', () => {
  it('finds the checkout or home directory baked into a file', () => {
    const paths = ['/Users/me/hana-id', '/Users/me'];
    expect(localPathProblems('@hana-id/core', 'dist/a.js', 'const p = "/Users/me/hana-id/envs";', paths)).toEqual([
      '@hana-id/core: dist/a.js contains the local path /Users/me/hana-id',
      '@hana-id/core: dist/a.js contains the local path /Users/me',
    ]);
    expect(localPathProblems('@hana-id/core', 'dist/a.js', 'export const a = 1;', paths)).toEqual([]);
    expect(localPathProblems('@hana-id/core', 'dist/a.js', 'a/b', ['/'])).toEqual([]);
  });
});

describe('typeCommentProblems', () => {
  const dts = (body: string) => typeCommentProblems('@hana-id/web', 'dist/a.d.ts', body);

  it('finds a decision number, a repo doc, a batch or a build plan in a declaration comment', () => {
    expect(dts('/** The cap (D428). */\nexport declare const a: 1;')).toEqual(['@hana-id/web: dist/a.d.ts has an internal reference in a comment: /** The cap (D428). */']);
    expect(dts('/**\n * See docs/integration.md "Support".\n */')).toHaveLength(1);
    expect(dts('    /** Batch C15: the Support ID. */')).toHaveLength(1);
    expect(dts(' * build plan batch 8b')).toHaveLength(1);
    expect(dts(' * as apps/api does it')).toHaveLength(1);
  });

  it('finds a build piece and a contract layout version', () => {
    expect(dts('    /** By name (piece 6-3). */')).toEqual(['@hana-id/web: dist/a.d.ts has an internal reference in a comment: /** By name (piece 6-3). */']);
    expect(dts(' * Piece 6: a passkey.')).toHaveLength(1);
    expect(dts(' * The removal (contract layout v7).')).toHaveLength(1);
    // Ordinary words are not references.
    expect(dts(' * One piece of the answer; the layout of the page.')).toEqual([]);
    expect(dts(' * A piece-wise copy, layout version 2 of the view.')).toEqual([]);
  });

  it('finds a four-digit decision number too', () => {
    expect(dts('    /** Quiet sign-in (D1009): the wallet loads. */')).toEqual([
      '@hana-id/web: dist/a.d.ts has an internal reference in a comment: /** Quiet sign-in (D1009): the wallet loads. */',
    ]);
    expect(dts(' * (D1020, D1013)')).toHaveLength(1);
    expect(dts(' * D10000 is not a decision number')).toEqual([]);
  });

  it('finds one in a comment after code, and a pointer to a comment that is not published', () => {
    expect(dts('export declare const a: 1; // see docs/security.md')).toEqual(['@hana-id/web: dist/a.d.ts has an internal reference in a comment: // see docs/security.md']);
    expect(dts('export declare function f(/* as in docs/api.md */ a: 1): void;')).toHaveLength(1);
    expect(dts("export declare const a: 'https://x.dev/docs/a'; // fine")).toEqual([]);
    for (const c of ['(SECURITY above)', '(see the module comment)', '(see the top of this file)', "(see the file's head)", '(layout in the header)']) expect(dts(`/** Decodes ${c}. */`), c).toHaveLength(1);
  });

  it('leaves code, ordinary words and other files alone', () => {
    expect(dts('export declare const D428: number;')).toEqual([]);
    expect(dts('/** A Deposit of 100 units, with HD wallets. */')).toEqual([]);
    expect(typeCommentProblems('@hana-id/web', 'dist/a.js', '/** D428 */')).toEqual([]);
  });
});

describe('SDK_PACKAGES', () => {
  it('lists the four packages in dependency order, with the outDir each tsconfig.build.json sets', () => {
    const root = join(import.meta.dirname, '..', '..');
    expect(SDK_PACKAGES.map((p) => p.name)).toEqual(['@hana-id/core', '@hana-id/web', '@hana-id/react', '@hana-id/sodax']);
    for (const p of SDK_PACKAGES) {
      const pkg = JSON.parse(readFileSync(join(root, p.dir, 'package.json'), 'utf8')) as { name: string; files: string[] };
      expect(pkg.name).toBe(p.name);
      expect(pkg.files).toEqual([p.out, 'README.md']);
      expect(outDirOf(join(root, p.dir))).toBe(join(root, p.dir, p.out));
    }
  });

  it('keeps one version across the four packages', () => {
    const root = join(import.meta.dirname, '..', '..');
    const versions = SDK_PACKAGES.map((p) => (JSON.parse(readFileSync(join(root, p.dir, 'package.json'), 'utf8')) as { version: string }).version);
    expect(new Set(versions).size).toBe(1);
  });
});

describe('sdk-version', () => {
  it('accepts x.y.z and x.y.z-pre only', () => {
    for (const v of ['0.1.0', '1.0.0', '0.2.0-rc.1']) expect(() => checkVersion(v)).not.toThrow();
    for (const v of ['v0.1.0', '0.1', '01.0.0', '0.1.0+build', '', 'latest']) expect(() => checkVersion(v)).toThrow(/is not a version/u);
  });

  it('sets the top-level package.json version only, keeping the rest of the file', () => {
    const text = '{\n  "name": "@hana-id/web",\n  "version": "0.1.0",\n  "devDependencies": {\n    "x": "1.0.0"\n  }\n}\n';
    expect(withPackageVersion(text, '0.2.0')).toBe(text.replace('"version": "0.1.0"', '"version": "0.2.0"'));
    expect(() => withPackageVersion('{\n  "name": "x"\n}\n', '0.2.0')).toThrow(/no top-level "version"/u);
  });

  // A check ships only at or above its gate: the release step refuses a lower version from a source that carries it.
  it('has no SDK minimum waiting for a release, and the packages are at least any that is', () => {
    expect(UNRELEASED_SDK_MINIMUMS).toEqual({});
    const own = (JSON.parse(readFileSync(new URL('../../packages/core/package.json', import.meta.url), 'utf8')) as { version: string }).version;
    expect(() => checkSdkMinimums(own)).not.toThrow();
  });

  it('refuses a version below an unreleased SDK minimum, naming it', () => {
    const gate = { SOME_SDK_MIN: '0.10.0' };
    for (const v of ['0.9.0', '0.9.9', '0.1.0', '0.9.10-rc.1', '0.10.0-rc.1']) expect(() => checkSdkMinimums(v, gate), v).toThrow(/below SOME_SDK_MIN \(0\.10\.0\)/u);
    for (const v of ['0.10.0', '0.10.1', '0.10.1-rc.1', '0.11.0', '1.0.0']) expect(() => checkSdkMinimums(v, gate), v).not.toThrow();
  });

  it('sets the VERSION constant', () => {
    expect(withVersionConstant("/** v */\nexport const VERSION = '0.1.0';\nexport const X = 1;\n", '0.2.0')).toBe("/** v */\nexport const VERSION = '0.2.0';\nexport const X = 1;\n");
    expect(() => withVersionConstant('export const X = 1;\n', '0.2.0')).toThrow(/no `export const VERSION/u);
  });

  it('writes every package.json and VERSION file of the four packages, and nothing when already set', () => {
    const real = join(import.meta.dirname, '..', '..');
    const root = mkdtempSync(join(import.meta.dirname, '..', '.tmp-sdk-version-'));
    try {
      for (const p of SDK_PACKAGES) {
        mkdirSync(join(root, p.dir, 'src'), { recursive: true });
        for (const f of ['package.json', p.versionFile]) writeFileSync(join(root, p.dir, f), readFileSync(join(real, p.dir, f)));
      }
      expect(setSdkVersion(root, '9.8.7')).toEqual(SDK_PACKAGES.flatMap((p) => [join(p.dir, 'package.json'), join(p.dir, p.versionFile)]));
      expect(setSdkVersion(root, '9.8.7')).toEqual([]);
      for (const p of SDK_PACKAGES) {
        expect((JSON.parse(readFileSync(join(root, p.dir, 'package.json'), 'utf8')) as { version: string }).version).toBe('9.8.7');
        expect(readFileSync(join(root, p.dir, p.versionFile), 'utf8')).toContain("export const VERSION = '9.8.7';");
      }
      expect(() => setSdkVersion(root, 'v1')).toThrow(/is not a version/u);
      // Below an unreleased minimum (while there is one): refused before anything is written.
      if (Object.keys(UNRELEASED_SDK_MINIMUMS).length > 0) expect(() => setSdkVersion(root, '0.0.1')).toThrow(/is below/u);
      expect(readFileSync(join(root, 'packages/core/src/index.ts'), 'utf8')).toContain("export const VERSION = '9.8.7';");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});


describe("the partner guide's samples (pack check)", () => {
  it('every part the pack check type-checks is in docs/integration.md, with samples, one module file each', () => {
    const guide = readFileSync(new URL('../../docs/integration.md', import.meta.url), 'utf8');
    expect(GUIDE_PARTS.map((p) => p.file)).toEqual(['guide-login.ts', 'guide-early.ts', 'guide-gas-free.ts', 'guide-near.ts', 'guide-solana.ts', 'guide-sui.ts']);
    for (const part of GUIDE_PARTS) {
      expect(codeBlocks(guide, part.start, part.end).length, part.start).toBeGreaterThan(0);
      const module = guideModule(part, guide);
      expect(module).toMatch(/^import \{ [^}]*\bcreateHana\b[^}]*\} from '@hana-id\/web';$/mu);
      expect(module).toContain('const hana = createHana(');
    }
  });

  const md = ['# Guide', '```ts', 'outside();', '```', '### Part', 'text', '```ts', "import { a } from 'm';", 'a();', '```', '```sh', 'npm i', '```', '```tsx', '<X />', '```', '```ts', "import type { T } from 'm';", "import { b, type U } from 'n';", 'const t: T = b();', '```', '### Next', '```ts', 'after();', '```'].join('\n');

  it('codeBlocks takes only the ts blocks between the two headings', () => {
    expect(codeBlocks(md, '### Part', '### Next')).toEqual(["import { a } from 'm';\na();", "import type { T } from 'm';\nimport { b, type U } from 'n';\nconst t: T = b();"]);
    expect(() => codeBlocks(md, '### Missing', '### Next')).toThrow(/No part/u);
    expect(() => codeBlocks('### A\n```ts\nx\n### B', '### A', '### B')).toThrow(/unclosed/u);
  });

  it('fencedBlocks also takes a block indented in a list, without its indent, and names each language', () => {
    const list = ['### A', '1. Do', '', '   ```ts', '   if (x) {', '     y();', '   }', '   ```', '```tsx', '<X />', '```', '### B'].join('\n');
    expect(fencedBlocks(list, '### A', '### B')).toEqual([
      { lang: 'ts', text: 'if (x) {\n  y();\n}' },
      { lang: 'tsx', text: '<X />' },
    ]);
  });

  it('guideAppFiles gives every sample of its parts as written, under its own path where the first line names one', () => {
    const guide = readFileSync(new URL('../../docs/integration.md', import.meta.url), 'utf8');
    const files = guideAppFiles(guide);
    const paths = files.map((f) => f.path);
    for (const path of ['client/vite.config.ts', 'react/src/App.tsx', 'sodax/src/polyfills.ts', 'sodax/src/journear.ts', 'sodax/src/swap.ts', 'sodax/src/main.ts']) expect(paths).toContain(path);
    for (const part of GUIDE_APP_PARTS) {
      for (const block of fencedBlocks(guide, part.start, part.end).filter((b) => b.lang.startsWith('ts'))) {
        expect(files.some((f) => f.path.startsWith(`${part.name}/`) && f.text.startsWith(block.text)), block.text.slice(0, 60)).toBe(true);
      }
    }
    // A given name is declared only where the sample uses it without declaring it.
    expect(files.find((f) => f.path === 'client/sample-1.ts')!.text).not.toContain('declare const hana');
    expect(files.find((f) => f.path === 'client/sample-2.ts')!.text).toContain("declare const hana: import('@hana-id/web').HanaClient;");
    // The swap samples get nothing: they are complete.
    for (const f of files.filter((x) => x.path.startsWith('sodax/'))) expect(f.text).not.toContain('declare ');
  });

  it('the guide installs the Sodax packages at the versions its samples are checked with', () => {
    const guide = readFileSync(new URL('../../docs/integration.md', import.meta.url), 'utf8');
    expect(guide).toContain(`\nnpm install @sodax/sdk@${GUIDE_APP_PACKAGES['@sodax/sdk']} buffer@${GUIDE_APP_PACKAGES.buffer}\n`);
  });

  it('sampleModule merges the imports per module, a value import covering its type, then the prelude and the code in order', () => {
    const out = sampleModule(codeBlocks(md, '### Part', '### Next'), 'declare const p: number;', { m: ['T', 'c'] });
    expect(out).toBe(
      [
        "import { a, c, T } from 'm';",
        "import { b, type U } from 'n';",
        '',
        'declare const p: number;',
        '',
        '// ---- sample 1 ----',
        'a();',
        '',
        '// ---- sample 2 ----',
        'const t: T = b();',
        '',
      ].join('\n'),
    );
  });

  it("sampleModule keeps a type-only import as one, and refuses import forms it can't merge or no samples", () => {
    expect(sampleModule(["import type { T } from 'm';\nlet t: T;"], '')).toContain("import { type T } from 'm';");
    expect(() => sampleModule(["import * as m from 'm';"], '')).toThrow(/only/u);
    expect(() => sampleModule(["import x from 'm';"], '')).toThrow(/only/u);
    expect(() => sampleModule([], '')).toThrow(/No code sample/u);
  });
});
