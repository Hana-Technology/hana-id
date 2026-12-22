// Sonic mainnet (146) in the staff mainnet demo (piece C1 of the Sonic swaps plan), built and off: every Sonic behaviour
// sits behind the one Sonic switch, which the vault turns into the Sonic config (mainnetDemoConfig(true)). Here:
// - without the config (MAINNET_DEMO, what every caller passes today) 146 is any other mainnet, and a payout on Sonic is
//   a swap to a chain the demo doesn't list; the switch itself (mainnetDemoSonicOn) needs the build's 146 block and
//   SDK 0.10.0;
// - with it: a swap from Sonic (`createIntent`) valued on its own at the cent for each of the five tokens, its fee at its
//   most, each reader refusal mapped to the demo's reason, the 80% floor both ways, the approval rule, a plain S send,
//   typed data refused, the stale-prices rule with S and USDT; the `hub` member holds only reviewed tokens;
// - Base, Arbitrum and Stellar read the same with or without it (every SDK fixture).
import { type Hex, decodeFunctionData, encodeFunctionData, maxUint256, parseAbi, serializeTransaction } from 'viem';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { MAINNET_DEMO_EVM_CHAINS, MAINNET_DEMO_EVM_CHAINS_WITH_SONIC, MAINNET_DEMO_SONIC_CHAIN_ID, mainnetDemoEvmChains } from '../src/demo-config.ts';
import { KNOWN_TOKENS_AWAITING_TECH_LEAD } from '../src/known-tokens.ts';
import { asListed, withListed } from './reviewed-rows.ts';
import {
  DEMO_CANT_VALUE_WORDS,
  type DemoAssessment,
  MAINNET_DEMO,
  MAINNET_DEMO_RULE,
  MAINNET_DEMO_RULE_WITH_SONIC,
  MAINNET_DEMO_WITH_SONIC,
  type MainnetDemoConfig,
  type MainnetDemoPriceBook,
  assessMainnetDemo,
  fixedMainnetDemoPrices,
  mainnetDemoConfig,
  mainnetDemoSonicListing,
  mainnetDemoSonicOn,
  mainnetDemoState,
  mainnetDemoWithSonic,
  sonicPreviewTarget,
} from '../src/mainnet-demo.ts';
import { MAINNET_DEMO_PRICE_BOUNDS } from '../src/mainnet-demo-prices.ts';
import { SODAX_SONIC, SODAX_SONIC_TOKENS, sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';
import PAYOUTS from './fixtures/sodax-sonic-payouts.json' with { type: 'json' };
import { type Captured, NOW as PAYOUT_NOW, SDK_FIXTURES, WALLETS as BASE_WALLETS, subjectOf } from './sodax-subjects.ts';

interface BuiltSwap {
  name: string;
  tx: { to: Hex; value: string; data: Hex };
}
const BUILT = JSON.parse(readFileSync(new URL('./fixtures/sodax-sonic-sdk-built.json', import.meta.url), 'utf8')) as { user: string; nowSeconds: string; swaps: BuiltSwap[] };
const USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const OTHER = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB';
const WALLETS = { evm: USER, stellar: 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57', solana: 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB', sui: '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3' } as const;
const NOW = Number(BUILT.nowSeconds) * 1000;
const ZERO = '0x0000000000000000000000000000000000000000';
const INTENTS = SODAX_SONIC.intents as Hex;
const WS = '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38';
const USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
const USDT = '0x6047828dc181963ba44974801FF68e538dA5eaF9';
const WETH = '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b';
/** The Sonic config as it will be once the Tech Lead has reviewed all four tokens (none awaiting). */
// The list awaiting the Tech Lead as it is, but for the describes below that take the three USDT rows (Sonic's,
// Base's, Arbitrum's) off it for their tests (`usdtRowsCleared`): every USDT call waits for all three, at request time.
const awaitingList = vi.hoisted(() => ({ evm: {} as Record<number, Record<string, unknown>>, original: {} as Record<number, Record<string, unknown>> }));
// KNOWN_TOKENS as it is, but for the same describes, which list the three USDT rows (the reviewed change moves them).
const listedList = vi.hoisted(() => ({ tokens: { evm: {} } as { evm: Record<number, Record<string, unknown>> }, original: {} as Record<number, Record<string, unknown>> }));
vi.mock('../src/known-tokens.ts', async (importOriginal) => {
  // As before the Tech Lead's check of 2026-12-22: the six rows awaiting again (reviewed-rows.ts heldKnownTokens).
  const original = (await import('./reviewed-rows.ts')).heldKnownTokens(await importOriginal<typeof import('../src/known-tokens.ts')>());
  awaitingList.original = original.KNOWN_TOKENS_AWAITING_TECH_LEAD.evm as Record<number, Record<string, unknown>>;
  awaitingList.evm = awaitingList.original;
  listedList.original = original.KNOWN_TOKENS.evm as Record<number, Record<string, unknown>>;
  listedList.tokens = { ...original.KNOWN_TOKENS, evm: listedList.original };
  return { ...original, KNOWN_TOKENS_AWAITING_TECH_LEAD: awaitingList, KNOWN_TOKENS: listedList.tokens };
});
const USDT_ROWS: Readonly<Record<number, string>> = { 146: '0x6047828dc181963ba44974801FF68e538dA5eaF9', 8453: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', 42161: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9' };
/** Moves the three USDT rows from the awaiting list onto KNOWN_TOKENS until the test ends (each describe below restores both after). */
function usdtRowsCleared(): void {
  awaitingList.evm = Object.fromEntries(Object.entries(awaitingList.original).map(([id, rows]) => [id, Object.fromEntries(Object.entries(rows).filter(([a]) => a !== USDT_ROWS[Number(id)]))]));
  const moved = Object.fromEntries(Object.entries(USDT_ROWS).map(([id, a]) => [Number(id), { [a]: awaitingList.original[Number(id)]?.[a] }]));
  listedList.tokens.evm = withListed(listedList.original as never, moved);
}
const usdtRowsBack = (): void => {
  awaitingList.evm = awaitingList.original;
  listedList.tokens.evm = listedList.original;
};

const FULL = mainnetDemoWithSonic(mainnetDemoSonicListing({}, asListed(awaitingList.original[146])));
/** Every gas unit at its most: the fee each request here can pay, in wei of S. */
const GAS = 300_000n;
const MAX_FEE = 1_000_000n;
const FEE = GAS * MAX_FEE;

const ABI = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
  'function cancelIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
  'function approve(address spender, uint256 amount)',
  'function transfer(address to, uint256 amount)',
]);
type Intent = {
  intentId: bigint;
  creator: Hex;
  inputToken: Hex;
  outputToken: Hex;
  inputAmount: bigint;
  minOutputAmount: bigint;
  deadline: bigint;
  allowPartialFill: boolean;
  srcChain: bigint;
  dstChain: bigint;
  srcAddress: Hex;
  dstAddress: Hex;
  solver: Hex;
  data: Hex;
};
type Tx = { to: Hex | null; value: bigint; data: Hex };
const built = (name: string): BuiltSwap => {
  const s = BUILT.swaps.find((x) => x.name === name);
  if (!s) throw new Error(`no fixture ${name}`);
  return s;
};
const intentOf = (data: Hex): Intent => decodeFunctionData({ abi: ABI, data }).args[0] as Intent;
/** The built swap with its intent changed; an S intent keeps its value equal to the new input unless `value`. */
const swapTx = (name: string, change: (i: Intent) => Intent = (i) => i, value?: bigint): Tx => {
  const s = built(name);
  const intent = change(intentOf(s.tx.data));
  const native = intent.inputToken.toLowerCase() === ZERO;
  return { to: s.tx.to, data: encodeFunctionData({ abi: ABI, functionName: 'createIntent', args: [intent] }), value: value ?? (native ? intent.inputAmount : 0n) };
};
const subject = (tx: Tx, chainId = 146, address = USER): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address,
  context: { chainId },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId, nonce: 1, maxFeePerGas: MAX_FEE, maxPriorityFeePerGas: 1n, gas: GAS, ...(tx.to ? { to: tx.to } : {}), value: tx.value, data: tx.data }).slice(2), 'hex'),
});
const approve = (token: string, spender: string, amount: bigint, value = 0n): Tx => ({ to: token as Hex, value, data: encodeFunctionData({ abi: ABI, functionName: 'approve', args: [spender as Hex, amount] }) });
const send = (value: bigint, to: Hex = OTHER as Hex): Tx => ({ to, value, data: '0x' });
/** Every asset live, at the fixed table's prices (so values here match the table's to the micro). */
const live = (): MainnetDemoPriceBook => {
  const b = fixedMainnetDemoPrices();
  return { ...b, assets: Object.fromEntries(Object.entries(b.assets).map(([k, v]) => [k, { ...v, source: 'live' }])) } as MainnetDemoPriceBook;
};
/** The fixed table with S's price live: a swap valued at S's price is refused while S is fixed (refuseOnFixedS). */
const sLive = (): MainnetDemoPriceBook => {
  const b = fixedMainnetDemoPrices();
  return { ...b, assets: { ...b.assets, S: { ...b.assets.S, source: 'live' } } } as MainnetDemoPriceBook;
};
const assess = (tx: Tx, o: { demo?: MainnetDemoConfig; prices?: MainnetDemoPriceBook; now?: number; recipients?: Parameters<typeof assessMainnetDemo>[3]; address?: string; chainId?: number } = {}): DemoAssessment =>
  assessMainnetDemo(subject(tx, o.chainId ?? 146, o.address ?? USER), o.now ?? NOW, o.prices ?? fixedMainnetDemoPrices(), o.recipients ?? { wallets: WALLETS }, undefined, undefined, o.demo ?? FULL);
