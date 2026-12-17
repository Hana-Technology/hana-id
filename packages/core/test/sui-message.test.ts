// Sui personal-message signing (phase 2a, D1112): the message rule (sui/message.ts classifySuiMessage), which reuses
// Solana's strict text rule and sign-in detector; the signer, byte for byte against @mysten/sui 3.1.2 (a dev
// dependency of these tests only); and the separation from transactions by Sui's intent.
import { ed25519 } from '@noble/curves/ed25519';
import { bcs } from '@mysten/sui/bcs';
import { messageWithIntent } from '@mysten/sui/cryptography';
import { verifyPersonalMessageSignature, verifyTransactionSignature } from '@mysten/sui/verify';
import { blake2b } from '@noble/hashes/blake2';
import { describe, expect, it } from 'vitest';
import { base64Decode, toHex, utf8 } from '../src/bytes.ts';
import { SOLANA_MAX_MARKS, SOLANA_MESSAGE_REFUSALS, classifySolanaMessage } from '../src/solana/message.ts';
import {
  SUI_MESSAGE_MAX_BYTES,
  SUI_MESSAGE_REFUSALS,
  SUI_MESSAGE_RESERVED_PREFIX,
  SUI_PERSONAL_MESSAGE_INTENT,
  SUI_SIGN_IN_FIRST_LINE_END,
  SUI_TRANSACTION_INTENT,
  type SuiMessageRefusalReason,
  classifySuiMessage,
  signSuiPersonalMessage,
  signSuiTransfer,
  suiPersonalMessageSigningDigest,
  suiSignInDomain,
  suiTransactionSigningDigest,
  suiUleb128,
} from '../src/sui/index.ts';
import { MISSED_OVERLAY_RANGES, codePointsOf, combiningClassOneRanges } from './overlay-marks.ts';
import { OTHER, OTHER_ADDRESS, PLAIN, USER, USER_ADDRESS, USER_SEED } from './sui-fixtures.ts';

const text = (s: string): Uint8Array => utf8(s);
const reasonOf = (bytes: Uint8Array, me = USER_ADDRESS): SuiMessageRefusalReason | 'ok' => {
  const r = classifySuiMessage(bytes, me);
  return r.ok ? 'ok' : r.reason;
};
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
// A Solana address for the shared-rule comparison (no corpus text holds its key).
const SOME_SOLANA = '11111111111111111111111111111112';

