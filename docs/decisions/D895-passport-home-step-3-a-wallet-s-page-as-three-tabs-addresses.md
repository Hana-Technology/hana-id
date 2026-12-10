### D895. Passport Home step 3: a wallet's page as three tabs (Addresses, Security, Move wallet), the phone's "Sign in again" chip, and the move flow in wallet words
- Date 2026-11-23 · Status: the tabs and the chip **decided by the Tech Lead 2026-11-23** (structure A, D888; the chip's
  "Yes", D888's open list); the details below decided while building, **to confirm** (the list at the end) · Built on
  `feat/home-step3-wallet-view` (from `next`), not merged, not deployed: `packages/web/src/auth/home-page.ts`
  (`HOME_WALLET_TABS`, `walletTabs`, `selectTab`, `showView`'s tab branch, `appPage`, the chip: `updateChip`,
  `chipSoon`, `HOME_TEXT.tabs`, `tabsWallet`, `tabsApp`, `chip`, `chipEnding`, `chipEnded`, `MOVE_WORDS`),
  `home-export.ts` (words and one heading level only, below), `css/home.css` (the head, the tabs, the panels, the chip;
  `#home-app-extras` → `.home-tools`); tests `packages/web/test/auth/home-page.test.ts` ("a wallet’s tabs (D895)", "the
  phone’s “Sign in again” chip (D895)"), `home-export.test.ts` (the move flow on its tab, Back and Forward between
  tabs, "the phone’s chip showing or going starts the guard over"), e2e `apps/e2e/tests/home.spec.ts` (tabs and chip,
  three browsers) and the Home specs opening tabs (`homeTab`). Notes on D888 and D893. No API, vault, issuer or contract
  change; `key-reveal.ts`, `approve-guard.ts` and `guard-hint.ts` unchanged.
- **The page** (option A's `a2`–`a5`): the head stays above the tabs: "Your wallets", the `h1` ("Wallet details", or
  "App details" where the person has no wallet), the apps that use the wallet (a labelled group, no longer a heading),
  the question and the coverage line (a label and a sentence, no longer a heading), "Check now". Then the design
  system's tabs: **Addresses** (open first, by default: the addresses and the Support ID), **Security** (Ways to sign
  in, Devices and auto-approve, Your name, in the mock-up's order; step 4 fills it out) and **Move wallet** (the move
  flow alone, the last tab, set to the right on a wider screen). On a phone the three tabs share the width (no sideways
  scroll at 390 or 320 px; under 360 px their icons go).
- **Real tabs**: a `tablist` named "This wallet" ("This app" on "App details"), three `tab` buttons (`aria-selected`,
  `aria-controls`), three `tabpanel`s (`aria-labelledby`; the others `hidden`; each a stop for Tab). One tab stop for
  the list; the arrow keys, Home and End move focus between tabs (roving tabindex) **without opening one**; Enter or
  Space (a button's click) opens it (manual activation: opening a tab adds a history entry, and leaving "Move wallet"
  locks an opened wallet, so an arrow key must not do either by accident). Reduced motion: no transition on the tabs.
- **History**: each tab opened adds one entry in D893's scheme (`home:{tag}:{step}`, nothing else). Back and Forward
  move between the tabs opened, then to "Your wallets"; opening the tab already open adds nothing; "Your wallets"
  goes back to the list's own entry however many tabs were opened (`history.go(-step)`); a wallet opens on Addresses
  every time; nothing is read on a tab change, a Back or a Forward.
- **Move wallet locks when left**: leaving the "Move wallet" tab (another tab, Back, Forward elsewhere, the way back)
  locks and erases a wallet opened there, by the move flow's own `leave()` (the same call as leaving the page, D580,
  D893): no key exists while its panel is hidden. Forward back to the tab shows it collapsed, never a key. The other
  tabs keep what they show (the devices, the ways to sign in, the name) for as long as the wallet's page is open.
