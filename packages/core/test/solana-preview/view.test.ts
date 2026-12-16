// What the Solana test run shows (D1104 point 7: silent unless something is wrong): nothing on a match or when it
// couldn't run; the red "more leaving" line with the run's row when the run is anything but the card's exact change
// (either balance, or either account itself); the amber "would fail" (its funds wording only for a funds error both gave) and "didn't agree"
// lines. Only line codes the window already words.
import { describe, expect, it } from 'vitest';
import { NO_PREVIEW } from '../../src/evm-preview/view.ts';
import type { SolanaTestRun } from '../../src/solana-preview/types.ts';
import { notAsShown, solanaTestRunView } from '../../src/solana-preview/view.ts';
import { AMOUNT, FEE, OTHER_START, START, TRANSFER, acct } from './fixtures.ts';

type Run = Extract<SolanaTestRun, { kind: 'run' }>;
const run = (o: Partial<Run> = {}): Run => ({ kind: 'run', slot: 9, before: [acct(START), acct(OTHER_START)], after: [acct(START - AMOUNT - FEE), acct(OTHER_START + AMOUNT)], pre: [START, OTHER_START, 1n], fee: FEE, ...o });
const KNOWN_CODES = ['more_leaving', 'would_fail', 'would_fail_funds', 'disagree'];

describe('silent', () => {
  it('the run matches the card: the user −amount −fee, the recipient +amount', () => {
    expect(solanaTestRunView(TRANSFER, run())).toBe(NO_PREVIEW);
    expect(notAsShown(TRANSFER, run())).toBe(false);
  });

  it('sending everything closes the account (missing after): a match, not a change of owner', () => {
    expect(solanaTestRunView(TRANSFER, run({ before: [acct(AMOUNT + FEE), acct(OTHER_START)], pre: [AMOUNT + FEE, OTHER_START, 1n], after: [null, acct(OTHER_START + AMOUNT)] }))).toBe(NO_PREVIEW);
  });

  it('the run’s own starting balance is the base: an outgoing payment between the read and the run doesn’t look like more leaving', () => {
    const busy = run({ before: [acct(START + 1_000_000n), acct(OTHER_START)] });
    expect(solanaTestRunView(TRANSFER, busy)).toBe(NO_PREVIEW);
    // Without the run's own balances, the read before is the base (and then it does).
    expect(notAsShown(TRANSFER, { ...busy, pre: null })).toBe(true);
  });

  it('unavailable, whatever the reason: nothing (Approve is never held)', () => {
    for (const why of ['timeout', 'network', 'refused', 'malformed', 'chain', 'unsupported', 'stale', 'too_large'] as const) expect(solanaTestRunView(TRANSFER, { kind: 'unavailable', why })).toBe(NO_PREVIEW);
  });
});

describe('something is wrong', () => {
  it('more leaving than the card says: the red line, with the run’s row (the fee apart)', () => {
    const v = solanaTestRunView(TRANSFER, run({ after: [acct(START - AMOUNT - FEE - 300_000_000n), acct(OTHER_START + AMOUNT)] }));
    expect(v.lines).toEqual([{ level: 'danger', code: 'more_leaving' }]);
    expect(v.rows).toEqual([{ basis: 'estimate', complete: false, direction: 'out', chain: 'solana', token: { kind: 'native', symbol: 'SOL', decimals: 9 }, units: AMOUNT + 300_000_000n }]);
    expect(v.complete).toBe(false);
  });

  it.each([
    ['less leaving than the card says (the fee lower)', [acct(START - AMOUNT), acct(OTHER_START + AMOUNT)]],
    ['money arriving instead', [acct(START + 1n), acct(OTHER_START + AMOUNT)]],
    ['the recipient getting less than the amount', [acct(START - AMOUNT - FEE), acct(OTHER_START + AMOUNT - 1n)]],
    ['the recipient getting more than the amount', [acct(START - AMOUNT - FEE), acct(OTHER_START + AMOUNT + 1n)]],
    ['the recipient’s account missing after', [acct(START - AMOUNT - FEE), null]],
  ] as [string, Run['after']][])('anything but the exact change (%s): the red line too', (_, after) => {
    expect(notAsShown(TRANSFER, run({ after }))).toBe(true);
    expect(solanaTestRunView(TRANSFER, run({ after })).lines).toEqual([{ level: 'danger', code: 'more_leaving' }]);
  });

  it('only the recipient’s side differs: the user’s row is what the card says (the amount out)', () => {
    expect(solanaTestRunView(TRANSFER, run({ after: [acct(START - AMOUNT - FEE), acct(OTHER_START + 1n)] })).rows).toEqual([
      { basis: 'estimate', complete: false, direction: 'out', chain: 'solana', token: { kind: 'native', symbol: 'SOL', decimals: 9 }, units: AMOUNT },
    ]);
  });

  it('one lamport more is more', () => {
    expect(solanaTestRunView(TRANSFER, run({ after: [acct(START - AMOUNT - FEE - 1n), acct(OTHER_START + AMOUNT)] })).lines[0]?.code).toBe('more_leaving');
  });

  it.each([
    ['its owner', { owner: 'Stake11111111111111111111111111111111111111' }],
    ['its data', { data: 'AAAA' }],
    ['its executable flag', { executable: true }],
  ])('an account itself changes (%s): the red line, the user’s or the recipient’s', (_, over) => {
    const v = solanaTestRunView(TRANSFER, run({ after: [acct(START - AMOUNT - FEE, over), acct(OTHER_START + AMOUNT)] }));
    expect(v.lines).toEqual([{ level: 'danger', code: 'more_leaving' }]);
    const w = solanaTestRunView(TRANSFER, run({ after: [acct(START - AMOUNT - FEE), acct(OTHER_START + AMOUNT, over)] }));
    expect(w.lines).toEqual([{ level: 'danger', code: 'more_leaving' }]);
  });

  it('would fail: the funds wording only for a funds error both gave', () => {
    expect(solanaTestRunView(TRANSFER, { kind: 'would_fail', why: 'funds', err: '"InsufficientFundsForFee"' }).lines).toEqual([{ level: 'warning', code: 'would_fail_funds' }]);
    expect(solanaTestRunView(TRANSFER, { kind: 'would_fail', why: 'other' }).lines).toEqual([{ level: 'warning', code: 'would_fail' }]);
    expect(solanaTestRunView(TRANSFER, { kind: 'would_fail', why: 'other' }).rows).toEqual([]);
  });

  it('disagree: the amber line, no estimate', () => {
    expect(solanaTestRunView(TRANSFER, { kind: 'disagree' })).toEqual({ basis: 'estimate', complete: false, rows: [], permissions: [], lines: [{ level: 'warning', code: 'disagree' }] });
  });

  it('only codes the window already words, never a reason text', () => {
    const views = [run({ after: [acct(0n), acct(OTHER_START)] }), { kind: 'would_fail', why: 'funds', err: '"AccountNotFound"' }, { kind: 'disagree' }].map((r) => solanaTestRunView(TRANSFER, r as SolanaTestRun));
    for (const v of views) {
      for (const l of v.lines) expect(KNOWN_CODES).toContain(l.code);
      expect(v.reason).toBeUndefined();
    }
  });
});
