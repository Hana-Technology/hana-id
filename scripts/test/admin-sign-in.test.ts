// `--login-methods` on app:create and app:settings (admin-sign-in.ts), against SQLite with every apps/api migration: each
// rule refused before anything is written, every app on the scope changed together or not at all, one history row each.
import type { DatabaseSync } from 'node:sqlite';
import {
  SIGN_IN_EMAIL_NOT_READY,
  SIGN_IN_EMAIL_ONLY_WALLET,
  SIGN_IN_EMAIL_STAYS,
  SIGN_IN_GOOGLE_ON_CHAIN,
  SIGN_IN_GOOGLE_STAYS,
  SIGN_IN_LAST_METHOD,
  SIGN_IN_NO_GOOGLE_YET,
  SIGN_IN_PASSKEY_NEEDS_GOOGLE,
  SIGN_IN_SAME_METHODS,
  type SignInScope,
} from '@hana-id/console-core';
import { loadEnv, type Manifest } from '@hana-id/env';
import { beforeEach, describe, expect, it } from 'vitest';
import { appCreate } from '../lib/admin-apps.ts';
import { appSettings, SETTINGS_CHANGED } from '../lib/admin-settings.ts';
import { signInScopeFrom } from '../lib/admin-sign-in.ts';
import { parseCli } from '../lib/cli.ts';
import { d1Of, newHotDb, seedHotApp, testIds } from './hot-db.ts';

const NOW = Date.UTC(2026, 11, 22, 9);
const env = loadEnv('sandbox-dev');
const SCOPE = 's4';
const EMAIL_ONLY: SignInScope = { clients: [['email', 'email:s4']], allow_shared: false, pending: [] };
const WHY = ['--reason', 'starts with email'];

let db: DatabaseSync;
let out: string[];
let scope: SignInScope | null;
let now: number;
let readScope: () => Promise<SignInScope | null>;
let ids: ReturnType<typeof testIds>;
/** Runs just before a command's write. */
let before: (() => void) | null;

beforeEach(() => {
  db = newHotDb();
  out = [];
  scope = EMAIL_ONLY;
  readScope = async () => scope;
  ids = testIds();
  before = null;
  now = NOW;
});

const d1 = (statement: string) => {
  if (before && /INSERT INTO/u.test(statement)) {
    const f = before;
    before = null;
    f();
  }
  return d1Of(db)(statement);
};
const text = () => out.join('\n');
const common = { d1, now: () => now, log: (l: string) => void out.push(l), actor: { id: 'cli:tester' }, requireC3Api: async () => undefined };
const settings = (app: string, argv: string[], m: Manifest = env) =>
  appSettings(m, app, parseCli(argv, { strings: ['login-methods', 'reason', 'persistence', 'passkey'], booleans: ['yes'] }), 'local D1 test', {
    ...common,
    scopeClients: async () => null,
    scopeSignIn: () => readScope(),
    readFile: () => '',
    newRequestId: ids.request,
    newChangeId: ids.change,
  });
const create = (argv: string[]) =>
  appCreate(env, parseCli(['--org', 'org_legacy', '--scope', SCOPE, '--environment', 'test', '--origin', 'https://app.example', ...argv], { strings: ['org', 'name', 'scope', 'environment', 'login-methods'], multiple: ['origin'], booleans: ['shared-wallet'] }), 'local D1 test', {
    ...common,
    scopeOnChain: async () => scope,
    ids,
  });
const app = (id: string, methods = 'google', scopeId = SCOPE) => {
  seedHotApp(db, { id, key: `pk_test_${id.padEnd(18, 'x')}`, scope: scopeId, firstSessionAt: null });
  db.prepare('UPDATE apps SET login_methods = ? WHERE id = ?').run(methods, id);
  return id;
};
const rows = () => (db.prepare('SELECT id, login_methods, settings_version AS v FROM apps ORDER BY id').all() as { id: string; login_methods: string; v: number }[]).map((r) => [r.id, r.login_methods, r.v]);
const history = () => (db.prepare("SELECT app_id, kind, detail_json FROM app_changes WHERE kind IN ('settings.changed', 'app.created') ORDER BY seq").all() as { app_id: string; kind: string; detail_json: string }[]).map((r) => [r.app_id, r.kind, JSON.parse(r.detail_json) as Record<string, unknown>] as const);

