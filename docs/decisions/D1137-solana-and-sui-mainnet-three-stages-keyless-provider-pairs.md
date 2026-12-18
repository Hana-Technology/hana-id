### D1137. Solana and Sui mainnet: three stages, keyless provider pairs, one provider on test networks in a demo build, price limits, switch-on after the probes
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session) · Branch: `docs/sodax-solana-sui-mainnet-answers`
- **Decision.** The Solana and Sui mainnet study's remaining answers:
  1. All three stages: A1 swaps and bridges *to* Solana and Sui; A2 mainnet plain sends plus swaps *from* Sui; A3
     swaps *from* Solana (under D1135).
  2. Providers: the keyless pairs, PublicNode and Tatum for Solana, Mysten and Suiscan for Sui, after the Tech Lead's
     probe of each.
  3. **Accepted risk:** a demo build keeps one provider for Solana devnet and Sui testnet (two are required on
     mainnet). The Tech Lead accepts that a single lying test-network provider could move demo-wallet real money,
     bounded by the $9.99 cap. *Corrected 2026-12-17 (D1170): a send that claims a test network is never valued, so
     the bound was the wallet's mainnet balance, not the cap; D1165's mainnet check closes it, and Solana and Sui are
     switched on in sandbox-dev only once that check is live.*
  4. Price sanity limits: SOL between $35 and $300, SUI between $0.30 and $3.00.
  5. Solana and Sui are switched on in sandbox-dev (devnet and testnet) after the Tech Lead's owed probes.
  6. Reviews and the demo widening are signed by the Tech Lead alone (the 2026-12-17 sole-signer rule, recorded in its own PR); an independent agent re-read is a check,
     never a signer.
- **Why.** Sodax's partners use every network Sodax supports (D1126); the stages let the low-risk part ship first.
- **Rejected.** A1 only; all at once; a paid keyed provider behind our Worker; two providers on test networks in a demo build.
- Address impact: **none**.

Amends: D1135, D428
