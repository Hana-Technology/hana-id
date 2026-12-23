// The approval window's test-run slot (D976 phase 2): one fixed place, right after the exact "What changes" card (or
// where it would be), that holds in turn the loading line, then either the "Test run" card (marked "Estimate") or one
// quiet line saying the test run couldn't be done. Everything in it comes from core's `previewView` (rows and line
// CODES); the words are here (PREVIEW_TEXT, each one shown to the Tech Lead before it ships).
//
// The rules it keeps (each a test in test/auth/approval-preview.test.ts):
//   - it only adds: nothing above or below the slot changes when it fills, and the window's own warnings are never
//     touched (the slot is a box of its own; its warnings are inside it, at its top);
//   - every row is visibly an estimate: inside `.preview-card[data-basis=estimate]`, under the "Estimate" tag and the
//     card's first line, each row's name for screen readers starting "Estimate:";
//   - "nothing found" only where the view is complete, and worded as no coin or token movement seen in the test run,
//     never as "safe" or "nothing changes" (D976's phase 1 note);
//   - a token's name and decimals only from Journear's list (the view's `listed`), said as "on Journear's list", never
//     with the exact card's check mark or "checked by" (the amount is an estimate: two bad providers or a contract that
//     behaves differently under test could show a fake one); any other token is "Unlisted token" in units, its
//     contract written out whole once on the window (D859);
//   - every outflow in view, each unlisted one with its contract; at most IN_VIEW_INFLOWS inflows in view, with no
//     contract rows (a screen-reader pointer instead); past that the unlisted ones are one summary row that looks like
//     many (FOLD_VARIANT), and every inflow is listed again in the folded details, in a card of its own (also marked
//     "Estimate"), each unlisted one with its contract there. So a run with many tokens arriving keeps the window's
//     facts ("Your account", "Network", the fee) on its first screen (review of PR 265; which token leaves is what
//     matters, so outflows keep their contracts in view);
//   - "You send" and "You get" rows name no recipient: a balance difference says what left or arrived, not where to;
//   - "You allow" rows (D976 phase 3: a permission the test run gives or enlarges, read from the contract's state) are
//     always in view, like outflows, each followed by its token's or collection's contract when it isn't a listed token
//     and by who may take it ("Who can spend it", "Who can take them"), whole once on the window (D859);
//     except allowances on unlisted tokens the user doesn't have: two or more of those are one summary row (review L3
//     of PR 270 and the Tech Lead's note on it), all of them listed with their contracts in the folded details;
//   - a group of more than one ("You allow" always, "You get" when folded) says its whole count beside its title;
//   - a permission beside a "maybe more" card, which names none, is the red "more_allowed" line, first;
//   - D976 phase 4 (D1076): a collectible is a row in the exact card's look and words: the "#" disc, "Collectible",
//     "Item 42" and "Not on Journear’s list" (a real name only from Journear's list), "−1 item", then the row naming its
//     collection (once after that collection's rows, the address whole once on the window, D859). Leaving, every one in
//     view; arriving, like a token (collectibles last; past IN_VIEW_INFLOWS in the summary row and the folded card). An
//     item number longer than ITEM_DIGITS is its first 6 and last 4 digits in view, whole once in the folded details.
//     A collectible row never shows anything a collection says about itself: no picture, name or link is ever fetched
//     or drawn (decision D1; `/approve`'s `img-src` allows `data:`, so the rule is here, and tested);
//   - the only pictures are Journear's own logos of the coins on its list, picked by network and address (marks.ts), and
//     none beside a red line. A bridge's copy or a wrapped coin says so in its name ("Bridged USDT"), and is never "Real".
//   - D976 phase 5 (D1096), a window whose exact card already says what moves: the slot starts empty and hidden (no
//     loading line) and stays so unless the test run did more than the card says (the red line, the card with its
//     rows under it, as above), would fail, involved too many items, didn't agree, or couldn't be done because of the
//     transaction itself (the amber "couldn't try this out first" line, alone: no card, since nothing was tried).
// Every string reaches the page as text (dom.ts), the failing contract's own words included (the fold only).
import type { TokenNetwork } from '@hana-id/core';
import { checksumAddress, displayUnits, groupDigits, parseHex0x, shortId } from '@hana-id/core/decode';
import type { EstimatedMovement, EstimatedPermission, PreviewLine, PreviewLineCode, PreviewView } from '@hana-id/core/evm-preview';
import { BRAND } from '@hana-id/brand';
import { APP_IN_LINE } from '../app-name.ts';
import { type Child, type Dom, appWords, row, rows } from '../dom.ts';
import { type TokenFace, coinMark, faceName, isCopy, tokenFace } from '../marks.ts';
import type { MarkName } from '../marks-register.ts';
import { DETAILS_LABELS, MOVE_TEXT, fullId } from '../render-approval.ts';
import { showsLetters, tokenDisc } from '../render-marks.ts';
import { alert } from '../ui.ts';

/** "Journear couldn't try this out first.": the quiet line, and the lead of the amber one when the transaction stopped the run. */
const COULDNT_TRY = `${BRAND.company} couldn’t try this out first.`;
/** The window's own ending for an amber line (core summary.ts RISK_END's warning): "Approve only if you expected this from {App}." */
const EXPECTED_FROM = (app: Child): Child[] => ['Approve only if you expected this from ', app, '.'];

/**
 * Every string the slot shows (D976 phase 2; [needs the Tech Lead's ok]). A line with a bold lead has `lead` (its
 * first sentence, in bold) and `rest`; `{App}` is the app's name as the window shows it, "this app" when it shows none.
 */
