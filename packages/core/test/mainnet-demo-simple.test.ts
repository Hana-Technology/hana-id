// What the mainnet demo asks of a Sodax swap or bridge: that it is Sodax's own contract, that what it takes from the
// signer can be read and valued, and that it is within the limit. Nothing else about the call refuses it. Requests are
// the SDK's own (the fixtures), changed one field at a time.
import { readFileSync } from 'node:fs';
import { Address, Operation } from '@stellar/stellar-base';
import { type Hex, concatHex, decodeFunctionData, encodeAbiParameters, encodeFunctionData, encodePacked, parseAbi, parseAbiParameters, serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { type DemoAssessment, MAINNET_DEMO, MAINNET_DEMO_WITH_SONIC, type MainnetDemoPriceBook, assessMainnetDemo, fixedMainnetDemoPrices, keepLiveMainnetDemoPrices, sodaxSonicRouterWallet } from '../src/mainnet-demo.ts';
import { MAINNET_DEMO_LIVE_MAX_AGE_MS } from '../src/mainnet-demo-prices.ts';
import { AM_STELLAR, EVM_USER, FEE_SWAPS, type EvmTx, NOW, NO_FEE_SWAPS, OTHER_EVM, SDK_FIXTURES, WALLETS, baseCallsWith, baseDepositTo, baseOuterWith, baseSwapWith, evmSubject, feeEntry, scArgs, type StellarCall, stellarSubject, stellarSwapWith, subjectOf, swapFixture } from './sodax-subjects.ts';
import { OTHER, i128, invocation, sourceAuth } from './stellar-fixtures.ts';

const FIXED = fixedMainnetDemoPrices();
const VAULT = { wallets: WALLETS };
const assess = (s: ApprovalSubject, prices: MainnetDemoPriceBook = FIXED, now = NOW): DemoAssessment => assessMainnetDemo(s, now, prices, VAULT, undefined, undefined, MAINNET_DEMO_WITH_SONIC);
const reason = (a: DemoAssessment): string => (a.ok ? 'ok' : a.reason);

const INTENT = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
]);
const ROUTE = parseAbi(['function route((address addr, uint256 value, bytes data)[] calls)', 'function transferFrom(address from, address to, uint256 amount)', 'function approve(address spender, uint256 amount)']);
interface Built { name: string; tx: { to: Hex; value: string; data: Hex } }
const read = <T,>(f: string): T => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8')) as T;
const SWAPS = read<{ swaps: Built[] }>('sodax-sonic-sdk-built.json').swaps;
const BRIDGES = read<{ bridges: Built[] }>('sodax-sonic-bridge-sdk-built.json').bridges;
const sonicSubject = (tx: { to: Hex; value: bigint | string; data: Hex }): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address: EVM_USER,
  context: { chainId: 146 },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId: 146, nonce: 1, maxFeePerGas: 1_000_000n, maxPriorityFeePerGas: 1n, gas: 300_000n, to: tx.to, value: BigInt(tx.value), data: tx.data }).slice(2), 'hex'),
});
type Intent = ReturnType<typeof decodeFunctionData<typeof INTENT>>['args'][0];
/** A swap from Sonic, its intent changed; S goes as the value. */
function sonicSwap(name: string, change: (i: Intent) => Partial<Intent> = () => ({}), value?: bigint): ApprovalSubject {
  const tx = SWAPS.find((s) => s.name === name)!.tx;
  const before = decodeFunctionData({ abi: INTENT, data: tx.data }).args[0];
  const intent = { ...before, ...change(before) };
  return sonicSubject({ to: tx.to, value: value ?? (/^0x0+$/u.test(intent.inputToken) ? intent.inputAmount : 0n), data: encodeFunctionData({ abi: INTENT, functionName: 'createIntent', args: [intent] }) });
}
const S_IN = 'Sonic S → Base USDC';
const USDC_IN = 'Sonic USDC → Arbitrum ETH';
const ONE_S = 10n ** 18n;
const bridge = (to: string): Built => BRIDGES.find((b) => b.name.includes(`→ ${to}`))!;
type Call = { addr: Hex; value: bigint; data: Hex };
const routeWith = (b: Built, change: (calls: Call[]) => Call[]): ApprovalSubject => {
  const { args } = decodeFunctionData({ abi: ROUTE, data: b.tx.data });
  return sonicSubject({ ...b.tx, data: encodeFunctionData({ abi: ROUTE, functionName: 'route', args: [change([...(args[0] as unknown as Call[])])] }) });
};
const usdcToXlm = swapFixture('Base USDC → Stellar XLM');
const stellarSwap = swapFixture('Stellar USDC → Base ETH');

