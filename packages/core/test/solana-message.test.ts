// Solana message signing (phase 2a): the message rule (solana/message.ts classifySolanaMessage), byte for byte
// against @solana/offchain-messages 8.6.0 for the off-chain form (a dev dependency of these tests only), the signer
// (re-checks the rule from its own key), and the separation from transactions and from the wallet record statement.
import { ed25519 } from '@noble/curves/ed25519';
import {
  OffchainMessageContentFormat,
  getOffchainMessageDecoder,
  getOffchainMessageEnvelopeEncoder,
  getOffchainMessageV0Encoder,
  getOffchainMessageV1Encoder,
  verifyOffchainMessageEnvelope,
} from '@solana/offchain-messages';
import { VersionedMessage } from '@solana/web3.js';
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { solanaAddress } from '../src/addresses.ts';
import { toHex, utf8 } from '../src/bytes.ts';
import { decodeSolanaMessage } from '../src/solana/codec.ts';
import {
  SOLANA_MAX_MARKS,
  SOLANA_MESSAGE_MAX_BYTES,
  SOLANA_MESSAGE_REFUSALS,
  SOLANA_OFFCHAIN_DOMAIN,
  SOLANA_OVERLAY_MARKS,
  SOLANA_OVERLAY_MARKS_UNICODE,
  type SolanaMessageRefusalReason,
  classifySolanaMessage,
  encodeSolanaOffchainMessageV1,
  solanaSignInLines,
} from '../src/solana/message.ts';
import { signSolanaMessage, signSolanaTransfer } from '../src/solana/sign.ts';
import { MISSED_OVERLAY_RANGES, codePointsOf, combiningClassOneRanges } from './overlay-marks.ts';
import { OTHER, PLAIN_LEGACY, PLAIN_V0, USER, USER_ADDRESS, USER_SEED, legacyWire, messageOf, transfer } from './solana-fixtures.ts';
import { EURC, TOKEN_2022_PROGRAM_ID, TOKEN_SEND_LEGACY, UNLISTED, encodeMessage, partsOf, tokenSendIxs } from './solana-token-fixtures.ts';

const ME = USER.publicKey.toBytes();
const reasonOf = (bytes: Uint8Array, me = USER_ADDRESS): SolanaMessageRefusalReason | 'ok' => {
  const r = classifySolanaMessage(bytes, me);
  return r.ok ? 'ok' : r.reason;
};
const text = (s: string): Uint8Array => utf8(s);
const cat = (...parts: (Uint8Array | number[])[]): Uint8Array => Uint8Array.from(parts.flatMap((p) => [...p]));

// A key whose 32 bytes are printable ASCII, so text can hold it: the rule reads the raw key, not its base58.
const ASCII_KEY = text('abcdefghijklmnopqrstuvwxyz012345');
const ASCII_ADDRESS = solanaAddress(ASCII_KEY);

// v0 and v1 off-chain messages built by the official package.
const addressOf = (k: Uint8Array) => base58.encode(k) as never;
const APP_DOMAIN = new Uint8Array(32).fill(0x2a);
function v0(body: string, format: 0 | 1 | 2, signers: Uint8Array[] = [ME]): Uint8Array {
  return Uint8Array.from(
    getOffchainMessageV0Encoder().encode({
      version: 0,
      applicationDomain: addressOf(APP_DOMAIN),
      content: { format: format as OffchainMessageContentFormat, text: body } as never,
      requiredSignatories: signers.map((k) => ({ address: addressOf(k) })),
    } as never),
  );
}
function v1(body: string, signers: Uint8Array[] = [ME]): Uint8Array {
  return Uint8Array.from(getOffchainMessageV1Encoder().encode({ version: 1, content: body, requiredSignatories: signers.map((k) => ({ address: addressOf(k) })) } as never));
}

