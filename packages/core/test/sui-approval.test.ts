// Sui approvals, phase 1 (D1095): the port's sui_signTransaction, its approval subject and digest, what the popup
// decodes (only a plain SUI send from the subject's address), its plain summary and "What changes" row, the network
// rule, and that no auto-approve policy covers it.
import { describe, expect, it } from 'vitest';
import {
  APPROVAL_KIND,
  type ApprovalSubject,
  DecodeError,
  NEVER_AUTO_APPROVED_KINDS,
  type PortRequest,
  SUI_REFUSALS,
  SUI_SDK_MIN,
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
  suiDisplay,
  summarizeApproval,
  summaryString,
  validateAutoApprovePolicy,
} from './entries.ts';
import { policyJson } from './policy-fixtures.ts';
import { OTHER_ADDRESS, PLAIN, PLAIN_BYTES, RECIPIENT, USER_ADDRESS, build, sendShape } from './sui-fixtures.ts';
import { signSuiTransfer } from '../src/sui/index.ts';
import { USER_SEED } from './sui-fixtures.ts';

type SuiRequest = Extract<PortRequest, { method: 'sui_signTransaction' }>;
const req = (transaction: Uint8Array, network: unknown = 'testnet'): SuiRequest | null =>
  parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { network, transaction: base64Encode(transaction) } }) as SuiRequest | null;
const subjectOf = (bytes: Uint8Array, address = USER_ADDRESS): ApprovalSubject => {
  const r = req(bytes)!;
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

describe('sui_signTransaction on the port', () => {
  it('its subject is the transaction bytes, on Sui, bound to testnet', async () => {
    const bytes = await PLAIN();
    expect(Buffer.from(bytes).equals(Buffer.from(PLAIN_BYTES()))).toBe(true);
    const s = subjectOf(bytes);
    expect(s).toMatchObject({ kind: 'sui_tx', chain: 'sui', address: USER_ADDRESS, context: { suiNetwork: 'testnet' } });
    expect(Buffer.from(s.bytes).equals(Buffer.from(bytes))).toBe(true);
    expect(approvalDigest({ ...s, id: 'x', parentOrigin: 'https://partner.example' })).toHaveLength(32);
    expect(() => approvalDigest({ ...s, context: { suiNetwork: 'mainnet' } as never, id: 'x', parentOrigin: 'https://partner.example' })).toThrow();
  });

  it('takes testnet only, base64 only, nothing else in the params', () => {
    expect(req(PLAIN_BYTES())).not.toBeNull();
    for (const network of ['mainnet', 'devnet', 'localnet', null, 'sui:testnet']) expect(req(PLAIN_BYTES(), network)).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { transaction: base64Encode(PLAIN_BYTES()) } })).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { network: 'testnet', transaction: 'not base64!' } })).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { network: 'testnet', transaction: base64Encode(PLAIN_BYTES()), sender: USER_ADDRESS } })).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { network: 'testnet', transaction: base64Encode(new Uint8Array(16 * 1024 + 1)) } })).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { network: 'testnet', transaction: PLAIN_BYTES() } })).toBeNull();
  });

  it('names no mainnet: testnet is the only network the port takes', () => {
    expect(mainnetOfRequest(req(PLAIN_BYTES())!)).toBeNull();
  });

  it('the result: the bytes, a 97-byte Ed25519 serialized signature and the digest, nothing else', () => {
    const good = signSuiTransfer(USER_SEED, PLAIN_BYTES());
    const reply = (result: unknown) => parsePortReply({ v: 1, id: 'r1', result }, 'sui_signTransaction');
    expect(reply(good)).not.toBeNull();
    expect(reply({ ...good, extra: 1 })).toBeNull();
    expect(reply({ bytes: good.bytes, signature: good.signature })).toBeNull();
    expect(reply({ ...good, signature: base64Encode(new Uint8Array(96)) })).toBeNull();
    const secp = Uint8Array.from(Buffer.from(good.signature, 'base64'));
    secp[0] = 1;
    expect(reply({ ...good, signature: base64Encode(secp) })).toBeNull();
    expect(reply({ ...good, digest: 'x' })).toBeNull();
  });

  it('SUI_SDK_MIN is the next SDK, as Solana’s', () => {
    expect(SUI_SDK_MIN).toBe('0.9.0');
    expect(SUI_SDK_MIN).toBe(SOLANA_SDK_MIN);
  });
});

