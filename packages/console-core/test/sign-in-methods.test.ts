// The rules of an app's ways to sign in (sign-in-methods.ts), which the API, the console's server and the staff CLI
// share: each refusal with its sentence, and what is allowed beside it.
import { describe, expect, it } from 'vitest';
import { createAppInput, updateSettingsInput } from '../src/rpc.ts';
import {
  SIGN_IN_EMAIL_NOT_READY,
  SIGN_IN_EMAIL_ONLY_WALLET,
  SIGN_IN_EMAIL_STAYS,
  SIGN_IN_EMAIL_WALLET,
  SIGN_IN_GOOGLE_ON_CHAIN,
  SIGN_IN_GOOGLE_STAYS,
  SIGN_IN_METHODS,
  SIGN_IN_LAST_METHOD,
  SIGN_IN_NO_GOOGLE_YET,
  SIGN_IN_PASSKEY_NEEDS_GOOGLE,
  SIGN_IN_SAME_METHODS,
  type SignInChange,
  type SignInScope,
  addGoogleProblem,
  emailOffScopeProblem,
  emailOnlyScopeProblem,
  googleRemovalWarning,
  type ActiveAppSignIn,
  type GoogleRemoval,
  newAppSignIn,
  signInChangeProblem,
  signInMethodsOf,
} from '../src/sign-in-methods.ts';

const S = 's4';
const EMAIL: [string, string] = ['email', 'email:s4'];
const GOOGLE: [string, string] = ['google', 'web.apps.googleusercontent.com'];
const scope = (o: Partial<SignInScope> = {}): SignInScope => ({ clients: [EMAIL], allow_shared: false, pending: [], ...o });
const change = (from: SignInChange['from'], to: SignInChange['to'], o: Partial<SignInChange> = {}) => signInChangeProblem({ from, to, others: [], googleMaybeUsed: false, passkey: false, addGoogleOn: false, ...o });

describe('the column read', () => {
  it('its Google and email part; anything else reads as Google', () => {
    expect(['google', 'email', 'google,email', 'google,passkey', 'google,email,passkey', '', null, undefined, 'passkey'].map(signInMethodsOf)).toEqual(['google', 'email', 'google,email', 'google', 'google,email', 'google', 'google', 'google', 'google']);
  });
});

describe('the settings call', () => {
  const base = { actor: { kind: 'member', id: 'usr_abc', sub: '1', email: 'o@p.example', sessionHash: 'A'.repeat(43) }, requestId: 'req_abcdefgh', clientIp: '203.0.113.7', orgId: 'org_abc', appId: 'app_abc', expectedVersion: 0 };
  it('takes each of the three values, and never none', () => {
    for (const loginMethods of SIGN_IN_METHODS) expect(updateSettingsInput.safeParse({ ...base, loginMethods }).success, loginMethods).toBe(true);
    for (const loginMethods of ['', 'none', 'passkey', 'email,google', 'google,passkey', null, []]) expect(updateSettingsInput.safeParse({ ...base, loginMethods }).success, String(loginMethods)).toBe(false);
  });
  it('“Create an app” takes no sign-in methods: they are worked out', () => {
    expect(Object.keys(createAppInput.shape)).not.toContain('loginMethods');
  });
});

describe('a change', () => {
  it('adding Google never removes email, whatever the switch', () => {
    for (const addGoogleOn of [false, true]) expect(change('email', 'google', { addGoogleOn })).toBe(SIGN_IN_EMAIL_STAYS);
  });
  it('Google can’t be added to an email-only app until the switch is on', () => {
    expect(change('email', 'google,email')).toBe(SIGN_IN_NO_GOOGLE_YET);
    expect(change('email', 'google,email', { addGoogleOn: true })).toBeNull();
    expect(addGoogleProblem('google', 'google,email', false)).toBeNull();
  });
  it('Google stays once someone may have used it, and while the app has passkeys', () => {
    for (const from of ['google', 'google,email'] as const) {
      expect(change(from, 'email', { googleMaybeUsed: true })).toBe(SIGN_IN_GOOGLE_STAYS);
      expect(change(from, 'email', { passkey: true })).toBe(SIGN_IN_PASSKEY_NEEDS_GOOGLE);
      expect(change(from, 'email')).toBeNull();
    }
  });
  it('one app on its own scope: email on and off as before, used or not', () => {
    for (const googleMaybeUsed of [false, true]) {
      expect(change('google', 'google,email', { googleMaybeUsed })).toBeNull();
      expect(change('google,email', 'google', { googleMaybeUsed })).toBeNull();
    }
  });
  it('apps that share a wallet and offer the same don’t part ways', () => {
    expect(change('google', 'google,email', { others: ['google', 'google'] })).toBe(SIGN_IN_SAME_METHODS);
    expect(change('google,email', 'google', { others: ['google,email'] })).toBe(SIGN_IN_SAME_METHODS);
    expect(change('google,email', 'email', { others: ['google,email'] })).toBe(SIGN_IN_SAME_METHODS);
  });
  it('apps that already differ may come closer, but none drops to Google alone beside one with email', () => {
    expect(change('google', 'google,email', { others: ['google', 'google,email'] })).toBeNull();
    expect(change('google,email', 'google', { others: ['google', 'google,email'] })).toBe(SIGN_IN_SAME_METHODS);
    expect(change('google,email', 'google', { others: ['email'] })).toBe(SIGN_IN_SAME_METHODS);
    expect(change('google,email', 'google', { others: ['google'] })).toBeNull();
  });
  it('none goes email only beside an app that still offers Google', () => {
    for (const others of [['google'], ['google', 'google,email'], ['email', 'google']] as const) expect(change('google,email', 'email', { others: [...others] })).toBe(SIGN_IN_SAME_METHODS);
    expect(change('google,email', 'email', { others: ['email'] })).toBeNull();
  });
  it('no change is always fine', () => {
    for (const m of SIGN_IN_METHODS) expect(change(m, m, { others: [m], googleMaybeUsed: true, passkey: true })).toBeNull();
  });
});

