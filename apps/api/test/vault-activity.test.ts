// POST /v1/vault/activity (D1144, phase 3 of D1132; src/vault/activity.ts): the vault frame's browser-counted approvals.
// A report proven by a live session of the app's scope is added to `app_activity_days` for the API's UTC day, the app
// from the gate; the closed body (an unknown chain, kind or outcome, 41 entries, n of 0 or 51, an extra key, a key
// twice: 400, nothing written); forged reports (another session's signature, a key with no session, a session of
// another scope, a replay, a report signed for another app: refused, nothing written); a session on app X never raising
// app Y's counts; the per-session, per-app and per-day caps; the vault gate; and nothing in a row or a log line naming a
// session, share, user or address.
import { ACTIVITY_KINDS, ACTIVITY_LIMITS, ACTIVITY_OUTCOMES, type ActivityEntry, activityKeyFits, activityMessage } from '@hana-id/core/activity';
import { utcDay } from '@hana-id/console-core';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { limiter } from '../src/handlers.ts';
import { ACTIVITY_RESERVE, ACTIVITY_WINDOWS, activityUpsert, toActivityReport } from '../src/vault/activity.ts';
import { ORIGIN, call, chain, newSessionKey, seedApp, sessionKeyPair } from './helpers.ts';
import { hanaHeaders } from './login-helpers.ts';
import { spentSession, vaultSetup } from './vault-helpers.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const APPROVAL_CHAINS = ['stellar', 'evm', 'near', 'solana', 'sui'] as const;
afterEach(() => vi.restoreAllMocks());

const HOUR_SESSION = [{ name: 'activity:session:hour', windowMs: HOUR, max: ACTIVITY_WINDOWS.perSessionPerHour }];
const EVENTS_SESSION = [{ name: 'activity:session:events:day', windowMs: DAY, max: ACTIVITY_WINDOWS.eventsPerSessionPerDay }];
const EVENTS_APP = [{ name: 'activity:app:events:day', windowMs: DAY, max: ACTIVITY_WINDOWS.eventsPerAppPerDay }];
const READ_SESSION = [{ name: 'activity:session:read:day', windowMs: DAY, max: ACTIVITY_WINDOWS.rowsReadPerSessionPerDay }];
const WRITTEN_APP = [{ name: 'activity:app:written:day', windowMs: DAY, max: ACTIVITY_WINDOWS.rowsWrittenPerAppPerDay }];
const READ_ENV = [{ name: 'activity:global:read:day', windowMs: DAY, max: ACTIVITY_WINDOWS.rowsReadPerDay }];
/** A level's rows windows as they stand: `{read, written}` today. */
async function rowsAt(name: string, prefix: string): Promise<{ read: number; written: number }> {
  const c = await limiter(env, name).count([
    { name: `${prefix}:read:day`, windowMs: DAY },
    { name: `${prefix}:written:day`, windowMs: DAY },
  ]);
  return { read: c[`${prefix}:read:day`] ?? 0, written: c[`${prefix}:written:day`] ?? 0 };
}
const sessionRows = (spk: number[]) => rowsAt(`activity:${Buffer.from(spk).toString('hex')}`, 'activity:session');
const appRows = (appId: string) => rowsAt(`activity-app:${appId}`, 'activity:app');
const envRows = () => rowsAt('activity:global', 'activity:global');

const ENTRIES: ActivityEntry[] = [
  { chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 2 },
  { chain: 'evm', kind: 'evm_tx', outcome: 'approved', n: 1 },
  { chain: 'evm', kind: 'evm_tx', outcome: 'rejected', n: 1 },
  { chain: 'stellar', kind: 'stellar_tx', outcome: 'auto', n: 3 },
];

interface BodyOpts {
  entries?: unknown;
  signWith?: number[];
  signAsApp?: string;
  signAsSigner?: string;
  issuedAtMs?: number;
  nonce?: Uint8Array;
  mutate?: (b: Record<string, unknown>) => void;
}

/** A report as the vault signs it: the session key over the activity layout. */
function reportBody(app: { id: string }, spk: number[], o: BodyOpts = {}): Record<string, unknown> {
  const entries = structuredClone(o.entries ?? ENTRIES) as ActivityEntry[];
  const nonce = o.nonce ?? crypto.getRandomValues(new Uint8Array(16));
  const issuedAtMs = o.issuedAtMs ?? Date.now();
  const message = activityMessage({ signer: o.signAsSigner ?? env.SIGNER_ACCOUNT, appId: o.signAsApp ?? app.id, sessionPublicKey: Uint8Array.from(spk), issuedAtMs, nonce, entries });
  const signature = [...sessionKeyPair(o.signWith ?? spk).sign(message).signature];
  const b: Record<string, unknown> = { sessionPublicKey: spk, issuedAtMs, nonce: [...nonce], entries, signature };
  o.mutate?.(b);
  return b;
}

