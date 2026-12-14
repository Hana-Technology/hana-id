### D1034. The sign-up backup at the API: a passkey login carries linkJwt at a sign-up only
- Date 2026-12-11 · Status: **built, not merged, not deployed; the API part behind `PASSKEYS`, off in every env; wording and notice timing chosen by the Tech Lead, 2026-12-11** · Branch: `feat/passkey-signup-link-api` (`apps/api/src/login.ts`, `link-precheck.ts`, `session-crypto.ts`, `panics.ts`, `passkey/verify.ts`; `apps/email-issuer/src/commitment.ts`, `layouts.ts`, `mail.ts`, `handlers.ts`) · Docs: `api.md`, `security.md`, `passkey-spec.md` (piece 6, row L), `apps/email-issuer/README.md` · Relates to D1030 (the contract's `signup_link`), D1028 (row 1: the backup at sign-up, optional), D972, D966 decision 6
- **Decision.** The API part of PR L: `POST /v1/login` takes `linkJwt` with a passkey proof, as the backup chosen at
  sign-up, only with `PASSKEYS` on, and refuses every other combination before relaying. What was decided while
  building, each the narrowest reading of D1030 and the spec:
  1. **Which tokens:** a Google or an email token (any issuer the scope lists, as `signup_link` takes), verified as a
     sign-in token of the app (an email token only for an app with email on) and of a client of the app's scope.
     A Google token's kid is gated on chain like a session token's, since the proof names no kid.
  2. **`linkImmediate` is refused with a backup, any value** (`400` "A sign-up backup takes no linkImmediate"), and
     the call is relayed with `link_jwt` alone: the contract refuses `link_immediate: false` too.
  3. **The precheck mirrors `signup_link` in its order** (`precheckSignupBackup`): links open; the passkey has no
     wallet, is no member and roots no account (`422 link_refused` reason **`not_new_wallet`**, new, with the
     contract's text "A sign-up backup needs a new wallet"); the token's nonce is the `signup_backup` nonce of this
     session and passkey (`link_mismatch`); the backup has no wallet (`has_wallet`) and is no member and roots no
     account (`already_linked`). The relayed panic "A sign-up backup needs a new wallet" maps to the same reason.
  4. **The panic cache's key adds the token's hash** for a passkey login with a backup (unchanged without one).
  5. **Usage:** an email backup counts one link in `email_usage` (as every email link); a Google backup does not. No
     wallet-directory row and no Support ID, as for every passkey sign-in until the directory's passkey part.
  6. **With `PASSKEYS` off** every answer is byte for byte the one from before (tested against the old code), and
     Passport Home's route keeps refusing `linkJwt` as a field.
  7. **The email issuer's part** (the Tech Lead's wording and timing, 2026-12-11): a purpose of its own,
     `signup_backup` (D199), whose commitment is the sign-up's session fields plus `passkeyIk` and whose nonce the
     issuer computes (`signupBackupPreimage`), so its token serves that one sign-up's backup and nothing else. Code
     mail: subject "Your code to add this email as a backup in App", heading "Your code to add this email as a
     backup", first line "Your code to add this email as a backup in “App”:", then the code, last line "Didn’t just
     sign up with a passkey? Ignore this email." Notice mail: subject and heading reused (subject "A sign-in method was
     added in App", heading "A sign-in method was added"), then "This email and a passkey now both open your Journear wallet in “App”." and "Not you? Someone made
     a wallet with your email as its backup. Change your email password, then sign in to “App” with this email to
     remove it. Don’t add money to that wallet." **Sent at minting**, as the automatic link's notice is (no new
     route), to the address being added only. **The chosen lines are rendered under the existing house rules:** a
     subject names the app without the curly quotes (`src/mail.ts`, "Subjects name the app only when it is
     display-safe"), and a heading holds fixed words with no app name (D687); so the subjects and headings above are
     those rules' renderings of the chosen lines, not new wording.
  8. **From the security review of the API part** (PR 352, approved): `not_new_wallet` stays its own reason (only
     the passkey's holder sees it; the window needs it to say "sign in instead"); the login-CSRF risk D1030 accepted
     stands, so the sign-in window shows the backup's email or Google account before the backup is sent (piece 6-4).
  9. **From the review of the issuer part** (PR 352, approved): a gate. The API's `IssuerRpc` app view gains
     `signupBackupOn` = `PASSKEYS` on and the app's `login_methods` naming `passkey` (where `POST /v1/login` would take
     the sign-up); the issuer refuses `signup_backup` unless it is true (`403 signup_backup_disabled`), at `start`
     (before the mailbox's and the app's limits are counted) and again at `verify` (no token, no notice); a missing field, from an API before
     it, means refuse; a non-boolean is a malformed answer (`503 api_unavailable`).
- **Why.** The API only refuses early, to save the relayer's gas; the contract decides. Mirroring `signup_link`'s
  checks and order keeps the API's answers the contract's, and the new reason name keeps a client able to tell "this
  passkey already has a wallet" from the backup's own refusals.
- **Rejected.** Sending the notice after the API's relay (never for a sign-up that didn't land, but a new issuer
  route); reusing `link_new`'s code mail words (two purposes sharing words, against D199). Accepting and dropping `linkImmediate: false` (a field the session key never signs must have no
  meaning, as D1030 item 4 says for the contract). Email tokens only (D1028 row 1 chose any issuer, Google
  included). Reusing `has_wallet` for the passkey's side (it names the backup's state everywhere else). Building the
  issuer's purpose before its words were chosen.
- Address impact: **none**. No path or key derivation changes; no contract change.
