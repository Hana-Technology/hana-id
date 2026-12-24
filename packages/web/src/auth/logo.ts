// The app's logo beside its name on the auth pages (batch C11; docs/batch-c-spec.md "Other app settings, name and
// logo"). Shown only from the files origin this build pins (core logoUrlOn), which is also the only other origin in
// these pages' `img-src` (pages.ts imgSources; the Worker's header policy matches). Decorative: `alt=""` (the name
// beside it is the text), and an image that fails to load is removed, so a missing logo leaves the name alone.
import { logoUrlOn } from '@hana-id/core';
import type { HanaEnv } from '../hana-env.ts';
import type { Dom } from './dom.ts';
import { icon } from './ui.ts';

/** The logo's size on screen, in CSS pixels (the stored PNG is 256 × 256). */
export const LOGO_PX = 32;

/** An `<img>` for the app's logo, or null when there is none to show (no logo, another origin, no files origin). */
export function appLogo(d: Dom, env: Pick<HanaEnv, 'filesOrigin'>, logoUrl: unknown): HTMLImageElement | null {
  const src = logoUrlOn(env.filesOrigin, logoUrl);
  if (!src) return null;
  const img = d.h('img', {
    class: 'app-logo',
    attrs: { src, alt: '', width: String(LOGO_PX), height: String(LOGO_PX), referrerpolicy: 'no-referrer', decoding: 'async' },
  });
  img.addEventListener('error', () => img.remove(), { once: true });
  return img;
}

/**
 * D974's second pass: the app's tile in a request window's header. Its first letter on a neutral tile (never the
 * brand's colours, and only a letter or digit: anything else, or a name the window doesn't show, is a plain app mark),
 * with the logo over it when there is one to show; a logo that fails to load is removed and the letter stays. The
 * tile's size, shape and place are the page's (approval.css `.app-tile`), never the logo's: a partner's image can't
 * grow, move or take another shape there. Decorative: the name beside it is the text.
 */
export function appTile(d: Dom, env: Pick<HanaEnv, 'filesOrigin'>, logoUrl: unknown, appName: string): HTMLElement {
  const letter = tileLetter(appName);
  return d.h('span', { class: letter ? 'app-tile' : 'app-tile no-letter', attrs: { 'aria-hidden': 'true' } }, letter ?? icon(d, 'wallet'), appLogo(d, env, logoUrl));
}

const tileLetter = (appName: string): string | null => {
  const first = Array.from(appName.trim())[0] ?? '';
  return /^[\p{L}\p{N}]$/u.test(first) ? first.toLocaleUpperCase('en') : null;
};

/**
 * The same tile for the boxes that say who is asking in a sentence ("Signing in to {App} at …": sign-in, email,
 * automatic approvals, export, sharing; css/base.css `[data-tile]`). Its letter is drawn by the stylesheet, from
 * `data-letter`, so the box's text, copied or read out, stays the sentence. With the build's `logos` off: the app's logo
 * alone, or nothing, as before the tile.
 */
export function askerTile(d: Dom, env: Pick<HanaEnv, 'filesOrigin' | 'logos'>, logoUrl: unknown, appName: string): HTMLElement | null {
  if (env.logos !== true) return appLogo(d, env, logoUrl);
  const letter = tileLetter(appName);
  return d.h('span', { class: letter ? 'app-tile' : 'app-tile no-letter', attrs: { 'aria-hidden': 'true', ...(letter ? { 'data-letter': letter } : {}) } }, letter ? null : icon(d, 'wallet'), appLogo(d, env, logoUrl));
}
