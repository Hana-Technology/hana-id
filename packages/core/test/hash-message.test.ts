// A message that is a blind hash (isHashMessage, the stricter rule for blind message signatures): exactly 32 bytes,
// whatever they read as (H1), or readable text that, trimmed, is only a 32-byte hash in hex (H2). Such a message
// follows the raw-signing rule (isBlindHashRequest, for personal_sign and stellar_signMessage only); every other
// message keeps today's handling, the amber "can't read" window for other unreadable bytes word for word.
import { keccak_256 } from '@noble/hashes/sha3';
import { describe, expect, it } from 'vitest';
import {
  HASH_MESSAGE_OFF_RULE,
  TEST_APP_HASH_RULE,
  TEST_APP_RAW_RULE,
  base64Encode,
  from0xHex,
  isBlindHashRequest,
  isHashMessage,
  isSignMethod,
  mainnetOfRequest,
  parsePortRequest,
  toHex,
  utf8,
} from '../src/index.ts';
import { HASH_MESSAGE_BYTES, decodeMessage, isHashDecodedMessage } from '../src/decode/message.ts';
import { decodeApprovalRequest, summarizeApproval, summaryString } from '../src/decode/index.ts';
import monad from './fixtures/sodax-monad-message.json' with { type: 'json' };

const EVM = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';
const STELLAR = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const HASH = keccak_256(utf8('a hash a verifier ties to an action'));
const HASH_HEX = toHex(HASH);

const req = (method: string, params: unknown) => {
  const r = parsePortRequest({ v: 1, id: 'r1', method, params });
  if (!r) throw new Error(`bad request ${method}`);
  return r as Parameters<typeof isBlindHashRequest>[0];
};
/** personal_sign of these bytes, as the port carries them (0x hex). */
const personal = (bytes: Uint8Array) => req('personal_sign', [`0x${toHex(bytes)}`, EVM]);
/** A deterministic byte string of `n` bytes (no Math.random: the same bytes every run). */
const bytesOf = (n: number, seed = 1): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 73 + seed * 151 + 17) & 0xff);
const ascii = (n: number): string => 'Sign in to Partner App, please. '.repeat(4).slice(0, n);

describe('isHashMessage: H1, exactly 32 bytes whatever they read as', () => {
  it('is 32, and the rule names it', () => {
    expect(HASH_MESSAGE_BYTES).toBe(32);
  });

  it.each([
    ['a keccak hash', HASH],
    ['32 zero bytes', new Uint8Array(32)],
    ['32 0xff bytes', new Uint8Array(32).fill(0xff)],
    ['32 pseudo-random bytes', bytesOf(32)],
    ['32 other pseudo-random bytes', bytesOf(32, 9)],
    ['32 printable characters that read as text', utf8(ascii(32))],
    ['32 hex characters (a login nonce signed as text)', utf8('0123456789abcdef0123456789abcdef')],
    ['32 bytes of multi-byte text', utf8('ąęółśżźćńąęółśż\u0105')],
  ])('%s', (_, bytes) => {
    expect(bytes.length).toBe(32);
    expect(isHashMessage(bytes)).toBe(true);
  });

  it('32 printable characters read as text, and are a hash all the same (the length decides, not readability)', () => {
    const m = decodeMessage(utf8(ascii(32)));
    expect(m.text).toBe(ascii(32));
    expect(isHashDecodedMessage(m)).toBe(true);
  });

  it.each([0, 1, 16, 31, 33, 48, 64, 65, 66, 200])('%i bytes of anything are not (31 and 33 included)', (n) => {
    expect(isHashMessage(bytesOf(n))).toBe(false);
    expect(isHashMessage(new Uint8Array(n))).toBe(false);
    if (n > 0) expect(isHashMessage(utf8(ascii(n)))).toBe(false);
  });

  it('the empty message is not', () => {
    expect(isHashMessage(new Uint8Array(0))).toBe(false);
  });
});

