// The wallet record (src/wallet-record.ts, D311): the statement's byte layout against an independent node:crypto build,
// the verifier's refusals (forged, mismatched, another session, path, time, app, env), and the argument of the
// module's header, point by point: a record signature is never a Stellar transaction, Soroban auth entry or SEP-53
// signature, never an EVM transaction, EIP-191 or EIP-712 signature, and its statement is never a payload the approval
// flow would sign (the raw Stellar refusal's prefix; the EVM raw digest the vault refuses is walletRecordEvmDigest).
import { createHash } from 'node:crypto';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder, xdr } from '@stellar/stellar-base';
import { hashMessage, hashTypedData, keccak256, parseTransaction, recoverAddress, serializeSignature, toHex as viemHex } from 'viem';
import { describe, expect, it } from 'vitest';
import { APPROVAL_DIGEST_DOMAIN } from '../src/approval.ts';
import { fromHex, sha256, toHex } from '../src/bytes.ts';
import { chainAddress, deriveAddresses, deriveWalletAddresses as walletAddresses, withChainKey } from '../src/derivation.ts';
import { encodeNep413Message, nearDelegateActionHash, nearTransactionHash, nep413Hash } from '../src/near/codec.ts';
import { signNep413Message } from '../src/near/sign.ts';
import { ed25519 } from '@noble/curves/ed25519';
import { functionCall, nearDelegateBytes, nearTxBytes, transfer } from './near-fixtures.ts';
import { IDENTITY_MESSAGE_DOMAIN, IDENTITY_WALLET_DOMAIN, walletProofMessage } from '../src/identity.ts';
import { CKD_PAYLOAD_PREFIX, CREATE_PROOF_PREFIX, SESSION_MESSAGE_DOMAIN, VAULT_MESSAGE_DOMAIN } from '../src/layouts.ts';
import { recoverEvmAddress } from '../src/signers/evm.ts';
import { decodeSolanaMessage, solanaPlainTransfer } from '../src/solana/codec.ts';
import { signSolanaMessage, signSolanaTransfer } from '../src/solana/sign.ts';
import { SOLANA_MESSAGE_REFUSALS, classifySolanaMessage } from '../src/solana/message.ts';
import { messageOf, legacyWire, transfer as solTransfer } from './solana-fixtures.ts';
import { PublicKey } from '@solana/web3.js';
import { verifyPersonalMessageSignature } from '@mysten/sui/verify';
import { Ed25519PublicKey } from '@mysten/sui/keypairs/ed25519';
import { SUI_MESSAGE_REFUSALS, classifySuiMessage, decodeSuiTransactionData, signSuiPersonalMessage, signSuiTransfer, suiPersonalMessageSigningDigest, suiPlainSend } from '../src/sui/index.ts';
import { plainData, serialize, RECIPIENT as SUI_RECIPIENT } from './sui-fixtures.ts';
import { base58 } from '@scure/base';
import { sep53MessageHash, stellarTransactionHash, verifyStellarSignature } from '../src/signers/stellar.ts';
import {
  WALLET_RECORD_DOMAIN,
  WALLET_RECORD_PROOFS_DOMAIN,
  WALLET_RECORD_PROOFS_DOMAIN_V2,
  WALLET_RECORD_PROOFS_DOMAIN_V3,
  WALLET_RECORD_PROOFS_DOMAIN_V4,
  WALLET_RECORD_SESSION_DOMAIN,
  type WalletRecordChain,
  type WalletRecordContext,
  type WalletRecordProofs,
  isWalletRecordResponse,
  signWalletRecord,
  signWalletRecordSession,
  verifyWalletRecord,
  verifyWalletRecordSession,
  walletRecordEvmDigest,
  walletRecordSessionMessage,
  walletRecordStatement,
} from '../src/wallet-record.ts';

/** The wallet's addresses, Solana's and Sui's included (deriveWalletAddresses has the three record chains of before). */
const deriveWalletAddresses = (prk: Uint8Array) => ({ ...walletAddresses(prk), solana: chainAddress(prk, 'solana'), sui: chainAddress(prk, 'sui') });
const PRK = fromHex('11'.repeat(32));
const OTHER_PRK = fromHex('22'.repeat(32));
const ADDR = deriveWalletAddresses(PRK);
const PK = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const CTX: WalletRecordContext = {
  env: 'local-e2e',
  signer: 'hana-signer.test.near',
  appId: 'app_Test123',
  scopeId: 's1',
  path: 's1#google#1102#0',
  sessionPublicKey: PK,
  issuedAtMs: 1_800_000_000_123,
};

const sign = (chain: WalletRecordChain, ctx = CTX, prk = PRK, address = ADDR[chain]) =>
  withChainKey(prk, chain, 0, (key) => signWalletRecord(chain, key, walletRecordStatement(ctx, chain, address)));

/** The layout again, with node:crypto-free plain Buffers: an independent build of the header's formula. */
function referenceStatement(c: WalletRecordContext, chain: string, address: string): Buffer {
  const b = (s: string) => {
    const v = Buffer.from(s, 'utf8');
    const len = Buffer.alloc(4);
    len.writeUInt32LE(v.length);
    return Buffer.concat([len, v]);
  };
  const t = Buffer.alloc(8);
  t.writeBigUInt64LE(BigInt(c.issuedAtMs));
  return Buffer.concat([Buffer.from('hana-id/wallet-record/v1'), Buffer.of(0), b(c.env), b(c.signer), b(c.appId), b(c.scopeId), b(c.path), b(chain), b(address), Buffer.from(c.sessionPublicKey), t]);
}

