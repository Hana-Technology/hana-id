// The late-outcome queue of passkey relays (D972 T8, D1097; migration 0051; docs/security.md "Slots nobody settles"):
// a refusal the request never hears is still recorded. The relayer object queues every passkey relay that ended in a
// failure naming a transaction that may have run (passkey/late-queue.ts); the request's own wait takes the row when it
// hears the refusal (passkey/relay.ts `claimOnTime`); the minute's cron reads what is left from the chain and records
// it (passkey/late.ts). Covered here: a refusal after the caller hung up (nothing waits for the relay any more), one
// after the 150 s deadline ended the wait, the on-time path, the races between the two writers and between two runs,
// what is no verdict, Home, the give-up and the unreadable row, the prune, the cron's wiring, other callers left
// alone, and that no row holds a proof, token, key, `sub`, IP address or the contract's text.
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallBudget } from '../src/call-limit.ts';
import { ipKey, limiter } from '../src/handlers.ts';
import worker from '../src/index.ts';
import { addressVerdictTiming, forgetPasskeyConfig } from '../src/passkey/chain.ts';
import { LATE_CALL_BUDGET, LATE_GIVE_UP_MS, lateCallBudget, LATE_KEEP_MS, LATE_MIN_AGE_MS, pruneLatePasskeyOutcomes, settleLatePasskeyOutcomes } from '../src/passkey/late.ts';
import { queueLateOutcome } from '../src/passkey/late-queue.ts';
import { PASSKEY_IP_BLOCK_MS, PASSKEY_OPEN_APP_LEASE, PASSKEY_OPEN_IP_LEASE, PASSKEY_OPEN_LEASE_MS, PASSKEY_STATE_REFUSALS, passkeyIpBlocked, passkeyOpenLimiterKey, reservePasskeyRelay } from '../src/passkey/limits.ts';
import { claimOnTime, lateTicket, parseLateTicket, settledPasskeyRelayRecorded } from '../src/passkey/relay.ts';
import { relay } from '../src/relayer-pool.ts';
import type { RelayResult } from '../src/relayer-key.ts';
import { clearPanicCache } from '../src/panic-cache.ts';
import { clearViewCaches } from '../src/views.ts';
import { call, seedApp, startOfMinuteClock, startOfMinuteClockAhead } from './helpers.ts';
import { hanaHeaders } from './login-helpers.ts';
import { PASSKEYS_ENV, RP_ID, RP_ORIGIN, allowPasskeyLogin, es256Passkey, passkeyChain, passkeyLoginBody } from './passkey-helpers.ts';

beforeEach(async () => {
  // Each test reads its own rows only (a row left pending would take the next test's call budget).
  await env.DB.prepare('DELETE FROM passkey_late_outcomes').run();
  addressVerdictTiming.retryWaitMs = 1;
  forgetPasskeyConfig();
  clearViewCaches();
  clearPanicCache();
});
afterEach(() => vi.restoreAllMocks());

const REFUSAL = 'Invalid passkey signature';
let ipCounter = 0;
const newIp = (): string => `10.88.${Math.floor(ipCounter / 250) % 250}.${ipCounter++ % 250}`;
const requestFrom = (ip: string) => new Request('https://api.test/v1/login', { headers: { 'cf-connecting-ip': ip } });
const ipLimiter = (ip: string) => limiter(env, ipKey(requestFrom(ip)));
const open = async (appId: string, ip: string, at = Date.now()) => ({ ip: await ipLimiter(ip).leases(PASSKEY_OPEN_IP_LEASE, at), app: await limiter(env, passkeyOpenLimiterKey(appId)).leases(PASSKEY_OPEN_APP_LEASE, at) });

interface Row {
  near_tx: string;
  queued_at: number;
  relayer_pk: string | null;
  relayer_nonce: string | null;
  answered: string;
  ticket: string | null;
  state: string;
  attempts: number;
  settled_at: number | null;
}
const row = async (nearTx: string): Promise<Row | null> => env.DB.prepare('SELECT * FROM passkey_late_outcomes WHERE near_tx = ?1').bind(nearTx).first<Row>();
const allRows = async (): Promise<Row[]> => (await env.DB.prepare('SELECT * FROM passkey_late_outcomes').all<Row>()).results;
const mismatchEvents = async (appId: string) =>
  (await env.DB.prepare("SELECT detail_json FROM security_events WHERE app_id = ?1 AND kind = 'passkey_verifier_mismatch' ORDER BY detected_at, id").bind(appId).all<{ detail_json: string }>()).results.map((r) => JSON.parse(r.detail_json) as Record<string, unknown>);
/** The cron's reading a minute (and a second) after now. */
const cronLater = (ms = LATE_MIN_AGE_MS + 1_000) => settleLatePasskeyOutcomes(env, Date.now() + ms);

async function setup() {
  const app = await seedApp();
  await allowPasskeyLogin(app.id);
  const near = passkeyChain(app.scope);
  const target = { id: app.id, org_id: 'org_legacy', scope_id: app.scope };
  return { app, near, target };
}

