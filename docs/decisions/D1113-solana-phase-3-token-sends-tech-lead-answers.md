### D1113. Solana phase 3: token sends (Tech Lead answers)
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (all ten questions of the Solana phase 3 plan
  answered A, relayed by the decisions session) · Branch: `docs/sui-p2-solana-p3-decisions` · Continues D1104 and the Solana test run (PR 466)
- **Decision.**
  1. Only a token send that also carries the "open the recipient's account if needed" step is signed, so the
     recipient is always in what is signed.
  2. Token-2022 tokens are refused for now (PYUSD among them).
  3. A token not on Journear's list is signed, shown as "units of an unlisted token", as on EVM.
  4. The devnet list is USDC and EURC, from Circle's pages.
  5. If Journear can't check a token send (a provider is down or busy), it isn't signed: a line and a "Check again"
     button.
  6. The second provider stays the free one for now (Approve waits about 4 s; another open page can block a send,
     never fake one). A provider behind Journear's own server is a must before mainnet.
  7. A check showing anything other than the exact send is red, and Approve stays off.
  8. No Solana wallet-picker listing in phase 3; decided after it ships.
  9. The SDK gets a helper that builds the send for the app (`tokenSend`).
  10. The wording is approved as drafted in the plan's "Every new string" section: the window's fee row, its
      small line, the two Approve-off lines, "Check again", the red and amber recipient lines and the details rows;
      the eleven `solana_token_*` / `solana_not_a_token_send` refusals; the two reworded phase 1 refusals
      ("Journear signs only a plain SOL or token send on Solana for now", and the same with ": this calls another
      program"); and the three SDK errors. The exact strings are in the build's PR and `docs/security.md`.
- **Why.** Each answer was the plan's recommendation: the recipient always in what is signed, refusing what isn't
  checked yet, and failing closed when the check can't run, because unlike a plain SOL send a token send can open
  an account and charge a setup fee the card can't show without the check.
- **Rejected.** Bare sends (+2 days, the recipient would come from the providers); allowing harmless Token-2022
  kinds now (+3 days); listed tokens only; USDC only; allowing Approve when the check can't run (the setup fee
  would be unknown); a keyed provider now (+3 to 4 days, needs a yes under D417); red with Approve allowed;
  wallet-picker listing in phase 3; no SDK helper.
- Address impact: **none**.
