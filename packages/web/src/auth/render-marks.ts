// Draws a coin's or a network's logo (marks.ts picks it, marks-register.ts holds the picture) on the approval windows.
//
// - The picture is ours, in the page's own script: a `data:` image, which `/approve`'s `img-src` already allows. Nothing
//   is requested for it, and no function here takes an address.
// - The letter is always there, under the logo: a logo switched off, or one that can't be drawn (it is removed), leaves
//   it. The disc's size is the stylesheet's, so nothing moves either way.
// - Decorative: the name beside it is the text (`alt=""`, hidden from screen readers).
// - A window with a red box shows letters, never a bright coin logo beside a warning: from the start, or for good once
//   its test run adds a red line (`lettersOnly`). A network's logo stays.
import type { Dom } from './dom.ts';
import { MARK_ART, type MarkName } from './marks-register.ts';

/** On `.request`: its test run turned it red, so no coin logos in it, whatever a later run shows. */
const LETTERS_ATTR = 'data-letters';

/** A logo, or null: none for it, or switched off. */
function markImage(d: Dom, mark: MarkName | null, cls: string): HTMLImageElement | null {
  const art = mark === null ? null : MARK_ART[mark];
  if (mark === null || art === null) return null;
  const img = d.h('img', { class: `${cls} mark-${mark}`, attrs: { src: `data:image/svg+xml,${encodeURIComponent(art)}`, alt: '', 'aria-hidden': 'true', decoding: 'sync', draggable: 'false' } });
  img.addEventListener('error', () => img.remove(), { once: true });
  return img;
}

/** The round disc beside an amount: the letter, and the coin's logo over it when there is one. `cls`: the token's kind. */
export const tokenDisc = (d: Dom, cls: string, letter: string, mark: MarkName | null): HTMLElement => d.h('span', { class: `tok ${cls}`, attrs: { 'aria-hidden': 'true' } }, letter, markImage(d, mark, 'tok-mark'));

/** The small logo before a network's name, or null (its name alone). */
export const networkMarkEl = (d: Dom, mark: MarkName | null): HTMLElement | null => {
  const img = markImage(d, mark, 'net-mark');
  // Gone with its image: a network's name without a logo has no gap before it.
  const el = img && d.h('span', { class: 'net-plate', attrs: { 'aria-hidden': 'true' } }, img);
  img?.addEventListener('error', () => el?.remove(), { once: true });
  return el;
};

/** Whether the window `el` is in shows letters only: it has a red box, or its test run turned it red. */
export const showsLetters = (el: Element): boolean => {
  const request = el.closest('.request');
  return request !== null && (request.hasAttribute(LETTERS_ATTR) || request.querySelector('.danger-box') !== null);
};

/** The window turned red: its coin logos go, and none is drawn in it again. */
export function lettersOnly(request: Element): void {
  request.setAttribute(LETTERS_ATTR, 'true');
  for (const img of request.querySelectorAll('.tok > img')) img.remove();
}
