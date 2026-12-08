// The RateLimiter's amount budgets at a window boundary (D956): `spend` counts in the window of the caller's time, the
// one `giveBack` and `charge` name with that same time, so a reservation timed just before a boundary that reaches the
// object just after it is counted and settled in one window. That window takes counts until CALLER_CLOCK_LEAD_MS after
// it ends on the object's clock, then refuses (retry in 1 s) and is deleted; its own max still holds. Every case at a
// UTC day, an hour and a minute boundary (the budgets in use are all UTC days; the rule is the window's).
import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { limiter } from '../src/handlers.ts';
import { CALLER_CLOCK_LEAD_MS as LEAD } from '../src/rate-limiter.ts';
import { uid } from './helpers.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A UTC midnight a year ahead of the real clock: every test's object is fresh, so its clock starts at the mocked time. */
const MIDNIGHT = Math.ceil(Date.now() / DAY) * DAY + 365 * DAY;
const BOUNDARIES: [string, number, number][] = [
  ['a UTC day', DAY, MIDNIGHT],
  ['an hour', HOUR, MIDNIGHT + 7 * HOUR],
  ['a minute', MINUTE, MIDNIGHT + 7 * HOUR + 13 * MINUTE],
];
const NAME = 'evm-sponsor:31337:wei';

const fresh = () => limiter(env, `budget-boundary:${uid()}`);
type Stub = ReturnType<typeof fresh>;
/** The object's own clock (this isolate's, which the objects share). */
const objectClock = (t: number) => vi.spyOn(Date, 'now').mockReturnValue(t);
/** A window's stored total, or null when it holds none (never counted, or deleted). */
const total = (stub: Stub, start: number) => runInDurableObject(stub, (_i, state) => state.storage.kv.get<string>(`budget:${NAME}@${start}`) ?? null);

afterEach(() => vi.restoreAllMocks());

