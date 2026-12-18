// Sui approvals, phase 1 (D1095): the port's sui_signTransaction, its approval subject and digest, what the popup
// decodes (only a plain SUI send from the subject's address), its plain summary and "What changes" row, the network
// rule, and that no auto-approve policy covers it. Phase 2a (D1112): sui_signPersonalMessage the same way, and its
// sign-in line.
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
import { SUI_MESSAGE_REFUSALS, signSuiPersonalMessage, signSuiTransfer } from '../src/sui/index.ts';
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
    // M3e: mainnet is a context of its own, so the same bytes approved for testnet are not approved for mainnet.
    const a = approvalDigest({ ...s, id: 'x', parentOrigin: 'https://partner.example' });
    expect(Buffer.from(approvalDigest({ ...s, context: { suiNetwork: 'mainnet' }, id: 'x', parentOrigin: 'https://partner.example' })).equals(Buffer.from(a))).toBe(false);
    expect(() => approvalDigest({ ...s, context: { suiNetwork: 'mainnet-beta' } as never, id: 'x', parentOrigin: 'https://partner.example' })).toThrow();
  });

  it('takes testnet or (M3e) mainnet only, base64 only, nothing else in the params', () => {
    expect(req(PLAIN_BYTES())).not.toBeNull();
    expect(req(PLAIN_BYTES(), 'mainnet')).not.toBeNull();
    for (const network of ['Mainnet', 'mainnet-beta', 'devnet', 'localnet', null, 'sui:testnet']) expect(req(PLAIN_BYTES(), network)).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { transaction: base64Encode(PLAIN_BYTES()) } })).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { network: 'testnet', transaction: 'not base64!' } })).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { network: 'testnet', transaction: base64Encode(PLAIN_BYTES()), sender: USER_ADDRESS } })).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { network: 'testnet', transaction: base64Encode(new Uint8Array(16 * 1024 + 1)) } })).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { network: 'testnet', transaction: PLAIN_BYTES() } })).toBeNull();
  });

  it('a testnet request names no mainnet; a mainnet one names Sui mainnet (M3e: the vault refuses it outside the staff demo)', () => {
    expect(mainnetOfRequest(req(PLAIN_BYTES())!)).toBeNull();
    expect(mainnetOfRequest(req(PLAIN_BYTES(), 'mainnet')!)).toEqual({ chain: 'sui', network: 'mainnet' });
  });

  it('the result: the bytes, a 97-byte Ed25519 serialized signature and the digest, nothing else', () => {
    const good = signSuiTransfer(USER_SEED, PLAIN_BYTES(), 'testnet');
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
    expect(d).toMatchObject({ kind: 'sui_tx', network: 'testnet', send: 'sui', transfer: { from: USER_ADDRESS, to: RECIPIENT, mist: 1_500_000_000n, gasBudget: 5_000_000n } });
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

// ---- phase 2a: sui_signPersonalMessage (D1112) ----

type SuiMessageRequest = Extract<PortRequest, { method: 'sui_signPersonalMessage' }>;
const msgReq = (message: Uint8Array): SuiMessageRequest | null =>
  parsePortRequest({ v: 1, id: 'r1', method: 'sui_signPersonalMessage', params: { message: base64Encode(message) } }) as SuiMessageRequest | null;
const msgSubject = (message: Uint8Array, address = USER_ADDRESS): ApprovalSubject => {
  const r = msgReq(message)!;
  return { kind: APPROVAL_KIND[r.method], chain: approvalChain(r), address, ...approvalContent(r) };
};
const enc = (s: string) => new TextEncoder().encode(s);
const signInText = (domain: string, end = '\n', address = USER_ADDRESS) => enc(`${domain} wants you to sign in with your Sui account:${end}${address}\n\nSign in to the app.\n\nNonce: 1234abcd`);

describe('sui_signPersonalMessage on the port', () => {
  it('its subject is the bytes as they are, on Sui, with no network; the digest binds every byte', () => {
    const s = msgSubject(enc('Hello'));
    expect(s).toMatchObject({ kind: 'sui_message', chain: 'sui', address: USER_ADDRESS, context: {} });
    expect(Buffer.from(s.bytes).toString()).toBe('Hello');
    const d = (bytes: Uint8Array) => Buffer.from(approvalDigest({ ...s, bytes, id: 'x', parentOrigin: 'https://partner.example' })).toString('hex');
    expect(d(enc('Hello'))).not.toBe(d(enc('Hellp')));
    expect(d(enc('Hello'))).toBe(d(enc('Hello')));
  });

  it('takes an empty message and one over the limit (so the vault can say why it refuses them), and no other keys', () => {
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signPersonalMessage', params: { message: '' } })).not.toBeNull();
    expect(msgReq(new Uint8Array(70_000).fill(0x61))).not.toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signPersonalMessage', params: { message: base64Encode(enc('hi')), network: 'testnet' } })).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signPersonalMessage', params: { message: 'not base64!' } })).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signPersonalMessage', params: {} })).toBeNull();
  });

  it('names no network', () => {
    expect(mainnetOfRequest(msgReq(enc('Hello'))!)).toBeNull();
  });

  it('the result: the signer’s canonical Sui address and a 97-byte Ed25519 serialized signature, nothing else', () => {
    const good = signSuiPersonalMessage(USER_SEED, enc('Hello'));
    const reply = (result: unknown) => parsePortReply({ v: 1, id: 'r1', result }, 'sui_signPersonalMessage');
    expect(reply(good)).not.toBeNull();
    expect(reply({ ...good, bytes: 'SGVsbG8=' })).toBeNull();
    expect(reply({ signature: good.signature })).toBeNull();
    expect(reply({ ...good, address: USER_ADDRESS.toUpperCase().replace('0X', '0x') })).toBeNull();
    expect(reply({ ...good, signature: base64Encode(new Uint8Array(96)) })).toBeNull();
    const secp = Uint8Array.from(Buffer.from(good.signature, 'base64'));
    secp[0] = 1;
    expect(reply({ ...good, signature: base64Encode(secp) })).toBeNull();
  });
});

