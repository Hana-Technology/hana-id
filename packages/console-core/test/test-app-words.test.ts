// The test-app badge's words (after the security review of PR 232; the Tech Lead's ok, 2026-12-08): an app's name may
// not hold "Sandbox", "test app", "testnet", "test money" or "test network", in any case, width, look-alike spelling or
// with its letters split, so a live app can't put the badge or what it says beside its own name. After the re-review
// (N1) also with a mark, a number or a plural glued on ("Sandbox™", "Sandbox2.0", "Sandboxs"), in squared or circled
// letters, or glued after another word ("MySandbox", "AcmeSandbox"). A word that goes on with other letters is another
// word: "Sandboxed Games", "Contest Hub" and "Latest News" pass, and "test" or "testing" alone pass.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_NAME_SPACE_PROBLEM, appNameLookalikeKey, appNameProblem, brandNameIn, nameSkeleton, normaliseAppName, normalisePartnerAppName } from '../src/names.ts';
import { TEST_APP_RESERVED_PAIRS, TEST_APP_RESERVED_WORDS, hasUnusualSpace, testAppWordIn, testAppWordProblem } from '../src/test-app-words.ts';

/** Refused, with the word as the name wrote it. */
const REFUSED: readonly [string, string][] = [
  // The reviewer's examples (review of PR 232).
  ['Coffee Club (Test app: test money only)', 'Test app'],
  ['Acme Sandbox', 'Sandbox'],
  ['Acme Ｔｅｓｔ ａｐｐ', 'Test app'],
  // The badge's word, any case, width or look-alike spelling, or split.
  ['Sandbox', 'Sandbox'],
  ['SANDBOX Swap', 'SANDBOX'],
  ['ＳＡＮＤＢＯＸ', 'SANDBOX'],
  ['Sandb0x Pay', 'Sandb0x'],
  ['$andbox', '$andbox'],
  ['S a n d b o x', 'Sandbox'],
  ['Sand Box Games', 'Sand Box'],
  ['Acme Sandboxes', 'Sandboxes'],
  // The window's words for a test app, its money and its network.
  ['Acme Test App', 'Test App'],
  ['Acme · test-app', 'test app'],
  ['Acme | TEST APP', 'TEST APP'],
  ['TestApp', 'TestApp'],
  ['T3st App', 'T3st App'],
  ['Acme Test Apps', 'Test Apps'],
  ['Acme Testnet', 'Testnet'],
  ['Stellar Wallet – Testnet', 'Testnet'],
  ['Acme Test Net', 'Test Net'],
  ['Acme Test Money', 'Test Money'],
  ['Acme on the test network', 'test network'],
];

/** Allowed: the words only inside another word, "test" or "testing" alone, and ordinary names. */
const ALLOWED: readonly string[] = [
  'Contest Hub',
  'Latest News',
  'Testament Books',
  'Attestation Pay',
  'Sandboxed Games',
  'Sands Box Office',
  'Acme Test',
  'Coffee Club TEST',
  'Testing Ground',
  'Test Kitchen',
  'App Test Lab',
  'Money Test',
  'Net Test',
  'Stamp Trail',
  'Journal Apps',
  'Sodax Demo',
  'Live app',
];

/**
 * The re-review of PR 232 (N1): a mark, a number or a plural glued to the word, letters in squares or circles, and
 * (the author's own tries) a word glued in front, CamelCase, an apostrophe, a digit for a letter.
 */
