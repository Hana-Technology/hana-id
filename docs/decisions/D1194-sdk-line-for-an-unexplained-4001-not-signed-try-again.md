### D1194. SDK line for an unexplained 4001: Not signed. Try again.
- Date 2026-12-21 · Status: **decided by the Tech Lead (2026-12-21)** · Branch: `fix/sdk-unexplained-4001-line`
- **Decision.** The SDK's own `userMessage` for a `4001` with no known `data.reason` is exactly "Not signed. Try again.". That covers no reason at all, a reason the SDK doesn't know (it is dropped, so none), the vault's `unmatched` (an Approve whose digest didn't match, sent without a reason), and the export window's `4001`s ("The export window was closed", "The export was not started": no reason). The three known reasons, `rejected`, `window_closed` and `timed_out`, keep "You rejected this in Journear Passport, or closed it. Nothing was approved.". `code`, `message` and `data` don't change. The sample app uses the same words.
- **Why.** The old line says the person rejected or closed the window, which is wrong when they pressed Approve and the digest didn't match, and unknown when no reason came. "Not signed. Try again." is true in every unexplained case and short. The Tech Lead approved it for the unexplained case only.
- **Rejected.** Changing the known reasons' line (not approved). New wording for `window_closed` or `timed_out` (no words invented). Keeping one sentence for every 4001 (wrong for an unmatched Approve).
- Address impact: **none**.

Amends: D1156
