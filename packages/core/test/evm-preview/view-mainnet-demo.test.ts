// The window's view of the staff mainnet demo's preview: previewKind, previewWanted and previewView look a request's
// chain up in the test networks' table (PREVIEW_CHAINS) unless asked for the mainnet demo's table
// (PREVIEW_MAINNET_DEMO_CHAINS), and then in that table only: never a test network, never another mainnet.
import { hexToBytes, serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import { decodeEvmTransaction } from '../../src/decode/evm.ts';
import type { DecodedApproval } from '../../src/decode/request.ts';
import { type ApprovalSummary, summarizeApproval } from '../../src/decode/summary.ts';
import { PREVIEW_CHAINS, PREVIEW_MAINNET_DEMO_CHAINS, isPreviewChain, isPreviewMainnetDemoChain } from '../../src/evm-preview/limits.ts';
import type { PreviewRun } from '../../src/evm-preview/types.ts';
import { NO_PREVIEW, previewKind, previewView, previewWanted } from '../../src/evm-preview/view.ts';
import { USER } from './fake-node.ts';

const OTHER = '0x4444444444444444444444444444444444444444';
const UNKNOWN = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';
function decodedOf(chainId: number, to: string = OTHER, data = '0x', value = 10n ** 15n): DecodedApproval {
  const bytes = serializeTransaction({ type: 'eip1559', chainId, nonce: 7, gas: 21_000n, to: to as `0x${string}`, value, data: data as `0x${string}`, maxFeePerGas: 3_000_000n, maxPriorityFeePerGas: 100_000n });
  return { kind: 'evm_tx', chainId, tx: decodeEvmTransaction(hexToBytes(bytes)) };
}
const summaryOf = (d: DecodedApproval): ApprovalSummary => Object.freeze(summarizeApproval(d, { address: USER }));
const SHORT: PreviewRun = { kind: 'reverted', baseBlock: 1n, why: 'insufficient_funds' };
const DEMO = { mainnetDemo: true } as const;

describe('the mainnet demo’s table in the window’s view', () => {
  it('Base mainnet: tried only when asked for the demo’s table (a coin send: the double-check; an unknown call: the estimate)', () => {
    expect(Object.keys(PREVIEW_MAINNET_DEMO_CHAINS)).toContain('8453');
    const send = decodedOf(8453);
    const call = decodedOf(8453, UNKNOWN, '0xdeadbeef', 0n);
    expect(previewKind(summaryOf(send), send, [8453], DEMO)).toBe('check');
    expect(previewKind(summaryOf(call), call, [8453], DEMO)).toBe('estimate');
    expect(previewWanted(summaryOf(send), send, [8453], DEMO)).toBe(true);
    expect(previewView(summaryOf(send), send, SHORT, undefined, DEMO)).not.toBe(NO_PREVIEW);
    // Not asked: the test networks' table only, as for every other caller.
    for (const o of [undefined, {}, { mainnetDemo: false }]) {
      expect(previewKind(summaryOf(send), send, [8453], o), JSON.stringify(o)).toBeNull();
      expect(previewView(summaryOf(send), send, SHORT, undefined, o), JSON.stringify(o)).toBe(NO_PREVIEW);
    }
    // Asked, but the switch's list doesn't name it.
    expect(previewKind(summaryOf(send), send, [], DEMO)).toBeNull();
  });

  it('a test network asked through the mainnet table: never tried there, though its list names it', () => {
    for (const id of Object.keys(PREVIEW_CHAINS).map(Number)) {
      const d = decodedOf(id);
      expect(previewKind(summaryOf(d), d, [id], DEMO), String(id)).toBeNull();
      expect(previewView(summaryOf(d), d, SHORT, undefined, DEMO), String(id)).toBe(NO_PREVIEW);
      // The test networks' table as before.
      expect(previewKind(summaryOf(d), d, [id]), String(id)).toBe('check');
    }
  });

  it('Sonic mainnet (146): never through the test networks’ table; through the mainnet-demo table only once the engine’s table has it (and the window has a source for it)', () => {
    const d = decodedOf(146);
    expect(isPreviewChain(146)).toBe(false);
    expect(previewKind(summaryOf(d), d, [146])).toBeNull();
    expect(previewView(summaryOf(d), d, SHORT)).toBe(NO_PREVIEW);
    const inTable = isPreviewMainnetDemoChain(146);
    expect(previewKind(summaryOf(d), d, [146], DEMO)).toBe(inTable ? 'check' : null);
    expect(previewView(summaryOf(d), d, SHORT, undefined, DEMO) === NO_PREVIEW).toBe(!inTable);
    // Not named by the switch's list: never, either way.
    expect(previewKind(summaryOf(d), d, [8453], DEMO)).toBeNull();
  });

  it('other mainnets (Arbitrum, Ethereum, Optimism) and test chains outside both tables: never tried either way', () => {
    for (const id of [42161, 1, 10, 421614, 14601]) {
      expect(isPreviewChain(id)).toBe(false);
      const d = decodedOf(id);
      for (const o of [undefined, DEMO]) {
        expect(previewKind(summaryOf(d), d, [id], o), `${id} ${JSON.stringify(o)}`).toBeNull();
        expect(previewView(summaryOf(d), d, SHORT, undefined, o), String(id)).toBe(NO_PREVIEW);
      }
    }
  });

  it('only the options’ own field asks: a polluted Object.prototype can’t', () => {
    const d = decodedOf(8453);
    const proto = Object.prototype as Record<string, unknown>;
    proto.mainnetDemo = true;
    try {
      expect(previewKind(summaryOf(d), d, [8453], {})).toBeNull();
      expect(previewKind(summaryOf(d), d, [8453])).toBeNull();
      expect(previewView(summaryOf(d), d, SHORT)).toBe(NO_PREVIEW);
    } finally {
      delete proto.mainnetDemo;
    }
  });
});
