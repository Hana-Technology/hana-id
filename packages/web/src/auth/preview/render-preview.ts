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
//     contract rows (a screen-reader pointer instead), then "And N more arriving"; every inflow is listed again in the
//     folded details, in a card of its own (also marked "Estimate"), each unlisted one with its contract there. So a
//     run with many tokens arriving keeps the window's facts ("Your account", "Network", the fee) on its first screen
//     (review of PR 265; which token leaves is what matters, so outflows keep their contracts in view);
//   - "You send" and "You get" rows name no recipient: a balance difference says what left or arrived, not where to;
//   - "You allow" rows (D976 phase 3: a permission the test run gives or enlarges, read from the contract's state) are
//     always in view, like outflows, each followed by its token's or collection's contract when it isn't a listed token
//     and by who may take it ("Who can spend it", "Who can take them"), whole once on the window (D859);
//   - a permission beside a "maybe more" card, which names none, is the red "more_allowed" line, first.
// Every string reaches the page as text (dom.ts), the failing contract's own words included (the fold only).
import { checksumAddress, displayUnits, groupDigits, parseHex0x, shortId } from '@hana-id/core/decode';
import type { EstimatedMovement, EstimatedPermission, PreviewLine, PreviewLineCode, PreviewView } from '@hana-id/core/evm-preview';
import { BRAND } from '@hana-id/brand';
import { APP_IN_LINE } from '../app-name.ts';
import { type Child, type Dom, appWords, row, rows } from '../dom.ts';
import { DETAILS_LABELS, MOVE_TEXT, fullId } from '../render-approval.ts';
import { alert } from '../ui.ts';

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
  unavailable: `${BRAND.company} couldn’t try this out first.`,
  /**
   * A complete test run that moved none of the user's coins or tokens (only then). Quiet. Scoped to the test run and
   * to coins and tokens, so it can't read as an answer to the window's red box.
   */
  nothingFound: 'In the test run none of your coins or tokens moved, apart from the network fee. It can’t see every kind of change.',
  /** A listed token's line under its name, in the estimate card (no check mark: the exact card keeps its own). */
  listed: (symbol: string) => `Real ${symbol} (on ${BRAND.company}’s list)`,
  /** After the inflows in view, when there are more: the rest are in the folded details. */
  moreArriving: (n: number) => `And ${n} more arriving, listed under “${DETAILS_LABELS.show}”.`,
  /** The heading of the folded details' card: every inflow again, each unlisted one with its contract. */
  moreTitle: 'Test run: everything arriving',
  /** For screen readers, on an arriving unlisted token's row in view: where its address (contract) is written out. */
  addressIn: (where: 'fold' | 'below' | 'above') => (where === 'fold' ? `Its address is under “${DETAILS_LABELS.show}”.` : `Its address is written out ${where}.`),
  /** Before every row's name for screen readers. */
  rowPrefix: 'Estimate: ',
  /** The row under an unlisted token's rows: its contract, written out whole. */
  token: 'Token',
  /** D976 phase 3: the row under a collection permission: the collection's contract. */
  collection: 'Collection',
  /**
   * D976 phase 3: under a permission given through Permit2 (the exact card's "through Permit2"), said plainly first
   * (review of PR 270: the name alone is jargon), the name after it so it can be looked up.
   */
  viaPermit2: 'Through a shared permission service (Permit2)',
  /**
   * Review L3 of PR 270: after the permissions in view, when allowances on tokens the user doesn't have were folded
   * away past the first few: they are in the folded details.
   */
  moreAllowed: (n: number) => `And ${n} more for tokens you don’t have, under “${DETAILS_LABELS.show}”.`,
  /** The heading of the folded details' card for those permissions (all of them, with their addresses). */
  moreAllowedTitle: 'Test run: allowed on tokens you don’t have',
  /** For screen readers, on such a permission's row in view: where its addresses are written out. */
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
    too_many: { lead: `The test run involved more tokens than ${BRAND.company} can list.`, rest: 'No estimate is shown.' },
    not_measured: { lead: 'This test run may not show everything.', rest: `It may miss other changes, such as a permission or a collectible, that ${BRAND.company} can’t list.` },
    changed: { lead: 'This changed since you opened it.', rest: 'Check the test run again before you approve.' },
  }),
});