export const PREVIEW_TEXT = Object.freeze({
  /** The card's heading and its tag. */
  title: 'Test run',
  tag: 'Estimate',
  /** The card's first line, always shown with it. */
  intro: `${BRAND.company} tried this just now without sending it. The real result can differ.`,
  /** While the test run runs (role=status). */
  loading: 'Checking what this would do…',
  /** While Approve's re-check runs (decision 5 of D976; role=status). */
  rechecking: 'Checking it again before you approve…',
  /** The test run couldn't be done (timeout, a provider down or refusing, one provider only): quiet, not a warning. */
  unavailable: COULDNT_TRY,
  /**
   * A complete test run that moved none of the user's coins or tokens (only then). Quiet. Scoped to the test run and
   * to coins and tokens, so it can't read as an answer to the window's red box.
   */
  nothingFound: 'In the test run none of your coins or tokens moved, apart from the network fee. It can’t see every kind of change.',
  /**
   * A listed token's line under its name, in the estimate card (no check mark: the exact card keeps its own); since
   * phase 4 also a listed collection's, by its name on the list.
   */
  listed: (symbol: string) => `Real ${symbol} (on ${BRAND.company}’s list)`,
  /** Under a bridge's copy or a wrapped coin ("Bridged USDT", "Wrapped ETH"): on the list, never "Real". */
  listedCopy: `On ${BRAND.company}’s list`,
  /**
   * The Tech Lead's note on p3-6 (2026-12-09): a group's whole count, in a small pill beside its title ("You allow ·
   * 18 tokens"): "tokens" when each is a different token, "collections" likewise, else "permissions"; arrivals with the
   * coin among them are "coins and tokens".
   */
  groupCount: (n: number, noun: 'tokens' | 'collections' | 'permissions' | 'coins and tokens' | 'items') => `${n} ${noun}`,
  /** The summary row of the folded allowances: its main line ("more" when one of them is in view above it). */
  foldedAllowed: (n: number, more: boolean) => `${n} ${more ? 'more ' : ''}unlisted tokens`,
  /** Under it. */
  foldedAllowedSub: `Not on ${BRAND.company}’s list · you don’t have any of them`,
  /**
   * Its amount when none of them has a limit: "No limit" over this (shorter than a row's "all of it, now or later",
   * so the row's name keeps its line at 403 px; each row in the folded details still says it).
   */
  noLimitAll: 'on all of them',
  /** Its amount when some of them have no limit and some do: "No limit" over this. */
  noLimitSome: 'on some of them',
  /** Its amount when every one is limited to the same number of units: "up to" over this. */
  each: (amount: string) => `${amount} each`,
  /** Its amount when every one is limited, to different amounts. */
  limitedDiffer: { main: 'Limited', small: 'a different amount on each' },
  /** Its words for screen readers (the row is a button): how much, then which. */
  foldedAllowedName: (how: 'all' | 'some' | 'differ' | { each: string }, tokens: string) =>
    `Estimate: ${MOVE_TEXT.allow} ${how === 'all' ? 'no limit on' : how === 'some' ? 'no limit on some of' : how === 'differ' ? 'a different limit on each of' : `up to ${how.each} each on`} ${tokens} you don’t have; all listed under “${DETAILS_LABELS.show}”`,
  /**
   * The summary row of the folded arrivals: its main line. Phase 4 (W2 of D1076): with a collectible among them,
   * "15 more items" ("item" for one).
   */
  foldedArriving: (n: number, more: boolean, unlisted: boolean, coin: boolean, items = false) =>
    items ? `${n} ${more ? 'more ' : ''}${n === 1 ? 'item' : 'items'}` : `${n} ${more ? 'more ' : ''}${unlisted ? 'unlisted ' : ''}${coin ? 'coins and tokens' : n === 1 ? 'token' : 'tokens'}`,
  /** Under it, when only some of them are unlisted. */
  someUnlisted: `Some not on ${BRAND.company}’s list`,
  /** Its words for screen readers. */
  foldedArrivingName: (what: string, someUnlisted: boolean) => `Estimate: ${MOVE_TEXT.in} ${what}${someUnlisted ? `, some not on ${BRAND.company}’s list` : ''}; all listed under “${DETAILS_LABELS.show}”`,
  /** On a summary row: what pressing it does (it opens the folded details at their card), with a chevron. */
  seeAll: (n: number) => `See all ${n}`,
  /** The heading of the folded details' card: every inflow again, each unlisted one with its contract. */
  moreTitle: 'Test run: everything arriving',
  /** For screen readers, on an arriving unlisted token's row in view: where its address (contract) is written out. */
  addressIn: (where: 'fold' | 'below' | 'above') => (where === 'fold' ? `Its address is under “${DETAILS_LABELS.show}”.` : `Its address is written out ${where}.`),
  /** Before every row's name for screen readers. */
  rowPrefix: 'Estimate: ',
  /** The row under an unlisted token's rows: its contract, written out whole. */
  token: 'Token',
  /** D976 phase 3: the row under a collection permission: the collection's contract (phase 4: under a collectible's rows too). */
  collection: 'Collection',
  /**
   * D976 phase 4, for screen readers, on a collectible row whose item number is shortened in view: where it is whole
   * (the Tech Lead's choice, 2026-12-15, D1076).
   */
  itemIn: `Full number under “${DETAILS_LABELS.show}”.`,
  /**
   * D976 phase 3: under a permission given through Permit2 (the exact card's "through Permit2"), said plainly first
   * (review of PR 270: the name alone is jargon), the name after it so it can be looked up.
   */
  viaPermit2: 'Through a shared permission service (Permit2)',
  /** The heading of the folded details' card for those permissions (all of them, with their addresses). */
  moreAllowedTitle: 'Test run: allowed on tokens you don’t have',
  /** For screen readers, on such a permission's row in view (V2's sample row): where its addresses are written out. */
  allowIn: `Its token and who can spend it are under “${DETAILS_LABELS.show}”.`,
  /** The folded details: the failing contract's own words. */
  reason: 'Why it would fail, in the program’s own words:',
  /** The warning lines, by code. */
  lines: Object.freeze({
    more_leaving: { lead: 'The test run shows more leaving your account than this request says.', rest: 'If you’re not sure, reject it.' },
    /** D976 phase 3: a permission the test run gives, beside a "maybe more" card (which names none). */
    more_allowed: { lead: 'The test run shows this also lets someone take your tokens or collectibles, which this request doesn’t say.', rest: 'If you’re not sure, reject it.' },
    would_fail: { lead: 'This would fail if sent now.', rest: (app: Child) => ['You may still pay the network fee. Approve only if you expected this from ', app, '.'] },
    // Review L1 of PR 270: not harmless: an app holding the signed transaction can send it once the account has funds.
    would_fail_funds: {
      lead: 'This would fail if sent now.',
      rest: (symbol: string, app: Child) => [`Your account doesn’t have enough ${symbol} for it and its fee. It could still go through later, so approve only if you expected this from `, app, '.'],
    },
    disagree: { lead: `${BRAND.company}’s two test runs didn’t agree.`, rest: (app: Child) => ['No estimate is shown. Approve only if you expected this from ', app, '.'] },
    // W4 of D1076: "items" (tokens, permissions and collectibles alike).
    too_many: { lead: `The test run involved more items than ${BRAND.company} can list.`, rest: 'No estimate is shown.' },
    not_measured: { lead: 'This test run may not show everything.', rest: `It may miss other changes, such as a permission or a collectible, that ${BRAND.company} can’t list.` },
    changed: { lead: 'This changed since you opened it.', rest: 'Check the test run again before you approve.' },
    /**
     * D976 phase 5 (D1096, the Tech Lead 2026-12-16): beside a card that says exactly what moves, the transaction itself
     * stopped the test run (an app or a contract can force that). Amber, alone in the slot. Two sentences the window
     * already has, joined: the quiet line's, and the amber lines' ending.
     */
    not_tried: { lead: COULDNT_TRY, rest: EXPECTED_FROM },
  }),
});

