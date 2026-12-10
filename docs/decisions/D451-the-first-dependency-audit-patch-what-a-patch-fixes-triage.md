### D451. The first dependency audit: patch what a patch fixes, triage the rest with a review date, zod 3 → 4 left open
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built on `fix/before-mainnet-sweep`
  (`apps/console/package.json`, `scripts/dep-audit-allow.json`)
- Decision: `react-router-dom` 6.30.1 → 6.30.6 (three open-redirect advisories; patch releases). The other 19 findings (15 advisories)
  are triaged until 2026-12-31 with the reason each can't be reached: elliptic (no fixed release; shimmed in the
  Workers), react-router's two fixed only in 7.18 (fixed or server-listed paths only; no SSR), Rust crates in host or
  test builds only (`cargo tree --target wasm32-unknown-unknown` shows none in the contract's wasm). zod's
  memory-exhaustion advisory is fixed only in 4.6.6, a major upgrade of a validation library in three packages:
  triaged, not done here. The contract's `Cargo.lock` isn't touched.
- Why: a sweep branch shouldn't carry a major upgrade of what validates partner input. To confirm: zod 3 → 4 as its own
  branch before mainnet (recommended), since the triage only argues the worst case is one isolate restarting.
- Alternatives: (a) only `pnpm audit` at high severity: misses the moderate ones that matter for a wallet. (b) a
  permanent ignore list: nothing would make anyone look again.