/** A passkey relay as the handlers start it (a slot, its deadline and the ticket), with nobody waiting for its answer: the caller hung up and `waitUntil`'s allowance ran out. */
async function unheardRelay(appRef: { id: string; org_id: string | null; scope_id: string } | null, slotAppId: string, ip: string, o: { notAfterMs?: number; requestId?: string; endpoint?: string } = {}) {
  const requestId = o.requestId ?? `req_${crypto.randomUUID()}`;
  const slot = await reservePasskeyRelay(env, requestFrom(ip), { id: slotAppId }, requestId);
  if (!slot.ok) throw new Error(`no slot: ${slot.limit}`);
  const judge = { proof: { rpId: RP_ID, origin: RP_ORIGIN }, pairWasInForce: true };
  const at = { requestId, endpoint: o.endpoint ?? '/v1/login' };
  const ticket = lateTicket(slot, appRef, judge, at);
  const relayed = relay(env, 'session', { method: 'create_session_and_derive', args: { session_public_key: [Math.floor(Math.random() * 1e9)] } }, requestId, undefined, { notAfterMs: o.notAfterMs ?? slot.notAfterMs, late: ticket });
  return { slot, judge, at, ticket, relayed, requestId };
}

describe('a refusal nobody heard: the caller hung up and waitUntil’s allowance ran out', () => {
  it('the relayer queues it before it answers; the cron records it a minute on, once, as the request would have (the event says late, the address is counted and keeps its slot for an hour; the app’s slot ends with its lease)', async () => {
    await startOfMinuteClock();
    const { app, near, target } = await setup();
    near.refuseWith = REFUSAL;
    const ip = newIp();
    const { relayed } = await unheardRelay(target, app.id, ip);
    const res = (await relayed) as Extract<RelayResult, { ok: false }>;
    expect([res.ok, res.code]).toEqual([false, 'contract_rejected']);
    const queued = await row(res.nearTx!);
    expect(queued).toMatchObject({ state: 'pending', answered: 'contract_rejected', relayer_pk: res.relayerPk, relayer_nonce: res.relayerNonce, attempts: 0, settled_at: null });
    // Nobody settled anything: both slots are still open, nothing is recorded.
    expect(await open(app.id, ip)).toEqual({ ip: 1, app: 1 });
    expect(await mismatchEvents(app.id)).toEqual([]);
    // Younger than a minute: the cron leaves it to the request's own wait.
    expect(await settleLatePasskeyOutcomes(env, Date.now())).toMatchObject({ read: 0 });
    expect(await cronLater()).toEqual({ read: 1, recorded: 1, noVerdict: 0, waiting: 0, gaveUp: 0, unreadable: 0, deferred: 0 });
    expect(await mismatchEvents(app.id)).toEqual([{ nearTx: res.nearTx, overThreshold: false, threshold: 5, stopped: false, late: true }]);
    expect(await row(res.nearTx!)).toMatchObject({ state: 'recorded', settled_at: expect.any(Number) });
    // The cron gives nothing back: the app's slot ends with its own lease, the address's is held for the hour.
    expect(await open(app.id, ip)).toEqual({ ip: 1, app: 1 });
    expect(await open(app.id, ip, Date.now() + PASSKEY_OPEN_LEASE_MS + 1_000)).toEqual({ ip: 1, app: 0 });
    expect(await ipLimiter(ip).leases(PASSKEY_OPEN_IP_LEASE, Date.now() + PASSKEY_IP_BLOCK_MS - 5_000)).toBe(1);
    expect(await ipLimiter(ip).leases(PASSKEY_OPEN_IP_LEASE, Date.now() + PASSKEY_IP_BLOCK_MS + 5_000)).toBe(0);
    // A second run finds nothing: recorded once.
    expect(await cronLater()).toMatchObject({ read: 0 });
    expect(await mismatchEvents(app.id)).toHaveLength(1);
  });

  it('three of them from one address block it, as three heard ones do', async () => {
    await startOfMinuteClock();
    const { app, near, target } = await setup();
    near.refuseWith = REFUSAL;
    const ip = newIp();
    for (let i = 0; i < 3; i++) await (await unheardRelay(target, app.id, ip)).relayed;
    expect(await passkeyIpBlocked(env, requestFrom(ip), Date.now())).toBe(false);
    // The call budget takes three records a run here (one RPC endpoint: a read and a record's five limiter calls each).
    expect(await cronLater()).toMatchObject({ read: 3, recorded: 3, deferred: 0 });
    expect(await passkeyIpBlocked(env, requestFrom(ip), Date.now())).toBe(true);
    expect(await mismatchEvents(app.id)).toHaveLength(3);
  });

  it('a refusal that is no verdict on the proof (the contract refused for a reason of its own): nothing recorded, nothing given back (both slots end with their lease)', async () => {
    await startOfMinuteClock();
    const { app, near, target } = await setup();
    near.refuseWith = 'Session expiry must be within 7 days';
    const ip = newIp();
    const res = await (await unheardRelay(target, app.id, ip)).relayed;
    expect(await open(app.id, ip)).toEqual({ ip: 1, app: 1 });
    expect(await cronLater()).toMatchObject({ read: 1, recorded: 0, noVerdict: 1 });
    expect(await row(res.nearTx!)).toMatchObject({ state: 'no_verdict' });
    expect(await open(app.id, ip)).toEqual({ ip: 1, app: 1 });
    expect(await open(app.id, ip, Date.now() + PASSKEY_OPEN_LEASE_MS + 1_000)).toEqual({ ip: 0, app: 0 });
    expect(await mismatchEvents(app.id)).toEqual([]);
  });

  it('Passport Home (no app): a late mismatch is the alarm line, with late, and keeps the address’s slot; no event is written', async () => {
    await startOfMinuteClock();
    const { app, near } = await setup();
    near.refuseWith = REFUSAL;
    const ip = newIp();
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const slotApp = `home-login:${app.scope}:abc`;
    const { relayed, requestId } = await unheardRelay(null, slotApp, ip, { endpoint: '/v1/home/login' });
    const res = await relayed;
    expect(await cronLater()).toMatchObject({ read: 1, recorded: 1 });
    const alarm = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === 'passkey_verifier_mismatch');
    expect(alarm).toEqual([expect.objectContaining({ requestId, endpoint: '/v1/home/login', nearTx: res.nearTx, late: true })]);
    expect(await open(slotApp, ip, Date.now() + PASSKEY_OPEN_LEASE_MS + 1_000)).toEqual({ ip: 1, app: 0 });
    expect(await mismatchEvents(app.id)).toEqual([]);
  });
});

