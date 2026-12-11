### D1042. Passport Home asks to remove a passkey with its own route, for a backup sign-in
- Date 2026-12-11 · Status: **decided by the Tech Lead, 2026-12-11; built, not merged, not deployed, unreachable in
  every env** (`PASSKEYS` is off everywhere and no deployed contract is layout v7, so the route answers 404; the
  builder's choices where the decision left a detail open are marked, for the Tech Lead's review) · Branch:
  `feat/passkey-home-remove` · Relates to D902 (Home borrows no app key), D881 (the confirmation), D1017, D1023 and
  D1027 (the words), D1021 and D1022 (the limits and the counts), D1032 (Home's billing and relay slot), D1039
  (Home's Keep)
- **Decision (the Tech Lead's).** Passport Home gets its own route for a backup sign-in (Google or email) to ask to
  remove the passkey a wallet was made with (`retire_root`). This supersedes D1005 question 6 ("Passport Home may
  cancel a removal and may not ask for one") and D1028 question 9 (a) ("Home's route may not ask; Home's passkey row
  opens the sign-in window for that one scope, which asks through `/v1/link/retire`"): that path needs an app's
  publishable key and a partner origin, and Home must not borrow one (D902). Adding a backup from Home stays out of
  scope (the sign-in window's).
- **As built.**
  1. **The route.** `POST /v1/home/link/retire`, body exactly `{jwt, epoch, salt, scopeId}`, one wallet per request,
     behind Home's gate (the auth origin, the Home sign-in and its key's signature, single use) and only with
     `PASSKEYS=on` against a layout v7 contract (else the router's 404, as the other removal routes). Home's sign-in
     must be Google (`403 backup_only` for a passkey: a passkey never asks for its own removal; `403 google_only` for
     an email, until the issuer has a Home route for the code: the security review of PR 363), and the fresh
     proof must be a token (never a passkey proof) of the same identity as Home's sign-in (`403
     home_account_mismatch`). From there the checks are the app route's own code (`removal()` in
     `apps/api/src/retire.ts`): the `retire-root` nonce over the root, this sign-in, the epoch and a fresh salt; the
     backup an active member of that passkey wallet, read from NEAR; D1021's 3 an hour and 6 a day per wallet, shared
     with the app route; the link-change window; one relay per proof and per wallet at a time; the same notice mails;
     the sign-ins of the wallet signed out; D1022's counting. A refused proof is 403, never 401 (Home's gate keeps 401
     for Home's own sign-in).
  2. **Billing and the relay slot** as Home's other link route (D1032's precedent): Journear's own organisation, no
     app.
  3. **The page.** On the passkey's row of "Ways to sign in": "Remove this passkey", then the confirmation (D1017's
     title, "Takes 7 days. You can stop it until then." written from the contract's own wait, the "move your money"
     line, D881's "Google will ask you to sign in again to check it’s you.", A "Start removal", "Go back"), a fresh
     Google sign-in of the same account in the sign-in child (the new `hana:home-retire-params` message; the child
     recomputes the nonce, action fixed by the message), one request, and the result. Never on the API's word alone
     (as the reviews of pieces 6-5 and 6-6 required): the ways to sign in are read again on both NEAR providers after
     every answer. "Removal started" (D) only when the API said so and both providers show this sign-in's own removal
     waiting; one already waiting is F or D1017's line 6 with the chain's date; in force is L; refused with nothing
     waiting is G with Home's existing reasons (H, I, M, N); anything else is O with "Show again". Only chosen lines
     are used; none is new.
- **The builder's choices (for review).**
  1. **The page is for a Google sign-in on Journear's shared Google client only** (as D902's "Cancel this link").
     The page can't get an email proof: the email issuer
     mints a `link_change` code only for an app's key, and its Home route only for a sign-in or a wallet's key. The
     API route therefore refuses an email Home sign-in for now (`403 google_only`, review of PR 363: an email proof
     here could only have come from an app's window, past that app's gate); the follow-up re-enables it. So an
     email Home sign-in, and a wallet on an app's own Google client, see nothing new. Proposed follow-up: an issuer
     Home route for a `retire-root` code (the existing removal code mail), then Home's code step with D881's "We’ll
     send one more code to your email address to check it’s you."
  2. **A Google proof must be for a shared Google client** (`403 not_shared_client`), as D902: stricter than the
     app route, which also takes the scope's own client.
  3. **The usage ledger records it as `home_link_retire`**, a kind of its own (usage migration
     `0013_home_link_retires.sql`, applied before the API that has the route; the review of PR 363: a removal request
     must not read as a cancel). As Home's link cancel, an event is written only for a request that reached the relay
     (Home's removal cancel now too).
  4. **An alarm-only count `home:removals`** stands where the app route counts per app (`passkey_removals_high`).
  5. **The read-only sentence under the list is left out where the button is offered:** both existing sentences
     ("…can’t cancel or remove a sign-in yet", "…can’t remove a sign-in yet") would be untrue there, and no other was
     chosen. The privacy line stays. A sentence for it is the Tech Lead's to choose.
  6. **The button needs the contract's wait** (`get_config.retire_delay_ms`) read the same on both providers when
     the list loads; without it (a contract before layout v7, a failed read) the row is as before.
- **Why.** A person who lost trust in a passkey (a lost phone) and has a backup should be able to start the removal
  from their own page without first finding an app that still works, and Home must not use an app's key to do it.
  The contract already lets any active backup ask; the route only relays what the contract checks again, and the wait
  and the passkey's own "Keep this passkey" still protect the owner.
- **Rejected.** Keeping D1028 9 (a) (the sign-in window through the app's route: it needs an app key Home must not
  borrow, and fails when the app is gone). A page for email sign-ins now (needs the issuer route above; left for a
  follow-up rather than built unreviewed). Trusting the API's answer for the result (the 6-5 and 6-6 reviews).
- Address impact: **none**. No contract change; no path or key derivation change.

Amends: D1005, D1028
