// USDT in the staff mainnet demo, built and off: Base's and Arbitrum's USDT as the bridge's other ends (MAINNET_DEMO_SPOKE_USDT),
// the USDT bridge to and from Sonic and directly between Base and Arbitrum, and the approvals before it. The three USDT
// rows (Sonic's, Base's, Arbitrum's) still await the Tech Lead's issuer-page checks, so with today's lists none of it
// reaches a user (test/mainnet-demo-sonic-bridge.test.ts and known-tokens.test.ts pin that). Here the token list is
// mocked: the three USDT rows are taken off the list awaiting the Tech Lead (as their checked rows will be), the rest
// stays, and a test may put any of the three back to see that each end counts on its own.
import { type Hex, decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, maxUint256, parseAbi, parseAbiParameters, serializeTransaction } from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import {
  type DemoAssessment,
  MAINNET_DEMO,
  MAINNET_DEMO_RULE,
  MAINNET_DEMO_SPOKE_USDT,
  MAINNET_DEMO_WITH_SONIC,
  type MainnetDemoConfig,
  assessMainnetDemo,
  fixedMainnetDemoPrices,
  mainnetDemoSonicListing,
  mainnetDemoWithSonic,
  usdOf,
} from '../src/mainnet-demo.ts';
import { MAINNET_DEMO_PRICE_BOUNDS } from '../src/mainnet-demo-prices.ts';
import { SODAX_USDT_VAULT_MEMBERS } from '../src/sodax-networks.ts';
import { SODAX_SONIC, sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';
import USDT_BRIDGES from './fixtures/sodax-usdt-bridges.json' with { type: 'json' };
import { type Captured, EVM_USER, NOW as SWAP_NOW, SDK_FIXTURES, WALLETS as SWAP_WALLETS, baseSwapWith, evmSubject } from './sodax-subjects.ts';

const BASE_USDT = '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2';
const ARB_USDT = '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9';
const SONIC_USDT = '0x6047828dc181963ba44974801FF68e538dA5eaF9';
const USDT_ROWS: Readonly<Record<number, string>> = { 146: SONIC_USDT, 8453: BASE_USDT, 42161: ARB_USDT };

const state = vi.hoisted(() => ({ original: {} as Record<number, Record<string, unknown>>, awaiting: { evm: {} as Record<number, Record<string, unknown>> } }));
vi.mock('../src/known-tokens.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/known-tokens.ts')>();
  state.original = original.KNOWN_TOKENS_AWAITING_TECH_LEAD.evm as Record<number, Record<string, unknown>>;
  state.awaiting.evm = withUsdtAwaiting([]);
  return { ...original, KNOWN_TOKENS_AWAITING_TECH_LEAD: state.awaiting };
});
/** Today's awaiting rows with the three USDT rows off, but for those on chains `still` (the mock's list, read per request). */
function withUsdtAwaiting(still: readonly number[]): Record<number, Record<string, unknown>> {
  // The three USDT rows, by chain (literal here: the mock runs before this file's constants exist).
  const rows: Record<number, string> = { 146: '0x6047828dc181963ba44974801FF68e538dA5eaF9', 8453: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', 42161: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9' };
  const out: Record<number, Record<string, unknown>> = {};
  for (const [id, r] of Object.entries(state.original)) {
    out[Number(id)] = { ...r };
    if (!still.includes(Number(id))) delete out[Number(id)]![rows[Number(id)]!];
  }
  return out;
}
const awaitingUsdtOn = (...chains: number[]) => {
  state.awaiting.evm = withUsdtAwaiting(chains);
};
afterEach(() => awaitingUsdtOn());

const USER = USDT_BRIDGES.user;
const OTHER = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB';
const WALLETS = { evm: USER, stellar: 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57', solana: 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB', sui: '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3' } as const;
const NOW = Date.UTC(2026, 11, 21, 12);
const ROUTER = SODAX_SONIC.walletRouter as Hex;
const ROUTER_WALLET = sodaxSonicRouterWallet(USER) as Hex;
const USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894' as Hex;
const WS = '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38' as Hex;
const INTENTS = SODAX_SONIC.intents as Hex;
const CAP = MAINNET_DEMO.txCapUsdMicros;
/** The build's Sonic config once the three USDT rows are checked (Sonic's USDC, wS and WETH still await). */
const ON = MAINNET_DEMO_WITH_SONIC;
/** Every Sonic token and both spoke USDT listed (a config no build makes while rows await: the read-time rule's test). */
const ALL = mainnetDemoWithSonic(mainnetDemoSonicListing({}), {});
const USDT = MAINNET_DEMO_SPOKE_USDT[8453]![BASE_USDT]!;
const S = ON.evm[146]!.native;
const ETH = MAINNET_DEMO.evm[8453]!.native;

