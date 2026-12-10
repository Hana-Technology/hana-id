### D130. A wallet is recorded when its path is derived, not when a session opens
- Date 2026-10-30 · Status: confirmed by the user (2026-11-02); in contract v3 on develop, not deployed · Source: build of
  `docs/email-login-spec.md` "Sessions" step 3 and "Model" ("the contract records that in `opened` at every
  `create_session*`")
- Decision: `opened` (an identity "has a wallet") is set by `derive_key` and `create_session_and_derive` for the
  session's path identity, not by a bare `create_session`.
- Why: tokens are public in the mempool and in failed transactions. Copying a Google token that was sent for a case-A
  link into a bare `create_session` would open a session nobody can use but mark the Google identity as having a
  wallet, so the user's retry hits "both have a wallet" and the person ends up with two wallets, which D122 forbids.
  Nobody can derive without the session key, so marking at derivation can't be forged. For every real login (the
  combined call) the result is the same as the spec's.
- Rejected: the spec's wording (marking in `create_session`).

