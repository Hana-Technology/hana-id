// While S's price is on the fixed table (the live S price couldn't be read), the mainnet demo refuses every swap
// valued at S's price, in its "can't value" words: with S fixed such a swap has no 80% floor, and S's ceiling is
// several times its market. Covered, with the Sonic config on:
// - from Sonic through the intents contract (S and wS in), and paid out on Sonic from Base, Arbitrum and Stellar (S and
//   wS out): passed with S live, as before; refused with the whole table fixed, and with only S fixed;
// - left as they were: a plain S send, the USDC bridges both ways, every non-Sonic swap fixture.
// And a Sonic swap with any other price it needs on the fixed table: refused too, as nothing would hold its minimum.
import { type Hex, decodeFunctionData, encodeFunctionData, parseAbi, serializeTransaction } from 'viem';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import {
  DEMO_CANT_VALUE_WORDS,
  type DemoAssessment,
  MAINNET_DEMO,
  type MainnetDemoPriceBook,
  assessMainnetDemo,
  fixedMainnetDemoPrices,
  mainnetDemoSonicListing,
  mainnetDemoWithSonic,
} from '../src/mainnet-demo.ts';
import { KNOWN_TOKENS } from '../src/known-tokens.ts';
import BRIDGES from './fixtures/sodax-sonic-bridges.json' with { type: 'json' };
import PAYOUTS from './fixtures/sodax-sonic-payouts.json' with { type: 'json' };
import { type Captured, NOW as PAYOUT_NOW, NO_FEE_SWAPS, WALLETS as BASE_WALLETS, evmSubject, fairSubjectOf, subjectOf } from './sodax-subjects.ts';

type Tx = { to: Hex; value: bigint; data: Hex };
interface Built {
  name: string;
  tx: { to: Hex; value: string; data: Hex };
}
const SWAPS = JSON.parse(readFileSync(new URL('./fixtures/sodax-sonic-sdk-built.json', import.meta.url), 'utf8')) as { nowSeconds: string; swaps: Built[] };
const FROM_SONIC_BRIDGES = JSON.parse(readFileSync(new URL('./fixtures/sodax-sonic-bridge-sdk-built.json', import.meta.url), 'utf8')) as { bridges: Built[] };
const USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const OTHER = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB';
const WALLETS = { evm: USER, stellar: 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57', solana: 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB', sui: '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3' } as const;
const SWAP_NOW = Number(SWAPS.nowSeconds) * 1000;
const BRIDGE_NOW = Date.UTC(2026, 11, 21, 12);
const FULL = mainnetDemoWithSonic(mainnetDemoSonicListing({}, KNOWN_TOKENS.evm[146]));
const ZERO = '0x0000000000000000000000000000000000000000';

const ABI = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
]);
type Intent = { inputToken: Hex; inputAmount: bigint; minOutputAmount: bigint } & Record<string, unknown>;

// ---- books ----

/** Every asset live, at the fixed table's prices. */
const live = (): MainnetDemoPriceBook => {
  const b = fixedMainnetDemoPrices();
  return { ...b, assets: Object.fromEntries(Object.entries(b.assets).map(([k, v]) => [k, { ...v, source: 'live' }])) } as MainnetDemoPriceBook;
};
/** `base` with S's entry from the fixed table (`fixed`) or marked live. */
const withS = (base: MainnetDemoPriceBook, source: 'live' | 'fixed'): MainnetDemoPriceBook =>
  ({ ...base, assets: { ...base.assets, S: source === 'fixed' ? fixedMainnetDemoPrices().assets.S : { ...base.assets.S, source: 'live' } } }) as MainnetDemoPriceBook;
/** S live, every other asset on the fixed table. */
const S_LIVE = withS(fixedMainnetDemoPrices(), 'live');
/** The two ways S is on the fixed table: the whole table in use, or S alone (its live price unreadable). */
const S_FIXED: readonly (readonly [string, MainnetDemoPriceBook])[] = [
  ['the whole table fixed', fixedMainnetDemoPrices()],
  ['S alone fixed', withS(live(), 'fixed')],
];

// ---- requests ----

