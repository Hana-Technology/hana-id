import { describe, expect, it } from 'vitest';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Vitest's own 5 s, 3.2 s of it used: named.
it('uses 64% of the default limit; 100% [a](b) <b>', async () => {
  await wait(3_200);
});

it('is quick', () => {
  expect(process.env.SLOW_FIXTURE_FAIL).toBeUndefined();
});

it.skip('is skipped', () => {});

describe('limits of their own', { timeout: 40_000 }, () => {
  it('takes its describe’s limit', async () => {
    await wait(3_200);
  });
});
