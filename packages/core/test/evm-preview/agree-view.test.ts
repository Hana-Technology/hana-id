// The agreement rule and the view, with seeded property tests (no new dependency): an estimate never claims more
// certainty than it has. Every successful agreed run's every change is a row or the run isn't shown as rows; a failure
// is never "nothing found"; one answer alone is never shown; any difference between two answers is "disagree".
import { describe, expect, it } from 'vitest';
import type { DecodedApproval } from '../../src/decode/request.ts';
import { type ApprovalSummary, type SummaryMovement, summarizeApproval } from '../../src/decode/summary.ts';
import { agreeRuns, sameDeltas } from '../../src/evm-preview/agree.ts';
import type { AssetDelta, PreviewRun } from '../../src/evm-preview/types.ts';
import { type EstimatedMovement, NO_PREVIEW, type PreviewView, previewKind, previewView, previewWanted } from '../../src/evm-preview/view.ts';
import { CHAIN, LISTED_USDC, UNLISTED, USER, txOf } from './fake-node.ts';

/** Base Sepolia's listed USDC, EIP-55 checksummed, as the engine reports token addresses. */
const USDC_CHECKSUMMED = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';

/** A seeded generator (mulberry32). */
function prng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const big = () => [0n, 1n, 10n ** 6n, 10n ** 18n, BigInt(int(1_000_000)), (1n << 255n) + BigInt(int(9))][int(6)] as bigint;
  return { next, int, big, pick: <T,>(xs: readonly T[]): T => xs[int(xs.length)] as T };
}
type Rng = ReturnType<typeof prng>;

const TOKENS = [LISTED_USDC, UNLISTED, USDC_CHECKSUMMED, '0x4444444444444444444444444444444444444444', '0x808456652fdb597867f38412077a9182bf77359f'];

function randomRun(r: Rng): PreviewRun {
  switch (r.int(6)) {
    case 0:
      return { kind: 'unavailable', why: r.pick(['timeout', 'network', 'unsupported', 'refused', 'malformed', 'chain', 'stale'] as const) };
    case 1:
      return { kind: 'disagree' };
    case 2:
      return { kind: 'too_many', baseBlock: BigInt(r.int(3)) };
    case 3:
      return { kind: 'reverted', baseBlock: BigInt(r.int(3)), why: r.pick(['revert', 'out_of_gas', 'insufficient_funds'] as const), ...(r.int(2) ? { reason: r.pick(['nope', 'late']) } : {}) };
    default: {
      const deltas: AssetDelta[] = [{ asset: { kind: 'native' }, before: r.big(), after: r.big() }];
      for (const t of new Set(Array.from({ length: r.int(4) }, () => r.pick(TOKENS.slice(0, 2).concat(TOKENS.slice(3)))))) deltas.push({ asset: { kind: 'erc20', token: t }, before: r.big(), after: r.int(3) ? r.big() : deltas.length ? r.big() : 0n });
      return { kind: r.int(4) === 0 ? 'partial' : 'ok', permissions: [], items: [], counts: [], baseBlock: BigInt(r.int(3)), gasUsed: BigInt(r.int(3)), feePaidWei: BigInt(r.int(3)) * 1000n, deltas };
    }
  }
}

/** A copy of `run` with one thing changed (never the same run). */
function perturb(run: PreviewRun, r: Rng): PreviewRun {
  if (run.kind === 'ok' || run.kind === 'partial') {
    const i = r.int(run.deltas.length);
    switch (r.int(6)) {
      case 5:
        // The same balances, but one provider's logs showed a change the engine doesn't measure and the other's didn't.
        return { ...run, kind: run.kind === 'ok' ? 'partial' : 'ok' };
      case 0:
        return { ...run, gasUsed: run.gasUsed + 1n };
      case 1:
        return { ...run, feePaidWei: run.feePaidWei + 1n };
      case 2:
        return { ...run, baseBlock: run.baseBlock + 1n };
      case 3:
        return { ...run, deltas: run.deltas.map((d, j) => (j === i ? { ...d, after: d.after + 1n } : d)) };
      default:
        return { ...run, deltas: [...run.deltas, { asset: { kind: 'erc20', token: '0x9999999999999999999999999999999999999999' }, before: 0n, after: 0n }] };
    }
  }
  if (run.kind === 'reverted' || run.kind === 'too_many') return { ...run, baseBlock: run.baseBlock + 1n };
  return { kind: 'ok', permissions: [], items: [], counts: [], baseBlock: 0n, gasUsed: 0n, feePaidWei: 0n, deltas: [] };
}

