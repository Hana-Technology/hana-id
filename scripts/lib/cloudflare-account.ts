// Which Cloudflare account a script's wrangler child process acts on (2026-12-09, D989): the manifest's
// `cloudflare.accountId` (every Worker of the env but the watchdog) as CLOUDFLARE_ACCOUNT_ID, so a login that sees
// several accounts still reaches the env's own, and the command names its account. Without it in the manifest nothing
// is set, as before. The watchdog's commands are given their own account (`watchdog.cloudflare.accountId`, D86).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Manifest, accountIdEnv } from '@hana-id/env';
import { wranglerChildEnv, wranglerEndpointProblem } from '@hana-id/env/wrangler-env';

/**
 * Throws when the shell sets one of wrangler's endpoint settings (WRANGLER_ENDPOINT_REFUSED, D1159): every script that
 * names a wrangler command's account comes here before it writes or uploads anything, so a secret uploader refuses
 * before it makes a key, not only at its spawn (wranglerChildEnv refuses there too, with the folder's `.env` files).
 */
function refuseEndpointSettings(env: Readonly<Record<string, string | undefined>>): void {
  const problem = wranglerEndpointProblem(env);
  if (problem) throw new Error(problem);
}

/**
 * `{CLOUDFLARE_ACCOUNT_ID}` for a wrangler command on the env's main account, or `{}` when the manifest names none.
 * Throws, in plain words, when the shell's CLOUDFLARE_ACCOUNT_ID names another account (nothing is overridden), or
 * sets one of wrangler's endpoint settings (D1159).
 */
export function mainAccountEnv(m: Pick<Manifest, 'name' | 'cloudflare'>, env: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  refuseEndpointSettings(env);
  return { ...accountIdEnv(m.cloudflare.accountId, `envs/${m.name}.json cloudflare.accountId`, env) };
}

/**
 * `{CLOUDFLARE_ACCOUNT_ID}` for a wrangler command on the watchdog's own account (`watchdog.cloudflare.accountId`,
 * D86), or `{}` when the env has no watchdog or its account is still `UNSET`. wrangler's `d1 migrations list
 * --remote` asked its login before it read the config's `account_id` (until 4.158.0, which reads it), so the config
 * alone wasn't enough on a login that sees two accounts (PR 273's review); the variable stays, as for every other read. Throws, as `mainAccountEnv`, when the shell's CLOUDFLARE_ACCOUNT_ID names
 * another account: each command checks the shell against its own account, so a run on both accounts (when they
 * differ) needs the shell's unset, and a watchdog-only run may have it set to the watchdog's account.
 */
export function watchdogAccountEnv(m: Pick<Manifest, 'name' | 'watchdog'>, env: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  refuseEndpointSettings(env);
  const id = m.watchdog?.cloudflare.accountId;
  if (id === undefined || id === 'UNSET') return {};
  return { ...accountIdEnv(id, `envs/${m.name}.json watchdog.cloudflare.accountId`, env) };
}

/** A Worker's generated config and the account the manifest names for it. */
export interface ConfigTarget {
  workerName: string;
  /** Its app directory, relative to the repo root. */
  dir: string;
  accountId: string | undefined;
  /** Where that account id comes from in the manifest (`cloudflare.accountId`). */
  accountField: string;
}

/**
 * Why a Worker's generated config (`<root>/<dir>/wrangler.jsonc`) can't be the upload target, or null: it is missing, names another Worker, or pins
 * another account than the manifest (generated before the manifest's move commit, or its gen not run again after
 * the manifest's id changed). wrangler prefers the config's `account_id` to CLOUDFLARE_ACCOUNT_ID, so a stale config
 * would check and upload on the old account.
 */
export function wranglerConfigProblem(t: ConfigTarget, root: string): string | null {
  const path = join(root, t.dir, 'wrangler.jsonc');
  if (!existsSync(path)) return `no ${t.dir}/wrangler.jsonc: run its gen first (it names the account the secrets go to)`;
  let config: { name?: unknown; account_id?: unknown };
  try {
    config = JSON.parse(readFileSync(path, 'utf8').replace(/^\/\/.*\n/u, '')) as typeof config;
  } catch {
    return `${t.dir}/wrangler.jsonc doesn't parse: run its gen again`;
  }
  if (config.name !== t.workerName) return `${t.dir}/wrangler.jsonc is for Worker ${String(config.name)}, not ${t.workerName}: run its gen for this env`;
  if (t.accountId !== undefined && config.account_id !== t.accountId) return `${t.dir}/wrangler.jsonc deploys to ${String(config.account_id ?? "wrangler's default account")}, not ${t.accountField} ${t.accountId}: run its gen again`;
  return null;
}

/** The CLI flag that skips `requireWorkerOnAccount` (a Worker not on the named account yet: a new env, an account move). */
export const NEW_WORKER_FLAG = 'new-worker';
export const NEW_WORKER_HELP = `  --new-worker  the Worker isn't on the manifest's Cloudflare account yet (a new env, or an account move before its
            first deploy): upload without first checking that it is there`;

/** `pnpm exec wrangler secret list --name <worker> --format json`: names only (Cloudflare never returns a value). */
export const workerSecretListArgv = (worker: string): string[] => ['exec', 'wrangler', 'secret', 'list', '--name', worker, '--format', 'json'];