/** A body signed over entries the core layout won't take (to reach the API's own shape check). */
function looseBody(app: { id: string }, spk: number[], entries: unknown): Record<string, unknown> {
  const b = reportBody(app, spk);
  b.entries = entries;
  return b;
}

const report = (app: { key: string }, b: unknown, headers: Record<string, string> = hanaHeaders(app), bindings?: Partial<typeof env>) => call('/v1/vault/activity', { headers, body: b, env: bindings });
const json = async (res: Response) => (await res.json()) as Record<string, unknown>;
/** The app's day rows, one line per chain, kind and outcome with a count (the month rows: `monthsOf`). */
const flat = (appId: string, days: boolean) =>
  env.DB.prepare(
    `SELECT d.app_id, d.org_id, d.period AS ${days ? 'day' : 'month'}, substr(j.key, 1, instr(j.key, ':') - 1) AS chain, substr(j.key, instr(j.key, ':') + 1) AS kind,
            o.outcome, json_extract(j.value, '$[' || o.i || ']') AS n
       FROM app_activity_days d, json_each(d.approvals_json) j,
            (SELECT 'shown' AS outcome, 0 AS i UNION ALL SELECT 'approved', 1 UNION ALL SELECT 'rejected', 2 UNION ALL SELECT 'auto', 3) o
      WHERE d.app_id = ?1 AND length(d.period) = ?2 AND json_extract(j.value, '$[' || o.i || ']') > 0
      ORDER BY chain, kind, outcome`,
  )
    .bind(appId, days ? 10 : 7)
    .all<Record<string, unknown>>();
const rowsOf = async (appId: string) => (await flat(appId, true)).results;
const monthsOf = async (appId: string) => (await flat(appId, false)).results;
const countOf = async (appId: string) => (await rowsOf(appId)).reduce((n, r) => n + Number(r.n), 0);

