// The empty 0.0.0 packages that create the four names on npm (scripts/npm-placeholder.mjs), and publish-sdk.yml's
// publish step when they are all npm has. The step runs here as written, against a stand-in `npm` that answers from a
// folder and records what it was asked to publish: nothing reaches a registry.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SDK_PACKAGES, fileListProblems, manifestProblems, publishableProblems } from '../lib/pack-check.ts';

type Manifest = Parameters<typeof publishableProblems>[1];
interface Placeholder {
  PLACEHOLDER_VERSION: string;
  PLACEHOLDER_DIRS: string[];
  PLACEHOLDER_FILES: string[];
  placeholderManifest(real: Record<string, unknown>, dir: string): Record<string, unknown>;
  publishCommand(tarball: string): string;
}
const SCRIPT = join(repoRoot, 'scripts', 'npm-placeholder.mjs');
const { PLACEHOLDER_VERSION, PLACEHOLDER_DIRS, PLACEHOLDER_FILES, placeholderManifest, publishCommand } = (await import(pathToFileURL(SCRIPT).href)) as Placeholder;

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
const real = (dir: string) => readJson(join(repoRoot, dir, 'package.json'));
const tarText = (tarball: string, file: string) => spawnSync('tar', ['-xzOf', tarball, `package/${file}`], { encoding: 'utf8' }).stdout;
const tarFiles = (tarball: string) => spawnSync('tar', ['-tzf', tarball], { encoding: 'utf8' }).stdout.trim().split('\n').map((f) => f.replace(/^package\//u, '')).sort();

let tmp: string;
beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'hana-npm-placeholder-test-')));
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/** An executable shell script on its own PATH folder. */
function tool(dir: string, name: string, body: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
}

const make = (args: string[], env: NodeJS.ProcessEnv = process.env) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: tmp, encoding: 'utf8', env });

