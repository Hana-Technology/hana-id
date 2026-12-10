### D417. sandbox-dev never goes past a free tier while it runs on the personal account
- Date 2026-11-06 · Status: **decided by the user** · Built: docs/operations.md "Admin Worker" (the rule, what could
  bill, the monthly check) · Extends D408 (Zero Trust only) to every service · Number note: D417 was taken with D416
  the highest on `origin/develop`
- Context: M4 runs on the user's personal Cloudflare account (D414), which has a card on file (Zero Trust, R2); the
  user: "never exceed the free plan limits (this is my personal account)".
- Decision: every service sandbox-dev uses on personal accounts (Cloudflare, SendGrid, Neon) stays within its free
  tier. No plan upgrade, paid or metered product or add-on, public bucket, `r2.dev` or extra bucket without asking the
  user first; R2 holds test files only; Billing ($0.00), R2 usage and Zero Trust seats are checked after setup and
  monthly, and anything above half a free limit is stopped and reported.
- Why: the user pays personally for anything past the free tiers; only R2 and Zero Trust can bill, the rest fails.
- Rejected: a low-limit virtual card alone (it stops payment, not usage: the account would still owe the charge).

