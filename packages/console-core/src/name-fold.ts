// How an app's name is folded to compare it (D686, D891): its look-alike letters mapped, its words split. Moved here
// from names.ts unchanged (after the security review of PR 232), with no imports, so Journear's pages can take it
// through `@hana-id/console-core/test-app-words` without the rest of console-core.

/**
 * Letters from other alphabets, digits and a few symbols that look like a Latin letter: the conservative fold
 * `nameSkeleton` applies after NFKC and accent removal (so "J0urnear", "Jоurnear" with a Cyrillic o, and
 * "Ｊｏｕｒｎｅａｒ" all fold to "journear"). i, l, 1, | and ! all fold to l.
 */
const LOOKALIKE: Readonly<Record<string, string>> = Object.freeze({
  // a
  'а': 'a', // Cyrillic a
  'А': 'a', // Cyrillic A
  'α': 'a', // Greek alpha
  'Α': 'a', // Greek Alpha
  'ɑ': 'a', // Latin alpha
  '@': 'a',
  '4': 'a',
  // e
  'е': 'e', // Cyrillic ie
  'Е': 'e', // Cyrillic IE
  'ё': 'e', // Cyrillic io (NFD keeps it whole)
  'Ε': 'e', // Greek Epsilon
  'ε': 'e', // Greek epsilon
  'є': 'e', // Ukrainian ie
  '3': 'e',
  // h
  'Н': 'h', // Cyrillic En (looks like H)
  'н': 'h', // Cyrillic en
  'һ': 'h', // Cyrillic shha
  'Һ': 'h', // Cyrillic Shha
  'Η': 'h', // Greek Eta
  'հ': 'h', // Armenian ho
  // j
  'ј': 'j', // Cyrillic je
  'Ј': 'j', // Cyrillic Je
  'ϳ': 'j', // Greek yot
  'ʝ': 'j', // Latin j with crossed tail
  // m
  'М': 'm', // Cyrillic Em
  'м': 'm', // Cyrillic em
  'Μ': 'm', // Greek Mu
  // n
  'Ν': 'n', // Greek Nu
  'η': 'n', // Greek eta
  'п': 'n', // Cyrillic pe
  'ո': 'n', // Armenian vo
  'ռ': 'n', // Armenian ra
  // o
  'о': 'o', // Cyrillic o
  'О': 'o', // Cyrillic O
  'ο': 'o', // Greek omicron
  'Ο': 'o', // Greek Omicron
  'σ': 'o', // Greek sigma
  'օ': 'o', // Armenian oh
  'ø': 'o',
  'Ø': 'o',
  '0': 'o',
  // p
  'р': 'p', // Cyrillic er
  'Р': 'p', // Cyrillic Er
  'ρ': 'p', // Greek rho
  'Ρ': 'p', // Greek Rho
  // r
  'г': 'r', // Cyrillic ghe
  'ʀ': 'r', // Latin small capital R
  // s
  'ѕ': 's', // Cyrillic dze
  'Ѕ': 's', // Cyrillic Dze
  '5': 's',
  '$': 's',
  // t
  'т': 't', // Cyrillic te
  'Т': 't', // Cyrillic Te
  'Τ': 't', // Greek Tau
  'τ': 't', // Greek tau
  '7': 't',
  // u
  'υ': 'u', // Greek upsilon
  'ս': 'u', // Armenian seh
  'μ': 'u', // Greek mu
  // From core's partner-name confusables (verified-contracts.ts), merged here (D891 after PR 112's review).
  'в': 'b', // Cyrillic ve
  'і': 'l', // Cyrillic i (read as l, as i is)
  'ї': 'l',
  'к': 'k',
  'с': 'c',
  'у': 'y',
  'х': 'x',
  'ԁ': 'd',
  'ԛ': 'q',
  'ԝ': 'w',
  'ӏ': 'l',
  'ɡ': 'g',
  'ı': 'l', // dotless i
  'β': 'b',
  'ι': 'l', // Greek iota
  'κ': 'k',
  'ν': 'v',
  'χ': 'x',
  'ω': 'w',
  'ϲ': 'c', // Greek lunate sigma
  'Ƨ': 's', // Latin tone two (looks like a reversed S)
  'ƨ': 's',
  'Ϸ': 'p', // Greek sho
  'ϸ': 'p',
  'ɛ': 'e', // Latin open e (Akan, Ewe)
  'ɔ': 'o', // Latin open o
  '₱': 'p', // peso sign
  '¢': 'c',
  '€': 'e',
  '¥': 'y',
  // i and l, and what passes for them, read as one letter ("Wa11et", "WaIIet", "lD" for "ID").
  'i': 'l',
  '1': 'l',
  '|': 'l',
  '!': 'l',
});

