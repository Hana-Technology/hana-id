// Piece A1 of the Sonic swaps plan: proof of no behaviour change. The shared intent check was split into its source,
// destination and terms checks (so a Sonic-start reader can share the last two), and the listing gained an optional
// `hub` member nothing reads yet. The reader before A1 (sodax-before-s6a1/, a frozen copy of sodax-deposit.ts) and the
// reader after it give the same reading, refusals and words included, for every recorded EVM and Stellar request (the
// SDK's, Arbitrum's, piece F4's, stage A1's payouts to Solana and Sui, the bridges to Monad, and the sample partner's),
// every recorded and SDK-built Sui deposit, and every recorded and built Solana deposit; with the demo's listing, the
// reviewed one, and the reviewed one without Solana and Sui; in every receivers mode, with and without partner fees,
// now and two hours later. (Piece A1 also compared each listing with the Sonic tokens as its `hub` member, which
// nothing read then. Since piece B2 a listing with that member reads a payout on Sonic, so that comparison is
// sodax-s6b2-differential.test.ts's, which allows exactly those differences.)
import { describe, expect, it } from 'vitest';
import { base64Decode } from '../src/bytes.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import { SOLANA_MAINNET_GENESIS_HASH, decodeSolanaTransaction } from '../src/solana/codec.ts';
import { type SodaxAssetListing, type SodaxReceivers, readSodaxDeposit, readSodaxSolanaDeposit, readSodaxSuiDeposit } from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING } from '../src/sodax-hub-assets.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER, decodeSuiTransactionData } from '../src/sui/codec.ts';
import REAL_SOLANA from './fixtures/sodax-solana-deposits.json' with { type: 'json' };
import REAL_SUI from './fixtures/sodax-sui-deposits.json' with { type: 'json' };
import BUILT_SUI from './fixtures/sodax-sui-sdk-built.json' with { type: 'json' };
import { readSodaxDeposit as readBefore, readSodaxSolanaDeposit as readSolanaBefore, readSodaxSuiDeposit as readSuiBefore } from './sodax-before-s6a1/sodax-deposit.ts';
import { BUILT_DEPOSITS, EMPTY_DETAILS, NOW_MS as SOLANA_NOW, fromHex } from './solana-sodax-fixtures.ts';
import { type Captured, type HubIntent, NOW, OTHER_EVM, SAMPLE_FIXTURES, SDK_FIXTURES, WALLETS, baseSwapWith, evmSubject, stellarSubject, stellarSwapWith, subjectOf } from './sodax-subjects.ts';
import { base58 } from '@scure/base';

const OTHER_SOLANA = 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2';
const RECEIVERS: readonly (SodaxReceivers | undefined)[] = [
  undefined,
  'shown',
  { wallets: WALLETS },
  { wallets: { ...WALLETS, solana: SDK_FIXTURES.solanaUser, sui: SDK_FIXTURES.suiUser } },
  { wallets: { ...WALLETS, solana: OTHER_SOLANA } },
];
const { solana: _solana, sui: _sui, ...NO_SOLANA_OR_SUI } = REVIEWED_SODAX_LISTING;
const BASE_LISTINGS: readonly SodaxAssetListing[] = [MAINNET_DEMO, REVIEWED_SODAX_LISTING, NO_SOLANA_OR_SUI];
/** Each listing as it is (with a `hub` member: sodax-s6b2-differential.test.ts). */
const LISTINGS: readonly SodaxAssetListing[] = BASE_LISTINGS;
const LATER_MS = 2 * 3_600_000;

const F = SDK_FIXTURES as unknown as Record<string, Captured[] | string>;
const ALL: readonly Captured[] = [
  ...(['swaps', 'bridges', 'arbitrumSwaps', 'arbitrumBridges', 'f4Swaps', 'f4Bridges', 'solsuiSwaps', 'solsuiBridges', 'otherChainBridges'] as const).flatMap((k) => F[k] as Captured[]),
  ...SAMPLE_FIXTURES.swaps,
  ...SAMPLE_FIXTURES.bridges,
];

