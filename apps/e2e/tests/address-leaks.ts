// Passport Home's hidden addresses (home-addresses.spec.ts): what of an address on record shows in a page's markup.
// A function of the markup alone, so its rules are unit-tested (test/address-leaks.test.ts) without a browser.
import { LOAD_WATCH_JS } from '../../../packages/web/src/auth/load-watch.ts';

/**
 * The markup's values that are not text a person reads, taken out before the 4-character pass (2026-12-07, D956's
 * dated line): an address's 4 characters matched them by chance (the logo's path data `…-23.9H446.2V0Z…` held "4H44" of
 * a random Stellar address). Taken out: SVG geometry (`d`, `points`, `transform`, `viewBox`), inline CSS (`style`),
 * the page's own asset paths (`/assets/home-6DCWPNRZ.js`: their hashes are in a Stellar address's alphabet) and
 * `data:` URLs, `<meta>` tags (the build id `847eb004b222` is hex, as an EVM address is; the CSP's URLs), and the
 * build's own load watcher, an inline script (its `'SCRIPT'` held "CRIP" of a random Stellar address, 2026-12-23):
 * exactly its text, so any other inline script, or one more character in this one, is still read.
 * What that leaves unchecked: 4 to 7 characters of an address inside one of those values. None is shown to anyone;
 * any 8 or more characters of an address there are still caught by the raw pass, which reads all of the markup.
 * Kept: every text, id, class, data attribute, label, title and link to anywhere else (an explorer link).
 */
export function readableMarkup(html: string): string {
  return html
    .replace(`<script>${LOAD_WATCH_JS}</script>`, ' ')
    .replace(/<meta\b[^>]*>/giu, ' ')
    .replace(/\s(?:d|points|transform|viewBox|style)="[^"]*"/gu, ' ')
    .replace(/\s(?:href|src)="(?:\/assets\/|data:)[^"]*"/gu, ' ');
}

/**
 * The page's own capitals a random Stellar address can hold: a Support ID, whole (`HANA-52AW-9QXT`: it is shown on
 * purpose, and two of its parts are random), and the network's name, NEAR, as a word of its own. What leaving them out
 * of the 4-character pass misses: a piece of an address written in exactly one of those two forms.
 */
const OWN_WORDS = /\bHANA-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}\b|\bNEAR\b/gu;

/**
 * Every run of `addresses` the page shows, as a message each (none: nothing shown).
 * - 4-character pass: no run of 4 of an address's characters in the readable markup (text, ids, labels, titles, data
 *   attributes, links) or in any element's accessible name (`names`). The markup is split into words at every
 *   character that is not a letter or digit; a piece of an address would be a word made only of that address's
 *   characters (`GA7Q`, `0x2a3f`, `9b1c`), so only those words are searched. A real wallet's hex address otherwise
 *   "leaks" through ordinary words of the page (its run `defa` in `default`): a run of it inside a word with any other
 *   character is not a piece of it. All-digit words are left out of this pass: the stack's own ports
 *   (`localhost:5240` with HANA_E2E_PORT_BASE 5210) and other numbers in the page share runs with an address's digits
 *   by chance (a run "5240" of a random address made this flake). What that misses: a piece of an address made only of
 *   4 to 7 digits, shown as a word of its own (an EVM address's `0x5290…` cut to `5290`, or a 7-digit run of a NEAR
 *   account). Any 8 or more characters of an address, digits only or not, are still caught by the raw pass.
 * - Raw pass (PR 201's second review): no run of 8 or more characters of an address anywhere in all of the markup and
 *   names, words or not, so one glued to other letters (`id="near${a}"`, `title="${a}wallet"`) is caught too. A hex
 *   address is compared without letter case (an EVM address's checksum case is not part of it).
 */
export function addressLeaks(html: string, names: string, addresses: readonly string[]): string[] {
  const leaks: string[] = [];
  const words = `${readableMarkup(html)}\n${names}`.replace(OWN_WORDS, ' ').split(/[^0-9A-Za-z]+/u).filter((w) => w.length >= 4 && !/^[0-9]+$/u.test(w));
  for (const a of addresses) {
    const own = new Set(a);
    const candidates = words.filter((w) => [...w].every((c) => own.has(c)));
    for (let i = 0; i + 4 <= a.length; i++) {
      const run = a.slice(i, i + 4);
      const word = candidates.find((w) => w.includes(run));
      if (word !== undefined) leaks.push(`“${run}” of an address on record is in the page (in “${word}”)`);
    }
  }
  const raw = `${html}\n${names}`;
  for (const a of addresses) {
    const hex = /^(0x)?[0-9a-f]+$/iu.test(a);
    const hay = hex ? raw.toLowerCase() : raw;
    const needle = hex ? a.toLowerCase() : a;
    for (let i = 0; i + 8 <= needle.length; i++) {
      const run = needle.slice(i, i + 8);
      if (hay.includes(run)) leaks.push(`“${run}” of an address on record is in the page's markup`);
    }
  }
  return leaks;
}