describe('isHashMessage: H2, readable text that, trimmed, is only a 32-byte hash in hex', () => {
  const lower = HASH_HEX.toLowerCase();
  const upper = HASH_HEX.toUpperCase();
  const mixed = [...lower].map((c, i) => (i % 2 ? c.toUpperCase() : c)).join('');

  it.each([
    ['0x and 64 lower-case hex', `0x${lower}`],
    ['64 hex without 0x', lower],
    ['upper case', upper],
    ['upper case with 0x', `0x${upper}`],
    ['mixed case', `0x${mixed}`],
    ['mixed case without 0x', mixed],
    ['an upper-case 0X prefix', `0X${lower}`],
    ['spaces around it', `  0x${lower}  `],
    ['a trailing newline', `0x${lower}\n`],
    ['a leading newline and a trailing CRLF', `\n${lower}\r\n`],
    ['tabs around it', `\t0x${lower}\t`],
    ['no-break spaces around it', `\u00a00x${lower}\u00a0`],
  ])('%s', (_, text) => {
    const m = decodeMessage(utf8(text));
    expect(m.text, 'readable text').not.toBeNull();
    expect(isHashMessage(utf8(text))).toBe(true);
  });

  it.each([
    ['62 hex digits', lower.slice(0, 62)],
    ['63 hex digits', lower.slice(0, 63)],
    ['63 hex digits with 0x', `0x${lower.slice(0, 63)}`],
    ['65 hex digits', `${lower}a`],
    ['66 hex digits', `${lower}ab`],
    ['66 hex digits with 0x', `0x${lower}ab`],
    ['a hash inside a sentence', `Sign this: 0x${lower}`],
    ['a hash and a full stop', `0x${lower}.`],
    ['a hash with a space inside', `0x${lower.slice(0, 32)} ${lower.slice(32)}`],
    ['two hashes', `0x${lower}\n0x${lower}`],
    ['64 characters that aren’t all hex', `0x${lower.slice(0, 63)}g`],
    ['0x0x and the hash', `0x0x${lower}`],
    ['a bare 0x', '0x'],
  ])('%s is not', (_, text) => {
    expect(utf8(text).length).not.toBe(32);
    expect(isHashMessage(utf8(text))).toBe(false);
  });

  it('only readable text counts for H2: hex text behind a character the window can’t show is not H2 (it stays amber, shown as its bytes)', () => {
    for (const text of [`\ufeff0x${lower}`, `0x${lower}\u200b`, `0x${lower}\u0000`]) {
      expect(decodeMessage(utf8(text)).text, JSON.stringify(text)).toBeNull();
      expect(isHashMessage(utf8(text)), JSON.stringify(text)).toBe(false);
    }
  });

  it('known limits, pinned so a change is a choice: base64 or base58 text, a hash padded to 33 bytes, UTF-16 hex', () => {
    // Base64 is caught for Stellar only (D1147: isStellarHashMessage); isHashMessage itself stays as it was.
    expect(isHashMessage(utf8(base64Encode(HASH)))).toBe(false);
    expect(isHashMessage(Uint8Array.of(...HASH, 0))).toBe(false);
    const utf16 = new Uint8Array([...`0x${lower}`].flatMap((c) => [c.charCodeAt(0), 0]));
    expect(isHashMessage(utf16)).toBe(false);
  });
});

describe('isHashMessage: other messages keep today’s handling', () => {
  it.each([
    ['“Sign here ✍️” (U+FE0F)', utf8('Sign here ✍️')],
    ['a family emoji (U+200D)', utf8('Welcome 👨‍👩‍👧')],
    ['text starting with a BOM', utf8('\ufeffSign in to Partner')],
    ['a trailing NUL', utf8('Sign in to Partner\u0000')],
    ['48 pseudo-random bytes', bytesOf(48)],
    ['2 bytes that aren’t UTF-8', Uint8Array.of(0xff, 0xfe)],
  ])('%s: unreadable (amber, as today), and not a hash', (_, bytes) => {
    expect(bytes.length).not.toBe(32);
    expect(decodeMessage(bytes).text).toBeNull();
    expect(isHashMessage(bytes)).toBe(false);
  });

  it('readable text in every script stays readable and is not a hash (unless exactly 32 bytes)', () => {
    for (const text of ['مرحبا، سجّل الدخول إلى التطبيق', 'नमस्ते, ऐप में साइन इन करें', 'สวัสดี ลงชื่อเข้าใช้', 'Go 🚀 now', 'Hi 👍🏽 there', 'Line one\r\nLine two\tTabbed\u00a0nbsp']) {
      expect(decodeMessage(utf8(text)).text, text).toBe(text);
      expect(isHashMessage(utf8(text)), text).toBe(utf8(text).length === 32);
    }
  });
});

