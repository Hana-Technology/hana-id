### D485. The email exit reaches scopes that dropped their email client
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Not built (batches H6, H10) · As D468 · Source:
  `docs/hana-home-h6-design.md` sections 1, 4
- Decision: the email exit (`("email", "hana-home")`) reaches every registered scope, as D468 says, including scopes that
  dropped their email client. A stolen email signing key therefore reaches further than it does today, and that is
  accepted. A second signer for the email issuer is a priority (readiness 2.5a).
- Options: (a) reach those scopes; (b) a Google-only exit.
- Why (a): a user who signed in with email can hold funds in a scope whose owner later drops the email client, and D468
  promises those users an exit too. The defence against a stolen key is its custody and a second signer (D121).
- Note, 2026-11-10 (H10's security review, D667, confirmed by the user 2026-11-10): the email exit reaches **any** registered scope, including one
  that never had an email client. What stops a code opening a wallet where the user had none is D544's `home_no_wallet`
  (no derive for an identity the chain shows never opened a wallet there), and it applies only where links are open.

