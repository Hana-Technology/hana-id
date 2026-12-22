# Verified on 2026-12-22: `fix/preview-slotnum-probe`

- `docs/architecture.md`: the EVM preview's `parse.ts`, `measure.ts` row (the simulated block's slot number), `source.ts` taking it from either provider, and its tests against the code (not merged, not deployed)
- `docs/operations.md`: the provider probe's 1 wei send and slot number check against `scripts/lib/evm-preview-probe.ts` and that day's runs on Sepolia (PublicNode, EthPandaOps) and Base Sepolia (`sepolia.base.org`, PublicNode), which passed (not merged, not deployed)
- `docs/security.md`: "Red pills, limited" on SLOTNUM and the sentence on what the probe sends against the code, EIP-7843, go-ethereum's `simulate.go`, and the failed-call texts of the public endpoints of Base Sepolia, OP Sepolia, Arbitrum Sepolia and Sonic testnet, and 401 Sepolia blocks (34 of them after a missed slot; time moved 12 s for each slot in all) (not merged, not deployed)