describe('form A, readable text', () => {
  it('signs display-safe text, multi-line and non-ASCII included, shown exactly as signed', () => {
    for (const s of ['Hello', 'Sign in to Example\nNonce: 42\r\nIssued At: 2026-12-16', 'Tab\tinside', 'Ünïcødé ✓ 日本語', ' leading space']) {
      const r = classifySolanaMessage(text(s), USER_ADDRESS);
      expect(r).toMatchObject({ ok: true, message: { form: 'text', text: s } });
      expect(r.ok && toHex(r.message.bytes)).toBe(toHex(text(s)));
    }
  });

  it('refuses no bytes, and more than 65,535 (65,535 is signed)', () => {
    expect(reasonOf(new Uint8Array(0))).toBe('solana_message_empty');
    expect(reasonOf(new Uint8Array(SOLANA_MESSAGE_MAX_BYTES).fill(0x61))).toBe('ok');
    expect(reasonOf(new Uint8Array(SOLANA_MESSAGE_MAX_BYTES + 1).fill(0x61))).toBe('solana_message_too_long');
    expect(SOLANA_MESSAGE_MAX_BYTES).toBe(65535);
  });

  it.each([
    ['a tab first', '\tHello'],
    ['a line feed first', '\nHello'],
    ['a carriage return first', '\rHello'],
    ['a NUL first', '\u0000Hello'],
  ])('refuses text with %s (a first byte below 0x20)', (_, s) => {
    expect(reasonOf(text(s))).toBe('solana_message_not_text');
  });

  it.each([
    ['a byte-order mark first', '﻿Hello'],
    ['a right-to-left override', 'Pay ‮evil'],
    ['a zero-width space', 'Hel​lo'],
    ['a control character inside', 'Hello\u0007'],
    ['DEL', 'Hello\u007f'],
    ['a C1 control', 'Hello\u0085'],
    ['a variation selector', 'Ok️'],
  ])('refuses text with %s (not display-safe)', (_, s) => {
    expect(reasonOf(text(s))).toBe('solana_message_not_text');
  });

  it.each([
    ['a soft hyphen (default-ignorable)', 'Hel\u00adlo'],
    ['a Hangul filler (default-ignorable)', 'Hi\u3164there'],
    ['an unassigned default-ignorable', 'Hi\u{e0080}'],
    ['a braille blank', 'Pay\u2800evil'],
    ['an ideographic space', 'Pay\u3000evil'],
    ['a no-break space', 'Pay\u00a0evil'],
    ['the musical null notehead', 'Hi\u{1d159}'],
    ['a combining grapheme joiner', 'e\u034fvil'],
    ['a zero-width joiner', 'क्\u200dष'],
  ])('on Solana, refuses text with %s (stricter than the other chains)', (_, s) => {
    expect(reasonOf(text(s))).toBe('solana_message_not_text');
    expect(reasonOf(v1(s))).toBe('solana_message_not_text');
  });

  it.each([
    ['Hindi', 'नमस्ते, यह संदेश पढ़कर हस्ताक्षर करें।'],
    ['Tamil', 'வணக்கம், இந்த செய்தியைப் படித்து கையொப்பமிடுங்கள்.'],
    ['Thai', 'สวัสดีครับ กรุณาอ่านข้อความนี้ก่อนลงชื่อ ที่นี่'],
    ['Arabic', 'مرحبا، يرجى قراءة هذه الرسالة قبل التوقيع. شكراً'],
    ['Arabic with vowel marks', 'مَرْحَبًا بِكُمْ، شُكْرًا لِلْقِرَاءَةِ'],
    ['an accent written as a combining mark', 'Cafe\u0301 au lait'],
    ['two marks on one letter (Vietnamese)', 'Vie\u0323\u0302t Nam'],
    ['three marks on one letter (Hindi: nukta, vowel sign, anusvara)', 'ज़िंदगी'],
  ])('on Solana, signs %s text (combining marks, at most three on one base character)', (_, s) => {
    expect(/\p{M}/u.test(s)).toBe(true);
    expect(reasonOf(text(s))).toBe('ok');
    expect(reasonOf(v1(s))).toBe('ok');
  });

  it.each([
    ['an enclosing circle U+20DD', 'Ok\u20dd'],
    ['an enclosing keycap U+20E3', '1\u20e3'],
    ['a Cyrillic enclosing mark U+0489', 'a\u0489'],
    ['a long stroke overlay U+0336', 'P\u0336a\u0336y\u0336'],
    ['a short solidus overlay U+0337', 'o\u0337'],
    ['a long solidus overlay U+0338', '=\u0338'],
    ['a tilde overlay U+0334', 'l\u0334'],
    ['a stroke overlay U+0335', 'l\u0335'],
    ['a long vertical line overlay U+20D2', 'a\u20d2'],
    ['a short vertical line overlay U+20D3', 'a\u20d3'],
    ['a ring overlay U+20D8', 'a\u20d8'],
    ['a clockwise ring overlay U+20D9', 'a\u20d9'],
    ['an anticlockwise ring overlay U+20DA', 'a\u20da'],
    ['a reverse solidus overlay U+20E5', 'a\u20e5'],
    ['a double vertical stroke overlay U+20E6', 'a\u20e6'],
    ['a leftwards arrow overlay U+20EA', 'a\u20ea'],
    ['a long double solidus overlay U+20EB', 'a\u20eb'],
  ])('on Solana, refuses %s (an enclosing or overlay mark), in text and an off-chain body', (_, s) => {
    expect(reasonOf(text(s))).toBe('solana_message_not_text');
    expect(reasonOf(v1(s))).toBe('solana_message_not_text');
  });

  it.each(MISSED_OVERLAY_RANGES)('on Solana, refuses one overlay mark of %s, in text and an off-chain body', (_, lo, hi) => {
    for (let cp = lo; cp <= hi; cp++) {
      const s = `Pay a${String.fromCodePoint(cp)}b`;
      expect(reasonOf(text(s)), cp.toString(16)).toBe('solana_message_not_text');
      expect(reasonOf(v1(s)), cp.toString(16)).toBe('solana_message_not_text');
    }
  });

  it(`the overlay list (generated from Unicode ${SOLANA_OVERLAY_MARKS_UNICODE}) holds every combining class 1 mark the runtime knows`, () => {
    // The list is static, so the rule refuses the same marks whatever a browser's Unicode version is. This test works
    // out class 1 from the runtime's own data instead of pinning its version (package.json engines pins Node to >=22
    // only; there is no .nvmrc), so an older runtime passes. It fails only when the runtime finds a class-1 mark the
    // list lacks (a newer Unicode: add the printed ranges and update SOLANA_OVERLAY_MARKS_UNICODE), or when an entry the
    // runtime knows isn't class 1 there. Entries the runtime doesn't know (unassigned in its Unicode) are skipped.
    const derived = new Set(codePointsOf(combiningClassOneRanges()));
    const listed = codePointsOf(SOLANA_OVERLAY_MARKS);
    const listedSet = new Set(listed);
    const missing: [number, number][] = [];
    for (const cp of [...derived].filter((c) => !listedSet.has(c)).sort((a, b) => a - b)) {
      const last = missing.at(-1);
      if (last && last[1] === cp - 1) last[1] = cp;
      else missing.push([cp, cp]);
    }
    const hex = (cp: number) => `0x${cp.toString(16)}`;
    expect(missing.map(([lo, hi]) => `[${hex(lo)}, ${hex(hi)}]`), 'class-1 ranges to add to SOLANA_OVERLAY_MARKS').toEqual([]);
    const unknown = listed.filter((cp) => /\p{Cn}/u.test(String.fromCodePoint(cp)));
    if (unknown.length > 0) console.info(`${unknown.length} overlay list entries are unassigned in this runtime's Unicode ${process.versions.unicode ?? '?'}: skipped`);
    const notClassOne = listed.filter((cp) => !unknown.includes(cp) && !derived.has(cp));
    expect(notClassOne.map(hex), 'list entries that are not class 1 in this runtime').toEqual([]);
    // The derivation reads the class: known class-1 marks in, a class-230 accent, a class-0 letter, an enclosing mark
    // and a class-0 precomposed overlay (U+2260, "=" with U+0338) out.
    for (const cp of [0x334, 0x338, 0x20d2, 0x20eb]) expect(derived.has(cp), cp.toString(16)).toBe(true);
    for (const cp of [0x301, 0x61, 0x2260, 0x20dd]) expect(derived.has(cp), cp.toString(16)).toBe(false);
  });

  it('on Solana, refuses every code point of combining class 1 alone on a letter, in text and an off-chain body', () => {
    for (const cp of codePointsOf(combiningClassOneRanges())) {
      const s = `a${String.fromCodePoint(cp)}`;
      expect(reasonOf(text(s)), cp.toString(16)).toBe('solana_message_not_text');
      expect(reasonOf(v1(s)), cp.toString(16)).toBe('solana_message_not_text');
    }
    // A precomposed character is a letter, not a mark: "≠" (U+2260) is signed.
    expect(reasonOf(text('1 \u2260 2'))).toBe('ok');
  });

  it('on Solana, refuses a run of four marks of mixed kinds, and two pairs of marks around a joiner', () => {
    for (const s of [
      'a\u0301\u0903\u20dd', // Mn + Mc + Me (an enclosing mark, refused at any count)
      'a\u0301\u0903\u0302\u0301', // Mn + Mc + Mn + Mn
      'a\u0903\u0903\u0301\u0903', // Mc + Mc + Mn + Mc
      'a\u0301\u0302\u0303\uff9e', // three marks and a half-width sound mark (joins as a mark does)
      'a\u0301\u0302\u0303\u{1f3fb}', // three marks and a skin-tone modifier
      'a\u0301\u0302\u200d\u0301\u0302', // ZWJ between two pairs
      'a\u0301\u0302\u200c\u0301\u0302', // ZWNJ
      'a\u0301\u0302\u034f\u0301\u0302', // combining grapheme joiner
      'a\u0301\u0302\u2060\u0301\u0302', // word joiner
      'a\u0301\u0302\ufe0f\u0301\u0302', // variation selector
      'a\u0301\u0302\uff9e\u0301\u0302', // half-width sound mark (joins as a mark does)
      'a\u0301\u0302\u{1f3fb}\u0301\u0302', // skin-tone modifier
    ]) {
      expect(reasonOf(text(s)), s).toBe('solana_message_not_text');
      expect(reasonOf(v1(s)), s).toBe('solana_message_not_text');
    }
    expect(reasonOf(text('a\u0301\u0903'))).toBe('ok'); // Mn + Mc, two
    expect(reasonOf(text('a\u0301\u0903\u0302'))).toBe('ok'); // Mn + Mc + Mn, three
    expect(reasonOf(text('Thumbs up \u{1f44d}\u{1f3fb}'))).toBe('ok');
  });

  // D1119: Hindi words carry a nukta, a vowel sign and an anusvara on one letter (three marks).
  it.each(['ज़िंदगी', 'पढ़ें', 'बड़ों', 'कपड़ों'])('on Solana, signs the Hindi word %s (three marks on one letter), in text and an off-chain body', (w) => {
    expect(/\p{M}{3}/u.test(w)).toBe(true);
    expect(reasonOf(text(w))).toBe('ok');
    expect(reasonOf(v1(w))).toBe('ok');
  });

  it('on Solana, signs a letter with three combining marks and refuses one with four, in text and an off-chain body', () => {
    expect(SOLANA_MAX_MARKS).toBe(3);
    for (const s of ['e\u0301\u0302\u0303vil', 'ที่\u0e49', 'Hi \u0301\u0301\u0301']) {
      expect(reasonOf(text(s)), s).toBe('ok');
      expect(reasonOf(v1(s)), s).toBe('ok');
    }
    for (const s of ['e\u0301\u0302\u0303\u0304vil', 'ที่\u0e49\u0e48', 'Hi \u0301\u0301\u0301\u0301', 'ज़िंं', 'Z\u0351\u0352\u0353\u0354\u0355algo', 'Ok\u20dd\u20dd\u20dd']) {
      expect(reasonOf(text(s)), s).toBe('solana_message_not_text');
      expect(reasonOf(v1(s)), s).toBe('solana_message_not_text');
    }
    // Two stacks of three, side by side, are fine: the count is per base character.
    expect(reasonOf(text('e\u0301\u0302\u0303e\u0301\u0302\u0303'))).toBe('ok');
  });

  it('a leading byte-order mark stays refused, in text and in an off-chain body (the decoder keeps it: ignoreBOM)', () => {
    expect(reasonOf(text('\ufeffHello'))).toBe('solana_message_not_text');
    expect(reasonOf(v1('\ufeffHello'))).toBe('solana_message_not_text');
    // Without ignoreBOM a decoder would drop it unseen and read plain "Hello".
    expect(new TextDecoder('utf-8').decode(text('\ufeffHello'))).toBe('Hello');
  });

  it('refuses bytes that aren’t UTF-8, and 0xff that isn’t the off-chain domain', () => {
    expect(reasonOf(Uint8Array.of(0x48, 0xc3, 0x28))).toBe('solana_message_not_text');
    expect(reasonOf(Uint8Array.of(0xed, 0xa0, 0x80))).toBe('solana_message_not_text'); // an encoded surrogate
    expect(reasonOf(Uint8Array.of(0xff, 0x48, 0x69))).toBe('solana_message_not_text');
    expect(reasonOf(cat([0xff], text('solana offchaim'), [0, 1]))).toBe('solana_message_not_text');
  });

  it('refuses any text holding the raw public key: at the start, the middle, the end, the whole', () => {
    expect(reasonOf(cat(ASCII_KEY), ASCII_ADDRESS)).toBe('solana_message_could_be_transaction');
    expect(reasonOf(cat(ASCII_KEY, text(' signs in')), ASCII_ADDRESS)).toBe('solana_message_could_be_transaction');
    expect(reasonOf(cat(text('Hello '), ASCII_KEY, text(' world')), ASCII_ADDRESS)).toBe('solana_message_could_be_transaction');
    expect(reasonOf(cat(text('Ends with '), ASCII_KEY), ASCII_ADDRESS)).toBe('solana_message_could_be_transaction');
    // Twice over, and overlapping a near miss first.
    expect(reasonOf(cat(text('abcdefghij'), ASCII_KEY, ASCII_KEY), ASCII_ADDRESS)).toBe('solana_message_could_be_transaction');
  });

  it('signs text whose key bytes are split, or one byte short, or another key’s: only the whole raw key counts', () => {
    expect(reasonOf(cat(ASCII_KEY.subarray(0, 16), text(' '), ASCII_KEY.subarray(16)), ASCII_ADDRESS)).toBe('ok');
    expect(reasonOf(cat(text('x'), ASCII_KEY.subarray(0, 31)), ASCII_ADDRESS)).toBe('ok');
    expect(reasonOf(cat(text('x'), ASCII_KEY.subarray(1)), ASCII_ADDRESS)).toBe('ok');
    // The same text for a user with another key: not that user's key, so readable text.
    expect(reasonOf(cat(text('Hello '), ASCII_KEY), USER_ADDRESS)).toBe('ok');
    // The address in base58, as a sign-in message names it, is not the raw key.
    expect(reasonOf(text(`example.com wants you to sign in with your Solana account:\n${ASCII_ADDRESS}`), ASCII_ADDRESS)).toBe('ok');
  });

  it('refuses the user’s real transactions, legacy and v0, as messages (they hold the key; neither is text)', () => {
    for (const wire of [PLAIN_LEGACY(), PLAIN_V0()]) {
      const message = messageOf(wire);
      expect(decodeSolanaMessage(message).accountKeys[0]).toEqual(ME);
      expect(reasonOf(message)).toBe('solana_message_could_be_transaction');
    }
  });

  it('refuses a transaction of another key too: the strict decoder’s belt, without the user’s key in it', () => {
    const others = messageOf(legacyWire([transfer(1, undefined, OTHER.publicKey)], OTHER.publicKey));
    expect(reasonOf(others)).toBe('solana_message_could_be_transaction');
  });

  it('refuses bytes of any later message version that list the user’s key (web3.js already knows a version 1)', () => {
    expect(VersionedMessage.deserializeMessageVersion(Uint8Array.of(0x81))).toBe(1);
    for (const prefix of [0x81, 0x82, 0xc2, 0xf4, 0xfe]) {
      const bytes = cat([prefix, 1, 0, 1, 3], ME, OTHER.publicKey.toBytes(), new Uint8Array(32), new Uint8Array(32).fill(3), [1, 2, 2, 0, 1, 0]);
      expect(() => decodeSolanaMessage(bytes)).toThrow();
      expect(reasonOf(bytes)).toBe('solana_message_could_be_transaction');
    }
  });

  it('tripwire: the dev-only Solana library knows message versions legacy, 0 and 1 only (look again when it gains one)', () => {
    expect(() => VersionedMessage.deserialize(Uint8Array.of(0x82, 1, 0, 0, 0))).toThrow(/version 2/u);
    expect(() => getOffchainMessageDecoder().decode(cat(SOLANA_OFFCHAIN_DOMAIN, [2, 1], ME, text('hi')))).toThrow();
  });

  it.each([
    ['the prefix alone', 'hana-id'],
    ['a session-style domain', 'hana-id-session-v1: anything'],
    ['readable text after it', 'hana-id/wallet-record/v1 is what I sign'],
  ])('refuses text starting with "hana-id" (%s): Journear Passport’s own signing domains', (_, s) => {
    expect(reasonOf(text(s))).toBe('solana_message_reserved');
  });

  it('only the start counts (the wallet record statement itself: wallet-record.test.ts)', () => {
    expect(reasonOf(text('I am not hana-id'))).toBe('ok');
    expect(reasonOf(text('Hana-ID login'))).toBe('ok');
  });

  it('every refusal has its approved words', () => {
    expect(SOLANA_MESSAGE_REFUSALS).toEqual({
      solana_message_empty: 'This Solana message is empty',
      solana_message_too_long: 'This Solana message is too long',
      solana_message_not_text: 'Journear signs only readable text on Solana',
      solana_message_could_be_transaction: 'Journear doesn’t sign this: it could be a Solana transaction',
      solana_message_reserved: 'This message is in one of Journear Passport’s own signing domains and is never signed',
      solana_offchain_unsupported: 'Journear can’t read this kind of Solana off-chain message',
      solana_offchain_other_signers: 'Journear signs only Solana messages that your address alone signs',
      solana_sign_in_other_address: 'This sign-in message is for another Solana address',
    });
    const r = classifySolanaMessage(new Uint8Array(0), USER_ADDRESS);
    expect(r).toEqual({ ok: false, reason: 'solana_message_empty', message: 'This Solana message is empty' });
  });

  it('throws for an address that isn’t canonical', () => {
    expect(() => classifySolanaMessage(text('hi'), `1${USER_ADDRESS}`)).toThrow(/canonical/u);
    expect(() => classifySolanaMessage(text('hi'), base58.encode(new Uint8Array(31).fill(1)))).toThrow(/canonical/u);
  });
});

