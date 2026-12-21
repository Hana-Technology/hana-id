// Sodax piece F1's proof of no behaviour change (the shared code made general for many EVM networks): the code before
// F1 (sodax-before-f1/, frozen copies of the reader, the hub-asset table, the reviewed calls, the vault's own-address
// rule and the summary's reviewed reading at 0d601a63) and the code after it agree on every fixture, every crafted case
// and every one-byte mutation of the four payloads, with every listing that has Base (the demo's and the reviewed one,
// the only two any caller reads with):
// - the reader's whole result, with the demo's listing and the reviewed one, in every receivers mode, with and
//   without partner fees, now and two hours later;
// - the reviewed reading (card or red line) and the window's whole summary, with every entry unsigned, every entry
//   signed (with and without the fee review), only the swaps signed and only the bridges signed, for the user's own
//   addresses, no addresses and someone else's;
// - the vault's own-address rule, the hub wallets, the hub-asset table and its listing.
// The only renames between the two are the network's name as a key ('Base', 'Stellar' became the ids 'base' and
// 'stellar'; `chain` became `network` where it held a name) and the card's title (the entry's own before, the card's
// after): `renamed()` maps exactly those and nothing else, so every value still has to match. One field is new: a read
// swap's `outputHubAsset` (the hub asset its output was read from), checked on its own and then left out.
//
// Two intended differences, both stricter, each pinned in its own block at the end:
// - the entry model (destinationCovered): a card now needs the destination network's entry of the same reading to be
//   live too. With every entry unsigned (the build today) or both ends signed, nothing differs;
// - a listing without Base: the code before read a Stellar deposit's payout on Base from its pinned Base row whatever
//   the listing; after, a network the listing doesn't have is not read. A swap to Base is `wrong_destination` ("a swap
//   to a chain the demo doesn’t list") instead of `unknown_call`, a bridge to Base not read instead of a bridge.
//
// Piece F2 then added Arbitrum (chain 42161, relay 23) to the tables. The proof above is kept for what F1 shipped: the
// reader and the vault's rule read with the reviewed listing of Base and Stellar (`F1_LISTING`, the table without
// Arbitrum's rows), and the entry lists hold Base's and Stellar's entries only (`F1_PROGRAMS`). What Arbitrum changes
// for a Base or Stellar request is pinned in its own block at the end: a request on chain 42161 to the shared asset
// manager address is now Sodax's (read, and never a card unless it is the user's own Arbitrum deposit), and a swap to
// relay 23 is a swap to a listed network (today's reading until Arbitrum's entry is live, no longer W7). Piece F4 added
// Optimism (10, relay 24), Polygon (137, 5), BNB Chain (56, 4), Avalanche (43114, 6) and Ethereum (1, 2) the same way:
// they are left out of the F1 lists with Arbitrum, and the last block pins each of them as it pins Arbitrum.
import { xdr } from '@stellar/stellar-base';
import { type Hex, encodeFunctionData } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { type ApprovalSummary, UNEXPLAINED_SUMMARY, type SummaryContext, summarizeApproval } from '../src/decode/summary.ts';
import { BASE_AND_STELLAR_DEMO } from './demo-base-stellar.ts';
import { PROGRAM_SIGNER, REVIEWED_PROGRAMS, type ReviewedProgramCall, SODAX_FEE_READING, reviewNotePath, sodaxReviewedReading } from '../src/reviewed-programs.ts';
import { type SodaxAssetListing, type SodaxReceivers, readSodaxDeposit, sodaxHubWalletOf } from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING, SODAX_HUB_ASSETS, sodaxListingOf } from '../src/sodax-hub-assets.ts';
import { SODAX_NETWORKS } from '../src/sodax-networks.ts';
import { sodaxOwnAddresses } from '../src/sodax-own-addresses.ts';
import { STELLAR_TESTNET_PASSPHRASE } from '../src/verified-contracts.ts';
import * as B from './sodax-before-f1/reviewed-programs.ts';
import { reviewedSummaryBefore } from './sodax-before-f1/reviewed-summary.ts';
import { readSodaxDeposit as readBefore, sodaxHubWalletOf as hubWalletBefore } from './sodax-before-f1/sodax-deposit.ts';
import { expiredSwap, flooredReading } from './deadline-floor.ts';
import { REVIEWED_SODAX_LISTING as LISTING_BEFORE, SODAX_HUB_ASSETS as HUB_ASSETS_BEFORE } from './sodax-before-f1/sodax-hub-assets.ts';
import { sodaxOwnAddresses as ownBefore } from './sodax-before-f1/sodax-own-addresses.ts';
import {
  type Captured,
  EVM_USER,
  type EvmTx,
  HUB_APPROVE_ABI,
  HUB_VAULT_ABI,
  NOW,
  OTHER_EVM,
  SAMPLE_FIXTURES,
  SDK_FIXTURES,
  type StellarCall,
  WALLETS,
  baseCallsWith,
  baseDepositTo,
  baseSwapWith,
  bridgeFixture,
  depositOp,
  evmSubject,
  feeEntry,
  scArgs,
  stellarCallsWith,
  stellarSubject,
  stellarSwapWith,
  subjectOf,
  swapFixture,
} from './sodax-subjects.ts';
import { OTHER, USER } from './stellar-fixtures.ts';

