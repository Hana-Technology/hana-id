### D1128. Stuck popup in Safari left as is; Sui token sends that would fail keep Approve on
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session) · Branch: `docs/sodax-first-customer`
- **Decision.** (1) The stuck-popup fix (D1118) stays as built in Safari: one automatic reload, then "Couldn't load."
  and "Try again". The Tech Lead checks once in real Safari, after the fix is on sandbox-dev, that "Try again"
  recovers. (2) A Sui token send whose check says "would fail" shows the line and keeps Approve on, as plan 3.3 and
  D1122 approved, and as Solana does (PR 486's review question).
- **Why.** In a review test with real dropped connections "Try again" recovered Safari every time; the other options
  slow every browser or loosen "reload once". On "would fail", the card still shows the exact amounts, and one rule
  for both chains is simpler.
- **Rejected.** Dropping the pages' preload hints, or a second automatic reload (Safari); holding Approve on "would
  fail" for Sui token sends only.
- Address impact: **none**.

Amends: D1118