type Tx = { to: Hex; value: bigint; data: Hex };
interface Gas {
  gas: bigint;
  maxFee: bigint;
}
const GAS: Gas = { gas: 600_000n, maxFee: 1_000_000n };
const subject = (tx: Tx, chainId: number, g: Gas = GAS, address = USER): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address,
  context: { chainId },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId, nonce: 1, maxFeePerGas: g.maxFee, maxPriorityFeePerGas: 1n, gas: g.gas, to: tx.to, value: tx.value, data: tx.data }).slice(2), 'hex'),
});
function feeWorth(micros: bigint, native: { decimals: number; priceUsdMicros: bigint }): Gas {
  for (let gas = 300_000n; gas < 310_000n; gas++) {
    const base = (micros * 10n ** BigInt(native.decimals)) / (native.priceUsdMicros * gas);
    for (const maxFee of [base, base + 1n]) if (usdOf(gas * maxFee, native) === micros) return { gas, maxFee };
  }
  throw new Error(`no fee worth ${micros}`);
}
interface Options {
  demo?: MainnetDemoConfig;
  gas?: Gas;
  address?: string;
}
const assess = (s: ApprovalSubject, o: Options = {}): DemoAssessment => assessMainnetDemo(s, NOW, fixedMainnetDemoPrices(), { wallets: WALLETS }, undefined, undefined, o.demo ?? ON);
const CHAIN_IDS: Readonly<Record<string, number>> = { sonic: 146, base: 8453, arbitrum: 42161 };
const NAMES: Readonly<Record<string, string>> = { sonic: 'Sonic', base: 'Base', arbitrum: 'Arbitrum' };
const refusal = (a: DemoAssessment) => (a.ok ? ['ok'] : [a.reason, a.message]);
const unknownCall = (why: string) => ['mainnet_demo_unknown_call', `Journear can’t tell how much this moves (${why}), so the mainnet demo won’t sign it`];
const unpriced = (address: string) => ['mainnet_demo_unpriced', `Journear has no price for the token ${address}, so the mainnet demo won’t sign it`];
const NOT_A_BRIDGE = unknownCall('a Sodax call other than a bridge');

interface Built {
  name: string;
  chain: string;
  to?: string;
  amount: string;
  tx: { to: string; value: string; data: string };
}
const ALL_BUILT = [...USDT_BRIDGES.evm, ...USDT_BRIDGES.sonic] as Built[];
const built = (from: string, to: string, amount = '1000000'): Built => {
  const b = ALL_BUILT.find((x) => x.chain === from && x.to === to && x.amount === amount);
  if (!b) throw new Error(`no fixture ${from} → ${to}`);
  return b;
};
const txOf = (b: Built): Tx => ({ to: b.tx.to as Hex, value: BigInt(b.tx.value), data: b.tx.data as Hex });
/** A built bridge assessed on its own network. */
const run = (b: Built, o: Options = {}) => assess(subject(txOf(b), CHAIN_IDS[b.chain]!, o.gas, o.address), o);
const DIRECTIONS = [
  ['sonic', 'base'],
  ['sonic', 'arbitrum'],
  ['base', 'sonic'],
  ['arbitrum', 'sonic'],
  ['base', 'arbitrum'],
  ['arbitrum', 'base'],
] as const;

