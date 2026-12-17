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
//   UTC day; per app 50 000 counted events a UTC day; and the hot DB's own cost in rows read and written a UTC day, per
//   session (10 000 read, 200 written), per app (50 000, 1 000) and for the env (500 000, 10 000: a tenth of D1's free
//   tier, D417). Each report reserves its worst case (400 read, 6 written) and is settled to D1's `meta` after the
//   write. Past one: 429 with `retry-after`, nothing written, and every window it had taken given back; the vault
//   drops that batch and never retries.
// - What a flood can still do: a session's rows budget is a fifth of its app's, so 5 sessions sending the costliest
//   reports (330 rows read each, about 30 a session a day) fill an app's day; an app's is a tenth of the env's, so it
//   takes 50 sessions on 10 apps to fill the env's. Then honest reports are refused until UTC midnight and those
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
 * rows read and rows written a UTC day, at three levels: a session at most a fifth of its app's, an app at most a tenth
 * of the env's, and the env at most a tenth of D1's free 5 000 000 rows read and 100 000 written a day (D417 stops
 * anything past half), the env's window the last breaker. Each report reserves its worst case before the write and is
 * settled to what D1 says it used after (`meta.rows_read`, `meta.rows_written`).
 */
export const ACTIVITY_WINDOWS = {
  /** Reports one session may send an hour (the vault itself sends at most half of it, so two tabs still fit). */
  perSessionPerHour: 60,
  /** Counted events (the sum of the entries' `n`) one session may send a UTC day: one report's most. */
  eventsPerSessionPerDay: 2000,
  /** Counted events one app may receive a UTC day. */
  eventsPerAppPerDay: 50_000,
  rowsReadPerSessionPerDay: 10_000,
  rowsWrittenPerSessionPerDay: 200,
  rowsReadPerAppPerDay: 50_000,
  rowsWrittenPerAppPerDay: 1000,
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
  const day = (name: string, max: number): Limit[] => [{ name, windowMs: DAY, max }];
  // The three levels' rows budgets, each reserved and settled the same way.
  const budgets = [
    { obj: session, read: day('activity:session:read:day', ACTIVITY_WINDOWS.rowsReadPerSessionPerDay), written: day('activity:session:written:day', ACTIVITY_WINDOWS.rowsWrittenPerSessionPerDay) },
    { obj: appLimiter, read: day('activity:app:read:day', ACTIVITY_WINDOWS.rowsReadPerAppPerDay), written: day('activity:app:written:day', ACTIVITY_WINDOWS.rowsWrittenPerAppPerDay) },
    { obj: global, read: day('activity:global:read:day', ACTIVITY_WINDOWS.rowsReadPerDay), written: day('activity:global:written:day', ACTIVITY_WINDOWS.rowsWrittenPerDay) },
  ];
  // Every window accepted so far, so a refusal by a later one gives them back (a refused report costs nothing).
  const taken: { obj: typeof session; limits: Limit[]; n: number }[] = [];
  const at = Date.now();
  const giveBack = () => Promise.all(taken.map((t) => t.obj.unhit(t.limits, at, t.n).catch(() => undefined)));
  try {
    // Single use first (a replay costs no window), then the session's windows, then the app's, then the env's, each
    // only once the one before it accepted (one session flooding never reaches the app's or the env's windows).
    const fresh = await session.reserveFresh(await proofMarker(r), r.issuedAtMs + MARKER_MS, r.issuedAtMs + ACTIVITY_LIMITS.proofWindowMs, now);
    if (fresh === 'stale') return done(ctx, 400, { error: 'The session proof is too old or too new', code: 'stale_proof', serverTimeMs: Date.now() });
    if (fresh === 'used') return reject(ctx, 409, 'proof_replayed', 'This session proof was already used');
    const steps: { obj: typeof session; limits: Limit[]; n: number; why: string }[] = [
      { obj: session, limits: [{ name: 'activity:session:hour', windowMs: HOUR, max: ACTIVITY_WINDOWS.perSessionPerHour }], n: 1, why: 'Too many activity reports for this session' },
      { obj: session, limits: day('activity:session:events:day', ACTIVITY_WINDOWS.eventsPerSessionPerDay), n: events, why: 'Too many counted events for this session today' },
      { obj: session, limits: budgets[0]!.read, n: ACTIVITY_RESERVE.rowsRead, why: 'Too many activity reports for this session today' },
      { obj: session, limits: budgets[0]!.written, n: ACTIVITY_RESERVE.rowsWritten, why: 'Too many activity reports for this session today' },
      { obj: appLimiter, limits: day('activity:app:events:day', ACTIVITY_WINDOWS.eventsPerAppPerDay), n: events, why: 'Too many counted events for this app today' },
      { obj: appLimiter, limits: budgets[1]!.read, n: ACTIVITY_RESERVE.rowsRead, why: 'Too many activity reports for this app today' },
      { obj: appLimiter, limits: budgets[1]!.written, n: ACTIVITY_RESERVE.rowsWritten, why: 'Too many activity reports for this app today' },
      { obj: global, limits: budgets[2]!.read, n: ACTIVITY_RESERVE.rowsRead, why: 'Too many activity reports today' },
      { obj: global, limits: budgets[2]!.written, n: ACTIVITY_RESERVE.rowsWritten, why: 'Too many activity reports today' },
    ];
    for (const step of steps) {
      const h = await step.obj.hit(step.limits, undefined, step.n);
      if (!h.ok) {
        await giveBack();
        return reject(ctx, 429, 'rate_limited', step.why, { 'retry-after': String(h.retryAfterS) });
      }
      taken.push(step);
    }
  } catch {
    await giveBack();
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  lap(ctx, 'limits');
  let used = { read: 0, written: 0 };
  let failed = false;
  try {
    const results = await env.DB.batch(activityUpsert(env, app, utcDay(Date.now()), r.entries));
    for (const x of results) used = { read: used.read + (x.meta.rows_read ?? 0), written: used.written + (x.meta.rows_written ?? 0) };
  } catch {
    failed = true;
  }
  // Settled to what D1 used: the unused reserve given back, anything past it counted on top (never refused: done).
  await Promise.all(
    budgets.flatMap((b) =>
      (
        [
          [b.read, ACTIVITY_RESERVE.rowsRead, used.read],
          [b.written, ACTIVITY_RESERVE.rowsWritten, used.written],
        ] as const
      ).map(([limits, reserved, actual]) =>
        (actual < reserved ? b.obj.unhit(limits, at, reserved - actual) : actual > reserved ? b.obj.hit(limits, undefined, actual - reserved) : Promise.resolve()).catch(() => undefined),
      ),
    ),
  );
  if (failed) {
    // The app and a code only: never the session, the nonce or the counts.
    log({ event: 'activity_unrecorded', requestId, appId: app.id, endpoint: ctx.endpoint, code: 'write_failed' }, 'warn');
    return reject(ctx, 503, 'activity_unavailable', 'Could not record the activity');
  }
  lap(ctx, 'write');
  return done(ctx, 200, { recorded: true });
}
