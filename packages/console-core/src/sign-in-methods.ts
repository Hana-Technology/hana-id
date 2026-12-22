// Which ways to sign in an app may offer (`apps.login_methods`, its Google and email part), and what may change: the one
// set of rules the API (its settings and app creation), the console's server and the staff CLI share.
//
// Why there are rules at all: a person must end up with one wallet, whichever way they sign in. An email wallet can be
// found from the address, so adding Google later is safe once the wallet page asks. The other way round there may be
// no record, so: email is never taken away by adding Google, Google stays once someone may have used it, and no app may
// offer Google alone beside an app with email on the same wallet settings (scope).

export const SIGN_IN_METHODS = ['google', 'email', 'google,email'] as const;
export type SignInMethods = (typeof SIGN_IN_METHODS)[number];

/** The aud of the scope's email client on chain (issuer: `client-proof.ts` emailClientAud). */
export const emailClientAudOf = (scopeId: string): string => `email:${scopeId}`;

/** An app always has one way to sign in. */
export const SIGN_IN_LAST_METHOD = 'At least one way to sign in must stay on.';
/** Adding Google keeps email. */
export const SIGN_IN_EMAIL_STAYS = 'Email stays on when you add Google.';
/** The env's `addGoogleToEmailOnly` switch is off. */
export const SIGN_IN_NO_GOOGLE_YET = 'Google can’t be added to this app yet.';
/** Someone signed in here before, and we can't show that it wasn't with Google. */
export const SIGN_IN_GOOGLE_STAYS = 'People may have used Google to sign in here, so Google stays on.';
export const SIGN_IN_PASSKEY_NEEDS_GOOGLE = 'This app has passkeys, which need Google. Ask Journear to turn passkeys off first.';
/** One app of several on the same wallet settings. */
export const SIGN_IN_SAME_METHODS = 'Apps that share a wallet use the same ways to sign in. Ask Journear to change them together.';
/** Email alone needs the scope's email client in force. */
export const SIGN_IN_EMAIL_NOT_READY = 'Add email sign-in to your wallet settings first.';
/** Email alone needs a scope the contract takes no Google sign-in for, now or once a waiting change is executed. */
export const SIGN_IN_GOOGLE_ON_CHAIN = 'Turn Google off in your wallet settings first.';
/** Staff only: a new app asked to offer Google on wallet settings that take email alone. */
export const SIGN_IN_EMAIL_ONLY_WALLET = 'These wallet settings take email sign-in only, so the app must be email only.';
/** Staff only: a new app asked to offer Google alone on wallet settings with email sign-in. */
export const SIGN_IN_EMAIL_WALLET = 'These wallet settings have email sign-in, so the app must offer email too.';

const has = (m: string, one: 'google' | 'email'): boolean => m.split(',').includes(one);

/** The Google and email part of `apps.login_methods`; a value with neither reads as Google, as the console shows it. */
export function signInMethodsOf(raw: string | null | undefined): SignInMethods {
  const named = (raw ?? '').split(',').map((s) => s.trim());
  const email = named.includes('email');
  return email ? (named.includes('google') ? 'google,email' : 'email') : 'google';
}

/** What `get_scope` says about ways to sign in. */
export interface SignInScope {
  clients: readonly (readonly [string, string])[];
  allow_shared: boolean;
  pending: readonly { change: unknown }[];
}

const hasEmailClient = (scopeId: string, s: SignInScope): boolean => s.clients.some(([p, a]) => p === 'email' && a === emailClientAudOf(scopeId));

/** A waiting change that would let Google in once executed. */
const addsGoogle = (change: unknown): boolean => {
  const c = change as { AddClient?: { provider?: unknown }; SetAllowShared?: { allow?: unknown } } | null;
  return c?.AddClient?.provider === 'google' || c?.SetAllowShared?.allow === true;
};

/** Why an app on this scope can't be email only, or null: the email client is in force and the contract takes no Google sign-in. */
export function emailOnlyScopeProblem(scopeId: string, s: SignInScope): string | null {
  if (!hasEmailClient(scopeId, s)) return SIGN_IN_EMAIL_NOT_READY;
  if (s.allow_shared || s.clients.some(([p]) => p === 'google') || s.pending.some((p) => addsGoogle(p.change))) return SIGN_IN_GOOGLE_ON_CHAIN;
  return null;
}

/**
 * Why an app on this scope can't stop offering email, or null: the contract takes email there but no Google sign-in yet
 * (a waiting change that would add Google doesn't count), so with Google alone nobody could sign in.
 */
