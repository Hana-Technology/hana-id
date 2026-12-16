# Verified on 2026-12-17: `feat/sodax-solana-wallet`

- `docs/architecture.md`: the components row for `@hana-id/sodax` and a status row for `registerSodaxSolanaWallet`, checked against `packages/sodax/src/{solana,solana-sign,solana-wallet,wallet-standard}.ts` and `test/{solana-wallet,solana-wallet.dom,wallet-standard,entries}.test.ts` (sodax suite and typecheck pass; `pnpm run pack:check` passes) (not merged, not deployed)
- `docs/integration.md`: section 11's new "The Solana wallet list" item and the "Solana and Sui (coming)" item, checked against the same files and the wallet adapter test (not merged, not deployed)
- `docs/sodax-sdk-integration.md`: section 6's "Solana and Sui in the add-on" paragraph (part 1) and the Solana row of the kit table, checked against the same files and D1133 (not merged, not deployed)
- `packages/sodax/README.md`: the "Solana and Sui (coming)" section and its new "Solana wallet list" part, checked against `src/solana.ts`, `src/solana-wallet.ts` and the tests (not merged, not deployed)
- `docs/security.md`: the new "Sodax add-on's Solana wallet-list entry" section (the page-wide signing surface, the unregister boundary, requests in flight, the register helper), checked against `packages/sodax/src/{solana-wallet,solana-sign,wallet-standard}.ts` and `test/{solana-wallet,solana-wallet.dom,wallet-standard}.test.ts` (not merged, not deployed)