const ROUTE = parseAbi(['function route((address addr, uint256 value, bytes data)[] calls)']);
const CALLS = parseAbi([
  'function transferFrom(address from, address to, uint256 amount)',
  'function approve(address spender, uint256 amount)',
  'function deposit(address token, uint256 amount)',
  'function withdraw(address token, uint256 amount)',
  'function transfer(address token, bytes to, uint256 amount, bytes data)',
]);
type Call = { addr: Hex; value: bigint; data: Hex };
const callsOf = (data: Hex): Call[] => [...(decodeFunctionData({ abi: ROUTE, data }).args[0] as readonly Call[])].map((c) => ({ ...c }));
const routeOf = (calls: readonly Call[]): Hex => encodeFunctionData({ abi: ROUTE, functionName: 'route', args: [calls] });
const argsOf = (c: Call) => decodeFunctionData({ abi: CALLS, data: c.data }).args as readonly unknown[];
/** The SDK's own Sonic → `to` USDT route remade for `amount`, every call's amount exact. */
function routeAmount(to: string, amount: bigint): Tx {
  const b = built('sonic', to);
  const [pull, approve, deposit, withdraw, transfer] = callsOf(b.tx.data as Hex);
  const calls: Call[] = [
    { ...pull!, data: encodeFunctionData({ abi: CALLS, functionName: 'transferFrom', args: [USER as Hex, ROUTER_WALLET, amount] }) },
    { ...approve!, data: encodeFunctionData({ abi: CALLS, functionName: 'approve', args: [argsOf(approve!)[0] as Hex, amount] }) },
    { ...deposit!, data: encodeFunctionData({ abi: CALLS, functionName: 'deposit', args: [argsOf(deposit!)[0] as Hex, amount] }) },
    { ...withdraw!, data: encodeFunctionData({ abi: CALLS, functionName: 'withdraw', args: [argsOf(withdraw!)[0] as Hex, amount * 10n ** 12n] }) },
    { ...transfer!, data: encodeFunctionData({ abi: CALLS, functionName: 'transfer', args: [argsOf(transfer!)[0] as Hex, argsOf(transfer!)[1] as Hex, amount, '0x'] }) },
  ];
  return { ...txOf(b), data: routeOf(calls) };
}
const approve = (token: string, spender: string, amount: bigint, value = 0n): Tx => ({ to: token as Hex, value, data: encodeFunctionData({ abi: CALLS, functionName: 'approve', args: [spender as Hex, amount] }) });

// ---- swaps (the SDK's captured Base swaps, sodax-subjects.ts) ----
const named = (name: string): Captured => SDK_FIXTURES.arbitrumSwaps.find((c) => c.name === name && c.fee === 'none')!;
const ARB_USDC_HUB = '0xdB7BdA65c3a1C51D64dC4444e418684677334109' as Hex;
const ARB_USDT_HUB = SODAX_USDT_VAULT_MEMBERS.find((m) => m.network === 'arbitrum')!.hubAsset as Hex;
const BASE_USDT_HUB = SODAX_USDT_VAULT_MEMBERS.find((m) => m.network === 'base')!.hubAsset as Hex;
const SPOKE = parseAbi(['function transfer(address token, bytes to, uint256 amount, bytes data) payable']);
const HUB_CALLS = parseAbiParameters('(address,uint256,bytes)[]');
const INTENT = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
]);
const HUB_APPROVE = parseAbi(['function approve(address spender, uint256 amount)']);
/** A captured Base USDC swap with Base's USDT deposited in its place: the spoke token, the hub approval and the intent's input. */
function spendingBaseUsdt(c: Captured): { to: Hex; value: string; data: Hex } {
  const tx = c.tx as { to: Hex; value: string; data: Hex };
  const [, to, amount, data] = decodeFunctionData({ abi: SPOKE, data: tx.data }).args;
  const [calls] = decodeAbiParameters(HUB_CALLS, data) as unknown as [[Hex, bigint, Hex][]];
  const [spender, approved] = decodeFunctionData({ abi: HUB_APPROVE, data: calls[0]![2] }).args;
  const intent = decodeFunctionData({ abi: INTENT, data: calls[1]![2] }).args[0];
  const changed: [Hex, bigint, Hex][] = [
    [BASE_USDT_HUB, calls[0]![1], encodeFunctionData({ abi: HUB_APPROVE, functionName: 'approve', args: [spender, approved] })],
    [calls[1]![0], calls[1]![1], encodeFunctionData({ abi: INTENT, functionName: 'createIntent', args: [{ ...intent, inputToken: BASE_USDT_HUB }] })],
  ];
  return { ...tx, data: encodeFunctionData({ abi: SPOKE, functionName: 'transfer', args: [BASE_USDT, to, amount, encodeAbiParameters(HUB_CALLS, [changed])] }) };
}

