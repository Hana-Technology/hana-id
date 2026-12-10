### D142. Loopback origins only in `sandbox-*` environments
- Date 2026-10-30 · Status: confirmed by the user · Source: batch C1 open question 1 (`docs/batch-c-build-plan.md`)
- Decision: `localhost` / loopback origins are accepted only in dev environments (`sandbox-*`, `local*`), both when an
  origin is registered and at the login gate; partners develop locally against Hana's sandbox environment. This
  replaces the spec's "any test scope in any non-production network" rule for origin input.
- Why: one rule enforced the same way in both places; otherwise a partner could register an origin that silently
  fails at login.

