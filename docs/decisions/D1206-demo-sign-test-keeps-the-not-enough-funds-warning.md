### D1206. Demo sign test keeps the not-enough-funds warning
- Date 2026-12-21 · Status: **decided** (the Tech Lead, 2026-12-21) · Branch: `docs/decisions-smoke-sonic-demo`
- **Decision.** The demo's "Sign a test transaction" (EVM, sign only, not broadcast) keeps the preview's amber "This would fail if sent now. Your account doesn't have enough ETH…" line for wallets with no test ETH. Nothing changes: Approve still signs (checked in Chrome on sandbox-dev, 2026-12-21).
- **Why.** The line is true: a signed transaction can be broadcast later by the app, so the funds check applies to sign-only requests as much as to sends, and partners' users see the same.
- **Rejected.** A line under the demo button explaining the warning (more text, for a case the warning already explains); hiding the funds line for sign-only requests (an app can broadcast what was signed).
- Address impact: **none**.
