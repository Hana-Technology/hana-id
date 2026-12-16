// D1118: the load watcher (src/auth/load-watch.ts), the one inline script of every auth page, run as the page runs it
// (its exact text, as a function of the page's globals) against a fake window, document and storage; and
// `pageStarted`, which every entry calls first. The build and policy side (the tag's place, the hash in the meta
// policy) is in pages.test.ts; the header policy in apps/api test/pages-host.test.ts; the real browsers in apps/e2e
// tests/network-change.spec.ts.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOAD_FAILED_ID, LOAD_OFFLINE_WAIT_MS, LOAD_RETRY_KEY, LOAD_WATCH_ATTR, LOAD_RETRY_WAIT_MS, LOAD_WATCH_HASH, LOAD_WATCH_JS, pageStarted } from '../../src/auth/load-watch.ts';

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
function load(opts: { path?: string; store?: Storage & { map: Map<string, string> }; online?: boolean; lineInDom?: boolean } = {}) {
  const store = opts.store ?? storage();
  const win: Record<string, unknown> & { listeners: { type: string; fn: Listener; capture: unknown }[] } = {
    listeners: [],
    location: { pathname: opts.path ?? '/login/callback', reload: vi.fn() },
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
  const doc = {
    getElementById: (id: string) => (id === LOAD_FAILED_ID && lineInDom ? line : null),
    addEventListener: (type: string, fn: Listener) => docListeners.push({ type, fn }),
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
  return { win, store, reload, line, button, nav, fail, goOnline, domReady, state: () => win.__hanaLoad as { failed: boolean; started: boolean } };
}

/** An element as the browser has it: its node name, properties and attributes (the build's carry `data-hana`). */
const el = (props: Record<string, unknown>, attrs: readonly string[] = [LOAD_WATCH_ATTR]) => ({ ...props, hasAttribute: (a: string) => attrs.includes(a) });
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
    expect(pageStarted(p.win as never)).toBe(true);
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

  it('after pageStarted: an error does nothing, and the mark is gone', () => {
    const store = storage();
    store.map.set(LOAD_RETRY_KEY, '/login/callback');
    const p = load({ store });
    expect(pageStarted(p.win as never)).toBe(true);
    expect(p.state()).toEqual({ failed: false, started: true });
    expect(store.map.has(LOAD_RETRY_KEY)).toBe(false);
    p.fail(SCRIPT);
    p.fail(STYLESHEET);
    vi.advanceTimersByTime(60_000);
    expect(p.reload).not.toHaveBeenCalled();
    expect(p.line.hidden).toBe(true);
    expect(store.map.size).toBe(0);
  });

  it('pageStarted is false after a recorded failure (the stylesheet failed, the module loaded) and keeps the mark; true with no watcher', () => {
    const p = load();
    p.fail(STYLESHEET);
    expect(pageStarted(p.win as never)).toBe(false);
    expect(p.state().started).toBe(false);
    expect(p.store.map.get(LOAD_RETRY_KEY)).toBe('/login/callback');
    vi.advanceTimersByTime(LOAD_RETRY_WAIT_MS);
    expect(p.reload).toHaveBeenCalledTimes(1);
    // No watcher (a unit test's window, a page from before D1118): the page starts; the mark, if any, goes.
    const bare = { location: { pathname: '/login' }, sessionStorage: storage() };
    bare.sessionStorage.map.set(LOAD_RETRY_KEY, '/login');
    expect(pageStarted(bare)).toBe(true);
    expect(bare.sessionStorage.map.size).toBe(0);
    // Storage that refuses: the page still starts.
    expect(pageStarted({ location: { pathname: '/login' }, sessionStorage: storage('read') })).toBe(true);
    expect(
      pageStarted({
        location: { pathname: '/login' },
        get sessionStorage(): Storage {
          throw new DOMException('denied', 'SecurityError');
        },
      }),
    ).toBe(true);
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
    for (const word of ['hash', 'postMessage', 'fetch', 'opener', 'XMLHttpRequest', 'sendBeacon', 'eval', 'Function', 'import(', 'innerHTML', 'write(', 'localStorage', 'cookie', 'href', 'replace(', 'assign(', 'open('])
      expect(LOAD_WATCH_JS, word).not.toContain(word);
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

describe('D1118: every entry calls pageStarted before anything else', () => {
  const dir = new URL('../../src/auth/entries/', import.meta.url);
  const entries = readdirSync(dir).filter((f) => f.endsWith('.ts'));

  it('all ten: after the imports and helper functions, the whole run is inside `if (pageStarted(window)) { … }`', () => {
    expect(entries).toHaveLength(10);
    for (const file of entries) {
      const src = readFileSync(new URL(file, dir), 'utf8');
      expect(src, file).toContain("import { pageStarted } from '../load-watch.ts';");
      // Drop comments, imports and top-level function declarations (helpers only declared, not run).
      const code = src
        .replace(/^\s*\/\/.*$/gmu, '')
        .replace(/^import .*;$/gmu, '')
        .replace(/^function [\s\S]*?^\}$/gmu, '')
        .trim();
      expect(code.startsWith('if (pageStarted(window)) {\n'), file).toBe(true);
      expect(code.endsWith('\n}'), file).toBe(true);
      // One block: nothing at the top level after it.
      const body = code.slice('if (pageStarted(window)) {\n'.length, -2);
      expect(body.split('\n').every((l) => l === '' || l.startsWith('  ')), file).toBe(true);
      expect(src.match(/pageStarted\(/gu), file).toHaveLength(1);
    }
  });
});