describe('the USDT data', () => {
  it('Base’s and Arbitrum’s USDT: 6 decimals, USDT’s price asset at its ceiling, the vault’s hub assets, bridge-only, named "USDT"', () => {
    expect(MAINNET_DEMO_PRICE_BOUNDS.USDT).toEqual({ floorUsdMicros: 950_000n, ceilingUsdMicros: 1_050_000n });
    for (const [id, address, network] of [
      [8453, BASE_USDT, 'base'],
      [42161, ARB_USDT, 'arbitrum'],
    ] as const) {
      expect(Object.keys(MAINNET_DEMO_SPOKE_USDT[id]!)).toEqual([address]);
      expect(MAINNET_DEMO_SPOKE_USDT[id]![address]).toEqual({
        symbol: 'USDT',
        priceAsset: 'USDT',
        decimals: 6,
        priceUsdMicros: 1_050_000n,
        sodaxHubAsset: SODAX_USDT_VAULT_MEMBERS.find((m) => m.network === network)!.hubAsset,
        bridgeOnly: true,
      });
    }
    expect(Object.isFrozen(MAINNET_DEMO_SPOKE_USDT) && Object.isFrozen(MAINNET_DEMO_SPOKE_USDT[8453]) && Object.isFrozen(USDT)).toBe(true);
  });

  it('MAINNET_DEMO never lists them; the Sonic config adds each only once its row is cleared', () => {
    for (const id of [8453, 42161]) expect(Object.keys(MAINNET_DEMO.evm[id]!.tokens).some((a) => a === USDT_ROWS[id])).toBe(false);
    expect(Object.hasOwn(ON.evm[8453]!.tokens, BASE_USDT) && Object.hasOwn(ON.evm[42161]!.tokens, ARB_USDT)).toBe(true);
    expect(Object.keys(ON.hub!.tokens)).toEqual([SONIC_USDT]);
    // Base still awaiting (any letter case): Base's chain is MAINNET_DEMO's own; Arbitrum's gains its USDT.
    const one = mainnetDemoWithSonic(mainnetDemoSonicListing({}), { 8453: { [BASE_USDT.toLowerCase()]: {} } });
    expect(one.evm[8453]).toBe(MAINNET_DEMO.evm[8453]);
    expect(Object.keys(one.evm[42161]!.tokens)).toEqual([...Object.keys(MAINNET_DEMO.evm[42161]!.tokens), ARB_USDT]);
    expect(Object.isFrozen(one.evm[42161]) && Object.isFrozen(one.evm[42161]!.tokens)).toBe(true);
  });
});

