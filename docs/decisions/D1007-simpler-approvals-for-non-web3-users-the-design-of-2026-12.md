### D1007. Simpler approvals for non-Web3 users: the design of 2026-12-10, eight decisions, and a seven-piece build order
- Date 2026-12-10 · Status: **decided by the Tech Lead 2026-12-10** (questions 1 to 7 as the design recommended;
  question 8 answered no) · The design: `docs/simpler-approvals-spec.md` (what exists, where a non-Web3 person is
  still lost, the proposed windows second by second, the build order) · Follows D808 to D814, D853, D974 and D976;
  amends none of them by itself (each piece records what it amends).
- What the design found: the 2026-11-17 decisions are built for request windows; the automatic-approvals window has
  none of them (no fold, technical rows in view); and the largest remaining risk is repetition: Journear knows few
  programs and four tokens, so the same red "can't check" box is on almost every real action of a partner's app.
- The decisions:
  1. **The red box is made rare by review, never by softening.** Journear reviews each pilot partner's programs and
     tokens at onboarding and adds them to its lists. Neither an app's own registration of a program nor a harmless
     test run turns a red line amber (D976's rule stands: the test run adds rows and warnings, never removes one).
  2. **The automatic-approvals window is redesigned next**, ahead of the Sodax swap rows (it reverses the order in
     the roadmap's "Cleaner approval windows" row).
  3. **A program's own method name leaves the title** and goes into the fold, for EVM programs Journear doesn't
     know and for NEAR calls.
  4. **On red windows "Reject" becomes the main button and the other reads "Approve anyway"**, only once decision 1
     is done for the pilot partners.
  5. **Unlisted tokens keep "N units"**; partners' tokens are listed by review instead of reading a token's own name
     or decimals.
  6. **The test run is switched on for sandbox-dev** after a person has run the provider probe; its one wait (up to
     3 s on Approve when the estimate is older than 10 s, D976 decision 5) is accepted.
  7. **The message-signing note** reads "Signing means you agree to this message. Read all of it. Sign only if you
     agree."; the fact that a signature counts on every network stays, in the fold. (The note's words were replaced
     the same day by shorter ones, when the Tech Lead saw piece 1: the dated line below, items 1 and 6. The fold
     line stands.)
  8. **No five-person test** before building (not practical). Build in the design's order.
- The build order, each piece shippable alone, wording and screenshots to the Tech Lead before each merge: (1) the
  wording pass on request windows; (2) titles without method names or program addresses (security review); (3)
  "Reject" main and "Approve anyway" on red windows (security review; after piece 6 covers the pilot partners); (4)
  the test run on for sandbox-dev; (5) the automatic-approvals window (mockups and a second-by-second picture first;
  security review); (6) reviewed programs and tokens per partner at onboarding (a written procedure, a security
  review per entry); (7) a "more coming" line for queued requests.
- Rejected: an amber tier for programs an app registers itself; a softer line when the test run looks harmless;
  showing an unlisted token's own name or decimals; any green "safe" mark for a whole request; any sentence saying
  that signing moves no money.
- Not proposed (parked elsewhere): switching EVM fee sponsorship on, auto-approved swaps, NEAR in the Sodax swap.
- Address impact: none. Nothing here touches a path, a key or a derivation.
- 2026-12-10, **piece 1 built: the wording pass on request windows** (branch `feat/approvals-wording-pass`, from
  `next` @ `8d8ebc8d`; not merged, not deployed; the before/after table and screenshots go to the Tech Lead before
  merge). Words only: no risk rule, colour, fold rule or button changed, and nothing about what is decoded, signed or
  bound by the approval digest. `packages/core/src/decode/summary.ts` (`actsAsYou`),
  `packages/web/src/auth/render-approval.ts` (`MESSAGE_AGREE_NOTE` and its two test-app forms, `noNetworkFold`, the
  account row), `auth/approve-page.ts` (`ANSWERED_BACK`), `auth/css/approval.css` (the fold line's size); tests in
  `packages/web/test/auth/` (the jargon watch gains `retiredWording`, over every rendered window;
  `retired-wording.test.ts`) and `packages/core/test/approval-summary.test.ts`; screenshots by
  `apps/e2e/tests/approvals-wording-shots.spec.ts`. The table is in `simpler-approvals-spec.md`, "Piece 1 as built".
  1. A message Journear reads (amends D886), in the Tech Lead's words (item 6 below). A live app: "Read all of this.
     Sign only if you agree. It counts everywhere, not only in {App}." A test app: "Read all of this. Sign only if you
     agree. This is a test app, but your signature counts with real money too. Don't keep real money here."; with the
     real-money demo on it ends "Keep only small amounts here." The fold's first line: "Your signature counts on
     every network, real-money ones included." A test app's caution stays in view because the security review of PR
     232 holds that a request not limited to test money says so in view (**confirmed by the Tech Lead 2026-12-10**).
     "It counts everywhere, not only in {App}." comes from the security review of PR 300: a live app's user is told in
     view that the signature is not tied to this app. {App} is the app's shown name, set as text in the window's own
     element for it (bold, its direction isolated), wrapping like any text however long; a name the window doesn't
     show (D970) reads "this app". A message Journear can't read and raw signing keep their notes in view, unchanged.
  2. The relayed NEAR call's amber line (rewords D858's): "This is done in your name. {contract} can use anything you
     keep with it."; its bullet "Done in your name with {contract}". Same rule, same colour.
  3. After an approved request (rewords D471's line): "Go back to {App}." An allowed consent keeps "You can go back
     to {App}."
  4. The "Your account" row (D974) drops "(Ethereum-style)" only on an Ethereum-style transaction, sponsored action or
     typed data whose "Network" row, right under it, names the network (`evmNamed` in `renderApproval`;
     **confirmed by the Tech Lead 2026-12-10**). Every window without a Network row (messages, raw signing, typed
     data naming no network, an unreadable request) and every Stellar and NEAR window keeps the chain's name.
  5. **Left out of piece 1:** the design's "NEAR sent with this" row with a new line about tokens kept with the
     program. It adds a line to the window, which is more than wording; it goes with piece 2.
  6. **2026-12-10, the Tech Lead decided PR 300's wording.** As built: the fold line, the relayed call's line and
     bullet, the account row. Shorter, in their words: the three forms of a message's note (item 1) and the line
     after Approve (item 3). The first version's forms ("Signing means you agree to this message. Read all of it.
     Sign only if you agree.", with "Test app, but this signature isn't limited to test money. …" for a test app, and
     "Go back to {App} to see the result.") were never merged; the jargon watch refuses them and the forms before
     them (`retiredWording`), and holds that a message's note says the signature counts beyond this app.
  7. **Standing rule from the Tech Lead (2026-12-10), for every later piece and every user-facing text:** as short as
     possible, because users skip long text. Write the shortest version that still states the risk, and offer it
     first; a longer alternative comes second, if at all. It adds to D853 (plain words): shorter never means leaving
     the risk out (D809).
  Address impact: none.

