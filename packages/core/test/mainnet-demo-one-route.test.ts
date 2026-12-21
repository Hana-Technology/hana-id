// The demo describes at most one Sodax bridge or swap per request (the popup shows all of it): a request carrying two
// is refused, two swaps, two bridges or one of each, here as a Stellar request with two Sodax deposit operations.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as deposit from '../src/sodax-deposit.ts';
import { assessMainnetDemo, fixedMainnetDemoPrices } from '../src/mainnet-demo.ts';
import { NOW, SDK_FIXTURES, WALLETS, depositOp, scArgs, type StellarCall, stellarSubject } from './sodax-subjects.ts';

const stellarOf = (kind: 'swaps' | 'bridges') => SDK_FIXTURES[kind].find((c) => c.chain === 'stellar' && (kind === 'bridges' || c.fee === 'none'))!;
const op = (c: { tx: unknown }) => depositOp(scArgs(c.tx as StellarCall));
const assess = (ops: ReturnType<typeof op>[]) => assessMainnetDemo(stellarSubject(ops), NOW, fixedMainnetDemoPrices(), { wallets: WALLETS });

afterEach(() => vi.restoreAllMocks());
const WORDS = 'Journear can’t tell how much this moves (more than one bridge or swap in a request), so the mainnet demo won’t sign it';

describe('more than one bridge or swap in a request', () => {
  it('one alone is read; two of any kind are refused, in the reader’s words', () => {
    const swap = stellarOf('swaps');
    const bridge = stellarOf('bridges');
    expect([swap, bridge].every(Boolean)).toBe(true);
    for (const one of [swap, bridge]) expect(assess([op(one)]).ok, one.name).toBe(true);
    for (const [name, pair] of [['two swaps', [swap, swap]], ['two bridges', [bridge, bridge]], ['a swap and a bridge', [swap, bridge]], ['a bridge and a swap', [bridge, swap]]] as const) {
      const r = assess(pair.map(op));
      expect(r.ok, name).toBe(false);
      if (!r.ok) expect([r.reason, r.message], name).toEqual(['mainnet_demo_unknown_call', 'Journear can’t tell how much this moves (more than one bridge or swap in a request), so the mainnet demo won’t sign it']);
    }
  });

  it('the demo’s own count refuses them even if the shared reader didn’t (its `anotherRoute` dropped here)', () => {
    const real = deposit.readSodaxStellarDeposit;
    vi.spyOn(deposit, 'readSodaxStellarDeposit').mockImplementation((tx, pass, index, signer, options) => real(tx, pass, index, signer, { ...options, anotherRoute: false }));
    const swap = stellarOf('swaps');
    const bridge = stellarOf('bridges');
    for (const pair of [[swap, swap], [bridge, bridge], [swap, bridge], [bridge, swap]]) {
      const r = assess(pair.map(op));
      expect(r.ok ? 'ok' : [r.reason, r.message], pair.map((c) => c.name).join(' + ')).toEqual(['mainnet_demo_unknown_call', WORDS]);
    }
    expect(vi.mocked(deposit.readSodaxStellarDeposit)).toHaveBeenCalled();
  });
});
