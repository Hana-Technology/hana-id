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
  SOLANA_MESSAGE_REFUSALS,
  SOLANA_REFUSALS,
  SOLANA_SDK_MIN,
  approvalChain,
  approvalContent,
  approvalDigest,
  base64Encode,
  decodeApprovalRequest,
  encodeSolanaOffchainMessageV1,
  mainnetOfRequest,
  matchAutoApprovePolicy,
  parsePortReply,
  parsePortRequest,
  solDisplay,
  summarizeApproval,
  summaryString,
  validateAutoApprovePolicy,
} from './entries.ts';
import { base58 } from '@scure/base';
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
    // M3d: mainnet is a context of its own, so the same bytes approved for devnet are not approved for mainnet.
    expect(Buffer.from(approvalDigest({ ...s, context: { solanaNetwork: 'mainnet' }, id: 'x', parentOrigin: 'https://partner.example' })).equals(Buffer.from(a))).toBe(false);
    expect(() => approvalDigest({ ...s, context: { solanaNetwork: 'mainnet-beta' } as never, id: 'x', parentOrigin: 'https://partner.example' })).toThrow();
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

// ---- phase 2a: solana_signMessage ----

type SolanaMessageRequest = Extract<PortRequest, { method: 'solana_signMessage' }>;
const msgReq = (message: Uint8Array): SolanaMessageRequest | null => parsePortRequest({ v: 1, id: 'r1', method: 'solana_signMessage', params: { message: base64Encode(message) } }) as SolanaMessageRequest | null;
const msgSubject = (message: Uint8Array, address = USER_ADDRESS): ApprovalSubject => {
  const r = msgReq(message)!;
  return { kind: APPROVAL_KIND[r.method], chain: approvalChain(r), address, ...approvalContent(r) };
};
const enc = (s: string) => new TextEncoder().encode(s);
const SIWS = (domain: string) => enc(`${domain} wants you to sign in with your Solana account:\n${USER_ADDRESS}\n\nSign in to the app.\n\nNonce: 1234abcd`);

describe('solana_signMessage on the port', () => {
  it('its subject is the bytes as they are, on Solana, with no network', () => {
    const s = msgSubject(enc('Hello'));
    expect(s).toMatchObject({ kind: 'solana_message', chain: 'solana', address: USER_ADDRESS, context: {} });
    expect(Buffer.from(s.bytes).toString()).toBe('Hello');
    // The digest binds every byte.
    const d = (bytes: Uint8Array) => Buffer.from(approvalDigest({ ...s, bytes, id: 'x', parentOrigin: 'https://partner.example' })).toString('hex');
    expect(d(enc('Hello'))).not.toBe(d(enc('Hellp')));
    expect(d(enc('Hello'))).toBe(d(enc('Hello')));
  });

  it('takes an empty message and one over the limit (so the vault can say why it refuses them), and no other keys', () => {
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'solana_signMessage', params: { message: '' } })).not.toBeNull();
    expect(msgReq(new Uint8Array(70_000).fill(0x61))).not.toBeNull();
    expect(approvalContent(parsePortRequest({ v: 1, id: 'r1', method: 'solana_signMessage', params: { message: '' } }) as SolanaMessageRequest).bytes).toHaveLength(0);
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'solana_signMessage', params: { message: base64Encode(enc('hi')), network: 'devnet' } })).toBeNull();
  });

  it('names no network', () => {
    expect(mainnetOfRequest(msgReq(enc('Hello'))!)).toBeNull();
  });

  it('the result: the signer’s canonical address and a base58 64-byte signature', () => {
    const reply = (result: unknown) => parsePortReply({ v: 1, id: 'r1', result }, 'solana_signMessage');
    const sig = base58.encode(new Uint8Array(64).fill(0x11));
    expect(reply({ address: USER_ADDRESS, signature: sig })).not.toBeNull();
    expect(reply({ address: `1${USER_ADDRESS}`, signature: sig })).toBeNull();
    expect(reply({ address: USER_ADDRESS, signature: base58.encode(new Uint8Array(63).fill(0x11)) })).toBeNull();
    expect(reply({ address: USER_ADDRESS, signature: sig, signedMessage: 'aGk=' })).toBeNull();
    expect(reply({ signature: sig })).toBeNull();
  });
});

