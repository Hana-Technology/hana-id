// Solana phase 3a (D1113): a token send through the port, the popup's decode (`send: 'token'`, never a plain send's
// `transfer`), its summary in the approved words (listed: "25 USDC" and the real-token line; unlisted: units and the
// unlisted line) and its "What changes" row, which names the recipient's wallet, never a token account.
import { describe, expect, it } from 'vitest';
import {
  APPROVAL_KIND,
  type ApprovalSubject,
  DecodeError,
  NEVER_AUTO_APPROVED_KINDS,
  type PortRequest,
  SOLANA_TRANSACTION_REFUSALS,
  approvalChain,
  approvalContent,
  base64Encode,
  decodeApprovalRequest,
  knownSolanaToken,
  matchAutoApprovePolicy,
  parsePortRequest,
  summarizeApproval,
  summaryString,
  validateAutoApprovePolicy,
} from './entries.ts';
import { policyJson } from './policy-fixtures.ts';
import { PLAIN_LEGACY, USER_ADDRESS, legacyWire, v0Wire } from './solana-fixtures.ts';
import { EURC, NATIVE_MINT, RECIPIENT, TOKEN_2022_PROGRAM_ID, TOKEN_SEND_LEGACY, UNLISTED, USDC, USER, ata, tokenSendIxs } from './solana-token-fixtures.ts';

type SolanaRequest = Extract<PortRequest, { method: 'solana_signTransaction' }>;
const subjectOf = (wire: Uint8Array, address = USER_ADDRESS): ApprovalSubject => {
  const r = parsePortRequest({ v: 1, id: 'r1', method: 'solana_signTransaction', params: { network: 'devnet', transaction: base64Encode(wire) } }) as SolanaRequest;
  return { kind: APPROVAL_KIND[r.method], chain: approvalChain(r), address, ...approvalContent(r) };
};
const codeOf = (f: () => unknown): string => {
  try {
    f();
    return 'no error';
  } catch (e) {
    return e instanceof DecodeError ? `${e.code}: ${e.message}` : `other: ${(e as Error).message}`;
  }
};
const P = 'Partner';
const say = (t: Parameters<typeof summaryString>[0]) => summaryString(t, P);

describe('what the popup decodes', () => {
  it.each([
    ['legacy', () => TOKEN_SEND_LEGACY()],
    ['v0', () => v0Wire(tokenSendIxs())],
  ])('a %s token send: send "token", the recipient from the bytes, both token accounts', (_, build) => {
    const d = decodeApprovalRequest(subjectOf(build()));
    expect(d).toMatchObject({
      kind: 'solana_tx',
      send: 'token',
      network: 'devnet',
      tokenSend: { from: USER_ADDRESS, to: RECIPIENT.toBase58(), mint: USDC.toBase58(), source: ata(USDC, USER.publicKey).toBase58(), destination: ata(USDC, RECIPIENT).toBase58(), amount: 25_000_000n, decimals: 6, feeLamports: 5000n },
    });
    expect('transfer' in d).toBe(false);
  });

  it('a plain SOL send is still send "sol", with no tokenSend', () => {
    const d = decodeApprovalRequest(subjectOf(PLAIN_LEGACY()));
    expect(d).toMatchObject({ kind: 'solana_tx', send: 'sol', transfer: { lamports: 500_000_000n } });
    expect('tokenSend' in d).toBe(false);
  });

  it.each([
    ['Token-2022', () => TOKEN_SEND_LEGACY({ program: TOKEN_2022_PROGRAM_ID }), 'solana_token_2022'],
    ['wrapped SOL', () => TOKEN_SEND_LEGACY({ mint: NATIVE_MINT, decimals: 9 }), 'solana_token_wrapped_sol'],
    ['a bare TransferChecked', () => legacyWire([tokenSendIxs()[1]!]), 'solana_token_no_recipient'],
    ['the mint as the recipient', () => TOKEN_SEND_LEGACY({ to: USDC }), 'solana_token_bad_recipient'],
    ['USDC with other decimals', () => TOKEN_SEND_LEGACY({ decimals: 2 }), 'solana_token_wrong_decimals'],
    ['0 units', () => TOKEN_SEND_LEGACY({ amount: 0n }), 'solana_token_zero_amount'],
    ['to oneself', () => TOKEN_SEND_LEGACY({ to: USER.publicKey }), 'solana_token_send_to_self'],
  ] as const)('refuses %s, in the rule’s words', (_, build, reason) => {
    expect(codeOf(() => decodeApprovalRequest(subjectOf(build())))).toBe(`unsupported: ${SOLANA_TRANSACTION_REFUSALS[reason]}`);
  });

  it('the user’s token send is refused when shown as someone else’s', () => {
    expect(codeOf(() => decodeApprovalRequest(subjectOf(TOKEN_SEND_LEGACY(), RECIPIENT.toBase58())))).toBe(`unsupported: ${SOLANA_TRANSACTION_REFUSALS.solana_other_fee_payer}`);
  });
});

