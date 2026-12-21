// The source refuses, when it is made, a chain whose round wouldn't fit that chain's lowest provider cap. No listed
// chain is such a chain, so a test-only profile stands in (the limits module mocked): Sonic testnet with a limit
// whose round (17,700,000 + 2 × 6,700,000) is over 31,000,000, though it would fit under 50,000,000 elsewhere.
import { describe, expect, it, vi } from 'vitest';
import { fakeEndpoint, sonicWorld, world } from './fake-node.ts';

vi.mock('../../src/evm-preview/limits.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/evm-preview/limits.ts')>();
  const big = Object.freeze({ blockSeconds: 12, maxTxGas: 17_700_000n, family: 'sonic' as const });
  const candidates = Object.freeze({ ...real.PREVIEW_CANDIDATE_CHAINS, 14601: big, 999_001: Object.freeze({ ...big, family: 'ethereum' as const }) });
  return { ...real, PREVIEW_CANDIDATE_CHAINS: candidates, isPreviewCandidateChain: (id: number) => Object.hasOwn(candidates, id) };
});

const { previewSource } = await import('../../src/evm-preview/source.ts');

describe('the room for a round, checked when the source is made', () => {
  it('a profile whose round is over its chain’s provider cap is refused; the same limit under the 50,000,000 cap is not', () => {
    const sonic: [ReturnType<typeof fakeEndpoint>, ReturnType<typeof fakeEndpoint>] = [fakeEndpoint('https://a.example', sonicWorld()), fakeEndpoint('https://b.example', sonicWorld())];
    expect(() => previewSource({ chainId: 14601, endpoints: sonic, probeCandidate: true })).toThrow('leaves no room for the reads');
    const other: [ReturnType<typeof fakeEndpoint>, ReturnType<typeof fakeEndpoint>] = [fakeEndpoint('https://a.example', world()), fakeEndpoint('https://b.example', world())];
    expect(() => previewSource({ chainId: 999_001, endpoints: other, probeCandidate: true })).not.toThrow();
    // No call was made: refused before any run.
    expect([...sonic, ...other].flatMap((e) => e.bodies)).toEqual([]);
  });
});
