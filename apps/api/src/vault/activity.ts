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
//   gate's per-IP flood limit; per session 40 reports an hour (the vault sends at most 20 a tab) and 2 000 counted
//   events a UTC day; per app 50 000 counted events a UTC day; and the hot DB's own cost in rows read and written a UTC
//   day, per session (20 000 read, 400 written), per app (100 000, 2 000: a fifth of the env's, D1151) and for the env
//   (500 000, 10 000: a tenth of D1's free tier, D417). Each report reserves its worst case (400 read, 6 written) and is settled to D1's `meta` after the
//   write (the unused reserve given back, any overage always counted, even past a window's max); a failed write keeps
//   its whole reserve. Past one: 429 with `retry-after`, nothing written, and the day windows it had taken given back
//   (never the session's hour: each try counts, so a session over its budget is still stopped at 40 tries an hour);
//   the vault drops that batch and never retries. One reserve and one settle per limiter object: 7 Durable Object
//   calls for an accepted report (the marker, the session's, the app's and the env's), 2 to 6 for a refused one.
// - What a flood can still do: a session's rows budget is a fifth of its app's, so 5 sessions sending the costliest
//   reports (330 rows read each, about 60 a session a day) fill an app's day; an app's is a fifth of the env's, so it
//   takes 25 sessions on 5 apps to fill the env's. Then honest reports are refused until UTC midnight and those
//   counts are lost. The counts are an estimate (they say so); nothing else stops working.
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

/**
 * The endpoint's windows (on top of the vault gate's per-IP flood limit). The hot DB's cost is held in its own units,
 * rows read and rows written a UTC day, at three levels: a session at most a fifth of its app's, an app at most a fifth
 * of the env's (D1151), and the env at most a tenth of D1's free 5 000 000 rows read and 100 000 written a day (D417 stops
 * anything past half), the env's window the last breaker. Each report reserves its worst case before the write and is
 * settled to what D1 says it used after (`meta.rows_read`, `meta.rows_written`); a failed write keeps its reserve.
 */
export const ACTIVITY_WINDOWS = {
  /**
   * Reports (tries) one session may send an hour: the vault sends at most 20 a tab (every 5 minutes, plus the tab
   * hidden or closed), so two tabs still fit (D1151).
   */
  perSessionPerHour: 40,
  /** Counted events (the sum of the entries' `n`) one session may send a UTC day: one report's most. */
  eventsPerSessionPerDay: 2000,
  /** Counted events one app may receive a UTC day. */
  eventsPerAppPerDay: 50_000,
  rowsReadPerSessionPerDay: 20_000,
  rowsWrittenPerSessionPerDay: 400,
  rowsReadPerAppPerDay: 100_000,
  rowsWrittenPerAppPerDay: 2000,
  rowsReadPerDay: 500_000,
  rowsWrittenPerDay: 10_000,
} as const;
/**
 * What one report may cost, reserved before its write: above the worst measured (40 entries onto a row holding every
 * chain and kind: 165 rows read a statement, 330 a report; a new day's and month's rows: 3 written each, 6 a report).
 */
export const ACTIVITY_RESERVE = { rowsRead: 400, rowsWritten: 6 } as const;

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

const OUTCOME_AT: Record<ActivityEntry['outcome'], number> = { shown: 0, approved: 1, rejected: 2, auto: 3 };

/** A report's entries as the stored members: `{"<chain>:<kind>": [shown, approved, rejected, auto]}` (at most 16 keys). */
export function activityMembers(entries: readonly ActivityEntry[]): Record<string, [number, number, number, number]> {
  const out: Record<string, [number, number, number, number]> = {};
  for (const e of entries) {
    const v = (out[`${e.chain}:${e.kind}`] ??= [0, 0, 0, 0]);
    v[OUTCOME_AT[e.outcome]]! += e.n;
  }
  return out;
}

const at = (src: string, i: number): string => `json_extract(${src}.value, '$[${i}]')`;

/**
 * The row of one period (`app_activity_days`, one per app and period) with a report's members added: its members and
 * the report's, summed by key. Reads the row's members and the report's once each (the triggers then read them about
 * twice more each), and writes one row, whatever the number of entries. The stored order means nothing (the reader
 * sorts).
 */
