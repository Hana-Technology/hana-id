### D1194. SDK line for an unexplained 4001: Not signed. Try again.
- Date 2026-12-21 · Status: **decided by the Tech Lead (2026-12-21)** · Branch: `fix/sdk-unexplained-4001-line`
- **Decision.** The SDK's own `userMessage` for a `4001` with no known `data.reason` is exactly "Not signed. Try again.". That covers no reason at all, a reason the SDK doesn't know (it is dropped, so none), and the vault's `unmatched` (an Approve whose digest didn't match, sent without a reason). `rejected` keeps "You rejected this in Journear Passport, or closed it. Nothing was approved.". `window_closed` and `timed_out` had no sentence of their own, so they now get "Not signed. Try again." too. This replaces D1156's "`userMessage` is the same sentence for every reason". `code`, `message` and `data` don't change. The sample app uses the same words.
- **Why.** The old line said the person rejected or closed the window, which is wrong when they pressed Approve and the digest didn't match, or when the cause is unknown. "Not signed. Try again." is true in every unexplained case and short.
- **Rejected.** New wording for `window_closed` and `timed_out` (not asked for; no words invented). Keeping one sentence for every 4001 (wrong for an unmatched Approve).
- Address impact: **none**.

Amends: D1156