describe('the rule', () => {
  it('signs readable text, multi-line and non-ASCII included, exactly as sent; a tab or line break first too (no first-byte rule on Sui)', () => {
    for (const s of ['Hello', 'Sign in to Example\nNonce: 42\r\nIssued At: 2026-12-16', 'Tab\tinside', 'Ünïcødé ✓ 日本語', ' leading space', '\tHello', '\nHello', 'Selamat datang ke Journear']) {
      const r = classifySuiMessage(text(s), USER_ADDRESS);
      expect(r).toMatchObject({ ok: true, message: { text: s } });
      expect(r.ok && toHex(r.message.bytes)).toBe(toHex(text(s)));
    }
  });

  it('refuses no bytes, and more than 65,535 (65,535 is signed)', () => {
    expect(reasonOf(new Uint8Array(0))).toBe('sui_message_empty');
    expect(reasonOf(new Uint8Array(SUI_MESSAGE_MAX_BYTES).fill(0x61))).toBe('ok');
    expect(reasonOf(new Uint8Array(SUI_MESSAGE_MAX_BYTES + 1).fill(0x61))).toBe('sui_message_too_long');
    expect(SUI_MESSAGE_MAX_BYTES).toBe(65535);
  });

  it('refuses anything that starts with "hana-id" (Journear Passport’s own signing domains), with or without the rest of a statement', () => {
    expect(SUI_MESSAGE_RESERVED_PREFIX).toBe('hana-id');
    for (const s of ['hana-id', 'hana-id/wallet-record/v1', 'hana-id-session-v1:abc', 'hana-idx']) expect(reasonOf(text(s)), s).toBe('sui_message_reserved');
    // A statement's own bytes: the domain then 0x00 (not text either, but the prefix answers first).
    expect(reasonOf(Uint8Array.from([...text('hana-id/wallet-record/v1'), 0, 1, 2]))).toBe('sui_message_reserved');
    // Only the start counts, and only the exact prefix.
    for (const s of ['Hello hana-id', 'Hana-id', ' hana-id', 'hana_id', 'hana-i']) expect(reasonOf(text(s)), s).toBe('ok');
  });

  it.each([
    ['a byte-order mark first', '﻿Hello'],
    ['a right-to-left override', 'Pay ‮evil'],
    ['a zero-width space', 'Hel​lo'],
    ['a control character inside', 'Hello\u0007'],
    ['DEL', 'Hello\u007f'],
    ['a C1 control', 'Hello\u0085'],
    ['a variation selector', 'Ok️'],
    ['a soft hyphen (default-ignorable)', 'Hel­lo'],
    ['a Hangul filler', 'Hiㅤthere'],
    ['a braille blank', 'Pay⠀evil'],
    ['an ideographic space', 'Pay　evil'],
    ['a no-break space', 'Pay evil'],
    ['the musical null notehead', 'Hi\u{1d159}'],
    ['a lone carriage return', 'Pay 1 SUI\rPay 100 SUI'],
    ['an enclosing mark', 'Ok⃝'],
    ['an overlay mark', 'P̶a̶y̶'],
    ['four marks on one letter', 'e\u0301\u0302\u0303\u0304vil'],
    ['two pairs of marks around a joiner', 'á̂‍́̂'],
  ])('refuses text with %s (invisible, blank-looking or stacking: Solana’s strict rule)', (_, s) => {
    expect(reasonOf(text(s))).toBe('sui_message_not_text');
  });

  it.each(MISSED_OVERLAY_RANGES)('refuses one overlay mark of %s (Solana’s strict rule)', (_, lo, hi) => {
    for (let cp = lo; cp <= hi; cp++) expect(reasonOf(text(`Pay a${String.fromCodePoint(cp)}b`)), cp.toString(16)).toBe('sui_message_not_text');
  });

  it('refuses every code point of combining class 1 alone on a letter', () => {
    const marks = codePointsOf(combiningClassOneRanges());
    expect(marks.length).toBeGreaterThan(0);
    for (const cp of marks) expect(reasonOf(text(`a${String.fromCodePoint(cp)}`)), cp.toString(16)).toBe('sui_message_not_text');
  });

  it.each([
    ['Hindi', 'नमस्ते, यह संदेश पढ़कर हस्ताक्षर करें।'],
    ['Tamil', 'வணக்கம், இந்த செய்தியைப் படித்து கையொப்பமிடுங்கள்.'],
    ['Thai', 'สวัสดีครับ กรุณาอ่านข้อความนี้ก่อนลงชื่อ ที่นี่'],
    ['Arabic', 'مرحبا، يرجى قراءة هذه الرسالة قبل التوقيع. شكراً'],
    ['Arabic with vowel marks', 'مَرْحَبًا بِكُمْ، شُكْرًا لِلْقِرَاءَةِ'],
    ['an accent written as a combining mark', 'Café au lait'],
    ['two marks on one letter (Vietnamese)', 'Việt Nam'],
    ['three marks on one letter (Hindi: nukta, vowel sign, anusvara)', 'ज़िंदगी'],
  ])('signs %s text (combining marks allowed, up to Solana’s limit on one letter)', (_, s) => {
    expect(/\p{M}/u.test(s)).toBe(true);
    expect(reasonOf(text(s))).toBe('ok');
  });

  it('the mark limit is Solana’s own constant: exactly it on one letter is signed, one more refused', () => {
    const marks = (n: number) => `a${'́'.repeat(n)}`;
    expect(reasonOf(text(marks(SOLANA_MAX_MARKS)))).toBe('ok');
    expect(reasonOf(text(marks(SOLANA_MAX_MARKS + 1)))).toBe('sui_message_not_text');
  });

  // D1119: three marks on one letter are signed, four refused.
  it('signs a letter with three combining marks and refuses one with four; the Hindi words with three are signed', () => {
    expect(SOLANA_MAX_MARKS).toBe(3);
    for (const s of ['e\u0301\u0302\u0303vil', 'ที่\u0e49', 'ज़िंदगी', 'पढ़ें', 'बड़ों', 'कपड़ों']) expect(reasonOf(text(s)), s).toBe('ok');
    for (const s of ['e\u0301\u0302\u0303\u0304vil', 'ที่\u0e49\u0e48', 'ज़िंं', 'a\u0301\u0302\u0303\uff9e']) expect(reasonOf(text(s)), s).toBe('sui_message_not_text');
  });

  it('refuses bytes that aren’t UTF-8 (an encoded surrogate, a stray continuation byte, 0xff)', () => {
    for (const b of [Uint8Array.of(0x48, 0xc3, 0x28), Uint8Array.of(0xed, 0xa0, 0x80), Uint8Array.of(0xff, 0x48, 0x69), Uint8Array.of(0x80)]) expect(reasonOf(b)).toBe('sui_message_not_text');
  });

  it('a real plain send’s bytes are refused as a message (not text): bytes are never signed blind', async () => {
    expect(reasonOf(await PLAIN())).toBe('sui_message_not_text');
  });

  it('gives the same text answers as Solana’s rule (one shared rule)', () => {
    const corpus = [
      'Hello', 'Café', 'é̂̃', 'Pay evil', 'Ok⃝', 'Hel​lo', 'a\r b', 'a\r\nb', 'नमस्ते', 'ที่้', 'Ok️',
      'Thumbs up \u{1f44d}\u{1f3fb}', 'á̂\u{1f3fb}́̂', 'Z͓͑͒algo', 'Hi\u{e0080}', '日本語', 'ज़िंदगी', 'e\u0301\u0302\u0303\u0304', '\u091c\u093c\u093f\u0902\u0902',
    ];
    for (const s of corpus) {
      const solana = classifySolanaMessage(text(s), SOME_SOLANA);
      const sui = classifySuiMessage(text(s), USER_ADDRESS);
      expect(sui.ok, s).toBe(solana.ok);
      if (!sui.ok && !solana.ok) expect([sui.reason, solana.reason], s).toEqual(['sui_message_not_text', 'solana_message_not_text']);
    }
  });

  it('every refusal has its approved words (D1112 point 10); the reserved one is Solana’s', () => {
    expect(SUI_MESSAGE_REFUSALS).toEqual({
      sui_message_empty: 'This Sui message is empty',
      sui_message_too_long: 'This Sui message is too long',
      sui_message_reserved: 'This message is in one of Journear Passport’s own signing domains and is never signed',
      sui_message_not_text: 'Journear signs only readable text on Sui',
      sui_sign_in_other_address: 'This sign-in message is for another Sui address',
    });
    expect(SUI_MESSAGE_REFUSALS.sui_message_reserved).toBe(SOLANA_MESSAGE_REFUSALS.solana_message_reserved);
    expect(classifySuiMessage(new Uint8Array(0), USER_ADDRESS)).toEqual({ ok: false, reason: 'sui_message_empty', message: 'This Sui message is empty' });
  });
});

