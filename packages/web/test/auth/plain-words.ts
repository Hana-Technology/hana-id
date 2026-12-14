// The plain-wording rule's check for the rendered window (D853): no chain jargon above the fold, in Journear's own
// words. Left out: the folded details (technical on purpose), code values (addresses, account ids, methods, the raw
// bytes of a message), a message's own text (and a reviewed call's quoted words) and the values a request names in bold (an asset code, a recipient).
import { afterAll, expect } from 'vitest';
import { shortId } from '@hana-id/core/decode';
import { ZERO_COST, ZERO_COST_ALLOWED, ZERO_COST_ALLOWED_REVIEWED, jargonWords } from '../../../core/test/plain-words.ts';

/** The window's own words above the fold. */
export function plainAboveFold(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const n of Array.from(copy.querySelectorAll('details, code, pre, dd strong, div.summary-quote'))) n.remove();
  return (copy.textContent ?? '').replace(/\s+/gu, ' ');
}

/** Collects every rendered window of a test file and fails the file if any says jargon above the fold. */
export function jargonWatch(): (el: Element) => Element {
  const hits: string[] = [];
  afterAll(() => expect(hits).toEqual([]));
  return (el) => {
    const words = plainAboveFold(el);
    const m = jargonWords(words);
    if (m.length > 0) hits.push(`“${m.join('”, “')}” in: ${words}`);
    // The renderer's own fixed rows and notes too (review of PR 80): no claim that the request costs nothing, outside
    // the allowlist (the demo check-in's sentences).
    // A reviewed call's own sentences only on a reviewed screen (D885: the page marks it `data-reviewed`).
    const allowed = [...ZERO_COST_ALLOWED, ...(el.matches('[data-reviewed]') || el.querySelector('[data-reviewed]') ? ZERO_COST_ALLOWED_REVIEWED : [])];
    const z = ZERO_COST.exec(allowed.reduce((t, a) => t.split(a).join(' '), words));
    if (z) hits.push(`zero-cost claim “${z[0]}” in: ${words}`);
    hits.push(...idProblems(el));
    hits.push(...retiredWording(el));
    return el;
  };
}

/**
 * D1007 piece 1 (the wording pass): wordings that left the request window's view, held on every rendered window.
 * "acts as you" (now "done in your name"); the superseded forms of a message's note and of the line after Approve;
 * a message's note without its caution (a live app's "It counts everywhere", a test app's "counts with real money
 * too"); "every network" above the fold of a message Journear reads (its note says
 * what signing means; the fact is in the fold, where it must then be); and "(Ethereum-style)" on the account row when
 * the Network row under it names the network.
 *
 * D1011 (piece 2, titles without method names): the amber line's old form ("This uses … (method). It may …"); a
 * NEAR call's title or line that names a method in brackets ("Use stamps.testnet (collect)"); and the sentence about
 * the title ("The title is only what the program says it does") under the title that claims nothing ("Use an unknown
 * program").
 */
