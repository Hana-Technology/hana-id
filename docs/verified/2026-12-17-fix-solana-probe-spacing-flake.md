# Verified on 2026-12-17: `fix/solana-probe-spacing-flake`

- `docs/operations.md`: the Solana provider probe section (every other call to one endpoint spaced, 1200 ms by default; its tests use a scripted fetch) still matches: the spacing test now runs on faked `Date` and `setTimeout` with the default spacing, the probe itself unchanged, checked against `scripts/lib/solana-provider-probe.ts`, `packages/core/src/solana-preview/source.ts` and `scripts/test/solana-provider-probe.test.ts` (not merged, not deployed)
