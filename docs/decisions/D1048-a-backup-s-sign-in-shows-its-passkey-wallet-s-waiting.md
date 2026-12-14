### D1048. A backup's sign-in shows its passkey wallet's waiting removal, with Keep this passkey
- Date 2026-12-11 · Status: **built, for the Tech Lead's review on its PR** (not merged, not deployed; unreachable while no manifest has the `passkey` block and no released SDK is 0.8.0; every line on its screens was already approved: D1017, D1027, D881, W11, and the removed-passkey notice's two lines by the Tech Lead on 2026-12-12) · Branch: `feat/passkey-6-5b-backup-keep` · Relates to D1037, D1044, D1045, D962, D985
- **Decision.** Piece 6-5b part 1 (`passkey-spec.md` 6.5, F), the part D1044 left until a backup could open a passkey
  wallet (D1045). (1) When a Google or email sign-in that is an active member (a backup) of a wallet made with a
  passkey signs in while that passkey's removal waits, the vault tells the window after the member's notice and
  before the wallet opens: `removal_waiting`, with the removal's time, its wait, `self` when this very sign-in asked,
  and, when a stop can be offered, the proof it needs (`prove`). The window shows F ("You asked to remove this
  passkey. It stops working on …") or D1017's line 6 as changed by D1027 ("Another sign-in asked to remove the
  passkey. …"), **Keep this passkey** and **Continue** (W11: sign in, the removal left waiting).
  (2) **Who may Keep is the chain's rule, never the vault's alone.** The contract lets any active member cancel
  (`cancel_retire_root`, spec section 3). The vault offers Keep only when the account read now on both NEAR
  providers agrees with the view the path came from (the same passkey root, this sign-in an active member, the same
  removal, the same epoch). The API and the contract check the proof again, whatever the vault said.
  (3) **The proof is fresh and bound.** Keep asks for a new sign-in of the same method (Google again for the account
  named, or one more code to the address) whose token carries the `link_change` nonce of `cancel-retire-root` for
  this root, this member, the account's epoch and a 32-byte salt the vault makes per notice. Before anything is sent
  the vault checks the token itself: the same provider and `sub` as this sign-in, exactly that nonce, not expired.
  Then one `POST /v1/link/retire/cancel` with the token, the epoch and the salt. The token is used for nothing else.
  (4) **Fail closed.** The result (`passkey_removal`, `action: 'keep'`) is read from the chain on both providers
  after every answer: "Removal stopped" only when the API said so and both providers show no removal; the API saying
  so with a provider still showing it, or a provider not answering, is "We couldn't check the removal". A refusal
  shows "Removal not stopped" with the removal's date and the removal set's line (H, I, J, L, M, N); "too late" and
  "nothing to stop" are said only when the chain shows it; a code the vault doesn't know is "can't tell". A check
  that didn't finish (the code step cancelled, Google's cancel) sends nothing and says so. A proof of another
  account, over another nonce, or sent where no stop was offered relays nothing. If the sign-in ends while the vault
  holds the proof, or its word never reaches the window, the window says "We couldn't check the removal".
  (5) **Close goes on signing in**, after "Too late" too: unlike the passkey holder (D1037), a backup still opens the
  wallet when the removal is in force.
  (6) **Whether a removal waits is never one provider's word** (security review of PR 369). The view the path came
  from is the first provider's, and the path's confirmation doesn't compare `retirement`; so before deciding, the
  vault reads the member's account on both providers. The same on both decides: no removal, or one in force, no
  notice; a waiting one, the notice. When they differ or the account can't be read on both, a waiting removal either
  shows is still said (the earlier date, Continue only); when none shows one (also when one view alone calls it in
  force), the window says "We couldn't check the
  removal" (the notice `removal_unchecked`: O's title, Continue only). A lying, lagging or failing provider can so
  take Keep away, never the notice. The device's clock gates only Keep (`PASSKEY_REMOVAL_MARGIN_MS`, as the
  passkey's own notice): a removal the chain shows waiting is said even when this clock is past its date.
  **Nothing is shown only** when the follow-up channel has no room left for the notice, `leave` and the last word
  (three notice slots; four for Keep, else Continue only); the next sign-in shows it. A build without passkeys and
  a page on an SDK before 0.8.0 refuse such a backup as before (`root_unsupported`, D1045): nothing changes for
  them. No API, contract, SDK or derivation change.
  (7) One file now holds the removal words both pages show (`auth/removal-words.ts`); the passkey page reads the same
  strings as before.
- **Why.** The spec promises the notice "at every other sign-in's next sign-in": a backup is the sign-in most likely
  to be used while a removal waits, and for a removal someone else asked (a taken-over second backup, or the passkey
  itself in other hands) it is the place the owner can stop it without the passkey. Reading the outcome from the
  chain keeps the window honest when an answer is lost or an API lies; a wrong "stopped" would leave the owner
  believing a removal was cancelled when it was not.
- **Rejected.** Deciding in the vault who may stop (the contract already does, and a vault rule could drift from it);
  reusing the sign-in's own token for the stop (its nonce is the session's: the contract would refuse it, and a proof
  must be for one action); showing "Removal stopped" on the API's answer alone; ending the sign-in after a failed
  stop (the backup may need the wallet now, to move the money); "Remove that sign-in" for a backup (a member can't
  remove another member; only the root can); a full-stack test of the email backup's code for the stop (the e2e
  stack's chain is below layout v7, where the email issuer refuses the action; covered by the vault's and the
  window's own tests).
- **The member's notice when the passkey was removed (review Low, PR 365; the Tech Lead's words, 2026-12-12).** When
  the wallet's passkey removal is in force, the member's notice no longer says "a passkey opens the same wallet". Its
  heading is "A passkey was removed" and its line "On 17 December. Whoever had it may still be able to use this
  wallet's money." (the date as the removal's other lines write it, UTC, with the time when the wait was under a
  day). The advice line, the two buttons ("That was me" / "I didn't do this") and the browser's "won't ask again"
  stay as they are. The vault adds `rootRemoved: {atMs, waitMs}` to `member_link`, for a passkey root only, and only
  when the view the path came from and the member's account on both providers show the same removal in force (one
  provider's word alone keeps the older line). The notice is not dropped: that would let whoever made the link wait it out (D961: no
  time limit), and whoever held the removed passkey may still hold the wallet's key.
- Address impact: **none**. No path or key derivation is touched; the backup's session is on the passkey wallet's
  existing path, as D1045 left it.