describe('a Sign In With Solana message names the user’s own address', () => {
  const siws = (address: string | null, nl = '\n', domain = 'app.example') => `${domain} wants you to sign in with your Solana account:${address === null ? '' : `${nl}${address}`}${nl}${nl}Nonce: 1`;
  const OTHER_ADDRESS = OTHER.publicKey.toBase58();

  it('signs one whose second line is exactly the user’s address, LF or CRLF, in text and an off-chain body', () => {
    for (const nl of ['\n', '\r\n']) {
      expect(reasonOf(text(siws(USER_ADDRESS, nl)))).toBe('ok');
      expect(reasonOf(v1(siws(USER_ADDRESS, nl)))).toBe('ok');
    }
    expect(reasonOf(text(siws(USER_ADDRESS, '\n', 'https://evil_site.example')))).toBe('ok');
  });

  it.each([
    ['another address', OTHER_ADDRESS, '\n'],
    ['another address, CRLF', OTHER_ADDRESS, '\r\n'],
    ['the user’s address with a space after it', `${USER_ADDRESS} `, '\n'],
    ['the user’s address with a CR and a space', `${USER_ADDRESS} \r`, '\n'],
    ['the user’s address in another case', USER_ADDRESS.toLowerCase(), '\n'],
    ['no address at all, the line empty', '', '\n'],
  ])('refuses one naming %s, before any window', (_, address, nl) => {
    expect(reasonOf(text(siws(address, nl)))).toBe('solana_sign_in_other_address');
    expect(reasonOf(v1(siws(address, nl)))).toBe('solana_sign_in_other_address');
  });

  it('refuses a one-line sign-in (no address line), and one with no domain', () => {
    expect(reasonOf(text(siws(null)))).toBe('solana_sign_in_other_address');
    expect(reasonOf(text('app.example wants you to sign in with your Solana account:'))).toBe('solana_sign_in_other_address');
    expect(reasonOf(text(` wants you to sign in with your Solana account:\n${OTHER_ADDRESS}`))).toBe('solana_sign_in_other_address');
    expect(SOLANA_MESSAGE_REFUSALS.solana_sign_in_other_address).toBe('This sign-in message is for another Solana address');
  });

  // Detect loosely, accept strictly: each of these names another address (or reads as a sign-in off the first line).
  const H = ' wants you to sign in with your Solana account:';
  it.each([
    ['a space after the colon', `app.example${H} \n${OTHER_ADDRESS}\n`],
    ['a tab after the colon', `app.example${H}\t\n${OTHER_ADDRESS}\n`],
    ['a combining mark after the colon', `app.example${H}\u0301\n${OTHER_ADDRESS}\n`],
    ['two combining marks after the colon', `app.example${H}\u0323\u0323\n${OTHER_ADDRESS}\n`],
    ['"Account" in another case', `app.example wants you to sign in with your Solana Account:\n${OTHER_ADDRESS}\n`],
    ['all capitals', `APP.EXAMPLE WANTS YOU TO SIGN IN WITH YOUR SOLANA ACCOUNT:\n${OTHER_ADDRESS}\n`],
    ['a full-width colon', `app.example wants you to sign in with your Solana account\uff1a\n${OTHER_ADDRESS}\n`],
    ['full-width letters', `app.example wants you to sign in with your \uff33\uff4f\uff4c\uff41\uff4e\uff41 account:\n${OTHER_ADDRESS}\n`],
    ['a double space', `app.example wants you  to sign in with your Solana account:\n${OTHER_ADDRESS}\n`],
    ['a thin space U+2009', `app.example wants you to sign in\u2009with your Solana account:\n${OTHER_ADDRESS}\n`],
    ['no spaces at all', `app.example wantsyoutosigninwithyourSolanaaccount:\n${OTHER_ADDRESS}\n`],
    ['a leading space on the first line, then the user’s address on line 3', ` app.example${H}\n${OTHER_ADDRESS}\n${USER_ADDRESS}`],
    ['the header on line 2', `Hello\napp.example${H}\n${OTHER_ADDRESS}`],
    ['the header on line 2 after a first line of one space', ` \napp.example${H}\n${OTHER_ADDRESS}`],
    ['the header on line 2, its address the user’s', `Hello\napp.example${H}\n${USER_ADDRESS}`],
    ['the header far down', `${'Hello\n'.repeat(50)}app.example${H}\n${OTHER_ADDRESS}`],
    ['the user’s address on line 3 (a blank line first)', `app.example${H}\n\n${USER_ADDRESS}`],
    ['the user’s address with a mark', `app.example${H}\n${USER_ADDRESS}\u0301`],
    ['the user’s address after a space', `app.example${H}\n ${USER_ADDRESS}`],
    ['the header split across two lines', `app.example wants you to sign in with\nyour Solana account:\n${OTHER_ADDRESS}`],
    ['the header split across two lines, CRLF', `app.example wants you to sign in with\r\nyour Solana account:\r\n${OTHER_ADDRESS}`],
    ['the header one word a line', `app.example\n${'wants you to sign in with your Solana account:'.split(' ').join('\n')}\n${OTHER_ADDRESS}`],
    ['"sign-in"', `app.example wants you to sign-in with your Solana account:\n${OTHER_ADDRESS}`],
    ['"Solana_account"', `app.example wants you to sign in with your Solana_account:\n${OTHER_ADDRESS}`],
    ['"Solana. account"', `app.example wants you to sign in with your Solana. account:\n${OTHER_ADDRESS}`],
    ['"Solana\' account"', `app.example wants you to sign in with your Solana' account:\n${OTHER_ADDRESS}`],
    ['"sign·in"', `app.example wants you to sign\u00b7in with your Solana account:\n${OTHER_ADDRESS}`],
    ['digits inside it', `app.example wants you to sign in with your Solana 1 account:\n${OTHER_ADDRESS}`],
    ['no colon', `app.example wants you to sign in with your Solana account\n${OTHER_ADDRESS}`],
    ...(
      [
        ['U+02BC modifier apostrophe', '\u02bc'],
        ['U+A78C saltillo', '\ua78c'],
        ['U+0640 Arabic tatweel', '\u0640'],
        ['U+FF70 half-width prolonged sound mark', '\uff70'],
        ['U+02C8 modifier vertical line', '\u02c8'],
        ['U+01C0 dental click', '\u01c0'],
        ['a CJK letter', '\u4e00'],
        ['an Arabic letter', '\u0627'],
        ['a Cyrillic letter', '\u0434'],
      ] as const
    ).map(([name, c]): [string, string] => [`${name} inside it`, `app.example wants you to sign${c}in with your Solana${c}account:\n${OTHER_ADDRESS}`]),
  ])('refuses a sign-in with %s (solana_sign_in_other_address), in text and an off-chain body', (_, s) => {
    expect(reasonOf(text(s))).toBe('solana_sign_in_other_address');
    expect(reasonOf(v1(s))).toBe('solana_sign_in_other_address');
  });

  it.each([
    ['a lone CR as the line break', `app.example${H}\r${OTHER_ADDRESS}\r\rNonce: 1`],
    ['CR CR LF', `app.example${H}\r\r\n${OTHER_ADDRESS}\n`],
    ['the user’s address then CR CR LF', `app.example${H}\n${USER_ADDRESS}\r\r\n`],
    ['a lone CR at the end', 'Hello\r'],
    ['a lone CR inside plain text', 'Pay 1\rPay 100'],
  ])('refuses a lone CR anywhere (%s): solana_message_not_text, in text and an off-chain body', (_, s) => {
    expect(reasonOf(text(s))).toBe('solana_message_not_text');
    expect(reasonOf(v1(s))).toBe('solana_message_not_text');
  });

  it('still signs a sign-in for the user’s address with the header’s phrase again later, and plain text that only mentions Solana sign-in', () => {
    expect(reasonOf(text(`app.example${H}\r\n${USER_ADDRESS}\r\n\r\nI agree: app.example wants you to sign in with your Solana account`))).toBe('ok');
    for (const plain of [
      'Sign in to app.example with your Solana wallet',
      'Sign in with Solana to continue.',
      'You want to sign in? Use your Solana account below.',
      'Welcome back! Sign in with your account to see your Solana tokens.',
      'Your Solana account wants you to confirm this sign-in.',
      'app.example wants you to sign in with your Ethereum account:\nx',
      'We want you to sign in with your passport, then add a Solana account.',
    ]) {
      expect(reasonOf(text(plain)), plain).toBe('ok');
      expect(reasonOf(v1(plain)), plain).toBe('ok');
    }
  });

  it('a look-alike letter of another script in the header is not caught (no confusables table; D1110 says so)', () => {
    expect(reasonOf(text(`app.example wants you to sign in with your S\u043elana account:\n${OTHER_ADDRESS}`))).toBe('ok');
  });

  it.each([
    ['an empty domain', ''],
    ['a bare https://', 'https://'],
    ['a bare http://', 'http://'],
    ['only spaces', '   '],
    ['a scheme then spaces', 'https://  '],
  ])('refuses a sign-in for the user’s own address with %s (solana_message_not_text), LF or CRLF, text or off-chain', (_, domain) => {
    for (const nl of ['\n', '\r\n']) {
      expect(reasonOf(text(siws(USER_ADDRESS, nl, domain)))).toBe('solana_message_not_text');
      expect(reasonOf(v1(siws(USER_ADDRESS, nl, domain)))).toBe('solana_message_not_text');
    }
    expect(() => signSolanaMessage(USER_SEED, text(siws(USER_ADDRESS, '\n', domain)))).toThrow(SOLANA_MESSAGE_REFUSALS.solana_message_not_text);
  });

  it('solanaSignInLines reads the first two lines, each without its trailing CR', () => {
    expect(solanaSignInLines(`https://a.example wants you to sign in with your Solana account:\r\n${USER_ADDRESS}\r\nmore`)).toEqual({ domain: 'a.example', address: USER_ADDRESS });
    expect(solanaSignInLines('a.example wants you to sign in with your Solana account:')).toEqual({ domain: 'a.example', address: null });
    expect(solanaSignInLines('a.example wants you to sign in with your Ethereum account:\nx')).toBeNull();
  });
});

