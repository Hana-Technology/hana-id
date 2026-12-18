### D1181. Solana and Sui mainnet in the approval window: the balance line from the pinned mainnet providers, and Approve held on a setup fee above the demo's count
- Date 2026-12-18 · Status: **built (M3g of the Solana/Sui mainnet plan); the Tech Lead kept the existing "more leaving" line for the setup-fee hold (2026-12-18)** · Branch: `feat/solsui-mainnet-m3g-window`
- **Decision.** 
  1. The demo banner's balance line reads Solana and Sui mainnet only from the build's pinned mainnet providers for the
     window (`solana.mainnet.preview`, `sui.mainnet.preview`). Each provider proves mainnet first (Solana's genesis
     hash, Sui's chain identifier) and every provider given must answer the same amounts; anything else is "Couldn’t
     read the balance." Solana's staff-demo one-provider build (D1173) reads its one provider alone, as the window's test
     run does. Sui always needs its two.
  2. Solana: SOL plus the user's USDC associated token account only (one `getMultipleAccounts`); that account counts only
     when it is a classic Token account of USDC's mint owned by the user, else unknown (never zero). Sui:
     `sui.rpc.v2.StateService/GetBalance` for SUI and for USDC, its `balance` field (address balance plus coins), the
     answer naming exactly the coin type asked (both providers recorded answering it, 2026-12-18, with the same bytes).
  3. On a Solana mainnet token send the window holds Approve when the setup fee both providers agree on is above
     `SOLANA_TOKEN_SETUP_MAX_LAMPORTS`, showing the existing red "more leaving" line under the setup-fee row (no new
     wording). Devnet keeps its rule (no demo value rests on the fee there).
  4. The SDK's Sui token builder stays testnet-only (as D1179 left it): its fee-from-balance bytes name testnet and are
     refused on mainnet (`sui_other_network`); with gas coins they pass. Pinned by test.
- **Why.** The banner's value and the vault's cap count the setup fee at that amount, so a higher real fee would make both short; the balance is a warning only, but one provider's word (or a provider on another network) should not be shown as a number when the build has two.
- **Rejected.** A fallback read (the second provider only when the first fails): it lets one provider's word stand. Counting every USDC token account the user owns (`getTokenAccountsByOwner`): another call on rate-limited keyless providers for an edge case the demo doesn't make. A new red line for the over-max fee: kept the approved "more leaving" line. A dedicated line ("The setup fee is higher than expected.") was offered; the Tech Lead chose to keep "more leaving", which needs no new wording.
- Address impact: **none**.
