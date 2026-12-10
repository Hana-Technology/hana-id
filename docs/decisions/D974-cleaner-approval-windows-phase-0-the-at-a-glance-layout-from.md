### D974. Cleaner approval windows, phase 0: the "at a glance" layout from exact movements
- Date 2026-12-07 · Status: **decided by the Tech Lead 2026-12-07** ("yes to all" on the design with mockups); the
  wording table (current to shipped, with screenshots of the built windows) goes to the Tech Lead for a final ok
  before merge · Amends D808, D809, D810, D859 · Built on `feat/approval-windows-glance`:
  `packages/core/src/decode/summary.ts` (`SummaryMovement`, `ApprovalSummary.movements`, `summaryTitle`,
  `isRealTokenLine`, a warning's `reason` and `lead`), `packages/web/src/auth/render-approval.ts` (`movementsCard`,
  `movementRow`, `movementName`, `MOVE_TEXT`, `WHY_LABEL`, `boldFirstSentence`, `DETAILS_LABELS`, `IdBook.reserve`),
  `auth/approve-page.ts` (`accountValue`, `TEST_APP_NOTE`), `auth/css/approval.css`; tests
  `packages/core/test/approval-movements.test.ts`, `packages/web/test/auth/approval-glance.test.ts`,
  `apps/e2e/tests/approval-glance.spec.ts`, the contrast pairs in `packages/brand/test/brand.test.ts`.
