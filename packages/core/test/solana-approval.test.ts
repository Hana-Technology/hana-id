// Solana approvals, phase 1 (D1095): the port's solana_signTransaction, its approval subject and digest, what the popup
// decodes (only a plain SOL send from the subject's address), its plain summary and "What changes" row, the network
// rule, and that no auto-approve policy covers it.
import { describe, expect, it } from 'vitest';
import {
  APPROVAL_KIND,
  type ApprovalSubject,
  DecodeError,
  NEVER_AUTO_APPROVED_KINDS,
  type PortRequest,
  SOLANA_REFUSALS,
  SOLANA_SDK_MIN,
  approvalChain,
  approvalContent,
  approvalDigest,
  base64Encode,
  decodeApprovalRequest,
  mainnetOfRequest,
  matchAutoApprovePolicy,
  parsePortReply,
  parsePortRequest,
  solDisplay,
  summarizeApproval,
  summaryString,
  validateAutoApprovePolicy,
} from './entries.ts';
import { policyJson } from './policy-fixtures.ts';
import { OTHER, PLAIN_LEGACY, PLAIN_V0, RECIPIENT, USER_ADDRESS, legacyWire, memo, messageOf, transfer, v0Wire, lookupTable } from './solana-fixtures.ts';

type SolanaRequest = Extract<PortRequest, { method: 'solana_signTransaction' }>;
const req = (transaction: Uint8Array, network: unknown = 'devnet'): SolanaRequest | null =>
  parsePortRequest({ v: 1, id: 'r1', method: 'solana_signTransaction', params: { network, transaction: base64Encode(transaction) } }) as SolanaRequest | null;