/** What the slot is told besides the view: the app's name (`''`: not shown) and the chain's coin. */
export interface PreviewSlotContext {
  readonly appName: string;
  readonly nativeSymbol: string;
  /** The network the request is on: which logo and name a listed token gets (marks.ts). Absent: letters and symbols. */
  readonly tokenNetwork?: TokenNetwork;
  /**
   * A summary row's button moved the page (it opened the details and scrolled to its card): the page restarts the
   * Approve guard, so a double-click's second click can't land on Approve if the jump brought it under the pointer
   * (review L1 of PR 270's note round).
   */
  readonly onJump?: () => void;
  /**
   * D976 phase 5: the slot of a window whose exact card already says what moves: it starts empty and hidden (no
   * loading line), and shows only what the test run's view says.
   */
  readonly quiet?: boolean;
}

/** What the rows are drawn with: the network their tokens are on, and whether the window shows letters only (red). */
interface RowLook {
  readonly net: TokenNetwork | null;
  readonly letters: boolean;
}

/** How a listed token is shown (its name and its logo), by its id on the request's network; null for anything else. */
const faceOf = (t: EstimatedMovement['token'] | EstimatedPermission['token'], net: TokenNetwork | null): TokenFace | null => (t.kind === 'listed' ? tokenFace(net, t.id) : null);

/** The logo on a row's disc, or null for its letter: never on a window with a red box. */
const markOf = (t: EstimatedMovement['token'] | EstimatedPermission['token'], look: RowLook): MarkName | null =>
  look.letters ? null : t.kind === 'native' ? coinMark(look.net, t.symbol) : (faceOf(t, look.net)?.mark ?? null);

/** The line under a listed token's name. */
const listedLine = (d: Dom, symbol: string, face: TokenFace | null): HTMLElement => d.h('span', { class: 'move-sub' }, isCopy(face) ? PREVIEW_TEXT.listedCopy : PREVIEW_TEXT.listed(symbol));

/** The test-run slot on one window, and the place in its folded details for a failing contract's own words. */
export interface PreviewSlot {
  /** In view, after the exact card: always present once placed (its height kept, approval.css). */
  readonly el: HTMLElement;
  /** In the folded details: empty unless a run that would fail gave a reason. */
  readonly fold: HTMLElement;
  /** Shows the loading line (also the state it starts in). */
  loading(): void;
  /** Shows the re-check's line (decision 5): the card goes, its line takes the slot. */
  rechecking(): void;
  /** Shows a view: the quiet line, or the card. `changed`: Approve's re-check found it worse (the amber line first). */
  show(view: PreviewView, changed?: boolean): void;
}

/** Inflows shown in the card itself (every inflow is also in the folded details' card; every outflow is always in view). */
export const IN_VIEW_INFLOWS = 2;

/**
 * How folded rows look in view (the Tech Lead's note on p3-6, 2026-12-09: "And 17 more …" under one row read as one
 * token at a glance). Both put the group's count beside its title and the folded ones in one summary row that looks
 * like many (overlapping discs, "18 unlisted tokens") and opens the folded details at their card:
 *   - 'V1': the summary row only (the default);
 *   - 'V2': one of them as its own row first (a sample, with no address rows: a pointer for screen readers), when at
 *     least 2 are left for the summary row.
 * Switching is this one line (the e2e spec measures the first screen for the variant built).
 */
export const FOLD_VARIANT = 'V1' as 'V1' | 'V2';
const SAMPLE_ROWS = FOLD_VARIANT === 'V2' ? 1 : 0;

/**
 * Whether a permission is one that folds (review L3 of PR 270): a token's own allowance, unlisted, on a token the user
 * holds none of (its balance read 0 before and after). Every other permission (a listed token, a token the user holds
 * or whose balance wasn't read, Permit2, a collection) is always in view with its rows.
 */
const foldable = (p: EstimatedPermission): boolean => p.via === 'token' && p.token.kind === 'unlisted' && p.emptyBalance;

/**
 * The permissions in view as rows (in the view's order), those in the summary row (`rest`), and, when there is one,
 * every foldable one (`folded`: listed again, with their addresses, in the folded details; a sample in view then
 * carries no address rows). Two or more foldable ones fold; `sample` (FOLD_VARIANT's) stay as rows first, when at
 * least 2 are left for the summary.
 */
export function splitPermissions(ps: readonly EstimatedPermission[], sample: number = SAMPLE_ROWS): { inView: EstimatedPermission[]; rest: EstimatedPermission[]; folded: EstimatedPermission[] } {
  const all = ps.filter(foldable);
  if (all.length < 2) return { inView: [...ps], rest: [], folded: [] };
  const keep = all.length - sample >= 2 ? all.slice(0, sample) : [];
  const rest = all.filter((p) => !keep.includes(p));
  return { inView: ps.filter((p) => !rest.includes(p)), rest, folded: all };
}

/**
 * The count's noun for "You allow": "tokens" or "collections" when each permission is on a different one, else
 * "permissions" (always with a single item's permission among them, phase 4).
 */
function allowNoun(ps: readonly EstimatedPermission[]): 'tokens' | 'collections' | 'permissions' {
  if (ps.some((p) => p.token.kind === 'collectible') || new Set(ps.map((p) => p.token.id.toLowerCase())).size !== ps.length) return 'permissions';
  if (ps.every((p) => p.token.kind === 'collection')) return 'collections';
  return ps.every((p) => p.token.kind !== 'collection') ? 'tokens' : 'permissions';
}

/** Item numbers up to this many digits are whole in view; longer ones are their first 6 and last 4 (decision D6 of D1076). */
export const ITEM_DIGITS = 12;

/** An item number as the row shows it: whole up to ITEM_DIGITS digits, else "123456…7890" (whole once in the folded details). */
export const itemShort = (item: string): string => (item.length <= ITEM_DIGITS ? item : `${item.slice(0, 6)}…${item.slice(-4)}`);

/** Whether an item number is shortened in view (so the folded details write it out whole). */
const isLongItem = (item: string): boolean => item.length > ITEM_DIGITS;

/** "Item 42" under a collectible's name: the exact card's words, the number in mono (shortened when long). */
const itemLine = (d: Dom, item: string): HTMLElement => d.h('span', { class: 'move-sub preview-item' }, `${MOVE_TEXT.item} `, d.h('code', { class: 'mono' }, itemShort(item)));

/** A row that isn't a coin or a listed token: an unlisted token, or a collectible (phase 4). Folded like unlisted tokens when arriving. */
const notNamed = (m: EstimatedMovement): boolean => m.token.kind === 'unlisted' || m.token.kind === 'collectible';

/** Whether a row's thing is "not on Journear's list": an unlisted token, or a collectible whose collection isn't on it. */
const offList = (m: EstimatedMovement): boolean => m.token.kind === 'unlisted' || (m.token.kind === 'collectible' && m.token.name === null);

