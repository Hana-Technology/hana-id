// The fetch transport: what it allows as an endpoint, what each request carries (no cookies, referrer, cache or
// redirects), and the cap on an answer's size. And the module's place in the package: workspace only, unused.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAX_ANSWER_BYTES } from '../../src/evm-preview/limits.ts';
import { fetchTransport, isEndpointUrl, readCapped } from '../../src/evm-preview/transport.ts';

describe('fetchTransport', () => {
  it('endpoints: https, or http on the loopback; never credentials or a fragment', () => {
    for (const ok of ['https://sepolia.base.org', 'https://rpc.example/v1/', 'http://127.0.0.1:8545', 'http://localhost:1']) expect(isEndpointUrl(ok), ok).toBe(true);
    for (const bad of ['http://sepolia.base.org', 'https://user:pw@rpc.example', 'https://rpc.example/#x', 'ws://127.0.0.1', 'javascript:alert(1)', 'not a url', 'http://10.0.0.1']) expect(isEndpointUrl(bad), bad).toBe(false);
    expect(() => fetchTransport('http://rpc.example')).toThrow(TypeError);
  });

  it('posts JSON with no credentials, referrer, cache or redirects, and names itself by origin', async () => {
    const seen: [string, RequestInit][] = [];
    const t = fetchTransport('https://rpc.example/path', async (url, init) => {
      seen.push([String(url), init as RequestInit]);
      return new Response('{"ok":1}', { status: 200 });
    });
    expect(t.name).toBe('https://rpc.example');
    expect(await t.send('{"a":1}', new AbortController().signal)).toBe('{"ok":1}');
    const [url, init] = seen[0] as [string, RequestInit];
    expect(url).toBe('https://rpc.example/path');
    expect(init).toMatchObject({ method: 'POST', body: '{"a":1}', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error', mode: 'cors' });
    expect(init.headers).toEqual({ 'content-type': 'application/json' });
  });

  it('refuses an HTTP error and an answer over the cap (stated or streamed)', async () => {
    const signal = new AbortController().signal;
    await expect(fetchTransport('https://rpc.example', async () => new Response('x', { status: 429 })).send('{}', signal)).rejects.toThrow('HTTP 429');
    const big = 'x'.repeat(MAX_ANSWER_BYTES + 1);
    await expect(fetchTransport('https://rpc.example', async () => new Response(big)).send('{}', signal)).rejects.toThrow('too large');
    const stated = new Response('small', { headers: { 'content-length': String(MAX_ANSWER_BYTES + 1) } });
    await expect(readCapped(stated)).rejects.toThrow('too large');
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(64 * 1024));
      },
    });
    await expect(readCapped(new Response(stream))).rejects.toThrow('too large');
    expect(pulled).toBeLessThan(20); // stopped reading soon after the cap, not at the end
    await expect(readCapped(new Response(new Uint8Array([0xff, 0xfe])))).rejects.toThrow(); // not UTF-8
    expect(await readCapped(new Response('x'.repeat(MAX_ANSWER_BYTES)))).toHaveLength(MAX_ANSWER_BYTES);
  });
});

