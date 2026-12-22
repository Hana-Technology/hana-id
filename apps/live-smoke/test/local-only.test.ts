// "Can't be deployed": the page is local test tooling. It has no wrangler config, no Worker, no deploy or build script
// and no wrangler dependency, and no repo deploy script names it. A test fails the moment one appears.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { resolveConfig } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';

const PKG = join(import.meta.dirname, '..');
const ROOT = join(PKG, '..', '..');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === '.vite') return [];
    const p = join(dir, e.name);
    return e.isDirectory() ? files(p) : [p];
  });
}

describe("can't be deployed", () => {
  it('has no wrangler config, Worker (a worker/ folder or a worker.ts/js entry anywhere) or Pages output anywhere in the package', () => {
    const names = files(PKG).map((p) => relative(PKG, p));
    expect(names.filter((n) => /(^|\/)wrangler[^/]*$|(^|\/)worker(\/|$)|(^|\/)worker\.[cm]?[jt]sx?$|(^|\/)_headers$|(^|\/)_routes\.json$/u.test(n))).toEqual([]);
  });

  it('package.json has no deploy, build or preview script, nothing that runs wrangler, and no wrangler dependency', () => {
    const pkg = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')) as { private?: boolean; scripts: Record<string, string>; dependencies?: object; devDependencies?: object };
    expect(pkg.private).toBe(true);
    expect(Object.keys(pkg.scripts).filter((k) => /deploy|build|preview|publish|release/u.test(k))).toEqual([]);
    expect(Object.values(pkg.scripts).filter((v) => /wrangler|deploy|vite build/u.test(v))).toEqual([]);
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((d) => /wrangler|cloudflare/u.test(d))).toEqual([]);
  });

  it('no deploy script, script library file or workflow of the repo names the package', () => {
    // Every file of scripts/lib/ (deploy-env.ts's Worker list, deploy-plan.ts, deploy-run.ts, deploy-all.ts,
    // demo-deploy.ts, the *-deploy.ts helpers), and every file of scripts/ whose name contains "deploy".
    const lib = files(join(ROOT, 'scripts', 'lib'));
    const top = readdirSync(join(ROOT, 'scripts'), { withFileTypes: true }).filter((e) => e.isFile() && /deploy/iu.test(e.name)).map((e) => join(ROOT, 'scripts', e.name));
    expect(lib.map((f) => relative(ROOT, f))).toContain('scripts/lib/deploy-env.ts');
    expect(top.map((f) => relative(ROOT, f))).toContain('scripts/deploy-env.ts');
    const deploy = [...lib, ...top];
    const workflows = (() => {
      try {
        return readdirSync(join(ROOT, '.github', 'workflows')).map((f) => join(ROOT, '.github', 'workflows', f));
      } catch {
        return [];
      }
    })();
    const naming = [...deploy, ...workflows].filter((f) => /live-smoke/u.test(readFileSync(f, 'utf8')));
    expect(naming.map((f) => relative(ROOT, f))).toEqual([]);
  });

  it('the root package.json runs no script of it', () => {
    expect(readFileSync(join(ROOT, 'package.json'), 'utf8')).not.toMatch(/live-smoke/u);
  });
});

describe('dev env only: the vite config', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    vi.resetModules();
  });

  const load = async () => ((await import('../vite.config.ts')).default as unknown as () => { define: Record<string, string>; server: { port: number; host: string; strictPort: boolean } })();

  it('refuses to serve or build without the test key, and serves only on localhost:5176', async () => {
    delete process.env.VITEST;
    delete process.env.HANA_LIVE_SMOKE_PUBLISHABLE_KEY;
    process.env.HANA_LIVE_SMOKE_ENV = 'sandbox-dev';
    await expect(load()).rejects.toThrow(/set HANA_LIVE_SMOKE_PUBLISHABLE_KEY/u);
  });

  it('bakes the configuration for sandbox-dev with a pk_test_ key', async () => {
    delete process.env.VITEST;
    process.env.HANA_LIVE_SMOKE_ENV = 'sandbox-dev';
    process.env.HANA_LIVE_SMOKE_PUBLISHABLE_KEY = 'pk_test_LDdtACFeHCNnfAE7rjZJchv7C88kHEPu7';
    const c = await load();
    expect(JSON.parse(c.define.__HANA_LIVE_SMOKE__!).environment).toBe('sandbox-dev');
    expect(c.server).toEqual({ port: 5176, strictPort: true, host: 'localhost' });
  });

  it('a stray word after the dev command (a pasted `# comment`) is refused, not served as another folder', async () => {
    delete process.env.VITEST;
    process.env.HANA_LIVE_SMOKE_ENV = 'sandbox-dev';
    process.env.HANA_LIVE_SMOKE_PUBLISHABLE_KEY = 'pk_test_LDdtACFeHCNnfAE7rjZJchv7C88kHEPu7';
    const pkg = join(import.meta.dirname, '..');
    const configFile = join(pkg, 'vite.config.ts');
    await expect(resolveConfig({ configFile, root: join(pkg, '#') }, 'serve')).rejects.toThrow(/unexpected argument/u);
    expect((await resolveConfig({ configFile, root: pkg }, 'serve')).server.port).toBe(5176);
    // With `--config` the refusals run whatever folder Vite was given.
    expect((JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts.dev).toMatch(/&& vite --config vite\.config\.ts$/u);
  });

  it('refuses an env with no manifest', async () => {
    delete process.env.VITEST;
    process.env.HANA_LIVE_SMOKE_ENV = 'no-such-env';
    process.env.HANA_LIVE_SMOKE_PUBLISHABLE_KEY = 'pk_test_LDdtACFeHCNnfAE7rjZJchv7C88kHEPu7';
    await expect(load()).rejects.toThrow();
  });
});
