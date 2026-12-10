### D896. Partner labels piece 3: the approval window shows a matching label as the app's words, after everything Journear says; anything else is the plain window or one line in Journear's voice
- Date 2026-11-23 · Status: built on `feat/partner-labels-window` (from `next` @ 5dd1adfa, `next` @ 39cb14be merged in),
  not merged, not deployed; amended after PR 123's security review (the review passed with 12 fixes and two findings
  of the commit review, all built: "After PR 123's review" below); the design, placements, values and every sentence
  decided while building or while reviewing, **to confirm** (the list at the end); within D892's adopted
  recommendations and D894's requirements for piece 3 · Built:
  `packages/core/src/protocol.ts` (`hana:approve-request` `partnerLabels`, `APPROVAL_LABELS_MAX_BYTES`,
  `APPROVAL_LABELS_MAX`, `APPROVE_REQUEST_MAX_BYTES`); `packages/core/src/partner-labels/context.ts`
  (`labelContextKey`, `labelOnNetwork`, `withoutSharedContracts`), `match.ts` (what the request is first, `valueTo`,
  `fee_bump`, `operation_mismatch`, muxed accounts, `source_not_user` not described), `text-rules.ts`
  (`text_row_word`, `idValueProblem`), `schema.ts` (`LABEL_LIMITS.rows`); `packages/web/src/vault/partner-labels.ts`
  (`PARTNER_LABELS_FRESH_MS`, `PARTNER_LABELS_WAIT_MS`, `MAX_WINDOW_LABEL_BYTES`, `windowLabelTexts`; the duplicate
  drop in `verifyDeliveredLabels`); `vault/vault.ts` (`applyServedLabels`, `labelsForWindow`, `refreshLabels`);
  `vault/approvals.ts` (`WindowLabels`, `labelsFor`, the one-read hold); `auth/render-labels.ts` (`windowLabelDocuments`,
  `labelOutcome`, `labelBox`, `labelBoxName`, `LABEL_MISMATCH`, `LABEL_NOT_LISTED`); `auth/render-approval.ts`
  (`ApprovalRenderContext.partnerLabels`, `labelFacts`, `windowLabel`, `journearAfterWarnings`, the red and amber items,
  the box's one place); `auth/approve-page.ts` (parses what the vault sent); `auth/css/approval.css`
  (`div.partner-label`, the divider rules); `apps/e2e/src/server/api.ts` (`PARTNER_LABELS` on in the local stack's API,
  `/__e2e/labels`, `/__e2e/labels/remove`, `/__e2e/app-reads`). `approve-guard.ts` unchanged (its sha256 test passes).
  No checked-in manifest turns `partnerLabels.enabled` on.

#### The design
- **Where a label comes from.** Only the vault's own `GET /v1/app` read. The vault keeps what `verifyDeliveredLabels`
  passed (its own sha256, its own copy of core's parser and text rules, the env's network, an entry named once, and **no
  two entries describing the same contract**: chain, network and account or contract, the API's `context_key`; both
  are dropped) with the time that read was sent, on the server-corrected clock and the monotonic one. When a sign
  request goes to the window, the vault attaches the texts of the documents for that request's chain (NEAR's for NEAR,
  Soroban's and classic payments' for Stellar, none for EVM) only if that read is younger than
  **`PARTNER_LABELS_FRESH_MS` = 10 s** (equal to `POLICY_FRESH_MS`, a test holds it) on both clocks. Older, the request
  is held for **one** fresh read, at most **`PARTNER_LABELS_WAIT_MS` = 3 s**, then sent with what is fresh by then, or
  with none (a request cancelled, expired or whose window closed while it waits is sent nothing). A failed, late or
  empty read, a missing field, a refused document, more than 32 KiB of text for the window: no labels, the plain
  window, never an error and never a blocked request. When the last answer had no documents, no read is made for the
  window (a label going live mid-session shows from the vault's next read; only the safe direction waits).
  Auto-approved requests never read for labels.
- **How long a label keeps showing after a staff Block or switch-off** (corrected after the review): a NEW window shows
  it for at most 10 s after the switch (the vault never sends stale texts; the 3 s wait only delays a window, it never
  adds age); a window ALREADY showing it keeps it until the user decides or the request's `APPROVAL_TTL_MS` (5 min)
  runs out, about 5 min 10 s in the worst case.
- **Cost** (recorded after the review): an app with labels and no policy pays one `GET /v1/app` round trip per approval
  window after 10 s idle (up to 3 s when the API is slow; a partner-opened window's 8 s adopt timeout bounds it).
  Accepted for now; piece 5 may revisit.
- **What the window gets.** `hana:approve-request` gains `partnerLabels`: 1 to 16 non-empty texts, at most 32 KiB
  together, present only when there are fresh documents for the request, so every other request is the message older
  pages take; its message cap is the approval cap plus 33 KiB, so a request the window takes without labels it also
  takes with them (and the vault sends it without them should the validator ever refuse). The window trusts the vault
  for this exactly as for the app's name, its test-app flag and the auto-approve note: it can't check freshness or the
  hash and doesn't pretend to. What it can check it checks again: it parses each text with its own parser and text
  rules, keeps only the build's network, and drops two documents for one contract (`windowLabelDocuments`).
- **Matching: what the request is, first** (after the review). The window runs `labelRequestOf` and `matchLabel` on its
  own decode. Each matcher first decides whether the request is one the document speaks about; only then its code hash;
  only then its shape. A structural failure on a request the document doesn't speak about is `not_described`.
  - A **payment document** (classic) speaks about every classic transaction that moves the user's value to another
    account: a payment, either path payment, an account creation, an account merge, a claimable balance (each
    claimant), each from the user's account (the operation's source, else the transaction's), anywhere in the
    transaction. If any of them goes to an account outside the address book: `not_in_address_book` (the red line),
    before anything else. If none moves value to anyone else (a trust line, an offer, a swap back to the user, value from
    another account): not described. Otherwise it must be exactly the one payment described: two operations
    (`more_than_one_action`), another operation (`operation_mismatch`), the asset, amount, fee and memo constraints, a
    displayable memo; and the transaction's and operation's sources the user's (`source_not_user`, not described: the
    user's value moved to an unlisted account was already red). Muxed accounts are their base account (an M… form of a
    listed account is listed; the user's M… form is the user); the destination is kept as the request has it.
  - A **Soroban document** speaks only about a request that calls its contract at the top level (a router whose
    nested authorization reaches it is not); a **NEAR document** only about a call to its account.
  - A **fee bump** is not described yet (`fee_bump`): its fee is another envelope's.
  - Facts: `user` the vault's address; `networkChecked` only where the vault checked the NEAR network itself (D726,
    D729: a transaction on the env's network or a test app's delegate action); `reviewedNear` the build's
    `HanaEnv.nearReviewed`; **no code hash** (reading it is piece 5). So NEAR and Soroban documents produce nothing at
    all in the window yet (every request to their contract is `couldnt_check`, whatever its shape, tested); classic
    payments need no code hash and render fully. The rendering is chain-agnostic: piece 5 only fills
    `ApprovalRenderContext.labelFacts.codeHash` (tests inject it).
- **Outcomes** (`labelOutcome`; a warning wins over a match): a match, the partner's box; `not_in_address_book` at a
  classic destination, the red line; any other `described_mismatch`, the amber line; `not_described` and
  `couldnt_check`, nothing at all (byte for byte the window without labels, tested by comparing rendered HTML with and
  without the documents, and in the browser before and after the label's removal). Anything thrown while reading labels
  is no label (the plain window), with a console warning that holds no text. The partner's words never appear for a
  request that doesn't match.
- **The box.** `div.partner-label`, a group named for screen readers ("What {App} says"), its own bordered box in the
  normal text colour (no green, blue, check mark, icon or alert role): "**{App}** says: {sentence}", then "These are
  **{App}**’s words. Journear hasn’t checked them." (core's `partnerAttribution`, word for word), then a row per field
  the sentence doesn't already show (the partner's row label, the request's own value; at most 3, the parser's
  `LABEL_LIMITS.rows`). No partner "To" row (Journear's own "To" row is the destination; the address book's name is not
  shown for a classic payment). In the sentence Journear's verb and joining words are plain text; the partner's object
  phrase and every value are set apart, each in its own outlined span with its direction isolated (D885's box decision);
  ids and amounts in mono; an account whole (`fullId`, D876). Values as D892 item 6 says: an enumeration's label; "your
  account" only for the user; an address book name only for an exact entry; a token amount as the app's description
  ("25,000,000 units, which Coffee Club says are 2.5 USDC"); dates, durations and counts as Journear writes them.
- **Placement** (after the review). One place for every request, built by one function: Journear's headline, red box
  and the rows it names, the amount, Journear's lines and facts, the amber box, the request's own facts (a memo row, a
  message), the page's notes (the test-app note, the mainnet demo's banner, the out-of-policy line), **then the
  partner's box**, then only the folded details. Every element Journear rendered before keeps its text, order and style;
  no alert of any source comes after the box. The red not-listed item and the amber mismatch item are appended last to
  their colour's items (rank 5), so a box's lead never changes when another warning is there. Why not "the headline
  becomes '{App} says: …'" (D892 recommendation 3, proposal 4.1): with a red box the partner's line would sit above it
  (D809), Journear's amount and recipient would move down, and up to 8 partner rows before the amber box would push it
  down (D886's rule for partner-sized content). At 390 px the box now adds about 95 px for a one-line sentence with no
  rows (it was ~255–300 px with the rows the review removed).

#### Every new sentence (exact)
- The box: "{App} says: " followed by the sentence's parts; "These are {App}’s words. Journear hasn’t checked them."
  (the Tech Lead's alternative, listed by the review: "These are {App}’s words, not Journear’s."); its name for screen
  readers "What {App} says".
- Amber, a described request that doesn't match (`LABEL_MISMATCH`, reworded after the review): "{App} describes this
  kind of request, but this one doesn’t match, so Journear isn’t showing {App}’s description. If you’re not sure what
  this does, reject it."; as a bullet beside another amber line: "Doesn’t match how {App} describes this kind of
  request".
- Red, value from the user's account to an account not in the app's address book (`LABEL_NOT_LISTED`): "This isn’t one
  of the accounts {App} has listed for payments. If you expected to pay {App}, don’t approve."; as a bullet: "Not one of
  the accounts {App} has listed for payments".
- With no app name to show (none today, D686): "The app says: …", and "the app" inside the lines (D884's rule).
- All pass the plain-words check (D853, `@hana-id/brand/plain-words`, a test over the module's sentences and every
  rendered window above the fold). No sentence says a request is safe or checked.

#### What the red line covers, and what it doesn't
- Covered (a payment document in force): a payment, a strict-send or strict-receive path payment, an account creation,
  a merge of the user's account, a claimable balance (any claimant), from the user's account (G… or its M… form) to an
  account outside the address book (G… or M… of an unlisted base account), alone or anywhere in a transaction of
  several operations.
- Not covered: a Soroban token transfer (`transfer` on a token contract: a Soroban document's own contract only, and
  only after piece 5); value that leaves through an offer (`manageSellOffer`, `manageBuyOffer`: no destination); a
  trust-line-plus-clawback pattern or any value moved by another account's operation; a liquidity pool deposit; a
  `setOptions` signer or weight change (an account takeover, not a value move); a fee bump (not described yet); a NEAR
  transfer. Those show Journear's own window and warnings as before (tested byte for byte: an offer, a pool deposit, a
  signer change and a Soroban token transfer under a payment document).
- **A listed account others share** (after PR 123's second review): an exchange's or an anchor's deposit address, where
  the memo or the muxed id picks who is credited, lets a hijacked page get the app's box on a payment that credits the
  attacker: memo `99999` to a listed till matches ("{App} says: pay for order 99999"), and so does the till's M… form
  with id 99. Journear's own Memo and To rows still show those values, and the partner box never shows the address.
  Guidance for piece 4, shown where a partner adds an address-book entry: "List only accounts that only you control,
  never a shared deposit address." The alternative for the Tech Lead, beside the muxed item below: refuse to match a
  muxed destination at all (the plain window).

#### The security argument
- **A hostile partner with a label in force** (its owner's Google account, after the notice, the 24 h wait and the
  staff feed) **can** make the window show, for a request that is exactly the call its document describes: one verb from
  Journear's list, one object phrase of at most 30 characters, its enumeration labels and up to 3 row labels, all
  passing piece 1's text rules (row labels also refuse Journear's row names and amount, account, fee and network
  words), always under "{App} says:" and "These are {App}’s words. Journear hasn’t checked them.", in a plain box below
  everything Journear says. **It cannot**: speak in Journear's voice; put words above or among Journear's lines, facts
  or warnings of any source; remove, lower, reorder or reword a warning; change or contradict an amount, a recipient or
  the fee (they are the request's, decoded by the window itself; no partner row repeats the destination; an id value
  that reads as an amount, a token, a claim or Journear's words is not shown, and the request gets the amber line);
  show anything for a request that doesn't match; describe away a payment to an account it hasn't listed by any of the
  five operation types above (the red line; the not-covered list is above); use a soft verb on something that moves value; describe a contract
  Journear reads itself, or a standard token method; reach another org's users.
- **A compromised API or D1** can serve any document with a matching sha256 (it writes both), skip the wait, the notice
  and the veto, and serve two entries for one contract. It cannot get past the vault's parser and text rules, which run
  again in the window: what it can show is bounded exactly as a hostile partner's is (the re-hash only catches
  corruption). Two documents for one contract are dropped by the vault and by the window. It cannot keep a label in a
  new window more than 10 s after it stops serving it (a window already open keeps it, up to the request's 5 min), and
  it cannot block or fail an approval through labels (every failure is the plain window). It cannot change what is
  signed: the approval digest covers the request only, never the labels. It can make the red line appear on a
  legitimate payment by serving a document whose address book lacks the account (a denial in Journear's voice, the same
  as a hostile partner's own document).
- **A hijacked partner page** can't change labels and can't make the vault read another app's; its forged requests
  match nothing (plain), mismatch (amber) or send the user's value to an unlisted account by one of the five operation
  types (red), which makes the tampering more visible. Remaining routes it has around the red line are the "not covered" list
  above.
- **A malicious staff member** can only block or switch labels off (D894): users then see the plain window.
- **The phishing attempts tested** (`packages/web/test/auth/render-labels.test.ts`, `approve-page-labels.test.ts`, in the
  real window code): bidi overrides and isolates, a zero-width space, Cyrillic and Greek look-alikes, full-width
  letters, Journear's name plain and as "J0urnear", "Passport", "verified", "safe", "free", "press Approve", a fake
  "Warning" row, rows named "Total", "To", "Network", "Memo", "Amount", "Sends", "From", "red alert", "25 XLM", "USDC
  refund", long numbers, amounts in words, an account written as text, "your account", a link word, quotation marks,
  markup, a line break, "nothing", a check mark, an emoji, an overlong phrase: each refused at delivery, so the window
  is byte for byte plain. Request ids that read as Journear's words or amounts ("Journear-checked", "1XLM", "USDC-25",
  "Free", "Verified-9", "approve-1") and a memo with a hidden direction mark: the amber line, the value not shown. A
  phrase the rules let through ("the danger zone order") stays inside the attributed box with no alert style. Long
  values wrap inside the box at 390 px with no sideways scrolling, in Chromium, Firefox and WebKit.
- **Residual**: an order number or item id is still the request's own text (plain ASCII, none of the refused words:
  Journear's names, claim and lure words such as paid, bonus, gift, reward, airdrop, claim, done, success, scam, free and
  their plurals, shorthand amounts such as 1M or 10k, and a 2 to 6 capital run glued to digits or to 1 to 3 digits by a
  hyphen, such as 1SOL or SOL-1; ordinary ids such as A1B2C3, INV-2026-0042 and Hanami-12 pass), in mono under the app's
  attribution; a word filter is a first filter (D892 item 16); an app's name can change at once (below); the routes
  around the red line listed above; a listed account others share (above); a matching payment whose fee is far above
  normal still gets the box when the document sets no `feeAtMost` (Journear's own fee row shows it).
- **Row names** (after the second review): a field label can't be any of the window's own row names (a test reads them
  from `render-approval.ts`, so a row added there later fails until the rules refuse it) nor the generic money and
  identity words (asset, source, through, offer, buy, sell, for, limit, name, code, call, sequence, destination,
  address, beneficiary, spend, currency, worth, due, …). The partner's box is built inside its own guard: anything that
  throws while building it is the plain window.

#### After PR 123's review (2026-11-23): what changed, each decided while reviewing, **to confirm**
1. The box comes after every alert of any source (the out-of-policy line and the demo banner are page notes), built by
   one function; tested with every alert source and through the real page.
2. **Red for every value-moving classic operation** to an account outside a payment document's address book (the list
   above), anywhere in the transaction. Piece 4's console preview must warn a partner that declaring a payment format
   turns every payment, and every value-moving operation, to an account it hasn't listed red (recorded for piece 4,
   here and in D894's "For piece 3").
3. What the request is comes first; a structural failure on a request a document doesn't speak about is
   `not_described` (the false amber cases: two non-payment operations, a router swap, a Soroban document on a classic
   transaction). NEAR and Soroban documents produce nothing until piece 5.
4. Row labels may not be Journear's row names or amount, account, fee and network words (`text_row_word`, a tightening
   of piece 1's rules, nothing deployed); request ids that read as Journear's words, claims, tokens or amounts are
   `value_not_displayable` (amber); no partner "To" row; **a row the sentence already shows is dropped** ("1042" showed
   three times).
5. Fee bumps not described (plain window) for now.
6. **Muxed accounts are their base account** for matching; the destination is never swapped for the book's G… (the
   commit review), and the box shows nothing of it.
7. The time a label keeps showing after a switch-off, corrected (above).
8. Any throw while reading labels is no label, never "can't be shown".
9. The box is a named group; at most 3 rows (`LABEL_LIMITS.rows`, a tightening of piece 1); Journear's facts (the memo
   row) and notes are above it.
10. The amber line's wording (above); the attribution kept, its alternative listed.
11. Tests: the explicit wait for the vault's read in the e2e (`/__e2e/app-reads`), the queue's hold when cancelled,
    expired or its window closed (`approvals-labels.test.ts`), items 1, 3, 5, 6 and path payments.
12. The cost of the fresh read (above).
- The commit review's two findings: (1) the payment's source check, restored, comparing base accounts; another source's
  payment is `source_not_user`, now classified not described (the plain window), unless it sends the user's value to an
  unlisted account (red); (2) the muxed destination kept as the request has it (above).

#### The `app.renamed` question (D894's requirement for piece 3): recommendation, not built
- An app's name can change at once (`app.renamed`), outside the 24 h wait, after staff saw the preview under the old
  name. **Recommendation: flag it, don't hold it.** When an app with labels in force or waiting is renamed, record a
  security event (say `label_app_renamed`, with the old and new names, no document text) that the staff feed shows
  next to the entry ("Renamed while its labels were live: {old} → {new}") and the org's security contacts get with the
  feed's digest; the staff screen's preview uses the current name. Why not hold the labels: the name is already every
  window's "From {App}" and is held to D891's rules, the attribution is true under any name, and a hold would make a
  typo fix take labels off for a day. Needs an API change and the admin feed: a later branch.

#### To confirm (with the Tech Lead)
1. The code-hash decision: no NEAR or Soroban label shows until piece 5; classic payments render now.
2. `couldnt_check` is silent (the plain window, no line).
3. The freshness value: 10 s, as policies; the one fresh read waited for at most 3 s; no read when the last answer had
   no labels.
4. The duplicate rule: two delivered entries for one contract are both dropped, in the vault and in the window.
5. The placement: the box after everything Journear says (facts, warnings, notes), before only the details; the red and
   amber items last in their boxes.
6. Every sentence above, exactly, and the attribution's alternative.
7. `code_hash_mismatch` (a contract changed since its label was written) is a `described_mismatch`, so with piece 5 it
   will show the amber line.
8. Red for every value-moving classic operation to an unlisted account (the covered and not-covered lists).
9. Muxed accounts matched on their base account (the shared-deposit-address residual above; the alternative: refuse
   to match a muxed destination at all, the plain window).
10. A row the sentence already shows is dropped; no partner "To" row; at most 3 rows; row labels' new refusals.
11. Fee bumps not described for now.
13. **The red line in wallet-style apps.** In an app with a payment document, a user paying a friend, funding a friend's
    new account, or sending a claimable balance gets the red line "This isn’t one of the accounts {App} has listed for
    payments. If you expected to pay {App}, don’t approve." That is alarming for wallet-style apps. Alternatives: keep
    it (recommended for shop-style apps, where any other payee is the attack), or let a document declare "my users also
    pay other people", which turns the red line into no line for plain payments (to design in piece 4 if wanted).
14. For piece 4's console: suggest `feeAtMost` when a partner writes a payment format (a matching payment with a 4,000
    XLM maximum fee still gets the box when the document sets none); warn that a payment format turns every payment, and
    every one of the five operation types, to an unlisted account red; and "List only accounts that only you control,
    never a shared deposit address." where an address-book entry is added.
    Note, 2026-11-23: built in D899 (all three, where they apply).
