// The staff CLI's part of an app's ways to sign in: `--login-methods google|email|google,email` on app:create and
// app:settings. The rules are console-core's (sign-in-methods.ts), the ones the API and the console keep.
//
// app:settings <app> --login-methods <m> --reason "<why>" [--yes]: alone, with a dry run and a reason, like --passkey.
// It sets every app (not deleted) on the app's scope in one write, because apps that share a wallet offer the same ways
// to sign in: all of them, or nothing when any of them changed since it was read. Each app gets its own `app_changes`
// row, `settings.changed` with `{ loginMethods, reason }`, which its partner's email about sign-in changes is made from.
import type { Manifest } from '@hana-id/env';
import {
  SIGN_IN_EMAIL_NOT_READY,
  SIGN_IN_METHODS,
  type SignInMethods,
  type SignInScope,
  emailOffScopeProblem,
  emailOnlyScopeProblem,
  googleMaybeUsedSql,
  scopeLoginMethodsSql,
  signInChangeProblem,
  signInMethodsOf,
} from '@hana-id/console-core';
import { type CliActor, type HotWrite, committed, ledger } from './admin-sql.ts';
import { type Args, CliError } from './cli.ts';
import { sql } from './sql.ts';

/** The flag's value, or undefined when it isn't given. */
export function parseLoginMethodsArg(args: Args): SignInMethods | undefined {
  const v = args.str('login-methods');
  if (v === undefined) return undefined;
  if (!(SIGN_IN_METHODS as readonly string[]).includes(v)) throw new CliError(`--login-methods must be one of ${SIGN_IN_METHODS.join(' | ')}: an app always has at least one way to sign in`);
  return v as SignInMethods;
}

/** `get_scope`'s answer as the rules read it; null for a scope that isn't registered. A part that is missing or odd reads as "Google may be let in". */
export function signInScopeFrom(scope: unknown): SignInScope | null {
  if (scope === null || scope === undefined) return null;
  const s = scope as { clients?: unknown; allow_shared?: unknown; pending?: unknown };
  const clients = (Array.isArray(s.clients) ? s.clients : []).filter((c): c is [string, string] => Array.isArray(c) && c.length === 2 && c.every((x) => typeof x === 'string'));
  return {
    clients,
    allow_shared: s.allow_shared !== false,
    pending: Array.isArray(s.pending) ? (s.pending as { change: unknown }[]) : [{ change: { SetAllowShared: { allow: true } } }],
  };
}

/** The `login_methods` of the scope's apps (not deleted) as a JSON array, one row. */
export const signInOfScopeSql = (scopeId: string): string => `SELECT ${scopeLoginMethodsSql(sql`${scopeId}`)} AS methods`;

export interface SignInRow {
  id: string;
  name: string;
  org_id: string;
  scope_id: string;
  settings_version: number;
  login_methods: string;
}

/** Every app (not deleted) on the scope, in id order, each with whether anyone may have used Google on the scope. */
export const signInRowsSql = (scopeId: string): string =>
  `SELECT id, name, org_id, scope_id, settings_version, login_methods, ${googleMaybeUsedSql(sql`${scopeId}`)} AS google_maybe_used FROM apps WHERE ${sql`scope_id = ${scopeId}`} AND deleted_at IS NULL ORDER BY id`;

export interface SignInPlan {
  write: HotWrite | null;
  lines: string[];
}

/** One write that sets `to` on every app of a scope, or a refusal by the shared rules. `scope` is the chain's (null: not registered). */
export function planLoginMethods(
  m: Pick<Manifest, 'addGoogleToEmailOnly'>,
  apps: readonly SignInRow[],
  to: SignInMethods,
  ctx: { googleMaybeUsed: boolean; scope: SignInScope | null; now: number; actor: CliActor; requestId: string; reason: string },
): SignInPlan {
  const scopeId = apps[0]!.scope_id;
  const change = apps.filter((a) => signInMethodsOf(a.login_methods) !== to);
  for (const a of change) {
    const problem = signInChangeProblem({
      from: signInMethodsOf(a.login_methods),
      to,
      others: [],
      googleMaybeUsed: ctx.googleMaybeUsed,
      passkey: a.login_methods.split(',').includes('passkey'),
      addGoogleOn: m.addGoogleToEmailOnly?.enabled === true,
    });
    if (problem) throw new CliError(`${a.id}: ${problem}`);
  }
  if (to === 'email' && change.length) {
    const problem = ctx.scope ? emailOnlyScopeProblem(scopeId, ctx.scope) : SIGN_IN_EMAIL_NOT_READY;
    if (problem) throw new CliError(`Scope ${scopeId}: ${problem}`);
  }
  if (to === 'google' && change.length) {
    const problem = ctx.scope ? emailOffScopeProblem(scopeId, ctx.scope) : 'the contract doesn’t have it, so nothing shows that Google sign-in works there.';
    if (problem) throw new CliError(`Scope ${scopeId}: ${problem}`);
  }
  const lines = apps.map((a) => {
    const from = signInMethodsOf(a.login_methods);
    return `${a.id} "${a.name}": sign-in methods ${from === to ? `already ${to}` : `${from} → ${to}`}`;
  });
  if (!change.length) return { write: null, lines };
  // As read: the scope's apps, their versions and methods; and for email alone, still no sign of a sign-in.
  const read = JSON.stringify(apps.map((a) => [a.id, a.settings_version, a.login_methods]));
  const asRead = `(SELECT json_group_array(json_array(id, settings_version, login_methods)) FROM (SELECT id, settings_version, login_methods FROM apps WHERE ${sql`scope_id = ${scopeId}`} AND deleted_at IS NULL ORDER BY id)) = ${sql`${read}`}`;
  const holds = to === 'email' ? `${asRead} AND NOT ${googleMaybeUsedSql(sql`${scopeId}`)}` : asRead;
  const done = committed(ctx.requestId);
  const statements = change.flatMap((a, i) => {
    const next = a.login_methods.split(',').includes('passkey') ? `${to},passkey` : to;
    const row = { at: ctx.now, orgId: a.org_id, appId: a.id, scopeId, kind: 'settings.changed', detail: { loginMethods: to, reason: ctx.reason }, actor: ctx.actor, requestId: i === 0 ? ctx.requestId : `${ctx.requestId}:${i}` };
    return [ledger(row, i === 0 ? holds : done), `UPDATE apps SET ${sql`settings_version = ${a.settings_version + 1}, login_methods = ${next}`} WHERE ${sql`id = ${a.id}`} AND ${done}`];
  });
  return { write: { statements, requestId: ctx.requestId }, lines };
}