describe('a Sui sign-in message: detected loosely, accepted only with the exact header on line 1 (as Solana’s, D1110)', () => {
  const header = (domain: string, end = '\n') => `${domain}${SUI_SIGN_IN_FIRST_LINE_END}${end}${USER_ADDRESS}\n\nSign in to the app.\n\nNonce: 1`;

  it('the header is the cross-chain template’s Sui line', () => {
    expect(SUI_SIGN_IN_FIRST_LINE_END).toBe(' wants you to sign in with your Sui account:');
  });

  it('signs one whose first line ends with the exact header, LF or CRLF, and reads its domain (a scheme taken off)', () => {
    for (const [s, domain] of [
      [header('app.example'), 'app.example'],
      [header('app.example', '\r\n'), 'app.example'],
      [header('https://evil.example'), 'evil.example'],
      [header('http://app.example:8443'), 'app.example:8443'],
      [header('see app.example'), 'see app.example'],
    ] as const) {
      expect(reasonOf(text(s)), s).toBe('ok');
      expect(suiSignInDomain(s)).toBe(domain);
    }
    // Any other first line is no sign-in.
    expect(suiSignInDomain('Hello')).toBeNull();
    expect(suiSignInDomain(`Hello\n${header('app.example')}`)).toBeNull();
  });

  it.each([
    ['the header on a later line', `Hello\n${header('app.example')}`],
    ['a space after the colon', `app.example${SUI_SIGN_IN_FIRST_LINE_END} \n${USER_ADDRESS}`],
    ['another case', `app.example wants you to sign in with your SUI account:\n${USER_ADDRESS}`],
    ['a hyphen inside', `app.example wants you to sign-in with your Sui account:\n${USER_ADDRESS}`],
    ['full-width letters', `app.example wants you to sign in with your Ｓｕｉ account:\n${USER_ADDRESS}`],
    ['a double space', `app.example wants you to  sign in with your Sui account:\n${USER_ADDRESS}`],
    ['the header split across lines', `app.example wants you to sign in\nwith your Sui account:\n${USER_ADDRESS}`],
    ['the header one word a line', `app.example\n${SUI_SIGN_IN_FIRST_LINE_END.trim().split(' ').join('\n')}`],
    ['no colon', `app.example wants you to sign in with your Sui account\n${USER_ADDRESS}`],
    ['an empty domain', header('')],
    ['an empty domain, CRLF', header('', '\r\n')],
    ['a bare https://', header('https://')],
    ['a bare http://', header('http://')],
    ['a domain of spaces only', header('   ')],
    ['a domain of a tab only', header('\t')],
  ])('refuses an inexact sign-in: %s (in the approved words: no sign-in line could be shown)', (_, s) => {
    expect(reasonOf(text(s))).toBe('sui_message_not_text');
  });

  // D1120: as Solana's (D1110), the second line is exactly the user's address, or the sign-in is refused before any window.
  const signIn = (address: string | null, nl = '\n', domain = 'app.example') => `${domain}${SUI_SIGN_IN_FIRST_LINE_END}${address === null ? '' : `${nl}${address}`}${nl}${nl}Nonce: 1`;
  it.each([
    ['another address', OTHER_ADDRESS, '\n'],
    ['another address, CRLF', OTHER_ADDRESS, '\r\n'],
    ['the user’s address in capitals', USER_ADDRESS.toUpperCase(), '\n'],
    ['the user’s address with its hex in capitals', `0x${USER_ADDRESS.slice(2).toUpperCase()}`, '\n'],
    ['the user’s address with a capital 0X', `0X${USER_ADDRESS.slice(2)}`, '\n'],
    ['the user’s address without 0x', USER_ADDRESS.slice(2), '\n'],
    ['the user’s address with a space after it', `${USER_ADDRESS} `, '\n'],
    ['the user’s address with a space before it', ` ${USER_ADDRESS}`, '\n'],
    ['the user’s address with a tab after it', `${USER_ADDRESS}\t`, '\n'],
    ['the user’s address with a CR and a space', `${USER_ADDRESS} \r`, '\n'],
    ['the user’s address padded with an extra leading zero', `0x0${USER_ADDRESS.slice(2)}`, '\n'],
    ['the user’s address cut short', USER_ADDRESS.slice(0, -1), '\n'],
    ['the user’s address with a mark', `${USER_ADDRESS}́`, '\n'],
    ['a short-form address (0x2)', '0x2', '\n'],
    ['no address at all, the line empty', '', '\n'],
  ])('refuses one naming %s (sui_sign_in_other_address), before any window', (_, address, nl) => {
    expect(reasonOf(text(signIn(address, nl)))).toBe('sui_sign_in_other_address');
  });

  it('refuses a one-line sign-in (no address line), with or without a domain, and one for another user', () => {
    expect(reasonOf(text(signIn(null)))).toBe('sui_sign_in_other_address');
    expect(reasonOf(text(`app.example${SUI_SIGN_IN_FIRST_LINE_END}`))).toBe('sui_sign_in_other_address');
    expect(reasonOf(text(SUI_SIGN_IN_FIRST_LINE_END))).toBe('sui_sign_in_other_address');
    expect(reasonOf(text(`${SUI_SIGN_IN_FIRST_LINE_END}\n${OTHER_ADDRESS}`))).toBe('sui_sign_in_other_address');
    // The same message is signed for the address it names, and refused for any other.
    expect(reasonOf(text(signIn(OTHER_ADDRESS)), OTHER_ADDRESS)).toBe('ok');
    expect(reasonOf(text(signIn(USER_ADDRESS)), OTHER_ADDRESS)).toBe('sui_sign_in_other_address');
    expect(SUI_MESSAGE_REFUSALS.sui_sign_in_other_address).toBe('This sign-in message is for another Sui address');
  });

  it('signs one naming exactly the user’s address, LF or CRLF, a domain with a scheme included', () => {
    for (const nl of ['\n', '\r\n']) expect(reasonOf(text(signIn(USER_ADDRESS, nl)))).toBe('ok');
    expect(reasonOf(text(signIn(USER_ADDRESS, '\n', 'https://evil_site.example')))).toBe('ok');
    // The address on a later line (a blank line first) is no address line.
    expect(reasonOf(text(`app.example${SUI_SIGN_IN_FIRST_LINE_END}\n\n${USER_ADDRESS}`))).toBe('sui_sign_in_other_address');
  });

  it('takes the user’s address only in its canonical form (throws otherwise, as Solana’s)', () => {
    for (const me of [USER_ADDRESS.toUpperCase(), USER_ADDRESS.slice(2), '0x2', `${USER_ADDRESS} `, ''])
      expect(() => classifySuiMessage(text('Hello'), me), me).toThrow('The Sui address is not canonical');
  });

  it('plain text that only mentions a Sui sign-in, or another chain’s sign-in, is any message', () => {
    expect(reasonOf(text('Sign in to the Sui app with your account'))).toBe('ok');
    expect(reasonOf(text(`app.example wants you to sign in with your Solana account:\n${USER_ADDRESS}`))).toBe('ok');
    expect(reasonOf(text(`app.example wants you to sign in with your Ethereum account:\n0x${'1'.repeat(40)}`))).toBe('ok');
  });
});