describe('the 150 s deadline ended the wait after the send', () => {
  it('the answer was "timeout" with the transaction; the cron waits while the transaction is unknown, then records the refusal it landed with', { retry: 0 }, async () => {
    await startOfMinuteClock();
    const { app, near, target } = await setup();
    near.refuseWith = REFUSAL;
    const ip = newIp();
    let land!: () => void;
    const landed = new Promise<void>((r) => (land = r));
    near.onSendTx = async () => {
      await landed;
      return undefined;
    };
    const { relayed } = await unheardRelay(target, app.id, ip, { notAfterMs: Date.now() + 1_500 });
    const res = (await relayed) as Extract<RelayResult, { ok: false }>;
    expect([res.code, typeof res.nearTx]).toEqual(['timeout', 'string']);
    expect(await row(res.nearTx!)).toMatchObject({ state: 'pending', answered: 'timeout' });
    // The request's wait heard "timeout" and settled the slot as no verdict (here: the settle a wait does).
    // The transaction is not known yet: the row waits.
    expect(await cronLater()).toMatchObject({ read: 1, waiting: 1, recorded: 0 });
    expect(await row(res.nearTx!)).toMatchObject({ state: 'pending', attempts: 1 });
    land();
    await vi.waitFor(() => expect(near.sent).toHaveLength(1));
    expect(await cronLater()).toMatchObject({ read: 1, recorded: 1 });
    expect(await mismatchEvents(app.id)).toEqual([expect.objectContaining({ nearTx: res.nearTx, late: true })]);
    expect(await open(app.id, ip, Date.now() + PASSKEY_OPEN_LEASE_MS + 1_000)).toEqual({ ip: 1, app: 0 });
  });

  it('heard through the request’s wait: "no verdict" at the deadline, then the cron records the late refusal and takes the address’s slot for the hour from then', { retry: 0 }, async () => {
    await startOfMinuteClock();
    const { app, near, target } = await setup();
    near.refuseWith = REFUSAL;
    const ip = newIp();
    let land!: () => void;
    const landed = new Promise<void>((r) => (land = r));
    near.onSendTx = async () => {
      await landed;
      return undefined;
    };
    const { relayed, slot, judge, at } = await unheardRelay(target, app.id, ip, { notAfterMs: Date.now() + 1_500 });
    const heard = await settledPasskeyRelayRecorded(env, requestFrom(ip), undefined, relayed, { slot, app: target, ...judge, ...at });
    expect(heard.ok ? 'ok' : heard.code).toBe('timeout');
    expect(await open(app.id, ip)).toEqual({ ip: 0, app: 0 });
    expect(await mismatchEvents(app.id)).toEqual([]);
    land();
    await vi.waitFor(() => expect(near.sent).toHaveLength(1));
    expect(await cronLater()).toMatchObject({ read: 1, recorded: 1 });
    expect(await mismatchEvents(app.id)).toHaveLength(1);
    expect(await open(app.id, ip)).toEqual({ ip: 1, app: 0 });
  });

  it('a transaction still unknown 24 h after its write is given up, logged', async () => {
    await startOfMinuteClock();
    const { target } = await setup();
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const ticket = JSON.stringify({ v: 1, lease: { id: 'l1', ipLimiter: 'a'.repeat(64), slotLimiter: 'b'.repeat(64) }, app: target, requestId: 'req_old', endpoint: '/v1/login', rpId: RP_ID, origin: RP_ORIGIN, pairWasInForce: true });
    const t0 = Date.now();
    await env.DB.prepare("INSERT INTO passkey_late_outcomes (near_tx, queued_at, answered, ticket) VALUES ('tx_never_seen', ?1, 'timeout', ?2)").bind(t0 - LATE_GIVE_UP_MS - 1_000, ticket).run();
    expect(await settleLatePasskeyOutcomes(env, t0)).toMatchObject({ read: 1, gaveUp: 1 });
    expect(await row('tx_never_seen')).toMatchObject({ state: 'gave_up' });
    expect(lines.some((l) => l.includes('"passkey_late_outcome_unread"') && l.includes('"req_old"'))).toBe(true);
  });
});

