# Verified on 2026-12-18: `feat/solsui-mainnet-m6f-port`

- `docs/architecture.md`: the port's `sodaxData` on `solana_signTransaction` (one spelling, 8 KiB, the SDK field, the vault's refusal beside anything but a call to Sodax's asset manager on mainnet, the signer's refusal before the key) checked against `protocol.ts`, `client/solana.ts`, `vault/signing.ts` and core `solanaSodaxDataAllowed` (not merged, not deployed)
- `docs/security.md`: the new bullet on a Sodax deposit's details on the port checked against the same code and its tests, including the test that makes both Solana entries live and shows the vault still refuses the session's own deposit (not merged, not deployed)
- `docs/integration.md`: the `hana.solana.signTransaction` table row for `sodaxData` checked against `client/solana.ts` (not merged, not deployed)
