### D1153. sandbox-dev council: the Tech Lead casts both votes
- Date 2026-12-17 · Status: **accepted** (decided by the Tech Lead in chat, 2026-12-17) · Branch: `docs/council-votes-public-repo`
- **Decision.** On sandbox-dev (testnet) the Tech Lead may cast both council votes, holding both member keys on their
  own machine. No second person is needed for a sandbox-dev proposal or vote. The commands don't change: one
  `--member $A` proposes and votes, then `owner:vote <id> --member $B` casts the second vote. **Mainnet is
  unchanged:** its council needs separate people, and that is raised when mainnet comes.
- **Why.** The Tech Lead is the only signer of development and staff steps (D1136, D1142). The sandbox-dev council
  members are throwaway testnet accounts (D81), so a second person adds no check there, only a wait.
- **Amends.** D1136 and D1142 point 5, which left "the sandbox and mainnet councils, their approvers and votes" as
  unchanged, and the runbook lines that wanted a second council member on sandbox-dev (D81's "2 of 3, each vote a
  different member" still holds on chain: the contract still sees two members; only who holds the keys changes).
- **Rejected.** Waiting for a second person on every sandbox-dev proposal: it blocks testing for no added safety on a
  testnet council.
- Address impact: **none**.

Amends: D1136, D1142
