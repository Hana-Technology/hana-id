// Whom a Sodax call names as paid or credited (sodax-payees.ts), and what the mainnet demo's window makes of it
// (demoSodaxView): someone else only when the address isn't one of the user's own, and never a throw. Every network and
// every place a stranger can stand, through the vault and the window: packages/web/test/vault/pays-someone-else-window.test.ts.
import { type Hex, encodeFunctionData, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { type DemoOwnAddresses, MAINNET_DEMO_WITH_SONIC, assessMainnetDemo, demoSodaxView, fixedMainnetDemoPrices, sodaxHubWalletOf } from '../src/mainnet-demo.ts';
import { sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';
import { EVM_USER, NOW, OTHER_EVM, WALLETS, baseCallsWith, baseDepositTo, baseOuterWith, baseSwapWith, bridgeFixture, evmSubject, stellarSubject, stellarSwapWith, subjectOf, swapFixture } from './sodax-subjects.ts';
import { USER } from './stellar-fixtures.ts';

const view = (s: ApprovalSubject, signer: string = EVM_USER, own: DemoOwnAddresses | null = WALLETS) => {
  const a = assessMainnetDemo(s, NOW, fixedMainnetDemoPrices(), { wallets: WALLETS }, undefined, undefined, MAINNET_DEMO_WITH_SONIC);
  if (!a.ok) throw new Error(a.message);
  return demoSodaxView(a, signer, own)!;
};
const swap = swapFixture('Base USDC → Stellar XLM');
const fromStellar = swapFixture('Stellar USDC → Base ETH');
const bridge = bridgeFixture('Base USDC → Stellar USDC');

describe('the user’s own Sodax wallets are not someone else', () => {
  it.each([
    ['their Arbitrum one', sodaxHubWalletOf('arbitrum', EVM_USER)],
    ['their Stellar one', sodaxHubWalletOf('stellar', USER)],
    ['their Sonic one', sodaxSonicRouterWallet(EVM_USER)],
    ['their own address there', EVM_USER],
  ])('a deposit on Base into %s: unread, and nobody else named', (_name, to) => {
    expect(view(evmSubject(baseDepositTo(swap, to as Hex)))).toMatchObject({ route: null, paysOther: null });
  });

  it('anyone else’s is, whatever the window was given of the user’s', () => {
    const theirs = sodaxHubWalletOf('base', OTHER_EVM);
    for (const own of [WALLETS, null]) expect(view(evmSubject(baseDepositTo(swap, theirs as Hex)), EVM_USER, own)).toMatchObject({ route: null, paysOther: theirs });
  });

  it('an ordinary swap or bridge names nobody else', () => {
    for (const c of [swap, bridge]) expect(view(subjectOf(c))).toMatchObject({ route: { receiverIs: 'user' }, paysOther: null });
    expect(view(subjectOf(fromStellar), USER)).toMatchObject({ route: { receiverIs: 'user' }, paysOther: null });
  });
});

it('no address of the user’s on the paid network: nobody is called someone else for it, and the receiver stays unknown', () => {
  expect(view(subjectOf(fromStellar), USER, null)).toMatchObject({ route: { receiverIs: 'unknown' }, paysOther: null });
  expect(view(stellarSubject([stellarSwapWith(fromStellar, (i) => ({ ...i, deadline: 0n }))]), USER, null)).toMatchObject({ route: null, paysOther: null });
});

it('a stranger elsewhere in a call the window reads in full leaves no "You get": a fee of half or more', () => {
  const fee = (units: bigint) => evmSubject(baseSwapWith(swap, (i) => ({ ...i, inputAmount: 1_000_000n - units, data: `0x01${units.toString(16).padStart(64, '0')}${OTHER_EVM.slice(2).toLowerCase().padStart(64, '0')}` })));
  expect(view(fee(499_999n))).toMatchObject({ route: { receiverIs: 'user' }, paysOther: null });
  expect(view(fee(500_000n))).toMatchObject({ route: null, paysOther: OTHER_EVM });
  expect(view(fee(1_000_000n))).toMatchObject({ route: null, paysOther: OTHER_EVM });
});

it('hub calls that send the money on: a token’s transfer, transferFrom and wrapped S’s withdrawTo', () => {
  const token = parseAbi(['function transfer(address to, uint256 amount)', 'function transferFrom(address from, address to, uint256 amount)', 'function withdrawTo(address to, uint256 amount)']);
  const to = OTHER_EVM as Hex;
  for (const data of [
    encodeFunctionData({ abi: token, functionName: 'transfer', args: [to, 1n] }),
    encodeFunctionData({ abi: token, functionName: 'transferFrom', args: [EVM_USER, to, 1n] }),
    encodeFunctionData({ abi: token, functionName: 'withdrawTo', args: [to, 1n] }),
  ])
    expect(view(evmSubject(baseCallsWith(bridge, (calls) => [calls[0]!, [calls[0]![0], 0n, data]]))), data.slice(0, 10)).toMatchObject({ route: null, paysOther: OTHER_EVM });
});

it('data cut short or changed at any byte never throws, and never reads as paid to the user by mistake', () => {
  const at = (o: { data: Hex }, i: number) => `${o.data.slice(0, 2 + i * 2)}ff${o.data.slice(4 + i * 2)}` as Hex;
  for (const c of [swap, bridge]) {
    const length = 1_200;
    for (let i = 0; i < length; i += 7) {
      for (const change of [(o: { data: Hex }) => at(o, i), (o: { data: Hex }) => o.data.slice(0, 2 + i * 2) as Hex]) {
        const v = view(evmSubject(baseOuterWith(c, (o) => ({ ...o, data: change(o) }))));
        if (v.route?.receiverIs === 'user') expect(v.route.receiver).toBe(USER);
      }
    }
  }
});
