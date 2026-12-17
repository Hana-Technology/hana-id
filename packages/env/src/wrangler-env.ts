// The environment every script gives a wrangler child process (PR 528's security review, M2).
//
// `WRANGLER_LOG_SANITIZE=false` makes wrangler copy each API request's body to its debug log file (the global config
// folder's `logs/`, or `WRANGLER_LOG_PATH`) at every log level: for `wrangler secret put` that body holds the secret's
// value. So the shell's value never reaches wrangler: every child gets wrangler's default, `true`, set explicitly,
// which a `.env` file wrangler loads can't turn off either (wrangler keeps the process's value over a `.env` file's).
// A command that sends a secret's value also writes no log file at all (`WRANGLER_WRITE_LOGS=false`, as d1.ts's
// PRIVATE_WRANGLER_ENV does for personal data).

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * wrangler settings (4.172.1) that send its Cloudflare API calls, or its login and the login's token, somewhere else:
 * the API's base URL (and its old name), the OAuth login's domain, authorize URL and token URL, the staging API and the
 * compliance region's API (D1159, the Tech Lead's option A, 2026-12-17). Every script refuses to run wrangler while one
 * is set, in the shell or in a `.env` file wrangler loads, naming the setting and never its value.
 */
export const WRANGLER_ENDPOINT_REFUSED = [
  'CLOUDFLARE_API_BASE_URL',
  'CF_API_BASE_URL',
  'WRANGLER_TOKEN_URL',
  'WRANGLER_AUTH_DOMAIN',
  'WRANGLER_AUTH_URL',
  'WRANGLER_API_ENVIRONMENT',
  'CLOUDFLARE_COMPLIANCE_REGION',
] as const;

/** The refusal of one of WRANGLER_ENDPOINT_REFUSED: `where` is `in the shell` or `in <file>`; the value is never shown. */
export const wranglerEndpointRefusal = (name: string, where: string): string => `${name} is set (${where}): it sends wrangler's API calls or login elsewhere; unset it and run again.`;

const ENDPOINT_ASSIGNS = new RegExp(`^\\s*(?:export\\s+)?(${WRANGLER_ENDPOINT_REFUSED.join('|')})\\s*[=:]`, 'mu');

/**
 * Why wrangler may not run with this environment, or null: one of WRANGLER_ENDPOINT_REFUSED set in `env` (an empty
 * value counts: wrangler reads it as set), or assigned by a `.env`/`.env.*` file in one of `dirs` (wrangler loads `.env`
 * and `.env.local` from the folder it runs in into its own environment; every `.env*` is read, to be safe). A file that
 * can't be read is refused too. Names only.
 */
export function wranglerEndpointProblem(env: Readonly<Record<string, string | undefined>>, dirs: readonly string[] = [], listDir: (dir: string) => string[] = (d) => readdirSync(d), read: (path: string) => string = (f) => readFileSync(f, 'utf8')): string | null {
  const set = WRANGLER_ENDPOINT_REFUSED.find((k) => env[k] !== undefined);
  if (set) return wranglerEndpointRefusal(set, 'in the shell');
  for (const dir of new Set(dirs)) {
    let names: string[];
    try {
      names = listDir(dir);
    } catch {
      continue;
    }
    for (const name of names.filter((n) => /^\.env(?:\..+)?$/u.test(n)).sort()) {
      const file = join(dir, name);
      let text: string;
      try {
        text = read(file);
      } catch {
        return `${file} can't be read to check that it sets none of wrangler's endpoint settings (${WRANGLER_ENDPOINT_REFUSED.join(', ')}); fix its permissions or remove it, and run again.`;
      }
      const m = ENDPOINT_ASSIGNS.exec(text);
      if (m) return wranglerEndpointRefusal(m[1]!, `in ${file}`);
    }
  }
  return null;
}

/** wrangler's log settings no script lets the shell change. */
export const WRANGLER_LOG_PINNED: Readonly<Record<string, string>> = { WRANGLER_LOG_SANITIZE: 'true' };

/** Added for a command whose input or arguments hold a secret's value (`secret put`, `secret bulk`, Hyperdrive). */
export const WRANGLER_SECRET_ENV: Readonly<Record<string, string>> = { WRANGLER_WRITE_LOGS: 'false' };

/**
 * A wrangler child's environment: `base` (default this process's), then the command's own, then WRANGLER_LOG_PINNED.
 * Throws wranglerEndpointProblem's refusal instead when the result would hold one of WRANGLER_ENDPOINT_REFUSED, or when
 * a `.env` file in `cwd` (the folder the child runs wrangler in, when given) sets one: every wrangler a script starts
 * goes through here, so none can send the login's token or an API call elsewhere (D1159).
 */
export function wranglerChildEnv(base: Readonly<Record<string, string | undefined>> = process.env, own: Readonly<Record<string, string | undefined>> = {}, cwd?: string): NodeJS.ProcessEnv {
  const out = { ...base, ...own, ...WRANGLER_LOG_PINNED };
  const problem = wranglerEndpointProblem(out, cwd === undefined ? [] : [cwd]);
  if (problem) throw new Error(problem);
  return out;
}

/** The same, for a command that sends a secret's value: no log file either. */
export function wranglerSecretEnv(base: Readonly<Record<string, string | undefined>> = process.env, own: Readonly<Record<string, string | undefined>> = {}, cwd?: string): NodeJS.ProcessEnv {
  return wranglerChildEnv(base, { ...own, ...WRANGLER_SECRET_ENV }, cwd);
}