describe('the statement', () => {
  it('is the documented layout, byte for byte, for both chains', () => {
    for (const chain of ['stellar', 'evm'] as const) {
      expect(toHex(walletRecordStatement(CTX, chain, ADDR[chain]))).toBe(referenceStatement(CTX, chain, ADDR[chain]).toString('hex'));
      expect(toHex(walletRecordEvmDigest(CTX, ADDR.evm))).toBe(createHash('sha256').update(referenceStatement(CTX, 'evm', ADDR.evm)).digest('hex'));
    }
  });

  it('refuses a non-canonical address, a path of another scope, a short key and a bad time', () => {
    expect(() => walletRecordStatement(CTX, 'evm', ADDR.evm.toLowerCase())).toThrow(/canonical/u);
    expect(() => walletRecordStatement(CTX, 'stellar', 'GNOTANADDRESS')).toThrow(/canonical/u);
    expect(() => walletRecordStatement({ ...CTX, path: 's2#google#1102#0' }, 'stellar', ADDR.stellar)).toThrow(/scope/u);
    expect(() => walletRecordStatement({ ...CTX, sessionPublicKey: PK.subarray(1) }, 'stellar', ADDR.stellar)).toThrow(/32 bytes/u);
    expect(() => walletRecordStatement({ ...CTX, issuedAtMs: -1 }, 'stellar', ADDR.stellar)).toThrow(/issuedAtMs/u);
    expect(() => walletRecordStatement({ ...CTX, env: '' }, 'stellar', ADDR.stellar)).toThrow(/env/u);
  });

  it('has a domain no other Hana signature uses, closed by 0x00', () => {
    const s = walletRecordStatement(CTX, 'stellar', ADDR.stellar);
    expect(s[WALLET_RECORD_DOMAIN.length]).toBe(0);
    for (const other of [SESSION_MESSAGE_DOMAIN, VAULT_MESSAGE_DOMAIN, IDENTITY_MESSAGE_DOMAIN, IDENTITY_WALLET_DOMAIN, APPROVAL_DIGEST_DOMAIN]) {
      expect(WALLET_RECORD_DOMAIN.startsWith(other) || other.startsWith(WALLET_RECORD_DOMAIN)).toBe(false);
    }
    // The identity wallet proof over the same session and address is a different message.
    const proof = walletProofMessage({ signer: CTX.signer, appId: CTX.appId, sessionPublicKey: PK }, 'stellar', ADDR.stellar);
    expect(toHex(proof)).not.toBe(toHex(s));
  });
});

describe('verifyWalletRecord', () => {
  it('accepts a record by each address’s own key, and an EVM address in any case', () => {
    expect(verifyWalletRecord(CTX, 'stellar', { address: ADDR.stellar, signature: sign('stellar') })).toBe(ADDR.stellar);
    expect(verifyWalletRecord(CTX, 'evm', { address: ADDR.evm, signature: sign('evm') })).toBe(ADDR.evm);
    expect(verifyWalletRecord(CTX, 'evm', { address: ADDR.evm.toLowerCase(), signature: sign('evm') })).toBe(ADDR.evm);
  });

  it('refuses a forged or mismatched record', () => {
    const other = deriveAddresses(OTHER_PRK);
    // Another key's signature for this address, this key's signature for another address.
    expect(verifyWalletRecord(CTX, 'stellar', { address: ADDR.stellar, signature: sign('stellar', CTX, OTHER_PRK, ADDR.stellar) })).toBeNull();
    expect(verifyWalletRecord(CTX, 'evm', { address: ADDR.evm, signature: sign('evm', CTX, OTHER_PRK, ADDR.evm) })).toBeNull();
    expect(verifyWalletRecord(CTX, 'stellar', { address: other.stellar, signature: sign('stellar') })).toBeNull();
    expect(verifyWalletRecord(CTX, 'evm', { address: other.evm, signature: sign('evm') })).toBeNull();
    // A flipped bit, a wrong length, the other chain's signature.
    const bad = sign('stellar');
    bad[5]! ^= 1;
    expect(verifyWalletRecord(CTX, 'stellar', { address: ADDR.stellar, signature: bad })).toBeNull();
    expect(verifyWalletRecord(CTX, 'stellar', { address: ADDR.stellar, signature: sign('stellar').subarray(1) })).toBeNull();
    expect(verifyWalletRecord(CTX, 'evm', { address: ADDR.evm, signature: sign('evm').subarray(0, 64) })).toBeNull();
    expect(verifyWalletRecord(CTX, 'stellar', { address: ADDR.evm, signature: sign('evm') })).toBeNull();
    expect(verifyWalletRecord(CTX, 'evm', { address: 'not an address', signature: sign('evm') })).toBeNull();
  });

  it('binds every field: another session, path, time, app, scope, env or signer refuses', () => {
    const changes: Partial<WalletRecordContext>[] = [
      { sessionPublicKey: Uint8Array.from({ length: 32 }, () => 9) },
      { path: 's1#google#9999#0' },
      { path: 's1#google#1102#1' },
      { issuedAtMs: CTX.issuedAtMs + 1 },
      { appId: 'app_Other' },
      { scopeId: 's1x', path: 's1x#google#1102#0' },
      { env: 'sandbox-dev' },
      { signer: 'other.test.near' },
    ];
    for (const chain of ['stellar', 'evm'] as const) {
      const signature = sign(chain);
      for (const c of changes) expect(verifyWalletRecord({ ...CTX, ...c }, chain, { address: ADDR[chain], signature })).toBeNull();
    }
  });
});

describe('a record can never be replayed as a Stellar signature', () => {
  const kp = Keypair.fromRawEd25519Seed(Buffer.from(withChainKey(PRK, 'stellar', 0, (k) => Uint8Array.from(k))));
  const signature = sign('stellar');
  const statement = walletRecordStatement(CTX, 'stellar', ADDR.stellar);

  it('signs the statement itself, which is longer than any 32-byte hash the network checks', () => {
    expect(kp.publicKey()).toBe(ADDR.stellar);
    expect(statement.length).toBeGreaterThan(32);
    expect(verifyStellarSignature(ADDR.stellar, statement, signature)).toBe(true);
  });

  it('is not a signature over a transaction or its hash: the statement is no envelope', () => {
    const tx = new TransactionBuilder(new Account(ADDR.stellar, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: ADDR.stellar, asset: Asset.native(), amount: '1' }))
      .setTimeout(0)
      .build();
    const hash = stellarTransactionHash(tx.toEnvelope().toXDR('base64'), Networks.TESTNET);
    expect(verifyStellarSignature(ADDR.stellar, hash, signature)).toBe(false);
    expect(() => xdr.TransactionEnvelope.fromXDR(Buffer.from(statement))).toThrow();
    expect(() => xdr.HashIdPreimage.fromXDR(Buffer.from(statement))).toThrow();
  });

  it('is not a SEP-53 signature of the statement (or of anything: those sign a 32-byte hash)', () => {
    expect(verifyStellarSignature(ADDR.stellar, sep53MessageHash(statement), signature)).toBe(false);
    expect(verifyStellarSignature(ADDR.stellar, sha256(statement), signature)).toBe(false);
  });

  it('starts with "hana-id", the prefix the vault refuses in raw Stellar requests (D179)', () => {
    expect(new TextDecoder().decode(statement.subarray(0, 7))).toBe('hana-id');
  });
});

