// What Sonic's one switch signs with the token lists as they are (no mock): the Sonic config lists exactly the rows the
// Tech Lead checked on 2026-12-22 (Sonic's wS, USDC, USDT and WETH beside S; Base's and Arbitrum's USDT, for sends,
// approvals and the bridge, never a swap), and nothing else becomes readable. Without the switch each is refused. The held rule (a row awaiting, or
// deleted, stays refused with the switch on) is mainnet-demo-sonic.test.ts's and mainnet-demo-usdt.test.ts's.
import { type Hex, encodeFunctionData, parseAbi, serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { MAINNET_DEMO, MAINNET_DEMO_WITH_SONIC, type MainnetDemoPriceBook, assessMainnetDemo, fixedMainnetDemoPrices, mainnetDemoConfig, mainnetDemoSonicOn } from '../src/mainnet-demo.ts';
import { SODAX_SONIC } from '../src/sodax-sonic.ts';

const ZERO = '0x0000000000000000000000000000000000000000';
const USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const OTHER = '0x4444444444444444444444444444444444444444';
/** Sonic's four checked tokens, each with a small amount (well under the cap). */
const SONIC_TOKENS = {
  '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38': 10n ** 18n,
  '0x29219dd400f2Bf60E5a23d13Be72B486D4038894': 1_000_000n,
  '0x6047828dc181963ba44974801FF68e538dA5eaF9': 1_000_000n,
  '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b': 10n ** 14n,
} as const;
const SPOKE_USDT = { 8453: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', 42161: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9' } as const;
const NOW = Date.UTC(2026, 11, 22, 12);
const ABI = parseAbi(['function approve(address spender, uint256 amount)', 'function transfer(address to, uint256 amount)']);
const call = (functionName: 'approve' | 'transfer', who: string, amount: bigint): Hex => encodeFunctionData({ abi: ABI, functionName, args: [who as Hex, amount] });
const subject = (chainId: number, to: string, data: Hex, value = 0n): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address: USER,
  context: { chainId },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId, nonce: 1, maxFeePerGas: 1_000_000n, maxPriorityFeePerGas: 1n, gas: 300_000n, to: to as Hex, value, data }).slice(2), 'hex'),
});
const book: MainnetDemoPriceBook = fixedMainnetDemoPrices();
const assess = (s: ApprovalSubject, sonic: boolean) => assessMainnetDemo(s, NOW, book, { wallets: { evm: USER } as never }, undefined, undefined, mainnetDemoConfig(sonic));

describe('the Sonic switch on, with today’s token lists', () => {
  it('lists S and exactly the four checked tokens on Sonic, and one more token each on Base and Arbitrum: their USDT', () => {
    expect(mainnetDemoConfig(mainnetDemoSonicOn({ '146': {} }, '0.10.0'))).toBe(MAINNET_DEMO_WITH_SONIC);
    expect(Object.keys(MAINNET_DEMO_WITH_SONIC.hub?.tokens ?? {}).filter((a) => a !== ZERO).sort()).toEqual(Object.keys(SONIC_TOKENS).sort());
    for (const [id, usdt] of Object.entries(SPOKE_USDT)) {
      const before = Object.keys(MAINNET_DEMO.evm[Number(id)]!.tokens);
      expect(Object.keys(MAINNET_DEMO_WITH_SONIC.evm[Number(id)]!.tokens).filter((a) => !before.includes(a)), id).toEqual([usdt]);
    }
    expect(Object.keys(MAINNET_DEMO_WITH_SONIC.evm).filter((id) => !Object.hasOwn(MAINNET_DEMO.evm, id))).toEqual(['146']);
  });

  it('on Sonic: an S send, and each listed token’s transfer and its approval to Sodax’s intents contract, are read; without the switch all are refused', () => {
    const all = [
      subject(146, OTHER, '0x', 10n ** 18n),
      ...Object.entries(SONIC_TOKENS).flatMap(([t, amount]) => [subject(146, t, call('transfer', OTHER, amount)), subject(146, t, call('approve', SODAX_SONIC.intents, amount))]),
    ];
    for (const [i, s] of all.entries()) {
      expect(assess(s, true).ok, String(i)).toBe(true);
      expect(assess(s, false), String(i)).toMatchObject({ ok: false, reason: 'mainnet_not_allowed' });
    }
  });

  it('Base’s and Arbitrum’s USDT: a send is read with the switch on, unpriced without it', () => {
    for (const [id, usdt] of Object.entries(SPOKE_USDT)) {
      const s = subject(Number(id), usdt, call('transfer', OTHER, 1_000_000n));
      expect(assess(s, true).ok, id).toBe(true);
      expect(assess(s, false), id).toMatchObject({ ok: false, reason: 'mainnet_demo_unpriced' });
    }
  });

  it('still refused with the switch on: a token not on the list, an approval to anyone else, an amount over $9.99, another mainnet', () => {
    const usdc = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
    expect(assess(subject(146, OTHER, call('transfer', USER, 1n)), true).ok).toBe(false);
    expect(assess(subject(146, usdc, call('approve', OTHER, 1_000_000n)), true).ok).toBe(false);
    expect(assess(subject(146, usdc, call('transfer', OTHER, 10_000_000n)), true)).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
    expect(assess(subject(1, OTHER, '0x', 1n), true)).toMatchObject({ ok: false, reason: 'mainnet_not_allowed' });
  });
});
