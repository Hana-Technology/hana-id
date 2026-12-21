# Verified on 2026-12-21: `feat/sonic-s1-network`

- `docs/architecture.md`: test-app rules and the consent screen's explorer links checked against `packages/core/src/networks.ts` (14601 on `TEST_EVM_CHAINS`, 146 only in `KNOWN_EVM_MAINNETS`, 57054 still listed) and `verified-contracts.ts` `EVM_EXPLORERS` (14601 to `testnet.sonicscan.org` under `SONIC_TESTNET_EXPLORER_NAME`, 57054 without a link); not merged, not deployed
- `docs/integration.md`: section 12's test-chain list and the new Sonic testnet paragraph checked against `TEST_EVM_CHAINS`, `EVM_EXPLORERS`, the SDK's gas fill (`packages/web/src/client/evm-tx.ts`, `eth_estimateGas` unpadded) and the Sonic plan's network facts read 2026-12-21 (RPCs, faucet, 10% unused-gas charge seen on testnet); not merged, not deployed
- `docs/sodax-sdk-integration.md`: section 6's Sonic testnet note checked against `TEST_EVM_CHAINS`, `EVM_EXPLORERS` and the plan's finding that none of Sodax's hub contracts are on 14601; not merged, not deployed
