### D448. The admin's Email issuer and Account links pages; the link-rate alert in the 15-minute cron
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 (the screens approved; its provisional limits stay provisional, to tune on real traffic) (5× median, floor 10, provisional, the spec's numbers plus a floor) ·
  Built on `feat/email-login-9`: `apps/admin/src/email-views.ts`, `link-alerts.ts`, `link-jumps.ts`, `near.ts`, `public/app.js`, gen
  vars `EMAIL_SIGNER_KIND`, `EMAIL_PINNED_KEYS`
- Decision: `GET /api/email/issuer` joins the issuer's counters, app names, the chain's signer policy and the watchdog's pins,
  and says the CloudTrail and KMS figures apply from batch 10. `GET /api/email/links` lists the link counts and flags an app
  whose links today are ≥ 5× its 7-day median and ≥ 10. The 15-minute cron reads `linkStats` once (one RPC of D380's budget, placed
  after the alerts and notices, skipped when two calls don't fit) and emails the alias a digest of newly jumped apps, once per
  app and UTC day (`ops.state`).
- Why: counts only, so no staff audit row (D396, D390 are for reads of a person). A floor of 10 keeps a 0 → 1 day from alerting.
- Rejected: a page-only alert (no one watching it at the moment it matters).

