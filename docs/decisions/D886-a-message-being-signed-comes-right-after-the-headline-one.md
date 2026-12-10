### D886. A message being signed comes right after the headline; one note about networks, true for test and live apps
- Date 2026-11-19 · Status: **asked for by the Tech Lead 2026-11-19** while hand-testing a Stellar message on the hosted
  demo ("I feel the layout is a bit confusing with the 'This signature isn't tied to one network.' in between the
  header and the message being signed. Should we re-arrange this?"); the order and the sentences decided while
  building, to confirm; the order and the merged note **confirmed by the Tech Lead 2026-11-23** (hand-tested: "yes the
  message signing note from step 2 is clear."; "confirm the batch"), the split at the end of "To confirm" · Amends D35 (the line's words) and D813 (the order within the request's own facts) · Built on
  the same branch as D884: `packages/web/src/auth/render-approval.ts` (`message`, `MESSAGE_LABEL`, `NO_NETWORK_NOTE`,
  `NO_NETWORK_TEST_APP_NOTE`, `RAW_NO_NETWORK_NOTE`, `RAW_NO_NETWORK_TEST_APP_NOTE`, `TYPED_DATA_NO_CHAIN`,
  `testAppNoteKind`, `ApprovalRenderContext.testAppNoteHere`, `nearMessage`), `auth/approve-page.ts`
  (`testAppNote`, `TEST_APP_NOT_ONLY_TEST_NOTE`), `auth/css/approval.css` (`p.message-label`); tests
  `packages/web/test/auth/approve-page.test.ts` ("D886"), `approval-summary.test.ts`, `render-approval-near.test.ts`,
  `apps/e2e/tests/approval-summary.spec.ts` ("D886"), `approval.spec.ts`, `approval-plain-shots.spec.ts` (the screens).
- Why the note sat above the message: no rule put it there. The request's own facts (D813) were built as [the
  network note, the message], so the blue note took the place right under the headline. No decision put an
  informational note before the content; D809 puts the red lines right under the headline (nothing a partner sizes
  may push them down) and D813 puts the amber lines before the request's own facts. Both stay.
- Decision (order): headline → red box (if any) → the request's own facts: a NEP-413 recipient row, then "The
  message" (a small label, new) and the message → the blue note about networks → the page's notes. Kept as they are:
  a red line first (raw signing, a look-alike NEP-413 recipient, a message Journear can't read); the amber box before
  the facts (NEP-413's "This proves to {recipient} that this account is yours…" and the recipient mismatch, typed
  data's no-network line), because a message is partner-sized and must not push a warning down.
- Screens, changed and left: changed: `personal_sign`, `stellar_message` (headline, label, message, note) and
  `near_message` (headline, amber, "For" row, label, message, note). Left: raw signing (nothing of it is in view but
  the red line; its note follows the red box as before); typed data (its content is only in the details, D808, so no
  note sits between the headline and it; its no-network line is amber, in the amber box); every transaction (no
  informational note in view: the test-app note and the mainnet demo block were already after everything, D813).
- What the note stands for: a message, raw bytes or typed data with no network names no network (D35), so the
  signature is valid wherever the key is used, on test networks and real-money ones, even when the app asking is a
  test app. A message can't move money by itself on these chains; the risk is what the signed words prove elsewhere.
  So the note says what that means and what to do, calmly (blue: it's advice the user can follow, and a sign-in
  message is harmless when the user agrees with it):
  - live app (or a test app with the real-money demo on, whose own note is unchanged), a message: "Your signature
    counts on every network, real-money ones included. Sign only if you agree with what the message says."
  - test app, a message: one box instead of two (the plain test-app note, "…so it works only with test money…",
    read right after it, contradicted it): "This app is a test version, but your signature counts on every network,
    real-money ones included. Sign only if you agree with what the message says, and don’t keep real money in this
    account."
  - raw signing: "Your signature counts on every network, real-money ones included." (its red line already says to
    reject it unless the user knows why); a test app's (never shown today: test apps can't raw-sign, D39) "This app is
    a test version, but your signature counts on every network, real-money ones included. Don’t keep real money in
    this account."
  - typed data that names no network: the amber line "This signature names no network, so it may work on any of
    them, real-money ones included." (was "This signature isn’t tied to one network. It may work on any of them."),
    and a test app's note "This app is a test version, but this signature isn’t limited to test money. Don’t keep
    real money in this account." (was the plain note). Typed data that names its network keeps the plain note.
- Nothing is weakened: every warning keeps its colour and place; the test-app advice ("don't keep real money in this
  account") is in every test-app screen, inside the merged box where the plain note is left out; the guards and the
  hint line under the buttons are untouched.
- Address impact: none (display only).
- After the review of PR 107 (2026-11-19): blue kept for a readable message (the reviewer agrees); the reasoning per
  kind, as the reviewer verified it: EVM `personal_sign` (EIP-191) carries no network; a Stellar message (SEP-53) is
  signed with a prefix that carries none; a NEAR message (NEP-413) is bound to a recipient and a nonce, not a network,
  and its amber "proves to {recipient}" line stays above the message. A message Journear can't read gets the amber
  note in D884's review amendments ("Sign only if you know why you’re signing it.").
- To confirm: (1) the order and the label "The message"; (2) the sentences above, exactly; (3) blue rather than amber
  for a test app's message (amber would say a harmless sign-in is a risk; the advice covers the case); (4) one merged
  box for a test app's message instead of the plain note; (5) the amber box staying before the message on NEP-413.
  **2026-11-23** ("confirm the batch"): (1), (3), (4) and, of (2), the test app's message note **confirmed by the
  Tech Lead** (hand-tested on the hosted demo's test app); still open: the rest of (2) (a live app's message, raw
  signing, typed data) and (5).
- Amended 2026-11-19 by D885: the Signature stamp's own message, exactly (for the build's reviewed stamps account,
  naming the user's account, no callback), has neither the NEP-413 amber lines nor the "counts on every network" note:
  in its place, blue, "This signature names your account and the stamps program. The program accepts it only from your
  account, to collect this one stamp." (a test app: "This app is a test version, so don’t keep real money in this
  account. This signature names your account and the stamps program, which accepts it only from your account, to
  collect this one stamp.").
- Note, 2026-11-23 (branch `fix/approval-double-divider`, PR 110's review): a message Journear can't read (an EVM
  `personal_sign` of bytes that aren't text or hold hidden characters, a Stellar message or a NEAR message likewise)
  was "The message", then the amber line "This message isn’t readable text, so it’s shown in its raw form.", then the
  raw form, so the label was cut off from its box. Now: the amber line first, then "The message" right above the raw
  form, then the note about networks (`render-approval.ts` `message`). No warning dropped or reworded. Tests:
  `approve-page.test.ts` (each kind, test and live app), `approval-summary.spec.ts` ("D886"). To confirm: with the
  headline's amber box ("Journear can’t check what this does (the message isn’t readable text). Approve only if you
  expected this from {App}."), the raw-form line and the amber note about networks, the window shows up to three amber
  boxes in a row; proposed (not built): one amber box for the first two, "Journear can’t read this message, so it’s
  shown below in its raw form. Approve only if you expected this from {App}.", the network note kept as it is
  (screens: `approval-shots/divider-fix/after/msg-personal-sign-unreadable-test-phone.png`,
  `dividers-personal-sign-unreadable-*`).
- Note, 2026-11-23 (branch `feat/unreadable-message-one-box`, from `next`, not merged, not deployed): **decided by the
  Tech Lead 2026-11-23**. Asked "Unreadable messages: merge the two amber boxes into one? Proposed text: 'Journear can't
  read this message, so it's shown below in its raw form. Approve only if you expected this from {App}.'", they
  answered "Yes". Built: the summary's amber line for a message Journear can't read is now that sentence
  (`packages/core/src/decode/summary.ts` `unreadableMessage`, `UNREADABLE_MESSAGE_LEAD`; was "Journear can’t check what
  this does (the message isn’t readable text). Approve only if you expected this from {App}."), and the window's own
  line "This message isn’t readable text, so it’s shown in its raw form." is gone (`render-approval.ts` `message`). The
  box keeps its place under the headline, before the message (D809, D813); the app is named as everywhere else in the
  window (bold `strong.app-name`, bidi-isolated), "the app" when there is no name to show (as D884's fee sentence).
  The window now, for every kind Journear can't read (an EVM `personal_sign` of bytes that aren't text or of text with
  a hidden direction-changing character, a Stellar message, a NEAR NEP-413 message): headline ("{App} wants you to sign
  a message Journear can’t read"; NEP-413's "… for {recipient}") → the amber box → (NEP-413: the "For" row) → "The
  message" → the raw form → the amber note about networks. The sentences, exactly:
  - the box, test and live app alike: "Journear can’t read this message, so it’s shown below in its raw form. Approve
    only if you expected this from {App}."; on NEP-413 the box's bullets follow as before ("Proves to {recipient} that
    this account is yours", and a recipient mismatch's line when there is one);
  - the note about networks, unchanged: live app "Your signature counts on every network, real-money ones included.
    Sign only if you know why you’re signing it."; test app "This app is a test version, but your signature counts on
    every network, real-money ones included. Sign only if you know why you’re signing it, and don’t keep real money in
    this account." (the page's own test-app note is left out, as before).
  Not folded into the box (**decided by the Tech Lead 2026-11-23**: asked "Unreadable messages: is two amber boxes
  acceptable where you approved one? It was three and is now two: the main warning above the message, and the 'your
  signature counts on every network' note below it. Folding the note into the main box would put it back above the
  message…", they answered "ok for two."): the note about networks stays its own amber box after the raw form. Why: (1) the Tech Lead's
  request that started D886 was to take the network sentence out from between the headline and the message, and the
  box must stay above the message (D809, D813), so folding the note in would put it back there; (2) the box is one lead
  plus short bullets (D814), so the note would either lose words as a bullet or make a second long lead; (3) it is
  about what the signature does once given, which reads best after the thing being signed. Readable messages, typed
  data, raw signing and every transaction are unchanged; the guard and the hint (`approve-guard.ts`, `guard-hint.ts`)
  untouched; the divider rules hold (`approval-dividers.spec.ts`). Tests: `approval-summary.test.ts` (core, the
  sentence), `approve-page.test.ts` (each kind, test and live app: one box, its words, the app's element, the order,
  two amber boxes in all; a readable message has none), `render-approval-near.test.ts` (NEP-413: the bullet, the order,
  "the app"), `approval-summary.spec.ts` ("D886": `personal_sign` text and bytes, Stellar), screens
  `approval-plain-shots.spec.ts` ("unreadable messages", before and after in
  `hana-id-review-files/approval-shots/unreadable-one-box/`). Nothing left to confirm: the box and its sentence, and
  the two amber boxes, are both the Tech Lead's.
  - Correction to this decision's text above: "a red line first (raw signing, a look-alike NEP-413 recipient, a message
    Journear can't read)" lists the last wrongly. A message Journear can't read has always had an amber line, never a
    red one (D810; `cannotCheck('warning', …)` in `summary.ts`); only raw signing and a look-alike recipient are red.
  - What the review of PR 118 (independent, 2026-11-23) established: the one statement dropped is "Journear can’t check
    what this does", by the Tech Lead's chosen text. The lines left ("Journear can’t read this message", "Approve only if
    you expected this from {App}", and the note's "Sign only if you know why you’re signing it") still tell the user
    not to rely on Journear here. A known limit, unchanged and said by neither the old text nor the new: a
    `personal_sign` of a 32-byte hash can authorise something elsewhere (a hash signed as a message); amber stays
    D810's decision for every message Journear can't read.
- Amended 2026-12-08 by D974's second pass: the test-app forms start "Test app, but …" / "Test app, so …" (was "This
  app is a test version, but/so …"); the rest of each note is word for word.


Amends: D35, D810, D813
