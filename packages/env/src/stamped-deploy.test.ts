// D406: one deploy wrapper for every Worker. It runs `wrangler deploy <args> --var HANA_BUILD:<this checkout's id>`
// and passes wrangler's exit status on; every app that deploys a Worker of an env runs it, none runs a raw
// `wrangler deploy`, and no app keeps its own copy.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUILD_PATH, buildBody, deployedBuild } from './build-id.ts';
import { repoRoot } from './index.ts';
import { localBuild } from './local-build.ts';

const WRAPPER = join(repoRoot, 'packages', 'env', 'src', 'stamped-deploy.ts');
const RUN = 'tsx ../../packages/env/src/stamped-deploy.ts';
/** The apps whose Worker is part of an env (the manifest names each); the hosted demo and the stamps site deploy on their own (apps/demo, apps/stamps). */
const WORKER_APPS = ['admin', 'api', 'console', 'console-auth', 'email-issuer', 'files', 'watchdog'];

const scriptsOf = (app: string): Record<string, string> => (JSON.parse(readFileSync(join(repoRoot, 'apps', app, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('the build endpoint body', () => {
  it('is `{"build": <id>}` for a build id and `{"build": null}` for anything else', () => {
    expect(BUILD_PATH).toBe('/.well-known/hana-build');
    expect(buildBody('0485faa1c2d3-dirty')).toBe('{"build":"0485faa1c2d3-dirty"}\n');
    for (const v of [undefined, null, '', 'latest', '0485faa1c2d3\n', '0485FAA1C2D3', 7]) {
      expect(deployedBuild(v), String(v)).toBeNull();
      expect(buildBody(v)).toBe('{"build":null}\n');
    }
  });
});

describe('the shared deploy wrapper', () => {
  it('runs `wrangler deploy <args> --var HANA_BUILD:<id>` in the current directory and exits with wrangler’s status', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hana-stamped-deploy-'));
    dirs.push(dir);
    // A stand-in wrangler first on PATH: it records its arguments and exits 3.
    writeFileSync(join(dir, 'wrangler'), '#!/bin/sh\nprintf "%s\\n" "$@" > args.txt\nexit 3\n');
    // The config the deploy names, for a deployed env (D931: the wrapper refuses a local* one, and one it can't read).
    writeFileSync(join(dir, 'wrangler.vault.jsonc'), `// Generated\n${JSON.stringify({ name: 'x', vars: { ENV_NAME: 'sandbox-dev' } })}\n`);
    chmodSync(join(dir, 'wrangler'), 0o755);
    const res = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', WRAPPER, '-c', 'wrangler.vault.jsonc'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}` },
    });
    expect(res.status).toBe(3);
    const id = localBuild().id;
    expect(readFileSync(join(dir, 'args.txt'), 'utf8').trim().split('\n')).toEqual(['deploy', '-c', join(realpathSync(dir), 'wrangler.vault.jsonc'), '--var', `HANA_BUILD:${id}`]);
    expect(res.stdout).toContain(`Build ${id}`);
  });

  it('passes --strict on to wrangler (deploy:env --strict)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hana-stamped-deploy-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'wrangler'), '#!/bin/sh\nprintf "%s\\n" "$@" > args.txt\nexit 1\n');
    writeFileSync(join(dir, 'wrangler.jsonc'), `// Generated\n${JSON.stringify({ name: 'hana-id-files-x', vars: {} })}\n`);
    chmodSync(join(dir, 'wrangler'), 0o755);
    const res = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', WRAPPER, '--strict'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}` } });
    expect(res.status).toBe(1);
    expect(readFileSync(join(dir, 'args.txt'), 'utf8').trim().split('\n')).toEqual(['deploy', '-c', join(realpathSync(dir), 'wrangler.jsonc'), '--strict', '--var', `HANA_BUILD:${localBuild().id}`]);
    expect(res.stdout).toContain('Strict deploy of Worker hana-id-files-x:');
  });

  it('is what every env Worker’s deploy runs; no script deploys unstamped; no app keeps a copy', () => {
    const apps = readdirSync(join(repoRoot, 'apps')).filter((a) => existsSync(join(repoRoot, 'apps', a, 'package.json')) && 'deploy' in scriptsOf(a) && a !== 'demo' && a !== 'stamps');
    expect(apps.sort()).toEqual(WORKER_APPS);
    for (const app of WORKER_APPS) {
      const scripts = scriptsOf(app);
      const steps = scripts.deploy!.split(' && ');
      expect(steps.at(-1)!.startsWith(RUN), app).toBe(true);
      expect(Object.values(scripts).join('\n'), app).not.toMatch(/(^|&& )wrangler deploy/mu);
      expect(existsSync(join(repoRoot, 'apps', app, 'scripts', 'deploy.ts')), app).toBe(false);
    }
    // D931 (after PR 159's review, L2): the API and the console check their database has the migrations first.
    expect(scriptsOf('console').deploy).toBe(`vite build && ${RUN} --require-migrations CONSOLE_DB:0007_origin_confirm_step_up.sql`);
    // The latest migration (D972's 0039, D982's 0040, D1060's 0049, D1077's 0050, D1097's 0051, D1099's 0052, Sui's 0053, D1132's 0054 and its index 0055, D1141's 0056, M3b's 0061), read from the
    // folder since M3b, so a merge keeping an older name fails here (apps/api's require-latest-migration test too).
    const latestApiMigration = readdirSync(join(repoRoot, 'apps', 'api', 'migrations')).filter((f) => f.endsWith('.sql')).sort().at(-1);
    expect(scriptsOf('api').deploy).toBe(`${RUN} --require-migrations DB:${latestApiMigration}`);
    expect(scriptsOf('api')['deploy:pages']).toBe(`pnpm --filter @hana-id/web build && ${RUN} -c wrangler.vault.jsonc && ${RUN} -c wrangler.auth.jsonc`);
    // deploy:env --strict runs the pages' strict twin (pnpm would pass an appended --strict to the last deploy only):
    // exactly deploy:pages with --strict on each of its two deploys, and no other strict script.
    expect(scriptsOf('api')['deploy:pages:strict']).toBe(scriptsOf('api')['deploy:pages']!.replace(/(-c wrangler\.(?:vault|auth)\.jsonc)/gu, '$1 --strict'));
    expect(scriptsOf('api')['deploy:pages:strict']!.match(/ --strict/gu)).toHaveLength(2);
    for (const app of [...WORKER_APPS, 'demo', 'stamps']) expect(Object.keys(scriptsOf(app)).filter((k) => k.includes('strict')), app).toEqual(app === 'api' ? ['deploy:pages:strict'] : []);
    // Every other deploy deploy:env runs ends in the wrapper or (demo, stamps) in wrangler deploy itself, so an appended
    // --strict reaches it.
    for (const app of ['demo', 'stamps']) expect(scriptsOf(app).deploy!.split(' && ').at(-1), app).toBe('wrangler deploy');
  });
});
