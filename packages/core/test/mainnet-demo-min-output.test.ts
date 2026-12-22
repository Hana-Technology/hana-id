// M3f: the floor on a swap's minimum output (D1174). With both prices live, a swap whose minimum is worth under 80% of
// its deposit is refused (`mainnet_demo_low_minimum`); with either price on the fixed table there is no floor. In
// exact integer maths, against the user: the deposit rounded up, the minimum rounded down.
import { type Hex, decodeFunctionData, encodeFunctionData, parseAbi, parseTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import {
  type DemoAsset,
  type DemoAssessment,
  type DemoBridgeRecipients,
  MAINNET_DEMO,
  MAINNET_DEMO_SWAP_FLOOR_PERCENT,
  type MainnetDemoPriceBook,
  assessMainnetDemo,
  demoSwapFloor,
  fixedMainnetDemoPrices,
  parseMainnetDemoPrices,
  usdOf,
  usdOfDown,
} from '../src/mainnet-demo.ts';
import { MAINNET_DEMO_LIVE_MAX_AGE_MS, type MainnetDemoAsset } from '../src/mainnet-demo-prices.ts';
import { Asset, Operation, xdr } from '@stellar/stellar-base';
import { type Captured, EVM_USER, HUB_TRANSFER_ABI, NOW, OTHER_EVM, SDK_FIXTURES, type StellarCall, WALLETS, baseSwapWith, depositOp, evmSubject, scArgs, stellarSubject, stellarSwapWith, subjectOf } from './sodax-subjects.ts';
import { OTHER } from './stellar-fixtures.ts';

const ALL_WALLETS = { ...WALLETS, solana: SDK_FIXTURES.solanaUser, sui: SDK_FIXTURES.suiUser } as const;
const RECIPIENTS: DemoBridgeRecipients = { wallets: ALL_WALLETS };

/** Round live prices (each inside its band), so the expected values below are easy to check by hand. */
const LIVE_PRICES: Record<MainnetDemoAsset, bigint> = { ETH: 2_000_000_000n, XLM: 200_000n, USDC: 1_000_000n, EURC: 1_100_000n, SOL: 100_000_000n, SUI: 1_000_000n, S: 25_000n, USDT: 1_000_000n };
const book = (fixed: readonly MainnetDemoAsset[] = []): MainnetDemoPriceBook => {
  const table = fixedMainnetDemoPrices();
  const assets = Object.fromEntries(
    (Object.keys(LIVE_PRICES) as MainnetDemoAsset[]).map((a) => [a, fixed.includes(a) ? table.assets[a] : { usdMicros: LIVE_PRICES[a].toString(), source: 'live' }]),
  );
  const raw = { atMs: fixed.length === 6 ? null : NOW, assets };
  const parsed = parseMainnetDemoPrices(raw, NOW);
  if (!parsed) throw new Error('the test book doesn’t parse');
  return parsed;
};
const LIVE = book();

const assess = (s: ApprovalSubject, prices: MainnetDemoPriceBook = LIVE, nowMs = NOW, recipients: DemoBridgeRecipients = RECIPIENTS): DemoAssessment => assessMainnetDemo(s, nowMs, prices, recipients);
const reason = (r: DemoAssessment): string => (r.ok ? 'ok' : r.reason);

type Intent = Parameters<Parameters<typeof baseSwapWith>[1]>[0];
const CHAIN_IDS: Record<string, number> = { base: 8453, arbitrum: 42161 };
/** A fixture swap with its minimum output replaced, on its own source network; at `atMs`, with a deadline 10 minutes after it. */
const withMinimum = (c: Captured, min: bigint, atMs?: number): ApprovalSubject => {
  const change = (i: Intent): Intent => ({ ...i, minOutputAmount: min, ...(atMs !== undefined ? { deadline: BigInt(Math.floor(atMs / 1000) + 600) } : {}) });
  return c.chain === 'stellar' ? stellarSubject([stellarSwapWith(c, change)]) : evmSubject(baseSwapWith(c, change), CHAIN_IDS[c.chain]);
};

const ALL_LISTED: DemoAsset[] = [
  ...Object.values(MAINNET_DEMO.evm).flatMap((c) => [c.native, ...Object.values(c.tokens)]),
  MAINNET_DEMO.stellar.native,
  ...Object.values(MAINNET_DEMO.stellar.assets),
  ...[MAINNET_DEMO.solana, MAINNET_DEMO.sui].flatMap((p) => [p.native, ...Object.values(p.tokens)]),
];
/** The listed asset a fixture's name gives ("Base ETH → Solana SOL"): its input, then its output. */
const sides = (c: Captured): [DemoAsset, DemoAsset] => {
  const network = (n: string): DemoAsset[] => {
    if (n === 'Base') return [MAINNET_DEMO.evm[8453]!.native, ...Object.values(MAINNET_DEMO.evm[8453]!.tokens)];
    if (n === 'Arbitrum') return [MAINNET_DEMO.evm[42161]!.native, ...Object.values(MAINNET_DEMO.evm[42161]!.tokens)];
    if (n === 'Stellar') return [MAINNET_DEMO.stellar.native, ...Object.values(MAINNET_DEMO.stellar.assets)];
    if (n === 'Solana') return [MAINNET_DEMO.solana.native, ...Object.values(MAINNET_DEMO.solana.tokens)];
    if (n === 'Sui') return [MAINNET_DEMO.sui.native, ...Object.values(MAINNET_DEMO.sui.tokens)];
    throw new Error(n);
  };
  const [from, to] = c.name.split(' → ').map((s) => s.split(' ') as [string, string]) as [[string, string], [string, string]];
  const find = ([n, sym]: [string, string]) => network(n).find((a) => a.symbol === sym)!;
  return [find(from), find(to)];
};
const priced = (a: DemoAsset): DemoAsset => ({ ...a, priceUsdMicros: LIVE_PRICES[a.symbol as MainnetDemoAsset] });
/** The smallest minimum (in the output's units) worth at least 80% of the deposit, rounded the vault's way. */
const leastMinimum = (c: Captured): bigint => {
  const [input, output] = sides(c).map(priced) as [DemoAsset, DemoAsset];
  const target = (usdOf(BigInt(c.amount), input) * MAINNET_DEMO_SWAP_FLOOR_PERCENT + 99n) / 100n;
  const scale = 10n ** BigInt(output.decimals);
  return (target * scale + output.priceUsdMicros - 1n) / output.priceUsdMicros;
};

const NO_FEE_SWAPS = [...SDK_FIXTURES.swaps, ...SDK_FIXTURES.arbitrumSwaps, ...SDK_FIXTURES.solsuiSwaps].filter((c) => c.fee === 'none');
const MAX_UINT = 2n ** 256n - 1n;

describe('demoSwapFloor: exact integer maths, against the user', () => {
  const USD6 = { decimals: 6, priceUsdMicros: 1_000_000n };
  it('passes exactly 80% and refuses one micro under', () => {
    expect(demoSwapFloor({ amount: 5_000_000n, asset: USD6 }, { amount: 4_000_000n, asset: USD6 })).toEqual({ inputUsdMicros: 5_000_000n, minimumUsdMicros: 4_000_000n, below: false });
    expect(demoSwapFloor({ amount: 5_000_000n, asset: USD6 }, { amount: 3_999_999n, asset: USD6 })).toEqual({ inputUsdMicros: 5_000_000n, minimumUsdMicros: 3_999_999n, below: true });
    expect(demoSwapFloor({ amount: 5_000_000n, asset: USD6 }, { amount: 5_000_000n, asset: USD6 }).below).toBe(false);
  });
  it('rounds the input up and the minimum down, so a fraction of a micro never lets a swap through', () => {
    // 1 wei at $2,000 is 0.000002 micros: the input is worth 1 micro, the minimum (1 wei too) 0.
    const ETH = { decimals: 18, priceUsdMicros: 2_000_000_000n };
    expect(usdOf(1n, ETH)).toBe(1n);
    expect(usdOfDown(1n, ETH)).toBe(0n);
    expect(demoSwapFloor({ amount: 1n, asset: ETH }, { amount: 1n, asset: ETH })).toMatchObject({ inputUsdMicros: 1n, minimumUsdMicros: 0n, below: true });
    // 101 units of a 7-decimal dollar (10.1 micros, up to 11) against 88 (8.8, down to 8): exactly 87%, refused.
    const SEVEN = { decimals: 7, priceUsdMicros: 1_000_000n };
    expect(demoSwapFloor({ amount: 101n, asset: SEVEN }, { amount: 88n, asset: SEVEN })).toMatchObject({ inputUsdMicros: 11n, minimumUsdMicros: 8n, below: true });
    // At exactly 80% in whole micros on both sides it passes.
    expect(demoSwapFloor({ amount: 100n, asset: SEVEN }, { amount: 80n, asset: SEVEN })).toMatchObject({ inputUsdMicros: 10n, minimumUsdMicros: 8n, below: false });
  });
  it('refuses a zero minimum against anything, and passes a swap of nothing', () => {
    expect(demoSwapFloor({ amount: 1n, asset: USD6 }, { amount: 0n, asset: USD6 })).toMatchObject({ minimumUsdMicros: 0n, below: true });
    expect(demoSwapFloor({ amount: 0n, asset: USD6 }, { amount: 0n, asset: USD6 })).toEqual({ inputUsdMicros: 0n, minimumUsdMicros: 0n, below: false });
  });
  it('takes huge amounts without overflow: a uint256 minimum passes, a uint256 input with a small minimum is refused', () => {
    const ETH = { decimals: 18, priceUsdMicros: 8_000_000_000n };
    const huge = demoSwapFloor({ amount: 1n, asset: USD6 }, { amount: MAX_UINT, asset: ETH });
    expect(huge.below).toBe(false);
    expect(huge.minimumUsdMicros).toBe((MAX_UINT * 8_000_000_000n) / 10n ** 18n);
    expect(demoSwapFloor({ amount: MAX_UINT, asset: ETH }, { amount: 10n ** 30n, asset: USD6 }).below).toBe(true);
    expect(demoSwapFloor({ amount: MAX_UINT, asset: USD6 }, { amount: MAX_UINT, asset: USD6 })).toMatchObject({ minimumUsdMicros: (MAX_UINT * 1_000_000n) / 1_000_000n, below: false });
  });
});

describe('the mainnet demo refuses a swap whose minimum is worth under 80% of its deposit (both prices live)', () => {
  it('covers every no-fee swap the SDK builds from Base, Arbitrum and Stellar, to those three, Solana and Sui', () => {
    expect(NO_FEE_SWAPS.length).toBe(18 + 24 + 24);
    for (const to of ['Base', 'Arbitrum', 'Stellar', 'Solana', 'Sui']) expect(NO_FEE_SWAPS.some((c) => c.name.includes(`→ ${to} `))).toBe(true);
  });

  it.each(NO_FEE_SWAPS.map((c) => [c.name, c] as const))('%s: signs the least minimum at 80%, refuses one unit under', (_name, c) => {
    const least = leastMinimum(c);
    expect(least).toBeGreaterThan(0n);
    expect(reason(assess(withMinimum(c, least)))).toBe('ok');
    expect(reason(assess(withMinimum(c, MAX_UINT)))).toBe('ok');
    const under = assess(withMinimum(c, least - 1n));
    expect(reason(under)).toBe('mainnet_demo_low_minimum');
    // The popup reads the same bytes at the same book, and refuses the same.
    expect(reason(assess(withMinimum(c, least - 1n), LIVE, NOW, 'shown'))).toBe('mainnet_demo_low_minimum');
    const [input] = sides(c).map(priced) as [DemoAsset];
    expect(!under.ok && under.swapFloor).toMatchObject({ inputUsdMicros: usdOf(BigInt(c.amount), input) });
  });

  it('carries the values for a developer, and says the approved line without them', () => {
    // Base USDC → Stellar USDC: $1.00 in, a minimum of 0.5 USDC (7 decimals).
    const c = SDK_FIXTURES.swaps.find((s) => s.name === 'Base USDC → Stellar USDC' && s.fee === 'none')!;
    const r = assess(withMinimum(c, 5_000_000n));
    if (r.ok) throw new Error('allowed');
    expect(r).toMatchObject({ reason: 'mainnet_demo_low_minimum', network: { chain: 'evm', chainId: 8453 }, swapFloor: { inputUsdMicros: 1_000_000n, minimumUsdMicros: 500_000n, ratioBps: 5_000n } });
    expect(r.message.startsWith('This swap could return much less than it takes')).toBe(true);
    expect(r.message).not.toMatch(/\$|0\.5|50%/u);
  });

  it('refuses a zero minimum', () => {
    for (const c of NO_FEE_SWAPS) expect(reason(assess(withMinimum(c, 0n)))).toBe('mainnet_demo_low_minimum');
  });
});

describe('no floor unless both prices are live', () => {
  const c = SDK_FIXTURES.swaps.find((s) => s.name === 'Base ETH → Stellar XLM' && s.fee === 'none')!;
  const sol = SDK_FIXTURES.solsuiSwaps.find((s) => s.name === 'Stellar USDC → Solana SOL' && s.fee === 'none')!;

  it('signs a zero minimum on the fixed table, as before', () => {
    for (const s of NO_FEE_SWAPS) expect(reason(assess(withMinimum(s, 0n), fixedMainnetDemoPrices()))).toBe('ok');
  });
  it('signs a zero minimum when only the output’s price is fixed, or only the input’s', () => {
    expect(reason(assess(withMinimum(c, 0n), book(['XLM'])))).toBe('ok');
    expect(reason(assess(withMinimum(c, 0n), book(['ETH'])))).toBe('ok');
    expect(reason(assess(withMinimum(sol, 0n), book(['SOL'])))).toBe('ok');
    expect(reason(assess(withMinimum(sol, 0n), book(['USDC'])))).toBe('ok');
    // Another asset's price being fixed changes nothing: both of this swap's are live.
    expect(reason(assess(withMinimum(c, 0n), book(['SUI', 'EURC'])))).toBe('mainnet_demo_low_minimum');
  });
  it('a stale live book is not a book: the vault values with the table, and there is no floor', () => {
    const later = NOW + MAINNET_DEMO_LIVE_MAX_AGE_MS + 1;
    const raw = JSON.parse(JSON.stringify(LIVE)) as unknown;
    expect(parseMainnetDemoPrices(raw, later)).toBeNull();
    expect(reason(assess(withMinimum(c, 0n, later), parseMainnetDemoPrices(raw, later) ?? fixedMainnetDemoPrices(), later))).toBe('ok');
  });
  it('after the table expires, a swap on live prices still meets the floor; one whose deposit leans on a fixed price is stale', () => {
    const expired = MAINNET_DEMO.validUntilMs;
    expect(reason(assess(withMinimum(c, 0n, expired), LIVE, expired))).toBe('mainnet_demo_low_minimum');
    expect(reason(assess(withMinimum(c, leastMinimum(c), expired), LIVE, expired))).toBe('ok');
    expect(reason(assess(withMinimum(c, 0n, expired), book(['ETH']), expired))).toBe('mainnet_demo_prices_stale');
    // The output isn't something the request moves (the cap values the deposit and the fee): with its price fixed
    // there is no floor, and nothing is stale.
    expect(reason(assess(withMinimum(c, 0n, expired), book(['XLM']), expired))).toBe('ok');
  });
});

describe('the floor never touches anything but a swap', () => {
  const evm = (tx: { to: Hex; value: bigint; data?: Hex }, chainId = 8453): ApprovalSubject => evmSubject({ to: tx.to, value: tx.value.toString(), data: tx.data ?? '0x' }, chainId);
  const erc20 = parseAbi(['function transfer(address,uint256)', 'function approve(address,uint256)']);
  const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as Hex;

  it('signs sends, token transfers, approvals, bridges and plain deposits at live prices', () => {
    const subjects: [string, ApprovalSubject][] = [
      ['an ETH send on Base', evm({ to: OTHER_EVM as Hex, value: 10n ** 15n })],
      ['an ETH send on Arbitrum', evm({ to: OTHER_EVM as Hex, value: 10n ** 15n }, 42161)],
      ['a USDC transfer', evm({ to: USDC_BASE, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [OTHER_EVM, 1_000_000n] }) })],
      ['a USDC approval', evm({ to: USDC_BASE, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'approve', args: [OTHER_EVM, 1_000_000n] }) })],
      ...SDK_FIXTURES.bridges.map((b) => [b.name, subjectOf(b)] as [string, ApprovalSubject]),
      ...SDK_FIXTURES.solsuiBridges.map((b) => [b.name, subjectOf(b)] as [string, ApprovalSubject]),
      ['an XLM payment', stellarSubject([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '5' })])],
      // Sodax deposits with no hub calls (empty data): a deposit, not a swap, so no minimum to check.
      ['an empty-data USDC deposit on Base', evmSubject(depositOf(subjectOf(USDC_SWAP), 1_000_000n, '0x'))],
      ['an empty-data USDC deposit on Stellar', stellarSubject([depositOp([...scArgs(STELLAR_USDC_SWAP.tx as StellarCall).slice(0, 4), xdr.ScVal.scvBytes(Buffer.alloc(0))])])],
    ];
    for (const [name, s] of subjects) expect([name, reason(assess(s))]).toEqual([name, 'ok']);
  });
  it('the over-cap refusal comes first: an over-cap swap with a zero minimum is over the cap', () => {
    expect(reason(assess(evmSubject(depositOf(withMinimum(USDC_SWAP, 0n), 10_000_000n))))).toBe('mainnet_demo_over_cap');
  });
});

