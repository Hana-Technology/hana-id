// The mainnet demo paying out on Solana (Sodax relay 1) and Sui (relay 21), stage A1 of Solana and Sui mainnet: a swap
// or the USDC bridge from Base, Arbitrum or Stellar may deliver SOL, SUI or USDC there, only to the session's own Solana
// or Sui address, under the same cap and checks. These requests all originate elsewhere. Requests are @sodax/sdk 2.4.0's own
// (fixtures/sodax-sdk-requests.json `solsuiSwaps`, `solsuiBridges`), changed one field at a time. A session without a
// Solana or Sui address (that chain's switch off, or an SDK that doesn't take it) reads every request exactly as before.
import { base58 } from '@scure/base';
import { type Hex, decodeFunctionData, encodeFunctionData } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { type DemoAssessment, type DemoBridgeRecipients, MAINNET_DEMO, MAINNET_DEMO_RULE, fixedMainnetDemoPrices, mainnetDemoPagePrices, mainnetDemoState, sodaxOwnAddresses } from '../src/mainnet-demo.ts';
import { assessFullReading } from './full-reading.ts';
import { REVIEWED_PROGRAMS } from '../src/reviewed-programs.ts';
import { REVIEWED_SODAX_LISTING, SODAX_HUB_ASSETS } from '../src/sodax-hub-assets.ts';
import { SODAX, SODAX_NETWORKS, SODAX_USDC_VAULT_MEMBERS, readSodaxDeposit, sodaxHubWalletOf } from '../src/sodax-deposit.ts';
import { checksumEvmAddress, parseSolanaAddress, parseSuiAddress, solanaAddress } from '../src/addresses.ts';
import { assessMainnetDemoBefore } from './mainnet-demo-before-reader.ts';
import { OTHER, USER } from './stellar-fixtures.ts';
import {
  ARBITRUM_HUB_WALLET,
  BASE_HUB_WALLET,
  type Captured,
  EVM_USER,
  HUB_TRANSFER_ABI,
  HUB_VAULT_ABI,
  NOW,
  OTHER_EVM,
  SDK_FIXTURES,
  WALLETS,
  baseCallsWith,
  baseDepositTo,
  baseOuterWith,
  baseSwapWith,
  depositOp,
  evmSubject,
  stellarCallsWith,
  stellarSubject,
  stellarSwapWith,
  subjectOf,
} from './sodax-subjects.ts';

const SOLANA_USER = SDK_FIXTURES.solanaUser;
const SUI_USER = SDK_FIXTURES.suiUser;
/** Another user's Solana and Sui addresses (seed 32 × 0x0a, as the capture derives its own). */
const OTHER_SOLANA = '5Z6Ay5NEcbg3xhopc522sBCRXQujkTiuDRnHGfQdcnSf';
const OTHER_SUI = '0x20a755d3216663a3ba2c0148d98ede2fe55a8f4d0273d2edcbe4149bf88b1f08';
/** The session's four addresses: what the vault passes when the build has both switches on and the SDK takes both. */
const ALL_WALLETS = { ...WALLETS, solana: SOLANA_USER, sui: SUI_USER } as const;

const SOL_HUB = '0x0c09e69a4528945de6d16c7e469dea6996fdf636' as Hex;
const SOL_USDC_HUB = '0xC3f020057510ffE10Ceb882e1B48238b43d78a5e' as Hex;
const SUI_HUB = '0x4676b2a551b25c04e235553c1c81019337384673' as Hex;
const SUI_USDC_HUB = '0x5635369c8a29A081d26C2e9e28012FCa548BA0Cb' as Hex;
const BASE_USDC_HUB = '0x72E852545B024ddCbc5b70C1bCBDAA025164259C' as Hex;
/** Sodax tokens on Solana and Sui the demo doesn't list (@sodax/types 2.4.0): bnUSD and SODA on Solana, bnUSD and legacy bnUSD on Sui. */
const UNLISTED_PAYOUT_HUBS = [
  ['Solana bnUSD', 1n, '0x14C65b1CDc0B821569081b1F77342dA0D0CbF439'],
  ['Solana SODA', 1n, '0x07Db7b1a96ebE474B20F52fF487cEE415adee79e'],
  ['Sui bnUSD', 21n, '0xDf23097B9AEb917Bf8fb70e99b6c528fffA35364'],
  ['Sui legacy bnUSD', 21n, '0xddf6ad38f9c9451c1f4cdf369040f6869e37393e'],
] as const;

const PRICES = fixedMainnetDemoPrices();
const MODES: readonly (DemoBridgeRecipients | undefined)[] = [{ wallets: WALLETS }, 'shown', undefined];
const assess = (s: ApprovalSubject, recipients: DemoBridgeRecipients | undefined): DemoAssessment => assessFullReading(s, NOW, PRICES, recipients);
const ok = (s: ApprovalSubject, recipients: DemoBridgeRecipients = { wallets: ALL_WALLETS }) => {
  const r = assess(s, recipients);
  if (!r.ok) throw new Error(`refused: ${r.reason} ${r.message}`);
  return r;
};
const refused = (s: ApprovalSubject, recipients: DemoBridgeRecipients = { wallets: ALL_WALLETS }) => {
  const r = assess(s, recipients);
  if (r.ok) throw new Error('allowed');
  return r;
};