describe.each(BOUNDARIES)('the amount budget at %s boundary', (_what, W, B) => {
  it('spend, charge and giveBack timed just before it, reaching the object just after it, name one window; the totals are exact', async () => {
    const stub = fresh();
    objectClock(B + 5);
    expect(await stub.spend(NAME, W, '1000', '100', B - 5)).toEqual({ ok: true, spent: '100' });
    await stub.charge(NAME, W, '50', B - 5);
    await stub.giveBack(NAME, W, '30', B - 5);
    expect(await total(stub, B - W)).toBe('120');
    // Nothing in the window now current on the object's clock (before D956: the 100, never given back).
    expect(await total(stub, B)).toBeNull();
    expect(await stub.spent(NAME, W)).toBe('0');
    // A request timed after the boundary counts in the new window, apart.
    expect(await stub.spend(NAME, W, '1000', '7', B + 5)).toEqual({ ok: true, spent: '7' });
    expect([await total(stub, B - W), await total(stub, B)]).toEqual(['120', '7']);
    // The ended window's own max still holds inside the grace: no second allowance.
    expect(await stub.spend(NAME, W, '1000', '881', B - 5)).toEqual({ ok: false, spent: '120', retryAfterS: 1 });
    expect(await stub.spend(NAME, W, '1000', '880', B - 5)).toEqual({ ok: true, spent: '1000' });
    expect(await stub.spend(NAME, W, '1000', '1', B - 1)).toMatchObject({ ok: false, spent: '1000' });
    expect([await total(stub, B - W), await total(stub, B)]).toEqual(['1000', '7']);
  });

  it(`refuses a time in the ended window from ${LEAD} ms past it on the object's clock (retry in 1 s), counting nothing; charge and giveBack leave it alone`, async () => {
    const stub = fresh();
    objectClock(B + LEAD - 1);
    expect(await stub.spend(NAME, W, '1000', '10', B - 1)).toEqual({ ok: true, spent: '10' });
    vi.restoreAllMocks();
    objectClock(B + LEAD);
    expect(await stub.spend(NAME, W, '1000', '10', B - 1)).toEqual({ ok: false, closed: true, spent: '10', retryAfterS: 1 });
    // A time long before (an ended window's unused budget): refused the same way.
    expect(await stub.spend(NAME, W, '1000', '1', B - 3 * W)).toEqual({ ok: false, closed: true, spent: '0', retryAfterS: 1 });
    await stub.charge(NAME, W, '5', B - 1);
    await stub.giveBack(NAME, W, '5', B - 1);
    expect(await total(stub, B - W)).toBe('10');
    expect(await total(stub, B - 3 * W)).toBeNull();
    // A fresh time is counted, in the current window; its cleanup deletes the window that no longer takes counts.
    expect(await stub.spend(NAME, W, '1000', '3', B + LEAD)).toEqual({ ok: true, spent: '3' });
    expect([await total(stub, B - W), await total(stub, B)]).toEqual([null, '3']);
  });

  it('cleanup keeps the ended window inside the grace (its giveBack still lands), and deletes it at the grace’s end', async () => {
    const stub = fresh();
    objectClock(B + 1000);
    expect(await stub.spend(NAME, W, '1000', '10', B - 1)).toEqual({ ok: true, spent: '10' });
    expect(await stub.spend(NAME, W, '1000', '5', B + 1000)).toEqual({ ok: true, spent: '5' });
    expect(await total(stub, B - W)).toBe('10');
    await stub.giveBack(NAME, W, '4', B - 1);
    expect(await total(stub, B - W)).toBe('6');
    vi.restoreAllMocks();
    objectClock(B + LEAD - 1);
    expect(await stub.spend(NAME, W, '1000', '1', B + LEAD - 1)).toEqual({ ok: true, spent: '6' });
    expect(await total(stub, B - W)).toBe('6');
    vi.restoreAllMocks();
    objectClock(B + LEAD);
    expect(await stub.spend(NAME, W, '1000', '1', B + LEAD)).toEqual({ ok: true, spent: '7' });
    expect([await total(stub, B - W), await total(stub, B)]).toEqual([null, '7']);
  });

  it('a caller clock ahead of the object’s (within the lead) counts in its own window, one behind it in its own until the grace ends', async () => {
    const stub = fresh();
    // Ahead: the object's own clock 2 s before the boundary, the caller's 1 s after it. The object's clock moves to it.
    objectClock(B - 2000);
    expect(await stub.spend(NAME, W, '1000', '40', B + 1000)).toEqual({ ok: true, spent: '40' });
    // Behind: a request timed 1.5 s before the boundary reaching the object after the first (its clock past the boundary).
    vi.restoreAllMocks();
    objectClock(B - 1500);
    expect(await stub.spend(NAME, W, '1000', '25', B - 1500)).toEqual({ ok: true, spent: '25' });
    await stub.giveBack(NAME, W, '15', B + 1000);
    await stub.giveBack(NAME, W, '5', B - 1500);
    expect([await total(stub, B - W), await total(stub, B)]).toEqual(['20', '25']);
    expect(await stub.spent(NAME, W)).toBe('25');
  });

  it('outside the tests’ env (the clamp on): a caller up to the lead ahead counts in its own window; one further ahead is refused, closed, counting nothing', async () => {
    const stub = fresh();
    await runInDurableObject(stub, (instance) => {
      const o = instance as unknown as { env: typeof env };
      o.env = { ...o.env, LIMITER_TRUST_CALLER_CLOCK: undefined };
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // The object's own clock 2 lead-times before the boundary. Exactly the lead ahead (not cut): its own window.
    objectClock(B - 2 * LEAD);
    expect(await stub.spend(NAME, W, '1000', '4', B - LEAD)).toEqual({ ok: true, spent: '4' });
    // Past the boundary while the object's own clock plus the lead is not: cut by the clamp, so refused. Counted at the
    // cut time it would land in the window before, while its give-back names the caller's.
    expect(await stub.spend(NAME, W, '1000', '9', B + 1000)).toEqual({ ok: false, closed: true, spent: '0', retryAfterS: 1 });
    expect(await stub.spend(NAME, W, '1000', '9', B + W + HOUR)).toMatchObject({ ok: false, closed: true, retryAfterS: 1 });
    expect([await total(stub, B - W), await total(stub, B), await total(stub, B + W)]).toEqual(['4', null, null]);
    // Once the object's own clock is within the lead of it, the same time counts, in its own window.
    vi.restoreAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    objectClock(B + 1000 - LEAD);
    expect(await stub.spend(NAME, W, '1000', '9', B + 1000)).toEqual({ ok: true, spent: '9' });
    await stub.giveBack(NAME, W, '9', B + 1000);
    expect([await total(stub, B - W), await total(stub, B)]).toEqual(['4', '0']);
  });

  it('concurrent spends timed either side of it, reaching the object after it: each window takes exactly its max', { retry: 0 }, async () => {
    const stub = fresh();
    objectClock(B + 1000);
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => stub.spend(NAME, W, '100', '10', i % 2 === 0 ? B - 1 : B + 1)));
    expect(results.filter((r) => r.ok)).toHaveLength(20);
    expect([await total(stub, B - W), await total(stub, B)]).toEqual(['100', '100']);
  });
});
