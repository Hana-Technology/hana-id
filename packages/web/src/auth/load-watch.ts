// D1118: the load watcher, the one inline script of every auth page (scripts/build-auth-pages.ts pageHtml).
//
// Why inline: when a network change fails a page's script files (its module, one of its chunks, its stylesheet), not
// one line of the module runs, so nothing in it can notice. Every request of a page shares one connection, so a
// separate watcher file would fail with the rest; only code inside the HTML is sure to be there when the HTML is. The
// policy allows exactly this text by its SHA-256 (LOAD_WATCH_HASH, in the page's meta policy, pages.ts, and in the
// Worker's header policy, apps/api src/pages/host.ts), never `'unsafe-inline'`.
//
// What it does, in this order: unless `window.__hanaLoad` already exists (then nothing), it records
// `window.__hanaLoad = { failed, started }` and listens (capture phase) for a load `error` on the build's own
// `<script>` or `<link rel="stylesheet">`, the tags carrying `data-hana` (LOAD_WATCH_ATTR; not a modulepreload link,
// a font, an image or a tag someone else added). On the first one, before the page started: `failed`; then, unless
// `sessionStorage['hana:load-retry']` is already this path (or storage refuses), it sets that mark, waits 1 s (and,
// while the browser says it is offline, up to 10 s more for `online`) and reloads the window once. Otherwise it fills
// and shows `#load-failed` ("Couldn’t load." and a "Try again" button that reloads on each click; a healthy page's
// `#load-failed` is empty). It reads no fragment, holds nothing and posts nothing.
//
// Fresh files on every retry (its one reload and each Try again; never on a page's first load): WebKit keeps a failed
// script or modulepreload in its memory cache and can hand that failure, without asking the network, to the reloaded
// page's load of the same URL, so the window said "Couldn’t load." again with the network back. Before it reloads, the
// watcher asks once more for each of the page's own files (the `data-hana` tags' URLs: string ones on its own origin only) as an
// image: a request of another kind for the same URL makes WebKit drop what it kept, and the reloaded page then asks the
// network. An image, because `img-src 'self'` is the one same-origin request the policy already allows (a `fetch`
// would need `connect-src`, which most of these pages don't have or don't give their own origin); a JavaScript file is
// no image, so each ends in `error`, and that is all it waits for, at most LOAD_FRESH_WAIT_MS. Nothing it gets is used:
// the reload loads the same HTML, whose tags still name the same URLs with the same `integrity` values (a changed copy
// is still refused), under the same policy. Not a query on the URLs: the module's chunk imports would still name the
// plain ones.
//
// Why "once" can't loop: a reload needs a failure and no mark for this path; the mark is set before every reload and
// removed only by a page whose module ran (`startPage`, which every entry calls first). A started page can't trigger
// it again: its script's `error` can fire only before it runs, and the watcher ignores everything once `started`.
//
// The stylesheet's `error` is not sure to come before the module runs. With a dropped connection Firefox and WebKit
// (and Chromium at times) run the module first and fire the link's `error` a moment later (PR 481's review, real
// sockets; Playwright's `route.abort` doesn't show it). So `startPage` starts the page only once the build's own
// stylesheet (the `data-hana` link) has its rules; until then the page hasn't started, so that late `error` reaches the
// watcher as any other. It waits for the link's `load` or `error`, at most LOAD_STYLE_WAIT_MS; with neither and still
// no rules, it hands the watcher the failure itself (an `error` event on the link), so the window is never left blank.
//
// Only a page that never started is reloaded (its module never ran, or ran and `startPage` held its page back), so
// nothing was read, taken, posted or relayed by that document: the reloaded one is the first to do each thing (the design: docs/architecture.md "When a window's files fail to load").
//
// Plain ES5, no imports, one line, ASCII only: its bytes are hashed as written. Changing a character changes the hash
// in both policies (LOAD_WATCH_HASH; the tests compute it and the build refuses a mismatch), which deploy together.

/** The sessionStorage key of the mark: the path that was reloaded once. */
export const LOAD_RETRY_KEY = 'hana:load-retry';

/** How long after the failure the reload waits (a reload at the instant of the network change can fail as a navigation). */
export const LOAD_RETRY_WAIT_MS = 1_000;

/** At most how long the retry waits for its fresh requests of the page's own files before it reloads (each takes milliseconds). */
export const LOAD_FRESH_WAIT_MS = 3_000;

/** How long it waits for `online` while the browser says it is offline, before showing the line instead. */
export const LOAD_OFFLINE_WAIT_MS = 10_000;

