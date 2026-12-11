// @vitest-environment happy-dom
// The vault page in a DOM: it refuses to run top-level or without its inlined config, reads the config only from the
// non-executable JSON element, and renders launcher labels as text.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootVault } from '../../src/vault/boot.ts';
import { readInlinedConfig } from '../../src/vault/config.ts';
import { LIVE_FIRST_DELAY_MS, domLauncherView } from '../../src/vault/launcher.ts';
import { dom } from '../../src/auth/dom.ts';
import { renderConsent } from '../../src/auth/render-consent.ts';
import { ENV, makeConfig } from './harness.ts';

function setConfig(text: string, type = 'application/json', tag = 'script'): void {
  const el = document.createElement(tag);
  el.id = 'hana-config';
  if (tag === 'script') el.setAttribute('type', type);
  el.textContent = text;
  document.head.append(el);
}

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
});

/** A framed window: the real document, a parent that is another window. */
const framed = (parent: unknown = {}) =>
  ({
    parent,
    document,
    location: { ancestorOrigins: undefined },
    addEventListener: vi.fn(),
    open: vi.fn(),
    indexedDB: undefined,
    navigator: {},
  }) as unknown as Window;

describe('boot', () => {
  it('does nothing when the page is top-level', () => {
    setConfig(JSON.stringify(makeConfig()));
    expect(window.parent).toBe(window);
    expect(bootVault(window, ENV)).toBeNull();
  });

  it('does nothing without the config, or with a malformed one', () => {
    const w = framed();
    expect(bootVault(w, ENV)).toBeNull();
    setConfig('{not json');
    expect(bootVault(w, ENV)).toBeNull();
    document.head.replaceChildren();
    setConfig(JSON.stringify({ ...makeConfig(), signer: 'evil.testnet' }));
    expect(bootVault(w, ENV)).toBeNull();
    expect(w.addEventListener).not.toHaveBeenCalled();
  });

  it('starts with a valid config and listens for the hello', () => {
    setConfig(JSON.stringify(makeConfig()));
    const w = framed();
    expect(bootVault(w, ENV)).not.toBeNull();
    expect(w.addEventListener).toHaveBeenCalledWith('message', expect.any(Function));
  });
});