describe('form B, an off-chain message (against @solana/offchain-messages 8.6.0)', () => {
  it('the signing domain is the specification’s 16 bytes', () => {
    expect(Buffer.from(SOLANA_OFFCHAIN_DOMAIN).toString('latin1')).toBe('\xffsolana offchain');
    expect(SOLANA_OFFCHAIN_DOMAIN).toHaveLength(16);
  });

  it.each([0, 1, 2] as const)('reads a v0 message of format %i: its body, the app ID and the format', (format) => {
    const body = format === 0 ? 'Approve login 7' : 'Approve login ✓ 7';
    const bytes = v0(body, format);
    // The layout, byte for byte: domain, version, app domain, format, one signer, u16le length, body.
    expect(toHex(bytes)).toBe(toHex(cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [format, 1], ME, [utf8(body).length & 0xff, utf8(body).length >> 8], utf8(body))));
    expect(classifySolanaMessage(bytes, USER_ADDRESS)).toEqual({
      ok: true,
      message: { form: 'offchain', version: 0, applicationDomain: base58.encode(APP_DOMAIN), format, text: body, bytes },
    });
  });

  it('reads a v1 message, and our v1 encoder makes the package’s bytes exactly (signers sorted)', () => {
    const body = 'Approve login 7';
    const bytes = v1(body);
    expect(toHex(encodeSolanaOffchainMessageV1([ME], body))).toBe(toHex(bytes));
    expect(toHex(bytes)).toBe(toHex(cat(SOLANA_OFFCHAIN_DOMAIN, [1, 1], ME, utf8(body))));
    expect(classifySolanaMessage(bytes, USER_ADDRESS)).toEqual({ ok: true, message: { form: 'offchain', version: 1, applicationDomain: null, format: null, text: body, bytes } });
    // Two signers, given out of order: sorted as the package sorts them.
    const a = new Uint8Array(32).fill(9);
    const b = new Uint8Array(32).fill(1);
    expect(toHex(encodeSolanaOffchainMessageV1([a, b], 'x'))).toBe(toHex(v1('x', [a, b])));
    expect(() => encodeSolanaOffchainMessageV1([a, a], 'x')).toThrow(/twice/u);
    expect(() => encodeSolanaOffchainMessageV1([], 'x')).toThrow();
    expect(() => encodeSolanaOffchainMessageV1([a], '')).toThrow();
    expect(() => encodeSolanaOffchainMessageV1([a], 'bad \ud800')).toThrow();
  });

  it('the package decodes what we accept to the same fields', () => {
    const decoded = getOffchainMessageDecoder().decode(v0('Hi there', 1)) as unknown as { version: number; applicationDomain: string; content: { format: number; text: string }; requiredSignatories: { address: string }[] };
    expect(decoded).toMatchObject({ version: 0, applicationDomain: base58.encode(APP_DOMAIN), content: { format: 1, text: 'Hi there' }, requiredSignatories: [{ address: USER_ADDRESS }] });
    const one = getOffchainMessageDecoder().decode(v1('Hi there')) as unknown as { version: number; content: string };
    expect(one).toMatchObject({ version: 1, content: 'Hi there' });
  });

  it('refuses a message others must also sign, or only someone else: in v0 and v1', () => {
    const other = OTHER.publicKey.toBytes();
    expect(reasonOf(v1('Hi', [other]))).toBe('solana_offchain_other_signers');
    expect(reasonOf(v1('Hi', [ME, other]))).toBe('solana_offchain_other_signers');
    expect(reasonOf(v0('Hi', 1, [other]))).toBe('solana_offchain_other_signers');
    expect(reasonOf(v0('Hi', 1, [ME, other]))).toBe('solana_offchain_other_signers');
    expect(reasonOf(v0('Hi', 1, [ME, ME]))).toBe('solana_offchain_other_signers');
  });

  it.each([
    ['version 2', () => cat(SOLANA_OFFCHAIN_DOMAIN, [2, 1], ME, text('Hi'))],
    ['version 255', () => cat(SOLANA_OFFCHAIN_DOMAIN, [255, 1], ME, text('Hi'))],
    ['no version', () => cat(SOLANA_OFFCHAIN_DOMAIN)],
    ['v0, format 3', () => cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [3, 1], ME, [2, 0], text('Hi'))],
    ['v0, a length one short', () => cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [1, 1], ME, [1, 0], text('Hi'))],
    ['v0, a length one over', () => cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [1, 1], ME, [3, 0], text('Hi'))],
    ['v0, a byte after the body', () => cat(v0('Hi', 1), [0x21])],
    ['v0, no signers', () => cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [1, 0], [2, 0], text('Hi'))],
    ['v0, cut inside the app domain', () => cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN.subarray(0, 10))],
    ['v0, cut inside the signers', () => cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [1, 2], ME)],
    ['v0, cut before the length', () => cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [1, 1], ME, [2])],
    ['v0, format 0 with a character outside 0x20 to 0x7e', () => cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [0, 1], ME, [3, 0], text('Hé'))],
    ['v0, format 0 with a line break', () => cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [0, 1], ME, [3, 0], text('H\ni'))],
    ['v1, no signers', () => cat(SOLANA_OFFCHAIN_DOMAIN, [1, 0], text('Hi'))],
    ['v1, signers out of order', () => cat(SOLANA_OFFCHAIN_DOMAIN, [1, 2], new Uint8Array(32).fill(9), new Uint8Array(32).fill(1), text('Hi'))],
    ['v1, a signer twice', () => cat(SOLANA_OFFCHAIN_DOMAIN, [1, 2], ME, ME, text('Hi'))],
    ['v1, cut inside the signers', () => cat(SOLANA_OFFCHAIN_DOMAIN, [1, 1], ME.subarray(0, 20))],
    // The older command-line layout: domain ‖ 0x00 ‖ format ‖ u16le length ‖ body, no app domain and no signers.
    ['the older command-line “version 0”', () => cat(SOLANA_OFFCHAIN_DOMAIN, [0, 0], [11, 0], text('Hello world'))],
    ['the older command-line layout with a long body', () => cat(SOLANA_OFFCHAIN_DOMAIN, [0, 1], [60, 0], text('x'.repeat(60)))],
  ])('refuses %s as an off-chain message we can’t read', (_, build) => {
    expect(reasonOf(build())).toBe('solana_offchain_unsupported');
  });

  it('the package refuses the layout faults we refuse (it is no laxer than the specification there)', () => {
    for (const bytes of [
      cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [1, 1], ME, [1, 0], text('Hi')),
      cat(SOLANA_OFFCHAIN_DOMAIN, [1, 2], new Uint8Array(32).fill(9), new Uint8Array(32).fill(1), text('Hi')),
      cat(SOLANA_OFFCHAIN_DOMAIN, [1, 2], ME, ME, text('Hi')),
      cat(SOLANA_OFFCHAIN_DOMAIN, [1, 0], text('Hi')),
      cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [3, 1], ME, [2, 0], text('Hi')),
    ]) {
      expect(() => getOffchainMessageDecoder().decode(bytes)).toThrow();
    }
  });

  it('refuses an empty body, in v0 and v1', () => {
    expect(reasonOf(cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [1, 1], ME, [0, 0]))).toBe('solana_message_empty');
    expect(reasonOf(cat(SOLANA_OFFCHAIN_DOMAIN, [1, 1], ME))).toBe('solana_message_empty');
  });

  it('refuses a v0 message of format 0 or 1 over 1232 bytes in all, and takes format 2 past it', () => {
    const fits = 1232 - (16 + 1 + 32 + 1 + 1 + 32 + 2);
    expect(reasonOf(v0('a'.repeat(fits), 0))).toBe('ok');
    expect(reasonOf(v0('a'.repeat(fits), 1))).toBe('ok');
    // The package itself won't build one over the limit: made by hand, one byte more.
    const over = cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [1, 1], ME, [(fits + 1) & 0xff, (fits + 1) >> 8], text('a'.repeat(fits + 1)));
    expect(over).toHaveLength(1233);
    expect(reasonOf(over)).toBe('solana_message_too_long');
    expect(reasonOf(cat(SOLANA_OFFCHAIN_DOMAIN, [0], APP_DOMAIN, [0, 1], ME, [(fits + 1) & 0xff, (fits + 1) >> 8], text('a'.repeat(fits + 1))))).toBe('solana_message_too_long');
    expect(reasonOf(v0('a'.repeat(5000), 2))).toBe('ok');
    // The whole message, either form, at most 65,535 bytes.
    expect(reasonOf(v1('a'.repeat(SOLANA_MESSAGE_MAX_BYTES - 50)))).toBe('ok');
    expect(reasonOf(v1('a'.repeat(SOLANA_MESSAGE_MAX_BYTES - 49)))).toBe('solana_message_too_long');
  });

  it('refuses a body that isn’t display-safe text (stricter than the specification)', () => {
    expect(reasonOf(v1('Pay ‮evil'))).toBe('solana_message_not_text');
    expect(reasonOf(v0('Hello\u0007', 2))).toBe('solana_message_not_text');
    expect(reasonOf(cat(SOLANA_OFFCHAIN_DOMAIN, [1, 1], ME, [0xc3, 0x28]))).toBe('solana_message_not_text');
    // A body may start with a line break: the bytes start with 0xff, never a transaction's first byte.
    expect(reasonOf(v1('\nHello'))).toBe('ok');
  });
});

