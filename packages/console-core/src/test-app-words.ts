// The words Journear Passport marks a test app with (the test-app badge, 2026-12-08, its word "Sandbox" the Tech
// Lead's; this rule after the security review of PR 232, the Tech Lead's ok of 2026-12-08): an app's name may not hold
// them, so no app can put the badge, or what it says, beside its own name. Applied where an app is named or renamed
// (`names.ts` `appNameProblem`: the API's create and settings paths, the console, the platform API, the operator CLI),
// by the email issuer when it writes a mail, and by Journear's pages when they show a name (packages/web `app-name.ts`
// `shownAppName`: such a stored name reads "Unnamed app", as an address-shaped one does). A subpath of its own
// (`@hana-id/console-core/test-app-words`), importing only the name fold, so the pages can take it without the rest of
// console-core. docs/security.md "The test-app badge"; docs/integration.md "App names" has the rule and its lists.
//
// After the re-review of PR 232 (N1): a word holding one of them anywhere is refused ("Sandbox™", which NFKC writes
// "SandboxTM"; "Sandbox2.0"; "Sandboxs"; "MySandbox"; "Contestapp"; "Sandboxpay"), and so is a CamelCase part holding
// one ("SandboxEd"), also in letters the shared fold doesn't read (🅢🅐🅝🅓, 🆂🅰🅽🅳, 🇸🇦🇳🇩: folded here only). The one
// exception is "Sandboxed", "Sandboxing" and "Sandboxer" written in plain letters: "Sandboxed Games" was allowed on
// purpose (an ordinary English word, not the badge's), and these are the only English words built on the reserved
// ones; what only folds to them ("Sandboxᵉᵈ", "Sandbox3d") is refused (`TEST_APP_ORDINARY_ENDINGS`). Two words in a row ("Test app") count only when the first is exactly "test" or "sand" (with a
// mark or a number glued on, "Test™ App"), so "Contest App", "Latest App" and "Protest App" pass.
import { type Word, canon, hasUnusualSpace, nameSkeleton, withoutUnusualSpaces, wordsIn } from './name-fold.ts';

/** For Journear's pages, which take this subpath only (`app-name.ts` `shownAppName`). */
export { hasUnusualSpace };

/**
 * The words, in the folded form (NFKC, accents dropped, look-alike letters and digits mapped, lower case: "ＳＡＮＤＢＯＸ",
 * "Sandb0x", "T3st App", "S a n d b o x" count). A word of the name (or a CamelCase part of one) holding one of these
 * anywhere is refused, unless it is one of the ordinary words of `TEST_APP_ORDINARY_ENDINGS`, written plainly.
 * "testnetwork" and the plurals hold them.
 */
export const TEST_APP_RESERVED_WORDS: readonly string[] = Object.freeze(['sandbox', 'testnet', 'testapp', 'testmoney']);
/**
 * Two words in a row: the first exactly the first word (with only `MARK_TAIL` after it), the second the second word
 * (with only `TEST_APP_WORD_TAIL` after it). "Contest App" and "Latest App" pass: the first word is not "test".
 */
export const TEST_APP_RESERVED_PAIRS: readonly (readonly [string, string])[] = Object.freeze([
  ['sand', 'box'],
  ['test', 'app'],
  ['test', 'money'],
  ['test', 'net'],
  ['test', 'network'],
]);
/**
 * What may follow the second word of a pair and still leave it the badge's: a plural ("s", "es"), a mark as NFKC
 * writes it (™ ℠ ℡ and their superscript letters: "TM", "SM", "TEL"), a number (¹ ² 2), in any order and number.
 * "Test Apparel" and "Test Netflix" are other words.
 */
