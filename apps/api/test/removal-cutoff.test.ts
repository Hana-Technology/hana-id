// D1162 part A: a passkey removal taking force ends the wallet's vault shares (src/removal-cutoff.ts, migration 0059).
// What must hold:
//   - only a row that has come due is read, with one `get_account` view; one not yet due costs nothing;
//   - the chain alone decides: in force, the wallet's shares opened before the moment it took force end (a share
//     opened during the wait included, one opened after it kept); still waiting, or no removal at all (cancelled), or
//     no answer, and nothing ends;
//   - running twice ends nothing extra and writes nothing twice; an already-ended share is left as it is;
//   - a run reads at most REMOVALS_PER_RUN rows and never passes its call budget; the rest waits for the next run.
// The shares here are a Google path's (the vault helpers make those); the job takes the row's provider and `sub` as
// they are, so a passkey root's path is the same statement. Times are the rows' own columns set against one reading
// of the clock.
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallBudget, CronBudget } from '../src/call-limit.ts';
import { runScheduled } from '../src/cron-run.ts';
import { CRON_TRIGGER } from '../src/cron-schedule.ts';
import { rpcHealth } from '../src/near/rpc.ts';
import {
  REMOVALS_PER_RUN,
  REMOVAL_CUTOFF_ENDPOINT,
  REMOVAL_GIVE_UP_MS,
  REMOVAL_FUTURE_MARGIN_MS,
  REMOVAL_KEEP_MS,
  REMOVAL_MAX_RECHECK_MS,
  REMOVAL_RECHECK_MS,
  REMOVAL_UNRECORDED_RECHECK_MS,
  endDueRemovals,
  pruneRemovals,
  recordRemovalDue,
  removalCutoffRunCalls,
} from '../src/removal-cutoff.ts';
import { NULL_OPENED_MARGIN_MS } from '../src/vault/floor-sql.ts';
import { type Chain, type SeededApp, uid } from './helpers.ts';
import { HOUR, type Share, act, createShare, storedShare, vaultSetup } from './vault-helpers.ts';

const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

interface Retirement {
  requested_by: string;
  requested_at_ms: number;
  effective_at_ms: number;
  in_force: boolean;
  in_force_at_ms: number | null;
  recorded: boolean;
}

let app: SeededApp;
let near: Chain;
/** What the chain says about each wallet's removal, by `sub`; a `sub` not here has no account at all. */
let removals: Map<string, Retirement | null>;
/** The account root the chain names for each `sub` (default: the wallet's own). */
let roots: Map<string, { provider: string; sub: string }>;

const inForce = (since: number, recorded = true): Retirement => ({ requested_by: 'b'.repeat(64), requested_at_ms: since - WEEK, effective_at_ms: since, in_force: true, in_force_at_ms: since, recorded });
const waitingUntil = (at: number): Retirement => ({ requested_by: 'b'.repeat(64), requested_at_ms: at - WEEK, effective_at_ms: at, in_force: false, in_force_at_ms: null, recorded: false });

beforeEach(async () => {
  ({ app, near } = await vaultSetup());
  removals = new Map();
  roots = new Map();
  near.views.get_account = (a) => {
    const sub = a.sub as string;
    if (!removals.has(sub)) return null;
    return { root: roots.get(sub) ?? { provider: a.provider, sub }, members: [], epoch: 4, unlinked: [], retirement: removals.get(sub) };
  };
  rpcHealth.clear();
  await env.DB.exec('DELETE FROM passkey_removals');
});
afterEach(() => {
  vi.restoreAllMocks();
  rpcHealth.clear();
});

