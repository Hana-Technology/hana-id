// POST /v1/vault/activity (D1144, phase 3 of the per-app usage report, D1132): the vault frame's count of its approval
// windows, added to the hot DB's `app_activity_days` (migration 0057) for the platform's usage report.
//
// - Vault only: the vault gate (the app from its publishable key, `Origin: VAULT_ORIGIN`, the parent allowed for the
//   app). The app always comes from the gate, never from the body, so a report can only ever count for the app whose
//   gate it passed; and the session must be one of that app's scope, so a session of another scope counts for nothing.
// - Signed by the session key over core's `hana-id/activity/v1` layout (env's signer, app, session key, time, a random
//   nonce, every entry), within 60 s of the API's clock, its (key, time, nonce) used once; the session live on chain in
//   the app's scope (one read, no waiting for a session not visible yet). No wallet proof: no address is involved.
// - A closed body: at most 40 entries of {chain, kind, outcome, n}, each value from core's lists, n 1 to 200, no key
//   twice; anything else is 400 and nothing is written.
// - Its own windows, apart from the app's vault quota (a report never uses up what unlocks and touches need): the vault
//   gate's per-IP flood limit, then per session 60 an hour (the vault sends at most 30), then per app 2 000 calls an
//   hour and 50 000 counted events a UTC day. Past one: 429 with `retry-after`, nothing written; the vault drops that
//   batch and never retries.
// - One statement: the entries added to the rows of the API's UTC day. Nothing else is stored, no usage event is
//   written (the request path never talks to the usage ledger), and the request log has the app and a code only.
//
// SECURITY: the counts are the browser's word. A person with a session on an app (on a shared scope, any app of that
// scope, as signing in on it would give them) can raise that app's counts up to the caps above. So they are labelled
// `reportedByBrowser` wherever they are read and nothing is ever billed on them.
import { ACTIVITY_ENDPOINT, ACTIVITY_LIMITS, type ActivityEntry, activityMessage, toActivityEntries } from '@hana-id/core/activity';
import { utcDay } from '@hana-id/console-core';
import { hex } from '../bytes.ts';
import type { Env } from '../env.ts';
import { done, lap, limiter, newCtx, reject } from '../handlers.ts';
import { readJson } from '../http.ts';
import { checkChainSession, proofMarker, verifyEd25519 } from '../identity/token.ts';
import { log } from '../log.ts';
import type { Limit } from '../rate-limiter.ts';
import { vaultApp, vaultIpLimit } from './endpoints.ts';

export { ACTIVITY_ENDPOINT };

const HOUR = 3_600_000;
const DAY = 86_400_000;

/** The endpoint's windows (on top of the vault gate's per-IP flood limit). */
export const ACTIVITY_WINDOWS = {
  /** Reports one session may send an hour (the vault itself sends at most half of it, so two tabs still fit). */
  perSessionPerHour: 60,
  /** Reports one app may receive an hour, from all its sessions. */
  perAppPerHour: 2000,
  /** Counted events (the sum of the entries' `n`) one app may receive a UTC day. */
  eventsPerAppPerDay: 50_000,
} as const;

/** A single-use marker outlives the proof window on either side. */
const MARKER_MS = 2 * ACTIVITY_LIMITS.proofWindowMs;
/** 40 entries of the longest names and n, and the proof's byte arrays, fit well within this. */
const MAX_BODY = 6144;

interface ActivityReport {
  sessionPk: Uint8Array;
  issuedAtMs: number;
  nonce: Uint8Array;
  signature: Uint8Array;
  entries: ActivityEntry[];
}

const bytesOf = (v: unknown, n: number): Uint8Array | null =>
  Array.isArray(v) && v.length === n && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255) ? Uint8Array.from(v as number[]) : null;

/** The body, exactly its five fields: the session key, the time, the nonce, the entries and the signature. */
export function toActivityReport(body: unknown): ActivityReport | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (Object.keys(b).sort().join(',') !== 'entries,issuedAtMs,nonce,sessionPublicKey,signature') return null;
  const sessionPk = bytesOf(b.sessionPublicKey, 32);
  const nonce = bytesOf(b.nonce, ACTIVITY_LIMITS.nonceBytes);
  const signature = bytesOf(b.signature, 64);
  const entries = toActivityEntries(b.entries);
  if (!sessionPk || !nonce || !signature || !entries || !Number.isSafeInteger(b.issuedAtMs) || (b.issuedAtMs as number) < 0) return null;
  return { sessionPk, issuedAtMs: b.issuedAtMs as number, nonce, signature, entries };
}

