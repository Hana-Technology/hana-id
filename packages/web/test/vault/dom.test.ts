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

  it('D990: a card draws its heading, each chain’s plain name and shortened address, and a screen-reader line; the text is never copied, selected or dragged', () => {
    const view = domLauncherView(document);
    const lines = [
      { chain: 'stellar', name: 'Stellar', short: 'GABC…WXYZ', mark: 'Still loading', spoken: 'Stellar address starting GABC, ending WXYZ, still loading' },
      { chain: 'evm', name: 'Ethereum-style', short: '0x3623…fE72', mark: 'Still loading', spoken: 'Ethereum-style address starting 0x3623, ending fE72, still loading' },
      { chain: 'near', name: 'NEAR', short: '3f2a…9c01', mark: 'Still loading', spoken: 'NEAR address starting 3f2a, ending 9c01, still loading' },
    ];
    view.show('Loading your wallet…', null, { state: 'loading', heading: 'Loading your wallet…', lines });
    const button = document.querySelector('button')!;
    expect(button.dataset.card).toBe('loading');
    const rows = [...button.querySelectorAll<HTMLElement>('.jp-card-line')];
    expect(rows.map((r) => r.dataset.chain)).toEqual(['stellar', 'evm', 'near']);
    expect(rows[1]!.querySelector('[aria-hidden="true"]')!.textContent).toBe('Ethereum-style0x3623…fE72· Still loading');
    expect(rows[1]!.textContent).toContain('Ethereum-style address starting 0x3623, ending fE72, still loading');
    expect(button.style.userSelect).toBe('none');
    for (const type of ['copy', 'cut', 'contextmenu', 'selectstart', 'dragstart']) {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      rows[0]!.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    }
    // Back to a plain label: the card's children are gone.
    view.show('Sign in with Journear Passport', () => {});
    expect(button.textContent).toBe('Sign in with Journear Passport');
    expect(button.dataset.card).toBeUndefined();
  });

  it('D990: the stopped card draws its heading and button only (the frame is 72 px high)', () => {
    const view = domLauncherView(document);
    view.show('Sign-in stopped', () => {}, { state: 'stopped', heading: 'Sign-in stopped', button: 'Sign in again' });
    const button = document.querySelector('button')!;
    expect(button.textContent).toBe('Sign-in stoppedSign in again');
    expect(button.disabled).toBe(false);
  });

  it('D990: a screen reader hears the card’s heading once per change, from a polite status outside the button; never a line', () => {
    const due: { fn: () => void; ms: number }[] = [];
    const view = domLauncherView(document, { setTimeout: (fn, ms) => due.push({ fn, ms }), clearTimeout: () => undefined });
    const line = { chain: 'evm', name: 'Ethereum-style', short: '0x3623…fE72', mark: 'Still loading', spoken: 'Ethereum-style address starting 0x3623, ending fE72, still loading' };
    view.show('Loading your wallet…', null, { state: 'loading', heading: 'Loading your wallet…' });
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
    expect(live.textContent).toBe('Loading your wallet…');
    const node = live.firstChild;
    // Lines arriving under the same heading change nothing it says (the same text node: nothing re-announced).
    view.show('Loading your wallet…', null, { state: 'loading', heading: 'Loading your wallet…', lines: [line] });
    expect(live.textContent).toBe('Loading your wallet…');
    expect(live.firstChild).toBe(node);
    expect(live.textContent).not.toContain('0x3623');
    // Already showing: a change is said at once.
    view.show('Your wallet is ready', null, { state: 'ready', heading: 'Your wallet is ready', lines: [{ ...line, mark: null }] });
    expect(live.textContent).toBe('Your wallet is ready');
    expect(due).toEqual([]);
    // A plain label (an approval's) is not the card's to announce; hidden says nothing.
    view.show('Review in Journear Passport', () => {});
    expect(live.textContent).toBe('');
    view.show('Sign-in didn’t finish. Tap to try again.', () => {}, { state: 'failed', heading: 'Sign-in didn’t finish. Tap to try again.' });
    expect(live.textContent).toBe('Sign-in didn’t finish. Tap to try again.');
    view.hide();
    expect(live.textContent).toBe('');
    // A failure drawn from hidden (before the window said it left) waits too; a hide before then says nothing.
    view.show('Try signing in again', () => {}, { state: 'failed', heading: 'Sign-in didn’t finish. Tap to try again.' });
    expect(live.textContent).toBe('');
    expect(due).toHaveLength(1);
    due.shift()!.fn();
    expect(live.textContent).toBe('Sign-in didn’t finish. Tap to try again.');
  });

  it('D990: three lines fit the 72 px frame: 4 px padding, 16 px heading, three 15 px rows, no gap', () => {
    const view = domLauncherView(document);
    const l = (chain: string) => ({ chain, name: chain, short: 'ab…cd', mark: 'Still loading', spoken: chain });
    view.show('Loading your wallet…', null, { state: 'loading', heading: 'Loading your wallet…', lines: [l('stellar'), l('evm'), l('near')] });
    const button = document.querySelector('button')!;
    expect(button.style.boxSizing).toBe('border-box');
    expect(button.style.padding).toBe('4px 14px');
    const box = button.firstElementChild as HTMLElement;
    expect(box.style.gap).toBe('0px');
    const heading = box.firstElementChild as HTMLElement;
    expect(heading.style.lineHeight).toBe('16px');
    const rowHeights = [...box.querySelectorAll<HTMLElement>('.jp-card-line [aria-hidden="true"] > span')].map((e) => e.style.lineHeight);
    expect(new Set(rowHeights)).toEqual(new Set(['15px']));
    expect(4 + 16 + 3 * 15 + 4).toBeLessThanOrEqual(72);
  });

  it('a flash (no action) is disabled', () => {
    const view = domLauncherView(document);
    view.show('Signed by Hana under Swaps', null);
    expect(document.querySelector('button')!.disabled).toBe(true);
  });
});