export function emailOffScopeProblem(scopeId: string, s: SignInScope): string | null {
  return hasEmailClient(scopeId, s) && !s.allow_shared && !s.clients.some(([p]) => p === 'google') ? SIGN_IN_LAST_METHOD : null;
}

/**
 * What an owner must be told before Google sign-in is taken off a scope on chain (one of its Google clients removed, or
 * shared login turned off): at most one of the two, the one that is true there.
 * - `stops_all_sign_in`: nobody can sign in to any app on the scope any more, by email either.
 * - `locks_out_google_users`: an app on the scope loses its Google sign-in, and another one goes on.
 */
export type GoogleRemovalWarning = 'stops_all_sign_in' | 'locks_out_google_users';

/** What is taken off: one of the scope's Google clients, by its aud, or shared login. */
export type GoogleRemoval = { client: string } | 'shared_login';

/**
 * The Google sign-in `GET /v1/app` can offer an app on this scope: its pinned client alone where it has one, else any of
 * the scope's, else a shared one.
 */
const googleServed = (app: ActiveAppSignIn, s: Pick<SignInScope, 'clients' | 'allow_shared'>): boolean =>
  app.googleClient !== null ? s.clients.some(([p, a]) => p === 'google' && a === app.googleClient) : s.allow_shared || s.clients.some(([p]) => p === 'google');

/**
 * The warning before `removed` goes, or null: no active app loses its Google sign-in. It is a warning, never a refusal: a
 * misused client must be stoppable at once. An app that lists Google and lost it doesn't open at all, with email on too
 * (`no_google_client`), so email goes on only in an app that offers email alone. `apps` is null when the API didn't say
 * what they are: then the stronger warning, unless an app can't be hit (a client of the scope's own comes before a shared one).
 */
export function googleRemovalWarning(scopeId: string, s: SignInScope, removed: GoogleRemoval, apps: readonly ActiveAppSignIn[] | null): GoogleRemovalWarning | null {
  const after =
    removed === 'shared_login'
      ? { clients: s.clients, allow_shared: false }
      : { clients: s.clients.filter(([p, a]) => p !== 'google' || a !== removed.client), allow_shared: s.allow_shared };
  if (apps === null) return removed === 'shared_login' && s.clients.some(([p]) => p === 'google') ? null : 'stops_all_sign_in';
  const google = apps.filter((a) => has(a.methods, 'google'));
  if (!google.some((a) => googleServed(a, s) && !googleServed(a, after))) return null;
  const goesOn = google.some((a) => googleServed(a, after)) || (hasEmailClient(scopeId, s) && apps.some((a) => a.methods === 'email'));
  return goesOn ? 'locks_out_google_users' : 'stops_all_sign_in';
}

/** The part of the rules that needs only the app itself: what adding Google to an email-only app may do. */
export function addGoogleProblem(from: SignInMethods, to: SignInMethods, addGoogleOn: boolean): string | null {
  if (has(from, 'google') || !has(to, 'google')) return null;
  if (!has(to, 'email')) return SIGN_IN_EMAIL_STAYS;
  return addGoogleOn ? null : SIGN_IN_NO_GOOGLE_YET;
}

/** An app that is on (not suspended or deleted): what it offers, and the one Google client it is pinned to, if any. */
export interface ActiveAppSignIn {
  methods: SignInMethods;
  googleClient: string | null;
}

/** What the database says about signing in on a scope (ConsoleRpc `scopeSignIn`). */
export interface ScopeSignIn {
  /** What each of its apps offers (not deleted), in id order. */
  methods: SignInMethods[];
  /** Its apps that are on, in id order: what `googleRemovalWarning` counts. */
  activeApps: ActiveAppSignIn[];
  /** Someone may have signed in with Google there (`googleMaybeUsedSql`): true when unsure. */
  googleMaybeUsed: boolean;
  /** False where an app there is email only and the env's `addGoogleToEmailOnly` switch is off: Google can't be let in. */
  canAddGoogle: boolean;
}

export interface SignInChange {
  from: SignInMethods;
  to: SignInMethods;
  /** The other apps on the same scope (not deleted), which this change leaves as they are. */
  others: readonly SignInMethods[];
  /** `googleMaybeUsedSql` of the scope. */
  googleMaybeUsed: boolean;
  /** The app also offers passkeys. */
  passkey: boolean;
  /** The env's `addGoogleToEmailOnly` switch. */
  addGoogleOn: boolean;
}

/**
 * Why an app's ways to sign in can't change like this, or null. A change to one way alone also asks the scope as the
 * chain has it: `emailOnlyScopeProblem` for email, `emailOffScopeProblem` for Google.
 */