const getAccountReads = (): number => near.viewCalls.filter((v) => v.method === 'get_account').length;
const rootIkOf = (sub: string): string => [...new TextEncoder().encode(sub.padEnd(32, '0').slice(0, 32))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** The row the removal request writes (retire.ts), due at `dueAt`. */
async function due(sub: string, dueAt: number): Promise<void> {
  expect(await recordRemovalDue(env, { scopeId: app.scope, rootIk: rootIkOf(sub), root: { provider: 'google', sub }, dueAt }, { requestId: 'req_t', endpoint: '/v1/link/retire' })).toBe(true);
}

interface RemovalRow {
  state: string;
  due_at: number;
  next_check_at: number;
  checks: number;
  in_force_at: number | null;
  closed_at: number | null;
}
const rowOf = (sub: string): Promise<RemovalRow | null> =>
  env.DB.prepare('SELECT state, due_at, next_check_at, checks, in_force_at, closed_at FROM passkey_removals WHERE scope_id = ?1 AND root_ik = ?2').bind(app.scope, rootIkOf(sub)).first<RemovalRow>();

/** A share of `sub`'s wallet whose session was opened at `openedAt` (the chain's clock; null: not recorded). */
async function shareOpened(sub: string, openedAt: number | null, createdAt?: number): Promise<Share> {
  const s = await createShare(app, near, { sub });
  await env.DB.prepare('UPDATE vault_shares SET session_opened_at = ?2, created_at = COALESCE(?3, created_at) WHERE share_id = ?1')
    .bind(Uint8Array.from(s.shareId), openedAt, createdAt ?? null)
    .run();
  return s;
}
const live = async (s: Share): Promise<boolean> => (await storedShare(s.shareId))!.revoked_at === null;

describe('a removal in force ends the shares the contract cut off', () => {
  it('a share opened during the wait is ended, wrapped key blanked; one opened after the removal took force is kept', async () => {
    const sub = `w${uid()}`;
    const now = Date.now();
    const since = now - 5 * 60_000;
    // Signed in during the 7-day wait (the gap), and earlier still; a backup's sign-in after it took force.
    const duringWait = await shareOpened(sub, since - 2 * DAY);
    const justBefore = await shareOpened(sub, since - 1);
    const atTheMoment = await shareOpened(sub, since);
    const after = await shareOpened(sub, since + 60_000);
    const stranger = await shareOpened(`x${uid()}`, since - DAY);
    await due(sub, since);
    removals.set(sub, inForce(since));

    const r = await endDueRemovals(env);
    expect(r).toEqual({ read: 1, ended: 1, unrecorded: 0, cancelled: 0, waiting: 0, failed: 0, deferred: 0, expired: 0 });
    expect(getAccountReads()).toBe(1);
    expect(near.viewFinalities.filter((v) => v.method === 'get_account').map((v) => v.finality)).toEqual(['final']);
    for (const s of [duringWait, justBefore]) {
      const row = await storedShare(s.shareId);
      expect(row!.revoked_at).not.toBeNull();
      expect(row!.share_enc).toEqual([]);
      // The device's next unlock is refused as any revoked share's.
      expect((await act(app, s, 'unlock', 1)).status).toBe(410);
    }
    // The contract keeps a session opened in the very millisecond (retire.rs `session_cut_off`: `opened < since`).
    expect(await live(atTheMoment)).toBe(true);
    expect(await live(after)).toBe(true);
    expect((await act(app, after, 'unlock', 1)).status).toBe(200);
    expect(await live(stranger)).toBe(true);
    expect(await rowOf(sub)).toMatchObject({ state: 'ended', in_force_at: since, checks: 1, closed_at: expect.any(Number) });
  });

  it('a share with no recorded open time follows the safe rule: made before the moment plus the longest session, ended', async () => {
    const sub = `w${uid()}`;
    const since = Date.now() - 60_000;
    const old = await shareOpened(sub, null, since - DAY);
    const withinMargin = await shareOpened(sub, null, since + NULL_OPENED_MARGIN_MS - 1);
    await due(sub, since);
    removals.set(sub, inForce(since));
    await endDueRemovals(env);
    expect(await live(old)).toBe(false);
    expect(await live(withinMargin)).toBe(false);
  });

  it('in force but not yet recorded on chain: the shares end now, and the row stays, read again hourly until the chain records it (review of PR 538, M1)', async () => {
    const sub = `w${uid()}`;
    const now = Date.now();
    const since = now - 60_000;
    const s = await shareOpened(sub, since - DAY);
    await due(sub, since);
    removals.set(sub, inForce(since, false));
    expect(await endDueRemovals(env, now)).toMatchObject({ read: 1, unrecorded: 1, ended: 0 });
    expect(await live(s)).toBe(false);
    expect(await rowOf(sub)).toMatchObject({ state: 'waiting', in_force_at: since, next_check_at: now + REMOVAL_UNRECORDED_RECHECK_MS, closed_at: null });
    // Not read again before the hour.
    expect(await endDueRemovals(env, now + REMOVAL_UNRECORDED_RECHECK_MS - 1)).toMatchObject({ read: 0 });
    // Recorded: closed `ended`.
    removals.set(sub, inForce(since, true));
    expect(await endDueRemovals(env, now + REMOVAL_UNRECORDED_RECHECK_MS)).toMatchObject({ read: 1, ended: 1 });
    expect(await rowOf(sub)).toMatchObject({ state: 'ended', in_force_at: since });
  });

  it('a pause across the due time: in force unrecorded, back to waiting after the unpause, the device signs in again, then in force for good: its new share ends too (review of PR 538, M1)', async () => {
    const sub = `w${uid()}`;
    const t0 = Date.now();
    const since1 = t0 - 60_000;
    const wait1 = await shareOpened(sub, since1 - DAY);
    await due(sub, since1);
    // 1. Due during a pause: in force by the block time, not recorded.
    removals.set(sub, inForce(since1, false));
    expect(await endDueRemovals(env, t0)).toMatchObject({ unrecorded: 1 });
    expect(await live(wait1)).toBe(false);
    // 2. The unpause raises the unlock floor: back to waiting, until a day on.
    const since2 = t0 + DAY;
    removals.set(sub, waitingUntil(since2));
    const t1 = t0 + REMOVAL_UNRECORDED_RECHECK_MS;
    expect(await endDueRemovals(env, t1)).toMatchObject({ waiting: 1 });
    expect(await rowOf(sub)).toMatchObject({ state: 'waiting', due_at: since2, next_check_at: since2, in_force_at: null });
    // 3. The lost device signs in again while it waits.
    const again = await shareOpened(sub, t1 + 1_000);
    const backup = await shareOpened(sub, since2 + 5_000);
    // 4. In force again, recorded this time: the device's new share ends; a backup's sign-in after it is kept.
    removals.set(sub, inForce(since2, true));
    expect(await endDueRemovals(env, since2 + 60_000)).toMatchObject({ ended: 1 });
    expect(await live(again)).toBe(false);
    expect(await live(backup)).toBe(true);
    expect(await rowOf(sub)).toMatchObject({ state: 'ended', in_force_at: since2 });
  });

  it('still unrecorded 14 days past its time: the row closes `ended` with a warn line (every share it could end has run out)', async () => {
    const sub = `w${uid()}`;
    const since = Date.now() - 60_000;
    await due(sub, since);
    removals.set(sub, inForce(since, false));
    const lines: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((l: string) => void lines.push(l));
    expect(await endDueRemovals(env, since + REMOVAL_GIVE_UP_MS)).toMatchObject({ ended: 1, unrecorded: 0 });
    expect(await rowOf(sub)).toMatchObject({ state: 'ended', in_force_at: since });
    expect(lines.some((l) => l.includes('passkey_removal_cutoff_unrecorded') && l.includes('gave_up'))).toBe(true);
  });

  it('a moment of taking force past the API’s clock + 2 minutes is no answer: nothing ends (review of PR 538, L3)', async () => {
    const sub = `w${uid()}`;
    const now = Date.now();
    const s = await shareOpened(sub, now - DAY);
    const later = await shareOpened(sub, now + 60_000);
    await due(sub, now - 1_000);
    removals.set(sub, inForce(now + REMOVAL_FUTURE_MARGIN_MS + 1));
    expect(await endDueRemovals(env, now)).toMatchObject({ failed: 1, ended: 0 });
    expect(await live(s)).toBe(true);
    expect(await live(later)).toBe(true);
    expect(await rowOf(sub)).toMatchObject({ state: 'waiting', next_check_at: now + REMOVAL_RECHECK_MS });
    // Within the margin: taken.
    removals.set(sub, inForce(now + REMOVAL_FUTURE_MARGIN_MS));
    expect(await endDueRemovals(env, now + REMOVAL_RECHECK_MS)).toMatchObject({ ended: 1 });
    expect(await live(s)).toBe(false);
  });

  it('a far-off waiting time from the chain puts the next read off a day at most (review of PR 538, L3)', async () => {
    const sub = `w${uid()}`;
    const now = Date.now();
    await due(sub, now - 1_000);
    removals.set(sub, waitingUntil(now + 400 * DAY));
    expect(await endDueRemovals(env, now)).toMatchObject({ waiting: 1 });
    expect(await rowOf(sub)).toMatchObject({ next_check_at: now + REMOVAL_MAX_RECHECK_MS });
  });

  it('a re-request written while the run read the chain is neither closed nor moved by that run (review of PR 538, L1)', async () => {
    const sub = `w${uid()}`;
    const now = Date.now();
    await due(sub, now - 1_000);
    const newDue = now + WEEK;
    // The chain shows no removal (the old one was cancelled); while the read is in flight a new request is relayed.
    near.views.get_account = (a) => {
      void recordRemovalDue(env, { scopeId: app.scope, rootIk: rootIkOf(sub), root: { provider: 'google', sub }, dueAt: newDue }, { requestId: 'req_t2', endpoint: '/v1/link/retire' }, now + 5);
      return { root: { provider: a.provider, sub: a.sub }, members: [], epoch: 5, unlinked: [], retirement: null };
    };
    await endDueRemovals(env, now);
    // Let the write the view started land.
    await new Promise((r) => setTimeout(r, 50));
    expect(await rowOf(sub)).toMatchObject({ state: 'waiting', due_at: newDue, next_check_at: newDue, checks: 0, closed_at: null });
  });

  it('a row whose D1 writes throw is moved on as best it can be, so it can’t hold the queue’s head; its error’s class is logged (review of PR 538, L2, N2)', async () => {
    const [stuck, next] = [`w0${uid()}`, `w1${uid()}`];
    const now = Date.now();
    await due(stuck, now - 2_000);
    await due(next, now - 1_000);
    removals.set(stuck, null);
    removals.set(next, null);
    // The first close throws once (as a D1 outage would); the best-effort move after it lands.
    const real = env.DB;
    let thrown = false;
    const db = new Proxy(real, {
      get: (t, k) =>
        k === 'prepare'
          ? (q: string) => {
              if (!thrown && q.includes("SET state = ?3")) {
                thrown = true;
                return { bind: () => ({ run: () => Promise.reject(new Error('D1_ERROR: Network connection lost.')) }) };
              }
              return t.prepare(q);
            }
          : (Reflect.get(t, k) as { bind?: (x: unknown) => unknown }).bind?.(t) ?? Reflect.get(t, k),
    });
    const lines: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((l: string) => void lines.push(l));
    expect(await endDueRemovals({ ...env, DB: db as D1Database }, now)).toMatchObject({ read: 2, failed: 1, cancelled: 1 });
    expect(await rowOf(stuck)).toMatchObject({ state: 'waiting', next_check_at: now + REMOVAL_RECHECK_MS, checks: 1 });
    const failed = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.event === 'passkey_removal_cutoff_failed');
    expect(failed).toMatchObject({ code: 'internal', what: 'Error: D1_ERROR: Network connection lost.' });
    // Past the give-up, the same failure closes it.
    thrown = false;
    expect(await endDueRemovals({ ...env, DB: db as D1Database }, now - 2_000 + REMOVAL_GIVE_UP_MS)).toMatchObject({ expired: 1 });
  });

  it('an already-ended share is left as it is: its revoke time is not written again', async () => {
    const sub = `w${uid()}`;
    const since = Date.now() - 60_000;
    const s = await shareOpened(sub, since - DAY);
    await env.DB.prepare('UPDATE vault_shares SET revoked_at = 1234 WHERE share_id = ?1').bind(Uint8Array.from(s.shareId)).run();
    await due(sub, since);
    removals.set(sub, inForce(since));
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.push(l));
    expect(await endDueRemovals(env)).toMatchObject({ ended: 1 });
    expect((await storedShare(s.shareId))!.revoked_at).toBe(1234);
    const revoked = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === 'link_shares_revoked');
    expect(revoked).toEqual([expect.objectContaining({ endpoint: REMOVAL_CUTOFF_ENDPOINT, removed: 0 })]);
    // Never the row's `sub`.
    expect(lines.join('\n')).not.toContain(sub);
  });
});

