### D235. The API's step-up check for member proposals: order, codes, and what it adds to the spec's six steps
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/changes/step-up.ts`, `changes/origins.ts`
  `changeOrigins`, `changes/settings.ts` `proposeSettingByMember`, `changes/lifecycle.ts` `noSessionWaiver`,
  `changes/drift.ts`, `scripts/lib/admin-sql.ts`) · Source: spec "API verification", "Waivers", "Lifecycle"
- Decision:
  - **Order.** Steps 1–3 (signature, console audience, `iat`) run before the plan read; then the plan read (a replayed
    `requestId` is `already_applied` before the token is touched; a moved version `version_conflict`) and every input
    and state check (origin rules, duplicates, the 20-origin cap, the policy, raw signing on a test app); then step 4
    (the nonce over the stored version), step 5 (owner, `get_scope` uncached) and step 6 (the reservation), last, so a
    refusal never uses the token up. A batch that then writes nothing (a race, a D1 error) gives the token back.
  - **Codes.** Steps 1–4 `forbidden`, 5 `not_owner`, 6 `token_used`; NEAR RPC or Google's JWKS unreachable
    `near_unavailable` (RpcCode has no other "upstream down, retry" code; the BFF answers 503).
  - **Added checks.** The token's `sub` must equal the member actor's (the console's callback already requires it;
    a mismatch is a console bug or compromise). `iat` must be present and at most 60 s ahead. A token carrying
    `email`, `email_verified` or `hd` is refused (the step-up asks for `scope=openid`), with the optional claims
    checked strictly (D201). The console audiences are read with a fresh `get_config`, not the 60 s cache, so an
    audience the owner just dropped stops counting at once. The reservation shares `owner-actions:tokens` with
    `/v1/owner-actions`: one token, one use, anywhere.
  - **`changeOrigins` writes one ledger row**, `origin.proposed`, with the adds (`changes`) and the removes
    (`removed`, each with `wasInForce`): `app_changes.request_id` is unique, so one request can't have two rows. Drift
    detection reads a baseline origin as ended by such a row as by `origin.removed`.
  - **The `no_session` waiver stays fail-closed for member proposals that remove origins.** A remove sent with an
    add deletes the row of an origin that was in force; with only the row checks, a baseline origin (or any row
    without a `guarded_changes` row) would vanish from the waiver's view in the same request. The waiver (API and
    CLI, still one rule) now also refuses when any ledger row of the scope's apps records an origin removed while in
    force (`origin.removed`, or the `removed` of an `origin.proposed`). `proposer_sub` is written only after this
    verification, never by another path.
  - Member proposals are not held back by the scope-assignment wait (staff-only per the spec); `changeOrigins` isn't
    counted by the breaker (nothing applies without an on-chain owner's token for exactly that change); the removes
    count in the 20-origin check. `request_country` stays NULL (the RPC context carries no country).
- Rejected: verifying the whole token after the plan read (a replay would then need a valid token to get
  `already_applied`); a distinct RpcCode for a wrong nonce (the spec's list has none; `forbidden` with the reason).

