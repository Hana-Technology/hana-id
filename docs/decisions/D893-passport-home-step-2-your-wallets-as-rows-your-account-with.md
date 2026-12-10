### D893. Passport Home step 2: "Your wallets" as rows, "Your account" with two views, "wallet" as the main noun, and the browser's Back inside Home
- Date 2026-11-23 · Status: structure A, "wallet" as the main noun and Back inside Home **decided by the Tech Lead
  2026-11-23** (D888's decisions 1 to 3); everything below decided while building, **to confirm** (the list at the end)
  · Built on `feat/home-step2-wallet-list` (from `next`), not merged, not deployed: `packages/web/src/auth/home-page.ts`
  (`HOME_TEXT`, `homeViewTitle`, `scopeRow`, `accountRow`, `stateBox`, `loadingRows`, `noticeSlot`, `backLink`,
  `frontPage`, `appPage`, `showView`, `openWallet`, `openAccount`, `goFront`, `addStep`, `onPopState`, `newSteps`,
  `rewind`, `watchAbove`, `noteBarChange`, `barChanged`), `home-devices.ts` (`HOME_DEVICES_WALLET_INTRO`, `openFront`,
  `leaveFront`), `home-profile.ts` (`openFront`, `leaveFront`), `home-sign-ins.ts`, `home-problems.ts`, `ui.ts` (four
  icons: `chev-l`, `device`, `person`, `search`), `css/home.css` (rows, tiles, the view head, the way back, the search
  row); tests `packages/web/test/auth/home-page.test.ts` ("the views and their words (D893)", "Back and Forward inside
  Home (D893)"), `home-export.test.ts` ("D893: is erased on the browser’s Back…", "…while the per-app sign-in is on its
  way…", "everything above the move flow is watched…", "the notice grows a bar that scrolls with the page…"),
  `home-devices.test.ts`, `home-profile.test.ts`, `helpers.ts` (`FakeHistory`); e2e `apps/e2e/tests/home.spec.ts`,
  `home-export.spec.ts`, `home-devices.spec.ts` (three browsers), selectors in the other Home specs and
  `hand-browser.spec.ts`. `home-export.ts`, `key-reveal.ts`, `approve-guard.ts` and `guard-hint.ts` are unchanged. No
  API, vault, issuer or contract change. Notes on D555, D613, D874 and D888.
- **What the user sees, view by view** (structure A, `options/a/a1-overview` and `a6-account-devices` of the review):
  1. **"Your wallets", the front page.** Its `h1` "Your wallets" and one sentence; the user's wallets as **rows**, one per
     listing, in one card: each row is ONE `button` (a click, a tap, Enter and Space open it), with a tile (the first of
     its apps' logos this build may show, over a neutral wallet placeholder, so an app with no logo, or one whose logo
     fails, still has one), the names of every app that shares the wallet ("Sodax · Sodax Earn", each with its "Paused",
     "Closed" or "Test app" badge), under them, quieter (muted, 12 px), where the first app runs and how many more
     addresses there are ("https://sodax.example and 2 more"), then the coverage badge exactly as the cards computed it
     ("Safe if the app closes", "Needs the app", "Can’t be opened here", "Not checked yet") and a chevron. Then "The app
     from your link" (D557, unchanged, as a row). Then **"Your account"**: two rows, "Devices and auto-approve" and "Your
     name", each opening its own view. Then **"Other apps"** last: one sentence, "Find an app by name" (the field, Search
     and, with results, Clear on one line where there is room), the results or the apps where Journear has no wallet on
     record for the user (rows), "Show more".
  2. **Each group's states, in one pattern** (the system's empty state: an icon, a bold line, a sentence, and its action
     where it has one): loading, "Loading your wallets…" over two placeholder rows (hidden from screen readers; "Other
     apps" shows placeholder rows too; "Your account" is ready at once); no wallet, "No wallets yet"; the list failed,
     "Your wallets didn’t load" with the refusal's own sentence, its code and request ID, and "Try again" in the same
     box (never a lone button), and "Other apps" says its list didn't load either and that the search still works; no
     other app, "No other apps listed"; a search with no result, "No app found with that name". A refusal of the page's
     own actions shows where the user acted: a search or "Show more" under the search; the first list, a link or "Check
     now" under the view's heading.
  3. **A wallet's page**: "Your wallets" (the way back, a quiet link-like button with a left chevron) above the `h1`
     "Wallet details" ("App details" for an app where the user has no wallet: no "wallet" is called theirs there), then
     the same sections as before (step 3 adds the tabs): "App that uses this wallet" / "Apps that use this wallet",
     whether the wallet needs the app, "Your addresses", the Support ID, then "Devices and auto-approve", "Ways to sign
     in", "Your name" and "Move this wallet to another wallet app".
  4. **"Devices and auto-approve" and "Your name"** for every wallet, each its own view: "Your wallets", then the
     section itself, whose heading is the view's `h1` and whose sentence is its lede (not a card any more). Opening the
     view from its row reads what it shows once (the user asked to see it), unless it already shows it; "Show again"
     reads again; with no usable sign-in nothing is sent and "Show devices" / "Show my name" stay. Leaving the view
     closes an open confirmation (a stop on its way finishes); what it shows stays for this sign-in.
  5. **The top bar** is step 1's. Its "Sign out" keeps its one word and is named "Sign out of Passport Home" (its
     accessible name and its tooltip), apart from "Sign out this device" under "Devices and auto-approve".
