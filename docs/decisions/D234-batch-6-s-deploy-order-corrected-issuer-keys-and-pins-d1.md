### D234. Batch 6's deploy order, corrected: issuer keys and pins, D1, pages then API, pool keys, v3, accept, issuer Worker, its keys; the email clients in batch 8
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); written as the user's steps (`docs/operations.md` "Email login on sandbox-dev
  (build plan batch 6)") · Source: build plan batch 6 "Deploy (sandbox-dev), in order"; D199 (client proofs)
- Decision (the full order, as `docs/operations.md` "Email login on sandbox-dev" runs it, amended after the batch 6
  reviews: 1 the issuer's keys and manifest block, 2 the watchdog pins, 3 the API's D1 (0006 if missing, 0009, 0010;
  C4's usage capture optional), 4 the pages then the API with the proof, 5 the session-pool keys switched without
  downtime, 6 contract v3, 7 `accept_unrecorded_wallets`, 8 the issuer Worker, 9 the email issuer and its two keys on
  chain; the email clients in batch 8):
  - The plan's `upgrade-contract propose|execute` doesn't exist: the upgrade is `deploy-contract sandbox-dev --upgrade`
    (with `--approve-with` the DAO's `propose_upgrade` passes in one command on sandbox-dev), then, once due, the same
    with `--skip-build` (`execute_upgrade`).
  - The API's D1 migration moves **before** the issuer's deploy: the issuer finds apps through `app_keys` (0006, which
    sandbox-dev hasn't applied yet, D233) and `login_methods` (0010). Both migrations only add, and the API deployed
    there today works on them (0006's batch B reads are tested; 0010 adds a defaulted column and a table). The
    issuer's Worker is deployed before its keys go on chain, so the watchdog's JWKS check finds it from the first
    active email key (the plan's order would leave a window of `email_jwks_unavailable` warnings).
  - `AddClient ("email", "email:<scope>")` for the test scopes moves to **batch 8**: its client proof is an email token
    the issuer mints only for a scope with an active app whose `login_methods` lists `email` (D199, tokens review L6),
    and no app enables email before batch 8. So batch 6 leaves the scopes without an email client: `GET /v1/app`
    lists email nowhere, and nothing reaches users. Batch 8's order: `login_methods` for the test apps, the client
    proof, `AddClient` through the scope's owners (timelocked by `change_delay_ms`), then the web.
  - The session-pool keys move to the new allowlist without downtime (amended after the deploy review, M1): new keys
    are generated and added beside the old ones (the old file moved aside), `RELAYER_KEYS` is switched, then the old
    keys are deleted; until the v3 upgrade the link methods exist nowhere and nothing calls them. `deploy-contract
    --upgrade` refuses while the env's API doesn't report `capabilities.createProof` (M2).
  - D137's proof of possession ships with the API and the pages before the upgrade: the sandbox test
    `v2_ignores_the_create_session_proof_that_v3_requires` (`contracts/integration-tests/tests/governance.rs`) runs the
    v2 wasm sandbox-dev runs (`V2_COMMIT`) with the proof, without it and with a wrong one (all three open the session:
    v2 ignores the field), then upgrades the same deployment to v3, where only the right proof opens one.
- Rejected: the plan's order with the issuer before the migration (every app lookup would fail until the migration);
  minting the client proofs by turning email on for the test apps in batch 6 (against "nothing ships half-wired").

