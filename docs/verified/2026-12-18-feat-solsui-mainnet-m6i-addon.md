# Verified on 2026-12-18: `feat/solsui-mainnet-m6i-addon`

- `docs/sodax-sdk-integration.md`: section 6's provider row, the refusal list and the new raw-mode deposit paragraph checked against `packages/sodax/src/solana-provider.ts` and `solana-sign.ts` (signAndSendSodaxDeposit, the kit path's developer words) and `packages/sodax/test/solana-sodax-deposit.test.ts` (not merged, not deployed)
- `docs/architecture.md`: the M6i lines under the Solana Sodax deposit reading checked against the same files and `packages/core/test/fixtures/capture-sodax-solana-sdk.mjs` (not merged, not deployed)
- `packages/sodax/README.md`: the Solana wallet list and provider bullets checked against the add-on's code and tests (not merged, not deployed)
- `packages/web/README.md`: the `sodaxData` option of `hana.solana.signTransaction` checked against `packages/web/src/client/solana.ts` (not merged, not deployed)
