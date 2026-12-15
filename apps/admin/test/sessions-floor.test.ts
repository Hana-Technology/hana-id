// D1077, staff's "refresh now": `POST /api/sessions-floor/refresh` calls the API's AdminRpc.refreshSessionsFloor with
// the staff actor and nothing else (no value reaches it: the body's fields are ignored), behind Access, the staff list
// and the CSRF rules like every other staff write; the answer is the API's, without `ok`.
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index.ts';
import { ADMIN, CSRF, STAFF_EMAIL, adminRequest, downBinding, envWith, json, overrideBinding, staffJwt, stubNetwork } from './helpers.ts';

// Access's certs (the staff check) come from the stubbed network.
beforeEach(async () => {
  await stubNetwork();
});
afterEach(() => vi.restoreAllMocks());

const PATH = '/api/sessions-floor/refresh';
const FLOOR = { floorMs: 1797310000000, checkedAt: 1797310005000, goodReads: 2, failedReads: 1, sharesEnded: 3, sweepDone: true };

const post = async (e: typeof env, body: unknown = {}) =>
  worker.fetch(new Request(`${ADMIN}${PATH}`, { method: 'POST', headers: { 'cf-access-jwt-assertion': await staffJwt(), 'cf-connecting-ip': '198.51.100.9', ...CSRF }, body: JSON.stringify(body) }), e);

describe('POST /api/sessions-floor/refresh (D1077)', () => {
  it('calls AdminRpc.refreshSessionsFloor as the staff member, with no value from the body, and answers the floor', async () => {
    const calls: unknown[] = [];
    const api = overrideBinding(env.API, { refreshSessionsFloor: async (c: unknown) => (calls.push(c), { ok: true, floor: FLOOR }) });
    const res = await post(envWith({ API: api }), { floorMs: 1, sessions_valid_from_ms: 1 });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ floor: FLOOR });
    expect(calls).toHaveLength(1);
    const c = calls[0] as Record<string, unknown>;
    expect(Object.keys(c).sort()).toEqual(['actor', 'clientIp', 'requestId']);
    expect(c.actor).toMatchObject({ kind: 'hana', email: STAFF_EMAIL });
  });

  it('is staff only, a write under the CSRF rules, POST only; an API that is down is upstream_unavailable', async () => {
    expect((await adminRequest(PATH, { body: {}, jwt: null })).status).toBe(401);
    expect((await adminRequest(PATH, { body: {}, jwt: await staffJwt({ email: 'partner@elsewhere.example' }) })).status).toBe(403);
    expect((await adminRequest(PATH, { body: {}, csrf: false })).status).toBe(403);
    expect((await adminRequest(PATH, { method: 'GET' })).status).toBe(405);
    const down = await post(envWith({ API: downBinding() }));
    expect(down.status).toBe(503);
    expect(((await json(down)) as { error: { code: string } }).error.code).toBe('upstream_unavailable');
  });
});