describe('the USDT bridge, all three rows cleared, under the Sonic switch', () => {
  it.each(DIRECTIONS)('%s → %s: read as a USDT bridge, valued as the USDT amount plus the fee at its most', (from, to) => {
    const b = built(from, to);
    const r = run(b);
    expect(r, b.name).toMatchObject({ ok: true, network: { chain: 'evm', chainId: CHAIN_IDS[from] }, bridge: { symbol: 'USDT', amount: '1', fromChain: NAMES[from], toChain: NAMES[to], recipient: USER } });
    if (!r.ok) return;
    const native = from === 'sonic' ? S : ETH;
    const fee = GAS.gas * GAS.maxFee;
    expect(r.movements).toEqual([
      { what: 'fee', symbol: native.symbol, amount: fee, usdMicros: usdOf(fee, native) },
      { what: 'deposit', symbol: 'USDT', amount: 1_000_000n, usdMicros: 1_050_000n },
    ]);
    expect(r.swap).toBeUndefined();
  });

  it('the cap, at the cent and to the micro, the fee counted: from Sonic (9 USDT) and from Base and Arbitrum (1 USDT)', () => {
    const amount = 9_000_000n;
    const left = CAP - usdOf(amount, USDT);
    for (const to of ['base', 'arbitrum']) {
      expect(assess(subject(routeAmount(to, amount), 146, feeWorth(left, S)))).toMatchObject({ ok: true, usdMicros: CAP });
      expect(assess(subject(routeAmount(to, amount), 146, feeWorth(left + 1n, S)))).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap', usdMicros: CAP + 1n });
      expect(assess(subject(routeAmount(to, amount + 10_000n), 146, feeWorth(left, S)))).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
    }
    for (const [from, to] of DIRECTIONS.filter(([f]) => f !== 'sonic')) {
      const room = CAP - 1_050_000n;
      expect(run(built(from, to), { gas: feeWorth(room, ETH) }), `${from} → ${to}`).toMatchObject({ ok: true, usdMicros: CAP });
      expect(run(built(from, to), { gas: feeWorth(room + 1n, ETH) }), `${from} → ${to}`).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap', usdMicros: CAP + 1n });
    }
  });

  it('one move per request: two USDT bridges in one route, or a USDT and a USDC bridge, are refused', () => {
    const calls = callsOf(built('sonic', 'base').tx.data as Hex);
    expect(refusal(assess(subject({ ...txOf(built('sonic', 'base')), data: routeOf([...calls, ...calls]) }, 146)))).toEqual(NOT_A_BRIDGE);
  });

  it('only to the user’s own wallet: another signer’s route, or the fixtures’ bridges signed by another address, are refused', () => {
    for (const [from, to] of DIRECTIONS) expect(run(built(from, to), { address: OTHER }).ok, `${from} → ${to}`).toBe(false);
  });

  it('held back: a USDT route that pays out on Solana or Sui (no USDT member there) is refused', () => {
    const solana = SODAX_USDT_VAULT_MEMBERS.length;
    expect(solana).toBe(2);
    const calls = callsOf(built('sonic', 'base').tx.data as Hex);
    // The withdrawal names Solana's USDC hub asset: no member of the USDT vault.
    const w = argsOf(calls[3]!);
    calls[3] = { ...calls[3]!, data: encodeFunctionData({ abi: CALLS, functionName: 'withdraw', args: ['0xC3f020057510ffE10Ceb882e1B48238b43d78a5e', w[1] as bigint] }) };
    expect(assess(subject({ ...txOf(built('sonic', 'base')), data: routeOf(calls) }, 146)).ok).toBe(false);
  });

  it('the crossings (a bridge from one vault’s token to the other’s) are refused', () => {
    for (const c of USDT_BRIDGES.crossings as Built[]) expect(run(c, { demo: ALL }).ok, c.name).toBe(false);
  });

  it('bridge-only: a swap that pays out Arbitrum’s USDT, or spends Base’s, is refused; the same swaps in USDC are read', () => {
    const assessSwap = (tx: { to: Hex; value: string; data: Hex }) => assessMainnetDemo(evmSubject(tx, 8453), SWAP_NOW, fixedMainnetDemoPrices(), { wallets: SWAP_WALLETS }, undefined, undefined, ON);
    const toArbitrum = (outputToken: Hex) => baseSwapWith(named('Base ETH → Arbitrum USDC'), (i) => ({ ...i, dstChain: 23n, dstAddress: EVM_USER.toLowerCase() as Hex, outputToken }));
    expect(assessSwap(toArbitrum(ARB_USDC_HUB)).ok).toBe(true);
    expect(refusal(assessSwap(toArbitrum(ARB_USDT_HUB)))).toEqual(NOT_A_BRIDGE);
    const fromUsdc = named('Base USDC → Arbitrum ETH');
    expect(assessSwap(fromUsdc.tx as never).ok).toBe(true);
    expect(refusal(assessSwap(spendingBaseUsdt(fromUsdc)))).toEqual(NOT_A_BRIDGE);
  });
});

