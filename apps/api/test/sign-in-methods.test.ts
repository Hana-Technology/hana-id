// An app's ways to sign in at the API: email alone as a setting, the rules of console-core's sign-in-methods.ts where
// they meet the database and the chain (what counts as "someone may have used Google", the scope's other apps, races),
// a new app's methods, and `GET /v1/app` for a scope born email only.
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import {
  SIGN_IN_EMAIL_NOT_READY,
  SIGN_IN_EMAIL_STAYS,
  SIGN_IN_GOOGLE_ON_CHAIN,
  SIGN_IN_GOOGLE_STAYS,
  SIGN_IN_LAST_METHOD,
  SIGN_IN_NO_GOOGLE_YET,
  SIGN_IN_PASSKEY_NEEDS_GOOGLE,
  SIGN_IN_SAME_METHODS,
  googleMaybeUsedSql,
  newId,
} from '@hana-id/console-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearViewCaches, getScope } from '../src/views.ts';
import { STOP_SCOPE_READ_MS } from '../src/changes/settings.ts';
import { AdminRpc } from '../src/rpc/admin.ts';
import { ConsoleRpc } from '../src/rpc/console.ts';
import { appHeaders, call, chain, newKey, seedApp, uid } from './helpers.ts';
import { type OrgApp, adminRpc, appRow, consoleRpc, hana, member, newOrg, orgApp, ownClock, rows } from './rpc-helpers.ts';

let clock: ReturnType<typeof ownClock>;
beforeEach(() => {
  clock = ownClock({ freeze: true });
  clearViewCaches();
});
afterEach(() => vi.restoreAllMocks());

type Scope = { clients: [string, string][]; allow_shared: boolean; pending: unknown[] };
const GOOGLE: [string, string] = ['google', 'web.apps.googleusercontent.com'];
/** The chain with every scope as `s` says; by default born email only: our email client, no shared login. */
function onChain(s: Partial<Scope> | ((id: string) => Partial<Scope>) = {}) {
  const near = chain();
  near.views.get_scope = (a) => {
    const id = a.scope_id as string;
    return { id, owners: [{ Near: { account_id: 'owner.test.near' } }], clients: [['email', `email:${id}`]], pending: [], action_nonce: 0, allow_shared: false, ...(typeof s === 'function' ? s(id) : s) };
  };
  return near;
}
/** For `onChain`: our email client and a Google client. */
const both = (id: string): Partial<Scope> => ({ clients: [['email', `email:${id}`], GOOGLE] });
const setMethods = (app: { id: string }, m: string) => env.DB.prepare('UPDATE apps SET login_methods = ?1 WHERE id = ?2').bind(m, app.id).run();
const methodsOf = async (id: string) => (await appRow(id)).login_methods;
/** An app nobody has ever signed in to, on a scope of its own. */
async function freshApp(o: { methods?: string } = {}): Promise<OrgApp> {
  const app = await orgApp({ firstSession: null });
  await env.DB.prepare('UPDATE apps SET first_login_at = NULL WHERE id = ?1').bind(app.id).run();
  if (o.methods) await setMethods(app, o.methods);
  return app;
}
/** Another app on `app`'s scope, with the default (Google). */
async function sibling(app: OrgApp): Promise<OrgApp> {
  const id = newId('app');
  await env.DB.prepare("INSERT INTO apps (id, name, scope_id, org_id, publishable_key, status, plan, created_at, origins_version, user_ids) VALUES (?1, ?2, ?3, ?4, ?5, 'active', 'free', 5, 0, 'scope')").bind(id, `Beside ${uid()}`, app.scope, app.org, newKey()).run();
  return { ...app, id };
}
const set = (app: OrgApp, loginMethods: string, o: { rpc?: ConsoleRpc; v?: number } = {}) =>
  (o.rpc ?? consoleRpc(clock)).updateSettings({ ...member(), orgId: app.org, appId: app.id, expectedVersion: o.v ?? 0, loginMethods });