describe('app:settings --login-methods', () => {
  it('sets every app on the scope together, with a dry run first, a reason and a history row each', async () => {
    app('app_a', 'google,email');
    app('app_b');
    app('app_other', 'google', 's5');
    await settings('app_a', ['--login-methods', 'email', ...WHY]);
    expect(text()).toContain('Dry run');
    expect(text()).toContain('app_b "');
    expect(text()).toContain('sign-in methods google → email');
    expect(text()).toContain('Run again with --yes to write it.');
    expect(rows()).toEqual([['app_a', 'google,email', 0], ['app_b', 'google', 0], ['app_other', 'google', 0]]);
    await settings('app_a', ['--login-methods', 'email', ...WHY, '--yes']);
    expect(rows()).toEqual([['app_a', 'email', 1], ['app_b', 'email', 1], ['app_other', 'google', 0]]);
    expect(history()).toEqual(['app_a', 'app_b'].map((id) => [id, 'settings.changed', { loginMethods: 'email', reason: 'starts with email' }]));
    out = [];
    await settings('app_a', ['--login-methods', 'email', ...WHY, '--yes']);
    expect(text()).toContain('no change');
    expect(history()).toHaveLength(2);
  });

  it('needs a reason, one of the three values, and no other setting beside it', async () => {
    app('app_a');
    await expect(settings('app_a', ['--login-methods', 'email'])).rejects.toThrow('--reason');
    for (const v of ['', 'none', 'passkey', 'email,google']) await expect(settings('app_a', [`--login-methods=${v}`, ...WHY]), v).rejects.toThrow('at least one way to sign in');
    await expect(settings('app_a', ['--login-methods', 'email', '--persistence', 'none', ...WHY])).rejects.toThrow('goes alone');
    await expect(settings('app_a', ['--login-methods', 'email', '--passkey', 'off', ...WHY])).rejects.toThrow('goes alone');
  });

  it('keeps every rule, and writes nothing when one refuses', async () => {
    app('app_a', 'google,email');
    app('app_b', 'google,email');
    const refuses = async (to: string, why: string, m: Manifest = env) => {
      const was = rows();
      await expect(settings('app_a', ['--login-methods', to, ...WHY, '--yes'], m), `${to}: ${why}`).rejects.toThrow(why);
      expect(rows()).toEqual(was);
    };
    scope = { ...EMAIL_ONLY, allow_shared: true };
    await refuses('email', SIGN_IN_GOOGLE_ON_CHAIN);
    for (const s of [{ ...EMAIL_ONLY, clients: [] }, null]) {
      scope = s;
      await refuses('email', SIGN_IN_EMAIL_NOT_READY);
    }
    scope = EMAIL_ONLY;
    db.prepare("UPDATE apps SET login_methods = 'google,email,passkey' WHERE id = 'app_b'").run();
    await refuses('email', SIGN_IN_PASSKEY_NEEDS_GOOGLE);
    // Someone signed in to the other app of the scope.
    db.prepare("UPDATE apps SET login_methods = 'google,email', first_login_at = 5 WHERE id = 'app_b'").run();
    await refuses('email', SIGN_IN_GOOGLE_STAYS);
    db.prepare("UPDATE apps SET login_methods = 'email'").run();
    await refuses('google', SIGN_IN_EMAIL_STAYS);
    await refuses('google,email', SIGN_IN_NO_GOOGLE_YET);
    const on = { ...env, addGoogleToEmailOnly: { enabled: true } } as Manifest;
    await refuses('google', SIGN_IN_EMAIL_STAYS, on);
    await settings('app_a', ['--login-methods', 'google,email', ...WHY, '--yes'], on);
    expect(rows().map((r) => r[1])).toEqual(['google,email', 'google,email']);
  });

  it('Google alone only where the scope takes Google; a scope that can’t be read refuses, and says so', async () => {
    app('app_a', 'google,email');
    const run = () => settings('app_a', ['--login-methods', 'google', ...WHY, '--yes']);
    await expect(run()).rejects.toThrow(`Scope s4: ${SIGN_IN_LAST_METHOD}`);
    scope = null;
    await expect(run()).rejects.toThrow('the contract doesn’t have it');
    readScope = async () => Promise.reject(new Error('NEAR RPC gave no answer to get_scope'));
    await expect(run()).rejects.toThrow('NEAR RPC gave no answer to get_scope');
    expect(rows()).toEqual([['app_a', 'google,email', 0]]);
    expect(history()).toEqual([]);
    readScope = async () => ({ ...EMAIL_ONLY, allow_shared: true });
    await run();
    expect(rows()).toEqual([['app_a', 'google', 1]]);
  });

  it('a passkey stays beside Google', async () => {
    app('app_a', 'google,passkey');
    await settings('app_a', ['--login-methods', 'google,email', ...WHY, '--yes']);
    expect(rows()).toEqual([['app_a', 'google,email,passkey', 1]]);
  });

  it('another change, another app or a first sign-in between the read and the write: nothing is written', async () => {
    const races: (() => void)[] = [
      () => db.prepare("UPDATE apps SET settings_version = 7 WHERE id = 'app_b'").run(),
      () => app('app_c'),
      () => db.prepare("UPDATE scopes SET first_session_at = 5 WHERE scope_id = 's4'").run(),
    ];
    for (const race of races) {
      db = newHotDb();
      app('app_a', 'google,email');
      app('app_b', 'google,email');
      before = race;
      await expect(settings('app_a', ['--login-methods', 'email', ...WHY, '--yes'])).rejects.toThrow(SETTINGS_CHANGED);
      expect(rows().filter((r) => r[1] === 'email')).toEqual([]);
      expect(history()).toEqual([]);
    }
  });
});

