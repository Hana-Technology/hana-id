### D1144. Usage report phase 3: browser-counted approvals now; pilot signatures by chain later on their own branch
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (Q1 A, Q2 A) · Branch: `feat/sodax-usage-approvals`
- **Decision.** D1132's item 3 is built now (Q1 A): the vault frame counts its own approval windows by chain and kind
  (`shown`, `approved`, `rejected`, `auto`) and reports them, signed by the session key, to `POST /v1/vault/activity`;
  the hot DB adds them to `app_activity_days` (migration 0057); the platform usage report carries them on each row as
  `approvals`, always marked `reportedByBrowser: true`. They are the browser's word: an estimate, never billed on and
  labelled so everywhere. The caps: per session 60 reports an hour (the vault sends at most 30), per app 2 000 reports
  an hour and 50 000 counted events a UTC day; a report is never retried. Item 10 (real-money pilot signatures, counts
  by chain, no amounts) is phase 4, built later on its own branch (Q2 A).
- **Why.** Sodax wants approvals by chain and kind beside the ledger's figures; only the vault knows what a window
  showed and what the person chose, so the counts can only come from the browser, which is why they are labelled and
  capped and never billed. Counting is a map update and the report a fire-and-forget send, so a window or a signature
  is never delayed. Phase 4 touches the mainnet demo's events and gets its own review.
- **Rejected.** Counting on the API side (it never sees a window or a refusal); writing the counts as usage-ledger
  events (they would wake Neon and sit beside billing data); a 30-an-hour per-session cap on the API (two tabs of one
  session would hit it); a report per approval (a request for every click); phases 3 and 4 on one branch.
- Address impact: **none**.

Amends: D1132
