// `admin <env> floor:refresh` (D1077): staff's "refresh now" for the owner's "end every session" floor. It asks the env's
// admin Worker (`POST /api/sessions-floor/refresh`, behind Cloudflare Access and the staff list), which calls the API's
// AdminRpc `refreshSessionsFloor`: the API reads `get_config().sessions_valid_from_ms` from every provider at once and
// sweeps the shares a raise cut off. The command sends no value: it can't set, keep or lower the floor, only make the
// API read the chain now instead of at its next 1-minute run. Since D1082 it prints each provider's result under the
// summary (host, and why a read failed: timeout, HTTP status, shape, block age), as the API's
// `sessions_floor_provider_failed` lines log it.
//
// The staff member's own Access sign-in: `cloudflared access token -app=<admin.origin>` (after `cloudflared access
// login <admin.origin>`), sent as `cf-access-token`, so Access puts the same app token on the request that a browser
// sign-in would. The token is never printed, logged or written anywhere.
import { spawnSync } from 'node:child_process';
import type { Manifest } from '@hana-id/env';
import { CliError } from './cli.ts';

export const FLOOR_REFRESH_PATH = '/api/sessions-floor/refresh';
const REQUEST_TIMEOUT_MS = 30_000;

export interface FloorRefreshDeps {
  fetch: typeof fetch;
  /** The staff member's Access token for the admin origin, or null when there is none (not signed in). */
  accessToken: (origin: string) => string | null;
  log: (line: string) => void;
  now: () => number;
}

