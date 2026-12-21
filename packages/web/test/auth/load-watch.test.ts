// D1118: the load watcher (src/auth/load-watch.ts), the one inline script of every auth page, run as the page runs it
// (its exact text, as a function of the page's globals) against a fake window, document and storage; and
// `startPage`, which every entry calls first (with the page's stylesheet as each engine leaves it). The build and policy side (the tag's place, the hash in the meta
// policy) is in pages.test.ts; the header policy in apps/api test/pages-host.test.ts; the real browsers in apps/e2e
// tests/network-change.spec.ts.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOAD_FAILED_ID, LOAD_FRESH_WAIT_MS, LOAD_OFFLINE_WAIT_MS, LOAD_RETRY_KEY, LOAD_WATCH_ATTR, LOAD_RETRY_WAIT_MS, LOAD_WATCH_HASH, LOAD_WATCH_JS, LOAD_STYLE_WAIT_MS, startPage } from '../../src/auth/load-watch.ts';

type Listener = (e: unknown) => void;

/** sessionStorage over a Map, or one that throws on read or on write (storage refused). */
function storage(fail: 'none' | 'read' | 'write' = 'none'): Storage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => {
      if (fail === 'read') throw new DOMException('denied', 'SecurityError');
      return map.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (fail === 'write') throw new DOMException('quota', 'QuotaExceededError');
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      if (fail === 'read') throw new DOMException('denied', 'SecurityError');
      map.delete(k);
    },
    clear: () => map.clear(),
  };
}

