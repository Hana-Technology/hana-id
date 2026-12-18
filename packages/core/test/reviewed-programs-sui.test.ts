// Sui's reviewed entries and the reviewed listing's Sui and Solana (piece M5d of the Solana and Sui mainnet plan):
// - the two entries, unsigned: on Sui mainnet's chain, the one reviewed package, nothing live by any lookup;
// - the reviewed listing: Sui as a source and a destination from the hub-asset table, Solana as a payout listing equal
//   to the mainnet demo's, and a table with no Sui row has no `sui`;
// - the `wrong_destination` handling with Base's entries live (a test list): a payout on Sui or Solana the user's
//   addresses can't receive on reads as today's window (null), never red; another user's Sui or Solana address is red
//   `someone_else` with the address whole; a chain Sodax doesn't have is still red `unchecked_chain`;
// - the card on Sui only with Sui's own entry of the same reading live and the user's own Sui address; on Solana only
//   with Solana's (piece M6d: reviewed-programs-solana.test.ts).
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { summarizeApproval } from '../src/decode/summary.ts';
import { parseSolanaAddress, parseSuiAddress } from '../src/addresses.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import {
  type ProgramReview,
  REVIEWED_PROGRAMS,
  type ReviewedProgramCall,
  type SodaxReviewedOwn,
  isLiveReviewedCall,
  liveReviewedCalls,
  reviewNotePath,
  sodaxReviewedReading,
} from '../src/reviewed-programs.ts';
import { REVIEWED_SODAX_LISTING, SODAX_HUB_ASSETS, sodaxListingOf } from '../src/sodax-hub-assets.ts';
import { SODAX_NETWORKS } from '../src/sodax-deposit.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER } from '../src/sui/codec.ts';
import { verifiedContract } from '../src/verified-contracts.ts';
import { type Captured, NOW, SDK_FIXTURES, WALLETS, baseSwapWith, evmSubject, subjectOf, swapFixture } from './sodax-subjects.ts';

const SUI_PACKAGE = '0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72';
const SUI_CHAIN = { kind: 'sui', chainIdentifier: SUI_MAINNET_CHAIN_IDENTIFIER } as const;
const SUI_USER = SDK_FIXTURES.suiUser;
const SOLANA_USER = SDK_FIXTURES.solanaUser;
const OTHER_SUI = '0x20a755d3216663a3ba2c0148d98ede2fe55a8f4d0273d2edcbe4149bf88b1f08';
const OTHER_SOLANA = '5Z6Ay5NEcbg3xhopc522sBCRXQujkTiuDRnHGfQdcnSf';

const TEST_DATE = '2026-12-15';
const TEST_HASH = 'ab'.repeat(32);
const reviewOf = (e: ReviewedProgramCall): ProgramReview => Object.freeze({ signer: 'Ting Tze Chuen', date: TEST_DATE, note: reviewNotePath(e, TEST_DATE), noteSha256: TEST_HASH, decision: 'D1', entry: e.id, program: e.program, code: e.code });
const TEST_NOTES: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(REVIEWED_PROGRAMS.map((e) => [reviewNotePath(e, TEST_DATE), TEST_HASH])));
/** The build's entries with those named signed and waiting on nothing (a test list only). */
const live = (...ids: string[]): readonly ReviewedProgramCall[] => REVIEWED_PROGRAMS.map((e) => (ids.includes(e.id) ? { ...e, review: reviewOf(e), waitsOn: [] } : e));
const BASE_ONLY = live('sodax-base-swap', 'sodax-base-bridge');
const BASE_AND_SUI = live('sodax-base-swap', 'sodax-base-bridge', 'sodax-sui-swap', 'sodax-sui-bridge');
const EVERY = live(...REVIEWED_PROGRAMS.map((e) => e.id));

