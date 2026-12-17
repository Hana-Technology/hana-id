// POST /v1/vault/activity (D1144, phase 3 of the per-app usage report, D1132): the vault frame's count of its approval
// windows, added to the hot DB's `app_activity_days` (migration 0057) for the platform's usage report.
//
// - Vault only: the vault gate (the app from its publishable key, `Origin: VAULT_ORIGIN`, the parent allowed for the
//   app). The app always comes from the gate, never from the body, so a report can only ever count for the app whose
//   gate it passed; and the session must be one of that app's scope, so a session of another scope counts for nothing.
// - Signed by the session key over core's `hana-id/activity/v1` layout (env's signer, app, session key, time, a random
//   nonce, every entry), within 60 s of the API's clock, its (key, time, nonce) used once; the session live on chain in
//   the app's scope (one read, no waiting for a session not visible yet). No wallet proof: no address is involved.
//   The chain read comes before the single-use marker, as on the other `singleRead` routes (D513): a replayed proof
//   costs one chain read before its `409 proof_replayed`, and a proof is only worth replaying within its 60 s.
// - A closed body: at most 40 entries of {chain, kind, outcome, n}, each value from core's lists, n 1 to 50 (so a
//   report counts at most 2 000 events), no key twice; anything else is 400 and nothing is written.
// - Its own windows, apart from the app's vault quota (a report never uses up what unlocks and touches need): the vault
//   gate's per-IP flood limit; per session 60 reports an hour (the vault sends at most 30) and 2 000 counted events a
//   UTC day; per app 2 000 reports an hour and 50 000 counted events a UTC day; and for the whole env 10 000 rows
//   written a UTC day (2 a report), so the endpoint can never use more than a tenth of the hot DB's free 100 000 rows
//   written a day, whatever the number of sessions (D417). Past one: 429 with `retry-after`, nothing written; the
//   vault drops that batch and never retries.
// - What a flood can still do: fill the app's 50 000 events of the day (25 sessions at their daily cap) or the env's
//   rows of the day, after which honest reports are refused until UTC midnight and those counts are lost. The counts
//   are an estimate (they say so); nothing else stops working.
// - One batch of two statements: the entries added to the app's row of the API's UTC day and to its row of the month
//   (one row per app and period, whatever the number of entries). Nothing else is stored, no usage event is written
//   (the request path never talks to the usage ledger), and the request log has the app and a code only.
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
  /** Counted events (the sum of the entries' `n`) one session may send a UTC day: one report's most. */
  eventsPerSessionPerDay: 2000,
  /** Reports one app may receive an hour, from all its sessions. */
  perAppPerHour: 2000,
  /** Counted events (the sum of the entries' `n`) one app may receive a UTC day. */
  eventsPerAppPerDay: 50_000,
  /** Rows the endpoint may write a UTC day for the whole env (each report writes 2: its day's and its month's). */
  rowsPerDay: 10_000,
} as const;
/** Rows one report writes. */
const ROWS_A_REPORT = 2;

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

/** A JSON value from an element of a row's array, or an entry of a report (`src`: the element's alias). */
const field = (src: string, key: string): string => `json_extract(${src}.value, '$.${key}')`;
const outcomeOf = (outcome: string): string => `CASE ${field('e', 'outcome')} WHEN '${outcome}' THEN ${field('e', 'n')} ELSE 0 END`;

/**
 * The row of one period (`app_activity_days`, one per app and period) with a report's entries added: its array read,
 * the entries added to their (chain, kind) element (a new element at their count when there is none), and written
 * back sorted by chain then kind. Reads one row and writes one, whatever the number of entries.
 */
