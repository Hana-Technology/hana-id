// Builds the vault bundle of every env whose manifest sets vaultOrigin and authOrigin, into
// packages/web/dist/pages/<env>/vault (docs/batch-b-spec.md "Packages"):
//
//   pnpm --filter @hana-id/web build:vault [env…]
//
// Each env gets its own bundle with that env's envs.generated.ts entry inlined as constants (src/build-env.ts), so
// nothing is read at runtime. Output, per env, in `<env>/vault/`, which is the vault origin's whole static-assets root
// (apps/api wrangler.vault.jsonc; the auth origin's is `<env>/auth`, so neither origin can serve the other's files):
//   assets/vault-<hash>.js   one self-contained module, no chunks, named by its content's hash (D994's vault change,
//              2026-12-09). Its first line is the build id (`/* hana-build <id> */`, @hana-id/env/build-id, D384), its
//              second the asset epoch (`/* hana-assets <n> */`, build-auth-pages.ts ASSET_EPOCH), so both are in its
//              bytes, its name and its integrity value. The vault page's tag names it with that integrity value: the
//              vault origin's Worker (apps/api src/pages/host.ts) writes the tag into the page the API Worker renders.
//   vault.js   a pointer, not a script that does anything: two comment lines, the build id and then the module's path
//              and integrity value (@hana-id/env/build-id `vaultPointer`). The Worker reads it to write the page's
//              tag; `deploy-check` and the admin's status page read the build id from it, and `deploy-check` then
//              fetches the module it names and compares its bytes with the value. Never kept by a browser.
//   _headers   Cloudflare's static assets read it (it is never served): `/assets/*.js` may be kept by a browser for
//              KEPT_SECONDS (one hour, the same constant as the auth pages' files) without asking again.
// A rebuild replaces the whole `<env>/vault` root and nothing outside it.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VAULT_SCRIPT_RE, type VaultScriptRef, vaultBanner, vaultPointer } from '@hana-id/env/build-id';
import { localBuild } from '@hana-id/env/local-build';
import { build } from 'esbuild';
import type { HanaEnv } from '../src/hana-env.ts';
import { ASSET_DIR, ASSET_EPOCH, HEADERS_FILE, KEPT_CACHE, PAGES_DIST, assetBanner, integrityOf, lateImportProblem, selectEnvs, warningProblem } from './build-auth-pages.ts';
import { ckdKeyProblem } from './ckd-key.ts';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
/** The vault origin's root inside an env's directory (the auth pages' is `auth`). */
export const VAULT_ORIGIN_DIR = 'vault';
/** The pointer's file name, which is its URL path on vaultOrigin (apps/api VAULT_SCRIPT_PATH, `/vault.js`). */
export const VAULT_POINTER = 'vault.js';
/** The module's name before its hash: `assets/vault-<hash>.js` (@hana-id/env/build-id VAULT_SCRIPT_RE). */
export const VAULT_ENTRY_NAME = 'vault';
/** The one rule of the vault root's `_headers`: the hashed module, nothing else (not the pointer). */
export const VAULT_KEPT_PATH = `/${ASSET_DIR}/*.js`;

/** The vault root's `_headers`: its one rule, with the auth pages' own header (KEPT_CACHE, one hour). */
export function vaultAssetHeaders(): string {
  return `${VAULT_KEPT_PATH}\n  Cache-Control: ${KEPT_CACHE}\n`;
}

export interface BuiltVault {
  env: string;
  /** The vault origin's assets root, `<outRoot>/<env>/vault`. */
  dir: string;
  /** The module, `<dir>/assets/vault-<hash>.js`. */
  script: string;
  /** The module's URL path and integrity value, as the pointer and the page's tag say them. */
  ref: VaultScriptRef;
  /** The pointer, `<dir>/vault.js`. */
  pointer: string;
  /** The build id in the module's and the pointer's first line. */
  buildId: string;
  /** The asset epoch in the module's second line (ASSET_EPOCH). */
  epoch: number;
}

/**
 * Builds one env's vault into `<outRoot>/<env.name>/vault`, stamped with `buildId` (default: this checkout's).
 * `epoch` is ASSET_EPOCH except in the test that shows what raising it does.
 */
export async function buildVault(env: HanaEnv, outRoot: string = PAGES_DIST, buildId: string = localBuild().id, epoch: number = ASSET_EPOCH): Promise<BuiltVault> {
  // Before anything is deleted: an id that isn't one never reaches the bundle (it is written into a JS comment).
  const banner = `${vaultBanner(buildId)}\n${assetBanner(epoch)}`;
  const problem = ckdKeyProblem(env);
  if (problem) throw new Error(`Can't build the vault: ${problem}`);
  // The name becomes a path that is deleted recursively: only the manifest names' charset (packages/env manifestPath).
  if (!/^[a-z0-9-]+$/u.test(env.name)) throw new Error(`Invalid environment name: ${env.name}`);
  const dir = join(outRoot, env.name, VAULT_ORIGIN_DIR);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  const result = await build({
    absWorkingDir: webRoot,
    entryPoints: { [VAULT_ENTRY_NAME]: 'src/vault/entry.ts' },
    bundle: true,
    // One file: the page's one tag carries its integrity value, which every browser applies to the tag's own script.
    // A chunk would be loaded by the module's import, where Firefox and WebKit apply no value (D994).
    splitting: false,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    // The build id, then the asset epoch: both in the module's bytes, so in its name and its integrity value.
    banner: { js: banner },
    outdir: join(dir, ASSET_DIR),
    entryNames: '[name]-[hash]',
    define: { __HANA_ENV__: JSON.stringify(env), global: 'globalThis' },
    metafile: true,
    write: true,
    // Nothing is printed by esbuild itself; its warnings are returned, and refuse the build just below.
    logLevel: 'silent',
  });
  const warned = warningProblem(result.warnings);
  if (warned) throw new Error(`Can't build the vault: ${warned}`);
  const outputs = Object.keys(result.metafile.outputs);
  if (outputs.length !== 1) throw new Error(`esbuild produced ${outputs.length} vault outputs, expected one module`);
  // Nothing is imported later (no tag would carry its integrity value): the same refusal as the auth pages' build.
  const late = lateImportProblem(result.metafile.outputs, (out) => readFileSync(join(webRoot, out), 'utf8'));
  if (late) throw new Error(`Can't build the vault: ${late}`);
  const script = join(webRoot, outputs[0] as string);
  const path = `/${relative(dir, script).split('\\').join('/')}`;
  // The one rule reaches every script under assets/: there must be exactly the module this run wrote, hash-named.
  const files = readdirSync(join(dir, ASSET_DIR));
  if (!VAULT_SCRIPT_RE.test(path) || files.length !== 1) throw new Error(`Can't write ${HEADERS_FILE}: the vault's assets are not one content-hashed module`);
  const ref: VaultScriptRef = { path, integrity: integrityOf(readFileSync(script)) };
  writeFileSync(join(dir, HEADERS_FILE), vaultAssetHeaders());
  const pointer = join(dir, VAULT_POINTER);
  writeFileSync(pointer, vaultPointer(buildId, ref));
  return { env: env.name, dir, script, ref, pointer, buildId, epoch };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const envs = selectEnvs(process.argv.slice(2));
  const buildId = localBuild().id;
  for (const env of envs) {
    const built = await buildVault(env, PAGES_DIST, buildId);
    console.log(`built ${relative(process.cwd(), built.script)} (build ${built.buildId})`);
  }
  if (envs.length === 0) console.log('no env sets vaultOrigin and authOrigin: nothing to build');
}
