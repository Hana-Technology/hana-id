// The words Journear Passport marks a test app with (the test-app badge, 2026-12-08, its word "Sandbox" the Tech
// Lead's; this rule proposed after the security review of PR 232, awaiting the Tech Lead): an app's name may not hold
// them, so no app can put the badge, or what it says, beside its own name. Applied where an app is named or renamed
// (`names.ts` `appNameProblem`: the API's create and settings paths, the console, the platform API, the operator CLI),
// by the email issuer when it writes a mail, and by Journear's pages when they show a name (packages/web `app-name.ts`
// `shownAppName`: such a stored name reads "Unnamed app", as an address-shaped one does). A subpath of its own
// (`@hana-id/console-core/test-app-words`), importing only the name fold, so the pages can take it without the rest of
// console-core. docs/security.md "The test-app badge".
import { type Word, canon, nameSkeleton, wordsIn } from './name-fold.ts';

/**
 * Refused as a whole word of the name, or two words in a row, compared in the look-alike check's folded form (NFKC,
 * accents dropped, look-alike letters and digits mapped, lower case: "ＳＡＮＤＢＯＸ", "Sandb0x", "T3st App", "S a n d b o x"
 * count). The badge's word, the window's words for a test app and for the test network, and their plurals and joined
 * forms. A word that only contains them ("Contest", "Latest", "Testament", "Sandboxed") and "test" or "testing" on
 * their own are allowed: partners name their own test apps "Acme Test", and neither the badge ("Sandbox") nor what
 * screen readers hear for it ("Sandbox, marked by Journear Passport: …") says them alone.
 */
export const TEST_APP_RESERVED_WORDS: readonly string[] = Object.freeze(['sandbox', 'sandboxes', 'testnet', 'testnets', 'testapp', 'testapps', 'testmoney']);
export const TEST_APP_RESERVED_PAIRS: readonly (readonly [string, string])[] = Object.freeze([
  ['sand', 'box'],
  ['sand', 'boxes'],
  ['test', 'app'],
  ['test', 'apps'],
  ['test', 'money'],
  ['test', 'net'],
  ['test', 'nets'],
  ['test', 'network'],
  ['test', 'networks'],
]);

const key = (word: string): string => canon(nameSkeleton(word));
const WORDS = new Set(TEST_APP_RESERVED_WORDS.map(key));
const PAIRS = TEST_APP_RESERVED_PAIRS.map(([a, b]) => [key(a), key(b)] as const);

/** The first of the test-app words the name holds, as written ("Sandbox", "Test app"), or null. */
export function testAppWordIn(name: string): string | null {
  const words: Word[] = wordsIn(name);
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (WORDS.has(w.key)) return w.text;
    const next = words[i + 1];
    if (next && PAIRS.some(([a, b]) => w.key === a && next.key === b)) return `${w.text} ${next.text}`;
  }
  return null;
}

/** Why a name with a test-app word is refused (`appNameProblem`), naming the word as the partner wrote it. */
export const testAppWordProblem = (word: string): string =>
  `The name can't have "${word}": Journear Passport marks test apps with words like "Sandbox", "test app" and "testnet", so an app's name can't use them. Choose another name.`;