function mergeStatement(env: Env, app: { id: string; org_id: string }, period: string, entriesJson: string): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO app_activity_days (app_id, period, org_id, approvals_json)
     SELECT ?1, ?2, ?3, (
       SELECT json_group_array(json_object('chain', g.chain, 'kind', g.kind, 'shown', g.shown, 'approved', g.approved, 'rejected', g.rejected, 'auto', g.auto))
         FROM (SELECT u.chain, u.kind, SUM(u.shown) AS shown, SUM(u.approved) AS approved, SUM(u.rejected) AS rejected, SUM(u.auto) AS auto
                 FROM (SELECT ${field('o', 'chain')} AS chain, ${field('o', 'kind')} AS kind, ${field('o', 'shown')} AS shown, ${field('o', 'approved')} AS approved,
                              ${field('o', 'rejected')} AS rejected, ${field('o', 'auto')} AS auto
                         FROM app_activity_days d, json_each(d.approvals_json) o WHERE d.app_id = ?1 AND d.period = ?2
                       UNION ALL
                       SELECT ${field('e', 'chain')}, ${field('e', 'kind')}, ${outcomeOf('shown')}, ${outcomeOf('approved')}, ${outcomeOf('rejected')}, ${outcomeOf('auto')}
                         FROM json_each(?4) e) u
                GROUP BY u.chain, u.kind ORDER BY u.chain, u.kind) g)
      WHERE 1
     ON CONFLICT (app_id, period) DO UPDATE SET approvals_json = excluded.approvals_json`,
  ).bind(app.id, period, app.org_id, entriesJson);
}

/**
 * The one write, a batch of two statements (all or none): the report's entries added to the row of `day` and to the
 * row of its month. Two rows written, whatever the number of entries.
 */
export function activityUpsert(env: Env, app: { id: string; org_id: string }, day: string, entries: readonly ActivityEntry[]): D1PreparedStatement[] {
  const json = JSON.stringify(entries.map((e) => ({ chain: e.chain, kind: e.kind, outcome: e.outcome, n: e.n })));
  return [mergeStatement(env, app, day, json), mergeStatement(env, app, day.slice(0, 7), json)];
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
    // Single use first (a replay costs no window), then the session's two windows, then the app's two, then the env's,
    // each only once the one before it accepted (one session flooding never reaches the app's or the env's windows).
    const session = limiter(env, `activity:${hex(r.sessionPk)}`);
    const fresh = await session.reserveFresh(await proofMarker(r), r.issuedAtMs + MARKER_MS, r.issuedAtMs + ACTIVITY_LIMITS.proofWindowMs, now);
    if (fresh === 'stale') return done(ctx, 400, { error: 'The session proof is too old or too new', code: 'stale_proof', serverTimeMs: Date.now() });
    if (fresh === 'used') return reject(ctx, 409, 'proof_replayed', 'This session proof was already used');
    const perSession: Limit[] = [{ name: 'activity:session:hour', windowMs: HOUR, max: ACTIVITY_WINDOWS.perSessionPerHour }];
    const s = await session.hit(perSession);
    if (!s.ok) return reject(ctx, 429, 'rate_limited', 'Too many activity reports for this session', { 'retry-after': String(s.retryAfterS) });
    const sessionDay = await session.hit([{ name: 'activity:session:events:day', windowMs: DAY, max: ACTIVITY_WINDOWS.eventsPerSessionPerDay }], undefined, events);
    if (!sessionDay.ok) return reject(ctx, 429, 'rate_limited', 'Too many counted events for this session today', { 'retry-after': String(sessionDay.retryAfterS) });
    const appLimiter = limiter(env, `activity-app:${app.id}`);
    const calls = await appLimiter.hit([{ name: 'activity:app:hour', windowMs: HOUR, max: ACTIVITY_WINDOWS.perAppPerHour }]);
    if (!calls.ok) return reject(ctx, 429, 'rate_limited', 'Too many activity reports for this app', { 'retry-after': String(calls.retryAfterS) });
    const counted = await appLimiter.hit([{ name: 'activity:app:events:day', windowMs: DAY, max: ACTIVITY_WINDOWS.eventsPerAppPerDay }], undefined, events);
    if (!counted.ok) return reject(ctx, 429, 'rate_limited', 'Too many counted events for this app today', { 'retry-after': String(counted.retryAfterS) });
    const rows = await limiter(env, 'activity:global').hit([{ name: 'activity:global:rows:day', windowMs: DAY, max: ACTIVITY_WINDOWS.rowsPerDay }], undefined, ROWS_A_REPORT);
    if (!rows.ok) return reject(ctx, 429, 'rate_limited', 'Too many activity reports today', { 'retry-after': String(rows.retryAfterS) });
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  lap(ctx, 'limits');
  try {
    await env.DB.batch(activityUpsert(env, app, utcDay(Date.now()), r.entries));
  } catch {
    // The app and a code only: never the session, the nonce or the counts.
    log({ event: 'activity_unrecorded', requestId, appId: app.id, endpoint: ctx.endpoint, code: 'write_failed' }, 'warn');
    return reject(ctx, 503, 'activity_unavailable', 'Could not record the activity');
  }
  lap(ctx, 'write');
  return done(ctx, 200, { recorded: true });
}