describe('the module in the package', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { exports: Record<string, string>; publishConfig: { exports: Record<string, unknown> } };
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));

  it('is a workspace subpath, not published, not in the root entry, and left out of the published build', () => {
    expect(pkg.exports['./evm-preview']).toBe('./src/evm-preview/index.ts');
    expect(pkg.publishConfig.exports).not.toHaveProperty('./evm-preview');
    // D1076: the pinned Permit2 table alone, a subpath of its own (it imports nothing), equally unpublished.
    expect(pkg.exports['./evm-preview/permit2-pins']).toBe('./src/evm-preview/permit2-pins.ts');
    expect(pkg.publishConfig.exports).not.toHaveProperty('./evm-preview/permit2-pins');
    expect(readFileSync(join(root, 'src', 'evm-preview', 'permit2-pins.ts'), 'utf8')).not.toMatch(/\bimport\b|\brequire\s*\(/u);
    expect(readFileSync(join(root, 'src', 'index.ts'), 'utf8')).not.toMatch(/evm-preview/u);
    expect(readFileSync(join(root, 'tsconfig.build.json'), 'utf8')).toMatch(/"exclude": \[[^\]]*"src\/evm-preview"/u);
  });

  it('nothing else in src/ imports it (phase 1: nothing calls the engine) but the Solana and Sui test runs, as unpublished', () => {
    // Solana phase 2: src/solana-preview reuses the transport and the view's types; Sui phase 2: src/sui-preview the
    // same (the URL rule, the answer cap and the view's types). Both are left out of the published build too
    // (solana-preview/source.test.ts and sui-preview/source.test.ts "the module in the package").
    const outside = files(join(root, 'src')).filter((f) => !['evm-preview', 'solana-preview', 'sui-preview'].some((m) => relative(join(root, 'src'), f).startsWith(m)));
    for (const f of outside.filter((x) => x.endsWith('.ts'))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/evm-preview/u);
  });

  // A static or dynamic import, a re-export or a require of the module, with any quote (review of PR 230: the first
  // scan saw only single-quoted static imports), also of its directory without a slash (`'../evm-preview'`: the
  // re-review).
  const PREVIEW_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"`])[^'"`]*(?:@hana-id\/core\/evm-preview|\/evm-preview(?:\/|(?=\1)))[^'"`]*\1/u;

  it('the scan sees every way to import it, and not a mere mention', () => {
    for (const yes of [
      "import { previewSource } from '@hana-id/core/evm-preview';",
      'import { previewSource } from "@hana-id/core/evm-preview";',
      'import type { PreviewRun } from "../src/evm-preview/types.ts";',
      "export * from '@hana-id/core/evm-preview';",
      "const m = await import('@hana-id/core/evm-preview');",
      'const m = await import( "@hana-id/core/evm-preview" );',
      'const m = await import(`@hana-id/core/evm-preview`);',
      "import '../../src/evm-preview/index.ts';",
      "const m = require('@hana-id/core/evm-preview');",
      "import { previewSource } from '../evm-preview';",
      "export { previewView } from './evm-preview';",
      'const m = await import("../../src/evm-preview");',
    ]) expect(PREVIEW_IMPORT.test(yes), yes).toBe(true);
    for (const no of ["'packages/core/src/evm-preview/',", '// see @hana-id/core/evm-preview', "import { x } from '@hana-id/core/decode';", "import { evmPreviewProbe } from './lib/evm-preview-probe.ts';"]) expect(PREVIEW_IMPORT.test(no), no).toBe(false);
  });

  // D976 phase 2: the approval window (packages/web src/auth/preview/, and the page build's env check in
  // scripts/gen-envs.ts) is its one caller, with that package's tests and the e2e suite's preview spec. D1076: the
  // auth Worker's config generator and deploy:env's pre-flight read the pinned Permit2 table only (PINS_ONLY).
  const PINS_ONLY: readonly string[] = ['apps/api/scripts/gen-wrangler.ts', 'apps/api/scripts/test/gen-wrangler.test.ts', 'apps/api/scripts/test/gen-mainnet-demo-sonic.test.ts', 'apps/api/scripts/test/pages-wrangler.test.ts', 'scripts/lib/deploy-env.ts', 'scripts/test/deploy-env.test.ts'];
  it('nothing else in the repository imports it but its tests, the probe script and the approval window', () => {
    const repo = join(root, '..', '..');
    const users: string[] = [];
    for (const dir of ['apps', 'packages', 'scripts']) {
      const walk = (d: string) => {
        for (const f of readdirSync(d)) {
          if (f === 'node_modules' || f === 'dist' || f.startsWith('.')) continue;
          const p = join(d, f);
          if (statSync(p).isDirectory()) walk(p);
          else if (/\.(?:[cm]?[jt]sx?|svelte|vue|html)$/u.test(f) && PREVIEW_IMPORT.test(readFileSync(p, 'utf8'))) users.push(relative(repo, p));
        }
      };
      walk(join(repo, dir));
    }
    const allowed = (p: string) =>
      p.startsWith('packages/core/src/evm-preview/') ||
      p.startsWith('packages/core/src/solana-preview/') ||
      p.startsWith('packages/core/src/sui-preview/') ||
      p.startsWith('packages/core/test/') ||
      p.startsWith('packages/core/test-anvil/') ||
      p === 'scripts/lib/evm-preview-probe.ts' ||
      p === 'scripts/test/evm-preview-probe.test.ts' ||
      p.startsWith('packages/web/src/auth/preview/') ||
      p === 'packages/web/src/auth/approve-page.ts' ||
      p === 'packages/web/scripts/gen-envs.ts' ||
      p.startsWith('packages/web/test/auth/') ||
      p === 'packages/web/test/gen-envs.test.ts' ||
      // Tests that mock core's awaiting list to prove the build and deploy checks default to it (mock specifiers only).
      p === 'packages/web/test/gen-envs-awaiting-default.test.ts' ||
      p === 'apps/api/scripts/test/gen-wrangler-awaiting-default.test.ts' ||
      p === 'scripts/test/deploy-env-awaiting-default.test.ts' ||
      p === 'apps/e2e/test/stack.test.ts' ||
      p === 'apps/e2e/tests/approval-preview.spec.ts' ||
      p === 'apps/e2e/tests/approval-preview-mainnet-demo.spec.ts' ||
      p === 'apps/e2e/tests/approval-preview-mainnet-demo-sonic.spec.ts' ||
      // The live smoke runner's own e2e test: the scripted node answers its stand-in providers.
      p === 'apps/live-smoke/runner/e2e/preview.spec.ts' ||
      PINS_ONLY.includes(p);
    expect(users.filter((p) => !allowed(p))).toEqual([]);
    // D1076: the checks that refuse to build or deploy the switch without a Permit2 pin take the pinned table (and the
    // list of pins awaiting the Tech Lead's re-derive) and nothing else of the engine.
    for (const p of PINS_ONLY) {
      const text = readFileSync(join(repo, p), 'utf8');
      const specifiers = [...text.matchAll(new RegExp(PREVIEW_IMPORT.source, 'gu'))].map((m) => /(['"`])([^'"`]*)\1/u.exec(m[0])![2]);
      expect(specifiers.length, p).toBeGreaterThan(0);
      for (const sp of specifiers) expect(sp, p).toBe('@hana-id/core/evm-preview/permit2-pins');
      const named = [...text.matchAll(/\{([^}]*)\}\s*(?:from\s*|=\s*await\s+import\s*\(\s*)['"`]@hana-id\/core\/evm-preview\/permit2-pins['"`]/gu)].map((m) => m[1]!.trim());
      expect(named.length, p).toBe(specifiers.length);
      for (const n of named) expect(['PERMIT2_CODE_HASHES', 'PERMIT2_PINS_AWAITING_TECH_LEAD', 'PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD'], p).toContain(n);
    }
  });
});
