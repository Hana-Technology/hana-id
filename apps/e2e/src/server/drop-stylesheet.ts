// The network-change spec's dropped stylesheet (D1118, PR 481's review): a real dropped connection on the auth pages'
// stylesheet, which `route.abort` can't stand in for. With a dropped socket Firefox and WebKit (and Chromium at times)
// run the page's module before the stylesheet's `error` arrives; an aborted route fires the error first.
//
// A browser context asks for it with a cookie on the auth origin (DROP_STYLESHEET_COOKIE, value `<id>~<path>~<loads>`,
// tests/network-change.spec.ts): while the context's latest auth document is `<path>` and that path's document has
// been loaded at most `<loads>` times, every stylesheet request of it has its connection destroyed. Other contexts send
// no such cookie and are served as always. The spec removes the cookie before it ends (no Hana origin may keep one).
import { DropConnection, type Handler } from './http.ts';

/** The cookie that asks for the drop. */
export const DROP_STYLESHEET_COOKIE = 'hana-e2e-drop-css';

interface Seen {
  /** The context's latest auth document (its path). */
  last: string;
  /** How many times the rule's path was loaded as a document. */
  loads: number;
  /** The document load whose first stylesheet request was held (DROP_AFTER_MS). */
  held: number;
}

/** The most rules remembered (the oldest are forgotten first): a run has a few dozen at most. */
const MAX_RULES = 1_000;

function ruleOf(cookie: string | null): { id: string; path: string; loads: number } | null {
  if (!cookie) return null;
  for (const part of cookie.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name !== DROP_STYLESHEET_COOKIE) continue;
    const [id, path, loads] = decodeURIComponent(rest.join('=')).split('~');
    const n = Number(loads);
    if (!id || !path?.startsWith('/') || !Number.isSafeInteger(n) || n < 1) return null;
    return { id, path, loads: n };
  }
  return null;
}

/**
 * How long a document load's first chosen stylesheet request is held before its connection drops: long enough for the
 * page's module and its chunks to arrive first, so the module is only waiting for the stylesheet when it fails (as when
 * a network change cuts a page's one slow request). Dropped at once instead, the error comes before the module runs
 * in every engine (seen building this, 2026-12-16), and the gap doesn't show.
 */
export const DROP_AFTER_MS = 500;

const held = () => new Promise<void>((resolve) => setTimeout(resolve, DROP_AFTER_MS));

/** `handler`, with the connection of a context's chosen stylesheet requests dropped (above). */
export function dropStylesheets(handler: Handler): Handler {
  const seen = new Map<string, Seen>();
  return (request, signal) => {
    const rule = request.method === 'GET' ? ruleOf(request.headers.get('cookie')) : null;
    if (rule) {
      const path = new URL(request.url).pathname;
      let s = seen.get(rule.id);
      if (!s) {
        s = { last: '', loads: 0, held: 0 };
        seen.set(rule.id, s);
        if (seen.size > MAX_RULES) seen.delete(seen.keys().next().value as string);
      }
      if (!path.startsWith('/assets/') && (request.headers.get('accept') ?? '').includes('text/html')) {
        s.last = path;
        if (path === rule.path) s.loads += 1;
      } else if (path.startsWith('/assets/') && path.endsWith('.css') && s.last === rule.path && s.loads <= rule.loads) {
        // Only the load's first request is held: Firefox tries a dropped request up to 10 times, at once each time.
        if (s.held === s.loads) throw new DropConnection();
        s.held = s.loads;
        return held().then(() => {
          throw new DropConnection();
        });
      }
    }
    return handler(request, signal);
  };
}
