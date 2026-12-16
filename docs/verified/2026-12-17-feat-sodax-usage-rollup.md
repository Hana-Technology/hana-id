# Verified on 2026-12-17: `feat/sodax-usage-rollup`

- `docs/architecture.md`: the data stores' `app_usage_days` and `usage_rollup_state` row and the usage ledger's hourly roll-up and the writer's report functions, against migration 0054, `apps/api/src/usage/rollup.ts` and migrations-usage 0014 (not merged, not deployed)
- `docs/operations.md`: the new "Per-app usage roll-up" section (migration order, deploy by the Tech Lead, the job, backfill `admin <env> usage:rollup`, log lines, retention), the Sui section's required migration and the monthly retention job's `purgeUsageDays` step, against the code and tests of this branch (not merged, not deployed)
- `docs/security.md`: the new "The per-app usage roll-up" section (what is counted, who it reaches, triggers, erasure), against `usage.platform_report`'s columns, migration 0054's triggers and `uid-erase.test.ts` (not merged, not deployed)
- `docs/api.md`: D1 schema rows `app_usage_days` and `usage_rollup_state`, `security_events`' `usage_rollup_stale` kind, `AdminRpc.purgeUsageDays`, the hourly cron's roll-up, its log lines and `usage.platform_report` in the ledger functions, against the code of this branch (not merged, not deployed)
- `docs/playbooks.md`: regenerated with the new `usage-rollup-stale` playbook (packages/playbooks `incidents.ts`) (not merged, not deployed)