export function signInChangeProblem(c: SignInChange): string | null {
  if (c.from === c.to) return null;
  const add = addGoogleProblem(c.from, c.to, c.addGoogleOn);
  if (add) return add;
  if (has(c.from, 'google') && !has(c.to, 'google')) {
    if (c.googleMaybeUsed) return SIGN_IN_GOOGLE_STAYS;
    if (c.passkey) return SIGN_IN_PASSKEY_NEEDS_GOOGLE;
  }
  // Apps that offer the same must go on doing so. Apps that already differ (from before this rule) may come closer to
  // each other one at a time, but none may drop to Google alone beside one with email, or to email alone beside one with
  // Google.
  if (c.others.length > 0 && c.others.every((o) => o === c.from)) return SIGN_IN_SAME_METHODS;
  if (c.to === 'google' && c.others.some((o) => has(o, 'email'))) return SIGN_IN_SAME_METHODS;
  // Email alone means no Google anywhere on the wallet settings: not beside an app that still offers it.
  if (c.to === 'email' && c.others.some((o) => has(o, 'google'))) return SIGN_IN_SAME_METHODS;
  return null;
}

export type NewAppSignIn = { ok: true; methods: SignInMethods } | { ok: false; problem: string };

/**
 * The ways to sign in of a new app on a scope: those of the apps already there (all of them, where they differ), else
 * what the scope takes on chain. `asked` (the staff CLI's flag) must agree. `scope` is null where the caller has not
 * read the chain and the scope has apps already.
 */
export function newAppSignIn(i: { asked?: SignInMethods | undefined; others: readonly SignInMethods[]; scopeId: string; scope: SignInScope | null }): NewAppSignIn {
  if (i.others.length > 0) {
    const first = i.others[0]!;
    const shared = i.others.every((o) => o === first) ? first : 'google,email';
    return i.asked === undefined || i.asked === shared ? { ok: true, methods: shared } : { ok: false, problem: SIGN_IN_SAME_METHODS };
  }
  const email = i.scope !== null && hasEmailClient(i.scopeId, i.scope);
  const emailOnly = i.scope === null ? SIGN_IN_EMAIL_NOT_READY : emailOnlyScopeProblem(i.scopeId, i.scope);
  const methods = i.asked ?? (emailOnly === null ? 'email' : email ? 'google,email' : 'google');
  if (methods === 'email') return emailOnly === null ? { ok: true, methods } : { ok: false, problem: emailOnly };
  if (emailOnly === null) return { ok: false, problem: SIGN_IN_EMAIL_ONLY_WALLET };
  if (methods === 'google' && email) return { ok: false, problem: SIGN_IN_EMAIL_WALLET };
  return { ok: true, methods };
}

/**
 * SQL (the API's D1): 1 unless the database shows that nobody has ever signed in on the scope, by any method. A sign-in
 * is not recorded with its method everywhere, so any sign of one counts as Google's: the scope's first session (written
 * as the relay is tried, never cleared), an app's first login or session marker, a kept session, an identity token, or a
 * person in the directory. A scope without a row counts too. `scope` is an SQL expression the caller has quoted.
 */
export const googleMaybeUsedSql = (scope: string): string =>
  `(NOT EXISTS (SELECT 1 FROM scopes gs WHERE gs.scope_id = ${scope} AND gs.first_session_at IS NULL)
    OR EXISTS (SELECT 1 FROM end_users gu WHERE gu.scope_id = ${scope})
    OR EXISTS (SELECT 1 FROM apps ga WHERE ga.scope_id = ${scope} AND (ga.first_login_at IS NOT NULL
         OR EXISTS (SELECT 1 FROM session_markers gm WHERE gm.app_id = ga.id)
         OR EXISTS (SELECT 1 FROM vault_shares gv WHERE gv.app_id = ga.id)
         OR EXISTS (SELECT 1 FROM identity_usage gi WHERE gi.app_id = ga.id))))`;

/** SQL (the API's D1): the scope's apps' `login_methods` (not deleted, `but` left out) as a JSON array, in id order. */
export const scopeLoginMethodsSql = (scope: string, but?: string): string =>
  `(SELECT json_group_array(login_methods) FROM (SELECT gl.login_methods FROM apps gl WHERE gl.scope_id = ${scope}${but === undefined ? '' : ` AND gl.id != ${but}`} AND gl.deleted_at IS NULL ORDER BY gl.id))`;

/** `scopeLoginMethodsSql`'s answer, read. */
export const scopeLoginMethods = (json: string): SignInMethods[] => (JSON.parse(json) as string[]).map(signInMethodsOf);
