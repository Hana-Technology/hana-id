### D1023. Removing a passkey: Passport Home's six lines are built; the window's flow and Home's cancel wait for the passkey sign-in pages and for words
- Date 2026-12-10 · Status: **built in part, not merged, not deployed; the screens go to the Tech Lead before any
  merge** (the builder's record of what could be built with the chosen words and what could not) · Branch:
  `feat/passkey-removal-pages` · Relates to D1017 (the words), D1021 (the API's part), D1013 (the contract's part)
- **Decision.** Of `docs/passkey-spec.md` "Removing a passkey", section 6's pages, this branch builds what needs no
  word that was not chosen and no page that does not exist:
  1. **Passport Home's ways-to-sign-in list says D1017's six lines** (`packages/web/src/auth/home-sign-ins.ts`), each
     letter for letter: the passkey's own row "This wallet was made with this passkey."; while its removal waits
     "This passkey stops working on 17 December."; once removed and recorded, one line under the list "Passkey
     removed on 17 December"; the last sign-in "A wallet must keep one sign-in."; another sign-in's row seen by one
     that is not the oldest "Only your oldest sign-in, or this sign-in itself, can remove it."; a waiting Google
     account's own row "Only the passkey this wallet was made with can cancel this." then the existing warning.
  2. **A waiting removal is shown in Home** (the follow-up D1013 recorded), read from the same two-provider read as
     the list: a provider that hides it makes the read disputed and nothing is shown.
  3. **A removal's date is the day and the month on the device's clock** ("17 December"), the chosen form. D1017's
     proposal that a wait under a day also gives the time is built behind one constant
     (`REMOVAL_DATE_WITH_TIME`, off) and is **a question for the Tech Lead**.
  4. **"Passkey removed on …" is said only of a removal that is recorded on chain** (final, as the line must tell).
     A removal in force but not yet recorded shows no line in Home: the chosen line for that state ("This passkey no
     longer works here") is the window's, said to the passkey's holder.
  5. **Nothing shows below layout v7 or without a passkey wallet.** The lines hang on the chain's own answer (a root
     whose provider is `passkey`, a `retirement`); Home makes no new request and calls no removal route.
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
  sentences say the sign-in is gone at once, which is untrue of a 7-day wait). Naming the passkey's row "A passkey"
  (not chosen; it keeps "Another way to sign in"). Writing removal dates in the list's existing date form
  ("Nov 7, 2026, 12:00 PM"): the chosen lines say "17 December".
- Address impact: **none**. No path or key derivation is read or changed.