export function retiredWording(el: Element): string[] {
  const out: string[] = [];
  const words = plainAboveFold(el);
  if (/\bacts? as you\b/iu.test(words)) out.push(`retired wording “acts as you” in: ${words}`);
  // The wordings PR 300's first version had, superseded by the Tech Lead's on 2026-12-10, and the ones before them.
  for (const old of ['Signing means you agree to this message', 'Read all of it.', 'to see the result', 'Sign only if you agree with what the message says']) {
    if (words.includes(old)) out.push(`retired wording “${old}” in: ${words}`);
  }
  const above = [...el.children].filter((c) => !c.matches('details'));
  const inView = (sel: string) => above.some((c) => c.matches(sel) || c.querySelector(sel) !== null);
  if (inView('.message-agree')) {
    const note = above.flatMap((c) => [...(c.matches('.message-agree') ? [c] : []), ...c.querySelectorAll('.message-agree')])[0]?.textContent ?? '';
    if (!/It counts everywhere, not only in |counts with real money too/u.test(note)) out.push(`a message’s note doesn’t say its signature counts beyond this app: ${note}`);
    if (/every network/iu.test(words)) out.push(`“every network” above the fold of a message: ${words}`);
    if (!/counts on every network/u.test(el.querySelector('details p.no-network-detail')?.textContent ?? '')) out.push('a message’s fold doesn’t say its signature counts on every network');
  }
  if (/\bThis uses \S+ \(/u.test(words)) out.push(`retired wording “This uses … (method)” in: ${words}`);
  // D1054 (piece 5): the shorter automatic-approvals window says none of its old lead sentence, amber line or note
  // above the fold (they are in the fold, or gone); the window with the switch off keeps them, as before.
  if (el.matches('div.consent-simple') || el.querySelector('div.consent-simple')) {
    for (const old of [/wants \S+ to approve some requests without asking you each time/u, /will approve requests that match the rules below/u, /Approvals made under these rules go to/u, /Stopping doesn’t cancel the ones it already has/u]) {
      if (old.test(words)) out.push(`retired wording ${old} above the fold of the shorter automatic-approvals window: ${words}`);
    }
  }
  const said = above.flatMap((c) => [...(c.matches('h2.summary-headline, p.summary-line') ? [c] : []), ...c.querySelectorAll('h2.summary-headline, p.summary-line')]).map((n) => n.textContent ?? '');
  for (const t of said) {
    // "Use the program … (deposit)" stays for a program on Journear's list (its function's name can be trusted there).
    if (/^Use (?!the program )[^(]*\((?!attaching )/u.test(t)) out.push(`a method’s name in a title or a line: ${t}`);
    if (t.startsWith('Use an unknown program') && words.includes('The title is only what the program says')) out.push(`the sentence about the title under a title that claims nothing: ${t}`);
  }
  for (const dl of Array.from(el.querySelectorAll('dl.account-facts'))) {
    const terms = Array.from(dl.querySelectorAll('dt')).map((t) => t.textContent);
    if (terms.includes('Network') && /\(Ethereum-style\)/u.test(dl.textContent ?? '')) out.push('“(Ethereum-style)” beside a Network row');
  }
  return out;
}

/**
 * D859's rules on a rendered window, above the fold: every short form in a sentence is the short form of a value
 * written out whole in a row (the same value), hidden from screen readers with a spoken pointer; every whole value has
 * exactly one row; a numbered value ("account 1") has a row labelled with its number; no sentence (outside the rows)
 * holds a value that has a row; and D876's: every whole value is in one piece. Returns what breaks them.
 */
export function idProblems(el: Element): string[] {
  const out: string[] = [];
  const above = [...el.children].filter((c) => !c.matches('details'));
  const q = (sel: string) => above.flatMap((c) => [...(c.matches(sel) ? [c] : []), ...c.querySelectorAll(sel)]);
  const fulls = q('dl.id-rows dd').map((dd) => dd.textContent ?? '');
  const norm = (v: string) => (/^0x[0-9a-fA-F]{40}$/u.test(v) ? v.toLowerCase() : v);
  const counts = new Map<string, number>();
  for (const f of fulls) counts.set(norm(f), (counts.get(norm(f)) ?? 0) + 1);
  for (const [f, n] of counts) if (n !== 1) out.push(`${f} has ${n} rows`);
  for (const s of q('code.short-id')) {
    if (s.closest('p.account') || s.classList.contains('own-account')) continue;
    const short = s.textContent ?? '';
    if (!fulls.some((f) => shortId(f) === short)) out.push(`short form ${short} has no row with its whole value`);
    if (s.getAttribute('aria-hidden') !== 'true') out.push(`short form ${short} is read aloud`);
    // The spoken pointer, when there is one, points the right way: to its row below, or above.
    const hint = s.nextElementSibling?.matches('.sr-only') ? s.nextElementSibling.textContent : null;
    const row = q('dl.id-rows dd').find((dd) => shortId(dd.textContent ?? '') === short);
    if (hint && row) {
      const below = (s.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      if (hint !== (below ? ' (written out below)' : ' (written out above)')) out.push(`short form ${short} says “${hint}” but its row is ${below ? 'below' : 'above'}`);
    }
  }
  // D876: each whole value is its exact text in four-character spans with a line-break opportunity between them and
  // nothing else (no space, no other element), unspaced unless the counterparty groups are switched on.
  for (const c of q('code.id-full')) {
    const v = c.textContent ?? '';
    const kids = [...c.childNodes];
    const shape = kids.every((k, i) => (i % 2 === 0 ? (k as Element).matches?.('span.grp') && (k.textContent ?? '').length <= 12 : (k as Element).tagName === 'WBR'));
    if (!shape || kids.length % 2 === 0 || /\s/u.test(v) || c.classList.contains('grouped')) out.push(`${v} isn’t shown in one piece`);
  }
  const labels = q('dl.id-rows dt').map((dt) => dt.textContent ?? '');
  for (const n of q('.id-number')) if (!labels.some((l) => l.endsWith(`(${n.textContent})`))) out.push(`${n.textContent} has no row`);
  // A sentence never repeats a whole value that has its own row (it would be the place a look-alike hides).
  const sentences = q('h2.summary-headline, p.summary-line, p.risk-lead, ul.risk-more > li').map((x) => {
    const c = x.cloneNode(true) as Element;
    for (const r of Array.from(c.querySelectorAll('dl.id-rows'))) r.remove();
    return c.textContent ?? '';
  });
  for (const f of fulls) if (sentences.some((t) => t.includes(f))) out.push(`${f} is whole in a sentence as well as its row`);
  return out;
}

/** What a sighted user reads in `n`: its text without the screen-reader-only words (D859's "(written out below)"). */
export function shownText(n: Element | null | undefined): string | undefined {
  if (!n) return undefined;
  const copy = n.cloneNode(true) as Element;
  for (const x of Array.from(copy.querySelectorAll('.sr-only'))) x.remove();
  return copy.textContent ?? '';
}