describe('agreeRuns', () => {
  it('two identical runs: that run (order of assets aside)', () => {
    const r = prng(1);
    for (let i = 0; i < 500; i++) {
      const a = randomRun(r);
      if (a.kind === 'unavailable' || a.kind === 'disagree') continue;
      const b = a.kind === 'ok' || a.kind === 'partial' ? { ...a, deltas: [...a.deltas].reverse() } : { ...a };
      expect(agreeRuns(a, b)).toEqual(a);
    }
  });

  it('property: any one difference never yields a run with rows; one answer alone is never shown', () => {
    const r = prng(2);
    for (let i = 0; i < 2000; i++) {
      const a = randomRun(r);
      const b = perturb(a, r);
      for (const [x, y] of [[a, b], [b, a]] as const) {
        const out = agreeRuns(x, y);
        expect(out.kind === 'ok' || out.kind === 'partial' || out.kind === 'reverted' || out.kind === 'too_many', JSON.stringify([x.kind, y.kind])).toBe(false);
        if (x.kind === 'unavailable' || y.kind === 'unavailable') expect(out.kind).toBe('unavailable');
      }
    }
  });

  it('property: symmetric in kind; ok only when gas, fee and every balance are the same', () => {
    const r = prng(3);
    for (let i = 0; i < 2000; i++) {
      const a = randomRun(r);
      const b = r.int(3) ? randomRun(r) : a;
      const ab = agreeRuns(a, b);
      const ba = agreeRuns(b, a);
      expect(ab.kind).toBe(ba.kind);
      if (ab.kind === 'ok' || ab.kind === 'partial') {
        expect((a.kind === 'ok' || a.kind === 'partial') && a.kind === b.kind && a.gasUsed === b.gasUsed && a.feePaidWei === b.feePaidWei && sameDeltas(a.deltas, b.deltas)).toBe(true);
        expect(ab.kind).toBe(a.kind);
      }
    }
  });

  it('both fail: would fail, generic when the reasons differ', () => {
    const f = (why: 'revert' | 'insufficient_funds', reason?: string): PreviewRun => ({ kind: 'reverted', baseBlock: 1n, why, ...(reason ? { reason } : {}) });
    expect(agreeRuns(f('insufficient_funds'), f('insufficient_funds'))).toEqual(f('insufficient_funds'));
    expect(agreeRuns(f('insufficient_funds'), f('revert', 'x'))).toEqual(f('revert'));
    expect(agreeRuns(f('revert', 'x'), f('revert', 'y'))).toEqual(f('revert'));
  });

  it('sameDeltas refuses repeated assets', () => {
    const d: AssetDelta = { asset: { kind: 'native' }, before: 1n, after: 2n };
    expect(sameDeltas([d, d], [d, d])).toBe(false);
    expect(sameDeltas([d], [d])).toBe(true);
  });
});

// Summaries from the real decoder, for the requests the preview runs beside in phase 1.
const decoded = (tx = txOf()): DecodedApproval => ({ kind: 'evm_tx', chainId: CHAIN, tx });
const UNKNOWN_CALL = decoded(txOf({ data: '0xdeadbeef', value: 0n }));
const MAYBE_MORE = decoded(txOf({ data: '0xdeadbeef', value: 10n ** 17n }));
const COIN_SEND = decoded(txOf({ data: '0x', value: 10n ** 17n }));
const summary = (d: DecodedApproval): ApprovalSummary => Object.freeze(summarizeApproval(d, { address: USER }));

const SOFT_WORDS = /\b(safe|verified|no risk|secure)\b/iu;