const subjectOf = (wire: Uint8Array, address = USER_ADDRESS): ApprovalSubject => {
  const r = req(wire)!;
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

describe('solana_signTransaction on the port', () => {
  it('its subject is the message, on Solana, bound to devnet', () => {
    const wire = PLAIN_LEGACY();
    const s = subjectOf(wire);
    expect(s).toMatchObject({ kind: 'solana_tx', chain: 'solana', address: USER_ADDRESS, context: { solanaNetwork: 'devnet' } });
    expect(Buffer.from(s.bytes).equals(Buffer.from(messageOf(wire)))).toBe(true);
    // The digest binds the network: the same bytes under another context are another approval.
    const a = approvalDigest({ ...s, id: 'x', parentOrigin: 'https://partner.example' });
    expect(() => approvalDigest({ ...s, context: { solanaNetwork: 'mainnet' } as never, id: 'x', parentOrigin: 'https://partner.example' })).toThrow();
    expect(a).toHaveLength(32);
  });

  it('a transaction that doesn’t decode has no subject (the vault answers invalid_request)', () => {
    const r = req(Uint8Array.of(1, 2, 3))!;
    expect(r).not.toBeNull();
    expect(() => approvalContent(r)).toThrow(DecodeError);
  });

  it('names no mainnet: devnet is the only network the port takes', () => {
    expect(mainnetOfRequest(req(PLAIN_LEGACY())!)).toBeNull();
    expect(req(PLAIN_LEGACY(), 'mainnet-beta')).toBeNull();
  });

  it('the result: a base58 64-byte signature and a base64 transaction', () => {
    const sig = '5'.repeat(87);
    const reply = (result: unknown) => parsePortReply({ v: 1, id: 'r1', result }, 'solana_signTransaction');
    expect(reply({ signature: 'z'.repeat(88), signedTransaction: base64Encode(PLAIN_LEGACY()) })).toBeNull(); // over 64 bytes
    expect(reply({ signature: sig.slice(0, 10), signedTransaction: base64Encode(PLAIN_LEGACY()) })).toBeNull();
    expect(reply({ signature: '2'.repeat(87), signedTransaction: base64Encode(PLAIN_LEGACY()), extra: 1 })).toBeNull();
    // A real one (64 bytes of 0x11).
    const real = Buffer.alloc(64, 0x11);
    const b58 = (() => {
      const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
      let n = BigInt(`0x${real.toString('hex')}`);
      let out = '';
      while (n > 0n) {
        out = A[Number(n % 58n)] + out;
        n /= 58n;
      }
      return out;
    })();
    expect(reply({ signature: b58, signedTransaction: base64Encode(PLAIN_LEGACY()) })).not.toBeNull();
  });

  it('SOLANA_SDK_MIN is the next SDK', () => {
    expect(SOLANA_SDK_MIN).toBe('0.9.0');
  });
});

describe('what the popup decodes', () => {
  it.each([
    ['legacy', PLAIN_LEGACY],
    ['v0', PLAIN_V0],
  ])('%s plain send', (_, build) => {
    const d = decodeApprovalRequest(subjectOf(build()));
    expect(d).toMatchObject({ kind: 'solana_tx', network: 'devnet', transfer: { from: USER_ADDRESS, to: RECIPIENT.toBase58(), lamports: 500_000_000n, feeLamports: 5000n } });
  });

  it.each([
    ['another program', () => legacyWire([memo('hi')]), SOLANA_REFUSALS.solana_other_program],
    ['two instructions', () => legacyWire([transfer(1), memo('hi')]), SOLANA_REFUSALS.solana_not_one_instruction],
    ['a lookup table', () => v0Wire([transfer(1)], [lookupTable([RECIPIENT])]), SOLANA_REFUSALS.solana_lookup_tables],
    ['another fee payer', () => legacyWire([transfer(1)], OTHER.publicKey), SOLANA_REFUSALS.solana_other_fee_payer],
  ])('refuses %s, in the rule’s words', (_, build, words) => {
    expect(codeOf(() => decodeApprovalRequest(subjectOf(build())))).toBe(`unsupported: ${words}`);
  });

  it('refuses the user’s send shown as someone else’s, and a non-canonical address', () => {
    expect(codeOf(() => decodeApprovalRequest(subjectOf(PLAIN_LEGACY(), OTHER.publicKey.toBase58())))).toBe(`unsupported: ${SOLANA_REFUSALS.solana_other_fee_payer}`);
    expect(codeOf(() => decodeApprovalRequest({ ...subjectOf(PLAIN_LEGACY()), address: `1${USER_ADDRESS}` }))).toMatch(/^malformed/u);
  });

  it('refuses bytes that aren’t a message (trailing bytes) and a Solana subject without its network', () => {
    const s = subjectOf(PLAIN_LEGACY());
    expect(codeOf(() => decodeApprovalRequest({ ...s, bytes: Uint8Array.from([...s.bytes, 0]) }))).toMatch(/^malformed/u);
    expect(codeOf(() => decodeApprovalRequest({ ...s, context: {} as never }))).toMatch(/^malformed/u);
  });
});

describe('the plain summary', () => {
  it('reads as the EVM plain send: the amount to the recipient, the exact fee, the test network; the card row', () => {
    const d = decodeApprovalRequest(subjectOf(PLAIN_LEGACY()));
    const s = summarizeApproval(d, { address: USER_ADDRESS });
    expect(summaryString(s.headline, 'Partner')).toBe(`Partner wants to send 0.5 SOL to ${RECIPIENT.toBase58()}`);
    expect(summaryString(s.fee!, 'Partner')).toBe('0.000005 SOL');
    expect(summaryString(s.network!, 'Partner')).toBe('Solana (test network)');
    expect(s.warnings).toEqual([]);
    expect(s.explainable).toBe(true);
    expect(s.movements).toEqual([{ direction: 'out', chain: 'solana', token: { kind: 'native', symbol: 'SOL' }, amount: '0.5', unit: 'SOL', counterparty: RECIPIENT.toBase58(), basis: 'exact' }]);
  });

  it('shows amounts as the window shows any: exact up to 6 decimals, "about" rounded up beyond', () => {
    expect(solDisplay(1n)).toBe('less than 0.000001 SOL');
    expect(solDisplay(1_000n)).toBe('0.000001 SOL');
    expect(solDisplay(1_234_567_890_123n)).toBe('about 1,234.567891 SOL');
    const d = decodeApprovalRequest(subjectOf(legacyWire([transfer(1_500n)])));
    expect(summaryString(summarizeApproval(d, { address: USER_ADDRESS }).headline, 'P')).toBe(`P wants to send about 0.000002 SOL to ${RECIPIENT.toBase58()}`);
  });
});

describe('auto-approve never covers Solana', () => {
  it('solana_tx is never auto-approved', () => {
    expect(NEVER_AUTO_APPROVED_KINDS.has('solana_tx')).toBe(true);
  });

  it('the matcher misses it as never_covered', () => {
    const policy = validateAutoApprovePolicy(policyJson());
    if (!policy.ok) throw new Error('policy');
    expect(matchAutoApprovePolicy(policy.policy, subjectOf(PLAIN_LEGACY()), { usage: null, nowMs: Date.UTC(2026, 11, 16) })).toMatchObject({ ok: false, reason: 'never_covered' });
  });
});
