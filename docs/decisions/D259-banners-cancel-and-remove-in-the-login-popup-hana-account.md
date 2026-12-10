### D259. Banners, Cancel and Remove in the login popup; `hana.account()` and `linkChanged`; `linkAccount` proves the root
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`vault/login.ts` `Afterword`, `PendingLink`; `vault/vault.ts`
  `account`, `noteMethods`, `linkAccount`; `client/client.ts`) · Source: spec "Notices", "Explicit linking", "SDK"
- Decision:
  - **Banners** show in the login popup after a login (its last word): every pending member (with **Cancel**), the
    member this login added (named "your … sign-in now opens this wallet too"), and active members that became active
    in the last 7 days (with **Remove** when the signed-in identity is the root). A login without them closes the
    popup at once. Cancel or Remove is a fresh sign-in of the login's own method over a `link_change` nonce the vault
    computed (fresh salt, the account's current epoch), relayed as `cancel_link` / `unlink_identity`. Other Hana
    popups (approvals, export) show no banners yet; Hana Home will.
  - **`hana.account()`**: from `get_account` of the session path's owner on the vault's own RPC: the root (`root:
    true`) and each member as `active` (or past its `effectiveAtMs`: lazy activation) or `pending`; no `sub`, no key.
  - **`linkChanged`**: after a login that linked (its result), at a session's first `hana.account()` for each pending
    member, and for every change a later `hana.account()` sees (added, activated, `removed`); after a banner's action.
  - **`hana.linkAccount({method})`**: the account proof is the root's (whose path is the session's), so it works
    after a reload whatever method the user signed in with; Google roots sign in with `login_hint` set to the root.
  - Not built: `createHana({loginMethods})`, the unlock and confirm pages (`/email/unlock`, `/email/confirm`), and
    `/link/cancel` (the notice mail's link: an email-side cancel needs the address's identity key, which only the
    issuer can compute, so cancel goes through a sign-in of an active method for now).
  - **Amended 2026-11-18 (D864):** the email-side cancel is built, without `/link/cancel`: an email sign-in refused
    because the email itself is a pending member shows the waiting link in the sign-in window, with "Cancel this link"
    (one more code to the address over a `link_change` nonce; the vault has the identity's `sub` from the sign-in it
    just verified, so no issuer path is needed). The banners above are unchanged.
  - **Amended 2026-11-19 (D875):** Remove for the root is no longer limited to 7 days. Past them, an added sign-in is
    sent to the root only, and the window shows it as one quiet line with Remove, until Done is pressed on it in that
    browser.
  - **Amended 2026-11-19 (D881):** the member this login added is no longer "your … sign-in now opens this wallet
    too": the window's heading and sentences say which wallet and why, by case. Remove asks first; Remove and Cancel
    no longer just close the window: it says what became of them. What links and what each proof needs are unchanged.
- Why: the popup is the one Hana surface every login passes through; the partner page gets the facts to show.


Superseded by: `packages/web/src/vault/login.ts` `Afterword`, `packages/web/src/auth/email-page.ts` `showDone`, `home-sign-ins.ts` `pointerFor`, `apps/email-issuer/src/mail.ts`: At any age: past the 7 days the sign-in window shows the root one quiet line with Remove until Done is pressed on it in that browser, then closes by itself; Home and the mail point there (D875) (was: D259: Remove offered to the wallet's own sign-in only for 7 days after an added sign-in started (`RECENT_LINK_MS`); D874: after them Home says "Nothing can remove it now"; the active link notice mail says "Within 7 days")
Superseded by: `packages/web/src/vault/login.ts` `LinkWaiting`, `auth/email-page.ts`, `apps/email-issuer/src/mail.ts` `linkNoticeMail`: The email that waits to join cancels it from its own sign-in: the refused sign-in shows the link with "Cancel this link" (one more code); the notice says to sign in with this email (D864) (was: D259 / D862: a pending link is cancelled only by a sign-in of the wallet's active method (the Google account); the pending notice says to sign in with that Google account)
Superseded by: `packages/web/src/vault/login.ts` `memberNotice`, `MemberRemove`; `auth/email-page.ts`: Before an active member's sign-in opens the shared wallet, its own notice: **Remove this email** (a confirmation, one more sign-in, `unlink_identity` by the member) or **Keep it** (not asked again in that browser) (D865) (was: D259: a login names its own method in the banners only when it made the link (`self && !fresh` skipped), so an active member's sign-in opens the shared wallet with nothing said; D864 (a): a member can't remove itself)
Superseded by: `apps/email-issuer/src/mail.ts` `linkNoticeMail`: No link: "Not you?" says where a cancel or removal is today, the sign-in window's banners (D862) (was: D670's notice button ("Open the cancel page" to `{authOrigin}/link/cancel`, a page never built, D259))
Superseded by: D887: Under the sentence, on its own line, "Don’t recognise it?" and a small outlined button, **Remove it** or **Cancel this link** (a just-added sign-in: the button alone, **Remove**), each named by its words and then what it changes; Home asks "Don’t recognise it?" (was "Didn’t add it?") and names buttons in quotation marks ("choose “Remove it”", "press “Done”"), "stops offering to remove it"; the advice "with a button to remove it" (was: D259/D875/D881: the sign-in window's banners end their sentence with a link-style **Remove** or **Cancel this link** (`button.link`); Home says "choose Remove" and "that browser stops offering Remove"; the unknown-removal advice "you’ll see it there with Remove")
