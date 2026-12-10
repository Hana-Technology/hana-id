### D253. Dev envs mint a scope's email client proof locally; production keeps the issuer's Access route
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Source: conversation (the internal email-login demo on sandbox-dev); D234,
  D248 (its open "the owner's `propose_change` command"); `docs/operations.md` "Email login demo on sandbox-dev (batch
  8a)" step 3
- Decision: `admin <env> scope:add-email-client --scope <id> [--yes]` adds `("email", "email:<id>")` to a scope in one
  command, without the issuer's `POST /v1/email/admin/client-proof` (behind Cloudflare Access, not configured on
  sandbox-dev and possibly unusable on a `workers.dev` host). It mints the client proof on the operator's machine
  with the issuer's own code (`apps/email-issuer/src/client-proof.ts`, which the staff route also uses: the same
  claims, nonce layout and JWS JSON) and the manifest's active key from `.secrets/<env>/email-issuer-signing-key.json`,
  checks it against a replica of the contract's checks with the manifest's key and with `get_issuer_keys("email")`,
  then signs `propose_change` (0.01 NEAR, 150 Tgas) and, once due (waited up to 10 min), `execute_change` with the
  scope's `Owner::Near` key from the keychain. A contract unit test (`tests/email/issuer_tokens.rs`) runs a proof
  from that code through the real `propose_change` and `execute_change`; the CLI's test checks it mints that same
  proof byte for byte.
- **`local*` and `sandbox*` only, never mainnet** (nor staging or any production network): the command refuses every
  other env name and any network or RPC that isn't testnet. In production the proof comes from the staff route
  (Access, the staff allowlist, the audit row, the "active app with email on" check), and the scope's owner sends the
  calls.
- Why it's acceptable on testnet: the operator already holds the same Worker-secret signing key (the only copy is in
  `.secrets/<env>/`, uploaded by `email-issuer put`), so the route adds no key control there; a proof binds one scope,
  one `action_nonce` and one client, lives 10 minutes, and goes through the scope's owner and the timelock like any
  other. What the local mint skips, the operator does by hand: the route's audit row (none is written) and its check
  that an active app of the scope has email on (step 2 of the checklist comes first). Mainnet's issuer key lives in
  AWS KMS with no exportable copy (D121), so the command could not mint there anyway.
- Rejected: configuring Access on sandbox-dev for one demo (Access on `workers.dev` is uncertain); an unauthenticated
  dev-only route on the issuer (a mint path that would ship to every env's code).

