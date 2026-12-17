// node:fs for the deploy commands' tests (vi.mock): this checkout's `.env` files under apps/<app>/ are never read. A
// listing of an app folder leaves them out, and a read of one throws; a test can put fake ones there instead
// (fakeDotEnv) and see which were read (dotEnvFiles.read). Everything else is the real node:fs.
//
//   vi.mock('node:fs', async (importOriginal) => (await import('./dotenv-fs.ts')).dotEnvFs(importOriginal));
//
// It lets a test run a command's real `.env` scan (deploy-env.ts defaultDotEnvScan: a caller that injects `env`
// without `dotEnv: null` still scans, PR 528's review) on files the test controls.
import type * as Fs from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The fake `.env` files (repo path → text) and the `.env` files read since the last fakeDotEnv (repo paths). */
export const dotEnvFiles: { fake: Record<string, string>; read: string[] } = { fake: {}, read: [] };

/** Sets the fake `.env` files (repo path such as `apps/api/.env` → its text) and clears the read list. */
export function fakeDotEnv(files: Record<string, string> = {}): void {
  dotEnvFiles.fake = files;
  dotEnvFiles.read = [];
}

// Not @hana-id/env's repoRoot: that package imports node:fs, the module this one stands in for.
const root = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]+$/u, '');
const apps = join(root, 'apps');
const isDotEnv = (name: string) => /^\.env(?:\..+)?$/u.test(name);
/** Whether `dir` is an app folder (apps/<app>). */
const isAppDir = (dir: string) => {
  const r = relative(apps, dir);
  return r !== '' && !r.startsWith('..') && !r.includes(sep);
};

export async function dotEnvFs(importOriginal: () => Promise<typeof Fs>): Promise<typeof Fs> {
  const fs = await importOriginal();
  const readdirSync = ((p: Fs.PathLike, options?: unknown) => {
    const listing = fs.readdirSync(p, options as undefined);
    // Only the plain listing of an app folder (the one the scan makes).
    if (options !== undefined || typeof p !== 'string' || !isAppDir(p)) return listing;
    const fakes = Object.keys(dotEnvFiles.fake).filter((f) => dirname(join(root, f)) === p).map((f) => basename(f));
    return [...listing.filter((n) => !isDotEnv(n)), ...fakes];
  }) as typeof fs.readdirSync;
  const readFileSync = ((p: Fs.PathOrFileDescriptor, options?: unknown) => {
    if (typeof p === 'string' && isAppDir(dirname(p)) && isDotEnv(basename(p))) {
      const rel = relative(root, p);
      dotEnvFiles.read.push(rel);
      if (rel in dotEnvFiles.fake) return dotEnvFiles.fake[rel]!;
      throw Object.assign(new Error(`a test read this checkout's ${rel}`), { code: 'EACCES' });
    }
    return fs.readFileSync(p, options as undefined);
  }) as typeof fs.readFileSync;
  return { ...fs, readdirSync, readFileSync, default: { ...fs, readdirSync, readFileSync } } as typeof Fs;
}
