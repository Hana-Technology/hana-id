### D1046. Passport Home removes a passkey for an email backup with a code from the issuer's own Home route
- Date 2026-12-11 · Status: **built, not merged, not deployed, unreachable in every env** (`PASSKEYS` is off
  everywhere and no deployed contract is layout v7: the issuer answers the kind as unknown and the API route 404; the
  follow-up D1042 named, with the builder's choices marked for the Tech Lead's review) · Branch:
  `feat/passkey-home-remove-email` · Relates to D1042 (Home's request and its review, which refused email proofs
  until this), D902 (Home borrows no app key), D881 (the code line), D1017 and D1027 (the words), D1021 and D1022
  (the limits, the notices, the removal code mail), D629 and D668 (Home's code rules)
- **Decision.** An email backup signed in to Passport Home can use "Remove this passkey". The email issuer's Home
  route sends the code and mints the token; the API takes an email proof on `POST /v1/home/link/retire` only when
  that route minted it.
- **As built.**
  1. **The issuer route** is `POST /v1/email/home/start` with `kind: 'retire'`, `commitment` exactly `{scopeId,
     rootIk, epoch, salt}` and the caller's Home identity token; `resend` and `verify` are the shared ones. The body
     has no action, actor or nonce: the issuer fixes `retire-root` and computes the nonce with the address's own
     identity key as the actor. The kind exists only on a contract with removals (`retire_delay_ms` in its settings);
     on an older one it is answered as the unknown kind, in today's words.
  2. **Who gets a code.** Only an address signed in to Home as itself (`401 home_identity_invalid` otherwise) that
     NEAR, on both providers, shows as an active backup of a wallet made with the named passkey at the named epoch,
     with no removal waiting or in force, in a scope that lists `email:{scope}`, while Home's email sign-in is in
     force on the exit list (the emergency removal stops this code too; review of PR 366). Every other state is one answer,
     `409 retire_refused`, one sentence, nothing mailed. It comes after the identity check, so it says only what the
     signed-in person can read on NEAR for their own address. The wallet is read again at `resend` and at `verify`
     before the code is compared. A chain that can't be read is 502.
  3. **Limits** are Home's, as `derive`: the IP start windows and Home's own (3 per 10 minutes, 10 a day), the
     prefix windows, the mailbox windows (3 code mails per mailbox and requester in 15 minutes, the wrong-code and
     resend limits), the recipient domain, Home's share of the mail budget. Then the API route's own (D1021, D1042).
  4. **The mail** is the existing removal code mail in its form without an app's name (D1022). No new wording.
  5. **The token** is for `email:{scope}` (what the contract's `retire_root` takes), purpose `link_change`, with a
     `jti` of `home-retire.` and 22 base64url characters. Every other mint's `jti` is 22 characters with no dot, so
     only this route makes the form. The API's Home removal route refuses an email proof without it (`403
     not_home_proof`, before any relay or usage event); a Google proof needs none. This replaces `403 google_only`
     on that route (D1042's review, L2). The contract ignores `jti`: no contract change, no derivation change.
     Minting sends the removal notices as an app's `retire-root` code does (D1021). No device ticket, no directory
     row.
  6. **The page.** The passkey's row offers the button to an email Home sign-in that opens the wallet where the
     API's coverage is `email`, the contract's wait read on both providers. The confirmation's last line is D881's
     "We’ll send one more code to your email address to check it’s you."; "Start removal" opens no window and shows
     Home's code step in the row for the address Home is signed in as. The page checks the token (its nonce, audience,
     issuer, expiry and `sub`) before the one request. Outcomes are D1042's, read from both providers;
     `retire_refused` is "Removal not started" with the "may have changed" lines. Only chosen lines are used.
- **Why.** The issuer minted a `retire-root` code only for an app's key, so Home's page could get no email proof,
  and an email proof on Home's route could only have come from an app's window, past that app's gate. A route of the
  issuer's own, for a signed-in address and one wallet state, gives Home the proof without borrowing a key (D902),
  and the mark lets the API tell the two apart.
- **The builder's choices (for review).**
  1. **A `jti` form, not a new claim or audience.** The API and `@hana-id/core` refuse an email token with an unknown
     claim, and the contract takes only `email:{scope}` for `retire_root`; a new claim would need both changed in
     step with every deployed reader, a new audience a contract change. The `jti` is signed, already allowed, and
     unused by the contract.
  2. **The app's routes refuse a Home-marked token** (`403 home_proof_only_in_home`; review of PR 366): it removes a
     passkey only through Home's route.
  3. **One refusal for every wallet state**, rather than reasons: the page reads the state itself and shows "may have
     changed".
  4. **The address and the body's shape are checked before the chain is read** (review of PR 366): a malformed
     `retire` body is a 400 in the words of an unknown kind on any contract. A well-formed one on a contract without
     removals is the 400 "identity … refused otherwise", after the requester's IP windows counted it (before them
     until now).
  5. **Wallets under the email exit (`hana-home` audience) are not offered it**: the contract's `retire_root` takes
     the scope's own email client.
- **Rejected.** Letting Home's page use an app's publishable key for the code (D902). Taking any `email:{scope}`
  `retire-root` token on Home's route (D1042's review, L2: it skips the app's gate). Taking the nonce or the actor
  from the request (a code could then prove another action or identity). Telling the caller why a wallet doesn't
  qualify. A new mail text.
- Address impact: **none**.
