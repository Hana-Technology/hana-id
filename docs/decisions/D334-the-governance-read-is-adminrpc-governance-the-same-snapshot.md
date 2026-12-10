### D334. The governance read is `AdminRpc.governance`, the same snapshot as `GET /v1/governance`; the portal's own chain and DAO reads are deferred
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09, after reading the review's note · Built: `apps/api/src/governance-status.ts`
  (`governanceSnapshot`), `apps/api/src/rpc/admin.ts` · Source: build plan C14 ("the governance state from `GET
  /v1/governance`"), governance-spec "Monitoring in the admin portal" (the admin Worker reads the chain itself)
- Decision:
  - The admin reads the snapshot over its `API` binding (`AdminRpc.governance`, staff only), not by fetching the
    public endpoint (a Worker-to-Worker fetch on one account's workers.dev isn't reliable, and the binding is already
    there). The isolate's 10 s cache serves the endpoint and the RPCs alike. A failed or unknown-shaped view is
    `near_unavailable`, nothing partial.
  - The three sources of `GET /api/monitoring` (the watchdog, the snapshot, the security events) are read in parallel
    and fail on their own.
  - Each pending key change shows the API's JWKS verdict beside the watchdog's sighting of the kid (its `seen_kids`),
    which stands in for the spec's "the admin Worker's own fetch beside the watchdog's verdict".
  - **Deferred, to confirm:** the spec has the admin Worker read the chain through its own RPC (independent of the
    API) and the council DAO's policy and open proposals. C14 does neither: the watchdog is the independent party in
    the same view, and the `governance:status` findings about the owner account, the DAO's policy and the delay
    floors still come from `admin <env> governance:status`.
- Why: the build plan names `GET /v1/governance` as the source; one normalised snapshot is less code to get wrong
  than a second parser of the same views.

