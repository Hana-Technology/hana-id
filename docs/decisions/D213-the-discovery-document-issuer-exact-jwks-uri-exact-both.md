### D213. The discovery document: `issuer` exact, `jwks_uri` exact, both critical; nothing followed
- Date 2026-11-02 · Status: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)**; built (`identity.ts` `judgeDiscovery`) · Source: spec "JWKS and
  discovery" (the discovery document's fields), Q14
- Decision: `issuer` must equal `identityToken.iss` exactly (no trailing-slash or case tolerance: an OpenID client
  compares it with the token's `iss` byte for byte) and `jwks_uri` must equal `{iss}/jwks.json`. Either one wrong,
  absent or not a string is critical `identity_discovery_mismatch`, one condition per field and published value. The
  watchdog never follows a `jwks_uri` it didn't configure; the other fields (`id_token_signing_alg_values_supported`,
  `claims_supported`) aren't judged.
- Why: a partner library that follows discovery would fetch keys from a substituted `jwks_uri`, past the pin check, so
  a wrong value is as dangerous as an unpinned key; a substituted `issuer` makes such clients accept another issuer's
  tokens. The other fields can't make a partner accept a forged token.
- Rejected: a warning (the user asked for critical on a wrong `iss`, and `jwks_uri` is the same risk); fetching and
  judging the advertised `jwks_uri` too (an attacker-chosen URL in the watchdog's run).

