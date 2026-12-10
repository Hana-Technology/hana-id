### D258. Email-wallet key export (D246 lifted): the `session` purpose over the export window's own session
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`auth/export-page.ts`, `auth/login-page.ts` in export mode,
  `auth/email-page.ts` export mode, `vault/vault.ts` `startExport`) · Source: the user (2026-11-03, "key export for
  email wallets"), D27, D41, D111, D246
- Decision: no new issuer purpose. The export window already opens its own short-lived session (`max_uses = 1`, its
  own nonce and relay); in an app with email its child popup offers both methods, and the email step's code is a
  `session` code over that session's commitment, so the token is bound to the export session exactly as Google's is.
  The export window checks the token against the chain's email keys and policy and the scope's email client, as the
  vault does, resolves the path through `get_identity` (a linked identity exports the account root's key, the shared
  wallet; a pending one is refused, `link_pending`), and shows the key only if it is the vault session's address.
  The export limit (3 an hour per path, D59) and the 5-minute erase (D111) are unchanged. Case B in export mode (the
  address belongs to a Google wallet and has none of its own) offers only "Sign in with Google".
- Why: a new purpose would be a new nonce layout in the issuer and the contract's fixture for the same binding.
- Rejected: an `export` purpose.


Amends: D246, D248, D249
