### D172. Identity counts in their own tables, migration 0008
- Date 2026-10-30 · Status: in force on `feat/identity-token-1` (`apps/api/migrations/0008_identity_token.sql`) ·
  Source: build step 2; `docs/batch-c-build-plan.md` reserves 0006 and 0007
- Decision: migration 0008 creates `identity_issuance_hourly (hour, kid, count)` and `identity_usage (app_id, day,
  tokens)` (the spec's `usage.identity_tokens`), both kept 24 months by the hourly cron. It doesn't touch the legacy
  `usage` table (batch C's 0007 drops it) and holds no user data. The email claim's `apps.identity_email`,
  `identity_email_consents` and `identity_emails` count come with build step 5's migration.
- Why: 0008 applies the same before or after batch C's 0006/0007; an `ALTER TABLE usage` would fail on a fresh
  database once 0007 drops `usage`.