const fixture = (list: readonly Captured[], name: string): Captured => {
  const c = list.find((x) => x.name === name && (x.fee === undefined || x.fee === 'none'));
  if (!c) throw new Error(`no fixture ${name}`);
  return c;
};
const TO_SUI_SWAP = fixture(SDK_FIXTURES.solsuiSwaps, 'Base USDC → Sui USDC');
const TO_SUI_SUI = fixture(SDK_FIXTURES.solsuiSwaps, 'Base ETH → Sui SUI');
const TO_SOLANA_SWAP = fixture(SDK_FIXTURES.solsuiSwaps, 'Base USDC → Solana USDC');
const TO_SUI_BRIDGE = fixture(SDK_FIXTURES.solsuiBridges, 'Base USDC → Sui USDC');
const TO_SOLANA_BRIDGE = fixture(SDK_FIXTURES.solsuiBridges, 'Base USDC → Solana USDC');

const read = (s: ApprovalSubject, own: SodaxReviewedOwn | null, list: readonly ReviewedProgramCall[]) => sodaxReviewedReading(decodeApprovalRequest(s), s.address, { own, nowMs: NOW, list, notes: TEST_NOTES });
const WITH_SUI: SodaxReviewedOwn = { ...WALLETS, sui: SUI_USER };
const WITH_ALL: SodaxReviewedOwn = { ...WALLETS, sui: SUI_USER, solana: SOLANA_USER };

describe('Sui’s two entries (piece M5d), unsigned', () => {
  const sui = REVIEWED_PROGRAMS.filter((e) => e.network === 'sui');

  it('are on Sui mainnet’s chain, call the one reviewed package (on the verified list), and are absent', () => {
    expect(sui.map((e) => e.id)).toEqual(['sodax-sui-swap', 'sodax-sui-bridge']);
    for (const e of sui) {
      expect(e.chain).toEqual(SUI_CHAIN);
      expect(e.program).toBe(SUI_PACKAGE);
      expect(verifiedContract(e.chain, e.program)?.name).toBe('Sodax Asset Manager');
      expect(e.review).toBeNull();
      expect(isLiveReviewedCall(e)).toBe(false);
      expect(Object.isFrozen(e) && Object.isFrozen(e.chain) && Object.isFrozen(e.code)).toBe(true);
    }
    // Both wait on piece M5f (the vault and window part), the swap on S1 too: signed, each is still absent.
    expect(sui.find((e) => e.reading === 'swap')!.waitsOn).toEqual(['S1', 'M5f']);
    expect(sui.find((e) => e.reading === 'bridge')!.waitsOn).toEqual(['M5f']);
    for (const e of sui) expect(isLiveReviewedCall({ ...e, review: reviewOf(e) }, TEST_NOTES), e.id).toBe(false);
    // With the waits cleared, the signed review alone makes each live: M5f is what holds them.
    for (const e of sui) expect(isLiveReviewedCall({ ...e, waitsOn: [], review: reviewOf(e) }, TEST_NOTES), e.id).toBe(true);
    expect(liveReviewedCalls(SUI_CHAIN, SUI_PACKAGE)).toEqual([]);
  });

  it('match only Sui mainnet’s chain identifier and the package’s one spelling', () => {
    expect(liveReviewedCalls(SUI_CHAIN, SUI_PACKAGE, EVERY, TEST_NOTES).map((e) => e.id)).toEqual(['sodax-sui-swap', 'sodax-sui-bridge']);
    // Another chain identifier (testnet's), another kind of chain with the same text, another spelling, version 1's
    // package (where the types live), the Config object: nothing.
    expect(liveReviewedCalls({ kind: 'sui', chainIdentifier: '69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD' }, SUI_PACKAGE, EVERY, TEST_NOTES)).toEqual([]);
    expect(liveReviewedCalls({ kind: 'stellar', networkPassphrase: SUI_MAINNET_CHAIN_IDENTIFIER }, SUI_PACKAGE, EVERY, TEST_NOTES)).toEqual([]);
    expect(liveReviewedCalls(SUI_CHAIN, SUI_PACKAGE.toUpperCase().replace('0X', '0x'), EVERY, TEST_NOTES)).toEqual([]);
    expect(liveReviewedCalls(SUI_CHAIN, '0xa17a409164d1676db71b411ab50813ba2c7dd547d2df538c699049566f1ff922', EVERY, TEST_NOTES)).toEqual([]);
    expect(liveReviewedCalls(SUI_CHAIN, '0xcb7346339340b7f8dea40fcafb70721dc2fcfa7e8626a89fd954d46c1f928b61', EVERY, TEST_NOTES)).toEqual([]);
  });

  it('a review of another entry, program or record list is no review of a Sui entry', () => {
    const swap = sui[0]!;
    const good = reviewOf(swap);
    expect(isLiveReviewedCall({ ...swap, review: good, waitsOn: [] }, TEST_NOTES)).toBe(true);
    for (const review of [{ ...good, entry: 'sodax-base-swap' }, { ...good, program: SUI_PACKAGE.toUpperCase() }, { ...good, code: swap.code.slice(1) }, { ...good, program: '0xa17a409164d1676db71b411ab50813ba2c7dd547d2df538c699049566f1ff922' }]) {
      expect(isLiveReviewedCall({ ...swap, review, waitsOn: [] }, TEST_NOTES)).toBe(false);
    }
  });

  it('a plain Sui transaction matches no entry, signed or not', () => {
    for (const c of SDK_FIXTURES.solsuiSwaps) expect(c.chain).not.toBe('sui');
    const plainSui = { kind: 'sui_tx' } as unknown as Parameters<typeof sodaxReviewedReading>[0];
    expect(sodaxReviewedReading(plainSui, SUI_USER, { own: WITH_ALL, nowMs: NOW, list: EVERY, notes: TEST_NOTES })).toBeNull();
  });
});

