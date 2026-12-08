// D984: browsers may keep the issuer's preflight answers for 2 h (Chromium's cap; Firefox 24 h, Safari 600 s). Only the
// two Journear origins ever get one, and a cached preflight only spares the OPTIONS round trip: each real request is
// judged again, its Origin and the app it names (read through the API every time, never cached here).
import { describe, expect, it } from 'vitest';
import { CORS_MAX_AGE_S } from '../src/http.ts';
import { AUTH, VAULT, env, harness, seedApp, sessionCommitment } from './helpers.ts';

const options = (origin: string | null) => ({ method: 'OPTIONS', origin, contentType: null });

describe('the issuer’s preflights are kept 2 h (D984)', () => {
  it('max-age 7200 on the auth pages’ routes, the vault’s and the public documents', async () => {
    const h = await harness();
    expect(CORS_MAX_AGE_S).toBe(7200);
    for (const [path, origin] of [
      ['/v1/email/start', AUTH],
      ['/v1/email/verify', AUTH],
      ['/v1/email/google-match', VAULT],
      ['/v1/email/google-record', VAULT],
      ['/v1/email/jwks.json', 'https://anyone.example'],
    ] as const) {
      const pre = await h.call(path, undefined, options(origin));
      expect(pre.status, path).toBe(204);
      expect(pre.headers.get('access-control-max-age'), path).toBe('7200');
    }
  });

  it('a refused preflight carries no max-age and no allow-origin', async () => {
    const h = await harness();
    for (const [path, origin] of [
      ['/v1/email/start', VAULT],
      ['/v1/email/start', 'https://evil.example'],
      ['/v1/email/google-match', AUTH],
    ] as const) {
      const pre = await h.call(path, undefined, options(origin));
      expect(pre.status, `${path} ${origin}`).toBe(403);
      expect(pre.headers.get('access-control-max-age')).toBeNull();
      expect(pre.headers.get('access-control-allow-origin')).toBeNull();
    }
  });
});

describe('a cached preflight never lets a real request through (D984)', () => {
  it('an app suspended after the preflight: its next start is 403 app_suspended and no code is mailed', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const body = (email: string) => ({ pk: app.pk, email, purpose: 'session', commitment: sessionCommitment(app.scope, h.clock.now).json });
    expect((await h.call('/v1/email/start', undefined, options(AUTH))).status).toBe(204);
    expect((await h.call('/v1/email/start', body('before@example.com'))).status).toBe(202);
    await env.API_TEST_DB.prepare('UPDATE apps SET suspended_by = 4 WHERE id = ?1').bind(app.id).run();
    const after = await h.call('/v1/email/start', body('after@example.com'));
    expect([after.status, ((await after.json()) as { code: string }).code]).toEqual([403, 'app_suspended']);
    expect(h.sender.sent.map((m) => m.to)).toEqual(['before@example.com']);
  });

  it('a real request from an origin the preflight was not for is refused, without allow-origin', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const body = { pk: app.pk, email: 'x@example.com', purpose: 'session', commitment: sessionCommitment(app.scope, h.clock.now).json };
    for (const origin of ['https://evil.example', VAULT, null]) {
      const res = await h.call('/v1/email/start', body, { origin });
      expect(res.status).toBe(403);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect(h.sender.sent).toHaveLength(0);
  });
});