/** The one write: each entry added to its row of `day` (created at its count when there is none). */
export function activityUpsert(env: Env, app: { id: string; org_id: string }, day: string, entries: readonly ActivityEntry[]): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO app_activity_days (app_id, org_id, day, chain, kind, outcome, n)
     SELECT ?1, ?2, ?3, json_extract(e.value, '$.chain'), json_extract(e.value, '$.kind'), json_extract(e.value, '$.outcome'), json_extract(e.value, '$.n')
       FROM json_each(?4) e WHERE 1
     ON CONFLICT (app_id, day, chain, kind, outcome) DO UPDATE SET n = app_activity_days.n + excluded.n`,
  ).bind(app.id, app.org_id, day, JSON.stringify(entries.map((e) => ({ chain: e.chain, kind: e.kind, outcome: e.outcome, n: e.n }))));
}

export async function handleVaultActivity(request: Request, env: Env, requestId: string): Promise<Response> {
  const ctx = newCtx(env, requestId, ACTIVITY_ENDPOINT, request);
  const gate = await vaultApp(request, env, ctx);
  if (!gate.ok) return gate.response;
  const { app } = gate;
  // The per-IP flood limit only: the app's vault quota is for unlocks and touches, which a report must never use up.
  const ip = await vaultIpLimit(request, env, ctx, app);
  if (ip) return ip;
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
  const r = toActivityReport(parsed.body);
  if (!r) return reject(ctx, 400, 'bad_request', 'Not an activity report');
  const now = Date.now();
  if (Math.abs(now - r.issuedAtMs) > ACTIVITY_LIMITS.proofWindowMs) return done(ctx, 400, { error: 'The session proof is too old or too new', code: 'stale_proof', serverTimeMs: now });
  const message = activityMessage({ signer: env.SIGNER_ACCOUNT, appId: app.id, sessionPublicKey: r.sessionPk, issuedAtMs: r.issuedAtMs, nonce: r.nonce, entries: r.entries });
  if (!(await verifyEd25519(r.sessionPk, r.signature, message))) return reject(ctx, 401, 'invalid_signature', 'Invalid session signature');
  lap(ctx, 'proof');
  // The session: live on chain, in the app's scope. One read: a report is never worth a wait.
  const chain = await checkChainSession(env, ctx, app, r.sessionPk, now, { singleRead: true });
  if (!chain.ok) return chain.response;
  lap(ctx, 'session');
  const events = r.entries.reduce((n, e) => n + e.n, 0);
  try {
    // Single use first (a replay costs no window), then the session's window, then the app's two, each only once the
    // one before it accepted (one session flooding never reaches the app's shared windows).
    const session = limiter(env, `activity:${hex(r.sessionPk)}`);
    const fresh = await session.reserveFresh(await proofMarker(r), r.issuedAtMs + MARKER_MS, r.issuedAtMs + ACTIVITY_LIMITS.proofWindowMs, now);
    if (fresh === 'stale') return done(ctx, 400, { error: 'The session proof is too old or too new', code: 'stale_proof', serverTimeMs: Date.now() });
    if (fresh === 'used') return reject(ctx, 409, 'proof_replayed', 'This session proof was already used');
    const perSession: Limit[] = [{ name: 'activity:session:hour', windowMs: HOUR, max: ACTIVITY_WINDOWS.perSessionPerHour }];
    const s = await session.hit(perSession);
    if (!s.ok) return reject(ctx, 429, 'rate_limited', 'Too many activity reports for this session', { 'retry-after': String(s.retryAfterS) });
    const appLimiter = limiter(env, `activity-app:${app.id}`);
    const calls = await appLimiter.hit([{ name: 'activity:app:hour', windowMs: HOUR, max: ACTIVITY_WINDOWS.perAppPerHour }]);
    if (!calls.ok) return reject(ctx, 429, 'rate_limited', 'Too many activity reports for this app', { 'retry-after': String(calls.retryAfterS) });
    const counted = await appLimiter.hit([{ name: 'activity:app:events:day', windowMs: DAY, max: ACTIVITY_WINDOWS.eventsPerAppPerDay }], undefined, events);
    if (!counted.ok) return reject(ctx, 429, 'rate_limited', 'Too many counted events for this app today', { 'retry-after': String(counted.retryAfterS) });
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  lap(ctx, 'limits');
  try {
    await activityUpsert(env, app, utcDay(Date.now()), r.entries).run();
  } catch {
    // The app and a code only: never the session, the nonce or the counts.
    log({ event: 'activity_unrecorded', requestId, appId: app.id, endpoint: ctx.endpoint, code: 'write_failed' }, 'warn');
    return reject(ctx, 503, 'activity_unavailable', 'Could not record the activity');
  }
  lap(ctx, 'write');
  return done(ctx, 200, { recorded: true });
}
