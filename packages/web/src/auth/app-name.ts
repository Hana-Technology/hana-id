// An app's name as Journear's pages show it: Passport Home's list of the apps that use a wallet, and the sign-in and
// approval windows' list of the other apps that share it (shared-wallet.ts, D912). One rule for all of them.
import { isDisplaySafeLine } from '@hana-id/core';

export const HOME_NAME_MAX = 200;
/** How much of an app's name the page shows, in characters; a longer one ends in "…". */
export const HOME_NAME_SHOWN = 60;
/** What stands in for a name the page won't show (empty, too long, or with a control, bidi or invisible character). */
export const HOME_UNNAMED_APP = 'Unnamed app';

/**
 * D967: text shaped like a wallet address, which Journear never checked, so a page of Journear's doesn't show it. After
 * NFKC normalisation (so full-width and other compatibility forms of those characters count as them):
 * - 40 hex digits in a row once everything but Latin letters and the digits 0–9 is taken out (an EVM address, with or
 *   without its `0x`, written whole or in groups split by spaces, punctuation, symbols, emoji or letters of any other
 *   script: `0x2c75 36e3 …`, `2c75,36e3,…`, `2c75 · 36e3 · …`, `2c75ก36e3ข…`; a NEAR implicit account's 64 hold such a
 *   run). Greek and Cyrillic letters go too: they can't be an address's characters, only split or stand in for them;
 * - a Stellar account (`G` and 55 base-32 characters), contract (`C` and 55) or muxed account (`M` and 68): whole, in
 *   either letter case; or in capitals once the same characters are taken out (in groups);
 * - a run of 40 or more letters, digits or marks of the Latin, Greek or Cyrillic scripts (the scripts that can write hex
 *   or base 32, or pass for it): a name in them is words, not one 40-character token. Scripts written without spaces
 *   between words (Thai, Japanese, Chinese) aren't held to it: their letters can't spell an address (Latin among them
 *   still counts, joined across them as above).
 * Not caught (docs/security.md "Hana Home's page"): a Stellar address in groups of small or mixed letters (an ordinary
 * name in small letters, its separators taken out, is a base-32 run as long, and a partner can choose an address with
 * few digits, so no count of them tells the two apart), an address whose groups are split by Latin letters or digits
 * (`2c75 x 36e3 …`; for Stellar, `0`, `1`, `8` or `9`), a NEAR named account (`alice.near` is a name like any other), an
 * address split across two names or two host labels, a shortened address (`0x2c75…5c23`), and an address with some of
 * its characters swapped for lookalikes NFKC leaves alone (Cyrillic `а` for `a`): taken out, they leave it short; a
 * person would have to put such pieces back together themselves.
 */
const WHOLE_STELLAR = /[gc][a-z2-7]{55}|m[a-z2-7]{68}/iu;
const LONG_RUN = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}\p{M}]{40,}/u;
/** Everything that can't be one of an address's characters: what the grouped checks join across. */
const NOT_LATIN_OR_DIGIT = /[^\p{Script=Latin}0-9]+/gu;
const HEX_RUN = /[0-9a-f]{40}/iu;
/** Capitals only, case-sensitive; a muxed account's `M` and 68 holds an `M` and 55, so one pattern covers all three. */
const GROUPED_STELLAR = /[GCM][A-Z2-7]{55}/u;
export function hasAddressShape(text: string): boolean {
  const n = text.normalize('NFKC');
  if (WHOLE_STELLAR.test(n) || LONG_RUN.test(n)) return true;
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
