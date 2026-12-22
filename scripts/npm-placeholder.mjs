#!/usr/bin/env node
// `node scripts/npm-placeholder.mjs <folder>`: packs an empty 0.0.0 of each SDK package (@hana-id/core, web, react and
// sodax) into <folder>, for a person to publish once. npm links a trusted publisher only to a package that exists, so
// the names are created with these and every real version is published by .github/workflows/publish-sdk.yml
// (docs/operations.md "npm set-up, once").
//
// Each tarball holds package.json, README.md and LICENSE: no code, no dependencies, no scripts. The name, repository,
// licence and access come from the real package.json, so npm's checks (provenance, the trusted publisher) see the same
// package. Only `npm pack` runs here, offline and with no npm settings file, so no npm credential is read; the publish
// commands are printed for the person. <folder> must be new or empty, and outside every git checkout.
//
// Node's standard library only. Exit 0; 1 on a refusal, with nothing left in <folder>.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const PLACEHOLDER_VERSION = '0.0.0';
/** The four packages' folders. A test holds this to the list pack:check uses. */
export const PLACEHOLDER_DIRS = ['packages/core', 'packages/web', 'packages/react', 'packages/sodax'];
/** Everything a placeholder tarball holds. */
export const PLACEHOLDER_FILES = ['LICENSE', 'README.md', 'package.json'];

/** The placeholder's package.json, from the real one. Throws when the real one lacks a field npm will check. */
export function placeholderManifest(real, dir) {
  const bad = (why) => new Error(`${dir}/package.json: ${why}`);
  if (typeof real.name !== 'string' || !real.name.startsWith('@hana-id/')) throw bad(`name is ${JSON.stringify(real.name)}`);
  if (typeof real.license !== 'string' || real.license === '' || real.license === 'UNLICENSED') throw bad('has no licence');
  if (typeof real.repository?.url !== 'string' || real.repository.directory !== dir) throw bad(`repository doesn't name ${dir}`);
  if (real.publishConfig?.access !== 'public') throw bad('publishConfig.access is not "public"');
  return {
    name: real.name,
    version: PLACEHOLDER_VERSION,
    description: 'Empty placeholder for Journear Passport.',
    license: real.license,
    repository: real.repository,
    publishConfig: { access: real.publishConfig.access },
  };
}

export const placeholderReadme = (name) => `# ${name}\n\nThis version is an empty placeholder for Journear Passport and holds no code. Install a later version.\n`;

/** Why `out` can't take the tarballs, or null. */
export function outputProblem(out) {
  if (existsSync(out)) {
    if (!statSync(out).isDirectory()) return `${out} is not a folder`;
    if (readdirSync(out).length > 0) return `${out} is not empty: give a new folder`;
  }
  // The nearest folder that exists, through symlinks: no checkout (this one, or a worktree) at it or above it.
  let at = out;
  while (!existsSync(at)) at = dirname(at);
  for (at = realpathSync(at); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return `${out} is inside the git checkout ${at}: give a folder outside it`;
    if (dirname(at) === at) return null;
  }
}

function run(cmd, args, options) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...options });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${r.error ? r.error.message : r.stderr}`);
  return r.stdout;
}

/** npm's environment: nothing npm-related from the caller, and settings files that don't exist (never ~/.npmrc). */
function packEnv(work) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_|^node_auth_token$/iu.test(k)));
  return {
    ...env,
    npm_config_userconfig: join(work, 'no-user-npmrc'),
    npm_config_globalconfig: join(work, 'no-global-npmrc'),
    npm_config_cache: join(work, 'npm-cache'),
    npm_config_update_notifier: 'false',
  };
}

/** Packs the four into `out`. Returns the tarballs' paths, in the packages' order. */
export function makePlaceholders(out, { root = ROOT } = {}) {
  const problem = outputProblem(out);
  if (problem) throw new Error(problem);
  const work = mkdtempSync(join(tmpdir(), 'hana-npm-placeholder-'));
  try {
    const packed = PLACEHOLDER_DIRS.map((dir) => {
      const manifest = placeholderManifest(JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')), dir);
      const stage = join(work, basename(dir));
      mkdirSync(stage);
      writeFileSync(join(stage, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
      writeFileSync(join(stage, 'README.md'), placeholderReadme(manifest.name));
      // A package with no LICENSE of its own (core) is under the repository's, as in its real tarball.
      const own = join(root, dir, 'LICENSE');
      copyFileSync(existsSync(own) ? own : join(root, 'LICENSE'), join(stage, 'LICENSE'));
      run('npm', ['pack', '--offline', '--ignore-scripts', '--pack-destination', work], { cwd: stage, env: packEnv(work) });
      const tarball = join(work, `${manifest.name.slice(1).replace('/', '-')}-${PLACEHOLDER_VERSION}.tgz`);
      const files = run('tar', ['-tzf', tarball]).trim().split('\n').sort();
      if (files.join() !== PLACEHOLDER_FILES.map((f) => `package/${f}`).join()) throw new Error(`${basename(tarball)} holds ${files.join(', ')}`);
      return tarball;
    });
    // Copied only once all four are right, so a failure leaves nothing to publish by mistake.
    mkdirSync(out, { recursive: true });
    return packed.map((tarball) => {
      const to = join(out, basename(tarball));
      copyFileSync(tarball, to);
      return to;
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The command a person runs for one tarball. */
export const publishCommand = (tarball) => `npm publish '${tarball.replaceAll("'", "'\\''")}' --access public --tag latest`;

function main(argv) {
  if (argv.length !== 1 || argv[0] === '' || argv[0].startsWith('-')) {
    console.error('usage: node scripts/npm-placeholder.mjs <folder>   (new or empty, outside the repository)');
    return 1;
  }
  try {
    const tarballs = makePlaceholders(resolve(argv[0]));
    console.log(`Packed four empty ${PLACEHOLDER_VERSION} placeholders. Nothing is published. To publish them, run these yourself, one at a time:\n`);
    for (const t of tarballs) console.log(publishCommand(t));
    return 0;
  } catch (e) {
    console.error(e.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
