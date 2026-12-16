// The mainnet demo on Arbitrum (chain 42161, Sodax relay 23; piece F3, D1127 and D1131): the demo signs there only once
// Journear's review of Arbitrum's Sodax entries is signed. As built every entry is unsigned, so Arbitrum is exactly what
// it was before F3 (each request compared with the logic before the reader, mainnet-demo-before-reader.ts). With the
// entries live (the `live` argument only tests pass) it signs as on Base: the same cap and prices (ETH and USDC only),
// the hub wallet and intent checks with relay 23, same-network swaps, and the USDC bridge between any two of Base,
// Arbitrum and Stellar. Requests are @sodax/sdk 2.4.0's own (fixtures/sodax-sdk-requests.json, piece F2), changed one
// field at a time.
import { Asset, Operation, xdr } from '@stellar/stellar-base';
import { type Hex, encodeFunctionData, parseAbi, serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { MAINNET_DEMO_BALANCE_ENDPOINTS, MAINNET_DEMO_BALANCE_ORIGINS, MAINNET_DEMO_EVM_CHAINS } from '../src/demo-config.ts';
import {
  type DemoAssessment,
  type DemoBridgeRecipients,
  MAINNET_DEMO,
  MAINNET_DEMO_LIVE_ENTRIES,
  MAINNET_DEMO_RULE,
  assessMainnetDemo,
  demoNetworkOf,
  fixedMainnetDemoPrices,
  mainnetDemoEvmChains,
  mainnetDemoListing,
  mainnetDemoState,
} from '../src/mainnet-demo.ts';
import { parsePortEvent } from '../src/protocol.ts';
import { REVIEWED_PROGRAMS } from '../src/reviewed-programs.ts';
import { SODAX_NETWORKS, sodaxHubWalletOf } from '../src/sodax-deposit.ts';
import { SODAX_HUB_ASSETS } from '../src/sodax-hub-assets.ts';
import { assessMainnetDemoBefore } from './mainnet-demo-before-reader.ts';
import { OTHER, USER } from './stellar-fixtures.ts';
import {
  ARBITRUM_HUB_WALLET,
  BASE_HUB_WALLET,
  type Captured,
  EVM_USER,
  type EvmTx,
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
  feeEntry,
  stellarCallsWith,
  stellarSubject,
  subjectOf,
} from './sodax-subjects.ts';

const ARB = MAINNET_DEMO.evm[42161]!;
const USDC_ARB = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831' as Hex;
const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as Hex;
const EURC_BASE = '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42' as Hex;
const ARB_ETH_HUB = '0xDcd9578b51EF55239B6e68629D822A8D97C95b86' as Hex;
const ARB_USDC_HUB = '0xdB7BdA65c3a1C51D64dC4444e418684677334109' as Hex;
const BASE_USDC_HUB = '0x72E852545B024ddCbc5b70C1bCBDAA025164259C' as Hex;
const STELLAR_USDC_HUB = '0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2' as Hex;
const PRICES = fixedMainnetDemoPrices();
const WEI_PER_ETH = 10n ** 18n;
/** The most wei the cap allows at $8,000/ETH: $9.99 / 8000 = 0.00124875 ETH. */
const CAP_WEI = (9_990_000n * WEI_PER_ETH) / 8_000_000_000n;

/** Both of Arbitrum's entries live, as they would be once the Tech Lead's signed review is built in. */
const ARB_LIVE = ['sodax-arbitrum-swap', 'sodax-arbitrum-bridge'] as const;
const SWAP_ONLY = ['sodax-arbitrum-swap'] as const;
const BRIDGE_ONLY = ['sodax-arbitrum-bridge'] as const;
/** Base's and Stellar's entries live: they turn nothing on for Arbitrum. */
const OTHERS_LIVE = ['sodax-base-swap', 'sodax-base-bridge', 'sodax-stellar-swap', 'sodax-stellar-bridge'] as const;

const MODES: readonly (DemoBridgeRecipients | undefined)[] = [{ wallets: WALLETS }, 'shown', undefined];
/** No defaults: `recipients` undefined is the mode with no receivers. */
const assess = (s: ApprovalSubject, live: readonly string[], recipients: DemoBridgeRecipients | undefined): DemoAssessment => assessMainnetDemo(s, NOW, PRICES, recipients, live);
const ok = (s: ApprovalSubject, live: readonly string[] = ARB_LIVE, recipients: DemoBridgeRecipients = { wallets: WALLETS }) => {
  const r = assess(s, live, recipients);
  if (!r.ok) throw new Error(`refused: ${r.reason} ${r.message}`);
  return r;
};
const refused = (s: ApprovalSubject, live: readonly string[] = ARB_LIVE, recipients: DemoBridgeRecipients = { wallets: WALLETS }) => {
  const r = assess(s, live, recipients);
  if (r.ok) throw new Error('allowed');
  return r;
};

const arbTx = (tx: Record<string, unknown>, chainId = 42161): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address: EVM_USER,
  context: { chainId },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId, nonce: 1, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, gas: 21_000n, ...tx } as never).slice(2), 'hex'),
});
const erc20 = parseAbi(['function transfer(address,uint256)', 'function approve(address,uint256)']);
const typedData = (chainId: number): ApprovalSubject => ({
  kind: 'eip712',
  chain: 'evm',
  address: EVM_USER,
  context: {},
  bytes: new TextEncoder().encode(JSON.stringify({ types: { EIP712Domain: [{ name: 'chainId', type: 'uint256' }], M: [{ name: 'a', type: 'uint256' }] }, primaryType: 'M', domain: { chainId }, message: { a: '1' } })),
});