const SWAPS = SDK_FIXTURES.solsuiSwaps.filter((c) => c.fee === 'none');
const FEE_SWAPS = SDK_FIXTURES.solsuiSwaps.filter((c) => c.fee !== 'none');
const BRIDGES = SDK_FIXTURES.solsuiBridges;
const named = (list: readonly Captured[], name: string): Captured => {
  const c = list.find((x) => x.name === name);
  if (!c) throw new Error(`no fixture ${name}`);
  return c;
};
/** Where a fixture pays out, from its name ("Base ETH → Solana SOL"). */
const payoutOf = (c: Captured) => {
  const [network, symbol] = c.name.split(' → ')[1]!.split(' ') as ['Solana' | 'Sui', string];
  return { network, symbol, recipient: network === 'Solana' ? SOLANA_USER : SUI_USER };
};
type Intent = Parameters<Parameters<typeof baseSwapWith>[1]>[0];
/** A fixture swap with its intent changed, on its own source network. */
const swapWith = (c: Captured, change: (i: Intent) => Intent): ApprovalSubject =>
  c.chain === 'stellar' ? stellarSubject([stellarSwapWith(c, change)]) : evmSubject(baseSwapWith(c, change), c.chain === 'arbitrum' ? 42161 : 8453);
const hex = (b: Uint8Array): Hex => `0x${Buffer.from(b).toString('hex')}`;
const SOLANA_BYTES = hex(parseSolanaAddress(SOLANA_USER));
const SUI_BYTES = hex(parseSuiAddress(SUI_USER));

const VAULT = MAINNET_DEMO.sodaxBridge.vault as Hex;
/** The bridge's last two calls rewritten: the withdrawal of `withdraw` and the delivery of `deliver`, `amount`, `to`. */
const rewrite = (o: { withdraw?: Hex; withdrawn?: bigint; deliver?: Hex; delivered?: bigint; to?: Hex }) => (calls: readonly (readonly [Hex, bigint, Hex])[]) =>
  calls.map((x, i) => {
    if (i === 2) {
      const [hub, amount] = decodeFunctionData({ abi: HUB_VAULT_ABI, data: x[2] }).args as readonly [Hex, bigint];
      return [VAULT, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'withdraw', args: [o.withdraw ?? hub, o.withdrawn ?? amount] })] as const;
    }
    if (i !== 3) return x;
    const [hub, to, amount, data] = decodeFunctionData({ abi: HUB_TRANSFER_ABI, data: x[2] }).args as readonly [Hex, Hex, bigint, Hex];
    return [x[0], x[1], encodeFunctionData({ abi: HUB_TRANSFER_ABI, functionName: 'transfer', args: [o.deliver ?? hub, o.to ?? to, o.delivered ?? amount, data] })] as const;
  }) as never;
const base = (name: string, o: Parameters<typeof rewrite>[0]) => evmSubject(baseCallsWith(named(BRIDGES, name), rewrite(o)));