const REFUSED_GLUED: readonly [string, string][] = [
  ['Acme Sandbox™', 'SandboxTM'],
  ['Acme Test app™', 'Test appTM'],
  ['Acme Testnet™', 'TestnetTM'],
  ['Acme TestApp™', 'TestAppTM'],
  ['Acme Sandbox℠', 'SandboxSM'],
  ['Acme Sandboxᵀᴹ', 'SandboxTM'],
  ['Acme Sandbox℡', 'SandboxTEL'],
  ['Acme Sandbox¹', 'Sandbox1'],
  ['Acme Sandbox²', 'Sandbox2'],
  ['Acme Sandbox2', 'Sandbox2'],
  ['Acme Sandbox2.0', 'Sandbox2'],
  ['Acme Sandboxs', 'Sandboxs'],
  ['Acme Sandboxes', 'Sandboxes'],
  ['Acme Testnets', 'Testnets'],
  ['Acme Test Apps', 'Test Apps'],
  ['Acme Test Networks', 'Test Networks'],
  ['Acme 🆂🅰🅽🅳🅱🅾🆇', 'SANDBOX'],
  ['Acme 🅢🅐🅝🅓🅑🅞🅧', 'SANDBOX'],
  ['Acme 🅂🄰🄽🄳🄱🄾🅇', 'SANDBOX'],
  ['Acme 🇸🇦🇳🇩🇧🇴🇽', 'SANDBOX'],
  ['Acme Ⓢⓐⓝⓓⓑⓞⓧ', 'Sandbox'],
  ['Acme 𝐒𝐚𝐧𝐝𝐛𝐨𝐱', 'Sandbox'],
  ['MySandbox', 'MySandbox'],
  ['eSandbox Pay', 'eSandbox'],
  ['ProTestnet', 'ProTestnet'],
  ['AcmeSandbox', 'AcmeSandbox'],
  ['AcmeTestApp', 'AcmeTestApp'],
  ['AcmeTest App', 'Test App'],
  ['SandboxPay', 'SandboxPay'],
  ['SandboxEd', 'SandboxEd'],
  ['Sandboxpay', 'Sandboxpay'],
  ['Sandboxtmx', 'Sandboxtmx'],
  ['mysandboxpay', 'mysandboxpay'],
  ['SaNdBoX', 'SaNdBoX'],
  ['Testnetting', 'Testnetting'],
  ['Sandbox’s Games', 'Sandbox'],
  ['Sand8ox', 'Sand8ox'],
  ['Sandbox$', 'Sandbox$'],
  ['Test™ App', 'TestTM App'],
  ['Test2 App', 'Test2 App'],
  ['SANDBOXTM', 'SANDBOXTM'],
  ['Sandbox v2', 'Sandbox'],
  ['Acme Testne7', 'Testne7'],
  // Glued after another word, the badge's word still shows at the end: refused, though the words apart pass.
  ['Contestapp', 'Contestapp'],
  ['Latestnet', 'Latestnet'],
  // An ordinary ending only as plain letters written right after the word (the automated review of 0ea13fc7): what
  // folds to "ed", "ing" or "er" but isn't written so reads as the bare word with something after it.
  ['Sandboxᵉᵈ', 'Sandboxed'],
  ['Sandboxₑᵣ', 'Sandboxer'],
  ['Sandb0xed', 'Sandb0xed'],
  ['Sandboxed!x', 'Sandboxed!x'],
  ['SandboxedSandbox', 'SandboxedSandbox'],
  ['Sandbox3d', 'Sandbox3d'],
  ['Sandbox1ng', 'Sandbox1ng'],
  ['Sandbox€r', 'Sandbox€r'],
  ['SandboxED', 'SandboxED'],
  ['Sandbox-ed', 'Sandbox'],
  ['Sandboxed™', 'SandboxedTM'],
  ['Sandboxed2', 'Sandboxed2'],
  ['Sandboxǝd', 'Sandboxǝd'],
];

/**
 * Still allowed: the ordinary words built on "Sandbox" ("Sandboxed", "Sandboxing", "Sandboxer"), words ending in
 * "test" written apart from "App" or "Net", "Test" alone, and other test words (the residual the Tech Lead decides on).
 */
