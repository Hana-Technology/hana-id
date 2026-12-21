import { HARMLESS_NOTES } from '@hana-id/core/evm-preview';
import { knownFunction } from '@hana-id/core/decode';
import { describe, expect, it } from 'vitest';
import { LIVE_SMOKE_CHAIN_IDS, TEST_MESSAGE, WETH9_DEPOSIT_SELECTOR, callRequests, testCalls, utf8Hex, weth9On } from '../src/calls.ts';

const SELF = '0x1111111111111111111111111111111111111111';

describe('the call table', () => {
  it('is per preview chain the unknown call and the plain send, then one personal_sign, with stable ids', () => {
    expect(LIVE_SMOKE_CHAIN_IDS).toEqual([84532, 11155111]);
    expect(testCalls().map((c) => [c.id, c.kind, c.chainId])).toEqual([
      ['unknown-call-84532', 'unknown-call', 84532],
      ['plain-send-84532', 'plain-send', 84532],
      ['unknown-call-11155111', 'unknown-call', 11155111],
      ['plain-send-11155111', 'plain-send', 11155111],
      ['personal-sign', 'personal-sign', null],
    ]);
  });

  it('refuses a chain that is not a live smoke chain', () => {
    expect(() => testCalls([1])).toThrow(/chain 1 is not a live smoke chain/u);
    expect(() => testCalls([8453])).toThrow(/not a live smoke chain/u);
  });

  it('is frozen: the chain list cannot be changed at run time', () => {
    expect(Object.isFrozen(LIVE_SMOKE_CHAIN_IDS)).toBe(true);
  });
});

describe('the requests', () => {
  it.each(LIVE_SMOKE_CHAIN_IDS)('unknown call on %i: switch, then 1 wei into the pinned WETH9 with deposit()', (id) => {
    const call = testCalls().find((c) => c.id === `unknown-call-${id}`)!;
    const weth = HARMLESS_NOTES[id]!.find((n) => n.name === 'WETH9')!.address;
    expect(callRequests(call, SELF)).toEqual([
      { method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${id.toString(16)}` }] },
      {
        method: 'eth_signTransaction',
        params: [{ type: '0x2', chainId: `0x${id.toString(16)}`, nonce: '0x0', gas: '0x186a0', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x5f5e100', to: weth, value: '0x1', data: '0xd0e30db0' }],
      },
    ]);
    expect(weth9On(id)).toBe(weth);
  });

  it('deposit() selector is keccak-256 of the signature', () => {
    expect(knownFunction(WETH9_DEPOSIT_SELECTOR)?.signature).toBe('deposit()');
  });

  it.each(LIVE_SMOKE_CHAIN_IDS)('plain send on %i: 0 to yourself, 21 000 gas, as the demo', (id) => {
    const call = testCalls().find((c) => c.id === `plain-send-${id}`)!;
    const [sw, tx] = callRequests(call, SELF);
    expect(sw).toEqual({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${id.toString(16)}` }] });
    expect(tx).toEqual({
      method: 'eth_signTransaction',
      params: [{ type: '0x2', chainId: `0x${id.toString(16)}`, nonce: '0x0', gas: '0x5208', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x5f5e100', to: SELF, value: '0x0', data: '0x' }],
    });
  });

  it('personal_sign: the fixed message, hex, from self; no chain switch', () => {
    const call = testCalls().find((c) => c.id === 'personal-sign')!;
    expect(callRequests(call, SELF)).toEqual([{ method: 'personal_sign', params: [utf8Hex(TEST_MESSAGE), SELF] }]);
  });

  it('refuses a self that is not an address', () => {
    expect(() => callRequests(testCalls()[0]!, 'nope')).toThrow(/0x address/u);
  });

  it('weth9On refuses a chain with no pinned WETH9', () => {
    expect(() => weth9On(1)).toThrow(/no single pinned WETH9/u);
  });
});