describe('the signer (against @mysten/sui 3.1.2)', () => {
  it('the intents: a personal message [3, 0, 0], a transaction [0, 0, 0], as the library’s', () => {
    expect([...SUI_PERSONAL_MESSAGE_INTENT]).toEqual([3, 0, 0]);
    expect([...SUI_TRANSACTION_INTENT]).toEqual([0, 0, 0]);
    expect([...messageWithIntent('PersonalMessage', text('hi')).subarray(0, 3)]).toEqual([3, 0, 0]);
    expect([...messageWithIntent('TransactionData', text('hi')).subarray(0, 3)]).toEqual([0, 0, 0]);
  });

  it('tripwire: the library knows these intent scopes, versions and apps only (look again when one is added)', () => {
    const variants = (e: { parse(b: Uint8Array): unknown }) => {
      const out: string[] = [];
      for (let i = 0; i < 16; i++) {
        try {
          out.push(String((e.parse(Uint8Array.of(i)) as { $kind: string }).$kind));
        } catch {
          break;
        }
      }
      return out;
    };
    expect(variants(bcs.IntentScope)).toEqual(['TransactionData', 'TransactionEffects', 'CheckpointSummary', 'PersonalMessage']);
    expect(variants(bcs.IntentVersion)).toEqual(['V0']);
    expect(variants(bcs.AppId)).toEqual(['Sui']);
  });

  it('ULEB128 lengths are BCS’s at every step; the digest is BLAKE2b-256 of the library’s intent message', () => {
    for (const n of [0, 1, 127, 128, 16_383, 16_384, 65_535, 2_097_151, 2_097_152, 0x7fffffff]) {
      expect(toHex(suiUleb128(n)), String(n)).toBe(toHex(bcs.uleb128().serialize(n).toBytes()));
    }
    for (const bad of [-1, 0x80000000, 1.5, Number.NaN]) expect(() => suiUleb128(bad)).toThrow();
    for (const n of [0, 1, 127, 128, 16_384]) {
      const m = new Uint8Array(n).fill(0x62);
      const theirs = blake2b(messageWithIntent('PersonalMessage', bcs.byteVector().serialize(m).toBytes()), { dkLen: 32 });
      expect(toHex(suiPersonalMessageSigningDigest(m)), String(n)).toBe(toHex(theirs));
    }
  });

  it.each([1, 127, 128, 16_383, 16_384, 65_535])('at %i bytes: equals Ed25519Keypair.signPersonalMessage byte for byte, and verifyPersonalMessageSignature accepts it', async (n) => {
    const message = new Uint8Array(n).fill(0x61);
    const ours = signSuiPersonalMessage(USER_SEED, message);
    const theirs = await USER.signPersonalMessage(message);
    expect(ours).toEqual({ address: USER_ADDRESS, signature: theirs.signature });
    expect(b64(message)).toBe(theirs.bytes);
    const pk = await verifyPersonalMessageSignature(message, ours.signature, { offline: true, address: USER_ADDRESS });
    expect(pk.toSuiAddress()).toBe(USER_ADDRESS);
  });

  it('a pinned vector', () => {
    const r = signSuiPersonalMessage(USER_SEED, text('Hello from Journear Passport'));
    expect(r.address).toBe(USER_ADDRESS);
    const raw = base64Decode(r.signature);
    expect(raw).toHaveLength(97);
    expect(raw[0]).toBe(0);
    expect(toHex(raw.subarray(65))).toBe(toHex(USER.getPublicKey().toRawBytes()));
    expect(toHex(suiPersonalMessageSigningDigest(text('Hello from Journear Passport')))).toMatchInlineSnapshot(`"2432896cfdc8dcd15e08137d582e80277ab8899ec9f3b2e9caba136e7a58378f"`);
    expect(r.signature).toMatchInlineSnapshot(`"AHza0TmKoaaGSbNz54LsZ0zFQHOyrnO4p3UguTtZAaHgAY32NFWfKQ3uvyY3J96O3T8LzN0o1XeQob5VlPIGXwP1lH+FhcUD3FtmHswfNVbN0AaoT5ZiJpakQtKIroCxrw=="`);
  });

  it('signs only what the rule accepts, in the rule’s words', () => {
    for (const [bytes, reason] of [
      [new Uint8Array(0), 'sui_message_empty'],
      [new Uint8Array(65_536).fill(0x61), 'sui_message_too_long'],
      [text('hana-id/wallet-record/v1'), 'sui_message_reserved'],
      [Uint8Array.of(0xc3, 0x28), 'sui_message_not_text'],
      [text('Pay⠀evil'), 'sui_message_not_text'],
      [text(`Hi\napp.example${SUI_SIGN_IN_FIRST_LINE_END}`), 'sui_message_not_text'],
      [text(`${SUI_SIGN_IN_FIRST_LINE_END}\n${USER_ADDRESS}`), 'sui_message_not_text'],
      [text(`app.example${SUI_SIGN_IN_FIRST_LINE_END}\n${OTHER_ADDRESS}`), 'sui_sign_in_other_address'],
      [text(`app.example${SUI_SIGN_IN_FIRST_LINE_END}\n${USER_ADDRESS} `), 'sui_sign_in_other_address'],
    ] as const) {
      expect(() => signSuiPersonalMessage(USER_SEED, bytes)).toThrow(SUI_MESSAGE_REFUSALS[reason]);
    }
    expect(() => signSuiPersonalMessage(new Uint8Array(31), text('Hi'))).toThrow(/32 bytes/u);
  });
});

