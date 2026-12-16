// The Arbitrum reader on a real EVM (anvil with Arbitrum Sepolia's chain id, a candidate: the probe's source only).
// anvil is not Nitro: it has no ArbSys, its NUMBER is the L2 block's, it honours a prevRandao override, and it has no
// L1 data fee. So this lane stands in for Nitro where it can and proves the program's bytes and layout, not Nitro's
// semantics:
//   - a stand-in at ArbSys's address 0x64 (`anvil_setCode`) answers `arbBlockNumber()` with NUMBER and
//     `arbBlockHash(n)` with BLOCKHASH(n), as ArbSys does for L2 blocks;
//   - a "Nitro" transport over anvil adds each block's `l1BlockNumber` (here the block's number + 1, what NUMBER reads
//     inside the simulated block on anvil; on Nitro it is the L1 block number, the same in the base block and the
//     simulated one) and sends `prevRandao` 1 (Nitro ignores the override and reads 1 itself; the engine sends none).
// What it can't show: NUMBER as the L1 number, PREVRANDAO's constant 1, BLOBBASEFEE failing, ArbSys's own gas, the L1
// data fee charged as gas and the sequencer as its condition. Those rest on the probe's real answers
// (docs/operations.md "Adding a chain to the preview"). Nothing here talks to a public network.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DecodedEvmTx } from '../../src/decode/evm.ts';
import { ARBITRUM_SEQUENCER } from '../../src/evm-preview/limits.ts';
import { ARBITRUM_READER_CODE } from '../../src/evm-preview/reader.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun, PreviewTransport } from '../../src/evm-preview/types.ts';
import { OTHER, SKIP, USER, at, type Chain, data, startChain } from './lane.ts';

const ARBITRUM_SEPOLIA = 421614;
/** Journear's listed Arbitrum Sepolia USDC (known-tokens.ts): a token's code is placed there. */
const ARB_USDC = '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d';
const ROUTER = at('arb-router');
const TOKEN_B = at('arb-token-b');
const SPENDER = at('arb-spender');
const ARBSYS = '0x0000000000000000000000000000000000000064';
const MAX = (1n << 256n) - 1n;
/**
 * ArbSys stand-ins. Honest: `arbBlockNumber()` → NUMBER, `arbBlockHash(n)` → BLOCKHASH(n), any other call reverts
 * (PUSH1 0 CALLDATALOAD PUSH1 0xe0 SHR, two selector branches, then the answer at memory 0 as one word).
 */
const ARBSYS_HONEST = '0x60003560e01c8063a3b1b31d14601e57632b407a821460285760006000fd5b4360005260206000f35b6004354060005260206000f3';
/** `arbBlockNumber()` one more than the block's (a simulator that numbers its block otherwise). */
const ARBSYS_AHEAD = '0x60003560e01c8063a3b1b31d14601e57632b407a8214602b5760006000fd5b4360010160005260206000f35b6004354060005260206000f3';
/** `arbBlockNumber()` answered with 64 bytes (another size: the reader must revert, not take its first word). */
const ARBSYS_WIDE = '0x60003560e01c8063a3b1b31d14601e57632b407a821460285760006000fd5b4360005260406000f35b6004354060005260206000f3';

let chain: Chain;

type Body = { method: string; params: [{ blockStateCalls: { blockOverrides: Record<string, string>; stateOverrides: Record<string, { code?: string }> }[] }, string] };

/**
 * A Nitro stand-in over anvil (the header above). `l1` false: headers without `l1BlockNumber`; `randao` false: no
 * prevRandao (anvil's then reads 0). `seen` collects the engine's simulation requests as sent.
 */
function nitro(t: PreviewTransport, opts: { l1?: boolean; randao?: boolean; seen?: Body[] } = {}): PreviewTransport {
  return {
    name: t.name,
    async send(body, signal) {
      const j = JSON.parse(body) as Body;
      if (j.method === 'eth_simulateV1') {
        opts.seen?.push(JSON.parse(body) as Body);
        if (opts.randao !== false) for (const b of j.params[0].blockStateCalls) b.blockOverrides.prevRandao = `0x${'0'.repeat(63)}1`;
      }
      const text = await t.send(JSON.stringify(j), signal);
      if (j.method !== 'eth_getBlockByNumber' || opts.l1 === false) return text;
      const a = JSON.parse(text) as { result?: { number: string; l1BlockNumber?: string } | null };
      if (a.result) a.result.l1BlockNumber = `0x${(BigInt(a.result.number) + 1n).toString(16)}`;
      return JSON.stringify(a);
    },
  };
}

const pairOf = (opts: Parameters<typeof nitro>[1] = {}): [PreviewTransport, PreviewTransport] => {
  const [a, b] = chain.transports();
  return [nitro(a, opts), nitro(b, opts)];
};

async function preview(tx: DecodedEvmTx, transports: [PreviewTransport, PreviewTransport] = pairOf()): Promise<PreviewRun> {
  return previewSource({ chainId: ARBITRUM_SEPOLIA, endpoints: transports, probeCandidate: true }).run({ chainId: ARBITRUM_SEPOLIA, from: USER, tx }, new AbortController().signal);
}

const show = (run: PreviewRun) => JSON.stringify(run, (_, v) => (typeof v === 'bigint' ? v.toString() : v));

/** The run's changes apart from the fee, by asset: the coin as `native`, tokens by lowercase address. */
function changes(run: PreviewRun): Record<string, bigint> {
  if (run.kind !== 'ok' && run.kind !== 'partial') throw new Error(`expected a result, got ${show(run)}`);
  const out: Record<string, bigint> = {};
  for (const d of run.deltas) {
    const change = d.after - d.before + (d.asset.kind === 'native' ? run.feePaidWei : 0n);
    if (change !== 0n) out[d.asset.kind === 'native' ? 'native' : d.asset.token.toLowerCase()] = change;
  }
  return out;
}

