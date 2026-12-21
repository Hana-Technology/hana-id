# Verified on 2026-12-21: `feat/s6-d3-route-reader`

- `docs/security.md`: the new bullet on the reader of a bridge from Sonic (the accepted reading, what it rests on, no caller, USDC only, what it leaves to piece D4) checked against `packages/core/src/sodax-sonic-bridge.ts`, `checkBridgeVaultCalls` in `sodax-deposit.ts`, `SODAX_SONIC_BRIDGE_READING` and `packages/core/test/sodax-sonic-bridge.test.ts` (not merged, not deployed)
- `docs/operations.md`: the upgrade watch's `affected:` paragraph (the Sonic-start bridge reading named for each of its records) checked against `readingsOn` in `scripts/lib/reviewed-programs-check.ts` and `scripts/test/reviewed-programs-check.test.ts` (not merged, not deployed)
- `docs/architecture.md`: "Sodax on Sonic itself: the data", the bridge-from-Sonic bullet checked against the reader, the split of `checkBridgeCalls`, the SDK-built fixture and its rebuild test in `packages/sodax` (not merged, not deployed)
- `docs/sodax-sdk-integration.md`: 13.5, the pinned-target rule now held by the reader, checked against `packages/core/src/sodax-sonic-bridge.ts` (not merged, not deployed)