describe('the cron’s calls and the slot’s hold (the security review of PR 453)', () => {
  const insertUnknown = async (n: number, o: { nonce?: string; pk?: string } = {}) => {
    const ticket = JSON.stringify({ v: 1, lease: { id: 'l1', ipLimiter: 'a'.repeat(64), slotLimiter: 'b'.repeat(64) }, app: null, requestId: 'req_b', endpoint: '/v1/login', rpId: RP_ID, origin: RP_ORIGIN, pairWasInForce: true });
    const tag = crypto.randomUUID().slice(0, 8);
    for (let i = 0; i < n; i++)
      await env.DB.prepare("INSERT INTO passkey_late_outcomes (near_tx, queued_at, relayer_pk, relayer_nonce, answered, ticket) VALUES (?1, ?2, ?3, ?4, 'timeout', ?5)")
        .bind(`tx_unknown_${tag}_${i}`, Date.now() - LATE_MIN_AGE_MS - 1_000, o.pk ?? 'ed25519:unknownkey', o.nonce ?? '999999999999', ticket)
        .run();
    return Array.from({ length: n }, (_, i) => `tx_unknown_${tag}_${i}`);
  };
  const clear = () => env.DB.prepare("DELETE FROM passkey_late_outcomes WHERE near_tx LIKE 'tx_unknown_%'").run();

  it('one read of each transaction a run (no polling), and at most LATE_CALL_BUDGET calls a run: the rows that don’t fit wait, untouched', async () => {
    const { near } = await setup();
    await clear();
    const txs = await insertUnknown(10);
    const calls = near.rpcMethods.length;
    const r = await settleLatePasskeyOutcomes(env, Date.now());
    const made = near.rpcMethods.slice(calls);
    expect(made.length).toBeLessThanOrEqual(LATE_CALL_BUDGET);
    // Each row read takes one `tx` and one access key read (the dropped check): 10 rows fit in 20 calls.
    expect(made.filter((m) => m === 'tx')).toHaveLength(10);
    expect(r).toMatchObject({ read: 10, waiting: 10, deferred: 0 });
    expect((await Promise.all(txs.map(row))).every((x) => x!.attempts === 1)).toBe(true);
    await clear();
    // With three endpoints a read may take three calls (failover): a row starts only when that worst case fits, but only
    // the fetches sent are charged (near/rpc.ts callOne, D1141), so 8 rows fit here and the other 2 wait untouched.
    const THREE = { ...env, NEAR_RPC_FALLBACKS: JSON.stringify([`${env.NEAR_RPC}/b`, `${env.NEAR_RPC}/c`]) } as typeof env;
    const more = await insertUnknown(10);
    const before3 = near.rpcMethods.length;
    const r3 = await settleLatePasskeyOutcomes(THREE, Date.now());
    expect(near.rpcMethods.length - before3).toBeLessThanOrEqual(LATE_CALL_BUDGET);
    expect(r3).toMatchObject({ read: 10, deferred: 2, waiting: 8 });
    const left = await Promise.all(more.map(row));
    expect(left.filter((x) => x!.attempts === 0)).toHaveLength(2);
    expect(left.every((x) => x!.state === 'pending')).toBe(true);
    // The next run takes those that waited first (fewest attempts).
    await settleLatePasskeyOutcomes(THREE, Date.now());
    expect((await Promise.all(more.map(row))).filter((x) => x!.attempts === 0)).toHaveLength(0);
    void txs;
    await clear();
  });

  it('a share is charged per fetch sent (near/rpc.ts callOne, PR 507’s review), never more than it holds', async () => {
    const { near } = await setup();
    await clear();
    await insertUnknown(1);
    const THREE = { ...env, NEAR_RPC_FALLBACKS: JSON.stringify([`${env.NEAR_RPC}/b`, `${env.NEAR_RPC}/c`]) } as typeof env;
    const share = new CallBudget(lateCallBudget(3));
    const calls = near.rpcMethods.length;
    await settleLatePasskeyOutcomes(THREE, Date.now(), share);
    // The `tx` read and the dropped check, one fetch each with a healthy first endpoint: two charged, not 2 × 3.
    expect(near.rpcMethods.length - calls).toBe(2);
    expect(share.used).toBe(2);
    // A share with no room: nothing sent, the row waits untouched.
    await clear();
    const [tx] = await insertUnknown(1);
    const none = new CallBudget(0);
    const before = near.rpcMethods.length;
    expect(await settleLatePasskeyOutcomes(THREE, Date.now(), none)).toMatchObject({ deferred: 1 });
    expect(near.rpcMethods.length).toBe(before);
    expect(await row(tx!)).toMatchObject({ attempts: 0 });
    await clear();
  });

  it('with four RPC endpoints (sandbox-dev) a late address refusal fits whole as a run’s first row; five of them are recorded one a run, none starved, each run within its budget', async () => {
    await startOfMinuteClock();
    const { app, near, target } = await setup();
    const FOUR = { ...env, NEAR_RPC_FALLBACKS: JSON.stringify([`${env.NEAR_RPC}/b`, `${env.NEAR_RPC}/c`, `${env.NEAR_RPC}/d`]) } as typeof env;
    expect(lateCallBudget(4)).toBe(21);
    near.refuseWith = PASSKEY_STATE_REFUSALS[0]!;
    const txs: string[] = [];
    for (let i = 0; i < 5; i++) txs.push((await (await unheardRelay(target, app.id, newIp())).relayed).nearTx!);
    for (let run = 1; run <= 5; run++) {
      const calls = near.rpcMethods.length;
      expect(await settleLatePasskeyOutcomes(FOUR, Date.now() + LATE_MIN_AGE_MS + 1_000)).toMatchObject({ recorded: 1, deferred: 5 - run });
      expect(near.rpcMethods.length - calls).toBeLessThanOrEqual(lateCallBudget(4));
    }
    expect((await Promise.all(txs.map(row))).map((r) => r!.state)).toEqual(Array(5).fill('recorded'));
    expect(await mismatchEvents(app.id)).toHaveLength(5);
  });

  it('a row stopped at the judge goes first next run; past 24 h a settled refusal is never given up for the budget alone', async () => {
    await startOfMinuteClock();
    const { near, target, app } = await setup();
    near.refuseWith = PASSKEY_STATE_REFUSALS[0]!;
    const first = (await (await unheardRelay(target, app.id, newIp())).relayed).nearTx!;
    const second = (await (await unheardRelay(target, app.id, newIp())).relayed).nearTx!;
    // One endpoint: 20 calls, a row's read 1, its judge and record 14, so the second row is read but not judged.
    expect(await settleLatePasskeyOutcomes(env, Date.now() + LATE_MIN_AGE_MS + 1_000)).toMatchObject({ recorded: 1, deferred: 1 });
    expect(await row(first)).toMatchObject({ state: 'recorded' });
    expect(await row(second)).toMatchObject({ state: 'pending', attempts: 1, judge_next: 1 });
    expect(await settleLatePasskeyOutcomes(env, Date.now() + LATE_MIN_AGE_MS + 1_000)).toMatchObject({ recorded: 1 });

    const third = (await (await unheardRelay(target, app.id, newIp())).relayed).nearTx!;
    const fourth = (await (await unheardRelay(target, app.id, newIp())).relayed).nearTx!;
    const pastDeadline = Date.now() + LATE_GIVE_UP_MS + 1_000;
    expect(await settleLatePasskeyOutcomes(env, pastDeadline)).toMatchObject({ recorded: 1, gaveUp: 0, deferred: 1 });
    expect(await settleLatePasskeyOutcomes(env, pastDeadline)).toMatchObject({ recorded: 1, gaveUp: 0 });
    expect([(await row(third))!.state, (await row(fourth))!.state]).toEqual(['recorded', 'recorded']);
  });

  it('the order: the oldest refusal waiting for its judge first, then rows past 24 h, then fewest reads; an address refusal queued with an older unknown transaction is recorded, not given up', async () => {
    await startOfMinuteClock();
    const { app, near, target } = await setup();
    const FOUR = { ...env, NEAR_RPC_FALLBACKS: JSON.stringify([`${env.NEAR_RPC}/b`, `${env.NEAR_RPC}/c`, `${env.NEAR_RPC}/d`]) } as typeof env;
    // The unknown row is older: with only (attempts, queued_at) it would be read first every run (8 of 21) and
    // leave too little to judge the refusal, until the refusal's 24 h ran out.
    const stuck = await insertUnknown(1);
    await env.DB.prepare("UPDATE passkey_late_outcomes SET queued_at = queued_at - 600000 WHERE near_tx LIKE 'tx_unknown_%'").run();
    near.refuseWith = PASSKEY_STATE_REFUSALS[0]!;
    const older = (await (await unheardRelay(target, app.id, newIp())).relayed).nearTx!;
    const newer = (await (await unheardRelay(target, app.id, newIp())).relayed).nearTx!;
    await env.DB.prepare('UPDATE passkey_late_outcomes SET queued_at = queued_at - 1000 WHERE near_tx = ?1').bind(older).run();
    const later = Date.now() + LATE_MIN_AGE_MS + 1_000;
    // Run 1: the unknown row is admitted at its worst case (8 of 21) but charged only its fetches (D1141: callOne), so
    // the older refusal is read and judged whole in the same run; the newer one waits for its judge.
    expect(await settleLatePasskeyOutcomes(FOUR, later)).toMatchObject({ recorded: 1 });
    expect(await row(older)).toMatchObject({ state: 'recorded' });
    expect(await row(newer)).toMatchObject({ state: 'pending' });
    // Run 2: the newer refusal, ahead of the unknown row.
    expect(await settleLatePasskeyOutcomes(FOUR, later)).toMatchObject({ recorded: 1 });
    expect(await row(newer)).toMatchObject({ state: 'recorded' });
    expect(await mismatchEvents(app.id)).toHaveLength(2);
    // Past 24 h the unknown row is read once more and given up (still unknown); the fresh one waits on.
    const fresh = (await insertUnknown(1))[0]!;
    // (The fresh row is a minute old: 2 minutes short of its 24 h in that run.)
    expect(await settleLatePasskeyOutcomes(FOUR, Date.now() + LATE_GIVE_UP_MS - 120_000)).toMatchObject({ gaveUp: 1 });
    expect(await row(stuck[0]!)).toMatchObject({ state: 'gave_up' });
    expect(await row(fresh)).toMatchObject({ state: 'pending' });
    await clear();
  });

  it('an outcome the node reports before EXECUTED_OPTIMISTIC is not judged yet: it waits for the next run, as the request’s read would have', async () => {
    await startOfMinuteClock();
    const { app, near, target } = await setup();
    near.refuseWith = REFUSAL;
    const res = await (await unheardRelay(target, app.id, newIp())).relayed;
    const later = Date.now() + LATE_MIN_AGE_MS + 1_000;
    const answer = (near as unknown as { outcomes: Map<string, Record<string, unknown>> }).outcomes.get(res.nearTx!)!;
    near.txOverride.set(res.nearTx!, { ...answer, final_execution_status: 'INCLUDED' });
    expect(await settleLatePasskeyOutcomes(env, later)).toMatchObject({ waiting: 1, recorded: 0 });
    expect(await row(res.nearTx!)).toMatchObject({ state: 'pending', attempts: 1 });
    near.txOverride.delete(res.nearTx!);
    expect(await settleLatePasskeyOutcomes(env, later)).toMatchObject({ recorded: 1 });
  });

  it('an outcome without final_execution_status (a provider that leaves it out) is judged on the settled check alone', async () => {
    await startOfMinuteClock();
    const { app, near, target } = await setup();
    near.refuseWith = REFUSAL;
    const res = await (await unheardRelay(target, app.id, newIp())).relayed;
    const answer = { ...(near as unknown as { outcomes: Map<string, Record<string, unknown>> }).outcomes.get(res.nearTx!)! };
    delete answer.final_execution_status;
    near.txOverride.set(res.nearTx!, answer);
    expect(await settleLatePasskeyOutcomes(env, Date.now() + LATE_MIN_AGE_MS + 1_000)).toMatchObject({ recorded: 1 });
    near.txOverride.delete(res.nearTx!);
  });

  it('the read asks the node what it has now (wait_until NONE); a transaction it knows but has not settled starts the dropped count again', async () => {
    const { near } = await setup();
    await clear();
    const pk = 'ed25519:knownkey';
    near.akNonce.set(pk, 500n);
    const [tx] = await insertUnknown(1, { pk, nonce: '400' });
    const reads = near.waitUntil.length;
    await settleLatePasskeyOutcomes(env, Date.now());
    expect(near.waitUntil.slice(reads)).toEqual([{ method: 'tx', waitUntil: 'NONE' }]);
    expect(await row(tx!)).toMatchObject({ dropped_seen: 1 });
    near.txOverride.set(tx!, { final_execution_status: 'INCLUDED' });
    expect(await settleLatePasskeyOutcomes(env, Date.now())).toMatchObject({ waiting: 1 });
    expect(await row(tx!)).toMatchObject({ state: 'pending', dropped_seen: 0, attempts: 2 });
    near.txOverride.delete(tx!);
    await clear();
  });

  it('a transaction unknown with the key’s nonce past it is dropped only after two runs: no verdict, logged', async () => {
    const { near } = await setup();
    await clear();
    const lines: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const pk = 'ed25519:droppedkey';
    near.akNonce.set(pk, 500n);
    const [tx] = await insertUnknown(1, { pk, nonce: '400' });
    expect(await settleLatePasskeyOutcomes(env, Date.now())).toMatchObject({ waiting: 1, noVerdict: 0 });
    expect(await row(tx!)).toMatchObject({ state: 'pending', dropped_seen: 1 });
    expect(await settleLatePasskeyOutcomes(env, Date.now())).toMatchObject({ noVerdict: 1 });
    expect(await row(tx!)).toMatchObject({ state: 'no_verdict' });
    expect(lines.some((l) => l.includes('"passkey_late_outcome_dropped"') && l.includes(tx!))).toBe(true);
    await clear();
  });

  it('a hold the request already placed is never lifted: a later no-verdict, or a second look that could not read the list, leaves it; an unreadable look waits for the next run instead of being filed', async () => {
    await startOfMinuteClock();
    const { app, near, target } = await setup();
    const TWO = { ...env, NEAR_RPC_FALLBACKS: JSON.stringify([`${env.NEAR_RPC}/second`]) } as typeof env;
    for (const refusal of ['Session expiry must be within 7 days', PASSKEY_STATE_REFUSALS[0]!]) {
      near.refuseWith = refusal;
      const ip = newIp();
      const { relayed, slot } = await unheardRelay(target, app.id, ip);
      const res = await relayed;
      // The request judged a mismatch and held the address's slot for the hour, then died before its claim.
      await slot.settle(true);
      const held = () => ipLimiter(ip).leases(PASSKEY_OPEN_IP_LEASE, Date.now() + PASSKEY_IP_BLOCK_MS / 2);
      expect(await held()).toBe(1);
      const config = near.views.get_passkey_config!;
      near.views.get_passkey_config = () => {
        throw new Error('provider down');
      };
      const first = await settleLatePasskeyOutcomes(TWO, Date.now() + LATE_MIN_AGE_MS + 1_000);
      near.views.get_passkey_config = config;
      if (refusal === PASSKEY_STATE_REFUSALS[0]) {
        expect(first).toMatchObject({ waiting: 1, recorded: 0, noVerdict: 0 });
        expect(await row(res.nearTx!)).toMatchObject({ state: 'pending', attempts: 1 });
        expect(await held()).toBe(1);
        // Readable again: the pair is in force on both providers, so it is a mismatch after all.
        expect(await settleLatePasskeyOutcomes(TWO, Date.now() + LATE_MIN_AGE_MS + 1_000)).toMatchObject({ recorded: 1 });
        expect(await mismatchEvents(app.id)).toEqual([expect.objectContaining({ nearTx: res.nearTx, late: true })]);
      } else {
        expect(first).toMatchObject({ noVerdict: 1 });
      }
      expect(await held()).toBe(1);
    }
  });
});

