### D238. The console sink scope in deploy-contract: the quarantine, who removes, what counts as a sink
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`scripts/lib/deploy-plan.ts` `consoleSinkPlan`, `scripts/lib/
  deploy-run.ts`, `scripts/lib/contract.ts` `SCOPE_OWNER_CALLS`) · Source: spec "Address impact", D93 Q7
- Decision:
  - **The quarantine.** The spec's existing-env plan (`remove_client` from `global`, then `admin_register_scope` "in
    the seconds between") can't run back to back: `remove_client` quarantines the client for `change_delay_ms`, and
    `admin_register_scope` refuses a client removed from another scope until then (`Client was recently removed from
    another scope`). The run waits it out when it is at most 10 min (sandbox-dev: 60 s) and otherwise stops after the
    removals; a re-run inside the quarantine fails on chain and changes nothing. (Amended the same day: a longer
    quarantine is now refused before any removal, below.) During the gap the audiences open no
    session anywhere and the contract still refuses an `AddClient` of them; after it, a claim is timelocked and seen
    by the watcher.
  - **Who removes.** `remove_client` takes `OwnerAuth::Near`, so the sender must be an `Owner::Near` of `global`: the
    manifest's owner (a council proposal on a council env), or else the account that owned the contract when `global`
    was registered, if its key is in `~/.near-credentials`; otherwise a blocker. owner-tx sends `remove_client` like
    an owner call (`SCOPE_OWNER_CALLS`); `admin owner:call` still takes owner-only methods.
  - **What counts as the sink.** Found through `scope_for_client`. A scope whose every owner is an `Owner::Near` of a
    known Hana owner account (the manifest's `owner`, its council DAO, or one named with `--known-owner`, such as the
    owner before a council transfer), console audiences only and no shared login. An audience in any other scope,
    a sink with any other owner included, is a blocker (automated scan, after the first review).
  - **No unattended gap.** The plan refuses to remove anything from `global` (a blocker, before `remove_client` runs)
    unless the same run can register the sink right after: the wait it would make (the quarantine plus a 5 s clock margin, `sinkWaitMs`, the same helper the runner waits
    by) is at most 10 min and no council vote stands
    between the removal and the registration (on a council env, `--approve-with`). Elsewhere (staging, mainnet) the
    move is done by hand, back to back. An audience added to the manifest later gets a sink of its
    own (`admin_register_scope` can't add a client to an existing scope).
  - A console audience that is also one of `googleClientIds` is a blocker; `register-global` counts only
    `googleClientIds` toward its 10 clients.
- No user address changes (the path has no client id).