- **The phone's "Sign in again" chip** (the rule as revised after PR 122's review, **to confirm**): a small primary
  button, "Sign in again" with a clock icon, fixed at the window's foot in the middle, outside the page's content. It
  shows whenever all of these hold, and then STAYS (it no longer hides over controls, so it doesn't flicker): signed
  in; the bar's notice offers "Sign in again" (the warning or the end); the bar is not stuck (a phone or a tablet: on a
  desktop the bar, and so the notice, is always in view; CSS also hides the chip there); the notice is scrolled out of
  view; and the open view is not a wallet's "Move wallet" tab. While it shows, the page gets room at its foot (from the
  chip's top to the window's bottom, plus 16 px: `--home-chip-space`, `body.home-chip-on`), so the last control can
  always be scrolled clear above it. It is **never shown on "Move wallet"**, in any screen of the move flow, so it can
  never be under or near Continue, Show key or Copy key, by construction (the notice in the top bar stays the way to
  sign in again there). It is re-checked whenever something that matters changes: every redraw of the page (a view or
  tab change, a list or section redraw), the notice's redraw, the bar's resize, and, once a frame, scroll and resize.
  When it shows or goes, the move flow's guard starts over once. Hidden, it takes no click and no focus (`visibility:
  hidden`). Pressed, it scrolls to the top and puts focus on the notice's "Sign in again"; it leaves nothing (the tab
  stays open). Its accessible description says "Your sign-in to Passport Home ends soon." or "…has ended."; the bar's
  live region still announces the notice. (The first build hid it wherever any control or focusable panel was under
  it and kept 48 px from guarded buttons: the review found it then showed at one scroll position only, at the page's
  foot, and that a change inside the move flow without a scroll could leave it near a guarded button until the next
  scroll; replaced by the rule above.)
- **How the safety rules are proven.** (a) Leaving "Move wallet" erases the opened key from the page and from memory:
  unit tests for another tab, Back, "Your wallets" and Forward to a tab opened after it (the secret zeroed, the move
  flow `closed`, the key's box masked, the key's text nowhere in the document), checked to fail when the page doesn't
  call `leave()` on a tab change; e2e in Chromium, Firefox and WebKit with the real derive for another tab, "Your
  wallets" and Forward (three derives, the key read off the page and then searched for in the page's text, markup and
  fields), and Back (D893's test, now Back to Addresses). The chip's press is not a way of leaving: it is never on
  "Move wallet", and pressed elsewhere it keeps the open tab (unit, e2e). (b) The chip is never on "Move wallet": unit
  tests on the flow's closed and expanded screens, after a screen change with no scroll, and after Back to the tab;
  e2e in the three browsers at 320, 360, 390 and 430 px (the closed and expanded screens at every 60 px of scroll),
  and `home-shell.spec.ts` sweeps the flow's guarded confirmation, Continue on screen, top to end in 40 px steps with
  the warning up at 1280, 390 and 320 px: never shown. Elsewhere (the list, Addresses, Security) the e2e sweeps check
  it shows at every position out of the notice's view and that the last control ends at least 16 px above it.
- **The move flow in wallet words, and its heading level** (`home-export.ts`: WORDING AND STRUCTURE ONLY). Nothing
  changes in what is derived, shown, timed, wiped or copied, in any guard, or in how a path or key is derived: with
  every string literal blanked, the file before and after is the same text (SHA-256 prefix `9a5157a48a9a119a` for
  both, checked again after PR 122's review); 9 lines changed, all string literals, one of them the title's tag (`'h3'` → `'h2'`, so the move flow's screen
  titles sit under the page's `h1` in their own panel instead of under "Your name"). `key-reveal.ts` is unchanged.

  | Where | Old | New |
  |---|---|---|
  | Collapsed | "Passport Home can show you the private key of your wallet in this app, so that you can import it into another wallet app." | "Passport Home can show you this wallet’s private key, so that you can add the wallet to another wallet app." |
  | Expanded (the user's wallet) | "…so that you can import it into another wallet app. The wallet keeps working in the app as before." | "…so that you can add the wallet to another wallet app. The wallet keeps working in its apps as before." |
  | Not offered from a link | "You came to this app through a link. … open Passport Home yourself, without the link, and find the app in your list or by its name." | "You came here through a link. … open Passport Home yourself, without the link, and find it under “Your wallets”, or by searching for the app’s name." |
  | Expanded (an app with no wallet of theirs) | "…If it finds one, it can show you its private key, so that you can import it into another wallet app." | "…so that you can add the wallet to another wallet app." |
  | A different address on record | "The address Journear had on record for you in this app is different from this wallet’s." | "Journear’s record shows a different address for this wallet." |
  | Open | "The wallet is locked again 5 minutes after you signed in, when you leave this app’s page, and when you close or reload Passport Home." | "The wallet locks again 5 minutes after you signed in, when you leave “Move wallet”, and when you close or reload Passport Home." |
  | A key shown | "…It is erased from this page 5 minutes after you signed in, when you leave this app’s page, and when you close or reload Passport Home." | "…when you leave “Move wallet”, and when you close or reload Passport Home." |
  | NEAR's first note | "…If that app removes this key from the account, this app loses the wallet too." | "…If that app removes this key from the account, Journear and the apps that use this wallet can no longer use this NEAR account." |
  | Move title | `h3` | `h2` (the panel's section) |

  And in `home-page.ts`: the coverage line no longer adds a move hint on the wallet's page (it said "…below."; the tab is
  right there; `coverageText` keeps it for its callers); for a wallet two or more apps use, the question and answers
  read "these apps" ("Does this wallet need these apps?", "No. If these apps shut down, you can still sign in to this
  wallet through Journear.", "Yes. These apps run their own Google sign-in. If they shut down, you can no longer sign in
  to this wallet.", "Journear can no longer sign you in to this wallet: the sign-in these apps used is gone. If they
  still run, use them.", "Journear hasn’t checked these apps yet."; the badges stay as they are); new: the tabs' names
  "Addresses", "Security", "Move wallet", their list's names "This wallet" / "This app", the chip's "Sign in again"
  and its descriptions "Your sign-in to Passport Home ends soon." / "Your sign-in to Passport Home has ended.".
- **After PR 122's review, also**: Back or Forward to a tab with the tab list above the window (or under a stuck bar)
  scrolls the list back into view just below the bar (smooth only without reduced motion; a scroll, not a bar change,
  so the bar's compensation isn't involved), with focus on the tab; focus leaving the tab list puts the tab stop back on
  the open tab (so Shift+Tab back in lands on it). The head is shorter (the apps' label inside their box, each app with
  where it first runs, side by side; the coverage question read to a screen reader only, the badge on its own line
  above the answer); Security's tools 12 px apart, one group; an address with Copy at its right and the explorer link
  under both; the copy line no longer keeps empty space (Copy and the guarded buttons are on different tabs, and the
  line is at the addresses' foot, moving nothing above it: D888 item 2 no longer applies on this page); Move wallet's
  section without a card, its title 20 px. At 300 px or less (a 390 px phone at 200 % zoom) the tabs wrap onto two
  lines.
- **Headings now**: `h1` "Wallet details"; on Addresses `h2` "Your addresses", "Support ID"; on Security `h2` "Ways to
  sign in", "Devices and auto-approve", "Your name"; on Move wallet `h2` the flow's screen title. No `h3` on the page.
- **Tests' measurements moved** (`home-shell.spec.ts`): Continue and Copy are on different tabs now, so the old "a
  failed copy moves Continue" check is gone (they are never on screen together); the desktop measurement watches the
  open tab under the stuck bar, on NEAR's confirmation (the longest screen, so the page scrolls); the email account's
  notice is measured with a Security tab button in view (the Move tab alone is shorter than a phone's window there).
- **Not in this step** (D888's list): the Security tab's deeper content (step 4); polish (step 5); Cancel and Remove of
  a sign-in inside Home (decided, later, its own security-reviewed change); QR codes; a sign-in timer.
- Address impact: none (no path, key or derivation input changes).
- **To confirm (the Tech Lead)**: (1) the tabs' names and order, Move wallet set apart on the right on a wider screen;
  (2) Addresses open by default every time a wallet opens; (3) manual activation (the arrows move, Enter or Space
  opens); (4) one history entry per tab opened; (5) leaving "Move wallet" locks an opened wallet (a stricter rule than
  before, where only leaving the page did) and the two sentences that now say so ("when you leave “Move wallet”");
  (6) Security's order: Ways to sign in, Devices and auto-approve, Your name; (7) the head above the tabs, with the
  apps as a labelled box and the coverage question read to screen readers only; (8) the chip's words "Sign in again"
  and its place (the window's foot, in the middle), and its rule after the review: shown and kept whenever its
  conditions hold, never on "Move wallet", with room at the page's foot while it shows; (9) the new move-flow sentences
  above, "add the wallet to another wallet app" in place of "import it", the NEAR note's "can no longer use this NEAR
  account", the link note's "or by searching for the app’s name"; (10) "This wallet" / "This app" as the tab list's
  spoken names; (11) the plural coverage words for a shared wallet, with the badges kept singular ("Safe if the app
  closes"); (12) the copy line without its reserved space on this page; (13) Back to a tab scrolling the tab list into
  view.
- Note 2026-11-24 (D901): (a) decided, an entry only for "Move wallet"; (b) the name "Move wallet" kept.
- **For the Tech Lead to decide**: (a) one history entry per tab opened (now) versus an entry only when entering "Move
  wallet", with Addresses ↔ Security replacing the current entry (the reviewer notes 50 toggles leave 50 entries,
  though "Your wallets" rewinds them all at once); (b) whether the tab's name "Move wallet" reads as if the wallet
  leaves Journear (it doesn't: the wallet keeps working in its apps; the key is copied to another wallet app).
- **Not verified**: real iOS Safari and Android browsers (Playwright's WebKit and Chromium only), real screen readers
  (accessible names and descriptions are checked from the browsers' accessibility trees), browser text-only zoom (the
  tokens are in px, so a 200 % root font size changes nothing; checked instead: a 390 px phone at 200 % page zoom, a
  195 px wide layout, for the tab bar and the chip; there the page's own top bar, the lockup and Sign out, is wider
  than the window and the page scrolls sideways: not fixed here), landscape phones (a 640 × 360 window is covered only
  by D888's bar checks).