/** A group's title, with its whole count in a pill when given. */
const groupTitle = (d: Dom, title: string, count: string | null): HTMLElement =>
  d.h('h4', { class: 'group-title' }, title, count ? ' ' : null, count ? d.h('span', { class: 'jp-badge preview-count' }, count) : null);

/**
 * One row that stands for many (the Tech Lead's note on p3-6): their discs overlapping (up to 4; past that the first
 * three, then "+N"),
 * what they are, an amount when given, and "See all N ›". It is a button: it opens the folded details and takes the
 * reader to `target` there (its card); it answers nothing.
 */
function summaryRow(d: Dom, o: { dir: 'allow' | 'in'; discs: { letter: string; cls: string }[]; name: string; sub: string | null; amount: HTMLElement | null; all: number; label: string; fold: HTMLElement; target: string; onJump: (() => void) | undefined }): HTMLElement {
  // Up to 4, each its own disc; past that the first three and "+N" (a "+1" would take a disc's room for nothing).
  const shown = o.discs.length > 4 ? o.discs.slice(0, 3) : o.discs;
  const discs = [...shown.map((t) => d.h('span', { class: `tok ${t.cls}` }, t.letter)), o.discs.length > 4 ? d.h('span', { class: 'tok more' }, `+${o.discs.length - 3}`) : null];
  const b = d.h(
    'button',
    { class: `move preview-summary ${o.dir}`, attrs: { type: 'button', 'aria-label': o.label } },
    d.h('span', { class: 'tok-stack', attrs: { 'aria-hidden': 'true' } }, ...discs),
    d.h('span', { class: 'what' }, d.h('span', { class: 'name' }, o.name), o.sub ? d.h('span', { class: 'move-sub' }, o.sub) : null),
    d.h('span', { class: 'preview-summary-end' }, o.amount, d.h('span', { class: 'preview-see-all' }, PREVIEW_TEXT.seeAll(o.all), d.h('span', { class: 'chevron', attrs: { 'aria-hidden': 'true' } }, ' ›'))),
  );
  b.addEventListener('click', () => {
    openFoldAt(o.fold, o.target);
    o.onJump?.();
  });
  return b;
}

/** Opens the folded details (when closed) and brings the card matching `target` in them to the top, focused. */
function openFoldAt(fold: HTMLElement, target: string): void {
  const details = fold.closest('details');
  if (details && !details.open) details.open = true;
  const el = fold.querySelector<HTMLElement>(target);
  if (!el) return;
  el.scrollIntoView?.({ block: 'start' });
  el.focus({ preventScroll: true });
}

/** The summary row of the folded allowances: the strongest permission among them on its right. */
function allowSummary(d: Dom, ps: readonly EstimatedPermission[], more: boolean, all: number, fold: HTMLElement, onJump: (() => void) | undefined): HTMLElement {
  const open = ps.filter((p) => p.units === null).length;
  const units = new Set(ps.map((p) => String(p.units)));
  const first = ps[0] as EstimatedPermission;
  const how: Parameters<typeof PREVIEW_TEXT.foldedAllowedName>[0] =
    open === ps.length ? 'all' : open > 0 ? 'some' : units.size === 1 ? { each: allowAmount({ ...first, units: first.units as bigint }).main } : 'differ';
  const amt = (main: string, small: string, smallFirst: boolean) =>
    d.h('span', { class: `amt allow${how === 'all' || how === 'some' ? ' no-limit' : ''}` }, smallFirst ? d.h('small', {}, small) : null, d.h('span', { class: 'amt-main' }, main), smallFirst ? null : d.h('small', {}, small));
  const amount =
    how === 'all'
      ? amt(MOVE_TEXT.noLimit, PREVIEW_TEXT.noLimitAll, false)
      : how === 'some'
        ? amt(MOVE_TEXT.noLimit, PREVIEW_TEXT.noLimitSome, false)
        : how === 'differ'
          ? amt(PREVIEW_TEXT.limitedDiffer.main, PREVIEW_TEXT.limitedDiffer.small, false)
          : amt(PREVIEW_TEXT.each(how.each), 'up to', true);
  const tokens = PREVIEW_TEXT.foldedAllowed(ps.length, more);
  return summaryRow(d, {
    dir: 'allow',
    discs: ps.map(() => ({ letter: '?', cls: 'unlisted' })),
    name: tokens,
    sub: PREVIEW_TEXT.foldedAllowedSub,
    amount,
    all,
    label: PREVIEW_TEXT.foldedAllowedName(how, tokens),
    fold,
    target: 'section.preview-more-allowed',
    onJump,
  });
}

/** The summary row of the folded arrivals: lighter (no amount: they are different tokens), the same look otherwise. */
function arrivingSummary(d: Dom, ms: readonly EstimatedMovement[], more: boolean, all: number, fold: HTMLElement, onJump: (() => void) | undefined): HTMLElement {
  const unlisted = ms.filter(offList).length;
  const what = PREVIEW_TEXT.foldedArriving(ms.length, more, unlisted === ms.length, ms.some((m) => m.token.kind === 'native'), ms.some((m) => m.token.kind === 'collectible'));
  const some = unlisted > 0 && unlisted < ms.length;
  return summaryRow(d, {
    dir: 'in',
    discs: ms.map((m) => (m.token.kind === 'unlisted' ? { letter: '?', cls: 'unlisted' } : m.token.kind === 'collectible' ? { letter: '#', cls: 'collectible' } : { letter: m.token.symbol.charAt(0).toUpperCase(), cls: m.token.kind })),
    name: what,
    sub: unlisted === ms.length ? MOVE_TEXT.unlistedSub : some ? PREVIEW_TEXT.someUnlisted : null,
    amount: null,
    all,
    label: PREVIEW_TEXT.foldedArrivingName(what, some),
    fold,
    target: 'section.preview-more:not(.preview-more-allowed)',
    onJump,
  });
}

/** One status line in the slot (role=status, quiet). */
const statusLine = (d: Dom, cls: string, text: string): HTMLElement => d.h('p', { class: `preview-status muted ${cls}`, attrs: { role: 'status' } }, text);

/** "−25", "+0.03", "−1,234 units": the amount as the exact card writes it, with its sign. */
function amountText(m: EstimatedMovement): { main: string; words: string | null } {
  const sign = m.direction === 'out' ? '−' : '+';
  if (m.token.kind === 'unlisted') return { main: `${sign}${groupDigits(m.units.toString())} ${m.units === 1n ? 'unit' : 'units'}`, words: null };
  // Phase 4 (W1): "−1 item", "+3 items", the exact card's unit.
  if (m.token.kind === 'collectible') return { main: `${sign}${groupDigits(m.units.toString())} ${m.units === 1n ? 'item' : 'items'}`, words: null };
  const shown = displayUnits(m.units, m.token.decimals, m.direction);
  const words = /^(about |less than |a tiny amount )/u.exec(shown);
  // As the exact card: "about" and "less than" small above the figure.
  return words ? { main: `${sign}${shown.slice((words[1] as string).length)}`, words: (words[1] as string).trim() } : { main: `${sign}${shown}`, words: null };
}

