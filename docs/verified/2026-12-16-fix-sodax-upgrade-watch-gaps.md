# Verified on 2026-12-16: `fix/sodax-upgrade-watch-gaps`

- `docs/operations.md`: "Sodax upgrade watch" against `scripts/lib/reviewed-programs-check.ts` and the record: the hub wallet's code (factory slot 0, code hash, no upgrade opcode), the sodaUSDC vault and the six hub asset tokens now read; every entry's `code` names all it relies on; recorded values from the check's own run at 16:43Z (Sonic 84,194,639, Base 71,245,485, Stellar 66,029,633), both providers agreeing; the not-watched list widened (not merged, not deployed)
- `docs/program-review.md`: "The upgrade check" against `packages/core/src/reviewed-programs.ts` (each entry's `code`) and the record's new `evm-pointed-code` kind with its `immutable` proof (not merged, not deployed)
- `docs/security.md`: open issue (u) against the same record and check: vault, hub assets and hub wallet code watched; `overrideToken`, `setRelayMode`, vault settings and the message layer not (not merged, not deployed)
- `docs/architecture.md`: the reviewed-call list's `code` against `packages/core/src/reviewed-programs.ts` (every contract an entry relies on) (not merged, not deployed)
