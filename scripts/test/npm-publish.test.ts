// Public npm publishing of the SDK (docs/operations.md "Releasing the SDK packages"): the four packages can be
// published as intended, every other workspace package can't be, nothing but the tag-gated workflow publishes, and the
// tarball checks pack:check runs. The tarballs themselves are checked by `pnpm run pack:check`.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { REPOSITORY_URL, SDK_PACKAGES, bareImportPackage, bareImportProblems, publishableProblems, secretProblems } from '../lib/pack-check.ts';

type Manifest = Parameters<typeof publishableProblems>[1];
const readJson = (path: string) => JSON.parse(readFileSync(join(repoRoot, path), 'utf8')) as Manifest;
const { RELEASE_TAG_RULE, RELEASE_REF } = (await import(pathToFileURL(join(repoRoot, 'scripts', 'publish-gate.mjs')).href)) as { RELEASE_TAG_RULE: string; RELEASE_REF: RegExp };

/** Every workspace package's package.json path (pnpm-workspace.yaml's globs, resolved by hand). */
function workspaceManifests(): string[] {
  const out = ['package.json', 'scripts/package.json', 'contracts/evm-delegate/package.json', 'packages/react/react18/package.json'];
  for (const dir of ['apps', 'packages', 'examples']) {
    if (!existsSync(join(repoRoot, dir))) continue;
    for (const d of readdirSync(join(repoRoot, dir))) if (existsSync(join(repoRoot, dir, d, 'package.json'))) out.push(`${dir}/${d}/package.json`);
  }
  return out.filter((p) => existsSync(join(repoRoot, p)));
}

const sdkDirs = new Set<string>(SDK_PACKAGES.map((p) => p.dir));

describe('the four SDK packages', () => {
  it('can be published to public npm: not private, public access, this repository at their directory, a licence', () => {
    for (const pkg of SDK_PACKAGES) expect(publishableProblems(pkg, readJson(`${pkg.dir}/package.json`)), pkg.name).toEqual([]);
  });

  it('refuse `npm publish` from their folder (prepublishOnly; publishing a .tgz runs no script)', () => {
    for (const pkg of SDK_PACKAGES) {
      const scripts = readJson(`${pkg.dir}/package.json`).scripts as Record<string, string>;
      expect(scripts.prepublishOnly, pkg.name).toBe(`node -e "console.error('Publish the .tgz from pack (docs/operations.md), not from this folder.'); process.exit(1)"`);
    }
  });

  it('are all at the same version', () => {
    const versions = new Set(SDK_PACKAGES.map((pkg) => readJson(`${pkg.dir}/package.json`).version));
    expect(versions.size).toBe(1);
  });

  it('depend on each other through the workspace protocol, so an install here never fetches them from npm', () => {
    for (const path of workspaceManifests()) {
      const m = readJson(path);
      for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const) {
        const deps = (m[field] ?? {}) as Record<string, string>;
        for (const [dep, range] of Object.entries(deps)) {
          if (dep.startsWith('@hana-id/') && field !== 'peerDependencies') expect(range, `${path} ${field}.${dep}`).toMatch(/^workspace:/u);
        }
      }
    }
  });
});

describe('nothing else can be published by accident', () => {
  it('every other workspace package stays private', () => {
    const others = workspaceManifests().filter((p) => !sdkDirs.has(p.replace(/\/package\.json$/u, '')));
    expect(others.length).toBeGreaterThan(10);
    for (const path of others) expect(readJson(path).private, path).toBe(true);
  });

  it('no package script and no workflow but publish-sdk.yml publishes', () => {
    const publishing = /\b(npm|pnpm|yarn)\s+(-r\s+|--recursive\s+)?publish\b|\bchangeset\s+publish\b/u;
    for (const path of workspaceManifests()) {
      const scripts = (readJson(path).scripts ?? {}) as Record<string, string>;
      expect(Object.keys(scripts), path).not.toContain('publish');
      for (const [name, cmd] of Object.entries(scripts)) expect(cmd, `${path} scripts.${name}`).not.toMatch(publishing);
    }
    const dir = join(repoRoot, '.github', 'workflows');
    for (const f of readdirSync(dir)) {
      if (f === 'publish-sdk.yml') continue;
      expect(readFileSync(join(dir, f), 'utf8'), f).not.toMatch(publishing);
    }
  });
});

