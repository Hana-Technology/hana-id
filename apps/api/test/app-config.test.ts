// GET /v1/app, batch B additions: name, serverTimeMs, google_web_client_id, calls from the Hana pages.
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Rpc, TX_TIMEOUT_MS } from '../src/near/rpc.ts';
import { CONFIG_READ_STALE_MS, VIEW_TIMEOUT_MS, clearViewCaches, getConfig } from '../src/views.ts';
import { ORIGIN, appHeaders, call, chain, newKey, seedApp, uid } from './helpers.ts';
import { AUTH, VAULT, hanaHeaders } from './login-helpers.ts';
import { autoApprovePolicy } from './vault-helpers.ts';

afterEach(() => vi.restoreAllMocks());

const body = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;
const newAud = (): string => `${uid()}.apps.googleusercontent.com`;
const get = (headers: Record<string, string>): Promise<Response> => call('/v1/app', { method: 'GET', headers });
const setWebClient = (appId: string, clientId: string | null): Promise<unknown> => env.DB.prepare('UPDATE apps SET google_web_client_id = ?1 WHERE id = ?2').bind(clientId, appId).run();

describe('GET /v1/app (batch B)', () => {
  it('answers the app’s name and the server clock', async () => {
    const app = await seedApp();
    const aud = newAud();
    chain({ [aud]: app.scope });
    const before = Date.now();
    const res = await get(appHeaders(app));
    const b = await body(res);
    expect(res.status).toBe(200);
    expect(b).toEqual({
      name: `Test ${app.id}`,
      scopeId: app.scope,
      signer: env.SIGNER_ACCOUNT,
      google: { clientId: aud, mode: 'own' },
      loginMethods: ['google'],
      serverTimeMs: expect.any(Number),
      autoApprovePolicy: null,
      rawSign: 'off',
      mainnetDemo: false,
      logoUrl: null,
      identityEmail: 'off',
      // D755, D1099: the chains exportChain and the wallet record take (no Solana: the switch is off).
      walletChains: ['stellar', 'evm', 'near'],
      // A pk_test_ app's response carries the API's own time and phases (docs/api.md "Timings").
      timings: { totalMs: expect.any(Number), phases: { app: expect.any(Number), limits: expect.any(Number), settings: expect.any(Number), chain: expect.any(Number) } },
      requestId: expect.any(String),
    });
    expect(b.serverTimeMs as number).toBeGreaterThanOrEqual(before);
    expect(b.serverTimeMs as number).toBeLessThanOrEqual(Date.now());
  });

  it('lists solana in walletChains only with the env’s Solana switch on (D1099)', async () => {
    const app = await seedApp();
    const aud = newAud();
    chain({ [aud]: app.scope });
    const chains = async (o?: Partial<typeof env>) => ((await (await call('/v1/app', { method: 'GET', headers: appHeaders(app), env: o })).json()) as { walletChains: string[] }).walletChains;
    expect(await chains()).toEqual(['stellar', 'evm', 'near']);
    expect(await chains({ SOLANA_WALLETS: 'on' })).toEqual(['stellar', 'evm', 'near', 'solana']);
    expect(await chains({ SOLANA_WALLETS: 'yes' })).toEqual(['stellar', 'evm', 'near']);
  });

  it('lists sui in walletChains only with the env’s Sui switch on, after solana', async () => {
    const app = await seedApp();
    const aud = newAud();
    chain({ [aud]: app.scope });
    const chains = async (o?: Partial<typeof env>) => ((await (await call('/v1/app', { method: 'GET', headers: appHeaders(app), env: o })).json()) as { walletChains: string[] }).walletChains;
    expect(await chains({ SUI_WALLETS: 'on' })).toEqual(['stellar', 'evm', 'near', 'sui']);
    expect(await chains({ SUI_WALLETS: 'on', SOLANA_WALLETS: 'on' })).toEqual(['stellar', 'evm', 'near', 'solana', 'sui']);
    for (const v of ['ON', 'true', '']) expect(await chains({ SUI_WALLETS: v }), v).toEqual(['stellar', 'evm', 'near']);
  });

  it('answers logoUrl: <FILES_ORIGIN>/<logo_key> with a logo and a files origin, else null (batch C11)', async () => {
    const app = await seedApp();
    chain({ [newAud()]: app.scope });
    const key = `logos/${app.id}/${'ab'.repeat(32)}.png`;
    // No logo: null, with or without a files origin.
    expect((await body(await call('/v1/app', { method: 'GET', headers: appHeaders(app), env: { FILES_ORIGIN: 'https://files.test' } }))).logoUrl).toBeNull();
    await env.DB.prepare('UPDATE apps SET logo_key = ?1 WHERE id = ?2').bind(key, app.id).run();
    const res = await call('/v1/app', { method: 'GET', headers: appHeaders(app), env: { FILES_ORIGIN: 'https://files.test' } });
    expect(res.status).toBe(200);
    expect((await body(res)).logoUrl).toBe(`https://files.test/${key}`);
    // The Hana pages read the same answer (the vault and the export window).
    expect((await body(await call('/v1/app', { method: 'GET', headers: hanaHeaders(app, VAULT), env: { FILES_ORIGIN: 'https://files.test' } }))).logoUrl).toBe(`https://files.test/${key}`);
    // An env without the dashboard blocks has no files origin: no URL, even with a logo_key.
    expect((await body(await get(appHeaders(app)))).logoUrl).toBeNull();
  });

  it('a pk_live_ app gets no timings', async () => {
    const app = await seedApp({ key: newKey('pk_live_') });
    chain({ [newAud()]: app.scope });
    const res = await get(appHeaders(app));
    expect(res.status).toBe(200);
    expect(await body(res)).not.toHaveProperty('timings');
  });

  it('D979: reads get_config beside get_scope; it counts only when the scope needs a shared client', async () => {
    clearViewCaches();
    const app = await seedApp();
    const own = newAud();
    const near = chain({ [own]: app.scope });
    near.views.get_scope = (a) => ({ id: a.scope_id, owners: [], clients: [['google', own]], pending: [], action_nonce: 0, allow_shared: true });
    expect(await body(await get(appHeaders(app)))).toMatchObject({ google: { clientId: own, mode: 'own' } });
    expect(near.viewCalls.map((c) => c.method)).toEqual(['get_scope', 'get_config']);
    // The app's own client: a get_config that can't be read changes nothing.
    clearViewCaches();
    near.viewCalls.length = 0;
    near.views.get_config = () => {
      throw new Error('config view down');
    };
    const res = await get(appHeaders(app));
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({ google: { clientId: own, mode: 'own' } });
    clearViewCaches();
    const shared = newAud();
    const other = chain({}, { shared: [shared], allowShared: [app.scope] });
    expect(await body(await get(appHeaders(app)))).toMatchObject({ google: { clientId: shared, mode: 'shared' } });
    expect(other.viewCalls.map((c) => c.method)).toEqual(['get_scope', 'get_config']);
  });

  it('D979: an app with its own client never waits on get_config (a web client: not read at all; a scope client: not awaited)', async () => {
    clearViewCaches();
    const app = await seedApp();
    const own = newAud();
    const near = chain({ [own]: app.scope });
    near.views.get_scope = (a) => ({ id: a.scope_id, owners: [], clients: [['google', own]], pending: [], action_nonce: 0, allow_shared: true });
    // get_config hangs until released: an answer that waited on it would never come.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    near.onView = (method) => (method === 'get_config' ? held : undefined);
    const pending: Promise<unknown>[] = [];
    const exec = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
    const res = await Promise.race([call('/v1/app', { headers: appHeaders(app), exec }), new Promise<'waited'>((r) => setTimeout(() => r('waited'), 1_000))]);
    expect(res).not.toBe('waited');
    expect(await body(res as Response)).toMatchObject({ google: { clientId: own, mode: 'own' } });
    // Its read is handed to waitUntil, so it still settles (the isolate's shared read is never left hanging).
    expect(pending.length).toBeGreaterThan(0);
    release();
    await Promise.all(pending);
    // A web client of the app's own: get_config isn't read at all.
    clearViewCaches();
    near.viewCalls.length = 0;
    near.onView = undefined;
    await setWebClient(app.id, own);
    expect(await body(await get(appHeaders(app)))).toMatchObject({ google: { clientId: own, mode: 'own' } });
    expect(near.viewCalls.map((c) => c.method)).toEqual(['get_scope']);
  });

  it('D979: get_scope failing is 502 near_unavailable whatever get_config does, and both are settled first', async () => {
    clearViewCaches();
    const app = await seedApp();
    const near = chain({}, { allowShared: [app.scope] });
    near.views.get_scope = () => {
      throw new Error('scope view down');
    };
    near.views.get_config = () => {
      throw new Error('config view down');
    };
    const res = await get(appHeaders(app));
    expect([res.status, (await body(res)).code]).toEqual([502, 'near_unavailable']);
    expect(near.viewCalls.map((c) => c.method).sort()).toEqual(['get_config', 'get_scope']);
  });

  it('a get_config that fails is 502 when the shared client is needed; an email-only app never uses it', async () => {
    clearViewCaches();
    const app = await seedApp();
    const near = chain({}, { allowShared: [app.scope] });
    near.views.get_scope = (a) => ({ id: a.scope_id, owners: [], clients: [['email', `email:${a.scope_id}`]], pending: [], action_nonce: 0, allow_shared: true });
    near.views.get_config = () => {
      throw new Error('config view down');
    };
    const res = await get(appHeaders(app));
    expect([res.status, (await body(res)).code]).toEqual([502, 'near_unavailable']);
    clearViewCaches();
    await env.DB.prepare("UPDATE apps SET login_methods = 'email' WHERE id = ?1").bind(app.id).run();
    const email = await get(appHeaders(app));
    // An app without Google in its row never needs `get_config`: its failure isn't the answer.
    expect([email.status, (await body(email)).code]).toEqual([409, 'no_google_client']);
  });

  it('a shared get_config read that never settles is dropped after CONFIG_READ_STALE_MS: the next read still answers', async () => {
    clearViewCaches();
    const near = chain({}, { shared: ['aud-1'] });
    let hang = true;
    near.onView = (method) => (method === 'get_config' && hang ? new Promise<void>(() => {}) : undefined);
    void getConfig(env); // its request "cancelled": neither the answer nor the timeout ever comes
    // Its read reached the chain (and hangs there): wait for that, not for a guessed time.
    for (let i = 0; i < 2000 && !near.viewCalls.some((c) => c.method === 'get_config'); i++) await new Promise((r) => setTimeout(r, 5));
    hang = false;
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + CONFIG_READ_STALE_MS + 1);
    const config = await getConfig(env);
    expect(config.shared_clients).toEqual([['google', 'aud-1']]);
    expect(near.viewCalls.filter((c) => c.method === 'get_config')).toHaveLength(2);
  });

  it('every contract view gives up after VIEW_TIMEOUT_MS (an abort signal); transactions after TX_TIMEOUT_MS (D435)', async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      seen.push(init?.signal);
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    });
    await expect(new Rpc(env.NEAR_RPC).view('signer.test', 'get_scope', {})).rejects.toThrow(/NEAR RPC unreachable/u);
    await expect(new Rpc(env.NEAR_RPC).txStatus('h', 'relayer.test')).rejects.toThrow(/NEAR RPC unreachable/u);
    expect(seen[0]).toBeInstanceOf(AbortSignal);
    expect(seen[1]).toBeInstanceOf(AbortSignal);
    expect(VIEW_TIMEOUT_MS).toBe(8_000);
    expect(TX_TIMEOUT_MS).toBe(20_000);
  });

  it('uses google_web_client_id when set, the scope’s first Google client when unset', async () => {
    const app = await seedApp();
    const ios = newAud();
    const web = newAud();
    const near = chain({});
    near.views.get_scope = (a) => ({ id: a.scope_id, owners: [], clients: [['google', ios], ['other', web], ['google', web]], pending: [], action_nonce: 0, allow_shared: false });
    expect(await body(await get(appHeaders(app)))).toMatchObject({ google: { clientId: ios, mode: 'own' } });
    await setWebClient(app.id, web);
    expect(await body(await get(appHeaders(app)))).toMatchObject({ google: { clientId: web, mode: 'own' } });
    await setWebClient(app.id, null);
    expect(await body(await get(appHeaders(app)))).toMatchObject({ google: { clientId: ios, mode: 'own' } });
  });

  it('409 no_google_client when google_web_client_id is no longer one of the scope’s Google clients (never another client)', async () => {
    const app = await seedApp();
    const aud = newAud();
    const near = chain({ [aud]: app.scope }, { shared: [newAud()], allowShared: [app.scope] });
    await setWebClient(app.id, newAud());
    const res = await get(appHeaders(app));
    expect([res.status, (await body(res)).code]).toEqual([409, 'no_google_client']);
    // A client of that id under another provider doesn't count either.
    const web = newAud();
    await setWebClient(app.id, web);
    near.views.get_scope = (a) => ({ id: a.scope_id, owners: [], clients: [['apple', web]], pending: [], action_nonce: 0, allow_shared: true });
    expect((await get(appHeaders(app))).status).toBe(409);
  });

  it('answers the auto-approve policy in force: a removal at once, a new one only after its effective time', async () => {
    const app = await seedApp();
    const aud = newAud();
    chain({ [aud]: app.scope });
    const policy = autoApprovePolicy('Swaps');
    const setPolicy = (sql: string, ...args: unknown[]) => env.DB.prepare(`UPDATE apps SET ${sql} WHERE id = ?1`).bind(app.id, ...args).run();
    await setPolicy('auto_approve_policy = ?2', JSON.stringify(policy));
    expect(await body(await get(appHeaders(app)))).toMatchObject({ autoApprovePolicy: policy });
    // A pending change is served only once it is effective.
    const next = autoApprovePolicy('Swaps v2', 50);
    await setPolicy('auto_approve_pending = ?2, auto_approve_effective_at = ?3', JSON.stringify(next), Date.now() + 3_600_000);
    expect(await body(await get(appHeaders(app)))).toMatchObject({ autoApprovePolicy: policy });
    await setPolicy('auto_approve_effective_at = ?2', Date.now() - 1);
    expect(await body(await get(appHeaders(app)))).toMatchObject({ autoApprovePolicy: next });
    // Removal (the CLI clears the pending value too) is immediate.
    await setPolicy('auto_approve_policy = NULL, auto_approve_pending = NULL, auto_approve_effective_at = NULL');
    expect((await body(await get(appHeaders(app)))).autoApprovePolicy).toBeNull();
  });

  it('answers the raw-signing setting in force: off at once, approval only after its effective time', async () => {
    const app = await seedApp();
    const aud = newAud();
    chain({ [aud]: app.scope });
    const set = (sql: string, ...args: unknown[]) => env.DB.prepare(`UPDATE apps SET ${sql} WHERE id = ?1`).bind(app.id, ...args).run();
    const rawSign = async () => (await body(await get(appHeaders(app)))).rawSign;
    expect(await rawSign()).toBe('off');
    // Enabling is delayed (the CLI writes the pending value): still off until it is effective.
    await set("raw_sign_pending = 'approval', raw_sign_effective_at = ?2", Date.now() + 3_600_000);
    expect(await rawSign()).toBe('off');
    await set('raw_sign_effective_at = ?2', Date.now() - 1);
    expect(await rawSign()).toBe('approval');
    await set("raw_sign = 'approval', raw_sign_pending = NULL, raw_sign_effective_at = NULL");
    expect(await rawSign()).toBe('approval');
    // Turning it off is immediate, and an open vault re-reads this before every raw request.
    await set("raw_sign = 'off'");
    expect(await rawSign()).toBe('off');
  });

  it('answers null for a stored policy @hana-id/core refuses (the same rule as the vault page), with a log line', async () => {
    const app = await seedApp();
    const aud = newAud();
    chain({ [aud]: app.scope });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await env.DB.prepare('UPDATE apps SET auto_approve_policy = ?2 WHERE id = ?1').bind(app.id, JSON.stringify({ v: 1, label: 'Swaps' })).run();
    const res = await get(appHeaders(app));
    expect(res.status).toBe(200);
    expect((await body(res)).autoApprovePolicy).toBeNull();
    expect(errors.mock.calls.map(([line]) => JSON.parse(String(line)).event)).toContain('auto_approve_policy_invalid');
  });

  it('serves no policy for an app that shares a wallet (D915), whatever D1 holds; an unmarked staff-created app is unchanged', async () => {
    const policy = JSON.stringify(autoApprovePolicy('Direct write'));
    // Unmarked, created by staff: the policy is served.
    const plain = await seedApp();
    chain({ [newAud()]: plain.scope });
    await env.DB.prepare('UPDATE apps SET auto_approve_policy = ?2 WHERE id = ?1').bind(plain.id, policy).run();
    expect(((await body(await get(appHeaders(plain)))).autoApprovePolicy as { label: string } | null)?.label).toBe('Direct write');
    // A marked scope, then a policy written straight into D1 (in force, and pending past its time): none served, logged.
    const app = await seedApp();
    chain({ [newAud()]: app.scope });
    await env.DB.prepare('UPDATE scopes SET app_user_ids = 1 WHERE scope_id = ?1').bind(app.scope).run();
    await env.DB.prepare('UPDATE apps SET auto_approve_policy = ?2 WHERE id = ?1').bind(app.id, policy).run();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await get(appHeaders(app));
    expect(res.status).toBe(200);
    expect((await body(res)).autoApprovePolicy).toBeNull();
    const logged = errors.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>).filter((l) => l.event === 'auto_approve_policy_shared_wallet');
    expect(logged).toEqual([expect.objectContaining({ appId: app.id, code: 'scope_marked' })]);
    expect(JSON.stringify(logged)).not.toContain('Direct write');
    await env.DB.prepare('UPDATE apps SET auto_approve_policy = NULL, auto_approve_pending = ?2, auto_approve_effective_at = ?3 WHERE id = ?1').bind(app.id, policy, Date.now() - 1).run();
    expect((await body(await get(appHeaders(app)))).autoApprovePolicy).toBeNull();
    // An app the platform created, on an unmarked scope: none served either.
    const platform = await seedApp();
    chain({ [newAud()]: platform.scope });
    await env.DB.prepare("INSERT INTO apps (id, name, scope_id, org_id, publishable_key, status, plan, created_by_kind) VALUES (?1, 'P', ?2, 'org_legacy', ?3, 'active', 'free', 'platform')").bind(`app_${uid()}`, platform.scope, `${platform.key}x`).run();
    const pApp = (await env.DB.prepare("SELECT id, publishable_key AS key FROM apps WHERE scope_id = ?1 AND created_by_kind = 'platform'").bind(platform.scope).first<{ id: string; key: string }>())!;
    await env.DB.prepare("INSERT INTO app_keys (id, app_id, key, created_by, created_at) VALUES (?1, ?2, ?3, 'test', 1)").bind(`key_${uid()}`, pApp.id, pApp.key).run();
    await env.DB.prepare("INSERT INTO app_origins (app_id, origin, active_from) VALUES (?1, ?2, 0)").bind(pApp.id, ORIGIN).run();
    await env.DB.prepare('UPDATE apps SET auto_approve_policy = ?2 WHERE id = ?1').bind(pApp.id, policy).run();
    expect((await body(await get(appHeaders({ key: pApp.key })))).autoApprovePolicy).toBeNull();
  });

  it('503 config_unavailable when the settings row cannot be read', async () => {
    const app = await seedApp();
    const aud = newAud();
    chain({ [aud]: app.scope });
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => {
      if (sql.includes('auto_approve_policy')) throw new Error('D1 down');
      return prepare(sql);
    });
    const res = await get(appHeaders(app));
    expect([res.status, (await body(res)).code]).toEqual([503, 'config_unavailable']);
  });

  it('serves the vault and the login popup for an allowed parent origin', async () => {
    const app = await seedApp();
    const aud = newAud();
    chain({ [aud]: app.scope });
    for (const origin of [VAULT, AUTH]) {
      const res = await get(hanaHeaders(app, origin));
      expect(res.status).toBe(200);
      expect(res.headers.get('access-control-allow-origin')).toBe(origin);
      expect(await body(res)).toMatchObject({ scopeId: app.scope, google: { clientId: aud } });
      const refused = await get(hanaHeaders(app, origin, 'https://evil.example'));
      expect([refused.status, (await body(refused)).code]).toEqual([403, 'origin_not_allowed']);
    }
    // A partner page still reads it directly.
    expect((await get(appHeaders(app, ORIGIN))).status).toBe(200);
  });
});
