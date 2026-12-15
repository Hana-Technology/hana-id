### D1070. sandbox-dev switches on the three built approval-window changes
- Date 2026-12-15 · Status: **decided by the Tech Lead 2026-12-15** (asked in chat) · Branch:
  `feat/approvals-on-sandbox-dev`
- **Decision.** On sandbox-dev only, the manifest's `approvalWindow` block turns on all three built switches, which
  were off in every env: `rejectMainOnRed` ("Reject" is the main button on a window with a red line, D1049),
  `simplerConsent` (the shorter automatic-approvals window with "More details", D1058) and `queueLine` (the line for
  queued requests, D1056). They take effect at sandbox-dev's next page deploy; only the auth pages change. Every other
  env keeps them off; the tests now allow them in sandbox-dev's checked-in manifest and in no other.
- **Why.** The three are built, reviewed and tested, and the Tech Lead wants them tried on the testnet env partners
  use. For `rejectMainOnRed` this comes before piece 6 (Journear reviewing each pilot partner's programs and tokens):
  until then more windows are red, so "Reject" leads on more of them; on a testnet env that is accepted.
- **Rejected.** Waiting for piece 6 before turning on `rejectMainOnRed` (D1049's answer 3; the Tech Lead chose not
  to wait on sandbox-dev). Turning on only some of the three (each is independent, but all three were asked for).
  Turning them on in any other env (none exists yet; a new env decides for itself).
- Address impact: **none** (the auth pages' build only; nothing derived changes).

Amends: D1049, D1056, D1058
