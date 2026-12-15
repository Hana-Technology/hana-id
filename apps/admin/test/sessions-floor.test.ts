// D1077, staff's "refresh now": `POST /api/sessions-floor/refresh` calls the API's AdminRpc.refreshSessionsFloor with
// the staff actor and nothing else (no value reaches it: the body's fields are ignored), behind Access, the staff list
// and the CSRF rules like every other staff write. Audited (PR 422's review): a `sessions_floor.refresh` row with the
// staff member's email before the call (no row, no call), then `sessions_floor.refresh_result` with what was read.
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index.ts';
import { ADMIN, CSRF, STAFF_EMAIL, adminRequest, downBinding, envWith, json, overrideBinding, staffJwt, stubNetwork } from './helpers.ts';

// Access's certs (the staff check) come from the stubbed network.
// The audit log keeps its rows (a trigger refuses a delete): each test reads the rows after its start.
let since = 0;
beforeEach(async () => {
  await stubNetwork();
  since = (await env.CONSOLE_TEST_DB.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM audit_log').first<{ s: number }>())!.s;
});
afterEach(() => vi.restoreAllMocks());

const PATH = '/api/sessions-floor/refresh';
const FLOOR = { floorMs: 1797310000000, checkedAt: 1797310005000, goodReads: 2, failedReads: 1, sharesEnded: 3, sweepDone: true };

const post = async (e: typeof env, body: unknown = {}) =>
  worker.fetch(new Request(`${ADMIN}${PATH}`, { method: 'POST', headers: { 'cf-access-jwt-assertion': await staffJwt(), 'cf-connecting-ip': '198.51.100.9', ...CSRF }, body: JSON.stringify(body) }), e);
const audit = () =>
  env.CONSOLE_TEST_DB.prepare("SELECT action, org_id, actor_kind, actor_email, target, details_json, request_id FROM audit_log WHERE action LIKE 'sessions_floor.%' AND seq > ?1 ORDER BY seq")
    .bind(since)
    .all<Record<string, unknown>>()
    .then((r) => r.results);

describe('POST /api/sessions-floor/refresh (D1077)', () => {
  it('records the staff member first, then calls AdminRpc.refreshSessionsFloor with no value from the body, then records the result', async () => {
    const calls: Record<string, unknown>[] = [];
    let auditedBefore = 0;
    const api = overrideBinding(env.API, {
      refreshSessionsFloor: async (c: unknown) => {
        auditedBefore = (await audit()).length;
        calls.push(c as Record<string, unknown>);
        return { ok: true, floor: FLOOR };
      },
    });
    const res = await post(envWith({ API: api }), { floorMs: 1, sessions_valid_from_ms: 1 });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ floor: FLOOR });
    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0]!).sort()).toEqual(['actor', 'clientIp', 'requestId']);
    expect(calls[0]!.actor).toMatchObject({ kind: 'hana', email: STAFF_EMAIL });
    expect(auditedBefore).toBe(1);
    const rows = await audit();
    expect(rows.map(({ request_id: _r, ...r }) => r)).toEqual([
      { action: 'sessions_floor.refresh', org_id: null, actor_kind: 'hana', actor_email: STAFF_EMAIL, target: null, details_json: '{}' },
      {
        action: 'sessions_floor.refresh_result',
        org_id: null,
        actor_kind: 'hana',
        actor_email: STAFF_EMAIL,
        target: null,
        details_json: JSON.stringify({ result: 'read', floorMs: FLOOR.floorMs, goodReads: 2, failedReads: 1, sharesEnded: 3, sweepDone: true }),
      },
    ]);
    expect(rows[0]!.request_id).toBe(calls[0]!.requestId);
  });

  it('passes each provider\'s result (D1082: hosts and reasons) to the caller, and keeps it out of the audit row', async () => {
    const providers = [
      { host: 'test.rpc.fastnear.com', ok: true },
      { host: 'near-testnet.drpc.org', ok: false, reason: 'http_429', status: 429, step: 'view', retries: 2 },
      { host: 'api.zan.top', ok: false, reason: 'old_block', blockAgeMs: 75_000 },
    ];
    const api = overrideBinding(env.API, { refreshSessionsFloor: async () => ({ ok: true, floor: { ...FLOOR, providers } }) });
    const res = await post(envWith({ API: api }));
    expect(await json(res)).toEqual({ floor: { ...FLOOR, providers } });
    const rows = await audit();
    expect(rows.at(-1)!.details_json).toBe(JSON.stringify({ result: 'read', floorMs: FLOOR.floorMs, goodReads: 2, failedReads: 1, sharesEnded: 3, sweepDone: true }));
  });

  it('no audit row, no call: a console that refuses or is older answers before the API is asked', async () => {
    let called = 0;
    const api = overrideBinding(env.API, { refreshSessionsFloor: async () => (called++, { ok: true, floor: FLOOR }) });
    const refusing = overrideBinding(env.CONSOLE, { recordStaffAction: async () => ({ ok: false, code: 'internal' }) });
    expect((await post(envWith({ API: api, CONSOLE: refusing }))).status).toBe(500);
    const older = overrideBinding(env.CONSOLE, { recordStaffAction: async () => ({ ok: false, code: 'bad_request', error: 'action: Invalid enum value' }) });
    const res = await post(envWith({ API: api, CONSOLE: older }));
    expect([res.status, ((await json(res)) as { error: { code: string } }).error.code]).toEqual([503, 'console_outdated']);
    expect((await post(envWith({ API: api, CONSOLE: downBinding() }))).status).toBe(503);
    expect(called).toBe(0);
  });

  it('is staff only, a write under the CSRF rules, POST only; an API that is down is upstream_unavailable, and recorded so', async () => {
    expect((await adminRequest(PATH, { body: {}, jwt: null })).status).toBe(401);
    expect((await adminRequest(PATH, { body: {}, jwt: await staffJwt({ email: 'partner@elsewhere.example' }) })).status).toBe(403);
    expect((await adminRequest(PATH, { body: {}, csrf: false })).status).toBe(403);
    expect((await adminRequest(PATH, { method: 'GET' })).status).toBe(405);
    expect(await audit()).toEqual([]);
    const down = await post(envWith({ API: downBinding() }));
    expect(down.status).toBe(503);
    expect(((await json(down)) as { error: { code: string } }).error.code).toBe('upstream_unavailable');
    expect((await audit()).map((r) => [r.action, r.details_json])).toEqual([
      ['sessions_floor.refresh', '{}'],
      ['sessions_floor.refresh_result', JSON.stringify({ result: 'unknown' })],
    ]);
  });
});