const SWAPS = SDK_FIXTURES.arbitrumSwaps.filter((c) => c.fee === 'none');
const FEE_SWAPS = SDK_FIXTURES.arbitrumSwaps.filter((c) => c.fee !== 'none');
const BRIDGES = SDK_FIXTURES.arbitrumBridges;
const named = (list: readonly Captured[], name: string): Captured => list.find((c) => c.name === name)!;
const FROM_ARB = [...SWAPS, ...FEE_SWAPS, ...BRIDGES].filter((c) => c.chain === 'arbitrum');
const TO_ARB = [...SWAPS, ...FEE_SWAPS, ...BRIDGES].filter((c) => c.chain !== 'arbitrum');
const arbSwap = (name: string, change: Parameters<typeof baseSwapWith>[1]) => evmSubject(baseSwapWith(named(SWAPS, name), change), 42161);

describe('the reviewed config for Arbitrum', () => {
  it('pins Arbitrum’s ETH and Circle’s USDC with the hub assets read from the chain, Sodax’s asset manager, and Offchain Labs’ public endpoint', () => {
    expect(ARB.chainId).toBe(42161);
    expect(ARB.name).toBe('Arbitrum');
    expect(ARB.native).toMatchObject({ symbol: 'ETH', decimals: 18, sodaxHubAsset: ARB_ETH_HUB });
    // USDC only: Circle has no EURC on Arbitrum, and USDT is out of piece F.
    expect(Object.keys(ARB.tokens)).toEqual([USDC_ARB]);
    expect(ARB.tokens[USDC_ARB]).toMatchObject({ symbol: 'USDC', decimals: 6, sodaxHubAsset: ARB_USDC_HUB });
    // The same hub assets as the reviewed table's, and the same asset manager as the network row's.
    for (const h of SODAX_HUB_ASSETS.filter((x) => x.network === 'arbitrum')) {
      const a = h.spoke === 'native' ? ARB.native : ARB.tokens[h.spoke];
      expect(a?.sodaxHubAsset, h.spoke).toBe(h.hubAsset);
      expect([a?.symbol, a?.decimals]).toEqual([h.symbol, h.decimals]);
    }
    expect(ARB.sodaxAssetManager).toBe(SODAX_NETWORKS.find((n) => n.id === 'arbitrum')!.assetManager);
    expect(ARB.sodaxAssetManager).toBe('0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3');
    expect(ARB.balanceRpc).toBe('https://arb1.arbitrum.io/rpc');
    expect(MAINNET_DEMO_BALANCE_ENDPOINTS.evm).toEqual({ 8453: 'https://mainnet.base.org', 42161: 'https://arb1.arbitrum.io/rpc' });
    expect(MAINNET_DEMO_BALANCE_ORIGINS).toEqual(['https://mainnet.base.org', 'https://arb1.arbitrum.io', 'https://horizon.stellar.org']);
  });

  it('prices Arbitrum’s ETH and USDC exactly as Base’s (no new price, the same 45-day table)', () => {
    const base = MAINNET_DEMO.evm[8453]!;
    expect(ARB.native.priceUsdMicros).toBe(base.native.priceUsdMicros);
    expect(ARB.tokens[USDC_ARB]!.priceUsdMicros).toBe(base.tokens[USDC_BASE]!.priceUsdMicros);
  });

  it('names Base, Arbitrum and Stellar in its refusal rule', () => {
    expect(MAINNET_DEMO_RULE).toBe('Journear’s mainnet demo signs at most $9.99 per transaction, on Base, Arbitrum and Stellar only');
  });
});