describe('what the popup decodes', () => {
  it('a plain send', () => {
    const d = decodeApprovalRequest(subjectOf(PLAIN_BYTES()));
    expect(d).toMatchObject({ kind: 'sui_tx', network: 'testnet', send: { from: USER_ADDRESS, to: RECIPIENT, mist: 1_500_000_000n, gasBudget: 5_000_000n } });
  });

  it('refuses a Move call, sponsored gas and another sender, in the rule’s words', async () => {
    const call = await build((tx) => tx.moveCall({ target: '0x2::coin::zero', typeArguments: ['0x2::sui::SUI'] }));
    const sponsored = await PLAIN({ gasOwner: OTHER_ADDRESS });
    expect(codeOf(() => decodeApprovalRequest(subjectOf(call)))).toBe(`unsupported: ${SUI_REFUSALS.sui_move_call}`);
    expect(codeOf(() => decodeApprovalRequest(subjectOf(sponsored)))).toBe(`unsupported: ${SUI_REFUSALS.sui_sponsored}`);
    expect(codeOf(() => decodeApprovalRequest(subjectOf(PLAIN_BYTES(), OTHER_ADDRESS)))).toBe(`unsupported: ${SUI_REFUSALS.sui_other_sender}`);
  });

  it('refuses a short-form address, trailing bytes and a Sui subject without its network', () => {
    const s = subjectOf(PLAIN_BYTES());
    expect(codeOf(() => decodeApprovalRequest({ ...s, address: USER_ADDRESS.toUpperCase().replace('0X', '0x') }))).toMatch(/^malformed/u);
    expect(codeOf(() => decodeApprovalRequest({ ...s, bytes: Uint8Array.from([...s.bytes, 0]) }))).toMatch(/^malformed/u);
    expect(codeOf(() => decodeApprovalRequest({ ...s, context: {} as never }))).toMatch(/^malformed/u);
    expect(codeOf(() => decodeApprovalRequest({ ...s, kind: 'raw', context: {} }))).toMatch(/^malformed/u);
  });
});

describe('the plain summary', () => {
  it('reads as Solana’s plain send: the amount to the recipient, "Up to" the gas budget, the test network; the card row', () => {
    const d = decodeApprovalRequest(subjectOf(PLAIN_BYTES()));
    const s = summarizeApproval(d, { address: USER_ADDRESS });
    expect(summaryString(s.headline, 'Partner')).toBe(`Partner wants to send 1.5 SUI to ${RECIPIENT}`);
    expect(summaryString(s.fee!, 'Partner')).toBe('Up to 0.005 SUI');
    expect(summaryString(s.network!, 'Partner')).toBe('Sui (test network)');
    expect(s.warnings).toEqual([]);
    expect(s.explainable).toBe(true);
    expect(s.movements).toEqual([{ direction: 'out', chain: 'sui', token: { kind: 'native', symbol: 'SUI' }, amount: '1.5', unit: 'SUI', counterparty: RECIPIENT, basis: 'exact' }]);
  });

  it('shows amounts as the window shows any', async () => {
    expect(suiDisplay(1n)).toBe('less than 0.000001 SUI');
    expect(suiDisplay(1_000n)).toBe('0.000001 SUI');
    const d = decodeApprovalRequest(subjectOf(await build(sendShape(1_500n))));
    expect(summaryString(summarizeApproval(d, { address: USER_ADDRESS }).headline, 'P')).toBe(`P wants to send about 0.000002 SUI to ${RECIPIENT}`);
  });
});

describe('auto-approve never covers Sui', () => {
  it('sui_tx is never auto-approved', () => {
    expect(NEVER_AUTO_APPROVED_KINDS.has('sui_tx')).toBe(true);
  });

  it('the matcher misses it as never_covered', () => {
    const policy = validateAutoApprovePolicy(policyJson());
    if (!policy.ok) throw new Error('policy');
    expect(matchAutoApprovePolicy(policy.policy, subjectOf(PLAIN_BYTES()), { usage: null, nowMs: Date.UTC(2026, 11, 16) })).toMatchObject({ ok: false, reason: 'never_covered' });
  });
});
