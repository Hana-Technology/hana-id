// The blind-hash rule's follow-ups (D1147, amending D1145), in core:
// 1. Solana and Sui messages: the rule reads the text they show (a Solana off-chain message's body, else the whole
//    message; both chains sign only readable text): 32 bytes, or only a 32-byte hash in hex (isSolanaHashMessage,
//    isSuiHashMessage; isBlindHashRequest for solana_signMessage and sui_signPersonalMessage). The window says it as
//    raw signing is.
// 2. Stellar messages also when they are exactly a 32-byte hash in canonical standard base64 (isBase64HashText,
//    isStellarHashMessage): 44 characters ending in "=", the standard alphabet, the unused bits zero, untrimmed.
import { describe, expect, it } from 'vitest';
import {
  SOLANA_OFFCHAIN_DOMAIN,
  base64Decode,
  base64Encode,
  classifySolanaMessage,
  encodeSolanaOffchainMessageV1,
  isBlindHashRequest,
  isHashMessage,
  isSolanaHashMessage,
  isStellarHashMessage,
  isSuiHashMessage,
  parsePortRequest,
  parseSolanaAddress,
  sha256,
  solanaMessageText,
  toHex,
  utf8,
} from '../src/index.ts';
import { decodeMessage, isBase58HashText, isBase64HashText, isHashMessageText, isSolanaSuiHashText, isStellarHashDecodedMessage } from '../src/decode/message.ts';
import { decodeApprovalRequest, summarizeApproval } from '../src/decode/index.ts';
import { base58 } from '@scure/base';

const EVM = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';
const STELLAR = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const SOLANA_KEY = new Uint8Array(32).fill(5);
const SOLANA = base58.encode(SOLANA_KEY);
const SUI = `0x${'05'.repeat(32)}`;
const HASH = sha256(utf8('a hash a verifier ties to an action'));
const HASH_HEX = toHex(HASH);
const HASH_B64 = base64Encode(HASH);
const READABLE_32 = 'Sign in to Partner App, please.!';
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const req = (method: string, params: unknown) => {
  const r = parsePortRequest({ v: 1, id: 'r1', method, params });
  if (!r) throw new Error(`bad request ${method}`);
  return r as Parameters<typeof isBlindHashRequest>[0];
};
const m64 = (bytes: Uint8Array) => ({ message: base64Encode(bytes) });

/** A version 0 off-chain message (format 1, UTF-8) for `signers`, over `body`: the specification's layout, by hand. */
function offchainV0(signers: readonly Uint8Array[], body: Uint8Array): Uint8Array {
  const len = Uint8Array.of(body.length & 0xff, body.length >> 8);
  return Uint8Array.from([...SOLANA_OFFCHAIN_DOMAIN, 0, ...new Uint8Array(32).fill(1), 1, signers.length, ...signers.flatMap((s) => [...s]), ...len, ...body]);
}

const HASH_TEXTS: [string, string][] = [
  ['32 readable characters', READABLE_32],
  ['the hash’s hex', HASH_HEX],
  ['the hash’s hex with 0x', `0x${HASH_HEX}`],
  ['the hash’s hex with 0X, upper case, spaces around', ` 0X${HASH_HEX.toUpperCase()} `],
];
const NOT_HASH_TEXTS: [string, string][] = [
  ['31 characters', READABLE_32.slice(0, 31)],
  ['33 characters', `${READABLE_32}!`],
  ['a sentence holding a hash', `Sign this: 0x${HASH_HEX}`],
  ['65 hex digits', `${HASH_HEX}0`],
  ['the hash in base64 (only Stellar reads base64)', HASH_B64],
];

describe('isHashMessageText: the text’s UTF-8, as isHashMessage reads bytes', () => {
  it.each(HASH_TEXTS)('%s: a hash', (_, text) => {
    expect(isHashMessageText(text)).toBe(true);
  });
  it.each(NOT_HASH_TEXTS)('%s: not', (_, text) => {
    expect(isHashMessageText(text)).toBe(false);
  });
});