describe('the reviewed listing (piece M5d): Sui from the hub-asset table, Solana as a payout listing', () => {
  it('lists SUI and Circle’s USDC on Sui by full coin type, each the table’s row', () => {
    const rows = SODAX_HUB_ASSETS.filter((h) => h.network === 'sui');
    expect(REVIEWED_SODAX_LISTING.sui).toEqual({
      native: { symbol: 'SUI', decimals: 9, sodaxHubAsset: rows[0]!.hubAsset, network: 'sui', token: 'native' },
      tokens: { '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC': { symbol: 'USDC', decimals: 6, sodaxHubAsset: rows[1]!.hubAsset, network: 'sui', token: rows[1]!.spoke } },
    });
    // The demo's own Sui listing names the same hub assets, symbols and decimals.
    expect(REVIEWED_SODAX_LISTING.sui!.native.sodaxHubAsset.toLowerCase()).toBe(MAINNET_DEMO.sui.native.sodaxHubAsset!.toLowerCase());
    for (const [type, a] of Object.entries(MAINNET_DEMO.sui.tokens)) expect(REVIEWED_SODAX_LISTING.sui!.tokens[type]).toMatchObject({ symbol: a.symbol, decimals: a.decimals, sodaxHubAsset: a.sodaxHubAsset });
    expect(Object.isFrozen(REVIEWED_SODAX_LISTING.sui) && Object.isFrozen(REVIEWED_SODAX_LISTING.sui!.tokens)).toBe(true);
  });

  it('lists Solana as the mainnet demo does (SOL, and Circle’s USDC by mint), from the hub-asset table since piece M6b, its entries unsigned (piece M6d)', () => {
    const solana = REVIEWED_SODAX_LISTING.solana!;
    const strip = (a: { symbol: string; decimals: number; sodaxHubAsset?: string }) => ({ symbol: a.symbol, decimals: a.decimals, sodaxHubAsset: a.sodaxHubAsset?.toLowerCase() });
    expect(strip(solana.native)).toEqual(strip(MAINNET_DEMO.solana.native));
    expect(Object.keys(solana.tokens)).toEqual(Object.keys(MAINNET_DEMO.solana.tokens));
    for (const [mint, a] of Object.entries(MAINNET_DEMO.solana.tokens)) expect(strip(solana.tokens[mint]!)).toEqual(strip(a));
    expect(solana.native).toMatchObject({ network: 'solana', token: 'native' });
    expect(SODAX_NETWORKS.find((n) => n.id === 'solana')?.kind).toBe('solana');
    expect(REVIEWED_PROGRAMS.filter((e) => e.network === 'solana').every((e) => e.review === null && !isLiveReviewedCall(e))).toBe(true);
    expect(Object.isFrozen(solana) && Object.isFrozen(solana.tokens)).toBe(true);
  });

  it('a table with no Sui row has no `sui`, and one with no Solana row no `solana`', () => {
    const listing = sodaxListingOf(SODAX_HUB_ASSETS.filter((h) => h.network !== 'sui'));
    expect(Object.hasOwn(listing, 'sui')).toBe(false);
    expect(listing.solana).toEqual(REVIEWED_SODAX_LISTING.solana);
    expect(Object.hasOwn(sodaxListingOf(SODAX_HUB_ASSETS.filter((h) => h.network !== 'solana')), 'solana')).toBe(false);
  });
});

