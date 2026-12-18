// The hand-written token-send bytes (sui-bytes.ts suiTokenSend) are what core's rule reads as the one shape (or, for
// the library's shape, refuses as naming no type): so the web tests exercise the real rule.
import { SUI_TESTNET_CHAIN_IDENTIFIER, decodeSuiTransactionData, suiTransaction } from '@hana-id/core';
import { describe, expect, it } from 'vitest';
import { TESTNET_USDC, coin, suiTokenSend } from './sui-bytes.ts';

const ME = `0x${'05'.repeat(32)}`;
const read = (b: Uint8Array) => suiTransaction(decodeSuiTransactionData(b), ME, 'testnet');

describe('suiTokenSend (test bytes)', () => {
  it('one coin and two coins read as the token send they say', () => {
    for (const tokenCoins of [[coin(0x21)], [coin(0x21), coin(0x22)]]) {
      const r = read(suiTokenSend(ME, { tokenCoins }));
      expect(r.ok && r.send === 'token' && r.tokenSend).toMatchObject({ coinType: TESTNET_USDC, amount: 25_000_000n, to: `0x${'ab'.repeat(32)}`, coins: tokenCoins.map((c) => ({ objectId: c.objectId })) });
    }
  });

  it('the empty payment with ValidDuring testnet; the library shape refused as naming no type', () => {
    const r = read(suiTokenSend(ME, { gasCoins: [], validDuring: true }));
    expect(r.ok && r.send === 'token' && r.tokenSend.feeFromBalance).toBe(true);
    expect(SUI_TESTNET_CHAIN_IDENTIFIER).toHaveLength(44);
    const lib = read(suiTokenSend(ME, { libraryShape: true, tokenCoins: [coin(0x21), coin(0x22)] }));
    expect(lib.ok ? 'ok' : lib.reason).toBe('sui_token_no_type');
  });
});
