// The vault's launcher (docs/batch-b-spec.md "Approval flow" step 1, "Login" step 1, "Key export" step 1): one button
// inside the vault iframe, which the SDK shows as a fixed 320×72 px element when the vault emits `ui {launcher:
// 'show'}`. A click on it only opens a Journear Passport window (login, approval, export) from the vault's own browsing context, so
// clickjacking it can't produce a signature: every signature still needs a guarded Approve in that window.
//
// Several things may want the launcher at once (a blocked login popup, queued approvals, an export); they queue as
// intents and the oldest one is shown. A flash ("Signed by Journear Passport under {label}") shows for a few seconds over them.
// D990: a status (the sign-in card's "Loading your wallet…") shows when nothing else does, with no click action.
//
// D990: what is drawn may be a card (`LauncherCard`: a heading, shortened address lines, a button's words) instead of
// the label alone. The label is what the page is told (`ui`): always fixed words; the card's lines are drawn in the
// frame only and never put in the label.
//
// D997: a card's line may carry a copy control (`LauncherCardLine.copy`): a trusted tap on that line, or a trusted
// press of its own named button (for a keyboard and a screen reader), puts the line's WHOLE address on the clipboard.
// The address is never drawn (the line keeps its shortened form), never put in the label or an attribute, and exists
// in the document only for the moment of the copy. Which line a tap is on is read from where the lines ARE at that
// moment (never from a position worked out earlier): a tap can never copy another line's address.
// The frame has no `allow` attribute in any released SDK, so Chromium refuses `navigator.clipboard` in it (checked
// 2026-12-09): the copy is `document.execCommand('copy')` on a selected off-screen field, which Chromium, Firefox and
// WebKit all allow in a cross-site frame within a trusted click; the async clipboard is only the fallback.
import type { Timers } from './runtime.ts';

/** One line of a card: a chain's plain name, a shortened address, its mark ("Still loading"), and what a screen reader says. */
export interface LauncherCardLine {
  /** The chain's key (`stellar`, `evm`, `near`), drawn as a data attribute only. */
  chain: string;
  name: string;
  short: string;
  mark: string | null;
  spoken: string;
  /**
   * D997: the line's copy control. `text` is the whole address a trusted click on the line copies; `label` what a
   * screen reader hears for the control; `copiedSpoken` what it hears after a copy; `onCopied` runs once it is on the
   * clipboard.
   */
  copy?: { readonly text: string; readonly label: string; readonly copiedSpoken: string; onCopied(): void };
}

/** D990: what the frame draws instead of the label alone. Never sent to the page. */
export interface LauncherCard {
  /** What the card is (`loading`, `ready`, `failed`, …), drawn as a data attribute only. */
  state: string;
  heading: string;
  lines?: readonly LauncherCardLine[];
  /** A button's words drawn under the heading (the whole frame is the click target). */
  button?: string;
}

export interface LauncherView {
  /** Shows the button with `label` (or `card`); `onClick` is null for a flash or a status (the click does nothing). */
  show(label: string, onClick: (() => void) | null, card?: LauncherCard): void;
  hide(): void;
}

export interface LauncherHandle {
  /** Removes the intent (idempotent). */
  remove(): void;
  setLabel(label: string): void;
}

interface Intent {
  label: string;
  onClick: () => void;
  card?: LauncherCard;
}

export const LABEL_MAX = 80;
const clip = (label: string): string => (label.length > LABEL_MAX ? `${label.slice(0, LABEL_MAX - 1)}…` : label);

export class Launcher {
  private readonly intents: Intent[] = [];
  private flashLabel: string | null = null;
  private flashCard: LauncherCard | undefined;
  private statusShown: { label: string; card?: LauncherCard } | null = null;
  private flashTimer: unknown = null;
  private shown: string | null = null;
  private shownClickable = false;

  constructor(
    private readonly view: LauncherView,
    /** `clickable`: whether what is shown has a click action (false for a flash, and when hidden). */
    private readonly emit: (ui: { launcher: 'show' | 'hide'; label: string; clickable: boolean }) => void,
    private readonly timers: Timers,
  ) {}