describe('the `wrong_destination` handling (piece M5d), with Base’s entries live', () => {
  it('a swap or bridge to Sui or Solana the user’s addresses can’t receive on reads as today’s window, never red', () => {
    for (const c of [TO_SUI_SWAP, TO_SUI_SUI, TO_SOLANA_SWAP, TO_SUI_BRIDGE, TO_SOLANA_BRIDGE]) {
      const s = subjectOf(c);
      for (const own of [WALLETS, null]) expect(read(s, own, BASE_ONLY), `${c.name} ${own ? 'own' : 'no own'}`).toBeNull();
      // Every entry live: still no card without the user's own Sui or Solana address.
      expect(read(s, WALLETS, EVERY), c.name).toBeNull();
    }
  });

  it('with the user’s own Sui address, a payout on Sui is a card only when Sui’s own entry of that reading is live too', () => {
    for (const c of [TO_SUI_SWAP, TO_SUI_SUI, TO_SUI_BRIDGE]) expect(read(subjectOf(c), WITH_SUI, BASE_ONLY), c.name).toBeNull();
    const swap = read(subjectOf(TO_SUI_SWAP), WITH_SUI, BASE_AND_SUI);
    expect(swap).toMatchObject({ kind: 'card', title: 'Swap on Sodax', receiver: SUI_USER, get: { network: 'sui', symbol: 'USDC', atLeast: true } });
    expect(read(subjectOf(TO_SUI_SUI), WITH_SUI, BASE_AND_SUI)).toMatchObject({ kind: 'card', get: { network: 'sui', token: 'native', symbol: 'SUI', decimals: 9 } });
    const bridge = read(subjectOf(TO_SUI_BRIDGE), WITH_SUI, BASE_AND_SUI);
    expect(bridge).toMatchObject({ kind: 'card', title: 'Move USDC to Sui', receiver: SUI_USER, get: { network: 'sui', symbol: 'USDC', decimals: 6, atLeast: false } });
    // Only the swap entry on Sui live: the bridge is no card, and the reverse.
    expect(read(subjectOf(TO_SUI_BRIDGE), WITH_SUI, live('sodax-base-swap', 'sodax-base-bridge', 'sodax-sui-swap'))).toBeNull();
    expect(read(subjectOf(TO_SUI_SWAP), WITH_SUI, live('sodax-base-swap', 'sodax-base-bridge', 'sodax-sui-bridge'))).toBeNull();
    // Without the window's own proof of the receiver: no card.
    expect(read(subjectOf(TO_SUI_SWAP), null, BASE_AND_SUI)).toBeNull();
  });

  it('a payout on Solana is no card while Solana’s own entries aren’t live; to another user’s Solana address it is red `someone_else`', () => {
    for (const c of [TO_SOLANA_SWAP, TO_SOLANA_BRIDGE]) {
      for (const own of [WITH_ALL, WALLETS, null]) expect(read(subjectOf(c), own, BASE_AND_SUI), c.name).toBeNull();
      for (const own of [WALLETS, null]) expect(read(subjectOf(c), own, EVERY), c.name).toBeNull();
      expect(read(subjectOf(c), { ...WALLETS, solana: OTHER_SOLANA }, EVERY), c.name).toMatchObject({ kind: 'red', line: 'someone_else', address: SOLANA_USER });
    }
  });

  it('another user’s Sui address is red `someone_else`, with the address whole', () => {
    for (const list of [BASE_ONLY, BASE_AND_SUI]) {
      for (const c of [TO_SUI_SWAP, TO_SUI_BRIDGE]) {
        expect(read(subjectOf(c), { ...WALLETS, sui: OTHER_SUI }, list), c.name).toMatchObject({ kind: 'red', line: 'someone_else', address: SUI_USER });
      }
    }
  });

  it('a swap to a chain Sodax doesn’t have is still red `unchecked_chain`', () => {
    const base = swapFixture('Base USDC → Stellar XLM');
    for (const dstChain of [999n, 18_501n, 0n]) {
      const s = evmSubject(baseSwapWith(base, (i) => ({ ...i, dstChain })));
      for (const own of [WALLETS, WITH_ALL, null]) expect(read(s, own, BASE_ONLY), `${dstChain}`).toMatchObject({ kind: 'red', line: 'unchecked_chain' });
    }
  });

  it('nothing live: every one of these reads as today', () => {
    for (const c of [...SDK_FIXTURES.solsuiSwaps, ...SDK_FIXTURES.solsuiBridges]) {
      for (const own of [WALLETS, WITH_ALL, null]) expect(read(subjectOf(c), own, REVIEWED_PROGRAMS), c.name).toBeNull();
    }
  });
});

