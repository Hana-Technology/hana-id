### D1129. The Sodax integration list: pilot on the staff demo, npm and switch-on wait, branding not final
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session) · Branch: `docs/sodax-first-customer`
- **Decision.** On the open Sodax integration list (D1126):
  1. Real swaps before mainnet: a short list of Sodax partners pilots on the staff real-money demo (the $9.99 cap).
  2. npm publishing stays deferred. The Tech Lead names the registry account when it is time.
  3. Sodax's organisation and shared scope are not created on sandbox-dev yet, and no limit is raised.
  4. Branding is not final: the windows stay as they are, the Google consent screen is not renamed, and Sodax's name
     is not added. Branding is not raised again until it is final.
  5. (Solana and Sui in Sodax's wallet lists: answer to follow.)
  6. The Stellar change stays on our fork for now; it is sent upstream later.
  7. A per-partner-app usage report is designed now (design only, nothing built).
  The three items with no blocker go ahead: the re-test against Sodax SDK 2.4.0, the draft review notes for piece C's
  four entries (unsigned), and piece F (D1127).
- **Why.** The pilot proves the integration with real funds under a small cap before any live launch; publishing,
  switch-on and branding are left until the commercial and naming questions settle.
- **Rejected.** Moving the live launch forward; publishing to npm now; creating Sodax's organisation now; renaming the
  consent screen or showing Sodax's name now; sending the Stellar change upstream now.
- Address impact: **none**.

Amends: D1126
