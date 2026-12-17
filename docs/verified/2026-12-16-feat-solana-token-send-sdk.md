# Verified on 2026-12-16: `feat/solana-token-send-sdk`

- `docs/integration.md`: the Solana section's token-send part (the tokenSend row, its arguments, the three SDK errors verbatim, every refusal reason, the build-it-yourself shape and the example) checked against packages/web/src/client/solana.ts (HanaSolana.tokenSend), packages/core/src/solana/token-build.ts (buildSolanaTokenSend, SOLANA_TOKEN_SEND_ERRORS) and token.ts (solanaTokenSend, SOLANA_TOKEN_REFUSALS) (not merged, not deployed)
- `docs/architecture.md`: "Solana requests" gains the SDK builder paragraph, checked against the same files and their tests (byte-equal to @solana/web3.js's TransactionMessage over @solana/spl-token's two instructions; round trip through solanaTransaction) (not merged, not deployed)
- `packages/web/README.md`: the Signing block's Solana lines (address, tokenSend, signTransaction) and the paragraph under it checked against packages/web/src/client/solana.ts (not merged, not deployed)
