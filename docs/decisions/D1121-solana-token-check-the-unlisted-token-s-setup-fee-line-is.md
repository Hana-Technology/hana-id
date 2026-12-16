### D1121. Solana token check: the unlisted token's setup-fee line is approved as built
- Date 2026-12-16 · Status: **decided (the Tech Lead's answer of 2026-12-16: option A)** · Branch: `fix/message-marks-and-sui-other-address`
- **Decision.** The setup-fee row's small line for a token not on Journear's list reads "Opens the recipient’s token
  account", as PR 472 built it (D1116 point 7): `TOKEN_CHECK_TEXT.setupFeeSub('token')` in
  `packages/web/src/auth/preview/solana-token-check.ts`; a listed token names its symbol ("Opens the recipient’s USDC
  account"). Checked on `next` at 4e7eafb7: the string matches, the apostrophe the typographic ’ the window uses
  everywhere, and `solana-token-check.test.ts` pins it. Nothing changes.
- **Why.** It is short and plain, and it says what the fee is for without a mint address the user can't check.
- **Rejected.** Naming the unlisted mint's address in the line (long, unreadable, and the card already says the
  token is unlisted).
- Address impact: **none**.
