import { createHash } from 'node:crypto';
import { bytesToHex } from '@noble/hashes/utils';
import { serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  APPROVAL_KINDS,
  type ApprovalDigestInput,
  type ApprovalSubject,
  DecodeError,
  approvalContextString,
  approvalDigest,
  approvalDigestPreimage,
  approvalKindChain,
  approvalKindContext,
  decodeApprovalRequest,
  digestsEqual,
  rawSigningWarning,
  validateApprovalSubject,
} from './entries.ts';
import { PASSPHRASE, POOL, USER, addr, authPreimageBytes, invocation, paymentOp, txBytes } from './stellar-fixtures.ts';

const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';

const base: ApprovalDigestInput = {
  id: '0123456789abcdef0123456789abcdef',
  kind: 'stellar_tx',
  chain: 'stellar',
  address: 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7',
  parentOrigin: 'https://app.example',
  context: { networkPassphrase: 'Test SDF Network ; September 2015' },
  bytes: new Uint8Array([1, 2, 3, 4, 5]),
};

/** An independent implementation of the layout, with Node's Buffer and crypto. */
function referenceDigest(i: ApprovalDigestInput): string {
  const s = (v: string) => {
    const b = Buffer.from(v, 'utf8');
    const len = Buffer.alloc(4);
    len.writeUInt32LE(b.length);
    return Buffer.concat([len, b]);
  };
  const ctx =
    'networkPassphrase' in i.context ? i.context.networkPassphrase : 'chainId' in i.context ? String(i.context.chainId) : '';
  const len = Buffer.alloc(4);
  len.writeUInt32LE(i.bytes.length);
  return createHash('sha256')
    .update(
      Buffer.concat([
        Buffer.from('hana-id/approve/v1'),
        s(i.id),
        s(i.kind),
        s(i.chain),
        s(i.address),
        s(i.parentOrigin),
        s(ctx),
        len,
        Buffer.from(i.bytes),
      ]),
    )
    .digest('hex');
}

describe('approval digest', () => {
  it('matches the frozen vector and an independent implementation', () => {
    // Frozen: a change here changes what every approval popup returns.
    expect(bytesToHex(approvalDigest(base))).toBe('a11469a8133f107e5bb9c5e255762593000beae91c0dacde5a48ca9b774a8bee');
    expect(bytesToHex(approvalDigest(base))).toBe(referenceDigest(base));
    const evm: ApprovalDigestInput = {
      ...base,
      kind: 'evm_tx',
      chain: 'evm',
      address: EVM_USER,
      context: { chainId: 8453 },
    };
    expect(bytesToHex(approvalDigest(evm))).toBe(referenceDigest(evm));
    // Typed data (like messages and raw) binds an empty context string.
    const typed: ApprovalDigestInput = { ...evm, kind: 'eip712', context: {} };
    expect(bytesToHex(approvalDigest(typed))).toBe(referenceDigest(typed));
  });

  it('starts with the domain and ends with the length-prefixed bytes', () => {
    const pre = approvalDigestPreimage(base);
    expect(Buffer.from(pre.subarray(0, 18)).toString()).toBe('hana-id/approve/v1');
    expect(Array.from(pre.subarray(pre.length - 9))).toEqual([5, 0, 0, 0, 1, 2, 3, 4, 5]);
  });

  it('changes when any bound field changes, the context alone included', () => {
    const d0 = bytesToHex(approvalDigest(base));
    const variants: ApprovalDigestInput[] = [
      { ...base, id: 'ffffffffffffffffffffffffffffffff' },
      { ...base, kind: 'stellar_auth_entry' },
      { ...base, address: 'GBBBB' },
      { ...base, parentOrigin: 'https://evil.example' },
      { ...base, context: { networkPassphrase: 'Public Global Stellar Network ; September 2015' } },
      { ...base, bytes: new Uint8Array([1, 2, 3, 4, 6]) },
      { ...base, bytes: new Uint8Array([1, 2, 3, 4, 5, 0]) },
    ];
    const digests = variants.map((v) => bytesToHex(approvalDigest(v)));
    expect(new Set([d0, ...digests]).size).toBe(variants.length + 1);
    // Length prefixes keep field boundaries: moving a character between id and kind changes the digest.
    const shifted = { ...base, id: `${base.id}s`, kind: 'tellar_tx' as never };
    expect(() => approvalDigest(shifted)).toThrow(); // and an unknown kind is refused outright
  });

  it('compares digests in constant time', () => {
    const d = approvalDigest(base);
    expect(digestsEqual(d, approvalDigest(base))).toBe(true);
    expect(digestsEqual(d, approvalDigest({ ...base, id: 'x' }))).toBe(false);
    expect(digestsEqual(d, d.subarray(0, 31))).toBe(false);
    expect(digestsEqual(d, 'abc' as never)).toBe(false);
  });
});

