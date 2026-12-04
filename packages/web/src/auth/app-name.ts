// An app's name as Journear's pages show it: Passport Home's list of the apps that use a wallet, and the sign-in and
// approval windows' list of the other apps that share it (shared-wallet.ts, D912). One rule for all of them.
import { isDisplaySafeLine } from '@hana-id/core';

export const HOME_NAME_MAX = 200;
/** How much of an app's name the page shows, in characters; a longer one ends in "…". */
export const HOME_NAME_SHOWN = 60;
/** What stands in for a name the page won't show (empty, too long, or with a control, bidi or invisible character). */
export const HOME_UNNAMED_APP = 'Unnamed app';

/**
 * D967: text shaped like a wallet address, which Journear never checked, so a page of Journear's doesn't show it. The
 * text is first NFKD-decomposed and every combining mark taken out, whatever its script (an accent, a Thai vowel or tone
 * mark): full-width and other compatibility forms count as the characters they stand for, an accented letter as its
 * base letter (`é` as `e`), and marks put between an address's characters don't split it. Then:
 * - 40 hex digits in a row once everything but Latin letters and the digits 0–9 is taken out (an EVM address, with or
 *   without its `0x`, written whole or in groups split by spaces, punctuation, symbols, emoji or letters of any other
 *   script: `0x2c75 36e3 …`, `2c75,36e3,…`, `2c75 · 36e3 · …`, `2c75ก36e3ข…`; a NEAR implicit account's 64 hold such a
 *   run). Greek, Cyrillic and every other script's letters go too: they can't be an address's characters, only split
 *   it or stand in for them;
 * - a Stellar account (`G` and 55 base-32 characters), contract (`C` and 55) or muxed account (`M` and 68): whole, in
 *   either letter case; or in capitals once the same characters are taken out (in groups);
 * - a run of 40 or more letters or digits in any script but those written without spaces between words (Han, Hiragana,
 *   Katakana, Thai, Lao, Khmer, Myanmar, Tibetan and Hangul, whose characters count as spaces for it): a name is words,
 *   not one 40-character token, and so an address written whole is refused even with its letters swapped for
 *   lookalikes of another script (Cyrillic `а`, Lisu `ꓮ`, Cherokee `Ꭺ` for `a`). A Thai, Japanese, Chinese or Korean
 *   name of any length passes; Latin among it still counts.
 * Not caught (docs/security.md "Hana Home's page"): a Stellar address in groups of small or mixed letters (an ordinary
 * name in small letters, its separators taken out, is a base-32 run as long, and a partner can choose an address with
 * few digits, so no count of them tells the two apart), an address whose groups are split by Latin letters or digits
 * (`2c75 x 36e3 …`; for Stellar, `0`, `1`, `8` or `9`), an address in groups with some of its characters swapped for
 * lookalikes NFKD leaves alone (taken out, they leave it short), a lookalike from a script written without spaces (Han
 * `〇` for `0`), a NEAR named account (`alice.near` is a name like any other), an address split across two names or two
 * host labels, and a shortened address (`0x2c75…5c23`); a person would have to put such pieces back together themselves.
 */
const MARKS = /\p{M}+/gu;
const WHOLE_STELLAR = /[gc][a-z2-7]{55}|m[a-z2-7]{68}/iu;
/** Scripts written without spaces between words: their letters and digits count as spaces for the 40-run rule (their
 * marks are already gone, so a mark of theirs can't split a run). */
const NO_SPACE_SCRIPTS =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}\p{Script=Hangul}]+/gu;
const LONG_RUN = /[\p{L}\p{N}]{40,}/u;
/** Everything that can't be one of an address's characters: what the grouped checks join across. */
const NOT_LATIN_OR_DIGIT = /[^\p{Script=Latin}0-9]+/gu;
const HEX_RUN = /[0-9a-f]{40}/iu;
/** Capitals only, case-sensitive; a muxed account's `M` and 68 holds an `M` and 55, so one pattern covers all three. */
const GROUPED_STELLAR = /[GCM][A-Z2-7]{55}/u;
export function hasAddressShape(text: string): boolean {
  const n = text.normalize('NFKD').replace(MARKS, '');
  if (WHOLE_STELLAR.test(n) || LONG_RUN.test(n.replace(NO_SPACE_SCRIPTS, ' '))) return true;
  const joined = n.replace(NOT_LATIN_OR_DIGIT, '');
  return HEX_RUN.test(joined) || GROUPED_STELLAR.test(joined);
}

/** What stands in for a website the page won't show (D967: one of its labels has an address's shape). */
export const HOME_UNNAMED_SITE = 'Unnamed website';

/**
 * A website (an origin) as Passport Home shows it, or HOME_UNNAMED_SITE when a label of its host holds a run shaped like
 * a wallet address (`hasAddressShape`). Display only: nothing else is done with the origin.
 */
export function homeSiteShown(origin: string): string {
  let host: string;
  try {
    host = new URL(origin).hostname;
  } catch {
    return HOME_UNNAMED_SITE;
  }
  return host.split('.').some((label) => hasAddressShape(label)) ? HOME_UNNAMED_SITE : origin;
}

/**
 * An app's name as the page shows it. The name is the partner's own words on Hana's origin, so it is held to the one
 * display-safety rule (no control, direction-changing or invisible character), may hold nothing shaped like a wallet
 * address (D967, `hasAddressShape`), and is cut short; a name that fails is
 * replaced by Hana's own words, never shown. The app stays listed either way: a user's wallet is never hidden by it.
 */
export function homeAppName(v: unknown): string {
  if (typeof v !== 'string') return HOME_UNNAMED_APP;
  const name = v.trim();
  if (name.length === 0 || name.length > HOME_NAME_MAX || !isDisplaySafeLine(name) || hasAddressShape(name)) return HOME_UNNAMED_APP;
  const chars = [...name];
  return chars.length <= HOME_NAME_SHOWN ? name : `${chars.slice(0, HOME_NAME_SHOWN).join('').trimEnd()}…`;
}
