// Piece B2 of the Sonic swaps plan: a swap that pays out on Sonic itself, read by the shared destination check
// (sodax-deposit.ts checkSwapDestination) only for a listing with a `hub` member. One test per behaviour:
// - the SDK's own payouts on Sonic (fixtures/sodax-sonic-payouts.json: from Base, Arbitrum, Stellar, Sui and Solana into
//   S, wS, USDC, USDT and WETH, with and without partner fees) read as swaps to the user's EVM address, the output
//   named by its own token on Sonic;
// - a `hub` member whose `tokens` is inherited, not its own, lists no tokens (S alone pays out); its own reads as before;
// - each wrong recipient (another address, the wrong length, the user's hub or router wallet), token (unlisted, a hub
//   asset named for Sonic, a Sonic token or S named for another network), chain (146 without the member, an
//   inherited member, a neighbour of 146) and term (amounts, fee, partial fill, solver, deadline) is refused;
// - a session without Solana or Sui addresses reads the payout on Sonic, and Solana and Sui payouts as before;
// - the demo's swap floor values a Sonic output by its token there; the demo itself (no `hub` member) refuses them all.
// The partner cards' listing reads every one as before (sodax-s6b2-differential.test.ts, reviewed-programs.test.ts).
import { StrKey } from '@stellar/stellar-base';
import { type Hex, decodeFunctionData, encodeFunctionData, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import { base64Decode, from0xHex, toHex } from '../src/bytes.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { DEMO_CANT_VALUE_WORDS, type DemoAsset, MAINNET_DEMO, assessMainnetDemo, fixedMainnetDemoPrices, sonicSwapFloor } from '../src/mainnet-demo.ts';
import type { MainnetDemoPriceBook } from '../src/mainnet-demo-prices.ts';
import { SOLANA_MAINNET_GENESIS_HASH, decodeSolanaTransaction } from '../src/solana/codec.ts';
import {
  SODAX_HUB_DESTINATION,
  type SodaxAssetListing,
  type SodaxHubListing,
  type SodaxReceivers,
  paysOutOnSonic,
  readSodaxDeposit,
  readSodaxSolanaDeposit,
  readSodaxSuiDeposit,
  sodaxHubWallet,
  sodaxHubWalletOf,
} from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING } from '../src/sodax-hub-assets.ts';
import { SODAX_SONIC_TOKENS, sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';
import { readSodaxSonicIntent } from '../src/sodax-sonic-intent.ts';
import type { DecodedApproval } from '../src/decode/request.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER, decodeSuiTransactionData } from '../src/sui/codec.ts';
import PAYOUTS from './fixtures/sodax-sonic-payouts.json' with { type: 'json' };
import { fromHex } from './solana-sodax-fixtures.ts';
import { type Captured, type HubIntent, EVM_USER, NOW, OTHER_EVM, SDK_FIXTURES, WALLETS, baseSwapWith, evmSubject, feeEntry, stellarSubject, stellarSwapWith, subjectOf } from './sodax-subjects.ts';

const ZERO = '0x0000000000000000000000000000000000000000';
/** The demo's listing with the Sonic tokens as its `hub` member: what a caller that pays out on Sonic passes. */
const LISTING: SodaxAssetListing = { ...MAINNET_DEMO, hub: SODAX_SONIC_TOKENS };
const OWN: SodaxReceivers = { wallets: WALLETS };
/** Each Sonic output by the fixture's name: its address on Sonic (EIP-55), symbol and decimals, written out here. */
const OUTPUTS: Readonly<Record<string, readonly [string, string, number]>> = {
  'Sonic S': [ZERO, 'S', 18],
  'Sonic wS': ['0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38', 'wS', 18],
  'Sonic USDC': ['0x29219dd400f2Bf60E5a23d13Be72B486D4038894', 'USDC', 6],
  'Sonic USDT': ['0x6047828dc181963ba44974801FF68e538dA5eaF9', 'USDT', 6],
  'Sonic WETH': ['0x50c42dEAcD8Fc9773493ED674b675bE577f2634b', 'WETH', 18],
};
const NOT_LISTED = { kind: 'unread', reason: 'wrong_destination', why: 'a swap to a chain the demo doesn’t list' };
const unread = (reason: string, why: string) => ({ kind: 'unread', reason, why });
const NOT_YOURS = unread('wrong_destination', 'a recipient that isn’t yours');
const WRONG_LENGTH = unread('wrong_destination', 'a recipient of the wrong length');
const UNLISTED_OUTPUT = unread('unknown_call', 'a swap into an asset the demo doesn’t list');

const EVM = PAYOUTS.evm as unknown as readonly Captured[];
const STELLAR = PAYOUTS.stellar as unknown as readonly Captured[];
const fixture = (list: readonly Captured[], name: string, fee = 'none'): Captured => {
  const c = list.find((x) => x.name === name && x.fee === fee);
  if (!c) throw new Error(`no fixture ${name} (${fee})`);
  return c;
};
const read = (c: Captured, o: { listing?: SodaxAssetListing; receivers?: SodaxReceivers; fees?: 'read'; nowMs?: number } = {}) => {
  const s = subjectOf(c);
  return readSodaxDeposit(decodeApprovalRequest(s), s.address, { listing: o.listing ?? LISTING, nowMs: o.nowMs ?? NOW, receivers: o.receivers ?? OWN, ...(o.fees ? { fees: o.fees } : {}) });
};
const BASE_USDC_TO_USDC = fixture(EVM, 'Base USDC → Sonic USDC');
const STELLAR_USDC_TO_USDC = fixture(STELLAR, 'Stellar USDC → Sonic USDC');
/** A Base or a Stellar payout with its intent changed by `change`, read with `o`. */
const readWith = (c: Captured, change: (i: HubIntent) => HubIntent, o: Parameters<typeof read>[1] = {}) => {
  const s = c.chain === 'stellar' ? stellarSubject([stellarSwapWith(c, change)]) : evmSubject(baseSwapWith(c, change), c.chain === 'arbitrum' ? 42161 : 8453);
  return readSodaxDeposit(decodeApprovalRequest(s), s.address, { listing: o.listing ?? LISTING, nowMs: o.nowMs ?? NOW, receivers: o.receivers ?? OWN, ...(o.fees ? { fees: o.fees } : {}) });
};

/** The swap reading every built payout should give, from its name and amounts. */
function expected(p: { name: string; amount: string; fee?: string; feeAmount?: string }) {
  const [token, symbol, decimals] = OUTPUTS[p.name.split(' → ')[1]!]!;
  const fee = p.fee !== undefined && p.fee !== 'none' ? BigInt(p.feeAmount!) : 0n;
  return {
    toChain: 'Sonic',
    recipient: EVM_USER,
    minimumOutput: (900_000 / 10 ** decimals).toFixed(decimals).replace(/\.?0+$/u, ''),
    outputSymbol: symbol,
    outputToken: token,
    approved: BigInt(p.amount),
    inputAmount: BigInt(p.amount) - fee,
    minOutputAmount: 900_000n,
    ...(fee > 0n ? { fee: { amount: fee, receiver: '0x3333333333333333333333333333333333333333' } } : {}),
  };
}

describe('the SDK’s own payouts on Sonic', () => {
  it('cover every demo source into S and the four Sonic tokens, with each kind of fee', () => {
    expect(PAYOUTS.sdk).toBe('2.4.0');
    expect(new Set([...EVM, ...STELLAR].map((c) => c.name.split(' → ')[0]))).toEqual(new Set(['Base ETH', 'Base USDC', 'Base EURC', 'Arbitrum ETH', 'Arbitrum USDC', 'Stellar XLM', 'Stellar USDC']));
    for (const list of [EVM, STELLAR, PAYOUTS.sui, PAYOUTS.solana]) expect(new Set(list.map((c) => c.name.split(' → ')[1]))).toEqual(new Set(Object.keys(OUTPUTS)));
    expect(new Set([...EVM, ...STELLAR, ...PAYOUTS.sui, ...PAYOUTS.solana].map((c) => c.fee))).toEqual(new Set(['none', 'percentage', 'amount']));
    // The hub wallets the capture used are the ones core derives.
    expect(PAYOUTS.hubWallets).toEqual({
      base: sodaxHubWalletOf('base', EVM_USER),
      arbitrum: sodaxHubWalletOf('arbitrum', EVM_USER),
      stellar: sodaxHubWalletOf('stellar', PAYOUTS.stellarUser),
      sui: sodaxHubWalletOf('sui', PAYOUTS.suiUser),
      solana: sodaxHubWalletOf('solana', PAYOUTS.solanaUser),
    });
  });

  it.each([...EVM, ...STELLAR].map((c) => [`${c.name} (${c.fee})`, c] as const))('%s: a swap to the user’s EVM address on Sonic, the output by its token there', (_n, c) => {
    const r = read(c, { fees: 'read' });
    expect(r.kind).toBe('swap');
    if (r.kind !== 'swap') return;
    expect(r.swap).toMatchObject(expected(c));
    expect(paysOutOnSonic(r.swap) && !('outputHubAsset' in r.swap)).toBe(true);
    // 'shown' reads the same recipient and output (it only skips the binding and the clock).
    expect(read(c, { fees: 'read', receivers: 'shown' })).toStrictEqual(r);
  });

  it.each(PAYOUTS.sui.map((t) => [`${t.name} (${t.fee})`, t] as const))('%s (from Sui): the same', (_n, t) => {
    const tx = decodeSuiTransactionData(base64Decode(t.transactionData));
    const nowMs = Number(PAYOUTS.nowSeconds.sui) * 1000;
    const r = readSodaxSuiDeposit(tx, SUI_MAINNET_CHAIN_IDENTIFIER, tx.sender, { listing: LISTING, nowMs, receivers: { wallets: { ...WALLETS, sui: PAYOUTS.suiUser } }, fees: 'read' });
    expect(r.kind).toBe('swap');
    if (r.kind === 'swap') expect(r.swap).toMatchObject(expected(t));
  });

  it.each(PAYOUTS.solana.map((t) => [`${t.name} (${t.fee})`, t] as const))('%s (from Solana): the same', (_n, t) => {
    const { message } = decodeSolanaTransaction(base64Decode(t.tx.data));
    const nowMs = Number(PAYOUTS.nowSeconds.solana) * 1000;
    const r = readSodaxSolanaDeposit(message, SOLANA_MAINNET_GENESIS_HASH, t.tx.from, { listing: LISTING, nowMs, receivers: { wallets: { ...WALLETS, solana: PAYOUTS.solanaUser } }, fees: 'read', data: fromHex(t.relayData.payload) });
    expect(r.kind).toBe('swap');
    if (r.kind === 'swap') expect(r.swap).toMatchObject(expected(t));
  });

  it('a session without Solana or Sui addresses reads the payout on Sonic, and Solana and Sui payouts as before', () => {
    expect(WALLETS).toEqual({ evm: EVM_USER, stellar: expect.any(String) });
    for (const c of [...EVM, ...STELLAR]) expect(read(c, { fees: 'read' }).kind, c.name).toBe('swap');
    for (const c of SDK_FIXTURES.solsuiSwaps) {
      expect(read(c, { fees: 'read' }), c.name).toEqual(read(c, { fees: 'read', listing: MAINNET_DEMO }));
      expect(read(c, { fees: 'read' }), c.name).toEqual(NOT_LISTED);
    }
  });
});

describe('the recipient on Sonic: exactly 20 bytes, the user’s one EVM address', () => {
  const stellarKey = toHex(StrKey.decodeEd25519PublicKey(PAYOUTS.stellarUser));
  const WRONG: readonly (readonly [string, Hex, object])[] = [
    ['another address', OTHER_EVM as Hex, NOT_YOURS],
    ['the user’s Base hub wallet', sodaxHubWalletOf('base', EVM_USER) as Hex, NOT_YOURS],
    ['the user’s hub wallet for 146', sodaxHubWallet(146, from0xHex(EVM_USER)) as Hex, NOT_YOURS],
    ['the user’s Sodax router wallet on Sonic', sodaxSonicRouterWallet(EVM_USER) as Hex, NOT_YOURS],
    ['the zero address', ZERO as Hex, NOT_YOURS],
    ['19 bytes of the address', EVM_USER.slice(0, 40) as Hex, WRONG_LENGTH],
    ['21 bytes (the address and a zero)', `${EVM_USER}00` as Hex, WRONG_LENGTH],
    ['the address as a 32-byte word', `0x${'00'.repeat(12)}${EVM_USER.slice(2)}` as Hex, WRONG_LENGTH],
    ['no bytes', '0x', WRONG_LENGTH],
    ['the user’s Stellar account, as a Stellar payout names it', `0x000000120000000000000000${stellarKey}` as Hex, WRONG_LENGTH],
    ['the user’s Sui address', PAYOUTS.suiUser as Hex, WRONG_LENGTH],
  ];

  it.each(WRONG.map(([n, a, r]) => [n, a, r] as const))('%s is refused', (_n, dstAddress, refusal) => {
    for (const c of [BASE_USDC_TO_USDC, STELLAR_USDC_TO_USDC, fixture(EVM, 'Arbitrum ETH → Sonic S')]) expect(readWith(c, (i) => ({ ...i, dstAddress })), c.name).toEqual(refusal);
  });

  it('is the user’s in any letter case; with \'shown\' it is read, not bound, and still only 20 bytes', () => {
    for (const a of [EVM_USER.toLowerCase(), `0x${EVM_USER.slice(2).toUpperCase()}`] as Hex[]) expect(readWith(BASE_USDC_TO_USDC, (i) => ({ ...i, dstAddress: a })).kind).toBe('swap');
    const shown = readWith(BASE_USDC_TO_USDC, (i) => ({ ...i, dstAddress: OTHER_EVM as Hex }), { receivers: 'shown' });
    expect(shown.kind === 'swap' && shown.swap.recipient).toBe(OTHER_EVM);
    expect(readWith(BASE_USDC_TO_USDC, (i) => ({ ...i, dstAddress: `${EVM_USER}00` as Hex }), { receivers: 'shown' })).toEqual(WRONG_LENGTH);
  });
});

describe('the output on Sonic: S or a listed Sonic token, by its own address there', () => {
  /** Every hub asset the demo lists (each spoke network's assets). */
  const HUB_ASSETS = [
    ...Object.values(MAINNET_DEMO.evm).flatMap((c) => [c.native, ...Object.values(c.tokens)]),
    MAINNET_DEMO.stellar.native,
    ...Object.values(MAINNET_DEMO.stellar.assets),
    ...[MAINNET_DEMO.solana, MAINNET_DEMO.sui].flatMap((p) => [p.native, ...Object.values(p.tokens)]),
  ].map((a) => a.sodaxHubAsset as Hex);

  it('takes each listed token in any letter case, named as the listing has it', () => {
    for (const [token] of Object.values(OUTPUTS)) {
      for (const spelling of [token.toLowerCase(), token] as Hex[]) {
        const r = readWith(BASE_USDC_TO_USDC, (i) => ({ ...i, outputToken: spelling }));
        expect(r.kind === 'swap' && paysOutOnSonic(r.swap) && r.swap.outputToken, spelling).toBe(token);
      }
    }
  });

  it('reads a `hub` member whose `tokens` is inherited as listing no tokens: S still pays out, every token is refused', () => {
    const tokens = Object.create({ tokens: SODAX_SONIC_TOKENS.tokens }) as { tokens: typeof SODAX_SONIC_TOKENS.tokens };
    const hub = Object.assign(tokens, { native: SODAX_SONIC_TOKENS.native }) as SodaxAssetListing['hub'] & object;
    expect(hub.tokens).toBe(SODAX_SONIC_TOKENS.tokens);
    expect(Object.hasOwn(hub, 'tokens')).toBe(false);
    const listing: SodaxAssetListing = { ...MAINNET_DEMO, hub };
    for (const [name, [token]] of Object.entries(OUTPUTS)) {
      for (const c of [BASE_USDC_TO_USDC, STELLAR_USDC_TO_USDC]) {
        const r = readWith(c, (i) => ({ ...i, outputToken: token as Hex }), { listing });
        if (token === ZERO) expect(r.kind === 'swap' && paysOutOnSonic(r.swap) && r.swap.outputSymbol, `${c.name} ${name}`).toBe('S');
        else expect(r, `${c.name} ${name}`).toEqual(UNLISTED_OUTPUT);
      }
    }
  });

  it('reads a `hub` member with its own `tokens` as before: each listed token pays out', () => {
    const listing: SodaxAssetListing = { ...MAINNET_DEMO, hub: { native: SODAX_SONIC_TOKENS.native, tokens: SODAX_SONIC_TOKENS.tokens } };
    for (const [name, [token, symbol]] of Object.entries(OUTPUTS)) {
      for (const c of [BASE_USDC_TO_USDC, STELLAR_USDC_TO_USDC]) {
        const own = readWith(c, (i) => ({ ...i, outputToken: token as Hex }), { listing });
        expect(own, `${c.name} ${name}`).toEqual(readWith(c, (i) => ({ ...i, outputToken: token as Hex })));
        expect(own.kind === 'swap' && paysOutOnSonic(own.swap) && own.swap.outputSymbol, `${c.name} ${name}`).toBe(symbol);
      }
    }
  });

  it('refuses a Sonic token the listing doesn’t have (SODA, which a real Sui deposit paid out in, and others)', () => {
    for (const outputToken of ['0x7c7d53EEcda37a87ce0D5bf8E0b24512A48dC963', OTHER_EVM, `0x${'00'.repeat(19)}01`] as Hex[]) {
      for (const c of [BASE_USDC_TO_USDC, STELLAR_USDC_TO_USDC]) expect(readWith(c, (i) => ({ ...i, outputToken })), `${c.name} ${outputToken}`).toEqual(UNLISTED_OUTPUT);
    }
  });

  it('refuses every hub asset the demo lists, named for Sonic', () => {
    expect(HUB_ASSETS.length).toBeGreaterThan(8);
    for (const outputToken of HUB_ASSETS) for (const c of [BASE_USDC_TO_USDC, STELLAR_USDC_TO_USDC]) expect(readWith(c, (i) => ({ ...i, outputToken })), `${c.name} ${outputToken}`).toEqual(UNLISTED_OUTPUT);
  });

  it('refuses S and each Sonic token named for another network', () => {
    const stellarKey = toHex(StrKey.decodeEd25519PublicKey(PAYOUTS.stellarUser));
    const OTHER = [
      [30n, EVM_USER],
      [23n, EVM_USER],
      [27n, `0x000000120000000000000000${stellarKey}`],
      [1n, `0x${'11'.repeat(32)}`],
      [21n, `0x${'22'.repeat(32)}`],
    ] as const;
    for (const [token] of Object.values(OUTPUTS))
      for (const [dstChain, dstAddress] of OTHER)
        for (const c of [BASE_USDC_TO_USDC, STELLAR_USDC_TO_USDC]) {
          // 'shown', so a Solana or Sui recipient of the right length passes and the output is what is checked.
          const r = readWith(c, (i) => ({ ...i, dstChain, dstAddress: dstAddress as Hex, outputToken: token as Hex }), { receivers: 'shown' });
          expect(r, `${c.name} ${token} on ${dstChain}`).toEqual(UNLISTED_OUTPUT);
        }
  });
});

describe('the chain: Sonic only for a listing with its own `hub` member', () => {
  it('refuses a payout on 146 for a listing without the member, as before (the demo’s, and the partner cards’)', () => {
    for (const listing of [MAINNET_DEMO, REVIEWED_SODAX_LISTING] as SodaxAssetListing[]) for (const c of [...EVM, ...STELLAR]) expect(read(c, { listing, fees: 'read' }), c.name).toEqual(NOT_LISTED);
  });

  it('refuses it for a listing whose member is inherited, not its own', () => {
    const inherited = Object.assign(Object.create({ hub: SODAX_SONIC_TOKENS }) as object, MAINNET_DEMO) as SodaxAssetListing;
    expect(inherited.hub).toBe(SODAX_SONIC_TOKENS);
    for (const c of [BASE_USDC_TO_USDC, STELLAR_USDC_TO_USDC]) expect(read(c, { listing: inherited }), c.name).toEqual(NOT_LISTED);
  });

  it('refuses the ids beside 146, and reads 146 as the hub’s own id', () => {
    expect(SODAX_HUB_DESTINATION).toEqual({ name: 'Sonic', relayChainId: 146 });
    for (const dstChain of [0n, 145n, 147n, 146n + (1n << 64n), 146n << 8n]) expect(readWith(BASE_USDC_TO_USDC, (i) => ({ ...i, dstChain })), String(dstChain)).toEqual(NOT_LISTED);
  });
});

describe('the intent’s terms on a payout on Sonic: the same as on every network', () => {
  const FIRST: readonly (readonly [string, (i: HubIntent) => HubIntent, object, Parameters<typeof read>[1]?])[] = [
    ['another creator', (i) => ({ ...i, creator: OTHER_EVM as Hex }), unread('wrong_destination', 'a swap created for another hub wallet')],
    ['another source chain', (i) => ({ ...i, srcChain: 146n }), unread('wrong_destination', 'a swap that names another source chain')],
    ['an input above the approval', (i) => ({ ...i, inputAmount: i.inputAmount + 1n }), unread('unknown_call', 'an intent above its approval')],
    ['a named solver', (i) => ({ ...i, solver: OTHER_EVM as Hex }), unread('unknown_call', 'a swap only a named solver can fill')],
    ['a fee entry, fees not read', (i) => ({ ...i, inputAmount: i.inputAmount - 1000n, data: feeEntry(1000n, OTHER_EVM) }), unread('unknown_call', 'a swap carrying a fee or delivery data')],
    ['a fee entry above the approval', (i) => ({ ...i, data: feeEntry(1000n, OTHER_EVM) }), unread('unknown_call', 'an intent and its fee above their approval'), { fees: 'read' }],
    ['partly fillable', (i) => ({ ...i, allowPartialFill: true }), unread('unknown_call', 'a swap that can be partly filled')],
    ['no deadline', (i) => ({ ...i, deadline: 0n }), unread('unknown_call', 'a swap with no deadline, a past one, or one more than an hour away')],
    ['a past deadline', (i) => ({ ...i, deadline: BigInt(NOW / 1000) }), unread('unknown_call', 'a swap with no deadline, a past one, or one more than an hour away')],
    ['a deadline more than an hour away', (i) => ({ ...i, deadline: BigInt(NOW / 1000) + 3_601n }), unread('unknown_call', 'a swap with no deadline, a past one, or one more than an hour away')],
  ];
  it.each(FIRST.map(([n, f, r, o]) => [n, f, r, o] as const))('%s is refused', (_n, change, refusal, o) => {
    for (const c of [BASE_USDC_TO_USDC, STELLAR_USDC_TO_USDC]) expect(readWith(c, change, o), c.name).toEqual(refusal);
  });

  it('a swap into the very token it spends is refused (S into S included)', () => {
    // A deposit spends a hub asset, which no Sonic token is: a listing that names one as a Sonic token shows the rule.
    const hubUsdc = MAINNET_DEMO.evm[8453]!.tokens['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913']!.sodaxHubAsset as Hex;
    const odd: SodaxAssetListing = { ...MAINNET_DEMO, hub: { native: SODAX_SONIC_TOKENS.native, tokens: { ...SODAX_SONIC_TOKENS.tokens, [hubUsdc]: { symbol: 'USDC', decimals: 6 } } } };
    for (const spelling of [hubUsdc, hubUsdc.toLowerCase() as Hex]) expect(readWith(BASE_USDC_TO_USDC, (i) => ({ ...i, outputToken: spelling }), { listing: odd }), spelling).toEqual(unread('unknown_call', 'a swap into the asset it spends'));
    // The same listing still reads the payout into another token.
    expect(readWith(BASE_USDC_TO_USDC, (i) => i, { listing: odd }).kind).toBe('swap');
  });

  it('a payout whose recipient can’t be checked (no receivers) is refused before its destination is read', () => {
    const s = subjectOf(BASE_USDC_TO_USDC);
    expect(readSodaxDeposit(decodeApprovalRequest(s), s.address, { listing: LISTING, nowMs: NOW })).toEqual(unread('unknown_call', 'a swap whose recipient can’t be checked'));
  });
});

describe('the demo’s swap floor on a Sonic output', () => {
  const usd = (n: number) => BigInt(Math.round(n * 1e6));
  const priced = (symbol: string, decimals: number, price: number): DemoAsset => ({ symbol, priceAsset: symbol, decimals, priceUsdMicros: usd(price) }) as DemoAsset;
  /** The book with every asset live at the fixed table's prices. */
  const live = (): MainnetDemoPriceBook => {
    const b = fixedMainnetDemoPrices();
    return { ...b, assets: Object.fromEntries(Object.entries(b.assets).map(([k, v]) => [k, { ...v, source: 'live' }])) } as MainnetDemoPriceBook;
  };
  const USDC = MAINNET_DEMO.evm[8453]!.tokens['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913']!;
  const HUB: SodaxHubListing<DemoAsset> = { native: priced('ETH', 18, 1), tokens: { '0x29219dd400f2Bf60E5a23d13Be72B486D4038894': priced('USDC', 6, 1) } };
  const terms = (outputToken: string, minOutputAmount: bigint) => ({ input: USDC, amount: 1_000_000n, outputToken, minOutputAmount });

  it('finds the output’s price by its token on Sonic, in any letter case', () => {
    const book = live();
    for (const token of ['0x29219dd400f2Bf60E5a23d13Be72B486D4038894', '0x29219dd400f2bf60e5a23d13be72b486d4038894']) {
      expect(sonicSwapFloor(terms(token, 1_000_000n), book, HUB)).toMatchObject({ below: false });
      expect(sonicSwapFloor(terms(token, 700_000n), book, HUB)).toMatchObject({ below: true });
    }
    // S by the zero address: the hub's `native` entry.
    expect(sonicSwapFloor(terms(ZERO, 10n ** 18n), book, HUB)).toMatchObject({ below: false });
  });

  it('values no token for a `hub` member whose `tokens` is inherited (S still has its floor)', () => {
    const book = live();
    const inherited = Object.assign(Object.create({ tokens: HUB.tokens }) as object, { native: HUB.native }) as SodaxHubListing<DemoAsset>;
    expect(inherited.tokens).toBe(HUB.tokens);
    expect(sonicSwapFloor(terms('0x29219dd400f2Bf60E5a23d13Be72B486D4038894', 1_000_000n), book, HUB)).toMatchObject({ below: false });
    expect(sonicSwapFloor(terms('0x29219dd400f2Bf60E5a23d13Be72B486D4038894', 1_000_000n), book, inherited)).toBe('unlisted');
    expect(sonicSwapFloor(terms(ZERO, 10n ** 18n), book, inherited)).toMatchObject({ below: false });
  });

  it('values the output at the book’s price, never at the listing entry’s own', () => {
    const book = live();
    const usdc = BigInt(book.assets.USDC.usdMicros);
    // The entry's own price far above the book's: at the book's, 0.7 USDC for 1 USDC is under the floor.
    const dear: SodaxHubListing<DemoAsset> = { native: HUB.native, tokens: { '0x29219dd400f2Bf60E5a23d13Be72B486D4038894': priced('USDC', 6, 10) } };
    expect(sonicSwapFloor(terms('0x29219dd400f2Bf60E5a23d13Be72B486D4038894', 700_000n), book, dear)).toMatchObject({ below: true, inputUsdMicros: usdc, minimumUsdMicros: (usdc * 7n) / 10n });
    // Far below it: at the book's, 0.9 USDC for 1 USDC is above the floor.
    const cheap: SodaxHubListing<DemoAsset> = { native: HUB.native, tokens: { '0x29219dd400f2Bf60E5a23d13Be72B486D4038894': priced('USDC', 6, 0.1) } };
    expect(sonicSwapFloor(terms('0x29219dd400f2Bf60E5a23d13Be72B486D4038894', 900_000n), book, cheap)).toMatchObject({ below: false, minimumUsdMicros: (usdc * 9n) / 10n });
  });

  it('values wS at S’s price and Sonic’s WETH at ETH’s (their price assets), never by their symbols', () => {
    const book = live();
    const [sPrice, ethPrice, usdc] = [BigInt(book.assets.S.usdMicros), BigInt(book.assets.ETH.usdMicros), BigInt(book.assets.USDC.usdMicros)];
    const entry = (symbol: string, priceAsset: string): DemoAsset => ({ symbol, priceAsset, decimals: 18, priceUsdMicros: 1n }) as DemoAsset;
    const hub: SodaxHubListing<DemoAsset> = { native: entry('S', 'S'), tokens: { '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38': entry('wS', 'S'), '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b': entry('WETH', 'ETH') } };
    // Just over and just under 80% of the 1 USDC that goes in, at each price asset's book price.
    for (const [token, price] of [['0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38', sPrice], ['0x50c42dEAcD8Fc9773493ED674b675bE577f2634b', ethPrice]] as const) {
      const atFloor = (usdc * 8n * 10n ** 18n) / (10n * price);
      const over = sonicSwapFloor(terms(token, atFloor + 1n), book, hub);
      expect(over, token).toMatchObject({ below: false, minimumUsdMicros: ((atFloor + 1n) * price) / 10n ** 18n });
      expect(sonicSwapFloor(terms(token, (atFloor * 9n) / 10n), book, hub), token).toMatchObject({ below: true });
    }
    // Its price asset (S) on the fixed table: refused, though the symbol's own would be live; WETH keeps its floor.
    const fixedS = { ...book, assets: { ...book.assets, S: { ...book.assets.S, source: 'fixed' } } } as MainnetDemoPriceBook;
    expect(() => sonicSwapFloor(terms('0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38', 1n), fixedS, hub)).toThrow(DEMO_CANT_VALUE_WORDS);
    expect(sonicSwapFloor(terms('0x50c42dEAcD8Fc9773493ED674b675bE577f2634b', 1n), fixedS, hub)).not.toBeNull();
  });

  it('values nothing it can’t find: an unlisted token, no hub listing (the demo’s today), an asset the book doesn’t price', () => {
    const book = live();
    expect(sonicSwapFloor(terms(OTHER_EVM, 1_000_000n), book, HUB)).toBe('unlisted');
    expect(sonicSwapFloor(terms('0x29219dd400f2Bf60E5a23d13Be72B486D4038894', 1_000_000n), book)).toBe('unlisted');
    expect(sonicSwapFloor(terms('0x29219dd400f2Bf60E5a23d13Be72B486D4038894', 1_000_000n), book, undefined)).toBe('unlisted');
    expect(sonicSwapFloor(terms(ZERO, 1n), book, { native: priced('SODA', 18, 0.1), tokens: {} })).toBe('unlisted');
    // An entry with no price asset, or one the book doesn't have, is not valued (and never by its symbol).
    expect(sonicSwapFloor(terms(ZERO, 1n), book, { native: { symbol: 'USDC', decimals: 6, priceUsdMicros: 1n } as DemoAsset, tokens: {} })).toBe('unlisted');
    // A hub asset is not a Sonic token: never found here, even one the demo lists.
    expect(sonicSwapFloor(terms(USDC.sodaxHubAsset!, 1_000_000n), book, HUB)).toBe('unlisted');
  });

  it('has no floor while either price is the fixed table’s', () => {
    expect(sonicSwapFloor(terms('0x29219dd400f2Bf60E5a23d13Be72B486D4038894', 1n), fixedMainnetDemoPrices(), HUB)).toBeNull();
  });

  it('the demo itself (no `hub` member) refuses every payout on Sonic as a chain it doesn’t list', () => {
    for (const c of [...EVM, ...STELLAR]) {
      const r = assessMainnetDemo(subjectOf(c), NOW, live(), OWN);
      expect(r.ok, c.name).toBe(false);
      if (!r.ok) expect([r.reason, r.message], c.name).toEqual(['mainnet_demo_wrong_destination', 'This sends funds somewhere other than your own wallet (a swap to a chain the demo doesn’t list), so the mainnet demo won’t sign it']);
    }
  });
});

// With the createIntent reader (piece B1): a swap that starts and ends on Sonic, the SDK's own (`sonic` in the
// fixture), read through that reader's own source checks and this destination check.
describe('Sonic to Sonic, through the createIntent reader', () => {
  const INTENTS = parseAbi([
    'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
  ]);
  type Tx = { to: Hex; value: string; data: Hex };
  type Intent = Extract<ReturnType<typeof decodeFunctionData<typeof INTENTS>>, { functionName: 'createIntent' }>['args'][0];
  const SONIC = PAYOUTS.sonic as unknown as readonly { name: string; amount: string; tx: Tx & { from: string } }[];
  const readSonic = (tx: Tx, o: { receivers?: SodaxReceivers; listing?: SodaxAssetListing } = {}) => {
    const decoded = decodeApprovalRequest(evmSubject(tx, 146)) as Extract<DecodedApproval, { kind: 'evm_tx' }>;
    return readSodaxSonicIntent(decoded.tx, EVM_USER, { listing: o.listing ?? LISTING, receivers: o.receivers ?? OWN, nowMs: NOW });
  };
  const withIntent = (tx: Tx, change: (i: Intent) => Intent): Tx => {
    const intent = change(decodeFunctionData({ abi: INTENTS, data: tx.data }).args[0] as Intent);
    return { ...tx, data: encodeFunctionData({ abi: INTENTS, functionName: 'createIntent', args: [intent] }), value: intent.inputToken.toLowerCase() === ZERO ? intent.inputAmount.toString() : '0' };
  };
  const named = (name: string) => SONIC.find((s) => s.name === name)!.tx;

  it('are the SDK’s S → USDC, USDT → WETH and USDC → S on Sonic, created by the user’s router wallet', () => {
    expect(SONIC.map((s) => s.name)).toEqual(['Sonic S → Sonic USDC', 'Sonic USDT → Sonic WETH', 'Sonic USDC → Sonic S']);
    for (const s of SONIC) expect((decodeFunctionData({ abi: INTENTS, data: s.tx.data }).args[0] as Intent).creator, s.name).toBe(sodaxSonicRouterWallet(EVM_USER));
  });

  it.each(SONIC.map((s) => [s.name, s] as const))('%s: a swap to the user’s own address on Sonic', (_n, s) => {
    const r = readSonic(s.tx);
    expect(r.kind).toBe('swap');
    if (r.kind !== 'swap') return;
    expect(r.swap).toMatchObject({ ...expected(s), approved: BigInt(s.amount) });
    expect(readSonic(s.tx, { receivers: 'shown' })).toStrictEqual(r);
  });

  it('refuses the router wallet, another address and the address padded to a word as the recipient', () => {
    for (const s of SONIC) {
      expect(readSonic(withIntent(s.tx, (i) => ({ ...i, dstAddress: sodaxSonicRouterWallet(EVM_USER) as Hex }))), s.name).toEqual(NOT_YOURS);
      expect(readSonic(withIntent(s.tx, (i) => ({ ...i, dstAddress: OTHER_EVM as Hex }))), s.name).toEqual(NOT_YOURS);
      expect(readSonic(withIntent(s.tx, (i) => ({ ...i, dstAddress: `0x${'00'.repeat(12)}${EVM_USER.slice(2)}` as Hex }))), s.name).toEqual(WRONG_LENGTH);
    }
  });

  it('refuses a swap into the very token it spends: S into S, USDT into USDT, USDC into USDC', () => {
    for (const s of SONIC) {
      const input = (decodeFunctionData({ abi: INTENTS, data: s.tx.data }).args[0] as Intent).inputToken;
      for (const outputToken of [input, input.toLowerCase() as Hex]) expect(readSonic(withIntent(s.tx, (i) => ({ ...i, outputToken }))), s.name).toEqual(unread('unknown_call', 'a swap into the asset it spends'));
    }
  });

  it('without the listing’s `hub` member nothing on Sonic is read', () => {
    for (const s of SONIC) expect(readSonic(s.tx, { listing: MAINNET_DEMO }).kind, s.name).toBe('unread');
  });
});