describe('previewView', () => {
  it('the request shapes: no card, a "maybe more" card (phase 1: the estimate); an exact card (phase 5: the double-check); another request: no preview', () => {
    expect(summary(UNKNOWN_CALL).movements).toBeUndefined();
    expect(summary(MAYBE_MORE).movements?.[0]?.maybeMore).toBe(true);
    expect(previewWanted(summary(UNKNOWN_CALL), UNKNOWN_CALL, [CHAIN])).toBe(true);
    expect(previewWanted(summary(MAYBE_MORE), MAYBE_MORE, [CHAIN])).toBe(true);
    expect(previewKind(summary(UNKNOWN_CALL), UNKNOWN_CALL, [CHAIN])).toBe('estimate');
    expect(previewKind(summary(MAYBE_MORE), MAYBE_MORE, [CHAIN])).toBe('estimate');
    expect(previewKind(summary(COIN_SEND), COIN_SEND, [CHAIN])).toBe('check');
    expect(previewKind(summary(COIN_SEND), COIN_SEND, [])).toBeNull();
    expect(previewWanted(summary(UNKNOWN_CALL), UNKNOWN_CALL, [])).toBe(false); // the switch's list doesn't name it
    const creation = decoded(txOf({ to: null }));
    expect(previewWanted(summary(creation), creation, [CHAIN])).toBe(false);
    const mainnet: DecodedApproval = { kind: 'evm_tx', chainId: 8453, tx: txOf({ chainId: 8453n }) };
    expect(previewWanted(summary(mainnet), mainnet, [8453])).toBe(false);
    expect(previewView(summary(COIN_SEND), COIN_SEND, { kind: 'disagree' }).lines).toEqual([{ level: 'warning', code: 'disagree' }]);
    expect(previewView(summary(mainnet), mainnet, { kind: 'disagree' })).toBe(NO_PREVIEW);
  });

  it('each outcome', () => {
    const s = summary(UNKNOWN_CALL);
    const v = (run: PreviewRun | 'loading') => previewView(s, UNKNOWN_CALL, run);
    expect(v('loading')).toEqual({ basis: 'estimate', complete: false, rows: [], permissions: [], lines: [{ level: 'muted', code: 'loading' }] });
    expect(v({ kind: 'unavailable', why: 'network' }).lines).toEqual([{ level: 'muted', code: 'unavailable' }]);
    expect(v({ kind: 'disagree' }).lines).toEqual([{ level: 'warning', code: 'disagree' }]);
    expect(v({ kind: 'too_many', baseBlock: 1n }).lines).toEqual([{ level: 'warning', code: 'too_many' }]);
    expect(v({ kind: 'reverted', baseBlock: 1n, why: 'revert', reason: 'nope' })).toEqual({ basis: 'estimate', complete: false, rows: [], permissions: [], lines: [{ level: 'warning', code: 'would_fail' }], reason: 'nope' });
    expect(v({ kind: 'reverted', baseBlock: 1n, why: 'insufficient_funds' }).lines).toEqual([{ level: 'warning', code: 'would_fail_funds' }]);
    const E = 10n ** 18n;
    const ok = v({ kind: 'ok', permissions: [], items: [], counts: [], baseBlock: 1n, gasUsed: 1n, feePaidWei: 7n, deltas: [
      { asset: { kind: 'native' }, before: E, after: E - 7n },
      { asset: { kind: 'erc20', token: UNLISTED }, before: 5n, after: 9n },
      { asset: { kind: 'erc20', token: USDC_CHECKSUMMED }, before: 50n, after: 25n },
    ] });
    expect(ok.lines).toEqual([]);
    expect(ok.complete).toBe(true);
    expect(ok.rows).toEqual([
      { basis: 'estimate', complete: true, direction: 'out', chain: 'evm', token: { kind: 'listed', symbol: 'USDC', id: USDC_CHECKSUMMED, decimals: 6 }, units: 25n },
      { basis: 'estimate', complete: true, direction: 'in', chain: 'evm', token: { kind: 'unlisted', id: UNLISTED }, units: 4n },
    ]);
    // Only the fee: nothing found (quiet).
    expect(v({ kind: 'ok', permissions: [], items: [], counts: [], baseBlock: 1n, gasUsed: 1n, feePaidWei: 7n, deltas: [{ asset: { kind: 'native' }, before: E, after: E - 7n }] }).lines).toEqual([{ level: 'muted', code: 'nothing_found' }]);
  });

  it('more leaving than a "maybe more" card says: danger, first; fewer out or more in: nothing', () => {
    const s = summary(MAYBE_MORE);
    const value = 10n ** 17n;
    const E = 10n ** 18n;
    const run = (nativeOut: bigint, tokenOut = 0n): PreviewRun => ({ kind: 'ok', permissions: [], items: [], counts: [], baseBlock: 1n, gasUsed: 1n, feePaidWei: 3n, deltas: [
      { asset: { kind: 'native' }, before: E, after: E - nativeOut - 3n },
      { asset: { kind: 'erc20', token: LISTED_USDC }, before: 100n, after: 100n - tokenOut },
    ] });
    expect(previewView(s, MAYBE_MORE, run(value)).lines).toEqual([]);
    expect(previewView(s, MAYBE_MORE, run(value - 1n)).lines).toEqual([]);
    expect(previewView(s, MAYBE_MORE, run(value + 1n)).lines).toEqual([{ level: 'danger', code: 'more_leaving' }]);
    expect(previewView(s, MAYBE_MORE, run(value, 1n)).lines).toEqual([{ level: 'danger', code: 'more_leaving' }]);
    expect(previewView(s, MAYBE_MORE, run(value, -5n)).lines).toEqual([]); // an inflow
    // Without a card there is nothing to compare: the red line above already says Journear can't check it.
    expect(previewView(summary(UNKNOWN_CALL), UNKNOWN_CALL, run(value + 1n)).lines).toEqual([]);
  });

  it('property: an estimate never claims more certainty than it has', () => {
    const r = prng(4);
    for (let i = 0; i < 3000; i++) {
      const d = r.int(2) ? UNKNOWN_CALL : MAYBE_MORE;
      const s = summary(d);
      const snapshot = JSON.stringify(s);
      const run = randomRun(r);
      const view: PreviewView = previewView(s, d, run);
      // The summary is never changed (it is frozen, and equal afterwards).
      expect(JSON.stringify(s)).toBe(snapshot);
      const codes = view.lines.map((l) => l.code);
      // Every row is an estimate, and rows only from a successful run.
      for (const row of view.rows) expect(row.basis).toBe('estimate');
      // Complete only for a complete successful run (these calls' selectors don't force partial), and every row says
      // the same as its view.
      expect(view.complete).toBe(run.kind === 'ok');
      for (const row of view.rows) expect(row.complete).toBe(view.complete);
      if (run.kind !== 'ok' && run.kind !== 'partial') expect(view.rows).toEqual([]);
      // A partial run always says not every change was measured, and is never "nothing found".
      if (run.kind === 'partial') {
        expect(codes).toContain('not_measured');
        expect(codes).not.toContain('nothing_found');
      } else expect(codes).not.toContain('not_measured');
      // "Nothing found" only for a complete successful run with no change; never beside a warning or a row.
      if (codes.includes('nothing_found')) {
        expect(run.kind).toBe('ok');
        expect(view.rows).toEqual([]);
        expect(view.lines).toHaveLength(1);
      }
      // A failure, a disagreement, too many and unavailable each give exactly their line.
      const expected = { unavailable: 'unavailable', disagree: 'disagree', too_many: 'too_many' } as const;
      if (run.kind in expected) expect(codes).toEqual([expected[run.kind as keyof typeof expected]]);
      if (run.kind === 'reverted') expect(codes).toEqual([run.why === 'insufficient_funds' ? 'would_fail_funds' : 'would_fail']);
      // Completeness: every changed balance (the coin apart from the fee) is exactly one row, the right size and way.
      if (run.kind === 'ok' || run.kind === 'partial') {
        const changed = run.deltas
          .map((x) => ({ x, change: x.after - x.before + (x.asset.kind === 'native' ? run.feePaidWei : 0n) }))
          .filter((c) => c.change !== 0n);
        expect(view.rows).toHaveLength(changed.length);
        for (const { x, change } of changed) {
          const row = view.rows.find((m) => (x.asset.kind === 'native' ? m.token.kind === 'native' : m.token.kind !== 'native' && m.token.id.toLowerCase() === x.asset.token.toLowerCase()));
          expect(row).toBeDefined();
          expect(row?.units).toBe(change < 0n ? -change : change);
          expect(row?.direction).toBe(change < 0n ? 'out' : 'in');
        }
        expect(codes.includes('nothing_found')).toBe(run.kind === 'ok' && changed.length === 0);
      }
      // Lines in order: danger, warning, quiet.
      const order = view.lines.map((l) => ({ danger: 0, warning: 1, muted: 2 })[l.level]);
      expect([...order].sort()).toEqual(order);
      // No reassuring words anywhere in what the view carries.
      expect(JSON.stringify(view, (_, v) => (typeof v === 'bigint' ? v.toString() : v))).not.toMatch(SOFT_WORDS);
    }
  });

  it('an estimate can\'t be put among the exact rows (types), and NO_PREVIEW is frozen', () => {
    const est: EstimatedMovement = { basis: 'estimate', complete: true, direction: 'out', chain: 'evm', token: { kind: 'unlisted', id: UNLISTED }, units: 1n };
    // @ts-expect-error an estimate is not an exact movement
    const exact: SummaryMovement = est;
    void exact;
    // @ts-expect-error nor can it go into a summary's movements
    const s: ApprovalSummary = { ...summary(UNKNOWN_CALL), movements: [est] };
    void s;
    expect(Object.isFrozen(NO_PREVIEW) && Object.isFrozen(NO_PREVIEW.rows) && Object.isFrozen(NO_PREVIEW.lines)).toBe(true);
  });

  it('a token is named only from Journear\'s list for that chain and contract', () => {
    const s = summary(UNKNOWN_CALL);
    const run = (token: string): PreviewRun => ({ kind: 'ok', permissions: [], items: [], counts: [], baseBlock: 1n, gasUsed: 1n, feePaidWei: 0n, deltas: [{ asset: { kind: 'native' }, before: 1n, after: 1n }, { asset: { kind: 'erc20', token }, before: 0n, after: 1n }] });
    // Sepolia's USDC address on Base Sepolia is not Base Sepolia's USDC.
    expect(previewView(s, UNKNOWN_CALL, run('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238')).rows[0]?.token).toEqual({ kind: 'unlisted', id: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' });
    expect(previewView(s, UNKNOWN_CALL, run(TOKENS[2] as string)).rows[0]?.token).toMatchObject({ kind: 'listed', symbol: 'USDC', decimals: 6 });
  });
});
