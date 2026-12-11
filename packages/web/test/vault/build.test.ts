// The vault's per-env build (docs/batch-b-spec.md "Packages"): one self-contained module per env in the vault
// origin's own assets root, with that env's constants inlined and nothing loaded from anywhere else. Since D994's
// vault change (2026-12-09) the module is named by its content's hash and may be kept by a browser for one hour; the
// pointer at `/vault.js` says its name and integrity value, and is never kept.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnv } from '@hana-id/env';
import { VAULT_SCRIPT_RE, parseVaultBanner, parseVaultPointer } from '@hana-id/env/build-id';
import { localBuild } from '@hana-id/env/local-build';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ASSET_EPOCH, KEPT_CACHE, KEPT_SECONDS, integrityOf } from '../../scripts/build-auth-pages.ts';
import { VAULT_ORIGIN_DIR, VAULT_POINTER, type BuiltVault, buildVault, vaultAssetHeaders } from '../../scripts/build-vault.ts';
import { hanaEnv } from '../../scripts/gen-envs.ts';
import type { HanaEnv } from '../../src/hana-env.ts';

const sandbox = hanaEnv(loadEnv('sandbox-dev')) as HanaEnv;

describe('vault build', () => {
  let out: string;
  let built: BuiltVault;
  // A second env with its own signer, relayer and origins, to show each bundle carries only its env's constants.
  const prod: HanaEnv = {
    ...sandbox,
    name: 'prod-test',
    signer: 'hana-signer-prod.example',
    relayer: 'hana-relayer-prod.example',
    apiUrl: 'https://api.hana-prod.example',
    vaultOrigin: 'https://vault.hana-prod.example',
    authOrigin: 'https://auth.hana-login.example',
    devEnv: false,
  };
  let builtProd: BuiltVault;

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), 'hana-vault-build-'));
    built = await buildVault(sandbox, out, '0485faa1c2d3');
    builtProd = await buildVault(prod, out, '0485faa1c2d3-dirty');
  }, 60_000);
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it('writes one content-hashed module, the pointer to it at vault.js (apps/api VAULT_SCRIPT_PATH) and the rules file; nothing else', () => {
    expect(VAULT_POINTER).toBe('vault.js');
    expect(built.dir).toBe(join(out, 'sandbox-dev', VAULT_ORIGIN_DIR));
    expect(built.ref.path).toMatch(VAULT_SCRIPT_RE);
    expect(built.script).toBe(join(built.dir, built.ref.path.slice(1)));
    expect(built.pointer).toBe(join(built.dir, 'vault.js'));
    expect(builtProd.dir).toBe(join(out, 'prod-test', 'vault'));
    // No chunks, no HTML (the page itself is rendered by the API Worker): the one module is the only script that runs.
    expect(readdirSync(built.dir)).toEqual(['_headers', 'assets', 'vault.js']);
    expect(readdirSync(join(built.dir, 'assets'))).toEqual([built.ref.path.slice('/assets/'.length)]);
    expect(readdirSync(join(out, 'sandbox-dev'))).toEqual(['vault']);
  });

  it('the pointer names the module by its path and the sha384 of its bytes, under the same build id, and runs nothing', () => {
    const text = readFileSync(built.pointer, 'utf8');
    expect(parseVaultPointer(text)).toEqual(built.ref);
    expect(built.ref.integrity).toBe(integrityOf(readFileSync(built.script)));
    expect(parseVaultBanner(text)?.id).toBe('0485faa1c2d3');
    // Comments only: two lines, each one whole comment.
    expect(text.split('\n')).toEqual([expect.stringMatching(/^\/\* [^*]+ \*\/$/u), expect.stringMatching(/^\/\* [^*]+ \*\/$/u), '']);
    expect(parseVaultPointer(readFileSync(builtProd.pointer, 'utf8'))).toEqual(builtProd.ref);
    // Each env's module has its own bytes, so its own name.
    expect(builtProd.ref.path).not.toBe(built.ref.path);
  });

  it('the rules file keeps only the hashed module, for the auth pages’ one hour: never the pointer, no `immutable`', () => {
    expect(KEPT_SECONDS).toBe(3_600);
    expect(vaultAssetHeaders()).toBe(`/assets/*.js\n  Cache-Control: ${KEPT_CACHE}\n`);
    expect(KEPT_CACHE).toBe('public, max-age=3600, must-revalidate');
    expect(readFileSync(join(built.dir, '_headers'), 'utf8')).toBe(vaultAssetHeaders());
  });

  it('the asset epoch and the build id are in the module’s bytes: raising the epoch, or another build, renames it; the same inputs build the same name', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hana-vault-epoch-'));
    try {
      expect(built.epoch).toBe(ASSET_EPOCH);
      expect(readFileSync(built.script, 'utf8').split('\n').slice(0, 2)).toEqual(['/* hana-build 0485faa1c2d3 */', `/* hana-assets ${ASSET_EPOCH} */`]);
      const same = await buildVault(sandbox, dir, '0485faa1c2d3');
      expect(same.ref).toEqual(built.ref);
      const raised = await buildVault(sandbox, dir, '0485faa1c2d3', ASSET_EPOCH + 1);
      expect(raised.epoch).toBe(ASSET_EPOCH + 1);
      expect(raised.ref.path).not.toBe(built.ref.path);
      expect(raised.ref.integrity).not.toBe(built.ref.integrity);
      expect(readFileSync(raised.script, 'utf8').split('\n')[1]).toBe(`/* hana-assets ${ASSET_EPOCH + 1} */`);
      // A rebuild leaves one module: the old name is gone from the root.
      expect(readdirSync(join(raised.dir, 'assets'))).toEqual([raised.ref.path.slice('/assets/'.length)]);
      const other = await buildVault(sandbox, dir, '0485faa1c2d4');
      expect(other.ref.path).not.toBe(built.ref.path);
      await expect(buildVault(sandbox, dir, '0485faa1c2d3', 0)).rejects.toThrow(/asset epoch/u);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('loads no other script: no static or dynamic import, no script URL, no Google script', () => {
    const src = readFileSync(built.script, 'utf8');
    expect(src).not.toMatch(/\}\s*from\s*"[^"]*\.m?js"|\bimport\s*\(\s*["'`]/u);
    expect(src).not.toMatch(/https?:\/\/[^"'`\s]*\.m?js\b/u);
    expect(src).not.toMatch(/accounts\.google\.com\/gsi/u);
  });

  it('passkey piece 6-1: never calls WebAuthn and never a Signal API (a passkey is the window’s to ask for, and nothing ever asks a browser to forget one)', async () => {
    // With the switch on too: the vault's passkey code is in the bundle either way, and it must not reach for either.
    const on = await buildVault({ ...sandbox, name: 'passkey-test', passkey: { rpId: new URL(sandbox.authOrigin).hostname } }, out, '0485faa1c2d3');
    for (const b of [built, builtProd, on]) {
      const js = readFileSync(b.script, 'utf8');
      expect(js).not.toMatch(/navigator\s*\.\s*credentials|PublicKeyCredential|credentials\s*\.\s*(?:get|create)\s*\(/u);
      expect(js).not.toMatch(/signal(?:Unknown|AllAccepted)Credentials?|signalCurrentUserDetails/u);
    }
  });

  it('D426, D765: loads no font: the launcher takes Journear’s ink with the system font, so the vault’s script stays one request', () => {
    const src = readFileSync(built.script, 'utf8');
    expect(src).not.toMatch(/woff2?|@font-face|FontFace|Montserrat|url\(/u);
    expect(src).toContain('#0b1f1e');
    expect(src).not.toContain('#16073a');
  });

  it('inlines each env’s own pinned constants', () => {
    const sandboxJs = readFileSync(built.script, 'utf8');
    const prodJs = readFileSync(builtProd.script, 'utf8');
    for (const v of [sandbox.signer, sandbox.relayer, sandbox.vaultOrigin, sandbox.authOrigin, sandbox.apiUrl, sandbox.ckdNetworkKey]) expect(sandboxJs).toContain(v);
    for (const v of [prod.signer, prod.relayer, prod.vaultOrigin, prod.authOrigin, prod.apiUrl]) expect(prodJs).toContain(v);
    expect(prodJs).not.toContain(sandbox.signer);
    expect(prodJs).not.toContain(sandbox.vaultOrigin);
    expect(sandboxJs).not.toContain(prod.signer);
    expect(sandboxJs).not.toContain('__HANA_ENV__');
    expect(prodJs).not.toContain('__HANA_ENV__');
  });

  it('D384: starts with the build id it was given (by default this checkout’s), which deploy-check reads', async () => {
    const js = readFileSync(built.script, 'utf8');
    expect(js.split('\n')[0]).toBe('/* hana-build 0485faa1c2d3 */');
    expect(parseVaultBanner(js)).toEqual({ id: '0485faa1c2d3', commit: '0485faa1c2d3', dirty: false });
    expect(parseVaultBanner(readFileSync(builtProd.script, 'utf8'))?.id).toBe('0485faa1c2d3-dirty');
    expect(built.buildId).toBe('0485faa1c2d3');
    const local = await buildVault(prod, out);
    expect(parseVaultBanner(readFileSync(local.script, 'utf8'))?.id).toBe(localBuild().id);
    // An id that isn't one never reaches the bundle (a JS comment), and deletes nothing.
    await expect(buildVault(prod, out, '0485faa1c2d3 */ x() /*')).rejects.toThrow(/build id/u);
    expect(existsSync(local.script)).toBe(true);
    expect(existsSync(local.pointer)).toBe(true);
  }, 60_000);

  it('replaces only its own root on a rebuild: stale vault files go, the auth root stays', async () => {
    const authDir = join(out, 'sandbox-dev', 'auth');
    mkdirSync(authDir, { recursive: true });
    writeFileSync(join(authDir, 'login.html'), '<!-- auth -->');
    writeFileSync(join(built.dir, 'stale.js'), '// stale');
    const again = await buildVault(sandbox, out);
    expect(readFileSync(join(authDir, 'login.html'), 'utf8')).toBe('<!-- auth -->');
    expect(existsSync(join(again.dir, 'stale.js'))).toBe(false);
    expect(readdirSync(again.dir)).toEqual(['_headers', 'assets', 'vault.js']);
    rmSync(authDir, { recursive: true, force: true });
  }, 60_000);

  it('refuses an env name that is not a plain manifest name (it becomes a deleted path)', async () => {
    await expect(buildVault({ ...sandbox, name: '../x' }, out)).rejects.toThrow(/Invalid environment name/u);
  });

  it('fails for an env whose pinned CKD key is unusable, and writes nothing for it', async () => {
    await expect(buildVault({ ...sandbox, name: 'sandbox-bad', ckdNetworkKey: 'UNSET' }, out)).rejects.toThrow(/sandbox-bad\.json ckdNetworkKey/u);
    expect(existsSync(join(out, 'sandbox-bad'))).toBe(false);
  });
});