/**
 * A limited permission's amount, read as the exact card reads a bound (core `upTo`): "up to 25" (USDC), "up to 5,000
 * units"; one rounded up ("about 0.1000001") is "up to" the rounded-up figure (still an upper bound); one below the shown
 * precision is "less than 0.000001", never "up to less than".
 */
function allowAmount(p: EstimatedPermission & { units: bigint }): { small: string; main: string } {
  // Phase 4: one item (no "up to": it is that item).
  if (p.token.kind === 'collectible') return { small: '', main: `${groupDigits(p.units.toString())} ${p.units === 1n ? 'item' : 'items'}` };
  if (p.token.kind !== 'listed') return { small: 'up to', main: `${groupDigits(p.units.toString())} ${p.units === 1n ? 'unit' : 'units'}` };
  const shown = displayUnits(p.units, p.token.decimals, 'out');
  if (shown.startsWith('less than ')) return { small: 'less than', main: shown.slice('less than '.length) };
  return { small: 'up to', main: shown.startsWith('about ') ? shown.slice('about '.length) : shown };
}

/**
 * A permission's words for screen readers: "Estimate: You allow up to 25 USDC", "Estimate: You allow no limit on an
 * unlisted token through Permit2", "Estimate: You allow all your collectibles". Who may take it is the row after it.
 */
export function estimateAllowName(p: EstimatedPermission, net: TokenNetwork | null = null): string {
  // "through Permit2": Permit2 is a name, so only the first letter goes small.
  const via = p.via === 'permit2' ? ` ${PREVIEW_TEXT.viaPermit2.charAt(0).toLowerCase()}${PREVIEW_TEXT.viaPermit2.slice(1)}` : '';
  const t = p.token;
  const listed = t.kind === 'listed' ? faceName(faceOf(t, net), t.symbol) : '';
  const unit = t.kind === 'listed' ? ` ${listed}` : ' of an unlisted token';
  // Phase 4 (W5): "Estimate: You allow collectible 42".
  if (t.kind === 'collectible') return `${PREVIEW_TEXT.rowPrefix}${MOVE_TEXT.allow} ${MOVE_TEXT.collectible.toLowerCase()} ${itemShort(t.item)}`;
  const what =
    t.kind === 'collection'
      ? MOVE_TEXT.allCollectibles.toLowerCase()
      : p.units === null
        ? `no limit on ${t.kind === 'unlisted' ? 'an unlisted token' : listed}`
        : (({ small, main }) => `${small} ${main}${unit}`)(allowAmount({ ...p, units: p.units }));
  return `${PREVIEW_TEXT.rowPrefix}${MOVE_TEXT.allow} ${what}${via}`;
}

/** The label of the row naming who may take it ("Who can take it" for one item, phase 4). */
const allowWho = (p: EstimatedPermission): string => (p.token.kind === 'collection' ? MOVE_TEXT.takesThem : p.token.kind === 'collectible' ? MOVE_TEXT.takesIt : MOVE_TEXT.spender);

/**
 * One permission's row, in the exact card's look for "You allow": the disc, the token (or "All your collectibles"), and
 * "up to" an amount or "No limit" with "all of it, now or later" ("all of them" for a collection's items).
 */
function allowRow(d: Dom, p: EstimatedPermission, look: RowLook, pointer: string | null = null): HTMLElement {
  const t = p.token;
  const face = faceOf(t, look.net);
  const name = t.kind === 'unlisted' ? MOVE_TEXT.unlisted : t.kind === 'collection' ? MOVE_TEXT.allCollectibles : t.kind === 'collectible' ? MOVE_TEXT.collectible : faceName(face, t.symbol);
  const letter = t.kind === 'unlisted' ? '?' : t.kind === 'collection' || t.kind === 'collectible' ? '#' : t.symbol.charAt(0).toUpperCase();
  const subs: Child[] = [
    t.kind === 'listed' ? listedLine(d, t.symbol, face) : t.kind === 'unlisted' ? d.h('span', { class: 'move-sub' }, MOVE_TEXT.unlistedSub) : t.kind === 'collectible' ? itemLine(d, t.item) : null,
    p.via === 'permit2' ? d.h('span', { class: 'move-sub preview-via' }, PREVIEW_TEXT.viaPermit2) : null,
  ];
  const sr = [pointer, t.kind === 'collectible' && isLongItem(t.item) ? PREVIEW_TEXT.itemIn : null].filter(Boolean).join(' ');
  const limited = p.units === null ? null : allowAmount({ ...p, units: p.units });
  const amount =
    limited === null
      ? d.h('span', { class: 'amt allow no-limit' }, d.h('span', { class: 'amt-main' }, MOVE_TEXT.noLimit), d.h('small', {}, t.kind === 'collection' ? MOVE_TEXT.noLimitItemsSub : MOVE_TEXT.noLimitSub))
      : d.h('span', { class: 'amt allow' }, limited.small ? d.h('small', {}, limited.small) : null, d.h('span', { class: 'amt-main' }, limited.main));
  return d.h(
    'div',
    { class: `move preview-row allow${limited !== null && limited.main.length > 16 ? ' stack' : ''}`, attrs: { role: 'group', 'aria-label': estimateAllowName(p, look.net) } },
    tokenDisc(d, t.kind === 'collection' || t.kind === 'collectible' ? 'collectible' : t.kind, letter, markOf(t, look)),
    d.h('span', { class: 'what' }, d.h('span', { class: 'name' }, name), ...subs, sr ? d.h('span', { class: 'sr-only preview-pointer' }, ` ${sr}`) : null),
    amount,
  );
}

/** A permission's rows: the row, its token's or collection's contract (not for a listed token), and who may take it. */
const allowRows = (d: Dom, ps: readonly EstimatedPermission[], look: RowLook, at: HTMLElement, written: Set<string>): (HTMLElement | null)[] =>
  ps.flatMap((p) => [
    allowRow(d, p, look),
    p.token.kind === 'listed' ? null : idRow(d, p.token.kind === 'collection' || p.token.kind === 'collectible' ? PREVIEW_TEXT.collection : PREVIEW_TEXT.token, p.token.id, at, written, 'preview-allow-id'),
    idRow(d, allowWho(p), p.spender, at, written, 'preview-allow-id'),
  ]);