  push(label: string, onClick: () => void, card?: LauncherCard): LauncherHandle {
    const intent: Intent = { label: clip(label), onClick, ...(card ? { card } : {}) };
    this.intents.push(intent);
    this.render();
    return {
      remove: () => {
        const i = this.intents.indexOf(intent);
        if (i >= 0) {
          this.intents.splice(i, 1);
          this.render();
        }
      },
      setLabel: (l: string) => {
        intent.label = clip(l);
        this.render();
      },
    };
  }

  /** Shows `label` for `ms` without a click action, then whatever was there before. */
  flash(label: string, ms: number, card?: LauncherCard): void {
    if (this.flashTimer !== null) this.timers.clearTimeout(this.flashTimer);
    this.flashLabel = clip(label);
    this.flashCard = card;
    this.flashTimer = this.timers.setTimeout(() => {
      this.flashLabel = null;
      this.flashCard = undefined;
      this.flashTimer = null;
      this.render();
    }, ms);
    this.render();
  }

  /**
   * D990: shows `label` (or `card`) with no click action whenever no flash and no intent shows; null takes it away.
   * The same label again with another card redraws without telling the page again.
   */
  status(label: string | null, card?: LauncherCard): void {
    this.statusShown = label === null ? null : { label: clip(label), ...(card ? { card } : {}) };
    this.render();
  }

  /** The label on show, or null when hidden (tests and status). */
  get label(): string | null {
    return this.shown;
  }

  private render(): void {
    const head = this.intents[0];
    if (this.flashLabel !== null) {
      this.draw(this.flashLabel, null, this.flashCard);
      this.announce(this.flashLabel, false);
    } else if (head) {
      this.draw(
        head.label,
        () => {
          // Re-read the head at click time: it is the intent on show.
          const current = this.intents[0];
          if (current) current.onClick();
        },
        head.card,
      );
      this.announce(head.label, true);
    } else if (this.statusShown) {
      this.draw(this.statusShown.label, null, this.statusShown.card);
      this.announce(this.statusShown.label, false);
    } else {
      this.view.hide();
      if (this.shown !== null) {
        this.shown = null;
        this.shownClickable = false;
        this.emit({ launcher: 'hide', label: '', clickable: false });
      }
    }
  }

  private draw(label: string, onClick: (() => void) | null, card: LauncherCard | undefined): void {
    if (card) this.view.show(label, onClick, card);
    else this.view.show(label, onClick);
  }

  /** Once per change: the same label shown again (a second flash of it) announces nothing. */
  private announce(label: string, clickable: boolean): void {
    if (this.shown === label && this.shownClickable === clickable) return;
    this.shown = label;
    this.shownClickable = clickable;
    this.emit({ launcher: 'show', label, clickable });
  }
}

/**
 * D997: puts `text` on the clipboard from inside a trusted click; `done(true)` once it is there. `execCommand('copy')`
 * on a selected off-screen field first (it needs no permissions policy, so it works in the vault's cross-site frame
 * with every released SDK); the async clipboard API only when that fails. The field is removed at once.
 */
