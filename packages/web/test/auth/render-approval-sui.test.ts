// @vitest-environment happy-dom
// The approval popup's Sui rendering (phase 1): built only from the popup's own decode of the transaction; a plain
// SUI send in Solana's words (the amount first, the recipient whole, "Up to" the gas budget as the fee, the test
// network), the "What changes" row, and the transaction's facts folded in the details. No jargon above the fold.
// Phase 2a (D1112): a personal message, shown in full as personal_sign shows one, its sign-in line and site warning.
import { decodeApprovalRequest } from '@hana-id/core/decode';
import { SUI_MAINNET_CHAIN_IDENTIFIER, base64Decode, suiTransactionDigest } from '@hana-id/core';
import { MAINNET_DEMO } from '@hana-id/core/mainnet-demo';
import BUILT from '../../../core/test/fixtures/sodax-sui-sdk-built.json' with { type: 'json' };
import { beforeEach, describe, expect, it } from 'vitest';
import { dom } from '../../src/auth/dom.ts';
import { SUI_MESSAGE_DETAILS, amountHeadline, renderApproval, testAppNoteKind } from '../../src/auth/render-approval.ts';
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

it('keeps an explicitly decoded Sodax deposit out of both send views and shows the budget and digest', () => {
  const bytes = base64Decode(BUILT.transactions.find((t) => t.name === 'Sui USDC → Base USDC (split)')!.transactionData);
  const d = decodeApprovalRequest(
    { kind: 'sui_tx', chain: 'sui', address: BUILT.user, context: { suiNetwork: 'mainnet' }, bytes },
    { sodaxSui: { chainIdentifier: SUI_MAINNET_CHAIN_IDENTIFIER, listing: MAINNET_DEMO, receivers: 'shown', nowMs: Number(BUILT.deadline) * 1000 } },
  );
  expect(amountHeadline(d)).toBeNull();
  const text = shownText(renderApproval(dom(document), d, 'Partner App', { envNetwork: 'testnet', testApp: true, address: BUILT.user }));
  expect(text).toContain('Max fee0.05 SUI (50000000 MIST)');
  expect(text).toContain(`Transaction ID${suiTransactionDigest(bytes)}`);
  expect(text).not.toContain('You send');
});

// ---- phase 2a: a Sui personal message ----

const enc = (s: string) => new TextEncoder().encode(s);
const msgDecoded = (b: Uint8Array) => decodeApprovalRequest({ kind: 'sui_message', chain: 'sui', address: ME, context: {}, bytes: b });
function messageView(b: Uint8Array, parentOrigin = 'https://app.example', testApp = false): HTMLElement {
  const el = renderApproval(dom(document), msgDecoded(b), 'Partner App', { envNetwork: 'testnet', testApp, address: ME, parentOrigin });
  document.body.replaceChildren(el);
  plain(el);
  return el;
}
const signIn = (domain: string) => enc(`${domain} wants you to sign in with your Sui account:\n${ME}\n\nNonce: 1`);

describe('renderApproval: a Sui personal message', () => {
  beforeEach(() => document.body.replaceChildren());

  it('the message in full right after the headline, the note that it counts everywhere, no network row, the facts folded', () => {
    const el = messageView(enc('Hello from Partner\nNonce: 42'));
    const text = shownText(el)!;
    expect(text).toContain('Sign a message');
    expect(el.querySelector('pre.message')?.textContent).toBe('Hello from Partner\nNonce: 42');
    expect(el.querySelector('.note.message-agree')).not.toBeNull();
    expect(text).not.toContain('Network fee');
    expect(text).not.toContain('test network');
    const details = el.querySelector<HTMLDetailsElement>('details.request-details')!;
    expect(details.open).toBe(false);
    expect(SUI_MESSAGE_DETAILS.title).toBe('Sui message');
    expect(details.textContent).toContain('Sui message');
    expect(details.textContent).not.toContain('Kind');
    expect(details.textContent).toContain('Size28 bytes');
    expect(details.textContent).toContain(`0x${Buffer.from('Hello from Partner\nNonce: 42').toString('hex')}`);
  });

  it('shows the whole text, however long, and Tamil, Hindi, Thai and Arabic text as signed', () => {
    const long = `Terms\n${'Line of the agreement.\n'.repeat(2000)}End`;
    expect(messageView(enc(long)).querySelector('pre.message')?.textContent).toBe(long);
    for (const s of ['வணக்கம்', 'नमस्ते', 'สวัสดีครับ', 'مَرْحَبًا']) expect(messageView(enc(s)).querySelector('pre.message')?.textContent).toBe(s);
  });

  it('a Sui sign-in: the existing sign-in line; the existing warning when the site isn’t the app’s', () => {
    const same = shownText(messageView(signIn('app.example')))!;
    expect(same).toContain('Sign in to app.example');
    expect(same).not.toContain('but the message signs you in to');
    const other = shownText(messageView(signIn('evil.example')))!;
    expect(other).toContain('Sign in to evil.example');
    expect(other).toContain('This app is at app.example, but the message signs you in to evil.example. Sign only if you mean to sign in to evil.example.');
    const scheme = shownText(messageView(signIn('https://evil.example')))!;
    expect(scheme).toContain('This app is at app.example, but the message signs you in to evil.example.');
  });

  it('a test app’s note is the message’s own (a message names no network)', () => {
    expect(testAppNoteKind(msgDecoded(enc('Hello')))).toBe('here');
    messageView(enc('Hello'), 'https://app.example', true);
  });

  it('is never built for a message the rule refuses: the decoder throws first, in the approved words', () => {
    expect(() => msgDecoded(Uint8Array.of(0xc3, 0x28))).toThrow('Journear signs only readable text on Sui');
    expect(() => msgDecoded(enc('Pay\u3000evil'))).toThrow('Journear signs only readable text on Sui');
    expect(() => msgDecoded(new Uint8Array(0))).toThrow('This Sui message is empty');
    expect(() => msgDecoded(new Uint8Array(65_536).fill(0x61))).toThrow('This Sui message is too long');
    expect(() => msgDecoded(enc('hana-id/wallet-record/v1'))).toThrow('This message is in one of Journear Passport’s own signing domains and is never signed');
    expect(() => msgDecoded(enc(`Hi\n${new TextDecoder().decode(signIn('app.example'))}`))).toThrow('Journear signs only readable text on Sui');
    expect(() => msgDecoded(signIn(''))).toThrow('Journear signs only readable text on Sui');
  });
});
