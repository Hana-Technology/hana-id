// D1077, staff's "refresh now" (`POST /api/sessions-floor/refresh`, `admin <env> floor:refresh`): the API reads the
// owner's "end every session" time from the chain at once and ends the shares it cuts off. It carries no value.
// Audited like every other staff act (PR 422's review), org-less (the floor is the env's): the row
// `sessions_floor.refresh` first, with the staff member's email (no row, no action), then the API's call, then the row
// `sessions_floor.refresh_result` with what it read and ended (a failure of that row is logged; the API's own
// `sessions_floor_raised` event has the sweep too).
import { errorResponse, json } from './http.ts';
import { CONSOLE_OUTDATED, missingMethod } from './evm-relay.ts';
import { errorName, log } from './log.ts';
import type { RouteCtx } from './routes.ts';
import { staffCtx } from './rpc.ts';

export const FLOOR_REFRESH_ROUTE = 'POST /api/sessions-floor/refresh';

export async function floorRefreshRoute(c: RouteCtx): Promise<Response> {
  const route = FLOOR_REFRESH_ROUTE;
  const ctx = staffCtx(c.staff);
  // 1. The audit row first: no row, no action.
  try {
    const a = await c.env.CONSOLE.recordStaffAction({ ...ctx, action: 'sessions_floor.refresh', details: {} });
    if (!a.ok) {
      log({ event: 'audit_failed', route, requestId: c.staff.requestId, code: a.code }, 'error');
      if (a.code === 'bad_request') return errorResponse('console_outdated', CONSOLE_OUTDATED);
      return errorResponse('internal', 'The action could not be recorded, so nothing was done');
    }
  } catch (err) {
    if (missingMethod(err)) return errorResponse('console_outdated', CONSOLE_OUTDATED);
    log({ event: 'audit_failed', route, requestId: c.staff.requestId, code: 'upstream_unavailable', error: errorName(err) }, 'error');
    return errorResponse('upstream_unavailable', 'The action could not be recorded, so nothing was done');
  }
  // 2. The refresh.
  let res: Response;
  let result: Record<string, string | number | boolean | null>;
  try {
    const r = await c.env.API.refreshSessionsFloor(ctx);
    if (!r.ok) {
      log({ event: 'bff', route, requestId: c.staff.requestId, outcome: 'rejected', code: r.code });
      res = errorResponse(r.code as Parameters<typeof errorResponse>[0], r.error);
      result = { result: `rpc_${r.code}`.slice(0, 64) };
    } else {
      const f = r.floor;
      log({ event: 'bff', route, requestId: c.staff.requestId, outcome: 'ok' });
      res = json(200, { floor: f });
      result = { result: f.goodReads > 0 ? 'read' : 'no_good_read', floorMs: f.floorMs, goodReads: f.goodReads, failedReads: f.failedReads, sharesEnded: f.sharesEnded, sweepDone: f.sweepDone };
    }
  } catch (err) {
    log({ event: 'bff', route, requestId: c.staff.requestId, outcome: 'error', code: 'upstream_unavailable', error: errorName(err) }, 'error');
    res = errorResponse('upstream_unavailable');
    result = { result: 'unknown' };
  }
  // 3. The result's row.
  try {
    const a = await c.env.CONSOLE.recordStaffAction({ ...ctx, action: 'sessions_floor.refresh_result', details: result });
    if (!a.ok) log({ event: 'audit_failed', route, requestId: c.staff.requestId, code: a.code }, 'error');
  } catch (err) {
    log({ event: 'audit_failed', route, requestId: c.staff.requestId, code: 'upstream_unavailable', error: errorName(err) }, 'error');
  }
  return res;
}