export function copyText(doc: Document, text: string, done: (ok: boolean) => void): void {
  let ok = false;
  try {
    const field = doc.createElement('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.setAttribute('aria-hidden', 'true');
    field.tabIndex = -1;
    const f = field.style;
    f.position = 'fixed';
    f.left = '-9999px';
    f.top = '0';
    f.opacity = '0';
    // 16 px: iOS zooms the page on a focused field with smaller text.
    f.fontSize = '16px';
    doc.body.append(field);
    try {
      field.select();
      field.setSelectionRange(0, text.length);
      ok = doc.execCommand('copy') === true;
    } finally {
      field.remove();
    }
  } catch {
    ok = false;
  }
  if (ok) return void done(true);
  try {
    const clipboard = doc.defaultView?.navigator?.clipboard;
    if (!clipboard) return void done(false);
    clipboard.writeText(text).then(
      () => done(true),
      () => done(false),
    );
  } catch {
    done(false);
  }
}

/** D990: the ink surface's muted text (tokens.css --jp-gray-4 on ink), for the card's chain names and marks. */
const CARD_MUTED = '#a9bab8';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

/**
 * The launcher button in the vault document. Text goes in with textContent only (labels carry partner strings), and
 * styles are set through the CSSOM (the page's CSP has no inline style). Only trusted clicks open anything.
 *
 * D990: a card is drawn inside the same button (the whole frame stays the one click target): a heading, up to three
 * address lines in compact rows (the chain's name, the shortened address, its mark), or a button's words. Nothing in a
 * card can be selected, copied, dragged or given a context menu; each line's visible parts are hidden from screen
 * readers, which hear its spoken form (the two ends only).
 *
 * D997: while a card has a line with a copy control, a transparent zone (`.jp-card-copy-zone`) lies over the frame and
 * each such line has a second, real button (`.jp-card-copy`, outside the first, visually hidden, named for a screen
 * reader): the only ways anything of a card reaches the clipboard, and only in a trusted click.
 */
/**
 * D990: how long after the frame shows from hidden the live status gets its first words: the SDK shows the iframe on the
 * same `ui` event, and many screen readers skip a live region filled while its frame was still hidden.
 */
export const LIVE_FIRST_DELAY_MS = 200;

export function domLauncherView(doc: Document, timers: Pick<Timers, 'setTimeout' | 'clearTimeout'> = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) }): LauncherView {
  const button = doc.createElement('button');
  button.type = 'button';
  const s = button.style;
  s.position = 'fixed';
  s.inset = '0';
  s.width = '100%';
  s.height = '100%';
  s.margin = '0';
  s.border = '0';
  s.borderRadius = '12px';
  // Journear's ink surface, the design system's "Secured by" badge and banner colours (packages/brand tokens.css
  // --jp-ink-surface, --jp-ink-border and --jp-gray-0, D765): the same in a light or a dark host page, so the button
  // reads as Journear Passport's, not the app's. The system font on purpose: the vault loads no font file (its bundle
  // and its one request stay as they are).
  s.background = '#0b1f1e';
  s.boxShadow = 'inset 0 0 0 1px #223634';
  s.color = '#fcfdfd';
  s.font = '600 16px system-ui, -apple-system, "Segoe UI", sans-serif';
  s.cursor = 'pointer';
  s.display = 'none';
  s.userSelect = 'none';
  s.setProperty('-webkit-user-select', 'none');
  s.overflow = 'hidden';
  s.boxSizing = 'border-box';
  // D990: what a screen reader hears once the sign-in window has gone (focus is back in the partner's page): a card's
  // heading, once per change, never its lines. Visually hidden; outside the button so a redraw doesn't repeat it.
  const live = doc.createElement('div');
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  live.className = 'jp-card-live';
  let spoken = '';
  /** The card heading last spoken (empty: no card on show). */
  let heading = '';
  let liveTimer: unknown = null;
  let onClick: (() => void) | null = null;
  button.className = 'jp-launcher';
  /**
   * D997: the copy controls on show, each with its line and what copies it; and the chain to focus again after a
   * redraw (only when its own button was pressed: a tap moves no focus).
   */
  let copies: { hit: HTMLButtonElement; row: HTMLElement; run(fromHit: boolean): void }[] = [];
  let refocus: string | null = null;
  /**
   * The zone over the frame while a line offers the copy: a trusted tap is given to the line under it, found from
   * where the lines are at that moment. Nothing is positioned ahead of time, so a frame that was hidden, resized or
   * redrawn since can never make a tap copy another line's address.
   */
  const zone = doc.createElement('div');
  zone.className = 'jp-card-copy-zone';
  zone.setAttribute('aria-hidden', 'true');
  const z = zone.style;
  z.position = 'fixed';
  z.inset = '0';
  z.background = 'transparent';
  const under = (x: number, y: number) =>
    copies.find(({ row }) => {
      // A line with no box (nothing laid out: the frame hidden) holds no point.
      const r = row.getBoundingClientRect();
      return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
    });
  zone.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const line = under(e.clientX, e.clientY);
    // Anywhere else the tap is the launcher's own, as if the zone were not there.
    if (line) line.run(false);
    else onClick?.();
  });
  zone.addEventListener('mousemove', (e) => {
    z.cursor = under(e.clientX, e.clientY) || onClick ? 'pointer' : 'default';
  });
  const clearCopies = (): void => {
    for (const c of copies) c.hit.remove();
    copies = [];
    zone.remove();
  };
  /** Attaches the controls of the card just drawn: each line's own button, then the zone over the frame. */
  const attachCopies = (): void => {
    for (const { hit } of copies) {
      if (!hit.isConnected) doc.body?.append(hit);
      if (refocus !== null && hit.dataset.chain === refocus) hit.focus();
    }
    if (copies.length > 0 && !zone.isConnected) doc.body?.append(zone);
    refocus = null;
  };
  button.addEventListener('click', (e) => {
    if (!e.isTrusted || !onClick) return;
    onClick();
  });
  // D990: a card's addresses are never copied, cut, selected, dragged or given a menu.
  for (const type of ['copy', 'cut', 'contextmenu', 'selectstart', 'dragstart']) button.addEventListener(type, (ev) => ev.preventDefault());
  const attach = () => {
    if (!button.isConnected) doc.body?.append(button);
    if (!live.isConnected) doc.body?.append(live);
  };
  /** `fromHidden`: the frame was hidden before this show (its first words wait LIVE_FIRST_DELAY_MS). */
  const say = (text: string, fromHidden = false): void => {
    if (text === spoken) return;
    spoken = text;
    if (liveTimer !== null) timers.clearTimeout(liveTimer);
    liveTimer = null;
    if (text !== '' && fromHidden) {
      live.textContent = '';
      liveTimer = timers.setTimeout(() => {
        liveTimer = null;
        live.textContent = text;
      }, LIVE_FIRST_DELAY_MS);
      return;
    }
    live.textContent = text;
  };
  const el = (tag: string, text: string | null, style: Partial<Record<'font' | 'color' | 'lineHeight' | 'whiteSpace' | 'overflow' | 'textOverflow', string>>): HTMLElement => {
    const e = doc.createElement(tag);
    if (text !== null) e.textContent = text;
    for (const [k, v] of Object.entries(style)) (e.style as unknown as Record<string, string>)[k] = v as string;
    return e;
  };
  const srOnly = (e: HTMLElement): HTMLElement => {
    const t = e.style;
    t.position = 'absolute';
    t.width = '1px';
    t.height = '1px';
    t.overflow = 'hidden';
    t.clip = 'rect(0 0 0 0)';
    t.whiteSpace = 'nowrap';
    return e;
  };
  srOnly(live);
  const drawCard = (card: LauncherCard, fromHidden: boolean): void => {
    const lines = card.lines ?? [];
    clearCopies();
    s.textAlign = lines.length > 0 ? 'left' : 'center';
    const small = lines.length >= 3;
    // Three lines fit the 72 px frame: 4 + 16 + 3 × 15 + 4 = 69 px (no gap between rows).
    s.padding = small ? '4px 14px' : lines.length > 0 ? '5px 14px' : '6px 14px';
    const box = doc.createElement('span');
    const b = box.style;
    b.display = 'flex';
    b.flexDirection = 'column';
    b.justifyContent = 'center';
    b.alignItems = lines.length > 0 ? 'stretch' : 'center';
    b.height = '100%';
    b.gap = small ? '0px' : lines.length > 0 ? '1px' : '6px';
    box.append(el('span', card.heading, { font: lines.length > 0 ? `600 ${small ? 13 : 14}px/${small ? 16 : 18}px system-ui, -apple-system, "Segoe UI", sans-serif` : '600 15px/19px system-ui, -apple-system, "Segoe UI", sans-serif' }));
    for (const l of lines) {
      const row = doc.createElement('span');
      const r = row.style;
      r.display = 'flex';
      r.alignItems = 'baseline';
      r.gap = '8px';
      r.whiteSpace = 'nowrap';
      const size = small ? 12 : 13;
      const lh = small ? 15 : 17;
      const seen = doc.createElement('span');
      seen.setAttribute('aria-hidden', 'true');
      seen.style.display = 'contents';
      const name = el('span', l.name, { font: `400 ${size}px/${lh}px system-ui, -apple-system, "Segoe UI", sans-serif`, color: CARD_MUTED });
      name.style.minWidth = '96px';
      seen.append(name, el('span', l.short, { font: `500 ${size}px/${lh}px ${MONO}` }));
      const copy = l.copy;
      if (l.mark && copy) {
        // D997: the control's word, in the card's own ink (not muted) and underlined, as a thing to tap.
        const word = el('span', l.mark, { font: `600 ${size - 1}px/${lh}px system-ui, -apple-system, "Segoe UI", sans-serif` });
        word.style.textDecoration = 'underline';
        word.className = 'jp-card-copy-word';
        seen.append(word);
      } else if (l.mark) seen.append(el('span', `· ${l.mark}`, { font: `400 ${size - 1}px/${lh}px system-ui, -apple-system, "Segoe UI", sans-serif`, color: CARD_MUTED }));
      row.append(seen, srOnly(el('span', l.spoken, {})));
      row.dataset.chain = l.chain;
      row.className = 'jp-card-line';
      box.append(row);
      if (copy) {
        // The line's own button: for a keyboard and a screen reader. Visually hidden (the line is what the eye sees
        // and a finger taps); the line is outlined while it has the focus.
        const hit = doc.createElement('button');
        hit.type = 'button';
        hit.className = 'jp-card-copy';
        hit.dataset.chain = l.chain;
        hit.setAttribute('aria-label', copy.label);
        srOnly(hit);
        const h = hit.style;
        h.margin = '0';
        h.padding = '0';
        h.border = '0';
        hit.addEventListener('focus', () => {
          r.outline = '1px solid #fcfdfd';
          r.outlineOffset = '-1px';
          r.borderRadius = '3px';
        });
        hit.addEventListener('blur', () => {
          r.outline = '';
        });
        const run = (fromHit: boolean): void =>
          copyText(doc, copy.text, (ok) => {
            if (!ok) return;
            // The redraw `onCopied` causes replaces this control: the new one for the chain takes the focus back.
            refocus = fromHit ? l.chain : null;
            // Said each time, a second copy of the same line too (the status is emptied first, so its text changes).
            say('');
            say(copy.copiedSpoken);
            copy.onCopied();
            refocus = null;
          });
        hit.addEventListener('click', (e) => {
          if (e.isTrusted) run(true);
        });
        copies.push({ hit, row, run });
      }
    }
    if (card.button) {
      const pill = el('span', card.button, { font: '600 13px/17px system-ui, -apple-system, "Segoe UI", sans-serif', color: '#0b1f1e' });
      const p = pill.style;
      p.background = '#fcfdfd';
      p.borderRadius = '999px';
      p.padding = '3px 14px';
      box.append(pill);
    }
    button.dataset.card = card.state;
    button.replaceChildren(box);
    // Once per heading: a redraw under the same heading (a line's "Copied", D997) doesn't speak over what was just said.
    if (card.heading !== heading) {
      heading = card.heading;
      say(card.heading, fromHidden);
    }
  };
  return {
    show(label, click, card) {
      const fromHidden = s.display === 'none';
      attach();
      if (card) drawCard(card, fromHidden);
      else {
        clearCopies();
        s.textAlign = 'center';
        s.padding = '';
        delete button.dataset.card;
        button.textContent = label;
        heading = '';
        say('');
      }
      onClick = click;
      button.disabled = click === null;
      s.cursor = click === null ? 'default' : 'pointer';
      s.display = 'block';
      attachCopies();
    },
    hide() {
      clearCopies();
      onClick = null;
      s.display = 'none';
      delete button.dataset.card;
      heading = '';
      say('');
    },
  };
}
