// Public npm publishing of the SDK (docs/operations.md "Releasing the SDK packages"): the four packages can be
// published as intended, every other workspace package can't be, nothing but the tag-gated workflow publishes, and the
// tarball checks pack:check runs. The tarballs themselves are checked by `pnpm run pack:check`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { REPOSITORY_URL, SDK_PACKAGES, publishableProblems, secretProblems } from '../lib/pack-check.ts';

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
    expect(yml).toContain('--provenance --access $NPM_ACCESS');
    expect(yml).not.toContain('NODE_AUTH_TOKEN');
    expect(yml.match(/secrets\./gu)).toHaveLength(1); // the gate's check that no repository-wide NPM_TOKEN exists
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
    expect(publishableProblems(core, { ...good, name: '@hana-id/core', repository: 'Hana-Technology/hana-id', publishConfig: undefined })).toEqual([
      '@hana-id/core: publishConfig.access is not "public"',
      `@hana-id/core: repository is not { type: "git", url: "${REPOSITORY_URL}" }`,
    ]);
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
  });
});