describe('the reviewed config for Solana and Sui as payout networks', () => {
  it('names Solana (relay 1) and Sui (relay 21), spoke networks since pieces M6b and M5b: each has its two unsigned entries (pieces M5d and M6d)', () => {
    // Both are spoke networks whose readers the demo doesn't call (pieces M5b and M6b): for the demo they stay payout
    // networks only (below).
    expect(SODAX_NETWORKS.find((n) => n.id === 'solana')).toMatchObject({ kind: 'solana', name: 'Solana', relayChainId: 1 });
    expect(SODAX_NETWORKS.find((n) => n.id === 'sui')).toMatchObject({ kind: 'sui', name: 'Sui', relayChainId: 21 });
    expect(SODAX_HUB_ASSETS.filter((h) => h.network === 'solana').map((h) => [h.symbol, h.hubAsset.toLowerCase()])).toEqual([
      ['SOL', SOL_HUB.toLowerCase()],
      ['USDC', SOL_USDC_HUB.toLowerCase()],
    ]);
    // Sui has its two, unsigned (piece M5d); Solana its two, unsigned, the swap waiting on S1 (pieces M6d, M6h).
    expect(REVIEWED_PROGRAMS.filter((e) => e.network === 'sui').map((e) => [e.id, e.review])).toEqual([
      ['sodax-sui-swap', null],
      ['sodax-sui-bridge', null],
    ]);
    expect(REVIEWED_PROGRAMS.filter((e) => e.network === 'solana').map((e) => [e.id, e.review, e.waitsOn])).toEqual([
      ['sodax-solana-swap', null, ['S1']],
      ['sodax-solana-bridge', null, []],
    ]);
    // Relay ids are one network each.
    const relays = SODAX_NETWORKS.map((n) => n.relayChainId);
    expect(new Set(relays).size).toBe(relays.length);
  });

  it('lists exactly SOL and Circle’s USDC on Solana, SUI and Circle’s USDC on Sui, with the hub assets Sodax lists, each at the fixed table’s price (M3a)', () => {
    expect(MAINNET_DEMO.solana).toEqual({
      native: { symbol: 'SOL', priceAsset: 'SOL', decimals: 9, priceUsdMicros: 300_000_000n, sodaxHubAsset: SOL_HUB },
      tokens: { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: 'USDC', priceAsset: 'USDC', decimals: 6, priceUsdMicros: 1_050_000n, sodaxHubAsset: SOL_USDC_HUB } },
    });
    expect(MAINNET_DEMO.sui).toEqual({
      native: { symbol: 'SUI', priceAsset: 'SUI', decimals: 9, priceUsdMicros: 3_000_000n, sodaxHubAsset: SUI_HUB },
      tokens: { '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC': { symbol: 'USDC', priceAsset: 'USDC', decimals: 6, priceUsdMicros: 1_050_000n, sodaxHubAsset: SUI_USDC_HUB } },
    });
    for (const l of [MAINNET_DEMO.solana, MAINNET_DEMO.sui]) {
      expect(Object.isFrozen(l) && Object.isFrozen(l.native) && Object.isFrozen(l.tokens) && Object.values(l.tokens).every((t) => Object.isFrozen(t))).toBe(true);
      for (const a of [l.native, ...Object.values(l.tokens)]) {
        // The fixed table's price, which nothing reads yet: a payout is never valued (the deposit on the source chain is).
        expect(String(a.priceUsdMicros), a.symbol).toBe(PRICES.assets[a.symbol as 'SOL' | 'SUI' | 'USDC'].usdMicros);
        expect(checksumEvmAddress(Buffer.from(a.sodaxHubAsset!.slice(2), 'hex')).toLowerCase()).toBe(a.sodaxHubAsset!.toLowerCase());
      }
    }
    // The two USDC hub assets are the vault's members there, 6 decimals each, and no other network's (spoke members
    // since pieces M5b and M6b).
    expect(SODAX_USDC_VAULT_MEMBERS.filter((m) => m.network === 'solana')).toEqual([{ network: 'solana', hubAsset: SOL_USDC_HUB, decimals: 6 }]);
    expect(SODAX_USDC_VAULT_MEMBERS.filter((m) => m.network === 'sui')).toEqual([{ network: 'sui', hubAsset: SUI_USDC_HUB, decimals: 6 }]);
    for (const hub of [SOL_USDC_HUB, SUI_USDC_HUB]) {
      expect(hub).toBe(checksumEvmAddress(Buffer.from(hub.slice(2), 'hex')));
      expect(SODAX_USDC_VAULT_MEMBERS.filter((x) => x.hubAsset.toLowerCase() === hub.toLowerCase())).toHaveLength(1);
    }
    expect(MAINNET_DEMO.sodaxBridge.payoutUsdc.map((m) => [m.chainName, m.relayChainId, m.hubAsset])).toEqual([
      ['Solana', 1, SOL_USDC_HUB],
    ]);
  });

  it('keeps the demo’s rule and SDK events unchanged for these payouts (SOL and SUI priced in the vault’s book, never the page’s)', () => {
    expect(MAINNET_DEMO_RULE).toBe('Journear’s mainnet demo signs at most $9.99 per transaction, on Base, Arbitrum and Stellar only');
    for (const sdk of [undefined, '0.8.0', '0.9.0', '1.0.0']) {
      const state = mainnetDemoState(sdk);
      expect(Object.keys(state)).toEqual(['evmChains', 'stellarNetworkPassphrase', 'txCapUsdMicros', 'pricesReviewedAt', 'pricesValidUntilMs']);
      expect(JSON.stringify(state)).not.toMatch(/solana|sui/iu);
    }
    expect(Object.keys(PRICES.assets).sort()).toEqual(['ETH', 'EURC', 'S', 'SOL', 'SUI', 'USDC', 'USDT', 'XLM']);
    expect(Object.keys(mainnetDemoPagePrices(PRICES).assets).sort()).toEqual(['ETH', 'EURC', 'USDC', 'XLM']);
  });
});

