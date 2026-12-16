// The console's data: each route's read, with the real dependencies (this checkout's git, public HTTPS and NEAR RPC
// reads, the run records), a short cache so several tabs don't multiply the reads, and the wrangler reads in a child
// process (./wrangler-read.ts) one at a time per env.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { gitIn } from '@hana-id/scripts/verify-stamp.mjs';
import type { GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import { readContract } from './contract.ts';
import { consoleEnvs, consoleManifest } from './envs.ts';
import { deployTags } from './git.ts';
import { readLanded } from './landed.ts';
import { logTail, readRuns } from './runs.ts';
import type { ConsoleData } from './server.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
export const WRANGLER_READ = join(HERE, 'wrangler-read.ts');
/** The longest the wrangler reads may take (several wrangler runs, each a login check and a read). */
export const WRANGLER_TIMEOUT_MS = 180_000;

/** Runs ./wrangler-read.ts for the env as a child of this node (with tsx's loader) and returns the JSON it printed. */
export function runWranglerRead(env: string, o: { file?: string; timeoutMs?: number; execArgv?: string[] } = {}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...(o.execArgv ?? process.execArgv), o.file ?? WRANGLER_READ, env], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout!.on('data', (b: Buffer) => {
      size += b.length;
      if (size < 4 * 1024 * 1024) chunks.push(b);
    });
    const timer = setTimeout(() => child.kill('SIGTERM'), o.timeoutMs ?? WRANGLER_TIMEOUT_MS);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const last = Buffer.concat(chunks).toString('utf8').trim().split('\n').at(-1) ?? '';
      try {
        const v = JSON.parse(last) as { error?: string };
        if (v && typeof v === 'object' && typeof v.error === 'string') return reject(new Error(v.error));
        return resolve(v);
      } catch {
        return reject(new Error(signal ? `the wrangler reads stopped (${signal}): over ${(o.timeoutMs ?? WRANGLER_TIMEOUT_MS) / 1000} s?` : `the wrangler reads failed (exit ${code})`));
      }
    });
  });
}

/** One read at a time per key (a read in flight is shared), and its answer kept for `ttlMs` after it ends. */
export function cached<T>(ttlMs: number, now: () => number = Date.now): (key: string, f: () => Promise<T>) => Promise<T> {
  const store = new Map<string, { endedAt: number | null; p: Promise<T> }>();
  return (key, f) => {
    const hit = store.get(key);
    if (hit && (hit.endedAt === null || now() - hit.endedAt < ttlMs)) return hit.p;
    const entry: { endedAt: number | null; p: Promise<T> } = { endedAt: null, p: f() };
    store.set(key, entry);
    entry.p.then(
      () => {
        entry.endedAt = now();
      },
      () => {
        if (store.get(key) === entry) store.delete(key);
      },
    );
    return entry.p;
  };
}

export interface DataDeps {
  git?: GitRun;
  fetch?: typeof fetch;
  root?: string;
  wranglerRead?: (env: string) => Promise<unknown>;
}

export function consoleData(deps: DataDeps = {}): ConsoleData {
  const git = deps.git ?? gitIn(repoRoot);
  const envs = consoleEnvs();
  const manifest = (env: string) => {
    const got = consoleManifest(env);
    if ('why' in got) throw new Error(got.why);
    return got.m;
  };
  const landedCache = cached<unknown>(5_000);
  const contractCache = cached<unknown>(5_000);
  const wranglerFlight = cached<unknown>(0);
  return {
    envs: () => envs,
    landed: (env) => landedCache(env, () => readLanded(manifest(env), { git, ...(deps.fetch ? { fetch: deps.fetch } : {}) })),
    contract: (env) => contractCache(env, () => readContract(manifest(env), { git })),
    // A read in flight is shared; once it ends, the next press reads again.
    wrangler: (env) => wranglerFlight(env, () => (deps.wranglerRead ?? runWranglerRead)(env)),
    runs: async (env) => readRuns(env, { tags: deployTags(git, env), ...(deps.root ? { root: deps.root } : {}) }),
    log: async (env, run, log) => logTail(env, run, log, deps.root ? { root: deps.root } : {}),
  };
}