describe('a record can never be replayed as an EVM signature', () => {
  const signature = sign('evm');
  const statement = walletRecordStatement(CTX, 'evm', ADDR.evm);
  const sigHex = serializeSignature({ r: viemHex(signature.subarray(0, 32)), s: viemHex(signature.subarray(32, 64)), v: BigInt(signature[64]!) });

  it('recovers the address only for sha256(statement)', async () => {
    expect(recoverEvmAddress(sha256(statement), signature)).toBe(ADDR.evm);
    expect(await recoverAddress({ hash: viemHex(sha256(statement)), signature: sigHex })).toBe(ADDR.evm);
  });

  it('is not an EIP-191 or keccak signature of the statement', async () => {
    expect(await recoverAddress({ hash: hashMessage({ raw: statement }), signature: sigHex })).not.toBe(ADDR.evm);
    expect(await recoverAddress({ hash: keccak256(statement), signature: sigHex })).not.toBe(ADDR.evm);
  });

  it('is no transaction: the statement parses as none, and starts with neither a list, a tx type nor 0x19', () => {
    expect(() => parseTransaction(viemHex(statement))).toThrow();
    const first = statement[0]!;
    // 'h' (0x68): never an RLP list (≥ 0xc0, a legacy transaction), an EIP-2718 type byte or EIP-191's 0x19.
    expect(first).toBe(0x68);
    expect([0x01, 0x02, 0x03, 0x04, 0x19]).not.toContain(first);
  });

  it('is not an EIP-712 signature (those are over 0x1901 ‖ domain ‖ struct)', async () => {
    const typed = hashTypedData({ domain: { name: 'x', chainId: 1 }, types: { M: [{ name: 's', type: 'bytes' }] }, primaryType: 'M', message: { s: viemHex(statement) } });
    expect(await recoverAddress({ hash: typed, signature: sigHex })).not.toBe(ADDR.evm);
  });

  it('gives the vault the digest it refuses as a raw EVM request for its own session', () => {
    expect(toHex(walletRecordEvmDigest(CTX, ADDR.evm))).toBe(toHex(sha256(statement)));
  });
});

// ---- the session signature (D311 as amended: a security review finding) ----

async function sessionKey(): Promise<{ privateKey: CryptoKey; publicKey: Uint8Array }> {
  const kp = (await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])) as CryptoKeyPair;
  return { privateKey: kp.privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)) };
}

function referenceSessionMessage(c: WalletRecordContext, proofs: WalletRecordProofs): Buffer {
  const b = (s: string) => {
    const v = Buffer.from(s, 'utf8');
    const len = Buffer.alloc(4);
    len.writeUInt32LE(v.length);
    return Buffer.concat([len, v]);
  };
  const bb = (v: Uint8Array) => {
    const len = Buffer.alloc(4);
    len.writeUInt32LE(v.length);
    return Buffer.concat([len, Buffer.from(v)]);
  };
  const t = Buffer.alloc(8);
  t.writeBigUInt64LE(BigInt(c.issuedAtMs));
  const near = proofs.near ? [b('near'), b(proofs.near.address), bb(proofs.near.signature)] : [];
  const solana = proofs.solana ? [b('solana'), b(proofs.solana.address), bb(proofs.solana.signature)] : [];
  const sui = proofs.sui ? [b('sui'), b(proofs.sui.address), bb(proofs.sui.signature)] : [];
  const domain = proofs.sui ? 'hana-id/wallet-record-proofs/v4' : proofs.solana ? 'hana-id/wallet-record-proofs/v3' : proofs.near ? 'hana-id/wallet-record-proofs/v2' : 'hana-id/wallet-record-proofs/v1';
  const p = createHash('sha256')
    .update(Buffer.concat([Buffer.from(domain), Buffer.of(0), b('stellar'), b(proofs.stellar.address), bb(proofs.stellar.signature), b('evm'), b(proofs.evm.address), bb(proofs.evm.signature), ...near, ...solana, ...sui]))
    .digest();
  return Buffer.concat([Buffer.from('hana-id/wallet-record-session/v1'), Buffer.of(0), b(c.env), b(c.signer), b(c.appId), b(c.scopeId), b(c.path), Buffer.from(c.sessionPublicKey), t, p]);
}