function mergeStatement(env: Env, app: { id: string; org_id: string }, period: string, membersJson: string): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO app_activity_days (app_id, period, org_id, approvals_json)
     SELECT ?1, ?2, ?3, (
       SELECT json_group_object(g.k, json_array(g.s, g.a, g.r, g.x))
         FROM (SELECT u.k, SUM(u.s) AS s, SUM(u.a) AS a, SUM(u.r) AS r, SUM(u.x) AS x
                 FROM (SELECT o.key AS k, ${at('o', 0)} AS s, ${at('o', 1)} AS a, ${at('o', 2)} AS r, ${at('o', 3)} AS x
                         FROM app_activity_days d, json_each(d.approvals_json) o WHERE d.app_id = ?1 AND d.period = ?2
                       UNION ALL
                       SELECT e.key, ${at('e', 0)}, ${at('e', 1)}, ${at('e', 2)}, ${at('e', 3)} FROM json_each(?4) e) u
                GROUP BY u.k) g)
      WHERE 1
     ON CONFLICT (app_id, period) DO UPDATE SET approvals_json = excluded.approvals_json`,
  ).bind(app.id, period, app.org_id, membersJson);
}

/**
 * The one write, a batch of two statements (all or none): the report's entries added to the row of `day` and to the
 * row of its month. Two rows written (six when both are new: each new row adds its two index entries).
 */
export function activityUpsert(env: Env, app: { id: string; org_id: string }, day: string, entries: readonly ActivityEntry[]): D1PreparedStatement[] {
  const json = JSON.stringify(activityMembers(entries));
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
  let session: ReturnType<typeof limiter>, appLimiter: ReturnType<typeof limiter>, global: ReturnType<typeof limiter>;
  try {
    session = limiter(env, `activity:${hex(r.sessionPk)}`);
    appLimiter = limiter(env, `activity-app:${app.id}`);
    global = limiter(env, 'activity:global');
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  const day = (name: string, max: number): Limit => ({ name, windowMs: DAY, max });
  // Per limiter object, one reserve and one settle: the session's hour first and on its own (a try is always counted,
  // never given back), then each level's day windows all or none: its events where it counts them, and its rows read
  // and written, reserved at the worst case.
  type Item = { limit: Limit; n: number };
  const rows = (prefix: string, read: number, written: number): Item[] => [
    { limit: day(`${prefix}:read:day`, read), n: ACTIVITY_RESERVE.rowsRead },
    { limit: day(`${prefix}:written:day`, written), n: ACTIVITY_RESERVE.rowsWritten },
  ];
  const W = ACTIVITY_WINDOWS;
  const levels: { obj: typeof session; hour?: Item; day: Item[]; why: string }[] = [
    {
      obj: session,
      hour: { limit: { name: 'activity:session:hour', windowMs: HOUR, max: W.perSessionPerHour }, n: 1 },
      day: [{ limit: day('activity:session:events:day', W.eventsPerSessionPerDay), n: events }, ...rows('activity:session', W.rowsReadPerSessionPerDay, W.rowsWrittenPerSessionPerDay)],
      why: 'for this session',
    },
    { obj: appLimiter, day: [{ limit: day('activity:app:events:day', W.eventsPerAppPerDay), n: events }, ...rows('activity:app', W.rowsReadPerAppPerDay, W.rowsWrittenPerAppPerDay)], why: 'for this app' },
    { obj: global, day: rows('activity:global', W.rowsReadPerDay, W.rowsWrittenPerDay), why: '' },
  ];
  // The levels whose day windows were taken, so a refusal by a later one gives them back (never the session's hour).
  let taken = 0;
  const at = Date.now();
  const settleAll = (delta: (it: Item) => number, upTo: number) =>
    Promise.all(levels.slice(0, upTo).map((l) => l.obj.settle(l.day.map((it) => ({ limit: it.limit, delta: delta(it) })), at).catch(() => undefined)));
  try {
    // Single use first (a replay costs no window), then the session's windows, then the app's, then the env's, each
    // only once the one before it accepted (one session flooding never reaches the app's or the env's windows).
    const fresh = await session.reserveFresh(await proofMarker(r), r.issuedAtMs + MARKER_MS, r.issuedAtMs + ACTIVITY_LIMITS.proofWindowMs, now);
    if (fresh === 'stale') return done(ctx, 400, { error: 'The session proof is too old or too new', code: 'stale_proof', serverTimeMs: Date.now() });
    if (fresh === 'used') return reject(ctx, 409, 'proof_replayed', 'This session proof was already used');
    for (const level of levels) {
      const h = await level.obj.hitSteps(level.hour ? [[level.hour], level.day] : [level.day], at);
      if (!h.ok) {
        await settleAll((it) => -it.n, taken);
        const what = level.hour && h.step === 0 ? `Too many activity reports ${level.why} this hour` : `Too many activity reports ${level.why} today`;
        return reject(ctx, 429, 'rate_limited', what.replace('  ', ' '), { 'retry-after': String(h.retryAfterS) });
      }
      taken++;
    }
  } catch {
    await settleAll((it) => -it.n, taken);
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  lap(ctx, 'limits');
  let used: { read: number; written: number } | null = { read: 0, written: 0 };
  try {
    const results = await env.DB.batch(activityUpsert(env, app, utcDay(Date.now()), r.entries));
    for (const x of results) used = { read: used.read + (x.meta.rows_read ?? 0), written: used.written + (x.meta.rows_written ?? 0) };
  } catch {
    used = null;
  }
  if (used === null) {
    // A failed write keeps its whole reserve (what it cost isn't known). The app and a code only: never the session,
    // the nonce or the counts.
    log({ event: 'activity_unrecorded', requestId, appId: app.id, endpoint: ctx.endpoint, code: 'write_failed' }, 'warn');
    return reject(ctx, 503, 'activity_unavailable', 'Could not record the activity');
  }
  // Settled to what D1 used: the unused reserve given back, anything past it always added, even past a window's max.
  const u = used;
  await settleAll((it) => (it.limit.name.endsWith(':read:day') ? u.read - it.n : it.limit.name.endsWith(':written:day') ? u.written - it.n : 0), levels.length);
  lap(ctx, 'write');
  return done(ctx, 200, { recorded: true });
}
