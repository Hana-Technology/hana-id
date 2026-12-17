// Cloudflare deployment targets shared by every Worker's `gen` (apps/*/scripts/gen-wrangler.ts): which account a
// generated config deploys to, and a Custom Domain on a hostname of a zone in that account (D404).
import { isLoopbackHost } from './origins.ts';

/** A Cloudflare account id: 32 lowercase hex characters (Workers & Pages → Account details). Not a secret. */
export const CLOUDFLARE_ACCOUNT_ID_RE = /^[0-9a-f]{32}$/u;

/**
 * The variables wrangler takes an account id from: `CF_ACCOUNT_ID` is its old name, read when `CLOUDFLARE_ACCOUNT_ID`
 * is unset (wrangler 4.172.1), so both are checked against the manifest's account (PR 528's security review, L1).
 */
export const ACCOUNT_ID_VARIABLES = ['CLOUDFLARE_ACCOUNT_ID', 'CF_ACCOUNT_ID'] as const;

/**
 * The refusal of an account-id variable in the shell that names another account than the manifest's (`where`,
 * `expected`): it names the variable, never its value (the deploy scripts show such variables by name only; PR 528's
 * review). Shared by accountIdFields and accountIdEnv so the two read alike.
 */
function otherAccountMessage(name: string, where: string, expected: string): string {
  return `${name} in your shell names another Cloudflare account than ${where} (${expected}). The scripts name the manifest's account themselves: unset ${name} (or set it to ${expected}) and run this again.`;
}

/**
 * The `account_id` a generated wrangler config pins, as an object to spread into the config: `{account_id}` when the
 * manifest names the account (`cloudflare.accountId`, `watchdog.cloudflare.accountId`), else `{}` (wrangler then
 * deploys to `CLOUDFLARE_ACCOUNT_ID`, or to the login's only account, and asks when the login has several).
 *
 * Refuses a `CLOUDFLARE_ACCOUNT_ID` (or `CF_ACCOUNT_ID`) in the environment that is malformed or names another account
 * than the manifest (by the variable's name; its value is never printed):
 * during an account move (docs/operations.md "Moving an env to another Cloudflare account") the shell can hold either
 * account's id, and a config deployed with the other one would put a Worker, or a secret, on the wrong account.
 */
export function accountIdFields(expected: string | undefined, where: string, env: Readonly<Record<string, string | undefined>> = process.env): { account_id?: string } {
  for (const name of ACCOUNT_ID_VARIABLES) {
    const fromEnv = env[name]?.trim();
    if (fromEnv && !CLOUDFLARE_ACCOUNT_ID_RE.test(fromEnv)) throw new Error(`${name} is not a Cloudflare account id (32 lowercase hex characters)`);
  }
  if (expected === undefined) return {};
  if (!CLOUDFLARE_ACCOUNT_ID_RE.test(expected)) throw new Error(`${where} ${expected} is not a Cloudflare account id (32 lowercase hex characters)`);
  for (const name of ACCOUNT_ID_VARIABLES) {
    const fromEnv = env[name]?.trim();
    if (fromEnv && fromEnv !== expected) throw new Error(otherAccountMessage(name, where, expected));
  }
  return { account_id: expected };
}

/**
 * The environment a script gives a `wrangler` (or Cloudflare API) child process that acts on the account the manifest
 * names: `{CLOUDFLARE_ACCOUNT_ID: expected}`, else `{}` (wrangler then uses its config's `account_id`, the shell's
 * `CLOUDFLARE_ACCOUNT_ID` or the login's only account, as before). A login that sees several accounts needs it for
 * every read made outside a generated config (2026-12-09: `wrangler deployments status` answered "Available accounts
 * are…").
 *
 * Refuses a `CLOUDFLARE_ACCOUNT_ID` already in the environment that names another account, rather than overriding it
 * either way: the person meant one of the two, and only they know which (the message names the manifest's account, not
 * the shell's value). Without `expected` nothing is checked.
 */
export function accountIdEnv(expected: string | undefined, where: string, env: Readonly<Record<string, string | undefined>> = process.env): { CLOUDFLARE_ACCOUNT_ID?: string } {
  if (expected === undefined) return {};
  if (!CLOUDFLARE_ACCOUNT_ID_RE.test(expected)) throw new Error(`${where} ${expected} is not a Cloudflare account id (32 lowercase hex characters)`);
  for (const name of ACCOUNT_ID_VARIABLES) {
    const fromEnv = env[name]?.trim();
    if (fromEnv && fromEnv !== expected) throw new Error(otherAccountMessage(name, where, expected));
  }
  return { CLOUDFLARE_ACCOUNT_ID: expected };
}

/**
 * The placement of a Worker served on its own hostname as a Cloudflare Custom Domain: `routes: [{pattern: <host>,
 * custom_domain: true}]`, no `workers.dev` URL and no preview URLs (the Worker exists on that hostname only). The zone
 * must be on the Worker's account; `wrangler deploy` creates the DNS record and the certificate, and refuses a hostname
 * that already has a DNS record (https://developers.cloudflare.com/workers/configuration/routing/custom-domains/).
 *
 * `origin` must be a bare https origin on a DNS name: a Custom Domain covers the whole hostname (no path), always on
 * 443 (no port).
 */
export function customDomainPlacement(field: string, origin: string): { workers_dev: false; preview_urls: false; routes: { pattern: string; custom_domain: true }[] } {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new Error(`${field} ${origin} is not a URL`);
  }
  if (url.protocol !== 'https:') throw new Error(`${field} ${origin}: a Custom Domain is https`);
  if (url.port) throw new Error(`${field} ${origin}: a Custom Domain can't have a port`);
  if (url.origin !== origin.replace(/\/+$/u, '') || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`${field} ${origin}: a Custom Domain covers a whole hostname, so this must be a bare origin (no path, query or fragment)`);
  }
  if (isLoopbackHost(url.hostname)) throw new Error(`${field} ${origin}: a loopback host can't be a Custom Domain`);
  if (url.hostname.endsWith('.workers.dev')) throw new Error(`${field} ${origin}: a workers.dev hostname is the Worker's workers.dev URL, not a Custom Domain`);
  return { workers_dev: false, preview_urls: false, routes: [{ pattern: url.hostname, custom_domain: true }] };
}
