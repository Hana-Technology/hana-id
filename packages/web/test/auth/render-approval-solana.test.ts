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

// ---- phase 2a: a Solana message ----

const enc = (s: string) => new TextEncoder().encode(s);
const msgDecoded = (bytes: Uint8Array) => decodeApprovalRequest({ kind: 'solana_message', chain: 'solana', address: base58.encode(ME), context: {}, bytes });
function messageView(bytes: Uint8Array, parentOrigin = 'https://app.example'): HTMLElement {
  const el = renderApproval(dom(document), msgDecoded(bytes), 'Partner App', { envNetwork: 'testnet', testApp: false, address: base58.encode(ME), parentOrigin });
  document.body.replaceChildren(el);
  plain(el);
  return el;
}
const APP_DOMAIN = new Uint8Array(32).fill(0x2a);
/** A v0 off-chain message of format 1 for ME alone. */
const v0 = (body: string) => {
  const b = enc(body);
  return Uint8Array.from([0xff, ...enc('solana offchain'), 0, ...APP_DOMAIN, 1, 1, ...ME, b.length & 0xff, b.length >> 8, ...b]);
};

describe('renderApproval: a Solana message', () => {
  beforeEach(() => document.body.replaceChildren());

  it('the message in full right after the headline, the note that it counts everywhere, the facts folded', () => {
    const el = messageView(enc('Hello from Partner\nNonce: 42'));
    const text = shownText(el)!;
    expect(text).toContain('Sign a message');
    expect(el.querySelector('pre.message')?.textContent).toBe('Hello from Partner\nNonce: 42');
    expect(el.querySelector('.note.message-agree')).not.toBeNull();
    expect(text).not.toContain('Network fee');
    const details = el.querySelector<HTMLDetailsElement>('details.request-details')!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('Solana message');
    expect(details.textContent).toContain('KindText');
    expect(details.textContent).not.toContain('App ID');
    expect(details.textContent).toContain('Size28 bytes');
    expect(details.textContent).toContain(`0x${Buffer.from('Hello from Partner\nNonce: 42').toString('hex')}`);
  });

  it('an off-chain message: its body only in view; "Off-chain message" and, for v0, the App ID in the fold', () => {
    const bytes = v0('Approve login 7');
    const el = messageView(bytes);
    expect(el.querySelector('pre.message')?.textContent).toBe('Approve login 7');
    const details = el.querySelector<HTMLDetailsElement>('details.request-details')!;
    expect(details.textContent).toContain('KindOff-chain message');
    expect(details.textContent).toContain(`App ID${base58.encode(APP_DOMAIN)}`);
    expect(details.textContent).toContain(`Size${bytes.length} bytes`);
  });

  it('a Sign In With Solana message: the existing sign-in headline; the existing warning when the site isn’t the app’s', () => {
    const siws = (domain: string) => enc(`${domain} wants you to sign in with your Solana account:\n${base58.encode(ME)}\n\nNonce: 1`);
    const same = shownText(messageView(siws('app.example')))!;
    expect(same).toContain('Sign in to app.example');
    expect(same).not.toContain('but the message signs you in to');
    const other = shownText(messageView(siws('evil.example')))!;
    expect(other).toContain('Sign in to evil.example');
    expect(other).toContain('This app is at app.example, but the message signs you in to evil.example. Sign only if you mean to sign in to evil.example.');
  });

  it('is never built for a message the rule refuses: the decoder throws first', () => {
    expect(() => msgDecoded(Uint8Array.of(0xc3, 0x28))).toThrow('Journear signs only readable text on Solana');
    expect(() => msgDecoded(Uint8Array.from([...enc('key '), ...ME]))).toThrow('Journear doesn’t sign this: it could be a Solana transaction');
  });
});