const refusal = (a: DemoAssessment) => (a.ok ? ['ok'] : [a.reason, a.message]);
const unknownCall = (why: string) => ['mainnet_demo_unknown_call', `Journear can’t tell how much this moves (${why}), so the mainnet demo won’t sign it`];
const wrongDestination = (why: string) => ['mainnet_demo_wrong_destination', `This sends funds somewhere other than your own wallet (${why}), so the mainnet demo won’t sign it`];
const S_PRICE = MAINNET_DEMO_PRICE_BOUNDS.S.ceilingUsdMicros;
const usdOfFee = (S_PRICE * FEE + 10n ** 18n - 1n) / 10n ** 18n;

describe('the one Sonic switch', () => {
  it('MAINNET_DEMO never names Sonic; the Sonic config adds 146 and the `hub` member, and nothing else', () => {
    expect(Object.keys(MAINNET_DEMO.evm)).toEqual(['8453', '42161']);
    expect(Object.hasOwn(MAINNET_DEMO, 'hub')).toBe(false);
    expect(Object.keys(MAINNET_DEMO_WITH_SONIC.evm)).toEqual(['146', '8453', '42161']);
    expect(MAINNET_DEMO_WITH_SONIC.evm[8453]).toBe(MAINNET_DEMO.evm[8453]);
    expect(MAINNET_DEMO_WITH_SONIC.evm[42161]).toBe(MAINNET_DEMO.evm[42161]);
    const { evm: _a, hub: _b, ...rest } = MAINNET_DEMO_WITH_SONIC;
    const { evm: _c, ...before } = MAINNET_DEMO;
    expect(rest).toEqual(before);
    const sonic = MAINNET_DEMO_WITH_SONIC.evm[146]!;
    expect(sonic).toMatchObject({ chainId: 146, name: 'Sonic', sodaxIntents: SODAX_SONIC.intents, balanceRpc: ['https://rpc.soniclabs.com', 'https://sonic-rpc.publicnode.com'] });
    expect(sonic.sodaxAssetManager).toBeUndefined();
    expect(sonic.native).toEqual({ symbol: 'S', priceAsset: 'S', decimals: 18, priceUsdMicros: S_PRICE });
    expect(Object.isFrozen(MAINNET_DEMO_WITH_SONIC) && Object.isFrozen(MAINNET_DEMO_WITH_SONIC.evm) && Object.isFrozen(sonic)).toBe(true);
  });

  it('a Sonic token is listed only once cleared: off the awaiting list AND on KNOWN_TOKENS at its exact address, as a token with its symbol and decimals', () => {
    const reviewed = asListed(KNOWN_TOKENS_AWAITING_TECH_LEAD.evm[146]);
    const all = Object.keys(SODAX_SONIC_TOKENS.tokens);
    // Moved onto KNOWN_TOKENS: all four. Deleted from the awaiting list without being listed: none.
    expect(Object.keys(mainnetDemoSonicListing({}, reviewed).tokens).sort()).toEqual([...all].sort());
    expect(mainnetDemoSonicListing({}, {}).tokens).toEqual({});
    for (const address of all) {
      const row = reviewed[address]!;
      const { [address]: _row, ...others } = reviewed;
      const other = `${address.slice(0, -1)}${address.endsWith('0') ? '1' : '0'}`;
      for (const [why, rows] of [
        ['listed and still awaiting', reviewed],
        ['deleted without being listed', others],
        ['listed with other decimals', { ...others, [address]: { ...row, decimals: row.decimals + 1 } }],
        ['listed with another symbol', { ...others, [address]: { ...row, symbol: `${row.symbol}x` } }],
        ['listed as a collectible', { ...others, [address]: { ...row, kind: 'collectible' as const } }],
        ['listed at another address', { ...others, [other]: row }],
        ['listed in lower case, not as Sodax names it', { ...others, [address.toLowerCase()]: row }],
      ] as const) {
        const listing = mainnetDemoSonicListing(why === 'listed and still awaiting' ? { [address.toLowerCase()]: {} } : {}, rows);
        expect(Object.keys(listing.tokens).sort(), `${address}: ${why}`).toEqual(all.filter((a) => a !== address).sort());
        expect(Object.keys(mainnetDemoWithSonic(listing).evm[146]!.tokens), `${address}: ${why}`).not.toContain(address);
      }
    }
  });

  it('the `hub` member (and the 146 chain’s tokens) hold only reviewed tokens: today all four await the Tech Lead, so S alone', () => {
    const awaiting = Object.keys(KNOWN_TOKENS_AWAITING_TECH_LEAD.evm[146] ?? {});
    expect(awaiting.sort()).toEqual(Object.keys(SODAX_SONIC_TOKENS.tokens).sort());
    expect(MAINNET_DEMO_WITH_SONIC.hub?.tokens).toEqual({});
    expect(MAINNET_DEMO_WITH_SONIC.evm[146]!.tokens).toEqual({});
    expect(MAINNET_DEMO_WITH_SONIC.hub?.native.symbol).toBe('S');
    // A row off the list (any letter case) joins both; the others stay out.
    const one = mainnetDemoSonicListing(Object.fromEntries(awaiting.filter((a) => a !== USDC).map((a) => [a.toLowerCase(), {}])), asListed(KNOWN_TOKENS_AWAITING_TECH_LEAD.evm[146]));
    expect(Object.keys(one.tokens)).toEqual([USDC]);
    // Each priced by its price asset (wS as S, WETH as ETH), at the band's ceiling: never by symbol.
    expect(Object.fromEntries(Object.entries(FULL.hub!.tokens).map(([a, t]) => [a, [t.symbol, t.priceAsset, t.decimals, t.priceUsdMicros]]))).toEqual({
      [WS]: ['wS', 'S', 18, S_PRICE],
      [USDC]: ['USDC', 'USDC', 6, MAINNET_DEMO_PRICE_BOUNDS.USDC.ceilingUsdMicros],
      [USDT]: ['USDT', 'USDT', 6, MAINNET_DEMO_PRICE_BOUNDS.USDT.ceilingUsdMicros],
      [WETH]: ['WETH', 'ETH', 18, MAINNET_DEMO_PRICE_BOUNDS.ETH.ceilingUsdMicros],
    });
    // The held config refuses a token swap from Sonic: the token is not listed yet.
    expect(assess(swapTx('Sonic USDC → Arbitrum ETH'), { demo: MAINNET_DEMO_WITH_SONIC }).ok).toBe(false);
  });

  it('mainnetDemoSonicOn: the build’s own 146 key and SDK 0.10.0 or later, nothing less', () => {
    const block = { '146': {}, '8453': {} };
    expect(mainnetDemoSonicOn(block, '0.10.0')).toBe(true);
    expect(mainnetDemoSonicOn(block, '0.11.2')).toBe(true);
    for (const sdk of ['0.9.0', '0.10.0-rc.1', '', 'x', null, undefined]) expect(mainnetDemoSonicOn(block, sdk), String(sdk)).toBe(false);
    for (const b of [undefined, {}, { '8453': {} }, Object.create({ '146': {} }) as Record<string, unknown>]) expect(mainnetDemoSonicOn(b, '0.10.0')).toBe(false);
    expect(mainnetDemoConfig(true)).toBe(MAINNET_DEMO_WITH_SONIC);
    for (const v of [false, undefined, 'true' as unknown as boolean, 1 as unknown as boolean]) expect(mainnetDemoConfig(v)).toBe(MAINNET_DEMO);
    expect(mainnetDemoEvmChains(true)).toEqual([8453, 42161, 146]);
    expect(mainnetDemoEvmChains(false)).toBe(MAINNET_DEMO_EVM_CHAINS);
    expect(MAINNET_DEMO_EVM_CHAINS).toEqual([8453, 42161]);
    expect(MAINNET_DEMO_EVM_CHAINS_WITH_SONIC).toEqual([8453, 42161, MAINNET_DEMO_SONIC_CHAIN_ID]);
  });

  it('the state names 146 only with the switch and an SDK from 0.10.0', () => {
    expect(mainnetDemoState('0.10.0').evmChains).toEqual([8453, 42161]);
    expect(mainnetDemoState('0.10.0', true).evmChains).toEqual([146, 8453, 42161]);
    expect(mainnetDemoState('0.9.0', true).evmChains).toEqual([8453, 42161]);
    expect(mainnetDemoState(null, true).evmChains).toEqual([8453]);
  });

  it('without the Sonic config (every caller today) 146 is any other mainnet: a plain send, a swap, an approval', () => {
    for (const tx of [send(10n ** 15n), swapTx('Sonic S → Base USDC', (i) => ({ ...i, inputAmount: 10n ** 18n })), approve(USDC, INTENTS, 1n)]) {
      const r = assess(tx, { demo: MAINNET_DEMO });
      expect(refusal(r)).toEqual(['mainnet_not_allowed', MAINNET_DEMO_RULE]);
      // The default is MAINNET_DEMO.
      expect(assessMainnetDemo(subject(tx), NOW, fixedMainnetDemoPrices(), { wallets: WALLETS })).toEqual(r);
    }
    // Another mainnet with the Sonic config: still refused, the rule then naming Sonic.
    expect(refusal(assess(send(1n), { demo: MAINNET_DEMO_WITH_SONIC, chainId: 1 }))).toEqual(['mainnet_not_allowed', MAINNET_DEMO_RULE_WITH_SONIC]);
    expect(MAINNET_DEMO_RULE_WITH_SONIC).toBe(MAINNET_DEMO_RULE.replace('Base, Arbitrum and Stellar', 'Base, Arbitrum, Sonic and Stellar'));
  });
});

