import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { knownFunction } from '@hana-id/core/decode';
import { describe, expect, it } from 'vitest';
import { DEPOSIT_GAS, LIVE_SMOKE_CHAIN_IDS, PLAIN_SEND_TO, TEST_MESSAGE, WETH9, WETH9_DEPOSIT_SELECTOR, callRequests, testCalls, utf8Hex, weth9On } from '../src/calls.ts';

const SELF = '0x1111111111111111111111111111111111111111';

/** The pinned WETH9 per chain, read from core's harmless-notes.ts as text (only the approval window may import it). */
function pinnedWeth9(): Record<number, string> {
  const src = readFileSync(join(import.meta.dirname, '../../../packages/core/src/evm-preview/harmless-notes.ts'), 'utf8');
  const out: Record<number, string> = {};
  for (const m of src.matchAll(/^\s*(\d+): Object\.freeze\(\[Object\.freeze\(\{ name: 'WETH9', address: '(0x[0-9a-f]{40})'/gmu)) out[Number(m[1])] = m[2]!;
  return out;
}

describe('the call table', () => {
  it('is per preview chain the unknown call, the plain send and the send to yourself, then one personal_sign, with stable ids', () => {
    expect(LIVE_SMOKE_CHAIN_IDS).toEqual([84532, 11155111]);
    expect(testCalls().map((c) => [c.id, c.kind, c.chainId])).toEqual([
      ['unknown-call-84532', 'unknown-call', 84532],
      ['plain-send-84532', 'plain-send', 84532],
      ['self-send-84532', 'self-send', 84532],
      ['unknown-call-11155111', 'unknown-call', 11155111],
      ['plain-send-11155111', 'plain-send', 11155111],
      ['self-send-11155111', 'self-send', 11155111],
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
    const weth = pinnedWeth9()[id]!;
    expect(weth).toMatch(/^0x[0-9a-f]{40}$/u);
    expect(callRequests(call, SELF)).toEqual([
      { method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${id.toString(16)}` }] },
      {
        method: 'eth_signTransaction',
        params: [{ type: '0x2', chainId: `0x${id.toString(16)}`, nonce: '0x0', gas: '0x493e0', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x5f5e100', to: weth, value: '0x1', data: '0xd0e30db0' }],
      },
    ]);
    expect(weth9On(id)).toBe(weth);
  });

  it('the deposit’s gas limit covers what a first deposit costs on both chains, with room', () => {
    // eth_estimateGas for 1 wei from a wallet with no WETH9, 2026-12-22: Sepolia, then Base Sepolia.
    for (const needed of [134_169, 45_246]) expect(DEPOSIT_GAS).toBeGreaterThanOrEqual(2 * needed);
  });

  it('no window needs more than a hundredth of the test wallet’s 0.05 test ETH a chain', () => {
    const needs = testCalls().flatMap((c) => callRequests(c, SELF)).flatMap((r) => (r.method === 'eth_signTransaction' ? [BigInt(r.params[0].gas) * BigInt(r.params[0].maxFeePerGas) + BigInt(r.params[0].value)] : []));
    expect(needs).toHaveLength(6);
    // The number docs/operations.md gives ("Fund it, once, by hand"): 0.0003 ETH and the 1 wei.
    expect(needs.reduce((a, b) => (a > b ? a : b))).toBe(300_000_000_000_001n);
  });

  it('deposit() selector is keccak-256 of the signature', () => {
    expect(knownFunction(WETH9_DEPOSIT_SELECTOR)?.signature).toBe('deposit()');
  });

  it.each(LIVE_SMOKE_CHAIN_IDS)('plain send on %i: 1 wei to the burn address, 21 000 gas', (id) => {
    const call = testCalls().find((c) => c.id === `plain-send-${id}`)!;
    const [sw, tx] = callRequests(call, SELF);
    expect(sw).toEqual({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${id.toString(16)}` }] });
    expect(tx).toEqual({
      method: 'eth_signTransaction',
      params: [{ type: '0x2', chainId: `0x${id.toString(16)}`, nonce: '0x0', gas: '0x5208', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x5f5e100', to: '0x000000000000000000000000000000000000dEaD', value: '0x1', data: '0x' }],
    });
  });

  it('the plain send’s recipient is pinned: the burn address, the same on both chains, never the wallet itself', () => {
    expect(PLAIN_SEND_TO).toBe('0x000000000000000000000000000000000000dEaD');
    for (const id of LIVE_SMOKE_CHAIN_IDS) {
      const [, tx] = callRequests(testCalls().find((c) => c.id === `plain-send-${id}`)!, SELF);
      expect((tx as { params: [{ to: string }] }).params[0].to).toBe(PLAIN_SEND_TO);
    }
  });

  it.each(LIVE_SMOKE_CHAIN_IDS)('send to yourself on %i: 0 to the wallet itself, no data, 21 000 gas (the demo’s test send)', (id) => {
    const [sw, tx] = callRequests(testCalls().find((c) => c.id === `self-send-${id}`)!, SELF);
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
    expect(() => weth9On(1)).toThrow(/no pinned WETH9/u);
  });

  it('the WETH9 table is exactly core\'s pinned WETH9s on the live smoke chains, and frozen', () => {
    const pinned = pinnedWeth9();
    expect(Object.keys(pinned).map(Number).sort()).toEqual([...LIVE_SMOKE_CHAIN_IDS].sort());
    expect(WETH9).toEqual(pinned);
    expect(Object.isFrozen(WETH9)).toBe(true);
  });
});