/** What `workerSecretListArgv(worker)` gave: its exit status and, on a failure, what it printed (for the reason). */
export interface ListResult {
  status: number | null;
  output: string;
}

/** Runs `workerSecretListArgv(worker)` in `cwd` with `env` added. */
export type ListSecrets = (worker: string, cwd: string, env: Readonly<Record<string, string>>) => ListResult;

export const defaultListSecrets: ListSecrets = (worker, cwd, env) => {
  const r = spawnSync('pnpm', workerSecretListArgv(worker), {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 4 * 1024 * 1024,
    env: wranglerChildEnv(process.env, { WRANGLER_SEND_METRICS: 'false', CI: '1', ...env }, cwd),
  });
  // The names on success aren't needed; on a failure its words say why.
  return { status: r.status, output: r.status === 0 ? '' : `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
};

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
/** Terminal colour codes (wrangler colours its errors). */
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/gu;

/**
 * Whether wrangler 4.172.1's `secret list` said the Worker doesn't exist on the account it asked: its own words are
 * `Worker "<name>" not found.` (also with ` (env: …)` after the name), in colour or not, any quote style.
 */
export function workerNotFound(output: string, worker: string): boolean {
  const text = output.replace(ANSI_RE, '');
  return new RegExp(`Worker\\s+["'“”\`]?${escapeRe(worker)}["'“”\`]?(?:\\s+\\(env:[^)]*\\))?\\s+not\\s+found`, 'iu').test(text);
}

/**
 * The last lines wrangler printed, safe to show: colour and control characters removed, any line that could carry a
 * credential (an authorization header, a bearer, a token, a key, a cookie, a password) left out, and any long opaque
 * run (a token's shape) cut, each line at most 200 characters. `secret list` prints names only, never a value.
 */
export function safeTail(output: string, lines = 4): string[] {
  return output
    .replace(ANSI_RE, '')
    .split(/\r?\n/u)
    .map((l) => [...l].filter((c) => c >= ' ' && c !== '\u007f').join('').trim())
    .filter((l) => l !== '' && !/authori[sz]ation|bearer|cookie|x-auth|token|api[-_ ]?key|password|secret[-_ ]?key|private[-_ ]?key/iu.test(l))
    .map((l) => l.replace(/[A-Za-z0-9+/=_.-]{40,}/gu, '…').slice(0, 200))
    .slice(-lines);
}

/**
 * Before the first `wrangler secret put`/`bulk` to a Worker on a named account (PR 273's review): `wrangler secret
 * put` without a terminal creates a draft Worker on whatever account it is given and uploads to it, reporting
 * success, so a wrong `cloudflare.accountId` that the login can see would put a secret where nothing reads it. The
 * Worker's secret names are listed there first (names only). wrangler's own "not found" refuses as a probably wrong id
 * (`--new-worker` allows a Worker not deployed there yet); any other failure refuses as "couldn't check", with no
 * mention of `--new-worker` (a login or network problem isn't a reason to skip the check). With `config`, the Worker's
 * generated config must pin the same account first, even with `--new-worker`: wrangler prefers its `account_id` to
 * CLOUDFLARE_ACCOUNT_ID, so a stale config (the manifest's id changed, the gen not run again) would check and upload
 * on the old account. Nothing is checked when no account is named (`account` is `{}`): wrangler then uses the
 * generated config's account.
 */
export function requireWorkerOnAccount(o: {
  worker: string;
  cwd: string;
  account: Readonly<Record<string, string>>;
  field: string;
  newWorker: boolean;
  list?: ListSecrets;
  /** The Worker's generated config, checked first to pin the same account (PR 273's re-check; also with --new-worker). */
  config?: { root: string; dir: string; accountField: string };
}): void {
  const id = o.account.CLOUDFLARE_ACCOUNT_ID;
  if (id === undefined) return;
  if (o.config) {
    const problem = wranglerConfigProblem({ workerName: o.worker, dir: o.config.dir, accountId: id, accountField: o.config.accountField }, o.config.root);
    if (problem) throw new Error(`${problem}. Nothing was written or uploaded.`);
  }
  if (o.newWorker) return;
  const r = (o.list ?? defaultListSecrets)(o.worker, o.cwd, o.account);
  if (r.status === 0) return;
  const tail = safeTail(r.output);
  const said = tail.length ? `\nwrangler said:\n${tail.map((l) => `    ${l}`).join('\n')}` : '';
  if (workerNotFound(r.output, o.worker)) {
    throw new Error(
      `no Worker ${o.worker} on account ${id}: wrong ${o.field}? Nothing was written or uploaded. ` +
        `First check the id: \`wrangler whoami\` lists your accounts. Only if the Worker really isn't deployed there yet ` +
        `(a new env, or an account move before its first deploy), run this again with --${NEW_WORKER_FLAG}.${said}`,
    );
  }
  throw new Error(
    `couldn't check that Worker ${o.worker} is on account ${id} (login or network, or an account id this login can't open: check it with \`wrangler whoami\`): \`wrangler secret list --name ${o.worker}\` failed (exit ${r.status ?? 'none'}). Nothing was written or uploaded.${said}`,
  );
}