describe('every recorded EVM and Stellar request reads the same before and after piece A1', () => {
  it('has the fixtures it compares, swaps and refusals among them', () => {
    expect(ALL.length).toBeGreaterThan(300);
    const kinds = new Set<string>();
    for (const c of ALL) {
      const s = subjectOf(c);
      kinds.add(readSodaxDeposit(decodeApprovalRequest(s), s.address, { listing: MAINNET_DEMO, nowMs: NOW, receivers: { wallets: WALLETS }, fees: 'read' }).kind);
    }
    expect(kinds.has('swap') && kinds.has('bridge') && kinds.has('unread')).toBe(true);
  });

  it.each(ALL.map((c, i) => [`${i} ${c.name}${c.fee ? ` (${c.fee})` : ''}`, c] as const))('%s', (_n, c) => {
    const s = subjectOf(c);
    const decoded = decodeApprovalRequest(s);
    for (const listing of LISTINGS)
      for (const receivers of RECEIVERS)
        for (const fees of [undefined, 'read'] as const)
          for (const nowMs of [NOW, NOW + LATER_MS]) {
            const o = { listing, nowMs, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}) };
            expect(readSodaxDeposit(decoded, s.address, o)).toStrictEqual(readBefore(decoded, s.address, o));
          }
  });
});

// Which refusal a request gets depends on the order of the checks: two broken fields at once tell the orders apart.
describe('a swap with two of its intent’s fields broken at once reads the same before and after piece A1', () => {
  const BREAK: readonly (readonly [string, (i: HubIntent) => HubIntent])[] = [
    ['creator', (i) => ({ ...i, creator: OTHER_EVM })],
    ['srcChain', (i) => ({ ...i, srcChain: 1n })],
    ['srcAddress', (i) => ({ ...i, srcAddress: `0x${'11'.repeat(20)}` })],
    ['dstChain', (i) => ({ ...i, dstChain: 999n })],
    ['dstAddress', (i) => ({ ...i, dstAddress: `0x${'22'.repeat(20)}` })],
    ['outputToken', (i) => ({ ...i, outputToken: OTHER_EVM })],
    ['solver', (i) => ({ ...i, solver: OTHER_EVM })],
    ['data', (i) => ({ ...i, data: '0x01' })],
    ['allowPartialFill', (i) => ({ ...i, allowPartialFill: true })],
    ['deadline', (i) => ({ ...i, deadline: 0n })],
  ];
  const PAIRS = BREAK.flatMap((a, n) => BREAK.slice(n + 1).map((b) => [a, b] as const));
  const swaps = SDK_FIXTURES.swaps.filter((c) => c.fee === 'none');
  const base = swaps.filter((c) => c.chain === 'base').slice(0, 3);
  const stellar = swaps.filter((c) => c.chain === 'stellar').slice(0, 2);

  it('has Base and Stellar swaps to break', () => {
    expect(base.length).toBe(3);
    expect(stellar.length).toBe(2);
    expect(PAIRS).toHaveLength(45);
  });

  it.each([...base, ...stellar].map((c) => [c.name, c] as const))('%s', { timeout: 120_000 }, (_n, c) => {
    for (const [[an, a], [bn, b]] of PAIRS) {
      const change = (i: HubIntent) => b(a(i));
      const s = c.chain === 'stellar' ? stellarSubject([stellarSwapWith(c, change)]) : evmSubject(baseSwapWith(c, change));
      const decoded = decodeApprovalRequest(s);
      for (const listing of LISTINGS)
        for (const receivers of RECEIVERS)
          for (const fees of [undefined, 'read'] as const) {
            const o = { listing, nowMs: NOW, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}) };
            expect(readSodaxDeposit(decoded, s.address, o), `${an} + ${bn}`).toStrictEqual(readBefore(decoded, s.address, o));
          }
    }
  });
});

