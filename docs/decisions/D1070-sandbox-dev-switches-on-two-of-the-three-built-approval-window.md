### D1070. sandbox-dev switches on two of the three built approval-window changes; "Reject" first waits for piece 6
- Date 2026-12-15 · Status: **decided by the Tech Lead 2026-12-15** (asked in chat; first all three, then, on PR
  412, "option 1": two of them) · Branch: `feat/approvals-on-sandbox-dev`
- **Decision.** On sandbox-dev only, the manifest's `approvalWindow` block turns on `simplerConsent` (the shorter
  automatic-approvals window with "More details", D1058) and `queueLine` (the line for queued requests, D1056). They
  take effect at sandbox-dev's next page deploy; only the auth pages change. `rejectMainOnRed` ("Reject" as the main
  button on a window with a red line, D1049) stays off in every env, sandbox-dev included, until piece 6, as D1049
  decided. Every other env keeps all three off; the tests allow `simplerConsent` and `queueLine` in sandbox-dev's
  checked-in manifest and in no other, and `rejectMainOnRed` in none.
- **Why.** The two are built, reviewed and tested, and the Tech Lead wants them tried on the testnet env partners use.
  "Reject" first waits because the red box is still on most real actions until piece 6 (Journear reviewing each pilot
  partner's programs and tokens): with it on now, "Approve anyway" would be the usual way through, which teaches
  people to pass the warning.
- **Rejected.** All three now, "Reject" first before piece 6 (the first version of this decision: see Why). Turning
  them on in any other env (none exists yet; a new env decides for itself).
- Address impact: **none** (the auth pages' build only; nothing derived changes).

Amends: D1056, D1058
