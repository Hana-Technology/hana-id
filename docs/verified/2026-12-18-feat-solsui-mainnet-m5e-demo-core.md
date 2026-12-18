# Verified on 2026-12-18: `feat/solsui-mainnet-m5e-demo-core`

- `docs/architecture.md`: Checked the default Sui rule, explicit deposit variant, network context, whole-request reader and source gate against core's decoder, signer and demo (not merged, not deployed).
- `docs/security.md`: Checked the sender, receiver, gas, fee, price, route and review requirements against the Sui rules and hostile cases in `packages/core/test/sui-sodax-demo.test.ts`. Neither entry is live.
- `docs/mainnet-demo-and-key-export-spec.md`: Checked Sui deposit and fee valuation, expiry, swap floor and the still-disabled path against the core assessment and vault callers.
- `docs/mainnet-readiness.md`: Checked rows 7.25 and 7.26 against the staff send gates, missing deposit provider wiring and full-budget cap.
- `docs/program-review.md`: Checked Sui source and destination reviews, the remaining S1 hold and the upgrade-watch record list against core and the new per-token watch.
- `docs/operations.md`: Checked what the package pin can refuse offline, the remaining upgrade watch and both merged sets of Sui records against the reader and scripts.
- `docs/program-review-drafts/sodax/2026-12-18-sodax-sui-bridge.md`: Checked the empty wait list and unsigned review against the bridge entry.
- `docs/program-review-drafts/sodax/2026-12-18-sodax-sui-swap.md`: Checked the swap's S1 hold and source requirement against the unsigned entry and signer.
- `docs/sodax-sdk-integration.md`: Checked the testnet add-on's send-only path against `packages/sodax/src/sui-sign.ts` and the unchanged bundle limits.
