# Verified on 2026-12-22: `fix/preview-eth-transfer-logs`

- `docs/architecture.md`: the EVM preview's `discover.ts` row (the coin's own logs, `isCoinLog`) and its tests against the code, EIP-7708 and EIP-7773's activation table, and real answers of two Sepolia clients recorded that day (not merged, not deployed)
- `docs/security.md`: the EVM preview's "The coin's own logs are not a token's" and the gas caps' Sepolia sentence against `packages/core/src/evm-preview/discover.ts`, EIP-7708, EIP-8037, `eth_getCode` of the system address on the chains the preview and its probe run on, and 60 Sepolia blocks (not merged, not deployed)