describe('as built: Arbitrum’s entries are unsigned, so the demo signs nothing on or to Arbitrum', () => {
  it('has no live entry, so the demo’s chains are Base alone, as before', () => {
    expect(REVIEWED_PROGRAMS.map((e) => e.id)).toContain('sodax-arbitrum-swap');
    expect(REVIEWED_PROGRAMS.find((e) => e.id === 'sodax-arbitrum-bridge')!.review).toBeNull();
    expect(MAINNET_DEMO_LIVE_ENTRIES).toEqual([]);
    expect(Object.isFrozen(MAINNET_DEMO_LIVE_ENTRIES)).toBe(true);
    expect(mainnetDemoEvmChains()).toEqual([8453]);
    expect(mainnetDemoState().evmChains).toEqual([8453]);
    expect(Object.keys(mainnetDemoListing().evm)).toEqual(['8453']);
    // Base's and Stellar's entries signed don't turn Arbitrum on.
    expect(mainnetDemoEvmChains(OTHERS_LIVE)).toEqual([8453]);
  });

  it.each([
    ['a plain ETH send', arbTx({ to: OTHER_EVM, value: 1n })],
    ['a USDC transfer', arbTx({ to: USDC_ARB, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [OTHER_EVM, 1n] }) })],
    ['a USDC approval of the asset manager', arbTx({ to: USDC_ARB, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'approve', args: [ARB.sodaxAssetManager as Hex, 1_000_000n] }) })],
    ['typed data for Arbitrum', typedData(42161)],
  ] as const)('%s on Arbitrum: mainnet_not_allowed, with the rule, as before', (_n, s) => {
    for (const live of [MAINNET_DEMO_LIVE_ENTRIES, [], OTHERS_LIVE]) {
      for (const mode of MODES) {
        const r = assess(s, live, mode);
        expect(r).toEqual({ ok: false, reason: 'mainnet_not_allowed', network: null, message: MAINNET_DEMO_RULE });
        expect(r).toEqual(assessMainnetDemoBefore(s, NOW, PRICES, mode));
      }
    }
    expect(demoNetworkOf(decodeApprovalRequest(s))).toBeNull();
  });

  it.each(FROM_ARB.map((c) => [`${c.name} (${c.fee ?? 'bridge'})`, c] as const))('the SDK’s %s: mainnet_not_allowed, as before', (_n, c) => {
    for (const mode of MODES) {
      expect(assess(subjectOf(c), MAINNET_DEMO_LIVE_ENTRIES, mode)).toMatchObject({ ok: false, reason: 'mainnet_not_allowed' });
      expect(assess(subjectOf(c), OTHERS_LIVE, mode)).toEqual(assessMainnetDemoBefore(subjectOf(c), NOW, PRICES, mode));
    }
  });

  // In F2's words for a network the demo doesn't list (reviewed-programs.test.ts pins the reader's): a swap to relay 23
  // is a wrong destination, a bridge to Arbitrum's member a withdrawal that differs; with no receivers, as for any.
  it.each(TO_ARB.map((c) => [`${c.name} (${c.fee ?? 'bridge'})`, c] as const))('the SDK’s %s: refused, as for a network the demo doesn’t list', (_n, c) => {
    const s = subjectOf(c);
    const bridge = BRIDGES.includes(c);
    const expected = (mode: DemoBridgeRecipients | undefined): [string, string] =>
      mode === undefined
        ? ['mainnet_demo_unknown_call', `Journear can’t tell how much this moves (a ${bridge ? 'bridge' : 'swap'} whose recipient can’t be checked), so the mainnet demo won’t sign it`]
        : bridge
          ? ['mainnet_demo_unknown_call', 'Journear can’t tell how much this moves (a bridge withdrawal that differs from the deposit), so the mainnet demo won’t sign it']
          : ['mainnet_demo_wrong_destination', 'This sends funds somewhere other than your own wallet (a swap to a chain the demo doesn’t list), so the mainnet demo won’t sign it'];
    for (const live of [MAINNET_DEMO_LIVE_ENTRIES, OTHERS_LIVE]) {
      for (const mode of MODES) {
        const r = assess(s, live, mode);
        if (r.ok) throw new Error(`${c.name} allowed`);
        expect([r.reason, r.message], `${c.name} ${String(mode && (mode === 'shown' ? mode : 'wallets'))}`).toEqual(expected(mode));
      }
    }
  });
});

