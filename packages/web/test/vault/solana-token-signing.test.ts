// Solana phase 3a in the vault's signing (vault/signing.ts), called directly: a token send is refused before any popup
// unless the build runs the token-send check (SubjectRules.solanaTokenSends, phase 3b's seam: no build sets it yet);
// with it, the subject is the message and the signer signs exactly it, from the session's own key. The rule's own
// refusals come first, in their words; a plain SOL send never needs the check.
import { ed25519 } from '@noble/curves/ed25519';
import { type PortRequest, SOLANA_TOKEN_REFUSALS, SOLANA_TRANSACTION_REFUSALS, type SignMethod, base64Decode, base64Encode, chainAddress, decodeSolanaTransaction, extractPrk, parsePortRequest, parseSolanaAddress, sha256, utf8 } from '@hana-id/core';
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { VaultError } from '../../src/vault/errors.ts';
import { type SignRequest, type SubjectRules, approvalSubject, demoRefusal, signRequest } from '../../src/vault/signing.ts';
import { DEMO_CANT_VALUE_WORDS, DEMO_NO_PRICE_WORDS } from '@hana-id/core/mainnet-demo';
import { tokenSendMessage } from './solana-token-message.ts';
import { suiSend } from '../sui-bytes.ts';

const prk = () => extractPrk(Uint8Array.from([...sha256(utf8('s1')), ...sha256(utf8('s2')).slice(0, 16)]));
const SOLANA = chainAddress(prk(), 'solana');
const ADDRESSES = { stellar: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ', evm: '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23', near: chainAddress(prk(), 'near'), solana: SOLANA };
const TO = base58.encode(sha256(utf8('a recipient')));
const BLOCKHASH = sha256(utf8('a devnet blockhash'));
const OFF: SubjectRules = { rawSign: 'off', testApp: true };
const ON: SubjectRules = { ...OFF, solanaTokenSends: true };

const wire = (msg: Uint8Array) => Uint8Array.from([1, ...new Uint8Array(64), ...msg]);
const req = (msg: Uint8Array): SignRequest => parsePortRequest({ v: 1, id: 'r1', method: 'solana_signTransaction' satisfies SignMethod, params: { network: 'devnet', transaction: base64Encode(wire(msg)) } }) as Extract<PortRequest, { method: SignMethod }>;
const refusal = (f: () => unknown): unknown => {
  try {
    f();
    return 'no error';
  } catch (e) {
    return e instanceof VaultError ? { code: e.code, message: e.message, data: e.data } : `other: ${(e as Error).message}`;
  }
};

describe('approvalSubject: a Solana token send', () => {
  it('is refused before any popup in a build without the token-send check (solana_token_check_off, 4100)', () => {
    expect(refusal(() => approvalSubject(req(tokenSendMessage(SOLANA, TO, BLOCKHASH)), ADDRESSES, OFF))).toEqual({
      code: 4100,
      message: SOLANA_TOKEN_REFUSALS.solana_token_check_off,
      data: { reason: 'solana_token_check_off', chain: 'solana' },
    });
    expect(SOLANA_TOKEN_REFUSALS.solana_token_check_off).toBe('Token sends aren’t on in this Journear Passport environment');
  });

  it('a request the rule refuses gets the rule’s own reason first, with or without the check', () => {
    for (const rules of [OFF, ON])
      for (const [over, reason] of [
        [{ token2022: true }, 'solana_token_2022'],
        [{ bare: true }, 'solana_token_no_recipient'],
        [{ decimals: 9 }, 'solana_token_wrong_decimals'],
        [{ amount: 0n }, 'solana_token_zero_amount'],
      ] as const)
        expect(refusal(() => approvalSubject(req(tokenSendMessage(SOLANA, TO, BLOCKHASH, over)), ADDRESSES, rules))).toEqual({ code: 4100, message: SOLANA_TRANSACTION_REFUSALS[reason], data: { reason, chain: 'solana' } });
    // Someone else's token send (another fee payer) is refused for this session.
    expect(refusal(() => approvalSubject(req(tokenSendMessage(TO, SOLANA, BLOCKHASH)), ADDRESSES, ON))).toMatchObject({ code: 4100, data: { reason: 'solana_other_fee_payer' } });
  });

  it('with the check: the subject is the message, and the signer signs exactly it with the session’s key', () => {
    const msg = tokenSendMessage(SOLANA, TO, BLOCKHASH);
    const r = req(msg);
    const subject = approvalSubject(r, ADDRESSES, ON);
    expect(subject).toMatchObject({ kind: 'solana_tx', chain: 'solana', address: SOLANA, context: { solanaNetwork: 'devnet' } });
    expect(Buffer.from(subject.bytes).equals(Buffer.from(msg))).toBe(true);
    const signed = signRequest(prk(), r, subject) as { signature: string; signedTransaction: string };
    expect(ed25519.verify(base58.decode(signed.signature), msg, parseSolanaAddress(SOLANA))).toBe(true);
    expect(Buffer.from(decodeSolanaTransaction(base64Decode(signed.signedTransaction)).messageBytes).equals(Buffer.from(msg))).toBe(true);
  });

  it('a plain SOL send needs no check (phase 1, unchanged)', () => {
    const me = parseSolanaAddress(SOLANA);
    const plain = Uint8Array.from([1, 0, 1, 3, ...me, ...base58.decode(TO), ...new Uint8Array(32), ...BLOCKHASH, 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
    expect(approvalSubject(req(plain), ADDRESSES, OFF)).toMatchObject({ kind: 'solana_tx' });
  });
});

// M3c (PR 542's review): the signer's network comes from the approved subject, never from the page's request alone;
// a request whose network no longer matches the subject's at signing time signs nothing. And the vault refuses a
// mint only mainnet lists on a devnet request before any popup (the offline network check, solana_other_network).
describe('the network the signer is given (M3c)', () => {
  const SUI = chainAddress(prk(), 'sui');
  const suiReq = (bytes: Uint8Array, network: string): SignRequest => ({ v: 1, id: 'r2', method: 'sui_signTransaction', params: { network, transaction: base64Encode(bytes) } }) as unknown as SignRequest;
  const notSigned = { code: 4100, message: 'The request could not be signed', data: { reason: 'invalid_request' } };

  it('a devnet request naming mainnet USDC is refused before any popup: solana_other_network', () => {
    const msg = tokenSendMessage(SOLANA, TO, BLOCKHASH, { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' });
    for (const rules of [OFF, ON]) expect(refusal(() => approvalSubject(req(msg), ADDRESSES, rules))).toEqual({ code: 4100, message: 'This token is on another Solana network', data: { reason: 'solana_other_network', chain: 'solana' } });
  });

  it('Solana: the approved devnet subject signs; a request or a subject that names another network at signing signs nothing', () => {
    const msg = tokenSendMessage(SOLANA, TO, BLOCKHASH);
    const r = req(msg);
    const subject = approvalSubject(r, ADDRESSES, ON);
    expect(() => signRequest(prk(), r, subject)).not.toThrow();
    // The page's request swapped after approval (a hostile page racing the port): refused, not signed for mainnet.
    const swapped = { ...r, params: { ...r.params, network: 'mainnet' } } as unknown as SignRequest;
    expect(refusal(() => signRequest(prk(), swapped, subject))).toEqual(notSigned);
    // A subject naming mainnet (no approval can, gate 2): refused too, whatever the request says.
    expect(refusal(() => signRequest(prk(), r, { ...subject, context: { solanaNetwork: 'mainnet' } } as never))).toEqual(notSigned);
    expect(refusal(() => signRequest(prk(), swapped, { ...subject, context: { solanaNetwork: 'mainnet' } } as never))).toEqual(notSigned);
  });

  it('Sui: the same, the subject’s testnet or nothing', () => {
    const bytes = suiSend(SUI);
    const r = suiReq(bytes, 'testnet');
    const subject = approvalSubject(r, { ...ADDRESSES, sui: SUI }, OFF);
    expect(subject).toMatchObject({ kind: 'sui_tx', context: { suiNetwork: 'testnet' } });
    expect(() => signRequest(prk(), r, subject)).not.toThrow();
    expect(refusal(() => signRequest(prk(), suiReq(bytes, 'mainnet'), subject))).toEqual(notSigned);
    expect(refusal(() => signRequest(prk(), r, { ...subject, context: { suiNetwork: 'mainnet' } } as never))).toEqual(notSigned);
  });
});

// M3c, the Tech Lead's approved short lines (2026-12-17, D1172): the page gets the short line; the error data keeps the
// reason, the case (`detail`) and, for a missing price, the token.
describe('a Solana or Sui demo refusal keeps its case in the error data (M3c)', () => {
  const MINT = 'So1aNaUn1istedMint1111111111111111111111111';
  const mainnet = { chain: 'evm' as const, chainId: 8453 };
  it('no price: the short line, with the reason, the detail and the token', () => {
    const e = demoRefusal({ ok: false, reason: 'mainnet_demo_unpriced', message: DEMO_NO_PRICE_WORDS, network: { chain: 'solana', network: 'mainnet' }, detail: 'a token the demo has no price for', token: MINT }, mainnet);
    expect(e.message).toBe('No price for this token, so the demo won’t sign it');
    expect(e.data).toMatchObject({ reason: 'mainnet_demo_unpriced', detail: 'a token the demo has no price for', token: MINT });
  });
  it('can’t value: the short line, with the reason and the detail; a refusal with neither gets no such fields', () => {
    const e = demoRefusal({ ok: false, reason: 'mainnet_demo_unknown_call', message: DEMO_CANT_VALUE_WORDS, network: { chain: 'sui', network: 'mainnet' }, detail: 'a Sui request for another network' }, mainnet);
    expect(e.message).toBe('The demo can’t value this, so it won’t sign it');
    expect(e.data).toMatchObject({ reason: 'mainnet_demo_unknown_call', detail: 'a Sui request for another network' });
    expect(e.data).not.toHaveProperty('token');
    const plain = demoRefusal({ ok: false, reason: 'mainnet_demo_unknown_call', message: 'x', network: null }, mainnet);
    expect(plain.data).not.toHaveProperty('detail');
    expect(plain.data).not.toHaveProperty('token');
  });
});
