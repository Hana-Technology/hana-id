### D761. Where a third chain shows up in text: what was updated, what was left
- Date 2026-11-11 · Status: asked for by the user 2026-11-11 (NEAR support for the NEAR hackathon); details decided while building, confirmed by the user 2026-11-12
- Updated: the console's and admin's search hints and labels, Hana Home's address list, `docs/partner-start-here.md` (the opening line, the test networks), `docs/system-overview.md` (derivation, the NEAR halt row, export, shutdown, Q18, PRK), `docs/integration.md` (the portal's Users search, section 2's "Not yet NEAR").
- Left: Hana Home's "Move this wallet" still offers the Stellar and EVM keys only (adding NEAR there is a change to a security-reviewed flow, H8; the export window has it); the approval popup's chain names (`render-approval.ts`, the core build's); the identity token (D760); emails (none lists wallets); the console's getting-started text (names no chain).
- Note, 2026-11-12 (branch `feat/near-move-wallet`, to confirm): Passport Home's "Move this wallet" now offers the NEAR key (D779–D782).
- Address impact: none.