describe('the session signature over the whole record', () => {
  const proofsFor = (ctx: WalletRecordContext, prk = PRK): WalletRecordProofs => {
    const a = deriveAddresses(prk);
    return { stellar: { address: a.stellar, signature: sign('stellar', ctx, prk, a.stellar) }, evm: { address: a.evm, signature: sign('evm', ctx, prk, a.evm) } };
  };

  it('is the documented layout, byte for byte', () => {
    const proofs = proofsFor(CTX);
    expect(toHex(walletRecordSessionMessage(CTX, proofs))).toBe(referenceSessionMessage(CTX, proofs).toString('hex'));
  });

  it('verifies for the session key that signed it, and for no other key', async () => {
    const s = await sessionKey();
    const ctx = { ...CTX, sessionPublicKey: s.publicKey };
    const proofs = proofsFor(ctx);
    const sig = await signWalletRecordSession(s.privateKey, ctx, proofs);
    expect(verifyWalletRecordSession(ctx, proofs, sig)).toBe(true);
    // The attack the signature closes: a valid record by the attacker's own key, naming the victim's session key,
    // signed by any session key but the victim's.
    const attacker = await sessionKey();
    const forged = proofsFor(ctx, OTHER_PRK);
    expect(verifyWalletRecordSession(ctx, forged, await signWalletRecordSession(attacker.privateKey, ctx, forged))).toBe(false);
    expect(verifyWalletRecordSession(ctx, forged, sig)).toBe(false);
    expect(verifyWalletRecordSession(ctx, proofs, new Uint8Array(64))).toBe(false);
    expect(verifyWalletRecordSession(ctx, proofs, sig.subarray(1))).toBe(false);
  });

  it('binds every field: env, signer, app, scope, path, session key, time, each address and each chain signature', async () => {
    const s = await sessionKey();
    const ctx = { ...CTX, sessionPublicKey: s.publicKey };
    const proofs = proofsFor(ctx);
    const sig = await signWalletRecordSession(s.privateKey, ctx, proofs);
    const other = deriveAddresses(OTHER_PRK);
    const flip = (b: Uint8Array) => Uint8Array.from(b, (x, i) => (i === 5 ? x ^ 1 : x));
    const changed: [string, WalletRecordContext, WalletRecordProofs][] = [
      ['env', { ...ctx, env: 'sandbox-dev' }, proofs],
      ['signer', { ...ctx, signer: 'other.test.near' }, proofs],
      ['app', { ...ctx, appId: 'app_Other' }, proofs],
      ['scope', { ...ctx, scopeId: 's2', path: 's2#google#1102#0' }, proofs],
      ['path', { ...ctx, path: 's1#google#999#0' }, proofs],
      ['session key', { ...ctx, sessionPublicKey: (await sessionKey()).publicKey }, proofs],
      ['time', { ...ctx, issuedAtMs: ctx.issuedAtMs + 1 }, proofs],
      ['stellar address', ctx, { ...proofs, stellar: { ...proofs.stellar, address: other.stellar } }],
      ['evm address', ctx, { ...proofs, evm: { ...proofs.evm, address: other.evm } }],
      ['stellar signature', ctx, { ...proofs, stellar: { ...proofs.stellar, signature: flip(proofs.stellar.signature) } }],
      ['evm signature', ctx, { ...proofs, evm: { ...proofs.evm, signature: flip(proofs.evm.signature) } }],
    ];
    for (const [what, c, p] of changed) expect(verifyWalletRecordSession(c, p, sig), what).toBe(false);
  });

  it('has a domain no other session-key message (or Hana signature) uses, closed by 0x00', () => {
    const m = walletRecordSessionMessage(CTX, proofsFor(CTX));
    expect(m[WALLET_RECORD_SESSION_DOMAIN.length]).toBe(0);
    for (const other of [SESSION_MESSAGE_DOMAIN, VAULT_MESSAGE_DOMAIN, IDENTITY_MESSAGE_DOMAIN, IDENTITY_WALLET_DOMAIN, APPROVAL_DIGEST_DOMAIN, WALLET_RECORD_DOMAIN, CREATE_PROOF_PREFIX, CKD_PAYLOAD_PREFIX]) {
      expect(WALLET_RECORD_SESSION_DOMAIN.startsWith(other) || other.startsWith(WALLET_RECORD_SESSION_DOMAIN), other).toBe(false);
      // Different within the first 8 bytes ("hana-id/" vs "hana-id-") or later, never a prefix of each other.
      expect(Buffer.from(m.subarray(0, other.length)).toString('utf8')).not.toBe(other);
    }
  });
});

// ---- NEAR (D755): the third record, under the v2 proofs domain ----

