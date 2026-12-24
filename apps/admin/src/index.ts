// hana-id-admin-<env> (docs/batch-c-spec.md "Topology", "Hana admin console"): the Hana staff console's Worker. It runs
// first on every request (assets with `run_worker_first`), serves only its own origin (any other host: 404), and sets
// the admin headers on every response. Every `/api/*` request needs a valid Cloudflare Access JWT of a listed staff
// member (access.ts), then the CSRF checks for a non-GET, then goes to the staff BFF (routes.ts) with that person as
// the RPC actor. Everything else is the SPA (public/). The 5-minute cron sends the blocking notices, the security feed
// and the on-chain watcher's emails (cron.ts); the 15-minute cron runs the ledger's work, with the daily checks at 00:30
// UTC and the monthly retention job from the 1st 01:00 UTC (ledger-cron.ts, retention.ts).
// The one thing another Worker may call here is `NoticesNow` (notices-now.ts): the console, after an owner added a web
// address, asks for that notice to be sent now.
import { checkStaff } from './access.ts';
import { everyFiveMinutes } from './cron.ts';
import { FIFTEEN_MINUTES } from './crons.ts';
import { everyFifteenMinutes } from './ledger-cron.ts';
import { SAFE_METHODS, csrfProblem } from './csrf.ts';
import type { Env } from './env.ts';
import { withSecurityHeaders } from './headers.ts';
import { errorResponse } from './http.ts';
import { errorName, log } from './log.ts';
import { handleApi } from './routes.ts';

export type { Env } from './env.ts';
export { NoticesNow } from './notices-now.ts';

const RAY_RE = /^[A-Za-z0-9_-]{8,128}$/u;

export function requestIdOf(request: Request): string {
  const ray = request.headers.get('cf-ray');
  return ray && RAY_RE.test(ray) ? ray : `req_${crypto.randomUUID().replaceAll('-', '')}`;
}

function clientIpOf(request: Request): string {
  const ip = (request.headers.get('cf-connecting-ip') ?? '').trim();
  return ip && ip.length <= 64 ? ip : 'unknown';
}

const notFound = () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });

async function route(request: Request, env: Env): Promise<{ res: Response; api: boolean }> {
  const url = new URL(request.url);
  // Host dispatch: this Worker answers for admin.origin only.
  if (url.origin !== env.ADMIN_ORIGIN) return { res: notFound(), api: false };
  const api = url.pathname === '/api' || url.pathname.startsWith('/api/');
  const requestId = requestIdOf(request);
  if (api) {
    const staff = await checkStaff(request, env, requestId);
    if (!staff.ok) return { res: errorResponse(staff.code), api };
    const problem = csrfProblem(request, env.ADMIN_ORIGIN);
    if (problem) {
      log({ event: 'csrf_refused', requestId, code: problem });
      return { res: errorResponse('csrf'), api };
    }
    return { res: await handleApi(request, env, { actor: staff.actor, requestId, clientIp: clientIpOf(request), accessExp: staff.exp }), api };
  }
  const problem = csrfProblem(request, env.ADMIN_ORIGIN);
  if (problem) {
    log({ event: 'csrf_refused', requestId, code: problem });
    return { res: errorResponse('csrf'), api: true };
  }
  // The SPA: GET and HEAD only (the assets binding serves index.html for any unknown path).
  if (!SAFE_METHODS.has(request.method)) return { res: errorResponse('method_not_allowed', undefined, { allow: 'GET, HEAD' }), api: true };
  return { res: await env.ASSETS.fetch(request), api: false };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let out: { res: Response; api: boolean };
    try {
      out = await route(request, env);
    } catch (err) {
      log({ event: 'admin_error', outcome: 'error', error: errorName(err) }, 'error');
      out = { res: errorResponse('internal'), api: true };
    }
    return withSecurityHeaders(out.res, env.FILES_ORIGIN, { api: out.api });
  },

  // The two triggers (src/crons.ts): every 5 minutes the blocking notices, the feed and the watcher (C8); every 15 the
  // ledger's alerts, statement notices and settlement, in the 00:30 UTC run the ledger's daily checks and rate (C12), and
  // from the 1st 01:00 UTC the monthly retention job until a run of the month completes (C13).
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    if (controller.cron === FIFTEEN_MINUTES) await everyFifteenMinutes(env, controller.scheduledTime);
    // Any other trigger runs the five-minute job (by exclusion: the `*/15` trigger must never be edited by hand, D872).
    else await everyFiveMinutes(env, Date.now(), controller.scheduledTime);
  },
} satisfies ExportedHandler<Env>;