describe('the window’s summary of a payout on Sui or Solana to an attacker’s address (piece M5d)', () => {
  // Today the window is never given a Sui or Solana address (`ownAddresses` is `{evm, stellar}` until piece M5f), so
  // every payout there, the user's own or an attacker's, shows the generic red: never explainable, never a card.
  const hex = (b: Uint8Array) => `0x${Buffer.from(b).toString('hex')}` as `0x${string}`;
  const ATTACKER_SUI = hex(parseSuiAddress(OTHER_SUI));
  const ATTACKER_SOLANA = hex(parseSolanaAddress(OTHER_SOLANA));
  const cases = [
    ['Base → Sui, an attacker’s Sui address', evmSubject(baseSwapWith(TO_SUI_SWAP, (i) => ({ ...i, dstAddress: ATTACKER_SUI })))],
    ['Base → Solana, an attacker’s Solana address', evmSubject(baseSwapWith(TO_SOLANA_SWAP, (i) => ({ ...i, dstAddress: ATTACKER_SOLANA })))],
    ['Base → Sui, the user’s own Sui address', subjectOf(TO_SUI_SWAP)],
    ['Base → Solana, the user’s own Solana address', subjectOf(TO_SOLANA_SWAP)],
  ] as const;

  it.each(cases)('%s: not explainable, red, with WALLETS and with no own addresses, whatever is live', (_name, s) => {
    for (const list of [BASE_ONLY, BASE_AND_SUI, EVERY]) {
      for (const own of [WALLETS, null]) {
        const sum = summarizeApproval(decodeApprovalRequest(s), { address: s.address, nowMs: NOW, reviewedPrograms: { own, list, notes: TEST_NOTES } });
        expect(sum.explainable).toBe(false);
        expect(sum.warnings[0]?.level).toBe('danger');
        expect(sum.warnings[0]?.code).toBe('cannot_explain');
      }
    }
  });
});
