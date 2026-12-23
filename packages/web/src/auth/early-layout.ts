// The approval window while the wallet loads (only with the build's `earlyLayout` on; off, the window says the wait's
// words alone): the window's normal layout, before there is a request. Who is asking, "Your account" with a grey bar,
// grey bars where the request goes, Cancel, a picture of Approve with a spinner, and the wait's words under them.
//
// Nothing here is, or looks like, content of a request: no address (confirmed or not), no amount, no fee, no guess.
// Approve here is a picture: not a button, nothing behind it, hidden from screen readers. Cancel has no guard: the worst
// it does is refuse. The buttons sit at the bottom of the window, here and once the request is in (approval.css
// `.waited`), so nothing moves under the pointer when it arrives; the line under them keeps the space of the guard's
// longest sentence (guard-hint.ts), as the request's own line does.
import type { Dom } from './dom.ts';
import { guardHintTexts } from './guard-hint.ts';
import { reservedLine } from './ui.ts';

export const EARLY_TEXT = Object.freeze({ cancel: 'Cancel', approve: 'Approve', account: 'Your account' });

/**
 * A press on anything new in a window that waited counts only if it began this long after the content arrived (Reject
 * excepted: it is where Cancel was, and does the same thing). Approve has its own, longer guard.
 */
export const NEW_CONTENT_MS = 500;

export interface EarlyLayout {
  readonly el: HTMLElement;
  readonly cancel: HTMLButtonElement;
  /** Changes the line under the buttons. */
  say(text: string): void;
}

/** A still, plain grey bar: `width` is one of approval.css's. */
const bar = (d: Dom, width: 'xs' | 'sm' | 'md' | 'lg'): HTMLElement => d.h('span', { class: `early-bar ${width}` });

/** The spinner in Approve: takes no room of its own (approval.css), so the word stays put when it goes. */
export const approveSpinner = (d: Dom): HTMLElement => d.h('span', { class: 'spin', attrs: { 'aria-hidden': 'true' } });

/** The space the line under the buttons keeps, for a window that waited but has no Approve (a request it can't read). */
export const keptLine = (d: Dom): HTMLElement => reservedLine(d, d.h('p', { class: 'guard-hint muted' }), 'guard-hint-box', guardHintTexts([EARLY_TEXT.approve])).box;

/** A grey header, for a vault that didn't say who is asking (an older one): the same box and height as the real one. */
export const greyHeader = (d: Dom): HTMLElement =>
  d.h(
    'header',
    { class: 'app app-head early-head', attrs: { 'aria-hidden': 'true' } },
    d.h('span', { class: 'app-tile' }),
    d.h('div', { class: 'who' }, d.h('p', { class: 'app-name' }, bar(d, 'md')), d.h('p', { class: 'origin' }, bar(d, 'lg'))),
  );

export function earlyLayout(d: Dom, header: HTMLElement, text: string): EarlyLayout {
  // The words screen readers hear are the page's announcer's (approve-page.ts), so they hear them once.
  const line = d.h('p', { class: 'guard-hint muted', attrs: { 'aria-hidden': 'true' } }, text);
  const kept = reservedLine(d, line, 'guard-hint-box', guardHintTexts([EARLY_TEXT.approve]));
  const cancel = d.h('button', { class: 'secondary jp-btn jp-btn-secondary jp-btn-lg', attrs: { type: 'button', id: 'approve-cancel' } }, EARLY_TEXT.cancel) as HTMLButtonElement;
  const move = (): HTMLElement => d.h('div', { class: 'early-move' }, bar(d, 'sm'), d.h('div', { class: 'early-row' }, d.h('span', { class: 'early-coin' }), bar(d, 'md'), bar(d, 'xs')));
  const el = d.h(
    'section',
    { class: 'panel approve waited' },
    header,
    d.h(
      'div',
      { class: 'early-request', attrs: { 'aria-hidden': 'true' } },
      d.h('dl', { class: 'jp-kv account-facts' }, d.h('dt', {}, EARLY_TEXT.account), d.h('dd', {}, bar(d, 'md')), d.h('dt', {}, bar(d, 'xs')), d.h('dd', {}, bar(d, 'sm'))),
      d.h('p', { class: 'early-title' }, bar(d, 'lg')),
      d.h('div', { class: 'early-box' }, move(), move()),
    ),
    d.h(
      'div',
      { class: 'decide-group' },
      d.h('div', { class: 'actions decide' }, cancel, d.h('span', { class: 'jp-btn jp-btn-primary jp-btn-lg', attrs: { 'aria-hidden': 'true', 'aria-disabled': 'true' } }, approveSpinner(d), EARLY_TEXT.approve)),
      kept.box,
    ),
  );
  return {
    el,
    cancel,
    say: (next) => {
      line.textContent = next;
    },
  };
}
