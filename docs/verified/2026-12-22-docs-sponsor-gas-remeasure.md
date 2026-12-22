# Verified on 2026-12-22: `docs/sponsor-gas-remeasure`

- `docs/operations.md`: the new gas rules check against `evm/op-fee.ts`, `intrinsicGas`, `receiptCost`, the settlement and the sample caps; its commands run read-only on Sepolia, Hoodi, Base Sepolia and Sonic testnet (docs only; sponsorship stays off; the probe's slot number line needs PR 705)
- `docs/go-live-after-freeze.md`: phase 4 now points to the gas rules check in operations.md
- `docs/roadmap.md`: the sponsorship row now names the gas rules check before switching on
