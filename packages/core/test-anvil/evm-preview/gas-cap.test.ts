// D1102 on a real EVM (anvil, Sepolia's chain id, a 60,000,000-gas block so a round at the limit fits): a contract
// that behaves only when it sees nearly all the gas the chain allows (it fails unless `gasleft()` at its first opcode
// is at least GATE) is run with exactly the gas its transaction asked for, up to MAX_TX_GAS; one gas more and the
// engine doesn't try it at all (no call to the node). And the run starts the call with exactly a real send's gas: a
// contract that compares `gasleft()` at its first opcode with a real send's, to the unit, can't tell them apart (the
// security review of PR 461). Nothing here talks to a public network.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_TX_GAS } from '../../src/evm-preview/limits.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun, PreviewTransport } from '../../src/evm-preview/types.ts';
import { LISTED_EURC, LISTED_USDC, SEPOLIA, SKIP, USER, at, type Chain, sendMined, startChain } from './lane.ts';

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

  it('a contract comparing gasleft() at its first opcode with a real send’s (calldata and an access list in it) sees the same number in the test run', async () => {
    const RECORDER = at('gas-recorder');
    // GAS PUSH0 SSTORE STOP: keeps the gas left at its first opcode in slot 0.
    await chain.anvil.rpc('anvil_setCode', [RECORDER, '0x5a5f5500']);
    const gas = 300_000n;
    const input = `0x00ff${'00'.repeat(20)}${'ab'.repeat(40)}`;
    const accessList = [{ address: at('somewhere'), storageKeys: [`0x${'00'.repeat(31)}01`] }];
    const q = (n: bigint) => `0x${n.toString(16)}`;
    const sendReal = (to: string) => sendMined(chain.anvil.rpc, { from: USER, to, data: input, gas: q(gas), value: '0x0', type: '0x2', accessList } as unknown as Record<string, string>);
    // The real send: what a contract sees there.
    await sendReal(RECORDER);
    const real = BigInt(await chain.anvil.rpc<string>('eth_getStorageAt', [RECORDER, '0x0', 'latest']));
    // Intrinsic gas: 21,000, 4 a zero byte, 16 any other, 2,400 an address and 1,900 a key in the access list; GAS 2.
    const zeros = 21n;
    const nonZero = BigInt((input.length - 2) / 2) - zeros;
    expect(real).toBe(gas - (21_000n + 4n * zeros + 16n * nonZero + 2_400n + 1_900n) - 2n);
    // A contract that stops only when gasleft() is exactly that (else INVALID): GAS PUSH4 X EQ PUSH1 0x0b JUMPI INVALID JUMPDEST STOP.
    const exact = (x: bigint) => `0x5a63${x.toString(16).padStart(8, '0')}14600b57fe5b00`;
    const EXACT = at('gas-exact');
    const OFF_BY_ONE = at('gas-exact-plus-one');
    await chain.anvil.rpc('anvil_setCode', [EXACT, exact(real)]);
    await chain.anvil.rpc('anvil_setCode', [OFF_BY_ONE, exact(real + 1n)]);
    const run = async (to: string) => {
      const tx = { ...(await chain.tx(to, input, 0n, { gas })), accessList: accessList.map((e) => ({ address: e.address, storageKeys: [...e.storageKeys] })) };
      return previewSource({ chainId: SEPOLIA, endpoints: chain.transports() }).run({ chainId: SEPOLIA, from: USER, tx }, new AbortController().signal);
    };
    const r = await run(EXACT);
    expect(r.kind, JSON.stringify(r, (_, v) => (typeof v === 'bigint' ? v.toString() : v))).toBe('ok');
    // The gate is a real gate: one gas off fails in the run, and the real send to the exact one succeeds.
    expect((await run(OFF_BY_ONE)).kind).toBe('reverted');
    await sendReal(EXACT);
  });

  it('one gas over the limit: not tried (the transaction’s doing), no call to the node', async () => {
    const c = counted(chain.transports());
    expect(await preview(MAX + 1n, c.ts)).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
    expect(c.calls).toEqual([0, 0]);
  });
});
