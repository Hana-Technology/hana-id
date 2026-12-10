### D710. An email login with a changed address before the next Google login makes a second wallet (open)
- Date 2026-11-11 · Status: **open**, logged at the user's request; nothing decided · Built: nothing · Relates to
  D122 ("no case D"), D132, `docs/email-login-spec.md` "The four cases"
- The case: a user changes the Google account's address to E2 and, before any Google login records a hint for E2,
  signs in by email with E2. No hint exists, so E2 is case C and opens its own wallet as a root. At the next Google
  login both identities have a wallet (`both_wallets`): nothing links or merges them (the contract refuses `Both
  sign-in methods already have a wallet`), and each method keeps opening its own wallet. This is the known way to end
  up with two wallets in one scope (the spec's "address changes between logins").
- Effect: the user may fund the wrong wallet or think funds are missing, and no screen tells them a second wallet
  exists or which method opens which.
- To decide: whether to tell the user (a notice at the Google login when google-match answers `both_wallets`, or in
  Hana Home's app list); whether to offer a way to move funds from one to the other (through Home's export or a send),
  never a merge of two funded wallets (rejected in D122); whether the issuer could catch it earlier (it only learns
  Google's current address at a Google login).
- Address impact: none.

