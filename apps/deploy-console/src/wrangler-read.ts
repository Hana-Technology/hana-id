// The reads that need wrangler (and the operator's Cloudflare login): the admin's and the watchdog's deployed build
// (deploy-check's observeWrangler: `wrangler deployments status`, then `wrangler versions view`, reading only the
// HANA_BUILD var) and each database's waiting migrations (deploy-check's readD1Migrations: `wrangler d1 migrations list
// <db> --remote`). The same calls `deploy-check <env> --d1` and `--only watchdog` make: the first two read; the list
// may, in wrangler 4.151.1, `CREATE TABLE IF NOT EXISTS` the migrations table (a no-op on a deployed database).
//
// They spawn wrangler and wait for it (spawnSync), so the server runs this file as a child process
// (`node <this file> <env>`, with tsx's loader) and reads the JSON it prints: the page stays live meanwhile.
import { fileURLToPath } from 'node:url';
import type { Manifest } from '@hana-id/env';
import { mainAccountEnv, watchdogAccountEnv } from '@hana-id/scripts/lib/cloudflare-account.ts';
import { type RunResult, type WranglerRun, GROUPS, checkTargets, d1Targets, defaultHasConfig, defaultPnpm, defaultWrangler, observeWrangler, readD1Migrations } from '@hana-id/scripts/lib/deploy-check.ts';
import { redact } from '@hana-id/scripts/lib/run-record.ts';
import { consoleManifest } from './envs.ts';

export interface WranglerReads {
  env: string;
  readAt: string;
  pieces: { name: string; build: string | null; problem: string | null }[];
  databases: { name: string; db: string; pending: string[] | null; problem: string | null }[];
}

export interface WranglerDeps {
  wrangler?: WranglerRun;
  pnpm?: (dir: string, argv: string[], env?: Readonly<Record<string, string>>) => RunResult;
  hasConfig?: (dir: string) => boolean;
  shellEnv?: Readonly<Record<string, string | undefined>>;
  now?: () => number;
}

/** The account env of one side, or the reason it can't be named (a shell naming another account). */
const account = (f: () => Record<string, string>): { env: Record<string, string> } | { why: string } => {
  try {
    return { env: f() };
  } catch (e) {
    return { why: (e as Error).message };
  }
};

export function readViaWrangler(m: Manifest, deps: WranglerDeps = {}): WranglerReads {
  const shell = deps.shellEnv ?? process.env;
  const main = account(() => mainAccountEnv(m, shell));
  const wd = account(() => watchdogAccountEnv(m, shell));
  const pieces = checkTargets(m)
    .filter((t) => t.kind === 'wrangler')
    .map((t) => {
      const side = t.group === 'watchdog' ? wd : main;
      if ('why' in side) return { name: t.name, build: null, problem: redact(side.why) };
      const o = observeWrangler(t, deps.wrangler ?? defaultWrangler);
      return { name: o.name, build: o.build?.id ?? null, problem: o.problem ? redact(o.problem) : null };
    });
  const targets = d1Targets(m, [...GROUPS]);
  const sideOf = (group: string) => (group === 'watchdog' ? wd : main);
  const readable = targets.filter((t) => 'env' in sideOf(t.group));
  const read = new Map(
    readD1Migrations(m, readable, { pnpm: deps.pnpm ?? defaultPnpm, hasConfig: deps.hasConfig ?? defaultHasConfig, main: 'env' in main ? main.env : {}, wd: 'env' in wd ? wd.env : {} }).map((r) => [r.target.db, r]),
  );
  const databases = targets.map((t) => {
    const side = sideOf(t.group);
    if ('why' in side) return { name: t.name, db: t.db, pending: null, problem: redact(side.why) };
    const r = read.get(t.db)!;
    return { name: t.name, db: t.db, pending: r.pending, problem: r.pending === null && r.failure ? redact(r.failure) : null };
  });
  return { env: m.name, readAt: new Date((deps.now ?? Date.now)()).toISOString(), pieces, databases };
}

// Run as a child: `node --import tsx wrangler-read.ts <env>` prints the reads as one JSON line.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const env = process.argv[2] ?? '';
  const got = consoleManifest(env);
  if ('why' in got) {
    process.stdout.write(`${JSON.stringify({ error: got.why })}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`${JSON.stringify(readViaWrangler(got.m))}\n`);
  }
}