describe('the signer', () => {
  it('signs exactly the bytes (no prefix), as its own address; the signature verifies; pinned', async () => {
    const msg = text('Hello from Journear');
    const r = signSolanaMessage(USER_SEED, msg);
    expect(r.address).toBe(USER_ADDRESS);
    const sig = base58.decode(r.signature);
    expect(sig).toHaveLength(64);
    expect(ed25519.verify(sig, msg, ME)).toBe(true);
    expect(toHex(sig)).toBe(PINNED_TEXT_SIGNATURE);
    // An independent Ed25519 (the platform's WebCrypto) agrees.
    const buf = (b: Uint8Array): ArrayBuffer => Uint8Array.from(b).buffer;
    const key = await crypto.subtle.importKey('raw', buf(ME), { name: 'Ed25519' }, false, ['verify']);
    expect(await crypto.subtle.verify({ name: 'Ed25519' }, key, buf(sig), buf(msg))).toBe(true);
    expect(await crypto.subtle.verify({ name: 'Ed25519' }, key, buf(sig), buf(cat(msg, [0x20])))).toBe(false);
  });

  it('an off-chain message’s signature verifies by the package’s envelope check', async () => {
    const content = v1('Approve login 7');
    const r = signSolanaMessage(USER_SEED, content);
    const envelope = { content, signatures: { [USER_ADDRESS]: base58.decode(r.signature) } };
    await expect(verifyOffchainMessageEnvelope(envelope as never)).resolves.toBeUndefined();
    // And the wire envelope the package encodes is our signature then the message.
    expect(toHex(Uint8Array.from(getOffchainMessageEnvelopeEncoder().encode(envelope as never)))).toBe(toHex(cat([1], base58.decode(r.signature), content)));
  });

  it.each([
    ['an empty message', new Uint8Array(0)],
    ['the user’s plain send', messageOf(PLAIN_LEGACY())],
    ['text with the user’s key in it', cat(text('key: '), ME)],
    ['a hana-id statement', text('hana-id/wallet-record/v1')],
    ['bytes that aren’t text', Uint8Array.of(0xc3, 0x28)],
    ['a message another key must sign', v1('Hi', [OTHER.publicKey.toBytes()])],
  ])('refuses %s, whatever the caller checked', (_, bytes) => {
    expect(() => signSolanaMessage(USER_SEED, bytes)).toThrow();
  });

  it('checks the rule from its own key: a message for another address is refused for this seed', () => {
    const forOther = v1('Hi', [OTHER.publicKey.toBytes()]);
    expect(classifySolanaMessage(forOther, OTHER.publicKey.toBase58()).ok).toBe(true);
    expect(() => signSolanaMessage(USER_SEED, forOther)).toThrow(SOLANA_MESSAGE_REFUSALS.solana_offchain_other_signers);
    expect(() => signSolanaMessage(new Uint8Array(31), text('Hi'))).toThrow(/32 bytes/u);
  });
});