// The three terms checks the pairs above never reach (a fee-free swap has no fee to exceed its approval, and one clock
// is inside every deadline's hour): the fee above its approval, alone and with each other broken field, and the clock at
// both ends of the deadline's hour. Each case is first shown to be the refusal or the swap it is meant to be, so the
// comparison is of the check itself and not of two readings that never got there.
describe('a swap’s fee and deadline limits read the same before and after piece A1', () => {
  const FEE_ABOVE = 'an intent and its fee above their approval';
  const DEADLINE = 'a swap with no deadline, a past one, or one more than an hour away';
  /** One unit more input: the intent and its fee are then one above the approval (the fixtures' fees fill it exactly). */
  const oneAbove = (i: HubIntent): HubIntent => ({ ...i, inputAmount: i.inputAmount + 1n });
  const OTHER: readonly (readonly [string, (i: HubIntent) => HubIntent])[] = [
    ['creator', (i) => ({ ...i, creator: OTHER_EVM })],
    ['srcChain', (i) => ({ ...i, srcChain: 1n })],
    ['srcAddress', (i) => ({ ...i, srcAddress: `0x${'11'.repeat(20)}` })],
    ['dstChain', (i) => ({ ...i, dstChain: 999n })],
    ['dstAddress', (i) => ({ ...i, dstAddress: `0x${'22'.repeat(20)}` })],
    ['outputToken', (i) => ({ ...i, outputToken: OTHER_EVM })],
    ['solver', (i) => ({ ...i, solver: OTHER_EVM })],
    ['allowPartialFill', (i) => ({ ...i, allowPartialFill: true })],
    ['deadline', (i) => ({ ...i, deadline: 0n })],
  ];
  const withFee = SDK_FIXTURES.swaps.filter((c) => c.fee === 'percentage' || c.fee === 'amount');
  const feeSwaps = [...(['percentage', 'amount'] as const).flatMap((fee) => [...withFee.filter((c) => c.chain === 'base' && c.fee === fee).slice(0, 2), ...withFee.filter((c) => c.chain === 'stellar' && c.fee === fee).slice(0, 1)])];
  const subject = (c: Captured, change: (i: HubIntent) => HubIntent) => (c.chain === 'stellar' ? stellarSubject([stellarSwapWith(c, change)]) : evmSubject(baseSwapWith(c, change)));
  const read = (s: ReturnType<typeof subjectOf>, o: Parameters<typeof readSodaxDeposit>[2]) => readSodaxDeposit(decodeApprovalRequest(s), s.address, o);

  it('has fee-carrying Base and Stellar swaps, of both fee kinds', () => {
    expect(feeSwaps.map((c) => `${c.chain}/${c.fee}`)).toEqual(['base/percentage', 'base/percentage', 'stellar/percentage', 'base/amount', 'base/amount', 'stellar/amount']);
  });

  it.each(feeSwaps.map((c) => [`${c.name} (${c.fee})`, c] as const))('%s: an approval one below the intent plus its fee', { timeout: 120_000 }, (_n, c) => {
    const o = { listing: MAINNET_DEMO, nowMs: NOW, receivers: { wallets: WALLETS }, fees: 'read' as const };
    // As captured it is a swap; one unit more input and it is the refusal, by exactly that one unit.
    expect(read(subjectOf(c), o)).toMatchObject({ kind: 'swap' });
    expect(read(subject(c, oneAbove), o)).toMatchObject({ kind: 'unread', why: FEE_ABOVE });
    for (const [name, other] of [['alone', (i: HubIntent) => i] as const, ...OTHER]) {
      const s = subject(c, (i) => other(oneAbove(i)));
      const decoded = decodeApprovalRequest(s);
      for (const listing of LISTINGS)
        for (const receivers of RECEIVERS)
          for (const fees of [undefined, 'read'] as const) {
            const opts = { listing, nowMs: NOW, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}) };
            expect(readSodaxDeposit(decoded, s.address, opts), `fee above approval + ${name}`).toStrictEqual(readBefore(decoded, s.address, opts));
          }
    }
    // With a partly fillable intent the fee comes first: the order of the two checks is part of what is compared.
    expect(read(subject(c, (i) => ({ ...oneAbove(i), allowPartialFill: true })), o)).toMatchObject({ kind: 'unread', why: FEE_ABOVE });
  });

  const clockSwaps = [...SDK_FIXTURES.swaps.filter((c) => c.chain === 'base').slice(0, 3), ...SDK_FIXTURES.swaps.filter((c) => c.chain === 'stellar').slice(0, 2), ...feeSwaps];
  it.each(clockSwaps.map((c, n) => [`${n} ${c.name} (${c.fee})`, c] as const))('%s: the clock an hour and a second before the deadline, an hour before, a second before, and at it', (_n, c) => {
    const s = subjectOf(c);
    const decoded = decodeApprovalRequest(s);
    const shown = readSodaxDeposit(decoded, s.address, { listing: MAINNET_DEMO, nowMs: NOW, receivers: 'shown', fees: 'read' });
    if (shown.kind !== 'swap') throw new Error(`${c.name} is no swap`);
    const deadline = Number(shown.swap.deadline);
    const at = (seconds: number) => read(s, { listing: MAINNET_DEMO, nowMs: seconds * 1000, receivers: { wallets: WALLETS }, fees: 'read' });
    // More than an hour away by one second: refused. Exactly an hour away, and a second before it: a swap. At it: refused.
    expect(at(deadline - 3601)).toMatchObject({ kind: 'unread', why: DEADLINE });
    expect(at(deadline - 3600)).toMatchObject({ kind: 'swap' });
    expect(at(deadline - 1)).toMatchObject({ kind: 'swap' });
    expect(at(deadline)).toMatchObject({ kind: 'unread', why: DEADLINE });
    for (const seconds of [deadline - 3601, deadline - 3600, deadline - 1, deadline, deadline + 1])
      for (const nowMs of [seconds * 1000, seconds * 1000 + 999])
        for (const listing of LISTINGS)
          for (const receivers of RECEIVERS)
            for (const fees of [undefined, 'read'] as const) {
              const opts = { listing, nowMs, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}) };
              expect(readSodaxDeposit(decoded, s.address, opts), `clock ${seconds - deadline} s from the deadline`).toStrictEqual(readBefore(decoded, s.address, opts));
            }
  });
});