describe('a scope that can be email only', () => {
  it('has our email client under its own id, and nothing that lets Google in now or later', () => {
    expect(emailOnlyScopeProblem(S, scope())).toBeNull();
    expect(emailOnlyScopeProblem(S, scope({ pending: [{ change: { SetOwners: { owners: [] } } }, { change: { AddClient: { provider: 'passkey', aud: 'passkey:s4' } } }] }))).toBeNull();
    expect(emailOnlyScopeProblem(S, scope({ clients: [] }))).toBe(SIGN_IN_EMAIL_NOT_READY);
    expect(emailOnlyScopeProblem(S, scope({ clients: [['email', 'email:s5']] }))).toBe(SIGN_IN_EMAIL_NOT_READY);
    expect(emailOnlyScopeProblem(S, scope({ allow_shared: true }))).toBe(SIGN_IN_GOOGLE_ON_CHAIN);
    expect(emailOnlyScopeProblem(S, scope({ clients: [EMAIL, GOOGLE] }))).toBe(SIGN_IN_GOOGLE_ON_CHAIN);
    expect(emailOnlyScopeProblem(S, scope({ pending: [{ change: { AddClient: { provider: 'google', aud: 'x' } } }] }))).toBe(SIGN_IN_GOOGLE_ON_CHAIN);
    expect(emailOnlyScopeProblem(S, scope({ pending: [{ change: { SetAllowShared: { allow: true } } }] }))).toBe(SIGN_IN_GOOGLE_ON_CHAIN);
  });
});

describe('a scope where email can go off', () => {
  it('takes Google now; a waiting change that would add it is not enough', () => {
    expect(emailOffScopeProblem(S, scope())).toBe(SIGN_IN_LAST_METHOD);
    expect(emailOffScopeProblem(S, scope({ pending: [{ change: { SetAllowShared: { allow: true } } }] }))).toBe(SIGN_IN_LAST_METHOD);
    expect(emailOffScopeProblem(S, scope({ allow_shared: true }))).toBeNull();
    expect(emailOffScopeProblem(S, scope({ clients: [EMAIL, GOOGLE] }))).toBeNull();
    // No email client there either: email signs nobody in, so turning it off takes nothing away.
    expect(emailOffScopeProblem(S, scope({ clients: [] }))).toBeNull();
  });
});