/**
 * The attribute the build writes on its own module, modulepreload and stylesheet tags. The watcher acts only on an
 * error of a tag that carries it: a script or stylesheet someone else put in the page (a browser extension's, which
 * can fail before the module runs) never makes a healthy page reload or show the line. A modulepreload link carries it
 * too but never triggers (by its `rel`).
 */
export const LOAD_WATCH_ATTR = 'data-hana';

/**
 * The id of the line's empty, hidden place (pageHtml writes it beside `#app`). Only the watcher fills it, on a failure:
 * a healthy page has no line and no extra button in its document.
 */
export const LOAD_FAILED_ID = 'load-failed';

/** D1118 wording (the Tech Lead's answer A): the line and the button. "Try again" is the windows' existing one. */
export const LOAD_FAILED_TEXT = Object.freeze({ line: 'Couldn’t load.', button: 'Try again' });

/** A JavaScript string literal of `text` in ASCII only (the watcher's bytes are ASCII: `\u2019` for the apostrophe). */
const jsText = (text: string): string => `'${[...text].map((c) => (c === "'" || c === '\\' || c.charCodeAt(0) > 126 || c.charCodeAt(0) < 32 ? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}` : c)).join('')}'`;

/** The watcher's source, exactly the bytes between `<script>` and `</script>`. */
export const LOAD_WATCH_JS =
  `(function(){var w=window,d=document,K='${LOAD_RETRY_KEY}';if(w.__hanaLoad)return;var s={failed:false,started:false};w.__hanaLoad=s;` +
  `function reload(){fresh(function(){w.location.reload()})}` +
  `function fresh(then){var I=w.Image,o=w.location.origin,l=[],n,done=false,t;try{l=d.querySelectorAll('script[${LOAD_WATCH_ATTR}],link[${LOAD_WATCH_ATTR}]')}catch(x){l=[]}` +
  `function end(){if(!done){done=true;clearTimeout(t);then()}}function one(){n-=1;if(n===0)end()}` +
  `if(typeof I!=='function'||typeof o!=='string'||!l.length){then();return}n=l.length+1;t=setTimeout(end,${LOAD_FRESH_WAIT_MS});` +
  `for(var i=0;i<l.length;i++){var u=l[i].src||l[i].href;if(typeof u!=='string'||u.indexOf(o+'/')!==0){one();continue}var m=new I();m.onload=one;m.onerror=one;m.src=u}one()}` +
  `function line(){var e=d.getElementById('${LOAD_FAILED_ID}');if(!e){d.addEventListener('DOMContentLoaded',line);return}` +
  `if(!e.firstChild){var p=d.createElement('p');p.textContent=${jsText(LOAD_FAILED_TEXT.line)};var b=d.createElement('button');` +
  `b.type='button';b.className='jp-btn jp-btn-primary';b.textContent=${jsText(LOAD_FAILED_TEXT.button)};b.addEventListener('click',reload);` +
  `e.appendChild(p);e.appendChild(b)}e.hidden=false}` +
  `function retry(){if(navigator.onLine!==false){reload();return}var done=false;` +
  `var t=setTimeout(function(){if(!done){done=true;line()}},${LOAD_OFFLINE_WAIT_MS});` +
  `w.addEventListener('online',function(){if(!done){done=true;clearTimeout(t);reload()}})}` +
  `w.addEventListener('error',function(ev){var t=ev&&ev.target;if(s.failed||s.started||!t||t===w)return;var n=t.nodeName;` +
  `if(!t.hasAttribute||!t.hasAttribute('${LOAD_WATCH_ATTR}'))return;` +
  `if(!(n==='SCRIPT'||(n==='LINK'&&/(^|\\s)stylesheet(\\s|$)/i.test(t.rel||''))))return;s.failed=true;var again=true;` +
  `try{again=w.sessionStorage.getItem(K)===w.location.pathname}catch(x){again=true}` +
  `if(!again){try{w.sessionStorage.setItem(K,w.location.pathname)}catch(x){again=true}}` +
  `if(again){line();return}setTimeout(retry,${LOAD_RETRY_WAIT_MS})},true)})();`;

/**
 * The CSP source that allows LOAD_WATCH_JS and nothing else: `'sha256-…'` of its UTF-8 bytes, base64. A literal, so
 * the page's policy needs no hashing at runtime; packages/web test/auth/load-watch.test.ts computes it from the text,
 * and the build (build-auth-pages.ts) refuses to write a page whose inline script hashes to anything else. apps/api
 * src/pages/host.ts AUTH_SCRIPT_HASH carries the same value for the header policy (its test pins the two equal).
 */
