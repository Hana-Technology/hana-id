### D1044. The card's line for a session cut off by a removal; a backup's Keep waits for the backup's sign-in to open a passkey wallet
- Date 2026-12-11 · Status: **the card built (no user reaches it while the switch is off); the backup's Keep not built, open for the Tech Lead** · Branch: `feat/passkey-6-5-backup-keep`
- **Decision.** Two pieces were left by 6-5 (`passkey-spec.md` 6.11, 6-5's note).
  **(1) The card, built.** When the API answers a sign-in's relay or derive with `409 session_cut_off` (the contract's
  refusal of a session opened before a sign-in of its wallet was removed), the sign-in's error keeps the code it had
  before (`api_unavailable` at the relay, `derive_failed` at the derive: no new SDK error code) and gains the message
  "A sign-in was removed. Nothing was moved." and `data.reason: 'sign_in_removed'` (`login.ts` `cutOffError`). After
  the sign-in window has left, the corner card reads that reason and shows the heading "A sign-in was removed."
  (D1017 line 9), "Nothing was moved." under it (D1027's P) and the button "Sign in again"; the page is told the label
  "Sign in again". A tap opens a fresh sign-in window, which makes a new session key (the cut-off key is never sent
  again). The card type gains one optional field, `note`: a second sentence of fixed words, drawn smaller under the
  heading inside the same 72 px frame and said with the heading to a screen reader. Both SDK generations get the same
  card, as they do for a failure and a stop.
  **(2) F with Keep for a backup at its next Google or email sign-in: not built.** The vault refuses a Google or email
  sign-in that is a member of a wallet made with a passkey before it reads anything else (`packages/core/src/links.ts`
  `pathIdentity`: `unsupported`, shown as `login_method_unavailable` with `data.reason: 'root_unsupported'`), on
  every branch (6-1 to 6-6). So a backup has no sign-in at which to see F. Letting a backup's sign-in open the
  passkey's wallet is its own piece: it decides which sign-ins may open a wallet, and it touches the stored record's
  path check, what an older SDK is told, key export, Passport Home and the two-provider path check. It is not part of
  6-5's two leftovers and was not started here. The work done toward F before this was found (the `removal_waiting`
  notice, the vault's offer and proof check for `cancel-retire-root` with the backup as the actor, the window's
  screens in the chosen words) is kept unmerged on the branch `feat/passkey-6-5-backup-keep-wip`.
- **Why.** (1) The contract's own refusal is the only answer that says a removal cut the session off, so only it
  draws the card: `404 unknown_session` with `sessionKeyInUse` is also what a revoked session, or one from before
  `sessions_valid_from_ms`, answers, and the card would then name a removal that didn't happen. Keeping the error
  code means a page that reads codes sees nothing new; the reason travels in `data`, as `identity_linked` does. The
  note is a field of fixed words, not a line type, so the rule that nothing of an address can reach the frame holds
  (its guard tests now also pin the note to the one sentence).
  (2) F's screen for a backup is only useful once the backup's sign-in opens the wallet, and that step is a security
  decision of its own that the Tech Lead has not seen; building the notice first would merge code no user can reach
  and no vault test can drive end to end.
- **Rejected.** A new SDK error code for the cut-off (every page's error handling would meet an unknown code);
  reading `unknown_session` with `sessionKeyInUse` as a removal (not always true); putting P in the heading, or
  dropping it (D1027 chose it for under the line); a taller frame for the third row (the frame is 72 px for every
  card, and the three rows fit: 65 px); ending a signed-in browser session when its contract session is cut off (the
  vault holds the key already and uses no contract session after the sign-in: nothing tells it, and the removed
  sign-in's stored share is a separate question); building the backup's sign-in into a passkey wallet inside this
  branch (out of its scope, and it needs a decision); merging F's notice and screens without it (unreachable code).
- Address impact: **none**.
