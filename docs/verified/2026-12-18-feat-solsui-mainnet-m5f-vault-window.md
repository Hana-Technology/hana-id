# Verified on 2026-12-18: `feat/solsui-mainnet-m5f-vault-window`

- `docs/architecture.md`: Checked the vault's Sodax option (suiSodaxRules, suiSodaxOptions), the two-provider coin check returning the option to the signer, `sui_sodax_changed`, the window's demo-only decode and card, `hana:approve-takes` and the wide ownAddresses against packages/web/src/vault and packages/core/src/protocol.ts (not merged, not deployed).
- `docs/security.md`: Checked the demo-only rules, the refusals for a live app, a production build, an env without Sui mainnet's view or flag, a switched-off app, a provider down or disagreeing, an older window and an upgraded package against packages/web/test/vault/sui-sodax-vault.test.ts, approvals-takes.test.ts and packages/core/test/own-addresses-wide.test.ts.
- `docs/mainnet-demo-and-key-export-spec.md`: Checked the demo's Sui deposit path, its two approved refusal lines and the window's banner and card against the vault and window tests.
- `docs/mainnet-readiness.md`: Checked rows 7.25 and 7.26 against the vault's mainnet coin check for deposits and the demo-only wiring; both entries stay unsigned.
- `docs/program-review.md`: Checked that both Sui entries still wait on M5f in NETWORK_WAITS and that the vault and window part they wait on is built.
- `docs/operations.md`: Checked "When Sodax upgrades its Sui package" against the `sui_sodax_changed` refusal in packages/core/src/sui/token.ts.
