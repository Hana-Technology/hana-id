// USDT in the staff mainnet demo, built and off: Base's and Arbitrum's USDT as the bridge's other ends (MAINNET_DEMO_SPOKE_USDT),
// the USDT bridge to and from Sonic and directly between Base and Arbitrum, and the approvals before it. The three USDT
// rows (Sonic's, Base's, Arbitrum's) were listed by the Tech Lead's check of 2026-12-22; while any of them awaits, none
// of it reaches a user (test/mainnet-demo-sonic-bridge.test.ts and known-tokens.test.ts pin that). Here the token list
// is mocked: the lists as before that check (the six rows awaiting), then the three USDT rows taken off the awaiting
// list and listed, the rest held, and a test may put any of the three back to see that each end counts on its own.
import { type Hex, decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, maxUint256, parseAbi, parseAbiParameters, serializeTransaction } from 'viem';
import { readFileSync } from 'node:fs';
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
import { SODAX_USDT_VAULT_HUB_MEMBER, SODAX_USDT_VAULT_MEMBERS } from '../src/sodax-networks.ts';
import { SODAX_SONIC, SODAX_SONIC_TOKENS, sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';
import USDT_BRIDGES from './fixtures/sodax-usdt-bridges.json' with { type: 'json' };
import PAYOUTS from './fixtures/sodax-sonic-payouts.json' with { type: 'json' };
import { asListed, withListed } from './reviewed-rows.ts';
import { from0xHex } from '../src/bytes.ts';
import { checksumAddress } from '../src/decode/hex.ts';
import { type Captured, EVM_USER, NOW as SWAP_NOW, SDK_FIXTURES, WALLETS as SWAP_WALLETS, baseSwapWith, evmSubject } from './sodax-subjects.ts';

const BASE_USDT = '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2';
const ARB_USDT = '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9';
const SONIC_USDT = '0x6047828dc181963ba44974801FF68e538dA5eaF9';
const USDT_ROWS: Readonly<Record<number, string>> = { 146: SONIC_USDT, 8453: BASE_USDT, 42161: ARB_USDT };

const state = vi.hoisted(() => ({
  original: {} as Record<number, Record<string, unknown>>,
  awaiting: { evm: {} as Record<number, Record<string, unknown>> },
  listedOriginal: {} as Record<number, Record<string, unknown>>,
  listed: { evm: {} } as { evm: Record<number, Record<string, unknown>> },
}));
// The lists as they were before the Tech Lead's check of 2026-12-22 (reviewed-rows.ts heldKnownTokens: the six rows
// awaiting again), so the tests below move the USDT rows themselves and keep testing the rule.
vi.mock('../src/known-tokens.ts', async (importOriginal) => {
  const original = (await import('./reviewed-rows.ts')).heldKnownTokens(await importOriginal<typeof import('../src/known-tokens.ts')>());
  state.original = original.KNOWN_TOKENS_AWAITING_TECH_LEAD.evm as Record<number, Record<string, unknown>>;
  state.listedOriginal = original.KNOWN_TOKENS.evm as Record<number, Record<string, unknown>>;
  state.listed = { ...original.KNOWN_TOKENS, evm: {} };
  usdtRowsAwaitingOn([]);
  return { ...original, KNOWN_TOKENS_AWAITING_TECH_LEAD: state.awaiting, KNOWN_TOKENS: state.listed };
});
/** The three USDT rows, by chain (literal here: the mock runs before this file's constants exist). */
function usdtRowsByChain(): Record<number, string> {
  return { 146: '0x6047828dc181963ba44974801FF68e538dA5eaF9', 8453: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', 42161: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9' };
}
/** The held awaiting rows with the three USDT rows off, but for those on chains `still` (the mock's list, read per request). */
function withUsdtAwaiting(still: readonly number[]): Record<number, Record<string, unknown>> {
  const rows = usdtRowsByChain();
  const out: Record<number, Record<string, unknown>> = {};
  for (const [id, r] of Object.entries(state.original)) {
    out[Number(id)] = { ...r };
    if (!still.includes(Number(id))) delete out[Number(id)]![rows[Number(id)]!];
  }
  return out;
}
/** The held KNOWN_TOKENS rows with the USDT rows off the awaiting list moved on (as the reviewed change lists them). */
function withUsdtListed(still: readonly number[]): Record<number, Record<string, unknown>> {
  const out: Record<number, Record<string, unknown>> = Object.fromEntries(Object.entries(state.listedOriginal).map(([id, r]) => [Number(id), { ...r }]));
  for (const [id, address] of Object.entries(usdtRowsByChain())) {
    if (still.includes(Number(id))) continue;
    const { owed: _owed, ...row } = state.original[Number(id)]![address] as { readonly owed: string };
    out[Number(id)] = { ...(out[Number(id)] ?? {}), [address]: row };
  }
  return out;
}
function usdtRowsAwaitingOn(still: readonly number[]): void {
  state.awaiting.evm = withUsdtAwaiting(still);
  state.listed.evm = withUsdtListed(still);
}
const awaitingUsdtOn = (...chains: number[]) => usdtRowsAwaitingOn(chains);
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
const ALL = mainnetDemoWithSonic(mainnetDemoSonicListing({}, asListed(state.original[146])), {}, withListed(state.listedOriginal as never, state.original));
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

// ---- swaps from Sonic (the SDK's built ones, fixtures/sodax-sonic-sdk-built.json) ----
const SONIC_SWAPS = JSON.parse(readFileSync(new URL('./fixtures/sodax-sonic-sdk-built.json', import.meta.url), 'utf8')) as { nowSeconds: string; swaps: { name: string; tx: { to: string; value: string; data: string } }[] };
const SONIC_INTENT = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
]);
type SonicIntent = { inputAmount: bigint; outputToken: Hex; dstChain: bigint; dstAddress: Hex } & Record<string, unknown>;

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

  it('MAINNET_DEMO never lists them; the Sonic config adds both only once all three USDT rows are cleared', () => {
    for (const id of [8453, 42161]) expect(Object.keys(MAINNET_DEMO.evm[id]!.tokens).some((a) => a === USDT_ROWS[id])).toBe(false);
    expect(Object.hasOwn(ON.evm[8453]!.tokens, BASE_USDT) && Object.hasOwn(ON.evm[42161]!.tokens, ARB_USDT)).toBe(true);
    expect(Object.keys(ON.hub!.tokens)).toEqual([SONIC_USDT]);
    // Any one of the three still awaiting (any letter case): neither chain gains USDT, each is MAINNET_DEMO's own.
    for (const still of [146, 8453, 42161]) {
      const demo = mainnetDemoWithSonic(mainnetDemoSonicListing({}, asListed(state.original[146])), { [still]: { [USDT_ROWS[still]!.toLowerCase()]: {} } }, withListed(state.listedOriginal as never, state.original));
      expect(demo.evm[8453], String(still)).toBe(MAINNET_DEMO.evm[8453]);
      expect(demo.evm[42161], String(still)).toBe(MAINNET_DEMO.evm[42161]);
    }
    expect(Object.keys(ALL.evm[42161]!.tokens)).toEqual([...Object.keys(MAINNET_DEMO.evm[42161]!.tokens), ARB_USDT]);
    expect(Object.isFrozen(ALL.evm[42161]) && Object.isFrozen(ALL.evm[42161]!.tokens)).toBe(true);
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

/** `ALL` without `chainId`'s USDT in its tokens (its row cleared, but the config doesn't list it). */
function withoutUsdtOn(chainId: number): MainnetDemoConfig {
  const chain = ALL.evm[chainId]!;
  const tokens = Object.fromEntries(Object.entries(chain.tokens).filter(([a]) => a !== USDT_ROWS[chainId]));
  const evm = { ...ALL.evm, [chainId]: { ...chain, tokens } };
  return { ...ALL, evm, ...(chainId === 146 ? { hub: { ...ALL.hub!, tokens } } : {}) } as MainnetDemoConfig;
}
/** A plain deposit (no hub calls) of 1 unit-million of `token` on `chainId` to the user's own hub wallet there. */
const plainDeposit = (chainId: number, token: string): Tx => ({
  to: MAINNET_DEMO.evm[chainId]!.sodaxAssetManager as Hex,
  value: 0n,
  data: encodeFunctionData({ abi: SPOKE, functionName: 'transfer', args: [token as Hex, (chainId === 8453 ? USDT_BRIDGES.hubWallets.base : USDT_BRIDGES.hubWallets.arbitrum) as Hex, 1_000_000n, '0x'] }),
});
const transfer = (token: string, to: string, amount: bigint): Tx => ({ to: token as Hex, value: 0n, data: encodeFunctionData({ abi: parseAbi(['function transfer(address to, uint256 amount)']), functionName: 'transfer', args: [to as Hex, amount] }) });

describe('every USDT waits for all three USDT rows, at the time of the request, whatever the config lists', () => {
  it.each(DIRECTIONS)('%s → %s: refused while any one of the three rows awaits, even when the config lists every USDT', (from, to) => {
    const b = built(from, to);
    expect(run(b, { demo: ALL }).ok, 'all cleared').toBe(true);
    for (const still of [146, 8453, 42161]) {
      awaitingUsdtOn(still);
      expect(refusal(run(b, { demo: ALL })), `${b.name}, ${still} awaiting`).toEqual(unknownCall('a bridge of an asset other than USDC'));
    }
  });

  it.each(DIRECTIONS)('%s → %s: refused when an end’s USDT (or Sonic’s) is cleared but not listed', (from, to) => {
    for (const unlisted of [146, 8453, 42161]) {
      const r = run(built(from, to), { demo: withoutUsdtOn(unlisted) });
      const involved = unlisted === 146 || [CHAIN_IDS[from], CHAIN_IDS[to]].includes(unlisted);
      expect(r.ok, `${from} → ${to}, ${unlisted} unlisted`).toBe(!involved);
      if (from !== 'sonic' && CHAIN_IDS[from] === unlisted) expect(refusal(r)).toEqual(unpriced(USDT_ROWS[unlisted]!));
    }
  });

  it.each([146, 8453, 42161])('only the row on %s cleared: no spoke USDT listed, and every send, approval and deposit of any USDT refused', (cleared) => {
    awaitingUsdtOn(...[146, 8453, 42161].filter((id) => id !== cleared));
    const demo = mainnetDemoWithSonic(mainnetDemoSonicListing(state.awaiting.evm[146]), state.awaiting.evm);
    expect(demo.evm[8453]).toBe(MAINNET_DEMO.evm[8453]);
    expect(demo.evm[42161]).toBe(MAINNET_DEMO.evm[42161]);
    for (const d of [demo, ALL]) {
      for (const id of [146, 8453, 42161]) {
        const token = USDT_ROWS[id]!;
        for (const tx of [transfer(token, USER, 1_000_000n), approve(token, OTHER, 1_000_000n), approve(token, id === 146 ? INTENTS : MAINNET_DEMO.evm[id]!.sodaxAssetManager!, 1_000_000n)]) {
          expect(refusal(assess(subject(tx, id), { demo: d })), `${id} ${cleared}`).toEqual(unpriced(token));
        }
      }
      expect(refusal(assess(subject(approve(SONIC_USDT, ROUTER_WALLET, 1_000_000n), 146), { demo: d }))).toEqual(unpriced(SONIC_USDT));
      for (const id of [8453, 42161]) expect(assess(subject(plainDeposit(id, USDT_ROWS[id]!), id), { demo: d }).ok).toBe(false);
      for (const [from, to] of DIRECTIONS) expect(run(built(from, to), { demo: d }).ok, `${from} → ${to}`).toBe(false);
    }
  });

  it('with every row awaiting and a config listing all three: a plain deposit, a send, approvals to a stranger and to the intents contract, all refused', () => {
    awaitingUsdtOn(146, 8453, 42161);
    expect(assess(subject(plainDeposit(8453, BASE_USDT), 8453), { demo: ALL }).ok).toBe(false);
    expect(refusal(assess(subject(transfer(BASE_USDT, OTHER, 1_000_000n), 8453), { demo: ALL }))).toEqual(unpriced(BASE_USDT));
    expect(refusal(assess(subject(approve(BASE_USDT, OTHER, 1_000_000n), 8453), { demo: ALL }))).toEqual(unpriced(BASE_USDT));
    expect(refusal(assess(subject(approve(SONIC_USDT, INTENTS, 1_000_000n), 146), { demo: ALL }))).toEqual(unpriced(SONIC_USDT));
    expect(refusal(assess(subject(approve(ARB_USDT, OTHER, 0n), 42161), { demo: ALL }))).toEqual(unpriced(ARB_USDT));
  });
});

describe('Sonic’s USDT as a swap’s input or payout also waits for all three rows', () => {
  const PAYOUT = (PAYOUTS.evm as unknown as { name: string; tx: { to: string; value: string; data: string } }[]).find((c) => c.name === 'Base ETH → Sonic USDT')!;
  const payout = () => assessMainnetDemo(subject({ to: PAYOUT.tx.to as Hex, value: BigInt(PAYOUT.tx.value), data: PAYOUT.tx.data as Hex }, 8453), Number(PAYOUTS.nowSeconds.evm) * 1000, fixedMainnetDemoPrices(), { wallets: WALLETS }, undefined, undefined, ALL);
  /** Sonic's built USDT → Solana swap, 1 USDT in, paying out Base's USDC to the user instead. */
  const spend = (): Tx => {
    const usdt = SONIC_SWAPS.swaps.find((x) => x.name === 'Sonic USDT → Solana SOL')!;
    const base = decodeFunctionData({ abi: SONIC_INTENT, data: SONIC_SWAPS.swaps.find((x) => x.name === 'Sonic S → Base USDC')!.tx.data as Hex }).args[0] as SonicIntent;
    const i = decodeFunctionData({ abi: SONIC_INTENT, data: usdt.tx.data as Hex }).args[0] as SonicIntent;
    const intent = { ...i, inputAmount: 1_000_000n, minOutputAmount: 1n, dstChain: base.dstChain, dstAddress: base.dstAddress, outputToken: base.outputToken };
    return { to: usdt.tx.to as Hex, value: 0n, data: encodeFunctionData({ abi: SONIC_INTENT, functionName: 'createIntent', args: [intent as never] }) };
  };
  const swapFromSonic = () => assessMainnetDemo(subject(spend(), 146), Number(SONIC_SWAPS.nowSeconds) * 1000, fixedMainnetDemoPrices(), { wallets: WALLETS }, undefined, undefined, ALL);

  it('all three cleared: a payout of Sonic’s USDT and a swap spending it are read', () => {
    expect(refusal(payout())).toEqual(['ok']);
    expect(refusal(swapFromSonic())).toEqual(['ok']);
  });

  it.each([146, 8453, 42161])('the row on %s back on the list: both refused, no price, whatever the config lists', (still) => {
    awaitingUsdtOn(still);
    expect(refusal(payout())).toEqual(unpriced(SONIC_USDT));
    expect(refusal(swapFromSonic())).toEqual(unpriced(SONIC_USDT));
  });

  it('a hand-built config whose 146 tokens are copies of the `hub` member’s: the spent token is still found by its address', () => {
    const chain = ALL.evm[146]!;
    const tokens = Object.fromEntries(Object.entries(chain.tokens).map(([a, t]) => [a, { ...t }]));
    const split = { ...ALL, evm: { ...ALL.evm, 146: { ...chain, tokens } } } as MainnetDemoConfig;
    expect(split.evm[146]!.tokens[SONIC_USDT]).not.toBe(split.hub!.tokens[SONIC_USDT]);
    const swap = () => assessMainnetDemo(subject(spend(), 146), Number(SONIC_SWAPS.nowSeconds) * 1000, fixedMainnetDemoPrices(), { wallets: WALLETS }, undefined, undefined, split);
    expect(refusal(swap()), 'all cleared').toEqual(['ok']);
    awaitingUsdtOn(146);
    expect(refusal(swap()), 'Sonic’s row awaiting').toEqual(unpriced(SONIC_USDT));
  });

  it('a hand-built config whose 146 tokens omit Sonic’s USDT while its `hub` member lists it: still refused while the row awaits', () => {
    const chain = ALL.evm[146]!;
    const tokens = Object.fromEntries(Object.entries(chain.tokens).filter(([a]) => a.toLowerCase() !== SONIC_USDT.toLowerCase()));
    const omitted = { ...ALL, evm: { ...ALL.evm, 146: { ...chain, tokens } } } as MainnetDemoConfig;
    expect(Object.keys(omitted.evm[146]!.tokens).some((a) => a.toLowerCase() === SONIC_USDT.toLowerCase())).toBe(false);
    expect(Object.keys(omitted.hub!.tokens).some((a) => a.toLowerCase() === SONIC_USDT.toLowerCase())).toBe(true);
    const swap = () => assessMainnetDemo(subject(spend(), 146), Number(SONIC_SWAPS.nowSeconds) * 1000, fixedMainnetDemoPrices(), { wallets: WALLETS }, undefined, undefined, omitted);
    awaitingUsdtOn(146);
    expect(refusal(swap()), 'Sonic’s row awaiting').toEqual(unpriced(SONIC_USDT));
  });
});

describe('a plain deposit of a bridge-only USDT (no hub calls: it would stay in the hub wallet)', () => {
  it('refused with only Base’s row cleared, and with all three cleared; USDC and ETH plain deposits as today', () => {
    awaitingUsdtOn(146, 42161);
    expect(refusal(assess(subject(plainDeposit(8453, BASE_USDT), 8453), { demo: ALL }))).toEqual(NOT_A_BRIDGE);
    awaitingUsdtOn();
    for (const [id, token] of [
      [8453, BASE_USDT],
      [42161, ARB_USDT],
    ] as const) {
      expect(refusal(assess(subject(plainDeposit(id, token), id))), String(id)).toEqual(NOT_A_BRIDGE);
    }
    const usdc = assess(subject(plainDeposit(8453, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'), 8453));
    expect(usdc).toMatchObject({ ok: true, movements: [{ what: 'fee' }, { what: 'deposit', symbol: 'USDC', amount: 1_000_000n }] });
    const eth: Tx = { ...plainDeposit(8453, '0x0000000000000000000000000000000000000000'), value: 1_000_000n };
    expect(assess(subject(eth, 8453))).toMatchObject({ ok: true, movements: [{ what: 'fee' }, { what: 'deposit', symbol: 'ETH', amount: 1_000_000n }] });
  });
});

describe('a swap from Sonic (the intents contract) never pays out Base’s or Arbitrum’s USDT', () => {
  it('Sonic S → Base USDC is read; the same swap paying out Base’s or Arbitrum’s USDT is refused', () => {
    const swap = (change: (i: SonicIntent) => SonicIntent): Tx => {
      const s = SONIC_SWAPS.swaps.find((x) => x.name === 'Sonic S → Base USDC')!;
      // 1 S in, so the swap is under the cap whatever it pays out.
      const intent = change({ ...(decodeFunctionData({ abi: SONIC_INTENT, data: s.tx.data as Hex }).args[0] as SonicIntent), inputAmount: 10n ** 18n });
      return { to: s.tx.to as Hex, value: intent.inputAmount, data: encodeFunctionData({ abi: SONIC_INTENT, functionName: 'createIntent', args: [intent as never] }) };
    };
    const at = Number(SONIC_SWAPS.nowSeconds) * 1000;
    // S's price live: an S swap is refused while S is on the fixed table (mainnet-demo-sonic-fixed-s.test.ts).
    const fixed = fixedMainnetDemoPrices();
    const sLive = { ...fixed, assets: { ...fixed.assets, S: { ...fixed.assets.S, source: 'live' as const } } };
    const onSonic = (tx: Tx) => assessMainnetDemo(subject(tx, 146), at, sLive, { wallets: WALLETS }, undefined, undefined, ON);
    expect(refusal(onSonic(swap((i) => i)))).toEqual(['ok']);
    expect(refusal(onSonic(swap((i) => ({ ...i, outputToken: BASE_USDT_HUB }))))).toEqual(NOT_A_BRIDGE);
    const arb = decodeFunctionData({ abi: SONIC_INTENT, data: SONIC_SWAPS.swaps.find((x) => x.name === 'Sonic USDC → Arbitrum ETH')!.tx.data as Hex }).args[0] as SonicIntent;
    expect(refusal(onSonic(swap((i) => ({ ...i, dstChain: arb.dstChain, dstAddress: arb.dstAddress, outputToken: ARB_USDT_HUB }))))).toEqual(NOT_A_BRIDGE);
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
    // Sonic's USDT listed by the config but a USDT row back on the list: no price at the time of the request.
    for (const still of [146, 8453, 42161]) {
      awaitingUsdtOn(still);
      expect(refusal(assess(subject(approve(SONIC_USDT, ROUTER_WALLET, 1_000_000n), 146), { demo: ALL })), String(still)).toEqual(unpriced(SONIC_USDT));
    }
    awaitingUsdtOn();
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

describe('cleared means listed: off the awaiting list AND on KNOWN_TOKENS as USDT, 6 decimals, at the exact address', () => {
  /** Sets `id`'s USDT row on KNOWN_TOKENS, at `address` (undefined: not listed, as a deletion leaves it); none of the three awaits. */
  const listUsdt = (id: number, row: object | undefined, address = USDT_ROWS[id]!): void => {
    const { [USDT_ROWS[id]!]: _was, ...others } = state.listed.evm[id] ?? {};
    state.listed.evm = { ...state.listed.evm, [id]: row === undefined ? others : { ...others, [address]: row } };
  };
  const reviewedRow = (id: number) => asListed({ row: state.original[id]![USDT_ROWS[id]!] }).row!;
  /** No spoke USDT in the config, and every USDT send, router-wallet approval and bridge refused (`ALL` lists them all). */
  const allRefused = (why: string): void => {
    const demo = mainnetDemoWithSonic();
    expect(demo.evm[8453], why).toBe(MAINNET_DEMO.evm[8453]);
    expect(demo.evm[42161], why).toBe(MAINNET_DEMO.evm[42161]);
    for (const id of [146, 8453, 42161]) expect(refusal(assess(subject(transfer(USDT_ROWS[id]!, OTHER, 1_000_000n), id), { demo: ALL })), `${why}: ${id}`).toEqual(unpriced(USDT_ROWS[id]!));
    expect(refusal(assess(subject(approve(SONIC_USDT, ROUTER_WALLET, 1_000_000n), 146), { demo: ALL })), why).toEqual(unpriced(SONIC_USDT));
    for (const [from, to] of DIRECTIONS) expect(run(built(from, to), { demo: ALL }).ok, `${why}: ${from} → ${to}`).toBe(false);
  };

  it('all three moved onto KNOWN_TOKENS: cleared, so the config lists both spoke USDT and every direction reads', () => {
    const demo = mainnetDemoWithSonic();
    expect(Object.hasOwn(demo.evm[8453]!.tokens, BASE_USDT) && Object.hasOwn(demo.evm[42161]!.tokens, ARB_USDT)).toBe(true);
    expect(Object.keys(mainnetDemoSonicListing().tokens)).toEqual([SONIC_USDT]);
    for (const [from, to] of DIRECTIONS) expect(run(built(from, to), { demo: ALL }).ok, `${from} → ${to}`).toBe(true);
    // The same by argument: all three deleted (off both lists), nothing; moved, both spoke USDT.
    expect(mainnetDemoWithSonic(mainnetDemoSonicListing({}, {}), {}, {}).evm[8453]).toBe(MAINNET_DEMO.evm[8453]);
    expect(Object.hasOwn(mainnetDemoWithSonic(mainnetDemoSonicListing({}, {}), {}, withListed({}, state.original)).evm[8453]!.tokens, BASE_USDT)).toBe(true);
  });

  it('every address the cleared check looks up is EIP-55, as KNOWN_TOKENS keys are: it matches a listed row exactly', () => {
    const keys = [...Object.keys(SODAX_SONIC_TOKENS.tokens), ...Object.values(MAINNET_DEMO_SPOKE_USDT).flatMap((t) => Object.keys(t)), SODAX_USDT_VAULT_HUB_MEMBER.hubAsset];
    expect(keys.length).toBe(7);
    for (const a of keys) expect(checksumAddress(from0xHex(a)), a).toBe(a);
  });

  it.each([146, 8453, 42161])('the row on %s deleted without being listed: refused, as while it awaited', (id) => {
    listUsdt(id, undefined);
    allRefused(`${id} deleted`);
    if (id === 146) expect(mainnetDemoSonicListing().tokens).toEqual({});
  });

  it.each([
    [8453, 42161],
    [42161, 8453],
    [146, 8453],
    [8453, 146],
  ])('the row on %s listed under chain %s only (same address and row): refused, a listing counts on its own chain', (id, under) => {
    const row = reviewedRow(id);
    listUsdt(id, undefined);
    state.listed.evm = { ...state.listed.evm, [under]: { ...(state.listed.evm[under] ?? {}), [USDT_ROWS[id]!]: row } };
    allRefused(`${id} listed under ${under}`);
  });

  it.each([146, 8453, 42161])('the row on %s listed, but not as USDT with 6 decimals at the exact address: refused', (id) => {
    const row = reviewedRow(id);
    const address = USDT_ROWS[id]!;
    const other = `${address.slice(0, -1)}${address.endsWith('0') ? '1' : '0'}`;
    for (const [why, r, at] of [
      ['18 decimals', { ...row, decimals: 18 }, address],
      ['5 decimals', { ...row, decimals: 5 }, address],
      ['another symbol', { ...row, symbol: 'USDC' }, address],
      ['a collectible', { ...row, kind: 'collectible' }, address],
      ['another address', row, other],
      ['the address in lower case, not as the demo names it', row, address.toLowerCase()],
    ] as const) {
      listUsdt(id, r, at);
      allRefused(`${id}: ${why}`);
    }
  });
});
