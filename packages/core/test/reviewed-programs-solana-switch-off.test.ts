// The payout switch as built, turned off (piece M6d): with REVIEWED_SODAX_SOLANA_PAYOUTS false in sodax-hub-assets.ts
// and no option passed, neither the reviewed reading nor `destinationCovered` pays out on Solana. Its own file because
// the module is mocked for the whole file.
import { describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { type ProgramReview, REVIEWED_PROGRAMS, type ReviewedProgramCall, type SodaxReviewedOwn, destinationCovered, isLiveReviewedCall, reviewNotePath, sodaxReviewedReading } from '../src/reviewed-programs.ts';
import { SODAX_NETWORKS } from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_SOLANA_PAYOUTS } from '../src/sodax-hub-assets.ts';
import type { SodaxNetwork } from '../src/sodax-networks.ts';
import { type Captured, NOW, SDK_FIXTURES, WALLETS, subjectOf } from './sodax-subjects.ts';

vi.mock('../src/sodax-hub-assets.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/sodax-hub-assets.ts')>()), REVIEWED_SODAX_SOLANA_PAYOUTS: false }));

const TEST_DATE = '2026-12-15';
const TEST_HASH = 'ab'.repeat(32);
const reviewOf = (e: ReviewedProgramCall): ProgramReview => Object.freeze({ signer: 'Ting Tze Chuen', date: TEST_DATE, note: reviewNotePath(e, TEST_DATE), noteSha256: TEST_HASH, decision: 'D1', entry: e.id, program: e.program, code: e.code });
const NOTES = Object.freeze(Object.fromEntries(REVIEWED_PROGRAMS.map((e) => [reviewNotePath(e, TEST_DATE), TEST_HASH])));
const EVERY = REVIEWED_PROGRAMS.map((e) => ({ ...e, review: reviewOf(e), waitsOn: [] }));
const OWN: SodaxReviewedOwn = { ...WALLETS, sui: SDK_FIXTURES.suiUser, solana: SDK_FIXTURES.solanaUser };
const fixture = (list: readonly Captured[], name: string) => list.find((x) => x.name === name && (x.fee === undefined || x.fee === 'none'))!;
const read = (s: ApprovalSubject) => sodaxReviewedReading(decodeApprovalRequest(s), s.address, { own: OWN, nowMs: NOW, list: EVERY, notes: NOTES });
const net = (id: string) => SODAX_NETWORKS.find((n) => n.id === id) as SodaxNetwork;

describe('the switch off as built (sodax-hub-assets.ts mocked), no option passed', () => {
  it('the mock is in force: the entries were built with Solana held', () => {
    expect(REVIEWED_SODAX_SOLANA_PAYOUTS).toBe(false);
    expect(REVIEWED_PROGRAMS.find((e) => e.id === 'sodax-base-swap')!.code.some((c) => c.startsWith('sodax-solana-'))).toBe(false);
  });

  it('destinationCovered refuses Solana by default; other networks are covered', () => {
    const base = EVERY.find((e) => e.id === 'sodax-base-swap')!;
    const live = EVERY.filter((e) => isLiveReviewedCall(e, NOTES));
    expect(destinationCovered(base, net('solana'), live)).toBe(false);
    expect(destinationCovered(base, net('sui'), live)).toBe(true);
  });

  it('the reviewed reading gives no card paying out on Solana, every entry live; a card on Sui still', () => {
    for (const c of [fixture(SDK_FIXTURES.solsuiSwaps, 'Base USDC → Solana USDC'), fixture(SDK_FIXTURES.solsuiSwaps, 'Base ETH → Solana SOL'), fixture(SDK_FIXTURES.solsuiBridges, 'Base USDC → Solana USDC')]) {
      expect(read(subjectOf(c)), c.name).toBeNull();
    }
    expect(read(subjectOf(fixture(SDK_FIXTURES.solsuiSwaps, 'Base USDC → Sui USDC')))).toMatchObject({ kind: 'card', get: { network: 'sui' } });
  });
});