describe('the request heard it in time', () => {
  it('through POST /v1/login: the relayer’s row is taken (`on_time`) and the refusal recorded once, without late; the cron then has nothing to do', async () => {
    await startOfMinuteClock();
    const { app, near } = await setup();
    near.refuseWith = REFUSAL;
    const res = await call('/v1/login', { headers: { ...hanaHeaders(app), 'cf-connecting-ip': newIp() }, body: await passkeyLoginBody(es256Passkey(), app.scope), env: PASSKEYS_ENV });
    const out = (await res.json()) as { code: string; nearTx: string };
    expect([res.status, out.code]).toEqual([422, 'contract_rejected']);
    expect(await row(out.nearTx)).toMatchObject({ state: 'on_time', answered: 'contract_rejected', ticket: expect.any(String) });
    expect(await mismatchEvents(app.id)).toEqual([{ nearTx: out.nearTx, overThreshold: false, threshold: 5, stopped: false }]);
    expect(await cronLater()).toMatchObject({ read: 0 });
    expect(await mismatchEvents(app.id)).toHaveLength(1);
  });

  it('a successful passkey sign-in queues nothing', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const app = await seedApp();
    await allowPasskeyLogin(app.id);
    passkeyChain(app.scope, [known]);
    const before = (await allRows()).length;
    const res = await call('/v1/login', { headers: { ...hanaHeaders(app), 'cf-connecting-ip': newIp() }, body: await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), env: PASSKEYS_ENV });
    expect(res.status).toBe(200);
    expect(await allRows()).toHaveLength(before);
  });
});

