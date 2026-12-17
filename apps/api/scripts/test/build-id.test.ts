// D384: the API and page Workers are deployed stamped with the build id, in the format and at the path deploy-check
// reads (@hana-id/env/build-id), and the page Workers are deployed only after the pages are built.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as envBuild from '@hana-id/env/build-id';
import { BUILD_ID_RE as ENV_BUILD_ID_RE, BUILD_PATH as ENV_BUILD_PATH, BUILD_VAR } from '@hana-id/env/build-id';
import { describe, expect, it } from 'vitest';
import { BUILD_ID_RE, BUILD_PATH, SHA384_INTEGRITY_RE, VAULT_POINTER_LIMIT, VAULT_SCRIPT_RE, deployedBuild, parseVaultPointer } from '../../src/build.ts';
import { TEST_MANIFEST, wranglerConfig } from '../gen-wrangler.ts';
import { pagesWranglerConfig } from '../pages-wrangler.ts';

const apiDir = join(import.meta.dirname, '..', '..');
const scripts = (JSON.parse(readFileSync(join(apiDir, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
// The newest hot-DB migration, which the deploy requires (require-latest-migration.test.ts pins the same on its own).
const latestMigration = readdirSync(join(apiDir, 'migrations')).filter((f) => f.endsWith('.sql')).sort().at(-1)!;

describe('build id (D384)', () => {
  it('uses @hana-id/env’s format and path', () => {
    expect(BUILD_ID_RE.source).toBe(ENV_BUILD_ID_RE.source);
    expect(BUILD_PATH).toBe(ENV_BUILD_PATH);
  });

  it('D994’s vault change: the Worker reads the pointer at /vault.js exactly as @hana-id/env writes and reads it', () => {
    expect(VAULT_SCRIPT_RE.source).toBe(envBuild.VAULT_SCRIPT_RE.source);
    expect(SHA384_INTEGRITY_RE.source).toBe(envBuild.SHA384_INTEGRITY_RE.source);
    expect(VAULT_POINTER_LIMIT).toBe(envBuild.VAULT_POINTER_LIMIT);
    const ref = { path: '/assets/vault-ABCD2345.js', integrity: `sha384-${'Ab0+/'.repeat(12)}AAAA` };
    const good = envBuild.vaultPointer('0485faa1c2d3', ref);
    expect(parseVaultPointer(good)).toEqual(ref);
    const texts = [
      good,
      good.trimEnd(),
      envBuild.vaultPointer('0485faa1c2d3-dirty', ref),
      `${good}export{};`,
      `${good}\n`,
      ` ${good}`,
      good.replace('0485faa1c2d3', 'nope'),
      good.replace('/assets/vault-', '/assets/x-'),
      good.replace('/assets/', 'https://evil.example/assets/'),
      good.replace('sha384-', 'sha256-'),
      good.replace(' */\n/* hana-vault-script', ' */\n\n/* hana-vault-script'),
      '/* hana-build 0485faa1c2d3 */\nvar a=1;',
      'export {}',
      '',
    ];
    for (const text of texts) expect(parseVaultPointer(text), text).toEqual(envBuild.parseVaultPointer(text));
    expect(texts.filter((t) => parseVaultPointer(t) !== null)).toHaveLength(3);
  });

  it('reports only a well-formed id', () => {
    expect(deployedBuild('0485faa1c2d3')).toBe('0485faa1c2d3');
    expect(deployedBuild('0485faa1c2d3-dirty')).toBe('0485faa1c2d3-dirty');
    for (const v of [undefined, '', 'dev', '0485faa1c2d3\n', '0485FAA1C2D3']) expect(deployedBuild(v)).toBeNull();
  });

  it('deploy and deploy:pages stamp every Worker; deploy:pages builds the pages first', () => {
    // D931 (after PR 159's review, L2): the migration check first.
    expect(scripts.deploy).toBe(`tsx ../../packages/env/src/stamped-deploy.ts --require-migrations DB:${latestMigration}`);
    const steps = scripts['deploy:pages']!.split(' && ');
    expect(steps).toEqual(['pnpm --filter @hana-id/web build', 'tsx ../../packages/env/src/stamped-deploy.ts -c wrangler.vault.jsonc', 'tsx ../../packages/env/src/stamped-deploy.ts -c wrangler.auth.jsonc']);
    expect(Object.values(scripts).join('\n')).not.toMatch(/(^|&& )wrangler deploy/mu);
  });

  it('gen never writes HANA_BUILD: only a deploy stamps it, so a stale config can’t carry an old id', () => {
    const vars = (c: Record<string, unknown>) => Object.keys((c.vars as Record<string, string>) ?? {});
    const m = { ...TEST_MANIFEST, vaultOrigin: 'https://vault.example.com', authOrigin: 'https://auth.example.com', apiUrl: 'https://api.example.com' };
    expect(vars(wranglerConfig(m, '00000000-0000-0000-0000-000000000000'))).not.toContain(BUILD_VAR);
    expect(vars(pagesWranglerConfig(m, 'vault', '2025-01-01'))).not.toContain(BUILD_VAR);
    expect(vars(pagesWranglerConfig(m, 'auth', '2025-01-01'))).not.toContain(BUILD_VAR);
  });
});