describe.skipIf(SKIP !== null)('EVM preview on anvil: the Arbitrum reader (a Nitro stand-in)', () => {
  beforeAll(async () => {
    chain = await startChain(ARBITRUM_SEPOLIA);
    await chain.place('PlainToken', ARB_USDC);
    await chain.place('PlainToken', TOKEN_B);
    await chain.place('Router', ROUTER);
    await chain.anvil.rpc('anvil_setCode', [ARBSYS, ARBSYS_HONEST]);
    await chain.call('PlainToken', ARB_USDC, 'mint', [USER, 1_000_000_000n]);
    await chain.call('PlainToken', TOKEN_B, 'mint', [ROUTER, 10n ** 24n]);
    await chain.call('PlainToken', ARB_USDC, 'approve', [ROUTER, MAX]);
  });
  afterAll(async () => {
    await chain?.stop();
  });

  it('a listed token’s transfer: the Arbitrum reader runs (the sequencer as fee recipient, no prevRandao sent), one row, exactly what the real transaction moves', async () => {
    const seen: Body[] = [];
    const tx = await chain.tx(ARB_USDC, data('PlainToken', 'transfer', [OTHER, 25_000_000n]));
    const run = await preview(tx, pairOf({ seen }));
    expect(changes(run), show(run)).toEqual({ [ARB_USDC.toLowerCase()]: -25_000_000n });
    expect(seen.length).toBeGreaterThan(0);
    for (const s of seen) {
      const block = s.params[0].blockStateCalls[0];
      expect(block?.blockOverrides.feeRecipient).toBe(ARBITRUM_SEQUENCER);
      expect(block?.blockOverrides).not.toHaveProperty('prevRandao');
      expect(Object.values(block?.stateOverrides ?? {}).some((o) => o.code === ARBITRUM_READER_CODE)).toBe(true);
    }
    const before = await chain.tokenBalance(ARB_USDC, USER);
    await chain.send(USER, ARB_USDC, tx.data);
    expect((await chain.tokenBalance(ARB_USDC, USER)) - before).toBe(-25_000_000n);
  });

  it('a swap: an unlisted token found from the logs and read in a second round, through the same query loop', async () => {
    const run = await preview(await chain.tx(ROUTER, data('Router', 'swap', [ARB_USDC, 30_000_000n, TOKEN_B, 1_234_500_000n])));
    expect(changes(run), show(run)).toEqual({ [ARB_USDC.toLowerCase()]: -30_000_000n, [TOKEN_B.toLowerCase()]: 1_234_500_000n });
  });

  it('an allowance: a permission query read before and after by the Arbitrum reader', async () => {
    const run = await preview(await chain.tx(TOKEN_B, data('PlainToken', 'approve', [SPENDER, 77n])));
    expect(run.kind === 'ok' || run.kind === 'partial', show(run)).toBe(true);
    if (run.kind !== 'ok' && run.kind !== 'partial') return;
    expect(run.permissions).toEqual([{ kind: 'erc20_allowance', token: expect.stringMatching(new RegExp(TOKEN_B.slice(2), 'iu')), spender: expect.stringMatching(new RegExp(SPENDER.slice(2), 'iu')), before: 0n, after: 77n }]);
  });

  it('many queries in one round (the listed token and 16 nominated ones): every one read', async () => {
    const many = Array.from({ length: 16 }, (_, i) => at(`arb-many-${i}`));
    for (const t of many) await chain.place('LyingToken', t);
    await chain.place('Router', at('arb-poker'));
    const run = await preview(await chain.tx(at('arb-poker'), data('Router', 'pokeMany', [many, USER]), 0n, { gas: 2_000_000n }));
    expect(run.kind === 'ok' || run.kind === 'partial', show(run)).toBe(true);
    if (run.kind !== 'ok' && run.kind !== 'partial') return;
    expect(run.deltas.length).toBe(1 + 1 + 16);
  });

  describe('fails closed', () => {
    const plainSend = () => chain.tx(OTHER, '0x', 1n, { gas: 21_000n });

    it('no ArbSys (no code at 0x64: the calls answer nothing): the reader reverts, no result', async () => {
      await chain.anvil.rpc('anvil_setCode', [ARBSYS, '0x']);
      try {
        expect(await preview(await plainSend())).toEqual({ kind: 'unavailable', why: 'malformed' });
      } finally {
        await chain.anvil.rpc('anvil_setCode', [ARBSYS, ARBSYS_HONEST]);
      }
    });

    it.each([
      ['an arbBlockNumber one ahead', ARBSYS_AHEAD],
      ['an arbBlockNumber answer of 64 bytes', ARBSYS_WIDE],
    ])('%s: no result', async (_what, code) => {
      await chain.anvil.rpc('anvil_setCode', [ARBSYS, code]);
      try {
        expect(await preview(await plainSend())).toEqual({ kind: 'unavailable', why: 'malformed' });
      } finally {
        await chain.anvil.rpc('anvil_setCode', [ARBSYS, ARBSYS_HONEST]);
      }
    });

    it('PREVRANDAO not 1 (here anvil’s own 0): no result', async () => {
      expect(await preview(await plainSend(), pairOf({ randao: false }))).toEqual({ kind: 'unavailable', why: 'malformed' });
    });

    it('headers without l1BlockNumber: no result', async () => {
      expect(await preview(await plainSend(), pairOf({ l1: false }))).toEqual({ kind: 'unavailable', why: 'malformed' });
    });

    it('the honest stand-in again: the same send has a result (the refusals above were each the one lie)', async () => {
      expect((await preview(await plainSend())).kind).toBe('ok');
    });
  });
});
