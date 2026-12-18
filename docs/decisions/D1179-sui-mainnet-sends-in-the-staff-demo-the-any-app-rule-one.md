### D1179. Sui mainnet sends in the staff demo: the any-app rule, one network value, the test-send tie, the proof at signing
- Date 2026-12-18 · Status: **engineering choice while building M3e** (the M3 plan's sections 1.6 and 4, the Sui twin of D1177; the Tech Lead's D1170 answers and D1178's network-row wording; switch-on stays the Tech Lead's) · Branch: `feat/solsui-mainnet-m3e-vault-sui`
- **Decision.**
  1. **The port opens Sui `mainnet`** (`isSuiNetwork`, the approval context's guard and `mainnetOfRequest` together;
     `solsui-mainnet-pins.test.ts` gates 2 and 5 rewritten on purpose for Sui, the agreement test now covers both
     chains).
  2. **An any-app rule in `approvalSubject`** (`suiMainnetAllowed`), before the bytes are read, as Solana's: the build's
     `suiMainnet` rule and either a test app under the fresh staff switch or the early check's deferral. Else
     `mainnet_not_allowed` with `TEST_APP_NETWORK_RULE`'s words. Solana's rule does not open Sui.
  3. **The vault's rule** (`suiMainnetRules`) needs a demo build, the env's `sui.mainnet.demoSends` flag (added in
     M3d, read from here on) and the test-send check wired (`suiTestSendWired`, which asks the same `suiTestSend` the
     testnet path uses). No manifest sets the flag.
  4. **One network value**: `sign()` reads the subject's `suiNetwork` once; `checkSuiNetwork` (which runs the signing
     rule for that network, so a refusal refuses), the window and the signer all take it.
  5. **No ask again before signing on Sui**: a coin at its version and digest is a fixed fact, unlike a Solana
     blockhash's freshness. A mainnet view refused at start-up fails closed for a mainnet request too
     (`sui_mainnet_check_unavailable`).
  6. **A mainnet USDC send needs `suiMainnetPreview`** (the window's mainnet check), else `sui_token_check_off`.
  7. **The event's wallet proof is made at signing**, in the same `withChainKey` call; it shows address control and is
     not tied to the transaction.
  8. **Replay (PR 565's review):** on mainnet, a payment of a coin reservation alone (no owned coin object) must carry
     the empty payment's bound: `ValidDuring` naming mainnet, both epochs, at most one apart (else
     `sui_no_gas_payment`, the empty-payment path's reason). Sui accepts a non-empty payment without an expiration, so
     otherwise replay safety would rest on its digest deduplication across the reservation's epochs. Testnet unchanged.
  9. **The staff switch is confirmed again after Approve**, for every chain's demo request (EVM, Stellar, Solana, Sui):
     off by then, `mainnet_not_allowed`; unconfirmable, `mainnet_demo_unconfirmed`.
  10. **The window's network row** for a Sui mainnet send reads "Sui mainnet" (D1178; `SUI_MAINNET_LABEL`,
     `suiNetworkLabel`, for the plain and the token send); testnet's is unchanged.
- **Why.** The plan's narrowest change that makes a Sui mainnet send signable in the staff demo and nowhere else,
  mirroring Solana's exactly so one review covers both; each section 4 gate refuses alone (hand mutations in the PR).
  The D1175 "another wallet" line is not used on Sui: the signing rule refuses another sender (`sui_other_sender`)
  before the demo is asked, so that demo refusal is unreachable here (pinned by test).
- **Rejected.** Relying on Sui's digest deduplication for a reservation-only mainnet send; requiring `testApp`
  beside `mainnetDeferred` (the early check passes `testApp: false` on purpose to defer the staff switch to `sign()`;
  the invariant, set only for a test app in a demo build, is written at the type instead); a Sui ask again before signing (nothing in a Sui transaction goes stale between the popup and the key
  the way a blockhash does); reading the network from the request at each step; a stored Sui proof at login; changing
  the SDK's Sui token builder, which still writes testnet's expiry (the SDK takes only testnet until M4, and a mainnet
  request carrying testnet's chain is refused offline, `sui_other_network`).
- Address impact: **none**.
