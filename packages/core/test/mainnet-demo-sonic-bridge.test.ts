// The USDC bridge to and from Sonic (146) in the staff mainnet demo, built and off behind the one Sonic switch: a
// `route` on Sodax's wallet router read by the bridge-from-Sonic reader (sodax-sonic-bridge.ts), the approval to the
// user's own router wallet, and the bridges to Sonic from Base and Arbitrum (the deposit reader's Sonic shape). Here:
// - without the Sonic config all of it is refused (146 is any other mainnet; a payout on Sonic a chain not listed);
// - with it: each direction read as a bridge, valued as the USDC amount plus the fee at its most, and capped to the
//   micro; the approval rule's second spender (the signer's own router wallet, Sonic's USDC only, exact amounts counted
//   in full); one move per request; the Solana and Sui legs held back; USDT never bridged;
// - the readers bind the recipient only with `{ wallets }` (the vault's); 'shown' (the window's) only reads it.
// - Stellar's bridge to Sonic: passes with the Sonic config and Sonic's USDC cleared; refused with the held config, without
//   the switch (off, or an SDK below 0.10.0), with dust beyond Stellar's 7 decimals, or to another user's EVM wallet.
import { type Hex, decodeFunctionData, encodeFunctionData, maxUint256, parseAbi, serializeTransaction } from 'viem';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import {
  DEMO_CANT_VALUE_WORDS,
  type DemoAssessment,
  MAINNET_DEMO,
  MAINNET_DEMO_RULE,
  MAINNET_DEMO_WITH_SONIC,
  type MainnetDemoConfig,
  assessMainnetDemo,
  fixedMainnetDemoPrices,
  mainnetDemoConfig,
  mainnetDemoSonicListing,
  mainnetDemoSonicOn,
  mainnetDemoWithSonic,
  sonicPreviewTarget,
  usdOf,
} from '../src/mainnet-demo.ts';
import { SODAX_SONIC, sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';
import BRIDGES from './fixtures/sodax-sonic-bridges.json' with { type: 'json' };
import USDT_BRIDGES from './fixtures/sodax-usdt-bridges.json' with { type: 'json' };
import { type DecodedApproval, decodeApprovalRequest } from '../src/decode/request.ts';
import type { DecodedEvmTx } from '../src/decode/evm.ts';
import { SODAX_USDT_VAULT_MEMBERS } from '../src/sodax-networks.ts';
import { readSodaxSonicBridge } from '../src/sodax-sonic-bridge.ts';
import { type Captured, NOW as STELLAR_NOW, subjectOf } from './sodax-subjects.ts';

interface BuiltBridge {
  name: string;
  amount: string;
  recipient: string;
  tx: { to: Hex; value: string; data: Hex };
}
// The lists as they were before the Tech Lead's check of 2026-12-22: the four Sonic rows and Base's and Arbitrum's USDT
// awaiting again (reviewed-rows.ts heldKnownTokens), so this file keeps testing what held rows refuse. FULL takes the
// Sonic rows as listed today.
vi.mock('../src/known-tokens.ts', async (importOriginal) => (await import('./reviewed-rows.ts')).heldKnownTokens(await importOriginal<typeof import('../src/known-tokens.ts')>()));
const SONIC_ROWS = (await vi.importActual<typeof import('../src/known-tokens.ts')>('../src/known-tokens.ts')).KNOWN_TOKENS.evm[146];
const FROM_SONIC = JSON.parse(readFileSync(new URL('./fixtures/sodax-sonic-bridge-sdk-built.json', import.meta.url), 'utf8')) as { user: string; bridges: BuiltBridge[] };
const USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const OTHER = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB';
const WALLETS = { evm: USER, stellar: 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57', solana: 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB', sui: '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3' } as const;
const NOW = Date.UTC(2026, 11, 21, 12);
const ROUTER = SODAX_SONIC.walletRouter as Hex;
const ROUTER_WALLET = sodaxSonicRouterWallet(USER) as Hex;
const USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894' as Hex;
const USDT = '0x6047828dc181963ba44974801FF68e538dA5eaF9' as Hex;
const WS = '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38' as Hex;
const WETH = '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b' as Hex;
const INTENTS = SODAX_SONIC.intents as Hex;
const BASE_USDC_ADDRESS = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as Hex;
/** Base's USDT (Tether's token on Base). */
const BASE_USDT_ADDRESS = '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2' as Hex;
/** The Sonic config once the Tech Lead has reviewed Sonic's four tokens (none awaiting). */
const FULL = mainnetDemoWithSonic(mainnetDemoSonicListing({}, SONIC_ROWS));
const CAP = MAINNET_DEMO.txCapUsdMicros;
const S = FULL.evm[146]!.native;
const ETH = MAINNET_DEMO.evm[8453]!.native;
const SONIC_USDC = FULL.evm[146]!.tokens[USDC]!;
const BASE_USDC = MAINNET_DEMO.evm[8453]!.tokens[BASE_USDC_ADDRESS]!;

// ---- transactions ----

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
/** A gas limit and fee cap whose fee (gas × cap, at its most) is worth exactly `micros` of `native`, as the demo values it. */
function feeWorth(micros: bigint, native: { decimals: number; priceUsdMicros: bigint }): Gas {
  for (let gas = 300_000n; gas < 310_000n; gas++) {
    const base = (micros * 10n ** BigInt(native.decimals)) / (native.priceUsdMicros * gas);
    for (const maxFee of [base, base + 1n]) if (usdOf(gas * maxFee, native) === micros) return { gas, maxFee };
  }
  throw new Error(`no fee worth ${micros}`);
}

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
const fromSonic = (to: string): BuiltBridge => {
  const b = FROM_SONIC.bridges.find((x) => x.name === `Sonic USDC → ${to} USDC`);
  if (!b) throw new Error(`no fixture to ${to}`);
  return b;
};
const txOf = (b: BuiltBridge): Tx => ({ to: b.tx.to, value: BigInt(b.tx.value), data: b.tx.data });
const argsOf = (c: Call) => decodeFunctionData({ abi: CALLS, data: c.data }).args as readonly unknown[];
/** A bridge from Sonic to an EVM network (6-decimal USDC there) of `amount`, every call's amount exact. */
function routeAmount(b: BuiltBridge, amount: bigint, recipient: Hex = USER.toLowerCase() as Hex): Tx {
  const [pull, approve, deposit, withdraw, transfer] = callsOf(b.tx.data);
  const calls: Call[] = [
    { ...pull!, data: encodeFunctionData({ abi: CALLS, functionName: 'transferFrom', args: [USER, ROUTER_WALLET, amount] }) },
    { ...approve!, data: encodeFunctionData({ abi: CALLS, functionName: 'approve', args: [argsOf(approve!)[0] as Hex, amount] }) },
    { ...deposit!, data: encodeFunctionData({ abi: CALLS, functionName: 'deposit', args: [USDC, amount] }) },
    { ...withdraw!, data: encodeFunctionData({ abi: CALLS, functionName: 'withdraw', args: [argsOf(withdraw!)[0] as Hex, amount * 10n ** 12n] }) },
    { ...transfer!, data: encodeFunctionData({ abi: CALLS, functionName: 'transfer', args: [argsOf(transfer!)[0] as Hex, recipient, amount, '0x'] }) },
  ];
  return { ...txOf(b), data: routeOf(calls) };
}
const approve = (token: Hex, spender: string, amount: bigint, value = 0n): Tx => ({ to: token, value, data: encodeFunctionData({ abi: CALLS, functionName: 'approve', args: [spender as Hex, amount] }) });

interface ToSonic {
  name: string;
  chain: string;
  amount: string;
  tx: { to: Hex; value: string; data: Hex };
}
const TO_SONIC = BRIDGES.evm as unknown as ToSonic[];
const toSonic = (name: string): ToSonic => {
  const b = TO_SONIC.find((x) => x.name === name);
  if (!b) throw new Error(`no fixture ${name}`);
  return b;
};
const depositTx = (b: ToSonic): Tx => ({ to: b.tx.to, value: BigInt(b.tx.value), data: b.tx.data });
const TO_SONIC_NOW = Number(BRIDGES.nowSeconds.evm) * 1000;
const BASE_TO_SONIC = toSonic('Base USDC → Sonic USDC (1000000)');

type Recipients = Parameters<typeof assessMainnetDemo>[3];
interface Options {
  demo?: MainnetDemoConfig;
  recipients?: Recipients | null;
  now?: number;
  gas?: Gas;
  address?: string;
}
const assess = (s: ApprovalSubject, o: Options = {}): DemoAssessment =>
  assessMainnetDemo(s, o.now ?? NOW, fixedMainnetDemoPrices(), o.recipients === null ? undefined : (o.recipients ?? { wallets: WALLETS }), undefined, undefined, o.demo ?? FULL);
const onSonic = (tx: Tx, o: Options = {}) => assess(subject(tx, 146, o.gas, o.address), o);
const onBase = (tx: Tx, o: Options = {}) => assess(subject(tx, 8453, o.gas, o.address), { now: TO_SONIC_NOW, ...o });
const refusal = (a: DemoAssessment) => (a.ok ? ['ok'] : [a.reason, a.message]);
const unknownCall = (why: string) => ['mainnet_demo_unknown_call', `Journear can’t tell how much this moves (${why}), so the mainnet demo won’t sign it`];
const wrongDestination = (why: string) => ['mainnet_demo_wrong_destination', `This sends funds somewhere other than your own wallet (${why}), so the mainnet demo won’t sign it`];
const unpriced = (what: string) => ['mainnet_demo_unpriced', `Journear has no price for ${what}, so the mainnet demo won’t sign it`];
const NOT_A_BRIDGE = unknownCall('a Sodax call other than a bridge');
/** The held-back legs' line, a swap's and a bridge's alike: the demo can't value it. */
const HELD_BACK = ['mainnet_demo_unknown_call', DEMO_CANT_VALUE_WORDS];

describe('without the Sonic switch, all of it is refused', () => {
  it('a bridge from Sonic and an approval to the router wallet are any other mainnet’s requests', () => {
    for (const tx of [txOf(fromSonic('Base')), txOf(fromSonic('Stellar')), approve(USDC, ROUTER_WALLET, 1_000_000n), approve(USDC, ROUTER_WALLET, 0n)]) {
      const r = onSonic(tx, { demo: MAINNET_DEMO });
      expect(refusal(r)).toEqual(['mainnet_not_allowed', MAINNET_DEMO_RULE]);
      // MAINNET_DEMO is the default.
      expect(assessMainnetDemo(subject(tx, 146), NOW, fixedMainnetDemoPrices(), { wallets: WALLETS })).toEqual(r);
    }
  });

  it('a bridge to Sonic from Base or Arbitrum is refused', () => {
    expect(TO_SONIC.length).toBe(4);
    for (const b of TO_SONIC) expect(assess(subject(depositTx(b), b.chain === 'base' ? 8453 : 42161), { demo: MAINNET_DEMO, now: TO_SONIC_NOW }).ok, b.name).toBe(false);
  });

  it('the Sonic config of today (Sonic’s USDC still awaiting the Tech Lead) refuses both directions and the approval', () => {
    expect(MAINNET_DEMO_WITH_SONIC.evm[146]!.sodaxRouter).toBe(SODAX_SONIC.walletRouter);
    expect(refusal(onSonic(txOf(fromSonic('Base')), { demo: MAINNET_DEMO_WITH_SONIC }))[0]).toBe('mainnet_demo_unpriced');
    expect(refusal(onSonic(approve(USDC, ROUTER_WALLET, 1n), { demo: MAINNET_DEMO_WITH_SONIC }))).toEqual(unpriced(`the token ${USDC}`));
    expect(onBase(depositTx(BASE_TO_SONIC), { demo: MAINNET_DEMO_WITH_SONIC }).ok).toBe(false);
  });

  it('MAINNET_DEMO has no router; the Sonic config pins it on 146 alone', () => {
    for (const c of Object.values(MAINNET_DEMO.evm)) expect(Object.hasOwn(c, 'sodaxRouter')).toBe(false);
    expect(FULL.evm[146]!.sodaxRouter).toBe(SODAX_SONIC.walletRouter);
    expect(Object.hasOwn(FULL.evm[8453]!, 'sodaxRouter')).toBe(false);
  });
});

describe('a bridge from Sonic, with the Sonic config', () => {
  it.each([
    ['Base', USER],
    ['Arbitrum', USER],
    ['Stellar', WALLETS.stellar],
  ])('to %s: read as the bridge, valued as the USDC amount plus the fee at its most', (to, recipient) => {
    const b = fromSonic(to);
    const r = onSonic(txOf(b));
    const amount = BigInt(b.amount);
    const fee = GAS.gas * GAS.maxFee;
    expect(r).toMatchObject({ ok: true, network: { chain: 'evm', chainId: 146 }, bridge: { symbol: 'USDC', fromChain: 'Sonic', toChain: to, recipient } });
    if (!r.ok) return;
    expect(r.movements).toEqual([
      { what: 'fee', symbol: 'S', amount: fee, usdMicros: usdOf(fee, S) },
      { what: 'deposit', symbol: 'USDC', amount, usdMicros: usdOf(amount, SONIC_USDC) },
    ]);
    expect(r.usdMicros).toBe(usdOf(fee, S) + usdOf(amount, SONIC_USDC));
    expect(r.swap).toBeUndefined();
  });

  it('capped to the micro: exactly $9.99 with its fee passes; one micro more, or one unit more of USDC, is over', () => {
    const amount = 9_000_000n;
    const left = CAP - usdOf(amount, SONIC_USDC);
    expect(onSonic(routeAmount(fromSonic('Base'), amount), { gas: feeWorth(left, S) })).toMatchObject({ ok: true, usdMicros: CAP });
    expect(onSonic(routeAmount(fromSonic('Arbitrum'), amount), { gas: feeWorth(left, S) })).toMatchObject({ ok: true, usdMicros: CAP });
    expect(onSonic(routeAmount(fromSonic('Base'), amount), { gas: feeWorth(left + 1n, S) })).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap', usdMicros: CAP + 1n });
    expect(onSonic(routeAmount(fromSonic('Base'), amount + 1n), { gas: feeWorth(left, S) })).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
  });

  it('the vault’s receivers bind the recipient; the window’s ’shown’ only reads it; none refuses', () => {
    const stranger = routeAmount(fromSonic('Base'), 1_000_000n, OTHER.toLowerCase() as Hex);
    expect(refusal(onSonic(stranger))[0]).toBe('mainnet_demo_wrong_destination');
    expect(onSonic(txOf(fromSonic('Base')), { recipients: { wallets: { ...WALLETS, evm: OTHER } } }).ok).toBe(false);
    expect(onSonic(stranger, { recipients: 'shown' })).toMatchObject({ ok: true, bridge: { toChain: 'Base', recipient: OTHER } });
    expect(refusal(onSonic(txOf(fromSonic('Base')), { recipients: null }))).toEqual(unknownCall('a bridge whose recipient can’t be checked'));
    // Another signer: the router wallet the route pulls into is the fixture user's, not this signer's.
    expect(refusal(onSonic(txOf(fromSonic('Base')), { address: OTHER }))).toEqual(wrongDestination('a bridge from another wallet'));
  });

  it('one move per request: two bridges in one route, or a swap through the router, are refused', () => {
    const calls = callsOf(fromSonic('Base').tx.data);
    const base = txOf(fromSonic('Base'));
    expect(refusal(onSonic({ ...base, data: routeOf([...calls, ...calls]) }))).toEqual(NOT_A_BRIDGE);
    // A swap's calls through the router (approve the intents contract, then a call on it), alone or with the bridge's.
    const swap: Call[] = [
      { addr: USDC, value: 0n, data: encodeFunctionData({ abi: CALLS, functionName: 'approve', args: [INTENTS, 1_000_000n] }) },
      { addr: INTENTS, value: 0n, data: '0x' },
    ];
    expect(refusal(onSonic({ ...base, data: routeOf(swap) }))).toEqual(NOT_A_BRIDGE);
    expect(refusal(onSonic({ ...base, data: routeOf([...calls, ...swap]) }))).toEqual(NOT_A_BRIDGE);
    expect(refusal(onSonic({ ...base, data: routeOf([calls[0]!, ...swap, calls[3]!, calls[4]!]) }))[0]).toBe('mainnet_demo_unknown_call');
    // Any other call to the router, a plain S send to it included.
    expect(refusal(onSonic({ to: ROUTER, value: 10n ** 15n, data: '0x' }))).toEqual(NOT_A_BRIDGE);
    expect(refusal(onSonic({ to: ROUTER, value: 0n, data: '0xdeadbeef' }))).toEqual(NOT_A_BRIDGE);
  });

  it('to Stellar: refused with the held Sonic config, without the switch, and to another user’s Stellar wallet', () => {
    const tx = txOf(fromSonic('Stellar'));
    expect(refusal(onSonic(tx, { demo: MAINNET_DEMO_WITH_SONIC }))).toEqual(unpriced(`the token ${USDC}`));
    expect(refusal(onSonic(tx, { demo: mainnetDemoConfig(mainnetDemoSonicOn({ 146: {} }, '0.9.0')) }))).toEqual(['mainnet_not_allowed', MAINNET_DEMO_RULE]);
    expect(refusal(onSonic(tx, { recipients: { wallets: { ...WALLETS, stellar: 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7' } } }))[0]).toBe('mainnet_demo_wrong_destination');
    expect(onSonic(tx, { recipients: 'shown' })).toMatchObject({ ok: true, bridge: { toChain: 'Stellar', recipient: WALLETS.stellar } });
  });

  it('held back with the switch on: Sonic → Solana and Sonic → Sui, whatever the receivers', () => {
    for (const to of ['Solana', 'Sui']) {
      expect(refusal(onSonic(txOf(fromSonic(to)))), to).toEqual(HELD_BACK);
      expect(onSonic(txOf(fromSonic(to))), to).toMatchObject({ ok: false, detail: 'no live review for a bridge from Sonic to Solana or Sui' });
      expect(refusal(onSonic(txOf(fromSonic(to)), { recipients: 'shown' })), to).toEqual(HELD_BACK);
    }
  });

  it('a USDC route with Sonic’s USDT pulled in its place is refused, with USDT listed (its calls name the USDC vault)', () => {
    expect(Object.hasOwn(FULL.evm[146]!.tokens, USDT)).toBe(true);
    const calls = callsOf(fromSonic('Base').tx.data).map((c, i) => (i <= 1 ? { ...c, addr: USDT } : c));
    expect(refusal(onSonic({ ...txOf(fromSonic('Base')), data: routeOf(calls) }))?.[0]).toBe('mainnet_demo_unknown_call');
  });

  it('with the held list (all three USDT awaiting), a USDT route is refused even with both ends listed (the shared reader would read it)', () => {
    const route = USDT_BRIDGES.sonic.find((b) => b.to === 'base' && b.amount === '1000000')!;
    const baseUsdt = { symbol: 'USDT', priceAsset: 'USDT', decimals: 6, priceUsdMicros: 1_000_000n, sodaxHubAsset: SODAX_USDT_VAULT_MEMBERS.find((m) => m.network === 'base')!.hubAsset };
    const base = FULL.evm[8453]!;
    const demo = Object.freeze({ ...FULL, evm: Object.freeze({ ...FULL.evm, 8453: Object.freeze({ ...base, tokens: Object.freeze({ ...base.tokens, [BASE_USDT_ADDRESS]: baseUsdt }) }) }) }) as unknown as MainnetDemoConfig;
    const tx: Tx = { to: route.tx.to as Hex, value: BigInt(route.tx.value), data: route.tx.data as Hex };
    // The shared reader, given this listing as is, reads it as a USDT bridge; the demo doesn't.
    expect(readSodaxSonicBridge((decodeApprovalRequest(subject(tx, 146)) as Extract<DecodedApproval, { kind: 'evm_tx' }>).tx as DecodedEvmTx, USER, { listing: demo, receivers: { wallets: WALLETS } })).toMatchObject({ kind: 'bridge', bridge: { symbol: 'USDT' } });
    expect(refusal(onSonic(tx, { demo }))).toEqual(unknownCall('a bridge of an asset other than USDC'));
  });

  it('with the held lists, every USDT bridge in every direction and the USDT approval are refused, in both Sonic configs', () => {
    const all = [...USDT_BRIDGES.evm, ...USDT_BRIDGES.sonic, ...USDT_BRIDGES.crossings] as { name: string; chain: string; tx: { to: string; value: string; data: string } }[];
    const ids: Record<string, number> = { sonic: 146, base: 8453, arbitrum: 42161 };
    for (const demo of [MAINNET_DEMO_WITH_SONIC, FULL]) {
      for (const b of all) expect(assess(subject({ to: b.tx.to as Hex, value: BigInt(b.tx.value), data: b.tx.data as Hex }, ids[b.chain]!), { demo }).ok, b.name).toBe(false);
      expect(onSonic(approve('0x6047828dc181963ba44974801FF68e538dA5eaF9', ROUTER_WALLET, 1_000_000n), { demo }).ok).toBe(false);
    }
  });

  it('the listing’s `hub.tokens` counts only as an own property, both directions', () => {
    const hub = Object.create(FULL.hub!) as NonNullable<MainnetDemoConfig['hub']>;
    Object.defineProperty(hub, 'native', { value: FULL.hub!.native, enumerable: true });
    const inherited = Object.freeze({ ...FULL, hub }) as MainnetDemoConfig;
    expect(Object.hasOwn(inherited.hub!, 'tokens')).toBe(false);
    expect(inherited.hub!.tokens).toBe(FULL.hub!.tokens);
    expect(refusal(onSonic(txOf(fromSonic('Base')), { demo: inherited }))).toEqual(unpriced(`the token ${USDC}`));
    expect(onBase(depositTx(BASE_TO_SONIC), { demo: inherited }).ok).toBe(false);
    expect(onBase(depositTx(BASE_TO_SONIC)).ok).toBe(true);
  });

  it('the window previews the route: the router is a pinned target on 146 with the Sonic config only', () => {
    const tx = { chainId: 146n, to: ROUTER, data: txOf(fromSonic('Base')).data };
    expect(sonicPreviewTarget(tx, FULL)).toBe(true);
    expect(sonicPreviewTarget({ ...tx, to: ROUTER.toLowerCase() }, MAINNET_DEMO_WITH_SONIC)).toBe(true);
    expect(sonicPreviewTarget(tx, MAINNET_DEMO)).toBe(false);
    expect(sonicPreviewTarget({ ...tx, chainId: 8453n }, FULL)).toBe(false);
    // The user's router wallet is no target: the approval to it is on the token, which is one.
    expect(sonicPreviewTarget({ ...tx, to: ROUTER_WALLET }, FULL)).toBe(false);
    expect(sonicPreviewTarget({ ...tx, to: USDC }, FULL)).toBe(true);
  });
});

describe('the approval before a bridge from Sonic: to the user’s own router wallet, Sonic’s USDC only', () => {
  it('an exact amount passes, counted in full with its fee; zero (a reset) is allowed', () => {
    const r = onSonic(approve(USDC, ROUTER_WALLET, 5_000_000n));
    expect(r).toMatchObject({ ok: true, movements: [{ what: 'fee' }, { what: 'approval', symbol: 'USDC', amount: 5_000_000n, usdMicros: usdOf(5_000_000n, SONIC_USDC) }] });
    expect(onSonic(approve(USDC, ROUTER_WALLET.toLowerCase(), 5_000_000n)).ok).toBe(true);
    expect(onSonic(approve(USDC, ROUTER_WALLET, 0n))).toMatchObject({ ok: true, usdMicros: usdOf(GAS.gas * GAS.maxFee, S) });
  });

  it('capped to the micro, as the route it comes before', () => {
    const amount = 9_000_000n;
    const left = CAP - usdOf(amount, SONIC_USDC);
    expect(onSonic(approve(USDC, ROUTER_WALLET, amount), { gas: feeWorth(left, S) })).toMatchObject({ ok: true, usdMicros: CAP });
    expect(onSonic(approve(USDC, ROUTER_WALLET, amount), { gas: feeWorth(left + 1n, S) })).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap', usdMicros: CAP + 1n });
  });

  it('an unlimited approval is over the cap', () => {
    expect(onSonic(approve(USDC, ROUTER_WALLET, maxUint256))).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
  });

  it('another token to the router wallet is refused: wS and WETH, each listed, even at zero; USDT, its rows awaiting, has no price', () => {
    for (const token of [WS, WETH]) {
      expect(Object.hasOwn(FULL.evm[146]!.tokens, token)).toBe(true);
      for (const amount of [1_000_000n, 0n]) expect(refusal(onSonic(approve(token, ROUTER_WALLET, amount))), token).toEqual(unknownCall('a bridge of an asset other than USDC'));
    }
    // Listed by this config, but the three USDT rows still await: every USDT call is unpriced at the time of the request.
    expect(Object.hasOwn(FULL.evm[146]!.tokens, USDT)).toBe(true);
    for (const amount of [1_000_000n, 0n]) expect(refusal(onSonic(approve(USDT, ROUTER_WALLET, amount)))).toEqual(unpriced(`the token ${USDT}`));
  });

  it('another wallet is refused: a stranger’s router wallet, the user’s hub wallet, the router, the user, a stranger', () => {
    for (const spender of [sodaxSonicRouterWallet(OTHER), BRIDGES.hubWallets.base, ROUTER, USER, OTHER, '0x0000000000000000000000000000000000000000']) {
      expect(refusal(onSonic(approve(USDC, spender, 1_000_000n))), spender).toEqual(unknownCall('an approval to another spender'));
    }
    // The signer's own router wallet only: another signer approving this user's router wallet.
    expect(refusal(onSonic(approve(USDC, ROUTER_WALLET, 1_000_000n), { address: OTHER }))).toEqual(unknownCall('an approval to another spender'));
  });

  it('S sent beside it is refused; the intents rule is unchanged', () => {
    expect(refusal(onSonic(approve(USDC, ROUTER_WALLET, 1_000_000n, 1n)))[0]).toBe('mainnet_demo_unknown_call');
    expect(onSonic(approve(USDC, INTENTS, 1_000_000n)).ok).toBe(true);
    // Sonic's USDT to the intents contract waits for the three USDT rows (mainnet-demo-usdt.test.ts has them cleared).
    expect(refusal(onSonic(approve(USDT, INTENTS, 1_000_000n)))).toEqual(unpriced(`the token ${USDT}`));
  });

  it('Base’s rule is unchanged: any spender, the router wallet’s address included, the amount in full', () => {
    for (const spender of [ROUTER_WALLET, OTHER]) expect(onBase(approve(BASE_USDC_ADDRESS, spender, 1_000_000n)), spender).toMatchObject({ ok: true });
  });
});

describe('a bridge to Sonic from Base and Arbitrum, with the Sonic config', () => {
  it.each(TO_SONIC.map((b) => [b.name, b] as const))('%s: read as the bridge to the user’s EVM address', (_n, b) => {
    const r = assess(subject(depositTx(b), b.chain === 'base' ? 8453 : 42161), { now: TO_SONIC_NOW });
    expect(r).toMatchObject({ ok: true, bridge: { symbol: 'USDC', toChain: 'Sonic', recipient: USER } });
    if (r.ok) expect(r.movements.find((m) => m.what === 'deposit')).toEqual({ what: 'deposit', symbol: 'USDC', amount: BigInt(b.amount), usdMicros: usdOf(BigInt(b.amount), BASE_USDC) });
  });

  it('capped to the micro: exactly $9.99 with its fee passes, one micro more is over', () => {
    const left = CAP - usdOf(1_000_000n, BASE_USDC);
    expect(onBase(depositTx(BASE_TO_SONIC), { gas: feeWorth(left, ETH) })).toMatchObject({ ok: true, usdMicros: CAP });
    expect(onBase(depositTx(BASE_TO_SONIC), { gas: feeWorth(left + 1n, ETH) })).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap', usdMicros: CAP + 1n });
  });

  it('the recipient is bound with the vault’s receivers: another user’s wallets refuse it; ’shown’ reads it', () => {
    expect(onBase(depositTx(BASE_TO_SONIC), { recipients: { wallets: { ...WALLETS, evm: OTHER } } }).ok).toBe(false);
    expect(onBase(depositTx(BASE_TO_SONIC), { recipients: 'shown' })).toMatchObject({ ok: true, bridge: { toChain: 'Sonic', recipient: USER } });
  });
});

describe('a bridge to Sonic from Stellar', () => {
  const STELLAR = BRIDGES.stellar as unknown as readonly Captured[];
  const DUST = STELLAR.find((c) => c.amount === '10000001')!;
  const EXACT = STELLAR.filter((c) => c !== DUST);
  const onStellar = (c: Captured, o: Options = {}) => assess(subjectOf(c), { now: STELLAR_NOW, ...o });
  /** Stellar is a demo network either way: without Sonic's USDC listed on the hub, the withdrawal there matches no member. */
  const NO_MEMBER = unknownCall('a bridge withdrawal that differs from the deposit');
  /** The switch off: no `evm.mainnet.preview` block for 146, or an SDK below 0.10.0. */
  const OFF = [
    ['no Sonic switch', mainnetDemoConfig(false)],
    ['an SDK below 0.10.0', mainnetDemoConfig(mainnetDemoSonicOn({ 146: {} }, '0.9.0'))],
  ] as const;

  it('the fixtures: two exact amounts and one with dust beyond Stellar’s 7 decimals', () => {
    expect(BRIDGES.stellarUser).toBe(WALLETS.stellar);
    expect(EXACT.map((c) => c.amount)).toEqual(['10000000', '2500000']);
    expect(mainnetDemoConfig(mainnetDemoSonicOn({ 146: {} }, '0.10.0'))).toBe(MAINNET_DEMO_WITH_SONIC);
  });

  it.each(EXACT.map((c) => [c.name, c] as const))('%s: passes with the Sonic config and Sonic’s USDC cleared, to the user’s EVM address', (_n, c) => {
    const r = onStellar(c);
    expect(r).toMatchObject({ ok: true, network: { chain: 'stellar' }, bridge: { symbol: 'USDC', fromChain: 'Stellar', toChain: 'Sonic', recipient: USER, amount: (Number(c.amount) / 1e7).toString() } });
    if (r.ok) expect(r.movements.find((m) => m.what === 'deposit')).toMatchObject({ symbol: 'USDC', amount: BigInt(c.amount) });
  });

  it.each(EXACT.map((c) => [c.name, c] as const))('%s: refused with the held Sonic config (Sonic’s USDC awaiting the Tech Lead)', (_n, c) => {
    expect(Object.hasOwn(MAINNET_DEMO_WITH_SONIC.hub!.tokens, USDC)).toBe(false);
    expect(refusal(onStellar(c, { demo: MAINNET_DEMO_WITH_SONIC }))).toEqual(NO_MEMBER);
  });

  it.each(EXACT.map((c) => [c.name, c] as const))('%s: refused without the Sonic switch (off, or an SDK below 0.10.0)', (_n, c) => {
    for (const [why, demo] of OFF) {
      expect(demo, why).toBe(MAINNET_DEMO);
      expect(refusal(onStellar(c, { demo })), why).toEqual(NO_MEMBER);
    }
  });

  it('a USDC amount with dust beyond Stellar’s 7 decimals is refused, in every config', () => {
    expect(refusal(onStellar(DUST))).toEqual(unknownCall('a bridge delivering a different amount'));
    for (const demo of [MAINNET_DEMO_WITH_SONIC, MAINNET_DEMO]) expect(refusal(onStellar(DUST, { demo }))).toEqual(NO_MEMBER);
  });

  it('the recipient is bound with the vault’s receivers: another user’s EVM wallet refuses it', () => {
    const c = EXACT[0]!;
    expect(refusal(onStellar(c, { recipients: { wallets: { ...WALLETS, evm: OTHER } } }))).toEqual(wrongDestination('a recipient that isn’t yours'));
  });
});