/** The row's words for screen readers, after "Estimate: ": "You send 25 USDC", "You get 5 units of an unlisted token". */
export function estimateName(m: EstimatedMovement, net: TokenNetwork | null = null): string {
  const verb = MOVE_TEXT[m.direction];
  // Phase 4 (W5): "Estimate: You send collectible 42", "Estimate: You get 3 of collectible 7".
  if (m.token.kind === 'collectible') return `${PREVIEW_TEXT.rowPrefix}${verb} ${m.units === 1n ? '' : `${groupDigits(m.units.toString())} of `}${MOVE_TEXT.collectible.toLowerCase()} ${itemShort(m.token.item)}`;
  if (m.token.kind === 'unlisted') return `${PREVIEW_TEXT.rowPrefix}${verb} ${groupDigits(m.units.toString())} ${m.units === 1n ? 'unit' : 'units'} of an unlisted token`;
  return `${PREVIEW_TEXT.rowPrefix}${verb} ${displayUnits(m.units, m.token.decimals, m.direction)} ${m.token.kind === 'listed' ? faceName(faceOf(m.token, net), m.token.symbol) : m.token.symbol}`;
}

/**
 * One estimated row, in the exact card's look (approval.css `.move`), marked as an estimate. `pointer`: for screen
 * readers, where the token's contract is written out (an arriving unlisted token in view: its contract isn't next to it).
 */
function estimateRow(d: Dom, m: EstimatedMovement, look: RowLook, pointer: string | null = null): HTMLElement {
  const t = m.token;
  const face = faceOf(t, look.net);
  const name = t.kind === 'unlisted' ? MOVE_TEXT.unlisted : t.kind === 'collectible' ? MOVE_TEXT.collectible : t.kind === 'listed' ? faceName(face, t.symbol) : t.symbol;
  const letter = t.kind === 'unlisted' ? '?' : t.kind === 'collectible' ? '#' : t.symbol.charAt(0).toUpperCase();
  // A collectible (phase 4): "Item 42", then whether its collection is on Journear's list (by the list's name only).
  const subs: HTMLElement[] =
    t.kind === 'collectible'
      ? [itemLine(d, t.item), d.h('span', { class: 'move-sub' }, t.name === null ? MOVE_TEXT.unlistedSub : PREVIEW_TEXT.listed(t.name))]
      : t.kind === 'listed'
        ? [listedLine(d, t.symbol, face)]
        : t.kind === 'unlisted'
          ? [d.h('span', { class: 'move-sub' }, MOVE_TEXT.unlistedSub)]
          : [];
  const sr = [pointer, t.kind === 'collectible' && isLongItem(t.item) ? PREVIEW_TEXT.itemIn : null].filter(Boolean).join(' ');
  const a = amountText(m);
  return d.h(
    'div',
    { class: `move preview-row ${m.direction}${a.main.length > 16 ? ' stack' : ''}`, attrs: { role: 'group', 'aria-label': estimateName(m, look.net) } },
    tokenDisc(d, t.kind, letter, markOf(t, look)),
    d.h('span', { class: 'what' }, d.h('span', { class: 'name' }, name), ...subs, sr ? d.h('span', { class: 'sr-only preview-pointer' }, ` ${sr}`) : null),
    d.h('span', { class: `amt ${m.direction}` }, a.words ? d.h('small', {}, a.words) : null, d.h('span', { class: 'amt-main' }, a.main)),
  );
}

/**
 * The row naming an unlisted token's contract. D859: a value is written out whole once on the window. When another
 * row already has it whole (the program the request calls, say), this one shows its short form, hidden from screen
 * readers, which are told where the whole one is; otherwise this row has it whole.
 */
function idRow(d: Dom, label: string, id: string, slot: HTMLElement, written: Set<string>, cls = 'preview-token'): HTMLElement {
  // As the rest of the window writes an address: its EIP-55 form (the engine's ids are lowercase).
  const shown = checksumAddress(parseHex0x(id, 20));
  const short = (where: string, text: string) => rows(d, [row(d, label, d.h('code', { class: 'mono short-id', attrs: { 'aria-hidden': 'true' } }, shortId(text)), d.h('span', { class: 'sr-only' }, ` (written out ${where})`))], `jp-kv ${cls}`);
  // Already whole earlier in this card (one spender of two permissions, a token both leaving and allowed): once only.
  if (written.has(id.toLowerCase())) return short('above', shown);
  const whole = wholeElsewhere(id, slot);
  if (whole) return short(whole.where, whole.el.textContent ?? shown);
  written.add(id.toLowerCase());
  return rows(d, [row(d, label, fullId(d, shown))], `jp-kv id-rows ${cls}`);
}