describe('a swap from Sonic, with the Sonic config', () => {
  beforeEach(usdtRowsCleared);
  afterEach(usdtRowsBack);
  /** The S → Base USDC swap's payout (Base, its USDC, the user's address there), put on another fixture's input. */
  const toBase = (i: Intent): Intent => {
    const b = intentOf(built('Sonic S → Base USDC').tx.data);
    return { ...i, dstChain: b.dstChain, outputToken: b.outputToken, dstAddress: b.dstAddress };
  };
  // The five tokens, each paying out on a network the first switch-on keeps (USDT and WETH moved to Base).
  const FIVE = [
    ['Sonic S → Base USDC', 'S', 18, S_PRICE, (i: Intent) => i],
    ['Sonic wS → Stellar XLM', 'wS', 18, S_PRICE, (i: Intent) => i],
    ['Sonic USDC → Arbitrum ETH', 'USDC', 6, MAINNET_DEMO_PRICE_BOUNDS.USDC.ceilingUsdMicros, (i: Intent) => i],
    ['Sonic USDT → Solana SOL', 'USDT', 6, MAINNET_DEMO_PRICE_BOUNDS.USDT.ceilingUsdMicros, toBase],
    ['Sonic WETH → Sui SUI', 'WETH', 18, MAINNET_DEMO_PRICE_BOUNDS.ETH.ceilingUsdMicros, toBase],
  ] as const;

  it('the Tech Lead’s answer to the review’s L1: a swap from Sonic paying out on Solana or Sui is held back, with the switch on', () => {
    const held = ['mainnet_demo_unknown_call', DEMO_CANT_VALUE_WORDS];
    for (const name of ['Sonic USDT → Solana SOL', 'Sonic WETH → Sui SUI']) {
      const r = assess(swapTx(name, (i) => ({ ...i, minOutputAmount: 1n })));
      expect(refusal(r), name).toEqual(held);
      expect(r, name).toMatchObject({ detail: 'no live review for a swap from Sonic to Solana or Sui' });
      // The same token paying out on Base is read (an amount well under the cap).
      expect(assess(swapTx(name, (i) => toBase({ ...i, inputAmount: i.inputAmount / 100n, minOutputAmount: 1n }))).ok, name).toBe(true);
    }
    for (const name of ['Sonic S → Base USDC', 'Sonic wS → Stellar XLM', 'Sonic USDC → Arbitrum ETH']) expect(assess(swapTx(name, (i) => ({ ...i, inputAmount: i.inputAmount / 100n, minOutputAmount: 1n })), { prices: sLive() }).ok, name).toBe(true);
  });

  it.each(FIVE)('%s: valued on its own (what it spends and its fee at its most), at the cap to the cent', (name, symbol, decimals, price, route) => {
    const room = MAINNET_DEMO.txCapUsdMicros - usdOfFee;
    const most = (room * 10n ** BigInt(decimals)) / price;
    const at = assess(swapTx(name, (i) => route({ ...i, inputAmount: most, minOutputAmount: 1n })), { prices: sLive() });
    expect(at.ok, name).toBe(true);
    if (at.ok) {
      expect(at.movements).toEqual([
        { what: 'fee', symbol: 'S', amount: FEE, usdMicros: usdOfFee },
        { what: 'deposit', symbol, amount: most, usdMicros: expect.any(BigInt) },
      ]);
      expect(at.usdMicros).toBeLessThanOrEqual(MAINNET_DEMO.txCapUsdMicros);
      expect(at.swap).toMatchObject({ recipient: expect.any(String) });
    }
    const over = assess(swapTx(name, (i) => route({ ...i, inputAmount: most + 1n, minOutputAmount: 1n })));
    expect(over.ok ? 'ok' : over.reason, name).toBe('mainnet_demo_over_cap');
  });

  it('the fee is counted at its most (gas limit × max fee), whatever the transaction would use', () => {
    const r = assess(swapTx('Sonic USDC → Arbitrum ETH'));
    expect(r.ok && r.movements[0]).toEqual({ what: 'fee', symbol: 'S', amount: FEE, usdMicros: usdOfFee });
  });

  it('each reader refusal is the demo’s reason with the reader’s words', () => {
    const name = 'Sonic USDC → Arbitrum ETH';
    expect(refusal(assess(swapTx(name, (i) => ({ ...i, creator: OTHER as Hex }))))).toEqual(wrongDestination('a swap created for another wallet'));
    expect(refusal(assess(swapTx(name, (i) => ({ ...i, creator: USER as Hex }))))).toEqual(wrongDestination('a swap created for another wallet'));
    expect(refusal(assess(swapTx('Sonic S → Base USDC', (i) => ({ ...i, inputAmount: 10n ** 18n }), 10n ** 18n + 1n)))).toEqual(unknownCall('a swap sent with the wrong amount of S'));
    expect(refusal(assess(swapTx(name, (i) => i, 1n)))).toEqual(unknownCall('a swap sent with the wrong amount of S'));
    expect(refusal(assess(swapTx(name, (i) => ({ ...i, srcChain: 30n }))))).toEqual(wrongDestination('a swap that names another source chain'));
    expect(refusal(assess(swapTx(name, (i) => ({ ...i, srcAddress: OTHER as Hex }))))).toEqual(wrongDestination('a swap that names another source address'));
    expect(refusal(assess(swapTx(name, (i) => ({ ...i, dstAddress: OTHER as Hex }))))).toEqual(wrongDestination('a recipient that isn’t yours'));
    expect(refusal(assess(swapTx(name, (i) => ({ ...i, dstChain: 999n }))))).toEqual(wrongDestination('a swap to a chain the demo doesn’t list'));
    expect(refusal(assess(swapTx(name, (i) => ({ ...i, solver: OTHER as Hex }))))).toEqual(unknownCall('a swap only a named solver can fill'));
    expect(refusal(assess(swapTx(name, (i) => ({ ...i, allowPartialFill: true }))))).toEqual(unknownCall('a swap that can be partly filled'));
    expect(refusal(assess(swapTx(name, (i) => ({ ...i, deadline: BigInt(NOW / 1000) + 3601n }))))).toEqual(unknownCall('a swap with no deadline, a past one, or one more than an hour away'));
    expect(refusal(assess(swapTx(name, (i) => ({ ...i, data: '0x01' }))))).toEqual(unknownCall('a swap carrying a fee or delivery data'));
    // An input the listing doesn't have: no price for it.
    expect(assess(swapTx(name, (i) => ({ ...i, inputToken: OTHER as Hex }))).ok ? 'ok' : 'refused').toBe('refused');
    // Without receivers (never from the vault) a swap is refused.
    expect(refusal(assessMainnetDemo(subject(swapTx(name)), NOW, fixedMainnetDemoPrices(), undefined, undefined, undefined, FULL))).toEqual(unknownCall('a swap whose recipient can’t be checked'));
  });

  it('the signer is the request’s own address: a swap built for one user is refused for another signer', () => {
    const tx = swapTx('Sonic USDC → Arbitrum ETH');
    expect(assess(tx).ok).toBe(true);
    expect(refusal(assess(tx, { address: OTHER, recipients: { wallets: { ...WALLETS, evm: OTHER } } }))).toEqual(wrongDestination('a swap created for another wallet'));
    expect(sodaxSonicRouterWallet(USER)).toBe(intentOf(tx.data).creator);
  });

  it('`shown` (the window only) skips the deadline’s limits; the vault’s `wallets` and clock apply them', () => {
    const far = swapTx('Sonic USDC → Arbitrum ETH', (i) => ({ ...i, deadline: BigInt(NOW / 1000) + 7200n }));
    expect(assess(far).ok).toBe(false);
    expect(assess(far, { recipients: 'shown' }).ok).toBe(true);
    // The vault's server-corrected clock: the same swap an hour later than its deadline is refused.
    expect(assess(swapTx('Sonic USDC → Arbitrum ETH'), { now: NOW + 2 * 3600_000 }).ok).toBe(false);
  });

  it('every other call to the intents contract is refused: a cancel, a plain S send, anything', () => {
    const intent = intentOf(swapTx('Sonic USDC → Arbitrum ETH').data);
    expect(refusal(assess({ to: INTENTS, value: 0n, data: encodeFunctionData({ abi: ABI, functionName: 'cancelIntent', args: [intent] }) }))).toEqual(unknownCall('a Sodax call other than a swap'));
    expect(refusal(assess(send(10n ** 15n, INTENTS)))).toEqual(unknownCall('a Sodax call other than a swap'));
    expect(refusal(assess({ to: INTENTS, value: 0n, data: '0xdeadbeef' }))).toEqual(unknownCall('a Sodax call other than a swap'));
  });

  it('the 80% floor with live prices, both directions: from Sonic, and paid out on Sonic', () => {
    const name = 'Sonic USDC → Arbitrum ETH';
    // 5 USDC in; ETH at the book's price: 80% of $5.00 in ETH, then one wei less.
    const eth = BigInt(live().assets.ETH.usdMicros);
    const usdcIn = (5_000_000n * BigInt(live().assets.USDC.usdMicros)) / 1_000_000n;
    const atFloor = (usdcIn * 8n * 10n ** 18n + 10n * eth - 1n) / (10n * eth);
    expect(assess(swapTx(name, (i) => ({ ...i, minOutputAmount: atFloor })), { prices: live() }).ok).toBe(true);
    expect(assess(swapTx(name, (i) => ({ ...i, minOutputAmount: atFloor - 10n ** 12n })), { prices: live() })).toMatchObject({ ok: false, reason: 'mainnet_demo_low_minimum' });
    // On the fixed table there is no floor.
    expect(assess(swapTx(name, (i) => ({ ...i, minOutputAmount: 1n }))).ok).toBe(true);
  });

  it('a plain S send on 146: valued as a send, fee included', () => {
    const r = assess(send(10n ** 18n));
    expect(r.ok && r.movements).toEqual([
      { what: 'fee', symbol: 'S', amount: FEE, usdMicros: usdOfFee },
      { what: 'send', symbol: 'S', amount: 10n ** 18n, usdMicros: S_PRICE },
    ]);
    expect(r.ok && r.network).toEqual({ chain: 'evm', chainId: 146 });
  });

  it('typed data on 146 is refused (so no Permit2 signature); a 7702 transaction doesn’t decode', () => {
    const typed: ApprovalSubject = {
      kind: 'eip712',
      chain: 'evm',
      address: USER,
      context: { chainId: 146 },
      bytes: Buffer.from(JSON.stringify({ domain: { name: 'Permit2', chainId: 146, verifyingContract: '0x000000000022D473030F116dDEE9F6B43aC78BA3' }, types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], X: [{ name: 'a', type: 'uint256' }] }, primaryType: 'X', message: { a: '1' } })),
    };
    const r = assessMainnetDemo(typed, NOW, fixedMainnetDemoPrices(), { wallets: WALLETS }, undefined, undefined, FULL);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('mainnet_demo_unknown_call');
    // EIP-7702 (type 4, delegate code): the decoder refuses the type, so nothing can put code on the user's address here.
    const auth = serializeTransaction({ type: 'eip7702', chainId: 146, nonce: 1, maxFeePerGas: MAX_FEE, maxPriorityFeePerGas: 1n, gas: GAS, to: USER as Hex, value: 0n, data: '0x', authorizationList: [{ address: OTHER as Hex, chainId: 146, nonce: 2, r: `0x${'11'.repeat(32)}`, s: `0x${'22'.repeat(32)}`, yParity: 0 }] });
    const r2 = assessMainnetDemo({ kind: 'evm_tx', chain: 'evm', address: USER, context: { chainId: 146 }, bytes: Buffer.from(auth.slice(2), 'hex') }, NOW, fixedMainnetDemoPrices(), { wallets: WALLETS }, undefined, undefined, FULL);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.reason).toBe('mainnet_demo_unknown_call');
  });

  it('the stale-prices rule with S and USDT on the fixed table after its end, every other asset live', () => {
    const after = MAINNET_DEMO.validUntilMs + 1000;
    const book = live();
    const fixedS = { ...book, assets: { ...book.assets, S: { ...fixedMainnetDemoPrices().assets.S } } } as MainnetDemoPriceBook;
    const fixedUsdt = { ...book, assets: { ...book.assets, USDT: { ...fixedMainnetDemoPrices().assets.USDT } } } as MainnetDemoPriceBook;
    // Any Sonic request pays its fee in S: with S fixed, stale.
    expect(assess(send(1n), { prices: fixedS, now: after })).toMatchObject({ ok: false, reason: 'mainnet_demo_prices_stale' });
    // wS is valued as S: stale too.
    expect(assess(swapTx('Sonic wS → Stellar XLM', (i) => ({ ...i, inputAmount: 10n ** 18n, deadline: BigInt(after / 1000) + 600n })), { prices: fixedS, now: after })).toMatchObject({ ok: false, reason: 'mainnet_demo_prices_stale' });
    // USDT fixed: a USDT approval is stale, a USDC one isn't.
    expect(assess(approve(USDT, INTENTS, 1_000_000n), { prices: fixedUsdt, now: after })).toMatchObject({ ok: false, reason: 'mainnet_demo_prices_stale' });
    expect(assess(approve(USDC, INTENTS, 1_000_000n), { prices: fixedUsdt, now: after }).ok).toBe(true);
    // Base doesn't lean on S or USDT: unaffected.
    expect(assess(send(10n ** 14n), { prices: fixedS, now: after, chainId: 8453 }).ok).toBe(true);
  });
});