// ---- mapping the code before F1 onto the names after it: exactly the two renames, nothing else ----


// The demo's listing as F1 and F2 shipped it: with no review signed, Base and Stellar (piece F3 adds Arbitrum to the
// demo, on only once its review is signed; mainnet-demo.test.ts has those cases).
const MAINNET_DEMO = BASE_AND_STELLAR_DEMO;
const NETWORK_ID: Readonly<Record<string, string>> = { Base: 'base', Stellar: 'stellar' };
/** A value from the code before F1, with its network names as keys renamed to the ids, and `chain: name` to `network: id`. */
function renamed(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(renamed);
  if (v === null || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === 'chain' && typeof x === 'string' && Object.hasOwn(NETWORK_ID, x)) out.network = NETWORK_ID[x];
    else out[k] = renamed(x);
  }
  return out;
}
/** A reviewed reading before F1, as the code after it names it: its entry by id, a card's title beside it. */
const readingBefore = (r: B.SodaxReviewedReading | null) => (r === null ? null : renamed(r.kind === 'card' ? { ...r, entry: r.entry.id, title: r.entry.title } : { ...r, entry: r.entry.id }));
const readingAfter = (r: ReturnType<typeof sodaxReviewedReading>) => (r === null ? null : { ...r, entry: r.entry.id });

// ---- the lists both sides read with ----

/** What F1 shipped: the hub-asset table and the reviewed listing of Base and Stellar only (no row of pieces F2 and F4), and Base's and Stellar's entries. */
const F1_NETWORKS: readonly string[] = ['base', 'stellar'];
const F1_HUB_ASSETS = SODAX_HUB_ASSETS.filter((h) => F1_NETWORKS.includes(h.network));
const F1_LISTING = sodaxListingOf(F1_HUB_ASSETS);
/** The records of every network pieces F2 and F4 added (Arbitrum, Optimism, Polygon, BNB Chain, Avalanche, Ethereum). */
// Also every network's asset manager settings and rate limit, watched since PR 509's security review (after F1).
// And Sui's, a destination of every entry since its own entries (piece M5d). And the hub manager, the Solana and Sui
// rate limits' admin on Sonic, watched since 2026-12-21. And the rate-limit contract both bridge vaults call, in every
// bridge entry since the USDT bridge piece, and the sodaUSDC vault's word naming it, since the Sonic switch-on.
const LATER_RECORDS = /-(arbitrum|optimism|polygon|bnb|avalanche|ethereum|sui|solana)(-|$)|^sodax-(asset-manager-settings|rate-limit)-|^sodax-hub-(manager(-settings)?|admin-key|signers-key)$|^sodax-vault-rate-limits$|^sodax-usdc-vault-settings$|^squads-v4-program$/u;
const F1_PROGRAMS: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS.filter((e) => F1_NETWORKS.includes(e.network));

const TEST_DATE = '2026-12-15';
const TEST_HASH = 'ab'.repeat(32);
const FEES = { implementation: SODAX_FEE_READING.implementation, implementationCodeHash: SODAX_FEE_READING.implementationCodeHash };
interface Signable {
  readonly id: string;
  readonly partner: 'Sodax';
  readonly program: string;
  readonly code: readonly string[];
  readonly reading: 'swap' | 'bridge';
}
// The record each side's gate takes: the frozen copy's own (its two-reviewer shape, from its own constant), and the
// Tech Lead as the only signer after it. The readings are compared; the gates' shapes are not.
const whoBefore = { reviewer: B.PROGRAM_REVIEWERS[0], second: B.PROGRAM_REVIEWERS[1] };
const whoAfter = { signer: PROGRAM_SIGNER };
type Who = typeof whoBefore | typeof whoAfter;
const sign = <E extends Signable>(e: E, fees: boolean, who: Who): E => ({
  ...e,
  waitsOn: [],
  review: { ...who, date: TEST_DATE, note: reviewNotePath(e as never, TEST_DATE), noteSha256: TEST_HASH, decision: 'D1', entry: e.id, program: e.program, code: e.code, ...(fees && e.reading === 'swap' ? { fees: FEES } : {}) },
});
const NOTES: Readonly<Record<string, string>> = Object.fromEntries(REVIEWED_PROGRAMS.map((e) => [reviewNotePath(e, TEST_DATE), TEST_HASH]));
type Lists = readonly (readonly [string, readonly B.ReviewedProgramCall[], readonly ReviewedProgramCall[]])[];
const listsOf = (which: (e: Signable) => boolean, fees: boolean) =>
  [B.REVIEWED_PROGRAMS.map((e) => (which(e) ? sign(e, fees, whoBefore) : e)), F1_PROGRAMS.map((e) => (which(e) ? sign(e, fees, whoAfter) : e))] as const;