describe('our own code’s messages are not hashes (held off 32 bytes)', () => {
  const SIWE = [
    'partner.example wants you to sign in with your Ethereum account:',
    EVM,
    '',
    'Sign in to Partner App.',
    '',
    'URI: https://partner.example',
    'Version: 1',
    'Chain ID: 84532',
    'Nonce: 32891756',
    'Issued At: 2026-12-17T10:00:00.000Z',
  ].join('\n');
  // Copies, each where it lives: the demo (apps/demo/src/requests.ts TEST_MESSAGE, and near-card.ts) and smoke
  // (apps/smoke/src/vault-page.ts) also hold their own with an import; the sample partner is another repository
  // (src/pages/SignPage.tsx's defaults, examples/sodax-wallet-kit/src/widget/quote.ts quoteMessage).
  const OURS: Record<string, string> = {
    SIWE,
    'demo TEST_MESSAGE': 'Journear Passport demo (test networks): this signature proves nothing and moves nothing.',
    'demo NEAR_TEST_MESSAGE': 'Journear Passport demo (test networks): signing in with NEAR. This signature moves nothing.',
    'smoke personal_sign': 'Journear Passport smoke test: personal_sign',
    'sample EVM message': 'Sign in to the Journear Passport × Sodax sample',
    'sample Stellar message': 'Hello from the Journear Passport × Sodax sample',
    'sample quoteMessage': [
      'Partner: swap widget demo',
      'Quote from Sodax: 1 USDC on Base for about 0.99 USDC on Stellar',
      `Quoted at ${new Date(Date.UTC(2026, 11, 17)).toISOString()}`,
      'This signature moves no funds.',
    ].join('\n'),
  };
  it.each(Object.entries(OURS))('%s', (_, text) => {
    expect(utf8(text).length).not.toBe(32);
    expect(isHashMessage(utf8(text))).toBe(false);
    expect(isBlindHashRequest(personal(utf8(text)))).toBe(false);
    expect(isBlindHashRequest(req('stellar_signMessage', { message: text }))).toBe(false);
  });
});

describe('Sodax’s real form: the MPC relay’s withdraw message (SDK 2.4.0, captured offline)', () => {
  it('the fixture is the SDK’s own hash of its five fields', () => {
    const m = monad.message;
    const word8 = (n: string) => from0xHex(`0x${BigInt(n).toString(16).padStart(16, '0')}`);
    const packed = new Uint8Array([...from0xHex(m.to), ...from0xHex(m.data), ...word8(m.nonce), ...word8(m.chainId), ...from0xHex(m.sender)]);
    expect(`0x${toHex(keccak_256(packed))}`).toBe(monad.hash);
    expect(m.chainId).toBe('48');
  });

  it('is a hash message in either form a wallet may get it: the 32 bytes (0x hex, the SDK’s) or the hex as text', () => {
    const bytes = from0xHex(monad.hash);
    expect(bytes.length).toBe(32);
    expect(isHashMessage(bytes)).toBe(true);
    expect(isHashMessage(utf8(monad.hash))).toBe(true);
    expect(isBlindHashRequest(req('personal_sign', [monad.hash, EVM]))).toBe(true);
    expect(isBlindHashRequest(personal(utf8(monad.hash)))).toBe(true);
  });
});

describe('isBlindHashRequest: which requests the rule reaches, and no way around it by encoding', () => {
  const lower = HASH_HEX.toLowerCase();

  it('personal_sign: the hash as bytes, or its hex as UTF-8 text with or without 0x, in any case', () => {
    expect(isBlindHashRequest(personal(HASH))).toBe(true);
    expect(isBlindHashRequest(req('personal_sign', [`0x${HASH_HEX.toUpperCase()}`, EVM]))).toBe(true);
    for (const text of [`0x${lower}`, lower, lower.toUpperCase(), ` 0x${lower}\n`]) expect(isBlindHashRequest(personal(utf8(text))), text).toBe(true);
  });

  it('stellar_signMessage: a 32-byte array, a 32-character string, or the hash’s hex as a string', () => {
    expect(isBlindHashRequest(req('stellar_signMessage', { message: HASH }))).toBe(true);
    expect(isBlindHashRequest(req('stellar_signMessage', { message: HASH, address: STELLAR }))).toBe(true);
    expect(isBlindHashRequest(req('stellar_signMessage', { message: ascii(32) }))).toBe(true);
    for (const text of [`0x${lower}`, lower, `0X${lower.toUpperCase()}`]) expect(isBlindHashRequest(req('stellar_signMessage', { message: text })), text).toBe(true);
    // The same text as bytes or as a string is the same message.
    expect(isBlindHashRequest(req('stellar_signMessage', { message: utf8(`0x${lower}`) }))).toBe(true);
  });

  it('31 and 33 bytes are not, in either method', () => {
    for (const n of [31, 33]) {
      expect(isBlindHashRequest(personal(bytesOf(n)))).toBe(false);
      expect(isBlindHashRequest(req('stellar_signMessage', { message: bytesOf(n) }))).toBe(false);
      expect(isBlindHashRequest(req('stellar_signMessage', { message: ascii(n) }))).toBe(false);
    }
  });

  it('other methods are untouched (NEAR messages, typed data, raw, transactions); Solana and Sui bytes that aren’t text are not hashes', () => {
    const b64 = base64Encode(HASH);
    expect(isBlindHashRequest(req('near_signMessage', { message: ascii(32), recipient: 'app.example', nonce: base64Encode(new Uint8Array(32)) }))).toBe(false);
    expect(isBlindHashRequest(req('near_signMessage', { message: `0x${lower}`, recipient: 'app.example', nonce: base64Encode(new Uint8Array(32)) }))).toBe(false);
    expect(isBlindHashRequest(req('solana_signMessage', { message: b64 }))).toBe(false);
    expect(isBlindHashRequest(req('sui_signPersonalMessage', { message: b64 }))).toBe(false);
    expect(isBlindHashRequest(req('hana_signRaw', { chain: 'evm', digest: HASH }))).toBe(false);
    const typed = JSON.stringify({ types: { EIP712Domain: [{ name: 'name', type: 'string' }], M: [{ name: 'h', type: 'bytes32' }] }, primaryType: 'M', domain: { name: 'X' }, message: { h: `0x${lower}` } });
    expect(isBlindHashRequest(req('eth_signTypedData_v4', [EVM, typed]))).toBe(false);
  });

  it('a message names no network: mainnetOfRequest stays null; the refusal is the raw rule’s kind, not a mainnet one', () => {
    expect(mainnetOfRequest(personal(HASH))).toBeNull();
    expect(mainnetOfRequest(req('stellar_signMessage', { message: HASH }))).toBeNull();
  });

  it('eth_sign stays a method Journear doesn’t have', () => {
    expect(isSignMethod('eth_sign')).toBe(false);
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'eth_sign', params: [EVM, `0x${lower}`] })).toBeNull();
  });
});

