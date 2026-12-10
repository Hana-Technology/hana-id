### D361. The erasure path: one script, `scripts/uid-erase.ts`, per scope, across the ledger and both directories
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `scripts/uid-erase.ts`,
  `scripts/lib/uid-erase.ts`, console-core `uidOfInternalId`; `scripts/test/uid-erase.test.ts` · Source: spec "CLI"
  (`uid:erase --scope --provider --sub`, the proposed `user:erase --provider --sub`), D269, D275, D276 (its open
  "whether `user:erase` lands here or with C13"), D310
- Decision:
  - The spec's `uid:erase` and D276's `user:erase` are **one command** (`corepack pnpm --filter @hana-id/scripts
    uid-erase <env> --scope --provider --sub|- --ticket [--remote] [--no-ledger] [--yes]`), so an erasure request can't
    clear one store and forget another. It lands in C13 (answers D276's open point).
  - **The unit is the account in one scope**, read from the chain (the source of truth): `get_identity` of the named
    identity, its root's `get_identity`, the root's `get_account` (members by key). A failed or malformed read stops it;
    the root is never guessed.
  - **The uids**: the root's (the account's internal id `hu_…`, D312, D346) and each known identity's own (a member's events from before
    it was linked carry its own uid), known = the named identity, the root and the members the wallet directory has a
    sub for; plus the uid of every wallet-directory user those identity keys point to (`uidOfInternalId`). USER_ID_KEY
    from `.secrets/<env>/user-id-key`, zeroed after use, never printed.
  - **The stores**: the ledger through `usage.erase_uid` as `usage_admin` (`.secrets/<env>/neon-usage-admin.url`); the
    wallet directory (the API's D1) through **a reviewed script, not AdminRpc**, with lib/d1.ts's private executor (D1's
    REST API as the operator, the statement never in a process argument, D316); the issuer's directory through the same
    CLI pattern as `user:*`. In the wallet directory: the users with their wallets and identities, and any identity row
    of the account's keys in the scope. In the issuer: the identities' `user_email_apps` rows of the scope, then each
    identity's `user_emails` row once it has no app row left in any scope.
  - **Dry run by default** (the plan with counts per store, the internal ids with the User ID and Support ID of each
    wallet-directory row, and the other scopes the
    account's identities are seen in: an erasure is per scope, run again for each). `--yes` erases, **re-counts** (any
    row left fails the command, nothing recorded; every step is idempotent, so it is simply run again) and records the
    erasure in `ops.erasures`: ticket, operator (`cli:<login>`), scope and counts, **never a uid, a sub or an address**.
    The ticket is required and may not hold `@` (it is stored). Testnet only, as every setup script.
- Why: the directories (D269, D310) postdate the spec's erasure, which covered the ledger only; an operator CLI keeps
  the destructive path out of the staff BFF and the admin Worker (which has no issuer binding, D365) and reuses the
  reviewed private D1 path.
- Rejected: `AdminRpc.eraseUser` for the wallet directory (a destructive staff RPC and a screen for a rare, ticketed
  act; the issuer would still need the CLI); erasing every scope at once (the uid is per scope, and a person may want
  one partner's data gone); erasing by the named identity alone (its account's rows sit under the root's uid).


Amends: D276