describe('nothing ends unless the chain says the removal is in force', () => {
  it('not due yet: no read, nothing ends', async () => {
    const sub = `w${uid()}`;
    const s = await shareOpened(sub, Date.now() - DAY);
    await due(sub, Date.now() + HOUR);
    removals.set(sub, inForce(Date.now()));
    expect(await endDueRemovals(env)).toEqual({ read: 0, ended: 0, unrecorded: 0, cancelled: 0, waiting: 0, failed: 0, deferred: 0, expired: 0 });
    expect(getAccountReads()).toBe(0);
    expect(await live(s)).toBe(true);
    expect(await rowOf(sub)).toMatchObject({ state: 'waiting', checks: 0 });
  });

  it('the removal was cancelled (no removal on chain): nobody is signed out, the row closes and is never read again', async () => {
    const sub = `w${uid()}`;
    const s = await shareOpened(sub, Date.now() - DAY);
    await due(sub, Date.now() - 1_000);
    removals.set(sub, null);
    expect(await endDueRemovals(env)).toMatchObject({ read: 1, cancelled: 1, ended: 0 });
    expect(await live(s)).toBe(true);
    expect(await rowOf(sub)).toMatchObject({ state: 'cancelled', in_force_at: null });
    // A later removal in force does not reach a closed row: only a new request (a new row) does.
    removals.set(sub, inForce(Date.now() - 500));
    expect(await endDueRemovals(env)).toMatchObject({ read: 0 });
    expect(getAccountReads()).toBe(1);
    expect(await live(s)).toBe(true);
  });

  it('a wallet with no account on chain, or an account of another root: cancelled, nothing ends', async () => {
    const [gone, moved] = [`w${uid()}`, `w${uid()}`];
    const a = await shareOpened(gone, Date.now() - DAY);
    const b = await shareOpened(moved, Date.now() - DAY);
    await due(gone, Date.now() - 1_000);
    await due(moved, Date.now() - 1_000);
    removals.set(moved, inForce(Date.now() - 500));
    roots.set(moved, { provider: 'google', sub: `other${uid()}` });
    expect(await endDueRemovals(env)).toMatchObject({ read: 2, cancelled: 2, ended: 0 });
    expect(await live(a)).toBe(true);
    expect(await live(b)).toBe(true);
  });

  it('the chain says it still waits: nothing ends, and the row is read again at the chain’s own time', async () => {
    const sub = `w${uid()}`;
    const s = await shareOpened(sub, Date.now() - DAY);
    const now = Date.now();
    await due(sub, now - 1_000);
    // The unlock floor moved it an hour later.
    removals.set(sub, waitingUntil(now + HOUR));
    expect(await endDueRemovals(env, now)).toMatchObject({ read: 1, waiting: 1, ended: 0 });
    expect(await live(s)).toBe(true);
    expect(await rowOf(sub)).toMatchObject({ state: 'waiting', due_at: now + HOUR, next_check_at: now + HOUR, checks: 1 });
    // Just behind by the chain's clock: a minute later at the soonest.
    removals.set(sub, waitingUntil(now - 10));
    await env.DB.prepare('UPDATE passkey_removals SET next_check_at = 0').run();
    expect(await endDueRemovals(env, now)).toMatchObject({ waiting: 1 });
    expect((await rowOf(sub))!.next_check_at).toBe(now + REMOVAL_RECHECK_MS);
    // Then in force: ended.
    removals.set(sub, inForce(now + 5));
    expect(await endDueRemovals(env, now + REMOVAL_RECHECK_MS)).toMatchObject({ ended: 1 });
    expect(await live(s)).toBe(false);
  });

  it('no answer from any endpoint: nothing ends, the row is read again a minute on; still unread 14 days past its time, it gives up', async () => {
    const sub = `w${uid()}`;
    const s = await shareOpened(sub, Date.now() - DAY);
    const now = Date.now();
    await due(sub, now - 1_000);
    removals.set(sub, inForce(now - 1_000));
    near.views.get_account = () => {
      throw new Error('unreachable');
    };
    const down = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('down', { status: 503 }));
    expect(await endDueRemovals(env, now)).toMatchObject({ read: 1, failed: 1, ended: 0 });
    expect(await live(s)).toBe(true);
    expect(await rowOf(sub)).toMatchObject({ state: 'waiting', next_check_at: now + REMOVAL_RECHECK_MS, checks: 1 });
    // Before the next check: not read.
    const before = down.mock.calls.length;
    expect(await endDueRemovals(env, now + 1)).toMatchObject({ read: 0 });
    expect(down.mock.calls.length).toBe(before);
    // A body of the wrong shape is no answer either.
    down.mockImplementation(async () => Response.json({ jsonrpc: '2.0', id: 'x', result: { result: [...new TextEncoder().encode('{"root":7}')], logs: [], block_height: 1, block_hash: 'h' } }));
    expect(await endDueRemovals(env, now + REMOVAL_RECHECK_MS)).toMatchObject({ failed: 1 });
    expect(await live(s)).toBe(true);
    // The give-up: every share it could have ended has run out by then.
    down.mockImplementation(async () => new Response('down', { status: 503 }));
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((l: string) => void lines.push(l));
    expect(await endDueRemovals(env, now - 1_000 + REMOVAL_GIVE_UP_MS)).toMatchObject({ expired: 1 });
    expect(await rowOf(sub)).toMatchObject({ state: 'expired' });
    expect(await live(s)).toBe(true);
    expect(lines.some((l) => l.includes('passkey_removal_cutoff_expired'))).toBe(true);
  });
});

