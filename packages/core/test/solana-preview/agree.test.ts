// The agreement rule of the Solana test run (D1104; plan §3.2's table), every row as a pure-function test: one
// answer alone is never shown, slots too far apart are "unavailable", a fail and a success "disagree", two fails
// "would fail" (the error kept only when the same), two matching successes "the run", two differing successes one
// retry at the later slot and then "disagree".
import { describe, expect, it } from 'vitest';
import { SOLANA_FUNDS_ERRORS, SOLANA_MAX_SLOT_GAP, agreeSolanaReads, sameAccount, sameAccounts, solanaFailWhy } from '../../src/solana-preview/agree.ts';
import type { SolanaProviderRead } from '../../src/solana-preview/types.ts';
import { AMOUNT, FEE, OTHER_START, START, acct, okSim, read } from './fixtures.ts';

const down = (why: 'timeout' | 'network' | 'refused' | 'malformed' | 'chain' | 'unsupported' | 'stale'): SolanaProviderRead => ({ kind: 'unavailable', why });
const fails = (err: string, o: Parameters<typeof read>[0] = {}) => read({ ...o, simulation: { ok: false, err } });
const both = (a: SolanaProviderRead, b: SolanaProviderRead, retried = false) => [agreeSolanaReads(a, b, retried), agreeSolanaReads(b, a, retried)];

describe('row 1: either failed, timed out, was rate-limited, answered out of shape, or is not devnet: unavailable', () => {
  it.each(['timeout', 'network', 'refused', 'malformed', 'chain', 'unsupported', 'stale'] as const)('%s on one side, whatever the other says', (why) => {
    for (const other of [read(), fails('"BlockhashNotFound"'), down('network')]) {
      expect(agreeSolanaReads(down(why), other, false)).toEqual({ kind: 'unavailable', why });
      if (other.kind !== 'unavailable') expect(agreeSolanaReads(other, down(why), false)).toEqual({ kind: 'unavailable', why });
    }
  });

  it('also on the retry', () => {
    expect(agreeSolanaReads(read(), down('refused'), true)).toEqual({ kind: 'unavailable', why: 'refused' });
  });
});

describe('row 1: more than 32 slots apart: unavailable (stale), never "disagree"', () => {
  it('the runs’ slots', () => {
    for (const r of both(read({ slot: 1002 }), read({ slot: 1002 + SOLANA_MAX_SLOT_GAP + 1, before: [acct(1n), acct(2n)] }))) expect(r).toEqual({ kind: 'unavailable', why: 'stale' });
  });

  it('the reads before', () => {
    for (const r of both(read({ beforeSlot: 1000 }), read({ beforeSlot: 1000 + SOLANA_MAX_SLOT_GAP + 1, slot: 1035 }))) expect(r).toEqual({ kind: 'unavailable', why: 'stale' });
  });

  it('exactly 32 apart still compares', () => {
    expect(agreeSolanaReads(read({ beforeSlot: 1000, slot: 1002 }), read({ beforeSlot: 1032, slot: 1034 }), false)).toMatchObject({ kind: 'run', slot: 1034 });
  });
});

describe('row 2: one says it fails, the other that it succeeds: disagree', () => {
  it('either way round, with or without the retry', () => {
    for (const retried of [false, true]) for (const r of both(read(), fails('"BlockhashNotFound"'), retried)) expect(r).toEqual({ kind: 'disagree' });
  });
});

describe('row 3: both say it fails: would fail, the error kept only when both give the same', () => {
  it.each(SOLANA_FUNDS_ERRORS)('the same funds error %s: would fail for want of funds', (err) => {
    for (const r of both(fails(err), fails(err))) expect(r).toEqual({ kind: 'would_fail', why: 'funds', err });
  });

  it('the same other error (a blockhash the cluster doesn’t know, a recipient below the rent minimum)', () => {
    for (const err of ['"BlockhashNotFound"', '{"InsufficientFundsForRent":{"account_index":1}}']) for (const r of both(fails(err), fails(err))) expect(r).toEqual({ kind: 'would_fail', why: 'other', err });
  });

  it('two different errors: would fail with no reason, even when one is a funds error', () => {
    for (const r of both(fails('"InsufficientFundsForFee"'), fails('"BlockhashNotFound"'))) expect(r).toEqual({ kind: 'would_fail', why: 'other' });
    for (const r of both(fails('"InsufficientFundsForFee"'), fails('"AccountNotFound"'))) expect(r).toEqual({ kind: 'would_fail', why: 'other' });
  });

  it('their accounts before need not match (a failed run moves nothing)', () => {
    expect(agreeSolanaReads(fails('"AccountNotFound"', { before: [null, acct(1n)] }), fails('"AccountNotFound"', { before: [null, acct(2n)] }), false)).toEqual({ kind: 'would_fail', why: 'funds', err: '"AccountNotFound"' });
  });

  it('solanaFailWhy: only the user’s own funds are "funds"', () => {
    expect(SOLANA_FUNDS_ERRORS.map(solanaFailWhy)).toEqual(['funds', 'funds', 'funds']);
    for (const other of ['"BlockhashNotFound"', '{"InstructionError":[0,{"Custom":0}]}', '{"InstructionError":[1,{"Custom":1}]}', '{"InsufficientFundsForRent":{"account_index":0}}', '"AlreadyProcessed"']) expect(solanaFailWhy(other)).toBe('other');
  });
});