describe('approval subject validation', () => {
  it('pairs every kind with its chain', () => {
    expect(APPROVAL_KINDS.map((k) => [k, approvalKindChain(k)])).toEqual([
      ['stellar_tx', 'stellar'],
      ['stellar_auth_entry', 'stellar'],
      ['stellar_message', 'stellar'],
      ['evm_tx', 'evm'],
      ['personal_sign', 'evm'],
      ['eip712', 'evm'],
      ['raw', null],
      ['near_tx', 'near'],
      ['near_message', 'near'],
      ['near_delegate', 'near'],
      ['evm_sponsored', 'evm'],
      ['solana_tx', 'solana'],
      ['solana_message', 'solana'],
      ['sui_tx', 'sui'],
      ['sui_message', 'sui'],
    ]);
  });

  it.each([
    ['a kind on the wrong chain', { ...base, chain: 'evm', context: { chainId: 1 } }],
    ['an unknown kind', { ...base, kind: 'eth_sign' }],
    ['an unknown chain', { ...base, chain: 'aptos' }],
    ['a Sui kind on Stellar', { ...base, kind: 'sui_tx', context: { suiNetwork: 'testnet' } }],
    ['a Sui transaction without its network', { ...base, kind: 'sui_tx', chain: 'sui', context: {} }],
    // Sui mainnet is a valid context since M3e (the vault decides who may sign one): solsui-mainnet-pins.test.ts.
    ['a Sui transaction on Mainnet', { ...base, kind: 'sui_tx', chain: 'sui', context: { suiNetwork: 'Mainnet' } }],
    ['a Solana network on a Sui transaction', { ...base, kind: 'sui_tx', chain: 'sui', context: { solanaNetwork: 'devnet' } }],
    ['a raw Sui request', { ...base, kind: 'raw', chain: 'sui', context: {}, bytes: new Uint8Array(32) }],
    ['a Solana kind on Stellar', { ...base, kind: 'solana_tx', context: { solanaNetwork: 'devnet' } }],
    ['a Solana transaction without its network', { ...base, kind: 'solana_tx', chain: 'solana', context: {} }],
    // Solana mainnet is a valid context since M3d (the vault decides who may sign one): solsui-mainnet-pins.test.ts.
    ['a Solana transaction on mainnet-beta', { ...base, kind: 'solana_tx', chain: 'solana', context: { solanaNetwork: 'mainnet-beta' } }],
    ['a Solana transaction on testnet', { ...base, kind: 'solana_tx', chain: 'solana', context: { solanaNetwork: 'testnet' } }],
    ['a NEAR network on a Solana transaction', { ...base, kind: 'solana_tx', chain: 'solana', context: { nearNetwork: 'testnet' } }],
    ['a raw Solana request', { ...base, kind: 'raw', chain: 'solana', context: {}, bytes: new Uint8Array(32) }],
    ['a Solana message with a network', { ...base, kind: 'solana_message', chain: 'solana', context: { solanaNetwork: 'devnet' } }],
    ['a Solana message on Stellar', { ...base, kind: 'solana_message', context: {} }],
    ['an EVM context on Stellar', { ...base, context: { chainId: 1 } }],
    ['extra context keys', { ...base, context: { networkPassphrase: 'x', chainId: 1 } }],
    ['an empty passphrase', { ...base, context: { networkPassphrase: '' } }],
    ['a zero chain ID', { ...base, kind: 'evm_tx', chain: 'evm', context: { chainId: 0 } }],
    ['a fractional chain ID', { ...base, kind: 'evm_tx', chain: 'evm', context: { chainId: 1.5 } }],
    ['an empty address', { ...base, address: '' }],
    ['an address with a lone surrogate', { ...base, address: `G${String.fromCharCode(0xd800)}` }],
    ['bytes as an array', { ...base, bytes: [1, 2] }],
    ['oversize bytes', { ...base, bytes: new Uint8Array(192 * 1024 + 1) }],
    [
      'a raw EVM request that is not 32 bytes',
      { ...base, kind: 'raw', chain: 'evm', context: {}, bytes: new Uint8Array(31) },
    ],
    ['an empty raw Stellar request', { ...base, kind: 'raw', context: {}, bytes: new Uint8Array() }],
    ['a raw Stellar request over 4 KiB', { ...base, kind: 'raw', context: {}, bytes: new Uint8Array(4097) }],
    ['a transaction without its context', { ...base, context: {} }],
    ['an EVM transaction without its chain ID', { ...base, kind: 'evm_tx', chain: 'evm', context: {} }],
    ['a context on a Stellar message', { ...base, kind: 'stellar_message' }],
    ['a context on raw', { ...base, kind: 'raw' }],
    ['a chain ID on personal_sign', { ...base, kind: 'personal_sign', chain: 'evm', context: { chainId: 1 } }],
    ['a chain ID on typed data', { ...base, kind: 'eip712', chain: 'evm', context: { chainId: 1 } }],
    ['a context that is not an object', { ...base, kind: 'eip712', chain: 'evm', context: null }],
    ['a NEAR transaction without its network', { ...base, kind: 'near_tx', chain: 'near', context: {} }],
    ['a NEAR transaction on another network', { ...base, kind: 'near_tx', chain: 'near', context: { nearNetwork: 'betanet' } }],
    ['a NEAR network on a Stellar transaction', { ...base, context: { nearNetwork: 'testnet' } }],
    ['a passphrase on a NEAR delegate action', { ...base, kind: 'near_delegate', chain: 'near', context: { networkPassphrase: 'x' } }],
    ['a network on a NEAR message', { ...base, kind: 'near_message', chain: 'near', context: { nearNetwork: 'testnet' } }],
    ['a NEAR kind on Stellar', { ...base, kind: 'near_tx', context: { nearNetwork: 'testnet' } }],
    ['a raw NEAR request', { ...base, kind: 'raw', chain: 'near', context: {}, bytes: new Uint8Array(32) }],
  ])('refuses %s', (_, subject) => {
    expect(() => validateApprovalSubject(subject as never)).toThrow();
    expect(() => approvalDigest(subject as never)).toThrow();
  });

  it('refuses an empty id or parent origin', () => {
    expect(() => approvalDigest({ ...base, id: '' })).toThrow();
    expect(() => approvalDigest({ ...base, parentOrigin: '' })).toThrow();
  });

  it('renders the context string', () => {
    expect(approvalContextString('stellar', { networkPassphrase: PASSPHRASE })).toBe(PASSPHRASE);
    expect(approvalContextString('evm', { chainId: 8453 })).toBe('8453');
    expect(approvalContextString('evm', {})).toBe('');
    expect(approvalContextString('stellar', {})).toBe('');
    expect(approvalContextString('near', { nearNetwork: 'testnet' })).toBe('near:testnet');
    expect(approvalContextString('near', { nearNetwork: 'mainnet' })).toBe('near:mainnet');
    expect(approvalContextString('near', {})).toBe('');
    expect(approvalContextString('solana', { solanaNetwork: 'devnet' })).toBe('solana:devnet');
    expect(approvalContextString('solana', {})).toBe('');
    expect(approvalContextString('sui', { suiNetwork: 'testnet' })).toBe('sui:testnet');
    expect(() => approvalContextString('sui', { solanaNetwork: 'devnet' } as never)).toThrow();
    expect(approvalContextString('sui', { suiNetwork: 'mainnet' })).toBe('sui:mainnet');
    expect(() => approvalContextString('sui', { suiNetwork: 'mainnet-beta' } as never)).toThrow();
    expect(() => approvalContextString('solana', { nearNetwork: 'testnet' } as never)).toThrow();
  });

  it('gives each kind its context: passphrase, chain ID or none', () => {
    expect(APPROVAL_KINDS.map((k) => [k, approvalKindContext(k)])).toEqual([
      ['stellar_tx', 'networkPassphrase'],
      ['stellar_auth_entry', 'networkPassphrase'],
      ['stellar_message', 'none'],
      ['evm_tx', 'chainId'],
      ['personal_sign', 'none'],
      ['eip712', 'none'],
      ['raw', 'none'],
      ['near_tx', 'nearNetwork'],
      ['near_message', 'none'],
      ['near_delegate', 'nearNetwork'],
      ['evm_sponsored', 'chainId'],
      ['solana_tx', 'solanaNetwork'],
      ['solana_message', 'none'],
      ['sui_tx', 'suiNetwork'],
      ['sui_message', 'none'],
    ]);
  });

  it('words the raw warning as the spec does', () => {
    expect(rawSigningWarning('Stellar', 'Acme')).toBe(
      "Raw signing can authorize any transaction, authorization or message on Stellar. Journear can't tell what this is. Only approve if you trust Acme completely.",
    );
  });
});