describe('idempotent', () => {
  it('a second run reads nothing and ends nothing, even with a new share after the first; a re-request opens the row again', async () => {
    const sub = `w${uid()}`;
    const since = Date.now() - 60_000;
    const old = await shareOpened(sub, since - DAY);
    await due(sub, since);
    removals.set(sub, inForce(since));
    await endDueRemovals(env);
    const first = await rowOf(sub);
    const oldRow = await storedShare(old.shareId);
    const fresh = await shareOpened(sub, Date.now());
    expect(await endDueRemovals(env)).toMatchObject({ read: 0, ended: 0 });
    expect(await endDueRemovals(env, Date.now() + HOUR)).toMatchObject({ read: 0 });
    expect(getAccountReads()).toBe(1);
    expect(await rowOf(sub)).toEqual(first);
    expect(await storedShare(old.shareId)).toEqual(oldRow);
    expect(await live(fresh)).toBe(true);
  });

  it('a request recorded again (after a cancel) waits for its new time', async () => {
    const sub = `w${uid()}`;
    await due(sub, Date.now() - 1_000);
    removals.set(sub, null);
    await endDueRemovals(env);
    expect((await rowOf(sub))!.state).toBe('cancelled');
    await due(sub, Date.now() + WEEK);
    expect(await rowOf(sub)).toMatchObject({ state: 'waiting', closed_at: null, checks: 0, due_at: expect.any(Number) });
  });
});