describe('a USDT bridge needs both ends’ USDT listed and cleared, each direction on its own', () => {
  it.each(DIRECTIONS)('%s → %s: refused while either end’s row (or Sonic’s) still awaits, even when the config lists it', (from, to) => {
    const b = built(from, to);
    expect(run(b, { demo: ALL }).ok, 'all cleared').toBe(true);
    for (const still of [146, 8453, 42161]) {
      awaitingUsdtOn(still);
      const r = run(b, { demo: ALL });
      // Sonic's row counts for every USDT bridge (its vault's own member); another network's only as an end.
      const involved = still === 146 || still === CHAIN_IDS[from] || still === CHAIN_IDS[to];
      expect(r.ok, `${b.name}, ${still} awaiting`).toBe(!involved);
      if (involved) expect(refusal(r), `${b.name}, ${still} awaiting`).toEqual(unknownCall('a bridge of an asset other than USDC'));
    }
  });

  it.each(DIRECTIONS)('%s → %s: refused when either end’s USDT is cleared but not listed', (from, to) => {
    for (const unlisted of [8453, 42161]) {
      const demo = mainnetDemoWithSonic(mainnetDemoSonicListing({}), { [unlisted]: { [USDT_ROWS[unlisted]!]: {} } });
      const r = run(built(from, to), { demo });
      const involved = [CHAIN_IDS[from], CHAIN_IDS[to]].includes(unlisted);
      expect(r.ok, `${from} → ${to}, ${unlisted} unlisted`).toBe(!involved);
      if (involved && CHAIN_IDS[from] === unlisted) expect(refusal(r)).toEqual(unpriced(USDT_ROWS[unlisted]!));
    }
    // Sonic's USDT not listed (its row awaiting when the config was built): every direction refused.
    const noSonic = mainnetDemoWithSonic(mainnetDemoSonicListing({ [SONIC_USDT]: {} }), {});
    expect(run(built(from, to), { demo: noSonic }).ok).toBe(false);
  });

  it('the build’s own Sonic config, made with a row still awaiting: nothing about that end is listed', () => {
    awaitingUsdtOn(8453);
    const demo = mainnetDemoWithSonic(mainnetDemoSonicListing(state.awaiting.evm[146]), state.awaiting.evm);
    expect(demo.evm[8453]).toBe(MAINNET_DEMO.evm[8453]);
    expect(run(built('sonic', 'arbitrum'), { demo }).ok).toBe(true);
    for (const [from, to] of DIRECTIONS.filter(([f, t]) => f === 'base' || t === 'base')) expect(run(built(from, to), { demo }).ok, `${from} → ${to}`).toBe(false);
  });
});

