### D1173. Solana mainnet in the demo: one provider, PublicNode; a second independent provider required before live apps sign
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session, after the provider search; none of the four options offered) · Branch: `docs/d1173-solana-one-provider-demo`
- **Decision.**
  1. On testnet and in the staff mainnet demo, Solana mainnet reads and test runs use one provider, PublicNode. Tatum
     is dropped (its keyless endpoint allows about 5 requests a minute, PRs 545 and 548). Sentio is not contacted.
  2. **Accepted risk:** a compromised or stale PublicNode could fake a Solana swap's test run. That test run is the only
     check on swaps out of Solana (D1135), so the cap does not bound it; the loss is limited to what the demo wallet
     holds on Solana.
  3. Before live apps (real users) can sign on Solana mainnet, a second independent provider is set up, for example a
     free account with a key locked to Journear's origin (a D417 question then). This is a must on the mainnet
     checklist (`docs/mainnet-readiness.md` row 7.31), so it can't be skipped.
  4. If Sodax later passes the swap's details so Journear can read the transaction itself, that is the other way to
     close the gap in point 2.
  5. This amends D1099 point 3's "two providers from different companies must agree before any mainnet Solana" and
     D1137 point 2's PublicNode and Tatum pair, for the staff demo only. Live apps keep D1099's rule.
- **Why.** The provider search (about 110 hostnames, `_design/sodax-solana-sui-mainnet/solana-provider-search.md`)
  found no keyless Solana mainnet provider that passes on every count: Tatum's limit can't carry one approval a
  minute, and the two that can (Sentio, QuickNode's docs demo key) have no published terms or could be locked any day.
  The demo is staff-only and its Solana balance is small, so one provider is an acceptable trade there.
- **Rejected.** Asking Sentio for permission and pairing it with PublicNode; asking Tatum, Sentio and Pocket for a
  higher limit; a free keyed plan now; the Solana Foundation's endpoint through Journear's Worker (the Worker would
  join the trust path).
- Address impact: **none**.
- Follow-up (code): the mainnet Solana views built in M2d and M2f require exactly two providers, and the manifest check
  built in M2b requires a second mainnet provider. A demo-only one-provider mode needs a build piece before the demo's
  Solana switch-on. The planned check that test sends aren't mainnet sends (M2g) on Solana then also rests on PublicNode alone.

Amends: D1099, D1137
