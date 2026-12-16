### D1112. Sui phase 2: message signing and the two-provider test run (Tech Lead answers)
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (all ten questions of the Sui phase 2 plan answered
  A, relayed by the decisions session) · Branch: `docs/sui-p2-solana-p3-decisions` · Continues the Sui phase 1 decisions (PR 462)
- **Decision.**
  1. Phase 2 is `signPersonalMessage` and a two-provider test run on the plain SUI send; coin sends (`Coin<T>` other
     than SUI) are phase 3.
  2. A Sui message that isn't readable text is refused for now.
  3. Readable text on Sui follows the same rule as Solana after PR 464: combining marks are allowed, so
     Tamil, Hindi, Thai and Arabic text works, but more than 2 on one letter is refused; invisible and blank-looking
     characters stay refused.
  4. A Sui message starting with `hana-id` is refused, as on Stellar and Solana.
  5. A message starting "… wants you to sign in with your Sui account:" shows "{App} wants you to sign in to {site}",
     with the existing warning when the site isn't the app's.
  6. The window may send the address and the unsigned transaction to two Sui testnet providers: Mysten and Triton
     One, after a person's probe; Suiscan is the spare. The probe steps go to the Tech Lead once built.
  7. On sandbox-dev the second provider backs the test run only, not signing (as Solana, D1104). Two providers
     agreeing before anything is signed stays a must before mainnet.
  8. The test run on a plain SUI send is silent unless something is wrong, as on Solana and EVM.
  9. Listing in Sui wallet pickers waits for coin sends.
  10. The new wording is approved as written in the plan: the details title "Sui message"; the refusals
      `sui_message_empty` "This Sui message is empty", `sui_message_too_long` "This Sui message is too long",
      `sui_message_not_text` "Journear signs only readable text on Sui", and `sui_message_reserved` (Solana's
      existing text); the SDK error "signPersonalMessage takes { message }". Phase 3's drafts are not approved.
- **Why.** Each answer was the plan's recommendation: one text rule and one reserved prefix across chains, message
  signing first because partners ask for sign-in, and the test run proven before coin sends lean on it.
- **Rejected.** Coin sends in phase 2 (6 to 8 more days, and they wait on the test run anyway); showing unreadable
  messages raw; EVM's looser text rule; the second check before signing now (about 2 more days); showing the real
  fee (new wording); wallet-picker listing now.
- Address impact: **none**.