describe('a swap from Base, Arbitrum or Stellar to Solana or Sui', () => {
  it('has every source and payout the capture built (24 swaps, 4 fee swaps, 6 bridges)', () => {
    expect(SWAPS).toHaveLength(24);
    expect(FEE_SWAPS).toHaveLength(4);
    expect(BRIDGES.map((c) => c.name)).toEqual(['Base USDC → Solana USDC', 'Base USDC → Sui USDC', 'Arbitrum USDC → Solana USDC', 'Arbitrum USDC → Sui USDC', 'Stellar USDC → Solana USDC', 'Stellar USDC → Sui USDC']);
  });

  it.each(SWAPS.map((c) => [c.name, c] as const))('signs the SDK’s %s, delivered to the session’s own address there', (_n, c) => {
    const s = subjectOf(c);
    const want = payoutOf(c);
    const r = ok(s);
    expect(r.swap).toMatchObject({ toChain: want.network, recipient: want.recipient, outputSymbol: want.symbol });
    expect(r.movements.map((m) => m.what)).toEqual(['fee', 'deposit']);
    expect(r.usdMicros).toBeLessThanOrEqual(MAINNET_DEMO.txCapUsdMicros);
    // Only that network's address is needed: the other may be absent.
    const only = want.network === 'Solana' ? { ...WALLETS, solana: SOLANA_USER } : { ...WALLETS, sui: SUI_USER };
    expect(ok(s, { wallets: only }).swap?.recipient).toBe(want.recipient);
    // The popup's own reading of the same bytes shows the same receiver.
    expect(ok(s, 'shown').swap).toMatchObject({ toChain: want.network, recipient: want.recipient });
    // With no receivers, refused.
    expect(assess(s, undefined).ok).toBe(false);
  });

  it.each(FEE_SWAPS.map((c) => [`${c.name} (${c.fee})`, c] as const))('the full reading without its fee option doesn’t read the SDK’s %s', (_n, c) => {
    expect(refused(subjectOf(c)).reason).toBe('mainnet_demo_unknown_call');
  });

  it('refuses one over the cap: the deposit on the source chain is what is valued', () => {
    const c = named(SWAPS, 'Base USDC → Solana USDC');
    expect(refused(evmSubject(baseOuterWith(c, (o) => ({ ...o, amount: 10_000_000n })))).reason).toBe('mainnet_demo_over_cap');
  });

  describe('someone else’s address, or none', () => {
    it.each(SWAPS.map((c) => [c.name, c] as const))('%s: refused to another user’s address, and when the session has none there', (_n, c) => {
      const solana = payoutOf(c).network === 'Solana';
      const s = subjectOf(c);
      // The session's own address is another user's (the request names this one).
      expect(refused(s, { wallets: { ...ALL_WALLETS, ...(solana ? { solana: OTHER_SOLANA } : { sui: OTHER_SUI }) } }).reason).toBe('mainnet_demo_wrong_destination');
      // The session has no address on that network (the switch off, or an SDK that doesn't take that chain).
      const { solana: _s, sui: _u, ...none } = ALL_WALLETS;
      expect(refused(s, { wallets: solana ? { ...none, sui: SUI_USER } : { ...none, solana: SOLANA_USER } }).reason).toBe('mainnet_demo_wrong_destination');
      expect(refused(s, { wallets: WALLETS }).reason).toBe('mainnet_demo_wrong_destination');
    });

    it.each([
      ['another user’s Solana address', 1n, hex(parseSolanaAddress(OTHER_SOLANA))],
      ['another user’s Sui address', 21n, hex(parseSuiAddress(OTHER_SUI))],
      ['the user’s Sui address on Solana', 1n, SUI_BYTES],
      ['the user’s Solana address on Sui', 21n, SOLANA_BYTES],
      ['32 zero bytes on Solana (the system program)', 1n, hex(new Uint8Array(32))],
      ['32 zero bytes on Sui', 21n, hex(new Uint8Array(32))],
    ] as const)('refuses a swap whose receiver is %s', (_n, relay, dstAddress) => {
      const c = named(SWAPS, relay === 1n ? 'Base ETH → Solana USDC' : 'Base ETH → Sui USDC');
      const s = swapWith(c, (i) => ({ ...i, dstChain: relay, dstAddress }));
      expect(refused(s).reason).toBe('mainnet_demo_wrong_destination');
      expect(refused(s).message).toBe('This sends funds somewhere other than your own wallet (a recipient that isn’t yours), so the mainnet demo won’t sign it');
    });
  });

  describe('a wrong relay id', () => {
    it.each([
      ['Sui’s (21) with a Solana receiver and asset', 'Base ETH → Solana USDC', 21n],
      ['Solana’s (1) with a Sui receiver and asset', 'Base ETH → Sui USDC', 1n],
    ] as const)('refuses %s', (_n, name, dstChain) => {
      expect(refused(swapWith(named(SWAPS, name), (i) => ({ ...i, dstChain }))).reason).toBe('mainnet_demo_wrong_destination');
    });

    it('refuses the right receiver on the right network with the other network’s asset (Solana’s USDC hub asset on Sui and the reverse)', () => {
      expect(refused(swapWith(named(SWAPS, 'Base ETH → Solana USDC'), (i) => ({ ...i, outputToken: SUI_USDC_HUB }))).reason).toBe('mainnet_demo_unknown_call');
      expect(refused(swapWith(named(SWAPS, 'Base ETH → Sui USDC'), (i) => ({ ...i, outputToken: SOL_USDC_HUB }))).reason).toBe('mainnet_demo_unknown_call');
      expect(refused(swapWith(named(SWAPS, 'Base ETH → Sui SUI'), (i) => ({ ...i, outputToken: SOL_HUB }))).reason).toBe('mainnet_demo_unknown_call');
      expect(refused(swapWith(named(SWAPS, 'Base ETH → Solana SOL'), (i) => ({ ...i, outputToken: SUI_HUB }))).reason).toBe('mainnet_demo_unknown_call');
    });

    it('refuses a swap naming Solana or Sui as its source: the source is the deposit’s own network', () => {
      for (const name of ['Base USDC → Solana USDC', 'Arbitrum USDC → Sui USDC', 'Stellar USDC → Solana SOL']) {
        const c = named(SWAPS, name);
        for (const srcChain of [1n, 21n]) expect(refused(swapWith(c, (i) => ({ ...i, srcChain }))).reason, `${name} ${srcChain}`).toBe('mainnet_demo_wrong_destination');
        expect(refused(swapWith(c, (i) => ({ ...i, srcAddress: SOLANA_BYTES }))).reason, name).toBe('mainnet_demo_wrong_destination');
      }
    });

    // Monad (48) and the other chains new in @sodax/types 2.4.0, and Sodax's chains Journear doesn't take: refused, the
    // user's own 32-byte or 20-byte address named, whatever the listing.
    const UNSUPPORTED = [
      ['Monad', 48n],
      ['NEAR', 15n],
      ['Injective', 19n],
      ['Sonic (the hub)', 146n],
      ['ICON', 1_768_124_270n],
      ['HyperEVM', 26_745n],
      ['Tron', 728_126_428n],
      ['XRP Ledger', 66n],
      ['TON', 607n],
      ['Zcash', 133n],
      ['Cardano', 1_815n],
      ['Ethereum (in Sodax’s table, not the demo’s)', 2n],
      ['relay 0', 0n],
      ['relay 22 (between Sui and Arbitrum)', 22n],
      ['relay 2^64 + 1 (Solana’s, wrapped)', 2n ** 64n + 1n],
      ['relay 2^256 − 1', 2n ** 256n - 1n],
    ] as const;
    it.each(UNSUPPORTED)('refuses a swap to %s', (_n, dstChain) => {
      for (const dstAddress of [SOLANA_BYTES, SUI_BYTES, EVM_USER.toLowerCase() as Hex]) {
        for (const mode of [{ wallets: ALL_WALLETS }, 'shown'] as const) {
          expect(refused(swapWith(named(SWAPS, 'Base ETH → Solana USDC'), (i) => ({ ...i, dstChain, dstAddress })), mode).reason).toBe('mainnet_demo_wrong_destination');
        }
      }
    });
  });

  describe('an unlisted asset', () => {
    it.each(UNLISTED_PAYOUT_HUBS)('refuses a swap into %s', (_n, dstChain, outputToken) => {
      const c = named(SWAPS, dstChain === 1n ? 'Base ETH → Solana USDC' : 'Base ETH → Sui USDC');
      for (const mode of [{ wallets: ALL_WALLETS }, 'shown'] as const) expect(refused(swapWith(c, (i) => ({ ...i, outputToken: outputToken as Hex })), mode).reason).toBe('mainnet_demo_unknown_call');
    });

    it('refuses a Base hub asset paid out on Solana or Sui', () => {
      for (const name of ['Base ETH → Solana USDC', 'Base ETH → Sui USDC']) expect(refused(swapWith(named(SWAPS, name), (i) => ({ ...i, outputToken: BASE_USDC_HUB }))).reason).toBe('mainnet_demo_unknown_call');
    });
  });

  describe('the receiver’s encoding', () => {
    const solanaSwap = named(SWAPS, 'Base ETH → Solana USDC');
    const suiSwap = named(SWAPS, 'Base ETH → Sui USDC');
    it.each([
      ['31 bytes', (b: Hex) => b.slice(0, -2) as Hex],
      ['33 bytes (a zero byte after)', (b: Hex) => `${b}00` as Hex],
      ['33 bytes (a zero byte before)', (b: Hex) => `0x00${b.slice(2)}` as Hex],
      ['20 bytes (an EVM address)', () => EVM_USER.toLowerCase() as Hex],
      ['the Stellar form (44 bytes of SCV_ADDRESS)', () => `0x000000120000000000000000${'00'.repeat(32)}` as Hex],
      ['nothing', () => '0x' as Hex],
      ['the address as text (its base58 or hex characters as bytes)', (b: Hex) => hex(new TextEncoder().encode(b === SOLANA_BYTES ? SOLANA_USER : SUI_USER))],
    ] as const)('refuses a receiver of %s, in every mode', (_n, change) => {
      for (const [c, bytes] of [[solanaSwap, SOLANA_BYTES], [suiSwap, SUI_BYTES]] as const) {
        for (const mode of [{ wallets: ALL_WALLETS }, 'shown'] as const) {
          expect(refused(swapWith(c, (i) => ({ ...i, dstAddress: change(bytes) })), mode).reason, `${c.name} ${String(mode)}`).toBe('mainnet_demo_wrong_destination');
        }
      }
    });

    it('takes the receiver only as the exact 32 bytes, and shows it in the one canonical spelling', () => {
      expect(ok(subjectOf(solanaSwap)).swap?.recipient).toBe(SOLANA_USER);
      expect(ok(subjectOf(suiSwap)).swap?.recipient).toBe(SUI_USER);
      // A Solana key with leading zero bytes shows with its leading 1s: base58 has no second spelling of 32 bytes.
      const lead = new Uint8Array(32);
      lead[2] = 7;
      lead[31] = 1;
      const leadAddress = solanaAddress(lead);
      expect(leadAddress.startsWith('11')).toBe(true);
      const s = swapWith(solanaSwap, (i) => ({ ...i, dstAddress: hex(lead) }));
      expect(ok(s, { wallets: { ...ALL_WALLETS, solana: leadAddress } }).swap?.recipient).toBe(leadAddress);
      expect(ok(s, 'shown').swap?.recipient).toBe(leadAddress);
      // Sui's shows as 0x and 64 lowercase hex characters, never a short form.
      const small = new Uint8Array(32);
      small[31] = 2;
      expect(ok(swapWith(suiSwap, (i) => ({ ...i, dstAddress: hex(small) })), 'shown').swap?.recipient).toBe(`0x${'0'.repeat(63)}2`);
    });

    it.each([
      ['a Solana address with an extra leading 1 (a second spelling)', 'solana', `1${SOLANA_USER}`],
      ['a Solana address with a character outside base58 (0, O, I or l)', 'solana', `${SOLANA_USER.slice(0, -1)}0`],
      ['a Solana address one character short', 'solana', SOLANA_USER.slice(0, -1)],
      ['the Solana address as hex', 'solana', SOLANA_BYTES],
      ['a Sui address in upper case', 'sui', `0x${SUI_USER.slice(2).toUpperCase()}`],
      ['a Sui address with mixed case (as an EVM checksum would write it)', 'sui', `0x${SUI_USER.slice(2, 10).toUpperCase()}${SUI_USER.slice(10)}`],
      ['a Sui address without 0x', 'sui', SUI_USER.slice(2)],
      ['a Sui short form (leading zeros dropped)', 'sui', '0x2'],
      ['the Sui address as base58', 'sui', base58.encode(parseSuiAddress(SUI_USER))],
      ['an empty string', 'solana', ''],
      ['an empty string', 'sui', ''],
    ] as const)('never matches a session address that is %s: refused, not read as the user’s', (_n, chain, address) => {
      const c = chain === 'solana' ? solanaSwap : suiSwap;
      const s = chain === 'sui' && address === '0x2' ? swapWith(suiSwap, (i) => ({ ...i, dstAddress: hex(Uint8Array.from({ length: 32 }, (_, k) => (k === 31 ? 2 : 0))) })) : subjectOf(c);
      expect(refused(s, { wallets: { ...ALL_WALLETS, [chain]: address } }).reason).toBe('mainnet_demo_wrong_destination');
    });
  });

  describe('the hub wallet and the intent stay bound to the source', () => {
    it.each([
      ['Base’s', 'Base USDC → Solana USDC', 8453, ARBITRUM_HUB_WALLET],
      ['Arbitrum’s', 'Arbitrum USDC → Sui USDC', 42161, BASE_HUB_WALLET],
    ] as const)('refuses %s deposit to another hub wallet, in every mode', (_n, name, chainId, wrong) => {
      for (const to of [wrong, sodaxHubWalletOf(chainId === 8453 ? 'base' : 'arbitrum', OTHER_EVM), EVM_USER]) {
        for (const mode of [{ wallets: ALL_WALLETS }, 'shown'] as const) expect(refused(evmSubject(baseDepositTo(named(SWAPS, name), to as Hex), chainId), mode).reason).toBe('mainnet_demo_wrong_destination');
      }
    });

    it.each([
      ['another creator', (i: Intent) => ({ ...i, creator: BASE_HUB_WALLET as Hex }), 'mainnet_demo_wrong_destination'],
      ['a named solver', (i: Intent) => ({ ...i, solver: OTHER_EVM as Hex }), 'mainnet_demo_unknown_call'],
      ['a partial fill', (i: Intent) => ({ ...i, allowPartialFill: true }), 'mainnet_demo_unknown_call'],
      ['no deadline', (i: Intent) => ({ ...i, deadline: 0n }), 'mainnet_demo_unknown_call'],
      ['a deadline over an hour away', (i: Intent) => ({ ...i, deadline: BigInt(NOW / 1000 + 3_601) }), 'mainnet_demo_unknown_call'],
    ] as const)('refuses a swap to Solana or Sui with %s', (_n, change, reason) => {
      for (const name of ['Arbitrum ETH → Solana SOL', 'Stellar XLM → Sui SUI']) expect(refused(swapWith(named(SWAPS, name), change)).reason, name).toBe(reason);
    });

    it('refuses a Stellar deposit from another account', () => {
      expect(refused(subjectOf(named(SWAPS, 'Stellar USDC → Solana USDC'), { address: OTHER })).ok).toBe(false);
    });
  });
});