describe('the call budget', () => {
  it('a run reads at most REMOVALS_PER_RUN rows, oldest check first; the rest waits for the next run', async () => {
    const subs = Array.from({ length: REMOVALS_PER_RUN + 1 }, (_, i) => `w${i}${uid()}`);
    const now = Date.now();
    const shares: Share[] = [];
    for (const [i, sub] of subs.entries()) {
      shares.push(await shareOpened(sub, now - DAY));
      await due(sub, now - 10_000 + i);
      removals.set(sub, inForce(now - 10_000 + i));
    }
    expect(await endDueRemovals(env, now)).toMatchObject({ read: REMOVALS_PER_RUN, ended: REMOVALS_PER_RUN, deferred: 1 });
    expect(getAccountReads()).toBe(REMOVALS_PER_RUN);
    expect(await live(shares[REMOVALS_PER_RUN]!)).toBe(true);
    expect(await endDueRemovals(env, now)).toMatchObject({ read: 1, ended: 1, deferred: 0 });
    expect(await live(shares[REMOVALS_PER_RUN]!)).toBe(false);
  });

  it('never passes its budget: a share too small for one row’s worst case reads nothing, loses no try, and says so', async () => {
    const sub = `w${uid()}`;
    const s = await shareOpened(sub, Date.now() - DAY);
    await due(sub, Date.now() - 1_000);
    removals.set(sub, inForce(Date.now() - 1_000));
    const endpoints = 1 + (JSON.parse(env.NEAR_RPC_FALLBACKS ?? '[]') as unknown[]).length;
    const small = new CallBudget(endpoints - 1);
    expect(await endDueRemovals(env, Date.now(), small)).toMatchObject({ read: 0, deferred: 1 });
    expect(getAccountReads()).toBe(0);
    expect(small.refused).toBeGreaterThan(0);
    expect(await rowOf(sub)).toMatchObject({ state: 'waiting', checks: 0 });
    expect(await live(s)).toBe(true);
  });

  it('every endpoint silent: the run takes one fetch per endpoint per row, no more than its ceiling', async () => {
    const env4 = { ...env, NEAR_RPC: 'https://r1.test.invalid', NEAR_RPC_FALLBACKS: JSON.stringify(['https://r2.test.invalid', 'https://r3.test.invalid', 'https://r4.test.invalid']) };
    for (let i = 0; i < REMOVALS_PER_RUN + 2; i++) await due(`w${i}${uid()}`, Date.now() - 1_000 - i);
    const fetches = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('busy', { status: 429 }));
    const budget = new CallBudget(removalCutoffRunCalls(4));
    // `deferred` says work is left (the run looks one row past what it takes), not how much.
    expect(await endDueRemovals(env4, Date.now(), budget)).toMatchObject({ read: REMOVALS_PER_RUN, failed: REMOVALS_PER_RUN, deferred: 1 });
    expect(fetches.mock.calls.length).toBe(removalCutoffRunCalls(4));
    expect(budget.used).toBe(8);
  });

  it('the platform’s limit is a stop: nothing read, no try lost, the run’s other shares spent', async () => {
    const sub = `w${uid()}`;
    await due(sub, Date.now() - 1_000);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('Too many subrequests.');
    });
    const run = new CronBudget(40);
    const other = run.share('late_outcomes', 21);
    const mine = run.share('removal_cutoff', 8);
    expect(await endDueRemovals(env, Date.now(), mine)).toMatchObject({ read: 0, deferred: 1 });
    expect(await rowOf(sub)).toMatchObject({ state: 'waiting', checks: 0 });
    expect(other.left).toBe(0);
  });
});

