### D363. An app deletion reaches the new stores: the wallet directory of a scope left without apps, the issuer's app rows
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09, after reading the review's note · Built: `apps/api/src/changes/retention.ts`
  `purgeDirectory`, `AdminRpc.purgeDirectory`; `scripts/lib/admin-retention.ts`; `apps/api/test/rpc-retention.test.ts`,
  `scripts/test/uid-erase.test.ts` · Source: spec "Retention" (`app_users`: app deleted + 30 days), D269, D310
- Decision:
  - **Ledger**: as the spec, `usage.purge_app_users` for each app `AdminRpc.deletedApps` lists (deleted 30 days ago or
    more), with a cursor so each month starts after the last app purged.
  - **Wallet directory**: users are per scope, not per app (0011), so an app's deletion purges them only when **the
    scope has no app left**: at least one app deleted 30 days ago or more and none live or deleted since
    (`AdminRpc.purgeDirectory`, in the monthly job). A scope with no app row at all is never purged (no time to count
    from). If a new app later uses the scope, its users reappear at their next login (no backfill).
  - **Issuer directory**: the `user_email_apps` rows of the deleted apps (30 days), by `admin retention:issuer` (D365).
    The identity's `user_emails` row **stays**: it is per identity across scopes, D269 sets no expiry for it (it is the
    record of an email user's `sub` should `K_sub` ever be lost), and an erasure request removes it (D361).
- Why: the safest reading of "an app deletion must also cover them": every per-app row goes with the app, as the
  ledger's do; per-identity and per-scope rows go only when nothing still uses them.
- To confirm: whether an identity's `user_emails` row with no app left should also expire (APP 11 argues for it; D269's
  `K_sub` reason against). Not built: it would change D269.
- Rejected: purging a scope's directory as soon as one of its apps is deleted (the other apps' users would vanish from
  the staff and partner views); keeping the directory of a dead scope for good.