describe('decodeApprovalRequest', () => {
  const evmTx = (chainId: number) =>
    Buffer.from(
      serializeTransaction({
        type: 'eip1559',
        chainId,
        nonce: 1,
        maxFeePerGas: 1n,
        maxPriorityFeePerGas: 1n,
        gas: 21000n,
        to: EVM_USER,
        value: 1n,
      }).slice(2),
      'hex',
    );
  const typedData = (chainId: number) =>
    new TextEncoder().encode(
      JSON.stringify({
        types: { EIP712Domain: [{ name: 'chainId', type: 'uint256' }], M: [{ name: 'a', type: 'uint8' }] },
        primaryType: 'M',
        domain: { chainId },
        message: { a: 1 },
      }),
    );
  const evm = (kind: 'evm_tx' | 'eip712' | 'personal_sign', bytes: Uint8Array, chainId = 8453): ApprovalSubject => ({
    kind,
    chain: 'evm',
    address: EVM_USER,
    context: kind === 'evm_tx' ? { chainId } : {},
    bytes,
  });
  const stellar = (
    kind: 'stellar_tx' | 'stellar_auth_entry' | 'stellar_message' | 'raw',
    bytes: Uint8Array,
    networkPassphrase = PASSPHRASE,
  ): ApprovalSubject => ({
    kind,
    chain: 'stellar',
    address: USER,
    context: kind === 'stellar_message' || kind === 'raw' ? {} : { networkPassphrase },
    bytes,
  });

  it('decodes each kind', () => {
    expect(decodeApprovalRequest(stellar('stellar_tx', txBytes([paymentOp()])))).toMatchObject({
      kind: 'stellar_tx',
      networkPassphrase: PASSPHRASE,
      envelope: { envelope: 'tx' },
    });
    expect(
      decodeApprovalRequest(stellar('stellar_auth_entry', authPreimageBytes(invocation(POOL, 'f', [addr(USER)])))),
    ).toMatchObject({
      kind: 'stellar_auth_entry',
      preimage: { invocation: { function: { contract: POOL } } },
    });
    expect(decodeApprovalRequest(stellar('stellar_message', new TextEncoder().encode('hi')))).toMatchObject({
      message: { text: 'hi' },
    });
    expect(decodeApprovalRequest(evm('evm_tx', evmTx(8453)))).toMatchObject({
      kind: 'evm_tx',
      chainId: 8453,
      tx: { chainId: 8453n },
    });
    expect(decodeApprovalRequest(evm('eip712', typedData(8453)))).toMatchObject({
      kind: 'eip712',
      chainId: 8453,
      view: { primaryType: 'M' },
    });
    // Typed data names its own chain (the request has no context to compare it with), or none.
    expect(decodeApprovalRequest(evm('eip712', typedData(1)))).toMatchObject({ chainId: 1 });
    const noChain = new TextEncoder().encode(
      JSON.stringify({ types: { EIP712Domain: [{ name: 'name', type: 'string' }], M: [] }, primaryType: 'M', domain: { name: 'x' }, message: {} }),
    );
    expect(decodeApprovalRequest(evm('eip712', noChain))).toMatchObject({ kind: 'eip712', chainId: null });
    expect(decodeApprovalRequest(evm('personal_sign', new TextEncoder().encode('Sign in')))).toMatchObject({
      message: { text: 'Sign in' },
    });
  });

  it('refuses bytes for another chain or network than the context', () => {
    const code = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return (e as DecodeError).code;
      }
      return 'no error';
    };
    expect(code(() => decodeApprovalRequest(evm('evm_tx', evmTx(1))))).toBe('network_mismatch');
    const auth = authPreimageBytes(invocation(POOL, 'f', []));
    expect(
      code(() =>
        decodeApprovalRequest(stellar('stellar_auth_entry', auth, 'Public Global Stellar Network ; September 2015')),
      ),
    ).toBe('network_mismatch');
    expect(code(() => decodeApprovalRequest(evm('eip712', new Uint8Array([0xff]))))).toBe('malformed');
    expect(code(() => decodeApprovalRequest({ ...evm('evm_tx', evmTx(8453)), chain: 'stellar' } as never))).toBe(
      'malformed',
    );
  });

  it('never decodes raw bytes, even when they are a valid transaction', () => {
    const tx = txBytes([paymentOp()]);
    expect(decodeApprovalRequest(stellar('raw', tx))).toEqual({
      kind: 'raw',
      chain: 'stellar',
      hex: `0x${Buffer.from(tx).toString('hex')}`,
    });
    const digest = new Uint8Array(32).fill(0xab);
    expect(
      decodeApprovalRequest({ kind: 'raw', chain: 'evm', address: EVM_USER, context: {}, bytes: digest }),
    ).toEqual({
      kind: 'raw',
      chain: 'evm',
      hex: `0x${'ab'.repeat(32)}`,
    });
  });

  it('throws only DecodeError', () => {
    expect(() => decodeApprovalRequest(stellar('stellar_tx', new Uint8Array([1, 2, 3])))).toThrow(DecodeError);
  });
});
