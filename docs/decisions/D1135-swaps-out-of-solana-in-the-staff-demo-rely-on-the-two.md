### D1135. Swaps out of Solana in the staff demo rely on the two-provider test run before Sodax publishes its source
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session; Q3 of the Solana/Sui mainnet study, a variant of option B) · Branch: `docs/sodax-solana-sui-mainnet-answers`
- **Decision.** In the staff mainnet demo (D428), swaps out of Solana are allowed before Sodax publishes the source
  of its Solana program, relying on the two-provider test run instead of a source review:
  1. Before signing, the transaction is simulated on two providers; the simulated token changes for the user's
     accounts must match the card exactly.
  2. The $9.99 cap applies to the simulated amounts, not only to what the card or the app claims.
  3. Fail closed: if the test run can't run, a provider errors or times out, or the two disagree, the request is
     refused.
  The Tech Lead accepts the remaining risk that Sodax's 2-of-3 upgrade authority can change the program between the
  test run and the send, bounded by the cap. This covers the demo only; D1130's refusal of Sodax swaps stays for
  every other app. The study's other questions (stages, entries signed first, providers, ceilings, reviewers,
  switching Solana and Sui on in sandbox-dev) are decided separately.
- **Why.** Sodax's Solana transaction carries only a hash of the swap, so its bytes can't bound what the program
  takes; the simulated token changes can, and the cap limits the loss from a change after the test run.
- **Rejected.** Waiting for Sodax to publish verifiable Solana source (option A); allowing the swaps without matching
  the simulated changes.
- Address impact: **none**.

Amends: D1130
