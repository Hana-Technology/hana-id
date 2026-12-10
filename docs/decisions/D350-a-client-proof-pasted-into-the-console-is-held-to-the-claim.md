### D350. A client proof pasted into the console is held to the claim allow-list; the PII warning names what stays public
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/batch-c-10`
  (`apps/console/src/auth-token.ts` `verifyClientProof`, `actions.ts` `buildOwnerAction`, `web/src/pages/Scope.tsx`) ·
  Source: spec "On-chain owner actions" step 3; D274, D277
- Decision: before an AddClient is built the console verifies the pasted proof (Google's JWKS, `iss`, `exp`, `aud` and
  `azp` the client being added, the client-proof nonce at the scope's `action_nonce`) and refuses any claim outside the
  claim allow-list (`invalid_client_proof`, the claim named), as the API's precheck will (D274). The spec's warning
  ("it carries the staffer's email and name and becomes public on chain") can no longer be true: a proof with an email
  or a name is refused. The warning says instead that the proof becomes public on NEAR with the Google account id
  (`sub`) of whoever signed in for that client, and suggests a team account; the owner must tick it
  (`piiWarningAccepted: true` is required by the server, not only the page).
- Why: checking first stops a doomed sign-in and a doomed owner action; the warning has to describe what actually
  becomes public.
- Rejected: keeping the spec's wording (it would describe a proof Hana refuses); no warning (the `sub` is still public).