export const TEST_APP_WORD_TAIL = /(?:es|s|tm|sm|tel|[\uE000-\uE009])$/u;
/** The tail without a plural, for a pair's first word: "Sands Box" and "Tests App" are not "Sand Box", "Test App". */
const MARK_TAIL = /(?:tm|sm|tel|[\uE000-\uE009])$/u;
/**
 * The ordinary English words built on "Sandbox" ("Sandboxed", "Sandboxing", "Sandboxer"), the one exception. Only as
 * written in plain letters (after the automated review of `0ea13fc7`): "Sandbox" in ASCII letters, then the ending in
 * ASCII lower case (or capitals after "SANDBOX"), then an ASCII letter or the end of the word. What only folds to them
 * ("Sandboxᵉᵈ", "Sandboxₑᵣ", "Sandbox3d", "Sandbox1ng", "Sandbox€r") reads as the bare word with something after it,
 * and so does an ending in other case ("SandboxED"), with a mark or a number after it ("Sandboxed™", "Sandboxed2"), or
 * after a look-alike spelling ("Sandb0xed").
 */
export const TEST_APP_ORDINARY_ENDINGS: readonly string[] = Object.freeze(['ed', 'ing', 'er']);

/**
 * Letters the shared fold leaves alone because NFKC has no form for them, read as the letter they show here only:
 * negative circled (🅐), negative squared (🅰) and regional-indicator (🇦) letters. (Squared 🄰 and circled Ⓐ letters
 * have an NFKC form.) Folding them in `name-fold.ts` would change the look-alike and brand checks for every name.
 */
function lettersInSymbols(name: string): string {
  // The final review of PR 232 (F2): multiplication signs and crosses read as "x", a dagger as "t", here only.
  return name.replace(/[×✕✖⨯╳]/gu, 'x').replace(/†/gu, 't').replace(/[\u{1F150}-\u{1F169}\u{1F170}-\u{1F189}\u{1F1E6}-\u{1F1FF}]/gu, (c) => {
    const cp = c.codePointAt(0)!;
    const base = cp >= 0x1f1e6 ? 0x1f1e6 : cp >= 0x1f170 ? 0x1f170 : 0x1f150;
    return String.fromCharCode(0x41 + cp - base);
  });
}

/** Digits stand for letters in the fold; a digit's own form (U+E000…E009) lets a number at a word's end be peeled off. */
const DIGIT_LETTER: Readonly<Record<string, string>> = Object.freeze({ '\uE000': 'o', '\uE001': 'l', '\uE003': 'e', '\uE004': 'a', '\uE005': 's', '\uE007': 't', '\uE008': 'b' });
const keepDigits = (t: string): string => t.replace(/[0-9]/gu, (d) => String.fromCharCode(0xe000 + Number(d)));
const digitsAsLetters = (k: string): string => k.replace(/[\uE000-\uE009]/gu, (d) => DIGIT_LETTER[d] ?? d);

/** A word's folded form, its digits read as the letters they pass for ("Sand8ox", "Sandb0x" → "sandbox"). */
const folded = (k: string): string => canon(digitsAsLetters(k));

/**
 * The folded forms of a word, with its tail peeled off one piece at a time ("SandboxTM2" → "sandboxtm2",
 * "sandboxtm", "sandbox"). Digits are kept as digits until a form is compared, then read as the letters they pass for.
 */
function forms(text: string, tail: RegExp = TEST_APP_WORD_TAIL): string[] {
  let k = nameSkeleton(keepDigits(text.normalize('NFKC')));
  const out = [folded(k)];
  for (let m = tail.exec(k); m !== null && m.index > 0; m = tail.exec(k)) {
    k = k.slice(0, m.index);
    out.push(folded(k));
  }
  return out;
}

const WORDS = TEST_APP_RESERVED_WORDS.map((w) => canon(nameSkeleton(w)));
/** "Sandbox" in ASCII letters of any case, then one of the endings in ASCII lower case or capitals. */
const ORDINARY_WORD = new RegExp(
  `([Ss][Aa][Nn][Dd][Bb][Oo])([Xx])(${TEST_APP_ORDINARY_ENDINGS.join('|')}|${TEST_APP_ORDINARY_ENDINGS.map((e) => e.toUpperCase()).join('|')})`,
  'gu',
);
/** What `wordsIn` keeps inside a word (after NFKC), so anything else after the ending ends the word. */
const WORD_CHAR = /[\p{L}\p{M}\p{N}$@|!₱¢€¥]/u;
/** Stand-ins for the "x"/"X" of an ordinary word, so the check doesn't find "sandbox" in it: letters no fold maps. */
const SET_ASIDE: Readonly<Record<string, string>> = Object.freeze({ x: '\u01C2', X: '\u01C1' });
const BACK: Readonly<Record<string, string>> = Object.freeze({ '\u01C2': 'x', '\u01C1': 'X' });

