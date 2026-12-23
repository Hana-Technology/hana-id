### D1241. Nothing looks like loading after sign-in, and actions work at once
- Date 2026-12-23 · Status: **decided by the Tech Lead 2026-12-23; in the sample app, the wallet kit demo and the partner guide** · Branch: `docs/post-0.10.2`
- **Decision.** Amends D1240. Once the sign-in window has closed, nothing on the page looks like loading, and that includes a spinner beside "Connected". Early addresses are dimmed instead, until they are confirmed. Buttons that need the wallet can be pressed at once: the press opens Journear's window ("Almost ready…", `prepareApproval()`) and the request follows by itself when the wallet is there. The other rules for early addresses stay: nothing to copy or select, never a deposit address.
- **Why.** The Tech Lead tried the wallet kit demo: "Connected" with a spinner reads as still loading, and a button that stays off until the spinner goes says the same.
- **Rejected.** A button that stays off with no spinner: the user can't tell why. Showing early addresses like confirmed ones: they aren't confirmed yet (D982).
- Address impact: **none**.