describe('solanaMessageText: what the window shows, for any signer', () => {
  it('readable text: the text itself; bytes that aren’t text, empty or too long: null', () => {
    expect(solanaMessageText(utf8('Hello'))).toBe('Hello');
    expect(solanaMessageText(HASH)).toBeNull();
    expect(solanaMessageText(new Uint8Array(0))).toBeNull();
    expect(solanaMessageText(new Uint8Array(65536).fill(0x41))).toBeNull();
  });

  it('an off-chain message, version 1 or 0: its body, whoever its signers are (the signer check is the rule’s)', () => {
    const other = new Uint8Array(32).fill(9);
    expect(solanaMessageText(encodeSolanaOffchainMessageV1([SOLANA_KEY], 'Approve login'))).toBe('Approve login');
    expect(solanaMessageText(encodeSolanaOffchainMessageV1([SOLANA_KEY, other], HASH_HEX))).toBe(HASH_HEX);
    expect(solanaMessageText(offchainV0([SOLANA_KEY], utf8(READABLE_32)))).toBe(READABLE_32);
  });

  it('an off-chain message off the layout: null (the rule refuses it)', () => {
    const good = encodeSolanaOffchainMessageV1([SOLANA_KEY], HASH_HEX);
    for (const bad of [SOLANA_OFFCHAIN_DOMAIN, Uint8Array.from([...SOLANA_OFFCHAIN_DOMAIN, 2]), good.subarray(0, SOLANA_OFFCHAIN_DOMAIN.length + 2), Uint8Array.from([...good.subarray(0, good.length - HASH_HEX.length), 0xc3, 0x28])]) {
      expect(solanaMessageText(bad)).toBeNull();
    }
  });

  it('the rule’s answers are unchanged by its split: an off-chain message for others, or a sign-in for another address, is still refused', () => {
    const other = new Uint8Array(32).fill(9);
    expect(classifySolanaMessage(encodeSolanaOffchainMessageV1([SOLANA_KEY, other], 'hi'), SOLANA)).toMatchObject({ ok: false, reason: 'solana_offchain_other_signers' });
    expect(classifySolanaMessage(encodeSolanaOffchainMessageV1([other], 'hi'), SOLANA)).toMatchObject({ ok: false, reason: 'solana_offchain_other_signers' });
    expect(classifySolanaMessage(encodeSolanaOffchainMessageV1([SOLANA_KEY], `app.example wants you to sign in with your Solana account:\n${base58.encode(other)}`), SOLANA)).toMatchObject({ ok: false, reason: 'solana_sign_in_other_address' });
    expect(classifySolanaMessage(encodeSolanaOffchainMessageV1([SOLANA_KEY], 'Approve login'), SOLANA)).toMatchObject({ ok: true, message: { form: 'offchain', version: 1, text: 'Approve login' } });
    expect(classifySolanaMessage(offchainV0([SOLANA_KEY], utf8('Approve login')), SOLANA)).toMatchObject({ ok: true, message: { form: 'offchain', version: 0, format: 1, text: 'Approve login' } });
  });
});

describe('Solana and Sui: isSolanaHashMessage, isSuiHashMessage, isBlindHashRequest', () => {
  it.each(HASH_TEXTS)('%s: a hash, as the whole message, and (Solana) as an off-chain body, v1 or v0', (_, text) => {
    expect(isSolanaHashMessage(utf8(text))).toBe(true);
    expect(isSuiHashMessage(utf8(text))).toBe(true);
    expect(isSolanaHashMessage(encodeSolanaOffchainMessageV1([SOLANA_KEY], text))).toBe(true);
    expect(isSolanaHashMessage(offchainV0([SOLANA_KEY], utf8(text)))).toBe(true);
    expect(isBlindHashRequest(req('solana_signMessage', m64(utf8(text))))).toBe(true);
    expect(isBlindHashRequest(req('solana_signMessage', m64(encodeSolanaOffchainMessageV1([SOLANA_KEY], text))))).toBe(true);
    expect(isBlindHashRequest(req('sui_signPersonalMessage', m64(utf8(text))))).toBe(true);
  });

  it.each(NOT_HASH_TEXTS)('%s: not', (_, text) => {
    expect(isSolanaHashMessage(utf8(text))).toBe(false);
    expect(isSuiHashMessage(utf8(text))).toBe(false);
    expect(isSolanaHashMessage(encodeSolanaOffchainMessageV1([SOLANA_KEY], text))).toBe(false);
    expect(isBlindHashRequest(req('solana_signMessage', m64(utf8(text))))).toBe(false);
    expect(isBlindHashRequest(req('sui_signPersonalMessage', m64(utf8(text))))).toBe(false);
  });

  it('32 bytes that aren’t readable text are not (the chain’s own rule refuses them), nor hex behind a hidden character', () => {
    for (const bytes of [HASH, new Uint8Array(32).fill(0xff), utf8(`\ufeff${HASH_HEX}`), utf8(`${HASH_HEX}\u200b`)]) {
      expect(isSolanaHashMessage(bytes)).toBe(false);
      expect(isSuiHashMessage(bytes)).toBe(false);
    }
  });

  it('an off-chain envelope is not read by its own length: a 32-byte body is a hash, the envelope never 32 bytes', () => {
    const env = encodeSolanaOffchainMessageV1([SOLANA_KEY], READABLE_32);
    expect(env.length).toBeGreaterThan(32);
    expect(isHashMessage(env)).toBe(false);
    expect(isSolanaHashMessage(env)).toBe(true);
  });
});

