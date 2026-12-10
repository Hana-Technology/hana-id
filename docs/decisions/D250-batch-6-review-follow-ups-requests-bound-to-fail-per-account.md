### D250. Batch 6 review follow-ups: requests bound to fail, per-account link limits, gas per signature, stale email keys
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/session-standing.ts`, `panic-cache.ts`, `links.ts`,
  `gas.ts`, `email-token.ts`, `login-token.ts`, `validate.ts`; migrations-usage `0005_link_events.sql`) · Source: the
  login/links review of batch 6 (M1, M2, L1–L3, L5, L6) and the deploy review (H1)
- Decision:
  - **Pending members before relaying** (M1): `/v1/sessions` and `/v1/login` read the session identity's
    `get_identity` beside the other chain reads, only once links can exist (`get_config().links_open`, cached; no read on
    v2 or before `accept_unrecorded_wallets`), and refuse a pending member with `409 link_pending`. Fails open (the
    contract decides) when the view can't be read.
  - **Deterministic panics remembered** (M1): after `link_pending` or `identity_linked` from the chain, the exact
    request (sha256 of the method and its arguments) is answered from the isolate for 60 s.
  - **One relay per link request** (M1): `/v1/link*` reserve sha256 of their tokens in a `RateLimiter` object
    (`link-tokens`) before relaying, across isolates; a duplicate is `409 link_in_flight`. The claim is released when the
    relay certainly didn't execute, else kept for the tokens' 10 minutes.
  - **Per-account limits** (M2): per account root (`link-root:<scope>:<root ik>`), adds 3 a minute and 20 a day,
    removals 10 a minute and 100 a day, refused above; the app-wide add caps stay refusals, the app-wide removal windows
    only log `link_changes_high` (a cancel never waits on other users' traffic).
  - **Gas per signature** (L1): every token signature beyond a method's default adds 70 Tgas (≈ 67 per 4096-bit
    verification, D155), capped at 300, as `register_scope` scales by proofs; an env override stays the whole budget.
    A 2-of-2 email token, or one signed twice during a rotation, then still has the gas it needs.
  - **Stale email keys** (L2): a kid no current signer lists is `503 issuer_key_pending` only while a pending change
    adds it (`get_key_changes`, cached 10 s); otherwise (removed, a dropped signer's, a token only an overlap's previous
    policy accepts) `401 token_stale`: waiting won't help, a fresh token may.
  - **`/v1/sessions` takes exactly its fields** (L3): anything else, `linkJwt` included, is `400 bad_request`.
  - **Exports and the uid on the derived path** (L5): a member's login is limited (3 exports an hour) and counted (the
    usage uid) on its account root's path, read with the standing above.
  - **Removals take email tokens whatever `login_methods` say** (L6): `/v1/link/cancel` and `/unlink` must keep working
    after a partner turns email off; `/v1/link` still needs email on.
  - **Link relays are usage events** (H1): endpoints `link`, `link_cancel`, `link_unlink` (`@hana-id/console-core`
    `USAGE_ENDPOINTS`; migrations-usage 0005 widens the events table's CHECK and `record_event`), so their relayed gas
    reaches the ledger like a login's. No uid on them.
- Rejected: a cross-isolate negative cache (a hot-path Durable Object call for a rare case); refusing removals on the
  app-wide caps.

