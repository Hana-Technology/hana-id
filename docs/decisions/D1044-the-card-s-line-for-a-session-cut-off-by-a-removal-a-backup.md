### D1044. The card's line for a session cut off by a removal; a backup's Keep waits for the backup's sign-in to open a passkey wallet
- Date 2026-12-11 · Status: **the card built, without line P as the Tech Lead decided on 2026-12-11 (reachable once contract v7 is live: the cut-off follows any unlink as well as a passkey's removal, so a Google or email sign-in can draw it with passkeys off); the backup's Keep not built, resumes after the backup's sign-in opens a passkey's wallet (built separately)** · Branch: `feat/passkey-6-5-backup-keep`
- **Decision.** Two pieces were left by 6-5 (`passkey-spec.md` 6.11, 6-5's note).
  **(1) The card, built.** When the API answers a sign-in's relay or derive with `409 session_cut_off` (the contract's
  refusal of a session opened before a sign-in of its wallet was removed: a passkey's removal taking force, or any
  unlink), the sign-in's error keeps the code it had before (`api_unavailable` at the relay, `derive_failed` at the
  derive: no new SDK error code) and gains the message "A sign-in was removed." and `data.reason: 'session_cut_off'`
  (`login.ts` `cutOffError`). After the sign-in window has left, the corner card reads that reason, only under those
  two codes, and shows the heading "A sign-in was removed." (D1017 line 9) and the button "Sign in again"; the page
  is told the label "Sign in again". A tap opens a fresh sign-in window, which makes a new session key (the cut-off
  key is never sent again). Both SDK generations get the same card, as they do for a failure and a stop.
  **The Tech Lead decided on 2026-12-11: the card drops line P ("Nothing was moved.", D1027).** It shows only "A
  sign-in was removed." and "Sign in again", because the vault can't know whether another sign-in moved money. The
  error's message doesn't say it either, and the card type keeps its three fields (no note).
  **(2) F with Keep for a backup at its next Google or email sign-in: not built.** The vault refuses a Google or email
  sign-in that is a member of a wallet made with a passkey before it reads anything else (`packages/core/src/links.ts`
  `pathIdentity`: `unsupported`, shown as `login_method_unavailable` with `data.reason: 'root_unsupported'`), on
  every branch (6-1 to 6-6). So a backup has no sign-in at which to see F. Letting a backup's sign-in open the
  passkey's wallet is being built separately, as the spec describes; F resumes after it. The work done toward F
  before this was found (the `removal_waiting` notice, the vault's offer and proof check for `cancel-retire-root`
  with the backup as the actor, the window's screens in the chosen words) is kept unmerged on the branch
  `feat/passkey-6-5-backup-keep-wip`.
- **Why.** (1) The contract's own refusal is the only answer that says a removal cut the session off, so only it
  draws the card: `404 unknown_session` with `sessionKeyInUse` is also what a revoked session, or one from before
  `sessions_valid_from_ms`, answers, and the card would then name a removal that didn't happen. Keeping the error
  code means a page that reads codes sees nothing new; the reason travels in `data`, as `identity_linked` does, and
  is named after the API's code for this refusal (`sign_in_removed` is the API's code for a removed passkey's own
  refusal, the removal set's line L, and would be confused with it).
  The card rests on the API's word alone: the vault doesn't check the cut-off on chain, so a lying API can show it.
  It gains nothing by that: the card only offers a fresh sign-in, which has every usual check. A partner page or a
  network attacker can't show it (the reason is set inside the vault from the API's answer over TLS, never from a
  message).
  (2) F's screen for a backup is only useful once the backup's sign-in opens the wallet; building the notice first
  would merge code no user can reach and no vault test can drive end to end.
- **Rejected.** A new SDK error code for the cut-off (every page's error handling would meet an unknown code);
  reading `unknown_session` with `sessionKeyInUse` as a removal (not always true); keeping P on the card (first
  built as a smaller sentence under the heading; dropped by the Tech Lead, above); the reason under any error code
  (only the two a cut-off ends with); ending a signed-in browser session when its contract session is cut off (the
  vault holds the key already and uses no contract session after the sign-in: nothing tells it); building the
  backup's sign-in into a passkey wallet inside this branch (out of its scope); merging F's notice and screens
  without it (unreachable code).
- Address impact: **none**.