export const LOAD_WATCH_HASH = "'sha256-1UjRiGuQzNiuJjJAUxU42bdFV95VoNCzVUcOtN8XZRM='";

/**
 * How long `startPage` waits for the stylesheet's `load` or `error` when the module runs before the stylesheet has its
 * rules (the late `error` comes within a few milliseconds; this bound is for a browser that never sends either).
 */
export const LOAD_STYLE_WAIT_MS = 3_000;

/** What the watcher leaves on the window. */
interface LoadState {
  failed: boolean;
  started: boolean;
}

/** The build's own stylesheet link, as `startPage` reads it. */
interface StyleLink {
  readonly sheet: { readonly cssRules: { readonly length: number } } | null;
  addEventListener(type: 'load' | 'error', fn: () => void): void;
  removeEventListener(type: 'load' | 'error', fn: () => void): void;
  dispatchEvent(event: Event): boolean;
}

/** The part of the page's window `startPage` reads. */
export interface StartWindow {
  readonly location: { readonly pathname: string };
  readonly sessionStorage: Storage;
  readonly document?: { querySelector(selectors: string): unknown };
}

/** The build's own stylesheet tag (pageHtml writes one per page). */
const OWN_STYLESHEET = `link[rel~="stylesheet"][${LOAD_WATCH_ATTR}]`;

/**
 * Whether the stylesheet has loaded: it has a sheet whose rules can be read and aren't none. A failed load leaves no
 * sheet (WebKit), an empty one (Firefox) or one whose rules can't be read (Chromium). The build's stylesheet is never
 * empty, and its `integrity` value refuses a cut-off copy.
 */
function styleLoaded(link: StyleLink): boolean {
  try {
    const sheet = link.sheet;
    return sheet !== null && sheet !== undefined && sheet.cssRules.length > 0;
  } catch {
    return false;
  }
}

/** Tells the watcher the page runs, removes the mark, then runs the page. */
function begin(win: StartWindow, state: LoadState | null, start: () => void): void {
  if (state) state.started = true;
  try {
    win.sessionStorage.removeItem(LOAD_RETRY_KEY);
  } catch {
    // Storage refused: there is no mark to remove (the watcher then never set one).
  }
  start();
}

/**
 * D1118: called first by every page's entry (`startPage(window, () => { … })`); `start` runs the page, at most once.
 *
 * - The watcher already recorded a failed file (the stylesheet failed before the module ran): `start` never runs (a
 *   reload or the line is on its way).
 * - The build's stylesheet has its rules (every healthy load): at once, it tells the watcher the page runs (it then
 *   ignores every later `error`), removes the mark so the next failure of this window gets its one reload again, and
 *   runs `start`.
 * - Not yet (the module ran before the stylesheet's `error` arrived): it waits for the link's `load` or `error`, at most
 *   LOAD_STYLE_WAIT_MS, the page not started, so the watcher acts on that `error`. On `load` with rules, as above. On
 *   `error`, nothing more (the watcher took it). With neither in time and still no rules, it dispatches an `error` on
 *   the link, which the watcher takes as the stylesheet's failure: its one reload, or the line.
 *
 * No watcher (a unit test, an older page): `start` runs at once. An explicit call, not an import for its effect: the
 * package is `sideEffects: false`.
 */
export function startPage(win: StartWindow, start: () => void): void {
  const raw = (win as unknown as { __hanaLoad?: unknown }).__hanaLoad;
  if (typeof raw !== 'object' || raw === null) {
    begin(win, null, start);
    return;
  }
  const state = raw as LoadState;
  if (state.failed === true) return;
  let link: StyleLink | null = null;
  try {
    link = (win.document?.querySelector(OWN_STYLESHEET) as StyleLink | null | undefined) ?? null;
  } catch {
    link = null;
  }
  if (link === null || styleLoaded(link)) {
    begin(win, state, start);
    return;
  }
  const own = link;
  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    own.removeEventListener('load', settle);
    own.removeEventListener('error', settle);
    // The stylesheet's own `error`: the watcher (capture phase, on the window) saw it first, and reloads or shows the line.
    if (state.failed === true) return;
    if (styleLoaded(own)) {
      begin(win, state, start);
      return;
    }
    own.dispatchEvent(new Event('error'));
  };
  own.addEventListener('load', settle);
  own.addEventListener('error', settle);
  const timer = setTimeout(settle, LOAD_STYLE_WAIT_MS);
}
