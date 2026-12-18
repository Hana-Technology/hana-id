### D1174. The mainnet demo's swap floor values the deposit, rounds against the user and comes after the cap
- Date 2026-12-17 · Status: **engineering choice while building M3f** (the floor itself, its 80%, its live-only rule, its reason and its wording are the Tech Lead's answer to the M3 plan's question 1, option A, 2026-12-17) · Branch: `feat/solsui-mainnet-m3f-min-output`
- **Decision.**
  1. What goes in is the Sodax deposit's amount, in the deposited asset, not the intent's `inputAmount` (at most the
     deposit). The SDK's swaps have them equal; where they differ, the larger one is the strict reading.
  2. Exact integer maths in USD micros, against the user: the deposit's value rounded up (`usdOf`), the minimum's
     rounded down (`usdOfDown`). Refused when `minimum × 100 < input × 80` (`demoSwapFloor`), so exactly 80% passes.
     A zero minimum is refused; a swap of nothing passes.
  3. Each side is valued at the price the vault's book gives it. That book's live prices are the market plus 5% on
     both sides, so the ratio is the market's while both prices are inside their bands. A live price clamped to its
     band end (the market outside the band) still counts as live and skews the ratio: an input clamped down or an
     output clamped up loosens the floor, the opposite tightens it. That case is kept as it is, bounded by the $9.99
     cap, and documented in `security.md`. The floor applies only when the book marks both the deposited asset and
     the output asset `live`. A book past its age limit is not taken at all (the fixed table is used), so there is no
     floor.
  4. The output asset is the listed asset the intent's hub asset names, looked up in `MAINNET_DEMO` (Base, Arbitrum,
     Stellar, Solana, Sui). One that isn't listed (unreachable: the reader refuses it first) is `mainnet_demo_unknown_call`.
  5. The check runs last, after the cap: a swap over the cap is `mainnet_demo_over_cap` whatever its minimum. After the
     price table expires it still runs on live prices. A swap whose deposit or fee leans on a fixed price is stale as
     before. An output price that is fixed means no floor, and nothing is stale, because the output is not something
     the request moves.
  6. The refusal is 4100 `mainnet_demo_low_minimum` before any window, and the launcher flashes "Refused: this swap
     could return much less than it takes." (the Tech Lead's wording, D1175 point 2, with no "(mainnet demo)" suffix). The values are in `data` only: `inputUsd` and `minimumUsd`
     (exact dollars, `usdMicrosToString`), `minimumPercent` (rounded down, two decimals) and `floorPercent` (`"80"`).
     The SDK's `userMessage` is the approved line and carries no number. The popup reads the same bytes at the same
     book, so it refuses them too. It never sees them, because the vault refuses first.
- **Why.** Every choice errs towards refusing: the user can't lose more than a fifth of a swap's value to a low
  minimum while the market's prices are known, and nothing else the demo signs changes.
- **Rejected.** Valuing the intent's `inputAmount`: it would let a deposit larger than the swap's input through
  against a smaller base. Rounding both sides the same way: a fraction of a micro could tip a swap just under 80%
  through. Checking before the cap: an over-cap swap would be told about its minimum first, and the cap's refusal
  (with its value) would change for existing callers. A "(mainnet demo)" suffix on the flash, as the other demo flashes have: the
  Tech Lead's 2026-12-18 wording drops it.
- Address impact: **none**.
