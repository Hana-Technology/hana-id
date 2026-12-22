# Verified on 2026-12-22: `fix/preview-slotnum-nested`

- `docs/architecture.md`: the EVM preview's `source.ts`, `reader.ts` and `parse.ts`, `measure.ts` rows (the slot query, its gas and room, no run without a slot number on the base block) and its tests against the code (not merged, not deployed)
- `docs/operations.md`: when a chain gets the `slotNumbers` mark, and the provider probe's gas pool and slot number lines, against `scripts/lib/evm-preview-probe.ts` and that day's runs on Sepolia (PublicNode, EthPandaOps: every engine run passed; PublicNode refused the replays, the documented `-38026`) and Base Sepolia (`sepolia.base.org`, PublicNode: passed) (not merged, not deployed)
- `docs/security.md`: "Red pills, limited" on SLOTNUM and the room the reads need against the code, the anvil lane and the answers recorded on Sepolia; sandbox-dev's second Sepolia provider (`sepolia.drpc.org`) was not asked (not merged, not deployed)
