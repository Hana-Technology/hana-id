### D906. Eight points of D901 to D905 confirmed by the Tech Lead; under reduced motion the loading spinners fade slowly instead of standing still
- Date 2026-11-24 · Status: the eight points below **confirmed by the Tech Lead 2026-11-24** (their reply: "confirm all");
  item 5 built here, amending D905 (item 2, "To confirm" 7), with a row of "Superseded or amended"; the pulse's values
  and the details under "To confirm" decided while building · Built: `packages/brand/components.css` (`@keyframes
  jp-spin-pulse` and the spinners' rule at the end of the reduced-motion block), `apps/admin/public/app.css` (its copy,
  by `pnpm --filter @hana-id/admin sync-brand`), `apps/demo/src/style.css`, `apps/stamps/src/ui.css`,
  `apps/console/web/src/styles.css` (a comment only). Tests: `packages/brand/test/brand.test.ts`,
  `apps/demo/test/brand.test.ts`, `apps/stamps/test/ui/guards.test.ts`, `apps/console/web/test/design.test.tsx`,
  `apps/e2e/tests/home.spec.ts`, `apps/e2e/tests/demo.spec.ts`, `apps/e2e/tests/stamps.spec.ts`. Docs: `README.md` (the
  brand row), `apps/e2e/README.md`; a dated note under each of D901, D902, D903, D904 and D905.