describe('the approvals before a USDT bridge', () => {
  it('on Sonic: Sonic’s USDT to the signer’s own router wallet, exact and counted in full; 0 allowed', () => {
    const fee = GAS.gas * GAS.maxFee;
    expect(assess(subject(approve(SONIC_USDT, ROUTER_WALLET, 5_000_000n), 146))).toMatchObject({
      ok: true,
      usdMicros: usdOf(fee, S) + 5_250_000n,
      movements: [
        { what: 'fee', symbol: 'S', amount: fee, usdMicros: usdOf(fee, S) },
        { what: 'approval', symbol: 'USDT', amount: 5_000_000n, usdMicros: 5_250_000n },
      ],
    });
    expect(assess(subject(approve(SONIC_USDT, ROUTER_WALLET, 0n), 146))).toMatchObject({ ok: true, usdMicros: usdOf(fee, S) });
    // At the cap with its fee; one micro more is over.
    const left = CAP - 9_450_000n;
    expect(assess(subject(approve(SONIC_USDT, ROUTER_WALLET, 9_000_000n), 146, feeWorth(left, S)))).toMatchObject({ ok: true, usdMicros: CAP });
    expect(assess(subject(approve(SONIC_USDT, ROUTER_WALLET, 9_000_000n), 146, feeWorth(left + 1n, S)))).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
  });

  it('on Sonic: unlimited is over the cap; another spender, S beside it, another token, or USDT still awaiting are refused', () => {
    expect(assess(subject(approve(SONIC_USDT, ROUTER_WALLET, maxUint256), 146))).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
    for (const spender of [sodaxSonicRouterWallet(OTHER), USDT_BRIDGES.hubWallets.base, '0xbDf1F453FCB61424011BBDDCB96cFDB30f3Fe876', ROUTER, OTHER]) {
      expect(refusal(assess(subject(approve(SONIC_USDT, spender, 1_000_000n), 146))), spender).toEqual(unknownCall('an approval to another spender'));
    }
    expect(refusal(assess(subject(approve(SONIC_USDT, ROUTER_WALLET, 1_000_000n, 1n), 146)))[0]).toBe('mainnet_demo_unknown_call');
    // wS listed (ALL) to the router wallet: not a bridged token.
    expect(refusal(assess(subject(approve(WS, ROUTER_WALLET, 1_000_000n), 146), { demo: ALL }))).toEqual(unknownCall('a bridge of an asset other than USDC or USDT'));
    // Sonic's USDT listed by the config but its row back on the list: refused at the time of the request.
    awaitingUsdtOn(146);
    expect(refusal(assess(subject(approve(SONIC_USDT, ROUTER_WALLET, 1_000_000n), 146), { demo: ALL }))).toEqual(unknownCall('a bridge of an asset other than USDC'));
    // The intents contract stays a spender of any listed Sonic token (a swap from Sonic).
    expect(assess(subject(approve(SONIC_USDT, INTENTS, 1_000_000n), 146), { demo: ALL }).ok).toBe(true);
  });

  it('USDT approved and USDC pulled in the next request (and the reverse): each judged on its own', () => {
    expect(assess(subject(approve(SONIC_USDT, ROUTER_WALLET, 1_000_000n), 146), { demo: ALL }).ok).toBe(true);
    // USDC is not cleared in this build (its row awaits): its route and its approval are refused, USDT's are not.
    expect(assess(subject(approve(USDC, ROUTER_WALLET, 1_000_000n), 146)).ok).toBe(false);
    expect(run(built('sonic', 'base')).ok).toBe(true);
  });

  it('on Base and Arbitrum: approve(asset manager, exact amount) under the priced-token rule; unlimited over the cap', () => {
    for (const [id, token] of [
      [8453, BASE_USDT],
      [42161, ARB_USDT],
    ] as const) {
      const manager = MAINNET_DEMO.evm[id]!.sodaxAssetManager!;
      expect(assess(subject(approve(token, manager, 1_000_000n), id))).toMatchObject({ ok: true, movements: [{ what: 'fee' }, { what: 'approval', symbol: 'USDT', amount: 1_000_000n, usdMicros: 1_050_000n }] });
      expect(assess(subject(approve(token, manager, maxUint256), id))).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
      // The token on a network that doesn't list it: Base's USDT on Arbitrum, and the reverse.
      const other = id === 8453 ? ARB_USDT : BASE_USDT;
      expect(refusal(assess(subject(approve(other, manager, 1_000_000n), id)))).toEqual(unpriced(other));
    }
  });

  it('typed data for Sonic’s USDT (a permit, a transfer or receive by signature) is refused on 146', () => {
    for (const primaryType of ['Permit', 'TransferWithAuthorization', 'ReceiveWithAuthorization']) {
      const typed: ApprovalSubject = {
        kind: 'eip712',
        chain: 'evm',
        address: USER,
        context: { chainId: 146 },
        bytes: Buffer.from(
          JSON.stringify({
            domain: { name: 'Tether USD', version: '1', chainId: 146, verifyingContract: SONIC_USDT },
            types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], [primaryType]: [{ name: 'value', type: 'uint256' }] },
            primaryType,
            message: { value: '1' },
          }),
        ),
      };
      const r = assessMainnetDemo(typed, NOW, fixedMainnetDemoPrices(), { wallets: WALLETS }, undefined, undefined, ALL);
      expect(r.ok, primaryType).toBe(false);
      if (!r.ok) expect(r.reason, primaryType).toBe('mainnet_demo_unknown_call');
    }
  });
});

describe('without the Sonic switch, all of it is refused, the rows cleared or not', () => {
  it('every USDT bridge, and every USDT approval', () => {
    for (const [from, to] of DIRECTIONS) {
      const r = run(built(from, to), { demo: MAINNET_DEMO });
      if (from === 'sonic') expect(refusal(r)).toEqual(['mainnet_not_allowed', MAINNET_DEMO_RULE]);
      else expect(refusal(r)).toEqual(unpriced(USDT_ROWS[CHAIN_IDS[from]!]!));
    }
    expect(refusal(assess(subject(approve(SONIC_USDT, ROUTER_WALLET, 1n), 146), { demo: MAINNET_DEMO }))[0]).toBe('mainnet_not_allowed');
    for (const id of [8453, 42161]) expect(refusal(assess(subject(approve(USDT_ROWS[id]!, OTHER, 1n), id), { demo: MAINNET_DEMO }))).toEqual(unpriced(USDT_ROWS[id]!));
  });
});
