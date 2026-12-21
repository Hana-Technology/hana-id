// The payout switch turned off, for a deposit made on Sui: with REVIEWED_SODAX_SOLANA_PAYOUTS false, a Sui deposit
// that pays out on Solana is never signed, even with every entry live (Solana's own included, as a source); a payout
// on any other network is unchanged. Offline only: the review predicate gets test records.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as reviews from '../src/reviewed-programs.ts';
import { liveSolanaRoute } from '../src/solana/sodax-entry.ts';
import { REVIEWED_SODAX_SOLANA_PAYOUTS } from '../src/sodax-hub-assets.ts';
import { liveSuiDeposit, liveSuiRoute } from '../src/sui/sodax.ts';

vi.mock('../src/sodax-hub-assets.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/sodax-hub-assets.ts')>()), REVIEWED_SODAX_SOLANA_PAYOUTS: false }));

const date = '2026-12-21';
const sha = 'ab'.repeat(32);
const real = reviews.liveReviewedCalls;
/** Forces exactly `ids` live (signed, waiting on nothing), through the one live lookup. */
function live(ids: readonly string[]): void {
  const list = reviews.REVIEWED_PROGRAMS.map((e) =>
    ids.includes(e.id) ? { ...e, waitsOn: [], review: { signer: reviews.PROGRAM_SIGNER, date, note: reviews.reviewNotePath(e, date), noteSha256: sha, decision: 'D1', entry: e.id, program: e.program, code: e.code } } : e,
  );
  const notes = Object.fromEntries(list.map((e) => [reviews.reviewNotePath(e, date), sha]));
  vi.spyOn(reviews, 'liveReviewedCalls').mockImplementation((chain, program) => real(chain, program, list, notes));
}
afterEach(() => vi.restoreAllMocks());

describe('a Sui deposit paying out on Solana, the payout switch off', () => {
  it('the switch is off here, and Solana’s entries still exist as sources', () => {
    expect(REVIEWED_SODAX_SOLANA_PAYOUTS).toBe(false);
    expect(reviews.REVIEWED_PROGRAMS.filter((e) => e.network === 'solana').map((e) => e.id)).toEqual(['sodax-solana-swap', 'sodax-solana-bridge']);
  });

  it('refused with both ends live; other payouts unchanged', () => {
    live(reviews.REVIEWED_PROGRAMS.map((e) => e.id));
    expect(liveSuiDeposit('swap')).toBe(true);
    expect(liveSuiDeposit('bridge')).toBe(true);
    for (const reading of ['swap', 'bridge'] as const) {
      expect(liveSuiRoute(reading, 'Solana'), reading).toBe(false);
      expect(liveSuiRoute(reading, 'Base'), reading).toBe(true);
      expect(liveSuiRoute(reading, 'Stellar'), reading).toBe(true);
      // A deposit made on Solana is not a payout there: the switch leaves it alone.
      expect(liveSolanaRoute(reading, 'Base'), reading).toBe(true);
      expect(liveSolanaRoute(reading, 'Sui'), reading).toBe(true);
    }
  });
});