describe('Stellar: a 32-byte hash in canonical standard base64', () => {
  it('caught: every 32-byte value’s base64, all 16 last characters a canonical encoding can end in', () => {
    const lasts = new Set<string>();
    for (let i = 0; i < 64; i++) {
      const bytes = sha256(utf8(`hash ${i}`));
      bytes[31] = i;
      const text = base64Encode(bytes);
      lasts.add(text[42] as string);
      expect(isBase64HashText(text), text).toBe(true);
      expect(isStellarHashMessage(utf8(text)), text).toBe(true);
      expect(isBlindHashRequest(req('stellar_signMessage', { message: text })), text).toBe(true);
      expect(isBlindHashRequest(req('stellar_signMessage', { message: utf8(text) })), text).toBe(true);
    }
    expect([...lasts].sort().join('')).toBe([...'AEIMQUYcgkosw048'].sort().join(''));
  });

  const urlSafe = base64Encode(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? 0xfb : i === 1 ? 0xff : i))).replace(/\+/g, '-').replace(/\//g, '_');
  const NEAR_MISSES: [string, string][] = [
    ['43 characters (no padding)', HASH_B64.slice(0, 43)],
    ['45 characters (another "=")', `${HASH_B64}=`],
    ['45 characters (another letter before the "=")', `${HASH_B64.slice(0, 43)}A=`],
    ['the URL-safe alphabet', urlSafe],
    ['the URL-safe alphabet, no padding', urlSafe.slice(0, 43)],
    ['"==" padding on 32 bytes’ worth', `${HASH_B64.slice(0, 42)}==`],
    ['31 bytes (44 characters, "==")', base64Encode(HASH.subarray(0, 31))],
    ['33 bytes (44 characters, no padding)', base64Encode(Uint8Array.from([...HASH, 1]))],
    ['34 bytes (48 characters, "=")', base64Encode(Uint8Array.from([...HASH, 1, 2]))],
    ['the last character’s unused bits set (decodes leniently to the same 32 bytes)', `${HASH_B64.slice(0, 42)}${B64[B64.indexOf(HASH_B64[42] as string) | 1]}=`],
    ['a "=" inside', `${HASH_B64.slice(0, 10)}=${HASH_B64.slice(11)}`],
    ['a space before', ` ${HASH_B64}`],
    ['a space after', `${HASH_B64} `],
    ['a newline after', `${HASH_B64}\n`],
    ['a CRLF after', `${HASH_B64}\r\n`],
    ['a space inside', `${HASH_B64.slice(0, 22)} ${HASH_B64.slice(22)}`],
    ['a line break inside (MIME style)', `${HASH_B64.slice(0, 22)}\n${HASH_B64.slice(22)}`],
    ['a tab before', `\t${HASH_B64}`],
    ['a "base64:" prefix', `base64:${HASH_B64}`],
  ];

  it('the near misses are what they say', () => {
    expect(HASH_B64).toHaveLength(44);
    expect(base64Decode(HASH_B64)).toHaveLength(32);
    expect(urlSafe).toHaveLength(44);
    expect(/[-_]/.test(urlSafe)).toBe(true);
    expect(NEAR_MISSES.find(([n]) => n.startsWith('31 bytes'))?.[1]).toHaveLength(44);
    expect(NEAR_MISSES.find(([n]) => n.startsWith('33 bytes'))?.[1]).toHaveLength(44);
    expect(NEAR_MISSES.find(([n]) => n.startsWith('45 characters (another "=")'))?.[1]).toHaveLength(45);
  });

  it.each(NEAR_MISSES)('not caught: %s', (_, text) => {
    expect(isBase64HashText(text)).toBe(false);
    expect(isStellarHashMessage(utf8(text))).toBe(false);
    expect(isBlindHashRequest(req('stellar_signMessage', { message: text }))).toBe(false);
  });

  it('only Stellar reads base64: personal_sign, Solana and Sui messages of the same text are not hashes', () => {
    expect(isHashMessage(utf8(HASH_B64))).toBe(false);
    expect(isBlindHashRequest(req('personal_sign', [`0x${toHex(utf8(HASH_B64))}`, EVM]))).toBe(false);
    expect(isBlindHashRequest(req('solana_signMessage', m64(utf8(HASH_B64))))).toBe(false);
    expect(isBlindHashRequest(req('sui_signPersonalMessage', m64(utf8(HASH_B64))))).toBe(false);
  });

  it('isStellarHashDecodedMessage keeps every form D1145 catches', () => {
    for (const bytes of [HASH, utf8(READABLE_32), utf8(`0x${HASH_HEX}`), utf8(HASH_B64)]) expect(isStellarHashDecodedMessage(decodeMessage(bytes))).toBe(true);
    expect(isStellarHashDecodedMessage(decodeMessage(utf8(`${READABLE_32}!`)))).toBe(false);
  });
});

