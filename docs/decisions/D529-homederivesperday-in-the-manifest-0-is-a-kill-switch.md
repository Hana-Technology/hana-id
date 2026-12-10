### D529. `homeDerivesPerDay` in the manifest; 0 is a kill switch
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h3` (`packages/env`, `gen-wrangler.ts`, `homeDerivesPerDay`) · From H3's security review (L6)
- Decision: the manifest's optional `homeDerivesPerDay` (integer, 0 or more) becomes the var `HOME_DERIVES_PER_DAY`. `0` means no Home derive at all (429 `home_busy`, nothing relayed or counted), not the default. Absent or malformed: 500.
- Why: operators need one place to set it, and a stop that doesn't need a code change.

