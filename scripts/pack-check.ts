// `pnpm run pack:check`: proves the four SDK packages install and work outside this monorepo, without publishing.
//
//   1. `pnpm pack` each of @hana-id/core, web, react and sodax into a temp dir (prepack runs its `build:lib`), so
//      `workspace:^` is rewritten and `publishConfig.exports` (dist/) replaces the workspace's src/ exports.
//   2. Checks every tarball (lib/pack-check.ts): only dist JavaScript and declarations plus package.json, README.md
//      and LICENSE; no tests, fixtures, sources, source maps, .secrets, env files, raw envs/*.json or page bundles; no
//      internal wording in any file (the Tech Lead and staff names, decision and PR numbers, sign-offs, plan references) and no comment in the
//      JavaScript but licence notices and bundler annotations; no local absolute path and nothing shaped like a secret in any file; the packed
//      package.json's exports, version and @hana-id ranges; every bare import in a packed .js or .d.ts listed in the
//      package's dependencies or peerDependencies; and that it can go to public npm (not private, public
//      access, this repository at the package's directory for provenance, no workspace:/catalog: specifier left,
//      dependency keys sorted); and that a second pack of each is byte-identical to the first.
//   3. Installs the tarballs with plain npm into a fresh project in the system temp dir (outside the workspace), with
//      the peer versions this repo tests (react, react-dom, @types/react*, @sodax/types).
//   4. Type-checks pack-smoke/types.ts and app.tsx there (NodeNext and Bundler resolution, skipLibCheck off), and
//      the partner guide's samples (docs/integration.md, every `ts` block of a part, one module per part; GUIDE_PARTS):
//      guide-login.ts (section 4, "When sign-in doesn't finish"), guide-gas-free.ts (section 8, "Gas sponsorship",
//      with viem), guide-near.ts (section 8, "NEAR", with the @near-js packages one of them uses), guide-solana.ts (section 8,
//      "Solana", its web3.js objects declared) and guide-sui.ts (section 8, "Sui", its @mysten/sui objects declared); then runs pack-smoke/run.mjs in Node: every exported subpath imports, createHana
//      knows exactly the envs/*.json that set both Hana origins, HanaProvider server-renders.
//   5. Bundles an app that imports @hana-id/sodax/sui with Vite and with webpack (pack-smoke/bundle-sui), still
//      without @mysten/sui (its optional peer): both build, and each bundle, run in Node, registers the wallet and
//      names the missing package on the first transaction.
//   6. Type-checks the guide's other samples as written, each block a file of its own (GUIDE_APP_PARTS: the Sodax quick
//      start, sections 3, 4, 8, 10, 11 and 13), in a second fresh project with @sodax/sdk and the other packages they import.
//
//   pnpm run pack:check [--keep]      (--keep leaves the temp dir for inspection)
//
// docs/operations.md "Releasing the SDK packages".
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '@hana-id/env';
import { GUIDE_APP_PACKAGES, GUIDE_PARTS, SDK_PACKAGES, bareImportProblems, docPathProblems, fileListProblems, guideAppFiles, guideModule, internalWordingProblems, localPathProblems, manifestProblems, publishableProblems, scriptCommentProblems, secretProblems, typeCommentProblems } from './lib/pack-check.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const keep = process.argv.includes('--keep');

function run(cmd: string, args: readonly string[], cwd: string): string {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, npm_config_update_notifier: 'false' } });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} (in ${cwd}) failed:\n${r.stdout}${r.stderr}${r.error ? String(r.error) : ''}`);
  return r.stdout;
}

/** pnpm as this script was started with (`pnpm run pack:check`), else the one on PATH. */
function pnpm(args: readonly string[], cwd: string): string {
  const exec = process.env.npm_execpath;
  return exec && /pnpm/u.test(exec) && /\.c?js$/u.test(exec) ? run(process.execPath, [exec, ...args], cwd) : run('pnpm', args, cwd);
}

function listFiles(dir: string, base = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? listFiles(p, base) : [relative(base, p).split(sep).join('/')];
  });
}

const readJson = (path: string): Record<string, unknown> => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} kB`;

