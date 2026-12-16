// @vitest-environment happy-dom
// The approval popup's Solana rendering (phase 1): built only from the popup's own decode of the message; a plain SOL
// send in the EVM send's words (the amount first, the recipient whole, the exact fee, the test network), the "What
// changes" row, and the transaction's facts folded in the details. No jargon above the fold.
import { decodeApprovalRequest } from '@hana-id/core/decode';
import { base58 } from '@scure/base';
import { beforeEach, describe, expect, it } from 'vitest';
import { dom } from '../../src/auth/dom.ts';
import { amountHeadline, renderApproval } from '../../src/auth/render-approval.ts';
import { jargonWatch, shownText } from './plain-words.ts';

const ME = new Uint8Array(32).fill(5);
const TO = new Uint8Array(32).fill(6);
const BLOCKHASH = new Uint8Array(32).fill(7);
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const message = (lamports: bigint) => Uint8Array.from([1, 0, 1, 3, ...ME, ...TO, ...new Uint8Array(32), ...BLOCKHASH, 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, ...u64(lamports)]);
const decoded = (lamports = 1_500_000_000n) => decodeApprovalRequest({ kind: 'solana_tx', chain: 'solana', address: base58.encode(ME), context: { solanaNetwork: 'devnet' }, bytes: message(lamports) });

const plain = jargonWatch();
function view(lamports?: bigint): HTMLElement {
  const el = renderApproval(dom(document), decoded(lamports), 'Partner App', { envNetwork: 'testnet', testApp: true, address: base58.encode(ME) });
  document.body.replaceChildren(el);
  plain(el);
  return el;
}

describe('renderApproval: a Solana plain send', () => {
  beforeEach(() => document.body.replaceChildren());

  it('the amount first, the recipient whole, the fee and the test network; facts in the details', () => {
    const el = view();
    const text = shownText(el)!;
    const to = base58.encode(TO);
    expect(text).toContain(`Send 1.5 SOL to ${to.slice(0, 6)}…${to.slice(-4)}`);
    // The "What changes" card: the SOL leaving, to the recipient whole.
    expect(text).toContain(`You sendSSOL−1.5To${to}`);
    expect(text).toContain('0.000005 SOL');
    expect(text).toContain('Solana (test network)');
    expect(text).toContain('Solana transaction');
    expect(text).toContain('Amount1.5 SOL (1500000000 lamports)');
    expect(text).toContain(`Block hash${base58.encode(BLOCKHASH)}`);
    expect(el.querySelector<HTMLDetailsElement>('details.request-details')?.open).toBe(false);
  });

  it('the headline amount is the decoded one (rounded up past 6 decimals, as every amount)', () => {
    expect(amountHeadline(decoded())).toEqual({ value: '1.5', unit: 'SOL' });
    expect(amountHeadline(decoded(1_234_567n))).toEqual({ value: 'about 0.001235', unit: 'SOL' });
    view(1_234_567n);
  });
});
