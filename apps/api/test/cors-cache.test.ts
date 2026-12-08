// D984: browsers may keep a preflight's answer for 2 h (Chromium's cap; Firefox 24 h, Safari 600 s). A cached preflight
// only spares the OPTIONS round trip: the real request is judged again, so an origin taken off an app, a suspended app
// or a deleted app is refused at its next real request, whatever the browser remembers.
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CORS_MAX_AGE_S } from '../src/http.ts';
import { ORIGIN, appHeaders, call, chain, seedApp, uid } from './helpers.ts';
import { AUTH, VAULT, hanaHeaders } from './login-helpers.ts';

afterEach(() => vi.restoreAllMocks());

const body = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;
const preflight = (path: string, origin: string, headers = 'content-type, x-hana-key'): Promise<Response> =>
  call(path, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': headers } });
const newAud = (): string => `${uid()}.apps.googleusercontent.com`;

describe('preflight answers are kept 2 h (D984)', () => {
  it('every allowed preflight says max-age 7200: app, vault, login relay, Home, email consent preview, open', async () => {
    const origin = `https://${uid()}.example.com`;
    await seedApp({ origins: [origin] });
    expect(CORS_MAX_AGE_S).toBe(7200);
    for (const [path, from] of [
      ['/v1/app', origin],
      ['/v1/login', VAULT],
      ['/v1/vault/unlock', VAULT],
      ['/v1/login-relay', AUTH],
      [`/v1/login-relay/${'A'.repeat(43)}`, VAULT],
      ['/v1/home/config', AUTH],
      ['/v1/identity/email-consent/preview', AUTH],
      ['/v1/health', ORIGIN],
      ['/v1/owner-actions', ORIGIN],
    ] as const) {
      const pre = await preflight(path, from);
      expect(pre.status, path).toBe(204);
      expect(pre.headers.get('access-control-max-age'), path).toBe('7200');
    }
  });

  it('a refused preflight carries no max-age and no allow-origin (nothing for a browser to keep)', async () => {
    for (const path of ['/v1/app', '/v1/vault/unlock', '/v1/login-relay', '/v1/home/config']) {
      const pre = await preflight(path, `https://${uid()}.example.com`);
      expect(pre.status, path).toBe(403);
      expect(pre.headers.get('access-control-max-age'), path).toBeNull();
      expect(pre.headers.get('access-control-allow-origin'), path).toBeNull();
    }
  });
});

describe('a cached preflight never lets a real request through (D984)', () => {
  it('an origin taken off its app: the preflight passed before, the real request after is refused without allow-origin', async () => {
    const gone = `https://${uid()}.example.com`;
    const app = await seedApp({ origins: [ORIGIN, gone] });
    chain({ [newAud()]: app.scope });
    // What the browser keeps for 2 h.
    expect((await preflight('/v1/app', gone)).status).toBe(204);
    expect((await call('/v1/app', { method: 'GET', headers: appHeaders(app, gone) })).status).toBe(200);
    await env.DB.prepare('DELETE FROM app_origins WHERE app_id = ?1 AND origin = ?2').bind(app.id, gone).run();
    // The partner page's own call, and the vault's call for that page.
    const direct = await call('/v1/app', { method: 'GET', headers: appHeaders(app, gone) });
    expect([direct.status, (await body(direct)).code]).toEqual([403, 'origin_not_allowed']);
    expect(direct.headers.get('access-control-allow-origin')).toBeNull();
    const viaVault = await call('/v1/login', { headers: hanaHeaders(app, VAULT, gone), body: {} });
    expect([viaVault.status, (await body(viaVault)).code]).toEqual([403, 'origin_not_allowed']);
    // A fresh preflight is refused too, once no app holds the origin.
    expect((await preflight('/v1/app', gone)).status).toBe(403);
  });

  it('a suspended app: the preflight passed before, every real request after is 403 app_suspended', async () => {
    const origin = `https://${uid()}.example.com`;
    const app = await seedApp({ origins: [origin] });
    chain({ [newAud()]: app.scope });
    expect((await preflight('/v1/app', origin)).status).toBe(204);
    expect((await call('/v1/app', { method: 'GET', headers: appHeaders(app, origin) })).status).toBe(200);
    await env.DB.prepare('UPDATE apps SET suspended_by = 1 WHERE id = ?1').bind(app.id).run();
    for (const [path, init] of [
      ['/v1/app', { method: 'GET', headers: appHeaders(app, origin) }],
      ['/v1/login', { headers: hanaHeaders(app, VAULT, origin), body: {} }],
      ['/v1/sessions', { headers: appHeaders(app, origin), body: {} }],
    ] as const) {
      const res = await call(path, init);
      expect([res.status, (await body(res)).code], path).toEqual([403, 'app_suspended']);
    }
  });

  it('a deleted app: the preflight passed before, the real request after is 401 unknown_app', async () => {
    const origin = `https://${uid()}.example.com`;
    const app = await seedApp({ origins: [origin] });
    expect((await preflight('/v1/app', origin)).status).toBe(204);
    await env.DB.prepare('UPDATE apps SET deleted_at = ?2 WHERE id = ?1').bind(app.id, Date.now()).run();
    const res = await call('/v1/app', { method: 'GET', headers: appHeaders(app, origin) });
    expect([res.status, (await body(res)).code]).toEqual([401, 'unknown_app']);
  });

  it('a preflight passed for one app’s origin does nothing for another app: the real request names its own key', async () => {
    const mine = `https://${uid()}.example.com`;
    await seedApp({ origins: [mine] });
    const other = await seedApp();
    expect((await preflight('/v1/app', mine)).status).toBe(204);
    const res = await call('/v1/app', { method: 'GET', headers: appHeaders(other, mine) });
    expect([res.status, (await body(res)).code]).toEqual([403, 'origin_not_allowed']);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});