describe('what the popup decodes for a Solana message', () => {
  it('readable text: shown as text, its hex and length', () => {
    const d = decodeApprovalRequest(msgSubject(enc('Hello')));
    expect(d).toMatchObject({ kind: 'solana_message', message: { text: 'Hello', hex: '0x48656c6c6f', length: 5 }, signable: { form: 'text', text: 'Hello' } });
  });

  it('an off-chain message for the user alone: its body as the text, the hex of the whole', () => {
    const bytes = encodeSolanaOffchainMessageV1([base58.decode(USER_ADDRESS)], 'Approve login');
    const d = decodeApprovalRequest(msgSubject(bytes));
    expect(d).toMatchObject({ kind: 'solana_message', message: { text: 'Approve login', length: bytes.length }, signable: { form: 'offchain', version: 1 } });
  });

  it.each([
    ['empty', new Uint8Array(0), 'solana_message_empty'],
    ['too long', new Uint8Array(65_536).fill(0x61), 'solana_message_too_long'],
    ['not text', Uint8Array.of(0xc3, 0x28), 'solana_message_not_text'],
    ['the user’s transaction', () => messageOf(PLAIN_LEGACY()), 'solana_message_could_be_transaction'],
    ['a hana-id statement', enc('hana-id/wallet-record/v1'), 'solana_message_reserved'],
    ['a version 2 off-chain message', () => Uint8Array.from([0xff, ...enc('solana offchain'), 2, 1, ...base58.decode(USER_ADDRESS), 0x68, 0x69]), 'solana_offchain_unsupported'],
    ['another signer', () => encodeSolanaOffchainMessageV1([OTHER.publicKey.toBytes()], 'Hi'), 'solana_offchain_other_signers'],
  ] as const)('refuses %s, in the rule’s words', (_, bytes, reason) => {
    const b = typeof bytes === 'function' ? bytes() : bytes;
    expect(codeOf(() => decodeApprovalRequest(msgSubject(b)))).toBe(`unsupported: ${SOLANA_MESSAGE_REFUSALS[reason]}`);
  });

  it('refuses a message shown for another address, a non-canonical address and a network context', () => {
    const forMe = encodeSolanaOffchainMessageV1([base58.decode(USER_ADDRESS)], 'Hi');
    expect(codeOf(() => decodeApprovalRequest(msgSubject(forMe, OTHER.publicKey.toBase58())))).toBe(`unsupported: ${SOLANA_MESSAGE_REFUSALS.solana_offchain_other_signers}`);
    expect(codeOf(() => decodeApprovalRequest({ ...msgSubject(enc('Hi')), address: `1${USER_ADDRESS}` }))).toMatch(/^malformed/u);
    expect(codeOf(() => decodeApprovalRequest({ ...msgSubject(enc('Hi')), context: { solanaNetwork: 'devnet' } }))).toMatch(/^malformed/u);
  });
});

