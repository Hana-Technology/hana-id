### D308. R2 rules: the `STATEMENTS` lock covers the whole bucket for 2557 days; the `EXPORTS` lifecycle applies to `exports/`, which C12 writes under
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Written: `docs/operations.md` "Files Worker and
  logos" (setup step 7)
- Decision:
  - `STATEMENTS` gets one bucket-lock rule with an empty prefix (every object) and `--retention-days 2557`: 7 years,
    with the leap days. Statements are deleted by hand after review once it ends (D90).
  - `EXPORTS` gets one lifecycle rule `--expire-days 30` on the prefix `exports/`. R2's lifecycle conditions are
    prefix-include only, so "everything except `legacy/`" can't be written as one rule. The on-demand ledger CSVs
    (C12) must therefore be written under `exports/`. The legacy export (C4b) stays at `legacy/usage-<env>.csv`,
    outside the rule.
  - No rule on `LOGOS`: the console's cron deletes replaced logos (D301).
- Rejected: one lifecycle rule on every prefix (it would delete the legacy export after 30 days); per-object
  expiry set by the admin Worker (R2 has none; a cron job would be one more thing to fail).
- **Amended by D402 (2026-11-05, agreed by the user):** the lock's retention is per env: 1 day on sandbox-dev, 2557
  days in production.

Superseded by: `docs/operations.md` "Files Worker and logos" step 2: 1 day on sandbox-dev, 2557 days in production (D402) (was: D308: the `STATEMENTS` lock is 2557 days in every env)
