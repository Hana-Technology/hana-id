### D1023. Removing a passkey: Passport Home's six lines are built; the window's flow and Home's cancel wait for the passkey sign-in pages and for words
- Date 2026-12-10, amended 2026-12-11 (the review's three fixes; the Tech Lead's five choices of 2026-12-11) · Status:
  **built in part, not merged, not deployed; the screens go to the Tech Lead before any merge** (the builder's record
  of what could be built with the chosen words and what could not) · Branch:
  `feat/passkey-removal-pages` · Relates to D1017 (the words), D1021 (the API's part), D1013 (the contract's part)
- **Decision.** Of `docs/passkey-spec.md` "Removing a passkey", section 6's pages, this branch builds what needs no
  word that was not chosen and no page that does not exist:
  1. **Passport Home's ways-to-sign-in list says D1017's six lines** (`packages/web/src/auth/home-sign-ins.ts`), each
     letter for letter: the passkey's own row "This wallet was made with this passkey."; while its removal waits
     "This passkey stops working on 17 December."; once removed, one line under the list "Passkey removed on 17
     December" (point 4); the last sign-in "A wallet must keep one sign-in."; another sign-in's row seen by one
     that is not the oldest "Only your oldest sign-in, or this sign-in itself, can remove it."; a waiting Google
     account's own row "Only the passkey this wallet was made with can cancel this." then the existing warning,
     **only where that line is true** (2026-12-11, the review): `cancel_link` also lets any active added sign-in
     cancel, and refuses the passkey once its removal is in force (`assert_not_removed`), so with an active added
     sign-in, or a removal in force, the row says the warning alone.
  2. **A waiting removal is shown in Home** (the follow-up D1013 recorded), read from the same two-provider read as
     the list: a provider that hides it makes the read disputed and nothing is shown.
  3. **A removal's date is the day and the month, and where the removal waited under a day the time too: "17
     December, 14:05 UTC".** The time was already decided: D1017 (every date line gives the time when the wait is
     under a day) and D1021 point 12 (the form). The first build of this branch wrongly held it back as an
     unapproved proposal behind a switch; the switch is gone, and the wait used is the removal's own
     (`effective_at_ms`, or `in_force_at_ms`, less `requested_at_ms`). **In UTC, on every device** (the Tech Lead,
     2026-12-11): Home writes the date by the notice mail's own rule, now `@hana-id/core/removal-text` (the email
     issuer re-exports it), so a reader eight hours ahead of UTC sees the mail's "17 December", not the 18th. The
     list's other dates keep their form. Home and the mail decide "under a day" differently, accepted (the re-review,
     2026-12-11): Home from how long this removal actually waited (`signInModel`), the mail from the env's set wait,
     so a 10-minute wait stretched past a day by the unlock floor shows a time in the mail but not in Home.
  4. **"Passkey removed on …" is said of a removal in force, recorded on chain or not** (the Tech Lead, 2026-12-11;
     the first build said it only once recorded), dated when it took force (`in_force_at_ms`, which the view gives
     either way). Under it, as a warning, the decided "move your money" line, exactly: "Removing this passkey won't
     make this wallet safe. If someone else may have it, move your money to a new wallet." (the Tech Lead,
     2026-12-11). Accepted (the re-review, 2026-12-11): a removal in force but not yet recorded can go back to
     waiting if a pause and unpause raises the unlock floor, so Home may say "Passkey removed on …" and later "This
     passkey stops working on …".
  5. **Nothing shows below layout v7 or without a passkey wallet.** The lines hang on the chain's own answer (a root
     whose provider is `passkey`, a `retirement`); Home makes no new request and calls no removal route.
  6. **The passkey's row is titled "A passkey"** (the Tech Lead, 2026-12-11), in place of "Another way to sign in",
     for that row only.
- **Not built, and why (each is listed for the Tech Lead; nothing was invented):**
  - **The passkey holder's screens** (the waiting notice before the wallet opens, "Keep this passkey", "Remove that
    sign-in", "This passkey no longer works here", "Passkey removed on …" at a sign-in): no page signs in with a
    passkey yet (the passkey spec's piece 6), so there is no screen to put them on and no passkey proof a page can
    make.
  - **Home's cancel** (`POST /v1/home/link/retire/cancel`): the route takes the passkey's proof only, and Home has
    no passkey prompt (piece 6 again; D1021's open choice 4.33 is the same gap seen from the mail).
  - **A backup's flow in the sign-in window** (ask for a removal, stop one, with a fresh Google sign-in or an email
    code): the chosen words cover its title, the wait, the "move your money" line and "Keep this passkey", but not
    the button that confirms the request, what the screen says once it is asked or stopped, what it says when it
    failed, nor how a backup that is itself the asker is told a removal waits (line 6 says "Another sign-in
    asked"). Built with those missing it would need invented text, so it is left out.
  - **"Sign in again" / "A sign-in was removed."** (a session opened before the removal): it belongs to the vault's
    handling of `session_cut_off` and `sessionKeyInUse` and to the SDK's `passkeyRemoval`, which are the vault and
    SDK piece.
- **Why.** The rule for this piece: only chosen wording, exactly; a surface that needs another line is left out and
  listed. Home's list is the one surface that exists today for a Google or email sign-in of a wallet made with a
  passkey and whose every line was chosen.
- **Rejected.** Reusing "Remove it" / "Go back" and the unlink screens' results for a passkey's removal (their
  sentences say the sign-in is gone at once, which is untrue of a 7-day wait). Writing removal dates in the list's
  existing date form ("Nov 7, 2026, 12:00 PM"): the chosen lines say "17 December". Removal dates on the device's
  clock (the first build): a reader ahead of or behind UTC could see another day than the mail's.
- Address impact: **none**. No path or key derivation is read or changed.