const LISTS: Lists = [
  ['every entry unsigned (the build)', B.REVIEWED_PROGRAMS, F1_PROGRAMS],
  ['every entry signed', ...listsOf(() => true, false)],
  ['every entry signed, the swaps’ reviews covering fees', ...listsOf(() => true, true)],
  ['the swaps only signed', ...listsOf((e) => e.reading === 'swap', true)],
  ['the bridges only signed', ...listsOf((e) => e.reading === 'bridge', false)],
];
const OWNS = [WALLETS, null, { evm: OTHER_EVM, stellar: OTHER }, { evm: EVM_USER, stellar: OTHER }, { evm: OTHER_EVM, stellar: USER }] as const;

// ---- the comparisons ----

const RECEIVERS: readonly (SodaxReceivers | undefined)[] = [{ wallets: WALLETS }, { wallets: { evm: OTHER_EVM, stellar: OTHER } }, 'shown', undefined];
const LATER = NOW + 2 * 3_600_000;

/** The reader's whole result, before and after, in every mode. */
function sameReadings(s: ApprovalSubject, full = true): void {
  const decoded = decodeApprovalRequest(s);
  const pairs: readonly (readonly [SodaxAssetListing, SodaxAssetListing])[] = [[MAINNET_DEMO, MAINNET_DEMO], [LISTING_BEFORE, F1_LISTING]];
  for (const [lb, la] of pairs) {
    for (const receivers of full ? RECEIVERS : RECEIVERS.slice(0, 3)) {
      for (const fees of [undefined, 'read'] as const) {
        for (const nowMs of full ? [NOW, LATER] : [NOW]) {
          const o = { ...(receivers ? { receivers } : {}), nowMs, ...(fees ? { fees } : {}) };
          const before = flooredReading(readBefore(decoded, s.address, { listing: lb, ...o }), expiredSwap(decoded, s.address, nowMs), receivers);
          const after = readSodaxDeposit(decoded, s.address, { listing: la, ...o });
          expect(withoutOutputHubAsset(after, la)).toStrictEqual(renamed(before));
        }
      }
    }
  }
}

/**
 * A reading after F1 without a swap's new `outputHubAsset`, once checked: it is the hub asset of an asset `listing` has,
 * with the symbol the swap names.
 */
function withoutOutputHubAsset(r: ReturnType<typeof readSodaxDeposit>, listing: SodaxAssetListing): unknown {
  // No listing here has a `hub` member, so no swap pays out on Sonic (one would differ from the reading before F1).
  if (r.kind !== 'swap' || !('outputHubAsset' in r.swap)) return r;
  const { outputHubAsset, ...swap } = r.swap;
  const listed = [...Object.values(listing.evm).flatMap((c) => [c.native, ...Object.values(c.tokens)]), listing.stellar.native, ...Object.values(listing.stellar.assets)];
  expect(listed.some((a) => a.sodaxHubAsset === outputHubAsset && a.symbol === swap.outputSymbol)).toBe(true);
  return { ...r, swap };
}

const ctx = (s: ApprovalSubject, extra: Partial<SummaryContext> = {}): SummaryContext => ({ address: s.address, nowMs: NOW, ...extra });
function summaryBefore(s: ApprovalSubject, own: (typeof OWNS)[number], list: readonly B.ReviewedProgramCall[]): ApprovalSummary {
  try {
    const decoded = decodeApprovalRequest(s);
    const today = summarizeApproval(decoded, ctx(s));
    const r = B.sodaxReviewedReading(decoded, s.address, { own, nowMs: NOW, list, notes: NOTES });
    return r ? reviewedSummaryBefore(r, today, decoded) : today;
  } catch {
    return UNEXPLAINED_SUMMARY;
  }
}

/** The reviewed reading and the window's whole summary, before and after, for every list and every set of addresses. */
function sameReviewed(s: ApprovalSubject, lists: Lists = LISTS, owns: readonly (typeof OWNS)[number][] = OWNS): void {
  const decoded = decodeApprovalRequest(s);
  // A swap whose deadline has passed gets no card today (the reader refuses it with the user's wallets): as with no
  // addresses before.
  const expired = expiredSwap(decoded, s.address, NOW);
  for (const [name, lb, la] of lists) {
    for (const own of owns) {
      const ownBefore = expired ? null : own;
      const before = B.sodaxReviewedReading(decoded, s.address, { own: ownBefore, nowMs: NOW, list: lb, notes: NOTES });
      const after = sodaxReviewedReading(decoded, s.address, { own, nowMs: NOW, list: la, notes: NOTES });
      expect(readingAfter(after), name).toStrictEqual(readingBefore(before));
      expect(summarizeApproval(decoded, ctx(s, { reviewedPrograms: { own, list: la, notes: NOTES } })), name).toStrictEqual(summaryBefore(s, ownBefore, lb));
    }
  }
}

