### D856. The sponsorship calls prove the user's session: a new identityMessage payload with the body's hash and the wallet proof
- Date 2026-11-18 · Status: required before sponsorship is enabled anywhere (the API review's open item, D847 M2);
  the design decided while building, **confirmed by the user 2026-11-18**; the API's five additions from the review of
  PR 76 amended while building, to confirm · Built on `feat/evm-sponsor-vault`: `packages/core/src/sponsor-session.ts`
  (`evmSponsorRequestHash`, `evmSponsorRequestPayload`, `evmSponsorSessionMessage`, `isEvmSponsorSessionProof`,
  `checkEvmSponsorSessionProof`, root export), the vault's `withSessionProof`; tests `packages/core/test/sponsor-session.test.ts`;
  the API's part specified in `docs/api.md` "EVM gas sponsorship: the session proof of prepare and send", not built
  (the API is PR #71's branch).
- Decision: reuse what exists rather than a new proof type: the session key's Ed25519 signature over `identityMessage`
  (signer, app, session key, `issuedAtMs`, a 16-byte nonce; ±60 s; the `identity-proof:` single-use markers;
  `checkChainSession`), with a new payload `"evm-sponsor-request"` ‖ method ‖ parent origin ‖ chain ‖ account ‖ the
  body's hash ‖ the session's EVM wallet proof (the identity token's, made at login with PRK, so no extra key use), as
  `sessionProof` in the body. The body hash is over the body's own values in a fixed JSON array (no canonicalisation
  question: the API hashes what it parsed), so a proof is for one route, one body, one origin, one app.
- Why the wallet proof: the session signature alone says "this session asked"; the wallet proof (the account's own key
  over this session key and app) says the account is the session's, without a directory read, so the API can refuse
  any other address before any window or chain read. The directory rule (`requireKnownAccount`) adds that the
  account's directory user is the session's path's root.
- The API's check, with the independent review of PR 76's additions (docs/api.md has them): the method from the route
  path, never the body; act only on the parsed object that was hashed (duplicate JSON keys refused, never re-reading the
  raw body); `chainId` a safe positive integer before hashing; the single-use marker kept at least the whole ±60 s
  window either side; for send, the Execute and authorization signers recovered against the body's account and an
  authorization to anything but the pinned delegate refused, as before (the proof binds the session to the body, the
  signatures the account's key to the batch).
- Rejected: a header (`x-hana-session-proof`) with a hash of the raw body (a CORS change on every route, and the other
  proofs are in bodies); a separate signature per field; the EVM key signing each request (a key use per call).
- Address impact: none.
- Note 2026-11-19 (D885): not affected (no new route or proof).