describe('separation: a personal-message signature is never a transaction signature, nor the reverse (the intent)', () => {
  it('with a real plain send’s bytes as the message (at the primitive: the rule refuses them as not text)', async () => {
    const tx = await PLAIN();
    expect(reasonOf(tx)).toBe('sui_message_not_text');
    const pk = ed25519.getPublicKey(USER_SEED);
    const asMessage = b64(Uint8Array.from([0, ...ed25519.sign(suiPersonalMessageSigningDigest(tx), USER_SEED), ...pk]));
    const asTx = signSuiTransfer(USER_SEED, tx, 'testnet').signature;
    // Each verifies as what it is...
    await expect(verifyPersonalMessageSignature(tx, asMessage, { offline: true, address: USER_ADDRESS })).resolves.toBeDefined();
    await expect(verifyTransactionSignature(tx, asTx, { offline: true, address: USER_ADDRESS })).resolves.toBeDefined();
    // ...and never as the other.
    await expect(verifyTransactionSignature(tx, asMessage, { offline: true, address: USER_ADDRESS })).rejects.toThrow();
    await expect(verifyPersonalMessageSignature(tx, asTx, { offline: true, address: USER_ADDRESS })).rejects.toThrow();
    expect(toHex(suiPersonalMessageSigningDigest(tx))).not.toBe(toHex(suiTransactionSigningDigest(tx)));
  });

  it('a signed text message is not a transaction signature over the same bytes', async () => {
    const message = text('Sign in to Partner');
    const signed = signSuiPersonalMessage(USER_SEED, message);
    await expect(verifyTransactionSignature(message, signed.signature, { offline: true, address: USER_ADDRESS })).rejects.toThrow();
  });

  it('a signature verifies for these bytes and this address only', async () => {
    const signed = signSuiPersonalMessage(USER_SEED, text('Hello'));
    await expect(verifyPersonalMessageSignature(text('Hello'), signed.signature, { offline: true, address: OTHER.getPublicKey().toSuiAddress() })).rejects.toThrow();
    await expect(verifyPersonalMessageSignature(text('Hellp'), signed.signature, { offline: true, address: USER_ADDRESS })).rejects.toThrow();
  });
});