describe('publish-sdk.yml runs only from sdk-v tags', () => {
  const yml = readFileSync(join(repoRoot, '.github', 'workflows', 'publish-sdk.yml'), 'utf8');

  it('the environment rule and the tag pattern are sdk-v*', () => {
    expect(RELEASE_TAG_RULE).toBe('sdk-v*');
    expect(RELEASE_REF.exec('refs/tags/sdk-v0.10.0')?.[1]).toBe('0.10.0');
    expect(RELEASE_REF.exec('refs/tags/sdk-v1.2.3-rc.1')?.[1]).toBe('1.2.3-rc.1');
    for (const ref of ['refs/heads/main', 'refs/heads/sdk-v0.10.0', 'refs/tags/v0.10.0', 'refs/tags/sdk-v0.10', 'refs/tags/sdk-v01.0.0', 'refs/tags/sdk-v0.10.0/x']) expect(RELEASE_REF.test(ref), ref).toBe(false);
  });

  /** Each `run: |` block's body. */
  const runBlocks = (text: string): string[] => {
    const out: string[] = [];
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      const m = /^(\s*)(- )?run: \|$/u.exec(line);
      if (!m) return;
      const indent = (m[1] ?? '').length + (m[2] ? 2 : 0);
      const body: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        const l = lines[j] ?? '';
        if (l.trim() !== '' && l.length - l.trimStart().length <= indent) break;
        body.push(l);
      }
      out.push(body.join('\n'));
    });
    return out;
  };

  it('is started by hand only, and no run block expands an expression (values come in through env)', () => {
    const on = /\non:\n((?: {2}.*\n|\n)*)/u.exec(yml)?.[1] ?? '';
    expect(on.split('\n').filter((l) => /^ {2}\S/u.test(l))).toEqual(['  workflow_dispatch:']);
    const blocks = runBlocks(yml);
    expect(blocks.length).toBeGreaterThanOrEqual(6);
    for (const b of blocks) expect(b).not.toContain('${{');
    for (const line of yml.split('\n').filter((l) => /^\s*(- )?run: (?!\|)/u.test(l))) expect(line).not.toContain('${{');
  });

  it('checks, packs and publishes the four in one order, three loops', () => {
    expect(yml.split('for p in core web react sodax; do').length - 1).toBe(3);
    expect(SDK_PACKAGES.map((p) => p.name.slice('@hana-id/'.length)).join(' ')).toBe('core web react sodax');
  });

  it('the gate reads the environment, its rules and the tag rulesets; the build checks the tag and packs after pack:check', () => {
    expect(yml).toContain('repos/$GITHUB_REPOSITORY/environments/npm-publish/deployment-branch-policies');
    expect(yml).toContain('repos/$GITHUB_REPOSITORY/rulesets?targets=tag&includes_parents=true');
    expect(yml).toContain('export ENVIRONMENT_JSON BRANCH_POLICIES_JSON RULESETS_JSON');
    const build = yml.slice(yml.indexOf('\n  build:\n'), yml.indexOf('\n  publish:\n'));
    expect(build).toContain('- run: pnpm run pack:check');
    expect(build.indexOf('pnpm run pack:check')).toBeLessThan(build.indexOf('pnpm pack --pack-destination'));
    expect(build).toContain('fetch-depth: 0');
    expect(build).toContain('git merge-base --is-ancestor "$GITHUB_SHA" origin/develop');
    expect(build).toContain('case "$VERSION" in *-*) [ "$DIST_TAG" != latest ]');
    expect(build).toContain("{ echo 'sums<<SUMS_END'; sha256sum hana-id-*.tgz; echo 'SUMS_END'; } >> \"$GITHUB_OUTPUT\"");
  });

  it('publishes only the build job\'s tarballs, each the right package, skipping one already on npm with the same contents', () => {
    const publish = yml.slice(yml.indexOf('\n  publish:\n'));
    expect(publish).toContain('SUMS: ${{ needs.build.outputs.sums }}');
    expect(publish).toContain('sha256sum -c --strict -');
    expect(publish).toContain('[ "$inner" = "@hana-id/$p@$VERSION" ]');
    expect(publish).toContain('npm_field "@hana-id/$p@$VERSION" dist.integrity');
    expect(publish).toContain('[ "$published" = "$integrity" ] || {');
    expect(publish.indexOf('sha256sum -c')).toBeLessThan(publish.indexOf('npm publish "./packs/'));
  });

  it('gates the publish job on the tag, takes the version from it and checks every package against it', () => {
    expect(yml).toContain("if: needs.gate.outputs.ready == 'true' && startsWith(github.ref, 'refs/tags/sdk-v')");
    expect(yml).not.toContain('refs/heads/');
    expect(yml).not.toContain('inputs.version');
    expect(yml.match(/VERSION: \$\{\{ needs\.gate\.outputs\.version \}\}/gu)).toHaveLength(2);
    expect(yml).toContain('[ "$GITHUB_REF" = "refs/tags/sdk-v$VERSION" ]');
    expect(yml).toContain('for p in core web react sodax; do');
    expect(yml).toContain('[ "$v" = "$VERSION" ]');
  });

  it('publishes publicly with provenance through OIDC, with no token', () => {
    expect(yml).toContain('NPM_ACCESS: public');
    expect(yml).toContain('flags=(--provenance --access "$NPM_ACCESS" --tag "$DIST_TAG")');
    expect(yml).not.toContain('NODE_AUTH_TOKEN');
    expect(yml.match(/secrets\./gu)).toHaveLength(1); // the gate's check that no repository-wide NPM_TOKEN exists
  });
});