describe('the approval rule on Sonic', () => {
  beforeEach(usdtRowsCleared);
  afterEach(usdtRowsBack);
  it('approve(intents, exact amount) on a listed token: valued in full', () => {
    const r = assess(approve(USDC, INTENTS, 5_000_000n));
    expect(r.ok && r.movements[1]).toEqual({ what: 'approval', symbol: 'USDC', amount: 5_000_000n, usdMicros: (5_000_000n * MAINNET_DEMO_PRICE_BOUNDS.USDC.ceilingUsdMicros) / 1_000_000n });
  });
  it('unlimited: over the cap', () => {
    expect(assess(approve(USDC, INTENTS, maxUint256))).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
  });
  it('another spender: refused in the approved words', () => {
    for (const spender of [OTHER, USER, sodaxSonicRouterWallet(OTHER), SODAX_SONIC.walletRouter]) expect(refusal(assess(approve(USDC, spender, 1n))), spender).toEqual(unknownCall('an approval to another spender'));
    // The user's own router wallet is the bridge's spender, for Sonic's USDC and (its rows cleared, as here) its USDT
    // (mainnet-demo-sonic-bridge.test.ts, mainnet-demo-usdt.test.ts); for wS, never.
    expect(refusal(assess(approve(WS, sodaxSonicRouterWallet(USER), 1n)))).toEqual(unknownCall('a bridge of an asset other than USDC or USDT'));
    expect(assess(approve(USDT, sodaxSonicRouterWallet(USER), 1n)).ok).toBe(true);
  });
  it('approve(intents, 0), the reset Sodax’s SDK may send first: allowed, moving nothing but the fee', () => {
    const r = assess(approve(USDT, INTENTS, 0n));
    expect(r.ok && r.usdMicros).toBe(usdOfFee);
  });
  it('an approval with S beside it: refused', () => {
    expect(refusal(assess(approve(USDC, INTENTS, 1n, 1n)))).toEqual(['mainnet_demo_unknown_call', 'Journear can’t tell how much this moves, so the mainnet demo won’t sign it']);
  });
  it('an unlisted token (and today every token, until its review): no price', () => {
    expect(assess(approve(OTHER, INTENTS, 1n))).toMatchObject({ ok: false, reason: 'mainnet_demo_unpriced' });
    expect(assess(approve(USDC, INTENTS, 1n), { demo: MAINNET_DEMO_WITH_SONIC })).toMatchObject({ ok: false, reason: 'mainnet_demo_unpriced' });
  });
  it('Base keeps its rule: any spender, the amount in full, with or without the Sonic config', () => {
    const baseUsdc = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
    for (const demo of [MAINNET_DEMO, FULL]) expect(assess(approve(baseUsdc, OTHER, 1_000_000n), { chainId: 8453, demo }).ok).toBe(true);
  });
  it('a transfer of a listed Sonic token: valued in full, as on the other chains', () => {
    const r = assess({ to: USDC as Hex, value: 0n, data: encodeFunctionData({ abi: ABI, functionName: 'transfer', args: [OTHER as Hex, 2_000_000n] }) });
    expect(r.ok && r.movements[1]).toMatchObject({ what: 'token', symbol: 'USDC', amount: 2_000_000n });
  });
});