describe('row 4: both succeed with every watched account the same before and after: the run', () => {
  it('the run, at the later slot, with the accounts, the starting balances and the fee', () => {
    const [r] = both(read({ slot: 1002 }), read({ slot: 1005 }));
    expect(r).toEqual({ kind: 'run', slot: 1005, before: [acct(START), acct(OTHER_START)], after: [acct(START - AMOUNT - FEE), acct(OTHER_START + AMOUNT)], pre: [START, OTHER_START, 1n], fee: FEE });
  });

  it('a missing account on both sides is the same; providers that give no starting balances or fee agree on that', () => {
    const r = agreeSolanaReads(read({ before: [acct(START), null], simulation: okSim(undefined, null, null) }), read({ before: [acct(START), null], simulation: okSim(undefined, null, null) }), false);
    expect(r).toMatchObject({ kind: 'run', pre: null, fee: null });
  });
});

describe('row 5: both succeed and anything differs: one retry at the later slot, then disagree', () => {
  const differing: [string, SolanaProviderRead][] = [
    ['a balance before', read({ before: [acct(START + 1n), acct(OTHER_START)] })],
    ['an owner before', read({ before: [acct(START, { owner: 'Stake11111111111111111111111111111111111111' }), acct(OTHER_START)] })],
    ['data before', read({ before: [acct(START), acct(OTHER_START, { data: 'AA==' })] })],
    ['the executable flag before', read({ before: [acct(START), acct(OTHER_START, { executable: true })] })],
    ['an account missing before', read({ before: [acct(START), null] })],
    ['a balance after', read({ simulation: okSim([acct(START - AMOUNT - FEE - 1n), acct(OTHER_START + AMOUNT)]) })],
    ['an account missing after', read({ simulation: okSim([null, acct(OTHER_START + AMOUNT)]) })],
    ['data after', read({ simulation: okSim([acct(START - AMOUNT - FEE, { data: 'AQ==' }), acct(OTHER_START + AMOUNT)]) })],
    ['the starting balances', read({ simulation: okSim(undefined, [START + 5n, OTHER_START, 1n]) })],
    ['starting balances given by one only', read({ simulation: okSim(undefined, null) })],
    ['the fee', read({ simulation: okSim(undefined, undefined, FEE + 1n) })],
  ];

  it.each(differing)('%s: retry at the latest of all four slots', (_, other) => {
    const a = read({ beforeSlot: 1000, slot: 1004 });
    const b = { ...other, beforeSlot: 1003, slot: 1006 } as SolanaProviderRead;
    for (const r of both(a, b)) expect(r).toEqual({ kind: 'retry', minContextSlot: 1006 });
  });

  it.each(differing)('%s, on the retry: disagree, never another retry', (_, other) => {
    for (const r of both(read(), other, true)) expect(r).toEqual({ kind: 'disagree' });
  });

  it('the retry’s slot is the later reading’s even when only a read before was later', () => {
    expect(agreeSolanaReads(read({ beforeSlot: 1010, slot: 1010 }), read({ beforeSlot: 1000, slot: 1001, before: [acct(1n), acct(2n)] }), false)).toEqual({ kind: 'retry', minContextSlot: 1010 });
  });
});

describe('the comparisons', () => {
  it('sameAccount: missing only equals missing; every field counts', () => {
    expect(sameAccount(null, null)).toBe(true);
    expect(sameAccount(null, acct(0n))).toBe(false);
    expect(sameAccount(acct(1n), acct(1n))).toBe(true);
    expect(sameAccount(acct(1n), acct(2n))).toBe(false);
    expect(sameAccounts([acct(1n)], [acct(1n), acct(1n)])).toBe(false);
  });

  it('pure: the inputs are untouched, and the same inputs give the same answer', () => {
    const a = Object.freeze(read());
    const b = Object.freeze(read({ slot: 1003 }));
    const snapshot = JSON.stringify([a, b], (_, v) => (typeof v === 'bigint' ? v.toString() : v));
    expect(agreeSolanaReads(a, b, false)).toEqual(agreeSolanaReads(a, b, false));
    expect(JSON.stringify([a, b], (_, v) => (typeof v === 'bigint' ? v.toString() : v))).toBe(snapshot);
  });
});
