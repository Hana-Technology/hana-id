// The vault's launcher (docs/batch-b-spec.md "Approval flow" step 1, "Login" step 1, "Key export" step 1): one button
// inside the vault iframe, which the SDK shows as a fixed 320×72 px element when the vault emits `ui {launcher:
// 'show'}`. A click on it only opens a Journear Passport window (login, approval, export) from the vault's own browsing context, so
// clickjacking it can't produce a signature: every signature still needs a guarded Approve in that window.
//
// Several things may want the launcher at once (a blocked login popup, queued approvals, an export); they queue as
// intents and the oldest one is shown. A flash ("Signed by Journear Passport under {label}") shows for a few seconds over them.
// D990: a status (the sign-in card's words while the wallet loads) shows when nothing else does, with no click action.
//
// D990, D1009: what is drawn may be a card (`LauncherCard`: a heading, a button's words and, for one card, a short
// note under the heading) instead of the label alone. The label is what the page is told (`ui`): always fixed words. A card has no other kind of content: no
// address, shortened or whole, no chain name and no copy control can be drawn here (quiet sign-in piece 3 removed the
// address lines of D990 step 1b and D997's copy control; a test fails if a line type comes back).
import type { Timers } from './runtime.ts';

/** D990: what the frame draws instead of the label alone. Never sent to the page. */
export interface LauncherCard {
  /** What the card is (`loading`, `almost-ready`, `slow`, `failed`, `stopped`, …), drawn as a data attribute only. */
  state: string;
  heading: string;
  /** One more sentence of fixed words, drawn smaller under the heading (passkey piece 6-5b: "Nothing was moved."). */
  note?: string;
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
 * The launcher button in the vault document. Text goes in with textContent only (labels carry partner strings), and
 * styles are set through the CSSOM (the page's CSP has no inline style). Only trusted clicks open anything.
 *
 * D990, D1009: a card is drawn inside the same button (the whole frame stays the one click target): a heading and,
 * for a failure or a stop, a button's words. Nothing in a card can be selected, copied, dragged or given a context
 * menu.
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
  // heading, once per change. Visually hidden; outside the button so a redraw doesn't repeat it.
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
  button.addEventListener('click', (e) => {
    if (!e.isTrusted || !onClick) return;
    onClick();
  });
  // D990: nothing of a card is copied, cut, selected, dragged or given a menu.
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
    s.textAlign = 'center';
    // A heading and a button's words fit the 72 px frame: 6 + 19 + 6 + 23 + 6 = 60 px. With a note between them the
    // rows are tighter: 3 + 18 + 1 + 15 + 4 + 21 + 3 = 65 px.
    const noted = card.note !== undefined;
    s.padding = noted ? '3px 14px' : '6px 14px';
    const box = doc.createElement('span');
    const b = box.style;
    b.display = 'flex';
    b.flexDirection = 'column';
    b.justifyContent = 'center';
    b.alignItems = 'center';
    b.height = '100%';
    b.gap = noted ? '0' : '6px';
    box.append(el('span', card.heading, { font: `600 15px/${noted ? 18 : 19}px system-ui, -apple-system, "Segoe UI", sans-serif` }));
    if (card.note !== undefined) {
      // The design system's text colour on the ink surface (packages/brand tokens.css --jp-ink-fg).
      const note = el('span', card.note, { font: '400 12px/15px system-ui, -apple-system, "Segoe UI", sans-serif', color: '#ecf2f0' });
      note.style.marginTop = '1px';
      note.style.marginBottom = '4px';
      note.dataset.cardNote = '';
      box.append(note);
    }
    if (card.button) {
      const pill = el('span', card.button, { font: '600 13px/17px system-ui, -apple-system, "Segoe UI", sans-serif', color: '#0b1f1e' });
      const p = pill.style;
      p.background = '#fcfdfd';
      p.borderRadius = '999px';
      p.padding = noted ? '2px 14px' : '3px 14px';
      box.append(pill);
    }
    button.dataset.card = card.state;
    button.replaceChildren(box);
    // Once per heading: a redraw under the same heading doesn't speak over what was just said. A note is spoken with it.
    if (card.heading !== heading) {
      heading = card.heading;
      say(card.note !== undefined ? `${card.heading} ${card.note}` : card.heading, fromHidden);
    }
  };
  return {
    show(label, click, card) {
      const fromHidden = s.display === 'none';
      attach();
      if (card) drawCard(card, fromHidden);
      else {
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
    },
    hide() {
      onClick = null;
      s.display = 'none';
      delete button.dataset.card;
      heading = '';
      say('');
    },
  };
}
