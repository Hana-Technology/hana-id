### D1080. Sodax reviewed calls: choices made while building piece C
- Date 2026-12-15 · Status: **decided while building; to confirm with the Tech Lead** (point 4 confirmed
  2026-12-15, D1081) · Branch:
  `feat/sodax-reviewed-calls`
- **Decision.** Building piece C of the Sodax approvals plan (D1078), these were chosen where the plan left them open:
  1. The Stellar-to-Base bridge's title is "Move USDC to Base", by symmetry with the accepted "Move USDC to Stellar".
  2. An entry covers one direction only: the chain it delivers on is the other one (`deliversOn`). A same-chain
     Sodax payout matches no entry and gets today's window.
  3. A swap's card needs the deposit, the approved amount and the intent's input all equal; anything else is
     today's window.
  4. W7 ("Journear can't check who gets paid.") and W8 ("This pays someone else, not you.") show whenever the reader
     finds the payout's destination wrong, even if another field wasn't read. W8 for a hub wallet, intent creator or
     source not the signer's own is decided from the bytes alone, so it shows without `ownAddresses` too. W8 for a
     receiver that isn't the user's needs `ownAddresses`, which the vault never sends for such a request, so that
     request shows today's red (red, no card, as the plan's decision 1 asks, in today's words). Making W8 show there
     needs the vault to send a "someone else's receiver" fact of its own: a product choice for the Tech Lead, not
     built. **Confirmed by the Tech Lead 2026-12-15: "keep"** (today's red box stays, W8 unused there; D1081).
  5. W7 or W8 replaces the generic "Journear can't check what this does" line, so the red box says one thing. W8 adds
     " It goes to {address}." with the whole address.
  6. The card's details add "Your Sodax hub wallet", "Intent ID" and "Deadline", folded.
  7. The window's list and notes are one module (`packages/web/src/auth/reviewed-list.ts`, core's own). The e2e
     suite builds a copy that re-exports a test-only fixture (`apps/e2e/src/reviewed-calls-fixture.ts`) for one e2e env
     only (`REVIEWED_PROGRAMS_ENV`), so the card can be seen running while every real entry is unsigned.
  8. A review counts only when it is the entry's own (id, program, `code`), its note is at
     `docs/program-reviews/<partner>/<date>-<entry>.md` with a non-zero sha-256, and that hash is in a checked-in notes
     table (`PROGRAM_REVIEW_NOTES`) the core tests compare with the files on disk. The run-time gate can't read files,
     so it checks the table.
  9. The window's `nowMs` is the device's clock. The deadline hour that counts is the vault's check before it sends
     `ownAddresses`.
- **Why.** Each keeps the card to what the bytes prove and to the plan's wording, and fails closed: an unread or
  different request is today's window, and money leaving the user is never shown as theirs. One red line (not two)
  keeps the window short. The test-signed copy shows the screens without signing anything that isn't reviewed.
- **Rejected.** Signing the entries in a test build that ships (it could reach a deploy). A card for fee-bearing swaps
  before piece D (S2 unanswered). Keeping the generic line beside W7 or W8 (two red lines saying different things).
- Address impact: **none**.