/** One page load: the watcher's text run against fake globals, and the page's elements. */
function load(opts: { path?: string; store?: Storage & { map: Map<string, string> }; online?: boolean; lineInDom?: boolean; style?: StyleState; own?: OwnTag[]; images?: boolean } = {}) {
  const store = opts.store ?? storage();
  const win: Record<string, unknown> & { listeners: { type: string; fn: Listener; capture: unknown }[] } = {
    listeners: [],
    location: { pathname: opts.path ?? '/login/callback', origin: ORIGIN, href: `${ORIGIN}${opts.path ?? '/login/callback'}`, reload: vi.fn() },
    sessionStorage: store,
    addEventListener(type: string, fn: Listener, capture?: unknown) {
      win.listeners.push({ type, fn, capture });
    },
  };
  /** An element the watcher makes (document.createElement): what it sets, and its click listeners. */
  type Made = { nodeName: string; type?: string; className?: string; textContent?: string; listeners: Listener[]; click: () => void; addEventListener: (type: string, fn: Listener) => void };
  const made = (tag: string): Made => {
    const m: Made = {
      nodeName: tag.toUpperCase(),
      listeners: [],
      addEventListener: (type: string, fn: Listener) => {
        if (type === 'click') m.listeners.push(fn);
      },
      click: () => m.listeners.forEach((f) => f({})),
    };
    return m;
  };
  // The line's place as pageHtml writes it: empty and hidden; the watcher fills it.
  const children: Made[] = [];
  const line = {
    id: LOAD_FAILED_ID,
    hidden: true,
    children,
    get firstChild() {
      return children[0] ?? null;
    },
    appendChild: (c: Made) => {
      children.push(c);
      return c;
    },
  };
  let lineInDom = opts.lineInDom ?? true;
  const docListeners: { type: string; fn: Listener }[] = [];
  // The build's stylesheet link, its sheet as each engine leaves it, and its own listeners (`startPage`'s).
  let style: StyleState = opts.style ?? 'loaded';
  const linkListeners: { type: string; fn: Listener }[] = [];
  const queries: string[] = [];
  const link = {
    ...STYLESHEET,
    get sheet() {
      if (style === 'unreadable') return { get cssRules(): never { throw new DOMException('not allowed', 'SecurityError'); } };
      if (style === 'empty') return { cssRules: { length: 0 } };
      return style === 'loaded' ? { cssRules: { length: 12 } } : null;
    },
    addEventListener: (type: string, fn: Listener) => linkListeners.push({ type, fn }),
    removeEventListener: (type: string, fn: Listener) => {
      const i = linkListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) linkListeners.splice(i, 1);
    },
    /** As the browser dispatches it: the window's capture listeners first (an `error`; a `load` stops at the document), then the link's. */
    dispatchEvent: (ev: { type: string }) => {
      if (ev.type !== 'load') for (const l of win.listeners.filter((x) => x.type === ev.type)) l.fn({ type: ev.type, target: link });
      for (const l of linkListeners.filter((x) => x.type === ev.type)) l.fn({ type: ev.type, target: link });
      return true;
    },
  };
  const doc = {
    getElementById: (id: string) => (id === LOAD_FAILED_ID && lineInDom ? line : null),
    addEventListener: (type: string, fn: Listener) => docListeners.push({ type, fn }),
    querySelector: (sel: string) => {
      queries.push(sel);
      return style === 'missing' ? null : link;
    },
    createElement: (tag: string) => made(tag),
  };
  /** The line's button, once the watcher made it. */
  const button = {
    click: () => {
      const b = children.find((c) => c.nodeName === 'BUTTON');
      if (!b) throw new Error('no button yet');
      b.click();
    },
  };
  // The page's own tags (the build's `data-hana` ones), as `querySelectorAll` gives them; and the images the watcher makes.
  const selectAll: string[] = [];
  if (opts.own) (doc as Record<string, unknown>).querySelectorAll = (sel: string) => (selectAll.push(sel), opts.own);
  const images: FakeImage[] = [];
  if (opts.images ?? opts.own !== undefined)
    win.Image = function FakeImageCtor(this: FakeImage) {
      this.src = '';
      this.onload = null;
      this.onerror = null;
      images.push(this);
    };
  win.document = doc;
  const nav = { onLine: opts.online ?? true };
  // The page's globals, as the browser gives them to an inline classic script.
  new Function('window', 'document', 'navigator', 'setTimeout', 'clearTimeout', LOAD_WATCH_JS)(win, doc, nav, globalThis.setTimeout, globalThis.clearTimeout);
  const reload = (win.location as { reload: ReturnType<typeof vi.fn> }).reload;
  /** A load `error` on this element, as the browser dispatches it (capture listeners on the window see it first). */
  const fail = (target: Record<string, unknown>) => {
    for (const l of win.listeners.filter((x) => x.type === 'error')) l.fn({ type: 'error', target });
  };
  const goOnline = () => {
    nav.onLine = true;
    for (const l of win.listeners.filter((x) => x.type === 'online')) l.fn({ type: 'online' });
  };
  const domReady = () => {
    lineInDom = true;
    for (const l of docListeners.filter((x) => x.type === 'DOMContentLoaded')) l.fn({ type: 'DOMContentLoaded' });
  };
  /** The stylesheet's late `load` (its rules now there) or `error` (no rules), dispatched on the link. */
  const styleLoads = () => {
    style = 'loaded';
    link.dispatchEvent({ type: 'load' });
  };
  const styleFails = () => link.dispatchEvent({ type: 'error' });
  const setStyle = (s: StyleState) => (style = s);
  /** `startPage` on this window: the page's start, counted. */
  const start = () => {
    const fn = vi.fn();
    startPage(win as never, fn);
    return fn;
  };
  return { win, store, reload, line, button, nav, images, selectAll, fail, goOnline, domReady, styleLoads, styleFails, setStyle, start, link, linkListeners, queries, state: () => win.__hanaLoad as { failed: boolean; started: boolean } };
}

/**
 * The build's stylesheet as the module finds it: loaded (its rules readable); or not yet, as a dropped connection leaves
 * it in each engine (WebKit: no sheet; Firefox: an empty one; Chromium: one whose rules can't be read); or no such tag.
 */
type StyleState = 'loaded' | 'none' | 'empty' | 'unreadable' | 'missing';

/** An element as the browser has it: its node name, properties and attributes (the build's carry `data-hana`). */
const el = (props: Record<string, unknown>, attrs: readonly string[] = [LOAD_WATCH_ATTR]) => ({ ...props, hasAttribute: (a: string) => attrs.includes(a) });
/** A fake `Image`: the watcher sets its handlers, then its `src`. */
interface FakeImage {
  src: string;
  onload: (() => void) | null;
  onerror: (() => void) | null;
}

/** The test page's origin. */
const ORIGIN = 'https://auth.example';