describe('races: one record per refusal', { retry: 0 }, () => {
  it('the relayer’s write landing after the request’s claim changes nothing (the row stays `on_time`)', async () => {
    const result: RelayResult = { ok: false, status: 422, code: 'contract_rejected', error: 'x', nearTx: 'tx_race_a', relayerPk: 'ed25519:k', relayerNonce: '7' };
    expect(await claimOnTime(env, 'tx_race_a', 'contract_rejected')).toBe(true);
    await queueLateOutcome(env, '{"v":1}', result, { pool: 'session', keyIndex: 0 });
    expect(await row('tx_race_a')).toMatchObject({ state: 'on_time', relayer_pk: null, ticket: null });
    // Claimed twice: the second is not this wait's.
    expect(await claimOnTime(env, 'tx_race_a', 'contract_rejected')).toBe(false);
  });

  it('the cron taking the row first: the request’s wait that hears the refusal afterwards records nothing more', async () => {
    await startOfMinuteClock();
    const { app, near, target } = await setup();
    near.refuseWith = REFUSAL;
    const ip = newIp();
    const { relayed, slot, judge, at } = await unheardRelay(target, app.id, ip);
    const res = await relayed;
    expect(await cronLater()).toMatchObject({ recorded: 1 });
    // The wait comes back to life with the same answer (a stalled isolate): it settles, judges, and loses the claim.
    const heard = await settledPasskeyRelayRecorded(env, requestFrom(ip), undefined, Promise.resolve(res), { slot, app: target, ...judge, ...at });
    expect(heard).toEqual(res);
    expect(await mismatchEvents(app.id)).toHaveLength(1);
    // Its settle agreed with the cron's: the address keeps its slot for the hour.
    expect(await open(app.id, ip)).toEqual({ ip: 1, app: 0 });
  });

  it('two runs of the cron at once: one records it', async () => {
    await startOfMinuteClock();
    const { app, near, target } = await setup();
    near.refuseWith = REFUSAL;
    await (await unheardRelay(target, app.id, newIp())).relayed;
    const [a, b] = await Promise.all([cronLater(), cronLater()]);
    expect((a as { recorded: number }).recorded + (b as { recorded: number }).recorded).toBe(1);
    expect(await mismatchEvents(app.id)).toHaveLength(1);
  });

  it('when D1 can’t take the claim, the request records it itself (stricter, never laxer) and says so', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const broken = { DB: { prepare: () => ({ bind: () => ({ run: () => Promise.reject(new Error('D1 down')) }) }) } } as unknown as Pick<typeof env, 'DB'>;
    expect(await claimOnTime(broken, 'tx_d1_down', 'contract_rejected', 'req_x')).toBe(true);
    expect(lines.some((l) => l.includes('"passkey_late_claim_failed"'))).toBe(true);
  });
});

