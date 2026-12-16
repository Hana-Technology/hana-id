// The overlay marks (canonical combining class 1), derived from the runtime's own Unicode data, for the tests of
// Solana's and Sui's message rule (solana/message.ts SOLANA_OVERLAY_MARKS).
//
// JavaScript exposes no combining class, but NFD's canonical reordering reads it: of two adjacent marks, the one of
// the higher class moves after the other, and marks of equal class (or class 0) never move. So a code point X that is
// its own NFD has class 1 exactly when NFD moves it in front of U+0301 (class 230: so 0 < class(X) < 230) and leaves it
// in front of U+0334 (class 1: so class(X) <= 1). A code point with a canonical decomposition is not itself of class
// 1 in any Unicode version so far (those of a non-zero class decompose to marks of class 230 or are class 0).

/** The runtime's combining class 1, as inclusive ranges, from code point 0 to 0x10FFFF. */
export function combiningClassOneRanges(): [number, number][] {
  const ranges: [number, number][] = [];
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const x = String.fromCodePoint(cp);
    if (x.normalize('NFD') !== x) continue;
    if (`á${x}`.normalize('NFD') !== `a${x}́`) continue;
    if (`a${x}̴`.normalize('NFD') !== `a${x}̴`) continue;
    const last = ranges.at(-1);
    if (last && last[1] === cp - 1) last[1] = cp;
    else ranges.push([cp, cp]);
  }
  return ranges;
}

/** Every code point of the ranges. */
export const codePointsOf = (ranges: readonly (readonly [number, number])[]): number[] =>
  ranges.flatMap(([lo, hi]) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i));

/** The overlay ranges the hand-made list missed (each was signed with one mark), as Unicode names them. */
export const MISSED_OVERLAY_RANGES: readonly (readonly [string, number, number])[] = [
  ['U+1CD4, the Vedic sign Yajurvedic midline svarita', 0x1cd4, 0x1cd4],
  ['U+1CE2–U+1CE8, the Vedic sign visarga svarita to the visarga anudatta with tail', 0x1ce2, 0x1ce8],
  ['U+10A39, the Kharoshthi sign cauda', 0x10a39, 0x10a39],
  ['U+16AF0–U+16AF4, the Bassa Vah combining high tone to the high-low tone', 0x16af0, 0x16af4],
  ['U+1BC9E, the Duployan double mark', 0x1bc9e, 0x1bc9e],
  ['U+1D167–U+1D169, the musical symbols combining tremolo-1 to tremolo-3', 0x1d167, 0x1d169],
];
