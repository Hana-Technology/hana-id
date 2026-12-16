// @vitest-environment happy-dom
// The approval popup's Sui rendering (phase 1): built only from the popup's own decode of the transaction; a plain
// SUI send in Solana's words (the amount first, the recipient whole, "Up to" the gas budget as the fee, the test
// network), the "What changes" row, and the transaction's facts folded in the details. No jargon above the fold.
import { decodeApprovalRequest } from '@hana-id/core/decode';
import { suiTransactionDigest } from '@hana-id/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { dom } from '../../src/auth/dom.ts';
import { amountHeadline, renderApproval } from '../../src/auth/render-approval.ts';
import { jargonWatch, shownText } from './plain-words.ts';
import { suiSend } from '../sui-bytes.ts';

const ME = `0x${'05'.repeat(32)}`;
const TO = `0x${'06'.repeat(32)}`;
const bytes = (mist: bigint) => suiSend(ME, { to: TO, mist });
const decoded = (mist = 1_500_000_000n) => decodeApprovalRequest({ kind: 'sui_tx', chain: 'sui', address: ME, context: { suiNetwork: 'testnet' }, bytes: bytes(mist) });

const plain = jargonWatch();
function view(mist?: bigint): HTMLElement {
  const el = renderApproval(dom(document), decoded(mist), 'Partner App', { envNetwork: 'testnet', testApp: true, address: ME });
  document.body.replaceChildren(el);
  plain(el);
  return el;
}

describe('renderApproval: a Sui plain send', () => {
  beforeEach(() => document.body.replaceChildren());

  it('the amount first, the recipient whole, the fee and the test network; facts in the details', () => {
    const el = view();
    const text = shownText(el)!;
    expect(text).toContain(`Send 1.5 SUI to ${TO.slice(0, 6)}…${TO.slice(-4)}`);
    // The "What changes" card: the SUI leaving, to the recipient whole.
    expect(text).toContain(`You sendSSUI−1.5To${TO}`);
    expect(text).toContain('Up to 0.005 SUI');
    expect(text).toContain('Sui (test network)');
    expect(text).toContain('Sui transaction');
    expect(text).toContain('Amount1.5 SUI (1500000000 MIST)');
    expect(text).toContain('Max fee0.005 SUI (5000000 MIST)');
    expect(text).toContain(`Transaction ID${suiTransactionDigest(bytes(1_500_000_000n))}`);
    expect(el.querySelector<HTMLDetailsElement>('details.request-details')?.open).toBe(false);
  });

  it('the headline amount is the decoded one (rounded up past 6 decimals, as every amount)', () => {
    expect(amountHeadline(decoded())).toEqual({ value: '1.5', unit: 'SUI' });
    expect(amountHeadline(decoded(1_234_567n))).toEqual({ value: 'about 0.001235', unit: 'SUI' });
    view(1_234_567n);
  });
});
