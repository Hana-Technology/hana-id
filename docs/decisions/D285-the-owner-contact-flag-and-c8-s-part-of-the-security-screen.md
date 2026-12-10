### D285. The owner/contact flag and C8's part of the security screen
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/routes.ts` (`GET
  /api/orgs/:org` flags), `security.ts` · Source: spec §Hana admin console (screens)
- Decision: the org screen flags an org with **no security contacts** and lists **owners who aren't security
  contacts** (the onboarding default makes every owner a contact). `GET /api/security` in C8 shows the notice backlog,
  the unnotified security events, each feed cursor with its lag (the age of the oldest row not yet emailed), the
  watcher cursor and the last cron run; breaker state, nonce checks and rejection-rate alerts come with C12, the
  monitoring view with C14.

