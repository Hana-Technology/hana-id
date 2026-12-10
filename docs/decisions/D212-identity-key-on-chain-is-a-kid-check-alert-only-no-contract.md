### D212. "Identity key on chain" is a kid check, alert only; no contract change
- Date 2026-11-02 · Status: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)**; built (`run.ts` `identityOnChain`, check `identity_on_chain`) · Source:
  spec "JWKS and discovery" ("the watchdog also alerts if an identity key's thumbprint ever appears among the
  contract's issuer keys (the contract must never trust it)"), invariant 6, threat model "Replay against Hana"
- Decision: the contract stores issuer keys as RSA `{n, e}` only (`issuers.rs` `RsaKey`) and verifies RS256 only, so an
  identity key's EC material can never be on chain; what can appear is its thumbprint as a kid. Each run, in the
  protective phase (chain data and stored config only, no third-party read), the watchdog compares the kids of
  Google's and the email issuer's active keys and of every pending key addition (any provider) with the pinned
  identity thumbprints and those Hana published at the last good JWKS read (stored in D1). A match is critical
  `identity_key_on_chain`, alert only: the same run's Google and email rules already cancel or pause on such a kid
  (Google never published it; an email kid must be its own RSA thumbprint), and an owner's pending change for another
  provider stays an `unverifiable_key_change`. No contract change is needed or made.
- Why: the contract can't trust an identity key whatever its kid, so the check exists to explain an odd issuer-key
  event, not to protect; reading the published thumbprints from D1 keeps Hana's API out of the protective phase.
- Rejected: a contract view or refusal of identity kids (no security gain: material is checked, not the kid);
  fetching the JWKS before the protective phase.