// What a stand-in `npm publish` can't show (npm-placeholder.test.ts has the step's other answers): how npm itself reads
// the step's arguments. On 2026-12-22 the first real publish of 0.10.0 failed because npm took `packs/<file>` for a
// GitHub repository.
describe("publish-sdk.yml's Publish step, with the real npm", { timeout: 60_000 }, () => {
  const yml = readFileSync(join(repoRoot, '.github', 'workflows', 'publish-sdk.yml'), 'utf8');
  const step = /\n {6}- name: Publish\n {8}run: \|\n((?: {10}.*\n|\n)+)/u.exec(yml)![1]!.replace(/^ {10}/gmu, '');
  const names = ['core', 'web', 'react', 'sodax'];
  const npm = process.env.PATH!.split(delimiter).map((d) => join(d, 'npm')).find((f) => existsSync(f))!;

  /** Runs `script` as a dry run in a folder of its own, against four made-up tarballs. No login, no npm config but an
   * empty one, a registry nothing listens on, and a `git` that only writes down what it was asked. */
  function dryRun(script: string) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hana-npm-publish-test-')));
    try {
      const bin = join(dir, 'bin');
      for (const d of [bin, join(dir, 'packs'), join(dir, 'home')]) mkdirSync(d);
      for (const p of names) {
        mkdirSync(join(dir, p, 'package'), { recursive: true });
        writeFileSync(join(dir, p, 'package', 'package.json'), JSON.stringify({ name: `@hana-id/${p}`, version: '0.10.0' }));
        expect(spawnSync('tar', ['-czf', join(dir, 'packs', `hana-id-${p}-0.10.0.tgz`), '-C', join(dir, p), 'package']).status).toBe(0);
      }
      const tool = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      // Only `npm view` (nothing on npm yet) and the version (Node 22's npm is below the step's own minimum) are stand-ins.
      tool('npm', `case "$1" in\n  --version) echo 11.5.1 ;;\n  view) echo "npm error code E404" >&2; exit 1 ;;\n  *) exec '${npm}' "$@" ;;\nesac`);
      tool('git', `echo "$*" >> '${join(dir, 'git-asked')}'; exit 128`);
      writeFileSync(join(dir, 'npmrc'), '');
      const r = spawnSync('bash', ['-e', '-c', script], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          PATH: [bin, dirname(process.execPath), dirname(npm), '/usr/bin', '/bin'].join(delimiter),
          HOME: join(dir, 'home'),
          VERSION: '0.10.0',
          DIST_TAG: 'latest',
          DRY_RUN: 'true',
          NPM_ACCESS: 'public',
          npm_config_userconfig: join(dir, 'npmrc'),
          npm_config_globalconfig: join(dir, 'npmrc-global'),
          npm_config_cache: join(dir, 'cache'),
          npm_config_registry: 'http://127.0.0.1:9/',
          npm_config_fetch_retries: '0',
          npm_config_update_notifier: 'false',
        },
      });
      const asked = join(dir, 'git-asked');
      return { status: r.status, stdout: r.stdout, out: r.stdout + r.stderr, git: existsSync(asked) ? readFileSync(asked, 'utf8') : '' };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('npm reads each of the four tarballs and would publish it, asking git for nothing', () => {
    const r = dryRun(step);
    expect(r.status, r.out).toBe(0);
    expect(r.stdout.split('\n').filter((l) => l.startsWith('+ '))).toEqual(names.map((p) => `+ @hana-id/${p}@0.10.0`));
    expect(r.out.match(/with tag latest and public access \(dry-run\)/gu)).toHaveLength(4);
    expect(r.git).toBe('');
  });

  it('the check bites: without the ./, npm asks git for a GitHub repository and the step fails', () => {
    const old = step.replace('npm publish "./packs/', 'npm publish "packs/');
    expect(old).not.toBe(step);
    const r = dryRun(old);
    expect(r.status).not.toBe(0);
    expect(r.git).toContain('github.com/packs/hana-id-core-0.10.0.tgz');
    expect(r.stdout).not.toContain('+ @hana-id/');
  });
});

