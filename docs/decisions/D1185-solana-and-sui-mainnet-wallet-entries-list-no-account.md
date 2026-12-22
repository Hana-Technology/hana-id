### D1185. Solana and Sui mainnet: wallet entries list no account outside the staff demo, and live apps get a chain line
- Date 2026-12-18 · Status: **decided by the Tech Lead (2026-12-18); built on `feat/solsui-mainnet-m4-sdk` (PR 583)** · Branch: `feat/solsui-mainnet-m4-sdk`
- **Decision.** Two answers to PR 583's security review (L1, L2):
  1. On Solana and Sui mainnet, a `@hana-id/sodax` wallet entry lists no account unless the app is Journear's staff
     mainnet demo: `hana.mainnetDemo` non-null once `hana.mainnetDemoKnown`. The entry follows `mainnetDemoChanged`.
     Advisory only: the vault stays the gate. Devnet and testnet entries list as before.
  2. A Solana or Sui mainnet request refused outside the staff demo (`mainnet_not_allowed`), from any app, reads
     "Journear doesn’t sign on Solana mainnet yet." or "Journear doesn’t sign on Sui mainnet yet." (the vault's
     message and the SDK's `userMessage`). It replaces the test-app line for those two chains only; the other chains
     keep it.
- **Why.** A live app's mainnet Sodax page otherwise showed an account it could never sign with, and the test-app line
  ("this app is a test version") is wrong for a live app.
- **Rejected.** Making the listing the gate: the SDK is never the gate, the vault is. One line for every chain: the
  other chains' refusal is still the test-app rule.
- Address impact: **none**.

Amends: D1179