/** Whether the word ends at `rest`'s start or goes on with an ASCII letter (as "Sandboxers", "SandboxedGames" do). */
function endsOrGoesOnInLetters(rest: string): boolean {
  const first = [...rest][0];
  if (first === undefined || /^[A-Za-z]$/u.test(first)) return true;
  const boundary = (c: string | undefined): boolean => c === undefined || !WORD_CHAR.test(c.normalize('NFKC'));
  // "|" and "!" at a word's edge are punctuation (`wordsIn`): "Sandboxed!" ends there, "Sandboxed!x" doesn't.
  const bangs = /^[|!]+/u.exec(rest)?.[0] ?? '';
  return boundary([...rest.slice(bangs.length)][0]);
}

/** The name with each plainly written ordinary word's "x" stood in for, so only the badge's own word is found. */
function setAsideOrdinaryWords(name: string): string {
  return name.replace(ORDINARY_WORD, (m: string, stem: string, x: string, ending: string, at: number, all: string) => {
    const sameCase = ending === ending.toLowerCase() ? x === 'x' : `${stem}${x}` === 'SANDBOX';
    return sameCase && endsOrGoesOnInLetters(all.slice(at + m.length)) ? `${stem}${SET_ASIDE[x]}${ending}` : m;
  });
}
const PAIRS = TEST_APP_RESERVED_PAIRS.map(([a, b]) => [canon(nameSkeleton(a)), canon(nameSkeleton(b))] as const);

/** A word holding a reserved word anywhere (its plainly written ordinary words already set aside). */
function reservedWord(text: string): boolean {
  const k = folded(nameSkeleton(keepDigits(text.normalize('NFKC'))));
  return WORDS.some((w) => k.includes(w));
}

/** A word's CamelCase parts ("AcmeTest" → "Acme", "Test"); itself when it has none. */
const camelParts = (text: string): string[] => text.split(/(?<=\p{Ll})(?=\p{Lu})/u);

/** The first two words in a row of `seq` that are a reserved pair, as written, or null. */
function pairIn(seq: readonly string[]): string | null {
  for (let i = 0; i + 1 < seq.length; i++) {
    const [a, b] = [forms(seq[i]!, MARK_TAIL), forms(seq[i + 1]!)];
    if (PAIRS.some(([x, y]) => a.includes(x) && b.includes(y))) return `${seq[i]} ${seq[i + 1]}`;
  }
  return null;
}

/**
 * The first of the test-app words the name holds, as written after NFKC ("Sandbox", "Test app", "SandboxTM"), or null.
 * Each word is read whole and in its CamelCase parts; two words in a row are read across the words, then the parts.
 */
export function testAppWordIn(name: string): string | null {
  // Blanks other than the ordinary space are dropped first (F1: "Sandb ox" with a hair space); the name rule refuses
  // them anyway, so this is defence in depth.
  const found = testAppWordInSetAside(setAsideOrdinaryWords(lettersInSymbols(withoutUnusualSpaces(name))));
  return found === null ? null : found.replace(/[\u01C1\u01C2]/gu, (c) => BACK[c] ?? c);
}

function testAppWordInSetAside(name: string): string | null {
  const words = wordsIn(name).map((w: Word) => w.text);
  const parts: string[] = [];
  for (const w of words) {
    if (reservedWord(w)) return w;
    const ps = camelParts(w);
    if (ps.length > 1) for (const p of ps) if (reservedWord(p)) return p;
    parts.push(...ps);
  }
  return pairIn(words) ?? pairIn(parts);
}

/** Why a name with a test-app word is refused (`appNameProblem`), naming the word as the partner wrote it. */
export const testAppWordProblem = (word: string): string =>
  `The name can't have "${word}": Journear Passport marks test apps with words like "Sandbox", "test app" and "testnet", so an app's name can't use them. Choose another name.`;