/** `cloudflared access token -app=<origin>`: its stdout when it ran and printed one token-shaped line, else null. */
export function cloudflaredAccessToken(origin: string): string | null {
  const r = spawnSync('cloudflared', ['access', 'token', `-app=${origin}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 });
  const out = r.status === 0 ? r.stdout.trim() : '';
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(out) ? out : null;
}

/** One provider's result as the API reports it (D1082): its host, never its URL. */
export interface FloorProvider {
  host: string;
  ok: boolean;
  reason?: string;
  status?: number;
  step?: string;
  blockAgeMs?: number;
  retries?: number;
}

interface FloorAnswer {
  floorMs: number | null;
  checkedAt: number | null;
  goodReads: number;
  failedReads: number;
  /** Absent from an API before D1082. */
  providers?: FloorProvider[];
  sharesEnded: number;
  sweepDone: boolean | null;
}

const HOST = /^[a-z0-9.-]{1,253}(?::\d{1,5})?$/iu;
const CODE = /^[a-z0-9_]{1,32}$/u;

/**
 * One provider's line, from what the API answered: only a host-shaped host and code-shaped reason and step are printed
 * (anything else as `?`), so an odd answer can't put arbitrary text on the terminal.
 */
export function providerLine(p: unknown): string {
  const v = (typeof p === 'object' && p !== null ? p : {}) as Partial<Record<keyof FloorProvider, unknown>>;
  const host = typeof v.host === 'string' && HOST.test(v.host) ? v.host : '?';
  const n = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
  const retries = n(v.retries) && v.retries > 0 ? `, after ${v.retries} retr${v.retries === 1 ? 'y' : 'ies'} on HTTP 429` : '';
  if (v.ok === true) return `  ${host}: good read${retries}`;
  const parts = [typeof v.reason === 'string' && CODE.test(v.reason) ? v.reason : '?'];
  if (n(v.status)) parts.push(`HTTP ${v.status}`);
  if (typeof v.step === 'string' && CODE.test(v.step)) parts.push(`at the ${v.step} call`);
  if (n(v.blockAgeMs)) parts.push(`block ${Math.round(v.blockAgeMs / 1000)} s old`);
  return `  ${host}: failed (${parts.join(', ')})${retries}`;
}

function isFloorAnswer(v: unknown): v is { floor: FloorAnswer } {
  const f = (v as { floor?: Partial<FloorAnswer> } | null)?.floor;
  const numOrNull = (x: unknown) => x === null || typeof x === 'number';
  return !!f && numOrNull(f.floorMs) && numOrNull(f.checkedAt) && typeof f.goodReads === 'number' && typeof f.failedReads === 'number' && typeof f.sharesEnded === 'number' && (f.sweepDone === null || typeof f.sweepDone === 'boolean');
}

const iso = (ms: number): string => new Date(ms).toISOString();

export async function floorRefresh(m: Pick<Manifest, 'name' | 'admin'>, deps: FloorRefreshDeps): Promise<FloorAnswer> {
  const origin = m.admin?.origin;
  if (!origin) throw new CliError(`envs/${m.name}.json has no admin Worker: nothing to ask. The API reads the floor from the chain by itself every minute.`);
  const token = deps.accessToken(origin);
  if (!token) throw new CliError(`No Cloudflare Access sign-in for ${origin}: run \`cloudflared access login ${origin}\` (your staff email), then this again. Without it the API's own 1-minute run still picks the change up.`);
  let res: Response;
  try {
    // The admin Worker's CSRF rules (apps/admin/src/csrf.ts) as a same-origin page sends them; redirect: manual, so the
    // token can't follow a redirect anywhere else (an Access sign-in page answers 302 and is refused below).
    res = await deps.fetch(`${origin}${FLOOR_REFRESH_PATH}`, {
      method: 'POST',
      headers: { 'cf-access-token': token, origin, 'sec-fetch-site': 'same-origin', 'x-hana-admin': '1', 'content-type': 'application/json' },
      body: '{}',
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error(`Could not reach the admin Worker at ${origin} (network error or timeout). The API's own 1-minute run still picks the change up.`);
  }
  const body = (await res.json().catch(() => null)) as unknown;
  if (res.status === 401 || (res.status >= 300 && res.status < 400)) throw new Error(`Access refused the sign-in for ${origin}: run \`cloudflared access login ${origin}\` again.`);
  if (res.status === 403) throw new Error(`The admin Worker at ${origin} refused the request (not on the staff list, or its CSRF check).`);
  if (res.status === 404) throw new Error(`The admin Worker at ${origin} has no ${FLOOR_REFRESH_PATH}: deploy the admin Worker and the API of D1077 first.`);
  if (res.status !== 200 || !isFloorAnswer(body)) {
    const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
    throw new Error(`The admin Worker answered HTTP ${res.status}${typeof code === 'string' && /^[a-z_]{1,64}$/u.test(code) ? ` (${code})` : ''}. If it is upstream_unavailable, the API may predate D1077's AdminRpc.refreshSessionsFloor: deploy it.`);
  }
  const f = body.floor;
  const perProvider = (): void => {
    if (Array.isArray(f.providers)) for (const p of f.providers.slice(0, 8)) deps.log(providerLine(p));
  };
  if (f.goodReads === 0) {
    deps.log(`No provider gave a good read (${f.failedReads} failed): the stored floor is unchanged.`);
    perProvider();
    deps.log(f.checkedAt === null ? 'There is no stored floor yet.' : `Last good read ${Math.round((deps.now() - f.checkedAt) / 1000)} s ago, floor ${f.floorMs} (${iso(f.floorMs ?? 0)}).`);
    throw new Error('The chain could not be read: try again in a minute (docs/operations.md "Ending every session").');
  }
  deps.log(`Floor ${f.floorMs} (${iso(f.floorMs ?? 0)}), read now from ${f.goodReads} provider(s)${f.failedReads ? `, ${f.failedReads} failed` : ''}.`);
  perProvider();
  if (f.sweepDone === null) deps.log('No sweep was due: every share the floor cuts off was already ended.');
  else deps.log(`Sweep: ${f.sharesEnded} share(s) ended${f.sweepDone ? ', done' : '; more remain: the next 1-minute run goes on'}.`);
  return f;
}