describe('the window’s summary: raw signing’s, word for word, worked out from the bytes', () => {
  const raw = summarizeApproval(decodeApprovalRequest({ kind: 'raw', chain: 'evm', address: EVM, context: {}, bytes: HASH }), { address: EVM });
  const solana = (bytes: Uint8Array) => summarizeApproval(decodeApprovalRequest({ kind: 'solana_message', chain: 'solana', address: SOLANA, context: {}, bytes }), { address: SOLANA });
  const sui = (bytes: Uint8Array) => summarizeApproval(decodeApprovalRequest({ kind: 'sui_message', chain: 'sui', address: SUI, context: {}, bytes }), { address: SUI });
  const stellar = (bytes: Uint8Array) => summarizeApproval(decodeApprovalRequest({ kind: 'stellar_message', chain: 'stellar', address: STELLAR, context: {}, bytes }), { address: STELLAR });

  it.each(HASH_TEXTS)('%s: a Solana message, a Solana off-chain body and a Sui message are summarised as raw signing', (_, text) => {
    expect(solana(utf8(text))).toEqual(raw);
    expect(solana(encodeSolanaOffchainMessageV1([SOLANA_KEY], text))).toEqual(raw);
    expect(sui(utf8(text))).toEqual(raw);
  });

  it('a Stellar message in canonical base64 too; a near miss keeps today’s summary', () => {
    expect(stellar(utf8(HASH_B64))).toEqual(raw);
    expect(stellar(utf8(`${HASH_B64}\n`))).not.toEqual(raw);
    expect(stellar(utf8(`${HASH_B64}\n`)).warnings.some((w) => w.level === 'danger')).toBe(false);
  });

  it.each(NOT_HASH_TEXTS)('%s: today’s Solana and Sui summary, no red line', (_, text) => {
    for (const s of [solana(utf8(text)), sui(utf8(text))]) {
      expect(s).not.toEqual(raw);
      expect(s.warnings.some((w) => w.level === 'danger')).toBe(false);
    }
  });
});