describe('with Arbitrum’s entries live: the demo on Arbitrum, as on Base', () => {
  it('lists Base and Arbitrum to the SDK, which takes them, and nothing else', () => {
    expect(mainnetDemoEvmChains(ARB_LIVE)).toEqual([8453, 42161]);
    expect(mainnetDemoEvmChains(SWAP_ONLY)).toEqual([8453, 42161]);
    expect(mainnetDemoEvmChains(BRIDGE_ONLY)).toEqual([8453, 42161]);
    const state = mainnetDemoState(ARB_LIVE);
    expect(state.evmChains).toEqual([8453, 42161]);
    expect(MAINNET_DEMO_EVM_CHAINS).toEqual([8453, 42161]);
    const event = (data: unknown) => parsePortEvent({ v: 1, event: 'mainnetDemo', data });
    expect(event(state)).not.toBeNull();
    expect(event(mainnetDemoState())).not.toBeNull();
    for (const evmChains of [[8453, 42161, 10], [42161, 1], [421614], [8453, 42161, 42161], [42170]]) expect(event({ ...state, evmChains }), JSON.stringify(evmChains)).toBeNull();
  });

  it('still refuses every other mainnet, Arbitrum’s neighbours that share Sodax’s asset manager address included', () => {
    for (const chainId of [1, 10, 56, 137, 146, 43114, 42170, 421614, 987_654_321]) {
      expect(refused(arbTx({ to: OTHER_EVM, value: 1n }, chainId)).reason, String(chainId)).toBe('mainnet_not_allowed');
      expect(refused(typedData(chainId)).reason, String(chainId)).toBe('mainnet_not_allowed');
      // The SDK's Arbitrum swap, sent on another chain to the same asset manager address.
      expect(refused(subjectOf(named(SWAPS, 'Arbitrum USDC → Base USDC'), { chainId })).reason, String(chainId)).toBe('mainnet_not_allowed');
    }
  });

  it('signs a plain ETH send at the cap and refuses one wei more; counts the maximum fee', () => {
    expect(ok(arbTx({ to: OTHER_EVM, value: CAP_WEI })).usdMicros).toBe(9_990_000n);
    expect(refused(arbTx({ to: OTHER_EVM, value: CAP_WEI + 1n })).reason).toBe('mainnet_demo_over_cap');
    // gasLimit × maxFeePerGas, in Arbitrum's ETH: Arbitrum charges its L1 data cost as gas inside that limit, so this is
    // the most the transaction can cost. 1,000,000 gas × 0.1 gwei = 0.0001 ETH = $0.80 at $8,000.
    const r = ok(arbTx({ to: OTHER_EVM, value: 0n, gas: 1_000_000n, maxFeePerGas: 10n ** 8n, maxPriorityFeePerGas: 0n }));
    expect(r.movements).toEqual([
      { what: 'fee', symbol: 'ETH', amount: 10n ** 14n, usdMicros: 800_000n },
      { what: 'send', symbol: 'ETH', amount: 0n, usdMicros: 0n },
    ]);
    // A large gas limit is part of the cost: it can meet the cap alone.
    expect(refused(arbTx({ to: OTHER_EVM, value: 0n, gas: 30_000_000n, maxFeePerGas: 10n ** 9n, maxPriorityFeePerGas: 0n })).reason).toBe('mainnet_demo_over_cap');
    expect(refused(arbTx({ to: OTHER_EVM, value: CAP_WEI, gas: 21_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n })).reason).toBe('mainnet_demo_over_cap');
  });

  it('values USDC transfers and approvals at the cent, and refuses a token it has no price for (Base’s EURC address on Arbitrum included)', () => {
    const transfer = (amount: bigint) => arbTx({ to: USDC_ARB, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [OTHER_EVM, amount] }) });
    expect(ok(transfer(9_514_285n)).usdMicros).toBe(9_990_000n);
    expect(refused(transfer(9_514_286n)).reason).toBe('mainnet_demo_over_cap');
    const approve = (amount: bigint) => arbTx({ to: USDC_ARB, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'approve', args: [ARB.sodaxAssetManager as Hex, amount] }) });
    expect(ok(approve(5_000_000n)).movements.map((m) => m.what)).toEqual(['fee', 'approval']);
    expect(refused(approve(2n ** 256n - 1n)).reason).toBe('mainnet_demo_over_cap');
    for (const token of [EURC_BASE, USDC_BASE, '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9' as Hex]) {
      expect(refused(arbTx({ to: token, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [OTHER_EVM, 1n] }) })).reason, token).toBe('mainnet_demo_unpriced');
    }
  });

  it('refuses typed data for Arbitrum, as for Base', () => {
    expect(refused(typedData(42161)).reason).toBe('mainnet_demo_unknown_call');
  });

  it.each(SWAPS.map((c) => [c.name, c] as const))('signs the SDK’s %s, delivered to the user’s own wallet', (name, c) => {
    const s = subjectOf(c);
    const r = ok(s);
    const [, toName] = name.split(' → ') as [string, string];
    expect(r.swap).toMatchObject({ toChain: toName.split(' ')[0], recipient: toName.startsWith('Stellar') ? USER : EVM_USER });
    expect(r.movements.map((m) => m.what)).toEqual(['fee', 'deposit']);
    // The popup's own reading of the same bytes.
    expect(ok(s, ARB_LIVE, 'shown' as never).swap?.toChain).toBe(r.swap?.toChain);
    // The swap entry alone is enough for a swap; the bridge entry alone isn't.
    expect(ok(s, SWAP_ONLY).ok).toBe(true);
    expect(refused(s, BRIDGE_ONLY).reason).toBe(c.chain === 'arbitrum' ? 'mainnet_demo_unknown_call' : 'mainnet_demo_wrong_destination');
    expect(refused(s, OTHERS_LIVE).ok).toBe(false);
  });

  it.each(FEE_SWAPS.map((c) => [`${c.name} (${c.fee})`, c] as const))('refuses the SDK’s %s: the demo signs no partner fee', (_n, c) => {
    expect(refused(subjectOf(c)).reason).toBe('mainnet_demo_unknown_call');
  });

  it('signs a swap within Arbitrum (ETH to USDC and back), to the user’s own wallet there, as on Base', () => {
    const toUsdc = arbSwap('Arbitrum ETH → Base USDC', (i) => ({ ...i, dstChain: 23n, outputToken: ARB_USDC_HUB, dstAddress: EVM_USER.toLowerCase() as Hex }));
    expect(ok(toUsdc).swap).toMatchObject({ toChain: 'Arbitrum', recipient: EVM_USER, outputSymbol: 'USDC' });
    const toEth = arbSwap('Arbitrum USDC → Base ETH', (i) => ({ ...i, dstChain: 23n, outputToken: ARB_ETH_HUB, dstAddress: EVM_USER.toLowerCase() as Hex }));
    expect(ok(toEth).swap).toMatchObject({ toChain: 'Arbitrum', outputSymbol: 'ETH' });
    // Someone else's wallet on Arbitrum.
    expect(refused(arbSwap('Arbitrum ETH → Base USDC', (i) => ({ ...i, dstChain: 23n, outputToken: ARB_USDC_HUB, dstAddress: OTHER_EVM.toLowerCase() as Hex }))).reason).toBe('mainnet_demo_wrong_destination');
  });

  describe('every Arbitrum deposit is bound to the user’s own hub wallet under relay 23, and a swap’s intent to the user', () => {
    const SWAP = 'Arbitrum USDC → Stellar XLM';
    it('the SDK’s spoke `to` is the user’s hub wallet on Arbitrum (the factory’s answer), not Base’s', () => {
      expect(sodaxHubWalletOf('arbitrum', EVM_USER)).toBe(ARBITRUM_HUB_WALLET);
      expect(ARBITRUM_HUB_WALLET).not.toBe(BASE_HUB_WALLET);
    });

    it.each([
      ['Base’s hub wallet (relay 30)', BASE_HUB_WALLET],
      ['someone else’s hub wallet on Arbitrum', sodaxHubWalletOf('arbitrum', OTHER_EVM)],
      ['the user’s own address', EVM_USER],
    ] as const)('refuses a deposit whose spoke `to` is %s, in every mode', (_n, to) => {
      for (const c of [named(SWAPS, SWAP), named(BRIDGES, 'Arbitrum USDC → Base USDC')]) {
        const s = evmSubject(baseDepositTo(c, to as Hex), 42161);
        for (const mode of [{ wallets: WALLETS }, 'shown'] as const) expect(refused(s, ARB_LIVE, mode as never).reason, `${c.name} ${String(mode)}`).toBe('mainnet_demo_wrong_destination');
      }
    });

    it('and an empty-data deposit to another hub wallet; the user’s own is signed', () => {
      const c = named(SWAPS, SWAP);
      const empty = (to: Hex) => evmSubject(baseOuterWith(c, (o) => ({ ...o, to, data: '0x' })), 42161);
      expect(ok(empty(ARBITRUM_HUB_WALLET as Hex)).movements.map((m) => m.what)).toEqual(['fee', 'deposit']);
      expect(refused(empty(BASE_HUB_WALLET as Hex)).reason).toBe('mainnet_demo_wrong_destination');
    });

    it.each([
      ['Base’s hub wallet as the creator', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, creator: BASE_HUB_WALLET as Hex }), 'mainnet_demo_wrong_destination'],
      ['Base’s relay id as the source', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, srcChain: 30n }), 'mainnet_demo_wrong_destination'],
      ['another source address', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, srcAddress: OTHER_EVM.toLowerCase() as Hex }), 'mainnet_demo_wrong_destination'],
      ['Optimism’s relay id (24) as the destination', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, dstChain: 24n, dstAddress: EVM_USER.toLowerCase() as Hex, outputToken: ARB_USDC_HUB }), 'mainnet_demo_wrong_destination'],
      ['a named solver', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, solver: OTHER_EVM as Hex }), 'mainnet_demo_unknown_call'],
      ['a partner fee entry', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, data: feeEntry(1n, OTHER_EVM) }), 'mainnet_demo_unknown_call'],
      ['a partial fill', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, allowPartialFill: true }), 'mainnet_demo_unknown_call'],
      ['no deadline', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, deadline: 0n }), 'mainnet_demo_unknown_call'],
      ['a deadline over an hour away', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, deadline: BigInt(NOW / 1000 + 3_601) }), 'mainnet_demo_unknown_call'],
    ] as const)('refuses an Arbitrum swap with %s', (_n, change, reason) => {
      expect(refused(arbSwap(SWAP, change)).reason).toBe(reason);
    });

    it('takes only an output listed on the destination network: Arbitrum’s ETH and USDC on Arbitrum, never another network’s hub asset there', () => {
      const to = (outputToken: Hex) => arbSwap('Arbitrum ETH → Base USDC', (i) => ({ ...i, dstChain: 23n, dstAddress: EVM_USER.toLowerCase() as Hex, outputToken }));
      expect(ok(to(ARB_USDC_HUB)).ok).toBe(true);
      for (const h of [BASE_USDC_HUB, STELLAR_USDC_HUB, '0x70178089842Be7f8E4726b33F0D1569dB8021fAa' as Hex]) expect(refused(to(h)).reason, h).toBe('mainnet_demo_unknown_call');
      // And Arbitrum's USDC hub asset is never read as Base's USDC.
      const base = evmSubject(baseSwapWith(named(SWAPS, 'Arbitrum USDC → Base USDC'), (i) => i), 42161);
      expect(ok(base).swap?.outputSymbol).toBe('USDC');
      expect(refused(arbSwap('Arbitrum USDC → Base USDC', (i) => ({ ...i, outputToken: ARB_USDC_HUB }))).reason).toBe('mainnet_demo_unknown_call');
    });

    it('a Base swap to Arbitrum and a Stellar swap to Arbitrum need Arbitrum’s swap entry; each end’s own wallet', () => {
      const base = named(SWAPS, 'Base USDC → Arbitrum ETH');
      expect(ok(subjectOf(base)).swap).toMatchObject({ toChain: 'Arbitrum', recipient: EVM_USER });
      expect(refused(evmSubject(baseSwapWith(base, (i) => ({ ...i, dstAddress: OTHER_EVM.toLowerCase() as Hex })))).reason).toBe('mainnet_demo_wrong_destination');
      const stellar = named(SWAPS, 'Stellar XLM → Arbitrum USDC');
      expect(ok(subjectOf(stellar)).swap).toMatchObject({ toChain: 'Arbitrum', recipient: EVM_USER });
      for (const c of [base, stellar]) expect(refused(subjectOf(c), BRIDGE_ONLY).reason).toBe('mainnet_demo_wrong_destination');
    });
  });

  describe('the USDC bridge between any two of Base, Arbitrum and Stellar', () => {
    it.each(BRIDGES.map((c) => [c.name, c] as const))('signs the SDK’s %s, 1:1, to the user’s own wallet', (name, c) => {
      const [from, to] = name.split(' → ').map((x) => x.split(' ')[0]) as [string, string];
      const r = ok(subjectOf(c));
      expect(r.bridge).toEqual({ symbol: 'USDC', amount: '1', fromChain: from, toChain: to, recipient: to === 'Stellar' ? USER : EVM_USER });
      expect(ok(subjectOf(c), BRIDGE_ONLY).ok).toBe(true);
      expect(refused(subjectOf(c), SWAP_ONLY).reason).toBe('mainnet_demo_unknown_call');
    });

    const VAULT = MAINNET_DEMO.sodaxBridge.vault as Hex;
    const withdrawTo = (hub: Hex, amount: bigint) => (calls: readonly (readonly [Hex, bigint, Hex])[]) =>
      calls.map((x, i) => (i === 2 ? ([VAULT, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'withdraw', args: [hub, amount] })] as const) : x)) as never;

    it('refuses a bridge back to its own network, and one to a member no network lists', () => {
      const c = named(BRIDGES, 'Arbitrum USDC → Base USDC');
      expect(refused(evmSubject(baseCallsWith(c, withdrawTo(ARB_USDC_HUB, 10n ** 18n)), 42161)).reason).toBe('mainnet_demo_unknown_call');
      expect(refused(evmSubject(baseCallsWith(c, withdrawTo(OTHER_EVM as Hex, 10n ** 18n)), 42161)).reason).toBe('mainnet_demo_unknown_call');
      // Base's own bridge back to Base, as before.
      const base = named(BRIDGES, 'Base USDC → Arbitrum USDC');
      expect(refused(evmSubject(baseCallsWith(base, withdrawTo(BASE_USDC_HUB, 10n ** 18n)))).reason).toBe('mainnet_demo_unknown_call');
    });

    it('refuses a bridge whose amounts aren’t exact, and a Stellar amount with dust for Arbitrum’s 6 decimals', () => {
      const c = named(BRIDGES, 'Arbitrum USDC → Stellar USDC');
      expect(refused(evmSubject(baseCallsWith(c, withdrawTo(STELLAR_USDC_HUB, 10n ** 18n + 1n)), 42161)).reason).toBe('mainnet_demo_unknown_call');
      expect(refused(evmSubject(baseOuterWith(c, (o) => ({ ...o, amount: o.amount + 1n })), 42161)).reason).toBe('mainnet_demo_unknown_call');
      // 1.0000001 USDC from Stellar (7 decimals) to Arbitrum (6): the SDK would floor it; the demo refuses.
      const s = named(BRIDGES, 'Stellar USDC → Arbitrum USDC');
      const dust = stellarCallsWith(s, (calls) => calls);
      const args = [dust[0]!, dust[1]!, xdr.ScVal.scvU128(new xdr.UInt128Parts({ hi: xdr.Uint64.fromString('0'), lo: xdr.Uint64.fromString('10000001') })), dust[3]!, dust[4]!];
      expect(refused(stellarSubject([depositOp(args)])).reason).toBe('mainnet_demo_unknown_call');
    });

    it('refuses a bridge to someone else on the destination', () => {
      const s = named(BRIDGES, 'Stellar USDC → Arbitrum USDC');
      expect(refused(subjectOf(s), ARB_LIVE, { wallets: { evm: OTHER_EVM, stellar: USER } }).reason).toBe('mainnet_demo_wrong_destination');
      const a = named(BRIDGES, 'Arbitrum USDC → Stellar USDC');
      expect(refused(subjectOf(a), ARB_LIVE, { wallets: { evm: EVM_USER, stellar: OTHER } }).reason).toBe('mainnet_demo_wrong_destination');
    });
  });

  it('the SDK’s Base and Stellar requests, and a Stellar payment, read exactly as before, whatever is live', () => {
    const payment = stellarSubject([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' })]);
    for (const s of [payment, ...[...SDK_FIXTURES.swaps, ...SDK_FIXTURES.bridges].map((c) => subjectOf(c))]) {
      for (const live of [ARB_LIVE, SWAP_ONLY, BRIDGE_ONLY, OTHERS_LIVE]) {
        for (const mode of MODES) expect(assess(s, live, mode), live.join()).toEqual(assessMainnetDemoBefore(s, NOW, PRICES, mode));
      }
    }
  });
});
