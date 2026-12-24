// @vitest-environment happy-dom
// A swap's card with a bridged coin: what is sent, what arrives on another network and the fee, each by the name and the
// logo of the network it moves on (marks.ts). The movements are written here in the summary's own shape: which requests
// give them is core's (reviewed-programs.test.ts, mainnet-demo*.test.ts); this file is about how the window says them.
import { evmTxSigningPayload, parseEvmTxRequest } from '@hana-id/core';
import { type SummaryMovement, decodeApprovalRequest } from '@hana-id/core/decode';
import { describe, expect, it, vi } from 'vitest';
import { dom } from '../../src/auth/dom.ts';
import { renderApproval } from '../../src/auth/render-approval.ts';

const made = vi.hoisted(() => ({ movements: [] as unknown[] }));
vi.mock('@hana-id/core/decode', async (importOriginal) => {
  const m = await importOriginal<typeof import('@hana-id/core/decode')>();
  return { ...m, summarizeApproval: (...a: Parameters<typeof m.summarizeApproval>) => ({ ...m.summarizeApproval(...a), warnings: [], movements: made.movements }) };
});

const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const PROGRAM = '0x4444444444444444444444444444444444444444';
const BASE_USDT = '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2';
const SONIC_WETH = '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b';
const decoded = decodeApprovalRequest({ kind: 'evm_tx', chain: 'evm', address: ME, context: { chainId: 8453 }, bytes: evmTxSigningPayload(parseEvmTxRequest({ chainId: '0x2105', nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to: PROGRAM, value: '0x1', data: '0x' })) });
const listed = (symbol: string, id: string) => ({ kind: 'listed', symbol, id }) as const;
const rowsFor = (movements: readonly Partial<SummaryMovement>[], logos: { logos?: true } = { logos: true }) => {
  made.movements = movements as unknown[];
  const el = renderApproval(dom(document), decoded, 'SwapDemo', { envNetwork: 'testnet', testApp: false, address: ME, ...logos });
  return { el, rows: [...el.querySelectorAll('.moves .move')].map((r) => [r.getAttribute('aria-label')?.split(', ')[0], r.querySelector('.name')?.textContent, r.querySelector('.move-sub')?.textContent, r.querySelector('.tok > img')?.className]) };
};
const out = { direction: 'out', chain: 'evm', token: listed('USDT', BASE_USDT), amount: '10', unit: 'USDT', counterparty: PROGRAM, program: true } as unknown as SummaryMovement;
const fee = { direction: 'fee', chain: 'evm', token: listed('USDT', BASE_USDT), amount: '0.05', unit: 'USDT', counterparty: PROGRAM, partOf: '10 USDT' } as unknown as SummaryMovement;

describe('a swap of a bridged coin', () => {
  it('sends Bridged USDT, gets Wrapped ETH on Sonic, and pays a fee that is part of the Bridged USDT', () => {
    const { el, rows } = rowsFor([out, { direction: 'in', chain: 'evm', token: listed('WETH', SONIC_WETH), amount: '0.003', unit: 'WETH', counterparty: ME, network: 'Sonic', bound: 'at_least' } as unknown as SummaryMovement, fee]);
    expect(rows).toEqual([
      ['You send 10 Bridged USDT', 'Bridged USDT', 'On Journear’s list', 'tok-mark mark-usdt'],
      ['You get at least 0.003 Wrapped ETH', 'Wrapped ETH', 'On Journear’s list', 'tok-mark mark-ethereum'],
      ['Fee 0.05 Bridged USDT', 'Bridged USDT', 'Part of the 10 Bridged USDT', 'tok-mark mark-usdt'],
    ]);
    expect(el.querySelector('.move-network')?.textContent).toBe('On Sonic');
    expect(el.querySelector('.move-network img')?.className).toBe('net-mark mark-sonic');
  });

  it('with the switch off: each by its symbol and its letter, on Sonic too, and the fee part of the same words', () => {
    const { el, rows } = rowsFor([out, { direction: 'in', chain: 'evm', token: listed('WETH', SONIC_WETH), amount: '0.003', unit: 'WETH', counterparty: ME, network: 'Sonic', bound: 'at_least' } as unknown as SummaryMovement, fee], {});
    expect(rows).toEqual([
      ['You send 10 USDT', 'USDT', 'Real USDT, checked by Journear', undefined],
      ['You get at least 0.003 WETH', 'WETH', 'Real WETH, checked by Journear', undefined],
      ['Fee 0.05 USDT', 'USDT', 'Part of the 10 USDT', undefined],
    ]);
    expect(el.querySelector('.move-network')?.innerHTML).toBe('On Sonic');
    expect(el.querySelector('img')).toBeNull();
  });

  it('what arrives is looked up on the network it arrives on: Base’s address named on Sonic, or a network we don’t know, gets no logo', () => {
    for (const network of ['Sonic', 'Nowhere'])
      expect(rowsFor([out, { direction: 'in', chain: 'evm', token: listed('USDT', BASE_USDT), amount: '1', unit: 'USDT', counterparty: ME, network } as unknown as SummaryMovement]).rows[1]?.[3]).toBeUndefined();
  });

  it('what arrives on Stellar: its own coin, by Stellar’s logo', () => {
    const { el, rows } = rowsFor([out, { direction: 'in', chain: 'stellar', token: { kind: 'native', symbol: 'XLM' }, amount: '40', unit: 'XLM', counterparty: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', network: 'Stellar' } as unknown as SummaryMovement]);
    expect(rows[1]).toEqual(['You get 40 XLM', 'XLM', undefined, 'tok-mark mark-stellar']);
    expect(el.querySelector('.move-network img')?.className).toBe('net-mark mark-stellar');
  });
});
