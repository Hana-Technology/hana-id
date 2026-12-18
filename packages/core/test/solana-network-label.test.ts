// The approval window's network row for a Solana transaction follows the network its approval context names (the Tech
// Lead's words, 2026-12-18): devnet stays "Solana (test network)"; mainnet, which only the staff mainnet demo signs,
// is "Solana mainnet" (the demo's red banner says it is real money). Both shapes: a plain SOL send and a token send.
import { PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { type ApprovalSubject, decodeApprovalRequest, summarizeApproval, summaryString } from './entries.ts';
import { PLAIN_LEGACY, USER_ADDRESS, messageOf } from './solana-fixtures.ts';
import { TOKEN_SEND_LEGACY } from './solana-token-fixtures.ts';

const MAINNET_USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');

const subject = (wire: Uint8Array, network: 'devnet' | 'mainnet'): ApprovalSubject => ({ kind: 'solana_tx', chain: 'solana', address: USER_ADDRESS, context: { solanaNetwork: network }, bytes: messageOf(wire) });
const label = (wire: Uint8Array, network: 'devnet' | 'mainnet'): string => {
  const s = summarizeApproval(decodeApprovalRequest(subject(wire, network)), { address: USER_ADDRESS });
  return summaryString(s.network!, 'Partner');
};

describe('the Solana network row, by network', () => {
  it.each([
    ['a plain SOL send', () => PLAIN_LEGACY(), () => PLAIN_LEGACY()],
    ['a USDC send', () => TOKEN_SEND_LEGACY(), () => TOKEN_SEND_LEGACY({ mint: MAINNET_USDC })],
  ])('%s: devnet is "Solana (test network)", mainnet is "Solana mainnet"', (_name, devnet, mainnet) => {
    expect(label(devnet(), 'devnet')).toBe('Solana (test network)');
    expect(label(mainnet(), 'mainnet')).toBe('Solana mainnet');
  });

  it('the same plain bytes take their label from the context, never from the bytes (a Solana message names no network)', () => {
    const wire = PLAIN_LEGACY();
    expect(label(wire, 'devnet')).not.toBe(label(wire, 'mainnet'));
  });
});
