### D494. The exit state: an hourly window of current and previous, a retired pending client, the audience-shape rule by name, and no v2 migration
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built: `contracts/hana-signer/src/exit.rs`, `registry.rs`
  `assert_client_shape`, `migrate.rs` · For D468, D474, D487 · Fills in the design's section 1
- Decision: (1) `exit_window` stores `{window_start_ms, current, previous}` (the hour before, read once per watchdog run, so
  a burst straddling an hour boundary shows) and `get_config` shows it rolled to now; an older window reads as zero.
  (2) `set_exit_clients` retires a client dropped while still pending as well as one in force: a pending entry reserved the
  client publicly, and a mistyped client can be replaced by a new one (design section 1 says "removed"; the marker
  `RETIRED_EXIT` matches `RETIRED_SHARED`). (3) The audience-shape rule is `SELF_ISSUABLE.contains(provider)` (the constant,
  not the on-chain `self_issued` mark), so it holds even before `mark_self_issued`. (4) `migrate` keeps only v3 → v4 (and
  v4 → v4): every env is confirmed v3 (`docs/operations.md`; sandbox-dev since 2026-11-03), so the v2 path and layout
  copy are dropped as the design proposed.
  (5, added by H6's security review, 2026-11-09) The API reads the exit list for the email route too: `homeAudienceRoute` admits
  the audience `hana-home` only while `("email", "hana-home")` is in force on the list (from the cached `get_config`, so a
  removal lingers up to 60 s on an isolate, as for Google), so an emergency removal (D483) stops email Home as well. An older
  contract, an empty list and a pending entry all read as absent and refuse: `get_config` can't tell "never listed" from
  "removed", and the playbook's emergency call is `{"clients":[]}`, so an empty list must not pass.
- Options: a single window counter (a straddling burst splits; the two-window read still needs a combined level to see a split
  burst, D493); retiring only in-force clients (a pending client would be claimable the moment it is dropped).


Amends: D474
