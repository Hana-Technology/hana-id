// Whom a Sodax call names as paid or credited (sodax-payees.ts), and what the mainnet demo's window makes of it
// (demoSodaxView): someone else only when the address isn't one of the user's own, and never a throw. Every network and
// every place a stranger can stand, through the vault and the window: packages/web/test/auth/pays-someone-else-window.test.ts.
import { type Hex, decodeFunctionData, encodeFunctionData, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { type DemoOwnAddresses, MAINNET_DEMO_WITH_SONIC, assessMainnetDemo, demoSodaxView, fixedMainnetDemoPrices, sodaxHubWalletOf } from '../src/mainnet-demo.ts';
import { decodeApprovalRequest } from '../src/decode/index.ts';
import { SODAX, readSodaxDeposit } from '../src/sodax-deposit.ts';
import { sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';
import { EVM_USER, HUB_APPROVE_ABI, HUB_TRANSFER_ABI, HUB_VAULT_ABI, type HubCall, NOW, OTHER_EVM, WALLETS, baseCallsWith, baseDepositTo, baseOuterWith, baseSwapWith, bridgeFixture, evmSubject, stellarSubject, stellarSwapWith, subjectOf, swapFixture } from './sodax-subjects.ts';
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

describe('a bridge’s partner fee', () => {
  // 1 USDC is 10^18 of the vault's token; this fee leaves 0.987654321098765433.
  const FEE = 12_345_678_901_234_567n;
  const REST = 10n ** 18n - FEE;
  const token = parseAbi(['function transfer(address to, uint256 amount)']);
  const withFee = (o: { fees?: bigint[]; to?: string; withdrawn?: bigint; delivered?: bigint; at?: number } = {}) =>
    baseCallsWith(bridge, (calls) => {
      const [approve, deposit, withdraw, pay] = calls as [HubCall, HubCall, HubCall, HubCall];
      const [asset] = decodeFunctionData({ abi: HUB_VAULT_ABI, data: withdraw[2] }).args;
      const [hubAsset, user, , extra] = decodeFunctionData({ abi: HUB_TRANSFER_ABI, data: pay[2] }).args;
      const fees = (o.fees ?? [FEE]).map((f): HubCall => [deposit[0], 0n, encodeFunctionData({ abi: token, functionName: 'transfer', args: [(o.to ?? OTHER_EVM) as Hex, f] })]);
      const list: HubCall[] = [
        approve,
        deposit,
        [withdraw[0], 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'withdraw', args: [asset, o.withdrawn ?? REST] })],
        [pay[0], 0n, encodeFunctionData({ abi: HUB_TRANSFER_ABI, functionName: 'transfer', args: [hubAsset, user, o.delivered ?? 9_876_543n, extra] })],
      ];
      list.splice(o.at ?? 2, 0, ...fees);
      return list;
    });

  it('"You get" is what is delivered after it, in the token’s units there, and the fee is its own row, rounded up', () => {
    expect(view(evmSubject(withFee()))).toMatchObject({ route: { receiverIs: 'user', gets: { symbol: 'USDC', decimals: 7, amount: 9_876_543n, atLeast: false }, fee: 12_346n }, paysOther: null });
  });

  it.each([
    ['delivers more than what is left', { delivered: 9_876_544n }],
    ['delivers less than what is left', { delivered: 9_876_542n }],
    ['delivers everything', { delivered: 10_000_000n }],
    ['withdraws another amount than the rest', { withdrawn: REST - 1n }],
    ['carries two fees', { fees: [FEE, 1n] }],
    ['carries a fee of nothing', { fees: [0n], withdrawn: 10n ** 18n, delivered: 10_000_000n }],
    ['pays the fee to no one', { to: '0x0000000000000000000000000000000000000000' }],
    ['pays the fee before the deposit', { at: 1 }],
    ['pays the fee last', { at: 4 }],
  ])('one that %s is not read', (_name, o) => {
    expect(view(evmSubject(withFee(o))).route).toBeNull();
  });

  it('is read for the demo’s window alone: a partner’s card still doesn’t read such a bridge', () => {
    const s = evmSubject(withFee());
    const decoded = decodeApprovalRequest(s, {});
    for (const receivers of ['shown', { wallets: WALLETS }] as const)
      expect(readSodaxDeposit(decoded, EVM_USER, { listing: MAINNET_DEMO_WITH_SONIC, receivers, nowMs: NOW, fees: 'read' })).toEqual({ kind: 'unread', reason: 'unknown_call', why: 'Sodax hub calls of an unexpected shape' });
  });

  it('several transfers count together, just under half and at half', () => {
    const to = (a: bigint, b: bigint) => view(evmSubject(withFee({ fees: [a, b] })));
    expect(to(2n * 10n ** 17n, 3n * 10n ** 17n - 1n)).toMatchObject({ route: null, paysOther: null });
    expect(to(2n * 10n ** 17n, 3n * 10n ** 17n)).toMatchObject({ route: null, paysOther: OTHER_EVM });
  });
});

it('wrapped S made from the hub’s own S pays nobody; an approval of nothing lets nobody take it', () => {
  const approve = (to: string, n: bigint): Hex => encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [to as Hex, n] });
  const added = (call: (calls: HubCall[]) => HubCall) => view(evmSubject(baseCallsWith(bridge, (calls) => [...calls, call(calls)])));
  expect(added(() => ['0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38', 1n, '0x'])).toMatchObject({ route: null, paysOther: null });
  expect(added(() => [OTHER_EVM, 0n, '0x'])).toMatchObject({ route: null, paysOther: null });
  expect(added((calls) => [calls[0]![0], 0n, approve(OTHER_EVM, 0n)])).toMatchObject({ route: null, paysOther: null });
  expect(added((calls) => [calls[0]![0], 0n, approve(SODAX.intents, 5n)])).toMatchObject({ route: null, paysOther: null });
  expect(added((calls) => [calls[0]![0], 0n, approve(OTHER_EVM, 5n)])).toMatchObject({ route: null, paysOther: OTHER_EVM });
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