/** The name folded for comparison: NFKC (fullwidth and styled letters), accents dropped, look-alikes mapped, lower case. */
export function nameSkeleton(name: string): string {
  const folded = [...name.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu, '')].map((c) => LOOKALIKE[c] ?? c).join('');
  return [...folded.toLowerCase()].map((c) => LOOKALIKE[c] ?? c).join('');
}

/** "rn" read as "m" and "vv" as "w" ("Joumear", "VVallet"): compared in this form on both sides. */
export const canon = (skeleton: string): string => skeleton.replace(/rn/gu, 'm').replace(/vv/gu, 'w');

/** A word of the name: as written (NFKC) and as compared (`canon(nameSkeleton(…))`). */
export interface Word {
  readonly text: string;
  readonly key: string;
}

/**
 * The name's words: runs of letters, marks, digits and the symbols the skeleton reads as letters ($ @ | ! ₱ ¢ € ¥),
 * with each run of one-character words joined ("P a s s p o r t" → "Passport"). Split before folding, so each word
 * keeps its written form for messages.
 */
export function wordsIn(text: string): Word[] {
  // "|" and "!" pass for l only inside a word ("Wa||et"); at a word's edge they are punctuation ("Yahoo!").
  const raw = text
    .normalize('NFKC')
    .split(/[^\p{L}\p{M}\p{N}$@|!₱¢€¥]+/u)
    .map((w) => w.replace(/^[|!]+|[|!]+$/gu, ''))
    .filter((w) => w.length > 0);
  const out: Word[] = [];
  let run = '';
  const push = (t: string) => out.push({ text: t, key: canon(nameSkeleton(t)) });
  for (const w of raw) {
    if ([...w].length === 1) {
      run += w;
      continue;
    }
    if (run) push(run);
    run = '';
    push(w);
  }
  if (run) push(run);
  return out;
}

/**
 * A blank that isn't the ordinary space (U+0020): every other space separator (Zs: no-break, thin, hair, wide,
 * ideographic, Ogham, …), the blank Braille cell U+2800 and the Hangul fillers (U+115F, U+1160, U+3164, U+FFA0).
 * An app's name may hold only U+0020 as a space (the final review of PR 232, F1): one of these inside a word reads as
 * a space but splits the word for every rule ("Sandb ox"), and a run of them can push words about (F3). Not part of
 * the fold: `normaliseAppName` and `appNameProblem` refuse a name with one, and Journear's pages don't show it.
 */
const UNUSUAL_SPACE = String.raw`[\u{2800}\u{115f}\u{1160}\u{3164}\u{ffa0}]|(?! )\p{Zs}`;
const UNUSUAL_SPACE_ONE = new RegExp(UNUSUAL_SPACE, 'u');
const UNUSUAL_SPACE_ALL = new RegExp(UNUSUAL_SPACE, 'gu');

/** Whether `text` holds a blank other than the ordinary space (`UNUSUAL_SPACE`). */
export const hasUnusualSpace = (text: string): boolean => UNUSUAL_SPACE_ONE.test(text);

/** `text` without its blanks other than the ordinary space. */
export const withoutUnusualSpaces = (text: string): string => text.replace(UNUSUAL_SPACE_ALL, '');