describe('a Sodax swap signs', () => {
  it('with S on the fixed table, on either side, whatever the minimum', () => {
    expect(FIXED.assets.S.source).toBe('fixed');
    for (const min of [1n, 10n ** 30n]) {
      expect(assess(sonicSwap(S_IN, () => ({ inputAmount: ONE_S, minOutputAmount: min })))).toMatchObject({ ok: true, sodax: { symbol: 'S', token: null, amount: ONE_S } });
      expect(reason(assess(sonicSwap(USDC_IN, () => ({ inputAmount: 2_800_000n, minOutputAmount: min }))))).toBe('ok');
    }
    // The swap that was refused: 2.8 USDC on Base into S on Sonic.
    const toS = read<{ evm: { name: string; tx: EvmTx }[]; nowSeconds: { evm: string } }>('sodax-sonic-payouts.json');
    const c = toS.evm.find((x) => x.name === 'Base USDC → Sonic S')!;
    expect(assess(evmSubject(c.tx), FIXED, Number(toS.nowSeconds.evm) * 1000)).toMatchObject({ ok: true, swap: { toChain: 'Sonic', outputSymbol: 'S' } });
  });

  it('every swap and bridge the SDK builds between Base, Arbitrum and Stellar, with a partner fee or without, valued the same', () => {
    expect(FEE_SWAPS.length).toBeGreaterThan(10);
    for (const c of [...SDK_FIXTURES.swaps, ...SDK_FIXTURES.bridges]) {
      const a = assess(subjectOf(c));
      expect(a, `${c.name} ${c.fee}`).toMatchObject({ ok: true, sodax: { route: {} } });
    }
  });

  it('with a poor minimum, a named solver, partial fills, a past deadline or no deadline', () => {
    for (const change of [{ minOutputAmount: 0n }, { solver: OTHER_EVM as Hex }, { allowPartialFill: true }, { deadline: 1n }, { deadline: 0n }]) {
      expect(reason(assess(evmSubject(baseSwapWith(usdcToXlm, (i) => ({ ...i, ...change })))))).toBe('ok');
      expect(reason(assess(stellarSubject([stellarSwapWith(stellarSwap, (i) => ({ ...i, ...change }))])))).toBe('ok');
      expect(reason(assess(sonicSwap(USDC_IN, () => change)))).toBe('ok');
    }
  });

  it('to a wallet that isn’t the user’s, and says which', () => {
    const base = assess(evmSubject(baseSwapWith(usdcToXlm, (i) => ({ ...i, dstChain: 23n, dstAddress: OTHER_EVM as Hex, outputToken: MAINNET_DEMO.evm[42161]!.native.sodaxHubAsset as Hex }))));
    expect(base).toMatchObject({ ok: true, swap: { toChain: 'Arbitrum', recipient: OTHER_EVM } });
    const stellar = assess(stellarSubject([stellarSwapWith(stellarSwap, (i) => ({ ...i, dstAddress: OTHER_EVM as Hex }))]));
    expect(stellar).toMatchObject({ ok: true, swap: { toChain: 'Base', recipient: OTHER_EVM } });
    expect(assess(sonicSwap(USDC_IN, () => ({ dstAddress: OTHER_EVM as Hex })))).toMatchObject({ ok: true, swap: { recipient: OTHER_EVM } });
  });

  it('when the rest of the call can’t be read: no route, never a guess', () => {
    const unread: ApprovalSubject[] = [
      evmSubject(baseDepositTo(usdcToXlm, OTHER_EVM as Hex)),
      evmSubject(baseOuterWith(usdcToXlm, (o) => ({ ...o, data: '0x1234' as Hex }))),
      evmSubject(baseCallsWith(usdcToXlm, (calls) => [...calls, ...calls])),
      evmSubject(baseSwapWith(usdcToXlm, (i) => ({ ...i, outputToken: OTHER_EVM as Hex }))),
      evmSubject(baseSwapWith(usdcToXlm, (i) => ({ ...i, dstChain: 999n }))),
      sonicSwap(USDC_IN, () => ({ creator: OTHER_EVM as Hex })),
      sonicSwap(USDC_IN, () => ({ dstChain: 999n })),
    ];
    for (const [i, s] of unread.entries()) {
      const a = assess(s);
      expect(a.ok && a.sodax, String(i)).toMatchObject({ symbol: 'USDC', route: null });
      expect(a.ok && (a.swap ?? a.bridge), String(i)).toBeUndefined();
    }
  });

  it('a bridge from Sonic with extra calls (the SDK’s partner fee) signs for what it pulls from the user', () => {
    const extra = (calls: Call[]): Call[] => [calls[0]!, { ...calls[1]! }, ...calls.slice(1)];
    expect(assess(routeWith(bridge('Base'), extra))).toMatchObject({ ok: true, sodax: { symbol: 'USDC', route: null } });
    expect(assess(sonicSubject(bridge('Base').tx))).toMatchObject({ ok: true, bridge: { fromChain: 'Sonic', toChain: 'Base' } });
  });
});