describe('the two developer-facing refusals, word for word (the Tech Lead’s approved wording)', () => {
  it('a test app’s, beside the raw rule it mirrors, and a live app’s with raw signing off', () => {
    expect(TEST_APP_HASH_RULE).toBe('Test apps (pk_test_ keys) can’t sign a hash: it can be a mainnet action');
    expect(HASH_MESSAGE_OFF_RULE).toBe('Signing a hash is off for this app');
    expect(TEST_APP_RAW_RULE).toBe('Test apps (pk_test_ keys) can’t use raw signing: a raw digest can be a mainnet transaction');
  });
});

describe('the window’s summary of a blind hash message: raw signing’s, word for word, worked out from the bytes', () => {
  const lower = HASH_HEX.toLowerCase();
  const summary = (kind: 'personal_sign' | 'stellar_message', bytes: Uint8Array) =>
    summarizeApproval(decodeApprovalRequest({ kind, chain: kind === 'personal_sign' ? 'evm' : 'stellar', address: kind === 'personal_sign' ? EVM : STELLAR, context: {}, bytes }), { address: EVM });
  const raw = summarizeApproval(decodeApprovalRequest({ kind: 'raw', chain: 'evm', address: EVM, context: {}, bytes: HASH }), { address: EVM });

  it('raw signing’s own words (no new window wording)', () => {
    expect(summaryString(raw.headline, 'Partner App')).toBe('Partner App wants you to sign something Journear can’t read');
    expect(raw.warnings).toEqual([
      { level: 'danger', code: 'raw_signing', short: ['Asks you to sign something Journear can’t read'], text: ['Signing this could hand over your whole account and everything in it. Reject it unless you know exactly why you’re signing.'] },
    ]);
    expect(raw.explainable).toBe(false);
  });

  it.each([
    ['personal_sign, 32 bytes', 'personal_sign', HASH],
    ['personal_sign, 32 readable characters', 'personal_sign', utf8(ascii(32))],
    ['personal_sign, the hash’s hex as text', 'personal_sign', utf8(`0x${lower}`)],
    ['personal_sign, the hash’s hex in upper case with spaces', 'personal_sign', utf8(` ${lower.toUpperCase()} `)],
    ['a Stellar message, 32 bytes', 'stellar_message', HASH],
    ['a Stellar message, the hash’s hex as text', 'stellar_message', utf8(lower)],
  ] as const)('%s: summarised exactly as raw signing is (red, not explainable, no amber line)', (_, kind, bytes) => {
    expect(summary(kind, bytes)).toEqual(raw);
  });

  it.each([
    ['31 readable characters', utf8(ascii(31)), 'Partner App wants you to sign a message', []],
    ['33 readable characters', utf8(ascii(33)), 'Partner App wants you to sign a message', []],
    ['48 unreadable bytes', bytesOf(48), 'Partner App wants you to sign a message Journear can’t read', ['cannot_explain']],
    ['a hash inside a sentence', utf8(`Sign this: 0x${lower}`), 'Partner App wants you to sign a message', []],
  ])('%s: today’s summary, unchanged', (_, bytes, headline, codes) => {
    for (const kind of ['personal_sign', 'stellar_message'] as const) {
      const s = summary(kind, bytes);
      expect(summaryString(s.headline, 'Partner App'), kind).toBe(headline);
      expect(s.warnings.map((w) => w.code), kind).toEqual(codes);
      expect(s.warnings.some((w) => w.level === 'danger'), kind).toBe(false);
    }
  });
});
