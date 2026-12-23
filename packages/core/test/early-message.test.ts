// Which messages an approval window may show before the wallet is there (decode/early-message.ts, D1245): readable text
// that isn't a blind hash and names no account. The vault and the window both ask it.
import { describe, expect, it } from 'vitest';
import { EARLY_MESSAGE_MAX_BYTES, approvalContent, base64Encode, parsePortRequest, utf8 } from '../src/index.ts';
import { decodeApprovalRequest, decodeEarlyMessage } from '../src/decode/index.ts';

const EVM = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const G = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const HEX32 = 'ab'.repeat(32);
const B58 = '4Nd1mYw4rK4eYkJ8pZ4rCqTqY5B1QvJxkq5W5r7bq9Vd';
const near = (p: { message: string; recipient?: string; callbackUrl?: string }) =>
  approvalContent(parsePortRequest({ v: 1, id: 'a', method: 'near_signMessage', params: { recipient: 'app.example', nonce: base64Encode(new Uint8Array(32)), ...p } }) as never).bytes;

describe('decodeEarlyMessage', () => {
  it('readable text: exactly what the request’s own decoding gives', () => {
    const bytes = utf8('Confirm my quote:\n25 USDC for about 98 XLM.');
    for (const [kind, chain, b] of [['personal_sign', 'evm', bytes], ['stellar_message', 'stellar', bytes], ['near_message', 'near', near({ message: 'Hello', callbackUrl: 'https://app.example/cb' })]] as const) {
      const early = decodeEarlyMessage(kind, b);
      expect(early).not.toBeNull();
      expect(early).toEqual(decodeApprovalRequest({ kind, chain, address: 'x', context: {}, bytes: b } as never));
    }
  });

  it.each([
    ['nothing', ''],
    ['only spaces', '  \n '],
    ['32 characters (a blind hash by its length)', 'a'.repeat(32)],
    ['a hash in hex', HEX32],
    ['a hash in hex with 0x', ` 0x${HEX32} `],
    ['a sign-in message', 'app.example wants you to sign in with your Ethereum account:\n\nURI: https://app.example'],
    ['a sign-in message in odd spacing and case', 'app.example Wants you  to sign\nin with your Solana account'],
    ['an Ethereum-style address', `I own ${EVM}.`],
    ['the same in small letters', `I own ${EVM.toLowerCase()}`],
    ['a Stellar account', `Pay to ${G}, please`],
    ['a NEAR account', `account ${HEX32}`],
    ['a base58 key', `ed25519:${B58}`],
    ['a shortened address', 'Pay 0x2c75…5c23 now'],
    ['one shortened with dots', 'Pay 0x2c75...5c23 now'],
    ['one with spaces round the dots', 'Pay 0x2c75 … 5c23 now'],
    ['a shortened Stellar account', 'to GA7Q…VSGZ'],
    ['a shortened key', 'key 4Nd1..q9Vd'],
    ['a hidden direction mark', 'pay \u202Eeve'],
  ])('not %s', (_what, text) => {
    expect(decodeEarlyMessage('personal_sign', utf8(text))).toBeNull();
    expect(decodeEarlyMessage('stellar_message', utf8(text))).toBeNull();
    expect(decodeEarlyMessage('near_message', near({ message: text }))).toBeNull();
  });

  it('ordinary dots and stars are no address; nor is a name one it knows', () => {
    for (const text of ['Wait… then sign.', 'One more thing... sign here', 'Hello … world', '**Bold** words', 'v1.2.3 of app.example', 'I am alice.near'])
      expect(decodeEarlyMessage('personal_sign', utf8(text)), text).not.toBeNull();
  });

  it('nor bytes that aren’t text, a Stellar hash in base64, a NEAR recipient or callback naming an account, or one too long', () => {
    expect(decodeEarlyMessage('personal_sign', new Uint8Array([0xff, 0xfe, 1]))).toBeNull();
    expect(decodeEarlyMessage('stellar_message', utf8(base64Encode(new Uint8Array(32).fill(7))))).toBeNull();
    expect(decodeEarlyMessage('near_message', near({ message: 'Hello', recipient: HEX32 }))).toBeNull();
    expect(decodeEarlyMessage('near_message', near({ message: 'Hello', callbackUrl: `https://app.example/${EVM}` }))).toBeNull();
    expect(decodeEarlyMessage('near_message', utf8('Hello'))).toBeNull();
    expect(decodeEarlyMessage('personal_sign', utf8('x '.repeat(EARLY_MESSAGE_MAX_BYTES / 2)))).not.toBeNull();
    expect(decodeEarlyMessage('personal_sign', utf8(`${'x '.repeat(EARLY_MESSAGE_MAX_BYTES / 2)}x`))).toBeNull();
  });
});