describe('what the popup decodes for a Sui message', () => {
  it('readable text: shown as text, its hex and length', () => {
    expect(decodeApprovalRequest(msgSubject(enc('Hello')))).toEqual({ kind: 'sui_message', message: { text: 'Hello', hex: '0x48656c6c6f', length: 5 } });
  });

  it.each([
    ['empty', new Uint8Array(0), 'sui_message_empty'],
    ['too long', new Uint8Array(65_536).fill(0x61), 'sui_message_too_long'],
    ['not text', Uint8Array.of(0xc3, 0x28), 'sui_message_not_text'],
    ['a blank-looking character', enc('Pay⠀evil'), 'sui_message_not_text'],
    ['a hana-id statement', enc('hana-id/wallet-record/v1'), 'sui_message_reserved'],
    ['a sign-in header not on line 1', enc(`Hi\n${new TextDecoder().decode(signInText('app.example'))}`), 'sui_message_not_text'],
    ['a sign-in with no domain', signInText(''), 'sui_message_not_text'],
    ['a sign-in for another address (D1120)', signInText('app.example', '\n', OTHER_ADDRESS), 'sui_sign_in_other_address'],
    ['a sign-in for the user’s address in capitals', signInText('app.example', '\n', USER_ADDRESS.toUpperCase()), 'sui_sign_in_other_address'],
    ['a sign-in for the user’s address with a space after it', signInText('app.example', '\n', `${USER_ADDRESS} `), 'sui_sign_in_other_address'],
  ] as const)('refuses %s, in the rule’s words', (_, bytes, reason) => {
    expect(codeOf(() => decodeApprovalRequest(msgSubject(bytes)))).toBe(`unsupported: ${SUI_MESSAGE_REFUSALS[reason]}`);
  });

  it('refuses a non-canonical address and a network context', () => {
    expect(codeOf(() => decodeApprovalRequest({ ...msgSubject(enc('Hi')), address: USER_ADDRESS.slice(0, -1) }))).toMatch(/^malformed/u);
    expect(codeOf(() => decodeApprovalRequest({ ...msgSubject(enc('Hi')), context: { suiNetwork: 'testnet' } }))).toMatch(/^malformed/u);
  });
});