describe('every recorded and SDK-built Sui deposit reads the same before and after piece A1', () => {
  const SUI_ALL = [...REAL_SUI.transactions.map((t) => [t.digest, t.transactionData] as const), ...BUILT_SUI.transactions.map((t) => [t.name, t.transactionData] as const)];
  const suiReceivers: readonly (SodaxReceivers | undefined)[] = [undefined, 'shown', { wallets: { evm: BUILT_SUI.evmUser, stellar: BUILT_SUI.stellarUser, sui: BUILT_SUI.user } }];
  const nowMs = (Number(BUILT_SUI.deadline) - 600) * 1000;

  it('has swaps among them', () => {
    const kinds = SUI_ALL.map(([, data]) => {
      const tx = decodeSuiTransactionData(base64Decode(data));
      return readSodaxSuiDeposit(tx, SUI_MAINNET_CHAIN_IDENTIFIER, tx.sender, { listing: REVIEWED_SODAX_LISTING, nowMs, receivers: 'shown', fees: 'read' }).kind;
    });
    expect(kinds).toContain('swap');
  });

  it.each(SUI_ALL)('%s', (_n, data) => {
    const tx = decodeSuiTransactionData(base64Decode(data));
    for (const listing of LISTINGS)
      for (const receivers of suiReceivers)
        for (const fees of [undefined, 'read'] as const)
          for (const signer of [BUILT_SUI.user, tx.sender])
            for (const now of [nowMs, nowMs + LATER_MS]) {
              const o = { listing, nowMs: now, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}) };
              expect(readSodaxSuiDeposit(tx, SUI_MAINNET_CHAIN_IDENTIFIER, signer, o)).toStrictEqual(readSuiBefore(tx, SUI_MAINNET_CHAIN_IDENTIFIER, signer, o));
            }
  });
});

describe('every recorded and built Solana deposit reads the same before and after piece A1', () => {
  type Real = (typeof REAL_SOLANA.transactions)[number] & { readonly details: string | null };
  const real = (REAL_SOLANA.transactions as readonly Real[]).map((t) => {
    const message = decodeSolanaTransaction(base64Decode(t.transaction)).message;
    return [t.signature, message, t.details === null ? undefined : fromHex(t.details), base58.encode(message.accountKeys[0]!)] as const;
  });
  const built = [...BUILT_DEPOSITS, EMPTY_DETAILS].map((d) => [d.name, d.message, d.data, base58.encode(d.message.accountKeys[0]!)] as const);

  it('has swaps among them (the split’s terms and destination are exercised)', () => {
    const kinds = [...real, ...built].map(([, message, data, signer]) => readSodaxSolanaDeposit(message, SOLANA_MAINNET_GENESIS_HASH, signer, { listing: REVIEWED_SODAX_LISTING, nowMs: SOLANA_NOW, receivers: 'shown', fees: 'read', ...(data ? { data } : {}) }).kind);
    expect(kinds).toContain('swap');
  });

  it.each([...real, ...built])('%s', (_n, message, data, signer) => {
    const solanaReceivers: readonly (SodaxReceivers | undefined)[] = [undefined, 'shown', { wallets: { ...WALLETS, solana: signer } }, { wallets: { ...WALLETS, solana: OTHER_SOLANA } }];
    for (const listing of LISTINGS)
      for (const receivers of solanaReceivers)
        for (const fees of [undefined, 'read'] as const)
          for (const withData of [data, undefined])
            for (const nowMs of [SOLANA_NOW, SOLANA_NOW + LATER_MS]) {
              const o = { listing, nowMs, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}), ...(withData ? { data: withData } : {}) };
              expect(readSodaxSolanaDeposit(message, SOLANA_MAINNET_GENESIS_HASH, signer, o)).toStrictEqual(readSolanaBefore(message, SOLANA_MAINNET_GENESIS_HASH, signer, o));
            }
  });
});