describe('scripts/npm-placeholder.mjs', () => {
  it('covers the packages pack:check does', () => {
    expect(PLACEHOLDER_DIRS).toEqual(SDK_PACKAGES.map((p) => p.dir));
    expect(PLACEHOLDER_VERSION).toBe('0.0.0');
  });

  it('packs four empty packages with the real names, repository, licence and access, using only `npm pack` and no npm settings', () => {
    // The real npm, behind a stand-in that records each call and the settings files it was pointed at.
    const npm = spawnSync('bash', ['-c', 'command -v npm'], { encoding: 'utf8' }).stdout.trim();
    const log = join(tmp, 'calls.log');
    tool(join(tmp, 'bin'), 'npm', `{ echo "call $*"; env | grep -iE '^(npm_|node_auth_token)' | sort; } >> '${log}'\nexec '${npm}' "$@"`);
    const out = join(tmp, "a new/folder's");
    const r = make([out], { ...process.env, PATH: `${join(tmp, 'bin')}:${process.env.PATH}`, NODE_AUTH_TOKEN: 'marker-token', npm_config__authToken: 'marker-token', NPM_CONFIG_USERCONFIG: '/marker/npmrc' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);

    const names = SDK_PACKAGES.map((p) => `hana-id-${p.name.slice('@hana-id/'.length)}-0.0.0.tgz`);
    expect(readdirSync(out).sort()).toEqual([...names].sort());
    SDK_PACKAGES.forEach((pkg, i) => {
      const t = join(out, names[i]!);
      const source = real(pkg.dir);
      expect(tarFiles(t), pkg.name).toEqual([...PLACEHOLDER_FILES].sort());
      expect(PLACEHOLDER_FILES).toEqual(['LICENSE', 'README.md', 'package.json']);
      // The whole manifest: no scripts, dependencies, exports, main, bin or files.
      expect(JSON.parse(tarText(t, 'package.json')), pkg.name).toEqual({
        name: pkg.name,
        version: '0.0.0',
        description: 'Empty placeholder for Journear Passport.',
        license: source.license,
        repository: source.repository,
        publishConfig: { access: 'public' },
      });
      const readme = tarText(t, 'README.md');
      expect(readme.startsWith(`# ${pkg.name}\n\n`)).toBe(true);
      expect(readme).toContain('empty placeholder for Journear Passport');
      const own = join(repoRoot, pkg.dir, 'LICENSE');
      expect(tarText(t, 'LICENSE'), pkg.name).toBe(readFileSync(existsSync(own) ? own : join(repoRoot, 'LICENSE'), 'utf8'));
    });

    const calls = readFileSync(log, 'utf8').split('\n');
    const commands = calls.filter((l) => l.startsWith('call '));
    expect(commands).toHaveLength(4);
    for (const c of commands) expect(c).toMatch(/^call pack --offline --ignore-scripts --pack-destination /u);
    expect(calls.join('\n')).not.toContain('marker');
    for (const file of ['userconfig', 'globalconfig']) {
      const set = calls.filter((l) => l.startsWith(`npm_config_${file}=`));
      expect(set).toHaveLength(4);
      for (const l of set) expect(existsSync(l.slice(l.indexOf('=') + 1))).toBe(false);
    }

    // It prints the commands to run, in order, and says nothing was published.
    expect(r.stdout).toContain('Nothing is published');
    expect(r.stdout.split('\n').filter((l) => l.startsWith('npm '))).toEqual(names.map((n) => publishCommand(join(out, n))));
    expect(publishCommand("/a b/it's.tgz")).toBe("npm publish '/a b/it'\\''s.tgz' --access public --tag latest");
  });

  it('its code starts npm for `pack` only', () => {
    const code = readFileSync(SCRIPT, 'utf8').split('\n').filter((l) => !/^\s*\/[/*]/u.test(l)).join('\n');
    expect([...code.matchAll(/run\('(\w+)', \['([^']+)'/gu)].map((m) => `${m[1]} ${m[2]}`)).toEqual(['npm pack', 'tar -tzf']);
    expect(code.match(/spawnSync\(/gu)).toHaveLength(1); // run()'s own
    expect(code).not.toMatch(/npm (login|token|access|deprecate|trust|adduser|dist-tag)|homedir|\.npmrc/u);
    expect(code.match(/npm publish/gu)).toHaveLength(1); // the printed command
  });

  it('refuses a folder with something in it, a file, a folder in a git checkout, and a missing or extra argument; it writes nothing', () => {
    const full = join(tmp, 'full');
    mkdirSync(full);
    writeFileSync(join(full, 'keep.txt'), 'mine');
    const repo = join(tmp, 'other-checkout');
    mkdirSync(repo);
    writeFileSync(join(repo, '.git'), 'gitdir: elsewhere'); // a worktree's .git is a file
    symlinkSync(repo, join(tmp, 'link'));
    const cases: [string[], string][] = [
      [[full], 'is not empty'],
      [[join(full, 'keep.txt')], 'is not a folder'],
      [[join(repoRoot, 'npm-placeholder-test')], 'is inside the git checkout'],
      [[join(repo, 'a', 'b')], 'is inside the git checkout'],
      [[join(tmp, 'link', 'a')], 'is inside the git checkout'],
      [[], 'usage:'],
      [['--publish'], 'usage:'],
      [[join(tmp, 'x'), '--publish'], 'usage:'],
    ];
    for (const [args, why] of cases) {
      const r = make(args);
      expect(r.status, args.join(' ')).toBe(1);
      expect(r.stderr, args.join(' ')).toContain(why);
      expect(r.stdout, args.join(' ')).toBe('');
    }
    expect(readdirSync(full)).toEqual(['keep.txt']);
    for (const p of [join(repoRoot, 'npm-placeholder-test'), join(repo, 'a'), join(tmp, 'x')]) expect(existsSync(p), p).toBe(false);
  });

  it('refuses to start from a package.json npm would not take', () => {
    const good = real('packages/web');
    expect(placeholderManifest(good, 'packages/web').name).toBe('@hana-id/web');
    const bad: [Record<string, unknown>, string][] = [
      [{ name: 'web' }, 'name is'],
      [{ license: 'UNLICENSED' }, 'has no licence'],
      [{ repository: undefined }, "repository doesn't name packages/web"],
      [{ repository: { ...(good.repository as object), directory: 'packages/core' } }, "repository doesn't name packages/web"],
      [{ publishConfig: {} }, 'publishConfig.access'],
    ];
    for (const [change, why] of bad) expect(() => placeholderManifest({ ...good, ...change }, 'packages/web'), why).toThrow(why);
  });

  it('a placeholder fails every pack:check test a real tarball must pass', () => {
    for (const pkg of SDK_PACKAGES) {
      const source = real(pkg.dir);
      const m = placeholderManifest(source, pkg.dir) as Manifest;
      expect(source.version, pkg.name).not.toBe(PLACEHOLDER_VERSION);
      expect(manifestProblems(pkg, m, PLACEHOLDER_FILES, source.version as string), pkg.name).toContain(`${pkg.name}: version "0.0.0" is not the release version ${String(source.version)}`);
      expect(fileListProblems(pkg, PLACEHOLDER_FILES), pkg.name).toContain(`${pkg.name}: ${pkg.out}/index.js is missing`);
      expect(publishableProblems(pkg, m, { packed: true }), pkg.name).toEqual([`${pkg.name}: has no files list`]);
    }
  });
});

describe('publish-sdk.yml, its publish step as written', () => {
  const yml = readFileSync(join(repoRoot, '.github', 'workflows', 'publish-sdk.yml'), 'utf8');
  const step = yml.slice(yml.indexOf('\n      - name: Publish\n        run: |\n')).split('\n').slice(3).map((l) => l.replace(/^ {10}/u, '')).join('\n');
  const order = ['core', 'web', 'react', 'sodax'];
  const integrityOf = (file: string) => `sha512-${createHash('sha512').update(readFileSync(file)).digest('base64')}`;
  let runs = 0;

  interface Setup {
    version?: string;
    distTag: string;
    dryRun?: boolean;
    /** What `latest` is on npm, by package; the default is the placeholder everywhere, null is no such package. */
    latest?: Record<string, string> | null;
    /** Packages already at `version` on npm: with this run's bytes, or others. */
    published?: Record<string, 'same' | 'other'>;
    /** The version inside core's tarball, when it isn't `version`. */
    coreHolds?: string;
  }

  function publish({ version = '0.10.0', distTag, dryRun = false, latest = {}, published = {}, coreHolds = version }: Setup) {
    const dir = join(tmp, `run-${runs++}`);
    const registry = join(dir, 'registry');
    mkdirSync(join(dir, 'packs'), { recursive: true });
    mkdirSync(registry);
    for (const p of order) {
      const pkg = join(dir, p, 'package');
      mkdirSync(pkg, { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: `@hana-id/${p}`, version: p === 'core' ? coreHolds : version }));
      const t = join(dir, 'packs', `hana-id-${p}-${version}.tgz`);
      expect(spawnSync('tar', ['-czf', t, '-C', join(dir, p), 'package']).status).toBe(0);
      if (latest !== null) writeFileSync(join(registry, `${p} dist-tags.latest`), latest[p] ?? '0.0.0');
      if (published[p]) writeFileSync(join(registry, `${p}@${version} dist.integrity`), published[p] === 'same' ? integrityOf(t) : 'sha512-other');
    }
    // `npm view <spec> <field>`: the file's text, or npm's answer for a version or package it lacks (E404, exit 1).
    tool(join(dir, 'bin'), 'npm', [
      'if [ "$1" = --version ]; then echo 11.21.3; exit 0; fi',
      `if [ "$1" = view ]; then f="${registry}/\${2#@hana-id/} $3"; [ -f "$f" ] && exec cat "$f"; echo "npm error code E404" >&2; exit 1; fi`,
      `if [ "$1" = publish ]; then shift; echo "$*" >> '${join(dir, 'published')}'; exit 0; fi`,
      'exit 9',
    ].join('\n'));
    // GitHub's own shell for a `run` step with no `shell`: bash -e.
    const r = spawnSync('bash', ['-e', '-c', step], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, VERSION: version, DIST_TAG: distTag, DRY_RUN: String(dryRun), NPM_ACCESS: 'public' },
    });
    const file = join(dir, 'published');
    return { status: r.status, out: r.stdout + r.stderr, calls: existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [] };
  }
  const expected = (packages: string[], flags: string, version = '0.10.0') => packages.map((p) => `packs/hana-id-${p}-${version}.tgz ${flags}`);

  it('with only 0.0.0 on npm: a dry run, then the real publish of 0.10.0 as latest', () => {
    const dry = publish({ distTag: 'latest', dryRun: true });
    expect(dry.status, dry.out).toBe(0);
    expect(dry.calls).toEqual(expected(order, '--provenance --access public --tag latest --dry-run'));
    const run = publish({ distTag: 'latest' });
    expect(run.status, run.out).toBe(0);
    expect(run.calls).toEqual(expected(order, '--provenance --access public --tag latest'));
  });

  it('refuses a release under another tag while latest is the empty 0.0.0, in a dry run too; nothing goes out', () => {
    for (const dryRun of [true, false]) {
      const r = publish({ distTag: 'next', dryRun });
      expect(r.status).toBe(1);
      expect(r.out).toContain('::error::latest of @hana-id/core is still the empty 0.0.0: run again with dist_tag latest');
      expect(r.calls).toEqual([]);
    }
  });

  it('allows a pre-release under next from the placeholder, and a release under next once latest is a real version', () => {
    const rc = publish({ version: '0.10.0-rc.1', distTag: 'next' });
    expect(rc.status, rc.out).toBe(0);
    expect(rc.calls).toEqual(expected(order, '--provenance --access public --tag next', '0.10.0-rc.1'));
    const later = publish({ version: '0.11.0', distTag: 'next', latest: Object.fromEntries(order.map((p) => [p, '0.10.0'])) });
    expect(later.status, later.out).toBe(0);
    expect(later.calls).toHaveLength(4);
  });

  it('finishes a half-finished first publish: skips what is there with these contents, stops on other contents', () => {
    const rerun = publish({ distTag: 'latest', latest: { core: '0.10.0', web: '0.10.0' }, published: { core: 'same', web: 'same' } });
    expect(rerun.status, rerun.out).toBe(0);
    expect(rerun.out).toContain('@hana-id/core@0.10.0 is already on npm with these contents: skipped');
    expect(rerun.calls).toEqual(expected(['react', 'sodax'], '--provenance --access public --tag latest'));
    const other = publish({ distTag: 'latest', published: { core: 'other' } });
    expect(other.status).toBe(1);
    expect(other.out).toContain('@hana-id/core@0.10.0 is already on npm with other contents: cut a new version');
    expect(other.calls).toEqual([]);
  });

  it('never publishes a placeholder as a release: the version inside the tarball must be the tag\'s', () => {
    const r = publish({ distTag: 'latest', coreHolds: '0.0.0' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('holds @hana-id/core@0.0.0, not @hana-id/core@0.10.0');
    expect(r.calls).toEqual([]);
  });

  it('a name npm does not have yet does not stop the step before npm publish answers', () => {
    const r = publish({ distTag: 'latest', dryRun: true, latest: null });
    expect(r.status, r.out).toBe(0);
    expect(r.calls).toHaveLength(4);
  });
});
