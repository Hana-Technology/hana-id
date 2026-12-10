### D446. Issuer counters per app and day (`email_daily`); five alert kinds counted and emailed from the issuer, at most once a day
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 (its provisional limits stay provisional, to tune on real traffic) (the numbers below) · Built on `feat/email-login-9`:
  `apps/email-issuer/src/daily.ts`, `handlers.ts`, `sendgrid.ts`, `webhook.ts`, `directory-rpc.ts` (`issuerStats`), migration 0004;
  `@hana-id/sendgrid` `customArgs`; `scripts/lib/admin-retention.ts`
- Decision: `email_daily (day, app_id, metric, count)` holds `sent`, `bounced`, `complained`, `refused:<limit>` and
  `alert:<event>[:code]`. `refused:*` stops counting at 1,000 per app, limit and day (the upsert writes nothing past it: an
  attacker can't burn D1 writes, D417). Bounces and complaints reach the right app by a SendGrid custom arg (`hana_app`,
  an app id, never an address). `DirectoryRpc.issuerStats` answers these and issuance per day/app/purpose (from
  `email_issuance`): counts only, so no staff audit row and no row budget. `retention:issuer` deletes `email_daily` past 24 months.
- Alerts: `send_budget_exhausted`, `email_budget`, `email_owner_pool`, `email_domain_cap`, `mailbox_guess_limit` are counted at
  every occurrence (the build plan's batch 9 list), and mailed to `SECURITY_ALIAS` from the issuer's own SendGrid at most once
  per kind, code and app a UTC day and at most 20 a day in all (limiter objects; no cron; `bypassSuppressions` as other alerts).
  Numbers provisional.
- Why: the issuer sees these at the moment they happen; the admin Worker's crons have no staff Access JWT to read the issuer
  with (D275) and no spare cron exists (5 of 5).
- Rejected: reading `DirectoryRpc` from a cron (a staff call without a person); an unbounded refusal counter.
- Amended 2026-11-09 (branch `fix/batch-9-review`, batch 9's security review L1, L2): **Alert mail:** at most once per kind, code, app
  and subject a UTC day (the subject is 12 characters of the mailbox's or domain's limiter key, never an address and never in a mail,
  log or metric name through this path), and at most 5 a day per kind instead of 20 in all, so tripping a limit on one's own mailbox
  or domain doesn't drop the alert for a real target and no kind starves another. Residual: five distinct subjects of one kind still
  use up that kind's day. **Bounded writes:** `alert:*` counters stop at 1,000 like `refused:*`. The webhook no longer writes one
  statement per event: Cloudflare's D1 limit is 50 queries per Worker invocation on the free plan (D417; `db.batch()` counts as one,
  https://developers.cloudflare.com/d1/platform/limits/, read 2026-11-09), so a 1000-event batch could fail after the 50th count and,
  with a complaint in it, answer 500 and be double-counted on retry. The suppressions, one count per (app, metric) and the dedupe keys
  are now one batch (migration 0005 `email_webhook_events`; SHA-256 of SendGrid's `sg_event_id`, which its docs give for deduplication,
  or of the event's fields without one), and a redelivery adds nothing. Written in that batch rather than through `countDaily`'s `n`,
  whose `waitUntil` write can't be atomic with the dedupe keys. A batch still counts one event per address, as before; keys are purged
  after 7 days by `retention:issuer` (SendGrid retries for up to 24 hours).

