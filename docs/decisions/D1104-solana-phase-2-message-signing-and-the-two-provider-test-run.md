### D1104. Solana phase 2: message signing and the two-provider test run (Tech Lead answers)
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (relayed via the hana-id-decisions session: "all
  recommended" on the plan's nine questions) · Branch: `docs/solana-phase-2-decisions` · Continues D1095 (Solana and
  Sui) · Built: nothing yet; the build starts after Solana phase 1 merges
- **Decision.**
  1. **Scope.** Phase 2 is Solana message signing (`signMessage`) plus a second provider that test-runs the plain SOL
     send. Token sends (SPL `transferChecked`) are phase 3.
  2. **Unreadable messages are refused** before any window. On Solana a message's bytes are signed as they are, the
     same way as a transaction, so only display-safe text or a strictly parsed off-chain message (the
     `\xffsolana offchain` form, v0 or v1) is signed. A text is also refused if it contains the user's raw public
     key, if its first byte is below 0x20, if the strict transaction decoder accepts it, or if it starts with one of
     Journear Passport's own signing domains (the Solana key signs the wallet-record statement).
  3. **An off-chain message that other people must also sign is refused for now.**
  4. **A "sign in with Solana" message** shows the existing "{App} wants you to sign in to {site}" line, with the
     existing warning when the site isn't the app's. No new words.
  5. **The second provider is OnFinality's keyless devnet endpoint** (about one call a second, calls spaced), paired
     with the Solana Foundation's. It goes in only after a person's read-only probe (the phase's probe script) shows
     it answers `simulateTransaction` within its limit.
  6. **On sandbox-dev the second provider backs the test run only**: it does not gate signing. Two agreeing providers
     from two companies stay a must before any mainnet Solana (`mainnet-readiness.md` row 7.21), and that rule goes
     into the manifest check in this phase.
  7. **The test run on a SOL send is silent unless something is wrong** (more leaving than shown, or it would fail),
     as on EVM.
  8. **Listing Journear Passport in Solana wallet pickers** (Wallet Standard) comes later, with token sends.
  9. **The new wording is approved as written:**
     - Window details: "Solana message", "Kind", "Text", "Off-chain message", "App ID".
     - Refusals, sent to the app: "This Solana message is empty", "This Solana message is too long",
       "Journear signs only readable text on Solana", "Journear doesn't sign this: it could be a Solana transaction",
       "This message is in one of Journear Passport's own signing domains and is never signed", "Journear can't read
       this kind of Solana off-chain message", "Journear signs only Solana messages that your address alone signs".
     - Developer errors: "message must be bytes or text", "message must be 1 to 65535 bytes", "signMessage takes
       { message }".
- **Why.** Solana signs message bytes without a prefix, so readable text is the one safe thing to sign. A second
  provider that only backs the test run adds a check without letting its rate limit block sends on a test network.
  Token sends need the test run's reader first (to name who owns the receiving account), so they wait for phase 3.
- **Rejected.** Token sends in phase 2 (5 to 7 more days, and they wait on the reader anyway). Showing unreadable
  bytes with a warning, as on EVM: on Solana it is the one place that is unsafe. Signing our part of a multi-signer
  message. A free provider account behind our server (D417 would need a separate yes). Making the second provider gate
  signing on sandbox-dev now (sends would sometimes fail on a busy minute). Always showing the test run's rows.
  Wallet-picker listing in phase 2 (a picker brings every kind of request, and Journear signs two kinds on Solana).
- Address impact: **none**.