describe('the USDC bridge to Solana and to Sui', () => {
  it.each(BRIDGES.map((c) => [c.name, c] as const))('signs the SDK’s %s, 1:1, to the session’s own address', (name, c) => {
    const [from, to] = name.split(' → ').map((x) => x.split(' ')[0]) as [string, 'Solana' | 'Sui'];
    const recipient = to === 'Solana' ? SOLANA_USER : SUI_USER;
    expect(ok(subjectOf(c)).bridge).toEqual({ symbol: 'USDC', amount: '1', fromChain: from, toChain: to, recipient });
    expect(ok(subjectOf(c), 'shown').bridge).toEqual({ symbol: 'USDC', amount: '1', fromChain: from, toChain: to, recipient });
    expect(refused(subjectOf(c), { wallets: WALLETS }).ok).toBe(false);
    expect(refused(subjectOf(c), { wallets: { ...ALL_WALLETS, solana: OTHER_SOLANA, sui: OTHER_SUI } }).reason).toBe('mainnet_demo_wrong_destination');
  });

  it('the rewrite itself keeps a bridge whole: Base → Solana rewritten to Sui’s member and receiver is signed to Sui', () => {
    expect(ok(base('Base USDC → Solana USDC', { withdraw: SUI_USDC_HUB, deliver: SUI_USDC_HUB, to: SUI_BYTES })).bridge?.toChain).toBe('Sui');
  });

  it.each([
    ['withdraws Sui’s member but delivers Solana’s', { withdraw: SUI_USDC_HUB }, 'mainnet_demo_unknown_call'],
    ['delivers Sui’s member after withdrawing Solana’s', { deliver: SUI_USDC_HUB }, 'mainnet_demo_unknown_call'],
    ['delivers one unit more', { delivered: 1_000_001n }, 'mainnet_demo_unknown_call'],
    ['withdraws one unit more', { withdrawn: 10n ** 18n + 1n }, 'mainnet_demo_unknown_call'],
    ['delivers to another Solana user', { to: hex(parseSolanaAddress(OTHER_SOLANA)) }, 'mainnet_demo_wrong_destination'],
    ['delivers to the user’s Sui bytes on Solana', { to: SUI_BYTES }, 'mainnet_demo_wrong_destination'],
    ['delivers to 31 bytes', { to: SOLANA_BYTES.slice(0, -2) as Hex }, 'mainnet_demo_wrong_destination'],
    ['delivers to the user’s EVM address', { to: EVM_USER.toLowerCase() as Hex }, 'mainnet_demo_wrong_destination'],
    ['withdraws a member no network lists', { withdraw: OTHER_EVM as Hex, deliver: OTHER_EVM as Hex }, 'mainnet_demo_unknown_call'],
    ['withdraws Solana’s SOL hub asset (not a vault member)', { withdraw: SOL_HUB, deliver: SOL_HUB }, 'mainnet_demo_unknown_call'],
  ] as const)('refuses a Base → Solana bridge that %s', (_n, o, reason) => {
    expect(refused(base('Base USDC → Solana USDC', o)).reason).toBe(reason);
  });

  it('refuses a Stellar → Sui bridge to someone else, and one with dust for Sui’s 6 decimals', () => {
    const c = named(BRIDGES, 'Stellar USDC → Sui USDC');
    expect(refused(subjectOf(c), { wallets: { ...ALL_WALLETS, sui: OTHER_SUI } }).reason).toBe('mainnet_demo_wrong_destination');
    const args = stellarCallsWith(c, rewrite({ to: hex(parseSuiAddress(OTHER_SUI)) }));
    expect(refused(stellarSubject([depositOp(args)])).reason).toBe('mainnet_demo_wrong_destination');
  });

  it('still refuses @sodax/sdk 2.4.0’s own bridge to Monad, with every wallet named', () => {
    const bridges = (SDK_FIXTURES as unknown as { otherChainBridges: Captured[] }).otherChainBridges;
    expect(bridges.length).toBeGreaterThan(0);
    for (const c of bridges) for (const mode of [{ wallets: ALL_WALLETS }, 'shown'] as const) expect(refused(subjectOf(c), mode).reason, c.name).toBe('mainnet_demo_unknown_call');
  });
});

