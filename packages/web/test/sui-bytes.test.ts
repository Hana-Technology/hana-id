// The web tests' hand-written Sui bytes decode, with core's strict decoder, to the plain send they claim.
import { decodeSuiTransactionData, suiPlainSend } from '@hana-id/core';
import { describe, expect, it } from 'vitest';
import { coin, suiSend } from './sui-bytes.ts';

const ME = `0x${'05'.repeat(32)}`;

describe('suiSend', () => {
  it('is a plain send core reads as one', () => {
    const r = suiPlainSend(decodeSuiTransactionData(suiSend(ME, { mist: 9n, coins: [coin(0x11), coin(0x12, 3n)] })), ME, 'testnet');
    expect(r).toMatchObject({ ok: true, send: { mist: 9n, to: `0x${'ab'.repeat(32)}`, gasCoins: [coin(0x11), coin(0x12, 3n)] } });
  });

  it('its variants are the refusals they claim', () => {
    const reason = (b: Uint8Array) => {
      const r = suiPlainSend(decodeSuiTransactionData(b), ME, 'testnet');
      return r.ok ? 'ok' : r.reason;
    };
    expect(reason(suiSend(ME, { moveCall: true }))).toBe('sui_move_call');
    expect(reason(suiSend(ME, { gasOwner: `0x${'09'.repeat(32)}` }))).toBe('sui_sponsored');
    expect(reason(suiSend(ME, { mist: 0n }))).toBe('sui_zero_amount');
    expect(reason(suiSend(ME, { to: ME }))).toBe('sui_send_to_self');
  });
});