const ALLOWED_GLUED: readonly string[] = [
  'Sandboxed Games',
  'Sandboxing Studio',
  'Contest App',
  'Latest App',
  'Protest App',
  'Contests',
  'Testing Apps',
  'Acme Test 2',
  'Acme Test™',
  'NetApp Test',
  'Testflight Tools',
  'Acme Demo',
  'Acme Beta',
  'Devnet Tools',
  'Sepolia Faucet',
  'Acme Prueba',
  'Acme Teste',
  'Acme Staging',
  // A symbol the fold doesn't read as a letter splits the word (the residual, docs/security.md).
  'Sandb○x',
  'Sandboxer Tools',
  'Sandboxers',
  'Sandboxedx Studio',
  'SANDBOXED GAMES',
  'Sandboxed! Games',
  'Sandboxed!',
  'MySandboxed',
  'SandboxedGames',
  'Test Apparel',
  'Test Netflix',
];

describe('the test-app badge’s words in app names (after the security review of PR 232)', () => {
  it('the list', () => {
    // The words, in folded form; a word holding one anywhere is refused, "Sandboxed", "Sandboxing", "Sandboxer" aside.
    expect(TEST_APP_RESERVED_WORDS).toEqual(['sandbox', 'testnet', 'testapp', 'testmoney']);
    expect(TEST_APP_RESERVED_PAIRS).toEqual([
      ['sand', 'box'],
      ['test', 'app'],
      ['test', 'money'],
      ['test', 'net'],
      ['test', 'network'],
    ]);
  });

  it('refuses each of them at save time, with a plain message naming the word as written', () => {
    for (const [name, word] of REFUSED) {
      expect(testAppWordIn(name), name).toBe(word);
      const stored = normalisePartnerAppName(name);
      expect(stored.ok, name).toBe(false);
      // Another rule may speak first for a name it also breaks; each of these breaks only this one.
      expect(appNameProblem(name.normalize('NFC').trim()), name).toBe(testAppWordProblem(word));
    }
    expect(testAppWordProblem('Sandbox')).toBe(
      'The name can\'t have "Sandbox": Journear Passport marks test apps with words like "Sandbox", "test app" and "testnet", so an app\'s name can\'t use them. Choose another name.',
    );
  });

  it('allows whole words that only contain them, and "test" or "testing" alone', () => {
    for (const name of ALLOWED) {
      expect(testAppWordIn(name), name).toBeNull();
      expect(appNameProblem(name), name).toBeNull();
    }
  });

  it('refuses the word with a mark, a number or a plural glued to it, in squared or circled letters, or glued after another word (the re-review of PR 232, N1)', () => {
    for (const [name, word] of REFUSED_GLUED) {
      expect(testAppWordIn(name), name).toBe(word);
      expect(normalisePartnerAppName(name).ok, name).toBe(false);
    }
  });

  it('still allows the word inside an ordinary word, and words the badge doesn’t use', () => {
    for (const name of ALLOWED_GLUED) {
      expect(testAppWordIn(name), name).toBeNull();
      expect(appNameProblem(name), name).toBeNull();
    }
  });

  it('folds squared, circled and regional-indicator letters only here: the shared look-alike fold is unchanged for them', () => {
    // Negative squared and negative circled letters and regional indicators have no NFKC form: the shared fold leaves
    // them as they are (so the look-alike and brand checks read them as before), and only this rule reads them.
    for (const name of ['🅹🅾🆄🆁🅽🅴🅰🆁', '🅙🅞🅤🅡🅝🅔🅐🅡', '🇯🇴🇺🇷🇳🇪🇦🇷']) {
      expect(nameSkeleton(name), name).toBe(name);
      expect(brandNameIn(name), name).toBeNull();
      expect(appNameLookalikeKey(name), name).toBe('');
    }
  });

  it('the lists partners read in docs/integration.md "App names" are what the rule does', () => {
    const doc = readFileSync(new URL('../../../docs/integration.md', import.meta.url), 'utf8');
    const list = (label: string, end: string): string[] => {
      const from = doc.indexOf(`  - ${label}: `);
      expect(from, label).toBeGreaterThan(0);
      const text = doc.slice(from, doc.indexOf(end, from)).replace(/\s+/gu, ' ');
      return [...text.matchAll(/"([^"]+)"/gu)].map((m) => m[1]!);
    };
    const refused = list('Refused', ';\n  - allowed');
    const allowed = list('allowed', ';\n- ');
    expect(refused.length).toBeGreaterThan(50);
    expect(allowed.length).toBeGreaterThan(30);
    for (const name of refused) expect(normalisePartnerAppName(name).ok, name).toBe(false);
    for (const name of refused) expect(testAppWordIn(name), name).not.toBeNull();
    for (const name of allowed) expect(testAppWordIn(name), name).toBeNull();
    for (const name of allowed) expect(appNameProblem(name), name).toBeNull();
  });

  // The final review of PR 232 (F1): a blank that isn't the ordinary space split a word past the rule ("Acme Sandb ox"
  // with a hair space). An app's name may hold only U+0020 as a space; this check also drops the others before it
  // reads the words. (F3: no padding a name with no-break spaces either.)
  const UNUSUAL = [' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', '　', '⠀', 'ㅤ', 'ᅟ', 'ᅠ', 'ﾠ'];
  it('refuses a name with any space but the ordinary one, or a blank-looking letter, with a plain message (F1)', () => {
    for (const c of UNUSUAL) {
      const code = `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
      expect(hasUnusualSpace(`Acme${c}Pay`), code).toBe(true);
      expect(normaliseAppName(`Acme${c}Pay`), code).toEqual({ ok: false, problem: expect.any(String) });
      expect(testAppWordIn(`Acme Sandb${c}ox`), code).not.toBeNull();
      expect(testAppWordIn(`Acme Tes${c}t app`), code).not.toBeNull();
      expect(testAppWordIn(`Acme Test a${c}pp`), code).not.toBeNull();
      expect(testAppWordIn(`Acme Tes${c}tnet`), code).not.toBeNull();
      expect(normalisePartnerAppName(`Acme Sandb${c}ox`).ok, code).toBe(false);
    }
    // The ones that are separators reach the name rule's own message; the Hangul fillers were already refused as
    // invisible characters (the display-safe rule).
    expect(normaliseAppName('Acme Pay')).toEqual({ ok: false, problem: APP_NAME_SPACE_PROBLEM });
    expect(normaliseAppName('Acme⠀Pay')).toEqual({ ok: false, problem: APP_NAME_SPACE_PROBLEM });
    expect(appNameProblem('Acme Pay')).toBe(APP_NAME_SPACE_PROBLEM);
    expect(APP_NAME_SPACE_PROBLEM).toBe('The name can only use ordinary spaces between words (not a no-break, thin, wide or other special space). Retype the spaces and save again.');
    // Leading and trailing ones are trimmed away as before.
    expect(normaliseAppName(' Acme Pay　')).toEqual({ ok: true, name: 'Acme Pay' });
  });

  it('still saves ordinary names: ordinary spaces, accents, CJK, emoji; the brand rule as before', () => {
    for (const name of ['Acme Pay', 'Café Crème', 'Zürich Wallet', '東京ウォレット', '서울 지갑', 'Acme 🚀', 'Coffee Club 2', 'Ação Pagamentos']) {
      expect(hasUnusualSpace(name), name).toBe(false);
      expect(normalisePartnerAppName(name), name).toEqual({ ok: true, name });
    }
    expect(brandNameIn('Jour near')).not.toBeNull();
    expect(appNameProblem('Jour near')).toContain('"Journear"');
    expect(appNameProblem('Jour near')).toBe(APP_NAME_SPACE_PROBLEM);
  });

  it('reads × ✕ ✖ ⨯ ╳ as "x" and † as "t", in this check only (F2)', () => {
    for (const x of ['×', '✕', '✖', '⨯', '╳']) expect(testAppWordIn(`Sandbo${x}`), x).not.toBeNull();
    expect(testAppWordIn('Tes† app')).not.toBeNull();
    expect(testAppWordIn('Tes† App')).not.toBeNull();
    expect(nameSkeleton('Sandbo×')).toBe(nameSkeleton('Sandbo×'.normalize('NFKC')));
    expect(testAppWordIn('3×4 Games')).toBeNull();
  });
});