describe('nothing else changes', () => {
  it('a session with no Solana or Sui address reads every request exactly as before (an older SDK, or the switches off)', () => {
    // The reader from before piece F1 knows Base and Stellar only: Arbitrum's requests are checked against the refusal
    // the current reader gave before Solana and Sui were added (a destination it didn't list, or a bridge it didn't take).
    for (const c of [...SDK_FIXTURES.solsuiSwaps, ...BRIDGES]) {
      const s = subjectOf(c);
      for (const mode of [{ wallets: WALLETS }, undefined] as const) {
        if (c.chain !== 'arbitrum') {
          expect(assess(s, mode), `${c.name} ${String(mode)}`).toEqual(assessMainnetDemoBefore(s, NOW, PRICES, mode));
          continue;
        }
        const swap = SDK_FIXTURES.solsuiSwaps.includes(c);
        const why = mode === undefined ? `a ${swap ? 'swap' : 'bridge'} whose recipient can’t be checked` : swap ? 'a swap to a chain the demo doesn’t list' : 'a bridge withdrawal that differs from the deposit';
        const r = assess(s, mode);
        expect(r.ok, c.name).toBe(false);
        if (r.ok) continue;
        expect([r.reason, r.message], `${c.name} ${String(mode)}`).toEqual([
          swap && mode !== undefined ? 'mainnet_demo_wrong_destination' : 'mainnet_demo_unknown_call',
          swap && mode !== undefined ? `This sends funds somewhere other than your own wallet (${why}), so the mainnet demo won’t sign it` : `Journear can’t tell how much this moves (${why}), so the mainnet demo won’t sign it`,
        ]);
      }
    }
  });

  it('the SDK’s requests to Base, Arbitrum and Stellar read exactly as before with Solana and Sui addresses in the session', () => {
    for (const c of [...SDK_FIXTURES.swaps, ...SDK_FIXTURES.bridges]) {
      const s = subjectOf(c);
      expect(assess(s, { wallets: ALL_WALLETS }), c.name).toEqual(assessMainnetDemoBefore(s, NOW, PRICES, { wallets: WALLETS }));
      for (const mode of MODES) expect(assess(s, mode), c.name).toEqual(assessMainnetDemoBefore(s, NOW, PRICES, mode));
    }
  });

  it('a partner app’s reviewed listing has Solana (payout only) and Sui since piece M5d: its reader reads these only with the user’s address there, and the vault’s own-address list (EVM and Stellar only) still doesn’t', () => {
    expect(Object.hasOwn(REVIEWED_SODAX_LISTING, 'solana') && Object.hasOwn(REVIEWED_SODAX_LISTING, 'sui')).toBe(true);
    for (const c of [...SWAPS, ...BRIDGES]) {
      const s = subjectOf(c);
      const read = (wallets: typeof WALLETS | typeof ALL_WALLETS) => readSodaxDeposit(decodeApprovalRequest(s), s.address, { listing: REVIEWED_SODAX_LISTING, receivers: { wallets }, nowMs: NOW, fees: 'read' });
      expect(read(ALL_WALLETS).kind, c.name).toBe(BRIDGES.includes(c) ? 'bridge' : 'swap');
      // With no Solana or Sui address, as before: not read.
      expect(read(WALLETS).kind, c.name).toBe('unread');
      expect(sodaxOwnAddresses(s, WALLETS, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW }), c.name).toBeNull();
    }
  });

  it('keeps Ethereum’s S5 hold, Sui’s M5f hold and every swap’s S1 hold', () => {
    for (const e of REVIEWED_PROGRAMS) {
      const want = [...(e.reading === 'swap' ? ['S1'] : []), ...(e.network === 'ethereum' ? ['S5'] : []), ...(e.network === 'sui' ? ['M5f'] : [])];
      expect(e.waitsOn, e.id).toEqual(want);
      expect(e.review, e.id).toBeNull();
    }
  });

  it('keeps the F4 networks out of the demo: a swap or bridge to one is still refused with Solana and Sui addresses in the session', () => {
    const c = named(SWAPS, 'Base ETH → Solana USDC');
    for (const n of SODAX_NETWORKS.filter((x) => ['optimism', 'polygon', 'bnb', 'avalanche', 'ethereum'].includes(x.id))) {
      const hub = SODAX_HUB_ASSETS.find((h) => h.network === n.id)!.hubAsset as Hex;
      expect(refused(swapWith(c, (i) => ({ ...i, dstChain: BigInt(n.relayChainId), dstAddress: EVM_USER.toLowerCase() as Hex, outputToken: hub }))).reason, n.id).toBe('mainnet_demo_wrong_destination');
    }
    for (const m of SODAX_USDC_VAULT_MEMBERS.filter((x) => ['optimism', 'polygon', 'avalanche', 'ethereum'].includes(x.network))) {
      expect(refused(base('Base USDC → Solana USDC', { withdraw: m.hubAsset as Hex, deliver: m.hubAsset as Hex, to: EVM_USER.toLowerCase() as Hex })).reason, m.network).toBe('mainnet_demo_unknown_call');
    }
  });

  it('keeps SODAX.bridge.usdc as it was: the seven spoke members, then Sui’s (piece M5b) and Solana’s (piece M6b); the demo’s sources add Sui’s, not Solana’s', () => {
    expect(SODAX.bridge.usdc.map((m) => m.relayChainId)).toEqual([30, 27, 23, 24, 5, 6, 2, 21, 1]);
    expect(MAINNET_DEMO.sodaxBridge.usdc.map((m) => m.relayChainId)).toEqual([30, 27, 23, 24, 5, 6, 2, 21]);
    expect(MAINNET_DEMO.sodaxBridge.payoutUsdc.map((m) => m.relayChainId)).toEqual([1]);
  });
});
