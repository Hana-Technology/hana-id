// @vitest-environment happy-dom
// The approval popup's Sui token send (phase 3a): built only from the popup's own decode; a listed token in Solana's
// token send's words ("Send 25 USDC to …", the real-token line naming the type, a "Real USDC, checked by Journear"
// row), an unlisted one in units, a copy of a listed name with the amber copy line, the recipient whole in its row,
// "Up to" the gas budget as the fee, and in the fold: To, Token (the whole type), Amount, "Coins used" (each coin's id,
// the one new string), Max fee and Transaction ID. No big "Sends" figure (as any token send). No jargon above the fold.
import { decodeApprovalRequest } from '@hana-id/core/decode';
import { suiTransactionDigest } from '@hana-id/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { dom } from '../../src/auth/dom.ts';
import { SUI_COINS_USED, amountHeadline, renderApproval } from '../../src/auth/render-approval.ts';
import { jargonWatch, shownText } from './plain-words.ts';
import { TESTNET_USDC, type SuiTokenOver, coin, suiTokenSend } from '../sui-bytes.ts';

const ME = `0x${'05'.repeat(32)}`;
const TO = `0x${'06'.repeat(32)}`;
const UNLISTED = `0x${'c0'.repeat(32)}::points::POINTS`;
const COPY = `0x${'de'.repeat(32)}::usdc::USDC`;
const COINS = [coin(0x21), coin(0x22), coin(0x23)];
const bytes = (over: SuiTokenOver = {}) => suiTokenSend(ME, { to: TO, tokenCoins: COINS, ...over });
const decoded = (over: SuiTokenOver = {}) => decodeApprovalRequest({ kind: 'sui_tx', chain: 'sui', address: ME, context: { suiNetwork: 'testnet' }, bytes: bytes(over) });

const plain = jargonWatch();
function view(over: SuiTokenOver = {}): HTMLElement {
  const el = renderApproval(dom(document), decoded(over), 'Partner App', { envNetwork: 'testnet', testApp: true, address: ME });
  document.body.replaceChildren(el);
  plain(el);
  return el;
}
const short = `${TO.slice(0, 6)}…${TO.slice(-4)}`;

describe('renderApproval: a Sui token send', () => {
  beforeEach(() => document.body.replaceChildren());

  it('a listed token: the amount and symbol to the recipient, the real-token line, the checked row, the fee, the test network', () => {
    const el = view();
    const text = shownText(el)!;
    expect(text).toContain(`Send 25 USDC to ${short}`);
    expect(text).toContain('This is the real USDC token (');
    expect(text).toContain('Real USDC, checked by Journear');
    expect(text).toContain(`To${TO}`);
    expect(text).toContain('Up to 0.005 SUI');
    expect(text).toContain('Sui (test network)');
    expect(amountHeadline(decoded())).toBeNull();
  });

  it('the fold: the recipient, the whole type, the amount in units, each coin used, the max fee and the transaction id', () => {
    const el = view();
    const details = el.querySelector<HTMLDetailsElement>('details.request-details')!;
    expect(details.open).toBe(false);
    const folded = details.textContent ?? '';
    expect(folded).toContain('Sui transaction');
    expect(folded).toContain(`To${TO}`);
    expect(folded).toContain(`Token${TESTNET_USDC}`);
    expect(folded).toContain('Amount25 USDC (25000000 units)');
    expect(folded).toContain(`${SUI_COINS_USED}${COINS.map((c) => c.objectId).join('')}`);
    expect(folded).toContain('Max fee0.005 SUI (5000000 MIST)');
    expect(folded).toContain(`Transaction ID${suiTransactionDigest(bytes())}`);
    expect(SUI_COINS_USED).toBe('Coins used');
  });

  it('the coins are never above the fold', () => {
    const el = view();
    el.querySelector('details.request-details')!.remove();
    const above = el.textContent ?? '';
    for (const c of COINS) expect(above).not.toContain(c.objectId);
  });

  it('an unlisted token: units of an unlisted token, the unlisted line, the "Unlisted token" row; units only in the fold', () => {
    const el = view({ coinType: UNLISTED });
    const text = shownText(el)!;
    expect(text).toContain(`Send 25,000,000 units of an unlisted token to ${short}`);
    expect(text).toContain('so it can’t tell what 25,000,000 units are worth. Check the amount in Partner App first.');
    expect(text).toContain('Unlisted token');
    expect(text).toContain('Not on Journear’s list');
    expect(text).not.toContain('It may be a copy');
    expect(el.querySelector('details.request-details')?.textContent).toContain('Amount25000000 units');
  });

  it('a copy of USDC: unlisted, with the amber copy line naming the whole type', () => {
    const el = view({ coinType: COPY });
    const text = shownText(el)!;
    expect(text).toContain('units of an unlisted token');
    expect(text).toContain('This is not the USDC Journear knows (');
    expect(text).toContain('It may be a copy.');
    expect(el.querySelector('.alert-warning, [class*="warning"]')).not.toBeNull();
  });

  it.each([`0x${'de'.repeat(32)}::USDC::Coin`, `0x${'de'.repeat(32)}::token::USD_C`, `0x${'de'.repeat(32)}::token::_USDC_`])('a copy by its module or with `_` (%s): the amber copy line', (type) => {
    const text = shownText(view({ coinType: type }))!;
    expect(text).toContain('units of an unlisted token');
    expect(text).toContain('This is not the USDC Journear knows (0xdede…');
    expect(text).toContain('It may be a copy.');
  });

  it('the fee from the SUI address balance (no gas coin) reads the same', () => {
    const text = shownText(view({ gasCoins: [], validDuring: true }))!;
    expect(text).toContain(`Send 25 USDC to ${short}`);
    expect(text).toContain('Up to 0.005 SUI');
  });
});
