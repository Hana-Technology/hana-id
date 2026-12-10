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

  // ---- D997: a line's copy control ----
  describe('D997: a card line’s copy control', () => {
    const WHOLE = '0x36231A2b3C4d5E6f708192A3b4C5d6E7f809fE72';
    const lineOf = (over: Record<string, unknown> = {}) => ({
      chain: 'evm',
      name: 'Ethereum-style',
      short: '0x3623…fE72',
      mark: 'Copy',
      spoken: 'Ethereum-style address starting 0x3623, ending fE72',
      copy: { text: WHOLE, label: 'Copy your Ethereum-style address', copiedSpoken: 'Ethereum-style address copied', onCopied: vi.fn() },
      ...over,
    });
    const plain = { chain: 'near', name: 'NEAR', short: '3f2a…9c01', mark: 'Still loading', spoken: 'NEAR address starting 3f2a, ending 9c01, still loading' };
    const card = (lines: unknown[]) => ({ state: 'loading', heading: 'Loading your wallet…', lines }) as never;
    /** A click the browser made (a real tap or key press): happy-dom's events are untrusted unless told otherwise. */
    const trustedClick = (el: Element, at: { x: number; y: number } = { x: 0, y: 0 }): void => {
      const ev = new MouseEvent('click', { bubbles: true, clientX: at.x, clientY: at.y });
      Object.defineProperty(ev, 'isTrusted', { value: true });
      el.dispatchEvent(ev);
    };
    /** Where each line is on screen now (happy-dom lays nothing out): three 16 px rows under a 16 px heading. */
    const TOPS: Record<string, number> = { stellar: 20, evm: 36, near: 52 };
    const layOut = (tops: Record<string, number> = TOPS) =>
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const top = this.classList.contains('jp-card-line') ? tops[this.dataset.chain ?? ''] : undefined;
        const [left, width, height] = top === undefined ? [0, 0, 0] : [14, 292, 16];
        return { left, top: top ?? 0, width, height, right: left + width, bottom: (top ?? 0) + height, x: left, y: top ?? 0, toJSON: () => ({}) };
      });
    const zoneOf = () => document.querySelector<HTMLElement>('.jp-card-copy-zone')!;
    /** `document.execCommand('copy')` stood in: records what was selected in the document at that moment. */
    const execCopy = (answer: boolean | Error) => {
      const seen: { value: string; start: number | null; end: number | null; hidden: string | null; readonly: boolean; left: string; inDoc: boolean }[] = [];
      const exec = vi.fn((command: string) => {
        expect(command).toBe('copy');
        const f = document.querySelector('textarea');
        if (f) seen.push({ value: f.value, start: f.selectionStart, end: f.selectionEnd, hidden: f.getAttribute('aria-hidden'), readonly: f.hasAttribute('readonly'), left: f.style.left, inDoc: f.isConnected });
        if (answer instanceof Error) throw answer;
        return answer;
      });
      (document as unknown as { execCommand: unknown }).execCommand = exec;
      return { exec, seen };
    };
    const clipboard = (write: ((text: string) => Promise<void>) | undefined) => {
      Object.defineProperty(window.navigator, 'clipboard', { value: write ? { writeText: write } : undefined, configurable: true });
    };
    afterEach(() => {
      delete (document as unknown as { execCommand?: unknown }).execCommand;
      clipboard(undefined);
      vi.restoreAllMocks();
    });

    it('each such line has its own real button outside the launcher’s, named for a screen reader and hidden from the eye, and a zone lies over the frame; the line shows the word and the shortened form; the whole address is nowhere in the document', () => {
      const view = domLauncherView(document);
      view.show('Loading your wallet…', null, card([lineOf(), plain]));
      const button = document.querySelector<HTMLButtonElement>('button.jp-launcher')!;
      const hits = [...document.querySelectorAll<HTMLButtonElement>('button.jp-card-copy')];
      expect(hits.map((h) => h.dataset.chain)).toEqual(['evm']);
      const hit = hits[0]!;
      expect(button.contains(hit)).toBe(false);
      expect(hit.parentElement).toBe(document.body);
      expect(hit.type).toBe('button');
      expect(hit.getAttribute('aria-label')).toBe('Copy your Ethereum-style address');
      expect(hit.textContent).toBe('');
      // Visually hidden, still reachable by the keyboard and a screen reader.
      expect([hit.style.position, hit.style.width, hit.style.height, hit.style.overflow]).toEqual(['absolute', '1px', '1px', 'hidden']);
      expect(hit.tabIndex).toBe(0);
      expect(hit.getAttribute('aria-hidden')).toBeNull();
      const zone = zoneOf();
      expect(zone.parentElement).toBe(document.body);
      expect(button.contains(zone)).toBe(false);
      expect([zone.style.position, zone.style.inset, zone.getAttribute('aria-hidden')]).toEqual(['fixed', '0', 'true']);
      expect(zone.textContent).toBe('');
      // The line: the word in place of "· Still loading", underlined; the other line as before.
      const rows = [...button.querySelectorAll<HTMLElement>('.jp-card-line')];
      expect(rows[0]!.querySelector('[aria-hidden="true"]')!.textContent).toBe('Ethereum-style0x3623…fE72Copy');
      expect(rows[0]!.querySelector<HTMLElement>('.jp-card-copy-word')!.style.textDecoration).toBe('underline');
      expect(rows[1]!.querySelector('[aria-hidden="true"]')!.textContent).toBe('NEAR3f2a…9c01· Still loading');
      expect(rows[1]!.querySelector('.jp-card-copy-word')).toBeNull();
      // Never drawn, never in an attribute.
      expect(document.documentElement.outerHTML).not.toContain(WHOLE);
      expect(document.documentElement.outerHTML.toLowerCase()).not.toContain(WHOLE.toLowerCase().slice(8, 30));
      // The launcher's own button still refuses a copy, a selection and a menu.
      for (const type of ['copy', 'cut', 'contextmenu', 'selectstart', 'dragstart']) {
        const ev = new Event(type, { bubbles: true, cancelable: true });
        rows[0]!.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
      }
      // While its own button has the focus, the line is outlined (the button itself is not seen).
      hit.focus();
      expect(rows[0]!.style.outline).not.toBe('');
      hit.blur();
      expect(rows[0]!.style.outline).toBe('');
    });

    it('a trusted press of the line’s own button copies: the whole address, selected in an off-screen field that is gone at once; then the line’s owner is told and a screen reader hears it', () => {
      const { exec, seen } = execCopy(true);
      const write = vi.fn(() => Promise.resolve());
      clipboard(write);
      const view = domLauncherView(document);
      const line = lineOf();
      view.show('Loading your wallet…', null, card([line]));
      const hit = document.querySelector<HTMLButtonElement>('button.jp-card-copy')!;
      // A click made by script (the page cannot reach into the frame, and a script in it is not a tap): nothing.
      hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      hit.click();
      expect(exec).not.toHaveBeenCalled();
      expect(line.copy.onCopied).not.toHaveBeenCalled();
      trustedClick(hit);
      expect(exec).toHaveBeenCalledTimes(1);
      expect(seen).toEqual([{ value: WHOLE, start: 0, end: WHOLE.length, hidden: 'true', readonly: true, left: '-9999px', inDoc: true }]);
      expect(document.querySelector('textarea')).toBeNull();
      expect(document.documentElement.outerHTML).not.toContain(WHOLE);
      expect(line.copy.onCopied).toHaveBeenCalledTimes(1);
      expect(document.querySelector('.jp-card-live')!.textContent).toBe('Ethereum-style address copied');
      // `execCommand` did it: the async clipboard is not asked too.
      expect(write).not.toHaveBeenCalled();
      // A second copy of the same line is said again.
      const node = document.querySelector('.jp-card-live')!.firstChild;
      trustedClick(hit);
      expect(line.copy.onCopied).toHaveBeenCalledTimes(2);
      expect(document.querySelector('.jp-card-live')!.textContent).toBe('Ethereum-style address copied');
      expect(document.querySelector('.jp-card-live')!.firstChild).not.toBe(node);
    });

    it('a trusted tap on a line copies THAT line’s address, found from where the lines are at that moment; a tap anywhere else, on a line without the copy, or made by script copies nothing', () => {
      const { seen } = execCopy(true);
      const spy = layOut();
      const view = domLauncherView(document);
      const a = lineOf({ chain: 'stellar', copy: { text: 'GWHOLESTELLAR', label: 'Copy your Stellar address', copiedSpoken: 'Stellar address copied', onCopied: vi.fn() } });
      const b = lineOf();
      view.show('Loading your wallet…', null, card([a, b, plain]));
      const zone = zoneOf();
      const copied = () => seen.map((x) => x.value);
      // By script: nothing.
      zone.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 100, clientY: 40 }));
      expect(copied()).toEqual([]);
      // The heading (y 4 to 20), the edge left of the lines, the line without a copy (NEAR), below the card: nothing.
      for (const at of [{ x: 100, y: 10 }, { x: 5, y: 40 }, { x: 100, y: 60 }, { x: 100, y: 70 }, { x: 310, y: 40 }]) trustedClick(zone, at);
      expect(copied()).toEqual([]);
      // Each line, anywhere along it, top edge to just above the next one.
      trustedClick(zone, { x: 20, y: 20 });
      trustedClick(zone, { x: 300, y: 35.9 });
      trustedClick(zone, { x: 150, y: 36 });
      expect(copied()).toEqual(['GWHOLESTELLAR', 'GWHOLESTELLAR', WHOLE]);
      expect((a.copy.onCopied as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2);
      expect((b.copy.onCopied as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
      // The lines moved (the frame was resized, a heading wrapped): the same point is now another line, and a tap
      // copies what is under it NOW, never what was there when the card was drawn.
      spy.mockRestore();
      layOut({ stellar: 36, evm: 52, near: 68 });
      trustedClick(zone, { x: 150, y: 40 });
      trustedClick(zone, { x: 150, y: 25 });
      expect(copied().slice(3)).toEqual(['GWHOLESTELLAR']);
      // Nothing laid out at all (the frame hidden): no line is under any point.
      vi.restoreAllMocks();
      (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => true);
      trustedClick(zone, { x: 0, y: 0 });
      trustedClick(zone, { x: 150, y: 40 });
      expect((document as unknown as { execCommand: ReturnType<typeof vi.fn> }).execCommand).not.toHaveBeenCalled();
      // The pointer shows a hand only over a line that copies.
      layOut();
      zone.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 40 }));
      expect(zone.style.cursor).toBe('pointer');
      zone.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 60 }));
      expect(zone.style.cursor).toBe('default');
    });

    it('the zone takes nothing from the launcher: a trusted tap that is on no copying line is the launcher’s own tap (never one made by script), and a tap on a line only copies', () => {
      const { seen } = execCopy(true);
      layOut();
      const view = domLauncherView(document);
      const tapped = vi.fn();
      view.show('Loading your wallet…', tapped, card([lineOf(), plain]));
      const zone = zoneOf();
      zone.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 100, clientY: 10 }));
      expect(tapped).not.toHaveBeenCalled();
      trustedClick(zone, { x: 100, y: 10 });
      trustedClick(zone, { x: 100, y: 60 });
      expect(tapped).toHaveBeenCalledTimes(2);
      expect(seen).toEqual([]);
      zone.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 10 }));
      expect(zone.style.cursor).toBe('pointer');
      trustedClick(zone, { x: 100, y: 40 });
      expect(tapped).toHaveBeenCalledTimes(2);
      expect(seen.map((x) => x.value)).toEqual([WHOLE]);
    });

    it.each([
      ['answers false', false as boolean | Error],
      ['throws', new Error('no') as boolean | Error],
    ])('`execCommand` %s: the async clipboard is tried; told only once the text is there; the field is gone either way', async (_name, answer) => {
      execCopy(answer);
      let settle!: { ok: () => void; no: () => void };
      const write = vi.fn((_text: string) => new Promise<void>((ok, no) => (settle = { ok, no: () => no(new Error('denied')) })));
      clipboard(write);
      const view = domLauncherView(document);
      const line = lineOf();
      view.show('Loading your wallet…', null, card([line]));
      const hit = document.querySelector<HTMLButtonElement>('button.jp-card-copy')!;
      trustedClick(hit);
      expect(document.querySelector('textarea')).toBeNull();
      expect(write).toHaveBeenCalledWith(WHOLE);
      expect(line.copy.onCopied).not.toHaveBeenCalled();
      settle.ok();
      await Promise.resolve();
      await Promise.resolve();
      expect(line.copy.onCopied).toHaveBeenCalledTimes(1);
      // Refused (no permission in a cross-site frame): nothing is said to have been copied.
      trustedClick(hit);
      settle.no();
      await Promise.resolve();
      await Promise.resolve();
      expect(line.copy.onCopied).toHaveBeenCalledTimes(1);
    });

    it('no way to copy at all (no `execCommand`, no clipboard): nothing is claimed, nothing throws', () => {
      const view = domLauncherView(document);
      const line = lineOf();
      view.show('Loading your wallet…', null, card([line]));
      expect(() => trustedClick(document.querySelector<HTMLButtonElement>('button.jp-card-copy')!)).not.toThrow();
      expect(line.copy.onCopied).not.toHaveBeenCalled();
      expect(document.querySelector('textarea')).toBeNull();
      expect(document.querySelector('.jp-card-live')!.textContent).not.toContain('copied');
    });

    it('the control lives exactly as long as its line offers the copy: a redraw without it, a plain label and a hide each take it away', () => {
      execCopy(true);
      const view = domLauncherView(document);
      const count = () => {
        const n = document.querySelectorAll('button.jp-card-copy').length;
        // The zone is there exactly while a control is.
        expect(document.querySelectorAll('.jp-card-copy-zone').length).toBe(n > 0 ? 1 : 0);
        return n;
      };
      const line = lineOf();
      view.show('Loading your wallet…', null, card([line, plain]));
      expect(count()).toBe(1);
      const first = document.querySelector<HTMLButtonElement>('button.jp-card-copy')!;
      // The key's own lines: no control; the one that was there is out of the document.
      view.show('Your wallet is ready', null, { state: 'ready', heading: 'Your wallet is ready', lines: [{ ...plain, mark: null }] } as never);
      expect(count()).toBe(0);
      expect(first.isConnected).toBe(false);
      view.show('Loading your wallet…', null, card([lineOf()]));
      expect(count()).toBe(1);
      view.show('Sign in with Journear Passport', () => {});
      expect(count()).toBe(0);
      view.show('Loading your wallet…', null, card([lineOf()]));
      expect(count()).toBe(1);
      view.hide();
      expect(count()).toBe(0);
      // Three lines, three controls, each over its own line.
      view.show('Loading your wallet…', null, card([lineOf({ chain: 'stellar' }), lineOf(), lineOf({ chain: 'near' })]));
      expect([...document.querySelectorAll<HTMLElement>('button.jp-card-copy')].map((h) => h.dataset.chain)).toEqual(['stellar', 'evm', 'near']);
      expect(count()).toBe(3);
      // A card with lines and none that copies: no zone lies over the launcher.
      view.show('Loading your wallet…', null, card([plain]));
      expect(count()).toBe(0);
    });

    it('after a copy the line is redrawn (“Copied”): pressed from its own button, the new button keeps the keyboard’s place (a tap moves no focus); the heading is not said over the confirmation', () => {
      const { exec } = execCopy(true);
      const due: { fn: () => void; ms: number }[] = [];
      const view = domLauncherView(document, { setTimeout: (fn, ms) => due.push({ fn, ms }), clearTimeout: () => undefined });
      const copied = () => ({ text: WHOLE, label: 'Copy your Ethereum-style address', copiedSpoken: 'Ethereum-style address copied', onCopied: redraw });
      const redraw: ReturnType<typeof vi.fn> = vi.fn(() => view.show('Loading your wallet…', null, card([lineOf({ chain: 'stellar' }), lineOf({ mark: 'Copied', copy: copied() })])));
      view.show('Loading your wallet…', null, card([lineOf({ chain: 'stellar' }), lineOf({ copy: { text: WHOLE, label: 'Copy your Ethereum-style address', copiedSpoken: 'Ethereum-style address copied', onCopied: redraw } })]));
      due.shift()?.fn();
      const live = document.querySelector('.jp-card-live')!;
      expect(live.textContent).toBe('Loading your wallet…');
      const before = document.querySelector<HTMLButtonElement>('button.jp-card-copy[data-chain="evm"]')!;
      before.focus();
      trustedClick(before);
      expect(redraw).toHaveBeenCalledTimes(1);
      const after = document.querySelector<HTMLButtonElement>('button.jp-card-copy[data-chain="evm"]')!;
      expect(after).not.toBe(before);
      expect(before.isConnected).toBe(false);
      expect(document.activeElement).toBe(after);
      expect(document.querySelector('.jp-card-copy-word:last-of-type')).not.toBeNull();
      expect([...document.querySelectorAll('.jp-card-copy-word')].map((w) => w.textContent)).toEqual(['Copy', 'Copied']);
      expect(live.textContent).toBe('Ethereum-style address copied');
      // A tap on the line (not the button) copies too and moves no focus.
      (document.activeElement as HTMLElement).blur();
      layOut();
      trustedClick(zoneOf(), { x: 100, y: 40 });
      expect(exec).toHaveBeenCalledTimes(2);
      expect(redraw).toHaveBeenCalledTimes(2);
      expect(document.activeElement).toBe(document.body);
      // A later redraw under the same heading (the word going back to "Copy") moves no focus and says nothing more.
      (document.activeElement as HTMLElement).blur();
      view.show('Loading your wallet…', null, card([lineOf({ chain: 'stellar' }), lineOf()]));
      expect(document.activeElement).toBe(document.body);
      expect(live.textContent).toBe('Ethereum-style address copied');
      // A new heading is said.
      view.show('This is taking longer than usual.', null, { state: 'loading', heading: 'This is taking longer than usual.', lines: [lineOf()] } as never);
      expect(live.textContent).toBe('This is taking longer than usual.');
    });
  });

  it('a flash (no action) is disabled', () => {
    const view = domLauncherView(document);
    view.show('Signed by Hana under Swaps', null);
    expect(document.querySelector('button')!.disabled).toBe(true);
  });
});
