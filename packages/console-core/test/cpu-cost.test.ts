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
    expect(pickClock([coarse, { name: 'coarse too', now: ticking(1) }, wall], () => 1)).toMatchObject({ name: 'wall', resolutionMs: 1 });
    expect(pickClock([coarse, fine, wall]).resolutionMs).toBeLessThanOrEqual(FINE_MS);
  });

  it('the one chosen here is fine, by the measurement it was chosen on', () => {
    expect(CLOCK.resolutionMs, CLOCK.name).toBeLessThanOrEqual(FINE_MS);
    // On Linux the whole-process figure first: the per-thread one there moves at the scheduler's tick.
    if (process.platform === 'linux') expect(CLOCK.name).not.toBe('thread CPU');
  });

  it('a clock fine for a moment and coarse the next is coarse: the verdict is the largest of several measurements', () => {
    let calls = 0;
    // Fine (performance.now()) for the first 40 readings, a few measurements,, then in 1 ms steps.
    const flaky = () => (++calls <= 40 ? performance.now() : Math.floor(performance.now()));
    expect(resolutionMs(flaky)).toBeGreaterThan(FINE_MS);
  });
});