const off = (app: OrgApp, v = 0) => consoleRpc(clock).turnOff({ ...member(), orgId: app.org, appId: app.id, what: 'email', expectedVersion: v });
const refused = (error: string) => ({ ok: false, code: 'conflict', error });
const withEnv = (o: Partial<typeof env>) => new ConsoleRpc(createExecutionContext(), { ...env, ...o });
/** env.DB that runs `before` just before a write's batch: another write landing between the read and the commit. */
const racingDb = (before: () => Promise<unknown>): D1Database =>
  new Proxy(env.DB, {
    get(t, p) {
      if (p === 'batch') return async (stmts: D1PreparedStatement[]) => (await before(), t.batch(stmts));
      const v: unknown = Reflect.get(t, p);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });

describe('email alone as a setting', () => {
  it('an app nobody has signed in to, on a scope that takes no Google: from Google and from both; the view and the ledger say so', async () => {
    onChain();
    for (const from of ['google', 'google,email']) {
      const app = await freshApp({ methods: from });
      expect(await set(app, 'email'), from).toEqual({ ok: true, version: 1 });
      expect(await methodsOf(app.id)).toBe('email');
      expect(await consoleRpc(clock).getApp({ ...member(), orgId: app.org, appId: app.id })).toMatchObject({ ok: true, app: { settings: { loginMethods: 'email', canAddGoogle: false } } });
      expect((await rows<{ detail_json: string }>("SELECT detail_json FROM app_changes WHERE app_id = ?1 AND kind = 'settings.changed'", app.id)).map((r) => JSON.parse(r.detail_json))).toEqual([{ loginMethods: 'email' }]);
    }
  });

  it('refused while the scope could still take a Google sign-in, or has no email client', async () => {
    const app = await freshApp({ methods: 'google,email' });
    const cases: [Partial<Scope>, string][] = [
      [{ allow_shared: true }, SIGN_IN_GOOGLE_ON_CHAIN],
      [{ clients: [['email', `email:${app.scope}`], GOOGLE] }, SIGN_IN_GOOGLE_ON_CHAIN],
      [{ pending: [{ id: 1, change: { SetAllowShared: { allow: true } }, unlock_at_ms: 1 }] }, SIGN_IN_GOOGLE_ON_CHAIN],
      [{ clients: [GOOGLE] }, SIGN_IN_EMAIL_NOT_READY],
    ];
    for (const [s, error] of cases) {
      onChain(s);
      expect(await set(app, 'email')).toMatchObject(refused(error));
    }
    chain().views.get_scope = () => null;
    expect(await set(app, 'email')).toMatchObject(refused(SIGN_IN_EMAIL_NOT_READY));
    expect(await methodsOf(app.id)).toBe('google,email');
  });

  it('refused with a passkey, which needs Google', async () => {
    onChain();
    const app = await freshApp({ methods: 'google,email,passkey' });
    expect(await set(app, 'email')).toMatchObject(refused(SIGN_IN_PASSKEY_NEEDS_GOOGLE));
  });
});

describe('Google stays once someone may have used it', () => {
  // Each is one sign of a sign-in, alone; an app of the scope that was deleted counts too.
  const signs: [string, (app: OrgApp) => Promise<unknown>][] = [
    ['the scope’s first session', (a) => env.DB.prepare('UPDATE scopes SET first_session_at = 5 WHERE scope_id = ?1').bind(a.scope).run()],
    ['an app’s first login', (a) => env.DB.prepare('UPDATE apps SET first_login_at = 5 WHERE id = ?1').bind(a.id).run()],
    ['a session marker', (a) => env.DB.prepare('INSERT INTO session_markers (app_id, first_at) VALUES (?1, 5)').bind(a.id).run()],
    ['a person in the directory', (a) => env.DB.prepare('INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES (?1, ?2, ?3, ?4, 5, 5)').bind(`hu_${'a'.repeat(26)}`, `u1_${'b'.repeat(22)}`, 'ABCDEFGH', a.scope).run()],
    [
      'a deleted app’s first login',
      async (a) => {
        const gone = await sibling(a);
        await env.DB.prepare('UPDATE apps SET first_login_at = 5, deleted_at = 6 WHERE id = ?1').bind(gone.id).run();
      },
    ],
  ];
  it.each(signs)('%s', async (_, leave) => {
    onChain();
    const app = await freshApp({ methods: 'google,email' });
    await leave(app);
    expect(await set(app, 'email')).toMatchObject(refused(SIGN_IN_GOOGLE_STAYS));
    expect(await methodsOf(app.id)).toBe('google,email');
  });

  it('a scope without a row counts too: nothing shows that nobody signed in', async () => {
    const used = async (scope: string) => (await env.DB.prepare(`SELECT ${googleMaybeUsedSql('?1')} AS used`).bind(scope).first<{ used: number }>())!.used;
    const app = await freshApp();
    expect(await used(app.scope)).toBe(0);
    expect(await used(`s${uid()}`)).toBe(1);
  });

  it('a kept session and an identity token count too', async () => {
    onChain();
    for (const table of ['vault_shares', 'identity_usage']) {
      const app = await freshApp({ methods: 'google,email' });
      const cols = (await rows<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>(`PRAGMA table_info(${table})`)).filter((c) => c.name === 'app_id' || ((c.notnull || c.pk) && c.dflt_value === null));
      const blob = new Uint8Array(32).fill(7);
      const values = cols.map((c) => (c.name === 'app_id' ? app.id : /BLOB/iu.test(c.type) ? blob : /INT/iu.test(c.type) ? 5 : '2026-12-22'));
      await env.DB.prepare(`INSERT INTO ${table} (${cols.map((c) => c.name).join(', ')}) VALUES (${cols.map((_, i) => `?${i + 1}`).join(', ')})`).bind(...values).run();
      expect(await set(app, 'email'), table).toMatchObject(refused(SIGN_IN_GOOGLE_STAYS));
    }
  });

  it('someone signing in between the read and the write: nothing is written', async () => {
    onChain();
    const app = await freshApp({ methods: 'google,email' });
    const rpc = withEnv({ DB: racingDb(() => env.DB.prepare('UPDATE scopes SET first_session_at = 5 WHERE scope_id = ?1').bind(app.scope).run()) });
    expect(await set(app, 'email', { rpc })).toMatchObject({ ok: false, code: 'version_conflict' });
    expect(await methodsOf(app.id)).toBe('google,email');
  });
});

describe('an email-only app', () => {
  it('email can’t be turned off, by the setting or the kill switch', async () => {
    onChain();
    const app = await freshApp({ methods: 'email' });
    expect(await set(app, 'google')).toMatchObject(refused(SIGN_IN_EMAIL_STAYS));
    expect(await off(app)).toMatchObject(refused(SIGN_IN_LAST_METHOD));
    expect(await methodsOf(app.id)).toBe('email');
  });

  it('Google can be added only with the env’s switch on', async () => {
    onChain({ allow_shared: true });
    const app = await freshApp({ methods: 'email' });
    expect(await set(app, 'google,email')).toMatchObject(refused(SIGN_IN_NO_GOOGLE_YET));
    for (const v of ['ON', 'true', '']) expect(await set(app, 'google,email', { rpc: withEnv({ ADD_GOOGLE_TO_EMAIL_ONLY: v }) }), v).toMatchObject(refused(SIGN_IN_NO_GOOGLE_YET));
    const on = withEnv({ ADD_GOOGLE_TO_EMAIL_ONLY: 'on' });
    expect(await on.getApp({ ...member(), orgId: app.org, appId: app.id })).toMatchObject({ app: { settings: { canAddGoogle: true } } });
    expect(await set(app, 'google', { rpc: on })).toMatchObject(refused(SIGN_IN_EMAIL_STAYS));
    expect(await set(app, 'google,email', { rpc: on })).toEqual({ ok: true, version: 1 });
    // An app with Google has no such line in its view.
    const r = await consoleRpc(clock).getApp({ ...member(), orgId: app.org, appId: app.id });
    expect((r as { app: { settings: object } }).app.settings).not.toHaveProperty('canAddGoogle');
  });
});

describe('email can go off only where Google signs people in', () => {
  it('refused, by the setting and the kill switch, on a scope that takes no Google now; allowed with a Google client or shared login', async () => {
    const app = await freshApp({ methods: 'google,email' });
    for (const pending of [[], [{ id: 1, change: { SetAllowShared: { allow: true } }, unlock_at_ms: 1 }]]) {
      onChain({ pending });
      expect(await set(app, 'google')).toMatchObject(refused(SIGN_IN_LAST_METHOD));
      expect(await off(app)).toMatchObject(refused(SIGN_IN_LAST_METHOD));
    }
    expect(await methodsOf(app.id)).toBe('google,email');
    onChain(both);
    expect(await set(app, 'google')).toEqual({ ok: true, version: 1 });
    await setMethods(app, 'google,email');
    onChain({ allow_shared: true });
    expect(await off(app, 1)).toEqual({ ok: true, version: 2 });
    expect(await methodsOf(app.id)).toBe('google');
  });

  it('the kill switch reads the scope as it is now, never a cached one', async () => {
    const app = await freshApp({ methods: 'google,email' });
    onChain(both);
    await getScope(env, app.scope);
    // The last Google client went a moment later.
    onChain();
    expect(await off(app)).toMatchObject(refused(SIGN_IN_LAST_METHOD));
    expect(await methodsOf(app.id)).toBe('google,email');
  });

  it('the chain down or silent: the kill switch still works; the setting says to try again', async () => {
    const down = () => {
      throw new Error('down');
    };
    onChain().views.get_scope = down;
    const app = await freshApp({ methods: 'google,email' });
    expect(await set(app, 'google')).toMatchObject({ ok: false, code: 'near_unavailable' });
    expect(await methodsOf(app.id)).toBe('google,email');
    expect(await off(app)).toEqual({ ok: true, version: 1 });
    expect(await methodsOf(app.id)).toBe('google');
    // Silent: every request to NEAR hangs.
    await setMethods(app, 'google,email');
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(() => undefined));
    const from = performance.now();
    expect(await off(app, 1)).toEqual({ ok: true, version: 2 });
    expect(performance.now() - from).toBeLessThan(STOP_SCOPE_READ_MS + 2_000);
    expect(await methodsOf(app.id)).toBe('google');
  }, 15_000);
});