describe('publishableProblems', () => {
  const [core, web] = SDK_PACKAGES;
  const good = {
    name: '@hana-id/web',
    version: '0.1.0',
    license: 'Apache-2.0',
    repository: { type: 'git', url: REPOSITORY_URL, directory: 'packages/web' },
    files: ['dist/lib', 'README.md'],
    publishConfig: { access: 'public' },
    dependencies: { '@hana-id/core': '^0.1.0' },
  };

  it('accepts a publishable manifest, source or packed', () => {
    expect(publishableProblems(web, good)).toEqual([]);
    expect(publishableProblems(web, good, { packed: true })).toEqual([]);
  });

  it('names each problem', () => {
    const bad = { ...good, private: true, publishConfig: { access: 'restricted' }, license: 'UNLICENSED', files: [], repository: { type: 'git', url: REPOSITORY_URL, directory: 'packages/core' } };
    expect(publishableProblems(web, bad)).toEqual([
      '@hana-id/web: is private (npm refuses to publish it)',
      '@hana-id/web: publishConfig.access is not "public"',
      '@hana-id/web: repository.directory is "packages/core", not packages/web',
      '@hana-id/web: has no licence',
      '@hana-id/web: has no files list',
    ]);
    expect(publishableProblems(core, { ...good, name: '@hana-id/core', repository: 'Hana-Technology/hana-id', publishConfig: {} })).toEqual([
      '@hana-id/core: publishConfig.access is not "public"',
      `@hana-id/core: repository is not { type: "git", url: "${REPOSITORY_URL}" }`,
    ]);
  });

  it('refuses unsorted dependency keys in a packed manifest (a pack must be reproducible)', () => {
    const unsorted = { ...good, dependencies: { '@hana-id/web': '^0.1.0', '@hana-id/core': '^0.1.0' } };
    expect(publishableProblems(web, unsorted, { packed: true })).toEqual(['@hana-id/web: dependencies keys are not sorted (the tarball would not be reproducible)']);
    expect(publishableProblems(web, unsorted)).toEqual([]);
  });

  it('pack:check packs each package twice and compares the bytes; .pnpmfile.mjs sorts the keys at pack time', async () => {
    const src = readFileSync(join(repoRoot, 'scripts', 'pack-check.ts'), 'utf8');
    expect(src).toContain("pnpm(['pack', '--pack-destination', packsAgain], join(repoRoot, pkg.dir));");
    expect(src).toContain('two packs of the same tree differ');
    const { beforePacking } = (await import(pathToFileURL(join(repoRoot, '.pnpmfile.mjs')).href)) as { beforePacking: (m: Record<string, unknown>) => Record<string, unknown> };
    const out = beforePacking({ name: 'x', version: '1.0.0', dependencies: { b: '1', a: '2' }, peerDependencies: { z: '1', y: '2' }, files: ['b', 'a'] });
    expect(JSON.stringify(out)).toBe(JSON.stringify({ name: 'x', version: '1.0.0', dependencies: { a: '2', b: '1' }, peerDependencies: { y: '2', z: '1' }, files: ['b', 'a'] }));
  });

  it('refuses a workspace-only specifier left in a packed manifest', () => {
    const deps = { dependencies: { '@hana-id/core': 'workspace:^', viem: 'catalog:' }, peerDependencies: { react: 'catalog:react' } };
    expect(publishableProblems(web, { ...good, ...deps }, { packed: true })).toEqual([
      '@hana-id/web: dependencies.@hana-id/core is "workspace:^", which only resolves inside this workspace',
      '@hana-id/web: dependencies.viem is "catalog:", which only resolves inside this workspace',
      '@hana-id/web: peerDependencies.react is "catalog:react", which only resolves inside this workspace',
    ]);
  });
});