/** Where the window already writes `id` out whole, outside `slot` (and `also`, when given): the element and its side. */
function wholeElsewhere(id: string, slot: HTMLElement, also?: HTMLElement): { el: Element; where: 'below' | 'above' } | null {
  const root = slot.closest('.request') ?? slot.ownerDocument;
  const el = [...root.querySelectorAll('dl.id-rows dd code.id-full')].find((c) => !slot.contains(c) && !also?.contains(c) && (c.textContent ?? '').toLowerCase() === id.toLowerCase());
  if (!el) return null;
  return { el, where: (slot.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 ? 'below' : 'above' };
}

/** A warning line of the slot: the system's alert in its colour, its first sentence in bold. */
function lineEl(d: Dom, code: Exclude<PreviewLineCode, 'loading' | 'unavailable' | 'nothing_found'> | 'changed', level: 'danger' | 'warning', ctx: PreviewSlotContext): HTMLElement {
  const app = appWords(d, ctx.appName, APP_IN_LINE);
  const T = PREVIEW_TEXT.lines;
  const parts: { lead: string; rest: Child[] } = (() => {
    switch (code) {
      case 'more_leaving':
        return { lead: T.more_leaving.lead, rest: [T.more_leaving.rest] };
      case 'more_allowed':
        return { lead: T.more_allowed.lead, rest: [T.more_allowed.rest] };
      case 'would_fail':
        return { lead: T.would_fail.lead, rest: T.would_fail.rest(app) };
      case 'would_fail_funds':
        return { lead: T.would_fail_funds.lead, rest: T.would_fail_funds.rest(ctx.nativeSymbol, app) };
      case 'disagree':
        return { lead: T.disagree.lead, rest: T.disagree.rest(app) };
      case 'too_many':
        return { lead: T.too_many.lead, rest: [T.too_many.rest] };
      case 'not_measured':
        return { lead: T.not_measured.lead, rest: [T.not_measured.rest] };
      case 'changed':
        return { lead: T.changed.lead, rest: [T.changed.rest] };
      case 'not_tried':
        return { lead: T.not_tried.lead, rest: T.not_tried.rest(app) };
    }
  })();
  return alert(d, level, { class: `preview-line ${code.replace(/_/gu, '-')}`, ...(level === 'danger' ? { attrs: { role: 'alert' } } : {}) }, d.h('strong', { class: 'risk-title' }, parts.lead), ' ', ...parts.rest);
}

/** The card for a view with rows or lines (anything but loading and unavailable). */
function card(d: Dom, view: PreviewView, changed: boolean, ctx: PreviewSlotContext, look: RowLook, slot: HTMLElement, fold: HTMLElement): HTMLElement {
  const lines = view.lines as readonly PreviewLine[];
  const alerts = [
    ...(changed ? [lineEl(d, 'changed', 'warning', ctx)] : []),
    ...lines.filter((l) => l.level !== 'muted').map((l) => lineEl(d, l.code as Parameters<typeof lineEl>[1], l.level as 'danger' | 'warning', ctx)),
  ];
  const quiet = lines.some((l) => l.code === 'nothing_found') && view.complete && view.rows.length === 0 && view.permissions.length === 0 ? d.h('p', { class: 'preview-nothing muted' }, PREVIEW_TEXT.nothingFound) : null;
  const { inView, rest } = splitInflows(view.rows);
  // Addresses this card has written out whole so far (D859: once on the window), in the order the groups are built:
  // what leaves, what it allows (review L3 of PR 270: before what arrives), what arrives.
  const written = new Set<string>();
  const group = (dir: 'out' | 'in', shown: (HTMLElement | null)[], more: HTMLElement | null, count: string | null = null) => d.h('div', { class: `group ${dir}` }, groupTitle(d, MOVE_TEXT[dir], count), ...shown, more);
  const outs = inView.filter((m) => m.direction === 'out');
  const groups: HTMLElement[] = [];
  // Outflows: each unlisted one with its contract.
  if (outs.length > 0) groups.push(group('out', rowsWithTokens(d, outs, look, slot, written), null));
  // "You allow" (phase 3): each permission in view with its contract and who may take it; allowances on unlisted
  // tokens the user doesn't have, two or more, are one summary row here and listed in the folded details. The title
  // carries the whole group's count when it holds more than one.
  const allowed = splitPermissions(view.permissions);
  if (view.permissions.length > 0) {
    const shown = allowed.inView.flatMap((p) => (allowed.folded.includes(p) ? [allowRow(d, p, look, PREVIEW_TEXT.allowIn)] : allowRows(d, [p], look, slot, written)));
    const summary = allowed.rest.length > 0 ? allowSummary(d, allowed.rest, allowed.inView.some((p) => allowed.folded.includes(p)), allowed.folded.length, fold, ctx.onJump) : null;
    const count = view.permissions.length > 1 ? PREVIEW_TEXT.groupCount(view.permissions.length, allowNoun(view.permissions)) : null;
    groups.push(d.h('div', { class: 'group allow' }, groupTitle(d, MOVE_TEXT.allow, count), ...shown, summary));
  }
  // Inflows: no contract rows here, only a pointer to where each unlisted one's is (above in this card, when a row
  // before it already has it whole).
  const ins = inView.filter((m) => m.direction === 'in');
  const pointer = (id: string): Parameters<typeof PREVIEW_TEXT.addressIn>[0] => (written.has(id.toLowerCase()) ? 'above' : (wholeElsewhere(id, slot, fold)?.where ?? 'fold'));
  // Folded arrivals: one summary row, and the whole group's count beside its title ("items" with a collectible among
  // them, W3 of D1076).
  const allIns = [...ins, ...rest];
  const insNoun = allIns.some((m) => m.token.kind === 'collectible') ? 'items' : allIns.some((m) => m.token.kind === 'native') ? 'coins and tokens' : 'tokens';
  const insCount = rest.length > 0 ? PREVIEW_TEXT.groupCount(allIns.length, insNoun) : null;
  if (allIns.length > 0) groups.push(group('in', ins.map((m) => estimateRow(d, m, look, notNamed(m) && m.token.kind !== 'native' ? PREVIEW_TEXT.addressIn(pointer((m.token as { id: string }).id)) : null)), rest.length > 0 ? arrivingSummary(d, rest, ins.length > 0, allIns.length, fold, ctx.onJump) : null, insCount));
  return d.h(
    'section',
    { class: 'preview-card', attrs: { 'data-basis': 'estimate', 'data-complete': String(view.complete), 'aria-label': `${PREVIEW_TEXT.title} (${PREVIEW_TEXT.tag.toLowerCase()})` } },
    cardHead(d, PREVIEW_TEXT.title),
    ...alerts,
    d.h('p', { class: 'preview-intro muted' }, PREVIEW_TEXT.intro),
    ...groups,
    quiet,
  );
}

const cardHead = (d: Dom, title: string): HTMLElement => d.h('div', { class: 'preview-head' }, d.h('h3', { class: 'preview-title' }, title), ' ', d.h('span', { class: 'jp-badge preview-tag' }, PREVIEW_TEXT.tag));

/**
 * Rows, each unlisted token's followed by its contract; a collection's collectibles (consecutive: the view orders them
 * by collection) followed once by their collection (phase 4).
 */
const rowsWithTokens = (d: Dom, ms: readonly EstimatedMovement[], look: RowLook, at: HTMLElement, written: Set<string>): (HTMLElement | null)[] =>
  ms.flatMap((m, i) => {
    const t = m.token;
    if (t.kind === 'unlisted') return [estimateRow(d, m, look), idRow(d, PREVIEW_TEXT.token, t.id, at, written)];
    if (t.kind !== 'collectible') return [estimateRow(d, m, look)];
    const next = ms[i + 1]?.token;
    const last = !(next?.kind === 'collectible' && next.id.toLowerCase() === t.id.toLowerCase());
    return [estimateRow(d, m, look), last ? idRow(d, PREVIEW_TEXT.collection, t.id, at, written, 'preview-collection') : null];
  });

/**
 * The rows in view (every outflow, then the inflows: the coin and Journear's listed tokens first, in the view's order
 * otherwise) and the inflows in the summary row (`rest`). Up to IN_VIEW_INFLOWS inflows, all are rows. Past that, of
 * the first IN_VIEW_INFLOWS the coin and listed tokens stay rows and the unlisted ones keep `sample` rows (FOLD_VARIANT's;
 * none when fewer than 2 would be left for the summary); the rest is the summary row. Only inflows are ever left
 * out: anything leaving the account is always in view.
 */
export function splitInflows(rows: readonly EstimatedMovement[], sample: number = SAMPLE_ROWS): { inView: EstimatedMovement[]; rest: EstimatedMovement[] } {
  const outs = rows.filter((m) => m.direction === 'out');
  const ins = rows.filter((m) => m.direction === 'in');
  // The coin and listed tokens first, then unlisted tokens, then collectibles (phase 4).
  const named = (m: EstimatedMovement) => (m.token.kind === 'collectible' ? 2 : m.token.kind === 'unlisted' ? 1 : 0);
  const ordered = [...ins].sort((a, b) => named(a) - named(b));
  if (ordered.length <= IN_VIEW_INFLOWS) return { inView: [...outs, ...ordered], rest: [] };
  const first = ordered.slice(0, IN_VIEW_INFLOWS);
  const kept = first.filter((m) => !notNamed(m));
  const samples = first.filter(notNamed).slice(0, sample);
  const keep = ordered.length - kept.length - samples.length >= 2 ? [...kept, ...samples] : kept;
  return { inView: [...outs, ...keep], rest: ordered.filter((m) => !keep.includes(m)) };
}

/**
 * The folded details' card: every inflow (the coin and listed tokens first, as in view), each unlisted one with its
 * contract. An estimate too, with its tag and first line.
 */
function moreCard(d: Dom, ins: readonly EstimatedMovement[], look: RowLook, fold: HTMLElement, written: Set<string>): HTMLElement {
  return d.h(
    'section',
    { class: 'preview-card preview-more', attrs: { 'data-basis': 'estimate', 'aria-label': `${PREVIEW_TEXT.moreTitle} (${PREVIEW_TEXT.tag.toLowerCase()})`, tabindex: '-1' } },
    cardHead(d, PREVIEW_TEXT.moreTitle),
    d.h('p', { class: 'preview-intro muted' }, PREVIEW_TEXT.intro),
    d.h('div', { class: 'group in' }, d.h('h4', { class: 'group-title' }, MOVE_TEXT.in), ...rowsWithTokens(d, ins, look, fold, written)),
  );
}

/** The folded details' card for the permissions folded away (review L3 of PR 270), each with its contract and who may take it. */
function moreAllowedCard(d: Dom, ps: readonly EstimatedPermission[], look: RowLook, fold: HTMLElement, written: Set<string>): HTMLElement {
  return d.h(
    'section',
    { class: 'preview-card preview-more preview-more-allowed', attrs: { 'data-basis': 'estimate', 'aria-label': `${PREVIEW_TEXT.moreAllowedTitle} (${PREVIEW_TEXT.tag.toLowerCase()})`, tabindex: '-1' } },
    cardHead(d, PREVIEW_TEXT.moreAllowedTitle),
    d.h('p', { class: 'preview-intro muted' }, PREVIEW_TEXT.intro),
    d.h('div', { class: 'group allow' }, d.h('h4', { class: 'group-title' }, MOVE_TEXT.allow), ...allowRows(d, ps, look, fold, written)),
  );
}

/** Whether `id` is written out whole inside `el`. */
const wholeIn = (el: HTMLElement, id: string): boolean => [...el.querySelectorAll('dl.id-rows dd code.id-full')].some((c) => (c.textContent ?? '').toLowerCase() === id.toLowerCase());

/** Whether a view is only the quiet "couldn't try this out" line. */
export const isUnavailableView = (view: PreviewView): boolean => view.rows.length === 0 && view.lines.length === 1 && view.lines[0]?.code === 'unavailable';

/**
 * The slot, in its loading state. It can't answer anything: its only buttons are summary rows', which open the folded
 * details at their card.
 */
export function previewSlot(d: Dom, ctx: PreviewSlotContext): PreviewSlot {
  const el = ctx.quiet ? d.h('div', { class: 'preview-slot', attrs: { 'data-state': 'none' } }) : d.h('div', { class: 'preview-slot', attrs: { 'data-state': 'loading' } }, statusLine(d, 'preview-loading', PREVIEW_TEXT.loading));
  const fold = d.h('div', { class: 'preview-fold' });
  const set = (state: string, ...children: Child[]) => {
    el.dataset.state = state;
    el.replaceChildren(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
  };
  return {
    el,
    fold,
    loading: () => set('loading', statusLine(d, 'preview-loading', PREVIEW_TEXT.loading)),
    rechecking: () => set('rechecking', statusLine(d, 'preview-rechecking', PREVIEW_TEXT.rechecking)),
    show(view, changed = false) {
      fold.replaceChildren(...(view.reason ? [d.h('p', { class: 'preview-reason' }, d.h('strong', {}, PREVIEW_TEXT.reason), ' ', d.h('span', { class: 'preview-reason-text', attrs: { dir: 'auto' } }, view.reason))] : []));
      if (view.lines.length === 0 && view.rows.length === 0 && view.permissions.length === 0) return set('none');
      if (view.lines.length === 1 && view.lines[0]?.code === 'loading') return set('loading', statusLine(d, 'preview-loading', PREVIEW_TEXT.loading));
      if (isUnavailableView(view) && !changed) return set('unavailable', statusLine(d, 'preview-unavailable', PREVIEW_TEXT.unavailable));
      // Phase 5: the transaction itself stopped the test run: its amber line alone (no card: nothing was tried).
      if (view.rows.length === 0 && view.permissions.length === 0 && view.lines.length === 1 && view.lines[0]?.code === 'not_tried') {
        return set(changed ? 'changed' : 'not-tried', ...(changed ? [lineEl(d, 'changed', 'warning', ctx)] : []), lineEl(d, 'not_tried', 'warning', ctx));
      }
      // The card is built inside the slot's place (the last view's card and fold cleared first), so a token's contract
      // can be matched against the rows around it.
      el.dataset.state = changed ? 'changed' : 'result';
      // Letters beside a red line: the window's own box, or one this view brings (the page clears the rest of the window).
      const look: RowLook = { net: ctx.tokenNetwork ?? null, letters: showsLetters(el) || view.lines.some((l) => l.level === 'danger') };
      el.replaceChildren();
      el.append(card(d, view, changed, ctx, look, el, fold));
      // Every inflow again in the folded details, when some aren't in view or an unlisted one's contract is written
      // out nowhere else on the window.
      const { inView, rest } = splitInflows(view.rows);
      const ins = [...inView.filter((m) => m.direction === 'in'), ...rest];
      // One set for both folded cards (D859: an address written out whole once on the window, the folded details
      // included: wholeElsewhere looks outside the fold only).
      const foldWritten = new Set<string>();
      const idOf = (m: EstimatedMovement) => (m.token.kind === 'native' ? '' : m.token.id);
      if (rest.length > 0 || ins.some((m) => notNamed(m) && !wholeElsewhere(idOf(m), el, fold) && !wholeIn(el, idOf(m)))) fold.append(moreCard(d, ins, look, fold, foldWritten));
      // The permissions folded away (review L3 of PR 270).
      const allowed = splitPermissions(view.permissions);
      if (allowed.folded.length > 0) fold.append(moreAllowedCard(d, allowed.folded, look, fold, foldWritten));
      // Phase 4 (D6 of D1076): every item number shortened anywhere above, whole once.
      const long = [...new Set([...view.rows.map((m) => (m.token.kind === 'collectible' ? m.token.item : '')), ...view.permissions.map((p) => (p.token.kind === 'collectible' ? p.token.item : ''))].filter(isLongItem))];
      if (long.length > 0) fold.append(rows(d, long.map((item) => row(d, MOVE_TEXT.item, fullId(d, item))), 'jp-kv id-rows preview-item-ids'));
    },
  };
}