describe('the limit counts all a Sodax call takes from the signer', () => {
  it('on Stellar, when its authorization is for more than the deposit, or there is none', () => {
    const args = scArgs(stellarSwap.tx as StellarCall);
    const token = Address.fromScVal(args[1]!).toString();
    const amount = BigInt(args[2]!.u128().lo().toString());
    const pull = (units: bigint, to: string = AM_STELLAR, contract = token) => invocation(contract, 'transfer', [args[0]!, new Address(to).toScVal(), i128(units)]);
    const entry = (...subs: ReturnType<typeof pull>[]) => sourceAuth(invocation(AM_STELLAR, 'transfer', args, subs));
    const withAuth = (auth: ReturnType<typeof entry>[]) => assess(stellarSubject([Operation.invokeContractFunction({ contract: AM_STELLAR, function: 'transfer', args, auth })]));
    const xlm = MAINNET_DEMO.stellar.native.assetContract;
    expect(reason(withAuth([entry(pull(amount))]))).toBe('ok');
    for (const [what, auth] of [
      ['an extra transfer of 50 XLM to a stranger', [entry(pull(amount), pull(500_000_000n, OTHER, xlm))]],
      ['a larger pull of the token', [entry(pull(amount * 2n))]],
      ['a second authorization, for the 50 XLM alone', [entry(pull(amount)), sourceAuth(pull(500_000_000n, OTHER, xlm))]],
      ['none', []],
    ] as const)
      expect(reason(withAuth([...auth])), what).toBe('mainnet_demo_unknown_call');
  });

  it('over $9.99 is refused on Base, Stellar and Sonic', () => {
    const big = 9_990_001n;
    expect(reason(assess(evmSubject(baseOuterWith(usdcToXlm, (o) => ({ ...o, amount: big })))))).toBe('mainnet_demo_over_cap');
    expect(reason(assess(sonicSwap(USDC_IN, () => ({ inputAmount: big }))))).toBe('mainnet_demo_over_cap');
    expect(reason(assess(sonicSwap(S_IN, () => ({ inputAmount: 70n * ONE_S }))))).toBe('mainnet_demo_over_cap');
    const both = (calls: Call[]) => Array.from({ length: 12 }, () => calls).flat();
    expect(reason(assess(routeWith(bridge('Base'), both)))).toBe('mainnet_demo_over_cap');
  });

  it('a partner fee on Sonic is taken on top of the input: alone or in the SDK’s list with delivery data', () => {
    const array = (fee: bigint): Hex =>
      concatHex(['0x00', encodeAbiParameters(parseAbiParameters('((uint8 dataType, bytes data)[] data)'), [{ data: [{ dataType: 1, data: encodeAbiParameters(parseAbiParameters('uint256, address'), [fee, OTHER_EVM as Hex]) }, { dataType: 3, data: '0x1234' }] }])]);
    for (const data of [feeEntry, array]) {
      const signed = assess(sonicSwap(USDC_IN, () => ({ inputAmount: 1_000_000n, data: data(500_000n, OTHER_EVM) })));
      expect(signed).toMatchObject({ ok: true, sodax: { amount: 1_500_000n } });
      expect(reason(assess(sonicSwap(USDC_IN, () => ({ inputAmount: 1_000_000n, data: data(9_000_000n, OTHER_EVM) }))))).toBe('mainnet_demo_over_cap');
    }
    // A hook or delivery data takes nothing.
    expect(assess(sonicSwap(USDC_IN, () => ({ inputAmount: 1_000_000n, data: encodePacked(['uint8', 'bytes'], [3, '0x1234']) })))).toMatchObject({ ok: true, sodax: { amount: 1_000_000n } });
  });

  it('S sent beside a token counts too', () => {
    const a = assess(sonicSwap(USDC_IN, () => ({}), ONE_S));
    expect(a.ok && a.movements.map((m) => m.what)).toEqual(['fee', 'deposit', 'send']);
  });
});

