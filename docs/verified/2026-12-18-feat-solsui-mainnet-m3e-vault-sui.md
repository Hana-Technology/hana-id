# Verified on 2026-12-18: `feat/solsui-mainnet-m3e-vault-sui`

- `docs/security.md`: the new "Sui mainnet sends in the staff demo" section, the Sui mainnet view paragraph and the M2 gates line checked against M3e's port names, `approvalSubject`'s `suiMainnetAllowed`, `suiMainnetRules`, `suiTestSendWired`, the start-up refusal, `checkSuiNetwork` with the subject's network and the proof made at signing (not merged, not deployed)
- `docs/architecture.md`: the Sui mainnet view paragraph, the Sui send's network row, the valuation paragraph's closing lines and the demo event's step checked against `vault.ts`, `signing.ts`, `chain-network.ts` and `decode/summary.ts` as changed here (not merged, not deployed)
- `docs/mainnet-demo-and-key-export-spec.md`: the SOL and SUI paragraph and the valuation paragraph's Sui line checked against the port opening Sui mainnet under the demo's rule (not merged, not deployed)
- `docs/operations.md`: the migration 0061 section's line checked against the vault now sending a Sui event (not merged, not deployed)
- `docs/api.md`: the mainnet demo event's Solana and Sui sentence checked against the vault's Sui report (not merged, not deployed)
- `envs/README.md`: the `demoSends` note for `sui.mainnet` checked against `packages/env/src/sui.ts` and `vault.ts` `suiMainnetRules` (not merged, not deployed)