/** The vault's own-address rule, before and after. */
function sameOwnAddresses(s: ApprovalSubject): void {
  const decoded = decodeApprovalRequest(s);
  for (const nowMs of [NOW, LATER]) {
    // A swap whose deadline has passed gets no addresses today.
    const expired = expiredSwap(decoded, s.address, nowMs);
    for (const wallets of [WALLETS, { evm: OTHER_EVM, stellar: OTHER }]) {
      expect(sodaxOwnAddresses(s, wallets, { listing: MAINNET_DEMO, nowMs })).toStrictEqual(expired ? null : ownBefore(s, wallets, { listing: MAINNET_DEMO, nowMs }));
      expect(sodaxOwnAddresses(s, wallets, { listing: F1_LISTING, nowMs })).toStrictEqual(expired ? null : ownBefore(s, wallets, { listing: LISTING_BEFORE, nowMs }));
    }
  }
}

const same = (s: ApprovalSubject): void => {
  sameReadings(s);
  sameReviewed(s);
  sameOwnAddresses(s);
};

// ---- the subjects ----

const ALL_SDK: readonly Captured[] = [...SDK_FIXTURES.swaps, ...SDK_FIXTURES.bridges];
const ALL_SAMPLE: readonly Captured[] = [...SAMPLE_FIXTURES.swaps, ...SAMPLE_FIXTURES.bridges];
const label = (c: Captured) => `${c.name}${c.fee && c.fee !== 'none' ? ` (${c.fee} fee)` : ''}`;
const BASE_SWAP = swapFixture('Base USDC → Stellar XLM');
const STELLAR_SWAP = swapFixture('Stellar XLM → Base USDC');
const BASE_BRIDGE = bridgeFixture('Base USDC → Stellar USDC');
const STELLAR_BRIDGE = bridgeFixture('Stellar USDC → Base USDC');
const OTHER_HUB_WALLET = '0x1111111111111111111111111111111111111111' as Hex;
const STELLAR_DATA_PREFIX = '0x000000120000000000000000';
const ETH_AM = '0x39E77f86C1B1f3fbAb362A82b49D2E86C09659B4' as Hex;

describe('the tables are the same', () => {
  it('the hub-asset table and the reviewed listing, but for the network’s name becoming its id (the later networks’ rows aside)', () => {
    expect(F1_HUB_ASSETS).toStrictEqual(renamed(HUB_ASSETS_BEFORE));
    // Solana is a listing's only when its table has Solana's rows (piece M6b; before it, every table's): F1's has none.
    expect(Object.hasOwn(F1_LISTING, 'solana')).toBe(false);
    expect(F1_LISTING).toStrictEqual(renamed(LISTING_BEFORE));
    // The later networks' rows are the table's last, and their chains the listing's only other keys.
    expect(SODAX_HUB_ASSETS.slice(0, F1_HUB_ASSETS.length)).toStrictEqual(F1_HUB_ASSETS);
    expect(Object.keys(REVIEWED_SODAX_LISTING.evm).sort()).toEqual([...Object.keys(F1_LISTING.evm), '42161', '10', '137', '56', '43114', '1'].sort());
    // Sui (piece M5d) and Solana are the reviewed listing's only other keys.
    const { sui: _sui, solana: _solana, ...reviewed } = REVIEWED_SODAX_LISTING;
    expect({ ...reviewed, evm: { 8453: REVIEWED_SODAX_LISTING.evm[8453] } }).toStrictEqual(F1_LISTING);
  });

  it('the entries: the same ids, programs, chains, functions, readings, sources, code and waits, in the same order (the later networks’ records aside)', () => {
    const keep = (e: Signable & Record<string, unknown>) => ({ id: e.id, partner: e.partner, chain: e.chain, program: e.program, function: e.function, reading: e.reading, sources: e.sources, code: e.code, waitsOn: e.waitsOn, review: e.review });
    const withoutArbitrum = (e: ReviewedProgramCall) => ({ ...e, code: e.code.filter((c) => !LATER_RECORDS.test(c)) });
    expect(F1_PROGRAMS.map((e) => keep(withoutArbitrum(e) as never))).toStrictEqual(B.REVIEWED_PROGRAMS.map((e) => keep(e as never)));
    expect(REVIEWED_PROGRAMS.slice(0, F1_PROGRAMS.length)).toStrictEqual(F1_PROGRAMS);
  });

  it('the hub wallets of the same addresses', () => {
    for (const a of [EVM_USER, OTHER_EVM, '0x0000000000000000000000000000000000000001']) expect(sodaxHubWalletOf('base', a)).toBe(hubWalletBefore('evm', a));
    for (const a of [USER, OTHER]) expect(sodaxHubWalletOf('stellar', a)).toBe(hubWalletBefore('stellar', a));
  });
});

