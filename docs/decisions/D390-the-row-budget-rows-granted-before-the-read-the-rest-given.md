### D390. The row budget: rows granted before the read, the rest given back; the alias emailed once per window
- Date 2026-11-05 · Status: decided while building, confirmed by the user 2026-11-09, after reading the review's note (the numbers are the user's, provisional) · Built:
  `apps/email-issuer/src/rate-limiter.ts` (`takeRows`, `returnRows`), `src/limits.ts` (`DIRECTORY_ROW_LIMITS`),
  console-core `DIRECTORY_ROWS_PER_HOUR` / `DIRECTORY_ROWS_PER_DAY`; `apps/admin/src/users.ts` (`budgetAlert`),
  `src/email/ledger-messages.ts` (`directoryBudget`) · Source: D275 as confirmed ("past that the call answers
  `rate_limited` and the security alias is emailed; reuse the admin Worker's alert path and its call budget rules")
- Decision:
  - One RateLimiter object per staff email (`<env>:staff-dir:<sha256 hex of the email>`: a limiter key never holds an address), two fixed windows (500 an hour, 2 000 a UTC
    day). Before a read, `takeRows` grants as many rows as the fullest window has left, up to the page asked for
    (a page past what is left is cut to it, `budgetCut` in the audit); after the read the rows not returned go back
    (`returnRows`), so an empty answer, a miss or a failed batch costs nothing. A view takes one row. A window with
    nothing left refuses: `rate_limited` with `budget: {window, limit, retryAfterMs}`, logged `directory_budget`, no
    audit row (nothing was read).
  - The admin Worker, on that answer, emails the security alias `directory_budget` (a Direct kind) through the same
    `sendToAll` and Resend sender as its other alerts, from a one-call `Budget` (D380's accounting), before answering
    `429` with `Retry-After`. The idempotency key is sha256 of `directory_budget:<env>:<staff>:<window>:<when it
    opens, in minutes>`, so the provider drops the repeats of one window (Resend: 24 h). The email names the staff
    address (Hana's own), the window and the times; never a term, sub or row. **Amended by D401 (2026-11-05):**
    SendGrid has no idempotency key; the same sha256 keys `sendToAll`'s per-isolate memo, so a hammering session gets
    one email per window per isolate (a few at worst, across isolates).
  - A detail page's own outbound calls (the issuer, the API, NEAR) come out of one `Budget` of 40, at most 30 RPCs
    (D380's numbers for one invocation): what doesn't fit is marked `not_read`.
- Why: counting what is returned (not what is asked) is what the budget bounds; a refusal-time email from the request
  is immediate, and the idempotency key keeps a hammering session to one email per window.
- Trade-off: a compromised admin Worker could skip the email (the issuer's `directory_budget` log line stays, and the
  reads stop either way).


Superseded by: `packages/console-core/src/directory.ts`, `apps/email-issuer/src/rate-limiter.ts`, `src/directory-alert.ts`, `src/directory-rpc.ts`, `apps/admin/src/users.ts`, `public/app.js`: At most 300 records in any 5 minutes (a sliding window, refused with when to try again, nobody emailed); the UTC day's count only alerts: past 2 000 the issuer emails the alias once that day from the staff member's limiter object (retried for about a day, a visible failure if it never goes) and reads go on, so a staff session reads up to 86 400 a day instead of 2 000; each staff member sees their own counts on Your account (D951, the Tech Lead 2026-12-02, for the testnet stage) (was: D275 and D390 (and D947's arithmetic): each staff member capped at 500 user records an hour and 2 000 a UTC day, a read past either refused and the security alias emailed `directory_budget`)