const subject146 = (tx: Tx, gas = 300_000n): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address: USER,
  context: { chainId: 146 },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId: 146, nonce: 1, maxFeePerGas: 1_000_000n, maxPriorityFeePerGas: 1n, gas, to: tx.to, value: tx.value, data: tx.data }).slice(2), 'hex'),
});
const built = (list: readonly Built[], name: string): Built => {
  const b = list.find((x) => x.name === name);
  if (!b) throw new Error(`no fixture ${name}`);
  return b;
};
/** A minimum far above any floor. */
const FAIR = 10n ** 30n;
/** A swap from Sonic (the intents contract), its input cut to a hundredth (well under the cap), its minimum `min`. */
const fromSonic = (name: string, min = 1n): Tx => {
  const b = built(SWAPS.swaps, name);
  const i = decodeFunctionData({ abi: ABI, data: b.tx.data }).args[0] as unknown as Intent;
  const intent = { ...i, inputAmount: i.inputAmount / 100n, minOutputAmount: min };
  return { to: b.tx.to, data: encodeFunctionData({ abi: ABI, functionName: 'createIntent', args: [intent as never] }), value: intent.inputToken.toLowerCase() === ZERO ? intent.inputAmount : 0n };
};
const onSonic = (tx: Tx, prices: MainnetDemoPriceBook, gas?: bigint, now = SWAP_NOW): DemoAssessment =>
  assessMainnetDemo(subject146(tx, gas), now, prices, { wallets: WALLETS }, undefined, undefined, FULL);
const payout = (name: string): Captured => {
  const list = (name.startsWith('Stellar') ? PAYOUTS.stellar : PAYOUTS.evm) as unknown as readonly Captured[];
  const c = list.find((x) => x.name === name && x.fee === 'none');
  if (!c) throw new Error(`no fixture ${name}`);
  return c;
};
/** A swap paid out on Sonic, its minimum far above any floor. */
const toSonic = (name: string, prices: MainnetDemoPriceBook): DemoAssessment => assessMainnetDemo(fairSubjectOf(payout(name)), PAYOUT_NOW, prices, { wallets: BASE_WALLETS }, undefined, undefined, FULL);

const refusal = (a: DemoAssessment) => (a.ok ? ['ok'] : [a.reason, a.message]);
const CANT_VALUE = ['mainnet_demo_unknown_call', DEMO_CANT_VALUE_WORDS];
const DETAIL = 'a swap valued at S’s price while S is on the fixed price table';

const FROM_SONIC = ['Sonic S → Base USDC', 'Sonic wS → Stellar XLM'] as const;
/**
 * Plain S into Stellar XLM: the S → Base USDC swap (S in, its value the input) with the wS → Stellar XLM swap's payout
 * (Stellar, XLM, the user's Stellar address), its input cut to a hundredth and its minimum `min`.
 */
const sToStellar = (min: bigint): Tx => {
  const s = built(SWAPS.swaps, 'Sonic S → Base USDC');
  const i = decodeFunctionData({ abi: ABI, data: s.tx.data }).args[0] as unknown as Intent;
  const x = decodeFunctionData({ abi: ABI, data: built(SWAPS.swaps, 'Sonic wS → Stellar XLM').tx.data }).args[0] as unknown as Intent;
  const intent = { ...i, dstChain: x.dstChain, outputToken: x.outputToken, dstAddress: x.dstAddress, inputAmount: i.inputAmount / 100n, minOutputAmount: min };
  return { to: s.tx.to, data: encodeFunctionData({ abi: ABI, functionName: 'createIntent', args: [intent as never] }), value: intent.inputAmount };
};
const TO_SONIC = ['Base ETH → Sonic S', 'Base USDC → Sonic wS', 'Arbitrum ETH → Sonic S', 'Arbitrum USDC → Sonic wS', 'Stellar XLM → Sonic S', 'Stellar USDC → Sonic wS'] as const;