/** One of the build's own tags as the browser has it (absolute `src`/`href`), with spies on any attribute write. */
interface OwnTag {
  nodeName: string;
  src?: string;
  href?: string;
  rel?: string;
  integrity: string;
  setAttribute: ReturnType<typeof vi.fn>;
  removeAttribute: ReturnType<typeof vi.fn>;
}

const ownTag = (nodeName: string, url: string, rel?: string): OwnTag => ({
  nodeName,
  ...(nodeName === 'SCRIPT' ? { src: url } : { href: url, rel }),
  integrity: `sha384-${'A'.repeat(64)}`,
  setAttribute: vi.fn(),
  removeAttribute: vi.fn(),
});

/** The page's own tags as pageHtml writes them: stylesheet, modulepreload chunks, module. */
const ownTags = (): OwnTag[] => [
  ownTag('LINK', `${ORIGIN}/assets/auth-AAAAAAAA.css`, 'stylesheet'),
  ownTag('LINK', `${ORIGIN}/assets/chunks/chunk-BBBBBBBB.js`, 'modulepreload'),
  ownTag('LINK', `${ORIGIN}/assets/chunks/chunk-CCCCCCCC.js`, 'modulepreload'),
  ownTag('SCRIPT', `${ORIGIN}/assets/approve-DDDDDDDD.js`),
];

