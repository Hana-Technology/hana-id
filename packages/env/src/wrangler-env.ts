// The environment every script gives a wrangler child process (PR 528's security review, M2).
//
// `WRANGLER_LOG_SANITIZE=false` makes wrangler copy each API request's body to its debug log file (the global config
// folder's `logs/`, or `WRANGLER_LOG_PATH`) at every log level: for `wrangler secret put` that body holds the secret's
// value. So the shell's value never reaches wrangler: every child gets wrangler's default, `true`, set explicitly,
// which a `.env` file wrangler loads can't turn off either (wrangler keeps the process's value over a `.env` file's).
// A command that sends a secret's value also writes no log file at all (`WRANGLER_WRITE_LOGS=false`, as d1.ts's
// PRIVATE_WRANGLER_ENV does for personal data).

/** wrangler's log settings no script lets the shell change. */
export const WRANGLER_LOG_PINNED: Readonly<Record<string, string>> = { WRANGLER_LOG_SANITIZE: 'true' };

/** Added for a command whose input or arguments hold a secret's value (`secret put`, `secret bulk`, Hyperdrive). */
export const WRANGLER_SECRET_ENV: Readonly<Record<string, string>> = { WRANGLER_WRITE_LOGS: 'false' };

/** A wrangler child's environment: `base` (default this process's), then the command's own, then WRANGLER_LOG_PINNED. */
export function wranglerChildEnv(base: Readonly<Record<string, string | undefined>> = process.env, own: Readonly<Record<string, string | undefined>> = {}): NodeJS.ProcessEnv {
  return { ...base, ...own, ...WRANGLER_LOG_PINNED };
}

/** The same, for a command that sends a secret's value: no log file either. */
export function wranglerSecretEnv(base: Readonly<Record<string, string | undefined>> = process.env, own: Readonly<Record<string, string | undefined>> = {}): NodeJS.ProcessEnv {
  return wranglerChildEnv(base, { ...own, ...WRANGLER_SECRET_ENV });
}