describe('readInlinedConfig', () => {
  it('reads only a <script type="application/json" id="hana-config">', () => {
    setConfig(JSON.stringify(makeConfig()), 'text/javascript');
    expect(readInlinedConfig(document)).toBeNull();
    document.head.replaceChildren();
    setConfig(JSON.stringify(makeConfig()), 'application/json', 'div');
    expect(readInlinedConfig(document)).toBeNull();
    document.head.replaceChildren();
    setConfig(JSON.stringify(makeConfig()));
    expect(readInlinedConfig(document)).toEqual(makeConfig());
  });

  it('reads JSON escaped for HTML (the API escapes <, >, &, U+2028, U+2029)', () => {
    const name = '</script><base href=//x>&';
    const escaped = JSON.stringify(makeConfig({ appName: name })).replace(new RegExp('[<>&\\u2028\\u2029]', 'gu'), (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    setConfig(escaped);
    expect(readInlinedConfig(document)?.appName).toBe(name);
  });

  it.each([
    ['a line separator', '\u2028'],
    ['a right-to-left override', '\u202e'],
    ['a zero-width space', '\u200b'],
    ['a soft hyphen', '\u00ad'],
    ['a Hangul filler', '\u3164'],
    ['a tag character', '\u{e0041}'],
    ['a newline', '\n'],
  ])('refuses an app name with %s (AUTH-2)', (_, c) => {
    setConfig(JSON.stringify(makeConfig({ appName: `Partner${c}App` })));
    expect(readInlinedConfig(document)).toBeNull();
  });
});

describe('the launcher button', () => {
  it('renders the label as text, and ignores untrusted clicks', () => {
    const view = domLauncherView(document);
    const onClick = vi.fn();
    view.show('<img src=x onerror=alert(1)>', onClick);
    const button = document.querySelector('button')!;
    expect(button.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(button.querySelector('img')).toBeNull();
    expect(button.style.display).toBe('block');
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onClick).not.toHaveBeenCalled();
    view.hide();
    expect(button.style.display).toBe('none');
  });

  it('the consent screen renders the partner-set policy label as text, never markup', () => {
    const label = '<img src=x onerror=alert(1)>';
    const policy = { v: 1, label, maxConsentMs: 3_600_000, limits: { perDayCount: 1 } };
    const el = renderConsent(dom(document), { policy: policy as never, appName: 'Partner', parentOrigin: 'https://partner.test', expiresAtMs: 1, nowMs: 0 });
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain(label);
  });

  // Quiet sign-in piece 3 (D1009): a card is a heading and at most a button's words. The tests of the address lines
  // (D990 step 1b: the rows, their spoken forms, three rows in 72 px) and of the copy control (D997: the zone, the
  // hidden buttons, `copyText`, "Copied") were deleted with that code.
  it('D1009: a card draws its heading only (no line, no chain name, no copy control), and nothing of it is copied, selected or dragged', () => {
    const view = domLauncherView(document);
    for (const [state, text] of [
      ['loading', 'Loading your wallet…'],
      ['almost-ready', 'Almost ready…'],
      ['slow', 'Taking a bit longer…'],
    ] as const) {
      view.show(text, null, { state, heading: text });
      const button = document.querySelector<HTMLButtonElement>('button.jp-launcher')!;
      expect(button.dataset.card).toBe(state);
      expect(button.textContent).toBe(text);
      expect(button.disabled).toBe(true);
      // One box with one child, the heading: nothing else is drawn.
      expect(button.children).toHaveLength(1);
      expect(button.firstElementChild!.children).toHaveLength(1);
      expect(button.style.userSelect).toBe('none');
      for (const type of ['copy', 'cut', 'contextmenu', 'selectstart', 'dragstart']) {
        const ev = new Event(type, { bubbles: true, cancelable: true });
        button.firstElementChild!.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
      }
    }
    // The document holds the launcher's button and its live status, and no other control (no copy zone, no copy button).
    expect(document.querySelectorAll('button')).toHaveLength(1);
    expect(document.querySelector('.jp-card-copy-zone, .jp-card-copy, .jp-card-line, textarea')).toBeNull();
    expect([...document.body.children].map((e) => e.className)).toEqual(['jp-launcher', 'jp-card-live']);
    // Back to a plain label: the card's children are gone.
    const button = document.querySelector('button')!;
    view.show('Sign in with Journear Passport', () => {});
    expect(button.textContent).toBe('Sign in with Journear Passport');
    expect(button.dataset.card).toBeUndefined();
  });

  it('D1009: a field that is not a card’s (a line smuggled in by a caller) is never drawn', () => {
    const view = domLauncherView(document);
    const smuggled = { state: 'loading', heading: 'Loading your wallet…', lines: [{ chain: 'evm', name: 'Ethereum-style', short: '0x3623…fE72', mark: 'Still loading', spoken: 'x', copy: { text: '0x36231A2b3C4d5E6f708192A3b4C5d6E7f809fE72' } }] };
    view.show('Loading your wallet…', null, smuggled as never);
    expect(document.body.textContent).toBe('Loading your wallet…');
    expect(document.body.innerHTML).not.toContain('0x3623');
  });

  it.each([
    ['failed', 'Try signing in again', 'Sign-in didn’t finish.', 'Try again'],
    ['stopped', 'Sign-in stopped', 'Sign-in stopped.', 'Sign in again'],
  ])('D1009: the %s card draws its heading and one button, and fits the 72 px frame unclipped', (state, label, heading, pill) => {
    const view = domLauncherView(document);
    view.show(label, () => {}, { state, heading, button: pill });
    const button = document.querySelector('button')!;
    expect(button.textContent).toBe(`${heading}${pill}`);
    expect(button.disabled).toBe(false);
    expect(button.dataset.card).toBe(state);
    // The heights add up inside the frame: the padding, the heading's line, the gap, the button's line and its padding.
    expect(button.style.boxSizing).toBe('border-box');
    expect(button.style.padding).toBe('6px 14px');
    const box = button.firstElementChild as HTMLElement;
    expect(box.style.gap).toBe('6px');
    const [head, words] = [...box.children] as HTMLElement[];
    expect(box.children).toHaveLength(2);
    const px = (v: string) => Number(v.replace('px', ''));
    const pillPad = px(words!.style.padding.split(' ')[0]!);
    const total = 2 * 6 + px(head!.style.lineHeight) + px(box.style.gap) + px(words!.style.lineHeight) + 2 * pillPad;
    expect(total).toBe(60);
    expect(total).toBeLessThanOrEqual(72);
    // One line each: the widest words at their font size stay well inside 320 − 2 × 14 px (0.62 em per character is generous for a UI sans).
    expect(heading.length * 15 * 0.62).toBeLessThan(320 - 28);
    expect(pill.length * 13 * 0.62 + 28).toBeLessThan(320 - 28);
  });

  it('passkey piece 6-5b: the removed card draws its heading, its note and one button, fits the 72 px frame unclipped, and a screen reader hears both sentences', () => {
    const due: (() => void)[] = [];
    const view = domLauncherView(document, { setTimeout: (fn) => due.push(fn), clearTimeout: () => undefined });
    view.show('Sign in again', () => {}, { state: 'removed', heading: 'A sign-in was removed.', note: 'Nothing was moved.', button: 'Sign in again' });
    const button = document.querySelector('button')!;
    expect(button.textContent).toBe('A sign-in was removed.Nothing was moved.Sign in again');
    expect(button.disabled).toBe(false);
    expect(button.dataset.card).toBe('removed');
    expect(button.style.boxSizing).toBe('border-box');
    const box = button.firstElementChild as HTMLElement;
    expect(box.children).toHaveLength(3);
    const [head, note, words] = [...box.children] as HTMLElement[];
    expect(note!.textContent).toBe('Nothing was moved.');
    // The note is text, never markup, and no control of its own.
    expect(note!.children).toHaveLength(0);
    expect(document.querySelectorAll('button')).toHaveLength(1);
    const px = (v: string) => Number(v.replace('px', ''));
    const [padY] = button.style.padding.split(' ');
    const total = 2 * px(padY!) + px(head!.style.lineHeight) + px(note!.style.marginTop) + px(note!.style.lineHeight) + px(note!.style.marginBottom) + px(words!.style.lineHeight) + 2 * px(words!.style.padding.split(' ')[0]!);
    expect(px(box.style.gap || '0px')).toBe(0);
    expect(total).toBe(65);
    expect(total).toBeLessThanOrEqual(72);
    // One line each, as the other cards' words.
    expect('A sign-in was removed.'.length * 15 * 0.62).toBeLessThan(320 - 28);
    expect('Nothing was moved.'.length * 12 * 0.62).toBeLessThan(320 - 28);
    // The note is smaller than the heading, in the card's own text colour (no grey that fails contrast on the ink surface).
    expect(px(note!.style.fontSize)).toBeLessThan(px(head!.style.fontSize));
    for (const fn of due.splice(0)) fn();
    expect(document.querySelector('.jp-card-live')!.textContent).toBe('A sign-in was removed. Nothing was moved.');
    // A card without a note is drawn as before.
    view.show('Try signing in again', () => {}, { state: 'failed', heading: 'Sign-in didn’t finish.', button: 'Try again' });
    expect(button.style.padding).toBe('6px 14px');
    expect((button.firstElementChild as HTMLElement).children).toHaveLength(2);
    expect((button.firstElementChild as HTMLElement).style.gap).toBe('6px');
  });

  it('D990, D1009: a screen reader hears the card’s heading once per change, from a polite status outside the button', () => {
    const due: { fn: () => void; ms: number }[] = [];
    const view = domLauncherView(document, { setTimeout: (fn, ms) => due.push({ fn, ms }), clearTimeout: () => undefined });
    view.show('Almost ready…', null, { state: 'almost-ready', heading: 'Almost ready…' });
    const live = document.querySelector<HTMLElement>('.jp-card-live')!;
    expect(live.getAttribute('role')).toBe('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.closest('button')).toBeNull();
    // Visually hidden.
    expect(live.style.position).toBe('absolute');
    expect(live.style.width).toBe('1px');
    // Shown from hidden: the first words wait LIVE_FIRST_DELAY_MS (the SDK shows the iframe on the same event).
    expect(live.textContent).toBe('');
    expect(due.map((d) => d.ms)).toEqual([LIVE_FIRST_DELAY_MS]);
    due.shift()!.fn();
    expect(live.textContent).toBe('Almost ready…');
    const node = live.firstChild;
    // A redraw under the same heading changes nothing it says (the same text node: nothing re-announced).
    view.show('Almost ready…', null, { state: 'almost-ready', heading: 'Almost ready…' });
    expect(live.textContent).toBe('Almost ready…');
    expect(live.firstChild).toBe(node);
    // Already showing: a change is said at once.
    view.show('Taking a bit longer…', null, { state: 'slow', heading: 'Taking a bit longer…' });
    expect(live.textContent).toBe('Taking a bit longer…');
    expect(due).toEqual([]);
    // A plain label (an approval's) is not the card's to announce; hidden says nothing.
    view.show('Review in Journear Passport', () => {});
    expect(live.textContent).toBe('');
    view.show('Try signing in again', () => {}, { state: 'failed', heading: 'Sign-in didn’t finish.', button: 'Try again' });
    expect(live.textContent).toBe('Sign-in didn’t finish.');
    view.show('Sign-in stopped', () => {}, { state: 'stopped', heading: 'Sign-in stopped.', button: 'Sign in again' });
    expect(live.textContent).toBe('Sign-in stopped.');
    view.hide();
    expect(live.textContent).toBe('');
    // A failure drawn from hidden (a new SDK's page: nothing showed before it) waits too; a hide before then says nothing.
    view.show('Try signing in again', () => {}, { state: 'failed', heading: 'Sign-in didn’t finish.', button: 'Try again' });
    expect(live.textContent).toBe('');
    expect(due).toHaveLength(1);
    due.shift()!.fn();
    expect(live.textContent).toBe('Sign-in didn’t finish.');
    // The old SDK's one line is spoken as any card's heading is.
    view.hide();
    view.show('Loading your wallet…', null, { state: 'loading', heading: 'Loading your wallet…' });
    due.shift()!.fn();
    expect(live.textContent).toBe('Loading your wallet…');
  });

  it('a flash (no action) is disabled', () => {
    const view = domLauncherView(document);
    view.show('Signed by Hana under Swaps', null);
    expect(document.querySelector('button')!.disabled).toBe(true);
  });
});