describe('the summary and the card (plan section 2.1, existing words)', () => {
  it('a listed token: "25 USDC" to the recipient, the real-token line with the mint, the exact fee, the card row', () => {
    const s = summarizeApproval(decodeApprovalRequest(subjectOf(TOKEN_SEND_LEGACY())), { address: USER_ADDRESS });
    expect(say(s.headline)).toBe(`Partner wants to send 25 USDC to ${RECIPIENT.toBase58()}`);
    expect(s.lines.map(say)).toEqual([`This is the real USDC token (${USDC.toBase58()}).`]);
    expect(say(s.fee!)).toBe('0.000005 SOL');
    expect(say(s.network!)).toBe('Solana (test network)');
    expect(s.warnings).toEqual([]);
    expect(s.explainable).toBe(true);
    expect(s.movements).toEqual([{ direction: 'out', chain: 'solana', token: { kind: 'listed', symbol: 'USDC', id: USDC.toBase58() }, amount: '25', unit: 'USDC', counterparty: RECIPIENT.toBase58(), basis: 'exact' }]);
  });

  it('EURC, and a fraction rounded as every amount is', () => {
    const s = summarizeApproval(decodeApprovalRequest(subjectOf(TOKEN_SEND_LEGACY({ mint: EURC, amount: 1_500_000n }))), { address: USER_ADDRESS });
    expect(say(s.headline)).toBe(`Partner wants to send 1.5 EURC to ${RECIPIENT.toBase58()}`);
    expect(s.movements?.[0]).toMatchObject({ token: { kind: 'listed', symbol: 'EURC' }, amount: '1.5', unit: 'EURC' });
  });

  it('an unlisted token: units only (never the bytes’ decimals), the unlisted line with the mint, an "Unlisted token" row', () => {
    const s = summarizeApproval(decodeApprovalRequest(subjectOf(TOKEN_SEND_LEGACY({ mint: UNLISTED, decimals: 6 }))), { address: USER_ADDRESS });
    expect(say(s.headline)).toBe(`Partner wants to send 25,000,000 units of an unlisted token to ${RECIPIENT.toBase58()}`);
    expect(s.lines.map(say)).toEqual([`Journear doesn’t know this token (${UNLISTED.toBase58()}), so it can’t tell what 25,000,000 units are worth. Check the amount in Partner first.`]);
    expect(s.movements).toEqual([{ direction: 'out', chain: 'solana', token: { kind: 'unlisted', id: UNLISTED.toBase58() }, amount: '25,000,000', unit: 'units', counterparty: RECIPIENT.toBase58(), basis: 'exact' }]);
    const one = summarizeApproval(decodeApprovalRequest(subjectOf(TOKEN_SEND_LEGACY({ mint: UNLISTED, amount: 1n, decimals: 0 }))), { address: USER_ADDRESS });
    expect(say(one.headline)).toBe(`Partner wants to send 1 unit of an unlisted token to ${RECIPIENT.toBase58()}`);
  });

  it('the card and the headline never name a token account', () => {
    const s = summarizeApproval(decodeApprovalRequest(subjectOf(TOKEN_SEND_LEGACY())), { address: USER_ADDRESS });
    const all = [s.headline, ...s.lines].map(say).join(' ');
    expect(all).not.toContain(ata(USDC, RECIPIENT).toBase58());
    expect(all).not.toContain(ata(USDC, USER.publicKey).toBase58());
  });

  it('knownSolanaToken: devnet only', () => {
    expect(knownSolanaToken('devnet', USDC.toBase58())).toMatchObject({ symbol: 'USDC', decimals: 6 });
    expect(knownSolanaToken('mainnet', EURC.toBase58())).toBeNull();
  });
});

describe('auto-approve never covers a token send', () => {
  it('solana_tx stays never auto-approved, and the matcher misses a token send as never_covered', () => {
    expect(NEVER_AUTO_APPROVED_KINDS.has('solana_tx')).toBe(true);
    const policy = validateAutoApprovePolicy(policyJson());
    if (!policy.ok) throw new Error('policy');
    expect(matchAutoApprovePolicy(policy.policy, subjectOf(TOKEN_SEND_LEGACY()), { usage: null, nowMs: Date.UTC(2026, 11, 16) })).toMatchObject({ ok: false, reason: 'never_covered' });
  });
});