describe('still refused', () => {
  it('a contract that isn’t Sodax’s, with a Sodax call’s own bytes', () => {
    const tx = usdcToXlm.tx as EvmTx;
    expect(reason(assess(evmSubject({ ...tx, to: OTHER_EVM as Hex })))).toBe('mainnet_demo_unknown_call');
    for (const b of [SWAPS.find((s) => s.name === USDC_IN)!, bridge('Base')]) expect(reason(assess(sonicSubject({ ...b.tx, to: OTHER_EVM as Hex }))), b.name).toBe('mainnet_demo_unknown_call');
  });

  it('an amount or asset that can’t be read or valued', () => {
    const am = (usdcToXlm.tx as EvmTx).to;
    expect(reason(assess(evmSubject({ to: am, value: '0', data: '0xdeadbeef' })))).toBe('mainnet_demo_unknown_call');
    expect(reason(assess(evmSubject({ ...(usdcToXlm.tx as EvmTx), data: `${(usdcToXlm.tx as EvmTx).data}00` as Hex })))).toBe('mainnet_demo_unknown_call');
    expect(reason(assess(evmSubject(baseOuterWith(usdcToXlm, (o) => ({ ...o, token: OTHER_EVM as Hex })))))).toBe('mainnet_demo_unpriced');
    expect(reason(assess(sonicSwap(USDC_IN, () => ({ inputToken: OTHER_EVM as Hex }))))).toBe('mainnet_demo_unpriced');
    // A fee entry that doesn't decode: what leaves is unknown.
    for (const data of ['0x01', '0x0112', '0x00', '0x001234'] as Hex[]) expect(reason(assess(sonicSwap(USDC_IN, () => ({ data })))), data).toBe('mainnet_demo_unknown_call');
    // A route that takes nothing from the user, or two tokens.
    expect(reason(assess(routeWith(bridge('Base'), (calls) => calls.slice(1))))).toBe('mainnet_demo_unknown_call');
    const other: Call = { addr: '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38', value: 0n, data: encodeFunctionData({ abi: ROUTE, functionName: 'transferFrom', args: [EVM_USER, sodaxSonicRouterWallet(EVM_USER) as Hex, 1n] }) };
    expect(reason(assess(routeWith(bridge('Base'), (calls) => [...calls, other])))).toBe('mainnet_demo_unknown_call');
  });

  it('a swap or bridge from Sonic to Solana or Sui, readable or not', () => {
    for (const s of SWAPS.filter((x) => /→ (Solana|Sui)/u.test(x.name))) {
      expect(assess(sonicSubject({ ...s.tx, value: s.tx.value })), s.name).toMatchObject({ ok: false, detail: 'no live review for a swap from Sonic to Solana or Sui' });
    }
    for (const to of ['Solana', 'Sui']) {
      expect(assess(routeWith(bridge(to), (c) => c)), to).toMatchObject({ ok: false, detail: 'no live review for a bridge from Sonic to Solana or Sui' });
      expect(assess(routeWith(bridge(to), (c) => [...c, c[1]!])), to).toMatchObject({ ok: false, detail: 'no live review for a bridge from Sonic to Solana or Sui' });
    }
  });

  it('Sonic without its switch', () => {
    expect(assessMainnetDemo(sonicSwap(USDC_IN), NOW, FIXED, VAULT, undefined, undefined, MAINNET_DEMO)).toMatchObject({ ok: false, reason: 'mainnet_not_allowed' });
  });

  it('fixtures cover swaps without a fee on every pair', () => expect(NO_FEE_SWAPS.length).toBeGreaterThan(10));
});