describe('the comparisons see every kind of result', () => {
  it('cards, red lines, today’s reading, every reader outcome and the vault’s addresses all occur among the cases', () => {
    const decoded = (s: ApprovalSubject) => decodeApprovalRequest(s);
    const kinds = new Set<string>();
    const subjects = [...ALL_SDK.map((c) => subjectOf(c)), evmSubject(baseSwapWith(BASE_SWAP, (i) => ({ ...i, dstAddress: OTHER_EVM.toLowerCase() as Hex }))), evmSubject(baseSwapWith(BASE_SWAP, (i) => ({ ...i, dstChain: 999n }))), evmSubject(baseDepositTo(BASE_SWAP, OTHER_HUB_WALLET)), subjectOf(BASE_SWAP, { chainId: 84532 })];
    for (const s of subjects) {
      const r = sodaxReviewedReading(decoded(s), s.address, { own: WALLETS, nowMs: NOW, list: LISTS[2]![2], notes: NOTES });
      kinds.add(r === null ? 'today' : r.kind === 'red' ? `red ${r.line}` : `card ${r.entry.id}`);
      const d = readSodaxDeposit(decoded(s), s.address, { listing: F1_LISTING, receivers: { wallets: WALLETS }, nowMs: NOW, fees: 'read' });
      kinds.add(d.kind === 'unread' ? `unread ${d.reason}` : d.kind);
      if (sodaxOwnAddresses(s, WALLETS, { listing: MAINNET_DEMO, nowMs: NOW })) kinds.add('own addresses');
    }
    for (const k of ['card sodax-base-swap', 'card sodax-base-bridge', 'card sodax-stellar-swap', 'card sodax-stellar-bridge', 'red unchecked_chain', 'red someone_else', 'today', 'swap', 'bridge', 'not_sodax', 'unread wrong_destination', 'own addresses']) expect(kinds, k).toContain(k);
  });
});

describe('every fixture reads the same before and after', () => {
  it.each(ALL_SDK.map((c) => [label(c), c] as const))('the SDK’s own %s', (_n, c) => same(subjectOf(c)));
  it.each(ALL_SAMPLE.map((c) => [label(c), c] as const))('the sample partner’s own %s', (_n, c) => same(subjectOf(c)));
});

