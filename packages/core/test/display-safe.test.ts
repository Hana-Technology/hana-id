// The one display-safety rule (src/display-safe.ts; sweep AUTH-5 merged with CORE-4, AUTH-2): messages, decoded strings,
// policy labels and names, and app names.
import { describe, expect, it } from 'vitest';
import {
  CHECK_MARKS,
  decodeMessage,
  displayPartnerName,
  displaySafeLine,
  isDisplaySafeLine,
  isDisplaySafeText,
  parseWindowMessage,
  utf8,
  validateAutoApprovePolicy,
} from './entries.ts';
import { policyJson } from './policy-fixtures.ts';

// Every code point the sweep listed as missed, plus the ones the old lists caught.
const INVISIBLE: [string, string][] = [
  ['U+00AD soft hyphen', '­'],
  ['U+034F combining grapheme joiner', '͏'],
  ['U+061C Arabic letter mark', '؜'],
  ['U+115F Hangul choseong filler', 'ᅟ'],
  ['U+1160 Hangul jungseong filler', 'ᅠ'],
  ['U+17B4 Khmer vowel inherent AQ', '឴'],
  ['U+17B5 Khmer vowel inherent AA', '឵'],
  ['U+180B Mongolian free variation selector', '᠋'],
  ['U+180E Mongolian vowel separator', '᠎'],
  ['U+200B zero-width space', '​'],
  ['U+200D zero-width joiner', '‍'],
  ['U+200E left-to-right mark', '‎'],
  ['U+2028 line separator', ' '],
  ['U+2029 paragraph separator', ' '],
  ['U+202E right-to-left override', '‮'],
  ['U+2066 left-to-right isolate', '⁦'],
  ['U+206A inhibit symmetric swapping', '⁪'],
  ['U+206F nominal digit shapes', '⁯'],
  ['U+3164 Hangul filler', 'ㅤ'],
  ['U+E000 private use', ''],
  ['U+FE00 variation selector 1', '︀'],
  ['U+FE0F variation selector 16', '️'],
  ['U+FEFF BOM', '﻿'],
  ['U+FFA0 halfwidth Hangul filler', 'ﾠ'],
  ['U+FFF9 interlinear annotation anchor', '￹'],
  ['U+FFFB interlinear annotation terminator', '￻'],
  ['U+1D173 musical symbol begin beam', '\u{1d173}'],
  ['U+1D17A musical symbol end phrase', '\u{1d17a}'],
  ['U+E0001 language tag', '\u{e0001}'],
  ['U+E0041 tag Latin capital A', '\u{e0041}'],
  ['U+E007F cancel tag', '\u{e007f}'],
  ['U+E0100 variation selector 17', '\u{e0100}'],
  ['U+E01EF variation selector 256', '\u{e01ef}'],
  ['U+0007 bell', '\u0007'],
  ['U+0085 next line', '\u0085'],
];

describe('isDisplaySafeText / isDisplaySafeLine', () => {
  it.each(INVISIBLE)('refuses %s in both', (_, c) => {
    expect(isDisplaySafeText(`a${c}b`)).toBe(false);
    expect(isDisplaySafeLine(`a${c}b`)).toBe(false);
  });

  it('refuses a lone surrogate (half of a UTF-16 pair) in both, and keeps a well-formed pair (after PR 160’s review)', () => {
    for (const c of ['\ud800', '\udbff', '\udc00', '\udfff', '\ud83d', '\ude80']) {
      expect(isDisplaySafeText(`Bad ${c} Swap`)).toBe(false);
      expect(isDisplaySafeLine(`Bad ${c} Swap`)).toBe(false);
      expect(displaySafeLine(`Bad ${c} Swap`)).toBe('Bad ? Swap');
    }
    // A JSON escape carries one in, as a platform or console body would.
    expect(isDisplaySafeLine(JSON.parse('"Bad \\ud800 Swap"') as string)).toBe(false);
    expect(isDisplaySafeLine('\ud83d\ude80 Launch')).toBe(true);
  });

  it('allows tab, LF and CR in multi-line text only', () => {
    for (const c of ['\t', '\n', '\r']) {
      expect(isDisplaySafeText(`a${c}b`)).toBe(true);
      expect(isDisplaySafeLine(`a${c}b`)).toBe(false);
    }
  });

  it('allows ordinary text in any script, accents, CJK and emoji without selectors', () => {
    for (const t of ['Sign in to Example', 'café', 'Ünïcödé', '日本語のアプリ', 'مرحبا', 'Привет', '🚀 Launch', 'a b']) {
      expect(isDisplaySafeText(t)).toBe(true);
      expect(isDisplaySafeLine(t)).toBe(true);
    }
  });

  it('a message carrying any of them is shown as hex only', () => {
    for (const [, c] of INVISIBLE) expect(decodeMessage(utf8(`hello${c}`)).text).toBeNull();
  });
});