- **Headings and the window's title.** One `h1` per view, naming it; the product's name ("Journear Passport") is in
  the bar's lockup, and "Passport Home" no longer heads every view. The signed-out, loading, signing-in and unavailable
  screens keep `h1` "Passport Home" and the title "Passport Home".

  | View | `h1` | `h2` (in order) | Window title |
  |---|---|---|---|
  | Front page | Your wallets | The app from your link (when a link named one), Your account, Other apps (`h3` "Results for …") | Your wallets – Passport Home |
  | A wallet | Wallet details | App(s) that use(s) this wallet, Does this wallet need the app?, Your addresses, Support ID, Devices and auto-approve, Ways to sign in, Your name (the move flow's screens keep their `h3`) | Wallet details – Passport Home |
  | An app with no wallet of theirs | App details | App / Apps that share one wallet, Would a wallet here need the app?, Your addresses, then the same tools | App details – Passport Home |
  | Devices | Devices and auto-approve | none | Devices and auto-approve – Passport Home |
  | Your name | Your name | Apps you share your name with | Your name – Passport Home |

  A view other than the front page starts with "Your wallets" (a button: the address never changes). A screen reader
  hears the view's `h1` on every change (focus moves to it), the bar's "Journear Passport" lockup, "Signed in with
  Google" and "Sign out of Passport Home".
- **"Wallet" as the main noun: every Home string, old → new.** "Wallet" where the user's wallet is meant; "app" kept
  where the partner's app is meant (which apps use the wallet, signing in to an app, what an app gets, an app's support
  team, an app where the user has no wallet). Sentences elsewhere that name Home's headings or buttons were checked: the
  sign-in window's pointer "…in Passport Home, under “Ways to sign in”." (the section keeps that title; its unit test
  ties `HOME_SIGN_INS_TITLE`), the notice and code mails (they name Passport Home only), PR 108's quoted sign-in window
  buttons ("Cancel this link", "Remove it", "Done", unchanged), and the move flow's "Use “Check now” above" (the button
  is still there); the hand-test steps in `docs/operations.md` (flow F, the H8 deploy check), `README.md` and
  `apps/e2e/README.md` now name the rows, "Wallet details" and "Your wallets".

  | Where | Old | New |
  |---|---|---|
  | Signed-in heading | `h1` "Passport Home" on every view | each view's own `h1` (above) |
  | Signed out | "See the apps you use with Journear and your wallet addresses in each of them, in one place." | "See your wallets in the apps you use with Journear, and their addresses, in one place." |
  | Front page | `h2` "Your apps" | `h1` "Your wallets" and "Your wallets in the apps you use with Journear. Apps that share a wallet are listed together. Open a wallet to see its addresses." |
  | Loading | "Loading your apps…" | "Loading your wallets…" (and placeholder rows) |
  | Empty | "Nothing here yet" / "No apps yet for this {Google account / email address}. An app appears here once you have signed in to it with Journear." | "No wallets yet" / "You don’t have a wallet with this {Google account / email address} yet. A wallet appears here after you sign in to an app with Journear." |
  | List failed | the refusal at the page's top, and a lone "Try again" | "Your wallets didn’t load" / the refusal's sentence (or "Passport Home couldn’t load your wallets. Try again in a moment.") / its code / "Try again", in one box |
  | A wallet or an app | a card with "View" (named "View {App}") | the row itself (one button, named by its own text) |
  | New | – | `h2` "Your account"; "Devices and auto-approve" / "Where you’re signed in to your apps, and what may sign without asking"; "Your name" / "A name for your apps, if you want one. No app gets it until you share it." |
  | Search | `h2` "Find an app", label "App name" | under `h2` "Other apps": "Apps that use Journear, where Journear has no wallet on record for you.", label "Find an app by name" (hint unchanged) |
  | Other apps | `h2` "Other apps that use Journear" | `h2` "Other apps" (the search's section) |
  | No result | "No app found with that name." | "No app found with that name" / "Check the spelling, or type the app’s whole name." |
  | New | – | "No other apps listed" / "Some apps appear only when you search for their whole name."; "The list of other apps didn’t load either. You can still find an app by name." |
  | Way back | "Back to all apps" | "Your wallets" |
  | Details heading | `h2` "App details" | `h1` "Wallet details" (the user's wallet); `h1` "App details" (no wallet of theirs) |
  | Apps label | `h3` "App" / "Apps that share one wallet" | `h2` "App that uses this wallet" / "Apps that use this wallet" (the user's wallet); "App" / "Apps that share one wallet" kept otherwise |
  | No address | "Journear has no address on record for you in this app yet." | "Journear has no address on record for this wallet yet." |
  | Devices, a wallet's page | "Where you’re signed in to this app with Journear, what those devices may sign without asking, and whether you share your email with it." | "Where you’re signed in to this wallet, what those devices may sign without asking, and whether you share your email with the app." ("…with these apps." for a wallet several apps share) |
  | Devices, empty | "No device is signed in to this app with Journear right now." | "No device is signed in to this wallet right now." |
  | Devices, its view | "…For any other app, find it and open its page." | "…For any other app, find it under “Other apps” and open it." |
  | Ways to sign in | "The sign-ins that open your wallet in this app." | "The sign-ins that open this wallet." |
  | Your name, its view | "To share your name with an app, open the app’s page from “Your apps” and choose “Share my name”." | "To share your name with an app, open its wallet under “Your wallets” and choose “Share my name”." |
  | Your name, its view | "…there are others. To stop sharing with one of those, open its page." | "…there are others. To stop sharing with one of those, open its wallet under “Your wallets”." |
  | Your name, a wallet's page | "You haven’t set a name in Passport Home. To share one, go back to all apps, open “Your name” and save it first." | "…To share one, go back to “Your wallets”, open “Your name” and save it first." |
  | Refusal `no_profile_name` | "Set your name first: go back to all apps, open “Your name”, …" | "Set your name first: go back to “Your wallets”, open “Your name”, …" |
  | Top bar | "Sign out" | "Sign out" (named and titled "Sign out of Passport Home") |
  | Window title | "Passport Home" | "{the view's `h1`} – Passport Home" while signed in |

  Kept as they are ("app" is the partner's app, or the words are the coverage computation's): the coverage questions,
  badges and sentences; "The app from your link" and its note; "Give this to the app’s support team…"; the NEAR note
  ("…after you next sign in to this app…"); every "this app" in the devices' confirmations, the sign-ins' lines and the
  name's per-app rows. Not changed by rule (`home-export.ts`): "The wallet is locked again 5 minutes after you signed in,
  when you leave this app’s page, and when you close or reload Passport Home." and "…when you leave this app’s page…"
  under a shown key. They are still true (leaving the page, by "Your wallets" or by Back, locks it) but say "this app’s
  page" for what is now "Wallet details": to reword with step 3 or 4, when the move flow becomes the "Move wallet" tab.
- **Back and Forward (D888's decision 3), exactly.**
  - The front page is the history entry the page was on when the user signed in; it is never added or replaced.
    Opening a view from it (a row, `?view=devices`, the partner's link to the user's own app) shows the view and then
    adds ONE entry: `history.pushState(marker, '')`, no URL argument, so the address is unchanged (D555, the query
    included). `marker` is the string `home:{tag}:{step}`: `tag` is 16 base64url characters from 12 random bytes made
    at each new account's sign-in (`randomBytes`), `step` the entry's number (1 for a view over the front page). Which
    view a step is (and, for a wallet, the listing it was opened with) lives only in the page's memory. Nothing of the
    person, a wallet, an app, a scope id or an address is in the entry; the tag exists only so an entry left by an
    earlier sign-in (or an earlier load, after a reload) can never be taken for this sign-in's.
  - **Back** from a view: the browser goes to the front page's entry; the page shows "Your wallets" from memory, puts
    the scroll where it was (`history.scrollRestoration = 'manual'`, set at load) and focus on the row that opened the
    view (its `h1` when that row is gone). **Forward**: the view again, from memory, at its top with focus on its `h1`.
    Neither sends any request (an unchecked coverage, the devices, the name: each is read only when the user opens the
    view from its row). An entry whose marker isn't this sign-in's shows the front page.
  - **"Your wallets"** (the way back) shows the front page at once and asks the browser to go back to the front page's
    entry (`history.go(-step)`, only when the browser is on the page's own entry), so the front page stays the first
    entry: **Back from the front page leaves Home**, as before, and Forward still reaches the view. A view opened
    before that popstate arrives waits for it, then adds its entry (one entry past the list, never two).
  - **Sign out** and **another account's sign-in** take the browser back to the first entry (when it is on the page's
    own entry) and make a new tag: Forward then reaches the old entries, which show nothing of that account (signed
    out: the signed-out page stays; another account: its own front page). Signed out or signing in, the page ignores
    every popstate.
  - **After the sign-in ends** (D553: everything on screen stays), Back and Forward still move between the views the
    page holds, showing what was already on screen, and send nothing; the bar's notice stays.
  - **A reload** signs out as before; the entries it leaves (they keep their old markers) show the signed-out page: in
    Chromium, Firefox and WebKit, Back from a reloaded view shows the signed-out page once more, then leaves Home.
  - **A browser that refuses an entry** (Safari's limit on calls): the view still opens; Back then leaves Home from
    there, as before, and "Your wallets" shows the list without going back in history.
  - **The move flow**: leaving a wallet's page by Back runs exactly what leaving it by "Your wallets" runs
    (`moving.leave()`: the secret zeroed, a shown key's box emptied, a sign-in window closed, a derive on its way
    ignored when it answers; D580's "on leaving the app's page"). Forward shows the wallet's page with the move flow
    collapsed ("Show how to move it"), never a key: opening it again needs a new sign-in. `home-export.ts` and
    `key-reveal.ts` needed no change (Back calls the same `leave`).
- Note 2026-11-23 (D895): a wallet's page is now three tabs, and each tab opened adds one more entry of the same kind;
  Back from a tab goes to the tab before, and leaving "Move wallet" (another tab, Back) locks an opened wallet.
- **D553, D555 and D619 kept.** No storage of any kind (unit and e2e tests read `localStorage`, `sessionStorage` and
  every history entry's state); the address never changes; the history entries hold only the opaque marker; a reload
  signs out; Home still takes and keeps no device ticket or owner proof (D619): the only requests are the same reads as
  before, now also when a view is opened from its row.
- **Step 1's guarantees kept.** The bar, its notice and nothing covered, unchanged (`home-shell.spec.ts`, three
  browsers). The guard: instead of a selector list, every element before the move flow's section in the page, at each
  level up to `main`, is watched (the way back, the details with their refusal slot, the other tools, and whatever
  step 3 puts there); the catch-all is unchanged and covers every guarded button. A step 1 race is fixed (D888's note):
  on a phone, the page scrolled a second time by a bar change the browser had already anchored for, wherever the page
  had room below (14–15 px on the longer front page at 320 px, caught by `home-shell.spec.ts`).
- **Why**: what people own is a wallet and several apps can share one (the Tech Lead); a list of rows reads as "my
  wallets" at a glance where cards with mono origins read as a directory; "Your account" puts what covers every wallet
  in one place without making the front page long; Back is what people press, and leaving Home lost the 15-minute
  sign-in.
- **Rejected**: (a) a hash or query per view (`#wallet`, `?view=wallet&scope=`): the address must never change (D555)
  and a link could then preselect a wallet; (b) the view or a scope id in `history.state`: the browser keeps entries
  (and their state) after a reload and in session restore, so it would be data kept outside memory (D553); (c) a
  counter instead of a random tag: after a reload, a new sign-in's step numbers would match the old entries; (d) "Your
  wallets" adding an entry of its own: Back from the front page would then go to the view instead of leaving Home;
  (e) Back and Forward reading again: the page never sends a request by itself (D553), and a press of Back isn't asking
  for fresh data; (f) keeping an opened wallet across Back and Forward: leaving locks it (D580); (g) the account views
  starting collapsed behind "Show devices" / "Show my name" (a second press right after opening the view): taken instead
  as "opening the view is asking" (to confirm); (h) changing the move flow's heading levels: `home-export.ts` changes
  only for Back or the lock, which needed none.
- Not built here (D888's open list): tabs (step 3); the Security tab's contents (step 4); Cancel and Remove inside Home;
  the phone "Sign in again" chip (**decided by the Tech Lead 2026-11-23, to be built in step 3**: shown only while the
  bar's notice is out of view, covering no control and never where a guarded button can be, taking the person to the
  notice; any change of layout it makes near a guarded button starts the guard over); QR codes; a sign-in timer.
- **After PR 116's review (2026-11-23)**, applied on the same branch:
  1. **The partner's link no longer pulls the person out of a view.** "Your account" is usable before the list
     arrives; a link to the user's own app used to open "Wallet details" (and a second entry) when the list came, over
     a view the person had opened meanwhile. Now the link's wallet opens only while the front page is on screen (its
     view, at its own entry); otherwise it stays a row. Unit test and e2e (the list 3 s late, three browsers).
  2. **No "wallet" on an app where the person has none.** On "App details" the devices' line is the app's again
     ("Where you’re signed in to this app with Journear, … whether you share your email with it.", and "No device is
     signed in to this app with Journear right now."), and "Ways to sign in" says "The sign-ins that open a wallet in
     this app, if you have one." (new).
  3. **The row's screen-reader name.** A row's accessible name is Journear's assembly of the apps' names, each with its
     state, and the badge: "Sodax, Sodax Earn (Paused), Safe if the app closes" (`aria-label`, partner names as an
     attribute value only); where the first app runs is its description (`aria-describedby`), no longer read as part of
     the name. The visible line now says "and 1 more website" / "and N more websites" (was "and N more", which read like
     more addresses). "Your account"'s rows are named by their title, their line is the description.
  4. **Reduced motion.** The loading placeholders (`.jp-skel`, first used by Home) flickered with reduced motion: the
     system's rule shortens every animation to 0.01 ms but keeps `.jp-skel`'s infinite repeats. `home.css` stops their
     animation under `prefers-reduced-motion: reduce`. The brand rule itself is likely wrong for every infinite
     animation (it would want `animation-iteration-count: 1`); left for the design system, not changed here.
  5. **Test hygiene.** Debug lines and a fixed wait removed from `home-shell.spec.ts`; it waits until the bar's height
     and the scroll read the same twice, and checks the move flow's button is in view before the notice comes.
  6. **The 390 px flake was a product bug, confirmed.** The note of the page's bar change was held until "the bar's
     resize"; when the change left no resize to deliver (or a resize of another height came first), a stale note stayed
     and the NEXT bar change (the 8-minute notice) took its old scroll position as the base, scrolling the page back by
     however far it had been scrolled meanwhile (the test's own `centre()`; equally a person's scroll). Fixed in the
     page as described in D888's note above: a note is used only by a resize of the same height, and even then the page
     scrolls only if nothing has moved it since. Unit tests: anchored, not anchored, a person's scroll before a late
     resize, a resize of another height.
  7. **The page's own Back no longer times out into a flip.** The view opened while "Your wallets"' `history.go` is on
     its way now waits for that traversal however long it takes (it was 1 s; a later popstate then flipped the new view
     back to the list). After 10 s the page stops waiting: that view keeps no entry (Back leaves Home from it, as with a
     browser that refuses one), and a popstate that still arrives for the page's own traversal changes nothing. Unit
     tests with delayed popstates.
  8. **Wording.** The devices' view: "For any other app, find it on “Your wallets”, under “Other apps”, and open it."
- **The review's conclusions, for the Tech Lead**: after the 15-minute sign-in ends, Back and Forward re-show only views
  already in the page's memory: no more than one click away before this change, and consistent with D553 ("everything
  on screen stays"). On a shared computer, Sign out and another account's sign-in drop the remembered views and make a
  new tag; Forward after Sign out stayed on the signed-out page in Chromium, Firefox and WebKit. With the back-forward
  cache enabled, coming back to Home gave a fresh load of the signed-out page. Opening "Devices and auto-approve" or
  "Your name" from its row makes one read, the same as "Show devices" / "Show my name" did; Home's reads aren't billed
  (D586 bills derives only). Not verified: stable-channel browsers' caching of `no-store` pages outside Playwright,
  real screen readers (names checked by the browsers' accessibility trees only), and iOS.
- Address impact: none (no path, key or derivation input changes).
- Tests (after PR 116's review: home-page 108, home-export 142, home-sign-ins 37; the shell spec 20 separate runs × 18
  tests in three browsers under six CPU-busy processes, 360 of 360 passed): unit 323 at first in the five files
  (home-page 104, home-export 140, home-devices 32, home-profile 44, plain-words 3): rows by pointer and keyboard, each state, the heading and title pattern, the old → new strings, Back and Forward
  (entries carry only the marker, URL unchanged, nothing read, focus and the list's own entry, a view opened during the
  way back, session ended, sign-out, another account, a reload's leftover entries, a refused entry, the move flow on
  Back and Forward, the guard's watched elements, the bar's compensation with and without anchoring). E2e: the Home
  specs in Chromium, Firefox and WebKit (Back and Forward between the list, a wallet and Devices; Back from the list
  leaving Home; Back after the end and after Sign out; Back out of an opened wallet with its key shown, Forward without
  it; `?view=devices` with Back and Forward). The plain-words check reads every new string (`HOME_TEXT` included).
- **To confirm (the Tech Lead)**: (1) the rows (one button each; the tile with a placeholder; the apps' names joined by
  " · "; where the first app runs in a muted mono line with "and N more"; the badge at the right, under the text on a
  phone); (2) "Your wallets"'s sentence "Your wallets in the apps you use with Journear. Apps that share a wallet are
  listed together. Open a wallet to see its addresses."; (3) "Your account" and its two rows' lines "Where you’re signed
  in to your apps, and what may sign without asking" and "A name for your apps, if you want one. No app gets it until
  you share it." (static: the row doesn't read the name to say "Not set", as the mock-up did, because that would be a
  read the user didn't ask for); (4) "Other apps" with "Apps that use Journear, where Journear has no wallet on record
  for you." and "Find an app by name"; (5) every state's words: "Loading your wallets…" with placeholder rows; "No wallets
  yet" / "You don’t have a wallet with this {Google account} yet. A wallet appears here after you sign in to an app with
  Journear."; "Your wallets didn’t load" / "Passport Home couldn’t load your wallets. Try again in a moment."; "The list
  of other apps didn’t load either. You can still find an app by name."; "No other apps listed" / "Some apps appear only
  when you search for their whole name."; "No app found with that name" / "Check the spelling, or type the app’s whole
  name."; (6) "Wallet details" and "App details" as the pages' `h1`, "App that uses this wallet" / "Apps that use this
  wallet"; "Journear has no address on record for this wallet yet."; (7) the way back reading "Your wallets" (a button
  with a left chevron, as the mock-up's link); (8) the window's titles "{view} – Passport Home"; (9) "Sign out of
  Passport Home" as the bar's Sign out's name and tooltip (the button still reads "Sign out"; the devices'
  confirmation's own button also still reads "Sign out"); (10) the devices' and sign-ins' new lines on a wallet's page
  and the name's three new pointers to "Your wallets"; (11) opening "Devices and auto-approve" or "Your name" from its
  row reads it at once (one request, as `?view=devices` already did); (12) a refusal under the search for a search or
  "Show more"; (13) Back and Forward as described (focus back on the row; the scroll restored; Back from the front page
  leaving Home; after a reload, one more Back showing the signed-out page before leaving); (14) the account views
  without their card frame (the section is the page); (15) the move flow's two sentences that still say "this app’s
  page" (reword in step 3 or 4); (16) the rows' "and N more websites" and their spoken name "Sodax, Sodax Earn
  (Paused), Safe if the app closes"; (17) "The sign-ins that open a wallet in this app, if you have one." on an app
  with no wallet of theirs; (18) the devices' "find it on “Your wallets”, under “Other apps”"; (19) for step 3:
  "Does this wallet need the app?" and the move flow's "your wallet in this app" read oddly for a wallet several apps
  share; the move flow's `h3` under the `h2` "Your name" (goes with the tabs).

