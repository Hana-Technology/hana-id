### D365. The issuer's part of the job is an operator command, `admin <env> retention:issuer`
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09, after reading the review's note · Built: `scripts/lib/admin-retention.ts`, `scripts/admin.ts`;
  `scripts/test/uid-erase.test.ts` · Source: spec "Retention" (issuer `email_admin_audit`: "an issuer purge to add with
  C13"), D269, D275, D276 ("`DirectoryRpc` stays read-only")
- Decision: the admin Worker has **no binding to the issuer** (C8b isn't built, and D276 keeps `DirectoryRpc` read
  only), and the issuer can't get a cron (a sixth trigger). So the issuer's monthly part is the CLI, as the task's
  `scripts/lib/admin-users.ts` / `d1.ts` pattern: the apps deleted 30 days ago or more from the API's D1 (ids only),
  their `user_email_apps` rows deleted in the issuer's D1, and the issuer's **`email_admin_audit` rows older than 60
  months** (5 years, as the other audit logs: the spec's open point). Dry run by default; `--yes` deletes. The admin
  console's Retention screen names the command, and `docs/operations.md` "Retention" says to run it after each month's
  job.
- Why: no new key-holding-Worker code or binding in C13; the CLI path is already reviewed for the issuer's D1.
- To confirm / revisit with C8b: a narrow issuer entrypoint the admin job could call (`RetentionRpc.purge()`, computing
  its own cutoffs and reading the deleted apps from its `APP_DB` itself), so this step is automatic and shows on the
  screen.
- Rejected: an issuer D1 binding in the admin Worker (D275 (a): read-write on the whole database).