describe('separation: a message signature is never a transaction signature, nor the reverse', () => {
  it('a plain send’s signature doesn’t verify as any message signed, and no plain send is signed as a message', () => {
    const plain = messageOf(PLAIN_LEGACY());
    const tx = signSolanaTransfer(USER_SEED, plain, 'devnet');
    const txSig = base58.decode(tx.signature);
    const msg = text('Hello from Journear');
    const msgSig = base58.decode(signSolanaMessage(USER_SEED, msg).signature);
    expect(ed25519.verify(txSig, msg, ME)).toBe(false);
    expect(ed25519.verify(msgSig, plain, ME)).toBe(false);
    expect(() => signSolanaMessage(USER_SEED, plain)).toThrow(SOLANA_MESSAGE_REFUSALS.solana_message_could_be_transaction);
    // And the transfer signer refuses every message form.
    expect(() => signSolanaTransfer(USER_SEED, msg, 'devnet')).toThrow();
    expect(() => signSolanaTransfer(USER_SEED, v1('Hi'), 'devnet')).toThrow();
  });

  // Phase 3's token sends: every shape the vault would sign as a transaction is refused as a message by the
  // transaction-bytes check (it holds the user's key; the strict decoder reads it too), legacy and v0, and a token
  // send's signature doesn't verify as a message's, nor the reverse.
  it('a token send is never a valid message signature: every token-send shape is refused as a message', () => {
    const sends: [string, Uint8Array][] = [
      ['USDC, the account opened idempotently', messageOf(TOKEN_SEND_LEGACY())],
      ['USDC, Create with empty data', messageOf(TOKEN_SEND_LEGACY({ open: 'create' }))],
      ['USDC, Create with data 00', messageOf(TOKEN_SEND_LEGACY({ open: 'create00' }))],
      ['EURC', messageOf(TOKEN_SEND_LEGACY({ mint: EURC }))],
      ['an unlisted mint', messageOf(TOKEN_SEND_LEGACY({ mint: UNLISTED, amount: 25_000_000n }))],
      ['Token-2022 (refused as a send too)', messageOf(TOKEN_SEND_LEGACY({ program: TOKEN_2022_PROGRAM_ID }))],
    ];
    const { keys, ixs } = partsOf(TOKEN_SEND_LEGACY());
    sends.push(['USDC, as a v0 message', encodeMessage(keys, ixs, 0)]);
    for (const [, bytes] of sends) expect(decodeSolanaMessage(bytes).accountKeys[0]).toEqual(ME);
    for (const [name, bytes] of sends) {
      expect(reasonOf(bytes), name).toBe('solana_message_could_be_transaction');
      expect(() => signSolanaMessage(USER_SEED, bytes), name).toThrow(SOLANA_MESSAGE_REFUSALS.solana_message_could_be_transaction);
    }
    expect(sends.map(([, b]) => b[0])).toEqual([0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x80]);
    // Another key's token send (no user key in it): the strict decoder's belt refuses it.
    const others = messageOf(legacyWire(tokenSendIxs({ from: OTHER.publicKey }), OTHER.publicKey));
    expect(reasonOf(others)).toBe('solana_message_could_be_transaction');
  });

  it('a token send’s signature doesn’t verify as any message signed, and the reverse', () => {
    const send = messageOf(TOKEN_SEND_LEGACY());
    const txSig = base58.decode(signSolanaTransfer(USER_SEED, send, 'devnet').signature);
    const msg = text('Hello from Journear');
    const msgSig = base58.decode(signSolanaMessage(USER_SEED, msg).signature);
    expect(ed25519.verify(txSig, send, ME)).toBe(true);
    expect(ed25519.verify(txSig, msg, ME)).toBe(false);
    expect(ed25519.verify(msgSig, send, ME)).toBe(false);
  });

  it('every first byte the Solana key signs is kept apart', () => {
    expect(messageOf(PLAIN_LEGACY())[0]).toBe(0x01);
    expect(messageOf(PLAIN_V0())[0]).toBe(0x80);
    expect(v1('Hi')[0]).toBe(0xff);
    expect(text('hana-id/')[0]).toBe(0x68);
    // 0xff is never a valid UTF-8 byte: an off-chain message is never form A.
    expect(() => new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.of(0xff))).toThrow();
  });
});

/** Ed25519 by the first Solana derivation vector's key over "Hello from Journear" (deterministic, RFC 8032). */
const PINNED_TEXT_SIGNATURE = '49d503d7da2d83107b482430da5273e9fea3a43a17a2fdb74671abc563d7c43a4c5746580f944a645c0e71e40f9059f96d4c05ce579ff91c27cc6ed7f8fd7c0f';
