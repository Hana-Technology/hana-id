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
// a font, an image or a tag someone else added). On the first one, before the page started: `failed`; then, unless `sessionStorage['hana:load-retry']` is
// already this path (or storage refuses), it sets that mark, waits 1 s (and, while the browser says it is offline,
// up to 10 s more for `online`) and reloads the window once. Otherwise it fills and shows `#load-failed` ("Couldn’t
// load." and a "Try again" button that reloads on each click; a healthy page's `#load-failed` is empty). It reads no fragment, holds nothing, posts and fetches nothing.
//
// Why "once" can't loop: a reload needs a failure and no mark for this path; the mark is set before every reload and
// removed only by a page whose module ran (`pageStarted`, which every entry calls first). A started page can't trigger
// it again: its script's `error` can fire only before it runs, its stylesheet (earlier in <head>) has settled before a
// module runs, and the watcher ignores everything once `started`.
//
// Only a page whose module never ran is reloaded, so nothing was read, taken, posted or relayed by that document: the
// reloaded one is the first to do each thing (the design: docs/architecture.md "When a window's files fail to load").
//
// Plain ES5, no imports, one line, ASCII only: its bytes are hashed as written. Changing a character changes the hash
// in both policies (LOAD_WATCH_HASH; the tests compute it and the build refuses a mismatch), which deploy together.

/** The sessionStorage key of the mark: the path that was reloaded once. */
export const LOAD_RETRY_KEY = 'hana:load-retry';

/** How long after the failure the reload waits (a reload at the instant of the network change can fail as a navigation). */
export const LOAD_RETRY_WAIT_MS = 1_000;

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
  `function reload(){w.location.reload()}` +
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
export const LOAD_WATCH_HASH = "'sha256-7WKqN9g6a28+12bt+nukWqrU52PqpRgzIJQMt/Il+gY='";

/** What the watcher leaves on the window. */
interface LoadState {
  failed: boolean;
  started: boolean;
}

/** The part of the page's window `pageStarted` reads. */
export interface StartWindow {
  readonly location: { readonly pathname: string };
  readonly sessionStorage: Storage;
}

/**
 * D1118: called first by every page's entry (`if (pageStarted(window)) start…`). False, and the page must not start,
 * when the watcher already recorded a failed file (the stylesheet failed but the module loaded: a reload or the line is
 * on its way). Otherwise it tells the watcher the page runs (it then ignores every later `error`), removes the mark so
 * the next failure of this window gets its one reload again, and returns true. No watcher (a unit test, an older
 * page): true. An explicit call, not an import for its effect: the package is `sideEffects: false`.
 */
export function pageStarted(win: StartWindow): boolean {
  const state = (win as unknown as { __hanaLoad?: unknown }).__hanaLoad;
  if (typeof state === 'object' && state !== null) {
    const s = state as LoadState;
    if (s.failed === true) return false;
    s.started = true;
  }
  try {
    win.sessionStorage.removeItem(LOAD_RETRY_KEY);
  } catch {
    // Storage refused: there is no mark to remove (the watcher then never set one).
  }
  return true;
}