describe('apps that share a wallet', () => {
  it('one of several that offer the same can’t change alone, on or off; a deleted one doesn’t count', async () => {
    onChain(both);
    const a = await freshApp();
    const b = await sibling(a);
    expect(await set(a, 'google,email')).toMatchObject(refused(SIGN_IN_SAME_METHODS));
    await setMethods(a, 'google,email');
    await setMethods(b, 'google,email');
    expect(await set(a, 'google')).toMatchObject(refused(SIGN_IN_SAME_METHODS));
    expect(await off(a)).toMatchObject(refused(SIGN_IN_SAME_METHODS));
    await env.DB.prepare('UPDATE apps SET deleted_at = 5 WHERE id = ?1').bind(b.id).run();
    expect(await off(a)).toEqual({ ok: true, version: 1 });
  });

  it('apps that already differ: email can be added; it can’t be taken from one while another keeps it', async () => {
    onChain();
    const a = await freshApp({ methods: 'google,email' });
    const b = await sibling(a);
    const c = await sibling(a);
    expect(await set(b, 'google,email')).toEqual({ ok: true, version: 1 });
    expect(await off(a)).toMatchObject(refused(SIGN_IN_SAME_METHODS));
    expect(await methodsOf(c.id)).toBe('google');
  });

  it('apps that already differ: none goes email only while another offers Google', async () => {
    onChain();
    const a = await freshApp({ methods: 'google,email' });
    const b = await sibling(a);
    expect(await set(a, 'email')).toMatchObject(refused(SIGN_IN_SAME_METHODS));
    await setMethods(b, 'email');
    expect(await set(a, 'email')).toEqual({ ok: true, version: 1 });
  });

  it('scopeSignIn: what the apps offer, whether Google may have been used and may be added; another org’s scope is not found', async () => {
    const a = await freshApp({ methods: 'google,email' });
    const b = await sibling(a);
    const ask = (rpc = consoleRpc(clock), orgId = a.org) => rpc.scopeSignIn({ ...member(), orgId, scopeId: a.scope });
    expect(await ask()).toEqual({ ok: true, methods: expect.arrayContaining(['google', 'google,email']), activeApps: expect.arrayContaining([{ methods: 'google', googleClient: null }, { methods: 'google,email', googleClient: null }]), googleMaybeUsed: false, canAddGoogle: true });
    await setMethods(b, 'email');
    expect(await ask()).toMatchObject({ canAddGoogle: false });
    expect(await ask(withEnv({ ADD_GOOGLE_TO_EMAIL_ONLY: 'on' }))).toMatchObject({ canAddGoogle: true });
    await env.DB.prepare('UPDATE apps SET first_login_at = 5, deleted_at = 6 WHERE id = ?1').bind(b.id).run();
    await env.DB.prepare("UPDATE apps SET google_web_client_id = '1-a.apps.googleusercontent.com' WHERE id = ?1").bind(a.id).run();
    expect(await ask()).toEqual({ ok: true, methods: ['google,email'], activeApps: [{ methods: 'google,email', googleClient: '1-a.apps.googleusercontent.com' }], googleMaybeUsed: true, canAddGoogle: true });
    // A suspended app is not on, but it still counts among the scope's.
    await env.DB.prepare('UPDATE apps SET suspended_by = 1 WHERE id = ?1').bind(a.id).run();
    expect(await ask()).toMatchObject({ methods: ['google,email'], activeApps: [] });
    expect(await ask(undefined, newOrg())).toMatchObject({ ok: false, code: 'not_found' });
  });

  it('another app of the scope changed between the read and the write: nothing is written', async () => {
    onChain(both);
    const a = await freshApp({ methods: 'google,email' });
    const b = await sibling(a);
    const env2 = { ...env, DB: racingDb(() => setMethods(b, 'google,email')) };
    const r = await new ConsoleRpc(createExecutionContext(), env2).turnOff({ ...member(), orgId: a.org, appId: a.id, what: 'email', expectedVersion: 0 });
    expect(r).toMatchObject({ ok: false, code: 'version_conflict' });
    expect(await methodsOf(a.id)).toBe('google,email');
  });
});