describe('in the cron', () => {
  it('runs on its minutes as the first backlog job, logs its counts, and prunes rows closed 30 days ago at the hourly minute', async () => {
    const sub = `w${uid()}`;
    const s = await shareOpened(sub, Date.now() - DAY);
    await due(sub, Date.now() - 1_000);
    removals.set(sub, inForce(Date.now() - 1_000));
    const lines: Record<string, unknown>[] = [];
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((l: string) => void (l.startsWith('{') && lines.push(JSON.parse(l) as Record<string, unknown>)));
    const at = (m: number): number => Date.UTC(2026, 11, 17, 9, m);
    // The safety minute: not run.
    await runScheduled(env, at(5), CRON_TRIGGER).catch(() => undefined);
    expect(getAccountReads()).toBe(0);
    expect(await live(s)).toBe(true);
    await runScheduled(env, at(10), CRON_TRIGGER).catch(() => undefined);
    expect(await live(s)).toBe(false);
    expect(lines.filter((l) => l.event === 'passkey_removal_cutoff')).toEqual([expect.objectContaining({ level: 'info', removalCutoff: { read: 1, ended: 1, unrecorded: 0, cancelled: 0, waiting: 0, failed: 0, deferred: 0, expired: 0 } })]);
    const budget = lines.filter((l) => l.event === 'api_cron_budget').at(-1) as { cronBudget: { jobs: Record<string, unknown> } };
    expect(Object.keys(budget.cronBudget.jobs).indexOf('removal_cutoff')).toBeLessThan(Object.keys(budget.cronBudget.jobs).indexOf('late_outcomes'));
    // Closed 30 days ago and more: deleted at :10; a waiting row never.
    await env.DB.prepare('UPDATE passkey_removals SET closed_at = ?1').bind(Date.now() - REMOVAL_KEEP_MS - 1).run();
    const waitingSub = `w${uid()}`;
    await due(waitingSub, Date.now() + WEEK);
    expect(await pruneRemovals(env)).toBe(1);
    expect(await rowOf(sub)).toBeNull();
    expect(await rowOf(waitingSub)).not.toBeNull();
  });
});
