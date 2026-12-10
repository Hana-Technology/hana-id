### D274. Owner-action tokens and client proofs are held to the same claim allow-list
- Date 2026-11-04 · Status: decided while building D271 (Claude, under D271's "every route that relays a Google
  token"), confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `fix/sessions-allow-list` (`apps/api/src/owner-actions.ts` `piiRefusal`) · Amends the
  `/v1/owner-actions` note in `docs/api.md` ("Their other claims are not read … nothing refuses one that isn't")
- Decision: `/v1/owner-actions` refuses an `auth` owner token or an `AddClient` `client_proof` with a claim outside
  `TOKEN_CLAIM_ALLOW_LIST`: `400 token_has_pii` with `data: {claim}`, after the signature check and before the token
  is reserved or anything is relayed. The contract stays permissive (direct callers are unaffected).
- Why: both tokens are relayed to `hana-signer` as call arguments, so they are public on chain like login tokens; an
  owner's email or Workspace domain (`hd`) would otherwise be published. Nothing sends such tokens today (no console
  or CLI posts to `/v1/owner-actions` yet), and the batch C spec already plans openid-only step-up tokens for owner
  actions ("Email claims by scope": `openid` must carry no `email`), so no flow breaks.
- Rejected: leaving owner tokens unchecked (D271's guarantee would have a hole on the owner pool); a separate flag.


Amends: D237, D239