describe('a payout on Sonic, from another network', () => {
  const EVM = PAYOUTS.evm as unknown as readonly Captured[];
  const STELLAR = PAYOUTS.stellar as unknown as readonly Captured[];
  const fixture = (list: readonly Captured[], name: string): Captured => list.find((c) => c.name === name && c.fee === 'none')!;
  const book = live();

  it('read with the Sonic config (Base, Arbitrum and Stellar), refused without it as a chain the demo doesn’t list', () => {
    for (const c of [fixture(EVM, 'Base USDC → Sonic USDC'), fixture(EVM, 'Arbitrum ETH → Sonic S'), fixture(STELLAR, 'Stellar XLM → Sonic S')]) {
      const off = assessMainnetDemo(subjectOf(c), PAYOUT_NOW, book, { wallets: BASE_WALLETS });
      expect(refusal(off), c.name).toEqual(wrongDestination('a swap to a chain the demo doesn’t list'));
      const on = assessMainnetDemo(subjectOf(c), PAYOUT_NOW, sLive(), { wallets: BASE_WALLETS }, undefined, undefined, FULL);
      expect(on.ok ? on.swap?.toChain : refusal(on), c.name).toBe('Sonic');
    }
    // The held Sonic config lists S alone on Sonic: a payout into USDC there isn't read yet.
    expect(assessMainnetDemo(subjectOf(fixture(EVM, 'Base USDC → Sonic USDC')), PAYOUT_NOW, fixedMainnetDemoPrices(), { wallets: BASE_WALLETS }, undefined, undefined, MAINNET_DEMO_WITH_SONIC).ok).toBe(false);
    expect(assessMainnetDemo(subjectOf(fixture(EVM, 'Base USDC → Sonic S')), PAYOUT_NOW, sLive(), { wallets: BASE_WALLETS }, undefined, undefined, MAINNET_DEMO_WITH_SONIC).ok).toBe(true);
  });

  it('from Stellar: refused with the held Sonic config into USDC, with an SDK below 0.10.0, and to another user’s EVM wallet', () => {
    const xlmToS = fixture(STELLAR, 'Stellar XLM → Sonic S');
    const xlmToUsdc = fixture(STELLAR, 'Stellar XLM → Sonic USDC');
    const at = (c: Captured, demo: MainnetDemoConfig, wallets: { evm: string; stellar: string } = BASE_WALLETS) => assessMainnetDemo(subjectOf(c), PAYOUT_NOW, sLive(), { wallets }, undefined, undefined, demo);
    expect(at(xlmToUsdc, FULL)).toMatchObject({ ok: true, swap: { toChain: 'Sonic' } });
    expect(at(xlmToUsdc, MAINNET_DEMO_WITH_SONIC).ok).toBe(false);
    expect(at(xlmToS, MAINNET_DEMO_WITH_SONIC)).toMatchObject({ ok: true, swap: { toChain: 'Sonic' } });
    expect(refusal(at(xlmToS, mainnetDemoConfig(mainnetDemoSonicOn({ 146: {} }, '0.9.0'))))).toEqual(wrongDestination('a swap to a chain the demo doesn’t list'));
    expect(refusal(at(xlmToS, FULL, { ...BASE_WALLETS, evm: OTHER }))[0]).toBe('mainnet_demo_wrong_destination');
  });

  it('L1 of B2’s review: a payout on Sonic whose minimum is worth under 80% is mainnet_demo_low_minimum (live prices)', async () => {
    const { baseSwapWith, evmSubject } = await import('./sodax-subjects.ts');
    const c = fixture(EVM, 'Base USDC → Sonic S');
    // 1 USDC in; S at its book price: 80% of it, then 10^15 wei less.
    const s = BigInt(book.assets.S.usdMicros);
    const usdcIn = BigInt(book.assets.USDC.usdMicros);
    const atFloor = (usdcIn * 8n * 10n ** 18n + 10n * s - 1n) / (10n * s);
    const at = (min: bigint) => assessMainnetDemo(evmSubject(baseSwapWith(c, (i) => ({ ...i, minOutputAmount: min })), 8453), PAYOUT_NOW, book, { wallets: BASE_WALLETS }, undefined, undefined, FULL);
    expect(at(atFloor).ok).toBe(true);
    expect(at(atFloor - 10n ** 15n)).toMatchObject({ ok: false, reason: 'mainnet_demo_low_minimum' });
  });
});