describe('the NEAR record', () => {
  const seed = () => withChainKey(PRK, 'near', 0, (k) => Uint8Array.from(k));
  const signature = sign('near');
  const statement = walletRecordStatement(CTX, 'near', ADDR.near);

  it('is the documented layout with chain "near" and the implicit account id', () => {
    expect(toHex(statement)).toBe(referenceStatement(CTX, 'near', ADDR.near).toString('hex'));
    expect(ADDR.near).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('verifies by the account’s own key only, for the canonical (lowercase) id only, and binds every field', () => {
    expect(verifyWalletRecord(CTX, 'near', { address: ADDR.near, signature })).toBe(ADDR.near);
    const other = deriveWalletAddresses(OTHER_PRK);
    expect(verifyWalletRecord(CTX, 'near', { address: ADDR.near, signature: sign('near', CTX, OTHER_PRK, ADDR.near) })).toBeNull();
    expect(verifyWalletRecord(CTX, 'near', { address: other.near, signature })).toBeNull();
    expect(verifyWalletRecord(CTX, 'near', { address: ADDR.near.toUpperCase(), signature })).toBeNull();
    expect(verifyWalletRecord(CTX, 'near', { address: `${ADDR.near}.testnet`, signature })).toBeNull();
    expect(verifyWalletRecord(CTX, 'near', { address: ADDR.near, signature: signature.subarray(1) })).toBeNull();
    // The Stellar record (same curve, another key and chain) is not a NEAR record, nor the other way round.
    expect(verifyWalletRecord(CTX, 'near', { address: ADDR.near, signature: sign('stellar') })).toBeNull();
    expect(verifyWalletRecord(CTX, 'stellar', { address: ADDR.stellar, signature })).toBeNull();
    expect(() => walletRecordStatement(CTX, 'near', ADDR.near.toUpperCase())).toThrow(/canonical/u);
    for (const c of [{ path: 's1#google#9999#0' }, { issuedAtMs: CTX.issuedAtMs + 1 }, { appId: 'app_Other' }, { env: 'sandbox-dev' }, { sessionPublicKey: new Uint8Array(32).fill(9) }]) {
      expect(verifyWalletRecord({ ...CTX, ...c }, 'near', { address: ADDR.near, signature })).toBeNull();
    }
  });

  it('verifies strictly (RFC 8032, not ZIP 215): a small-order key with R = identity and S = 0, and a non-canonical S (S + L), are refused', () => {
    // The key 01 00…00 is the identity point (small order); R = identity and S = 0 satisfy [S]B = R + [k]A for every
    // message, so a ZIP 215 verifier takes this "signature" of any statement. The strict verifier must not.
    const small = `01${'00'.repeat(31)}`;
    const forged = new Uint8Array(64);
    forged[0] = 1;
    const statementOfSmall = walletRecordStatement(CTX, 'near', small);
    expect(ed25519.verify(forged, statementOfSmall, fromHex(small), { zip215: true })).toBe(true);
    expect(verifyWalletRecord(CTX, 'near', { address: small, signature: forged })).toBeNull();
    // S + L: the same signature with a non-canonical scalar (still below 2^256) is refused.
    const L = 2n ** 252n + 27742317777372353535851937790883648493n;
    const sig = sign('near');
    let s = 0n;
    for (let i = 31; i >= 0; i--) s = (s << 8n) | BigInt(sig[32 + i]!);
    const big = s + L;
    const malleable = Uint8Array.from(sig);
    for (let i = 0; i < 32; i++) malleable[32 + i] = Number((big >> BigInt(8 * i)) & 0xffn);
    expect(verifyWalletRecord(CTX, 'near', { address: ADDR.near, signature: sig })).toBe(ADDR.near);
    expect(verifyWalletRecord(CTX, 'near', { address: ADDR.near, signature: malleable })).toBeNull();
  });

  it('is never a NEAR transaction, delegate action or NEP-413 signature: those sign a 32-byte sha256, the record signs the longer statement', () => {
    const pk = fromHex(ADDR.near);
    expect(statement.length).toBeGreaterThan(32);
    expect(ed25519.verify(signature, statement, pk, { zip215: false })).toBe(true);
    // Whatever 32-byte hash a NEAR signer could have made from these bytes, the record signature is not over it.
    expect(ed25519.verify(signature, sha256(statement), pk)).toBe(false);
    expect(ed25519.verify(signature, nearTransactionHash(statement), pk)).toBe(false);
    expect(ed25519.verify(signature, nearDelegateActionHash(statement), pk)).toBe(false);
    expect(ed25519.verify(signature, nep413Hash(statement), pk)).toBe(false);
    // And the other way round: the vault's real NEAR signatures over real requests are not records.
    const s = seed();
    try {
      const tx = nearTxBytes([transfer(1n)]);
      const da = nearDelegateBytes([functionCall('add_message', { text: 'hi' }, 30_000_000_000_000n, 0n)]);
      const txSig = ed25519.sign(nearTransactionHash(tx), s);
      const daSig = ed25519.sign(nearDelegateActionHash(da), s);
      // A partner page could ask for a NEP-413 message whose text is the statement itself, with any recipient.
      const nep = encodeNep413Message({ message: new TextDecoder().decode(statement), recipient: 'hana-id', nonce: new Uint8Array(32), callbackUrl: null });
      const nepSig = Buffer.from(signNep413Message(s, nep).signature, 'base64');
      for (const sig of [txSig, daSig, Uint8Array.from(nepSig)]) expect(verifyWalletRecord(CTX, 'near', { address: ADDR.near, signature: Uint8Array.from(sig) })).toBeNull();
    } finally {
      s.fill(0);
    }
  });
});

describe('the session signature with a NEAR record (v2 proofs)', () => {
  const proofs3 = (ctx: WalletRecordContext, prk = PRK): WalletRecordProofs => {
    const a = deriveWalletAddresses(prk);
    return {
      stellar: { address: a.stellar, signature: sign('stellar', ctx, prk, a.stellar) },
      evm: { address: a.evm, signature: sign('evm', ctx, prk, a.evm) },
      near: { address: a.near, signature: sign('near', ctx, prk, a.near) },
    };
  };

  it('is the documented layout, v2 domain, stellar, evm then near', () => {
    const p = proofs3(CTX);
    expect(toHex(walletRecordSessionMessage(CTX, p))).toBe(referenceSessionMessage(CTX, p).toString('hex'));
    expect(WALLET_RECORD_PROOFS_DOMAIN_V2).not.toBe(WALLET_RECORD_PROOFS_DOMAIN);
    expect(WALLET_RECORD_PROOFS_DOMAIN_V2.startsWith(WALLET_RECORD_PROOFS_DOMAIN) || WALLET_RECORD_PROOFS_DOMAIN.startsWith(WALLET_RECORD_PROOFS_DOMAIN_V2)).toBe(false);
  });

  it('can’t be taken for two chains, nor two for three: a NEAR record can’t be added to or taken from a signed body', async () => {
    const s = await sessionKey();
    const ctx = { ...CTX, sessionPublicKey: s.publicKey };
    const three = proofs3(ctx);
    const { near, ...two } = three;
    const sig3 = await signWalletRecordSession(s.privateKey, ctx, three);
    const sig2 = await signWalletRecordSession(s.privateKey, ctx, two);
    expect(verifyWalletRecordSession(ctx, three, sig3)).toBe(true);
    expect(verifyWalletRecordSession(ctx, two, sig2)).toBe(true);
    expect(verifyWalletRecordSession(ctx, two, sig3)).toBe(false);
    expect(verifyWalletRecordSession(ctx, three, sig2)).toBe(false);
    // An attacker's own NEAR record added to the victim's two-chain body.
    const attacker = deriveWalletAddresses(OTHER_PRK);
    expect(verifyWalletRecordSession(ctx, { ...two, near: { address: attacker.near, signature: sign('near', ctx, OTHER_PRK, attacker.near) } }, sig2)).toBe(false);
    // Every NEAR byte is bound.
    expect(verifyWalletRecordSession(ctx, { ...three, near: { ...near!, address: attacker.near } }, sig3)).toBe(false);
    expect(verifyWalletRecordSession(ctx, { ...three, near: { ...near!, signature: Uint8Array.from(near!.signature, (x, i) => (i === 0 ? x ^ 1 : x)) } }, sig3)).toBe(false);
  });
});

describe('the Solana record', () => {
  const seed = () => withChainKey(PRK, 'solana', 0, (k) => Uint8Array.from(k));
  const signature = sign('solana');
  const statement = walletRecordStatement(CTX, 'solana', ADDR.solana);

  it('is the documented layout with chain "solana" and the base58 address', () => {
    expect(toHex(statement)).toBe(referenceStatement(CTX, 'solana', ADDR.solana).toString('hex'));
    expect(new PublicKey(ADDR.solana).toBase58()).toBe(ADDR.solana);
  });

  it('verifies by the Solana key only, for the canonical address only, and binds every field', () => {
    expect(verifyWalletRecord(CTX, 'solana', { address: ADDR.solana, signature })).toBe(ADDR.solana);
    const other = deriveWalletAddresses(OTHER_PRK);
    expect(verifyWalletRecord(CTX, 'solana', { address: ADDR.solana, signature: sign('solana', CTX, OTHER_PRK, ADDR.solana) })).toBeNull();
    expect(verifyWalletRecord(CTX, 'solana', { address: other.solana, signature })).toBeNull();
    // Another spelling of the same 32 bytes (a leading '1' is a zero byte: 33 bytes), and a NEAR id for the same key.
    expect(verifyWalletRecord(CTX, 'solana', { address: `1${ADDR.solana}`, signature })).toBeNull();
    expect(verifyWalletRecord(CTX, 'solana', { address: toHex(base58.decode(ADDR.solana)), signature })).toBeNull();
    expect(verifyWalletRecord(CTX, 'solana', { address: ADDR.solana, signature: signature.subarray(1) })).toBeNull();
    // A record of another chain on the same curve (another key, another chain name) is not a Solana record, nor the reverse.
    expect(verifyWalletRecord(CTX, 'solana', { address: ADDR.solana, signature: sign('near') })).toBeNull();
    expect(verifyWalletRecord(CTX, 'solana', { address: ADDR.solana, signature: sign('stellar') })).toBeNull();
    expect(verifyWalletRecord(CTX, 'near', { address: ADDR.near, signature })).toBeNull();
    expect(() => walletRecordStatement(CTX, 'solana', `1${ADDR.solana}`)).toThrow(/canonical/u);
    for (const c of [{ path: 's1#google#9999#0' }, { issuedAtMs: CTX.issuedAtMs + 1 }, { appId: 'app_Other' }, { scopeId: 's2', path: 's2#google#1102#0' }, { env: 'sandbox-dev' }, { signer: 'other.test.near' }, { sessionPublicKey: new Uint8Array(32).fill(9) }]) {
      expect(verifyWalletRecord({ ...CTX, ...c }, 'solana', { address: ADDR.solana, signature })).toBeNull();
    }
  });

  it('verifies strictly (RFC 8032, not ZIP 215): the small-order key forgery is refused', () => {
    const smallKey = Uint8Array.of(1, ...new Uint8Array(31));
    const small = base58.encode(smallKey);
    const forged = new Uint8Array(64);
    forged[0] = 1;
    expect(ed25519.verify(forged, walletRecordStatement(CTX, 'solana', small), smallKey, { zip215: true })).toBe(true);
    expect(verifyWalletRecord(CTX, 'solana', { address: small, signature: forged })).toBeNull();
  });

  it('is never a Solana transaction signature: the statement is no message the vault signs, nor one the network takes', () => {
    // A message's first byte is its count of required signatures; a statement's is 'h', 104 of them, whose keys alone
    // would need 104 × 32 bytes: more than the statement and than the 1232-byte packet.
    expect(statement[0]).toBe(0x68);
    expect(104 * 32).toBeGreaterThan(Math.max(statement.length, 1232));
    let decodedAsPlain = false;
    try {
      decodedAsPlain = solanaPlainTransfer(decodeSolanaMessage(statement), ADDR.solana).ok;
    } catch {
      decodedAsPlain = false;
    }
    expect(decodedAsPlain).toBe(false);
    // And the other way round: the vault's real signature over a real plain send is not a record.
    const s = seed();
    try {
      const me = new PublicKey(ADDR.solana);
      const message = messageOf(legacyWire([solTransfer(1_000, undefined, me)], me));
      const signed = signSolanaTransfer(s, message, 'devnet');
      expect(verifyWalletRecord(CTX, 'solana', { address: ADDR.solana, signature: base58.decode(signed.signature) })).toBeNull();
      expect(ed25519.verify(base58.decode(signed.signature), message, me.toBytes())).toBe(true);
    } finally {
      s.fill(0);
    }
  });

  it('is never a Solana message signature: the message rule refuses every statement, and a message is no statement', () => {
    // Every statement starts with "hana-id" (the reserved prefix), and holds a 0x00 byte (not display-safe text).
    for (const chain of ['stellar', 'evm', 'near', 'solana'] as const) {
      const st = walletRecordStatement(CTX, chain, ADDR[chain]);
      expect(Buffer.from(st.subarray(0, 8)).toString()).toBe('hana-id/');
      expect(classifySolanaMessage(st, ADDR.solana)).toEqual({ ok: false, reason: 'solana_message_reserved', message: SOLANA_MESSAGE_REFUSALS.solana_message_reserved });
      expect(st.includes(0)).toBe(true);
    }
    const s = seed();
    try {
      expect(() => signSolanaMessage(s, statement)).toThrow(SOLANA_MESSAGE_REFUSALS.solana_message_reserved);
      // And the other way round: a message the vault signs is not a record.
      const signed = signSolanaMessage(s, new TextEncoder().encode('Sign in to Example'));
      expect(verifyWalletRecord(CTX, 'solana', { address: ADDR.solana, signature: base58.decode(signed.signature) })).toBeNull();
    } finally {
      s.fill(0);
    }
  });
});

describe('the session signature with a Solana record (v3 proofs)', () => {
  const proofs4 = (ctx: WalletRecordContext, prk = PRK): WalletRecordProofs => {
    const a = deriveWalletAddresses(prk);
    return {
      stellar: { address: a.stellar, signature: sign('stellar', ctx, prk, a.stellar) },
      evm: { address: a.evm, signature: sign('evm', ctx, prk, a.evm) },
      near: { address: a.near, signature: sign('near', ctx, prk, a.near) },
      solana: { address: a.solana, signature: sign('solana', ctx, prk, a.solana) },
    };
  };

  it('is the documented layout, v3 domain, stellar, evm, near then solana', () => {
    const p = proofs4(CTX);
    expect(toHex(walletRecordSessionMessage(CTX, p))).toBe(referenceSessionMessage(CTX, p).toString('hex'));
    const domains = [WALLET_RECORD_PROOFS_DOMAIN, WALLET_RECORD_PROOFS_DOMAIN_V2, WALLET_RECORD_PROOFS_DOMAIN_V3];
    expect(new Set(domains).size).toBe(3);
    for (const a of domains) for (const b of domains) if (a !== b) expect(a.startsWith(b)).toBe(false);
  });

  it('refuses a Solana record without the NEAR one (no such body)', () => {
    const { near: _n, ...noNear } = proofs4(CTX);
    expect(() => walletRecordSessionMessage(CTX, noNear)).toThrow(/NEAR/u);
  });

  it('can’t be taken for three chains, nor three for four: a Solana record can’t be added to or taken from a signed body', async () => {
    const s = await sessionKey();
    const ctx = { ...CTX, sessionPublicKey: s.publicKey };
    const four = proofs4(ctx);
    const { solana, ...three } = four;
    const sig4 = await signWalletRecordSession(s.privateKey, ctx, four);
    const sig3 = await signWalletRecordSession(s.privateKey, ctx, three);
    expect(verifyWalletRecordSession(ctx, four, sig4)).toBe(true);
    expect(verifyWalletRecordSession(ctx, three, sig3)).toBe(true);
    expect(verifyWalletRecordSession(ctx, three, sig4)).toBe(false);
    expect(verifyWalletRecordSession(ctx, four, sig3)).toBe(false);
    const attacker = deriveWalletAddresses(OTHER_PRK);
    expect(verifyWalletRecordSession(ctx, { ...three, solana: { address: attacker.solana, signature: sign('solana', ctx, OTHER_PRK, attacker.solana) } }, sig3)).toBe(false);
    expect(verifyWalletRecordSession(ctx, { ...four, solana: { ...solana!, address: attacker.solana } }, sig4)).toBe(false);
    expect(verifyWalletRecordSession(ctx, { ...four, solana: { ...solana!, signature: Uint8Array.from(solana!.signature, (x, i) => (i === 0 ? x ^ 1 : x)) } }, sig4)).toBe(false);
  });

  it('leaves v1 and v2 exactly as before: the session messages hash to what the build before Solana made', () => {
    const p = proofs4(CTX);
    const { solana: _s, ...three } = p;
    const { near: _n, ...two } = three;
    // Pinned from the build before this change (the same inputs; Ed25519 and RFC 6979 signatures are deterministic).
    expect(toHex(sha256(walletRecordSessionMessage(CTX, two)))).toBe('f141b2701915933a98af0ea62e92f6ce55745d092d874457f94723815ffad7ce');
    expect(toHex(sha256(walletRecordSessionMessage(CTX, three)))).toBe('e8c62946f6f1f99f98918882827cab05f3424aa66209762005d751b3719ac984');
  });
});

describe('the Sui record', () => {
  const signature = sign('sui');
  const statement = walletRecordStatement(CTX, 'sui', ADDR.sui);

  it('is the documented layout with chain "sui" and the 0x address; the proof is Sui’s serialized signature', () => {
    expect(toHex(statement)).toBe(referenceStatement(CTX, 'sui', ADDR.sui).toString('hex'));
    expect(signature).toHaveLength(97);
    expect(signature[0]).toBe(0);
    const pk = signature.subarray(65);
    expect(new Ed25519PublicKey(pk).toSuiAddress()).toBe(ADDR.sui);
    expect(ed25519.verify(signature.subarray(1, 65), statement, pk)).toBe(true);
  });

  it('verifies by the Sui key only, for the canonical address only, and binds every field', () => {
    expect(verifyWalletRecord(CTX, 'sui', { address: ADDR.sui, signature })).toBe(ADDR.sui);
    const other = deriveWalletAddresses(OTHER_PRK);
    // Another key's proof for this address (its public key isn't this address's), and this proof for another address.
    expect(verifyWalletRecord(CTX, 'sui', { address: ADDR.sui, signature: sign('sui', CTX, OTHER_PRK, ADDR.sui) })).toBeNull();
    expect(verifyWalletRecord(CTX, 'sui', { address: other.sui, signature })).toBeNull();
    // The other key's public key spliced into this proof: the signature is then not by that key.
    const spliced = Uint8Array.from([...signature.subarray(0, 65), ...sign('sui', CTX, OTHER_PRK, other.sui).subarray(65)]);
    expect(verifyWalletRecord(CTX, 'sui', { address: other.sui, signature: spliced })).toBeNull();
    // Another scheme's flag, a bare 64-byte signature, a short form and another case.
    expect(verifyWalletRecord(CTX, 'sui', { address: ADDR.sui, signature: Uint8Array.from(signature, (x, i) => (i === 0 ? 1 : x)) })).toBeNull();
    expect(verifyWalletRecord(CTX, 'sui', { address: ADDR.sui, signature: signature.subarray(1, 65) })).toBeNull();
    expect(verifyWalletRecord(CTX, 'sui', { address: ADDR.sui.toUpperCase().replace('0X', '0x'), signature })).toBeNull();
    expect(verifyWalletRecord(CTX, 'sui', { address: `0x${ADDR.sui.slice(3)}`, signature })).toBeNull(); // 63 hex characters
    // A record of another Ed25519 chain is not a Sui record, nor the reverse.
    expect(verifyWalletRecord(CTX, 'sui', { address: ADDR.sui, signature: Uint8Array.from([0, ...sign('solana'), ...signature.subarray(65)]) })).toBeNull();
    expect(verifyWalletRecord(CTX, 'solana', { address: ADDR.solana, signature: signature.subarray(1, 65) })).toBeNull();
    expect(() => walletRecordStatement(CTX, 'sui', ADDR.sui.slice(2))).toThrow(/canonical/u);
    for (const c of [{ path: 's1#google#9999#0' }, { issuedAtMs: CTX.issuedAtMs + 1 }, { appId: 'app_Other' }, { scopeId: 's2', path: 's2#google#1102#0' }, { env: 'sandbox-dev' }, { signer: 'other.test.near' }, { sessionPublicKey: new Uint8Array(32).fill(9) }]) {
      expect(verifyWalletRecord({ ...CTX, ...c }, 'sui', { address: ADDR.sui, signature })).toBeNull();
    }
  });

  it('verifies strictly (RFC 8032, not ZIP 215): the small-order key forgery is refused', () => {
    const smallKey = Uint8Array.of(1, ...new Uint8Array(31));
    const address = new Ed25519PublicKey(smallKey).toSuiAddress();
    const forged = new Uint8Array(64);
    forged[0] = 1;
    expect(ed25519.verify(forged, walletRecordStatement(CTX, 'sui', address), smallKey, { zip215: true })).toBe(true);
    expect(verifyWalletRecord(CTX, 'sui', { address, signature: Uint8Array.from([0, ...forged, ...smallKey]) })).toBeNull();
  });

  it('is never a Sui transaction or personal-message signature: Sui verifies those over a 32-byte intent digest', async () => {
    // As a personal message: @mysten/sui's own verifier refuses the record signature for the statement.
    await expect(verifyPersonalMessageSignature(statement, Buffer.from(signature).toString('base64'), { offline: true, address: ADDR.sui })).rejects.toThrow();
    // The statement is no transaction (it doesn't decode), and the vault's real signature over a real plain send is
    // not a record.
    let decodedAsPlain = false;
    try {
      decodedAsPlain = suiPlainSend(decodeSuiTransactionData(statement), ADDR.sui, 'testnet').ok;
    } catch {
      decodedAsPlain = false;
    }
    expect(decodedAsPlain).toBe(false);
    const d = plainData(1_000n, SUI_RECIPIENT);
    const tx = serialize({ V1: { ...d.V1, sender: ADDR.sui, gasData: { ...d.V1.gasData, owner: ADDR.sui } } });
    const seed = withChainKey(PRK, 'sui', 0, (k) => Uint8Array.from(k));
    try {
      const signed = signSuiTransfer(seed, tx, 'testnet');
      expect(verifyWalletRecord(CTX, 'sui', { address: ADDR.sui, signature: Uint8Array.from(Buffer.from(signed.signature, 'base64')) })).toBeNull();
    } finally {
      seed.fill(0);
    }
  });

  it('is never signed as a Sui personal message, and no personal-message signature is a record (phase 2a)', async () => {
    // The message rule refuses the statement (it starts with "hana-id"), so the signer never signs it as a message.
    expect(classifySuiMessage(statement, ADDR.sui)).toEqual({ ok: false, reason: 'sui_message_reserved', message: SUI_MESSAGE_REFUSALS.sui_message_reserved });
    const seed = withChainKey(PRK, 'sui', 0, (k) => Uint8Array.from(k));
    try {
      expect(() => signSuiPersonalMessage(seed, statement)).toThrow(SUI_MESSAGE_REFUSALS.sui_message_reserved);
      // Even signed at the primitive (past the rule), a personal-message signature over the statement is not a record:
      // it is over the statement's 32-byte intent digest, not the statement.
      const pk = ed25519.getPublicKey(seed);
      const asMessage = Uint8Array.from([0, ...ed25519.sign(suiPersonalMessageSigningDigest(statement), seed), ...pk]);
      expect(verifyWalletRecord(CTX, 'sui', { address: ADDR.sui, signature: asMessage })).toBeNull();
      // ...though @mysten/sui accepts it as the personal message it is: the two are told apart by what is signed.
      await expect(verifyPersonalMessageSignature(statement, Buffer.from(asMessage).toString('base64'), { offline: true, address: ADDR.sui })).resolves.toBeDefined();
      // A real personal-message signature from the signer is not a record either.
      const signed = signSuiPersonalMessage(seed, new TextEncoder().encode('Sign in to Partner'));
      expect(verifyWalletRecord(CTX, 'sui', { address: ADDR.sui, signature: Uint8Array.from(Buffer.from(signed.signature, 'base64')) })).toBeNull();
    } finally {
      seed.fill(0);
    }
  });
});

describe('the session signature with a Sui record (v4 proofs)', () => {
  const proofs5 = (ctx: WalletRecordContext, prk = PRK): WalletRecordProofs => {
    const a = deriveWalletAddresses(prk);
    return {
      stellar: { address: a.stellar, signature: sign('stellar', ctx, prk, a.stellar) },
      evm: { address: a.evm, signature: sign('evm', ctx, prk, a.evm) },
      near: { address: a.near, signature: sign('near', ctx, prk, a.near) },
      solana: { address: a.solana, signature: sign('solana', ctx, prk, a.solana) },
      sui: { address: a.sui, signature: sign('sui', ctx, prk, a.sui) },
    };
  };

  it('is the documented layout, v4 domain, stellar, evm, near, solana (when there) then sui', () => {
    const p = proofs5(CTX);
    expect(toHex(walletRecordSessionMessage(CTX, p))).toBe(referenceSessionMessage(CTX, p).toString('hex'));
    const { solana: _s, ...noSolana } = p;
    expect(toHex(walletRecordSessionMessage(CTX, noSolana))).toBe(referenceSessionMessage(CTX, noSolana).toString('hex'));
    const domains = [WALLET_RECORD_PROOFS_DOMAIN, WALLET_RECORD_PROOFS_DOMAIN_V2, WALLET_RECORD_PROOFS_DOMAIN_V3, WALLET_RECORD_PROOFS_DOMAIN_V4];
    expect(new Set(domains).size).toBe(4);
    for (const a of domains) for (const b of domains) if (a !== b) expect(a.startsWith(b)).toBe(false);
  });

  it('refuses a Sui record without the NEAR one (no such body)', () => {
    const { near: _n, solana: _s, ...noNear } = proofs5(CTX);
    expect(() => walletRecordSessionMessage(CTX, noNear)).toThrow(/NEAR/u);
  });

  it('no Sui or Solana record can be added to or taken from a signed body', async () => {
    const s = await sessionKey();
    const ctx = { ...CTX, sessionPublicKey: s.publicKey };
    const five = proofs5(ctx);
    const { sui, ...fourSolana } = five;
    const { solana, ...fourSui } = five;
    const sig5 = await signWalletRecordSession(s.privateKey, ctx, five);
    const sigSol = await signWalletRecordSession(s.privateKey, ctx, fourSolana);
    const sigSui = await signWalletRecordSession(s.privateKey, ctx, fourSui);
    expect(verifyWalletRecordSession(ctx, five, sig5)).toBe(true);
    expect(verifyWalletRecordSession(ctx, fourSui, sigSui)).toBe(true);
    for (const [p, sig] of [[fourSolana, sig5], [fourSui, sig5], [five, sigSol], [five, sigSui], [fourSolana, sigSui], [fourSui, sigSol]] as const) {
      expect(verifyWalletRecordSession(ctx, p, sig)).toBe(false);
    }
    const attacker = deriveWalletAddresses(OTHER_PRK);
    expect(verifyWalletRecordSession(ctx, { ...fourSolana, sui: { address: attacker.sui, signature: sign('sui', ctx, OTHER_PRK, attacker.sui) } }, sigSol)).toBe(false);
    expect(verifyWalletRecordSession(ctx, { ...five, sui: { ...sui!, address: attacker.sui } }, sig5)).toBe(false);
    expect(verifyWalletRecordSession(ctx, { ...five, solana: { ...solana!, address: attacker.solana } }, sig5)).toBe(false);
    expect(verifyWalletRecordSession(ctx, { ...five, sui: { ...sui!, signature: Uint8Array.from(sui!.signature, (x, i) => (i === 1 ? x ^ 1 : x)) } }, sig5)).toBe(false);
  });

  it('leaves v1, v2 and v3 exactly as before: the session messages hash to what the build before Sui made', () => {
    const p = proofs5(CTX);
    const { sui: _u, ...four } = p;
    const { solana: _s, ...three } = four;
    const { near: _n, ...two } = three;
    expect(toHex(sha256(walletRecordSessionMessage(CTX, two)))).toBe('f141b2701915933a98af0ea62e92f6ce55745d092d874457f94723815ffad7ce');
    expect(toHex(sha256(walletRecordSessionMessage(CTX, three)))).toBe('e8c62946f6f1f99f98918882827cab05f3424aa66209762005d751b3719ac984');
    expect(toHex(sha256(walletRecordSessionMessage(CTX, four)))).toBe('f22836d1c78327bf640fa77c688c18bebc99aa59eb81936929fd7f52fadf78ab');
  });
});

describe('the response check', () => {
  it('takes {recorded: true} only', () => {
    expect(isWalletRecordResponse({ recorded: true })).toBe(true);
    expect(isWalletRecordResponse({ recorded: 'yes' })).toBe(false);
    expect(isWalletRecordResponse(null)).toBe(false);
  });
});