/** What the slot is told besides the view: the app's name (`''`: not shown) and the chain's coin. */
export interface PreviewSlotContext {
  readonly appName: string;
  readonly nativeSymbol: string;
}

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
 * Allowances on unlisted tokens the user holds none of shown in the card itself when there are more of them (review
 * L3 of PR 270; 1, not the review's 2: with 2 the count line sat exactly at the card's width, so whether it wrapped
 * decided whether the window's fee row was on the first screen, and a classic scrollbar narrows it further; with 1 the
 * e2e spec has room for both): then those in view carry no address rows (as inflows: a pointer for screen readers), and every one
 * of them is listed again, with its token's contract and who can spend it, in the folded details' own card. Every
 * other permission (a listed token, a token the user holds or whose balance wasn't read, Permit2, a collection) is
 * always in view with its rows.
 */
export const IN_VIEW_EMPTY_ALLOWANCES = 1;

/** Whether a permission is the kind folded away past IN_VIEW_EMPTY_ALLOWANCES: a token's own, unlisted, held by no one here. */
const foldable = (p: EstimatedPermission): boolean => p.via === 'token' && p.token.kind === 'unlisted' && p.emptyBalance;

/**
 * The permissions in view (in the view's order), those folded away, and, when any is folded away, every foldable one
 * (`folded`: listed again in the folded details; those in view then carry no address rows).
 */
export function splitPermissions(ps: readonly EstimatedPermission[]): { inView: EstimatedPermission[]; rest: EstimatedPermission[]; folded: EstimatedPermission[] } {
  const all = ps.filter(foldable);
  const rest = all.slice(IN_VIEW_EMPTY_ALLOWANCES);
  return { inView: ps.filter((p) => !rest.includes(p)), rest, folded: rest.length > 0 ? all : [] };
}

/** One status line in the slot (role=status, quiet). */
const statusLine = (d: Dom, cls: string, text: string): HTMLElement => d.h('p', { class: `preview-status muted ${cls}`, attrs: { role: 'status' } }, text);

/** "−25", "+0.03", "−1,234 units": the amount as the exact card writes it, with its sign. */
function amountText(m: EstimatedMovement): { main: string; words: string | null } {
  const sign = m.direction === 'out' ? '−' : '+';
  if (m.token.kind === 'unlisted') return { main: `${sign}${groupDigits(m.units.toString())} ${m.units === 1n ? 'unit' : 'units'}`, words: null };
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
  if (p.token.kind !== 'listed') return { small: 'up to', main: `${groupDigits(p.units.toString())} ${p.units === 1n ? 'unit' : 'units'}` };
  const shown = displayUnits(p.units, p.token.decimals, 'out');
  if (shown.startsWith('less than ')) return { small: 'less than', main: shown.slice('less than '.length) };
  return { small: 'up to', main: shown.startsWith('about ') ? shown.slice('about '.length) : shown };
}

/**
 * A permission's words for screen readers: "Estimate: You allow up to 25 USDC", "Estimate: You allow no limit on an
 * unlisted token through Permit2", "Estimate: You allow all your collectibles". Who may take it is the row after it.
 */
export function estimateAllowName(p: EstimatedPermission): string {
  // "through Permit2": Permit2 is a name, so only the first letter goes small.
  const via = p.via === 'permit2' ? ` ${PREVIEW_TEXT.viaPermit2.charAt(0).toLowerCase()}${PREVIEW_TEXT.viaPermit2.slice(1)}` : '';
  const t = p.token;
  const unit = t.kind === 'listed' ? ` ${t.symbol}` : ' of an unlisted token';
  const what =
    t.kind === 'collection'
      ? MOVE_TEXT.allCollectibles.toLowerCase()
      : p.units === null
        ? `no limit on ${t.kind === 'unlisted' ? 'an unlisted token' : t.symbol}`
        : (({ small, main }) => `${small} ${main}${unit}`)(allowAmount({ ...p, units: p.units }));
  return `${PREVIEW_TEXT.rowPrefix}${MOVE_TEXT.allow} ${what}${via}`;
}

/** The label of the row naming who may take it. */
const allowWho = (p: EstimatedPermission): string => (p.token.kind === 'collection' ? MOVE_TEXT.takesThem : MOVE_TEXT.spender);

/**
 * One permission's row, in the exact card's look for "You allow": the disc, the token (or "All your collectibles"), and
 * "up to" an amount or "No limit" with "all of it, now or later" ("all of them" for a collection's items).
 */
function allowRow(d: Dom, p: EstimatedPermission, pointer: string | null = null): HTMLElement {
  const t = p.token;
  const name = t.kind === 'unlisted' ? MOVE_TEXT.unlisted : t.kind === 'collection' ? MOVE_TEXT.allCollectibles : t.symbol;
  const letter = t.kind === 'unlisted' ? '?' : t.kind === 'collection' ? '#' : t.symbol.charAt(0).toUpperCase();
  const subs: Child[] = [
    t.kind === 'listed' ? d.h('span', { class: 'move-sub' }, PREVIEW_TEXT.listed(t.symbol)) : t.kind === 'unlisted' ? d.h('span', { class: 'move-sub' }, MOVE_TEXT.unlistedSub) : null,
    p.via === 'permit2' ? d.h('span', { class: 'move-sub preview-via' }, PREVIEW_TEXT.viaPermit2) : null,
  ];
  const limited = p.units === null ? null : allowAmount({ ...p, units: p.units });
  const amount =
    limited === null
      ? d.h('span', { class: 'amt allow no-limit' }, d.h('span', { class: 'amt-main' }, MOVE_TEXT.noLimit), d.h('small', {}, t.kind === 'collection' ? MOVE_TEXT.noLimitItemsSub : MOVE_TEXT.noLimitSub))
      : d.h('span', { class: 'amt allow' }, d.h('small', {}, limited.small), d.h('span', { class: 'amt-main' }, limited.main));
  return d.h(
    'div',
    { class: `move preview-row allow${limited !== null && limited.main.length > 16 ? ' stack' : ''}`, attrs: { role: 'group', 'aria-label': estimateAllowName(p) } },
    d.h('span', { class: `tok ${t.kind === 'collection' ? 'collectible' : t.kind}`, attrs: { 'aria-hidden': 'true' } }, letter),
    d.h('span', { class: 'what' }, d.h('span', { class: 'name' }, name), ...subs, pointer ? d.h('span', { class: 'sr-only preview-pointer' }, ` ${pointer}`) : null),
    amount,
  );
}

/** A permission's rows: the row, its token's or collection's contract (not for a listed token), and who may take it. */
const allowRows = (d: Dom, ps: readonly EstimatedPermission[], at: HTMLElement, written: Set<string>): (HTMLElement | null)[] =>
  ps.flatMap((p) => [
    allowRow(d, p),
    p.token.kind === 'listed' ? null : idRow(d, p.token.kind === 'collection' ? PREVIEW_TEXT.collection : PREVIEW_TEXT.token, p.token.id, at, written, 'preview-allow-id'),
    idRow(d, allowWho(p), p.spender, at, written, 'preview-allow-id'),
  ]);

/** The row's words for screen readers, after "Estimate: ": "You send 25 USDC", "You get 5 units of an unlisted token". */
export function estimateName(m: EstimatedMovement): string {
  const verb = MOVE_TEXT[m.direction];
  if (m.token.kind === 'unlisted') return `${PREVIEW_TEXT.rowPrefix}${verb} ${groupDigits(m.units.toString())} ${m.units === 1n ? 'unit' : 'units'} of an unlisted token`;
  return `${PREVIEW_TEXT.rowPrefix}${verb} ${displayUnits(m.units, m.token.decimals, m.direction)} ${m.token.symbol}`;
}

/**
 * One estimated row, in the exact card's look (approval.css `.move`), marked as an estimate. `pointer`: for screen
 * readers, where the token's contract is written out (an arriving unlisted token in view: its contract isn't next to it).
 */
function estimateRow(d: Dom, m: EstimatedMovement, pointer: string | null = null): HTMLElement {
  const t = m.token;
  const name = t.kind === 'unlisted' ? MOVE_TEXT.unlisted : t.symbol;
  const letter = t.kind === 'unlisted' ? '?' : t.symbol.charAt(0).toUpperCase();
  const sub: Child[] = t.kind === 'listed' ? [PREVIEW_TEXT.listed(t.symbol)] : t.kind === 'unlisted' ? [MOVE_TEXT.unlistedSub] : [];
  const a = amountText(m);
  return d.h(
    'div',
    { class: `move preview-row ${m.direction}${a.main.length > 16 ? ' stack' : ''}`, attrs: { role: 'group', 'aria-label': estimateName(m) } },
    d.h('span', { class: `tok ${t.kind === 'unlisted' ? 'unlisted' : t.kind}`, attrs: { 'aria-hidden': 'true' } }, letter),
    d.h('span', { class: 'what' }, d.h('span', { class: 'name' }, name), sub.length > 0 ? d.h('span', { class: 'move-sub' }, ...sub) : null, pointer ? d.h('span', { class: 'sr-only preview-pointer' }, ` ${pointer}`) : null),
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
    }
  })();
  return alert(d, level, { class: `preview-line ${code.replace(/_/gu, '-')}`, ...(level === 'danger' ? { attrs: { role: 'alert' } } : {}) }, d.h('strong', { class: 'risk-title' }, parts.lead), ' ', ...parts.rest);
}