describe('Base, Arbitrum and Stellar: the same with or without the Sonic config', () => {
  it('every SDK fixture (swaps and bridges) reads the same', () => {
    const all = [...SDK_FIXTURES.swaps, ...SDK_FIXTURES.bridges] as Captured[];
    expect(all.length).toBeGreaterThan(10);
    for (const c of all) {
      for (const book of [fixedMainnetDemoPrices(), live()]) {
        const off = assessMainnetDemo(subjectOf(c), PAYOUT_NOW, book, { wallets: BASE_WALLETS });
        const on = assessMainnetDemo(subjectOf(c), PAYOUT_NOW, book, { wallets: BASE_WALLETS }, undefined, undefined, FULL);
        expect(on, c.name).toEqual(off);
      }
    }
  });
  it('plain sends on Base and Arbitrum read the same', () => {
    for (const chainId of [8453, 42161]) expect(assess(send(10n ** 14n), { chainId, demo: FULL })).toEqual(assess(send(10n ** 14n), { chainId, demo: MAINNET_DEMO }));
  });
});

describe('sonicPreviewTarget: the window previews only targets the demo pinned on 146', () => {
  const tx = (to: string | null, data = '0x', chainId = 146n) => ({ chainId, to, data });
  it('the intents contract and a listed token; nothing else, and nothing without the config', () => {
    expect(sonicPreviewTarget(tx(INTENTS, '0x1234'), FULL)).toBe(true);
    expect(sonicPreviewTarget(tx(USDC.toLowerCase(), '0x1234'), FULL)).toBe(true);
    // A send with no data runs whatever code its address has (a contract's receive or fallback, or delegate code):
    // never pinned, to anyone, the user's own address included.
    for (const to of [OTHER, USER, '0x0000000000000000000000000000000000000001']) expect(sonicPreviewTarget(tx(to), FULL), to).toBe(false);
    expect(sonicPreviewTarget(tx(OTHER, '0x1234'), FULL)).toBe(false);
    expect(sonicPreviewTarget(tx(USDC, '0x1234'), MAINNET_DEMO_WITH_SONIC)).toBe(false);
    expect(sonicPreviewTarget(tx(null), FULL)).toBe(false);
    expect(sonicPreviewTarget(tx(INTENTS, '0x1234'), MAINNET_DEMO)).toBe(false);
    expect(sonicPreviewTarget(tx(INTENTS, '0x1234', 8453n), FULL)).toBe(false);
  });
});

