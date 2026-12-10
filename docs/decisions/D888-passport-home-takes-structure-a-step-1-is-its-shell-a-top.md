### D888. Passport Home takes structure A; step 1 is its shell: a top bar that holds who is signed in, Sign out and the sign-in's notice and covers nothing, the guard started over by any change of layout, one section pattern, one 1040 px width
- Date 2026-11-23 · Status: the structure, "wallet" as the main noun and Back inside Home **decided by the Tech Lead
  2026-11-23**; step 1's details decided while building, to confirm; two of them **confirmed by the Tech Lead
  2026-11-23** from their description, not hand-tested ("confirm 1 to 8": the desktop shift when the notice appears,
  the guard starting over), the split at the end of "To confirm (the Tech Lead)" · From the Passport Home design review of
  2026-11-19 (three structures A, B, C; its "Step 1: the shell, no wording change" and its quick wins) · Built on
  `feat/home-shell-step1`: `packages/web/src/auth/home-page.ts` (`topBar`, `HOME_SKIP_TEXT`, `renderAccount`,
  `replaceWho`, `renderShell`, `COPY_FAILED`, `appPage`, `frontPage`), `auth/css/home.css` (the shell, the section
  pattern, the app page, `.home-who-lines-N`), `auth/home-email.ts` (`titleTag`); tests
  `packages/web/test/auth/home-page.test.ts` ("the shell (D888)"), `home-export.test.ts` ("D888: a change of layout
  around the move flow starts the guard over"; a selector), `apps/e2e/tests/home-shell.spec.ts` (new, three browsers).
  Notes on D553 and D878.
- **The Tech Lead's decisions** (2026-11-23):
  1. **Structure A** ("for the home structure I like option C but let's go with A, as you said C could be added
     later"): the user's wallets as a list, then one wallet's page with tabs Addresses / Security / Move wallet; "Your
     account" for what covers every wallet (Devices, Your name); "Other apps" last. Built in the review's five steps.
     Option C's task-led front page may be added later as a front door. Option B is rejected: the page would stay long,
     and the move-wallet flow would stay at its bottom.
  2. **"Wallet" is the main noun** in Passport Home in place of "app" ("Your wallets", "Wallet details"): what people own
     is a wallet, and several apps can share one. Applied from step 2 onward, with a plain-wording review of each
     renamed string. **Built in step 2, D893** (its old → new table).
  3. **The browser's Back button works inside Home**: it returns to the wallet list instead of leaving Home and losing
     the 15-minute in-memory sign-in. To be built in step 2 or 3 with same-URL history entries that carry no data. This
     amends the spirit of D555 ("the page never changes its own URL": the URL still never changes) and keeps D553
     (nothing stored: no state in the history entry, no storage). **Built in step 2, D893** (each entry holds one
     opaque marker, `home:{random tag}:{step}`, nothing of the person, a wallet or an app).
- **Step 1, built here**: the shell only. No wording changes (one new string, the skip link's, below), nothing moves
  between pages, no button does anything new, no API, vault, issuer or contract change; Home still keeps nothing and
  takes no owner proof (D553, D619); the page never changes its URL (D555); no inline style attribute or handler (the
  bar's height reaches CSS through the CSSOM, which the CSP allows). Where a shell choice was neutral between the
  structures, the variant that suits A was taken: A's top bar, A's 1040 px frame and one width for the wallet page, A's
  spacing and section cards (`options/a` and `options/shared/proto.css` of the review).
  1. **A top bar that covers nothing** (as amended after PR 109's review, below). The static lockup header
     (`HOME_HEADER`, unchanged) is now the page's one `header`. While signed in, the page puts in it "Signed in with
     Google" / "Signed in as {address}" and Sign out (moved out of the page's heading row; the same ids, words and
     behaviour), in a plain part of the header (no `nav`: it holds no navigation; step 2 adds a labelled one when there
     is some). The sign-in's notice (`#home-banner`: "ends in about N minutes", the end, and signing in again: "Finish
     signing in with Google in the other window." with Cancel, or the email code screens) is the bar's last row: the bar
     grows when it shows and **nothing is ever drawn over the page**. Its words, timing, buttons and live region are as
     before (D553); the live region is one element kept for the page's life. A sign-in again that fails (the browser
     blocked its window, Google's cancel, a check that failed) is said there too, under the notice, with Dismiss, no
     longer at the top of the page's content. The email code screens' titles there are no headings (a paragraph in
     the heading's place, `homeEmailStep` `titleTag`), so no heading comes before the page's `h1`.
     - **On a desktop** (a mouse, a window at least 641 × 600 px) the bar stays at the window's top (sticky); focus that
       scrolls the page stops below the bar as it is at that moment, the notice included (`scroll-padding-top` from
       `--home-bar-h`, which a ResizeObserver keeps on the root); an email code screen in the stuck bar is never taller
       than the window (`100dvh`) and scrolls inside itself. Scroll anchoring is off there (`overflow-anchor: none` on
       the root and the body): when the bar grows, what is in view moves down by as much in all three browsers, out
       from under the bar, instead of being kept in place under it.
     - **On a phone or a tablet** (any other window) the bar scrolls with the page, in option A's phone layout: the
       lockup and Sign out on the first row, who is signed in on its own line under them (an email address wrapping at
       its own break points), then the notice. The code screens are in the page's flow, so the page scrolls to every
       control however short the window (checked at 390 × 844, 320 × 568, 640 × 360 and 320 × 300).
     - **When the notice comes, changes or goes**: on a desktop what is in view moves by the bar's change (above). On a
       phone, scrolled past the bar, what is in view stays put: Chromium and Firefox anchor scrolling, and where the
       browser didn't (WebKit, every iPhone: it reports `overflow-anchor` but doesn't anchor here) the page scrolls by
       what is missing, in the bar's ResizeObserver callback, before the paint (not when the bar's width changed too, a
       window resized). At the page's top the page moves by the bar's change. The warning and the end keep one height
       (the longest of their sentences, ui.ts `reservedLine`), so the one becoming the other moves nothing. Item 5 makes
       any remaining move harmless for the guarded buttons.
     - **The who line keeps its height** when the sign-in ends and the address is masked (D689): the page measures the
       line's box against its line height and keeps that many lines (a class on the bar's account part, at most 4) for
       the rest of that sign-in, so the bar's height doesn't change then.
  2. **The copy line keeps its space.** "This browser can't copy for you. …" / "This browser didn't allow the copy. …"
     keeps the space of the longest sentence it may say on that page (ui.ts `reservedLine`, as D878's line), at the foot
     of the addresses' card (of the Support ID's box when there are no addresses), so nothing anywhere moves when it
     appears or goes; its words and 4 seconds are unchanged. (A reserved line also loses the page's 8 px paragraph
     margin on Home: D878's own line under the move flow's buttons grew by 8 px when its words appeared.)
  3. **One section pattern**, on the front page and an app's page: sections 40 px apart with no dividers (A's rhythm;
     the dividers were on some sections only), each section's parts 12 px apart and a sub-heading 24 px below what is
     above it (this closes the extra gap under "Your name"'s heading). The tools (Devices and auto-approve, Ways to sign
     in, Your name, Move this wallet) sit in a card each (A's section cards, without A's icons or header rows). "Your
     apps" and an app's details are wrapped in `section` elements (layout only).
  4. **One width**: the bar and the page share one column of at most 1040 px (was 760 px), and everything on a page
     uses it: the app lists (three cards a row on a desktop), the app's box (its apps side by side), the tool cards, and
     on an app's page the addresses (one card, a row per chain, as A) beside the Support ID (a quiet box) from 900 px,
     one above the other below that. Reading text (sentences, alerts, the move flow's steps) stops at 720 px. The lockup
     is 148 px (128 px on a phone; was 168 px).
  5. **A guarded button that moved starts the move flow's guard over.** The page calls the guard's `rendered()`
     (Continue, Show key and Copy key off again until a fresh 1 s wait and a new arming gesture) whenever the bar's
     height changes, the notice is redrawn, the refusal at the top of the page changes, or anything above the move flow
     on an app's page changes height (its details, devices, ways to sign in, the name: ResizeObservers). And a
     catch-all, whatever moved a button (an element nobody watches, a scrollbar, WebKit's page move, the key's box
     growing when the key is shown): in capture-phase `pointermove`, `pointerdown` and `keydown` listeners, registered
     before the guard's own, the page compares each guarded button's place in the page (its top and left plus the
     scroll, so scrolling alone changes nothing) with its place when the guard last started over or saw an input; if
     it differs, the guard starts over before the input reaches it. So a press aimed at what was under the pointer
     can't land on a guarded button as an action (the first review's scenario: an email user, the box ticked and the
     guard armed, finishes "Sign in again" in the notice; the notice goes; a second tap would have landed on Show key).
     `approve-guard.ts`, `key-reveal.ts` and `home-export.ts` are untouched (D878: the guard byte for byte, its hash
     test unchanged); the page wraps the guard it hands the move flow. Without ResizeObserver, the page's own triggers
     and the catch-all still do it.
  6. **Toasts on a phone** start below what is left of the bar in the window (`--home-bar-bottom`, kept by the page on
     scroll and on the bar's resize; 16 px from the top once the bar has scrolled away), and never lower than 40 % of
     the window (`40dvh`), whatever the bar holds: a toast never sits on Sign out or the notice's buttons, and never
     lands below the window.
  7. **Accessibility and targets**: a skip link before the bar ("Skip to content", shown when it has focus; it moves
     focus to `main#app` and never follows its `#app`, so the address doesn't change); one `header`, one `main`, no
     `nav`; explorer links at least the controls' height (32 px, 44 px on a touch screen, `--jp-control-sm`); the
     address labels in sentence case as written ("Ethereum-style (Ethereum and similar networks)") instead of 11 px
     capitals (a CSS `text-transform` only: the strings were already in sentence case).
- **Amended after PR 109's review (2026-11-23).** The first build hung the notice under the bar, over the page, and
  claimed nothing in the page moved. The review measured that it covered the page's heading at every size and, on an
  app's page at 390 and 320 px, "Back to all apps" (a tap there hit "Sign in again", and after the end Back couldn't be
  reached by touch); that the focus offset never applied (`--home-bar` was defined on `body` and read on the root:
  `scroll-padding-top` was `auto`, and a Copy button got focus under the bar); that the who line's height wasn't kept
  (its lines were counted with `getClientRects()` on a flex item, always one: the bar went 123 → 103 → 95 px for an
  email user at 390 px across the end and a sign-in again, moving everything below); and that the guard didn't start
  over when the notice went. The coordinator decided the design change above (the notice in the bar, the bar sticky
  only on a desktop, option A's phone bar), **to confirm with the Tech Lead**.
- **Amended again after PR 109's second review (2026-11-23).** Scrolled on a desktop, Chromium and Firefox kept a control
  just under the bar in place while the bar grew over it (measured: a Copy button at y = 80 under the 64 px bar; the
  notice's text at its centre once the bar was 130 px): scroll anchoring is now off under the stuck bar. A phone's toast
  could be placed below the window while the email code screens were in the bar (bar 477 px at 320 × 568, toast at
  494–544): now below what is left of the bar, at most 40 % down. The catch-all of item 5, WebKit's scroll by what it
  didn't anchor, and the one height for the warning and the end were added at the review's request.
- Measured (`apps/e2e/tests/home-shell.spec.ts`, Chromium, Firefox and WebKit):
  - Before step 1: Continue (the move flow's guarded step, 1280 × 720, its place in the page) at y = 1904, 1985 with the
    notice (+81 px), 2013 with the copy line too (+109 px).
  - Now, a Google account. 1280 × 720 (the bar 64 → 130 px): a focused Copy button 16 px under the bar moved down with
    the page, 80 → 146 px (Chromium, Firefox) and 81 → 147 px (WebKit), still below the bar and the element at its own
    centre. 390 × 844 (85 → 222 px) and 320 × 568 (85 → 241 px): Continue, in the window's middle, kept its place in all
    three browsers (672 → 672; 377 → 377 in Chromium, 396 → 396 in Firefox and WebKit). The end kept the warning's
    height (130, 222, 241 px). Continue was off again after the notice came, after the end and after signing in again,
    then could be armed. With the notice up and after the end the heading, Back, Continue and a Copy button focused by
    Tab are each the element at their own centre. A failed copy's line moved Continue's place in the page by 0 px.
  - An email account with a long address, the end by the API's 401, a sign-in again by code, then the notice: at 390 ×
    844 the who line 40 → 40 → 40 px and the bar 105 → 242 → 105 → 242 px; at 320 × 568 the who line 60 → 60 → 60 px and
    the bar 125 → 281 → 125 → 281 px; what was in view (Search at the end, the move flow's button at the notice) kept its
    place in the window in all three browsers. A toast with the code screens in the bar: at 320 × 568 at 22–88 px
    (Firefox, WebKit; 236–300 px in Chromium, whose scroll event came after the toast, the 40 % cap holding it) and at
    640 × 360 at 83–137 px.
- Not done: the key's box (`.secret`, shared with the export window) still grows when a long key wraps on a narrow
  screen (a Stellar key to 3 lines at 320 px), moving the tick box and Show / Copy key; reserving its height would need
  the key's length at the box's width, which no Home-only CSS can say. The catch-all (item 5) starts the guard over when
  it does, so a press can't land on a button it moved.
- Left as they were (they are a structure or a wording decision, steps 2 to 5): the "Back to all apps" button and the
  page's own Back (D555, decision 3 above); "App details", "Your apps" and every other noun (decision 2); tabs, "Your
  account", moving Devices and Your name off an app's page, the move flow's place; one clickable row per card; new empty
  or loading states. A refusal of the page's own actions (`#home-notice`, e.g. a search that failed) still appears at
  the top of the page's content; it answers the user's own action on the front page, and on an app's page it starts
  the guard over.
- Address impact: none (no path, key or derivation input changes).
- To confirm (the Tech Lead): (1) **the notice as a row of the top bar** (the bar grows; nothing covered), the bar
  **sticky only on a desktop** (a mouse and a window of at least 641 × 600 px) and **scrolling with the page on phones
  and tablets**, and option A's phone bar (lockup and Sign out, then who is signed in on its own line); (2) in Safari,
  what is in view moving by the bar's change when the notice comes or goes (the guard starts over); (3) a sign-in
  again that fails said in the bar, under the notice; (4) the guard starting over on any change of layout around the
  move flow (one more arming gesture now and then); (5) one width of 1040 px with reading text at 720 px, the app's
  box with its apps side by side; (6) no dividers, 40 px between sections, the tools in cards; (7) the addresses beside
  the Support ID from 900 px, the Support ID in a quiet box; (8) the copy line's kept space at the foot of the
  addresses' card (one to four empty lines there until a copy fails, most on a narrow phone); (9) the lockup at
  148 / 128 px; (10) the skip link's words "Skip to content" (the one new string), and no `nav` until step 2; (11) on a
  desktop, what is in view moving down when the bar grows (no scroll anchoring under the stuck bar); on a phone, the
  page scrolling by what WebKit didn't anchor; (12) the catch-all: any input after a guarded button moved needs a fresh
  wait and arming gesture (after Show key wraps a long key on a phone, Copy key needs one more).
  **2026-11-23** ("confirm 1 to 8", from the description, not hand-tested; quoted in "Confirmed in one batch,
  2026-11-23" at the end of this file): **confirmed by the Tech Lead**: of (11), on a desktop what is in view moving
  down when the bar grows ("On desktop, content shifts down when the 'sign-in ends soon' notice appears. It's safe,
  but you can see it happen."); (4) and (12), the guard starting over on any change of layout ("In the move-wallet
  flow, the guard resets whenever anything around it shifts, so someone may occasionally need to move the mouse once
  more."). Still open: (1) (the notice in the bar, the bar sticky only with a mouse and a window of at least
  641 × 600 px, the phone bar), (2), (3), (5), (6), (7), (8) and (b) below (the empty lines kept under the addresses,
  most on a narrow phone), (9), (10), and of (11) the phone's scrolling. Of the list below, (a)'s "Sign in again" chip
  was decided by the Tech Lead 2026-11-23 (to be built in step 3; recorded on step 2's branch,
  `feat/home-step2-wallet-list`, D893).
- To confirm, not built (for step 2 or 3): (a) on a phone, a user scrolled down gets no sign on screen that the sign-in
  is ending or has ended (as before this change; screen readers hear the live region), and the move flow's refusal
  "Your sign-in to Passport Home has ended. Sign in to Passport Home again, then try once more." doesn't say where (the
  top of the page): a small "Sign in again" chip that covers nothing, or a link in the refusal that scrolls there;
  (b) the copy line's kept space (about 4 empty lines at 320 px at the foot of the addresses' card); (c) for step 2:
  the watched selectors above the move flow revisited for tabs (the catch-all covers what they miss), and
  `history.scrollRestoration = 'manual'` when Back is added (decision 3).
- Next steps (not in step 1): step 2 onward of structure A, with decisions 2 and 3 above (decided, not built yet).
- Note 2026-11-23 (step 2, D893): decisions 2 and 3 are built; "to confirm, not built" (c) is done there (every element
  above the move flow is watched instead of a selector list; `history.scrollRestoration = 'manual'`). Step 2 also fixes a
  race in item 1's phone compensation: the browser's scroll event (its own anchoring) came before the bar's resize and
  overwrote the position the resize compares with, so the page scrolled a second time by the bar's change wherever
  there was room below (hidden in step 1, where the front page was mostly at its end). As revised after PR 116's
  review: for a change the page itself makes (its notice, who is signed in), the resize of that very change (the same
  height) scrolls by the bar's change only if nothing has moved the page since; otherwise the page leaves the scroll as
  it is, so a late resize can never undo a scroll the browser or the person made.
- Note 2026-11-23 (step 3, D895): the tabs (1) and the phone's chip (4) below are built on
  `feat/home-step3-wallet-view`; the Security tab holds today's sections only (its contents are step 4).
- **Open, recorded with step 2 (2026-11-23), not built**: (1) tabs on a wallet's page, Addresses / Security / Move
  wallet (step 3); (2) the Security tab's contents (step 4: the ways to sign in, the devices for that wallet, the name it
  gets); (3) Cancel and Remove of a sign-in inside Home (decided, later, as its own security-reviewed change: today Home
  only says where each can be done, D874); (4) a small "Sign in again" chip for a phone user scrolled down when the
  sign-in ends (item (a) above): **decided by the Tech Lead 2026-11-23 ("Yes"), to be built in step 3**, not in step 2:
  on phones only, shown only while the bar's notice is not in view, covering no control and never where a guarded
  button can be, taking the person to the notice and its "Sign in again"; if it changes layout near a guarded button it
  starts the move flow's guard over, as every other change of layout does; (5) QR codes for the addresses; (6) a timer that shows how long the sign-in has left.

