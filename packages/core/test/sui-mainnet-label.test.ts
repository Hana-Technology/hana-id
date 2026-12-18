// M3e: a Sui mainnet send's network row reads "Sui mainnet" (the Tech Lead's wording, 2026-12-18); a testnet send's
// row is unchanged. The row follows the decoded request's network, which is the approval context's (one network
// value), for both a plain SUI send and a token send.
import { describe, expect, it } from 'vitest';
import {
  APPROVAL_KIND,
  type ApprovalSubject,
  type PortRequest,
  SUI_MAINNET_LABEL,
  SUI_TESTNET_LABEL,
  approvalChain,
  approvalContent,
  base64Encode,
  decodeApprovalRequest,
  parsePortRequest,
  suiNetworkLabel,
  summarizeApproval,
  summaryString,
} from './entries.ts';
import { PLAIN, RECIPIENT, USER_ADDRESS } from './sui-fixtures.ts';
import { TESTNET_USDC, tokenSend } from './sui-token-fixtures.ts';

/** Sui mainnet USDC (core's reviewed list; MAINNET_DEMO.sui's). */
const MAINNET_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';

type SuiRequest = Extract<PortRequest, { method: 'sui_signTransaction' }>;
const subjectOf = (bytes: Uint8Array, network: 'testnet' | 'mainnet'): ApprovalSubject => {
  const r = parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { network, transaction: base64Encode(bytes) } }) as SuiRequest;
  return { kind: APPROVAL_KIND[r.method], chain: approvalChain(r), address: USER_ADDRESS, ...approvalContent(r) };
};
const row = (bytes: Uint8Array, network: 'testnet' | 'mainnet') => {
  const d = decodeApprovalRequest(subjectOf(bytes, network));
  expect(d).toMatchObject({ kind: 'sui_tx', network });
  const s = summarizeApproval(d, { address: USER_ADDRESS });
  return { network: summaryString(s.network!, 'Partner'), headline: summaryString(s.headline, 'Partner'), lines: s.lines.map((l) => summaryString(l, 'Partner')) };
};

describe('the Sui network row (M3e)', () => {
  it('the labels: testnet’s unchanged, mainnet’s plain', () => {
    expect(SUI_TESTNET_LABEL).toBe('Sui (test network)');
    expect(SUI_MAINNET_LABEL).toBe('Sui mainnet');
    expect(suiNetworkLabel('testnet')).toBe(SUI_TESTNET_LABEL);
    expect(suiNetworkLabel('mainnet')).toBe(SUI_MAINNET_LABEL);
  });

  it('a plain SUI send: "Sui mainnet" on mainnet, "Sui (test network)" on testnet, the same headline', async () => {
    const bytes = await PLAIN();
    const test = row(bytes, 'testnet');
    const main = row(bytes, 'mainnet');
    expect(test.network).toBe('Sui (test network)');
    expect(main.network).toBe('Sui mainnet');
    expect(main.headline).toBe(test.headline);
    expect(main.headline).toBe(`Partner wants to send 1.5 SUI to ${RECIPIENT}`);
  });

  it('a token send: each network’s own USDC reads as the real token, with its network’s row', async () => {
    const test = row(await tokenSend(), 'testnet');
    expect(test.network).toBe('Sui (test network)');
    expect(test.lines).toEqual([`This is the real USDC token (${TESTNET_USDC}).`]);
    const main = row(await tokenSend({ coinType: MAINNET_USDC }), 'mainnet');
    expect(main.network).toBe('Sui mainnet');
    expect(main.headline).toBe(`Partner wants to send 25 USDC to ${RECIPIENT}`);
    expect(main.lines).toEqual([`This is the real USDC token (${MAINNET_USDC}).`]);
  });

  it('H a mainnet request naming testnet’s USDC is refused by the decoder (sui_other_network), never shown', async () => {
    const bytes = await tokenSend();
    expect(() => decodeApprovalRequest(subjectOf(bytes, 'mainnet'))).toThrow(/another Sui network/u);
  });
});