describe('the warning before a Google sign-in leaves a scope', () => {
  const SECOND: [string, string] = ['google', 'second.apps.googleusercontent.com'];
  const app = (methods: SignInChange['from'], googleClient: string | null = null): ActiveAppSignIn => ({ methods, googleClient });
  const warn = (s: Partial<SignInScope>, removed: GoogleRemoval, ...apps: ActiveAppSignIn[]) => googleRemovalWarning(S, scope(s), removed, apps);
  const own = { client: GOOGLE[1] };
  it('the last Google: every app that lists it stops opening, with email on too', () => {
    for (const methods of ['google', 'google,email'] as const) {
      expect(warn({ clients: [EMAIL, GOOGLE] }, own, app(methods))).toBe('stops_all_sign_in');
      expect(warn({ clients: [EMAIL], allow_shared: true }, 'shared_login', app(methods), app(methods))).toBe('stops_all_sign_in');
    }
  });
  it('an app pinned to the client loses it though another client or shared login stays', () => {
    for (const s of [{ clients: [EMAIL, GOOGLE, SECOND] }, { clients: [EMAIL, GOOGLE], allow_shared: true }]) {
      expect(warn(s, own, app('google,email', GOOGLE[1]))).toBe('stops_all_sign_in');
      expect(warn(s, own, app('google,email', GOOGLE[1]), app('google,email'))).toBe('locks_out_google_users');
      expect(warn(s, own, app('google,email'))).toBeNull();
    }
    expect(warn({ clients: [GOOGLE, SECOND] }, own, app('google', SECOND[1]))).toBeNull();
    // Pinned to a client that is gone already: nothing more to lose. A pinned app never uses a shared client.
    expect(warn({ clients: [GOOGLE] }, own, app('google', SECOND[1]))).toBeNull();
    expect(warn({ clients: [GOOGLE], allow_shared: true }, 'shared_login', app('google', GOOGLE[1]))).toBeNull();
  });
  it('an app with email alone goes on, if the scope has our email client', () => {
    expect(warn({ clients: [EMAIL, GOOGLE] }, own, app('google'), app('email'))).toBe('locks_out_google_users');
    expect(warn({ clients: [GOOGLE] }, own, app('google'), app('email'))).toBe('stops_all_sign_in');
    expect(warn({ clients: [['email', 'email:s5'], GOOGLE] }, own, app('google'), app('email'))).toBe('stops_all_sign_in');
    expect(warn({ clients: [EMAIL, GOOGLE] }, own, app('email'))).toBeNull();
  });
  it('shared login off beside a Google client of the scope: nothing changes; no app that is on: nothing to stop', () => {
    expect(warn({ clients: [GOOGLE], allow_shared: true }, 'shared_login', app('google'))).toBeNull();
    expect(warn({ clients: [GOOGLE] }, own)).toBeNull();
  });
  it('the API didn’t say: the stronger warning, wherever an app could lose Google', () => {
    const unknown = (s: Partial<SignInScope>, removed: GoogleRemoval) => googleRemovalWarning(S, scope(s), removed, null);
    expect(unknown({ clients: [EMAIL, GOOGLE] }, own)).toBe('stops_all_sign_in');
    expect(unknown({ clients: [EMAIL, GOOGLE, SECOND], allow_shared: true }, own)).toBe('stops_all_sign_in');
    expect(unknown({ clients: [EMAIL], allow_shared: true }, 'shared_login')).toBe('stops_all_sign_in');
    expect(unknown({ clients: [GOOGLE], allow_shared: true }, 'shared_login')).toBeNull();
  });
});

describe('a new app', () => {
  const make = (others: SignInChange['from'][], s: SignInScope | null, asked?: SignInChange['from']) => {
    const r = newAppSignIn({ others, scope: s, scopeId: S, ...(asked ? { asked } : {}) });
    return r.ok ? r.methods : r.problem;
  };
  it('offers what the scope’s other apps offer; all of it where they differ', () => {
    for (const m of SIGN_IN_METHODS) expect(make([m, m], scope())).toBe(m);
    expect(make(['google', 'google,email'], null)).toBe('google,email');
    expect(make(['google', 'email'], null)).toBe('google,email');
    expect(make(['google'], scope(), 'email')).toBe(SIGN_IN_SAME_METHODS);
    expect(make(['email'], scope(), 'google,email')).toBe(SIGN_IN_SAME_METHODS);
    expect(make(['email'], scope(), 'email')).toBe('email');
  });
  it('is the scope’s first: what the scope takes on chain', () => {
    expect(make([], scope())).toBe('email');
    expect(make([], scope({ clients: [], allow_shared: true }))).toBe('google');
    expect(make([], scope({ allow_shared: true }))).toBe('google,email');
    expect(make([], scope({ clients: [EMAIL, GOOGLE] }))).toBe('google,email');
  });
  it('asked for something the scope doesn’t take, or that would leave email out', () => {
    expect(make([], scope({ clients: [GOOGLE] }), 'email')).toBe(SIGN_IN_EMAIL_NOT_READY);
    expect(make([], scope({ allow_shared: true }), 'email')).toBe(SIGN_IN_GOOGLE_ON_CHAIN);
    for (const asked of ['google', 'google,email'] as const) expect(make([], scope(), asked)).toBe(SIGN_IN_EMAIL_ONLY_WALLET);
    expect(make([], scope({ allow_shared: true }), 'google')).toBe(SIGN_IN_EMAIL_WALLET);
    expect(make([], scope({ clients: [GOOGLE] }), 'google,email')).toBe('google,email');
  });
});
