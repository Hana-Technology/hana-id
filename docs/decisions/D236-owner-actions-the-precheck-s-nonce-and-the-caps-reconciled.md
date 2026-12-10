### D236. Owner actions: the precheck's nonce, and the caps reconciled with D100
- Date 2026-11-02 · Status: the per-owner proposal windows (2 a minute, 4 a day) **confirmed by the user (2026-11-04:
  "yes" to keeping them shared)**: counted per owner identity across all of its scopes (`ownerLimiterKey` has no scope
  in it), as built; the rest confirmed by the user 2026-11-09, after reading the review's note; built (`apps/api/src/owner-actions.ts`, `handlers.ts` `ownerActionWindows`,
  `ownerCapEvent`, `owner-pool.ts`, `@hana-id/console-core` `owner-actions.ts`) · Source: spec "On-chain owner
  actions" (Limits, Allowance alert), D93 Q23, D100
- Decision:
  - **Nonce.** The precheck reads the scope with an uncached `get_scope`, then, after the owner check and before the
    method's checks, recomputes `owner_action_nonce` from the body at the scope's `action_nonce` (`409
    owner_nonce_mismatch`) and, for AddClient, the client-proof nonce (`400 invalid_client_proof`). A view without a
    readable `action_nonce` fails closed (`502 near_unavailable`). This closes D100's "rejected for now" item: a wrong
    nonce no longer costs gas or the owner's windows. Applies to `/v1/owner-actions` too.
  - **Caps.** The spec's numbers (D93 Q23: 20 per scope per UTC day; a safety budget of 10/min and 100/day globally,
    10 per scope per day) and D100's (decided later the same day, after the security sweep) are combined so that
    neither is weakened where it protects something:
    - `propose_change`: per scope 10/min (D100) and **20 a UTC day** (the spec, replacing D100's 50), global 20/min,
      200/day (both), and per owner **2/min, 4/day** (one window per owner identity, shared by every scope that owner
      holds; confirmed 2026-11-04): the scope's windows divided by the contract's `MAX_OWNERS` (5),
      so the per-scope windows are at least `MAX_OWNERS` × the per-owner ones, as for the safety budget. With D100's
      5/min, 30/day per owner under a 20/day scope cap, one owner (a compromised or careless one) could use up the
      scope's day and block its co-owners' proposals. The alternative, the scope at 5 × 30 = 150/day, was rejected: it
      gives up the spec's 20/day and lets one scope take most of the shared 200/day ceiling. Four proposals a day per
      owner is ample for timelocked changes (at most `MAX_PENDING` = 10 pending per scope); more goes through Hana's
      staff relay (`owner:relay`). Within a scope only all five owners together can fill its proposals;
    - the **safety budget** is the spec's set of methods, `cancel_change`, `remove_client` and `disable_shared_login`
      (D100 had only `cancel_change` there), on D100's cancel windows: 5/min, 20/day per owner, 25/min, 100/day per
      scope, 100/min, 1000/day globally. Not the spec's 10 per scope per day: one compromised owner of a scope could
      then propose and cancel its own changes to use the scope's whole safety budget and block the honest owners'
      cancels for the day, the starvation D100 closed. Not the spec's 100/day global: an attacker fully owning about
      ten scopes could fill it and block every other scope's cancels. Each safety action is also bounded by the
      scope's state (a pending change, a client, shared login on);
    - `execute_change` keeps its own windows (D100), outside the per-scope owner cap.
  - **`owner_cap` events**: one per (window, limit, window start), a deterministic id, deduplicated per isolate too;
    detail `{method, window, limit, max, windowStart}`, the scope and its org (from `scopes`), never the owner's
    identity.
  - **Allowance alert**: one `view_access_key_list` of the relayer account per hourly run (the spec says
    `view_access_key` per key: same data, one read); a key under 25% of 0.5 NEAR (deploy-contract's default
    `--owner-relayer-allowance`, `OWNER_POOL_ALLOWANCE_YOCTO`; a test keeps them equal; the Worker var of the same
    name overrides) or missing from the account writes `owner_allowance_low`, once per key and UTC day.
- To confirm: whether the user wants the spec's lower safety numbers anyway (a smaller spend bound, at the cost
  above).


Amends: D100