describe('every crafted case reads the same before and after', () => {
  const evm = ALL_SDK.filter((c) => c.chain === 'base');
  const stellar = ALL_SDK.filter((c) => c.chain === 'stellar');
  // Arbitrum (42161) is Sodax's since F2, and Optimism (10), BNB Chain (56), Polygon (137) and Ethereum's own asset
  // manager on chain 1 since F4: their cases are pinned in the last block. Base's address on Avalanche and Ethereum's on
  // Polygon are still not Sodax's.
  const CHAINS: readonly (readonly [number, Hex | undefined])[] = [[84532, undefined], [137, ETH_AM], [43114, undefined], [1, undefined], [987_654_321, undefined]];

  it.each(evm.map((c) => [label(c), c] as const))('%s on other EVM chains, from someone else, to another hub wallet', (_n, c) => {
    for (const [chainId, to] of CHAINS) same(subjectOf(c, { chainId, ...(to ? { to } : {}) }));
    same(subjectOf(c, { address: OTHER_EVM }));
    same(evmSubject(baseDepositTo(c, OTHER_HUB_WALLET)));
  });

  it.each(stellar.map((c) => [label(c), c] as const))('%s on Stellar’s test network, from someone else', (_n, c) => {
    same(subjectOf(c, { passphrase: STELLAR_TESTNET_PASSPHRASE }));
    same(subjectOf(c, { address: OTHER }));
  });

  // A swap's intent one field at a time: the source and destination relay ids (Base 30, Stellar 27, and the later
  // networks' 23, 24, 5, 4, 6 and 2, whose cases as a destination are pinned in the last block), the creator, the source
  // and destination addresses, the output.
  const LATER_RELAYS = [23n, 24n, 5n, 4n, 6n, 2n];
  const RELAYS = [30n, 27n, ...LATER_RELAYS, 146n, 999n];
  const intents: readonly (readonly [string, (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => Parameters<Parameters<typeof baseSwapWith>[1]>[0]])[] = [
    ...RELAYS.filter((r) => !LATER_RELAYS.includes(r)).map((r) => [`the destination relay id ${r}`, (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, dstChain: r })] as const),
    ...RELAYS.map((r) => [`the source relay id ${r}`, (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, srcChain: r })] as const),
    ['another creator', (i) => ({ ...i, creator: OTHER_HUB_WALLET })],
    ['another source address', (i) => ({ ...i, srcAddress: OTHER_EVM.toLowerCase() as Hex })],
    ['an EVM destination address', (i) => ({ ...i, dstAddress: EVM_USER.toLowerCase() as Hex })],
    ['someone else’s EVM destination address', (i) => ({ ...i, dstAddress: OTHER_EVM.toLowerCase() as Hex })],
    ['a Stellar destination address', (i) => ({ ...i, dstAddress: `${STELLAR_DATA_PREFIX}${'00'.repeat(32)}` as Hex })],
    ...SODAX_HUB_ASSETS.map((h) => [`the output ${h.symbol} on ${h.network}`, (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, outputToken: h.hubAsset as Hex })] as const),
    ['a named solver', (i) => ({ ...i, solver: OTHER_EVM })],
    ['a partner fee entry', (i) => ({ ...i, data: feeEntry(1n, OTHER_EVM) })],
    ['a partial fill', (i) => ({ ...i, allowPartialFill: true })],
    ['no deadline', (i) => ({ ...i, deadline: 0n })],
  ];
  const SWAPS = [BASE_SWAP, STELLAR_SWAP, swapFixture('Base ETH → Stellar USDC'), swapFixture('Stellar USDC → Base EURC')];
  it.each(intents.flatMap(([n, f]) => SWAPS.map((c) => [n, c.name, f, c] as const)))('a swap’s intent with %s (%s)', (_n, _c, f, c) => {
    same(c.chain === 'base' ? evmSubject(baseSwapWith(c, f)) : stellarSubject([stellarSwapWith(c, f)]));
  });

  // The bridge one call at a time: every member and asset as the withdrawal and the delivery, other amounts.
  // Sui's and Solana's hub assets joined the table in pieces M5b and M6b; what they change is pinned by
  // sodax-m5b-differential.test.ts and sodax-m6b-differential.test.ts.
  const hubAssets = [...new Set([...SODAX_HUB_ASSETS.filter((h) => h.network !== 'sui' && h.network !== 'solana').map((h) => h.hubAsset as Hex), OTHER_HUB_WALLET])];
  const changes = [
    ['the withdrawal of each hub asset', (calls: readonly (readonly [Hex, bigint, Hex])[], h: Hex) => calls.map((c, i) => (i === 2 ? ([c[0], c[1], encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'withdraw', args: [h, 1_000_000_000_000_000_000n] })] as const) : c))],
    ['the approval of each hub asset', (calls: readonly (readonly [Hex, bigint, Hex])[], h: Hex) => calls.map((c, i) => (i === 0 ? ([h, c[1], c[2]] as const) : c))],
    ['an approval to another spender', (calls: readonly (readonly [Hex, bigint, Hex])[], h: Hex) => calls.map((c, i) => (i === 0 ? ([c[0], c[1], encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [h, 1n] })] as const) : c))],
  ] as const;
  it.each(changes.flatMap(([n, change]) => [BASE_BRIDGE, STELLAR_BRIDGE].flatMap((c) => hubAssets.map((h) => [n, c.name, h, change, c] as const))))('a bridge with %s (%s, %s)', (_n, _c, h, change, c) => {
    const f = (calls: readonly (readonly [Hex, bigint, Hex])[]) => change(calls, h).map((x) => [x[0], x[1], x[2]] as const);
    same(c.chain === 'base' ? evmSubject(baseCallsWith(c, f as never)) : stellarSubject([depositOp(stellarCallsWith(c, f as never))]));
  });
});

describe('one-byte mutation of the four payloads reads the same before and after', () => {
  // Every byte, in spans (as reviewed-programs.test.ts does, so one test never runs long on a loaded machine).
  const SPAN = 32;
  const spans = (length: number): [number, number][] => Array.from({ length: Math.ceil(length / SPAN) }, (_, k) => [k * SPAN, Math.min(length, (k + 1) * SPAN)]);
  const LIGHT: Lists = [LISTS[2]!];
  const light = (s: ApprovalSubject) => {
    sameReadings(s, false);
    sameReviewed(s, LIGHT, [WALLETS, null]);
  };
  for (const [name, c] of [['the Base swap', BASE_SWAP], ['the Base bridge', BASE_BRIDGE]] as const) {
    const tx = c.tx as EvmTx;
    const bytes = Buffer.from(tx.data.slice(2), 'hex');
    it.each(spans(bytes.length))(`${name}’s calldata, bytes %i to %i`, (from, to) => {
      for (let i = from; i < to; i++) {
        const b = Buffer.from(bytes);
        b[i] = b[i]! ^ 0x01;
        light(evmSubject({ ...tx, data: `0x${b.toString('hex')}` }));
      }
    });
  }
  for (const [name, c] of [['the Stellar swap', STELLAR_SWAP], ['the Stellar bridge', STELLAR_BRIDGE]] as const) {
    const args = scArgs(c.tx as StellarCall);
    const data = Buffer.from(args[4]!.bytes());
    it.each(spans(data.length))(`${name}’s hub calls, bytes %i to %i`, (from, to) => {
      for (let i = from; i < to; i++) {
        const b = Buffer.from(data);
        b[i] = b[i]! ^ 0x01;
        light(stellarSubject([depositOp([...args.slice(0, 4), xdr.ScVal.scvBytes(b)])]));
      }
    });
  }
});