const version = readJson(join(repoRoot, 'packages/core/package.json')).version as string;
for (const pkg of SDK_PACKAGES) {
  const v = readJson(join(repoRoot, pkg.dir, 'package.json')).version;
  if (v !== version) throw new Error(`${pkg.name} is at ${String(v)}, @hana-id/core at ${version}: the four SDK packages share one version`);
}
// The envs @hana-id/web's gen-envs includes: every envs/<env>.json that sets both Hana origins.
const expectedEnvs = readdirSync(join(repoRoot, 'envs'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => loadEnv(f.slice(0, -'.json'.length)))
  .filter((m) => m.vaultOrigin !== undefined && m.authOrigin !== undefined)
  .map((m) => m.name)
  .sort();

/** The files tsc checks in the project. */
const CHECKED = ['types.ts', 'app.tsx', ...GUIDE_PARTS.map((p) => p.file)];
/** webpack for step 5's bundle (Vite's version is the repo's apps'): webpack 5, as Next.js and most webpack apps use. */
const BUNDLE_WEBPACK = '5.113.0';
/** The registry packages the guide's samples import, besides Hana's: the NEAR samples' @near-js packages. */
const GUIDE_NEAR_JS = ['@near-js/crypto', '@near-js/transactions', '@near-js/utils'] as const;

// Read first, so a guide whose samples can't be extracted fails before anything is packed.
const guideText = readFileSync(join(repoRoot, 'docs/integration.md'), 'utf8');
const guideModules = GUIDE_PARTS.map((part) => ({ file: part.file, text: guideModule(part, guideText) }));
const guideApp = guideAppFiles(guideText);

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'hana-pack-check-')));
if (tmp === repoRoot || tmp.startsWith(repoRoot + sep)) throw new Error(`The temp dir ${tmp} is inside the workspace; set TMPDIR elsewhere`);
const packs = join(tmp, 'packs');
const packsAgain = join(tmp, 'packs-again');
const project = join(tmp, 'project');
mkdirSync(packs);
mkdirSync(packsAgain);
mkdirSync(project);