/** A Base fixture swap's subject with the deposit's amount replaced (its hub calls kept). */
function depositOf(s: ApprovalSubject, amount: bigint, hubData?: Hex): { to: Hex; value: string; data: Hex } {
  const tx = parseTransaction(`0x${Buffer.from(s.bytes).toString('hex')}` as Hex);
  const [token, to, , data] = decodeFunctionData({ abi: HUB_TRANSFER_ABI, data: tx.data! }).args;
  return { to: tx.to!, value: '0', data: encodeFunctionData({ abi: HUB_TRANSFER_ABI, functionName: 'transfer', args: [token, to, amount, hubData ?? data] }) };
}
const USDC_SWAP = SDK_FIXTURES.swaps.find((s) => s.name === 'Base USDC → Stellar USDC' && s.fee === 'none')!;
const STELLAR_USDC_SWAP = SDK_FIXTURES.swaps.find((s) => s.name === 'Stellar USDC → Base USDC' && s.fee === 'none')!;

describe('the output asset is named by its hub asset alone', () => {
  it('every listed asset has a hub asset, and no two share one (the floor finds the output by it)', () => {
    const hubs = ALL_LISTED.map((a) => a.sodaxHubAsset?.toLowerCase());
    expect(hubs.every((h) => typeof h === 'string' && /^0x[0-9a-f]{40}$/u.test(h))).toBe(true);
    expect(new Set(hubs).size).toBe(hubs.length);
    expect(hubs.length).toBe(3 + 2 + 3 + 2 + 2);
  });
});

describe('what goes in is the deposit, even when the intent takes less of it', () => {
  it('values the deposit, not the intent’s input: 1.5 of 2 USDC is under, 1.6 meets it', () => {
    // The capture's intent takes 1 USDC; the deposit here is 2. Stellar USDC has 7 decimals.
    expect(reason(assess(evmSubject(depositOf(withMinimum(USDC_SWAP, 15_000_000n), 2_000_000n))))).toBe('mainnet_demo_low_minimum');
    expect(reason(assess(evmSubject(depositOf(withMinimum(USDC_SWAP, 16_000_000n), 2_000_000n))))).toBe('ok');
  });
});