describe('the one intended difference: a card needs the destination network’s entry live too', () => {
  const only = (id: string) => [B.REVIEWED_PROGRAMS.map((e) => (e.id === id ? sign(e, false, whoBefore) : e)), F1_PROGRAMS.map((e) => (e.id === id ? sign(e, false, whoAfter) : e))] as const;
  it.each([
    ['sodax-base-bridge', BASE_BRIDGE],
    ['sodax-stellar-bridge', STELLAR_BRIDGE],
  ] as const)('with %s alone signed: a card before, today’s reading after; with both ends signed, the same card', (id, c) => {
    const s = subjectOf(c);
    const decoded = decodeApprovalRequest(s);
    const [lb, la] = only(id);
    expect(B.sodaxReviewedReading(decoded, s.address, { own: WALLETS, nowMs: NOW, list: lb, notes: NOTES })?.kind).toBe('card');
    expect(sodaxReviewedReading(decoded, s.address, { own: WALLETS, nowMs: NOW, list: la, notes: NOTES })).toBeNull();
    expect(summarizeApproval(decoded, ctx(s, { reviewedPrograms: { own: WALLETS, list: la, notes: NOTES } }))).toStrictEqual(summarizeApproval(decoded, ctx(s)));
    sameReviewed(s, [LISTS[1]!]);
  });
});

describe('the second intended difference: a listing without Base reads no payout on Base (stricter)', () => {
  const noBase = <L extends SodaxAssetListing>(l: L): L => ({ ...l, evm: {} });
  const bridges = new Set<Captured>([...SDK_FIXTURES.bridges, ...SAMPLE_FIXTURES.bridges]);
  const fixtures = [...SDK_FIXTURES.swaps, ...SAMPLE_FIXTURES.swaps, ...bridges];
  const words = (r: { readonly kind: string; readonly reason?: string; readonly why?: string | null }) => (r.kind === 'unread' ? `${r.reason}: ${r.why}` : r.kind);
  it.each(fixtures.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const s = subjectOf(c);
    const decoded = decodeApprovalRequest(s);
    const toBase = c.chain === 'stellar';
    const pairs: readonly (readonly [SodaxAssetListing, SodaxAssetListing])[] = [[noBase(MAINNET_DEMO), noBase(MAINNET_DEMO)], [noBase(LISTING_BEFORE), noBase(F1_LISTING)]];
    for (const [lb, la] of pairs) {
      for (const receivers of [{ wallets: WALLETS }, 'shown'] as const) {
        const o = { receivers, nowMs: NOW, fees: 'read' } as const;
        const before = readBefore(decoded, s.address, { listing: lb, ...o });
        const after = readSodaxDeposit(decoded, s.address, { listing: la, ...o });
        if (!toBase) {
          // A Base deposit: not read by either (its own network isn't listed), in the same words.
          expect(after).toStrictEqual(renamed(before));
          expect(after).toEqual({ kind: 'unread', reason: 'unknown_call', why: 'a Sodax deposit on a chain Journear doesn’t list' });
        } else if (bridges.has(c)) {
          expect(words(before)).toBe('bridge');
          expect(after).toEqual({ kind: 'unread', reason: 'unknown_call', why: 'a bridge withdrawal that differs from the deposit' });
        } else {
          expect(before).toEqual({ kind: 'unread', reason: 'unknown_call', why: 'a swap into an asset the demo doesn’t list' });
          expect(after).toEqual({ kind: 'unread', reason: 'wrong_destination', why: 'a swap to a chain the demo doesn’t list' });
        }
      }
    }
  });
});

// Pieces F2 and F4: each later network, by its chain, its relay id and its asset manager (Base's address on four of them).
const LATER_NETWORKS = SODAX_NETWORKS.filter((n): n is Extract<typeof n, { kind: 'evm' }> => n.kind === 'evm' && !F1_NETWORKS.includes(n.id));