describe('what is stored, and who writes it', () => {
  it('no row holds the proof, the session key, a token, the IP address, a `sub` or the contract’s text; the ticket names only the app, the request, the public pair and the limiter objects’ ids', async () => {
    await startOfMinuteClock();
    const { app, near } = await setup();
    const SECRET_REFUSAL = 'Invalid passkey signature (echo: SECRET-ARG-123)';
    near.refuseWith = SECRET_REFUSAL;
    const ip = newIp();
    const body = await passkeyLoginBody(es256Passkey(), app.scope);
    const res = await call('/v1/login', { headers: { ...hanaHeaders(app), 'cf-connecting-ip': ip }, body, env: PASSKEYS_ENV });
    const out = (await res.json()) as { nearTx: string };
    const unheard = await (await unheardRelay({ id: app.id, org_id: 'org_legacy', scope_id: app.scope }, app.id, ip)).relayed;
    const rows = [await row(out.nearTx), await row(unheard.nearTx!)];
    for (const r of rows) {
      expect(r).not.toBeNull();
      const text = JSON.stringify(r);
      for (const forbidden of [body.jwt as string, JSON.stringify(body.sessionPublicKey), (body.sessionPublicKey as number[]).join(','), body.signature as string, ip, 'SECRET-ARG-123', 'passkey:', 'Invalid passkey']) expect(text, forbidden).not.toContain(forbidden);
      const ticket = parseLateTicket(r!.ticket);
      expect(ticket).not.toBeNull();
      expect(Object.keys(JSON.parse(r!.ticket!) as object).sort()).toEqual(['app', 'endpoint', 'lease', 'origin', 'pairWasInForce', 'requestId', 'rpId', 'v']);
      expect(ticket!.lease.ipLimiter).toBe(ipLimiter(ip).id.toString());
      expect(ticket!.app).toEqual({ id: app.id, org_id: 'org_legacy', scope_id: app.scope });
      expect([ticket!.rpId, ticket!.origin]).toEqual([RP_ID, RP_ORIGIN]);
    }
  });

  it('only a passkey relay queues: a relay without a ticket, or a ticket without a deadline, writes nothing; a failure that never ran writes nothing', async () => {
    await startOfMinuteClock();
    const { near } = await setup();
    near.refuseWith = REFUSAL;
    const args = () => ({ session_public_key: [Math.floor(Math.random() * 1e9)] });
    const plain = await relay(env, 'session', { method: 'create_session_and_derive', args: args() }, 'req_plain');
    const noDeadline = await relay(env, 'session', { method: 'create_session_and_derive', args: args() }, 'req_nodeadline', undefined, { late: '{"v":1}' });
    expect([plain.ok, noDeadline.ok]).toEqual([false, false]);
    expect(await row(plain.nearTx!)).toBeNull();
    expect(await row(noDeadline.nearTx!)).toBeNull();
    for (const code of ['near_rejected', 'relayer_busy']) {
      await queueLateOutcome(env, '{"v":1}', { ok: false, status: 502, code, error: 'x', nearTx: `tx_${code}` }, { pool: 'session', keyIndex: 0 });
      expect(await row(`tx_${code}`)).toBeNull();
    }
    await queueLateOutcome(env, '{"v":1}', { ok: false, status: 504, code: 'timeout', error: 'x', notSent: true }, { pool: 'session', keyIndex: 0 });
    await queueLateOutcome(env, '{"v":1}', { ok: true, result: null, nearTx: 'tx_ok' }, { pool: 'session', keyIndex: 0 });
    expect(await row('tx_ok')).toBeNull();
  });

  it('a ticket the API did not write is never acted on: the row is marked unreadable, logged', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const t0 = Date.now();
    await env.DB.prepare("INSERT INTO passkey_late_outcomes (near_tx, queued_at, answered, ticket) VALUES ('tx_bad_ticket', ?1, 'contract_rejected', '{\"v\":2}')").bind(t0 - LATE_MIN_AGE_MS - 1).run();
    expect(await settleLatePasskeyOutcomes(env, t0)).toMatchObject({ unreadable: 1 });
    expect(await row('tx_bad_ticket')).toMatchObject({ state: 'unreadable' });
    expect(lines.some((l) => l.includes('"passkey_late_outcome_unreadable"'))).toBe(true);
    expect(parseLateTicket('not json')).toBeNull();
    expect(parseLateTicket(JSON.stringify({ v: 1, lease: { id: 'l', ipLimiter: 'not-an-id', slotLimiter: 'b'.repeat(64) }, app: null, requestId: 'r', endpoint: '/e', rpId: 'a', origin: 'b', pairWasInForce: true }))).toBeNull();
  });

  it('rows are deleted 7 days after they were queued, whatever their state; pending ones pruned are counted in an error line', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...x: unknown[]) => void lines.push(x.map(String).join(' ')));
    const t0 = Date.now();
    await env.DB.prepare("INSERT INTO passkey_late_outcomes (near_tx, queued_at, answered, state) VALUES ('tx_old', ?1, 'timeout', 'recorded'), ('tx_young', ?2, 'timeout', 'pending')").bind(t0 - LATE_KEEP_MS - 1, t0 - LATE_KEEP_MS + 60_000).run();
    expect(await pruneLatePasskeyOutcomes(env, t0)).toBe(1);
    expect(lines.some((l) => l.includes('passkey_late_pruned_unrecorded'))).toBe(false);
    expect(await row('tx_old')).toBeNull();
    await env.DB.prepare("INSERT INTO passkey_late_outcomes (near_tx, queued_at, answered, state) VALUES ('tx_old_p1', ?1, 'timeout', 'pending'), ('tx_old_p2', ?1, 'timeout', 'pending'), ('tx_old_g', ?1, 'timeout', 'gave_up')").bind(t0 - LATE_KEEP_MS - 1).run();
    expect(await pruneLatePasskeyOutcomes(env, t0)).toBe(3);
    const pruned = lines.filter((l) => l.includes('"passkey_late_pruned_unrecorded"'));
    expect(pruned).toHaveLength(1);
    expect(pruned[0]).toContain('"pruned":2');
    expect(await row('tx_young')).not.toBeNull();
    await env.DB.prepare("DELETE FROM passkey_late_outcomes WHERE near_tx = 'tx_young'").run();
  });

  it('the Worker’s minute cron runs the reader', async () => {
    await startOfMinuteClock();
    const { app, near, target } = await setup();
    near.refuseWith = REFUSAL;
    const res = await (await unheardRelay(target, app.id, newIp())).relayed;
    // A minute or two on (the helper lands a second into a minute of the moved clock: at least 61 s here).
    await startOfMinuteClockAhead(2 * 60_000);
    const at = new Date(Date.now());
    at.setUTCMinutes(7, 0, 0);
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: '* * * * *', scheduledTime: at.getTime() }), env, ctx).catch(() => undefined);
    await waitOnExecutionContext(ctx);
    expect(await row(res.nearTx!)).toMatchObject({ state: 'recorded' });
    expect(await mismatchEvents(app.id)).toEqual([expect.objectContaining({ nearTx: res.nearTx, late: true })]);
  });
});