describe('Solana and Sui: exactly 32 bytes in canonical base58 (the Tech Lead’s option A on the review’s L2)', () => {
  const zeroLed = Uint8Array.from({ length: 32 }, (_, i) => (i < 2 ? 0 : (i * 41 + 7) & 0xff));
  const HASH_B58 = base58.encode(HASH);
  const CAUGHT: [string, string][] = [
    ['a hash in base58', HASH_B58],
    ['a value with two leading zero bytes ("11" first)', base58.encode(zeroLed)],
    ['32 zero bytes (32 "1"s)', '1'.repeat(32)],
    ['a bare Solana address (decodes to its 32-byte key)', SOLANA],
    ['a real-looking address of 44 characters', base58.encode(new Uint8Array(32).fill(0xff))],
  ];
  const swap = (t: string, i: number, c: string) => `${t.slice(0, i)}${c}${t.slice(i + 1)}`;
  const NEAR_MISSES: [string, string][] = [
    ['31 bytes', base58.encode(HASH.subarray(0, 31))],
    ['33 bytes', base58.encode(Uint8Array.from([...HASH, 1]))],
    ['a "0" in it', swap(HASH_B58, 5, '0')],
    ['an "O" in it', swap(HASH_B58, 5, 'O')],
    ['an "I" in it', swap(HASH_B58, 5, 'I')],
    ['an "l" in it', swap(HASH_B58, 5, 'l')],
    ['a leading zero byte spelled without its "1" (31 bytes)', base58.encode(zeroLed).slice(1)],
    ['one "1" too many in front (33 bytes)', `1${base58.encode(zeroLed)}`],
    ['31 "1"s', '1'.repeat(31)],
    ['a space before', ` ${HASH_B58}`],
    ['a newline after', `${HASH_B58}\n`],
    ['a space inside', swap(HASH_B58, 10, ' ')],
    // Within the 44-character bound, so the whitespace itself is what refuses them.
    ['32 zero bytes’ spelling with a newline after', `${'1'.repeat(32)}\n`],
    ['32 zero bytes’ spelling with a space before', ` ${'1'.repeat(32)}`],
    ['a tab after a short spelling', `${base58.encode(zeroLed)}\t`],
    ['a "solana:" prefix', `solana:${HASH_B58}`],
  ];

  it('the fixtures are what they say', () => {
    expect(base58.decode(HASH_B58)).toHaveLength(32);
    expect(base58.encode(zeroLed).startsWith('11')).toBe(true);
    expect(base58.encode(zeroLed)[2]).not.toBe('1');
    expect(SOLANA).toBe(base58.encode(SOLANA_KEY));
    for (const [, t] of NEAR_MISSES.slice(2, 6)) expect(t).toHaveLength(HASH_B58.length);
  });

  it.each(CAUGHT)('caught: %s, as a Solana or Sui message, a Solana off-chain body, and in the window’s summary', (_, text) => {
    expect(isBase58HashText(text)).toBe(true);
    expect(isSolanaSuiHashText(text)).toBe(true);
    expect(isSolanaHashMessage(utf8(text))).toBe(true);
    expect(isSuiHashMessage(utf8(text))).toBe(true);
    expect(isSolanaHashMessage(encodeSolanaOffchainMessageV1([SOLANA_KEY], text))).toBe(true);
    expect(isBlindHashRequest(req('solana_signMessage', m64(utf8(text))))).toBe(true);
    expect(isBlindHashRequest(req('sui_signPersonalMessage', m64(utf8(text))))).toBe(true);
    const raw = summarizeApproval(decodeApprovalRequest({ kind: 'raw', chain: 'evm', address: EVM, context: {}, bytes: HASH }), { address: EVM });
    expect(summarizeApproval(decodeApprovalRequest({ kind: 'solana_message', chain: 'solana', address: SOLANA, context: {}, bytes: utf8(text) }), { address: SOLANA })).toEqual(raw);
    expect(summarizeApproval(decodeApprovalRequest({ kind: 'sui_message', chain: 'sui', address: SUI, context: {}, bytes: utf8(text) }), { address: SUI })).toEqual(raw);
  });

  it.each(NEAR_MISSES)('not caught: %s', (_, text) => {
    expect(isBase58HashText(text)).toBe(false);
    expect(isSolanaHashMessage(utf8(text))).toBe(false);
    expect(isSuiHashMessage(utf8(text))).toBe(false);
    expect(isBlindHashRequest(req('solana_signMessage', m64(utf8(text))))).toBe(false);
  });

  it('the length bounds are exact (32 zero bytes, and 2^256 − 1), and a long message is refused without decoding it', () => {
    expect(base58.encode(new Uint8Array(32))).toHaveLength(32);
    expect(base58.encode(new Uint8Array(32).fill(0xff))).toHaveLength(44);
    expect(isBase58HashText('1'.repeat(32))).toBe(true);
    expect(isBase58HashText(base58.encode(new Uint8Array(32).fill(0xff)))).toBe(true);
    const long = 'a'.repeat(65_535);
    const start = performance.now();
    expect(isBase58HashText(long)).toBe(false);
    expect(isSolanaHashMessage(utf8(long))).toBe(false);
    expect(isSuiHashMessage(utf8(long))).toBe(false);
    expect(performance.now() - start).toBeLessThan(200);
  });

  it('only Solana and Sui read base58: personal_sign and Stellar messages of the same text are not hashes', () => {
    for (const text of [HASH_B58, SOLANA]) {
      expect(text.length).toBeGreaterThan(32);
      expect(isBlindHashRequest(req('personal_sign', [`0x${toHex(utf8(text))}`, EVM]))).toBe(false);
      expect(isBlindHashRequest(req('stellar_signMessage', { message: text }))).toBe(false);
    }
  });
});
