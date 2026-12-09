// Which Cloudflare account a script's wrangler child process acts on (2026-12-09, D989): the manifest's
// `cloudflare.accountId` (every Worker of the env but the watchdog) as CLOUDFLARE_ACCOUNT_ID, so a login that sees
// several accounts still reaches the env's own, and the command names its account. Without it in the manifest nothing
// is set, as before. The watchdog's commands are given their own account (`watchdog.cloudflare.accountId`, D86).
import { spawnSync } from 'node:child_process';
import { type Manifest, accountIdEnv } from '@hana-id/env';

/**
 * `{CLOUDFLARE_ACCOUNT_ID}` for a wrangler command on the env's main account, or `{}` when the manifest names none.
 * Throws, in plain words, when the shell's CLOUDFLARE_ACCOUNT_ID names another account (nothing is overridden).
 */
export function mainAccountEnv(m: Pick<Manifest, 'name' | 'cloudflare'>, env: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  return { ...accountIdEnv(m.cloudflare.accountId, `envs/${m.name}.json cloudflare.accountId`, env) };
}

/**
 * `{CLOUDFLARE_ACCOUNT_ID}` for a wrangler command on the watchdog's own account (`watchdog.cloudflare.accountId`,
 * D86), or `{}` when the env has no watchdog or its account is still `UNSET`. wrangler's `d1 migrations list
 * --remote` asks its login before it reads the config's `account_id`, so the config alone isn't enough on a login
 * that sees two accounts (PR 273's review). Throws, as `mainAccountEnv`, when the shell's CLOUDFLARE_ACCOUNT_ID names
 * another account: each command checks the shell against its own account, so a run on both accounts (when they
 * differ) needs the shell's unset, and a watchdog-only run may have it set to the watchdog's account.
 */
export function watchdogAccountEnv(m: Pick<Manifest, 'name' | 'watchdog'>, env: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  const id = m.watchdog?.cloudflare.accountId;
  if (id === undefined || id === 'UNSET') return {};
  return { ...accountIdEnv(id, `envs/${m.name}.json watchdog.cloudflare.accountId`, env) };
}

/** The CLI flag that skips `requireWorkerOnAccount` (a Worker not on the named account yet: a new env, an account move). */
export const NEW_WORKER_FLAG = 'new-worker';
export const NEW_WORKER_HELP = `  --new-worker  the Worker isn't on the manifest's Cloudflare account yet (a new env, or an account move before its
            first deploy): upload without first checking that it is there`;

/** `pnpm exec wrangler secret list --name <worker> --format json`: names only (Cloudflare never returns a value). */
export const workerSecretListArgv = (worker: string): string[] => ['exec', 'wrangler', 'secret', 'list', '--name', worker, '--format', 'json'];

/** Exit status of `workerSecretListArgv(worker)` run in `cwd` with `env` added (its output is not kept). */
export type ListSecrets = (worker: string, cwd: string, env: Readonly<Record<string, string>>) => number | null;

export const defaultListSecrets: ListSecrets = (worker, cwd, env) =>
  spawnSync('pnpm', workerSecretListArgv(worker), { cwd, stdio: ['ignore', 'ignore', 'ignore'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1', ...env } }).status;

/**
 * Before the first `wrangler secret put`/`bulk` to a Worker on a named account (PR 273's review): `wrangler secret
 * put` without a terminal creates a draft Worker on whatever account it is given and uploads to it, reporting
 * success, so a wrong `cloudflare.accountId` that the login can see would put a secret where nothing reads it. The
 * Worker's secret names are listed there first (names only); a failure refuses, unless `newWorker` (`--new-worker`).
 * Nothing is checked when no account is named (`account` is `{}`): wrangler then uses the generated config's account.
 */
export function requireWorkerOnAccount(o: { worker: string; cwd: string; account: Readonly<Record<string, string>>; field: string; newWorker: boolean; list?: ListSecrets }): void {
  const id = o.account.CLOUDFLARE_ACCOUNT_ID;
  if (id === undefined || o.newWorker) return;
  if ((o.list ?? defaultListSecrets)(o.worker, o.cwd, o.account) === 0) return;
  throw new Error(
    `no Worker ${o.worker} on account ${id}: wrong ${o.field}? (\`wrangler secret list --name ${o.worker}\` couldn't read it there.) Nothing was written or uploaded. ` +
      `If the Worker isn't deployed on that account yet (a new env, or an account move before its first deploy), run this again with --${NEW_WORKER_FLAG}.`,
  );
}
