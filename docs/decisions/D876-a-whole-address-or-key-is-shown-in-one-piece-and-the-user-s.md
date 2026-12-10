### D876. A whole address or key is shown in one piece, and the user's own account has Copy
- Date 2026-11-19 · Status: **decided by the Tech Lead 2026-11-19** (hand-testing the approval window: "I think this
  looks very weird. just go with option 2 and show as one unbroken line with a copy"); the details decided while
  building and amended after PR 101's review, to confirm; the counterparty rows in one piece too **decided by the
  Tech Lead 2026-11-19** after comparing both looks ("for the recpient address go option 1 unbroken"); the details as
  seen **confirmed by the Tech Lead 2026-11-23** (hand-tested: "both unbroken address and the hint under Approve looks
  good."; "confirm the batch"), the split at the end of "To confirm" · Amends D859 (its groups of four; its "no copy button" for the account row) · Built on
  `feat/unbroken-address-copy` (from `next` @ 8908a3a0), not merged, not deployed:
  `packages/web/src/auth/render-approval.ts` (`fullId`, `COUNTERPARTY_GROUPS`), `auth/approve-page.ts` (`accountRow`,
  `COPY_ACCOUNT_TEXT`, `COPIED_MS`, `ApprovePageDeps.clipboard`), `auth/ui.ts` (`reservedLine`),
  `auth/css/approval.css` (`code.id-full`, `dl.id-rows`, `dl.your-account`, `.copy-line`), `auth/css/base.css`
  (`.reserved`); tests `packages/web/test/auth/approve-page.test.ts` ("D876"), `approval-summary.test.ts`,
  `plain-words.ts` (`idProblems` checks every whole value's shape on every window the web tests render),
  `apps/e2e/tests/approval-window-ui.spec.ts` (Chromium: the "To" row on one line at 390 px, Copy read back).
- What was there: D859's `fullId` spaced every whole value (the details' "Your account" row and the rows under the
  sentences: "To", "Key", "Program", "Who gets the permission", …) in groups of four by CSS, so a Stellar account read
  "GCB3 AHUR MRCT …" over three lines. It was the only place in the repo that grouped an address (Passport Home, the
  export window, the sign-in pages, the demo and the stamps site show addresses whole already; `dom.ts` `addressText`
  is the email address's break points, not this).
- Decision: every whole value `fullId` shows reads as one piece: its text is the value exactly (selecting or copying
  it gives the address, no spaces or line breaks), built of four-character spans (after a "0x" or "ed25519:"-style
  prefix) with a line-break opportunity (`<wbr>`) between them and nothing else, unspaced, balanced
  (`text-wrap: balance`): a line breaks only between two spans and the lines come out nearly even, never a lone
  character on a line (the first build, wrapping at any character, left "…000dEa" then a lone "D" in a narrow column).
  Every row of whole values, the counterparty rows and the user's own account alike, puts its label on its own line
  and the value under it across the whole width: at 390 px an EVM address is one line, a Stellar account (56) and a
  NEAR implicit account (64) two nearly even lines (28/28, 32/32); at 320 px or zoomed, more even lines. No character
  is emphasised.
- The counterparty rows stay in one piece (the Tech Lead's decision above). Groups for them remain one switch away, should
  that ever be reversed: `COUNTERPARTY_GROUPS` in `render-approval.ts` (`false`)
  adds the class `grouped` to those rows' values, and `code.id-full.grouped > .grp:not(:last-child)` spaces the spans
  by CSS (`margin-inline-end`); the text, the copy and the line breaks stay exactly as they are. The user's own account
  never groups. Both looks are in the screenshots for the Tech Lead.
- Copy (the details' "Your account" row only): a small secondary button (`aria-label` "Copy your account") that writes
  the account, and only it, to the clipboard, inside the click. Under it, a line says "Copied" for 3 s; when the
  browser has no clipboard here or refuses, "Couldn’t copy. Select your account above and copy it yourself.", which
  stays (nothing written, nothing else claimed). That line always keeps the space of its longest sentence (ui.ts
  `reservedLine`: hidden copies in one grid cell), so a press of Copy never moves anything below it, Reject and
  Approve included, at any width or text size. Same row and Copy on the screen for a request the window can't read.
  The user's own NEAR account is always implicit (the protocol refuses any other as a request's address).
- The short forms (the account line "Your account: GCB3AH…KW7Q", the sentences' `0x3333…3333`) are unchanged.
- The Approve guard is untouched: Copy is ordinary content (a mouse press never arms; a touch press arms after the 1 s
  marks exactly as a tap on the text beside it already did; its click answers nothing; tested). It is in the folded
  details, at the start of its line, small and labelled "Copy", with the Support ID and the request's details between
  it and the decision row. The clipboard gets only the public account; nothing is read from it.
- Given up: comparing a long value by eye in blocks of four (D859's reason), for the user's own account and
  the counterparty rows. D859's other protections stay: the whole value is always in view above the fold, unfolded,
  labelled, the same value the decoder read, and a look-alike can't hide behind a shared short form (numbered).
- Rejected: (1) keeping the groups everywhere (the Tech Lead: "looks very weird"); (2) wrapping at any character (lone
  characters, a first line that reads like the end); (3) a cut middle with "…" (this is the one place the whole value
  is shown); (4) a horizontal scroll strip; (5) Copy on every whole-value row; (6) emphasising the first and last
  characters.
- Address impact: none (display only; no path, key or derivation changed).
- To confirm: (1) Copy only on the user's own account (a counterparty address is checked by reading it, and a button
  inside a red or amber box would sit between the warnings and the decision); (2) the words: "Copy", its name "Copy
  your account", "Copied" for 3 s, the refusal "Couldn’t copy. Select your account above and copy it yourself.";
  (3) the label above the value on every whole-value row; (4) the value at the rows' size (13 px; 14 px on a phone);
  (5) the space kept under Copy for the refusal's sentence (two lines on a phone) even when nothing is said.
  **2026-11-23** ("confirm the batch"): (1), (3), (4), (5) and, of (2), "Copy" and "Copied" **confirmed by the
  Tech Lead** (hand-tested); still open: of (2), the button's spoken name "Copy your account" and the refusal "Couldn’t
  copy. …" (shown only when copying fails).


Amends: D859