- **Confirmed** (each was merged as "decided while building, to confirm"; only these eight, every other point to
  confirm in those entries stays open):
  1. App names refused as versions ("Passport V8", "Passport V60", "Passport 24.7", "Passport 1.1.1.1", each with
     "Passport" alone): kept (D903, "To confirm" 8).
  2. "Passport 2,0" and "Passport 2 0" (a comma or a space as the version's dot) still pass: left as is (D903, "What it
     still misses").
  3. After a cancel when the devices could not be signed out, "Devices already signed in to this wallet stay signed in
     until their sign-in ends.": confirmed (D902, amendment 3).
  4. "Show email sharing" offered even when the line already says nothing is shared: confirmed (D901, (e)).
  5. Reduced motion: the loading spinners switch to a slow pulse instead of standing still: built here (below; D905,
     "To confirm" 7).
  6. The two developer messages reworded to "Gas prices are too high for sponsorship right now, try again later" (D905,
     text 2 and item 3a): confirmed.
  7. Three different operators for the pinned CKD key's sources on production: kept at three (D904, (B)).
  8. `@hana-id/core/display-safe` stays internal, not a supported partner export: confirmed (D904, (A) (a)).
- **5. The loading spinners under reduced motion.** D905 ended every animation of the brand's components at once, so a
  spinner became a still three-quarter ring, and a still ring can look like a frozen page during a long wait (the
  partner console's sign-in button, its email sign-in test's Execute button, the stamps site's working slot). **Decision:** under `prefers-reduced-motion: reduce` the loading spinners stop turning and
  fade instead: `animation: jp-spin-pulse 2s ease-in-out infinite !important`, with `@keyframes
  jp-spin-pulse{50%{opacity:.6}}`, so the ring goes from full opacity to 60% and back every 2 seconds, for ever. Opacity
  only: no turning, no movement, no change of size; the ring keeps its shape and stays where it is (its gap at the
  right). Everything else keeps D905's rule and ends at once.
- **The values**: 2 s a cycle (slow enough not to read as motion, quick enough to show within a moment that the page is
  working); 0.6 at the middle, because the brand's spinners as shipped sit in a disabled button (`.jp-btn[disabled]`,
  `opacity:.45`), so the ring's real opacity is the product of the two: with 0.4 it ran between about 45% and 18%, with
  0.6 between about 45% and 27%; ease-in-out (no sudden step).
  Nothing flashes: one soft fade out and back in every 2 seconds.
- **Which spinners**, all of the product's own stylesheets searched (every `@keyframes`, `infinite` and `rotate(` in
  the repo outside `legacy/`): the brand's three (`.jp-btn .spin`, `.jp-provider .spin`, `.jp-iconfield .spin`), used by
  the partner console (its sign-in and Execute buttons), the stamps site (the collect button) and available to every
  page; the demo's own (`.progress::before` while signing in, `.stage::before` on the NEAR card); the stamps site's own
  (a working slot's line, `.pp-slot[data-status='working'] .pp-text::before`). The sign-in and approval windows and
  Passport Home (`packages/web`) and the admin portal draw no spinner today (their `base.css`, `home.css` and
  `app.css` rules cover a modal, placeholders, tabs and nav links: unchanged).
- **How each wins over the rule for everything**: the brand's spinner rule sits in the reduced-motion block after the
  rule for everything and is more specific (`.jp-btn .spin`, two classes, over `[class^="jp-"] *`, one), both
  important, so it wins in every browser whatever the order. The demo's rule is `body .progress::before, body
  .stage::before` (one type more than the brand's `[class*=" jp-"] *::before`, for when they sit inside a `.jp-card`);
  the stamps' is `.pp .pp-slot[data-status='working'] .pp-text::before, .pp .jp-btn .spin` (over its own `.pp *`). The
  partner console's own rule (`*`, no specificity, duration only) outranks nothing and names no animation, so the
  brand's pulse stays; a comment there says to keep it so. Each consumer uses the brand's exact declaration (its tests
  read it from `components.css`).
- **Found while building**: the demo's reduced-motion `.result { animation: none; }` lost to `.result`'s own animation
  later in the same file (same specificity, later wins). Inside a `.jp-card` the brand's rule still ended the fade at
  once, so nothing moved; it is now `body .result` and stops it wherever it sits.
- **Not a spinner, unchanged (still ends at once)**: the loading placeholders (`.jp-skel` and Passport Home's
  skeleton lines), the stamps site's marching outline on a working slot (`pp-march`; its line's spinner pulses), the
  inked stamp, toasts, the modal, fades, shakes, the radio's dot and every transition.
- **JavaScript**: nothing picks a spinner's behaviour from `prefers-reduced-motion`. The two scripts that read it
  (Passport Home's tab scroll, smooth only without it; the stamps site's inked animation, skipped with it) concern
  neither spinners nor this change.
- Tests: the brand's (the spinner rule's three selectors and its one declaration, the keyframes changing opacity alone,
  each spinner selector outranking all 12 of the rule for everything, the spinners still turning without reduced
  motion, every rule that uses `jp-spin` being one the pulse names, nothing else using the pulse or keeping a repeat,
  the placeholder the only other repeat); the demo's, the stamps site's and the partner console's (their rules as
  above, the brand's declaration, nothing else moving); e2e in Chromium, Firefox and WebKit: Home (the three brand
  spinners run `jp-spin-pulse` for ever, 2 s, ease-in-out, keyframes of opacity alone; the radio's dot and `.jp-skel`
  once in under 1 ms; without reduced motion `jp-spin` with keyframes of transform), the demo (both spinners inside a
  `.jp-card` pulse, the results' fade is `none`), the stamps site (a working slot's two spinners pulse, its outline's
  march is `none`). Removing the brand's spinner rule fails three of the brand's tests.
- Address impact: none (no path, key or derivation changed). No user-facing text added or changed.
- **To confirm** (decided while building): (1) the values: 2 s a cycle, 60% at the middle, ease-in-out, for ever; (2)
  the loading placeholders (`.jp-skel`, Home's skeleton lines) stay still, as they are not spinners (they could pulse
  the same way); (3) the stamps site's marching outline on a working slot stays still (its spinner pulses beside it);
  (4) the demo's `.result` fix above.
- Not verified: a real device with its own reduced-motion setting (only Playwright's emulation, in Chromium, Firefox and
  WebKit); how the pulse looks on the partner console's and the stamps site's real buttons (checked by computed styles,
  not by eye); nothing deployed.
- Note 2026-11-25 (D917): to-confirm (1), the values (2 s a cycle, 60% at the middle), and (2), the loading
  placeholders staying still, **confirmed by the Tech Lead**. (3) and (4) were not put: still to confirm.


Amends: D905
