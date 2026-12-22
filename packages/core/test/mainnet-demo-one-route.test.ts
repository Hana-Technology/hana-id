// The approval window shows a Sodax call alone, so the demo refuses a request that carries anything the window wouldn't
// show. On Stellar, the one network whose transactions hold several operations, a Sodax deposit must be the only one.
// On EVM networks a request is one call, and coin sent beside it is counted and is a row of its own.
import { Asset, Operation, type xdr } from '@stellar/stellar-base';
import { type Hex, encodeFunctionData, parseAbi, serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { summarizeApproval } from '../src/decode/summary.ts';
import { MAINNET_DEMO, MAINNET_DEMO_WITH_SONIC, assessMainnetDemo, demoSodaxSpenders, demoSodaxView, fixedMainnetDemoPrices } from '../src/mainnet-demo.ts';
import SONIC_BRIDGES from './fixtures/sodax-sonic-bridge-sdk-built.json' with { type: 'json' };
import SONIC_SWAPS from './fixtures/sodax-sonic-sdk-built.json' with { type: 'json' };
import { EVM_USER, type EvmTx, NOW, OTHER_EVM, SDK_FIXTURES, WALLETS, depositOp, evmSubject, scArgs, type StellarCall, stellarSubject, subjectOf, swapFixture } from './sodax-subjects.ts';
import { OTHER as STRANGER } from './stellar-fixtures.ts';

const stellarOf = (kind: 'swaps' | 'bridges') => SDK_FIXTURES[kind].find((c) => c.chain === 'stellar' && (kind === 'bridges' || c.fee === 'none'))!;
const op = (c: { tx: unknown }) => depositOp(scArgs(c.tx as StellarCall));
const assess = (s: ApprovalSubject) => assessMainnetDemo(s, NOW, fixedMainnetDemoPrices(), { wallets: WALLETS }, undefined, undefined, MAINNET_DEMO_WITH_SONIC);

/** The demo's own USDC on Stellar (Circle's). */
const DEMO_USDC = new Asset('USDC', Object.keys(MAINNET_DEMO.stellar.assets)[0]!.split(':')[1]);

describe('Stellar: a Sodax call is the only operation', () => {
  const swap = op(stellarOf('swaps'));
  const bridge = op(stellarOf('bridges'));
  const xlm = Operation.payment({ destination: STRANGER, asset: Asset.native(), amount: '5' });
  const besides: [string, xdr.Operation][] = [
    ['a payment of 5 XLM to a stranger', xlm],
    ['a new account funded with 2 XLM', Operation.createAccount({ destination: STRANGER, startingBalance: '2' })],
    ['a trustline', Operation.changeTrust({ asset: DEMO_USDC })],
    ['another swap', swap],
    ['another bridge', bridge],
  ];

  it('alone it is accepted', () => {
    for (const one of [swap, bridge]) expect(assess(stellarSubject([one])).ok).toBe(true);
  });

  it.each(besides)('refused with %s before it or after it', (_what, other) => {
    // Each is taken without the Sodax call, or is one itself: the pair is what is refused.
    expect(assess(stellarSubject([other])).ok).toBe(true);
    for (const call of [swap, bridge])
      for (const ops of [[call, other], [other, call], [other, call, other]])
        expect(assess(stellarSubject(ops))).toMatchObject({ ok: false, reason: 'mainnet_demo_unknown_call', message: expect.stringContaining('another operation beside a bridge or swap') as string });
  });
});

describe('EVM networks: coin sent beside a call is counted and shown', () => {
  const COIN = 10n ** 14n;
  const ERC20 = parseAbi(['function approve(address,uint256)', 'function transfer(address,uint256)']);
  const onSonic = (tx: { to: string; data: string }): ApprovalSubject => ({
    kind: 'evm_tx',
    chain: 'evm',
    address: EVM_USER,
    context: { chainId: 146 },
    bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId: 146, nonce: 1, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n, gas: 300_000n, to: tx.to as Hex, value: COIN, data: tx.data as Hex }).slice(2), 'hex'),
  });
  const usdc = Object.keys(MAINNET_DEMO.evm[8453]!.tokens)[0] as Hex;
  const base = (to: Hex, data: Hex) => evmSubject({ to, value: String(COIN), data });
  const manager = MAINNET_DEMO.evm[8453]!.sodaxAssetManager as Hex;
  const cases: [string, ApprovalSubject, string][] = [
    ['a token deposit on Base', base((swapFixture('Base USDC → Stellar XLM').tx as EvmTx).to, (swapFixture('Base USDC → Stellar XLM').tx as EvmTx).data), 'ETH'],
    ['a token swap from Sonic', onSonic(SONIC_SWAPS.swaps.find((s) => s.name === 'Sonic USDC → Arbitrum ETH')!.tx), 'S'],
    ['a bridge from Sonic', onSonic(SONIC_BRIDGES.bridges.find((b) => b.name.includes('→ Base'))!.tx), 'S'],
    ['a permission to Sodax on Base', base(usdc, encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [manager, 5n] })), 'ETH'],
    ['a permission to someone else on Base', base(usdc, encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [OTHER_EVM, 5n] })), 'ETH'],
    ['a token send on Base', base(usdc, encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [OTHER_EVM, 5n] })), 'ETH'],
  ];

  it.each(cases)('%s', (_name, s, symbol) => {
    const a = assess(s);
    if (!a.ok) throw new Error(a.message);
    expect(a.movements).toContainEqual(expect.objectContaining({ what: 'send', symbol, amount: COIN }));
    const demoSodax = demoSodaxView(a, EVM_USER, WALLETS) ?? undefined;
    const shown = summarizeApproval(decodeApprovalRequest(s), { address: EVM_USER, nowMs: NOW, demoSodax, demoSodaxSpenders: demoSodaxSpenders(a, EVM_USER, MAINNET_DEMO_WITH_SONIC) } as never);
    const text = JSON.stringify([shown.movements ?? [], shown.lines], (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
    expect(text).toContain('0.0001');
  });

  it('and with none sent, only the call’s own rows', () => {
    const a = assess(subjectOf(swapFixture('Base USDC → Stellar XLM')));
    expect(a.ok && a.movements.map((m) => m.what)).toEqual(['fee', 'deposit']);
  });
});
