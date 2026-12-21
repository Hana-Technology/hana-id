# Verified on 2026-12-21: `feat/s6-d4-bridge-in-demo`

- `docs/operations.md`: the mainnet demo's Sonic paragraph gains the USDC bridge to and from Sonic (behind the same switch, the router-wallet approval, one move per request, Solana and Sui legs and USDT held back, today refused while Sonic's USDC awaits its check) and the upgrade watch's records for a bridge, against core mainnet-demo.ts and mainnet-demo-sonic-bridge.test.ts (not merged, not deployed)
- `docs/security.md`: the new row for the bridge in the demo (receivers, valuation and cap, the second spender, held-back legs, `hub.tokens` as an own property, the window's preview and spender name) and the bridge reader's caller, against core mainnet-demo.ts, sodax-sonic-bridge.ts, sodax-deposit.ts, web approve-page.ts, render-approval.ts and the D4 tests (not merged, not deployed)
- `docs/architecture.md`: the bridge reader's one caller, the staff demo, against core mainnet-demo.ts and sodax-sonic-bridge.test.ts (not merged, not deployed)
- `docs/mainnet-demo-and-key-export-spec.md`: the current-state note on the bridge in the demo, against core mainnet-demo.ts and its tests (not merged, not deployed)
- `packages/sodax/README.md`: the bridge to and from Sonic is built into the staff demo but off, against core mainnet-demo.ts (not merged, not deployed)
