// D967: the one rule for text shaped like a wallet address, which Journear never checked and so never shows as an app's
// name or website. Used by Journear's pages (packages/web `app-name.ts`: Passport Home, the sign-in, approval, export
// and email-sharing windows) and by the app-name rule the API, the console and the operator CLI apply when an app is
// named or renamed (`names.ts` `appNameProblem`, so a partner is told at save time), and the email issuer when it
// writes a mail. A subpath of its own (`@hana-id/console-core/address-shape`) with no imports, so the pages can take it
// without the rest of console-core. docs/security.md "Hana Home's page".

/**
 * Whether `text` holds a run shaped like a wallet address. The text is first NFKD-decomposed and every combining mark
 * taken out, whatever its script (an accent, a Thai vowel or tone mark): full-width and other compatibility forms count
 * as the characters they stand for, an accented letter as its base letter (`é` as `e`), and marks put between an
 * address's characters don't split it. Then:
 * - 40 hex digits in a row once everything but Latin letters and the digits 0–9 is taken out (an EVM address, with or
 *   without its `0x`, written whole or in groups split by spaces, punctuation, symbols, emoji or letters of any other
 *   script: `0x2c75 36e3 …`, `2c75,36e3,…`, `2c75 · 36e3 · …`, `2c75ก36e3ข…`; a NEAR implicit account's 64 hold such a
 *   run). Greek, Cyrillic and every other script's letters go too: they can't be an address's characters, only split
 *   it or stand in for them;
 * - a Stellar account (`G` and 55 base-32 characters), contract (`C` and 55) or muxed account (`M` and 68): whole, in
 *   either letter case; or in capitals once the same characters are taken out (in groups);
 * - a run of 40 or more letters or digits in any script, once the letters (not the digits) of the scripts written
 *   without spaces between words (Han, Hiragana, Katakana, Thai, Lao, Khmer, Myanmar, Tibetan and Hangul) count as
 *   spaces: a name is words, not one 40-character token, and so an address written whole is refused even with its
 *   letters swapped for lookalikes of another script (Cyrillic `а`, Lisu `ꓮ`, Cherokee `Ꭺ` for `a`) or its zeros for
 *   those scripts' own zeros (Han `〇`, Thai `๐`, Myanmar `၀`). A Thai, Japanese, Chinese or Korean name of any length
 *   passes; Latin and digits among it still count.
 * Not caught (docs/security.md "Hana Home's page"): a Stellar address in groups of small or mixed letters (an ordinary
 * name in small letters, its separators taken out, is a base-32 run as long, and a partner can choose an address with
 * few digits, so no count of them tells the two apart), an address whose groups are split by Latin letters or digits
 * (`2c75 x 36e3 …`; for Stellar, `0`, `1`, `8` or `9`), an address in groups with some of its characters swapped for
 * lookalikes NFKD leaves alone (taken out, they leave it short), a letter of a script written without spaces standing
 * in for one of the address's (a Hangul `ㅇ` for `0`), a NEAR named account (`alice.near` is a name like any other), an
 * address split across two names or two host labels, and a shortened address (`0x2c75…5c23`); a person would have to
 * put such pieces back together themselves.
 */
export function hasAddressShape(text: string): boolean {
  const n = text.normalize('NFKD').replace(MARKS, '');
  if (WHOLE_STELLAR.test(n) || LONG_RUN.test(n.replace(NO_SPACE_LETTERS, ' '))) return true;
  const joined = n.replace(NOT_LATIN_OR_DIGIT, '');
  return HEX_RUN.test(joined) || GROUPED_STELLAR.test(joined);
}

const MARKS = /\p{M}+/gu;
const WHOLE_STELLAR = /[gc][a-z2-7]{55}|m[a-z2-7]{68}/iu;
/**
 * The letters of the scripts written without spaces between words: they count as spaces for the 40-run rule. Their
 * digits are kept (Han `〇` is a letter-like number, Nl; Thai `๐` and Myanmar `၀` are digits, Nd), so an address with
 * its zeros swapped for them is still one run. Their marks are already gone, so a mark of theirs can't split a run.
 */
const NO_SPACE_LETTERS =
  /(?:(?=\p{L})[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}\p{Script=Hangul}])+/gu;
const LONG_RUN = /[\p{L}\p{N}]{40,}/u;
/** Everything that can't be one of an address's characters: what the grouped checks join across. */
const NOT_LATIN_OR_DIGIT = /[^\p{Script=Latin}0-9]+/gu;
const HEX_RUN = /[0-9a-f]{40}/iu;
/** Capitals only, case-sensitive; a muxed account's `M` and 68 holds an `M` and 55, so one pattern covers all three. */
const GROUPED_STELLAR = /[GCM][A-Z2-7]{55}/u;