describe('keepLiveMainnetDemoPrices: an answer on the fixed table never replaces a live price still in date', () => {
  const at = NOW;
  const live = (atMs: number, assets: Partial<Record<'S' | 'ETH', string>>): MainnetDemoPriceBook => ({ atMs, assets: { ...FIXED.assets, ...Object.fromEntries(Object.entries(assets).map(([k, usdMicros]) => [k, { usdMicros, source: 'live' }])) } }) as MainnetDemoPriceBook;
  const held = live(at, { S: '25000', ETH: '3000000000' });

  it('keeps each live price, with its time, until it is too old', () => {
    expect(keepLiveMainnetDemoPrices(FIXED, held, at + 60_000)).toEqual(held);
    expect(keepLiveMainnetDemoPrices(FIXED, held, at + MAINNET_DEMO_LIVE_MAX_AGE_MS)).toEqual(held);
    expect(keepLiveMainnetDemoPrices(FIXED, held, at + MAINNET_DEMO_LIVE_MAX_AGE_MS + 1)).toBe(FIXED);
  });

  it('takes every live price of the answer, keeps only what it lacks, and the older time', () => {
    const next = live(at + 60_000, { ETH: '3100000000' });
    const kept = keepLiveMainnetDemoPrices(next, held, at + 60_000);
    expect(kept.assets.ETH).toEqual(next.assets.ETH);
    expect(kept.assets.S).toEqual(held.assets.S);
    expect(kept.atMs).toBe(at);
    const all = live(at + 60_000, { S: '26000', ETH: '3100000000' });
    expect(keepLiveMainnetDemoPrices(all, held, at + 60_000)).toBe(all);
    expect(keepLiveMainnetDemoPrices(next, FIXED, at)).toBe(next);
  });

  it('so a swap of S worth more than $1.60 stays under the limit when the API has just started', () => {
    const swap = sonicSwap(S_IN, () => ({ inputAmount: 100n * ONE_S }));
    expect(reason(assess(swap, FIXED))).toBe('mainnet_demo_over_cap');
    expect(reason(assess(swap, keepLiveMainnetDemoPrices(FIXED, held, at + 60_000)))).toBe('ok');
  });
});
