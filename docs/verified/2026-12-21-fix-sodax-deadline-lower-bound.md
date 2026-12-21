# Verified on 2026-12-21: `fix/sodax-deadline-lower-bound`

- `docs/security.md`: the demo's swap intent row and the reviewed card's clock note checked against `checkSwapIntent` in `packages/core/src/sodax-deposit.ts` (a deadline after the vault's clock and at most an hour ahead, no margin) and `sodaxReviewedReading` (not merged, not deployed)
- `docs/architecture.md`: the own-addresses rule and the new deadline bullet checked against `checkSwapIntent`, `sodaxOwnAddresses`, the vault's `Clock` and the window's `now()` (not merged, not deployed)