describe('bareImportProblems', () => {
  const manifest = { dependencies: { '@hana-id/core': '^0.1.0', '@scure/base': '1.2.6' }, peerDependencies: { react: '^19.0.0' } };

  it('names the package of each bare specifier, or null', () => {
    expect(bareImportPackage('@scure/base')).toBe('@scure/base');
    expect(bareImportPackage('@noble/curves/secp256k1.js')).toBe('@noble/curves');
    expect(bareImportPackage('viem/accounts')).toBe('viem');
    for (const s of ['./a.js', '../b/index.js', '/abs.js', 'node:crypto', 'crypto', ', ', 'a b']) expect(bareImportPackage(s), s).toBeNull();
  });

  it('refuses a bare import the manifest does not list, in code and declarations, not in comments', () => {
    const text = [
      "import { base58 } from '@scure/base';",
      "import { createHana } from '@hana-id/core';",
      "import { useState } from 'react';",
      "import { secp256k1 } from '@noble/curves/secp256k1.js';",
      'import {',
      '  a,',
      "} from 'viem';",
      "export * from 'zod';",
      "import 'side-effect';",
      "const m = await import('lazy-dep');",
      "const label = { from: 'nowhere' };",
      " * @example import { x } from '@hana-id/web';",
      "// import { y } from 'commented';",
      "import { self } from '@hana-id/web/extra';",
      "import { local } from './local.js';",
    ].join('\n');
    expect(bareImportProblems('@hana-id/web', 'dist/lib/x.js', text, manifest)).toEqual(['@noble/curves', 'viem', 'zod', 'side-effect', 'lazy-dep'].map((n) => `@hana-id/web: dist/lib/x.js imports ${n}, which is not in its dependencies or peerDependencies`));
    expect(bareImportProblems('@hana-id/web', 'dist/lib/x.d.ts', "import type { Hex } from 'viem';", manifest)).toHaveLength(1);
    expect(bareImportProblems('@hana-id/web', 'dist/lib/x.js.map', "import 'viem';", manifest)).toEqual([]);
  });

  it('@hana-id/web lists @scure/base at core\'s exact version (its client imports it)', () => {
    const web = readJson('packages/web/package.json');
    const core = readJson('packages/core/package.json');
    expect((web.dependencies as Record<string, string>)['@scure/base']).toBe((core.dependencies as Record<string, string>)['@scure/base']);
    expect((web.dependencies as Record<string, string>)['@scure/base']).toMatch(/^\d+\.\d+\.\d+$/u);
  });
});

describe('secretProblems', () => {
  // Built at run time so this file never holds a secret-shaped literal.
  const b58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.repeat(2);
  const cases: [string, string][] = [
    [`-----BEGIN ${'PRIVATE'} KEY-----`, 'a PEM private key'],
    [`-----BEGIN EC ${'PRIVATE'} KEY-----`, 'a PEM private key'],
    [`"ed25519:${b58.slice(0, 88)}"`, 'a NEAR secret key'],
    [`'S${'A'.repeat(55)}'`, 'a Stellar secret seed'],
    [`npm_${'a1'.repeat(18)}`, 'an npm token'],
    [`ghp_${'a1'.repeat(18)}`, 'a GitHub token'],
    [`AIza${'x'.repeat(35)}`, 'a Google API key'],
    [`xoxb-${'1'.repeat(12)}`, 'a Slack token'],
    [`AKIA${'A'.repeat(16)}`, 'an AWS access key'],
    [`eyJ${'a'.repeat(12)}.eyJ${'b'.repeat(12)}.${'c'.repeat(24)}`, 'a signed JWT'],
  ];

  it('names the kind of each secret, never the value', () => {
    for (const [text, what] of cases) {
      const out = secretProblems('@hana-id/core', 'dist/x.js', `const v = ${text};`);
      expect(out, what).toEqual([`@hana-id/core: dist/x.js contains what looks like ${what}`]);
      expect(out[0]).not.toContain(text);
    }
  });

  it('passes ordinary SDK text: public keys, hashes, publishable keys, base64url without a JWT shape', () => {
    const text = [
      `const pk = 'ed25519:${b58.slice(0, 44)}';`,
      "const key = 'pk_test_example';",
      `const h = '0x${'ab'.repeat(32)}';`,
      "const header = 'eyJhbGciOiJFUzI1NiJ9';",
      'const G = "GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVW";',
    ].join('\n');
    expect(secretProblems('@hana-id/core', 'dist/x.js', text)).toEqual([]);
  });
});

describe('pack:check runs the publish checks on every tarball', () => {
  it('calls publishableProblems on each packed manifest and secretProblems on each file', () => {
    const src = readFileSync(join(repoRoot, 'scripts', 'pack-check.ts'), 'utf8');
    expect(src).toContain('...publishableProblems(pkg, manifest, { packed: true })');
    expect(src).toContain('problems.push(...secretProblems(pkg.name, f, text));');
    expect(src).toContain('problems.push(...bareImportProblems(pkg.name, f, text, manifest));');
  });
});
