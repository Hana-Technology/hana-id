// D1102 on a real EVM (anvil, Sepolia's chain id, a 60,000,000-gas block so a round at the limit fits): a contract
// that behaves only when it sees nearly all the gas the chain allows (it fails unless `gasleft()` at its first opcode
// is at least GATE) is run with exactly the gas its transaction asked for, up to MAX_TX_GAS; one gas more and the
// engine doesn't try it at all (no call to the node). Nothing here talks to a public network.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_TX_GAS } from '../../src/evm-preview/limits.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun, PreviewTransport } from '../../src/evm-preview/types.ts';
import { LISTED_EURC, LISTED_USDC, SEPOLIA, SKIP, USER, at, type Chain, startChain } from './lane.ts';

const MAX = MAX_TX_GAS[SEPOLIA] as bigint;
/** The gas a call to it has left at its first opcode, at the limit: the limit less the 21,000 intrinsic and GAS's 2. */
const AT_MAX = MAX - 21_002n;
/** The gate: a little under AT_MAX. */
const GATE = AT_MAX - 1_000n;
const GATED = at('gas-gated');
/**
 * GAS PUSH4 GATE GT PUSH1 0x0b JUMPI STOP JUMPDEST INVALID: stops (success) when the gas left at its first opcode is
 * at least GATE, else INVALID (fails, all its gas used).
 */
const GATED_CODE = `0x5a63${GATE.toString(16).padStart(8, '0')}11600b57005bfe`;

let chain: Chain;

function counted(ts: [PreviewTransport, PreviewTransport]): { ts: [PreviewTransport, PreviewTransport]; calls: number[] } {
  const calls = [0, 0];
  const wrap = (t: PreviewTransport, i: number): PreviewTransport => ({ name: t.name, send: (b, s) => ((calls[i] as number)++, t.send(b, s)) });
  return { ts: [wrap(ts[0], 0), wrap(ts[1], 1)], calls };
}

async function preview(gas: bigint, ts: [PreviewTransport, PreviewTransport] = chain.transports()): Promise<PreviewRun> {
  const tx = await chain.tx(GATED, '0x', 0n, { gas });
  return previewSource({ chainId: SEPOLIA, endpoints: ts }).run({ chainId: SEPOLIA, from: USER, tx }, new AbortController().signal);
}

describe.skipIf(SKIP !== null)('EVM preview on anvil: the per-transaction gas limit (D1102)', () => {
  beforeAll(async () => {
    chain = await startChain(SEPOLIA, ['--gas-limit', '60000000']);
    await chain.place('PlainToken', LISTED_USDC);
    await chain.place('PlainToken', LISTED_EURC);
    await chain.anvil.rpc('anvil_setCode', [GATED, GATED_CODE]);
  });
  afterAll(async () => {
    await chain?.stop();
  });

  it('the gate works: under it the call fails; at the chain’s limit the test run gives the call all its gas, so it passes', async () => {
    expect((await preview(GATE + 21_002n - 1n)).kind).toBe('reverted');
    const run = await preview(MAX);
    expect(run.kind, JSON.stringify(run, (_, v) => (typeof v === 'bigint' ? v.toString() : v))).toBe('ok');
    if (run.kind === 'ok') expect(run.gasUsed).toBeLessThan(30_000n);
  });

  it('one gas over the limit: not tried (the transaction’s doing), no call to the node', async () => {
    const c = counted(chain.transports());
    expect(await preview(MAX + 1n, c.ts)).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
    expect(c.calls).toEqual([0, 0]);
  });
});
