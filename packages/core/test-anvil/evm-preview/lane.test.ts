// The anvil lane's own helpers, without anvil: set-up transactions wait for their receipt (the re-review of PR 230
// saw a set-up `mint` reported as failed once: its receipt was read before the block with it was mined).
import { describe, expect, it } from 'vitest';
import type { Anvil } from '../../../../scripts/test/anvil.ts';
import { sendMined } from './lane.ts';

/** An rpc whose receipt is null `pending` times, then has `status`. */
function fakeRpc(pending: number, status: string): { rpc: Anvil['rpc']; reads: () => number } {
  let reads = 0;
  const rpc = (async (method: string) => {
    if (method === 'eth_sendTransaction') return '0xabc';
    if (method === 'eth_getTransactionReceipt') return reads++ < pending ? null : { status };
    throw new Error(method);
  }) as Anvil['rpc'];
  return { rpc, reads: () => reads };
}

describe('sendMined', () => {
  it('waits while the receipt is not there yet, then succeeds', async () => {
    const f = fakeRpc(3, '0x1');
    await expect(sendMined(f.rpc, { to: '0x01', data: '0x40c10f19' })).resolves.toBeUndefined();
    expect(f.reads()).toBe(4);
  });
  it('a reverted transaction fails, and says so', async () => {
    await expect(sendMined(fakeRpc(1, '0x0').rpc, { to: '0x01', data: '0x40c10f19' })).rejects.toThrow(/reverted/u);
  });
  it('a transaction never mined fails after the wait, and says so', async () => {
    await expect(sendMined(fakeRpc(1e9, '0x1').rpc, { to: '0x01', data: '0x40c10f19' }, 100)).rejects.toThrow(/not mined/u);
  });
});