describe('app:create --login-methods', () => {
  const made = () => rows().map((r) => r[1]);
  it('by default what the scope takes, then what its apps offer; recorded in its history', async () => {
    await create(['--name', 'Mail one']);
    expect(made()).toEqual(['email']);
    expect(text()).toContain('Sign-in methods: email');
    expect(history()[0]![2]).toMatchObject({ loginMethods: 'email' });
    // The scope's apps decide from then on.
    scope = { clients: [], allow_shared: true, pending: [] };
    now += env.appChangeDelayMs + 1;
    await create(['--name', 'Mail two']);
    expect(made()).toEqual(['email', 'email']);
  });

  it('refused when it doesn’t fit the scope or its other apps', async () => {
    for (const m of ['google', 'google,email']) await expect(create(['--name', 'X', '--login-methods', m])).rejects.toThrow(SIGN_IN_EMAIL_ONLY_WALLET);
    scope = { clients: [], allow_shared: true, pending: [] };
    await expect(create(['--name', 'X', '--login-methods', 'email'])).rejects.toThrow(SIGN_IN_EMAIL_NOT_READY);
    await create(['--name', 'Plain', '--login-methods', 'google']);
    now += env.appChangeDelayMs + 1;
    await expect(create(['--name', 'X', '--login-methods', 'google,email'])).rejects.toThrow(SIGN_IN_SAME_METHODS);
    expect(made()).toEqual(['google']);
    expect(history()[0]![2]).not.toHaveProperty('loginMethods');
  });

  it('another app of the scope changed between the read and the write: no app', async () => {
    app('app_a');
    before = () => db.prepare("UPDATE apps SET login_methods = 'google,email'").run();
    await expect(create(['--name', 'Raced'])).rejects.toThrow();
    expect(rows().map((r) => r[0])).toEqual(['app_a']);
  });
});

describe('the scope as read from the chain', () => {
  it('a part that is missing or odd reads as “Google may be let in”', () => {
    expect(signInScopeFrom(null)).toBeNull();
    expect(signInScopeFrom({ clients: [['email', 'email:s4'], 'x'], allow_shared: false, pending: [] })).toEqual(EMAIL_ONLY);
    expect(signInScopeFrom({ clients: [] })).toEqual({ clients: [], allow_shared: true, pending: [{ change: { SetAllowShared: { allow: true } } }] });
  });
});
