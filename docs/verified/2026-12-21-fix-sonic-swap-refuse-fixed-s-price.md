# Verified on 2026-12-21: `fix/sonic-swap-refuse-fixed-s-price`

- `docs/security.md`: the swap-recipient row and the Sonic (146) row checked against `mainnet-demo.ts` `refuseOnFixedS`, `liveSwapFloor`, `sonicSwapFloor` and `test/mainnet-demo-sonic-fixed-s.test.ts`: a swap with S or wS on either side is refused while S is fixed (not merged, not deployed)
- `docs/operations.md`: "The mainnet demo" refusal list and the Sonic (146) paragraph checked against the same code: the refusal, its words and what stays unchanged (not merged, not deployed)
