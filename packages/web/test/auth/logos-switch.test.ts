// @vitest-environment happy-dom
// The switch for the coin and network logos (`HanaEnv.logos`, the manifest's `approvalWindow.logos`): off, every window
// they touched is byte for byte the one before them, words included; on, byte for byte the one built with them
// (logos-golden.ts says where each golden came from).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { onGoldenDevice } from './golden-device.ts';
import { logosWindows } from './logos-golden.ts';

const PATH = fileURLToPath(import.meta.url).replace(/logos-switch\.test\.ts$/u, 'logos-golden.json');

describe('the logos switch, against the windows before it', () => {
  onGoldenDevice();
  const GOLDEN = JSON.parse(readFileSync(PATH, 'utf8')) as Record<'off' | 'on', Record<string, string>>;
  /** Words only the logos brought. */
  const NEW_WORDS = /On Journear’s list|Bridged |Wrapped |by a bridge|in token form|All trademarks/u;

  it('off: every window as before the logos, byte for byte; no logo, no tile outside the request window, none of the new words', async () => {
    const now = await logosWindows();
    expect(Object.keys(now)).toEqual(Object.keys(GOLDEN.off));
    for (const [name, html] of Object.entries(now)) {
      expect(html, name).toBe(GOLDEN.off[name]);
      expect(html, name).not.toMatch(/data:image|tok-mark|net-mark|net-plate|data-tile|data-letter/u);
      expect(html, name).not.toMatch(NEW_WORDS);
    }
  });

  it('on: every window as built with the logos, byte for byte', async () => {
    const now = await logosWindows({ logos: true });
    expect(Object.keys(now)).toEqual(Object.keys(GOLDEN.on));
    for (const [name, html] of Object.entries(now)) expect(html, name).toBe(GOLDEN.on[name]);
    // Each window drawn is one the switch changes: the golden file proves something for every one of them.
    expect(Object.keys(now).filter((k) => GOLDEN.on[k] === GOLDEN.off[k])).toEqual([]);
  });
});
