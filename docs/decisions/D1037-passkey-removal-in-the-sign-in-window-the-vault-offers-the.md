### D1037. Passkey removal in the sign-in window: the vault offers the change, the window signs the action it names (piece 6-5)
- Date 2026-12-11 · Status: **built; Continue and Close decided by the Tech Lead, 2026-12-11** (no user reaches it while the switch is off) · Branch: `feat/passkey-6-5-removal`
- **Decision.** The passkey holder's **Keep this passkey** and **Remove that sign-in** (`passkey-spec.md` 6.5) run in the
  sign-in window during a passkey sign-in, driven by the vault. When the vault's check finds the passkey's removal
  waiting, its `passkey_check` (`removal_waiting`) notice carries an offer: the passkey's identity key, the account's
  epoch, a fresh 32-byte salt and, only for an active Google or email member that asked, that member's identity key
  and provider (`change`), plus `self` when the passkey asked. The window shows D1017's line 6 (or F) with **Keep
  this passkey**, **Remove that sign-in** (only with a member) and **Continue** (W11: sign in, the removal left
  waiting). A button prompts the device once more, for this sign-in's passkey only, over an ordinary challenge whose
  nonce is the `link_change` nonce of the action the button names (`cancel-retire-root`, or `unlink` of that member),
  recomputed by the window; it relays the raw answer as `{removal: {action, passkey}}`. The vault recomputes the nonce
  for that action from its own offer, builds and verifies the proof under the record this sign-in was checked under
  (same credential, same sub), relays `POST /v1/link/retire/cancel` or `/v1/link/unlink`, reads the chain when the
  answer is not a plain success, and tells the window the outcome (`passkey_removal`: done, none, refused, late,
  unknown, with the code and the removal's date). The window shows the removal set's words (E, G to O, W28 with the
  backup line, D881's for a sign-in's removal) and **Close**, which goes on signing in (`keep`), except after "Too late"
  (L), where the window ends the sign-in. At most one offer more than the checks: an offer is made only while
  `passkey_removal` and `leave` still fit the follow-up channel.
  **The Tech Lead decided on 2026-12-11:** the waiting screen keeps **Continue** beside Keep and Remove, as "decide
  later", and **Close** on a result carries on with the sign-in, both as built.
  After the security review of PR 357: "Remove that sign-in" first shows D881's confirm screen; a success is shown
  only once both NEAR providers show it (else "We couldn't check the removal"); an outcome for another action ends
  the sign-in.
- **Why.** The vault already builds every passkey proof from its own claims (D1033): the change follows the same rule,
  so the window never chooses a claim and the vault never signs or sends what the click didn't name (another action's
  answer fails the vault's check and nothing is sent). Doing it inside the sign-in means one more prompt and no second
  window; the outcome read from the chain keeps "can't tell" honest after a lost answer. Continue stays beside Keep and
  Remove because the holder may need the wallet now (to move the money) whatever they choose about the removal.
- **Rejected.** The window building the proof or calling the API itself (it has no publishable key, `/login`'s CSP
  lists only the relay, and it would take the vault's checks out of the path); a separate window for the change after
  the sign-in (a second set of prompts, and the waiting notice would have nothing to act with); dropping Continue once
  Keep and Remove exist (a holder who wants out of the wallet would have to pick a side first).
- Address impact: **none**.
