### D143. Production's usage ledger gets its own Neon project before mainnet
- Date 2026-10-30 · Status: confirmed by the user · Source: batch C1 open question 2
- Decision: the current Neon project (`hana-id`, branches `production` and `sandbox-dev`) serves dev and test; before
  mainnet a separate Neon project (AWS Sydney) holds the production ledger, with its own credentials, restore window
  and access list. The `production` branch of the current project is not used for mainnet.
- Why: a sandbox credential leak or a project-level mistake can never reach production billing data.

