import { it } from 'vitest';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Its own 4.8 s, 3.2 s of it used: named (in another file, so another worker).
it('uses 66% of its own limit', async () => {
  await wait(3_200);
}, 4_800);

// The same wait under a longer limit: not named.
it('has room', async () => {
  await wait(3_200);
}, 40_000);