describe('where the rule applies', () => {
  it('policy labels and contract names', () => {
    for (const [, c] of INVISIBLE.slice(0, 8)) {
      const p = { ...policyJson(), label: `Swaps${c}` };
      const r = validateAutoApprovePolicy(p);
      expect(r.ok).toBe(false);
      expect(r.ok ? [] : r.problems).toContain('policy.label: contains control or invisible characters');
    }
  });

  it('app names in popup messages (AUTH-2)', () => {
    const msg = (appName: string) => ({ v: 1, t: 'hana:export-context', pk: 'pk_test_1111111111111111', appName, parentOrigin: 'https://partner.example', scopeId: 's1', signer: 'hana-signer.testnet', keyIndex: 0, chain: 'evm', address: '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23' });
    expect(parseWindowMessage(msg('Partner App'), ['hana:export-context'])).not.toBeNull();
    for (const [, c] of INVISIBLE) expect(parseWindowMessage(msg(`Partner${c}App`), ['hana:export-context'])).toBeNull();
  });

  it('check marks partners may not show, look-alikes included', () => {
    for (const c of ['✓', '✔', '✅', '\u{10102}', '\u{1fbb1}', '\u{1f5f8}']) {
      expect(displayPartnerName(`${c} Sodax`)).toBe('Sodax');
      expect(`x${c}`.replace(CHECK_MARKS, '')).toBe('x');
    }
  });
});

// D904: this module is the workspace's one copy of the rule, also served on the subpath `@hana-id/core/display-safe`
// (it imports nothing, so a Worker or @hana-id/env uses it without the root entry): the app-name rule
// (console-core names.ts), the email issuer (bytes.ts) and the manifest's operator names (env schema.ts) call it.
// These tests, and env's for the operator names, are what guards what it refuses.
describe('the shared module (D904): the same rule as before, on every code point', () => {
  // The two patterns as they were before the rule became the workspace's one module (the source then held the
  // default-ignorable characters themselves; here in escape form, the same code points).
  const OLD_INVISIBLE = String.raw`\p{Cf}\p{Co}\p{Zl}\p{Zp}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u3164\ufe00-\ufe0f\uffa0\u{e0100}-\u{e01ef}`;
  const OLD_MULTILINE = new RegExp(String.raw`[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f${OLD_INVISIBLE}]`, 'u');
  const OLD_LINE = new RegExp(String.raw`[\p{Cc}${OLD_INVISIBLE}]`, 'u');

  // D953: the two sweeps below call the rule 4.4 million and 2.2 million times, every call the subject: pure CPU, so
  // their time is the CPU share they get. Measured (dev Mac, 16 cores, `vitest run` of this file): this one 0.44 s on a
  // quiet machine before D953 and 0.35 s after; under deliberate load (the file 5 at a time beside 48 CPU burners) up to
  // 5.1 s before (1 run of 20 past vitest's 5 s, as in `pnpm verify` at a load average of 112 on 2026-12-02), and side by
  // side with the old version, before up to 3.3 s and after up to 2.9 s; the next one 0.18 s quiet and up to 2.3 s
  // loaded. The work is already the least that checks every code point, so each has a limit of its own, 30 s (about
  // six times the slowest run seen).
  it('accepts and refuses exactly what the old patterns did, alone and inside text, but for lone surrogates, now refused (PR 160’s review)', () => {
    // The old patterns are each one character class and neither holds `a` or `b`, so their answer for `a${c}b` is their
    // answer for c: asked once a code point (D953; before, once for each string, half of this test's regex calls).
    expect([OLD_MULTILINE.test('ab'), OLD_LINE.test('ab')]).toEqual([false, false]);
    const differ: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      const lone = cp >= 0xd800 && cp <= 0xdfff;
      const c = lone ? String.fromCharCode(cp) : String.fromCodePoint(cp);
      const text = !lone && !OLD_MULTILINE.test(c);
      const line = !lone && !OLD_LINE.test(c);
      const inside = `a${c}b`;
      if (isDisplaySafeText(c) !== text) differ.push(`text U+${cp.toString(16)}`);
      if (isDisplaySafeText(inside) !== text) differ.push(`text U+${cp.toString(16)} inside`);
      if (isDisplaySafeLine(c) !== line) differ.push(`line U+${cp.toString(16)}`);
      if (isDisplaySafeLine(inside) !== line) differ.push(`line U+${cp.toString(16)} inside`);
    }
    expect(differ).toEqual([]);
  }, 30_000);

  it('is served on its own subpath, the same functions as the root entry', async () => {
    const sub = await import('@hana-id/core/display-safe');
    expect(sub.isDisplaySafeLine).toBe(isDisplaySafeLine);
    expect(sub.isDisplaySafeText).toBe(isDisplaySafeText);
    expect(Object.keys(sub).sort()).toEqual(['displaySafeLine', 'isDisplaySafeLine', 'isDisplaySafeText']);
  });

  it('displaySafeLine replaces exactly what isDisplaySafeLine refuses with "?" (D922, PR 150’s review), on every code point', () => {
    const differ: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const c = String.fromCodePoint(cp);
      const out = displaySafeLine(`a${c}b`);
      if (out !== (isDisplaySafeLine(c) ? `a${c}b` : 'a?b')) differ.push(`U+${cp.toString(16)}`);
    }
    expect(differ).toEqual([]);
    expect(displaySafeLine('\u001b]0;pwned\u0007\u001b[2J')).toBe('?]0;pwned??[2J');
    expect(displaySafeLine('ünï “q” Coffee Club')).toBe('ünï “q” Coffee Club');
    expect(isDisplaySafeLine(displaySafeLine('x\u202ey\u200bz\u0085'))).toBe(true);
  }, 30_000);
});
