// @vitest-environment happy-dom
// The approval popup's Solana token send (phase 3a, D1113): built only from the popup's own decode; a listed token in
// the EVM token send's words ("Send 25 USDC to …", the real-token line, a "Real USDC, checked by Journear" row), an
// unlisted one in units, the recipient's wallet whole in its row, and the two token accounts only in the fold
// ("Token account", "Recipient’s token account"). No big "Sends" figure (as an EVM or Stellar token send).
import { decodeApprovalRequest } from '@hana-id/core/decode';
import { base58 } from '@scure/base';
import { sha256, utf8, solanaTokenAccount } from '@hana-id/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { dom } from '../../src/auth/dom.ts';
import { amountHeadline, renderApproval } from '../../src/auth/render-approval.ts';
import { DEVNET_USDC, type TokenSendOver, tokenSendMessage } from '../vault/solana-token-message.ts';
import { jargonWatch, shownText } from './plain-words.ts';

const ME = base58.encode(new Uint8Array(32).fill(5));
const TO = base58.encode(new Uint8Array(32).fill(6));
const BLOCKHASH = new Uint8Array(32).fill(7);
const UNLISTED = base58.encode(sha256(utf8('a mint on no list')));
const decoded = (over: TokenSendOver = {}) => decodeApprovalRequest({ kind: 'solana_tx', chain: 'solana', address: ME, context: { solanaNetwork: 'devnet' }, bytes: tokenSendMessage(ME, TO, BLOCKHASH, over) });

const plain = jargonWatch();
function view(over: TokenSendOver = {}): HTMLElement {
  const el = renderApproval(dom(document), decoded(over), 'Partner App', { envNetwork: 'testnet', testApp: true, address: ME });
  document.body.replaceChildren(el);
  plain(el);
  return el;
}

describe('renderApproval: a Solana token send', () => {
  beforeEach(() => document.body.replaceChildren());

  it('a listed token: the amount and symbol to the recipient, the real-token line, the checked row, the fee, the test network', () => {
    const el = view();
    const text = shownText(el)!;
    expect(text).toContain(`Send 25 USDC to ${TO.slice(0, 6)}…${TO.slice(-4)}`);
    expect(text).toContain(`This is the real USDC token (`);
    expect(text).toContain('Real USDC, checked by Journear');
    expect(text).toContain(`To${TO}`);
    expect(text).toContain('0.000005 SOL');
    expect(text).toContain('Solana (test network)');
    expect(amountHeadline(decoded())).toBeNull();
  });

  it('the fold: the recipient, the mint, the amount in units, both token accounts and the block hash', () => {
    const el = view();
    const details = el.querySelector<HTMLDetailsElement>('details.request-details')!;
    expect(details.open).toBe(false);
    const folded = details.textContent ?? '';
    expect(folded).toContain('Solana transaction');
    expect(folded).toContain(`To${TO}`);
    expect(folded).toContain(`Token${DEVNET_USDC}`);
    expect(folded).toContain('Amount25 USDC (25000000 units)');
    expect(folded).toContain(`Token account${solanaTokenAccount(ME, DEVNET_USDC)}`);
    expect(folded).toContain(`Recipient’s token account${solanaTokenAccount(TO, DEVNET_USDC)}`);
    expect(folded).toContain(`Block hash${base58.encode(BLOCKHASH)}`);
  });

  it('the token accounts are never above the fold', () => {
    const el = view();
    const details = el.querySelector('details.request-details')!;
    details.remove();
    const above = el.textContent ?? '';
    expect(above).not.toContain(solanaTokenAccount(TO, DEVNET_USDC) as string);
    expect(above).not.toContain(solanaTokenAccount(ME, DEVNET_USDC) as string);
  });

  it('an unlisted token: units of an unlisted token, the unlisted line, the "Unlisted token" row; units only in the fold', () => {
    const el = view({ mint: UNLISTED, decimals: 9 });
    const text = shownText(el)!;
    expect(text).toContain(`Send 25,000,000 units of an unlisted token to ${TO.slice(0, 6)}…${TO.slice(-4)}`);
    expect(text).toContain('so it can’t tell what 25,000,000 units are worth. Check the amount in Partner App first.');
    expect(text).toContain('Unlisted token');
    expect(text).toContain('Not on Journear’s list');
    expect(el.querySelector('details.request-details')?.textContent).toContain('Amount25000000 units');
  });
});
