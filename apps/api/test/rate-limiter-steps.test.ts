// The RateLimiter's `hitSteps` and `settle` (D1144, PR 515's review): several groups of windows in one call, each window
// with its own `n`, tried in order, each all or none, a refused group leaving the ones before it counted, a window named
// twice counting both, a bad `n` refused; and a settle that gives back (never below zero, only in the window still
// current) or adds (always, even past a window's max), a delta that isn't a finite number ignored.
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { limiter } from '../src/handlers.ts';
import { uid } from './helpers.ts';

const HOUR = 3_600_000;
const A = { name: 'a:hour', windowMs: HOUR, max: 3 };
const B = { name: 'b:hour', windowMs: HOUR, max: 10 };
const C = { name: 'c:hour', windowMs: HOUR, max: 100 };
const fresh = () => limiter(env, `steps:${uid()}`);
const counts = async (o: ReturnType<typeof fresh>) => o.count([A, B, C]);

describe('RateLimiter.hitSteps', () => {
  it('counts each window by its own n; a refused group stops there, counts none of itself and keeps the groups before it', async () => {
    const o = fresh();
    expect(await o.hitSteps([[{ limit: A, n: 1 }], [{ limit: B, n: 4 }, { limit: C, n: 40 }]])).toEqual({ ok: true });
    expect(await counts(o)).toEqual({ 'a:hour': 1, 'b:hour': 4, 'c:hour': 40 });
    // B would pass, C would not: the second group counts nothing, the first still counts.
    const r = await o.hitSteps([[{ limit: A, n: 1 }], [{ limit: B, n: 1 }, { limit: C, n: 61 }]]);
    expect(r).toMatchObject({ ok: false, limit: 'c:hour', step: 1 });
    expect(await counts(o)).toEqual({ 'a:hour': 2, 'b:hour': 4, 'c:hour': 40 });
    // The first group refused: nothing at all.
    await o.hitSteps([[{ limit: A, n: 1 }], []]);
    expect(await o.hitSteps([[{ limit: A, n: 1 }], [{ limit: B, n: 1 }]])).toMatchObject({ ok: false, limit: 'a:hour', step: 0 });
    expect(await counts(o)).toEqual({ 'a:hour': 3, 'b:hour': 4, 'c:hour': 40 });
  });
});

describe('RateLimiter.hitSteps: bad calls', () => {
  it('a negative, fractional or non-finite n is refused as invalid and nothing is counted, whatever its group', async () => {
    const o = fresh();
    await o.hitSteps([[{ limit: B, n: 5 }]]);
    for (const n of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(await o.hitSteps([[{ limit: A, n: 1 }], [{ limit: B, n }]]), String(n)).toEqual({ ok: false, limit: 'b:hour', retryAfterS: 0, step: 1, invalid: true });
    }
    expect(await counts(o)).toEqual({ 'a:hour': 0, 'b:hour': 5, 'c:hour': 0 });
  });

  it('the same window twice in a group counts both, and is checked against its max as their sum', async () => {
    const o = fresh();
    expect(await o.hitSteps([[{ limit: C, n: 40 }, { limit: C, n: 30 }, { limit: C, n: 30 }]])).toEqual({ ok: true });
    expect((await counts(o))['c:hour']).toBe(100);
    const p = fresh();
    expect(await p.hitSteps([[{ limit: B, n: 6 }, { limit: B, n: 6 }]])).toMatchObject({ ok: false, limit: 'b:hour', step: 0 });
    expect((await counts(p))['b:hour']).toBe(0);
  });
});

describe('RateLimiter.settle', () => {
  it('gives back down to zero, never below; adds past a window’s max; a zero changes nothing', async () => {
    const o = fresh();
    const at = Date.now();
    await o.hitSteps([[{ limit: B, n: 8 }, { limit: C, n: 100 }]]);
    await o.settle([{ limit: B, delta: -3 }, { limit: C, delta: 25 }, { limit: A, delta: 0 }], at);
    expect(await counts(o)).toEqual({ 'a:hour': 0, 'b:hour': 5, 'c:hour': 125 });
    // A delta that isn't a finite number is ignored: the counters stay as they were.
    await o.settle([{ limit: B, delta: Number.NaN }, { limit: C, delta: Number.NEGATIVE_INFINITY }, { limit: C, delta: Number.POSITIVE_INFINITY }], at);
    expect(await counts(o)).toEqual({ 'a:hour': 0, 'b:hour': 5, 'c:hour': 125 });
    await o.settle([{ limit: B, delta: -50 }], at);
    expect((await counts(o))['b:hour']).toBe(0);
    // A give-back for a window that has ended touches nothing (the hit wasn't in this one).
    await o.hitSteps([[{ limit: B, n: 2 }]]);
    await o.settle([{ limit: B, delta: -2 }], at - 2 * HOUR);
    expect((await counts(o))['b:hour']).toBe(2);
  });
});