/** The card for a view with rows or lines (anything but loading and unavailable). */
function card(d: Dom, view: PreviewView, changed: boolean, ctx: PreviewSlotContext, slot: HTMLElement, fold: HTMLElement): HTMLElement {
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
  const group = (dir: 'out' | 'in', shown: (HTMLElement | null)[], more: HTMLElement | null) => d.h('div', { class: `group ${dir}` }, d.h('h4', { class: 'group-title' }, MOVE_TEXT[dir]), ...shown, more);
  const outs = inView.filter((m) => m.direction === 'out');
  const groups: HTMLElement[] = [];
  // Outflows: each unlisted one with its contract.
  if (outs.length > 0) groups.push(group('out', rowsWithTokens(d, outs, slot, written), null));
  // "You allow" (phase 3): each permission in view with its contract and who may take it; allowances on unlisted
  // tokens the user doesn't have past the first few are counted here and listed in the folded details.
  const allowed = splitPermissions(view.permissions);
  if (allowed.inView.length > 0) {
    const more = allowed.rest.length > 0 ? d.h('p', { class: 'preview-more-line muted' }, PREVIEW_TEXT.moreAllowed(allowed.rest.length)) : null;
    const shown = allowed.inView.flatMap((p) => (allowed.folded.includes(p) ? [allowRow(d, p, PREVIEW_TEXT.allowIn)] : allowRows(d, [p], slot, written)));
    groups.push(d.h('div', { class: 'group allow' }, d.h('h4', { class: 'group-title' }, MOVE_TEXT.allow), ...shown, more));
  }
  // Inflows: no contract rows here, only a pointer to where each unlisted one's is (above in this card, when a row
  // before it already has it whole).
  const ins = inView.filter((m) => m.direction === 'in');
  const pointer = (id: string): Parameters<typeof PREVIEW_TEXT.addressIn>[0] => (written.has(id.toLowerCase()) ? 'above' : (wholeElsewhere(id, slot, fold)?.where ?? 'fold'));
  if (ins.length > 0) groups.push(group('in', ins.map((m) => estimateRow(d, m, m.token.kind === 'unlisted' ? PREVIEW_TEXT.addressIn(pointer(m.token.id)) : null)), rest.length > 0 ? d.h('p', { class: 'preview-more-line muted' }, PREVIEW_TEXT.moreArriving(rest.length)) : null));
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

/** Rows, each unlisted token's followed by its contract. */
const rowsWithTokens = (d: Dom, ms: readonly EstimatedMovement[], at: HTMLElement, written: Set<string>): (HTMLElement | null)[] =>
  ms.flatMap((m) => [estimateRow(d, m), m.token.kind === 'unlisted' ? idRow(d, PREVIEW_TEXT.token, m.token.id, at, written) : null]);

/**
 * The rows in view (every outflow, then at most IN_VIEW_INFLOWS inflows: the coin and Journear's listed tokens first,
 * in the view's order otherwise) and the inflows not in view. Only inflows are ever left out: anything leaving the
 * account is always in view.
 */
export function splitInflows(rows: readonly EstimatedMovement[]): { inView: EstimatedMovement[]; rest: EstimatedMovement[] } {
  const outs = rows.filter((m) => m.direction === 'out');
  const ins = rows.filter((m) => m.direction === 'in');
  const named = (m: EstimatedMovement) => (m.token.kind === 'unlisted' ? 1 : 0);
  const ordered = [...ins].sort((a, b) => named(a) - named(b));
  if (ordered.length <= IN_VIEW_INFLOWS) return { inView: [...outs, ...ordered], rest: [] };
  return { inView: [...outs, ...ordered.slice(0, IN_VIEW_INFLOWS)], rest: ordered.slice(IN_VIEW_INFLOWS) };
}

/**
 * The folded details' card: every inflow (the coin and listed tokens first, as in view), each unlisted one with its
 * contract. An estimate too, with its tag and first line.
 */
function moreCard(d: Dom, ins: readonly EstimatedMovement[], fold: HTMLElement, written: Set<string>): HTMLElement {
  return d.h(
    'section',
    { class: 'preview-card preview-more', attrs: { 'data-basis': 'estimate', 'aria-label': `${PREVIEW_TEXT.moreTitle} (${PREVIEW_TEXT.tag.toLowerCase()})` } },
    cardHead(d, PREVIEW_TEXT.moreTitle),
    d.h('p', { class: 'preview-intro muted' }, PREVIEW_TEXT.intro),
    d.h('div', { class: 'group in' }, d.h('h4', { class: 'group-title' }, MOVE_TEXT.in), ...rowsWithTokens(d, ins, fold, written)),
  );
}

/** The folded details' card for the permissions folded away (review L3 of PR 270), each with its contract and who may take it. */
function moreAllowedCard(d: Dom, ps: readonly EstimatedPermission[], fold: HTMLElement, written: Set<string>): HTMLElement {
  return d.h(
    'section',
    { class: 'preview-card preview-more preview-more-allowed', attrs: { 'data-basis': 'estimate', 'aria-label': `${PREVIEW_TEXT.moreAllowedTitle} (${PREVIEW_TEXT.tag.toLowerCase()})` } },
    cardHead(d, PREVIEW_TEXT.moreAllowedTitle),
    d.h('p', { class: 'preview-intro muted' }, PREVIEW_TEXT.intro),
    d.h('div', { class: 'group allow' }, d.h('h4', { class: 'group-title' }, MOVE_TEXT.allow), ...allowRows(d, ps, fold, written)),
  );
}

/** Whether `id` is written out whole inside `el`. */
const wholeIn = (el: HTMLElement, id: string): boolean => [...el.querySelectorAll('dl.id-rows dd code.id-full')].some((c) => (c.textContent ?? '').toLowerCase() === id.toLowerCase());

/** Whether a view is only the quiet "couldn't try this out" line. */
export const isUnavailableView = (view: PreviewView): boolean => view.rows.length === 0 && view.lines.length === 1 && view.lines[0]?.code === 'unavailable';

/** The slot, in its loading state. Nothing in it is ever a button or a link: it can't answer anything. */
export function previewSlot(d: Dom, ctx: PreviewSlotContext): PreviewSlot {
  const el = d.h('div', { class: 'preview-slot', attrs: { 'data-state': 'loading' } }, statusLine(d, 'preview-loading', PREVIEW_TEXT.loading));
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
      // The card is built inside the slot's place (the last view's card and fold cleared first), so a token's contract
      // can be matched against the rows around it.
      el.dataset.state = changed ? 'changed' : 'result';
      el.replaceChildren();
      el.append(card(d, view, changed, ctx, el, fold));
      // Every inflow again in the folded details, when some aren't in view or an unlisted one's contract is written
      // out nowhere else on the window.
      const { inView, rest } = splitInflows(view.rows);
      const ins = [...inView.filter((m) => m.direction === 'in'), ...rest];
      // One set for both folded cards (D859: an address written out whole once on the window, the folded details
      // included: wholeElsewhere looks outside the fold only).
      const foldWritten = new Set<string>();
      if (rest.length > 0 || ins.some((m) => m.token.kind === 'unlisted' && !wholeElsewhere(m.token.id, el, fold) && !wholeIn(el, m.token.id))) fold.append(moreCard(d, ins, fold, foldWritten));
      // The permissions folded away (review L3 of PR 270).
      const allowed = splitPermissions(view.permissions);
      if (allowed.folded.length > 0) fold.append(moreAllowedCard(d, allowed.folded, fold, foldWritten));
    },
  };
}