describe('the plain summary of a Solana message', () => {
  it('reads as any message: no fee, no network, explainable', () => {
    const s = summarizeApproval(decodeApprovalRequest(msgSubject(enc('Hello'))), { address: USER_ADDRESS, parentOrigin: 'https://app.example' });
    expect(summaryString(s.headline, 'Partner')).toBe('Partner wants you to sign a message');
    expect(s).toMatchObject({ fee: null, network: null, warnings: [], explainable: true });
    expect(s.movements ?? null).toBeNull();
  });

  it('a Sign In With Solana message: the existing sign-in headline, and the existing warning when the site isn’t the app’s', () => {
    const same = summarizeApproval(decodeApprovalRequest(msgSubject(SIWS('app.example'))), { address: USER_ADDRESS, parentOrigin: 'https://app.example' });
    expect(summaryString(same.headline, 'Partner')).toBe('Partner wants you to sign in to app.example');
    expect(same.warnings).toEqual([]);
    const other = summarizeApproval(decodeApprovalRequest(msgSubject(SIWS('https://evil.example'))), { address: USER_ADDRESS, parentOrigin: 'https://app.example' });
    expect(summaryString(other.headline, 'Partner')).toBe('Partner wants you to sign in to evil.example');
    expect(other.warnings.map((w) => [w.code, w.level, summaryString(w.text, 'Partner')])).toEqual([
      ['sign_in_mismatch', 'warning', 'This app is at app.example, but the message signs you in to evil.example. Sign only if you mean to sign in to evil.example.'],
    ]);
    // The same words as EVM's sign-in (EIP-4361), and never Ethereum's first line on Solana.
    const evmLine = summarizeApproval(decodeApprovalRequest(msgSubject(enc('app.example wants you to sign in with your Ethereum account:\nx'))), { address: USER_ADDRESS, parentOrigin: 'https://app.example' });
    expect(summaryString(evmLine.headline, 'Partner')).toBe('Partner wants you to sign a message');
  });

  const signIn = (bytes: Uint8Array, origin = 'https://app.example') => {
    const s = summarizeApproval(decodeApprovalRequest(msgSubject(bytes)), { address: USER_ADDRESS, parentOrigin: origin });
    return { headline: summaryString(s.headline, 'P'), warnings: s.warnings.map((w) => w.code) };
  };
  const line = (domain: string, end = '\n') => enc(`${domain} wants you to sign in with your Solana account:${end}${USER_ADDRESS}\n\nNonce: 1`);

  it.each([
    ['a CRLF first line', line('evil.example', '\r\n'), 'evil.example'],
    ['an underscore in the domain', line('evil_site.example'), 'evil_site.example'],
    ['a non-ASCII domain', line('аpp.example'), 'аpp.example'],
    ['a scheme', line('https://evil.example'), 'evil.example'],
    ['a port the page doesn’t have', line('app.example:8443'), 'app.example:8443'],
    ['another case', line('App.Example'), 'App.Example'],
    ['a path', line('app.example/login'), 'app.example/login'],
    ['spaces before the domain', line('see app.example'), 'see app.example'],
  ])('a sign-in with %s gets the sign-in headline and the amber line', (_, bytes, domain) => {
    expect(signIn(bytes)).toEqual({ headline: `P wants you to sign in to ${domain}`, warnings: ['sign_in_mismatch'] });
  });

  it('a sign-in exactly for the page’s host (its port included) gets no amber line, CRLF or not, http or https', () => {
    expect(signIn(line('app.example', '\r\n'))).toEqual({ headline: 'P wants you to sign in to app.example', warnings: [] });
    expect(signIn(line('http://app.example'))).toEqual({ headline: 'P wants you to sign in to app.example', warnings: [] });
    expect(signIn(line('app.example:8443'), 'https://app.example:8443')).toEqual({ headline: 'P wants you to sign in to app.example:8443', warnings: [] });
  });

  it('a sign-in naming no site (empty, a bare https://, only spaces) never reaches the window, even for the user’s address', () => {
    for (const domain of ['', 'https://', '   ']) {
      const bytes = enc(`${domain} wants you to sign in with your Solana account:\n${USER_ADDRESS}\n\nNonce: 1`);
      expect(codeOf(() => decodeApprovalRequest(msgSubject(bytes))), JSON.stringify(domain)).toBe(`unsupported: ${SOLANA_MESSAGE_REFUSALS.solana_message_not_text}`);
    }
  });

  it('a sign-in for another address (or none) never reaches the window: refused in the rule’s words, CRLF or not', () => {
    for (const bytes of [
      enc(`app.example wants you to sign in with your Solana account:\n${OTHER.publicKey.toBase58()}\n\nNonce: 1`),
      enc(`app.example wants you to sign in with your Solana account:\r\n${OTHER.publicKey.toBase58()}\r\n\r\nNonce: 1`),
      enc('app.example wants you to sign in with your Solana account:'),
      // Detected loosely: the header on a later line, a space after the colon, another case.
      enc(`Hello\napp.example wants you to sign in with your Solana account:\n${USER_ADDRESS}`),
      enc(`app.example wants you to sign in with your Solana account: \n${OTHER.publicKey.toBase58()}`),
      enc(`app.example wants you to sign in with your Solana Account:\n${OTHER.publicKey.toBase58()}`),
    ]) {
      expect(codeOf(() => decodeApprovalRequest(msgSubject(bytes)))).toBe(`unsupported: ${SOLANA_MESSAGE_REFUSALS.solana_sign_in_other_address}`);
    }
  });

  it('an off-chain message whose body is a sign-in: the same sign-in headline', () => {
    const body = new TextDecoder().decode(SIWS('app.example'));
    const s = summarizeApproval(decodeApprovalRequest(msgSubject(encodeSolanaOffchainMessageV1([base58.decode(USER_ADDRESS)], body))), { address: USER_ADDRESS, parentOrigin: 'https://app.example' });
    expect(summaryString(s.headline, 'Partner')).toBe('Partner wants you to sign in to app.example');
  });
});

describe('auto-approve never covers a Solana message', () => {
  it('solana_message is never auto-approved, and the matcher misses it as never_covered', () => {
    expect(NEVER_AUTO_APPROVED_KINDS.has('solana_message')).toBe(true);
    const policy = validateAutoApprovePolicy(policyJson());
    if (!policy.ok) throw new Error('policy');
    expect(matchAutoApprovePolicy(policy.policy, msgSubject(enc('Hello')), { usage: null, nowMs: Date.UTC(2026, 11, 16) })).toMatchObject({ ok: false, reason: 'never_covered' });
  });
});
