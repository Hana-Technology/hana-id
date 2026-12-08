// The test-app badge's words (proposed after the security review of PR 232, awaiting the Tech Lead): an app's name may
// not hold "Sandbox", "test app", "testnet", "test money" or "test network", in any case, width, look-alike spelling or
// with its letters split, so a live app can't put the badge or what it says beside its own name. Whole words only:
// "Contest Hub" and "Latest News" pass, and "test" or "testing" alone pass.
import { describe, expect, it } from 'vitest';
import { appNameProblem, normalisePartnerAppName } from '../src/names.ts';
import { TEST_APP_RESERVED_PAIRS, TEST_APP_RESERVED_WORDS, testAppWordIn, testAppWordProblem } from '../src/test-app-words.ts';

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

describe('the test-app badge’s words in app names (after the security review of PR 232, proposed)', () => {
  it('the list', () => {
    expect(TEST_APP_RESERVED_WORDS).toEqual(['sandbox', 'sandboxes', 'testnet', 'testnets', 'testapp', 'testapps', 'testmoney']);
    expect(TEST_APP_RESERVED_PAIRS).toEqual([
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
});
