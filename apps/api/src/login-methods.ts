// The sign-in methods an app offers (`apps.login_methods`, migrations 0010 and 0048; docs/email-login-spec.md "API
// changes"): comma-separated, `'google'` by default, `'google,email'` once the partner turns email on (build plan batch
// 8; the partner console toggle later), and either of those with `,passkey` once passkeys are on for the app
// (passkey-spec.md piece 6, P5-a; nothing sets it yet: the console's and the admin CLI's switch is piece 7). Read beside
// the gate, never in it (apps.ts getAppByKey is the hot path every relay shares): only GET /v1/app and requests that
// carry an email token or a passkey read it; a Google token is held to the column as the gate's row has it. The email issuer parses the same column the same way (apps/email-issuer/src/apps.ts).

import type { SignInMethods } from '@hana-id/console-core';
import type { Env } from './env.ts';

export type LoginMethod = 'google' | 'email' | 'passkey';
export const LOGIN_METHODS: readonly LoginMethod[] = ['google', 'email', 'passkey'];

/** The column's methods, in a fixed order; unknown names are ignored. A missing or empty value is `['google']`. */
export function parseLoginMethods(raw: string | null | undefined): LoginMethod[] {
  const named = (raw ?? 'google')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const methods = LOGIN_METHODS.filter((m) => named.includes(m));
  return raw === null || raw === undefined || raw.trim() === '' ? ['google'] : methods;
}

/** What the partner's settings set (the console's `loginMethods`): the column's token methods, passkey left out. */
export type TokenMethodsSetting = SignInMethods;

/**
 * The column as the console shows and sets it: its Google and email part only (`passkey` is staff's, piece 7). A value
 * the console can't show reads as `'google'`, as before migration 0048.
 */
export function tokenMethodsSetting(raw: string | null | undefined): TokenMethodsSetting {
  const tokens = parseLoginMethods(raw)
    .filter((m) => m !== 'passkey')
    .join(',');
  return tokens === 'email' || tokens === 'google,email' ? tokens : 'google';
}

/**
 * The column's new value when the partner's settings set its token part to `setting`: a `passkey` the column has is
 * kept (a partner turning email on or off never turns passkeys off with it). A passkey needs Google beside it, so the
 * settings refuse `email` alone for an app with one before they come here: the column's CHECK would refuse it too.
 */
export function withTokenMethods(raw: string | null | undefined, setting: TokenMethodsSetting): string {
  return parseLoginMethods(raw).includes('passkey') ? `${setting},passkey` : setting;
}

/** Whether Google may be added to an email-only app in this env (manifest `addGoogleToEmailOnly`). */
export const addGoogleOn = (env: Pick<Env, 'ADD_GOOGLE_TO_EMAIL_ONLY'>): boolean => env.ADD_GOOGLE_TO_EMAIL_ONLY === 'on';

/**
 * The app's login methods. Before migration 0010 the column doesn't exist: every app is Google-only, as the default
 * says (so the API can be deployed before the migration without refusing anything it accepted before). Throws on any
 * other D1 error (callers answer 503 config_unavailable).
 */
export async function appLoginMethods(db: D1Database, appId: string): Promise<LoginMethod[]> {
  try {
    const row = await db.prepare('SELECT login_methods FROM apps WHERE id = ?1').bind(appId).first<{ login_methods: string | null }>();
    return parseLoginMethods(row?.login_methods);
  } catch (err) {
    if (err instanceof Error && /no such column: login_methods/u.test(err.message)) return ['google'];
    throw err;
  }
}