describe('a Sonic swap valued at S’s price, while S is on the fixed table', () => {
  it.each(FROM_SONIC)('from Sonic, %s: passes with S live; refused with S fixed', (name) => {
    expect(refusal(onSonic(fromSonic(name, FAIR), live())), name).toEqual(['ok']);
    for (const [why, book] of S_FIXED) {
      const r = onSonic(fromSonic(name, FAIR), book);
      expect(refusal(r), `${name}, ${why}`).toEqual(CANT_VALUE);
      expect(r, `${name}, ${why}`).toMatchObject({ detail: DETAIL });
    }
  });

  it('from Sonic, plain S → Stellar XLM: passes with S live, read as S in and paid out to the user on Stellar; refused with S fixed', () => {
    const tx = sToStellar(FAIR);
    expect(tx.value).toBeGreaterThan(0n);
    const r = onSonic(tx, live());
    expect(r).toMatchObject({ ok: true, swap: { toChain: 'Stellar', recipient: WALLETS.stellar } });
    if (r.ok) expect(r.movements.find((m) => m.what === 'deposit')).toMatchObject({ symbol: 'S', amount: tx.value });
    for (const [why, book] of S_FIXED) {
      const fixed = onSonic(tx, book);
      expect(refusal(fixed), why).toEqual(CANT_VALUE);
      expect(fixed, why).toMatchObject({ detail: DETAIL });
    }
  });

  it.each(TO_SONIC)('paid out on Sonic, %s: passes with S live; refused with S fixed', (name) => {
    const r = toSonic(name, live());
    expect(r.ok ? r.swap?.toChain : refusal(r), name).toBe('Sonic');
    for (const [why, book] of S_FIXED) {
      const fixed = toSonic(name, book);
      expect(refusal(fixed), `${name}, ${why}`).toEqual(CANT_VALUE);
      expect(fixed, `${name}, ${why}`).toMatchObject({ detail: DETAIL });
    }
  });

  it('with every price live the 80% floor still decides, both ways (the rule only replaces the missing floor)', () => {
    for (const name of FROM_SONIC) {
      expect(onSonic(fromSonic(name, FAIR), live()).ok, name).toBe(true);
      expect(onSonic(fromSonic(name, 1n), live()), name).toMatchObject({ ok: false, reason: 'mainnet_demo_low_minimum' });
    }
  });

  it('a Sonic swap over the cap is still refused as over the cap first', () => {
    const b = built(SWAPS.swaps, 'Sonic S → Base USDC');
    const i = decodeFunctionData({ abi: ABI, data: b.tx.data }).args[0] as unknown as Intent;
    const big = { ...i, inputAmount: 10n ** 24n, minOutputAmount: 1n };
    const tx = { to: b.tx.to, value: big.inputAmount, data: encodeFunctionData({ abi: ABI, functionName: 'createIntent', args: [big as never] }) };
    expect(onSonic(tx, fixedMainnetDemoPrices())).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
  });
});

describe('a Sonic swap whose floor can’t be computed: either side’s price on the fixed table', () => {
  /** Every asset live but `assets`, on the fixed table. */
  const fixedOnly = (...assets: readonly (keyof MainnetDemoPriceBook['assets'])[]): MainnetDemoPriceBook => {
    const table = fixedMainnetDemoPrices().assets;
    const b = live();
    return { ...b, assets: { ...b.assets, ...Object.fromEntries(assets.map((a) => [a, table[a]])) } } as MainnetDemoPriceBook;
  };
  const NO_FLOOR: readonly (readonly [string, MainnetDemoPriceBook])[] = [
    ['ETH alone fixed', fixedOnly('ETH')],
    ['USDC alone fixed', fixedOnly('USDC')],
    ['both sides fixed', fixedOnly('ETH', 'USDC')],
    ['all but S fixed', S_LIVE],
  ];
  const NO_FLOOR_DETAIL = 'a swap that starts or ends on Sonic while a price it needs is on the fixed price table';

  it('from Sonic, USDC → Arbitrum ETH: refused whatever its minimum (1 wei included), in the “can’t value” words', () => {
    for (const [why, book] of NO_FLOOR) {
      for (const min of [1n, FAIR]) {
        const r = onSonic(fromSonic('Sonic USDC → Arbitrum ETH', min), book);
        expect(refusal(r), `${why}, minimum ${min}`).toEqual(CANT_VALUE);
        expect(r, why).toMatchObject({ detail: NO_FLOOR_DETAIL });
      }
    }
    expect(refusal(onSonic(fromSonic('Sonic USDC → Arbitrum ETH'), fixedMainnetDemoPrices()))).toEqual(CANT_VALUE);
  });

  it('paid out on Sonic, Arbitrum USDC → WETH: refused the same way; with both live the floor decides', () => {
    for (const [why, book] of NO_FLOOR) {
      const r = toSonic('Arbitrum USDC → Sonic WETH', book);
      expect(refusal(r), why).toEqual(CANT_VALUE);
      expect(r, why).toMatchObject({ detail: NO_FLOOR_DETAIL });
    }
    expect(refusal(toSonic('Arbitrum USDC → Sonic WETH', fixedMainnetDemoPrices()))).toEqual(CANT_VALUE);
    expect(toSonic('Arbitrum USDC → Sonic WETH', live()).ok).toBe(true);
  });

  it('S live but the other side fixed: refused too, both ways', () => {
    expect(refusal(onSonic(fromSonic('Sonic S → Base USDC', FAIR), fixedOnly('USDC')))).toEqual(CANT_VALUE);
    expect(refusal(toSonic('Base ETH → Sonic S', fixedOnly('ETH')))).toEqual(CANT_VALUE);
  });

  it('a price neither side uses, on the fixed table: nothing refused', () => {
    expect(onSonic(fromSonic('Sonic USDC → Arbitrum ETH', FAIR), fixedOnly('S', 'XLM', 'EURC', 'SOL', 'SUI', 'USDT')).ok).toBe(true);
  });
});