- Decision (the layout as designed): who is asking (logo, name, website); a short title (the headline without
  "{App} wants (you) to", every value kept: `summaryTitle`); the red box, then the amber box, right under the title,
  each led by its first sentence in bold; a "What changes" card with groups "You send", "You get", "You allow", one row
  per movement (a lettered disc, never a picture the token supplies: its symbol's first letter, "?" for an unlisted
  token; the amount, "−" in red for out, "+" in green for in, "at most", "at least", "up to", "No limit" with "all of
  it, now or later", "and maybe more" for coin sent with a call Journear can't read), then the recipient, spender or
  program whole ("Your account" for the user's own); the rows "Your account", "Network", "Network fee"; the notes
  (the test-app note now "Test app: test money only. Don't keep real money in this account."); one closed fold, "More
  details" / "Hide details"; Reject / Approve. No dollar values.
- The movements are exact, read only from the signed bytes, beside the summary's text (which is unchanged). **The
  rule** (after the security review of PR 224, M1): a card appears only if its rows are the complete set of what the
  request moves or allows, or their incompleteness is stated in the card ("and maybe more") under the red or amber line
  that says Journear can't check the call; otherwise there is no card and the window reads as before (title and lines
  intact). So: an EVM send of the coin; an ERC-20 `transfer` (a listed token by symbol and decimals, any other as "N
  units"); an ERC-20 `approve` of a listed token (an unlisted one may be a collectible: no row, its warning as before);
  NEAR transfers (summed); one standard `ft_transfer` (the standard's one-yoctoNEAR deposit isn't a row, a larger one
  is); a Stellar payment from the user's own account, or a path payment from and to it ("at most" out, "at least" in),
  fee paid by the user; and coin sent with a call Journear can't read (a `cannot_explain` line, or no decoded call), as
  "and maybe more", never NEAR's one-yoctoNEAR security deposit. **No card** for: a call Journear reads that moves
  tokens, collectibles or permissions it doesn't model here (`transferFrom`, `setApprovalForAll`, `increaseAllowance`,
  `permit`, `ft_transfer_call`, `nft_transfer`, `nft_approve`, any other NEAR call it reads, whatever it attaches); a
  path payment to someone else; several operations or actions; sponsored EVM batches; typed data, messages and raw
  signing. A test over every window fixture holds the rule: a token, collectible, spender or permission the summary
  names is a row's, or there is no card.
- Moved into the fold, and why that is allowed: (1) a "can't check" line's bracketed reason (D810): the visible line
  still states the risk and its colour; the reason is Journear's own explanation, not a fact about the request;
  (2) a listed token's contract and its "real token" sentence (D859): the token is matched on Journear's reviewed list
  by exactly that contract on exactly that network (D860), so "Real USDC, checked by Journear" states the same fact; an
  unlisted or look-alike token keeps its contract and its warning in view. Nothing else moves; every warning stays in
  view (a test over every fixture holds it). (1) covers every line built by `cannotTell` with a reason, the amber
  `contract_creation` line ("it creates a new program Journear can't read") included. A "can't check" item shown as a
  bullet rather than a box's lead keeps its bracketed reason (it errs towards more words); left as it is.
- Not in this phase (decided, separate work): Sodax swaps as exact rows for every app (it removes a red line and needs
  the vault to bind the receiver for live apps: its own branch and security review); estimates from simulation
  (parked; the card can take an "estimate" group later, no estimate wording ships); the consent window (mockups
  first); EIP-2612 permit and Permit2 signatures, Soroban SEP-41 transfers and approvals, and Stellar offers as card
  rows (their warnings and sentences are unchanged and in view).
- Not changed: what is decoded, what the vault checks and signs, the approval digest, the protocol messages, the
  Approve guard (D36, D113), auto-approve and its paused line (D971), the partner labels box (D896), the free fee in the
  fold (D884). The auth pages are not part of the SDK packages. `@hana-id/core` is packed, so partners' type
  declarations gain, additively: `ApprovalSummary.movements` (optional), `SummaryWarning.reason` and `.lead`
  (optional), and the exports `SummaryMovement`, `summaryTitle`, `isRealTokenLine`. No version bump: 0.5.3 is not yet
  published (the precedent of D881's item 8: no bump while a release isn't with partners); its release notes in
  `docs/integration.md` say it ("Added, types only").
- Address impact: none. No path, key or derivation changes.
- 2026-12-07: the Tech Lead's "ok as built" for phase 0 (PR 224, merged into `next` at `5f43547f`). 2026-12-08: the
  Tech Lead's "go" on the second pass, built on `feat/approval-windows-pass2`; its sentence table and screenshots go to
  the Tech Lead for an ok before merge. Built: `packages/core/src/decode/summary.ts` (`exactMovement` and its helpers
  `evmCallMovements`, `typedDataMovements`, `stellarOpMovements`, `nearMovements`; `withMovements`; the spend and
  collection lines), `packages/web/src/auth/approve-page.ts` (`requestHeader`, `OUT_OF_POLICY_TEXT`, the demo and
  test-app notes), `auth/logo.ts` (`appTile`), `auth/render-approval.ts` (`movementsCard`, `movementRow`,
  `MOVE_TEXT`, the message notes), `auth/css/approval.css`; tests in `approval-movements.test.ts`,
  `approval-glance.test.ts`, `approve-page.test.ts`, `approval-glance.spec.ts`.
  - **The header as designed** (request windows only; the consent window keeps its "From {App}" box, not in this
    pass): a 40 px tile, then the app's name ("From " for screen readers, D970's `appTitle` and "Unnamed app"
    unchanged) and website (and the frame line), then a "2 of 3" pill (read "Request 2 of 3") when more are waiting.
    On every request window: queued, out of policy, paused, unreadable (the error screen too). The tile holds the
    name's first letter or digit, capitalised, or a plain wallet mark when the name starts otherwise or is "Unnamed
    app". A logo, when the app has one, covers the letter inside the tile: the same 256 x 256 PNG from the build's
    files origin only (the only other origin in the page's `img-src`; `style-src 'self'`, so a partner can't style
    it), shown at 32 px with `object-fit: contain` inside the tile's fixed 40 px border, `alt=""`, removed on error
    (the letter shows). Its size, shape and place are fixed by the page, inside the partner's neutral box, never in
    the warning area or Journear's own header: a logo can't take the size or place of Journear's marks or warnings.
  - **Shorter sentences** (same trigger, colour, order and short bullets; every fact kept): a spend permission with
    no limit: "No limit. {spender} could take all your {token}, now or later. Approve only if you trust them
    completely." (was "This lets {spender} take all your {token}, now or later, with no limit. …"; "No real limit."
    where it was "with no real limit"); a limited one: "{spender} can take up to {amount}, until they've used it all or
    you cancel it elsewhere." (was "This lets {spender} take up to {amount}. The permission lasts until …"); a
    collection: "No limit. {operator} could take all your collectibles from {collection}, now or later. …"; NEAR's
    `nft_approve`: "{spender} can take your collectible {id} from {collection}, until they've used it or you cancel
    it elsewhere."; the out-of-policy line: "Auto-approve for {App} didn't cover this one, so check it yourself." (was
    "{App} usually signs these without asking, but this one is outside what you allowed, so please check it
    yourself.": "Auto-approve" is the paused line's word, D971); the mainnet demo: "This test app uses real money with
    Journear's test keys, which can be reset or broken. Use small amounts only." and "This can move about $X with
    fees." (was "…keys from Journear's test system…" and "…, fees included."); the test-app notes start "Test app, but
    …" / "Test app, so …" (was "This app is a test version, but/so …"), the rest word for word. The spender is kept in
    the sentence (not left to the card: most windows have no card). The card's spender label is "Who can spend it"
    (a collectible's: "Who can take it" / "Who can take them"); outside the card, a row naming a spender keeps "Who
    gets the permission" (it may be a collectible's operator). One unit of an unlisted Stellar asset reads "1 unit".
    Not changed: the unlisted-token line (not a warning), the "(checked by Journear)" facts, the demo's own note.
  - **Card rows gained**, each complete under the rule above or no card: EVM `transferFrom` of a listed token from
    the user's own account to someone else; `increaseAllowance` of a listed token ("a further"); `setApprovalForAll
    (true)` ("All your collectibles", no limit); ERC-721 and ERC-1155 `safeTransferFrom` and `safeBatchTransferFrom`
    (at most five items) from the user's own account; EIP-2612, DAI and Permit2 (`PermitSingle`, `PermitBatch`,
    `PermitTransferFrom`, `PermitBatchTransferFrom`) signatures for listed tokens, owner the user, on the network the
    signature names; sponsored EVM batches whose every call is modelled and send no coin, without the one-time setup;
    NEAR `ft_transfer_call`, `nft_transfer`(`_call`), `nft_approve`, and several actions when each is modelled
    (transfers summed); Stellar account creation, path payments to someone else ("You send" at most, "They get" at
    least: the `arrive` group, no sign), Soroban SEP-41 `transfer` and `approve` whose authorization is exactly that
    call, and several operations when each is modelled. Every card group names its counterparty in its own row and
    words, also when an earlier group named the same address (the review of this pass: a grantee is never left to a
    "To" row elsewhere): the first row has it whole, a later one its short form, read "(written out above)" (D859's
    whole-once rule; `idProblems` checks it). A path payment's "They get" has no second row for the "You send"
    recipient. **Left out** (no card, the window as before): Stellar offers (a standing order, not a movement now);
    relayed NEAR (`near_delegate`: it acts as the user); permissions for unlisted tokens and `transferFrom` of an
    unlisted one (ERC-20 and ERC-721 share the selectors); Permit2 witness forms (data Journear can't read); typed
    data without a network; sponsored batches with the setup, or a call that sends coin; liquidity pools and
    claimable balances. The completeness test covers each new kind and also compares the summary's tokens,
    collections, spenders, recipients and amounts with the rows.
  - **After the security review of PR 225** (M1; the Tech Lead's "ok" on the wording table, the header and the bold
    lead as built): inside each group, rows are paired with their counterparty: each counterparty's rows, in the
    order of the bytes, followed right away by its own labelled row, so an amount is never read beside another
    address (two payments, two path payments, two transfers in a batch, a token transfer with NEAR attached). Each
    row's name for screen readers says it too ("You send 1,000 USDC, to GCI2FC…UNWJ": a long value by its short
    form, D859). A "They get" row names no one only when the card has exactly one "You send" and one "They get"
    recipient, the same. Coin sent with a call, and tokens or a collectible sent with instructions
    (`ft_transfer_call`, `nft_transfer_call`), go to a "Program" row. A one-time Permit2 transfer with no limit has
    no "all of it, now or later" (no new words: the small text is left out). A Permit2 signature or allowance that
    has already expired, or one read without the page's clock, has no card. Not changed (accepted): collectible calls
    sent to a listed ERC-20 contract; very long ERC-1155 rows.
  - SDK: `@hana-id/core` is packed, so partners' types gain, additively: `SummaryMovement.direction` `'arrive'`, a
    token kind `'collectible'` (`id`, `item`), optional `further`, `program` and `once`, units "item"/"items" (`amount`
    may be null for a collectible), and `SummaryContext.nowMs` (optional). No version bump (0.5.3 is still
    unpublished); its release notes say it.
  - Address impact: none.
- 2026-12-08: phase 0 and the second pass are **deployed to sandbox-dev** (PRs 224 and 225, in `develop` @ `11f0c820`;
  `operations.md` "What sandbox-dev runs").
- 2026-12-08, **the Tech Lead's ok, 2026-12-08** (the test-app badge; branch `feat/test-app-badge`, from `next` @
  `1cd702c0`; no decision number: an amendment of this layout and of D573). Asked for by the Tech Lead after testing the
  new window on sandbox-dev: remove the long `TEST_APP_DEMO_NOTE` paragraph and show a subtle badge instead "to clearly
  indicate" a test app, "instead of showing a whole bunch of text" (suggested words "SANDBOX" or "TESTNET"). Built:
  `packages/web/src/auth/approve-page.ts` (`TEST_APP_BADGE`, `TEST_APP_DEMO_DETAILS`, `testAppMarks`, `requestHeader`'s
  badge, `consentTestAppNote`), `auth/css/approval.css` (`.test-app-badge`, `p.test-app-details`); tests
  `packages/web/test/auth/approve-page.test.ts` ("the test-app badge", the real-money banner test),
  `approval-summary.test.ts`, `approve-page-labels.test.ts`, `apps/e2e/tests/test-app-badge.spec.ts` (all three
  browsers), `test-app-badge-shots.spec.ts` (the screens), `approval-glance.spec.ts`, `partner-labels-window.spec.ts`.
  - **The badge**: "Test app" (the lead option: the wording rule's plainest words, and Passport Home's word for the same
    thing; "Testnet" and "Sandbox" were shown as screenshots to choose from), the system's neutral badge right after
    the app's name in the request window's header, on every request window of a test app (queued, out of policy,
    paused, unreadable, the error screen). Words, never colour alone; the shown words are hidden from screen readers,
    which hear what it means for this request (`TEST_APP_BADGE.name`): "Test app: test money only" only where the old
    note said that (a request limited to test money, the demo off), "Test app: don’t keep real money in this account"
    for a signature not limited to test money (and the error screen), "Test app with Journear’s real-money demo" with
    the demo on. Fixed size, part of the header from the first frame, no motion: Reject and Approve never move (D878's
    rule; an e2e test measures Approve). Wraps whole after a long name at 320 px; never meets "2 of 3".
  - **The rule** (`testAppMarks`): the two notes about the app leave the view. `TEST_APP_NOTE` goes to the fold,
    word for word, after the user's account (a request limited to test money, the demo off; also the unreadable
    screen's fold); `TEST_APP_DEMO_NOTE` (D573) goes to the fold as `TEST_APP_DEMO_DETAILS` (the demo on, any request
    but one for a demo mainnet). **Kept in view, word for word**: every red and amber box; the real-money demo's red
    banner, value, limit, why line and balance (D428) on a request for Base or Stellar's public network, with the
    demo flag on or off (the banner is the popup's own reading); `TEST_APP_NOT_ONLY_TEST_NOTE` (typed data naming no
    network, the demo off: as first written this claimed it with the demo on too, where the window had only the demo's
    paragraph; corrected after the review, below); the messages' and raw signing's "Test app, but your signature
    counts on every network…" notes (D886) and, the demo on, the live app's "counts on every network" notes. A unit property test holds it over one request of
    each kind (a send, an unlimited permission, an unknown call, a Stellar payment, typed data with and without a
    network, messages, an unreadable message, a NEAR message, raw signing), demo on and off, against a live app's
    window.
  - **What a user loses from the view, and why it's covered** (the security view for the reviewer; corrected after the
    security review of PR 232, below): on a request limited to test money, "Don’t keep real money in this account"
    moves to the fold; such a request is bound to the test network by what is signed (an EVM chain id, a Stellar
    network passphrase) or, for a NEAR transaction, by its block hash, the badge says it is a test app, and every
    request that isn't limited to test money says it in view in its own words. (As first written this said "nothing on
    such a request can move real money" and counted a relayed NEAR call among them: that was wrong, D729; the review's
    fix keeps its note in view.) With the demo on, a test-money request no longer says in view that
    real-money requests on Base and Stellar are possible here; each such request has the red banner, its value, the
    $9.99 limit, the test-keys line and the balance warning (above $10) in view, and is never auto-approved (D428),
    so the fact is in view exactly when it matters. Nothing judged lost that matters, so no one-line note is kept for
    demo-on apps (one would be the fallback). Residual: the badge is in the partner's neutral box, beside the name a
    partner chooses; a live app could name itself "… Test app" (as before it could put any words in its name), without
    the badge's styling, and its network row names the real network.
  - **Not changed**: the consent window (its "From {App}" box and its test-app note, `TEST_APP_NOTE` or
    `TEST_APP_DEMO_NOTE`, in view, as before: its redesign is separate, and there the demo note's "never approved
    automatically" is about what is consented); the vault, the digest, the guard, what is signed. Address impact: none.
  - **2026-12-08, the Tech Lead's choice of word: "Sandbox"** (from the three screenshots, "Test app", "Testnet",
    "Sandbox"; their words: "I'm thinking Sandbox looks best because sandbox/testnet is mainly tested internally and
    not real users"); the badge stays grey; the consent window stays unchanged (it goes with the consent-window
    redesign). The build as a whole still awaits their ok. Built on the same branch: `TEST_APP_BADGE.text` "Sandbox";
    the names for screen readers start with the word shown, so speech matches what is seen, and keep their meaning per
    request: "Sandbox: test app, test money only" (a request limited to test money, the demo off), "Sandbox: test app,
    don’t keep real money in this account" (a signature not limited to test money, and the error screen), "Sandbox:
    test app with Journear’s real-money demo" (the demo on). (Since the security review of PR 232 they read "Sandbox, marked by Journear
    Passport: …", below.) The fold's sentences keep "Test app…" as approved: under a
    "Sandbox" badge they say what Sandbox means. **Passport Home** (not yet seen by the Tech Lead, so they can say no):
    its grey "Test app" badge on an app's row says "Sandbox" too, one word on both surfaces (`home-page.ts`
    `TEST_APP_WORD`), and a row's name for screen readers says "(Sandbox: test app)" where it said "(Test app)"; tests
    `home-page.test.ts`, `apps/e2e/tests/home.spec.ts`. "sandbox" is on D853's banned-word list
    (`@hana-id/brand/plain-words`); this choice is a deliberate exception, allowed by its exact string
    ("Sandbox: test app") in `packages/web/test/auth/plain-words.test.ts`; the list itself is unchanged.
  - **2026-12-08, after the security review of PR 232** (an independent review at `0a0ddc3e`; no blockers; fixed on
    the same branch, each reproduced as a failing test first; the Tech Lead's answers followed, below).
    1. A test app's relayed NEAR call (`near_delegate`) had lost its only caution in view: the renderer leaves out a
       live app's "This approval could also be used on the real NEAR network…" line for a test app (D726), relying on
       the test-app note (D729's residual). The rule now has a kind of its own for it (`testAppRequestKind`
       'near_delegate'): `TEST_APP_NOTE` stays in view word for word (with the demo on, `TEST_APP_DEMO_NOTE`, as
       before the badge), and the badge's name doesn't say "test money only". Checked: no other NEAR or Stellar kind
       dropped a line because the note was there (a NEAR transaction is bound by its block hash, found on the test
       network; a Stellar transaction or authorization entry by its network passphrase; NEP-413 and Stellar messages
       have their own "counts on every network" note). Tests: `approve-page.test.ts` "a relayed NEAR call keeps the
       test-app note in view", `test-app-badge.spec.ts` "a relayed NEAR call".
    2. **The badge's words in app names (the Tech Lead: yes, 2026-12-08).** A live app could imitate the badge with
       its name ("Coffee Club (Test app: test money only)", "Acme Sandbox", full-width "Ｔｅｓｔ ａｐｐ"). (a) An app's
       name may not hold "Sandbox", "test app", "testnet", "test money" or "test network" as words, nor "Sand Box",
       "TestApp", "Test Net" or their plurals, compared in the look-alike check's folded form (NFKC, accents dropped,
       look-alike letters and digits mapped, lower case, single letters split by spaces joined: "Sandb0x", "T3st App",
       "S a n d b o x"). Refused at save time by `appNameProblem` (the API's create and settings paths, the console's
       Branding page, the platform API, the operator CLI), with "The name can't have "{word}": Journear Passport marks
       test apps with words like "Sandbox", "test app" and "testnet", so an app's name can't use them. Choose another
       name."; a stored one reads "Unnamed app" in every window and Passport Home (`shownAppName`) and "an app" in
       mails, as an address-shaped name does. Allowed: "Test" and "Testing" alone ("Acme Test", "Coffee Club TEST",
       "Testing Ground"; partners name their own test apps so, and neither the badge nor its spoken name says them
       alone) and words that only contain the reserved ones ("Contest Hub", "Latest News", "Sandboxed Games").
       `packages/console-core/src/test-app-words.ts` (a subpath with only the name fold, `name-fold.ts`, moved
       unchanged out of `names.ts`), tests `test-app-words.test.ts`, `app-name.test.ts`. Effect on names in the repo:
       the unit fixtures "Sandbox" (Passport Home's test-app row, now "Coffee Club"), "Stellar Wallet – Testnet" and a
       long name with "testnets" (address-rule examples, reworded); no seed, e2e app, demo ("Journear demo") or stamps
       ("Stamp Trail") name is affected. On sandbox-dev, names are not checked here (no remote query); the Tech Lead's
       read-only check is in the PR. (b) The badge is its own element after the name's paragraph (`div.app-line`), so
       screen readers hear the name, then the badge, whose name now names Journear Passport: "Sandbox, marked by
       Journear Passport: test app, test money only" (and the other two forms); it starts with the word shown, as the
       Tech Lead asked, and no app name can hold "Journear" or the badge's words. It stayed inline after the name, with a
       right-edge variant in the screenshots to compare (the same day the Tech Lead chose the right edge, below).
    3. Typed data naming no network with the demo on had nothing in view about the signature but the amber bullet:
       before the badge the demo's paragraph took the place of the "not limited to test money" note. Now a demo-on
       form stays in view (the Tech Lead: ok, 2026-12-08): "Test app, but this signature isn’t limited to test money. Keep only small amounts
       in this account." (true with the demo on: the account may hold small real amounts); the demo's facts in the
       fold as before.
    4. The property test compares against the window before the badge, frozen in the test (origin/next @ `56e9aed2`'s
       `testAppNote` and its three notes, word for word), not against `testAppMarks`: every note that was in view
       still is, except the moves listed (the note about the app on a request limited to test money or one the window
       can't read; the demo's paragraph but on a relayed NEAR call), each checked to land on its fold line. Fixtures
       added: a NEAR transaction, a relayed NEAR call, a Stellar authorization entry, a token permission in typed data
       naming no network.
    5. The badge's name on a request the window can't read is the "don't keep real money" form (it said "test money
       only"); the error screen with the demo on uses the demo's form; with the demo flag off a request for a demo
       mainnet doesn't name the demo.
    6. The reviewer's observation, recorded: on a plain test-app request the only mark in view, "Sandbox", says neither
       "test" nor "money". The Tech Lead chose the word knowingly and it stays; the badge's name for screen readers
       ("…: test app, test money only") and the fold's line ("Test app: test money only. …") carry the plain meaning.
    Screens: the review's set (a relayed NEAR call with its note in view, demo-on typed data naming no network, a live
    app named "Coffee Club Sandbox" shown as "Unnamed app", the right-edge variant beside the default, Passport
    Home's rows) with the PR. Address impact: none.
  - **2026-12-08, after the re-review of PR 232** (at `68ac0c35`: every finding of the first review closed; one fix
    before merge, N1; N2 and N3 recorded; the Tech Lead's answers followed, below).
    1. N1, fixed (each case a failing test first): the words passed with something glued on, as NFKC writes ™ ℠ ℡ ᵀᴹ
       as "TM", "SM", "TEL" and ¹ ² as digits ("Acme Sandbox™", "Acme Test app™", "Acme TestApp™", "Acme Sandbox2.0",
       "Acme Sandboxs"), and in negative squared letters ("Acme 🆂🅰🅽🅳🅱🅾🆇"). The rule now: a word, or a CamelCase part
       of one, holding "sandbox", "testnet", "testapp" or "testmoney" anywhere (in the folded form) is refused, unless
       what follows starts with "ed", "ing" or "er" ("Sandboxed", "Sandboxing", "Sandboxer": the only English words
       built on them; "Sandboxed Games" was allowed on purpose and stays so). Two words count when the first is
       exactly "sand" or "test" with at most a mark or a number glued on ("Test™ App", "Test2 App") and the second is
       "box", "app", "money", "net" or "network" with at most a plural, a mark or a number ("Test Apps", "Test App™");
       so "Contest App", "Latest App", "Protest App", "Test Apparel" and "Tests App" pass. Decided here, the safer
       side: a word glued before ("MySandbox", "eSandbox", "ProTestnet", "AcmeSandbox", "Contestapp", "Latestnet") or
       after ("Sandboxpay", "Sandboxtmx", "Testnetting") is refused, as the badge's word still shows; the false
       refusals this costs are glued inventions only, written apart they pass. Negative circled, negative squared
       and regional-indicator letters (U+1F150–1F169, U+1F170–1F189, U+1F1E6–1F1FF) are read as their letters in
       this check only (squared U+1F130–1F149 and circled letters already fold by NFKC): `name-fold.ts` is
       unchanged, so the look-alike and brand checks give byte-for-byte the same results for every name (a test pins
       that the shared fold leaves those letters alone). An apostrophe splits a word ("Sandbox's"), and "Sand8ox"
       reads "8" as "b" here. The full refused and allowed lists are in `docs/integration.md` "App names", checked
       against the rule by `test-app-words.test.ts`.
    2. N3, recorded, the residual the Tech Lead decides on: `docs/security.md` said no name could "read or sound like
       the badge"; it now says what holds: the listed words and their look-alikes are refused; "Test", "Demo", "Beta",
       "Devnet", "Sepolia", "Staging" and other languages' words ("Prueba", "Teste") still pass, as do symbols the fold
       doesn't read as letters ("Sandb○x").
    3. N2, **before deploying this change** (a person, read-only): list the stored names the rule turns into
       "Unnamed app" on sandbox-dev and tell their owners. Exactly by the rule, from the repository's root in a
       checkout of `develop` with this change (after `corepack pnpm install` and, where `apps/api/wrangler.jsonc` isn't
       there yet, `corepack pnpm --filter @hana-id/api gen sandbox-dev`; wrangler signed in to sandbox-dev's Cloudflare
       account), printing only the names it would hide:
       `corepack pnpm --dir apps/api exec wrangler d1 execute hana-id-sandbox-dev --remote --json --command "SELECT id,
       name FROM apps" | node --no-warnings --input-type=module -e "import { hasUnusualSpace, testAppWordIn } from './packages/console-core/src/test-app-words.ts'; let s = ''; for await (const c of process.stdin) s += c; for (const r of JSON.parse(s)[0].results) { const w = testAppWordIn(r.name); if (w === null && !hasUnusualSpace(r.name)) continue; const shown = r.name.replace(/(?! )\p{Zs}|[⠀ᅟᅠㅤﾠ]/gu, (c) => '[U+' + c.codePointAt(0).toString(16).toUpperCase() + ']'); console.log(r.id, JSON.stringify(shown), w === null ? 'has a special space' : 'has ' + JSON.stringify(w)); }"` (after the final review, F1: it also lists a name with a special space, shown as
       "[U+A0]" and so on, which the pages now show as "Unnamed app"). A quicker look by text (catches "™", digits, plurals
       and glued words, as `LIKE` matches inside a word; misses look-alikes, styled letters, signs read as letters such as
       "Sandbo×", and special spaces, which only the exact check lists): `SELECT id, name FROM
       apps WHERE name LIKE '%sandbox%' OR name LIKE '%sand box%' OR name LIKE '%testnet%' OR name LIKE '%test net%'
       OR name LIKE '%testapp%' OR name LIKE '%test app%' OR name LIKE '%testmoney%' OR name LIKE '%test money%' OR
       name LIKE '%sandb0x%' OR name LIKE '%t3st%' OR name LIKE '%$andbox%'`.
    4. After an automated review of `0ea13fc7`: the exception for "Sandboxed", "Sandboxing" and "Sandboxer" was
       checked on the folded text, so what only folds to them passed while reading as the bare word ("Sandboxᵉᵈ",
       "Sandboxₑᵣ", "Sandbox3d", "Sandbox1ng", "Sandbox€r"; each a failing test first). Now the exception holds only as
       written: "Sandbox" in ASCII letters, the ending in ASCII lower case, then an ASCII letter or the word's end
       ("Sandboxers", "SandboxedGames" pass); it applies to "Sandbox" only. Decided: "SANDBOXED" in capitals passes
       (the ending's case matches the word's: an all-capitals name), "SandboxED" and "SandboxEd" are refused (the
       word with something after it), "Sandbox-ed" is refused (the hyphen leaves "Sandbox" a word), "Sandboxed™" and
       "Sandboxed2" are refused (a mark or number glued on, NFKC writes "SandboxedTM"), "Sandb0xed" is refused (a
       look-alike spelling gets no exception), "Sandboxed!" passes ("!" at a word's end is punctuation).
  - **2026-12-08, the Tech Lead's answers to PR 232's four questions** (relayed by the coordinator; the build is now
    the Tech Lead's, no longer proposed): (1) the naming rule (the badge's words refused in app names, as tightened
    after the re-review): **yes**; (2) the badge's place: **the header's right edge**; (3) Passport Home's row badge
    says "Sandbox": **yes**; (4) the demo-on sentence for typed data naming no network, "Test app, but this signature
    isn’t limited to test money. Keep only small amounts in this account.": **ok**.
    Built for (2), on every request window that shows the badge (queued, out of policy, paused, unreadable, the error
    screen: they share `requestHeader`): the header is a grid (`approval.css`): the app's tile, then the name, website
    and a framed page's note one under another, then a right-hand column that is Journear's own space, apart from the
    partner's name. The badge is in that column on the name's first line, at the right edge; **"2 of 3" sits under the
    badge**, at the same edge, on the website's row (alone, it stays on the first row, as before); stacked rather than
    side by side, so at 320 px the name keeps the width it had with the pill alone. The website (and a framed page's
    note) also runs under the column when "2 of 3" isn't there. The page's order is unchanged, so screen readers still
    hear the name, then "Sandbox, marked by Journear Passport: …", then the website, then "Request 2 of 3" (the wrappers
    `.who` and `.app-line` group them and take no box: `display: contents`). The badge never wraps; the name and the
    website wrap beside it. The header's classes (`with-badge`, `queued`) are set when the window first draws it, so
    the column, and Approve under it, never move. Tests: `approve-page.test.ts` (the classes on every window state),
    `test-app-badge.spec.ts` (all three browsers: at the right edge on the name's first line; at 320 px light and dark,
    reduced motion, with a long name, a long website and "2 of 2": the badge and "2 of 2" at the edge, stacked, meeting
    neither the name nor the website, no overflow, contrast, the header's ARIA order, Approve unmoved),
    `test-app-badge-shots.spec.ts` (a queued request, and one with a long name and website). Screens with the PR:
    before the badge, the inline build, and the final right edge side by side. Address impact: none.
  - **2026-12-08, after the final review of PR 232** (at `b7e187d5`: ready to merge after F1; each a failing test
    first). F1: a blank that isn't the ordinary space split a word past the rule ("Acme Sandb ox" with a hair space,
    U+2009, U+202F, U+2005, U+2006, U+3000, U+00A0 or the blank Braille cell U+2800; "Acme Tes t app", "Acme Tes tnet"),
    as `normaliseAppName` allowed every space character. Now an app's name (and an organisation's, which uses the same
    rule) may hold only U+0020 as a space: every other space separator (Zs), U+2800 and the Hangul fillers (U+115F,
    U+1160, U+3164, U+FFA0, already refused as invisible) are refused at save time, by `normaliseAppName` and by
    `appNameProblem` (the paths that check a stored name with it alone: the operator CLI, the email issuer), with "Use
    ordinary spaces in the name. Retype the spaces and save again." (the Tech Lead chose this plainer wording on
    2026-12-08 over the longer first draft); a stored one reads "Unnamed app" (`shownAppName`); `testAppWordIn` also drops them before
    splitting. The home is console-core `name-fold.ts` (`hasUnusualSpace`), not the shared display-safe rule, which
    also judges messages and memos where a no-break space is ordinary. This also closes F3 (a name padded with no-break
    spaces to push a word towards the badge's edge). Checked: "Jour near" is still refused as "Journear"; ordinary
    spaces, accents ("Café Crème", "Ação Pagamentos"), CJK ("東京ウォレット", "서울 지갑") and emoji ("Acme 🚀") still save.
    F2: in this check's own fold only, "×", "✕", "✖", "⨯", "╳" read as "x" and "†" as "t" ("Sandbo×", "Tes† app"); the
    shared fold is unchanged. The deploy check (item 3 of the re-review block) now also lists stored names with a
    special space. The reviewer's two layout notes, known and accepted: the header is a grid for live apps too (a lone
    live request looks as before; on a queued live request the website now runs under "2 of 3"'s column, below the
    pill); and the existing residual of `font-display: swap` in the brand's shared font stylesheet (the popups declare
    `optional`, security.md "fonts"), unchanged here.

