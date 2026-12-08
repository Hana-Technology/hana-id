// The counted instant sign-in switch of the stack (src/server/switch-holders.ts, D982 piece 7).
import { describe, expect, it } from 'vitest';
import { switchHolders } from '../src/server/switch-holders.ts';

describe('switchHolders', { retry: 0 }, () => {
  it('counts on and off, never below 0; on while above 0', () => {
    let n = 0;
    for (const on of [true, true, false]) n = switchHolders(n, { on })!;
    expect(n).toBe(1);
    n = switchHolders(n, { on: false })!;
    n = switchHolders(n, { on: false })!;
    expect(n).toBe(0);
  });

  it('reset: 0 whatever the count (an `on` whose `off` never came)', () => {
    expect(switchHolders(3, { reset: true })).toBe(0);
    expect(switchHolders(0, { reset: true })).toBe(0);
  });

  it('anything else is refused', () => {
    for (const b of [null, 'on', {}, { on: 1 }, { reset: false }, { reset: true, on: true }, { on: true, reset: true }]) expect(switchHolders(1, b)).toBeNull();
  });
});