describe('left as they were, with S on the fixed table', () => {
  it('a plain S send on 146 (the cap, not the floor)', () => {
    for (const [why, book] of [['S live', S_LIVE] as const, ...S_FIXED]) {
      const r = onSonic({ to: OTHER, value: 10n ** 18n, data: '0x' }, book);
      expect(r.ok && r.movements.map((m) => m.what), why).toEqual(['fee', 'send']);
    }
  });

  it('the USDC bridges: from Sonic to Base, Arbitrum and Stellar, and to Sonic from Base', () => {
    for (const [why, book] of S_FIXED) {
      for (const to of ['Base', 'Arbitrum', 'Stellar']) {
        const b = built(FROM_SONIC_BRIDGES.bridges, `Sonic USDC → ${to} USDC`);
        const r = onSonic({ to: b.tx.to, value: BigInt(b.tx.value), data: b.tx.data }, book, 600_000n, BRIDGE_NOW);
        expect(r.ok ? r.bridge?.toChain : refusal(r), `${to}, ${why}`).toBe(to);
      }
      const c = (BRIDGES.evm as unknown as { name: string; tx: { to: Hex; value: string; data: Hex } }[]).find((x) => x.name === 'Base USDC → Sonic USDC (1000000)')!;
      const r = assessMainnetDemo(evmSubject({ to: c.tx.to, value: c.tx.value, data: c.tx.data } as never, 8453, USER), Number(BRIDGES.nowSeconds.evm) * 1000, book, { wallets: WALLETS }, undefined, undefined, FULL);
      expect(r.ok ? r.bridge?.toChain : refusal(r), `to Sonic, ${why}`).toBe('Sonic');
    }
  });

  it('a Sonic swap with S on neither side (USDC → Arbitrum ETH): S fixed alone changes nothing, the 80% floor decides', () => {
    expect(onSonic(fromSonic('Sonic USDC → Arbitrum ETH', FAIR), withS(live(), 'fixed')).ok).toBe(true);
    expect(onSonic(fromSonic('Sonic USDC → Arbitrum ETH'), withS(live(), 'fixed'))).toMatchObject({ ok: false, reason: 'mainnet_demo_low_minimum' });
  });

  it('the older rule for swaps between Base, Arbitrum and Stellar: signed with no floor while a price is fixed', () => {
    const table = NO_FEE_SWAPS.map((c) => assessMainnetDemo(subjectOf(c), PAYOUT_NOW, fixedMainnetDemoPrices(), { wallets: BASE_WALLETS }, undefined, undefined, FULL));
    expect(table.filter((r) => r.ok && r.swap).length).toBeGreaterThan(0);
    for (const r of table) if (!r.ok) expect(r.message).not.toBe(DEMO_CANT_VALUE_WORDS);
  });

  it('every non-Sonic swap fixture reads the same with S fixed or live, with or without the Sonic config', () => {
    expect(NO_FEE_SWAPS.length).toBeGreaterThan(0);
    for (const c of NO_FEE_SWAPS) {
      for (const demo of [MAINNET_DEMO, FULL]) {
        const at = (book: MainnetDemoPriceBook) => assessMainnetDemo(subjectOf(c), PAYOUT_NOW, book, { wallets: BASE_WALLETS }, undefined, undefined, demo);
        // The same book with S live: what the request read as before this rule.
        for (const [why, book] of S_FIXED) expect(refusal(at(book)), `${c.name}, ${why}`).toEqual(refusal(at(withS(book, 'live'))));
      }
    }
  });
});