try {
  // 1–2. Pack and check.
  const problems: string[] = [];
  const tarballs: Record<string, string> = {};
  const subpaths: Record<string, string[]> = {};
  const rows: string[] = [];
  const localPaths = [repoRoot, realpathSync(homedir())];
  for (const pkg of SDK_PACKAGES) {
    const short = pkg.name.slice('@hana-id/'.length);
    process.stdout.write(`packing ${pkg.name} … `);
    pnpm(['pack', '--pack-destination', packs], join(repoRoot, pkg.dir));
    const tarball = join(packs, `hana-id-${short}-${version}.tgz`);
    // A second pack of the same tree must be byte-identical: a re-run of a half-finished publish compares its tarball
    // with the one already on npm.
    pnpm(['pack', '--pack-destination', packsAgain], join(repoRoot, pkg.dir));
    if (!readFileSync(tarball).equals(readFileSync(join(packsAgain, `hana-id-${short}-${version}.tgz`)))) problems.push(`${pkg.name}: two packs of the same tree differ (the tarball is not reproducible)`);
    const extracted = join(tmp, 'extract', short);
    mkdirSync(extracted, { recursive: true });
    run('tar', ['-xzf', tarball, '-C', extracted], tmp);
    const root = join(extracted, 'package');
    const files = listFiles(root).sort();
    const manifest = readJson(join(root, 'package.json')) as Parameters<typeof manifestProblems>[1];
    problems.push(...fileListProblems(pkg, files), ...manifestProblems(pkg, manifest, files, version), ...publishableProblems(pkg, manifest, { packed: true }));
    let unpacked = 0;
    for (const f of files) {
      const text = readFileSync(join(root, f), 'utf8');
      unpacked += Buffer.byteLength(text);
      problems.push(...localPathProblems(pkg.name, f, text, localPaths));
      problems.push(...secretProblems(pkg.name, f, text));
      problems.push(...bareImportProblems(pkg.name, f, text, manifest));
      problems.push(...typeCommentProblems(pkg.name, f, text));
      problems.push(...internalWordingProblems(pkg.name, f, text));
      problems.push(...docPathProblems(pkg.name, f, text));
      problems.push(...scriptCommentProblems(pkg.name, f, text));
    }
    tarballs[pkg.name] = tarball;
    subpaths[pkg.name] = Object.keys(manifest.exports as Record<string, unknown>);
    const row = `${pkg.name.padEnd(16)} ${String(files.length).padStart(4)} files  ${kb(statSync(tarball).size).padStart(9)} packed  ${kb(unpacked).padStart(9)} unpacked`;
    rows.push(row);
    console.log(row.slice(pkg.name.length).trim());
  }
  if (problems.length > 0) throw new Error(`The tarballs failed the checks:\n  ${problems.join('\n  ')}`);

  // 3. A fresh project, plain npm, the tested peer versions.
  const reactDev = readJson(join(repoRoot, 'packages/react/package.json')).devDependencies as Record<string, string>;
  const sodaxDev = readJson(join(repoRoot, 'packages/sodax/package.json')).devDependencies as Record<string, string>;
  const coreDev = readJson(join(repoRoot, 'packages/core/package.json')).devDependencies as Record<string, string>;
  // The NEAR SDK the guide's transaction sample builds with, at the version Hana's own scripts use.
  const scriptsDeps = readJson(join(repoRoot, 'scripts/package.json')).dependencies as Record<string, string>;
  // The bundlers of step 5: Vite at the version the repo's apps build with, webpack at BUNDLE_WEBPACK.
  const demoDev = readJson(join(repoRoot, 'apps/demo/package.json')).devDependencies as Record<string, string>;
  const pin = (deps: Record<string, string>, name: string): string => {
    const v = deps[name];
    if (!v || !/^\d+\.\d+\.\d+$/u.test(v)) throw new Error(`${name} must be an exact devDependency (is ${String(v)})`);
    return v;
  };
  writeFileSync(
    join(project, 'package.json'),
    `${JSON.stringify(
      {
        name: 'hana-pack-check',
        private: true,
        type: 'module',
        dependencies: {
          ...Object.fromEntries(Object.entries(tarballs).map(([name, t]) => [name, `file:${relative(project, t)}`])),
          '@sodax/types': pin(sodaxDev, '@sodax/types'),
          react: pin(reactDev, 'react'),
          'react-dom': pin(reactDev, 'react-dom'),
          ...Object.fromEntries(GUIDE_NEAR_JS.map((name) => [name, pin(scriptsDeps, name)])),
          // viem, for the gas sponsorship section's EIP-5792 sample, at the version @hana-id/core's tests use.
          viem: pin(coreDev, 'viem'),
        },
        // @types/node: @stellar/stellar-base's declarations (behind @hana-id/core/signers/stellar and /decode)
        // reference Node's Buffer without depending on it.
        devDependencies: {
          vite: pin(demoDev, 'vite'),
          webpack: BUNDLE_WEBPACK,
          '@types/node': pin(coreDev, '@types/node'),
          '@types/react': pin(reactDev, '@types/react'),
          '@types/react-dom': pin(reactDev, '@types/react-dom'),
        },
      },
      null,
      2,
    )}\n`,
  );
  for (const f of ['types.ts', 'app.tsx', 'run.mjs']) copyFileSync(join(here, 'pack-smoke', f), join(project, f));
  mkdirSync(join(project, 'bundle-sui'));
  for (const f of ['entry.mjs', 'build.mjs', 'run.mjs']) copyFileSync(join(here, 'pack-smoke/bundle-sui', f), join(project, 'bundle-sui', f));
  for (const m of guideModules) writeFileSync(join(project, m.file), m.text);
  const compilerOptions = {
    target: 'ES2022',
    lib: ['ES2023', 'DOM', 'DOM.Iterable'],
    jsx: 'react-jsx',
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    types: [],
  };
  writeFileSync(join(project, 'tsconfig.json'), JSON.stringify({ compilerOptions: { ...compilerOptions, module: 'NodeNext', moduleResolution: 'NodeNext' }, include: CHECKED }));
  writeFileSync(join(project, 'tsconfig.bundler.json'), JSON.stringify({ compilerOptions: { ...compilerOptions, module: 'ESNext', moduleResolution: 'Bundler' }, include: CHECKED }));
  // Registry packages at least 7 days old, as pnpm-workspace.yaml's minimumReleaseAge; no install scripts.
  const before = new Date(Date.now() - 7 * 24 * 3600_000).toISOString();
  process.stdout.write('npm install … ');
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', `--before=${before}`], project);
  const installed = readJson(join(project, 'node_modules/@hana-id/web/package.json'));
  if (installed.version !== version) throw new Error(`npm installed @hana-id/web ${String(installed.version)}, not the tarball's ${version}`);
  console.log('done');

  // 4. Type-check and run.
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  for (const config of ['tsconfig.json', 'tsconfig.bundler.json']) {
    process.stdout.write(`tsc -p ${config} … `);
    run(process.execPath, [tsc, '-p', config], project);
    console.log('ok');
  }
  process.stdout.write('node run.mjs … ');
  console.log(run(process.execPath, ['run.mjs', JSON.stringify(expectedEnvs), JSON.stringify(subpaths)], project).trim());

  // 5. The Sui entry in an app's bundle, without @mysten/sui.
  const bundles = join(project, 'bundle-sui');
  process.stdout.write('vite and webpack build of @hana-id/sodax/sui … ');
  console.log(run(process.execPath, ['build.mjs'], bundles).trim());
  process.stdout.write('node bundle-sui/run.mjs … ');
  console.log(run(process.execPath, ['run.mjs', 'dist-vite/entry.js', 'dist-webpack/entry.js'], bundles).trim().split('\n').join('; '));

  // 6. The partner guide's samples as written, each a file of its own, in a project of their own: @sodax/sdk brings
  // @mysten/sui, which step 5 must not find.
  const app = join(tmp, 'guide-app');
  mkdirSync(app);
  writeFileSync(
    join(app, 'package.json'),
    `${JSON.stringify(
      {
        name: 'hana-guide-app',
        private: true,
        type: 'module',
        dependencies: {
          ...Object.fromEntries(Object.entries(tarballs).map(([name, t]) => [name, `file:${relative(app, t)}`])),
          ...GUIDE_APP_PACKAGES,
          '@sodax/types': pin(sodaxDev, '@sodax/types'),
          react: pin(reactDev, 'react'),
          'react-dom': pin(reactDev, 'react-dom'),
          viem: pin(coreDev, 'viem'),
        },
        devDependencies: {
          vite: pin(demoDev, 'vite'),
          '@types/react': pin(reactDev, '@types/react'),
          '@types/react-dom': pin(reactDev, '@types/react-dom'),
        },
      },
      null,
      2,
    )}\n`,
  );
  for (const f of guideApp) {
    mkdirSync(dirname(join(app, f.path)), { recursive: true });
    writeFileSync(join(app, f.path), f.text);
  }
  // As a Vite app's own tsconfig: Bundler resolution, and other packages' declarations not checked.
  writeFileSync(join(app, 'tsconfig.json'), JSON.stringify({ compilerOptions: { ...compilerOptions, skipLibCheck: true, module: 'ESNext', moduleResolution: 'Bundler' }, include: guideApp.map((f) => f.path) }));
  process.stdout.write('npm install (guide samples) … ');
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', `--before=${before}`], app);
  console.log('done');
  process.stdout.write(`tsc on the guide's ${guideApp.length} samples as written … `);
  run(process.execPath, [tsc, '-p', 'tsconfig.json'], app);
  console.log('ok');

  console.log(`\npack check passed (version ${version}, envs ${expectedEnvs.join(', ')}):\n  ${rows.join('\n  ')}`);
  if (keep) console.log(`kept ${tmp}`);
} finally {
  if (!keep) rmSync(tmp, { recursive: true, force: true });
}