describe('POST /v1/vault/activity', () => {
  it('adds a report proven by a live session to the app’s rows for the API’s UTC day; a second adds to the same rows', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    const res = await report(app, reportBody(app, spk));
    expect([res.status, (await json(res)).recorded]).toEqual([200, true]);
    const today = utcDay(Date.now());
    expect(await rowsOf(app.id)).toEqual([
      { app_id: app.id, org_id: 'org_legacy', day: today, chain: 'evm', kind: 'evm_tx', outcome: 'approved', n: 1 },
      { app_id: app.id, org_id: 'org_legacy', day: today, chain: 'evm', kind: 'evm_tx', outcome: 'rejected', n: 1 },
      { app_id: app.id, org_id: 'org_legacy', day: today, chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 2 },
      { app_id: app.id, org_id: 'org_legacy', day: today, chain: 'stellar', kind: 'stellar_tx', outcome: 'auto', n: 3 },
    ]);
    const again = await report(app, reportBody(app, spk, { entries: [{ chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 5 }] }));
    expect(again.status).toBe(200);
    expect((await rowsOf(app.id)).find((r) => r.outcome === 'shown')!.n).toBe(7);
    // The month's row holds the same (one day so far); one row a period, whatever the number of keys.
    expect((await monthsOf(app.id)).map(({ month, ...r }) => [month, r.chain, r.kind, r.outcome, r.n])).toEqual(
      (await rowsOf(app.id)).map(({ day, ...r }) => [String(day).slice(0, 7), r.chain, r.kind, r.outcome, r.n]),
    );
    const periods = await env.DB.prepare('SELECT period FROM app_activity_days WHERE app_id = ?1 ORDER BY period').bind(app.id).all<{ period: string }>();
    expect(periods.results.map((r) => r.period)).toEqual([today.slice(0, 7), today]);
  });

  it('refuses a body out of its closed shape with 400 and writes nothing: an unknown chain, kind or outcome, 41 entries, n of 0 or 51, an extra key, a key twice', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    const e = { chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 1 };
    const fortyOne = [
      ...['stellar_tx', 'stellar_auth_entry', 'evm_tx', 'eip712'].flatMap((kind) => ['shown', 'approved', 'rejected', 'auto'].map((outcome) => ({ chain: kind.startsWith('stellar') ? 'stellar' : 'evm', kind, outcome, n: 1 }))),
      ...['near_tx', 'near_message', 'near_delegate', 'solana_tx', 'solana_message', 'sui_tx', 'sui_message', 'evm_sponsored', 'personal_sign'].flatMap((kind) =>
        ['shown', 'approved', 'rejected'].map((outcome) => ({ chain: kind.startsWith('near') ? 'near' : kind.startsWith('solana') ? 'solana' : kind.startsWith('sui') ? 'sui' : 'evm', kind, outcome, n: 1 })),
      ),
    ].slice(0, 41);
    expect(fortyOne).toHaveLength(ACTIVITY_LIMITS.maxEntries + 1);
    const bodies: [string, Record<string, unknown>][] = [
      ['an unknown chain', looseBody(app, spk, [{ ...e, chain: 'bitcoin' }])],
      ['an unknown kind', looseBody(app, spk, [{ ...e, kind: 'evm_transfer' }])],
      ['an unknown outcome', looseBody(app, spk, [{ ...e, outcome: 'closed' }])],
      ['a kind of another chain', looseBody(app, spk, [{ ...e, chain: 'near' }])],
      ['auto for a kind no policy covers', looseBody(app, spk, [{ ...e, kind: 'personal_sign', outcome: 'auto' }])],
      ['41 entries', looseBody(app, spk, fortyOne)],
      ['no entries', looseBody(app, spk, [])],
      ['n of 0', looseBody(app, spk, [{ ...e, n: 0 }])],
      ['n of 51', looseBody(app, spk, [{ ...e, n: 51 }])],
      ['n as text', looseBody(app, spk, [{ ...e, n: '1' }])],
      ['an extra key in an entry', looseBody(app, spk, [{ ...e, address: '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826' }])],
      ['a key twice', looseBody(app, spk, [e, { ...e, n: 2 }])],
      ['an extra key in the body', reportBody(app, spk, { mutate: (b) => (b.userId = 'u1_x') })],
      ['no signature', reportBody(app, spk, { mutate: (b) => delete b.signature })],
      ['a short nonce', reportBody(app, spk, { mutate: (b) => (b.nonce = [1, 2, 3]) })],
      ['a key of 31 bytes', reportBody(app, spk, { mutate: (b) => (b.sessionPublicKey = spk.slice(1)) })],
      ['a negative time', reportBody(app, spk, { mutate: (b) => (b.issuedAtMs = -1) })],
    ];
    for (const [why, b] of bodies) {
      const res = await report(app, b);
      expect([res.status, (await json(res)).code], why).toEqual([400, 'bad_request']);
    }
    expect((await report(app, 'not json')).status).toBe(400);
    expect((await report(app, { x: 'y'.repeat(7000) })).status).toBe(413);
    expect(await rowsOf(app.id)).toEqual([]);
    // The API's own shape check agrees with the core layout's: n at 50 and 40 entries are taken.
    expect(toActivityReport(reportBody(app, spk, { entries: [{ ...e, n: ACTIVITY_LIMITS.maxN }] }))).not.toBeNull();
    expect(toActivityReport(looseBody(app, spk, fortyOne.slice(0, 40)))).not.toBeNull();
  });

  it('refuses a forged report and writes nothing: another key’s signature, a changed count, a key with no session, a stale or replayed proof, a report signed for another app or env', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    const other = newSessionKey();
    expect((await report(app, reportBody(app, spk, { signWith: other }))).status).toBe(401);
    // The counts changed after signing: the signature covers every entry.
    const bumped = reportBody(app, spk, { mutate: (b) => ((b.entries as ActivityEntry[])[0]!.n = 50) });
    expect([(await report(app, bumped)).status]).toEqual([401]);
    expect((await report(app, reportBody(app, spk, { signAsApp: 'app_other' }))).status).toBe(401);
    expect((await report(app, reportBody(app, spk, { signAsSigner: 'other.testnet' }))).status).toBe(401);
    // Anyone can make a key pair: one with no session on chain.
    const none = await report(app, reportBody(app, other));
    // One read, no waiting: a session not visible is refused at once (the vault drops the batch).
    expect([none.status, (await json(none)).code]).toEqual([503, 'session_not_visible']);
    // An expired session.
    const expired = spentSession(near, app.scope, { expiresAtMs: Date.now() - 1000 });
    expect((await report(app, reportBody(app, expired))).status).toBe(410);
    // Too old, too new.
    for (const issuedAtMs of [Date.now() - 2 * ACTIVITY_LIMITS.proofWindowMs, Date.now() + 2 * ACTIVITY_LIMITS.proofWindowMs]) {
      const stale = await report(app, reportBody(app, spk, { issuedAtMs }));
      expect([stale.status, (await json(stale)).code]).toEqual([400, 'stale_proof']);
    }
    expect(await rowsOf(app.id)).toEqual([]);
    // The same proof twice: the second is refused and adds nothing.
    const once = reportBody(app, spk);
    expect((await report(app, once)).status).toBe(200);
    const replay = await report(app, once);
    expect([replay.status, (await json(replay)).code]).toEqual([409, 'proof_replayed']);
    expect(await countOf(app.id)).toBe(7);
  });

  it('a session on app X never raises app Y’s counts: a session of another scope is refused at Y’s gate, a report signed for X fails at Y, and the app always comes from the gate', async () => {
    const near = chain();
    const x = await seedApp();
    const y = await seedApp();
    const spkX = spentSession(near, x.scope);
    // X's session, sent through Y's gate and signed for Y: Y's scope isn't the session's.
    const res = await report(y, reportBody(y, spkX));
    expect([res.status, (await json(res)).code]).toEqual([403, 'scope_mismatch']);
    // Signed for X, sent through Y's gate: the signature doesn't cover Y.
    expect((await report(y, reportBody(x, spkX))).status).toBe(401);
    // Through X's own gate it counts for X only.
    expect((await report(x, reportBody(x, spkX))).status).toBe(200);
    expect(await countOf(x.id)).toBe(7);
    expect(await rowsOf(y.id)).toEqual([]);
    // A body can't name an app: an `appId` field is out of the closed shape.
    expect((await report(x, reportBody(x, spkX, { mutate: (b) => (b.appId = y.id) }))).status).toBe(400);
    expect(await rowsOf(y.id)).toEqual([]);
  });

  it('on a shared scope a session counts only for the app whose gate it passed', async () => {
    const near = chain();
    const x = await seedApp({ sharedScope: true });
    const y = await seedApp({ scope: x.scope, sharedScope: true });
    const spk = spentSession(near, x.scope);
    expect((await report(x, reportBody(x, spk))).status).toBe(200);
    expect(await countOf(x.id)).toBe(7);
    expect(await rowsOf(y.id)).toEqual([]);
  });

  it('only from the vault page, for a parent the app allows; never with a partner’s or no origin; a suspended app refused', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    for (const headers of [hanaHeaders(app, ORIGIN), hanaHeaders(app, 'https://evil.test'), hanaHeaders(app, env.VAULT_ORIGIN!, 'https://evil.test'), hanaHeaders(app, env.VAULT_ORIGIN!, null)]) {
      expect((await report(app, reportBody(app, spk), headers)).status).toBe(403);
    }
    expect((await report({ key: 'pk_test_unknownunknownunknown1234' }, reportBody(app, spk))).status).toBe(401);
    const suspended = await seedApp({ scope: app.scope, suspendedBy: 1 });
    expect((await report(suspended, reportBody(suspended, spk))).status).toBe(403);
    expect(await rowsOf(app.id)).toEqual([]);
    // The preflight answers the vault origin only.
    const pre = await call('/v1/vault/activity', { method: 'OPTIONS', headers: { origin: env.VAULT_ORIGIN!, 'access-control-request-method': 'POST' } });
    expect(pre.status).toBe(204);
    expect((await call('/v1/vault/activity', { method: 'OPTIONS', headers: { origin: ORIGIN } })).status).toBe(403);
    expect((await call('/v1/vault/activity', { method: 'GET', headers: hanaHeaders(app) })).status).toBe(405);
  });
});