describe('the plain summary of a Sui message', () => {
  const summary = (bytes: Uint8Array, origin = 'https://app.example') => summarizeApproval(decodeApprovalRequest(msgSubject(bytes)), { address: USER_ADDRESS, parentOrigin: origin });

  it('reads as any message: the existing headline, no fee, no network, explainable', () => {
    const s = summary(enc('Hello'));
    expect(summaryString(s.headline, 'Partner')).toBe('Partner wants you to sign a message');
    expect(s).toMatchObject({ fee: null, network: null, warnings: [], explainable: true });
    expect(s.movements ?? null).toBeNull();
  });

  it('a Sui sign-in: the existing sign-in line "{App} wants you to sign in to {site}", no warning for the page’s own host', () => {
    for (const bytes of [signInText('app.example'), signInText('app.example', '\r\n'), signInText('https://app.example')]) {
      const s = summary(bytes);
      expect(summaryString(s.headline, 'Partner')).toBe('Partner wants you to sign in to app.example');
      expect(s.warnings).toEqual([]);
    }
    const port = summary(signInText('app.example:8443'), 'https://app.example:8443');
    expect([summaryString(port.headline, 'P'), port.warnings]).toEqual(['P wants you to sign in to app.example:8443', []]);
  });

  it.each([
    ['another site', 'evil.example', 'evil.example'],
    ['another site with a scheme', 'https://evil.example', 'evil.example'],
    ['another port', 'app.example:8443', 'app.example:8443'],
    ['another case', 'App.Example', 'App.Example'],
    ['a look-alike letter', 'аpp.example', 'аpp.example'],
    ['a path', 'app.example/login', 'app.example/login'],
    ['words before the domain', 'see app.example', 'see app.example'],
  ])('a Sui sign-in for %s: the sign-in line and the existing amber warning', (_, domain, shown) => {
    const s = summary(signInText(domain));
    expect(summaryString(s.headline, 'Partner')).toBe(`Partner wants you to sign in to ${shown}`);
    expect(s.warnings.map((w) => [w.code, w.level, summaryString(w.text, 'Partner')])).toEqual([
      ['sign_in_mismatch', 'warning', `This app is at app.example, but the message signs you in to ${shown}. Sign only if you mean to sign in to ${shown}.`],
    ]);
  });

  it('never reads another chain’s sign-in line as a Sui sign-in', () => {
    expect(summaryString(summary(enc('app.example wants you to sign in with your Ethereum account:\nx')).headline, 'P')).toBe('P wants you to sign a message');
    expect(summaryString(summary(enc(`app.example wants you to sign in with your Solana account:\n${USER_ADDRESS}`)).headline, 'P')).toBe('P wants you to sign a message');
  });
});

describe('auto-approve never covers a Sui message', () => {
  it('sui_message is never auto-approved, and the matcher misses it as never_covered', () => {
    expect(NEVER_AUTO_APPROVED_KINDS.has('sui_message')).toBe(true);
    const policy = validateAutoApprovePolicy(policyJson());
    if (!policy.ok) throw new Error('policy');
    expect(matchAutoApprovePolicy(policy.policy, msgSubject(enc('Hello')), { usage: null, nowMs: Date.UTC(2026, 11, 16) })).toMatchObject({ ok: false, reason: 'never_covered' });
  });
});
