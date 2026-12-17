# Verified on 2026-12-17: `feat/solana-mainnet-one-provider-demo`

- `docs/architecture.md`: Solana requests and the Solana test run's "By network" read against packages/env solana.ts (isSolanaMainnetDemoEnv, an optional mainnet rpcFallback), vault/solana.ts SolanaView's demoBuild option, core solana-preview source.ts oneProvider and the window's solanaWindowDemoBuild, and the probe's one --rpc mode (D1173; not merged, not deployed)
- `docs/security.md`: "Solana and Sui on mainnet" gains the staff demo's one-provider bullet (D1173's accepted risk, the 4200 for live apps, row 7.31) and drops Tatum as the planned Solana second, against the same code (not merged, not deployed)
- `docs/operations.md`: the Solana probe on mainnet's one-provider mode, the Tech Lead's PublicNode-only command with --vault-origin and its pass lines, against scripts/lib/solana-provider-probe.ts and solana-vault-probe.ts; the M2c/M2d "until --network" notes made current after merging M2c (not merged, not deployed)
- `docs/mainnet-readiness.md`: rows 7.24 and 7.31 updated for the demo's one-provider mode, built and off (not merged, not deployed)
- `envs/README.md`: solana.mainnet: rpcFallback optional in the staff demo only, the demo's example without Tatum, against packages/env solana.ts (not merged, not deployed)