describe('its caps (a session inflating counts)', () => {
  it('per session: 40 an hour, then 429 with retry-after and nothing more written; another session of the app still counts', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    const one = [{ chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 1 }];
    for (let i = 0; i < ACTIVITY_WINDOWS.perSessionPerHour; i++) expect((await report(app, reportBody(app, spk, { entries: one }))).status, `call ${i + 1}`).toBe(200);
    const over = await report(app, reportBody(app, spk, { entries: one }));
    expect([over.status, (await json(over)).code]).toEqual([429, 'rate_limited']);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await countOf(app.id)).toBe(ACTIVITY_WINDOWS.perSessionPerHour);
    const second = spentSession(near, app.scope);
    expect((await report(app, reportBody(app, second, { entries: one }))).status).toBe(200);
    expect(await countOf(app.id)).toBe(ACTIVITY_WINDOWS.perSessionPerHour + 1);
  });

  it('the rows budgets: a report reserves 400 rows read and 6 written for its session, its app and the env, and is settled to what D1 used', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    const before = await envRows();
    expect((await report(app, reportBody(app, spk))).status).toBe(200);
    const s1 = await sessionRows(spk);
    const a1 = await appRows(app.id);
    // A first report of the day: two new rows (3 written each); read about 10, far under the reserve.
    expect(s1.written).toBe(6);
    expect(s1.read).toBeGreaterThan(0);
    expect(s1.read).toBeLessThan(ACTIVITY_RESERVE.rowsRead);
    expect(a1).toEqual(s1);
    expect(await envRows()).toEqual({ read: before.read + s1.read, written: before.written + 6 });
    // A second adds to the rows: 2 written.
    expect((await report(app, reportBody(app, spk))).status).toBe(200);
    expect((await sessionRows(spk)).written).toBe(8);
  });

  it('per session and UTC day: 20 000 rows read; a report that would pass them is 429, its try counted in the hour, nothing else counted, nothing written', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    expect((await report(app, reportBody(app, spk))).status).toBe(200);
    const used = await sessionRows(spk);
    const sessionLimiter = limiter(env, `activity:${Buffer.from(spk).toString('hex')}`);
    await sessionLimiter.hit(READ_SESSION, undefined, ACTIVITY_WINDOWS.rowsReadPerSessionPerDay - used.read - ACTIVITY_RESERVE.rowsRead + 1);
    const hourBefore = (await sessionLimiter.count(HOUR_SESSION))['activity:session:hour'];
    const over = await report(app, reportBody(app, spk));
    expect([over.status, (await json(over)).code]).toEqual([429, 'rate_limited']);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    // The try counts in the hour (never given back); the day's events were never taken (the day windows are all or
    // none); the app's and the env's never reached.
    expect((await sessionLimiter.count(HOUR_SESSION))['activity:session:hour']).toBe((hourBefore ?? 0) + 1);
    expect((await sessionLimiter.count(EVENTS_SESSION))['activity:session:events:day']).toBe(7);
    expect(await appRows(app.id)).toEqual(used);
    expect(await countOf(app.id)).toBe(7);
    // Another session of the app still counts.
    expect((await report(app, reportBody(app, spentSession(near, app.scope)))).status).toBe(200);
  });

  it('per app and UTC day: 2 000 rows written; past them 429 for every session of the app, the session’s day windows given back (its hour kept); another app is untouched', async () => {
    const near = chain();
    const app = await seedApp();
    const other = await seedApp();
    await limiter(env, `activity-app:${app.id}`).hit(WRITTEN_APP, undefined, ACTIVITY_WINDOWS.rowsWrittenPerAppPerDay - ACTIVITY_RESERVE.rowsWritten + 1);
    const spk = spentSession(near, app.scope);
    const over = await report(app, reportBody(app, spk));
    expect([over.status, (await json(over)).code]).toEqual([429, 'rate_limited']);
    expect(await sessionRows(spk)).toEqual({ read: 0, written: 0 });
    const sessionLimiter = limiter(env, `activity:${Buffer.from(spk).toString('hex')}`);
    expect((await sessionLimiter.count(HOUR_SESSION))['activity:session:hour']).toBe(1);
    expect((await sessionLimiter.count(EVENTS_SESSION))['activity:session:events:day']).toBe(0);
    expect(await rowsOf(app.id)).toEqual([]);
    expect((await report(other, reportBody(other, spentSession(near, other.scope)))).status).toBe(200);
  });

  it('per app and UTC day: 50 000 counted events, then 429 for a report that would pass them (all or none)', async () => {
    const near = chain();
    const app = await seedApp();
    const filled = await limiter(env, `activity-app:${app.id}`).hit([{ name: 'activity:app:events:day', windowMs: 24 * HOUR, max: ACTIVITY_WINDOWS.eventsPerAppPerDay }], undefined, ACTIVITY_WINDOWS.eventsPerAppPerDay - 7);
    expect(filled.ok).toBe(true);
    // 7 fit exactly.
    expect((await report(app, reportBody(app, spentSession(near, app.scope)))).status).toBe(200);
    const over = await report(app, reportBody(app, spentSession(near, app.scope), { entries: [{ chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 1 }] }));
    expect([over.status, (await json(over)).code]).toEqual([429, 'rate_limited']);
    expect(await countOf(app.id)).toBe(7);
  });

  it('per session and UTC day: 2 000 counted events (one report’s most), then 429; another session of the app still counts', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    // 40 keys of n 50: 2 000 events, the most one report may carry, and the session's whole day.
    const kinds: [string, string][] = [['evm', 'evm_tx'], ['evm', 'eip712'], ['stellar', 'stellar_tx'], ['stellar', 'stellar_auth_entry']];
    const others: [string, string][] = [['evm', 'personal_sign'], ['evm', 'raw'], ['stellar', 'raw'], ['stellar', 'stellar_message'], ['near', 'near_tx'], ['near', 'near_message'], ['near', 'near_delegate'], ['evm', 'evm_sponsored'], ['solana', 'solana_tx'], ['solana', 'solana_message'], ['sui', 'sui_tx'], ['sui', 'sui_message']];
    const full = [
      ...kinds.flatMap(([c, k]) => (['shown', 'approved', 'rejected', 'auto'] as const).map((outcome) => ({ chain: c, kind: k, outcome, n: ACTIVITY_LIMITS.maxN }))),
      ...others.flatMap(([c, k]) => (['shown', 'approved', 'rejected'] as const).map((outcome) => ({ chain: c, kind: k, outcome, n: ACTIVITY_LIMITS.maxN }))),
    ].slice(0, ACTIVITY_LIMITS.maxEntries);
    expect(full.reduce((n, e) => n + e.n, 0)).toBe(ACTIVITY_WINDOWS.eventsPerSessionPerDay);
    expect((await report(app, reportBody(app, spk, { entries: full }))).status).toBe(200);
    const over = await report(app, reportBody(app, spk, { entries: [{ chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 1 }] }));
    expect([over.status, (await json(over)).code]).toEqual([429, 'rate_limited']);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await countOf(app.id)).toBe(ACTIVITY_WINDOWS.eventsPerSessionPerDay);
    // Still one row for the day and one for the month, its 40 keys as 12 (chain, kind) members in each.
    const stored = await env.DB.prepare('SELECT period, (SELECT count(*) FROM json_each(approvals_json)) AS n FROM app_activity_days WHERE app_id = ?1 ORDER BY period').bind(app.id).all<{ period: string; n: number }>();
    expect(stored.results.map((r) => r.n)).toEqual([12, 12]);
    expect((await report(app, reportBody(app, spentSession(near, app.scope), { entries: [{ chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 1 }] }))).status).toBe(200);
  });

  it('for the whole env: 500 000 rows read a UTC day, the last breaker; past it 429 for every app, the app’s and session’s windows given back', async () => {
    const near = chain();
    const app = await seedApp();
    const global = limiter(env, 'activity:global');
    const now = await envRows();
    await global.hit(READ_ENV, undefined, ACTIVITY_WINDOWS.rowsReadPerDay - now.read - ACTIVITY_RESERVE.rowsRead + 1);
    try {
      const spk = spentSession(near, app.scope);
      const over = await report(app, reportBody(app, spk));
      expect([over.status, (await json(over)).code]).toEqual([429, 'rate_limited']);
      expect(await rowsOf(app.id)).toEqual([]);
      expect(await appRows(app.id)).toEqual({ read: 0, written: 0 });
      expect(await sessionRows(spk)).toEqual({ read: 0, written: 0 });
      expect((await limiter(env, `activity-app:${app.id}`).count(EVENTS_APP))['activity:app:events:day']).toBe(0);
    } finally {
      await global.unhit(READ_ENV, Date.now(), ACTIVITY_WINDOWS.rowsReadPerDay);
    }
    expect((await report(app, reportBody(app, spentSession(near, app.scope)))).status).toBe(200);
  });

  it('the costliest report (40 entries onto rows holding every chain and kind) stays within its reserve, and the windows within a tenth of D1’s free tier', async () => {
    const app = await seedApp();
    const all: ActivityEntry[] = [];
    for (const c of APPROVAL_CHAINS) for (const k of ACTIVITY_KINDS) for (const o of ACTIVITY_OUTCOMES) if (activityKeyFits(c, k, o)) all.push({ chain: c, kind: k, outcome: o, n: 50 } as ActivityEntry);
    const pairs = [...new Set(all.map((e) => `${e.chain}:${e.kind}`))];
    const cost = async (entries: ActivityEntry[]) => {
      const r = await env.DB.batch(activityUpsert(env, { id: app.id, org_id: 'org_legacy' }, '2026-12-17', entries));
      return { read: r.reduce((n, x) => n + (x.meta.rows_read ?? 0), 0), written: r.reduce((n, x) => n + (x.meta.rows_written ?? 0), 0) };
    };
    // New rows: 3 written each (the row and its two index entries).
    expect((await cost(all.slice(0, 40))).written).toBe(ACTIVITY_RESERVE.rowsWritten);
    await cost(all.slice(40));
    // 40 entries spread over the pairs, onto rows that hold every one of them.
    const spread: ActivityEntry[] = [];
    for (let i = 0; spread.length < 40; i++) {
      const e = all.filter((x) => `${x.chain}:${x.kind}` === pairs[i % pairs.length])[Math.floor(i / pairs.length)];
      if (e && !spread.includes(e)) spread.push(e);
    }
    const worst = await cost(spread);
    // Measured on miniflare: 330 read (165 a statement), 2 written. Production's count is checked once by hand.
    expect(worst.read).toBeLessThanOrEqual(ACTIVITY_RESERVE.rowsRead);
    expect(worst.written).toBe(2);
    const stored = await env.DB.prepare("SELECT (SELECT count(*) FROM json_each(approvals_json)) AS n FROM app_activity_days WHERE app_id = ?1").bind(app.id).all<{ n: number }>();
    expect(stored.results.map((r) => r.n)).toEqual([pairs.length, pairs.length]);
    // The levels (D1151): a session a fifth of its app, an app a fifth of the env, the env a tenth of 5 000 000 read and
    // 100 000 written, so the env's window stays the last breaker (5 full apps reach it).
    const W = ACTIVITY_WINDOWS;
    expect(W.rowsReadPerDay).toBeLessThanOrEqual(5_000_000 / 10);
    expect(W.rowsWrittenPerDay).toBeLessThanOrEqual(100_000 / 10);
    expect(W.rowsReadPerAppPerDay * 5).toBe(W.rowsReadPerDay);
    expect(W.rowsWrittenPerAppPerDay * 5).toBe(W.rowsWrittenPerDay);
    expect([W.rowsReadPerAppPerDay, W.rowsWrittenPerAppPerDay, W.rowsReadPerSessionPerDay, W.rowsWrittenPerSessionPerDay]).toEqual([100_000, 2000, 20_000, 400]);
    // The session's hour fits two tabs at the vault's own most (20 an hour each: every 5 minutes plus hides and closes).
    expect(W.perSessionPerHour).toBe(40);
    expect(W.rowsReadPerSessionPerDay * 5).toBeLessThanOrEqual(W.rowsReadPerAppPerDay);
    expect(W.rowsWrittenPerSessionPerDay * 5).toBeLessThanOrEqual(W.rowsWrittenPerAppPerDay);
  });

  it('a session over its budget is still stopped at 40 tries an hour (a refused try is never given back the hour)', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    const sessionLimiter = limiter(env, `activity:${Buffer.from(spk).toString('hex')}`);
    await sessionLimiter.hit(READ_SESSION, undefined, ACTIVITY_WINDOWS.rowsReadPerSessionPerDay);
    const one = [{ chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 1 }];
    for (let i = 0; i < ACTIVITY_WINDOWS.perSessionPerHour; i++) {
      const r = await report(app, reportBody(app, spk, { entries: one }));
      expect([r.status, (await json(r)).error], `try ${i + 1}`).toEqual([429, 'Too many activity reports for this session today']);
    }
    expect((await sessionLimiter.count(HOUR_SESSION))['activity:session:hour']).toBe(ACTIVITY_WINDOWS.perSessionPerHour);
    const over = await report(app, reportBody(app, spk, { entries: one }));
    expect([over.status, (await json(over)).error]).toEqual([429, 'Too many activity reports for this session this hour']);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await rowsOf(app.id)).toEqual([]);
  });

  it('Durable Object calls: 7 for an accepted report, 2 for one refused by its session, 4 by its app, 6 by the env', async () => {
    const near = chain();
    let calls = 0;
    const real = env.RATE_LIMITER;
    const counting = new Proxy(real, {
      get(target, prop) {
        if (prop !== 'get') return Reflect.get(target, prop, target).bind?.(target) ?? Reflect.get(target, prop, target);
        return (id: DurableObjectId, o?: DurableObjectNamespaceGetDurableObjectOptions) => {
          const stub = target.get(id, o);
          return new Proxy(stub, {
            get(st, m) {
              const v = Reflect.get(st, m, st);
              return typeof v === 'function' ? (...args: unknown[]) => (calls++, Reflect.apply(v, st, args)) : v;
            },
          });
        };
      },
    });
    const bindings = { RATE_LIMITER: counting } as unknown as Partial<typeof env>;
    const callsFor = async (app: { key: string; id: string; scope: string }, spk = spentSession(near, app.scope)) => {
      calls = 0;
      const r = await report(app, reportBody(app, spk), hanaHeaders(app), bindings);
      return [r.status, calls];
    };
    const app = await seedApp();
    expect(await callsFor(app)).toEqual([200, 7]);
    // Refused by the session's day windows: the marker and the session's call.
    const spk = spentSession(near, app.scope);
    await limiter(env, `activity:${Buffer.from(spk).toString('hex')}`).hit(READ_SESSION, undefined, ACTIVITY_WINDOWS.rowsReadPerSessionPerDay);
    expect(await callsFor(app, spk)).toEqual([429, 2]);
    // Refused by the app's: the marker, the session's, the app's and the session's give-back.
    const full = await seedApp();
    await limiter(env, `activity-app:${full.id}`).hit(WRITTEN_APP, undefined, ACTIVITY_WINDOWS.rowsWrittenPerAppPerDay);
    expect(await callsFor(full)).toEqual([429, 4]);
    // Refused by the env's: two give-backs.
    const now = await envRows();
    await limiter(env, 'activity:global').hit(READ_ENV, undefined, ACTIVITY_WINDOWS.rowsReadPerDay - now.read);
    try {
      expect(await callsFor(await seedApp())).toEqual([429, 6]);
    } finally {
      await limiter(env, 'activity:global').unhit(READ_ENV, Date.now(), ACTIVITY_WINDOWS.rowsReadPerDay);
    }
  });

  it('a failed write keeps its whole reserve; an overage past the reserve is always counted, even past a window’s max', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    // Only the write's batch fails; the gate's own reads work.
    const db = new Proxy(env.DB, {
      get: (t, p) => (p === 'batch' ? () => Promise.reject(new Error('D1 down')) : typeof Reflect.get(t, p, t) === 'function' ? (Reflect.get(t, p, t) as (...a: unknown[]) => unknown).bind(t) : Reflect.get(t, p, t)),
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // One good report first, so the gate's app config is already at hand (its read uses a batch too).
    expect((await report(app, reportBody(app, spk))).status).toBe(200);
    const was = { s: await sessionRows(spk), a: await appRows(app.id) };
    const fr = await report(app, reportBody(app, spk), hanaHeaders(app), { DB: db } as unknown as Partial<typeof env>);
    expect([fr.status, (await json(fr)).code]).toEqual([503, 'activity_unavailable']);
    const kept = (x: { read: number; written: number }) => ({ read: x.read + ACTIVITY_RESERVE.rowsRead, written: x.written + ACTIVITY_RESERVE.rowsWritten });
    expect(await sessionRows(spk)).toEqual(kept(was.s));
    expect(await appRows(app.id)).toEqual(kept(was.a));
    // The settle the handler makes for a write that cost more than its reserve, onto a window already at its max.
    const sessionLimiter = limiter(env, `activity:${Buffer.from(spk).toString('hex')}`);
    await sessionLimiter.hit(READ_SESSION, undefined, ACTIVITY_WINDOWS.rowsReadPerSessionPerDay - (await sessionRows(spk)).read);
    await sessionLimiter.settle([{ limit: READ_SESSION[0]!, delta: 50 }], Date.now());
    expect((await sessionRows(spk)).read).toBe(ACTIVITY_WINDOWS.rowsReadPerSessionPerDay + 50);
  });

  it('a limiter that fails refuses (503) and writes nothing; a D1 write that fails is 503 with the app and a code logged, nothing else', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope);
    const idFromName = vi.spyOn(env.RATE_LIMITER, 'idFromName').mockImplementation(() => {
      throw new Error('DO down');
    });
    expect((await report(app, reportBody(app, spk))).status).toBe(503);
    idFromName.mockRestore();
    // The vault gate's per-IP flood limit: refused (429) or down (503) before anything else.
    const no = { limit: async () => ({ success: false }) } as unknown as RateLimit;
    const down = { limit: async () => Promise.reject(new Error('down')) } as unknown as RateLimit;
    expect((await report(app, reportBody(app, spk), hanaHeaders(app), { VAULT_IP_LIMIT: no })).status).toBe(429);
    expect((await report(app, reportBody(app, spk), hanaHeaders(app), { VAULT_IP_LIMIT: down })).status).toBe(503);
    expect(await rowsOf(app.id)).toEqual([]);
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((l: unknown) => void lines.push(String(l)));
    vi.spyOn(console, 'warn').mockImplementation((l: unknown) => void lines.push(String(l)));
    vi.spyOn(console, 'error').mockImplementation((l: unknown) => void lines.push(String(l)));
    const broken = { ...env, DB: { ...env.DB, prepare: (sql: string) => (sql.includes('app_activity_days') ? { bind: () => ({ run: () => Promise.reject(new Error('D1 down')) }) } : env.DB.prepare(sql)) } } as unknown as Partial<typeof env>;
    const b = reportBody(app, spk);
    const res = await report(app, b, hanaHeaders(app), broken);
    expect([res.status, (await json(res)).code]).toEqual([503, 'activity_unavailable']);
    const logged = lines.join('\n');
    expect(logged).toContain('activity_unrecorded');
    expect(logged).toContain(app.id);
    // Never the session key, the nonce, the signature or a count.
    for (const secret of [Buffer.from(spk).toString('hex'), Buffer.from(b.nonce as number[]).toString('hex'), JSON.stringify(b.sessionPublicKey), JSON.stringify(b.nonce)]) expect(logged).not.toContain(secret);
    expect(logged).not.toContain('evm_tx');
  });
});