15. The id-value refusals above (lures, shorthand amounts, capitals glued to digits) and the row-name list.
12. Not built: the optional "{App} changed this description on {date}" line (D892 recommendation 6); `label_live`
    recorded at the first served read (D894's requirement); the `app.renamed` flag; a NEAR or Soroban label in the real
    window (no code hash until piece 5), so no soft verb can be seen there yet (the unit tests render one).
- Note, 2026-11-23: piece 5 is D900 (the code a NEAR or Soroban label is tied to: the vault's two-provider read for
  NEAR, the transaction's own footprint for Soroban); to-confirm 1 and 7 are answered there, and the soft verb is seen
  in the real window (its screenshots).
- Tests: core `partner-labels-context.test.ts` 3, `partner-labels-window-review.test.ts` 30, `protocol.test.ts` +1, the
  text rules' row words, the dormancy test's list; web `render-labels.test.ts` 93, `approve-page-labels.test.ts` 5,
  `vault/partner-labels-window.test.ts` 9, `vault/approvals-labels.test.ts` 5, `vault/partner-labels.test.ts` 7; e2e
  unit `stack.test.ts` +1; Playwright `partner-labels-window.spec.ts` (2 tests), `partner-labels.spec.ts` and
  `approval-dividers.spec.ts` in Chromium, Firefox and WebKit. Screens: `hana-id-review-files/approval-shots/
  partner-labels-window/` (with a label, without, a mismatch, an unlisted account, a path payment to one, a warning
  with a label, long text, the till's muxed form; 390 and 1280 px, light and dark). After the second review: core
  `partner-labels-row-words.test.ts` (every row label of the window refused, the generic words, honest labels kept,
  id values refused and kept); web: every risk box and alert above the box with each index checked present, the alerts
  with labels equal to the alerts without, the box builder that throws, and four more identity cases (an offer, a pool
  deposit, a signer change, a Soroban token transfer).
- Address impact: none (display only; nothing signed, decoded or derived changes; the approval digest is unchanged).


Superseded by: `packages/core/src/partner-labels/words.ts` `partnerAttribution`, `packages/web/src/auth/render-labels.ts` `labelBox`: "These are {App}’s words, not Journear’s." (D903, the Tech Lead 2026-11-24) (was: D896/D899: the line under a partner's words: "These are {App}’s words. Journear hasn’t checked them.")
Superseded by: `packages/core/src/partner-labels/words.ts` `PAYMENT_DESTINATION_WORDS`, `match.ts` `destinationParts`, `schema.ts` `sentenceTextFits`: A matching payment's sentence ends with Journear's joining word for the verb and the address book's name of the destination's base account ("pay the fare to Coffee Club till"), set apart as a partner value; still no partner "To" row; the name counts in the sentence's 40 partner characters (D907, Tech Lead 2026-11-24 "go with A") (was: D896 (after PR 123's review): no address book name for a classic payment; the partner's box showed nothing of the destination)
