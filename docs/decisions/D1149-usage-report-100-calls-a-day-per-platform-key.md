### D1149. Usage report: 100 calls a day per platform key
- Date 2026-12-17 · Status: **accepted by the Tech Lead 2026-12-17** (option A, through the decisions session) · Branch: `feat/sodax-usage-approvals` · Amends D1144
- **Decision.** The platform usage report (`GET /v1/platform/usage`, `GET /v1/platform/apps/:appId/usage`) allows 10
  calls a minute and **100 a UTC day per platform key**, on top of the key's ordinary windows (console-core
  `PLATFORM_USAGE_LIMITS.perKeyPerDay`). Partners, Sodax included, see this limit: past it, `429` with
  `platform:key:report:day`.
- **Why.** It stays inside D417's free D1 reads. With the browser-counted approvals (D1144) a full page costs up to
  about 6 900 rows read, so one key's worst day is about 0.7 M rows read at 100 calls, against about 2 M at 300 (D1's
  free tier is 5 M a day; D417 stops anything past half). An hourly walk of four pages still fits.
- **Rejected.** 300 a day (the limit before): about 2 M rows read a day at worst from one key, too much of the free
  tier for a single partner.
- Address impact: **none**.