describe('nothing personal', () => {
  /** An EVM address or a longer hex value (a hash, a Sui address): "0x" and 40 or more hex digits. */
  const HEX_ADDRESS = /0x[0-9a-fA-F]{40}/u;

  it('a row has the app, its org, the day, the chain, the kind, the outcome and a count: no session, share, user, address or web address; nor does the request log', async () => {
    const { app, near } = await vaultSetup();
    const spk = spentSession(near, app.scope, { sub: 'person-1' });
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((l: unknown) => void lines.push(String(l)));
    const b = reportBody(app, spk);
    expect((await report(app, b)).status).toBe(200);
    const stored = JSON.stringify(await rowsOf(app.id));
    for (const s of [Buffer.from(spk).toString('hex'), JSON.stringify(spk), 'person-1', ORIGIN, '@']) expect(stored).not.toContain(s);
    // No address or hash: "0x" and at least 40 hex digits (EVM addresses, 32-byte hashes, Sui addresses). Not a bare
    // "0x": the generated app id (base36) holds one by chance now and then.
    expect(stored).not.toMatch(HEX_ADDRESS);
    const logged = lines.join('\n');
    expect(logged).toContain(app.id);
    for (const s of [Buffer.from(spk).toString('hex'), JSON.stringify(spk), JSON.stringify(b.nonce), 'person-1', 'evm_tx']) expect(logged).not.toContain(s);
    expect(logged).not.toMatch(HEX_ADDRESS);
  });
});