describe('“Create an app”', () => {
  const create = (org: string, scopeId: string, rpc = adminRpc()) => rpc.createApp({ ...hana(), orgId: org, scopeId, environment: 'test', name: `App ${uid()}`, origins: [], orgOwnerSubs: [] });
  async function org() {
    const id = newOrg();
    await adminRpc().setSecurityContacts({ ...hana(), orgId: id, emails: ['sec@partner.example'] });
    return id;
  }
  const made = async (r: Awaited<ReturnType<typeof create>>) => {
    if (!r.ok) throw new Error(JSON.stringify(r));
    return { id: r.app.id, methods: await methodsOf(r.app.id), detail: JSON.parse((await rows<{ detail_json: string }>("SELECT detail_json FROM app_changes WHERE app_id = ?1 AND kind = 'app.created'", r.app.id))[0]!.detail_json) as Record<string, unknown> };
  };

  it('on a scope born email only: email alone, the second app too; on a scope with Google: as before', async () => {
    const o = await org();
    const scopeId = `s${uid()}`;
    onChain();
    const first = await made(await create(o, scopeId));
    expect(first).toMatchObject({ methods: 'email', detail: { loginMethods: 'email' } });
    expect((await made(await create(o, scopeId))).methods).toBe('email');
    onChain({ clients: [], allow_shared: true });
    const plain = await made(await create(o, `s${uid()}`));
    expect(plain.methods).toBe('google');
    expect(plain.detail).not.toHaveProperty('loginMethods');
  });

  it('beside apps with email, a new app offers email too', async () => {
    onChain({ clients: [GOOGLE] });
    const a = await freshApp({ methods: 'google,email' });
    expect((await made(await create(a.org, a.scope))).methods).toBe('google,email');
  });

  it('another app of the scope changed between the read and the write: no app', async () => {
    onChain();
    const a = await freshApp();
    const rpc = new AdminRpc(createExecutionContext(), { ...env, DB: racingDb(() => setMethods(a, 'google,email')) });
    expect(await create(a.org, a.scope, rpc)).toMatchObject({ ok: false, code: 'version_conflict' });
    expect(await rows('SELECT id FROM apps WHERE scope_id = ?1', a.scope)).toEqual([{ id: a.id }]);
  });
});

describe('GET /v1/app of an email-only app', () => {
  it('answers no Google at all: google null, email alone, no Google words, whatever the chain still allows', async () => {
    const app = await seedApp();
    await setMethods(app, 'email');
    for (const s of [{}, { allow_shared: true }, { clients: [['email', `email:${app.scope}`], GOOGLE] as [string, string][] }]) {
      clearViewCaches();
      onChain(s);
      const res = await call('/v1/app', { method: 'GET', headers: appHeaders(app) });
      expect(res.status).toBe(200);
      const b = (await res.json()) as Record<string, unknown>;
      expect(b).toMatchObject({ google: null, loginMethods: ['email'], email: { aud: `email:${app.scope}` } });
      const { google: _google, ...rest } = b;
      expect(JSON.stringify(rest)).not.toMatch(/google/iu);
    }
  });
});
