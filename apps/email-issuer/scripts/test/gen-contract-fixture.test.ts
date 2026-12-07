// The contract fixture is deterministic (tokens review N2): regenerated in memory, it equals the committed file, so the
// contract's tests always run tokens the issuer's current code mints.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FIXTURE_PATH, build, testRsaJwk } from '../gen-contract-fixture.ts';

describe('gen-contract-fixture', () => {
  // One derivation (about 0.2 s of BigInt arithmetic; it was two, the test's whole time, 5 s and more on a loaded
  // machine): "the same every time" is the committed fixture's key, made by an earlier run.
  it('derives the same test key every time, and a valid one', () => {
    const a = testRsaJwk();
    const committed = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as { n: string; e: string };
    expect([a.n, a.e]).toEqual([committed.n, committed.e]);
    expect(Buffer.from(a.n!, 'base64url')).toHaveLength(256);
    expect(a.e).toBe('AQAB');
    const int = (v: string) => BigInt(`0x${Buffer.from(v, 'base64url').toString('hex')}`);
    expect(int(a.p!) * int(a.q!)).toBe(int(a.n!));
    expect((int(a.d!) * 65537n) % ((int(a.p!) - 1n) * (int(a.q!) - 1n))).toBe(1n);
  });

  it('regenerates exactly the committed issuer_tokens_fixture.json', async () => {
    const committed = readFileSync(FIXTURE_PATH, 'utf8');
    expect(`${JSON.stringify(await build(), null, 2)}\n`).toBe(committed);
  }, 60_000);
});
