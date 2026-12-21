// The "no rule is slow" tests' clock (cpu-cost.ts): a clock that moves only at the scheduler's tick, as Linux's
// per-thread CPU figure does, is never the one they time with (2026-12-21, GitHub's runners).
import { describe, expect, it } from 'vitest';
import { CLOCK, FINE_MS, pickClock, resolutionMs } from './cpu-cost.ts';

/** performance.now() rounded down to whole steps of `stepMs`, like a clock read at the scheduler's tick. */
const ticking = (stepMs: number) => () => Math.floor(performance.now() / stepMs) * stepMs;

describe('the clock the slow-rule tests time with', () => {
  it('measures the steps a clock moves in', () => {
    expect(resolutionMs(ticking(4))).toBeCloseTo(4, 6);
    expect(resolutionMs(() => performance.now())).toBeLessThanOrEqual(FINE_MS);
    // A clock that doesn't move within the budget is no clock.
    expect(resolutionMs(() => 1, 5)).toBe(Number.POSITIVE_INFINITY);
  });

  it('skips a clock that moves in ticks for the next fine one, and falls back to the last', () => {
    const coarse = { name: 'coarse', now: ticking(4) };
    const fine = { name: 'fine', now: () => performance.now() };
    const wall = { name: 'wall', now: () => performance.now() };
    expect(pickClock([coarse, fine, wall]).name).toBe('fine');
    expect(pickClock([fine, coarse, wall]).name).toBe('fine');
    expect(pickClock([coarse, { name: 'coarse too', now: ticking(1) }, wall], () => 1).name).toBe('wall');
  });

  it('the one chosen here is fine', () => {
    expect(resolutionMs(CLOCK.now), CLOCK.name).toBeLessThanOrEqual(FINE_MS);
  });
});