const SCRIPT = el({ nodeName: 'SCRIPT', type: 'module', src: '/assets/callback-AAAAAAAA.js' });
const STYLESHEET = el({ nodeName: 'LINK', rel: 'stylesheet', href: '/assets/auth-AAAAAAAA.css' });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('D1118: the load watcher', () => {
  it('listens for load errors in the capture phase (they don’t bubble) and records its state on the window', () => {
    const p = load();
    expect(p.win.listeners.map((l) => [l.type, l.capture])).toEqual([['error', true]]);
    expect(p.state()).toEqual({ failed: false, started: false });
  });

  it('the module’s error: sets the mark, then reloads once after the wait, never before it', () => {
    const p = load({ path: '/login/callback' });
    p.fail(SCRIPT);
    expect(p.store.map.get(LOAD_RETRY_KEY)).toBe('/login/callback');
    expect(p.state().failed).toBe(true);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS - 1);
    expect(p.reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(p.reload).toHaveBeenCalledTimes(1);
    // More errors from the same load (other chunks) change nothing.
    p.fail(SCRIPT);
    p.fail(STYLESHEET);
    vi.advanceTimersByTime(60_000);
    expect(p.reload).toHaveBeenCalledTimes(1);
    expect(p.line.hidden).toBe(true);
  });

  it('a healthy page’s line is empty; the watcher writes the words and one button only when it shows the line, once', () => {
    const store = storage();
    const healthy = load({ store });
    expect(healthy.line.children).toEqual([]);
    healthy.fail(SCRIPT);
    vi.advanceTimersByTime(60_000);
    // A reload, not the line: still empty.
    expect(healthy.line.children).toEqual([]);
    const again = load({ store });
    again.fail(SCRIPT);
    expect(again.line.hidden).toBe(false);
    expect(again.line.children.map((c) => [c.nodeName, c.textContent, c.type ?? null, c.className ?? null])).toEqual([
      ['P', 'Couldn’t load.', null, null],
      ['BUTTON', 'Try again', 'button', 'jp-btn jp-btn-primary'],
    ]);
  });

  it('a second failure with the mark set: no reload; the line shows; its button reloads once per click', () => {
    const store = storage();
    load({ store }).fail(SCRIPT);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
    // The reloaded page fails too.
    const again = load({ store });
    again.fail(SCRIPT);
    expect(again.line.hidden).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(again.reload).not.toHaveBeenCalled();
    again.button.click();
    expect(again.reload).toHaveBeenCalledTimes(1);
    again.button.click();
    expect(again.reload).toHaveBeenCalledTimes(2);
    // The mark stays: the page the button loads, failing again, shows the line at once (no reload of its own).
    expect(store.map.get(LOAD_RETRY_KEY)).toBe('/login/callback');
  });

  it('the stylesheet’s error triggers it the same way; a modulepreload, preconnect, font or image error does not', () => {
    const p = load();
    for (const t of [
      // The build marks its modulepreload links too; they never trigger (by their rel).
      el({ nodeName: 'LINK', rel: 'modulepreload', href: '/assets/chunks/chunk-AAAAAAAA.js' }),
      el({ nodeName: 'LINK', rel: 'preconnect', href: 'https://api.test' }),
      el({ nodeName: 'IMG', src: '/logo.png' }),
      { nodeName: 'IMAGE' },
      { nodeName: 'svg' },
    ])
      p.fail(t);
    // A runtime error (its target is the window) is not a load failure either.
    for (const l of p.win.listeners) l.fn({ type: 'error', target: p.win });
    vi.advanceTimersByTime(60_000);
    expect(p.reload).not.toHaveBeenCalled();
    expect(p.state().failed).toBe(false);
    expect(p.store.map.size).toBe(0);
    p.fail(STYLESHEET);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
    expect(p.reload).toHaveBeenCalledTimes(1);
    // `rel` is matched as a token list, case-insensitively.
    const q = load({ path: '/approve' });
    q.fail(el({ nodeName: 'LINK', rel: 'Stylesheet' }));
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
    expect(q.reload).toHaveBeenCalledTimes(1);
  });

  it('a script or stylesheet someone else put in the page (an extension’s) fails: nothing, and the page’s own still count', () => {
    const p = load();
    p.fail(el({ nodeName: 'SCRIPT', src: 'chrome-extension://abc/inject.js' }, []));
    p.fail(el({ nodeName: 'LINK', rel: 'stylesheet', href: 'moz-extension://abc/x.css' }, ['data-other']));
    p.fail({ nodeName: 'SCRIPT', src: '/x.js' });
    vi.advanceTimersByTime(60_000);
    expect(p.reload).not.toHaveBeenCalled();
    expect(p.line.hidden).toBe(true);
    expect(p.state().failed).toBe(false);
    expect(p.store.map.size).toBe(0);
    // A healthy page then starts as usual.
    expect(p.start()).toHaveBeenCalledTimes(1);
    // The page's own module failing still counts, after such a foreign error.
    const q = load();
    q.fail(el({ nodeName: 'SCRIPT', src: 'chrome-extension://abc/inject.js' }, []));
    q.fail(SCRIPT);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
    expect(q.reload).toHaveBeenCalledTimes(1);
  });

  it('a second copy of the watcher (window.__hanaLoad already there) does nothing: no listener, the first one’s state kept', () => {
    const p = load();
    const state = p.state();
    new Function('window', 'document', 'navigator', 'setTimeout', 'clearTimeout', LOAD_WATCH_JS)(p.win, {}, {}, globalThis.setTimeout, globalThis.clearTimeout);
    expect(p.win.listeners).toHaveLength(1);
    expect(p.state()).toBe(state);
    // Whatever stands at window.__hanaLoad, the watcher leaves it and listens to nothing.
    const win = { __hanaLoad: { failed: false, started: true }, listeners: [] as unknown[], addEventListener: (...a: unknown[]) => win.listeners.push(a) };
    new Function('window', 'document', 'navigator', 'setTimeout', 'clearTimeout', LOAD_WATCH_JS)(win, {}, {}, globalThis.setTimeout, globalThis.clearTimeout);
    expect(win.listeners).toEqual([]);
    expect(win.__hanaLoad).toEqual({ failed: false, started: true });
  });

  it.each(['read', 'write'] as const)('storage that throws on %s: no reload, the line at once', (fail) => {
    const p = load({ store: storage(fail) });
    p.fail(SCRIPT);
    expect(p.line.hidden).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(p.reload).not.toHaveBeenCalled();
    p.button.click();
    expect(p.reload).toHaveBeenCalledTimes(1);
  });

  it('offline after the wait: reloads when `online` comes, once', () => {
    const p = load({ online: false });
    p.fail(SCRIPT);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS + 3_000);
    expect(p.reload).not.toHaveBeenCalled();
    p.goOnline();
    expect(p.reload).toHaveBeenCalledTimes(1);
    p.goOnline();
    vi.advanceTimersByTime(LOAD_OFFLINE_WAIT_MS);
    expect(p.reload).toHaveBeenCalledTimes(1);
    expect(p.line.hidden).toBe(true);
  });

  it('still offline 10 s after the wait: the line, and a later `online` reloads nothing by itself', () => {
    const p = load({ online: false });
    p.fail(SCRIPT);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS + LOAD_OFFLINE_WAIT_MS - 1);
    expect(p.line.hidden).toBe(true);
    vi.advanceTimersByTime(1);
    expect(p.line.hidden).toBe(false);
    p.goOnline();
    expect(p.reload).not.toHaveBeenCalled();
    p.button.click();
    expect(p.reload).toHaveBeenCalledTimes(1);
  });

  it('a failure before the line is in the document: it shows once the document is read', () => {
    const p = load({ store: storage('read'), lineInDom: false });
    p.fail(STYLESHEET);
    expect(p.line.hidden).toBe(true);
    p.domReady();
    expect(p.line.hidden).toBe(false);
  });

  it('after startPage: an error does nothing, and the mark is gone', () => {
    const store = storage();
    store.map.set(LOAD_RETRY_KEY, '/login/callback');
    const p = load({ store });
    expect(p.start()).toHaveBeenCalledTimes(1);
    expect(p.state()).toEqual({ failed: false, started: true });
    expect(store.map.has(LOAD_RETRY_KEY)).toBe(false);
    // It looked for the build's own stylesheet only, and left no listener on it.
    expect(p.queries).toEqual([`link[rel~="stylesheet"][${LOAD_WATCH_ATTR}]`]);
    expect(p.linkListeners).toEqual([]);
    p.fail(SCRIPT);
    p.fail(STYLESHEET);
    vi.advanceTimersByTime(60_000);
    expect(p.reload).not.toHaveBeenCalled();
    expect(p.line.hidden).toBe(true);
    expect(store.map.size).toBe(0);
  });

  it('startPage runs nothing after a recorded failure (the stylesheet failed, the module loaded) and keeps the mark; runs at once with no watcher', () => {
    const p = load();
    p.fail(STYLESHEET);
    const start = p.start();
    vi.advanceTimersByTime(LOAD_STYLE_WAIT_MS);
    expect(start).not.toHaveBeenCalled();
    expect(p.state().started).toBe(false);
    expect(p.store.map.get(LOAD_RETRY_KEY)).toBe('/login/callback');
    expect(p.reload).toHaveBeenCalledTimes(1);
    // No watcher (a unit test's window, a page from before D1118): the page starts; the mark, if any, goes.
    const bare = { location: { pathname: '/login' }, sessionStorage: storage() };
    bare.sessionStorage.map.set(LOAD_RETRY_KEY, '/login');
    const fn = vi.fn();
    startPage(bare, fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(bare.sessionStorage.map.size).toBe(0);
    // Storage that refuses: the page still starts.
    startPage({ location: { pathname: '/login' }, sessionStorage: storage('read') }, fn);
    startPage(
      {
        location: { pathname: '/login' },
        get sessionStorage(): Storage {
          throw new DOMException('denied', 'SecurityError');
        },
      },
      fn,
    );
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('a watcher but no build stylesheet in the page (or no document): it starts at once', () => {
    const p = load({ style: 'missing' });
    expect(p.start()).toHaveBeenCalledTimes(1);
    expect(p.state().started).toBe(true);
    const q = load();
    delete q.win.document;
    expect(q.start()).toHaveBeenCalledTimes(1);
  });

  describe('the stylesheet not yet loaded when the module runs (its error comes later: Firefox and WebKit, a dropped connection)', () => {
    const LATE = ['none', 'empty', 'unreadable'] as const;

    it.each(LATE)('sheet %s: nothing starts; the late error reaches the watcher, which reloads once', (style) => {
      const p = load({ path: '/login', style });
      const start = p.start();
      expect(start).not.toHaveBeenCalled();
      expect(p.state()).toEqual({ failed: false, started: false });
      p.styleFails();
      expect(p.state().failed).toBe(true);
      expect(p.store.map.get(LOAD_RETRY_KEY)).toBe('/login');
      vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
      expect(p.reload).toHaveBeenCalledTimes(1);
      // Its wait is over: no timer of its own fires later, nothing starts, nothing reloads again.
      vi.advanceTimersByTime(60_000);
      expect(start).not.toHaveBeenCalled();
      expect(p.reload).toHaveBeenCalledTimes(1);
      expect(p.linkListeners).toEqual([]);
    });

    it.each(LATE)('sheet %s, the reloaded page fails the same way (the mark set): the line, nothing starts', (style) => {
      const store = storage();
      store.map.set(LOAD_RETRY_KEY, '/login');
      const p = load({ path: '/login', style, store });
      const start = p.start();
      p.styleFails();
      expect(p.line.hidden).toBe(false);
      vi.advanceTimersByTime(60_000);
      expect(p.reload).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
    });

    it.each(LATE)('sheet %s, then its load: the page starts once, the mark goes, and later errors do nothing', (style) => {
      const store = storage();
      store.map.set(LOAD_RETRY_KEY, '/login');
      const p = load({ path: '/login', style, store });
      const start = p.start();
      p.styleLoads();
      expect(start).toHaveBeenCalledTimes(1);
      expect(p.state()).toEqual({ failed: false, started: true });
      expect(store.map.has(LOAD_RETRY_KEY)).toBe(false);
      p.styleFails();
      p.fail(SCRIPT);
      vi.advanceTimersByTime(60_000);
      expect(start).toHaveBeenCalledTimes(1);
      expect(p.reload).not.toHaveBeenCalled();
      expect(p.line.hidden).toBe(true);
    });

    it('a load event with still no rules counts as the stylesheet failing', () => {
      const p = load({ path: '/login', style: 'empty' });
      const start = p.start();
      p.link.dispatchEvent({ type: 'load' });
      expect(p.state().failed).toBe(true);
      vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
      expect(p.reload).toHaveBeenCalledTimes(1);
      expect(start).not.toHaveBeenCalled();
    });

    it.each(LATE)('sheet %s, and neither load nor error comes: never blank; at the bound the watcher takes it as a failure and reloads once', (style) => {
      const p = load({ path: '/login', style });
      const start = p.start();
      vi.advanceTimersByTime(LOAD_STYLE_WAIT_MS - 1);
      expect(p.state().failed).toBe(false);
      expect(p.store.map.size).toBe(0);
      vi.advanceTimersByTime(1);
      expect(p.state()).toEqual({ failed: true, started: false });
      expect(p.store.map.get(LOAD_RETRY_KEY)).toBe('/login');
      vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
      expect(p.reload).toHaveBeenCalledTimes(1);
      // The real error, if it comes after all, changes nothing.
      p.styleFails();
      vi.advanceTimersByTime(60_000);
      expect(p.reload).toHaveBeenCalledTimes(1);
      expect(start).not.toHaveBeenCalled();
    });

    it('neither comes on the reloaded page (the mark set): the line at the bound', () => {
      const store = storage();
      store.map.set(LOAD_RETRY_KEY, '/login');
      const p = load({ path: '/login', style: 'none', store });
      const start = p.start();
      vi.advanceTimersByTime(LOAD_STYLE_WAIT_MS);
      expect(p.line.hidden).toBe(false);
      expect(p.reload).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
    });

    it('no event, but the rules are there by the bound: the page starts', () => {
      const p = load({ path: '/login', style: 'none' });
      const start = p.start();
      p.setStyle('loaded');
      vi.advanceTimersByTime(LOAD_STYLE_WAIT_MS);
      expect(start).toHaveBeenCalledTimes(1);
      expect(p.state()).toEqual({ failed: false, started: true });
      expect(p.reload).not.toHaveBeenCalled();
    });
  });

  it('marks are per path: a mark for /login does not stop /login/callback’s one reload', () => {
    const store = storage();
    store.map.set(LOAD_RETRY_KEY, '/login');
    const p = load({ store, path: '/login/callback' });
    p.fail(SCRIPT);
    expect(p.line.hidden).toBe(true);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
    expect(p.reload).toHaveBeenCalledTimes(1);
    expect(store.map.get(LOAD_RETRY_KEY)).toBe('/login/callback');
  });

  it('its source never names the fragment, postMessage, fetch, the opener, a timer-free reload loop or anything to evaluate', () => {
    for (const word of ['hash', 'postMessage', 'fetch', 'opener', 'XMLHttpRequest', 'sendBeacon', 'eval', 'Function', 'import(', 'innerHTML', 'write(', 'localStorage', 'cookie', 'replace(', 'assign(', 'open('])
      expect(LOAD_WATCH_JS, word).not.toContain(word);
    // It reads its own tags' `href` (the retry's requests) but never navigates by one: no `location.href`, no `href` set.
    expect(LOAD_WATCH_JS).not.toMatch(/location\.href|\.href\s*=(?!=)/u);
    // Its only requests: images of its own tags' URLs (an `Image` whose `src` it sets), once a retry is under way.
    expect(LOAD_WATCH_JS.match(/new I\(\)/gu)).toHaveLength(1);
    expect(LOAD_WATCH_JS.match(/\.src=/gu)).toHaveLength(1);
    // Plain ES5 in one line of printable ASCII (its bytes are what the hash covers).
    expect(LOAD_WATCH_JS).toMatch(/^[\x20-\x7e]+$/u);
    expect(LOAD_WATCH_JS).not.toMatch(/=>|\blet\b|\bconst\b|`|\bclass\b/u);
    // Exactly one reload call site, behind `reload()`.
    expect(LOAD_WATCH_JS.match(/location\.reload\(\)/gu)).toHaveLength(1);
  });

  it('the hash in the policies is the SHA-256 of exactly this text', () => {
    expect(LOAD_WATCH_HASH).toBe(`'sha256-${createHash('sha256').update(Buffer.from(LOAD_WATCH_JS, 'utf8')).digest('base64')}'`);
  });
});

describe('D1118: every entry calls startPage before anything else', () => {
  const dir = new URL('../../src/auth/entries/', import.meta.url);
  const entries = readdirSync(dir).filter((f) => f.endsWith('.ts'));

  it('all ten: after the imports and helper functions, the whole run is inside `startPage(window, () => { … });`', () => {
    expect(entries).toHaveLength(10);
    for (const file of entries) {
      const src = readFileSync(new URL(file, dir), 'utf8');
      expect(src, file).toContain("import { startPage } from '../load-watch.ts';");
      // Drop comments, imports and top-level function declarations (helpers only declared, not run).
      const code = src
        .replace(/^\s*\/\/.*$/gmu, '')
        .replace(/^import .*;$/gmu, '')
        .replace(/^function [\s\S]*?^\}$/gmu, '')
        .trim();
      expect(code.startsWith('startPage(window, () => {\n'), file).toBe(true);
      expect(code.endsWith('\n});'), file).toBe(true);
      // One block: nothing at the top level after it.
      const body = code.slice('startPage(window, () => {\n'.length, -4);
      expect(body.split('\n').every((l) => l === '' || l.startsWith('  ')), file).toBe(true);
      expect(src.match(/startPage\(/gu), file).toHaveLength(1);
    }
  });
});

describe('the retry asks for the page’s own files once more before it reloads', () => {
  const settle = (imgs: FakeImage[], how: 'onload' | 'onerror' = 'onerror') => imgs.forEach((m) => m[how]?.());

  it('the first load is unchanged: a healthy page, and a failure before the retry’s wait, ask for nothing', () => {
    const own = ownTags();
    const healthy = load({ own });
    healthy.start();
    expect(healthy.images).toEqual([]);
    expect(healthy.selectAll).toEqual([]);
    const failing = load({ own });
    failing.fail(SCRIPT);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS - 1);
    expect(failing.images).toEqual([]);
    expect(failing.reload).not.toHaveBeenCalled();
  });

  it('the one reload: one image request per own tag, at its own URL; the reload once all have answered', () => {
    const own = ownTags();
    const p = load({ own });
    p.fail(SCRIPT);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
    expect(p.selectAll).toEqual([`script[${LOAD_WATCH_ATTR}],link[${LOAD_WATCH_ATTR}]`]);
    expect(p.images.map((m) => m.src)).toEqual(own.map((t) => t.src ?? t.href));
    expect(p.reload).not.toHaveBeenCalled();
    settle(p.images.slice(0, 3));
    expect(p.reload).not.toHaveBeenCalled();
    // A JavaScript file is no image: an `error` is the usual answer, a `load` counts the same.
    p.images[3]!.onload!();
    expect(p.reload).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LOAD_FRESH_WAIT_MS * 2);
    expect(p.reload).toHaveBeenCalledTimes(1);
  });

  it('Try again: the same requests, then the reload; each click its own round', () => {
    const store = storage();
    const own = ownTags();
    load({ store, own }).fail(SCRIPT);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
    const again = load({ store, own });
    again.fail(SCRIPT);
    expect(again.line.hidden).toBe(false);
    expect(again.images).toEqual([]);
    again.button.click();
    expect(again.images.map((m) => m.src)).toEqual(own.map((t) => t.src ?? t.href));
    expect(again.reload).not.toHaveBeenCalled();
    settle(again.images);
    expect(again.reload).toHaveBeenCalledTimes(1);
    again.button.click();
    expect(again.images).toHaveLength(own.length * 2);
    settle(again.images.slice(own.length), 'onload');
    expect(again.reload).toHaveBeenCalledTimes(2);
  });

  it('requests that never answer: the reload at LOAD_FRESH_WAIT_MS, once; a late answer reloads nothing more', () => {
    const p = load({ own: ownTags() });
    p.fail(SCRIPT);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS + LOAD_FRESH_WAIT_MS - 1);
    expect(p.reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(p.reload).toHaveBeenCalledTimes(1);
    settle(p.images);
    expect(p.reload).toHaveBeenCalledTimes(1);
  });

  it('integrity still applies: the tags are left as built, and the reload loads the same page (no new URL)', () => {
    const own = ownTags();
    const before = own.map((t) => ({ src: t.src, href: t.href, integrity: t.integrity }));
    const p = load({ own });
    p.fail(SCRIPT);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
    settle(p.images);
    expect(p.reload).toHaveBeenCalledTimes(1);
    expect(p.reload).toHaveBeenCalledWith();
    expect(own.map((t) => ({ src: t.src, href: t.href, integrity: t.integrity }))).toEqual(before);
    for (const t of own) {
      expect(t.setAttribute).not.toHaveBeenCalled();
      expect(t.removeAttribute).not.toHaveBeenCalled();
    }
    expect((p.win.location as { href: string }).href).toBe(`${ORIGIN}/login/callback`);
    // The requests carry the tags' URLs exactly: no query, nothing added.
    expect(p.images.every((m) => !m.src.includes('?') && !m.src.includes('#'))).toBe(true);
  });

  it('only the page’s own origin: a tag naming another origin is not asked for', () => {
    const own = [...ownTags(), ownTag('SCRIPT', 'https://elsewhere.example/assets/x.js'), ownTag('SCRIPT', `${ORIGIN}.evil.example/assets/y.js`)];
    const p = load({ own });
    p.fail(SCRIPT);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
    expect(p.images.map((m) => m.src)).toEqual(ownTags().map((t) => t.src ?? t.href));
    settle(p.images);
    expect(p.reload).toHaveBeenCalledTimes(1);
  });

  it('a tag whose URL is not a string (an SVG `<script data-hana>`, whose `href` is an object) is skipped, not thrown on', () => {
    const svg = { nodeName: 'script', href: { baseVal: `${ORIGIN}/x.js`, animVal: `${ORIGIN}/x.js` }, integrity: '', setAttribute: vi.fn(), removeAttribute: vi.fn() } as unknown as OwnTag;
    const own = [svg, ...ownTags()];
    const p = load({ own });
    p.fail(SCRIPT);
    expect(() => vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS)).not.toThrow();
    expect(p.images.map((m) => m.src)).toEqual(ownTags().map((t) => t.src ?? t.href));
    // Not held to the 3 s bound: the reload comes once the real files answer.
    settle(p.images);
    expect(p.reload).toHaveBeenCalledTimes(1);
  });

  it('without Image, or with no own tags: the reload at once, as before', () => {
    const noImage = load({ own: ownTags(), images: false });
    noImage.fail(SCRIPT);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
    expect(noImage.reload).toHaveBeenCalledTimes(1);
    const noTags = load({ own: [] });
    noTags.fail(SCRIPT);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
    expect(noTags.images).toEqual([]);
    expect(noTags.reload).toHaveBeenCalledTimes(1);
  });

  it('offline, then `online`: the requests, then the reload', () => {
    const p = load({ own: ownTags(), online: false });
    p.fail(SCRIPT);
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS + 1_000);
    expect(p.images).toEqual([]);
    p.goOnline();
    expect(p.images).toHaveLength(4);
    settle(p.images);
    expect(p.reload).toHaveBeenCalledTimes(1);
  });
});
