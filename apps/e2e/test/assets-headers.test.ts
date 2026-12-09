// The stack's stand-in for Cloudflare's static-assets binding (src/server/hosts.ts `assetsFetcher`) and the rules file
// the auth pages' build writes (D994, cut 8): what was checked by hand against wrangler's own asset server (4.151.1,
// a Worker that runs first and passes `env.ASSETS.fetch` on) is what the stand-in does, so the browser specs see the
// caching a deployed auth origin has. A rule: a path with one `*` that takes anything; the file itself is never
// served; a file no rule names is asked for again every time. The content-hashed files are kept for one hour (the
// Tech Lead's choice, 2026-12-09), never longer without asking again.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEPT_CACHE, assetHeaders } from '../../../packages/web/scripts/build-auth-pages.ts';
import { vaultAssetHeaders } from '../../../packages/web/scripts/build-vault.ts';
import { ASSET_CACHE_DEFAULT, assetsFetcher, parseAssetHeaders } from '../src/server/hosts.ts';

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'hana-e2e-assets-'));
  mkdirSync(join(root, 'assets', 'chunks'), { recursive: true });
  mkdirSync(join(root, 'assets', 'files'), { recursive: true });
  writeFileSync(join(root, '_headers'), assetHeaders());
  writeFileSync(join(root, 'login.html'), '<!doctype html>');
  writeFileSync(join(root, 'vault.js'), '/* v */');
  writeFileSync(join(root, 'assets', 'login-ABCDEFGH.js'), '1');
  writeFileSync(join(root, 'assets', 'chunks', 'chunk-ABCDEFGH.js'), '2');
  writeFileSync(join(root, 'assets', 'auth-ABCDEFGH.css'), 'a{}');
  writeFileSync(join(root, 'assets', 'files', 'font-ABCDEFGH.woff2'), 'f');
  writeFileSync(join(root, 'assets', 'files', 'OFL-Font.txt'), 'licence');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const get = (fetcher: ReturnType<typeof assetsFetcher>, path: string) => fetcher.fetch(new Request(`https://auth.example${path}`));

describe('the rules file the auth build writes', () => {
  it('reads as three rules with one header each', () => {
    expect(parseAssetHeaders(assetHeaders())).toEqual([
      { path: '/assets/*.js', headers: [['cache-control', KEPT_CACHE]] },
      { path: '/assets/*.css', headers: [['cache-control', KEPT_CACHE]] },
      { path: '/assets/files/*.woff2', headers: [['cache-control', KEPT_CACHE]] },
    ]);
  });

  it('a line in any other form is refused, never guessed at', () => {
    expect(parseAssetHeaders('')).toEqual([]);
    expect(() => parseAssetHeaders('  Cache-Control: no-store\n')).toThrow(/before any path/u);
    for (const bad of ['assets/*.js', '/a/*/b/*', 'https://x.example/*', '/a\tCache-Control: x', '/assets/:name', '# a comment']) expect(() => parseAssetHeaders(`${bad}\n`), bad).toThrow(/can't read/u);
  });
});

describe('the stand-in serves files as Cloudflare’s assets do', () => {
  it('the content-hashed files are kept for an hour; everything else is asked for again; the rules file is a 404', async () => {
    const fetcher = assetsFetcher(root);
    const cache = async (path: string) => {
      const res = await get(fetcher, path);
      await res.body?.cancel();
      return [res.status, res.headers.get('cache-control')];
    };
    expect(KEPT_CACHE).toBe('public, max-age=3600, must-revalidate');
    for (const path of ['/assets/login-ABCDEFGH.js', '/assets/chunks/chunk-ABCDEFGH.js', '/assets/auth-ABCDEFGH.css', '/assets/files/font-ABCDEFGH.woff2']) expect(await cache(path), path).toEqual([200, KEPT_CACHE]);
    for (const path of ['/vault.js', '/login.html', '/assets/files/OFL-Font.txt']) expect(await cache(path), path).toEqual([200, ASSET_CACHE_DEFAULT]);
    expect(ASSET_CACHE_DEFAULT).toBe('public, max-age=0, must-revalidate');
    expect(await cache('/_headers')).toEqual([404, null]);
    expect(await cache('/assets/missing-ABCDEFGH.js')).toEqual([404, null]);
  });

  it('the vault root’s rules file (D994’s vault change): one rule; the hashed module is kept for the hour, the pointer at /vault.js is asked for again', async () => {
    expect(parseAssetHeaders(vaultAssetHeaders())).toEqual([{ path: '/assets/*.js', headers: [['cache-control', KEPT_CACHE]] }]);
    const vault = mkdtempSync(join(tmpdir(), 'hana-e2e-assets-vault-'));
    try {
      mkdirSync(join(vault, 'assets'));
      writeFileSync(join(vault, '_headers'), vaultAssetHeaders());
      writeFileSync(join(vault, 'vault.js'), '/* pointer */');
      writeFileSync(join(vault, 'assets', 'vault-ABCDEFGH.js'), '1');
      const fetcher = assetsFetcher(vault);
      const cache = async (path: string) => {
        const res = await get(fetcher, path);
        await res.body?.cancel();
        return [res.status, res.headers.get('cache-control')];
      };
      expect(await cache('/assets/vault-ABCDEFGH.js')).toEqual([200, KEPT_CACHE]);
      expect(await cache('/vault.js')).toEqual([200, ASSET_CACHE_DEFAULT]);
      expect(await cache('/_headers')).toEqual([404, null]);
    } finally {
      rmSync(vault, { recursive: true, force: true });
    }
  });

  it('a root without a rules file: every file is asked for again', async () => {
    const bare = mkdtempSync(join(tmpdir(), 'hana-e2e-assets-bare-'));
    try {
      writeFileSync(join(bare, 'vault.js'), '/* v */');
      const res = await get(assetsFetcher(bare), '/vault.js');
      expect([res.status, res.headers.get('cache-control')]).toEqual([200, ASSET_CACHE_DEFAULT]);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });
});
