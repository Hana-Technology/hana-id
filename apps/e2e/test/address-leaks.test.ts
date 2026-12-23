// The rules of home-addresses.spec.ts's address check (tests/address-leaks.ts), on markup built here: what is a leak,
// and what only matched by chance (2026-12-07, D956's dated line: "“4H44” of an address on record is in the page", from
// the logo's path data).
import { describe, expect, it } from 'vitest';
import { PASSPORT_PATH, WORDMARK_PATH } from '../../../packages/brand/src/logo.ts';
import { LOAD_WATCH_JS } from '../../../packages/web/src/auth/load-watch.ts';
import { addressLeaks, readableMarkup } from '../tests/address-leaks.ts';

const BUILD = '847eb004b222-dirty';
const page = (body: string): string =>
  `<html lang="en"><head><meta charset="utf-8"><meta name="hana-build" content="${BUILD}">` +
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src http://127.0.0.1:5340">` +
  `<link rel="stylesheet" href="/assets/auth-QVI57FTT.css"><script type="module" src="/assets/home-6DCWPNRZ.js"></script><script>${LOAD_WATCH_JS}</script></head>` +
  `<body style="--home-bar-h: 64px;"><svg viewBox="35 38.5 482 114"><g transform="translate(22 33) scale(1.0625)">` +
  `<path d="${WORDMARK_PATH}"></path><path d="${PASSPORT_PATH}"></path></g></svg><img alt="" src="data:image/png;base64,iVBORw0KGgo=">${body}</body></html>`;
/** A Stellar-shaped address (G and 55 base-32 characters) holding `piece`. */
const stellarWith = (piece: string): string => `G${piece}${'A'.repeat(55 - piece.length)}`;
/** An EVM-shaped address holding `piece`. */
const evmWith = (piece: string): string => `0x${piece}${'0'.repeat(40 - piece.length)}`;
/** The words a 4-character pass over all of the markup would have searched (the rule before 2026-12-07). */
const allWords = (html: string): string[] => html.split(/[^0-9A-Za-z]+/u).filter((w) => w.length >= 4 && !/^[0-9]+$/u.test(w));

describe('what only matched by chance: values no one reads', () => {
  it('the logo’s path data (the failure of 2026-12-07: “4H446” in the wordmark)', () => {
    // Every word of the logo's paths a Stellar address could hold (capitals and 2–7): each was a chance match.
    const shaped = allWords(`${WORDMARK_PATH} ${PASSPORT_PATH}`).filter((w) => /^[A-Z2-7]+$/u.test(w));
    expect(shaped).toContain('4H446');
    for (const w of shaped) {
      // An address holding up to 7 of the word's characters: the old rule found their first 4 in the page. (8 or more
      // in a row are a real run of the page, caught by the raw pass as they should be.)
      const a = stellarWith(w.slice(0, 7));
      expect(allWords(page('')).some((x) => x.includes(w.slice(0, 4)) && [...x].every((c) => a.includes(c))), w).toBe(true);
      expect(addressLeaks(page(''), '', [a]), w).toEqual([]);
    }
  });

  it('the page’s asset hashes (a Stellar address’s alphabet), the build id (hex, as an EVM address is) and inline CSS', () => {
    for (const a of [stellarWith('6DCW'), stellarWith('QVI5'), evmWith('b004'), evmWith('847e')]) expect(addressLeaks(page(''), '', [a]), a).toEqual([]);
    const shown = readableMarkup(page(''));
    for (const gone of ['6DCWPNRZ', 'QVI57FTT', BUILD, WORDMARK_PATH.slice(0, 30), 'translate(22', '38.5 482', '--home-bar-h', 'iVBORw0K', 'connect-src']) expect(shown).not.toContain(gone);
  });
});

describe('what only matched by chance: the page’s own capitals', () => {
  it('the load watcher’s source (the failure of 2026-12-23: “CRIP” in its “SCRIPT”)', () => {
    const shaped = allWords(LOAD_WATCH_JS).filter((w) => /^[A-Z2-7]+$/u.test(w));
    expect(shaped).toContain('SCRIPT');
    for (const w of shaped) expect(addressLeaks(page(''), '', [stellarWith(w)]), w).toEqual([]);
  });

  it('a Support ID and the network’s name, in the text and in a label', () => {
    const body = '<p>Support ID <span>HANA-52AW-Y2TP</span></p><p>NEAR: hidden</p>';
    for (const w of ['HANA', '52AW', 'Y2TP', 'NEAR']) expect(addressLeaks(page(body), 'Copy HANA-52AW-Y2TP\nNEAR', [stellarWith(w)]), w).toEqual([]);
  });

  it('the same letters anywhere else are still a leak: another script, the watcher changed, a word of its own', () => {
    const a = stellarWith('CRIPTS');
    for (const body of ['<script>var a="CRIP"</script>', `<script>${LOAD_WATCH_JS}var a="CRIP"</script>`, '<p>CRIP</p>']) expect(addressLeaks(page(body), '', [a]).length, body).toBeGreaterThan(0);
    for (const body of ['<p>52AW</p>', '<p>HANA-52AW</p>', '<p>52AW-Y2TP</p>', '<p>NEAR52AW</p>']) expect(addressLeaks(page(body), '', [stellarWith('NEAR52AWY2TPHA')]).length, body).toBeGreaterThan(0);
  });
});

describe('what is still a leak', () => {
  const G = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
  const EVM = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';

  it('4 characters as a word of their own: in the text, an id, a class, a data attribute, a link elsewhere, a label', () => {
    for (const body of [
      '<p>Wallet GA7Q</p>',
      '<div id="w-GA7Q"></div>',
      '<div class="addr GA7Q"></div>',
      '<div data-addr="…UJVS…"></div>',
      `<a href="https://stellar.expert/explorer/testnet/account/${G.slice(0, 6)}">x</a>`,
      '<button aria-label="Copy 2c75">x</button>',
      '<span>0x2c75…5c23</span>',
    ]) expect(addressLeaks(page(body), '', [G, EVM]).length, body).toBeGreaterThan(0);
    expect(addressLeaks(page(''), 'Copy 7SOW', [G]).length).toBeGreaterThan(0);
  });

  it('8 or more characters anywhere, the values taken out of the 4-character pass included', () => {
    for (const body of [
      `<svg><path d="M0 0 ${G.slice(10, 18)}"></path></svg>`,
      `<div style="--a: ${G.slice(20, 28)}"></div>`,
      `<script src="/assets/${G.slice(30, 38)}.js"></script>`,
      `<meta name="x" content="${EVM.slice(10, 18).toLowerCase()}">`,
      `<img src="data:image/png;base64,${EVM.slice(2, 10)}">`,
    ]) expect(addressLeaks(page(body), '', [G, EVM]).length, body).toBeGreaterThan(0);
  });

  it('nothing in a page that holds none of it', () => {
    expect(addressLeaks(page('<p>Your addresses stay hidden until you press “Show my addresses”.</p>'), 'Show my addresses', [G, EVM, EVM.toLowerCase()])).toEqual([]);
  });
});
