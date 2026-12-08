// D967 (extended 2026-12-04) and D970 (the Tech Lead, 2026-12-07): the requesting app's own name in Journear's windows.
// A name a window doesn't show is `''` (`shownAppName`), then worded by where it stands: "Unnamed app" in a heading and
// in the "From …" and "… at {website}" lines, "This app" / "this app" in a sentence. The windows' own tests hold each
// screen (login-page, email-login, callback-follow, approve-page, export-page, share-page, render-*).
import { describe, expect, it } from 'vitest';
import { APP_AT_START, APP_IN_LINE, HOME_UNNAMED_APP, appAtStart, appInLine, appTitle, homeAppName, shownAppName, windowAppName } from '../../src/auth/app-name.ts';

const HIDDEN = ['Pay 0x9f1e4b7a0c3d5e6f8a1b2c3d4e5f6a7b8c9d0e1f', '9f1e 4b7a 0c3d 5e6f 8a1b 2c3d 4e5f 6a7b 8c9d 0e1f', 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ', '', '   ', 'a‮b', 'x'.repeat(201), 7, null, undefined];

describe('the requesting app’s name in the windows (app-name.ts)', () => {
  it('a name a window doesn’t show is empty, then “Unnamed app”, “This app” or “this app” by where it stands', () => {
    expect([HOME_UNNAMED_APP, APP_AT_START, APP_IN_LINE]).toEqual(['Unnamed app', 'This app', 'this app']);
    for (const v of HIDDEN) {
      const shown = shownAppName(v);
      expect(shown, String(v)).toBe('');
      expect([appTitle(shown), appAtStart(shown), appInLine(shown)]).toEqual(['Unnamed app', 'This app', 'this app']);
      expect(windowAppName(v)).toBe('Unnamed app');
    }
  });

  it('a name it shows is the same in every place, trimmed, never cut short (Passport Home cuts at 60)', () => {
    const long = 'The Very Long But Ordinary Name Of A Wallet App For Testing Purposes';
    for (const name of ['Acme Swap', ' Acme Swap ', long, 'Unnamed app']) {
      const shown = shownAppName(name);
      expect(shown).toBe(name.trim());
      expect([appTitle(shown), appAtStart(shown), appInLine(shown), windowAppName(name)]).toEqual([shown, shown, shown, shown]);
    }
    expect(homeAppName(long)).toMatch(/…$/u);
  });

  it('a stored name with the test-app badge’s words is not shown (after the security review of PR 232): “Unnamed app”, as the API refuses it now', () => {
    for (const name of ['Coffee Club (Test app: test money only)', 'Acme Sandbox', 'Acme Ｔｅｓｔ ａｐｐ', 'Sandb0x', 'Acme Testnet', 'Acme Test Money', 'Acme Sandbox™', 'Acme Sandbox2.0', 'Acme 🆂🅰🅽🅳🅱🅾🆇', 'AcmeSandbox', 'Sandboxᵉᵈ', 'Sandbox3d', 'Acme Sandb\u200aox', 'Acme\u00a0Pay', 'Acme\u2800Pay']) {
      expect(shownAppName(name), name).toBe('');
      expect(windowAppName(name), name).toBe('Unnamed app');
      expect(homeAppName(name), name).toBe('Unnamed app');
    }
    // Whole words only: these are shown.
    for (const name of ['Contest Hub', 'Latest News', 'Acme Test', 'Testing Ground', 'Sandboxed Games']) expect(shownAppName(name), name).toBe(name);
  });
});
