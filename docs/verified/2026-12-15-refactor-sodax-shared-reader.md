# Verified on 2026-12-15: `refactor/sodax-shared-reader`

- `docs/architecture.md`: the mainnet demo's step 2 names the shared Sodax reader (`packages/core/src/sodax-deposit.ts`: `readSodaxEvmDeposit`, `readSodaxStellarDeposit`, `readSodaxDeposit`, `SODAX`) and its never-throwing result, checked against the code; the demo's behaviour unchanged (`mainnet-demo.test.ts` untouched and green, a differential test against the old logic over the SDK's own requests and every one-byte mutation) (not merged, not deployed)
- `docs/security.md`: the mainnet demo's threat table names `sodax-deposit.ts` where the Sodax deposit checks now live (hub calls, bridge, recipient, hub wallet, swap intent), checked against the code; no check changed (not merged, not deployed)
