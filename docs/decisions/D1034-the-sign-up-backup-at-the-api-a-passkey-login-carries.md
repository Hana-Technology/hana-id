### D1034. The sign-up backup at the API: a passkey login carries linkJwt at a sign-up only
- Date 2026-12-11 · Status: **built, not merged, not deployed; behind `PASSKEYS`, off in every env** · Branch: `feat/passkey-signup-link-api` (`apps/api/src/login.ts`, `link-precheck.ts`, `session-crypto.ts`, `panics.ts`, `passkey/verify.ts`) · Docs: `api.md`, `security.md`, `passkey-spec.md` (piece 6, row L) · Relates to D1030 (the contract's `signup_link`), D1028 (row 1: the backup at sign-up, optional), D972, D966 decision 6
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
  The email issuer's part (a code purpose for the backup and its mails) is **not built**: its mail needs sentences no
  one has chosen (`passkey-spec.md` piece 6, row L "as built").
- **Why.** The API only refuses early, to save the relayer's gas; the contract decides. Mirroring `signup_link`'s
  checks and order keeps the API's answers the contract's, and the new reason name keeps a client able to tell "this
  passkey already has a wallet" from the backup's own refusals.
- **Rejected.** Accepting and dropping `linkImmediate: false` (a field the session key never signs must have no
  meaning, as D1030 item 4 says for the contract). Email tokens only (D1028 row 1 chose any issuer, Google
  included). Reusing `has_wallet` for the passkey's side (it names the backup's state everywhere else). Building the
  issuer's purpose with words no one chose.
- Address impact: **none**. No path or key derivation changes; no contract change.