// The switch-on (sandbox-dev's `evm.mainnet.preview` names 146): the vault then reads requests with the Sonic config,
// built from the token lists. With the six rows held awaiting the Tech Lead again (this file's mock), each of their
// tokens is refused though the switch is on: never listed, its approval and its transfer unpriced, on Sonic, Base and
// Arbitrum alike. With today's lists: mainnet-demo-sonic-listed-today.test.ts.
describe('the switch on with rows awaiting the Tech Lead (held here): every awaiting token refused', () => {
  const rows = () => Object.entries(awaitingList.original).flatMap(([id, r]) => Object.keys(r).map((address) => [Number(id), address] as const));
  const transfer = (token: string): Tx => ({ to: token as Hex, value: 0n, data: encodeFunctionData({ abi: ABI, functionName: 'transfer', args: [OTHER as Hex, 1_000_000n] }) });

  it('the rows held: the six of 2026-12-22', () => {
    expect(rows().map(([id, a]) => `${id} ${a}`).sort()).toEqual([`146 ${USDC}`, `146 ${USDT}`, `146 ${WETH}`, `146 ${WS}`, '42161 0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', '8453 0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2'].sort());
  });

  it('none is listed in the Sonic config: on Sonic S alone, on Base and Arbitrum no USDT', () => {
    expect(mainnetDemoSonicOn({ '146': {} }, '0.10.0')).toBe(true);
    const demo = mainnetDemoConfig(true);
    expect(demo).toBe(MAINNET_DEMO_WITH_SONIC);
    expect(Object.keys(demo.hub?.tokens ?? {})).toEqual(Object.keys(mainnetDemoSonicListing(awaitingList.original[146]).tokens));
    for (const [id, address] of rows()) {
      const chain = demo.evm[id];
      expect(chain, String(id)).toBeDefined();
      expect(Object.keys(chain!.tokens).map((a) => a.toLowerCase()), `${id} ${address}`).not.toContain(address.toLowerCase());
      expect(Object.keys(demo.hub?.tokens ?? {}).map((a) => a.toLowerCase())).not.toContain(address.toLowerCase());
    }
  });

  it('its approval (to the intents contract on Sonic, to anyone elsewhere) and its transfer: refused', () => {
    for (const [id, address] of rows()) {
      const spender = id === MAINNET_DEMO_SONIC_CHAIN_ID ? INTENTS : OTHER;
      for (const tx of [approve(address, spender, 1_000_000n), transfer(address)]) {
        const r = assess(tx, { chainId: id, demo: MAINNET_DEMO_WITH_SONIC });
        expect(r.ok, `${id} ${address}`).toBe(false);
      }
    }
  });
});
