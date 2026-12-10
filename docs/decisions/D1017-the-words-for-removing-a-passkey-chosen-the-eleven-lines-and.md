### D1017. The words for removing a passkey, chosen (the eleven lines and Passport Home's six)
- Date 2026-12-10 · Status: **confirmed** (decided by the Tech Lead 2026-12-10, "go all recommended"; not built: the
  words are built with the removal's pages, and the screens are shown to the Tech Lead before any merge of that build)
  · Branch: `feat/passkey-removal-contract` (docs only)
- **Decision.** The shortest recommended option of every line, as listed. Dates are examples.
  - *Part 1, the eleven lines of `docs/passkey-spec.md` "Removing a passkey", section 6:*
    1. Removing a backup, the warning: "Removing this sign-in won't make this wallet safe. If someone else may have
       used it, move your money to a new wallet."
    2. Title: "Remove this passkey".
    3. The wait: "Takes 7 days. You can stop it until then."
    4. Button: "Keep this passkey".
    5. Button: "Remove that sign-in" (beside the line naming which sign-in asked).
    6. The passkey holder's waiting notice: "Another sign-in asked to remove this passkey. It stops working on 17
       December."
    7. In force, not yet recorded: "This passkey no longer works here".
    8. Removed, recorded: "Passkey removed on 17 December".
    9. A session opened before the removal: "Sign in again", with one line under it: "A sign-in was removed."
    10. Notice mail, first line: "A passkey is being removed from your wallet on 17 December. Not you? Stop it:" then
        the button.
    11. Code mail, first line: "This code removes a passkey from your wallet. Not you? Don't use it."
  - *Part 2, Passport Home's ways-to-sign-in list (the six places D1013 lists as owing words; built with the
    removal's pages, not in PR 322):*
    12. A passkey's own row: "This wallet was made with this passkey."
    13. A removal waiting: "This passkey stops working on 17 December."
    14. A passkey removed: "Passkey removed on 17 December".
    15. The last sign-in left: "A wallet must keep one sign-in."
    16. Another sign-in's row after the passkey is removed: "Only your oldest sign-in, or this sign-in itself, can
        remove it."
    17. A waiting Google account viewing its own row in a wallet made with a passkey: "Only the passkey this wallet
        was made with can cancel this." followed by the existing warning "If you didn't set this up, don't add money
        to that wallet." (PR 322 already shows that warning alone.)
  - *The wait and the dates follow the contract, never a fixed "7 days":* the number comes from the env's
    `retire_delay_ms`, written in the largest whole unit ("7 days", "1 day", "2 hours", "10 minutes" on sandbox-dev's
    10-minute wait). Where the wait is under a day, every date line also gives the time ("on 17 December, 14:05"),
    as the day alone would not tell the user when. These variants are shown to the Tech Lead with the screens.
- **Why.** The Tech Lead's rule of 2026-12-10: user-facing text is as short as possible, because long text is
  skipped. Each chosen line keeps what the spec's table says it must still tell.
- **Rejected.** The longer first-column lines of section 6 (they said the same in more words), and the middle options
  where a row had two shorter ones (row 6's line without the cause: the passkey holder must be told someone asked).
- Address impact: **none**. No path or key derivation changes.

Amends: D1013