describe.each(LATER_NETWORKS.map((n) => [n.name, n] as const))('pieces F2 and F4: %s is Sodax’s now', (name, net) => {
  const ALL_SIGNED = REVIEWED_PROGRAMS.map((e) => sign(e, true, whoAfter));
  const evm = ALL_SDK.filter((c) => c.chain === 'base');
  const relay = BigInt(net.relayChainId);

  it.each(evm.map((c) => [label(c), c] as const))(`%s sent on ${name} to its asset manager: Sodax’s, never read as a swap or bridge, never a card`, (_n, c) => {
    const s = subjectOf(c, { chainId: net.chainId, to: net.assetManager as Hex });
    const decoded = decodeApprovalRequest(s);
    for (const receivers of RECEIVERS) {
      const o = { ...(receivers ? { receivers } : {}), nowMs: NOW, fees: 'read' as const };
      expect(readBefore(decoded, s.address, { listing: LISTING_BEFORE, ...o })).toEqual({ kind: 'not_sodax' });
      // The demo doesn't list the network: not read, in the words of a Sodax network it doesn't have.
      expect(readSodaxDeposit(decoded, s.address, { listing: MAINNET_DEMO, ...o })).toEqual({ kind: 'unread', reason: 'unknown_call', why: 'a Sodax deposit on a chain Journear doesn’t list' });
      // The reviewed listing does: a Base token isn't the network's, and Base's hub wallet isn't the user's there.
      const after = readSodaxDeposit(decoded, s.address, { listing: REVIEWED_SODAX_LISTING, ...o });
      expect(after.kind).toBe('unread');
      expect(['unlisted_asset', 'wrong_destination']).toContain((after as { reason: string }).reason);
    }
    for (const [name, lb, la] of LISTS) {
      for (const own of OWNS) {
        expect(sodaxReviewedReading(decoded, s.address, { own, nowMs: NOW, list: la, notes: NOTES }), name).toBeNull();
        expect(summarizeApproval(decoded, ctx(s, { reviewedPrograms: { own, list: la, notes: NOTES } })), name).toStrictEqual(summaryBefore(s, own, lb));
      }
    }
    // With the network's entries live too: red (W8, another hub wallet) or today's, never a card.
    for (const own of OWNS) {
      const r = sodaxReviewedReading(decoded, s.address, { own, nowMs: NOW, list: ALL_SIGNED, notes: NOTES });
      expect(r === null || (r.kind === 'red' && r.line === 'someone_else')).toBe(true);
    }
    for (const listing of [MAINNET_DEMO, REVIEWED_SODAX_LISTING]) expect(sodaxOwnAddresses(s, WALLETS, { listing, nowMs: NOW })).toBeNull();
  });

  it.each([BASE_SWAP, STELLAR_SWAP, swapFixture('Base ETH → Stellar USDC'), swapFixture('Stellar USDC → Base EURC')].map((c) => [c.name, c] as const))(
    `a swap of %s changed to pay out on ${name}’s relay id in a Base or Stellar token: W7 before; after, not read and red or today’s, never a card`,
    (_n, c) => {
      const s = c.chain === 'base' ? evmSubject(baseSwapWith(c, (i) => ({ ...i, dstChain: relay }))) : stellarSubject([stellarSwapWith(c, (i) => ({ ...i, dstChain: relay }))]);
      const decoded = decodeApprovalRequest(s);
      // Before: a chain the demo doesn't list. After: a swap to the network whose receiver (a Stellar account isn't an
      // EVM address) or token (Base's or Stellar's isn't the network's) is wrong.
      expect(readSodaxDeposit(decoded, s.address, { listing: F1_LISTING, receivers: { wallets: WALLETS }, nowMs: NOW, fees: 'read' })).toEqual({ kind: 'unread', reason: 'wrong_destination', why: 'a swap to a chain the demo doesn’t list' });
      const toStellar = c.name.includes('→ Stellar');
      expect(readSodaxDeposit(decoded, s.address, { listing: REVIEWED_SODAX_LISTING, receivers: { wallets: WALLETS }, nowMs: NOW, fees: 'read' })).toEqual(
        toStellar ? { kind: 'unread', reason: 'wrong_destination', why: 'a recipient of the wrong length' } : { kind: 'unread', reason: 'unknown_call', why: 'a swap into an asset the demo doesn’t list' },
      );
      for (const [name, lb, la] of [...LISTS, ['every entry signed, the later networks’ too', B.REVIEWED_PROGRAMS.map((e) => sign(e, true, whoBefore)), ALL_SIGNED] as const]) {
        const before = B.sodaxReviewedReading(decoded, s.address, { own: WALLETS, nowMs: NOW, list: lb, notes: NOTES });
        const after = sodaxReviewedReading(decoded, s.address, { own: WALLETS, nowMs: NOW, list: la, notes: NOTES });
        if (before === null) expect(after, name).toBeNull();
        else {
          expect(before, name).toMatchObject({ kind: 'red', line: 'unchecked_chain' });
          // A receiver that can't be the user's on the network is W8; a token that isn't the network's, today's reading.
          if (toStellar) expect(after, name).toMatchObject({ kind: 'red', line: 'someone_else' });
          else expect(after, name).toBeNull();
        }
        const sum = summarizeApproval(decoded, ctx(s, { reviewedPrograms: { own: WALLETS, list: la, notes: NOTES } }));
        if (after === null) expect(sum, name).toStrictEqual(summarizeApproval(decoded, ctx(s)));
        expect(sum.reviewed, name).toBeUndefined();
        expect(sum.warnings.some((w) => w.level === 'danger'), name).toBe(true);
      }
    },
  );
});
