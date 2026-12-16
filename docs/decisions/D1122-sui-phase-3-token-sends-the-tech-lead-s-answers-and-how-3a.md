### D1122. Sui phase 3: token sends, the Tech Lead's answers, and how 3a is built
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16 (questions 1 to 13, option A each); points 14 to 20 by the builder within them; in force for 3a (`feat/sui-token-core`), 3b and 3c to build** · Branch: `feat/sui-token-core`
- **Decision.** The Sui phase 3 plan's thirteen questions, each answered A:
  1. Sign only a token send that names its token in the signed bytes: Sui's own `0x2::pay::split_and_transfer<T>`
     (with `MergeCoins` before it when there are 2 or more coins). The library's default shape (a coin split and
     transferred, `coinWithBalance`) is refused, `sui_token_no_type`.
  2. A whole coin moved with no amount stated: refused, `sui_token_no_amount`.
  3. Tokens from the address balance (`FundsWithdrawal`): refused for now, `sui_token_address_balance`; the next thing
     to add.
  4. The fee from the user's SUI address balance with no gas coin named: signed, for token sends, when the expiration
     is `ValidDuring` or `Validity` naming testnet's chain.
  5. A token not on the list: signed, shown as "units of an unlisted token".
  6. The testnet list: USDC only, from Circle's page
     (`0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC`, 6 decimals); mainnet none.
  7. If the check can't run: don't sign; a line and "Check again" (phase 3b). So no check, no token send: the vault
     refuses every token send in a build without it (`sui_token_check_off`).
  8. The check shows something other than the exact send: red, Approve off (phase 3b).
  9. A recipient that is an object: red, Approve off (phase 3b's read); in the bytes, a recipient that is a coin or
     gas entry of the request, `T`'s package or below `0x10000` is refused now, `sui_token_bad_recipient`.
  10. Not listed in Sui wallet pickers in phase 3.
  11. An SDK helper that builds the send, and a six-line recipe (phase 3c).
  12. The word users read is "token".
  13. The plan's "Every new string" approved as written: the details row "Coins used", the refusals
      (`sui_token_no_type`, `sui_token_no_amount`, `sui_token_address_balance`, `sui_token_is_sui`,
      `sui_not_a_token_send`, `sui_token_too_many_coins`, `sui_token_bad_recipient`, `sui_token_send_to_self`,
      `sui_token_zero_amount`, `sui_token_check_off`, `sui_coin_unknown`), phase 1's three reworded to "a plain SUI or
      token send", and the SDK errors (3c).

  How 3a is built (`packages/core/src/sui/token.ts`; the builder's choices within the answers):
  14. One entry, `suiTransaction(tx, me)`, in the vault, the window and the signer: a transaction with any Move call,
      coin object input or `FundsWithdrawal` input goes to `suiTokenSend`, any other to phase 1's `suiPlainSend`. The
      decoded request is `sui_tx` with `send: 'sui'` and `transfer`, or `send: 'token'` and `tokenSend`, so phase 2's
      test run can't read a token send as a SUI send (as Solana, D1115 point 2).
  15. Phase 1's sender, sponsor, gas and network rules are one function, `suiGasRule`, run first for both shapes; an
      empty payment whose expiration names mainnet is `sui_other_network`, one that names no chain
      `sui_no_gas_payment`. An empty payment's `ValidDuring` or `Validity` must also name both epochs, min at most
      max, at most one apart (`SUI_EMPTY_PAYMENT_MAX_EPOCHS` = 1: this epoch and the next, the form the plan's 1.1
      shows `tx.build` making; the plan names no limit, so the review's fallback of two epochs is read as those two),
      else `sui_no_gas_payment` (review of PR 482).
  16. Order: phase 1's, then `sui_token_address_balance` (any `FundsWithdrawal`, or a coin input in the coin
      reservation form, which the window and the signer refuse too, not only the vault's lookup; review of PR 482; before `sui_token_no_type`, so the library's address-balance
      shape gets its own words), then the shape, `sui_token_is_sui`, the structure (`sui_not_a_token_send`),
      `sui_token_too_many_coins`, the inputs, `sui_token_bad_recipient`, `sui_token_send_to_self`,
      `sui_token_zero_amount`. A call to another function or package, even one named `split_and_transfer`, stays
      phase 1's `sui_move_call`; a coin listed twice, or also a gas coin, is `sui_not_a_token_send`.
  17. The decoder keeps Move calls' type arguments, canonical, and refuses a module, function or type name that isn't
      a Move identifier as malformed.
  18. The seam for 3b: `SubjectRules.suiTokenSends`, which no build sets (`vault.ts` `suiTokenRules`); the rule's own
      refusals come before `sui_token_check_off`.
  19. The vault's testnet check asks the token's coins in the same GraphQL query as the gas coins; a gas coin keeps
      `sui_gas_unknown`, a token coin is `sui_coin_unknown`. Its answer cap is now 32 KiB (64 objects).
  20. The list's `sui` table is keyed by network, then by the whole type as Sui prints it; the copy warning
      (`suiImitatedSymbol`) reads the type's module and struct name, each with `_` taken out and case folded, against
      the listed symbols' shapes (review of PR 482: `::USDC::Coin`, `USD_C`, `_USDC_`).
- **Why.** With the typed shape every fact the window shows is in the signed bytes, so no provider names the token;
  holding Approve on the check (7) keeps one rule for tokens on every chain and is the only net under a new reader.
  One entry keeps the three places from drifting; a discriminant makes a missed case a compile error. Gating in the
  vault means 3a alone can never get a token send signed.
- **Rejected.** B for each question (the plan's section 6: the library's shape with the token named by providers;
  whole coins with the amount from providers; address balances now; refusing the empty payment; listed tokens only;
  WAL from a `Move.lock`; a silent check; Approve on red; not looking at the recipient; picker listing now; the recipe
  only; "coin"). `sui_not_a_token_send` for another `split_and_transfer` (it calls another function, which
  `sui_move_call` says). The table's order with `sui_token_no_type` first (the address-balance shape would read
  "doesn't name its token").
- Address impact: **none** (no key or path rule changes).

Amends: D1112, D1108
